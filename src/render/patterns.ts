// Procedural colouring of the shell tiles and the filler surface. Pure functions of rest geometry,
// so a recipe always renders the same and every mold goes through the same code.
import { noise3 } from '../geometry/sdf';
import type { Bounds } from '../geometry/tetmesh';

export type RGB = [number, number, number];

export function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}
export function lin(rgb: RGB): RGB { return [srgbToLinear(rgb[0]), srgbToLinear(rgb[1]), srgbToLinear(rgb[2])]; }
export function mix(a: RGB, b: RGB, t: number): RGB { return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]; }
export function shade(a: RGB, k: number): RGB { return [a[0] * k, a[1] * k, a[2] * k]; }
function hsl(h: number, s: number, l: number): RGB {
  const f = (n: number) => { const k = (n + h * 12) % 12, a = s * Math.min(l, 1 - l); return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)); };
  return [f(0), f(8), f(4)];
}

/**
 * Shell tile colour (sRGB) for a pattern. p: tile centroid, n: tile normal, base: painted tile colour,
 * h: hash of the tile in 0..1 (stable per tile).
 */
export function shellPattern(name: string, p: ArrayLike<number>, n: ArrayLike<number>, base: RGB, b: Bounds, h: number): RGB {
  const y = (p[1] - b.min[1]) / Math.max(1e-3, b.max[1] - b.min[1]);
  const front = n[2];
  switch (name) {
    case 'layers': { const band = Math.floor(y * 5); return band % 2 ? mix(base, [1, 1, 1], 0.45) : base; }
    case 'rainbow': return mix(hsl(y * 0.85, 0.75, 0.72), base, 0.15);
    case 'grid': {
      // Moulded grooves (chocolate bar): darker lines across the two axes that lie in the surface.
      const ax = Math.abs(n[0]), ay = Math.abs(n[1]), az = Math.abs(n[2]);
      const near = (v: number) => { const f = (((v * 2.4) % 1) + 1) % 1; return Math.min(f, 1 - f) < 0.07; };
      const line = ay >= ax && ay >= az ? near(p[0]) || near(p[2]) : ax >= az ? near(p[2]) : near(p[0]);
      return line ? shade(base, 0.72) : mix(base, [1, 1, 1], 0.05);
    }
    case 'seeds': return base; // seeds are surface decals (see ToyView speckles)
    case 'peel': return mix(base, shade(base, 0.82), noise3(p[0] * 6, p[1] * 6, p[2] * 6) * 0.5 + 0.5);
    case 'rind': {
      // Watermelon slice: the flat cut face is the flesh (shell colour); the dome is striped green rind
      // with a pale band just under the cut.
      if (n[1] > 0.75) return base;
      if (y > 0.86) return [0.9, 0.96, 0.82];
      const s = Math.sin(Math.atan2(p[2], p[0]) * 9 + noise3(p[0] * 3, p[1] * 3, p[2] * 3) * 1.4);
      return s > 0.2 ? [0.12, 0.4, 0.17] : [0.38, 0.68, 0.3];
    }
    case 'crust': return mix(base, [0.62, 0.36, 0.18], Math.max(0, y - 0.55) * 1.8 * (0.7 + 0.3 * h));
    case 'icing': return y > 0.62 + noise3(p[0] * 5, 0, p[2] * 5) * 0.08 ? [1, 0.97, 0.95] : base;
    case 'caramel': return y > 0.7 - Math.max(0, noise3(p[0] * 4, 0, p[2] * 4)) * 0.3 ? [0.78, 0.45, 0.16] : base;
    case 'macaron': return Math.abs(y - 0.5) < 0.09 ? [1, 0.96, 0.9] : base;
    case 'galaxy': {
      const g = mix([0.12, 0.1, 0.32], [0.55, 0.25, 0.65], noise3(p[0] * 2.5, p[1] * 2.5, p[2] * 2.5) * 0.5 + 0.5);
      return mix(g, base, 0.15); // stars are surface decals (see ToyView speckles)
    }
    case 'peach': return mix(base, [1, 0.55, 0.5], Math.max(0, front * 0.6 + (y - 0.5)) * 0.8);
    case 'muzzle': return front > 0.55 && y < 0.55 && y > 0.2 ? [1, 0.97, 0.93] : base;
    case 'ears': return y > 0.82 ? shade(base, 0.85) : base;
    case 'paw': return front > 0.7 && h < 0.3 ? [1, 0.7, 0.76] : base;
    default: return base;
  }
}

/** Filler surface colour: two-tone swirl marbling driven by 3D noise over the rest position. */
export function fillerColor(p: ArrayLike<number>, c1: RGB, c2: RGB, swirl: number): RGB {
  if (swirl <= 0.01) return c1;
  const q = 2.2;
  const w = noise3(p[0] * q + 4.1, p[1] * q, p[2] * q - 2.3);
  const s = Math.sin((p[1] * 3.5 + w * 4) * (1 + swirl * 2));
  const t = Math.max(0, Math.min(1, (s - (1 - swirl * 1.6)) * 2.5));
  return mix(c1, c2, t);
}
