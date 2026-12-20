/// <reference types="vitest/config" />
import { defineConfig } from 'vite';

// Relative base so the build runs from any static host path (GitHub Pages, a sub-folder, file servers).
export default defineConfig({
  base: './',
  build: { target: 'es2022', chunkSizeWarningLimit: 1500, sourcemap: false },
  worker: { format: 'es' },
  server: { host: '127.0.0.1', port: 5183, strictPort: true },
  preview: { host: '127.0.0.1', port: 4183, strictPort: true },
  test: { include: ['tests/**/*.test.ts'], testTimeout: 180000, environment: 'node' },
});
