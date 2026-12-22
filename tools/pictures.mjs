// npm run pictures [-- group ...]: remakes the DIY option pictures (src/assets/pictures) from the real game.
// Starts its own Vite server and the installed Chrome; groups run three at a time. `--out dir` writes elsewhere.
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { createServer } from 'vite';
import { chromium } from '@playwright/test';

const root = fileURLToPath(new URL('..', import.meta.url)), args = process.argv.slice(2);
const o = args.indexOf('--out'), out = o >= 0 ? args.splice(o, 2)[1] : join(root, 'src/assets/pictures');
mkdirSync(out, { recursive: true });
const server = await createServer({ root, configFile: join(root, 'vite.config.ts'), logLevel: 'error', server: { port: 5197, strictPort: true, hmr: false, watch: null } });
await server.listen();
const browser = await chromium.launch({ channel: 'chrome', args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
let bad = 0;
const open = async () => {
  const page = await browser.newPage({ viewport: { width: 400, height: 400 } });
  page.on('pageerror', (e) => { bad++; console.error('page error:', String(e)); });
  await page.goto('http://127.0.0.1:5197/tools/pictures.html');
  // Vite may bundle three again on the first visit and then serve the page's old imports as errors: load it once more.
  const up = () => page.waitForFunction(() => window.groups, null, { timeout: 15000 });
  await up().catch(async () => { await page.reload(); await up(); });
  return page;
};
const file = join(out, 'index.json'), index = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
const first = await open(), queue = args.length ? args : await first.evaluate(() => window.groups);
const work = async (page) => {
  for (let g = queue.shift(); g; g = queue.shift()) {
    const [name, ids] = g.split(':'), t = Date.now();
    const r = await page.evaluate(([n, only]) => window.sheet(n, only), [name, ids?.split(',')]);
    const data = Buffer.from(r.url.split(',')[1], 'base64');
    writeFileSync(join(out, `${name}.webp`), data);
    index[name] = { cols: r.cols, ids: r.ids };
    console.log(`${name}: ${r.ids.length} pictures, ${(data.length / 1024).toFixed(0)} kB, ${((Date.now() - t) / 1000).toFixed(0)} s${r.notes.length ? '\n  ' + r.notes.join('\n  ') : ''}`);
  }
};
await Promise.all([first, ...(queue.length > 1 ? [await open()] : []), ...(queue.length > 2 ? [await open()] : [])].map(work));
writeFileSync(file, JSON.stringify(Object.fromEntries(Object.entries(index).sort()), null, 1) + '\n');
await browser.close(); await server.close();
process.exit(bad ? 1 : 0);
