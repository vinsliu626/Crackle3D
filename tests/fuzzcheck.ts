// Shared by fuzz-1 and fuzz-2: recipes nobody would make (every number at or past its end, damaged fields, fillings and
// parts anywhere), and hands that do anything. Whatever happens, the toy stays a toy: finite, on the table, within caps.
import { expect, it } from 'vitest';
import { appendFileSync } from 'node:fs';
import { World } from './helpers';
import { build } from './democheck';
import { HandTools } from '../src/physics/hand';
import { SqueezeTool } from '../src/physics/tools';
import { TOOLS } from '../src/physics/protocol';
import { rng } from '../src/geometry/sdf';
import { FILLINGS } from '../src/physics/materials';
import { DECOR_KINDS, FILLER_TYPES, SHELL_TYPES, sanitizeRecipe, type Recipe } from '../src/game/recipe';
import { MOLD_IDS } from '../src/geometry/molds';
import { rayTo } from './helpers';

/** Numbers as a damaged or hostile file might have them. */
export function hostile(seed: number): Recipe {
  const r = rng(seed), pick = <T>(l: readonly T[]): T => l[Math.floor(r() * l.length)];
  const v = (): unknown => { const q = r(); return q < 0.35 ? 0 : q < 0.7 ? 1 : q < 0.8 ? 1e9 : q < 0.86 ? -1e9 : q < 0.9 ? 'x' : q < 0.93 ? null : q < 0.95 ? NaN : r(); };
  const at = (w: number, lo: number, hi: number) => ({ x: (r() - 0.5) * 2 * w, y: lo + r() * (hi - lo), z: (r() - 0.5) * 2 * w });
  const sl = (...k: string[]) => Object.fromEntries(k.map((q) => [q, v()]));
  const list = <T>(n: number, f: () => T) => Array.from({ length: Math.floor(r() * (n + 1)) }, f), color = () => pick(['#ff0000', '#00ff88', 'red', '', '#ffffff']);
  const raw = {
    v: 2, mold: pick([...MOLD_IDS, 'nope', 'ball', 'ball']),
    moldEdit: { sx: 0.5 + r() * 1.1, sy: v(), sz: 0.5 + r() * 1.1, round: v(), depth: v(), fill: pick([1, 1, 0.35, 0.6]), sym: r() < 0.5,
      parts: list(3, () => ({ shape: pick(['sphere', 'box', 'torus', 'cylinder', '?']), op: pick(['add', 'add', 'sub']), ...at(1.4, 0, 2.4), a: r() * 1.4, b: r() * 1.4, c: r() * 1.4, k: v() })),
      bumps: list(12, () => ({ ...at(1, 0, 2), r: v(), h: v() })), cuts: list(1, () => ({ nx: v(), ny: v(), nz: v(), d: 0.6 + r() })) },
    filler: { type: pick(FILLER_TYPES), color: color(), color2: color(), swirl: v(), sliders: sl('soft', 'elastic', 'viscous', 'rebound', 'density', 'porosity', 'tensile', 'tear', 'plastic', 'tack', 'compress', 'heavy'), blend: list(3, () => ({ type: pick(FILLER_TYPES), ratio: v() })), cure: v() },
    regions: list(2, () => ({ shape: pick(['band', 'sphere', 'top', 'left']), ...at(1, 0, 2), size: v(), type: pick(FILLER_TYPES), sliders: sl('soft', 'elastic', 'density') })),
    fillings: list(5, () => ({ type: pick(Object.keys(FILLINGS)), ...at(1, 0, 2), rx: v(), ry: v(), rz: v(), sliders: sl('visc', 'speed', 'fill', 'pressure', 'wall', 'burst'), inner: r() < 0.3 ? { type: 'milk', ratio: v() } : null })),
    shells: list(3, () => ({ type: pick(SHELL_TYPES), color: color(), sliders: sl('hardness', 'thickness', 'brittle', 'tough', 'adhesion', 'cure'), coverage: pick(['full', 'full', 'top', 'painted']), cover: v(), glue: v(), strokes: list(20, () => ({ ...at(1, 0, 2), r: v(), amount: v(), th: v(), m: pick(SHELL_TYPES) })) })),
    decor: { glitter: v(), stars: v(), bubbles: v(), beads: v(), particleSize: v(), placed: list(40, () => ({ kind: pick(DECOR_KINDS), ...at(1.2, 0, 2.4), nx: v(), ny: v(), nz: v(), s: v(), rot: v(), attach: v() })) },
    paint: list(50, () => ({ t: 'brush', ...at(1, 0, 2), nx: v(), ny: v(), nz: v(), r: v(), a: v(), layer: v() })),
  };
  return sanitizeRecipe(raw, MOLD_IDS);
}

const REASON = /[\u4e00-\u9fff]/;
export function checkFuzz(from: number, to: number): void {
  it.each(Array.from({ length: to - from }, (_, i) => from + i))('seed %i', (seed) => {
    const r = hostile(seed), T0 = performance.now();
    let a;
    // Shapes that cannot be a toy are refused with a reason the player can read.
    try { a = build(r); } catch (e) { expect((e as Error).message).toMatch(REASON); if (process.env.CUTOUT) appendFileSync(process.env.CUTOUT, `${seed} refused: ${(e as Error).message}\n`); return; }
    const w = new World(a, r, 'low'), h = new HandTools(w), rand = rng(seed + 1000);
    for (let k = 0; k < 4; k++) {
      const c = w.center(), e = w.extent(), tool = TOOLS[Math.floor(rand() * TOOLS.length)], p: [number, number, number] = [c[0] + (rand() - 0.5) * e, c[1] + rand() * e * 0.5, c[2] + rand() * e * 0.5], d: [number, number, number] = [(rand() - 0.5) * 2, (rand() - 0.7) * 1.5, (rand() - 0.5) * 2];
      const s = tool === 'squeeze' || tool === 'finger' || tool === 'stretch' ? new SqueezeTool(w, 2, 3) : null, ray = rayTo(...p);
      if (s) s.begin(1, 0, rand()); else h.begin(tool, ray, [ray.dx, ray.dy, ray.dz], [1, 0, 0]);
      for (let i = 0; i < 34; i++) { const q = Math.min(1, 0.4 + i / 20), u = i / 34; if (s) s.update(q, 1 / 60); else h.update(rayTo(p[0] + d[0] * u, p[1] + d[1] * u, p[2] + d[2] * u), q, 1 / 60); w.step(1 / 60); }
      if (s) s.end(); else h.end();
      for (let i = 0; i < 8; i++) { if (s) s.update(0, 1 / 60); else h.update(null, 0, 1 / 60); w.step(1 / 60); }
    }
    const b = w.body, x = b.x;
    expect(b.isFinite()).toBe(true);
    let far = 0; for (let i = 0; i < b.n * 3; i++) far = Math.max(far, Math.abs(x[i]));
    expect(far, 'the toy stays on the bench').toBeLessThan(12);
    for (let i = 0; i < w.fluid.spill.n * 3; i++) if (!Number.isFinite(w.fluid.spill.x[i])) throw new Error('spill');
    expect(w.fluid.spill.n).toBeLessThanOrEqual(240); expect(w.frags.list.length).toBeLessThanOrEqual(1200);
    expect(w.frags.list.every((f) => f.pos.every(Number.isFinite))).toBe(true);
    if (process.env.CUTOUT) appendFileSync(process.env.CUTOUT, `${seed} ${r.mold} n${b.n} tets${b.nT} frags${w.frags.list.length} spill${w.fluid.spill.n} far${far.toFixed(1)} vol${w.stats.volumeRatio.toFixed(2)} ${(performance.now() - T0).toFixed(0)}ms\n`);
  });
}
