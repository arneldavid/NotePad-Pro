// preload.js
// Safe bridge between the renderer and the main process.
// contextIsolation is ON and nodeIntegration is OFF, so the renderer only
// gets exactly what we expose here.

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  // Config
  getConfig: () => ipcRenderer.invoke('config:get'),
  chooseFolder: () => ipcRenderer.invoke('config:chooseFolder'),
  setNotesFolder: (folder) => ipcRenderer.invoke('config:setNotesFolder', folder),
  setTheme: (theme) => ipcRenderer.invoke('config:setTheme', theme),

  // Notes
  listNotes: () => ipcRenderer.invoke('notes:list'),
  openNote: (path) => ipcRenderer.invoke('note:open', path),
  readNote: (path) => ipcRenderer.invoke('note:read', path),
  createNote: (name) => ipcRenderer.invoke('note:create', name),
  renameNote: (path, newName) => ipcRenderer.invoke('note:rename', path, newName),
  deleteNote: (path) => ipcRenderer.invoke('note:delete', path),
  updateNote: (path, content) => ipcRenderer.send('note:update', { path, content }),
  saveAndCommit: () => ipcRenderer.invoke('note:saveAndCommit'),

  // History
  getHistory: (path) => ipcRenderer.invoke('git:history', path),
  getVersion: (path, hash) => ipcRenderer.invoke('git:show', path, hash),
  restoreVersion: (path, hash) => ipcRenderer.invoke('git:restore', path, hash),

  // Events from main
  onNoteSaved: (cb) => ipcRenderer.on('note:saved', (_e, data) => cb(data)),
  onCommitDone: (cb) => ipcRenderer.on('commit:done', (_e, data) => cb(data)),
  onExternalChange: (cb) => ipcRenderer.on('note:externalChange', (_e, data) => cb(data)),
  onAppFocus: (cb) => ipcRenderer.on('app:focus', (_e, data) => cb(data)),
  onError: (cb) => ipcRenderer.on('app:error', (_e, data) => cb(data)),
});