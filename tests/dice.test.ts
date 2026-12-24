// "Surprise me": whatever comes up can be built, saved and played with; the same seed gives the same toy.
import { describe, expect, it } from 'vitest';
import { World } from './helpers';
import { randomRecipe } from '../src/game/demos';
import { build, play, survivesSaving } from './democheck';
const bare = (r: object) => ({ ...r, id: '', created: 0, updated: 0 });
describe('the dice', () => {
  it('two hundred rolls: all of them valid recipes, hardly two alike', () => {
    const all = Array.from({ length: 200 }, (_, i) => randomRecipe(i + 1));
    for (const r of all) survivesSaving(r);
    expect(bare(randomRecipe(7))).toEqual(bare(all[6]));
    expect(new Set(all.map((r) => JSON.stringify(bare(r)))).size).toBe(200);
    expect(new Set(all.map((r) => r.mold)).size).toBeGreaterThan(20); expect(new Set(all.map((r) => r.filler.type)).size).toBeGreaterThan(10);
  });
  it.each([11, 22, 33, 44, 55, 77])('seed %i makes a toy that works', (seed) => {
    const r = randomRecipe(seed), w = new World(build(r), r, 'medium');
    play(w, 0.8);
    expect(w.sacs.length).toBeGreaterThanOrEqual(Math.min(1, r.fillings.length));
  });
});
