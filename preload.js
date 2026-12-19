// Exposes a small, explicit API to the app UI. No Node access leaks into the page.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('studio', {
  isElectron: true,
  appVersion: () => ipcRenderer.invoke('app:version'),
  readContent: (rel) => ipcRenderer.invoke('content:read', rel),
  loadProgress:() => ipcRenderer.invoke('progress:load'),
  saveProgress: (data) => ipcRenderer.invoke('progress:save', data),
  progressPath: () => ipcRenderer.invoke('progress:path'),
  exportProgress: (data) => ipcRenderer.invoke('progress:export', data),
  importProgress: () => ipcRenderer.invoke('progress:import'),
  openExternal: (url) => ipcRenderer.invoke('open-external', url),
  checkEnvironment: (opts) => ipcRenderer.invoke('env:check', opts),
  copyText: (text) => ipcRenderer.invoke('clipboard:write', text),
  clearDatabricksSession: () => ipcRenderer.invoke('databricks:clear-session'),
  onGoogleBlocked: (cb) => ipcRenderer.on('auth:google-blocked', () => cb()),
  checkForUpdates: () => ipcRenderer.invoke('update:check'),
  installUpdate: () => ipcRenderer.invoke('update:install'),
  onUpdateAvailable: (cb) => ipcRenderer.on('update:available', (_e, info) => cb(info)),
});
