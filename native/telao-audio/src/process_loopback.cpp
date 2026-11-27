#include "process_loopback.h"

#include <audioclient.h>
#include <audioclientactivationparams.h>
#include <mmdeviceapi.h>
#include <wrl/client.h>
#include <wrl/ftm.h>
#include <wrl/implements.h>

#include "win_util.h"

using Microsoft::WRL::ClassicCom;
using Microsoft::WRL::ComPtr;
using Microsoft::WRL::FtmBase;
using Microsoft::WRL::Make;
using Microsoft::WRL::RuntimeClass;
using Microsoft::WRL::RuntimeClassFlags;
using Microsoft::WRL::Wrappers::Event;

namespace {

constexpr REFERENCE_TIME kBufferDuration = 200 * 10000;  // 200 ms em unidades de 100 ns
constexpr DWORD kActivateTimeoutMs = 5000;
constexpr DWORD kWaitTimeoutMs = 200;

// Recebe o resultado do ActivateAudioInterfaceAsync. Precisa ser agile (FtmBase).
class ActivationHandler
    : public RuntimeClass<RuntimeClassFlags<ClassicCom>, FtmBase, IActivateAudioInterfaceCompletionHandler> {
 public:
  ActivationHandler() { done_.Attach(CreateEventW(nullptr, TRUE, FALSE, nullptr)); }

  STDMETHOD(ActivateCompleted)(IActivateAudioInterfaceAsyncOperation* operation) override {
    HRESULT activateHr = E_FAIL;
    ComPtr<IUnknown> unknown;
    HRESULT hr = operation->GetActivateResult(&activateHr, &unknown);
    if (SUCCEEDED(hr)) hr = activateHr;
    if (SUCCEEDED(hr)) hr = unknown.As(&client_);
    hr_ = hr;
    SetEvent(done_.Get());
    return S_OK;
  }

  bool Valid() const { return done_.IsValid(); }
  HANDLE Done() const { return done_.Get(); }
  HRESULT Result(ComPtr<IAudioClient>& out) const {
    out = client_;
    return hr_;
  }

 private:
  Event done_;
  ComPtr<IAudioClient> client_;
  HRESULT hr_ = E_PENDING;
};

std::string Activate(DWORD pid, ComPtr<IAudioClient>& client) {
  AUDIOCLIENT_ACTIVATION_PARAMS params = {};
  params.ActivationType = AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK;
  params.ProcessLoopbackParams.ProcessLoopbackMode = PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE;
  params.ProcessLoopbackParams.TargetProcessId = pid;

  PROPVARIANT activateParams = {};
  activateParams.vt = VT_BLOB;
  activateParams.blob.cbSize = sizeof(params);
  activateParams.blob.pBlobData = reinterpret_cast<BYTE*>(&params);

  ComPtr<ActivationHandler> handler = Make<ActivationHandler>();
  if (!handler || !handler->Valid()) return HResultMessage("Criar handler de ativação", E_OUTOFMEMORY);

  ComPtr<IActivateAudioInterfaceAsyncOperation> operation;
  HRESULT hr = ActivateAudioInterfaceAsync(VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK, __uuidof(IAudioClient),
                                           &activateParams, handler.Get(), &operation);
  if (FAILED(hr)) return HResultMessage("ActivateAudioInterfaceAsync", hr);

  if (WaitForSingleObject(handler->Done(), kActivateTimeoutMs) != WAIT_OBJECT_0) {
    return HResultMessage("Ativação do áudio do processo (timeout)", HRESULT_FROM_WIN32(ERROR_TIMEOUT));
  }
  hr = handler->Result(client);
  if (FAILED(hr)) return HResultMessage("Ativação do áudio do processo", hr);
  return {};
}

std::string Initialize(IAudioClient* client, HANDLE packetEvent, ComPtr<IAudioCaptureClient>& capture) {
  // O cliente de process loopback não suporta GetMixFormat: o formato é pedido por nós
  // e o Windows converte (AUTOCONVERTPCM).
  WAVEFORMATEX format = {};
  format.wFormatTag = WAVE_FORMAT_IEEE_FLOAT;
  format.nChannels = ProcessLoopback::kChannels;
  format.nSamplesPerSec = ProcessLoopback::kSampleRate;
  format.wBitsPerSample = 32;
  format.nBlockAlign = static_cast<WORD>(format.nChannels * format.wBitsPerSample / 8);
  format.nAvgBytesPerSec = format.nSamplesPerSec * format.nBlockAlign;
  format.cbSize = 0;

  HRESULT hr = client->Initialize(AUDCLNT_SHAREMODE_SHARED,
                                  AUDCLNT_STREAMFLAGS_LOOPBACK | AUDCLNT_STREAMFLAGS_EVENTCALLBACK |
                                      AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY,
                                  kBufferDuration, 0, &format, nullptr);
  if (FAILED(hr)) return HResultMessage("IAudioClient::Initialize", hr);

  hr = client->SetEventHandle(packetEvent);
  if (FAILED(hr)) return HResultMessage("IAudioClient::SetEventHandle", hr);

  hr = client->GetService(IID_PPV_ARGS(&capture));
  if (FAILED(hr)) return HResultMessage("IAudioClient::GetService(IAudioCaptureClient)", hr);

  hr = client->Start();
  if (FAILED(hr)) return HResultMessage("IAudioClient::Start", hr);
  return {};
}

// Loop de captura. Retorna "" ao parar normalmente, ou a mensagem de erro.
std::string CaptureLoop(IAudioCaptureClient* capture, HANDLE stopEvent, HANDLE packetEvent,
                        const ProcessLoopback::DataCallback& onData) {
  constexpr size_t kChunk = ProcessLoopback::kChunkSamples;
  std::vector<float> pending;
  pending.reserve(kChunk * 8);
  const HANDLE waits[2] = {stopEvent, packetEvent};

  for (;;) {
    const DWORD wait = WaitForMultipleObjects(2, waits, FALSE, kWaitTimeoutMs);
    if (wait == WAIT_OBJECT_0) return {};
    if (wait == WAIT_FAILED) return HResultMessage("WaitForMultipleObjects", HRESULT_FROM_WIN32(GetLastError()));

    HRESULT hr = S_OK;
    UINT32 packetFrames = 0;
    while (SUCCEEDED(hr = capture->GetNextPacketSize(&packetFrames)) && packetFrames > 0) {
      BYTE* data = nullptr;
      UINT32 frames = 0;
      DWORD flags = 0;
      hr = capture->GetBuffer(&data, &frames, &flags, nullptr, nullptr);
      if (FAILED(hr)) break;

      const size_t samples = static_cast<size_t>(frames) * ProcessLoopback::kChannels;
      if ((flags & AUDCLNT_BUFFERFLAGS_SILENT) || data == nullptr) {
        pending.insert(pending.end(), samples, 0.0f);
      } else {
        const float* src = reinterpret_cast<const float*>(data);
        pending.insert(pending.end(), src, src + samples);
      }
      hr = capture->ReleaseBuffer(frames);
      if (FAILED(hr)) break;

      size_t offset = 0;
      while (pending.size() - offset >= kChunk) {
        onData(std::vector<float>(pending.begin() + offset, pending.begin() + offset + kChunk));
        offset += kChunk;
      }
      pending.erase(pending.begin(), pending.begin() + offset);
    }
    if (FAILED(hr)) return HResultMessage("Captura de áudio", hr);
  }
}

}  // namespace

std::string ProcessLoopback::Start(DWORD pid, DataCallback onData, ErrorCallback onError) {
  Stop();
  stopEvent_.Attach(CreateEventW(nullptr, TRUE, FALSE, nullptr));
  if (!stopEvent_.IsValid()) return HResultMessage("CreateEvent", HRESULT_FROM_WIN32(GetLastError()));

  std::promise<std::string> ready;
  std::future<std::string> result = ready.get_future();
  thread_ = std::thread(&ProcessLoopback::Run, this, pid, std::move(onData), std::move(onError), std::move(ready));

  std::string error = result.get();
  if (!error.empty()) {
    thread_.join();
    stopEvent_.Close();
  }
  return error;
}

void ProcessLoopback::Stop() {
  if (thread_.joinable()) {
    SetEvent(stopEvent_.Get());
    thread_.join();
  }
  stopEvent_.Close();
}

void ProcessLoopback::Run(DWORD pid, DataCallback onData, ErrorCallback onError, std::promise<std::string> ready) {
  ComScope com;  // destruído por último, depois dos objetos COM abaixo
  if (FAILED(com.hr())) {
    ready.set_value(HResultMessage("CoInitializeEx", com.hr()));
    return;
  }

  ComPtr<IAudioClient> client;
  ComPtr<IAudioCaptureClient> capture;
  Event packetEvent(CreateEventW(nullptr, FALSE, FALSE, nullptr));
  if (!packetEvent.IsValid()) {
    ready.set_value(HResultMessage("CreateEvent", HRESULT_FROM_WIN32(GetLastError())));
    return;
  }

  std::string error = Activate(pid, client);
  if (error.empty()) error = Initialize(client.Get(), packetEvent.Get(), capture);
  if (!error.empty()) {
    ready.set_value(error);
    return;
  }
  ready.set_value(std::string());

  error = CaptureLoop(capture.Get(), stopEvent_.Get(), packetEvent.Get(), onData);
  client->Stop();
  if (!error.empty() && onError) onError(error);
}
