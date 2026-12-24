// Every hand tool acts through forces, contacts and cuts: what it does is measured on the toy, not on the tool.
import { describe, expect, it } from 'vitest';
import { asset, recipe, settle, rayTo, World } from './helpers';
import { HandTools } from '../src/physics/hand';
import { defaultCapsule, defaultShell, type Recipe } from '../src/game/recipe';
import type { ToolName } from '../src/physics/protocol';

type P = [number, number, number];
const F: P = [0, -0.45, -0.893], R: P = [1, 0, 0];
/** Uses a tool along `path` (t in seconds) with the pressure of a held pointer, then lets go for `rest` seconds. */
function use(w: World, tool: ToolName, path: (t: number) => P, T: number, rest = 0, p = (t: number) => 0.2 + 0.8 * Math.min(1, t / 1.5)) {
  const h = new HandTools(w), ev: Record<string, number> = {}, v0 = w.body.volume();
  let minV = 1, def = 0, force = 0;
  w.bus.listener = (e) => { ev[e.type] = (ev[e.type] ?? 0) + 1; };
  const ok = h.begin(tool, rayTo(...path(0)), F, R);
  for (let t = 0; t < T; t += 1 / 60) {
    h.update(rayTo(...path(t)), p(t), 1 / 60); w.step(1 / 60);
    minV = Math.min(minV, w.body.volume() / v0); def = Math.max(def, w.stats.deformation); force = Math.max(force, w.toolState.force);
  }
  const shown = w.tool?.kind;
  h.end();
  for (let t = 0; t < rest; t += 1 / 60) { h.update(null, 0, 1 / 60); w.step(1 / 60); }
  expect(w.body.isFinite()).toBe(true);
  return { ok, ev, minV, def, force, shown };
}
const toy = (patch: (r: Recipe) => void) => { const w = new World(asset('ball'), recipe(patch), 'medium'); settle(w, 0.1); return w; };
const bare = (type: Recipe['filler']['type']) => (r: Recipe) => { r.shells = []; r.filler.type = type; };
const still = (...p: P) => () => p;

describe('hand tools', () => {
  it('knead: two palms move the core about without tearing it; it comes back', () => {
    const w = toy(bare('jelly')), r = use(w, 'knead', (t) => [0.35 * Math.sin(t * 4), 1.4, 0.9], 1.5, 1.2);
    expect(r.ok).toBe(true); expect(r.shown).toBe('knead');
    expect(r.def).toBeGreaterThan(0.06);
    expect(w.tool).toBeNull(); expect(w.holding).toBe(true);
    expect(w.stats.deformation).toBeLessThan(r.def * 0.6);
  });

  it('twist: the top turns against the bottom, and a coat cracks around the waist', () => {
    const w = toy(() => {}), y = w.center()[1];
    const angle = (up: boolean) => {
      const X = w.body.x, Q = w.body.rest, c = w.center();
      let s = 0, k = 0, qx = 0, qz = 0, n = 0;
      for (let i = 0; i < w.body.n; i++) { qx += Q[i * 3]; qz += Q[i * 3 + 2]; n++; }
      qx /= n; qz /= n;
      for (let i = 0; i < w.body.n; i++) {
        if (up ? Q[i * 3 + 1] < y + 0.35 : Q[i * 3 + 1] > y - 0.35) continue;
        const ax = Q[i * 3] - qx, az = Q[i * 3 + 2] - qz, bx = X[i * 3] - c[0], bz = X[i * 3 + 2] - c[2];
        s += ax * bz - az * bx; k += ax * bx + az * bz;
      }
      return Math.atan2(s, k);
    };
    use(w, 'twist', (t) => [Math.min(1.4, 1.4 * t), 1.4, 0.9], 1.2);
    expect(Math.abs(angle(true) - angle(false))).toBeGreaterThan(0.3);
    expect(w.cracks).toBeGreaterThan(60);
  });

  it('ball, roller and plate: a small, a long and a wide area of coat gives way', () => {
    const run = (tool: ToolName, path: (t: number) => P, T: number) => { const w = toy(() => {}); use(w, tool, path, T); return w.cracks; };
    const ball = run('ball', (t) => [-0.4 + 0.5 * t, 1.7, 0.6], 1.2), roller = run('roller', (t) => [0, 1.7, 0.2 + 0.4 * Math.sin(t * 3)], 1.2), plate = run('plate', still(0, 1.7, 0.4), 1.4);
    expect(ball).toBeGreaterThan(20);
    expect(roller).toBeGreaterThan(ball);
    expect(plate).toBeGreaterThan(ball);
  });

  it('scrape: loosens a glaze where the edge goes and pries it off, slowly or back and forth', () => {
    for (const path of [(t: number): P => [-0.6 + 0.6 * t, 1.4, 0.8], (t: number): P => [0.5 * Math.sin(t * 5), 1.4, 0.8]]) {
      const w = toy((r) => { r.shells = [defaultShell('glaze')]; }), r = use(w, 'scrape', path, 2);
      expect(w.detached).toBeGreaterThan(5); expect(w.detached).toBeLessThan(w.shell.tileCount * 0.5);
      expect(r.ev.Scrape).toBeGreaterThan(5);
    }
  });

  it('peel: a flexible coat comes off in a piece', () => {
    const w = toy((r) => { r.shells = [defaultShell('flex')]; });
    use(w, 'peel', (t) => [0.7 * t, 1.4 + 0.25 * t, 0.95], 1.6);
    expect(w.detached).toBeGreaterThan(8);
    expect(Math.max(...w.frags.list.map((f) => f.tiles.length))).toBeGreaterThan(5);
  });

  it('tweezers: lift one tile', () => {
    const w = toy(() => {});
    use(w, 'tweezers', (t) => [0.2 + 0.4 * t, 1.4 + 0.5 * t, 0.95], 1.4);
    expect(w.detached).toBeGreaterThan(0); expect(w.detached).toBeLessThan(30);
  });

  it('a needle goes in wherever it is put, not only where the mesh has a node', () => {
    for (const p of [[-0.35, 1.1, 0.8], [0.2, 1.2, 0.9], [0.4, 0.8, 0.8], [0.1, 0.6, 0.9]] as P[]) {
      const w = new World(asset(), recipe(), 'medium');
      use(w, 'poke', still(...p), 0.8, 0.1);
      expect(w.holes.length, String(p)).toBe(1);
    }
  });
  it('needle: goes in under pressure, leaves a hole, and the punctured sac leaks through it', () => {
    const w = toy((r) => { r.shells = []; r.filler.type = 'foam'; r.fillings = [defaultCapsule('jam', 0, 1, 0, 0.4)]; });
    // A touch does not get through.
    use(w, 'poke', still(0, 1, 1), 0.3, 0.2, () => 0.02);
    expect(w.holes.length).toBe(0);
    const r = use(w, 'poke', still(0, 1, 1), 1.8, 0.2, () => 0.9);
    expect(w.holes.length).toBeGreaterThan(0); expect(r.ev.Pierce).toBeGreaterThan(0);
    const f0 = w.sacs[0].fill;
    use(w, 'extrude', still(0, 1, 1), 1.4, 0, (t) => Math.min(0.6, 0.2 + t * 0.4));
    expect(w.fluid.spill.n).toBeGreaterThan(10); expect(w.sacs[0].fill).toBeLessThan(f0);
  });

  it('extrude: two palms press the filling out and the toy ends up flatter', () => {
    const w = toy((r) => { r.shells = []; r.filler.type = 'foam'; r.fillings = [defaultCapsule('jam', 0, 1, 0, 0.45)]; });
    const r = use(w, 'extrude', still(0, 0.9, 1), 2);
    expect(w.sacs[0].burst).toBe(true); expect(w.sacs[0].fill).toBeLessThan(0.8);
    expect(w.fluid.spill.n).toBeGreaterThan(40); expect(r.minV).toBeLessThan(0.9);
  });
});
