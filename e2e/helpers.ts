import { expect, Page } from '@playwright/test';
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';

export const RESULTS = 'e2e/results';
mkdirSync(`${RESULTS}/molds`, { recursive: true });

export interface Stats {
  fps: number; frameMs: number; physMs: number; mainMs: number; stepsPerSec: number; droppedMs: number; steps: number; scale: number; quality: string;
  /** Where the simulation runs: 'worker' (default) or 'main' (?physics=main). */
  physics: string;
  cracks: number; detached: number; frags: number; volumeRatio: number; deformation: number; stepMs: number; shellMs: number; fragMs: number;
  events: Record<string, number>;
  /** Spilled filling particles on screen, and every filling sac's state. */
  particles: number;
  /** Decorations on the outside: how many, and how many came off. */
  decor?: { n: number; loose: number };
  sacs: { load: number; fill: number; burst: boolean; open: boolean; merged: boolean }[];
}

type Probe = {
  ready(): boolean; stats(): Stats; audio(): Record<string, unknown>; mode(): string; mold(): string;
  toyScreen(): { x: number; y: number }; gl(): string;
  /** The workbench: station in use and its readings (null: none). */
  bench(): Record<string, any> | null; size(): number[];
};
declare global { interface Window { __crackle: Probe } }

/** Opens a route and waits until the toy is simulated and drawn; fails on any page error. */
export async function open(page: Page, hash = '#/home'): Promise<string[]> {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto('./' + hash);
  await page.waitForFunction(() => window.__crackle?.ready(), null, { timeout: 30_000 });
  await page.waitForTimeout(1200);
  return errors;
}

export const stats = (page: Page) => page.evaluate(() => window.__crackle.stats());
export const toy = (page: Page) => page.evaluate(() => window.__crackle.toyScreen());

/**
 * Waits `ms` of the toy's own time. On a free machine that is `ms` on the clock; when other programs take the processor
 * the toy runs in slow motion, and a press timed by the clock would be a shorter one.
 */
export async function toyTime(page: Page, ms: number): Promise<void> {
  const from = (await stats(page)).steps, t0 = Date.now();
  await page.waitForFunction((to) => window.__crackle.stats().steps >= to, from + (ms * 60) / 1000, { timeout: 30_000 + ms * 10 });
  const took = Date.now() - t0;
  if (took > ms * 1.5 + 300) console.log(`      slow motion: ${ms} ms of the toy's time took ${took} ms`);
}

/** A real (trusted) mouse press held on the toy. */
export async function hold(page: Page, ms: number, dx = 0, dy = 0): Promise<void> {
  const p = await toy(page);
  await page.mouse.move(p.x + dx, p.y + dy);
  await page.mouse.down();
  await toyTime(page, ms);
  await page.mouse.up();
}

export const ready = (page: Page, mold?: string) => page.waitForFunction((m) => window.__crackle.ready() && (!m || window.__crackle.mold() === m), mold, { timeout: 30_000 });
/** Recipe draft as autosaved (IndexedDB meta 'draft'); with `until` waits for the autosave that fits. */
export async function draft(page: Page, until?: (r: any) => boolean): Promise<any> {
  const get = () => page.evaluate(() => new Promise<any>((res) => {
    const rq = indexedDB.open('crackle3d');
    rq.onsuccess = () => { const g = rq.result.transaction('meta').objectStore('meta').get('draft'); g.onsuccess = () => { rq.result.close(); res(g.result?.recipe ?? g.result?.value?.recipe ?? null); }; };
  }));
  for (let i = 0; i < 40; i++) { const r = await get(); if (!until || (r && until(r))) return r; await page.waitForTimeout(150); }
  throw new Error('the draft never got there: ' + JSON.stringify(await get()).slice(0, 400));
}
/** Colour on screen around a point (mean of 7 x 7 CSS px), 0..255. */
export async function seen(page: Page, x: number, y: number): Promise<[number, number, number]> {
  const png = (await page.screenshot({ clip: { x: x - 3, y: y - 3, width: 7, height: 7 } })).toString('base64');
  return page.evaluate(async (b) => {
    const im = new Image(); im.src = 'data:image/png;base64,' + b; await im.decode();
    const c = document.createElement('canvas'); c.width = im.width; c.height = im.height;
    const g = c.getContext('2d')!; g.drawImage(im, 0, 0);
    const d = g.getImageData(0, 0, c.width, c.height).data, o = [0, 0, 0];
    for (let i = 0; i < d.length; i += 4) for (let k = 0; k < 3; k++) o[k] += d[i + k];
    return o.map((v) => Math.round(v / (d.length / 4))) as [number, number, number];
  }, png);
}

export async function shot(page: Page, name: string): Promise<void> {
  await page.screenshot({ path: `${RESULTS}/${name}.png`, timeout: 60_000 }); // a busy machine can keep the picture waiting
}

/** Merges a section into e2e/results/report.json (the source for TEST_REPORT.md). */
/** What an earlier run stored under `section`. */
export function recorded(section: string): Record<string, unknown> {
  const f = `${RESULTS}/report.json`;
  return existsSync(f) ? JSON.parse(readFileSync(f, 'utf8'))[section] ?? {} : {};
}
export function record(section: string, data: unknown): void {
  const f = `${RESULTS}/report.json`;
  const all = existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : {};
  all[section] = data;
  writeFileSync(f, JSON.stringify(all, null, 2));
}

export function noErrors(errors: string[]): void {
  expect(errors.filter((e) => !/favicon|DevTools/.test(e))).toEqual([]);
}
