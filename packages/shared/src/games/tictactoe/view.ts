// Jogo da Velha: desenha o tabuleiro (DOM puro) e captura cliques e teclado.
//
// - Casa livre na sua vez mostra o símbolo em transparência no hover.
// - Fora da sua vez (ou sem ser jogador, ou depois do fim) as casas ficam desabilitadas
//   (aria-disabled, para o teclado e leitores de tela ainda navegarem).
// - Teclado: setas movem o foco, Enter/Espaço marca, e as teclas do teclado numérico
//   (7 8 9 / 4 5 6 / 1 2 3) mapeiam as casas pela posição.

import type { GameDefinition, GameView, GameViewContext } from '../types';
import { ticTacToeRules, type TicTacToeMove, type TicTacToeState } from './logic';

const SVG_NS = 'http://www.w3.org/2000/svg';

/** Teclado numérico → casa (pela posição física das teclas). */
const NUMPAD_CELL: Record<string, number> = {
  Numpad7: 0,
  Numpad8: 1,
  Numpad9: 2,
  Numpad4: 3,
  Numpad5: 4,
  Numpad6: 5,
  Numpad1: 6,
  Numpad2: 7,
  Numpad3: 8,
};

function cellLabel(i: number, mark: string | null): string {
  const row = Math.floor(i / 3) + 1;
  const col = (i % 3) + 1;
  return `Linha ${row}, coluna ${col}: ${mark ?? 'vazia'}`;
}

export function createTicTacToeView(
  el: HTMLElement,
  ctx: GameViewContext<TicTacToeMove>,
): GameView<TicTacToeState> {
  const doc = el.ownerDocument;
  el.classList.add('ttt');

  const grid = doc.createElement('div');
  grid.className = 'ttt-grid';
  grid.setAttribute('role', 'grid');
  grid.setAttribute('aria-label', 'Tabuleiro do Jogo da Velha');

  const cells: HTMLButtonElement[] = [];
  for (let i = 0; i < 9; i++) {
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = 'ttt-cell';
    btn.dataset['cell'] = String(i);
    btn.tabIndex = i === 4 ? 0 : -1;
    btn.setAttribute('role', 'gridcell');
    btn.setAttribute('aria-label', cellLabel(i, null));
    cells.push(btn);
    grid.append(btn);
  }

  // risco da linha vencedora (coordenadas em unidades de casa: viewBox 0 0 3 3)
  const svg = doc.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', 'ttt-win-line');
  svg.setAttribute('viewBox', '0 0 3 3');
  svg.setAttribute('aria-hidden', 'true');
  svg.style.display = 'none';
  const line = doc.createElementNS(SVG_NS, 'line');
  line.setAttribute('pathLength', '1');
  svg.append(line);
  grid.append(svg);
  el.append(grid);

  let state: TicTacToeState | null = null;
  let focused = 4;

  const canPlay = (): boolean =>
    state !== null && !state.result && state.turn === ctx.me && state.marks[ctx.me] !== undefined;

  function focusCell(i: number): void {
    focused = Math.max(0, Math.min(8, i));
    cells.forEach((c, idx) => (c.tabIndex = idx === focused ? 0 : -1));
    cells[focused]!.focus();
  }

  function tryPlay(i: number): void {
    if (!state || !canPlay() || state.board[i] !== null) return;
    ctx.sendMove({ cell: i });
  }

  const onClick = (ev: Event): void => {
    const target = (ev.target as HTMLElement).closest<HTMLElement>('.ttt-cell');
    if (!target) return;
    const i = Number(target.dataset['cell']);
    focused = i;
    tryPlay(i);
  };

  const onKeyDown = (ev: KeyboardEvent): void => {
    const target = (ev.target as HTMLElement).closest<HTMLElement>('.ttt-cell');
    const current = target ? Number(target.dataset['cell']) : focused;
    const numpad = NUMPAD_CELL[ev.code];
    if (numpad !== undefined) {
      ev.preventDefault();
      focusCell(numpad);
      tryPlay(numpad);
      return;
    }
    let next: number | null = null;
    switch (ev.key) {
      case 'ArrowLeft':
        next = current % 3 === 0 ? current : current - 1;
        break;
      case 'ArrowRight':
        next = current % 3 === 2 ? current : current + 1;
        break;
      case 'ArrowUp':
        next = current < 3 ? current : current - 3;
        break;
      case 'ArrowDown':
        next = current > 5 ? current : current + 3;
        break;
      case 'Home':
        next = 0;
        break;
      case 'End':
        next = 8;
        break;
    }
    if (next !== null) {
      ev.preventDefault();
      focusCell(next);
    }
    // Enter/Espaço: o próprio botão dispara o click
  };

  grid.addEventListener('click', onClick);
  grid.addEventListener('keydown', onKeyDown);

  return {
    update(next, lastMove) {
      state = next;
      const mine = next.marks[ctx.me];
      const playable = canPlay();
      const lastCell = lastMoveCell(lastMove);
      const winSet = new Set(next.winLine ?? []);

      next.board.forEach((mark, i) => {
        const btn = cells[i]!;
        btn.textContent = mark ?? '';
        btn.classList.toggle('x', mark === 'X');
        btn.classList.toggle('o', mark === 'O');
        btn.classList.toggle('last', i === lastCell);
        btn.classList.toggle('win', winSet.has(i));
        const enabled = playable && mark === null;
        btn.setAttribute('aria-disabled', enabled ? 'false' : 'true');
        btn.classList.toggle('disabled', !enabled);
        // símbolo fantasma no hover
        if (enabled && mine) btn.dataset['ghost'] = mine;
        else delete btn.dataset['ghost'];
        btn.setAttribute('aria-label', cellLabel(i, mark));
      });

      grid.classList.toggle('over', next.result !== null);
      if (next.winLine) {
        const [a, , c] = next.winLine;
        // do centro da primeira casa ao centro da última, esticando um pouco para fora
        const ax = (a % 3) + 0.5;
        const ay = Math.floor(a / 3) + 0.5;
        const cx = (c % 3) + 0.5;
        const cy = Math.floor(c / 3) + 0.5;
        const dx = (cx - ax) * 0.18;
        const dy = (cy - ay) * 0.18;
        line.setAttribute('x1', String(ax - dx));
        line.setAttribute('y1', String(ay - dy));
        line.setAttribute('x2', String(cx + dx));
        line.setAttribute('y2', String(cy + dy));
        svg.style.display = '';
        // reinicia a animação do risco
        svg.classList.remove('draw');
        void svg.getBoundingClientRect();
        svg.classList.add('draw');
      } else {
        svg.style.display = 'none';
        svg.classList.remove('draw');
      }
    },

    destroy() {
      grid.removeEventListener('click', onClick);
      grid.removeEventListener('keydown', onKeyDown);
      el.classList.remove('ttt');
      el.replaceChildren();
    },
  };
}

function lastMoveCell(lastMove: unknown): number | null {
  if (!lastMove || typeof lastMove !== 'object') return null;
  const move = (lastMove as { move?: unknown }).move;
  const cell = move && typeof move === 'object' ? (move as { cell?: unknown }).cell : undefined;
  return typeof cell === 'number' ? cell : null;
}

export const ticTacToe: GameDefinition<TicTacToeState, TicTacToeMove> = {
  ...ticTacToeRules,
  createView: createTicTacToeView,
};
