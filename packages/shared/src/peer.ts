// Sinalização + conexões P2P.
//
// O resto do app só conhece as interfaces `HostSignaling`, `ViewerLink` e
// `ViewerSignaling` e as fábricas `createHost` / `createViewer`. A implementação
// atual usa o PeerJS (servidor público 0.peerjs.com); para trocar por
// Firebase/Supabase basta reimplementar essas fábricas.

import { Peer } from 'peerjs';
import type { DataConnection, MediaConnection, PeerOptions } from 'peerjs';
import { ICE_SERVERS, MAX_VIEWERS, PEER_ID_PREFIX, type VideoCodec } from './config';
import { parseMessage, type Message } from './protocol';
import { tuneAnswerSdp, tuneOfferSdp } from './sdp';

const LOG = '[peer]';
const HELLO_TIMEOUT_MS = 20_000;
const SERVER_TIMEOUT_MS = 15_000;
const P2P_TIMEOUT_MS = 20_000;
const MAX_RETRY_DELAY_MS = 15_000;
/** Tempo para a última mensagem (bye/reject) sair antes de fechar o canal. */
const FLUSH_MS = 400;

// ---------- Interfaces públicas ----------

export type SignalingState = 'connecting' | 'online' | 'reconnecting' | 'error' | 'closed';

export interface ViewerLinkHandlers {
  onMessage?(msg: Message): void;
  /** Mídia conectada (ICE ok). Recebe o RTCPeerConnection para ajustar bitrate etc. */
  onConnected?(pc: RTCPeerConnection): void;
  onClose?(): void;
}

export interface AcceptOptions {
  codec: VideoCodec;
}

/** Um espectador do ponto de vista do host. */
export interface ViewerLink {
  readonly id: string;
  readonly name: string;
  /** Ficha que o espectador mandou no hello (reconexão), ou null. */
  readonly token: string | null;
  setHandlers(handlers: ViewerLinkHandlers): void;
  accept(stream: MediaStream, options: AcceptOptions): void;
  reject(reason: string): void;
  send(msg: Message): void;
  /** Fecha. Com `byeReason`, avisa o espectador para não tentar reconectar. */
  close(byeReason?: string): void;
}

export interface HostHandlers {
  onState(state: SignalingState, detail?: string): void;
  /** Um espectador se apresentou e quer assistir. */
  onRequest(link: ViewerLink): void;
  /** Alguém começou a conectar (antes do hello). Útil para diagnosticar conexões que não completam. */
  onIncoming?(peerId: string): void;
  /** Uma conexão começou mas não completou a tempo (rede/firewall). */
  onIncomingFailed?(peerId: string): void;
}

export interface HostSignaling {
  readonly code: string;
  /** Encerra tudo. Com `byeReason`, avisa os espectadores (eles não tentam reconectar). */
  destroy(byeReason?: string): void;
}

/**
 * - `lost`: a conexão caiu sem aviso (dá para tentar reconectar)
 * - `ended`: o host encerrou de propósito (`bye`)
 */
export type ViewerState = 'connecting' | 'waiting' | 'watching' | 'rejected' | 'lost' | 'ended' | 'error';

export interface ViewerHandlers {
  onState(state: ViewerState, detail?: string): void;
  onStream(stream: MediaStream, pc: RTCPeerConnection): void;
  onMessage(msg: Message): void;
}

export interface ViewerOptions {
  /** Ficha de um `welcome` anterior, para reconectar sem nova aprovação. */
  token?: string | null;
}

export interface ViewerSignaling {
  send(msg: Message): void;
  close(): void;
}

export function createHost(code: string, handlers: HostHandlers): HostSignaling {
  return new PeerJsHost(code, handlers);
}

export function createViewer(
  code: string,
  name: string,
  handlers: ViewerHandlers,
  options: ViewerOptions = {},
): ViewerSignaling {
  return new PeerJsViewer(code, name, handlers, options);
}

// ---------- Implementação PeerJS ----------

function peerOptions(): PeerOptions {
  return { config: { iceServers: ICE_SERVERS }, debug: 1 };
}

function errorType(err: unknown): string {
  if (err && typeof err === 'object' && 'type' in err) return String((err as { type: unknown }).type);
  return 'unknown';
}

const FATAL_ERRORS = new Set(['browser-incompatible', 'invalid-id', 'invalid-key', 'ssl-unavailable']);

class PeerJsViewerLink implements ViewerLink {
  private handlers: ViewerLinkHandlers = {};
  private call: MediaConnection | null = null;
  private closed = false;

  constructor(
    private readonly peer: Peer,
    private readonly conn: DataConnection,
    readonly name: string,
    readonly token: string | null,
    private readonly onClosed: (link: PeerJsViewerLink) => void,
  ) {
    conn.on('data', (data) => {
      const msg = parseMessage(data);
      if (msg) this.handlers.onMessage?.(msg);
    });
    conn.on('close', () => this.close());
    conn.on('error', (err) => {
      console.warn(LOG, 'erro no DataChannel', this.id, err);
      this.close();
    });
  }

  get id(): string {
    return this.conn.peer;
  }

  setHandlers(handlers: ViewerLinkHandlers): void {
    this.handlers = handlers;
  }

  accept(stream: MediaStream, options: AcceptOptions): void {
    if (this.closed || this.call) return;
    console.info(LOG, 'chamando espectador', this.id, 'codec', options.codec);
    const call = this.peer.call(this.conn.peer, stream, {
      sdpTransform: (sdp: string) => tuneOfferSdp(sdp, options.codec),
    });
    this.call = call;
    let connected = false;
    call.on('iceStateChanged', (state) => {
      console.info(LOG, 'ICE', this.id, state);
      if (!connected && (state === 'connected' || state === 'completed')) {
        connected = true;
        this.handlers.onConnected?.(call.peerConnection);
      }
    });
    call.on('close', () => this.close());
    call.on('error', (err) => {
      console.warn(LOG, 'erro na chamada', this.id, err);
      this.close();
    });
  }

  reject(reason: string): void {
    this.send({ type: 'reject', reason });
    setTimeout(() => this.close(), FLUSH_MS);
  }

  send(msg: Message): void {
    if (!this.closed && this.conn.open) void this.conn.send(msg);
  }

  close(byeReason?: string): void {
    if (this.closed) return;
    if (byeReason !== undefined && this.conn.open) {
      this.send({ type: 'bye', reason: byeReason });
      this.closed = true;
      this.handlers.onClose?.();
      this.onClosed(this);
      setTimeout(() => this.teardown(), FLUSH_MS);
      return;
    }
    this.closed = true;
    this.teardown();
    this.handlers.onClose?.();
    this.onClosed(this);
  }

  private teardown(): void {
    this.call?.close();
    this.conn.close();
  }
}

class PeerJsHost implements HostSignaling {
  private peer!: Peer;
  private readonly links = new Set<PeerJsViewerLink>();
  private destroyed = false;
  private attempt = 0;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    readonly code: string,
    private readonly handlers: HostHandlers,
  ) {
    this.start();
  }

  private start(): void {
    if (this.destroyed) return;
    const peer = new Peer(PEER_ID_PREFIX + this.code, peerOptions());
    this.peer = peer;
    this.handlers.onState(this.attempt === 0 ? 'connecting' : 'reconnecting');

    peer.on('open', (id) => {
      console.info(LOG, 'online como', id);
      this.attempt = 0;
      this.handlers.onState('online');
    });
    peer.on('connection', (conn) => this.handleConnection(conn));
    // perdeu o servidor de sinalização: as conexões P2P continuam vivas
    peer.on('disconnected', () => {
      if (this.destroyed) return;
      console.warn(LOG, 'sinalização desconectada');
      this.handlers.onState('reconnecting');
      this.scheduleRetry(() => {
        if (!peer.destroyed && peer.disconnected) peer.reconnect();
      });
    });
    // peer destruído sem querer (ex: id em uso, ou falha antes do primeiro open)
    peer.on('close', () => {
      if (this.destroyed) return;
      this.handlers.onState('reconnecting');
      this.scheduleRetry(() => this.start());
    });
    peer.on('error', (err) => {
      const type = errorType(err);
      console.warn(LOG, 'erro', type, err);
      if (FATAL_ERRORS.has(type)) {
        this.destroyed = true;
        clearTimeout(this.retryTimer);
        this.handlers.onState('error', err.message);
      } else if (type === 'unavailable-id') {
        this.handlers.onState('reconnecting', 'Código ainda em uso no servidor, tentando de novo…');
      }
    });
  }

  private scheduleRetry(fn: () => void): void {
    clearTimeout(this.retryTimer);
    const delay = Math.min(1000 * 2 ** this.attempt, MAX_RETRY_DELAY_MS);
    this.attempt++;
    this.retryTimer = setTimeout(fn, delay);
  }

  private handleConnection(conn: DataConnection): void {
    console.info(LOG, 'nova conexão de', conn.peer);
    if (this.links.size >= MAX_VIEWERS) {
      conn.on('open', () => {
        void conn.send({ type: 'reject', reason: 'A sala está cheia.' } satisfies Message);
        setTimeout(() => conn.close(), FLUSH_MS);
      });
      return;
    }
    this.handlers.onIncoming?.(conn.peer);
    conn.on('iceStateChanged', (state) => console.info(LOG, 'ICE dados', conn.peer, state));
    const timer = setTimeout(() => {
      console.warn(LOG, 'sem hello, fechando', conn.peer, 'ICE:', conn.peerConnection?.iceConnectionState);
      this.handlers.onIncomingFailed?.(conn.peer);
      conn.close();
    }, HELLO_TIMEOUT_MS);
    conn.on('close', () => clearTimeout(timer));
    conn.once('data', (data) => {
      clearTimeout(timer);
      const msg = parseMessage(data);
      if (!msg || msg.type !== 'hello' || this.destroyed) {
        conn.close();
        return;
      }
      const link = new PeerJsViewerLink(this.peer, conn, msg.name, msg.token, (l) => this.links.delete(l));
      this.links.add(link);
      this.handlers.onRequest(link);
    });
  }

  destroy(byeReason?: string): void {
    if (this.destroyed) return;
    this.destroyed = true;
    clearTimeout(this.retryTimer);
    for (const link of [...this.links]) link.close(byeReason);
    const peer = this.peer;
    // dá tempo do bye sair antes de derrubar as conexões
    if (byeReason !== undefined) setTimeout(() => peer.destroy(), FLUSH_MS);
    else peer.destroy();
    this.handlers.onState('closed');
  }
}

class PeerJsViewer implements ViewerSignaling {
  private readonly peer: Peer;
  private readonly hostId: string;
  private conn: DataConnection | null = null;
  private call: MediaConnection | null = null;
  private finished = false;
  private timeout: ReturnType<typeof setTimeout> | undefined;

  constructor(
    code: string,
    private readonly name: string,
    private readonly handlers: ViewerHandlers,
    private readonly options: ViewerOptions,
  ) {
    this.hostId = PEER_ID_PREFIX + code;
    this.peer = new Peer(peerOptions());
    handlers.onState('connecting', 'Conectando ao servidor…');
    this.armTimeout(
      SERVER_TIMEOUT_MS,
      'Não foi possível falar com o servidor de conexão (0.peerjs.com). Verifique a internet, VPN ou bloqueador de anúncios e tente de novo.',
    );

    this.peer.on('open', (id) => {
      console.info(LOG, 'conectado ao servidor como', id);
      // 'open' dispara de novo depois de um reconnect(); só conecta no host uma vez
      if (!this.conn) this.connectToHost();
    });
    this.peer.on('call', (call) => this.handleCall(call));
    this.peer.on('disconnected', () => {
      if (this.finished || this.peer.destroyed) return;
      console.warn(LOG, 'sinalização desconectada, reconectando');
      setTimeout(() => {
        if (!this.finished && !this.peer.destroyed && this.peer.disconnected) this.peer.reconnect();
      }, 2000);
    });
    this.peer.on('error', (err) => {
      const type = errorType(err);
      console.warn(LOG, 'erro', type, err);
      if (type === 'peer-unavailable') {
        this.finish('error', 'Transmissão não encontrada. Confira o link ou peça um novo para quem está transmitindo.');
      } else if (!this.conn?.open) {
        this.finish('error', 'Não foi possível conectar. Verifique sua internet e tente de novo.');
      }
    });
  }

  private connectToHost(): void {
    if (this.finished) return;
    this.handlers.onState('connecting', 'Conectando a quem está transmitindo…');
    this.armTimeout(
      P2P_TIMEOUT_MS,
      'A transmissão foi encontrada, mas a conexão direta não abriu. Pode ser firewall, VPN, bloqueio de WebRTC no navegador ou rede da operadora (CGNAT).',
    );
    const conn = this.peer.connect(this.hostId, { serialization: 'json', reliable: true });
    this.conn = conn;
    conn.on('iceStateChanged', (state) => {
      console.info(LOG, 'ICE dados', state);
      if (state === 'failed') this.finish('lost', 'A conexão com quem está transmitindo caiu.');
    });
    conn.on('open', () => {
      clearTimeout(this.timeout);
      conn.send({ type: 'hello', name: this.name, token: this.options.token ?? null } satisfies Message);
      this.handlers.onState('waiting');
    });
    conn.on('data', (data) => {
      const msg = parseMessage(data);
      if (!msg) return;
      if (msg.type === 'reject') {
        this.finish('rejected', msg.reason || 'O host recusou o pedido.');
      } else if (msg.type === 'bye') {
        this.finish('ended', msg.reason || 'A transmissão terminou.');
      } else {
        this.handlers.onMessage(msg);
      }
    });
    conn.on('close', () => this.finish('lost', 'A conexão com quem está transmitindo caiu.'));
    conn.on('error', (err) => console.warn(LOG, 'erro no DataChannel', err));
  }

  private handleCall(call: MediaConnection): void {
    if (call.peer !== this.hostId || this.finished) {
      call.close();
      return;
    }
    this.call?.close();
    this.call = call;
    call.answer(undefined, { sdpTransform: tuneAnswerSdp });
    // o PeerJS emite 'stream' uma vez por track; o mesmo MediaStream
    call.on('stream', (stream) => {
      this.handlers.onStream(stream, call.peerConnection);
      this.handlers.onState('watching');
    });
    call.on('close', () => {
      if (this.call === call) this.finish('lost', 'A conexão com quem está transmitindo caiu.');
    });
    call.on('error', (err) => console.warn(LOG, 'erro na chamada', err));
  }

  private armTimeout(ms: number, message: string): void {
    clearTimeout(this.timeout);
    this.timeout = setTimeout(() => {
      console.warn(LOG, 'tempo esgotado:', message, 'ICE:', this.conn?.peerConnection?.iceConnectionState);
      this.finish('error', message);
    }, ms);
  }

  private finish(state: ViewerState, detail: string): void {
    if (this.finished) return;
    this.finished = true;
    clearTimeout(this.timeout);
    this.handlers.onState(state, detail);
    this.cleanup();
  }

  private cleanup(): void {
    this.call?.close();
    this.conn?.close();
    this.peer.destroy();
  }

  send(msg: Message): void {
    if (!this.finished && this.conn?.open) void this.conn.send(msg);
  }

  close(): void {
    if (this.finished) return;
    this.finished = true;
    clearTimeout(this.timeout);
    this.cleanup();
  }
}
