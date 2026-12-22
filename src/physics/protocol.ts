// Messages between the main thread and the physics core (which runs in a Web Worker, or inline as a fallback),
// and the packed per-frame snapshot the core sends back. Plain data only: everything here is structured-cloneable,
// and the two big arrays of a snapshot are transferred, not copied.
import type { BodyAsset } from '../geometry/build';
import type { Recipe } from '../game/recipe';
import type { Quality } from './world';
import type { ContinuousState, PhysEvent, PhysEventType } from './events';
import type { FillingKind, FillingType, FillingVoice } from './materials';

/** Physics always advances in steps of this length (seconds). */
export const FIXED_DT = 1 / 60;

export interface Ray { ox: number; oy: number; oz: number; dx: number; dy: number; dz: number }

/** What the player's input does during one physics step (see InputController.preStep). */
export const Drive = { Idle: 0, Press: 1, Pinch: 2, Squeeze: 3, Stretch: 4 } as const;

export type ToolOp =
  | { op: 'fingerBegin'; ray: Ray }
  | { op: 'fingerEnd' }
  | { op: 'pinchBegin'; i: 0 | 1; ray: Ray; f: [number, number, number] }
  | { op: 'pinchEnd'; i: 0 | 1 }
  | { op: 'squeezeBegin'; rx: number; rz: number; h: number }
  | { op: 'squeezeEnd' }
  | { op: 'cancel' };

export type ToCore =
  /** Builds the world for a recipe. `asset` is omitted when the mold is unchanged (the core keeps its copy). */
  | { k: 'load'; id: number; recipe: Recipe; asset: BodyAsset | null; quality: Quality }
  | { k: 'quality'; q: Quality }
  | { k: 'reset' }
  | { k: 'tool'; t: ToolOp }
  /** Material lab standard press (replaces player input until it finishes). */
  | { k: 'lab'; id: number; ray: Ray }
  | { k: 'labCancel' }
  /**
   * Advance `steps` fixed steps. drives = [code, pressure] per step. `give` returns the buffers of an earlier
   * snapshot so the core can reuse them instead of allocating.
   */
  | { k: 'frame'; steps: number; drives: number[]; ray: Ray | null; ray2: Ray | null; give: ArrayBuffer[] };

export interface LabResult { depth: number; force: number; cracks: number; detached: number; minV: number }

/** One shell layer's fixed data. */
export interface LayerStatics {
  tileCount: number; bondCount: number; copyCount: number;
  /** Painted shell colour per tile (linear 0..1 RGB, before patterns). */
  color: Float32Array;
  /** False for the ghost layer of a toy without a shell. */
  real: boolean;
}

/** Things that are fixed for a loaded world and that the main thread cannot compute itself. */
export interface Statics {
  hasShell: boolean;
  nT: number;
  /** Shell layers, innermost first (one ghost layer when the toy has no shell). */
  layers: LayerStatics[];
  /** Core material per tet (cross-section view) and compartment per tet (-1 solid). */
  tetMat: Uint8Array; comp: Int16Array;
  /** Notes from the structure build (shown in the DIY panel). */
  notes: string[];
  inc: { count: number; kind: Uint8Array; scale: Float32Array; color: Float32Array; rot: Float32Array };
  /** Fluid compartments (sacs, fluid cores): how to draw each, and the radius of a spilled particle. */
  fluids: FluidStatics[];
  particleR: number;
  /** Spilled particle capacity (fixed for a loaded toy). */
  particleCap: number;
}

export interface FluidStatics {
  /** 0..1 sRGB, as in the recipe. */
  color: [number, number, number];
  translucency: number; gloss: number;
  type: FillingType; kind: FillingKind; gas: boolean;
  /** Pieces carried in the filling (FillingBase.grain), -1 = none. */
  grain: number;
  voice: FillingVoice;
  /** Recipe filling index (-1 = fluid core), and whether it is the inner part of a double sac. */
  capsule: number; inner: boolean;
}

/** Per sac, per frame. */
export interface SacMeta {
  /** Pressure rise over rest relative to the burst pressure (0..1 before it bursts). */
  load: number;
  /** Liquid + gas inside relative to the start. */
  fill: number;
  burst: boolean;
  /** An exit is passing fluid right now. */
  open: boolean;
  /** Merged into another sac (drains through it). */
  merged: boolean;
}

/** Small per-frame values (cloned). */
export interface Meta {
  time: number;
  center: [number, number, number];
  bodyQ: [number, number, number, number];
  /** 4 contactors x [active, radius, cx, cy, cz, dirX, dirY, dirZ]. */
  contactors: number[];
  /** 2 grabs x [active, tx, ty, tz]. */
  grabs: number[];
  totals: Record<PhysEventType, number>;
  stats: { stepMs: number; shellMs: number; fragMs: number; deformation: number; volumeRatio: number; maxStrain: number };
  cracks: number; detached: number; frags: number; fragsActive: number;
  /** Broken bonds and detached tiles per layer. */
  layerCracks: number[]; layerDetached: number[];
  /** Spilled particles in use, and every sac's state. */
  particles: number;
  sacs: SacMeta[];
  /** Average wall time of one step in the core for this batch, tools included (ms). */
  physMs: number;
}

export interface Snapshot {
  gen: number;
  /** Float data, see layout(). Transferred. */
  f32: Float32Array;
  /** Byte data, see layout(). Transferred. */
  u8: Uint8Array;
  /** Per step: [timeAfter, eventCount, ...continuous values (CONT_KEYS), ...eventCount x EVENT_SIZE event values]. */
  steps: Float32Array;
  nSteps: number;
  meta: Meta;
}

export type FromCore =
  | { k: 'loaded'; id: number; gen: number; statics: Statics; snap: Snapshot }
  | { k: 'snap'; snap: Snapshot }
  | { k: 'lab'; id: number; result: LabResult | null; why?: 'miss' | 'cancelled' }
  | { k: 'error'; message: string };

export interface LayerSizes { cc: number; nb: number; nt: number }
export interface Sizes { nv: number; nT: number; ni: number; layers: LayerSizes[]; nn: number; np: number }
type Range = readonly [number, number];
export interface LayerLayout { top: Range; bot: Range; N: Range; damage: Range; coated: Range; broken: Range; attached: Range }

/** Offsets of each field inside the packed snapshot arrays. Both sides compute it from the same sizes. */
export function layout(s: Sizes) {
  let o = 0;
  const f = (n: number): Range => { const r = [o, o + n] as const; o += n; return r; };
  const vis = f(s.nv * 3), visN = f(s.nv * 3), J = f(s.nT), incPos = f(s.ni * 3), incPopAt = f(s.ni);
  const lf = s.layers.map((l) => ({ top: f(l.cc * 3), bot: f(l.cc * 3), N: f(l.cc * 3), damage: f(l.nb) }));
  /** Physics node positions, spilled particle positions and contact normals, compartment per tet (tears change it). */
  const nodes = f(s.nn * 3), part = f(s.np * 3), partN = f(s.np * 3), compT = f(s.nT);
  const f32Len = o;
  o = 0;
  const popped = f(s.ni), partComp = f(s.np);
  const layers: LayerLayout[] = s.layers.map((l, i) => ({ ...lf[i], coated: f(l.nt), broken: f(l.nb), attached: f(l.nt) }));
  return { vis, visN, J, incPos, incPopAt, nodes, part, partN, compT, f32Len, popped, partComp, layers, u8Len: o };
}
export type Layout = ReturnType<typeof layout>;

export const EVENT_TYPES: readonly PhysEventType[] = [
  'Contact', 'Friction', 'Compression', 'Stretch', 'CrackStart', 'CrackPropagation', 'ShellBreak', 'ShellPeel',
  'FragmentImpact', 'StickyRelease', 'BubblePop', 'Rebound',
  'SacBurst', 'Spill', 'FluidImpact', 'DecorImpact', 'DecorDetach', 'Cut', 'Pierce', 'Scrape', 'CoreTear', 'Powder',
];
const TYPE_INDEX = Object.fromEntries(EVENT_TYPES.map((t, i) => [t, i])) as Record<PhysEventType, number>;
export const CONT_KEYS: readonly (keyof ContinuousState)[] = [
  'pressure', 'force', 'area', 'slide', 'compression', 'stretch', 'rebound', 'exposure', 'shellContact', 'pan', 'volumeRatio', 'strain',
  'outflow', 'slosh', 'sacLoad',
];
export const STEP_HEADER = 2 + CONT_KEYS.length;
export const EVENT_SIZE = 10;

export function writeEvent(out: Float32Array, o: number, e: PhysEvent): void {
  out[o] = TYPE_INDEX[e.type]; out[o + 1] = e.x; out[o + 2] = e.y; out[o + 3] = e.z; out[o + 4] = e.energy;
  out[o + 5] = e.size; out[o + 6] = e.speed; out[o + 7] = e.surface; out[o + 8] = e.time; out[o + 9] = e.mat;
}

export function readEvent(src: Float32Array, o: number, e: PhysEvent): void {
  e.type = EVENT_TYPES[src[o]]; e.x = src[o + 1]; e.y = src[o + 2]; e.z = src[o + 3]; e.energy = src[o + 4];
  e.size = src[o + 5]; e.speed = src[o + 6]; e.surface = src[o + 7]; e.time = src[o + 8]; e.mat = src[o + 9];
}
