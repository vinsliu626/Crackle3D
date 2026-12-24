// DIY step: the mixing bowl. What is poured in, dripped in and stirred on the bench is the core: its materials by the
// amounts, its colour by the pigments, streaks by what was not stirred in, bubbles by the air beaten in, and how full
// the mold is by how long one pours.
import { h, slider } from './dom';
import { color } from './colorpick';
import { options } from './pictures';
import type { PanelCtx } from './ctx';
import { FILLERS, type FillerType } from '../physics/materials';
import { FILLER_TYPES, LIMITS, type Recipe } from '../game/recipe';
import { PIGMENTS } from '../game/pigment';
import { Bowl } from '../craft/bowl';
import type { PourStation } from '../craft/stations';

export interface MixUi {
  bowl: Bowl;
  tool: 'jug' | 'dropper' | 'stick';
  type: FillerType; color: string;
  phase: 'bowl' | 'pour' | 'done';
  /** The core as the bowl last made it: another one is put in the bowl first. */
  made: string;
  remember(r: Recipe): void;
}
export const newMixUi = (): MixUi => ({ bowl: new Bowl(), tool: 'jug', type: 'jelly', color: '#ff5f86', phase: 'bowl', made: '', remember(r) { this.made = key(r); } });

const key = (r: Recipe) => JSON.stringify([r.filler.type, r.filler.blend, r.filler.color, r.filler.color2, r.filler.swirl]);
/** Opens the step: the bowl holds the core as it is now, ready to add to. */
export function openMix(ui: MixUi, r: Recipe): void {
  ui.phase = 'bowl';
  if (ui.made === key(r) && ui.bowl.amount > 0.05) return;
  const f = r.filler, rest = f.blend.reduce((a, b) => a + b.ratio, 0);
  ui.bowl.set([{ type: f.type, amount: 1 - rest }, ...f.blend.map((b) => ({ type: b.type, amount: b.ratio }))], f.color, f.color2, f.swirl);
  ui.made = key(r);
}

/** What the bowl makes goes into the recipe, with the mold filled to `level` (0..1 of its height). */
export function cast(r: Recipe, bowl: Bowl, level: number): void {
  const b = bowl.batch();
  if (!b) return;
  Object.assign(r.filler, { type: b.type, blend: b.blend.slice(0, LIMITS.blend), color: b.color, color2: b.color2, swirl: b.swirl, cure: FRESH });
  if (r.filler.mode !== 'solid') r.filler.mode = 'solid';
  if (b.bubbles > 0.02) r.decor.bubbles = Math.max(r.decor.bubbles, b.bubbles);
  r.moldEdit.fill = level > 0.985 ? 1 : Math.max(0.35, level);
}
/** Just poured: how far the core has set by itself. */
export const FRESH = 0.45;

export interface MixCtx extends PanelCtx { startPour(): void; stopPour(done: boolean): void; pickTool(t: MixUi['tool']): void }

const pct = (v: number) => `${Math.round(v * 100)}%`;
/** Live readings (called every frame). */
export function mixReadout(ui: MixUi, pour: PourStation | null): string {
  if (ui.phase === 'pour' && pour) return `模具里 ${pct(pour.volume)}，倒到 ${pct(pour.level)} 高 · 碗里还剩 ${pct(pour.left)}`;
  const b = ui.bowl, A = b.amount;
  if (A <= 0) return '碗是空的';
  const e = b.evenness(), parts = [...b.parts].sort((a, q) => q.amount - a.amount).map((q) => `${FILLERS[q.type].name} ${pct(q.amount / A)}`).join(' + ');
  return `${parts}\n${b.parts.length > 1 ? `材料均匀 ${pct(e.material)} · ` : ''}颜色均匀 ${pct(e.color)} · 气泡 ${pct(b.air)}\n${A < 0.995 ? `够倒满模具的 ${pct(A)}` : '够倒满一个模具'}`;
}

export function mixPanel(ctx: MixCtx, ui: MixUi, out: HTMLElement): HTMLElement {
  const b = ui.bowl;
  if (ui.phase === 'done') return h('div', null, h('p', { class: 'lead' }, '倒好了。内芯还没完全固化，摸起来又软又黏；到「脱模」那一步用固化灯照一照，它就定型了。'),
    h('div', { class: 'row' }, h('button', { class: 'chip', onclick: () => { ui.phase = 'bowl'; ctx.rerender(); } }, '回去再搅一碗')));
  if (ui.phase === 'pour') return h('div', null,
    h('p', { class: 'lead' }, '按住就倒，松手就停。没倒满也可以，捏捏的顶会是平的。'), out,
    h('div', { class: 'row' }, h('button', { class: 'btn primary', onclick: () => ctx.stopPour(true) }, '倒好了'), h('button', { class: 'btn', onclick: () => ctx.stopPour(false) }, '倒回碗里')));
  const pick = (t: MixUi['tool'], name: string) => h('button', { class: 'chip' + (ui.tool === t ? ' on' : ''), 'aria-pressed': String(ui.tool === t), onclick: () => ctx.pickTool(t) }, name);
  return h('div', null,
    h('p', { class: 'lead' }, '自己调一碗内芯：倒材料、滴颜料、搅拌，再倒进模具。不想动手可以直接跳过这一步。'),
    out,
    h('div', { class: 'row' }, pick('jug', '倒材料'), pick('dropper', '滴颜料'), pick('stick', '搅拌')),
    ui.tool === 'jug' ? h('div', null, h('p', { class: 'small' }, '选一种，在碗上按住就倒进去。倒多少，就占多少。'),
      options('core', FILLER_TYPES.map((t) => ({ id: t, name: FILLERS[t].name, on: ui.type === t })), (id) => { ui.type = id as FillerType; ctx.rerender(); }))
      : ui.tool === 'dropper' ? h('div', null, h('p', { class: 'small' }, '在碗里点一下滴一滴，按住连着滴。几种颜色会像真颜料一样混在一起。'),
        h('div', { class: 'pots' }, ...PIGMENTS.map(([n, c]) => h('button', { class: 'pot' + (ui.color === c ? ' on' : ''), style: `--c:${c}`, 'aria-label': `${n}色颜料`, 'aria-pressed': String(ui.color === c), title: n, onclick: () => { ui.color = c; ctx.rerender(); } }))),
        color('自己调一种颜料', ui.color, (v) => { ui.color = v; ctx.pickTool('dropper'); }))
        : h('p', { class: 'small' }, '按住在碗里画圈。搅得越久越均匀，搅一半会留下花纹；搅得快会打进气泡。越稠的材料越搅不动。'),
    h('div', { class: 'row' },
      h('button', { class: 'chip danger', onclick: () => { b.empty(); ctx.rerender(); } }, '倒空碗'),
      h('button', { class: 'chip', onclick: () => { ui.made = ''; openMix(ui, ctx.recipe()); ctx.rerender(); } }, '换回现在的内芯')),
    h('button', { class: 'btn primary', onclick: () => { if (b.amount < 0.3) ctx.toast('碗里太少了，至少要三分之一碗'); else ctx.startPour(); } }, '倒进模具'));
}

export interface DemoldUi { tool: 'mold' | 'lamp' | null; out: boolean }
export const newDemoldUi = (): DemoldUi => ({ tool: 'mold', out: false });
export interface DemoldCtx extends PanelCtx { close(): void; pullBoth(): void }
/** DIY step: curing and taking the toy out of its mold. */
export function demoldPanel(ctx: DemoldCtx, ui: DemoldUi, live: HTMLElement): HTMLElement {
  const cure = ctx.recipe().filler.cure ?? 1;
  return h('div', null,
    h('p', { class: 'lead' }, ui.out ? '脱模好了，它会自己在垫子上坐稳。可以先捏捏看没有壳的手感。' : '抓住左边或右边的半个模具往外拉。内芯黏在模具上，会被拉长一点再「啵」地弹开；越黏越难脱。'),
    h('div', { class: 'row' },
      ui.out ? h('button', { class: 'btn', onclick: () => ctx.close() }, '重新合上模具') : h('button', { class: 'btn primary', onclick: () => ctx.pullBoth() }, '帮我脱模')),
    h('h3', null, '固化'),
    h('p', { class: 'small' }, cure >= 1 ? '已经完全固化：有弹性，不黏手。' : `固化了 ${pct(cure)}。没固化透的内芯又软又黏，压出的坑也回不来。`), live,
    h('div', { class: 'row' }, h('button', { class: 'chip' + (ui.tool === 'lamp' ? ' on' : ''), 'aria-pressed': String(ui.tool === 'lamp'), onclick: () => { ui.tool = ui.tool === 'lamp' ? (ui.out ? null : 'mold') : 'lamp'; ctx.rerender(); } }, ui.tool === 'lamp' ? '放下固化灯' : '拿起固化灯'),
      ui.tool === 'lamp' ? h('span', { class: 'small' }, '移到捏捏上方，按住照') : null),
    slider('固化程度', cure, (v) => ctx.edit((r) => { if (v >= 1) delete r.filler.cure; else r.filler.cure = Math.max(0.1, v); }), '100 是完全固化；调低就是没干透的软黏手感'));
}
