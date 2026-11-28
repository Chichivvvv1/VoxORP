const { contextBridge, ipcRenderer } = require('electron');

const platformMap = {
  win32: 'windows',
  darwin: 'macos',
  linux: 'linux',
};

contextBridge.exposeInMainWorld('voxlinkDesktop', {
  isElectron: true,
  platform: platformMap[process.platform] || 'web',
  registerGlobalPtt: (accelerator) => ipcRenderer.invoke('voxlink:register-ptt', accelerator),
  setAlwaysOnTop: (enabled) => ipcRenderer.invoke('voxlink:always-on-top', enabled),
  setMiniMode: (enabled) => ipcRenderer.invoke('voxlink:mini-mode', enabled),
  installUpdate: () => ipcRenderer.invoke('voxlink:install-update'),
  onGlobalPttPressed: (callback) => {
    const handler = () => callback();
    ipcRenderer.on('voxlink:global-ptt-triggered', handler);
    return () => ipcRenderer.removeListener('voxlink:global-ptt-triggered', handler);
  },
  onUpdateStatus: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('voxlink:update-status', handler);
    return () => ipcRenderer.removeListener('voxlink:update-status', handler);
  },
});
