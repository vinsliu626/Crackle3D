// Web Audio engine: plays the director's voice plans with real recorded grains (CC0, see
// public/audio/LICENSES.md) layered with synthesis, plus continuous layers driven every physics
// step (rubbing, wet squelch bed, stretch creak, rebound air). Created on the first user gesture.
import type { ToyState } from '../physics/toystate';
import type { ContinuousState, PhysEvent } from '../physics/events';

/** What the engine reads after each physics step: the step's events and continuous drive values. */
export interface AudioFeed { readonly time: number; readonly bus: { readonly events: readonly PhysEvent[]; readonly count: number; readonly cont: ContinuousState } }
import { Director, VoiceCtx, VoicePlan, clamp } from './director';
import { SHELLS } from '../physics/materials';

interface Grain { offset: number; dur: number; norm: number }
interface Bank { buf: AudioBuffer; short: Grain[]; long: Grain[] }

export interface AudioSettings { volume: number; muted: boolean; samples: boolean }

export class AudioEngine {
  ctx: AudioContext | null = null;
  readonly director = new Director();
  settings: AudioSettings = { volume: 0.85, muted: false, samples: true };
  /** Measured counters for the lab / tests. */
  readonly stats = { played: 0, active: 0, peakActive: 0, grains: 0, synth: 0, state: 'off' as string };
  panOf: (x: number, y: number, z: number) => number = (x) => clamp(x / 1.6, -1, 1);
  private master!: GainNode;
  private bus!: GainNode;
  private noise!: AudioBuffer;
  private crunch: Bank | null = null;
  private squelch: Bank | null = null;
  private rub!: { gain: GainNode; filter: BiquadFilterNode; pan: StereoPannerNode };
  private bed!: { gain: GainNode; filter: BiquadFilterNode; src: AudioBufferSourceNode | null };
  private creak!: { gain: GainNode; osc: OscillatorNode; filter: BiquadFilterNode };
  private air!: { gain: GainNode; filter: BiquadFilterNode };
  /** Filling running out through a tear, and filling moving about inside the sacs. */
  private flow!: { gain: GainNode; filter: BiquadFilterNode };
  private slosh!: { gain: GainNode; filter: BiquadFilterNode };
  private anchorA = 0; private anchorP = 0;
  private rubGrainT = 0;

  /** Must be called from a user gesture (browsers keep audio suspended until then). */
  async unlock(): Promise<void> {
    if (this.ctx) { if (this.ctx.state !== 'running') await this.ctx.resume().catch(() => {}); this.stats.state = this.ctx.state; return; }
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    const ctx = new AC({ latencyHint: 'interactive' });
    this.ctx = ctx;
    // voices -> bus -> (dry + small room) -> glue compressor -> brick-wall limiter -> master -> out
    this.bus = ctx.createGain();
    const glue = ctx.createDynamicsCompressor();
    glue.threshold.value = -20; glue.ratio.value = 3; glue.attack.value = 0.005; glue.release.value = 0.15; glue.knee.value = 8;
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -4; limiter.knee.value = 0; limiter.ratio.value = 20; limiter.attack.value = 0.001; limiter.release.value = 0.1;
    this.master = ctx.createGain();
    this.master.gain.value = this.settings.muted ? 0 : this.settings.volume;
    const room = ctx.createConvolver();
    room.buffer = roomIR(ctx, 0.32);
    const send = ctx.createGain(); send.gain.value = 0.1;
    this.bus.connect(glue); this.bus.connect(send); send.connect(room); room.connect(glue);
    glue.connect(limiter); limiter.connect(this.master); this.master.connect(ctx.destination);
    this.noise = whiteNoise(ctx, 2);
    this.buildLayers();
    await ctx.resume().catch(() => {});
    this.stats.state = ctx.state;
    const base = import.meta.env.BASE_URL;
    this.crunch = await this.loadBank(`${base}audio/crunch-614367.mp3`, 0.028, 0.075);
    this.squelch = await this.loadBank(`${base}audio/squelch-583831.mp3`, 0.05, 0.12);
  }

  setVolume(v: number, muted = this.settings.muted): void {
    this.settings.volume = clamp(v, 0, 1); this.settings.muted = muted;
    if (this.ctx) this.master.gain.setTargetAtTime(muted ? 0 : this.settings.volume, this.ctx.currentTime, 0.03);
  }

  private async loadBank(url: string, shortLen: number, longLen: number): Promise<Bank | null> {
    try {
      const res = await fetch(url);
      if (!res.ok) return null;
      const buf = await this.ctx!.decodeAudioData(await res.arrayBuffer());
      return { buf, short: extractGrains(buf, shortLen, 16), long: extractGrains(buf, longLen, 10) };
    } catch {
      return null; // synthesis still covers every voice
    }
  }

  private buildLayers(): void {
    const ctx = this.ctx!;
    const loopNoise = () => { const s = ctx.createBufferSource(); s.buffer = this.noise; s.loop = true; s.start(); return s; };
    // Rubbing / friction: band-passed noise, brighter and grittier on the shell.
    {
      const filter = ctx.createBiquadFilter(); filter.type = 'bandpass'; filter.Q.value = 0.9; filter.frequency.value = 900;
      const gain = ctx.createGain(); gain.gain.value = 0;
      const pan = ctx.createStereoPanner();
      loopNoise().connect(filter); filter.connect(gain); gain.connect(pan); pan.connect(this.bus);
      this.rub = { gain, filter, pan };
    }
    // Wet bed while compressing gel-like fillers (squelch recording once loaded, noise until then).
    {
      const filter = ctx.createBiquadFilter(); filter.type = 'lowpass'; filter.frequency.value = 700; filter.Q.value = 2.5;
      const gain = ctx.createGain(); gain.gain.value = 0;
      const n = loopNoise(); n.connect(filter);
      filter.connect(gain); gain.connect(this.bus);
      this.bed = { gain, filter, src: null };
    }
    // Stretch creak: a rough low tone through a resonant band-pass.
    {
      const osc = ctx.createOscillator(); osc.type = 'sawtooth'; osc.frequency.value = 110;
      const filter = ctx.createBiquadFilter(); filter.type = 'bandpass'; filter.frequency.value = 650; filter.Q.value = 5;
      const gain = ctx.createGain(); gain.gain.value = 0;
      osc.connect(filter); filter.connect(gain); gain.connect(this.bus); osc.start();
      this.creak = { gain, osc, filter };
    }
    // Rebound air: the filler breathing back in.
    {
      const filter = ctx.createBiquadFilter(); filter.type = 'lowpass'; filter.frequency.value = 420;
      const gain = ctx.createGain(); gain.gain.value = 0;
      loopNoise().connect(filter); filter.connect(gain); gain.connect(this.bus);
      this.air = { gain, filter };
    }
    {
      const filter = ctx.createBiquadFilter(); filter.type = 'bandpass'; filter.frequency.value = 800; filter.Q.value = 1.6;
      const gain = ctx.createGain(); gain.gain.value = 0;
      loopNoise().connect(filter); filter.connect(gain); gain.connect(this.bus);
      this.flow = { gain, filter };
    }
    {
      const filter = ctx.createBiquadFilter(); filter.type = 'lowpass'; filter.frequency.value = 260; filter.Q.value = 5;
      const gain = ctx.createGain(); gain.gain.value = 0;
      loopNoise().connect(filter); filter.connect(gain); gain.connect(this.bus);
      this.slosh = { gain, filter };
    }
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
    const bus = w.bus;
    const plans = this.director.plan(bus.events, bus.count, w.time, vctx, this.panOf);
    for (const p of plans) {
      if (this.stats.active > 44 && p.gain < 0.35) continue;
      this.play(p, when + p.delay, vctx);
    }
    this.continuous(w, vctx, when);
  }

  private continuous(w: AudioFeed, v: VoiceCtx, when: number): void {
    const c = w.bus.cont, T = 0.035;
    const shellRub = c.shellContact;
    const slide = clamp(c.slide * 0.22, 0, 1);
    const rubGain = slide * (0.25 + clamp(c.force, 0, 1)) * (0.35 + 0.65 * c.area) * 0.3;
    this.rub.gain.gain.setTargetAtTime(rubGain, when, T);
    this.rub.filter.frequency.setTargetAtTime(500 + 2600 * shellRub + 900 * slide, when, T);
    this.rub.pan.pan.setTargetAtTime(clamp(this.panOf(c.pan, 1, 0), -1, 1), when, 0.05);
    // Gritty crunch grains while rubbing intact or cracked shell.
    if (shellRub > 0.25 && slide > 0.15) {
      this.rubGrainT -= 1 / 60;
      if (this.rubGrainT <= 0) {
        this.rubGrainT = 0.03 + Math.random() * 0.09 / (0.3 + slide);
        this.play({ kind: 'crack', gain: 0.12 + 0.25 * slide * shellRub, rate: 1.3 + Math.random() * 0.5, pan: this.panOf(c.pan, 1, 0), bright: 0.8, dur: 0.02, delay: 0, variant: Math.random() }, when, v);
      }
    }
    const wet = clamp(v.wet * 1.2, 0, 1);
    const comp = clamp(c.compression * 9, 0, 1);
    this.bed.gain.gain.setTargetAtTime(comp * (0.06 + 0.3 * wet) * (0.3 + c.force), when, 0.05);
    this.bed.filter.frequency.setTargetAtTime(280 + 900 * wet + 500 * comp, when, 0.05);
    // A sac close to its limit creaks like a stretched skin.
    const strain = clamp((c.sacLoad - 0.55) / 0.45, 0, 1);
    const st = Math.max(clamp(c.stretch * 3, 0, 1), strain * 0.7);
    this.creak.gain.gain.setTargetAtTime(st * 0.05, when, 0.04);
    this.creak.osc.frequency.setTargetAtTime(80 + 120 * st, when, 0.05);
    this.air.gain.gain.setTargetAtTime(clamp(c.rebound * 6, 0, 1) * 0.08 * (1 - c.exposure * 0.3), when, 0.08);
    const out = clamp(c.outflow * 1.4, 0, 1), airy = v.fillings?.[0] === 'air';
    this.flow.gain.gain.setTargetAtTime(out * (airy ? 0.12 : 0.16), when, 0.04);
    this.flow.filter.frequency.setTargetAtTime(airy ? 3200 : 420 + 900 * out, when, 0.05);
    const sl = clamp(c.slosh * 1.1, 0, 1);
    this.slosh.gain.gain.setTargetAtTime(sl * 0.22, when, 0.06);
    this.slosh.filter.frequency.setTargetAtTime(180 + 260 * sl, when, 0.06);
  }

  private play(p: VoicePlan, t: number, v: VoiceCtx): void {
    const ctx = this.ctx!;
    const out = ctx.createStereoPanner();
    out.pan.value = p.pan;
    out.connect(this.bus);
    let end = t;
    const useSamples = this.settings.samples;
    const g = (_gain: number) => { const n = ctx.createGain(); n.gain.value = 0; n.connect(out); return n; };
    switch (p.kind) {
      case 'crack': {
        if (useSamples && this.crunch) end = Math.max(end, this.grain(this.crunch, false, p, t, out, 0.8));
        end = Math.max(end, this.tick(t, p.gain * 0.55, 2600 + 3800 * p.bright * p.rate, 0.008 + p.dur * 0.2, out));
        break;
      }
      case 'crackle': {
        const n = 3 + Math.floor(p.variant * 4);
        for (let i = 0; i < n; i++) end = Math.max(end, this.tick(t + (i / n) * p.dur + Math.random() * 0.004, p.gain * (0.4 + Math.random() * 0.5), 2200 + 4200 * p.bright * p.rate * (0.8 + Math.random() * 0.4), 0.006, out));
        if (useSamples && this.crunch) end = Math.max(end, this.grain(this.crunch, false, { ...p, gain: p.gain * 0.8 }, t, out, 0.9));
        break;
      }
      case 'break': {
        if (useSamples && this.crunch) end = Math.max(end, this.grain(this.crunch, true, p, t, out, 1));
        else end = Math.max(end, this.burst(t, p.gain * 0.7, 1800 * p.rate, 1.2, 0.06, out));
        end = Math.max(end, this.thump(t, p.gain * 0.35, 140 * p.rate, 0.06, g));
        break;
      }
      case 'peel': {
        const gn = g(0), f = ctx.createBiquadFilter();
        f.type = 'bandpass'; f.Q.value = 2;
        f.frequency.setValueAtTime(2600 * p.rate, t); f.frequency.exponentialRampToValueAtTime(650 * p.rate, t + p.dur);
        const s = this.noiseSrc(t, p.dur + 0.05); s.connect(f); f.connect(gn);
        env(gn.gain, t, p.gain * 0.45, 0.01, p.dur);
        for (let i = 0; i < 3; i++) this.tick(t + Math.random() * p.dur, p.gain * 0.35, 3500, 0.005, out);
        end = Math.max(end, t + p.dur + 0.06);
        break;
      }
      case 'tink': {
        // Thin plate modes (ratios of a free plate), short decay set by the material ring.
        const f0 = 2300 * p.rate;
        for (const [ratio, amp] of [[1, 1], [2.32, 0.55], [4.25, 0.3]]) end = Math.max(end, this.partial(t, f0 * ratio * (0.98 + p.variant * 0.04), p.gain * amp * 0.28, p.dur * (1.2 - ratio * 0.15), g));
        end = Math.max(end, this.tick(t, p.gain * 0.4, 5000, 0.004, out));
        break;
      }
      case 'thud': end = Math.max(this.thump(t, p.gain * 0.5, 210 * p.rate, 0.05, g), this.burst(t, p.gain * 0.25, 900, 0.8, 0.03, out)); break;
      case 'tap': end = Math.max(this.tick(t, p.gain * 0.7, 3200 * p.rate, 0.01, out), this.partial(t, 1900 * p.rate, p.gain * 0.12, 0.05, g)); break;
      case 'puff': end = this.burst(t, p.gain * 0.5, 520 * p.rate, 0.7, 0.07, out); break;
      case 'squish': {
        if (useSamples && this.squelch) end = this.grain(this.squelch, p.variant > 0.5, p, t, out, 0.9);
        else end = this.burst(t, p.gain * 0.5, 420 * p.rate, 3, p.dur, out);
        break;
      }
      case 'tack': {
        if (useSamples && this.squelch) end = this.grain(this.squelch, false, { ...p, rate: p.rate * 1.25 }, t, out, 0.8);
        end = Math.max(end, this.tick(t + 0.01, p.gain * 0.4, 1800, 0.006, out));
        break;
      }
      case 'pop': {
        const o = ctx.createOscillator(), gn = g(0);
        o.type = 'sine';
        o.frequency.setValueAtTime(1100 * p.rate, t); o.frequency.exponentialRampToValueAtTime(260 * p.rate, t + p.dur);
        o.connect(gn); env(gn.gain, t, p.gain * 0.5, 0.002, p.dur);
        o.start(t); o.stop(t + p.dur + 0.05);
        end = Math.max(t + p.dur + 0.05, this.tick(t, p.gain * 0.3, 3000, 0.003, out));
        break;
      }
      case 'burst': {
        // The wall snaps (a low, wide pop), then the filling gives.
        const o = ctx.createOscillator(), gn = g(0);
        o.type = 'sine';
        o.frequency.setValueAtTime(420 * p.rate, t); o.frequency.exponentialRampToValueAtTime(95 * p.rate, t + 0.11);
        o.connect(gn); env(gn.gain, t, p.gain * 0.7, 0.002, 0.12);
        o.start(t); o.stop(t + 0.3);
        end = Math.max(t + 0.3, this.tick(t, p.gain * 0.6, 1500 + 2200 * p.bright, 0.012, out), this.burst(t + 0.012, p.gain * 0.55, 700 * p.rate, 1.2, p.dur, out));
        if (useSamples && this.squelch) end = Math.max(end, this.grain(this.squelch, true, { ...p, gain: p.gain }, t + 0.015, out, 1.1));
        break;
      }
      case 'ooze': {
        if (useSamples && this.squelch) end = this.grain(this.squelch, p.dur > 0.1, { ...p, rate: p.rate * 0.85 }, t, out, 0.7);
        else end = this.burst(t, p.gain * 0.45, 480 * p.rate, 2.6, p.dur, out);
        break;
      }
      case 'splat': {
        end = Math.max(this.burst(t, p.gain * 0.45, 900 * p.rate, 1.1, p.dur, out), this.thump(t, p.gain * 0.3, 170 * p.rate, 0.035, g));
        if (useSamples && this.squelch) end = Math.max(end, this.grain(this.squelch, false, { ...p, rate: p.rate * 1.15 }, t, out, 0.55));
        break;
      }
      case 'rattle': {
        for (let i = 0; i < 3; i++) end = Math.max(end, this.tick(t + i * 0.009 * (0.6 + p.variant), p.gain * 0.5, 3600 * p.rate * (0.85 + 0.15 * i), 0.005, out));
        end = Math.max(end, this.partial(t, 2100 * p.rate * (0.9 + p.variant * 0.3), p.gain * 0.14, 0.035, g));
        break;
      }
      case 'hiss': end = this.burst(t, p.gain * 0.5, 3400 * p.rate, 0.6, p.dur, out); break;
      case 'rip': {
        for (let i = 0; i < 3; i++) end = Math.max(end, this.tick(t + Math.random() * p.dur, p.gain * 0.5, 1300 * p.rate, 0.008, out));
        end = Math.max(end, this.burst(t, p.gain * 0.3, 600 * p.rate, 1.4, p.dur, out));
        break;
      }
      case 'fwump': end = this.burst(t, p.gain * 0.4, 300 * p.rate, 0.5, p.dur, out); break;
    }
    void v;
    this.track(out, end);
  }

  private track(node: AudioNode, end: number): void {
    const ctx = this.ctx!;
    this.stats.played++;
    this.stats.active++;
    this.stats.peakActive = Math.max(this.stats.peakActive, this.stats.active);
    window.setTimeout(() => { this.stats.active--; node.disconnect(); }, Math.max(0, (end - ctx.currentTime) * 1000) + 120);
  }

  private grain(bank: Bank, long: boolean, p: VoicePlan, t: number, out: AudioNode, level: number): number {
    const ctx = this.ctx!, list = long ? bank.long : bank.short;
    if (!list.length) return t;
    const gr = list[Math.floor(p.variant * list.length) % list.length];
    const s = ctx.createBufferSource();
    s.buffer = bank.buf; s.playbackRate.value = p.rate;
    const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 1800 + 15000 * p.bright;
    const gn = ctx.createGain(); gn.gain.value = 0;
    s.connect(f); f.connect(gn); gn.connect(out);
    const dur = gr.dur / p.rate;
    env(gn.gain, t, Math.min(1.4, p.gain * gr.norm * level * 0.5), 0.0015, dur);
    s.start(t, gr.offset, gr.dur + 0.01);
    s.stop(t + dur + 0.04);
    this.stats.grains++;
    return t + dur + 0.04;
  }

  private noiseSrc(t: number, dur: number): AudioBufferSourceNode {
    const s = this.ctx!.createBufferSource();
    s.buffer = this.noise;
    s.start(t, Math.random() * 1.5, dur + 0.02);
    s.stop(t + dur + 0.04);
    return s;
  }

  /** Very short band-passed click: the elementary crack. */
  private tick(t: number, gain: number, freq: number, dur: number, out: AudioNode): number {
    const ctx = this.ctx!;
    const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = clamp(freq, 200, 16000); f.Q.value = 1.4;
    const gn = ctx.createGain(); gn.gain.value = 0;
    this.noiseSrc(t, dur + 0.01).connect(f); f.connect(gn); gn.connect(out);
    env(gn.gain, t, gain, 0.0008, dur);
    this.stats.synth++;
    return t + dur + 0.03;
  }

  private burst(t: number, gain: number, freq: number, q: number, dur: number, out: AudioNode): number {
    const ctx = this.ctx!;
    const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = clamp(freq, 60, 12000); f.Q.value = q;
    const gn = ctx.createGain(); gn.gain.value = 0;
    this.noiseSrc(t, dur + 0.02).connect(f); f.connect(gn); gn.connect(out);
    env(gn.gain, t, gain, 0.004, dur);
    this.stats.synth++;
    return t + dur + 0.05;
  }

  private partial(t: number, freq: number, gain: number, decay: number, g: (x: number) => GainNode): number {
    const ctx = this.ctx!, o = ctx.createOscillator(), gn = g(0);
    o.type = 'sine'; o.frequency.value = clamp(freq, 40, 18000);
    o.connect(gn);
    gn.gain.setValueAtTime(0, t);
    gn.gain.linearRampToValueAtTime(gain, t + 0.0015);
    gn.gain.setTargetAtTime(0, t + 0.0015, Math.max(0.005, decay / 3));
    o.start(t); o.stop(t + decay * 1.6 + 0.02);
    this.stats.synth++;
    return t + decay * 1.6 + 0.02;
  }

  private thump(t: number, gain: number, freq: number, dur: number, g: (x: number) => GainNode): number {
    const ctx = this.ctx!, o = ctx.createOscillator(), gn = g(0);
    o.type = 'sine';
    o.frequency.setValueAtTime(freq * 1.6, t); o.frequency.exponentialRampToValueAtTime(freq, t + dur * 0.5);
    o.connect(gn); env(gn.gain, t, gain, 0.003, dur);
    o.start(t); o.stop(t + dur + 0.05);
    this.stats.synth++;
    return t + dur + 0.05;
  }

  suspend(): void { void this.ctx?.suspend(); }
  resume(): void { void this.ctx?.resume(); }
}

/** Click-free envelope: ramp up from silence, hold, then exponential tail to silence. */
function env(p: AudioParam, t: number, peak: number, attack: number, dur: number): void {
  p.cancelScheduledValues(t);
  p.setValueAtTime(0, t);
  p.linearRampToValueAtTime(Math.max(0, peak), t + attack);
  p.setTargetAtTime(0, t + attack + dur * 0.35, Math.max(0.003, dur * 0.3));
}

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

/** Onset-based grain picking: the loudest transients, each normalized to equal peak level. */
export function extractGrains(buf: AudioBuffer, len: number, count: number): Grain[] {
  const d = buf.getChannelData(0), sr = buf.sampleRate;
  const win = Math.max(1, Math.round(0.003 * sr));
  const nw = Math.floor(d.length / win);
  const envl = new Float32Array(nw);
  for (let w = 0; w < nw; w++) { let m = 0; for (let i = w * win; i < (w + 1) * win; i++) m = Math.max(m, Math.abs(d[i])); envl[w] = m; }
  let gmax = 0; for (const v of envl) gmax = Math.max(gmax, v);
  const cand: { w: number; v: number }[] = [];
  for (let w = 2; w < nw - 2; w++) {
    const v = envl[w];
    // Onset: a sharp rise over the previous windows.
    if (v > gmax * 0.18 && v >= envl[w - 1] && v >= envl[w + 1] && v > envl[w - 2] * 1.6) cand.push({ w, v });
  }
  cand.sort((a, b) => b.v - a.v);
  const out: Grain[] = [];
  const minGap = Math.round((len * 0.8 * sr) / win);
  const taken: number[] = [];
  for (const c of cand) {
    if (taken.some((t) => Math.abs(t - c.w) < minGap)) continue;
    taken.push(c.w);
    const offset = Math.max(0, (c.w * win) / sr - 0.003);
    if (offset + len > buf.duration) continue;
    out.push({ offset, dur: len, norm: Math.min(4, 0.9 / Math.max(0.05, c.v)) });
    if (out.length >= count) break;
  }
  return out;
}
