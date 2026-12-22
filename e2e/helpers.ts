import { expect, Page } from '@playwright/test';
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';

export const RESULTS = 'e2e/results';
mkdirSync(`${RESULTS}/molds`, { recursive: true });

export interface Stats {
  fps: number; frameMs: number; physMs: number; mainMs: number; stepsPerSec: number; droppedMs: number; scale: number; quality: string;
  /** Where the simulation runs: 'worker' (default) or 'main' (?physics=main). */
  physics: string;
  cracks: number; detached: number; frags: number; volumeRatio: number; deformation: number; stepMs: number; shellMs: number; fragMs: number;
  events: Record<string, number>;
  /** Spilled filling particles on screen, and every filling sac's state. */
  particles: number; sacs: { load: number; fill: number; burst: boolean; open: boolean; merged: boolean }[];
}

type Probe = {
  ready(): boolean; stats(): Stats; audio(): Record<string, unknown>; mode(): string; mold(): string;
  toyScreen(): { x: number; y: number }; gl(): string;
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

/** A real (trusted) mouse press held on the toy. */
export async function hold(page: Page, ms: number, dx = 0, dy = 0): Promise<void> {
  const p = await toy(page);
  await page.mouse.move(p.x + dx, p.y + dy);
  await page.mouse.down();
  await page.waitForTimeout(ms);
  await page.mouse.up();
}

export async function shot(page: Page, name: string): Promise<void> {
  await page.screenshot({ path: `${RESULTS}/${name}.png` });
}

/** Merges a section into e2e/results/report.json (the source for TEST_REPORT.md). */
export function record(section: string, data: unknown): void {
  const f = `${RESULTS}/report.json`;
  const all = existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : {};
  all[section] = data;
  writeFileSync(f, JSON.stringify(all, null, 2));
}

export function noErrors(errors: string[]): void {
  expect(errors.filter((e) => !/favicon|DevTools/.test(e))).toEqual([]);
}
