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
  onGlobalPttPressed: (callback) => {
    const handler = () => callback();
    ipcRenderer.on('voxlink:global-ptt-triggered', handler);
    return () => ipcRenderer.removeListener('voxlink:global-ptt-triggered', handler);
  },
});
