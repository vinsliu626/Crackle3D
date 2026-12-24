// Shared by demos-1, demos-2 and dice (split so that they run side by side): builds a recipe and plays with it.
import { expect, it } from 'vitest';
import { World, SqueezeTool, rayTo } from './helpers';
import { FingerTool } from '../src/physics/tools';
import { DEMOS, demoRecipe } from '../src/game/demos';
import { assetKey, assetRequest, buildAsset } from '../src/game/assetbuild';
import { sanitizeRecipe, type Recipe } from '../src/game/recipe';
import { MOLD_IDS } from '../src/geometry/molds';

const DT = 1 / 60;
export const build = (r: Recipe) => { const q = assetRequest(r); return buildAsset(assetKey(q), q); };
/** Exactly what the editors write: nothing is lost or changed on the way through a save. */
export const survivesSaving = (r: Recipe) => expect(sanitizeRecipe(JSON.parse(JSON.stringify(r)), MOLD_IDS)).toEqual(JSON.parse(JSON.stringify(r)));

/** Pressed on top, then squeezed from both sides until the filling comes out (at most `T` seconds). */
export function play(w: World, T: number): { cracks: number; burst: number; spill: number; off: number } {
  const c = w.center(), ray = rayTo(c[0] + 0.1, c[1] + 0.35, c[2] + 0.45), f = new FingerTool(w, 0, 0.24);
  if (f.begin(ray)) for (let i = 0; i < 60; i++) { f.update(ray, Math.min(1, i / 30), DT); w.step(DT); }
  f.end(); for (let i = 0; i < 12; i++) { f.update(null, 0, DT); w.step(DT); }
  const s = new SqueezeTool(w, 2, 3); s.begin(1, 0, 0.5);
  for (let i = 0; i < T * 60 && w.fluid.spill.n < 40; i++) { s.update(Math.min(1, 0.3 + i / 90), DT); w.step(DT); }
  s.end(); for (let i = 0; i < 10; i++) { s.update(0, DT); w.step(DT); }
  expect(w.body.isFinite()).toBe(true);
  return { cracks: w.cracks, burst: w.sacs.filter((q) => q.burst || q.merged).length, spill: w.fluid.spill.n, off: w.decor.looseCount };
}

export function checkDemos(from: number, to: number): void {
  it.each(DEMOS.slice(from, to).map((d) => [d.name, d] as const))('%s', (_n, d) => {
    const r = demoRecipe(d); survivesSaving(r);
    const w = new World(build(r), r, 'medium');
    // The skin of an air core is meant; anything else the build has to say would be a mistake in the recipe.
    expect(w.structure.notes.filter((q) => !q.includes('薄膜'))).toEqual([]);
    expect(w.decor.n).toBe(r.decor.placed.length);
    const p = play(w, r.fillings.length ? 4 : 0.8);
    if (r.shells.length) expect(p.cracks).toBeGreaterThan(10);
    if (r.fillings.length) { expect(p.burst).toBeGreaterThan(0); expect(p.spill).toBeGreaterThan(10); }
  });
}
