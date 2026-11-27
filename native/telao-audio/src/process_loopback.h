#pragma once

#include <windows.h>
#include <wrl/wrappers/corewrappers.h>

#include <functional>
#include <future>
#include <string>
#include <thread>
#include <vector>

// Captura o áudio de um processo (e dos filhos dele) via
// ActivateAudioInterfaceAsync + VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK.
// Baseado no sample "ApplicationLoopback" da Microsoft.
//
// Formato de saída: float32 intercalado, estéreo, 48 kHz, blocos de 10 ms.
class ProcessLoopback {
 public:
  static constexpr UINT32 kSampleRate = 48000;
  static constexpr UINT16 kChannels = 2;
  static constexpr size_t kChunkFrames = kSampleRate / 100;  // 10 ms
  static constexpr size_t kChunkSamples = kChunkFrames * kChannels;

  // Chamados na thread de captura.
  using DataCallback = std::function<void(std::vector<float>&&)>;
  using ErrorCallback = std::function<void(const std::string&)>;

  ProcessLoopback() = default;
  ~ProcessLoopback() { Stop(); }
  ProcessLoopback(const ProcessLoopback&) = delete;
  ProcessLoopback& operator=(const ProcessLoopback&) = delete;

  // Bloqueia até a captura começar. Retorna "" em caso de sucesso, ou a mensagem de erro.
  std::string Start(DWORD pid, DataCallback onData, ErrorCallback onError);

  // Para e espera a thread terminar. Depois disso nenhum callback é chamado.
  void Stop();

  bool Running() const { return thread_.joinable(); }

 private:
  void Run(DWORD pid, DataCallback onData, ErrorCallback onError, std::promise<std::string> ready);

  std::thread thread_;
  Microsoft::WRL::Wrappers::Event stopEvent_;
};
