// Configuração compartilhada entre o Telão Web e o Telão Desktop.

/** Prefixo do peer id do host no servidor PeerJS: `telao-<código>`. */
export const PEER_ID_PREFIX = 'telao-';

/** Endereço público do Telão Web (GitHub Pages). */
export const WEB_URL = 'https://vfdeoliveira1.github.io/telao/';

/** Máximo de espectadores simultâneos (malha: o host manda uma cópia para cada um). */
export const MAX_VIEWERS = 4;

/**
 * Servidores ICE.
 *
 * TURN: preencher com as credenciais do plano gratuito do Metered
 * (https://www.metered.ca/stun-turn → "Open Relay"). Sem TURN, quem estiver atrás
 * de CGNAT de operadora pode não conseguir conectar. As credenciais ficam
 * públicas de qualquer jeito (site estático), por isso usar só o plano gratuito.
 */
export const ICE_SERVERS: RTCIceServer[] = [
  { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
  // {
  //   urls: [
  //     'turn:global.relay.metered.ca:80',
  //     'turn:global.relay.metered.ca:443',
  //     'turns:global.relay.metered.ca:443?transport=tcp',
  //   ],
  //   username: '<usuario>',
  //   credential: '<senha>',
  // },
];

/** Bitrate de vídeo (bps). */
export const VIDEO_BITRATE = {
  /** Com 1 espectador (1080p60; os outros presets usam menos). */
  single: 8_000_000,
  /** Orçamento total dividido entre N espectadores. */
  total: 12_000_000,
  /** Mínimo por espectador. */
  min: 2_500_000,
} as const;

/** Bitrate inicial sugerido ao encoder (kbps), para a imagem não começar borrada. */
export const VIDEO_START_BITRATE_KBPS = 3000;

/** Bitrate do Opus estéreo (bps). */
export const AUDIO_BITRATE = 128_000;

// ---------- Webcam ----------

/** Webcam: só vídeo (a voz continua no Discord), leve para não competir com o filme. */
export const CAM_BITRATE = 350_000;
export const CAM_FRAME_RATE = 24;

export const CAM_CONSTRAINTS: MediaTrackConstraints = {
  width: { ideal: 640, max: 1280 },
  height: { ideal: 360, max: 720 },
  frameRate: { ideal: CAM_FRAME_RATE, max: 30 },
};

/** Id da câmera do host nas mensagens/metadados (os espectadores usam o peer id). */
export const HOST_CAM_ID = 'host';

/**
 * Bitrate de vídeo por espectador.
 * `budget` é o máximo com 1 espectador (depende do preset de qualidade).
 */
export function videoBitrateFor(viewerCount: number, budget: number = VIDEO_BITRATE.single): number {
  if (viewerCount <= 1) return budget;
  return Math.max(VIDEO_BITRATE.min, Math.min(budget, Math.floor(VIDEO_BITRATE.total / viewerCount)));
}

// ---------- Qualidade e codec ----------

export interface QualityPreset {
  id: string;
  label: string;
  width: number;
  height: number;
  frameRate: number;
  /** bps com 1 espectador */
  bitrate: number;
}

export const QUALITY_PRESETS: readonly QualityPreset[] = [
  { id: '1080p60', label: '1080p · 60 fps', width: 1920, height: 1080, frameRate: 60, bitrate: 8_000_000 },
  { id: '1080p30', label: '1080p · 30 fps', width: 1920, height: 1080, frameRate: 30, bitrate: 6_000_000 },
  { id: '720p60', label: '720p · 60 fps', width: 1280, height: 720, frameRate: 60, bitrate: 5_000_000 },
  { id: '720p30', label: '720p · 30 fps', width: 1280, height: 720, frameRate: 30, bitrate: 3_500_000 },
];

export const DEFAULT_QUALITY_ID = '1080p60';

export function qualityById(id: string | null | undefined): QualityPreset {
  return QUALITY_PRESETS.find((q) => q.id === id) ?? QUALITY_PRESETS[0]!;
}

export type VideoCodec = 'H264' | 'VP9' | 'VP8';

// VP9 é o padrão: nos testes o encoder H.264 do Electron estourava o bitrate pedido e o
// controle de congestionamento derrubava a resolução (960×540 a 8 Mbps), enquanto o VP9
// mandava 1080p60 cheio. Se o espectador não suportar VP9, a negociação cai para o próximo.
export const VIDEO_CODECS: readonly { id: VideoCodec; label: string }[] = [
  { id: 'VP9', label: 'VP9 (recomendado)' },
  { id: 'H264', label: 'H.264' },
  { id: 'VP8', label: 'VP8' },
];

export const DEFAULT_CODEC: VideoCodec = 'VP9';

export function isVideoCodec(value: unknown): value is VideoCodec {
  return value === 'H264' || value === 'VP9' || value === 'VP8';
}

// ---------- Código da sala ----------

const ROOM_ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567'; // base32 (32 símbolos)
export const ROOM_CODE_LENGTH = 10;
const ROOM_CODE_RE = new RegExp(`^[a-z2-7]{${ROOM_CODE_LENGTH}}$`);

function randomBase32(length: number): string {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  // 256 é múltiplo de 32, então `& 31` não introduz viés.
  return Array.from(bytes, (b) => ROOM_ALPHABET[b & 31]).join('');
}

/** Gera um código de sala aleatório (10 caracteres base32 = 50 bits). */
export function generateRoomCode(): string {
  return randomBase32(ROOM_CODE_LENGTH);
}

/** Id de uma sessão de jogo (base32, 10 caracteres). */
export function generateSessionId(): string {
  return randomBase32(10);
}

export const REJOIN_TOKEN_LENGTH = 26; // 130 bits

/** Ficha que o host entrega ao aceitar um espectador; com ela o espectador reconecta sem nova aprovação. */
export function generateRejoinToken(): string {
  return randomBase32(REJOIN_TOKEN_LENGTH);
}

export function isValidRoomCode(code: string): boolean {
  return ROOM_CODE_RE.test(code);
}

/** Monta o link do espectador. O código vai no hash para não ir para logs de servidor. */
export function roomLink(code: string, baseUrl: string = WEB_URL): string {
  return `${baseUrl}#s=${code}`;
}

/** Lê o código da sala de um hash do tipo `#s=<codigo>`. */
export function parseRoomCode(hash: string): string | null {
  const params = new URLSearchParams(hash.replace(/^#/, ''));
  const code = params.get('s')?.trim().toLowerCase() ?? '';
  return isValidRoomCode(code) ? code : null;
}
