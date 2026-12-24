// The 3D workbench with real input against the production build: what is poured, dripped, stirred, pulled, injected, cut
// and piped by hand must end up in the recipe and in the running toy, by the amounts it was done.
import { test, expect, Page } from '@playwright/test';
import { open, stats, toy, shot, record, noErrors, draft, ready } from './helpers';

const take = (page: Page, tool: string) => page.locator('.rack').getByRole('button', { name: tool, exact: true }).click();
const step = async (page: Page, name: string) => { await page.locator('.steps .step', { hasText: name }).click(); await ready(page); };
const station = (page: Page) => page.evaluate(() => window.__crackle.bench());
const press = async (page: Page, x: number, y: number, ms: number) => { await page.mouse.move(x, y); await page.mouse.down(); await page.waitForTimeout(ms); await page.mouse.up(); };
const readout = (page: Page) => page.locator('.readout').innerText();
const percent = (s: string, name: string) => Number(new RegExp(name + '\\s*(\\d+)%').exec(s)?.[1] ?? NaN);

test('mix, pour, demold, cure: the core is what was poured and stirred, as full as it was poured, and sets under the lamp', async ({ page }) => {
  const errors = await open(page, '#/diy');
  await page.getByRole('button', { name: '新做一个' }).click();
  await ready(page, 'ball');
  await take(page, '搅拌碗');
  await page.waitForTimeout(800);
  expect((await station(page))!.kind).toBe('bowl');
  await page.locator('.panel').getByRole('button', { name: '倒空碗' }).click();
  // The middle of the bowl on screen: what the panel and the rack leave free.
  const c = { x: 514, y: 400 };
  await page.locator('.panel .opts').getByRole('button', { name: '奶油胶', exact: true }).click();
  await press(page, c.x, c.y, 2600);
  await page.locator('.panel .opts').getByRole('button', { name: '果冻', exact: true }).click();
  await press(page, c.x + 90, c.y, 1300);
  await page.waitForTimeout(300); // the reading is renewed every 0.15 s
  let t = await readout(page);
  const jelly = percent(t, '果冻');
  expect(jelly).toBeGreaterThan(12); expect(jelly).toBeLessThan(50);
  await take(page, '滴管');
  await page.locator('.pots').getByRole('button', { name: '蓝色颜料' }).click();
  await press(page, c.x - 90, c.y, 700);
  await page.locator('.pots').getByRole('button', { name: '黄色颜料' }).click();
  await press(page, c.x + 60, c.y + 50, 1500);
  await page.waitForTimeout(500);
  await shot(page, 'bench-01-dye');
  t = await readout(page);
  const before = { material: percent(t, '材料均匀'), color: percent(t, '颜色均匀') };
  await take(page, '搅拌棒');
  await page.mouse.move(c.x, c.y); await page.mouse.down();
  const stir = async (ms: number) => { for (const t0 = Date.now(); Date.now() - t0 < ms;) { const s = (Date.now() - t0) / 1000, a = s * 6, r = 145 + 115 * Math.sin(s * 1.9); await page.mouse.move(c.x + r * Math.cos(a), c.y + 0.62 * r * Math.sin(a)); await page.waitForTimeout(10); } };
  await stir(1800);
  await shot(page, 'bench-02-stirring');
  // Then on until it looks mixed, as anyone would.
  for (let i = 0; i < 7; i++) { await stir(2000); t = await readout(page); if (percent(t, '颜色均匀') >= 45) break; }
  await page.mouse.up();
  await page.waitForTimeout(300);
  t = await readout(page);
  const after = { material: percent(t, '材料均匀'), color: percent(t, '颜色均匀') };
  expect(after.material).toBeGreaterThan(before.material + 10); expect(after.color).toBeGreaterThan(before.color + 40);
  // Stirring keeps the amounts.
  expect(Math.abs(percent(t, '果冻') - jelly)).toBeLessThanOrEqual(1);

  // Into the mold, but not to the top.
  await page.getByRole('button', { name: '倒进模具' }).click();
  await expect.poll(async () => (await station(page))?.kind, { timeout: 15_000 }).toBe('pour');
  await page.waitForTimeout(500);
  const p = await toy(page);
  await page.mouse.move(p.x, p.y); await page.mouse.down();
  await expect.poll(async () => (await station(page))!.volume, { timeout: 15_000, intervals: [30] }).toBeGreaterThan(0.55);
  await shot(page, 'bench-03-pouring');
  await page.mouse.up();
  await page.waitForTimeout(400);
  const poured = (await station(page))!.volume as number;
  expect(poured).toBeLessThan(0.95);
  await page.getByRole('button', { name: '倒好了' }).click();
  await ready(page);
  const d = await draft(page, (r) => r.moldEdit.fill < 1);
  expect([d.filler.type, ...d.filler.blend.map((b: any) => b.type)].sort()).toEqual(['cream', 'jelly']);
  expect(d.filler.blend[0].ratio * 100).toBeGreaterThan(jelly - 2); expect(d.filler.blend[0].ratio * 100).toBeLessThan(jelly + 2);
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(d.filler.color.slice(i, i + 2), 16));
  expect(g).toBeGreaterThan(b); expect(g).toBeGreaterThanOrEqual(r - 6); // blue and yellow gave a green
  expect(d.filler.cure).toBeCloseTo(0.45, 5);
  expect(d.moldEdit.fill).toBeGreaterThan(0.4); expect(d.moldEdit.fill).toBeLessThan(0.95);

  // Out of the mold: each half has to be pulled off.
  await step(page, '脱模');
  await expect.poll(async () => (await station(page))?.kind).toBe('mold');
  await page.waitForTimeout(500);
  const q = await toy(page);
  for (const s of [1, -1]) {
    await page.mouse.move(q.x + s * 90, q.y); await page.mouse.down();
    for (let i = 1; i <= 40; i++) { await page.mouse.move(q.x + s * (90 + i * 5), q.y); await page.waitForTimeout(16); }
    if (s === 1) await shot(page, 'bench-04-demold');
    await page.mouse.up(); await page.waitForTimeout(300);
  }
  await expect(page.getByRole('button', { name: '重新合上模具' })).toBeVisible();
  expect((await stats(page)).events.Demold).toBe(2);
  await take(page, '固化灯');
  await press(page, q.x, q.y - 60, 4200);
  const set = await draft(page, (r) => r.filler.cure === undefined);
  expect(set.filler.cure).toBeUndefined();
  await shot(page, 'bench-05-cured');
  record('bench-mix', { jelly, before, after, poured, fill: d.moldEdit.fill, color: d.filler.color, swirl: d.filler.swirl, bubbles: d.decor.bubbles });
  noErrors(errors);
});

test('inject, cut, pipe: longer presses give bigger sacs and rosettes; the knife takes the top off', async ({ page }) => {
  const errors = await open(page, '#/diy');
  await page.getByRole('button', { name: '新做一个' }).click();
  await ready(page, 'ball');
  await take(page, '注射器');
  await ready(page); await page.waitForTimeout(500);
  const p = await toy(page);
  await press(page, p.x - 70, p.y - 20, 500);
  await page.waitForFunction(() => window.__crackle.ready() && window.__crackle.stats().sacs.length === 1, null, { timeout: 20_000 });
  await page.waitForTimeout(500);
  await page.mouse.move(p.x + 60, p.y + 20); await page.mouse.down(); await page.waitForTimeout(1300);
  await shot(page, 'bench-06-inject');
  await page.mouse.up();
  await page.waitForFunction(() => window.__crackle.ready() && window.__crackle.stats().sacs.length === 2, null, { timeout: 20_000 });
  const f = (await draft(page, (r) => r.fillings.length === 2)).fillings;
  expect(f[1].rx).toBeGreaterThan(f[0].rx * 1.15);

  await step(page, '贴装饰');
  await take(page, '裱花袋');
  await page.waitForTimeout(400);
  const a = await toy(page);
  await press(page, a.x - 60, a.y - 90, 300);
  await page.waitForTimeout(500); await ready(page);
  await page.mouse.move(a.x + 50, a.y - 100); await page.mouse.down(); await page.waitForTimeout(1100);
  await shot(page, 'bench-07-piping');
  await page.mouse.up();
  const c = (await draft(page, (r) => r.decor.placed.length === 2)).decor.placed;
  expect(c.map((q: any) => q.kind)).toEqual(['cream', 'cream']);
  expect(c[1].s).toBeGreaterThan(c[0].s * 1.4);

  await take(page, '切割刀');
  await ready(page); await page.waitForTimeout(500);
  const k = await toy(page), whole = await page.evaluate(() => window.__crackle.size());
  await page.mouse.move(k.x - 250, k.y - 110); await page.mouse.down(); await page.mouse.move(k.x + 250, k.y - 100, { steps: 20 }); await page.mouse.up();
  const cut = await draft(page, (r) => r.moldEdit.cuts.length === 1);
  expect(cut.moldEdit.cuts[0].ny).toBeGreaterThan(0.7);
  await page.waitForTimeout(700); await ready(page);
  await shot(page, 'bench-08-cut');
  const left = await page.evaluate(() => window.__crackle.size());
  // Less of it in height and volume, as wide as before.
  expect(left[1]).toBeLessThan(whole[1]); expect(left[3] / whole[3]).toBeLessThan(0.92); expect(left[3] / whole[3]).toBeGreaterThan(0.5);
  expect(left[0]).toBeGreaterThan(whole[0] - 0.05);
  // Put back on.
  await page.getByRole('button', { name: /接回最后一刀/ }).click();
  await draft(page, (r) => r.moldEdit.cuts.length === 0);
  record('bench-inject', { sacs: f.map((q: any) => q.rx), volumeLeft: left[3] / whole[3], cream: c.map((q: any) => q.s), cut: cut.moldEdit.cuts[0] });
  noErrors(errors);
});
