// What every DIY panel gets to work with.
import type { Recipe } from '../game/recipe';
import type { Bounds } from '../geometry/tetmesh';
import type { V3 } from '../game/brushes';

export interface PanelCtx {
  recipe(): Recipe;
  /** Changes the recipe; the toy follows after `delay` ms without another change (negative: every -delay ms while changes keep coming). */
  edit(fn: (r: Recipe) => void, delay?: number): void;
  rerender(): void;
  toast(msg: string): void;
  /** Bounds of the toy on screen, as made. */
  bounds(): Bounds;
  advanced: boolean;
}
/** A finger on the toy: the place and its normal in the made shape, `first` when it just came down, `across` the viewer's right. */
export interface Touch { p: V3; n: V3; first: boolean; across: V3 }
