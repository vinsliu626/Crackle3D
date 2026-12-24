// Performance capture: for every quality level and both physics placements (Web Worker, the default, and the main
// thread via ?physics=main), on a freshly loaded page, idle then a held press then release, sampled from the running game. Everything recorded here is measured in this browser on this machine; the GPU
// renderer string, viewport and device pixel ratio are stored with the numbers.
// Each run also stores how busy all cores were (`cpu`, %, the game's own share included): other programs on the machine
// slow the solver down, and a run made then says so. PERF_ONLY="high@1x/worker,low@2x/main" measures only those again
// and puts them in place of the old ones.
import { test, expect, Browser } from '@playwright/test';
import { cpus } from 'node:os';
import { open, stats, toy, record, recorded, Stats } from './helpers';

const ONLY = process.env.PERF_ONLY?.split(',');
const cpuTimes = () => cpus().reduce((a, c) => { const t = c.times; a.idle += t.idle; a.all += t.idle + t.user + t.sys + t.irq + t.nice; return a; }, { idle: 0, all: 0 });

const QUALITIES = ['low', 'medium', 'high', 'ultra'] as const;

function summarize(samples: Stats[]) {
  const pick = (k: keyof Stats) => samples.map((s) => Number(s[k]));
  const avg = (a: number[]) => a.reduce((x, y) => x + y, 0) / Math.max(1, a.length);
  return {
    fps: { avg: +avg(pick('fps')).toFixed(1), min: +Math.min(...pick('fps')).toFixed(1) },
    frameMs: +avg(pick('frameMs')).toFixed(2),
    mainMs: +avg(pick('mainMs')).toFixed(2),
    physMsPerStep: +avg(pick('physMs')).toFixed(2),
    stepsPerSec: +avg(pick('stepsPerSec')).toFixed(1),
    renderScale: { avg: +avg(pick('scale')).toFixed(2), min: +Math.min(...pick('scale')).toFixed(2) },
    solverMs: +avg(pick('stepMs')).toFixed(2), shellMs: +avg(pick('shellMs')).toFixed(2), fragMs: +avg(pick('fragMs')).toFixed(2),
    cracksEnd: samples[samples.length - 1].cracks, fragsEnd: samples[samples.length - 1].frags,
  };
}

/** The game alone keeps this machine 18-28 % busy. Above `QUIET` something else is running: measured again, twice at most; the quietest run counts. */
const QUIET = 35;
async function measure(...a: Parameters<typeof once>): ReturnType<typeof once> {
  let best = await once(...a);
  for (let i = 0; i < 2 && best.cpu > QUIET; i++) { const r = await once(...a); if (r.cpu < best.cpu) best = r; }
  return best;
}

/** Opens the default toy, or with `recipe` a shared one that is squeezed from both sides (Space) instead of pressed. */
async function once(browser: Browser, dpr: number, q: string, physics: 'worker' | 'main', recipe?: object) {
  // A new context per run: fresh page, fresh storage, the quality set before the app starts.
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: dpr });
  await ctx.addInitScript((qq) => { try { localStorage.setItem('crackle.quality', qq); } catch { /* about:blank */ } }, q);
  const page = await ctx.newPage();
  await open(page, (physics === 'main' ? '?physics=main' : '') + (recipe ? '#/share/' + Buffer.from(JSON.stringify(recipe)).toString('base64url') : '#/play'));
  await page.waitForTimeout(2500);
  const first = await stats(page);
  expect(first.quality).toBe(q);
  expect(first.physics).toBe(physics);
  expect(first.cracks).toBe(0);
  const idle: Stats[] = [], c0 = cpuTimes();
  for (let i = 0; i < 8; i++) { await page.waitForTimeout(500); idle.push(await stats(page)); }
  const p = await toy(page);
  if (recipe) await page.keyboard.down('Space');
  else { await page.mouse.move(p.x, p.y); await page.mouse.down(); }
  const press: Stats[] = [];
  for (let i = 0; i < 8; i++) { await page.waitForTimeout(500); press.push(await stats(page)); }
  if (recipe) await page.keyboard.up('Space'); else await page.mouse.up();
  const after: Stats[] = [];
  for (let i = 0; i < 6; i++) { await page.waitForTimeout(500); after.push(await stats(page)); }
  const c1 = cpuTimes(), cpu = Math.round(100 * (1 - (c1.idle - c0.idle) / (c1.all - c0.all)));
  if (physics === 'worker') await page.screenshot({ path: `e2e/results/perf-${recipe ? 'filled-' : ''}${q}-dpr${dpr}.png` });
  const last = after[after.length - 1];
  const gl = await page.evaluate(() => window.__crackle.gl());
  const canvas = await page.evaluate(() => { const c = document.getElementById('gl') as HTMLCanvasElement; return { w: c.width, h: c.height }; });
  await ctx.close();
  return { physics, gl, cpu, canvasPx: canvas, particles: last.particles, sacsBurst: last.sacs.filter((x) => x.burst).length, idle: summarize(idle), press: summarize(press), afterRelease: summarize(after) };
}

test('performance per quality level, pixel ratio and physics placement (fresh page each: idle, 4 s held press, release)', async ({ browser }) => {
  test.setTimeout(1_800_000);
  // Warm-up run (discarded) so the first measured run is not penalised for going first.
  await measure(browser, 1, 'medium', 'worker');
  const out: Record<string, unknown> = ONLY ? recorded('perf') : {};
  // Worker and main-thread runs alternate per level so slow drift of the machine affects both alike.
  for (const dpr of [1, 2]) for (const q of QUALITIES) for (const ph of ['worker', 'main'] as const) if (!ONLY || ONLY.includes(`${q}@${dpr}x/${ph}`)) out[`${q}@${dpr}x/${ph}`] = await measure(browser, dpr, q, ph);
  out.cores = await (async () => { const c = await browser.newContext(); const pg = await c.newPage(); const n = await pg.evaluate(() => navigator.hardwareConcurrency); const ua = await pg.evaluate(() => navigator.userAgent); await c.close(); return { cores: n, userAgent: ua }; })();
  record('perf', out);
});

// While a mold switch rebuilds and settles the toy, how long does the page stop drawing? Longest gap between two
// animation frames, measured in the page, per switch; physics in the worker vs on the main thread.
test('page keeps drawing while the toy is rebuilt (mold switch), worker vs main thread', async ({ browser }) => {
  test.setTimeout(600_000);
  const SEQ = ['bear', 'ball', 'bunny', 'star', 'donut', 'ball'];
  const out: Record<string, unknown> = {};
  for (const physics of ['worker', 'main'] as const) {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    await open(page, (physics === 'main' ? '?physics=main' : '') + '#/diy');
    expect((await stats(page)).physics).toBe(physics);
    await page.getByRole('button', { name: '新做一个' }).click();
    await page.evaluate(() => {
      const w = window as unknown as { __gap: { last: number; max: number } };
      w.__gap = { last: performance.now(), max: 0 };
      const tick = (t: number) => { w.__gap.max = Math.max(w.__gap.max, t - w.__gap.last); w.__gap.last = t; requestAnimationFrame(tick); };
      requestAnimationFrame(tick);
    });
    const rows: { mold: string; idleGapMs: number; maxFrameGapMs: number; playableMs: number }[] = [];
    const resetGap = () => page.evaluate(() => { (window as unknown as { __gap: { max: number } }).__gap.max = 0; });
    const readGap = () => page.evaluate(() => Math.round((window as unknown as { __gap: { max: number } }).__gap.max));
    for (const id of SEQ) {
      const { MOLDS } = await import('../src/geometry/molds');
      const name = MOLDS.find((m) => m.id === id)!.name;
      await page.locator('.steps .step', { hasText: '选模具' }).click();
      await page.waitForTimeout(800);
      // Baseline: the longest frame gap over a similar window with nothing being rebuilt.
      await resetGap();
      await page.waitForTimeout(1400);
      const idleGapMs = await readGap();
      await resetGap();
      const t0 = Date.now();
      await page.locator('.molds .opt', { hasText: name }).first().click();
      // mold() is the toy on screen: built, and drawn once its shaders are ready.
      await page.waitForFunction((m) => window.__crackle.mold() === m && window.__crackle.ready(), id, { timeout: 30_000 });
      const playableMs = Date.now() - t0;
      await page.waitForTimeout(600);
      rows.push({ mold: id, idleGapMs, maxFrameGapMs: await readGap(), playableMs });
    }
    out[physics] = { gl: await page.evaluate(() => window.__crackle.gl()), rows };
    await ctx.close();
  }
  record('rebuild', out);
});

// The heaviest filling case: a full jam sac in the default foam ball with its sugar shell, squeezed until it bursts.
test('performance with a filling that bursts, per quality level', async ({ browser }) => {
  test.setTimeout(900_000);
  const recipe = {
    v: 2, name: '草莓爆浆', mold: 'ball',
    fillings: [{ type: 'jam', color: '#e0233f', x: 0, y: 0.9, z: 0, rx: 0.55, ry: 0.5, rz: 0.55, inner: null, sliders: { visc: 0.5, speed: 0.5, fill: 0.95, pressure: 0.5, wall: 0.45, burst: 0.3, clarity: 0.5 } }],
    shells: [{ type: 'sugar', color: '#ff8fa6', coverage: 'full', mode: 'solid', sliders: { hardness: 0.55, thickness: 0.45, brittle: 0.7, tough: 0.35, adhesion: 0.45 } }],
  };
  const out = (ONLY ? recorded('perfFilling') : {}) as Record<string, Awaited<ReturnType<typeof measure>>>;
  for (const q of QUALITIES) if (!ONLY || ONLY.includes(`filled:${q}`)) out[`${q}@1x/worker`] = await measure(browser, 1, q, 'worker', recipe);
  record('perfFilling', out);
  for (const q of QUALITIES) { expect(out[`${q}@1x/worker`].sacsBurst, q).toBe(1); expect(out[`${q}@1x/worker`].particles, q).toBeGreaterThan(20); }
});
