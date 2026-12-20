// Signed distance primitives used by every mold. Negative inside, positive outside.
// All shapes are authored in body space: Y up, the body rests on y = 0 after placement.

export type SDF = (x: number, y: number, z: number) => number;

export const sphere = (cx: number, cy: number, cz: number, r: number): SDF =>
  (x, y, z) => Math.hypot(x - cx, y - cy, z - cz) - r;

/** Ellipsoid, using the standard first-order corrected distance estimate. */
export const ellipsoid = (cx: number, cy: number, cz: number, rx: number, ry: number, rz: number): SDF =>
  (x, y, z) => {
    const px = (x - cx) / rx, py = (y - cy) / ry, pz = (z - cz) / rz;
    const k0 = Math.hypot(px, py, pz);
    const k1 = Math.hypot(px / rx, py / ry, pz / rz);
    return k1 < 1e-9 ? -Math.min(rx, ry, rz) : (k0 * (k0 - 1)) / k1;
  };

export const roundBox = (cx: number, cy: number, cz: number, hx: number, hy: number, hz: number, r: number): SDF =>
  (x, y, z) => {
    const qx = Math.abs(x - cx) - hx + r, qy = Math.abs(y - cy) - hy + r, qz = Math.abs(z - cz) - hz + r;
    return Math.hypot(Math.max(qx, 0), Math.max(qy, 0), Math.max(qz, 0)) + Math.min(Math.max(qx, qy, qz), 0) - r;
  };

/** Capped cylinder around the Y axis with rounded rim. */
export const roundCylinder = (cx: number, cy: number, cz: number, radius: number, halfH: number, round: number): SDF =>
  (x, y, z) => {
    const dx = Math.hypot(x - cx, z - cz) - radius + round, dy = Math.abs(y - cy) - halfH + round;
    return Math.min(Math.max(dx, dy), 0) + Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) - round;
  };

/** Torus in the XZ plane. */
export const torus = (cx: number, cy: number, cz: number, R: number, r: number): SDF =>
  (x, y, z) => Math.hypot(Math.hypot(x - cx, z - cz) - R, y - cy) - r;

/** Capsule between two points. */
export const capsule = (ax: number, ay: number, az: number, bx: number, by: number, bz: number, r: number): SDF =>
  (x, y, z) => {
    const pax = x - ax, pay = y - ay, paz = z - az, bax = bx - ax, bay = by - ay, baz = bz - az;
    const h = Math.max(0, Math.min(1, (pax * bax + pay * bay + paz * baz) / (bax * bax + bay * bay + baz * baz)));
    return Math.hypot(pax - bax * h, pay - bay * h, paz - baz * h) - r;
  };

/** Cone-ish solid of revolution defined by a radius profile r(y) for y in [y0, y1]. */
export const lathe = (y0: number, y1: number, profile: (t: number) => number, round = 0.04): SDF =>
  (x, y, z) => {
    const t = (y - y0) / (y1 - y0);
    const tc = Math.max(0, Math.min(1, t));
    const r = Math.max(0.001, profile(tc));
    const radial = Math.hypot(x, z) - r;
    const vertical = Math.max(y0 - y, y - y1);
    // Profile slope correction keeps the estimate close to a true distance.
    const eps = 1e-3;
    const slope = (profile(Math.min(1, tc + eps)) - profile(Math.max(0, tc - eps))) / (2 * eps * (y1 - y0));
    const dr = radial / Math.sqrt(1 + slope * slope);
    const outside = Math.hypot(Math.max(dr, 0), Math.max(vertical, 0));
    return (outside > 0 ? outside : Math.max(dr, vertical)) - round;
  };

export const union = (...s: SDF[]): SDF => (x, y, z) => {
  let d = Infinity;
  for (const f of s) d = Math.min(d, f(x, y, z));
  return d;
};

export const smoothUnion = (k: number, ...s: SDF[]): SDF => (x, y, z) => {
  let d = s[0](x, y, z);
  for (let i = 1; i < s.length; i++) {
    const b = s[i](x, y, z);
    const h = Math.max(k - Math.abs(d - b), 0) / k;
    d = Math.min(d, b) - h * h * k * 0.25;
  }
  return d;
};

export const subtract = (a: SDF, b: SDF): SDF => (x, y, z) => Math.max(a(x, y, z), -b(x, y, z));

export const smoothSubtract = (k: number, a: SDF, b: SDF): SDF => (x, y, z) => {
  const d1 = a(x, y, z), d2 = -b(x, y, z);
  const h = Math.max(k - Math.abs(d1 - d2), 0) / k;
  return Math.max(d1, d2) + h * h * k * 0.25;
};

export const intersect = (a: SDF, b: SDF): SDF => (x, y, z) => Math.max(a(x, y, z), b(x, y, z));

export const translate = (s: SDF, tx: number, ty: number, tz: number): SDF => (x, y, z) => s(x - tx, y - ty, z - tz);

export const scale = (s: SDF, k: number): SDF => (x, y, z) => s(x / k, y / k, z / k) * k;

/** Rotation about the X axis (tilts a shape toward the viewer). */
export const rotateX = (s: SDF, a: number): SDF => {
  const c = Math.cos(a), sn = Math.sin(a);
  return (x, y, z) => s(x, c * y + sn * z, -sn * y + c * z);
};

export const rotateZ = (s: SDF, a: number): SDF => {
  const c = Math.cos(a), sn = Math.sin(a);
  return (x, y, z) => s(c * x + sn * y, -sn * x + c * y, z);
};

/** Small surface displacement (bumps, ridges). Keep amplitude well below the lattice spacing. */
export const displace = (s: SDF, f: (x: number, y: number, z: number) => number): SDF =>
  (x, y, z) => s(x, y, z) + f(x, y, z);

/** Central-difference gradient (not normalized). */
export function gradient(s: SDF, x: number, y: number, z: number, out: Float64Array | number[], e = 1e-3): void {
  out[0] = (s(x + e, y, z) - s(x - e, y, z)) / (2 * e);
  out[1] = (s(x, y + e, z) - s(x, y - e, z)) / (2 * e);
  out[2] = (s(x, y, z + e) - s(x, y, z - e)) / (2 * e);
}

/** Newton projection onto the zero level set. */
export function projectToSurface(s: SDF, p: Float64Array | number[], iterations = 6): void {
  const g = [0, 0, 0];
  for (let i = 0; i < iterations; i++) {
    const d = s(p[0], p[1], p[2]);
    if (Math.abs(d) < 1e-6) return;
    gradient(s, p[0], p[1], p[2], g);
    const gg = g[0] * g[0] + g[1] * g[1] + g[2] * g[2];
    if (gg < 1e-12) return;
    p[0] -= (d * g[0]) / gg;
    p[1] -= (d * g[1]) / gg;
    p[2] -= (d * g[2]) / gg;
  }
}

/** Deterministic PRNG (mulberry32) so mesh generation and tiles are reproducible. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Smooth value noise in 3D, deterministic, range about [-1, 1]. */
export function noise3(x: number, y: number, z: number): number {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  const xf = x - xi, yf = y - yi, zf = z - zi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf), w = zf * zf * (3 - 2 * zf);
  const h = (i: number, j: number, k: number) => {
    let n = Math.imul(i, 374761393) ^ Math.imul(j, 668265263) ^ Math.imul(k, 1274126177);
    n = Math.imul(n ^ (n >>> 13), 1274126177);
    return ((n ^ (n >>> 16)) >>> 0) / 2147483648 - 1;
  };
  const l = (a: number, b: number, t: number) => a + (b - a) * t;
  return l(
    l(l(h(xi, yi, zi), h(xi + 1, yi, zi), u), l(h(xi, yi + 1, zi), h(xi + 1, yi + 1, zi), u), v),
    l(l(h(xi, yi, zi + 1), h(xi + 1, yi, zi + 1), u), l(h(xi, yi + 1, zi + 1), h(xi + 1, yi + 1, zi + 1), u), v),
    w,
  );
}
