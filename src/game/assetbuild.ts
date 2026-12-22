// Mold asset requests and the build itself (shared by the build worker and the inline fallback).
// An asset is the mold geometry (preset or edited / custom spec) plus one shell fracture network per shell layer;
// the materials are not part of it, so material edits never rebuild geometry.
import type { BodyAsset } from '../geometry/build';
import { buildBody } from '../geometry/build';
import { compileMold, moldKey, type MoldSpec } from '../geometry/moldspec';
import { TILE_SIZES, resolveShell } from '../physics/materials';
import type { Recipe } from './recipe';

export interface AssetReq {
  spec: MoldSpec;
  /** TILE_SIZES index per shell layer (innermost first); at least one entry. */
  layers: number[];
  /** Finer tet mesh (fillings need room for sacs and their walls). */
  fine: boolean;
}

/** Tet budget multiplier of a fine mesh (measured cost: see PERFORMANCE.md). */
export const FINE_NODES = 1.45;

export function assetRequest(r: Recipe): AssetReq {
  const layers = r.shells.length ? r.shells.map((s) => resolveShell(s.type, s.sliders).tile) : [2];
  return { spec: { mold: r.mold, edit: r.moldEdit }, layers, fine: r.fillings.length > 0 || r.regions.some((g) => g.shape === 'sphere') };
}

export function assetKey(q: AssetReq): string {
  const plain = q.layers.length === 1 && q.layers[0] === 2 && !q.fine;
  return moldKey(q.spec) + (plain ? '' : `|${q.layers.join('.')}${q.fine ? 'f' : ''}`);
}

/** Problems that make a built mesh unusable for simulation, or null. */
export function meshProblem(a: BodyAsset): string | null {
  const t = a.tet, nT = t.tets.length / 4, n = t.nodes.length / 3;
  if (n < 30 || nT < 40) return '形状太小或太细，生成不了可以捏的软体网格';
  for (let i = 0; i < t.nodes.length; i++) if (!Number.isFinite(t.nodes[i])) return '网格坐标无效';
  let vol = 0;
  for (let k = 0; k < nT; k++) {
    const o = k * 4, p = t.nodes, T = t.tets;
    const a0 = T[o] * 3, a1 = T[o + 1] * 3, a2 = T[o + 2] * 3, a3 = T[o + 3] * 3;
    const ux = p[a1] - p[a0], uy = p[a1 + 1] - p[a0 + 1], uz = p[a1 + 2] - p[a0 + 2];
    const vx = p[a2] - p[a0], vy = p[a2 + 1] - p[a0 + 1], vz = p[a2 + 2] - p[a0 + 2];
    const wx = p[a3] - p[a0], wy = p[a3 + 1] - p[a0 + 1], wz = p[a3 + 2] - p[a0 + 2];
    const v = (ux * (vy * wz - vz * wy) - uy * (vx * wz - vz * wx) + uz * (vx * wy - vy * wx)) / 6;
    if (!(v > 0)) return '网格里有翻转的四面体';
    vol += v;
  }
  if (vol < 0.05) return '体积太小';
  for (let e = 0; e < t.edgeOpposite.length; e++) if (t.edgeOpposite[e] < 0) return '表面没有闭合（可能有自相交或太薄的部分）';
  if (!a.surface.indices.length) return '没有生成可见表面';
  // The visible surface must be closed too (a shape that reaches past its bounds is cut open there).
  const I = a.surface.indices, open = new Map<number, number>(), nv = a.surface.positions.length / 3;
  for (let k = 0; k < I.length; k += 3) for (let j = 0; j < 3; j++) {
    const u = I[k + j], v = I[k + (j + 1) % 3], key = Math.min(u, v) * nv + Math.max(u, v);
    open.set(key, (open.get(key) ?? 0) + (u < v ? 1 : -1));
  }
  let holes = 0;
  for (const c of open.values()) if (c !== 0) holes++;
  if (holes > 0) return '可见表面没有闭合（形状超出了模具范围）';
  return null;
}

export function buildAsset(key: string, q: AssetReq): BodyAsset {
  const m = compileMold(q.spec);
  if (m.problem) throw new Error(m.problem);
  const nodes = Math.round(m.targetNodes * (q.fine ? FINE_NODES : 1));
  const asset = buildBody(key, m.sdf, m.bounds, {
    targetNodes: nodes, tileSize: TILE_SIZES[q.layers[0]] ?? 0.15, seed: 7,
    layers: q.layers.slice(1).map((s, i) => ({ size: TILE_SIZES[s] ?? 0.15, seed: 7 + (i + 1) * 101 })),
  });
  const bad = meshProblem(asset);
  if (bad) throw new Error(bad);
  return asset;
}

