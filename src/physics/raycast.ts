// Ray against a deformed triangle surface (front faces only). Used by the physics world (tools) and by the
// main-thread mirror (picking, painting), so both hit-test the same way.

/**
 * Returns the hit distance or -1. out (length >= 10): hit point [0..2], interpolated unit normal [3..5],
 * the same point on the rest surface [6..8] (for painting and decorations), triangle index [9].
 */
export function raycastSurface(P: ArrayLike<number>, N: ArrayLike<number>, I: ArrayLike<number>, R: ArrayLike<number>,
  ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, out: Float64Array): number {
  // A hair wider than the triangle: a ray exactly along an edge must not slip between its two triangles.
  const E = 1e-7;
  let best = Infinity, bt = -1, bu = 0, bv = 0;
  for (let t = 0; t < I.length; t += 3) {
    const a = I[t] * 3, b = I[t + 1] * 3, c = I[t + 2] * 3;
    const e1x = P[b] - P[a], e1y = P[b + 1] - P[a + 1], e1z = P[b + 2] - P[a + 2];
    const e2x = P[c] - P[a], e2y = P[c + 1] - P[a + 1], e2z = P[c + 2] - P[a + 2];
    const px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x;
    const det = e1x * px + e1y * py + e1z * pz;
    if (det < 1e-9) continue; // front faces only
    const inv = 1 / det;
    const sx = ox - P[a], sy = oy - P[a + 1], sz = oz - P[a + 2];
    const u = (sx * px + sy * py + sz * pz) * inv;
    if (u < -E || u > 1 + E) continue;
    const qx = sy * e1z - sz * e1y, qy = sz * e1x - sx * e1z, qz = sx * e1y - sy * e1x;
    const v = (dx * qx + dy * qy + dz * qz) * inv;
    if (v < -E || u + v > 1 + E) continue;
    const d = (e2x * qx + e2y * qy + e2z * qz) * inv;
    if (d > 0 && d < best) { best = d; bt = t; bu = u; bv = v; }
  }
  if (bt < 0) return -1;
  out[0] = ox + dx * best; out[1] = oy + dy * best; out[2] = oz + dz * best;
  const a = I[bt] * 3, b = I[bt + 1] * 3, c = I[bt + 2] * 3, w = 1 - bu - bv;
  let nx = N[a] * w + N[b] * bu + N[c] * bv, ny = N[a + 1] * w + N[b + 1] * bu + N[c + 1] * bv, nz = N[a + 2] * w + N[b + 2] * bu + N[c + 2] * bv;
  const l = Math.hypot(nx, ny, nz) || 1;
  nx /= l; ny /= l; nz /= l;
  out[3] = nx; out[4] = ny; out[5] = nz;
  // Rest-space hit (for painting and decorations): barycentric on rest positions.
  out[6] = R[a] * w + R[b] * bu + R[c] * bv; out[7] = R[a + 1] * w + R[b + 1] * bu + R[c + 1] * bv; out[8] = R[a + 2] * w + R[b + 2] * bu + R[c + 2] * bv;
  out[9] = bt / 3;
  return best;
}
