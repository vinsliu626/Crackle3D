// DIY flow helpers: the steps of making a squishy and how a mold choice seeds the recipe.
import { getMold } from '../geometry/molds';
import { Recipe, cloneRecipe } from './recipe';

export const DIY_STEPS = ['mold', 'filler', 'decor', 'demold', 'shell', 'finish'] as const;
export type DiyStep = (typeof DIY_STEPS)[number];
export const DIY_NAMES: Record<DiyStep, string> = { mold: '选模具', filler: '调填充', decor: '加装饰', demold: '脱模', shell: '裹脆壳', finish: '完成' };

/** Seeds colours, materials and decor from a mold; keeps the player's slider tuning. */
export function applyMold(r: Recipe, moldId: string): Recipe {
  const m = getMold(moldId);
  const out = cloneRecipe(r);
  out.mold = m.id;
  out.name = m.name;
  out.filler.type = m.fillerType;
  out.filler.color = m.filler; out.filler.color2 = m.filler2;
  out.shell.type = m.shellType;
  out.shell.color = m.shell;
  out.shell.coverage = m.shellCoverage ?? 'full';
  out.shell.strokes = [];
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
  p.shell.coverage = 'none';
  return p;
}
