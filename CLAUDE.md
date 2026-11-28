# Telão

Compartilhamento de tela P2P para assistir filmes junto com amigos. Substitui o Go Live do Discord (suspenso no Brasil). A conversa por voz continua no Discord; o Telão só transmite **vídeo + áudio de UMA janela específica**.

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
│        └─ sdp.ts           # ajustes de SDP (Opus estéreo, bitrate)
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

### DataChannel (`protocol.ts`)

Mensagens JSON com campo `type`:
- `hello { name, token }`: espectador se apresenta. `token` é a ficha de um `welcome` anterior (ou null).
- `welcome { token }`: host aceitou. Com a ficha, o espectador reconecta sozinho sem nova aprovação (fica na sessionStorage da aba). `kick` invalida a ficha.
- `reject { reason }`: pedido recusado ou sala cheia.
- `bye { reason }`: host encerrou de propósito (parou ou desconectou). O espectador não tenta reconectar; queda sem `bye` = reconexão automática.
- `status { paused, sourceTitle }`: host avisa mudanças.
- `stats { rtt, fps, bitrate }`: espectador manda a cada 2 s, e o host mostra no painel.
- `chat { text, from?, fromId? }`: espectador manda só `text`; o host repassa aos outros preenchendo `from`/`fromId` com o nome que ELE registrou (anti-falsificação) e limita 5 mensagens / 5 s por pessoa. UI em `packages/shared/src/chat.ts` (site: painel à esquerda, tecla Enter; app: embaixo da prévia e na janela flutuante).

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

Terminar e testar cada fase antes de começar a próxima.

## Comandos

```bash
npm install                     # na raiz (workspaces)
npm run dev:web                 # Vite do site em http://localhost:5173
npm run dev:desktop             # Electron em modo dev
npm run build:native            # compila o addon para o Electron (node-gyp --target=<versão do electron>)
npm test -w telao-audio         # smoke test do addon: captura 3 s do processo que estiver tocando som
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
- Logs com prefixo por módulo: `[peer]`, `[capture]`, `[audio]`, `[host]`.

## Limitações conhecidas

- Serviços de streaming com DRM (Netflix, Prime, etc. no navegador) podem aparecer como tela preta na captura. Arquivo local (VLC, MPC-HC) funciona.
- O upload do host é o gargalo: ~8 Mbps por espectador em 1080p60.
- O servidor público do PeerJS não tem SLA. Se ficar instável, trocar a sinalização (ver `peer.ts`).
