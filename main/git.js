// main/git.js
// All Git operations live here. Everything shells out to the real `git`
// binary via child_process.execFile — we never reimplement Git.
//
// IMPORTANT: write operations are serialized through a single queue so that
// two commits can never race and cause .git/index.lock errors.

const { execFile } = require('child_process');
const path = require('path');
const fs = require('fs');
const { shell } = require('electron');

// ---------------------------------------------------------------------------
// Serialization queue. `enqueue(fn)` runs `fn` after all previously-queued
// operations finish. Reads (log/show/diff) don't need the queue because git
// handles concurrent reads safely — only writes (add/commit) need it.
// ---------------------------------------------------------------------------
let queue = Promise.resolve();

function enqueue(fn) {
  const result = queue.then(() => fn());
  // Swallow errors on the queue itself so a failure can't break the chain.
  queue = result.then(() => {}, () => {});
  return result;
}

// ---------------------------------------------------------------------------
// Low-level runner. Resolves with stdout (string) on success, rejects with a
// meaningful Error on non-zero exit.
// ---------------------------------------------------------------------------
function runGit(args, cwd) {
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      args,
      { cwd, maxBuffer: 20 * 1024 * 1024, windowsHide: true },
      (err, stdout, stderr) => {
        if (err) {
          const msg = (stderr && stderr.toString().trim()) || err.message || 'git failed';
          reject(new Error(msg));
        } else {
          resolve(stdout.toString());
        }
      }
    );
  });
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function toRelPath(folder, absPath) {
  // Git prefers forward slashes on all platforms.
  return path.relative(folder, absPath).split(path.sep).join('/');
}

function formatTimestamp(date) {
  const pad = (n) => String(n).padStart(2, '0');
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
    `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
  );
}

// ---------------------------------------------------------------------------
// Install check
// ---------------------------------------------------------------------------
async function isGitInstalled() {
  try {
    await runGit(['--version'], process.cwd());
    return true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Initialize a folder as a Git repo (idempotent).
//   - runs `git init` if needed
//   - writes a sensible .gitignore
//   - sets a LOCAL identity only (never touches global config)
//   - creates an initial commit if the repo is empty
// ---------------------------------------------------------------------------
async function initRepo(folder) {
  return enqueue(async () => {
    const gitDir = path.join(folder, '.git');
    if (!fs.existsSync(gitDir)) {
      await runGit(['init'], folder);
    }

    const gitignorePath = path.join(folder, '.gitignore');
    if (!fs.existsSync(gitignorePath)) {
      fs.writeFileSync(
        gitignorePath,
        [
          'node_modules/',
          '.DS_Store',
          'Thumbs.db',
          '*.tmp',
          '.notepad-config.json',
        ].join('\n') + '\n'
      );
    }

    // Local identity — check and set only if missing.
    let name = '';
    try {
      name = (await runGit(['config', '--local', 'user.name'], folder)).trim();
    } catch {}
    if (!name) await runGit(['config', '--local', 'user.name', 'Notepad'], folder);

    let email = '';
    try {
      email = (await runGit(['config', '--local', 'user.email'], folder)).trim();
    } catch {}
    if (!email) await runGit(['config', '--local', 'user.email', 'notepad@local'], folder);

    // Initial commit if there is no HEAD yet.
    let hasHead = false;
    try {
      await runGit(['rev-parse', '--verify', 'HEAD'], folder);
      hasHead = true;
    } catch {}
    if (!hasHead) {
      await runGit(['add', '-A'], folder);
      try {
        await runGit(['commit', '-m', 'Initial commit'], folder);
      } catch (err) {
        if (!err.message.includes('nothing to commit')) throw err;
      }
    }
  });
}

// ---------------------------------------------------------------------------
// Commit primitive (queued). `git status --porcelain` gate keeps us from
// creating empty commits.
// ---------------------------------------------------------------------------
function commit(folder, message) {
  return enqueue(async () => {
    const status = await runGit(['status', '--porcelain'], folder);
    if (!status.trim()) return { committed: false };

    await runGit(['add', '-A'], folder);
    try {
      await runGit(['commit', '-m', message], folder);
    } catch (err) {
      if (err.message.includes('nothing to commit')) return { committed: false };
      throw err;
    }
    return { committed: true, message };
  });
}

// Build the auto/manual commit message and delegate to `commit`.
function autoCommit(folder, absPath, type = 'Auto') {
  const filename = path.basename(absPath);
  const ts = formatTimestamp(new Date());
  const message =
    type === 'Manual'
      ? `Manual save: ${filename} — ${ts}`
      : `Auto: ${filename} — ${ts}`;
  return commit(folder, message);
}

// ---------------------------------------------------------------------------
// Read-only operations (not queued — safe to run concurrently)
// ---------------------------------------------------------------------------
async function history(folder, absPath) {
  const relPath = toRelPath(folder, absPath);
  const out = await runGit(
    ['log', '--follow', '--format=%H|%ci|%s', '--', relPath],
    folder
  );
  return out
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [hash, date, ...rest] = line.split('|');
      return { hash, date, message: rest.join('|') };
    });
}

async function show(folder, absPath, hash) {
  const relPath = toRelPath(folder, absPath);
  // Note: if the file was renamed in history, `--follow` in log may point at
  // an older path. We use the current path; if it doesn't exist at that
  // commit git will error and the renderer shows a toast.
  return await runGit(['show', `${hash}:${relPath}`], folder);
}

// ---------------------------------------------------------------------------
// Restore (queued). Never rewrites history — always creates a NEW commit on
// top. Content is written back to disk first, then committed normally.
// ---------------------------------------------------------------------------
function restore(folder, absPath, hash) {
  return enqueue(async () => {
    const relPath = toRelPath(folder, absPath);
    const content = await runGit(['show', `${hash}:${relPath}`], folder);
    fs.writeFileSync(absPath, content, 'utf8');

    let dateStr = '';
    try {
      dateStr = (await runGit(['show', '-s', '--format=%ci', hash], folder))
        .trim()
        .slice(0, 19); // "YYYY-MM-DD HH:mm:ss"
    } catch {}

    const message = `Restored version from ${dateStr || 'previous commit'}`;
    await runGit(['add', '-A'], folder);
    try {
      await runGit(['commit', '-m', message], folder);
    } catch (err) {
      if (!err.message.includes('nothing to commit')) throw err;
    }
    return { content, message };
  });
}

// ---------------------------------------------------------------------------
// Delete (queued). Moves the file to the OS trash and commits the removal.
// ---------------------------------------------------------------------------
function deleteNote(folder, absPath) {
  return enqueue(async () => {
    await shell.trashItem(absPath);
    const message = `Deleted: ${path.basename(absPath)} — ${formatTimestamp(new Date())}`;
    await runGit(['add', '-A'], folder);
    try {
      await runGit(['commit', '-m', message], folder);
    } catch (err) {
      if (!err.message.includes('nothing to commit')) throw err;
    }
    return { ok: true };
  });
}

module.exports = {
  isGitInstalled,
  initRepo,
  commit,
  autoCommit,
  history,
  show,
  restore,
  deleteNote,
  toRelPath,
  formatTimestamp,
};