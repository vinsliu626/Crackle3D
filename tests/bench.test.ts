// The workbench: what stirring, pouring and injecting do to the batch, as physics and not as animation.
import { describe, expect, it } from 'vitest';
import { World, asset, press, recipe, settle } from './helpers';
import { MoldTool } from '../src/physics/moldtool';
import { Bowl, N, mixViscosity } from '../src/craft/bowl';
import { Injector, LevelTable, pourRate } from '../src/craft/pour';
import { cured, hexRGB, resolveCore } from '../src/physics/materials';

/** Stirs in circles of radius 0.55, `w` turns a second. */
const stir = (b: Bowl, s: number, w = 1) => { for (let i = 0; i < s * 60; i++) { const a = (i / 60) * w * Math.PI * 2; b.stir(0.55 * Math.cos(a), 0.55 * Math.sin(a)); b.step(1 / 60); } b.lift(); };
/** Stirs the way a hand does: round and round, sweeping from the middle to the rim and back. */
const sweep = (b: Bowl, s: number) => { for (let i = 0; i < s * 60; i++) { const t = i / 60, a = t * Math.PI * 2, r = 0.5 + 0.32 * Math.sin(t * 1.9); b.stir(r * Math.cos(a), r * Math.sin(a)); b.step(1 / 60); } b.lift(); };
const total = (b: Bowl, k: number) => { let s = 0, n = 0; for (let c = 0; c < N * N; c++) if (b.mask[c]) { s += b.parts[k].f[c]; n++; } return s / n; };

describe('mixing bowl', () => {
  it('keeps what was poured: ratios are the amounts, before and after stirring', () => {
    const b = new Bowl();
    b.pour('foam', 0, 0, 0.7); for (let i = 0; i < 10; i++) b.pour('silicone', 0.3, 0.1, 0.03);
    expect(total(b, 0)).toBeCloseTo(0.7, 2); expect(total(b, 1)).toBeCloseTo(0.3, 2);
    stir(b, 3);
    expect(total(b, 0)).toBeCloseTo(0.7, 2); expect(total(b, 1)).toBeCloseTo(0.3, 2);
    const r = b.batch()!;
    expect(r.type).toBe('foam'); expect(r.blend).toHaveLength(1); expect(r.blend[0].type).toBe('silicone'); expect(r.blend[0].ratio).toBeCloseTo(0.3, 5);
  });

  it('is uneven until it is stirred, and nothing mixes by itself', () => {
    const b = new Bowl();
    b.pour('jelly', 0, 0, 0.5); b.pour('cream', 0.5, 0, 0.5);
    const first = b.evenness().material;
    expect(first).toBeLessThan(0.65);
    for (let i = 0; i < 180; i++) b.step(1 / 60);
    expect(b.evenness().material).toBeCloseTo(first, 3);
    stir(b, 2); const some = b.evenness().material; stir(b, 10); const more = b.evenness().material;
    expect(some).toBeGreaterThan(first); expect(more).toBeGreaterThan(some); expect(more).toBeGreaterThan(0.85);
  });

  it('dye leaves streaks at first and one colour in the end; yellow into blue turns green', () => {
    const b = new Bowl();
    b.pour('cream', 0, 0, 1);
    for (const [c, x] of [['#2456d8', -0.4], ['#ffd91a', 0.4], ['#ffd91a', 0.1]] as const) b.dye(c, x, 0);
    const raw = b.batch()!;
    expect(raw.swirl).toBeGreaterThan(0.3); expect(raw.color2).not.toBe(raw.color);
    sweep(b, 2);
    const half = b.batch()!;
    expect(half.swirl).toBeGreaterThan(0.3);
    sweep(b, 12);
    const done = b.batch()!, [r, g, bl] = hexRGB(done.color);
    expect(done.swirl).toBeLessThan(raw.swirl * 0.35);
    expect(g).toBeGreaterThan(r); expect(g).toBeGreaterThan(bl);
    // Twice the dye, a deeper colour.
    const c = new Bowl(), d = new Bowl();
    for (const [q, n] of [[c, 1], [d, 4]] as const) { q.pour('cream', 0, 0, 1); for (let i = 0; i < n; i++) q.dye('#e8303c', 0, 0); stir(q, 8); }
    expect(hexRGB(d.batch()!.color)[1]).toBeLessThan(hexRGB(c.batch()!.color)[1] - 0.05);
  });

  it('a thick mix holds the stick back and stops sooner; beating a mix fast puts air in, slow stirring does not', () => {
    expect(mixViscosity('liquid')).toBeLessThan(mixViscosity('cream')); expect(mixViscosity('cream')).toBeLessThan(mixViscosity('rubber'));
    const run = (t: 'liquid' | 'rubber') => { const b = new Bowl(); b.pour(t, 0, 0, 1); b.stir(-0.7, 0); b.step(1 / 60); for (let i = 0; i < 8; i++) { b.stir(0.7, 0); b.step(1 / 60); } const x = b.rod.x; b.lift(); for (let i = 0; i < 20; i++) b.step(1 / 60); return { x, e: b.u.reduce((a, u, i) => a + u * u + b.v[i] ** 2, 0) }; };
    const thin = run('liquid'), thick = run('rubber');
    expect(thin.x).toBeGreaterThan(thick.x + 0.1); expect(thin.e).toBeGreaterThan(thick.e * 5);
    const slow = new Bowl(), fast = new Bowl();
    slow.pour('cream', 0, 0, 1); fast.pour('cream', 0, 0, 1);
    stir(slow, 5, 0.5); stir(fast, 5, 2);
    expect(slow.batch()!.bubbles).toBeLessThan(0.02); expect(fast.batch()!.bubbles).toBeGreaterThan(0.2);
  });

  it('a step is cheap and stays finite under wild stirring', () => {
    const b = new Bowl();
    for (const t of ['foam', 'liquid', 'rubber', 'gel'] as const) b.pour(t, 0.2, 0.2, 0.4);
    // Measured against a fixed sum done in turn with it, the quickest of ten each: what the step costs, not what else the
    // machine is doing. Measured 0.152 to 0.157 of it (2026-12-23, i7-12650H, with every core busy with other things).
    const sum = () => { let q = 0; for (let i = 0; i < 1_500_000; i++) q += Math.sin(i) * 0.5; return q; };
    let best = Infinity, unit = Infinity, keep = 0;
    for (let n = 0; n < 10; n++) {
      const t0 = performance.now(); for (let i = n * 30; i < n * 30 + 30; i++) { b.stir(Math.sin(i * 1.7), Math.cos(i * 2.3)); b.step(1 / 60); }
      const t1 = performance.now(); keep += sum(); best = Math.min(best, (t1 - t0) / 30); unit = Math.min(unit, performance.now() - t1);
    }
    expect(Number.isFinite(keep)).toBe(true);
    expect(best / unit).toBeLessThan(0.25);
    expect([...b.u, ...b.v].every(Number.isFinite)).toBe(true);
    expect(b.parts.reduce((a, _, k) => a + total(b, k), 0)).toBeCloseTo(1, 3);
  });
});

describe('pouring and injecting', () => {
  it('the level follows the shape: a ball rises fast at the bottom and top, slowly in the middle', () => {
    const A = asset('ball'), T = new LevelTable(A.tet.nodes, A.tet.tets);
    expect(T.level(0)).toBeCloseTo(0, 1); expect(T.level(1)).toBe(1); expect(T.level(0.5)).toBeCloseTo(0.5, 1);
    expect(T.level(0.1)).toBeGreaterThan(0.14); expect(T.below(T.level(0.3))).toBeCloseTo(0.3, 2);
    expect(T.level(0.55) - T.level(0.45)).toBeLessThan(T.level(0.1) - T.level(0.0));
  });
  it('tipping further pours faster, a thick mix slower', () => {
    expect(pourRate(0, 0.1)).toBe(0); expect(pourRate(1, 0.05)).toBeGreaterThan(pourRate(0.5, 0.05) * 2); expect(pourRate(1, 0.5)).toBeLessThan(pourRate(1, 0.01) * 0.4);
  });
  it('the pocket grows while the plunger is held; a stiff core and a thick filling slow it, and it never passes its limit', () => {
    const go = (kind: 'syringe' | 'bag', mu: number, thick: number, s = 1.5) => { const j = new Injector(kind, mu, thick, 0.6); for (let i = 0; i < s * 60; i++) j.step(1 / 60); return j.radius; };
    const soft = go('syringe', 900, 0.2);
    expect(soft).toBeGreaterThan(0.35); expect(soft).toBeLessThan(0.55);
    expect(go('syringe', 2600, 0.2)).toBeLessThan(soft * 0.85); expect(go('syringe', 900, 1)).toBeLessThan(soft); expect(go('bag', 900, 1)).toBeGreaterThan(go('syringe', 900, 1));
    expect(go('bag', 500, 0, 20)).toBeLessThanOrEqual(0.6 + 1e-9);
  });
});

describe('mold and curing', () => {
  const pull = (stick: 'silicone' | 'gel' | 'foam', cure = 1) => {
    const w = new World(asset('ball'), recipe((r) => { r.shells = []; r.filler.type = stick; r.filler.blend = []; if (cure < 1) r.filler.cure = cure; }), 'low'), m = new MoldTool(w);
    settle(w, 0.3); m.close();
    const x0 = Math.max(...Array.from({ length: w.body.n }, (_, i) => w.body.x[i * 3]));
    for (let i = 0; i < 20; i++) { w.step(1 / 60); m.after(); }
    const idle = w.bus.totals.StickyRelease, still = w.grabs[0].held.every(Boolean) && w.grabs[1].held.every(Boolean);
    let free = -1, wide = x0;
    for (let i = 1; i <= 150 && free < 0; i++) { m.pull(1, (i / 60) * 0.9); w.step(1 / 60); m.after(); wide = Math.max(wide, ...Array.from({ length: w.body.n }, (_, k) => w.body.x[k * 3])); if (!w.grabs[1].active) free = (i / 60) * 0.9; }
    return { w, m, idle, still, free, stretch: wide - x0 };
  };
  it('a closed mold holds the toy without a sound; pulling a half off stretches it until it lets go', () => {
    const a = pull('silicone');
    expect(a.still).toBe(true); expect(a.idle).toBe(0);
    expect(a.free).toBeGreaterThan(0.02); expect(a.stretch).toBeGreaterThan(0.01); expect(a.w.bus.totals.Demold).toBe(1);
    expect(a.w.grabs[0].active).toBe(true);
    for (let i = 1; i <= 120; i++) { a.m.pull(0, (i / 60) * 0.9); a.w.step(1 / 60); a.m.after(); }
    expect(a.w.bus.totals.Demold).toBe(2); expect(a.m.on).toBe(false);
  });
  it('a sticky toy follows its mold further before it comes free', () => {
    const a = pull('silicone'), b = pull('gel');
    expect(b.w.filler.stick).toBeGreaterThan(a.w.filler.stick);
    expect(b.free).toBeGreaterThan(a.free); expect(b.stretch).toBeGreaterThan(a.stretch);
  });
  it('no spot is left hanging on the mold and drawn out: the toy comes out in the shape it went in', () => {
    const { w, m } = pull('foam');
    for (let i = 1; i <= 60; i++) { m.pull(0, (i / 60) * 0.9); w.step(1 / 60); m.after(); }
    settle(w, 1);
    const still = new World(asset('ball'), recipe((r) => { r.shells = []; r.filler.type = 'foam'; r.filler.blend = []; }), 'low');
    settle(still, 1);
    const Q = w.asset.tet.tets, near = Array.from({ length: w.body.n }, () => new Set<number>());
    for (let t = 0; t < Q.length; t += 4) for (let a = 0; a < 4; a++) for (let b = 0; b < 4; b++) if (a !== b) near[Q[t + a]].add(Q[t + b]);
    // How far a node lies off what those around it moved by.
    const d = (n: number, k: number) => w.body.x[n * 3 + k] - still.body.x[n * 3 + k];
    const off = near.map((s, n) => Math.hypot(...[0, 1, 2].map((k) => { let q = 0; for (const j of s) q += d(j, k); return d(n, k) - q / s.size; })));
    expect(Math.max(...off)).toBeLessThan(0.09);
  });
  it('a core that has not set is softer and stickier; full cure changes nothing', () => {
    const f = resolveCore('silicone', recipe().filler.sliders, []);
    expect(cured(f, 1)).toBe(f); expect(cured(f)).toBe(f);
    const wet = cured(f, 0.3);
    expect(wet.mu).toBeLessThan(f.mu * 0.6); expect(wet.stick).toBeGreaterThan(f.stick + 0.2); expect(wet.creep).toBeGreaterThan(f.creep);
    const dent = (cure: number) => press(new World(asset('ball'), recipe((r) => { r.shells = []; r.filler.type = 'silicone'; if (cure < 1) r.filler.cure = cure; }), 'low'), [0, 1.9, 0.2], 0.6, 0.4, 0.4).maxDepth;
    expect(dent(0.3)).toBeGreaterThan(dent(1) * 1.2);
  });
});
