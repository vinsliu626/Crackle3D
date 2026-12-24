// What the toy looks like inside, for cut faces and the cross-section. The same recipe data the solver builds its
// materials and sacs from (structure.ts) goes to the shader, so what is drawn is what is simulated.
import * as THREE from 'three';
import type { Recipe } from '../game/recipe';
import type { ToyState } from '../physics/toystate';
import { compileMold } from '../geometry/moldspec';
import type { SDF } from '../geometry/sdf';
import { hexRGB, FILLINGS, resolveFilling } from '../physics/materials';
import { applySSS, MAX_REGIONS, MAX_SACS, type InsideUniforms } from './sss';
import { lin } from './patterns';

const SHAPES = ['band', 'sphere', 'top', 'bottom', 'left', 'right'];
const color = (hex: string) => new THREE.Color().setRGB(...lin(hexRGB(hex)));

export function insideUniforms(r: Recipe, porosity: number): InsideUniforms {
  const v4 = (n: number) => Array.from({ length: n }, () => new THREE.Vector4());
  const regA = v4(MAX_REGIONS), regS = new Int32Array(MAX_REGIONS), regC = Array.from({ length: MAX_REGIONS }, () => new THREE.Color());
  r.regions.slice(0, MAX_REGIONS).forEach((g, i) => { regA[i].set(g.x, g.y, g.z, g.size); regS[i] = SHAPES.indexOf(g.shape); regC[i] = color(g.color); });
  const P = v4(MAX_SACS), R = v4(MAX_SACS), D = v4(MAX_SACS), C = Array.from({ length: MAX_SACS }, () => new THREE.Color()), I = Array.from({ length: MAX_SACS }, () => new THREE.Color());
  r.fillings.slice(0, MAX_SACS).forEach((c, i) => {
    const f = resolveFilling(c.type, c.sliders), b = FILLINGS[c.type];
    P[i].set(c.x, c.y, c.z, 0); R[i].set(c.rx, c.ry, c.rz, 0.05 + 0.05 * c.sliders.wall);
    C[i] = color(c.color); I[i] = c.inner ? color(c.inner.color) : C[i];
    D[i].set(f.gas ? 0 : f.fill, c.inner?.ratio ?? 0, f.translucency, c.type === 'rainbowfill' ? 2 : b.kind === 'grain' ? 1 : 0);
  });
  return {
    uSwirl: { value: r.filler.swirl }, uPores: { value: porosity }, uCore2: { value: color(r.filler.color2) },
    uRegN: { value: Math.min(MAX_REGIONS, r.regions.length) }, uRegA: { value: regA }, uRegS: { value: regS }, uRegC: { value: regC },
    uSacN: { value: Math.min(MAX_SACS, r.fillings.length) }, uSacP: { value: P }, uSacR: { value: R }, uSacC: { value: C }, uSacI: { value: I }, uSacD: { value: D },
  };
}

/** Sacs that ran out show empty. */
export function updateSacs(u: InsideUniforms, w: ToyState): void {
  const D = u.uSacD.value as THREE.Vector4[];
  w.fluids.forEach((f, id) => {
    if (f.capsule < 0 || f.capsule >= MAX_SACS || f.inner) return;
    const m = w.sacs[id], c = w.recipe.fillings[f.capsule];
    if (!m || !c) return;
    const full = f.gas ? 0 : resolveFilling(c.type, c.sliders).fill;
    D[f.capsule].x = full * Math.min(1, m.fill);
  });
}

/** Material of the inside (vertex colour = the core's main colour). */
export function insideMaterial(w: ToyState, u: InsideUniforms): THREE.MeshPhysicalMaterial {
  const r = w.recipe, fb = w.filler, c1 = hexRGB(r.filler.color);
  const m = new THREE.MeshPhysicalMaterial({ vertexColors: true, roughness: Math.max(0.12, fb.roughness), clearcoat: Math.max(0.05, fb.clearcoat * 0.7), clearcoatRoughness: 0.2, ior: 1.42, side: THREE.DoubleSide });
  const mode = r.filler.mode;
  applySSS(m, { amount: 0.25 + fb.translucency * 0.5, tint: new THREE.Color().setRGB(...lin(c1)), wrap: 0.45, squash: 0 }, false, {
    bounds: w.asset.bounds, inside: u, ...(mode === 'gradient' || mode === 'marble' || mode === 'rainbow' ? { mode: { mode, c1: color(r.filler.color), c2: color(r.filler.color2) } } : {}),
  });
  return m;
}

const sdfs = new Map<string, SDF>();
/** How deep under the made surface a point lies (needed only for a soft band under the coat). */
export function depthField(r: Recipe): ((x: number, y: number, z: number) => number) | null {
  if (!r.regions.some((g) => g.shape === 'band')) return null;
  const key = r.mold + JSON.stringify(r.moldEdit);
  let s = sdfs.get(key);
  if (!s) {
    s = compileMold({ mold: r.mold, edit: r.moldEdit }).sdf;
    if (sdfs.size > 8) sdfs.clear();
    sdfs.set(key, s);
  }
  const f = s;
  return (x, y, z) => -f(x, y, z);
}
