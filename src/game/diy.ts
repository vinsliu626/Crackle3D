// DIY flow helpers: the steps of making a squishy and how a mold choice seeds the recipe.
import { getMold } from '../geometry/molds';
import { Recipe, cloneRecipe, defaultMoldEdit, defaultShell, outerShell } from './recipe';

export const DIY_STEPS = ['mold', 'filler', 'filling', 'decor', 'demold', 'shell', 'finish'] as const;
export type DiyStep = (typeof DIY_STEPS)[number];
export const DIY_NAMES: Record<DiyStep, string> = { mold: '选模具', filler: '调填充', filling: '包夹心', decor: '加装饰', demold: '脱模', shell: '裹脆壳', finish: '完成' };

/** Seeds colours, materials and decor from a mold; keeps the player's slider tuning. */
export function applyMold(r: Recipe, moldId: string): Recipe {
  const m = getMold(moldId);
  const out = cloneRecipe(r);
  out.mold = m.id;
  out.moldEdit = defaultMoldEdit();
  out.name = m.name;
  // Fillings keep their place relative to the mold, so a sac in the middle stays in the middle.
  if (r.mold !== 'custom' && r.fillings.length) {
    const a = getMold(r.mold).bounds, b = m.bounds;
    for (const c of out.fillings) {
      const at = (v: number, k: number) => b.min[k] + ((v - a.min[k]) / (a.max[k] - a.min[k])) * (b.max[k] - b.min[k]);
      const q = Math.min(...[0, 1, 2].map((k) => (b.max[k] - b.min[k]) / (a.max[k] - a.min[k])));
      c.x = at(c.x, 0); c.y = at(c.y, 1); c.z = at(c.z, 2);
      c.rx *= q; c.ry *= q; c.rz *= q;
    }
  }
  out.filler.type = m.fillerType;
  out.filler.blend = [];
  out.filler.color = m.filler; out.filler.color2 = m.filler2;
  // The mold's suggested coating replaces the outermost layer; inner layers the player made stay.
  const prev = outerShell(r);
  const sh = defaultShell(m.shellType, m.shell);
  if (prev) sh.sliders = { ...prev.sliders };
  const inner = out.shells.slice(0, -1);
  out.shells = (m.shellCoverage ?? 'full') === 'none' ? inner : [...inner, sh];
  out.decor.pattern = 'none';
  out.decor.face = 'none';
  out.decor.placed = [];
  const d = m.decor ?? {};
  out.decor.glitter = d.glitter ?? 0.2; out.decor.stars = d.stars ?? 0; out.decor.beads = d.beads ?? 0;
  out.decor.bubbles = d.bubbles ?? 0.15; out.decor.chips = d.chips ?? 0; out.decor.fruit = d.fruit ?? 0;
  return out;
}

/** Before demolding the toy is only filler (in the mold); the shell is added at the shell step. */
export function previewRecipe(r: Recipe, step: DiyStep): Recipe {
  if (DIY_STEPS.indexOf(step) >= DIY_STEPS.indexOf('shell')) return r;
  const p = cloneRecipe(r);
  p.shells = [];
  return p;
}
