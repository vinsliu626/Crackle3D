// Every mold, picked through the real DIY panel, rendered in the browser and pressed once.
import { test, expect } from '@playwright/test';
import { open, stats, hold, record, noErrors } from './helpers';
import { MOLDS } from '../src/geometry/molds';

test('all molds build in the worker, render and crack in the browser', async ({ page }) => {
  test.setTimeout(600_000);
  const errors = await open(page, '#/diy');
  await page.getByRole('button', { name: '新做一个' }).click();
  const rows: { id: string; name: string; buildMs: number; cracks: number }[] = [];
  for (const m of MOLDS) {
    await page.locator('.steps .step', { hasText: '选模具' }).click();
    const t0 = Date.now();
    await page.locator('.mold', { hasText: m.name }).first().click();
    await page.waitForFunction((id) => window.__crackle.mold() === id, m.id, { timeout: 30_000 });
    const buildMs = Date.now() - t0;
    // Shell preview needs the shell step; go there so the toy is shown as it will be played.
    await page.locator('.steps .step', { hasText: '裹脆壳' }).click();
    await page.waitForTimeout(900);
    await page.screenshot({ path: `e2e/results/molds/${m.id}.jpg`, type: 'jpeg', quality: 70, clip: { x: 0, y: 60, width: 880, height: 740 } });
    await hold(page, 1600);
    await page.waitForTimeout(300);
    const s = await stats(page);
    rows.push({ id: m.id, name: m.name, buildMs, cracks: s.cracks });
  }
  record('molds', rows);
  for (const r of rows) expect(r.cracks, r.id).toBeGreaterThan(m(r.id).shellCoverage === 'none' ? -1 : 0);
  noErrors(errors);
});

const m = (id: string) => MOLDS.find((x) => x.id === id)!;
