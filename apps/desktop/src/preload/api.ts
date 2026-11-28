// Tipos da API exposta pelo preload (compartilhados entre main, preload e renderer).

export interface SourceInfo {
  /** id do desktopCapturer, ex: `window:<HWND>:0` ou `screen:0:0` */
  id: string;
  name: string;
  kind: 'window' | 'screen';
  /** data URL PNG */
  thumbnail: string;
  /** data URL PNG, ou null */
  appIcon: string | null;
}

export interface ProcessRef {
  pid: number;
  /** nome do executável, ex: `vlc.exe` */
  name: string;
}

export interface AudioProcessInfo extends ProcessRef {
  /** tocando som agora */
  active: boolean;
}

export interface AudioSupport {
  /** captura de áudio por processo disponível (Windows: addon; Linux: PulseAudio/PipeWire) */
  available: boolean;
  error: string | null;
  platform: 'win32' | 'linux' | 'other';
  /**
   * Como capturar "o som do sistema inteiro":
   * - 'loopback': getDisplayMedia com loopback do Chromium (Windows)
   * - 'backend': pelo mesmo backend do áudio por processo (Linux: monitor da saída padrão)
   */
  systemCapture: 'loopback' | 'backend';
}

export interface TrayState {
  live: boolean;
  /** espectadores conectados */
  viewers: number;
  /** link da sala (para "Copiar link" na bandeja) */
  link: string | null;
}

/** Comandos que o main manda para o renderer (menu da bandeja). */
export type AppCommand = 'stop';

export interface TelaoApi {
  listSources(): Promise<SourceInfo[]>;
  /** Define a fonte que o próximo getDisplayMedia() vai receber. */
  selectSource(id: string): Promise<void>;
  copyText(text: string): Promise<void>;
  /**
   * Chama a atenção (ex: alguém pediu para assistir): pisca a janela na barra de tarefas;
   * se o app estiver escondido na bandeja, mostra uma notificação com `message`.
   */
  requestAttention(message?: string): Promise<void>;
  /** Atualiza o ícone da bandeja (status, link). Também decide se fechar a janela só esconde. */
  setTrayState(state: TrayState): void;
  /** Comando vindo da bandeja (ex: parar transmissão). Retorna função para cancelar. */
  onCommand(callback: (cmd: AppCommand) => void): () => void;

  // ---- áudio por processo (Fase 2) ----
  audioSupport(): Promise<AudioSupport>;
  /** Processo dono da janela (HWND → PID). */
  processForSource(sourceId: string): Promise<ProcessRef | null>;
  /** Processos com sessão de áudio (para o seletor manual). */
  listAudioProcesses(): Promise<AudioProcessInfo[]>;
  /**
   * Começa a capturar o áudio do processo. O MessagePort com o PCM chega via
   * `window.postMessage({ type: AUDIO_PORT_MESSAGE })` (MessagePort não passa pelo contextBridge).
   */
  startProcessAudio(pid: number): Promise<void>;
  /** Som do sistema inteiro pelo backend (só quando `systemCapture === 'backend'`). Mesmo esquema de MessagePort. */
  startSystemAudio(): Promise<void>;
  stopProcessAudio(): Promise<void>;
  /** Erro durante a captura (ex: dispositivo removido). Retorna função para cancelar. */
  onAudioError(callback: (message: string) => void): () => void;
}

/** `type` da mensagem que o preload posta na janela com o MessagePort do áudio. */
export const AUDIO_PORT_MESSAGE = 'telao:audio-port';

export const IPC = {
  listSources: 'sources:list',
  selectSource: 'sources:select',
  copyText: 'clipboard:write',
  requestAttention: 'window:attention',
  trayState: 'tray:state',
  command: 'app:command',
  audioSupport: 'audio:support',
  processForSource: 'audio:process-for-source',
  listAudioProcesses: 'audio:list',
  startProcessAudio: 'audio:start',
  startSystemAudio: 'audio:start-system',
  stopProcessAudio: 'audio:stop',
  audioPort: 'audio:port',
  audioError: 'audio:error',
} as const;
