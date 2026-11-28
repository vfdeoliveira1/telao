import { describe, expect, it } from 'vitest';
import { MAX_GAME_PAYLOAD, parseMessage } from './protocol';

const SID = 'abcdefgh';
const SCORE = { wins: { ana: 1 }, draws: 0 };

describe('welcome', () => {
  it('aceita com e sem id de jogador', () => {
    const token = 'abcdefghijklmnopqrstuvwxyz';
    expect(parseMessage({ type: 'welcome', token })).toEqual({ type: 'welcome', token });
    expect(parseMessage({ type: 'welcome', token, id: 'peer-1' })).toEqual({ type: 'welcome', token, id: 'peer-1' });
    expect(parseMessage({ type: 'welcome', token, id: 'com espaço' })).toEqual({ type: 'welcome', token });
  });
});

describe('mensagens de jogo: envelope', () => {
  it('game_request', () => {
    expect(parseMessage({ type: 'game_request', gameId: 'tictactoe' })).toEqual({ type: 'game_request', gameId: 'tictactoe' });
    for (const gameId of ['', 'A', 'tem espaço', 'x'.repeat(33), 5, null, '../etc']) {
      expect(parseMessage({ type: 'game_request', gameId })).toBeNull();
    }
  });

  it('sessionId precisa ser base32 minúsculo de 6 a 32 caracteres', () => {
    const ok = (sessionId: unknown) => parseMessage({ type: 'game_rematch', sessionId }) !== null;
    expect(ok(SID)).toBe(true);
    expect(ok('abc')).toBe(false); // curto
    expect(ok('ABCDEFGH')).toBe(false); // maiúsculo
    expect(ok('abcdef01')).toBe(false); // 0 e 1 não são base32
    expect(ok('a'.repeat(33))).toBe(false);
    expect(ok(undefined)).toBe(false);
    expect(ok(123456)).toBe(false);
  });

  it('game_invite e game_answer', () => {
    expect(parseMessage({ type: 'game_invite', sessionId: SID, gameId: 'tictactoe', from: 'Vini' })).toMatchObject({ from: 'Vini' });
    expect(parseMessage({ type: 'game_invite', sessionId: SID, gameId: 'tictactoe' })).toBeNull();
    expect(parseMessage({ type: 'game_answer', sessionId: SID, accept: true })).toEqual({ type: 'game_answer', sessionId: SID, accept: true });
    expect(parseMessage({ type: 'game_answer', sessionId: SID, accept: 'sim' })).toBeNull();
  });

  it('game_move: seq inteiro >= 0 e payload opaco', () => {
    expect(parseMessage({ type: 'game_move', sessionId: SID, seq: 0, move: { cell: 3 } })).toEqual({
      type: 'game_move',
      sessionId: SID,
      seq: 0,
      move: { cell: 3 },
    });
    for (const seq of [-1, 1.5, '3', null, undefined, Number.NaN, 2e9]) {
      expect(parseMessage({ type: 'game_move', sessionId: SID, seq, move: {} })).toBeNull();
    }
  });

  it('payload acima de 16 KB é rejeitado (move, state e lastMove)', () => {
    const big = { x: 'a'.repeat(MAX_GAME_PAYLOAD) };
    expect(parseMessage({ type: 'game_move', sessionId: SID, seq: 0, move: big })).toBeNull();
    expect(parseMessage({ type: 'game_start', sessionId: SID, gameId: 'tictactoe', players: [{ id: 'a', name: 'A' }], round: 0, score: SCORE, state: big, seq: 0 })).toBeNull();
    expect(parseMessage({ type: 'game_state', sessionId: SID, seq: 1, state: {}, lastMove: big, paused: false, score: SCORE })).toBeNull();
    const small = { x: 'a'.repeat(1000) };
    expect(parseMessage({ type: 'game_move', sessionId: SID, seq: 0, move: small })).not.toBeNull();
  });

  it('game_start valida jogadores, placar e estado', () => {
    const base = { type: 'game_start', sessionId: SID, gameId: 'tictactoe', players: [{ id: 'ana', name: 'Ana' }, { id: 'host', name: 'Vini' }], round: 0, score: SCORE, state: { board: [] }, seq: 0 };
    expect(parseMessage(base)).toMatchObject({ type: 'game_start', round: 0 });
    expect(parseMessage({ ...base, players: [] })).toBeNull();
    expect(parseMessage({ ...base, players: [{ id: 'com espaço', name: 'x' }] })).toBeNull();
    expect(parseMessage({ ...base, players: Array.from({ length: 9 }, (_, i) => ({ id: `p${i}`, name: 'x' })) })).toBeNull();
    expect(parseMessage({ ...base, score: { wins: { ana: -1 }, draws: 0 } })).toBeNull();
    expect(parseMessage({ ...base, score: { wins: [], draws: 0 } })).toBeNull();
    expect(parseMessage({ ...base, round: -1 })).toBeNull();
    const { state: _state, ...semEstado } = base;
    expect(parseMessage(semEstado)).toBeNull();
  });

  it('game_state: paused obrigatório; away e rematch opcionais e validados', () => {
    const base = { type: 'game_state', sessionId: SID, seq: 3, state: { a: 1 }, lastMove: { by: 'ana', move: { cell: 1 } }, paused: false, score: SCORE };
    expect(parseMessage(base)).toMatchObject({ seq: 3, paused: false });
    expect(parseMessage({ ...base, away: ['ana'], rematch: ['host'] })).toMatchObject({ away: ['ana'], rematch: ['host'] });
    expect(parseMessage({ ...base, away: ['tem espaço'] })).toBeNull();
    expect(parseMessage({ ...base, rematch: 'ana' })).toBeNull();
    const { paused: _paused, ...semPaused } = base;
    expect(parseMessage(semPaused)).toBeNull();
    expect(parseMessage({ ...base, lastMove: undefined })).toMatchObject({ lastMove: null });
  });

  it('game_error e game_end limpam o texto do motivo', () => {
    expect(parseMessage({ type: 'game_error', sessionId: SID, reason: 'Não é a sua vez.\n\u0000' })).toEqual({ type: 'game_error', sessionId: SID, reason: 'Não é a sua vez.' });
    expect(parseMessage({ type: 'game_end', sessionId: SID, reason: 'x'.repeat(500) })).toMatchObject({ reason: 'x'.repeat(200) });
  });

  it('tipo game_ desconhecido e lixo viram null', () => {
    expect(parseMessage({ type: 'game_hack', sessionId: SID })).toBeNull();
    expect(parseMessage({ type: 'game_' })).toBeNull();
    expect(parseMessage(null)).toBeNull();
    expect(parseMessage('game_end')).toBeNull();
    expect(parseMessage([])).toBeNull();
  });
});
