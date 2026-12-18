# Notepad

A desktop note-taking app with **automatic, reliable version history powered by real Git**. You pick a folder, write notes, and every change is committed in the background. No git commands, ever.

## Requirements

- **Node.js** 16 or newer (comes with npm)
- **Git** — must be installed and available on your `PATH`

### Installing Git

| OS | How |
|----|-----|
| **macOS** | `brew install git` (or it's already installed if you have Xcode Command Line Tools) |
| **Windows** | Download the installer from <https://git-scm.com/download/win> and run it. |
| **Linux** | `sudo apt install git` (Debian/Ubuntu) or `sudo dnf install git` (Fedora) |

Verify with `git --version` in a terminal. The app will show a clear error screen if Git is missing.

## Running the app

```bash
npm install
npm start
```

On first launch you'll be asked to choose a notes folder. If it isn't already a Git repository, Notepad runs `git init` for you and creates a `.gitignore`.

## Packaging

```bash
npm run dist          # build for your current OS
npm run dist:win      # Windows (nsis installer)
npm run dist:mac      # macOS (dmg + zip)
npm run dist:linux    # Linux (AppImage)
```

Output goes to `dist/`.

## How the auto-commit works

1. **You type.** Every keystroke is sent to the main process, which holds the latest content in memory.
2. **Auto-save (500 ms).** After you stop typing for half a second, the file is written to disk. A small "Saving…" indicator becomes "Saved".
3. **Auto-commit (30 s).** 30 seconds after the last write, the app runs `git add -A` and `git commit`. The commit message looks like:
   ```
   Auto: my-note.md — 2024-01-15 10:30:42
   ```
   If nothing changed (checked with `git status --porcelain`) the commit is skipped — no empty commits.
4. **Immediate commits.** The pending commit is flushed right away when:
   - you press **Ctrl/Cmd+S** — message becomes `Manual save: <file> — <timestamp>`
   - the window loses focus (**blur**)
   - the app **quits**

All Git operations are serialized through a single queue, so two commits can never race and hit `.git/index.lock`.

## History panel

Click **History** to see every commit that touched the open note. Click a commit to see its content, optionally compare it to the current file with **Show diff vs current**, and click **Restore this version** to bring it back.

Restoring never rewrites history — it writes the old content back to disk and creates a **new commit** on top (`Restored version from <date>`). You can always undo by restoring an even newer commit.

## Safety notes

- The app **never** runs destructive Git commands: no `reset --hard`, no force-push, no history rewriting, no branch deletion.
- Deleting a note moves the file to the **OS trash** and commits the removal — never a permanent delete.
- Every Git failure surfaces as a non-blocking toast.
- Your global Git config is never touched — a local `user.name = "Notepad"` / `user.email = "notepad@local"` is set only inside your notes repo, and only if you don't already have a local identity.

## File structure

```
main/
  main.js      Electron main process, IPC handlers, auto-save/commit orchestration
  git.js       All git operations (serialized queue, execFile)
preload.js     Safe IPC bridge (contextIsolation ON, nodeIntegration OFF)
renderer/
  index.html   Layout
  styles.css   Styling
  renderer.js  UI logic
```

## Where things are stored

- **Your notes** — the folder you chose, as plain `.md` files
- **App preferences** — Electron's per-user data directory, via `electron-store` (never inside your notes folder)