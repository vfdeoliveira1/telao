// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Gallery } from '../gallery';
import type { ClientGame } from './client';
import { GameUI, statusOf, type HostControls } from './panel';
import { HOST, Room } from './test-room';

// ---------- statusOf (puro) ----------

function fakeGame(patch: Partial<ClientGame> = {}): ClientGame {
  return {
    sessionId: 'abcdefgh',
    gameId: 'tictactoe',
    rules: { currentPlayer: (s: { turn: string }) => s.turn } as never,
    players: [{ id: 'ana', name: 'Ana' }, { id: 'host', name: 'Vini' }],
    round: 0,
    score: { wins: {}, draws: 0 },
    state: { turn: 'ana' },
    seq: 0,
    lastMove: null,
    paused: false,
    away: [],
    rematch: [],
    result: null,
    isPlayer: true,
    ...patch,
  };
}

describe('statusOf', () => {
  it('sua vez / vez do outro', () => {
    expect(statusOf(fakeGame(), 'ana')).toEqual({ text: 'Sua vez', tone: 'turn' });
    expect(statusOf(fakeGame(), 'host')).toEqual({ text: 'Vez de Ana', tone: 'info' });
  });

  it('quem assiste vê "Assistindo · Vez de …"', () => {
    expect(statusOf(fakeGame({ isPlayer: false }), 'caio')).toEqual({ text: 'Assistindo · Vez de Ana', tone: 'info' });
  });

  it('resultado: vitória, derrota, empate, e como espectador', () => {
    const win = fakeGame({ result: { kind: 'win', winners: ['ana'] } });
    expect(statusOf(win, 'ana')).toEqual({ text: 'Você venceu! 🎉', tone: 'win' });
    expect(statusOf(win, 'host')).toEqual({ text: 'Ana venceu.', tone: 'lose' });
    expect(statusOf({ ...win, isPlayer: false }, 'caio')).toEqual({ text: 'Ana venceu!', tone: 'info' });
    expect(statusOf(fakeGame({ result: { kind: 'draw' } }), 'ana')).toEqual({ text: 'Empate.', tone: 'draw' });
  });

  it('pausado mostra quem está fora; vence sobre o resultado', () => {
    expect(statusOf(fakeGame({ paused: true, away: ['ana'] }), 'host')).toEqual({
      text: 'Esperando Ana voltar…',
      tone: 'wait',
    });
  });

  it('jogo sem turno não mostra "vez"', () => {
    const g = fakeGame({ rules: {} as never });
    expect(statusOf(g, 'ana').text).toBe('');
    expect(statusOf({ ...g, isPlayer: false }, 'caio').text).toBe('Assistindo');
  });
});

// ---------- fluxo completo na interface ----------

interface Side {
  ui: GameUI;
  gallery: Gallery;
  stage: HTMLElement;
}

function makeSide(room: Room, id: string, host?: HostControls): Side {
  const stage = document.createElement('div');
  const strip = document.createElement('div');
  const video = document.createElement('video');
  stage.append(video, strip);
  document.body.append(stage);
  const gallery = new Gallery({ stage, mainVideo: video, strip, mainLabel: 'Transmissão' });
  const ui = new GameUI({ client: room.p(id).client, gallery, layer: stage, host });
  room.hooks.set(id, {
    onGame: (g) => ui.onGame(g),
    onInvite: (i) => ui.onInvite(i as never),
    onNotice: (t) => ui.onNotice(t),
  });
  return { ui, gallery, stage };
}

function hostControls(room: Room): HostControls {
  return {
    viewers: () => [...room.online].filter((id) => id !== HOST).map((id) => ({ id, name: room.p(id).name })),
    openInvite: (g, ids) => room.session.openInvite(g, ids),
    acceptRequest: (from) => room.session.acceptRequest(from),
    declineRequest: (from) => room.session.declineRequest(from),
    cancelInvite: () => room.session.end('O convite foi cancelado.'),
  };
}

const q = <T extends HTMLElement>(root: HTMLElement, sel: string): T | null => root.querySelector<T>(sel);
const buttons = (root: HTMLElement): HTMLButtonElement[] => [...root.querySelectorAll('button')];
const button = (root: HTMLElement, text: string): HTMLButtonElement | undefined =>
  buttons(root).find((b) => b.textContent?.includes(text));
const cell = (side: Side, i: number): HTMLButtonElement =>
  side.stage.querySelectorAll<HTMLButtonElement>('.ttt-cell')[i]!;
const status = (side: Side): string => q(side.stage, '.game-status')?.textContent ?? '';

let sides: Side[] = [];
afterEach(() => {
  sides.forEach((s) => s.stage.remove());
  sides = [];
});

function setup() {
  const room = new Room();
  room.session; // inicializa
  const ana = room.join('ana', 'Ana');
  void ana;
  const host = makeSide(room, HOST, hostControls(room));
  const anaSide = makeSide(room, 'ana');
  sides.push(host, anaSide);
  return { room, host, ana: anaSide };
}

describe('convite pelo menu do host', () => {
  it('host escolhe → Ana vê o cartão → aceita → os dois veem o painel do jogo no palco', () => {
    const { room, host, ana } = setup();

    host.ui.openMenu();
    expect(q(host.stage, '.game-menu')).not.toBeNull();
    expect(button(host.stage, 'Jogo da Velha')).toBeDefined();
    // com um espectador só, ele já vem marcado e o botão fica pronto
    const invite = button(host.stage, 'Convidar')!;
    expect(invite.disabled).toBe(false);
    invite.click();
    expect(q(host.stage, '.game-menu')).toBeNull(); // menu fecha
    expect(room.session.snapshot().phase).toBe('inviting');

    // Ana recebe o cartão de convite
    expect(q(ana.stage, '.game-card')?.textContent).toContain('Vini chamou você para ⭕ Jogo da Velha');
    button(ana.stage, 'Aceitar')!.click();
    expect(q(ana.stage, '.game-card')).toBeNull();

    for (const side of [host, ana]) {
      expect(q(side.stage, '.game-panel')).not.toBeNull();
      expect(side.gallery.hasGame).toBe(true);
      expect(side.gallery.gameOnStage).toBe(true);
      expect(q<HTMLElement>(side.stage, '.gallery-game')!.hidden).toBe(false);
      expect(side.stage.querySelectorAll('.ttt-cell')).toHaveLength(9);
    }
    expect(status(ana)).toBe('Sua vez'); // convidada = X, começa
    expect(status(host)).toBe('Vez de Ana');
  });

  it('o painel mostra título, rodada, jogadores e placar', () => {
    const { room, host, ana } = setup();
    room.session.openInvite('tictactoe', ['ana']);
    room.p('ana').client.answer(true);
    const panel = q(ana.stage, '.game-panel')!;
    expect(q(panel, '.game-title')!.textContent).toBe('⭕ Jogo da Velha');
    expect(q(panel, '.game-round')!.textContent).toBe('Rodada 1');
    const names = [...panel.querySelectorAll('.game-player-name')].map((n) => n.textContent);
    expect(names).toEqual(['Ana (você)', 'Vini']);
    expect([...panel.querySelectorAll('.game-score')].map((n) => n.textContent)).toEqual(['0', '0']);
    expect(host.stage.querySelector('.game-player.turn .game-player-name')!.textContent).toBe('Ana');
    expect(panel.querySelectorAll('.game-player')[0]!.getAttribute('style')).toContain('--player-color');
  });

  it('menu do host sem espectadores avisa e não oferece convite', () => {
    const room = new Room();
    const host = makeSide(room, HOST, hostControls(room));
    sides.push(host);
    host.ui.openMenu();
    expect(q(host.stage, '.game-menu')!.textContent).toContain('Ninguém na sala');
    expect(button(host.stage, 'Convidar')).toBeUndefined();
  });

  it('convite recusado fecha o cartão e o host é avisado', () => {
    const { room, host, ana } = setup();
    room.hooks.get(HOST)!; // host usa onNotice do cliente; o aviso de convite vem da sessão
    room.session.openInvite('tictactoe', ['ana']);
    button(ana.stage, 'Recusar')!.click();
    expect(q(ana.stage, '.game-card')).toBeNull();
    expect(room.session.snapshot().phase).toBe('idle');
    expect(room.sessionNotices.at(-1)).toContain('Ana recusou');
    expect(host.gallery.hasGame).toBe(false);
  });

  it('convidando: o menu do host mostra quem falta e deixa cancelar', () => {
    const { room, host } = setup();
    room.session.openInvite('tictactoe', ['ana']);
    host.ui.setPhase(room.session.snapshot());
    host.ui.openMenu();
    expect(q(host.stage, '.game-menu')!.textContent).toContain('Esperando Ana');
    button(host.stage, 'Cancelar convite')!.click();
    expect(room.session.snapshot().phase).toBe('idle');
  });
});

describe('pedido do espectador', () => {
  it('Ana pede → host vê cartão → aceita → começa com Ana como X', () => {
    const { room, host, ana } = setup();
    room.session; // eslint-disable-line @typescript-eslint/no-unused-expressions
    // o host recebe a lista de pedidos pela sessão
    const originalEvents = room.requests;
    void originalEvents;
    ana.ui.openMenu();
    expect(q(ana.stage, '.game-menu')!.textContent).toContain('Peça para jogar');
    button(ana.stage, 'Jogo da Velha')!.click();
    expect(q(ana.stage, '.game-menu')!.textContent).toContain('Pedido enviado');
    expect(button(ana.stage, 'Jogo da Velha')!.disabled).toBe(true);

    host.ui.setRequests(room.requests);
    expect(q(host.stage, '.game-card')!.textContent).toContain('Ana quer jogar ⭕ Jogo da Velha');
    button(host.stage, 'Aceitar')!.click();
    expect(q(ana.stage, '.game-panel')).not.toBeNull();
    expect(status(ana)).toBe('Sua vez');
    expect(q(ana.stage, '.game-menu')).toBeNull(); // menu fecha quando a partida começa
  });

  it('host recusa → Ana vê o aviso e o pedido some', () => {
    const { room, host, ana } = setup();
    ana.ui.openMenu();
    button(ana.stage, 'Jogo da Velha')!.click();
    host.ui.setRequests(room.requests);
    button(host.stage, 'Recusar')!.click();
    expect(q(ana.stage, '.game-notice')!.hidden).toBe(false);
    expect(q(ana.stage, '.game-notice')!.textContent).toBe('O host recusou o pedido.');
    expect(room.p('ana').client.requesting).toBeNull();
  });
});

describe('jogando pela interface', () => {
  function started() {
    const s = setup();
    s.room.session.openInvite('tictactoe', ['ana']);
    s.room.p('ana').client.answer(true);
    return s;
  }

  it('clicar numa casa joga e atualiza os dois lados e a vez', () => {
    const { host, ana } = started();
    cell(ana, 4).click();
    expect(cell(ana, 4).textContent).toBe('X');
    expect(cell(host, 4).textContent).toBe('X');
    expect(status(ana)).toBe('Vez de Vini');
    expect(status(host)).toBe('Sua vez');
    // fora da vez não faz nada
    cell(ana, 0).click();
    expect(cell(ana, 0).textContent).toBe('');
  });

  it('vitória, placar, revanche e nova rodada', () => {
    const { host, ana } = started();
    for (const [who, i] of [[ana, 0], [host, 3], [ana, 1], [host, 4], [ana, 2]] as const) cell(who, i).click();

    expect(status(ana)).toBe('Você venceu! 🎉');
    expect(status(host)).toBe('Ana venceu.');
    expect([...ana.stage.querySelectorAll('.game-score')].map((n) => n.textContent)).toEqual(['1', '0']);
    expect(q(ana.stage, '.ttt-win-line')!.style.display).toBe('');

    // revanche só vale quando todos pedem
    button(ana.stage, 'Revanche')!.click();
    expect(button(ana.stage, 'Aguardando')!.disabled).toBe(true);
    expect(button(host.stage, 'Revanche (1/2)')).toBeDefined();
    button(host.stage, 'Revanche')!.click();

    expect(q(ana.stage, '.game-round')!.textContent).toBe('Rodada 2');
    expect(status(host)).toBe('Sua vez'); // o host é o X na rodada 2
    expect(status(ana)).toBe('Vez de Vini');
    expect(cell(ana, 0).textContent).toBe(''); // tabuleiro limpo
    expect([...ana.stage.querySelectorAll('.game-score')].map((n) => n.textContent)).toEqual(['1', '0']); // placar mantido
    expect(button(ana.stage, 'Revanche')).toBeUndefined();
  });

  it('pausa: tabuleiro fica apagado e sem resposta; some quando volta', () => {
    const { room, host } = started();
    room.drop('ana');
    expect(q(host.stage, '.game-panel')!.classList.contains('is-paused')).toBe(true);
    expect(status(host)).toBe('Esperando Ana voltar…');
    expect(q(host.stage, '.game-player.away')).not.toBeNull();
    room.join('ana', 'Ana');
    expect(q(host.stage, '.game-panel')!.classList.contains('is-paused')).toBe(false);
  });

  it('selo "sua vez" na miniatura quando o jogo está na faixa', () => {
    const { host, ana } = started();
    const badge = () => q(ana.stage, '.gallery-game-badge')!;
    expect(badge().textContent).toBe('sua vez'); // é a vez da Ana
    cell(ana, 4).click();
    expect(badge().hidden).toBe(true); // agora é a do host
    expect(q(host.stage, '.gallery-game-badge')!.textContent).toBe('sua vez');
  });

  it('Sair encerra para todos e limpa o palco', () => {
    const { room, host, ana } = started();
    button(ana.stage, 'Sair')!.click();
    for (const side of [host, ana]) {
      expect(q(side.stage, '.game-panel')).toBeNull();
      expect(side.gallery.hasGame).toBe(false);
    }
    expect(q(host.stage, '.game-notice')!.textContent).toBe('Ana saiu da partida.');
    expect(room.session.snapshot().phase).toBe('idle');
  });

  it('o menu em partida mostra "em andamento" e permite sair', () => {
    const { room, ana } = started();
    ana.ui.openMenu();
    expect(q(ana.stage, '.game-menu')!.textContent).toContain('Em andamento: ⭕ Jogo da Velha');
    button(ana.stage, 'Sair da partida')!.click();
    expect(room.session.snapshot().phase).toBe('idle');
  });
});

describe('quem só assiste', () => {
  it('vê o jogo sem poder jogar, e pode voltar para a transmissão', () => {
    const { room, host } = setup();
    room.join('caio', 'Caio');
    const caio = makeSide(room, 'caio');
    sides.push(caio);
    room.session.openInvite('tictactoe', ['ana']);
    room.p('ana').client.answer(true);

    expect(q(caio.stage, '.game-panel')!.classList.contains('is-spectator')).toBe(true);
    expect(status(caio)).toBe('Assistindo · Vez de Ana');
    expect(button(caio.stage, 'Sair')).toBeUndefined();
    expect(button(caio.stage, 'Ver a transmissão')).toBeDefined();
    cell(caio, 0).click();
    expect(room.p('caio').client.game!.state.board[0]).toBeNull();
    void host;
  });

  it('entrar no meio da partida mostra a partida atual', () => {
    const { room, ana } = setup();
    room.session.openInvite('tictactoe', ['ana']);
    room.p('ana').client.answer(true);
    cell(ana, 4).click();
    room.join('caio', 'Caio');
    const caio = makeSide(room, 'caio');
    sides.push(caio);
    // o jogo já estava rodando: o cliente recebeu game_start antes da UI existir; reenvia como na reconexão
    room.session.playerJoined('caio');
    expect(cell(caio, 4).textContent).toBe('X');
  });
});

describe('teclado dentro do jogo', () => {
  it('não vaza para os atalhos da página, mas Esc passa', () => {
    const { room, ana } = setup();
    room.session.openInvite('tictactoe', ['ana']);
    room.p('ana').client.answer(true);
    const onDoc = vi.fn();
    document.addEventListener('keydown', onDoc);
    cell(ana, 0).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    cell(ana, 0).dispatchEvent(new KeyboardEvent('keydown', { key: 'f', bubbles: true }));
    expect(onDoc).not.toHaveBeenCalled();
    cell(ana, 0).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(onDoc).toHaveBeenCalledTimes(1);
    document.removeEventListener('keydown', onDoc);
  });

  it('Esc fecha o menu', () => {
    const { ana } = setup();
    ana.ui.openMenu();
    q(ana.stage, '.game-menu button')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(ana.ui.menuOpen).toBe(false);
  });
});

describe('galeria com jogo', () => {
  let stage: HTMLElement;
  let strip: HTMLElement;
  let gallery: Gallery;
  beforeEach(() => {
    stage = document.createElement('div');
    strip = document.createElement('div');
    const video = document.createElement('video');
    stage.append(video, strip);
    document.body.append(stage);
    gallery = new Gallery({ stage, mainVideo: video, strip, mainLabel: 'Filme' });
  });
  afterEach(() => stage.remove());

  it('o jogo vai para o palco e some quando acaba', () => {
    const el = document.createElement('div');
    gallery.setGame(el, '⭕ Jogo da Velha');
    expect(gallery.gameOnStage).toBe(true);
    expect(q(stage, '.gallery-game')!.hidden).toBe(false);
    gallery.setGame(null);
    expect(gallery.hasGame).toBe(false);
    expect(q(stage, '.gallery-game')!.hidden).toBe(true);
  });

  it('focus() troca o que está no palco e a miniatura do jogo aparece na faixa', () => {
    const cam = new MediaStream();
    gallery.setCam('ana', 'Ana', cam);
    gallery.setGame(document.createElement('div'), 'Jogo');
    const gameTile = q(strip, '.gallery-game-tile')!;
    expect(gameTile.hidden).toBe(true); // o jogo está no palco
    gallery.focus('ana');
    expect(gallery.gameOnStage).toBe(false);
    expect(gameTile.hidden).toBe(false); // agora ele está na faixa
    gameTile.click(); // clicar na miniatura traz o jogo de volta
    expect(gallery.gameOnStage).toBe(true);
  });

  it('uma webcam que desliga e estava no palco devolve o jogo ao palco', () => {
    gallery.setCam('ana', 'Ana', new MediaStream());
    gallery.setGame(document.createElement('div'), 'Jogo');
    gallery.focus('ana');
    gallery.setCam('ana', 'Ana', null);
    expect(gallery.gameOnStage).toBe(true);
  });

  it('com jogo, clicar numa miniatura troca o palco e o 📌 fixa', () => {
    gallery.setCam('ana', 'Ana', new MediaStream());
    gallery.setGame(document.createElement('div'), 'Jogo');
    const camTile = [...strip.querySelectorAll<HTMLElement>('.gallery-tile')].find((t) => t.textContent?.includes('Ana'))!;
    camTile.querySelector<HTMLElement>('.gallery-pin')!.click();
    expect(gallery.pinned).toBe('ana');
    gallery.unpin();
    expect(gallery.pinned).toBeNull();
  });
});

describe('sala só para jogos (palco vazio)', () => {
  let stage: HTMLElement;
  let gallery: Gallery;
  beforeEach(() => {
    stage = document.createElement('div');
    const strip = document.createElement('div');
    const video = document.createElement('video');
    stage.append(video, strip);
    document.body.append(stage);
    gallery = new Gallery({ stage, mainVideo: video, strip, mainLabel: 'Sala', emptyText: 'Nenhum vídeo.' });
  });
  afterEach(() => stage.remove());
  const empty = () => q(stage, '.gallery-empty')!;

  it('não aparece antes de a transmissão existir (quem fala é o "Conectando…")', () => {
    expect(gallery.stageIsEmpty).toBe(false);
    expect(empty().hidden).toBe(true);
  });

  it('aparece quando a transmissão não tem imagem e não há câmera nem jogo', () => {
    gallery.setMainStream(new MediaStream());
    gallery.setMainVideoActive(false);
    expect(gallery.stageIsEmpty).toBe(true);
    expect(empty().hidden).toBe(false);
    expect(empty().textContent).toBe('Nenhum vídeo.');
  });

  it('some com uma câmera, com um jogo, ou quando a transmissão volta a ter imagem', () => {
    gallery.setMainStream(new MediaStream());
    gallery.setMainVideoActive(false);

    gallery.setCam('ana', 'Ana', new MediaStream());
    expect(empty().hidden).toBe(true);
    gallery.setCam('ana', 'Ana', null);
    expect(empty().hidden).toBe(false);

    gallery.setGame(document.createElement('div'), 'Jogo');
    expect(empty().hidden).toBe(true);
    gallery.setGame(null);
    expect(empty().hidden).toBe(false);

    const withVideo = new MediaStream();
    withVideo.addTrack({ kind: 'video' } as MediaStreamTrack);
    gallery.setMainStream(withVideo);
    gallery.setMainVideoActive(true);
    expect(empty().hidden).toBe(true);
  });

  it('volta a esconder quando a conexão cai (sem transmissão)', () => {
    gallery.setMainStream(new MediaStream());
    gallery.setMainVideoActive(false);
    gallery.setMainStream(null);
    expect(empty().hidden).toBe(true);
  });
});
