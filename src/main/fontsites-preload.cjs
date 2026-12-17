// Bridge for the toolbar of the free-font-site window (the sites themselves get no bridge).
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('sites', {
  nav: (cmd, arg) => ipcRenderer.send('sites:nav', cmd, arg),
  onState: (fn) => ipcRenderer.on('sites:state', (_e, m) => fn(m)),
});
