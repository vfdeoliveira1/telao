// Estatísticas da conexão (painel na tecla S).

export interface StatsSample {
  /** ms */
  rtt: number | null;
  fps: number | null;
  /** bps (vídeo + áudio) */
  bitrate: number | null;
  width: number | null;
  height: number | null;
  codec: string | null;
  packetsLost: number | null;
  /** ms */
  jitterBuffer: number | null;
  /** host | srflx | relay */
  route: string | null;
}

export class StatsCollector {
  private lastBytes: number | null = null;
  private lastTimestamp: number | null = null;

  constructor(private readonly pc: RTCPeerConnection) {}

  async sample(): Promise<StatsSample> {
    const report = await this.pc.getStats();
    const out: StatsSample = {
      rtt: null,
      fps: null,
      bitrate: null,
      width: null,
      height: null,
      codec: null,
      packetsLost: null,
      jitterBuffer: null,
      route: null,
    };

    let bytes = 0;
    let timestamp = 0;
    let selectedPairId: string | null = null;

    report.forEach((s) => {
      if (s.type === 'transport' && s.selectedCandidatePairId) selectedPairId = s.selectedCandidatePairId;
    });

    report.forEach((s) => {
      if (s.type === 'inbound-rtp') {
        bytes += s.bytesReceived ?? 0;
        timestamp = Math.max(timestamp, s.timestamp);
        if (s.kind === 'video') {
          out.fps = s.framesPerSecond ?? null;
          out.width = s.frameWidth ?? null;
          out.height = s.frameHeight ?? null;
          out.packetsLost = s.packetsLost ?? null;
          if (s.jitterBufferEmittedCount) {
            out.jitterBuffer = Math.round((s.jitterBufferDelay / s.jitterBufferEmittedCount) * 1000);
          }
          if (s.codecId) {
            const codec = report.get(s.codecId);
            if (codec) out.codec = String(codec.mimeType).replace(/^video\//, '');
          }
        }
      } else if (s.type === 'candidate-pair') {
        const selected = selectedPairId ? s.id === selectedPairId : s.nominated && s.state === 'succeeded';
        if (selected) {
          if (typeof s.currentRoundTripTime === 'number') out.rtt = Math.round(s.currentRoundTripTime * 1000);
          const local = report.get(s.localCandidateId);
          if (local) out.route = local.candidateType ?? null;
        }
      }
    });

    if (this.lastBytes !== null && this.lastTimestamp !== null && timestamp > this.lastTimestamp) {
      out.bitrate = Math.round(((bytes - this.lastBytes) * 8 * 1000) / (timestamp - this.lastTimestamp));
    }
    this.lastBytes = bytes;
    this.lastTimestamp = timestamp;
    return out;
  }
}

function fmt(value: number | null, unit = ''): string {
  return value === null ? '—' : `${value}${unit}`;
}

function fmtBitrate(bps: number | null): string {
  if (bps === null) return '—';
  return bps >= 1_000_000 ? `${(bps / 1_000_000).toFixed(1)} Mbps` : `${Math.round(bps / 1000)} kbps`;
}

const ROUTE_LABELS: Record<string, string> = {
  host: 'direta (rede local)',
  srflx: 'direta (P2P)',
  prflx: 'direta (P2P)',
  relay: 'via TURN',
};

export class StatsPanel {
  constructor(private readonly el: HTMLElement) {}

  get visible(): boolean {
    return !this.el.hidden;
  }

  toggle(): void {
    this.el.hidden = !this.el.hidden;
  }

  render(s: StatsSample): void {
    if (!this.visible) return;
    const res = s.width && s.height ? `${s.width}×${s.height}` : '—';
    this.el.textContent = [
      `Resolução   ${res}`,
      `FPS         ${fmt(s.fps === null ? null : Math.round(s.fps))}`,
      `Bitrate     ${fmtBitrate(s.bitrate)}`,
      `Latência    ${fmt(s.rtt, ' ms')}`,
      `Buffer      ${fmt(s.jitterBuffer, ' ms')}`,
      `Perdidos    ${fmt(s.packetsLost)}`,
      `Codec       ${s.codec ?? '—'}`,
      `Conexão     ${s.route ? (ROUTE_LABELS[s.route] ?? s.route) : '—'}`,
    ].join('\n');
  }
}
