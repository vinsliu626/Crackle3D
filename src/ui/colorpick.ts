// The colour editor behind every swatch: a colour field with a hue bar, RGB sliders, a hex field, a dropper that takes a
// colour from the toy, a palette on which drops of paint are mixed, and the colours used last.
import { h, seg } from './dom';
import { hexRGB } from '../physics/materials';
import { PIGMENTS, hsvToRgb, mixHex, parseHex, rgbToHsv, toHex } from '../game/pigment';

/** Set by the DIY screen while there is a toy to take a colour from: the next tap on it gives its colour. */
export const dropper: { pick: ((done: (hex: string) => void) => void) | null } = { pick: null };

const RECENT = 'crackle.colors', FIRST = ['#ff8fa6', '#ffd9b0', '#ffe25e', '#8fdcc4', '#9cc6f7', '#b79be6', '#5c3220', '#ffffff'];
function recent(): string[] {
  try { const l = JSON.parse(localStorage.getItem(RECENT) ?? '[]') as unknown; return Array.isArray(l) ? l.map((c) => parseHex(String(c))).filter((c): c is string => !!c).slice(0, 12) : []; } catch { return []; }
}
function remember(c: string): void { try { localStorage.setItem(RECENT, JSON.stringify([c, ...recent().filter((x) => x !== c)].slice(0, 12))); } catch { /* private mode */ } }

type Tab = 'hsv' | 'rgb' | 'mix';
let tab: Tab = 'hsv';

export function color(label: string, value: string, on: (v: string) => void): HTMLElement {
  const dot = h('i', { class: 'dot', style: `background:${value}` });
  const box = h('details', { class: 'colorx' }, h('summary', { 'aria-label': `${label}：${value}` }, dot, h('span', null, label)));
  let cur = value;
  const set = (v: string) => { cur = v; dot.style.background = v; box.querySelector('summary')!.setAttribute('aria-label', `${label}：${v}`); on(v); };
  box.addEventListener('toggle', () => {
    if (box.open) { if (!box.querySelector('.editor')) box.append(editor(cur, set, () => { box.open = false; })); }
    else { box.querySelector('.editor')?.remove(); }
  });
  return box;
}

function editor(value: string, on: (v: string) => void, close: () => void): HTMLElement {
  let [hue, sat, val] = rgbToHsv(hexRGB(value)), hex = value;
  const body = h('div', { class: 'cbody' });
  const field = h('input', { class: 'hex', maxLength: 7, value, spellcheck: false, 'aria-label': 'HEX 颜色值', onchange: (e: Event) => { const c = parseHex((e.target as HTMLInputElement).value); if (c) take(c); else field.value = hex; } });
  const fire = (c: string) => { hex = c; field.value = c; on(c); };
  const fromHsv = () => fire(toHex(hsvToRgb(hue, sat, val)));
  /** A colour from outside the current tab: everything follows it. */
  const take = (c: string) => { [hue, sat, val] = rgbToHsv(hexRGB(c)); fire(c); remember(c); show(tab); };
  const show = (t: Tab) => { tab = t; body.replaceChildren(t === 'hsv' ? hsv() : t === 'rgb' ? rgb() : mix()); tabs.replaceChildren(seg([['hsv', '色盘'], ['rgb', 'RGB'], ['mix', '调色盘']] as const, t, show)); };

  const hsv = () => {
    const knob = h('b'), sv = h('div', { class: 'sv', role: 'slider', tabIndex: 0, 'aria-label': '饱和度和明度', 'aria-valuetext': '' }, knob);
    const paint = () => { sv.style.background = `linear-gradient(to top,#000,transparent),linear-gradient(to right,#fff,hsl(${hue} 100% 50%))`; knob.style.left = sat * 100 + '%'; knob.style.top = (1 - val) * 100 + '%'; sv.setAttribute('aria-valuetext', `饱和度 ${Math.round(sat * 100)}，明度 ${Math.round(val * 100)}`); };
    const at = (e: PointerEvent) => { const r = sv.getBoundingClientRect(); sat = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)); val = 1 - Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)); paint(); fromHsv(); };
    sv.addEventListener('pointerdown', (e) => { e.preventDefault(); sv.setPointerCapture(e.pointerId); at(e); });
    sv.addEventListener('pointermove', (e) => { if (sv.hasPointerCapture(e.pointerId)) at(e); });
    sv.addEventListener('pointerup', () => remember(hex));
    sv.addEventListener('keydown', (e) => {
      const d = { ArrowLeft: [-0.04, 0], ArrowRight: [0.04, 0], ArrowUp: [0, 0.04], ArrowDown: [0, -0.04] }[e.key];
      if (d) { e.preventDefault(); sat = Math.min(1, Math.max(0, sat + d[0])); val = Math.min(1, Math.max(0, val + d[1])); paint(); fromHsv(); }
    });
    paint();
    return h('div', null, sv, h('input', { type: 'range', class: 'hue', min: '0', max: '359', value: String(Math.round(hue)), 'aria-label': '色相', oninput: (e: Event) => { hue = Number((e.target as HTMLInputElement).value); paint(); fromHsv(); }, onchange: () => remember(hex) }));
  };
  const rgb = () => {
    const c = hexRGB(hex);
    return h('div', null, ...(['红', '绿', '蓝'] as const).map((n, i) => {
      const out = h('output', null, String(Math.round(c[i] * 255)));
      return h('label', { class: 'slider' }, h('span', null, n), h('input', { type: 'range', min: '0', max: '255', value: String(Math.round(c[i] * 255)), 'aria-label': n, oninput: (e: Event) => { c[i] = Number((e.target as HTMLInputElement).value) / 255; out.textContent = String(Math.round(c[i] * 255)); [hue, sat, val] = rgbToHsv(c); fire(toHex(c)); }, onchange: () => remember(hex) }), out);
    }));
  };
  const mix = () => {
    // Drops on the palette: each tap on a pot adds one, and what is on the palette is mixed like paint.
    const drops = new Map<string, number>(), puddle = h('i', { class: 'puddle', style: `background:${hex}` }), list = h('span', { class: 'small' }, '点颜料滴一滴，滴几种就混在一起');
    const start = hex;
    const update = () => {
      const on = [...drops].filter(([, w]) => w > 0);
      puddle.style.background = on.length ? mixHex(on) : start;
      list.textContent = on.length ? on.map(([c, w]) => `${PIGMENTS.find((p) => p[1] === c)?.[0] ?? '原色'} ${w}`).join(' + ') : '点颜料滴一滴，滴几种就混在一起';
      if (on.length) fire(mixHex(on));
    };
    const add = (c: string) => { drops.set(c, (drops.get(c) ?? 0) + 1); update(); };
    return h('div', null,
      h('div', { class: 'pots' }, ...PIGMENTS.map(([n, c]) => h('button', { class: 'pot', style: `--c:${c}`, 'aria-label': `滴一滴${n}色`, title: n, onclick: () => add(c) }))),
      h('div', { class: 'row' }, puddle, list),
      h('div', { class: 'row' },
        h('button', { class: 'chip', onclick: () => add(start) }, '加一滴原来的颜色'),
        h('button', { class: 'chip', onclick: () => { remember(hex); drops.clear(); update(); fire(start); } }, '擦干净')));
  };
  const tabs = h('div');
  const el = h('div', { class: 'editor' }, tabs, body,
    h('div', { class: 'row' }, field,
      dropper.pick ? h('button', { class: 'chip', title: '点捏捏，取它那里的颜色', onclick: () => dropper.pick?.((c) => take(c)) }, '吸管') : null,
      h('button', { class: 'chip', onclick: () => { remember(hex); close(); } }, '好了')),
    h('div', { class: 'recents', 'aria-label': '最近用过的颜色' }, ...[...recent(), ...FIRST].filter((c, i, a) => a.indexOf(c) === i).slice(0, 12).map((c) => h('button', { class: 'pot small-pot', style: `--c:${c}`, 'aria-label': c, onclick: () => take(c) }))));
  show(tab);
  return el;
}
