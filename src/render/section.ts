// The cross-section: the toy sliced by an upright plane, from the solver's own mesh as it is right now. The core is cut
// tet by tet (every point knows where it was in the made shape, which says what material it is), its outline is fitted
// to the smooth surface, and every coat is sliced through its real thickness.
import * as THREE from 'three';
import type { ToyState } from '../physics/toystate';
import { hexRGB } from '../physics/materials';
import { depthField, insideMaterial, insideUniforms, updateSacs } from './inside';
import { applySSS, type InsideUniforms } from './sss';
import { lin } from './patterns';

const FACE = [[1, 2, 3], [0, 3, 2], [0, 1, 3], [0, 2, 1]];
const EDGE = [[0, 1], [0, 2], [0, 3], [1, 2], [1, 3], [2, 3]];

/** Growing vertex buffers that are refilled every frame. */
class Soup {
  readonly geo = new THREE.BufferGeometry();
  private data: Record<string, { a: Float32Array; k: number }> = {};
  n = 0;
  private cap = 0;
  constructor(private readonly fields: Record<string, number>) { this.grow(3000); }
  private grow(cap: number): void {
    this.cap = cap;
    this.geo.dispose();
    for (const [name, k] of Object.entries(this.fields)) {
      const a = new Float32Array(cap * k), old = this.data[name];
      if (old) a.set(old.a);
      this.data[name] = { a, k };
      this.geo.setAttribute(name, new THREE.BufferAttribute(a, k).setUsage(THREE.DynamicDrawUsage));
    }
  }
  arr(name: string): Float32Array { return this.data[name].a; }
  room(n: number): void { if (this.n + n > this.cap) this.grow(Math.max(this.cap * 2, this.n + n)); }
  flush(): void {
    this.geo.setDrawRange(0, this.n);
    for (const name of Object.keys(this.fields)) {
      const at = this.geo.getAttribute(name) as THREE.BufferAttribute;
      at.clearUpdateRanges(); at.addUpdateRange(0, this.n * at.itemSize); at.needsUpdate = true;
    }
  }
}

export class SectionView {
  readonly group = new THREE.Group();
  /** Keeps what lies behind it: for the clipped surfaces. */
  readonly plane = new THREE.Plane(new THREE.Vector3(0, 0, -1), 0);
  /** Where the cut goes through the toy: -1..1 of its half depth, and which way it faces (radians about the vertical). */
  offset = 0; turn = 0;
  /** Core triangles and coat quads of the last slice, and the area of each (tests, readout). */
  readonly stats = { core: 0, coat: 0, coreArea: 0, coatArea: [] as number[] };
  private readonly u: InsideUniforms;
  private readonly core = new Soup({ position: 3, normal: 3, color: 3, aMade: 3, aDepth: 1 });
  private readonly coat = new Soup({ position: 3, normal: 3, color: 3 });
  private readonly depth: ((x: number, y: number, z: number) => number) | null;
  private readonly c1: [number, number, number];
  private loop: Float64Array = new Float64Array(0); private loopN = 0;
  /** Coat colours per layer and tile (linear). */
  private readonly tint: Float32Array[];

  constructor(private readonly w: ToyState) {
    const r = w.recipe;
    this.u = insideUniforms(r, w.filler.porosity);
    this.depth = depthField(r);
    this.c1 = lin(hexRGB(r.filler.color));
    const m = new THREE.Mesh(this.core.geo, insideMaterial(w, this.u));
    const cm = new THREE.MeshPhysicalMaterial({ vertexColors: true, roughness: 0.4, clearcoat: 0.4, side: THREE.DoubleSide });
    applySSS(cm, { amount: 0.3, tint: new THREE.Color(1, 0.95, 0.9), wrap: 0.4, squash: 0 }, false);
    const k = new THREE.Mesh(this.coat.geo, cm);
    for (const o of [m, k]) { o.frustumCulled = false; o.receiveShadow = true; o.renderOrder = 4; this.group.add(o); }
    this.tint = w.layers.map((L) => {
      const n = L.shell.tileCount, out = new Float32Array(n * 3);
      for (let t = 0; t < n; t++) { const c = lin([L.shell.color[t * 3], L.shell.color[t * 3 + 1], L.shell.color[t * 3 + 2]]); out[t * 3] = c[0]; out[t * 3 + 1] = c[1]; out[t * 3 + 2] = c[2]; }
      return out;
    });
  }

  update(center: ArrayLike<number>): void {
    const w = this.w, B = w.asset.bounds, half = Math.max(B.max[0] - B.min[0], B.max[2] - B.min[2]) / 2;
    const nx = Math.sin(this.turn), nz = Math.cos(this.turn), at = this.offset * half * 0.96 + nx * center[0] + nz * center[2];
    this.plane.normal.set(-nx, 0, -nz); this.plane.constant = at;
    updateSacs(this.u, w);
    this.outline(nx, nz, at);
    this.sliceCore(nx, nz, at);
    this.sliceCoats(nx, nz, at);
  }

  /** The smooth surface where the plane meets it: segments as (x, y, z, made x, y, z) pairs. */
  private outline(nx: number, nz: number, at: number): void {
    const w = this.w, P = w.vis, I = w.asset.surface.indices, R = w.asset.surface.positions;
    let L = this.loop, n = 0;
    for (let t = 0; t < I.length; t += 3) {
      const a = I[t] * 3, b = I[t + 1] * 3, c = I[t + 2] * 3;
      const da = P[a] * nx + P[a + 2] * nz - at, db = P[b] * nx + P[b + 2] * nz - at, dc = P[c] * nx + P[c + 2] * nz - at;
      if ((da > 0) === (db > 0) && (db > 0) === (dc > 0)) continue;
      if ((n + 1) * 12 > L.length) { const g = new Float64Array(Math.max(4800, L.length * 2)); g.set(L); L = this.loop = g; }
      let o = n * 12;
      for (const [p, q, dp, dq] of [[a, b, da, db], [b, c, db, dc], [c, a, dc, da]]) {
        if ((dp > 0) === (dq > 0)) continue;
        const k = dp / (dp - dq);
        for (let j = 0; j < 3; j++) { L[o + j] = P[p + j] + (P[q + j] - P[p + j]) * k; L[o + 3 + j] = R[p + j] + (R[q + j] - R[p + j]) * k; }
        o += 6;
      }
      n++;
    }
    this.loopN = n;
  }

  /** Moves a point of the cut's rim onto the smooth surface. */
  private fit(v: number[]): void {
    const L = this.loop;
    let best = 0.02, bi = -1, bk = 0;
    for (let i = 0; i < this.loopN; i++) {
      const o = i * 12, ex = L[o + 6] - L[o], ey = L[o + 7] - L[o + 1], ez = L[o + 8] - L[o + 2], l = ex * ex + ey * ey + ez * ez;
      const px = v[0] - L[o], py = v[1] - L[o + 1], pz = v[2] - L[o + 2], k = l > 1e-12 ? Math.min(1, Math.max(0, (px * ex + py * ey + pz * ez) / l)) : 0;
      const dx = px - ex * k, dy = py - ey * k, dz = pz - ez * k, d = dx * dx + dy * dy + dz * dz;
      if (d < best) { best = d; bi = o; bk = k; }
    }
    if (bi < 0) return;
    for (let j = 0; j < 6; j++) v[j] = L[bi + j] + (L[bi + 6 + j] - L[bi + j]) * bk;
    v[6] = 0;
  }

  /** Edges of the outer skin (not of cut faces), for the mesh as it is now. */
  private skin = new Set<number>(); private skinOf = -1;
  private findSkin(): void {
    const w = this.w, T = w.body.tets, N = w.asset.tetNbr;
    if (this.skinOf === w.topoVersion) return;
    this.skinOf = w.topoVersion; this.skin.clear();
    for (let t = 0; t < w.body.nT; t++) for (let f = 0; f < 4; f++) {
      if (N[t * 4 + f] >= 0 || !this.outside(t, f)) continue;
      const q = FACE[f];
      for (let k = 0; k < 3; k++) { const a = T[t * 4 + q[k]], b = T[t * 4 + q[(k + 1) % 3]]; this.skin.add(a < b ? a * map0 + b : b * map0 + a); }
    }
  }
  /** Was this open face part of the toy's skin when it was made? */
  private outside(t: number, f: number): boolean { return this.w.made.tetNbr[t * 4 + f] < 0; }

  private sliceCore(nx: number, nz: number, at: number): void {
    const w = this.w, X = w.nodes, M = w.asset.tet.nodes, T = w.body.tets, N = w.asset.tetNbr, S = this.core, D = new Float64Array(4);
    S.n = 0;
    this.findSkin();
    const skin = this.skin, on = (a: number, b: number) => skin.has(a < b ? a * map0 + b : b * map0 + a);
    let area = 0;
    const pt = (i: number, j: number, di: number, dj: number): number[] => {
      const k = di / (di - dj), a = i * 3, b = j * 3, v = [0, 0, 0, 0, 0, 0, 9];
      for (let q = 0; q < 3; q++) { v[q] = X[a + q] + (X[b + q] - X[a + q]) * k; v[3 + q] = M[a + q] + (M[b + q] - M[a + q]) * k; }
      if (this.depth) v[6] = Math.max(0, this.depth(v[3], v[4], v[5]));
      return v;
    };
    for (let t = 0; t < w.body.nT; t++) {
      let s = 0;
      for (let k = 0; k < 4; k++) { const o = T[t * 4 + k] * 3; D[k] = X[o] * nx + X[o + 2] * nz - at; if (D[k] > 0) s |= 1 << k; }
      if (s === 0 || s === 15) continue;
      // A point on an edge of the skin belongs on the smooth surface, for every tet around that edge.
      const p: (number[] | null)[] = EDGE.map(([a, b]) => {
        if ((D[a] > 0) === (D[b] > 0)) return null;
        const i = T[t * 4 + a], j = T[t * 4 + b], v = pt(i, j, D[a], D[b]);
        if (on(i, j)) this.fit(v);
        return v;
      });
      // The rim runs through this tet where one of its open faces is cut.
      const poly: number[][] = [], seen = new Set<number>();
      let e = p.findIndex(Boolean);
      const rim: boolean[] = [];
      // Walk around the polygon: neighbouring corners share a face.
      while (e >= 0 && !seen.has(e)) {
        seen.add(e); poly.push(p[e]!);
        let next = -1, open = false;
        for (let g = 0; g < 6 && next < 0; g++) {
          if (seen.has(g) || !p[g]) continue;
          const f = FACE.findIndex((q) => EDGE[e].every((v) => q.includes(v)) && EDGE[g].every((v) => q.includes(v)));
          if (f >= 0) { next = g; open = N[t * 4 + f] < 0 && this.outside(t, f); }
        }
        if (next < 0) {
          const first = p.findIndex(Boolean), f = FACE.findIndex((q) => EDGE[e].every((v) => q.includes(v)) && EDGE[first].every((v) => q.includes(v)));
          open = f >= 0 && N[t * 4 + f] < 0 && this.outside(t, f);
        }
        rim.push(open);
        e = next;
      }
      const out: number[][] = [];
      for (let i = 0; i < poly.length; i++) {
        const a = poly[i], b = poly[(i + 1) % poly.length];
        out.push(a);
        if (rim[i]) { const mid = a.map((v, k) => (v + b[k]) / 2); this.fit(mid); out.push(mid); }
      }
      S.room((out.length - 2) * 3);
      const P = S.arr('position'), Nn = S.arr('normal'), C = S.arr('color'), Md = S.arr('aMade'), Dp = S.arr('aDepth');
      for (let i = 1; i + 1 < out.length; i++) {
        const a = out[0], b = out[i], c = out[i + 1], twice = facing(a, b, c, nx, nz);
        area += Math.abs(twice) / 2;
        for (const v of twice < 0 ? [a, c, b] : [a, b, c]) {
          const o = S.n++ * 3;
          P[o] = v[0]; P[o + 1] = v[1]; P[o + 2] = v[2]; Nn[o] = nx; Nn[o + 1] = 0; Nn[o + 2] = nz;
          C[o] = this.c1[0]; C[o + 1] = this.c1[1]; C[o + 2] = this.c1[2]; Md[o] = v[3]; Md[o + 1] = v[4]; Md[o + 2] = v[5]; Dp[o / 3] = v[6];
        }
      }
    }
    this.stats.core = S.n / 3; this.stats.coreArea = area;
    S.flush();
  }

  private sliceCoats(nx: number, nz: number, at: number): void {
    const S = this.coat;
    S.n = 0; this.stats.coatArea = [];
    const Q = [new Float64Array(3), new Float64Array(3), new Float64Array(3), new Float64Array(3), new Float64Array(3), new Float64Array(3)], d = new Float64Array(6);
    for (const L of this.w.layers) {
      let area = 0;
      if (L.real) {
        const T = L.asset.tiles, sh = L.shell, I = this.w.made.surface.indices, map = this.copies(L.index), tint = this.tint[L.index];
        for (let t = 0; t < T.count; t++) {
          if (!sh.coated[t] || !sh.attached[t]) continue;
          for (let k = T.triStart[t]; k < T.triStart[t + 1]; k++) {
            const tri = T.tris[k] * 3;
            let pos = 0;
            for (let j = 0; j < 3; j++) {
              const c = map.get(t * map0 + I[tri + j])! * 3;
              for (let q = 0; q < 3; q++) { Q[j][q] = L.top[c + q]; Q[j + 3][q] = L.bot[c + q]; }
              d[j] = Q[j][0] * nx + Q[j][2] * nz - at; d[j + 3] = Q[j + 3][0] * nx + Q[j + 3][2] * nz - at;
              pos += (d[j] > 0 ? 1 : 0) + (d[j + 3] > 0 ? 1 : 0);
            }
            if (pos === 0 || pos === 6) continue;
            // The bit of coat over one triangle is a prism: three tets.
            for (const g of [[0, 1, 2, 3], [1, 2, 3, 4], [2, 3, 4, 5]]) area += this.sliceTet(S, Q, d, g, nx, nz, tint, t);
          }
        }
      }
      this.stats.coatArea.push(area);
    }
    this.stats.coat = S.n / 3;
    S.flush();
  }

  private sliceTet(S: Soup, Q: Float64Array[], d: Float64Array, g: number[], nx: number, nz: number, tint: Float32Array, tile: number): number {
    const up = g.filter((i) => d[i] > 0), dn = g.filter((i) => d[i] <= 0);
    if (!up.length || !dn.length) return 0;
    const cut = (i: number, j: number) => { const k = d[i] / (d[i] - d[j]); return [Q[i][0] + (Q[j][0] - Q[i][0]) * k, Q[i][1] + (Q[j][1] - Q[i][1]) * k, Q[i][2] + (Q[j][2] - Q[i][2]) * k]; };
    const poly = up.length === 2 ? [cut(up[0], dn[0]), cut(up[0], dn[1]), cut(up[1], dn[1]), cut(up[1], dn[0])]
      : up.length === 1 ? dn.map((j) => cut(up[0], j)) : up.map((i) => cut(i, dn[0]));
    S.room(6);
    const P = S.arr('position'), N = S.arr('normal'), C = S.arr('color');
    let area = 0;
    for (let i = 1; i + 1 < poly.length; i++) {
      const a = poly[0], b = poly[i], c = poly[i + 1], twice = facing(a, b, c, nx, nz);
      area += Math.abs(twice) / 2;
      for (const v of twice < 0 ? [a, c, b] : [a, b, c]) {
        const o = S.n++ * 3;
        // A hair in front of the core's cut, which it borders on.
        P[o] = v[0] + nx * 0.0015; P[o + 1] = v[1]; P[o + 2] = v[2] + nz * 0.0015; N[o] = nx; N[o + 1] = 0; N[o + 2] = nz;
        C[o] = tint[tile * 3]; C[o + 1] = tint[tile * 3 + 1]; C[o + 2] = tint[tile * 3 + 2];
      }
    }
    return area;
  }

  /** (tile, surface point) -> the coat's own copy of that point. */
  private maps = new Map<number, Map<number, number>>();
  private copies(layer: number): Map<number, number> {
    let m = this.maps.get(layer);
    if (!m) {
      m = new Map();
      const T = this.w.layers[layer].asset.tiles;
      for (let t = 0; t < T.count; t++) for (let k = T.vertStart[t]; k < T.vertStart[t + 1]; k++) m.set(t * map0 + T.verts[k], k);
      this.maps.set(layer, m);
    }
    return m;
  }

  dispose(): void { this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) { m.geometry.dispose(); (m.material as THREE.Material).dispose(); } }); }
}
/** Twice the area of a triangle lying in the cut, negative when it is wound to face away from the viewer. */
function facing(a: number[], b: number[], c: number[], nx: number, nz: number): number {
  const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
  return (uy * vz - uz * vy) * nx + (ux * vy - uy * vx) * nz;
}
/** Keys are tile x this + point: more points than any surface has. */
const map0 = 1 << 20;
