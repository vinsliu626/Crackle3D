// DIY step: decorations on the outside. Tap to stick them on, tap one to pick it up again, drag to move it. How well
// they are glued decides what it takes to get them off.
import { h, slider, range, toggleRow } from './dom';
import { color } from './colorpick';
import { options } from './pictures';
import type { PanelCtx, Touch } from './ctx';
import { ADORN, FACES } from '../game/choices';
import { decorAt, mirrored, type DecorBrush, type Skin } from '../game/brushes';
import { DECOR } from '../game/decorkinds';
import { LIMITS, type DecorKind, type FaceKind, type Placed } from '../game/recipe';

export interface AdornUi {
  brush: DecorBrush;
  /** Picked up: index into recipe.decor.placed. */
  sel: number | null;
}
export const newAdornUi = (): AdornUi => ({ brush: { kind: 'star', size: 1, color: DECOR.star.color, rot: 0, attach: 0.6, count: 1, spread: 0.45, mirror: false }, sel: null });
const TURN = (v: number) => `${Math.round((v * 180) / Math.PI)}°`;

export interface AdornCtx extends PanelCtx { skin(): Skin }

export function adornPanel(ctx: AdornCtx, ui: AdornUi): HTMLElement {
  const r = ctx.recipe(), b = ui.brush, list = r.decor.placed, n = list.filter((p) => p.nx !== undefined).length;
  if (ui.sel !== null && list[ui.sel]?.nx === undefined) ui.sel = null;
  const s = ui.sel === null ? null : list[ui.sel], set = (fn: (p: Placed) => void) => ctx.edit((q) => { const p = ui.sel === null ? null : q.decor.placed[ui.sel]; if (p) fn(p); }, 30);
  return h('div', null,
    h('p', { class: 'lead' }, '选一种，点捏捏贴上去；点已经贴好的可以拿起来调整，按住拖动能挪位置。'),
    options('adorn', ADORN.map(([id, name]) => ({ id, name, on: !s && b.kind === id })), (id) => { const k = id as DecorKind; b.kind = k; b.color = DECOR[k].color; b.mirror = !!DECOR[k].pair; b.count = k === 'glitter' ? 14 : k === 'sprinkle' ? 10 : 1; ui.sel = null; ctx.rerender(); }),
    s ? h('div', { class: 'part' },
      h('h3', null, `拿着：${DECOR[s.kind].name}`),
      range('大小', s.s, 0.4, 2.4, (v) => set((p) => { p.s = v; })), range('旋转', norm(s.rot), -Math.PI, Math.PI, (v) => set((p) => { p.rot = v; }), TURN),
      slider('粘多牢', s.attach ?? 0.6, (v) => set((p) => { p.attach = v; }), '低了一捏就掉，高了要很用力才扯得下来'),
      h('div', { class: 'row' }, color('颜色', s.color, (v) => set((p) => { p.color = v; })),
        h('button', { class: 'chip', onclick: () => { ctx.edit((q) => { const m = mirrored(s, ctx.skin()); if (m && q.decor.placed.length < LIMITS.placed) q.decor.placed.push(m); else ctx.toast('它就在正中间，不用镜像'); }, 0); ctx.rerender(); } }, '对面也贴一个'),
        h('button', { class: 'chip danger', onclick: () => { ctx.edit((q) => { q.decor.placed.splice(ui.sel!, 1); }, 0); ui.sel = null; ctx.rerender(); } }, '拿掉'),
        h('button', { class: 'chip', onclick: () => { ui.sel = null; ctx.rerender(); } }, '放好了')))
      : h('div', { class: 'part' },
        range('大小', b.size, 0.4, 2.4, (v) => { b.size = v; }), b.count > 1 ? null : range('旋转', b.rot, -Math.PI, Math.PI, (v) => { b.rot = v; }, TURN),
        range('一次几个', b.count, 1, 30, (v) => { const was = b.count > 1; b.count = Math.round(v); if (was !== b.count > 1) ctx.rerender(); }, (v) => String(Math.round(v))),
        b.count > 1 ? range('撒多开', b.spread, 0.1, 1, (v) => { b.spread = v; }) : null,
        slider('粘多牢', b.attach, (v) => { b.attach = v; }, '低了一捏就掉，高了要很用力才扯得下来'),
        color('颜色', b.color, (v) => { b.color = v; }),
        toggleRow('左右各贴一份', b.mirror, (v) => { b.mirror = v; })),
    h('div', { class: 'row' }, h('span', { class: 'small' }, `已贴 ${n} 个，最多 ${LIMITS.placed} 个`),
      n ? h('button', { class: 'chip danger', onclick: () => { ctx.edit((q) => { q.decor.placed = q.decor.placed.filter((p) => p.nx === undefined); }, 0); ui.sel = null; ctx.rerender(); ctx.toast('都拿掉了，可以撤销'); } }, '全部拿掉') : null),
    h('h3', null, '画一张小脸'),
    options('face', FACES.map(([id, name]) => ({ id, name, on: r.decor.face === id })), (id) => { ctx.edit((q) => { q.decor.face = id as FaceKind; }); ctx.rerender(); }));
}
const norm = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/** A tap or drag on the toy while decorating. */
export function adornAt(ctx: AdornCtx, ui: AdornUi, t: Touch): void {
  const list = ctx.recipe().decor.placed;
  if (t.first) {
    // On one that is there: pick it up.
    let best = -1, bd = Infinity;
    list.forEach((p, i) => { if (p.nx === undefined || p.kind === 'glitter') return; const d = Math.hypot(p.x - t.p[0], p.y - t.p[1], p.z - t.p[2]) / Math.max(0.07, DECOR[p.kind].size * p.s); if (d < 0.85 && d < bd) { bd = d; best = i; } });
    if (best >= 0) { if (ui.sel !== best) { ui.sel = best; ctx.rerender(); } return; }
    if (ui.sel !== null) { ui.sel = null; }
    const add = decorAt(ui.brush, ctx.skin(), t.p, t.n, Math.random);
    if (list.length + add.length > LIMITS.placed) { ctx.toast(`最多贴 ${LIMITS.placed} 个`); ctx.rerender(); return; }
    ctx.edit((q) => { q.decor.placed.push(...add); }, 0);
    // A single one stays in hand, so it can be dragged into place at once.
    if (ui.brush.count <= 1 && !ui.brush.mirror) ui.sel = list.length - 1;
    ctx.rerender();
    return;
  }
  if (ui.sel === null) return;
  ctx.edit((q) => { const p = q.decor.placed[ui.sel!]; if (p) { [p.x, p.y, p.z] = t.p; [p.nx, p.ny, p.nz] = t.n; } }, 30);
}
