// Cutting: a blade separates the material it passed through.
//
// Everything is decided in the made (rest) shape, so a toy that is squashed or already in pieces is cut where the
// blade really touches its material. Along the blade's plane the tets are sorted to one side or the other; the faces
// between the sides are the possible cut, and those the blade has reached open: their nodes move onto the plane (so
// the cut is straight although the tets are not), each node is split into one per side, and edges, skin, clusters,
// surface and masses are rebuilt around that. Elements keep their strain and history. Nothing is deleted.
//
// The visible surface is cut exactly at the plane: triangles across it are clipped, and the cross-section between
// them gets its own faces, bound to the tets of its side. The shell along the blade breaks, a sac the blade opens
// drains through the cut, and pieces that no longer hang together move on their own.
import type { BodyAsset } from '../geometry/build';
import { layerAsset } from './layers';
import { closestOnTriangle, type SurfaceEmbedding } from '../geometry/embed';
import { capMesh, tipSegment, type CutRegion } from '../geometry/capmesh';
import type { SoftBody } from './softbody';

import { CUT_NODES, CUT_VERTS } from './protocol';
export { CUT_NODES, CUT_VERTS };

/** The blade's plane in the made shape: a point on it, along the stroke, and into the toy (unit, perpendicular). */
export interface Blade { p: [number, number, number]; u: [number, number, number]; f: [number, number, number] }

/** The visible mesh after a cut, for whoever draws the toy (see ToyView). */
export interface Topology {
  version: number;
  /** Tets, face neighbours and made positions of the physics mesh (nodes are added, tets stay). */
  tets: Uint32Array; nbr: Int32Array; nodes: Float64Array;
  /** Visible points: made positions and normals, the tet each is bound to. The first ones are the uncut toy's. */
  rest: Float32Array; normals: Float32Array; tet: Uint32Array;
  /** Added points on the outside lie between two others: ids and position between them (cut faces: -1). */
  parents: Int32Array; mix: Float32Array;
  /** Triangles; from `outer` on they are cut faces. */
  indices: Uint32Array; outer: number;
}

/** What the world does when a cut went further. */
export interface CutHooks {
  /** Tiles the blade went through and bonds it separated, per layer (called with the plane). */
  shell(near: (x: number, y: number, z: number) => number | null): void;
  /** Tet faces that just opened (tet * 4 + face), in facing pairs. */
  faces(list: number[]): void;
}

interface CutFace { l: number; r: number; lc: [number, number, number]; rc: [number, number, number] }
interface Stroke {
  blade: Blade; n: [number, number, number];
  /** Tets of the piece being cut: 0 other piece, 1 left, 2 right. */
  side: Uint8Array;
  /** Faces between the sides not cut yet: tet * 4 + face on the left, u, v of the middle. */
  open: { l: number; r: number; u: number; v: number }[];
  baseN: number; baseTris: Uint32Array; baseOuter: number;
  /** Signed distance of the visible points from the plane. */
  d: Float32Array;
  grid: Map<number, number[]>; cell: number;
  vol: Float64Array;
}

const FACE = [[1, 2, 3], [0, 3, 2], [0, 1, 3], [0, 2, 1]];

export class Cutter {
  /** Bumped by every change of the mesh (and by the reset that undoes them). */
  version = 0;
  /** Separate pieces of the toy, and which one each tet belongs to. */
  pieces = 1;
  piece: Int32Array;
  /** The toy has been cut. */
  get active(): boolean { return this.faces.length > 0; }
  /** Area cut so far (made shape). */
  area = 0;

  private readonly nT: number;
  private readonly n0: number;
  private readonly nv: number;
  private tets: Uint32Array; private nbr: Int32Array;
  private nodes: Float64Array;
  /** The uncut toy's node each node comes from. */
  private orig: Int32Array;
  private nodeTets: { start: Int32Array; list: Int32Array };
  private outerCorners!: Uint32Array; private skinCorners!: Int32Array;
  private faces: CutFace[] = [];
  // Visible mesh.
  private vn = 0;
  private vRest: Float32Array; private vNrm: Float32Array; private vTet: Uint32Array; private vW: Float32Array;
  private vCanon: Int32Array; private vPar: Int32Array; private vMix: Float32Array;
  private tris: Uint32Array; private outer = 0;
  private stroke: Stroke | null = null;
  private twin = new Int32Array(0);
  private probeOwner: { probe: Int32Array; tile: Int32Array }[] = [];

  constructor(readonly made: BodyAsset, private asset: BodyAsset, private layers: () => BodyAsset[], private body: () => SoftBody) {
    this.nT = made.tet.tets.length / 4;
    this.n0 = made.tet.nodes.length / 3;
    this.nv = made.surface.positions.length / 3;
    this.piece = new Int32Array(this.nT);
    this.tets = made.tet.tets; this.nbr = made.tetNbr; this.nodes = made.tet.nodes; this.orig = new Int32Array(0);
    this.nodeTets = { start: new Int32Array(0), list: new Int32Array(0) };
    this.vRest = made.surface.positions; this.vNrm = made.surface.normals; this.vTet = made.visEmbed.tet; this.vW = made.visEmbed.w;
    this.vCanon = this.vPar = new Int32Array(0); this.vMix = new Float32Array(0);
    this.tris = made.surface.indices;
  }

  /** Room for another cut? */
  get full(): boolean { return this.vn > this.nv + CUT_VERTS - 2200 || this.body().n > this.body().nCap - 90; }

  /** Working copies and lookups, made at the first cut of a toy. */
  private prepare(): void {
    if (this.orig.length) return;
    const A = this.made, T = A.tet.tets, cap = this.body().nCap, nT = this.nT;
    this.tets = T.slice(); this.nbr = A.tetNbr.slice(); this.twin = new Int32Array(nT * 4).fill(-1);
    this.nodes = new Float64Array(cap * 3); this.nodes.set(A.tet.nodes);
    this.orig = new Int32Array(cap); for (let i = 0; i < this.n0; i++) this.orig[i] = i;
    const start = new Int32Array(this.n0 + 1);
    for (let k = 0; k < T.length; k++) start[T[k] + 1]++;
    for (let i = 0; i < this.n0; i++) start[i + 1] += start[i];
    const list = new Int32Array(T.length), fill = start.slice();
    for (let k = 0; k < T.length; k++) list[fill[T[k]]++] = k >> 2;
    this.nodeTets = { start, list };
    // The made surface as tet corners, and per skin edge the corners of its two triangles.
    const S = A.tet.surface, own = new Map<string, number>(), key = (a: number, b: number, c: number) => [a, b, c].sort((p, q) => p - q).join();
    for (let t = 0; t < nT; t++) for (let k = 0; k < 4; k++) if (A.tetNbr[t * 4 + k] < 0) own.set(key(T[t * 4 + FACE[k][0]], T[t * 4 + FACE[k][1]], T[t * 4 + FACE[k][2]]), t);
    this.outerCorners = new Uint32Array(S.length);
    const byEdge = new Map<number, number[]>();
    for (let q = 0; q < S.length; q += 3) {
      const t = own.get(key(S[q], S[q + 1], S[q + 2]))!;
      for (let j = 0; j < 3; j++) for (let k = 0; k < 4; k++) if (T[t * 4 + k] === S[q + j]) this.outerCorners[q + j] = t * 4 + k;
      for (let j = 0; j < 3; j++) {
        const a = S[q + j], b = S[q + ((j + 1) % 3)], ek = Math.min(a, b) * cap + Math.max(a, b);
        const l = byEdge.get(ek);
        if (l) l.push(q); else byEdge.set(ek, [q]);
      }
    }
    const E = A.tet.surfaceEdges, O = A.tet.edgeOpposite, ne = E.length / 2;
    this.skinCorners = new Int32Array(ne * 6);
    for (let e = 0; e < ne; e++) {
      const a = E[e * 2], b = E[e * 2 + 1], list = byEdge.get(Math.min(a, b) * cap + Math.max(a, b))!;
      for (let s = 0; s < 2; s++) {
        const c = O[e * 2 + s];
        const q = list.find((x) => c < 0 || S[x] === c || S[x + 1] === c || S[x + 2] === c) ?? list[0];
        const at = (n: number) => { for (let j = 0; j < 3; j++) if (S[q + j] === n) return this.outerCorners[q + j]; return this.outerCorners[q]; };
        this.skinCorners[e * 6 + s * 3] = at(a); this.skinCorners[e * 6 + s * 3 + 1] = at(b); this.skinCorners[e * 6 + s * 3 + 2] = c < 0 ? at(a) : at(c);
      }
    }
    // Shell probes keep the surface triangle they are bound to.
    const tri = new Map<string, number>();
    for (let q = 0; q < S.length; q += 3) tri.set(S[q] + ',' + S[q + 1] + ',' + S[q + 2], q / 3);
    const owner = (e: SurfaceEmbedding) => { const o = new Int32Array(e.tri.length / 3); for (let i = 0; i < o.length; i++) o[i] = tri.get(e.tri[i * 3] + ',' + e.tri[i * 3 + 1] + ',' + e.tri[i * 3 + 2]) ?? 0; return o; };
    this.probeOwner = this.layers().map((L) => ({ probe: owner(L.probeSurf), tile: owner(L.tileSurf) }));
    // Visible mesh with room to grow.
    const vc = this.nv + CUT_VERTS, grow = <A2 extends Float32Array | Uint32Array>(a: A2, k: number): A2 => { const b = new (a.constructor as new (n: number) => A2)(vc * k); b.set(a); return b; };
    this.vRest = grow(A.surface.positions, 3); this.vNrm = grow(A.surface.normals, 3); this.vTet = grow(A.visEmbed.tet, 1); this.vW = grow(A.visEmbed.w, 4);
    this.vCanon = new Int32Array(vc); for (let i = 0; i < vc; i++) this.vCanon[i] = i;
    this.vPar = new Int32Array(vc * 2).fill(-1); this.vMix = new Float32Array(vc);
    this.vn = this.nv;
    this.tris = A.surface.indices; this.outer = this.tris.length / 3;
  }

  /** Back to the uncut toy (the body restores its own copy). */
  reset(): void {
    this.stroke = null;
    if (!this.orig.length) return;
    this.orig = new Int32Array(0);
    this.faces = []; this.pieces = 1; this.piece.fill(0); this.area = 0;
    const A = this.made;
    this.tets = A.tet.tets; this.nbr = A.tetNbr;
    Object.assign(this.asset, { tet: A.tet, surface: A.surface, visEmbed: A.visEmbed, tetNbr: A.tetNbr, cutTwin: undefined });
    this.layers().forEach((L, i) => {
      const M = layerAsset(A, i);
      Object.assign(L, { tet: A.tet, surface: A.surface, visEmbed: A.visEmbed, tetNbr: A.tetNbr, probeSurf: M.probeSurf, tileSurf: M.tileSurf, tileOfNode: M.tileOfNode });
    });
    this.version++;
  }

  /**
   * Sets a blade against the piece that holds `seed` (a tet). False if there is nothing between its two sides, or the
   * toy has been cut as often as it can take.
   */
  begin(blade: Blade, seed: number): boolean {
    this.prepare();
    this.stroke = null;
    if (this.full) return false;
    const { p, u, f } = blade;
    const n: [number, number, number] = [u[1] * f[2] - u[2] * f[1], u[2] * f[0] - u[0] * f[2], u[0] * f[1] - u[1] * f[0]];
    const T = this.tets, X = this.nodes, nT = this.nT, id = this.piece[seed];
    const side = new Uint8Array(nT), dist = (x: number, y: number, z: number) => (x - p[0]) * n[0] + (y - p[1]) * n[1] + (z - p[2]) * n[2];
    const vol = new Float64Array(nT);
    for (let t = 0; t < nT; t++) {
      if (this.piece[t] !== id) continue;
      let c = 0;
      for (let k = 0; k < 4; k++) { const o = T[t * 4 + k] * 3; c += dist(X[o], X[o + 1], X[o + 2]); }
      side[t] = c < 0 ? 1 : 2;
      vol[t] = this.volume(t);
    }
    // A tet that pokes through (most of its neighbours are on the other side) goes with them.
    for (let pass = 0; pass < 4; pass++) {
      let moved = 0;
      for (let t = 0; t < nT; t++) {
        if (!side[t]) continue;
        let same = 0, other = 0;
        for (let k = 0; k < 4; k++) { const q = this.nbr[t * 4 + k]; if (q >= 0 && side[q]) { if (side[q] === side[t]) same++; else other++; } }
        if (other >= 3 || (other === 2 && same === 0)) { side[t] = 3 - side[t]; moved++; }
      }
      if (!moved) break;
    }
    const open: Stroke['open'] = [];
    for (let t = 0; t < nT; t++) if (side[t] === 1) for (let k = 0; k < 4; k++) {
      const q = this.nbr[t * 4 + k];
      if (q < 0 || side[q] !== 2) continue;
      let cu = 0, cv = 0, back = 0;
      for (const j of FACE[k]) { const o = T[t * 4 + j] * 3; const x = X[o] - p[0], y = X[o + 1] - p[1], z = X[o + 2] - p[2]; cu += x * u[0] + y * u[1] + z * u[2]; cv += x * f[0] + y * f[1] + z * f[2]; }
      for (let j = 0; j < 4; j++) if (this.nbr[q * 4 + j] === t) back = j;
      open.push({ l: t * 4 + k, r: q * 4 + back, u: cu / 3, v: cv / 3 });
    }
    if (!open.length) return false;
    // Tets by position, for binding points (padded, because nodes near the plane will move onto it).
    const cell = this.made.tet.spacing, pad = cell * 0.4, grid = new Map<number, number[]>();
    for (let t = 0; t < nT; t++) if (side[t]) {
      const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
      for (let k = 0; k < 4; k++) for (let a = 0; a < 3; a++) { const x = X[T[t * 4 + k] * 3 + a]; lo[a] = Math.min(lo[a], x); hi[a] = Math.max(hi[a], x); }
      for (let i = Math.floor((lo[0] - pad) / cell); i <= Math.floor((hi[0] + pad) / cell); i++) for (let j = Math.floor((lo[1] - pad) / cell); j <= Math.floor((hi[1] + pad) / cell); j++)
        for (let k = Math.floor((lo[2] - pad) / cell); k <= Math.floor((hi[2] + pad) / cell); k++) { const key = gkey(i, j, k), l = grid.get(key); if (l) l.push(t); else grid.set(key, [t]); }
    }
    const d = new Float32Array(this.vn);
    for (let i = 0; i < this.vn; i++) { const q = dist(this.vRest[i * 3], this.vRest[i * 3 + 1], this.vRest[i * 3 + 2]); d[i] = Math.abs(q) < 1e-6 ? 1e-6 : q; }
    this.stroke = { blade, n, side, open, baseN: this.vn, baseTris: this.tris.slice(), baseOuter: this.outer, d, grid, cell, vol };
    return true;
  }

  /** How far the material reaches along the blade: u from / to, and into the toy. */
  extent(): { u0: number; u1: number; v0: number; v1: number } | null {
    const s = this.stroke;
    if (!s) return null;
    const { p, u, f } = s.blade, h = s.cell;
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (let i = 0; i < s.baseN; i++) {
      if (Math.abs(s.d[i]) > h * 0.5 || !s.side[this.vTet[i]]) continue;
      const x = this.vRest[i * 3] - p[0], y = this.vRest[i * 3 + 1] - p[1], z = this.vRest[i * 3 + 2] - p[2];
      const a = x * u[0] + y * u[1] + z * u[2], b = x * f[0] + y * f[1] + z * f[2];
      u0 = Math.min(u0, a); u1 = Math.max(u1, a); v0 = Math.min(v0, b); v1 = Math.max(v1, b);
    }
    return Number.isFinite(u0) ? { u0, u1, v0, v1 } : null;
  }

  /**
   * The blade has now passed through `region`. Opens what it reached; returns the newly cut area (0: nothing new) and
   * whether everything between its sides is cut.
   */
  advance(region: CutRegion, hooks: CutHooks): { area: number; done: boolean } {
    const s = this.stroke;
    if (!s || this.body().n > this.body().nCap - 40) return { area: 0, done: true };
    const hit = s.open.filter((o) => o.u >= region.u0 && o.u <= region.u1 && o.v <= region.v1);
    if (!hit.length) return { area: 0, done: !s.open.length };
    const gone = new Set(hit);
    s.open = s.open.filter((o) => !gone.has(o));
    const T = this.tets, body = this.body();
    const moved = this.snap(hit);
    let area = 0;
    const opened: number[] = [], touched = new Set<number>();
    const X = this.nodes, rc = (o: { l: number; r: number }): CutFace => {
      const lt = o.l >> 2, rt = o.r >> 2, F = FACE[o.l & 3];
      const lc = [lt * 4 + F[0], lt * 4 + F[1], lt * 4 + F[2]] as [number, number, number];
      const find = (c: number): number => { for (let k = 0; k < 4; k++) if (T[rt * 4 + k] === T[c]) return rt * 4 + k; return rt * 4; };
      return { l: o.l, r: o.r, lc, rc: [find(lc[0]), find(lc[1]), find(lc[2])] };
    };
    const old = this.nbr.slice();
    for (const o of hit) {
      const face = rc(o);
      const [a, b, c] = face.lc.map((k) => T[k] * 3);
      area += 0.5 * Math.hypot((X[b + 1] - X[a + 1]) * (X[c + 2] - X[a + 2]) - (X[b + 2] - X[a + 2]) * (X[c + 1] - X[a + 1]),
        (X[b + 2] - X[a + 2]) * (X[c] - X[a]) - (X[b] - X[a]) * (X[c + 2] - X[a + 2]), (X[b] - X[a]) * (X[c + 1] - X[a + 1]) - (X[b + 1] - X[a + 1]) * (X[c] - X[a]));
      for (const k of face.lc) touched.add(this.orig[T[k]]);
      this.nbr[o.l] = this.nbr[o.r] = -1;
      this.twin[o.l] = o.r; this.twin[o.r] = o.l;
      this.faces.push(face);
      opened.push(o.l, o.r);
    }
    this.area += area;
    const src = this.splitNodes(touched, old);
    // Boundary triangles: the made surface in its old order, then the cut faces in the order they were made.
    const corners = new Uint32Array(this.outerCorners.length + this.faces.length * 6);
    corners.set(this.outerCorners);
    let q = this.outerCorners.length;
    for (const f of this.faces) { corners.set(f.lc, q); corners[q + 3] = f.rc[0]; corners[q + 4] = f.rc[2]; corners[q + 5] = f.rc[1]; q += 6; }
    body.split(this.tets, src, corners, this.skinCorners);
    this.pair(body);
    this.rebind(region, moved);
    this.surfaceCut(region);
    this.publish(src);
    this.findPieces();
    hooks.shell((x, y, z) => {
      const { p, u, f } = s.blade, m = s.cell * 0.4, X0 = x - p[0], Y0 = y - p[1], Z0 = z - p[2];
      const a = X0 * u[0] + Y0 * u[1] + Z0 * u[2], b = X0 * f[0] + Y0 * f[1] + Z0 * f[2];
      return a < region.u0 - m || a > region.u1 + m || b > region.v1 + m ? null : X0 * s.n[0] + Y0 * s.n[1] + Z0 * s.n[2];
    });
    hooks.faces(opened);
    this.version++;
    return { area, done: !s.open.length };
  }

  /** Lifts the blade out. */
  end(): void { this.stroke = null; }

  /** The mesh as it is now, for the view (null = uncut). */
  topology(): Topology | null {
    if (!this.active) return null;
    const n = this.vn;
    return {
      version: this.version, tets: this.tets.slice(), nbr: this.nbr.slice(), nodes: this.nodes.slice(0, this.body().n * 3),
      rest: this.vRest.slice(0, n * 3), normals: this.vNrm.slice(0, n * 3), tet: this.vTet.slice(0, n),
      parents: this.vPar.slice(0, n * 2), mix: this.vMix.slice(0, n), indices: this.tris.slice(), outer: this.outer * 3,
    };
  }

  /** Which piece an original visible point or a node belongs to. */
  pieceOfTet(t: number): number { return this.piece[t]; }

  private volume(t: number): number {
    const T = this.tets, X = this.nodes, a = T[t * 4] * 3, b = T[t * 4 + 1] * 3, c = T[t * 4 + 2] * 3, d = T[t * 4 + 3] * 3;
    const bx = X[b] - X[a], by = X[b + 1] - X[a + 1], bz = X[b + 2] - X[a + 2], cx = X[c] - X[a], cy = X[c + 1] - X[a + 1], cz = X[c + 2] - X[a + 2];
    const dx = X[d] - X[a], dy = X[d + 1] - X[a + 1], dz = X[d + 2] - X[a + 2];
    return (bx * (cy * dz - cz * dy) - by * (cx * dz - cz * dx) + bz * (cx * dy - cy * dx)) / 6;
  }

  /** Tets that use node i now. */
  private around(i: number): number[] {
    const { start, list } = this.nodeTets, o = this.orig[i], out: number[] = [], T = this.tets;
    for (let k = start[o]; k < start[o + 1]; k++) { const t = list[k]; if (T[t * 4] === i || T[t * 4 + 1] === i || T[t * 4 + 2] === i || T[t * 4 + 3] === i) out.push(t); }
    return out;
  }

  /** Moves the nodes of the faces that open onto the blade's plane, as far as their tets allow. Marks the reshaped tets. */
  private snap(hit: { l: number }[]): Uint8Array {
    const reshaped = new Uint8Array(this.nT);
    const s = this.stroke!, X = this.nodes, T = this.tets, { p } = s.blade, n = s.n;
    const ids = new Set<number>();
    for (const o of hit) for (const j of FACE[o.l & 3]) ids.add(T[(o.l >> 2) * 4 + j]);
    const before = X.slice(), moved: number[] = [];
    for (const i of ids) {
      const o = i * 3, d = (X[o] - p[0]) * n[0] + (X[o + 1] - p[1]) * n[1] + (X[o + 2] - p[2]) * n[2];
      if (Math.abs(d) < 1e-5) continue;
      const x = X[o], y = X[o + 1], z = X[o + 2], ring = this.around(i);
      for (const k of [1, 0.8, 0.6, 0.4, 0.2]) {
        X[o] = x - n[0] * d * k; X[o + 1] = y - n[1] * d * k; X[o + 2] = z - n[2] * d * k;
        if (ring.every((t) => this.volume(t) > 0.2 * s.vol[t])) { moved.push(i); break; }
        X[o] = x; X[o + 1] = y; X[o + 2] = z;
      }
    }
    if (moved.length) this.body().relocate(moved, before, X);
    for (const i of moved) for (const t of this.around(i)) reshaped[t] = 1;
    return reshaped;
  }

  /** Gives each side of the opened faces its own nodes. Returns, per added node, the node it was split from. */
  private splitNodes(touched: Set<number>, old: Int32Array): number[] {
    const T = this.tets, X = this.nodes, src: number[] = [];
    let next = this.body().n;
    const { start, list } = this.nodeTets;
    const uf = new Map<number, number>();
    const find = (a: number): number => { let r = a; while (uf.get(r) !== r) r = uf.get(r)!; uf.set(a, r); return r; };
    const groups = (tets: number[], nb: Int32Array, i: number): number[][] => {
      uf.clear();
      for (const t of tets) uf.set(t, t);
      for (const t of tets) for (let k = 0; k < 4; k++) {
        const q = nb[t * 4 + k];
        if (q >= 0 && uf.has(q) && T[t * 4 + k] !== i) uf.set(find(t), find(q));
      }
      const g = new Map<number, number[]>();
      for (const t of tets) { const r = find(t), l = g.get(r); if (l) l.push(t); else g.set(r, [t]); }
      return [...g.values()];
    };
    for (const o of touched) {
      const byNode = new Map<number, number[]>();
      for (let k = start[o]; k < start[o + 1]; k++) for (let j = 0; j < 4; j++) {
        const i = T[list[k] * 4 + j];
        if (this.orig[i] !== o) continue;
        const l = byNode.get(i);
        if (l) l.push(list[k]); else byNode.set(i, [list[k]]);
      }
      for (const [i, tets] of byNode) for (const was of groups(tets, old, i)) {
        const now = groups(was, this.nbr, i).sort((a, b) => b.length - a.length);
        for (let g = 1; g < now.length; g++) {
          if (next >= this.body().nCap) return src;
          const id = next++;
          src.push(i);
          this.orig[id] = o;
          for (let a = 0; a < 3; a++) X[id * 3 + a] = X[i * 3 + a];
          for (const t of now[g]) for (let j = 0; j < 4; j++) if (T[t * 4 + j] === i) T[t * 4 + j] = id;
        }
      }
    }
    return src;
  }

  /** Facing node pairs over all cut faces, for the contact between them. */
  private pair(body: SoftBody): void {
    const T = this.tets, seen = new Set<number>(), out: number[] = [], cap = body.nCap;
    for (const f of this.faces) for (let j = 0; j < 3; j++) {
      const a = T[f.lc[j]], b = T[f.rc[j]];
      if (a === b || seen.has(a * cap + b)) continue;
      seen.add(a * cap + b);
      out.push(a, b);
    }
    body.setPairs(new Int32Array(out));
  }

  /** Best tet of the right side (and piece) for a point of the made shape; writes its weights. */
  private bind(x: number, y: number, z: number, side: number, out: number, W = this.vW, E = this.vTet): number {
    const s = this.stroke!, T = this.tets, X = this.nodes, list = s.grid.get(gkey(Math.floor(x / s.cell), Math.floor(y / s.cell), Math.floor(z / s.cell)));
    let best = -1, score = -Infinity;
    const o = out * 4;
    const test = (t: number) => {
      if (side ? s.side[t] !== side : !s.side[t]) return;
      const a = T[t * 4] * 3, b = T[t * 4 + 1] * 3, c = T[t * 4 + 2] * 3, d = T[t * 4 + 3] * 3;
      const ax = X[a], ay = X[a + 1], az = X[a + 2];
      const m00 = X[b] - ax, m10 = X[b + 1] - ay, m20 = X[b + 2] - az, m01 = X[c] - ax, m11 = X[c + 1] - ay, m21 = X[c + 2] - az, m02 = X[d] - ax, m12 = X[d + 1] - ay, m22 = X[d + 2] - az;
      const inv = 1 / (m00 * (m11 * m22 - m12 * m21) - m01 * (m10 * m22 - m12 * m20) + m02 * (m10 * m21 - m11 * m20));
      const rx = x - ax, ry = y - ay, rz = z - az;
      const p = ((m11 * m22 - m12 * m21) * rx + (m02 * m21 - m01 * m22) * ry + (m01 * m12 - m02 * m11) * rz) * inv;
      const q = ((m12 * m20 - m10 * m22) * rx + (m00 * m22 - m02 * m20) * ry + (m02 * m10 - m00 * m12) * rz) * inv;
      const r = ((m10 * m21 - m11 * m20) * rx + (m01 * m20 - m00 * m21) * ry + (m00 * m11 - m01 * m10) * rz) * inv;
      const m = Math.min(1 - p - q - r, p, q, r);
      if (m > score) { score = m; best = t; W[o] = 1 - p - q - r; W[o + 1] = p; W[o + 2] = q; W[o + 3] = r; }
    };
    if (list) for (const t of list) { test(t); if (score >= -1e-4) break; }
    if (best < 0) for (let t = 0; t < this.nT; t++) test(t);
    if (best < 0) return -1;
    let sum = 0;
    for (let k = 0; k < 4; k++) { W[o + k] = Math.max(-0.35, W[o + k]); sum += W[o + k]; }
    for (let k = 0; k < 4; k++) W[o + k] /= sum;
    E[out] = best;
    return best;
  }

  /** Points inside the toy (beads, bubbles) near the last cut stay with the material on their side of it. */
  rebindPoints(rest: ArrayLike<number>, e: { tet: Uint32Array; w: Float32Array }): void {
    const s = this.stroke;
    if (!s) return;
    const { p } = s.blade, n = s.n;
    for (let i = 0; i < e.tet.length; i++) {
      if (!s.side[e.tet[i]]) continue;
      const x = rest[i * 3], y = rest[i * 3 + 1], z = rest[i * 3 + 2], d = (x - p[0]) * n[0] + (y - p[1]) * n[1] + (z - p[2]) * n[2];
      if (Math.abs(d) < s.cell * 1.6) this.bind(x, y, z, d < 0 ? 1 : 2, i, e.w, e.tet);
    }
  }

  /** Points near the plane follow the moved nodes, and points the blade has separated go to their own side. */
  private rebind(region: CutRegion, moved: Uint8Array): void {
    const s = this.stroke!, R = this.vRest, { p, u, f } = s.blade, h = s.cell, m = h * 0.7;
    for (let i = 0; i < s.baseN; i++) {
      const own = s.side[this.vTet[i]], side = s.d[i] < 0 ? 1 : 2;
      if (Math.abs(s.d[i]) > h * 1.6 || !own || (own === side && !moved[this.vTet[i]])) continue;
      const x = R[i * 3], y = R[i * 3 + 1], z = R[i * 3 + 2];
      const a = (x - p[0]) * u[0] + (y - p[1]) * u[1] + (z - p[2]) * u[2], b = (x - p[0]) * f[0] + (y - p[1]) * f[1] + (z - p[2]) * f[2];
      const cut = a >= region.u0 - m && a <= region.u1 + m && b <= region.v1 + m;
      if (cut || moved[this.vTet[i]]) this.bind(x, y, z, cut ? side : 0, i);
    }
    // Shell probes and tile centres: closest outer triangle of their own side.
    const outer = this.outerCorners, T = this.tets, X = this.nodes, q6 = new Float64Array(6);
    const near: number[] = [];
    for (let k = 0; k < outer.length; k += 3) {
      const t = outer[k] >> 2;
      if (!s.side[t]) continue;
      let c = 0;
      for (let j = 0; j < 3; j++) { const o = T[outer[k + j]] * 3; c += (X[o] - p[0]) * s.n[0] + (X[o + 1] - p[1]) * s.n[1] + (X[o + 2] - p[2]) * s.n[2]; }
      if (Math.abs(c / 3) < h * 1.8) near.push(k / 3);
    }
    this.layers().forEach((L, li) => {
      const B = this.made.layers[Math.min(li, this.made.layers.length - 1)].tiles, own = this.probeOwner[li], bc = B.bonds.count;
      const redo = (e: SurfaceEmbedding, owner: Int32Array, pt: (i: number, k: number) => number) => {
        const w = e.w.slice(), tri = new Uint32Array(e.tri.length);
        for (let i = 0; i < owner.length; i++) {
          const x = pt(i, 0), y = pt(i, 1), z = pt(i, 2), d = (x - p[0]) * s.n[0] + (y - p[1]) * s.n[1] + (z - p[2]) * s.n[2];
          const at = outer[owner[i] * 3] >> 2, own = s.side[at];
          if (Math.abs(d) < h * 1.3 && own && (moved[at] || own !== (d < 0 ? 1 : 2))) {
            const a = (x - p[0]) * u[0] + (y - p[1]) * u[1] + (z - p[2]) * u[2], b = (x - p[0]) * f[0] + (y - p[1]) * f[1] + (z - p[2]) * f[2];
            const cut = a >= region.u0 - m && a <= region.u1 + m && b <= region.v1 + m, side = d < 0 ? 1 : 2;
            let best = Infinity, bt = owner[i];
            if (cut || moved[at]) for (const k of near) {
              if (cut && s.side[outer[k * 3] >> 2] !== side) continue;
              const i0 = T[outer[k * 3]] * 3;
              if (Math.abs(X[i0] - x) > h * 2.5 || Math.abs(X[i0 + 1] - y) > h * 2.5 || Math.abs(X[i0 + 2] - z) > h * 2.5) continue;
              closestOnTriangle(X, i0, T[outer[k * 3 + 1]] * 3, T[outer[k * 3 + 2]] * 3, x, y, z, q6);
              const dd = (q6[0] - x) ** 2 + (q6[1] - y) ** 2 + (q6[2] - z) ** 2;
              if (dd < best) { best = dd; bt = k; w[i * 3] = q6[3]; w[i * 3 + 1] = q6[4]; w[i * 3 + 2] = q6[5]; }
            }
            owner[i] = bt;
          }
          for (let j = 0; j < 3; j++) tri[i * 3 + j] = T[outer[owner[i] * 3 + j]];
        }
        return { tri, w };
      };
      L.probeSurf = redo(L.probeSurf, own.probe, (i, k) => (i < bc ? B.bonds.probeA[i * 3 + k] : B.bonds.probeB[(i - bc) * 3 + k]));
      L.tileSurf = redo(L.tileSurf, own.tile, (i, k) => B.centroid[i * 3 + k]);
    });
  }

  private addVert(x: number, y: number, z: number, side: number, canon: number): number {
    const i = this.vn++;
    this.vRest[i * 3] = x; this.vRest[i * 3 + 1] = y; this.vRest[i * 3 + 2] = z;
    this.vCanon[i] = canon < 0 ? i : canon;
    this.vPar[i * 2] = this.vPar[i * 2 + 1] = -1; this.vMix[i] = 0;
    this.bind(x, y, z, side, i);
    return i;
  }

  /** Clips the visible mesh at the plane and closes both sides with the cross-section. */
  private surfaceCut(region: CutRegion): void {
    const s = this.stroke!, R = this.vRest, C = this.vCanon, d = s.d, { p, u, f } = s.blade, m = s.cell * 0.7;
    const big = { u0: region.u0 - m, u1: region.u1 + m, v1: region.v1 + m };
    this.vn = s.baseN;
    const I = s.baseTris, out: number[] = [], caps: number[] = [], nv = this.nv + CUT_VERTS;
    // Crossings by edge: one point of the outline per edge of the surface, one vertex per side and shading group.
    const pts: number[] = [], keys = new Map<number, number>(), isCut: boolean[] = [], pos: [number, number, number][] = [];
    const cl: number[] = [], cr: number[] = [];
    const nextOf: Map<number, { to: number; tip: number }[]> = new Map();
    const copies = new Map<number, [number, number]>();
    const cross = (a: number, b: number): number => {
      const ca = Math.min(C[a], C[b]), cb = Math.max(C[a], C[b]), key = ca * nv + cb;
      let k = keys.get(key);
      if (k === undefined) {
        const t = d[ca] / (d[ca] - d[cb]);
        const x = R[ca * 3] + (R[cb * 3] - R[ca * 3]) * t, y = R[ca * 3 + 1] + (R[cb * 3 + 1] - R[ca * 3 + 1]) * t, z = R[ca * 3 + 2] + (R[cb * 3 + 2] - R[ca * 3 + 2]) * t;
        const U = (x - p[0]) * u[0] + (y - p[1]) * u[1] + (z - p[2]) * u[2], V = (x - p[0]) * f[0] + (y - p[1]) * f[1] + (z - p[2]) * f[2];
        k = pos.length;
        keys.set(key, k);
        pts.push(U, V); pos.push([x, y, z]); cl.push(-1); cr.push(-1);
        isCut.push(U >= big.u0 && U <= big.u1 && V <= big.v1);
      }
      return k;
    };
    const vert = (a: number, b: number, k: number): [number, number] => {
      const lo = Math.min(a, b), hi = Math.max(a, b), key = lo * nv + hi;
      let c = copies.get(key);
      if (!c) {
        const [x, y, z] = pos[k], t = d[lo] / (d[lo] - d[hi]);
        const make = (side: number, canon: number) => {
          const i = this.addVert(x, y, z, side, canon);
          for (let j = 0; j < 3; j++) this.vNrm[i * 3 + j] = this.vNrm[lo * 3 + j] + (this.vNrm[hi * 3 + j] - this.vNrm[lo * 3 + j]) * t;
          this.vPar[i * 2] = lo; this.vPar[i * 2 + 1] = hi; this.vMix[i] = t;
          return i;
        };
        const l = make(1, cl[k]), r = make(2, cr[k]);
        if (cl[k] < 0) { cl[k] = l; cr[k] = r; }
        c = [l, r];
        copies.set(key, c);
      }
      return c;
    };
    const link = (a: number, b: number, tip: number) => { for (const [x, y] of [[a, b], [b, a]]) { const l = nextOf.get(x); if (l) l.push({ to: y, tip }); else nextOf.set(x, [{ to: y, tip }]); } };
    for (let t = 0; t < I.length; t += 3) {
      const into = t < s.baseOuter * 3 ? out : caps;
      let a = I[t], b = I[t + 1], c = I[t + 2];
      const sa = d[a] < 0, sb = d[b] < 0, sc = d[c] < 0;
      if ((sa === sb && sb === sc) || !s.side[this.vTet[a]]) { into.push(a, b, c); continue; }
      // Turn the triangle so that a is alone on its side.
      if (sb !== sa && sb !== sc) { const q = a; a = b; b = c; c = q; } else if (sc !== sa && sc !== sb) { const q = c; c = b; b = a; a = q; }
      const k1 = cross(a, b), k2 = cross(a, c), left = d[a] < 0 ? 0 : 1;
      link(k1, k2, isCut[k1] === isCut[k2] ? -1 : isCut[k1] ? c : b);
      if (!isCut[k1] && !isCut[k2]) { into.push(a, b, c); continue; }
      if (isCut[k1] && isCut[k2]) {
        const x1 = vert(a, b, k1), x2 = vert(a, c, k2);
        into.push(a, x1[left], x2[left], x1[1 - left], b, c, x1[1 - left], c, x2[1 - left]);
      } else if (isCut[k1]) { const x1 = vert(a, b, k1); into.push(a, x1[left], c, x1[1 - left], b, c); }
      else { const x2 = vert(a, c, k2); into.push(a, b, x2[left], b, c, x2[1 - left]); }
    }
    // Outlines of the cross-section.
    const loops: number[][] = [], used = new Uint8Array(pos.length), tipOf = new Map<number, number>();
    for (let k0 = 0; k0 < pos.length; k0++) {
      if (used[k0]) continue;
      const loop: number[] = [];
      let k = k0, from = -1;
      while (k >= 0 && !used[k]) {
        used[k] = 1; loop.push(k);
        const l = nextOf.get(k) ?? [];
        let to = -1;
        for (const e of l) { if (e.tip >= 0) tipOf.set(k * nv + e.to, e.tip); if (e.to !== from && to < 0 && !used[e.to]) to = e.to; }
        from = k; k = to;
      }
      if (loop.length >= 3) loops.push(loop);
    }
    const cap = capMesh(pts, loops, big, Math.max(0.09, s.cell * 0.55));
    const ids = (side: number): number[] => {
      const sign = side === 1 ? 1 : -1;
      return cap.points.map((q, qi) => {
        if (this.vn >= nv - 2) return -1;
        let x: number, y: number, z: number, canon = -1;
        if (q.loop >= 0) { [x, y, z] = pos[q.loop]; canon = side === 1 ? cl[q.loop] : cr[q.loop]; }
        else {
          const [a, b] = q.tip >= 0 ? tipSegment(q.tip) : [-1, -1], tv = q.tip >= 0 ? tipOf.get(a * nv + b) ?? tipOf.get(b * nv + a) ?? -1 : -1;
          if (tv >= 0) { x = R[tv * 3]; y = R[tv * 3 + 1]; z = R[tv * 3 + 2]; canon = C[tv]; }
          else {
            x = p[0] + u[0] * q.u + f[0] * q.v; y = p[1] + u[1] * q.u + f[1] * q.v; z = p[2] + u[2] * q.u + f[2] * q.v;
            if (q.front && side === 2) canon = first[qi];
          }
        }
        const i = this.addVert(x, y, z, side, canon);
        for (let j = 0; j < 3; j++) this.vNrm[i * 3 + j] = s.n[j] * sign;
        return i;
      });
    };
    let first: number[] = [];
    first = ids(1);
    const second = ids(2);
    // u x f = n: counter-clockwise in (u, v) faces along n, which is outward for the left side.
    for (let t = 0; t < cap.tris.length; t += 3) {
      const [a, b, c] = [cap.tris[t], cap.tris[t + 1], cap.tris[t + 2]];
      if (first[a] < 0 || second[a] < 0 || first[b] < 0 || second[b] < 0 || first[c] < 0 || second[c] < 0) continue;
      caps.push(first[a], first[b], first[c], second[a], second[c], second[b]);
    }
    this.outer = out.length / 3;
    this.tris = new Uint32Array(out.length + caps.length);
    this.tris.set(out); this.tris.set(caps, out.length);
  }

  /** Hands the new mesh to everything that reads the toy's asset. */
  private publish(src: number[]): void {
    void src;
    const n = this.body().n, A = this.made;
    const tet = { ...A.tet, nodes: this.nodes.subarray(0, n * 3) as Float64Array, tets: this.tets };
    const surface = { ...A.surface, positions: this.vRest.subarray(0, this.vn * 3) as Float32Array, normals: this.vNrm.subarray(0, this.vn * 3) as Float32Array, indices: this.tris };
    const visEmbed = { tet: this.vTet.subarray(0, this.vn) as Uint32Array, w: this.vW.subarray(0, this.vn * 4) as Float32Array };
    const patch = { tet, surface, visEmbed, tetNbr: this.nbr, cutTwin: this.twin };
    Object.assign(this.asset, patch);
    this.layers().forEach((L, i) => {
      const M = layerAsset(A, i).tileOfNode, own = new Int32Array(n);
      for (let k = 0; k < n; k++) own[k] = M[this.orig[k]];
      Object.assign(L, patch, { tileOfNode: own });
    });
  }

  private findPieces(): void {
    this.piece.fill(-1);
    let id = 0;
    const st: number[] = [];
    for (let t = 0; t < this.nT; t++) {
      if (this.piece[t] >= 0) continue;
      st.push(t); this.piece[t] = id;
      while (st.length) { const q = st.pop()!; for (let k = 0; k < 4; k++) { const r = this.nbr[q * 4 + k]; if (r >= 0 && this.piece[r] < 0) { this.piece[r] = id; st.push(r); } } }
      id++;
    }
    this.pieces = id;
  }
}

function gkey(i: number, j: number, k: number): number { return ((i + 512) * 1024 + (j + 512)) * 1024 + (k + 512); }
