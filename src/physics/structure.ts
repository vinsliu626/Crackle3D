// The toy's internal structure, shared by the structure editor, the cross-section preview and the solver: which
// material every tet is made of (base core, blends, soft bands, regions), and which tets form each filling sac and
// its wall. Everything is decided per tet from the recipe and the rest-space tet mesh, so the editor and the
// physics never disagree.
import type { BodyAsset } from '../geometry/build';
import type { Recipe, Capsule, CoreRegion } from '../game/recipe';
import type { Bounds } from '../geometry/tetmesh';
import { cured, resolveCore, resolveFilling, FILLINGS, type ResolvedFiller, type ResolvedFilling, type FillingType } from './materials';

/** One fluid compartment: a filling sac (or a fluid core / region). */
export interface Compartment {
  /** Recipe capsule index, or -1 for a fluid core or region. */
  capsule: number;
  /** Inner (double-layer) part of a capsule. */
  inner: boolean;
  fill: ResolvedFilling;
  color: string;
  /** Tets that hold this compartment's fluid. */
  tets: number[];
  /** Material index of its fluid tets. */
  mat: number;
}

export interface CoreStructure {
  mats: ResolvedFiller[];
  tetMat: Uint8Array;
  /** Compartment per tet (-1 = solid). */
  comp: Int16Array;
  /** 1 = a sac wall tet (its material is the wall material). */
  wall: Uint8Array;
  comps: Compartment[];
  /** Things the player should know (a sac too small to hold, a fluid core given a skin...). */
  notes: string[];
}

function centroid(a: BodyAsset, t: number, out: number[]): void {
  const T = a.tet.tets, N = a.tet.nodes;
  out[0] = out[1] = out[2] = 0;
  for (let k = 0; k < 4; k++) { const o = T[t * 4 + k] * 3; out[0] += N[o] / 4; out[1] += N[o + 1] / 4; out[2] += N[o + 2] / 4; }
}

/**
 * Whether a rest-space point (depth = distance below the surface) lies in a core region. Used per tet by the
 * solver's structure and per surface vertex by the view, so both agree on where a region is.
 */
export function inRegion(g: CoreRegion, x: number, y: number, z: number, depth: number, B: Bounds): boolean {
  const H = B.max[1] - B.min[1], W = B.max[0] - B.min[0];
  switch (g.shape) {
    case 'band': return depth < g.size;
    case 'sphere': return Math.hypot(x - g.x, y - g.y, z - g.z) < g.size;
    case 'top': return y > B.min[1] + H * (1 - g.size);
    case 'bottom': return y < B.min[1] + H * g.size;
    case 'left': return x < B.min[0] + W * g.size;
    case 'right': return x > B.max[0] - W * g.size;
  }
  return false;
}

/** Fluid tet material for a filling: almost no shear stiffness, bulk set by the fluid (liquid stiff, gas soft). */
export function fluidMaterial(core: ResolvedFiller, f: ResolvedFilling): ResolvedFiller {
  const mu = Math.max(60, core.mu * 0.06);
  const thick = Math.min(1, f.yieldP * 3 + (1 - f.base.flow) * 0.5);
  return {
    ...core,
    type: core.type,
    mu: mu * (1 + 2.5 * thick),
    lambda: mu * (f.gas ? 1.4 : 70 * Math.max(0.35, f.fill)),
    gamma: 1,
    damping: 2 + 6 * (1 - f.base.flow),
    creep: 2 + 6 * f.base.flow, relax: 0.92, recover: 1.2, plastic: 0, yieldStrain: 9,
    friction: core.friction, stick: Math.max(core.stick, f.stick), density: f.density,
    tensile: 0.15, porosity: 0,
    fluid: f.gas ? 'gas' : 'liquid',
    translucency: f.translucency, roughness: 0.08, sheen: 0, clearcoat: 1,
  };
}

/** A sac wall: the surrounding core, stiffened and strengthened by the wall slider. */
function wallMaterial(core: ResolvedFiller, f: ResolvedFilling): ResolvedFiller {
  const mu = core.mu * f.wallMu * (core.fluid ? 0 : 1) + (core.fluid ? 2600 * f.wallMu * 0.5 : 0);
  return { ...core, mu, lambda: mu * Math.max(4, core.lambda / Math.max(1, core.mu)), gamma: 1, tensile: core.tensile * f.wallMu, fluid: null, porosity: 0, creep: core.creep * 0.5 };
}

/** Shear modulus and tensile strength of the elastic skin that holds a fluid core. */
export const SKIN_MU = 2200, SKIN_TENSILE = 1.8;

/** The skin a fluid core needs to hold together (a thin elastic membrane). */
function skinMaterial(core: ResolvedFiller): ResolvedFiller {
  return { ...core, mu: SKIN_MU, lambda: SKIN_MU * 12, gamma: 1, damping: 2, creep: 0.1, relax: 0.08, recover: 5, plastic: 0, yieldStrain: 9, tensile: SKIN_TENSILE, fluid: null, porosity: 0, density: 1.05 };
}

const coreFillingFor = (r: ResolvedFiller): FillingType => (r.fluid === 'gas' ? 'airpocket' : 'clearliquid');

export function buildStructure(a: BodyAsset, r: Recipe): CoreStructure {
  const nT = a.tet.tets.length / 4, nbr = a.tetNbr, depth = a.tetDepth;
  const beads = r.decor.beads;
  const mats: ResolvedFiller[] = [cured(resolveCore(r.filler.type, r.filler.sliders, r.filler.blend, beads), r.filler.cure)];
  const tetMat = new Uint8Array(nT);
  const notes: string[] = [];
  const c = [0, 0, 0];
  const B = a.bounds;
  // Regions, in order (later ones win where they overlap).
  for (const g of r.regions) {
    const mi = mats.length;
    mats.push(cured(resolveCore(g.type, g.sliders, g.blend, beads), r.filler.cure));
    let any = 0;
    for (let t = 0; t < nT; t++) {
      centroid(a, t, c);
      if (inRegion(g, c[0], c[1], c[2], depth[t], B)) { tetMat[t] = mi; any++; }
    }
    if (!any) notes.push(`内芯分区「${mats[mi].base.name}」太小，没有覆盖到任何体素`);
  }
  const comp = new Int16Array(nT).fill(-1), wall = new Uint8Array(nT);
  const comps: Compartment[] = [];
  const onSurface = (t: number) => nbr[t * 4] < 0 || nbr[t * 4 + 1] < 0 || nbr[t * 4 + 2] < 0 || nbr[t * 4 + 3] < 0;
  // Fluid core / fluid regions: one compartment per fluid material, held in by a skin on the surface.
  for (let mi = 0; mi < mats.length; mi++) {
    if (!mats[mi].fluid) continue;
    const tets: number[] = [];
    let skinned = 0;
    for (let t = 0; t < nT; t++) if (tetMat[t] === mi) { if (onSurface(t)) skinned++; else tets.push(t); }
    if (skinned) {
      const si = mats.length;
      mats.push(skinMaterial(mats[mi]));
      for (let t = 0; t < nT; t++) if (tetMat[t] === mi && onSurface(t)) { tetMat[t] = si; wall[t] = 1; }
      notes.push(`${mats[mi].base.name}需要外皮才能装住，已在表面加了一层弹性薄膜`);
    }
    if (tets.length < 3) { for (const t of tets) tetMat[t] = 0; continue; }
    const fill = resolveFilling(coreFillingFor(mats[mi]), { visc: 0.5, speed: 0.5, fill: 1, pressure: 0.2, wall: 0.5, burst: 0.3, clarity: 0.5 });
    const id = comps.length;
    for (const t of tets) comp[t] = id;
    comps.push({ capsule: -1, inner: false, fill, color: r.filler.color, tets, mat: mi });
  }
  // Filling sacs.
  r.fillings.forEach((cap: Capsule, ci) => {
    const fill = resolveFilling(cap.type, cap.sliders);
    const inside: number[] = [], inner: number[] = [];
    for (let t = 0; t < nT; t++) {
      centroid(a, t, c);
      const q = Math.hypot((c[0] - cap.x) / cap.rx, (c[1] - cap.y) / cap.ry, (c[2] - cap.z) / cap.rz);
      if (q >= 1) continue;
      if (cap.inner && q < cap.inner.ratio) inner.push(t); else inside.push(t);
    }
    // A sac never reaches the surface: its outermost tets become wall, so an intact toy cannot leak.
    const keep = (list: number[]) => list.filter((t) => !onSurface(t));
    let outer = keep(inside), core2 = keep(inner);
    if (core2.length && core2.length < 3) { outer = outer.concat(core2); core2 = []; notes.push(`第 ${ci + 1} 个夹心的内层太小，已并入外层`); }
    if (outer.length + core2.length < 3) { notes.push(`第 ${ci + 1} 个夹心囊太小或太靠边，装不下夹心（至少要 3 个体素）`); return; }
    const parts: [number[], boolean, ResolvedFilling, string][] = [[outer, false, fill, cap.color]];
    if (core2.length && cap.inner) parts.push([core2, true, resolveFilling(cap.inner.type, cap.sliders), cap.inner.color]);
    for (const [tets, isInner, f, color] of parts) {
      if (!tets.length) continue;
      const mi = mats.length;
      mats.push(fluidMaterial(mats[0], f));
      const id = comps.length;
      for (const t of tets) { tetMat[t] = mi; comp[t] = id; wall[t] = 0; }
      comps.push({ capsule: ci, inner: isInner, fill: f, color, tets, mat: mi });
    }
    // The wall: every solid tet touching the sac (and, for a double sac, the tets between its two fillings).
    const wm = mats.length;
    mats.push(wallMaterial(mats[0], fill));
    const myComps = new Set(comps.filter((k) => k.capsule === ci).map((k, i) => comps.indexOf(k) + 0 * i));
    for (let t = 0; t < nT; t++) {
      if (myComps.has(comp[t])) continue;
      for (let k = 0; k < 4; k++) {
        const u = nbr[t * 4 + k];
        if (u >= 0 && myComps.has(comp[u])) { if (comp[t] < 0 && !mats[tetMat[t]].fluid) { tetMat[t] = wm; wall[t] = 1; } break; }
      }
    }
    if (core2.length && cap.inner) {
      // Outer-sac tets that touch the inner filling become the inner wall.
      const outerId = comps.findIndex((k) => k.capsule === ci && !k.inner), innerId = comps.findIndex((k) => k.capsule === ci && k.inner);
      const ow = comps[outerId];
      ow.tets = ow.tets.filter((t) => {
        for (let k = 0; k < 4; k++) { const u = nbr[t * 4 + k]; if (u >= 0 && comp[u] === innerId) { comp[t] = -1; tetMat[t] = wm; wall[t] = 1; return false; } }
        return true;
      });
    }
  });
  if (mats.length > 250) throw new Error('too many materials');
  void FILLINGS;
  return { mats, tetMat, comp, wall, comps, notes };
}
