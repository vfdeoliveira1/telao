// Aceita espectadores e adiciona as tracks no RTCPeerConnection de cada um.

import {
  AUDIO_BITRATE,
  createHost,
  videoBitrateFor,
  type HostSignaling,
  type SignalingState,
  type StatsMessage,
  type ViewerLink,
} from '@telao/shared';

const LOG = '[host]';

export type ViewerStatus = 'pending' | 'connecting' | 'connected';

export interface ViewerView {
  id: string;
  name: string;
  status: ViewerStatus;
  stats: StatsMessage | null;
}

export interface HostEvents {
  onSignaling(state: SignalingState, detail?: string): void;
  onViewersChanged(viewers: ViewerView[]): void;
  /** Alguém novo pediu para assistir. */
  onRequest(name: string): void;
  /** Alguém começou a conectar (ainda sem nome). */
  onIncoming(): void;
  /** Uma conexão começou mas não completou. */
  onIncomingFailed(): void;
}

interface Entry {
  link: ViewerLink;
  view: ViewerView;
  pc: RTCPeerConnection | null;
}

export class Host {
  private readonly signaling: HostSignaling;
  private readonly entries = new Map<string, Entry>();

  constructor(
    code: string,
    private readonly stream: MediaStream,
    private readonly sourceTitle: string,
    private readonly events: HostEvents,
  ) {
    this.signaling = createHost(code, {
      onState: (state, detail) => events.onSignaling(state, detail),
      onRequest: (link) => this.handleRequest(link),
      onIncoming: () => events.onIncoming(),
      onIncomingFailed: () => events.onIncomingFailed(),
    });
  }

  private handleRequest(link: ViewerLink): void {
    console.info(LOG, 'pedido de', link.name, link.id);
    this.entries.get(link.id)?.link.close();

    const entry: Entry = {
      link,
      view: { id: link.id, name: link.name, status: 'pending', stats: null },
      pc: null,
    };
    this.entries.set(link.id, entry);

    link.setHandlers({
      onMessage: (msg) => {
        if (msg.type === 'stats') {
          entry.view.stats = msg;
          this.emit();
        }
      },
      onConnected: (pc) => {
        console.info(LOG, 'conectado', link.name);
        entry.pc = pc;
        entry.view.status = 'connected';
        link.send({ type: 'status', paused: false, sourceTitle: this.sourceTitle });
        void this.applyBitrates();
        this.emit();
      },
      onClose: () => {
        console.info(LOG, 'saiu', link.name);
        if (this.entries.get(link.id) === entry) this.entries.delete(link.id);
        void this.applyBitrates();
        this.emit();
      },
    });

    this.events.onRequest(link.name);
    this.emit();
  }

  accept(id: string): void {
    const entry = this.entries.get(id);
    if (!entry || entry.view.status !== 'pending') return;
    entry.view.status = 'connecting';
    entry.link.accept(this.stream);
    this.emit();
  }

  reject(id: string): void {
    this.entries.get(id)?.link.reject('Quem está transmitindo recusou o pedido.');
  }

  kick(id: string): void {
    this.entries.get(id)?.link.close();
  }

  stop(): void {
    this.signaling.destroy();
    this.entries.clear();
    this.emit();
  }

  /** Divide o upload entre os espectadores conectados. */
  private async applyBitrates(): Promise<void> {
    const connected = [...this.entries.values()].filter((e) => e.pc);
    const videoBitrate = videoBitrateFor(connected.length);
    for (const { pc, view } of connected) {
      for (const sender of pc!.getSenders()) {
        const kind = sender.track?.kind;
        if (!kind) continue;
        const params = sender.getParameters() as RTCRtpSendParameters & { degradationPreference?: string };
        if (!params.encodings?.length) params.encodings = [{}];
        const enc = params.encodings[0]!;
        if (kind === 'video') {
          enc.maxBitrate = videoBitrate;
          enc.maxFramerate = 60;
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
    if (connected.length) console.info(LOG, `bitrate de vídeo por espectador: ${videoBitrate / 1e6} Mbps`);
  }

  private emit(): void {
    this.events.onViewersChanged([...this.entries.values()].map((e) => ({ ...e.view })));
  }
}
