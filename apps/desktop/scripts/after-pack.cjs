// electron-builder afterPack (Linux): troca o executável por um script que decide se precisa
// de --no-sandbox.
//
// O AppImage não consegue usar o chrome-sandbox com SUID (o AppImage é montado com nosuid),
// então o Chromium depende de "user namespaces". Distros que bloqueiam isso (Ubuntu 24.04+
// via AppArmor, ou kernel.unprivileged_userns_clone=0) fazem o app fechar na hora. Nesses
// casos — e só neles — o app abre com --no-sandbox. O isolamento do Electron (contextIsolation,
// sandbox do preload) continua valendo; perde-se só a camada de sandbox do sistema.

const fs = require('node:fs');
const path = require('node:path');

exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'linux') return;
  const exe = context.packager.executableName; // "telao"
  const dir = context.appOutDir;
  const real = path.join(dir, `${exe}.bin`);
  fs.renameSync(path.join(dir, exe), real);

  const script = `#!/bin/sh
# Inicia o Telão; usa --no-sandbox só onde o sistema bloqueia o sandbox do Chromium.
HERE="$(dirname "$(readlink -f "$0")")"
NEEDS_NO_SANDBOX=0
if [ "$(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>/dev/null)" = "1" ]; then
  NEEDS_NO_SANDBOX=1
fi
if [ "$(cat /proc/sys/kernel/unprivileged_userns_clone 2>/dev/null)" = "0" ]; then
  NEEDS_NO_SANDBOX=1
fi
if [ "$NEEDS_NO_SANDBOX" = "1" ]; then
  exec "$HERE/${exe}.bin" --no-sandbox "$@"
fi
exec "$HERE/${exe}.bin" "$@"
`;
  const wrapper = path.join(dir, exe);
  fs.writeFileSync(wrapper, script, { mode: 0o755 });
  console.log(`  • after-pack: ${exe} → script de inicialização (sandbox automático)`);
};
