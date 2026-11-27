// Lista janelas/telas capturáveis (desktopCapturer).

import { BrowserWindow, desktopCapturer, type DesktopCapturerSource } from 'electron';
import type { SourceInfo } from '../preload/api';

const LOG = '[capture]';

/** Ids das janelas do próprio Telão, para não aparecerem na lista. */
function ownSourceIds(): Set<string> {
  return new Set(BrowserWindow.getAllWindows().map((w) => w.getMediaSourceId()));
}

export async function listSources(): Promise<SourceInfo[]> {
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

export async function getFirstScreen(): Promise<DesktopCapturerSource | null> {
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } });
  return sources[0] ?? null;
}

/** `window:<HWND>:0` → HWND. Usado na Fase 2 para achar o PID (pidFromHwnd). */
export function hwndFromSourceId(id: string): bigint | null {
  const m = /^window:(\d+):/.exec(id);
  return m?.[1] ? BigInt(m[1]) : null;
}
