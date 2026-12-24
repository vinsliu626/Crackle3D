// Ready-made recipes and the dice. Both are ordinary recipes: the same data the DIY editors write, the same solver,
// open to every change. A decoration's place is found on the mold's own shape, so it sits right on any mold.
import { compileMold } from '../geometry/moldspec';
import { MOLDS, getMold } from '../geometry/molds';
import { rng, type SDF } from '../geometry/sdf';
import { FILLINGS, FILLING_TYPES, type FillerSliders, type FillerType, type FillingSliders, type FillingType, type ShellSliders, type ShellType } from '../physics/materials';
import { make } from './choices';
import { DECOR } from './decorkinds';
import { applyMold } from './diy';
import { FILLER_TYPES, SHELL_TYPES, defaultRecipe, defaultShell, newId, type Capsule, type CoreRegion, type DecorKind, type Placed, type Recipe, type ShellLayer } from './recipe';

type V3 = [number, number, number];

/** Where a ray from inside the shape, `from`, going along `d`, comes out, and the way the surface faces there. */
export function skinPoint(sdf: SDF, from: V3, d: V3): { p: V3; n: V3 } {
  const l = Math.hypot(...d) || 1, u: V3 = [d[0] / l, d[1] / l, d[2] / l];
  let lo = 0, hi = 3.2;
  // The last crossing going out: a bear's ear, not the head below it.
  for (let t = hi; t > 0; t -= 0.04) if (sdf(from[0] + u[0] * t, from[1] + u[1] * t, from[2] + u[2] * t) < 0) { lo = t; hi = t + 0.04; break; }
  for (let i = 0; i < 18; i++) { const t = (lo + hi) / 2; if (sdf(from[0] + u[0] * t, from[1] + u[1] * t, from[2] + u[2] * t) < 0) lo = t; else hi = t; }
  const p: V3 = [from[0] + u[0] * lo, from[1] + u[1] * lo, from[2] + u[2] * lo], e = 0.01;
  const g: V3 = [sdf(p[0] + e, p[1], p[2]) - sdf(p[0] - e, p[1], p[2]), sdf(p[0], p[1] + e, p[2]) - sdf(p[0], p[1] - e, p[2]), sdf(p[0], p[1], p[2] + e) - sdf(p[0], p[1], p[2] - e)], m = Math.hypot(...g) || 1;
  return { p, n: [g[0] / m, g[1] / m, g[2] / m] };
}

/** Sticks decorations on a recipe's shape: each at the end of a direction from a point inside. */
function stick(r: Recipe) {
  const m = compileMold({ mold: r.mold, edit: r.moldEdit }), B = m.bounds, c: V3 = [(B.min[0] + B.max[0]) / 2, (B.min[1] + B.max[1]) / 2, (B.min[2] + B.max[2]) / 2];
  return (kind: DecorKind, d: V3, o: { s?: number; color?: string; rot?: number; attach?: number; from?: V3 } = {}) => {
    const { p, n } = skinPoint(m.sdf, o.from ?? c, d), at: Placed = { kind, x: p[0], y: p[1], z: p[2], nx: n[0], ny: n[1], nz: n[2], s: o.s ?? 1, color: o.color ?? DECOR[kind].color, rot: o.rot ?? 0, attach: o.attach ?? 0.6 };
    r.decor.placed.push(at);
  };
}
const shell = (type: ShellType, color: string, s: Partial<ShellSliders> = {}, more: Partial<ShellLayer> = {}): ShellLayer => { const l = defaultShell(type, color); Object.assign(l.sliders, s); return Object.assign(l, more); };
const core = (r: Recipe, type: FillerType, color: string, color2: string, s: Partial<FillerSliders> = {}, swirl = 0.3): void => { Object.assign(r.filler, { type, color, color2, swirl }); Object.assign(r.filler.sliders, s); };
const region = (r: Recipe, shape: CoreRegion['shape'], size: number, type: FillerType, color: string, at: V3 = [0, 1, 0]): void => { r.regions.push({ shape, x: at[0], y: at[1], z: at[2], size, type, blend: [], sliders: { ...r.filler.sliders }, color }); };
/** A sac in the middle of the toy, moved by `at` (share of its half size) and `k` times the usual radius. */
const sac = (r: Recipe, type: FillingType, s: Partial<FillingSliders> = {}, at: V3 = [0, 0, 0], k = 1, more: Partial<Capsule> = {}): void => {
  const B = getMold(r.mold).bounds, c = make(B, type, s, k);
  c.x += (at[0] * (B.max[0] - B.min[0])) / 2; c.y += (at[1] * (B.max[1] - B.min[1])) / 2; c.z += (at[2] * (B.max[2] - B.min[2])) / 2;
  r.fillings.push(Object.assign(c, more));
};
const none = { glitter: 0, stars: 0, beads: 0, bubbles: 0, chips: 0, fruit: 0 };

export interface Demo { id: string; name: string; note: string; mold: string; make: (r: Recipe) => void }
export const DEMOS: Demo[] = [
  { id: 'strawberry', name: '草莓糖壳果酱', note: '薄糖壳一裂，果酱就涌出来', mold: 'strawberry', make: (r) => {
    core(r, 'foam', '#ffdfe2', '#ff9fb0', { soft: 0.65 }); r.shells = [shell('sugar', '#ff3f5e', { hardness: 0.5, thickness: 0.4 })];
    sac(r, 'jam', { fill: 0.95, pressure: 0.5, burst: 0.28, visc: 0.4 }, [0, 0.05, 0], 1.1); Object.assign(r.decor, none, { fruit: 0.3 });
  } },
  { id: 'choco-cream', name: '巧克力脆皮奶油', note: '厚实的闷裂声，里面是打发奶油', mold: 'heart', make: (r) => {
    core(r, 'cream', '#fff1dc', '#e8c7a0', { soft: 0.75 }); r.shells = [shell('chocolate', '#4a2616', { thickness: 0.6 })];
    sac(r, 'creamfill', { fill: 1, pressure: 0.6, burst: 0.03, wall: 0.15, visc: 0.3 }, [0, 0.08, 0], 1.35); Object.assign(r.decor, none);
    const put = stick(r); for (const [x, y, k] of [[-0.45, 0.35, 0.4], [0.1, 0.5, 2.1], [0.5, 0.1, 1.2], [-0.1, -0.25, 5], [0.3, -0.5, 3.4]]) put('chip', [x, y, 1], { rot: k, color: '#fff1dc', attach: 0.4 });
  } },
  { id: 'rainbow', name: '彩虹多层夹心球', note: '两层彩色软芯，中间是一颗彩虹夹心', mold: 'ball', make: (r) => {
    core(r, 'jelly', '#ffe27a', '#ffb0d0', { soft: 0.6 }, 0.5); r.filler.mode = 'rainbow';
    region(r, 'band', 0.2, 'cream', '#8fd8ff'); r.shells = [shell('rainbow', '#ff8fc0', { thickness: 0.4 }, { mode: 'rainbow' })];
    sac(r, 'rainbowfill', { fill: 1, pressure: 0.5, burst: 0.25 }, [0, 0, 0], 0.95, { inner: { type: 'sprinkles', color: FILLINGS.sprinkles.color, ratio: 0.5 } }); Object.assign(r.decor, none, { glitter: 0.2 });
  } },
  { id: 'crystal-jelly', name: '透明水晶果冻球', note: '看得见里面的气泡和小爱心', mold: 'crystal', make: (r) => {
    core(r, 'crystal', '#dff2ff', '#ffffff', { soft: 0.7, elastic: 0.75 }, 0.05); r.shells = [shell('crystal', '#eaf3ff', { thickness: 0.12, hardness: 0.35 })];
    sac(r, 'hiddenheart', { fill: 1, pressure: 0.4, burst: 0.3, clarity: 1 }, [0, 0, 0], 0.9); Object.assign(r.decor, none, { bubbles: 0.5, glitter: 0.35 });
  } },
  { id: 'paw', name: '猫爪慢回弹', note: '没有夹心，专心按：按下去的坑慢慢回来', mold: 'paw', make: (r) => {
    core(r, 'foam', '#fff0ec', '#ff9fbb', { soft: 0.75, rebound: 0.12, viscous: 0.6 }); r.shells = [shell('glaze', '#fff6f2', { thickness: 0.25, hardness: 0.3 })];
    Object.assign(r.decor, none);
  } },
  { id: 'honey-pudding', name: '蜂蜜爆浆布丁', note: '焦糖脆面，蜂蜜慢慢淌下来', mold: 'pudding', make: (r) => {
    core(r, 'jelly', '#ffe08a', '#ffcf5c', { soft: 0.65 }); r.shells = [shell('caramel', '#c2691f', { thickness: 0.4 }, { coverage: 'top', cover: 0.55 })];
    sac(r, 'honey', { fill: 1, pressure: 0.6, burst: 0.22, visc: 0.35 }, [0, 0.05, 0], 1.15); Object.assign(r.decor, none, { bubbles: 0.1 });
    const put = stick(r); put('cream', [0, 1, 0], { s: 1.2, attach: 0.5 }); put('fruit', [0.45, 1, 0.35], { s: 0.9, color: '#ff4f5e', attach: 0.4 });
  } },
  { id: 'macaron', name: '双层脆皮马卡龙', note: '外面一层糖霜，里面一层饼干，分两次裂', mold: 'macaron', make: (r) => {
    core(r, 'cream', '#fff4f7', '#ffb8d2', { soft: 0.5 }); r.shells = [shell('biscuit', '#f3c98f', { thickness: 0.35 }), shell('glaze', '#ff9ec7', { thickness: 0.3 })];
    sac(r, 'custard', { fill: 0.95, pressure: 0.5, burst: 0.28 }, [0, 0, 0], 1); Object.assign(r.decor, none);
  } },
  { id: 'galaxy', name: '星空亮粉凝胶球', note: '黏糊糊的凝胶，拉得出丝，满是亮粉', mold: 'galaxy', make: (r) => {
    core(r, 'gel', '#2b3a8f', '#c35cff', { viscous: 0.7 }, 0.6); r.filler.mode = 'galaxy'; r.shells = [shell('ice', '#5a4fc0', { thickness: 0.2, hardness: 0.4 }, { mode: 'galaxy', color2: '#ff9be0' })];
    sac(r, 'galaxyliquid', { fill: 1, pressure: 0.5, burst: 0.25 }, [0, 0, 0], 0.95, { inner: { type: 'glitterfill', color: FILLINGS.glitterfill.color, ratio: 0.45 } }); Object.assign(r.decor, none, { glitter: 1, stars: 0.8 });
    const put = stick(r); for (const [x, y, z, s] of [[-0.5, 0.6, 0.9, 1], [0.6, 0.3, 0.8, 0.8], [0.1, -0.35, 1, 0.7]]) put('star', [x, y, z], { s, attach: 0.35, rot: x });
  } },
  { id: 'bead-bear', name: '泡沫颗粒脆皮小熊', note: '沙沙的颗粒手感，肚子里还有彩珠', mold: 'bear', make: (r) => {
    core(r, 'beads', '#fff2e0', '#ffcf9e', { soft: 0.72 }); r.shells = [shell('wax', '#c98a5a', { thickness: 0.4 })];
    sac(r, 'foambeads', { fill: 1, pressure: 0.9, burst: 0.02, wall: 0.1 }, [0, -0.08, 0.05], 1.15); Object.assign(r.decor, none, { beads: 0.9, face: 'smile' });
    stick(r)('bow', [0, -0.05, 1], { from: [0, 1.55, 0], s: 1.1, attach: 0.7 });
  } },
  { id: 'cake', name: '多夹心彩色蛋糕', note: '四颗不同的夹心，捏到哪颗破哪颗', mold: 'cake', make: (r) => {
    core(r, 'fastfoam', '#ffe9b0', '#ffc0d4', { soft: 0.6 }, 0.6); region(r, 'top', 0.45, 'cream', '#ffd6e6'); r.shells = [shell('wax', '#ffb7cf', { thickness: 0.3 }, { mode: 'gradient', color2: '#fff1c9' })];
    const kinds: [FillingType, number, number][] = [['jam', -0.42, -0.36], ['blueberry', 0.42, -0.36], ['custard', -0.42, 0.36], ['syrup', 0.42, 0.36]];
    for (const [t, x, z] of kinds) sac(r, t, { fill: 1, pressure: 0.5, burst: 0.25 }, [x, -0.12, z], 0.62);
    Object.assign(r.decor, none, { fruit: 0.2, pattern: 'layers' });
    const put = stick(r); for (let i = 0; i < 7; i++) { const a = (i / 7) * Math.PI * 2; put('pearl', [Math.cos(a) * 1.4, 0.55, Math.sin(a) * 1.4], { color: ['#ff9ec4', '#8fd0ff', '#ffe08a'][i % 3], attach: 0.5 }); }
  } },
  { id: 'egg', name: '空心蛋壳', note: '里面几乎是空气，一捏就塌的脆响', mold: 'ball', make: (r) => {
    r.moldEdit.sy = 1.18; r.moldEdit.sx = r.moldEdit.sz = 0.88;
    core(r, 'air', '#fff6e4', '#ffe08a', { soft: 0.8 }, 0.1); r.shells = [shell('egg', '#f0cfae', { thickness: 0.3, brittle: 0.8 })];
    Object.assign(r.decor, none);
  } },
  { id: 'ice-blueberry', name: '冰晶外壳蓝莓果冻', note: '清脆的薄冰，下面是蓝莓果冻', mold: 'cube', make: (r) => {
    core(r, 'jelly', '#8f9bff', '#c9b8ff', { soft: 0.6, elastic: 0.6 }); r.shells = [shell('ice', '#cfeeff', { thickness: 0.3 })];
    sac(r, 'blueberry', { fill: 1, pressure: 0.55, burst: 0.25 }, [0, 0, 0], 1.05); Object.assign(r.decor, none, { bubbles: 0.3 });
    const put = stick(r); put('crystal', [-0.35, 1, 0.3], { s: 0.9, attach: 0.45 }); put('crystal', [0.35, 1, -0.1], { s: 0.7, rot: 1, color: '#bfe8ff', attach: 0.45 });
  } },
  { id: 'donut', name: '彩虹糖粒甜甜圈', note: '只有上面裹糖霜，糖粒一捏就掉', mold: 'donut', make: (r) => {
    core(r, 'foam', '#f3c98f', '#d99550', { soft: 0.5, rebound: 0.5 }); r.shells = [shell('sugar', '#ff8fc0', { thickness: 0.4 }, { coverage: 'top', cover: 0.55 })];
    Object.assign(r.decor, none, { pattern: 'seeds' }); const put = stick(r), rand = rng(7), colors = ['#ff5f86', '#ffd34f', '#7fd4ff', '#8fe08a', '#ffffff', '#b79be6'];
    for (let i = 0; i < 34; i++) { const a = (i / 34) * Math.PI * 2 + rand() * 0.2, q = 0.7 + (rand() - 0.5) * 0.46; put('sprinkle', [0.0001, 1, 0], { from: [Math.cos(a) * q, 0.4, Math.sin(a) * q], rot: rand() * 6.3, color: colors[i % 6], attach: 0.12 + 0.3 * rand() }); }
  } },
  { id: 'orange', name: '可剥皮橘子', note: '用「剥离脆皮」撕：皮是软的，一大片一大片下来', mold: 'orange', make: (r) => {
    core(r, 'jelly', '#ffb347', '#ffd98a', { soft: 0.55 }, 0.4); region(r, 'band', 0.12, 'cotton', '#fff6df'); r.shells = [shell('flex', '#ff9a2e', { adhesion: 0.05, thickness: 0.5, tough: 0.8 }, { glue: 0.1 })];
    for (let i = 0; i < 3; i++) { const a = (i / 3) * Math.PI * 2 + 0.5; sac(r, 'syrup', { fill: 1, pressure: 0.4, burst: 0.3 }, [Math.cos(a) * 0.36, 0, Math.sin(a) * 0.36], 0.62, { color: '#ff8a1f' }); }
    Object.assign(r.decor, none);
  } },
  { id: 'lava', name: '多层巧克力熔岩球', note: '三层壳各裂各的，最里面是流动的巧克力', mold: 'ball', make: (r) => {
    core(r, 'densefoam', '#7a4426', '#4a2616', { soft: 0.7 }); r.shells = [shell('biscuit', '#c98a4b', { thickness: 0.3 }), shell('chocolate', '#5c3220', { thickness: 0.4 }), shell('caramel', '#d9812a', { thickness: 0.2 }, { mode: 'marble', color2: '#fff1d6' })];
    sac(r, 'chocosauce', { fill: 1, pressure: 0.65, burst: 0.2, visc: 0.3 }, [0, 0, 0], 1.1, { inner: { type: 'caramelsauce', color: FILLINGS.caramelsauce.color, ratio: 0.55 } }); Object.assign(r.decor, none);
  } },
];

/** A demo as a recipe of the player's own: a fresh id, everything open to change. */
export function demoRecipe(d: Demo): Recipe {
  const r = applyMold(defaultRecipe(d.mold), d.mold);
  r.id = newId(); r.name = d.name; r.fillings = []; r.regions = []; d.make(r);
  return r;
}

const ADJ = ['软乎乎', '咔嚓', '流心', '甜甜', '亮晶晶', '困困', '爆浆', '泡泡', '云朵', '奇妙'];
/** Rolls a whole recipe. The same seed gives the same toy. */
export function randomRecipe(seed = (Math.random() * 2 ** 31) | 0): Recipe {
  const rand = rng(seed || 1), pick = <T>(l: readonly T[]): T => l[Math.floor(rand() * l.length)], u = (a: number, b: number) => a + (b - a) * rand();
  const hue = rand(), tint = (h: number, s: number, l: number) => hsl(h - Math.floor(h), s, l);
  const m = pick(MOLDS), r = applyMold(defaultRecipe(m.id), m.id);
  r.id = newId(); r.name = `${pick(ADJ)}${m.name}`.slice(0, 24); r.fillings = []; r.regions = [];
  // Sponge and jelly more often than the odd ones, which are fun once.
  const type = rand() < 0.75 ? pick(['foam', 'silicone', 'jelly', 'gel', 'cream', 'fastfoam', 'beads', 'crystal'] as const) : pick(FILLER_TYPES);
  core(r, type, tint(hue, 0.75, 0.82), tint(hue + u(0.08, 0.4), 0.8, 0.72), { soft: u(0.35, 0.8), elastic: u(0.3, 0.7), viscous: u(0.2, 0.7), rebound: u(0.1, 0.7) }, u(0.1, 0.7));
  const n = rand() < 0.08 ? 0 : rand() < 0.68 ? 1 : rand() < 0.75 ? 2 : 3;
  r.shells = Array.from({ length: n }, () => {
    const t = pick(SHELL_TYPES), h = hue + pick([0, 0.08, 0.5, -0.1]);
    return shell(t, t === 'chocolate' ? '#5c3220' : tint(h, u(0.55, 0.9), u(0.6, 0.78)), { thickness: u(0.2, 0.6) / Math.sqrt(n), hardness: u(0.3, 0.7), adhesion: u(0.2, 0.7) }, { mode: rand() < 0.7 ? 'solid' : pick(['gradient', 'marble', 'rainbow', 'pearl', 'galaxy'] as const), color2: tint(h + 0.12, 0.8, 0.85) });
  });
  if (n === 1 && rand() < 0.2) Object.assign(r.shells[0], { coverage: pick(['top', 'bottom'] as const), cover: u(0.45, 0.65) });
  // Fluid cores take no sacs.
  if (type !== 'liquid' && type !== 'air') {
    const k = rand(), easy = (): Partial<FillingSliders> => ({ fill: 1, pressure: u(0.4, 0.65), burst: u(0.18, 0.35), visc: u(0.25, 0.6) }), t = () => pick(FILLING_TYPES.filter((f) => f !== 'airpocket'));
    if (k > 0.55) sac(r, t(), easy(), [0, 0, 0], u(0.85, 1.1));
    else if (k > 0.25) { const f = t(); sac(r, f, easy(), [0, 0, 0], 1, { inner: { type: pick(FILLING_TYPES.filter((q) => q !== f && q !== 'airpocket')), color: tint(hue + 0.5, 0.8, 0.6), ratio: 0.5 } }); }
    else if (k > 0.1) for (const x of [-0.36, 0.36]) sac(r, t(), easy(), [x, 0, 0], 0.6);
  }
  Object.assign(r.decor, none, { glitter: rand() < 0.4 ? u(0.2, 0.9) : 0, bubbles: rand() < 0.3 ? u(0.2, 0.6) : 0, fruit: rand() < 0.2 ? u(0.2, 0.5) : 0, stars: rand() < 0.15 ? u(0.3, 0.7) : 0 });
  if (rand() < 0.6) {
    const put = stick(r), kind = pick(['star', 'heart', 'flower', 'pearl', 'bead', 'sprinkle', 'crystal', 'chip', 'fruit'] as const), many = kind === 'sprinkle' ? 22 : kind === 'pearl' || kind === 'bead' ? 12 : 4;
    for (let i = 0; i < many; i++) put(kind, [u(-1, 1), u(-0.1, 1), u(0.1, 1.2)], { s: u(0.8, 1.2), rot: u(0, 6.28), color: tint(hue + u(-0.15, 0.6), 0.85, 0.66), attach: u(0.2, 0.7) });
  }
  return r;
}
function hsl(h: number, s: number, l: number): string {
  const f = (n: number) => { const k = (n + h * 12) % 12; return Math.round(255 * (l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1)))).toString(16).padStart(2, '0'); };
  return `#${f(0)}${f(8)}${f(4)}`;
}
