// <video>, tela cheia, volume e overlay de status.

const IDLE_MS = 2500;
const VOLUME_KEY = 'telao.volume';

interface OverlayAction {
  label: string;
  onClick: () => void;
}

function storageGet(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function storageSet(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // sem storage (aba privada etc.): ignora
  }
}

function byId<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`elemento #${id} não encontrado`);
  return el as T;
}

export class Player {
  private readonly stage = byId<HTMLElement>('stage');
  private readonly video = byId<HTMLVideoElement>('video');
  private readonly overlay = byId<HTMLElement>('overlay');
  private readonly overlayText = byId<HTMLElement>('overlay-text');
  private readonly overlayAction = byId<HTMLButtonElement>('overlay-action');
  private readonly spinner = byId<HTMLElement>('spinner');
  private readonly unmuteBtn = byId<HTMLButtonElement>('unmute');
  private readonly muteBtn = byId<HTMLButtonElement>('mute');
  private readonly volume = byId<HTMLInputElement>('volume');
  private readonly fullscreenBtn = byId<HTMLButtonElement>('fullscreen');
  private readonly titleEl = byId<HTMLElement>('title');
  private idleTimer: ReturnType<typeof setTimeout> | undefined;
  private actionHandler: (() => void) | null = null;

  constructor() {
    const saved = Number(storageGet(VOLUME_KEY));
    if (storageGet(VOLUME_KEY) !== null && Number.isFinite(saved)) {
      this.video.volume = Math.min(1, Math.max(0, saved));
    }
    this.volume.value = String(this.video.volume);

    this.volume.addEventListener('input', () => {
      this.video.volume = Number(this.volume.value);
      if (this.video.volume > 0) this.video.muted = false;
      storageSet(VOLUME_KEY, this.volume.value);
    });
    this.video.addEventListener('volumechange', () => this.renderMute());
    this.muteBtn.addEventListener('click', () => this.toggleMute());
    this.unmuteBtn.addEventListener('click', () => this.unmute());
    this.fullscreenBtn.addEventListener('click', () => this.toggleFullscreen());
    this.video.addEventListener('dblclick', () => this.toggleFullscreen());
    this.overlayAction.addEventListener('click', () => this.actionHandler?.());

    for (const ev of ['mousemove', 'touchstart', 'keydown'] as const) {
      this.stage.addEventListener(ev, () => this.wake(), { passive: true });
    }
    this.wake();
  }

  /** Chamar dentro de um gesto do usuário (clique em "Assistir"), para liberar o autoplay com som. */
  prime(): void {
    this.video.muted = false;
    this.video.play().catch(() => {
      // sem srcObject ainda: esperado
    });
  }

  setStream(stream: MediaStream): void {
    if (this.video.srcObject === stream) return;
    this.video.srcObject = stream;
    void this.tryPlay();
  }

  clearStream(): void {
    this.video.srcObject = null;
    this.unmuteBtn.hidden = true;
  }

  setTitle(title: string): void {
    this.titleEl.textContent = title;
    document.title = title ? `${title} · Telão` : 'Telão';
  }

  /** Mostra uma mensagem por cima do vídeo. `null` esconde o overlay. */
  setStatus(text: string | null, options: { busy?: boolean; action?: OverlayAction } = {}): void {
    if (text === null) {
      this.overlay.hidden = true;
      return;
    }
    this.overlay.hidden = false;
    this.overlayText.textContent = text;
    this.spinner.hidden = !options.busy;
    this.actionHandler = options.action?.onClick ?? null;
    this.overlayAction.hidden = !options.action;
    if (options.action) this.overlayAction.textContent = options.action.label;
  }

  toggleMute(): void {
    if (this.video.muted || this.video.volume === 0) this.unmute();
    else this.video.muted = true;
  }

  toggleFullscreen(): void {
    if (document.fullscreenElement) {
      void document.exitFullscreen();
      return;
    }
    if (this.stage.requestFullscreen) {
      this.stage.requestFullscreen().catch((err) => console.warn('[player] tela cheia falhou', err));
      return;
    }
    // iOS Safari só permite tela cheia no próprio <video>
    const v = this.video as HTMLVideoElement & { webkitEnterFullscreen?: () => void };
    v.webkitEnterFullscreen?.();
  }

  private async tryPlay(): Promise<void> {
    this.video.muted = false;
    try {
      await this.video.play();
      this.unmuteBtn.hidden = true;
    } catch {
      // política de autoplay: toca mudo e pede um clique
      this.video.muted = true;
      try {
        await this.video.play();
      } catch (err) {
        console.warn('[player] play falhou', err);
      }
      this.unmuteBtn.hidden = false;
    }
  }

  private unmute(): void {
    this.video.muted = false;
    if (this.video.volume === 0) {
      this.video.volume = 1;
      this.volume.value = '1';
    }
    this.video.play().catch(() => {});
    this.unmuteBtn.hidden = true;
  }

  private renderMute(): void {
    const muted = this.video.muted || this.video.volume === 0;
    this.muteBtn.textContent = muted ? '🔇' : '🔊';
    if (!muted) this.unmuteBtn.hidden = true;
  }

  private wake(): void {
    this.stage.classList.remove('idle');
    clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => this.stage.classList.add('idle'), IDLE_MS);
  }
}
