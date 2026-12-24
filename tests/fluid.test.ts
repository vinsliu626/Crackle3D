// Filling sacs: pressure from the summed-volume constraint, burst at the wall, a tear that exits only through a
// real opening, volume accounting between the sac and the spilled particles, and determinism.
import { describe, expect, it } from 'vitest';
import { writeFileSync } from 'node:fs';
import { World } from '../src/physics/world';
import { FingerTool, SqueezeTool } from '../src/physics/tools';
import { defaultCapsule, defaultShell, type Recipe } from '../src/game/recipe';
import { asset, recipe, rayTo, settle } from './helpers';

const log: string[] = [];
const note = (s: string) => { log.push(s); writeFileSync('tests/.fluid-log.txt', log.join('\n')); };

function sacRecipe(patch: (r: Recipe) => void = () => {}): Recipe {
  return recipe((r) => {
    r.filler.type = 'foam';
    r.fillings = [defaultCapsule('jam', 0, 1, 0, 0.55)];
    patch(r);
  });
}

/** Squeezes from both sides for `t` seconds at pressure p (ramped), returns the peak sac pressure seen. */
function squeeze(w: World, p: number, t: number): number {
  const s = new SqueezeTool(w, 0, 1);
  s.begin(1, 0, 0.5);
  let peak = 0;
  for (let i = 0; i < t * 60; i++) {
    s.update(Math.min(p, (p * i) / 30), 1 / 60);
    w.step(1 / 60);
    for (const q of w.fluid.sacs) peak = Math.max(peak, q.P);
  }
  s.end();
  return peak;
}

describe('filling sacs', () => {
  it('a closed sac holds its volume and carries pressure; a press raises it', () => {
    const w = new World(asset('ball'), sacRecipe((r) => { r.fillings[0].sliders.burst = 1; r.fillings[0].sliders.wall = 1; }), 'medium');
    settle(w, 1);
    const s = w.fluid.sacs[0];
    expect(s).toBeTruthy();
    const rest = s.P, v0 = s.group.volume;
    // Preloaded (over-filled) sac: it settles inflated, between its rest volume and its target.
    expect(v0).toBeGreaterThan(s.v0);
    expect(v0).toBeLessThanOrEqual(s.group.target * 1.001);
    const f = new FingerTool(w, 0, 0.3);
    expect(f.begin(rayTo(0, 1.6, 0.4))).toBe(true);
    let peak = 0, vmin = Infinity;
    for (let i = 0; i < 90; i++) { f.update(null, Math.min(1, i / 40), 1 / 60); w.step(1 / 60); peak = Math.max(peak, s.P); vmin = Math.min(vmin, s.group.volume / v0); }
    f.end();
    note(`press: rest P=${rest.toFixed(3)} peak P=${peak.toFixed(3)} burstP=${s.burstP.toFixed(3)} min V/Vrest=${vmin.toFixed(3)} Vrest/v0=${(v0 / s.v0).toFixed(3)} burst=${s.burst}`);
    expect(s.burst).toBe(false);
    expect(peak).toBeGreaterThan(rest);
    expect(vmin).toBeGreaterThan(0.95); // the liquid does not compress, it moves
  });

  it('a pressed sac gives way: it moves from the finger, spreads across it, keeps its liquid, and comes back', () => {
    const w = new World(asset('ball'), sacRecipe((r) => { r.shells = []; r.filler.type = 'silicone'; Object.assign(r.fillings[0].sliders, { burst: 1, wall: 1 }); }), 'medium');
    settle(w, 1);
    const s = w.fluid.sacs[0], x = w.body.x, T = w.made.tet.tets, inSac = [...new Set([...s.tets].flatMap((t) => [T[t * 4], T[t * 4 + 1], T[t * 4 + 2], T[t * 4 + 3]]))];
    // Middle of the sac measured from the far side of the toy (its back third), and how far it reaches along each axis.
    const N = w.made.tet.nodes, back: number[] = []; for (let n = 0; n < N.length / 3; n++) if (N[n * 3 + 2] < -0.5) back.push(n);
    const look = () => {
      const c = [0, 1, 2].map((k) => back.reduce((q, n) => q + x[n * 3 + k], 0) / back.length), m = [0, 0, 0], sd = [0, 0, 0];
      for (const n of inSac) for (let k = 0; k < 3; k++) m[k] += x[n * 3 + k] / inSac.length;
      for (const n of inSac) for (let k = 0; k < 3; k++) sd[k] += (x[n * 3 + k] - m[k]) ** 2 / inSac.length;
      return { at: m.map((v, k) => v - c[k]), size: sd.map(Math.sqrt), V: s.group.volume };
    };
    const a = look(), f = new FingerTool(w, 0, 0.3);
    expect(f.begin({ ox: 0, oy: 1, oz: 5, dx: 0, dy: 0, dz: -1 })).toBe(true); // from the front, at its height
    for (let i = 0; i < 100; i++) { f.update(null, Math.min(1, i / 40), 1 / 60); w.step(1 / 60); }
    const b = look();
    f.end();
    for (let i = 0; i < 180; i++) { f.update(null, 0, 1 / 60); w.step(1 / 60); } // lifting off, and three seconds
    const c = look();
    note(`moved by the finger: z ${a.at[2].toFixed(3)} -> ${b.at[2].toFixed(3)} -> ${c.at[2].toFixed(3)}; size z ${a.size[2].toFixed(3)} -> ${b.size[2].toFixed(3)}, x ${a.size[0].toFixed(3)} -> ${b.size[0].toFixed(3)}; V ${(b.V / a.V).toFixed(3)}`);
    expect(s.burst).toBe(false);
    expect(b.at[2]).toBeLessThan(a.at[2] - 0.02); // towards the far side
    expect(b.size[2]).toBeLessThan(a.size[2] * 0.95); expect(b.size[0]).toBeGreaterThan(a.size[0] * 1.01);
    expect(b.V / a.V).toBeGreaterThan(0.95);
    expect(Math.abs(c.at[2] - a.at[2])).toBeLessThan(Math.abs(b.at[2] - a.at[2]) * 0.2);
  });

  it('two fillings in one: the inner sac breaks into the outer one, whose wall then has to give before anything comes out', () => {
    for (const [name, patch] of [
      ['one inside the other', (r: Recipe) => { r.fillings = [{ ...defaultCapsule('jam', 0, 1, 0, 0.5), inner: { type: 'milk', color: '#ffffff', ratio: 0.55 } }]; }],
      ['side by side, touching', (r: Recipe) => { r.fillings = [defaultCapsule('jam', -0.27, 1, 0, 0.32), defaultCapsule('milk', 0.27, 1, 0, 0.32)]; }],
    ] as const) {
      const w = new World(asset('ball'), sacRecipe((r) => { patch(r); r.shells = []; for (const c of r.fillings) Object.assign(c.sliders, { fill: 1, pressure: 0.5, burst: 0.25 }); }), 'medium');
      const v0 = w.fluid.inside(); let joined = false;
      const s = new SqueezeTool(w, 0, 1); s.begin(1, 0, 0.5);
      for (let i = 0; i < 260; i++) {
        s.update(Math.min(1, 0.2 + i / 90), 1 / 60); w.step(1 / 60);
        const m = w.sacs; joined ||= m.some((q) => q.merged);
        // Nothing gets out of a sac whose own wall is whole.
        if (m.every((q) => q.merged || !q.burst)) expect(w.fluid.spill.n, name).toBe(0);
        for (const q of m) expect(q.fill, name).toBeLessThan(1.02);
      }
      const kinds = new Set(Array.from(w.fluid.spill.comp.subarray(0, w.fluid.spill.n)));
      note(`${name}: merged ${joined} spill ${w.fluid.spill.n} kinds ${[...kinds]} inside ${(w.fluid.inside() / v0).toFixed(2)}`);
      expect(w.fluid.spill.n, name).toBeGreaterThan(40);
      // What left and what is left add up to what was put in.
      expect(Math.abs(w.fluid.lost() + w.fluid.sacs.reduce((a, q) => a + q.contents.reduce((b, c) => b + c.liquid + c.gas, 0), 0) - w.fluid.sacs.reduce((a, q) => a + q.start, 0))).toBeLessThan(1e-9);
      if (name === 'one inside the other') { expect(joined).toBe(true); expect(kinds.size).toBe(2); }
    }
  });

  it('squeeze pressure scale (calibration log)', () => {
    for (const p of [0.3, 0.6, 1]) {
      const w = new World(asset('ball'), sacRecipe((r) => { r.fillings[0].sliders.burst = 1; r.fillings[0].sliders.wall = 1; }), 'medium');
      settle(w, 1);
      const peak = squeeze(w, p, 1.5);
      note(`squeeze p=${p}: peak P=${peak.toFixed(3)} burstP(max sliders)=${w.fluid.sacs[0].burstP.toFixed(3)} burst=${w.fluid.sacs[0].burst}`);
    }
  });

  it('no shell: a hard squeeze bursts the sac, it tears to the surface and the filling spills; volume is conserved', () => {
    const w = new World(asset('ball'), sacRecipe((r) => { r.shells = []; r.fillings[0].sliders.burst = 0.2; }), 'medium');
    settle(w, 1);
    const s = w.fluid.sacs[0];
    const before = w.fluid.inside();
    squeeze(w, 1, 3);
    settle(w, 1);
    note(`no shell: burst=${s.burst} torn=${s.torn.length} exits=${s.exits.length} open=${s.exits.filter((e) => e.open).length} inside ${before.toFixed(4)} -> ${w.fluid.inside().toFixed(4)} spilled=${w.fluid.spilledVolume().toFixed(4)} particles=${w.fluid.spill.n} events SacBurst=${w.bus.totals.SacBurst} Spill=${w.bus.totals.Spill} CoreTear=${w.bus.totals.CoreTear}`);
    expect(s.burst).toBe(true);
    expect(w.fluid.spill.n).toBeGreaterThan(0);
    expect(w.fluid.inside() + w.fluid.spilledVolume()).toBeCloseTo(before, 6);
    // particles are finite and above the table
    for (let i = 0; i < w.fluid.spill.n; i++) {
      expect(Number.isFinite(w.fluid.spill.x[i * 3 + 1])).toBe(true);
      expect(w.fluid.spill.x[i * 3 + 1]).toBeGreaterThan(-0.01);
    }
  });

  it('an intact shell never leaks: the sac bursts inside but nothing comes out until the shell over the path breaks', () => {
    // A tough, flexible coating that does not crack under this squeeze.
    const w = new World(asset('ball'), sacRecipe((r) => {
      r.fillings[0].sliders.burst = 0.15;
      r.shells = [defaultShell('flex')];
      r.shells[0].sliders.tough = 1; r.shells[0].sliders.thickness = 1;
    }), 'medium');
    settle(w, 1);
    const s = w.fluid.sacs[0];
    squeeze(w, 1, 2.5);
    note(`intact flex shell: burst=${s.burst} torn=${s.torn.length} exits=${s.exits.length} cracks=${w.cracks} spilled=${w.fluid.spilledVolume()}`);
    expect(s.burst).toBe(true);
    // It cracked somewhere, but not over the tear: nothing came out.
    expect(s.exits.length).toBeGreaterThan(0);
    for (const e of s.exits) expect(e.open).toBe(false);
    expect(w.fluid.spilledVolume()).toBe(0);
    expect(w.fluid.spill.n).toBe(0);
  });

  it('a brittle shell that cracks over the tear lets the filling out', () => {
    const w = new World(asset('ball'), sacRecipe((r) => { r.fillings[0].sliders.burst = 0.2; r.shells = [defaultShell('sugar')]; }), 'medium');
    settle(w, 1);
    const s = w.fluid.sacs[0];
    squeeze(w, 1, 3);
    settle(w, 1);
    note(`sugar shell: burst=${s.burst} torn=${s.torn.length} exits=${s.exits.length} open=${s.exits.filter((e) => e.open).length} cracks=${w.cracks} spilled=${w.fluid.spilledVolume().toFixed(4)}`);
    expect(s.burst).toBe(true);
    expect(w.cracks).toBeGreaterThan(0);
    expect(s.exits.some((e) => e.open)).toBe(true);
    expect(w.fluid.spilledVolume()).toBeGreaterThan(0);
  });

  it('default sliders: a firm press does not pop the sac, the full squeeze does', () => {
    const a = new World(asset('ball'), sacRecipe(), 'medium');
    settle(a, 1);
    const f = new FingerTool(a, 0, 0.3);
    f.begin(rayTo(0, 1.6, 0.4));
    for (let i = 0; i < 60; i++) { f.update(null, Math.min(0.6, i / 40), 1 / 60); a.step(1 / 60); }
    f.end();
    const b = new World(asset('ball'), sacRecipe(), 'medium');
    settle(b, 1);
    squeeze(b, 1, 2);
    note(`defaults: press burst=${a.fluid.sacs[0].burst} squeeze burst=${b.fluid.sacs[0].burst} burstP=${b.fluid.sacs[0].burstP.toFixed(3)}`);
    expect(a.fluid.sacs[0].burst).toBe(false);
    expect(b.fluid.sacs[0].burst).toBe(true);
  });

  it('is deterministic', () => {
    const run = () => {
      const w = new World(asset('ball'), sacRecipe((r) => { r.shells = []; r.fillings[0].sliders.burst = 0.2; }), 'medium');
      settle(w, 0.5);
      squeeze(w, 1, 2);
      settle(w, 0.5);
      return Array.from(w.fluid.spill.x.subarray(0, w.fluid.spill.n * 3));
    };
    expect(run()).toEqual(run());
  });
});
