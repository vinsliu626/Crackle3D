// The DIY editors' brushes and colours: what a stroke leaves in the recipe, and that the solver takes it up.
import { describe, expect, it } from 'vitest';
import { asset, FingerTool, rayTo, recipe, settle, World } from './helpers';
import { coatDabs, decorAt, drip, mirrored, onSkin, paintDabs, type CoatBrush, type DecorBrush, type PaintBrush, type V3 } from '../src/game/brushes';
import { mixHex, hsvToRgb, parseHex, rgbToHsv, toHex } from '../src/game/pigment';
import { hexRGB } from '../src/physics/materials';
import { rng } from '../src/geometry/sdf';
import { defaultShell, sanitizeRecipe, type Recipe, type Stroke } from '../src/game/recipe';
import { previewRecipe, toyKey } from '../src/game/diy';
import { compileMold } from '../src/geometry/moldspec';
import { dropLayer } from '../src/ui/shellpanel';

const S = asset('ball').surface, B = asset('ball').bounds, C: V3 = [0, (B.min[1] + B.max[1]) / 2, 0];
const spot = (x: number, y: number, z: number) => { const l = Math.hypot(x, y, z); return onSkin(S, [x / l, C[1] + y / l, z / l], 0.6)!; };
const coat = (more: Partial<CoatBrush>): CoatBrush => ({ tool: 'brush', size: 0.3, color: '#ff0000', amount: 0.5, th: 2, m: null, ...more });
/** Strokes of a coating tool over the front of the ball. */
const over = (b: CoatBrush, dirs: V3[]): Stroke[] => dirs.flatMap((d) => { const q = spot(...d); return coatDabs(b, q.p, q.n, [1, 0, 0], rng(4)); });
const LEFT: V3[] = [[-0.6, 0.1, 1], [-0.6, 0.4, 1], [-0.75, -0.2, 1], [-0.35, 0.5, 1]], RIGHT: V3[] = LEFT.map(([x, y, z]) => [-x, y, z]);
const tile = (w: World, d: V3, layer = 0) => w.tileAt(layer, ...spot(...d).p);

describe('colours', () => {
  it('mix like paint: blue and yellow give green, red and white pink, a pot alone stays itself', () => {
    const [r, g, b] = hexRGB(mixHex([['#2456d8', 1], ['#ffd91a', 1]]));
    expect(g).toBeGreaterThan(r + 0.1); expect(g).toBeGreaterThan(b + 0.1);
    const p = hexRGB(mixHex([['#e8303c', 1], ['#ffffff', 5]]));
    expect(p[0]).toBeGreaterThan(p[1] + 0.05); expect(p[1]).toBeGreaterThan(0.35);
    expect(mixHex([['#7a3fd0', 3]])).toBe('#7a3fd0');
    // More of one pulls the mix towards it.
    expect(hexRGB(mixHex([['#e8303c', 1], ['#ffffff', 20]]))[1]).toBeGreaterThan(p[1]);
  });
  it('hsv and hex go there and back; bad hex is refused', () => {
    for (const c of ['#ff8fa6', '#000000', '#ffffff', '#12ab9f', '#8040c0']) expect(toHex(hsvToRgb(...rgbToHsv(hexRGB(c))))).toBe(c);
    expect(parseHex('abc')).toBe('#aabbcc'); expect(parseHex(' #FF00aa ')).toBe('#ff00aa'); expect(parseHex('#12')).toBeNull(); expect(parseHex('red')).toBeNull();
  });
});

describe('coating tools', () => {
  it('spatula and roller set the thickness where they pass, the wiper bares the core, the rest stays as it was', () => {
    const w = new World(asset('ball'), recipe((r) => { r.shells[0].strokes = [...over(coat({ tool: 'spatula', th: 2.2 }), LEFT), ...over(coat({ tool: 'spatula', th: 0.4 }), RIGHT), ...over(coat({ tool: 'wipe', size: 0.25 }), [[0, 1, 0.1]])]; }), 'low'), sh = w.shell;
    expect(sh.thick[tile(w, LEFT[0])]).toBeGreaterThan(1.8); expect(sh.thick[tile(w, RIGHT[0])]).toBeLessThan(0.6);
    expect(sh.h[tile(w, LEFT[0])]).toBeGreaterThan(sh.h[tile(w, RIGHT[0])] * 2.5);
    expect(sh.thick[tile(w, [0, 0, -1])]).toBe(1);
    expect(sh.coated[tile(w, [0, 1, 0.1])]).toBe(0); expect(sh.coated[tile(w, [0, 0, -1])]).toBe(1);
  });

  it('where the coat is thin it cracks at a lighter press than where it is thick, and so does a thin coat as a whole', () => {
    /** The finger's pressure when the 4th and the 64th bond go. */
    const go = (f: (r: Recipe) => void) => {
      const w = new World(asset('ball'), recipe(f), 'medium'); settle(w, 0.2);
      const t = new FingerTool(w, 0, 0.24), ray = rayTo(0, 1.35, 0.7), at: number[] = []; t.begin(ray);
      for (let i = 0; i < 100 && at.length < 2; i++) { t.update(ray, i / 100, 1 / 60); w.step(1 / 60); if (!at.length && w.shell.brokenCount >= 4) at.push(i / 100); if (w.shell.brokenCount >= 64) at.push(i / 100); }
      return at;
    };
    const place = (th: number) => (r: Recipe) => { r.shells[0].strokes = over(coat({ tool: 'spatula', th, size: 0.55 }), [[0, 0.5, 1], [0.35, 0.6, 1], [-0.35, 0.6, 1], [0, 0.9, 0.8]]); };
    const thin = go(place(0.35)), thick = go(place(2.3)), all = [0, 0.45, 1].map((v) => go((r) => { r.shells[0].sliders.thickness = v; }));
    for (const k of [0, 1]) {
      expect(thick[k]).toBeGreaterThan(thin[k] * 1.4);
      expect(all[1][k]).toBeGreaterThan(all[0][k]); expect(all[2][k]).toBeGreaterThan(all[1][k]);
    }
  });

  it('a stroke of another material is that material there: its own cracks and its own sound code', () => {
    const w = new World(asset('ball'), recipe((r) => { r.shells = [{ ...defaultShell('sugar'), strokes: over(coat({ tool: 'brush', m: 'flex' }), LEFT) }]; }), 'low'), sh = w.shell, a = tile(w, LEFT[0]), b = tile(w, RIGHT[0]);
    expect(sh.tileMat[a]).toBe(1); expect(sh.tileMat[b]).toBe(0);
    expect(sh.matOf(a).critStrain).toBeGreaterThan(sh.matOf(b).critStrain * 1.5);
  });

  it('a spray is several light spots, a roller a band five dabs wide lying on the surface', () => {
    const q = spot(0, 0, 1), spray = coatDabs(coat({ tool: 'spray' }), q.p, q.n, [1, 0, 0], rng(1)), roll = coatDabs(coat({ tool: 'roller' }), q.p, q.n, [1, 0, 0], rng(1));
    expect(spray.length).toBe(5); expect(Math.max(...spray.map((s) => s.amount))).toBeLessThan(0.4);
    expect(roll.length).toBe(5); expect(Math.abs(roll[4].x - roll[0].x)).toBeGreaterThan(0.8); expect(Math.abs(roll[4].z - roll[0].z)).toBeLessThan(0.05);
  });

  it('taking a layer off takes its paint, and paint on outer layers moves in with them', () => {
    const q = { shells: [defaultShell('sugar'), defaultShell('chocolate'), defaultShell('glaze')], paint: [{ layer: -1 }, { layer: 0 }, { layer: 1 }, { layer: 2 }] };
    dropLayer(q, 1);
    expect(q.shells.map((s) => s.type)).toEqual(['sugar', 'glaze']); expect(q.paint.map((d) => d.layer)).toEqual([-1, 0, 1]);
  });
});

describe('painting', () => {
  const brush = (more: Partial<PaintBrush>): PaintBrush => ({ tool: 'brush', size: 0.12, color: '#00ff00', a: 1, f: 'gloss', s: 'star', sym: 'none', ...more });
  it('symmetry mirrors a dab once or three times, and not on the seam', () => {
    const q = spot(0.6, 0.3, 0.8), seam = spot(0, 0.2, 1);
    expect(paintDabs(brush({}), S, q.p, q.n, 0, true, rng(1))).toHaveLength(1);
    const two = paintDabs(brush({ sym: 'x' }), S, q.p, q.n, 0, true, rng(1));
    expect(two).toHaveLength(2); expect(two[1].x).toBeCloseTo(-two[0].x, 1); expect(two[1].nx).toBeCloseTo(-two[0].nx, 5);
    expect(paintDabs(brush({ sym: 'xz' }), S, q.p, q.n, 0, true, rng(1))).toHaveLength(4);
    expect(paintDabs(brush({ sym: 'x' }), S, seam.p, seam.n, 0, true, rng(1))).toHaveLength(1);
  });
  it('a drip runs downhill on the surface, thins, ends in a drop, and stops on level ground', () => {
    const q = spot(0.3, 0.7, 0.8), run = drip(S, q.p, q.n, 0.09, 0.7);
    expect(run.length).toBeGreaterThan(8);
    for (let i = 1; i < run.length; i++) {
      expect(run[i].p[1]).toBeLessThan(run[i - 1].p[1]);
      expect(Math.abs(Math.hypot(run[i].p[0], run[i].p[1] - C[1], run[i].p[2]) - 1)).toBeLessThan(0.03);
    }
    expect(run[run.length - 2].r).toBeLessThan(run[1].r); expect(run[run.length - 1].r).toBeGreaterThan(run[run.length - 2].r);
    expect(drip(S, spot(0, 1, 0).p, [0, 1, 0], 0.09, 0.7).length).toBeLessThan(4);
  });
});

describe('decorations and steps', () => {
  const b = (more: Partial<DecorBrush>): DecorBrush => ({ kind: 'bead', size: 1, color: '#ffffff', rot: 0, attach: 0.5, count: 1, spread: 0.5, mirror: false, ...more });
  it('a handful lands on the surface, spread out; a pair is mirrored', () => {
    const q = spot(0, 0.4, 1), many = decorAt(b({ count: 20 }), S, q.p, q.n, rng(2)), pair = decorAt(b({ kind: 'ears', mirror: true }), S, spot(0.6, 0.8, 0).p, spot(0.6, 0.8, 0).n, rng(2));
    expect(many).toHaveLength(20);
    for (const p of many) expect(Math.abs(Math.hypot(p.x, p.y - C[1], p.z) - 1)).toBeLessThan(0.03);
    expect(new Set(many.map((p) => p.x.toFixed(3) + p.y.toFixed(3))).size).toBe(20);
    expect(pair).toHaveLength(2); expect(pair[1].x).toBeCloseTo(-pair[0].x, 1); expect(mirrored({ ...pair[0], x: 0 }, S)).toBeNull();
  });
  it('paint and outside decorations change the toy without building it anew; a slider does not', () => {
    const r = recipe(), p = structuredClone(r) as Recipe, q = spot(0, 0, 1);
    p.paint.push(...paintDabs({ tool: 'brush', size: 0.1, color: '#ffffff', a: 1, f: 'matte', s: 'dot', sym: 'none' }, S, q.p, q.n, 0, true, rng(1)));
    p.decor.placed.push(...decorAt(b({}), S, q.p, q.n, rng(1))); p.name = 'x';
    expect(toyKey(p)).toBe(toyKey(r));
    p.shells[0].sliders.hardness += 0.1; expect(toyKey(p)).not.toBe(toyKey(r));
    // Everything a brush leaves survives a save.
    expect(sanitizeRecipe(JSON.parse(JSON.stringify(p)), ['ball']).paint).toEqual(p.paint);
    expect(sanitizeRecipe(JSON.parse(JSON.stringify(p)), ['ball']).decor.placed).toEqual(p.decor.placed);
  });
  it('before the coat goes on, neither its paint nor what is stuck on it is shown; an inner coat can be worked on alone', () => {
    const r = recipe((x) => { x.shells = [defaultShell('sugar'), defaultShell('glaze')]; const q = spot(0, 0, 1); for (const layer of [-1, 0, 1]) x.paint.push(...paintDabs({ tool: 'brush', size: 0.1, color: '#ffffff', a: 1, f: 'matte', s: 'dot', sym: 'none' }, S, q.p, q.n, layer, true, rng(1))); x.decor.placed = decorAt(b({}), S, q.p, q.n, rng(1)); });
    const early = previewRecipe(r, 'filling');
    expect(early.shells).toHaveLength(0); expect(early.paint.map((d) => d.layer)).toEqual([-1]); expect(early.decor.placed).toHaveLength(0);
    const inner = previewRecipe(r, 'paint', 1);
    expect(inner.shells.map((s) => s.type)).toEqual(['sugar']); expect(inner.paint.map((d) => d.layer)).toEqual([-1, 0]);
    expect(previewRecipe(r, 'finish')).toBe(r);
  });
  it('the knife trims a mold flat', () => {
    const r = recipe(), whole = compileMold({ mold: 'ball', edit: r.moldEdit });
    r.moldEdit.cuts = [{ nx: 0, ny: 1, nz: 0, d: 1.4 }];
    const cut = compileMold({ mold: 'ball', edit: r.moldEdit });
    expect(cut.problem).toBeNull(); expect(whole.sdf(0, 1.6, 0)).toBeLessThan(0); expect(cut.sdf(0, 1.6, 0)).toBeGreaterThan(0.1); expect(cut.sdf(0, 1.2, 0)).toBeLessThan(0);
    expect(cut.bounds.max[1]).toBeGreaterThan(1.4); expect(cut.bounds.max[1]).toBeLessThan(1.55);
  });
});
