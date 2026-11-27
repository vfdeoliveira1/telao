// UI do host: seletor de janela, fonte de áudio, código da sala, link e espectadores.

import {
  DEFAULT_CODEC,
  DEFAULT_QUALITY_ID,
  generateRoomCode,
  isVideoCodec,
  QUALITY_PRESETS,
  qualityById,
  roomLink,
  VIDEO_CODECS,
  WEB_URL,
  type QualityPreset,
  type SignalingState,
  type VideoCodec,
} from '@telao/shared';
import type { AudioSupport, SourceInfo } from '../preload/api';
import { Capture, cleanIpcError, describeAudio, type AudioSource } from './capture';
import { Host, type HostSettings, type SendStats, type ViewerView } from './host';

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

let roomCode = generateRoomCode();
let sources: SourceInfo[] = [];
let selected: SourceInfo | null = null;
let capture: Capture | null = null;
let host: Host | null = null;
let starting = false;
let audioSupport: AudioSupport = { available: false, error: null };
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
  pickPanel.hidden = live;
  livePanel.hidden = !live;
  startBtn.hidden = live;
  startBtn.disabled = !selected || starting;
  startBtn.textContent = starting ? 'Iniciando…' : 'Iniciar transmissão';
  newCodeBtn.disabled = live;
  copyBtn.disabled = !live;
  copyBtn.title = live ? '' : 'Inicie a transmissão primeiro';
  renderVideoHint();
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

function selectSource(source: SourceInfo): void {
  const changed = selected?.id !== source.id;
  selected = source;
  renderSources();
  renderControls();
  if (changed) void refreshAudioOptions(true);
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
      el('img', { className: 'thumb', src: source.thumbnail, alt: '' }),
      label,
    ]);
    if (selected?.id === source.id) card.classList.add('selected');
    card.addEventListener('click', () => selectSource(source));
    card.addEventListener('dblclick', () => {
      selectSource(source);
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
 */
async function refreshAudioOptions(resetChoice: boolean): Promise<void> {
  const previous = resetChoice ? null : audioSelect.value;
  const options = new Map<string, AudioSource>();
  const nodes: HTMLElement[] = [];
  let defaultValue = 'system';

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
  nodes.push(el('option', { value: 'system', textContent: 'Som do Windows inteiro (inclui o Discord)' }));
  options.set('none', { kind: 'none' });
  nodes.push(el('option', { value: 'none', textContent: 'Sem áudio' }));

  // ao vivo, a fonte atual continua selecionada mesmo que tenha saído da lista
  const current = capture?.audioSource;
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
    audioHint.textContent = `Captura de áudio por janela indisponível (${audioSupport.error ?? 'addon não carregado'}). Rode "npm run build:native".`;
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
  if (!selected || host || starting) return;
  starting = true;
  renderControls();
  const source = selected;
  let result: Awaited<ReturnType<typeof Capture.start>>;
  try {
    result = await Capture.start(source.id, selectedAudio(), currentQuality());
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

  capture.videoTrack.addEventListener('ended', () => {
    if (host) {
      stop();
      toast('A janela transmitida foi fechada.', true);
    }
  });

  preview.srcObject = capture.stream;
  liveTitle.textContent = source.name;
  host = new Host(roomCode, capture.stream, source.name, currentSettings(), {
    onRejoin: (name) => toast(`${name} reconectou`),
    onSignaling: (state, detail) => {
      setSignal(state, detail);
      if (state === 'error') toast(`Erro na sinalização: ${detail ?? 'desconhecido'}`, true);
    },
    onViewersChanged: renderViewers,
    onRequest: (name) => {
      void window.telao.requestAttention();
      toast(`${name} quer assistir`);
    },
    onIncoming: () => toast('Alguém está conectando…'),
    onIncomingFailed: () =>
      toast('Alguém tentou conectar, mas a conexão direta não completou (firewall, VPN ou rede).', true),
  });
  starting = false;
  startMeter();
  renderControls();
}

function stop(): void {
  host?.stop();
  host = null;
  capture?.stop();
  capture = null;
  preview.srcObject = null;
  stopMeter();
  setSignal('offline');
  renderViewers([]);
  renderControls();
  void refreshSources();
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
copyBtn.addEventListener('click', async () => {
  await window.telao.copyText(linkInput.value);
  toast('Link copiado! Cole no Discord.');
});
linkInput.addEventListener('focus', () => linkInput.select());
newCodeBtn.addEventListener('click', () => {
  if (host) return;
  roomCode = generateRoomCode();
  renderLink();
  toast('Novo código gerado. O link antigo deixou de valer.');
});

window.telao.onAudioError((message) => {
  toast(`O áudio parou: ${message}`, true);
  if (capture) void capture.setAudio({ kind: 'none' }).finally(() => void refreshAudioOptions(false));
});

window.addEventListener('beforeunload', () => {
  host?.stop();
  capture?.stop();
});

async function init(): Promise<void> {
  initVideoSettings();
  renderLink();
  renderViewers([]);
  renderControls();
  audioSupport = await window.telao.audioSupport().catch(() => ({ available: false, error: 'IPC falhou' }));
  await refreshAudioOptions(true);
  await refreshSources();
}

void init();
