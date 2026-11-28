import { describe, expect, it } from 'vitest';
import { GAMES, gameById } from './registry';

describe('registry', () => {
  it('ids únicos e no formato do protocolo ([a-z0-9-], até 32)', () => {
    const ids = GAMES.map((g) => g.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id).toMatch(/^[a-z0-9-]{1,32}$/);
  });

  it('cada jogo tem nome, ícone e limites de jogadores coerentes', () => {
    for (const g of GAMES) {
      expect(g.name.length).toBeGreaterThan(0);
      expect(g.icon.length).toBeGreaterThan(0);
      expect(g.minPlayers).toBeGreaterThanOrEqual(1);
      expect(g.maxPlayers).toBeGreaterThanOrEqual(g.minPlayers);
    }
  });

  it('gameById', () => {
    expect(gameById('tictactoe')?.name).toBe('Jogo da Velha');
    expect(gameById('nao-existe')).toBeNull();
  });
});
