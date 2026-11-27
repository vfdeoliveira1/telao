// AudioWorklet que recebe PCM (float32 intercalado, estéreo) por um MessagePort
// e toca no grafo de áudio. Ring buffer com latência alvo pequena:
// - espera ~40 ms antes de começar (prebuffer);
// - se acumular mais de ~150 ms (deriva de clock entre a placa e o AudioContext),
//   descarta o excesso e volta para ~60 ms;
// - se faltar dado (underrun), toca silêncio e refaz o prebuffer.

// Globais do AudioWorkletGlobalScope (não existem no lib.dom do TypeScript).
declare const sampleRate: number;
declare function registerProcessor(name: string, processor: unknown): void;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
  constructor();
}

const CHANNELS = 2;

class PcmProcessor extends AudioWorkletProcessor {
  private readonly ring = new Float32Array(sampleRate * CHANNELS); // 1 s
  private readPos = 0;
  private writePos = 0;
  private size = 0; // amostras (não frames)
  private primed = false;
  private source: MessagePort | null = null;

  private readonly prebuffer = Math.round(sampleRate * 0.04) * CHANNELS;
  private readonly maxBuffered = Math.round(sampleRate * 0.15) * CHANNELS;
  private readonly trimTo = Math.round(sampleRate * 0.06) * CHANNELS;

  constructor() {
    super();
    this.port.onmessage = (ev: MessageEvent) => {
      const msg = ev.data as { type?: string; port?: MessagePort | null } | null;
      if (msg?.type === 'port') this.setSource(msg.port ?? null);
    };
  }

  private setSource(port: MessagePort | null): void {
    this.source?.close();
    this.source = port;
    this.readPos = this.writePos = this.size = 0;
    this.primed = false;
    if (port) {
      port.onmessage = (ev: MessageEvent) => {
        if (ev.data instanceof Float32Array) this.push(ev.data);
      };
    }
  }

  private push(chunk: Float32Array): void {
    const cap = this.ring.length;
    // descarta amostra solta para manter o alinhamento L/R
    const n = chunk.length - (chunk.length % CHANNELS);
    for (let i = 0; i < n; i++) {
      this.ring[this.writePos] = chunk[i]!;
      this.writePos = (this.writePos + 1) % cap;
    }
    this.size += n;
    if (this.size > cap) {
      this.readPos = (this.readPos + (this.size - cap)) % cap;
      this.size = cap;
    }
    if (this.size > this.maxBuffered) {
      const drop = this.size - this.trimTo;
      this.readPos = (this.readPos + drop) % cap;
      this.size -= drop;
    }
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const out = outputs[0];
    const left = out?.[0];
    if (!out || !left) return true;
    const right = out[1] ?? left;
    const frames = left.length;

    if (!this.primed) {
      if (this.size >= this.prebuffer) {
        this.primed = true;
      } else {
        left.fill(0);
        right.fill(0);
        return true;
      }
    }

    const cap = this.ring.length;
    for (let f = 0; f < frames; f++) {
      if (this.size >= CHANNELS) {
        left[f] = this.ring[this.readPos]!;
        right[f] = this.ring[this.readPos + 1]!;
        this.readPos = (this.readPos + CHANNELS) % cap;
        this.size -= CHANNELS;
      } else {
        left[f] = 0;
        right[f] = 0;
        this.primed = false;
      }
    }
    return true;
  }
}

registerProcessor('telao-pcm', PcmProcessor);
