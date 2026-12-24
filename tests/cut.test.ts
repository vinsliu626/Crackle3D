// The knife really parts the toy: nodes and faces are split along the blade, coats and sacs it meets are opened, and
// everything that draws the toy (mirror, shell, cross-section) follows the new mesh.
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { asset, recipe, settle, rayTo, World } from './helpers';
import { defaultCapsule } from '../src/game/recipe';
import type { Recipe } from '../src/game/recipe';
import { HandTools } from '../src/physics/hand';
import { PhysicsClient } from '../src/game/physics';
import { Drive } from '../src/physics/protocol';
import { SectionView } from '../src/render/section';
import { ShellLayerView } from '../src/render/shellview';

/** Volume enclosed by the made visible surface: an open or doubled surface changes it. */
function enclosed(w: { asset: World['asset'] }): number {
  const I = w.asset.surface.indices, R = w.asset.surface.positions;
  let v = 0;
  for (let t = 0; t < I.length; t += 3) {
    const a = I[t] * 3, b = I[t + 1] * 3, c = I[t + 2] * 3;
    v += (R[a] * (R[b + 1] * R[c + 2] - R[b + 2] * R[c + 1]) - R[a + 1] * (R[b] * R[c + 2] - R[b + 2] * R[c]) + R[a + 2] * (R[b] * R[c + 1] - R[b + 1] * R[c])) / 6;
  }
  return v;
}
/** Blade through x = `x`, front to back, going down to `depth`. */
function slice(w: World, x: number, depth = 9): void {
  const hit = new Float64Array(10);
  w.raycast(x, 5, 0, 0, -1, 0, hit);
  expect(w.cutBegin({ p: [x, hit[7], 0], u: [0, 0, 1], f: [0, -1, 0] }, hit[9])).toBe(true);
  for (let v = 0.12; v < Math.min(depth, 2.5); v += 0.12) { const r = w.cutAdvance({ u0: -9, u1: 9, v1: v }); w.step(1 / 60); if (r.done) break; }
  w.cutter.end();
}
const make = (patch: (r: Recipe) => void = () => {}) => new World(asset('ball'), recipe(patch), 'medium');
const jam = (r: Recipe) => { r.fillings = [defaultCapsule('jam', 0, 1, 0, 0.45)]; };

describe('cutting', () => {
  it('goes all the way through: two closed pieces that move on their own, nothing lost', () => {
    const w = make(), n0 = w.body.n, v0 = enclosed(w), k0 = w.cracks;
    slice(w, 0.05);
    expect(w.cutter.pieces).toBe(2);
    // The blade opened one disc of a ball of radius ~1.
    expect(w.cutter.area).toBeGreaterThan(2.4); expect(w.cutter.area).toBeLessThan(3.6);
    expect(w.body.n).toBeGreaterThan(n0 + 40);
    expect(Math.abs(enclosed(w) / v0 - 1)).toBeLessThan(0.01);
    expect(w.cracks).toBeGreaterThan(k0 + 20);
    const mid = () => { const s = [0, 0], m = [0, 0]; for (let i = 0; i < w.body.n; i++) { const p = w.body.pieceOf![i]; s[p] += w.body.x[i * 3]; m[p]++; } return Math.abs(s[0] / m[0] - s[1] / m[1]); };
    const d0 = mid();
    settle(w, 1);
    expect(w.body.isFinite()).toBe(true);
    expect(mid()).toBeGreaterThan(d0 - 0.02);
    // Fresh again after a reset, exactly like a toy never cut.
    w.reset();
    const x = make(); x.reset();
    expect(w.body.n).toBe(n0); expect(w.cutter.pieces).toBe(1); expect(w.topo).toBeNull();
    settle(w, 0.2); settle(x, 0.2);
    let e = 0; for (let i = 0; i < n0 * 3; i++) e = Math.max(e, Math.abs(w.body.x[i] - x.body.x[i]));
    expect(e).toBeLessThan(1e-4);
  });

  it('part of the way: an open wound, still one piece', () => {
    const w = make((r) => { r.shells = []; });
    const v0 = enclosed(w);
    slice(w, 0, 0.6);
    expect(w.cutter.pieces).toBe(1);
    expect(w.cutter.area).toBeGreaterThan(0.3); expect(w.cutter.area).toBeLessThan(1.6);
    expect(Math.abs(enclosed(w) / v0 - 1)).toBeLessThan(0.01);
  });

  it('opens the sac it goes through', () => {
    const w = make(jam);
    settle(w, 0.1);
    expect(w.sacs[0].burst).toBe(false);
    slice(w, 0);
    settle(w, 1);
    expect(w.sacs[0].burst).toBe(true);
    expect(w.fluid.spill.n).toBeGreaterThan(20);
    expect(w.body.isFinite()).toBe(true);
  });
});

describe('what draws a cut toy', () => {
  it('the mirror on the main thread gets the same mesh, pieces and positions as the solver', async () => {
    const r = recipe(jam), ref = new World(asset(), structuredClone(r), 'medium'), hand = new HandTools(ref);
    const client = await PhysicsClient.create('main');
    await client.load(structuredClone(r), asset(), 'medium');
    const F: [number, number, number] = [0, -0.45, -0.893], R: [number, number, number] = [1, 0, 0], at = (t: number) => rayTo(0.1, 1.9 - Math.min(1.7, 1.2 * t), 0.5);
    client.tool({ op: 'handBegin', tool: 'cut', ray: at(0), f: F, r: R }); hand.begin('cut', at(0), F, R);
    for (let i = 0; i < 150; i++) {
      client.frame(1, [Drive.Hand, 0.9], at(i / 60), null);
      hand.update(at(i / 60), 0.9, 1 / 60); ref.step(1 / 60);
    }
    const m = client.world!;
    expect(ref.cutter.area).toBeGreaterThan(0.5);
    expect(m.cutArea).toBeCloseTo(ref.cutter.area, 6); expect(m.pieces).toBe(ref.cutter.pieces); expect(m.visCount).toBe(ref.visCount);
    expect(m.asset.surface.indices.length).toBe(ref.asset.surface.indices.length);
    let e = 0; for (let i = 0; i < m.visCount * 3; i++) e = Math.max(e, Math.abs(m.vis[i] - ref.vis[i]));
    expect(e).toBeLessThan(1e-5);
    expect(m.tool?.kind).toBe('cut');
  });

  it('the cross-section is the whole disc, coat included, before and after a cut', () => {
    const w = make(), s = new SectionView(w);
    s.update(w.center());
    const core = s.stats.coreArea, coat = s.stats.coatArea[0], P = (g: THREE.BufferGeometry) => { const a = g.getAttribute('position'); for (let i = 0; i < g.drawRange.count * 3; i++) if (!Number.isFinite(a.array[i])) return false; return true; };
    expect(core).toBeGreaterThan(2.7); expect(core).toBeLessThan(3.5);
    // A ring as wide as the coat is thick.
    const L = w.layers[0], thick = Math.hypot(L.top[0] - L.bot[0], L.top[1] - L.bot[1], L.top[2] - L.bot[2]);
    expect(coat).toBeGreaterThan(5.2 * thick); expect(coat).toBeLessThan(7.2 * thick);
    slice(w, 0.3);
    s.update(w.center());
    expect(Math.abs(s.stats.coreArea / core - 1)).toBeLessThan(0.08);
    expect(s.stats.coatArea[0]).toBeGreaterThan(coat * 0.7);
    for (const o of s.group.children) expect(P((o as THREE.Mesh).geometry)).toBe(true);
    // Off centre and turned: smaller.
    s.offset = 0.7; s.turn = 0; s.update(w.center());
    expect(s.stats.coreArea).toBeLessThan(core * 0.75);
    s.offset = 0; s.turn = 0.8; s.update(w.center());
    expect(Math.abs(s.stats.coreArea / core - 1)).toBeLessThan(0.1);
    s.dispose();
  });

  it('a view made after the cut still finds every tile of the coat', () => {
    const w = make();
    slice(w, 0.05);
    const v = new ShellLayerView(w, w.layers[0], true), g = v.top.geometry, idx = g.index!, made = g.getAttribute('aMade'), n = w.layers[0].shell.copyCount;
    expect(idx.count).toBe(asset('ball').surface.indices.length);
    for (let i = 0; i < idx.count; i++) if (!(idx.getX(i) < n)) throw new Error('triangle without a point');
    for (let i = 0; i < made.array.length; i++) if (!Number.isFinite(made.array[i])) throw new Error('point without a place');
  });
});

it('a stroke drawn in from beside the toy opens its near edge too; one begun on it starts where it was begun', () => {
  // Drawn from left to right across the front, looking slightly down; how far to the left the wound reaches.
  const F: [number, number, number] = [0, -0.2, -0.98], R: [number, number, number] = [1, 0, 0];
  const left = (outside: boolean) => {
    const w = make((r) => { r.shells = []; }), h = new HandTools(w), at = (i: number) => ({ ox: -0.45 + Math.min(1.7, i / 70), oy: 1.9, oz: 4.7, dx: 0, dy: -0.2, dz: -0.98 });
    h.begin('cut', at(0), F, R, outside);
    for (let i = 0; i < 80; i++) { h.update(at(i), 0.9, 1 / 60); w.step(1 / 60); }
    const P = w.body.pairs, N = w.asset.tet.nodes; let lo = 9;
    for (let k = 0; k < w.body.pairGap.length; k++) lo = Math.min(lo, N[P[k * 2] * 3]);
    return lo;
  };
  const on = left(false), from = left(true);
  expect(on).toBeGreaterThan(-0.75); expect(from).toBeLessThan(on - 0.15);
});
