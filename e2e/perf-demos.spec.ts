// What the heavier toys and the wide tools cost, measured in the running game at its own choice of quality for this
// machine. Run it alone. The numbers go to e2e/results/report.json with the GPU, the quality and the window size.
import { test, expect, Page } from '@playwright/test';
import { open, stats, toy, record, ready, type Stats } from './helpers';

const watch = async (page: Page, ms: number): Promise<Stats[]> => { const l: Stats[] = []; for (let i = 0; i < ms / 250; i++) { await page.waitForTimeout(250); l.push(await stats(page)); } return l; };
const mean = (l: Stats[], k: 'physMs' | 'fps' | 'mainMs' | 'stepsPerSec') => +(l.reduce((a, s) => a + s[k], 0) / l.length).toFixed(1), most = (l: Stats[], k: 'physMs') => +Math.max(...l.map((s) => s[k])).toFixed(1);
const sum = (l: Stats[]) => ({ physMs: mean(l, 'physMs'), physMsWorst: most(l, 'physMs'), fps: mean(l, 'fps'), steps: mean(l, 'stepsPerSec'), mainMs: mean(l, 'mainMs') });

test('every demo: at rest, squeezed, and after', async ({ page }) => {
  test.setTimeout(400_000);
  await open(page, '#/demos');
  const out: Record<string, unknown> = {};
  const n = await page.locator('.card.demo').count();
  for (let i = 0; i < n; i++) {
    await page.goto('./#/demos');
    const card = page.locator('.card.demo').nth(i), name = await card.locator('h3').innerText();
    await card.getByRole('button', { name: /^玩/ }).click(); await page.waitForTimeout(300); await ready(page); await page.waitForTimeout(1200);
    const rest = await watch(page, 1000), p = await toy(page);
    await page.mouse.move(p.x, p.y); await page.keyboard.down('Space');
    const squeeze = await watch(page, 3000); await page.keyboard.up('Space');
    const after = await watch(page, 1500), last = after.at(-1)!;
    out[name] = { rest: sum(rest), squeeze: sum(squeeze), after: sum(after), cracks: last.cracks, frags: last.frags, spilled: last.particles };
  }
  record('perfDemos', { gl: await page.evaluate(() => window.__crackle.gl()), quality: (await stats(page)).quality, window: '1280x800@1x', toys: out });
  expect(Object.keys(out).length).toBe(15);
});

test('every hand tool on the default toy', async ({ page }) => {
  test.setTimeout(300_000);
  await open(page, '#/play');
  const out: Record<string, unknown> = {}, tools = await page.locator('.toolstrip .tool span').allInnerTexts();
  for (const name of tools) {
    await page.getByRole('button', { name: '重置' }).click(); await page.waitForTimeout(500);
    await page.locator('.toolstrip .tool', { hasText: name }).click();
    const p = await toy(page);
    await page.mouse.move(p.x - 60, p.y - 20); await page.mouse.down();
    const l: Stats[] = [];
    for (let i = 0; i < 12; i++) { await page.mouse.move(p.x - 60 + i * 11, p.y - 20 + i * 4, { steps: 4 }); await page.waitForTimeout(180); l.push(await stats(page)); }
    await page.mouse.up();
    out[name] = sum(l);
  }
  record('perfTools', { gl: await page.evaluate(() => window.__crackle.gl()), quality: (await stats(page)).quality, window: '1280x800@1x', tools: out });
});
