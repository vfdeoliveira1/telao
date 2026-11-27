import { defineConfig, externalizeDepsPlugin } from 'electron-vite';

// Entradas padrão do electron-vite:
//   src/main/index.ts, src/preload/index.ts, src/renderer/index.html
export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
  },
  preload: {
    // preload com sandbox: true precisa ser um único arquivo CJS que só importa 'electron'
    plugins: [externalizeDepsPlugin()],
  },
  renderer: {
    build: { target: 'chrome130' },
  },
});
