const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const { registerConversionHandlers } = require('./main/conversion-ipc');
const { isTrustedUrl, requireAbsolutePath, safeExternalUrl } = require('./main/validation');

// Load sharp with proper path for packaged app
let sharp;
try {
  // Try loading from unpacked resources first (packaged app)
  const resourcesPath = process.resourcesPath;
  const sharpPath = path.join(resourcesPath, 'sharp');
  if (fs.existsSync(sharpPath)) {
    sharp = require(sharpPath);
  } else {
    sharp = require('sharp');
  }
} catch (error) {
  console.log('Loading sharp from default location');
  sharp = require('sharp');
}

// Handle Squirrel events on Windows
if (process.platform === 'win32') {
  const handleSquirrelEvent = () => {
    if (process.argv.length === 1) {
      return false;
    }

    const appFolder = path.resolve(process.execPath, '..');
    const rootAtomFolder = path.resolve(appFolder, '..');
    const updateDotExe = path.resolve(path.join(rootAtomFolder, 'Update.exe'));
    const exeName = path.basename(process.execPath);

    const spawn = (command, args) => {
      let spawnedProcess;
      try {
        spawnedProcess = require('child_process').spawn(command, args, { detached: true });
      } catch (error) {
        console.error('Error spawning process:', error);
      }
      return spawnedProcess;
    };

    const squirrelEvent = process.argv[1];
    switch (squirrelEvent) {
      case '--squirrel-install':
      case '--squirrel-updated':
        // Create desktop and start menu shortcuts
        spawn(updateDotExe, ['--createShortcut', exeName]);
        setTimeout(app.quit, 1000);
        return true;

      case '--squirrel-uninstall':
        // Remove desktop and start menu shortcuts
        spawn(updateDotExe, ['--removeShortcut', exeName]);
        setTimeout(app.quit, 1000);
        return true;

      case '--squirrel-obsolete':
        app.quit();
        return true;
    }

    return false;
  };

  if (handleSquirrelEvent()) {
    // Squirrel event handled, exit early
    process.exit(0);
  }
}

// FFmpeg comes from ffmpeg-static (static GPL build downloaded for the host
// platform at npm install time). ffmpeg-static honours FFMPEG_BIN; the packaged
// app always runs the binary it ships with.
if (app.isPackaged) delete process.env.FFMPEG_BIN;
const ffmpegStaticPath = require('ffmpeg-static');
// In the packaged app the binary is unpacked next to app.asar (see
// forge.config.js); a path inside app.asar cannot be spawned.
const ffmpegPath = ffmpegStaticPath
  ? ffmpegStaticPath.replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`)
  : null;

let mainWindow;

const createWindow = () => {
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: '#141414',
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      preload: MAIN_WINDOW_PRELOAD_WEBPACK_ENTRY,
    },
    titleBarStyle: 'default',
    frame: true,
  });

  // The window only ever shows our own bundle. Links that try to open a new
  // window go to the system browser (https only); in-page navigation away from
  // the app is blocked.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    openExternalSafe(url);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (url !== mainWindow.webContents.getURL()) event.preventDefault();
  });

  mainWindow.loadURL(MAIN_WINDOW_WEBPACK_ENTRY);

  if (process.env.NODE_ENV === 'development') {
    mainWindow.webContents.openDevTools();
  }
};

app.on('ready', createWindow);

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    createWindow();
  }
});

// ============= IPC =============
// Paths, formats and options are validated in main/validation.js.

function assertTrustedSender(event) {
  if (!isTrustedUrl(event.senderFrame && event.senderFrame.url, MAIN_WINDOW_WEBPACK_ENTRY)) {
    throw new Error('Untrusted IPC sender');
  }
}

function openExternalSafe(url) {
  const safeUrl = safeExternalUrl(url);
  if (safeUrl) shell.openExternal(safeUrl);
  return Boolean(safeUrl);
}

const conversions = registerConversionHandlers({ ipcMain, sharp, ffmpegPath, assertTrustedSender });
app.on('before-quit', conversions.cancelAll);

ipcMain.handle('open-external', async (event, url) => {
  assertTrustedSender(event);
  return { success: openExternalSafe(url) };
});

ipcMain.handle('open-folder', async (event, folderPath) => {
  assertTrustedSender(event);
  // shell.openPath() on a file would *run* it (e.g. an .exe), so only
  // existing directories are accepted here.
  try {
    const resolved = requireAbsolutePath(folderPath, 'folder');
    if (fs.statSync(resolved).isDirectory()) {
      const error = await shell.openPath(resolved);
      return error ? { success: false, error } : { success: true };
    }
  } catch {
    // fall through
  }
  return { success: false, error: 'Folder does not exist' };
});

ipcMain.handle('select-files', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openFile', 'multiSelections'],
    filters: [
      { name: 'Images', extensions: ['jpg', 'jpeg', 'png', 'gif', 'bmp', 'webp', 'tif', 'tiff', 'svg'] },
      { name: 'Videos', extensions: ['mp4', 'avi', 'mov', 'mkv', 'webm', 'flv', 'wmv'] },
      { name: 'Documents', extensions: ['pdf', 'docx', 'txt'] },
      { name: 'All Files', extensions: ['*'] }
    ]
  });
  return result.filePaths;
});

ipcMain.handle('select-folder', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openDirectory']
  });
  return result.filePaths[0];
});

ipcMain.handle('get-system-info', async () => {
  const os = require('os');

  return {
    appVersion: app.getVersion(),
    electronVersion: process.versions.electron,
    nodeVersion: process.versions.node,
    chromiumVersion: process.versions.chrome,
    platform: os.platform(),
    arch: os.arch(),
    osVersion: os.release(),
    ffmpegPath,
    sharpVersion: `libvips ${sharp.versions.vips}`,
  };
});

ipcMain.handle('select-pdf-file', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openFile'],
    filters: [
      { name: 'PDF Files', extensions: ['pdf'] }
    ]
  });
  return result.filePaths[0];
});
