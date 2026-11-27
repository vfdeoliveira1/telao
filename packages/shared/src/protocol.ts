// Mensagens JSON trocadas pelo DataChannel entre host e espectador.

/** Espectador → host: se apresenta logo ao conectar. */
export interface HelloMessage {
  type: 'hello';
  name: string;
  /** Ficha recebida num `welcome` anterior: reconecta sem nova aprovação. */
  token: string | null;
}

/** Host → espectador: aceito. Guarde a ficha para reconectar. */
export interface WelcomeMessage {
  type: 'welcome';
  token: string;
}

/** Host → espectador: encerrou de propósito (parou a transmissão ou desconectou você). Não reconectar. */
export interface ByeMessage {
  type: 'bye';
  reason: string;
}

/** Host → espectador: estado da transmissão. */
export interface StatusMessage {
  type: 'status';
  paused: boolean;
  sourceTitle: string;
  /** false = host transmitindo só a câmera (a track de vídeo principal é só reserva) */
  video: boolean;
}

/** Espectador → host: estatísticas a cada 2 s. */
export interface StatsMessage {
  type: 'stats';
  /** ms */
  rtt: number | null;
  fps: number | null;
  /** bps */
  bitrate: number | null;
}

/** Host → espectador: pedido recusado (ou sala cheia). */
export interface RejectMessage {
  type: 'reject';
  reason: string;
}

/**
 * Chat. Espectador → host: só `text`. Host → espectadores: com `from`/`fromId`, preenchidos
 * pelo host com o nome que ELE registrou (ninguém se passa por outra pessoa).
 */
export interface ChatMessage {
  type: 'chat';
  text: string;
  /** nome de quem mandou (só host → espectador) */
  from?: string;
  /** peer id de quem mandou, ou 'host' (só host → espectador) */
  fromId?: string;
}

export type Message =
  | HelloMessage
  | WelcomeMessage
  | ByeMessage
  | StatusMessage
  | StatsMessage
  | RejectMessage
  | ChatMessage;

export const MAX_NAME_LENGTH = 40;
export const MAX_CHAT_LENGTH = 500;

/** Limpa texto vindo do outro lado (caracteres de controle, espaços, tamanho). `null` se não for string. */
export function cleanText(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  // remove caracteres de controle
  return value.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max);
}

function finiteOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

const TOKEN_RE = /^[a-z2-7]{16,64}$/;

function tokenOrNull(value: unknown): string | null {
  return typeof value === 'string' && TOKEN_RE.test(value) ? value : null;
}

/** Valida dados vindos do outro lado. Retorna `null` se a mensagem for inválida. */
export function parseMessage(data: unknown): Message | null {
  if (!data || typeof data !== 'object') return null;
  const d = data as Record<string, unknown>;
  switch (d.type) {
    case 'hello': {
      const name = cleanText(d.name, MAX_NAME_LENGTH);
      return name === null ? null : { type: 'hello', name: name || 'Anônimo', token: tokenOrNull(d.token) };
    }
    case 'welcome': {
      const token = tokenOrNull(d.token);
      return token ? { type: 'welcome', token } : null;
    }
    case 'bye':
      return { type: 'bye', reason: cleanText(d.reason, 200) ?? '' };
    case 'status': {
      const sourceTitle = cleanText(d.sourceTitle, 200);
      if (sourceTitle === null || typeof d.paused !== 'boolean') return null;
      return { type: 'status', paused: d.paused, sourceTitle, video: typeof d.video === 'boolean' ? d.video : true };
    }
    case 'stats':
      return {
        type: 'stats',
        rtt: finiteOrNull(d.rtt),
        fps: finiteOrNull(d.fps),
        bitrate: finiteOrNull(d.bitrate),
      };
    case 'reject':
      return { type: 'reject', reason: cleanText(d.reason, 200) ?? '' };
    case 'chat': {
      const text = cleanText(d.text, MAX_CHAT_LENGTH);
      if (!text) return null;
      const msg: ChatMessage = { type: 'chat', text };
      const from = cleanText(d.from, MAX_NAME_LENGTH);
      if (from) msg.from = from;
      if (typeof d.fromId === 'string' && /^[\w-]{1,64}$/.test(d.fromId)) msg.fromId = d.fromId;
      return msg;
    }
    default:
      return null;
  }
}
