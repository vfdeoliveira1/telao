// Telão Web: lê o código da sala da URL e conecta no host.

import {
  CAM_CONSTRAINTS,
  ChatView,
  createViewer,
  GameClient,
  GameUI,
  Gallery,
  HOST_CAM_ID,
  MAX_NAME_LENGTH,
  parseRoomCode,
  type ViewerSignaling,
  type ViewerState,
} from '@telao/shared';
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
const gallery = new Gallery({
  stage,
  mainVideo: byId<HTMLVideoElement>('video'),
  strip: byId('cams'),
  mainLabel: 'Transmissão',
  emptyText: 'Nenhum vídeo no momento. Toque em 🎮 para jogar com quem está transmitindo.',
});
const camBtn = byId<HTMLButtonElement>('cam-toggle');
const toastEl = byId<HTMLElement>('toast');

let session: ViewerSignaling | null = null;
let statsTimer: ReturnType<typeof setInterval> | undefined;
let watching = false;
/** false: host transmitindo só a câmera */
let mainVideoActive = true;

// ---------- Avisos ----------

let toastTimer: ReturnType<typeof setTimeout> | undefined;
function toast(text: string, isError = false): void {
  toastEl.textContent = text;
  toastEl.classList.toggle('error', isError);
  toastEl.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (toastEl.hidden = true), isError ? 6000 : 2500);
}

// ---------- Minha webcam ----------

const SELF_CAM_ID = 'self';
let myCam: MediaStream | null = null;

function camErrorText(err: unknown): string {
  const name = err instanceof DOMException ? err.name : '';
  if (name === 'NotAllowedError') return 'Permissão da câmera negada. Libere a câmera para este site no navegador.';
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'Nenhuma câmera encontrada.';
  if (name === 'NotReadableError') return 'A câmera está sendo usada por outro programa.';
  return 'Não foi possível ligar a câmera.';
}

function renderCamButton(): void {
  camBtn.disabled = !watching && !myCam;
  camBtn.classList.toggle('active', myCam !== null);
  camBtn.title = myCam ? 'Desligar minha câmera' : 'Ligar minha câmera';
}

async function toggleCam(): Promise<void> {
  if (myCam) {
    stopMyCam();
    return;
  }
  if (!navigator.mediaDevices?.getUserMedia) {
    toast('Este navegador não permite usar a câmera aqui.', true);
    return;
  }
  camBtn.disabled = true;
  try {
    myCam = await navigator.mediaDevices.getUserMedia({ video: CAM_CONSTRAINTS, audio: false });
  } catch (err) {
    console.warn('[capture] getUserMedia falhou', err);
    toast(camErrorText(err), true);
    renderCamButton();
    return;
  }
  myCam.getVideoTracks()[0]?.addEventListener('ended', () => stopMyCam());
  gallery.setCam(SELF_CAM_ID, 'Você', myCam, true);
  session?.setCam(myCam);
  renderCamButton();
}

function stopMyCam(): void {
  myCam?.getTracks().forEach((t) => t.stop());
  myCam = null;
  session?.setCam(null);
  gallery.setCam(SELF_CAM_ID, 'Você', null);
  renderCamButton();
}

/** Webcams dos outros somem quando a conexão cai; a minha fica (e volta a ser enviada ao reconectar). */
function setWatching(value: boolean): void {
  watching = value;
  // sem conexão não há partida: o host manda tudo de novo quando eu voltar com a ficha
  if (!value) {
    gameClient.reset();
    gameUI.closeMenu();
  }
  gameBtn.disabled = !value;
  chat.setEnabled(value, value ? undefined : 'Sem conexão com a sala');
  if (!value) gallery.clearCams();
  if (myCam) gallery.setCam(SELF_CAM_ID, 'Você', myCam, true);
  renderCamButton();
}

camBtn.addEventListener('click', () => void toggleCam());
byId('strip-toggle').addEventListener('click', () => gallery.toggleStrip());

// ---------- Jogos (a interface entra na etapa 5.3) ----------

/** Recebe as mensagens game_* do host. Sem UI ainda: avisos viram toast e o resto vai para o console. */
const gameClient = new GameClient({
  send: (msg) => session?.send(msg),
  events: {
    onGame: (g) => gameUI.onGame(g),
    onInvite: (i) => gameUI.onInvite(i),
    onNotice: (text) => gameUI.onNotice(text),
  },
});
const gameUI = new GameUI({ client: gameClient, gallery, layer: stage });
const gameBtn = byId<HTMLButtonElement>('game-toggle');
gameBtn.addEventListener('click', () => gameUI.toggleMenu());

// ---------- Chat ----------

const PEEK_MS = 6000;
const MAX_PEEKS = 3;
const chatPanel = byId<HTMLElement>('chat-panel');
const chatPeek = byId<HTMLElement>('chat-peek');
const chatBadge = byId<HTMLElement>('chat-badge');
let unread = 0;

const chat = new ChatView(byId('chat'), {
  placeholder: 'Mensagem para a sala…',
  onSend: (text) => {
    if (!session || !watching) return;
    session.send({ type: 'chat', text });
    chat.add({ from: '', text, self: true });
  },
});
chat.setEnabled(false, 'Entre na sala para conversar');

function renderBadge(): void {
  chatBadge.hidden = unread === 0;
  chatBadge.textContent = unread > 9 ? '9+' : String(unread);
}

function openChat(focus: boolean): void {
  chatPanel.hidden = false;
  chatPeek.replaceChildren();
  unread = 0;
  renderBadge();
  if (focus) chat.focus();
}

function closeChat(): void {
  chatPanel.hidden = true;
}

/** Com o painel fechado, a mensagem aparece um pouco e some. */
function peek(from: string, text: string): void {
  const item = document.createElement('div');
  item.className = 'chat-peek-item';
  const name = document.createElement('strong');
  name.textContent = from;
  item.append(name, text);
  chatPeek.append(item);
  while (chatPeek.childElementCount > MAX_PEEKS) chatPeek.firstElementChild?.remove();
  setTimeout(() => item.classList.add('fading'), PEEK_MS);
  setTimeout(() => item.remove(), PEEK_MS + 600);
}

function receiveChat(from: string, text: string): void {
  chat.add({ from, text });
  if (chatPanel.hidden) {
    unread++;
    renderBadge();
    peek(from, text);
  }
}

byId('chat-toggle').addEventListener('click', () => (chatPanel.hidden ? openChat(true) : closeChat()));
byId('chat-close').addEventListener('click', closeChat);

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
  gallery.unpin();
  gallery.setMainStream(null);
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
            if (!watching) {
              setWatching(true);
              // reconectou com a câmera ligada: manda de novo
              if (myCam) current.setCam(myCam);
            }
            break;
          case 'lost':
            stopStats();
            setWatching(false);
            scheduleReconnect(roomCode, name, detail ?? 'A conexão caiu.');
            break;
          case 'error':
            setWatching(false);
            // numa reconexão, erro (ex: host ainda voltando) conta como mais uma tentativa
            if (reconnectAttempt > 0) scheduleReconnect(roomCode, name, 'A conexão caiu.');
            else showFinal(roomCode, name, detail ?? 'Desconectado.');
            break;
          case 'rejected':
          case 'ended':
            cancelReconnect();
            saveToken(roomCode, null);
            setWatching(false);
            if (myCam) stopMyCam();
            showFinal(roomCode, name, detail ?? 'Desconectado.');
            break;
        }
      },
      onStream(stream, pc) {
        if (session !== current) return;
        player.setStream(stream);
        gallery.setMainStream(stream);
        startStats(pc);
      },
      onCam(owner, camName, stream) {
        if (session !== current) return;
        gallery.setCam(owner, owner === HOST_CAM_ID ? `${camName} (transmitindo)` : camName, stream);
        if (stream) toast(`${camName} ligou a câmera`);
      },
      onMessage(msg) {
        if (session !== current) return;
        if (msg.type === 'chat') {
          receiveChat(msg.from ?? 'Alguém', msg.text);
        } else if (msg.type === 'welcome') {
          saveToken(roomCode, msg.token);
          if (msg.id) gameClient.setMe(msg.id);
        } else if (msg.type.startsWith('game_')) {
          gameClient.handle(msg);
        } else if (msg.type === 'status') {
          player.setTitle(msg.sourceTitle);
          gallery.setMainLabel(msg.sourceTitle || 'Transmissão');
          if (msg.video && !mainVideoActive && watching) toast('Começou o compartilhamento de tela');
          mainVideoActive = msg.video;
          gallery.setMainVideoActive(msg.video);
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
    case 'c':
      gallery.toggleStrip();
      break;
    case 'g':
      if (watching) gameUI.toggleMenu();
      break;
    case 'enter':
      ev.preventDefault();
      openChat(true);
      break;
  }
});

window.addEventListener('pagehide', () => {
  cancelReconnect();
  session?.close();
  myCam?.getTracks().forEach((t) => t.stop());
});
