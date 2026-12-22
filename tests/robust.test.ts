// Tools, extreme settings and long random play (kept apart from physics.test.ts so both run at once).
import { describe, expect, it } from 'vitest';
import { asset, recipe, press, World, FingerTool, SqueezeTool, PinchTool, _rayTo as rayTo } from './helpers';
import { FILLER_TYPES, SHELL_TYPES } from '../src/game/recipe';

const TOP: [number, number, number] = [0, 1.6, 0.7];
const frames = (w: World, n: number) => { for (let i = 0; i < n; i++) w.step(1 / 60); };

describe('tools and robustness', () => {
  it('squeeze and pinch stay finite and deform the toy', () => {
    const w = new World(asset(), recipe());
    const s = new SqueezeTool(w, 0, 1);
    s.begin(1, 0, 0.5);
    for (let i = 0; i < 90; i++) { s.update(Math.min(1, i / 45), 1 / 60); w.step(1 / 60); }
    expect(w.body.isFinite()).toBe(true);
    expect(w.stats.deformation).toBeGreaterThan(0.01);
    s.end();
    const p = new PinchTool(w, 0);
    const [cx, cy, cz] = w.center();
    const ray = rayTo(cx, cy + 0.2, cz + 0.6);
    expect(p.begin(ray, -ray.dx, -ray.dy, -ray.dz)).toBe(true);
    for (let i = 0; i < 60; i++) { p.update(ray, Math.min(1, i / 30)); w.step(1 / 60); }
    p.end();
    frames(w, 60);
    expect(w.body.isFinite()).toBe(true);
  });

  it('extreme slider values stay finite for every filler and shell', () => {
    for (const ft of FILLER_TYPES) for (const ext of [0, 1]) {
      const st = SHELL_TYPES[(FILLER_TYPES.indexOf(ft) + ext) % SHELL_TYPES.length];
      const w = new World(asset(), recipe((r) => {
        r.filler.type = ft; r.shells[0].type = st;
        for (const k of Object.keys(r.filler.sliders) as (keyof typeof r.filler.sliders)[]) r.filler.sliders[k] = ext;
        const ss = r.shells[0].sliders; for (const k of Object.keys(ss) as (keyof typeof ss)[]) ss[k] = 1 - ext;
      }), 'low');
      const res = press(w, TOP, 1, 0.4, 0.3, 0.2);
      expect(res.finite, `${ft}/${st}/${ext}`).toBe(true);
      // A fluid core may burst and drain through the cracked shell: what left is not a collapse.
      const lost = w.fluid.lost() / w.body.restVolume;
      expect(res.minVolume + lost, `${ft}/${st}/${ext}`).toBeGreaterThan(0.6);
    }
  });

  it('survives a long session of random presses, rubs and squeezes', () => {
    const w = new World(asset(), recipe((r) => { r.filler.type = 'gel'; }), 'medium');
    const f = new FingerTool(w, 0, 0.24);
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let k = 0; k < 14; k++) {
      const target: [number, number, number] = [(rnd() - 0.5) * 1.4, 0.6 + rnd() * 1.1, 0.2 + rnd() * 0.6];
      const ray = rayTo(...target);
      if (!f.begin(ray)) continue;
      const p = 0.3 + rnd() * 0.7;
      for (let i = 0; i < 50; i++) { f.update(ray, p * Math.min(1, i / 20), 1 / 60); w.step(1 / 60); }
      f.end();
      for (let i = 0; i < 25; i++) { f.update(null, 0, 1 / 60); w.step(1 / 60); }
      expect(w.body.isFinite()).toBe(true);
    }
    expect(w.stats.volumeRatio).toBeGreaterThan(0.8);
    expect(w.stats.volumeRatio).toBeLessThan(1.1);
    expect(w.frags.list.length).toBeLessThanOrEqual(400);
  });
});
