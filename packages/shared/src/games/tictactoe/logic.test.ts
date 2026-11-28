import { describe, expect, it } from 'vitest';
import { isMoveError } from '../types';
import { ticTacToeRules as T, type TicTacToeState } from './logic';

const A = 'ana';
const B = 'beto';

/** Joga uma sequência de casas alternando a vez (quem estiver na vez). */
function play(cells: number[], round = 0): TicTacToeState {
  let s = T.init([A, B], round);
  for (const cell of cells) {
    const next = T.applyMove(s, s.turn, { cell });
    if (isMoveError(next)) throw new Error(`jogada inválida em ${cell}: ${next.error}`);
    s = next;
  }
  return s;
}

describe('init', () => {
  it('rodada 0: players[0] é o X e começa', () => {
    const s = T.init([A, B], 0);
    expect(s.marks).toEqual({ [A]: 'X', [B]: 'O' });
    expect(s.turn).toBe(A);
    expect(s.board).toEqual(Array(9).fill(null));
    expect(s.result).toBeNull();
  });

  it('revanche inverte os símbolos: cada um começa uma vez', () => {
    const r1 = T.init([A, B], 1);
    expect(r1.marks).toEqual({ [A]: 'O', [B]: 'X' });
    expect(r1.turn).toBe(B);
    const r2 = T.init([A, B], 2);
    expect(r2.turn).toBe(A);
  });

  it('exige 2 jogadores', () => {
    expect(() => T.init([A], 0)).toThrow();
    expect(() => T.init([A, B, 'caio'], 0)).toThrow();
  });
});

describe('vitória', () => {
  it('em linha', () => {
    // X: 0 1 2   O: 3 4
    const s = play([0, 3, 1, 4, 2]);
    expect(s.result).toEqual({ kind: 'win', winners: [A] });
    expect(s.winLine).toEqual([0, 1, 2]);
  });

  it('em coluna', () => {
    // X: 0 3 6   O: 1 2
    const s = play([0, 1, 3, 2, 6]);
    expect(s.result).toEqual({ kind: 'win', winners: [A] });
    expect(s.winLine).toEqual([0, 3, 6]);
  });

  it('em diagonal (vitória do O)', () => {
    // X: 0 1 5   O: 2 4 6
    const s = play([0, 2, 1, 4, 5, 6]);
    expect(s.result).toEqual({ kind: 'win', winners: [B] });
    expect(s.winLine).toEqual([2, 4, 6]);
  });

  it('result() devolve o resultado do estado', () => {
    expect(T.result(play([0, 3, 1, 4, 2]))).toEqual({ kind: 'win', winners: [A] });
    expect(T.result(T.init([A, B], 0))).toBeNull();
  });
});

describe('empate', () => {
  it('tabuleiro cheio sem linha', () => {
    // X O X
    // X O O
    // O X X
    const s = play([0, 1, 2, 4, 3, 5, 7, 6, 8]);
    expect(s.result).toEqual({ kind: 'draw' });
    expect(s.winLine).toBeNull();
  });
});

describe('jogadas inválidas', () => {
  it('fora da vez', () => {
    const s = T.init([A, B], 0);
    expect(T.applyMove(s, B, { cell: 0 })).toEqual({ error: 'Não é a sua vez.' });
  });

  it('quem não é jogador', () => {
    const s = T.init([A, B], 0);
    expect(isMoveError(T.applyMove(s, 'intruso', { cell: 0 }))).toBe(true);
  });

  it('casa ocupada', () => {
    const s = play([4]);
    expect(T.applyMove(s, B, { cell: 4 })).toEqual({ error: 'Essa casa já está ocupada.' });
  });

  it('depois do fim', () => {
    const s = play([0, 3, 1, 4, 2]);
    expect(T.applyMove(s, B, { cell: 8 })).toEqual({ error: 'A partida já acabou.' });
  });
});

describe('imutabilidade', () => {
  it('applyMove não altera o estado anterior', () => {
    const s = T.init([A, B], 0);
    const snapshot = JSON.stringify(s);
    const next = T.applyMove(s, A, { cell: 4 });
    expect(JSON.stringify(s)).toBe(snapshot);
    expect(isMoveError(next)).toBe(false);
    expect((next as TicTacToeState).board[4]).toBe('X');
    expect((next as TicTacToeState).turn).toBe(B);
  });
});

describe('parseMove', () => {
  it('aceita { cell } inteiro de 0 a 8', () => {
    expect(T.parseMove({ cell: 0 })).toEqual({ cell: 0 });
    expect(T.parseMove({ cell: 8 })).toEqual({ cell: 8 });
  });

  it.each([
    ['-1', { cell: -1 }],
    ['9', { cell: 9 }],
    ['1.5', { cell: 1.5 }],
    ['"3"', { cell: '3' }],
    ['null', null],
    ['NaN', { cell: Number.NaN }],
    ['sem cell', {}],
    ['número solto', 3],
    ['string', 'cell'],
  ])('rejeita %s', (_label, raw) => {
    expect(T.parseMove(raw)).toBeNull();
  });

  it('descarta campos extras', () => {
    expect(T.parseMove({ cell: 2, hack: true })).toEqual({ cell: 2 });
  });
});
