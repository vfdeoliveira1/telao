// Galeria: transmissão no palco + faixa de miniaturas das webcams.
// Usada no site (espectador) e no app (host).
//
// - Normal: a transmissão ocupa o palco; as webcams ficam na faixa. Se a transmissão
//   não tiver vídeo (host transmitindo só a câmera), uma webcam vai para o palco sozinha.
// - Fixar (clique na miniatura), em duas etapas:
//   1. a imagem cobre o app/site inteiro (sem tela cheia) e aparece a barra de fixado;
//   2. na barra, "Tela cheia" leva para a tela cheia do sistema.
//   Sair da tela cheia mantém fixado; Esc (fora da tela cheia) ou ✕ desafixa.
//
// Jogo: `setGame(el)` põe o painel do jogo no palco e a transmissão vai para a faixa. Clicar numa
// miniatura troca o que está no palco (o jogo fica na faixa, com um selo "sua vez" se for o caso);
// o 📌 da miniatura fixa/cobre como antes.
//
// O vídeo principal é do app (no site ele toca o som do filme). Quando uma webcam está no
// palco, ela aparece num <video> por cima e o principal só fica invisível — o som continua.

import './gallery.css';
import { HOST_CAM_ID } from './config';

export const MAIN_FEED_ID = 'main';
/** O jogo da sala como item do palco (um elemento DOM, não um vídeo). */
export const GAME_FEED_ID = 'game';

export interface GalleryOptions {
  /** elemento do palco (contém o vídeo principal e a faixa); precisa estar posicionado */
  stage: HTMLElement;
  /** <video> da transmissão, controlado pelo app */
  mainVideo: HTMLVideoElement;
  /** container da faixa de miniaturas (classe gallery-strip) */
  strip: HTMLElement;
  mainLabel: string;
  /** Mensagem quando não há nada para mostrar no palco (sala só para jogos, sem partida). */
  emptyText?: string;
  /** chamado quando muda o que está no palco ou a faixa */
  onChange?(): void;
}

interface Feed {
  id: string;
  label: string;
  stream: MediaStream | null;
  mirrored: boolean;
  tile: HTMLElement;
  video: HTMLVideoElement;
  labelEl: HTMLElement;
}

export class Gallery {
  private readonly doc: Document;
  private readonly stageVideo: HTMLVideoElement;
  private readonly pinBar: HTMLElement;
  private readonly pinLabel: HTMLElement;
  private readonly fullscreenBtn: HTMLButtonElement;
  private readonly feeds = new Map<string, Feed>();
  private pinnedId: string | null = null;
  private readonly gameStage: HTMLElement;
  private readonly emptyEl: HTMLElement;
  /** o que a pessoa escolheu ver no palco enquanto há jogo (null = o jogo) */
  private stageChoice: string | null = null;
  /** false quando a track de vídeo da transmissão é só reserva (host só com câmera) */
  private mainVideoActive = true;
  /** faixa visível no modo normal (botão 👥) */
  private stripNormal = true;
  /** faixa visível com algo fixado (começa escondida) */
  private stripPinned = false;

  constructor(private readonly o: GalleryOptions) {
    this.doc = o.stage.ownerDocument;

    this.stageVideo = this.doc.createElement('video');
    this.stageVideo.className = 'gallery-stage-video';
    this.stageVideo.muted = true;
    this.stageVideo.playsInline = true;
    this.stageVideo.autoplay = true;
    this.stageVideo.hidden = true;
    o.stage.append(this.stageVideo);

    // palco vazio: sala só para jogos e ninguém jogando
    this.emptyEl = this.doc.createElement('div');
    this.emptyEl.className = 'gallery-empty';
    this.emptyEl.textContent = o.emptyText ?? 'Nada para mostrar por enquanto.';
    this.emptyEl.hidden = true;
    o.stage.append(this.emptyEl);

    // painel do jogo (por cima do vídeo, abaixo da faixa e da barra de fixado)
    this.gameStage = this.doc.createElement('div');
    this.gameStage.className = 'gallery-game';
    this.gameStage.hidden = true;
    o.stage.append(this.gameStage);

    // barra do modo fixado
    this.pinBar = this.doc.createElement('div');
    this.pinBar.className = 'gallery-pinbar';
    this.pinBar.hidden = true;
    this.pinLabel = this.doc.createElement('span');
    this.pinLabel.className = 'gallery-pinbar-label';
    this.fullscreenBtn = this.button('⛶ Tela cheia', 'Tela cheia', () => this.toggleFullscreen());
    const stripBtn = this.button('👥', 'Mostrar/esconder as outras câmeras', () => this.toggleStrip());
    const unpinBtn = this.button('✕ Desafixar', 'Desafixar (Esc)', () => this.unpin());
    this.pinBar.append(this.pinLabel, this.fullscreenBtn, stripBtn, unpinBtn);
    o.stage.append(this.pinBar);

    this.addFeed(MAIN_FEED_ID, o.mainLabel, null, false);

    this.doc.addEventListener('fullscreenchange', () => this.render());
    this.doc.addEventListener('keydown', (ev) => {
      // dentro da tela cheia o Esc é do navegador (sai da tela cheia e continua fixado)
      if (ev.key === 'Escape' && this.pinnedId !== null && !this.doc.fullscreenElement) this.unpin();
    });
    this.render();
  }

  /** id fixado, ou null no modo normal */
  get pinned(): string | null {
    return this.pinnedId;
  }

  setMainStream(stream: MediaStream | null): void {
    const feed = this.feeds.get(MAIN_FEED_ID);
    if (!feed) return;
    feed.stream = stream;
    if (feed.video.srcObject !== stream) {
      feed.video.srcObject = stream;
      if (stream) feed.video.play().catch(() => {});
    }
    // tracks podem chegar depois (o PeerJS avisa uma vez por track)
    stream?.addEventListener('addtrack', () => this.render());
    this.render();
  }

  /** A transmissão tem imagem de verdade? (false: host só com câmera, track de vídeo reserva) */
  setMainVideoActive(active: boolean): void {
    if (this.mainVideoActive === active) return;
    this.mainVideoActive = active;
    // a transmissão fixada ficou sem imagem: desafixa
    if (!active && this.pinnedId === MAIN_FEED_ID) this.unpin();
    this.render();
  }

  setMainLabel(label: string): void {
    const feed = this.feeds.get(MAIN_FEED_ID);
    if (feed) this.setLabel(feed, label);
    this.render();
  }

  /** Mostra (stream) ou remove (null) uma webcam. */
  setCam(id: string, label: string, stream: MediaStream | null, mirrored = false): void {
    if (id === MAIN_FEED_ID) return;
    if (!stream) {
      this.removeFeed(id);
      return;
    }
    const feed = this.feeds.get(id);
    if (feed) {
      this.setLabel(feed, label);
      feed.mirrored = mirrored;
      feed.tile.classList.toggle('mirrored', mirrored);
      if (feed.video.srcObject !== stream) {
        feed.stream = stream;
        feed.video.srcObject = stream;
        feed.video.play().catch(() => {});
      }
    } else {
      this.addFeed(id, label, stream, mirrored);
    }
    this.render();
  }

  /** Põe o jogo no palco (el) ou tira (null). O elemento é do GameUI. */
  setGame(el: HTMLElement | null, label = 'Jogo'): void {
    if (!el) {
      this.gameStage.replaceChildren();
      this.removeFeed(GAME_FEED_ID);
      this.stageChoice = null;
      return;
    }
    if (this.gameStage.firstElementChild !== el) this.gameStage.replaceChildren(el);
    const feed = this.feeds.get(GAME_FEED_ID);
    if (feed) {
      this.setLabel(feed, label);
    } else {
      this.addGameTile(label);
      this.stageChoice = null; // o jogo que começa vai para o palco
    }
    this.render();
  }

  /** Selo na miniatura do jogo (ex: "sua vez"); null tira. */
  setGameBadge(text: string | null): void {
    const badge = this.feeds.get(GAME_FEED_ID)?.tile.querySelector<HTMLElement>('.gallery-game-badge');
    if (!badge) return;
    badge.textContent = text ?? '';
    badge.hidden = !text;
  }

  /** Escolhe o que aparece no palco enquanto há jogo (null = o jogo). Sem jogo não faz nada. */
  focus(id: string | null): void {
    this.stageChoice = id;
    this.render();
  }

  get hasGame(): boolean {
    return this.feeds.has(GAME_FEED_ID);
  }

  /** O palco não tem nada para mostrar (sem imagem, sem câmera, sem jogo)? */
  get stageIsEmpty(): boolean {
    // só depois que a transmissão existe: antes disso quem fala é o "Conectando…"
    const connected = (this.feeds.get(MAIN_FEED_ID)?.stream ?? null) !== null;
    return connected && this.stageFeedId() === MAIN_FEED_ID && !this.mainHasVideo() && !this.feeds.has(GAME_FEED_ID);
  }

  /** O jogo está no palco agora? */
  get gameOnStage(): boolean {
    return this.hasGame && this.stageFeedId() === GAME_FEED_ID;
  }

  /** Etapa 1: a imagem cobre o app/site inteiro (sem tela cheia). */
  pin(id: string): void {
    if (!this.feeds.has(id)) return;
    this.pinnedId = id;
    this.stripPinned = false;
    this.render();
  }

  unpin(): void {
    if (this.pinnedId === null) return;
    this.pinnedId = null;
    if (this.doc.fullscreenElement === this.o.stage) void this.doc.exitFullscreen().catch(() => {});
    this.render();
  }

  /** Etapa 2: tela cheia do sistema (chamar a partir de um clique). */
  toggleFullscreen(): void {
    if (this.doc.fullscreenElement) {
      void this.doc.exitFullscreen().catch(() => {});
      return;
    }
    if (this.o.stage.requestFullscreen) {
      this.o.stage.requestFullscreen().catch((err: unknown) => console.warn('[gallery] tela cheia falhou', err));
      return;
    }
    // iOS Safari só faz tela cheia de <video>
    const video = this.stageFeedId() === MAIN_FEED_ID ? this.o.mainVideo : this.stageVideo;
    (video as HTMLVideoElement & { webkitEnterFullscreen?: () => void }).webkitEnterFullscreen?.();
  }

  toggleStrip(): void {
    if (this.pinnedId === null) this.stripNormal = !this.stripNormal;
    else this.stripPinned = !this.stripPinned;
    this.render();
  }

  /** Remove todas as webcams (ex: conexão caiu). */
  clearCams(): void {
    for (const id of [...this.feeds.keys()]) if (id !== MAIN_FEED_ID) this.removeFeed(id);
  }

  // ---------- interno ----------

  private button(text: string, title: string, onClick: () => void): HTMLButtonElement {
    const btn = this.doc.createElement('button');
    btn.type = 'button';
    btn.textContent = text;
    btn.title = title;
    btn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      onClick();
    });
    return btn;
  }

  private mainHasVideo(): boolean {
    const stream = this.feeds.get(MAIN_FEED_ID)?.stream;
    return this.mainVideoActive && !!stream && stream.getVideoTracks().length > 0;
  }

  /** O que está no palco: o fixado; com jogo, a escolha (padrão o jogo); senão a transmissão; sem vídeo, uma webcam. */
  private stageFeedId(): string {
    if (this.pinnedId !== null) return this.pinnedId;
    if (this.feeds.has(GAME_FEED_ID)) {
      const c = this.stageChoice;
      const valid = c !== null && this.feeds.has(c) && (c !== MAIN_FEED_ID || this.mainHasVideo());
      return valid ? c : GAME_FEED_ID;
    }
    if (this.mainHasVideo()) return MAIN_FEED_ID;
    if (this.feeds.has(HOST_CAM_ID)) return HOST_CAM_ID;
    for (const id of this.feeds.keys()) if (id !== MAIN_FEED_ID) return id;
    return MAIN_FEED_ID;
  }

  private addFeed(id: string, label: string, stream: MediaStream | null, mirrored: boolean): void {
    const tile = this.doc.createElement('div');
    tile.className = 'gallery-tile';
    tile.tabIndex = 0;
    tile.setAttribute('role', 'button');
    tile.classList.toggle('mirrored', mirrored);
    const video = this.doc.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.autoplay = true;
    const labelEl = this.doc.createElement('span');
    labelEl.className = 'gallery-label';
    const pinEl = this.doc.createElement('span');
    pinEl.className = 'gallery-pin';
    pinEl.textContent = '📌';
    tile.append(video, labelEl, pinEl);
    pinEl.addEventListener('click', (ev) => {
      ev.stopPropagation();
      this.pin(id);
    });
    tile.addEventListener('click', () => this.onTileClick(id));
    tile.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        this.onTileClick(id);
      }
    });

    const feed: Feed = { id, label, stream, mirrored, tile, video, labelEl };
    this.feeds.set(id, feed);
    this.setLabel(feed, label);
    // transmissão primeiro, depois as webcams na ordem em que ligaram
    if (id === MAIN_FEED_ID) this.o.strip.prepend(tile);
    else this.o.strip.append(tile);
    if (stream) {
      video.srcObject = stream;
      video.play().catch(() => {});
    }
  }

  /** Miniatura do jogo: um ícone no lugar do vídeo. */
  private addGameTile(label: string): void {
    const tile = this.doc.createElement('div');
    tile.className = 'gallery-tile gallery-game-tile';
    tile.tabIndex = 0;
    tile.setAttribute('role', 'button');
    const icon = this.doc.createElement('span');
    icon.className = 'gallery-game-icon';
    icon.textContent = '🎮';
    const labelEl = this.doc.createElement('span');
    labelEl.className = 'gallery-label';
    const badge = this.doc.createElement('span');
    badge.className = 'gallery-game-badge';
    badge.hidden = true;
    const pinEl = this.doc.createElement('span');
    pinEl.className = 'gallery-pin';
    pinEl.textContent = '📌';
    pinEl.addEventListener('click', (ev) => {
      ev.stopPropagation();
      this.pin(GAME_FEED_ID);
    });
    tile.append(icon, labelEl, badge, pinEl);
    tile.addEventListener('click', () => this.onTileClick(GAME_FEED_ID));
    tile.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        this.onTileClick(GAME_FEED_ID);
      }
    });
    const feed: Feed = {
      id: GAME_FEED_ID,
      label,
      stream: null,
      mirrored: false,
      tile,
      video: this.doc.createElement('video'),
      labelEl,
    };
    this.feeds.set(GAME_FEED_ID, feed);
    this.setLabel(feed, label);
    // o jogo vem logo depois da transmissão
    const main = this.feeds.get(MAIN_FEED_ID)?.tile;
    if (main?.nextSibling) this.o.strip.insertBefore(tile, main.nextSibling);
    else this.o.strip.append(tile);
  }

  /** Com jogo na sala, clicar numa miniatura troca o que está no palco; sem jogo, fixa. */
  private onTileClick(id: string): void {
    if (this.feeds.has(GAME_FEED_ID) && this.pinnedId === null) {
      this.stageChoice = id === GAME_FEED_ID ? null : id;
      this.render();
    } else {
      this.pin(id);
    }
  }

  private removeFeed(id: string): void {
    const feed = this.feeds.get(id);
    if (!feed) return;
    feed.video.srcObject = null;
    feed.tile.remove();
    this.feeds.delete(id);
    // a webcam fixada desligou: desafixa
    if (this.pinnedId === id) this.unpin();
    if (this.stageChoice === id) this.stageChoice = null;
    this.render();
  }

  private setLabel(feed: Feed, label: string): void {
    feed.label = label;
    feed.labelEl.textContent = label;
    feed.tile.title = this.feeds.has(GAME_FEED_ID)
      ? `${label} — clique para ver no palco`
      : `${label} — clique para fixar`;
  }

  private render(): void {
    const onStage = this.stageFeedId();
    const stageFeed = this.feeds.get(onStage);
    const gameOnStage = onStage === GAME_FEED_ID && stageFeed !== undefined;
    const camOnStage = onStage !== MAIN_FEED_ID && !gameOnStage && stageFeed !== undefined;

    // palco: webcam por cima do vídeo principal (que continua tocando o som)
    if (camOnStage) {
      if (this.stageVideo.srcObject !== stageFeed.stream) {
        this.stageVideo.srcObject = stageFeed.stream;
        this.stageVideo.play().catch(() => {});
      }
      this.stageVideo.classList.toggle('mirrored', stageFeed.mirrored);
    } else if (this.stageVideo.srcObject) {
      this.stageVideo.srcObject = null;
    }
    this.stageVideo.hidden = !camOnStage;
    this.o.mainVideo.classList.toggle('gallery-behind', camOnStage || gameOnStage);
    this.gameStage.hidden = !gameOnStage;
    this.emptyEl.hidden = !this.stageIsEmpty;

    // faixa
    let visibleTiles = 0;
    const mainHasVideo = this.mainHasVideo();
    for (const feed of this.feeds.values()) {
      const visible = feed.id !== onStage && (feed.id !== MAIN_FEED_ID || mainHasVideo);
      feed.tile.hidden = !visible;
      if (visible) visibleTiles++;
    }
    const wanted = this.pinnedId === null ? this.stripNormal : this.stripPinned;
    this.o.strip.hidden = !wanted || visibleTiles === 0;
    // o painel do jogo desvia da faixa
    this.gameStage.classList.toggle('has-strip', !this.o.strip.hidden);

    // modo fixado: cobre tudo + barra
    const pinned = this.pinnedId !== null;
    this.o.stage.classList.toggle('gallery-cover', pinned);
    this.pinBar.hidden = !pinned;
    if (pinned && stageFeed) this.pinLabel.textContent = `📌 ${stageFeed.label}`;
    const fullscreen = this.doc.fullscreenElement === this.o.stage;
    this.fullscreenBtn.textContent = fullscreen ? '⛶ Sair da tela cheia' : '⛶ Tela cheia';

    this.o.onChange?.();
  }
}
