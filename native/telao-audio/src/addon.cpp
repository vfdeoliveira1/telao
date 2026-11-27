// Exporta: start(pid, onData, onError?) / stop() / pidFromHwnd(hwnd) /
//          processName(pid) / listAudioSessions()

#include <windows.h>

#include <napi.h>

#include <cstdio>
#include <cstring>
#include <memory>

#include "audio_sessions.h"
#include "process_loopback.h"

namespace {

struct Payload {
  std::vector<float> samples;
  std::string error;
};

struct AddonState {
  ProcessLoopback capture;
  Napi::ThreadSafeFunction tsfn;
  bool hasTsfn = false;
  Napi::FunctionReference onError;

  // No teardown do env só paramos a thread; o próprio Node finaliza a TSFN.
  ~AddonState() { capture.Stop(); }
};

// Até 2 s de blocos na fila; se o JS travar, descarta em vez de acumular memória.
constexpr size_t kMaxQueue = 200;

void CallJs(Napi::Env env, Napi::Function onData, Payload* raw) {
  std::unique_ptr<Payload> payload(raw);
  if (env == nullptr) return;
  try {
    if (!payload->error.empty()) {
      auto* state = env.GetInstanceData<AddonState>();
      if (state && !state->onError.IsEmpty()) state->onError.Call({Napi::String::New(env, payload->error)});
      return;
    }
    if (onData.IsEmpty()) return;
    // Electron proíbe ArrayBuffer externo: copia para um buffer do V8.
    auto array = Napi::Float32Array::New(env, payload->samples.size());
    std::memcpy(array.Data(), payload->samples.data(), payload->samples.size() * sizeof(float));
    onData.Call({array});
  } catch (const Napi::Error& err) {
    std::fprintf(stderr, "[audio] erro no callback JS: %s\n", err.Message().c_str());
  }
}

void StopInternal(AddonState* state) {
  state->capture.Stop();  // depois disso a thread não chama mais a TSFN
  if (state->hasTsfn) {
    state->tsfn.Release();
    state->hasTsfn = false;
  }
  state->onError.Reset();
}

Napi::Value Start(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  if (info.Length() < 2 || !info[0].IsNumber() || !info[1].IsFunction()) {
    throw Napi::TypeError::New(env, "uso: start(pid, onData, onError?)");
  }
  const int64_t pidValue = info[0].As<Napi::Number>().Int64Value();
  if (pidValue <= 0 || pidValue > 0xFFFFFFFFLL) throw Napi::RangeError::New(env, "pid inválido");
  const DWORD pid = static_cast<DWORD>(pidValue);

  auto* state = env.GetInstanceData<AddonState>();
  StopInternal(state);

  state->tsfn = Napi::ThreadSafeFunction::New(env, info[1].As<Napi::Function>(), "telao-audio", kMaxQueue, 1);
  state->tsfn.Unref(env);  // não segura o processo aberto
  state->hasTsfn = true;
  if (info.Length() >= 3 && info[2].IsFunction()) state->onError = Napi::Persistent(info[2].As<Napi::Function>());

  Napi::ThreadSafeFunction tsfn = state->tsfn;
  const std::string error = state->capture.Start(
      pid,
      [tsfn](std::vector<float>&& samples) mutable {
        auto* payload = new Payload{std::move(samples), {}};
        if (tsfn.NonBlockingCall(payload, CallJs) != napi_ok) delete payload;
      },
      [tsfn](const std::string& message) mutable {
        auto* payload = new Payload{{}, message};
        if (tsfn.NonBlockingCall(payload, CallJs) != napi_ok) delete payload;
      });

  if (!error.empty()) {
    StopInternal(state);
    throw Napi::Error::New(env, error);
  }
  return env.Undefined();
}

Napi::Value Stop(const Napi::CallbackInfo& info) {
  StopInternal(info.Env().GetInstanceData<AddonState>());
  return info.Env().Undefined();
}

Napi::Value PidFromHwnd(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  uint64_t value = 0;
  if (info.Length() >= 1 && info[0].IsBigInt()) {
    bool lossless = false;
    value = info[0].As<Napi::BigInt>().Uint64Value(&lossless);
    if (!lossless) return env.Null();
  } else if (info.Length() >= 1 && info[0].IsNumber()) {
    const int64_t n = info[0].As<Napi::Number>().Int64Value();
    if (n <= 0) return env.Null();
    value = static_cast<uint64_t>(n);
  } else {
    throw Napi::TypeError::New(env, "uso: pidFromHwnd(hwnd: bigint | number)");
  }

  HWND hwnd = reinterpret_cast<HWND>(static_cast<uintptr_t>(value));
  if (!IsWindow(hwnd)) return env.Null();
  DWORD pid = 0;
  GetWindowThreadProcessId(hwnd, &pid);
  return pid ? Napi::Number::New(env, pid) : env.Null();
}

Napi::Value ProcessNameJs(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  if (info.Length() < 1 || !info[0].IsNumber()) throw Napi::TypeError::New(env, "uso: processName(pid)");
  const std::string name = ProcessName(info[0].As<Napi::Number>().Uint32Value());
  return name.empty() ? env.Null() : Napi::String::New(env, name);
}

Napi::Value ListAudioSessionsJs(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  std::vector<AudioSessionInfo> sessions;
  const std::string error = ListAudioSessions(sessions);
  if (!error.empty()) throw Napi::Error::New(env, error);

  Napi::Array result = Napi::Array::New(env, sessions.size());
  for (size_t i = 0; i < sessions.size(); ++i) {
    Napi::Object item = Napi::Object::New(env);
    item.Set("pid", Napi::Number::New(env, sessions[i].pid));
    item.Set("name", Napi::String::New(env, sessions[i].name));
    item.Set("active", Napi::Boolean::New(env, sessions[i].active));
    result.Set(static_cast<uint32_t>(i), item);
  }
  return result;
}

Napi::Object Init(Napi::Env env, Napi::Object exports) {
  env.SetInstanceData(new AddonState());
  exports.Set("start", Napi::Function::New(env, Start, "start"));
  exports.Set("stop", Napi::Function::New(env, Stop, "stop"));
  exports.Set("pidFromHwnd", Napi::Function::New(env, PidFromHwnd, "pidFromHwnd"));
  exports.Set("processName", Napi::Function::New(env, ProcessNameJs, "processName"));
  exports.Set("listAudioSessions", Napi::Function::New(env, ListAudioSessionsJs, "listAudioSessions"));
  return exports;
}

}  // namespace

NODE_API_MODULE(telao_audio, Init)
