// DIY 2.0 foundations: recipe v2 (migration, sanitizing hostile input), custom mold specs, core blends,
// per-tet structure and independent shell layers. Everything here runs the real solver.
import { describe, it, expect } from 'vitest';
import { sanitizeRecipe, defaultRecipe, defaultShell, LIMITS, type Recipe } from '../src/game/recipe';
import { MOLD_IDS, MOLDS } from '../src/geometry/molds';
import { compileMold, moldKey, outlineProblem } from '../src/geometry/moldspec';
import { buildAsset, assetRequest, assetKey, meshProblem } from '../src/game/assetbuild';
import { resolveCore, resolveFiller } from '../src/physics/materials';
import { buildStructure } from '../src/physics/structure';
import { World, FingerTool, press, recipe, asset, _rayTo as rayTo } from './helpers';
import type { BodyAsset } from '../src/geometry/build';
import { sculptAt, newMoldUi } from '../src/ui/moldpanel';

const TOP: [number, number, number] = [0, 1.9, 0.35];
const built = new Map<string, BodyAsset>();
function assetOf(r: Recipe): BodyAsset {
  const q = assetRequest(r), k = assetKey(q);
  let a = built.get(k);
  if (!a) { a = buildAsset(k, q); built.set(k, a); }
  return a;
}

describe('recipe v2', () => {
  it('migrates a v1 recipe (one shell object) to shell layers', () => {
    const v1 = { id: 'abcd1234', name: '旧存档', mold: 'bear', filler: { type: 'jelly', color: '#ffffff', color2: '#000000', swirl: 0.2, sliders: { soft: 0.3, elastic: 0.5, viscous: 0.5, rebound: 0.5, density: 0.5 } },
      shell: { type: 'caramel', color: '#aa5500', coverage: 'full', sliders: { hardness: 0.9, thickness: 0.2, brittle: 0.8, tough: 0.1, adhesion: 0.3 }, strokes: [] }, decor: {} };
    const r = sanitizeRecipe(v1, MOLD_IDS);
    expect(r.v).toBe(2);
    expect(r.mold).toBe('bear');
    expect(r.shells).toHaveLength(1);
    expect(r.shells[0].type).toBe('caramel');
    expect(r.shells[0].sliders.hardness).toBeCloseTo(0.9);
    expect(sanitizeRecipe({ ...v1, shell: { ...v1.shell, coverage: 'none' } }, MOLD_IDS).shells).toHaveLength(0);
  });

  it('clamps and caps hostile imports', () => {
    const many = (n: number, v: unknown) => Array.from({ length: n }, () => v);
    const evil = {
      v: 2, id: '<script>', name: '<img onerror=x>'.repeat(10), mold: '../../etc',
      filler: { type: 'plutonium', sliders: { soft: NaN, elastic: Infinity, viscous: -5, rebound: 'x', density: 1e9 }, blend: many(50, { type: 'silicone', ratio: 9 }) },
      shells: many(40, { type: 'sugar', sliders: { thickness: 1e6 }, strokes: many(9000, { x: 1e9, y: NaN, z: 0, r: -1, color: 'red', amount: 5 }) }),
      fillings: many(99, { type: 'jam', rx: 1e5, x: NaN }),
      paint: many(9999, { x: 0 }), decor: { placed: many(5000, { kind: 'star' }) },
      moldEdit: { sx: 1e9, outline: many(999, 5), parts: many(99, { shape: 'sphere' }), bumps: many(99, {}) },
    };
    const r = sanitizeRecipe(evil, MOLD_IDS);
    expect(r.name).not.toMatch(/[<>]/);
    expect(r.name.length).toBeLessThanOrEqual(24);
    expect(r.mold).toBe('ball');
    expect(r.filler.type).toBe(defaultRecipe().filler.type);
    for (const v of Object.values(r.filler.sliders)) { expect(Number.isFinite(v)).toBe(true); expect(v).toBeGreaterThanOrEqual(0); expect(v).toBeLessThanOrEqual(1); }
    expect(r.filler.blend.length).toBeLessThanOrEqual(LIMITS.blend);
    expect(r.filler.blend.reduce((a, b) => a + b.ratio, 0)).toBeLessThanOrEqual(0.95 + 1e-9);
    expect(r.shells.length).toBeLessThanOrEqual(LIMITS.shells);
    expect(r.shells[0].sliders.thickness).toBeLessThanOrEqual(1);
    expect(r.shells[0].strokes.length).toBeLessThanOrEqual(LIMITS.strokes);
    for (const s of r.shells[0].strokes.slice(0, 50)) { expect(Number.isFinite(s.x + s.y + s.z + s.r + s.amount)).toBe(true); expect(s.color).toMatch(/^#[0-9a-f]{6}$/); }
    expect(r.fillings.length).toBeLessThanOrEqual(LIMITS.fillings);
    expect(r.fillings[0].rx).toBeLessThanOrEqual(1.2);
    expect(r.paint.length).toBeLessThanOrEqual(LIMITS.paint);
    expect(r.decor.placed.length).toBeLessThanOrEqual(LIMITS.placed);
    expect(r.moldEdit.parts.length).toBeLessThanOrEqual(LIMITS.parts);
    expect(r.moldEdit.sx).toBeLessThanOrEqual(1.6);
    // Sanitizing is idempotent: a clean recipe passes through unchanged.
    expect(sanitizeRecipe(JSON.parse(JSON.stringify(r)), MOLD_IDS)).toEqual(r);
  });

  it('a default recipe survives a JSON round trip unchanged', () => {
    const r = defaultRecipe('heart');
    expect(sanitizeRecipe(JSON.parse(JSON.stringify(r)), MOLD_IDS)).toEqual(r);
  });
});

describe('mold specs', () => {
  it('an unedited preset compiles to exactly the preset geometry', () => {
    const r = defaultRecipe('star');
    const m = compileMold({ mold: r.mold, edit: r.moldEdit });
    const p = MOLDS.find((x) => x.id === 'star')!;
    expect(m.sdf).toBe(p.sdf);
    expect(m.bounds).toEqual(p.bounds);
    expect(moldKey({ mold: 'star', edit: r.moldEdit })).toBe('star');
  });

  it('rejects broken outlines with a reason', () => {
    expect(outlineProblem([0, 0, 1, 0])).toBeTruthy();
    // bow tie: self-intersecting
    expect(outlineProblem([-0.5, -0.5, 0.5, 0.5, 0.5, -0.5, -0.5, 0.5])).toBeTruthy();
    // tiny triangle
    expect(outlineProblem([0, 0, 0.05, 0, 0, 0.05])).toBeTruthy();
    expect(outlineProblem([-0.6, -0.6, 0.6, -0.6, 0.6, 0.6, -0.6, 0.6])).toBeNull();
  });

  it('a drawn outline becomes a valid, simulatable thick mold', () => {
    const r = defaultRecipe('ball');
    r.mold = 'custom';
    // a rounded "T" outline
    r.moldEdit.outline = [-0.7, 0.2, 0.7, 0.2, 0.7, 0.6, 0.25, 0.6, 0.25, 1.3, -0.25, 1.3, -0.25, 0.6, -0.7, 0.6].map((v, i) => (i % 2 ? v - 0.7 : v));
    r.moldEdit.depth = 0.6; r.moldEdit.round = 0.4;
    const a = assetOf(r);
    expect(meshProblem(a)).toBeNull();
    const w = new World(a, r, 'low');
    for (let i = 0; i < 60; i++) w.step(1 / 60);
    expect(w.body.isFinite()).toBe(true);
    expect(w.shell.tileCount).toBeGreaterThan(20);
  });

  it('edits (stretch, merged part, bumps) change the mesh and stay valid', () => {
    const r = defaultRecipe('ball');
    r.moldEdit.sx = 1.4; r.moldEdit.sy = 0.8;
    r.moldEdit.parts = [{ shape: 'sphere', op: 'add', x: 0, y: 1.6, z: 0, a: 0.45, b: 0.45, c: 0.45, k: 0.15 }];
    r.moldEdit.bumps = [{ x: 0.6, y: 0.9, z: 0.5, r: 0.3, h: 0.12 }];
    const a = assetOf(r), base = asset('ball');
    expect(meshProblem(a)).toBeNull();
    const span = (b: BodyAsset) => b.bounds.max[0] - b.bounds.min[0];
    expect(span(a)).toBeGreaterThan(span(base) * 1.15);
  });
});

describe('sculpting', () => {
  it('a sculpt click on the toy raises the mold exactly there (stretched mold, lifted onto the table)', () => {
    const r = defaultRecipe('ball');
    r.moldEdit.sx = 1.3; r.moldEdit.sy = 0.8;
    const a = assetOf(r);
    // a rest-space surface point on the front of the toy
    const P = a.surface.positions, N = a.surface.normals;
    let v = 0;
    for (let i = 0; i < P.length / 3; i++) if (N[i * 3 + 2] > N[v * 3 + 2]) v = i;
    const p = [P[v * 3], P[v * 3 + 1], P[v * 3 + 2]];
    const ui = newMoldUi();
    ui.sculpt.strength = 0.15; ui.sculpt.size = 0.25;
    sculptAt({ recipe: () => r, pickPreset: () => {}, edit: (fn) => fn(r), rerender: () => {}, toast: () => {} }, ui, a.bounds, p[0], p[1], p[2]);
    expect(r.moldEdit.bumps).toHaveLength(1);
    const before = compileMold({ mold: 'ball', edit: { ...r.moldEdit, bumps: [] } });
    const after = compileMold({ mold: 'ball', edit: r.moldEdit });
    const lift = before.bounds.min[1] - a.bounds.min[1];
    // Just outside the old surface at the clicked point is now inside the mold.
    const q = [p[0], p[1] + lift, p[2] + 0.06];
    expect(before.sdf(q[0], q[1], q[2])).toBeGreaterThan(0);
    expect(after.sdf(q[0], q[1], q[2])).toBeLessThan(0);
    // and the opposite side is untouched
    expect(after.sdf(p[0], p[1] + lift, -p[2] - 0.06)).toBeCloseTo(before.sdf(p[0], p[1] + lift, -p[2] - 0.06), 6);
  });
});

describe('core materials', () => {
  it('a blend lands between its components (70% slow foam + 30% silicone)', () => {
    const s = defaultRecipe().filler.sliders;
    const foam = resolveFiller('foam', s), sil = resolveFiller('silicone', s);
    const mix = resolveCore('foam', s, [{ type: 'silicone', ratio: 0.3 }]);
    expect(mix.mu).toBeGreaterThan(foam.mu);
    expect(mix.mu).toBeLessThan(sil.mu);
    expect(mix.recover).toBeGreaterThan(foam.recover);
    // and the solver feels it: the mix presses less deep than slow foam, deeper than silicone
    const depth = (patch: (r: Recipe) => void) => press(new World(asset(), recipe((r) => { r.shells = []; patch(r); }), 'low'), TOP, 0.6, 0.6, 0.3).maxDepth;
    const dFoam = depth((r) => { r.filler.type = 'foam'; });
    const dMix = depth((r) => { r.filler.type = 'foam'; r.filler.blend = [{ type: 'silicone', ratio: 0.3 }]; });
    const dSil = depth((r) => { r.filler.type = 'silicone'; });
    expect(dMix).toBeLessThan(dFoam);
    expect(dMix).toBeGreaterThan(dSil);
  });

  it('a soft outer band over a firm core is assigned per tet and feels softer on top', () => {
    const plain = recipe((r) => { r.shells = []; r.filler.type = 'silicone'; });
    const banded = recipe((r) => { r.shells = []; r.filler.type = 'silicone'; r.regions = [{ shape: 'band', x: 0, y: 0, z: 0, size: 0.22, type: 'cotton', blend: [], sliders: { ...r.filler.sliders }, color: '#ffffff' }]; });
    const st = buildStructure(asset(), banded);
    const outer = Array.from(st.tetMat).filter((m) => m === 1).length;
    expect(outer).toBeGreaterThan(20);
    expect(outer).toBeLessThan(st.tetMat.length * 0.9);
    const d0 = press(new World(asset(), plain, 'low'), TOP, 0.5, 0.6, 0.3).maxDepth;
    const d1 = press(new World(asset(), banded, 'low'), TOP, 0.5, 0.6, 0.3).maxDepth;
    expect(d1).toBeGreaterThan(d0 * 1.1);
  });

  it('a filling sac never touches the surface, so an intact toy has no exit', () => {
    const r = recipe((x) => { x.fillings = [{ type: 'jam', color: '#cc2244', x: 0, y: 1, z: 0, rx: 0.9, ry: 0.9, rz: 0.9, sliders: { visc: 0.5, speed: 0.5, fill: 0.9, pressure: 0.3, wall: 0.5, burst: 0.5, clarity: 0.5 }, inner: null }]; });
    const a = assetOf(r);
    const st = buildStructure(a, r);
    expect(st.comps.length).toBe(1);
    const nbr = a.tetNbr;
    for (const t of st.comps[0].tets) for (let k = 0; k < 4; k++) expect(nbr[t * 4 + k]).toBeGreaterThanOrEqual(0);
    // the wall surrounds it
    expect(Array.from(st.wall).some((v) => v === 1)).toBe(true);
  });
});

describe('shell layers', () => {
  const twoLayer = (outer: Partial<Recipe['shells'][0]['sliders']>, inner: Partial<Recipe['shells'][0]['sliders']>) => recipe((r) => {
    const a = defaultShell('chocolate', '#5a3020'); Object.assign(a.sliders, inner);
    const b = defaultShell('sugar', '#ff8fa6'); Object.assign(b.sliders, outer);
    r.shells = [a, b];
  });

  it('each layer has its own fracture network', () => {
    const r = twoLayer({}, {});
    r.shells[0].sliders.thickness = 0.8;
    const a = assetOf(r);
    expect(a.layers).toHaveLength(2);
    const w = new World(a, r, 'low');
    expect(w.layers).toHaveLength(2);
    expect(w.layers[0].shell).not.toBe(w.layers[1].shell);
    expect(w.layers[0].shell.tileCount).not.toBe(w.layers[1].shell.tileCount);
    expect(w.cracks).toBe(0);
  });

  it('a weak outer layer cracks first; a tough inner layer can stay whole', () => {
    const r = twoLayer({ thickness: 0.15, brittle: 0.95, tough: 0.05, hardness: 0.7 }, { thickness: 0.9, brittle: 0.1, tough: 0.95, hardness: 0.4 });
    const w = new World(assetOf(r), r, 'low');
    press(w, TOP, 0.55, 0.8, 0.4);
    const outer = w.layers[1].shell.brokenCount, inner = w.layers[0].shell.brokenCount;
    expect(outer).toBeGreaterThan(0);
    expect(inner).toBeLessThan(outer);
    expect(w.body.isFinite()).toBe(true);
  });

  it('a covered inner piece cannot detach while the outer layer still sits on it', () => {
    const r = twoLayer({ thickness: 0.9, tough: 0.95, brittle: 0.1 }, { thickness: 0.15, brittle: 0.95, tough: 0.05, adhesion: 0 });
    const w = new World(assetOf(r), r, 'low');
    press(w, TOP, 1, 0.8, 0.6, 0.4);
    const inner = w.layers[0].shell, outer = w.layers[1].shell;
    // The weak inner layer did crack under the press (so it had pieces that could have come loose).
    expect(inner.brokenCount).toBeGreaterThan(0);
    // Any detached inner tile must have lost the outer layer above it first.
    const T = w.layers[0].asset.tiles;
    for (let t = 0; t < inner.tileCount; t++) {
      if (inner.attached[t] || !inner.coated[t]) continue;
      const ot = w.layers[1].asset.tileOfVert[T.verts[T.vertStart[t]]];
      if (ot >= 0) expect(!outer.attached[ot] || !outer.coated[ot]).toBe(true);
    }
  });

  it('a top-only coating covers only the top', () => {
    const r = recipe((x) => { x.shells[0].coverage = 'top'; x.shells[0].cover = 0.4; });
    const w = new World(asset(), r, 'low');
    const T = w.asset.tiles, B = w.asset.bounds, H = B.max[1] - B.min[1];
    let top = 0, bottom = 0;
    for (let t = 0; t < w.shell.tileCount; t++) if (w.shell.coated[t]) { if (T.centroid[t * 3 + 1] > B.min[1] + H * 0.6) top++; else bottom++; }
    expect(top).toBeGreaterThan(10);
    expect(bottom).toBe(0);
  });

  it('crack events name the layer that cracked', () => {
    const r = twoLayer({ thickness: 0.15, brittle: 0.95, tough: 0.05 }, { thickness: 0.6 });
    const w = new World(assetOf(r), r, 'low');
    const per = [0, 0];
    const finger = new FingerTool(w, 0, 0.24), ray = rayTo(...TOP);
    expect(finger.begin(ray)).toBe(true);
    for (let k = 0; k < 120; k++) {
      finger.update(ray, Math.min(1, k / 50), 1 / 60);
      w.step(1 / 60);
      for (let e = 0; e < w.bus.count; e++) {
        const ev = w.bus.events[e];
        if (ev.type === 'CrackStart' || ev.type === 'CrackPropagation') per[ev.mat]++;
      }
    }
    // Every crack event belongs to a real layer, and the per-layer counts match each layer's broken bonds.
    expect(per[0] + per[1]).toBeGreaterThan(0);
    expect(per[1]).toBe(w.layers[1].shell.brokenCount);
    expect(per[0]).toBe(w.layers[0].shell.brokenCount);
  });
});

describe('undo history', () => {
  it('undo walks back, redo forward, a new edit drops the redo branch', async () => {
    const { History } = await import('../src/game/history');
    const H = new History(3);
    const s = (n: number) => JSON.stringify({ n });
    H.push(s(0)); H.push(s(1)); H.push(s(2));
    expect(H.undo(s(3))).toBe(s(2));
    expect(H.undo(s(2))).toBe(s(1));
    expect(H.redo(s(1))).toBe(s(2));
    H.push(s(9));
    expect(H.canRedo).toBe(false);
    // bounded
    H.push(s(10)); H.push(s(11)); H.push(s(12));
    let k = 0; let cur = s(13);
    for (let x = H.undo(cur); x !== null; x = H.undo(cur)) { cur = x; k++; }
    expect(k).toBe(3);
  });
});
