// What the renderer, audio and HUD read from the simulated toy. The World satisfies it (physics thread, inline
// fallback, tests); the main-thread mirror (game/physics.ts) satisfies it from the snapshots the physics core sends.
import type { BodyAsset } from '../geometry/build';
import type { Recipe } from '../game/recipe';
import type { ResolvedFiller, ResolvedShell } from './materials';
import type { Quality } from './world';
import type { FluidStatics, SacMeta } from './protocol';

export interface ContactorView {
  readonly active: boolean; readonly radius: number;
  readonly cx: number; readonly cy: number; readonly cz: number;
  readonly dirX: number; readonly dirY: number; readonly dirZ: number;
}
export interface GrabView { readonly active: boolean; readonly tx: number; readonly ty: number; readonly tz: number }

/** One shell layer as the view and audio read it. */
export interface ShellView {
  readonly coated: Uint8Array; readonly broken: Uint8Array; readonly attached: Uint8Array; readonly damage: Float32Array;
  readonly color: Float32Array; readonly copyCount: number; readonly tileCount: number; readonly bondCount: number;
  readonly brokenCount: number; readonly detachedCount: number;
}
export interface LayerView {
  readonly index: number;
  /** False for the ghost layer of a toy without a shell. */
  readonly real: boolean;
  readonly mat: ResolvedShell;
  /** The body asset with this layer's tile network (see layerAsset). */
  readonly asset: BodyAsset;
  readonly top: Float32Array; readonly bot: Float32Array; readonly N: Float32Array;
  readonly shell: ShellView;
}

export interface ToyState {
  readonly asset: BodyAsset;
  readonly recipe: Recipe;
  readonly quality: Quality;
  readonly filler: ResolvedFiller;
  readonly shellMat: ResolvedShell;
  readonly hasShell: boolean;
  /** Physics time (s). */
  readonly time: number;
  readonly vis: Float32Array; readonly visN: Float32Array;
  /** Outermost layer's vertex arrays (same as layers[last]). */
  readonly shellTop: Float32Array; readonly shellBot: Float32Array; readonly shellN: Float32Array;
  /** Shell layers, innermost first. */
  readonly layers: readonly LayerView[];
  readonly body: { readonly J: Float32Array; readonly tets: Uint32Array; readonly nT: number; readonly n: number; readonly bodyQ: ArrayLike<number> };
  /** Outermost layer. */
  readonly shell: ShellView;
  /** Broken bonds and detached tiles over all layers. */
  readonly cracks: number; readonly detached: number;
  readonly inc: {
    readonly count: number; readonly kind: Uint8Array; readonly scale: Float32Array; readonly color: Float32Array; readonly rot: Float32Array;
    readonly pos: Float32Array; readonly popped: Uint8Array; readonly popAt: Float32Array;
  };
  /** Physics node positions and the fluid compartment of every tet (-1 = solid; tears change it). */
  readonly nodes: ArrayLike<number>; readonly comp: Int16Array;
  /** Spilled filling: positions, contact normals (0 in the air), compartment; `n` in use. */
  readonly spill: { readonly x: Float32Array; readonly nrm: Float32Array; readonly comp: Uint8Array; readonly n: number; readonly radius: number; readonly cap: number };
  /** How to draw each compartment, and every sac's state. */
  readonly fluids: readonly FluidStatics[]; readonly sacs: readonly SacMeta[];
  readonly contactors: readonly ContactorView[];
  readonly grabs: readonly GrabView[];
}
