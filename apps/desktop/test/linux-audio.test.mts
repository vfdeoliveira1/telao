// Teste do backend de áudio do Linux com um PulseAudio (ou PipeWire) de verdade.
// Roda no CI (Ubuntu): node --experimental-strip-types apps/desktop/test/linux-audio.test.mts
//
// Toca dois tons ao mesmo tempo:
//   - "Alvo"    440 Hz  → o app escolhido (ex: VLC)
//   - "Intruso" 1000 Hz → outro app (ex: Discord), que NÃO pode entrar na captura
// Captura só o alvo e mede a frequência dominante; depois confere a limpeza.

import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LinuxAudioBackend, parseSinkInputs } from '../src/main/audio-linux.ts';

const RATE = 48000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const pactl = (...args: string[]) => execFileSync('pactl', args, { env: { ...process.env, LC_ALL: 'C' } }).toString();

let failed = false;
function check(ok: boolean, msg: string): void {
  console.log(`${ok ? '✔' : '✘'} ${msg}`);
  if (!ok) failed = true;
}

/**
 * Toca um tom com pacat (um processo = um stream no PulseAudio). O pacat roda desacoplado
 * (sh … &): se fosse filho deste teste, o backend o esconderia como "processo do próprio app".
 */
function tone(freq: number, name: string, seconds = 40): { pid: number; kill(): void } {
  const frames = RATE * seconds;
  const buf = Buffer.alloc(frames * 8);
  for (let i = 0; i < frames; i++) {
    const v = 0.4 * Math.sin((2 * Math.PI * freq * i) / RATE);
    buf.writeFloatLE(v, i * 8);
    buf.writeFloatLE(v, i * 8 + 4);
  }
  const file = join(tmpdir(), `telao-tone-${freq}.raw`);
  writeFileSync(file, buf);
  const out = execFileSync('sh', [
    '-c',
    `pacat --format=float32le --rate=${RATE} --channels=2 --raw --client-name=${name} < ${file} > /dev/null 2>&1 & echo $!`,
  ]).toString();
  const pid = Number(out.trim());
  return { pid, kill: () => { try { process.kill(pid); } catch { /* já saiu */ } } };
}

/** Blocos recebidos por segundo de áudio real (1.0 = tempo real). */
function realtimeRatio(blocks: number, ms: number): number {
  return (blocks * 10) / ms;
}

/** Frequência dominante pelo número de cruzamentos por zero (canal esquerdo). */
function dominantFreq(chunks: Float32Array[]): { freq: number; peak: number } {
  let crossings = 0;
  let prev = 0;
  let samples = 0;
  let peak = 0;
  for (const c of chunks) {
    for (let i = 0; i < c.length; i += 2) {
      const v = c[i]!;
      peak = Math.max(peak, Math.abs(v));
      if ((prev < 0 && v >= 0) || (prev >= 0 && v < 0)) crossings++;
      prev = v;
      samples++;
    }
  }
  return { freq: crossings / 2 / (samples / RATE), peak };
}

const target = tone(440, 'Alvo');
const intruder = tone(1000, 'Intruso');
await sleep(1500);

const originalSink = pactl('get-default-sink').trim();
const backend = new LinuxAudioBackend();
await backend.init();
check(backend.available, `backend disponível (${backend.error ?? 'ok'})`);

const list = await backend.listAudioProcesses();
console.log('  processos com áudio:', list.map((p) => `${p.name}#${p.pid}`).join(', '));
check(list.some((p) => p.pid === target.pid), 'lista inclui o alvo');
check(list.some((p) => p.pid === intruder.pid), 'lista inclui o intruso');

// ---- só o alvo ----
const chunks: Float32Array[] = [];
let badSize = 0;
await backend.start(
  { pid: target.pid },
  (s) => {
    if (s.length !== 960) badSize++;
    chunks.push(s);
  },
  (e) => check(false, `erro na captura: ${e}`),
);
await sleep(2000);
chunks.length = 0; // descarta o começo (conexão e buffer do parec)
const t0 = Date.now();
await sleep(4000);
const procRatio = realtimeRatio(chunks.length, Date.now() - t0);
const sinksDuring = pactl('list', 'short', 'sinks');
const modulesDuring = pactl('list', 'short', 'modules');
await backend.stop();

const { freq, peak } = dominantFreq(chunks);
console.log(`  capturado: ${chunks.length} blocos, pico ${peak.toFixed(3)}, frequência ~${freq.toFixed(0)} Hz`);
console.log(`  taxa: ${(procRatio * 100).toFixed(0)}% do tempo real`);
// a máquina do CI é lenta e o PulseAudio roda sem prioridade de tempo real; abaixo de 60%
// seria um problema de verdade (o áudio picotaria)
check(procRatio >= 0.6, 'áudio chega de forma contínua (>= 60% do tempo real no CI)');
check(badSize === 0, 'todos os blocos com 960 amostras');
check(peak > 0.1, 'áudio não está mudo');
check(freq > 400 && freq < 480, 'frequência ~440 Hz: só o alvo, sem o intruso (1000 Hz)');
check(sinksDuring.includes('telao_capture'), 'saída virtual criada durante a captura');
check(modulesDuring.includes('module-loopback'), 'retorno para a saída padrão (host continua ouvindo)');

// ---- limpeza ----
await sleep(500);
const sinksAfter = pactl('list', 'short', 'sinks');
check(!sinksAfter.includes('telao_capture'), 'saída virtual removida ao parar');
const sinkNames = new Map(
  sinksAfter
    .split('\n')
    .filter(Boolean)
    .map((l) => l.split('\t'))
    .map(([i, n]) => [Number(i), n] as const),
);
const targetInput = parseSinkInputs(pactl('list', 'sink-inputs')).find((i) => i.pid === target.pid);
check(sinkNames.get(targetInput?.sink ?? -1) === originalSink, `alvo voltou para a saída original (${originalSink})`);

// ---- som do sistema inteiro ----
const sys: Float32Array[] = [];
await backend.start('system', (s) => sys.push(s), (e) => check(false, `erro no sistema: ${e}`));
await sleep(2000);
sys.length = 0;
const t1 = Date.now();
await sleep(3000);
const sysRatio = realtimeRatio(sys.length, Date.now() - t1);
await backend.stop();
const sysInfo = dominantFreq(sys);
console.log(`  sistema: ${sys.length} blocos (${(sysRatio * 100).toFixed(0)}% do tempo real), pico ${sysInfo.peak.toFixed(3)}`);
check(sysRatio >= 0.6 && sysInfo.peak > 0.1, 'som do sistema capturado (alvo + intruso)');

target.kill();
intruder.kill();
console.log(failed ? '\nFALHOU' : '\nTUDO CERTO');
// resumo visível sem login no GitHub (anotação)
if (process.env['GITHUB_ACTIONS']) {
  console.log(
    `::notice title=Áudio Linux::app ${(procRatio * 100).toFixed(0)}% do tempo real, ~${freq.toFixed(0)} Hz (esperado 440); sistema ${(sysRatio * 100).toFixed(0)}%; ${failed ? 'FALHOU' : 'ok'}`,
  );
}
process.exit(failed ? 1 : 0);
