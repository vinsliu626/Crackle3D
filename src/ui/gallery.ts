// The two walls of toys: the player's own collection and the ready-made recipes.
import { FILLERS, FILLINGS, SHELLS } from '../physics/materials';
import { getMold } from '../geometry/molds';
import { cloneRecipe, outerShell, type Recipe } from '../game/recipe';
import { DEMOS, demoRecipe } from '../game/demos';
import { deleteToy, duplicateToy, exportJSON, type SavedToy } from '../store/saves';
import { download, h } from './dom';
import { picture } from './pictures';

export interface GalleryCtx {
  play: (r: Recipe) => void;
  edit: (r: Recipe) => void;
  /** Goes on with a toy that was put away half broken. */
  resume: (t: SavedToy) => void;
  share: (r: Recipe) => void;
}

/** "自定义模具 · 海绵 · 果酱夹心 · 糖壳". */
export function summary(r: Recipe): string {
  const fill = [...new Set(r.fillings.map((c) => FILLINGS[c.type].name.replace(/夹心$/, '')))];
  return [r.mold === 'custom' ? '自定义模具' : getMold(r.mold).name, FILLERS[r.filler.type].name, ...(fill.length ? [`${fill.join('、')}夹心`] : []), shellSummary(r)].join(' · ');
}
/** "糖壳" / "糖壳 + 巧克力壳（2 层）" / "无壳". */
export function shellSummary(r: Recipe): string {
  if (!r.shells.length) return '无壳';
  const names = r.shells.map((s) => SHELLS[s.type].name);
  return names.length === 1 ? names[0] : `${names.join(' + ')}（${names.length} 层）`;
}

const figure = (img: HTMLElement, caption: string) => h('figure', null, img, h('figcaption', null, caption));

export function demoCards(ctx: GalleryCtx): HTMLElement[] {
  return DEMOS.map((d) => h('article', { class: 'card demo' },
    h('div', { class: 'pair' }, figure(picture('demo', d.id), '刚做好'), figure(picture('demo', d.id + '-in'), '捏过以后')),
    h('h3', null, d.name), h('p', { class: 'note' }, d.note), h('p', null, summary(demoRecipe(d))),
    h('div', { class: 'row' },
      h('button', { class: 'chip on', 'aria-label': `玩${d.name}`, onclick: () => ctx.play(demoRecipe(d)) }, '玩'),
      h('button', { class: 'chip', 'aria-label': `改造${d.name}`, onclick: () => ctx.edit(demoRecipe(d)) }, '拿来改'))));
}

export function toyCard(t: SavedToy, ctx: GalleryCtx, refill: () => Promise<unknown>): HTMLElement {
  const r = t.recipe, b = t.broken;
  // Never saved whole: there is only the picture of the broken one.
  const made = b && !t.thumb ? null : t.thumb ? h('img', { src: t.thumb, alt: r.name }) : h('div', { class: 'swatch', style: `--c1:${outerShell(r)?.color ?? r.filler.color};--c2:${r.filler.color}` });
  return h('article', { class: 'card' },
    b ? h('div', { class: made ? 'pair' : '' }, made && figure(made, '刚做好'), figure(h('img', { src: b.thumb, alt: `${r.name}捏到一半` }), '捏到一半')) : made,
    h('h3', null, r.name), h('p', null, summary(r) + (b ? ` · 已有 ${b.cracks} 道裂纹` : '')),
    h('div', { class: 'row' },
      b ? h('button', { class: 'chip on', onclick: () => ctx.resume(t) }, '接着捏') : null,
      h('button', { class: 'chip' + (b ? '' : ' on'), title: '按配方做一个全新的', onclick: () => ctx.play(cloneRecipe(r)) }, b ? '玩新的' : '玩'),
      h('button', { class: 'chip', onclick: () => ctx.edit(cloneRecipe(r)) }, '编辑'),
      h('button', { class: 'chip', onclick: async () => { await duplicateToy(t); void refill(); } }, '复制'),
      h('button', { class: 'chip', onclick: () => download(`${r.name}.json`, exportJSON([r])) }, '导出'),
      h('button', { class: 'chip', onclick: () => ctx.share(r) }, '分享'),
      h('button', { class: 'chip danger', onclick: async () => { if (confirm(`删除「${r.name}」？此操作无法撤销。`)) { await deleteToy(t.id); void refill(); } } }, '删除')));
}
