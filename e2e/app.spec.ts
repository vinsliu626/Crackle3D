// Desktop end-to-end: real trusted mouse/keyboard input against the production build.
import { test, expect } from '@playwright/test';
import { open, stats, toy, hold, shot, record, noErrors } from './helpers';

test.describe.configure({ mode: 'serial' });

test('home: menu renders, the toy answers a press, audio unlocks on the first gesture', async ({ page }) => {
  const errors = await open(page, '#/home');
  for (const label of ['开始解压', 'DIY 工作台', '我的收藏', '材质实验室', '设置', '纯 ASMR', '无限脆壳']) await expect(page.getByRole('button', { name: label })).toBeVisible();
  await shot(page, '01-home');
  const before = await stats(page);
  expect(before.cracks).toBe(0);
  // The simulation runs in the physics Web Worker (no silent fallback to the main thread).
  expect(before.physics).toBe('worker');
  await hold(page, 2600);
  await page.waitForTimeout(400);
  const after = await stats(page);
  const audio = await page.evaluate(() => window.__crackle.audio());
  expect(after.cracks).toBeGreaterThan(0);
  expect(after.events.CrackStart).toBeGreaterThan(0);
  expect(audio.ctx).toBe('running');
  expect(Number(audio.played)).toBeGreaterThan(0);
  record('home', { physics: after.physics, cracksAfterHold: after.cracks, events: after.events, audio, gl: await page.evaluate(() => window.__crackle.gl()) });
  noErrors(errors);
});

test('play: progressive press, rub, two-sided squeeze, pinch-pull, reset', async ({ page }) => {
  const errors = await open(page, '#/play');
  await shot(page, '02-play-idle');
  const p = await toy(page);
  // Progressive press: cracks keep growing while the press is held.
  await page.mouse.move(p.x, p.y);
  await page.mouse.down();
  const curve: { t: number; cracks: number; mode: string }[] = [];
  for (let t = 0; t <= 3000; t += 500) {
    const s = await stats(page);
    curve.push({ t, cracks: s.cracks, mode: await page.evaluate(() => window.__crackle.mode()) });
    if (t === 2000) await shot(page, '03-play-pressing');
    await page.waitForTimeout(500);
  }
  await page.mouse.up();
  expect(curve[1].mode).toBe('press');
  expect(curve[curve.length - 1].cracks).toBeGreaterThan(curve[1].cracks);
  await page.waitForTimeout(1500);
  await shot(page, '04-play-released');
  // Rub: drag across the surface while pressed.
  const s0 = await stats(page);
  await page.mouse.move(p.x - 40, p.y);
  await page.mouse.down();
  for (let i = 0; i <= 24; i++) { await page.mouse.move(p.x - 40 + 80 * (i % 2 ? 1 : 0) * (i / 24) + Math.sin(i) * 20, p.y + Math.cos(i) * 18, { steps: 4 }); await page.waitForTimeout(40); }
  await page.mouse.up();
  const s1 = await stats(page);
  expect(s1.events.Friction).toBeGreaterThan(s0.events.Friction);
  // Two-sided squeeze (Space).
  await page.keyboard.down('Space');
  await page.waitForTimeout(250);
  expect(await page.evaluate(() => window.__crackle.mode())).toBe('squeeze');
  await page.waitForTimeout(2000);
  await shot(page, '05-play-squeeze');
  await page.keyboard.up('Space');
  const s2 = await stats(page);
  expect(s2.events.Compression).toBeGreaterThan(s1.events.Compression);
  // Pinch and pull with two fingers from the tool strip, then drag outwards.
  await page.locator('.toolstrip').getByRole('button', { name: '拉伸' }).click();
  await page.mouse.move(p.x + 10, p.y + 10);
  await page.mouse.down();
  await page.waitForTimeout(200);
  expect(await page.evaluate(() => window.__crackle.mode())).toBe('pinch');
  await page.mouse.move(p.x + 120, p.y - 60, { steps: 25 });
  await page.waitForTimeout(600);
  await page.mouse.up();
  const s3 = await stats(page);
  expect(s3.events.Stretch).toBeGreaterThan(s2.events.Stretch);
  await page.locator('.toolstrip').getByRole('button', { name: '手指按压' }).click();
  // Slow-rebound foam regains its volume after everything lets go.
  await page.waitForTimeout(5000);
  const s3b = await stats(page);
  expect(s3b.volumeRatio).toBeGreaterThan(Math.max(0.85, s3.volumeRatio));
  expect(s3.cracks).toBeLessThan(1299);
  await shot(page, '05b-play-recovered');
  // Reset restores the freshly made toy.
  await page.getByRole('button', { name: '重置' }).click();
  await page.waitForTimeout(300);
  const s4 = await stats(page);
  expect(s4.cracks).toBe(0);
  expect(s4.frags).toBe(0);
  record('play', { pressCurve: curve, afterAll: { cracks: s3.cracks, detached: s3.detached, frags: s3.frags, volumeRatioAtRelease: s3.volumeRatio, volumeRatio5sLater: s3b.volumeRatio, events: s3.events } });
  noErrors(errors);
});

test('DIY: full flow mold → filler → mix → filling → grains → demold → shell → paint → decorations → finish, saved, survives reload, export/import, share', async ({ page }) => {
  const errors = await open(page, '#/diy');
  await page.getByRole('button', { name: '新做一个' }).click();
  await page.getByRole('button', { name: '小熊' }).click();
  await page.waitForFunction(() => window.__crackle.mold() === 'bear', null, { timeout: 20_000 });
  await page.waitForTimeout(800);
  await shot(page, '06-diy-mold');
  await page.getByRole('button', { name: /下一步：调填充/ }).click();
  await page.getByRole('button', { name: '果冻', exact: true }).click();
  await page.getByRole('slider', { name: '软硬' }).fill('80');
  await page.waitForTimeout(700);
  await shot(page, '07-diy-filler');
  await page.getByRole('button', { name: /下一步：搅拌倒模/ }).click();
  await page.getByRole('button', { name: /下一步：包夹心/ }).click();
  await page.getByRole('button', { name: /下一步：加颗粒/ }).click();
  await page.getByRole('slider', { name: '亮片' }).fill('70');
  await page.getByRole('slider', { name: '气泡' }).fill('60');
  await page.getByRole('button', { name: /下一步：脱模/ }).click();
  await page.getByRole('button', { name: '帮我脱模' }).click();
  await expect(page.getByRole('button', { name: '重新合上模具' })).toBeVisible();
  await page.getByRole('button', { name: /下一步：裹脆壳/ }).click();
  await page.getByRole('button', { name: '焦糖' }).click();
  await page.getByRole('slider', { name: '厚度' }).fill('70');
  await page.waitForTimeout(900);
  await shot(page, '08-diy-shell');
  // Paint mode: take the dipped layer off and coat only where the brush goes (a painted caramel layer).
  await page.getByRole('button', { name: '去掉这层' }).click();
  await page.locator('.opts').getByRole('button', { name: '刷子', exact: true }).click();
  const p = await toy(page);
  await page.mouse.move(p.x - 50, p.y);
  await page.mouse.down();
  await page.mouse.move(p.x + 50, p.y + 30, { steps: 30 });
  await page.mouse.up();
  await page.waitForTimeout(900);
  await shot(page, '09-diy-painted');
  await page.getByRole('button', { name: /下一步：涂颜色/ }).click();
  await page.getByRole('button', { name: /下一步：贴装饰/ }).click();
  await page.getByRole('button', { name: '眨眼' }).click();
  await page.getByRole('button', { name: /下一步：完成/ }).click();
  await page.getByRole('textbox', { name: '名字' }).fill('焦糖小熊测试');
  await page.getByRole('button', { name: '保存到收藏' }).click();
  await expect(page.locator('.toast')).toContainText('已放进收藏');
  // Persistence (IndexedDB) across a full reload.
  await page.goto('./#/collection');
  await page.reload();
  await page.waitForFunction(() => window.__crackle?.ready());
  const card = page.locator('.card', { hasText: '焦糖小熊测试' });
  // The screens come up after the first toy has been drawn; with other browsers on the graphics card that takes a while.
  await expect(card).toBeVisible({ timeout: 20_000 });
  await shot(page, '10-collection');
  // Export one toy as JSON, delete it, import it back.
  const [download] = await Promise.all([page.waitForEvent('download'), card.getByRole('button', { name: '导出' }).click()]);
  const file = await download.path();
  page.once('dialog', (d) => d.accept());
  await card.getByRole('button', { name: '删除' }).click();
  await expect(page.locator('.card', { hasText: '焦糖小熊测试' })).toHaveCount(0);
  await page.locator('input[type=file]').setInputFiles(file!);
  await expect(page.locator('.card', { hasText: '焦糖小熊测试' })).toBeVisible();
  // Duplicate.
  await page.locator('.card', { hasText: '焦糖小熊测试' }).first().getByRole('button', { name: '复制' }).click();
  await expect(page.locator('.card', { hasText: '焦糖小熊测试' })).toHaveCount(2);
  // Share link opens the same toy in a fresh page.
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.locator('.card', { hasText: '焦糖小熊测试' }).first().getByRole('button', { name: '分享' }).click();
  const link = await page.evaluate(() => navigator.clipboard.readText());
  expect(link).toContain('#/share/');
  const other = await page.context().newPage();
  await other.goto(link);
  await other.waitForFunction(() => window.__crackle?.ready() && window.__crackle.mold() === 'bear', null, { timeout: 30_000 });
  await expect(other.locator('.topbar .title')).toContainText('焦糖小熊测试');
  await other.close();
  // Play the saved toy and break it.
  await page.locator('.card', { hasText: '焦糖小熊测试' }).first().getByRole('button', { name: '玩' }).click();
  await page.waitForFunction(() => window.__crackle.mold() === 'bear', null, { timeout: 20_000 });
  await page.waitForTimeout(1200);
  await hold(page, 2800);
  await page.waitForTimeout(500);
  const s = await stats(page);
  await shot(page, '11-bear-played');
  record('diy', { mold: 'bear', cracksAfterHold: s.cracks, detached: s.detached, events: s.events });
  noErrors(errors);
});

test('material lab: the standard press is measured from the running solver', async ({ page }) => {
  const errors = await open(page, '#/lab');
  const rows: string[][] = [];
  for (const [filler, shell] of [['慢回弹海绵', '薄糖壳'], ['硅胶', '薄糖壳'], ['软泥', '无壳']]) {
    await page.getByRole('combobox').nth(0).selectOption({ label: filler });
    await page.getByRole('combobox').nth(1).selectOption({ label: shell });
    await page.waitForTimeout(1200);
    const n = await page.locator('.runs tr').count();
    await page.getByRole('button', { name: '标准按压测试' }).click();
    await expect(page.locator('.runs tr')).toHaveCount(n + 1, { timeout: 15_000 });
    rows.push(await page.locator('.runs tr').last().locator('td').allInnerTexts());
  }
  await shot(page, '12-lab');
  const depth = Object.fromEntries(rows.map((r) => [r[0], Number(r[1])]));
  // Foam presses deeper than silicone under the same force.
  expect(depth['慢回弹海绵 + 薄糖壳']).toBeGreaterThan(depth['硅胶 + 薄糖壳']);
  record('lab', rows);
  noErrors(errors);
});

test('settings: quality and audio settings persist; pure ASMR and endless modes run', async ({ page }) => {
  const errors = await open(page, '#/settings');
  await page.getByRole('button', { name: '低', exact: true }).click();
  await page.reload();
  await page.waitForFunction(() => window.__crackle?.ready());
  expect((await stats(page)).quality).toBe('low');
  await page.getByRole('button', { name: '高', exact: true }).click();
  await page.getByRole('slider', { name: '音量' }).fill('40');
  await page.getByRole('slider', { name: '音色' }).fill('20');
  // Every kind of sound has a volume of its own, and it is still there after a reload.
  await page.getByText('分开调每种声音').click();
  await page.getByRole('slider', { name: '制作过程' }).fill('0');
  await page.getByRole('slider', { name: '夹心' }).fill('30');
  await page.getByRole('checkbox').first().check();
  await shot(page, '13-settings');
  await page.reload();
  await page.waitForFunction(() => window.__crackle?.ready());
  await expect(page.getByRole('slider', { name: '音量' })).toHaveValue('40');
  await expect(page.getByRole('slider', { name: '音色' })).toHaveValue('20');
  await page.getByText('分开调每种声音').click();
  await expect(page.getByRole('slider', { name: '制作过程' })).toHaveValue('0');
  await expect(page.getByRole('slider', { name: '夹心' })).toHaveValue('30');
  await page.goto('./#/asmr');
  await page.waitForTimeout(800);
  await expect(page.locator('.topbar')).toHaveCount(0);
  await hold(page, 1500);
  await shot(page, '14-asmr');
  await page.goto('./#/endless');
  await page.waitForTimeout(1000);
  await expect(page.locator('.topbar .title')).toHaveText('无限脆壳');
  await expect(page.locator('.stat')).toContainText('第 1 层');
  await expect(page.locator('.stat')).toContainText('FPS');
  noErrors(errors);
});

test('physics falls back to the main thread when the physics worker cannot load, and the toy still plays', async ({ page }) => {
  await page.route('**/physics.worker*', (r) => r.abort());
  const errors = await open(page, '#/play');
  const s0 = await stats(page);
  expect(s0.physics).toBe('main');
  await hold(page, 2000);
  await page.waitForTimeout(400);
  const s1 = await stats(page);
  expect(s1.cracks).toBeGreaterThan(0);
  expect(s1.stepsPerSec).toBeGreaterThan(30);
  // The only error allowed is the blocked worker script itself.
  expect(errors.filter((e) => !/physics\.worker|Failed to load resource|net::ERR_FAILED/i.test(e))).toEqual([]);
});
