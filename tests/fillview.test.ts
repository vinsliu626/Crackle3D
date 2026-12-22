// How the fillings are drawn and edited: the wet surface around spilled particles, the smoothed sac outline, and sacs
// keeping their place when the mold changes. (The three.js objects are built without a renderer.)
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { FluidSurface } from '../src/render/fluidsurface';
import { Subdivided, FluidView } from '../src/render/fluidview';
import { World } from '../src/physics/world';
import { SqueezeTool } from '../src/physics/tools';
import { applyMold } from '../src/game/diy';
import { defaultCapsule } from '../src/game/recipe';
import { MOLDS } from '../src/geometry/molds';
import { asset, recipe, settle } from './helpers';

/** Every edge shared by exactly two triangles in opposite directions; returns the enclosed (signed) volume. */
function closedVolume(pos: ArrayLike<number>, idx: ArrayLike<number>, ni: number): number {
  const edges = new Map<string, number>();
  let vol = 0;
  for (let t = 0; t < ni; t += 3) {
    const [a, b, c] = [idx[t] * 3, idx[t + 1] * 3, idx[t + 2] * 3];
    for (const [p, q] of [[a, b], [b, c], [c, a]]) edges.set(`${Math.min(p, q)}:${Math.max(p, q)}`, (edges.get(`${Math.min(p, q)}:${Math.max(p, q)}`) ?? 0) + (p < q ? 1 : -1));
    vol += (pos[a] * (pos[b + 1] * pos[c + 2] - pos[b + 2] * pos[c + 1]) + pos[a + 1] * (pos[b + 2] * pos[c] - pos[b] * pos[c + 2]) + pos[a + 2] * (pos[b] * pos[c + 1] - pos[b + 1] * pos[c])) / 6;
  }
  expect([...edges.values()].filter((n) => n !== 0)).toHaveLength(0);
  return vol;
}

describe('spilled liquid surface', () => {
  const R = 0.06;
  const surface = (drops: number[][], flat = 1) => {
    const s = new FluidSurface(R, new THREE.MeshBasicMaterial(), false);
    s.begin();
    for (const [x, y, z] of drops) s.add(x, y, z, 0, 1, 0, flat);
    s.end();
    return s.data();
  };

  it('a lone drop is a closed ball of about the particle size, wound and shaded outward', () => {
    const d = surface([[0.013, 0.4, -0.021]]);
    const v = closedVolume(d.pos, d.idx, d.ni), ball = (4 / 3) * Math.PI * R ** 3;
    expect(v).toBeGreaterThan(ball * 0.6); expect(v).toBeLessThan(ball * 1.4);
    for (let i = 0; i < d.nv; i++) {
      const o = i * 3, out = (d.pos[o] - 0.013) * d.nor[o] + (d.pos[o + 1] - 0.4) * d.nor[o + 1] + (d.pos[o + 2] + 0.021) * d.nor[o + 2];
      expect(out).toBeGreaterThan(0);
    }
  });

  it('neighbouring drops merge into one closed surface, across grid blocks and negative coordinates', () => {
    const drops: number[][] = [];
    for (let i = -6; i <= 6; i++) for (let j = -6; j <= 6; j++) drops.push([i * R * 1.7, R, j * R * 1.7]);
    const d = surface(drops);
    const v = closedVolume(d.pos, d.idx, d.ni);
    const real = 169 * (4 / 3) * Math.PI * R ** 3;
    expect(v).toBeGreaterThan(real * 0.8); expect(v).toBeLessThan(real * 2);
    // One piece: every vertex reachable from the first.
    const to = new Map<number, number[]>();
    for (let t = 0; t < d.ni; t += 3) for (let k = 0; k < 3; k++) { const a = d.idx[t + k], b = d.idx[t + (k + 1) % 3]; if (!to.has(a)) to.set(a, []); to.get(a)!.push(b); }
    const seen = new Set([0]), q = [0];
    while (q.length) for (const n of to.get(q.pop()!) ?? []) if (!seen.has(n)) { seen.add(n); q.push(n); }
    expect(seen.size).toBe(d.nv);
  });

  it('a drop lying on the table is flatter and wider than one in the air', () => {
    const ext = (d: ReturnType<typeof surface>, k: number) => { let lo = 9, hi = -9; for (let i = 0; i < d.nv; i++) { lo = Math.min(lo, d.pos[i * 3 + k]); hi = Math.max(hi, d.pos[i * 3 + k]); } return hi - lo; };
    const air = surface([[0, 1, 0]]), lying = surface([[0, 1, 0]], 0.62);
    expect(ext(lying, 1)).toBeLessThan(ext(air, 1) * 0.8);
    expect(ext(lying, 0)).toBeGreaterThan(ext(air, 0) * 1.1);
  });

  it('many particles grow the buffers and stay finite', () => {
    const drops: number[][] = [];
    for (let i = 0; i < 1800; i++) drops.push([Math.sin(i * 12.9) * 3, 0.05 + (i % 7) * 0.2, Math.cos(i * 78.2) * 3]);
    const d = surface(drops);
    expect(d.nv).toBeGreaterThan(3000);
    for (let i = 0; i < d.nv * 3; i++) if (!Number.isFinite(d.pos[i]) || !Number.isFinite(d.nor[i])) throw new Error('bad vertex ' + i);
  });
});

describe('sac outline', () => {
  it('the smoothed outline stays closed and keeps the volume of the shape', () => {
    // An octahedron: 6 corners, 8 faces, volume 4/3.
    const X = [1, 0, 0, -1, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 1, 0, 0, -1];
    const tri = [0, 2, 4, 2, 1, 4, 1, 3, 4, 3, 0, 4, 2, 0, 5, 1, 2, 5, 3, 1, 5, 0, 3, 5];
    const s = new Subdivided(tri, 2, X), P = s.evaluate(X);
    expect(s.index.length).toBe(8 * 16 * 3);
    const v = closedVolume(P, s.index, s.index.length);
    expect(v).toBeGreaterThan((4 / 3) * 0.97); expect(v).toBeLessThan((4 / 3) * 1.03);
    // It follows the moving nodes: shift and stretch them and the outline does the same.
    const Y = X.map((q, i) => (i % 3 === 1 ? q * 1.5 + 2 : q));
    expect(closedVolume(s.evaluate(Y), s.index, s.index.length)).toBeCloseTo(v * 1.5, 3);
  });

  it('a burst toy draws its sacs and its puddle from the solver state', () => {
    const w = new World(asset('ball'), recipe((r) => { r.shells = []; r.fillings = [defaultCapsule('jam', 0, 1, 0, 0.55)]; r.fillings[0].sliders.burst = 0.2; }), 'low');
    settle(w, 0.3);
    const view = new FluidView(w, true);
    view.update();
    const meshes = () => { const m: THREE.Mesh[] = []; view.group.traverse((o) => { if ((o as THREE.Mesh).isMesh && o.visible) m.push(o as THREE.Mesh); }); return m; };
    expect(meshes()).toHaveLength(1);
    const s = new SqueezeTool(w, 2, 3);
    s.begin(1, 0, 0.45);
    for (let i = 0; i < 120; i++) { s.update(Math.min(1, i / 40), 1 / 60); w.step(1 / 60); }
    expect(w.sacs[0].burst).toBe(true);
    expect(w.spill.n).toBeGreaterThan(20);
    view.update();
    expect(meshes()).toHaveLength(2);
    view.dispose();
  });
});

describe('liquid core', () => {
  it('survives a light squeeze, stays between the palms, and pops on a full one', () => {
    const run = (max: number) => {
      const w = new World(asset('ball'), recipe((r) => { r.shells = []; r.filler.type = 'liquid'; }), 'medium');
      settle(w, 1);
      const s = new SqueezeTool(w, 2, 3);
      s.begin(1, 0, 0.45);
      let top = 0;
      // The same ramp a held squeeze gets in the game (input.ts).
      for (let i = 0; i < 210; i++) { s.update(max * (0.2 + Math.pow(Math.min(1, i / 180), 1.3) * 0.8), 1 / 60); w.step(1 / 60); top = Math.max(top, w.center()[1]); }
      return { burst: w.sacs[0].burst, top, n: w.spill.n };
    };
    const light = run(0.4), full = run(1);
    expect(light.burst).toBe(false);
    expect(full.burst).toBe(true); expect(full.n).toBeGreaterThan(50);
    expect(Math.max(light.top, full.top)).toBeLessThan(1.5);
  });
});

describe('fillings and molds', () => {
  it('a centred sac stays centred and inside when the mold changes', () => {
    const r = recipe((q) => { q.fillings = [defaultCapsule('jam', 0, 0.9, 0, 0.5)]; });
    const a = MOLDS.find((m) => m.id === 'ball')!.bounds;
    r.fillings[0].y = (a.min[1] + a.max[1]) / 2;
    for (const m of MOLDS) {
      const c = applyMold(r, m.id).fillings[0], b = m.bounds;
      expect(c.y).toBeCloseTo((b.min[1] + b.max[1]) / 2 + 0, 1);
      expect(c.ry).toBeLessThan((b.max[1] - b.min[1]) / 2);
    }
    expect(r.fillings[0].rx).toBe(0.5);
  });
});
