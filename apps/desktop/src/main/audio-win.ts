// Backend de áudio do Windows: addon nativo telao-audio (Process Loopback API).

import { app } from 'electron';
import { createRequire } from 'node:module';
import { basename, dirname, join } from 'node:path';
import type * as TelaoAudio from 'telao-audio';
import type { AudioProcessInfo, ProcessRef } from '../preload/api';
import type { AudioBackend, CaptureTarget, DataCallback, ErrorCallback } from './audio-backend';
import { nativeIdFromSourceId } from './windows';

const LOG = '[audio]';

type Binding = Pick<typeof TelaoAudio, 'pidFromHwnd' | 'processName' | 'listAudioSessions' | 'start' | 'stop'>;

/**
 * Carrega o .node direto (sem o wrapper JS do pacote):
 * - instalado: resources/native/telao_audio.node (extraResources do electron-builder)
 * - dev: native/telao-audio/build/Release/telao_audio.node
 */
function loadBinding(): { binding: Binding | null; error: Error | null } {
  const nativeRequire = createRequire(__filename);
  let file = '';
  try {
    file = app.isPackaged
      ? join(process.resourcesPath, 'native', 'telao_audio.node')
      : join(dirname(nativeRequire.resolve('telao-audio/package.json')), 'build', 'Release', 'telao_audio.node');
    return { binding: nativeRequire(file) as Binding, error: null };
  } catch (err) {
    const error = err instanceof Error ? err : new Error(String(err));
    console.warn(LOG, 'falha ao carregar', file || '(caminho não resolvido)', error.message);
    return { binding: null, error };
  }
}

export class WindowsAudioBackend implements AudioBackend {
  readonly name = 'Windows (Process Loopback)';
  readonly systemCapture = 'loopback' as const;
  private binding: Binding | null = null;
  private loadError: string | null = null;

  async init(): Promise<void> {
    const { binding, error } = loadBinding();
    this.binding = binding;
    this.loadError = error ? `${error.message}. Rode "npm run build:native".` : null;
    if (binding) console.info(LOG, 'addon carregado');
  }

  get available(): boolean {
    return this.binding !== null;
  }

  get error(): string | null {
    return this.loadError;
  }

  async processForSource(sourceId: string): Promise<ProcessRef | null> {
    const hwnd = nativeIdFromSourceId(sourceId);
    if (!this.binding || hwnd === null) return null;
    const pid = this.binding.pidFromHwnd(hwnd);
    if (!pid) return null;
    return { pid, name: this.binding.processName(pid) ?? `PID ${pid}` };
  }

  async listAudioProcesses(): Promise<AudioProcessInfo[]> {
    if (!this.binding) return [];
    const ownExe = basename(process.execPath).toLowerCase();
    return this.binding
      .listAudioSessions()
      .filter((s) => s.pid !== process.pid && s.name.toLowerCase() !== ownExe);
  }

  async start(target: CaptureTarget, onData: DataCallback, onError: ErrorCallback): Promise<void> {
    if (!this.binding) throw new Error(`addon de áudio indisponível: ${this.loadError ?? ''}`);
    // no Windows o som do sistema vem do loopback do Chromium (getDisplayMedia)
    if (target === 'system') throw new Error('no Windows o som do sistema usa o loopback do Chromium');
    this.binding.start(target.pid, onData, onError);
    console.info(LOG, 'capturando áudio do pid', target.pid, this.binding.processName(target.pid) ?? '');
  }

  async stop(): Promise<void> {
    try {
      this.binding?.stop();
    } catch (err) {
      console.warn(LOG, 'stop falhou', err);
    }
  }
}
