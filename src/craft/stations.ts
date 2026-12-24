// What the hands do at the workbench. A station takes the pointer (a ray into the scene), runs its own small
// simulation and says what it changed in the recipe when the hand lets go. Drawing (render/bench.ts) and sound
// (audio) only read a station's state; anything that happens to a finished toy still goes through the physics core.
import type { Ray } from '../physics/protocol';
import type { ToyMirror } from '../game/physics';
import type { FillerType } from '../physics/materials';
import type { MoldCut } from '../game/recipe';
import { Bowl, mixViscosity } from './bowl';
import { Injector, LevelTable, lampDose, pourRate } from './pour';

export type V3 = [number, number, number];
/** Loudness drives for the sounds of making things, 0..1, and one-off happenings since the last look. */
export interface CraftSound { pour: number; stir: number; thick: number; grain: number; inject: number; lamp: number; hits: { kind: 'drop' | 'snip' | 'plop'; k: number }[] }
export const silence = (): CraftSound => ({ pour: 0, stir: 0, thick: 0, grain: 0, inject: 0, lamp: 0, hits: [] });

export abstract class Station {
  abstract readonly kind: string;
  readonly sound = silence();
  held = false;
  /** Whether the pointer is this station's; false lets it turn the view. */
  abstract down(ray: Ray): boolean;
  abstract move(ray: Ray): void;
  up(): void { this.held = false; }
  tick(_dt: number): void {}
  /** The toy is put away while this station is in use. */
  readonly clears: boolean = false;
}

/** Where a ray meets the horizontal plane at height y. */
export function onLevel(r: Ray, y: number): V3 | null { const t = (y - r.oy) / r.dy; return t > 0 && Number.isFinite(t) ? [r.ox + r.dx * t, y, r.oz + r.dz * t] : null; }

const GRAINY: Partial<Record<FillerType, number>> = { beads: 1, bubble: 0.35, crystal: 0.3 };

/** The bowl: pour materials in, drip colour in, stir. */
export class BowlStation extends Station {
  readonly kind = 'bowl';
  readonly clears = true;
  static readonly FLOOR = 0.16; static readonly RIM = 0.92;
  tool: 'jug' | 'dropper' | 'stick' = 'jug';
  type: FillerType = 'foam';
  color = '#ff5f86';
  /** Pointer in bowl coordinates (-1..1), how far the jug is tipped, falling drops. */
  at = { x: 0, y: 0 };
  tilt = 0; rate = 0;
  readonly drops: { x: number; y: number; h: number; v: number; color: string }[] = [];
  private wait = 0;
  constructor(readonly bowl: Bowl) { super(); }

  get level(): number { return BowlStation.FLOOR + 0.42 * Math.min(1.45, this.bowl.amount); }
  /** Radius of the bowl inside at a height (its wall is a circle arc). */
  static radius(y: number): number { const t = Math.min(1, Math.max(0, (y - 0.05) / (BowlStation.RIM - 0.05))); return 0.45 + 0.85 * Math.sqrt(1 - (1 - t) ** 2); }
  private aim(r: Ray): boolean {
    const y = this.level, p = onLevel(r, y), R = BowlStation.radius(y);
    if (!p) return false;
    const x = p[0] / R, z = p[2] / R, l = Math.hypot(x, z);
    const k = l > 0.9 ? 0.9 / l : 1;
    this.at = { x: x * k, y: z * k };
    return l < 1.45;
  }
  down(r: Ray): boolean { if (!this.aim(r)) return false; this.held = true; this.wait = 0; return true; }
  move(r: Ray): void { this.aim(r); }
  override up(): void { super.up(); this.bowl.lift(); }
  static readonly FULL = 1.5;

  override tick(dt: number): void {
    const b = this.bowl, S = this.sound;
    const pouring = this.held && this.tool === 'jug' && b.amount < BowlStation.FULL;
    this.tilt += ((pouring ? 1 : 0) - this.tilt) * Math.min(1, dt * (pouring ? 3 : 8));
    this.rate = pouring ? pourRate(this.tilt, mixViscosity(this.type)) : 0;
    if (this.rate > 0) b.pour(this.type, this.at.x, this.at.y, Math.min(this.rate * dt, BowlStation.FULL - b.amount));
    this.wait -= dt;
    if (this.held && this.tool === 'dropper' && this.wait <= 0) { this.wait = 0.32; this.drops.push({ x: this.at.x, y: this.at.y, h: 0.5, v: 0, color: this.color }); }
    for (let i = this.drops.length - 1; i >= 0; i--) {
      const d = this.drops[i];
      d.v += 9 * dt; d.h -= d.v * dt;
      if (d.h <= 0) { b.dye(d.color, d.x, d.y); S.hits.push({ kind: 'drop', k: Math.min(1, d.v / 4) }); this.drops.splice(i, 1); }
    }
    if (this.held && this.tool === 'stick' && b.amount > 0) b.stir(this.at.x, this.at.y);
    for (let left = Math.min(dt, 0.05); left > 1e-4; left -= 1 / 50) b.step(Math.min(left, 1 / 50));
    const A = b.amount;
    S.pour = Math.min(1, this.rate / 0.4);
    S.stir = b.rod.in ? Math.min(1, Math.hypot(b.rod.vx, b.rod.vy) / 3.2) : 0;
    S.thick = Math.min(1, b.viscosity / 0.3);
    S.grain = A > 0 ? b.parts.reduce((a, q) => a + (GRAINY[q.type] ?? 0) * (q.amount / A), 0) : 0;
    if (pouring) S.thick = Math.min(1, mixViscosity(this.type) / 0.3), S.grain = GRAINY[this.type] ?? 0;
  }
}

/** The bowl over the closed mold: hold to tip it, let go to stop. */
export class PourStation extends Station {
  readonly kind = 'pour';
  readonly clears = true;
  tilt = 0; rate = 0; volume = 0; left: number;
  constructor(readonly bowl: Bowl, readonly table: LevelTable, readonly surface: ToyMirror['made']['surface'], readonly mouth: V3) { super(); this.left = bowl.amount; }
  /** Height of the mix in the mold, share of the mold's. */
  get level(): number { return this.volume <= 0 ? 0 : this.table.level(this.volume); }
  get done(): boolean { return this.volume >= 1 || this.left <= 0.002; }
  down(): boolean { this.held = true; return true; }
  move(): void {}
  override tick(dt: number): void {
    const nu = this.bowl.viscosity, on = this.held && !this.done;
    this.tilt += ((on ? 1 : 0) - this.tilt) * Math.min(1, dt * (on ? 2.2 : 7));
    this.rate = this.done ? 0 : pourRate(this.tilt, nu) * (on ? 1 : 0.4);
    if (this.rate < 0.004) this.rate = 0;
    const q = Math.min(this.rate * dt, this.left, 1 - this.volume);
    this.volume += q; this.left -= q;
    const S = this.sound;
    S.pour = Math.min(1, this.rate / 0.4); S.thick = Math.min(1, nu / 0.3);
    S.grain = this.bowl.parts.reduce((a, p) => a + (GRAINY[p.type] ?? 0) * (p.amount / Math.max(1e-6, this.bowl.amount)), 0);
  }
}

const HIT = new Float64Array(10);

/** Syringe or piping bag in the core: the sac grows while the plunger is held. */
export class InjectStation extends Station {
  readonly kind = 'inject';
  color = '#e0304a'; thick = 0.4; depth = 0.65; wet = true;
  /** Tip in the scene and in the made shape, the way it went in, and the sac so far. */
  tip: V3 = [0, 1, 0]; rest: V3 = [0, 1, 0]; dir: V3 = [0, 0, -1]; hover = false;
  job: Injector | null = null;
  constructor(readonly what: 'syringe' | 'bag', private readonly world: () => ToyMirror, private readonly commit: (p: V3, r: number) => void) { super(); }
  private aim(r: Ray): boolean {
    const w = this.world();
    if (w.raycast(r, HIT) < 0) { this.hover = false; return false; }
    const c = w.center(), B = w.asset.bounds, m = [0, 1, 2].map((k) => (B.min[k] + B.max[k]) / 2), k = this.depth;
    this.dir = [-HIT[3], -HIT[4], -HIT[5]];
    this.tip = [0, 1, 2].map((q) => HIT[q] + (c[q] - HIT[q]) * k) as V3;
    this.rest = [0, 1, 2].map((q) => HIT[6 + q] + (m[q] - HIT[6 + q]) * k) as V3;
    return (this.hover = true);
  }
  down(r: Ray): boolean {
    if (!this.aim(r)) return false;
    const w = this.world(), B = w.asset.bounds, half = Math.min(...[0, 1, 2].map((k) => (B.max[k] - B.min[k]) / 2));
    this.job = new Injector(this.what, w.filler.mu, this.thick, Math.min(0.62, half * 0.66));
    this.held = true;
    return true;
  }
  move(r: Ray): void { if (!this.held) this.aim(r); }
  override up(): void {
    const j = this.job;
    this.held = false; this.job = null;
    if (!j) return;
    // A mere prick leaves nothing; the smallest sac the solver can carry is LIMITS' 0.12.
    if (j.held > 0.12) { this.commit([...this.rest], Math.max(0.14, j.radius)); this.sound.hits.push({ kind: 'plop', k: Math.min(1, j.radius * 2) }); }
  }
  override tick(dt: number): void { if (this.job) this.job.step(dt); this.sound.inject = this.job ? Math.min(1, this.job.rate / 0.2) : 0; this.sound.thick = this.thick; }
}

/** Cream piped onto the outside: a rosette that grows while the bag is squeezed. */
export class PipeStation extends Station {
  readonly kind = 'pipe';
  color = '#fff4e4';
  tip: V3 = [0, 1, 0]; rest: V3 = [0, 1, 0]; n: V3 = [0, 1, 0]; restN: V3 = [0, 1, 0]; hover = false;
  size = 0;
  constructor(private readonly world: () => ToyMirror, private readonly commit: (p: V3, n: V3, s: number) => void, private readonly taken: (p: V3) => boolean = () => false) { super(); }
  private aim(r: Ray): boolean {
    const w = this.world();
    if (w.raycast(r, HIT) < 0) { this.hover = false; return false; }
    this.tip = [HIT[0], HIT[1], HIT[2]]; this.n = [HIT[3], HIT[4], HIT[5]]; this.rest = [HIT[6], HIT[7], HIT[8]];
    const S = w.asset.surface, t = HIT[9] * 3, N = (k: number) => [0, 1, 2].map((q) => S.normals[S.indices[t + k] * 3 + q]);
    const s = N(0).map((v, q) => v + N(1)[q] + N(2)[q]), l = Math.hypot(...s) || 1;
    this.restN = s.map((v) => v / l) as V3;
    return (this.hover = true);
  }
  /** On one that is already there the finger picks it up instead. */
  down(r: Ray): boolean { if (!this.aim(r) || this.taken(this.rest)) return false; this.held = true; this.size = 0.35; return true; }
  move(r: Ray): void { if (!this.held) this.aim(r); }
  override up(): void { if (this.held && this.size > 0) this.commit([...this.rest], [...this.restN], this.size); this.held = false; this.size = 0; }
  // The bag gives a steady volume, so the rosette's size goes with its cube root.
  override tick(dt: number): void { if (this.held && this.size < 2.4) this.size = Math.min(2.4, Math.cbrt(this.size ** 3 + 3.4 * dt)); this.sound.inject = this.held && this.size < 2.4 ? 0.7 : 0; this.sound.thick = 0.6; }
}

/** The knife: a line drawn across the view is a flat cut straight away from the eye. */
export class KnifeStation extends Station {
  readonly kind = 'knife';
  a: Ray | null = null; b: Ray | null = null; hover: Ray | null = null;
  constructor(private readonly world: () => ToyMirror, private readonly commit: (cut: MoldCut) => void, private readonly say: (m: string) => void) { super(); }
  down(r: Ray): boolean { this.a = this.b = r; this.held = true; return true; }
  move(r: Ray): void { this.hover = r; if (this.held) this.b = r; }
  override up(): void {
    const { a, b } = this;
    this.held = false; this.a = this.b = null;
    if (!a || !b) return;
    const c = cutOf(a, b, this.world());
    if (typeof c === 'string') { this.say(c); return; }
    this.sound.hits.push({ kind: 'snip', k: 0.7 });
    this.commit(c);
  }
}

/** The flat cut a drawn line makes in the mold's shape, taking off the smaller part; or why it cannot be made. */
export function cutOf(a: Ray, b: Ray, w: Pick<ToyMirror, 'center' | 'made'>): MoldCut | string {
  let n: V3 = [a.dy * b.dz - a.dz * b.dy, a.dz * b.dx - a.dx * b.dz, a.dx * b.dy - a.dy * b.dx];
  const l = Math.hypot(...n);
  if (l < 0.05) return '再划长一点，从捏捏的一边划到另一边';
  n = n.map((v) => v / l) as V3;
  // The toy may have slid on the mat; the cut is made in its shape as cast.
  const T = w.made.tet, B = w.made.bounds, c = w.center(), sx = (B.min[0] + B.max[0]) / 2 - c[0], sz = (B.min[2] + B.max[2]) / 2 - c[2];
  let d = n[0] * (a.ox + sx) + n[1] * a.oy + n[2] * (a.oz + sz), out = 0, all = 0;
  for (let t = 0; t < T.tets.length; t += 4) {
    let m = 0;
    for (let k = 0; k < 4; k++) { const o = T.tets[t + k] * 3; m += (n[0] * T.nodes[o] + n[1] * T.nodes[o + 1] + n[2] * T.nodes[o + 2]) / 4; }
    all++; if (m > d) out++;
  }
  if (out > all / 2) { n = n.map((v) => -v) as V3; d = -d; out = all - out; }
  if (out < all * 0.008) return '这一刀没有切到捏捏';
  return { nx: n[0], ny: n[1], nz: n[2], d };
}

/** The two halves of the mold, pulled off by hand. The toy sticks to them in the physics core (moldtool.ts). */
export class MoldStation extends Station {
  readonly kind = 'mold';
  /** How far each half is out, and whether the toy has come off it. */
  readonly out = [0, 0]; readonly free = [false, false];
  private grab: { i: 0 | 1; x: number; z: number; d: number } | null = null;
  private auto = 0;
  private closed = 0;
  constructor(private readonly world: () => ToyMirror, private readonly send: (i: 0 | 1, d: number) => void, private readonly done: () => void) { super(); }
  down(r: Ray): boolean {
    const w = this.world();
    if (this.free[0] && this.free[1]) return false;
    if (w.raycast(r, HIT) < 0) return false;
    const i = HIT[0] < w.center()[0] ? 0 : 1;
    if (this.free[i]) return false;
    this.grab = { i, x: HIT[0], z: HIT[2], d: this.out[i] };
    this.held = true;
    return true;
  }
  move(r: Ray): void {
    const g = this.grab;
    if (!g || Math.abs(r.dz) < 1e-3) return;
    const t = (g.z - r.oz) / r.dz, x = r.ox + r.dx * t;
    this.out[g.i] = Math.min(1.5, Math.max(0, g.d + (g.i ? x - g.x : g.x - x)));
  }
  override up(): void { this.held = false; this.grab = null; }
  /** Pulls both off by itself, at a steady pace. */
  both(): void { this.auto = 1; }
  override tick(dt: number): void {
    const w = this.world();
    this.closed += dt;
    for (const i of [0, 1] as const) {
      const mine = this.grab?.i === i;
      if (this.auto && !this.free[i] && (i === 0 || this.free[0])) this.out[i] += dt * 0.55;
      // Let go before it came off: the stretched toy pulls the half back.
      else if (!mine && !this.free[i]) this.out[i] = Math.max(0, this.out[i] - dt * 1.6);
      if (this.free[i]) { this.out[i] += (1.75 - this.out[i]) * Math.min(1, dt * 3); continue; }
      this.send(i, this.out[i]);
      if (this.closed > 0.25 && this.out[i] > 0.01 && !w.grabs[i].active) { this.free[i] = true; if (mine) this.up(); if (this.free[0] && this.free[1]) this.done(); }
    }
  }
}

/** The curing lamp: what it shines on sets. */
export class LampStation extends Station {
  readonly kind = 'lamp';
  at: V3 = [0, 2.6, 0];
  cure = 1;
  constructor(private readonly world: () => ToyMirror, private readonly get: () => number, private readonly set: (c: number) => void) { super(); this.cure = get(); }
  private aim(r: Ray): void {
    const c = this.world().center(), p = onLevel(r, c[1] + 0.3);
    if (p) this.at = [Math.max(-1.6, Math.min(1.6, p[0])), c[1] + this.world().extent() + 1.05, Math.max(-1.4, Math.min(1.4, p[2]))];
  }
  down(r: Ray): boolean { this.aim(r); this.cure = this.get(); this.held = true; return true; }
  move(r: Ray): void { this.aim(r); }
  override up(): void { if (this.held) this.set(this.cure); this.held = false; }
  override tick(dt: number): void {
    const c = this.world().center();
    if (this.held) this.cure = Math.min(1, this.cure + 0.42 * dt * lampDose(1, Math.hypot(this.at[0] - c[0], this.at[2] - c[2])) * 1.35);
    this.sound.lamp = this.held ? 1 : 0;
  }
}
