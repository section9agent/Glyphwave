// Bridge between the Glyphwave window and the main process.
const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('gw', {
  fonts: {
    status: () => ipcRenderer.invoke('fonts:status'),
    rebuild: () => ipcRenderer.invoke('fonts:rebuild'),
    list: () => ipcRenderer.invoke('fonts:list'),
    rank: (query, opts) => ipcRenderer.invoke('fonts:rank', query, opts),
    guess: (query) => ipcRenderer.invoke('fonts:guess', query),
    signature: (fontId, chars) => ipcRenderer.invoke('fonts:signature', fontId, chars),
    bytes: (file) => ipcRenderer.invoke('fonts:bytes', file),
    showInFolder: (file) => ipcRenderer.invoke('fonts:showInFolder', file),
    saveCopy: (file) => ipcRenderer.invoke('fonts:saveCopy', file),
    folders: () => ipcRenderer.invoke('fonts:folders'),
    addFolder: () => ipcRenderer.invoke('fonts:addFolder'),
    removeFolder: (dir) => ipcRenderer.invoke('fonts:removeFolder', dir),
    onEvent: (fn) => ipcRenderer.on('fonts:event', (_e, m) => fn(m)),
  },
  online: {
    status: () => ipcRenderer.invoke('online:status'),
    start: (categories) => ipcRenderer.invoke('online:start', categories),
    stop: () => ipcRenderer.invoke('online:stop'),
    remove: () => ipcRenderer.invoke('online:remove'),
    onEvent: (fn) => ipcRenderer.on('online:event', (_e, m) => fn(m)),
  },
  openWeb: (url) => ipcRenderer.invoke('shell:openWeb', url),
  openImage: () => ipcRenderer.invoke('dialog:openImage'),
  readImage: (p) => ipcRenderer.invoke('file:readImage', p),
  pathForFile: (file) => (webUtils && webUtils.getPathForFile ? webUtils.getPathForFile(file) : file.path),
  save: (opts) => ipcRenderer.invoke('dialog:save', opts),
  openFile: (opts) => ipcRenderer.invoke('dialog:openFile', opts),
  showItem: (p) => ipcRenderer.invoke('shell:showItem', p),
  toTTF: (bytes) => ipcRenderer.invoke('font:toTTF', bytes),
  sets: {
    list: () => ipcRenderer.invoke('sets:list'),
    load: (id) => ipcRenderer.invoke('sets:load', id),
    save: (set) => ipcRenderer.invoke('sets:save', set),
    remove: (id) => ipcRenderer.invoke('sets:delete', id),
  },
  info: () => ipcRenderer.invoke('app:info'),
});
