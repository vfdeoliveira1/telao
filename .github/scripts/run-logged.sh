#!/usr/bin/env bash
# Roda um comando; se falhar, publica o final da saída como anotação de erro do GitHub
# Actions (anotações são públicas, os logs completos exigem login).
#   uso: bash .github/scripts/run-logged.sh "<título>" <comando> [args...]
title="$1"
shift
log="$(mktemp)"
"$@" 2>&1 | tee "$log"
status=${PIPESTATUS[0]}
if [ "$status" -ne 0 ]; then
  tail_text="$(tail -n 80 "$log" | sed -e 's/%/%25/g' -e 's/\r/%0D/g' | awk '{printf "%s%%0A", $0}')"
  echo "::error title=${title} (exit ${status})::${tail_text}"
fi
rm -f "$log"
exit "$status"
