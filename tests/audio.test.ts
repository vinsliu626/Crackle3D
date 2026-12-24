// Event -> voice mapping. The Web Audio graph itself is exercised in the browser (e2e); here we check
// that every voice comes from a physics event and that its parameters follow the physics.
import { describe, expect, it } from 'vitest';
import { CHANNEL, Director, BUDGET, VoiceCtx } from '../src/audio/director';
import type { PhysEvent, PhysEventType } from '../src/physics/events';
import { asset, recipe, World, FingerTool, _rayTo as rayTo } from './helpers';
import { AudioEngine, extractRuns } from '../src/audio/engine';
import { FLOW, FRACTURE, SWISH, WET, chip, crunch, demoldPop, drip, pourGrain, skinPop, spectrum, squelch, swish, tear } from '../src/audio/grains';
import { DECOR_KINDS } from '../src/game/recipe';

const CTX: VoiceCtx = { shell: 'sugar', filler: 'foam', hardness: 0.5, thickness: 0.5, wet: 0.2, soft: 0.5 };
const ev = (type: PhysEventType, p: Partial<PhysEvent> = {}): PhysEvent => ({ type, x: 0, y: 1, z: 0, energy: 0.5, size: 0.1, speed: 2, surface: 1, mat: 0, time: 0, ...p });
const pan = (x: number) => Math.max(-1, Math.min(1, x));
const seq = () => { let s = 1; return () => ((s = (s * 16807) % 2147483647) / 2147483647); };

describe('audio director', () => {
  it('everything that cracks in one moment is one voice: louder and longer the more broke', () => {
    const storm = Array.from({ length: 60 }, (_, i) => ev(i % 3 ? 'CrackPropagation' : 'CrackStart', { energy: (i % 10) / 10 }));
    const big = new Director().plan(storm, storm.length, 1, CTX, pan, seq());
    expect(big.map((p) => p.kind)).toEqual(['crackle']);
    const lone = new Director().plan([ev('CrackPropagation', { energy: 0.05 })], 1, 1, CTX, pan, seq());
    expect(lone.map((p) => p.kind)).toEqual(['crack']);
    expect(big[0].gain).toBeGreaterThan(lone[0].gain * 3);
  });

  it('cracks that come too fast to be heard apart go into the next voice, at irregular intervals', () => {
    const d = new Director(), r = seq(), at: number[] = [];
    for (let f = 0; f < 240; f++) if (d.plan([ev('CrackPropagation', { energy: 0.1 })], 1, f / 60, CTX, pan, r).length) at.push(f);
    const gaps = at.slice(1).map((v, i) => v - at[i]);
    // Never a voice on every physics frame (that is a 60 Hz buzz), and not a metronome either.
    expect(gaps.reduce((a, b) => a + b, 0) / gaps.length).toBeGreaterThan(2);
    expect(new Set(gaps).size).toBeGreaterThan(2);
  });

  it('a crack much louder than what is still ringing is heard at once', () => {
    const d = new Director();
    expect(d.plan([ev('CrackPropagation', { energy: 0.03 })], 1, 1, CTX, pan, () => 0.9).length).toBe(1);
    expect(d.plan([ev('CrackPropagation', { energy: 0.03 })], 1, 1 + 1 / 60, CTX, pan, () => 0.9).length).toBe(0);
    expect(d.plan([ev('CrackStart', { energy: 0.9 })], 1, 1 + 2 / 60, CTX, pan, () => 0.9).length).toBe(1);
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
    expect(cracks).toBeGreaterThan(8);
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
    expect(kinds.has('crack') || kinds.has('crackle')).toBe(true);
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

describe('tools, decorations and the mold', () => {
  const one = (e: PhysEvent, c = CTX) => new Director().plan([e], 1, 1, c, pan, seq());
  it('each kind of event has its own voice, in the channel it belongs to', () => {
    const kinds = { Cut: ['slice', 'tool'], Pierce: ['stab', 'tool'], Scrape: ['scrape', 'tool'], Powder: ['dust', 'crunch'], DecorImpact: ['knock', 'tool'], DecorDetach: ['unstick', 'tool'], Demold: ['demold', 'craft'] } as const;
    for (const [type, [kind, ch]] of Object.entries(kinds)) { const p = one(ev(type as PhysEventType)); expect(p.map((q) => q.kind), type).toEqual([kind]); expect(CHANNEL[p[0].kind]).toBe(ch); }
    expect(CHANNEL.crackle).toBe('crunch'); expect(CHANNEL.squish).toBe('soft'); expect(CHANNEL.burst).toBe('fill');
  });
  it('harder is louder, and a tool names the material it is on', () => {
    for (const t of ['Cut', 'Scrape', 'Powder', 'DecorImpact', 'Demold'] as PhysEventType[]) expect(one(ev(t, { energy: 0.9 }))[0].gain, t).toBeGreaterThan(one(ev(t, { energy: 0.1 }))[0].gain * 1.15);
    const layers = [{ shell: 'chocolate' as const, hardness: 0.5, thickness: 0.5 }, { shell: 'ice' as const, hardness: 0.5, thickness: 0.5 }];
    expect(one(ev('Scrape', { surface: 2, mat: 0 }), { ...CTX, layers })[0].voice).toBe('chocolate'); expect(one(ev('Scrape', { surface: 2, mat: 1 }), { ...CTX, layers })[0].voice).toBe('ice');
    expect(one(ev('Cut', { surface: 0 }))[0].voice).toBeUndefined();
    const at = (k: string) => one(ev('DecorImpact', { mat: DECOR_KINDS.indexOf(k as never) }))[0].decor;
    expect([at('pearl'), at('bow'), at('cream'), at('star')]).toEqual(['glass', 'felt', 'cream', 'candy']);
  });
  it('a knife drawn through stays within the budget and does not beat at the step rate', () => {
    const d = new Director(), r = seq(), t: number[] = [];
    for (let i = 0; i < 120; i++) if (d.plan([ev('Cut', { energy: 0.6 })], 1, i / 60, CTX, pan, r).length) t.push(i / 60);
    expect(t.length).toBeGreaterThan(8); expect(t.length).toBeLessThan(2 * BUDGET.tool + BUDGET.tool);
    const gaps = t.slice(1).map((v, i) => v - t[i]); expect(new Set(gaps.map((g) => g.toFixed(3))).size).toBeGreaterThan(2);
  });
});

describe('modelled grains', () => {
  const SR = 48000;
  const avg = (n: number, f: (r: () => number) => Float32Array, q: (s: ReturnType<typeof spectrum>) => number) => { const r = seq(); let s = 0; for (let i = 0; i < n; i++) s += q(spectrum(f(r), SR)); return s / n; };
  const shells = Object.keys(FRACTURE) as (keyof typeof FRACTURE)[];

  it('are finite, end in silence and never clip', () => {
    const r = seq();
    for (const s of shells) for (const g of [crunch(SR, FRACTURE[s], 0.05, r), crunch(SR, FRACTURE[s], 1, r), tear(SR, FRACTURE[s], 0.3, 120, r), chip(SR, FRACTURE[s], false, r), chip(SR, FRACTURE[s], true, r)]) {
      let peak = 0; for (const v of g) peak = Math.max(peak, Math.abs(v));
      expect(peak).toBeGreaterThan(0.85); expect(peak).toBeLessThanOrEqual(0.901);
      expect(Math.abs(g[0])).toBeLessThan(0.02); expect(Math.abs(g[g.length - 1])).toBeLessThan(0.02);
    }
  });

  it('nothing whistles and nothing is shrill', () => {
    for (const s of shells) {
      const make = (r: () => number) => crunch(SR, FRACTURE[s], 0.7, r);
      expect(avg(6, make, (q) => q.tonality), s + ' tonality').toBeLessThan(0.3);
      expect(avg(6, make, (q) => q.share(6000, 24000)), s + ' above 6 kHz').toBeLessThan(0.15);
      expect(avg(6, make, (q) => q.centroid), s + ' centroid').toBeLessThan(3600);
    }
  });

  it('the sounds of making things are soft: no tone, nothing sharp, ending in silence', () => {
    const list: [string, (r: () => number) => Float32Array, number][] = [
      ...(Object.keys(FLOW) as (keyof typeof FLOW)[]).flatMap((f) => [['pour ' + f, (r: () => number) => pourGrain(SR, FLOW[f], 0.4, r), 1700], ['drip ' + f, (r: () => number) => drip(SR, FLOW[f], r), 1500]] as [string, (r: () => number) => Float32Array, number][]),
      ...(Object.keys(SWISH) as (keyof typeof SWISH)[]).map((s) => ['swish ' + s, (r: () => number) => swish(SR, SWISH[s], 0.3, r), 2600] as [string, (r: () => number) => Float32Array, number]),
      ['demold', (r) => demoldPop(SR, WET.foam, r), 900],
    ];
    const r = seq();
    for (const [name, make, top] of list) {
      const g = make(r); let peak = 0; for (const v of g) peak = Math.max(peak, Math.abs(v));
      expect(peak, name).toBeGreaterThan(0.85); expect(peak, name).toBeLessThanOrEqual(0.901); expect(Math.abs(g[g.length - 1]), name).toBeLessThan(0.02);
      expect(avg(6, make, (q) => q.centroid), name + ' centroid').toBeLessThan(top);
      expect(avg(6, make, (q) => q.share(6000, 24000)), name + ' above 6 kHz').toBeLessThan(0.05);
      if (!name.startsWith('drip')) expect(avg(6, make, (q) => q.tonality), name + ' tonality').toBeLessThan(0.4);
    }
    const c = (['thick', 'mid', 'thin'] as const).map((f) => avg(10, (q) => pourGrain(SR, FLOW[f], 0.4, q), (q) => q.centroid));
    expect(c[1]).toBeGreaterThan(c[0] * 1.2); expect(c[2]).toBeGreaterThan(c[1] * 1.2);
  });

  it('materials keep their order: wax dull, chocolate low, sugar crisp, ceramic brightest', () => {
    const c = (['wax', 'chocolate', 'sugar', 'ceramic'] as const).map((s) => avg(12, (r) => crunch(SR, FRACTURE[s], 0.5, r), (q) => q.centroid));
    for (let i = 1; i < c.length; i++) expect(c[i]).toBeGreaterThan(c[i - 1] * 1.15);
  });

  it('a plate giving way is a run of many ruptures; a single crack is over at once', () => {
    const r = seq();
    expect(crunch(SR, FRACTURE.sugar, 1, r).length).toBeGreaterThan(crunch(SR, FRACTURE.sugar, 0.05, r).length * 3);
    expect(crunch(SR, FRACTURE.sugar, 0.05, r).length / SR).toBeLessThan(0.1);
  });

  it('honey squelches lower than milk; a bursting skin is a low pop, not a tone', () => {
    const c = (w: keyof typeof WET) => avg(8, (r) => squelch(SR, WET[w], 0.4, r), (q) => q.centroid);
    expect(c('honey')).toBeLessThan(c('jam')); expect(c('jam')).toBeLessThan(c('milk'));
    expect(avg(6, (r) => skinPop(SR, WET.jam, r), (q) => q.tonality)).toBeLessThan(0.4);
    expect(avg(6, (r) => skinPop(SR, WET.jam, r), (q) => q.centroid)).toBeLessThan(900);
  });

  it('recordings are cut into whole runs that do not overlap', () => {
    const d = new Float32Array(SR * 2), r = seq();
    // Three clusters of clicks with silence between them.
    for (const t of [0.2, 0.8, 1.5]) for (let k = 0; k < 6; k++) for (let i = 0; i < 200; i++) d[Math.floor((t + k * 0.02) * SR) + i] = (r() * 2 - 1) * (1 - i / 200) * (1 - k * 0.1);
    const runs = extractRuns({ getChannelData: () => d, sampleRate: SR } as unknown as AudioBuffer, 0.05, 0.4, 10);
    expect(runs.length).toBe(3);
    for (const q of runs) { expect(q.dur).toBeGreaterThan(0.09); expect(q.dur).toBeLessThan(0.2); }
  });
});

describe('what the rubbing sound listens to', () => {
  it('a finger resting on the toy does not slide; one drawn across it does', () => {
    const slide = (move: number) => {
      const w = new World(asset(), recipe((r) => { r.shells = []; })), f = new FingerTool(w, 0, 0.24);
      const at = (x: number) => rayTo(x, 1.6, 0.7);
      f.begin(at(0));
      let s = 0, n = 0;
      for (let i = 0; i < 70; i++) { f.update(at(move * Math.sin(i / 14)), Math.min(0.35, i / 60), 1 / 60); w.step(1 / 60); if (i > 35 && w.bus.cont.area > 0) { s += w.bus.cont.slide; n++; } }
      return s / Math.max(1, n);
    };
    const still = slide(0), rub = slide(0.4);
    expect(still).toBeLessThan(0.3);
    expect(rub).toBeGreaterThan(0.6);
  });
});
