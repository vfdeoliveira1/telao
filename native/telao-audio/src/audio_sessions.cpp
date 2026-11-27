#include "audio_sessions.h"

#include <audiopolicy.h>
#include <mmdeviceapi.h>
#include <wrl/client.h>
#include <wrl/wrappers/corewrappers.h>

#include <algorithm>
#include <thread>
#include <unordered_map>

#include "win_util.h"

using Microsoft::WRL::ComPtr;
using ProcessHandle = Microsoft::WRL::Wrappers::HandleT<Microsoft::WRL::Wrappers::HandleTraits::HANDLENullTraits>;

std::string ProcessName(DWORD pid) {
  ProcessHandle process(OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid));
  if (!process.IsValid()) return {};
  wchar_t path[MAX_PATH * 2];
  DWORD size = static_cast<DWORD>(sizeof(path) / sizeof(path[0]));
  if (!QueryFullProcessImageNameW(process.Get(), 0, path, &size)) return {};
  std::wstring full(path, size);
  const size_t slash = full.find_last_of(L"\\/");
  return WideToUtf8(slash == std::wstring::npos ? full : full.substr(slash + 1));
}

namespace {

std::string Collect(std::vector<AudioSessionInfo>& out) {
  ComPtr<IMMDeviceEnumerator> enumerator;
  HRESULT hr = CoCreateInstance(__uuidof(MMDeviceEnumerator), nullptr, CLSCTX_ALL, IID_PPV_ARGS(&enumerator));
  if (FAILED(hr)) return HResultMessage("CoCreateInstance(MMDeviceEnumerator)", hr);

  ComPtr<IMMDeviceCollection> devices;
  hr = enumerator->EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE, &devices);
  if (FAILED(hr)) return HResultMessage("EnumAudioEndpoints", hr);

  UINT deviceCount = 0;
  hr = devices->GetCount(&deviceCount);
  if (FAILED(hr)) return HResultMessage("IMMDeviceCollection::GetCount", hr);

  std::unordered_map<DWORD, size_t> byPid;
  for (UINT i = 0; i < deviceCount; ++i) {
    ComPtr<IMMDevice> device;
    if (FAILED(devices->Item(i, &device))) continue;
    ComPtr<IAudioSessionManager2> manager;
    if (FAILED(device->Activate(__uuidof(IAudioSessionManager2), CLSCTX_ALL, nullptr,
                                reinterpret_cast<void**>(manager.GetAddressOf())))) {
      continue;
    }
    ComPtr<IAudioSessionEnumerator> sessions;
    if (FAILED(manager->GetSessionEnumerator(&sessions))) continue;
    int sessionCount = 0;
    if (FAILED(sessions->GetCount(&sessionCount))) continue;

    for (int j = 0; j < sessionCount; ++j) {
      ComPtr<IAudioSessionControl> control;
      if (FAILED(sessions->GetSession(j, &control))) continue;
      ComPtr<IAudioSessionControl2> control2;
      if (FAILED(control.As(&control2))) continue;
      if (control2->IsSystemSoundsSession() == S_OK) continue;

      DWORD pid = 0;
      if (FAILED(control2->GetProcessId(&pid)) || pid == 0) continue;
      AudioSessionState state = AudioSessionStateInactive;
      if (FAILED(control->GetState(&state))) continue;
      if (state == AudioSessionStateExpired) continue;
      const bool active = state == AudioSessionStateActive;

      auto found = byPid.find(pid);
      if (found != byPid.end()) {
        out[found->second].active = out[found->second].active || active;
        continue;
      }
      std::string name = ProcessName(pid);
      if (name.empty()) name = "PID " + std::to_string(pid);
      byPid.emplace(pid, out.size());
      out.push_back({pid, std::move(name), active});
    }
  }

  std::sort(out.begin(), out.end(), [](const AudioSessionInfo& a, const AudioSessionInfo& b) {
    if (a.active != b.active) return a.active;
    return a.name < b.name;
  });
  return {};
}

}  // namespace

std::string ListAudioSessions(std::vector<AudioSessionInfo>& out) {
  // Thread própria para não depender do apartment COM da thread que chamou (o main do Electron é STA).
  std::string error;
  std::thread worker([&] {
    ComScope com;
    if (FAILED(com.hr())) {
      error = HResultMessage("CoInitializeEx", com.hr());
      return;
    }
    error = Collect(out);
  });
  worker.join();
  return error;
}
