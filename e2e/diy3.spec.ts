// The hands-on editors with real input against the production build: coating tools, painting, decorations, layers, cross
// section, undo. Checks read the running toy and its recipe; the pixels are read where a picture is the result.
import { test, expect, Page } from '@playwright/test';
import { open, stats, toy, shot, record, noErrors, draft, ready, seen } from './helpers';

const step = async (page: Page, name: string) => { await page.locator('.steps .step', { hasText: name }).click(); await page.waitForTimeout(300); await ready(page); };
const pick = (page: Page, name: string) => page.locator('.panel .opts').getByRole('button', { name, exact: true }).click();
const stroke = async (page: Page, pts: [number, number][], steps = 14) => { await page.mouse.move(...pts[0]); await page.mouse.down(); for (const p of pts.slice(1)) await page.mouse.move(...p, { steps }); await page.mouse.up(); };

test('coat: the spatula builds up one side, the wiper bares a strip, another material on top; the thin side cracks first', async ({ page }) => {
  const errors = await open(page, '#/diy');
  await page.getByRole('button', { name: '新做一个' }).click();
  await ready(page, 'ball');
  await step(page, '裹脆壳');
  const p = await toy(page);
  await pick(page, '刮刀');
  await page.getByRole('slider', { name: '抹成多厚' }).fill('200');
  for (const y of [-70, -35, 0, 35]) await stroke(page, [[p.x + 30, p.y + y], [p.x + 130, p.y + y]]);
  await page.getByRole('slider', { name: '抹成多厚' }).fill('0');
  for (const y of [-70, -35, 0, 35]) await stroke(page, [[p.x - 30, p.y + y], [p.x - 130, p.y + y]]);
  await page.waitForTimeout(900); await ready(page);
  let d = await draft(page, (r) => r.shells[0].strokes.length > 20);
  expect(new Set(d.shells[0].strokes.map((s: any) => s.th))).toEqual(new Set([2.4, 0.3]));
  await shot(page, 'diy3-01-spatula');
  // The same half-second push on the thin and on the thick side: cracks per side.
  const push = async (dx: number) => { const a = (await stats(page)).cracks; await page.mouse.move(p.x + dx, p.y - 20); await page.mouse.down(); await page.waitForTimeout(650); await page.mouse.up(); await page.waitForTimeout(250); return (await stats(page)).cracks - a; };
  await pick(page, '刮刀'); // Puts the tool down: a finger presses again.
  const thin = await push(-85), thick = await push(85);
  expect(thin).toBeGreaterThan(thick);
  await pick(page, '擦掉');
  await stroke(page, [[p.x - 60, p.y + 90], [p.x + 60, p.y + 90]]);
  await page.waitForTimeout(700); await ready(page);
  d = await draft(page, (r) => r.shells[0].strokes.some((s: any) => s.amount === 0 || s.th === 0));
  await shot(page, 'diy3-02-wiped');
  record('diy3-coat', { thinSideCracks: thin, thickSideCracks: thick, strokes: d.shells[0].strokes.length });
  noErrors(errors);
});

test('paint and decorate: a mixed colour on the toy, a stamp, undo per stroke, a glued and a loose decoration, see-through and cut open', async ({ page }) => {
  const errors = await open(page, '#/diy');
  await page.getByRole('button', { name: '新做一个' }).click();
  await ready(page, 'ball');
  await step(page, '涂颜色');
  const p = await toy(page);
  // Blue and two drops of yellow in the puddle make a green.
  await page.locator('.panel .colorx summary').first().click();
  await page.locator('.panel').getByRole('button', { name: '调色盘' }).click();
  await page.getByRole('button', { name: '滴一滴蓝色' }).click();
  for (let i = 0; i < 2; i++) await page.getByRole('button', { name: '滴一滴黄色' }).click();
  const before = await seen(page, p.x - 60, p.y + 10);
  await stroke(page, [[p.x - 100, p.y + 10], [p.x + 100, p.y + 10]], 20);
  await page.waitForTimeout(400);
  const green = await seen(page, p.x - 60, p.y + 10);
  expect(green[1] - green[0]).toBeGreaterThan(before[1] - before[0] + 60);
  await pick(page, '爱心印章');
  await page.mouse.click(p.x, p.y - 80);
  await page.waitForTimeout(500);
  await shot(page, 'diy3-03-painted');
  let d = await draft(page, (r) => r.paint.length > 20);
  const n = d.paint.length;
  // One undo takes the stamp, the next the whole stroke.
  await page.getByRole('button', { name: '撤销' }).click();
  d = await draft(page, (r) => r.paint.length === n - 1);
  await page.getByRole('button', { name: '撤销' }).click();
  d = await draft(page, (r) => r.paint.length === 0);
  await page.waitForTimeout(300);
  const gone = await seen(page, p.x - 60, p.y + 10);
  expect(Math.abs(gone[1] - before[1])).toBeLessThan(14);
  await page.getByRole('button', { name: '重做' }).click();
  d = await draft(page, (r) => r.paint.length === n - 1);

  await step(page, '贴装饰');
  await pick(page, '蝴蝶结');
  await page.getByRole('slider', { name: '粘多牢' }).fill('100');
  await page.mouse.click(p.x, p.y - 90);
  await page.getByRole('button', { name: '放好了' }).click();
  await pick(page, '巧克力碎片');
  await page.getByRole('slider', { name: '粘多牢' }).fill('0');
  await page.mouse.click(p.x + 40, p.y + 40);
  d = await draft(page, (r) => r.decor.placed.length === 2);
  await page.waitForTimeout(400);
  await shot(page, 'diy3-04-decorated');
  const stuck = await stats(page);
  expect(stuck.decor).toEqual({ n: 2, loose: 0 });

  // Layers, from the outside in, and the cut face.
  await page.getByRole('button', { name: '结构', exact: true }).click();
  await expect(page.locator('.struct .layer')).toHaveCount(2);
  await page.getByRole('button', { name: '剖面', exact: true }).click();
  await page.waitForTimeout(500);
  await shot(page, 'diy3-05-section');
  await page.getByRole('button', { name: '剖面', exact: true }).click();
  await page.getByRole('button', { name: '+ 外面裹一层脆壳' }).click();
  await ready(page);
  await expect(page.locator('.struct .layer')).toHaveCount(3);

  // In play the badly glued chip comes off, the bow holds.
  await step(page, '完成');
  await page.getByRole('button', { name: '开始捏', exact: true }).click();
  await ready(page, 'ball');
  await page.waitForTimeout(800);
  const q = await toy(page);
  await page.mouse.move(q.x + 34, q.y + 34); await page.mouse.down(); await page.waitForTimeout(1800);
  for (let i = 0; i < 20; i++) { await page.mouse.move(q.x + 34 + 25 * Math.sin(i), q.y + 34 + 20 * Math.cos(i), { steps: 3 }); }
  await page.mouse.up(); await page.waitForTimeout(900);
  const after = await stats(page);
  await shot(page, 'diy3-06-chip-off');
  expect(after.decor!.loose).toBe(1);
  expect(after.events.DecorDetach).toBe(1);
  record('diy3-paint', { dabs: n, green, decor: after.decor, events: after.events });
  noErrors(errors);
});
