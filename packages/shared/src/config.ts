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
  /** Com 1 espectador. */
  single: 8_000_000,
  /** Orçamento total dividido entre N espectadores. */
  total: 12_000_000,
  /** Mínimo por espectador. */
  min: 2_500_000,
} as const;

/** Bitrate do Opus estéreo (bps). */
export const AUDIO_BITRATE = 128_000;

export function videoBitrateFor(viewerCount: number): number {
  if (viewerCount <= 1) return VIDEO_BITRATE.single;
  return Math.max(VIDEO_BITRATE.min, Math.floor(VIDEO_BITRATE.total / viewerCount));
}

// ---------- Código da sala ----------

const ROOM_ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567'; // base32 (32 símbolos)
export const ROOM_CODE_LENGTH = 10;
const ROOM_CODE_RE = new RegExp(`^[a-z2-7]{${ROOM_CODE_LENGTH}}$`);

/** Gera um código de sala aleatório (10 caracteres base32 = 50 bits). */
export function generateRoomCode(): string {
  const bytes = new Uint8Array(ROOM_CODE_LENGTH);
  crypto.getRandomValues(bytes);
  // 256 é múltiplo de 32, então `& 31` não introduz viés.
  return Array.from(bytes, (b) => ROOM_ALPHABET[b & 31]).join('');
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
