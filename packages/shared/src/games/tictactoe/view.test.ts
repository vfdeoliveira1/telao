// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTicTacToeView } from './view';
import { ticTacToeRules as T, type TicTacToeState } from './logic';
import { isMoveError } from '../types';

const A = 'ana';
const B = 'beto';

function play(cells: number[], round = 0): TicTacToeState {
  let s = T.init([A, B], round);
  for (const cell of cells) {
    const next = T.applyMove(s, s.turn, { cell });
    if (isMoveError(next)) throw new Error(next.error);
    s = next;
  }
  return s;
}

let el: HTMLElement;
beforeEach(() => {
  el = document.createElement('div');
  document.body.append(el);
});
afterEach(() => el.remove());

function setup(me: string) {
  const sendMove = vi.fn();
  const view = createTicTacToeView(el, { me, players: [{ id: A, name: 'Ana' }, { id: B, name: 'Beto' }], sendMove });
  const cells = () => [...el.querySelectorAll<HTMLButtonElement>('.ttt-cell')];
  const cell = (i: number) => cells()[i]!;
  return { view, sendMove, cells, cell };
}

describe('tabuleiro', () => {
  it('desenha 9 casas com as marcas do estado', () => {
    const { view, cells } = setup(A);
    view.update(play([0, 4, 8]), null);
    expect(cells()).toHaveLength(9);
    expect(cells().map((c) => c.textContent)).toEqual(['X', '', '', '', 'O', '', '', '', 'X']);
    expect(cells()[0]!.classList.contains('x')).toBe(true);
    expect(cells()[4]!.classList.contains('o')).toBe(true);
  });

  it('casas têm rótulo para leitor de tela', () => {
    const { view, cell } = setup(A);
    view.update(play([0]), null);
    expect(cell(0).getAttribute('aria-label')).toBe('Linha 1, coluna 1: X');
    expect(cell(8).getAttribute('aria-label')).toBe('Linha 3, coluna 3: vazia');
  });

  it('destaca a última jogada', () => {
    const { view, cell } = setup(A);
    view.update(play([0, 4]), { by: B, move: { cell: 4 } });
    expect(cell(4).classList.contains('last')).toBe(true);
    expect(cell(0).classList.contains('last')).toBe(false);
  });
});

describe('cliques', () => {
  it('na sua vez, casa livre manda a jogada', () => {
    const { view, cell, sendMove } = setup(A);
    view.update(play([]), null);
    cell(4).click();
    expect(sendMove).toHaveBeenCalledWith({ cell: 4 });
  });

  it('casa ocupada não manda nada', () => {
    const { view, cell, sendMove } = setup(B);
    view.update(play([4]), null); // vez do beto (O), centro já é do ana
    cell(4).click();
    expect(sendMove).not.toHaveBeenCalled();
    cell(0).click();
    expect(sendMove).toHaveBeenCalledWith({ cell: 0 });
  });

  it('fora da sua vez fica tudo desabilitado e não manda', () => {
    const { view, cells, sendMove } = setup(B);
    view.update(play([]), null); // vez do ana
    cells().forEach((c) => {
      expect(c.getAttribute('aria-disabled')).toBe('true');
      expect(c.dataset['ghost']).toBeUndefined();
      c.click();
    });
    expect(sendMove).not.toHaveBeenCalled();
  });

  it('depois do fim não joga mais', () => {
    const { view, cells, sendMove } = setup(A);
    view.update(play([0, 3, 1, 4, 2]), null);
    cells().forEach((c) => c.click());
    expect(sendMove).not.toHaveBeenCalled();
    expect(el.querySelector('.ttt-grid')!.classList.contains('over')).toBe(true);
  });

  it('quem só assiste nunca joga', () => {
    const { view, cells, sendMove } = setup('caio');
    view.update(play([]), null);
    cells().forEach((c) => c.click());
    expect(sendMove).not.toHaveBeenCalled();
  });

  it('símbolo fantasma: só nas casas livres da sua vez, com o seu símbolo', () => {
    const { view, cell } = setup(A);
    view.update(play([0, 4]), null);
    expect(cell(1).dataset['ghost']).toBe('X');
    expect(cell(0).dataset['ghost']).toBeUndefined(); // ocupada
    expect(cell(1).getAttribute('aria-disabled')).toBe('false');
  });
});

describe('teclado', () => {
  const key = (target: HTMLElement, init: KeyboardEventInit) =>
    target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));

  it('setas movem o foco e param nas bordas', () => {
    const { view, cell } = setup(A);
    view.update(play([]), null);
    cell(4).focus();
    key(cell(4), { key: 'ArrowRight' });
    expect(document.activeElement).toBe(cell(5));
    key(cell(5), { key: 'ArrowRight' }); // borda direita
    expect(document.activeElement).toBe(cell(5));
    key(cell(5), { key: 'ArrowUp' });
    expect(document.activeElement).toBe(cell(2));
    key(cell(2), { key: 'ArrowUp' }); // borda de cima
    expect(document.activeElement).toBe(cell(2));
    key(cell(2), { key: 'ArrowLeft' });
    expect(document.activeElement).toBe(cell(1));
    key(cell(1), { key: 'ArrowDown' });
    expect(document.activeElement).toBe(cell(4));
    key(cell(4), { key: 'Home' });
    expect(document.activeElement).toBe(cell(0));
    key(cell(0), { key: 'End' });
    expect(document.activeElement).toBe(cell(8));
  });

  it('só uma casa fica na ordem do Tab (foco rolante)', () => {
    const { view, cells, cell } = setup(A);
    view.update(play([]), null);
    expect(cells().filter((c) => c.tabIndex === 0)).toHaveLength(1);
    cell(4).focus();
    key(cell(4), { key: 'ArrowLeft' });
    expect(cells().filter((c) => c.tabIndex === 0)).toEqual([cell(3)]);
  });

  it('teclado numérico mapeia as casas pela posição (7 8 9 / 4 5 6 / 1 2 3)', () => {
    const { view, cell, sendMove } = setup(A);
    view.update(play([]), null);
    key(cell(4), { code: 'Numpad7', key: '7' });
    expect(sendMove).toHaveBeenLastCalledWith({ cell: 0 });
    key(cell(4), { code: 'Numpad3', key: '3' });
    expect(sendMove).toHaveBeenLastCalledWith({ cell: 8 });
    key(cell(4), { code: 'Numpad5', key: '5' });
    expect(sendMove).toHaveBeenLastCalledWith({ cell: 4 });
    key(cell(4), { code: 'Numpad1', key: '1' });
    expect(sendMove).toHaveBeenLastCalledWith({ cell: 6 });
  });

  it('numérico em casa ocupada ou fora da vez não joga', () => {
    const { view, cell, sendMove } = setup(A);
    view.update(play([0]), null); // vez do beto
    key(cell(4), { code: 'Numpad1', key: '1' });
    expect(sendMove).not.toHaveBeenCalled();
  });
});

describe('linha vencedora', () => {
  it('mostra o risco do centro da primeira ao centro da última casa e marca as casas', () => {
    const { view, cells } = setup(A);
    view.update(play([0, 3, 1, 4, 2]), null);
    const svg = el.querySelector<SVGElement>('.ttt-win-line')!;
    expect(svg.style.display).toBe('');
    expect(svg.classList.contains('draw')).toBe(true);
    const line = svg.querySelector('line')!;
    // linha de cima: de (0.5, 0.5) a (2.5, 0.5), esticada um pouco para fora
    expect(Number(line.getAttribute('y1'))).toBeCloseTo(0.5);
    expect(Number(line.getAttribute('y2'))).toBeCloseTo(0.5);
    expect(Number(line.getAttribute('x1'))).toBeLessThan(0.5);
    expect(Number(line.getAttribute('x2'))).toBeGreaterThan(2.5);
    const wins = cells().map((c) => c.classList.contains('win'));
    expect(wins).toEqual([true, true, true, false, false, false, false, false, false]);
  });

  it('diagonal vai de ponta a ponta', () => {
    const { view } = setup(A);
    view.update(play([0, 1, 4, 2, 8]), null); // X: 0 4 8
    const line = el.querySelector('.ttt-win-line line')!;
    expect(Number(line.getAttribute('x1'))).toBeLessThan(0.5);
    expect(Number(line.getAttribute('y1'))).toBeLessThan(0.5);
    expect(Number(line.getAttribute('x2'))).toBeGreaterThan(2.5);
    expect(Number(line.getAttribute('y2'))).toBeGreaterThan(2.5);
  });

  it('some quando começa outra partida', () => {
    const { view, cells } = setup(A);
    view.update(play([0, 3, 1, 4, 2]), null);
    view.update(play([], 1), null);
    expect(el.querySelector<SVGElement>('.ttt-win-line')!.style.display).toBe('none');
    expect(cells().some((c) => c.classList.contains('win'))).toBe(false);
  });

  it('empate não tem risco', () => {
    const { view } = setup(A);
    view.update(play([0, 1, 2, 4, 3, 5, 7, 6, 8]), null);
    expect(el.querySelector<SVGElement>('.ttt-win-line')!.style.display).toBe('none');
  });
});

describe('destroy', () => {
  it('limpa o DOM e para de reagir', () => {
    const { view, cell, sendMove } = setup(A);
    view.update(play([]), null);
    const target = cell(0);
    view.destroy();
    expect(el.children).toHaveLength(0);
    expect(el.classList.contains('ttt')).toBe(false);
    target.click();
    expect(sendMove).not.toHaveBeenCalled();
  });
});
