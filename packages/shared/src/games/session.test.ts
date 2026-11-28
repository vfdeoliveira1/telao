import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HOST_CAM_ID } from '../config';
import { parseMessage, type Message } from '../protocol';
import { GameClient, type ClientGame } from './client';
import { GameSession, INVITE_TIMEOUT_MS, REJOIN_TIMEOUT_MS, type GameRequest } from './session';
import type { GameRules } from './types';

const HOST = HOST_CAM_ID;

/** Passa pela rede de mentira: JSON + parseMessage. Se o código mandar lixo, o teste quebra. */
function wire(msg: Message): Message {
  const parsed = parseMessage(JSON.parse(JSON.stringify(msg)));
  if (!parsed) throw new Error(`mensagem inválida na rede: ${JSON.stringify(msg).slice(0, 200)}`);
  return parsed;
}

interface Peer {
  id: string;
  name: string;
  client: GameClient;
  received: Message[];
  notices: string[];
  games: (ClientGame | null)[];
  invites: (unknown | null)[];
}

/** Uma sala em memória: host (sessão + cliente do host) e espectadores. */
class Room {
  readonly session: GameSession;
  readonly peers = new Map<string, Peer>();
  readonly online = new Set<string>();
  requests: GameRequest[] = [];
  sessionNotices: string[] = [];
  nextId = 0;

  constructor(private readonly lookup?: (id: string) => GameRules<any, any> | null) {
    this.session = new GameSession(
      {
        send: (to, msg) => {
          const peer = this.peers.get(to);
          if (!peer) return;
          const m = wire(msg);
          peer.received.push(m);
          // espectador offline não recebe nada
          if (to === HOST || this.online.has(to)) peer.client.handle(m);
        },
        connected: () => [...this.online],
        nameOf: (id) => this.peers.get(id)?.name ?? id,
      },
      {
        lookup,
        newSessionId: () => `sess${(this.nextId++).toString(32).padStart(6, 'a').replace(/[^a-z2-7]/g, 'b')}`,
        events: { onRequests: (r) => (this.requests = r), onNotice: (n) => this.sessionNotices.push(n) },
      },
    );
    this.addPeer(HOST, 'Vini', lookup);
    this.online.delete(HOST);
  }

  private addPeer(id: string, name: string, lookup?: (id: string) => GameRules<any, any> | null): Peer {
    const peer: Peer = { id, name, received: [], notices: [], games: [], invites: [], client: null as never };
    peer.client = new GameClient({
      me: id,
      lookup,
      send: (msg) => {
        if (id !== HOST && !this.online.has(id)) return; // offline não manda
        this.session.handle(id, wire(msg));
      },
      events: {
        onGame: (g) => peer.games.push(g),
        onInvite: (i) => peer.invites.push(i),
        onNotice: (t) => peer.notices.push(t),
      },
    });
    this.peers.set(id, peer);
    return peer;
  }

  join(id: string, name: string): Peer {
    const peer = this.peers.get(id) ?? this.addPeer(id, name, this.lookup);
    this.online.add(id);
    this.session.playerJoined(id);
    return peer;
  }

  drop(id: string, permanent = false): void {
    this.online.delete(id);
    this.session.playerLeft(id, permanent);
  }

  p(id: string): Peer {
    return this.peers.get(id)!;
  }

  get host(): Peer {
    return this.p(HOST);
  }
}

/** Joga o Jogo da Velha até alguém ganhar: X (quem começa) faz 0,1,2 e O faz 3,4. */
function playUntilWin(room: Room, first: string, second: string): void {
  const moves: [string, number][] = [
    [first, 0],
    [second, 3],
    [first, 1],
    [second, 4],
    [first, 2],
  ];
  for (const [who, cell] of moves) expect(room.p(who).client.move({ cell })).toBe(true);
}

describe('convite do host', () => {
  it('convidado aceita → começa; host e convidado são jogadores, terceiro assiste', () => {
    const room = new Room();
    room.join('ana', 'Ana');
    room.join('beto', 'Beto');

    const r = room.session.openInvite('tictactoe', ['ana']);
    expect(r).toMatchObject({ ok: true });
    expect(room.p('ana').invites.at(-1)).toMatchObject({ gameId: 'tictactoe', from: 'Vini' });
    expect(room.p('beto').invites).toHaveLength(0);
    expect(room.session.snapshot().phase).toBe('inviting');

    room.p('ana').client.answer(true);
    expect(room.session.snapshot().phase).toBe('playing');

    const ana = room.p('ana').client.game!;
    expect(ana.isPlayer).toBe(true);
    expect(ana.players.map((p) => p.id)).toEqual(['ana', HOST]);
    expect(ana.score).toEqual({ wins: { ana: 0, [HOST]: 0 }, draws: 0 });
    expect(room.host.client.game?.isPlayer).toBe(true);
    // Beto não foi convidado, mas recebe a partida e assiste
    expect(room.p('beto').client.game?.isPlayer).toBe(false);
    // quem aceitou não fica mais com o convite na tela
    expect(room.p('ana').client.pendingInvite).toBeNull();
  });

  it('recusa encerra para todos e avisa', () => {
    const room = new Room();
    room.join('ana', 'Ana');
    room.session.openInvite('tictactoe', ['ana']);
    room.p('ana').client.answer(false);
    expect(room.session.snapshot().phase).toBe('idle');
    expect(room.sessionNotices.at(-1)).toContain('Ana recusou');
    expect(room.p('ana').client.pendingInvite).toBeNull();
  });

  it('convite sem resposta expira', () => {
    vi.useFakeTimers();
    try {
      const room = new Room();
      room.join('ana', 'Ana');
      room.session.openInvite('tictactoe', ['ana']);
      vi.advanceTimersByTime(INVITE_TIMEOUT_MS + 10);
      expect(room.session.snapshot().phase).toBe('idle');
      expect(room.p('ana').client.pendingInvite).toBeNull();
      expect(room.sessionNotices.at(-1)).toContain('não foi respondido');
    } finally {
      vi.useRealTimers();
    }
  });

  it('erros: jogo desconhecido, convidado offline, número de jogadores, já em andamento', () => {
    const room = new Room();
    room.join('ana', 'Ana');
    room.join('beto', 'Beto');
    expect(room.session.openInvite('xadrez', ['ana'])).toEqual({ error: 'Jogo desconhecido.' });
    expect(room.session.openInvite('tictactoe', ['fantasma'])).toHaveProperty('error');
    expect(room.session.openInvite('tictactoe', ['ana', 'beto'])).toMatchObject({
      error: 'Jogo da Velha precisa de 2 jogadores.',
    });
    expect(room.session.openInvite('tictactoe', [])).toHaveProperty('error');
    room.session.openInvite('tictactoe', ['ana']);
    expect(room.session.openInvite('tictactoe', ['beto'])).toEqual({ error: 'Já tem uma partida em andamento.' });
  });

  it('convidado que reconecta recebe o convite de novo', () => {
    const room = new Room();
    room.join('ana', 'Ana');
    room.session.openInvite('tictactoe', ['ana']);
    room.p('ana').invites.length = 0;
    room.session.playerJoined('ana');
    expect(room.p('ana').invites.at(-1)).toMatchObject({ gameId: 'tictactoe' });
  });
});

describe('pedido do espectador', () => {
  it('host aceita → começa com quem pediu como primeiro jogador (X)', () => {
    const room = new Room();
    room.join('ana', 'Ana');
    room.p('ana').client.request('tictactoe');
    expect(room.p('ana').client.requesting).toBe('tictactoe');
    expect(room.requests).toEqual([{ from: 'ana', name: 'Ana', gameId: 'tictactoe' }]);

    expect(room.session.acceptRequest('ana')).toEqual({ ok: true });
    const g = room.p('ana').client.game!;
    expect(g.players[0]!.id).toBe('ana');
    expect(g.state.marks).toEqual({ ana: 'X', [HOST]: 'O' });
    expect(room.p('ana').client.requesting).toBeNull();
    expect(room.requests).toEqual([]);
  });

  it('host recusa → quem pediu recebe o motivo', () => {
    const room = new Room();
    room.join('ana', 'Ana');
    room.p('ana').client.request('tictactoe');
    room.session.declineRequest('ana', 'Agora não.');
    expect(room.p('ana').notices.at(-1)).toBe('Agora não.');
    expect(room.p('ana').client.requesting).toBeNull();
    expect(room.requests).toEqual([]);
    // e pode pedir de novo
    room.p('ana').client.request('tictactoe');
    expect(room.requests).toHaveLength(1);
  });

  it('pedido com partida em andamento é recusado na hora', () => {
    const room = new Room();
    room.join('ana', 'Ana');
    room.join('beto', 'Beto');
    room.session.openInvite('tictactoe', ['ana']);
    room.p('ana').client.answer(true);
    // o cliente de quem já está assistindo nem manda o pedido
    room.p('beto').client.request('tictactoe');
    expect(room.p('beto').client.requesting).toBeNull();
    // mas se um pedido chegar (cliente de outra versão), o host recusa na hora
    room.session.handle('beto', { type: 'game_request', gameId: 'tictactoe' });
    expect(room.p('beto').received.at(-1)).toMatchObject({ type: 'game_end', reason: 'Já tem uma partida em andamento.' });
    expect(room.requests).toEqual([]);
  });

  it('outros pedidos pendentes são recusados quando uma partida começa', () => {
    const room = new Room();
    room.join('ana', 'Ana');
    room.join('beto', 'Beto');
    room.p('ana').client.request('tictactoe');
    room.p('beto').client.request('tictactoe');
    room.session.acceptRequest('ana');
    expect(room.p('beto').notices.at(-1)).toBe('Já tem uma partida em andamento.');
    expect(room.p('beto').client.requesting).toBeNull();
  });

  it('pedido de jogo desconhecido (versão diferente) é recusado', () => {
    const room = new Room();
    room.join('ana', 'Ana');
    room.session.handle('ana', { type: 'game_request', gameId: 'xadrez' });
    expect(room.p('ana').received.at(-1)).toMatchObject({ type: 'game_end' });
  });

  it('quem pediu e saiu da sala não inicia partida', () => {
    const room = new Room();
    room.join('ana', 'Ana');
    room.p('ana').client.request('tictactoe');
    room.drop('ana');
    expect(room.requests).toEqual([]);
    expect(room.session.acceptRequest('ana')).toHaveProperty('error');
  });
});

describe('partida', () => {
  function started(): Room {
    const room = new Room();
    room.join('ana', 'Ana');
    room.join('beto', 'Beto');
    room.session.openInvite('tictactoe', ['ana']);
    room.p('ana').client.answer(true);
    return room;
  }

  it('jogada válida chega para todos, inclusive quem só assiste', () => {
    const room = started();
    expect(room.p('ana').client.move({ cell: 4 })).toBe(true);
    for (const id of ['ana', 'beto', HOST]) {
      const g = room.p(id).client.game!;
      expect(g.state.board[4]).toBe('X');
      expect(g.seq).toBe(1);
      expect(g.lastMove).toEqual({ by: 'ana', move: { cell: 4 } });
    }
  });

  it('jogadas inválidas só geram erro para quem mandou e não mudam o estado', () => {
    const room = started();
    const before = JSON.stringify(room.host.client.game!.state);
    const notices = (id: string) => room.p(id).notices.length;
    const hostNotices = notices(HOST);
    const betoNotices = notices('beto');

    // fora da vez (o host é o O e o X começa)
    expect(room.host.client.move({ cell: 0 })).toBe(true); // o cliente deixa mandar; quem decide é o host
    expect(room.host.notices.at(-1)).toBe('Não é a sua vez.');
    // lixo
    room.session.handle('ana', wire({ type: 'game_move', sessionId: room.host.client.game!.sessionId, seq: 0, move: { cell: -1 } }));
    expect(room.p('ana').notices.at(-1)).toBe('Jogada inválida.');
    // espectador
    room.session.handle('beto', wire({ type: 'game_move', sessionId: room.host.client.game!.sessionId, seq: 0, move: { cell: 0 } }));
    expect(room.p('beto').notices.at(-1)).toBe('Você está só assistindo.');

    expect(JSON.stringify(room.host.client.game!.state)).toBe(before);
    expect(room.host.client.game!.seq).toBe(0);
    expect(notices(HOST)).toBe(hostNotices + 1);
    expect(notices('beto')).toBe(betoNotices + 1); // só o dele, não dos outros
  });

  it('versão (seq) velha é recusada: jogada repetida não vale duas vezes', () => {
    const room = started();
    const sessionId = room.host.client.game!.sessionId;
    room.p('ana').client.move({ cell: 0 });
    // a mesma jogada de novo, ainda com seq 0
    room.session.handle('ana', wire({ type: 'game_move', sessionId, seq: 0, move: { cell: 1 } }));
    expect(room.p('ana').notices.at(-1)).toContain('desatualizada');
    expect(room.host.client.game!.state.board[1]).toBeNull();
  });

  it('sessionId de outra sessão é ignorado, sem resposta', () => {
    const room = started();
    const n = room.p('ana').received.length;
    room.session.handle('ana', wire({ type: 'game_move', sessionId: 'zzzzzzzz', seq: 0, move: { cell: 0 } }));
    room.session.handle('ana', wire({ type: 'game_end', sessionId: 'zzzzzzzz', reason: 'x' }));
    expect(room.p('ana').received.length).toBe(n);
    expect(room.session.snapshot().phase).toBe('playing');
  });

  it('mensagens que só o host manda são ignoradas se vierem do espectador', () => {
    const room = started();
    const g = room.host.client.game!;
    room.session.handle('ana', wire({ type: 'game_state', sessionId: g.sessionId, seq: 99, state: {}, lastMove: null, paused: false, score: g.score }));
    room.session.handle('ana', wire({ type: 'game_start', sessionId: g.sessionId, gameId: 'tictactoe', players: g.players, round: 5, score: g.score, state: {}, seq: 0 }));
    expect(room.host.client.game!.seq).toBe(0);
    expect(room.host.client.game!.round).toBe(0);
  });

  it('vitória atualiza o placar e trava novas jogadas', () => {
    const room = started();
    playUntilWin(room, 'ana', HOST);
    const g = room.p('beto').client.game!;
    expect(g.result).toEqual({ kind: 'win', winners: ['ana'] });
    expect(g.score).toEqual({ wins: { ana: 1, [HOST]: 0 }, draws: 0 });
    // depois do fim
    room.session.handle(HOST, wire({ type: 'game_move', sessionId: g.sessionId, seq: g.seq, move: { cell: 8 } }));
    expect(room.host.notices.at(-1)).toBe('A partida já acabou.');
    expect(room.p('ana').client.move({ cell: 8 })).toBe(false); // o cliente nem manda
  });

  it('quem só assiste não consegue encerrar a partida dos outros', () => {
    const room = started();
    const g = room.host.client.game!;
    room.session.handle('beto', wire({ type: 'game_end', sessionId: g.sessionId, reason: 'x' }));
    expect(room.session.snapshot().phase).toBe('playing');
  });

  it('jogador sair encerra para todos', () => {
    const room = started();
    room.p('ana').client.leave();
    expect(room.session.snapshot().phase).toBe('idle');
    for (const id of ['ana', 'beto', HOST]) {
      expect(room.p(id).client.game).toBeNull();
      expect(room.p(id).notices.at(-1)).toBe('Ana saiu da partida.');
    }
  });

  it('o host também pode sair', () => {
    const room = started();
    room.host.client.leave();
    expect(room.p('ana').client.game).toBeNull();
    expect(room.p('ana').notices.at(-1)).toBe('Vini saiu da partida.');
  });
});

describe('revanche', () => {
  function finished(): Room {
    const room = new Room();
    room.join('ana', 'Ana');
    room.session.openInvite('tictactoe', ['ana']);
    room.p('ana').client.answer(true);
    playUntilWin(room, 'ana', HOST);
    return room;
  }

  it('só começa quando todos pedem; mantém sessionId e placar; inverte quem começa', () => {
    const room = finished();
    const sessionId = room.host.client.game!.sessionId;

    room.p('ana').client.rematch();
    expect(room.host.client.game!.rematch).toEqual(['ana']);
    expect(room.host.client.game!.result).not.toBeNull(); // ainda no fim
    expect(room.p('ana').client.game!.round).toBe(0);

    room.host.client.rematch();
    const g = room.p('ana').client.game!;
    expect(g.sessionId).toBe(sessionId);
    expect(g.round).toBe(1);
    expect(g.result).toBeNull();
    expect(g.rematch).toEqual([]);
    expect(g.score).toEqual({ wins: { ana: 1, [HOST]: 0 }, draws: 0 });
    // na rodada 1 o host é o X e começa
    expect(g.state.marks).toEqual({ ana: 'O', [HOST]: 'X' });
    expect(g.state.turn).toBe(HOST);
    expect(g.seq).toBeGreaterThan(0);
  });

  it('segunda vitória soma no placar da série', () => {
    const room = finished();
    room.p('ana').client.rematch();
    room.host.client.rematch();
    playUntilWin(room, HOST, 'ana');
    expect(room.host.client.game!.score).toEqual({ wins: { ana: 1, [HOST]: 1 }, draws: 0 });
  });

  it('pedir revanche no meio da partida não faz nada', () => {
    const room = new Room();
    room.join('ana', 'Ana');
    room.session.openInvite('tictactoe', ['ana']);
    room.p('ana').client.answer(true);
    const n = room.host.received.length;
    room.session.handle('ana', wire({ type: 'game_rematch', sessionId: room.host.client.game!.sessionId }));
    expect(room.host.received.length).toBe(n);
  });
});

describe('desconexão', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function started(): Room {
    const room = new Room();
    room.join('ana', 'Ana');
    room.join('beto', 'Beto');
    room.session.openInvite('tictactoe', ['ana']);
    room.p('ana').client.answer(true);
    return room;
  }

  it('jogador cai → partida pausa para todos; ninguém joga', () => {
    const room = started();
    room.drop('ana');
    for (const id of [HOST, 'beto']) {
      const g = room.p(id).client.game!;
      expect(g.paused).toBe(true);
      expect(g.away).toEqual(['ana']);
    }
    expect(room.host.client.move({ cell: 0 })).toBe(false); // o cliente nem manda
    room.session.handle(HOST, wire({ type: 'game_move', sessionId: room.host.client.game!.sessionId, seq: room.host.client.game!.seq, move: { cell: 0 } }));
    expect(room.host.notices.at(-1)).toContain('pausada');
  });

  it('volta com a ficha em até 60 s → a partida continua do ponto em que parou', () => {
    const room = started();
    room.p('ana').client.move({ cell: 4 });
    room.drop('ana');
    vi.advanceTimersByTime(REJOIN_TIMEOUT_MS - 1000);
    room.p('ana').games.length = 0;
    room.join('ana', 'Ana');

    const g = room.p('ana').client.game!;
    expect(g.paused).toBe(false);
    expect(g.away).toEqual([]);
    expect(g.state.board[4]).toBe('X');
    expect(g.isPlayer).toBe(true);
    expect(room.host.client.game!.paused).toBe(false);
    // o relógio de 60 s não encerra mais nada
    vi.advanceTimersByTime(REJOIN_TIMEOUT_MS * 2);
    expect(room.session.snapshot().phase).toBe('playing');
    // e dá para jogar
    expect(room.host.client.move({ cell: 0 })).toBe(true);
    expect(room.host.client.game!.state.board[0]).toBe('O');
  });

  it('passou de 60 s → encerra para todos', () => {
    const room = started();
    room.drop('ana');
    vi.advanceTimersByTime(REJOIN_TIMEOUT_MS + 10);
    expect(room.session.snapshot().phase).toBe('idle');
    expect(room.host.client.game).toBeNull();
    expect(room.host.notices.at(-1)).toContain('Ana não voltou');
  });

  it('kick / sala parada (permanente) encerra na hora', () => {
    const room = started();
    room.drop('ana', true);
    expect(room.session.snapshot().phase).toBe('idle');
    expect(room.host.notices.at(-1)).toBe('Ana saiu da sala.');
  });

  it('quem só assistia sair não afeta a partida', () => {
    const room = started();
    room.drop('beto');
    expect(room.session.snapshot().phase).toBe('playing');
    expect(room.host.client.game!.paused).toBe(false);
  });

  it('espectador que entra no meio recebe a partida atual e assiste', () => {
    const room = started();
    room.p('ana').client.move({ cell: 4 });
    const caio = room.join('caio', 'Caio');
    const g = caio.client.game!;
    expect(g.isPlayer).toBe(false);
    expect(g.state.board[4]).toBe('X');
    expect(g.seq).toBe(1);
    expect(caio.client.move({ cell: 0 })).toBe(false);
    // continua recebendo as jogadas seguintes
    room.host.client.move({ cell: 0 });
    expect(caio.client.game!.state.board[0]).toBe('O');
  });
});

describe('parar a sala', () => {
  it('destroy avisa todo mundo, inclusive pedidos pendentes', () => {
    const room = new Room();
    room.join('ana', 'Ana');
    room.join('beto', 'Beto');
    room.p('beto').client.request('tictactoe');
    room.session.openInvite('tictactoe', ['ana']);
    room.p('ana').client.answer(true);
    room.session.destroy();
    expect(room.p('ana').client.game).toBeNull();
    expect(room.session.snapshot().phase).toBe('idle');
  });
});

describe('informação escondida (publicState)', () => {
  // jogo de teste: cada jogador tem uma carta secreta que só ele vê
  interface Secret {
    cards: Record<string, number>;
    turn: string;
  }
  const secretGame: GameRules<Secret, { pass: true }> = {
    id: 'secreto',
    name: 'Secreto',
    icon: '🃏',
    minPlayers: 2,
    maxPlayers: 2,
    init: (players) => ({ cards: { [players[0]!]: 7, [players[1]!]: 9 }, turn: players[0]! }),
    parseMove: (raw) => (raw && typeof raw === 'object' && (raw as { pass?: unknown }).pass === true ? { pass: true } : null),
    applyMove: (s, by) => (s.turn === by ? { ...s, turn: Object.keys(s.cards).find((p) => p !== by)! } : { error: 'Não é a sua vez.' }),
    result: () => null,
    publicState: (s, viewer) => ({
      turn: s.turn,
      cards: Object.fromEntries(Object.entries(s.cards).map(([p, c]) => [p, p === viewer ? c : null])),
    }),
  };
  const lookup = (id: string) => (id === 'secreto' ? secretGame : null);

  it('cada um vê só a própria carta; quem assiste não vê nenhuma', () => {
    const room = new Room(lookup);
    room.join('ana', 'Ana');
    room.join('beto', 'Beto');
    room.session.openInvite('secreto', ['ana']);
    room.p('ana').client.answer(true);
    expect(room.p('ana').client.game!.state.cards).toEqual({ ana: 7, [HOST]: null });
    expect(room.host.client.game!.state.cards).toEqual({ ana: null, [HOST]: 9 });
    expect(room.p('beto').client.game!.state.cards).toEqual({ ana: null, [HOST]: null });
    // e continua assim nas atualizações
    room.p('ana').client.move({ pass: true });
    expect(room.p('beto').client.game!.state.cards).toEqual({ ana: null, [HOST]: null });
    expect(room.p('ana').client.game!.state.cards).toEqual({ ana: 7, [HOST]: null });
  });
});

describe('versões diferentes do app e do site', () => {
  it('cliente ignora jogo que não conhece', () => {
    const client = new GameClient({ me: 'ana', send: () => undefined, lookup: () => null });
    client.handle(wire({ type: 'game_invite', sessionId: 'abcdefgh', gameId: 'xadrez', from: 'Vini' }));
    expect(client.pendingInvite).toBeNull();
    client.handle(
      wire({
        type: 'game_start',
        sessionId: 'abcdefgh',
        gameId: 'xadrez',
        players: [{ id: 'ana', name: 'Ana' }],
        round: 0,
        score: { wins: {}, draws: 0 },
        state: {},
        seq: 0,
      }),
    );
    expect(client.game).toBeNull();
  });

  it('cliente ignora estado repetido, antigo ou de outra sessão', () => {
    const room = new Room();
    room.join('ana', 'Ana');
    room.session.openInvite('tictactoe', ['ana']);
    room.p('ana').client.answer(true);
    const ana = room.p('ana');
    ana.client.move({ cell: 4 });
    const g = ana.client.game!;
    const stale = wire({ type: 'game_state', sessionId: g.sessionId, seq: g.seq, state: { ...g.state, board: Array(9).fill('O') }, lastMove: null, paused: false, score: g.score });
    ana.client.handle(stale);
    expect(ana.client.game!.state.board[4]).toBe('X');
    ana.client.handle(wire({ type: 'game_state', sessionId: 'outrasessao', seq: 99, state: {}, lastMove: null, paused: false, score: g.score }));
    expect(ana.client.game!.seq).toBe(g.seq);
  });

  it('reset (conexão caiu) limpa partida e convite', () => {
    const room = new Room();
    room.join('ana', 'Ana');
    room.session.openInvite('tictactoe', ['ana']);
    expect(room.p('ana').client.pendingInvite).not.toBeNull();
    room.p('ana').client.reset();
    expect(room.p('ana').client.pendingInvite).toBeNull();
  });
});
