// DIY step 1: the mold. Presets, shape edits (size, roundness, pour level, merged / carved shapes, sculpting on the
// toy itself) and a freehand 2D outline that becomes a thick 3D mold. Every edit changes the recipe's mold spec;
// the spec is rebuilt by the standard pipeline (build worker), checked, and simulated like any preset.
import { h, range, slider, toggleRow, seg } from './dom';
import { options, shapes } from './pictures';
import { MOLDS, SERIES_NAMES, type Series } from '../geometry/molds';
import { compileMold, outlineProblem, resampleOutline } from '../geometry/moldspec';
import { LIMITS, defaultMoldEdit, type Recipe, type MoldPart, type PartShape } from '../game/recipe';
import type { Bounds } from '../geometry/tetmesh';

export type MoldTab = 'preset' | 'shape' | 'draw';

export interface MoldUi {
  tab: MoldTab;
  sculpt: { on: boolean; dent: boolean; size: number; strength: number; last: [number, number, number] | null };
  /** The knife is in hand: a line drawn over the toy cuts the mold there. */
  knife: boolean;
  /** Draw the right half only and mirror it. */
  drawSym: boolean;
}

export interface MoldCtx {
  recipe(): Recipe;
  /** Applies a preset mold (replaces the recipe). */
  pickPreset(id: string): void;
  /** Records an undo step, runs the edit and previews it (rebuild after `delay` ms of quiet). */
  edit(fn: (r: Recipe) => void, delay?: number): void;
  rerender(): void;
  toast(msg: string): void;
}

export const newMoldUi = (): MoldUi => ({ tab: 'preset', sculpt: { on: false, dent: false, size: 0.26, strength: 0.16, last: null }, knife: false, drawSym: true });

const SHAPES: [PartShape, string][] = [['sphere', '球'], ['ellipsoid', '椭球'], ['box', '圆角方块'], ['cylinder', '圆柱'], ['capsule', '胶囊'], ['torus', '圆环']];
const REBUILD = 380;

export function moldPanel(ctx: MoldCtx, ui: MoldUi): HTMLElement {
  const r = ctx.recipe();
  const tabs = seg([['preset', '预设模具'], ['shape', '调整形状'], ['draw', '自己画']] as const, ui.tab, (t) => { ui.tab = t; ui.sculpt.on = ui.knife = false; ctx.rerender(); });
  let body: HTMLElement;
  if (ui.tab === 'preset') {
    const box = h('div', { class: 'molds' });
    for (const series of Object.keys(SERIES_NAMES) as Series[]) {
      box.append(h('h3', null, SERIES_NAMES[series]));
      box.append(options('mold', MOLDS.filter((m) => m.series === series).map((m) => ({ id: m.id, name: m.name, on: m.id === r.mold })), (id) => ctx.pickPreset(id)));
    }
    body = h('div', null, h('p', { class: 'lead' }, '选一个模具。之后可以在「调整形状」里拼接、雕刻，或者「自己画」一个。'), box);
  } else if (ui.tab === 'shape') body = shapeTab(ctx, ui, r);
  else body = drawTab(ctx, ui, r);
  return h('div', null, tabs, body);
}

function shapeTab(ctx: MoldCtx, ui: MoldUi, r: Recipe): HTMLElement {
  const e = r.moldEdit;
  const x = (v: number) => `×${v.toFixed(2)}`;
  const parts = h('div', { class: 'parts' }, ...e.parts.map((p, i) => partRow(ctx, p, i)));
  const sc = ui.sculpt;
  return h('div', null,
    h('p', { class: 'lead' }, r.mold === 'custom' ? '自己画的模具：也可以继续拼形状、雕刻。' : '在预设模具的基础上改。改完会重新生成软体网格和脆壳碎片网络。'),
    range('宽', e.sx, 0.5, 1.6, (v) => ctx.edit((q) => { q.moldEdit.sx = v; }, REBUILD), x),
    range('高', e.sy, 0.5, 1.6, (v) => ctx.edit((q) => { q.moldEdit.sy = v; }, REBUILD), x),
    range('厚', e.sz, 0.5, 1.6, (v) => ctx.edit((q) => { q.moldEdit.sz = v; }, REBUILD), x),
    slider('圆润', e.round, (v) => ctx.edit((q) => { q.moldEdit.round = v; }, REBUILD), '把棱角和缝隙磨圆'),
    range('倒模量', e.fill, 0.35, 1, (v) => ctx.edit((q) => { q.moldEdit.fill = v; }, REBUILD), (v) => `${Math.round(v * 100)}%`, '没倒满的模具，捏捏顶上是平的'),
    toggleRow('左右对称（雕刻和拼接对两边都生效）', e.sym, (v) => ctx.edit((q) => { q.moldEdit.sym = v; }, REBUILD)),
    h('h3', null, '切割刀'),
    h('p', { class: 'small' }, ui.knife ? '按住鼠标或手指，从捏捏的一边划到另一边：顺着你看的方向一刀切平，小的那块掉下来。' : '拿起刀，在捏捏上划一条线就切掉一块。'),
    h('div', { class: 'row' },
      h('button', { class: 'chip' + (ui.knife ? ' on' : ''), 'aria-pressed': String(ui.knife), onclick: () => { ui.knife = !ui.knife; sc.on = false; ctx.rerender(); } }, ui.knife ? '放下切割刀' : '拿起切割刀'),
      e.cuts.length ? h('button', { class: 'chip', onclick: () => { ctx.edit((q) => { q.moldEdit.cuts.pop(); }, 50); ctx.rerender(); } }, `接回最后一刀（${e.cuts.length}）`) : null),
    h('h3', null, '拼接形状'),
    parts,
    e.parts.length < LIMITS.parts ? h('button', { class: 'chip', onclick: () => {
      ctx.edit((q) => { q.moldEdit.parts.push({ shape: 'sphere', op: 'add', x: 0, y: Math.min(2.4, 1.6 * q.moldEdit.sy), z: 0, a: 0.4, b: 0.4, c: 0.4, k: 0.15 }); }, 50);
      ctx.rerender();
    } }, '+ 加一个形状') : h('p', { class: 'small' }, `最多 ${LIMITS.parts} 个形状`),
    h('h3', null, '雕刻'),
    h('p', { class: 'small' }, '打开后在捏捏上点或拖：鼓起或压凹那里的形状（不是按压，是改模具）。'),
    h('div', { class: 'row' },
      h('button', { class: 'chip' + (sc.on ? ' on' : ''), onclick: () => { sc.on = !sc.on; ui.knife = false; sc.last = null; ctx.rerender(); } }, sc.on ? '雕刻开' : '雕刻关'),
      seg([['up', '鼓起'], ['dent', '压凹']] as const, sc.dent ? 'dent' : 'up', (v) => { sc.dent = v === 'dent'; ctx.rerender(); }),
      e.bumps.length ? h('button', { class: 'chip', onclick: () => { ctx.edit((q) => { q.moldEdit.bumps = []; }, 50); ctx.rerender(); } }, `清除雕刻（${e.bumps.length}）`) : null),
    range('雕刻大小', sc.size, 0.1, 0.5, (v) => { sc.size = v; }),
    range('雕刻力度', sc.strength, 0.04, 0.35, (v) => { sc.strength = v; }),
    h('button', { class: 'chip', onclick: () => { ctx.edit((q) => { const o = q.moldEdit.outline; q.moldEdit = { ...defaultMoldEdit(), outline: o, depth: q.moldEdit.depth }; }, 50); ctx.rerender(); } }, '恢复原始形状'));
}

function partRow(ctx: MoldCtx, p: MoldPart, i: number): HTMLElement {
  const set = (fn: (q: MoldPart) => void, delay = REBUILD) => ctx.edit((r) => { const q = r.moldEdit.parts[i]; if (q) fn(q); }, delay);
  const two = p.shape === 'ellipsoid' || p.shape === 'box' || p.shape === 'cylinder' || p.shape === 'capsule' || p.shape === 'torus';
  const three = p.shape === 'ellipsoid' || p.shape === 'box';
  return h('div', { class: 'part' },
    shapes(SHAPES, '', p.shape, (v) => { set((q) => { q.shape = v; }, 50); ctx.rerender(); }),
    h('div', { class: 'row' },
      seg([['add', '加上'], ['sub', '挖掉']] as const, p.op, (v) => { set((q) => { q.op = v; }, 50); ctx.rerender(); }),
      h('button', { class: 'chip danger', onclick: () => { ctx.edit((r) => { r.moldEdit.parts.splice(i, 1); }, 50); ctx.rerender(); } }, '删除')),
    range('左右', p.x, -1.2, 1.2, (v) => set((q) => { q.x = v; })),
    range('上下', p.y, -0.1, 2.4, (v) => set((q) => { q.y = v; })),
    range('前后', p.z, -1.2, 1.2, (v) => set((q) => { q.z = v; })),
    range(p.shape === 'torus' ? '环半径' : '大小', p.a, 0.1, 1, (v) => set((q) => { q.a = v; })),
    two ? range(p.shape === 'torus' ? '环粗细' : p.shape === 'capsule' || p.shape === 'cylinder' ? '长度' : '高', p.b, 0.1, 1, (v) => set((q) => { q.b = v; })) : null,
    three ? range('深', p.c, 0.1, 1, (v) => set((q) => { q.c = v; })) : null,
    range('接缝圆滑', p.k, 0, 0.5, (v) => set((q) => { q.k = v; })));
}

function drawTab(ctx: MoldCtx, ui: MoldUi, r: Recipe): HTMLElement {
  const e = r.moldEdit;
  const S = 280;
  const canvas = h('canvas', { width: S, height: S, class: 'outline-pad', 'aria-label': '画轮廓的画板' });
  const msg = h('p', { class: 'small' }, r.mold === 'custom' && e.outline.length ? '现在用的是你画的轮廓。再画一条会替换它。' : '按住拖动画一条闭合的轮廓（松手会自动连回起点）。');
  // Pad coordinates: x, y in -1..1 (y up); the toy stands on its lowest point.
  const toPad = (cx: number, cy: number): [number, number] => {
    const b = canvas.getBoundingClientRect();
    return [((cx - b.left) / b.width) * 2 - 1, 1 - ((cy - b.top) / b.height) * 2];
  };
  const g = canvas.getContext('2d')!;
  const draw = (pts: number[], live: boolean) => {
    g.clearRect(0, 0, S, S);
    g.strokeStyle = '#f2dde4'; g.lineWidth = 1;
    for (let i = 1; i < 8; i++) { const p = (i / 8) * S; g.beginPath(); g.moveTo(p, 0); g.lineTo(p, S); g.moveTo(0, p); g.lineTo(S, p); g.stroke(); }
    if (ui.drawSym) { g.strokeStyle = '#e8b4c4'; g.setLineDash([4, 4]); g.beginPath(); g.moveTo(S / 2, 0); g.lineTo(S / 2, S); g.stroke(); g.setLineDash([]); }
    if (pts.length < 4) return;
    g.beginPath();
    for (let i = 0; i < pts.length; i += 2) {
      const px = (pts[i] + 1) / 2 * S, py = (1 - pts[i + 1]) / 2 * S;
      if (i === 0) g.moveTo(px, py); else g.lineTo(px, py);
    }
    if (!live) g.closePath();
    g.fillStyle = live ? 'rgba(255,143,166,0.08)' : 'rgba(255,143,166,0.25)';
    g.fill();
    g.strokeStyle = '#ff6f91'; g.lineWidth = 3; g.lineJoin = 'round'; g.stroke();
  };
  draw(r.mold === 'custom' ? e.outline : [], false);
  let stroke: number[] | null = null;
  canvas.addEventListener('pointerdown', (ev) => {
    canvas.setPointerCapture(ev.pointerId);
    const [x, y] = toPad(ev.clientX, ev.clientY);
    stroke = [ui.drawSym ? Math.abs(x) : x, y];
    ev.preventDefault();
  });
  canvas.addEventListener('pointermove', (ev) => {
    if (!stroke) return;
    const [x, y] = toPad(ev.clientX, ev.clientY);
    const px = ui.drawSym ? Math.abs(x) : x;
    const n = stroke.length;
    if (Math.hypot(px - stroke[n - 2], y - stroke[n - 1]) < 0.02) return;
    stroke.push(Math.max(-1, Math.min(1, px)), Math.max(-1, Math.min(1, y)));
    draw(ui.drawSym ? mirrorHalf(stroke) : stroke, true);
  });
  const finish = () => {
    if (!stroke) return;
    const raw = ui.drawSym ? mirrorHalf(stroke) : stroke;
    stroke = null;
    const pts = resampleOutline(raw, LIMITS.outline);
    const problem = outlineProblem(pts);
    draw(pts, false);
    if (problem) { msg.textContent = `${problem}。`; msg.classList.add('warn'); return; }
    msg.textContent = '好了！正在把轮廓变成有厚度的模具……'; msg.classList.remove('warn');
    ctx.edit((q) => {
      q.mold = 'custom';
      q.moldEdit = { ...defaultMoldEdit(), outline: pts.map((v) => Math.round(v * 1000) / 1000), depth: q.moldEdit.depth, round: q.moldEdit.round, sym: ui.drawSym };
      q.name = q.name === '我的捏捏' || MOLDS.some((m) => m.name === q.name) ? '我画的捏捏' : q.name;
    }, 50);
  };
  canvas.addEventListener('pointerup', finish);
  canvas.addEventListener('pointercancel', () => { stroke = null; draw(r.mold === 'custom' ? e.outline : [], false); });
  const custom = r.mold === 'custom';
  return h('div', null,
    h('p', { class: 'lead' }, '画出捏捏的正面轮廓，它会被“吹”成一个有厚度、边缘圆润的 3D 模具。'),
    toggleRow('左右对称（只画右半边）', ui.drawSym, (v) => { ui.drawSym = v; ctx.rerender(); }),
    canvas, msg,
    slider('厚度', e.depth, (v) => ctx.edit((q) => { q.moldEdit.depth = v; }, custom ? REBUILD : 0), '越厚越像一个枕头，越薄越像一块饼干'),
    slider('圆润', e.round, (v) => ctx.edit((q) => { q.moldEdit.round = v; }, custom ? REBUILD : 0)),
    h('div', { class: 'row' },
      h('button', { class: 'chip', onclick: () => { draw([], false); msg.textContent = '画板已清空，画一条新的轮廓。'; msg.classList.remove('warn'); } }, '清空画板')));
}

/** A right-half stroke from the axis back to the axis, mirrored into a closed symmetric outline. */
function mirrorHalf(half: readonly number[]): number[] {
  const out = [...half];
  for (let i = half.length - 2; i >= 0; i -= 2) if (half[i] > 0.004) out.push(-half[i], half[i + 1]);
  return out;
}

/**
 * Sculpt stroke at a rest-space point on the current toy: adds a bump (or dent) in mold space.
 * `asset` is the bounds of the asset on screen (to undo the build's lift onto the table).
 */
export function sculptAt(ctx: MoldCtx, ui: MoldUi, assetBounds: Bounds, x: number, y: number, z: number): void {
  const sc = ui.sculpt, r = ctx.recipe();
  if (sc.last && Math.hypot(x - sc.last[0], y - sc.last[1], z - sc.last[2]) < sc.size * 0.55) return;
  if (r.moldEdit.bumps.length >= LIMITS.bumps) { ctx.toast(`雕刻最多 ${LIMITS.bumps} 处，先清除一些`); return; }
  sc.last = [x, y, z];
  const m = compileMold({ mold: r.mold, edit: r.moldEdit });
  const lift = m.bounds.min[1] - assetBounds.min[1];
  const e = r.moldEdit;
  // Bumps live in the mold's own space, before the stretch: undo the lift and the stretch.
  const bx = x / e.sx, by = (y + lift) / e.sy, bz = z / e.sz;
  ctx.edit((q) => { q.moldEdit.bumps.push({ x: bx, y: by, z: bz, r: sc.size, h: sc.dent ? -sc.strength : sc.strength }); }, 450);
  ctx.rerender();
}
