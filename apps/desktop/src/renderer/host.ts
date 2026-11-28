// Aceita espectadores e adiciona as tracks no RTCPeerConnection de cada um.

import {
  AUDIO_BITRATE,
  createHost,
  GameClient,
  GameSession,
  generateRejoinToken,
  HOST_CAM_ID,
  videoBitrateFor,
  type ClientGame,
  type GameRequest,
  type HostSignaling,
  type Message,
  type SessionSnapshot,
  type QualityPreset,
  type SignalingState,
  type StatsMessage,
  type VideoCodec,
  type ViewerLink,
} from '@telao/shared';

const LOG = '[host]';
const STATS_INTERVAL_MS = 2000;

export type ViewerStatus = 'pending' | 'connecting' | 'connected';

/** O que o encoder do host está mandando para um espectador. */
export interface SendStats {
  width: number | null;
  height: number | null;
  fps: number | null;
  /** bps */
  bitrate: number | null;
  codec: string | null;
  /** ex: "ExternalEncoder", "OpenH264", "libvpx" */
  encoder: string | null;
  /** none | cpu | bandwidth | other */
  limitation: string | null;
}

export interface ViewerView {
  id: string;
  name: string;
  status: ViewerStatus;
  /** estatísticas que o espectador reporta */
  stats: StatsMessage | null;
  /** estatísticas do lado do host */
  send: SendStats | null;
}

export interface HostSettings {
  codec: VideoCodec;
  quality: QualityPreset;
}

export interface CamView {
  /** peer id do espectador */
  id: string;
  name: string;
  stream: MediaStream;
}

export interface HostEvents {
  onSignaling(state: SignalingState, detail?: string): void;
  onViewersChanged(viewers: ViewerView[]): void;
  /** Webcams dos espectadores (a do host o app já conhece). */
  onCamsChanged(cams: CamView[]): void;
  /** Mensagem de chat de um espectador (já repassada aos outros). */
  onChat(from: string, text: string): void;
  /** Alguém novo pediu para assistir. */
  onRequest(name: string): void;
  /** Alguém voltou com a ficha e foi aceito automaticamente. */
  onRejoin(name: string): void;
  /** Alguém começou a conectar (ainda sem nome). */
  onIncoming(): void;
  /** Uma conexão começou mas não completou. */
  onIncomingFailed(): void;
  // ---- jogos (a UI entra na etapa 5.3) ----
  /** A partida que o host está vendo mudou (null = não há). */
  onGame?(game: ClientGame | null): void;
  /** Aviso curto sobre o jogo (jogada inválida, convite recusado, partida encerrada…). */
  onGameNotice?(text: string): void;
  /** Espectadores pedindo para jogar (Aceitar/Recusar). */
  onGameRequests?(requests: GameRequest[]): void;
  /** Fase da sessão: sem jogo / convidando / jogando. */
  onGamePhase?(snapshot: SessionSnapshot): void;
}

interface Entry {
  link: ViewerLink;
  view: ViewerView;
  pc: RTCPeerConnection | null;
  token: string | null;
  /** id estável nos jogos: o peer id do primeiro aceite, igual depois de reconectar com a ficha */
  playerId: string;
  /** desconectado de propósito (kick): não pausa o jogo, encerra */
  kicked: boolean;
  lastBytes: number | null;
  lastTimestamp: number | null;
  /** horários das últimas mensagens de chat (limite contra spam) */
  chatTimes: number[];
}

const CHAT_LIMIT = 5;
const CHAT_WINDOW_MS = 5000;

export class Host {
  private readonly signaling: HostSignaling;
  private readonly entries = new Map<string, Entry>();
  /** fichas entregues nesta transmissão → nome e id estável de jogador */
  private readonly tokens = new Map<string, { name: string; playerId: string }>();
  /** id de jogador → nome (inclui quem está desconectado: o jogo pausa esperando por ele) */
  private readonly playerNames = new Map<string, string>();
  private hostName = 'Host';
  private stopping = false;
  /** Jogos: a autoridade (aqui no host) e o cliente do próprio host (UI). */
  readonly game: GameSession;
  readonly gameClient: GameClient;
  private readonly statsTimer: ReturnType<typeof setInterval>;
  /** webcams dos espectadores, por peer id (o host repassa para os outros) */
  private readonly cams = new Map<string, { name: string; stream: MediaStream }>();
  private localCam: { name: string; stream: MediaStream } | null = null;

  constructor(
    code: string,
    /** stream da captura; a track de vídeo pode ser trocada no lugar (ver setSource) */
    private readonly stream: MediaStream,
    private sourceTitle: string,
    /** false = só câmera (a track de vídeo do stream é reserva) */
    private hasVideo: boolean,
    private settings: HostSettings,
    private readonly events: HostEvents,
  ) {
    this.game = new GameSession(
      {
        send: (to, msg) => {
          if (to === HOST_CAM_ID) this.gameClient.handle(msg);
          else this.entryByPlayer(to)?.link.send(msg);
        },
        connected: () => [...new Set(this.connectedEntries().map((e) => e.playerId))],
        nameOf: (id) => (id === HOST_CAM_ID ? this.hostName : (this.playerNames.get(id) ?? 'Jogador')),
      },
      {
        events: {
          onRequests: (r) => events.onGameRequests?.(r),
          onPhase: (snap) => events.onGamePhase?.(snap),
          onNotice: (text) => events.onGameNotice?.(text),
        },
      },
    );
    this.gameClient = new GameClient({
      me: HOST_CAM_ID,
      send: (msg) => this.game.handle(HOST_CAM_ID, msg),
      events: {
        onGame: (g) => events.onGame?.(g),
        onNotice: (text) => events.onGameNotice?.(text),
      },
    });
    this.signaling = createHost(code, {
      onState: (state, detail) => events.onSignaling(state, detail),
      onRequest: (link) => this.handleRequest(link),
      onIncoming: () => events.onIncoming(),
      onIncomingFailed: () => events.onIncomingFailed(),
    });
    this.statsTimer = setInterval(() => void this.collectStats(), STATS_INTERVAL_MS);
  }

  private handleRequest(link: ViewerLink): void {
    const known = link.token !== null ? this.tokens.get(link.token) : undefined;
    const rejoining = known !== undefined;
    console.info(LOG, rejoining ? 'reconexão de' : 'pedido de', link.name, link.id);
    this.entries.get(link.id)?.link.close();

    if (rejoining) {
      // a conexão antiga pode ainda não ter caído do nosso lado
      for (const e of [...this.entries.values()]) {
        if (e.token === link.token) e.link.close();
      }
    }

    const entry: Entry = {
      link,
      view: { id: link.id, name: link.name, status: 'pending', stats: null, send: null },
      pc: null,
      token: rejoining ? link.token : null,
      playerId: known?.playerId ?? link.id,
      kicked: false,
      lastBytes: null,
      lastTimestamp: null,
      chatTimes: [],
    };
    this.entries.set(link.id, entry);

    link.setHandlers({
      onMessage: (msg) => {
        if (msg.type === 'stats') {
          entry.view.stats = msg;
          this.emit();
        } else if (msg.type === 'chat' && entry.pc) {
          this.handleChat(entry, msg.text);
        } else if (msg.type.startsWith('game_') && entry.pc) {
          // só quem já está assistindo; a sessão ignora o que o espectador não pode mandar
          this.game.handle(entry.playerId, msg);
        }
      },
      onConnected: (pc) => {
        console.info(LOG, 'conectado', link.name);
        entry.pc = pc;
        entry.view.status = 'connected';
        link.send(this.statusMessage());
        // se a janela mudou enquanto esta conexão negociava, manda a track atual
        void this.syncVideo(pc);
        // quem chega recebe as webcams que já estão ligadas
        if (this.localCam) link.sendCam(HOST_CAM_ID, this.localCam.name, this.localCam.stream);
        for (const [id, cam] of this.cams) link.sendCam(id, cam.name, cam.stream);
        void this.applyEncoding();
        this.emit();
        // convite pendente ou partida em andamento (quem volta com a ficha retoma o jogo)
        this.game.playerJoined(entry.playerId);
      },
      onCam: (stream) => {
        if (this.entries.get(link.id) !== entry) return;
        if (stream) {
          console.info(LOG, 'webcam ligada:', link.name);
          this.cams.set(link.id, { name: link.name, stream });
          for (const other of this.connectedEntries()) {
            if (other !== entry) other.link.sendCam(link.id, link.name, stream);
          }
        } else {
          console.info(LOG, 'webcam desligada:', link.name);
          this.dropCam(link.id);
        }
        this.emitCams();
      },
      onClose: () => {
        console.info(LOG, 'saiu', link.name);
        if (this.entries.get(link.id) === entry) this.entries.delete(link.id);
        if (this.cams.has(link.id)) {
          this.dropCam(link.id);
          this.emitCams();
        }
        void this.applyEncoding();
        this.emit();
        // saiu de verdade (não foi só trocar de conexão com a mesma ficha)?
        if (entry.pc && !this.entryByPlayer(entry.playerId)) {
          this.game.playerLeft(entry.playerId, entry.kicked || this.stopping);
        }
      },
    });

    if (rejoining) {
      this.events.onRejoin(link.name);
      this.accept(link.id);
    } else {
      this.events.onRequest(link.name);
      this.emit();
    }
  }

  accept(id: string): void {
    const entry = this.entries.get(id);
    if (!entry || entry.view.status !== 'pending') return;
    if (!entry.token) {
      entry.token = generateRejoinToken();
      this.tokens.set(entry.token, { name: entry.link.name, playerId: entry.playerId });
    }
    this.playerNames.set(entry.playerId, entry.link.name);
    entry.link.send({ type: 'welcome', token: entry.token, id: entry.playerId });
    entry.view.status = 'connecting';
    entry.link.accept(this.stream, { codec: this.settings.codec });
    this.emit();
  }

  reject(id: string): void {
    this.entries.get(id)?.link.reject('Quem está transmitindo recusou o pedido.');
  }

  /** Desconecta e invalida a ficha (não volta sozinho). */
  kick(id: string): void {
    const entry = this.entries.get(id);
    if (!entry) return;
    entry.kicked = true;
    if (entry.token) this.tokens.delete(entry.token);
    entry.link.close('Você foi desconectado por quem está transmitindo.');
  }

  /** Codec vale para quem entrar depois; qualidade é aplicada na hora. */
  updateSettings(settings: HostSettings): void {
    this.settings = settings;
    void this.applyEncoding();
  }

  /**
   * A captura trocou a track de vídeo do stream (compartilhou/trocou/parou a janela).
   * Faz replaceTrack em todo mundo (sem renegociar) e avisa os espectadores.
   */
  async setSource(title: string, hasVideo: boolean): Promise<void> {
    this.sourceTitle = title;
    this.hasVideo = hasVideo;
    const connected = this.connectedEntries();
    await Promise.all(connected.map((e) => this.syncVideo(e.pc!)));
    for (const e of connected) e.link.send(this.statusMessage());
    void this.applyEncoding();
  }

  private statusMessage(): Message {
    return { type: 'status', paused: false, sourceTitle: this.sourceTitle, video: this.hasVideo };
  }

  private async syncVideo(pc: RTCPeerConnection): Promise<void> {
    const track = this.stream.getVideoTracks()[0] ?? null;
    const sender = pc.getTransceivers().find((t) => t.receiver.track.kind === 'video')?.sender;
    if (!sender || sender.track === track) return;
    try {
      await sender.replaceTrack(track);
    } catch (err) {
      console.warn(LOG, 'replaceTrack falhou', err);
    }
  }

  /** Mensagem do host para todos. */
  sendChat(hostName: string, text: string): void {
    const msg: Message = { type: 'chat', text, from: hostName, fromId: HOST_CAM_ID };
    for (const e of this.connectedEntries()) e.link.send(msg);
  }

  /** Mensagem de um espectador: repassa aos outros com o nome que o host conhece. */
  private handleChat(entry: Entry, text: string): void {
    const now = Date.now();
    entry.chatTimes = entry.chatTimes.filter((t) => now - t < CHAT_WINDOW_MS);
    if (entry.chatTimes.length >= CHAT_LIMIT) {
      console.warn(LOG, 'chat ignorado (muitas mensagens)', entry.view.name);
      return;
    }
    entry.chatTimes.push(now);
    const msg: Message = { type: 'chat', text, from: entry.view.name, fromId: entry.view.id };
    for (const e of this.connectedEntries()) if (e !== entry) e.link.send(msg);
    this.events.onChat(entry.view.name, text);
  }

  /** Liga (stream) ou desliga (null) a webcam do host para todos os espectadores. */
  setLocalCam(name: string, stream: MediaStream | null): void {
    this.localCam = stream ? { name, stream } : null;
    for (const e of this.connectedEntries()) {
      if (stream) e.link.sendCam(HOST_CAM_ID, name, stream);
      else e.link.stopCam(HOST_CAM_ID);
    }
  }

  /** Espectadores conectados e aceitos, com o id de jogador (para convidar para um jogo). */
  gamePlayers(): { id: string; name: string }[] {
    const seen = new Map<string, string>();
    for (const e of this.connectedEntries()) seen.set(e.playerId, e.link.name);
    return [...seen].map(([id, name]) => ({ id, name }));
  }

  /** Nome do host nos jogos e no chat. */
  setHostName(name: string): void {
    this.hostName = name;
  }

  stop(): void {
    this.stopping = true;
    this.game.destroy();
    clearInterval(this.statsTimer);
    this.signaling.destroy('A transmissão terminou.');
    this.entries.clear();
    this.tokens.clear();
    this.playerNames.clear();
    this.cams.clear();
    this.emit();
    this.emitCams();
  }

  /** Conexão atual de um jogador (o peer id muda quando ele reconecta; o id de jogador não). */
  private entryByPlayer(playerId: string): Entry | undefined {
    return [...this.entries.values()].find((e) => e.playerId === playerId && e.pc !== null);
  }

  private connectedEntries(): Entry[] {
    return [...this.entries.values()].filter((e) => e.pc !== null);
  }

  /** Tira a webcam de um espectador de todo mundo. */
  private dropCam(ownerId: string): void {
    this.cams.delete(ownerId);
    for (const e of this.entries.values()) e.link.stopCam(ownerId);
  }

  private emitCams(): void {
    this.events.onCamsChanged([...this.cams].map(([id, c]) => ({ id, name: c.name, stream: c.stream })));
  }

  /** Bitrate dividido entre os espectadores + fps máximo do preset. */
  private async applyEncoding(): Promise<void> {
    const connected = [...this.entries.values()].filter((e) => e.pc);
    const videoBitrate = videoBitrateFor(connected.length, this.settings.quality.bitrate);
    for (const { pc, view } of connected) {
      for (const sender of pc!.getSenders()) {
        const kind = sender.track?.kind;
        if (!kind) continue;
        const params = sender.getParameters() as RTCRtpSendParameters & { degradationPreference?: string };
        if (!params.encodings?.length) params.encodings = [{}];
        const enc = params.encodings[0]!;
        if (kind === 'video') {
          enc.maxBitrate = videoBitrate;
          enc.maxFramerate = this.settings.quality.frameRate;
          // filme precisa ficar fluido: cai a resolução antes do fps
          params.degradationPreference = 'maintain-framerate';
        } else {
          enc.maxBitrate = AUDIO_BITRATE;
        }
        try {
          await sender.setParameters(params);
        } catch (err) {
          console.warn(LOG, 'setParameters falhou', view.name, kind, err);
        }
      }
    }
    if (connected.length) console.info(LOG, `vídeo por espectador: ${videoBitrate / 1e6} Mbps`);
  }

  private async collectStats(): Promise<void> {
    let changed = false;
    for (const entry of this.entries.values()) {
      if (!entry.pc) continue;
      try {
        entry.view.send = await this.sendStats(entry);
        changed = true;
      } catch (err) {
        console.warn(LOG, 'getStats falhou', entry.view.name, err);
      }
    }
    if (changed) this.emit();
  }

  private async sendStats(entry: Entry): Promise<SendStats> {
    const report = await entry.pc!.getStats();
    const out: SendStats = {
      width: null,
      height: null,
      fps: null,
      bitrate: null,
      codec: null,
      encoder: null,
      limitation: null,
    };
    report.forEach((s) => {
      if (s.type !== 'outbound-rtp' || s.kind !== 'video') return;
      out.width = s.frameWidth ?? null;
      out.height = s.frameHeight ?? null;
      out.fps = s.framesPerSecond ?? null;
      out.encoder = s.encoderImplementation ?? null;
      out.limitation = s.qualityLimitationReason ?? null;
      if (s.codecId) {
        const codec = report.get(s.codecId);
        if (codec) out.codec = String(codec.mimeType).replace(/^video\//, '');
      }
      const bytes: number = s.bytesSent ?? 0;
      if (entry.lastBytes !== null && entry.lastTimestamp !== null && s.timestamp > entry.lastTimestamp) {
        out.bitrate = Math.round(((bytes - entry.lastBytes) * 8 * 1000) / (s.timestamp - entry.lastTimestamp));
      }
      entry.lastBytes = bytes;
      entry.lastTimestamp = s.timestamp;
    });
    return out;
  }

  private emit(): void {
    this.events.onViewersChanged([...this.entries.values()].map((e) => ({ ...e.view })));
  }
}
