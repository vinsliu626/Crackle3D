// Shell layer helpers shared by the physics thread and the main-thread mirror (no World import).
import type { BodyAsset, TileLayer } from '../geometry/build';
import type { ShellLayer } from '../game/recipe';
import { resolveShell, SHELLS, type ResolvedShell, type ShellType } from './materials';

/** At most this many materials in one shell layer (its own first, then those painted on in stroke order). */
export const LAYER_MATS = 6;
export function layerMaterials(s: ShellLayer): { types: ShellType[]; mats: ResolvedShell[] } {
  const types = [s.type];
  for (const k of s.strokes) if (k.m && !types.includes(k.m) && types.length < LAYER_MATS) types.push(k.m);
  // A painted material keeps its own character; how thick and how well cured the coat is belongs to the layer.
  const mats = types.map((t, i) => (i ? resolveShell(t, { ...PAINTED, thickness: s.sliders.thickness, hardness: s.sliders.hardness, adhesion: s.sliders.adhesion, brittle: SHELLS[t].defaultBrittle, tough: SHELLS[t].defaultTough }) : resolveShell(t, s.sliders)));
  return { types, mats };
}
const PAINTED = { hardness: 0.55, thickness: 0.45, brittle: 0.5, tough: 0.5, adhesion: 0.45 };

/** The shell asset of one layer: the body asset with that layer's tile network in place of layer 0's. */
export function layerAsset(a: BodyAsset, i: number): BodyAsset {
  const L: TileLayer = a.layers[Math.min(i, a.layers.length - 1)];
  return i === 0 ? a : { ...a, ...L };
}
