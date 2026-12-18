// main/main.js
// Electron main process: window management, IPC handlers, auto-save and
// auto-commit orchestration.

const { app, BrowserWindow, ipcMain, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const fsPromises = require('fs/promises');
const Store = require('electron-store');
const git = require('./git');

const store = new Store({ name: 'notepad-config' });

let mainWindow = null;
let notesFolder = null;
let isQuitting = false;

// ---------------------------------------------------------------------------
// Editor state. The renderer sends us every keystroke over IPC (channel
// `note:update`), so the main process always has the latest content and can
// safely flush it on quit / blur / manual-save.
// ---------------------------------------------------------------------------
const editor = {
  path: null,            // absolute path of the open note
  content: null,         // latest content (from keystrokes)
  lastSavedContent: null,// what's currently on disk
  writeTimer: null,      // 500ms debounce
  commitTimer: null,     // 30s debounce
  dirty: false,          // has changes since last commit
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function debounce(fn, delay) {
  let t;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), delay);
  };
}

function sendToRenderer(channel, data) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, data);
  }
}

function sendError(err) {
  console.error('[error]', err);
  sendToRenderer('app:error', { message: err && err.message ? err.message : String(err) });
}

// ---------------------------------------------------------------------------
// Window
// ---------------------------------------------------------------------------
function createWindow() {
  const defaultBounds = { width: 1200, height: 800 };
  const saved = store.get('windowBounds') || {};
  const bounds = { ...defaultBounds, ...saved };

  mainWindow = new BrowserWindow({
    ...bounds,
    minWidth: 800,
    minHeight: 500,
    title: 'Notepad',
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));

  // Persist window bounds (debounced).
  const saveBounds = debounce(() => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      store.set('windowBounds', mainWindow.getBounds());
    }
  }, 400);
  mainWindow.on('resize', saveBounds);
  mainWindow.on('move', saveBounds);

  // On blur: if there are pending changes, commit right away.
  mainWindow.on('blur', () => {
    if (editor.dirty) flushCommit('Auto').catch(sendError);
  });

  // On focus: flush pending write, detect external changes, refresh list.
  mainWindow.on('focus', async () => {
    try {
      if (editor.writeTimer) {
        clearTimeout(editor.writeTimer);
        editor.writeTimer = null;
        await doWrite();
      }
      if (editor.path) {
        try {
          const diskContent = await fsPromises.readFile(editor.path, 'utf8');
          if (diskContent !== editor.lastSavedContent && diskContent !== editor.content) {
            editor.content = diskContent;
            editor.lastSavedContent = diskContent;
            sendToRenderer('note:externalChange', { path: editor.path, content: diskContent });
          }
        } catch {
          // file may have been deleted externally; renderer will handle via readNote error
        }
      }
      sendToRenderer('app:focus');
    } catch (err) {
      sendError(err);
    }
  });

  // On close: flush everything before the window goes away.
  mainWindow.on('close', (e) => {
    if (isQuitting) return;
    e.preventDefault();
    isQuitting = true;
    flushCommit('Auto')
      .catch(sendError)
      .finally(() => {
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.destroy();
        if (process.platform !== 'darwin') {
          app.quit();
        } else {
          isQuitting = false; // window closed, app still alive
        }
      });
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  return mainWindow;
}

// ---------------------------------------------------------------------------
// Auto-save / auto-commit orchestration
// ---------------------------------------------------------------------------

// Write the latest editor content to disk.
async function doWrite() {
  if (!editor.path || editor.content === null) return;
  await fsPromises.writeFile(editor.path, editor.content, 'utf8');
  editor.lastSavedContent = editor.content;
  editor.dirty = true;
  scheduleCommit();
  sendToRenderer('note:saved', { path: editor.path });
}

// 500ms write debounce.
function scheduleWrite() {
  if (editor.writeTimer) clearTimeout(editor.writeTimer);
  editor.writeTimer = setTimeout(() => {
    editor.writeTimer = null;
    doWrite().catch(sendError);
  }, 500);
}

// 30s commit debounce (reset on every write).
function scheduleCommit() {
  if (editor.commitTimer) clearTimeout(editor.commitTimer);
  editor.commitTimer = setTimeout(() => {
    editor.commitTimer = null;
    flushCommit('Auto').catch(sendError);
  }, 30 * 1000);
}

// Flush any pending write and commit. Safe to call repeatedly: the commit
// primitive checks `git status --porcelain` and skips empty commits.
async function flushCommit(type = 'Auto') {
  if (editor.writeTimer) {
    clearTimeout(editor.writeTimer);
    editor.writeTimer = null;
    try { await doWrite(); } catch (err) { sendError(err); }
  }
  if (editor.commitTimer) {
    clearTimeout(editor.commitTimer);
    editor.commitTimer = null;
  }
  if (!notesFolder) return;

  try {
    let result;
    if (editor.path) {
      result = await git.autoCommit(notesFolder, editor.path, type);
    } else {
      const ts = git.formatTimestamp(new Date());
      const message = type === 'Manual'
        ? `Manual save — ${ts}`
        : `Auto: changes — ${ts}`;
      result = await git.commit(notesFolder, message);
    }
    editor.dirty = false;
    if (result.committed) sendToRenderer('commit:done', result);
  } catch (err) {
    sendError(err);
  }
}

// Flush the currently open note (used before switching notes).
async function flushCurrentNote() {
  if (editor.writeTimer) {
    clearTimeout(editor.writeTimer);
    editor.writeTimer = null;
    await doWrite();
  }
  if (editor.commitTimer) {
    clearTimeout(editor.commitTimer);
    editor.commitTimer = null;
  }
  if (notesFolder && editor.path && editor.dirty) {
    try {
      await git.autoCommit(notesFolder, editor.path, 'Auto');
    } catch (err) {
      sendError(err);
    }
    editor.dirty = false;
  }
}

// ---------------------------------------------------------------------------
// Config / folder IPC
// ---------------------------------------------------------------------------
ipcMain.handle('config:get', async () => {
  const gitInstalled = await git.isGitInstalled();
  let folder = store.get('notesFolder') || null;
  const theme = store.get('theme') || 'light';

  if (folder && !fs.existsSync(folder)) {
    store.delete('notesFolder');
    folder = null;
  }

  // If a folder is already configured, make sure it's still a Git repo.
  if (folder) {
    const gitDir = path.join(folder, '.git');
    if (!fs.existsSync(gitDir)) {
      try { await git.initRepo(folder); } catch (err) { sendError(err); }
    }
  }

  notesFolder = folder;
  return { gitInstalled, notesFolder: folder, platform: process.platform, theme };
});

ipcMain.handle('config:setTheme', async (_e, theme) => {
  if (theme !== 'light' && theme !== 'dark') throw new Error('Invalid theme');
  store.set('theme', theme);
  return { ok: true, theme };
});

ipcMain.handle('config:chooseFolder', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openDirectory', 'createDirectory'],
    title: 'Choose a folder for your notes',
  });
  if (result.canceled || !result.filePaths.length) return null;
  return result.filePaths[0];
});

ipcMain.handle('config:setNotesFolder', async (_e, folder) => {
  if (!folder || !fs.existsSync(folder)) throw new Error('Folder does not exist');
  await git.initRepo(folder);
  notesFolder = folder;
  store.set('notesFolder', folder);
  return { ok: true, folder };
});

// ---------------------------------------------------------------------------
// Notes IPC
// ---------------------------------------------------------------------------
ipcMain.handle('notes:list', async () => {
  if (!notesFolder) return [];
  const results = [];

  async function walk(dir) {
    let entries;
    try {
      entries = await fsPromises.readdir(dir, { withFileTypes: true });
    } catch { return; }
    for (const entry of entries) {
      if (entry.name === '.git' || entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.name.endsWith('.md')) {
        try {
          const stat = await fsPromises.stat(full);
          results.push({
            path: full,
            relativePath: path.relative(notesFolder, full).split(path.sep).join('/'),
            name: entry.name,
            mtime: stat.mtimeMs,
          });
        } catch {}
      }
    }
  }

  await walk(notesFolder);
  results.sort((a, b) => b.mtime - a.mtime);
  return results;
});

ipcMain.handle('note:open', async (_e, absPath) => {
  if (!absPath || !fs.existsSync(absPath)) throw new Error('Note not found');
  await flushCurrentNote(); // save + commit the note we're leaving
  const content = await fsPromises.readFile(absPath, 'utf8');
  editor.path = absPath;
  editor.content = content;
  editor.lastSavedContent = content;
  editor.dirty = false;
  return { content, path: absPath };
});

ipcMain.handle('note:read', async (_e, absPath) => {
  if (!fs.existsSync(absPath)) throw new Error('Note not found');
  return await fsPromises.readFile(absPath, 'utf8');
});

ipcMain.handle('note:create', async (_e, name) => {
  if (!notesFolder) throw new Error('No notes folder set');
  await flushCurrentNote();

  let base = (name || '').trim() || 'Untitled';
  if (!base.endsWith('.md')) base += '.md';
  base = base.replace(/[\/\\:*?"<>|]/g, '-');

  let filePath = path.join(notesFolder, base);
  let counter = 1;
  while (fs.existsSync(filePath)) {
    const stem = base.replace(/\.md$/, '');
    filePath = path.join(notesFolder, `${stem}-${counter}.md`);
    counter++;
  }

  await fsPromises.writeFile(filePath, '', 'utf8');
  await git.commit(notesFolder, `Created: ${path.basename(filePath)} — ${git.formatTimestamp(new Date())}`);
  return { path: filePath };
});

ipcMain.handle('note:rename', async (_e, absPath, newName) => {
  if (!notesFolder) throw new Error('No notes folder set');
  if (!fs.existsSync(absPath)) throw new Error('Note not found');

  if (editor.path === absPath) await flushCurrentNote();

  let base = (newName || '').trim();
  if (!base) throw new Error('Name cannot be empty');
  if (!base.endsWith('.md')) base += '.md';
  base = base.replace(/[\/\\:*?"<>|]/g, '-');

  const newPath = path.join(path.dirname(absPath), base);
  if (newPath === absPath) return { path: absPath };
  if (fs.existsSync(newPath)) throw new Error('A note with that name already exists');

  await fsPromises.rename(absPath, newPath);
  await git.commit(
    notesFolder,
    `Renamed: ${path.basename(absPath)} → ${path.basename(newPath)} — ${git.formatTimestamp(new Date())}`
  );

  if (editor.path === absPath) editor.path = newPath;
  return { path: newPath };
});

ipcMain.handle('note:delete', async (_e, absPath) => {
  if (!notesFolder) throw new Error('No notes folder set');
  if (!fs.existsSync(absPath)) throw new Error('Note not found');

  if (editor.path === absPath) {
    // Cancel pending timers and clear state — the file is going away.
    if (editor.writeTimer) { clearTimeout(editor.writeTimer); editor.writeTimer = null; }
    if (editor.commitTimer) { clearTimeout(editor.commitTimer); editor.commitTimer = null; }
    editor.path = null;
    editor.content = null;
    editor.lastSavedContent = null;
    editor.dirty = false;
  }

  await git.deleteNote(notesFolder, absPath);
  return { ok: true };
});

// Keystroke updates arrive here. We accept them for the currently-open file.
// If the renderer ever sends a different path (safety net), flush the old note.
ipcMain.on('note:update', (_e, { path: absPath, content }) => {
  if (editor.path && editor.path !== absPath) {
    const oldPath = editor.path;
    const oldContent = editor.content;
    if (editor.writeTimer) { clearTimeout(editor.writeTimer); editor.writeTimer = null; }
    if (notesFolder && oldContent !== null) {
      fsPromises.writeFile(oldPath, oldContent, 'utf8')
        .then(() => git.autoCommit(notesFolder, oldPath, 'Auto'))
        .catch(sendError);
    }
  }
  editor.path = absPath;
  editor.content = content;
  scheduleWrite();
});

// Manual save (Ctrl/Cmd + S).
ipcMain.handle('note:saveAndCommit', async () => {
  await flushCommit('Manual');
  return { ok: true };
});

// ---------------------------------------------------------------------------
// History IPC
// ---------------------------------------------------------------------------
ipcMain.handle('git:history', async (_e, absPath) => {
  if (!notesFolder) return [];
  return await git.history(notesFolder, absPath);
});

ipcMain.handle('git:show', async (_e, absPath, hash) => {
  if (!notesFolder) throw new Error('No notes folder');
  return await git.show(notesFolder, absPath, hash);
});

ipcMain.handle('git:restore', async (_e, absPath, hash) => {
  if (!notesFolder) throw new Error('No notes folder');
  const result = await git.restore(notesFolder, absPath, hash);
  if (editor.path === absPath) {
    editor.content = result.content;
    editor.lastSavedContent = result.content;
    editor.dirty = false;
  }
  return result;
});

// ---------------------------------------------------------------------------
// App lifecycle
// ---------------------------------------------------------------------------
app.whenReady().then(createWindow);

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

// Final flush on quit. `preventDefault()` lets us run async work, then we exit
// explicitly with `app.exit(0)`.
app.on('before-quit', async (e) => {
  if (isQuitting) return;
  e.preventDefault();
  isQuitting = true;

  // Give any queued IPC messages a tick to be processed.
  await new Promise((r) => setTimeout(r, 50));

  try {
    await flushCommit('Auto');
  } catch (err) {
    console.error(err);
  }
  app.exit(0);
});