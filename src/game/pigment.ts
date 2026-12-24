// Colour maths of the editors: mixing paint the way pigments mix (blue and yellow make green, not grey), HSV, hex.
// Pure, unit-tested.
import { hexRGB } from '../physics/materials';

export type RGB = [number, number, number];
const toLin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const toSrgb = (c: number) => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);
const clamp = (v: number) => Math.min(1, Math.max(0, v));

export function toHex(c: ArrayLike<number>): string {
  let s = '#';
  for (let i = 0; i < 3; i++) s += Math.round(clamp(c[i]) * 255).toString(16).padStart(2, '0');
  return s;
}

/**
 * Pigments mixed in these amounts. Single-constant Kubelka-Munk per channel: what each paint absorbs over what it
 * scatters (K/S) adds up by amount, and the mix reflects accordingly. Three channels stand in for the spectrum.
 */
export function mixPigments(parts: readonly { rgb: ArrayLike<number>; w: number }[]): RGB {
  let sum = 0;
  for (const p of parts) sum += Math.max(0, p.w);
  if (sum <= 0) return [1, 1, 1];
  const out: RGB = [0, 0, 0];
  for (let i = 0; i < 3; i++) {
    let ks = 0;
    for (const p of parts) if (p.w > 0) { const r = Math.min(0.99, Math.max(0.03, toLin(p.rgb[i]))); ks += (p.w / sum) * ((1 - r) ** 2 / (2 * r)); }
    out[i] = clamp(toSrgb(1 + ks - Math.sqrt(ks * ks + 2 * ks)));
  }
  // A single paint stays exactly itself (the limits above would dull it a little).
  const only = parts.filter((p) => p.w > 0);
  return only.length === 1 ? [only[0].rgb[0], only[0].rgb[1], only[0].rgb[2]] : out;
}
export const mixHex = (parts: readonly (readonly [string, number])[]): string => toHex(mixPigments(parts.map(([c, w]) => ({ rgb: hexRGB(c), w }))));

/** Hue 0..360, saturation and value 0..1. */
export function rgbToHsv(c: ArrayLike<number>): RGB {
  const r = c[0], g = c[1], b = c[2], v = Math.max(r, g, b), d = v - Math.min(r, g, b);
  const h = d === 0 ? 0 : v === r ? ((g - b) / d + 6) % 6 : v === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, v ? d / v : 0, v];
}
export function hsvToRgb(h: number, s: number, v: number): RGB {
  const f = (n: number) => { const k = (n + h / 60) % 6; return v - v * s * Math.max(0, Math.min(k, 4 - k, 1)); };
  return [f(5), f(3), f(1)];
}
/** "#abc", "abc123", " #ABCDEF " -> "#aabbcc"; anything else -> null. */
export function parseHex(s: string): string | null {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(s.trim());
  if (!m) return null;
  const x = m[1].toLowerCase();
  return '#' + (x.length === 3 ? [...x].map((c) => c + c).join('') : x);
}

/** The pots on the palette. */
export const PIGMENTS: [string, string][] = [
  ['红', '#e8303c'], ['橙', '#ff8a1e'], ['黄', '#ffd91a'], ['绿', '#22a860'], ['青', '#19b7c9'], ['蓝', '#2456d8'], ['紫', '#7a3fd0'], ['粉', '#ff7fae'], ['棕', '#6b3d22'], ['白', '#ffffff'], ['黑', '#1d1a20'],
];
