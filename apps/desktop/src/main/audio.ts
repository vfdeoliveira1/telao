// Captura de áudio por processo e envio do PCM para o renderer por um MessagePort.
//
// Caminho: backend (Windows: addon C++; Linux: parec) → main → MessagePortMain → AudioWorklet
// do renderer. O port vai direto para o worklet, então os blocos de 10 ms nem passam pela
// thread principal do renderer.

import { MessageChannelMain, type MessagePortMain, type WebContents } from 'electron';
import { IPC, type AudioProcessInfo, type AudioSupport, type ProcessRef } from '../preload/api';
import type { AudioBackend, CaptureTarget } from './audio-backend';
import { LinuxAudioBackend } from './audio-linux';
import { WindowsAudioBackend } from './audio-win';

const LOG = '[audio]';

class UnsupportedBackend implements AudioBackend {
  readonly name = 'sem suporte';
  readonly available = false;
  readonly error = `captura de áudio por processo não suportada em ${process.platform}`;
  readonly systemCapture = 'loopback' as const;
  async init(): Promise<void> {}
  async processForSource(): Promise<ProcessRef | null> {
    return null;
  }
  async listAudioProcesses(): Promise<AudioProcessInfo[]> {
    return [];
  }
  async start(): Promise<void> {
    throw new Error(this.error);
  }
  async stop(): Promise<void> {}
}

const backend: AudioBackend =
  process.platform === 'win32'
    ? new WindowsAudioBackend()
    : process.platform === 'linux'
      ? new LinuxAudioBackend()
      : new UnsupportedBackend();

/** Pronto quando as dependências foram verificadas. */
const ready = backend.init().catch((err: unknown) => console.error(LOG, 'init do backend falhou', err));

interface Session {
  label: string;
  port: MessagePortMain;
  owner: WebContents;
}

let session: Session | null = null;

export async function audioSupport(): Promise<AudioSupport> {
  await ready;
  return {
    available: backend.available,
    error: backend.error,
    platform: process.platform === 'win32' ? 'win32' : process.platform === 'linux' ? 'linux' : 'other',
    systemCapture: backend.systemCapture,
  };
}

export async function processForSource(sourceId: string): Promise<ProcessRef | null> {
  await ready;
  return backend.processForSource(sourceId);
}

export async function listAudioProcesses(): Promise<AudioProcessInfo[]> {
  await ready;
  return backend.listAudioProcesses();
}

export async function startProcessAudio(owner: WebContents, target: CaptureTarget): Promise<void> {
  await ready;
  if (!backend.available) throw new Error(backend.error ?? 'captura de áudio indisponível');
  await stopProcessAudio();
  const { port1, port2 } = new MessageChannelMain();
  const label = target === 'system' ? 'sistema' : `pid ${target.pid}`;
  // a sessão existe antes do start: os primeiros blocos já podem chegar durante ele
  const current: Session = { label, port: port1, owner };
  session = current;
  let blocks = 0;

  try {
    // lança erro se a ativação falhar (o invoke do renderer recebe o erro)
    await backend.start(
      target,
      (samples) => {
        if (session !== current) return;
        port1.postMessage(samples);
        if (++blocks === 1) console.info(LOG, 'primeiro bloco de áudio recebido:', label);
      },
      (message) => {
        console.error(LOG, 'captura falhou:', message);
        if (session === current && !owner.isDestroyed()) owner.send(IPC.audioError, message);
        void stopProcessAudio();
      },
    );
  } catch (err) {
    if (session === current) session = null;
    port1.close();
    throw err;
  }

  port1.start();
  owner.postMessage(IPC.audioPort, null, [port2]);

  // se o renderer recarregar ou fechar, para a captura
  const cleanup = (): void => {
    if (session === current) void stopProcessAudio();
  };
  owner.once('destroyed', cleanup);
  owner.once('did-start-navigation', cleanup);
  owner.once('render-process-gone', cleanup);
}

export async function stopProcessAudio(): Promise<void> {
  const current = session;
  session = null;
  if (!current) return;
  await backend.stop();
  current.port.close();
  console.info(LOG, 'captura parada:', current.label);
}
