// Sala em memória para testes: sessão (host) + clientes (host e espectadores).
// Toda mensagem passa por JSON + parseMessage, então quem usa isto também prova que o que o
// código manda é válido na rede.

import { HOST_CAM_ID } from '../config';
import { parseMessage, type Message } from '../protocol';
import { GameClient, type ClientGame } from './client';
import { GameSession, type GameRequest } from './session';
import type { GameRules } from './types';

export const HOST = HOST_CAM_ID;

/** Passa pela rede de mentira: JSON + parseMessage. Se o código mandar lixo, o teste quebra. */
export function wire(msg: Message): Message {
  const parsed = parseMessage(JSON.parse(JSON.stringify(msg)));
  if (!parsed) throw new Error(`mensagem inválida na rede: ${JSON.stringify(msg).slice(0, 200)}`);
  return parsed;
}

export interface Peer {
  id: string;
  name: string;
  client: GameClient;
  received: Message[];
  notices: string[];
  games: (ClientGame | null)[];
  invites: (unknown | null)[];
}

/** Uma sala em memória: host (sessão + cliente do host) e espectadores. */
export class Room {
  readonly session: GameSession;
  readonly peers = new Map<string, Peer>();
  readonly online = new Set<string>();
  requests: GameRequest[] = [];
  sessionNotices: string[] = [];
  /** ganchos extras por jogador (ex: ligar uma GameUI aos eventos do cliente) */
  readonly hooks = new Map<string, { onGame?(g: ClientGame | null): void; onInvite?(i: unknown): void; onNotice?(t: string): void }>();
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
        onGame: (g) => {
          peer.games.push(g);
          this.hooks.get(id)?.onGame?.(g);
        },
        onInvite: (i) => {
          peer.invites.push(i);
          this.hooks.get(id)?.onInvite?.(i);
        },
        onNotice: (t) => {
          peer.notices.push(t);
          this.hooks.get(id)?.onNotice?.(t);
        },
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

