// Jogo da Velha: regras puras (sem DOM, sem rede). Estado imutável.

import type { GameResult, GameRules, PlayerId } from '../types';

export type Mark = 'X' | 'O';

export interface TicTacToeState {
  /** 9 casas, índice 0..8, linha por linha */
  board: (Mark | null)[];
  marks: Record<PlayerId, Mark>;
  /** de quem é a vez */
  turn: PlayerId;
  winLine: [number, number, number] | null;
  result: GameResult | null;
}

export interface TicTacToeMove {
  /** inteiro 0..8 */
  cell: number;
}

/** 3 linhas, 3 colunas, 2 diagonais */
export const LINES: readonly [number, number, number][] = [
  [0, 1, 2],
  [3, 4, 5],
  [6, 7, 8],
  [0, 3, 6],
  [1, 4, 7],
  [2, 5, 8],
  [0, 4, 8],
  [2, 4, 6],
];

export const ticTacToeRules: GameRules<TicTacToeState, TicTacToeMove> = {
  id: 'tictactoe',
  name: 'Jogo da Velha',
  icon: '⭕',
  minPlayers: 2,
  maxPlayers: 2,

  /**
   * O X sempre começa. Na rodada 0 o X é players[0] (quem foi convidado ou quem pediu o jogo);
   * a cada revanche os símbolos se invertem, então cada um começa uma vez.
   */
  init(players, round) {
    if (players.length !== 2) throw new Error('Jogo da Velha precisa de 2 jogadores');
    const [a, b] = players as [PlayerId, PlayerId];
    const x = round % 2 === 0 ? a : b;
    const o = x === a ? b : a;
    return {
      board: Array<Mark | null>(9).fill(null),
      marks: { [x]: 'X', [o]: 'O' },
      turn: x,
      winLine: null,
      result: null,
    };
  },

  parseMove(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const cell = (raw as { cell?: unknown }).cell;
    if (typeof cell !== 'number' || !Number.isInteger(cell) || cell < 0 || cell > 8) return null;
    return { cell };
  },

  applyMove(state, by, move) {
    if (state.result) return { error: 'A partida já acabou.' };
    const mark = state.marks[by];
    if (!mark) return { error: 'Você não está jogando esta partida.' };
    if (state.turn !== by) return { error: 'Não é a sua vez.' };
    if (state.board[move.cell] !== null) return { error: 'Essa casa já está ocupada.' };

    const board = state.board.slice();
    board[move.cell] = mark;

    const winLine = LINES.find(([a, b, c]) => board[a] === mark && board[b] === mark && board[c] === mark) ?? null;
    if (winLine) {
      return { ...state, board, winLine: [...winLine], result: { kind: 'win', winners: [by] } };
    }
    if (board.every((c) => c !== null)) {
      return { ...state, board, result: { kind: 'draw' } };
    }
    const next = Object.keys(state.marks).find((p) => p !== by) ?? by;
    return { ...state, board, turn: next };
  },

  result(state) {
    return state.result;
  },

  currentPlayer(state) {
    return state.result ? null : state.turn;
  },
};
