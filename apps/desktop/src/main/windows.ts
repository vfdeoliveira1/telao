// Lista janelas/telas capturáveis (desktopCapturer).

import { BrowserWindow, desktopCapturer, type DesktopCapturerSource } from 'electron';
import type { SourceInfo } from '../preload/api';

const LOG = '[capture]';

/**
 * Linux com Wayland: não dá para listar janelas; a captura passa pelo portal do sistema
 * (xdg-desktop-portal + PipeWire), que mostra o próprio seletor. Chamar getSources já
 * abriria esse seletor, então a lista mostra só um cartão "o sistema vai perguntar".
 */
export const usePortal = process.platform === 'linux' && process.env['XDG_SESSION_TYPE'] === 'wayland';
export const PORTAL_SOURCE_ID = 'portal';

/** Ids das janelas do próprio Telão, para não aparecerem na lista. */
function ownSourceIds(): Set<string> {
  return new Set(BrowserWindow.getAllWindows().map((w) => w.getMediaSourceId()));
}

export async function listSources(): Promise<SourceInfo[]> {
  if (usePortal) {
    return [
      {
        id: PORTAL_SOURCE_ID,
        name: 'Escolher janela ou tela (o sistema vai perguntar)',
        kind: 'window',
        thumbnail: '',
        appIcon: null,
      },
    ];
  }
  const sources = await desktopCapturer.getSources({
    types: ['window', 'screen'],
    thumbnailSize: { width: 320, height: 180 },
    fetchWindowIcons: true,
  });
  const own = ownSourceIds();
  return sources
    .filter((s) => !own.has(s.id) && s.name.trim() !== '')
    .map((s): SourceInfo => ({
      id: s.id,
      name: s.name,
      kind: s.id.startsWith('screen:') ? 'screen' : 'window',
      thumbnail: s.thumbnail.isEmpty() ? '' : s.thumbnail.toDataURL(),
      appIcon: s.appIcon && !s.appIcon.isEmpty() ? s.appIcon.toDataURL() : null,
    }))
    .sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'window' ? -1 : 1));
}

/** Busca a fonte atual pelo id (a janela pode ter sido fechada nesse meio tempo). */
export async function getSourceById(id: string): Promise<DesktopCapturerSource | null> {
  const sources = await desktopCapturer.getSources({
    types: ['window', 'screen'],
    thumbnailSize: { width: 0, height: 0 },
  });
  const found = sources.find((s) => s.id === id) ?? null;
  if (!found) console.warn(LOG, 'fonte não encontrada', id);
  return found;
}

/** Wayland: abre o seletor do sistema (portal) e devolve o que a pessoa escolheu. */
export async function pickWithPortal(): Promise<DesktopCapturerSource | null> {
  const sources = await desktopCapturer.getSources({
    types: ['window', 'screen'],
    thumbnailSize: { width: 0, height: 0 },
  });
  if (!sources[0]) console.warn(LOG, 'seletor do sistema cancelado');
  return sources[0] ?? null;
}

export async function getFirstScreen(): Promise<DesktopCapturerSource | null> {
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } });
  return sources[0] ?? null;
}

/** `window:<id>:0` → id nativo da janela (Windows: HWND; Linux/X11: XID). */
export function nativeIdFromSourceId(id: string): bigint | null {
  const m = /^window:(\d+):/.exec(id);
  return m?.[1] ? BigInt(m[1]) : null;
}
