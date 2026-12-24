// Rigid shell fragments after they leave the filler: gravity, table contact with restitution and friction,
// collisions with the soft body surface (two-way, light), finger spheres, neighbor fragments, sleeping,
// and re-sticking to exposed sticky filler.
import type { SoftBody, Contactor } from './softbody';
import { GRAVITY } from './softbody';
import type { EventBus } from './events';

export interface Fragment {
  id: number;
  tiles: number[];
  copies: number[];
  /** Shell layer the piece came from (innermost 0). */
  layer: number;
  localTop: Float32Array; localBot: Float32Array; localN: Float32Array;
  pts: Float32Array; // collision points, local
  pos: Float64Array; q: Float64Array; v: Float64Array; w: Float64Array;
  invMass: number; invI: Float64Array; // local inverse inertia (3x3)
  radius: number; area: number;
  sleeping: boolean; still: number; age: number; lastImpact: number;
  /** Time since the piece last touched anything; impacts need real air time first. */
  air: number; touched: boolean;
  stuckNode: number; stuckTet: number; stuckOff: Float64Array; stuckQ: Float64Array;
  /** Between the player's fingers or tweezers (moved by the tool, not by physics). */
  held: boolean;
  /** Material code for its sounds (see Shell). */
  mat: number;
}

const DIR = new Float64Array(3);

export class FragmentSystem {
  list: Fragment[] = [];
  maxActive = 90;
  private nextId = 0;
  private R = new Float64Array(9);
  private surfNormals: Float32Array | null = null;
  private hash = new Map<number, number[]>();
  private hashCell = 0.25;
  stick = 0;
  friction = 0.55;
  restitution = 0.22;
  /** Set by the world: physics surface node -> exposed (no attached shell above). */
  exposedNode: ((node: number) => boolean) | null = null;

  /** The loose piece nearest to a ray, within `reach` of it, or null. */
  pick(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, reach: number, maxT: number): Fragment | null {
    let best: Fragment | null = null, bt = maxT;
    for (const f of this.list) {
      const px = f.pos[0] - ox, py = f.pos[1] - oy, pz = f.pos[2] - oz, t = px * dx + py * dy + pz * dz;
      if (t <= 0 || t >= bt) continue;
      if (Math.hypot(px - dx * t, py - dy * t, pz - dz * t) < Math.max(reach, f.radius * 0.8)) { best = f; bt = t; }
    }
    return best;
  }
  /** Takes a piece in hand, or lets it go with the hand's speed. */
  hold(f: Fragment, on: boolean, vx = 0, vy = 0, vz = 0): void {
    f.held = on; f.sleeping = false; f.still = 0; f.stuckNode = f.stuckTet = -1; f.air = 1;
    f.v[0] = vx; f.v[1] = vy; f.v[2] = vz; f.w.fill(0);
  }

  /** Seeded random source: the same play produces the same pieces (replays, tests). Re-seeded on clear. */
  private seed = 0x9e3779b9;
  private rand(): number {
    let t = (this.seed = (this.seed + 0x6d2b79f5) | 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  clear(): void { this.list.length = 0; this.seed = 0x9e3779b9; }

  create(tiles: number[], copies: number[], top: Float32Array, bot: Float32Array, nrm: Float32Array,
    vx: number, vy: number, vz: number, kick: number, density: number, thickness: number, tileArea: number, layer = 0, mat = layer): Fragment {
    const n = copies.length;
    let cx = 0, cy = 0, cz = 0;
    for (const c of copies) { cx += top[c * 3] + bot[c * 3]; cy += top[c * 3 + 1] + bot[c * 3 + 1]; cz += top[c * 3 + 2] + bot[c * 3 + 2]; }
    cx /= 2 * n; cy /= 2 * n; cz /= 2 * n;
    const localTop = new Float32Array(n * 3), localBot = new Float32Array(n * 3), localN = new Float32Array(n * 3);
    let r = 0, nx = 0, ny = 0, nz = 0;
    copies.forEach((c, i) => {
      localTop[i * 3] = top[c * 3] - cx; localTop[i * 3 + 1] = top[c * 3 + 1] - cy; localTop[i * 3 + 2] = top[c * 3 + 2] - cz;
      localBot[i * 3] = bot[c * 3] - cx; localBot[i * 3 + 1] = bot[c * 3 + 1] - cy; localBot[i * 3 + 2] = bot[c * 3 + 2] - cz;
      localN[i * 3] = nrm[c * 3]; localN[i * 3 + 1] = nrm[c * 3 + 1]; localN[i * 3 + 2] = nrm[c * 3 + 2];
      nx += nrm[c * 3]; ny += nrm[c * 3 + 1]; nz += nrm[c * 3 + 2];
      r = Math.max(r, Math.hypot(localTop[i * 3], localTop[i * 3 + 1], localTop[i * 3 + 2]));
    });
    const area = tileArea;
    const mass = Math.max(1e-5, area * thickness * density);
    // Inertia from point masses on both faces.
    const I = new Float64Array(9);
    const pm = mass / (2 * n);
    for (const L of [localTop, localBot]) for (let i = 0; i < n; i++) {
      const x = L[i * 3], y = L[i * 3 + 1], z = L[i * 3 + 2];
      I[0] += pm * (y * y + z * z); I[4] += pm * (x * x + z * z); I[8] += pm * (x * x + y * y);
      I[1] -= pm * x * y; I[2] -= pm * x * z; I[5] -= pm * y * z;
    }
    I[3] = I[1]; I[6] = I[2]; I[7] = I[5];
    // Thin plates have one tiny principal moment; regularize so spin stays stable.
    const tr = (I[0] + I[4] + I[8]) / 3;
    I[0] += tr * 0.15; I[4] += tr * 0.15; I[8] += tr * 0.15;
    const invI = inv3d(I);
    // Collision points: the rim of the plate (6 directions in its tangent plane) and its apex, on both faces.
    const pts: number[] = [];
    const nl0 = Math.hypot(nx, ny, nz) || 1, ax = nx / nl0, ay = ny / nl0, az = nz / nl0;
    let tx = Math.abs(ax) < 0.9 ? 1 : 0, ty = Math.abs(ax) < 0.9 ? 0 : 1, tz = 0;
    const dt0 = tx * ax + ty * ay + tz * az;
    tx -= dt0 * ax; ty -= dt0 * ay; tz -= dt0 * az;
    const tl0 = Math.hypot(tx, ty, tz) || 1; tx /= tl0; ty /= tl0; tz /= tl0;
    const bx = ay * tz - az * ty, by = az * tx - ax * tz, bz = ax * ty - ay * tx;
    const dirs: number[][] = [];
    for (let k = 0; k < 6; k++) { const a = (k / 6) * Math.PI * 2, c = Math.cos(a), sn = Math.sin(a); dirs.push([tx * c + bx * sn, ty * c + by * sn, tz * c + bz * sn]); }
    // Plus the extremes along the plate normal: a curved piece lying bowl-down rests on its apex, not its rim.
    dirs.push([ax, ay, az], [-ax, -ay, -az]);
    for (const L of [localTop, localBot]) for (const d of dirs) {
      let best = 0, bv = -Infinity;
      for (let i = 0; i < n; i++) {
        const s = L[i * 3] * d[0] + L[i * 3 + 1] * d[1] + L[i * 3 + 2] * d[2];
        if (s > bv) { bv = s; best = i; }
      }
      pts.push(L[best * 3], L[best * 3 + 1], L[best * 3 + 2]);
    }
    const nl = Math.hypot(nx, ny, nz) || 1;
    const f: Fragment = {
      id: this.nextId++, tiles, copies, layer, mat, localTop, localBot, localN, pts: new Float32Array(pts),
      pos: new Float64Array([cx, cy, cz]), q: new Float64Array([0, 0, 0, 1]),
      v: new Float64Array([vx + (nx / nl) * kick, vy + (ny / nl) * kick + kick * 0.4, vz + (nz / nl) * kick]),
      w: new Float64Array([(this.rand() - 0.5) * 6 * kick, (this.rand() - 0.5) * 6 * kick, (this.rand() - 0.5) * 6 * kick]),
      invMass: 1 / mass, invI, radius: r, area, sleeping: false, still: 0, age: 0, lastImpact: -1, air: 1, touched: false,
      stuckNode: -1, stuckTet: -1, stuckOff: new Float64Array(3), stuckQ: new Float64Array(4), held: false,
    };
    this.list.push(f);
    this.enforceBudget();
    return f;
  }

  private enforceBudget(): void {
    let active = 0;
    for (const f of this.list) if (!f.sleeping && !f.held && f.stuckNode < 0) active++;
    if (active <= this.maxActive) return;
    // Put the oldest moving fragments to sleep where they are; they stay rendered.
    for (const f of this.list) {
      if (active <= this.maxActive) break;
      if (!f.sleeping && !f.held && f.stuckNode < 0) { f.sleeping = true; f.v.fill(0); f.w.fill(0); active--; }
    }
  }

  step(dt: number, body: SoftBody, contactors: Contactor[], events: EventBus, time: number): void {
    if (!this.list.length) return;
    this.buildBodyHash(body);
    const sub = 3, h = dt / sub;
    for (const f of this.list) {
      f.age += dt;
      if (f.held) continue;
      if (f.stuckNode >= 0) { this.followStuck(f, body); this.fingerUnstick(f, contactors); this.tableUnstick(f, body); continue; }
      if (f.sleeping) { if (this.disturbed(f, contactors, body)) { f.sleeping = false; f.still = 0; } else continue; }
      for (let s = 0; s < sub; s++) this.integrate(f, h, body, contactors, events, time);
      const sp = Math.hypot(f.v[0], f.v[1], f.v[2]), ws = Math.hypot(f.w[0], f.w[1], f.w[2]);
      if (sp < 0.06 && ws < 0.35) { f.still += dt; if (f.still > 0.6) { f.sleeping = true; f.v.fill(0); f.w.fill(0); } }
      else f.still = 0;
    }
    this.fragmentPairs();
  }

  private integrate(f: Fragment, h: number, body: SoftBody, contactors: Contactor[], events: EventBus, time: number): void {
    const v = f.v, w = f.w, p = f.pos, q = f.q;
    v[1] -= GRAVITY * h;
    const damp = Math.exp(-0.25 * h);
    v[0] *= damp; v[1] *= damp; v[2] *= damp; w[0] *= damp; w[1] *= damp; w[2] *= damp;
    p[0] += v[0] * h; p[1] += v[1] * h; p[2] += v[2] * h;
    // q += 0.5 * (w, 0) * q * h
    const qx = q[0], qy = q[1], qz = q[2], qw = q[3];
    q[0] += 0.5 * h * (w[0] * qw + w[1] * qz - w[2] * qy);
    q[1] += 0.5 * h * (-w[0] * qz + w[1] * qw + w[2] * qx);
    q[2] += 0.5 * h * (w[0] * qy - w[1] * qx + w[2] * qw);
    q[3] += 0.5 * h * (-w[0] * qx - w[1] * qy - w[2] * qz);
    const l = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
    q[0] /= l; q[1] /= l; q[2] /= l; q[3] /= l;
    const R = this.R;
    quat(q, R);
    const P = f.pts;
    // Broadphase: soft-body contact only when the piece is near the physics surface.
    const near = this.nearestNode(p[0], p[1], p[2], body);
    let nearBody = false;
    if (near >= 0) {
      const X = body.x;
      nearBody = Math.hypot(X[near * 3] - p[0], X[near * 3 + 1] - p[1], X[near * 3 + 2] - p[2]) < f.radius + body.spacing;
    }
    f.touched = false;
    for (let i = 0; i < P.length; i += 3) {
      const rx = R[0] * P[i] + R[1] * P[i + 1] + R[2] * P[i + 2];
      const ry = R[3] * P[i] + R[4] * P[i + 1] + R[5] * P[i + 2];
      const rz = R[6] * P[i] + R[7] * P[i + 1] + R[8] * P[i + 2];
      const wx = p[0] + rx, wy = p[1] + ry, wz = p[2] + rz;
      // Table
      if (wy < body.floorY) this.contact(f, rx, ry, rz, 0, 1, 0, body.floorY - wy, 1, events, time, wx, wy, wz);
      // Fingers
      for (const c of contactors) {
        if (!c.active) continue;
        if (c.shape) {
          const d = c.dist(wx, wy, wz, DIR);
          if (d < c.radius) this.contact(f, rx, ry, rz, DIR[0], DIR[1], DIR[2], c.radius - d, 3, events, time, wx, wy, wz);
          continue;
        }
        const dx = wx - c.cx, dy = wy - c.cy, dz = wz - c.cz, d = Math.hypot(dx, dy, dz);
        if (d < c.radius && d > 1e-6) this.contact(f, rx, ry, rz, dx / d, dy / d, dz / d, c.radius - d, 3, events, time, wx, wy, wz);
      }
      // Soft body surface
      if (nearBody) this.bodyContact(f, body, rx, ry, rz, wx, wy, wz, events, time);
    }
    f.air = f.touched ? 0 : f.air + h;
    // The table is never penetrated, whatever pushed the piece this substep.
    let lowest = Infinity;
    for (let i = 0; i < P.length; i += 3) lowest = Math.min(lowest, R[3] * P[i] + R[4] * P[i + 1] + R[5] * P[i + 2]);
    if (p[1] + lowest < body.floorY) { p[1] = body.floorY - lowest; if (v[1] < 0) v[1] = 0; }
  }

  private contact(f: Fragment, rx: number, ry: number, rz: number, nx: number, ny: number, nz: number, depth: number,
    surface: number, events: EventBus, time: number, wx: number, wy: number, wz: number, svx = 0, svy = 0, svz = 0): void {
    const v = f.v, w = f.w;
    // Velocity of the contact point relative to the surface it touches.
    const vx = v[0] + (w[1] * rz - w[2] * ry) - svx, vy = v[1] + (w[2] * rx - w[0] * rz) - svy, vz = v[2] + (w[0] * ry - w[1] * rx) - svz;
    const vn = vx * nx + vy * ny + vz * nz;
    const wasAir = f.air;
    f.touched = true;
    // Positional correction.
    const k = Math.min(depth, 0.05) * 0.8;
    f.pos[0] += nx * k; f.pos[1] += ny * k; f.pos[2] += nz * k;
    if (vn >= 0) return;
    // A real impact: the piece was airborne and closes fast; resting contact and jitter stay silent.
    if (surface !== 3 && wasAir > 0.035 && -vn > 1.1 && time - f.lastImpact > 0.08) {
      f.lastImpact = time;
      events.emit('FragmentImpact', wx, wy, wz, Math.min(1, (vn * vn) / 40), f.radius, -vn, surface === 1 ? 1 : 0, f.mat);
    }
    const Iw = this.worldInvI(f);
    // r x n
    const cx = ry * nz - rz * ny, cy = rz * nx - rx * nz, cz = rx * ny - ry * nx;
    const ix = Iw[0] * cx + Iw[1] * cy + Iw[2] * cz, iy = Iw[3] * cx + Iw[4] * cy + Iw[5] * cz, iz = Iw[6] * cx + Iw[7] * cy + Iw[8] * cz;
    const ang = (iy * rz - iz * ry) * nx + (iz * rx - ix * rz) * ny + (ix * ry - iy * rx) * nz;
    const e = surface === 1 ? this.restitution : 0.05;
    const j = (-(1 + e) * vn) / (f.invMass + ang);
    // Friction impulse along the tangential velocity, clamped by Coulomb.
    let tx = vx - vn * nx, ty = vy - vn * ny, tz = vz - vn * nz;
    const tl = Math.hypot(tx, ty, tz);
    let jt = 0;
    if (tl > 1e-6) { tx /= tl; ty /= tl; tz /= tl; jt = Math.min(this.friction * j, tl / (f.invMass * 2)); }
    const Jx = j * nx - jt * tx, Jy = j * ny - jt * ty, Jz = j * nz - jt * tz;
    v[0] += Jx * f.invMass; v[1] += Jy * f.invMass; v[2] += Jz * f.invMass;
    const tqx = ry * Jz - rz * Jy, tqy = rz * Jx - rx * Jz, tqz = rx * Jy - ry * Jx;
    w[0] += Iw[0] * tqx + Iw[1] * tqy + Iw[2] * tqz;
    w[1] += Iw[3] * tqx + Iw[4] * tqy + Iw[5] * tqz;
    w[2] += Iw[6] * tqx + Iw[7] * tqy + Iw[8] * tqz;
  }

  private worldInvI(f: Fragment): Float64Array {
    const R = this.R, I = f.invI, out = WI, tmp = WT;
    // out = R * I * R^T
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) tmp[r * 3 + c] = R[r * 3] * I[c] + R[r * 3 + 1] * I[3 + c] + R[r * 3 + 2] * I[6 + c];
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) out[r * 3 + c] = tmp[r * 3] * R[c * 3] + tmp[r * 3 + 1] * R[c * 3 + 1] + tmp[r * 3 + 2] * R[c * 3 + 2];
    return out;
  }

  private buildBodyHash(body: SoftBody): void {
    const sn = body.surfNodes, x = body.x;
    const cell = this.hashCell = body.spacing * 1.2;
    for (const l of this.hash.values()) l.length = 0;
    for (let k = 0; k < sn.length; k++) {
      const i = sn[k] * 3;
      const key = hk(Math.floor(x[i] / cell), Math.floor(x[i + 1] / cell), Math.floor(x[i + 2] / cell));
      let l = this.hash.get(key);
      if (!l) { l = []; this.hash.set(key, l); }
      l.push(sn[k]);
    }
    // Area-weighted node normals of the physics surface.
    if (!this.surfNormals || this.surfNormals.length !== body.n * 3) this.surfNormals = new Float32Array(body.n * 3);
    const N = this.surfNormals;
    N.fill(0);
    const S = body.surf;
    for (let t = 0; t < S.length; t += 3) {
      const a = S[t] * 3, b = S[t + 1] * 3, c = S[t + 2] * 3;
      const ux = x[b] - x[a], uy = x[b + 1] - x[a + 1], uz = x[b + 2] - x[a + 2];
      const vx = x[c] - x[a], vy = x[c + 1] - x[a + 1], vz = x[c + 2] - x[a + 2];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      for (const i of [a, b, c]) { N[i] += nx; N[i + 1] += ny; N[i + 2] += nz; }
    }
    for (let i = 0; i < N.length; i += 3) { const l = Math.hypot(N[i], N[i + 1], N[i + 2]) || 1; N[i] /= l; N[i + 1] /= l; N[i + 2] /= l; }
  }

  private nearestNode(x: number, y: number, z: number, body: SoftBody): number {
    const cell = this.hashCell;
    const ci = Math.floor(x / cell), cj = Math.floor(y / cell), ck = Math.floor(z / cell);
    let best = -1, bd = Infinity;
    const X = body.x;
    for (let i = ci - 1; i <= ci + 1; i++) for (let j = cj - 1; j <= cj + 1; j++) for (let k = ck - 1; k <= ck + 1; k++) {
      const l = this.hash.get(hk(i, j, k));
      if (!l) continue;
      for (const n of l) {
        const d = (X[n * 3] - x) ** 2 + (X[n * 3 + 1] - y) ** 2 + (X[n * 3 + 2] - z) ** 2;
        if (d < bd) { bd = d; best = n; }
      }
    }
    return best;
  }

  private bodyContact(f: Fragment, body: SoftBody, rx: number, ry: number, rz: number, wx: number, wy: number, wz: number, events: EventBus, time: number): void {
    const n = this.nearestNode(wx, wy, wz, body);
    if (n < 0) return;
    const X = body.x, N = this.surfNormals!;
    const nx = N[n * 3], ny = N[n * 3 + 1], nz = N[n * 3 + 2];
    const dx = wx - X[n * 3], dy = wy - X[n * 3 + 1], dz = wz - X[n * 3 + 2];
    const sd = dx * nx + dy * ny + dz * nz;
    const lateral = Math.hypot(dx - sd * nx, dy - sd * ny, dz - sd * nz);
    const margin = 0.004;
    if (sd > margin || sd < -body.spacing * 0.9 || lateral > body.spacing * 0.9) return;
    const depth = margin - sd;
    // A piece lying on the table under the toy is supported by the table: the filler gives way around it
    // instead of pushing the piece through the mat.
    if (ny < -0.3 && wy - body.floorY < 0.02) {
      X[n * 3] -= nx * depth; X[n * 3 + 1] -= ny * depth; X[n * 3 + 2] -= nz * depth;
      return;
    }
    // Relative speed before resolving, for sticking.
    const vrel = Math.hypot(f.v[0] - body.v[n * 3], f.v[1] - body.v[n * 3 + 1], f.v[2] - body.v[n * 3 + 2]);
    this.contact(f, rx, ry, rz, nx, ny, nz, depth, 0, events, time, wx, wy, wz, body.v[n * 3], body.v[n * 3 + 1], body.v[n * 3 + 2]);
    // Push the filler a little (light fragments barely move the body).
    const share = Math.min(0.2, body.m[n] > 0 ? (1 / f.invMass) / body.m[n] : 0);
    X[n * 3] -= nx * depth * share; X[n * 3 + 1] -= ny * depth * share; X[n * 3 + 2] -= nz * depth * share;
    if (this.stick > 0.4 && vrel < 1.6 && this.exposedNode && this.exposedNode(n) && f.age > 0.15) {
      if (this.rand() < (this.stick - 0.35) * 0.25) this.stickTo(f, body, n);
    }
  }

  private stickTo(f: Fragment, body: SoftBody, node: number): void {
    // Find a tet containing the node to read its rotation.
    const T = body.tets;
    let tet = -1;
    for (let t = 0; t < body.nT && tet < 0; t++) for (let k = 0; k < 4; k++) if (T[t * 4 + k] === node) { tet = t; break; }
    if (tet < 0) return;
    f.stuckNode = node; f.stuckTet = tet;
    const R = TMPR;
    body.tetRotation(tet, R);
    const dx = f.pos[0] - body.x[node * 3], dy = f.pos[1] - body.x[node * 3 + 1], dz = f.pos[2] - body.x[node * 3 + 2];
    // offset in tet-local frame: R^T d
    f.stuckOff[0] = R[0] * dx + R[3] * dy + R[6] * dz;
    f.stuckOff[1] = R[1] * dx + R[4] * dy + R[7] * dz;
    f.stuckOff[2] = R[2] * dx + R[5] * dy + R[8] * dz;
    // qrel = conj(qt) * qf
    const t = body.q.subarray(tet * 4, tet * 4 + 4);
    qmul(-t[0], -t[1], -t[2], t[3], f.q, f.stuckQ);
    f.v.fill(0); f.w.fill(0);
  }

  private followStuck(f: Fragment, body: SoftBody): void {
    const n = f.stuckNode;
    const R = TMPR;
    body.tetRotation(f.stuckTet, R);
    const t = body.q.subarray(f.stuckTet * 4, f.stuckTet * 4 + 4);
    const o = f.stuckOff;
    f.pos[0] = body.x[n * 3] + R[0] * o[0] + R[1] * o[1] + R[2] * o[2];
    f.pos[1] = body.x[n * 3 + 1] + R[3] * o[0] + R[4] * o[1] + R[5] * o[2];
    f.pos[2] = body.x[n * 3 + 2] + R[6] * o[0] + R[7] * o[1] + R[8] * o[2];
    qmul(t[0], t[1], t[2], t[3], f.stuckQ, f.q);
  }

  /** A stuck piece pressed against the table stays on the table: the gel peels away from it. */
  private tableUnstick(f: Fragment, body: SoftBody): void {
    const R = this.R;
    quat(f.q, R);
    const P = f.pts;
    let lowest = Infinity;
    for (let i = 0; i < P.length; i += 3) lowest = Math.min(lowest, R[3] * P[i] + R[4] * P[i + 1] + R[5] * P[i + 2]);
    if (f.pos[1] + lowest >= body.floorY) return;
    f.pos[1] = body.floorY - lowest;
    f.stuckNode = -1; f.sleeping = false; f.still = 0; f.v.fill(0); f.w.fill(0);
  }

  private fingerUnstick(f: Fragment, contactors: Contactor[]): void {
    for (const c of contactors) {
      if (!c.active) continue;
      const d = Math.hypot(f.pos[0] - c.cx, f.pos[1] - c.cy, f.pos[2] - c.cz);
      if (d < c.radius + f.radius * 0.5 && c.slip > 1.5) { f.stuckNode = -1; f.sleeping = false; f.still = 0; }
    }
  }

  private disturbed(f: Fragment, contactors: Contactor[], body: SoftBody): boolean {
    for (const c of contactors) {
      if (!c.active) continue;
      if (Math.hypot(f.pos[0] - c.cx, f.pos[1] - c.cy, f.pos[2] - c.cz) < c.radius + f.radius) return true;
    }
    // Resting on the body and the body moved underneath.
    const n = this.nearestNode(f.pos[0], f.pos[1], f.pos[2], body);
    if (n >= 0 && f.pos[1] > body.floorY + f.radius * 1.5) {
      const sp = Math.hypot(body.v[n * 3], body.v[n * 3 + 1], body.v[n * 3 + 2]);
      if (sp > 0.25) return true;
    }
    return false;
  }

  /** Cheap bounding-sphere separation so pieces do not sink into each other. */
  private fragmentPairs(): void {
    const L = this.list;
    for (let i = 0; i < L.length; i++) {
      const a = L[i];
      for (let j = i + 1; j < L.length; j++) {
        const b = L[j];
        if (a.sleeping && b.sleeping) continue;
        if (a.stuckNode >= 0 || b.stuckNode >= 0) continue;
        const dx = b.pos[0] - a.pos[0], dy = b.pos[1] - a.pos[1], dz = b.pos[2] - a.pos[2];
        const d = Math.hypot(dx, dy, dz), min = (a.radius + b.radius) * 0.55;
        if (d >= min || d < 1e-6) continue;
        const push = (min - d) * 0.5 / d;
        const wa = a.sleeping ? 0 : 1, wb = b.sleeping ? 0 : 1, ws = wa + wb || 1;
        a.pos[0] -= dx * push * 2 * wa / ws; a.pos[1] -= dy * push * 2 * wa / ws; a.pos[2] -= dz * push * 2 * wa / ws;
        b.pos[0] += dx * push * 2 * wb / ws; b.pos[1] += dy * push * 2 * wb / ws; b.pos[2] += dz * push * 2 * wb / ws;
      }
    }
  }

  /** Writes rendered vertex data of every fragment into the shell copy buffers. */
  /** Writes the pieces of one shell layer into that layer's vertex arrays. */
  write(top: Float32Array, bot: Float32Array, nrm: Float32Array, layer = 0): void {
    const R = this.R;
    for (const f of this.list) {
      if (f.layer !== layer) continue;
      quat(f.q, R);
      const p = f.pos;
      for (let i = 0; i < f.copies.length; i++) {
        const c = f.copies[i] * 3, o = i * 3;
        for (const [L, out] of [[f.localTop, top], [f.localBot, bot]] as [Float32Array, Float32Array][]) {
          const x = L[o], y = L[o + 1], z = L[o + 2];
          out[c] = p[0] + R[0] * x + R[1] * y + R[2] * z;
          out[c + 1] = p[1] + R[3] * x + R[4] * y + R[5] * z;
          out[c + 2] = p[2] + R[6] * x + R[7] * y + R[8] * z;
        }
        const x = f.localN[o], y = f.localN[o + 1], z = f.localN[o + 2];
        nrm[c] = R[0] * x + R[1] * y + R[2] * z; nrm[c + 1] = R[3] * x + R[4] * y + R[5] * z; nrm[c + 2] = R[6] * x + R[7] * y + R[8] * z;
      }
    }
  }

  activeCount(): number { let a = 0; for (const f of this.list) if (!f.sleeping && f.stuckNode < 0) a++; return a; }
}

const WI = new Float64Array(9), WT = new Float64Array(9), TMPR = new Float64Array(9);

function hk(i: number, j: number, k: number): number { return ((i + 512) * 1024 + (j + 512)) * 1024 + (k + 512); }

function quat(q: ArrayLike<number>, R: Float64Array): void {
  const x = q[0], y = q[1], z = q[2], w = q[3];
  R[0] = 1 - 2 * (y * y + z * z); R[1] = 2 * (x * y - z * w); R[2] = 2 * (x * z + y * w);
  R[3] = 2 * (x * y + z * w); R[4] = 1 - 2 * (x * x + z * z); R[5] = 2 * (y * z - x * w);
  R[6] = 2 * (x * z - y * w); R[7] = 2 * (y * z + x * w); R[8] = 1 - 2 * (x * x + y * y);
}

function qmul(ax: number, ay: number, az: number, aw: number, b: Float64Array, out: Float64Array): void {
  const bx = b[0], by = b[1], bz = b[2], bw = b[3];
  out[0] = aw * bx + ax * bw + ay * bz - az * by;
  out[1] = aw * by - ax * bz + ay * bw + az * bx;
  out[2] = aw * bz + ax * by - ay * bx + az * bw;
  out[3] = aw * bw - ax * bx - ay * by - az * bz;
}

function inv3d(m: Float64Array): Float64Array {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
  const det = a * A + b * B + c * C;
  const id = Math.abs(det) > 1e-18 ? 1 / det : 0;
  return new Float64Array([
    A * id, -(b * i - c * h) * id, (b * f - c * e) * id,
    B * id, (a * i - c * g) * id, -(a * f - c * d) * id,
    C * id, -(a * h - b * g) * id, (a * e - b * d) * id,
  ]);
}
