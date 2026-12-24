// Turns physics events into voice plans. Pure logic (no Web Audio), so it is unit-tested.
// Every plan parameter comes from the event (energy, size, speed, surface, position) and the
// materials of the current toy; nothing is triggered by timers or animation.
import type { PhysEvent } from '../physics/events';
import type { ShellVoice, FillerVoice, FillingVoice } from '../physics/materials';
import { DECOR, type DecorVoice } from '../game/decorkinds';
import { DECOR_KINDS } from '../game/recipe';
export type { ShellVoice, FillerVoice };
/** What a voice belongs to: each has its own volume. */
export type Channel = 'crunch' | 'soft' | 'fill' | 'tool' | 'craft' | 'room';
export type VoiceKind = 'crack' | 'crackle' | 'break' | 'peel' | 'tink' | 'thud' | 'tap' | 'puff' | 'pop' | 'tack' | 'squish' | 'fwump'
  // Fillings: a sac giving way, filling pushed out, drops landing, dry pieces, escaping air, the core tearing.
  | 'burst' | 'ooze' | 'splat' | 'rattle' | 'hiss' | 'rip'
  // Tools and decorations: a blade, a point, scraping, dust, something loose landing or coming unstuck, a mold opening.
  | 'slice' | 'stab' | 'scrape' | 'dust' | 'knock' | 'unstick' | 'demold';
export const CHANNEL: Record<VoiceKind, Channel> = {
  crack: 'crunch', crackle: 'crunch', break: 'crunch', peel: 'crunch', tink: 'crunch', thud: 'crunch', dust: 'crunch',
  puff: 'soft', pop: 'soft', tack: 'soft', squish: 'soft', fwump: 'soft', rip: 'soft',
  burst: 'fill', ooze: 'fill', splat: 'fill', rattle: 'fill', hiss: 'fill',
  tap: 'tool', slice: 'tool', stab: 'tool', scrape: 'tool', knock: 'tool', unstick: 'tool', demold: 'craft',
};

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
  variant: number;  // 0..1, picks a grain
  /** Material that sounds: the shell layer or filling the event came from (default: the outermost layer / first filling). */
  voice?: ShellVoice | FillingVoice;
  /** Surface the tool worked on (2 = shell) and what a decoration is made of. */
  surface?: number; decor?: DecorVoice;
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
export const BUDGET = { crack: 18, break: 8, impact: 14, pop: 12, soft: 14, flow: 10, tool: 12, perFrame: 6 };

/**
 * Lets a voice through when the last one of its kind has had room to be heard, or when it is clearly louder than what
 * is still ringing (the ear would not hear a quieter one anyway). The gaps are irregular, so a storm of events never
 * turns into a buzz at the physics rate.
 */
class Gate {
  private next = -1; private level = 0; private at = 0;
  open(time: number, gain: number, gap: number): boolean {
    if (time < this.at) { this.next = -1; this.level = 0; } // a new toy: its clock starts again
    // Not only the fading ring counts but also how loud it was: events of one strength wait for the irregular gap.
    const ringing = this.level * Math.max(0.7, Math.exp(-(time - this.at) / 0.09));
    if (time < this.next && gain < ringing * 1.7 + 0.02) return false;
    this.next = time + gap; this.level = gain; this.at = time;
    return true;
  }
}

type Cat = 'crack' | 'break' | 'impact' | 'pop' | 'soft' | 'flow' | 'tool';

export class Director {
  private tokens: Record<Cat, number> = { crack: BUDGET.crack, break: BUDGET.break, impact: BUDGET.impact, pop: BUDGET.pop, soft: BUDGET.soft, flow: BUDGET.flow, tool: BUDGET.tool };
  private last = 0;
  private readonly crackGate = new Gate(); private readonly breakGate = new Gate(); private readonly impactGate = new Gate(); private readonly flowGate = new Gate(); private readonly toolGate = new Gate(); private readonly dustGate = new Gate(); private readonly decorGate = new Gate();
  /** Cracks that have not been heard yet: their energy goes into the next crack voice instead of being lost. */
  private readonly pool = { e: 0, n: 0 };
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
    const layerOf = (e: PhysEvent) => (e.surface === 2 && (ctx.layers?.[e.mat] ?? ctx.layers?.[e.mat % 4])) || outer;
    const toneOf = (L: LayerVoice) => SHELL_TONE[L.shell] ?? SHELL_TONE.sugar;
    const pitchOf = (L: LayerVoice) => toneOf(L).pitch * (0.85 + 0.3 * L.hardness) * (1.15 - 0.3 * L.thickness);
    let sh = toneOf(outer), shellPitch = pitchOf(outer), thick = outer.thickness, hard = outer.hardness, vo: ShellVoice = outer.shell;
    const use = (e: PhysEvent) => { const L = layerOf(e); sh = toneOf(L); shellPitch = pitchOf(L); thick = L.thickness; hard = L.hardness; vo = L.shell; };
    const jitter = () => 0.92 + rand() * 0.16;
    // Cracks of one frame: the strongest few play alone, the rest become one cluster voice.
    const cracks: PhysEvent[] = [];
    for (let i = 0; i < count; i++) { const e = events[i]; if (e.type === 'CrackStart' || e.type === 'CrackPropagation') cracks.push(e); }
    if (cracks.length) {
      cracks.sort((a, b) => b.energy - a.energy);
      const e = cracks[0], P = this.pool;
      use(e);
      for (const c of cracks) { P.e += (c.type === 'CrackStart' ? 1 : 0.6) * (Number.isFinite(c.energy) ? c.energy : 0); P.n++; }
      // One voice per moment, as loud and as long as everything that broke since the last one: a lone crack is a
      // small dry snap, a plate giving way is a run of crunches.
      const run = P.n >= 5 || P.e > 0.7;
      const gain = Math.min(0.85, (0.06 + 0.5 * Math.pow(P.e, 0.65)) * sh.gain);
      const gap = run ? 0.08 + 0.17 * rand() * rand() + 0.02 * Math.min(4, P.e) : 0.03 + 0.09 * rand() * rand();
      if (this.crackGate.open(time, gain, gap) && this.take('crack')) {
        out.push({
          kind: run ? 'crackle' : 'crack', voice: vo, gain, rate: shellPitch * jitter() * (run ? 0.94 : 1.04), pan: panOf(e.x, e.y, e.z),
          bright: clamp(sh.bright * (0.7 + 0.5 * Math.sqrt(P.e)), 0, 1), dur: run ? 0.12 : 0.02 + 0.03 * thick, delay: rand() * 0.012, variant: rand(),
        });
        this.stats.coalesced += P.n - 1;
        P.e = 0; P.n = 0;
      }
    }
    // What stayed unheard fades: a crack from half a second ago does not make the next one louder.
    this.pool.e *= Math.exp(-dt / 0.15);
    if (this.pool.e < 0.004) { this.pool.e = 0; this.pool.n = 0; }
    // Chips landing in one frame: only the loudest is worth a voice.
    let hit = -1;
    for (let i = 0; i < count; i++) if (events[i].type === 'FragmentImpact' && (hit < 0 || loudness(events[i]) > loudness(events[hit]))) hit = i;
    for (let i = 0; i < count; i++) {
      const e = events[i];
      const pan = panOf(e.x, e.y, e.z);
      use(e);
      switch (e.type) {
        case 'ShellBreak':
          if (this.breakGate.open(time, 0.4 + 0.5 * e.energy, 0.09 + 0.08 * rand()) && this.take('break')) out.push({ kind: 'break', voice: vo, gain: (0.4 + 0.5 * e.energy) * sh.gain, rate: shellPitch * clamp(Math.sqrt(0.22 / Math.max(0.05, e.size)), 0.72, 1.25) * jitter(), pan, bright: sh.bright, dur: 0.3, delay: rand() * 0.01, variant: rand() });
          break;
        case 'ShellPeel':
          // Lifting off the sticky core: a short tear.
          if (this.breakGate.open(time, 0.16 + 0.3 * e.energy, 0.1 + 0.12 * rand()) && this.take('break')) out.push({ kind: 'peel', voice: vo, gain: 0.16 + 0.3 * e.energy, rate: jitter() * (0.85 + 0.3 * hard), pan, bright: sh.bright, dur: clamp(0.1 + e.size * 0.6, 0.1, 0.35), delay: 0, variant: rand() });
          break;
        case 'FragmentImpact': {
          if (i !== hit) { this.stats.coalesced++; break; }
          const onTable = e.surface === 1, gain = loudness(e) * (onTable ? 1 : 0.8);
          if (!this.impactGate.open(time, gain, 0.03 + 0.09 * rand()) || !this.take('impact')) break;
          // Small, hard, fast pieces knock high; landing on soft filler is a muted thud.
          const f = clamp(Math.sqrt(0.13 / Math.max(0.02, e.size)), 0.65, 1.4);
          out.push({
            kind: onTable ? 'tink' : 'thud', voice: vo, gain, rate: f * jitter(), pan,
            // A harder hit is a shorter push: brighter.
            bright: onTable ? clamp(sh.bright * (0.45 + 0.55 * e.energy), 0, 1) : 0.3, dur: 0.05, delay: rand() * 0.012, variant: rand(),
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
          out.push({ kind: ctx.fillings?.[e.mat] === 'air' ? 'hiss' : 'burst', voice: ctx.fillings?.[e.mat] ?? 'jam', gain: (0.6 + 0.4 * e.energy) * ft.gain, rate: ft.pitch * big * jitter(), pan, bright: ft.bright, dur: 0.12 + ft.dur, delay: 0, variant: rand() });
          break;
        }
        case 'Spill': {
          if (!this.flowGate.open(time, 0.1 + 0.4 * Math.sqrt(clamp(e.energy, 0, 1)), 0.08 + 0.14 * rand()) || !this.take('flow')) break;
          const ft = fillTone(ctx, e.mat), air = e.surface === 3 || ctx.fillings?.[e.mat] === 'air';
          out.push({ kind: air ? 'hiss' : ft.dry ? 'rattle' : 'ooze', voice: ctx.fillings?.[e.mat] ?? 'jam', gain: (0.12 + 0.5 * Math.sqrt(clamp(e.energy, 0, 1))) * ft.gain, rate: ft.pitch * jitter(), pan, bright: ft.bright, dur: ft.dur * (0.8 + rand() * 0.6), delay: rand() * 0.015, variant: rand() });
          break;
        }
        case 'FluidImpact': {
          const ft = fillTone(ctx, e.mat);
          if (!this.impactGate.open(time, (0.08 + 0.5 * e.energy) * ft.gain, 0.04 + 0.1 * rand()) || !this.take('impact')) break;
          out.push({ kind: ft.dry ? 'rattle' : 'splat', voice: ctx.fillings?.[e.mat] ?? 'jam', gain: (0.08 + 0.5 * e.energy) * ft.gain, rate: ft.pitch * (e.surface === 1 ? 1.1 : 0.9) * jitter(), pan, bright: ft.bright, dur: ft.dur * 0.7, delay: rand() * 0.012, variant: rand() });
          break;
        }
        case 'CoreTear':
          if (this.take('soft')) out.push({ kind: 'rip', gain: 0.18 + 0.4 * e.energy, rate: jitter(), pan, bright: 0.35, dur: 0.2, delay: rand() * 0.03, variant: rand() });
          break;
        // Tools. On a shell the cracks speak for themselves; what is added is the tool's own rub, dull and close.
        case 'Cut': {
          const gain = 0.1 + 0.34 * e.energy;
          if (this.toolGate.open(time, gain, 0.07 + 0.09 * rand()) && this.take('tool')) out.push({ kind: 'slice', surface: e.surface, voice: e.surface === 2 ? vo : undefined, gain, rate: (e.surface === 2 ? 0.8 + 0.25 * hard : 0.75 + 0.25 * fl.pitch) * jitter(), pan, bright: 0.3 + 0.3 * clamp(e.speed / 4, 0, 1), dur: 0, delay: 0, variant: rand() });
          break;
        }
        case 'Pierce':
          if (this.take('tool')) out.push({ kind: 'stab', surface: e.surface, voice: e.surface === 2 ? vo : undefined, gain: 0.2 + 0.4 * e.energy, rate: (e.surface === 2 ? shellPitch : fl.pitch) * jitter(), pan, bright: 0.4, dur: 0, delay: 0, variant: rand() });
          break;
        case 'Scrape': {
          const gain = (0.08 + 0.32 * e.energy) * (0.5 + 0.5 * clamp(e.speed / 3, 0, 1));
          if (this.toolGate.open(time, gain, 0.08 + 0.12 * rand()) && this.take('tool')) out.push({ kind: 'scrape', surface: e.surface, voice: e.surface === 2 ? vo : undefined, gain, rate: (0.75 + 0.3 * clamp(e.speed / 5, 0, 1)) * (e.surface === 2 ? 0.85 + 0.3 * hard : fl.pitch) * jitter(), pan, bright: e.surface === 2 ? sh.bright * 0.6 : 0.25, dur: 0, delay: rand() * 0.02, variant: rand() });
          break;
        }
        case 'Powder': {
          const gain = 0.05 + 0.2 * e.energy;
          if (this.dustGate.open(time, gain, 0.1 + 0.14 * rand()) && this.take('soft')) out.push({ kind: 'dust', voice: vo, gain, rate: (0.85 + 0.2 * hard) * jitter(), pan, bright: 0.4, dur: 0, delay: 0.01 + rand() * 0.03, variant: rand() });
          break;
        }
        case 'DecorImpact': {
          const d = DECOR[DECOR_KINDS[e.mat]], gain = clamp((0.05 + 0.5 * e.energy) * (0.5 + 0.5 * d.mass), 0, 0.5);
          if (this.decorGate.open(time, gain, 0.03 + 0.07 * rand()) && this.take('impact')) out.push({ kind: 'knock', decor: d.voice, surface: e.surface, gain, rate: clamp(Math.sqrt(0.1 / Math.max(0.02, e.size)), 0.7, 1.5) * jitter(), pan, bright: e.surface === 1 ? 0.5 : 0.3, dur: 0, delay: rand() * 0.01, variant: rand() });
          break;
        }
        case 'DecorDetach':
          if (this.take('tool')) out.push({ kind: 'unstick', decor: DECOR[DECOR_KINDS[e.mat]].voice, gain: 0.16 + 0.3 * e.energy, rate: jitter(), pan, bright: 0.35, dur: 0, delay: 0, variant: rand() });
          break;
        case 'Demold':
          // Twice a toy, never rationed.
          out.push({ kind: 'demold', gain: 0.45 + 0.4 * e.energy, rate: (1.15 - 0.3 * ctx.soft) * jitter(), pan, bright: 0.3 + 0.3 * fl.wet, dur: 0, delay: 0, variant: rand() });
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

/** A chip's knock: harder and bigger is louder (a flake weighs next to nothing). */
function loudness(e: PhysEvent): number { return clamp((0.05 + 0.42 * e.energy * e.energy) * clamp(e.size / 0.17, 0.35, 1.3), 0, 0.6) || 0; }

export function clamp(v: number, a: number, b: number): number { return v < a ? a : v > b ? b : v; }
