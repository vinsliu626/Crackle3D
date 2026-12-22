// Event -> voice mapping. The Web Audio graph itself is exercised in the browser (e2e); here we check
// that every voice comes from a physics event and that its parameters follow the physics.
import { describe, expect, it } from 'vitest';
import { Director, BUDGET, VoiceCtx } from '../src/audio/director';
import type { PhysEvent, PhysEventType } from '../src/physics/events';
import { asset, recipe, World, FingerTool, _rayTo as rayTo } from './helpers';
import { AudioEngine } from '../src/audio/engine';

const CTX: VoiceCtx = { shell: 'sugar', filler: 'foam', hardness: 0.5, thickness: 0.5, wet: 0.2, soft: 0.5 };
const ev = (type: PhysEventType, p: Partial<PhysEvent> = {}): PhysEvent => ({ type, x: 0, y: 1, z: 0, energy: 0.5, size: 0.1, speed: 2, surface: 1, mat: 0, time: 0, ...p });
const pan = (x: number) => Math.max(-1, Math.min(1, x));
const seq = () => { let s = 1; return () => ((s = (s * 16807) % 2147483647) / 2147483647); };

describe('audio director', () => {
  it('a crack storm becomes a few solo cracks plus one cluster, within the per-frame cap', () => {
    const d = new Director();
    const events = Array.from({ length: 60 }, (_, i) => ev(i % 3 ? 'CrackPropagation' : 'CrackStart', { energy: (i % 10) / 10 }));
    const plans = d.plan(events, events.length, 1, CTX, pan, seq());
    expect(plans.length).toBeLessThanOrEqual(BUDGET.perFrame);
    expect(plans.filter((p) => p.kind === 'crack').length).toBe(4);
    expect(plans.some((p) => p.kind === 'crackle')).toBe(true);
  });

  it('rate-limits sustained cracking to the budget', () => {
    const d = new Director();
    let cracks = 0;
    for (let f = 0; f < 120; f++) {
      const events = Array.from({ length: 6 }, () => ev('CrackPropagation'));
      cracks += d.plan(events, events.length, f / 60, CTX, pan, seq()).filter((p) => p.kind === 'crack' || p.kind === 'crackle').length;
    }
    // Two seconds: the bucket starts full, then refills at the budget rate.
    expect(cracks).toBeLessThanOrEqual(BUDGET.crack * 3 + 1);
    expect(cracks).toBeGreaterThan(BUDGET.crack);
  });

  it('impact loudness follows impact energy; small pieces ring higher; mat vs gel', () => {
    const d = new Director();
    const r = seq();
    const soft = d.plan([ev('FragmentImpact', { energy: 0.1 })], 1, 1, CTX, pan, r)[0];
    const hard = d.plan([ev('FragmentImpact', { energy: 0.9 })], 1, 2, CTX, pan, r)[0];
    expect(hard.gain).toBeGreaterThan(soft.gain);
    const small = d.plan([ev('FragmentImpact', { size: 0.04 })], 1, 3, CTX, pan, () => 0.5)[0];
    const big = d.plan([ev('FragmentImpact', { size: 0.3 })], 1, 4, CTX, pan, () => 0.5)[0];
    expect(small.rate).toBeGreaterThan(big.rate);
    expect(d.plan([ev('FragmentImpact', { surface: 1 })], 1, 5, CTX, pan, r)[0].kind).toBe('tink');
    expect(d.plan([ev('FragmentImpact', { surface: 0 })], 1, 6, CTX, pan, r)[0].kind).toBe('thud');
  });

  it('shell material and sliders change the crack voice', () => {
    const one = (c: VoiceCtx) => new Director().plan([ev('CrackStart')], 1, 1, c, pan, () => 0.5)[0];
    expect(one({ ...CTX, shell: 'caramel' }).rate).toBeGreaterThan(one({ ...CTX, shell: 'wax' }).rate);
    expect(one({ ...CTX, hardness: 1 }).rate).toBeGreaterThan(one({ ...CTX, hardness: 0 }).rate);
    expect(one({ ...CTX, thickness: 0 }).rate).toBeGreaterThan(one({ ...CTX, thickness: 1 }).rate);
    expect(one({ ...CTX, shell: 'wax' }).bright).toBeLessThan(one(CTX).bright);
  });

  it('stereo position follows the event position; bad numbers never reach the graph', () => {
    const d = new Director();
    const l = d.plan([ev('BubblePop', { x: -2 })], 1, 1, CTX, pan, () => 0.5)[0];
    const rr = d.plan([ev('BubblePop', { x: 2 })], 1, 2, CTX, pan, () => 0.5)[0];
    expect(l.pan).toBeLessThan(0); expect(rr.pan).toBeGreaterThan(0);
    const bad = d.plan([ev('ShellBreak', { energy: NaN, size: 0 })], 1, 3, CTX, pan, () => 0.5)[0];
    expect(Number.isFinite(bad.gain) && Number.isFinite(bad.rate) && Number.isFinite(bad.pan)).toBe(true);
  });

  it('a real press produces crack voices from the solver; an idle toy is silent', () => {
    const w = new World(asset(), recipe());
    const d = new Director();
    const vctx = AudioEngine.voiceCtx(w);
    let idle = 0;
    for (let i = 0; i < 60; i++) { w.step(1 / 60); idle += d.plan(w.bus.events, w.bus.count, w.time, vctx, pan).length; }
    expect(idle).toBe(0);
    const f = new FingerTool(w, 0, 0.24), ray = rayTo(0, 1.6, 0.7);
    f.begin(ray);
    const kinds = new Set<string>();
    for (let i = 0; i < 90; i++) {
      f.update(ray, Math.min(0.8, i / 50), 1 / 60);
      w.step(1 / 60);
      for (const p of d.plan(w.bus.events, w.bus.count, w.time, vctx, pan)) kinds.add(p.kind);
    }
    expect(kinds.has('crack')).toBe(true);
    expect(kinds.has('tap') || kinds.has('puff')).toBe(true);
  });

  it('fillings have their own voices: jam squelches, beads rattle, air hisses; a bigger sac pops lower', () => {
    const c: VoiceCtx = { ...CTX, fillings: ['jam', 'grain', 'air', 'milk', 'honey'] };
    const one = (e: PhysEvent) => new Director().plan([e], 1, 1, c, pan, () => 0.5)[0];
    expect(['jam', 'grain', 'air'].map((_, m) => one(ev('Spill', { mat: m, surface: 0 })).kind)).toEqual(['ooze', 'rattle', 'hiss']);
    expect(one(ev('FluidImpact', { mat: 0 })).kind).toBe('splat');
    expect(one(ev('FluidImpact', { mat: 1 })).kind).toBe('rattle');
    expect(one(ev('SacBurst', { mat: 0 })).kind).toBe('burst');
    expect(one(ev('SacBurst', { mat: 0, size: 0.9 })).rate).toBeLessThan(one(ev('SacBurst', { mat: 0, size: 0.05 })).rate);
    // Honey drips lower and duller than milk.
    expect(one(ev('FluidImpact', { mat: 4 })).rate).toBeLessThan(one(ev('FluidImpact', { mat: 3 })).rate);
    expect(one(ev('FluidImpact', { energy: 0.9 })).gain).toBeGreaterThan(one(ev('FluidImpact', { energy: 0.1 })).gain);
  });

  it('a gushing sac is rationed: one second of outflow stays within the budget', () => {
    const d = new Director(), c: VoiceCtx = { ...CTX, fillings: ['jam'] };
    let n = 0;
    for (let k = 0; k < 60; k++) n += d.plan([ev('Spill', { surface: 0 })], 1, 1 + k / 60, c, pan, seq()).length;
    expect(n).toBeGreaterThan(8);
    expect(n).toBeLessThanOrEqual(BUDGET.flow * 2 + 1);
  });
});
