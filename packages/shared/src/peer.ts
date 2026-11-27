// Sinalização + conexões P2P.
//
// O resto do app só conhece as interfaces `HostSignaling`, `ViewerLink` e
// `ViewerSignaling` e as fábricas `createHost` / `createViewer`. A implementação
// atual usa o PeerJS (servidor público 0.peerjs.com); para trocar por
// Firebase/Supabase basta reimplementar essas fábricas.

import { Peer } from 'peerjs';
import type { DataConnection, MediaConnection, PeerOptions } from 'peerjs';
import { CAM_BITRATE, CAM_FRAME_RATE, ICE_SERVERS, MAX_VIEWERS, PEER_ID_PREFIX, type VideoCodec } from './config';
import { cleanText, MAX_NAME_LENGTH, parseMessage, type Message } from './protocol';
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
  /** Webcam do espectador ligou (stream) ou desligou (null). */
  onCam?(stream: MediaStream | null): void;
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
  /** Manda uma webcam (do host ou repassada de outro espectador) para este espectador. */
  sendCam(ownerId: string, name: string, stream: MediaStream): void;
  stopCam(ownerId: string): void;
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
  /** Webcam de alguém (host ou outro espectador) ligou (stream) ou desligou (null). */
  onCam?(ownerId: string, name: string, stream: MediaStream | null): void;
}

export interface ViewerOptions {
  /** Ficha de um `welcome` anterior, para reconectar sem nova aprovação. */
  token?: string | null;
}

export interface ViewerSignaling {
  /** Peer id deste espectador (null até conectar no servidor). */
  readonly selfId: string | null;
  send(msg: Message): void;
  /** Liga (stream) ou desliga (null) a webcam deste espectador. Só funciona depois de aceito. */
  setCam(stream: MediaStream | null): void;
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

// Cada webcam vai numa MediaConnection própria (o PeerJS não renegocia bem a chamada
// principal). O tipo vai nos metadados da chamada.
type CallMeta = { type: 'main' } | { type: 'cam'; owner: string | null; name: string };

const OWNER_RE = /^[\w-]{1,64}$/;

function parseCallMeta(meta: unknown): CallMeta {
  if (meta && typeof meta === 'object') {
    const m = meta as Record<string, unknown>;
    if (m.type === 'cam') {
      return {
        type: 'cam',
        owner: typeof m.owner === 'string' && OWNER_RE.test(m.owner) ? m.owner : null,
        name: cleanText(m.name, MAX_NAME_LENGTH) || 'Anônimo',
      };
    }
  }
  return { type: 'main' };
}

/** Limita o vídeo que este lado manda numa chamada de webcam. */
async function limitCamSender(pc: RTCPeerConnection): Promise<void> {
  for (const sender of pc.getSenders()) {
    if (sender.track?.kind !== 'video') continue;
    const params = sender.getParameters();
    if (!params.encodings?.length) params.encodings = [{}];
    params.encodings[0]!.maxBitrate = CAM_BITRATE;
    params.encodings[0]!.maxFramerate = CAM_FRAME_RATE;
    try {
      await sender.setParameters(params);
    } catch (err) {
      console.warn(LOG, 'setParameters da webcam falhou', err);
    }
  }
}

/** Abre uma chamada de webcam (só envia). */
function callCam(peer: Peer, to: string, stream: MediaStream, metadata: Record<string, string>): MediaConnection {
  const call = peer.call(to, stream, { metadata });
  let limited = false;
  call.on('iceStateChanged', (state) => {
    if (!limited && (state === 'connected' || state === 'completed')) {
      limited = true;
      void limitCamSender(call.peerConnection);
    }
  });
  call.on('error', (err) => console.warn(LOG, 'erro na chamada de webcam', to, err));
  return call;
}

class PeerJsViewerLink implements ViewerLink {
  private handlers: ViewerLinkHandlers = {};
  private call: MediaConnection | null = null;
  private closed = false;
  /** webcam que este espectador manda para o host */
  private incomingCam: MediaConnection | null = null;
  /** webcams que o host manda para este espectador, por dono */
  private readonly outgoingCams = new Map<string, MediaConnection>();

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
      metadata: { type: 'main' },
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

  /** Só depois de aceito (chamada principal criada). */
  get accepted(): boolean {
    return this.call !== null && !this.closed;
  }

  /** Chamada de webcam vinda deste espectador. */
  handleIncomingCam(call: MediaConnection): void {
    if (!this.accepted) {
      call.close();
      return;
    }
    this.incomingCam?.close();
    this.incomingCam = call;
    call.answer();
    call.on('stream', (stream) => {
      if (this.incomingCam === call) this.handlers.onCam?.(stream);
    });
    call.on('close', () => {
      if (this.incomingCam !== call) return;
      this.incomingCam = null;
      this.handlers.onCam?.(null);
    });
    call.on('error', (err) => console.warn(LOG, 'erro na webcam recebida', this.id, err));
  }

  sendCam(ownerId: string, name: string, stream: MediaStream): void {
    if (!this.accepted || ownerId === this.id) return;
    this.outgoingCams.get(ownerId)?.close();
    console.info(LOG, 'enviando webcam de', name, 'para', this.name);
    const call = callCam(this.peer, this.conn.peer, stream, { type: 'cam', owner: ownerId, name });
    this.outgoingCams.set(ownerId, call);
    call.on('close', () => {
      if (this.outgoingCams.get(ownerId) === call) this.outgoingCams.delete(ownerId);
    });
  }

  stopCam(ownerId: string): void {
    const call = this.outgoingCams.get(ownerId);
    this.outgoingCams.delete(ownerId);
    call?.close();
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
    for (const cam of this.outgoingCams.values()) cam.close();
    this.outgoingCams.clear();
    const incoming = this.incomingCam;
    this.incomingCam = null;
    incoming?.close();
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
    // espectadores só ligam para o host para mandar a webcam
    peer.on('call', (call) => {
      const meta = parseCallMeta(call.metadata);
      const link = [...this.links].find((l) => l.id === call.peer);
      if (meta.type !== 'cam' || !link) {
        console.warn(LOG, 'chamada inesperada de', call.peer);
        call.close();
        return;
      }
      link.handleIncomingCam(call);
    });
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
  /** webcams recebidas do host, por dono */
  private readonly camCalls = new Map<string, MediaConnection>();
  /** minha webcam indo para o host */
  private myCam: MediaConnection | null = null;
  private watching = false;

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
      // Já conectado: o PeerJS avisa 'peer-unavailable' para QUALQUER mensagem que não chegou
      // ao host (ex: a chamada da webcam durante uma oscilação da sinalização). A conexão
      // principal continua; se ela cair de verdade, o 'close' cuida disso.
      if (this.conn?.open) {
        if (type === 'peer-unavailable' && this.myCam && !this.myCam.open) {
          console.warn(LOG, 'webcam não chegou ao host; tente ligar de novo');
        }
        return;
      }
      if (type === 'peer-unavailable') {
        this.finish('error', 'Transmissão não encontrada. Confira o link ou peça um novo para quem está transmitindo.');
      } else {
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
    const meta = parseCallMeta(call.metadata);
    if (meta.type === 'cam') {
      this.handleCamCall(call, meta.owner, meta.name);
      return;
    }
    this.call?.close();
    this.call = call;
    call.answer(undefined, { sdpTransform: tuneAnswerSdp });
    // o PeerJS emite 'stream' uma vez por track; o mesmo MediaStream
    call.on('stream', (stream) => {
      this.watching = true;
      this.handlers.onStream(stream, call.peerConnection);
      this.handlers.onState('watching');
    });
    call.on('close', () => {
      if (this.call === call) this.finish('lost', 'A conexão com quem está transmitindo caiu.');
    });
    call.on('error', (err) => console.warn(LOG, 'erro na chamada', err));
  }

  private handleCamCall(call: MediaConnection, owner: string | null, name: string): void {
    if (!owner) {
      call.close();
      return;
    }
    this.camCalls.get(owner)?.close();
    this.camCalls.set(owner, call);
    call.answer();
    let announced = false;
    call.on('stream', (stream) => {
      if (this.camCalls.get(owner) !== call || announced) return;
      announced = true;
      this.handlers.onCam?.(owner, name, stream);
    });
    call.on('close', () => {
      if (this.camCalls.get(owner) !== call) return;
      this.camCalls.delete(owner);
      this.handlers.onCam?.(owner, name, null);
    });
    call.on('error', (err) => console.warn(LOG, 'erro na webcam recebida', owner, err));
  }

  get selfId(): string | null {
    return this.peer.id ?? null;
  }

  setCam(stream: MediaStream | null): void {
    const previous = this.myCam;
    this.myCam = null;
    previous?.close();
    if (!stream || this.finished || !this.watching) return;
    this.myCam = callCam(this.peer, this.hostId, stream, { type: 'cam' });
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
    this.myCam?.close();
    this.myCam = null;
    const cams = [...this.camCalls.entries()];
    this.camCalls.clear();
    for (const [owner, call] of cams) {
      call.close();
      this.handlers.onCam?.(owner, '', null);
    }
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
