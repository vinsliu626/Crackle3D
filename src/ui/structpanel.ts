// The whole toy as a list, from the outside in: coats, parts of the core, fillings, the core. The same recipe the solver
// builds from, so moving, copying or removing a row changes the toy itself.
import { h } from './dom';
import type { PanelCtx } from './ctx';
import { dropLayer } from './shellpanel';
import { beside } from './fillpanel';
import { COVERAGE, make } from '../game/choices';
import { FILLERS, FILLINGS, SHELLS } from '../physics/materials';
import { LIMITS, defaultShell, type RegionShape } from '../game/recipe';
import type { DiyStep } from '../game/diy';

const REGION: Record<RegionShape, string> = { band: '外圈一层', sphere: '一个球', top: '上半', bottom: '下半', left: '左半', right: '右半' };
const mark = (label: string, text: string, on: () => void, off = false) => h('button', { class: 'mini', 'aria-label': label, title: label, disabled: off, onclick: on }, text);

/** `open`: go to the step where this part is edited, with it selected. */
export function structPanel(ctx: PanelCtx, open: (step: DiyStep, index?: number) => void): HTMLElement {
  const r = ctx.recipe(), act = (fn: Parameters<PanelCtx['edit']>[0]) => () => { ctx.edit(fn, 0); ctx.rerender(); };
  const row = (color: string, name: string, note: string, edit: () => void, ...tools: (HTMLElement | null)[]) => h('li', { class: 'layer' }, h('button', { class: 'what', onclick: edit, title: '去编辑' }, h('i', { style: `background:${color}` }), h('span', null, name), h('small', null, note)), h('span', { class: 'minis' }, ...tools));
  const n = r.shells.length;
  /** Swaps two coats, with the paint on them. */
  const swap = (a: number, b: number) => act((q) => { [q.shells[a], q.shells[b]] = [q.shells[b], q.shells[a]]; for (const d of q.paint) d.layer = d.layer === a ? b : d.layer === b ? a : d.layer; });
  const inside = 1 - r.filler.blend.reduce((a, b) => a + b.ratio, 0);
  return h('div', null,
    h('p', { class: 'lead' }, '从外到里，这个捏捏一层层是什么做的。点一层去编辑它；这里的改动就是物理系统用的同一份数据。'),
    h('ol', { class: 'struct' },
      ...r.shells.map((s, i) => ({ s, i })).reverse().map(({ s, i }) => row(s.color, SHELLS[s.type].name, `第${i + 1}层壳 · ${COVERAGE.find(([c]) => c === s.coverage)![1]} · 厚 ${Math.round(s.sliders.thickness * 100)}${s.strokes.length ? ' · 有手涂' : ''}`, () => open('shell', i),
        mark('往外移', '↑', swap(i, i + 1), i === n - 1), mark('往里移', '↓', swap(i, i - 1), i === 0),
        mark('复制这层', '⧉', act((q) => { q.shells.splice(i + 1, 0, structuredClone(q.shells[i])); for (const d of q.paint) if (d.layer > i) d.layer++; }), n >= LIMITS.shells), mark('去掉这层', '×', act((q) => dropLayer(q, i))))),
      ...r.regions.map((g, i) => row(g.color, FILLERS[g.type].name, `内芯里的${REGION[g.shape]}`, () => open('filler'),
        mark('先放（会被后放的盖住）', '↑', act((q) => { [q.regions[i], q.regions[i - 1]] = [q.regions[i - 1], q.regions[i]]; }), i === 0), mark('后放（盖住先放的）', '↓', act((q) => { [q.regions[i], q.regions[i + 1]] = [q.regions[i + 1], q.regions[i]]; }), i === r.regions.length - 1),
        mark('复制', '⧉', act((q) => { q.regions.splice(i + 1, 0, structuredClone(q.regions[i])); }), r.regions.length >= LIMITS.regions), mark('去掉', '×', act((q) => { q.regions.splice(i, 1); })))),
      ...r.fillings.map((c, i) => row(c.color, FILLINGS[c.type].name + (FILLINGS[c.type].kind === 'gas' ? '（空腔）' : ''), `第${i + 1}个夹心 · 大小 ${Math.cbrt(c.rx * c.ry * c.rz).toFixed(2)}${c.inner ? ` · 里面还有${FILLINGS[c.inner.type].name}` : ''}`, () => open('filling', i),
        mark('复制一个到空的地方', '⧉', act((q) => { q.fillings.push(beside(ctx.bounds(), q.fillings, structuredClone(q.fillings[i]))); }), r.fillings.length >= LIMITS.fillings), mark('去掉', '×', act((q) => { q.fillings.splice(i, 1); })))),
      row(r.filler.color, FILLERS[r.filler.type].name, r.filler.blend.length ? `内芯 · 占 ${Math.round(inside * 100)}%，混了${r.filler.blend.map((b) => FILLERS[b.type].name).join('、')}` : '内芯', () => open('filler'))),
    h('h3', null, '加一层'),
    h('div', { class: 'row' },
      n < LIMITS.shells ? h('button', { class: 'chip', onclick: act((q) => { q.shells.push(defaultShell(q.shells.at(-1)?.type === 'sugar' ? 'chocolate' : 'sugar', q.shells.at(-1)?.type === 'sugar' ? '#5c3220' : '#ff8fa6')); }) }, '+ 外面裹一层脆壳') : null,
      r.regions.length < LIMITS.regions ? h('button', { class: 'chip', onclick: act((q) => { q.regions.push({ shape: 'band', x: 0, y: 1, z: 0, size: 0.22, type: q.filler.type === 'foam' ? 'silicone' : 'foam', blend: [], sliders: { ...q.filler.sliders }, color: '#ffe1ea' }); }) }, '+ 壳下面垫一圈软层') : null,
      r.fillings.length < LIMITS.fillings ? h('button', { class: 'chip', onclick: act((q) => { const c = make(ctx.bounds(), 'jam'); q.fillings.push(q.fillings.length ? beside(ctx.bounds(), q.fillings, c) : c); }) }, '+ 一个夹心') : null,
      r.fillings.length < LIMITS.fillings ? h('button', { class: 'chip', title: '挖空一块，里面是空气', onclick: act((q) => { const c = make(ctx.bounds(), 'airpocket', { pressure: 0.1, burst: 1, wall: 0.2 }); q.fillings.push(q.fillings.length ? beside(ctx.bounds(), q.fillings, c) : c); }) }, '+ 挖一个空腔') : null));
}
