// Web Audio engine: plays the director's voice plans. Every voice is a short piece of sound that really has the
// structure of something breaking, tearing or squelching: grains modelled from the physics of rupture (grains.ts),
// layered with runs cut from two real recordings (CC0, see public/audio/LICENSES.md) played slower, so small things
// sound like something the size of a hand. No oscillators. Continuous layers (rubbing, wet squeezing, rebound air)
// are driven every physics step. Created on the first user gesture.
import type { ToyState } from '../physics/toystate';
import type { ContinuousState, PhysEvent } from '../physics/events';

/** What the engine reads after each physics step: the step's events and continuous drive values. */
export interface AudioFeed { readonly time: number; readonly bus: { readonly events: readonly PhysEvent[]; readonly count: number; readonly cont: ContinuousState } }
import { Director, VoiceCtx, VoicePlan, clamp } from './director';
import { SHELLS, type ShellVoice, type FillingVoice } from '../physics/materials';
import { FRACTURE, WET, chip, crunch, skinPop, squelch, tear, type FractureTone, type WetTone } from './grains';

interface Grain { offset: number; dur: number; norm: number }
interface Bank { buf: AudioBuffer; short: Grain[]; long: Grain[] }

export interface AudioSettings {
  volume: number; muted: boolean; samples: boolean;
  /** 0 = soft and round, 1 = crisp: how much of the top end gets through. */
  tone: number;
}

type GrainKind = 'snap' | 'run' | 'plate' | 'peel' | 'chip' | 'soft' | 'rub' | 'wet' | 'gush' | 'skin' | 'rip';
const fr = (v: string): FractureTone => FRACTURE[v as ShellVoice] ?? FRACTURE.sugar;
const wt = (v: string): WetTone => WET[v as FillingVoice] ?? WET.jam;
/** A soft core tearing: the fracture of something with no hard pieces in it. */
const ripTone = (v: string): FractureTone => { const w = wt(v); return { lo: w.lo * 1.1, hi: w.hi * 1.9, q: 1.3, cut: w.cut * 1.15, body: 0.4, crumb: 1 }; };
const GRAINS: Record<GrainKind, { n: number; make: (sr: number, voice: string, k: number) => Float32Array }> = {
  snap: { n: 10, make: (sr, v, k) => crunch(sr, fr(v), 0.02 + 0.13 * k, Math.random) },
  run: { n: 7, make: (sr, v, k) => crunch(sr, fr(v), 0.32 + 0.25 * k, Math.random) },
  plate: { n: 5, make: (sr, v, k) => crunch(sr, fr(v), 0.75 + 0.25 * k, Math.random) },
  peel: { n: 5, make: (sr, v, k) => tear(sr, fr(v), 0.3, 90 + 60 * k, Math.random) },
  chip: { n: 8, make: (sr, v) => chip(sr, fr(v), false, Math.random) },
  soft: { n: 4, make: (sr, v) => chip(sr, fr(v), true, Math.random) },
  rub: { n: 6, make: (sr, v, k) => tear(sr, fr(v), 0.1 + 0.08 * k, 60 + 40 * k, Math.random) },
  wet: { n: 8, make: (sr, v, k) => squelch(sr, wt(v), 0.09 + 0.12 * k, Math.random) },
  gush: { n: 3, make: (sr, v) => squelch(sr, wt(v), 0.6, Math.random) },
  skin: { n: 3, make: (sr, v) => skinPop(sr, wt(v), Math.random) },
  rip: { n: 5, make: (sr, v, k) => tear(sr, ripTone(v), 0.18 + 0.12 * k, 55 + 40 * k, Math.random) },
};

export class AudioEngine {
  ctx: AudioContext | null = null;
  readonly director = new Director();
  settings: AudioSettings = { volume: 0.85, muted: false, samples: true, tone: 0.5 };
  /** Measured counters for the lab / tests. */
  readonly stats = { played: 0, active: 0, peakActive: 0, grains: 0, synth: 0, state: 'off' as string };
  panOf: (x: number, y: number, z: number) => number = (x) => clamp(x / 1.6, -1, 1);
  private master!: GainNode;
  private bus!: GainNode;
  private noise!: AudioBuffer;
  private crunch: Bank | null = null;
  private squelch: Bank | null = null;
  /** Modelled grains by kind and material, built a few at a time while nothing sounds. */
  private grains = new Map<string, AudioBuffer[]>();
  private todo: [GrainKind, string][] = [];
  private prepared: VoiceCtx | null = null;
  private shelf!: BiquadFilterNode; private dip!: BiquadFilterNode;
  private rub!: { gain: GainNode; filter: BiquadFilterNode; pan: StereoPannerNode };
  private bed!: { gain: GainNode; filter: BiquadFilterNode; wet: GainNode };
  private air!: { gain: GainNode; filter: BiquadFilterNode };
  /** Filling running out through a tear, and filling moving about inside the sacs. */
  private flow!: { gain: GainNode; filter: BiquadFilterNode };
  private slosh!: { gain: GainNode; filter: BiquadFilterNode };
  private anchorA = 0; private anchorP = 0;
  private rubGrainT = 0; private creakT = 0;

  /** Must be called from a user gesture (browsers keep audio suspended until then). */
  async unlock(): Promise<void> {
    if (this.ctx) { if (this.ctx.state !== 'running') await this.ctx.resume().catch(() => {}); this.stats.state = this.ctx.state; return; }
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    const ctx = new AC({ latencyHint: 'interactive' });
    this.ctx = ctx;
    // voices -> bus -> (dry + small room) -> tone -> glue compressor -> brick-wall limiter -> master -> out
    // The compressors only catch peaks: quiet moments between cracks must stay quiet.
    this.bus = ctx.createGain(); this.bus.gain.value = 1;
    this.dip = ctx.createBiquadFilter(); this.dip.type = 'peaking'; this.dip.frequency.value = 3200; this.dip.Q.value = 0.7;
    this.shelf = ctx.createBiquadFilter(); this.shelf.type = 'highshelf'; this.shelf.frequency.value = 4600;
    this.setTone(this.settings.tone);
    const glue = ctx.createDynamicsCompressor();
    glue.threshold.value = -14; glue.ratio.value = 2; glue.attack.value = 0.012; glue.release.value = 0.12; glue.knee.value = 12;
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -4; limiter.knee.value = 0; limiter.ratio.value = 20; limiter.attack.value = 0.001; limiter.release.value = 0.08;
    this.master = ctx.createGain();
    this.master.gain.value = this.settings.muted ? 0 : this.settings.volume;
    const room = ctx.createConvolver();
    room.buffer = roomIR(ctx, 0.26);
    const send = ctx.createGain(); send.gain.value = 0.12;
    this.bus.connect(this.dip); this.bus.connect(send); send.connect(room); room.connect(this.dip);
    this.dip.connect(this.shelf); this.shelf.connect(glue); glue.connect(limiter); limiter.connect(this.master); this.master.connect(ctx.destination);
    this.noise = whiteNoise(ctx, 2);
    this.buildLayers();
    await ctx.resume().catch(() => {});
    this.stats.state = ctx.state;
    const base = import.meta.env.BASE_URL;
    this.crunch = await this.loadBank(`${base}audio/crunch-614367.mp3`, [0.03, 0.09], [0.12, 0.42]);
    this.squelch = await this.loadBank(`${base}audio/squelch-583831.mp3`, [0.08, 0.2], [0.2, 0.55]);
    this.wetLoop();
  }

  setVolume(v: number, muted = this.settings.muted): void {
    this.settings.volume = clamp(v, 0, 1); this.settings.muted = muted;
    if (this.ctx) this.master.gain.setTargetAtTime(muted ? 0 : this.settings.volume, this.ctx.currentTime, 0.03);
  }

  /** 0 = soft and round, 1 = crisp. */
  setTone(v: number): void {
    this.settings.tone = clamp(v, 0, 1);
    if (!this.ctx) return;
    this.shelf.gain.value = -12 + 14 * this.settings.tone;
    this.dip.gain.value = -5 + 6 * this.settings.tone;
  }

  private async loadBank(url: string, shortLen: [number, number], longLen: [number, number]): Promise<Bank | null> {
    try {
      const res = await fetch(url);
      if (!res.ok) return null;
      const buf = await this.ctx!.decodeAudioData(await res.arrayBuffer());
      return { buf, short: extractRuns(buf, ...shortLen, 16), long: extractRuns(buf, ...longLen, 10) };
    } catch {
      return null; // synthesis still covers every voice
    }
  }

  private buildLayers(): void {
    const ctx = this.ctx!;
    const loopNoise = () => { const s = ctx.createBufferSource(); s.buffer = this.noise; s.loop = true; s.start(); return s; };
    // Rubbing: a soft drag; on the shell, scratching grains are laid over it (see continuous).
    {
      const filter = ctx.createBiquadFilter(); filter.type = 'lowpass'; filter.Q.value = 0.4; filter.frequency.value = 500;
      const gain = ctx.createGain(); gain.gain.value = 0;
      const pan = ctx.createStereoPanner();
      loopNoise().connect(filter); filter.connect(gain); gain.connect(pan); pan.connect(this.bus);
      this.rub = { gain, filter, pan };
    }
    // Squeezing: the core shifting (low, soft); wet cores add the squelch recording, see wetLoop.
    {
      const filter = ctx.createBiquadFilter(); filter.type = 'lowpass'; filter.frequency.value = 300; filter.Q.value = 0.5;
      const gain = ctx.createGain(); gain.gain.value = 0;
      const wet = ctx.createGain(); wet.gain.value = 0;
      loopNoise().connect(filter); filter.connect(gain); gain.connect(this.bus); wet.connect(this.bus);
      this.bed = { gain, filter, wet };
    }
    // Rebound air: the filler breathing back in.
    {
      const filter = ctx.createBiquadFilter(); filter.type = 'lowpass'; filter.frequency.value = 420;
      const gain = ctx.createGain(); gain.gain.value = 0;
      loopNoise().connect(filter); filter.connect(gain); gain.connect(this.bus);
      this.air = { gain, filter };
    }
    {
      const filter = ctx.createBiquadFilter(); filter.type = 'lowpass'; filter.frequency.value = 600; filter.Q.value = 0.6;
      const gain = ctx.createGain(); gain.gain.value = 0;
      loopNoise().connect(filter); filter.connect(gain); gain.connect(this.bus);
      this.flow = { gain, filter };
    }
    {
      const filter = ctx.createBiquadFilter(); filter.type = 'lowpass'; filter.frequency.value = 220; filter.Q.value = 1;
      const gain = ctx.createGain(); gain.gain.value = 0;
      loopNoise().connect(filter); filter.connect(gain); gain.connect(this.bus);
      this.slosh = { gain, filter };
    }
  }

  /** The squelch recording, slowed to the size of a hand and dulled, runs silently until something wet is squeezed. */
  private wetLoop(): void {
    if (!this.squelch) return;
    const ctx = this.ctx!, s = ctx.createBufferSource(), f = ctx.createBiquadFilter();
    s.buffer = this.squelch.buf; s.loop = true; s.playbackRate.value = 0.48;
    f.type = 'lowpass'; f.frequency.value = 1300; f.Q.value = 0.5;
    s.connect(f); f.connect(this.bed.wet); s.start();
  }

  /** Queues the grains the toy on the table will need. */
  private prepare(v: VoiceCtx): void {
    this.prepared = v;
    const want = (k: GrainKind, voice: string) => { if (!this.grains.has(k + voice) && !this.todo.some((t) => t[0] === k && t[1] === voice)) this.todo.push([k, voice]); };
    const shells = [...new Set((v.layers?.length ? v.layers.map((l) => l.shell) : []) as string[])].reverse();
    for (const sh of shells) for (const k of ['snap', 'run', 'plate', 'peel', 'chip', 'rub'] as const) want(k, sh);
    want('soft', 'glaze'); want('wet', v.filler); want('rip', v.filler); want('skin', v.filler);
    for (const f of new Set(v.fillings ?? [])) for (const k of ['skin', 'gush', 'wet'] as const) want(k, f);
    if (v.fillings?.includes('grain')) want('chip', 'biscuit');
  }

  private bank(kind: GrainKind, voice: string): AudioBuffer[] {
    const key = kind + voice, have = this.grains.get(key);
    if (have) return have;
    const ctx = this.ctx!, spec = GRAINS[kind], sr = ctx.sampleRate;
    const made = Array.from({ length: spec.n }, (_, i) => {
      const d = spec.make(sr, voice, i / Math.max(1, spec.n - 1)), b = ctx.createBuffer(1, d.length, sr);
      b.getChannelData(0).set(d);
      return b;
    });
    this.grains.set(key, made);
    return made;
  }

  /** Voice context for the current toy. */
  static voiceCtx(w: Pick<ToyState, 'recipe' | 'shellMat' | 'filler' | 'fluids'>): VoiceCtx {
    const r = w.recipe;
    const layers = r.shells.map((s) => ({ shell: SHELLS[s.type].voice, hardness: s.sliders.hardness, thickness: s.sliders.thickness }));
    const o = layers[layers.length - 1];
    return {
      shell: o ? o.shell : w.shellMat.base.voice, filler: w.filler.base.voice,
      hardness: o ? o.hardness : 0.5, thickness: o ? o.thickness : 0.5,
      wet: w.filler.stick, soft: r.filler.sliders.soft, layers, fillings: w.fluids.map((f) => f.voice),
    };
  }

  /** Called after every physics step. */
  process(w: AudioFeed, vctx: VoiceCtx): void {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running') return;
    const now = ctx.currentTime;
    // Map physics time to audio time so events keep their spacing even when steps run in bursts.
    let when = this.anchorA + (w.time - this.anchorP);
    if (when < now + 0.004 || when > now + 0.09) { this.anchorA = now + 0.02; this.anchorP = w.time; when = now + 0.02; }
    this.schedule(w, vctx, when);
  }

  /** Schedules one physics step's sounds at `when` (audio clock). Also used to render scenes offline. */
  schedule(w: AudioFeed, vctx: VoiceCtx, when: number): void {
    if (this.prepared !== vctx) this.prepare(vctx);
    const next = this.todo.shift();
    if (next) this.bank(next[0], next[1]);
    const bus = w.bus;
    const plans = this.director.plan(bus.events, bus.count, w.time, vctx, this.panOf);
    for (const p of plans) {
      if (this.stats.active > 44 && p.gain < 0.35) continue;
      this.play(p, when + p.delay, vctx);
    }
    this.continuous(w, vctx, when);
  }

  private continuous(w: AudioFeed, v: VoiceCtx, when: number): void {
    const c = w.bus.cont, T = 0.05, force = clamp(c.force, 0, 1), rand = Math.random;
    const shellRub = c.shellContact;
    const slide = clamp((c.slide - 0.25) * 0.4, 0, 1);
    this.rub.gain.gain.setTargetAtTime(slide * (0.3 + 0.7 * force) * (0.35 + 0.65 * c.area) * (0.09 + 0.05 * (1 - shellRub)), when, T);
    this.rub.filter.frequency.setTargetAtTime(380 + 700 * shellRub * slide + 260 * slide, when, T);
    this.rub.pan.pan.setTargetAtTime(clamp(this.panOf(c.pan, 1, 0), -1, 1), when, 0.05);
    // Scratching across the shell: short, irregular catches, closer together the faster the finger goes.
    if (shellRub > 0.2 && slide > 0.08) {
      this.rubGrainT -= 1 / 60;
      if (this.rubGrainT <= 0) {
        this.rubGrainT = 0.05 + (0.16 * rand()) / (0.3 + slide);
        this.shot('rub', outerVoice(v), when + rand() * 0.012, (0.05 + 0.2 * slide * force) * shellRub, 0.9 + 0.35 * rand(), 0.5, this.panOf(c.pan, 1, 0));
      }
    }
    const wet = clamp(v.wet * 1.2, 0, 1);
    const comp = clamp(c.compression * 9, 0, 1);
    this.bed.gain.gain.setTargetAtTime(comp * 0.12 * (0.3 + 0.7 * force), when, 0.06);
    this.bed.filter.frequency.setTargetAtTime(220 + 260 * wet + 200 * comp, when, 0.05);
    this.bed.wet.gain.setTargetAtTime(this.settings.samples ? comp * wet * 1.6 * (0.3 + 0.7 * force) : 0, when, 0.06);
    // Something stretched near its limit gives in small catches: a sac about to burst, a pinched core.
    const st = Math.max(clamp(c.stretch * 3, 0, 1), clamp((c.sacLoad - 0.6) / 0.4, 0, 1) * 0.8);
    this.creakT -= 1 / 60;
    if (st > 0.12 && this.creakT <= 0) {
      this.creakT = 0.12 + (0.3 * rand()) / (0.3 + st);
      this.shot('rip', v.filler, when + rand() * 0.012, 0.05 + 0.16 * st, 0.75 + 0.3 * rand() + 0.2 * st, 0.3, this.panOf(c.pan, 1, 0));
    }
    this.air.gain.gain.setTargetAtTime(clamp(c.rebound * 6, 0, 1) * 0.06 * (1 - c.exposure * 0.3), when, 0.08);
    const out = clamp(c.outflow * 1.4, 0, 1), airy = v.fillings?.[0] === 'air';
    this.flow.gain.gain.setTargetAtTime(out * (airy ? 0.09 : 0.05), when, 0.05);
    this.flow.filter.frequency.setTargetAtTime(airy ? 1500 : 380 + 500 * out, when, 0.05);
    const sl = clamp(c.slosh * 1.1, 0, 1);
    this.slosh.gain.gain.setTargetAtTime(sl * 0.16, when, 0.06);
    this.slosh.filter.frequency.setTargetAtTime(180 + 260 * sl, when, 0.06);
  }

  private play(p: VoicePlan, t: number, v: VoiceCtx): void {
    const sh = p.voice ?? outerVoice(v), fill = p.voice ?? v.fillings?.[0] ?? 'jam';
    const { gain: g, rate: r, bright: b, pan } = p;
    switch (p.kind) {
      case 'crack':
        this.shot('snap', sh, t, g * 0.8, r, b, pan);
        this.recorded('crunch', false, p, t, 0.8, 0.75);
        break;
      case 'crackle':
        this.shot('run', sh, t, g * 0.75, r, b, pan);
        this.recorded('crunch', true, p, t, 1.05, 0.66);
        break;
      case 'break':
        this.shot('plate', sh, t, g * 0.8, r, b, pan);
        this.recorded('crunch', true, p, t + 0.004, 1.1, 0.54);
        break;
      case 'peel': this.shot('peel', sh, t, g, r, b, pan, p.dur); break;
      case 'tink': this.shot('chip', sh, t, g, r, b, pan); break;
      case 'thud': this.shot('soft', 'glaze', t, g, r, b, pan); break;
      case 'tap': this.shot('chip', sh, t, g * 0.5, r * 0.75, 0.25, pan); this.shot('soft', 'glaze', t, g * 0.5, 1, 0.3, pan); break;
      case 'puff': this.shot('soft', 'glaze', t, g * 0.7, 0.7 * r, 0.1, pan); break;
      case 'squish': this.shot('wet', v.filler, t, g, r, b, pan); break;
      case 'tack': this.shot('rip', v.filler, t, g * 0.6, 1.15 * r, 0.5, pan, 0.12); this.shot('wet', v.filler, t + 0.02, g * 0.8, 1.1 * r, 0.5, pan); break;
      case 'pop': this.shot('skin', v.filler, t, g * 0.45, clamp(1.3 * r, 0.8, 2.4), 0.45, pan, 0.05); break;
      case 'burst':
        // The skin gives way, then what was under pressure comes through the hole.
        this.shot('skin', fill, t, Math.min(1, g * 1.05), clamp(0.6 + 0.4 * r, 0.7, 1.4), 0.7, pan);
        this.shot('rip', v.filler, t + 0.012, g * 0.5, 0.9, 0.5, pan);
        this.shot('gush', fill, t + 0.03, g * 0.8, clamp(0.6 + 0.4 * r, 0.7, 1.4), 0.3 + 0.7 * b, pan);
        this.recorded('squelch', true, p, t + 0.035, 0.9, 0.5);
        break;
      case 'ooze': this.shot('wet', fill, t, g * 0.8, r, 0.25 + 0.7 * b, pan); this.recorded('squelch', p.variant > 0.6, p, t, 0.5, 0.5); break;
      case 'splat': this.shot('soft', 'glaze', t, g * 0.5, 1.1, 0.3, pan); this.shot('wet', fill, t + 0.004, g * 0.8, 1.15 * r, 0.25 + 0.7 * b, pan, 0.12); break;
      case 'rattle': for (let i = 0; i < 3; i++) this.shot('chip', 'biscuit', t + i * (0.01 + 0.016 * Math.random()), g * (0.6 - 0.15 * i), r * (0.9 + 0.3 * Math.random()), 0.5, pan); break;
      case 'hiss': this.breath(t, g * 0.4, 1500 * r, p.dur * 1.6, pan); break;
      case 'rip': this.shot('rip', v.filler, t, g, r, b, pan, p.dur); break;
      case 'fwump': this.breath(t, g * 0.5, 260 * r, p.dur, pan); break;
    }
  }

  /** Plays one modelled grain. `bright` opens a low-pass over it, `dur` fades it early. */
  private shot(kind: GrainKind, voice: string, t: number, gain: number, rate: number, bright: number, pan: number, dur = 0): void {
    if (gain < 0.004) return;
    const set = this.bank(kind, voice), buf = set[Math.floor(Math.random() * set.length) % set.length];
    this.emit(buf, t, 0, Math.min(dur || 9, buf.duration / rate), gain, rate, 700 + 7000 * bright, pan, 0);
    this.stats.synth++;
  }

  /** A run cut from a recording, played `slow` times slower than it was made, so an eggshell sounds hand-sized. */
  private recorded(which: 'crunch' | 'squelch', long: boolean, p: VoicePlan, t: number, level: number, slow: number): void {
    const bank = this[which];
    if (!this.settings.samples || !bank) return;
    const list = long ? bank.long : bank.short;
    if (!list.length) return;
    const gr = list[Math.floor(p.variant * list.length) % list.length], rate = clamp(slow * p.rate, 0.3, 1.1);
    const tone = which === 'crunch' ? fr(p.voice ?? 'sugar').cut : wt(p.voice ?? 'jam').cut;
    this.emit(bank.buf, t, gr.offset, gr.dur / rate, Math.min(1.2, p.gain * gr.norm * level * 0.7), rate, tone * (0.6 + 0.5 * p.bright), p.pan, 0.002);
    this.stats.grains++;
  }

  private emit(buf: AudioBuffer, t: number, offset: number, seconds: number, gain: number, rate: number, cut: number, pan: number, attack: number): void {
    const ctx = this.ctx!, s = ctx.createBufferSource(), f = ctx.createBiquadFilter(), n = ctx.createGain(), out = ctx.createStereoPanner();
    s.buffer = buf; s.playbackRate.value = rate;
    f.type = 'lowpass'; f.frequency.value = clamp(cut, 200, 16000); f.Q.value = 0.3;
    out.pan.value = pan;
    s.connect(f); f.connect(n); n.connect(out); out.connect(this.bus);
    const end = t + seconds, fade = Math.min(0.05, seconds * 0.3);
    if (attack > 0) { n.gain.setValueAtTime(0, t); n.gain.linearRampToValueAtTime(gain, t + attack); } else n.gain.setValueAtTime(gain, t);
    n.gain.setValueAtTime(gain, end - fade); n.gain.linearRampToValueAtTime(0, end);
    s.start(t, offset); s.stop(end + 0.01);
    this.track(out, end);
  }

  /** Air moving: a soft low-passed breath. */
  private breath(t: number, gain: number, freq: number, dur: number, pan: number): void {
    const ctx = this.ctx!, s = ctx.createBufferSource(), f = ctx.createBiquadFilter(), n = ctx.createGain(), out = ctx.createStereoPanner();
    s.buffer = this.noise; s.start(t, Math.random() * 1.2, dur + 0.05);
    f.type = 'lowpass'; f.frequency.value = clamp(freq, 80, 4000); f.Q.value = 0.4; out.pan.value = pan;
    s.connect(f); f.connect(n); n.connect(out); out.connect(this.bus);
    n.gain.setValueAtTime(0, t); n.gain.linearRampToValueAtTime(gain, t + dur * 0.25); n.gain.linearRampToValueAtTime(0, t + dur);
    this.stats.synth++;
    this.track(out, t + dur);
  }

  private track(node: AudioNode, end: number): void {
    const ctx = this.ctx!;
    this.stats.played++;
    this.stats.active++;
    this.stats.peakActive = Math.max(this.stats.peakActive, this.stats.active);
    window.setTimeout(() => { this.stats.active--; node.disconnect(); }, Math.max(0, (end - ctx.currentTime) * 1000) + 120);
  }

  suspend(): void { void this.ctx?.suspend(); }
  resume(): void { void this.ctx?.resume(); }
}

function outerVoice(v: VoiceCtx): string { return v.layers?.length ? v.layers[v.layers.length - 1].shell : v.shell; }

function whiteNoise(ctx: BaseAudioContext, seconds: number): AudioBuffer {
  const b = ctx.createBuffer(1, Math.floor(ctx.sampleRate * seconds), ctx.sampleRate);
  const d = b.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  return b;
}

/** Small, soft room: decaying stereo noise, enough to place the toy on a table without washing it out. */
function roomIR(ctx: BaseAudioContext, seconds: number): AudioBuffer {
  const n = Math.floor(ctx.sampleRate * seconds), b = ctx.createBuffer(2, n, ctx.sampleRate);
  for (let c = 0; c < 2; c++) {
    const d = b.getChannelData(c);
    for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / n, 3) * (i < 40 ? i / 40 : 1);
  }
  return b;
}

/**
 * Cuts whole runs of a recording: from an onset until it has died away (or `max` seconds), loudest first, each with the
 * gain that brings it to a common peak. Cutting by what happens, not by a fixed length, keeps the natural rhythm.
 */
export function extractRuns(buf: Pick<AudioBuffer, 'getChannelData' | 'sampleRate'>, min: number, max: number, count: number): Grain[] {
  const d = buf.getChannelData(0), sr = buf.sampleRate, win = Math.max(1, Math.round(0.004 * sr)), nw = Math.floor(d.length / win);
  const e = new Float32Array(nw);
  let top = 0;
  for (let w = 0; w < nw; w++) { let m = 0; for (let i = w * win; i < (w + 1) * win; i++) m = Math.max(m, Math.abs(d[i])); e[w] = m; top = Math.max(top, m); }
  const cand: { w: number; v: number }[] = [];
  for (let w = 3; w < nw - 1; w++) if (e[w] > top * 0.12 && e[w] >= e[w + 1] * 0.9 && e[w] > 2 * Math.max(e[w - 2], e[w - 3])) cand.push({ w, v: e[w] });
  cand.sort((a, b) => b.v - a.v);
  const out: Grain[] = [], used: [number, number][] = [], step = win / sr, quiet = Math.round(0.05 / step);
  for (const c of cand) {
    const from = c.w - 1;
    let last = c.w, peak = c.v;
    for (let w = c.w; w < nw && (w - from) * step < max && w - last < quiet; w++) { peak = Math.max(peak, e[w]); if (e[w] > peak * 0.09) last = w; }
    const to = Math.min(nw, Math.max(last + 3, from + Math.ceil(min / step)));
    if (used.some(([a, b]) => from < b && to > a)) continue;
    used.push([from, to]);
    out.push({ offset: from * step, dur: Math.min(max, (to - from) * step), norm: Math.min(5, 0.9 / Math.max(0.05, peak)) });
    if (out.length >= count) break;
  }
  return out;
}
