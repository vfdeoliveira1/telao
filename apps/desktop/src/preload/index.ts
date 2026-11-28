// contextBridge: expõe só funções específicas para o renderer (sandbox: true).

import { contextBridge, ipcRenderer } from 'electron';
import { AUDIO_PORT_MESSAGE, IPC, type TelaoApi } from './api';

const api: TelaoApi = {
  listSources: () => ipcRenderer.invoke(IPC.listSources),
  selectSource: (id) => ipcRenderer.invoke(IPC.selectSource, id),
  copyText: (text) => ipcRenderer.invoke(IPC.copyText, text),
  requestAttention: (message) => ipcRenderer.invoke(IPC.requestAttention, message),
  setTrayState: (state) => ipcRenderer.send(IPC.trayState, state),
  onCommand: (callback) => {
    const listener = (_ev: Electron.IpcRendererEvent, cmd: unknown): void => {
      if (cmd === 'stop') callback(cmd);
    };
    ipcRenderer.on(IPC.command, listener);
    return () => ipcRenderer.removeListener(IPC.command, listener);
  },

  audioSupport: () => ipcRenderer.invoke(IPC.audioSupport),
  processForSource: (sourceId) => ipcRenderer.invoke(IPC.processForSource, sourceId),
  listAudioProcesses: () => ipcRenderer.invoke(IPC.listAudioProcesses),
  startProcessAudio: (pid) => ipcRenderer.invoke(IPC.startProcessAudio, pid),
  startSystemAudio: () => ipcRenderer.invoke(IPC.startSystemAudio),
  stopProcessAudio: () => ipcRenderer.invoke(IPC.stopProcessAudio),
  onAudioError: (callback) => {
    const listener = (_ev: Electron.IpcRendererEvent, message: unknown): void => callback(String(message));
    ipcRenderer.on(IPC.audioError, listener);
    return () => ipcRenderer.removeListener(IPC.audioError, listener);
  },
};

contextBridge.exposeInMainWorld('telao', api);

// MessagePort não atravessa o contextBridge: repassa para o "main world" via window.postMessage.
ipcRenderer.on(IPC.audioPort, (ev) => {
  window.postMessage({ type: AUDIO_PORT_MESSAGE }, '*', ev.ports);
});
