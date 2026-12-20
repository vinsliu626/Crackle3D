// Mobile end-to-end (Pixel 7 emulation: touch, 412×915 CSS px, DPR 2.625). Touches are real CDP touch events,
// so the page sees Pointer Events with pointerType 'touch', exactly like a phone.
import { test, expect, Page, CDPSession } from '@playwright/test';
import { open, stats, toy, shot, record, noErrors } from './helpers';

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
