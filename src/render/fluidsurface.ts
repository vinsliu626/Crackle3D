// One wet surface around the spilled particles of a filling. The particles are splatted into a sparse density grid
// (8x8x8 blocks, only where there is fluid) and the iso-surface is extracted with surface nets, so a puddle, a drip or a
// single drop all come out as closed, smoothly shaded shapes that follow the simulated particles every frame.
import * as THREE from 'three';

const B = 8, B3 = B * B * B, L = B + 1;
/** Kernel radius and grid step in particle radii; with this level a lone particle is drawn at its own size. */
const REACH = 2.6, STEP = 0.75, ISO = 0.52;

interface Block { i: number; j: number; k: number; d: Float32Array; c: Float32Array | null; v: Int32Array; f: Uint8Array; used: boolean }

export class FluidSurface {
  readonly mesh: THREE.Mesh;
  private readonly h: number; private readonly R: number;
  private readonly map = new Map<number, Block>();
  private readonly live: Block[] = []; private readonly pool: Block[] = [];
  private pos = new Float32Array(0); private nor = new Float32Array(0); private col = new Float32Array(0); private idx = new Uint32Array(0);
  private nv = 0; private ni = 0;
  private readonly D = new Float32Array(L * L * L);

  constructor(radius: number, material: THREE.Material, private readonly colored: boolean) {
    this.h = radius * STEP; this.R = radius * REACH;
    this.mesh = new THREE.Mesh(new THREE.BufferGeometry(), material);
    this.mesh.frustumCulled = false; this.mesh.visible = false;
    this.mesh.castShadow = true; this.mesh.receiveShadow = true;
    this.grow(3000, 18000);
  }

  begin(): void {
    for (const b of this.live) this.pool.push(b);
    this.live.length = 0; this.map.clear();
  }

  /** Adds a drop at p; `flat` < 1 squashes it along the unit normal n (it lies on something), wider across. */
  add(px: number, py: number, pz: number, nx: number, ny: number, nz: number, flat: number, r = 0, g = 0, b = 0): void {
    const h = this.h, wide = 1 / Math.sqrt(flat), reach = this.R * wide, iR = 1 / (this.R * this.R);
    const kt = (1 / (wide * wide)) * iR, kn = (1 / (flat * flat)) * iR - kt;
    const i0 = Math.ceil((px - reach) / h), i1 = Math.floor((px + reach) / h), j0 = Math.ceil((py - reach) / h), j1 = Math.floor((py + reach) / h);
    const k0 = Math.ceil((pz - reach) / h), k1 = Math.floor((pz + reach) / h);
    // One cell of margin below: the cells there hold the surface's vertices.
    for (let bk = (k0 - 1) >> 3; bk <= k1 >> 3; bk++) for (let bj = (j0 - 1) >> 3; bj <= j1 >> 3; bj++) for (let bi = (i0 - 1) >> 3; bi <= i1 >> 3; bi++) {
      const blk = this.block(bi, bj, bk), d = blk.d, c = blk.c;
      const ox = bi * B, oy = bj * B, oz = bk * B;
      for (let k = Math.max(k0, oz); k <= Math.min(k1, oz + B - 1); k++) {
        const dz = k * h - pz;
        for (let j = Math.max(j0, oy); j <= Math.min(j1, oy + B - 1); j++) {
          const dy = j * h - py;
          let o = (Math.max(i0, ox) - ox) + (j - oy) * B + (k - oz) * B * B;
          for (let i = Math.max(i0, ox); i <= Math.min(i1, ox + B - 1); i++, o++) {
            const dx = i * h - px, dn = dx * nx + dy * ny + dz * nz, q = 1 - ((dx * dx + dy * dy + dz * dz) * kt + dn * dn * kn);
            if (q <= 0) continue;
            const w = q * q * q;
            d[o] += w;
            if (c) { c[o * 3] += r * w; c[o * 3 + 1] += g * w; c[o * 3 + 2] += b * w; }
          }
        }
      }
    }
  }

  private block(i: number, j: number, k: number): Block {
    const key = ((i + 512) * 1024 + (j + 512)) * 1024 + (k + 512);
    let b = this.map.get(key);
    if (b) return b;
    b = this.pool.pop() ?? { i, j, k, d: new Float32Array(B3), c: this.colored ? new Float32Array(B3 * 3) : null, v: new Int32Array(B3), f: new Uint8Array(B3), used: false };
    b.i = i; b.j = j; b.k = k; b.used = false;
    b.d.fill(0); b.c?.fill(0);
    this.map.set(key, b); this.live.push(b);
    return b;
  }

  private near(b: Block, x: number, y: number, z: number): Block | undefined {
    return x || y || z ? this.map.get(((b.i + x + 512) * 1024 + (b.j + y + 512)) * 1024 + (b.k + z + 512)) : b;
  }

  /** Extracts the surface of everything added since begin(). */
  end(): void {
    this.nv = 0; this.ni = 0;
    for (const b of this.live) this.vertices(b);
    for (const b of this.live) if (b.used) this.quads(b);
    const g = this.mesh.geometry;
    this.mesh.visible = this.ni > 0;
    g.setDrawRange(0, this.ni);
    if (!this.ni) return;
    const up = (name: string, n: number) => { const a = g.getAttribute(name) as THREE.BufferAttribute; a.clearUpdateRanges(); a.addUpdateRange(0, n); a.needsUpdate = true; };
    up('position', this.nv * 3); up('normal', this.nv * 3);
    if (this.colored) up('color', this.nv * 3);
    const ix = g.getIndex()!; ix.clearUpdateRanges(); ix.addUpdateRange(0, this.ni); ix.needsUpdate = true;
  }

  private vertices(b: Block): void {
    const D = this.D, h = this.h;
    let hi = 0;
    for (let z = 0; z < 2; z++) for (let y = 0; y < 2; y++) for (let x = 0; x < 2; x++) {
      const s = this.near(b, x, y, z)?.d;
      for (let k = z ? B : 0; k < (z ? L : B); k++) for (let j = y ? B : 0; j < (y ? L : B); j++) for (let i = x ? B : 0; i < (x ? L : B); i++) {
        const v = s ? s[(i & 7) + (j & 7) * B + (k & 7) * B * B] : 0;
        D[i + j * L + k * L * L] = v;
        if (v > hi) hi = v;
      }
    }
    if (hi <= ISO) return;
    b.used = true;
    for (let k = 0, o = 0; k < B; k++) for (let j = 0; j < B; j++) for (let i = 0; i < B; i++, o++) {
      const q = i + j * L + k * L * L;
      const c0 = D[q], c1 = D[q + 1], c2 = D[q + L], c3 = D[q + L + 1], c4 = D[q + L * L], c5 = D[q + L * L + 1], c6 = D[q + L * L + L], c7 = D[q + L * L + L + 1];
      const m = (c0 > ISO ? 1 : 0) | (c1 > ISO ? 2 : 0) | (c2 > ISO ? 4 : 0) | (c3 > ISO ? 8 : 0) | (c4 > ISO ? 16 : 0) | (c5 > ISO ? 32 : 0) | (c6 > ISO ? 64 : 0) | (c7 > ISO ? 128 : 0);
      if (m === 0 || m === 255) { b.v[o] = -1; b.f[o] = 0; continue; }
      let x = 0, y = 0, z = 0, n = 0, t = 0;
      if ((c0 > ISO) !== (c1 > ISO)) { x += (ISO - c0) / (c1 - c0); n++; }
      if ((c2 > ISO) !== (c3 > ISO)) { x += (ISO - c2) / (c3 - c2); y++; n++; }
      if ((c4 > ISO) !== (c5 > ISO)) { x += (ISO - c4) / (c5 - c4); z++; n++; }
      if ((c6 > ISO) !== (c7 > ISO)) { x += (ISO - c6) / (c7 - c6); y++; z++; n++; }
      if ((c0 > ISO) !== (c2 > ISO)) { y += (ISO - c0) / (c2 - c0); n++; }
      if ((c1 > ISO) !== (c3 > ISO)) { y += (ISO - c1) / (c3 - c1); x++; n++; }
      if ((c4 > ISO) !== (c6 > ISO)) { y += (ISO - c4) / (c6 - c4); z++; n++; }
      if ((c5 > ISO) !== (c7 > ISO)) { y += (ISO - c5) / (c7 - c5); x++; z++; n++; }
      if ((c0 > ISO) !== (c4 > ISO)) { z += (ISO - c0) / (c4 - c0); n++; }
      if ((c1 > ISO) !== (c5 > ISO)) { z += (ISO - c1) / (c5 - c1); x++; n++; }
      if ((c2 > ISO) !== (c6 > ISO)) { z += (ISO - c2) / (c6 - c2); y++; n++; }
      if ((c3 > ISO) !== (c7 > ISO)) { z += (ISO - c3) / (c7 - c3); x++; y++; n++; }
      x /= n; y /= n; z /= n;
      if (this.nv * 3 + 3 > this.pos.length) this.grow(this.nv * 2, this.idx.length);
      const v = this.nv++, p = v * 3;
      this.pos[p] = (b.i * B + i + x) * h; this.pos[p + 1] = (b.j * B + j + y) * h; this.pos[p + 2] = (b.k * B + k + z) * h;
      // Outward normal: down the density gradient, interpolated at the vertex.
      const X = 1 - x, Y = 1 - y, Z = 1 - z;
      const gx = ((c0 - c1) * Y + (c2 - c3) * y) * Z + ((c4 - c5) * Y + (c6 - c7) * y) * z;
      const gy = ((c0 - c2) * X + (c1 - c3) * x) * Z + ((c4 - c6) * X + (c5 - c7) * x) * z;
      const gz = ((c0 - c4) * X + (c1 - c5) * x) * Y + ((c2 - c6) * X + (c3 - c7) * x) * y;
      t = Math.hypot(gx, gy, gz) || 1;
      this.nor[p] = gx / t; this.nor[p + 1] = gy / t; this.nor[p + 2] = gz / t;
      if (this.colored) {
        const nx = Math.round(x), ny = Math.round(y), nz = Math.round(z);
        this.sample(b, i + nx, j + ny, k + nz, p);
      }
      b.v[o] = v;
      b.f[o] = (m & 1) | (m & 2) | (m & 4) | (m & 16 ? 8 : 0);
    }
  }

  /** Density-weighted colour at a grid node (or the vertex's own cell corner when that node is empty). */
  private sample(b: Block, i: number, j: number, k: number, p: number): void {
    const n = this.near(b, i >> 3, j >> 3, k >> 3), o = (i & 7) + (j & 7) * B + (k & 7) * B * B;
    const w = n ? n.d[o] : 0;
    if (n?.c && w > 1e-4) for (let q = 0; q < 3; q++) this.col[p + q] = n.c[o * 3 + q] / w;
    else for (let q = 0; q < 3; q++) this.col[p + q] = p ? this.col[p - 3 + q] : 0.5;
  }

  private quads(b: Block): void {
    const V = (i: number, j: number, k: number): number => {
      const s = i < 0 || j < 0 || k < 0 ? this.near(b, i < 0 ? -1 : 0, j < 0 ? -1 : 0, k < 0 ? -1 : 0) : b;
      return s && s.used ? s.v[(i & 7) + (j & 7) * B + (k & 7) * B * B] : -1;
    };
    for (let k = 0, o = 0; k < B; k++) for (let j = 0; j < B; j++) for (let i = 0; i < B; i++, o++) {
      if (b.v[o] < 0) continue;
      const f = b.f[o], a = b.v[o], s = (f & 1) !== 0;
      if (s !== ((f & 2) !== 0)) this.quad(V(i, j - 1, k - 1), V(i, j, k - 1), a, V(i, j - 1, k), s);
      if (s !== ((f & 4) !== 0)) this.quad(V(i - 1, j, k - 1), V(i - 1, j, k), a, V(i, j, k - 1), s);
      if (s !== ((f & 8) !== 0)) this.quad(V(i - 1, j - 1, k), V(i, j - 1, k), a, V(i - 1, j, k), s);
    }
  }

  private quad(a: number, b: number, c: number, d: number, out: boolean): void {
    if (a < 0 || b < 0 || c < 0 || d < 0) return;
    if (this.ni + 6 > this.idx.length) this.grow(this.pos.length / 3, this.idx.length * 2);
    const I = this.idx, n = this.ni;
    I[n] = a; I[n + 3] = a;
    if (out) { I[n + 1] = b; I[n + 2] = c; I[n + 4] = c; I[n + 5] = d; }
    else { I[n + 1] = c; I[n + 2] = b; I[n + 4] = d; I[n + 5] = c; }
    this.ni += 6;
  }

  private grow(verts: number, indices: number): void {
    const g = new THREE.BufferGeometry();
    const more = (old: Float32Array) => { const a = new Float32Array(verts * 3); a.set(old.subarray(0, a.length)); return a; };
    this.pos = more(this.pos); this.nor = more(this.nor);
    const ix = new Uint32Array(indices); ix.set(this.idx.subarray(0, indices)); this.idx = ix;
    const attr = (a: Float32Array) => new THREE.BufferAttribute(a, 3).setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('position', attr(this.pos)); g.setAttribute('normal', attr(this.nor));
    if (this.colored) { this.col = more(this.col); g.setAttribute('color', attr(this.col)); }
    g.setIndex(new THREE.BufferAttribute(this.idx, 1).setUsage(THREE.DynamicDrawUsage));
    this.mesh.geometry.dispose();
    this.mesh.geometry = g;
  }

  /** For tests: vertex and index counts and the raw arrays. */
  data(): { pos: Float32Array; nor: Float32Array; idx: Uint32Array; nv: number; ni: number } {
    return { pos: this.pos, nor: this.nor, idx: this.idx, nv: this.nv, ni: this.ni };
  }
}
