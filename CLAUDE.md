# Telão
 
Compartilhamento de tela P2P para assistir filmes junto com amigos. Substitui o Go Live do Discord (suspenso no Brasil). A conversa por voz continua no Discord; o Telão só transmite **vídeo + áudio de UMA janela específica**. Dentro da sala também dá pra jogar **minijogos** feitos pelo projeto (o primeiro é o Jogo da Velha).
 
- **Telão Desktop** (`apps/desktop`): app Electron para Windows e Linux. Quem transmite usa ele.
- **Telão Web** (`apps/web`): site estático no GitHub Pages. Quem assiste só abre um link no navegador, sem instalar nada.
- **telao-audio** (`native/telao-audio`): addon nativo C++ que captura o áudio de um único processo (Windows Process Loopback API). No Linux o mesmo papel é feito sem código nativo, via PulseAudio/PipeWire (`apps/desktop/src/main/audio-linux.ts`).
## Problema principal que o projeto resolve
 
No navegador (Meet, etc.), compartilhar uma janela que não é aba do Chrome só oferece o áudio do sistema INTEIRO. Isso captura também o áudio da chamada do Discord, e os amigos ouvem a própria voz de volta. O Telão captura **só o áudio do processo da janela escolhida** (ex: VLC), então o Discord fica de fora.
 
## Cenário de uso
 
- Na maioria das vezes: **1 transmissor → 1 espectador**. Otimizar para esse caso (qualidade máxima, P2P direto).
- Suportar até ~4 espectadores em malha (o transmissor manda uma cópia para cada um), mas sem complicar o código por causa disso.
- Host: Windows 10 versão 2004+ ou Windows 11, ou Linux com PulseAudio/PipeWire (`pactl`/`parec`). Espectador: qualquer navegador moderno (Chrome/Edge/Firefox, desktop ou celular).
## Estrutura do repositório (monorepo, npm workspaces)
 
```
telao/
├─ CLAUDE.md
├─ package.json              # workspaces: apps/*, packages/*, native/*
├─ .github/workflows/
│  └─ deploy-web.yml         # build do apps/web e publica no GitHub Pages
├─ packages/
│  └─ shared/                # TypeScript compartilhado entre web e desktop
│     └─ src/
│        ├─ config.ts        # ICE servers, limites de bitrate, prefixo do peer id
│        ├─ protocol.ts      # tipos das mensagens do DataChannel
│        ├─ peer.ts          # wrapper do PeerJS (conexão, reconexão)
│        ├─ sdp.ts           # ajustes de SDP (Opus estéreo, bitrate)
│        ├─ gallery.ts       # palco + miniaturas (webcams, e o jogo como item do palco)
│        └─ games/
│           ├─ types.ts      # interface GameDefinition, tipos de jogador/resultado
│           ├─ registry.ts   # lista de jogos disponíveis (adicionar jogo novo = 1 linha aqui)
│           ├─ session.ts    # GameSession: autoridade no host (valida jogadas, seq, placar)
│           ├─ client.ts     # GameClient: lado de quem joga/assiste (manda jogadas, aplica estado)
│           ├─ panel.ts      # UI comum: menu de jogos, convite, placar, revanche, sair
│           ├─ games.css
│           └─ tictactoe/
│              ├─ logic.ts   # regras puras (sem DOM): init, parseMove, applyMove, resultado
│              ├─ view.ts    # desenha o tabuleiro (DOM puro) e captura cliques/teclado
│              └─ logic.test.ts
├─ apps/
│  ├─ web/                   # Vite + TypeScript puro (sem framework)
│  │  ├─ index.html
│  │  └─ src/
│  │     ├─ main.ts          # lê o código da sala da URL e conecta
│  │     ├─ player.ts        # <video>, tela cheia, volume, overlay de status
│  │     └─ stats.ts         # mostra latência/bitrate (tecla S)
│  └─ desktop/               # Electron + Vite + TypeScript
│     ├─ electron-builder.yml
│     └─ src/
│        ├─ main/
│        │  ├─ index.ts      # janela, IPC, setDisplayMediaRequestHandler
│        │  ├─ windows.ts    # lista janelas (desktopCapturer) + HWND → PID
│        │  └─ audio.ts      # usa o addon telao-audio, manda PCM pro renderer
│        ├─ preload/
│        │  └─ index.ts      # contextBridge: API mínima e tipada
│        └─ renderer/
│           ├─ index.html
│           ├─ ui.ts         # seletor de janela, código da sala, botão copiar link
│           ├─ capture.ts    # monta o MediaStream (vídeo da janela + áudio do processo)
│           ├─ pcm-worklet.ts# AudioWorklet que recebe PCM e vira MediaStreamTrack
│           └─ host.ts       # aceita espectadores e adiciona as tracks no RTCPeerConnection
└─ native/
   └─ telao-audio/           # addon C++ (node-addon-api + node-gyp)
      ├─ binding.gyp
      ├─ index.d.ts
      └─ src/
         ├─ addon.cpp        # exporta start(pid, callback) / stop()
         └─ process_loopback.cpp
```
 
## Arquitetura
 
### Fluxo
 
1. Host abre o Telão Desktop e escolhe uma janela da lista (com miniatura).
2. O app gera um código de sala aleatório e mostra o link: `https://vfdeoliveira1.github.io/telao/#s=<codigo>`
3. Host cola o link no Discord.
4. O espectador abre o link, o site conecta no host via PeerJS e o host vê "Fulano quer assistir — Aceitar / Recusar".
5. Ao aceitar, o host faz `call` com o MediaStream e o vídeo começa.
### Sinalização e NAT
 
- **Sinalização:** servidor público gratuito do PeerJS (`0.peerjs.com`). O GitHub Pages só serve arquivos estáticos, então não dá pra ter backend próprio lá.
- **Peer ID do host:** `telao-<código>`, com código de 10 caracteres base32 aleatórios (`crypto.getRandomValues`). Não pode ser adivinhável.
- **ICE:** STUN do Google + um TURN gratuito (Metered/Open Relay) como fallback, para CGNAT de operadora. Credenciais do TURN ficam em `packages/shared/src/config.ts`. Elas são públicas de qualquer jeito, porque o site é estático, então usar um plano gratuito com limite.
- Deixar a sinalização atrás de uma interface (`peer.ts`), para dar pra trocar o PeerJS por Firebase/Supabase depois sem mexer no resto.
### Captura de vídeo (desktop)
 
- `desktopCapturer.getSources({ types: ['window', 'screen'], thumbnailSize })` no main.
- Renderer chama `navigator.mediaDevices.getDisplayMedia()`; o main responde via `session.setDisplayMediaRequestHandler` com a fonte escolhida.
- No Windows, o `source.id` vem como `window:<HWND>:0`. Extrair o HWND e obter o PID com `GetWindowThreadProcessId` (expor no addon nativo como `pidFromHwnd(hwnd)`).
- Na track de vídeo: `track.contentHint = 'motion'`. Pedir até 1920x1080 @ 60fps.
### Captura de áudio por processo (a parte importante)
 
- O addon `telao-audio` usa `ActivateAudioInterfaceAsync` com `VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK` e `AUDIOCLIENT_ACTIVATION_PARAMS` → `AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK`, `PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE`, `TargetProcessId = pid`.
- Referência: sample oficial da Microsoft "ApplicationLoopback" (Windows-classic-samples).
- Formato: float32, 48 kHz, estéreo. Thread de captura própria em C++; entrega blocos de 10 ms pro JS via `Napi::ThreadSafeFunction`.
- Caminho do áudio: addon (main) → IPC (`MessagePort` transferindo `ArrayBuffer`) → renderer → `AudioWorklet` com ring buffer (~100 ms) → `MediaStreamAudioDestinationNode` → track de áudio.
- O processo escolhido é o da janela. Se o áudio vier de um processo filho/irmão (ex: navegador com processo de áudio separado), oferecer um seletor manual de processo como fallback.
- **Fallback da Fase 1** (antes do addon existir): `setDisplayMediaRequestHandler` com `audio: 'loopback'` (áudio do sistema inteiro). Mostrar aviso na UI: "use fone para não vazar o áudio do Discord".
### Áudio por processo no Linux (`audio-linux.ts`)

- Sem código nativo: PulseAudio ou PipeWire (pipewire-pulse) via `pactl`/`parec` (pacote `pulseaudio-utils`).
- Áudio de um app: cria a saída virtual `telao_capture` (module-null-sink), liga um retorno para a saída padrão (module-loopback, o host continua ouvindo), move os streams do processo e filhos (`application.process.id` + `/proc`) para ela — e continua movendo os novos a cada 1,5 s — e grava `telao_capture.monitor` com `parec` (float32 48 kHz estéreo) → mesmo MessagePort/worklet do Windows.
- Ao parar (e antes de sair do app) devolve os streams para a saída original e descarrega os módulos; ao iniciar, remove sobras de execuções anteriores.
- "Som do sistema inteiro" no Linux = `parec` de `@DEFAULT_MONITOR@` (o loopback do Chromium só existe no Windows).
- Janela → PID via `xprop _NET_WM_PID` (X11). No Wayland não dá para listar janelas: a lista mostra um cartão "o sistema vai perguntar" e a captura usa o seletor do portal (xdg-desktop-portal/PipeWire); o áudio é escolhido no seletor manual.
- AppImage: um script (`scripts/after-pack.cjs`) inicia com `--no-sandbox` só onde o sistema bloqueia user namespaces (Ubuntu 24.04+).
- Backends atrás de `audio-backend.ts` (Windows: `audio-win.ts`); `audio.ts` só orquestra.

### Qualidade (otimizado para 1 espectador)
 
- Vídeo: `RTCRtpSender.setParameters` com `maxBitrate` de 8 Mbps (1 espectador); com N espectadores, dividir algo como 12 Mbps / N, com mínimo de 2,5 Mbps. Preferir codec VP9 ou H.264 via `setCodecPreferences`; manter VP8 como fallback.
- `degradationPreference = 'maintain-framerate'` (filme precisa ficar fluido).
- Áudio: Opus estéreo, 128 kbps, sem processamento de voz. Na SDP: `stereo=1; sprop-stereo=1; maxaveragebitrate=128000`. Na captura: `echoCancellation/noiseSuppression/autoGainControl = false`.
- Espectador: `<video playsinline>` com botão "clique para ativar o som" (política de autoplay dos navegadores).
### Webcams (branch `feature/webcam`)
 
- Qualquer um (host ou espectador aceito) pode ligar a webcam. Só vídeo (a voz é no Discord), 640×360 @ 24 fps, ~350 kbps (`CAM_*` em `config.ts`).
- Topologia continua em estrela: o espectador manda a webcam para o host, e o host repassa para os outros (re-encode no host). Sem conexão direta entre espectadores.
- Cada webcam é uma `MediaConnection` própria do PeerJS com `metadata { type: 'cam', owner, name }` (a chamada principal tem `type: 'main'`). Ligar/desligar câmera não renegocia a transmissão. Dono `host` = webcam do host (`HOST_CAM_ID`).
- UI compartilhada em `packages/shared/src/gallery.ts` (+ `gallery.css`): transmissão no palco e faixa de miniaturas (direita; embaixo com tela em pé). Com webcam no palco o vídeo principal só fica invisível, o som do filme continua.
- **Fixar em duas etapas:** clicar numa miniatura faz ela cobrir o app/site inteiro (sem tela cheia) e mostra a barra do fixado com "Tela cheia", 👥 e "Desafixar". Sair da tela cheia mantém fixado; Esc (fora da tela cheia) desafixa.
- **Transmissão só com câmera:** sem janela escolhida, o host pode iniciar se a webcam estiver ligada (padrão "Sem áudio"). A chamada principal leva uma **track de vídeo reserva** (canvas preto, `captureStream(0)`: sem quadros, sem banda) e o `status` vai com `video: false`; a galeria põe uma webcam no palco (a do host primeiro).
- **Janela ao vivo:** o host pode compartilhar, trocar ou parar de compartilhar a janela sem parar a transmissão. `Capture.setWindow()` troca a track de vídeo do stream no lugar e `Host.setSource()` faz `replaceTrack` em todos os espectadores (sem renegociar) e manda `status { video }`. Se a janela compartilhada fechar com câmeras ligadas, volta para só câmera em vez de encerrar.
- Desktop: além da galeria no painel, uma **janela flutuante** sempre por cima (`renderer/floating.ts`, `about:blank` aberto com `window.open` e montado pelo renderer principal) para o host ver os amigos por cima do VLC. A captura de janela não pega janelas sobrepostas.
### Jogos (branch `feature/jogos`)
 
Minijogos dentro da sala, entre o host e os espectadores aceitos. A transmissão continua rodando durante o jogo (o som do filme não para). Começa com o **Jogo da Velha**; a mecânica é genérica para entrarem outros jogos depois (ex: Lig 4, forca, damas, quiz).
 
**Princípios**
- **Host é a autoridade.** Mesma topologia em estrela do resto: o espectador manda só a *intenção* (`game_move`), o host valida com as regras do jogo, aplica e manda o estado novo para todo mundo (`game_state`). Nenhum espectador confia no estado de outro. Não há UI otimista: a jogada só aparece quando o estado do host chega (latência de P2P é baixa, não precisa).
- **Regras puras e compartilhadas.** A lógica de cada jogo fica em `packages/shared/src/games/<jogo>/logic.ts`, sem DOM, sem rede, sem `Date.now()`/`Math.random()` diretos (aleatoriedade, se algum jogo precisar, vem de uma semente gerada pelo host e guardada no estado). Assim o host e o site usam o mesmo código, e a lógica tem teste unitário.
- **Mesmos ids de jogador das webcams:** host = `HOST_CAM_ID` (`'host'`), espectador = o mesmo id usado como `owner` das webcams. O nome exibido vem do `hello`.
- **Dá pra jogar sem filme:** o host pode abrir a sala só para jogar (sem janela e sem câmera), usando a mesma track de vídeo reserva do modo só câmera (`status { video: false }`).
**Decisões da etapa 5.2 (valem sobre o texto acima)**
- **Id de jogador estável.** O espectador reconectar com a ficha ganha um peer id novo, então os jogos usam o id estável do `welcome` (host = `'host'`). O `Host` traduz id de jogador ↔ conexão atual (`entryByPlayer`). Webcams e chat continuam usando o peer id.
- **`seq` é a versão do estado**, não só a contagem de jogadas: sobe também ao pausar, retomar e a cada pedido de revanche. `game_move.seq` precisa ser igual à versão atual (jogada repetida ou de tela velha vira `game_error`); o cliente só aplica `game_state` com `seq` maior que o seu.
- `game_state` ganhou `away` (jogadores desconectados; `paused = away.length > 0`) e `rematch` (quem já pediu revanche). `lastMove` é `{ by, move }`.
- **Pedido recusado:** não há sessão, então o host responde `game_end` com um `sessionId` novo. O cliente que está esperando resposta (`requesting`) entende como recusa. Quem já está assistindo uma partida nem manda o pedido.
- **Convite que acaba sem partida** (recusa, 60 s sem resposta, convidado saiu) avisa o host por `SessionEvents.onNotice`, porque o cliente do host ainda não tem partida para receber o `game_end`.
- O host sempre joga (players = convidados + `'host'`); `players[0]` é quem foi convidado ou quem pediu, e é o X na rodada 0.
- Informação escondida: o estado de cada pessoa passa por `publicState(state, viewer)`; quem só assiste recebe com `viewer = null`.
- `GameSession`/`GameClient` não usam DOM nem rede (o envio é injetado); os testes em `games/session.test.ts` rodam uma sala em memória em que **toda mensagem passa por `JSON` + `parseMessage`**.

**Decisões da etapa 5.3 (valem sobre o texto acima)**
- `GameRules` ganhou `currentPlayer?(state)` (opcional): é como o painel genérico sabe de quem é a vez ("Sua vez" / "Vez de Fulano"). Jogo sem turno omite.
- O `registry.ts` continua só com as regras (host, testes e Node não puxam DOM). A lista com interface é `games/definitions.ts` (`GAME_DEFINITIONS`, regras + `createView`): jogo novo entra nos dois.
- **`GameUI` (`games/panel.ts`)** é o que é comum a todo jogo, igual no app e no site: painel da partida (título, rodada, jogadores com cor/placar/vez, status, Revanche/Sair), menu 🎮 (host escolhe jogo e adversários; espectador pede para jogar), cartões de convite e de pedidos, e avisos curtos. Só DOM; fala com a rede pelo `GameClient` e, no host, pelos `HostControls`. A UI vive dentro do palco (`layer`), então aparece também em tela cheia.
- **Galeria:** `Gallery.setGame(el)` põe o painel no palco (`GAME_FEED_ID`) e a transmissão vai para a faixa. Com jogo na sala, **clicar numa miniatura troca o que está no palco** (o jogo fica na faixa, com o selo "sua vez"); o 📌 da miniatura fixa/cobre como antes. Sem jogo, clicar continua fixando. `focus(id)` faz a troca por código.
- Quem joga sai de um fixado que esconderia o jogo; quem só assiste não é forçado e tem o botão "Ver a transmissão".
- Teclado: o painel do jogo não deixa os atalhos da página vazarem (Enter abre o chat, F, M, C…), mas Esc passa. No Jogo da Velha: setas movem o foco, Enter/Espaço marca, teclado numérico mapeia as casas pela posição.
- O tabuleiro se adapta à altura do palco com container queries (a prévia do app é baixa) e fica jogável no celular. As casas usam `aria-disabled` (não `disabled`) para o teclado e leitores de tela continuarem navegando.
- Botão 🎮: no site (tecla **G**), só habilitado enquanto assiste; no app, no cabeçalho do painel ao vivo. Pedidos de jogo com o app escondido viram notificação.
- A janela flutuante do app não mostra o jogo.
- Testes de interface rodam com `happy-dom` (`// @vitest-environment happy-dom` no topo do arquivo): `tictactoe/view.test.ts` e `panel.test.ts` (fluxo completo host + espectador pela interface, usando a sala em memória de `games/test-room.ts`).

**Decisões da etapa 5.4 (valem sobre o texto acima)**
- **Sala só para jogos:** sem janela e sem câmera o botão do app vira "Iniciar sala só para jogos" (com câmera, "Iniciar só com a câmera"; com janela, "Iniciar transmissão"). A sala usa a mesma track de vídeo reserva (`status { video: false }`), áudio padrão "Sem áudio", e o título é "Sala de jogos".
- **Palco vazio:** sem imagem, sem câmera e sem jogo, a galeria mostra `emptyText` (no site: "Nenhum vídeo no momento. Toque em 🎮 para jogar…"). Só aparece depois que a transmissão existe, para não competir com o "Conectando…".
- **A sala não encerra quando a janela compartilhada fecha:** ela continua para câmeras, chat e jogos ("Parar transmissão" encerra). Antes, sem câmera, encerrava.
- **Queda no meio da partida** (testado no app real): o jogo pausa para todos ("Esperando Fulano voltar…"), quem volta com a ficha retoma com o mesmo id de jogador e o tabuleiro intacto; passou de 60 s ou `kick` encerra.
- **Revanche** mantém o `sessionId` e o placar da série; o placar some quando a partida é encerrada (sair, kick, 60 s sem voltar).

**Interface de um jogo (`games/types.ts`)**
 
```ts
type PlayerId = string;
 
interface GameDefinition<S, M> {
  id: string;                 // 'tictactoe' — usado no protocolo, nunca muda
  name: string;               // 'Jogo da Velha'
  icon: string;               // emoji do menu: '⭕'
  minPlayers: number;
  maxPlayers: number;
  init(players: PlayerId[], round: number): S;      // round alterna quem começa
  parseMove(raw: unknown): M | null;                // valida formato vindo da rede
  applyMove(state: S, by: PlayerId, move: M): S | { error: string }; // valida regra + vez
  result(state: S): GameResult | null;              // null = em andamento
  publicState?(state: S, viewer: PlayerId | null): unknown; // p/ jogos com info escondida (padrão: estado inteiro)
  createView(el: HTMLElement, ctx: GameViewContext<M>): GameView<S>;
}
 
type GameResult = { kind: 'win'; winners: PlayerId[] } | { kind: 'draw' };
 
interface GameViewContext<M> {
  me: PlayerId;               // quem está olhando
  players: { id: PlayerId; name: string }[];
  sendMove(move: M): void;    // no host chama a GameSession direto; no site vai pelo DataChannel
}
 
interface GameView<S> { update(state: S, lastMove: unknown | null): void; destroy(): void; }
```
 
- `registry.ts` exporta `GAMES: GameDefinition<any, any>[]` e `gameById(id)`. Jogo desconhecido = mensagem ignorada (o site pode estar numa versão mais nova ou mais velha que o app).
- `GameSession` (host): guarda `sessionId` (aleatório, base32), `gameId`, `players`, `state`, `seq` (incrementa a cada jogada aceita), `round` e o **placar** da série (`{ [playerId]: vitórias, draws }`). Uma sessão por vez na sala.
- `GameClient` (site e também o host, para a própria UI): recebe `game_*`, ignora `seq` antigo/repetido e chama `view.update()`.
**Fluxo**
1. Botão **🎮 Jogos** (no app e no site) abre o menu com os jogos do `registry`.
2. **Host abre o jogo:** escolhe o jogo e os adversários entre os conectados. Com 1 espectador só (caso mais comum), já vem selecionado. O convidado recebe `game_invite` e vê "Fulano chamou você para Jogo da Velha — Aceitar / Recusar".
3. **Espectador pede para jogar:** manda `game_request { gameId }`; o host vê o pedido e aceita/recusa (o host sempre decide, igual na entrada da sala).
4. Todos aceitaram → host manda `game_start` com estado inicial. Quem não joga (outros espectadores) recebe também e assiste em modo só leitura.
5. Jogadas: `game_move` → host valida → `game_state` para todos. Jogada inválida → `game_error` só para quem mandou (a UI mostra um aviso curto e não muda nada).
6. Fim: o `game_state` vem com `result`. O painel mostra o resultado, o placar e os botões **Revanche** e **Sair**. Revanche = qualquer jogador manda `game_rematch`; quando todos pediram, o host faz `round++` e manda `game_start` de novo com o mesmo `sessionId` (placar mantido).
7. Encerrar: qualquer jogador ou o host pode sair → host manda `game_end { reason }` e fecha o painel de todo mundo.
**Desconexão**
- Jogador caiu (sem `bye`) → o host pausa a sessão (`game_state` com `paused: true`, UI mostra "esperando Fulano voltar…"). Se reconectar com a ficha (`token`) em até 60 s, o host reenvia o `game_start` + último `game_state` e o jogo continua. Passou de 60 s, foi `kick` ou o host parou a sala → `game_end`.
- Espectador que entra no meio de uma partida recebe `game_start` + `game_state` atuais e assiste.
**UI**
- O jogo vira um item da **galeria**: entra no palco como um feed especial (`GAME_FEED_ID = 'game'`) e a transmissão vai para a faixa de miniaturas. Clicar na miniatura da transmissão troca de volta (o jogo fica na faixa, com um selo "sua vez" quando for o caso). Reaproveita o fixar/tela cheia que já existe.
- `panel.ts` cuida do que é comum a todo jogo: título, nomes/cores dos jogadores, de quem é a vez, placar, revanche, sair, convites e pedidos. O `createView` de cada jogo só desenha o tabuleiro.
- No app, os convites e pedidos aparecem no mesmo lugar dos pedidos de entrada. A janela flutuante não mostra o jogo (só as webcams).
- Tudo com CSS simples do tema escuro, responsivo (o site pode estar no celular), e jogável com mouse, toque e teclado.
**Jogo da Velha (`games/tictactoe`)**
- 2 jogadores. Estado:
```ts
interface TicTacToeState {
  board: ('X' | 'O' | null)[];   // 9 casas, índice 0..8 (linha por linha)
  marks: Record<PlayerId, 'X' | 'O'>;
  turn: PlayerId;                 // de quem é a vez
  winLine: [number, number, number] | null;
  result: GameResult | null;
}
type TicTacToeMove = { cell: number }; // inteiro 0..8
```
- `init`: o X sempre começa. Na rodada 0, o X é quem foi convidado (ou quem pediu o jogo); a cada revanche os símbolos se invertem, então cada um começa uma vez.
- `parseMove`: aceita só `{ cell }` inteiro de 0 a 8.
- `applyMove`: erro se a partida acabou, se não é a vez de `by`, se `by` não é jogador ou se a casa está ocupada. Senão marca, confere as 8 linhas (3 linhas, 3 colunas, 2 diagonais), aí vitória → `winLine` + `result`; tabuleiro cheio sem linha → empate; senão passa a vez.
- View: grade 3×3 de botões grandes. Casa livre na sua vez mostra o símbolo em transparência no hover. Fora da sua vez fica tudo desabilitado com "Vez de Fulano". A linha vencedora é destacada com um risco animado. Teclado: setas movem o foco, Enter/Espaço marca, e as teclas 1–9 do teclado numérico mapeiam as casas.
- `logic.test.ts` cobre: vitória em linha, coluna e diagonal; empate; jogar fora da vez; casa ocupada; jogada depois do fim; `parseMove` com lixo (`-1`, `9`, `1.5`, `"3"`, `null`); alternância de quem começa na revanche.
**Como adicionar um jogo novo**
1. Criar `games/<id>/logic.ts` + `view.ts` + `logic.test.ts` implementando `GameDefinition`.
2. Registrar em `registry.ts`.
3. Nada muda no protocolo, no host nem no site: `game_move` e `game_state` carregam payload opaco validado pelo próprio jogo (`parseMove`).
### DataChannel (`protocol.ts`)
 
Mensagens JSON com campo `type`:
- `hello { name, token }`: espectador se apresenta. `token` é a ficha de um `welcome` anterior (ou null).
- `welcome { token, id }`: host aceitou. Com a ficha, o espectador reconecta sozinho sem nova aprovação (fica na sessionStorage da aba). `kick` invalida a ficha. `id` é o **id estável de jogador** (o peer id do primeiro aceite): não muda ao reconectar, ao contrário do peer id. É o "eu" do `GameClient`.
- `reject { reason }`: pedido recusado ou sala cheia.
- `bye { reason }`: host encerrou de propósito (parou ou desconectou). O espectador não tenta reconectar; queda sem `bye` = reconexão automática.
- `status { paused, sourceTitle, video }`: host avisa mudanças. `video: false` = host só com câmera/jogos (a track de vídeo principal é só reserva).
- `stats { rtt, fps, bitrate }`: espectador manda a cada 2 s, e o host mostra no painel.
- `chat { text, from?, fromId? }`: espectador manda só `text`; o host repassa aos outros preenchendo `from`/`fromId` com o nome que ELE registrou (anti-falsificação) e limita 5 mensagens / 5 s por pessoa. UI em `packages/shared/src/chat.ts` (site: painel à esquerda, tecla Enter; app: embaixo da prévia e na janela flutuante).
Mensagens de jogo (ver **Jogos**). Todas, menos `game_request`, levam `sessionId`; mensagem com `sessionId` diferente da sessão atual é ignorada.
- `game_request { gameId }`: espectador → host: quer jogar.
- `game_invite { sessionId, gameId, from }`: host → convidado.
- `game_answer { sessionId, accept }`: convidado → host.
- `game_start { sessionId, gameId, players: { id, name }[], round, score, state, seq }`: host → todos.
- `game_move { sessionId, seq, move }`: jogador → host. `seq` = último que ele viu; `move` é opaco aqui e validado por `parseMove` do jogo.
- `game_state { sessionId, seq, state, lastMove, paused, score }`: host → todos.
- `game_error { sessionId, reason }`: host → quem mandou a jogada inválida.
- `game_rematch { sessionId }`: jogador → host.
- `game_end { sessionId, reason }`: host → todos (ou jogador → host, para sair).
No `parseMessage`, validar só o envelope (tipos, `sessionId` no formato base32, `gameId` com até 32 caracteres `[a-z0-9-]`, `seq` inteiro ≥ 0) e limitar `JSON` de `move`/`state` a 16 KB. O conteúdo de `move` é validado pelo jogo; o de `state` só é aceito vindo do host.
 
### Bandeja e ícone (desktop)

- `src/main/tray.ts`: ícone na bandeja com status (offline / ao vivo · N espectadores) e menu (Abrir, Copiar link, Parar transmissão, Sair). O renderer manda o estado via `setTrayState`.
- Durante a transmissão, fechar a janela só esconde na bandeja (avisa por notificação na primeira vez). Pedido para assistir com o app escondido vira notificação do Windows.
- Ícones gerados por `apps/desktop/scripts/make-icons.mjs` (Node puro, sem dependências): `build/icon.ico|png` (exe/instalador) e `resources/tray.ico|icon.png` (runtime). Rodar `npm run icons -w @telao/desktop` depois de mudar o desenho.

## Segurança
 
- Electron: `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true` no renderer; preload expõe só funções específicas.
- O host sempre aprova cada espectador manualmente.
- Nada de servidor próprio nem login. Nenhum dado sai do P2P além da sinalização do PeerJS.
## Fases de implementação
 
1. **Fase 1 – MVP:** web + desktop conectando via PeerJS, vídeo da janela escolhida e áudio pelo loopback do sistema (fallback). Deploy do web no Pages.
2. **Fase 2 – Áudio por janela:** addon `telao-audio`, `pidFromHwnd`, worklet de PCM. Trocar o fallback por ele, mantendo o fallback como opção.
3. **Fase 3 – Qualidade:** bitrate/codec/SDP, painel de stats, reconexão automática, seletor de resolução (720p/1080p) e fps (30/60).
4. **Fase 4 – Extras:** chat, múltiplos espectadores bem testados, ícone na bandeja, instalador NSIS + versão portátil.
5. **Fase 5 – Jogos:** em etapas, testando cada uma:
   1. ✅ `games/types.ts`, `registry.ts` e a lógica do Jogo da Velha com testes (Vitest em `packages/shared`). Sem rede ainda.
   2. ✅ Mensagens `game_*` no `protocol.ts` + `GameSession` no host + `GameClient` no site (ligados ao `Host` e ao `main.ts`, ainda sem interface). Testado também com PeerJS real, incluindo cair e voltar com a ficha no meio da partida.
   3. ✅ UI: `panel.ts`, `tictactoe/view.ts` e o jogo como feed da galeria, no app e no site.
   4. ✅ Desconexão/reconexão no meio da partida, revanche com placar e sala só para jogos (testado também no app real com um espectador no Chrome).
   5. Próximos jogos (um por vez, cada um seguindo "Como adicionar um jogo novo").
Terminar e testar cada fase antes de começar a próxima.
 
## Comandos
 
```bash
npm install                     # na raiz (workspaces)
npm run dev:web                 # Vite do site em http://localhost:5173
npm run dev:desktop             # Electron em modo dev
npm run build:native            # compila o addon para o Electron (node-gyp --target=<versão do electron>)
npm test -w telao-audio         # smoke test do addon: captura 3 s do processo que estiver tocando som
npm test -w @telao/shared       # testes unitários (Vitest) da lógica dos jogos
npm run build:web               # gera apps/web/dist
npm run dist:desktop            # electron-builder → instalador em apps/desktop/release (Windows: exe; Linux: AppImage)
npm run typecheck               # tsc --noEmit em todos os workspaces
```
 
Pré-requisitos no Windows: Node 20+ LTS, Python 3, Visual Studio Build Tools com a carga "Desenvolvimento para desktop com C++" (para o node-gyp). No Linux não há código nativo (o `build:native` não faz nada).

Teste do áudio por app no Linux (precisa de PulseAudio/PipeWire rodando): `node --experimental-strip-types apps/desktop/test/linux-audio.test.mts`.
 
## Release

- Workflow `release.yml`: em push de tag `v*` compila Windows (windows-latest: instalador + portátil) e Linux (ubuntu-22.04: AppImage), roda os testes (áudio por app com PulseAudio real, app empacotado abrindo, AppImage também no Ubuntu 24.04) e publica o GitHub Release. Em push de `feature/**` só compila e testa.
- Para lançar: subir `version` em `apps/desktop/package.json`, fazer merge na `main` e criar/pushar a tag `vX.Y.Z`.

## GitHub Pages
 
- Repositório: `vfdeoliveira1/telao`. Site em `https://vfdeoliveira1.github.io/telao/`.
- `vite.config.ts` do web com `base: '/telao/'`.
- Workflow `deploy-web.yml`: roda em push na `main` que mexa em `apps/web/**` ou `packages/shared/**`; usa `actions/upload-pages-artifact` + `actions/deploy-pages`. Em Settings → Pages, a fonte é "GitHub Actions".
- Código da sala vai no hash (`#s=`) e não na query, para não quebrar no Pages e não ir para logs de servidor.
## Convenções
 
- TypeScript `strict` em tudo. Sem framework de UI: DOM puro e CSS simples, tema escuro.
- Textos da interface em português do Brasil.
- Nomes de código (variáveis, funções, arquivos) em inglês; comentários podem ser em português.
- C++17 no addon, com RAII para handles COM (`Microsoft::WRL::ComPtr`) e tratamento de todo `HRESULT`.
- Logs com prefixo por módulo: `[peer]`, `[capture]`, `[audio]`, `[host]`, `[game]`.
- Lógica de jogo é sempre pura e imutável (`applyMove` retorna estado novo, não altera o antigo), para facilitar teste e evitar estado divergente entre host e site.
## Limitações conhecidas
 
- Serviços de streaming com DRM (Netflix, Prime, etc. no navegador) podem aparecer como tela preta na captura. Arquivo local (VLC, MPC-HC) funciona.
- O upload do host é o gargalo: ~8 Mbps por espectador em 1080p60.
- O servidor público do PeerJS não tem SLA. Se ficar instável, trocar a sinalização (ver `peer.ts`).
 