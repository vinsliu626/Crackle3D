// Shell layer helpers shared by the physics thread and the main-thread mirror (no World import).
import type { BodyAsset, TileLayer } from '../geometry/build';

/** The shell asset of one layer: the body asset with that layer's tile network in place of layer 0's. */
export function layerAsset(a: BodyAsset, i: number): BodyAsset {
  const L: TileLayer = a.layers[Math.min(i, a.layers.length - 1)];
  return i === 0 ? a : { ...a, ...L };
}
