#pragma once

#include <windows.h>

#include <string>
#include <vector>

struct AudioSessionInfo {
  DWORD pid;
  std::string name;  // UTF-8
  bool active;
};

// Nome do executável (UTF-8), ou "" se não der para abrir o processo.
std::string ProcessName(DWORD pid);

// Processos com sessão de áudio em qualquer dispositivo de saída ativo.
// Roda numa thread MTA própria. Retorna "" em caso de sucesso, ou a mensagem de erro.
std::string ListAudioSessions(std::vector<AudioSessionInfo>& out);
