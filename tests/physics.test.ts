// Physics behaviour of the round squishy, driven the way a player drives it (force-controlled finger).
// Every number asserted here comes from the running solver; nothing is mocked.
import { describe, expect, it } from 'vitest';
import { asset, recipe, press, deformation, World, FingerTool, SqueezeTool, PinchTool, _rayTo as rayTo } from './helpers';
import { FILLER_TYPES, SHELL_TYPES } from '../src/game/recipe';
import type { PhysEvent } from '../src/physics/events';

const TOP: [number, number, number] = [0, 1.6, 0.7];
const SIDE: [number, number, number] = [0.85, 0.9, 0.35];
const frames = (w: World, n: number) => { for (let i = 0; i < n; i++) w.step(1 / 60); };

describe('soft body', () => {
  it('a press deforms locally: nodes near the finger move far more than nodes on the far side', () => {
    const w = new World(asset(), recipe((r) => { r.shell.coverage = 'none'; }));
    const made = new Float64Array(w.body.x);
    const f = new FingerTool(w, 0, 0.24);
    const ray = rayTo(...TOP);
    expect(f.begin(ray)).toBe(true);
    for (let i = 0; i < 60; i++) { f.update(ray, Math.min(0.6, i / 40), 1 / 60); w.step(1 / 60); }
    const c = w.contactors[0];
    const D = deformation(w, made);
    let near = 0, nn = 0, far = 0, nf = 0;
    for (let i = 0; i < w.body.n; i++) {
      const d = Math.hypot(made[i * 3] - c.cx, made[i * 3 + 1] - c.cy, made[i * 3 + 2] - c.cz);
      const disp = D[i];
      if (d < 0.45) { near += disp; nn++; } else if (d > 1.4) { far += disp; nf++; }
    }
    expect(nn).toBeGreaterThan(3);
    expect(near / nn).toBeGreaterThan(4 * (far / nf));
  });

  it('pressing in different places deforms different regions', () => {
    const centroidOfMotion = (target: [number, number, number]) => {
      const w = new World(asset(), recipe((r) => { r.shell.coverage = 'none'; }));
      const made = new Float64Array(w.body.x);
      const f = new FingerTool(w, 0, 0.24), ray = rayTo(...target);
      f.begin(ray);
      for (let i = 0; i < 50; i++) { f.update(ray, Math.min(0.6, i / 30), 1 / 60); w.step(1 / 60); }
      const D = deformation(w, made);
      let sx = 0, sy = 0, sz = 0, s = 0;
      for (let i = 0; i < w.body.n; i++) {
        const k = D[i] ** 4;
        sx += made[i * 3] * k; sy += made[i * 3 + 1] * k; sz += made[i * 3 + 2] * k; s += k;
      }
      return [sx / s, sy / s, sz / s];
    };
    const a = centroidOfMotion(TOP), b = centroidOfMotion(SIDE);
    expect(Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])).toBeGreaterThan(0.35);
    expect(b[0]).toBeGreaterThan(a[0] + 0.25);
  });

  it('materials respond differently: silicone resists, jelly is firm, foam and cream give', () => {
    const depth: Record<string, number> = {};
    for (const t of ['foam', 'silicone', 'jelly', 'cream'] as const) {
      const w = new World(asset(), recipe((r) => { r.filler.type = t; r.shell.coverage = 'none'; }));
      depth[t] = press(w, TOP, 0.8, 0.8, 0.6, 0.3).maxDepth;
    }
    expect(depth.silicone).toBeLessThan(depth.jelly);
    expect(depth.jelly).toBeLessThan(depth.foam * 0.8);
    expect(depth.cream).toBeGreaterThan(depth.silicone * 2);
  });

  it('keeps volume: nearly incompressible jelly stays within 5%, compressible foam within 15%', () => {
    for (const [t, tol] of [['jelly', 0.05], ['foam', 0.15]] as const) {
      const w = new World(asset(), recipe((r) => { r.filler.type = t; r.shell.coverage = 'none'; }));
      const r = press(w, TOP, 1, 0.8, 0.8);
      expect(r.finite).toBe(true);
      expect(r.minVolume).toBeGreaterThan(1 - tol);
      expect(r.maxVolume).toBeLessThan(1.03);
    }
  });

  it('rebounds after release: slow foam rises over seconds, silicone springs back, clay keeps its dent', () => {
    // Mean displacement of the dented surface patch (rigid motion removed), relative to the dent at release.
    const dentCurve = (t: 'foam' | 'silicone' | 'clay') => {
      const w = new World(asset(), recipe((r) => { r.filler.type = t; r.shell.coverage = 'none'; }));
      const made = new Float64Array(w.body.x);
      const f = new FingerTool(w, 0, 0.24), ray = rayTo(...TOP);
      f.begin(ray);
      for (let i = 0; i < 108; i++) { f.update(ray, 0.8 * Math.min(1, i / 36), 1 / 60); w.step(1 / 60); }
      const c = w.contactors[0], x = w.body.x, patch: number[] = [];
      for (let i = 0; i < w.body.n; i++) if (w.body.isSurf[i] && Math.hypot(x[i * 3] - c.cx, x[i * 3 + 1] - c.cy, x[i * 3 + 2] - c.cz) < c.radius + 0.12) patch.push(i);
      const dent = () => { const D = deformation(w, made); let s = 0; for (const i of patch) s += D[i]; return s / patch.length; };
      const d0 = dent();
      f.end();
      const at: Record<number, number> = {};
      for (let i = 1; i <= 360; i++) { f.update(ray, 0, 1 / 60); w.step(1 / 60); if (i === 60 || i === 360) at[i / 60] = dent() / d0; }
      return at;
    };
    const foam = dentCurve('foam'), sil = dentCurve('silicone'), clay = dentCurve('clay');
    expect(sil[1]).toBeLessThan(0.1);
    expect(foam[1]).toBeGreaterThan(0.3);
    expect(foam[6]).toBeLessThan(foam[1] * 0.6);
    expect(clay[6]).toBeGreaterThan(0.25);
  });

  it('a held toy at rest stays still and finite for 10 s', () => {
    const w = new World(asset(), recipe());
    frames(w, 600);
    expect(w.body.isFinite()).toBe(true);
    expect(w.body.kinetic()).toBeLessThan(1e-3);
    expect(w.shell.brokenCount).toBe(0);
  });
});

describe('crunchy shell', () => {
  it('does not crack while the toy rests; cracks start under the finger', () => {
    const w = new World(asset(), recipe());
    frames(w, 120);
    expect(w.shell.brokenCount).toBe(0);
    const firsts: PhysEvent[] = [];
    w.bus.listener = (e) => { if (e.type === 'CrackStart' && firsts.length < 5) firsts.push({ ...e }); };
    const f = new FingerTool(w, 0, 0.24), ray = rayTo(...TOP);
    f.begin(ray);
    for (let i = 0; i < 40 && w.shell.brokenCount === 0; i++) { f.update(ray, Math.min(0.5, i / 30), 1 / 60); w.step(1 / 60); }
    expect(w.shell.brokenCount).toBeGreaterThan(0);
    const c = w.contactors[0];
    expect(firsts.length).toBeGreaterThan(0);
    for (const e of firsts) expect(Math.hypot(e.x - c.cx, e.y - c.cy, e.z - c.cz)).toBeLessThan(0.7);
  });

  it('cracks propagate with load: more pressure, more broken bonds, never all at once', () => {
    const counts = [0.3, 0.6, 1].map((p) => {
      const w = new World(asset(), recipe());
      return press(w, TOP, p, 0.8, 0.6).cracks;
    });
    expect(counts[0]).toBeGreaterThan(0);
    expect(counts[1]).toBeGreaterThan(counts[0]);
    expect(counts[2]).toBeGreaterThan(counts[1]);
    const total = new World(asset(), recipe()).shell.bondCount;
    expect(counts[0]).toBeLessThan(total * 0.15);
    expect(counts[2]).toBeLessThan(total * 0.9);
  });

  it('a hard shell is firmer than bare filler until it cracks', () => {
    const coated = press(new World(asset(), recipe()), TOP, 0.12, 0.5, 0.2).maxDepth;
    const bare = press(new World(asset(), recipe((r) => { r.shell.coverage = 'none'; })), TOP, 0.12, 0.5, 0.2).maxDepth;
    expect(coated).toBeLessThan(bare * 0.8);
  });

  it('pieces separate, fall, and come to rest on the mat without passing through it', () => {
    const w = new World(asset(), recipe());
    press(w, TOP, 1, 0.8, 1.0, 0.6);
    // Rub across the cracked top to peel loose pieces.
    const f = new FingerTool(w, 0, 0.24);
    const a = rayTo(-0.5, 1.5, 0.6), b = rayTo(0.5, 1.5, 0.6);
    f.begin(a);
    for (let i = 0; i < 90; i++) {
      const t = (Math.sin(i / 8) + 1) / 2;
      const ray = { ...a, dx: a.dx + (b.dx - a.dx) * t, dy: a.dy + (b.dy - a.dy) * t, dz: a.dz + (b.dz - a.dz) * t };
      const l = Math.hypot(ray.dx, ray.dy, ray.dz); ray.dx /= l; ray.dy /= l; ray.dz /= l;
      f.update(ray, 0.5, 1 / 60); w.step(1 / 60);
    }
    f.end();
    frames(w, 180);
    expect(w.shell.detachedCount).toBeGreaterThan(0);
    expect(w.frags.list.length).toBeGreaterThan(0);
    for (const fr of w.frags.list) {
      expect(Number.isFinite(fr.pos[1])).toBe(true);
      expect(fr.pos[1]).toBeGreaterThan(w.body.floorY - 0.02);
    }
    expect(w.bus.totals.FragmentImpact).toBeGreaterThan(0);
  });

  it('broken state persists and reset restores the made toy', () => {
    const w = new World(asset(), recipe());
    press(w, TOP, 0.8, 0.6, 0.4, 0.3);
    const broken = w.shell.brokenCount;
    expect(broken).toBeGreaterThan(0);
    frames(w, 240);
    expect(w.shell.brokenCount).toBeGreaterThanOrEqual(broken);
    w.reset();
    expect(w.shell.brokenCount).toBe(0);
    expect(w.frags.list.length).toBe(0);
    frames(w, 60);
    expect(w.shell.brokenCount).toBe(0);
  });

  it('crack events are emitted on the physics frame of the break, at the break location', () => {
    const w = new World(asset(), recipe());
    const seen: PhysEvent[] = [];
    let brokenBefore = 0;
    let mismatch = 0;
    w.bus.listener = (e) => { if (e.type === 'CrackStart' || e.type === 'CrackPropagation') seen.push({ ...e }); };
    const f = new FingerTool(w, 0, 0.24), ray = rayTo(...TOP);
    f.begin(ray);
    for (let i = 0; i < 60; i++) {
      const before = seen.length;
      f.update(ray, Math.min(0.8, i / 40), 1 / 60);
      const t = w.time;
      w.step(1 / 60);
      const newBroken = w.shell.brokenCount - brokenBefore;
      brokenBefore = w.shell.brokenCount;
      const newEvents = seen.slice(before);
      if (newEvents.length !== newBroken) mismatch++;
      for (const e of newEvents) expect(e.time).toBeCloseTo(t, 9);
    }
    expect(seen.length).toBeGreaterThan(0);
    expect(mismatch).toBe(0);
  });
});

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
        r.filler.type = ft; r.shell.type = st;
        for (const k of Object.keys(r.filler.sliders) as (keyof typeof r.filler.sliders)[]) r.filler.sliders[k] = ext;
        for (const k of Object.keys(r.shell.sliders) as (keyof typeof r.shell.sliders)[]) r.shell.sliders[k] = 1 - ext;
      }), 'low');
      const res = press(w, TOP, 1, 0.4, 0.3, 0.2);
      expect(res.finite, `${ft}/${st}/${ext}`).toBe(true);
      expect(res.minVolume, `${ft}/${st}/${ext}`).toBeGreaterThan(0.6);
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
