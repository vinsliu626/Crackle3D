// DIY filling step: sacs of filling inside the core. Each sac is an independent pocket with its own filling, place,
// size and wall; the numbers go straight into the solver (resolveFilling, buildStructure), and clicking the toy moves
// the selected sac there. The toy is drawn see-through in this step so the sacs can be seen.
import { h, slider, color, range } from './dom';
import { FILLINGS, FILLING_TYPES, resolveFilling, type FillingKind, type FillingType, type FillingSliders } from '../physics/materials';
import { LIMITS, defaultCapsule, type Capsule, type Recipe } from '../game/recipe';
import type { Bounds } from '../geometry/tetmesh';

export interface FillUi {
  sel: number;
  /** How far in a click puts the sac: 0 = right under the surface, 1 = the middle of the toy. */
  depth: number;
  /** See-through view. */
  xray: boolean;
}
export const newFillUi = (): FillUi => ({ sel: 0, depth: 0.65, xray: true });

export interface FillCtx {
  recipe(): Recipe;
  edit(fn: (r: Recipe) => void, delay?: number): void;
  rerender(): void;
  toast(msg: string): void;
  bounds(): Bounds;
  setXray(on: boolean): void;
  advanced: boolean;
}

const KINDS: [FillingKind, string][] = [['liquid', '液体'], ['semi', '半流体'], ['grain', '颗粒'], ['special', '惊喜'], ['gas', '空气']];
const REBUILD = 260;
const MAIN: [keyof FillingSliders, string, string][] = [
  ['fill', '填充量', '越满越鼓；没装满的部分是空气，捏起来更软'],
  ['visc', '黏稠度', '越稠流得越慢，越容易挂在捏捏上'],
  ['pressure', '内部压力', '越高越鼓，破的时候喷得越急'],
  ['burst', '破裂门槛', '越低越容易爆浆；拉满后徒手很难捏破'],
];
const MORE: [keyof FillingSliders, string, string][] = [
  ['wall', '囊壁厚度', '越厚越硬、越不容易破'], ['speed', '流动速度', '破了以后往外流的快慢'], ['clarity', '浓度', '越低越透明'],
];

/** One-tap starting points; every value can be changed afterwards. */
const QUICK: [string, (B: Bounds) => Capsule[]][] = [
  ['草莓爆浆', (B) => [make(B, 'jam', { fill: 0.95, pressure: 0.5, burst: 0.3 })]],
  ['蜂蜜流心', (B) => [make(B, 'honey', { fill: 0.95, visc: 0.4, burst: 0.35 })]],
  ['双层流心', (B) => [{ ...make(B, 'creamfill', { fill: 0.95, visc: 0.3, pressure: 0.5, burst: 0.3 }), inner: { type: 'chocosauce', color: FILLINGS.chocosauce.color, ratio: 0.62 } }]],
  ['彩珠炸弹', (B) => [make(B, 'beadsfill', { fill: 1, pressure: 0.6, burst: 0.25 })]],
  ['隐藏爱心', (B) => [make(B, 'hiddenheart', { fill: 1, pressure: 0.4, burst: 0.3 })]],
  ['两个小囊', (B) => {
    const dx = (B.max[0] - B.min[0]) * 0.2;
    return [{ ...make(B, 'jam', { burst: 0.3 }, 0.62), x: -dx }, { ...make(B, 'blueberry', { burst: 0.3 }, 0.62), x: dx }];
  }],
];

function center(B: Bounds): [number, number, number] { return [(B.min[0] + B.max[0]) / 2, (B.min[1] + B.max[1]) / 2, (B.min[2] + B.max[2]) / 2]; }
/** A sac that fits the toy: half of its smallest half-extent. */
function fitRadius(B: Bounds): number { return Math.max(0.2, Math.min(B.max[0] - B.min[0], B.max[1] - B.min[1], B.max[2] - B.min[2]) * 0.3); }
function make(B: Bounds, type: FillingType, s: Partial<FillingSliders> = {}, k = 1): Capsule {
  const [x, y, z] = center(B), c = defaultCapsule(type, x, y, z, fitRadius(B) * k);
  Object.assign(c.sliders, s);
  return c;
}

function typePick(value: FillingType, on: (t: FillingType) => void, label: string): HTMLSelectElement {
  const s = h('select', { 'aria-label': label, onchange: (e: Event) => on((e.target as HTMLSelectElement).value as FillingType) },
    ...KINDS.map(([k, name]) => h('optgroup', { label: name }, ...FILLING_TYPES.filter((t) => FILLINGS[t].kind === k).map((t) => h('option', { value: t }, FILLINGS[t].name)))));
  s.value = value;
  return s;
}

export function fillPanel(ctx: FillCtx, ui: FillUi, notes: HTMLElement): HTMLElement {
  const r = ctx.recipe(), L = r.fillings, B = ctx.bounds();
  ui.sel = Math.min(Math.max(0, ui.sel), Math.max(0, L.length - 1));
  const c = L[ui.sel];
  const set = (fn: (q: Capsule) => void, delay = REBUILD) => ctx.edit((q) => { const k = q.fillings[ui.sel]; if (k) fn(k); }, delay);
  const add = (list: Capsule[]) => {
    if (L.length + list.length > LIMITS.fillings) { ctx.toast(`最多 ${LIMITS.fillings} 个夹心`); return; }
    const placed = L.length && list.length === 1 ? [beside(B, L, list[0])] : list;
    ctx.edit((q) => { q.fillings.push(...placed); }, 50);
    ui.sel = L.length - 1;
    ctx.rerender();
  };
  return h('div', null,
    h('p', { class: 'lead' }, '在内芯里注入夹心。用力捏到囊壁撑不住就会爆浆；外面的壳没裂开时，夹心流不出来。这一步可以跳过。'),
    h('div', { class: 'chips' }, ...QUICK.map(([name, mk]) => h('button', { class: 'chip', onclick: () => add(mk(B)) }, name))),
    L.length ? h('div', { class: 'row sacs' }, ...L.map((k, i) => h('button', { class: 'chip sac' + (i === ui.sel ? ' on' : ''), 'aria-pressed': String(i === ui.sel), onclick: () => { ui.sel = i; ctx.rerender(); } },
      h('i', { style: `background:${k.color}` }), `${i + 1} ${FILLINGS[k.type].name}`))) : h('p', { class: 'small' }, '现在是实心的。点上面任意一个开始，或自己加一个。'),
    h('div', { class: 'row' },
      L.length < LIMITS.fillings ? h('button', { class: 'chip', onclick: () => add([make(B, 'jam')]) }, '+ 注入一个夹心') : h('p', { class: 'small' }, `最多 ${LIMITS.fillings} 个夹心`),
      h('button', { class: 'chip' + (ui.xray ? ' on' : ''), 'aria-pressed': String(ui.xray), title: '把内芯画成半透明，看清里面的夹心', onclick: () => { ui.xray = !ui.xray; ctx.setXray(ui.xray); ctx.rerender(); } }, '透视')),
    notes,
    c ? editor(ctx, ui, c, set, B) : null);
}

function editor(ctx: FillCtx, ui: FillUi, c: Capsule, set: (fn: (q: Capsule) => void, delay?: number) => void, B: Bounds): HTMLElement {
  const f = resolveFilling(c.type, c.sliders), lim: [number, number] = [0.15, Math.max(0.5, Math.max(B.max[0] - B.min[0], B.max[1] - B.min[1]) * 0.45)];
  const size = Math.cbrt(c.rx * c.ry * c.rz), clampR = (v: number) => Math.min(1.2, Math.max(0.12, v));
  const pct = (v: number, lo: number, hi: number) => `${Math.round(((v - lo) / (hi - lo)) * 100)}%`;
  return h('div', { class: 'part' },
    h('div', { class: 'row' },
      typePick(c.type, (t) => { set((q) => { q.type = t; q.color = FILLINGS[t].color; if (FILLINGS[t].kind === 'gas') q.inner = null; }, 50); ctx.rerender(); }, '夹心种类'),
      color('颜色', c.color, (v) => set((q) => { q.color = v; })),
      h('button', { class: 'chip danger', onclick: () => { ctx.edit((r) => { r.fillings.splice(ui.sel, 1); }, 50); ctx.rerender(); } }, '去掉')),
    h('p', { class: 'small' }, '直接点或拖捏捏，可以把它移到手指下面。'),
    slider('埋多深', ui.depth, (v) => { ui.depth = v; }, '点捏捏时放进去的深度：0 贴着表面，100 在正中间'),
    range('大小', Math.min(lim[1], Math.max(lim[0], size)), lim[0], lim[1], (v) => set((q) => { const k = v / Math.cbrt(q.rx * q.ry * q.rz); q.rx = clampR(q.rx * k); q.ry = clampR(q.ry * k); q.rz = clampR(q.rz * k); })),
    ...(ctx.advanced ? [
      range('宽', c.rx, 0.12, 1.2, (v) => set((q) => { q.rx = v; })), range('高', c.ry, 0.12, 1.2, (v) => set((q) => { q.ry = v; })), range('厚', c.rz, 0.12, 1.2, (v) => set((q) => { q.rz = v; })),
      range('左右', c.x, B.min[0], B.max[0], (v) => set((q) => { q.x = v; }), (v) => pct(v, B.min[0], B.max[0])),
      range('上下', c.y, B.min[1], B.max[1], (v) => set((q) => { q.y = v; }), (v) => pct(v, B.min[1], B.max[1])),
      range('前后', c.z, B.min[2], B.max[2], (v) => set((q) => { q.z = v; }), (v) => pct(v, B.min[2], B.max[2])),
    ] : []),
    ...(f.gas ? MAIN.filter(([k]) => k === 'pressure' || k === 'burst') : MAIN).map(([k, label, tip]) => slider(label, c.sliders[k], (v) => set((q) => { q.sliders[k] = v; }), tip)),
    ...(ctx.advanced ? MORE.map(([k, label, tip]) => slider(label, c.sliders[k], (v) => set((q) => { q.sliders[k] = v; }), tip)) : []),
    f.gas ? null : h('div', { class: 'row' },
      h('button', { class: 'chip' + (c.inner ? ' on' : ''), 'aria-pressed': String(!!c.inner), onclick: () => {
        set((q) => { q.inner = q.inner ? null : { type: q.type === 'creamfill' ? 'chocosauce' : 'creamfill', color: FILLINGS[q.type === 'creamfill' ? 'chocosauce' : 'creamfill'].color, ratio: 0.6 }; }, 50); ctx.rerender();
      } }, '中间再包一种'),
      c.inner ? typePick(c.inner.type, (t) => { set((q) => { if (q.inner) { q.inner.type = t; q.inner.color = FILLINGS[t].color; } }, 50); ctx.rerender(); }, '中间那层的种类') : null,
      c.inner ? color('颜色', c.inner.color, (v) => set((q) => { if (q.inner) q.inner.color = v; })) : null),
    c.inner ? range('中间大小', c.inner.ratio, 0.3, 0.8, (v) => set((q) => { if (q.inner) q.inner.ratio = v; }), (v) => `${Math.round(v * 100)}%`) : null,
    ctx.advanced ? h('div', { class: 'resolved', title: '物理求解器实际使用的参数' }, h('span', { class: 'small' }, '求解器参数'),
      h('dl', null, ...([['流动性', f.conduct.toFixed(2)], ['屈服压强', f.yieldP.toFixed(3)], ['破裂压强', f.burstP.toFixed(3)], ['液体占比', `${Math.round(f.fill * 100)}%`], ['过量填充', `${Math.round((f.overfill - 1) * 100)}%`], ['密度', f.density.toFixed(2)]] as [string, string][]).flatMap(([k, v]) => [h('dt', null, k), h('dd', null, v)]))) : null);
}

/** Another sac in a toy that already has some: smaller, at the free spot farthest from the others. */
function beside(B: Bounds, others: readonly Capsule[], c: Capsule): Capsule {
  const k = 0.65, [cx, cy, cz] = center(B), half = [0, 1, 2].map((q) => (B.max[q] - B.min[q]) / 2);
  const spots = [[0, 0, 0], [-1, 0, 0], [1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]].map((d) => [cx + d[0] * half[0] * 0.5, cy + d[1] * half[1] * 0.5, cz + d[2] * half[2] * 0.5]);
  const room = (p: number[]) => Math.min(...others.map((o) => Math.hypot(p[0] - o.x, p[1] - o.y, p[2] - o.z) - Math.max(o.rx, o.ry, o.rz)));
  const best = spots.reduce((a, b) => (room(b) > room(a) + 1e-6 ? b : a));
  return { ...c, x: best[0], y: best[1], z: best[2], rx: c.rx * k, ry: c.ry * k, rz: c.rz * k };
}

let refresh = 0;
/** Moves the selected sac under a point clicked on the toy (rest space). */
export function placeSac(ctx: FillCtx, ui: FillUi, x: number, y: number, z: number): void {
  if (!ctx.recipe().fillings[ui.sel]) { ctx.toast('先加一个夹心，再点捏捏决定放在哪里'); return; }
  const [cx, cy, cz] = center(ctx.bounds());
  ctx.edit((r) => {
    const q = r.fillings[ui.sel];
    if (!q) return;
    // Along the line to the middle: at least the sac's own radius below the surface, so it is not cut off.
    const l = Math.hypot(cx - x, cy - y, cz - z) || 1, k = Math.min(1, Math.max(Math.min(1, (Math.min(q.rx, q.ry, q.rz) * 0.9) / l), ui.depth));
    q.x = x + (cx - x) * k; q.y = y + (cy - y) * k; q.z = z + (cz - z) * k;
  }, 90);
  // The position sliders follow once the finger rests.
  if (ctx.advanced) { window.clearTimeout(refresh); refresh = window.setTimeout(ctx.rerender, 220); }
}
