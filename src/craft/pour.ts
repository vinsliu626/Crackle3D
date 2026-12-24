// Pouring into the mold and pushing filling in through a needle: pure numbers, unit-tested.

/** Share of a mold's volume below a height (0..1 of its own), from the tet mesh of the full mold. */
export class LevelTable {
  private readonly v = new Float64Array(65);
  readonly y0: number; readonly h: number; readonly volume: number;
  constructor(nodes: ArrayLike<number>, tets: ArrayLike<number>) {
    let lo = Infinity, hi = -Infinity;
    for (let i = 1; i < nodes.length; i += 3) { lo = Math.min(lo, nodes[i]); hi = Math.max(hi, nodes[i]); }
    this.y0 = lo; this.h = hi - lo;
    const bin = new Float64Array(64), P = (k: number, a: number) => nodes[tets[k] * 3 + a];
    let sum = 0;
    for (let t = 0; t < tets.length; t += 4) {
      const e = (k: number) => [0, 1, 2].map((a) => P(t + k, a) - P(t, a)), [a, b, c] = [e(1), e(2), e(3)];
      const vol = Math.abs(a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
      sum += vol;
      // Spread evenly over the tet's height.
      const y = [0, 1, 2, 3].map((k) => ((P(t + k, 1) - lo) / this.h) * 64), s = Math.min(...y), u = Math.max(Math.max(...y), s + 1e-6);
      for (let i = Math.max(0, Math.floor(s)); i < Math.min(64, Math.ceil(u)); i++) bin[i] += (vol * Math.max(0, Math.min(u, i + 1) - Math.max(s, i))) / (u - s);
    }
    this.volume = sum;
    for (let i = 0; i < 64; i++) this.v[i + 1] = this.v[i] + bin[i] / sum;
  }
  /** Volume share under height `y` (0..1). */
  below(y: number): number { const k = Math.min(64, Math.max(0, y * 64)), i = Math.min(63, Math.floor(k)); return this.v[i] + (this.v[i + 1] - this.v[i]) * (k - i); }
  /** Height (0..1) the surface stands at with this share of the volume in. */
  level(v: number): number {
    if (v >= 1) return 1;
    let i = 0;
    while (i < 63 && this.v[i + 1] < v) i++;
    const d = this.v[i + 1] - this.v[i];
    return Math.max(0, Math.min(1, (i + (d > 1e-12 ? (v - this.v[i]) / d : 0)) / 64));
  }
}

/** Mold-fulls per second out of a bowl tipped by `tilt` 0..1: a runny mix rushes, a thick one creeps. */
export function pourRate(tilt: number, viscosity: number): number { return tilt <= 0 ? 0 : (0.62 * Math.pow(tilt, 1.5)) / (1 + 5 * viscosity); }

/**
 * A syringe or piping bag held in the core. The hollow it opens pushes back like one in rubber (neo-Hookean, large
 * block): p / mu = 5/2 - 2/s - 1/(2 s^4) with s the stretch of the hollow's wall, so a stiff core takes less and slower.
 */
export class Injector {
  /** Radius of the pocket the needle itself makes. */
  static readonly R0 = 0.09;
  /** What a thumb on the plunger, or a hand around the bag, can push with (units of the core's stiffness). */
  static readonly PUSH = { syringe: 7200, bag: 5200 };
  volume = (4 / 3) * Math.PI * Injector.R0 ** 3;
  private readonly v0 = this.volume;
  held = 0; rate = 0; back = 0;
  constructor(private readonly kind: 'syringe' | 'bag', private readonly mu: number, private readonly thick: number, private readonly max: number) {}
  get radius(): number { return Math.cbrt((3 * this.volume) / (4 * Math.PI)); }
  step(dt: number): void {
    this.held += dt;
    const push = Injector.PUSH[this.kind] * Math.min(1, 0.35 + this.held * 0.8), s = Math.cbrt(this.volume / this.v0);
    this.back = this.mu * (2.5 - 2 / s - 0.5 / s ** 4);
    // A thin needle chokes on thick filling, the wide tip of a bag much less.
    const flow = this.kind === 'syringe' ? 0.34 / (1 + 2.6 * this.thick) : 0.42 / (1 + 0.7 * this.thick);
    this.rate = this.radius >= this.max ? 0 : Math.max(0, 1 - this.back / push) * flow;
    this.volume = Math.min((4 / 3) * Math.PI * this.max ** 3, this.volume + this.rate * dt);
  }
}

/** Light of the curing lamp at a place: full under it, less to the side and further off. */
export function lampDose(dist: number, side: number): number { return Math.exp(-((side / 0.75) ** 2)) / (0.35 + dist * dist); }
