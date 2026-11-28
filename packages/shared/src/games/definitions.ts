// Jogos com interface: as regras do registry + o createView de cada um.
// O registry fica só com as regras (host, testes e Node não puxam DOM); o painel usa esta lista.
//
// Adicionar jogo novo: registrar as regras em registry.ts e a definição completa aqui.

import { ticTacToe } from './tictactoe/view';
import type { GameDefinition } from './types';

export const GAME_DEFINITIONS: readonly GameDefinition<any, any>[] = [ticTacToe];

export function definitionById(id: string): GameDefinition<any, any> | null {
  return GAME_DEFINITIONS.find((g) => g.id === id) ?? null;
}
