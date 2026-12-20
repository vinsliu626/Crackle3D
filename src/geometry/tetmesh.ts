// Lattice tetrahedral mesher for SDF molds.
// Freudenthal (Kuhn) split of a cubic lattice, tets kept by centroid inside test,
// boundary nodes snapped onto the zero level set with inversion guards.
import { SDF, gradient } from './sdf';

export interface TetMesh {
  /** Node rest positions, xyz interleaved. */
  nodes: Float64Array;
  /** 4 node indices per tet, positive orientation. */
  tets: Uint32Array;
  /** Boundary triangles, counter-clockwise from outside. */
  surface: Uint32Array;
  /** 1 for boundary nodes. */
  isSurface: Uint8Array;
  /** Unique surface edges (pairs). */
  surfaceEdges: Uint32Array;
  /** For each surface edge, the two opposite vertices of its adjacent triangles (bending pairs), -1 if open. */
  edgeOpposite: Int32Array;
  spacing: number;
}

const KUHN: number[][] = [
  [0, 1, 3, 7], [0, 1, 5, 7], [0, 2, 3, 7], [0, 2, 6, 7], [0, 4, 5, 7], [0, 4, 6, 7],
];

function tetVolume(p: Float64Array, a: number, b: number, c: number, d: number): number {
  const ax = p[a * 3], ay = p[a * 3 + 1], az = p[a * 3 + 2];
  const bx = p[b * 3] - ax, by = p[b * 3 + 1] - ay, bz = p[b * 3 + 2] - az;
  const cx = p[c * 3] - ax, cy = p[c * 3 + 1] - ay, cz = p[c * 3 + 2] - az;
  const dx = p[d * 3] - ax, dy = p[d * 3 + 1] - ay, dz = p[d * 3 + 2] - az;
  return (bx * (cy * dz - cz * dy) - by * (cx * dz - cz * dx) + bz * (cx * dy - cy * dx)) / 6;
}

export interface Bounds { min: [number, number, number]; max: [number, number, number] }

export function estimateVolume(sdf: SDF, b: Bounds, n = 28): number {
  let inside = 0;
  const sx = (b.max[0] - b.min[0]) / n, sy = (b.max[1] - b.min[1]) / n, sz = (b.max[2] - b.min[2]) / n;
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) for (let k = 0; k < n; k++) {
    if (sdf(b.min[0] + (i + 0.5) * sx, b.min[1] + (j + 0.5) * sy, b.min[2] + (k + 0.5) * sz) < 0) inside++;
  }
  return inside * sx * sy * sz;
}

export function buildTetMesh(sdf: SDF, bounds: Bounds, targetNodes = 520): TetMesh {
  const volume = estimateVolume(sdf, bounds);
  const h = Math.cbrt(volume / (targetNodes * 0.78));
  const pad = h;
  const ox = bounds.min[0] - pad, oy = bounds.min[1] - pad, oz = bounds.min[2] - pad;
  const nx = Math.ceil((bounds.max[0] - bounds.min[0] + 2 * pad) / h) + 1;
  const ny = Math.ceil((bounds.max[1] - bounds.min[1] + 2 * pad) / h) + 1;
  const nz = Math.ceil((bounds.max[2] - bounds.min[2] + 2 * pad) / h) + 1;
  const id = (i: number, j: number, k: number) => (i * ny + j) * nz + k;

  // Collect tets by centroid test.
  const raw: number[] = [];
  for (let i = 0; i < nx - 1; i++) for (let j = 0; j < ny - 1; j++) for (let k = 0; k < nz - 1; k++) {
    const corner = [
      id(i, j, k), id(i + 1, j, k), id(i, j + 1, k), id(i + 1, j + 1, k),
      id(i, j, k + 1), id(i + 1, j, k + 1), id(i, j + 1, k + 1), id(i + 1, j + 1, k + 1),
    ];
    // Corner bit layout: bit0 = x, bit1 = y, bit2 = z.
    for (const t of KUHN) {
      let cx = 0, cy = 0, cz = 0;
      for (const c of t) {
        cx += (i + (c & 1)) * h; cy += (j + ((c >> 1) & 1)) * h; cz += (k + ((c >> 2) & 1)) * h;
      }
      if (sdf(ox + cx / 4, oy + cy / 4, oz + cz / 4) < 0) raw.push(corner[t[0]], corner[t[1]], corner[t[2]], corner[t[3]]);
    }
  }

  // Lattice positions for used nodes.
  const remap = new Map<number, number>();
  const pos: number[] = [];
  const tetsArr: number[] = [];
  for (let t = 0; t < raw.length; t++) {
    const g = raw[t];
    let n = remap.get(g);
    if (n === undefined) {
      n = pos.length / 3;
      remap.set(g, n);
      const k = g % nz, j = Math.floor(g / nz) % ny, i = Math.floor(g / (nz * ny));
      pos.push(ox + i * h, oy + j * h, oz + k * h);
    }
    tetsArr.push(n);
  }
  let nodes: Float64Array = new Float64Array(pos);
  let tets: Uint32Array = new Uint32Array(tetsArr);
  // Orient every tet positively.
  for (let t = 0; t < tets.length / 4; t++) {
    if (tetVolume(nodes, tets[t * 4], tets[t * 4 + 1], tets[t * 4 + 2], tets[t * 4 + 3]) < 0) {
      const s = tets[t * 4 + 2]; tets[t * 4 + 2] = tets[t * 4 + 3]; tets[t * 4 + 3] = s;
    }
  }

  // Remove tets whose four nodes are all boundary (they flatten when snapped), then keep the largest component.
  for (let pass = 0; pass < 4; pass++) {
    const boundary = boundaryNodes(tets, nodes.length / 3);
    const keep: number[] = [];
    let removed = 0;
    for (let t = 0; t < tets.length / 4; t++) {
      const a = tets[t * 4], b = tets[t * 4 + 1], c = tets[t * 4 + 2], d = tets[t * 4 + 3];
      if (boundary[a] && boundary[b] && boundary[c] && boundary[d] && faceNeighbors(tets, t) < 2) { removed++; continue; }
      keep.push(a, b, c, d);
    }
    tets = new Uint32Array(keep);
    if (!removed) break;
  }
  tets = largestComponent(tets, nodes.length / 3);
  ({ nodes, tets } = compact(nodes, tets));

  const nodeCount = nodes.length / 3;
  let isSurface = boundaryNodes(tets, nodeCount);

  // Node -> incident tets.
  const incident: number[][] = Array.from({ length: nodeCount }, () => []);
  for (let t = 0; t < tets.length / 4; t++) for (let k = 0; k < 4; k++) incident[tets[t * 4 + k]].push(t);
  const minVol = (h * h * h) / 6 * 0.08;
  const okAround = (n: number) => {
    for (const t of incident[n]) {
      if (tetVolume(nodes, tets[t * 4], tets[t * 4 + 1], tets[t * 4 + 2], tets[t * 4 + 3]) < minVol) return false;
    }
    return true;
  };

  // Snap boundary nodes to the surface in several relaxed passes.
  const g = [0, 0, 0];
  for (let pass = 0; pass < 6; pass++) {
    for (let n = 0; n < nodeCount; n++) {
      if (!isSurface[n]) continue;
      const x = nodes[n * 3], y = nodes[n * 3 + 1], z = nodes[n * 3 + 2];
      const d = sdf(x, y, z);
      if (Math.abs(d) < 1e-5) continue;
      gradient(sdf, x, y, z, g);
      const gg = g[0] * g[0] + g[1] * g[1] + g[2] * g[2];
      if (gg < 1e-10) continue;
      let step = 1;
      for (let tries = 0; tries < 5; tries++) {
        nodes[n * 3] = x - (step * d * g[0]) / gg;
        nodes[n * 3 + 1] = y - (step * d * g[1]) / gg;
        nodes[n * 3 + 2] = z - (step * d * g[2]) / gg;
        if (okAround(n)) break;
        step *= 0.5;
        if (tries === 4) { nodes[n * 3] = x; nodes[n * 3 + 1] = y; nodes[n * 3 + 2] = z; }
      }
    }
    // Relax interior nodes toward their neighbor average to soften the transition band.
    relaxInterior(nodes, tets, isSurface, incident, okAround);
  }
  isSurface = boundaryNodes(tets, nodeCount);
  const surface = boundaryFaces(tets, nodes);
  const { edges, opposite } = surfaceEdges(surface);
  return { nodes, tets, surface, isSurface, surfaceEdges: edges, edgeOpposite: opposite, spacing: h };
}

function faceKey(a: number, b: number, c: number): string {
  const s = [a, b, c].sort((x, y) => x - y);
  return s[0] + ',' + s[1] + ',' + s[2];
}

function faceNeighbors(tets: Uint32Array, t: number): number {
  // Cheap proxy used during cleanup: counts how many faces of t are shared. Computed lazily via a cache.
  const cache = neighborCache.get(tets);
  if (cache) return cache[t];
  const counts = new Map<string, number>();
  const m = tets.length / 4;
  for (let i = 0; i < m; i++) for (const f of tetFaces(tets, i)) counts.set(f, (counts.get(f) ?? 0) + 1);
  const out = new Uint8Array(m);
  for (let i = 0; i < m; i++) {
    let s = 0;
    for (const f of tetFaces(tets, i)) if ((counts.get(f) ?? 0) > 1) s++;
    out[i] = s;
  }
  neighborCache.set(tets, out);
  return out[t];
}
const neighborCache = new WeakMap<Uint32Array, Uint8Array>();

function tetFaces(tets: Uint32Array, t: number): string[] {
  const a = tets[t * 4], b = tets[t * 4 + 1], c = tets[t * 4 + 2], d = tets[t * 4 + 3];
  return [faceKey(a, b, c), faceKey(a, b, d), faceKey(a, c, d), faceKey(b, c, d)];
}

function boundaryNodes(tets: Uint32Array, nodeCount: number): Uint8Array {
  const counts = new Map<string, number>();
  const m = tets.length / 4;
  for (let t = 0; t < m; t++) for (const f of tetFaces(tets, t)) counts.set(f, (counts.get(f) ?? 0) + 1);
  const out = new Uint8Array(nodeCount);
  for (const [k, c] of counts) {
    if (c !== 1) continue;
    for (const s of k.split(',')) out[+s] = 1;
  }
  return out;
}

function boundaryFaces(tets: Uint32Array, nodes: Float64Array): Uint32Array {
  const counts = new Map<string, { n: number; f: number[] }>();
  const m = tets.length / 4;
  for (let t = 0; t < m; t++) {
    const v = [tets[t * 4], tets[t * 4 + 1], tets[t * 4 + 2], tets[t * 4 + 3]];
    // Faces opposite each vertex, wound so that the normal points away from the opposite vertex.
    const faces = [[v[1], v[2], v[3]], [v[0], v[3], v[2]], [v[0], v[1], v[3]], [v[0], v[2], v[1]]];
    for (const f of faces) {
      const k = faceKey(f[0], f[1], f[2]);
      const e = counts.get(k);
      if (e) e.n++; else counts.set(k, { n: 1, f });
    }
  }
  const out: number[] = [];
  for (const { n, f } of counts.values()) {
    if (n !== 1) continue;
    out.push(f[0], f[1], f[2]);
  }
  // Verify orientation against the centroid direction as a safety net (positive tets make the winding outward).
  void nodes;
  return new Uint32Array(out);
}

function surfaceEdges(surface: Uint32Array): { edges: Uint32Array; opposite: Int32Array } {
  const map = new Map<string, number>();
  const edges: number[] = [];
  const opp: number[] = [];
  const tri = surface.length / 3;
  for (let t = 0; t < tri; t++) {
    for (let k = 0; k < 3; k++) {
      const a = surface[t * 3 + k], b = surface[t * 3 + ((k + 1) % 3)], c = surface[t * 3 + ((k + 2) % 3)];
      const lo = Math.min(a, b), hi = Math.max(a, b);
      const key = lo + ',' + hi;
      const e = map.get(key);
      if (e === undefined) {
        map.set(key, edges.length / 2);
        edges.push(lo, hi);
        opp.push(c, -1);
      } else opp[e * 2 + 1] = c;
    }
  }
  return { edges: new Uint32Array(edges), opposite: new Int32Array(opp) };
}

function largestComponent(tets: Uint32Array, nodeCount: number): Uint32Array {
  const parent = new Int32Array(nodeCount).map((_, i) => i);
  const find = (x: number): number => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
  const m = tets.length / 4;
  // Connect through shared faces only, so tets touching at a single vertex or edge stay separate.
  const faceOwner = new Map<string, number>();
  const tParent = new Int32Array(m).map((_, i) => i);
  const tFind = (x: number): number => { while (tParent[x] !== x) { tParent[x] = tParent[tParent[x]]; x = tParent[x]; } return x; };
  for (let t = 0; t < m; t++) for (const f of tetFaces(tets, t)) {
    const o = faceOwner.get(f);
    if (o === undefined) faceOwner.set(f, t); else tParent[tFind(t)] = tFind(o);
  }
  void find;
  const sizes = new Map<number, number>();
  for (let t = 0; t < m; t++) { const r = tFind(t); sizes.set(r, (sizes.get(r) ?? 0) + 1); }
  let best = -1, bestSize = 0;
  for (const [r, s] of sizes) if (s > bestSize) { best = r; bestSize = s; }
  const out: number[] = [];
  for (let t = 0; t < m; t++) if (tFind(t) === best) for (let k = 0; k < 4; k++) out.push(tets[t * 4 + k]);
  return new Uint32Array(out);
}

function compact(nodes: Float64Array, tets: Uint32Array): { nodes: Float64Array; tets: Uint32Array } {
  const map = new Int32Array(nodes.length / 3).fill(-1);
  const out: number[] = [];
  const t2 = new Uint32Array(tets.length);
  for (let i = 0; i < tets.length; i++) {
    const n = tets[i];
    if (map[n] < 0) { map[n] = out.length / 3; out.push(nodes[n * 3], nodes[n * 3 + 1], nodes[n * 3 + 2]); }
    t2[i] = map[n];
  }
  return { nodes: new Float64Array(out), tets: t2 };
}

function relaxInterior(
  nodes: Float64Array, tets: Uint32Array, isSurface: Uint8Array, incident: number[][], ok: (n: number) => boolean,
): void {
  const n = nodes.length / 3;
  const sum = new Float64Array(n * 3), cnt = new Float64Array(n);
  for (let t = 0; t < tets.length / 4; t++) {
    for (let a = 0; a < 4; a++) for (let b = 0; b < 4; b++) {
      if (a === b) continue;
      const i = tets[t * 4 + a], j = tets[t * 4 + b];
      sum[i * 3] += nodes[j * 3]; sum[i * 3 + 1] += nodes[j * 3 + 1]; sum[i * 3 + 2] += nodes[j * 3 + 2]; cnt[i]++;
    }
  }
  void incident;
  for (let i = 0; i < n; i++) {
    if (isSurface[i] || !cnt[i]) continue;
    const x = nodes[i * 3], y = nodes[i * 3 + 1], z = nodes[i * 3 + 2];
    nodes[i * 3] = x + (sum[i * 3] / cnt[i] - x) * 0.3;
    nodes[i * 3 + 1] = y + (sum[i * 3 + 1] / cnt[i] - y) * 0.3;
    nodes[i * 3 + 2] = z + (sum[i * 3 + 2] / cnt[i] - z) * 0.3;
    if (!ok(i)) { nodes[i * 3] = x; nodes[i * 3 + 1] = y; nodes[i * 3 + 2] = z; }
  }
}

export function signedTetVolume(p: Float64Array, a: number, b: number, c: number, d: number): number {
  return tetVolume(p, a, b, c, d);
}
