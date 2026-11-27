// Janela flutuante de câmeras: pequena, sempre por cima (o main deixa por cima até do
// player em tela cheia). É um about:blank aberto com window.open: mesma origem, então
// este renderer monta o DOM dela direto e os MediaStreams funcionam sem cópia.
// A captura de janela não pega janelas sobrepostas, então ela não aparece na transmissão.

import { ChatView, type ChatEntry } from '@telao/shared';

const LOG = '[capture]';
export const FLOATING_WINDOW_NAME = 'telao-cams';
const CHAT_HISTORY = 100;

interface Feed {
  label: string;
  stream: MediaStream;
  mirrored: boolean;
}

export interface FloatingOptions {
  onOpenChange(open: boolean): void;
  /** mensagem digitada no chat da janela flutuante */
  onChatSend(text: string): void;
}

export class FloatingCams {
  private win: Window | null = null;
  private grid: HTMLElement | null = null;
  private chat: ChatView | null = null;
  private readonly feeds = new Map<string, Feed>();
  /** histórico para mostrar ao (re)abrir a janela */
  private readonly history: ChatEntry[] = [];
  private chatEnabled = false;

  constructor(private readonly o: FloatingOptions) {}

  get isOpen(): boolean {
    return this.win !== null && !this.win.closed;
  }

  toggle(): void {
    if (this.isOpen) this.close();
    else this.open();
  }

  open(): void {
    if (this.isOpen) {
      this.win!.focus();
      return;
    }
    const win = window.open('about:blank', FLOATING_WINDOW_NAME, 'width=300,height=560');
    if (!win) {
      console.warn(LOG, 'janela flutuante bloqueada');
      return;
    }
    this.win = win;
    const doc = win.document;
    doc.title = 'Telão — câmeras';
    doc.documentElement.lang = 'pt-BR';
    doc.head.append(this.copyStyles(doc));
    doc.body.className = 'float-body';
    this.grid = doc.createElement('div');
    this.grid.className = 'float-grid';
    const chatBox = doc.createElement('div');
    chatBox.className = 'float-chat';
    doc.body.append(this.grid, chatBox);
    this.chat = new ChatView(chatBox, { onSend: (text) => this.o.onChatSend(text), maxMessages: CHAT_HISTORY });
    for (const entry of this.history) this.chat.add(entry);
    this.applyChatEnabled();
    win.addEventListener('pagehide', () => {
      if (this.win !== win) return;
      this.win = null;
      this.grid = null;
      this.chat = null;
      this.o.onOpenChange(false);
    });
    this.render();
    this.o.onOpenChange(true);
  }

  close(): void {
    const win = this.win;
    this.win = null;
    this.grid = null;
    this.chat = null;
    win?.close();
    this.o.onOpenChange(false);
  }

  addChat(entry: ChatEntry): void {
    this.history.push(entry);
    if (this.history.length > CHAT_HISTORY) this.history.shift();
    if (this.isOpen) this.chat?.add(entry);
  }

  setChatEnabled(enabled: boolean): void {
    this.chatEnabled = enabled;
    this.applyChatEnabled();
  }

  private applyChatEnabled(): void {
    if (this.isOpen) this.chat?.setEnabled(this.chatEnabled, this.chatEnabled ? undefined : 'Inicie a transmissão');
  }

  set(id: string, label: string, stream: MediaStream | null, mirrored = false): void {
    if (stream) this.feeds.set(id, { label, stream, mirrored });
    else this.feeds.delete(id);
    this.render();
  }

  /** Remove todas menos as listadas. */
  retain(ids: Set<string>): void {
    for (const id of [...this.feeds.keys()]) if (!ids.has(id)) this.feeds.delete(id);
    this.render();
  }

  private render(): void {
    const grid = this.grid;
    if (!grid || !this.isOpen) return;
    const doc = grid.ownerDocument;
    grid.replaceChildren();
    if (!this.feeds.size) {
      const empty = doc.createElement('p');
      empty.className = 'float-empty';
      empty.textContent = 'Nenhuma câmera ligada ainda.';
      grid.append(empty);
      return;
    }
    for (const feed of this.feeds.values()) {
      const tile = doc.createElement('div');
      tile.className = 'gallery-tile';
      tile.classList.toggle('mirrored', feed.mirrored);
      const video = doc.createElement('video');
      video.muted = true;
      video.playsInline = true;
      video.autoplay = true;
      video.srcObject = feed.stream;
      const label = doc.createElement('span');
      label.className = 'gallery-label';
      label.textContent = feed.label;
      tile.append(video, label);
      grid.append(tile);
      video.play().catch(() => {});
    }
  }

  /** Copia o CSS deste documento (inclui o da galeria) para a janela nova. */
  private copyStyles(doc: Document): HTMLStyleElement {
    const style = doc.createElement('style');
    const parts: string[] = [];
    for (const sheet of Array.from(document.styleSheets)) {
      try {
        for (const rule of Array.from(sheet.cssRules)) parts.push(rule.cssText);
      } catch {
        // folha de outra origem: ignora
      }
    }
    style.textContent = parts.join('\n');
    return style;
  }
}
