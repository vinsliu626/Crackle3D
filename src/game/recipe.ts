// The saved description of one squishy. Everything here changes physics, sound or looks.
import type { FillerType, ShellType, FillerSliders, ShellSliders } from '../physics/materials';
import { FILLERS, SHELLS } from '../physics/materials';

export interface Stroke { x: number; y: number; z: number; r: number; color: string; amount: number }
export interface Placed { kind: DecorKind; x: number; y: number; z: number; s: number; color: string; rot: number }
export type DecorKind = 'glitter' | 'star' | 'bead' | 'chip' | 'fruit' | 'heart' | 'pearl';
export type FaceKind = 'none' | 'smile' | 'cat' | 'sleepy' | 'wink' | 'blush';

export interface Recipe {
  v: 1;
  id: string;
  name: string;
  mold: string;
  filler: { type: FillerType; color: string; color2: string; swirl: number; sliders: FillerSliders };
  shell: {
    type: ShellType; color: string; sliders: ShellSliders;
    /** full = dipped; painted = only where strokes landed. */
    coverage: 'full' | 'painted' | 'none';
    strokes: Stroke[];
  };
  decor: {
    glitter: number; stars: number; beads: number; bubbles: number; chips: number; fruit: number;
    particleSize: number; face: FaceKind; pattern: string; placed: Placed[];
  };
  created: number; updated: number;
}

export const FILLER_TYPES = Object.keys(FILLERS) as FillerType[];
export const SHELL_TYPES = Object.keys(SHELLS) as ShellType[];

export function newId(): string {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

export function defaultRecipe(mold = 'ball'): Recipe {
  const now = Date.now();
  return {
    v: 1, id: newId(), name: '奶糖脆脆球', mold,
    filler: { type: 'foam', color: '#ffe3b8', color2: '#ffc4cf', swirl: 0.35, sliders: { soft: 0.55, elastic: 0.5, viscous: 0.4, rebound: 0.35, density: 0.5 } },
    shell: { type: 'sugar', color: '#ff8fa6', sliders: { hardness: 0.55, thickness: 0.45, brittle: 0.7, tough: 0.35, adhesion: 0.45 }, coverage: 'full', strokes: [] },
    decor: { glitter: 0.25, stars: 0, beads: 0, bubbles: 0.2, chips: 0, fruit: 0, particleSize: 0.5, face: 'none', pattern: 'none', placed: [] },
    created: now, updated: now,
  };
}

const HEX = /^#[0-9a-f]{6}$/i;
const n01 = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : d);
const col = (v: unknown, d: string) => (typeof v === 'string' && HEX.test(v) ? v.toLowerCase() : d);
const num = (v: unknown, d: number, lo: number, hi: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);

/** Validates untrusted JSON (imports, share links, old saves) into a safe recipe. */
export function sanitizeRecipe(raw: unknown, molds: string[]): Recipe {
  const d = defaultRecipe();
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, any>;
  const f = (r.filler ?? {}) as Record<string, any>, s = (r.shell ?? {}) as Record<string, any>, de = (r.decor ?? {}) as Record<string, any>;
  const fs = (f.sliders ?? {}) as Record<string, any>, ss = (s.sliders ?? {}) as Record<string, any>;
  const out: Recipe = {
    v: 1,
    id: typeof r.id === 'string' && /^[a-z0-9]{4,40}$/i.test(r.id) ? r.id : newId(),
    name: typeof r.name === 'string' ? r.name.replace(/[<>]/g, '').slice(0, 24) || d.name : d.name,
    mold: molds.includes(r.mold) ? r.mold : 'ball',
    filler: {
      type: FILLER_TYPES.includes(f.type) ? f.type : d.filler.type,
      color: col(f.color, d.filler.color), color2: col(f.color2, d.filler.color2), swirl: n01(f.swirl, d.filler.swirl),
      sliders: {
        soft: n01(fs.soft, d.filler.sliders.soft), elastic: n01(fs.elastic, d.filler.sliders.elastic), viscous: n01(fs.viscous, d.filler.sliders.viscous),
        rebound: n01(fs.rebound, d.filler.sliders.rebound), density: n01(fs.density, d.filler.sliders.density),
      },
    },
    shell: {
      type: SHELL_TYPES.includes(s.type) ? s.type : d.shell.type,
      color: col(s.color, d.shell.color),
      sliders: {
        hardness: n01(ss.hardness, d.shell.sliders.hardness), thickness: n01(ss.thickness, d.shell.sliders.thickness),
        brittle: n01(ss.brittle, d.shell.sliders.brittle), tough: n01(ss.tough, d.shell.sliders.tough), adhesion: n01(ss.adhesion, d.shell.sliders.adhesion),
      },
      coverage: s.coverage === 'painted' || s.coverage === 'none' ? s.coverage : 'full',
      strokes: Array.isArray(s.strokes) ? s.strokes.slice(0, 4000).map((k: any) => ({
        x: num(k?.x, 0, -3, 3), y: num(k?.y, 0, -1, 4), z: num(k?.z, 0, -3, 3), r: num(k?.r, 0.2, 0.02, 1), color: col(k?.color, d.shell.color), amount: num(k?.amount, 1, 0, 3),
      })) : [],
    },
    decor: {
      glitter: n01(de.glitter, d.decor.glitter), stars: n01(de.stars, 0), beads: n01(de.beads, 0), bubbles: n01(de.bubbles, d.decor.bubbles),
      chips: n01(de.chips, 0), fruit: n01(de.fruit, 0), particleSize: n01(de.particleSize, 0.5),
      face: ['none', 'smile', 'cat', 'sleepy', 'wink', 'blush'].includes(de.face) ? de.face : 'none',
      pattern: typeof de.pattern === 'string' && /^[a-z0-9-]{1,20}$/.test(de.pattern) ? de.pattern : 'none',
      placed: Array.isArray(de.placed) ? de.placed.slice(0, 300).filter((p: any) => ['glitter', 'star', 'bead', 'chip', 'fruit', 'heart', 'pearl'].includes(p?.kind)).map((p: any) => ({
        kind: p.kind, x: num(p.x, 0, -3, 3), y: num(p.y, 0, -1, 4), z: num(p.z, 0, -3, 3), s: num(p.s, 1, 0.2, 3), color: col(p.color, '#ffffff'), rot: num(p.rot, 0, -10, 10),
      })) : [],
    },
    created: num(r.created, Date.now(), 0, 1e14), updated: num(r.updated, Date.now(), 0, 1e14),
  };
  return out;
}

export function cloneRecipe(r: Recipe): Recipe {
  return JSON.parse(JSON.stringify(r));
}
