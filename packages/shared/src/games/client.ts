// GameClient: o lado de quem joga ou assiste (site, e também o host para a própria UI).
//
// Recebe as mensagens game_* do host, ignora versões velhas/repetidas do estado e avisa a UI.
// Manda só intenções (pedido, resposta a convite, jogada, revanche, sair). Não existe estado
// otimista: a jogada só aparece quando o estado do host chega.
//
// Sem DOM e sem rede: o envio é injetado (no site vai pelo DataChannel; no host vai direto
// para a GameSession).

import type { GamePlayerInfo, GameScore, Message } from '../protocol';
import { gameById } from './registry';
import type { GameResult, GameRules, PlayerId } from './types';

const LOG = '[game]';

export interface ClientGame {
  sessionId: string;
  gameId: string;
  rules: GameRules<any, any>;
  players: GamePlayerInfo[];
  round: number;
  score: GameScore;
  /** Estado do jogo (o cliente serve qualquer jogo; cada view tipa o seu). */
  state: any;
  /** versão do estado (a última aplicada) */
  seq: number;
  /** { by, move } da última jogada aceita */
  lastMove: { by: PlayerId; move: unknown } | null;
  paused: boolean;
  /** jogadores desconectados */
  away: PlayerId[];
  /** jogadores que já pediram revanche */
  rematch: PlayerId[];
  /** null = em andamento */
  result: GameResult | null;
  /** eu estou jogando (senão só assisto) */
  isPlayer: boolean;
}

export interface ClientInvite {
  sessionId: string;
  gameId: string;
  /** quem convidou */
  from: string;
}

export interface GameClientEvents {
  /** a partida mudou (null = acabou ou ainda não há) */
  onGame?(game: ClientGame | null): void;
  /** chegou um convite (null = sumiu) */
  onInvite?(invite: ClientInvite | null): void;
  /** aviso curto para a UI: jogada inválida, pedido recusado, partida encerrada… */
  onNotice?(text: string): void;
}

export interface GameClientOptions {
  /** Meu id de jogador. No site chega no `welcome`; no host é 'host'. */
  me?: PlayerId | null;
  send(msg: Message): void;
  events?: GameClientEvents;
  /** padrão: o registry */
  lookup?: (gameId: string) => GameRules<any, any> | null;
}

export class GameClient {
  private me: PlayerId | null;
  private current: ClientGame | null = null;
  private invite: ClientInvite | null = null;
  private pendingRequest: string | null = null;
  private readonly send: (msg: Message) => void;
  private readonly events: GameClientEvents;
  private readonly lookup: (gameId: string) => GameRules<any, any> | null;

  constructor(options: GameClientOptions) {
    this.me = options.me ?? null;
    this.send = options.send;
    this.events = options.events ?? {};
    this.lookup = options.lookup ?? gameById;
  }

  get game(): ClientGame | null {
    return this.current;
  }

  get pendingInvite(): ClientInvite | null {
    return this.invite;
  }

  /** Esperando o host aceitar o meu pedido? */
  get requesting(): string | null {
    return this.pendingRequest;
  }

  get myId(): PlayerId | null {
    return this.me;
  }

  setMe(id: PlayerId): void {
    this.me = id;
    if (this.current) {
      this.current = { ...this.current, isPlayer: this.current.players.some((p) => p.id === id) };
      this.events.onGame?.(this.current);
    }
  }

  /** Conexão caiu: limpa tudo (o host manda game_start de novo quando eu voltar). */
  reset(): void {
    const hadGame = this.current !== null;
    const hadInvite = this.invite !== null;
    this.current = null;
    this.invite = null;
    this.pendingRequest = null;
    if (hadGame) this.events.onGame?.(null);
    if (hadInvite) this.events.onInvite?.(null);
  }

  // ---------- ações ----------

  /** Espectador pede para jogar. */
  request(gameId: string): void {
    if (this.current || this.pendingRequest !== null) return;
    this.pendingRequest = gameId;
    this.send({ type: 'game_request', gameId });
  }

  /** Responde ao convite. */
  answer(accept: boolean): void {
    const invite = this.invite;
    if (!invite) return;
    this.send({ type: 'game_answer', sessionId: invite.sessionId, accept });
    this.invite = null;
    this.events.onInvite?.(null);
  }

  /** Manda uma jogada. Retorna false se não dá para jogar agora. */
  move(move: unknown): boolean {
    const g = this.current;
    if (!g || !g.isPlayer || g.result || g.paused) return false;
    this.send({ type: 'game_move', sessionId: g.sessionId, seq: g.seq, move });
    return true;
  }

  rematch(): void {
    const g = this.current;
    if (!g || !g.isPlayer || !g.result || g.paused) return;
    this.send({ type: 'game_rematch', sessionId: g.sessionId });
  }

  /** Sai da partida (o host encerra para todos). */
  leave(): void {
    const g = this.current;
    if (g) this.send({ type: 'game_end', sessionId: g.sessionId, reason: 'saiu' });
  }

  // ---------- mensagens do host ----------

  handle(msg: Message): void {
    switch (msg.type) {
      case 'game_invite': {
        if (!this.lookup(msg.gameId)) return;
        this.invite = { sessionId: msg.sessionId, gameId: msg.gameId, from: msg.from };
        this.events.onInvite?.(this.invite);
        return;
      }
      case 'game_start': {
        const rules = this.lookup(msg.gameId);
        if (!rules) {
          console.warn(LOG, 'jogo desconhecido, ignorando:', msg.gameId);
          return;
        }
        this.pendingRequest = null;
        if (this.invite?.sessionId === msg.sessionId) {
          this.invite = null;
          this.events.onInvite?.(null);
        }
        this.current = {
          sessionId: msg.sessionId,
          gameId: msg.gameId,
          rules,
          players: msg.players,
          round: msg.round,
          score: msg.score,
          state: msg.state,
          seq: msg.seq,
          lastMove: null,
          paused: false,
          away: [],
          rematch: [],
          result: this.resultOf(rules, msg.state),
          isPlayer: this.me !== null && msg.players.some((p) => p.id === this.me),
        };
        this.events.onGame?.(this.current);
        return;
      }
      case 'game_state': {
        const g = this.current;
        if (!g || msg.sessionId !== g.sessionId || msg.seq <= g.seq) return;
        this.current = {
          ...g,
          state: msg.state,
          seq: msg.seq,
          lastMove: isLastMove(msg.lastMove) ? msg.lastMove : null,
          paused: msg.paused,
          away: msg.away ?? [],
          rematch: msg.rematch ?? [],
          score: msg.score,
          result: this.resultOf(g.rules, msg.state),
        };
        this.events.onGame?.(this.current);
        return;
      }
      case 'game_error': {
        if (this.current && msg.sessionId === this.current.sessionId) this.events.onNotice?.(msg.reason);
        return;
      }
      case 'game_end': {
        if (this.current && msg.sessionId === this.current.sessionId) {
          this.current = null;
          this.events.onGame?.(null);
          this.events.onNotice?.(msg.reason);
        } else if (this.invite && msg.sessionId === this.invite.sessionId) {
          this.invite = null;
          this.events.onInvite?.(null);
          this.events.onNotice?.(msg.reason);
        } else if (this.pendingRequest !== null && !this.current) {
          // resposta a um pedido recusado: o sessionId é novo, não há sessão
          this.pendingRequest = null;
          this.events.onNotice?.(msg.reason);
        }
        return;
      }
      default:
        return;
    }
  }

  private resultOf(rules: GameRules<any, any>, state: unknown): GameResult | null {
    try {
      return rules.result(state);
    } catch (err) {
      console.warn(LOG, 'estado inválido vindo do host', err);
      return null;
    }
  }
}

function isLastMove(v: unknown): v is { by: PlayerId; move: unknown } {
  return !!v && typeof v === 'object' && typeof (v as { by?: unknown }).by === 'string';
}
