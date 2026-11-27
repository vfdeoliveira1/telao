'use strict';

// Carrega o addon nativo sem nunca lançar erro: quem usa consulta `available`
// e cai no fallback (loopback do sistema) se não der.

let binding = null;
let loadError = null;

if (process.platform !== 'win32') {
  loadError = new Error('telao-audio só funciona no Windows');
} else {
  try {
    binding = require('./build/Release/telao_audio.node');
  } catch (err) {
    loadError = err instanceof Error ? err : new Error(String(err));
  }
}

function need() {
  if (!binding) throw new Error(`telao-audio indisponível: ${loadError ? loadError.message : 'desconhecido'}`);
  return binding;
}

module.exports = {
  available: binding !== null,
  loadError,
  pidFromHwnd: (hwnd) => need().pidFromHwnd(hwnd),
  processName: (pid) => need().processName(pid),
  listAudioSessions: () => need().listAudioSessions(),
  start: (pid, onData, onError) => need().start(pid, onData, onError),
  stop: () => need().stop(),
};
