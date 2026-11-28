// UI do host: seletor de janela, fonte de áudio, código da sala, link e espectadores.

import {
  CAM_CONSTRAINTS,
  ChatView,
  DEFAULT_CODEC,
  DEFAULT_QUALITY_ID,
  Gallery,
  GameUI,
  generateRoomCode,
  isVideoCodec,
  QUALITY_PRESETS,
  qualityById,
  roomLink,
  VIDEO_CODECS,
  WEB_URL,
  type ChatEntry,
  type QualityPreset,
  type SignalingState,
  type VideoCodec,
} from '@telao/shared';
import type { AudioSupport, SourceInfo } from '../preload/api';
import { Capture, cleanIpcError, configureAudio, describeAudio, type AudioSource } from './capture';
import { FloatingCams } from './floating';
import { Host, type CamView, type HostSettings, type SendStats, type ViewerView } from './host';

// Em dev o link aponta para o Vite do web (npm run dev:web). VITE_WEB_URL sobrescreve.
const BASE_URL: string =
  (import.meta.env.VITE_WEB_URL as string | undefined) ||
  (import.meta.env.DEV ? 'http://localhost:5173/telao/' : WEB_URL);

function byId<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`elemento #${id} não encontrado`);
  return el as T;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<HTMLElementTagNameMap[K]> = {},
  children: (Node | string)[] = [],
): HTMLElementTagNameMap[K] {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

const signalPill = byId<HTMLElement>('signal');
const pickPanel = byId<HTMLElement>('pick');
const pickTitle = byId<HTMLElement>('pick-title');
const pickCancelBtn = byId<HTMLButtonElement>('pick-cancel');
const shareBtn = byId<HTMLButtonElement>('share-window');
const unshareBtn = byId<HTMLButtonElement>('unshare-window');
const livePanel = byId<HTMLElement>('live');
const liveTitle = byId<HTMLElement>('live-title');
const preview = byId<HTMLVideoElement>('preview');
const sourcesGrid = byId<HTMLElement>('sources');
const linkInput = byId<HTMLInputElement>('link');
const startBtn = byId<HTMLButtonElement>('start');
const stopBtn = byId<HTMLButtonElement>('stop');
const newCodeBtn = byId<HTMLButtonElement>('new-code');
const viewersList = byId<HTMLUListElement>('viewers');
const toastEl = byId<HTMLElement>('toast');
const audioSelect = byId<HTMLSelectElement>('audio-source');
const audioHint = byId<HTMLElement>('audio-hint');
const audioWarning = byId<HTMLElement>('audio-warning');
const meterFill = byId<HTMLElement>('meter-fill');
const qualitySelect = byId<HTMLSelectElement>('quality');
const codecSelect = byId<HTMLSelectElement>('codec');
const videoHint = byId<HTMLElement>('video-hint');
const copyBtn = byId<HTMLButtonElement>('copy');
const hostNameInput = byId<HTMLInputElement>('host-name');
const camDeviceSelect = byId<HTMLSelectElement>('cam-device');
const camBtn = byId<HTMLButtonElement>('cam-toggle');
const floatBtn = byId<HTMLButtonElement>('float-toggle');

const gallery = new Gallery({
  stage: byId('stage'),
  mainVideo: preview,
  strip: byId('cams'),
  mainLabel: 'Transmissão',
  emptyText: 'Sala só para jogos. Use 🎮 Jogos para chamar alguém, ou compartilhe uma janela.',
});
/** Jogos: criado junto com a transmissão (usa o GameClient do Host), destruído ao parar. */
let gameUI: GameUI | null = null;
const gameBtn = byId<HTMLButtonElement>('game-toggle');
gameBtn.addEventListener('click', () => gameUI?.toggleMenu());

const floating = new FloatingCams({
  onOpenChange: (open) => floatBtn.classList.toggle('active', open),
  onChatSend: (text) => sendChat(text),
});

// ---------- Chat ----------

const chatView = new ChatView(byId('chat'), {
  placeholder: 'Mensagem para a sala…',
  onSend: (text) => sendChat(text),
});

function addChat(entry: ChatEntry): void {
  chatView.add(entry);
  floating.addChat(entry);
}

function sendChat(text: string): void {
  if (!host) return;
  host.sendChat(hostName(), text);
  addChat({ from: '', text, self: true });
}

function setChatEnabled(enabled: boolean): void {
  chatView.setEnabled(enabled, enabled ? undefined : 'Inicie a transmissão para conversar');
  floating.setChatEnabled(enabled);
}

let roomCode = generateRoomCode();
let sources: SourceInfo[] = [];
let selected: SourceInfo | null = null;
let capture: Capture | null = null;
let host: Host | null = null;
let starting = false;
/** ao vivo, escolhendo uma janela para compartilhar/trocar */
let livePicking = false;
let switchingWindow = false;
const NO_AUDIO_SUPPORT: AudioSupport = { available: false, error: null, platform: 'other', systemCapture: 'loopback' };
let audioSupport: AudioSupport = NO_AUDIO_SUPPORT;

/** "Windows" ou "sistema" nos textos */
function osName(): string {
  return audioSupport.platform === 'win32' ? 'Windows' : 'sistema';
}
/** value do <select> → fonte de áudio */
let audioOptions = new Map<string, AudioSource>();
let meterTimer: ReturnType<typeof setInterval> | undefined;

// ---------- Preferências de vídeo (localStorage: só conveniência deste PC) ----------

const QUALITY_KEY = 'telao.quality';
const CODEC_KEY = 'telao.codec';

function storageGet(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function storageSet(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // sem storage: ignora
  }
}

function currentQuality(): QualityPreset {
  return qualityById(qualitySelect.value);
}

function currentCodec(): VideoCodec {
  return isVideoCodec(codecSelect.value) ? codecSelect.value : DEFAULT_CODEC;
}

function currentSettings(): HostSettings {
  return { codec: currentCodec(), quality: currentQuality() };
}

function initVideoSettings(): void {
  qualitySelect.replaceChildren(
    ...QUALITY_PRESETS.map((q) => el('option', { value: q.id, textContent: q.label })),
  );
  codecSelect.replaceChildren(...VIDEO_CODECS.map((c) => el('option', { value: c.id, textContent: c.label })));
  qualitySelect.value = qualityById(storageGet(QUALITY_KEY) ?? DEFAULT_QUALITY_ID).id;
  const savedCodec = storageGet(CODEC_KEY);
  codecSelect.value = isVideoCodec(savedCodec) ? savedCodec : DEFAULT_CODEC;
  renderVideoHint();
}

function renderVideoHint(): void {
  const q = currentQuality();
  const parts = [`Até ${(q.bitrate / 1e6).toFixed(1).replace('.', ',')} Mbps de upload por espectador.`];
  if (host) parts.push('Trocar o codec vale para quem entrar depois.');
  videoHint.textContent = parts.join(' ');
}

async function applyQuality(): Promise<void> {
  storageSet(QUALITY_KEY, qualitySelect.value);
  renderVideoHint();
  if (!capture) return;
  try {
    await capture.setQuality(currentQuality());
    host?.updateSettings(currentSettings());
    toast(`Qualidade: ${currentQuality().label}`);
  } catch (err) {
    console.warn('[capture] applyConstraints falhou', err);
    toast('Não foi possível trocar a qualidade da captura.', true);
  }
}

function applyCodec(): void {
  storageSet(CODEC_KEY, codecSelect.value);
  host?.updateSettings(currentSettings());
  renderVideoHint();
}

// ---------- Utilitários ----------

let toastTimer: ReturnType<typeof setTimeout> | undefined;
function toast(text: string, isError = false): void {
  toastEl.textContent = text;
  toastEl.classList.toggle('error', isError);
  toastEl.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (toastEl.hidden = true), isError ? 7000 : 2500);
}

const SIGNAL_TEXT: Record<SignalingState, string> = {
  connecting: 'Conectando…',
  online: 'Ao vivo',
  reconnecting: 'Reconectando…',
  error: 'Erro',
  closed: 'Offline',
};

function setSignal(state: SignalingState | 'offline', detail?: string): void {
  signalPill.textContent = state === 'offline' ? 'Offline' : SIGNAL_TEXT[state];
  signalPill.className = 'pill';
  if (state === 'online') signalPill.classList.add('online');
  else if (state === 'connecting' || state === 'reconnecting') signalPill.classList.add('busy');
  else if (state === 'error') signalPill.classList.add('error');
  signalPill.title = detail ?? '';
}

function renderLink(): void {
  linkInput.value = roomLink(roomCode, BASE_URL);
}

function renderControls(): void {
  const live = host !== null;
  // ao vivo, a grade de janelas só aparece para compartilhar/trocar a janela
  pickPanel.hidden = live && !livePicking;
  livePanel.hidden = !live || livePicking;
  pickTitle.textContent = livePicking ? 'Escolha a janela para compartilhar' : 'Escolha a janela';
  pickCancelBtn.hidden = !livePicking;
  const sharing = capture?.hasWindow ?? false;
  shareBtn.textContent = sharing ? '🖥 Trocar janela' : '🖥 Compartilhar janela';
  shareBtn.disabled = switchingWindow;
  unshareBtn.hidden = !sharing;
  unshareBtn.disabled = switchingWindow;
  startBtn.hidden = live;
  // sem janela dá para abrir a sala só com a câmera, ou só para jogos (sem câmera também)
  startBtn.disabled = starting;
  startBtn.textContent = starting
    ? 'Iniciando…'
    : selected
      ? 'Iniciar transmissão'
      : myCam
        ? 'Iniciar só com a câmera'
        : 'Iniciar sala só para jogos';
  startBtn.title = selected ? '' : 'Sem janela escolhida a sala fica só com câmeras, chat e jogos';
  newCodeBtn.disabled = live;
  copyBtn.disabled = !live;
  copyBtn.title = live ? '' : 'Inicie a transmissão primeiro';
  renderVideoHint();
  syncTray();
}

// ---------- Bandeja ----------

let connectedViewers = 0;

function syncTray(): void {
  const live = host !== null;
  window.telao.setTrayState({ live, viewers: live ? connectedViewers : 0, link: live ? linkInput.value : null });
}

// ---------- Fontes de vídeo ----------

async function refreshSources(): Promise<void> {
  try {
    sources = await window.telao.listSources();
  } catch (err) {
    console.error('[capture] listSources falhou', err);
    toast('Não foi possível listar as janelas.', true);
    return;
  }
  if (selected && !sources.some((s) => s.id === selected!.id)) {
    selected = null;
    void refreshAudioOptions(true);
  }
  renderSources();
  renderControls();
}

/** Clicar de novo na janela escolhida desmarca (para transmitir só a câmera). */
function selectSource(source: SourceInfo, allowToggle = true): void {
  const same = selected?.id === source.id;
  if (same && !allowToggle) return;
  selected = same ? null : source;
  renderSources();
  renderControls();
  void refreshAudioOptions(true);
}

function renderSources(): void {
  sourcesGrid.replaceChildren();
  if (!sources.length) {
    sourcesGrid.append(el('p', { className: 'muted', textContent: 'Nenhuma janela encontrada.' }));
    return;
  }
  for (const source of sources) {
    const label = el('div', { className: 'label' }, [
      ...(source.appIcon ? [el('img', { src: source.appIcon, alt: '' })] : []),
      el('span', { textContent: source.kind === 'screen' ? `🖥 ${source.name}` : source.name, title: source.name }),
    ]);
    const card = el('button', { className: 'source', type: 'button' }, [
      // Wayland: sem miniatura (o seletor do sistema aparece ao iniciar)
      source.thumbnail
        ? el('img', { className: 'thumb', src: source.thumbnail, alt: '' })
        : el('div', { className: 'thumb thumb-empty', textContent: '🖥' }),
      label,
    ]);
    if (selected?.id === source.id) card.classList.add('selected');
    card.addEventListener('click', () => {
      if (livePicking) void shareWindowLive(source);
      else selectSource(source);
    });
    card.addEventListener('dblclick', () => {
      if (livePicking) return;
      selectSource(source, false);
      void start();
    });
    sourcesGrid.append(card);
  }
}

// ---------- Fonte de áudio ----------

function audioValue(src: AudioSource): string {
  return src.kind === 'process' ? `process:${src.pid}` : src.kind;
}

/**
 * Monta as opções do seletor de áudio.
 * `resetChoice`: volta para o padrão (processo da janela), ex: ao trocar de janela.
 * `ignoreLive`: escolhe o padrão mesmo ao vivo (compartilhou uma janela nova).
 */
async function refreshAudioOptions(resetChoice: boolean, ignoreLive = false): Promise<void> {
  const previous = resetChoice ? null : audioSelect.value;
  const options = new Map<string, AudioSource>();
  const nodes: HTMLElement[] = [];
  // sem janela (só câmera) o padrão é sem áudio: a voz já está no Discord
  let defaultValue = selected ? 'system' : 'none';

  if (audioSupport.available) {
    const windowProc =
      selected?.kind === 'window' ? await window.telao.processForSource(selected.id).catch(() => null) : null;
    const sessions = await window.telao.listAudioProcesses().catch((err: unknown) => {
      console.warn('[audio] listAudioProcesses falhou', err);
      return [];
    });

    if (windowProc) {
      const src: AudioSource = { kind: 'process', pid: windowProc.pid, name: windowProc.name };
      options.set(audioValue(src), src);
      nodes.push(el('option', { value: audioValue(src), textContent: `Só esta janela (${windowProc.name})` }));
      defaultValue = audioValue(src);
    }

    const others = sessions.filter((s) => s.pid !== windowProc?.pid);
    if (others.length) {
      const group = el('optgroup', { label: 'Outro programa' });
      for (const s of others) {
        const src: AudioSource = { kind: 'process', pid: s.pid, name: s.name };
        options.set(audioValue(src), src);
        group.append(
          el('option', {
            value: audioValue(src),
            textContent: `${s.name} (PID ${s.pid})${s.active ? ' · tocando' : ''}`,
          }),
        );
      }
      nodes.push(group);
    }
  }

  options.set('system', { kind: 'system' });
  nodes.push(el('option', { value: 'system', textContent: `Som do ${osName()} inteiro (inclui o Discord)` }));
  options.set('none', { kind: 'none' });
  nodes.push(el('option', { value: 'none', textContent: 'Sem áudio' }));

  // ao vivo, a fonte atual continua selecionada mesmo que tenha saído da lista
  const current = ignoreLive ? undefined : capture?.audioSource;
  if (current?.kind === 'process' && !options.has(audioValue(current))) {
    options.set(audioValue(current), current);
    nodes.unshift(el('option', { value: audioValue(current), textContent: current.name }));
  }

  audioOptions = options;
  audioSelect.replaceChildren(...nodes);
  const wanted = current ? audioValue(current) : previous;
  audioSelect.value = wanted && options.has(wanted) ? wanted : defaultValue;
  renderAudioHint();
}

function selectedAudio(): AudioSource {
  return audioOptions.get(audioSelect.value) ?? { kind: 'none' };
}

function renderAudioHint(): void {
  const src = selectedAudio();
  audioWarning.hidden = src.kind !== 'system';
  if (!audioSupport.available) {
    audioHint.textContent = `Captura de áudio por janela indisponível: ${audioSupport.error ?? 'backend não carregado'}`;
  } else if (src.kind === 'process') {
    audioHint.textContent =
      'Só o som desse programa vai para a transmissão. Se não tiver som, toque algo e escolha outro processo na lista (↻ atualiza).';
  } else if (selected?.kind === 'screen' && src.kind === 'system') {
    audioHint.textContent = 'Tela inteira não tem um programa só: escolha um programa na lista para isolar o áudio.';
  } else {
    audioHint.textContent = '';
  }
}

async function applyAudioChoice(): Promise<void> {
  renderAudioHint();
  if (!capture) return;
  const src = selectedAudio();
  try {
    await capture.setAudio(src);
    toast(`Áudio: ${describeAudio(src)}`);
  } catch (err) {
    toast(`Não foi possível capturar o áudio: ${cleanIpcError(err)}`, true);
    audioSelect.value = 'none';
    renderAudioHint();
  }
}

function startMeter(): void {
  stopMeter();
  meterTimer = setInterval(() => {
    const level = capture?.level() ?? 0;
    meterFill.style.width = `${Math.round(Math.sqrt(level) * 100)}%`;
  }, 100);
}

function stopMeter(): void {
  clearInterval(meterTimer);
  meterFill.style.width = '0';
}

// ---------- Transmissão ----------

async function start(): Promise<void> {
  if (host || starting) return;
  starting = true;
  renderControls();
  const source = selected;
  const title = source ? source.name : idleTitle();
  let result: Awaited<ReturnType<typeof Capture.start>>;
  try {
    result = await Capture.start(source?.id ?? null, selectedAudio(), currentQuality());
  } catch (err) {
    console.error('[capture] captura falhou', err);
    toast('Não foi possível capturar essa janela. Ela ainda está aberta?', true);
    starting = false;
    renderControls();
    void refreshSources();
    return;
  }

  capture = result.capture;
  if (result.audioError) {
    toast(`Transmitindo sem áudio: ${result.audioError}`, true);
    audioSelect.value = 'none';
    renderAudioHint();
  }

  capture.onWindowClosed = () => void onSharedWindowClosed();

  preview.srcObject = capture.stream;
  gallery.setMainStream(capture.stream);
  gallery.setMainLabel(title);
  gallery.setMainVideoActive(capture.hasWindow);
  liveTitle.textContent = title;
  host = new Host(roomCode, capture.stream, title, capture.hasWindow, currentSettings(), {
    onRejoin: (name) => toast(`${name} reconectou`),
    onCamsChanged: renderViewerCams,
    onChat: (from, text) => addChat({ from, text }),
    onGame: (g) => gameUI?.onGame(g),
    onGameNotice: (text) => gameUI?.onNotice(text),
    onGameRequests: (requests) => {
      gameUI?.setRequests(requests);
      const last = requests.at(-1);
      if (last) void window.telao.requestAttention(`${last.name} quer jogar. Abra o Telão para aceitar.`);
    },
    onGamePhase: (snapshot) => gameUI?.setPhase(snapshot),
    onSignaling: (state, detail) => {
      setSignal(state, detail);
      if (state === 'error') toast(`Erro na sinalização: ${detail ?? 'desconhecido'}`, true);
    },
    onViewersChanged: renderViewers,
    onRequest: (name) => {
      void window.telao.requestAttention(`${name} quer assistir. Abra o Telão para aceitar.`);
      toast(`${name} quer assistir`);
    },
    onIncoming: () => toast('Alguém está conectando…'),
    onIncomingFailed: () =>
      toast('Alguém tentou conectar, mas a conexão direta não completou (firewall, VPN ou rede).', true),
  });
  host.setHostName(hostName());
  const live = host;
  gameUI = new GameUI({
    client: live.gameClient,
    gallery,
    layer: byId('stage'),
    host: {
      viewers: () => live.gamePlayers(),
      openInvite: (gameId, ids) => live.game.openInvite(gameId, ids),
      acceptRequest: (from) => live.game.acceptRequest(from),
      declineRequest: (from) => live.game.declineRequest(from),
      cancelInvite: () => live.game.end('O convite foi cancelado.'),
    },
  });
  if (myCam) host.setLocalCam(hostName(), myCam);
  setChatEnabled(true);
  starting = false;
  startMeter();
  renderControls();
}

/** Nome da sala quando não há janela compartilhada. */
function idleTitle(): string {
  return myCam || shownViewerCams.size > 0 ? 'Só câmeras' : 'Sala de jogos';
}

// ---------- Janela ao vivo (compartilhar / trocar / parar, sem parar a transmissão) ----------

function openLivePicker(): void {
  livePicking = true;
  renderControls();
  void refreshSources();
}

function closeLivePicker(): void {
  livePicking = false;
  renderControls();
}

/** Aplica a nova situação da janela no host, na galeria e nos títulos. */
async function applyLiveSource(title: string): Promise<void> {
  if (!capture || !host) return;
  liveTitle.textContent = title;
  gallery.setMainLabel(title);
  gallery.setMainVideoActive(capture.hasWindow);
  await host.setSource(title, capture.hasWindow);
}

async function shareWindowLive(source: SourceInfo): Promise<void> {
  if (!capture || !host || switchingWindow) return;
  switchingWindow = true;
  livePicking = false;
  renderControls();
  try {
    await capture.setWindow(source.id, currentQuality());
  } catch (err) {
    console.error('[capture] trocar janela falhou', err);
    toast('Não foi possível capturar essa janela. Ela ainda está aberta?', true);
    switchingWindow = false;
    renderControls();
    return;
  }
  selected = source;
  await applyLiveSource(source.name);
  // o áudio passa a ser o da janela nova (como ao iniciar)
  await refreshAudioOptions(true, true);
  await applyAudioChoice();
  switchingWindow = false;
  renderControls();
  toast(`Compartilhando: ${source.name}`);
}

/** Para de compartilhar a janela e continua só com as câmeras. */
async function unshareWindowLive(message?: string): Promise<void> {
  if (!capture || !host || switchingWindow) return;
  switchingWindow = true;
  renderControls();
  try {
    await capture.setWindow(null, currentQuality());
    selected = null;
    await applyLiveSource(idleTitle());
    // o áudio do processo da janela não faz mais sentido
    if (capture.audioSource.kind === 'process') {
      await refreshAudioOptions(true, true);
      await applyAudioChoice();
    }
  } finally {
    switchingWindow = false;
    renderControls();
  }
  toast(message ?? 'Parou de compartilhar a janela. A transmissão continua com as câmeras.', !!message);
}

async function onSharedWindowClosed(): Promise<void> {
  if (!host) return;
  // a sala continua: ainda serve para câmeras, chat e jogos ("Parar transmissão" encerra)
  const rest = myCam || shownViewerCams.size > 0 ? 'com as câmeras' : 'só para jogos e chat';
  await unshareWindowLive(`A janela compartilhada foi fechada. A sala continua ${rest}.`);
}

function stop(): void {
  livePicking = false;
  host?.stop();
  host = null;
  gameUI?.destroy();
  gameUI = null;
  setChatEnabled(false);
  capture?.stop();
  capture = null;
  gallery.unpin();
  gallery.setMainStream(null);
  renderViewerCams([]);
  preview.srcObject = null;
  stopMeter();
  setSignal('offline');
  renderViewers([]);
  renderControls();
  void refreshSources();
}

// ---------- Webcams ----------

const SELF_CAM_ID = 'self';
const HOST_NAME_KEY = 'telao.hostName';
let myCam: MediaStream | null = null;
/** ids das webcams de espectadores mostradas agora */
let shownViewerCams = new Set<string>();

function hostName(): string {
  return hostNameInput.value.trim() || 'Host';
}

function renderViewerCams(cams: CamView[]): void {
  const ids = new Set(cams.map((c) => c.id));
  for (const id of shownViewerCams) {
    if (!ids.has(id)) {
      gallery.setCam(id, '', null);
      floating.set(id, '', null);
    }
  }
  for (const cam of cams) {
    if (!shownViewerCams.has(cam.id)) toast(`${cam.name} ligou a câmera`);
    gallery.setCam(cam.id, cam.name, cam.stream);
    floating.set(cam.id, cam.name, cam.stream);
  }
  shownViewerCams = ids;
}

function camErrorText(err: unknown): string {
  const name = err instanceof DOMException ? err.name : '';
  if (name === 'NotAllowedError')
    return audioSupport.platform === 'win32'
      ? 'O Windows bloqueou a câmera. Libere em Configurações → Privacidade → Câmera ("apps da área de trabalho").'
      : 'Acesso à câmera negado pelo sistema.';
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'Nenhuma câmera encontrada.';
  if (name === 'NotReadableError') return 'A câmera está sendo usada por outro programa.';
  return 'Não foi possível ligar a câmera.';
}

async function refreshCamDevices(): Promise<void> {
  let devices: MediaDeviceInfo[] = [];
  try {
    devices = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
  } catch (err) {
    console.warn('[capture] enumerateDevices falhou', err);
  }
  const previous = camDeviceSelect.value;
  camDeviceSelect.replaceChildren(
    el('option', { value: '', textContent: 'Câmera padrão' }),
    ...devices.map((d, i) => el('option', { value: d.deviceId, textContent: d.label || `Câmera ${i + 1}` })),
  );
  if ([...camDeviceSelect.options].some((o) => o.value === previous)) camDeviceSelect.value = previous;
}

function renderCamButton(): void {
  camBtn.textContent = myCam ? '📷 Desligar câmera' : '📷 Ligar câmera';
  camBtn.classList.toggle('active', myCam !== null);
  // o botão de iniciar depende da câmera quando não há janela escolhida
  renderControls();
}

async function startMyCam(): Promise<void> {
  const deviceId = camDeviceSelect.value;
  camBtn.disabled = true;
  try {
    myCam = await navigator.mediaDevices.getUserMedia({
      video: deviceId ? { ...CAM_CONSTRAINTS, deviceId: { exact: deviceId } } : CAM_CONSTRAINTS,
      audio: false,
    });
  } catch (err) {
    console.warn('[capture] getUserMedia falhou', err);
    toast(camErrorText(err), true);
    myCam = null;
    return;
  } finally {
    camBtn.disabled = false;
    renderCamButton();
  }
  myCam.getVideoTracks()[0]?.addEventListener('ended', () => stopMyCam());
  gallery.setCam(SELF_CAM_ID, 'Você', myCam, true);
  floating.set(SELF_CAM_ID, 'Você', myCam, true);
  host?.setLocalCam(hostName(), myCam);
  renderCamButton();
  // com permissão concedida, os nomes das câmeras aparecem
  void refreshCamDevices();
}

function stopMyCam(): void {
  myCam?.getTracks().forEach((t) => t.stop());
  myCam = null;
  gallery.setCam(SELF_CAM_ID, 'Você', null);
  floating.set(SELF_CAM_ID, 'Você', null);
  host?.setLocalCam(hostName(), null);
  renderCamButton();
}

// ---------- Espectadores ----------

const STATUS_TEXT: Record<ViewerView['status'], string> = {
  pending: 'quer assistir',
  connecting: 'conectando…',
  connected: 'assistindo',
};

function formatStats(v: ViewerView): string {
  const s = v.stats;
  if (!s) return '';
  const parts: string[] = [];
  if (s.rtt !== null) parts.push(`${Math.round(s.rtt)} ms`);
  if (s.fps !== null) parts.push(`${Math.round(s.fps)} fps`);
  if (s.bitrate !== null) parts.push(`${(s.bitrate / 1e6).toFixed(1)} Mbps`);
  return parts.join(' · ');
}

const LIMITATION_TEXT: Record<string, string> = {
  cpu: '⚠ limitado pela CPU',
  bandwidth: '⚠ limitado pela banda',
  other: '⚠ limitado',
};

/** Encoder de software conhecido; o resto (ExternalEncoder, MediaFoundation…) é hardware. */
function encoderKind(name: string): string {
  return /libvpx|openh264|libaom|svt/i.test(name) ? 'software' : 'hardware';
}

function formatSend(s: SendStats | null): string {
  if (!s) return '';
  const parts: string[] = [];
  if (s.width && s.height) parts.push(`${s.width}×${s.height}`);
  if (s.fps !== null) parts.push(`${Math.round(s.fps)} fps`);
  if (s.bitrate !== null) parts.push(`${(s.bitrate / 1e6).toFixed(1)} Mbps`);
  if (s.codec) parts.push(s.encoder ? `${s.codec} (${encoderKind(s.encoder)})` : s.codec);
  const limit = s.limitation ? LIMITATION_TEXT[s.limitation] : undefined;
  if (limit) parts.push(limit);
  return parts.join(' · ');
}

function renderViewers(viewers: ViewerView[]): void {
  const connected = viewers.filter((v) => v.status === 'connected').length;
  if (connected !== connectedViewers) {
    connectedViewers = connected;
    syncTray();
  }
  viewersList.replaceChildren();
  if (!viewers.length) {
    viewersList.append(
      el('li', {
        className: 'empty',
        textContent: host ? 'Ninguém ainda. Mande o link!' : 'Inicie a transmissão para receber espectadores.',
      }),
    );
    return;
  }
  for (const v of viewers) {
    const item = el('li', { className: `viewer ${v.status}` }, [
      el('div', { className: 'who' }, [
        el('span', { className: 'name', textContent: v.name, title: v.name }),
        el('span', { className: 'state', textContent: STATUS_TEXT[v.status] }),
      ]),
    ]);
    const stats = formatStats(v);
    if (stats) item.append(el('div', { className: 'stats', textContent: `recebe: ${stats}` }));
    const send = formatSend(v.send);
    if (send) item.append(el('div', { className: 'stats', textContent: `envia: ${send}` }));

    const actions = el('div', { className: 'actions' });
    if (v.status === 'pending') {
      const accept = el('button', { className: 'primary', textContent: 'Aceitar' });
      accept.addEventListener('click', () => host?.accept(v.id));
      const reject = el('button', { textContent: 'Recusar' });
      reject.addEventListener('click', () => host?.reject(v.id));
      actions.append(accept, reject);
    } else {
      const kick = el('button', { textContent: 'Desconectar' });
      kick.addEventListener('click', () => host?.kick(v.id));
      actions.append(kick);
    }
    item.append(actions);
    viewersList.append(item);
  }
}

// ---------- Eventos ----------

byId('refresh').addEventListener('click', () => void refreshSources());
byId('audio-refresh').addEventListener('click', () => void refreshAudioOptions(false));
qualitySelect.addEventListener('change', () => void applyQuality());
codecSelect.addEventListener('change', applyCodec);
audioSelect.addEventListener('change', () => void applyAudioChoice());
startBtn.addEventListener('click', () => void start());
stopBtn.addEventListener('click', stop);
shareBtn.addEventListener('click', openLivePicker);
unshareBtn.addEventListener('click', () => void unshareWindowLive());
pickCancelBtn.addEventListener('click', closeLivePicker);
copyBtn.addEventListener('click', async () => {
  await window.telao.copyText(linkInput.value);
  toast('Link copiado! Cole no Discord.');
});
linkInput.addEventListener('focus', () => linkInput.select());
camBtn.addEventListener('click', () => {
  if (myCam) {
    stopMyCam();
    return;
  }
  void startMyCam().then(() => {
    if (myCam && !host) toast('Câmera ligada. Ela aparece para os amigos quando a transmissão começar.');
  });
});
camDeviceSelect.addEventListener('change', () => {
  // troca de câmera com ela ligada: reinicia na nova
  if (myCam) {
    stopMyCam();
    void startMyCam();
  }
});
hostNameInput.addEventListener('change', () => {
  storageSet(HOST_NAME_KEY, hostNameInput.value.trim());
  host?.setHostName(hostName());
  if (myCam) host?.setLocalCam(hostName(), myCam);
});
floatBtn.addEventListener('click', () => floating.toggle());
newCodeBtn.addEventListener('click', () => {
  if (host) return;
  roomCode = generateRoomCode();
  renderLink();
  toast('Novo código gerado. O link antigo deixou de valer.');
});

// menu da bandeja
window.telao.onCommand((cmd) => {
  if (cmd === 'stop' && host) {
    stop();
    toast('Transmissão parada pela bandeja.');
  }
});

window.telao.onAudioError((message) => {
  toast(`O áudio parou: ${message}`, true);
  if (capture) void capture.setAudio({ kind: 'none' }).finally(() => void refreshAudioOptions(false));
});

window.addEventListener('beforeunload', () => {
  host?.stop();
  capture?.stop();
  myCam?.getTracks().forEach((t) => t.stop());
  floating.close();
});

async function init(): Promise<void> {
  initVideoSettings();
  hostNameInput.value = storageGet(HOST_NAME_KEY) ?? '';
  setChatEnabled(false);
  renderCamButton();
  void refreshCamDevices();
  renderLink();
  renderViewers([]);
  renderControls();
  audioSupport = await window.telao.audioSupport().catch(() => ({ ...NO_AUDIO_SUPPORT, error: 'IPC falhou' }));
  configureAudio(audioSupport);
  await refreshAudioOptions(true);
  await refreshSources();
}

void init();
