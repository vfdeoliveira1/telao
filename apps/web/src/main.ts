// Telão Web: lê o código da sala da URL e conecta no host.

import { createViewer, MAX_NAME_LENGTH, parseRoomCode, type ViewerSignaling, type ViewerState } from '@telao/shared';
import { Player } from './player';
import { StatsCollector, StatsPanel } from './stats';

const NAME_KEY = 'telao.name';
const STATS_INTERVAL_MS = 2000;

function byId<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`elemento #${id} não encontrado`);
  return el as T;
}

const joinSection = byId<HTMLElement>('join');
const joinForm = byId<HTMLFormElement>('join-form');
const joinInfo = byId<HTMLElement>('join-info');
const nameInput = byId<HTMLInputElement>('name');
const stage = byId<HTMLElement>('stage');

const player = new Player();
const statsPanel = new StatsPanel(byId('stats'));

let session: ViewerSignaling | null = null;
let statsTimer: ReturnType<typeof setInterval> | undefined;

const code = parseRoomCode(location.hash);
window.addEventListener('hashchange', () => location.reload());

try {
  nameInput.value = localStorage.getItem(NAME_KEY) ?? '';
} catch {
  // sem storage
}
nameInput.maxLength = MAX_NAME_LENGTH;

if (!code) {
  // aberto sem #s=<código>: pede o link (ou só o código)
  const codeForm = byId<HTMLFormElement>('code-form');
  const codeInput = byId<HTMLInputElement>('code');
  const codeError = byId<HTMLElement>('code-error');
  joinInfo.textContent =
    'Falta o código da sala no endereço. Cole o link que quem está transmitindo mandou (ele termina com #s=…).';
  joinForm.hidden = true;
  codeForm.hidden = false;
  codeInput.focus();
  codeForm.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const text = codeInput.value.trim();
    const hashPart = text.includes('#') ? text.slice(text.indexOf('#')) : `#s=${text}`;
    const parsed = parseRoomCode(hashPart);
    codeError.hidden = parsed !== null;
    if (parsed) location.hash = `s=${parsed}`; // hashchange recarrega a página
  });
} else {
  nameInput.focus();
}

joinForm.addEventListener('submit', (ev) => {
  ev.preventDefault();
  if (!code) return;
  const name = nameInput.value.trim() || 'Anônimo';
  try {
    localStorage.setItem(NAME_KEY, name);
  } catch {
    // sem storage
  }
  joinSection.hidden = true;
  stage.hidden = false;
  player.prime(); // ainda dentro do gesto do usuário
  connect(code, name);
});

const STATE_TEXT: Partial<Record<ViewerState, string>> = {
  connecting: 'Conectando…',
  waiting: 'Aguardando quem está transmitindo aceitar…',
};

// ---------- Reconexão automática ----------

/** Tentativas depois de uma queda (~2 min no total). */
const MAX_RECONNECT_ATTEMPTS = 10;
const MAX_RECONNECT_DELAY_MS = 15_000;

let reconnectAttempt = 0;
let reconnectTimer: ReturnType<typeof setTimeout> | undefined;

/** Ficha do host fica na sessionStorage: sobrevive a um F5 na mesma aba, mas não vaza para outras abas. */
function tokenKey(roomCode: string): string {
  return `telao.token.${roomCode}`;
}

function loadToken(roomCode: string): string | null {
  try {
    return sessionStorage.getItem(tokenKey(roomCode));
  } catch {
    return null;
  }
}

function saveToken(roomCode: string, token: string | null): void {
  try {
    if (token) sessionStorage.setItem(tokenKey(roomCode), token);
    else sessionStorage.removeItem(tokenKey(roomCode));
  } catch {
    // sem storage: reconexão vai pedir aprovação de novo
  }
}

function cancelReconnect(): void {
  clearTimeout(reconnectTimer);
  reconnectTimer = undefined;
  reconnectAttempt = 0;
}

function scheduleReconnect(roomCode: string, name: string, reason: string): void {
  reconnectAttempt++;
  if (reconnectAttempt > MAX_RECONNECT_ATTEMPTS) {
    showFinal(roomCode, name, `${reason} Não foi possível reconectar.`);
    return;
  }
  const delay = Math.min(1000 * 2 ** (reconnectAttempt - 1), MAX_RECONNECT_DELAY_MS);
  console.info('[peer] reconectando em', delay, 'ms (tentativa', reconnectAttempt + ')');
  player.setStatus(`${reason} Reconectando… (tentativa ${reconnectAttempt} de ${MAX_RECONNECT_ATTEMPTS})`, {
    busy: true,
    action: {
      label: 'Parar',
      onClick: () => {
        cancelReconnect();
        session?.close();
        showFinal(roomCode, name, 'Reconexão cancelada.');
      },
    },
  });
  clearTimeout(reconnectTimer);
  reconnectTimer = setTimeout(() => connect(roomCode, name), delay);
}

function showFinal(roomCode: string, name: string, text: string): void {
  stopStats();
  player.clearStream();
  player.setStatus(text, {
    action: {
      label: 'Tentar de novo',
      onClick: () => {
        cancelReconnect();
        connect(roomCode, name);
      },
    },
  });
}

function connect(roomCode: string, name: string): void {
  stopStats();
  session?.close();
  session = null;
  const retrying = reconnectAttempt > 0;
  // numa reconexão o último quadro fica congelado embaixo do aviso
  if (!retrying) {
    player.clearStream();
    player.setStatus('Conectando…', { busy: true });
  }

  const current = createViewer(
    roomCode,
    name,
    {
      onState(state, detail) {
        // o primeiro estado chega dentro do construtor, antes de `session` ser atribuído
        if (session !== null && session !== current) return;
        console.info('[peer] estado', state, detail ?? '');
        switch (state) {
          case 'connecting':
          case 'waiting':
            // durante a reconexão mantém o aviso de "Reconectando…"
            if (reconnectAttempt === 0) player.setStatus(detail ?? STATE_TEXT[state] ?? '', { busy: true });
            break;
          case 'watching':
            cancelReconnect();
            player.setStatus(null);
            break;
          case 'lost':
            stopStats();
            scheduleReconnect(roomCode, name, detail ?? 'A conexão caiu.');
            break;
          case 'error':
            // numa reconexão, erro (ex: host ainda voltando) conta como mais uma tentativa
            if (reconnectAttempt > 0) scheduleReconnect(roomCode, name, 'A conexão caiu.');
            else showFinal(roomCode, name, detail ?? 'Desconectado.');
            break;
          case 'rejected':
          case 'ended':
            cancelReconnect();
            saveToken(roomCode, null);
            showFinal(roomCode, name, detail ?? 'Desconectado.');
            break;
        }
      },
      onStream(stream, pc) {
        if (session !== current) return;
        player.setStream(stream);
        startStats(pc);
      },
      onMessage(msg) {
        if (session !== current) return;
        if (msg.type === 'welcome') {
          saveToken(roomCode, msg.token);
        } else if (msg.type === 'status') {
          player.setTitle(msg.sourceTitle);
          if (msg.paused) player.setStatus('Transmissão pausada.');
          else player.setStatus(null);
        }
      },
    },
    { token: loadToken(roomCode) },
  );
  session = current;
}

function startStats(pc: RTCPeerConnection): void {
  stopStats();
  const collector = new StatsCollector(pc);
  statsTimer = setInterval(async () => {
    try {
      const s = await collector.sample();
      statsPanel.render(s);
      session?.send({ type: 'stats', rtt: s.rtt, fps: s.fps, bitrate: s.bitrate });
    } catch (err) {
      console.warn('[stats] falhou', err);
    }
  }, STATS_INTERVAL_MS);
}

function stopStats(): void {
  clearInterval(statsTimer);
  statsTimer = undefined;
}

byId('stats-toggle').addEventListener('click', () => statsPanel.toggle());

document.addEventListener('keydown', (ev) => {
  if (stage.hidden || ev.target instanceof HTMLInputElement && ev.target.type !== 'range') return;
  if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
  switch (ev.key.toLowerCase()) {
    case 's':
      statsPanel.toggle();
      break;
    case 'f':
      player.toggleFullscreen();
      break;
    case 'm':
      player.toggleMute();
      break;
  }
});

window.addEventListener('pagehide', () => {
  cancelReconnect();
  session?.close();
});
