// Ícone na bandeja (perto do relógio): status, atalhos e notificações.
// Durante a transmissão, fechar a janela só esconde o app aqui (ver index.ts).

import { app, clipboard, Menu, nativeImage, Notification, Tray, type BrowserWindow } from 'electron';
import { join } from 'node:path';
import type { AppCommand, TrayState } from '../preload/api';

/** resources/ do app (dev: apps/desktop/resources; instalado: dentro do app.asar) */
export function resourcePath(name: string): string {
  return join(__dirname, '../../resources', name);
}

export class AppTray {
  private readonly tray: Tray;
  private state: TrayState = { live: false, viewers: 0, link: null };

  constructor(
    private readonly getWindow: () => BrowserWindow | null,
    private readonly sendCommand: (cmd: AppCommand) => void,
  ) {
    // Windows lê o .ico com vários tamanhos; Linux não aceita .ico na bandeja
    const icon =
      process.platform === 'win32'
        ? nativeImage.createFromPath(resourcePath('tray.ico'))
        : nativeImage.createFromPath(resourcePath('icon.png')).resize({ width: 24, height: 24 });
    this.tray = new Tray(icon);
    this.tray.on('click', () => this.showWindow());
    this.render();
  }

  get live(): boolean {
    return this.state.live;
  }

  update(state: TrayState): void {
    this.state = state;
    this.render();
  }

  showWindow(): void {
    const win = this.getWindow();
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  }

  /** Notificação do Windows; clicar abre o app. */
  notify(title: string, body: string): void {
    if (!Notification.isSupported()) return;
    const n = new Notification({ title, body, icon: resourcePath('icon.png') });
    n.on('click', () => this.showWindow());
    n.show();
  }

  destroy(): void {
    this.tray.destroy();
  }

  private render(): void {
    const { live, viewers, link } = this.state;
    const status = live ? `Ao vivo · ${viewers} ${viewers === 1 ? 'espectador' : 'espectadores'}` : 'Offline';
    this.tray.setToolTip(`Telão — ${status}`);
    this.tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: status, enabled: false },
        { type: 'separator' },
        { label: 'Abrir o Telão', click: () => this.showWindow() },
        { label: 'Copiar link', enabled: live && !!link, click: () => link && clipboard.writeText(link) },
        { label: 'Parar transmissão', enabled: live, click: () => this.sendCommand('stop') },
        { type: 'separator' },
        { label: 'Sair', click: () => app.quit() },
      ]),
    );
  }
}
