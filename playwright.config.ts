import { defineConfig, devices } from '@playwright/test';

// End-to-end tests run against the production build served by `vite preview` (the same files a static host serves).
// Browser: the installed Google Chrome (`channel: 'chrome'`), so no browser download is needed; set PW_CHANNEL=msedge for Edge
// or PW_CHANNEL= (empty) for Playwright's bundled Chromium after `npx playwright install chromium`.
// GPU: Chromium is asked to use the real GPU through ANGLE/D3D11; every perf record stores the renderer string it actually
// got, so software-rendered numbers can never be mistaken for hardware ones.
const channel = process.env.PW_CHANNEL ?? 'chrome';
const gpuArgs = ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'];

export default defineConfig({
  testDir: 'e2e',
  outputDir: 'e2e/.out',
  timeout: 180_000,
  workers: 1,
  fullyParallel: false,
  reporter: [['list']],
  use: {
    actionTimeout: 15_000,
    baseURL: 'http://127.0.0.1:4183/',
    viewport: { width: 1280, height: 800 },
    channel: channel || undefined,
    launchOptions: { args: gpuArgs },
    trace: 'retain-on-failure',
  },
  webServer: { command: 'npm run build && npm run preview', url: 'http://127.0.0.1:4183/', reuseExistingServer: true, timeout: 240_000 },
  projects: [
    { name: 'desktop', use: { browserName: 'chromium' }, testIgnore: /mobile\.spec/ },
    { name: 'mobile', use: { ...devices['Pixel 7'], channel: channel || undefined, launchOptions: { args: gpuArgs } }, testMatch: /mobile\.spec/ },
  ],
});
