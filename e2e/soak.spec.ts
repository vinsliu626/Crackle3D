// A long sitting: many toys made, broken, cut open and thrown away, the workbench in and out. After the first round has
// filled every cache, neither the page, nor the physics worker, nor the graphics card may hold more than before.
import { test, expect, Page } from '@playwright/test';
import { open, stats, toy, record, ready, noErrors } from './helpers';

const TOYS = ['草莓糖壳果酱', '双层脆皮马卡龙', '透明水晶果冻球', '彩虹糖粒甜甜圈', '多层巧克力熔岩球', '空心蛋壳'];
async function round(page: Page): Promise<void> {
  for (const name of TOYS) {
    await page.goto('./#/demos');
    await page.getByRole('button', { name: `玩${name}`, exact: true }).click(); await page.waitForTimeout(250); await ready(page);
    const p = await toy(page);
    await page.mouse.move(p.x, p.y); await page.keyboard.down('Space'); await page.waitForTimeout(900); await page.keyboard.up('Space');
    await page.getByRole('button', { name: '透视' }).click(); await page.waitForTimeout(150);
    await page.getByRole('button', { name: '重置' }).click(); await page.waitForTimeout(150);
  }
  // The workbench: stirring, the shell step, the painting step.
  await page.goto('./#/diy'); await page.waitForTimeout(400); await ready(page);
  for (const s of ['搅拌倒模', '包夹心', '裹脆壳', '涂颜色', '贴装饰']) { await page.locator('.steps .step', { hasText: s }).click(); await page.waitForTimeout(350); await ready(page); }
}

test('forty-two toys and seven trips to the workbench: memory comes back', async ({ page }) => {
  test.setTimeout(400_000);
  const errors = await open(page, '#/demos'), cdp = await page.context().newCDPSession(page);
  // The workers' own heaps, asked through the browser's debugger.
  const kids: { id: string; name: string }[] = [], waiting = new Map<number, (r: { usedSize: number; backingStorageSize?: number }) => void>(); let n = 0;
  cdp.on('Target.attachedToTarget', (e) => { if (e.targetInfo.type === 'worker') kids.push({ id: e.sessionId, name: /build/.test(e.targetInfo.url) ? 'build' : 'physics' }); });
  cdp.on('Target.receivedMessageFromTarget', (e) => { const m = JSON.parse(e.message); waiting.get(m.id)?.(m.result); });
  await cdp.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: false });
  const ask = (id: string, method: string) => new Promise<{ usedSize: number; backingStorageSize?: number }>((res) => { waiting.set(++n, res); void cdp.send('Target.sendMessageToTarget', { sessionId: id, message: JSON.stringify({ id: n, method }) }); });
  const worker = async (id: string) => { await ask(id, 'HeapProfiler.collectGarbage'); const u = await ask(id, 'Runtime.getHeapUsage'); return (u.usedSize + (u.backingStorageSize ?? 0)) / 1048576; };
  const measure = async () => {
    // Always the same toy on the mat, everything collected.
    await page.goto('./#/demos'); await page.getByRole('button', { name: '玩草莓糖壳果酱', exact: true }).click(); await page.waitForTimeout(400); await ready(page); await page.waitForTimeout(700);
    for (let i = 0; i < 3; i++) { await cdp.send('HeapProfiler.collectGarbage'); await page.waitForTimeout(150); }
    const u = await cdp.send('Runtime.getHeapUsage') as unknown as { usedSize: number; backingStorageSize?: number }, main = (u.usedSize + (u.backingStorageSize ?? 0)) / 1048576;
    const workers: Record<string, number> = {}; for (const k of kids) workers[k.name + 'MB'] = +(await worker(k.id)).toFixed(1);
    const gpu = (await stats(page) as unknown as { gpu: { geometries: number; textures: number; programs: number } }).gpu;
    return { mainMB: +main.toFixed(1), ...(workers as { physicsMB: number; buildMB: number }), workers: page.workers().length, ...gpu, nodes: await page.evaluate(() => document.querySelectorAll('*').length) };
  };
  await round(page); const first = await measure();
  const log = [first];
  for (let k = 0; k < 6; k++) { await round(page); log.push(await measure()); }
  record('soak', { toys: 7 * TOYS.length, log });
  const last = log.at(-1)!;
  expect(last.mainMB).toBeLessThan(first.mainMB * 1.25 + 5);
  expect(last.physicsMB).toBeLessThan(first.physicsMB * 1.25 + 5); expect(last.buildMB).toBeLessThan(first.buildMB * 1.25 + 5);
  expect(last.geometries).toBeLessThanOrEqual(first.geometries + 6); expect(last.textures).toBeLessThanOrEqual(first.textures + 4); expect(last.programs).toBeLessThanOrEqual(first.programs + 12);
  expect(last.workers).toBe(first.workers); expect(last.nodes).toBeLessThan(first.nodes + 50);
  noErrors(errors);
});
