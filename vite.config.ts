import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  optimizeDeps: { exclude: ['spessasynth_lib', '@sqlite.org/sqlite-wasm'] },
  resolve: {
    alias: {
      buffer: 'buffer/',
    },
  },
  define: {
    global: 'globalThis',
  },
  server: { port: 5173 },
  worker: { format: 'es' },
});
