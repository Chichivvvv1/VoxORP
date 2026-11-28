const { app, BrowserWindow, globalShortcut, ipcMain, Tray, Menu, nativeImage, session } = require('electron');
const http = require('http');
const fs = require('fs');
const path = require('path');

let autoUpdater = null;
try {
  ({ autoUpdater } = require('electron-updater'));
} catch {
  autoUpdater = null;
}

let mainWindow = null;
let tray = null;
let localServer = null;
let currentShortcut = 'F9';

const SERVER_URL = process.env.VOXLINK_SERVER_URL || 'http://localhost:3000';
const CHROME_COMPAT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.webmanifest': 'application/manifest+json',
};

function startDistHttpServer(distDir) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
      const safeRel = path.normalize(urlPath).replace(/^(\.\.[/\\])+/, '');
      let filePath = path.join(distDir, safeRel === '/' || safeRel === '\\' ? 'index.html' : safeRel);

      if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        filePath = path.join(distDir, 'index.html');
      }

      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
        'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=31536000',
      });
      fs.createReadStream(filePath).pipe(res);
    });

    server.on('error', () => {
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        resolve(`http://localhost:${addr.port}`);
      });
    });

    server.listen(45821, '127.0.0.1', () => {
      resolve('http://localhost:45821');
    });

    localServer = server;
    setTimeout(() => {
      if (!localServer.listening) reject(new Error('Local server failed to start'));
    }, 5000);
  });
}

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

async function createWindow() {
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

  // Allow Firebase Google Sign-In popup windows with clean Chrome UA & opener intact
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (
      url.startsWith('about:blank') ||
      url.includes('firebaseapp.com') ||
      url.includes('accounts.google.com') ||
      url.includes('google.com')
    ) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 500,
          height: 660,
          autoHideMenuBar: true,
          backgroundColor: '#FFFFFF',
          webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
          },
        },
      };
    }
    return { action: 'deny' };
  });

  mainWindow.webContents.on('did-create-window', (childWindow) => {
    childWindow.webContents.setUserAgent(CHROME_COMPAT_UA);
  });

  if (app.isPackaged) {
    const distDir = path.join(__dirname, '..', 'dist');
    const localUrl = await startDistHttpServer(distDir);
    await mainWindow.loadURL(localUrl);
  } else {
    await mainWindow.loadURL(SERVER_URL);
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

app.whenReady().then(async () => {
  await createWindow();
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
  if (localServer) {
    try {
      localServer.close();
    } catch {
      // ignore
    }
  }
});

app.on('activate', () => {
  if (mainWindow) {
    mainWindow.show();
  } else {
    void createWindow();
  }
});
