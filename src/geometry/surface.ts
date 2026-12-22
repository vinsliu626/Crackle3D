// High-resolution visual surface from an SDF via Surface Nets, then projected and relaxed.
import { SDF, gradient, projectToSurface } from './sdf';
import type { Bounds } from './tetmesh';

export interface SurfaceMesh {
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
}

export function buildSurface(sdf: SDF, bounds: Bounds, cell: number): SurfaceMesh {
  const pad = cell * 2;
  const ox = bounds.min[0] - pad, oy = bounds.min[1] - pad, oz = bounds.min[2] - pad;
  const nx = Math.ceil((bounds.max[0] - bounds.min[0] + 2 * pad) / cell) + 1;
  const ny = Math.ceil((bounds.max[1] - bounds.min[1] + 2 * pad) / cell) + 1;
  const nz = Math.ceil((bounds.max[2] - bounds.min[2] + 2 * pad) / cell) + 1;
  const field = new Float32Array(nx * ny * nz);
  const gid = (i: number, j: number, k: number) => (i * ny + j) * nz + k;
  for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) for (let k = 0; k < nz; k++) {
    field[gid(i, j, k)] = sdf(ox + i * cell, oy + j * cell, oz + k * cell);
  }
  // One vertex per sign-changing cell.
  const cellVert = new Int32Array((nx - 1) * (ny - 1) * (nz - 1)).fill(-1);
  const cid = (i: number, j: number, k: number) => (i * (ny - 1) + j) * (nz - 1) + k;
  const pos: number[] = [];
  const cornerOffsets = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0], [0, 0, 1], [1, 0, 1], [0, 1, 1], [1, 1, 1]];
  const edgePairs = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]];
  const v = new Float32Array(8);
  for (let i = 0; i < nx - 1; i++) for (let j = 0; j < ny - 1; j++) for (let k = 0; k < nz - 1; k++) {
    let mask = 0;
    for (let c = 0; c < 8; c++) {
      const o = cornerOffsets[c];
      v[c] = field[gid(i + o[0], j + o[1], k + o[2])];
      if (v[c] < 0) mask |= 1 << c;
    }
    if (mask === 0 || mask === 255) continue;
    let sx = 0, sy = 0, sz = 0, n = 0;
    for (const [a, b] of edgePairs) {
      if ((v[a] < 0) === (v[b] < 0)) continue;
      const t = v[a] / (v[a] - v[b]);
      const pa = cornerOffsets[a], pb = cornerOffsets[b];
      sx += pa[0] + (pb[0] - pa[0]) * t; sy += pa[1] + (pb[1] - pa[1]) * t; sz += pa[2] + (pb[2] - pa[2]) * t; n++;
    }
    cellVert[cid(i, j, k)] = pos.length / 3;
    pos.push(ox + (i + sx / n) * cell, oy + (j + sy / n) * cell, oz + (k + sz / n) * cell);
  }
  // Quads across sign-changing grid edges.
  const idx: number[] = [];
  /** Grid axis each triangle's quad crosses (its winding convention). */
  const axisOf: number[] = [];
  let axis = 0;
  const quad = (a: number, b: number, c: number, d: number, flip: boolean) => {
    if (a < 0 || b < 0 || c < 0 || d < 0) return;
    if (flip) { const t = b; b = d; d = t; }
    // Split along the shorter diagonal for better triangles.
    const dac = dist2(pos, a, c), dbd = dist2(pos, b, d);
    if (dac < dbd) idx.push(a, b, c, a, c, d); else idx.push(a, b, d, b, c, d);
    axisOf.push(axis, axis);
  };
  for (let i = 1; i < nx - 1; i++) for (let j = 1; j < ny - 1; j++) for (let k = 1; k < nz - 1; k++) {
    const s0 = field[gid(i, j, k)] < 0;
    // +x edge
    axis = 0;
    if (i < nx - 1 && s0 !== (field[gid(i + 1, j, k)] < 0)) {
      quad(cellVert[cid(i, j - 1, k - 1)], cellVert[cid(i, j, k - 1)], cellVert[cid(i, j, k)], cellVert[cid(i, j - 1, k)], !s0);
    }
    axis = 1;
    if (j < ny - 1 && s0 !== (field[gid(i, j + 1, k)] < 0)) {
      quad(cellVert[cid(i - 1, j, k - 1)], cellVert[cid(i - 1, j, k)], cellVert[cid(i, j, k)], cellVert[cid(i, j, k - 1)], !s0);
    }
    axis = 2;
    if (k < nz - 1 && s0 !== (field[gid(i, j, k + 1)] < 0)) {
      quad(cellVert[cid(i - 1, j - 1, k)], cellVert[cid(i, j - 1, k)], cellVert[cid(i, j, k)], cellVert[cid(i - 1, j, k)], !s0);
    }
  }
  const positions = new Float64Array(pos);
  let indices: Uint32Array = new Uint32Array(idx);
  indices = fixOrientation(sdf, positions, indices, axisOf);
  relax(sdf, positions, indices, 3);
  const p32 = new Float32Array(positions);
  const normals = new Float32Array(p32.length);
  computeNormals(p32, indices, normals);
  return { positions: p32, normals, indices };
}

function dist2(p: number[], a: number, b: number): number {
  const dx = p[a * 3] - p[b * 3], dy = p[a * 3 + 1] - p[b * 3 + 1], dz = p[a * 3 + 2] - p[b * 3 + 2];
  return dx * dx + dy * dy + dz * dz;
}

/**
 * Make the triangles face outward. Surface nets winds every quad of one grid axis the same way relative to the inside,
 * so the outward convention is decided per axis by an area-weighted vote against the SDF gradient. (Deciding per
 * triangle flips single triangles at sharp tips and pinches, where the sampled gradient is unreliable, and leaves
 * culled gaps in the surface.)
 */
function fixOrientation(sdf: SDF, p: Float64Array, idx: Uint32Array, axisOf: readonly number[]): Uint32Array {
  const g = [0, 0, 0], vote = [0, 0, 0];
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t], b = idx[t + 1], c = idx[t + 2];
    const ux = p[b * 3] - p[a * 3], uy = p[b * 3 + 1] - p[a * 3 + 1], uz = p[b * 3 + 2] - p[a * 3 + 2];
    const vx = p[c * 3] - p[a * 3], vy = p[c * 3 + 1] - p[a * 3 + 1], vz = p[c * 3 + 2] - p[a * 3 + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const cx = (p[a * 3] + p[b * 3] + p[c * 3]) / 3, cy = (p[a * 3 + 1] + p[b * 3 + 1] + p[c * 3 + 1]) / 3, cz = (p[a * 3 + 2] + p[b * 3 + 2] + p[c * 3 + 2]) / 3;
    gradient(sdf, cx, cy, cz, g);
    const gl = Math.hypot(g[0], g[1], g[2]) || 1;
    vote[axisOf[t / 3]] += (nx * g[0] + ny * g[1] + nz * g[2]) / gl;
  }
  for (let t = 0; t < idx.length; t += 3) if (vote[axisOf[t / 3]] < 0) { const b = idx[t + 1]; idx[t + 1] = idx[t + 2]; idx[t + 2] = b; }
  return idx;
}

/** Tangential Laplacian relaxation followed by projection back onto the level set. */
function relax(sdf: SDF, p: Float64Array, idx: Uint32Array, iterations: number): void {
  const n = p.length / 3;
  const nb: number[][] = Array.from({ length: n }, () => []);
  for (let t = 0; t < idx.length; t += 3) {
    for (let k = 0; k < 3; k++) {
      const a = idx[t + k], b = idx[t + ((k + 1) % 3)];
      if (!nb[a].includes(b)) nb[a].push(b);
      if (!nb[b].includes(a)) nb[b].push(a);
    }
  }
  const tmp = new Float64Array(p.length);
  const q = [0, 0, 0], g = [0, 0, 0];
  for (let it = 0; it < iterations; it++) {
    for (let i = 0; i < n; i++) {
      const list = nb[i];
      let sx = 0, sy = 0, sz = 0;
      for (const j of list) { sx += p[j * 3]; sy += p[j * 3 + 1]; sz += p[j * 3 + 2]; }
      const m = list.length || 1;
      let dx = sx / m - p[i * 3], dy = sy / m - p[i * 3 + 1], dz = sz / m - p[i * 3 + 2];
      gradient(sdf, p[i * 3], p[i * 3 + 1], p[i * 3 + 2], g);
      const gl = Math.hypot(g[0], g[1], g[2]) || 1;
      const gx = g[0] / gl, gy = g[1] / gl, gz = g[2] / gl;
      const dn = dx * gx + dy * gy + dz * gz;
      dx -= dn * gx; dy -= dn * gy; dz -= dn * gz;
      tmp[i * 3] = p[i * 3] + dx * 0.5; tmp[i * 3 + 1] = p[i * 3 + 1] + dy * 0.5; tmp[i * 3 + 2] = p[i * 3 + 2] + dz * 0.5;
    }
    for (let i = 0; i < n; i++) {
      q[0] = tmp[i * 3]; q[1] = tmp[i * 3 + 1]; q[2] = tmp[i * 3 + 2];
      projectToSurface(sdf, q, 4);
      p[i * 3] = q[0]; p[i * 3 + 1] = q[1]; p[i * 3 + 2] = q[2];
    }
  }
}

/** Area-weighted vertex normals into `out`. Allocation free. */
export function computeNormals(p: Float32Array, idx: Uint32Array, out: Float32Array): void {
  out.fill(0);
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3;
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
    const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    out[a] += nx; out[a + 1] += ny; out[a + 2] += nz;
    out[b] += nx; out[b + 1] += ny; out[b + 2] += nz;
    out[c] += nx; out[c + 1] += ny; out[c + 2] += nz;
  }
  for (let i = 0; i < out.length; i += 3) {
    const l = Math.hypot(out[i], out[i + 1], out[i + 2]) || 1;
    out[i] /= l; out[i + 1] /= l; out[i + 2] /= l;
  }
}
