// Mobile end-to-end (Pixel 7 emulation: touch, 412×915 CSS px, DPR 2.625). Touches are real CDP touch events,
// so the page sees Pointer Events with pointerType 'touch', exactly like a phone.
import { test, expect, Page, CDPSession } from '@playwright/test';
import { draft, open, seen, stats, toy, shot, ready, record, noErrors } from './helpers';

type Pt = { x: number; y: number };
async function touch(cdp: CDPSession, type: 'touchStart' | 'touchMove' | 'touchEnd', pts: Pt[]): Promise<void> {
  await cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map((p, id) => ({ x: p.x, y: p.y, id, radiusX: 8, radiusY: 8, force: 0.5 })) });
}
/** Two fingers moving from a0/b0 to a1/b1 in `steps` frames. */
async function twoFinger(page: Page, cdp: CDPSession, a0: Pt, b0: Pt, a1: Pt, b1: Pt, steps: number, holdMs: number): Promise<string> {
  await touch(cdp, 'touchStart', [a0]);
  await touch(cdp, 'touchStart', [a0, b0]);
  let mode = '';
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    await touch(cdp, 'touchMove', [{ x: a0.x + (a1.x - a0.x) * t, y: a0.y + (a1.y - a0.y) * t }, { x: b0.x + (b1.x - b0.x) * t, y: b0.y + (b1.y - b0.y) * t }]);
    await page.waitForTimeout(30);
    if (i === steps) mode = await page.evaluate(() => window.__crackle.mode());
  }
  await page.waitForTimeout(holdMs);
  await touch(cdp, 'touchEnd', []);
  return mode;
}

test('mobile: long-press dents and cracks, pinch-in squeezes, pinch-out stretches, two-finger drag orbits', async ({ page }) => {
  const errors = await open(page, '#/play');
  const cdp = await page.context().newCDPSession(page);
  await shot(page, 'm1-play');
  const p = await toy(page);
  // One-finger long press.
  await touch(cdp, 'touchStart', [p]);
  await page.waitForTimeout(400);
  expect(await page.evaluate(() => window.__crackle.mode())).toBe('press');
  await page.waitForTimeout(2200);
  await shot(page, 'm2-longpress');
  await touch(cdp, 'touchEnd', []);
  const s1 = await stats(page);
  expect(s1.cracks).toBeGreaterThan(0);
  const audio = await page.evaluate(() => window.__crackle.audio());
  expect(audio.ctx).toBe('running');
  // Pinch-in → two-sided squeeze.
  await page.getByRole('button', { name: '重置' }).tap();
  await page.waitForTimeout(400);
  const modeIn = await twoFinger(page, cdp, { x: p.x - 140, y: p.y + 40 }, { x: p.x + 140, y: p.y + 40 }, { x: p.x - 60, y: p.y + 40 }, { x: p.x + 60, y: p.y + 40 }, 20, 1200);
  expect(modeIn).toBe('two-squeeze');
  const s2 = await stats(page);
  expect(s2.events.Compression).toBeGreaterThan(0);
  // Pinch-out on the toy → pinch and stretch.
  await page.getByRole('button', { name: '重置' }).tap();
  await page.waitForTimeout(400);
  const modeOut = await twoFinger(page, cdp, { x: p.x - 25, y: p.y + 30 }, { x: p.x + 25, y: p.y + 30 }, { x: p.x - 120, y: p.y + 10 }, { x: p.x + 120, y: p.y + 10 }, 20, 600);
  expect(modeOut).toBe('two-stretch');
  const s3 = await stats(page);
  expect(s3.events.Stretch).toBeGreaterThan(0);
  // Two fingers moving together → camera orbit.
  const modeOrbit = await twoFinger(page, cdp, { x: 120, y: 200 }, { x: 260, y: 200 }, { x: 200, y: 260 }, { x: 340, y: 260 }, 15, 100);
  expect(modeOrbit).toBe('two-orbit');
  await page.waitForTimeout(600);
  await shot(page, 'm3-after-gestures');
  // DIY panel is a bottom sheet that leaves the toy visible.
  await page.goto('./#/diy');
  await page.waitForTimeout(1500);
  const sheet = await page.locator('.panel').boundingBox();
  expect(sheet!.y).toBeGreaterThan(300);
  await shot(page, 'm4-diy-sheet');
  await page.goto('./#/home');
  await page.waitForTimeout(1000);
  await shot(page, 'm5-home');
  record('mobile', { longPressCracks: s1.cracks, modeIn, modeOut, modeOrbit, compression: s2.events.Compression, stretch: s3.events.Stretch, quality: s1.quality, gl: await page.evaluate(() => window.__crackle.gl()) });
  noErrors(errors);
});

// The whole of making a toy with one finger on a phone: every step of the workbench, by touch, ending in the toy that was
// made being squeezed until it breaks and put away.
test('mobile: a toy made from nothing by touch: mold, core, stir and pour, inject, demold, coat, paint, decorate, play, put away', async ({ page }) => {
  const errors = await open(page, '#/diy');
  const cdp = await page.context().newCDPSession(page);
  const tap = (name: string | RegExp, exact = true) => page.locator('.panel').getByRole('button', { name, exact }).first().tap();
  const take = (tool: string) => page.locator('.rack').getByRole('button', { name: tool, exact: true }).tap();
  const step = async (name: string) => { await page.locator('.steps .step', { hasText: name }).tap(); await page.waitForTimeout(250); await ready(page); await page.waitForTimeout(350); };
  const station = () => page.evaluate(() => window.__crackle.bench());
  // From one place to the next a finger needs a moment. A tap within some 60 ms of a stroke is taken by the browser for a
  // hand that stops a scroll, and gives no click.
  const lift = () => page.waitForTimeout(250);
  const press = async (x: number, y: number, ms: number) => { await touch(cdp, 'touchStart', [{ x, y }]); await page.waitForTimeout(ms); await touch(cdp, 'touchEnd', []); };
  const stroke = async (pts: Pt[], n = 12) => {
    await touch(cdp, 'touchStart', [pts[0]]);
    for (let k = 1; k < pts.length; k++) for (let i = 1; i <= n; i++) { await touch(cdp, 'touchMove', [{ x: pts[k - 1].x + ((pts[k].x - pts[k - 1].x) * i) / n, y: pts[k - 1].y + ((pts[k].y - pts[k - 1].y) * i) / n }]); await page.waitForTimeout(16); }
    await touch(cdp, 'touchEnd', []); await lift();
  };
  await page.getByRole('button', { name: '新做一个' }).tap(); await ready(page, 'ball');
  await tap('爱心'); await ready(page, 'heart');
  await step('调填充'); await tap('奶油胶'); await draft(page, (r) => r.filler.type === 'cream');
  // The bowl, in the part of the screen the sheet leaves free.
  await step('搅拌倒模');
  await expect.poll(async () => (await station())?.kind).toBe('bowl');
  const c = { x: 206, y: 225 };
  await take('搅拌碗'); await page.waitForTimeout(500);
  await press(c.x, c.y, 1200);
  await shot(page, 'm6-bowl');
  await take('搅拌棒');
  await touch(cdp, 'touchStart', [c]);
  for (let i = 0; i < 150; i++) { const a = i * 0.25, r = 45 + 30 * Math.sin(i * 0.06); await touch(cdp, 'touchMove', [{ x: c.x + r * Math.cos(a), y: c.y + 0.6 * r * Math.sin(a) }]); await page.waitForTimeout(12); }
  await touch(cdp, 'touchEnd', []); await lift();
  await tap('倒进模具');
  await expect.poll(async () => (await station())?.kind, { timeout: 15_000 }).toBe('pour');
  await page.waitForTimeout(500);
  let p = await toy(page);
  await touch(cdp, 'touchStart', [p]);
  await expect.poll(async () => (await station())!.volume, { timeout: 20_000, intervals: [30] }).toBeGreaterThan(0.9);
  await shot(page, 'm7-pour');
  await touch(cdp, 'touchEnd', []);
  await tap('倒好了'); await ready(page);
  await step('包夹心'); await take('注射器'); await ready(page); await page.waitForTimeout(500);
  p = await toy(page);
  await press(p.x, p.y + 10, 1300);
  await page.waitForFunction(() => window.__crackle.ready() && window.__crackle.stats().sacs.length === 1, null, { timeout: 20_000 });
  await shot(page, 'm8-inject');
  await step('脱模'); await page.waitForTimeout(500);
  p = await toy(page);
  for (const s of [1, -1]) await stroke([{ x: p.x + s * 50, y: p.y }, { x: p.x + s * 190, y: p.y }], 45);
  if (!(await page.getByRole('button', { name: '重新合上模具' }).isVisible())) await tap('帮我脱模');
  await shot(page, 'm9-demold');
  // Solid again after the see-through filling step: the pale core shows where the red filling was seen through it.
  p = await toy(page);
  await expect.poll(async () => (await seen(page, p.x, p.y + 10))[1], { timeout: 5000 }).toBeGreaterThan(150);
  await step('裹脆壳'); await tap('巧克力壳'); await draft(page, (r) => r.shells[0].type === 'chocolate');
  await step('涂颜色'); await page.waitForTimeout(300);
  p = await toy(page);
  await stroke([{ x: p.x - 70, y: p.y + 10 }, { x: p.x + 70, y: p.y + 30 }]);
  const painted = await draft(page, (r) => r.paint.length > 3);
  await shot(page, 'm10-painted');
  await step('贴装饰'); await tap('星星');
  await page.touchscreen.tap(p.x, p.y + 40);
  const d = await draft(page, (r) => r.decor.placed.length > 0);
  await page.waitForTimeout(500); await shot(page, 'm11-decorated');
  // What the finger touched stays under the finger: the sheet folds away and comes back.
  await page.getByRole('button', { name: '收起或展开面板' }).tap(); await page.waitForTimeout(400);
  const low = (await page.locator('.panel').boundingBox())!; await shot(page, 'm12-folded');
  expect(low.y).toBeGreaterThan(560);
  await page.getByRole('button', { name: '收起或展开面板' }).tap(); await page.waitForTimeout(400);
  await step('完成'); await tap('开始捏'); await page.waitForTimeout(500); await ready(page); await page.waitForTimeout(800);
  p = await toy(page);
  const mode = await twoFinger(page, cdp, { x: p.x - 150, y: p.y + 40 }, { x: p.x + 150, y: p.y + 40 }, { x: p.x - 45, y: p.y + 40 }, { x: p.x + 45, y: p.y + 40 }, 24, 3200);
  expect(mode).toBe('two-squeeze');
  const s = await stats(page);
  await shot(page, 'm13-squeezed');
  expect(s.cracks).toBeGreaterThan(20); expect(s.decor!.n).toBe(d.decor.placed.length); expect(s.sacs.length).toBe(1);
  // Nothing on the play screen lies on top of something else.
  const boxes = await page.evaluate(() => ['.hud .side', '.hud .meter', '.hud .stat', '.hud .hint', '.hud .toolstrip'].map((q) => { const b = document.querySelector(q)!.getBoundingClientRect(); return [q, b.top, b.bottom] as const; }));
  for (let i = 1; i < boxes.length; i++) expect(boxes[i][1], `${boxes[i - 1][0]} / ${boxes[i][0]}`).toBeGreaterThanOrEqual(boxes[i - 1][2] - 1);
  await page.getByRole('button', { name: '存进度' }).tap(); await expect(page.locator('.toast')).toContainText('存好了');
  await page.goto('./#/collection'); await expect(page.locator('.card')).toContainText('捏到一半'); await page.waitForTimeout(400); await shot(page, 'm14-collection');
  await page.goto('./#/demos'); await page.waitForTimeout(700); await shot(page, 'm15-demos');
  record('mobile-diy', { dabs: painted.paint.length, placed: d.decor.placed.length, sac: d.fillings[0].rx, cracks: s.cracks, burst: s.sacs[0].burst, spilled: s.particles, physMs: s.physMs, quality: s.quality });
  noErrors(errors);
});
