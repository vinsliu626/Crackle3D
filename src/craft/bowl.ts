// The mixing bowl: a small fluid simulation seen from above. Materials and pigments are carried by the flow the
// stirring stick makes, so what comes out (ratios, colour, streaks that were not stirred in, air that was beaten in)
// is what was really done. Pure and unit-tested; it is not part of World (nothing solid yet) and runs on the main
// thread, well under a millisecond a step.
import { FILLERS, hexRGB, type BlendPart, type FillerType } from '../physics/materials';
import { toHex, type RGB } from '../game/pigment';

/** Cells across the bowl. */
export const N = 64;
const H = 2 / N, R = 0.96;
/** Cells across for the colours: they need a finer grid than the flow, or the threads the stick draws are lost. */
export const CN = 2 * N;
const HC = 2 / CN;
/** What the raw materials look like before any colour goes in. */
export const RAW: Record<FillerType, string> = {
  foam: '#fff0d8', silicone: '#f7f4f0', jelly: '#fbf3e2', clay: '#efe3d6', gel: '#e6f3f0', beads: '#fffdf6', bubble: '#eef7fb', cream: '#fffaf0', clear: '#eef6f6',
  fastfoam: '#fff6e0', densefoam: '#f6e6cc', crystal: '#eef2fb', rubber: '#e9e2dc', cotton: '#fffdf8', air: '#f2f7fb', liquid: '#e6f2f8',
};

/** How thick a material is while it can still be stirred (units² / s): runny 0.004, honey ~0.1, dough 0.5. */
export function mixViscosity(t: FillerType): number {
  const f = FILLERS[t];
  if (f.fluid) return 0.004;
  return Math.min(0.5, Math.max(0.01, 0.075 * Math.pow(f.mu / 1200, 0.6) * (1 + 1.6 * f.stick)));
}

const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const srgb = (c: number) => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);
/** Absorption over scattering of a paint, per channel (as in pigment.ts). */
const ks = (hex: string): RGB => hexRGB(hex).map((c) => { const r = Math.min(0.99, Math.max(0.03, lin(c))); return ((1 - r) ** 2) / (2 * r); }) as RGB;
const LUT = Float32Array.from({ length: 2049 }, (_, i) => srgb(i / 2048));
const shade = (k: number) => { const r = Math.min(1, Math.max(0, 1 + k - Math.sqrt(k * k + 2 * k))) * 2048, i = Math.min(2047, r | 0); return LUT[i] + (LUT[i + 1] - LUT[i]) * (r - i); };

/** How much of the folding the colours feel (1: as much as the materials). */
const FOLD_C = 1;

export interface Batch {
  type: FillerType; blend: BlendPart[];
  color: string; color2: string; swirl: number;
  /** Air beaten in, 0..1. */
  bubbles: number;
}

export class Bowl {
  /** What went in: amounts in mold-fulls. */
  readonly parts: { type: FillerType; amount: number; f: Float32Array }[] = [];
  readonly u = new Float32Array(N * N); readonly v = new Float32Array(N * N);
  private readonly u1 = new Float32Array(N * N); private readonly v1 = new Float32Array(N * N);
  /** Pressure of the flow: the mix stands higher where it is pushed together. */
  readonly pressure = new Float32Array(N * N); private readonly div = new Float32Array(N * N); private readonly tmp = new Float32Array(N * N);
  /** Pigment: absorption/scattering sums and total paint weight per cell. */
  private readonly K = [new Float32Array(CN * CN), new Float32Array(CN * CN), new Float32Array(CN * CN)];
  private readonly W = new Float32Array(CN * CN); private readonly tmpC = new Float32Array(CN * CN);
  private readonly maskC = new Uint8Array(CN * CN); private readonly cellsC: number[] = [];
  /** Totals of those over the bowl: pouring and dyeing change them, the flow must not. */
  private sumK: RGB = [0, 0, 0]; private sumW = 0;
  readonly mask = new Uint8Array(N * N); private readonly cells: number[] = [];
  /** The stick: where it is, how fast it goes, whether it is in. */
  readonly rod = { x: 0, y: 0, vx: 0, vy: 0, in: false };
  private aim = { x: 0, y: 0 };
  air = 0;
  /** Counts everything that changes what is in the bowl or how it lies. */
  version = 0;

  constructor() {
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) if (Math.hypot((i + 0.5) * H - 1, (j + 0.5) * H - 1) < R) { this.mask[j * N + i] = 1; this.cells.push(j * N + i); }
    for (let j = 0; j < CN; j++) for (let i = 0; i < CN; i++) if (Math.hypot((i + 0.5) * HC - 1, (j + 0.5) * HC - 1) < R) { this.maskC[j * CN + i] = 1; this.cellsC.push(j * CN + i); }
  }

  get amount(): number { return this.parts.reduce((a, q) => a + q.amount, 0); }
  /** Thickness of the mix as it is: components by volume, as in resolveCore (geometric). */
  get viscosity(): number {
    const A = this.amount;
    return A > 0 ? Math.exp(this.parts.reduce((a, q) => a + (q.amount / A) * Math.log(mixViscosity(q.type)), 0)) : 0.01;
  }

  empty(): void {
    this.parts.length = 0; this.air = 0; this.sumK = [0, 0, 0]; this.sumW = 0;
    for (const a of [this.u, this.v, this.W, ...this.K]) a.fill(0);
    this.rod.in = false; this.version++;
  }

  /** Pours some out: what stays is the same mix. */
  take(dV: number): void { const A = this.amount, k = A > 0 ? Math.max(0, A - dV) / A : 0; if (k < 0.02) { this.empty(); return; } for (const q of this.parts) q.amount *= k; this.version++; }

  /** Puts a finished mix in: even, but for the streaks a half-stirred one shows. */
  set(parts: { type: FillerType; amount: number }[], color: string, color2: string, swirl: number): void {
    this.empty();
    const A = parts.reduce((a, q) => a + q.amount, 0), a = ks(color), b = ks(color2);
    for (const q of parts) if (q.amount > 0) this.parts.push({ type: q.type, amount: q.amount, f: new Float32Array(N * N) });
    for (const c of this.cells) for (const q of this.parts) q.f[c] = q.amount / A;
    for (const c of this.cellsC) {
      const x = ((c % CN) + 0.5) * HC - 1, y = (Math.floor(c / CN) + 0.5) * HC - 1, s = swirl * Math.max(0, Math.sin(9 * Math.hypot(x, y) + 2 * Math.atan2(y, x)) - 0.25);
      this.W[c] = 1;
      for (let i = 0; i < 3; i++) this.K[i][c] = a[i] + (b[i] - a[i]) * Math.min(1, s);
    }
    this.countColor();
  }

  /** Pours `dV` mold-fulls of a material in at (x, y): it takes its room and pushes the rest aside. */
  pour(type: FillerType, x: number, y: number, dV: number, color = RAW[type]): void {
    if (dV <= 0) return;
    let q = this.parts.find((o) => o.type === type);
    if (!q) this.parts.push(q = { type, amount: 0, f: new Float32Array(N * N) });
    const had = this.amount;
    q.amount += dV;
    this.version++;
    const k0 = ks(color), M = this.cells.length;
    if (had <= 1e-6) { for (const c of this.cells) q.f[c] = 1; for (const c of this.cellsC) { this.W[c] = 1; for (let i = 0; i < 3; i++) this.K[i][c] = k0[i]; } this.countColor(); return; }
    // Its share of the whole must come out right; where it already fills the cells there is no more room, so the pool widens.
    let have = 0;
    for (const c of this.cells) have += q.f[c];
    const want = (q.amount / (had + dV)) * M - have;
    let s = 0.16, A = 2, r = s, w: [number, number][] = [];
    for (let g = 0; g < 14 && A > 0.98; g++, s *= 1.3) {
      let sum = 0; w = []; r = s;
      for (const c of this.cells) { const d = this.dist(c, x, y) / s; if (d < 1) { const e = (1 - d * d) ** 2; w.push([c, e]); sum += e * (1 - q.f[c]); } }
      A = sum > 0 ? want / sum : 2;
    }
    for (const [c, e] of w) {
      const a = Math.min(1, A * e);
      for (const o of this.parts) o.f[c] *= 1 - a;
      q.f[c] += a;
    }
    for (const c of this.cellsC) {
      const d = this.distC(c, x, y) / r;
      if (d >= 1) continue;
      const a = Math.min(1, A * (1 - d * d) ** 2);
      this.W[c] = this.W[c] * (1 - a) + a;
      for (let i = 0; i < 3; i++) this.K[i][c] = this.K[i][c] * (1 - a) + k0[i] * a;
    }
    this.settleParts(); this.countColor();
  }

  /** A drop of pigment: `a` is its share of a full bowl. */
  dye(color: string, x: number, y: number, a = 0.012): void {
    if (this.amount <= 0) return;
    const k = ks(color), M = this.cellsC.length, share = (a * M) / Math.max(0.2, this.amount);
    let sum = 0;
    const w: [number, number][] = [];
    for (const c of this.cellsC) { const d = this.distC(c, x, y) / 0.13; if (d < 1) { const e = Math.min(1, 3 * (1 - d * d)); w.push([c, e]); sum += e; } }
    if (!sum) return;
    for (const [c, e] of w) { const q = (share * e) / sum; this.W[c] += q; for (let i = 0; i < 3; i++) this.K[i][c] += q * k[i]; }
    this.version++;
    this.countColor();
  }

  /** The stick goes in at, or towards, a place. */
  stir(x: number, y: number): void {
    const l = Math.hypot(x, y), m = Math.min(1, (R - 0.1) / Math.max(1e-6, l));
    this.aim = { x: x * m, y: y * m };
    if (!this.rod.in) { this.rod.x = this.aim.x; this.rod.y = this.aim.y; this.rod.vx = this.rod.vy = 0; this.rod.in = true; }
  }
  lift(): void { this.rod.in = false; this.rod.vx = this.rod.vy = 0; }

  step(dt: number): void {
    const rod = this.rod, nu = this.viscosity;
    if (this.amount <= 0) return;
    if (rod.in) {
      // The hand pulls the stick; the thicker the mix, the slower it follows.
      const top = 5 / (1 + 9 * nu), k = 14;
      let vx = (this.aim.x - rod.x) * k, vy = (this.aim.y - rod.y) * k;
      const s = Math.hypot(vx, vy);
      if (s > top) { vx *= top / s; vy *= top / s; }
      rod.vx = vx; rod.vy = vy; rod.x += vx * dt; rod.y += vy * dt;
      for (const c of this.cells) { const d = this.dist(c, rod.x, rod.y) / 0.19; if (d < 1) { const e = Math.min(1, 1.6 * (1 - d * d)); this.u[c] += (vx - this.u[c]) * e; this.v[c] += (vy - this.v[c]) * e; } }
      // Beating it fast takes air in; a thick mix holds on to it.
      const fast = Math.max(0, Math.hypot(vx, vy) - 2.2);
      if (fast > 0) this.air = Math.min(1, this.air + fast * 0.2 * dt * (0.5 + 3 * nu));
    }
    this.air *= Math.exp(-dt * 0.012 / (0.1 + nu));
    let live = rod.in;
    if (!live) { let m = 0; for (const c of this.cells) m = Math.max(m, Math.abs(this.u[c]), Math.abs(this.v[c])); live = m > 0.004; }
    if (!live) { if (this.pressure.some((q) => q !== 0)) { this.u.fill(0); this.v.fill(0); this.pressure.fill(0); this.version++; } return; }
    this.version++;
    this.spread(this.u, nu * dt); this.spread(this.v, nu * dt);
    // The bottom of the bowl holds the layer back.
    const drag = Math.exp(-dt * (0.5 + 5 * nu));
    for (const c of this.cells) { this.u[c] *= drag; this.v[c] *= drag; }
    this.project();
    this.u1.set(this.u); this.v1.set(this.v);
    this.trace(dt);
    this.carry(this.u); this.carry(this.v);
    this.shear(dt);
    if (this.parts.length > 1) for (const q of this.parts) { this.carry(q.f); this.fold(q.f); }
    this.traceC(dt);
    for (const a of [this.W, ...this.K]) { this.carryC(a); this.foldC(a, 2, 0.2); this.foldC(a, 1, 0.125); }
    this.settleParts(); this.settleColor();
  }

  /** sRGB of a colour cell (grid CN), 0..1. */
  colorAt(c: number, out: number[] | Float32Array): void { const w = this.W[c] || 1; for (let i = 0; i < 3; i++) out[i] = shade(Math.max(0, this.K[i][c] / w)); }

  /** How well it is mixed, 0..1: the spread of every component against fully separate ones (Danckwerts), and of colour. */
  evenness(): { material: number; color: number } {
    const M = this.cells.length, A = this.amount;
    let va = 0, vm = 0;
    for (const q of this.parts) {
      const c = q.amount / A;
      let s = 0;
      for (const i of this.cells) s += (q.f[i] - c) ** 2;
      va += s / M; vm += c * (1 - c);
    }
    const { rms } = this.spreadOfColor();
    return { material: vm < 1e-6 ? 1 : 1 - Math.min(1, Math.sqrt(va / vm)), color: Math.exp(-((rms / 0.1) ** 1.3)) };
  }

  /** What the bowl makes. */
  batch(): Batch | null {
    const A = this.amount;
    if (A <= 0) return null;
    const by = [...this.parts].sort((a, b) => b.amount - a.amount), { mean, far, rms } = this.spreadOfColor();
    return {
      type: by[0].type, blend: by.slice(1, 4).filter((q) => q.amount / A > 0.01).map((q) => ({ type: q.type, ratio: q.amount / A })),
      color: toHex(mean), color2: rms > 0.012 ? toHex(far) : toHex(mean), swirl: Math.min(1, Math.max(0, (rms - 0.012) / 0.16)), bubbles: this.air,
    };
  }

  private spreadOfColor(): { mean: RGB; far: RGB; rms: number } {
    const M = this.cellsC.length, o = [0, 0, 0], sum = [0, 0, 0], mean: RGB = [0, 0, 0];
    let w = 0;
    for (const c of this.cellsC) { w += this.W[c]; for (let i = 0; i < 3; i++) sum[i] += this.K[i][c]; }
    for (let i = 0; i < 3; i++) mean[i] = shade(Math.max(0, sum[i] / Math.max(1e-6, w)));
    let s = 0;
    const d = new Float32Array(M), far: RGB = [0, 0, 0];
    this.cellsC.forEach((c, k) => { this.colorAt(c, o); const e = Math.hypot(o[0] - mean[0], o[1] - mean[1], o[2] - mean[2]); d[k] = e; s += e * e; });
    const rms = Math.sqrt(s / M);
    // The streaks: what lies clearly off the mean.
    let n = 0;
    this.cellsC.forEach((c, k) => { if (d[k] < rms * 1.15) return; this.colorAt(c, o); n++; for (let i = 0; i < 3; i++) far[i] += o[i]; });
    return { mean, far: n ? (far.map((x) => x / n) as RGB) : mean, rms };
  }

  // --- Solver ------------------------------------------------------------------------------------------------------
  private dist(c: number, x: number, y: number): number { return Math.hypot(((c % N) + 0.5) * H - 1 - x, (Math.floor(c / N) + 0.5) * H - 1 - y); }

  private distC(c: number, x: number, y: number): number { return Math.hypot(((c % CN) + 0.5) * HC - 1 - x, (Math.floor(c / CN) + 0.5) * HC - 1 - y); }

  /** Implicit diffusion; the wall holds the fluid (no slip). */
  private spread(a: Float32Array, nudt: number): void {
    const k = nudt / (H * H), b = this.tmp;
    if (k < 1e-4) return;
    b.set(a);
    const d = 1 / (1 + 4 * k), it = Math.min(16, 4 + Math.ceil(k * 3));
    for (let n = 0; n < it; n++) for (const c of this.cells) a[c] = (b[c] + k * (a[c - 1] + a[c + 1] + a[c - N] + a[c + N])) * d;
  }

  private project(): void {
    const { u, v, pressure: p, div, mask } = this;
    for (const c of this.cells) { div[c] = 0.5 * (u[c + 1] - u[c - 1] + v[c + N] - v[c - N]); }
    for (let n = 0; n < 14; n++) for (const c of this.cells) {
      const q = p[c];
      p[c] = ((mask[c - 1] ? p[c - 1] : q) + (mask[c + 1] ? p[c + 1] : q) + (mask[c - N] ? p[c - N] : q) + (mask[c + N] ? p[c + N] : q) - div[c]) * 0.25;
    }
    for (const c of this.cells) {
      const q = p[c];
      u[c] -= 0.5 * ((mask[c + 1] ? p[c + 1] : q) - (mask[c - 1] ? p[c - 1] : q));
      v[c] -= 0.5 * ((mask[c + N] ? p[c + N] : q) - (mask[c - N] ? p[c - N] : q));
    }
  }

  /**
   * The stick also turns the mix over from bottom to top, which this flat picture cannot carry: strands thinner than
   * a cell fold into each other where the flow shears, at a rate that goes with the shear. And the bottom holds the
   * lower layers back, so the upper ones slide over them and carry their colour across (Taylor dispersion): that goes
   * with the speed, and is what brings the middle and the rim of the bowl together.
   */
  private readonly eddy = new Float32Array(N * N);
  private shear(dt: number): void {
    const { u, v, eddy } = this, k = (1.1 * dt) / (2 * H), k2 = (0.003 * dt) / (H * H);
    for (const c of this.cells) eddy[c] = Math.min(0.2, k * Math.hypot(u[c + 1] - u[c - 1] - v[c + N] + v[c - N], u[c + N] - u[c - N] + v[c + 1] - v[c - 1]) + k2 * Math.hypot(u[c], v[c]));
  }
  private fold(a: Float32Array): void {
    const b = this.tmp, { eddy, mask } = this;
    b.set(a);
    for (const c of this.cells) {
      const e = eddy[c];
      if (e < 1e-4) continue;
      const q = b[c], l = c - 1, r = c + 1, d = c - N, t = c + N;
      a[c] = q + (mask[l] ? (b[l] - q) * Math.min(e, eddy[l]) : 0) + (mask[r] ? (b[r] - q) * Math.min(e, eddy[r]) : 0) + (mask[d] ? (b[d] - q) * Math.min(e, eddy[d]) : 0) + (mask[t] ? (b[t] - q) * Math.min(e, eddy[t]) : 0);
    }
  }

  /** Semi-Lagrangian transport along the flow; nothing comes in through the wall. */
  private carry(a: Float32Array): void {
    const b = this.tmp, { from, fw, cells } = this;
    b.set(a);
    for (let n = 0, o = 0; n < cells.length; n++, o += 4) { const k = from[n]; if (k >= 0) a[cells[n]] = b[k] * fw[o] + b[k + 1] * fw[o + 1] + b[k + N] * fw[o + 2] + b[k + N + 1] * fw[o + 3]; }
  }
  /** Where each cell's content was a step ago: lower corner and weights of the four cells around it (-1: outside). */
  private from = new Int32Array(0); private fw = new Float32Array(0);
  private trace(dt: number): void {
    const { u1, v1, mask, cells } = this, s = dt / H;
    if (!this.from.length) { this.from = new Int32Array(cells.length); this.fw = new Float32Array(cells.length * 4); }
    const { from, fw } = this;
    for (let n = 0, o = 0; n < cells.length; n++, o += 4) {
      const c = cells[n], i = c % N, j = (c - i) / N, x = Math.min(N - 1.001, Math.max(0, i - u1[c] * s)), y = Math.min(N - 1.001, Math.max(0, j - v1[c] * s));
      const i0 = Math.floor(x), j0 = Math.floor(y), fx = x - i0, fy = y - j0, k = j0 * N + i0;
      const a = mask[k] ? (1 - fx) * (1 - fy) : 0, b = mask[k + 1] ? fx * (1 - fy) : 0, d = mask[k + N] ? (1 - fx) * fy : 0, e = mask[k + N + 1] ? fx * fy : 0, w = a + b + d + e;
      from[n] = w > 1e-5 ? k : -1;
      fw[o] = a / w; fw[o + 1] = b / w; fw[o + 2] = d / w; fw[o + 3] = e / w;
    }
  }

  // The same for the colours on their finer grid, which the flow is read onto.
  private fromC = new Int32Array(0); private fwC = new Float32Array(0); private eddyC = new Float32Array(0);
  private traceC(dt: number): void {
    const { u1, v1, maskC: mask, cellsC: cells, eddy } = this, s = dt / HC;
    if (!this.fromC.length) { this.fromC = new Int32Array(cells.length); this.fwC = new Float32Array(cells.length * 4); this.eddyC = new Float32Array(cells.length); }
    const { fromC: from, fwC: fw, eddyC } = this;
    for (let n = 0, o = 0; n < cells.length; n++, o += 4) {
      const c = cells[n], i = c % CN, j = (c - i) / CN, gx = (i - 0.5) / 2, gy = (j - 0.5) / 2, a0 = Math.floor(gx), b0 = Math.floor(gy), p = gx - a0, q = gy - b0, m = b0 * N + a0;
      const w0 = (1 - p) * (1 - q), w1 = p * (1 - q), w2 = (1 - p) * q, w3 = p * q;
      const vx = u1[m] * w0 + u1[m + 1] * w1 + u1[m + N] * w2 + u1[m + N + 1] * w3, vy = v1[m] * w0 + v1[m + 1] * w1 + v1[m + N] * w2 + v1[m + N + 1] * w3;
      eddyC[n] = (FOLD_C * (eddy[m] * w0 + eddy[m + 1] * w1 + eddy[m + N] * w2 + eddy[m + N + 1] * w3));
      const x = Math.min(CN - 1.001, Math.max(0, i - vx * s)), y = Math.min(CN - 1.001, Math.max(0, j - vy * s)), i0 = Math.floor(x), j0 = Math.floor(y), fx = x - i0, fy = y - j0, k = j0 * CN + i0;
      const a = mask[k] ? (1 - fx) * (1 - fy) : 0, b = mask[k + 1] ? fx * (1 - fy) : 0, d = mask[k + CN] ? (1 - fx) * fy : 0, e = mask[k + CN + 1] ? fx * fy : 0, w = a + b + d + e;
      from[n] = w > 1e-5 ? k : -1;
      fw[o] = a / w; fw[o + 1] = b / w; fw[o + 2] = d / w; fw[o + 3] = e / w;
    }
  }
  private carryC(a: Float32Array): void {
    const b = this.tmpC, { fromC: from, fwC: fw, cellsC: cells } = this;
    b.set(a);
    for (let n = 0, o = 0; n < cells.length; n++, o += 4) { const k = from[n]; if (k >= 0) a[cells[n]] = b[k] * fw[o] + b[k + 1] * fw[o + 1] + b[k + CN] * fw[o + 2] + b[k + CN + 1] * fw[o + 3]; }
  }
  /** Between cells `step` apart; the pass between neighbours takes out what the one over two cells leaves in between. */
  private foldC(a: Float32Array, step: number, most: number): void {
    const b = this.tmpC, { eddyC, maskC: mask, cellsC: cells } = this;
    b.set(a);
    for (let n = 0; n < cells.length; n++) {
      const e = Math.min(most, eddyC[n]);
      if (e < 1e-4) continue;
      const c = cells[n], q = b[c], l = c - step, r = c + step, d = c - CN * step, t = c + CN * step;
      a[c] = q + e * ((mask[l] ? b[l] - q : 0) + (mask[r] ? b[r] - q : 0) + (mask[d] ? b[d] - q : 0) + (mask[t] ? b[t] - q : 0));
    }
  }

  /** Transport drifts a little: puts every component back to the amount that went in, and each cell to a whole. */
  private settleParts(): void {
    const A = this.amount, M = this.cells.length;
    if (this.parts.length < 2) return;
    // Rows and columns in turn (iterative proportional fitting): a few rounds are enough for one step's drift.
    for (let n = 0; n < 3; n++) {
      for (const q of this.parts) {
        let s = 0;
        for (const c of this.cells) s += q.f[c];
        const m = s > 1e-6 ? ((q.amount / A) * M) / s : 1;
        if (Math.abs(m - 1) > 1e-5) for (const c of this.cells) q.f[c] *= m;
      }
      for (const c of this.cells) { let s = 0; for (const q of this.parts) s += q.f[c]; if (s > 1e-6) for (const q of this.parts) q.f[c] /= s; }
    }
  }

  private countColor(): void {
    this.sumW = 0; this.sumK = [0, 0, 0];
    for (const c of this.cellsC) { this.sumW += this.W[c]; for (let i = 0; i < 3; i++) this.sumK[i] += this.K[i][c]; }
  }
  private settleColor(): void {
    const level = (a: Float32Array, want: number) => { let s = 0; for (const c of this.cellsC) s += a[c]; if (s > 1e-9) { const m = want / s; for (const c of this.cellsC) a[c] *= m; } };
    level(this.W, this.sumW);
    this.K.forEach((a, i) => level(a, this.sumK[i]));
  }
}
