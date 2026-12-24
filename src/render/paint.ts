// Paint on the toy. A dab is stored in the recipe in made-shape coordinates; here all dabs of one layer are laid into a
// small 3D texture around the toy (colour + coverage, and finish). The surface shader looks up its own made position in
// it, so paint sits on the material: it bends with it, splits along cracks and leaves with the pieces it was put on.
// Pure except for the texture objects (tests read `color` and `finish`).
import * as THREE from 'three';
import type { Bounds } from '../geometry/tetmesh';
import type { Finish, PaintStroke } from '../game/recipe';
import { hexRGB } from '../physics/materials';

/** Roughness, metal, pearl, glow of each finish (0..1). */
export const FINISH: Record<Finish, [number, number, number, number]> = {
  matte: [0.85, 0, 0, 0], gloss: [0.16, 0, 0, 0], pearl: [0.24, 0.12, 1, 0], metal: [0.24, 0.95, 0, 0], glow: [0.5, 0, 0, 1],
};

function hash(x: number, y: number, z: number, k: number): number {
  const s = Math.sin(x * 127.1 + y * 311.7 + z * 74.7 + k * 53.3) * 43758.5453;
  return s - Math.floor(s);
}
const smooth = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/** Signed distance to a stamp's outline (unit size, x right, y up; negative inside). */
export function stampDistance(shape: string, x: number, y: number): number {
  switch (shape) {
    case 'heart': {
      // Two round lobes on a square standing on its corner; the shape spans 0..1.1 upwards.
      const k = 0.62, px = Math.abs(x) * k, py = y * k + 0.55;
      if (px + py > 1) return (Math.hypot(px - 0.25, py - 0.75) - Math.SQRT2 / 4) / k;
      const m = Math.max(px + py, 0) * 0.5;
      return (Math.min(Math.hypot(px, py - 1), Math.hypot(px - m, py - m)) * (px > py ? 1 : -1)) / k;
    }
    case 'star': {
      const a = Math.atan2(x, y), r = Math.hypot(x, y), n = (Math.PI * 2) / 5, k = Math.abs((((a % n) + n * 1.5) % n) - n / 2);
      // Edge from an outer point (angle 0, radius 1) to an inner one (angle 36 deg, radius 0.45).
      const px = r * Math.sin(k), py = r * Math.cos(k), ix = 0.45 * Math.sin(n / 2), iy = 0.45 * Math.cos(n / 2);
      const ex = ix, ey = iy - 1, l = Math.hypot(ex, ey);
      return ((px * -ey) + (py - 1) * ex) / l;
    }
    case 'flower': { const a = Math.atan2(x, y); return Math.hypot(x, y) - (0.7 + 0.28 * Math.cos(a * 5)); }
    default: return Math.hypot(x, y) - 0.85;
  }
}

/** Coverage 0..1 of a dab at a made point. */
export function dabCover(s: PaintStroke, x: number, y: number, z: number): number {
  const dx = x - s.x, dy = y - s.y, dz = z - s.z, r = s.r, h = dx * s.nx + dy * s.ny + dz * s.nz;
  if (Math.abs(h) > Math.max(0.09, r * 0.7)) return 0;
  const d = Math.hypot(dx, dy, dz) / r;
  switch (s.t) {
    case 'air': return Math.exp(-d * d * 3.2) * 0.55;
    case 'splat': {
      let c = 1 - smooth(0.42, 0.55, d);
      for (let k = 0; k < 9; k++) {
        const u = hash(s.x, s.y, s.z, k) * 2 - 1, v = hash(s.y, s.z, s.x, k + 11) * 2 - 1, w = hash(s.z, s.x, s.y, k + 23) * 2 - 1, l = Math.hypot(u, v, w) || 1, far = 0.55 + 0.42 * hash(s.x, s.z, s.y, k + 31), q = 0.07 + 0.13 * hash(s.y, s.x, s.z, k + 47);
        // Droplets around the blot, on the plane it hit; the nearer ones are joined to it by a neck.
        let ox = u / l, oy = v / l, oz = w / l;
        const on = ox * s.nx + oy * s.ny + oz * s.nz; ox -= on * s.nx; oy -= on * s.ny; oz -= on * s.nz;
        const ol = Math.hypot(ox, oy, oz) || 1; ox /= ol; oy /= ol; oz /= ol;
        const e = Math.hypot(dx / r - ox * far, dy / r - oy * far, dz / r - oz * far);
        c = Math.max(c, 1 - smooth(q * 0.75, q, e));
        const along = (dx * ox + dy * oy + dz * oz) / r;
        if (along > 0 && along < far) c = Math.max(c, 1 - smooth(q * 0.35, q * 0.6, Math.sqrt(Math.max(0, d * d - along * along))));
      }
      return c;
    }
    case 'stamp': {
      // Upright on the surface: "up" is the made shape's up as seen in the tangent plane.
      let ux = -s.nx * s.ny, uy = 1 - s.ny * s.ny, uz = -s.nz * s.ny, l = Math.hypot(ux, uy, uz);
      if (l < 0.05) { ux = 0; uy = 0; uz = -1; l = 1; }
      ux /= l; uy /= l; uz /= l;
      const rx = uy * s.nz - uz * s.ny, ry = uz * s.nx - ux * s.nz, rz = ux * s.ny - uy * s.nx;
      return 1 - smooth(-0.05, 0.05, stampDistance(s.s ?? 'dot', (dx * rx + dy * ry + dz * rz) / r, (dx * ux + dy * uy + dz * uz) / r));
    }
    case 'drip': return 1 - smooth(0.82, 1, d);
    default: return 1 - smooth(0.7, 1, d);
  }
}

export class PaintVolume {
  readonly nx: number; readonly ny: number; readonly nz: number;
  readonly min: THREE.Vector3; readonly size: THREE.Vector3;
  readonly color: Uint8ClampedArray; readonly finish: Uint8ClampedArray;
  readonly texC: THREE.Data3DTexture; readonly texF: THREE.Data3DTexture;
  /** Dabs laid so far, as text (to tell whether more were only added at the end). */
  private done: string[] = [];
  private readonly step: number;

  /** `res`: texels along the longest side of the toy. */
  constructor(B: Bounds, readonly res: number) {
    const w = B.max[0] - B.min[0], h = B.max[1] - B.min[1], d = B.max[2] - B.min[2], step = (this.step = (Math.max(w, h, d) + 0.16) / res);
    this.nx = Math.ceil((w + 0.16) / step); this.ny = Math.ceil((h + 0.16) / step); this.nz = Math.ceil((d + 0.16) / step);
    this.min = new THREE.Vector3(B.min[0] - 0.08, B.min[1] - 0.08, B.min[2] - 0.08);
    this.size = new THREE.Vector3(this.nx * step, this.ny * step, this.nz * step);
    const n = this.nx * this.ny * this.nz * 4;
    this.color = new Uint8ClampedArray(n); this.finish = new Uint8ClampedArray(n);
    const tex = (a: Uint8ClampedArray) => {
      const t = new THREE.Data3DTexture(new Uint8Array(a.buffer) as Uint8Array<ArrayBuffer>, this.nx, this.ny, this.nz);
      t.format = THREE.RGBAFormat; t.type = THREE.UnsignedByteType; t.minFilter = t.magFilter = THREE.LinearFilter;
      t.wrapS = t.wrapT = t.wrapR = THREE.ClampToEdgeWrapping; t.unpackAlignment = 1; t.needsUpdate = true;
      return t;
    };
    this.texC = tex(this.color); this.texF = tex(this.finish);
  }

  /** Lays one dab over what is there. */
  dab(s: PaintStroke): void {
    const st = this.step, R = s.r * 1.05, C = this.color, F = this.finish, m = this.min;
    const x0 = Math.max(0, Math.floor((s.x - R - m.x) / st - 0.5)), x1 = Math.min(this.nx - 1, Math.ceil((s.x + R - m.x) / st - 0.5));
    const y0 = Math.max(0, Math.floor((s.y - R - m.y) / st - 0.5)), y1 = Math.min(this.ny - 1, Math.ceil((s.y + R - m.y) / st - 0.5));
    const z0 = Math.max(0, Math.floor((s.z - R - m.z) / st - 0.5)), z1 = Math.min(this.nz - 1, Math.ceil((s.z + R - m.z) / st - 0.5));
    const [r, g, b] = hexRGB(s.color), [f0, f1, f2, f3] = FINISH[s.f];
    for (let k = z0; k <= z1; k++) for (let j = y0; j <= y1; j++) for (let i = x0; i <= x1; i++) {
      const c = dabCover(s, m.x + (i + 0.5) * st, m.y + (j + 0.5) * st, m.z + (k + 0.5) * st) * s.a;
      if (c < 0.004) continue;
      const o = ((k * this.ny + j) * this.nx + i) * 4, q = 1 - c;
      if (s.t === 'erase') { for (let e = 0; e < 4; e++) { C[o + e] *= q; F[o + e] *= q; } continue; }
      const w = c * 255;
      C[o] = C[o] * q + r * w; C[o + 1] = C[o + 1] * q + g * w; C[o + 2] = C[o + 2] * q + b * w; C[o + 3] = C[o + 3] * q + w;
      F[o] = F[o] * q + f0 * w; F[o + 1] = F[o + 1] * q + f1 * w; F[o + 2] = F[o + 2] * q + f2 * w; F[o + 3] = F[o + 3] * q + f3 * w;
    }
  }

  /** Brings the volume to this list of dabs; dabs added at the end are cheap, anything else starts over. */
  set(list: readonly PaintStroke[]): void {
    const keys = list.map((s) => JSON.stringify(s));
    let same = keys.length >= this.done.length;
    for (let i = 0; same && i < this.done.length; i++) same = keys[i] === this.done[i];
    if (same && keys.length === this.done.length) return;
    if (!same) { this.color.fill(0); this.finish.fill(0); }
    for (let i = same ? this.done.length : 0; i < list.length; i++) this.dab(list[i]);
    this.done = keys;
    this.texC.needsUpdate = this.texF.needsUpdate = true;
  }

  /** Coverage at a made point (tests, eyedropper). */
  at(x: number, y: number, z: number): { cover: number; rgb: [number, number, number] } {
    const i = Math.floor((x - this.min.x) / this.step), j = Math.floor((y - this.min.y) / this.step), k = Math.floor((z - this.min.z) / this.step);
    if (i < 0 || j < 0 || k < 0 || i >= this.nx || j >= this.ny || k >= this.nz) return { cover: 0, rgb: [0, 0, 0] };
    const o = ((k * this.ny + j) * this.nx + i) * 4, a = this.color[o + 3];
    return { cover: a / 255, rgb: a ? [this.color[o] / a, this.color[o + 1] / a, this.color[o + 2] / a] : [0, 0, 0] };
  }

  dispose(): void { this.texC.dispose(); this.texF.dispose(); }
}

/** The paint volumes of the toy being worked on, kept from one view to the next so an edit does not repaint everything. */
export class PaintStore {
  private vols = new Map<number, PaintVolume>();
  private key = '';

  /** Volumes for the layers that have paint (key -1 = core, 0.. = shell layers). */
  sync(paint: readonly PaintStroke[], B: Bounds, res: number, also: readonly number[] = []): Map<number, PaintVolume> {
    const key = JSON.stringify([B.min, B.max, res]);
    if (key !== this.key) { this.clear(); this.key = key; }
    const by = new Map<number, PaintStroke[]>();
    for (const l of also) by.set(l, []);
    for (const s of paint) { const l = by.get(s.layer); if (l) l.push(s); else by.set(s.layer, [s]); }
    for (const [layer, list] of by) {
      let v = this.vols.get(layer);
      if (!v) this.vols.set(layer, (v = new PaintVolume(B, res)));
      v.set(list);
    }
    // A layer whose last dab was undone keeps its (now empty) volume: the view on screen is still bound to it.
    for (const [layer, v] of this.vols) if (!by.has(layer)) v.set([]);
    return this.vols;
  }

  get(layer: number): PaintVolume | undefined { return this.vols.get(layer); }
  clear(): void { for (const v of this.vols.values()) v.dispose(); this.vols.clear(); }
}
