// Backend de áudio do Linux: PulseAudio ou PipeWire (via pipewire-pulse), sem código nativo.
//
// Áudio de UM app (o Discord fica de fora):
//   1. cria uma saída virtual "telao_capture" (module-null-sink);
//   2. liga um retorno dela para a saída padrão (module-loopback), para o host continuar ouvindo;
//   3. move os streams do app (e dos processos filhos) para a saída virtual — e continua
//      movendo os que aparecerem depois (ex: o VLC reabre o stream ao trocar de faixa);
//   4. grava o monitor da saída virtual com `parec` (float32, 48 kHz, estéreo).
//   Ao parar: devolve os streams para a saída original e descarrega os módulos.
//
// Som do sistema inteiro: grava o monitor da saída padrão (@DEFAULT_MONITOR@).
//
// Sem dependências do Electron (só Node), para ser testado no CI com um PulseAudio de verdade.
// Também sem sintaxe que o Node não consegue só "apagar" (enum, parameter properties…).

import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { readFileSync } from 'node:fs';
import type { AudioProcessInfo, ProcessRef } from '../preload/api';
import type { AudioBackend, CaptureTarget, DataCallback, ErrorCallback } from './audio-backend';

const LOG = '[audio]';
const SINK_NAME = 'telao_capture';
/** 10 ms, estéreo, 48 kHz */
const CHUNK_SAMPLES = 960;
const CHUNK_BYTES = CHUNK_SAMPLES * 4;
/** de quanto em quanto tempo procura streams novos do app */
const RESCAN_MS = 1500;
/** saída do pactl em inglês, independente do idioma do sistema */
const ENV = { ...process.env, LC_ALL: 'C', LANG: 'C' };

function run(cmd: string, args: string[], timeoutMs = 5000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { env: ENV, timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(new Error(`${cmd} ${args[0] ?? ''}: ${(String(stderr) || err.message).trim()}`));
      else resolve(String(stdout));
    });
  });
}

// ---------- parsing ----------

export interface SinkInput {
  index: number;
  /** índice da saída onde está tocando */
  sink: number;
  pid: number | null;
  binary: string | null;
  appName: string | null;
  corked: boolean;
}

/** Interpreta `pactl list sink-inputs` (com LC_ALL=C). */
export function parseSinkInputs(text: string): SinkInput[] {
  const out: SinkInput[] = [];
  let cur: SinkInput | null = null;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    const head = /^Sink Input #(\d+)/.exec(line);
    if (head) {
      cur = { index: Number(head[1]), sink: -1, pid: null, binary: null, appName: null, corked: false };
      out.push(cur);
      continue;
    }
    if (!cur) continue;
    let m: RegExpExecArray | null;
    if ((m = /^Sink: (\d+)/.exec(line))) cur.sink = Number(m[1]);
    else if ((m = /^Corked: (\w+)/.exec(line))) cur.corked = m[1] === 'yes';
    else if ((m = /^application\.process\.id = "(\d+)"/.exec(line))) cur.pid = Number(m[1]);
    else if ((m = /^application\.process\.binary = "(.*)"/.exec(line))) cur.binary = m[1] ?? null;
    else if ((m = /^application\.name = "(.*)"/.exec(line))) cur.appName = m[1] ?? null;
  }
  return out;
}

/** `pactl list short sinks` → índice → nome */
export function parseShortSinks(text: string): Map<number, string> {
  const map = new Map<number, string>();
  for (const line of text.split('\n')) {
    const [idx, name] = line.split('\t');
    if (idx && name && /^\d+$/.test(idx)) map.set(Number(idx), name);
  }
  return map;
}

// ---------- processos (/proc) ----------

function parentPid(pid: number): number | null {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    // "pid (comm) estado ppid …" — o comm pode ter espaços e parênteses
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    const ppid = Number(fields[1]);
    return Number.isFinite(ppid) ? ppid : null;
  } catch {
    return null;
  }
}

/** pid é o próprio ancestor ou descendente dele? */
export function isInTree(pid: number, ancestor: number): boolean {
  let p: number | null = pid;
  for (let i = 0; i < 64 && p !== null && p > 0; i++) {
    if (p === ancestor) return true;
    if (p === 1) return false;
    p = parentPid(p);
  }
  return false;
}

function processName(pid: number): string | null {
  try {
    return readFileSync(`/proc/${pid}/comm`, 'utf8').trim() || null;
  } catch {
    return null;
  }
}

// ---------- backend ----------

export class LinuxAudioBackend implements AudioBackend {
  readonly name = 'Linux (PulseAudio/PipeWire)';
  readonly systemCapture = 'backend' as const;
  private ok = false;
  private initError: string | null = null;
  private recorder: ChildProcess | null = null;
  private stopping = false;
  private modules: number[] = [];
  private targetPid: number | null = null;
  /** stream movido → nome da saída original */
  private readonly moved = new Map<number, string>();
  private rescanTimer: ReturnType<typeof setInterval> | null = null;

  async init(): Promise<void> {
    try {
      await run('pactl', ['info']);
    } catch (err) {
      this.initError = `PulseAudio/PipeWire não encontrado (precisa de pactl e parec, pacote pulseaudio-utils): ${(err as Error).message}`;
      console.warn(LOG, this.initError);
      return;
    }
    try {
      await run('parec', ['--version']);
    } catch {
      this.initError = 'parec não encontrado. Instale o pacote pulseaudio-utils.';
      console.warn(LOG, this.initError);
      return;
    }
    // sobras de uma execução anterior que fechou sem limpar
    await this.unloadStaleModules();
    this.ok = true;
    console.info(LOG, 'backend Linux (PulseAudio/PipeWire) pronto');
  }

  get available(): boolean {
    return this.ok;
  }

  get error(): string | null {
    return this.initError;
  }

  /** `window:<XID>:0` → PID via _NET_WM_PID (X11). No Wayland não dá; vale o seletor manual. */
  async processForSource(sourceId: string): Promise<ProcessRef | null> {
    const m = /^window:(\d+):/.exec(sourceId);
    if (!this.ok || !m) return null;
    try {
      const out = await run('xprop', ['-id', m[1]!, '_NET_WM_PID'], 2000);
      const pid = Number(/=\s*(\d+)/.exec(out)?.[1]);
      if (!pid) return null;
      return { pid, name: processName(pid) ?? `PID ${pid}` };
    } catch {
      return null;
    }
  }

  async listAudioProcesses(): Promise<AudioProcessInfo[]> {
    if (!this.ok) return [];
    const inputs = parseSinkInputs(await run('pactl', ['list', 'sink-inputs']));
    const byPid = new Map<number, AudioProcessInfo>();
    for (const inp of inputs) {
      if (inp.pid === null || isInTree(inp.pid, process.pid)) continue; // sem pid (loopback) ou o próprio Telão
      const name = inp.binary ?? processName(inp.pid) ?? inp.appName ?? `PID ${inp.pid}`;
      const prev = byPid.get(inp.pid);
      if (prev) prev.active = prev.active || !inp.corked;
      else byPid.set(inp.pid, { pid: inp.pid, name, active: !inp.corked });
    }
    return [...byPid.values()].sort((a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name));
  }

  async start(target: CaptureTarget, onData: DataCallback, onError: ErrorCallback): Promise<void> {
    if (!this.ok) throw new Error(this.initError ?? 'backend de áudio indisponível');
    await this.stop();
    this.stopping = false;

    if (target === 'system') {
      console.info(LOG, 'capturando o som do sistema inteiro (@DEFAULT_MONITOR@)');
      this.recorder = this.spawnRecorder('@DEFAULT_MONITOR@', onData, onError);
      return;
    }

    try {
      const defaultSink = await this.defaultSink();
      this.modules.push(
        Number(
          (
            await run('pactl', [
              'load-module',
              'module-null-sink',
              `sink_name=${SINK_NAME}`,
              'sink_properties=device.description=Telao',
              'rate=48000',
              'channels=2',
            ])
          ).trim(),
        ),
      );
      if (defaultSink && defaultSink !== SINK_NAME) {
        // retorno para o host continuar ouvindo o app
        this.modules.push(
          Number(
            (
              await run('pactl', [
                'load-module',
                'module-loopback',
                `source=${SINK_NAME}.monitor`,
                `sink=${defaultSink}`,
                'latency_msec=40',
                'source_dont_move=true',
                'sink_dont_move=true',
              ])
            ).trim(),
          ),
        );
      }
      this.targetPid = target.pid;
      const count = await this.moveMatching();
      if (count === 0) console.warn(LOG, 'o processo', target.pid, 'ainda não está tocando som; vou continuar procurando');
      this.rescanTimer = setInterval(() => {
        void this.moveMatching().catch((err: unknown) => console.warn(LOG, 'rescan falhou', err));
      }, RESCAN_MS);
      this.recorder = this.spawnRecorder(`${SINK_NAME}.monitor`, onData, onError);
      console.info(LOG, 'capturando áudio do pid', target.pid, processName(target.pid) ?? '');
    } catch (err) {
      await this.stop();
      throw err;
    }
  }

  async stop(): Promise<void> {
    this.stopping = true;
    if (this.rescanTimer) clearInterval(this.rescanTimer);
    this.rescanTimer = null;
    const recorder = this.recorder;
    this.recorder = null;
    recorder?.kill();

    if (this.moved.size) {
      try {
        const existing = new Set(parseSinkInputs(await run('pactl', ['list', 'sink-inputs'])).map((i) => i.index));
        const fallback = await this.defaultSink();
        for (const [index, sinkName] of this.moved) {
          if (!existing.has(index)) continue;
          const to = sinkName !== SINK_NAME ? sinkName : fallback;
          if (to) await run('pactl', ['move-sink-input', String(index), to]).catch(() => {});
        }
      } catch (err) {
        console.warn(LOG, 'não consegui devolver os streams', err);
      }
      this.moved.clear();
    }
    // descarrega na ordem inversa (loopback antes da saída virtual)
    for (const id of this.modules.reverse()) {
      if (Number.isFinite(id)) await run('pactl', ['unload-module', String(id)]).catch(() => {});
    }
    this.modules = [];
    this.targetPid = null;
  }

  // ---------- interno ----------

  private async defaultSink(): Promise<string | null> {
    try {
      const name = (await run('pactl', ['get-default-sink'])).trim();
      if (name) return name;
    } catch {
      // pactl antigo: sem get-default-sink
    }
    const info = await run('pactl', ['info']);
    return /^Default Sink: (.+)$/m.exec(info)?.[1]?.trim() ?? null;
  }

  /** Move para a saída virtual os streams do processo alvo (e filhos). Retorna quantos estão lá. */
  private async moveMatching(): Promise<number> {
    const pid = this.targetPid;
    if (pid === null) return 0;
    const [inputsText, sinksText] = await Promise.all([
      run('pactl', ['list', 'sink-inputs']),
      run('pactl', ['list', 'short', 'sinks']),
    ]);
    const sinks = parseShortSinks(sinksText);
    let captureIndex = -1;
    for (const [idx, name] of sinks) if (name === SINK_NAME) captureIndex = idx;
    let count = 0;
    for (const inp of parseSinkInputs(inputsText)) {
      if (inp.pid === null || !isInTree(inp.pid, pid)) continue;
      count++;
      if (inp.sink === captureIndex) continue;
      const original = sinks.get(inp.sink);
      if (original) this.moved.set(inp.index, original);
      await run('pactl', ['move-sink-input', String(inp.index), SINK_NAME]);
      console.info(LOG, 'stream', inp.index, `(${inp.binary ?? inp.appName ?? inp.pid})`, 'movido para a captura');
    }
    return count;
  }

  private async unloadStaleModules(): Promise<void> {
    try {
      const text = await run('pactl', ['list', 'short', 'modules']);
      for (const line of text.split('\n')) {
        const [id, , args] = line.split('\t');
        if (id && args && (args.includes(`sink_name=${SINK_NAME}`) || args.includes(`source=${SINK_NAME}.monitor`))) {
          await run('pactl', ['unload-module', id]).catch(() => {});
          console.info(LOG, 'removido módulo antigo', id);
        }
      }
    } catch (err) {
      console.warn(LOG, 'não consegui listar módulos', err);
    }
  }

  private spawnRecorder(device: string, onData: DataCallback, onError: ErrorCallback): ChildProcess {
    const child = spawn(
      'parec',
      [
        `--device=${device}`,
        '--format=float32le',
        '--rate=48000',
        '--channels=2',
        '--latency-msec=20',
        '--raw',
        '--client-name=Telao',
        '--stream-name=Captura',
      ],
      { env: ENV, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    let pending: Buffer = Buffer.alloc(0);
    child.stdout?.on('data', (buf: Buffer) => {
      pending = pending.length ? Buffer.concat([pending, buf]) : buf;
      let off = 0;
      while (pending.length - off >= CHUNK_BYTES) {
        // cópia alinhada: Float32Array precisa de offset múltiplo de 4
        const ab = new ArrayBuffer(CHUNK_BYTES);
        new Uint8Array(ab).set(pending.subarray(off, off + CHUNK_BYTES));
        onData(new Float32Array(ab));
        off += CHUNK_BYTES;
      }
      pending = pending.subarray(off);
    });
    let stderr = '';
    child.stderr?.on('data', (d: Buffer) => {
      stderr += d.toString();
    });
    child.on('error', (err) => {
      if (this.recorder === child) onError(`parec: ${err.message}`);
    });
    child.on('exit', (code, signal) => {
      if (this.recorder === child && !this.stopping) onError(`parec terminou (${code ?? signal}): ${stderr.trim()}`);
    });
    return child;
  }
}
