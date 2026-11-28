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
  /**
   * Id estável do espectador nos jogos (o peer id do primeiro aceite). Não muda ao reconectar
   * com a ficha, ao contrário do peer id. Identifica "eu" para o GameClient.
   */
  id?: string;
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

// ---------- Jogos (ver CLAUDE.md → Jogos) ----------

export interface GamePlayerInfo {
  id: string;
  name: string;
}

/** Placar da série: vitórias por jogador e empates. */
export interface GameScore {
  wins: Record<string, number>;
  draws: number;
}

/** Espectador → host: quer jogar. */
export interface GameRequestMessage {
  type: 'game_request';
  gameId: string;
}

/** Host → convidado. */
export interface GameInviteMessage {
  type: 'game_invite';
  sessionId: string;
  gameId: string;
  /** nome de quem convidou */
  from: string;
}

/** Convidado → host. */
export interface GameAnswerMessage {
  type: 'game_answer';
  sessionId: string;
  accept: boolean;
}

/** Host → todos: começa a partida (ou uma revanche, com o mesmo sessionId). */
export interface GameStartMessage {
  type: 'game_start';
  sessionId: string;
  gameId: string;
  players: GamePlayerInfo[];
  round: number;
  score: GameScore;
  state: unknown;
  seq: number;
}

/** Jogador → host. `seq` = versão do estado que ele viu; `move` é opaco aqui (o jogo valida). */
export interface GameMoveMessage {
  type: 'game_move';
  sessionId: string;
  seq: number;
  move: unknown;
}

/** Host → todos: novo estado. `seq` é a versão do estado (sobe a cada mudança, não só a cada jogada). */
export interface GameStateMessage {
  type: 'game_state';
  sessionId: string;
  seq: number;
  state: unknown;
  /** { by, move } da última jogada aceita, ou null */
  lastMove: unknown;
  paused: boolean;
  score: GameScore;
  /** jogadores desconectados (paused = away.length > 0) */
  away?: string[];
  /** jogadores que já pediram revanche */
  rematch?: string[];
}

/** Host → quem mandou uma jogada inválida. */
export interface GameErrorMessage {
  type: 'game_error';
  sessionId: string;
  reason: string;
}

export interface GameRematchMessage {
  type: 'game_rematch';
  sessionId: string;
}

/**
 * Host → todos (ou jogador → host, para sair). Também é a resposta do host a um `game_request`
 * recusado: nesse caso o sessionId é novo (não há sessão) e o cliente que está esperando
 * resposta entende como recusa.
 */
export interface GameEndMessage {
  type: 'game_end';
  sessionId: string;
  reason: string;
}

export type GameMessage =
  | GameRequestMessage
  | GameInviteMessage
  | GameAnswerMessage
  | GameStartMessage
  | GameMoveMessage
  | GameStateMessage
  | GameErrorMessage
  | GameRematchMessage
  | GameEndMessage;

export type Message =
  | HelloMessage
  | WelcomeMessage
  | ByeMessage
  | StatusMessage
  | StatsMessage
  | RejectMessage
  | ChatMessage
  | GameMessage;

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

// ---------- validação das mensagens de jogo (só o envelope; o conteúdo é do jogo) ----------

/** limite do JSON de move/state/lastMove */
export const MAX_GAME_PAYLOAD = 16 * 1024;
const SESSION_ID_RE = /^[a-z2-7]{6,32}$/;
const GAME_ID_RE = /^[a-z0-9-]{1,32}$/;
const PLAYER_ID_RE = /^[\w-]{1,64}$/;
const MAX_PLAYERS_LISTED = 8;
const MAX_COUNTER = 1_000_000_000;

function sessionIdOf(v: unknown): string | null {
  return typeof v === 'string' && SESSION_ID_RE.test(v) ? v : null;
}

function gameIdOf(v: unknown): string | null {
  return typeof v === 'string' && GAME_ID_RE.test(v) ? v : null;
}

function counterOf(v: unknown): number | null {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= MAX_COUNTER ? v : null;
}

/** JSON dentro do limite? (dados de JSON.parse não têm ciclos, mas por segurança) */
function payloadOk(v: unknown): boolean {
  try {
    const json = JSON.stringify(v);
    return json === undefined || json.length <= MAX_GAME_PAYLOAD;
  } catch {
    return false;
  }
}

function playerIdsOf(v: unknown): string[] | null {
  if (!Array.isArray(v) || v.length > MAX_PLAYERS_LISTED) return null;
  return v.every((x) => typeof x === 'string' && PLAYER_ID_RE.test(x)) ? (v as string[]) : null;
}

function playersOf(v: unknown): GamePlayerInfo[] | null {
  if (!Array.isArray(v) || v.length === 0 || v.length > MAX_PLAYERS_LISTED) return null;
  const out: GamePlayerInfo[] = [];
  for (const p of v) {
    if (!p || typeof p !== 'object') return null;
    const { id, name } = p as Record<string, unknown>;
    const clean = cleanText(name, MAX_NAME_LENGTH);
    if (typeof id !== 'string' || !PLAYER_ID_RE.test(id) || clean === null) return null;
    out.push({ id, name: clean || 'Jogador' });
  }
  return out;
}

function scoreOf(v: unknown): GameScore | null {
  if (!v || typeof v !== 'object') return null;
  const { wins, draws } = v as Record<string, unknown>;
  const d = counterOf(draws);
  if (d === null || !wins || typeof wins !== 'object' || Array.isArray(wins)) return null;
  const entries = Object.entries(wins as Record<string, unknown>);
  if (entries.length > MAX_PLAYERS_LISTED) return null;
  const out: Record<string, number> = {};
  for (const [id, n] of entries) {
    const c = counterOf(n);
    if (!PLAYER_ID_RE.test(id) || c === null) return null;
    out[id] = c;
  }
  return { wins: out, draws: d };
}

function parseGameMessage(d: Record<string, unknown>): GameMessage | null {
  switch (d.type) {
    case 'game_request': {
      const gameId = gameIdOf(d.gameId);
      return gameId ? { type: 'game_request', gameId } : null;
    }
    case 'game_invite': {
      const sessionId = sessionIdOf(d.sessionId);
      const gameId = gameIdOf(d.gameId);
      const from = cleanText(d.from, MAX_NAME_LENGTH);
      return sessionId && gameId && from !== null ? { type: 'game_invite', sessionId, gameId, from } : null;
    }
    case 'game_answer': {
      const sessionId = sessionIdOf(d.sessionId);
      return sessionId && typeof d.accept === 'boolean' ? { type: 'game_answer', sessionId, accept: d.accept } : null;
    }
    case 'game_start': {
      const sessionId = sessionIdOf(d.sessionId);
      const gameId = gameIdOf(d.gameId);
      const players = playersOf(d.players);
      const round = counterOf(d.round);
      const score = scoreOf(d.score);
      const seq = counterOf(d.seq);
      if (!sessionId || !gameId || !players || round === null || !score || seq === null) return null;
      if (!('state' in d) || d.state === undefined || !payloadOk(d.state)) return null;
      return { type: 'game_start', sessionId, gameId, players, round, score, state: d.state, seq };
    }
    case 'game_move': {
      const sessionId = sessionIdOf(d.sessionId);
      const seq = counterOf(d.seq);
      if (!sessionId || seq === null || !payloadOk(d.move)) return null;
      return { type: 'game_move', sessionId, seq, move: d.move };
    }
    case 'game_state': {
      const sessionId = sessionIdOf(d.sessionId);
      const seq = counterOf(d.seq);
      const score = scoreOf(d.score);
      if (!sessionId || seq === null || !score || typeof d.paused !== 'boolean') return null;
      if (!('state' in d) || d.state === undefined || !payloadOk(d.state) || !payloadOk(d.lastMove)) return null;
      const msg: GameStateMessage = {
        type: 'game_state',
        sessionId,
        seq,
        state: d.state,
        lastMove: d.lastMove ?? null,
        paused: d.paused,
        score,
      };
      if (d.away !== undefined) {
        const away = playerIdsOf(d.away);
        if (!away) return null;
        msg.away = away;
      }
      if (d.rematch !== undefined) {
        const rematch = playerIdsOf(d.rematch);
        if (!rematch) return null;
        msg.rematch = rematch;
      }
      return msg;
    }
    case 'game_error': {
      const sessionId = sessionIdOf(d.sessionId);
      return sessionId ? { type: 'game_error', sessionId, reason: cleanText(d.reason, 200) ?? '' } : null;
    }
    case 'game_rematch': {
      const sessionId = sessionIdOf(d.sessionId);
      return sessionId ? { type: 'game_rematch', sessionId } : null;
    }
    case 'game_end': {
      const sessionId = sessionIdOf(d.sessionId);
      return sessionId ? { type: 'game_end', sessionId, reason: cleanText(d.reason, 200) ?? '' } : null;
    }
    default:
      return null;
  }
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
      if (!token) return null;
      const id = typeof d.id === 'string' && PLAYER_ID_RE.test(d.id) ? d.id : undefined;
      return id ? { type: 'welcome', token, id } : { type: 'welcome', token };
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
      return typeof d.type === 'string' && d.type.startsWith('game_') ? parseGameMessage(d) : null;
  }
}
