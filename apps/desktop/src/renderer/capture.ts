// Monta o MediaStream: vídeo da janela + uma track de áudio estável.
//
// O áudio sempre sai de um AudioContext (mixer). A fonte que alimenta o mixer pode
// ser trocada a qualquer momento, inclusive ao vivo, sem renegociar com os espectadores:
//   - process: PCM do addon telao-audio (só o processo da janela)  ← padrão
//   - system:  loopback do Windows inteiro (fallback da Fase 1)
//   - none:    silêncio

import type { QualityPreset } from '@telao/shared';
import { AUDIO_PORT_MESSAGE } from '../preload/api';
import workletUrl from './pcm-worklet.ts?worker&url';

const LOG = '[capture]';
const SAMPLE_RATE = 48000;
const PORT_TIMEOUT_MS = 3000;

export type AudioSource = { kind: 'process'; pid: number; name: string } | { kind: 'system' } | { kind: 'none' };

function videoConstraints(q: QualityPreset): MediaTrackConstraints {
  return {
    width: { max: q.width },
    height: { max: q.height },
    frameRate: { ideal: q.frameRate, max: q.frameRate },
  };
}

const RAW_AUDIO: MediaTrackConstraints = {
  echoCancellation: false,
  noiseSuppression: false,
  autoGainControl: false,
};

export function describeAudio(src: AudioSource): string {
  switch (src.kind) {
    case 'process':
      return `só ${src.name}`;
    case 'system':
      return 'som do Windows inteiro';
    case 'none':
      return 'sem áudio';
  }
}

// ---------- Mixer ----------

class AudioMixer {
  private systemNode: MediaStreamAudioSourceNode | null = null;
  private readonly levelBuffer: Float32Array<ArrayBuffer>;

  private constructor(
    private readonly ctx: AudioContext,
    private readonly pcmNode: AudioWorkletNode,
    private readonly dest: MediaStreamAudioDestinationNode,
    private readonly analyser: AnalyserNode,
  ) {
    this.levelBuffer = new Float32Array(analyser.fftSize);
  }

  static async create(): Promise<AudioMixer> {
    const ctx = new AudioContext({ sampleRate: SAMPLE_RATE, latencyHint: 'interactive' });
    await ctx.audioWorklet.addModule(workletUrl);
    const pcmNode = new AudioWorkletNode(ctx, 'telao-pcm', {
      numberOfInputs: 0,
      numberOfOutputs: 1,
      outputChannelCount: [2],
    });
    const dest = ctx.createMediaStreamDestination();
    dest.channelCount = 2;
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    pcmNode.connect(dest);
    pcmNode.connect(analyser);
    await ctx.resume();
    return new AudioMixer(ctx, pcmNode, dest, analyser);
  }

  get track(): MediaStreamTrack {
    const track = this.dest.stream.getAudioTracks()[0];
    if (!track) throw new Error('mixer sem track de áudio');
    return track;
  }

  /** Liga o PCM do addon (ou desliga, com null). O port vai direto para o worklet. */
  setPort(port: MessagePort | null): void {
    this.pcmNode.port.postMessage({ type: 'port', port }, port ? [port] : []);
  }

  /** Liga um MediaStream de áudio (loopback do sistema), ou desliga com null. */
  setStream(stream: MediaStream | null): void {
    this.systemNode?.disconnect();
    this.systemNode = null;
    if (stream) {
      this.systemNode = this.ctx.createMediaStreamSource(stream);
      this.systemNode.connect(this.dest);
      this.systemNode.connect(this.analyser);
    }
  }

  /** Pico do último bloco (0..1), para o medidor da UI. */
  level(): number {
    this.analyser.getFloatTimeDomainData(this.levelBuffer);
    let peak = 0;
    for (const v of this.levelBuffer) peak = Math.max(peak, Math.abs(v));
    return Math.min(1, peak);
  }

  close(): void {
    this.setPort(null);
    this.setStream(null);
    void this.ctx.close();
  }
}

// ---------- Áudio por processo ----------

/** Espera o MessagePort que o preload repassa via window.postMessage. */
function waitForAudioPort(): { promise: Promise<MessagePort>; cancel: () => void } {
  let cancel = (): void => {};
  const promise = new Promise<MessagePort>((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error('o áudio do processo não chegou a tempo'));
    }, PORT_TIMEOUT_MS);
    const onMessage = (ev: MessageEvent): void => {
      if (ev.source !== window || (ev.data as { type?: string } | null)?.type !== AUDIO_PORT_MESSAGE) return;
      const port = ev.ports[0];
      if (!port) return;
      cleanup();
      resolve(port);
    };
    const cleanup = (): void => {
      clearTimeout(timer);
      window.removeEventListener('message', onMessage);
    };
    cancel = cleanup;
    window.addEventListener('message', onMessage);
  });
  return { promise, cancel };
}

async function openProcessAudio(pid: number): Promise<MessagePort> {
  const waiter = waitForAudioPort();
  try {
    await window.telao.startProcessAudio(pid);
  } catch (err) {
    waiter.cancel();
    throw err;
  }
  return waiter.promise;
}

/** O erro do ipcRenderer.invoke vem como "Error invoking remote method 'x': Error: <msg>". */
export function cleanIpcError(err: unknown): string {
  const text = err instanceof Error ? err.message : String(err);
  return text.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
}

// ---------- Captura ----------

export class Capture {
  private audio: AudioSource = { kind: 'none' };
  private systemStream: MediaStream | null = null;
  private generation = 0;
  private stopped = false;

  private constructor(
    readonly stream: MediaStream,
    private readonly video: MediaStreamTrack,
    private readonly mixer: AudioMixer,
  ) {}

  /** Captura a janela `sourceId`. Se a fonte de áudio falhar, a captura continua sem áudio e o erro é lançado em `audioError`. */
  static async start(
    sourceId: string,
    audio: AudioSource,
    quality: QualityPreset,
  ): Promise<{ capture: Capture; audioError: string | null }> {
    await window.telao.selectSource(sourceId);
    const mixer = await AudioMixer.create();

    let display: MediaStream;
    try {
      display = await navigator.mediaDevices.getDisplayMedia({
        video: videoConstraints(quality),
        audio: audio.kind === 'system' ? RAW_AUDIO : false,
      });
    } catch (err) {
      mixer.close();
      throw err;
    }

    const video = display.getVideoTracks()[0];
    if (!video) {
      display.getTracks().forEach((t) => t.stop());
      mixer.close();
      throw new Error('captura sem vídeo');
    }
    video.contentHint = 'motion';
    console.info(LOG, 'vídeo', video.getSettings());

    const capture = new Capture(new MediaStream([video, mixer.track]), video, mixer);
    let audioError: string | null = null;
    if (audio.kind === 'system') {
      const audioTracks = display.getAudioTracks();
      if (audioTracks.length) {
        capture.useSystemStream(new MediaStream(audioTracks));
        capture.audio = audio;
      } else {
        audioError = 'o loopback do sistema não retornou áudio';
      }
    } else {
      try {
        await capture.setAudio(audio);
      } catch (err) {
        audioError = cleanIpcError(err);
      }
    }
    return { capture, audioError };
  }

  get audioSource(): AudioSource {
    return this.audio;
  }

  get videoTrack(): MediaStreamTrack {
    return this.video;
  }

  level(): number {
    return this.mixer.level();
  }

  /** Troca resolução/fps da captura ao vivo. */
  async setQuality(quality: QualityPreset): Promise<void> {
    await this.video.applyConstraints(videoConstraints(quality));
    console.info(LOG, 'qualidade', quality.id, this.video.getSettings());
  }

  /** Troca a fonte de áudio. Em caso de erro fica sem áudio (`none`) e lança. */
  async setAudio(src: AudioSource): Promise<void> {
    if (this.stopped) return;
    const gen = ++this.generation;
    await this.teardownAudio();

    try {
      if (src.kind === 'process') {
        const port = await openProcessAudio(src.pid);
        if (gen !== this.generation || this.stopped) {
          port.close();
          return;
        }
        this.mixer.setPort(port);
        this.audio = src;
      } else if (src.kind === 'system') {
        // pede de novo a mesma janela, agora com loopback, e descarta o vídeo extra
        const extra = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: RAW_AUDIO });
        extra.getVideoTracks().forEach((t) => t.stop());
        if (gen !== this.generation || this.stopped) {
          extra.getTracks().forEach((t) => t.stop());
          return;
        }
        if (!extra.getAudioTracks().length) throw new Error('o loopback do sistema não retornou áudio');
        this.useSystemStream(extra);
        this.audio = src;
      } else {
        this.audio = src;
      }
      console.info(LOG, 'áudio:', describeAudio(this.audio));
    } catch (err) {
      if (gen === this.generation) {
        await this.teardownAudio();
        this.audio = { kind: 'none' };
      }
      throw err;
    }
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.generation++;
    void this.teardownAudio();
    this.video.stop();
    this.mixer.close();
  }

  private useSystemStream(stream: MediaStream): void {
    this.systemStream = stream;
    this.mixer.setStream(stream);
  }

  private async teardownAudio(): Promise<void> {
    const previous = this.audio;
    this.audio = { kind: 'none' };
    this.mixer.setPort(null);
    this.mixer.setStream(null);
    this.systemStream?.getTracks().forEach((t) => t.stop());
    this.systemStream = null;
    if (previous.kind === 'process') {
      try {
        await window.telao.stopProcessAudio();
      } catch (err) {
        console.warn(LOG, 'stopProcessAudio falhou', err);
      }
    }
  }
}
