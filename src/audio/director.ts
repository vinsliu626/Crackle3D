// Turns physics events into voice plans. Pure logic (no Web Audio), so it is unit-tested.
// Every plan parameter comes from the event (energy, size, speed, surface, position) and the
// materials of the current toy; nothing is triggered by timers or animation.
import type { PhysEvent } from '../physics/events';
import type { ShellVoice, FillerVoice, FillingVoice } from '../physics/materials';
export type { ShellVoice, FillerVoice };
export type VoiceKind = 'crack' | 'crackle' | 'break' | 'peel' | 'tink' | 'thud' | 'tap' | 'puff' | 'pop' | 'tack' | 'squish' | 'fwump'
  // Fillings: a sac giving way, filling pushed out, drops landing, dry pieces, escaping air, the core tearing.
  | 'burst' | 'ooze' | 'splat' | 'rattle' | 'hiss' | 'rip';

export interface LayerVoice { shell: ShellVoice; hardness: number; thickness: number }

export interface VoiceCtx {
  /** Outermost shell layer (the default for shell events that name no layer). */
  shell: ShellVoice; filler: FillerVoice;
  /** 0..1 shell hardness and thickness sliders, filler wetness (stickiness) and softness. */
  hardness: number; thickness: number; wet: number; soft: number;
  /** Every shell layer, innermost first: shell events carry their layer in event.mat. */
  layers?: LayerVoice[];
  /** Voice of every fluid compartment: filling events carry their compartment in event.mat. */
  fillings?: FillingVoice[];
}

export interface VoicePlan {
  kind: VoiceKind;
  gain: number;     // linear, before master
  rate: number;     // playback-rate / pitch multiplier
  pan: number;      // -1..1
  bright: number;   // 0..1 filter openness
  dur: number;      // seconds (for synthesized voices)
  delay: number;    // seconds after "now", spreads events inside one physics frame
  variant: number;  // 0..1, picks a grain / partial set
}

/** Per-material voicing. Pitch is a multiplier on the recorded or synthesized base. */
export const SHELL_TONE: Record<ShellVoice, { pitch: number; bright: number; ring: number; gain: number }> = {
  sugar: { pitch: 1.12, bright: 0.85, ring: 0.9, gain: 1 },
  caramel: { pitch: 1.28, bright: 0.95, ring: 1.2, gain: 1.05 },
  glaze: { pitch: 0.92, bright: 0.6, ring: 0.4, gain: 0.9 },
  wax: { pitch: 0.68, bright: 0.35, ring: 0.15, gain: 0.75 },
  chocolate: { pitch: 0.82, bright: 0.45, ring: 0.3, gain: 0.95 },
  ice: { pitch: 1.36, bright: 1, ring: 1.3, gain: 1 },
  plaster: { pitch: 0.74, bright: 0.5, ring: 0.1, gain: 0.85 },
  egg: { pitch: 1.05, bright: 0.75, ring: 0.5, gain: 0.9 },
  biscuit: { pitch: 0.86, bright: 0.55, ring: 0.2, gain: 0.95 },
  ceramic: { pitch: 1.45, bright: 1, ring: 1.5, gain: 1.05 },
  crystal: { pitch: 1.6, bright: 1, ring: 1.6, gain: 1 },
  flex: { pitch: 0.6, bright: 0.3, ring: 0.1, gain: 0.6 },
};
export const FILLER_TONE: Record<FillerVoice, { wet: number; body: number; pitch: number }> = {
  foam: { wet: 0.1, body: 0.5, pitch: 0.9 }, silicone: { wet: 0.25, body: 0.8, pitch: 1.1 }, jelly: { wet: 0.75, body: 0.6, pitch: 1.2 },
  clay: { wet: 0.3, body: 0.9, pitch: 0.75 }, gel: { wet: 0.95, body: 0.55, pitch: 1 }, beads: { wet: 0.15, body: 0.5, pitch: 1.3 },
  bubble: { wet: 0.55, body: 0.45, pitch: 1.25 }, cream: { wet: 0.7, body: 0.5, pitch: 0.85 }, clear: { wet: 0.9, body: 0.55, pitch: 1.1 },
  rubber: { wet: 0.2, body: 0.85, pitch: 1 }, cotton: { wet: 0.05, body: 0.3, pitch: 0.8 }, air: { wet: 0.1, body: 0.25, pitch: 1.3 },
  liquid: { wet: 1, body: 0.6, pitch: 1.05 },
};

/** Fillings: thin ones are bright and quick, thick ones low and slow; `dry` pieces rattle instead of squelching. */
export const FILLING_TONE: Record<FillingVoice, { pitch: number; bright: number; dur: number; gain: number; dry: boolean }> = {
  jam: { pitch: 0.95, bright: 0.45, dur: 0.1, gain: 1, dry: false },
  honey: { pitch: 0.72, bright: 0.3, dur: 0.16, gain: 0.85, dry: false },
  syrup: { pitch: 1.05, bright: 0.5, dur: 0.1, gain: 0.95, dry: false },
  milk: { pitch: 1.4, bright: 0.75, dur: 0.06, gain: 0.9, dry: false },
  cream: { pitch: 0.8, bright: 0.25, dur: 0.12, gain: 0.8, dry: false },
  gel: { pitch: 0.88, bright: 0.4, dur: 0.14, gain: 0.95, dry: false },
  grain: { pitch: 1.25, bright: 0.85, dur: 0.05, gain: 0.8, dry: true },
  air: { pitch: 1.5, bright: 0.7, dur: 0.1, gain: 0.7, dry: false },
  solid: { pitch: 0.9, bright: 0.5, dur: 0.08, gain: 0.9, dry: false },
};

/** Voices allowed per second per category (token buckets) and a hard cap per physics frame. */
export const BUDGET = { crack: 70, break: 14, impact: 28, pop: 24, soft: 16, flow: 18, perFrame: 9 };

type Cat = 'crack' | 'break' | 'impact' | 'pop' | 'soft' | 'flow';

export class Director {
  private tokens: Record<Cat, number> = { crack: BUDGET.crack, break: BUDGET.break, impact: BUDGET.impact, pop: BUDGET.pop, soft: BUDGET.soft, flow: BUDGET.flow };
  private last = 0;
  /** Lifetime counters (tests, lab readout). */
  readonly stats = { planned: 0, coalesced: 0, dropped: 0 };

  private take(cat: Cat): boolean {
    if (this.tokens[cat] < 1) { this.stats.dropped++; return false; }
    this.tokens[cat] -= 1;
    return true;
  }

  /**
   * events: the bus slice of one physics frame. panOf maps a world position to stereo pan.
   * rand: injected for deterministic tests.
   */
  plan(events: readonly PhysEvent[], count: number, time: number, ctx: VoiceCtx, panOf: (x: number, y: number, z: number) => number, rand: () => number = Math.random): VoicePlan[] {
    const dt = Math.max(0, Math.min(0.5, time - this.last));
    this.last = time;
    for (const k of Object.keys(this.tokens) as Cat[]) this.tokens[k] = Math.min(BUDGET[k], this.tokens[k] + BUDGET[k] * dt);
    const out: VoicePlan[] = [];
    const fl = FILLER_TONE[ctx.filler];
    // Tone of the shell layer an event came from (event.mat), falling back to the outermost layer.
    const outer: LayerVoice = { shell: ctx.shell, hardness: ctx.hardness, thickness: ctx.thickness };
    const layerOf = (e: PhysEvent) => (e.surface === 2 && ctx.layers?.[e.mat]) || outer;
    const toneOf = (L: LayerVoice) => SHELL_TONE[L.shell] ?? SHELL_TONE.sugar;
    const pitchOf = (L: LayerVoice) => toneOf(L).pitch * (0.85 + 0.3 * L.hardness) * (1.15 - 0.3 * L.thickness);
    let sh = toneOf(outer), shellPitch = pitchOf(outer), thick = outer.thickness, hard = outer.hardness;
    const use = (e: PhysEvent) => { const L = layerOf(e); sh = toneOf(L); shellPitch = pitchOf(L); thick = L.thickness; hard = L.hardness; };
    const jitter = () => 0.92 + rand() * 0.16;
    // Cracks of one frame: the strongest few play alone, the rest become one cluster voice.
    const cracks: PhysEvent[] = [];
    for (let i = 0; i < count; i++) { const e = events[i]; if (e.type === 'CrackStart' || e.type === 'CrackPropagation') cracks.push(e); }
    if (cracks.length) {
      cracks.sort((a, b) => b.energy - a.energy);
      const solo = Math.min(cracks.length, 4);
      for (let i = 0; i < solo; i++) {
        const e = cracks[i];
        if (!this.take('crack')) break;
        use(e);
        const start = e.type === 'CrackStart';
        out.push({
          kind: 'crack', gain: (start ? 0.55 : 0.35) * (0.3 + 0.7 * e.energy) * sh.gain,
          rate: shellPitch * jitter() * (start ? 0.95 : 1.08), pan: panOf(e.x, e.y, e.z), bright: sh.bright,
          dur: 0.02 + 0.03 * thick, delay: rand() * 0.014, variant: rand(),
        });
      }
      if (cracks.length > solo) {
        let sum = 0, px = 0, py = 0, pz = 0;
        for (let i = solo; i < cracks.length; i++) { const e = cracks[i]; sum += e.energy; px += e.x; py += e.y; pz += e.z; }
        const n = cracks.length - solo;
        this.stats.coalesced += n - 1;
        use(cracks[solo]);
        if (this.take('crack')) out.push({
          kind: 'crackle', gain: Math.min(0.9, 0.18 * Math.sqrt(sum + n * 0.3)) * sh.gain, rate: shellPitch * jitter(), pan: panOf(px / n, py / n, pz / n),
          bright: sh.bright, dur: Math.min(0.12, 0.025 + n * 0.006), delay: rand() * 0.01, variant: rand(),
        });
      }
    }
    for (let i = 0; i < count; i++) {
      const e = events[i];
      const pan = panOf(e.x, e.y, e.z);
      use(e);
      switch (e.type) {
        case 'ShellBreak':
          if (this.take('break')) out.push({ kind: 'break', gain: 0.5 + 0.5 * e.energy, rate: shellPitch * clamp(0.22 / Math.max(0.05, e.size), 0.6, 1.35) * jitter(), pan, bright: sh.bright, dur: 0.06, delay: rand() * 0.01, variant: rand() });
          break;
        case 'ShellPeel':
          if (this.take('break')) out.push({ kind: 'peel', gain: 0.3 + 0.4 * e.energy, rate: jitter() * (0.8 + 0.5 * hard), pan, bright: sh.bright, dur: clamp(0.08 + e.size * 0.5, 0.08, 0.3), delay: 0, variant: rand() });
          break;
        case 'FragmentImpact': {
          if (!this.take('impact')) break;
          const onTable = e.surface === 1;
          // Small, hard, fast pieces ring high; landing on soft filler is a muted thud.
          const f = clamp(Math.sqrt(0.09 / Math.max(0.02, e.size)), 0.55, 1.8);
          out.push({
            kind: onTable ? 'tink' : 'thud', gain: Math.min(0.8, 0.12 + 0.6 * e.energy) * (onTable ? 1 : 0.7), rate: f * sh.pitch * jitter(), pan,
            bright: onTable ? sh.bright : 0.3, dur: onTable ? 0.05 + 0.1 * sh.ring : 0.04, delay: rand() * 0.012, variant: rand(),
          });
          break;
        }
        case 'Contact':
          if (this.take('soft')) out.push({ kind: e.surface === 2 ? 'tap' : 'puff', gain: 0.2 + 0.4 * e.energy, rate: (e.surface === 2 ? shellPitch : fl.pitch) * jitter(), pan, bright: e.surface === 2 ? sh.bright : 0.35, dur: 0.05, delay: 0, variant: rand() });
          break;
        case 'Compression':
          if (this.take('soft')) out.push({ kind: 'squish', gain: (0.15 + 0.45 * e.energy) * (0.4 + fl.wet), rate: fl.pitch * (1.1 - 0.3 * ctx.soft) * jitter(), pan, bright: 0.3 + 0.4 * fl.wet, dur: 0.12, delay: 0, variant: rand() });
          break;
        case 'StickyRelease':
          if (this.take('soft')) out.push({ kind: 'tack', gain: 0.25 + 0.5 * e.energy, rate: fl.pitch * jitter() * 1.2, pan, bright: 0.6, dur: 0.07, delay: 0, variant: rand() });
          break;
        case 'BubblePop':
          if (this.take('pop')) out.push({ kind: 'pop', gain: 0.15 + 0.45 * e.energy, rate: clamp(0.05 / Math.max(0.015, e.size), 0.5, 2.2) * jitter(), pan, bright: 0.7, dur: 0.03, delay: rand() * 0.015, variant: rand() });
          break;
        case 'Rebound':
          if (this.take('soft')) out.push({ kind: 'fwump', gain: 0.1 + 0.25 * e.energy, rate: fl.pitch, pan, bright: 0.2, dur: 0.25, delay: 0, variant: rand() });
          break;
        // Fillings. Sizes are volumes: a big sac or a big gush sounds lower.
        case 'SacBurst': {
          const ft = fillTone(ctx, e.mat), big = clamp(Math.cbrt(0.25 / Math.max(0.004, e.size)), 0.7, 1.8);
          // Never rationed: it happens once per sac.
          out.push({ kind: ctx.fillings?.[e.mat] === 'air' ? 'hiss' : 'burst', gain: (0.6 + 0.4 * e.energy) * ft.gain, rate: ft.pitch * big * jitter(), pan, bright: ft.bright, dur: 0.12 + ft.dur, delay: 0, variant: rand() });
          break;
        }
        case 'Spill': {
          if (!this.take('flow')) break;
          const ft = fillTone(ctx, e.mat), air = e.surface === 3 || ctx.fillings?.[e.mat] === 'air';
          out.push({ kind: air ? 'hiss' : ft.dry ? 'rattle' : 'ooze', gain: (0.12 + 0.5 * Math.sqrt(clamp(e.energy, 0, 1))) * ft.gain, rate: ft.pitch * jitter(), pan, bright: ft.bright, dur: ft.dur * (0.8 + rand() * 0.6), delay: rand() * 0.015, variant: rand() });
          break;
        }
        case 'FluidImpact': {
          if (!this.take('impact')) break;
          const ft = fillTone(ctx, e.mat);
          out.push({ kind: ft.dry ? 'rattle' : 'splat', gain: (0.1 + 0.6 * e.energy) * ft.gain, rate: ft.pitch * (e.surface === 1 ? 1.1 : 0.9) * jitter(), pan, bright: ft.bright, dur: ft.dur * 0.7, delay: rand() * 0.012, variant: rand() });
          break;
        }
        case 'CoreTear':
          if (this.take('soft')) out.push({ kind: 'rip', gain: 0.12 + 0.3 * e.energy, rate: fl.pitch * jitter(), pan, bright: 0.35, dur: 0.05, delay: rand() * 0.02, variant: rand() });
          break;
        default: break;
      }
    }
    if (out.length > BUDGET.perFrame) {
      out.sort((a, b) => b.gain - a.gain);
      this.stats.dropped += out.length - BUDGET.perFrame;
      out.length = BUDGET.perFrame;
    }
    for (const p of out) {
      p.gain = Number.isFinite(p.gain) ? clamp(p.gain, 0, 1) : 0;
      p.rate = Number.isFinite(p.rate) ? clamp(p.rate, 0.25, 4) : 1;
      p.pan = Number.isFinite(p.pan) ? clamp(p.pan, -1, 1) : 0;
    }
    this.stats.planned += out.length;
    return out;
  }
}

function fillTone(ctx: VoiceCtx, comp: number) { return FILLING_TONE[ctx.fillings?.[comp] ?? 'jam'] ?? FILLING_TONE.jam; }

export function clamp(v: number, a: number, b: number): number { return v < a ? a : v > b ? b : v; }
