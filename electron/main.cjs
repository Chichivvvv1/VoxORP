const { app, BrowserWindow, globalShortcut, ipcMain, Tray, Menu, nativeImage, session } = require('electron');
const path = require('path');

let autoUpdater = null;
try {
  ({ autoUpdater } = require('electron-updater'));
} catch {
  autoUpdater = null;
}

let mainWindow = null;
let tray = null;
let currentShortcut = 'F9';

const SERVER_URL = process.env.VOXLINK_SERVER_URL || 'http://localhost:3000';

function sendUpdateStatus(payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('voxlink:update-status', payload);
  }
}

function setupAutoUpdater() {
  if (!autoUpdater || !app.isPackaged) return;

  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;

  autoUpdater.on('update-available', (info) => {
    sendUpdateStatus({ state: 'downloading', version: info.version });
  });

  autoUpdater.on('update-downloaded', (info) => {
    sendUpdateStatus({ state: 'ready', version: info.version });
  });

  autoUpdater.on('error', () => {
    // Silent fallback when offline or rate-limited
  });

  const check = () => {
    autoUpdater.checkForUpdates().catch(() => {});
  };

  setTimeout(check, 3000);
  setInterval(check, 5 * 60 * 1000);
}

function registerPttShortcut(accelerator) {
  globalShortcut.unregisterAll();
  if (!accelerator) return false;
  try {
    const ok = globalShortcut.register(accelerator, () => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('voxlink:global-ptt-triggered');
      }
    });
    if (ok) currentShortcut = accelerator;
    return ok;
  } catch (err) {
    console.error('Failed to register global shortcut:', accelerator, err);
    return false;
  }
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1180,
    height: 780,
    minWidth: 380,
    minHeight: 560,
    backgroundColor: '#0C0E12',
    title: 'VoxLink PTT',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });

  session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
    if (permission === 'media' || permission === 'audioCapture') {
      callback(true);
      return;
    }
    callback(false);
  });

  if (app.isPackaged) {
    mainWindow.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  } else {
    mainWindow.loadURL(SERVER_URL);
  }

  mainWindow.on('close', (event) => {
    if (!app.isQuitting) {
      event.preventDefault();
      mainWindow.hide();
    }
  });
}

function createTray() {
  const iconPath = path.join(__dirname, '..', 'public', 'pwa-192x192.png');
  const icon = nativeImage.createFromPath(iconPath).resize({ width: 18, height: 18 });
  tray = new Tray(icon);
  const contextMenu = Menu.buildFromTemplate([
    {
      label: 'Ouvrir VoxLink PTT',
      click: () => {
        if (mainWindow) {
          mainWindow.show();
          mainWindow.focus();
        }
      },
    },
    {
      label: 'Basculer le micro (PTT)',
      click: () => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('voxlink:global-ptt-triggered');
        }
      },
    },
    { type: 'separator' },
    {
      label: 'Quitter',
      click: () => {
        app.isQuitting = true;
        app.quit();
      },
    },
  ]);
  tray.setToolTip('VoxLink PTT — Actif en arrière-plan');
  tray.setContextMenu(contextMenu);
  tray.on('click', () => {
    if (mainWindow) {
      mainWindow.isVisible() ? mainWindow.hide() : mainWindow.show();
    }
  });
}

app.whenReady().then(() => {
  createWindow();
  createTray();
  registerPttShortcut(currentShortcut);
  setupAutoUpdater();

  ipcMain.handle('voxlink:register-ptt', (_event, accelerator) => {
    return registerPttShortcut(accelerator);
  });

  ipcMain.handle('voxlink:always-on-top', (_event, enabled) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.setAlwaysOnTop(Boolean(enabled), 'floating');
    }
  });

  ipcMain.handle('voxlink:mini-mode', (_event, enabled) => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (enabled) {
      mainWindow.setSize(360, 480, true);
      mainWindow.setAlwaysOnTop(true, 'floating');
    } else {
      mainWindow.setAlwaysOnTop(false);
      mainWindow.setSize(1180, 780, true);
    }
  });

  ipcMain.handle('voxlink:install-update', () => {
    if (autoUpdater) {
      app.isQuitting = true;
      autoUpdater.quitAndInstall(false, true);
    }
  });
});

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
});

app.on('activate', () => {
  if (mainWindow) {
    mainWindow.show();
  } else {
    createWindow();
  }
});
