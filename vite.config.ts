import { defineConfig } from 'vite';

export default defineConfig({
  // Relative asset paths, so the build works at a sub-path (GitHub Pages: /crikey-karts/).
  base: './',
  server: { port: 5173, strictPort: true, host: true },
  build: { target: 'es2022', sourcemap: true },
});
