// Usa o addon telao-audio e manda o PCM para o renderer por um MessagePort.
//
// Caminho: addon (thread C++) → main → MessagePortMain → AudioWorklet do renderer.
// O port é entregue ao renderer e repassado direto para o worklet, então os blocos
// de 10 ms nem passam pela thread principal do renderer.

import { MessageChannelMain, type MessagePortMain, type WebContents } from 'electron';
import { basename } from 'node:path';
import * as telaoAudio from 'telao-audio';
import { IPC, type AudioProcessInfo, type AudioSupport, type ProcessRef } from '../preload/api';
import { hwndFromSourceId } from './windows';

const LOG = '[audio]';

interface Session {
  pid: number;
  port: MessagePortMain;
  owner: WebContents;
}

let session: Session | null = null;

if (telaoAudio.available) console.info(LOG, 'addon carregado');
else console.warn(LOG, 'addon indisponível, só o loopback do sistema vai funcionar:', telaoAudio.loadError?.message);

export function audioSupport(): AudioSupport {
  return { available: telaoAudio.available, error: telaoAudio.loadError?.message ?? null };
}

export function processForSource(sourceId: string): ProcessRef | null {
  if (!telaoAudio.available) return null;
  const hwnd = hwndFromSourceId(sourceId);
  if (hwnd === null) return null;
  const pid = telaoAudio.pidFromHwnd(hwnd);
  if (!pid) return null;
  return { pid, name: telaoAudio.processName(pid) ?? `PID ${pid}` };
}

export function listAudioProcesses(): AudioProcessInfo[] {
  if (!telaoAudio.available) return [];
  const ownExe = basename(process.execPath).toLowerCase();
  return telaoAudio.listAudioSessions().filter((s) => s.pid !== process.pid && s.name.toLowerCase() !== ownExe);
}

export function startProcessAudio(owner: WebContents, pid: number): void {
  stopProcessAudio();
  const { port1, port2 } = new MessageChannelMain();
  let blocks = 0;

  // lança erro se a ativação falhar (o invoke do renderer recebe o erro)
  telaoAudio.start(
    pid,
    (samples) => {
      if (session?.port !== port1) return;
      port1.postMessage(samples);
      if (++blocks === 1) console.info(LOG, 'primeiro bloco de áudio recebido do pid', pid);
    },
    (message) => {
      console.error(LOG, 'captura falhou:', message);
      if (session?.port === port1 && !owner.isDestroyed()) owner.send(IPC.audioError, message);
      stopProcessAudio();
    },
  );

  session = { pid, port: port1, owner };
  port1.start();
  owner.postMessage(IPC.audioPort, null, [port2]);
  console.info(LOG, 'capturando áudio do pid', pid, telaoAudio.processName(pid) ?? '');

  // se o renderer recarregar ou fechar, para a captura
  const cleanup = (): void => {
    if (session?.port === port1) stopProcessAudio();
  };
  owner.once('destroyed', cleanup);
  owner.once('did-start-navigation', cleanup);
  owner.once('render-process-gone', cleanup);
}

export function stopProcessAudio(): void {
  if (!session) return;
  const { pid, port } = session;
  session = null;
  try {
    telaoAudio.stop();
  } catch (err) {
    console.warn(LOG, 'stop falhou', err);
  }
  port.close();
  console.info(LOG, 'captura parada (pid', pid + ')');
}
