// DIY 2.0 editors with real (trusted) input against the production build: shape edits, a freehand outline mold,
// sculpting on the toy, undo / redo, core blends and regions. Every check reads the running toy, not the UI alone.
import { test, expect, Page } from '@playwright/test';
import { ADORN, COAT_TOOLS, COLOR_MODES, COVERAGE, FACES, FINISHES, PAINT_CARDS, PARTICLES, PATTERNS } from '../src/game/choices';
import { FILLER_TYPES, SHELL_TYPES } from '../src/game/recipe';
import { open, stats, toy, toyTime, shot, record, noErrors } from './helpers';

test.describe.configure({ mode: 'serial' });

const ready = (page: Page, mold?: string) => page.waitForFunction((m) => window.__crackle.ready() && (!m || window.__crackle.mold() === m), mold, { timeout: 30_000 });
/** Recipe draft as autosaved (IndexedDB meta 'draft'). */
const draft = (page: Page) => page.evaluate(() => new Promise<any>((res) => {
  const rq = indexedDB.open('crackle3d');
  rq.onsuccess = () => { const g = rq.result.transaction('meta').objectStore('meta').get('draft'); g.onsuccess = () => res(g.result?.recipe ?? g.result?.value?.recipe ?? null); };
}));

test('mold editor: stretch, merge a shape, draw an outline mold that simulates and cracks, sculpt, undo / redo', async ({ page }) => {
  const errors = await open(page, '#/diy');
  await page.getByRole('button', { name: '新做一个' }).click();
  await ready(page, 'ball');
  await page.getByRole('button', { name: '调整形状' }).click();
  await page.getByRole('slider', { name: '宽' }).fill('160');
  await page.getByRole('button', { name: '+ 加一个形状' }).click();
  await page.waitForTimeout(900);
  await ready(page);
  await shot(page, 'diy2-01-shape');
  let d = await draft(page);
  expect(d.moldEdit.sx).toBeGreaterThan(1.3);
  expect(d.moldEdit.parts).toHaveLength(1);

  // Freehand outline (symmetric: the right half of a star-ish blob), drawn with the mouse on the pad.
  await page.getByRole('button', { name: '自己画' }).click();
  const pad = page.locator('canvas.outline-pad');
  const b = (await pad.boundingBox())!;
  const at = (x: number, y: number) => [b.x + (x + 1) / 2 * b.width, b.y + (1 - y) / 2 * b.height] as const;
  const half: [number, number][] = [[0, 0.85]];
  for (let a = 80; a >= -90; a -= 10) { const r = 0.55 + 0.25 * Math.cos((a * Math.PI) / 45); half.push([r * Math.cos((a * Math.PI) / 180), 0.05 + r * Math.sin((a * Math.PI) / 180)]); }
  half.push([0, -0.75]);
  await page.mouse.move(...at(...half[0]));
  await page.mouse.down();
  for (const p of half.slice(1)) await page.mouse.move(...at(...p), { steps: 3 });
  await page.mouse.up();
  await ready(page, 'custom');
  await page.waitForTimeout(1200);
  await shot(page, 'diy2-02-outline');
  d = await draft(page);
  expect(d.mold).toBe('custom');
  expect(d.moldEdit.outline.length).toBeGreaterThanOrEqual(16);

  // The drawn mold is a real soft body: a held press dents it (the mold step shows the bare core)...
  const rest = await stats(page);
  let p = await toy(page);
  await page.mouse.move(p.x, p.y);
  await page.mouse.down();
  await page.waitForTimeout(1200);
  const dented = await stats(page);
  await page.mouse.up();
  expect(dented.deformation).toBeGreaterThan(rest.deformation + 0.003);
  // ...and once it has its shell, the same press cracks it.
  await page.getByRole('button', { name: /裹脆壳/ }).click();
  await ready(page, 'custom');
  await page.waitForTimeout(800);
  p = await toy(page);
  await page.mouse.move(p.x, p.y);
  await page.mouse.down();
  await page.waitForTimeout(2500);
  await page.mouse.up();
  await page.waitForTimeout(600);
  const pressed = await stats(page);
  expect(pressed.cracks).toBeGreaterThan(0);
  await shot(page, 'diy2-02b-outline-cracked');
  await page.getByRole('button', { name: /选模具/ }).click();
  await ready(page, 'custom');

  // Undo goes back to the edited ball, redo returns the drawing.
  await page.getByRole('button', { name: '撤销' }).click();
  await ready(page, 'ball');
  await page.getByRole('button', { name: '重做' }).click();
  await ready(page, 'custom');

  // Sculpt: a click on the toy adds a bump (mirrored, so the mold changes on both sides).
  await page.getByRole('button', { name: '调整形状' }).click();
  await page.getByRole('button', { name: '雕刻关' }).click();
  const q = await toy(page);
  await page.mouse.click(q.x + 30, q.y - 30);
  await page.waitForTimeout(900);
  await ready(page);
  await expect(page.getByRole('button', { name: /清除雕刻（[1-9]/ })).toBeVisible();
  d = await draft(page);
  expect(d.moldEdit.bumps.length).toBeGreaterThan(0);
  await page.getByRole('button', { name: '雕刻开' }).click();
  record('diy2-mold', { outlinePoints: d.moldEdit.outline.length / 2, bumps: d.moldEdit.bumps.length, restDeformation: rest.deformation, pressedDeformation: dented.deformation, pressCracks: pressed.cracks });
  noErrors(errors);
});

test('every option in every step shows a picture that loads', async ({ page }) => {
  const errors = await open(page, '#/diy');
  await page.getByRole('button', { name: '新做一个' }).click();
  await ready(page, 'ball');
  const shown: Record<string, number> = {};
  const check = async (step: string) => {
    const pics = await page.evaluate(async () => {
      const urls = [...document.querySelectorAll('.panel .pic')].map((e) => /url\("(.+)"\)/.exec(getComputedStyle(e).backgroundImage)?.[1] ?? '');
      const ok = new Map<string, boolean>();
      for (const u of new Set(urls)) ok.set(u, !!u && await new Promise<boolean>((r) => { const i = new Image(); i.onload = () => r(i.naturalWidth > 0); i.onerror = () => r(false); i.src = u; }));
      return { n: urls.length, bad: urls.filter((u) => !ok.get(u)).length };
    });
    expect(pics.bad, step).toBe(0);
    shown[step] = pics.n;
  };
  await check('mold');
  for (const [name, step] of [['调填充', 'core'], ['搅拌倒模', 'mix'], ['包夹心', 'filling'], ['加颗粒', 'decor'], ['裹脆壳', 'shell'], ['涂颜色', 'paint'], ['贴装饰', 'adorn']] as const) {
    await page.locator('.steps .step', { hasText: name }).click();
    await ready(page);
    if (step === 'filling') { await page.getByRole('button', { name: '草莓爆浆' }).click(); await ready(page); }
    await check(step);
  }
  // Counted from the lists the panels are made of, so an option that lost its card fails too.
  expect(shown).toMatchObject({ mold: 33, core: FILLER_TYPES.length + COLOR_MODES.length, mix: FILLER_TYPES.length, decor: PARTICLES.length, shell: SHELL_TYPES.length + COVERAGE.length + COAT_TOOLS.length + COLOR_MODES.length, paint: PAINT_CARDS.length + FINISHES.length + PATTERNS.length, adorn: ADORN.length + FACES.length });
  expect(shown.filling).toBeGreaterThan(6);
  record('diy2-pictures', shown);
  noErrors(errors);
});

test('core: a 70/30 foam + silicone blend moves the solver parameters; a top region of rubber is its own material', async ({ page }) => {
  const errors = await open(page, '#/diy');
  await page.getByRole('button', { name: '新做一个' }).click();
  await ready(page, 'ball');
  await page.getByRole('button', { name: /下一步：调填充/ }).click();
  await page.getByRole('button', { name: '慢回弹海绵', exact: true }).click();
  await page.waitForTimeout(300);
  const table = () => page.locator('.resolved dd').allTextContents();
  const before = await table();
  await page.getByRole('button', { name: '+ 混入一种材料' }).click();
  await expect(page.getByText('慢回弹海绵 70% + 硅胶 30%')).toBeVisible();
  const after = await table();
  expect(Number(after[0])).toBeGreaterThan(Number(before[0])); // shear stiffness up
  expect(Number(after[3])).toBeLessThan(Number(before[3])); // creep down (silicone barely creeps)
  await page.getByRole('button', { name: '+ 加一个分区' }).click();
  await page.locator('.part .shapes').getByRole('button', { name: '上半' }).click();
  await page.locator('.part .picker summary').click();
  await page.locator('.part .picker').getByRole('button', { name: '橡胶' }).click();
  await expect(page.locator('.part .picker summary')).toContainText('橡胶');
  await page.waitForTimeout(900);
  await ready(page);
  await shot(page, 'diy2-03-core');
  const d = await draft(page);
  expect(d.filler.blend).toEqual([{ type: 'silicone', ratio: 0.3 }]);
  expect(d.regions[0]).toMatchObject({ shape: 'top', type: 'rubber' });
  record('diy2-core', { foam: before, blend70_30: after });
  noErrors(errors);
});

test('fillings: inject jam, place it by clicking, wrap it, and squeeze until it bursts through the cracked shell', async ({ page }) => {
  const errors = await open(page, '#/diy');
  await page.getByRole('button', { name: '新做一个' }).click();
  await ready(page, 'ball');
  await page.getByRole('button', { name: /下一步：调填充/ }).click();
  await page.locator('.steps .step', { hasText: '包夹心' }).click();
  await page.getByRole('button', { name: '草莓爆浆' }).click();
  await page.waitForFunction(() => window.__crackle.ready() && window.__crackle.stats().sacs.length === 1, null, { timeout: 20_000 });
  await page.waitForTimeout(800);
  await shot(page, 'diy2-04-filling');
  // A second sac goes beside the first; clicking the toy moves the selected one.
  await page.getByRole('button', { name: '+ 加一个夹心' }).click();
  await page.waitForFunction(() => window.__crackle.ready() && window.__crackle.stats().sacs.length === 2, null, { timeout: 20_000 });
  await page.waitForTimeout(700);
  const before = (await draft(page)).fillings[1];
  const p = await toy(page);
  await page.mouse.click(p.x + 45, p.y - 45);
  await page.waitForTimeout(1200);
  await ready(page);
  const moved = (await draft(page)).fillings[1];
  expect(Math.hypot(moved.x - before.x, moved.y - before.y, moved.z - before.z)).toBeGreaterThan(0.05);
  await page.getByRole('button', { name: '去掉', exact: true }).click();
  await page.waitForFunction(() => window.__crackle.ready() && window.__crackle.stats().sacs.length === 1, null, { timeout: 20_000 });

  // Play it with its shell on.
  await page.getByRole('button', { name: /^\d+\s*完成$/ }).click();
  await ready(page, 'ball');
  await page.getByRole('button', { name: '开始捏', exact: true }).click();
  await ready(page, 'ball');
  await page.waitForTimeout(800);
  const whole = await stats(page);
  expect(whole.sacs.map((q) => q.burst)).toEqual([false]);
  expect(whole.particles).toBe(0);
  await page.keyboard.down('Space');
  await toyTime(page, 3800);
  await shot(page, 'diy2-05-burst');
  await page.keyboard.up('Space');
  await toyTime(page, 1500);
  const after = await stats(page);
  const audio = await page.evaluate(() => window.__crackle.audio());
  await shot(page, 'diy2-06-spilled');
  expect(after.sacs[0].burst).toBe(true);
  expect(after.cracks).toBeGreaterThan(0);
  expect(after.particles).toBeGreaterThan(20);
  expect(after.sacs[0].fill).toBeLessThan(0.95);
  expect(after.events.SacBurst).toBe(1);
  await expect(page.getByText(/爆浆 1\/1/)).toBeVisible();
  record('diy2-filling', { cracks: after.cracks, particles: after.particles, left: after.sacs[0].fill, events: after.events, audioPlayed: audio.played });
  noErrors(errors);
});
