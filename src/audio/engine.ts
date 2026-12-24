// Web Audio engine: plays the director's voice plans. Every voice is a short piece of sound that really has the
// structure of something breaking, tearing or squelching: grains modelled from the physics of rupture (grains.ts),
// layered with runs cut from two real recordings (CC0, see public/audio/LICENSES.md) played slower, so small things
// sound like something the size of a hand. No oscillators. Continuous layers (rubbing, wet squeezing, rebound air)
// are driven every physics step. Created on the first user gesture.
import type { ToyState } from '../physics/toystate';
import type { ContinuousState, PhysEvent } from '../physics/events';

/** What the engine reads after each physics step: the step's events and continuous drive values. */
export interface AudioFeed { readonly time: number; readonly bus: { readonly events: readonly PhysEvent[]; readonly count: number; readonly cont: ContinuousState } }
import { CHANNEL, Director, VoiceCtx, VoicePlan, clamp, type Channel, type LayerVoice } from './director';
import { layerMaterials } from '../physics/layers';
import { SHELLS, type ShellVoice, type FillingVoice } from '../physics/materials';
import type { Recipe } from '../game/recipe';
import { FLOW, FRACTURE, SWISH, WET, chip, crunch, demoldPop, drip, pourGrain, skinPop, squelch, swish, tear, type Flow, type FractureTone, type Swish, type WetTone } from './grains';
import type { CraftSound } from '../craft/stations';
import type { PropKind } from '../render/props';
import { TOOLS } from '../physics/protocol';

interface Grain { offset: number; dur: number; norm: number }
interface Bank { buf: AudioBuffer; short: Grain[]; long: Grain[] }

export interface AudioSettings {
  volume: number; muted: boolean; samples: boolean;
  /** 0 = soft and round, 1 = crisp: how much of the top end gets through. */
  tone: number;
  /** Volume of every channel, 0..1 (NORMAL: as mixed). */
  mix: Record<Channel, number>;
}
export const NORMAL = 0.8;
export const DEFAULT_MIX: Record<Channel, number> = { crunch: NORMAL, soft: NORMAL, fill: NORMAL, tool: NORMAL, craft: NORMAL, room: 0.5 };
export const CHANNELS: [Channel, string, string][] = [
  ['crunch', '脆皮', '壳裂开、碎片落下、掉粉'], ['soft', '软体', '内芯被捏、回弹、黏手、气泡'], ['fill', '夹心', '囊破掉、流出来、滴在垫子上'],
  ['tool', '工具', '切、戳、刮和装饰碰撞'], ['craft', '制作过程', '倒料、搅拌、注射、脱模、涂刷'], ['room', '环境', '房间的回声和很轻的底噪'],
];
/** A tool in the hand that works on the toy's outside (coating, painting, decorating), as the sound hears it. */
export interface HandSound { prop: PropKind; busy: boolean; speed: number; pan: number }

type GrainKind = 'snap' | 'run' | 'plate' | 'peel' | 'chip' | 'soft' | 'rub' | 'wet' | 'gush' | 'skin' | 'rip' | 'swish' | 'pour' | 'drip' | 'demold';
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
  swish: { n: 6, make: (sr, v, k) => swish(sr, SWISH[v as Swish] ?? SWISH.cloth, 0.12 + 0.2 * k, Math.random) },
  pour: { n: 6, make: (sr, v, k) => pourGrain(sr, FLOW[v as Flow] ?? FLOW.mid, 0.2 + 0.25 * k, Math.random) },
  drip: { n: 6, make: (sr, v) => drip(sr, FLOW[v as Flow] ?? FLOW.mid, Math.random) },
  demold: { n: 3, make: (sr, v) => demoldPop(sr, wt(v), Math.random) },
  rip: { n: 5, make: (sr, v, k) => tear(sr, ripTone(v), 0.18 + 0.12 * k, 55 + 40 * k, Math.random) },
};

export class AudioEngine {
  ctx: AudioContext | null = null;
  readonly director = new Director();
  settings: AudioSettings = { volume: 0.85, muted: false, samples: true, tone: 0.5, mix: { ...DEFAULT_MIX } };
  /** Measured counters for the lab / tests. */
  readonly stats = { played: 0, active: 0, peakActive: 0, grains: 0, synth: 0, state: 'off' as string };
  panOf: (x: number, y: number, z: number) => number = (x) => clamp(x / 1.6, -1, 1);
  private master!: GainNode;
  private bus!: GainNode;
  private ch!: Record<Channel, GainNode>;
  /** The channel the voices being made now go to. */
  private to!: GainNode;
  private send!: GainNode;
  private brook!: { gain: GainNode; filter: BiquadFilterNode };
  private mist!: { gain: GainNode; filter: BiquadFilterNode };
  private pourT = 0; private stirT = 0; private handT = 0; private pushT = 0; private toolT = 0; private wasLamp = false; private wasBusy = false;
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
    const send = this.send = ctx.createGain();
    this.ch = {} as Record<Channel, GainNode>;
    for (const [c] of CHANNELS) { const g = this.ch[c] = ctx.createGain(); g.connect(this.bus); }
    this.to = this.ch.soft;
    this.setMix({});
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

  /** Volume of single channels. */
  setMix(m: Partial<Record<Channel, number>>): void {
    Object.assign(this.settings.mix, m);
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    for (const [c] of CHANNELS) {
      const v = clamp(this.settings.mix[c], 0, 1);
      this.ch[c].gain.setTargetAtTime(c === 'room' ? 0.014 * v * v : (v / NORMAL) ** 1.6, t, 0.03);
      if (c === 'room') this.send.gain.setTargetAtTime(0.24 * v * this.toy.room, t, 0.03);
    }
  }

  /** 0 = soft and round, 1 = crisp. */
  setTone(v: number): void {
    this.settings.tone = clamp(v, 0, 1);
    if (!this.ctx) return;
    const own = this.toy.bright - 0.5;
    this.shelf.gain.value = -12 + 14 * this.settings.tone + 9 * own;
    this.dip.gain.value = -5 + 6 * this.settings.tone + 5 * own;
  }

  /** The sound the player gave this toy (part of its recipe): higher or lower, rounder or crisper, more or less room. */
  setToy(a: Recipe['audio']): void {
    this.toy = { rate: 2 ** ((a.pitch - 0.5) * 1.1), bright: a.bright, room: a.room / 0.3 };
    this.setTone(this.settings.tone); this.setMix({});
  }
  toy = { rate: 1, bright: 0.5, room: 1 };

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
      loopNoise().connect(filter); filter.connect(gain); gain.connect(pan); pan.connect(this.ch.tool);
      this.rub = { gain, filter, pan };
    }
    // Squeezing: the core shifting (low, soft); wet cores add the squelch recording, see wetLoop.
    {
      const filter = ctx.createBiquadFilter(); filter.type = 'lowpass'; filter.frequency.value = 300; filter.Q.value = 0.5;
      const gain = ctx.createGain(); gain.gain.value = 0;
      const wet = ctx.createGain(); wet.gain.value = 0;
      loopNoise().connect(filter); filter.connect(gain); gain.connect(this.ch.soft); wet.connect(this.ch.soft);
      this.bed = { gain, filter, wet };
    }
    // Rebound air: the filler breathing back in.
    {
      const filter = ctx.createBiquadFilter(); filter.type = 'lowpass'; filter.frequency.value = 420;
      const gain = ctx.createGain(); gain.gain.value = 0;
      loopNoise().connect(filter); filter.connect(gain); gain.connect(this.ch.soft);
      this.air = { gain, filter };
    }
    {
      const filter = ctx.createBiquadFilter(); filter.type = 'lowpass'; filter.frequency.value = 600; filter.Q.value = 0.6;
      const gain = ctx.createGain(); gain.gain.value = 0;
      loopNoise().connect(filter); filter.connect(gain); gain.connect(this.ch.fill);
      this.flow = { gain, filter };
    }
    {
      const filter = ctx.createBiquadFilter(); filter.type = 'lowpass'; filter.frequency.value = 220; filter.Q.value = 1;
      const gain = ctx.createGain(); gain.gain.value = 0;
      loopNoise().connect(filter); filter.connect(gain); gain.connect(this.ch.fill);
      this.slosh = { gain, filter };
    }
    // Making things: the rush of what is poured or stirred, and the mist of a spray can.
    for (const [k, f0] of [['brook', 420], ['mist', 1900]] as const) {
      const filter = ctx.createBiquadFilter(); filter.type = 'lowpass'; filter.frequency.value = f0; filter.Q.value = 0.4;
      const gain = ctx.createGain(); gain.gain.value = 0;
      loopNoise().connect(filter); filter.connect(gain); gain.connect(this.ch.craft);
      this[k] = { gain, filter };
    }
    // A quiet room: hardly more than the absence of digital silence. Its level is the channel's.
    {
      const filter = ctx.createBiquadFilter(); filter.type = 'lowpass'; filter.frequency.value = 240; filter.Q.value = 0.3;
      loopNoise().connect(filter); filter.connect(this.ch.room);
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
    const shells = [...new Set((v.layers ?? []).filter(Boolean).map((l) => l.shell as string))].reverse();
    for (const sh of shells) for (const k of ['snap', 'run', 'plate', 'peel', 'chip', 'rub'] as const) want(k, sh);
    want('soft', 'glaze'); want('wet', v.filler); want('rip', v.filler); want('skin', v.filler);
    for (const f of new Set(v.fillings ?? [])) for (const k of ['skin', 'gush', 'wet'] as const) want(k, f);
    if (v.fillings?.includes('grain')) want('chip', 'biscuit');
    want('swish', 'blade'); want('swish', 'powder'); want('chip', 'crystal'); want('chip', 'sugar');
  }
  /** The grains of the workbench, queued when it is first used. */
  private prepareCraft(): void {
    for (const f of ['thin', 'mid', 'thick'] as const) for (const k of ['pour', 'drip'] as const) if (!this.grains.has(k + f)) this.todo.push([k, f]);
    for (const s of ['bristle', 'spray', 'cloth', 'blade'] as const) if (!this.grains.has('swish' + s)) this.todo.push(['swish', s]);
    if (!this.grains.has('chipbiscuit')) this.todo.push(['chip', 'biscuit']);
    this.craftReady = true;
  }
  private craftReady = false;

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
    // Events name the coat and the material in it: layer + 4 x material (0 = the layer's own, then what was brushed on).
    const layers: LayerVoice[] = [];
    r.shells.forEach((s, i) => layerMaterials(s).types.forEach((t, m) => { layers[i + 4 * m] = { shell: SHELLS[t].voice, hardness: s.sliders.hardness, thickness: s.sliders.thickness }; }));
    const o = layers[r.shells.length - 1];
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
      this.to = this.ch[CHANNEL[p.kind]];
      this.play(p, when + p.delay, vctx);
    }
    this.continuous(w, vctx, when);
  }

  /**
   * Once per drawn frame while something is made: the station's own drives (how fast it pours, stirs, presses) and the
   * tool in the hand. Grains follow each other at irregular gaps, closer and louder the more is going on.
   */
  craft(s: CraftSound | null, hand: HandSound | null, dt: number): void {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running') { if (s) s.hits.length = 0; return; }
    if (s && !this.craftReady) this.prepareCraft();
    const next = this.todo.shift();
    if (next) this.bank(next[0], next[1]);
    this.to = this.ch.craft;
    const t = ctx.currentTime + 0.01, rand = Math.random, flow = (k: number): Flow => (k < 0.12 ? 'thin' : k < 0.5 ? 'mid' : 'thick');
    const pour = s?.pour ?? 0, stir = s?.stir ?? 0, thick = s?.thick ?? 0, grain = s?.grain ?? 0;
    this.brook.gain.gain.setTargetAtTime((0.05 * pour + 0.045 * stir) * (1 - 0.6 * thick) * (1 - 0.7 * grain), t, 0.06);
    this.brook.filter.frequency.setTargetAtTime(260 + 420 * Math.max(pour * (1 - 0.7 * thick), 0.7 * stir), t, 0.06);
    if (s) {
      this.pourT -= dt; this.stirT -= dt; this.pushT -= dt;
      if (pour > 0.05 && this.pourT <= 0) {
        this.pourT = (0.06 + 0.16 * rand()) / (0.5 + pour);
        if (rand() > grain) this.shot('pour', flow(thick), t, (0.12 + 0.3 * pour) * (0.7 + 0.5 * rand()), 0.85 + 0.35 * rand(), 0.2, 0.1);
        else for (let i = 0; i < 3; i++) this.shot('chip', 'biscuit', t + 0.05 * rand(), (0.05 + 0.14 * pour) * (0.5 + rand()), 0.9 + 0.7 * rand(), 0.35, 0.3 * (rand() - 0.5));
      }
      if (stir > 0.06 && this.stirT <= 0) {
        this.stirT = (0.1 + 0.2 * rand()) / (0.35 + stir);
        // The stick against the wall of the bowl now and then; the mix folding over it; hard grains grinding.
        if (rand() < 0.12) this.shot('soft', 'glaze', t, 0.1 + 0.16 * stir, 1.5 + 0.4 * rand(), 0.25, 0.2 * (rand() - 0.5));
        if (rand() > grain) this.shot(thick > 0.3 || rand() < 0.4 ? 'pour' : 'swish', thick > 0.3 || rand() < 0.4 ? flow(thick) : 'cloth', t, (0.07 + 0.22 * stir) * (0.6 + 0.6 * rand()), 0.7 + 0.3 * rand() + 0.2 * stir, 0.16, 0.3 * (rand() - 0.5));
        else for (let i = 0; i < 4; i++) this.shot('chip', 'biscuit', t + 0.09 * rand(), 0.04 + 0.13 * stir * rand(), 0.8 + 0.8 * rand(), 0.35, 0.4 * (rand() - 0.5));
      }
      if (s.inject > 0.03 && this.pushT <= 0) {
        // The plunger creeping in its barrel, and what it pushes making room.
        this.pushT = 0.12 + 0.2 * rand();
        this.shot('swish', 'cloth', t, 0.05 + 0.12 * s.inject, 1.2 + 0.3 * rand(), 0.2, 0);
        this.shot('pour', flow(0.15 + 0.85 * thick), t + 0.02 * rand(), 0.1 + 0.26 * s.inject, 0.75 + 0.3 * rand(), 0.14, 0);
      }
      const lamp = s.lamp > 0;
      if (lamp !== this.wasLamp) { this.wasLamp = lamp; this.shot('soft', 'glaze', t, 0.22, lamp ? 1.8 : 1.5, 0.3, 0.2); }
      for (const h of s.hits) {
        if (h.kind === 'drop') this.shot('drip', flow(thick), t, 0.16 + 0.24 * h.k, 0.9 + 0.3 * rand(), 0.3, 0.1);
        else if (h.kind === 'snip') { this.shot('swish', 'blade', t, 0.2 + 0.25 * h.k, 1, 0.35, 0); this.shot('soft', 'glaze', t + 0.09, 0.2, 1.2, 0.2, 0); }
        else this.shot('pour', 'thick', t, 0.2 + 0.25 * h.k, 1.1, 0.2, 0);
      }
      s.hits.length = 0;
    }
    // A tool going over the outside of the toy.
    const h = hand?.busy ? hand : null, v = clamp((h?.speed ?? 0) / 4, 0, 1), can = h?.prop === 'spray' || h?.prop === 'airbrush';
    this.mist.gain.gain.setTargetAtTime(can ? 0.028 : 0, t, can ? 0.02 : 0.05);
    this.handT -= dt;
    if (h && !this.wasBusy && (h.prop === 'stamp' || h.prop === 'tweezers')) this.shot('soft', 'glaze', t, 0.3, h.prop === 'stamp' ? 0.9 : 1.5, 0.25, h.pan);
    if (h && (v > 0.03 || can) && this.handT <= 0 && h.prop !== 'stamp' && h.prop !== 'tweezers') {
      this.handT = (0.07 + 0.1 * rand()) / (0.6 + v);
      if (can) this.shot('swish', 'spray', t, 0.05 + 0.06 * rand(), 0.85 + 0.3 * rand(), 0.22, h.pan);
      else if (h.prop === 'roller') { this.shot('swish', 'cloth', t, 0.06 + 0.12 * v, 0.8, 0.12, h.pan); if (rand() < 0.5) this.shot('wet', 'syrup', t, 0.05 + 0.12 * v, 1.1 + 0.4 * rand(), 0.12, h.pan, 0.07); }
      else if (h.prop === 'spatula') { this.shot('swish', 'blade', t, 0.05 + 0.13 * v, 0.7 + 0.2 * v, 0.16, h.pan); if (rand() < 0.35) this.shot('pour', 'thick', t, 0.05 + 0.1 * v, 1.1, 0.12, h.pan); }
      else if (h.prop === 'sponge') this.shot('swish', 'cloth', t, 0.07 + 0.16 * v, 0.9 + 0.3 * v, 0.14, h.pan);
      else this.shot('swish', 'bristle', t, (h.prop === 'brush' ? 0.06 : 0.035) + 0.14 * v, 0.8 + 0.3 * v + 0.15 * rand(), 0.2, h.pan);
    }
    this.wasBusy = !!h;
  }

  private continuous(w: AudioFeed, v: VoiceCtx, when: number): void {
    const c = w.bus.cont, T = 0.05, force = clamp(c.force, 0, 1), rand = Math.random;
    const shellRub = c.shellContact;
    this.to = this.ch.tool;
    // A blade or needle on its way through the core, a roller or a plate moving over the outside.
    this.toolT -= 1 / 60;
    const tool = TOOLS[c.tool], ts = clamp(c.toolSpeed / 3, 0, 1) * clamp(0.25 + c.toolForce, 0, 1);
    if (c.tool > 0 && ts > 0.05 && this.toolT <= 0 && (tool === 'cut' || tool === 'poke' || tool === 'roller' || tool === 'plate' || tool === 'twist')) {
      this.toolT = (0.09 + 0.14 * rand()) / (0.5 + ts);
      this.shot('swish', tool === 'cut' || tool === 'poke' ? 'blade' : 'cloth', when + 0.01 * rand(), 0.05 + 0.18 * ts, 0.7 + 0.3 * rand(), 0.16, this.panOf(c.pan, 1, 0));
    }
    const slide = clamp((c.slide - 0.25) * 0.4, 0, 1);
    this.rub.gain.gain.setTargetAtTime(slide * (0.3 + 0.7 * force) * (0.35 + 0.65 * c.area) * (0.09 + 0.05 * (1 - shellRub)), when, T);
    this.rub.filter.frequency.setTargetAtTime(380 + 700 * shellRub * slide + 260 * slide, when, T);
    this.rub.pan.pan.setTargetAtTime(clamp(this.panOf(c.pan, 1, 0), -1, 1), when, 0.05);
    // Scratching across the shell: short, irregular catches, closer together the faster the finger goes.
    if (shellRub > 0.2 && slide > 0.08) {
      this.rubGrainT -= 1 / 60;
      if (this.rubGrainT <= 0) {
        this.rubGrainT = 0.05 + (0.16 * rand()) / (0.3 + slide);
        this.shot('rub', outerVoice(v), when + rand() * 0.012, (0.05 + 0.2 * slide * force) * shellRub, (0.9 + 0.35 * rand()) * this.toy.rate, 0.5, this.panOf(c.pan, 1, 0));
      }
    }
    this.to = this.ch.soft;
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
      this.shot('rip', v.filler, when + rand() * 0.012, 0.05 + 0.16 * st, (0.75 + 0.3 * rand() + 0.2 * st) * this.toy.rate, 0.3, this.panOf(c.pan, 1, 0));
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
    p.rate *= this.toy.rate;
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
      case 'slice': case 'stab':
        this.shot('swish', 'blade', t, g * 0.8, r, b, pan);
        if (p.surface !== 2) this.shot('rip', v.filler, t + 0.01, g * 0.6, r, 0.3, pan, 0.14); else if (p.kind === 'stab') this.shot('chip', sh, t, g * 0.5, 0.85 * r, 0.3, pan);
        if (p.kind === 'stab' && p.surface !== 2) this.shot('skin', v.filler, t, g * 0.4, 1.2, 0.3, pan, 0.07);
        break;
      case 'scrape': if (p.surface === 2) this.shot('rub', sh, t, g * 0.8, r, b, pan); else this.shot('swish', 'cloth', t, g, r, b, pan); break;
      case 'dust': this.shot('swish', 'powder', t, g, r, b, pan); break;
      case 'knock': case 'unstick': {
        if (p.kind === 'unstick') this.shot('rip', 'cream', t, g * 0.8, 1.2 * r, 0.25, pan, 0.09);
        const d = p.decor, k = p.kind === 'unstick' ? 0.35 : 1, soft = p.surface === 0 ? 0.6 : 1;
        if (d === 'glass') this.shot('chip', 'crystal', t, g * k * 0.7 * soft, 0.8 * r, b * 0.8, pan); else if (d === 'candy') this.shot('chip', 'sugar', t, g * k * soft, r, b, pan);
        else if (d === 'cream') this.shot('wet', 'cream', t, g * k, r, 0.2, pan, 0.1); else if (d === 'crumb') this.shot('swish', 'powder', t, g * k * 0.4, 1.2, 0.3, pan, 0.06);
        this.shot('soft', 'glaze', t, g * k * (d === 'felt' ? 0.9 : 0.4), 1.1, 0.2, pan);
        break;
      }
      case 'demold': this.shot('demold', v.filler, t, g, r, b, pan); break;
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
    s.connect(f); f.connect(n); n.connect(out); out.connect(this.to);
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
    s.connect(f); f.connect(n); n.connect(out); out.connect(this.to);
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

function outerVoice(v: VoiceCtx): string { return v.shell; }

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
