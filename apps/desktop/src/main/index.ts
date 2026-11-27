// Processo principal: janela, IPC e setDisplayMediaRequestHandler.

import { app, BrowserWindow, clipboard, ipcMain, session, shell } from 'electron';
import { join } from 'node:path';
import { IPC } from '../preload/api';
import { audioSupport, listAudioProcesses, processForSource, startProcessAudio, stopProcessAudio } from './audio';
import { getSourceById, listSources } from './windows';

const LOG = '[capture]';

let mainWindow: BrowserWindow | null = null;
let selectedSourceId: string | null = null;

function createWindow(): void {
  const win = new BrowserWindow({
    width: 1180,
    height: 780,
    minWidth: 860,
    minHeight: 560,
    title: 'Telão',
    backgroundColor: '#0d0f14',
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // a transmissão não pode engasgar quando a janela do Telão fica em segundo plano
      backgroundThrottling: false,
    },
  });
  mainWindow = win;

  win.once('ready-to-show', () => win.show());
  win.on('focus', () => win.flashFrame(false));
  win.on('closed', () => {
    mainWindow = null;
  });

  // links externos abrem no navegador; nada de janelas novas dentro do app
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (ev) => ev.preventDefault());

  const devUrl = process.env['ELECTRON_RENDERER_URL'];
  if (!app.isPackaged && devUrl) {
    void win.loadURL(devUrl);
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'));
  }
}

function registerIpc(): void {
  ipcMain.handle(IPC.listSources, () => listSources());

  ipcMain.handle(IPC.selectSource, (_ev, id: unknown) => {
    if (typeof id !== 'string' || !/^(window|screen):[\d:]+$/.test(id)) {
      throw new Error('id de fonte inválido');
    }
    selectedSourceId = id;
  });

  ipcMain.handle(IPC.copyText, (_ev, text: unknown) => {
    if (typeof text === 'string') clipboard.writeText(text.slice(0, 2000));
  });

  ipcMain.handle(IPC.requestAttention, () => {
    if (mainWindow && !mainWindow.isFocused()) mainWindow.flashFrame(true);
  });

  ipcMain.handle(IPC.audioSupport, () => audioSupport());
  ipcMain.handle(IPC.processForSource, (_ev, sourceId: unknown) =>
    typeof sourceId === 'string' ? processForSource(sourceId) : null,
  );
  ipcMain.handle(IPC.listAudioProcesses, () => listAudioProcesses());
  ipcMain.handle(IPC.startProcessAudio, (ev, pid: unknown) => {
    if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) throw new Error('pid inválido');
    startProcessAudio(ev.sender, pid);
  });
  ipcMain.handle(IPC.stopProcessAudio, () => stopProcessAudio());
}

function setupCapture(): void {
  const ses = session.defaultSession;

  // getDisplayMedia() no renderer cai aqui; respondemos com a fonte escolhida na UI.
  ses.setDisplayMediaRequestHandler(
    (request, callback) => {
      void (async () => {
        try {
          const source = selectedSourceId ? await getSourceById(selectedSourceId) : null;
          if (!source) {
            callback({});
            return;
          }
          console.info(LOG, 'capturando', source.id, source.name);
          // Áudio do sistema inteiro (fallback). O áudio por processo vem do addon, fora do getDisplayMedia.
          callback(request.audioRequested ? { video: source, audio: 'loopback' } : { video: source });
        } catch (err) {
          console.error(LOG, 'falha no display media handler', err);
          callback({});
        }
      })();
    },
    { useSystemPicker: false },
  );

  // só as permissões que o app usa
  const allowed = new Set(['media', 'display-capture', 'clipboard-sanitized-write', 'fullscreen']);
  ses.setPermissionRequestHandler((_wc, permission, callback) => callback(allowed.has(permission)));
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  void app.whenReady().then(() => {
    setupCapture();
    registerIpc();
    createWindow();
  });

  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', () => stopProcessAudio());
}
