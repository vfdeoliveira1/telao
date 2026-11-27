// Componente de chat (lista + campo), usado no site, no app e na janela flutuante.
// Texto sempre via textContent: nada de HTML vindo do outro lado.

import './chat.css';
import { MAX_CHAT_LENGTH } from './protocol';

export interface ChatEntry {
  from: string;
  text: string;
  /** mensagem minha (alinha à direita) */
  self?: boolean;
  /** aviso do sistema ("Fulano entrou") */
  system?: boolean;
  time?: number;
}

export interface ChatViewOptions {
  onSend(text: string): void;
  placeholder?: string;
  /** quantas mensagens manter na tela */
  maxMessages?: number;
}

export class ChatView {
  private readonly doc: Document;
  private readonly list: HTMLElement;
  private readonly form: HTMLFormElement;
  readonly input: HTMLInputElement;
  private readonly sendBtn: HTMLButtonElement;
  private readonly empty: HTMLElement;

  constructor(
    container: HTMLElement,
    private readonly o: ChatViewOptions,
  ) {
    this.doc = container.ownerDocument;
    container.classList.add('chat');

    this.list = this.doc.createElement('div');
    this.list.className = 'chat-list';
    this.list.setAttribute('aria-live', 'polite');
    this.empty = this.doc.createElement('p');
    this.empty.className = 'chat-empty';
    this.empty.textContent = 'Nenhuma mensagem ainda.';
    this.list.append(this.empty);

    this.form = this.doc.createElement('form');
    this.form.className = 'chat-form';
    this.input = this.doc.createElement('input');
    this.input.maxLength = MAX_CHAT_LENGTH;
    this.input.placeholder = o.placeholder ?? 'Mensagem…';
    this.input.autocomplete = 'off';
    this.input.setAttribute('aria-label', 'Mensagem');
    this.sendBtn = this.doc.createElement('button');
    this.sendBtn.type = 'submit';
    this.sendBtn.textContent = 'Enviar';
    this.form.append(this.input, this.sendBtn);

    this.form.addEventListener('submit', (ev) => {
      ev.preventDefault();
      const text = this.input.value.trim();
      if (!text) return;
      this.input.value = '';
      this.o.onSend(text);
    });
    // atalhos da página (F, M, C, Esc…) não valem enquanto digita
    this.input.addEventListener('keydown', (ev) => {
      ev.stopPropagation();
      if (ev.key === 'Escape') this.input.blur();
    });

    container.append(this.list, this.form);
  }

  add(entry: ChatEntry): void {
    this.empty.remove();
    const nearBottom = this.list.scrollHeight - this.list.scrollTop - this.list.clientHeight < 40;
    const row = this.doc.createElement('div');
    row.className = 'chat-msg';
    row.classList.toggle('self', !!entry.self);
    row.classList.toggle('system', !!entry.system);
    if (!entry.system) {
      const name = this.doc.createElement('span');
      name.className = 'chat-from';
      name.textContent = entry.self ? 'Você' : entry.from;
      row.append(name);
    }
    const text = this.doc.createElement('span');
    text.className = 'chat-text';
    text.textContent = entry.text;
    row.append(text);
    const time = new Date(entry.time ?? Date.now());
    row.title = time.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
    this.list.append(row);

    const max = this.o.maxMessages ?? 200;
    while (this.list.childElementCount > max) this.list.firstElementChild?.remove();
    if (nearBottom || entry.self) this.list.scrollTop = this.list.scrollHeight;
  }

  setEnabled(enabled: boolean, placeholder?: string): void {
    this.input.disabled = !enabled;
    this.sendBtn.disabled = !enabled;
    this.input.placeholder = placeholder ?? this.o.placeholder ?? 'Mensagem…';
  }

  focus(): void {
    this.input.focus();
  }
}
