import type { TelaoApi } from '../preload/api';

declare global {
  interface Window {
    telao: TelaoApi;
  }
}

export {};
