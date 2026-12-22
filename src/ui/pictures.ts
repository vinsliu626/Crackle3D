// Pictures of the DIY options. They are photographs of the game itself (npm run pictures makes every option in the real
// solver, presses or bursts it and draws it with the real renderer), one sheet per group.
import { h, seg } from './dom';
import index from '../assets/pictures/index.json';

export type PictureGroup = keyof typeof index;
const sheets = import.meta.glob<string>('../assets/pictures/*.webp', { eager: true, query: '?url', import: 'default' });

/** The picture of one option (decorative: the option's name is always written next to it). */
export function picture(group: PictureGroup, id: string): HTMLElement {
  const { cols, ids } = index[group], i = ids.indexOf(id), rows = Math.ceil(ids.length / cols);
  if (i < 0) return h('i', { class: 'pic' });
  const at = (k: number, n: number) => (n > 1 ? (k / (n - 1)) * 100 : 0);
  return h('i', { class: 'pic', style: `background-image:url("${sheets[`../assets/pictures/${group}.webp`]}");background-size:${cols * 100}% ${rows * 100}%;background-position:${at(i % cols, cols)}% ${at(Math.floor(i / cols), rows)}%` });
}

export interface Option { id: string; name: string; on?: boolean; tip?: string }

/** Cards to choose from: a picture of the result with its name. */
export function options(group: PictureGroup, list: readonly Option[], pick: (id: string) => void, cls = ''): HTMLElement {
  return h('div', { class: 'opts' + (cls ? ' ' + cls : '') }, ...list.map((o) => h('button', {
    class: 'opt' + (o.on ? ' on' : ''), 'aria-pressed': o.on === undefined ? undefined : String(o.on), title: o.tip, onclick: () => pick(o.id),
  }, picture(group, o.id), h('span', null, o.name))));
}

/** Cards under tabs, for long lists. Opens on the tab that holds the current choice. */
export function tabbed(label: string, group: PictureGroup, lists: readonly (readonly [string, readonly Option[]])[], pick: (id: string) => void): HTMLElement {
  const box = h('div', { role: 'group', 'aria-label': label });
  const show = (name: string) => box.replaceChildren(...(lists.length > 1 ? [seg(lists.map(([n]) => [n, n] as const), name, show)] : []), options(group, lists.find(([n]) => n === name)![1], pick));
  show((lists.find(([, l]) => l.some((o) => o.on)) ?? lists[0])[0]);
  return box;
}

/** A folded chooser: the current choice's picture and name, opening into the cards. */
export function picker(label: string, group: PictureGroup, lists: readonly (readonly [string, readonly Option[]])[], pick: (id: string) => void): HTMLElement {
  const cur = lists.flatMap(([, l]) => l).find((o) => o.on);
  return h('details', { class: 'picker' },
    h('summary', { 'aria-label': `${label}：${cur?.name ?? ''}` }, picture(group, cur?.id ?? ''), h('span', null, cur?.name ?? ''), h('small', null, '换一种')),
    tabbed(label, group, lists, pick));
}

/** A slider with the picture of what it adds. */
export function pictured(group: PictureGroup, id: string, control: HTMLElement): HTMLElement {
  return h('div', { class: 'pictured' }, picture(group, id), control);
}

/** Little line drawings for shapes, where a photograph would say less than an outline. */
const SHAPE: Record<string, string> = {
  sphere: '<circle cx="12" cy="12" r="8"/>', ellipsoid: '<ellipse cx="12" cy="12" rx="9.5" ry="6"/>', box: '<rect x="4.5" y="4.5" width="15" height="15" rx="3.5"/>',
  cylinder: '<path d="M5 7v10c0 1.7 3.1 3 7 3s7-1.3 7-3V7"/><ellipse cx="12" cy="7" rx="7" ry="3"/>', capsule: '<rect x="7" y="2.5" width="10" height="19" rx="5"/>',
  torus: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="3.5"/>',
  'core-band': '<circle class="f" cx="12" cy="12" r="9"/><circle class="b" cx="12" cy="12" r="5.6"/>', 'core-sphere': '<circle cx="12" cy="12" r="9"/><circle class="f" cx="12" cy="12" r="4"/>',
  'core-top': '<circle cx="12" cy="12" r="9"/><path class="f" d="M3 12a9 9 0 0 1 18 0z"/>', 'core-bottom': '<circle cx="12" cy="12" r="9"/><path class="f" d="M3 12a9 9 0 0 0 18 0z"/>',
  'core-left': '<circle cx="12" cy="12" r="9"/><path class="f" d="M12 3a9 9 0 0 0 0 18z"/>', 'core-right': '<circle cx="12" cy="12" r="9"/><path class="f" d="M12 3a9 9 0 0 1 0 18z"/>',
};
export function shapes<T extends string>(list: readonly (readonly [T, string])[], prefix: string, value: T, pick: (id: T) => void): HTMLElement {
  return h('div', { class: 'shapes' }, ...list.map(([id, name]) => {
    const b = h('button', { class: 'shape' + (id === value ? ' on' : ''), 'aria-pressed': String(id === value), onclick: () => pick(id) });
    b.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${SHAPE[prefix + id] ?? ''}</svg>`;
    b.append(h('span', null, name));
    return b;
  }));
}
