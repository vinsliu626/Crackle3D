// Filling sacs and spilled filling.
//
// Inside the toy a sac is a set of tets (structure.ts) whose *summed* volume holds the fluid content (a SoftBody
// VolumeGroup): squeezing one side pushes fluid to the other, and the constraint's multiplier is the sac pressure.
// Past its burst pressure the sac wall tears at its most stretched wall tet, and the tear grows tet by tet through
// the core toward the surface while the pressure stays above the core's tear pressure. Fluid leaves only through a
// torn path that reaches the surface where every shell layer is really open (a detached piece, a crack along the
// tile, or no coating there); under an intact shell the path creeps along the surface toward the nearest real
// opening, and if there is none the fluid stays inside. What leaves becomes particles that each carry the same
// volume, and the sac's target volume drops by exactly what left, so the sac goes slack as it empties.
//
// Particles are position based: gravity, the table, the toy's current physics surface, separation and cohesion
// between particles, viscosity (velocity smoothing) and sticking (a stuck particle rides the surface
// triangle it landed on and creeps downhill at a rate set by its viscosity). Fingers push particles aside. The particle budget depends on quality; the volume per particle scales with it, so the volume that leaves
// is the same at every quality. All randomness is seeded.
import { SoftBody, VolumeGroup, GRAVITY } from './softbody';
import type { BodyAsset } from '../geometry/build';
import { SKIN_MU, SKIN_TENSILE, type CoreStructure, type Compartment } from './structure';
import type { EventBus } from './events';
import type { FluidStatics, SacMeta } from './protocol';
import { hexRGB } from './materials';

export type FluidQuality = 'low' | 'medium' | 'high' | 'ultra';
export const PARTICLE_BUDGET: Record<FluidQuality, number> = { low: 240, medium: 600, high: 1100, ultra: 1800 };

/** Tuning (all relative to the core's shear modulus `mu`, so a stiffer core needs a proportionally harder squeeze). */
export const FLUID = {
  /** Bulk modulus of a liquid / gas compartment, x mu. */
  liquidK: 20, gasK: 1.2,
  /** Own bulk of a fluid tet inside a compartment, x its shear (keeps tets from collapsing, lets fluid move). */
  tetLambda: 1.5,
  /** Core tear pressure per unit core tensile strength. */
  tear: 0.1,
  /** Tear growth, tets per second per unit of pressure over the tear pressure (and the most per second). */
  growRate: 30, growMax: 40,
  /** Outflow: fraction of the sac per second per unit conductance and pressure over yield. */
  outflow: 12,
  /** Downhill creep speed of a thin filling stuck to a vertical wall (units/s; scaled by 1 - viscosity). */
  creep: 0.22,
  /** Most surface exits that pass fluid at once. */
  exits: 3,
} as const;

/** Fluid passes a cut whose faces are this far apart. */
const CUT_OPEN = 0.025;
const HOLE = -2;
/** A needle hole passes this much of what a torn opening does. */
const HOLE_FLOW = 0.45;

/** Is every shell layer open at this rest-space surface point? `cache` keeps the per-layer lookups of one exit. */
export type ShellGate = (x: number, y: number, z: number, cache: Int32Array) => boolean;
/** Nearest rest-space surface point where every layer is open (where seeping fluid heads), or null. */
export type OpeningFinder = (x: number, y: number, z: number) => [number, number, number] | null;

/** A boundary face (`k`, opposite that corner of `tet`) that fluid can leave through; `twin`: a cut face, and the face it was joined to (HOLE: where a needle went in). */
interface Exit { tet: number; k: number; rest: [number, number, number]; cache: Int32Array; open: boolean; twin: number }

/** One layer of fluid draining through a sac (a double sac drains its outer filling first, then the inner one). */
interface Content { comp: number; liquid: number; gas: number; /** How much it was made with. */ made: number }

export interface SacState {
  def: Compartment;
  /** Index in `sacs`, and the compartment it was made as (the parts of a sac that was cut in two share it). */
  id: number;
  comp: number;
  group: VolumeGroup;
  /** Rest volume of its original tets. */
  v0: number;
  liquid0: number;
  /** Liquid and gas it was made with, those of sacs merged into it included. */
  start: number;
  /** What is in it, what lies nearest to the way out first (see nextOut). */
  contents: Content[];
  burst: boolean;
  /** Merged into another sac (its fluid now drains through that one). */
  into: number;
  tets: Set<number>;
  torn: number[];
  tip: number;
  exits: Exit[];
  grow: number;
  /** Pressure / mu (averaged over the last step), and at rest (the first step after a load or reset). */
  P: number;
  Prest: number;
  burstP: number;
  /** Volume that left this step, per second. */
  out: number;
  /** Volume left but not yet emitted as particles. */
  pending: number;
  seekT: number;
  seek: [number, number, number] | null;
}

/** Two fillings that have run together: the one next to the hole gets a head start, then both come out side by side. */
function nextOut(list: Content[]): Content | null {
  let best: Content | null = null, least = Infinity;
  list.forEach((c, i) => {
    const now = c.liquid + c.gas, gone = 1 - now / Math.max(1e-9, c.made) + 0.2 * i;
    if (now > 1e-7 && gone < least) { least = gone; best = c; }
  });
  return best;
}

export interface FluidStats { outflow: number; slosh: number; sacLoad: number }

/** Spilled filling. */
export class Spill {
  n = 0;
  readonly cap: number;
  x: Float32Array; v: Float32Array; prev: Float32Array;
  comp: Uint8Array;
  /** Surface triangle a stuck particle rides (index of its first corner, -1 = free): edge weights s1, s2 and height. */
  stuck: Int32Array; off: Float32Array;
  age: Float32Array;
  /** Normal of the surface each particle touches (table, toy), 0 while it is in the air: the view shades with it. */
  nrm: Float32Array;
  constructor(cap: number, readonly radius: number) {
    this.cap = cap;
    this.nrm = new Float32Array(cap * 3);
    this.x = new Float32Array(cap * 3); this.v = new Float32Array(cap * 3); this.prev = new Float32Array(cap * 3);
    this.comp = new Uint8Array(cap); this.stuck = new Int32Array(cap).fill(-1); this.off = new Float32Array(cap * 3);
    this.age = new Float32Array(cap);
  }
}

export class FluidSystem {
  sacs: SacState[] = [];
  spill: Spill;
  /** Volume per particle and particle radius (fixed for a loaded toy). */
  vp = 0; radius = 0;
  stats: FluidStats = { outflow: 0, slosh: 0, sacLoad: 0 };
  /** Per compartment: stickiness, viscosity (0..1), density. */
  private props: { stick: number; visc: number; gas: boolean; grain: boolean }[] = [];
  private seed = 12345;
  private muRef: number;
  private tearP: number;
  private triGrid = new Map<number, number[]>();
  private pairGrid = new Map<number, number[]>();
  private impacts: { x: number; y: number; z: number; e: number; s: number; m: number; surf: number }[] = [];
  /** Original material and comp of every tet the tears changed (restored by reset). */
  private changed = new Map<number, [number, number]>();
  /** Sac each tet belongs to (-1: solid). */
  private sacOf = new Int16Array(0);

  constructor(
    private body: SoftBody,
    private asset: BodyAsset,
    private structure: CoreStructure,
    budget: number,
    private gate: ShellGate,
    private findOpening: OpeningFinder,
    /** Thickness of the coating on a surface node right now (spilled filling lies on top of it). */
    private coat: (node: number) => number = () => 0,
  ) {
    // What holds the pressure is the solid around the fluid: the core, or the skin of a fluid core.
    const core = structure.mats[0];
    this.muRef = core.fluid ? SKIN_MU : core.mu;
    this.tearP = FLUID.tear * Math.max(0.2, core.fluid ? SKIN_TENSILE : core.tensile);
    // Particle volume: the whole liquid content fits in the budget.
    let liquid = 0;
    for (const c of structure.comps) if (!c.fill.gas) liquid += this.restVolume(c.tets) * c.fill.fill * c.fill.overfill;
    this.vp = liquid > 0 ? liquid / Math.max(40, budget) : 0;
    this.radius = Math.cbrt((3 * this.vp) / (4 * Math.PI)) * 1.05;
    this.spill = new Spill(Math.max(1, budget), this.radius);
    this.props = structure.comps.map((c) => ({ stick: c.fill.stick, visc: Math.min(1, c.fill.yieldP * 4 + (1 - c.fill.base.flow) * 0.8), gas: c.fill.gas, grain: c.fill.base.kind === 'grain' }));
    this.build();
  }

  private restVolume(tets: ArrayLike<number>): number {
    const N = this.asset.tet.nodes, T = this.asset.tet.tets;
    let v = 0;
    for (let k = 0; k < tets.length; k++) {
      const t = tets[k];
      const i0 = T[t * 4] * 3, i1 = T[t * 4 + 1] * 3, i2 = T[t * 4 + 2] * 3, i3 = T[t * 4 + 3] * 3;
      const ax = N[i1] - N[i0], ay = N[i1 + 1] - N[i0 + 1], az = N[i1 + 2] - N[i0 + 2];
      const bx = N[i2] - N[i0], by = N[i2 + 1] - N[i0 + 1], bz = N[i2 + 2] - N[i0 + 2];
      const cx = N[i3] - N[i0], cy = N[i3 + 1] - N[i0 + 1], cz = N[i3 + 2] - N[i0 + 2];
      v += (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6;
    }
    return v;
  }

  private build(): void {
    const body = this.body, S = this.structure;
    body.groups = [];
    this.sacOf = new Int16Array(S.comp);
    this.sacs = S.comps.map((c, id) => {
      const g = new VolumeGroup();
      g.setTets(c.tets, body.tets);
      const v0 = this.restVolume(c.tets);
      const f = c.fill;
      const liquid = f.gas ? 0 : v0 * f.fill * f.overfill, gas = v0 * (1 - (f.gas ? 0 : f.fill)) * f.overfill;
      const mat = S.mats[c.mat];
      for (const t of c.tets) body.setTetLambda(t, mat.mu * FLUID.tetLambda);
      body.groups.push(g);
      const sac: SacState = {
        def: c, id, comp: id, group: g, v0, liquid0: liquid, start: liquid + gas, contents: [{ comp: id, liquid, gas, made: liquid + gas }], burst: false, into: -1,
        tets: new Set(c.tets), torn: [], tip: -1, exits: [], grow: 0, P: 0, Prest: NaN, burstP: f.burstP, out: 0, pending: 0, seekT: 0, seek: null,
      };
      this.setTarget(sac);
      return sac;
    });
  }

  private setTarget(s: SacState): void {
    let liquid = 0, gas = 0;
    for (const c of s.contents) { liquid += c.liquid; gas += c.gas; }
    const tot = Math.max(1e-6, liquid + gas);
    s.group.target = tot;
    s.group.compliance = ((liquid / tot) / FLUID.liquidK + (gas / tot) / FLUID.gasK) / this.muRef;
  }

  /** Back to the made state: sacs full and closed, torn tets restored, no spilled filling. */
  reset(): void {
    for (const [t, [mi]] of this.changed) this.body.setTetMaterial(t, mi);
    for (const [t, [, cp]] of this.changed) this.structure.comp[t] = cp;
    this.changed.clear();
    this.spill.n = 0;
    this.seed = 12345; this.turn = 0;
    this.build();
  }

  /**
   * A cut opened these tet faces (in facing pairs): sacs it went through burst and drain there, and a sac that no
   * longer hangs together becomes one sac per part, each with its share of the filling.
   */
  openFaces(list: ArrayLike<number>, bus: EventBus): void {
    if (!this.sacs.length) return;
    const hit = new Set<SacState>();
    for (let i = 0; i < list.length; i++) {
      const q = list[i], t = q >> 2;
      if (this.sacOf[t] < 0) continue;
      const s = this.rootOf(this.sacOf[t]);
      s.exits.push(this.exit(t, q & 3));
      hit.add(s);
    }
    const nbr = this.asset.tetNbr;
    for (const s of hit) {
      if (!s.burst) {
        s.burst = true;
        const c = this.centroid(s.exits[s.exits.length - 1].tet);
        bus.emit('SacBurst', c[0], c[1], c[2], Math.min(1, 0.4 + s.P * 0.6), s.v0, 0, 0, s.comp);
      }
      const left = new Set(s.tets), parts: number[][] = [];
      for (const t0 of s.tets) {
        if (!left.delete(t0)) continue;
        const part = [t0];
        for (let i = 0; i < part.length; i++) for (let k = 0; k < 4; k++) { const u = nbr[part[i] * 4 + k]; if (u >= 0 && left.delete(u)) part.push(u); }
        parts.push(part);
      }
      if (parts.length < 2) continue;
      parts.sort((a, b) => b.length - a.length);
      const vol = parts.map((p) => Math.max(1e-6, this.restVolume(p))), tot = vol.reduce((a, b) => a + b, 0);
      const whole = s.contents, v0 = s.v0, liquid0 = s.liquid0, start = s.start, exits = s.exits;
      parts.forEach((part, i) => {
        const f = vol[i] / tot, own = new Set(part);
        const q: SacState = i === 0 ? s : { ...s, id: this.sacs.length, group: new VolumeGroup(), torn: s.torn.filter((t) => own.has(t)), out: 0, pending: 0 };
        q.tets = own; q.v0 = v0 * f; q.liquid0 = liquid0 * f; q.start = start * f;
        q.contents = whole.map((c) => ({ comp: c.comp, liquid: c.liquid * f, gas: c.gas * f, made: c.made * f }));
        q.exits = exits.filter((e) => own.has(e.tet));
        if (i > 0) { this.sacs.push(q); this.body.groups.push(q.group); for (const t of part) this.sacOf[t] = q.id; }
        this.setTarget(q);
      });
    }
    // The cut gave some tets new nodes.
    for (const s of this.sacs) if (s.into < 0) s.group.setTets([...s.tets], this.body.tets);
  }

  /**
   * A needle's tip is in tet `t`. `path` collects the solid tets it came through since the surface; when it reaches a
   * sac, the sac bursts and the way the needle came in becomes its leak.
   */
  puncture(t: number, path: number[], bus: EventBus): void {
    if (!this.sacs.length || t >= this.sacOf.length) return;
    if (this.sacOf[t] < 0) { path.push(t); return; }
    const s = this.rootOf(this.sacOf[t]);
    if (!path.length) return;
    if (!s.burst) {
      s.burst = true;
      const c = this.centroid(t);
      bus.emit('SacBurst', c[0], c[1], c[2], Math.min(1, 0.35 + s.P * 0.5), s.v0, 0, 0, s.comp);
    }
    const n = s.exits.length;
    for (const u of path) if (this.sacOf[u] < 0) this.addTet(s, u, bus);
    for (let i = n; i < s.exits.length; i++) if (s.exits[i].twin < 0) s.exits[i].twin = HOLE;
    path.length = 0;
  }

  /** An edge moving at (vx, vy, vz) takes the filling it touches along, also what stuck to the toy. */
  scrape(c: { dist(x: number, y: number, z: number): number; radius: number }, vx: number, vy: number, vz: number): number {
    const P = this.spill;
    let n = 0;
    for (let i = 0; i < P.n; i++) {
      const o = i * 3;
      if (c.dist(P.x[o], P.x[o + 1], P.x[o + 2]) > c.radius + this.radius * 1.6) continue;
      P.stuck[i] = -1; n++;
      P.v[o] = vx; P.v[o + 1] = vy + 0.3; P.v[o + 2] = vz;
    }
    return n;
  }

  private rootOf(id: number): SacState { let s = this.sacs[id]; while (s.into >= 0) s = this.sacs[s.into]; return s; }

  private exit(t: number, k: number): Exit {
    const T = this.body.tets, r = this.asset.tet.nodes, f = [0, 1, 2, 3].filter((q) => q !== k).map((q) => T[t * 4 + q]);
    const rest: [number, number, number] = [0, 1, 2].map((d) => (r[f[0] * 3 + d] + r[f[1] * 3 + d] + r[f[2] * 3 + d]) / 3) as [number, number, number];
    return { tet: t, k, rest, cache: new Int32Array(8).fill(-1), open: false, twin: this.asset.cutTwin ? this.asset.cutTwin[t * 4 + k] : -1 };
  }

  /** Middle of a tet face now. */
  private faceMid(q: number): [number, number, number] {
    const T = this.body.tets, x = this.body.x, t = q >> 2, k = q & 3;
    let a = 0, b = 0, c = 0;
    for (let j = 0; j < 4; j++) if (j !== k) { const o = T[t * 4 + j] * 3; a += x[o]; b += x[o + 1]; c += x[o + 2]; }
    return [a / 3, b / 3, c / 3];
  }

  private rand(): number {
    let t = (this.seed += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  step(dt: number, bus: EventBus, time: number): void {
    if (!this.sacs.length) return;
    let outflow = 0, load = 0;
    for (const s of this.sacs) {
      if (s.into >= 0) continue;
      s.P = s.group.pressure / this.muRef;
      if (Number.isNaN(s.Prest)) s.Prest = s.P;
      const rise = s.P - s.Prest;
      load = Math.max(load, s.burst ? 0 : Math.max(0, rise) / Math.max(1e-3, s.burstP));
      if (!s.burst && rise > s.burstP) this.rupture(s, bus);
      if (s.burst && s.into < 0) {
        this.tear(s, dt, bus);
        if (s.into >= 0) continue;
        this.drain(s, dt, bus);
        outflow += s.out;
      }
    }
    this.stats.outflow = outflow;
    this.stats.sacLoad = load;
    this.stats.slosh = this.slosh();
    if (this.spill.n) this.particles(dt, bus, time);
  }

  /** The most stretched tet next to the sac. */
  private weakest(s: SacState): number {
    const nbr = this.asset.tetNbr;
    let best = -1, bestS = -Infinity;
    for (const t of s.tets) for (let k = 0; k < 4; k++) {
      const u = nbr[t * 4 + k];
      if (u < 0 || s.tets.has(u)) continue;
      const st = this.stretch(u);
      if (st > bestS) { bestS = st; best = u; }
    }
    return best;
  }

  /** The wall tears there. */
  private rupture(s: SacState, bus: EventBus): void {
    const best = this.weakest(s);
    s.burst = true;
    const c = this.centroid(best >= 0 ? best : s.def.tets[0]);
    bus.emit('SacBurst', c[0], c[1], c[2], Math.min(1, 0.4 + s.P * 0.6), s.v0, 0, 0, s.comp);
    if (best >= 0) this.addTet(s, best, bus);
  }

  /** Largest edge stretch of a tet (current / rest length). */
  private stretch(t: number): number {
    const T = this.body.tets, x = this.body.x, r = this.asset.tet.nodes;
    let m = 0;
    for (let a = 0; a < 4; a++) for (let b = a + 1; b < 4; b++) {
      const i = T[t * 4 + a] * 3, j = T[t * 4 + b] * 3;
      const l = Math.hypot(x[i] - x[j], x[i + 1] - x[j + 1], x[i + 2] - x[j + 2]);
      const l0 = Math.hypot(r[i] - r[j], r[i + 1] - r[j + 1], r[i + 2] - r[j + 2]) || 1;
      m = Math.max(m, l / l0);
    }
    return m;
  }

  private centroid(t: number, rest = false): [number, number, number] {
    const T = this.body.tets, x = rest ? this.asset.tet.nodes : this.body.x;
    let cx = 0, cy = 0, cz = 0;
    for (let k = 0; k < 4; k++) { const o = T[t * 4 + k] * 3; cx += x[o]; cy += x[o + 1]; cz += x[o + 2]; }
    return [cx / 4, cy / 4, cz / 4];
  }

  /** A tet joins the sac: it now holds fluid (or the tear reached another sac, which merges in). */
  private addTet(s: SacState, t: number, bus: EventBus): void {
    const S = this.structure, other = this.sacOf[t];
    if (other >= 0 && other !== s.id) {
      // Into the sac around or beside it: the two fillings are one now, but if that sac's own wall is whole it still holds.
      const o = this.rootOf(other);
      if (!o.burst && !s.exits.length) this.merge(o, s.id); else this.merge(s, other);
      return;
    }
    if (!this.changed.has(t)) this.changed.set(t, [S.tetMat[t], S.comp[t]]);
    const mat = S.mats[s.def.mat];
    this.body.setTetMaterial(t, s.def.mat, mat.mu * FLUID.tetLambda);
    S.comp[t] = s.comp; this.sacOf[t] = s.id;
    s.tets.add(t);
    s.torn.push(t);
    s.tip = t;
    s.group.setTets([...s.tets], this.body.tets);
    // A tet on the surface is a possible exit (one per boundary face).
    const nbr = this.asset.tetNbr;
    for (let k = 0; k < 4; k++) if (nbr[t * 4 + k] < 0) s.exits.push(this.exit(t, k));
    const c = this.centroid(t);
    bus.emit('CoreTear', c[0], c[1], c[2], Math.min(1, 0.2 + 0.3 * s.P), 0, 0, 0, s.comp);
  }

  /** Two sacs joined by a tear: one cavity from now on, `s`; what was in it leaves first. */
  private merge(s: SacState, other: number): void {
    const root = this.rootOf(other);
    if (root === s) return;
    root.into = s.id;
    root.group.on = false;
    for (const t of root.tets) s.tets.add(t);
    s.v0 += root.v0; s.liquid0 += root.liquid0; s.start += root.start;
    root.v0 = root.liquid0 = root.start = 0;
    s.torn.push(...root.torn);
    if (s.tip < 0) s.tip = root.tip;
    s.contents.push(...root.contents);
    root.contents = [];
    s.exits.push(...root.exits);
    s.group.setTets([...s.tets], this.body.tets);
    this.setTarget(s);
    for (const q of this.sacs) if (q.into === root.id) q.into = s.id;
  }

  /** Grows the tear while the pressure can push through the core. */
  private tear(s: SacState, dt: number, bus: EventBus): void {
    if (s.exits.some((e) => e.open)) return;
    const over = s.P / this.tearP - 1;
    if (over <= 0) return;
    s.grow += dt * Math.min(FLUID.growMax, FLUID.growRate * over);
    const nbr = this.asset.tetNbr, depth = this.asset.tetDepth;
    while (s.grow >= 1) {
      s.grow -= 1;
      const onSurface = s.exits.length > 0;
      let next = -1, score = Infinity;
      if (onSurface) {
        // Under an intact shell: creep along the surface toward the nearest real opening.
        s.seekT -= dt;
        if (s.seekT <= 0 || !s.seek) { const tip = this.centroid(s.tip, true); s.seek = this.findOpening(tip[0], tip[1], tip[2]); s.seekT = 0.2; }
        if (!s.seek) return;
        for (const t of s.torn) for (let k = 0; k < 4; k++) {
          const u = nbr[t * 4 + k];
          if (u < 0 || s.tets.has(u)) continue;
          const c = this.centroid(u, true);
          // Along the surface where it can: tets there often touch each other only through one below them.
          const d = Math.hypot(c[0] - s.seek[0], c[1] - s.seek[1], c[2] - s.seek[2]) + (this.isSurfaceTet(u) ? 0 : 0.08 + 0.5 * depth[u]);
          if (d < score) { score = d; next = u; }
        }
      } else {
        // Toward the surface (shallowest neighbour of the tip, then of the whole tear), most stretched first.
        const from = s.tip >= 0 ? [s.tip, ...s.torn] : s.torn;
        for (const t of from) {
          for (let k = 0; k < 4; k++) {
            const u = nbr[t * 4 + k];
            if (u < 0 || s.tets.has(u)) continue;
            const sc = depth[u] - 0.02 * this.stretch(u);
            if (sc < score) { score = sc; next = u; }
          }
          if (next >= 0) break;
        }
        // The tear has come out inside the cavity (between two sacs that are one now): the wall gives somewhere else.
        if (next < 0) next = this.weakest(s);
      }
      if (next < 0) return;
      this.addTet(s, next, bus);
      if (s.into >= 0) return;
    }
  }

  private isSurfaceTet(t: number): boolean {
    const n = this.asset.tetNbr;
    return n[t * 4] < 0 || n[t * 4 + 1] < 0 || n[t * 4 + 2] < 0 || n[t * 4 + 3] < 0;
  }

  /** Fluid leaves through open exits; the sac's target volume drops by what left. */
  private drain(s: SacState, dt: number, bus: EventBus): void {
    s.out = 0;
    let open = 0, wide = 0;
    for (const e of s.exits) {
      if (e.twin >= 0) {
        // Through a cut: once its two faces have parted.
        const a = this.faceMid(e.tet * 4 + e.k), b = this.faceMid(e.twin);
        e.open = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) > CUT_OPEN;
      } else e.open = e.twin === HOLE || this.gate(e.rest[0], e.rest[1], e.rest[2], e.cache);
      if (e.open) { open++; wide += e.twin === HOLE ? HOLE_FLOW : 1; }
    }
    if (!open) return;
    const head = nextOut(s.contents);
    if (!head) return;
    const f = this.structure.comps[head.comp].fill;
    const drive = s.P - f.yieldP;
    if (drive <= 0) return;
    const rate = FLUID.outflow * Math.max(f.gas ? 1 : 0, f.conduct) * drive * s.v0 * Math.min(wide, FLUID.exits);
    let dv = Math.min(head.liquid + head.gas, rate * dt);
    // Gas leaves first (and makes no particles); liquid becomes particles.
    const g = Math.min(head.gas, dv);
    head.gas -= g; dv -= g;
    const l = Math.min(head.liquid, dv);
    head.liquid -= l;
    s.out = (g + l) / dt;
    this.setTarget(s);
    if (l > 0 && this.vp > 0) {
      s.pending += l;
      const e = this.nextExit(s, open);
      const x = this.body.x;
      const [pa, pb, pc] = [0, 1, 2, 3].filter((q) => q !== e.k).map((q) => this.body.tets[e.tet * 4 + q] * 3);
      const cx = (x[pa] + x[pb] + x[pc]) / 3, cy = (x[pa + 1] + x[pb + 1] + x[pc + 1]) / 3, cz = (x[pa + 2] + x[pb + 2] + x[pc + 2]) / 3;
      // Outward normal of the exit face (away from its tet's centroid).
      const ux = x[pb] - x[pa], uy = x[pb + 1] - x[pa + 1], uz = x[pb + 2] - x[pa + 2];
      const vx = x[pc] - x[pa], vy = x[pc + 1] - x[pa + 1], vz = x[pc + 2] - x[pa + 2];
      let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const tc = this.centroid(e.tet);
      if (nx * (cx - tc[0]) + ny * (cy - tc[1]) + nz * (cz - tc[2]) < 0) { nx = -nx; ny = -ny; nz = -nz; }
      const nl = Math.hypot(nx, ny, nz) || 1;
      nx /= nl; ny /= nl; nz /= nl;
      const speed = Math.min(4, 1.2 * Math.sqrt(Math.max(0, drive)) * 3 * (0.4 + f.base.flow));
      let made = 0;
      while (s.pending >= this.vp && this.spill.n < this.spill.cap) {
        s.pending -= this.vp;
        const k = this.spill.n++, o = k * 3, r = this.radius;
        const j = () => (this.rand() - 0.5) * r * 0.8;
        this.spill.x[o] = cx + nx * r * 1.2 + j(); this.spill.x[o + 1] = cy + ny * r * 1.2 + j(); this.spill.x[o + 2] = cz + nz * r * 1.2 + j();
        this.spill.v[o] = nx * speed; this.spill.v[o + 1] = ny * speed; this.spill.v[o + 2] = nz * speed;
        this.spill.comp[k] = head.comp; this.spill.stuck[k] = -1; this.spill.age[k] = 0;
        made++;
      }
      if (made) bus.emit('Spill', cx, cy, cz, Math.min(1, s.out / Math.max(1e-6, s.v0)), made * this.vp, speed, 0, head.comp);
    } else if (g > 0) {
      const e = this.nextExit(s, open), c = this.centroid(e.tet);
      bus.emit('Spill', c[0], c[1], c[2], Math.min(1, s.out / Math.max(1e-6, s.v0)), g, 0, 3, head.comp);
    }
  }

  /** Open exits take turns passing particles. */
  private nextExit(s: SacState, open: number): Exit {
    let k = this.turn++ % open;
    for (const e of s.exits) if (e.open && k-- === 0) return e;
    return s.exits[0];
  }
  private turn = 0;

  /** Fluid moving inside the sacs: mean node speed relative to the body, times the fluid volume. */
  private slosh(): number {
    const v = this.body.v;
    let tot = 0;
    for (const s of this.sacs) {
      if (s.into >= 0) continue;
      const N = s.group.nodes;
      if (!N.length) continue;
      let mx = 0, my = 0, mz = 0;
      for (let j = 0; j < N.length; j++) { const o = N[j] * 3; mx += v[o]; my += v[o + 1]; mz += v[o + 2]; }
      mx /= N.length; my /= N.length; mz /= N.length;
      let e = 0;
      for (let j = 0; j < N.length; j++) { const o = N[j] * 3; e += Math.hypot(v[o] - mx, v[o + 1] - my, v[o + 2] - mz); }
      let liquid = 0;
      for (const c of s.contents) liquid += c.liquid;
      tot += (e / N.length) * liquid;
    }
    return tot;
  }

  // --- Spilled particles ---------------------------------------------------------------------------------------

  private particles(dt: number, bus: EventBus, time: number): void {
    const P = this.spill, x = P.x, v = P.v, prev = P.prev, r = this.radius, n = P.n;
    this.surfaceGrid();
    this.impacts.length = 0;
    const g = GRAVITY;
    for (let i = 0; i < n; i++) {
      const o = i * 3;
      P.age[i] += dt;
      prev[o] = x[o]; prev[o + 1] = x[o + 1]; prev[o + 2] = x[o + 2];
      const pr = this.props[P.comp[i]];
      if (P.stuck[i] < 0) P.nrm[o] = P.nrm[o + 1] = P.nrm[o + 2] = 0;
      else {
        // Rides its surface triangle (turns and stretches with the toy) and creeps downhill, slower the thicker
        // it is; a filling with a real yield stress (cream, slime) stays where it is.
        this.ride(i, FLUID.creep * (1 - pr.visc) * dt);
        if (P.stuck[i] >= 0) continue;
        v[o] = v[o + 1] = v[o + 2] = 0;
        continue;
      }
      const damp = Math.exp(-(0.4 + pr.visc * 3) * dt);
      v[o] *= damp; v[o + 1] = (v[o + 1] - g * dt) * damp; v[o + 2] *= damp;
      x[o] += v[o] * dt; x[o + 1] += v[o + 1] * dt; x[o + 2] += v[o + 2] * dt;
    }
    for (let it = 0; it < 2; it++) {
      this.pairs(r);
      for (let i = 0; i < n; i++) if (P.stuck[i] < 0) { this.table(i, r, dt, it === 0); this.toy(i, r, it === 0); this.fingers(i, r); }
    }
    for (let i = 0; i < n; i++) {
      if (P.stuck[i] >= 0) continue;
      const o = i * 3;
      v[o] = (x[o] - prev[o]) / dt; v[o + 1] = (x[o + 1] - prev[o + 1]) / dt; v[o + 2] = (x[o + 2] - prev[o + 2]) / dt;
      const sp = Math.hypot(v[o], v[o + 1], v[o + 2]);
      if (sp > 30) { const k = 30 / sp; v[o] *= k; v[o + 1] *= k; v[o + 2] *= k; }
    }
    // The strongest few impacts this step.
    this.impacts.sort((a, b) => b.e - a.e);
    for (const m of this.impacts.slice(0, 4)) bus.emit('FluidImpact', m.x, m.y, m.z, m.e, this.vp, m.s, m.surf, m.m);
    void time;
  }

  private table(i: number, r: number, dt: number, first: boolean): void {
    const P = this.spill, x = P.x, o = i * 3, y0 = this.body.floorY + r;
    if (x[o + 1] >= y0) return;
    const vy = (x[o + 1] - P.prev[o + 1]) / dt;
    x[o + 1] = y0;
    P.nrm[o] = 0; P.nrm[o + 1] = 1; P.nrm[o + 2] = 0;
    const pr = this.props[P.comp[i]];
    // Friction / stickiness on the mat: tangential motion this step is mostly undone.
    const keep = pr.grain ? 0.6 : 1 - Math.min(0.95, 0.35 + pr.stick * 0.6 + pr.visc * 0.3);
    x[o] = P.prev[o] + (x[o] - P.prev[o]) * keep;
    x[o + 2] = P.prev[o + 2] + (x[o + 2] - P.prev[o + 2]) * keep;
    if (first && vy < -2.5) this.impacts.push({ x: x[o], y: x[o + 1], z: x[o + 2], e: Math.min(1, -vy / 25), s: -vy, m: P.comp[i], surf: 1 });
  }

  /** Fingers and pads push loose filling aside. */
  private fingers(i: number, r: number): void {
    const x = this.spill.x, o = i * 3;
    for (const c of this.body.contactors) {
      if (!c.active) continue;
      if (c.shape) {
        const d = c.dist(x[o], x[o + 1], x[o + 2], this.fdir), R = c.radius + r;
        if (d < R) { const k = Math.min(R - d, 0.6 * r); x[o] += this.fdir[0] * k; x[o + 1] += this.fdir[1] * k; x[o + 2] += this.fdir[2] * k; }
        continue;
      }
      const dx = x[o] - c.cx, dy = x[o + 1] - c.cy, dz = x[o + 2] - c.cz, R = c.radius + r;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 >= R * R || d2 < 1e-10) continue;
      // Not a full correction in one go: a finger landing on a puddle squeezes it out instead of firing it away.
      const d = Math.sqrt(d2), k = Math.min(R - d, 0.6 * r) / d;
      x[o] += dx * k; x[o + 1] += dy * k; x[o + 2] += dz * k;
    }
  }

  /** Physics surface triangles in a uniform grid (current positions). */
  private surfaceGrid(): void {
    const S = this.body.surf, x = this.body.x, G = this.triGrid;
    G.clear();
    // A particle looks only into its own cell, so triangles are filed with its reach (coating and radius) added.
    const c = 0.25, m = this.radius + 0.07;
    for (let t = 0; t < S.length; t += 3) {
      const a = S[t] * 3, b = S[t + 1] * 3, d = S[t + 2] * 3;
      const x0 = Math.floor((Math.min(x[a], x[b], x[d]) - m) / c), x1 = Math.floor((Math.max(x[a], x[b], x[d]) + m) / c);
      const y0 = Math.floor((Math.min(x[a + 1], x[b + 1], x[d + 1]) - m) / c), y1 = Math.floor((Math.max(x[a + 1], x[b + 1], x[d + 1]) + m) / c);
      const z0 = Math.floor((Math.min(x[a + 2], x[b + 2], x[d + 2]) - m) / c), z1 = Math.floor((Math.max(x[a + 2], x[b + 2], x[d + 2]) + m) / c);
      for (let i = x0; i <= x1; i++) for (let j = y0; j <= y1; j++) for (let k = z0; k <= z1; k++) {
        const key = ((i + 512) * 1024 + (j + 512)) * 1024 + (k + 512);
        let l = G.get(key);
        if (!l) { l = []; G.set(key, l); }
        l.push(t);
      }
    }
  }

  /** Pushes a particle out of the toy along the nearest surface triangle; slow sticky particles stick. */
  private toy(i: number, r: number, first: boolean): void {
    const P = this.spill, p = P.x, o = i * 3, S = this.body.surf, x = this.body.x, c = 0.25;
    const key = ((Math.floor(p[o] / c) + 512) * 1024 + (Math.floor(p[o + 1] / c) + 512)) * 1024 + (Math.floor(p[o + 2] / c) + 512);
    const list = this.triGrid.get(key);
    if (!list) return;
    let best = Infinity, bt = -1, bnx = 0, bny = 0, bnz = 0, b1 = 0, b2 = 0, reach = r;
    for (const t of list) {
      const a = S[t] * 3, b = S[t + 1] * 3, d = S[t + 2] * 3;
      const ux = x[b] - x[a], uy = x[b + 1] - x[a + 1], uz = x[b + 2] - x[a + 2];
      const vx = x[d] - x[a], vy = x[d + 1] - x[a + 1], vz = x[d + 2] - x[a + 2];
      let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const nl = Math.hypot(nx, ny, nz) || 1;
      nx /= nl; ny /= nl; nz /= nl;
      const sd = (p[o] - x[a]) * nx + (p[o + 1] - x[a + 1]) * ny + (p[o + 2] - x[a + 2]) * nz;
      const R = r + Math.max(this.coat(S[t]), this.coat(S[t + 1]), this.coat(S[t + 2]));
      if (sd > R || sd < -3 * r) continue;
      // Inside the triangle's prism?
      const qx = p[o] - sd * nx - x[a], qy = p[o + 1] - sd * ny - x[a + 1], qz = p[o + 2] - sd * nz - x[a + 2];
      const uu = ux * ux + uy * uy + uz * uz, uv = ux * vx + uy * vy + uz * vz, vv = vx * vx + vy * vy + vz * vz;
      const qu = qx * ux + qy * uy + qz * uz, qv = qx * vx + qy * vy + qz * vz;
      const den = uu * vv - uv * uv;
      if (den < 1e-12) continue;
      const s1 = (vv * qu - uv * qv) / den, s2 = (uu * qv - uv * qu) / den;
      if (s1 < -0.15 || s2 < -0.15 || s1 + s2 > 1.15) continue;
      if (Math.abs(sd) < Math.abs(best)) { best = sd; bt = t; bnx = nx; bny = ny; bnz = nz; b1 = s1; b2 = s2; reach = R; }
    }
    if (bt < 0 || best >= reach) return;
    const push = reach - best;
    P.nrm[o] = bnx; P.nrm[o + 1] = bny; P.nrm[o + 2] = bnz;
    p[o] += bnx * push; p[o + 1] += bny * push; p[o + 2] += bnz * push;
    const pr = this.props[P.comp[i]];
    const vx = p[o] - P.prev[o], vy = p[o + 1] - P.prev[o + 1], vz = p[o + 2] - P.prev[o + 2];
    const vn = vx * bnx + vy * bny + vz * bnz;
    if (first && P.age[i] > 0.05) {
      const sp = -(P.v[o] * bnx + P.v[o + 1] * bny + P.v[o + 2] * bnz);
      if (sp > 2.5) this.impacts.push({ x: p[o], y: p[o + 1], z: p[o + 2], e: Math.min(1, sp / 25), s: sp, m: P.comp[i], surf: 0 });
    }
    // Tangential friction against the toy.
    const keep = 1 - Math.min(0.9, 0.2 + pr.stick * 0.7);
    p[o] = P.prev[o] + (vx - vn * bnx) * keep + vn * bnx;
    p[o + 1] = P.prev[o + 1] + (vy - vn * bny) * keep + vn * bny;
    p[o + 2] = P.prev[o + 2] + (vz - vn * bnz) * keep + vn * bnz;
    if (first && pr.stick >= 0.55 && P.age[i] > 0.05 && p[o + 1] > this.body.floorY + r * 1.2 && !(bny < -0.6 && pr.visc < 1)) {
      P.stuck[i] = bt;
      P.off[o] = b1; P.off[o + 1] = b2; P.off[o + 2] = reach;
    }
  }

  /** Corner, edges and unit normal of a surface triangle (current positions) into this.tf. */
  private frame(t: number): Float64Array {
    const S = this.body.surf, x = this.body.x, F = this.tf, a = S[t] * 3, b = S[t + 1] * 3, d = S[t + 2] * 3;
    for (let k = 0; k < 3; k++) { F[k] = x[a + k]; F[3 + k] = x[b + k] - x[a + k]; F[6 + k] = x[d + k] - x[a + k]; }
    const nx = F[4] * F[8] - F[5] * F[7], ny = F[5] * F[6] - F[3] * F[8], nz = F[3] * F[7] - F[4] * F[6], l = Math.hypot(nx, ny, nz) || 1;
    F[9] = nx / l; F[10] = ny / l; F[11] = nz / l;
    return F;
  }
  private readonly tf = new Float64Array(12);
  private readonly fdir = new Float64Array(3);

  /** Moves a stuck particle with its triangle, `creep` further downhill; off the triangle's edge it comes loose. */
  private ride(i: number, creep: number): void {
    const P = this.spill, x = P.x, o = i * 3, F = this.frame(P.stuck[i]), hh = P.off[o + 2];
    let s1 = P.off[o], s2 = P.off[o + 1];
    if (creep > 0) {
      // Gravity's part along the surface: -y minus its normal component.
      const gx = F[10] * F[9], gy = F[10] * F[10] - 1, gz = F[10] * F[11];
      const uu = F[3] * F[3] + F[4] * F[4] + F[5] * F[5], uv = F[3] * F[6] + F[4] * F[7] + F[5] * F[8], vv = F[6] * F[6] + F[7] * F[7] + F[8] * F[8];
      const qu = gx * F[3] + gy * F[4] + gz * F[5], qv = gx * F[6] + gy * F[7] + gz * F[8], den = uu * vv - uv * uv;
      if (den > 1e-12) { s1 += (creep * (vv * qu - uv * qv)) / den; s2 += (creep * (uu * qv - uv * qu)) / den; }
      P.off[o] = s1; P.off[o + 1] = s2;
    }
    for (let k = 0; k < 3; k++) { x[o + k] = F[k] + s1 * F[3 + k] + s2 * F[6 + k] + hh * F[9 + k]; P.nrm[o + k] = F[9 + k]; }
    // Crossed onto the next triangle (it sticks again there), reached the table, or hangs under an overhang and drips.
    if (s1 < -0.15 || s2 < -0.15 || s1 + s2 > 1.15 || x[o + 1] < this.body.floorY + this.radius || (creep > 0 && F[10] < -0.6)) P.stuck[i] = -1;
  }

  /** Particle-particle separation, cohesion and viscosity (one pass over a uniform grid). */
  private pairs(r: number): void {
    const P = this.spill, x = P.x, n = P.n, G = this.pairGrid, c = 2 * r;
    G.clear();
    const keyOf = (i: number, j: number, k: number) => ((i + 2048) * 4096 + (j + 2048)) * 4096 + (k + 2048);
    for (let i = 0; i < n; i++) {
      const key = keyOf(Math.floor(x[i * 3] / c), Math.floor(x[i * 3 + 1] / c), Math.floor(x[i * 3 + 2] / c));
      let l = G.get(key);
      if (!l) { l = []; G.set(key, l); }
      l.push(i);
    }
    const d0 = 2 * r * 0.92;
    for (let i = 0; i < n; i++) {
      const o = i * 3;
      const ci = Math.floor(x[o] / c), cj = Math.floor(x[o + 1] / c), ck = Math.floor(x[o + 2] / c);
      const pi = this.props[P.comp[i]];
      for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let d = -1; d <= 1; d++) {
        const l = G.get(keyOf(ci + a, cj + b, ck + d));
        if (!l) continue;
        for (const j of l) {
          if (j <= i) continue;
          const q = j * 3;
          const dx = x[q] - x[o], dy = x[q + 1] - x[o + 1], dz = x[q + 2] - x[o + 2];
          const dist = Math.hypot(dx, dy, dz);
          if (dist >= c * 1.3 || dist < 1e-7) continue;
          const pj = this.props[P.comp[j]];
          const wi = P.stuck[i] >= 0 ? 0 : 1, wj = P.stuck[j] >= 0 ? 0 : 1;
          if (wi + wj === 0) continue;
          let corr = 0;
          if (dist < d0) corr = (d0 - dist) * 0.5;
          else if (!pi.grain && !pj.grain) corr = -(dist - d0) * 0.06 * (pi.stick + pj.stick); // cohesion
          if (corr !== 0) {
            const k = corr / dist / (wi + wj);
            x[o] -= dx * k * wi; x[o + 1] -= dy * k * wi; x[o + 2] -= dz * k * wi;
            x[q] += dx * k * wj; x[q + 1] += dy * k * wj; x[q + 2] += dz * k * wj;
          }
          // On top of filling that sticks to the toy: dragged along by it, more the thicker it is, so a thick heap
          // sags and creeps down slowly while a thin one runs off.
          if (wi !== wj) {
            const m = wi ? o : q, k = wi ? q : o, drag = Math.min(0.5, 0.55 * pi.visc * pj.visc);
            for (let e = 0; e < 3; e++) x[m + e] += ((x[k + e] - P.prev[k + e]) - (x[m + e] - P.prev[m + e])) * drag;
          }
          // Viscosity: the pair's motion this step moves toward their mean.
          const vis = 0.5 * (pi.visc + pj.visc) * 0.25;
          if (vis > 0 && wi && wj) {
            const mi = [x[o] - P.prev[o], x[o + 1] - P.prev[o + 1], x[o + 2] - P.prev[o + 2]];
            const mj = [x[q] - P.prev[q], x[q + 1] - P.prev[q + 1], x[q + 2] - P.prev[q + 2]];
            for (let e = 0; e < 3; e++) { const dm = (mj[e] - mi[e]) * vis * 0.5; x[o + e] += dm; x[q + e] -= dm; }
          }
        }
      }
    }
  }

  /** Fluid volume (liquid and gas) that has left the toy. */
  lost(): number {
    let now = 0, start = 0;
    for (const s of this.sacs) {
      for (const c of s.contents) now += c.liquid + c.gas;
      start += s.start;
    }
    return Math.max(0, start - now);
  }

  /** How to draw and voice each fluid compartment. */
  statics(): FluidStatics[] {
    return this.structure.comps.map((c) => ({
      color: hexRGB(c.color), translucency: c.fill.translucency, gloss: c.fill.base.gloss, kind: c.fill.base.kind, gas: c.fill.gas,
      type: c.fill.type, grain: c.fill.base.grain, voice: c.fill.base.voice, capsule: c.capsule, inner: c.inner,
    }));
  }

  /** How much is left of what a sac brought into the one it runs into. */
  private share(s: SacState): number {
    const c = this.rootOf(s.id).contents.find((q) => q.comp === s.comp);
    return c ? (c.liquid + c.gas) / Math.max(1e-9, c.made) : 0;
  }

  /** Per-sac state for the HUD, audio and view. */
  meta(): SacMeta[] {
    return this.sacs.map((s) => {
      let now = 0;
      for (const c of s.contents) now += c.liquid + c.gas;
      const rise = Number.isNaN(s.Prest) ? 0 : s.P - s.Prest;
      return { load: s.burst ? 1 : Math.max(0, rise) / Math.max(1e-3, s.burstP), fill: s.into >= 0 ? this.share(s) : s.start > 0 ? now / s.start : 0, burst: s.burst, open: s.out > 0, merged: s.into >= 0 };
    });
  }

  /** Liquid still inside per sac (for the HUD and tests). */
  inside(): number { let v = 0; for (const s of this.sacs) for (const c of s.contents) v += c.liquid; return v; }
  /** Liquid that left (particles + not yet emitted). */
  spilledVolume(): number { let p = 0; for (const s of this.sacs) p += s.pending; return this.spill.n * this.vp + p; }
}
