#include "win_util.h"

#include <cstdio>

std::string WideToUtf8(const std::wstring& wide) {
  if (wide.empty()) return {};
  const int size = WideCharToMultiByte(CP_UTF8, 0, wide.data(), static_cast<int>(wide.size()), nullptr, 0,
                                       nullptr, nullptr);
  if (size <= 0) return {};
  std::string out(static_cast<size_t>(size), '\0');
  WideCharToMultiByte(CP_UTF8, 0, wide.data(), static_cast<int>(wide.size()), out.data(), size, nullptr, nullptr);
  return out;
}

std::string HResultMessage(const char* what, HRESULT hr) {
  wchar_t* buffer = nullptr;
  const DWORD len = FormatMessageW(
      FORMAT_MESSAGE_ALLOCATE_BUFFER | FORMAT_MESSAGE_FROM_SYSTEM | FORMAT_MESSAGE_IGNORE_INSERTS, nullptr,
      static_cast<DWORD>(hr), 0, reinterpret_cast<wchar_t*>(&buffer), 0, nullptr);
  std::wstring system;
  if (len && buffer) system.assign(buffer, len);
  if (buffer) LocalFree(buffer);
  while (!system.empty() && (system.back() == L'\r' || system.back() == L'\n' || system.back() == L' ' ||
                             system.back() == L'.')) {
    system.pop_back();
  }

  char code[16];
  std::snprintf(code, sizeof(code), "0x%08lX", static_cast<unsigned long>(hr));
  std::string msg = std::string(what) + " falhou (" + code + ")";
  if (!system.empty()) msg += ": " + WideToUtf8(system);
  return msg;
}
