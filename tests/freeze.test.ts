// A toy saved as it is, broken and leaking, goes on exactly as it would have without the pause.
import { describe, expect, it } from 'vitest';
import { asset, recipe, rayTo, settle, World, FingerTool, SqueezeTool } from './helpers';
import { HandTools } from '../src/physics/hand';
import { fits, freeze, thaw, type Frozen } from '../src/physics/freeze';
import { defaultCapsule, defaultShell, type Recipe } from '../src/game/recipe';

const DT = 1 / 60, F: [number, number, number] = [0, -0.52, -0.85], R: [number, number, number] = [1, 0, 0];
const rich = (): Recipe => recipe((r) => {
  r.shells = [{ ...defaultShell('chocolate'), strokes: [{ x: 0, y: 1.6, z: 0.4, r: 0.4, color: '#ffffff', amount: 1, th: 0.5, m: 'ice' }] }, defaultShell('sugar')];
  r.fillings = [defaultCapsule('jam', 0.1, 0.95, 0, 0.45), { ...defaultCapsule('milk', -0.45, 0.8, 0, 0.24), inner: null }];
  r.decor.placed = [
    { kind: 'pearl', x: 0, y: 1.7, z: 0.5, nx: 0, ny: 0.8, nz: 0.6, s: 1, rot: 0, color: '#ffffff', attach: 0.1 },
    { kind: 'star', x: 0.5, y: 1.3, z: 0.6, nx: 0.5, ny: 0.4, nz: 0.7, s: 1, rot: 0, color: '#ffd34f', attach: 0.9 },
  ];
});

/** Breaks it: a hard squeeze until the sac bursts, a knife through the side, a needle in the front. */
function wreck(w: World): void {
  const sq = new SqueezeTool(w, 2, 3), f = new FingerTool(w, 0, 0.24), h = new HandTools(w);
  const top = rayTo(0.1, 1.5, 0.5), a = rayTo(-0.35, 1.1, 0.8);
  h.begin('poke', a, F, R); for (let i = 0; i < 110; i++) { h.update(a, Math.min(1, i / 40), DT); w.step(DT); } h.end(); for (let i = 0; i < 15; i++) { h.update(null, 0, DT); w.step(DT); }
  if (f.begin(top)) for (let i = 0; i < 70; i++) { f.update(top, Math.min(1, i / 40), DT); w.step(DT); }
  f.end(); for (let i = 0; i < 10; i++) { f.update(null, 0, DT); w.step(DT); }
  sq.begin(1, 0, 0.5); for (let i = 0; i < 110; i++) { sq.update(1, DT); w.step(DT); }
  sq.end(); for (let i = 0; i < 20; i++) { sq.update(0, DT); w.step(DT); }
  const c = w.center();
  h.begin('cut', rayTo(c[0] + 0.45, c[1] + 0.9, c[2] + 0.3), F, R);
  for (let i = 0; i < 70; i++) { h.update(rayTo(c[0] + 0.45, c[1] + 0.9 - i * 0.03, c[2] + 0.3), 1, DT); w.step(DT); }
  h.end(); for (let i = 0; i < 15; i++) { h.update(null, 0, DT); w.step(DT); }
}

/** Squeezed once more, so that what is loose inside comes out of the wounds. */
function again(w: World): void { const sq = new SqueezeTool(w, 2, 3); sq.begin(1, 0, 0.5); for (let i = 0; i < 90; i++) { sq.update(1, DT); w.step(DT); } sq.end(); for (let i = 0; i < 20; i++) { sq.update(0, DT); w.step(DT); } }

const look = (w: World) => ({
  x: Array.from(w.body.x.subarray(0, w.body.n * 3)), v: Array.from(w.body.v.subarray(0, w.body.n * 3)), vis: Array.from(w.vis.subarray(0, w.visCount * 3)),
  layers: w.layers.map((l) => ({ top: Array.from(l.top), broken: Array.from(l.shell.broken), attached: Array.from(l.shell.attached), damage: Array.from(l.shell.damage) })),
  frags: w.frags.list.map((f) => [f.id, ...f.pos, ...f.q]), spill: Array.from(w.fluid.spill.x.subarray(0, w.fluid.spill.n * 3)), sacs: w.sacs,
  decor: [...w.decor.x, ...w.decor.state], pieces: w.cutter.pieces, holes: w.holes.length, tris: Array.from(w.asset.surface.indices), time: w.time,
});

describe('saving a toy as it is', () => {
  it('a broken, cut, leaking toy goes on bit for bit after being saved and laid over a new one', () => {
    const w = new World(asset(), rich(), 'medium'); wreck(w); again(w);
    expect(w.cracks).toBeGreaterThan(50); expect(w.sacs.some((s) => s.burst)).toBe(true); expect(w.fluid.spill.n).toBeGreaterThan(20);
    expect(w.cutter.area).toBeGreaterThan(0.1); expect(w.holes.length).toBeGreaterThan(0);
    const s = structuredClone(freeze(w, asset())) as Frozen;
    expect(s.data.byteLength).toBeLessThan(12e6);
    const u = new World(asset(), rich(), 'medium');
    expect(u.cracks).toBe(0);
    thaw(u, asset(), s);
    expect(look(u)).toEqual(look(w)); expect(u.bus.totals).toEqual(w.bus.totals);
    // Both are played with in the same way.
    const evs: string[][] = [[], []];
    [w, u].forEach((q, k) => {
      q.bus.listener = (e) => evs[k].push(`${e.type} ${e.energy} ${e.x}`);
      settle(q, 0.4);
      const c = q.center(), ray = rayTo(c[0] - 0.2, c[1] + 0.5, c[2] + 0.4), f = new FingerTool(q, 0, 0.24);
      if (f.begin(ray)) for (let i = 0; i < 50; i++) { f.update(ray, Math.min(1, i / 30), DT); q.step(DT); }
      f.end(); for (let i = 0; i < 30; i++) { f.update(null, 0, DT); q.step(DT); }
    });
    expect(evs[0].length).toBeGreaterThan(0); expect(evs[1]).toEqual(evs[0]);
    expect(look(u)).toEqual(look(w));
    // And it can still be made whole again, like any toy.
    u.reset(); w.reset();
    expect(u.cracks).toBe(0); expect(u.cutter.pieces).toBe(1); expect(look(u)).toEqual(look(w));
  });

  it('a state does not go onto another toy, and damage is noticed', () => {
    const w = new World(asset(), recipe(), 'medium'); settle(w, 0.1);
    const s = freeze(w, asset());
    expect(fits(new World(asset(), rich(), 'medium'), s)).toBe(false);
    const cube = new World(asset('cube'), recipe((r) => { r.mold = 'cube'; }), 'medium');
    expect(() => thaw(cube, asset('cube'), s)).toThrow();
    expect(() => thaw(new World(asset(), recipe(), 'medium'), asset(), { ...s, data: s.data.slice(8) })).toThrow();
  });
});
