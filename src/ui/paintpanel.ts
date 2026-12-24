// DIY step: painting on the toy. Paint lies on one layer (the core or a coat): it bends with it, splits with it, and
// leaves on the pieces it was put on. Dabs show at once; the toy under them is not made anew.
import { h, slider, range, seg } from './dom';
import { color } from './colorpick';
import { options } from './pictures';
import type { PanelCtx, Touch } from './ctx';
import { FINISHES, PAINT_CARDS, PATTERNS, SYMMETRY } from '../game/choices';
import { DAB_SPACING, paintDabs, type PaintBrush, type Skin } from '../game/brushes';
import { SHELLS } from '../physics/materials';
import { LIMITS, type Finish, type PaintStroke } from '../game/recipe';

export interface PaintUi { brush: PaintBrush; card: string; layer: number | 'auto'; last: [number, number, number] | null }
export const newPaintUi = (): PaintUi => ({ brush: { tool: 'brush', size: 0.13, color: '#ffffff', a: 1, f: 'gloss', s: 'star', sym: 'none' }, card: 'brush', layer: 'auto', last: null });

export interface PaintCtx extends PanelCtx {
  skin(): Skin;
  /** Outermost coat at a place (-1 = the core). */
  layerAt(p: [number, number, number]): number;
  /** Shows dabs at once (they are in the recipe already). */
  lay(list: PaintStroke[]): void;
  /** Another layer to look at: the coats outside it are taken away for the time being. */
  relayer(): void;
}

export function paintPanel(ctx: PaintCtx, ui: PaintUi): HTMLElement {
  const r = ctx.recipe(), b = ui.brush, card = PAINT_CARDS.find(([id]) => id === ui.card)!, n = r.shells.length;
  if (typeof ui.layer === 'number' && ui.layer >= n) ui.layer = 'auto';
  const on = r.paint.length, pick = (l: PaintUi['layer']) => { ui.layer = l; ctx.relayer(); ctx.rerender(); };
  return h('div', null,
    h('p', { class: 'lead' }, '直接在捏捏上画。画会跟着软体一起变形；画在壳上的，壳碎了就跟着那一片掉下来。'),
    options('paint', PAINT_CARDS.map(([id, , , name, tip]) => ({ id, name, tip, on: ui.card === id })), (id) => { const c = PAINT_CARDS.find((q) => q[0] === id)!; ui.card = id; b.tool = c[1]; if (c[2]) b.s = c[2]; ctx.rerender(); }),
    h('p', { class: 'small' }, card[4] + '。在捏捏外面拖动可以转着看。'),
    b.tool === 'erase' ? null : color('颜料', b.color, (v) => { b.color = v; }),
    range('笔头大小', b.size, 0.03, 0.4, (v) => { b.size = v; }),
    slider(b.tool === 'erase' ? '擦多干净' : '不透明度', b.a, (v) => { b.a = Math.max(0.03, v); }),
    b.tool === 'erase' ? null : h('div', null, h('h3', null, '质感'), options('finish', FINISHES.map(([id, name]) => ({ id, name, on: b.f === id })), (id) => { b.f = id as Finish; ctx.rerender(); }, 'five')),
    h('h3', null, '对称'),
    seg(SYMMETRY, b.sym, (v) => { b.sym = v; ctx.rerender(); }),
    n ? h('div', null, h('h3', null, '画在哪一层'),
      h('div', { class: 'row' },
        ...([['auto', '看得见的那层'], [-1, '内芯'], ...r.shells.map((s, i) => [i, `第${i + 1}层 ${SHELLS[s.type].name}`])] as [PaintUi['layer'], string][]).map(([l, name]) => h('button', { class: 'chip' + (ui.layer === l ? ' on' : ''), 'aria-pressed': String(ui.layer === l), onclick: () => pick(l) }, name))),
      ui.layer !== 'auto' && ui.layer < n - 1 ? h('p', { class: 'small' }, '外面的层先拿开了，画完换回来就又裹上。裂开以后才会看见这一层的画。') : null) : null,
    on ? h('div', { class: 'row' }, h('button', { class: 'chip', onclick: () => { const l = ui.layer; ctx.edit((q) => { q.paint = l === 'auto' ? [] : q.paint.filter((d) => d.layer !== l); }, 0); ctx.rerender(); ctx.toast('擦干净了，可以撤销'); } }, ui.layer === 'auto' ? `全部擦掉（${on} 笔）` : '擦掉这一层的')) : null,
    n ? h('div', null, h('h3', null, '底纹'), options('pattern', PATTERNS.map(([id, name]) => ({ id, name, on: r.decor.pattern === id })), (id) => { ctx.edit((q) => { q.decor.pattern = id; }); ctx.rerender(); })) : null);
}

/** The paint tool in hand, at a place on the toy. */
export function paintAt(ctx: PaintCtx, ui: PaintUi, t: Touch): void {
  const b = ui.brush, r = ctx.recipe(), far = ui.last ? Math.hypot(t.p[0] - ui.last[0], t.p[1] - ui.last[1], t.p[2] - ui.last[2]) : Infinity;
  if (!t.first && far < DAB_SPACING[b.tool] * b.size) return;
  const layer = ui.layer === 'auto' ? ctx.layerAt(t.p) : ui.layer, out: PaintStroke[] = [];
  // A quick stroke has gaps between two looks at the finger: filled in along the surface.
  const gap = DAB_SPACING[b.tool] * b.size, k = !t.first && gap > 0 && ui.last && (b.tool === 'brush' || b.tool === 'erase') && far < 0.7 ? Math.min(12, Math.floor(far / gap)) : 1;
  for (let i = 1; i <= k; i++) {
    const p: [number, number, number] = k === 1 ? t.p : [0, 1, 2].map((q) => ui.last![q] + (t.p[q] - ui.last![q]) * (i / k)) as [number, number, number];
    out.push(...paintDabs(b, ctx.skin(), p, t.n, layer, t.first || b.tool === 'drip', Math.random));
  }
  ui.last = t.p;
  if (r.paint.length + out.length > LIMITS.paint) { if (t.first) ctx.toast('颜料用完了，先擦掉一些'); return; }
  r.paint.push(...out);
  ctx.lay(out);
}
