// GameSession: a autoridade do jogo, roda no host.
//
// - O espectador manda só a *intenção* (game_move); o host valida com as regras do jogo,
//   aplica e manda o estado novo para todo mundo (game_state). Não há UI otimista.
// - Uma sessão por vez na sala. O host sempre joga (é um dos players) e vê o jogo pelo seu
//   próprio GameClient, ligado a esta sessão em processo (id 'host').
// - Sem DOM e sem rede: o envio é um `SessionTransport` injetado (no app, o Host liga isso
//   aos DataChannels), então tudo aqui é testável com um transporte em memória.
//
// Ids de jogador são estáveis (não mudam quando o espectador reconecta e ganha um peer id novo):
// quem traduz peer id ↔ id de jogador é o Host (ver `welcome.id`).

import { generateSessionId, HOST_CAM_ID } from '../config';
import type { GameScore, Message } from '../protocol';
import { gameById } from './registry';
import { isMoveError, type GameResult, type GameRules, type PlayerId } from './types';

const LOG = '[game]';
export const INVITE_TIMEOUT_MS = 60_000;
export const REJOIN_TIMEOUT_MS = 60_000;

export interface SessionTransport {
  /** Envia para um jogador/espectador (ou 'host' = a própria UI do host). */
  send(to: PlayerId, msg: Message): void;
  /** Espectadores conectados e aceitos (sem o host). */
  connected(): PlayerId[];
  nameOf(id: PlayerId): string;
}

export interface GameRequest {
  from: PlayerId;
  name: string;
  gameId: string;
}

export type SessionPhase = 'idle' | 'inviting' | 'playing';

export interface SessionSnapshot {
  phase: SessionPhase;
  sessionId: string | null;
  gameId: string | null;
  players: PlayerId[];
  /** convidados que ainda não responderam */
  pending: PlayerId[];
  /** jogadores desconectados */
  away: PlayerId[];
  requests: GameRequest[];
}

export interface SessionEvents {
  /** a lista de pedidos pendentes mudou (a UI do host mostra Aceitar/Recusar) */
  onRequests?(requests: GameRequest[]): void;
  /** a fase mudou */
  onPhase?(snapshot: SessionSnapshot): void;
  /**
   * Aviso para o host quando um convite acaba sem partida (recusado, sem resposta, convidado
   * saiu). Durante a partida o aviso vem pelo GameClient do host (game_end).
   */
  onNotice?(text: string): void;
}

export interface SessionOptions {
  /** padrão: o registry */
  lookup?: (gameId: string) => GameRules<any, any> | null;
  newSessionId?: () => string;
  events?: SessionEvents;
}

export class GameSession {
  private readonly lookup: (gameId: string) => GameRules<any, any> | null;
  private readonly newId: () => string;
  private readonly events: SessionEvents;

  private phase: SessionPhase = 'idle';
  private sessionId = '';
  private rules: GameRules<any, any> | null = null;
  private players: PlayerId[] = [];
  private state: unknown = null;
  private seq = 0;
  private round = 0;
  private score: GameScore = { wins: {}, draws: 0 };
  private lastMove: { by: PlayerId; move: unknown } | null = null;
  private readonly pending = new Set<PlayerId>();
  private readonly away = new Set<PlayerId>();
  private readonly rematch = new Set<PlayerId>();
  private readonly requests = new Map<PlayerId, string>();
  private inviteTimer: ReturnType<typeof setTimeout> | null = null;
  private rejoinTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly transport: SessionTransport,
    options: SessionOptions = {},
  ) {
    this.lookup = options.lookup ?? gameById;
    this.newId = options.newSessionId ?? generateSessionId;
    this.events = options.events ?? {};
  }

  snapshot(): SessionSnapshot {
    return {
      phase: this.phase,
      sessionId: this.phase === 'idle' ? null : this.sessionId,
      gameId: this.rules?.id ?? null,
      players: [...this.players],
      pending: [...this.pending],
      away: [...this.away],
      requests: this.requestList(),
    };
  }

  // ---------- ações do host ----------

  /** Host chama os `invitees` para um jogo (o host joga junto). */
  openInvite(gameId: string, invitees: PlayerId[]): { ok: true; sessionId: string } | { error: string } {
    if (this.phase !== 'idle') return { error: 'Já tem uma partida em andamento.' };
    const rules = this.lookup(gameId);
    if (!rules) return { error: 'Jogo desconhecido.' };
    const guests = [...new Set(invitees)].filter((id) => id !== HOST_CAM_ID);
    const online = new Set(this.transport.connected());
    if (guests.some((id) => !online.has(id))) return { error: 'Um dos convidados não está mais na sala.' };
    const count = guests.length + 1;
    if (count < rules.minPlayers || count > rules.maxPlayers) {
      return { error: `${rules.name} precisa de ${playersRange(rules)}.` };
    }

    this.declineAllRequests('Já tem uma partida em andamento.');
    this.phase = 'inviting';
    this.sessionId = this.newId();
    this.rules = rules;
    this.players = [...guests, HOST_CAM_ID];
    this.pending.clear();
    for (const id of guests) this.pending.add(id);
    const from = this.transport.nameOf(HOST_CAM_ID);
    for (const id of guests) {
      this.transport.send(id, { type: 'game_invite', sessionId: this.sessionId, gameId, from });
    }
    this.inviteTimer = setTimeout(() => this.end('O convite não foi respondido.'), INVITE_TIMEOUT_MS);
    console.info(LOG, 'convite', gameId, 'para', guests.join(','));
    this.emitPhase();
    return { ok: true, sessionId: this.sessionId };
  }

  /** Host aceita o pedido de `from` para jogar: começa a partida (host + quem pediu). */
  acceptRequest(from: PlayerId): { ok: true } | { error: string } {
    const gameId = this.requests.get(from);
    if (gameId === undefined) return { error: 'O pedido não existe mais.' };
    if (this.phase !== 'idle') return { error: 'Já tem uma partida em andamento.' };
    const rules = this.lookup(gameId);
    if (!rules) return { error: 'Jogo desconhecido.' };
    if (!this.transport.connected().includes(from)) {
      this.requests.delete(from);
      this.emitRequests();
      return { error: 'Quem pediu saiu da sala.' };
    }
    if (rules.minPlayers > 2 || rules.maxPlayers < 2) {
      return { error: `${rules.name} precisa de ${playersRange(rules)}: use o convite.` };
    }
    this.declineAllRequests('Já tem uma partida em andamento.', from);
    this.requests.clear();
    this.emitRequests();
    this.sessionId = this.newId();
    this.rules = rules;
    this.players = [from, HOST_CAM_ID];
    this.startGame();
    return { ok: true };
  }

  declineRequest(from: PlayerId, reason = 'O host recusou o pedido.'): void {
    if (!this.requests.delete(from)) return;
    // não há sessão: o sessionId é novo e o cliente entende como recusa
    this.transport.send(from, { type: 'game_end', sessionId: this.newId(), reason });
    this.emitRequests();
  }

  /** Encerra a partida (ou o convite) e avisa todo mundo. */
  end(reason: string): void {
    if (this.phase === 'idle') return;
    const sessionId = this.sessionId;
    if (this.phase === 'inviting') this.events.onNotice?.(reason);
    for (const id of this.audience()) this.transport.send(id, { type: 'game_end', sessionId, reason });
    console.info(LOG, 'encerrada:', reason);
    this.reset();
    this.emitPhase();
  }

  /** O host parou a sala. */
  destroy(reason = 'A transmissão terminou.'): void {
    this.declineAllRequests(reason);
    this.end(reason);
    this.reset();
  }

  // ---------- mensagens (de espectadores e da UI do host) ----------

  /** `from` já é o id estável de jogador (o Host traduz). Só os tipos que o espectador pode mandar. */
  handle(from: PlayerId, msg: Message): void {
    switch (msg.type) {
      case 'game_request':
        return this.onRequest(from, msg.gameId);
      case 'game_answer':
        return this.onAnswer(from, msg.sessionId, msg.accept);
      case 'game_move':
        return this.onMove(from, msg.sessionId, msg.seq, msg.move);
      case 'game_rematch':
        return this.onRematch(from, msg.sessionId);
      case 'game_end':
        return this.onEnd(from, msg.sessionId);
      default:
        // game_start/state/error/invite só o host manda; o resto não é de jogo
        return;
    }
  }

  /** Espectador conectou (ou voltou com a ficha). */
  playerJoined(id: PlayerId): void {
    if (this.phase === 'inviting' && this.pending.has(id)) {
      this.transport.send(id, {
        type: 'game_invite',
        sessionId: this.sessionId,
        gameId: this.rules!.id,
        from: this.transport.nameOf(HOST_CAM_ID),
      });
      return;
    }
    if (this.phase !== 'playing') return;
    if (this.away.delete(id)) {
      console.info(LOG, this.transport.nameOf(id), 'voltou');
      if (this.away.size === 0) this.clearRejoinTimer();
      this.seq++;
      this.sendStart(id);
      this.broadcastState();
      return;
    }
    // quem entra no meio da partida assiste
    this.sendStart(id);
    this.sendState(id);
  }

  /** Espectador saiu. `permanent`: foi desconectado de propósito (kick) ou a sala parou. */
  playerLeft(id: PlayerId, permanent: boolean): void {
    if (this.requests.delete(id)) this.emitRequests();
    if (this.phase === 'inviting' && this.pending.has(id)) {
      this.end(`${this.transport.nameOf(id)} saiu da sala.`);
      return;
    }
    if (this.phase !== 'playing' || !this.players.includes(id)) return;
    if (permanent) {
      this.end(`${this.transport.nameOf(id)} saiu da sala.`);
      return;
    }
    if (this.away.has(id)) return;
    this.away.add(id);
    this.seq++;
    console.info(LOG, 'pausada: esperando', this.transport.nameOf(id));
    this.broadcastState();
    this.rejoinTimer ??= setTimeout(() => {
      const names = [...this.away].map((a) => this.transport.nameOf(a)).join(', ');
      this.end(`${names || 'Um jogador'} não voltou a tempo.`);
    }, REJOIN_TIMEOUT_MS);
  }

  // ---------- handlers ----------

  private onRequest(from: PlayerId, gameId: string): void {
    if (from === HOST_CAM_ID) return;
    if (this.phase !== 'idle') {
      this.transport.send(from, { type: 'game_end', sessionId: this.newId(), reason: 'Já tem uma partida em andamento.' });
      return;
    }
    if (!this.lookup(gameId)) {
      this.transport.send(from, { type: 'game_end', sessionId: this.newId(), reason: 'Esse jogo não existe nesta versão.' });
      return;
    }
    this.requests.set(from, gameId);
    this.emitRequests();
  }

  private onAnswer(from: PlayerId, sessionId: string, accept: boolean): void {
    if (this.phase !== 'inviting' || sessionId !== this.sessionId || !this.pending.has(from)) return;
    if (!accept) {
      this.end(`${this.transport.nameOf(from)} recusou o convite.`);
      return;
    }
    this.pending.delete(from);
    if (this.pending.size === 0) this.startGame();
    else this.emitPhase();
  }

  private onMove(from: PlayerId, sessionId: string, seq: number, rawMove: unknown): void {
    if (this.phase !== 'playing' || sessionId !== this.sessionId) return;
    const rules = this.rules!;
    const error = (reason: string): void =>
      this.transport.send(from, { type: 'game_error', sessionId: this.sessionId, reason });

    if (!this.players.includes(from)) return error('Você está só assistindo.');
    if (this.away.size > 0) return error('A partida está pausada: esperando um jogador voltar.');
    if (seq !== this.seq) return error('Sua tela estava desatualizada. Tente de novo.');
    if (rules.result(this.state) !== null) return error('A partida já acabou.');
    const move = rules.parseMove(rawMove);
    if (move === null) return error('Jogada inválida.');
    const next = rules.applyMove(this.state, from, move);
    if (isMoveError(next)) return error(next.error);

    this.state = next;
    this.seq++;
    this.lastMove = { by: from, move };
    const result = rules.result(next);
    if (result) this.addToScore(result);
    this.rematch.clear();
    this.broadcastState();
  }

  private onRematch(from: PlayerId, sessionId: string): void {
    if (this.phase !== 'playing' || sessionId !== this.sessionId) return;
    if (!this.players.includes(from) || this.rules!.result(this.state) === null || this.away.size > 0) return;
    this.rematch.add(from);
    if (this.rematch.size < this.players.length) {
      this.seq++;
      this.broadcastState();
      return;
    }
    // todos pediram: nova rodada, mesmo sessionId e placar
    this.round++;
    this.state = this.rules!.init(this.players, this.round);
    this.seq++;
    this.lastMove = null;
    this.rematch.clear();
    console.info(LOG, 'revanche, rodada', this.round);
    this.broadcastStart();
  }

  private onEnd(from: PlayerId, sessionId: string): void {
    if (this.phase === 'idle' || sessionId !== this.sessionId) return;
    if (!this.players.includes(from)) return; // quem só assiste não encerra a partida dos outros
    this.end(`${this.transport.nameOf(from)} saiu da partida.`);
  }

  // ---------- partida ----------

  private startGame(): void {
    this.clearTimers();
    this.phase = 'playing';
    this.pending.clear();
    this.away.clear();
    this.rematch.clear();
    this.round = 0;
    this.seq = 0;
    this.lastMove = null;
    this.score = { wins: Object.fromEntries(this.players.map((p) => [p, 0])), draws: 0 };
    this.state = this.rules!.init(this.players, 0);
    console.info(LOG, 'começou', this.rules!.id, 'com', this.players.join(','));
    this.broadcastStart();
    this.emitPhase();
  }

  private addToScore(result: GameResult): void {
    if (result.kind === 'draw') {
      this.score = { ...this.score, draws: this.score.draws + 1 };
      return;
    }
    const wins = { ...this.score.wins };
    for (const w of result.winners) wins[w] = (wins[w] ?? 0) + 1;
    this.score = { ...this.score, wins };
  }

  // ---------- envio ----------

  private audience(): PlayerId[] {
    return [HOST_CAM_ID, ...this.transport.connected()];
  }

  /** O estado que `to` pode ver (jogos com informação escondida). */
  private viewOf(to: PlayerId): unknown {
    const rules = this.rules!;
    return rules.publicState ? rules.publicState(this.state, this.players.includes(to) ? to : null) : this.state;
  }

  private startMessage(to: PlayerId): Message {
    return {
      type: 'game_start',
      sessionId: this.sessionId,
      gameId: this.rules!.id,
      players: this.players.map((id) => ({ id, name: this.transport.nameOf(id) })),
      round: this.round,
      score: this.score,
      state: this.viewOf(to),
      seq: this.seq,
    };
  }

  private stateMessage(to: PlayerId): Message {
    return {
      type: 'game_state',
      sessionId: this.sessionId,
      seq: this.seq,
      state: this.viewOf(to),
      lastMove: this.lastMove,
      paused: this.away.size > 0,
      score: this.score,
      away: [...this.away],
      rematch: [...this.rematch],
    };
  }

  private sendStart(to: PlayerId): void {
    this.transport.send(to, this.startMessage(to));
  }

  private sendState(to: PlayerId): void {
    this.transport.send(to, this.stateMessage(to));
  }

  private broadcastStart(): void {
    for (const id of this.audience()) this.sendStart(id);
  }

  private broadcastState(): void {
    for (const id of this.audience()) this.sendState(id);
  }

  // ---------- pedidos / eventos / timers ----------

  private declineAllRequests(reason: string, except?: PlayerId): void {
    for (const id of [...this.requests.keys()]) {
      if (id === except) continue;
      this.requests.delete(id);
      this.transport.send(id, { type: 'game_end', sessionId: this.newId(), reason });
    }
    this.emitRequests();
  }

  private requestList(): GameRequest[] {
    return [...this.requests].map(([from, gameId]) => ({ from, name: this.transport.nameOf(from), gameId }));
  }

  private emitRequests(): void {
    this.events.onRequests?.(this.requestList());
  }

  private emitPhase(): void {
    this.events.onPhase?.(this.snapshot());
  }

  private clearRejoinTimer(): void {
    if (this.rejoinTimer) clearTimeout(this.rejoinTimer);
    this.rejoinTimer = null;
  }

  private clearTimers(): void {
    if (this.inviteTimer) clearTimeout(this.inviteTimer);
    this.inviteTimer = null;
    this.clearRejoinTimer();
  }

  private reset(): void {
    this.clearTimers();
    this.phase = 'idle';
    this.sessionId = '';
    this.rules = null;
    this.players = [];
    this.state = null;
    this.seq = 0;
    this.round = 0;
    this.score = { wins: {}, draws: 0 };
    this.lastMove = null;
    this.pending.clear();
    this.away.clear();
    this.rematch.clear();
  }
}

function playersRange(rules: GameRules<any, any>): string {
  return rules.minPlayers === rules.maxPlayers
    ? `${rules.minPlayers} jogadores`
    : `de ${rules.minPlayers} a ${rules.maxPlayers} jogadores`;
}
