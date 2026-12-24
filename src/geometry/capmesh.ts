// Triangulates the cross-section a cut leaves behind: outline loops (with holes) -> clipped to the part the blade has
// reached -> well-shaped triangles with interior points, so that the cut face bends with the tets it is embedded in.
// Everything is 2D (coordinates in the blade's plane); cut.ts turns the points back into 3D.
import earcut from 'three/src/extras/lib/earcut.js';

export interface CapPoint {
  u: number; v: number;
  /** Index of the outline point this is (-1: made here). */
  loop: number;
  /** For a point where the cut stops on the outline: the outline segment (its first point) it lies on, else -1. */
  tip: number;
  /** On the edge where the cut stops inside the body (both faces of the cut meet there). */
  front: boolean;
}
export interface CapMesh { points: CapPoint[]; tris: number[] }

/** Region of the plane the blade has cut: u0 <= u <= u1, v <= v1. */
export interface CutRegion { u0: number; u1: number; v1: number }

/**
 * `loops`: closed outlines as lists of indices into the outline points `P` (u, v pairs). `cell`: size of the interior
 * triangles. Winding of the result: counter-clockwise in (u, v).
 */
export function capMesh(P: ArrayLike<number>, loops: number[][], region: CutRegion, cell: number): CapMesh {
  const points: CapPoint[] = [], of = new Map<number, number>();
  const tris: number[] = [];
  // Outer outlines and their holes, by containment depth.
  const area = loops.map((l) => { let a = 0; for (let i = 0; i < l.length; i++) { const p = l[i] * 2, q = l[(i + 1) % l.length] * 2; a += P[p] * P[q + 1] - P[q] * P[p + 1]; } return a / 2; });
  const inside = (u: number, v: number, l: number[]) => {
    let c = false;
    for (let i = 0, j = l.length - 1; i < l.length; j = i++) {
      const a = l[i] * 2, b = l[j] * 2;
      if (P[a + 1] > v !== P[b + 1] > v && u < ((P[b] - P[a]) * (v - P[a + 1])) / (P[b + 1] - P[a + 1]) + P[a]) c = !c;
    }
    return c;
  };
  const inOf = loops.map((l, i) => loops.map((m, j) => i !== j && Math.abs(area[j]) > Math.abs(area[i]) && inside(P[l[0] * 2], P[l[0] * 2 + 1], m)));
  const depth = inOf.map((r) => r.filter(Boolean).length);
  const seg = new Set<number>(), KEY = 1 << 20;
  const segKey = (a: number, b: number) => Math.min(a, b) * KEY + Math.max(a, b);
  for (const l of loops) for (let i = 0; i < l.length; i++) seg.add(segKey(l[i], l[(i + 1) % l.length]));
  const at = (i: number) => { let k = of.get(i); if (k === undefined) { k = points.length; of.set(i, k); points.push({ u: P[i * 2], v: P[i * 2 + 1], loop: i, tip: -1, front: false }); } return k; };
  loops.forEach((l, i) => {
    if (depth[i] % 2 || l.length < 3 || Math.abs(area[i]) < 1e-7) return;
    const holes = loops.filter((_, j) => depth[j] === depth[i] + 1 && inOf[j][i] && Math.abs(area[j]) > 1e-7);
    const ids = [...l], start: number[] = [];
    for (const h of holes) { start.push(ids.length); ids.push(...h); }
    const flat: number[] = [];
    for (const k of ids) flat.push(P[k * 2], P[k * 2 + 1]);
    for (const k of earcut(flat, start.length ? start : undefined, 2)) tris.push(at(ids[k]));
  });
  let T = orient(points, tris);
  // Clip to the region, one straight line at a time.
  const inf = 1e6;
  for (const [nu, nv, off] of [[1, 0, region.u0], [-1, 0, -region.u1], [0, -1, -region.v1]] as const) {
    if (off < -inf) continue;
    const d = points.map((p) => p.u * nu + p.v * nv - off);
    if (d.every((x) => x >= 0)) continue;
    const cache = new Map<number, number>(), out: number[] = [];
    const cross = (a: number, b: number): number => {
      const key = segKey(a, b);
      let k = cache.get(key);
      if (k === undefined) {
        const s = d[a] / (d[a] - d[b]), A = points[a], B = points[b];
        const onLoop = A.loop >= 0 && B.loop >= 0 && seg.has(segKey(A.loop, B.loop));
        k = points.length;
        cache.set(key, k);
        points.push({ u: A.u + (B.u - A.u) * s, v: A.v + (B.v - A.v) * s, loop: -1, tip: onLoop ? (d[a] >= 0 ? A.loop : B.loop) * KEY + (d[a] >= 0 ? B.loop : A.loop) : -1, front: true });
      }
      return k;
    };
    for (let t = 0; t < T.length; t += 3) {
      const poly: number[] = [];
      for (let k = 0; k < 3; k++) {
        const a = T[t + k], b = T[t + ((k + 1) % 3)];
        if (d[a] >= 0) poly.push(a);
        if (d[a] >= 0 !== d[b] >= 0) poly.push(cross(a, b));
      }
      for (let k = 2; k < poly.length; k++) out.push(poly[0], poly[k - 1], poly[k]);
    }
    T = out;
  }
  return refine(points, T, cell);
}

export const tipSegment = (tip: number): [number, number] => [Math.floor(tip / (1 << 20)), tip % (1 << 20)];

const cr = (a: CapPoint, b: CapPoint, c: CapPoint) => (b.u - a.u) * (c.v - a.v) - (b.v - a.v) * (c.u - a.u);

function orient(P: CapPoint[], T: number[]): number[] {
  const out: number[] = [];
  for (let t = 0; t < T.length; t += 3) {
    const s = cr(P[T[t]], P[T[t + 1]], P[T[t + 2]]);
    if (s > 0) out.push(T[t], T[t + 1], T[t + 2]);
    else if (s < 0) out.push(T[t], T[t + 2], T[t + 1]);
    // A flat ear still links its neighbours (they share its edges): keep it, the flips repair it.
    else out.push(T[t], T[t + 1], T[t + 2]);
  }
  return out;
}

/** Splits long inner borders, adds interior points on a grid and flips edges until the triangulation is Delaunay. */
function refine(P: CapPoint[], tri: number[], cell: number): CapMesh {
  const T = tri.slice(), N: number[] = new Array(T.length).fill(-1), KEY = 1 << 20;
  const link = () => {
    const m = new Map<number, number>();
    N.length = T.length; N.fill(-1);
    for (let i = 0; i < T.length; i++) {
      const a = T[i], b = T[i - (i % 3) + ((i + 1) % 3)], o = m.get(b * KEY + a);
      if (o !== undefined) { N[i] = o; N[o] = i; } else m.set(a * KEY + b, i);
    }
  };
  link();
  const nx = (i: number) => i - (i % 3) + ((i + 1) % 3), pv = (i: number) => i - (i % 3) + ((i + 2) % 3);
  // Borders inside the body (where the cut stops) are long: give them points too.
  for (let pass = 0; pass < 8; pass++) {
    let any = false;
    const len = T.length;
    for (let i = 0; i < len; i++) {
      if (N[i] >= 0) continue;
      const a = P[T[i]], b = P[T[nx(i)]];
      if (!a.front || !b.front || Math.hypot(a.u - b.u, a.v - b.v) < cell * 1.5) continue;
      const m = P.length, c = T[pv(i)], bi = T[nx(i)];
      P.push({ u: (a.u + b.u) / 2, v: (a.v + b.v) / 2, loop: -1, tip: -1, front: true });
      T[nx(i)] = m;
      T.push(m, bi, c);
      any = true;
    }
    if (!any) break;
    link();
  }
  let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
  for (const i of T) { const p = P[i]; u0 = Math.min(u0, p.u); u1 = Math.max(u1, p.u); v0 = Math.min(v0, p.v); v1 = Math.max(v1, p.v); }
  const border = [...new Set(T)];
  let hint = 0;
  const legal = (stack: number[]) => {
    let guard = 0;
    while (stack.length && guard++ < 4000) {
      const i = stack.pop()!, o = N[i];
      if (o < 0) continue;
      const a = T[i], b = T[nx(i)], c = T[pv(i)], d = T[pv(o)];
      if (!shouldFlip(P[a], P[b], P[c], P[d])) continue;
      // Edge a-b between (a, b, c) and (b, a, d) becomes c-d.
      const ti = i - (i % 3), to = o - (o % 3), nbc = N[nx(i)], nca = N[pv(i)], nad = N[nx(o)], ndb = N[pv(o)];
      T[ti] = c; T[ti + 1] = d; T[ti + 2] = b; T[to] = d; T[to + 1] = c; T[to + 2] = a;
      const set = (e: number, q: number) => { N[e] = q; if (q >= 0) N[q] = e; };
      set(ti, to); set(ti + 1, ndb); set(ti + 2, nbc); set(to + 1, nca); set(to + 2, nad);
      stack.push(ti + 1, ti + 2, to + 1, to + 2);
    }
  };
  const all = () => { const s: number[] = []; for (let i = 0; i < T.length; i++) if (N[i] > i) s.push(i); return s; };
  legal(all());
  for (let r = 0, v = v0 + cell * 0.5; v < v1; v += cell * 0.866, r++) for (let u = u0 + (r % 2 ? cell * 0.75 : cell * 0.25); u < u1; u += cell) {
    let near = false;
    for (const k of border) if (Math.abs(P[k].u - u) < cell * 0.5 && Math.hypot(P[k].u - u, P[k].v - v) < cell * 0.5) { near = true; break; }
    if (near) continue;
    const p: CapPoint = { u, v, loop: -1, tip: -1, front: false };
    let t = -1;
    const nt = T.length / 3;
    for (let q = 0; q < nt; q++) {
      const k = ((hint + q) % nt) * 3;
      if (cr(P[T[k]], P[T[k + 1]], p) > 1e-9 && cr(P[T[k + 1]], P[T[k + 2]], p) > 1e-9 && cr(P[T[k + 2]], P[T[k]], p) > 1e-9) { t = k; break; }
    }
    if (t < 0) continue;
    hint = t / 3;
    const m = P.length, a = T[t], b = T[t + 1], c = T[t + 2], nbc = N[t + 1], nca = N[t + 2], n = T.length;
    P.push(p);
    T[t + 2] = m;
    T.push(b, c, m, c, a, m); N.push(-1, -1, -1, -1, -1, -1);
    const set = (e: number, q: number) => { N[e] = q; if (q >= 0) N[q] = e; };
    set(n, nbc); set(n + 3, nca); set(t + 1, n + 2); set(n + 1, n + 5); set(n + 4, t + 2);
    legal([t, n, n + 3]);
  }
  for (let k = 0; k < 3; k++) legal(all());
  const out: number[] = [];
  for (let t = 0; t < T.length; t += 3) if (cr(P[T[t]], P[T[t + 1]], P[T[t + 2]]) > 1e-10) out.push(T[t], T[t + 1], T[t + 2]);
  return { points: P, tris: out };
}

/** Is d inside the circle through a, b, c (counter-clockwise), with both new triangles the right way round? */
function shouldFlip(a: CapPoint, b: CapPoint, c: CapPoint, d: CapPoint): boolean {
  if (cr(c, d, b) <= 1e-12 || cr(d, c, a) <= 1e-12) return false;
  const ax = a.u - d.u, ay = a.v - d.v, bx = b.u - d.u, by = b.v - d.v, cx = c.u - d.u, cy = c.v - d.v;
  const det = (ax * ax + ay * ay) * (bx * cy - cx * by) - (bx * bx + by * by) * (ax * cy - cx * ay) + (cx * cx + cy * cy) * (ax * by - bx * ay);
  return det > 1e-12 || cr(a, b, c) <= 1e-12 || cr(b, a, d) <= 1e-12;
}
