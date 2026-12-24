// Mold specs: a preset mold plus the player's edits, or a fully custom mold (a drawn 2D outline puffed to a
// thickness, and/or merged primitives). A spec is plain data, so it can be saved, shared and sent to the build
// worker; it compiles to an SDF that goes through the one standard pipeline (geometry/build.ts), like every preset.
import { SDF, sphere, ellipsoid, roundBox, roundCylinder, torus, capsule, smoothUnion, smoothSubtract } from './sdf';
import type { Bounds } from './tetmesh';
import { getMold } from './molds';
import type { MoldEdit, MoldPart } from '../game/recipe';

export interface MoldSpec { mold: string; edit: MoldEdit }

/** Largest half-extent a mold may have (keeps it on the mat, in frame and in the tet budget). */
export const MOLD_MAX = { half: 1.45, height: 2.7 } as const;

function partSDF(p: MoldPart): SDF {
  switch (p.shape) {
    case 'sphere': return sphere(p.x, p.y, p.z, p.a);
    case 'ellipsoid': return ellipsoid(p.x, p.y, p.z, p.a, p.b, p.c);
    case 'box': return roundBox(p.x, p.y, p.z, p.a, p.b, p.c, Math.min(p.a, p.b, p.c) * 0.35);
    case 'cylinder': return roundCylinder(p.x, p.y, p.z, p.a, p.b, Math.min(p.a, p.b) * 0.3);
    case 'capsule': return capsule(p.x, p.y - p.b, p.z, p.x, p.y + p.b, p.z, p.a);
    case 'torus': return torus(p.x, p.y, p.z, p.a, Math.min(p.b, p.a * 0.9));
  }
}
function partBounds(p: MoldPart): Bounds {
  const r = p.shape === 'torus' ? p.a + p.b : p.shape === 'capsule' ? p.a : Math.max(p.a, p.c);
  const hy = p.shape === 'capsule' ? p.a + p.b : p.shape === 'torus' ? p.b : p.shape === 'cylinder' ? p.b : p.shape === 'sphere' ? p.a : p.b;
  return { min: [p.x - r, p.y - hy, p.z - r], max: [p.x + r, p.y + hy, p.z + r] };
}

/** Signed distance to a closed polygon (x, y pairs). Negative inside. */
export function polygonSDF(pts: readonly number[]): (x: number, y: number) => number {
  const n = pts.length / 2;
  return (px, py) => {
    let d = Infinity, s = 1;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const ax = pts[j * 2], ay = pts[j * 2 + 1], bx = pts[i * 2], by = pts[i * 2 + 1];
      const ex = bx - ax, ey = by - ay, wx = px - ax, wy = py - ay;
      const t = Math.max(0, Math.min(1, (wx * ex + wy * ey) / (ex * ex + ey * ey || 1)));
      const qx = wx - ex * t, qy = wy - ey * t;
      d = Math.min(d, qx * qx + qy * qy);
      const c1 = py >= ay, c2 = py < by, c3 = ex * wy > ey * wx;
      if ((c1 && c2 && c3) || (!c1 && !c2 && !c3)) s = -s;
    }
    return s * Math.sqrt(d);
  };
}

/**
 * Puffy extrusion of a 2D SDF in the XY plane (z = depth toward the viewer): the outline in XY, |z| <= half, with
 * every edge rounded by `round` (eaten out of the outline and the depth, so the result stays inside both).
 */
export function puff(d2: (x: number, y: number) => number, half: number, round: number): SDF {
  const r = Math.min(round, half * 0.98);
  return (x, y, z) => {
    const a = d2(x, y) + r, b = Math.abs(z) - (half - r);
    return Math.hypot(Math.max(a, 0), Math.max(b, 0)) + Math.min(Math.max(a, b), 0) - r;
  };
}

/** Problems with a drawn outline, or null. Self-crossing outlines would turn the inside test inside out. */
export function outlineProblem(pts: readonly number[]): string | null {
  const n = pts.length / 2;
  if (n < 3) return '轮廓至少需要 3 个点';
  let area = 0;
  for (let i = 0, j = n - 1; i < n; j = i++) area += pts[j * 2] * pts[i * 2 + 1] - pts[i * 2] * pts[j * 2 + 1];
  if (Math.abs(area) / 2 < 0.12) return '轮廓围出的面积太小';
  const cross = (ax: number, ay: number, bx: number, by: number, cx: number, cy: number) => (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  for (let i = 0; i < n; i++) {
    const a = i, b = (i + 1) % n;
    for (let j = i + 2; j < n; j++) {
      const c = j, d = (j + 1) % n;
      if (d === a) continue;
      const [ax, ay, bx, by] = [pts[a * 2], pts[a * 2 + 1], pts[b * 2], pts[b * 2 + 1]];
      const [cx, cy, dx, dy] = [pts[c * 2], pts[c * 2 + 1], pts[d * 2], pts[d * 2 + 1]];
      const d1 = cross(cx, cy, dx, dy, ax, ay), d2 = cross(cx, cy, dx, dy, bx, by), d3 = cross(ax, ay, bx, by, cx, cy), d4 = cross(ax, ay, bx, by, dx, dy);
      if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return '轮廓线自相交了，请重新画一条不交叉的闭合线';
    }
  }
  return null;
}

/** Simplifies a freehand stroke to at most `max` points (uniform resampling by arc length). */
export function resampleOutline(pts: readonly number[], max = 48): number[] {
  const n = pts.length / 2;
  if (n <= 2) return [...pts];
  const cum = [0];
  for (let i = 1; i <= n; i++) {
    const a = (i - 1) % n, b = i % n;
    cum.push(cum[i - 1] + Math.hypot(pts[b * 2] - pts[a * 2], pts[b * 2 + 1] - pts[a * 2 + 1]));
  }
  const total = cum[n], m = Math.min(max, Math.max(8, Math.round(total / 0.06)));
  const out: number[] = [];
  let k = 0;
  for (let s = 0; s < m; s++) {
    const t = (s / m) * total;
    while (k < n - 1 && cum[k + 1] < t) k++;
    const a = k % n, b = (k + 1) % n, f = (t - cum[k]) / Math.max(1e-9, cum[k + 1] - cum[k]);
    out.push(pts[a * 2] + (pts[b * 2] - pts[a * 2]) * f, pts[a * 2 + 1] + (pts[b * 2 + 1] - pts[a * 2 + 1]) * f);
  }
  return out;
}

/** Cheap 7-tap blur of an SDF: rounds sharp edges and creases by about `r`. */
function blur(s: SDF, r: number): SDF {
  if (r <= 1e-4) return s;
  return (x, y, z) => (2 * s(x, y, z) + s(x + r, y, z) + s(x - r, y, z) + s(x, y + r, z) + s(x, y - r, z) + s(x, y, z + r) + s(x, y, z - r)) / 8;
}

/** Smallest SDF value sampled on one face of the box (axis 0..2, side 0 = min, 1 = max). */
export function faceMin(sdf: SDF, b: Bounds, axis: number, side: number, n = 14): number {
  const u = (axis + 1) % 3, v = (axis + 2) % 3, p = [0, 0, 0];
  p[axis] = side ? b.max[axis] : b.min[axis];
  let m = Infinity;
  for (let i = 0; i <= n; i++) for (let j = 0; j <= n; j++) {
    p[u] = b.min[u] + ((b.max[u] - b.min[u]) * i) / n;
    p[v] = b.min[v] + ((b.max[v] - b.min[v]) * j) / n;
    m = Math.min(m, sdf(p[0], p[1], p[2]));
  }
  return m;
}

/**
 * Grows each face of the box until the shape no longer reaches it (the mesher clips at the bounds: a face the shape
 * crosses would cut the toy open). Faces stop at the mold limits; `clipped` says one of them still cuts the shape.
 */
export function fitBounds(sdf: SDF, b: Bounds, step = 0.05): { bounds: Bounds; clipped: boolean } {
  const out: Bounds = { min: [...b.min], max: [...b.max] } as Bounds;
  const lo = [-MOLD_MAX.half, -0.5, -MOLD_MAX.half];
  let clipped = false;
  for (let axis = 0; axis < 3; axis++) for (let side = 0; side < 2; side++) {
    for (let guard = 0; guard < 60 && faceMin(sdf, out, axis, side) < -0.005; guard++) {
      if (side) {
        const hi = axis === 1 ? out.min[1] + MOLD_MAX.height : MOLD_MAX.half;
        if (out.max[axis] >= hi) { clipped = true; break; }
        out.max[axis] = Math.min(hi, out.max[axis] + step);
      } else {
        if (out.min[axis] <= lo[axis]) { clipped = true; break; }
        out.min[axis] = Math.max(lo[axis], out.min[axis] - step);
      }
    }
  }
  return { bounds: out, clipped };
}

/** Pulls the faces of the box in to a shape that was cut down (the fill level and the camera go by the box). */
function tighten(sdf: SDF, b: Bounds, step = 0.04, n = 28): Bounds {
  const out: Bounds = { min: [...b.min], max: [...b.max] } as Bounds;
  for (let axis = 0; axis < 3; axis++) for (let side = 0; side < 2; side++) {
    // A sample speaks for half a cell around it.
    const u = (axis + 1) % 3, v = (axis + 2) % 3, cell = 0.5 * Math.hypot(out.max[u] - out.min[u], out.max[v] - out.min[v]) / n;
    for (let guard = 0; guard < 60 && out.max[axis] - out.min[axis] > 0.4 && faceMin(sdf, out, axis, side, n) > step + cell; guard++) {
      if (side) out.max[axis] -= step; else out.min[axis] += step;
    }
  }
  return out;
}

/** SDF of an axis-aligned box. */
function boxSDF(b: Bounds): SDF {
  const c = [0, 1, 2].map((i) => (b.min[i] + b.max[i]) / 2), h = [0, 1, 2].map((i) => (b.max[i] - b.min[i]) / 2);
  return (x, y, z) => {
    const qx = Math.abs(x - c[0]) - h[0], qy = Math.abs(y - c[1]) - h[1], qz = Math.abs(z - c[2]) - h[2];
    return Math.hypot(Math.max(qx, 0), Math.max(qy, 0), Math.max(qz, 0)) + Math.min(Math.max(qx, qy, qz), 0);
  };
}

export interface CompiledMold { sdf: SDF; bounds: Bounds; targetNodes: number; problem: string | null }

/** Compiles a spec. Preset molds without edits return exactly the preset SDF and bounds. */
export function compileMold(spec: MoldSpec): CompiledMold {
  const e = spec.edit;
  let sdf: SDF, b: Bounds, nodes: number;
  let problem: string | null = null;
  if (spec.mold === 'custom') {
    const hasOutline = e.outline.length >= 6;
    if (hasOutline) problem = outlineProblem(e.outline);
    if (hasOutline && !problem) {
      // Outline in -1..1, scaled to a toy about 2 units tall, standing on its lowest point.
      const P = e.outline.map((v) => v * 1.05);
      let minY = Infinity, maxX = 0, maxY = -Infinity;
      for (let i = 0; i < P.length; i += 2) { minY = Math.min(minY, P[i + 1]); maxY = Math.max(maxY, P[i + 1]); maxX = Math.max(maxX, Math.abs(P[i])); }
      for (let i = 1; i < P.length; i += 2) P[i] -= minY;
      const half = 0.16 + 0.34 * e.depth, round = Math.min(half * 0.95, 0.12 + 0.2 * e.depth);
      const d2 = polygonSDF(P);
      sdf = puff(d2, half, round);
      b = { min: [-maxX - 0.05, -0.02, -half - 0.05], max: [maxX + 0.05, maxY - minY + 0.05, half + 0.05] };
    } else {
      sdf = () => 1e3;
      b = { min: [0, 0, 0], max: [0, 0, 0] };
    }
    nodes = 620;
  } else {
    const m = getMold(spec.mold);
    sdf = m.sdf; b = { min: [...m.bounds.min], max: [...m.bounds.max] } as Bounds; nodes = m.build?.targetNodes ?? 520;
  }
  for (const p of e.parts) {
    const ps = partSDF(p), pb = partBounds(p);
    if (p.op === 'add') {
      const base = sdf;
      sdf = smoothUnion(Math.max(0.01, p.k), base, ps);
      for (let i = 0; i < 3; i++) { b.min[i] = Math.min(b.min[i], pb.min[i]); b.max[i] = Math.max(b.max[i], pb.max[i]); }
    } else {
      const base = sdf;
      sdf = smoothSubtract(Math.max(0.01, p.k), base, ps);
    }
  }
  if (spec.mold === 'custom' && !(e.outline.length >= 6 && !problem) && !e.parts.some((p) => p.op === 'add')) problem = problem ?? '自定义模具需要一条轮廓或至少一个添加的形状';
  // Bumps and dents (mirrored across x = 0 when symmetric).
  const bumps = e.sym ? [...e.bumps, ...e.bumps.filter((q) => Math.abs(q.x) > 0.03).map((q) => ({ ...q, x: -q.x }))] : e.bumps;
  if (bumps.length) {
    const base = sdf;
    sdf = (x, y, z) => {
      let d = base(x, y, z);
      for (const q of bumps) {
        const r2 = ((x - q.x) ** 2 + (y - q.y) ** 2 + (z - q.z) ** 2) / (q.r * q.r);
        if (r2 < 9) d -= q.h * Math.exp(-r2);
      }
      return d;
    };
    for (const q of bumps) if (q.h > 0) for (let i = 0; i < 3; i++) { const c = [q.x, q.y, q.z][i]; b.min[i] = Math.min(b.min[i], c - q.h - 0.05); b.max[i] = Math.max(b.max[i], c + q.h + 0.05); }
  }
  // Stretch about the base centre (x = z = 0, standing on y = 0); the distance bound uses the smallest factor.
  if (e.sx !== 1 || e.sy !== 1 || e.sz !== 1) {
    const base = sdf, k = Math.min(e.sx, e.sy, e.sz);
    sdf = (x, y, z) => base(x / e.sx, y / e.sy, z / e.sz) * k;
    b = { min: [b.min[0] * e.sx, b.min[1] * e.sy, b.min[2] * e.sz], max: [b.max[0] * e.sx, b.max[1] * e.sy, b.max[2] * e.sz] };
  }
  if (e.round > 0) {
    sdf = blur(sdf, e.round * 0.16);
    for (let i = 0; i < 3; i++) { b.min[i] -= 0.05; b.max[i] += 0.05; }
  }
  // Knife: flat cuts, in the shape as it stands on the mat.
  if (e.cuts.length) {
    const base = sdf, C = e.cuts;
    sdf = (x, y, z) => { let d = base(x, y, z); for (const c of C) d = Math.max(d, x * c.nx + y * c.ny + z * c.nz - c.d); return d; };
    b = tighten(sdf, b);
  }
  // Pour level: an under-filled mold makes a toy cut flat at the level the mix reached.
  if (e.fill < 0.999) {
    const base = sdf, top = b.min[1] + (b.max[1] - b.min[1]) * e.fill;
    sdf = (x, y, z) => Math.max(base(x, y, z), y - top);
    b.max[1] = top + 0.02;
  }
  // Keep the toy on the mat and inside the tet budget.
  for (let i = 0; i < 3; i += 2) { b.min[i] = Math.max(b.min[i], -MOLD_MAX.half); b.max[i] = Math.min(b.max[i], MOLD_MAX.half); }
  b.max[1] = Math.min(b.max[1], b.min[1] + MOLD_MAX.height);
  // Edited and drawn molds: the bounds above are estimates. Fit them to the shape so it is never cut open, and where
  // the limits still cut it, close the cut flat (intersect with the box) so the toy stays a closed solid.
  if (spec.mold === 'custom' || isEdited(spec)) {
    const fit = fitBounds(sdf, b);
    b = fit.bounds;
    if (fit.clipped) {
      const base = sdf, inner: Bounds = { min: [b.min[0] + 0.03, b.min[1] + 0.03, b.min[2] + 0.03], max: [b.max[0] - 0.03, b.max[1] - 0.03, b.max[2] - 0.03] };
      const box = boxSDF(inner);
      sdf = (x, y, z) => Math.max(base(x, y, z), box(x, y, z));
    }
  }
  if (!problem) {
    const vol = (b.max[0] - b.min[0]) * (b.max[1] - b.min[1]) * (b.max[2] - b.min[2]);
    if (!(vol > 0.05)) problem = '模具太小或是空的';
  }
  return { sdf, bounds: b, targetNodes: isEdited(spec) ? Math.max(nodes, 600) : nodes, problem };
}

/** Whether a preset spec carries edits (an unedited preset compiles to exactly the preset). */
function isEdited(spec: MoldSpec): boolean {
  const e = spec.edit;
  return !!(e.parts.length || e.bumps.length || e.cuts.length || e.sx !== 1 || e.sy !== 1 || e.sz !== 1 || e.round > 0 || e.fill < 0.999);
}

/** Cache key of a spec (preset molds without edits keep their plain id). */
export function moldKey(spec: MoldSpec): string {
  const e = spec.edit;
  if (spec.mold !== 'custom' && !isEdited(spec)) return spec.mold;
  const s = JSON.stringify({ m: spec.mold, sx: e.sx, sy: e.sy, sz: e.sz, r: e.round, d: e.depth, p: e.parts, b: e.bumps, c: e.cuts, o: spec.mold === 'custom' ? e.outline : [], s: e.sym, f: e.fill });
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return `${spec.mold}~${(h >>> 0).toString(36)}`;
}
