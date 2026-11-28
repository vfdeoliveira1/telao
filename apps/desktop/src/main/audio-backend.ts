// Interface comum da captura de áudio por processo.
// - Windows: addon nativo telao-audio (Process Loopback API) — audio-win.ts
// - Linux: PulseAudio/PipeWire via pactl/parec — audio-linux.ts
//
// Este arquivo só tem tipos (sem Electron), para o backend de Linux poder ser testado com Node puro.

import type { AudioProcessInfo, ProcessRef } from '../preload/api';

/** pid = só aquele processo (e filhos); 'system' = som do sistema inteiro */
export type CaptureTarget = { pid: number } | 'system';

/** Blocos de 10 ms: float32 intercalado, estéreo, 48 kHz (960 amostras). */
export type DataCallback = (samples: Float32Array) => void;
export type ErrorCallback = (message: string) => void;

export interface AudioBackend {
  readonly name: string;
  /** Verifica dependências (pode ser lento: chama programas externos). */
  init(): Promise<void>;
  readonly available: boolean;
  readonly error: string | null;
  /** 'loopback': o som do sistema vem do getDisplayMedia (Chromium); 'backend': deste backend */
  readonly systemCapture: 'loopback' | 'backend';
  /** Processo dono da janela do desktopCapturer (`window:<id>:0`), se der para descobrir. */
  processForSource(sourceId: string): Promise<ProcessRef | null>;
  /** Processos tocando (ou com sessão de) áudio, sem o próprio Telão. */
  listAudioProcesses(): Promise<AudioProcessInfo[]>;
  /** Começa a capturar. Lança erro se não conseguir. Só uma captura por vez. */
  start(target: CaptureTarget, onData: DataCallback, onError: ErrorCallback): Promise<void>;
  stop(): Promise<void>;
}

export const CHUNK_SAMPLES = 960;
