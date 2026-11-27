import { defineConfig } from 'vite';

export default defineConfig({
  // GitHub Pages: https://vfdeoliveira1.github.io/telao/
  base: '/telao/',
  server: { port: 5173, strictPort: true },
  build: { outDir: 'dist', target: 'es2022' },
});
