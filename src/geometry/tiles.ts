// Pre-partitions the shell into irregular Voronoi tiles over the visual surface.
// Tiles never break internally; every crack runs along tile borders, and which borders
// break is decided at runtime by the measured stress (see physics/shell.ts).
import { noise3, rng } from './sdf';
import type { SurfaceMesh } from './surface';

export interface TileSet {
  count: number;
  tileOfTri: Int32Array;
  /** CSR: triangles per tile. */
  triStart: Uint32Array; tris: Uint32Array;
  /** CSR: unique visual vertices per tile. */
  vertStart: Uint32Array; verts: Uint32Array;
  centroid: Float32Array; normal: Float32Array; area: Float32Array;
  /** Oriented boundary edges per tile (CSR): a, b visual vertex ids and bond id (-1 for open border). */
  edgeStart: Uint32Array; edgeA: Uint32Array; edgeB: Uint32Array; edgeBond: Int32Array;
  bonds: BondSet;
}

export interface BondSet {
  count: number;
  a: Uint32Array; b: Uint32Array;
  length: Float32Array;
  /** Rest probe positions on each side, xyz. */
  probeA: Float32Array; probeB: Float32Array;
  /** Bonds meeting this bond at its border vertices (CSR) for crack-tip stress concentration. */
  tipStart: Uint32Array; tips: Uint32Array;
  /** Midpoint of the shared border (rest). */
  mid: Float32Array;
}

export function buildTiles(mesh: SurfaceMesh, tileSize: number, seed: number): TileSet {
  const P = mesh.positions, I = mesh.indices;
  const triCount = I.length / 3;
  const cen = new Float32Array(triCount * 3);
  const tArea = new Float32Array(triCount);
  const tNorm = new Float32Array(triCount * 3);
  for (let t = 0; t < triCount; t++) {
    const a = I[t * 3] * 3, b = I[t * 3 + 1] * 3, c = I[t * 3 + 2] * 3;
    for (let k = 0; k < 3; k++) cen[t * 3 + k] = (P[a + k] + P[b + k] + P[c + k]) / 3;
    const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2];
    const vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz);
    tArea[t] = l / 2;
    tNorm[t * 3] = nx / (l || 1); tNorm[t * 3 + 1] = ny / (l || 1); tNorm[t * 3 + 2] = nz / (l || 1);
  }
  // Triangle adjacency through shared edges.
  const edgeMap = new Map<number, number>();
  const nbr = new Int32Array(triCount * 3).fill(-1);
  const vcount = P.length / 3;
  for (let t = 0; t < triCount; t++) for (let k = 0; k < 3; k++) {
    const a = I[t * 3 + k], b = I[t * 3 + ((k + 1) % 3)];
    const key = Math.min(a, b) * vcount + Math.max(a, b);
    const o = edgeMap.get(key);
    if (o === undefined) edgeMap.set(key, t * 3 + k);
    else { nbr[t * 3 + k] = Math.floor(o / 3); nbr[o] = t; edgeMap.delete(key); }
  }

  // Poisson-disk seeds over triangle centroids.
  const rand = rng(seed);
  const order = Array.from({ length: triCount }, (_, i) => i);
  for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); const s = order[i]; order[i] = order[j]; order[j] = s; }
  const grid = new Map<number, number[]>();
  const g = tileSize;
  const key3 = (x: number, y: number, z: number) => ((Math.floor(x / g) + 256) * 512 + (Math.floor(y / g) + 256)) * 512 + (Math.floor(z / g) + 256);
  const seeds: number[] = [];
  const r2 = tileSize * tileSize * 0.8;
  for (const t of order) {
    const x = cen[t * 3], y = cen[t * 3 + 1], z = cen[t * 3 + 2];
    let ok = true;
    const ci = Math.floor(x / g), cj = Math.floor(y / g), ck = Math.floor(z / g);
    for (let i = ci - 1; i <= ci + 1 && ok; i++) for (let j = cj - 1; j <= cj + 1 && ok; j++) for (let k = ck - 1; k <= ck + 1 && ok; k++) {
      const list = grid.get(((i + 256) * 512 + (j + 256)) * 512 + (k + 256));
      if (!list) continue;
      for (const s of list) {
        const dx = cen[s * 3] - x, dy = cen[s * 3 + 1] - y, dz = cen[s * 3 + 2] - z;
        // Seeds facing opposite directions (thin parts) do not suppress each other.
        const facing = tNorm[s * 3] * tNorm[t * 3] + tNorm[s * 3 + 1] * tNorm[t * 3 + 1] + tNorm[s * 3 + 2] * tNorm[t * 3 + 2];
        if (dx * dx + dy * dy + dz * dz < r2 && facing > -0.2) { ok = false; break; }
      }
    }
    if (!ok) continue;
    seeds.push(t);
    const k = key3(x, y, z);
    let list = grid.get(k);
    if (!list) { list = []; grid.set(k, list); }
    list.push(t);
  }

  // Multi-source Dijkstra on the triangle dual graph with a noisy metric for irregular borders.
  const tileOfTri = new Int32Array(triCount).fill(-1);
  const dist = new Float64Array(triCount).fill(Infinity);
  const heap = new MinHeap();
  seeds.forEach((t, i) => { dist[t] = 0; tileOfTri[t] = i; heap.push(0, t); });
  const freq = 2.2 / tileSize;
  while (heap.size) {
    const [d, t] = heap.pop();
    if (d > dist[t]) continue;
    for (let k = 0; k < 3; k++) {
      const n = nbr[t * 3 + k];
      if (n < 0) continue;
      const dx = cen[n * 3] - cen[t * 3], dy = cen[n * 3 + 1] - cen[t * 3 + 1], dz = cen[n * 3 + 2] - cen[t * 3 + 2];
      const wob = 1 + 0.45 * noise3(cen[n * 3] * freq, cen[n * 3 + 1] * freq, cen[n * 3 + 2] * freq);
      const nd = d + Math.hypot(dx, dy, dz) * wob;
      if (nd < dist[n]) { dist[n] = nd; tileOfTri[n] = tileOfTri[t]; heap.push(nd, n); }
    }
  }
  for (let t = 0; t < triCount; t++) if (tileOfTri[t] < 0) tileOfTri[t] = 0;
  const count = seeds.length;

  // CSR triangles per tile.
  const triStart = new Uint32Array(count + 1);
  for (let t = 0; t < triCount; t++) triStart[tileOfTri[t] + 1]++;
  for (let i = 0; i < count; i++) triStart[i + 1] += triStart[i];
  const tris = new Uint32Array(triCount);
  const fill = triStart.slice(0, count);
  for (let t = 0; t < triCount; t++) tris[fill[tileOfTri[t]]++] = t;

  // Unique vertices, centroid, area, normal per tile.
  const vertLists: number[][] = [];
  const centroid = new Float32Array(count * 3), normal = new Float32Array(count * 3), area = new Float32Array(count);
  const mark = new Int32Array(vcount).fill(-1);
  for (let i = 0; i < count; i++) {
    const list: number[] = [];
    for (let q = triStart[i]; q < triStart[i + 1]; q++) {
      const t = tris[q];
      area[i] += tArea[t];
      for (let k = 0; k < 3; k++) {
        centroid[i * 3 + k] += cen[t * 3 + k] * tArea[t];
        normal[i * 3 + k] += tNorm[t * 3 + k] * tArea[t];
        const v = I[t * 3 + k];
        if (mark[v] !== i) { mark[v] = i; list.push(v); }
      }
    }
    for (let k = 0; k < 3; k++) centroid[i * 3 + k] /= area[i] || 1;
    const l = Math.hypot(normal[i * 3], normal[i * 3 + 1], normal[i * 3 + 2]) || 1;
    for (let k = 0; k < 3; k++) normal[i * 3 + k] /= l;
    vertLists.push(list);
  }
  const vertStart = new Uint32Array(count + 1);
  for (let i = 0; i < count; i++) vertStart[i + 1] = vertStart[i] + vertLists[i].length;
  const verts = new Uint32Array(vertStart[count]);
  for (let i = 0; i < count; i++) verts.set(vertLists[i], vertStart[i]);

  // Bonds between neighboring tiles, plus oriented border edges per tile.
  const bondIndex = new Map<number, number>();
  const bA: number[] = [], bB: number[] = [], bLen: number[] = [];
  const sideA: number[][] = [], sideB: number[][] = [], bVerts: number[][] = [];
  const tileEdges: { a: number; b: number; bond: number }[][] = Array.from({ length: count }, () => []);
  for (let t = 0; t < triCount; t++) {
    const ti = tileOfTri[t];
    for (let k = 0; k < 3; k++) {
      const n = nbr[t * 3 + k];
      const a = I[t * 3 + k], b = I[t * 3 + ((k + 1) % 3)];
      if (n >= 0 && tileOfTri[n] === ti) continue;
      if (n < 0) { tileEdges[ti].push({ a, b, bond: -1 }); continue; }
      const tj = tileOfTri[n];
      const lo = Math.min(ti, tj), hi = Math.max(ti, tj);
      const key = lo * count + hi;
      let bi = bondIndex.get(key);
      if (bi === undefined) {
        bi = bA.length; bondIndex.set(key, bi);
        bA.push(lo); bB.push(hi); bLen.push(0); sideA.push([]); sideB.push([]); bVerts.push([]);
      }
      tileEdges[ti].push({ a, b, bond: bi });
      if (ti === lo) {
        bLen[bi] += Math.hypot(P[a * 3] - P[b * 3], P[a * 3 + 1] - P[b * 3 + 1], P[a * 3 + 2] - P[b * 3 + 2]);
        sideA[bi].push(t); sideB[bi].push(n);
        bVerts[bi].push(a, b);
      }
    }
  }
  const bc = bA.length;
  const probeA = new Float32Array(bc * 3), probeB = new Float32Array(bc * 3), mid = new Float32Array(bc * 3);
  for (let i = 0; i < bc; i++) {
    avgCentroid(cen, sideA[i], probeA, i);
    avgCentroid(cen, sideB[i], probeB, i);
    let mx = 0, my = 0, mz = 0;
    for (const v of bVerts[i]) { mx += P[v * 3]; my += P[v * 3 + 1]; mz += P[v * 3 + 2]; }
    const m = bVerts[i].length || 1;
    mid[i * 3] = mx / m; mid[i * 3 + 1] = my / m; mid[i * 3 + 2] = mz / m;
    // Push probes a little toward their tile centers so they measure strain across the border, not along it.
    for (const [probe, tile] of [[probeA, bA[i]], [probeB, bB[i]]] as [Float32Array, number][]) {
      for (let k = 0; k < 3; k++) probe[i * 3 + k] = probe[i * 3 + k] * 0.7 + centroid[tile * 3 + k] * 0.3;
    }
  }
  // Crack tips: bonds sharing a border vertex.
  const vertBonds = new Map<number, number[]>();
  for (let i = 0; i < bc; i++) for (const v of bVerts[i]) {
    let l = vertBonds.get(v);
    if (!l) { l = []; vertBonds.set(v, l); }
    if (!l.includes(i)) l.push(i);
  }
  const tipLists: number[][] = Array.from({ length: bc }, () => []);
  for (const list of vertBonds.values()) {
    if (list.length < 2) continue;
    for (const x of list) for (const y of list) if (x !== y && !tipLists[x].includes(y)) tipLists[x].push(y);
  }
  const tipStart = new Uint32Array(bc + 1);
  for (let i = 0; i < bc; i++) tipStart[i + 1] = tipStart[i] + tipLists[i].length;
  const tips = new Uint32Array(tipStart[bc]);
  for (let i = 0; i < bc; i++) tips.set(tipLists[i], tipStart[i]);

  const edgeStart = new Uint32Array(count + 1);
  for (let i = 0; i < count; i++) edgeStart[i + 1] = edgeStart[i] + tileEdges[i].length;
  const ne = edgeStart[count];
  const edgeA = new Uint32Array(ne), edgeB = new Uint32Array(ne), edgeBond = new Int32Array(ne);
  for (let i = 0; i < count; i++) tileEdges[i].forEach((e, j) => {
    edgeA[edgeStart[i] + j] = e.a; edgeB[edgeStart[i] + j] = e.b; edgeBond[edgeStart[i] + j] = e.bond;
  });

  return {
    count, tileOfTri, triStart, tris, vertStart, verts, centroid, normal, area,
    edgeStart, edgeA, edgeB, edgeBond,
    bonds: {
      count: bc, a: new Uint32Array(bA), b: new Uint32Array(bB), length: new Float32Array(bLen),
      probeA, probeB, tipStart, tips, mid,
    },
  };
}

function avgCentroid(cen: Float32Array, list: number[], out: Float32Array, i: number): void {
  let x = 0, y = 0, z = 0;
  for (const t of list) { x += cen[t * 3]; y += cen[t * 3 + 1]; z += cen[t * 3 + 2]; }
  const m = list.length || 1;
  out[i * 3] = x / m; out[i * 3 + 1] = y / m; out[i * 3 + 2] = z / m;
}

class MinHeap {
  private k: number[] = [];
  private v: number[] = [];
  get size() { return this.k.length; }
  push(key: number, val: number) {
    const k = this.k, v = this.v;
    k.push(key); v.push(val);
    let i = k.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (k[p] <= k[i]) break;
      [k[p], k[i]] = [k[i], k[p]]; [v[p], v[i]] = [v[i], v[p]];
      i = p;
    }
  }
  pop(): [number, number] {
    const k = this.k, v = this.v;
    const top: [number, number] = [k[0], v[0]];
    const lk = k.pop()!, lv = v.pop()!;
    if (k.length) {
      k[0] = lk; v[0] = lv;
      let i = 0;
      for (;;) {
        const l = i * 2 + 1, r = l + 1;
        let m = i;
        if (l < k.length && k[l] < k[m]) m = l;
        if (r < k.length && k[r] < k[m]) m = r;
        if (m === i) break;
        [k[m], k[i]] = [k[i], k[m]]; [v[m], v[i]] = [v[i], v[m]];
        i = m;
      }
    }
    return top;
  }
}
