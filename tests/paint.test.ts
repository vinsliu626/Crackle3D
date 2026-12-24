// Paint lives in the made shape: what is laid on one side stays there, dabs add up in order, and erasing takes it off.
import { describe, expect, it } from 'vitest';
import { PaintStore, dabCover } from '../src/render/paint';
import type { PaintStroke } from '../src/game/recipe';

const B = { min: [-1, 0, -1] as [number, number, number], max: [1, 2, 1] as [number, number, number] };
const dab = (o: Partial<PaintStroke>): PaintStroke => ({ t: 'brush', x: 0, y: 1, z: 1, nx: 0, ny: 0, nz: 1, r: 0.3, color: '#ff0000', a: 1, f: 'gloss', layer: 0, ...o });

describe('3D paint', () => {
  it('covers a round patch and nothing behind it', () => {
    const s = new PaintStore(), v = s.sync([dab({})], B, 64).get(0)!;
    const c = v.at(0, 1, 1);
    expect(c.cover).toBeGreaterThan(0.9); expect(c.rgb[0]).toBeGreaterThan(0.9); expect(c.rgb[1]).toBeLessThan(0.1);
    expect(v.at(0, 1, -1).cover).toBe(0); expect(v.at(0.6, 1, 0.8).cover).toBeLessThan(0.02);
  });
  it('later dabs lie on top, half-transparent ones mix, and the same list gives the same paint', () => {
    const list = [dab({}), dab({ color: '#0000ff', a: 0.5 })], s = new PaintStore(), v = s.sync(list, B, 64).get(0)!, c = v.at(0, 1, 1);
    expect(c.rgb[0]).toBeGreaterThan(0.35); expect(c.rgb[0]).toBeLessThan(0.65); expect(c.rgb[2]).toBeGreaterThan(0.35);
    // One dab at a time (as painted) = all at once (as loaded).
    const t = new PaintStore(); t.sync(list.slice(0, 1), B, 64); const u = t.sync(list, B, 64).get(0)!.at(0, 1, 1);
    expect(u.rgb[0]).toBeCloseTo(c.rgb[0], 2); expect(u.rgb[2]).toBeCloseTo(c.rgb[2], 2);
    // Undo.
    const w = t.sync(list.slice(0, 1), B, 64).get(0)!.at(0, 1, 1);
    expect(w.rgb[2]).toBeLessThan(0.05); expect(w.rgb[0]).toBeGreaterThan(0.9);
  });
  it('an eraser takes paint off', () => {
    const v = new PaintStore().sync([dab({}), dab({ t: 'erase' })], B, 64).get(0)!;
    expect(v.at(0, 1, 1).cover).toBeLessThan(0.05);
  });
  it('an airbrush fades towards its edge', () => {
    const d = dab({ t: 'air' }), mid = dabCover(d, 0, 1, 1), edge = dabCover(d, 0.2, 1, 1);
    expect(mid).toBeGreaterThan(edge); expect(edge).toBeGreaterThan(0);
  });
});
