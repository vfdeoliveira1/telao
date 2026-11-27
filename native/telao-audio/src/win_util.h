#pragma once

#include <windows.h>
#include <objbase.h>

#include <string>

// Converte UTF-16 → UTF-8.
std::string WideToUtf8(const std::wstring& wide);

// "<what> falhou (0x8889000A): <mensagem do sistema>"
std::string HResultMessage(const char* what, HRESULT hr);

// CoInitializeEx(MTA) com RAII.
class ComScope {
 public:
  ComScope() : hr_(CoInitializeEx(nullptr, COINIT_MULTITHREADED)) {}
  ~ComScope() {
    if (SUCCEEDED(hr_)) CoUninitialize();
  }
  ComScope(const ComScope&) = delete;
  ComScope& operator=(const ComScope&) = delete;
  HRESULT hr() const { return hr_; }

 private:
  HRESULT hr_;
};
