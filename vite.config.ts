/// <reference types="vitest/config" />
import { defineConfig } from 'vite';

// Relative base so the build runs from any static host path (GitHub Pages, a sub-folder, file servers).
export default defineConfig({
  base: './',
  build: { target: 'es2022', chunkSizeWarningLimit: 1500, sourcemap: false },
  worker: { format: 'es' },
  // Test output changes constantly while e2e runs; watching it kept a dev server busy and skewed the perf capture.
  server: { host: '127.0.0.1', port: 5183, strictPort: true, watch: { ignored: ['**/e2e/results/**', '**/e2e/.out/**', '**/tests/.fluid-log.txt'] } },
  preview: { host: '127.0.0.1', port: 4183, strictPort: true },
  test: { include: ['tests/**/*.test.ts'], testTimeout: 180000, environment: 'node' },
});
