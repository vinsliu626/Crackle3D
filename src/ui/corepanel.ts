// DIY step 2: the core. A main material, up to three blended in by volume (the blend is interpolated into one
// material, see resolveCore), its sliders (basic + advanced), and regions of other materials inside the core (an
// outer band, a ball, a half). The numbers shown are the resolved solver parameters, so a blend visibly moves them.
import { h, slider, range } from './dom';
import { color } from './colorpick';
import { options, picker, shapes, type Option } from './pictures';
import { FILLERS, FILLER_ADV_KEYS, cured, resolveCore, type FillerType, type FillerSliders } from '../physics/materials';
import { COLOR_MODES } from '../game/choices';
import { FILLER_TYPES, LIMITS, type ColorMode, type Recipe, type CoreRegion, type RegionShape } from '../game/recipe';
import type { Bounds } from '../geometry/tetmesh';

export interface CoreCtx {
  recipe(): Recipe;
  edit(fn: (r: Recipe) => void, delay?: number): void;
  rerender(): void;
  /** Rest-space bounds of the toy on screen (for placing a ball region). */
  bounds(): Bounds;
  advanced: boolean;
}

export const FILLER_BASIC: [keyof FillerSliders, string, string][] = [
  ['soft', '软硬', '越高越软，按得越深'], ['elastic', '弹性', '越高回弹越有力'], ['viscous', '黏滞', '越高越慢、越黏'],
  ['rebound', '回弹速度', '越高越快恢复原形'], ['density', '密度', '越高越重、越沉'],
];
const FILLER_ADV_LABELS: Record<(typeof FILLER_ADV_KEYS)[number], [string, string]> = {
  damping: ['阻尼', '越高晃动停得越快'], compress: ['可压缩性', '越高体积越容易被压小（海绵），越低越像水一样不可压'],
  tensile: ['抗拉强度', '越高越难被拉断、撕裂'], plastic: ['塑性', '越高越容易留下永久凹痕'],
  friction: ['表面摩擦', '越高手指越不打滑'], clarity: ['透明度', '越高越透光'], gloss: ['光泽', '越高越亮'],
};
const SHAPES: [RegionShape, string][] = [['band', '外圈一层'], ['sphere', '一个球'], ['top', '上半'], ['bottom', '下半'], ['left', '左半'], ['right', '右半']];
const REBUILD = 260;

const typeOpts = (value: FillerType, exclude: FillerType[] = []): Option[] => FILLER_TYPES.filter((t) => !exclude.includes(t)).map((t) => ({ id: t, name: FILLERS[t].name, on: t === value }));

export function corePanel(ctx: CoreCtx): HTMLElement {
  const r = ctx.recipe(), f = r.filler;
  const mainShare = 1 - f.blend.reduce((a, b) => a + b.ratio, 0);
  const blendRows = f.blend.map((b, i) => h('div', { class: 'blend' },
    picker('混入的材料', 'core', [['', typeOpts(b.type, [f.type, ...f.blend.filter((_, j) => j !== i).map((o) => o.type)])]], (v) => { ctx.edit((q) => { q.filler.blend[i].type = v as FillerType; }, 50); ctx.rerender(); }),
    h('div', { class: 'row' },
      h('button', { class: 'chip danger', onclick: () => { ctx.edit((q) => { q.filler.blend.splice(i, 1); }, 50); ctx.rerender(); } }, '去掉')),
    range('比例', b.ratio, 0.05, 0.9, (v) => ctx.edit((q) => { setRatio(q, i, v); }, REBUILD), (v) => `${Math.round(v * 100)}%`)));
  const adv = ctx.advanced ? FILLER_ADV_KEYS.filter((k) => k !== 'clarity').map((k) => slider(FILLER_ADV_LABELS[k][0], f.sliders[k] ?? 0.5, (v) => ctx.edit((q) => { q.filler.sliders[k] = v; }, REBUILD), FILLER_ADV_LABELS[k][1])) : [];
  return h('div', null,
    h('p', { class: 'lead' }, '倒进模具的内芯。可以混合几种材料（比例会真正改变刚度、回弹和黏性），也可以在里面放一块别的材料。'),
    options('core', typeOpts(f.type), (id) => { const t = id as FillerType; ctx.edit((q) => { q.filler.type = t; q.filler.blend = q.filler.blend.filter((b) => b.type !== t); }, 50); ctx.rerender(); }),
    h('h3', null, '混合'),
    h('p', { class: 'small' }, f.blend.length ? `${FILLERS[f.type].name} ${Math.round(mainShare * 100)}% + ${f.blend.map((b) => `${FILLERS[b.type].name} ${Math.round(b.ratio * 100)}%`).join(' + ')}` : `只有 ${FILLERS[f.type].name}。可以再混入最多 ${LIMITS.blend} 种。`),
    ...blendRows,
    f.blend.length < LIMITS.blend ? h('button', { class: 'chip', onclick: () => {
      ctx.edit((q) => {
        const used = [q.filler.type, ...q.filler.blend.map((b) => b.type)];
        const t = (['silicone', 'foam', 'jelly', 'gel', 'clay'] as FillerType[]).find((x) => !used.includes(x)) ?? FILLER_TYPES.find((x) => !used.includes(x))!;
        q.filler.blend.push({ type: t, ratio: 0.3 });
        setRatio(q, q.filler.blend.length - 1, 0.3);
      }, 50);
      ctx.rerender();
    } }, '+ 混入一种材料') : null,
    resolvedTable(r),
    h('h3', null, '颜色'),
    options('mode', COLOR_MODES.map(([id, name]) => ({ id, name, on: f.mode === id })), (id) => { ctx.edit((q) => { q.filler.mode = id as ColorMode; }, 60); ctx.rerender(); }, 'four'),
    h('div', { class: 'row' }, color('主色', f.color, (v) => ctx.edit((q) => { q.filler.color = v; }, REBUILD)), color('第二种颜色', f.color2, (v) => ctx.edit((q) => { q.filler.color2 = v; }, REBUILD))),
    slider('搅拌花纹', f.swirl, (v) => ctx.edit((q) => { q.filler.swirl = v; }, REBUILD), '两种颜色没搅匀时的花纹；0 是完全搅匀'),
    slider('透明度', f.sliders.clarity ?? 0.5, (v) => ctx.edit((q) => { q.filler.sliders.clarity = v; }, REBUILD), '越高越透光'),
    h('h3', null, '手感'),
    ...FILLER_BASIC.map(([k, label, tip]) => slider(label, f.sliders[k] ?? 0.5, (v) => ctx.edit((q) => { q.filler.sliders[k] = v; }, REBUILD), tip)),
    ...adv,
    h('h3', null, '内芯分区'),
    h('p', { class: 'small' }, '在内芯里放另一种材料：比如硅胶芯外面裹一圈慢回弹海绵，或者上半软下半硬。'),
    ...r.regions.map((g, i) => regionRow(ctx, g, i)),
    r.regions.length < LIMITS.regions ? h('button', { class: 'chip', onclick: () => {
      ctx.edit((q) => {
        const b = ctx.bounds();
        q.regions.push({ shape: 'band', x: 0, y: (b.min[1] + b.max[1]) / 2, z: 0, size: 0.22, type: q.filler.type === 'foam' ? 'silicone' : 'foam', blend: [], sliders: { ...q.filler.sliders }, color: '#ffe1ea' });
      }, 50);
      ctx.rerender();
    } }, '+ 加一个分区') : h('p', { class: 'small' }, `最多 ${LIMITS.regions} 个分区`));
}

/** Sets component i's share, scaling the others down if the blend would leave the main material under 5%. */
function setRatio(q: Recipe, i: number, v: number): void {
  const B = q.filler.blend;
  B[i].ratio = v;
  const rest = B.reduce((a, b, j) => a + (j === i ? 0 : b.ratio), 0);
  if (rest + v > 0.95) for (let j = 0; j < B.length; j++) if (j !== i) B[j].ratio = Math.max(0.01, (B[j].ratio / Math.max(1e-6, rest)) * (0.95 - v));
}

/** The solver's actual inputs for the base core (after blend and sliders). */
function resolvedTable(r: Recipe): HTMLElement {
  const m = cured(resolveCore(r.filler.type, r.filler.sliders, r.filler.blend, r.decor.beads), r.filler.cure);
  const rows: [string, string][] = [
    ['剪切刚度', m.mu.toFixed(0)], ['体积刚度', (m.lambda / m.mu).toFixed(1) + '×'], ['阻尼', m.damping.toFixed(1)],
    ['蠕变', m.creep.toFixed(2)], ['回弹速率', m.recover.toFixed(2)], ['塑性', m.plastic.toFixed(2)],
    ['密度', m.density.toFixed(2)], ['抗拉', m.tensile.toFixed(2)], ['摩擦', m.friction.toFixed(2)],
  ];
  return h('div', { class: 'resolved', title: '物理求解器实际使用的参数' },
    h('span', { class: 'small' }, '求解器参数'),
    h('dl', null, ...rows.flatMap(([k, v]) => [h('dt', null, k), h('dd', null, v)])));
}

function regionRow(ctx: CoreCtx, g: CoreRegion, i: number): HTMLElement {
  const set = (fn: (q: CoreRegion) => void, delay = REBUILD) => ctx.edit((r) => { const q = r.regions[i]; if (q) fn(q); }, delay);
  const b = ctx.bounds();
  const sizeLabel = g.shape === 'band' ? '厚度' : g.shape === 'sphere' ? '半径' : '占比';
  const sizeRange: [number, number] = g.shape === 'band' ? [0.06, 0.6] : g.shape === 'sphere' ? [0.15, 1.2] : [0.1, 0.9];
  return h('div', { class: 'part' },
    picker('分区材料', 'core', [['', typeOpts(g.type)]], (v) => { set((q) => { q.type = v as FillerType; q.blend = q.blend.filter((x) => x.type !== v); }, 50); ctx.rerender(); }),
    h('div', { class: 'row' },
      color('颜色', g.color, (v) => set((q) => { q.color = v; })),
      h('button', { class: 'chip danger', onclick: () => { ctx.edit((r) => { r.regions.splice(i, 1); }, 50); ctx.rerender(); } }, '删除')),
    shapes(SHAPES, 'core-', g.shape, (v) => { set((q) => { q.shape = v; q.size = v === 'band' ? 0.22 : v === 'sphere' ? 0.5 : 0.5; }, 50); ctx.rerender(); }),
    range(sizeLabel, Math.min(sizeRange[1], Math.max(sizeRange[0], g.size)), sizeRange[0], sizeRange[1], (v) => set((q) => { q.size = v; }), (v) => g.shape === 'band' || g.shape === 'sphere' ? v.toFixed(2) : `${Math.round(v * 100)}%`),
    g.shape === 'sphere' ? range('左右', g.x, b.min[0], b.max[0], (v) => set((q) => { q.x = v; })) : null,
    g.shape === 'sphere' ? range('上下', g.y, b.min[1], b.max[1], (v) => set((q) => { q.y = v; })) : null,
    g.shape === 'sphere' ? range('前后', g.z, b.min[2], b.max[2], (v) => set((q) => { q.z = v; })) : null,
    slider('软硬', g.sliders.soft, (v) => set((q) => { q.sliders.soft = v; })),
    ctx.advanced ? slider('弹性', g.sliders.elastic, (v) => set((q) => { q.sliders.elastic = v; })) : null,
    ctx.advanced ? slider('黏滞', g.sliders.viscous, (v) => set((q) => { q.sliders.viscous = v; })) : null);
}
