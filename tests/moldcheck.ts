// Every mold goes through the same pipeline and must behave: settles without cracking, keeps its
// volume, deforms and cracks locally under a press, and stays finite. Split over molds-1..4.test.ts, which run at once.
import { describe, expect, it } from 'vitest';
import { MOLDS } from '../src/geometry/molds';
import { applyMold } from '../src/game/diy';
import { defaultRecipe } from '../src/game/recipe';
import { asset, World, FingerTool } from './helpers';
import { meshProblem } from '../src/game/assetbuild';
import { faceMin } from '../src/geometry/moldspec';

const PARTS = 4;

export function checkMolds(part: number): void {
const rows: string[] = [];
const mine = MOLDS.filter((_, i) => i % PARTS === part);

describe.each(mine.map((m) => [m.id]))('mold %s', (id) => {
  it('builds, rests, and cracks under a press', () => {
    const t0 = performance.now();
    const a = asset(id);
    const buildMs = performance.now() - t0;
    const r = applyMold(defaultRecipe(id), id);
    r.id = 'moldtest' + id.slice(0, 20).replace(/[^a-z0-9]/gi, '');
    const t1 = performance.now();
    const w = new World(a, r, 'medium');
    const loadMs = performance.now() - t1;
    expect(a.tet.nodes.length / 3).toBeGreaterThan(150);
    // A valid mesh: closed tet boundary and closed, consistently wound visible surface; the shape never crosses its
    // bounds (the mesher would cut it open there).
    expect(meshProblem(a)).toBeNull();
    const m = MOLDS.find((x) => x.id === id)!;
    for (let ax = 0; ax < 3; ax++) for (let side = 0; side < 2; side++) expect(faceMin(m.sdf, m.bounds, ax, side)).toBeGreaterThan(-0.05);
    expect(a.tiles.count).toBeGreaterThan(30);
    // Rest for 2 s: no cracks, no drift, volume kept.
    for (let i = 0; i < 120; i++) w.step(1 / 60);
    expect(w.body.isFinite()).toBe(true);
    if (w.hasShell) expect(w.shell.brokenCount).toBe(0);
    expect(w.stats.volumeRatio).toBeGreaterThan(0.95);
    expect(w.body.kinetic()).toBeLessThan(1e-2);
    // Press straight down onto the top of the toy, from slightly in front.
    const [cx, , cz] = w.center();
    const ox = cx, oy = a.bounds.max[1] + 3, oz = cz + 1.2;
    // Ring shapes (donut) have nothing at the centre: aim at the ring.
    const ring = id === 'donut' ? 0.7 : 0;
    const tx = cx + ring, ty = (a.bounds.min[1] + a.bounds.max[1]) / 2, tz = cz;
    const ox2 = ox + ring;
    const l = Math.hypot(tx - ox, ty - oy, tz - oz);
    const ray = { ox: ox2, oy, oz, dx: (tx - ox2) / l, dy: (ty - oy) / l, dz: (tz - oz) / l };
    const f = new FingerTool(w, 0, 0.24);
    expect(f.begin(ray)).toBe(true);
    let depth = 0, minV = 1;
    const t2 = performance.now();
    for (let i = 0; i < 90; i++) { f.update(ray, Math.min(0.8, i / 50), 1 / 60); w.step(1 / 60); depth = Math.max(depth, f.depth); minV = Math.min(minV, w.stats.volumeRatio); }
    const stepMs = (performance.now() - t2) / 90;
    f.end();
    for (let i = 0; i < 60; i++) { f.update(null, 0, 1 / 60); w.step(1 / 60); }
    expect(w.body.isFinite()).toBe(true);
    expect(depth).toBeGreaterThan(0.05);
    expect(minV).toBeGreaterThan(0.75);
    if (w.hasShell) {
      expect(w.shell.brokenCount).toBeGreaterThan(0);
      expect(w.shell.brokenCount).toBeLessThan(w.shell.bondCount);
    }
    // Free pieces rest on the mat; pieces stuck to the filler may sink with it into the soft mat.
    for (const fr of w.frags.list) expect(fr.pos[1], fr.stuckNode >= 0 ? 'stuck' : 'free').toBeGreaterThan(w.body.floorY - (fr.stuckNode >= 0 ? 0.12 : 0.03));
    rows.push(`${id.padEnd(12)} nodes ${String(a.tet.nodes.length / 3).padStart(4)} tets ${String(a.tet.tets.length / 4).padStart(5)} vis ${String(a.surface.positions.length / 3).padStart(5)} tiles ${String(a.tiles.count).padStart(4)} build ${buildMs.toFixed(0).padStart(5)}ms load ${loadMs.toFixed(0).padStart(4)}ms step ${stepMs.toFixed(1).padStart(4)}ms depth ${depth.toFixed(2)} cracks ${String(w.shell.brokenCount).padStart(4)}/${w.shell.bondCount} minV ${minV.toFixed(3)}`);
  });
});

describe('mold summary', () => {
  it('prints the measured table', () => {
    console.log('\n' + rows.join('\n'));
    expect(rows.length).toBe(mine.length);
  });
});
}
