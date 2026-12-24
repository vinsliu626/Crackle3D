// Decorations stuck on the toy. Each one is glued to one place: the outermost coat there, or the bare core. It rides on
// that place wherever the solver takes it, so it bends with the core, and when its piece of shell breaks off it leaves
// with the piece. Its glue has a limit: stretching the surface under it, jerking it, or dragging something across it
// wears the bond, and once that gives it is a loose body that falls, bounces, rolls, knocks against the others and can
// be pushed about. Decorations are light: they do not deform the toy back.
import { DECOR_KINDS, type Placed } from '../game/recipe';
import { DECOR } from '../game/decorkinds';
import type { EventBus } from './events';
import { GRAVITY, type Contactor, type SoftBody } from './softbody';

/** What decorations need to know of a coat. */
export interface DecorLayer {
  readonly top: Float32Array; readonly N: Float32Array; readonly real: boolean;
  readonly shell: { readonly coated: Uint8Array; readonly attached: Uint8Array };
  readonly asset: { readonly tileOfVert: Int32Array; readonly tiles: { readonly verts: ArrayLike<number>; readonly vertStart: ArrayLike<number> } };
}
export interface DecorHost {
  readonly made: { readonly surface: { readonly positions: ArrayLike<number>; readonly normals: ArrayLike<number>; readonly indices: ArrayLike<number> } };
  readonly vis: Float32Array; readonly visN: Float32Array;
  readonly layers: readonly DecorLayer[];
  readonly body: SoftBody;
}

/** Loose, or stuck on. */
export const LOOSE = 0, STUCK = 1;
const DIR = new Float64Array(3);

interface Seat {
  /** Coat it sits on (-1 = the core), its point there and a second point that gives the direction of the surface. */
  layer: number; a: number; b: number;
  /** Angle of its "up" from the line a -> b, and the made length of that line. */
  c: number; s: number; len: number;
}

export class DecorSystem {
  readonly n: number;
  readonly x: Float32Array; readonly q: Float32Array;
  readonly state: Uint8Array;
  readonly kind: Uint8Array;
  /** Glue strength left to use, wear so far (1 = gives). */
  private readonly hold: Float32Array; private readonly wear: Float32Array;
  private readonly seat: Seat[] = [];
  private readonly v: Float64Array; private readonly w: Float64Array; private readonly prev: Float64Array; private readonly pv: Float64Array;
  private readonly r: Float32Array; private readonly half: Float32Array;
  private readonly still: Float32Array; private readonly hit: Float32Array; private readonly air: Float32Array;
  private loose = 0;
  private first = true;

  constructor(private readonly h: DecorHost, readonly placed: readonly Placed[]) {
    const n = (this.n = placed.length);
    this.x = new Float32Array(n * 3); this.q = new Float32Array(n * 4); this.state = new Uint8Array(n).fill(STUCK); this.kind = new Uint8Array(n);
    this.hold = new Float32Array(n); this.wear = new Float32Array(n); this.v = new Float64Array(n * 3); this.w = new Float64Array(n * 3); this.prev = new Float64Array(n * 3); this.pv = new Float64Array(n * 3);
    this.r = new Float32Array(n); this.half = new Float32Array(n); this.still = new Float32Array(n); this.hit = new Float32Array(n).fill(-1); this.air = new Float32Array(n);
    placed.forEach((p, i) => {
      const d = DECOR[p.kind];
      this.kind[i] = DECOR_KINDS.indexOf(p.kind);
      this.r[i] = d.size * p.s; this.half[i] = d.half * p.s;
      // From barely stuck to as good as sewn on.
      this.hold[i] = 0.12 + 1.9 * Math.pow(p.attach ?? 0.6, 1.4);
      this.seat.push(this.sit(p));
    });
    this.ride(1 / 60, null, null);
  }

  /** Finds the place under a decoration: the visible point nearest to it, on the outermost coat that covers it. */
  private sit(p: Placed): Seat {
    const S = this.h.made.surface, P = S.positions, N = S.normals;
    let v = 0, best = Infinity;
    for (let i = 0; i < P.length / 3; i++) {
      const o = i * 3, d = (P[o] - p.x) ** 2 + (P[o + 1] - p.y) ** 2 + (P[o + 2] - p.z) ** 2;
      // Not through a thin part to the other side.
      if (d < best && N[o] * (p.nx ?? 0) + N[o + 1] * (p.ny ?? 1) + N[o + 2] * (p.nz ?? 0) > 0.1) { best = d; v = i; }
    }
    let layer = -1, a = v, b = -1;
    for (let l = this.h.layers.length - 1; l >= 0 && layer < 0; l--) {
      const L = this.h.layers[l], t = L.asset.tileOfVert[v];
      if (!L.real || t < 0 || !L.shell.coated[t]) continue;
      layer = l;
      // The second point is on the same tile, so the two always move together.
      let far = -1;
      for (let k = L.asset.tiles.vertStart[t]; k < L.asset.tiles.vertStart[t + 1]; k++) {
        const u = L.asset.tiles.verts[k], d = (P[u * 3] - P[v * 3]) ** 2 + (P[u * 3 + 1] - P[v * 3 + 1]) ** 2 + (P[u * 3 + 2] - P[v * 3 + 2]) ** 2;
        if (u === v) a = k; else if (d > far && d < 0.04) { far = d; b = k; }
      }
    }
    const at = (k: number) => (layer < 0 ? k : this.h.layers[layer].asset.tiles.verts[k]) * 3;
    if (b < 0) {
      // On the bare core: a point about a decoration's radius away, so that stretching between the two is what it feels.
      const want = Math.min(0.16, Math.max(0.06, DECOR[p.kind].size * p.s));
      let off = Infinity;
      for (let i = 0; i < P.length / 3; i++) {
        const d = Math.abs(Math.hypot(P[i * 3] - P[v * 3], P[i * 3 + 1] - P[v * 3 + 1], P[i * 3 + 2] - P[v * 3 + 2]) - want);
        if (i !== v && d < off && N[i * 3] * N[v * 3] + N[i * 3 + 1] * N[v * 3 + 1] + N[i * 3 + 2] * N[v * 3 + 2] > 0.5) { off = d; b = i; }
      }
      if (b < 0) b = v ? 0 : 1;
    }
    const oa = at(a), ob = at(b), nx = N[oa], ny = N[oa + 1], nz = N[oa + 2];
    let tx = P[ob] - P[oa], ty = P[ob + 1] - P[oa + 1], tz = P[ob + 2] - P[oa + 2];
    const len = Math.hypot(tx, ty, tz) || 1e-3, tn = tx * nx + ty * ny + tz * nz;
    tx -= nx * tn; ty -= ny * tn; tz -= nz * tn;
    const tl = Math.hypot(tx, ty, tz) || 1; tx /= tl; ty /= tl; tz /= tl;
    // Upright on the surface (on top of the toy: facing the front), then turned by `rot`.
    let ux = -nx * ny, uy = 1 - ny * ny, uz = -nz * ny, ul = Math.hypot(ux, uy, uz);
    if (ul < 0.12) { ux = -nx * -nz; uy = -ny * -nz; uz = -1 + nz * nz; ul = Math.hypot(ux, uy, uz) || 1; }
    ux /= ul; uy /= ul; uz /= ul;
    const bx = ny * tz - nz * ty, by = nz * tx - nx * tz, bz = nx * ty - ny * tx;
    const ang = Math.atan2(ux * bx + uy * by + uz * bz, ux * tx + uy * ty + uz * tz) + p.rot;
    return { layer, a, b, c: Math.cos(ang), s: Math.sin(ang), len };
  }

  /** Loose decorations lying about or falling. */
  get looseCount(): number { return this.loose; }

  step(dt: number, contactors: readonly Contactor[], bus: EventBus, time: number): void {
    if (!this.n) return;
    this.ride(dt, contactors, bus);
    if (this.loose) this.fall(dt, contactors, bus, time);
  }

  /** Puts everything that is stuck where its place is now, and wears its glue. */
  private ride(dt: number, contactors: readonly Contactor[] | null, bus: EventBus | null): void {
    const H = this.h, X = this.x, Q = this.q;
    for (let i = 0; i < this.n; i++) {
      if (this.state[i] !== STUCK) continue;
      const S = this.seat[i], P = S.layer < 0 ? H.vis : H.layers[S.layer].top, N = S.layer < 0 ? H.visN : H.layers[S.layer].N, a = S.a * 3, b = S.b * 3, o = i * 3;
      let nx = N[a], ny = N[a + 1], nz = N[a + 2];
      const nl = Math.hypot(nx, ny, nz) || 1; nx /= nl; ny /= nl; nz /= nl;
      let tx = P[b] - P[a], ty = P[b + 1] - P[a + 1], tz = P[b + 2] - P[a + 2];
      const len = Math.hypot(tx, ty, tz), tn = tx * nx + ty * ny + tz * nz;
      tx -= nx * tn; ty -= ny * tn; tz -= nz * tn;
      const tl = Math.hypot(tx, ty, tz) || 1; tx /= tl; ty /= tl; tz /= tl;
      const bx = ny * tz - nz * ty, by = nz * tx - nx * tz, bz = nx * ty - ny * tx;
      // Its axes: z out of the surface, y its own up.
      const yx = tx * S.c + bx * S.s, yy = ty * S.c + by * S.s, yz = tz * S.c + bz * S.s;
      X[o] = P[a]; X[o + 1] = P[a + 1]; X[o + 2] = P[a + 2];
      frame(yy * nz - yz * ny, yz * nx - yx * nz, yx * ny - yy * nx, yx, yy, yz, nx, ny, nz, Q, i * 4);
      const vx = (X[o] - this.prev[o]) / dt, vy = (X[o + 1] - this.prev[o + 1]) / dt, vz = (X[o + 2] - this.prev[o + 2]) / dt;
      this.prev[o] = X[o]; this.prev[o + 1] = X[o + 1]; this.prev[o + 2] = X[o + 2];
      if (this.first || !bus) { this.pv[o] = this.pv[o + 1] = this.pv[o + 2] = 0; continue; }
      const acc = Math.hypot(vx - this.pv[o], vy - this.pv[o + 1], vz - this.pv[o + 2]) / dt;
      this.pv[o] = vx; this.pv[o + 1] = vy; this.pv[o + 2] = vz;
      // How much its place has stretched or crumpled (a rigid piece of shell does neither), how hard it is jerked, and
      // what drags across it.
      let load = Math.max(0, Math.abs(len / S.len - 1) - 0.06) * 2.6 + Math.min(1.5, (acc * DECOR[this.placed[i].kind].mass) / 260), px = 0, py = 0, pz = 0;
      if (contactors) for (const c of contactors) {
        if (!c.active) continue;
        const h = this.half[i], cx = X[o] + nx * h, cy = X[o + 1] + ny * h, cz = X[o + 2] + nz * h;
        let d = c.dist(cx, cy, cz);
        // Its middle or its rim (the four ends of its two axes), whichever the tool reaches first.
        if (d - c.radius - h > this.r[i]) continue;
        for (let e = 0; e < 4; e++) {
          const s = (e & 1 ? -0.8 : 0.8) * this.r[i], ex = e < 2 ? yx : yy * nz - yz * ny, ey = e < 2 ? yy : yz * nx - yx * nz, ez = e < 2 ? yz : yx * ny - yy * nx;
          d = Math.min(d, c.dist(cx + ex * s, cy + ey * s, cz + ez * s));
        }
        const pen = c.radius + h - d;
        if (pen <= 0) continue;
        let sx = (c.ex - c.sx) / dt - vx, sy = (c.ey - c.sy) / dt - vy, sz = (c.ez - c.sz) / dt - vz;
        const sn = sx * nx + sy * ny + sz * nz; sx -= sn * nx; sy -= sn * ny; sz -= sn * nz;
        const sp = Math.hypot(sx, sy, sz), k = Math.min(1, pen / Math.max(0.02, h));
        // Pressing on it only settles it; sliding over it is what tears it off.
        load += k * Math.min(2, 0.55 * sp) * (c.shape ? 1.6 : 1);
        px += sx * k; py += sy * k; pz += sz * k;
      }
      const over = load / this.hold[i];
      this.wear[i] = Math.max(0, this.wear[i] + (over - 0.45) * dt * 5);
      if (this.wear[i] > 1 || over > 2.4) this.drop(i, vx + px * 0.5 + nx * 0.5, vy + py * 0.5 + ny * 0.5 + 0.3, vz + pz * 0.5 + nz * 0.5, Math.min(1, 0.25 + over * 0.25), bus);
      // Its piece of shell has gone and lies still somewhere: it stays on it.
    }
    if (bus) this.first = false;
  }

  private drop(i: number, vx: number, vy: number, vz: number, energy: number, bus: EventBus): void {
    const o = i * 3, X = this.x, lim = 3 / Math.max(3, Math.hypot(vx, vy, vz));
    this.state[i] = LOOSE; this.loose++; this.still[i] = 0; this.air[i] = 1;
    this.v[o] = vx * lim; this.v[o + 1] = vy * lim; this.v[o + 2] = vz * lim;
    this.w[o] = vz * 3; this.w[o + 1] = 0; this.w[o + 2] = -vx * 3;
    // Its body, not its glued face, is what falls.
    const [nx, ny, nz] = out(this.q, i * 4), k = this.half[i] + 0.004;
    X[o] += nx * k; X[o + 1] += ny * k; X[o + 2] += nz * k;
    bus.emit('DecorDetach', X[o], X[o + 1], X[o + 2], energy, this.r[i], 0, 4, this.kind[i]);
  }

  private fall(dt: number, contactors: readonly Contactor[], bus: EventBus, time: number): void {
    const X = this.x, V = this.v, W = this.w, body = this.h.body, sub = 3, h = dt / sub, near = this.surface();
    for (let i = 0; i < this.n; i++) {
      if (this.state[i] !== LOOSE) continue;
      const o = i * 3, D = DECOR[this.placed[i].kind], half = this.half[i], r = this.r[i];
      if (this.still[i] > 0.5) {
        // Asleep until something comes near.
        if (!contactors.some((c) => c.active && c.dist(X[o], X[o + 1], X[o + 2]) < c.radius + r) && !near(X[o], X[o + 1], X[o + 2], r)) continue;
        this.still[i] = 0;
      }
      let touched = false;
      for (let s = 0; s < sub; s++) {
        V[o + 1] -= GRAVITY * h;
        const drag = Math.exp(-(D.voice === 'crumb' ? 6 : 0.3) * h);
        V[o] *= drag; V[o + 1] *= drag; V[o + 2] *= drag;
        X[o] += V[o] * h; X[o + 1] += V[o + 1] * h; X[o + 2] += V[o + 2] * h;
        spin(this.q, i * 4, W, o, h);
        // How far its lowest point is below its centre: half its thickness lying flat, its radius on edge.
        const flat = Math.abs(out(this.q, i * 4)[1]), low = half * flat + r * 0.8 * Math.sqrt(Math.max(0, 1 - flat * flat));
        const depth = body.floorY + low - X[o + 1];
        if (depth > 0) { touched = true; this.bounce(i, 0, 1, 0, depth, 1, bus, time, D.bounce, D.friction, 0, 0, 0); this.topple(i, h, half < r * 0.75); }
        for (const c of contactors) {
          if (!c.active) continue;
          const d = c.dist(X[o], X[o + 1], X[o + 2], DIR), pen = c.radius + half - d;
          if (pen > 0) { touched = true; this.bounce(i, DIR[0], DIR[1], DIR[2], pen, 3, bus, time, 0.05, 0.4, (c.ex - c.sx) / dt, (c.ey - c.sy) / dt, (c.ez - c.sz) / dt); }
        }
        const b = near(X[o], X[o + 1], X[o + 2], half);
        if (b) { touched = true; this.bounce(i, b[0], b[1], b[2], b[3], 0, bus, time, 0.08, Math.min(1.2, D.friction + 0.3), b[4], b[5], b[6]); }
      }
      this.air[i] = touched ? 0 : this.air[i] + dt;
      const sp = Math.hypot(V[o], V[o + 1], V[o + 2]);
      if (touched && sp < 0.12 && Math.hypot(W[o], W[o + 1], W[o + 2]) < 1.5) { this.still[i] += dt; if (this.still[i] > 0.5) { V[o] = V[o + 1] = V[o + 2] = W[o] = W[o + 1] = W[o + 2] = 0; } } else this.still[i] = 0;
      if (X[o + 1] < body.floorY - 1 || Math.hypot(X[o], X[o + 2]) > 6) this.still[i] = 1;
    }
    this.pairs(bus, time);
  }

  private bounce(i: number, nx: number, ny: number, nz: number, depth: number, surface: number, bus: EventBus, time: number, e: number, mu: number, sx: number, sy: number, sz: number): void {
    const o = i * 3, X = this.x, V = this.v, W = this.w, k = Math.min(depth, 0.06) * (surface === 1 ? 1 : 0.6);
    X[o] += nx * k; X[o + 1] += ny * k; X[o + 2] += nz * k;
    const vx = V[o] - sx, vy = V[o + 1] - sy, vz = V[o + 2] - sz, vn = vx * nx + vy * ny + vz * nz;
    if (vn >= 0) return;
    if (this.air[i] > 0.03 && -vn > 0.7 && time - this.hit[i] > 0.06 && surface !== 3) {
      this.hit[i] = time; this.air[i] = 0;
      bus.emit('DecorImpact', X[o], X[o + 1], X[o + 2], Math.min(1, (vn * vn) / 26), this.r[i], -vn, surface === 1 ? 1 : 0, this.kind[i]);
    }
    const j = -vn * (1 + (-vn > 0.5 ? e : 0));
    let tx = vx - vn * nx, ty = vy - vn * ny, tz = vz - vn * nz;
    const tl = Math.hypot(tx, ty, tz), f = tl > 1e-6 ? Math.min(1, (mu * j) / tl) : 0;
    tx *= f; ty *= f; tz *= f;
    V[o] += j * nx - tx; V[o + 1] += j * ny - ty; V[o + 2] += j * nz - tz;
    // Friction rolls it: the spin goes towards that of something rolling over this surface.
    const r = Math.max(0.02, this.half[i]), q = 0.35;
    W[o] += ((ny * (V[o + 2] - sz) - nz * (V[o + 1] - sy)) / r - W[o]) * q * Math.min(1, mu);
    W[o + 1] += ((nz * (V[o] - sx) - nx * (V[o + 2] - sz)) / r - W[o + 1]) * q * Math.min(1, mu);
    W[o + 2] += ((nx * (V[o + 1] - sy) - ny * (V[o] - sx)) / r - W[o + 2]) * q * Math.min(1, mu);
  }

  /** Gravity lays flat things flat: a torque towards the nearer face, and they do not roll far. */
  private topple(i: number, h: number, flat: boolean): void {
    if (!flat) return;
    const o = i * 3, [nx, ny, nz] = out(this.q, i * 4), s = ny >= 0 ? 1 : -1, W = this.w;
    W[o] = W[o] * 0.86 + -nz * s * 260 * h; W[o + 1] *= 0.9; W[o + 2] = W[o + 2] * 0.86 + nx * s * 260 * h;
  }

  /** Loose ones knock against each other. */
  private pairs(bus: EventBus, time: number): void {
    const X = this.x, V = this.v, R = this.half;
    for (let i = 0; i < this.n; i++) {
      if (this.state[i] !== LOOSE || this.still[i] > 0.5) continue;
      for (let j = 0; j < this.n; j++) {
        if (j === i || this.state[j] !== LOOSE || (j < i && this.still[j] <= 0.5)) continue;
        const a = i * 3, b = j * 3, min = R[i] + R[j], dx = X[a] - X[b], dy = X[a + 1] - X[b + 1], dz = X[a + 2] - X[b + 2], d2 = dx * dx + dy * dy + dz * dz;
        if (d2 >= min * min || d2 < 1e-10) continue;
        const d = Math.sqrt(d2), nx = dx / d, ny = dy / d, nz = dz / d, mi = DECOR[this.placed[i].kind].mass, mj = DECOR[this.placed[j].kind].mass, wi = mj / (mi + mj), k = min - d;
        X[a] += nx * k * wi; X[a + 1] += ny * k * wi; X[a + 2] += nz * k * wi;
        X[b] -= nx * k * (1 - wi); X[b + 1] -= ny * k * (1 - wi); X[b + 2] -= nz * k * (1 - wi);
        const vn = (V[a] - V[b]) * nx + (V[a + 1] - V[b + 1]) * ny + (V[a + 2] - V[b + 2]) * nz;
        if (vn >= 0) continue;
        const J = -vn * 1.3;
        V[a] += J * nx * wi; V[a + 1] += J * ny * wi; V[a + 2] += J * nz * wi;
        V[b] -= J * nx * (1 - wi); V[b + 1] -= J * ny * (1 - wi); V[b + 2] -= J * nz * (1 - wi);
        this.still[j] = 0;
        if (-vn > 0.8 && time - this.hit[i] > 0.06) { this.hit[i] = time; bus.emit('DecorImpact', X[a], X[a + 1], X[a + 2], Math.min(1, (vn * vn) / 26), Math.max(this.r[i], this.r[j]), -vn, 4, this.kind[i]); }
      }
    }
  }

  /** Nearest point of the toy's outer nodes: returns the push out of it, or null when clear. */
  private surface(): (x: number, y: number, z: number, r: number) => [number, number, number, number, number, number, number] | null {
    const b = this.h.body, X = b.x, S = b.surfNodes, reach = b.spacing * 0.55;
    let cx = 0, cy = 0, cz = 0, far = 0;
    for (let k = 0; k < S.length; k++) { const o = S[k] * 3; cx += X[o]; cy += X[o + 1]; cz += X[o + 2]; }
    cx /= S.length; cy /= S.length; cz /= S.length;
    for (let k = 0; k < S.length; k++) { const o = S[k] * 3; far = Math.max(far, (X[o] - cx) ** 2 + (X[o + 1] - cy) ** 2 + (X[o + 2] - cz) ** 2); }
    far = Math.sqrt(far) + 0.3;
    return (x, y, z, r) => {
      if ((x - cx) ** 2 + (y - cy) ** 2 + (z - cz) ** 2 > far * far) return null;
      // The three nearest nodes carry the surface here.
      let i0 = -1, d0 = Infinity;
      for (let k = 0; k < S.length; k++) { const o = S[k] * 3, d = (X[o] - x) ** 2 + (X[o + 1] - y) ** 2 + (X[o + 2] - z) ** 2; if (d < d0) { d0 = d; i0 = S[k]; } }
      if (i0 < 0 || d0 > (r + reach + 0.12) ** 2) return null;
      const o = i0 * 3;
      let nx = 0, ny = 0, nz = 0;
      // Outward there: away from the middle of the nodes around it.
      for (let k = 0; k < S.length; k++) { const q = S[k] * 3, d = (X[q] - X[o]) ** 2 + (X[q + 1] - X[o + 1]) ** 2 + (X[q + 2] - X[o + 2]) ** 2; if (d < 0.2 && d > 0) { nx += X[o] - X[q]; ny += X[o + 1] - X[q + 1]; nz += X[o + 2] - X[q + 2]; } }
      const l = Math.hypot(nx, ny, nz);
      if (l < 1e-6) return null;
      nx /= l; ny /= l; nz /= l;
      const h = (x - X[o]) * nx + (y - X[o + 1]) * ny + (z - X[o + 2]) * nz, pen = r + 0.02 - h;
      if (pen <= 0 || pen > 0.5) return null;
      return [nx, ny, nz, pen, b.v[o], b.v[o + 1], b.v[o + 2]];
    };
  }

  reset(): void {
    this.state.fill(STUCK); this.wear.fill(0); this.v.fill(0); this.w.fill(0); this.still.fill(0); this.hit.fill(-1); this.loose = 0; this.first = true;
    this.ride(1 / 60, null, null);
  }
}

/** Quaternion of a frame given by its x, y and z axes. */
function frame(ax: number, ay: number, az: number, bx: number, by: number, bz: number, cx: number, cy: number, cz: number, q: Float32Array, o: number): void {
  const tr = ax + by + cz;
  let x: number, y: number, z: number, w: number;
  if (tr > 0) { const s = Math.sqrt(tr + 1) * 2; w = s / 4; x = (bz - cy) / s; y = (cx - az) / s; z = (ay - bx) / s; }
  else if (ax > by && ax > cz) { const s = Math.sqrt(1 + ax - by - cz) * 2; w = (bz - cy) / s; x = s / 4; y = (bx + ay) / s; z = (cx + az) / s; }
  else if (by > cz) { const s = Math.sqrt(1 + by - ax - cz) * 2; w = (cx - az) / s; x = (bx + ay) / s; y = s / 4; z = (cy + bz) / s; }
  else { const s = Math.sqrt(1 + cz - ax - by) * 2; w = (ay - bx) / s; x = (cx + az) / s; y = (cy + bz) / s; z = s / 4; }
  q[o] = x; q[o + 1] = y; q[o + 2] = z; q[o + 3] = w;
}
/** The way a decoration's face points (its z axis). */
function out(q: ArrayLike<number>, o: number): [number, number, number] {
  const x = q[o], y = q[o + 1], z = q[o + 2], w = q[o + 3];
  return [2 * (x * z + w * y), 2 * (y * z - w * x), 1 - 2 * (x * x + y * y)];
}
function spin(q: Float32Array, o: number, W: Float64Array, i: number, h: number): void {
  const x = q[o], y = q[o + 1], z = q[o + 2], w = q[o + 3], a = W[i], b = W[i + 1], c = W[i + 2];
  q[o] += 0.5 * h * (a * w + b * z - c * y); q[o + 1] += 0.5 * h * (-a * z + b * w + c * x); q[o + 2] += 0.5 * h * (a * y - b * x + c * w); q[o + 3] += 0.5 * h * (-a * x - b * y - c * z);
  const l = Math.hypot(q[o], q[o + 1], q[o + 2], q[o + 3]) || 1;
  q[o] /= l; q[o + 1] /= l; q[o + 2] /= l; q[o + 3] /= l;
}
