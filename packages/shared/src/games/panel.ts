// GameUI: o que é comum a todo jogo, no app e no site.
//
// - Painel da partida (vai para o palco da galeria): título, jogadores (nome/cor/placar),
//   de quem é a vez, resultado, Revanche e Sair. O tabuleiro de cada jogo é um GameView.
// - Menu 🎮 Jogos: o host escolhe jogo e adversários; o espectador pede para jogar.
// - Cartões: convite recebido (Aceitar/Recusar) e, no host, pedidos de espectadores.
//
// Só DOM e CSS. Quem fala com a rede é o GameClient (e, no host, os HostControls).

import './games.css';
import type { Gallery } from '../gallery';
import type { ClientGame, ClientInvite, GameClient } from './client';
import { GAME_DEFINITIONS } from './definitions';
import type { GameRequest, SessionSnapshot } from './session';
import type { GameDefinition, GameView, PlayerId } from './types';

/** Cores dos jogadores (por posição); funcionam no tema escuro. */
export const PLAYER_COLORS = ['#e8b04a', '#5aa9e6', '#7bd389', '#e5737b'] as const;

export interface HostControls {
  /** Espectadores conectados e aceitos (id de jogador + nome), para convidar. */
  viewers(): { id: PlayerId; name: string }[];
  openInvite(gameId: string, ids: PlayerId[]): { ok: true } | { error: string };
  acceptRequest(from: PlayerId): { ok: true } | { error: string };
  declineRequest(from: PlayerId): void;
  /** Cancela o convite em andamento. */
  cancelInvite(): void;
}

export interface GameUIOptions {
  client: GameClient;
  gallery: Gallery;
  /** Onde ficam menu, cartões e avisos: dentro do palco, para aparecerem também em tela cheia. */
  layer: HTMLElement;
  /** Presente só no host. */
  host?: HostControls;
  definitions?: readonly GameDefinition<any, any>[];
}

export type StatusTone = 'info' | 'turn' | 'win' | 'lose' | 'draw' | 'wait';

/** O texto de status da partida (puro, para teste). */
export function statusOf(g: ClientGame, me: PlayerId | null): { text: string; tone: StatusTone } {
  const nameOf = (id: PlayerId): string => g.players.find((p) => p.id === id)?.name ?? 'Jogador';
  if (g.paused) {
    const names = g.away.map(nameOf).join(', ');
    return { text: `Esperando ${names || 'um jogador'} voltar…`, tone: 'wait' };
  }
  if (g.result) {
    if (g.result.kind === 'draw') return { text: 'Empate.', tone: 'draw' };
    const winners = g.result.winners;
    if (me !== null && winners.includes(me)) return { text: 'Você venceu! 🎉', tone: 'win' };
    const who = winners.map(nameOf).join(' e ');
    return { text: `${who} venceu${g.isPlayer ? '.' : '!'}`, tone: g.isPlayer ? 'lose' : 'info' };
  }
  const turn = g.rules.currentPlayer?.(g.state) ?? null;
  const prefix = g.isPlayer ? '' : 'Assistindo · ';
  if (turn === null) return { text: g.isPlayer ? '' : 'Assistindo', tone: 'info' };
  if (turn === me) return { text: 'Sua vez', tone: 'turn' };
  return { text: `${prefix}Vez de ${nameOf(turn)}`, tone: 'info' };
}

export class GameUI {
  private readonly client: GameClient;
  private readonly gallery: Gallery;
  private readonly layer: HTMLElement;
  private readonly host: HostControls | undefined;
  private readonly defs: readonly GameDefinition<any, any>[];
  private readonly doc: Document;

  private readonly cards: HTMLElement;
  private readonly noticeEl: HTMLElement;
  private menu: HTMLElement | null = null;
  private menuChoice: { gameId: string | null; guests: Set<PlayerId> } = { gameId: null, guests: new Set() };

  private panel: HTMLElement | null = null;
  private boardEl: HTMLElement | null = null;
  private view: GameView<any> | null = null;
  private current: ClientGame | null = null;
  private invite: ClientInvite | null = null;
  private requests: GameRequest[] = [];
  private phase: SessionSnapshot | null = null;
  private noticeTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(o: GameUIOptions) {
    this.client = o.client;
    this.gallery = o.gallery;
    this.layer = o.layer;
    this.host = o.host;
    this.defs = o.definitions ?? GAME_DEFINITIONS;
    this.doc = o.layer.ownerDocument;

    this.cards = this.doc.createElement('div');
    this.cards.className = 'game-cards';
    this.noticeEl = this.doc.createElement('div');
    this.noticeEl.className = 'game-notice';
    this.noticeEl.hidden = true;
    this.noticeEl.setAttribute('role', 'status');
    this.layer.append(this.cards, this.noticeEl);
  }

  // ---------- alimentado pelos eventos ----------

  onGame(g: ClientGame | null): void {
    const previous = this.current;
    this.current = g;
    if (!g) {
      this.teardownPanel();
      this.gallery.setGame(null);
      this.gallery.setGameBadge(null);
      this.renderMenu();
      return;
    }
    const def = this.defs.find((d) => d.id === g.gameId);
    if (!def) return;
    const isNew = !previous || previous.sessionId !== g.sessionId;
    if (isNew || !this.panel) {
      this.buildPanel(g, def);
      // quem joga vê o jogo: sai de um fixado que o esconderia
      if (g.isPlayer && this.gallery.pinned !== null) this.gallery.unpin();
      this.closeMenu();
    }
    this.updatePanel(g);
    this.renderMenu();
  }

  onInvite(invite: ClientInvite | null): void {
    this.invite = invite;
    this.renderCards();
  }

  /** Aviso curto (jogada inválida, pedido recusado, partida encerrada…). */
  onNotice(text: string): void {
    if (!text) return;
    this.noticeEl.textContent = text;
    this.noticeEl.hidden = false;
    if (this.noticeTimer) clearTimeout(this.noticeTimer);
    this.noticeTimer = setTimeout(() => (this.noticeEl.hidden = true), 4000);
  }

  /** Host: pedidos de espectadores para jogar. */
  setRequests(requests: GameRequest[]): void {
    this.requests = requests;
    this.renderCards();
  }

  /** Host: fase da sessão (convidando / jogando). */
  setPhase(snapshot: SessionSnapshot): void {
    this.phase = snapshot;
    this.renderMenu();
  }

  destroy(): void {
    this.teardownPanel();
    this.gallery.setGame(null);
    this.closeMenu();
    this.cards.remove();
    this.noticeEl.remove();
    if (this.noticeTimer) clearTimeout(this.noticeTimer);
  }

  // ---------- menu ----------

  get menuOpen(): boolean {
    return this.menu !== null;
  }

  toggleMenu(): void {
    if (this.menu) this.closeMenu();
    else this.openMenu();
  }

  openMenu(): void {
    if (this.menu) return;
    const menu = this.doc.createElement('div');
    menu.className = 'game-menu';
    menu.setAttribute('role', 'dialog');
    menu.setAttribute('aria-label', 'Jogos');
    menu.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape') {
        ev.stopPropagation();
        this.closeMenu();
      } else {
        ev.stopPropagation(); // atalhos da página (F, M, C…) não valem aqui
      }
    });
    // clicar fora fecha
    menu.addEventListener('click', (ev) => {
      if (ev.target === menu) this.closeMenu();
    });
    this.layer.append(menu);
    this.menu = menu;
    this.renderMenu();
    menu.querySelector<HTMLElement>('button, input')?.focus();
  }

  closeMenu(): void {
    this.menu?.remove();
    this.menu = null;
  }

  private renderMenu(): void {
    const menu = this.menu;
    if (!menu) return;
    const el = this.el.bind(this);
    const card = el('div', { className: 'game-menu-card' });
    const head = el('div', { className: 'game-menu-head' }, [
      el('strong', { textContent: '🎮 Jogos' }),
      this.btn('✕', 'Fechar', () => this.closeMenu(), 'ghost'),
    ]);
    card.append(head);

    const g = this.current;
    if (g) {
      card.append(el('p', { className: 'game-menu-note', textContent: `Em andamento: ${g.rules.icon} ${g.rules.name}.` }));
      if (g.isPlayer) card.append(this.btn('Sair da partida', 'Encerra a partida para todos', () => this.client.leave(), 'danger'));
      else card.append(el('p', { className: 'game-menu-note muted', textContent: 'Você está assistindo.' }));
    } else if (this.host) {
      this.renderHostMenu(card);
    } else {
      this.renderViewerMenu(card);
    }
    menu.replaceChildren(card);
  }

  private renderViewerMenu(card: HTMLElement): void {
    const requesting = this.client.requesting;
    if (requesting) card.append(this.el('p', { className: 'game-menu-note', textContent: 'Pedido enviado. Esperando o host aceitar…' }));
    else card.append(this.el('p', { className: 'game-menu-note muted', textContent: 'Peça para jogar com quem está transmitindo.' }));
    const list = this.el('div', { className: 'game-list' });
    for (const def of this.defs) {
      const b = this.btn(`${def.icon} ${def.name}`, `Pedir para jogar ${def.name}`, () => {
        this.client.request(def.id);
        this.renderMenu();
      });
      b.disabled = requesting !== null;
      list.append(b);
    }
    card.append(list);
  }

  private renderHostMenu(card: HTMLElement): void {
    const host = this.host!;
    const inviting = this.phase?.phase === 'inviting';
    if (inviting) {
      const waiting = this.phase!.pending.map((id) => host.viewers().find((v) => v.id === id)?.name ?? 'convidado');
      card.append(this.el('p', { className: 'game-menu-note', textContent: `Esperando ${waiting.join(', ') || 'a resposta'}…` }));
      card.append(this.btn('Cancelar convite', 'Cancelar', () => host.cancelInvite(), 'danger'));
      return;
    }

    const viewers = host.viewers();
    if (!viewers.length) {
      card.append(this.el('p', { className: 'game-menu-note muted', textContent: 'Ninguém na sala para jogar ainda.' }));
      return;
    }
    // escolha padrão: o primeiro jogo; com um espectador só, ele já vem marcado
    const choice = this.menuChoice;
    if (!choice.gameId || !this.defs.some((d) => d.id === choice.gameId)) choice.gameId = this.defs[0]?.id ?? null;
    for (const id of [...choice.guests]) if (!viewers.some((v) => v.id === id)) choice.guests.delete(id);
    if (viewers.length === 1) choice.guests = new Set([viewers[0]!.id]);

    const def = this.defs.find((d) => d.id === choice.gameId);
    const single = !def || def.maxPlayers - 1 <= 1; // jogo de 2: escolhe um adversário

    const games = this.el('div', { className: 'game-list' });
    for (const d of this.defs) {
      const b = this.btn(`${d.icon} ${d.name}`, d.name, () => {
        choice.gameId = d.id;
        choice.guests.clear();
        this.renderMenu();
      });
      b.setAttribute('aria-pressed', String(d.id === choice.gameId));
      b.classList.toggle('selected', d.id === choice.gameId);
      games.append(b);
    }
    card.append(games);

    card.append(this.el('p', { className: 'game-menu-note', textContent: single ? 'Jogar com:' : 'Jogar com (um ou mais):' }));
    const who = this.el('div', { className: 'game-guests' });
    for (const v of viewers) {
      const input = this.el('input', { type: single ? 'radio' : 'checkbox', name: 'game-guest', checked: choice.guests.has(v.id) });
      input.addEventListener('change', () => {
        if (single) choice.guests = new Set([v.id]);
        else if (input.checked) choice.guests.add(v.id);
        else choice.guests.delete(v.id);
        this.renderMenu();
      });
      who.append(this.el('label', { className: 'game-guest' }, [input, v.name]));
    }
    card.append(who);

    const error = this.el('p', { className: 'game-menu-error', textContent: '' });
    const go = this.btn('Convidar', 'Enviar o convite', () => {
      if (!choice.gameId) return;
      const r = host.openInvite(choice.gameId, [...choice.guests]);
      if ('error' in r) error.textContent = r.error;
      else this.closeMenu();
    }, 'primary');
    go.disabled = choice.guests.size === 0;
    card.append(error, go);
  }

  // ---------- cartões: convite e pedidos ----------

  private renderCards(): void {
    const items: HTMLElement[] = [];
    const nameOf = (gameId: string): string => {
      const d = this.defs.find((x) => x.id === gameId);
      return d ? `${d.icon} ${d.name}` : gameId;
    };
    if (this.invite) {
      const inv = this.invite;
      items.push(
        this.card(`${inv.from} chamou você para ${nameOf(inv.gameId)}`, [
          this.btn('Aceitar', 'Aceitar o convite', () => this.client.answer(true), 'primary'),
          this.btn('Recusar', 'Recusar o convite', () => this.client.answer(false)),
        ]),
      );
    }
    if (this.host) {
      const host = this.host;
      for (const r of this.requests) {
        items.push(
          this.card(`${r.name} quer jogar ${nameOf(r.gameId)}`, [
            this.btn('Aceitar', 'Aceitar o pedido', () => {
              const res = host.acceptRequest(r.from);
              if ('error' in res) this.onNotice(res.error);
            }, 'primary'),
            this.btn('Recusar', 'Recusar o pedido', () => host.declineRequest(r.from)),
          ]),
        );
      }
    }
    this.cards.replaceChildren(...items);
  }

  private card(text: string, actions: HTMLElement[]): HTMLElement {
    return this.el('div', { className: 'game-card', role: 'alert' }, [
      this.el('span', { className: 'game-card-text', textContent: text }),
      this.el('span', { className: 'game-card-actions' }, actions),
    ]);
  }

  // ---------- painel da partida ----------

  private buildPanel(g: ClientGame, def: GameDefinition<any, any>): void {
    this.teardownPanel();
    const panel = this.el('div', { className: 'game-panel' });
    panel.addEventListener('keydown', (ev) => {
      // atalhos da página (F, M, C, Enter = chat…) não valem dentro do jogo; Esc passa (desafixar)
      if (ev.key !== 'Escape') ev.stopPropagation();
    });
    panel.append(
      this.el('div', { className: 'game-head' }),
      this.el('div', { className: 'game-players' }),
      this.el('div', { className: 'game-status', role: 'status' }),
      this.el('div', { className: 'game-board' }),
      this.el('div', { className: 'game-actions' }),
    );
    this.panel = panel;
    this.boardEl = panel.querySelector<HTMLElement>('.game-board');
    this.view = def.createView(this.boardEl!, {
      me: this.client.myId ?? '',
      players: g.players,
      sendMove: (move) => {
        this.client.move(move);
      },
    });
    this.gallery.setGame(panel, `${def.icon} ${def.name}`);
  }

  private updatePanel(g: ClientGame): void {
    const panel = this.panel;
    if (!panel) return;
    const me = this.client.myId;

    // título
    const head = panel.querySelector<HTMLElement>('.game-head')!;
    head.replaceChildren(
      this.el('span', { className: 'game-title', textContent: `${g.rules.icon} ${g.rules.name}` }),
      this.el('span', { className: 'game-round', textContent: `Rodada ${g.round + 1}` }),
    );

    // jogadores: cor, nome, placar, quem está na vez
    const turn = g.result || g.paused ? null : (g.rules.currentPlayer?.(g.state) ?? null);
    const players = panel.querySelector<HTMLElement>('.game-players')!;
    players.replaceChildren(
      ...g.players.map((p, i) => {
        const away = g.away.includes(p.id);
        const chip = this.el('div', { className: 'game-player' }, [
          this.el('span', { className: 'game-dot' }),
          this.el('span', { className: 'game-player-name', textContent: p.id === me ? `${p.name} (você)` : p.name }),
          this.el('span', { className: 'game-score', textContent: String(g.score.wins[p.id] ?? 0) }),
        ]);
        chip.style.setProperty('--player-color', PLAYER_COLORS[i % PLAYER_COLORS.length]!);
        chip.classList.toggle('turn', p.id === turn);
        chip.classList.toggle('away', away);
        return chip;
      }),
    );
    if (g.score.draws > 0) {
      players.append(this.el('div', { className: 'game-draws', textContent: `Empates: ${g.score.draws}` }));
    }

    // status
    const status = statusOf(g, me);
    const statusEl = panel.querySelector<HTMLElement>('.game-status')!;
    statusEl.textContent = status.text;
    statusEl.dataset['tone'] = status.tone;

    // tabuleiro
    panel.classList.toggle('is-paused', g.paused);
    panel.classList.toggle('is-spectator', !g.isPlayer);
    this.view?.update(g.state, g.lastMove);

    // ações
    const actions = panel.querySelector<HTMLElement>('.game-actions')!;
    const buttons: HTMLElement[] = [];
    if (g.isPlayer) {
      if (g.result) {
        const asked = me !== null && g.rematch.includes(me);
        const rematch = this.btn(
          asked ? `Aguardando os outros… (${g.rematch.length}/${g.players.length})` : g.rematch.length ? `Revanche (${g.rematch.length}/${g.players.length})` : 'Revanche',
          'Pedir revanche',
          () => this.client.rematch(),
          'primary',
        );
        rematch.disabled = asked || g.paused;
        buttons.push(rematch);
      }
      buttons.push(this.btn('Sair', 'Sair e encerrar a partida', () => this.client.leave()));
    } else if (this.gallery.hasGame) {
      buttons.push(this.btn('Ver a transmissão', 'Voltar para a transmissão', () => this.gallery.focus('main')));
    }
    actions.replaceChildren(...buttons);

    // selo "sua vez" na miniatura (quando o jogo está na faixa)
    const myTurn = g.isPlayer && !g.result && !g.paused && turn === me;
    this.gallery.setGameBadge(myTurn ? 'sua vez' : null);
  }

  private teardownPanel(): void {
    this.view?.destroy();
    this.view = null;
    this.panel?.remove();
    this.panel = null;
    this.boardEl = null;
  }

  // ---------- helpers de DOM ----------

  private el<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    props: Partial<HTMLElementTagNameMap[K]> = {},
    children: (Node | string)[] = [],
  ): HTMLElementTagNameMap[K] {
    const node = Object.assign(this.doc.createElement(tag), props);
    node.append(...children);
    return node;
  }

  private btn(text: string, title: string, onClick: () => void, kind: 'primary' | 'danger' | 'ghost' | '' = ''): HTMLButtonElement {
    const b = this.el('button', { type: 'button', textContent: text, title });
    if (kind) b.classList.add(kind);
    b.addEventListener('click', (ev) => {
      ev.stopPropagation();
      onClick();
    });
    return b;
  }
}

