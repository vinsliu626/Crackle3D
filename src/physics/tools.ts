// Interaction tools. Each is force controlled: the player sets a virtual pressure, the tool pushes with
// that force and its depth comes from the balance with the measured reaction of the body. Stiff shells
// hold the finger back until they crack, then the finger sinks into the filler.
import type { World } from './world';
import type { Contactor, Grab } from './softbody';
import { GRAVITY, Shape } from './softbody';

export interface Ray { ox: number; oy: number; oz: number; dx: number; dy: number; dz: number }
export type ToolKind = 'finger' | 'pad' | 'squeeze' | 'pinch';

const HIT = new Float64Array(10);
/** Max finger force per unit of toy volume (reference density 1), independent of the filler density. */
export const FINGER_FORCE = { k: 3.3 };
/**
 * Two-sided squeeze: force cap of each side pad, in multiples of the toy's weight. 5 makes a 3 s squeeze crack the
 * shell about as much as a 3 s single-finger press (measured: 642 vs 605 of 1299 bonds on the sugar/foam ball).
 */
export const SQUEEZE_FORCE = { k: 5 };

/** What makes a pressing tool different from a fingertip. */
export interface PressOptions {
  /** Force relative to a finger's, and friction coefficient (default: from what it touches). */
  force?: number; mu?: number;
  /** A roller or an edge: half length of the segment, which lies along `axis` (camera right by default). */
  half?: number;
  /** Deepest it can go, relative to the toy's extent. */
  reach?: number;
  /** Has its own model instead of a fingertip. */
  hidden?: boolean;
  /** Follows the surface under the pointer and digs in no deeper than this. A thin edge needs it: dragged straight
   *  across a round toy it would slip in between the nodes and travel through the inside. */
  skim?: number;
}

/** One fingertip (or a soft pad) pressing along the view ray, with lateral sliding. */
export class FingerTool {
  readonly c: Contactor;
  radius: number;
  active = false;
  /** Plane anchor and press direction. */
  private ax = 0; private ay = 0; private az = 0;
  private Dx = 0; private Dy = 0; private Dz = 0;
  depth = 0;
  private vs = 0;
  private lastX = 0; private lastY = 0; private lastZ = 0;
  hitRest = [0, 0, 0];
  private sticky: Grab | null = null;
  releasing = 0;
  pressure = 0;

  constructor(private world: World, index: number, radius: number, private opt: PressOptions = {}) {
    this.c = world.contactors[index];
    this.radius = radius;
  }

  /** The way it presses. */
  get dir(): [number, number, number] { return [this.Dx, this.Dy, this.Dz]; }
  /** What the first touch hit (a raycast result). */
  readonly hit = new Float64Array(10);

  /** Lays a roller or an edge along `a` (made perpendicular to the press direction). */
  setAxis(ax: number, ay: number, az: number): void {
    const s = ax * this.Dx + ay * this.Dy + az * this.Dz;
    ax -= s * this.Dx; ay -= s * this.Dy; az -= s * this.Dz;
    const l = Math.hypot(ax, ay, az);
    if (l < 1e-3) return;
    this.c.axX = ax / l; this.c.axY = ay / l; this.c.axZ = az / l;
  }

  /** Returns true when the ray hits the toy. */
  begin(ray: Ray): boolean {
    const w = this.world;
    const d = w.raycast(ray.ox, ray.oy, ray.oz, ray.dx, ray.dy, ray.dz, HIT);
    if (d < 0) return false;
    this.hit.set(HIT);
    w.touchPiece(HIT[9]);
    this.c.asSphere();
    // Press direction: mostly along the view ray, bent toward the inverse surface normal and gravity,
    // the way a hand presses a toy against the table.
    let Dx = ray.dx * 0.55 - HIT[3] * 0.35, Dy = ray.dy * 0.55 - HIT[4] * 0.35 - 0.25, Dz = ray.dz * 0.55 - HIT[5] * 0.35;
    const l = Math.hypot(Dx, Dy, Dz);
    Dx /= l; Dy /= l; Dz /= l;
    this.Dx = Dx; this.Dy = Dy; this.Dz = Dz;
    this.ax = HIT[0]; this.ay = HIT[1]; this.az = HIT[2];
    this.hitRest = [HIT[6], HIT[7], HIT[8]];
    this.c.hidden = !!this.opt.hidden;
    if (this.opt.half) { this.c.shape = Shape.Capsule; this.c.half = this.opt.half; this.setAxis(1, 0, 0); }
    // Start exactly where the sphere first meets the physics surface along D, so a new touch never
    // begins overlapped (an overlap would hit the toy with a sudden shove).
    this.depth = this.firstContactDepth(HIT[0], HIT[1], HIT[2], Dx, Dy, Dz) - 0.01;
    // A point meets the surface between nodes, before it meets one: it starts clear of it.
    if (this.opt.hidden) this.depth = Math.min(this.depth, -0.45 * this.radius);
    this.vs = 0;
    this.lastX = this.ax - Dx * (this.radius - this.depth);
    this.lastY = this.ay - Dy * (this.radius - this.depth);
    this.lastZ = this.az - Dz * (this.radius - this.depth);
    this.active = true;
    this.releasing = 0;
    this.c.active = true;
    this.c.radius = this.radius;
    this.c.dirX = Dx; this.c.dirY = Dy; this.c.dirZ = Dz;
    this.c.setFrame(this.lastX, this.lastY, this.lastZ, this.lastX, this.lastY, this.lastZ);
    this.c.cx = this.lastX; this.c.cy = this.lastY; this.c.cz = this.lastZ;
    this.releaseSticky();
    return true;
  }

  /** Smallest press depth (along D from the anchor) at which the finger sphere touches a surface node. */
  private firstContactDepth(ax: number, ay: number, az: number, Dx: number, Dy: number, Dz: number): number {
    const b = this.world.body, x = b.x, sn = b.surfNodes, r = this.radius, c = this.c;
    let best = Infinity;
    for (let k = 0; k < sn.length; k++) {
      const o = sn[k] * 3;
      let ux = x[o] - ax, uy = x[o + 1] - ay, uz = x[o + 2] - az;
      if (c.half) { const t = Math.max(-c.half, Math.min(c.half, ux * c.axX + uy * c.axY + uz * c.axZ)); ux -= c.axX * t; uy -= c.axY * t; uz -= c.axZ * t; }
      const du = ux * Dx + uy * Dy + uz * Dz;
      const disc = du * du - (ux * ux + uy * uy + uz * uz) + r * r;
      if (disc < 0) continue;
      best = Math.min(best, du - Math.sqrt(disc) + r);
    }
    // A narrow edge can pass between the nodes in front and first meet one on the far side: it still starts in front.
    return Math.min(best, this.radius);
  }

  /** Call once per physics frame before World.step. */
  update(ray: Ray | null, pressure: number, dt: number): void {
    const w = this.world, c = this.c;
    if (!this.active && this.releasing <= 0) { c.active = false; return; }
    this.pressure = pressure;
    const body = w.body;
    const Fmax = FINGER_FORCE.k * body.restVolume * GRAVITY * (this.opt.force ?? (this.radius > 0.3 ? 1.4 : 1));
    // Reaction along the press direction (force the body pushes back on the finger).
    const react = -(c.fx * this.Dx + c.fy * this.Dy + c.fz * this.Dz);
    const applied = this.active ? pressure * Fmax : -Fmax * 0.6;
    const target = (3.2 * (applied - react)) / Fmax;
    this.vs += (target - this.vs) * 0.35;
    this.vs = Math.max(-3, Math.min(3, this.vs));
    this.depth += this.vs * dt;
    // Deeper than this the finger would be inside the toy rather than squashing it.
    const maxDepth = w.extent() * (this.opt.reach ?? 0.9);
    this.depth = Math.min(maxDepth, this.depth);
    // Lateral position: current ray against the plane through the anchor perpendicular to D.
    let px = this.ax, py = this.ay, pz = this.az;
    if (ray) {
      const den = ray.dx * this.Dx + ray.dy * this.Dy + ray.dz * this.Dz;
      if (Math.abs(den) > 1e-4) {
        const t = ((this.ax - ray.ox) * this.Dx + (this.ay - ray.oy) * this.Dy + (this.az - ray.oz) * this.Dz) / den;
        px = ray.ox + ray.dx * t; py = ray.oy + ray.dy * t; pz = ray.oz + ray.dz * t;
      }
      if (this.opt.skim && w.raycast(ray.ox, ray.oy, ray.oz, ray.dx, ray.dy, ray.dz, HIT) >= 0) {
        const s = (HIT[0] - this.ax) * this.Dx + (HIT[1] - this.ay) * this.Dy + (HIT[2] - this.az) * this.Dz;
        px = HIT[0] - this.Dx * s; py = HIT[1] - this.Dy * s; pz = HIT[2] - this.Dz * s;
        this.depth = Math.min(this.depth, s + this.opt.skim);
      }
    }
    let cx = px + this.Dx * (this.depth - this.radius);
    let cy = py + this.Dy * (this.depth - this.radius);
    let cz = pz + this.Dz * (this.depth - this.radius);
    // The finger never goes through the table.
    cy = Math.max(cy, body.floorY + this.radius * 0.9);
    // Limit speed so a flick cannot tunnel through the surface between substeps.
    const mx = cx - this.lastX, my = cy - this.lastY, mz = cz - this.lastZ;
    const ml = Math.hypot(mx, my, mz), lim = 6 * dt;
    if (ml > lim) { cx = this.lastX + (mx / ml) * lim; cy = this.lastY + (my / ml) * lim; cz = this.lastZ + (mz / ml) * lim; }
    c.setFrame(this.lastX, this.lastY, this.lastZ, cx, cy, cz);
    this.lastX = cx; this.lastY = cy; this.lastZ = cz;
    // Friction depends on what the finger touches: dry shell or tacky filler.
    const shellFrac = w.shellNear(c);
    const fill = w.filler.friction, shell = w.hasShell ? w.shellMat.friction : fill;
    c.friction = this.opt.mu ?? (fill + (shell - fill) * shellFrac) * (this.radius > 0.3 ? 0.35 : 0.55);
    if (!this.active) {
      this.releasing -= dt;
      if (this.depth < -this.radius * 0.6 || this.releasing <= 0) { this.releasing = 0; c.active = false; this.releaseSticky(); }
      else this.followSticky();
    }
  }

  /** Lift the finger. Tacky fillers grab the fingertip for a moment and let go with a sticky release. */
  end(): void {
    if (!this.active) return;
    this.active = false;
    this.releasing = 0.45;
    const w = this.world;
    const stick = this.opt.half || this.opt.hidden ? 0 : w.filler.stick * (1 - w.shellNear(this.c));
    if (stick > 0.2 && this.c.touching) {
      const g = w.grabs.find((x) => !x.active) ?? null;
      if (g) {
        const x = w.body.x, sn = w.body.surfNodes;
        g.nodes.length = 0; g.ox.length = 0; g.oy.length = 0; g.oz.length = 0; g.held.length = 0;
        for (let k = 0; k < sn.length; k++) {
          const i = sn[k];
          const d = Math.hypot(x[i * 3] - this.c.cx, x[i * 3 + 1] - this.c.cy, x[i * 3 + 2] - this.c.cz);
          if (d > this.radius * 1.15) continue;
          g.nodes.push(i); g.ox.push(x[i * 3] - this.c.cx); g.oy.push(x[i * 3 + 1] - this.c.cy); g.oz.push(x[i * 3 + 2] - this.c.cz); g.held.push(true);
        }
        if (g.nodes.length) {
          g.active = true; g.compliance = 6e-5 / stick; g.breakDistance = 0.05 + 0.3 * stick; g.released = 0;
          g.tx = this.c.cx; g.ty = this.c.cy; g.tz = this.c.cz;
          this.sticky = g;
        }
      }
    }
  }

  private followSticky(): void {
    const g = this.sticky;
    if (!g) return;
    g.tx = this.c.ex; g.ty = this.c.ey; g.tz = this.c.ez;
    if (!g.held.some(Boolean)) this.releaseSticky();
  }

  private releaseSticky(): void {
    if (this.sticky) { this.sticky.active = false; this.sticky = null; }
  }
}

/** Two soft pads closing in from both sides of the toy (camera left/right). */
export class SqueezeTool {
  readonly left: Contactor; readonly right: Contactor;
  active = false;
  private gap = 0;
  private vs = 0;
  private height = 0;
  /** A liquid or air core squirts away unless the palms hold it at its middle, wherever that moves to. */
  private hold = false;
  private rx = 1; private rz = 0;
  radius = 0.55;
  /** Force relative to the plain two-sided squeeze. */
  force = 1;
  /** Hands that go where the toy goes: how far above its middle they press (null = at a fixed height). */
  follow: number | null = null;

  constructor(private world: World, a: number, b: number) {
    this.left = world.contactors[a];
    this.right = world.contactors[b];
  }

  begin(cameraRightX: number, cameraRightZ: number, heightFrac: number): void {
    const w = this.world;
    const l = Math.hypot(cameraRightX, cameraRightZ) || 1;
    this.rx = cameraRightX / l; this.rz = cameraRightZ / l;
    const B = w.asset.bounds;
    this.height = B.min[1] + (B.max[1] - B.min[1]) * Math.min(0.85, Math.max(0.2, heightFrac));
    // Start at the widest extent along the squeeze axis.
    let ext = 0;
    const x = w.body.x, [cx, cy, cz] = w.center();
    this.hold = w.fluidCore;
    if (this.hold || this.follow !== null) this.height = cy + (this.follow ?? 0);
    const H = w.body.held;
    for (let i = 0; i < w.body.n; i++) if (!H || H[i]) ext = Math.max(ext, Math.abs((x[i * 3] - cx) * this.rx + (x[i * 3 + 2] - cz) * this.rz));
    this.gap = ext + this.radius * 1.02;
    this.vs = 0;
    this.active = true;
    for (const c of [this.left, this.right]) { c.asSphere(); c.active = true; c.radius = this.radius; }
    this.left.dirX = this.rx; this.left.dirY = 0; this.left.dirZ = this.rz;
    this.right.dirX = -this.rx; this.right.dirY = 0; this.right.dirZ = -this.rz;
    this.place(0, true);
  }

  setHeight(heightFrac: number): void {
    const B = this.world.asset.bounds;
    const target = B.min[1] + (B.max[1] - B.min[1]) * Math.min(0.85, Math.max(0.15, heightFrac));
    this.height += (target - this.height) * 0.2;
  }

  update(pressure: number, dt: number): void {
    if (!this.active) { this.left.active = this.right.active = false; return; }
    const w = this.world;
    if (this.hold || this.follow !== null) this.height += (w.center()[1] + (this.follow ?? 0) - this.height) * 0.35;
    const Fmax = w.body.totalMass * GRAVITY * SQUEEZE_FORCE.k * this.force;
    // The body pushes the left pad toward -right and the right pad toward +right.
    const reaction = 0.5 * (Math.max(0, -(this.left.fx * this.rx + this.left.fz * this.rz)) + Math.max(0, this.right.fx * this.rx + this.right.fz * this.rz));
    const target = (3 * (pressure * Fmax - reaction)) / Fmax;
    this.vs += (target - this.vs) * 0.3;
    this.vs = Math.max(-3, Math.min(3, this.vs));
    this.gap = Math.max(this.radius * 0.55, this.gap - this.vs * dt);
    this.place(dt, false);
    const fill = w.filler.friction;
    this.left.friction = this.right.friction = fill * 0.4;
  }

  private place(dt: number, snap: boolean): void {
    const [cx, , cz] = this.world.center();
    const y = Math.max(this.height, this.radius * 0.9);
    const set = (c: Contactor, s: number) => {
      const x = cx + this.rx * this.gap * s, z = cz + this.rz * this.gap * s;
      if (snap) c.setFrame(x, y, z, x, y, z);
      else c.setFrame(c.ex, c.ey, c.ez, x, y, z);
      c.cx = x; c.cy = y; c.cz = z;
    };
    set(this.left, -1); set(this.right, 1);
    void dt;
  }

  end(): void {
    this.active = false;
    this.left.active = this.right.active = false;
  }
}

/** Pinch and pull: grabs a patch of surface and drags it, tearing nodes free past their stickiness. */
export class PinchTool {
  readonly g: Grab;
  active = false;
  private planeD = 0;
  private nx = 0; private ny = 0; private nz = 1;
  private hx = 0; private hy = 0; private hz = 0;

  constructor(private world: World, index: number) { this.g = world.grabs[index]; }

  begin(ray: Ray, camFx: number, camFy: number, camFz: number): boolean {
    const w = this.world;
    const d = w.raycast(ray.ox, ray.oy, ray.oz, ray.dx, ray.dy, ray.dz, HIT);
    if (d < 0) return false;
    w.touchPiece(HIT[9]);
    const g = this.g, x = w.body.x;
    g.nodes.length = 0; g.ox.length = 0; g.oy.length = 0; g.oz.length = 0; g.held.length = 0;
    const R = 0.34;
    for (let i = 0; i < w.body.n; i++) {
      const dist = Math.hypot(x[i * 3] - HIT[0], x[i * 3 + 1] - HIT[1], x[i * 3 + 2] - HIT[2]);
      if (dist > R) continue;
      g.nodes.push(i); g.ox.push(x[i * 3] - HIT[0]); g.oy.push(x[i * 3 + 1] - HIT[1]); g.oz.push(x[i * 3 + 2] - HIT[2]); g.held.push(true);
    }
    if (!g.nodes.length) return false;
    const stick = w.filler.stick;
    g.active = true; g.released = 0;
    g.compliance = 4e-6;
    // A crisp shell gives a firm grip; tacky filler holds longer before letting go.
    g.breakDistance = 0.22 + 0.75 * stick + (w.hasShell ? 0.1 : 0);
    g.tx = HIT[0]; g.ty = HIT[1]; g.tz = HIT[2];
    this.hx = HIT[0]; this.hy = HIT[1]; this.hz = HIT[2];
    this.nx = camFx; this.ny = camFy; this.nz = camFz;
    this.planeD = HIT[0] * camFx + HIT[1] * camFy + HIT[2] * camFz;
    this.active = true;
    return true;
  }

  update(ray: Ray | null, pressure: number): void {
    if (!this.active || !ray) return;
    const den = ray.dx * this.nx + ray.dy * this.ny + ray.dz * this.nz;
    if (Math.abs(den) < 1e-4) return;
    const t = (this.planeD - (ray.ox * this.nx + ray.oy * this.ny + ray.oz * this.nz)) / den;
    let px = ray.ox + ray.dx * t, py = ray.oy + ray.dy * t, pz = ray.oz + ray.dz * t;
    // Holding pulls outward toward the camera.
    const pull = pressure * 0.45;
    px -= this.nx * pull; py -= this.ny * pull; pz -= this.nz * pull;
    // Limit total pull length so the patch cannot be dragged arbitrarily far.
    const dx = px - this.hx, dy = py - this.hy, dz = pz - this.hz, l = Math.hypot(dx, dy, dz), max = 1.4;
    if (l > max) { px = this.hx + (dx / l) * max; py = this.hy + (dy / l) * max; pz = this.hz + (dz / l) * max; }
    const g = this.g;
    g.tx += (px - g.tx) * 0.5; g.ty += (Math.max(0.05, py) - g.ty) * 0.5; g.tz += (pz - g.tz) * 0.5;
    if (!g.held.some(Boolean)) this.end();
  }

  end(): void {
    if (!this.active) return;
    this.active = false;
    const w = this.world, g = this.g;
    const remaining = g.held.filter(Boolean).length;
    if (remaining > 0 && w.filler.stick > 0.25) {
      w.bus.emit('StickyRelease', g.tx, g.ty, g.tz, Math.min(1, 0.25 + w.filler.stick * 0.6), remaining, g.stretch * 30, 0);
    }
    g.active = false;
  }
}
