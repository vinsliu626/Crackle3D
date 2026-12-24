// Physically modelled sound grains: pure DSP (no Web Audio), so the spectra are unit-tested.
//
// A brittle or fibrous thing coming apart does not make one sound, it makes a cascade of tiny ruptures: a main one,
// then smaller ones that thin out, with sizes spread by a power law ("crackling noise"). Every rupture is a short push
// that sets a small piece ringing; the piece is glued to a soft core, so the ring dies within a few cycles. What you
// hear as the material is how long the push lasts (thick and tough: long, dull; thin and hard: short, bright), where
// the pieces resonate and how much the core swallows. That is what is computed here. No oscillator ever sweeps or
// sustains: those are the whistles and "laser" sounds that make synthetic crunch sound fake.
import type { ShellVoice, FillerVoice, FillingVoice } from '../physics/materials';

export type Rand = () => number;

export interface FractureTone {
  /** Resonances of the broken pieces, Hz, and how sharply they ring (a few cycles at most). */
  lo: number; hi: number; q: number;
  /** Above this the soft core and the table swallow the sound, Hz. */
  cut: number;
  /** Level of the low thud of the whole toy giving way, 0..1. */
  body: number;
  /** How many small ruptures follow the main one (porous, crumbly materials: many). */
  crumb: number;
}
export const FRACTURE: Record<ShellVoice, FractureTone> = {
  sugar: { lo: 850, hi: 3900, q: 2.6, cut: 6000, body: 0.26, crumb: 1 },
  caramel: { lo: 950, hi: 4300, q: 3.4, cut: 6400, body: 0.26, crumb: 0.8 },
  glaze: { lo: 680, hi: 3000, q: 2.2, cut: 4800, body: 0.3, crumb: 0.9 },
  wax: { lo: 380, hi: 1500, q: 1.6, cut: 2600, body: 0.45, crumb: 0.5 },
  chocolate: { lo: 520, hi: 2200, q: 2.2, cut: 3600, body: 0.42, crumb: 0.55 },
  ice: { lo: 1050, hi: 4900, q: 4, cut: 7000, body: 0.24, crumb: 0.9 },
  plaster: { lo: 540, hi: 2400, q: 1.6, cut: 3900, body: 0.34, crumb: 1.5 },
  egg: { lo: 900, hi: 4100, q: 2, cut: 6000, body: 0.18, crumb: 1.3 },
  biscuit: { lo: 640, hi: 2900, q: 1.8, cut: 4500, body: 0.3, crumb: 1.6 },
  ceramic: { lo: 1100, hi: 5000, q: 4.6, cut: 7000, body: 0.26, crumb: 0.7 },
  crystal: { lo: 1200, hi: 5400, q: 5, cut: 7400, body: 0.2, crumb: 0.8 },
  flex: { lo: 280, hi: 1100, q: 1.5, cut: 1900, body: 0.45, crumb: 0.4 },
};

/** Wet and soft materials: bubble pitches, how fast a bubble rings out, and how much is plain wet smacking. */
export interface WetTone { lo: number; hi: number; damp: number; smack: number; cut: number }
const wet = (lo: number, hi: number, damp: number, smack: number, cut: number): WetTone => ({ lo, hi, damp, smack, cut });
export const WET: Record<FillingVoice | FillerVoice, WetTone> = {
  jam: wet(210, 820, 1.5, 0.7, 2100), honey: wet(120, 460, 2, 0.8, 1300), syrup: wet(260, 1050, 1.2, 0.55, 2400),
  milk: wet(420, 1700, 0.75, 0.4, 3200), cream: wet(150, 560, 2.4, 1, 1600), gel: wet(170, 640, 1.8, 0.75, 1800),
  grain: wet(300, 900, 2, 0.6, 2600), air: wet(200, 700, 2, 1, 2200), solid: wet(200, 760, 2, 0.7, 2000),
  foam: wet(140, 460, 2.8, 1, 1200), silicone: wet(170, 560, 2.4, 0.8, 1500), jelly: wet(200, 780, 1.6, 0.6, 2000),
  clay: wet(120, 400, 2.8, 1, 1100), beads: wet(260, 900, 2.4, 0.8, 2200), bubble: wet(260, 1000, 1.4, 0.6, 2300),
  clear: wet(200, 800, 1.5, 0.6, 2000), rubber: wet(150, 520, 2.4, 0.8, 1400), cotton: wet(120, 380, 3, 1, 1000),
  liquid: wet(260, 1200, 0.9, 0.4, 2600),
};

const lerpLog = (a: number, b: number, k: number) => a * Math.pow(b / a, k);
/** Power-law size: many small, few large (0..1]. */
const powerLaw = (rand: Rand, floor: number) => Math.min(1, floor / Math.pow(Math.max(1e-4, rand()), 0.75));

/**
 * One rupture: a push of `width` seconds with a rough edge, ringing a damped resonance. Added into `out` at `at`.
 * The push itself is also heard a little (`dry`), which gives the attack without a click.
 */
function rupture(out: Float32Array, sr: number, at: number, amp: number, freq: number, q: number, width: number, dry: number, rand: Rand): void {
  const n = Math.max(3, Math.round(width * sr)), start = Math.round(at * sr);
  const w = (2 * Math.PI * Math.min(freq, sr * 0.45)) / sr, alpha = Math.sin(w) / (2 * q), a0 = 1 + alpha;
  const b0 = alpha / a0, a1 = (-2 * Math.cos(w)) / a0, a2 = (1 - alpha) / a0;
  const len = Math.min(out.length - start, n + Math.ceil((q / (Math.PI * freq)) * 7 * sr));
  // A narrow band passes little of a short push: bring every rupture to a comparable level.
  const gain = amp * 2.2 * Math.sqrt(q) * Math.pow(freq / 1000, 0.4);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < len; i++) {
    // Push and let go: no net shove, so it does not boom.
    const x = i < n ? (0.6 * Math.sin((2 * Math.PI * i) / n) + 0.4 * Math.sin((Math.PI * i) / n)) * (0.5 + rand()) : 0;
    const y = b0 * x - b0 * x2 - a1 * y1 - a2 * y2;
    x2 = x1; x1 = x; y2 = y1; y1 = y;
    out[start + i] += gain * y + amp * dry * x;
  }
}

/** Two poles of low-pass and one of high-pass (rumble), a faded end, and the peak at `peak`. */
function finish(out: Float32Array, sr: number, cut: number, peak = 0.9, low = 120): Float32Array {
  const a = 1 - Math.exp((-2 * Math.PI * cut) / sr), h = 1 - Math.exp((-2 * Math.PI * low) / sr);
  let p = 0, q = 0, r = 0, m = 0;
  const fade = Math.min(out.length, Math.round(0.006 * sr));
  for (let i = 0; i < out.length; i++) {
    p += a * (out[i] - p); q += a * (p - q); r += h * (q - r);
    let v = q - r;
    if (i > out.length - fade) v *= (out.length - i) / fade;
    out[i] = v;
    const s = Math.abs(v); if (s > m) m = s;
  }
  if (m > 1e-9) for (let i = 0; i < out.length; i++) out[i] *= peak / m;
  return out;
}

/** Shell cracking. size 0: one snap; 1: a plate giving way in a run of crunches. */
export function crunch(sr: number, t: FractureTone, size: number, rand: Rand): Float32Array {
  const spread = 0.012 + 0.26 * size * size + 0.05 * size, dur = spread + 0.055 + 0.05 * size;
  const out = new Float32Array(Math.ceil(dur * sr));
  const n = Math.max(1, Math.round((1 + 34 * size) * (0.7 + 0.6 * rand()) * t.crumb));
  const piece = (k: number, amp: number, at: number) => {
    const f = lerpLog(t.lo, t.hi, k);
    // Bigger pieces are pushed longer; the edge of a small one lets go in a fraction of a millisecond.
    const width = 0.0018 * Math.pow(500 / f, 0.7) * (0.8 + 0.5 * rand());
    rupture(out, sr, at, amp, f, t.q * (0.8 + 0.4 * rand()), width, 0.25, rand);
    // The same plate also moves in a second, higher and faster dying way.
    rupture(out, sr, at, amp * 0.4, Math.min(f * (1.7 + 0.8 * rand()), t.cut * 1.3), t.q * 0.7, width * 0.6, 0, rand);
  };
  // The main rupture: a large piece, plus the thud of the toy it sits on.
  piece(0.25 + 0.5 * rand(), 1, 0.001);
  rupture(out, sr, 0.001, t.body * (0.6 + 0.8 * size), 150 + 90 * rand(), 1.3, 0.0045, 0, rand);
  let at = 0.001;
  for (let i = 0; i < n; i++) {
    // Aftershocks: gaps grow as the plate comes to rest, in little runs.
    const u = (i + rand()) / n;
    at = 0.002 + spread * Math.pow(u, 1.35) + (rand() - 0.5) * 0.006 * size;
    const late = 1 - 0.75 * u;
    piece(Math.pow(rand(), 0.65), powerLaw(rand, 0.09) * late * (0.55 + 0.45 * size), Math.max(0.0015, at));
  }
  return finish(out, sr, t.cut);
}

/**
 * Something being torn: fibres and glue letting go one after another. The gaps are irregular around `rate` per second,
 * the strands in front of the tear get longer so the pitch sinks slowly, and a soft drag runs under it.
 */
export function tear(sr: number, t: FractureTone, seconds: number, rate: number, rand: Rand): Float32Array {
  const out = new Float32Array(Math.ceil((seconds + 0.05) * sr));
  let at = 0.002, hold = 0.6;
  while (at < seconds) {
    const u = at / seconds, swell = Math.sin(Math.PI * Math.pow(Math.min(1, u * 0.92 + 0.08), 0.6));
    hold += ((rand() < 0.2 ? 1 : 0.35) - hold) * 0.35; // tears run and catch
    const f = lerpLog(t.lo, t.hi, 0.75 * rand()) * (1.05 - 0.35 * u);
    rupture(out, sr, at, powerLaw(rand, 0.16) * (0.15 + swell) * hold, f, Math.min(2.2, t.q * 0.7), 0.0011 * Math.pow(700 / f, 0.6), 0.3, rand);
    at += (0.25 - Math.log(Math.max(1e-3, rand())) * 0.75) / (rate * (0.55 + 0.9 * hold));
  }
  // Drag: rough low noise that follows the same swell.
  let lp = 0, wob = 0;
  const k = 1 - Math.exp((-2 * Math.PI * Math.min(900, t.hi * 0.4)) / sr);
  for (let i = 0; i < out.length; i++) {
    const u = Math.min(1, i / (seconds * sr));
    lp += k * (rand() * 2 - 1 - lp);
    if (i % 96 === 0) wob += (rand() - wob) * 0.12;
    out[i] += lp * 0.5 * Math.sin(Math.PI * Math.pow(u, 0.6)) * wob;
  }
  return finish(out, sr, t.cut * 0.8);
}

/** Wet filling: air pockets closing (each a short, fast dying bubble note) in smacking, sticky noise. */
export function squelch(sr: number, t: WetTone, seconds: number, rand: Rand): Float32Array {
  const out = new Float32Array(Math.ceil((seconds + 0.06) * sr));
  const n = Math.max(1, Math.round(2 + seconds * 26 * rand() + seconds * 14));
  for (let b = 0; b < n; b++) {
    const at = 0.002 + seconds * Math.pow(rand(), 1.4) * 0.9, f = lerpLog(t.lo, t.hi, Math.pow(rand(), 1.3));
    const amp = (0.25 + 0.75 * rand()) * Math.pow(t.lo / f, 0.35) * (1 - 0.6 * (at / seconds));
    // A bubble's ring dies within a few cycles in anything thicker than water, and its note rises a little.
    const tau = (2.4 / f) / t.damp, start = Math.round(at * sr), len = Math.min(out.length - start, Math.ceil(tau * 6 * sr)), att = 0.0012 * sr;
    let ph = 0;
    for (let i = 0; i < len; i++) {
      ph += (2 * Math.PI * f * (1 + 0.12 * Math.min(1, i / (tau * 4 * sr)))) / sr;
      out[start + i] += amp * Math.min(1, i / att) * Math.exp(-i / (tau * sr)) * Math.sin(ph);
    }
  }
  // Smacks: sticky surfaces pulling apart, a noise band that opens and shuts in irregular lips.
  let a = 0, c = 0, env = 0, goal = 0;
  const kh = 1 - Math.exp((-2 * Math.PI * t.cut * 0.75) / sr), kl = 1 - Math.exp((-2 * Math.PI * t.lo * 0.8) / sr);
  for (let i = 0; i < out.length; i++) {
    const u = i / (seconds * sr);
    if (i % 240 === 0) goal = rand() < 0.35 ? rand() : goal * 0.35;
    env += (goal - env) * (goal > env ? 0.012 : 0.003);
    a += kh * (rand() * 2 - 1 - a); c += kl * (a - c);
    out[i] += (a - c) * env * t.smack * 1.5 * Math.max(0, 1 - u) * Math.min(1, i / (0.004 * sr));
  }
  return finish(out, sr, t.cut, 0.9, 55);
}

/** A stretched skin giving way: a dull, wide pop with no pitch of its own, and the edge of the hole tearing open. */
export function skinPop(sr: number, t: WetTone, rand: Rand): Float32Array {
  const out = new Float32Array(Math.ceil(0.2 * sr));
  rupture(out, sr, 0.001, 1, 125 + 35 * rand(), 0.9, 0.006, 0, rand);
  rupture(out, sr, 0.001, 0.8, 330 + 120 * rand(), 0.9, 0.0028, 0.2, rand);
  rupture(out, sr, 0.0015, 0.45, 900 + 300 * rand(), 1, 0.0012, 0.2, rand);
  for (let i = 0, at = 0.004; i < 16; i++) { at += 0.0015 + 0.007 * rand() * (1 + i * 0.12); if (at > 0.13) break; rupture(out, sr, at, powerLaw(rand, 0.1) * (1 - at / 0.16), 380 + 900 * rand(), 1.4, 0.0011, 0.2, rand); }
  return finish(out, sr, Math.max(2200, t.cut * 1.2), 0.9, 45);
}

/** A loose chip landing: a short knock whose pitch is the chip's, on something soft (mat) or softer (filling). */
export function chip(sr: number, t: FractureTone, soft: boolean, rand: Rand): Float32Array {
  const out = new Float32Array(Math.ceil((soft ? 0.09 : 0.07) * sr));
  const f = soft ? 170 + 160 * rand() : lerpLog(t.lo * 1.3, t.hi * 0.95, rand());
  rupture(out, sr, 0.001, 1, f, soft ? 1.1 : t.q * 1.2, soft ? 0.004 : 0.0009, soft ? 0 : 0.3, rand);
  rupture(out, sr, 0.001, soft ? 0.25 : 0.55, soft ? 500 : 210 + 80 * rand(), 1.1, 0.003, 0, rand);
  // It rarely lands flat: an edge first, then the other.
  if (!soft) for (let i = 0, at = 0.001; i < 1 + rand() * 2.5; i++) { at += 0.005 + 0.013 * rand(); rupture(out, sr, at, 0.55 * rand(), f * (0.75 + 0.6 * rand()), t.q, 0.0008, 0.2, rand); }
  return finish(out, sr, soft ? 900 : t.cut, 0.9);
}

/** Thickness of what is poured or stirred, from water to dough, as a wet tone. */
export type Flow = 'thin' | 'mid' | 'thick';
export const FLOW: Record<Flow, WetTone> = { thin: wet(340, 1350, 0.85, 0.25, 2500), mid: wet(190, 720, 1.6, 0.55, 1700), thick: wet(110, 400, 2.6, 0.95, 1100) };

/** Pouring: the strand drags air under, pocket after pocket, in an uneven gurgle; thick stuff folds and slaps instead. */
export function pourGrain(sr: number, t: WetTone, seconds: number, rand: Rand): Float32Array { return squelch(sr, { ...t, smack: t.smack * 0.7 }, seconds, rand); }

/** A drop falling into the bowl: a small soft knock, then the one bubble it closes over. */
export function drip(sr: number, t: WetTone, rand: Rand): Float32Array {
  const out = new Float32Array(Math.ceil(0.16 * sr)), f = lerpLog(t.lo, t.hi, 0.45 + 0.3 * rand());
  rupture(out, sr, 0.001, 0.5, 260 + 90 * rand(), 0.9, 0.0035, 0, rand);
  rupture(out, sr, 0.018 + 0.014 * rand(), 1, f, 3.2 / t.damp + 1, 0.0016, 0, rand);
  if (rand() < 0.5) rupture(out, sr, 0.05 + 0.03 * rand(), 0.35, f * 1.25, 2.4 / t.damp + 0.8, 0.0012, 0, rand);
  return finish(out, sr, t.cut, 0.9, 60);
}

/** Something drawn over a surface: what it brushes with, how gritty that is, and where it is heard. */
export interface SwishTone { lo: number; hi: number; grit: number; rate: number; cut: number }
export type Swish = 'bristle' | 'spray' | 'powder' | 'blade' | 'cloth';
export const SWISH: Record<Swish, SwishTone> = {
  // Many fine hairs; a mist hitting the shell; dry dust between two faces; a knife through the core; a pad.
  bristle: { lo: 420, hi: 1900, grit: 0.35, rate: 260, cut: 2300 }, spray: { lo: 500, hi: 2400, grit: 0.22, rate: 420, cut: 2700 },
  powder: { lo: 650, hi: 2900, grit: 0.95, rate: 330, cut: 3300 }, blade: { lo: 300, hi: 1500, grit: 0.6, rate: 120, cut: 2100 }, cloth: { lo: 180, hi: 800, grit: 0.12, rate: 60, cut: 1100 },
};
/** Band noise whose loudness wavers with the hand, with the fine catches of hairs, dust or fibres in it. */
export function swish(sr: number, t: SwishTone, seconds: number, rand: Rand): Float32Array {
  const out = new Float32Array(Math.ceil((seconds + 0.02) * sr));
  const kh = 1 - Math.exp((-2 * Math.PI * t.hi) / sr), kl = 1 - Math.exp((-2 * Math.PI * t.lo) / sr);
  let a = 0, b = 0, env = 0.5, goal = 0.7;
  const bow = (u: number) => Math.sin(Math.PI * Math.min(1, Math.max(0, u)) ** 0.8);
  for (let i = 0; i < out.length; i++) {
    if (i % 512 === 0) goal = 0.35 + 0.65 * rand();
    env += (goal - env) * 0.0022;
    a += kh * (rand() * 2 - 1 - a); b += kl * (a - b);
    out[i] = (a - b) * env * bow(i / (seconds * sr)) * (1 - 0.5 * t.grit);
  }
  for (let at = 0.004; at < seconds; at += (0.2 - Math.log(Math.max(1e-3, rand())) * 0.8) / t.rate) {
    const f = lerpLog(t.lo * 1.4, t.hi * 1.2, rand());
    rupture(out, sr, at, t.grit * powerLaw(rand, 0.14) * bow(at / seconds) * 0.9, f, 1.2, 0.0009 * Math.pow(900 / f, 0.5), 0.2, rand);
  }
  return finish(out, sr, t.cut, 0.9, Math.min(220, t.lo * 0.6));
}

/** A half of the mold letting go: skin peeling off in a rush, then the suck and smack of air filling the gap. */
export function demoldPop(sr: number, t: WetTone, rand: Rand): Float32Array {
  const out = new Float32Array(Math.ceil(0.34 * sr)), peel = 0.09 + 0.05 * rand();
  for (let at = 0.002; at < peel; at += 0.002 + 0.008 * rand() * (1 - at / peel)) rupture(out, sr, at, 0.12 + 0.3 * (at / peel) * rand(), 260 + 700 * rand(), 1.3, 0.0014, 0.1, rand);
  rupture(out, sr, peel, 1, 95 + 25 * rand(), 0.9, 0.008, 0, rand);
  rupture(out, sr, peel, 0.7, 240 + 80 * rand(), 1, 0.0035, 0.1, rand);
  const s = squelch(sr, t, 0.13, rand), o = Math.round((peel + 0.01) * sr);
  for (let i = 0; i < s.length && o + i < out.length; i++) out[o + i] += 0.12 * s[i];
  return finish(out, sr, Math.max(1500, t.cut), 0.9, 45);
}

/** Strength of a sound in bands and its centre of gravity (tests, the sound check tool). */
export function spectrum(x: Float32Array, sr: number): { centroid: number; share: (lo: number, hi: number) => number; tonality: number } {
  let n = 256; while (n < x.length && n < 32768) n *= 2;
  const re = new Float64Array(n), im = new Float64Array(n);
  for (let i = 0; i < Math.min(n, x.length); i++) re[i] = x[i];
  for (let i = 1, j = 0; i < n; i++) { let b = n >> 1; for (; j & b; b >>= 1) j ^= b; j ^= b; if (i < j) { const a = re[i]; re[i] = re[j]; re[j] = a; } }
  for (let l = 2; l <= n; l <<= 1) for (let i = 0; i < n; i += l) for (let k = 0; k < l / 2; k++) {
    const w = (-2 * Math.PI * k) / l, c = Math.cos(w), s = Math.sin(w), p = i + k, q = p + l / 2;
    const tr = re[q] * c - im[q] * s, ti = re[q] * s + im[q] * c;
    re[q] = re[p] - tr; im[q] = im[p] - ti; re[p] += tr; im[p] += ti;
  }
  const P = new Float64Array(n / 2); let sum = 0, num = 0, top = 0;
  for (let i = 1; i < n / 2; i++) { P[i] = re[i] * re[i] + im[i] * im[i]; sum += P[i]; num += (P[i] * i * sr) / n; }
  // Tonality: the strongest 40 Hz wide line against everything (a whistle is near 1, a crunch far below).
  const w = Math.max(1, Math.round((40 * n) / sr));
  for (let i = 1; i + w < n / 2; i += Math.max(1, w >> 1)) { let s = 0; for (let k = 0; k < w; k++) s += P[i + k]; top = Math.max(top, s); }
  return { centroid: num / sum, tonality: top / sum, share: (lo, hi) => { let s = 0; for (let i = 1; i < n / 2; i++) { const f = (i * sr) / n; if (f >= lo && f < hi) s += P[i]; } return s / sum; } };
}
