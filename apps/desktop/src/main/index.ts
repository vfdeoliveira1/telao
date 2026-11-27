// Processo principal: janela, IPC e setDisplayMediaRequestHandler.

import { app, BrowserWindow, clipboard, ipcMain, session, shell } from 'electron';
import { join } from 'node:path';
import { IPC, type AppCommand } from '../preload/api';
import { audioSupport, listAudioProcesses, processForSource, startProcessAudio, stopProcessAudio } from './audio';
import { AppTray, resourcePath } from './tray';
import { getFirstScreen, getSourceById, listSources } from './windows';

const LOG = '[capture]';
/** mesmo nome usado em renderer/floating.ts */
const FLOATING_WINDOW_NAME = 'telao-cams';
const APP_ID = 'io.github.vfdeoliveira1.telao';

let mainWindow: BrowserWindow | null = null;
let selectedSourceId: string | null = null;
let tray: AppTray | null = null;
let quitting = false;
let trayHintShown = false;

function sendCommand(cmd: AppCommand): void {
  mainWindow?.webContents.send(IPC.command, cmd);
}

function createWindow(): void {
  const win = new BrowserWindow({
    width: 1180,
    height: 780,
    minWidth: 860,
    minHeight: 560,
    title: 'Telão',
    icon: resourcePath('icon.png'),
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
  // durante a transmissão, fechar a janela só esconde na bandeja (não derruba os amigos)
  win.on('close', (ev) => {
    if (quitting || !tray?.live) return;
    ev.preventDefault();
    win.hide();
    if (!trayHintShown) {
      trayHintShown = true;
      tray.notify(
        'O Telão continua transmitindo',
        'Ele ficou na bandeja, perto do relógio. Clique no ícone para abrir; "Sair" no menu encerra.',
      );
    }
  });
  win.on('closed', () => {
    mainWindow = null;
    // fecha a janela flutuante junto, senão o app continua aberto
    for (const other of BrowserWindow.getAllWindows()) other.close();
  });

  // links externos abrem no navegador. A única janela interna permitida é a flutuante de
  // câmeras: about:blank (mesma origem), montada pelo renderer principal.
  win.webContents.setWindowOpenHandler(({ url, frameName }) => {
    if (url === 'about:blank' && frameName === FLOATING_WINDOW_NAME) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 300,
          height: 560,
          minWidth: 160,
          minHeight: 120,
          title: 'Telão — câmeras',
          backgroundColor: '#0d0f14',
          autoHideMenuBar: true,
          alwaysOnTop: true,
          minimizable: false,
          webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
            backgroundThrottling: false,
          },
        },
      };
    }
    if (url.startsWith('https://')) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('did-create-window', (child) => {
    // 'screen-saver' fica por cima até de player em tela cheia
    child.setAlwaysOnTop(true, 'screen-saver');
    child.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    child.webContents.on('will-navigate', (ev) => ev.preventDefault());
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

  ipcMain.handle(IPC.requestAttention, (_ev, message: unknown) => {
    const win = mainWindow;
    if (!win || win.isFocused()) return;
    win.flashFrame(true);
    // escondido na bandeja ou minimizado: a barra de tarefas não ajuda, usa notificação
    if (typeof message === 'string' && (!win.isVisible() || win.isMinimized())) {
      tray?.notify('Telão', message.slice(0, 200));
    }
  });

  ipcMain.on(IPC.trayState, (_ev, state: unknown) => {
    if (!state || typeof state !== 'object') return;
    const s = state as Record<string, unknown>;
    tray?.update({
      live: s.live === true,
      viewers: typeof s.viewers === 'number' && s.viewers >= 0 ? Math.floor(s.viewers) : 0,
      link: typeof s.link === 'string' && s.link.startsWith('http') ? s.link.slice(0, 500) : null,
    });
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
          let source = selectedSourceId ? await getSourceById(selectedSourceId) : null;
          // transmissão só com câmeras + "som do Windows inteiro": o loopback precisa de uma
          // fonte de vídeo qualquer (o renderer descarta o vídeo e fica só com o áudio)
          if (!source && request.audioRequested) source = await getFirstScreen();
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
  // notificações do Windows aparecem com o nome do app
  app.setAppUserModelId(APP_ID);

  app.on('second-instance', () => tray?.showWindow());

  void app.whenReady().then(() => {
    setupCapture();
    registerIpc();
    createWindow();
    tray = new AppTray(() => mainWindow, sendCommand);
  });

  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', () => {
    quitting = true;
    stopProcessAudio();
  });
  app.on('will-quit', () => tray?.destroy());
}
