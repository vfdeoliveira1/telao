// Mensagens JSON trocadas pelo DataChannel entre host e espectador.

/** Espectador → host: se apresenta logo ao conectar. */
export interface HelloMessage {
  type: 'hello';
  name: string;
}

/** Host → espectador: estado da transmissão. */
export interface StatusMessage {
  type: 'status';
  paused: boolean;
  sourceTitle: string;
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

/** Fase 4. */
export interface ChatMessage {
  type: 'chat';
  text: string;
}

export type Message = HelloMessage | StatusMessage | StatsMessage | RejectMessage | ChatMessage;

export const MAX_NAME_LENGTH = 40;
const MAX_TEXT_LENGTH = 500;

function cleanText(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  // remove caracteres de controle
  return value.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max);
}

function finiteOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** Valida dados vindos do outro lado. Retorna `null` se a mensagem for inválida. */
export function parseMessage(data: unknown): Message | null {
  if (!data || typeof data !== 'object') return null;
  const d = data as Record<string, unknown>;
  switch (d.type) {
    case 'hello': {
      const name = cleanText(d.name, MAX_NAME_LENGTH);
      return name === null ? null : { type: 'hello', name: name || 'Anônimo' };
    }
    case 'status': {
      const sourceTitle = cleanText(d.sourceTitle, 200);
      if (sourceTitle === null || typeof d.paused !== 'boolean') return null;
      return { type: 'status', paused: d.paused, sourceTitle };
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
      const text = cleanText(d.text, MAX_TEXT_LENGTH);
      return text ? { type: 'chat', text } : null;
    }
    default:
      return null;
  }
}
