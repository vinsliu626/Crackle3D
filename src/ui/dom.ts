// Tiny DOM helpers shared by the screens and editor panels (plain DOM, no framework).

export type Props = Record<string, unknown> & { class?: string; style?: string };
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props | null = null, ...kids: (Node | string | null | false | undefined)[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (props) for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
    else if (k === 'class') el.className = String(v);
    else if (k === 'style') el.setAttribute('style', String(v));
    else if (k in el && typeof v !== 'string') (el as unknown as Record<string, unknown>)[k] = v;
    else el.setAttribute(k, String(v));
  }
  for (const c of kids) if (c !== null && c !== undefined && c !== false) el.append(c);
  return el;
}

export function slider(label: string, value: number, on: (v: number) => void, tip?: string): HTMLElement {
  const out = h('output', null, Math.round(value * 100).toString());
  const input = h('input', { type: 'range', min: '0', max: '100', value: String(Math.round(value * 100)), 'aria-label': label, oninput: (e: Event) => {
    const v = Number((e.target as HTMLInputElement).value) / 100;
    out.textContent = String(Math.round(v * 100));
    on(v);
  } });
  return h('label', { class: 'slider', title: tip ?? '' }, h('span', null, label), input, out);
}

export function color(label: string, value: string, on: (v: string) => void): HTMLElement {
  return h('label', { class: 'color' }, h('input', { type: 'color', value, 'aria-label': label, oninput: (e: Event) => on((e.target as HTMLInputElement).value) }), h('span', null, label));
}

export function select(opts: [string, string][], value: string, on: (v: string) => void): HTMLSelectElement {
  const s = h('select', { onchange: (e: Event) => on((e.target as HTMLSelectElement).value) }, ...opts.map(([v, l]) => h('option', { value: v, selected: v === value }, l)));
  s.value = value;
  return s;
}

export function toggleRow(label: string, value: boolean, on: (v: boolean) => void): HTMLElement {
  return h('label', { class: 'toggle' }, h('span', null, label), h('input', { type: 'checkbox', checked: value, onchange: (e: Event) => on((e.target as HTMLInputElement).checked) }));
}

export function download(name: string, text: string): void {
  const a = h('a', { href: URL.createObjectURL(new Blob([text], { type: 'application/json' })), download: name.replace(/[\\/:*?"<>|]/g, '_') });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}


/** Range slider over [lo, hi] (shown with the given unit and digits). */
export function range(label: string, value: number, lo: number, hi: number, on: (v: number) => void, fmt: (v: number) => string = (v) => v.toFixed(2), tip?: string): HTMLElement {
  const steps = 200;
  const out = h('output', null, fmt(value));
  const input = h('input', { type: 'range', min: '0', max: String(steps), value: String(Math.round(((value - lo) / (hi - lo)) * steps)), 'aria-label': label, oninput: (e: Event) => {
    const v = lo + (Number((e.target as HTMLInputElement).value) / steps) * (hi - lo);
    out.textContent = fmt(v);
    on(v);
  } });
  return h('label', { class: 'slider', title: tip ?? '' }, h('span', null, label), input, out);
}

/** Row of mutually exclusive buttons. */
export function seg<T extends string>(opts: readonly (readonly [T, string])[], value: T, on: (v: T) => void): HTMLElement {
  return h('div', { class: 'seg' }, ...opts.map(([k, label]) => h('button', { class: k === value ? 'on' : '', onclick: () => on(k) }, label)));
}
