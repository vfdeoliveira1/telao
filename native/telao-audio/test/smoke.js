'use strict';
// Teste manual: node test/smoke.js [pid]
// Sem pid, usa o primeiro processo que estiver tocando som.

const audio = require('..');

if (!audio.available) {
  console.error('[audio] addon indisponível:', audio.loadError && audio.loadError.message);
  process.exit(1);
}

const sessions = audio.listAudioSessions();
console.log('[audio] sessões:', sessions);

const pid = Number(process.argv[2]) || (sessions.find((s) => s.active) || sessions[0] || {}).pid;
if (!pid) {
  console.error('[audio] nenhum processo com áudio. Toque algo e passe o pid.');
  process.exit(1);
}
console.log(`[audio] capturando pid ${pid} (${audio.processName(pid)}) por 3 s…`);

let chunks = 0;
let peak = 0;
let badSize = 0;
audio.start(
  pid,
  (samples) => {
    chunks++;
    if (samples.length !== 960) badSize++;
    for (let i = 0; i < samples.length; i++) peak = Math.max(peak, Math.abs(samples[i]));
  },
  (message) => console.error('[audio] erro:', message),
);

const keepAlive = setInterval(() => {}, 1000);
setTimeout(() => {
  audio.stop();
  clearInterval(keepAlive);
  console.log(`[audio] blocos: ${chunks} (~${chunks * 10} ms), tamanho errado: ${badSize}, pico: ${peak.toFixed(3)}`);
  console.log(audio.pidFromHwnd(0) === null ? '[audio] pidFromHwnd(0) = null ok' : '[audio] pidFromHwnd(0) inesperado');
}, 3000);
