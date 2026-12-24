// Decorations are glued to a place on the toy: they ride on it, leave with it, come off when the glue gives, and then
// fall and lie about as bodies of their own.
import { describe, expect, it } from 'vitest';
import { asset, recipe, settle, rayTo, World } from './helpers';
import { HandTools } from '../src/physics/hand';
import { FingerTool } from '../src/physics/tools';
import { DECOR_KINDS, defaultShell, type DecorKind, type Placed, type Recipe } from '../src/game/recipe';
import { DECOR } from '../src/game/decorkinds';
import { PhysicsClient } from '../src/game/physics';
import { Drive } from '../src/physics/protocol';

const B = asset('ball').bounds, C = [0, (B.min[1] + B.max[1]) / 2, 0];
/** A decoration on the ball in direction (x, y, z). */
function put(kind: DecorKind, d: [number, number, number], attach = 0.7, s = 1): Placed {
  const l = Math.hypot(...d), [x, y, z] = d.map((v) => v / l), P = asset('ball').surface.positions;
  let best = -Infinity, at = 0;
  for (let i = 0; i < P.length; i += 3) { const k = P[i] * x + (P[i + 1] - C[1]) * y + P[i + 2] * z - 2 * Math.hypot((P[i + 1] - C[1]) * z - P[i + 2] * y, P[i + 2] * x - P[i] * z, P[i] * y - (P[i + 1] - C[1]) * x); if (k > best) { best = k; at = i; } }
  return { kind, x: P[at], y: P[at + 1], z: P[at + 2], s, color: '#ff8899', rot: 0, nx: x, ny: y, nz: z, attach };
}
const toy = (placed: Placed[], fn: (r: Recipe) => void = () => {}) => { const w = new World(asset('ball'), recipe((r) => { r.decor.placed = placed; fn(r); }), 'medium'); settle(w, 0.1); return w; };
const events = (w: World) => { const n: Record<string, number> = {}; w.bus.listener = (e) => { n[e.type] = (n[e.type] ?? 0) + 1; }; return n; };
const run = (w: World, t: number, f?: (t: number) => void) => { for (let s = 0; s < t; s += 1 / 60) { f?.(s); w.step(1 / 60); } };
const bare = (r: Recipe) => { r.shells = []; r.filler.type = 'jelly'; };

describe('decorations', () => {
  it('sit on the outermost coat, face outwards, and stay put on a toy that is left alone', () => {
    const list = DECOR_KINDS.map((k, i) => put(k, [Math.cos(i), 0.4 + 0.05 * i, Math.sin(i)], 0.3));
    const w = toy(list, (r) => { r.shells = [defaultShell('sugar'), defaultShell('glaze')]; }), D = w.decor;
    run(w, 1.5);
    expect(D.n).toBe(list.length); expect(D.looseCount).toBe(0);
    for (let i = 0; i < D.n; i++) {
      const x = D.x[i * 3], y = D.x[i * 3 + 1], z = D.x[i * 3 + 2], p = list[i];
      // The two coats are under it.
      const out = Math.hypot(x, y - C[1], z) - Math.hypot(p.x, p.y - C[1], p.z);
      expect(out).toBeGreaterThan(0.004); expect(out).toBeLessThan(0.2);
      const [qx, qy, qz, qw] = D.q.subarray(i * 4, i * 4 + 4);
      expect(2 * (qx * qz + qw * qy) * p.nx! + 2 * (qy * qz - qw * qx) * p.ny! + (1 - 2 * (qx * qx + qy * qy)) * p.nz!).toBeGreaterThan(0.85);
    }
  });

  it('bend with the core: pressed down, a decoration goes down with the surface and comes back', () => {
    const w = toy([put('pearl', [0.1, 1, 0.5], 1)], bare), y0 = w.decor.x[1], f = new FingerTool(w, 0, 0.24), ray = rayTo(0.05, 1.7, 0.4);
    f.begin(ray);
    let low = y0;
    run(w, 1, () => { f.update(ray, 0.7, 1 / 60); low = Math.min(low, w.decor.x[1]); });
    f.end(); run(w, 1.5, () => f.update(null, 0, 1 / 60));
    expect(y0 - low).toBeGreaterThan(0.12);
    expect(w.decor.looseCount).toBe(0);
    expect(y0 - w.decor.x[1]).toBeLessThan((y0 - low) * 0.5);
  });

  it('glue strength decides: scraping takes the weak ones off and leaves the firm ones', () => {
    const go = (attach: number) => {
      const spots: [number, number, number][] = [[-0.45, 0.16, 1], [-0.15, 0.14, 1], [0.15, 0.13, 1], [0.45, 0.12, 1]];
      const w = toy(spots.map((d) => put('star', d, attach)), (r) => { r.shells = []; r.filler.type = 'silicone'; }), n = events(w), h = new HandTools(w), at = (t: number): [number, number, number] => [-0.7 + 0.9 * t, 1.32, 0.85];
      h.begin('scrape', rayTo(...at(0)), [0, -0.45, -0.893], [1, 0, 0]);
      run(w, 1.6, (t) => h.update(rayTo(...at(t)), 0.6, 1 / 60)); h.end();
      return { off: w.decor.looseCount, events: n.DecorDetach ?? 0 };
    };
    const weak = go(0.05), firm = go(1);
    expect(weak.off).toBeGreaterThan(1); expect(weak.events).toBe(weak.off);
    expect(firm.off).toBeLessThan(weak.off);
  });

  it('leave with their piece of coat when it breaks off', () => {
    const list = Array.from({ length: 24 }, (_, i) => put('bead', [Math.cos(i * 0.9) * 0.9, 0.5 + 0.5 * Math.sin(i * 1.7), Math.sin(i * 0.9)], 1));
    const w = toy(list, (r) => { r.shells = [{ ...defaultShell('sugar'), sliders: { hardness: 0.6, thickness: 0.5, brittle: 0.9, tough: 0.1, adhesion: 0.1 } }]; }), h = new HandTools(w), ray = rayTo(0, 1.7, 0.4);
    h.begin('plate', ray, [0, -0.45, -0.893], [1, 0, 0]);
    run(w, 2.5, () => h.update(ray, 1, 1 / 60)); h.end(); run(w, 1.2, () => h.update(null, 0, 1 / 60));
    const S = w.layers[0], D = w.decor;
    let gone = 0;
    for (let i = 0; i < D.n; i++) {
      if (D.state[i] !== 1) continue;
      // Still stuck: exactly on the coat, wherever that piece is now.
      let near = Infinity, v = 0;
      for (let k = 0; k < S.top.length / 3; k++) { const d = Math.hypot(S.top[k * 3] - D.x[i * 3], S.top[k * 3 + 1] - D.x[i * 3 + 1], S.top[k * 3 + 2] - D.x[i * 3 + 2]); if (d < near) { near = d; v = k; } }
      expect(near).toBeLessThan(1e-5);
      const T = S.asset.tiles; let t = 0; while (T.vertStart[t + 1] <= v) t++;
      if (!S.shell.attached[t]) gone++;
    }
    expect(gone).toBeGreaterThan(0);
  });

  it('loose ones fall, land with a knock, come to rest on the table and do not sink into it or each other', () => {
    const list = Array.from({ length: 12 }, (_, i) => put(DECOR_KINDS[i], [Math.cos(i * 0.52), 0.25, Math.sin(i * 0.52)], 0));
    const w = toy(list, bare), n = events(w), D = w.decor;
    // Shake them off: a hard twist.
    const h = new HandTools(w), at = (t: number): [number, number, number] => [Math.min(1.6, 3 * t), 1.4, 0.9];
    h.begin('twist', rayTo(...at(0)), [0, -0.45, -0.893], [1, 0, 0]);
    run(w, 1, (t) => h.update(rayTo(...at(t)), 1, 1 / 60)); h.end(); run(w, 3, () => h.update(null, 0, 1 / 60));
    expect(D.looseCount).toBeGreaterThan(4); expect(n.DecorImpact ?? 0).toBeGreaterThan(2);
    const was = Float32Array.from(D.x);
    run(w, 0.5);
    let lying = 0;
    for (let i = 0; i < D.n; i++) {
      const o = i * 3;
      expect(Number.isFinite(D.x[o] + D.x[o + 1] + D.x[o + 2])).toBe(true);
      if (D.state[i] === 1) continue;
      expect(D.x[o + 1]).toBeGreaterThan(w.body.floorY + DECOR[list[i].kind].half * 0.7);
      if (Math.hypot(D.x[o] - was[o], D.x[o + 1] - was[o + 1], D.x[o + 2] - was[o + 2]) < 0.02) lying++;
    }
    expect(lying).toBeGreaterThan(D.looseCount * 0.7);
  });

  it('reset puts them all back; a new set goes on without rebuilding the toy', () => {
    const w = toy([put('star', [0, 0.6, 1], 0), put('heart', [0.4, 0.5, 1], 0)], bare), D = w.decor, x0 = Float32Array.from(D.x);
    const h = new HandTools(w), at = (t: number): [number, number, number] => [Math.min(1.6, 3 * t), 1.4, 0.9];
    h.begin('twist', rayTo(...at(0)), [0, -0.45, -0.893], [1, 0, 0]);
    run(w, 1, (t) => h.update(rayTo(...at(t)), 1, 1 / 60)); h.end();
    w.reset();
    expect(D.looseCount).toBe(0);
    for (let i = 0; i < x0.length; i++) expect(Math.abs(D.x[i] - x0[i])).toBeLessThan(0.01);
    const body = w.body;
    w.setDecor([put('bow', [0, 1, 0.2])]);
    w.step(1 / 60);
    expect(w.body).toBe(body); expect(w.decor.n).toBe(1); expect(w.decor.looseCount).toBe(0);
  });
});

describe('decorations through the worker protocol', () => {
  it('the mirror shows the same positions and states, also after the set was changed on the way', async () => {
    const r = recipe((q) => { q.decor.placed = [put('star', [0, 0.5, 1], 0.5), { kind: 'chip', x: 0, y: 1, z: 0, s: 1, color: '#553311', rot: 0 }]; }), c = await PhysicsClient.create('main');
    await c.load(structuredClone(r), asset('ball'), 'medium');
    const ref = new World(asset('ball'), structuredClone(r), 'medium'), go = (n: number) => { for (let i = 0; i < n; i++) { ref.step(1 / 60); c.frame(1, [Drive.Idle, 0], null, null); } };
    const same = () => { const m = c.world!.decor; expect(m.n).toBe(ref.decor.n); for (let i = 0; i < m.n * 3; i++) expect(m.x[i]).toBe(ref.decor.x[i]); for (let i = 0; i < m.n * 4; i++) expect(m.q[i]).toBe(ref.decor.q[i]); expect(m.placed.length).toBe(m.n); };
    go(4); same(); expect(c.world!.decor.n).toBe(1);
    const next = [...r.decor.placed, put('pearl', [0.5, 0.5, 1])];
    c.setDecor(next); expect(c.world!.decor.n).toBe(0); ref.setDecor(next.map((p) => ({ ...p })));
    go(3); same(); expect(c.world!.decor.n).toBe(2);
  });
});
