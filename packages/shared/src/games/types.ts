// Tipos comuns dos minijogos.
//
// Cada jogo tem duas partes:
// - GameRules: regras puras (sem DOM, sem rede, sem Date.now/Math.random). Rodam igual no
//   host (autoridade) e no site, e têm teste unitário.
// - GameDefinition: as regras + createView (desenha o tabuleiro). Fica separado para a lógica
//   poder ser testada e importada sem DOM.

/** Mesmos ids das webcams: host = 'host' (HOST_CAM_ID), espectador = peer id. */
export type PlayerId = string;

export type GameResult = { kind: 'win'; winners: PlayerId[] } | { kind: 'draw' };

export interface GameRules<S, M> {
  /** usado no protocolo; nunca muda */
  id: string;
  /** nome no menu, ex: 'Jogo da Velha' */
  name: string;
  /** emoji do menu */
  icon: string;
  minPlayers: number;
  maxPlayers: number;
  /** Estado inicial. `round` (0, 1, 2…) alterna quem começa nas revanches. */
  init(players: PlayerId[], round: number): S;
  /** Valida o formato de uma jogada vinda da rede. `null` = lixo. */
  parseMove(raw: unknown): M | null;
  /** Aplica a jogada de `by`. Não altera `state`: retorna um estado novo, ou um erro para quem jogou. */
  applyMove(state: S, by: PlayerId, move: M): S | { error: string };
  /** `null` = partida em andamento. */
  result(state: S): GameResult | null;
  /** De quem é a vez (o painel mostra "Sua vez" / "Vez de Fulano"). Opcional: jogos sem turno omitem. */
  currentPlayer?(state: S): PlayerId | null;
  /** Para jogos com informação escondida (padrão: o estado inteiro). */
  publicState?(state: S, viewer: PlayerId | null): unknown;
}

export interface GamePlayer {
  id: PlayerId;
  name: string;
}

export interface GameViewContext<M> {
  /** quem está olhando (pode não ser jogador: aí é só leitura) */
  me: PlayerId;
  players: GamePlayer[];
  /** no host chama a GameSession direto; no site vai pelo DataChannel */
  sendMove(move: M): void;
}

export interface GameView<S> {
  update(state: S, lastMove: unknown | null): void;
  destroy(): void;
}

export interface GameDefinition<S, M> extends GameRules<S, M> {
  createView(el: HTMLElement, ctx: GameViewContext<M>): GameView<S>;
}

/** Erro de jogada (retorno de applyMove). */
export function isMoveError<S>(value: S | { error: string }): value is { error: string } {
  return typeof value === 'object' && value !== null && 'error' in value && typeof (value as { error: unknown }).error === 'string';
}
