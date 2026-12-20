// Embeds arbitrary points (visual vertices, shell probes, decorations) into the tet mesh
// with barycentric weights, so the low-density physics mesh drives high-density geometry.

export interface Embedding {
  tet: Uint32Array;
  /** 4 weights per point; may be slightly negative for points just outside the physics hull (extrapolation). */
  w: Float32Array;
}

export class TetLocator {
  private cells = new Map<number, number[]>();
  private cell: number;
  constructor(private nodes: Float64Array, private tets: Uint32Array, cell: number) {
    this.cell = cell;
    const m = tets.length / 4;
    for (let t = 0; t < m; t++) {
      let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
      for (let k = 0; k < 4; k++) {
        const n = tets[t * 4 + k] * 3;
        x0 = Math.min(x0, nodes[n]); y0 = Math.min(y0, nodes[n + 1]); z0 = Math.min(z0, nodes[n + 2]);
        x1 = Math.max(x1, nodes[n]); y1 = Math.max(y1, nodes[n + 1]); z1 = Math.max(z1, nodes[n + 2]);
      }
      const i0 = Math.floor(x0 / cell), i1 = Math.floor(x1 / cell);
      const j0 = Math.floor(y0 / cell), j1 = Math.floor(y1 / cell);
      const k0 = Math.floor(z0 / cell), k1 = Math.floor(z1 / cell);
      for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) for (let k = k0; k <= k1; k++) {
        const key = hashKey(i, j, k);
        let list = this.cells.get(key);
        if (!list) { list = []; this.cells.set(key, list); }
        list.push(t);
      }
    }
  }

  /** Returns tet index and writes weights. Searches outward rings until a candidate is found. */
  locate(x: number, y: number, z: number, out: Float32Array, o: number): number {
    const ci = Math.floor(x / this.cell), cj = Math.floor(y / this.cell), ck = Math.floor(z / this.cell);
    let best = -1, bestScore = -Infinity;
    const b = [0, 0, 0, 0];
    // Points just outside the physics hull (the visual surface bulges past the chordal tet surface)
    // keep the best extrapolating tet from the first two rings instead of searching far away.
    for (let ring = 0; ring < 6 && (best < 0 || (bestScore < -1e-4 && ring < 2)); ring++) {
      for (let i = ci - ring; i <= ci + ring; i++) for (let j = cj - ring; j <= cj + ring; j++) for (let k = ck - ring; k <= ck + ring; k++) {
        if (Math.max(Math.abs(i - ci), Math.abs(j - cj), Math.abs(k - ck)) !== ring) continue;
        const list = this.cells.get(hashKey(i, j, k));
        if (!list) continue;
        for (const t of list) {
          barycentric(this.nodes, this.tets, t, x, y, z, b);
          const score = Math.min(b[0], b[1], b[2], b[3]);
          if (score > bestScore) { bestScore = score; best = t; out[o] = b[0]; out[o + 1] = b[1]; out[o + 2] = b[2]; out[o + 3] = b[3]; }
        }
      }
      if (bestScore >= -1e-4) break;
    }
    return best;
  }
}

function hashKey(i: number, j: number, k: number): number {
  return ((i + 512) * 1024 + (j + 512)) * 1024 + (k + 512);
}

export function barycentric(p: Float64Array, tets: Uint32Array, t: number, x: number, y: number, z: number, out: number[]): void {
  const a = tets[t * 4] * 3, b = tets[t * 4 + 1] * 3, c = tets[t * 4 + 2] * 3, d = tets[t * 4 + 3] * 3;
  const ax = p[a], ay = p[a + 1], az = p[a + 2];
  const m00 = p[b] - ax, m10 = p[b + 1] - ay, m20 = p[b + 2] - az;
  const m01 = p[c] - ax, m11 = p[c + 1] - ay, m21 = p[c + 2] - az;
  const m02 = p[d] - ax, m12 = p[d + 1] - ay, m22 = p[d + 2] - az;
  const det = m00 * (m11 * m22 - m12 * m21) - m01 * (m10 * m22 - m12 * m20) + m02 * (m10 * m21 - m11 * m20);
  const inv = 1 / det;
  const rx = x - ax, ry = y - ay, rz = z - az;
  const u = ((m11 * m22 - m12 * m21) * rx + (m02 * m21 - m01 * m22) * ry + (m01 * m12 - m02 * m11) * rz) * inv;
  const v = ((m12 * m20 - m10 * m22) * rx + (m00 * m22 - m02 * m20) * ry + (m02 * m10 - m00 * m12) * rz) * inv;
  const w = ((m10 * m21 - m11 * m20) * rx + (m01 * m20 - m00 * m21) * ry + (m00 * m11 - m01 * m10) * rz) * inv;
  out[0] = 1 - u - v - w; out[1] = u; out[2] = v; out[3] = w;
}

/**
 * Barycentric embedding of points in the tet mesh. `minWeight` limits extrapolation for points outside the
 * hull: -0.35 lets the visual surface sit slightly outside the physics hull; 0 projects onto the tet,
 * which strain probes use so tet distortion is never amplified into fake strain.
 */
export function embedPoints(nodes: Float64Array, tets: Uint32Array, spacing: number, pts: ArrayLike<number>, minWeight = -0.35): Embedding {
  const loc = new TetLocator(nodes, tets, spacing);
  const n = pts.length / 3;
  const tet = new Uint32Array(n);
  const w = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) {
    const t = loc.locate(pts[i * 3], pts[i * 3 + 1], pts[i * 3 + 2], w, i * 4);
    tet[i] = Math.max(0, t);
    // Clamp extreme extrapolation so a distant point never amplifies node motion.
    let s = 0;
    for (let k = 0; k < 4; k++) { w[i * 4 + k] = Math.max(minWeight, w[i * 4 + k]); s += w[i * 4 + k]; }
    for (let k = 0; k < 4; k++) w[i * 4 + k] /= s;
  }
  return { tet, w };
}

/** Writes embedded positions (xyz) for all points. Allocation free. */
export function applyEmbedding(e: Embedding, tets: Uint32Array, x: Float64Array, out: Float32Array, stride = 3, offset = 0): void {
  const n = e.tet.length;
  const T = e.tet, W = e.w;
  for (let i = 0; i < n; i++) {
    const t = T[i] * 4;
    const a = tets[t] * 3, b = tets[t + 1] * 3, c = tets[t + 2] * 3, d = tets[t + 3] * 3;
    const wa = W[i * 4], wb = W[i * 4 + 1], wc = W[i * 4 + 2], wd = W[i * 4 + 3];
    const o = i * stride + offset;
    out[o] = wa * x[a] + wb * x[b] + wc * x[c] + wd * x[d];
    out[o + 1] = wa * x[a + 1] + wb * x[b + 1] + wc * x[c + 1] + wd * x[d + 1];
    out[o + 2] = wa * x[a + 2] + wb * x[b + 2] + wc * x[c + 2] + wd * x[d + 2];
  }
}

/** Closest point on triangle (Ericson). Writes point and barycentrics into out[0..5]. */
export function closestOnTriangle(x: Float64Array, ia: number, ib: number, ic: number, px: number, py: number, pz: number, out: Float64Array): void {
  const ax = x[ia], ay = x[ia + 1], az = x[ia + 2];
  const abx = x[ib] - ax, aby = x[ib + 1] - ay, abz = x[ib + 2] - az;
  const acx = x[ic] - ax, acy = x[ic + 1] - ay, acz = x[ic + 2] - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;
  const d1 = abx * apx + aby * apy + abz * apz, d2 = acx * apx + acy * apy + acz * apz;
  const set = (u: number, v: number, w: number) => {
    out[0] = u * ax + v * x[ib] + w * x[ic]; out[1] = u * ay + v * x[ib + 1] + w * x[ic + 1]; out[2] = u * az + v * x[ib + 2] + w * x[ic + 2];
    out[3] = u; out[4] = v; out[5] = w;
  };
  if (d1 <= 0 && d2 <= 0) return set(1, 0, 0);
  const bpx = px - x[ib], bpy = py - x[ib + 1], bpz = pz - x[ib + 2];
  const d3 = abx * bpx + aby * bpy + abz * bpz, d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return set(0, 1, 0);
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) { const v = d1 / (d1 - d3); return set(1 - v, v, 0); }
  const cpx = px - x[ic], cpy = py - x[ic + 1], cpz = pz - x[ic + 2];
  const d5 = abx * cpx + aby * cpy + abz * cpz, d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return set(0, 0, 1);
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) { const w = d2 / (d2 - d6); return set(1 - w, 0, w); }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) { const w = (d4 - d3) / ((d4 - d3) + (d5 - d6)); return set(0, 1 - w, w); }
  const denom = 1 / (va + vb + vc);
  const v = vb * denom, w = vc * denom;
  set(1 - v - w, v, w);
}

/** Points bound to the closest triangle of a surface mesh: three node indices and weights per point. */
export interface SurfaceEmbedding { tri: Uint32Array; w: Float32Array }

/**
 * Binds points to the closest triangle of the physics surface (node indices into `nodes`), so that
 * quantities measured at them follow the surface nodes only and never the interior of the filler.
 */
export function embedOnSurface(nodes: Float64Array, surf: Uint32Array, pts: ArrayLike<number>): SurfaceEmbedding {
  const nt = surf.length / 3, n = pts.length / 3;
  // Centroid grid over triangles.
  let edge = 0;
  for (let t = 0; t < nt; t++) {
    const a = surf[t * 3] * 3, b = surf[t * 3 + 1] * 3;
    edge += Math.hypot(nodes[b] - nodes[a], nodes[b + 1] - nodes[a + 1], nodes[b + 2] - nodes[a + 2]);
  }
  const cell = (edge / Math.max(1, nt)) * 1.5;
  const key = (i: number, j: number, k: number) => ((i + 512) * 1024 + (j + 512)) * 1024 + (k + 512);
  const grid = new Map<number, number[]>();
  for (let t = 0; t < nt; t++) {
    const a = surf[t * 3] * 3, b = surf[t * 3 + 1] * 3, c = surf[t * 3 + 2] * 3;
    const cx = (nodes[a] + nodes[b] + nodes[c]) / 3, cy = (nodes[a + 1] + nodes[b + 1] + nodes[c + 1]) / 3, cz = (nodes[a + 2] + nodes[b + 2] + nodes[c + 2]) / 3;
    const k = key(Math.floor(cx / cell), Math.floor(cy / cell), Math.floor(cz / cell));
    let l = grid.get(k);
    if (!l) { l = []; grid.set(k, l); }
    l.push(t);
  }
  const tri = new Uint32Array(n * 3), w = new Float32Array(n * 3), q = new Float64Array(6);
  for (let i = 0; i < n; i++) {
    const px = pts[i * 3], py = pts[i * 3 + 1], pz = pts[i * 3 + 2];
    const gi = Math.floor(px / cell), gj = Math.floor(py / cell), gk = Math.floor(pz / cell);
    let best = Infinity, bt = 0, b0 = 1, b1 = 0, b2 = 0;
    const test = (t: number) => {
      closestOnTriangle(nodes, surf[t * 3] * 3, surf[t * 3 + 1] * 3, surf[t * 3 + 2] * 3, px, py, pz, q);
      const d = (q[0] - px) ** 2 + (q[1] - py) ** 2 + (q[2] - pz) ** 2;
      if (d < best) { best = d; bt = t; b0 = q[3]; b1 = q[4]; b2 = q[5]; }
    };
    for (let r = 1; r <= 3 && (best === Infinity || r === 1 || Math.sqrt(best) > (r - 1) * cell); r++) {
      for (let di = -r; di <= r; di++) for (let dj = -r; dj <= r; dj++) for (let dk = -r; dk <= r; dk++) {
        if (Math.max(Math.abs(di), Math.abs(dj), Math.abs(dk)) !== r && r > 1) continue;
        const l = grid.get(key(gi + di, gj + dj, gk + dk));
        if (l) for (const t of l) test(t);
      }
    }
    if (best === Infinity) for (let t = 0; t < nt; t++) test(t);
    tri[i * 3] = surf[bt * 3]; tri[i * 3 + 1] = surf[bt * 3 + 1]; tri[i * 3 + 2] = surf[bt * 3 + 2];
    w[i * 3] = b0; w[i * 3 + 1] = b1; w[i * 3 + 2] = b2;
  }
  return { tri, w };
}

/** Writes surface-embedded positions. Allocation free. */
export function applySurfaceEmbedding(e: SurfaceEmbedding, x: Float64Array, out: Float32Array): void {
  const T = e.tri, W = e.w, n = T.length / 3;
  for (let i = 0; i < n; i++) {
    const a = T[i * 3] * 3, b = T[i * 3 + 1] * 3, c = T[i * 3 + 2] * 3;
    const wa = W[i * 3], wb = W[i * 3 + 1], wc = W[i * 3 + 2], o = i * 3;
    out[o] = wa * x[a] + wb * x[b] + wc * x[c];
    out[o + 1] = wa * x[a + 1] + wb * x[b + 1] + wc * x[c + 1];
    out[o + 2] = wa * x[a + 2] + wb * x[b + 2] + wc * x[c + 2];
  }
}
