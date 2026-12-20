// Bridge for the API-key setup window only. The main app window has no preload.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('gev', {
  getConfig: () => ipcRenderer.invoke('gev:get-config'),
  saveConfig: (values) => ipcRenderer.invoke('gev:save-config', values),
  openExternal: (url) => ipcRenderer.invoke('gev:open-external', url),
});
