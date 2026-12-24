// Ready-made recipes, the dice, and a toy put away half broken, against the production build with real input.
import { test, expect, Page } from '@playwright/test';
import { open, stats, toy, toyTime, shot, record, noErrors, draft, ready } from './helpers';

const squeeze = async (page: Page, ms: number) => { const p = await toy(page); await page.mouse.move(p.x, p.y); await page.keyboard.down('Space'); await toyTime(page, ms); await page.keyboard.up('Space'); await toyTime(page, 500); };
const play = async (page: Page, name: string) => { await page.getByRole('button', { name: `玩${name}`, exact: true }).click(); await page.waitForTimeout(300); await ready(page); await page.waitForTimeout(600); };

test('demos: fifteen cards with pictures; one is played until its filling runs out, and opens in the workbench as the player\'s own', async ({ page }) => {
  const errors = await open(page, '#/home');
  await page.getByRole('button', { name: '示范配方' }).click();
  await expect(page.locator('.card.demo')).toHaveCount(15);
  // Both pictures of every card really are there.
  const sheets = await page.locator('.card.demo .pic').evaluateAll((l) => l.map((e) => getComputedStyle(e).backgroundImage));
  expect(sheets.length).toBe(30); expect(sheets.every((s) => /demo.*\.webp/.test(s))).toBe(true);
  await page.waitForTimeout(500); await shot(page, 'demo-01-cards');
  await play(page, '草莓糖壳果酱');
  expect(await page.evaluate(() => window.__crackle.mold())).toBe('strawberry');
  const before = await stats(page);
  expect([before.cracks, before.particles]).toEqual([0, 0]);
  await squeeze(page, 3200);
  const after = await stats(page);
  await shot(page, 'demo-02-strawberry');
  expect(after.cracks).toBeGreaterThan(30); expect(after.sacs[0].burst).toBe(true); expect(after.particles).toBeGreaterThan(20);
  await page.getByRole('button', { name: '改造' }).click();
  await page.waitForTimeout(600); await ready(page);
  const d = await draft(page, (r) => r.mold === 'strawberry');
  expect(d.name).toBe('草莓糖壳果酱'); expect(d.fillings[0].type).toBe('jam');
  // The workbench shows a new one, not the mess on the mat.
  expect((await stats(page)).cracks).toBe(0);
  await page.locator('.steps .step', { hasText: '裹脆壳' }).click(); await page.waitForTimeout(400); await ready(page);
  await page.locator('.panel .opts').getByRole('button', { name: '巧克力壳', exact: true }).first().click();
  await draft(page, (r) => r.shells[0].type === 'chocolate');
  record('demos', { strawberry: { cracks: after.cracks, spilled: after.particles } });
  noErrors(errors);
});

test('put away half broken, reload, go on: same cracks, pieces and spill; the recipe still makes a whole new one', async ({ page }) => {
  const errors = await open(page, '#/demos');
  await play(page, '双层脆皮马卡龙');
  await squeeze(page, 3000);
  await page.waitForTimeout(2500);
  await page.getByRole('button', { name: '存进度' }).click();
  await expect(page.locator('.toast')).toContainText('存好了');
  const was = await stats(page);
  expect(was.cracks).toBeGreaterThan(30);
  await shot(page, 'demo-03-put-away');
  await page.goto('./#/collection'); await page.reload();
  await page.waitForFunction(() => window.__crackle?.ready());
  const card = page.locator('.card', { hasText: '双层脆皮马卡龙' });
  await expect(card).toContainText('捏到一半'); await shot(page, 'demo-04-collection');
  await card.getByRole('button', { name: '接着捏' }).click();
  await page.waitForTimeout(500); await ready(page); await page.waitForTimeout(900);
  const now = await stats(page);
  await shot(page, 'demo-05-goes-on');
  // The fragments left on the mat may still settle; nothing breaks or heals by itself.
  expect(Math.abs(now.cracks - was.cracks)).toBeLessThanOrEqual(3); expect(Math.abs(now.detached - was.detached)).toBeLessThanOrEqual(3);
  expect(now.particles).toBeGreaterThanOrEqual(was.particles); expect(now.sacs.map((s) => s.burst)).toEqual(was.sacs.map((s) => s.burst));
  // It can be broken further.
  await squeeze(page, 1500);
  expect((await stats(page)).cracks).toBeGreaterThanOrEqual(now.cracks);
  await page.getByRole('button', { name: '重置' }).click(); await page.waitForTimeout(500);
  expect((await stats(page)).cracks).toBe(0);
  await page.goto('./#/collection');
  await card.getByRole('button', { name: '玩新的' }).click(); await page.waitForTimeout(400); await ready(page);
  const fresh = await stats(page);
  expect([fresh.cracks, fresh.particles]).toEqual([0, 0]);
  const size = await page.evaluate(() => new Promise<number>((res) => { const q = indexedDB.open('crackle3d'); q.onsuccess = () => { const g = q.result.transaction('toys').objectStore('toys').getAll(); g.onsuccess = () => res(g.result[0].broken.bytes); }; }));
  record('put-away', { cracks: was.cracks, detached: was.detached, particles: was.particles, storedKB: Math.round(size / 1024) });
  noErrors(errors);
});

test('the dice make a different toy each time; the workbench dice can be undone; a toy\'s own sound is kept with it', async ({ page }) => {
  const errors = await open(page, '#/demos');
  const names: string[] = [];
  await page.getByRole('button', { name: '随机做一个' }).click(); await page.waitForTimeout(500); await ready(page);
  for (let i = 0; i < 4; i++) { names.push(await page.locator('.hud .title').innerText()); await page.getByRole('button', { name: '再随机' }).click(); await page.waitForTimeout(500); await ready(page); }
  expect(new Set(names).size).toBeGreaterThan(2);
  await shot(page, 'demo-06-dice');
  await page.goto('./#/diy'); await page.waitForTimeout(600); await ready(page);
  await page.getByRole('button', { name: '新做一个' }).click(); await ready(page, 'ball');
  await page.getByRole('button', { name: '随机做一个' }).click(); await page.waitForTimeout(600); await ready(page);
  const rolled = await draft(page, (r) => r.name !== '我的捏捏' || r.mold !== 'ball');
  await page.getByRole('button', { name: '撤销' }).click(); await page.waitForTimeout(500); await ready(page, 'ball');
  await page.getByRole('button', { name: '重做' }).click(); await page.waitForTimeout(500); await ready(page);
  await draft(page, (r) => r.id === rolled.id && r.mold === rolled.mold);
  await page.locator('.steps .step').last().click(); await page.waitForTimeout(300); await ready(page);
  await page.getByText('这个捏捏的声音').click();
  await page.getByRole('slider', { name: '音高' }).fill('20'); await page.getByRole('slider', { name: '回声' }).fill('90');
  const d = await draft(page, (r) => Math.abs(r.audio.pitch - 0.2) < 0.01 && Math.abs(r.audio.room - 0.9) < 0.01);
  await page.getByRole('button', { name: '帮我按一下' }).click(); await page.waitForTimeout(2600);
  expect(await page.evaluate(() => window.__crackle.audio().state)).toBe('running');
  await page.getByRole('button', { name: '保存到收藏' }).click(); await expect(page.locator('.toast')).toContainText('已放进收藏');
  await page.reload(); await page.waitForFunction(() => window.__crackle?.ready()); await page.waitForTimeout(500);
  expect((await draft(page)).audio).toEqual(d.audio);
  noErrors(errors);
});
