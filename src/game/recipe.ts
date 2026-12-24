// The saved description of one squishy (recipe v2). Everything here changes physics, sound or looks, and the
// same structure drives the DIY editors, the physics core, the view, the demos and the saves.
// v1 recipes (old saves and share links) are migrated by sanitizeRecipe().
import type { FillerType, ShellType, FillerSliders, ShellSliders, FillingType, FillingSliders, BlendPart } from '../physics/materials';
import { FILLERS, SHELLS, FILLINGS, FILLER_ADV_KEYS, SHELL_ADV_KEYS } from '../physics/materials';

/**
 * Shell coating brush dab. Plain dabs add coats (overlapping coats thicken the layer). With `th` the brush sets the
 * thickness there (x the layer's, 0 = wipes the coat off); with `m` it lays that material instead of the layer's own.
 */
export interface Stroke { x: number; y: number; z: number; r: number; color: string; amount: number; th?: number; m?: ShellType }

export type PaintTool = 'brush' | 'air' | 'splat' | 'drip' | 'stamp' | 'erase';
export type Finish = 'matte' | 'gloss' | 'pearl' | 'metal' | 'glow';
export type StampShape = 'star' | 'heart' | 'dot' | 'flower';
/** One paint dab on the toy surface, in rest space. `layer` = -1 paints the core, 0.. a shell layer (innermost first). */
export interface PaintStroke {
  t: PaintTool; x: number; y: number; z: number; nx: number; ny: number; nz: number;
  r: number; color: string; a: number; f: Finish; s?: StampShape; layer: number;
}

export type DecorKind =
  | 'glitter' | 'star' | 'bead' | 'chip' | 'fruit' | 'heart' | 'pearl'
  | 'flower' | 'bow' | 'sprinkle' | 'crystal' | 'eyes' | 'smile' | 'ears' | 'wings' | 'cream';
export const DECOR_KINDS: DecorKind[] = ['star', 'heart', 'flower', 'bow', 'fruit', 'sprinkle', 'pearl', 'bead', 'crystal', 'glitter', 'eyes', 'smile', 'ears', 'wings', 'cream', 'chip'];
/** A placed decoration. On the surface (n = outward normal) it rides the outermost layer; attach 0..1 is its glue strength. */
export interface Placed {
  kind: DecorKind; x: number; y: number; z: number; s: number; color: string; rot: number;
  nx?: number; ny?: number; nz?: number; attach?: number;
}
export type FaceKind = 'none' | 'smile' | 'cat' | 'sleepy' | 'wink' | 'blush';

export type PartShape = 'sphere' | 'box' | 'cylinder' | 'capsule' | 'torus' | 'ellipsoid';
/** A primitive merged into (or carved out of) the mold. */
export interface MoldPart { shape: PartShape; op: 'add' | 'sub'; x: number; y: number; z: number; a: number; b: number; c: number; k: number }
/** A bump (h > 0) or dent (h < 0) sculpted at a surface point. */
export interface Bump { x: number; y: number; z: number; r: number; h: number }
export interface MoldCut { nx: number; ny: number; nz: number; d: number }
export interface MoldEdit {
  /** Stretch along x / y / z (1 = as designed). */
  sx: number; sy: number; sz: number;
  /** Extra rounding of edges (0..1). */
  round: number;
  /** Depth of a drawn outline mold (0..1 → thin .. thick). */
  depth: number;
  parts: MoldPart[];
  bumps: Bump[];
  /** Closed 2D outline (x, y pairs in -1..1) drawn by the player; used when mold = 'custom'. */
  outline: number[];
  /** Mirror sculpting across x = 0. */
  sym: boolean;
  /** Flat cuts made with the knife: what lies beyond the plane n . p = d is taken off. */
  cuts: MoldCut[];
  /** Pour level: fraction of the mold height that was filled (1 = full). */
  fill: number;
}

export type RegionShape = 'band' | 'sphere' | 'top' | 'bottom' | 'left' | 'right';
/**
 * A part of the core made of another material: an outer band (soft layer under the shell, `size` = depth), a
 * sphere (x, y, z, size = radius), or a half (top / bottom / left / right; size = fraction of the height or width).
 */
export interface CoreRegion { shape: RegionShape; x: number; y: number; z: number; size: number; type: FillerType; blend: BlendPart[]; sliders: FillerSliders; color: string }

/** A filling sac: an independent pocket of filling inside the core with its own wall. */
export interface Capsule {
  type: FillingType; color: string;
  x: number; y: number; z: number; rx: number; ry: number; rz: number;
  sliders: FillingSliders;
  /** Second filling in the middle of the sac (double-layer filling). */
  inner: { type: FillingType; color: string; ratio: number } | null;
}

export type ColorMode = 'solid' | 'gradient' | 'rainbow' | 'marble' | 'galaxy' | 'pearl' | 'metal' | 'neon';
export interface ShellLayer {
  type: ShellType; color: string; color2: string; mode: ColorMode;
  sliders: ShellSliders;
  /** full = dipped; top / bottom = only that part (cover = fraction of the height); painted = only where strokes landed. */
  coverage: 'full' | 'top' | 'bottom' | 'painted';
  cover: number;
  strokes: Stroke[];
  /** How well it bonds to the layer below (0..1, 0.5 = as the material does by itself). */
  glue: number;
}

export interface Recipe {
  v: 2;
  id: string;
  name: string;
  /** Preset mold id, or 'custom' (outline / parts only). */
  mold: string;
  moldEdit: MoldEdit;
  /** Base core material (blend = other components and their volume fractions). */
  filler: { type: FillerType; color: string; color2: string; swirl: number; mode: ColorMode; sliders: FillerSliders; blend: BlendPart[];
    /** How far it has set (0..1; missing = fully). */
    cure?: number };
  regions: CoreRegion[];
  fillings: Capsule[];
  /** Shell layers, innermost first. Empty = no shell. */
  shells: ShellLayer[];
  paint: PaintStroke[];
  decor: {
    glitter: number; stars: number; beads: number; bubbles: number; chips: number; fruit: number;
    particleSize: number; face: FaceKind; pattern: string; placed: Placed[];
  };
  audio: { pitch: number; bright: number; room: number };
  created: number; updated: number;
}

export const FILLER_TYPES = Object.keys(FILLERS) as FillerType[];
export const SHELL_TYPES = Object.keys(SHELLS) as ShellType[];
export const LIMITS = { shells: 4, fillings: 6, regions: 4, paint: 3000, placed: 300, bumps: 24, parts: 8, cuts: 6, outline: 64, strokes: 4000, blend: 3 } as const;

export function newId(): string {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

export function defaultMoldEdit(): MoldEdit {
  return { sx: 1, sy: 1, sz: 1, round: 0, depth: 0.5, parts: [], bumps: [], cuts: [], outline: [], sym: true, fill: 1 };
}

export function defaultShell(type: ShellType = 'sugar', color = '#ff8fa6'): ShellLayer {
  const b = SHELLS[type];
  return {
    type, color, color2: '#ffffff', mode: type === 'rainbow' ? 'rainbow' : 'solid',
    sliders: { hardness: 0.55, thickness: type === 'sugar' ? 0.45 : b.defaultThickness, brittle: type === 'sugar' ? 0.7 : b.defaultBrittle, tough: type === 'sugar' ? 0.35 : b.defaultTough, adhesion: 0.45 },
    coverage: 'full', cover: 0.5, strokes: [], glue: 0.5,
  };
}

export function defaultFillingSliders(): FillingSliders {
  return { visc: 0.5, speed: 0.5, fill: 0.85, pressure: 0.3, wall: 0.45, burst: 0.45, clarity: 0.5 };
}

export function defaultCapsule(type: FillingType = 'jam', x = 0, y = 1, z = 0, r = 0.42): Capsule {
  return { type, color: FILLINGS[type].color, x, y, z, rx: r, ry: r, rz: r, sliders: defaultFillingSliders(), inner: null };
}

export function defaultRecipe(mold = 'ball'): Recipe {
  const now = Date.now();
  return {
    v: 2, id: newId(), name: '奶糖脆脆球', mold, moldEdit: defaultMoldEdit(),
    filler: { type: 'foam', color: '#ffe3b8', color2: '#ffc4cf', swirl: 0.35, mode: 'solid', sliders: { soft: 0.55, elastic: 0.5, viscous: 0.4, rebound: 0.35, density: 0.5 }, blend: [] },
    regions: [], fillings: [],
    shells: [{ type: 'sugar', color: '#ff8fa6', color2: '#ffffff', mode: 'solid', sliders: { hardness: 0.55, thickness: 0.45, brittle: 0.7, tough: 0.35, adhesion: 0.45 }, coverage: 'full', cover: 0.5, strokes: [], glue: 0.5 }],
    paint: [],
    decor: { glitter: 0.25, stars: 0, beads: 0, bubbles: 0.2, chips: 0, fruit: 0, particleSize: 0.5, face: 'none', pattern: 'none', placed: [] },
    audio: { pitch: 0.5, bright: 0.5, room: 0.3 },
    created: now, updated: now,
  };
}

/** The outermost shell layer, if any. */
export function outerShell(r: Recipe): ShellLayer | null { return r.shells.length ? r.shells[r.shells.length - 1] : null; }

const HEX = /^#[0-9a-f]{6}$/i;
const n01 = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : d);
const col = (v: unknown, d: string) => (typeof v === 'string' && HEX.test(v) ? v.toLowerCase() : d);
const num = (v: unknown, d: number, lo: number, hi: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);
const arr = (v: unknown, max: number): any[] => (Array.isArray(v) ? v.slice(0, max) : []);
const pick = <T extends string>(v: unknown, list: readonly T[], d: T): T => (list.includes(v as T) ? (v as T) : d);
const obj = (v: unknown): Record<string, any> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, any>) : {});

const FILLING_KEYS = Object.keys(FILLINGS) as FillingType[];
const PART_SHAPES: PartShape[] = ['sphere', 'box', 'cylinder', 'capsule', 'torus', 'ellipsoid'];
const REGION_SHAPES: RegionShape[] = ['band', 'sphere', 'top', 'bottom', 'left', 'right'];
const COLOR_MODES: ColorMode[] = ['solid', 'gradient', 'rainbow', 'marble', 'galaxy', 'pearl', 'metal', 'neon'];
const PAINT_TOOLS: PaintTool[] = ['brush', 'air', 'splat', 'drip', 'stamp', 'erase'];
const FINISHES: Finish[] = ['matte', 'gloss', 'pearl', 'metal', 'glow'];
const STAMPS: StampShape[] = ['star', 'heart', 'dot', 'flower'];
const FACES: FaceKind[] = ['none', 'smile', 'cat', 'sleepy', 'wink', 'blush'];

function fillerSliders(v: unknown, d: FillerSliders): FillerSliders {
  const s = obj(v);
  const out: FillerSliders = { soft: n01(s.soft, d.soft), elastic: n01(s.elastic, d.elastic), viscous: n01(s.viscous, d.viscous), rebound: n01(s.rebound, d.rebound), density: n01(s.density, d.density) };
  for (const k of FILLER_ADV_KEYS) if (typeof s[k] === 'number' && Number.isFinite(s[k])) out[k] = n01(s[k], 0.5);
  return out;
}
function shellSliders(v: unknown, d: ShellSliders): ShellSliders {
  const s = obj(v);
  const out: ShellSliders = { hardness: n01(s.hardness, d.hardness), thickness: n01(s.thickness, d.thickness), brittle: n01(s.brittle, d.brittle), tough: n01(s.tough, d.tough), adhesion: n01(s.adhesion, d.adhesion) };
  for (const k of SHELL_ADV_KEYS) if (typeof s[k] === 'number' && Number.isFinite(s[k])) out[k] = n01(s[k], k === 'cure' ? 1 : 0.5);
  return out;
}
function blend(v: unknown, main: FillerType): BlendPart[] {
  const out: BlendPart[] = [];
  for (const b of arr(v, LIMITS.blend)) {
    const t = pick(b?.type, FILLER_TYPES, main);
    if (t === main || out.some((o) => o.type === t)) continue;
    out.push({ type: t, ratio: num(b?.ratio, 0, 0, 0.95) });
  }
  // The other components together never take the whole mix.
  const sum = out.reduce((a, b) => a + b.ratio, 0);
  if (sum > 0.95) for (const b of out) b.ratio = (b.ratio / sum) * 0.95;
  return out.filter((b) => b.ratio > 0.001);
}
function strokes(v: unknown, d: string, max: number): Stroke[] {
  return arr(v, max).map((k: any) => ({ x: num(k?.x, 0, -3, 3), y: num(k?.y, 0, -1, 4), z: num(k?.z, 0, -3, 3), r: num(k?.r, 0.2, 0.02, 1), color: col(k?.color, d), amount: num(k?.amount, 1, 0, 3),
    ...(typeof k?.th === 'number' ? { th: num(k.th, 1, 0, 2.5) } : {}), ...(SHELL_TYPES.includes(k?.m) ? { m: k.m as ShellType } : {}) }));
}
function fillingSliders(v: unknown): FillingSliders {
  const s = obj(v), d = defaultFillingSliders();
  return { visc: n01(s.visc, d.visc), speed: n01(s.speed, d.speed), fill: n01(s.fill, d.fill), pressure: n01(s.pressure, d.pressure), wall: n01(s.wall, d.wall), burst: n01(s.burst, d.burst), clarity: n01(s.clarity, d.clarity) };
}

function shellLayer(raw: unknown): ShellLayer {
  const s = obj(raw);
  const type = pick(s.type, SHELL_TYPES, 'sugar');
  const d = defaultShell(type);
  return {
    type, color: col(s.color, d.color), color2: col(s.color2, '#ffffff'), mode: pick(s.mode, COLOR_MODES, d.mode),
    sliders: shellSliders(s.sliders, d.sliders),
    coverage: pick(s.coverage, ['full', 'top', 'bottom', 'painted'] as const, 'full'),
    cover: num(s.cover, 0.5, 0.05, 0.95),
    strokes: strokes(s.strokes, col(s.color, d.color), LIMITS.strokes),
    glue: n01(s.glue, 0.5),
  };
}

/** Validates untrusted JSON (imports, share links, old saves) into a safe recipe; migrates v1. */
export function sanitizeRecipe(raw: unknown, molds: string[]): Recipe {
  const d = defaultRecipe();
  const r = obj(raw);
  const f = obj(r.filler), de = obj(r.decor), me = obj(r.moldEdit), au = obj(r.audio);
  const fType = pick(f.type, FILLER_TYPES, d.filler.type);
  // v1: one shell object with coverage 'none' | 'full' | 'painted'.
  let shells: ShellLayer[];
  if (Array.isArray(r.shells)) shells = arr(r.shells, LIMITS.shells).map(shellLayer);
  else {
    const s = obj(r.shell);
    shells = s.coverage === 'none' ? [] : [shellLayer({ ...s, coverage: s.coverage === 'painted' ? 'painted' : 'full', mode: 'solid' })];
    if (!r.shell) shells = d.shells;
  }
  const outline = arr(me.outline, LIMITS.outline * 2).map((v) => num(v, 0, -1.2, 1.2));
  if (outline.length % 2) outline.pop();
  const mold = r.mold === 'custom' ? 'custom' : molds.includes(r.mold) ? r.mold : 'ball';
  const out: Recipe = {
    v: 2,
    id: typeof r.id === 'string' && /^[a-z0-9]{4,40}$/i.test(r.id) ? r.id : newId(),
    name: typeof r.name === 'string' ? r.name.replace(/[<>]/g, '').slice(0, 24) || d.name : d.name,
    mold,
    moldEdit: {
      sx: num(me.sx, 1, 0.5, 1.6), sy: num(me.sy, 1, 0.5, 1.6), sz: num(me.sz, 1, 0.5, 1.6),
      round: n01(me.round, 0), depth: n01(me.depth, 0.5),
      parts: arr(me.parts, LIMITS.parts).map((p: any) => ({
        shape: pick(p?.shape, PART_SHAPES, 'sphere'), op: p?.op === 'sub' ? 'sub' : 'add',
        x: num(p?.x, 0, -1.4, 1.4), y: num(p?.y, 1, -0.2, 2.6), z: num(p?.z, 0, -1.4, 1.4),
        a: num(p?.a, 0.4, 0.08, 1.2), b: num(p?.b, 0.4, 0.08, 1.2), c: num(p?.c, 0.4, 0.08, 1.2), k: num(p?.k, 0.12, 0, 0.5),
      })),
      bumps: arr(me.bumps, LIMITS.bumps).map((b: any) => ({ x: num(b?.x, 0, -2, 2), y: num(b?.y, 1, -0.5, 3), z: num(b?.z, 0, -2, 2), r: num(b?.r, 0.25, 0.08, 0.6), h: num(b?.h, 0.1, -0.3, 0.3) })),
      cuts: arr(me.cuts, LIMITS.cuts).map((c: any) => {
        const x = num(c?.nx, 0, -1, 1), y = num(c?.ny, 1, -1, 1), z = num(c?.nz, 0, -1, 1), l = Math.hypot(x, y, z);
        return l > 0.1 ? { nx: x / l, ny: y / l, nz: z / l, d: num(c?.d, 1, -3, 4) } : { nx: 0, ny: 1, nz: 0, d: 4 };
      }),
      outline: mold === 'custom' ? outline : [],
      sym: me.sym !== false,
      fill: num(me.fill, 1, 0.35, 1),
    },
    filler: {
      type: fType,
      color: col(f.color, d.filler.color), color2: col(f.color2, d.filler.color2), swirl: n01(f.swirl, d.filler.swirl), mode: pick(f.mode, COLOR_MODES, 'solid'),
      sliders: fillerSliders(f.sliders, d.filler.sliders),
      blend: blend(f.blend, fType),
      ...(typeof f.cure === 'number' && n01(f.cure, 1) < 1 ? { cure: n01(f.cure, 1) } : {}),
    },
    regions: arr(r.regions, LIMITS.regions).map((g: any) => {
      const t = pick(g?.type, FILLER_TYPES, 'silicone');
      return {
        shape: pick(g?.shape, REGION_SHAPES, 'band'), x: num(g?.x, 0, -2, 2), y: num(g?.y, 1, -0.5, 3), z: num(g?.z, 0, -2, 2), size: num(g?.size, 0.25, 0.05, 1.5),
        type: t, blend: blend(g?.blend, t), sliders: fillerSliders(g?.sliders, d.filler.sliders), color: col(g?.color, '#ffffff'),
      };
    }),
    fillings: arr(r.fillings, LIMITS.fillings).map((c: any) => {
      const t = pick(c?.type, FILLING_KEYS, 'jam');
      const inner = c?.inner && typeof c.inner === 'object' ? { type: pick(c.inner.type, FILLING_KEYS, 'creamfill'), color: col(c.inner.color, FILLINGS[pick(c.inner.type, FILLING_KEYS, 'creamfill')].color), ratio: num(c.inner.ratio, 0.5, 0.3, 0.8) } : null;
      return {
        type: t, color: col(c?.color, FILLINGS[t].color),
        x: num(c?.x, 0, -2, 2), y: num(c?.y, 1, -0.5, 3), z: num(c?.z, 0, -2, 2),
        rx: num(c?.rx, 0.4, 0.12, 1.2), ry: num(c?.ry, 0.4, 0.12, 1.2), rz: num(c?.rz, 0.4, 0.12, 1.2),
        sliders: fillingSliders(c?.sliders), inner,
      };
    }),
    shells,
    paint: arr(r.paint, LIMITS.paint).map((p: any) => ({
      t: pick(p?.t, PAINT_TOOLS, 'brush'),
      x: num(p?.x, 0, -3, 3), y: num(p?.y, 0, -1, 4), z: num(p?.z, 0, -3, 3),
      nx: num(p?.nx, 0, -1, 1), ny: num(p?.ny, 1, -1, 1), nz: num(p?.nz, 0, -1, 1),
      r: num(p?.r, 0.15, 0.01, 1), color: col(p?.color, '#ffffff'), a: n01(p?.a, 1), f: pick(p?.f, FINISHES, 'gloss'),
      ...(p?.s ? { s: pick(p.s, STAMPS, 'star') } : {}),
      layer: Math.round(num(p?.layer, -1, -1, LIMITS.shells - 1)),
    })),
    decor: {
      glitter: n01(de.glitter, d.decor.glitter), stars: n01(de.stars, 0), beads: n01(de.beads, 0), bubbles: n01(de.bubbles, d.decor.bubbles),
      chips: n01(de.chips, 0), fruit: n01(de.fruit, 0), particleSize: n01(de.particleSize, 0.5),
      face: pick(de.face, FACES, 'none'),
      pattern: typeof de.pattern === 'string' && /^[a-z0-9-]{1,20}$/.test(de.pattern) ? de.pattern : 'none',
      placed: arr(de.placed, LIMITS.placed).filter((p: any) => DECOR_KINDS.includes(p?.kind)).map((p: any) => {
        const o: Placed = { kind: p.kind, x: num(p.x, 0, -3, 3), y: num(p.y, 0, -1, 4), z: num(p.z, 0, -3, 3), s: num(p.s, 1, 0.2, 3), color: col(p.color, '#ffffff'), rot: num(p.rot, 0, -10, 10) };
        if (typeof p.nx === 'number') { o.nx = num(p.nx, 0, -1, 1); o.ny = num(p.ny, 1, -1, 1); o.nz = num(p.nz, 0, -1, 1); }
        if (typeof p.attach === 'number') o.attach = n01(p.attach, 0.6);
        return o;
      }),
    },
    audio: { pitch: n01(au.pitch, 0.5), bright: n01(au.bright, 0.5), room: n01(au.room, 0.3) },
    created: num(r.created, Date.now(), 0, 1e14), updated: num(r.updated, Date.now(), 0, 1e14),
  };
  // A custom mold needs either a usable outline or at least one added part.
  if (out.mold === 'custom' && out.moldEdit.outline.length < 6 && !out.moldEdit.parts.some((p) => p.op === 'add')) out.mold = 'ball';
  return out;
}

export function cloneRecipe(r: Recipe): Recipe {
  return JSON.parse(JSON.stringify(r));
}
