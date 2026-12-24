// DIY step: the crunchy coats. Each layer has its own material, sliders and place; the coating tools work on the toy
// itself and change one layer where they pass: how thick it is, of what, or whether there is any.
import { h, slider, range } from './dom';
import { color } from './colorpick';
import { options, picker } from './pictures';
import type { PanelCtx, Touch } from './ctx';
import { COAT_TOOLS, COLOR_MODES, COVERAGE, TWO_COLORS } from '../game/choices';
import { coatDabs, type CoatBrush, type CoatTool } from '../game/brushes';
import { SHELLS, type SHELL_ADV_KEYS, type ShellType } from '../physics/materials';
import { LIMITS, SHELL_TYPES, defaultShell, type ColorMode, type ShellLayer } from '../game/recipe';

export const SHELL_SLIDERS: ['hardness' | 'thickness' | 'brittle' | 'tough' | 'adhesion', string, string][] = [['hardness', '硬度', '越硬越脆响、越难压'], ['thickness', '厚度', '越厚越结实、声音越低'], ['brittle', '脆性', '越脆裂纹走得越快'], ['tough', '韧性', '越韧越不容易碎'], ['adhesion', '附着力', '越高碎片越难剥落']];
const SHELL_ADV: [(typeof SHELL_ADV_KEYS)[number], string, string][] = [
  ['strength', '断裂强度', '越高要越大的力才会裂'], ['energy', '断裂能', '越高裂纹越难延伸，碎片越大'], ['chip', '碎片大小', '越高崩下来的碎片越大'],
  ['rough', '表面粗糙', '越高越磨砂、摩擦声越明显'], ['gloss', '光泽', '越高越亮'], ['cure', '固化程度', '没固化好的壳又软又韧，几乎不脆'],
];

export interface ShellUi {
  /** Layer being edited (index into recipe.shells, innermost 0). */
  sel: number;
  on: boolean;
  /** The curing lamp is in hand. */
  lamp: boolean;
  coat: CoatBrush;
  /** Material a stroke coats with when there is no layer yet (the last one taken off, or sugar). */
  lastType: ShellType;
  last: [number, number, number] | null;
}
export const newShellUi = (): ShellUi => ({ sel: 0, on: false, lamp: false, coat: { tool: 'brush', size: 0.22, color: '#ff8fa6', amount: 0.5, th: 1.6, m: null }, lastType: 'sugar', last: null });

export function selLayer(ctx: PanelCtx, ui: ShellUi): ShellLayer | null {
  const L = ctx.recipe().shells;
  if (!L.length) return null;
  ui.sel = Math.min(Math.max(0, ui.sel), L.length - 1);
  return L[ui.sel];
}

/** The colouring of a coat or of the core: how it is coloured, one or two colours, and how clear it is. */
export function colouring(ctx: PanelCtx, get: () => { color: string; color2: string; mode: ColorMode }, label: string, clarity: { value: number; on: (v: number) => void }): HTMLElement {
  const c = get(), set = (fn: (q: { color: string; color2: string; mode: ColorMode }) => void, delay?: number) => ctx.edit(() => fn(get()), delay);
  return h('div', null,
    options('mode', COLOR_MODES.map(([id, name]) => ({ id, name, on: c.mode === id })), (id) => { set((q) => { q.mode = id as ColorMode; }, 60); ctx.rerender(); }, 'four'),
    h('div', { class: 'row' }, color(label, c.color, (v) => set((q) => { q.color = v; })), TWO_COLORS.includes(c.mode) ? color('第二种颜色', c.color2, (v) => set((q) => { q.color2 = v; })) : null),
    slider('透明度', clarity.value, clarity.on, '越高越透，能看见里面'));
}

export function shellPanel(ctx: PanelCtx, ui: ShellUi): HTMLElement {
  const r = ctx.recipe(), sl = selLayer(ctx, ui), set = (fn: (q: ShellLayer) => void, delay?: number) => ctx.edit((q) => { const s = q.shells[ui.sel]; if (s) fn(s); }, delay);
  const layers = h('div', { class: 'row layers' },
    ...r.shells.map((L, i) => h('button', { class: 'chip sac' + (i === ui.sel ? ' on' : ''), 'aria-pressed': String(i === ui.sel), onclick: () => { ui.sel = i; ctx.rerender(); } }, h('i', { style: `background:${L.color}` }), `第${i + 1}层 ${SHELLS[L.type].name}`)),
    r.shells.length < LIMITS.shells ? h('button', { class: 'chip', onclick: () => { ctx.edit((q) => { q.shells.push(defaultShell(sl?.type ?? ui.lastType, sl?.color ?? '#ff8fa6')); ui.sel = q.shells.length - 1; }); ctx.rerender(); } }, '+ 外面再裹一层') : null,
    sl ? h('button', { class: 'chip danger', onclick: () => { ui.lastType = sl.type; ctx.edit((q) => { dropLayer(q, ui.sel); }); ctx.rerender(); } }, '去掉这层') : null);
  return h('div', null,
    h('p', { class: 'lead' }, '给它裹脆壳，可以一层一层往外裹。每层有自己的裂纹网络：外层碎了，里层不一定碎。'),
    layers,
    !sl ? h('p', { class: 'lead' }, '现在没有壳：软软的直接捏。点「外面再裹一层」开始裹壳，或拿起下面的工具只涂一部分。') : h('div', null,
      options('shell', SHELL_TYPES.map((id) => ({ id, name: SHELLS[id].name, on: id === sl.type })), (id) => { set((q) => { q.type = id as ShellType; if (id === 'rainbow') q.mode = 'rainbow'; }); ctx.rerender(); }),
      h('h3', null, '裹在哪里'),
      options('cover', COVERAGE.map(([id, name]) => ({ id, name, on: sl.coverage === id })), (id) => { set((q) => { q.coverage = id as ShellLayer['coverage']; }); if (id === 'painted') ui.on = true; ctx.rerender(); }, 'four'),
      sl.coverage === 'top' || sl.coverage === 'bottom' ? slider('覆盖高度', sl.cover, (v) => set((q) => { q.cover = v; })) : null),
    h('h3', null, '在捏捏上动手涂'),
    options('coat', COAT_TOOLS.map(([id, name, tip]) => ({ id, name, tip, on: ui.on && ui.coat.tool === id })), (id) => { ui.on = !(ui.on && ui.coat.tool === id); ui.lamp = false; ui.coat.tool = id as CoatTool; ctx.rerender(); }, 'five'),
    h('p', { class: 'small' }, ui.on ? COAT_TOOLS.find(([id]) => id === ui.coat.tool)![2] + '。在捏捏上按住拖动；再点一次放下工具。' : '拿起一个工具，就能让不同位置的壳厚度、材质和颜色都不一样。'),
    ui.on ? h('div', { class: 'part' },
      range('工具大小', ui.coat.size, 0.08, 0.48, (v) => { ui.coat.size = v; }),
      ui.coat.tool === 'brush' || ui.coat.tool === 'spray' ? slider('用量', ui.coat.amount, (v) => { ui.coat.amount = v; }, '每刷一下留下多少') : null,
      ui.coat.tool === 'spatula' || ui.coat.tool === 'roller' ? range('抹成多厚', ui.coat.th, 0.3, 2.4, (v) => { ui.coat.th = v; }, (v) => `${v.toFixed(1)}×`, '相对这一层原来的厚度') : null,
      ui.coat.tool === 'wipe' ? null : color('涂料颜色', ui.coat.color, (v) => { ui.coat.color = v; }),
      ui.coat.tool === 'wipe' ? null : picker('涂料材质', 'shell', [['', [...SHELL_TYPES.map((id) => ({ id, name: SHELLS[id].name + (id === sl?.type ? '（这层的）' : ''), on: id === (ui.coat.m ?? sl?.type ?? ui.lastType) }))]]], (id) => { ui.coat.m = id === sl?.type ? null : (id as ShellType); if (!sl) ui.lastType = id as ShellType; ctx.rerender(); })) : null,
    sl?.strokes.length ? h('div', { class: 'row' }, h('button', { class: 'chip', onclick: () => { set((q) => { q.strokes = []; }); ctx.rerender(); ctx.toast('这层手涂的部分已清掉'); } }, `清掉手涂的（${sl.strokes.length} 笔）`)) : null,
    !sl ? null : h('div', null,
      h('h3', null, '颜色'),
      colouring(ctx, () => ctx.recipe().shells[ui.sel], '壳色', { value: sl.sliders.clarity ?? 0.5, on: (v) => set((q) => { q.sliders.clarity = v; }) }),
      h('h3', null, '手感和碎法'),
      ...SHELL_SLIDERS.map(([k, label, tip]) => slider(label, sl.sliders[k], (v) => set((q) => { q.sliders[k] = v; }), tip)),
      h('div', { class: 'row' },
        h('button', { class: 'chip' + (ui.lamp ? ' on' : ''), 'aria-pressed': String(ui.lamp), title: '移到捏捏上方按住照', onclick: () => { ui.lamp = !ui.lamp; ui.on = false; if (ui.lamp && (sl.sliders.cure ?? 1) >= 1) ctx.toast('这层已经固化好了'); ctx.rerender(); } }, ui.lamp ? '放下固化灯' : '拿起固化灯'),
        (sl.sliders.cure ?? 1) >= 1 ? h('button', { class: 'chip', title: '刚裹上还没干：软软的，几乎不脆', onclick: () => { set((q) => { q.sliders.cure = 0.2; }); ctx.rerender(); } }, '变回没干的') : h('span', { class: 'small' }, `固化了 ${Math.round((sl.sliders.cure ?? 1) * 100)}%，照一照会变脆`)),
      ui.sel > 0 ? slider('层间附着', sl.glue, (v) => set((q) => { q.glue = v; }), '和里面一层粘得多牢：低了整片剥离，高了会把里层一起带裂') : null,
      ...(ctx.advanced ? SHELL_ADV.map(([k, label, tip]) => slider(label, sl.sliders[k] ?? (k === 'cure' ? 1 : 0.5), (v) => set((q) => { q.sliders[k] = v; }), tip)) : [])));
}

/** Takes a layer off; what was painted on it goes with it, and paint on outer layers stays with them. */
export function dropLayer(q: { shells: ShellLayer[]; paint: { layer: number }[] }, i: number): void {
  q.shells.splice(i, 1);
  const keep = q.paint.filter((d) => d.layer !== i);
  for (const d of keep) if (d.layer > i) d.layer--;
  q.paint.length = 0; q.paint.push(...(keep as never[]));
}

/** The coating tool in hand, at a place on the toy. */
export function coatAt(ctx: PanelCtx, ui: ShellUi, t: Touch): void {
  const b = ui.coat;
  // Another dab only once the tool has moved on; a spray keeps coming.
  if (!t.first && b.tool !== 'spray' && ui.last && Math.hypot(t.p[0] - ui.last[0], t.p[1] - ui.last[1], t.p[2] - ui.last[2]) < b.size * 0.3) return;
  ui.last = t.p;
  const had = ctx.recipe().shells.length;
  if (!had && b.tool === 'wipe') { ctx.toast('这里没有壳可以擦'); return; }
  if (had && ctx.recipe().shells[Math.min(ui.sel, had - 1)].strokes.length >= LIMITS.strokes - 6) { ctx.toast('这层已经涂满了'); return; }
  ctx.edit((q) => {
    if (!q.shells.length) { q.shells.push({ ...defaultShell(ui.lastType, b.color), coverage: 'painted' }); ui.sel = 0; }
    q.shells[Math.min(ui.sel, q.shells.length - 1)].strokes.push(...coatDabs(b, t.p, t.n, t.across, Math.random));
  }, -260);
}
