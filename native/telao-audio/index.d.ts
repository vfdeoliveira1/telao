export interface AudioSession {
  pid: number;
  /** nome do executável, ex: `vlc.exe` */
  name: string;
  /** tocando som agora */
  active: boolean;
}

/** `false` se o addon não foi compilado ou não é Windows. */
export declare const available: boolean;
export declare const loadError: Error | null;

/** HWND → PID (GetWindowThreadProcessId). `null` se a janela não existe mais. */
export declare function pidFromHwnd(hwnd: bigint | number): number | null;

/** Nome do executável do processo, ou `null`. */
export declare function processName(pid: number): string | null;

/** Processos com sessão de áudio em algum dispositivo de saída ativo. */
export declare function listAudioSessions(): AudioSession[];

/**
 * Começa a capturar o áudio do processo `pid` e da árvore de filhos dele.
 * `onData` recebe blocos de 10 ms: float32 intercalado, estéreo, 48 kHz (960 amostras).
 * Só uma captura por vez: chamar de novo para a anterior.
 * Lança erro se a ativação falhar.
 */
export declare function start(
  pid: number,
  onData: (samples: Float32Array) => void,
  onError?: (message: string) => void,
): void;

export declare function stop(): void;
