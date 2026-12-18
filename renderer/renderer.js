// renderer/renderer.js
// Plain-JS UI logic. All Git operations are delegated to the main process.

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------
const state = {
  notesFolder: null,
  notes: [],
  currentNotePath: null,
  currentNoteContent: '',
  historyOpen: false,
  history: [],
  selectedVersionContent: '',
  historyViewMode: 'raw', // 'raw' | 'diff'
  theme: 'light', // 'light' | 'dark'
};

// ---------------------------------------------------------------------------
// Element lookups
// ---------------------------------------------------------------------------
const $ = (id) => document.getElementById(id);

const els = {
  welcome: $('welcome'),
  welcomeTitle: $('welcome-title'),
  welcomeText: $('welcome-text'),
  chooseFolder: $('choose-folder'),
  main: $('main'),
  noteList: $('note-list'),
  newNote: $('new-note'),
  renameNote: $('rename-note'),
  deleteNote: $('delete-note'),
  folderName: $('folder-name'),
  changeFolder: $('change-folder'),
  editorTitle: $('editor-title'),
  editor: $('editor'),
  saveStatus: $('save-status'),
  toggleTheme: $('toggle-theme'),
  toggleHistory: $('toggle-history'),
  historyPanel: $('history-panel'),
  historyList: $('history-list'),
  historyView: $('history-view'),
  historyContent: $('history-content'),
  backToHistory: $('back-to-history'),
  toggleDiff: $('toggle-diff'),
  restoreVersion: $('restore-version'),
  closeHistory: $('close-history'),
  toastContainer: $('toast-container'),
  modal: $('modal'),
  modalTitle: $('modal-title'),
  modalInput: $('modal-input'),
  modalOk: $('modal-ok'),
  modalCancel: $('modal-cancel'),
};

// ---------------------------------------------------------------------------
// Toast + modal helpers
// ---------------------------------------------------------------------------
function showToast(message, type = 'error') {
  const toast = document.createElement('div');
  toast.className = `toast toast-${type}`;
  toast.textContent = message;
  els.toastContainer.appendChild(toast);
  setTimeout(() => {
    toast.classList.add('toast-fade');
    setTimeout(() => toast.remove(), 300);
  }, 4000);
}

function promptText(title, defaultValue = '') {
  return new Promise((resolve) => {
    els.modalTitle.textContent = title;
    els.modalInput.value = defaultValue;
    els.modal.classList.remove('hidden');
    els.modalInput.focus();
    els.modalInput.select();

    function cleanup() {
      els.modal.classList.add('hidden');
      els.modalOk.onclick = null;
      els.modalCancel.onclick = null;
      els.modalInput.onkeydown = null;
    }

    els.modalOk.onclick = () => { const v = els.modalInput.value; cleanup(); resolve(v); };
    els.modalCancel.onclick = () => { cleanup(); resolve(null); };
    els.modalInput.onkeydown = (e) => {
      if (e.key === 'Enter') { e.preventDefault(); els.modalOk.click(); }
      if (e.key === 'Escape') { e.preventDefault(); els.modalCancel.click(); }
    };
  });
}

// ---------------------------------------------------------------------------
// Theme
// ---------------------------------------------------------------------------
function applyTheme(theme) {
  state.theme = theme;
  document.documentElement.setAttribute('data-theme', theme);
  els.toggleTheme.textContent = theme === 'dark' ? '☀️' : '🌙';
  els.toggleTheme.title = theme === 'dark' ? 'Switch to light mode (Ctrl/Cmd+Shift+T)' : 'Switch to dark mode (Ctrl/Cmd+Shift+T)';
}

function toggleTheme() {
  const newTheme = state.theme === 'dark' ? 'light' : 'dark';
  applyTheme(newTheme);
  window.api.setTheme(newTheme).catch(err => showToast('Failed to save theme: ' + err.message));
}

// ---------------------------------------------------------------------------
// Screen switching
// ---------------------------------------------------------------------------
function showWelcome(title, text, buttonText) {
  els.main.classList.add('hidden');
  els.welcome.classList.remove('hidden');
  els.welcomeTitle.textContent = title;
  els.welcomeText.textContent = text;
  els.chooseFolder.textContent = buttonText;
  els.chooseFolder.classList.remove('hidden');
}

function showGitMissing(platform) {
  els.main.classList.add('hidden');
  els.welcome.classList.remove('hidden');
  els.welcomeTitle.textContent = 'Git is not installed';
  const instructions = {
    darwin: 'Install Git using Homebrew:\n\nbrew install git',
    win32: 'Download Git from https://git-scm.com/download/win and run the installer.',
    linux: 'Install Git with your package manager:\n\nsudo apt install git\n# or\nsudo dnf install git',
  };
  els.welcomeText.textContent =
    `Notepad needs Git to track your note history.\n\n${instructions[platform] || instructions.linux}\n\nAfter installing, restart Notepad.`;
  els.welcomeText.style.whiteSpace = 'pre-wrap';
  els.chooseFolder.classList.add('hidden');
}

function showMain() {
  els.welcome.classList.add('hidden');
  els.main.classList.remove('hidden');
}

// ---------------------------------------------------------------------------
// Notes list
// ---------------------------------------------------------------------------
async function refreshNotes() {
  try {
    state.notes = await window.api.listNotes();
    renderNoteList();
  } catch (err) {
    showToast('Failed to list notes: ' + err.message);
  }
}

function renderNoteList() {
  els.noteList.innerHTML = '';
  for (const note of state.notes) {
    const li = document.createElement('li');
    const btn = document.createElement('button');
    btn.className = 'note-item';
    if (note.path === state.currentNotePath) btn.classList.add('active');
    btn.dataset.path = note.path;
    btn.textContent = note.relativePath.replace(/\.md$/, '');
    btn.title = note.relativePath;
    btn.addEventListener('click', () => openNote(note.path));
    li.appendChild(btn);
    els.noteList.appendChild(li);
  }
  updateSidebarButtons();
}

function updateSidebarButtons() {
  const hasCurrent = !!state.currentNotePath;
  els.renameNote.disabled = !hasCurrent;
  els.deleteNote.disabled = !hasCurrent;
}

// ---------------------------------------------------------------------------
// Open / edit
// ---------------------------------------------------------------------------
async function openNote(absPath) {
  if (absPath === state.currentNotePath) return;
  try {
    const result = await window.api.openNote(absPath);
    state.currentNotePath = absPath;
    state.currentNoteContent = result.content;
    els.editor.value = result.content;
    els.editor.disabled = false;
    els.editorTitle.textContent = displayName(absPath);
    els.saveStatus.textContent = '';
    els.saveStatus.className = 'save-status';
    // Reset history view
    els.historyView.classList.add('hidden');
    els.historyList.classList.remove('hidden');
    state.history = [];
    state.selectedVersionContent = '';
    state.historyViewMode = 'raw';
    renderNoteList();
    updateTitle();
    if (state.historyOpen) await loadHistory();
  } catch (err) {
    showToast('Failed to open note: ' + err.message);
  }
}

function displayName(absPath) {
  if (!state.notesFolder) return absPath;
  const rel = absPath.startsWith(state.notesFolder)
    ? absPath.slice(state.notesFolder.length + 1)
    : absPath;
  return rel.split(/[\/\\]/).join(' / ').replace(/\.md$/, '');
}

function updateTitle() {
  document.title = state.currentNotePath
    ? `${displayName(state.currentNotePath)} — Notepad`
    : 'Notepad';
}

function onEditorInput() {
  if (!state.currentNotePath) return;
  state.currentNoteContent = els.editor.value;
  els.saveStatus.textContent = 'Saving…';
  els.saveStatus.className = 'save-status saving';
  // Send every keystroke to main; main debounces the write to disk.
  window.api.updateNote(state.currentNotePath, els.editor.value);
}

// ---------------------------------------------------------------------------
// Change folder
// ---------------------------------------------------------------------------
async function changeFolder() {
  try {
    const folder = await window.api.chooseFolder();
    if (!folder) return;
    const result = await window.api.setNotesFolder(folder);
    state.notesFolder = result.folder;
    els.folderName.textContent = result.folder.split(/[\/\\]/).pop() || result.folder;
    await refreshNotes();
    // Open the most recent note if available
    if (state.notes.length) {
      await openNote(state.notes[0].path);
    } else {
      state.currentNotePath = null;
      state.currentNoteContent = '';
      els.editor.value = '';
      els.editor.disabled = true;
      els.editorTitle.textContent = 'No note selected';
      els.saveStatus.textContent = '';
      els.saveStatus.className = 'save-status';
      updateTitle();
    }
    showToast('Notes folder changed', 'info');
  } catch (err) {
    showToast('Failed to change folder: ' + err.message);
  }
}

// ---------------------------------------------------------------------------
// New / rename / delete
// ---------------------------------------------------------------------------
async function newNote() {
  const name = await promptText('New note name', 'Untitled');
  if (name === null) return;
  try {
    const result = await window.api.createNote(name);
    await refreshNotes();
    await openNote(result.path);
  } catch (err) {
    showToast('Failed to create note: ' + err.message);
  }
}

async function renameNote() {
  if (!state.currentNotePath) return;
  const currentName = state.currentNotePath.split(/[\/\\]/).pop().replace(/\.md$/, '');
  const newName = await promptText('Rename note', currentName);
  if (newName === null || newName === currentName) return;
  try {
    const result = await window.api.renameNote(state.currentNotePath, newName);
    state.currentNotePath = result.path;
    els.editorTitle.textContent = displayName(result.path);
    updateTitle();
    await refreshNotes();
  } catch (err) {
    showToast('Failed to rename: ' + err.message);
  }
}

async function deleteNote() {
  if (!state.currentNotePath) return;
  const name = displayName(state.currentNotePath);
  if (!confirm(`Delete "${name}"? It will be moved to your system trash and the removal committed to history.`)) return;
  try {
    await window.api.deleteNote(state.currentNotePath);
    state.currentNotePath = null;
    state.currentNoteContent = '';
    els.editor.value = '';
    els.editor.disabled = true;
    els.editorTitle.textContent = 'No note selected';
    els.saveStatus.textContent = '';
    els.saveStatus.className = 'save-status';
    updateTitle();
    await refreshNotes();
    if (state.historyOpen) await loadHistory();
  } catch (err) {
    showToast('Failed to delete: ' + err.message);
  }
}

// ---------------------------------------------------------------------------
// History
// ---------------------------------------------------------------------------
async function toggleHistory() {
  state.historyOpen = !state.historyOpen;
  els.historyPanel.classList.toggle('hidden', !state.historyOpen);
  if (state.historyOpen) await loadHistory();
}

async function loadHistory() {
  if (!state.currentNotePath) {
    els.historyList.innerHTML = '<li class="empty">Open a note to see its history.</li>';
    return;
  }
  try {
    state.history = await window.api.getHistory(state.currentNotePath);
    renderHistory();
  } catch (err) {
    showToast('Failed to load history: ' + err.message);
  }
}

function renderHistory() {
  els.historyList.innerHTML = '';
  if (!state.history.length) {
    els.historyList.innerHTML =
      '<li class="empty">No commits yet. Your versions will appear here after the first auto-commit.</li>';
    return;
  }
  for (const commit of state.history) {
    const li = document.createElement('li');
    const btn = document.createElement('button');
    btn.className = 'history-item';
    btn.innerHTML =
      `<div class="history-date">${escapeHtml(formatDate(commit.date))}</div>` +
      `<div class="history-message">${escapeHtml(commit.message)}</div>`;
    btn.addEventListener('click', () => showVersion(commit));
    li.appendChild(btn);
    els.historyList.appendChild(li);
  }
}

function formatDate(iso) {
  if (!iso) return '';
  const d = new Date(iso.replace(' ', 'T').replace(/ ([+-]\d{4})$/, '$1'));
  if (isNaN(d.getTime())) return iso;
  return d.toLocaleString();
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

async function showVersion(commit) {
  if (!state.currentNotePath) return;
  try {
    const content = await window.api.getVersion(state.currentNotePath, commit.hash);
    state.selectedVersionContent = content;
    state.historyViewMode = 'raw';
    els.historyContent.textContent = content;
    els.historyView.dataset.hash = commit.hash;
    els.historyView.dataset.date = commit.date;
    els.historyList.classList.add('hidden');
    els.historyView.classList.remove('hidden', 'diff-mode');
    els.toggleDiff.textContent = 'Show diff vs current';
  } catch (err) {
    showToast('Failed to load version: ' + err.message);
  }
}

async function restoreVersion() {
  const hash = els.historyView.dataset.hash;
  if (!hash || !state.currentNotePath) return;
  if (!confirm('Restore this version? A new commit will be created on top of your history — nothing is lost.')) return;
  try {
    const result = await window.api.restoreVersion(state.currentNotePath, hash);
    state.currentNoteContent = result.content;
    els.editor.value = result.content;
    els.saveStatus.textContent = 'Restored';
    els.saveStatus.className = 'save-status saved';
    els.historyView.classList.add('hidden');
    els.historyList.classList.remove('hidden');
    await loadHistory();
    await refreshNotes();
  } catch (err) {
    showToast('Failed to restore: ' + err.message);
  }
}

// ---------------------------------------------------------------------------
// Diff (optional feature — simple line-based LCS diff)
// ---------------------------------------------------------------------------
function lineDiff(a, b) {
  const aLines = a.split('\n');
  const bLines = b.split('\n');
  const m = aLines.length;
  const n = bLines.length;

  // Dynamic programming table for LCS length.
  const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      if (aLines[i - 1] === bLines[j - 1]) dp[i][j] = dp[i - 1][j - 1] + 1;
      else dp[i][j] = Math.max(dp[i - 1][j], dp[i][j - 1]);
    }
  }

  // Backtrack.
  const ops = [];
  let i = m, j = n;
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && aLines[i - 1] === bLines[j - 1]) {
      ops.unshift({ type: 'same', line: aLines[i - 1] });
      i--; j--;
    } else if (j > 0 && (i === 0 || dp[i][j - 1] >= dp[i - 1][j])) {
      ops.unshift({ type: 'add', line: bLines[j - 1] });
      j--;
    } else {
      ops.unshift({ type: 'del', line: aLines[i - 1] });
      i--;
    }
  }
  return ops;
}

function renderDiff(oldText, newText) {
  const ops = lineDiff(oldText, newText);
  return ops
    .map((op) => {
      if (op.type === 'same') return `  ${op.line}`;
      if (op.type === 'add') return `+ ${op.line}`;
      return `- ${op.line}`;
    })
    .join('\n');
}

function toggleDiff() {
  if (state.historyViewMode === 'diff') {
    state.historyViewMode = 'raw';
    els.historyContent.textContent = state.selectedVersionContent;
    els.historyView.classList.remove('diff-mode');
    els.toggleDiff.textContent = 'Show diff vs current';
  } else {
    const diff = renderDiff(state.selectedVersionContent, els.editor.value);
    els.historyContent.textContent = diff || '(no differences)';
    state.historyViewMode = 'diff';
    els.historyView.classList.add('diff-mode');
    els.toggleDiff.textContent = 'Show version content';
  }
}

// ---------------------------------------------------------------------------
// Save indicator
// ---------------------------------------------------------------------------
function setSavedIndicator() {
  els.saveStatus.textContent = 'Saved';
  els.saveStatus.className = 'save-status saved';
  setTimeout(() => {
    if (els.saveStatus.textContent === 'Saved') {
      els.saveStatus.textContent = '';
      els.saveStatus.className = 'save-status';
    }
  }, 2000);
}

// ---------------------------------------------------------------------------
// Event wiring
// ---------------------------------------------------------------------------
function wireEvents() {
  // Welcome screen
  els.chooseFolder.addEventListener('click', async () => {
    try {
      const folder = await window.api.chooseFolder();
      if (!folder) return;
      const result = await window.api.setNotesFolder(folder);
      state.notesFolder = result.folder;
      els.folderName.textContent = result.folder.split(/[\/\\]/).pop() || result.folder;
      showMain();
      await refreshNotes();
    } catch (err) {
      showToast('Failed to set folder: ' + err.message);
    }
  });

  // Sidebar
  els.newNote.addEventListener('click', newNote);
  els.renameNote.addEventListener('click', renameNote);
  els.deleteNote.addEventListener('click', deleteNote);
  els.changeFolder.addEventListener('click', changeFolder);

  // Theme toggle
  els.toggleTheme.addEventListener('click', toggleTheme);

  // Editor
  els.editor.addEventListener('input', onEditorInput);

  // History
  els.toggleHistory.addEventListener('click', toggleHistory);
  els.closeHistory.addEventListener('click', () => {
    state.historyOpen = false;
    els.historyPanel.classList.add('hidden');
  });
  els.backToHistory.addEventListener('click', () => {
    els.historyView.classList.add('hidden');
    els.historyList.classList.remove('hidden');
    state.historyViewMode = 'raw';
  });
  els.toggleDiff.addEventListener('click', toggleDiff);
  els.restoreVersion.addEventListener('click', restoreVersion);

  // Keyboard shortcuts
  document.addEventListener('keydown', (e) => {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === 's') {
      e.preventDefault();
      if (state.currentNotePath) {
        els.saveStatus.textContent = 'Saving…';
        els.saveStatus.className = 'save-status saving';
        window.api.saveAndCommit().catch((err) => showToast('Save failed: ' + err.message));
      }
    }
    if (mod && e.key.toLowerCase() === 'n') {
      e.preventDefault();
      newNote();
    }
    if (mod && e.shiftKey && e.key.toLowerCase() === 't') {
      e.preventDefault();
      toggleTheme();
    }
  });

  // Main-process events
  window.api.onNoteSaved(() => setSavedIndicator());

  window.api.onCommitDone(() => {
    if (state.historyOpen) loadHistory();
  });

  window.api.onExternalChange(({ path, content }) => {
    if (path === state.currentNotePath) {
      state.currentNoteContent = content;
      els.editor.value = content;
      showToast('File changed on disk — reloaded', 'info');
    }
  });

  window.api.onAppFocus(async () => {
    await refreshNotes();
    if (state.currentNotePath) {
      try {
        const disk = await window.api.readNote(state.currentNotePath);
        if (disk !== els.editor.value) {
          state.currentNoteContent = disk;
          els.editor.value = disk;
        }
      } catch {
        // Current note was removed externally
        state.currentNotePath = null;
        els.editor.value = '';
        els.editor.disabled = true;
        els.editorTitle.textContent = 'No note selected';
        updateTitle();
        renderNoteList();
      }
    }
  });

  window.api.onError(({ message }) => showToast(message));
}

// ---------------------------------------------------------------------------
// Startup
// ---------------------------------------------------------------------------
async function init() {
  wireEvents();
  try {
    const config = await window.api.getConfig();

    if (!config.gitInstalled) {
      showGitMissing(config.platform);
      return;
    }

    // Apply saved theme
    if (config.theme) {
      applyTheme(config.theme);
    }

    if (!config.notesFolder) {
      showWelcome(
        'Welcome to Notepad',
        'Choose a folder for your notes. Every change is automatically versioned with Git, so you can always go back in time.',
        'Choose folder…'
      );
      return;
    }

    state.notesFolder = config.notesFolder;
    els.folderName.textContent = config.notesFolder.split(/[\/\\]/).pop() || config.notesFolder;
    showMain();
    await refreshNotes();

    // Open the most recently modified note if there is one.
    if (state.notes.length) await openNote(state.notes[0].path);
  } catch (err) {
    showToast('Startup error: ' + err.message);
  }
}

init();