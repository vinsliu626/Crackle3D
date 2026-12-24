// Hand tools: kneading palms, twist, rolling ball, roller, press plate, knife, needle, peeling fingers, scraper,
// tweezers and the squeeze that pushes filling out. Each has its own shape and force range and works on the toy only
// through the simulation: contactors and grabs with limited force, cuts and punctures that change the mesh and its
// stiffness, shell bonds that tear. The pointer says where the hand is and how hard it pushes; everything else
// comes from how the material answers.
import type { World } from './world';
import type { Contactor } from './softbody';
import type { Fragment } from './fragments';
import { GRAVITY, Shape } from './softbody';
import { FINGER_FORCE, FingerTool, SqueezeTool, type Ray } from './tools';
import { TOOLS, type ToolName, type ToolPose } from './protocol';
import type { CutRegion } from '../geometry/capmesh';

type V3 = [number, number, number];
const HIT = new Float64Array(10);
const dot = (a: ArrayLike<number>, b: ArrayLike<number>) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = (v: V3): V3 => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
/** v without its part along the unit vector n. */
const flat = (v: V3, n: ArrayLike<number>): V3 => { const s = dot(v, n); return [v[0] - n[0] * s, v[1] - n[1] * s, v[2] - n[2] * s]; };
/** World direction -> made shape: the inverse of the toy's rotation. */
function unturn(q: ArrayLike<number>, v: V3): V3 {
  const x = -q[0], y = -q[1], z = -q[2], w = q[3];
  const tx = 2 * (y * v[2] - z * v[1]), ty = 2 * (z * v[0] - x * v[2]), tz = 2 * (x * v[1] - y * v[0]);
  return [v[0] + w * tx + y * tz - z * ty, v[1] + w * ty + z * tx - x * tz, v[2] + w * tz + x * ty - y * tx];
}

const BLADE = {
  /** Half length of the edge that is in the material, and how wide it holds the cut open. */
  half: 0.34, gap: 0.05,
  /** Deepening per second at full pressure in a core of tensile strength 1, and what sliding the blade adds. */
  press: 0.95, slice: 0.42,
  /** The mesh is split each time the edge has gone this much further. */
  step: 0.11,
};
/** `press`: the dimple around the point before it goes in. A contact as thin as the needle itself would slip between the nodes of the mesh. */
const NEEDLE = { r: 0.035, press: 0.11, speed: 1.5 };
/** Deepest a press plate goes, as a share of the toy's height. */
const PLATE_REACH = 0.72;

export class HandTools {
  private tool: ToolName | null = null;
  private press: FingerTool | null = null;
  private palm: FingerTool | null = null;
  private squeeze: SqueezeTool;
  private released: FingerTool[] = [];
  private F: V3 = [0, 0, -1]; private R: V3 = [1, 0, 0];
  private p0: V3 = [0, 0, 0]; private at: V3 = [0, 0, 0];
  private ray0: Ray | null = null;
  private held: Fragment | null = null; private hv: V3 = [0, 0, 0];
  private t = 0; private s = 0;
  private get pose_(): ToolPose | null { return this.w.tool; }
  private set pose_(v: ToolPose | null) { this.w.tool = v; }
  // Knife.
  private cutting = false; private bladeSet = false; private rest0: V3 = [0, 0, 0]; private bu: V3 = [1, 0, 0]; private bf: V3 = [0, 0, -1];
  private wu: V3 = [1, 0, 0]; private wd: V3 = [0, 0, -1];
  private region: CutRegion = { u0: 0, u1: 0, v1: 0 }; private done: CutRegion = { u0: 0, u1: 0, v1: 0 }; private u = 0; private vEnd = 1; private span = [-1, 1];
  /** Work a sharp edge has done on the surface: sawing or leaning on it gets through in the end. */
  private bite = 0;
  // Needle.
  private inside = false; private tip = 0; private path: number[] = []; private lastTet = -1; private through = false;
  // Peeling.
  private from: V3 = [0, 0, 0]; private patch: [number, number] | null = null; private peelR = 0;
  // Twist.
  private axis: V3 = [0, 1, 0]; private ang = 0; private ring: { i: number; x: number; y: number; z: number }[][] = [[], []];
  // Plate.
  private vs = 0; private y = 0;
  private scraped = 0;

  constructor(private w: World) { this.squeeze = new SqueezeTool(w, 2, 3); }

  /** Working, or still lifting off. */
  get busy(): boolean { return this.tool !== null || this.released.length > 0; }
  get active(): boolean { return this.tool !== null; }

  begin(tool: ToolName, ray: Ray, f: V3, r: V3, outside = false): boolean {
    this.end(); this.settle(); this.outside = outside;
    const w = this.w, E = w.extent();
    this.F = f; this.R = r; this.t = 0; this.s = 0; this.scraped = 0; this.bite = 0;
    const d = w.raycast(ray.ox, ray.oy, ray.oz, ray.dx, ray.dy, ray.dz, HIT);
    if (tool === 'tweezers') {
      // Whatever lies nearer to the eye: a loose piece, or the toy.
      const f0 = w.frags.pick(ray.ox, ray.oy, ray.oz, ray.dx, ray.dy, ray.dz, 0.09, d < 0 ? 40 : d + 0.1);
      if (f0) { this.take(f0); this.start(tool, ray, [f0.pos[0], f0.pos[1], f0.pos[2]]); return true; }
    }
    if (d < 0) return false;
    const p: V3 = [HIT[0], HIT[1], HIT[2]];
    this.start(tool, ray, p);
    this.rest0 = [HIT[6], HIT[7], HIT[8]];
    switch (tool) {
      case 'knead': {
        // One palm where the pointer is, the other on the far side; they push against each other and shear the toy.
        this.press = new FingerTool(w, 0, 0.42, { force: 1.5, mu: 0.5, hidden: true, reach: 0.8 });
        this.palm = new FingerTool(w, 1, 0.42, { force: 1.5, mu: 0.5, hidden: true, reach: 0.8 });
        if (!this.press.begin(ray)) return this.fail();
        this.palm.begin(this.mirror(p, ray));
        break;
      }
      case 'ball': this.press = new FingerTool(w, 0, 0.3, { force: 1.5, mu: 0.03, hidden: true }); if (!this.press.begin(ray)) return this.fail(); break;
      case 'roller': {
        this.press = new FingerTool(w, 0, 0.2, { force: 3, mu: 0.03, half: E * 0.95, hidden: true, reach: 1.1 });
        if (!this.press.begin(ray)) return this.fail();
        this.press.setAxis(r[0], 0, r[2]);
        break;
      }
      case 'scrape': {
        this.press = new FingerTool(w, 0, 0.05, { force: 0.45, mu: 0.12, half: 0.26, hidden: true, reach: 0.35, skim: 0.07 });
        if (!this.press.begin(ray)) return this.fail();
        this.press.setAxis(r[0], r[1], r[2]);
        break;
      }
      case 'poke': this.press = new FingerTool(w, 0, NEEDLE.press, { force: 0.5, mu: 0.4, hidden: true, reach: 0.6 }); if (!this.press.begin(ray)) return this.fail(); this.inside = false; break;
      case 'cut': w.touchPiece(HIT[9]); this.bladeSet = this.cutting = false; this.u = 0; break;
      case 'plate': {
        const c = w.contactors[0], [cx, , cz] = w.center();
        w.touchPiece(HIT[9]);
        let top = -Infinity;
        const X = w.body.x, H = w.body.held;
        for (let i = 0; i < w.body.n; i++) if (!H || H[i]) top = Math.max(top, X[i * 3 + 1]);
        c.asSphere(); c.shape = Shape.Plate; c.hidden = true; c.radius = 0.06; c.half = E * 1.25; c.friction = 0.5;
        c.dirX = 0; c.dirY = -1; c.dirZ = 0; c.active = true;
        this.y = top + 0.075; this.vs = 0; this.s = this.y;
        c.setFrame(cx, this.y, cz, cx, this.y, cz); c.cx = cx; c.cy = this.y; c.cz = cz;
        break;
      }
      case 'extrude': {
        w.touchPiece(HIT[9]);
        // Two hands around the toy, pushing hardest where the pointer is; they go with the toy, so it cannot slip out.
        this.squeeze.radius = 0.55 * E; this.squeeze.force = 2.2; this.squeeze.follow = this.above(p[1]);
        this.squeeze.begin(r[0], r[2], 0.5);
        // Upright palms: tall enough that the toy is not wedged out over or under them.
        for (const c of [w.contactors[2], w.contactors[3]]) { c.shape = Shape.Capsule; c.half = 0.4 * E; c.axX = 0; c.axY = 1; c.axZ = 0; }
        break;
      }
      case 'twist': if (!this.grip()) return this.fail(); break;
      case 'peel': case 'tweezers': w.touchPiece(HIT[9]); this.aim(HIT); break;
      default: return this.fail();
    }
    return true;
  }

  private start(tool: ToolName, ray: Ray, p: V3): void { this.tool = tool; this.ray0 = ray; this.p0 = p; this.at = [...p]; this.from = [...p]; }
  private fail(): boolean { this.tool = null; this.press = this.palm = null; this.pose_ = null; return false; }

  end(): void {
    const w = this.w, t = this.tool;
    if (!t) return;
    this.tool = null; this.pose_ = null;
    w.toolState.kind = 0; w.toolState.speed = w.toolState.force = 0;
    for (const f of [this.press, this.palm]) if (f) {
      if (t === 'poke' && this.inside) f.c.active = false;
      else { f.end(); this.released.push(f); }
    }
    this.press = this.palm = null;
    if (t === 'plate') w.contactors[0].active = false;
    if (t === 'extrude') this.squeeze.end();
    if (t === 'cut') { w.contactors[0].active = false; w.body.pairGap.fill(0); w.cutter.end(); }
    if (t === 'twist' || t === 'peel' || t === 'tweezers') for (const g of w.grabs) g.active = false;
    if (t === 'twist') w.holding = true;
    this.drop();
    this.patch = null; this.inside = false;
  }

  /** Tools that were let go finish lifting off. */
  private settle(): void { for (const f of this.released) f.c.active = false; this.released.length = 0; }

  /** Once per physics step, before World.step. */
  update(ray: Ray | null, p: number, dt: number): void {
    if (this.released.length) {
      for (const f of this.released) f.update(null, 0, dt);
      if (!this.tool) this.released = this.released.filter((f) => f.releasing > 0);
    }
    const w = this.w, tool = this.tool;
    if (!tool) return;
    this.t += dt;
    if (!ray) ray = this.ray0!;
    const q = this.onPlane(ray, this.p0), mv: V3 = [q[0] - this.at[0], q[1] - this.at[1], q[2] - this.at[2]], speed = Math.hypot(mv[0], mv[1], mv[2]) / dt;
    this.at = q;
    let force = 0, sound = speed;
    switch (tool) {
      case 'knead': {
        this.press!.update(ray, p, dt);
        this.palm!.update(this.mirror(q, ray), p, dt);
        force = this.load(this.press!.c, 1.5);
        this.show(this.press!.c, this.press!.dir, this.R, 0);
        break;
      }
      case 'ball': case 'roller': {
        const f = this.press!, c = f.c, x = c.ex, y = c.ey, z = c.ez;
        f.update(ray, p, dt);
        const dx = c.ex - x, dy = c.ey - y, dz = c.ez - z;
        // Rolls without slipping: it turns by what it moves across its axis.
        const D = f.dir, ax: V3 = tool === 'roller' ? [c.axX, c.axY, c.axZ] : this.R, fw: V3 = [D[1] * ax[2] - D[2] * ax[1], D[2] * ax[0] - D[0] * ax[2], D[0] * ax[1] - D[1] * ax[0]];
        const roll = dx * fw[0] + dy * fw[1] + dz * fw[2];
        this.s += roll / c.radius; sound = Math.abs(roll) / dt;
        force = this.load(c, tool === 'roller' ? 3 : 1.5);
        this.show(c, D, ax, this.s);
        break;
      }
      case 'scrape': this.scrape(ray, p, dt); return;
      case 'plate': force = this.plate(p, dt); break;
      case 'extrude': {
        this.squeeze.follow = this.above(q[1]);
        this.squeeze.update(p, dt);
        force = Math.max(this.load(w.contactors[2], 2), this.load(w.contactors[3], 2));
        const c = w.contactors[2];
        this.show(c, [this.R[0], 0, this.R[2]], [0, 1, 0], Math.abs(c.cx - w.contactors[3].cx) + Math.abs(c.cz - w.contactors[3].cz));
        break;
      }
      case 'twist': force = this.twist(q, p, dt); break;
      case 'cut': this.knife(ray, q, p, dt); return;
      case 'poke': this.needle(ray, p, dt); return;
      case 'peel': case 'tweezers': force = this.pull(ray, q, p, dt); break;
    }
    this.report(sound, force);
  }

  private report(speed: number, force: number): void {
    const s = this.w.toolState;
    s.kind = this.tool ? TOOLS.indexOf(this.tool) : 0; s.speed = speed; s.force = Math.min(1, force);
  }
  private show(c: { cx: number; cy: number; cz: number }, d: V3, a: V3, s: number): void { this.pose_ = { kind: this.tool!, p: [c.cx, c.cy, c.cz], d: [...d], a: [...a], s }; }
  private load(c: Contactor, k: number): number { return Math.hypot(c.fx, c.fy, c.fz) / (FINGER_FORCE.k * this.w.body.restVolume * GRAVITY * k); }
  /** Height of a point above the toy's middle, within what two hands around it can reach. */
  private above(y: number): number { const E = this.w.extent(); return Math.max(-0.2 * E, Math.min(0.2 * E, (y - this.w.center()[1]) * 0.4)); }

  /** The pointer on the plane through \`c\` that faces the camera. */
  private onPlane(r: Ray, c: V3): V3 {
    const F = this.F, den = r.dx * F[0] + r.dy * F[1] + r.dz * F[2];
    if (Math.abs(den) < 1e-4) return [...this.at];
    const t = ((c[0] - r.ox) * F[0] + (c[1] - r.oy) * F[1] + (c[2] - r.oz) * F[2]) / den;
    return [r.ox + r.dx * t, r.oy + r.dy * t, r.oz + r.dz * t];
  }

  /** The same place on the far side of the toy, seen from behind. */
  private mirror(p: V3, r: Ray): Ray {
    const [cx, cy, cz] = this.w.center(), k = 5;
    const o = flat([p[0] - cx, p[1] - cy, p[2] - cz], [r.dx, r.dy, r.dz]);
    return { ox: cx - o[0] + r.dx * k, oy: cy - o[1] + r.dy * k, oz: cz - o[2] + r.dz * k, dx: -r.dx, dy: -r.dy, dz: -r.dz };
  }

  /**
   * How much a sharp tool has to push before the surface gives here, as a share of a finger's strongest press:
   * the coats that are still on (E x thickness x breaking strain) and the core's tensile strength.
   */
  private strength(rest: ArrayLike<number>): { surface: number; core: number; shell: boolean } {
    const w = this.w, core = w.structure.mats[0].tensile;
    let s = 0;
    if (w.hasShell) for (const L of w.layers) {
      const t = w.tileAt(L.index, rest[0], rest[1], rest[2]), m = L.shell.matOf(t);
      if (L.shell.coated[t] && L.shell.attached[t]) s += (m.E * L.shell.h[t] * m.critStrain) / 1000;
    }
    return { surface: s, core, shell: s > 0 };
  }

  /** Has a sharp edge or point pressed with `react` got through a surface that takes `need`? */
  private bites(react: number, need: number, slide: number, dt: number): boolean {
    const x = react / Math.min(0.5, need);
    this.bite += x * x * (1 + slide) * dt;
    return x > 1.2 || this.bite > 0.5;
  }

  // --- Plate ------------------------------------------------------------------------------------------------------

  private plate(p: number, dt: number): number {
    const w = this.w, c = w.contactors[0], [cx, , cz] = w.center(), k = 4.5;
    const Fmax = FINGER_FORCE.k * w.body.restVolume * GRAVITY * k, react = Math.max(0, c.fy);
    this.vs += ((3 * (p * Fmax - react)) / Fmax - this.vs) * 0.3;
    this.vs = Math.max(-2, Math.min(2, this.vs));
    const B = w.asset.bounds, low = w.body.floorY + (B.max[1] - B.min[1]) * (1 - PLATE_REACH);
    const y = Math.max(low, this.y - this.vs * dt);
    c.setFrame(c.ex, this.y, c.ez, c.ex + (cx - c.ex) * 0.2, y, c.ez + (cz - c.ez) * 0.2);
    this.y = y;
    this.show(c, [0, -1, 0], [1, 0, 0], c.half);
    return react / Fmax;
  }

  // --- Twist ------------------------------------------------------------------------------------------------------

  /** Two hands: one around the upper part, one around the lower. */
  private grip(): boolean {
    const w = this.w, X = w.body.x, H = w.body.held, [cx, , cz] = w.center();
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < w.body.n; i++) if (!H || H[i]) { lo = Math.min(lo, X[i * 3 + 1]); hi = Math.max(hi, X[i * 3 + 1]); }
    const h = hi - lo;
    for (let k = 0; k < 2; k++) {
      const g = w.grabs[k];
      g.nodes.length = 0; g.ox.length = 0; g.oy.length = 0; g.oz.length = 0; g.held.length = 0;
      this.ring[k] = [];
      for (let i = 0; i < w.body.n; i++) {
        if (H && !H[i]) continue;
        const y = X[i * 3 + 1];
        if (k ? y > lo + h * 0.3 : y < hi - h * 0.32) continue;
        const o = { i, x: X[i * 3] - cx, y, z: X[i * 3 + 2] - cz };
        this.ring[k].push(o);
        g.nodes.push(i); g.ox.push(o.x); g.oy.push(o.y); g.oz.push(o.z); g.held.push(true);
      }
      if (g.nodes.length < 3) { w.grabs[0].active = w.grabs[1].active = false; return false; }
      g.active = true; g.released = 0; g.compliance = 6e-5; g.breakDistance = 0.3 + 0.3 * w.filler.stick; g.tx = cx; g.ty = 0; g.tz = cz;
    }
    this.axis = [cx, 0, cz]; this.ang = 0;
    w.holding = false;
    return true;
  }

  private twist(q: V3, p: number, dt: number): number {
    const w = this.w, g = w.grabs[0], E = w.extent();
    const want = Math.max(-3.4, Math.min(3.4, (dot([q[0] - this.p0[0], q[1] - this.p0[1], q[2] - this.p0[2]], this.R) / E) * 1.9));
    // The wrist turns until the toy resists as much as the hand can hold (more with more pressure).
    const slack = 0.05 + 0.17 * p, strain = Math.max(w.grabs[0].stretch, w.grabs[1].stretch);
    const lim = 5 * dt * Math.max(0, 1 - strain / slack);
    const d = want - this.ang, back = Math.sign(d) !== Math.sign(this.ang) && this.ang !== 0;
    const da = Math.max(-(back ? 5 * dt : lim), Math.min(back ? 5 * dt : lim, d));
    this.ang += da;
    const c = Math.cos(this.ang), s = Math.sin(this.ang);
    this.ring[0].forEach((o, k) => { g.ox[k] = c * o.x + s * o.z; g.oz[k] = -s * o.x + c * o.z; });
    let top = 0;
    for (const o of this.ring[0]) top += w.body.x[o.i * 3 + 1];
    top /= this.ring[0].length;
    if (!g.held.some(Boolean)) { this.grip(); }
    this.pose_ = { kind: 'twist', p: [this.axis[0], top, this.axis[2]], d: [0, 1, 0], a: [c, 0, -s], s: this.ang };
    this.report(Math.abs(da) / dt, strain / 0.22);
    return strain / 0.22;
  }

  // --- Scraper ----------------------------------------------------------------------------------------------------

  private scrape(ray: Ray, p: number, dt: number): void {
    const w = this.w, f = this.press!, c = f.c, x = c.ex, y = c.ey, z = c.ez;
    f.update(ray, Math.min(p, 0.8), dt);
    const mv = flat([c.ex - x, c.ey - y, c.ez - z], f.dir), dist = Math.hypot(mv[0], mv[1], mv[2]), D = f.dir;
    // The edge turns across the stroke, as a hand turns a scraper.
    if (dist > 0.004) {
      const a: V3 = [(D[1] * mv[2] - D[2] * mv[1]) / dist, (D[2] * mv[0] - D[0] * mv[2]) / dist, (D[0] * mv[1] - D[1] * mv[0]) / dist];
      const s = a[0] * c.axX + a[1] * c.axY + a[2] * c.axZ < 0 ? -1 : 1, k = 0.18;
      f.setAxis(c.axX + (a[0] * s - c.axX) * k, c.axY + (a[1] * s - c.axY) * k, c.axZ + (a[2] * s - c.axZ) * k);
    }
    const force = this.load(c, 0.45);
    if (c.touching && dist > 1e-4) {
      const v = 0.7 / dt, [surf, mat] = w.scrapeUnder(c, dist, force, mv[0] * v, mv[1] * v, mv[2] * v);
      this.scraped += dist;
      if (this.scraped > 0.05) {
        w.bus.emit('Scrape', c.cx, c.cy, c.cz, Math.min(1, 0.15 + force * 0.6 + Math.min(0.4, dist / dt / 8)), this.scraped, dist / dt, surf, mat);
        this.scraped = 0;
      }
    }
    this.show(c, D, [c.axX, c.axY, c.axZ], c.half);
    this.report(c.touching ? dist / dt : 0, force);
  }

  // --- Needle -----------------------------------------------------------------------------------------------------

  private needle(ray: Ray, p: number, dt: number): void {
    const w = this.w, f = this.press!, c = f.c, D = f.dir;
    const S = this.strength(this.rest0), Fmax = FINGER_FORCE.k * w.body.restVolume * GRAVITY * 0.5;
    if (!this.inside) {
      f.update(ray, p, dt);
      const react = Math.hypot(c.fx, c.fy, c.fz) / Fmax;
      if (this.bites(react, 0.04 + 0.1 * S.surface + 0.04 * S.core, 0, dt)) {
        // Through the surface: the point no longer pushes, it goes in where it stood.
        const d = w.raycast(c.cx - D[0] * 2, c.cy - D[1] * 2, c.cz - D[2] * 2, D[0], D[1], D[2], HIT);
        if (d < 0) return;
        this.p0 = [HIT[0], HIT[1], HIT[2]]; this.rest0 = [HIT[6], HIT[7], HIT[8]];
        w.pierce(HIT, NEEDLE.r, Math.min(1, 0.3 + react));
        c.active = false; this.inside = true; this.tip = 0.02; this.path = []; this.lastTet = -1; this.through = false;
      }
      this.pose_ = { kind: 'poke', p: [c.cx + D[0] * c.radius, c.cy + D[1] * c.radius, c.cz + D[2] * c.radius], d: D, a: this.R, s: 0 };
      this.report(0, react);
      return;
    }
    // Inside: pushing harder than the material holds drives it on; easing off leaves it where it is.
    const hold = 0.12 + 0.12 * S.core, v = (Math.max(0, p - hold) * NEEDLE.speed) / (0.5 + 0.5 * S.core), E = w.extent();
    const go = Math.min(this.tip + v * dt, E * 2.4), moved = go - this.tip;
    this.tip = go;
    if (moved > 0 && !this.through) {
      const at: V3 = [this.p0[0] + D[0] * go, this.p0[1] + D[1] * go, this.p0[2] + D[2] * go], t = w.tetAtPoint(at[0], at[1], at[2]);
      if (t >= 0 && t !== this.lastTet) { this.lastTet = t; w.pierceTet(t, this.path); }
      else if (t < 0 && this.lastTet >= 0 && go > 0.25) {
        // Out on the other side: a hole there too.
        const d = w.raycast(at[0] + D[0] * 0.3, at[1] + D[1] * 0.3, at[2] + D[2] * 0.3, -D[0], -D[1], -D[2], HIT);
        if (d >= 0 && d < 0.5) { w.pierce(HIT, NEEDLE.r, 0.4); this.through = true; }
      }
    }
    this.pose_ = { kind: 'poke', p: [this.p0[0] + D[0] * go, this.p0[1] + D[1] * go, this.p0[2] + D[2] * go], d: D, a: this.R, s: go };
    this.report(moved / dt, moved > 0 ? 0.35 + 0.2 * S.core : 0);
  }

  // --- Knife ------------------------------------------------------------------------------------------------------

  /** Lays the blade: its plane holds the line of sight and the stroke (or, held still, the vertical on screen). */
  private outside = false;
  private setBlade(ray: Ray, dir: V3): void {
    const w = this.w, q = w.body.bodyQ;
    const f = unit([this.ray0!.dx, this.ray0!.dy, this.ray0!.dz]), u = unit(flat(dir, f));
    this.wd = f; this.wu = u;
    this.bf = unit(unturn(q, f)); this.bu = unit(flat(unturn(q, u), this.bf));
    this.region = { u0: -BLADE.half, u1: BLADE.half, v1: 0 }; this.done = { u0: 0, u1: 0, v1: 0 }; this.u = 0;
    this.bladeSet = true; this.cutting = false;
    this.press = new FingerTool(w, 0, 0.1, { force: 1, mu: 0.05, half: BLADE.half, hidden: true, reach: 0.4 });
    if (this.press.begin(this.ray0!)) this.press.setAxis(u[0], u[1], u[2]);
    void ray;
  }

  private knife(ray: Ray, q: V3, p: number, dt: number): void {
    const w = this.w;
    if (!this.bladeSet) {
      const d: V3 = [q[0] - this.p0[0], q[1] - this.p0[1], q[2] - this.p0[2]];
      const up: V3 = [this.R[1] * this.F[2] - this.R[2] * this.F[1], this.R[2] * this.F[0] - this.R[0] * this.F[2], this.R[0] * this.F[1] - this.R[1] * this.F[0]];
      // Drawn in from beside the toy: the cut begins at its edge.
      if (Math.hypot(d[0], d[1], d[2]) > 0.09) { this.setBlade(ray, d); if (this.outside) this.region.u0 = -99; }
      else if (this.t > 0.45) this.setBlade(ray, up);
      this.pose_ = { kind: 'cut', p: [...this.p0], d: unit([this.ray0!.dx, this.ray0!.dy, this.ray0!.dz]), a: up, s: 0 };
      this.report(0, 0);
      return;
    }
    const f = this.press!, c = f.c, S = this.strength(this.rest0);
    // Where along the blade's line the hand is, in the made shape and in the world.
    const hit = w.raycast(ray.ox, ray.oy, ray.oz, ray.dx, ray.dy, ray.dz, HIT) >= 0;
    const uw = dot([q[0] - this.p0[0], q[1] - this.p0[1], q[2] - this.p0[2]], this.wu);
    const u = hit && this.cutting ? dot([HIT[6] - this.rest0[0], HIT[7] - this.rest0[1], HIT[8] - this.rest0[2]], this.bu) : uw;
    const slide = Math.min(6, Math.abs(u - this.u) / dt);
    this.u = u;
    const R = this.region;
    R.u0 = Math.min(R.u0, u - BLADE.half); R.u1 = Math.max(R.u1, u + BLADE.half);
    if (!hit) { if (uw > 0) R.u1 = 99; else R.u0 = -99; }
    const ue = this.cutting ? Math.max(this.span[0], Math.min(this.span[1], uw)) : uw;
    const at: V3 = [this.p0[0] + this.wu[0] * ue, this.p0[1] + this.wu[1] * ue, this.p0[2] + this.wu[2] * ue];
    if (!this.cutting) {
      // The edge catches on the surface and dents it until it breaks; drawing it along makes it bite sooner.
      f.update(this.shift(Math.max(-0.22, Math.min(0.22, uw))), 0.3 + 0.7 * p, dt);
      const react = this.load(c, 1), through = this.bites(react, 0.04 + 0.1 * S.surface + 0.035 * S.core, slide, dt);
      this.pose_ = { kind: 'cut', p: [c.cx, c.cy, c.cz], d: this.wd, a: this.wu, s: 0 };
      this.report(slide, react);
      if (!through) return;
      c.active = false;
      const [x, y, z] = this.rest0;
      if (!w.cutBegin({ p: [x, y, z], u: this.bu, f: this.bf }, f.hit[9])) { this.s = -1; return; }
      const e = w.cutter.extent();
      if (!e) return;
      this.cutting = true; this.region.v1 = Math.min(0, e.v0) + 0.02; this.vEnd = e.v1; this.span = [e.u0 - 0.15, e.u1 + 0.15];
      w.bus.emit('Cut', c.cx, c.cy, c.cz, Math.min(1, 0.4 + react * 0.5), BLADE.half, slide, S.shell ? 2 : 0, S.shell ? w.layers.length - 1 : 0);
    }
    // Through the material: deeper with pressure and with sliding, slower in tough stuff and through a coat.
    const tough = 0.45 + 0.55 * S.core + (R.v1 < 0.12 ? 0.3 * S.surface : 0);
    const v = (p * BLADE.press + Math.min(3, slide) * BLADE.slice) / tough;
    R.v1 = Math.min(this.vEnd + 0.2, R.v1 + v * dt);
    const D = this.done;
    if (R.v1 - D.v1 > BLADE.step || R.u0 < D.u0 - 0.14 || R.u1 > D.u1 + 0.14 || (R.v1 > this.vEnd && D.v1 <= this.vEnd)) {
      const r = w.cutAdvance({ ...R });
      this.done = { ...R };
      if (r.area > 0) {
        const m = w.structure.mats[0];
        w.bus.emit('Cut', at[0], at[1], at[2], Math.min(1, 0.2 + r.area * 0.8 + m.tensile * 0.08), Math.sqrt(r.area), slide + v, 0, 0);
      }
    }
    // The blade is as thick as it is: the cut stays open around it.
    const P = w.body.pairs, G = w.body.pairGap, X = w.asset.tet.nodes;
    for (let k = 0; k < G.length; k++) {
      const a = P[k * 2] * 3, uk = (X[a] - this.rest0[0]) * this.bu[0] + (X[a + 1] - this.rest0[1]) * this.bu[1] + (X[a + 2] - this.rest0[2]) * this.bu[2];
      const n = Math.abs(uk - u) / (BLADE.half * 1.6), want = n < 1 ? BLADE.gap * (1 - n * n * 0.6) : 0;
      G[k] += (want - G[k]) * 0.2;
    }
    const deep = Math.max(0, R.v1);
    this.pose_ = { kind: 'cut', p: [at[0] + this.wd[0] * deep, at[1] + this.wd[1] * deep, at[2] + this.wd[2] * deep], d: this.wd, a: this.wu, s: deep };
    this.report(slide + (R.v1 < this.vEnd ? v : 0), 0.3 + 0.5 * p);
  }

  /** The ray of the first touch, moved along the blade. */
  private shift(u: number): Ray { const r = this.ray0!, a = this.wu; return { ...r, ox: r.ox + a[0] * u, oy: r.oy + a[1] * u, oz: r.oz + a[2] * u }; }

  // --- Peeling fingers and tweezers -------------------------------------------------------------------------------

  /** Takes hold of the coat at a hit (or of a bit of the core where there is none). */
  private aim(hit: Float64Array): void {
    const w = this.w, g = w.grabs[0], X = w.body.x, one = this.tool === 'tweezers';
    this.patch = w.tileUnder(hit[6], hit[7], hit[8]);
    this.from = [hit[0], hit[1], hit[2]]; this.rest0 = [hit[6], hit[7], hit[8]];
    // Ductile coats come off in sheets, brittle ones in chips.
    const m = this.patch ? w.layers[this.patch[0]].shell.matOf(this.patch[1]) : null;
    this.peelR = !m || one ? 0 : 0.17 + 0.42 * Math.min(1, Math.max(m.peel, m.yieldRate));
    g.nodes.length = 0; g.ox.length = 0; g.oy.length = 0; g.oz.length = 0; g.held.length = 0;
    const R = one ? 0.17 : 0.24;
    let near = -1, nd = Infinity;
    const add = (i: number) => { g.nodes.push(i); g.ox.push(X[i * 3] - hit[0]); g.oy.push(X[i * 3 + 1] - hit[1]); g.oz.push(X[i * 3 + 2] - hit[2]); g.held.push(true); };
    for (const i of w.body.surfNodes) {
      const d = Math.hypot(X[i * 3] - hit[0], X[i * 3 + 1] - hit[1], X[i * 3 + 2] - hit[2]);
      if (d < nd) { nd = d; near = i; }
      if (d < R) add(i);
    }
    if (!g.nodes.length && near >= 0) add(near);
    g.active = true; g.released = 0; g.compliance = 2e-5; g.breakDistance = this.patch ? 9 : (one ? 0.16 : 0.24) + 0.5 * w.filler.stick;
    g.tx = hit[0]; g.ty = hit[1]; g.tz = hit[2];
  }

  private pull(ray: Ray, q: V3, p: number, dt: number): number {
    const w = this.w, g = w.grabs[0];
    if (this.held) {
      this.carry(q, dt);
      // Fingers go on to the next piece when they come over coat that is still on.
      if (this.tool === 'peel' && w.raycast(ray.ox, ray.oy, ray.oz, ray.dx, ray.dy, ray.dz, HIT) >= 0) {
        const t = w.tileUnder(HIT[6], HIT[7], HIT[8]), far = Math.hypot(HIT[6] - this.rest0[0], HIT[7] - this.rest0[1], HIT[8] - this.rest0[2]);
        if (t && far > this.peelR * 0.9 + 0.08) { this.drop(); this.p0 = [HIT[0], HIT[1], HIT[2]]; this.aim(HIT); }
      }
      this.showGrip(q, 0.02);
      return 0.1;
    }
    // Lifts away from the surface along with the pull.
    const out = 0.12 * p, d: V3 = [q[0] - this.from[0] - this.F[0] * out, q[1] - this.from[1] - this.F[1] * out, q[2] - this.from[2] - this.F[2] * out];
    const far = Math.hypot(d[0], d[1], d[2]);
    if (!g.active) {
      // Slipped off (or came over bare core): take hold again where the fingers are.
      if (w.raycast(ray.ox, ray.oy, ray.oz, ray.dx, ray.dy, ray.dz, HIT) >= 0 && w.tileUnder(HIT[6], HIT[7], HIT[8])) { this.p0 = [HIT[0], HIT[1], HIT[2]]; this.aim(HIT); }
      this.showGrip(q, 0.05);
      return 0;
    }
    const k = far > 0.3 ? 0.3 / far : 1;
    if (this.patch) {
      const L = w.layers[this.patch[0]], t = this.patch[1];
      if (!L.shell.attached[t]) { g.active = false; this.patch = null; return 0; }
      // Glue x area against the pull; an edge that is already open gives way much sooner.
      const area = this.peelR ? Math.min(1, this.peelR / 0.35) : 0.35, need = (0.05 + 0.24 * L.shell.matOf(t).adhesion * (this.patch[0] ? L.shell.glue : 1) * area) * (w.loose(this.patch[0], t) ? 0.4 : 1);
      if (far * (0.6 + 0.8 * p) > need) {
        const f = w.peel(this.patch[0], t, this.peelR);
        g.active = false; this.patch = null;
        if (f) this.take(f);
        return 1;
      }
    }
    g.tx = this.from[0] + d[0] * k; g.ty = Math.max(0.04, this.from[1] + d[1] * k); g.tz = this.from[2] + d[2] * k;
    if (!g.held.some(Boolean)) g.active = false;
    this.showGrip([g.tx, g.ty, g.tz], 0.02);
    return Math.min(1, g.stretch * 3);
  }

  private showGrip(at: V3, gap: number): void { this.pose_ = { kind: this.tool!, p: [...at], d: [...this.F], a: [...this.R], s: gap }; }

  private take(f: Fragment): void { this.w.frags.hold(f, true); this.held = f; this.hv = [0, 0, 0]; }
  /** Moves the piece in hand with the pointer; it keeps the speed it had when let go. */
  private carry(q: V3, dt: number): void {
    const f = this.held!, lift = 0.1, to: V3 = [q[0] - this.F[0] * lift, Math.max(0.05, q[1] - this.F[1] * lift), q[2] - this.F[2] * lift];
    for (let k = 0; k < 3; k++) {
      const d = (to[k] - f.pos[k]) * 0.35;
      f.pos[k] += d;
      this.hv[k] += (Math.max(-6, Math.min(6, d / dt)) - this.hv[k]) * 0.3;
    }
  }
  private drop(): void { if (this.held) { this.w.frags.hold(this.held, false, this.hv[0], this.hv[1], this.hv[2]); this.held = null; } }
}
