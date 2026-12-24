// What a stroke of each brush leaves behind: dabs of coat, dabs of paint, decorations. Pure: the editors call these with
// the point under the finger and put the result into the recipe.
import { DECOR } from './decorkinds';
import type { DecorKind, Finish, PaintStroke, PaintTool, Placed, StampShape, Stroke } from './recipe';
import type { ShellType } from '../physics/materials';

export type V3 = [number, number, number];
type Rand = () => number;
const unit = (v: V3): V3 => { const l = Math.hypot(...v) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
/** Two directions along a surface with this normal: across, and up. */
export function tangents(n: V3): [V3, V3] {
  const t = unit(cross(Math.abs(n[1]) > 0.95 ? [0, 0, -1] : [0, 1, 0], n));
  return [t, cross(n, t)];
}
const at = (p: V3, t: V3, a: number, b: V3 = [0, 0, 0], k = 0): V3 => [p[0] + t[0] * a + b[0] * k, p[1] + t[1] * a + b[1] * k, p[2] + t[2] * a + b[2] * k];

// --- The coat --------------------------------------------------------------------------------------------------------

export type CoatTool = 'brush' | 'spray' | 'spatula' | 'roller' | 'wipe';
export interface CoatBrush {
  tool: CoatTool; size: number; color: string;
  /** How much a stroke leaves (brush, spray). */
  amount: number;
  /** Thickness the spatula and the roller leave, x the layer's own. */
  th: number;
  /** Material, or null for the layer's own. */
  m: ShellType | null;
}
/** One moment of a coating tool at `p` (surface normal `n`; `across`: the way a roller lies, the viewer's right). */
export function coatDabs(b: CoatBrush, p: V3, n: V3, across: V3, rand: Rand): Stroke[] {
  const dab = (q: V3, r: number, amount: number, more: Partial<Stroke> = {}): Stroke => ({ x: q[0], y: q[1], z: q[2], r, color: b.color, amount, ...more, ...(b.m ? { m: b.m } : {}) });
  switch (b.tool) {
    case 'brush': return [dab(p, b.size, 0.25 + 0.75 * b.amount)];
    case 'spray': {
      // A mist: small light spots, denser in the middle.
      const [t, u] = tangents(n);
      return Array.from({ length: 5 }, () => { const a = rand() * Math.PI * 2, d = b.size * 1.25 * rand(); return dab(at(p, t, Math.cos(a) * d, u, Math.sin(a) * d), b.size * (0.35 + 0.3 * rand()), 0.1 + 0.25 * b.amount); });
    }
    case 'spatula': return [dab(p, b.size, 1, { th: b.th })];
    case 'roller': {
      // Lies across the stroke, along the surface.
      const k = across[0] * n[0] + across[1] * n[1] + across[2] * n[2], t = unit([across[0] - n[0] * k, across[1] - n[1] * k, across[2] - n[2] * k]);
      return [-1, -0.5, 0, 0.5, 1].map((s) => dab(at(p, t, s * b.size * 1.7), b.size * 0.75, 1, { th: b.th }));
    }
    case 'wipe': return [{ ...dab(p, b.size, 1, { th: 0 }), m: undefined }].map(({ m: _m, ...s }) => s);
  }
}

// --- Paint -----------------------------------------------------------------------------------------------------------

export type Symmetry = 'none' | 'x' | 'xz';
export interface PaintBrush { tool: PaintTool; size: number; color: string; a: number; f: Finish; s: StampShape; sym: Symmetry }
/** The toy's surface as made, to keep dabs on it. */
export interface Skin { positions: ArrayLike<number>; normals: ArrayLike<number> }

/** Nearest point of the surface (a vertex), or null when nothing is within `reach`. */
export function onSkin(S: Skin, p: V3, reach: number): { p: V3; n: V3 } | null {
  const P = S.positions, N = S.normals;
  let best = reach * reach, o = -1;
  for (let i = 0; i < P.length; i += 3) { const d = (P[i] - p[0]) ** 2 + (P[i + 1] - p[1]) ** 2 + (P[i + 2] - p[2]) ** 2; if (d < best) { best = d; o = i; } }
  return o < 0 ? null : { p: [P[o], P[o + 1], P[o + 2]], n: [N[o], N[o + 1], N[o + 2]] };
}

/** A run of paint: starts at `p`, follows the surface downhill, thins out and ends in a drop. */
export function drip(S: Skin, p: V3, n: V3, r: number, length: number): { p: V3; n: V3; r: number }[] {
  const out = [{ p, n, r }], step = Math.max(0.02, r * 0.3);
  let q = p, m = n, gone = 0;
  while (gone < length && out.length < 48) {
    // Downhill along the surface; on level ground it stops, over an edge it lets go.
    const d: V3 = [m[0] * m[1], m[1] * m[1] - 1, m[2] * m[1]], l = Math.hypot(...d);
    if (l < 0.12) break;
    const to = at(q, d, step / l), hit = onSkin(S, to, 0.14);
    if (!hit) break;
    // On the plane of the nearest vertex, so the run is smooth and not a path from vertex to vertex.
    const k = (to[0] - hit.p[0]) * hit.n[0] + (to[1] - hit.p[1]) * hit.n[1] + (to[2] - hit.p[2]) * hit.n[2];
    q = at(to, hit.n, -k); m = unit([m[0] + hit.n[0], m[1] + hit.n[1], m[2] + hit.n[2]]);
    if (q[1] > out[out.length - 1].p[1]) break;
    gone += step;
    out.push({ p: q, n: m, r: r * (0.62 - 0.3 * (gone / length)) });
  }
  if (out.length > 1) out[out.length - 1].r = r * 0.62;
  return out;
}

/** One moment of a paint tool; `first` = the finger just came down. */
export function paintDabs(b: PaintBrush, S: Skin, p: V3, n: V3, layer: number, first: boolean, rand: Rand): PaintStroke[] {
  const dab = (q: V3, m: V3, r: number, a = b.a): PaintStroke => ({ t: b.tool, x: q[0], y: q[1], z: q[2], nx: m[0], ny: m[1], nz: m[2], r, color: b.color, a, f: b.f, ...(b.tool === 'stamp' ? { s: b.s } : {}), layer });
  let one: PaintStroke[];
  if (b.tool === 'drip') one = first ? drip(S, p, n, b.size * 0.6, 0.35 + 0.5 * rand()).map((d) => dab(d.p, d.n, d.r)) : [];
  else if (b.tool === 'splat') one = [dab(p, n, b.size * (1 + 0.5 * rand()))];
  else one = [dab(p, n, b.size)];
  const out = [...one], sides: [number, number][] = b.sym === 'none' ? [] : b.sym === 'x' ? [[-1, 1]] : [[-1, 1], [1, -1], [-1, -1]];
  for (const [sx, sz] of sides) for (const d of one) {
    // On the seam there is nothing to mirror; where the toy is not symmetric the dab goes to the nearest place on it.
    if (Math.hypot(d.x - d.x * sx, d.z - d.z * sz) < d.r * 0.25) continue;
    const q: V3 = [d.x * sx, d.y, d.z * sz], hit = onSkin(S, q, 0.3);
    if (!hit) continue;
    const near = Math.hypot(hit.p[0] - q[0], hit.p[1] - q[1], hit.p[2] - q[2]) < 0.09;
    out.push({ ...d, ...(near ? { x: q[0], y: q[1], z: q[2] } : { x: hit.p[0], y: hit.p[1], z: hit.p[2] }), nx: d.nx * sx, ny: d.ny, nz: d.nz * sz });
  }
  return out;
}
/** How far the finger has to move before a tool leaves the next dab (x its size); 0 = it keeps going while held. */
export const DAB_SPACING: Record<PaintTool, number> = { brush: 0.22, erase: 0.22, air: 0, splat: 1.7, drip: 2.2, stamp: 2.3 };

// --- Decorations -----------------------------------------------------------------------------------------------------

export interface DecorBrush { kind: DecorKind; size: number; color: string; rot: number; attach: number; count: number; spread: number; mirror: boolean }
/** Decorations put down at a point: one, a mirrored pair, or a handful scattered around it. */
export function decorAt(b: DecorBrush, S: Skin, p: V3, n: V3, rand: Rand): Placed[] {
  const one = (q: V3, m: V3, s: number, rot: number, color = b.color): Placed => ({ kind: b.kind, x: q[0], y: q[1], z: q[2], nx: m[0], ny: m[1], nz: m[2], s, color, rot, attach: b.attach });
  const out: Placed[] = [];
  if (b.count <= 1) out.push(one(p, n, b.size, b.rot));
  else {
    const [t, u] = tangents(n), gap = DECOR[b.kind].size * b.size * 1.5;
    for (let i = 0, tries = 0; i < b.count && tries < b.count * 12; tries++) {
      const a = rand() * Math.PI * 2, d = b.spread * Math.sqrt(rand()), hit = onSkin(S, at(p, t, Math.cos(a) * d, u, Math.sin(a) * d), 0.45);
      // Not on top of each other while there is room, and not through to the far side.
      if (!hit || hit.n[0] * n[0] + hit.n[1] * n[1] + hit.n[2] * n[2] < -0.2) continue;
      if (tries < b.count * 8 && out.some((o) => Math.hypot(o.x - hit.p[0], o.y - hit.p[1], o.z - hit.p[2]) < gap)) continue;
      out.push(one(hit.p, hit.n, b.size * (0.8 + 0.4 * rand()), rand() * Math.PI * 2)); i++;
    }
  }
  if (b.mirror) for (const o of [...out]) { const m = mirrored(o, S); if (m) out.push(m); }
  return out;
}
/** Its twin on the other side of the toy, or null on the seam. */
export function mirrored(o: Placed, S: Skin): Placed | null {
  if (Math.abs(o.x) < DECOR[o.kind].size * o.s * 0.6) return null;
  const q: V3 = [-o.x, o.y, o.z], hit = onSkin(S, q, 0.35);
  if (!hit) return null;
  const near = Math.hypot(hit.p[0] - q[0], hit.p[1] - q[1], hit.p[2] - q[2]) < 0.09;
  return { ...o, x: near ? q[0] : hit.p[0], y: near ? q[1] : hit.p[1], z: near ? q[2] : hit.p[2], nx: near ? -(o.nx ?? 0) : hit.n[0], ny: near ? o.ny : hit.n[1], nz: near ? o.nz : hit.n[2], rot: -o.rot };
}
