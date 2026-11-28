// Jogos disponíveis. Adicionar um jogo novo = 1 linha aqui.
//
// Etapa 5.1: só as regras (sem interface). Na etapa 5.3 cada entrada vira um GameDefinition
// (regras + createView).

import { ticTacToeRules } from './tictactoe/logic';
import type { GameRules } from './types';

export const GAMES: readonly GameRules<any, any>[] = [ticTacToeRules];

/** Jogo desconhecido = null (o site pode estar numa versão mais nova ou mais velha que o app). */
export function gameById(id: string): GameRules<any, any> | null {
  return GAMES.find((g) => g.id === id) ?? null;
}
