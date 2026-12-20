// Performance capture: for every quality level, on a freshly loaded page, idle then a held press then release,
// sampled from the running game. Everything recorded here is measured in this browser on this machine; the GPU
// renderer string, viewport and device pixel ratio are stored with the numbers.
import { test, expect, Browser } from '@playwright/test';
import { open, stats, toy, record, Stats } from './helpers';

const QUALITIES = ['low', 'medium', 'high', 'ultra'] as const;

function summarize(samples: Stats[]) {
  const pick = (k: keyof Stats) => samples.map((s) => Number(s[k]));
  const avg = (a: number[]) => a.reduce((x, y) => x + y, 0) / Math.max(1, a.length);
  return {
    fps: { avg: +avg(pick('fps')).toFixed(1), min: +Math.min(...pick('fps')).toFixed(1) },
    frameMs: +avg(pick('frameMs')).toFixed(2),
    physMsPerStep: +avg(pick('physMs')).toFixed(2),
    stepsPerSec: +avg(pick('stepsPerSec')).toFixed(1),
    renderScale: { avg: +avg(pick('scale')).toFixed(2), min: +Math.min(...pick('scale')).toFixed(2) },
    solverMs: +avg(pick('stepMs')).toFixed(2), shellMs: +avg(pick('shellMs')).toFixed(2), fragMs: +avg(pick('fragMs')).toFixed(2),
    cracksEnd: samples[samples.length - 1].cracks, fragsEnd: samples[samples.length - 1].frags,
  };
}

async function measure(browser: Browser, dpr: number, q: string) {
  // A new context per run: fresh page, fresh storage, the quality set before the app starts.
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: dpr });
  await ctx.addInitScript((qq) => { try { localStorage.setItem('crackle.quality', qq); } catch { /* about:blank */ } }, q);
  const page = await ctx.newPage();
  await open(page, '#/play');
  await page.waitForTimeout(2500);
  const first = await stats(page);
  expect(first.quality).toBe(q);
  expect(first.cracks).toBe(0);
  const idle: Stats[] = [];
  for (let i = 0; i < 8; i++) { await page.waitForTimeout(500); idle.push(await stats(page)); }
  const p = await toy(page);
  await page.mouse.move(p.x, p.y);
  await page.mouse.down();
  const press: Stats[] = [];
  for (let i = 0; i < 8; i++) { await page.waitForTimeout(500); press.push(await stats(page)); }
  await page.mouse.up();
  const after: Stats[] = [];
  for (let i = 0; i < 6; i++) { await page.waitForTimeout(500); after.push(await stats(page)); }
  await page.screenshot({ path: `e2e/results/perf-${q}-dpr${dpr}.png` });
  const gl = await page.evaluate(() => window.__crackle.gl());
  const canvas = await page.evaluate(() => { const c = document.getElementById('gl') as HTMLCanvasElement; return { w: c.width, h: c.height }; });
  await ctx.close();
  return { gl, canvasPx: canvas, idle: summarize(idle), press: summarize(press), afterRelease: summarize(after) };
}

test('performance per quality level and pixel ratio (fresh page each: idle, 4 s held press, release)', async ({ browser }) => {
  test.setTimeout(900_000);
  // Warm-up run (discarded) so the first measured run is not penalised for going first.
  await measure(browser, 1, 'medium');
  const out: Record<string, unknown> = {};
  for (const dpr of [1, 2]) for (const q of QUALITIES) out[`${q}@${dpr}x`] = await measure(browser, dpr, q);
  out.cores = await (async () => { const c = await browser.newContext(); const pg = await c.newPage(); const n = await pg.evaluate(() => navigator.hardwareConcurrency); const ua = await pg.evaluate(() => navigator.userAgent); await c.close(); return { cores: n, userAgent: ua }; })();
  record('perf', out);
});
