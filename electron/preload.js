const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('electronAPI', {
  selectWeChatDataDir: () => ipcRenderer.invoke('select-wechat-data-dir'),
  startWechatExport: () => ipcRenderer.invoke('start-wechat-export'),
  getAppDataPath: () => ipcRenderer.invoke('get-app-data-path'),
  saveJson: (filePath, data) => ipcRenderer.invoke('save-json', filePath, data),
  readJson: (filePath) => ipcRenderer.invoke('read-json', filePath),
  copyFile: (src, destDir, newName) => ipcRenderer.invoke('copy-file', src, destDir, newName),
  selectImageFile: () => ipcRenderer.invoke('select-image-file'),
  deleteFile: (filePath) => ipcRenderer.invoke('delete-file', filePath),
  listFiles: (dirPath) => ipcRenderer.invoke('list-files', dirPath),
  readFileAsBase64: (filePath) => ipcRenderer.invoke('read-file-as-base64', filePath),
  onBeforeClose: (callback) => ipcRenderer.on('before-close', callback),
  confirmClose: () => ipcRenderer.invoke('confirm-close')
})
