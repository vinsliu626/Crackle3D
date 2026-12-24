// Takes the pictures shown on the DIY option cards: every option is really made, pressed, squeezed or burst by the
// game's own solver and drawn by its own renderer. Run by tools/pictures.mjs (npm run pictures), never shipped.
import * as THREE from 'three';
import { Stage } from '../src/render/stage';
import { ToyView } from '../src/render/toyview';
import { World, type Quality } from '../src/physics/world';
import { FingerTool, SqueezeTool } from '../src/physics/tools';
import { buildAsset, assetKey, assetRequest } from '../src/game/assetbuild';
import { applyMold } from '../src/game/diy';
import { MOLDS } from '../src/geometry/molds';
import type { BodyAsset } from '../src/geometry/build';
import { FILLINGS, FILLING_TYPES, type FillerType, type FillingType, type ShellType } from '../src/physics/materials';
import { FILLER_TYPES, SHELL_TYPES, defaultCapsule, defaultRecipe, defaultShell, type Recipe } from '../src/game/recipe';
import { ADORN, BENCH_TOOLS, COAT_TOOLS, COLOR_MODES, COVERAGE, FACES, FINISHES, HAND_TOOLS, PAINT_CARDS, PARTICLES, PATTERNS, QUICK_FILLINGS } from '../src/game/choices';
import { coatDabs, decorAt, onSkin, paintDabs, type CoatBrush, type PaintBrush, type V3 as P3 } from '../src/game/brushes';
import { DECOR } from '../src/game/decorkinds';
import { DEMOS, demoRecipe } from '../src/game/demos';
import { rng } from '../src/geometry/sdf';
import { HandTools } from '../src/physics/hand';
import { PinchTool } from '../src/physics/tools';
import { makeProp, type PropKind } from '../src/render/props';
import type { ToolName } from '../src/physics/protocol';

const SIZE = 320;
/** Pixels of one picture; the demo cards are bigger than the option cards. */
let OUT = 176;
const canvas = document.getElementById('c') as HTMLCanvasElement;
const stage = new Stage(canvas, 'high');
// The bench without its props: a plain mat under the toy, so see-through materials have something to show.
for (const o of [...stage.scene.children]) if ((o as THREE.Mesh).isMesh) stage.scene.remove(o);
stage.scene.background = new THREE.Color('#ffdbe3');
const mat = document.createElement('canvas'); mat.width = mat.height = 512;
{
  const g = mat.getContext('2d')!;
  g.fillStyle = '#ef8ba2'; g.fillRect(0, 0, 512, 512);
  g.strokeStyle = '#ffc3cf'; g.lineWidth = 7;
  for (let i = 0; i <= 512; i += 64) { g.beginPath(); g.moveTo(i, 0); g.lineTo(i, 512); g.moveTo(0, i); g.lineTo(512, i); g.stroke(); }
}
const tex = new THREE.CanvasTexture(mat); tex.colorSpace = THREE.SRGBColorSpace; tex.wrapS = tex.wrapT = THREE.RepeatWrapping; tex.repeat.set(9, 9); tex.anisotropy = 8;
const floor = new THREE.Mesh(new THREE.PlaneGeometry(24, 24), new THREE.MeshStandardMaterial({ map: tex, roughness: 0.8 }));
floor.rotation.x = -Math.PI / 2; floor.position.y = -0.002; floor.receiveShadow = true;
stage.scene.add(floor);
stage.scene.fog = new THREE.Fog('#ffdbe3', 6.5, 12);

interface Shot {
  id: string;
  recipe: Recipe;
  /** Runs before the picture is taken. */
  act?: (w: World) => void;
  yaw?: number; pitch?: number;
  /** Frame the toy only, or everything lying around it too. */
  zoom?: number; look?: [number, number, number];
  /** Turns the camera toward the side the filling came out of. */
  follow?: boolean;
  xray?: boolean;
  quality?: Quality;
}

const assets = new Map<string, BodyAsset>();
const assetFor = (r: Recipe) => { const q = assetRequest(r), k = assetKey(q); let a = assets.get(k); if (!a) { a = buildAsset(k, q); if (assets.size > 3) assets.clear(); assets.set(k, a); } return a; };
const steps = (w: World, n: number, f?: (i: number) => void) => { for (let i = 0; i < n; i++) { f?.(i); w.step(1 / 60); } };

/** A finger pressing down on the front of the toy (`t` seconds at `p`), then lifted unless `hold`. */
const press = (at: [number, number, number], p: number, t: number, hold = false) => (w: World) => {
  const o = [at[0] * 2, 5.2, 5.5], d = [at[0] - o[0], at[1] - o[1], at[2] - o[2]], l = Math.hypot(d[0], d[1], d[2]);
  const ray = { ox: o[0], oy: o[1], oz: o[2], dx: d[0] / l, dy: d[1] / l, dz: d[2] / l }, f = new FingerTool(w, 0, 0.26);
  steps(w, 20); f.begin(ray);
  steps(w, Math.round(t * 60), (i) => f.update(ray, Math.min(p, (i / 30) * p), 1 / 60));
  if (!hold) { f.end(); steps(w, 30, () => f.update(null, 0, 1 / 60)); }
};
/** Two palms closing until the sac bursts, then `after` more seconds. */
const burst = (after: number) => (w: World) => {
  const s = new SqueezeTool(w, 2, 3);
  steps(w, 20); s.begin(1, 0, 0.45);
  let k = 0;
  while (k++ < 420 && !w.sacs.some((q) => q.burst)) { s.update(Math.min(1, 0.25 + k / 200), 1 / 60); w.step(1 / 60); }
  steps(w, Math.round(after * 60), () => s.update(1, 1 / 60));
  s.end(); steps(w, 26, () => s.update(0, 1 / 60));
};

type V3 = [number, number, number];
const rayTo = (at: V3) => { const o: V3 = [at[0] * 1.4 + 0.5, 3.2, 6], d = [at[0] - o[0], at[1] - o[1], at[2] - o[2]], l = Math.hypot(d[0], d[1], d[2]); return { ox: o[0], oy: o[1], oz: o[2], dx: d[0] / l, dy: d[1] / l, dz: d[2] / l }; };
/** A hand tool at work, stopped in the middle of it: where the pointer goes over `t` seconds. */
const USE: Record<ToolName, { path: (t: number) => V3; t: number }> = {
  finger: { path: () => [0.05, 1.45, 0.6], t: 1.3 }, squeeze: { path: () => [0, 1, 1], t: 1.5 },
  knead: { path: (t) => [0.3 * Math.sin(t * 4), 1.25, 0.9], t: 1.6 }, stretch: { path: (t) => [0.55 + 0.6 * Math.min(1, t), 1.35 + 0.3 * Math.min(1, t), 0.75], t: 0.9 },
  twist: { path: (t) => [Math.min(1.5, t * 1.4), 1.4, 0.9], t: 1.5 }, ball: { path: (t) => [-0.55 + 0.6 * t, 1.6, 0.6], t: 1.6 },
  cut: { path: (t) => [0.05, 1.85 - Math.min(1.75, 0.95 * t), 0.55], t: 2.7 }, poke: { path: () => [0.1, 1.35, 0.9], t: 1.05 },
  peel: { path: (t) => [0.1 + 0.55 * t, 1.35 + 0.3 * t, 0.85], t: 1.3 }, scrape: { path: (t) => [-0.6 + 0.85 * t, 1.35 - 0.1 * t, 0.85], t: 1.4 },
  plate: { path: () => [0, 1.7, 0.4], t: 1.5 }, roller: { path: (t) => [0, 1.65 - 0.25 * t, 0.2 + 0.4 * t], t: 1.4 },
  tweezers: { path: (t) => [0.15 + 0.4 * t, 1.4 + 0.42 * t, 0.9], t: 1.2 }, extrude: { path: () => [0, 1, 1], t: 1.9 },
};
const use = (tool: ToolName) => (w: World) => {
  const u = USE[tool], r0 = rayTo(u.path(0)), F: V3 = [r0.dx, r0.dy, r0.dz], n = Math.round(u.t * 60), p = (i: number) => Math.min(1, 0.45 + i / 60);
  steps(w, 20);
  if (tool === 'finger') { const f = new FingerTool(w, 0, 0.24); f.begin(r0); steps(w, n, (i) => f.update(r0, p(i), 1 / 60)); return; }
  if (tool === 'squeeze') { const s = new SqueezeTool(w, 2, 3); s.begin(1, 0, 0.45); steps(w, n, (i) => s.update(p(i), 1 / 60)); return; }
  if (tool === 'stretch') { const s = new PinchTool(w, 0); s.begin(r0, F[0], F[1], F[2]); steps(w, n, (i) => s.update(rayTo(u.path(i / 60)), 0.8)); return; }
  const h = new HandTools(w);
  h.begin(tool, r0, F, [0.98, 0, -0.18]);
  steps(w, n, (i) => h.update(rayTo(u.path(i / 60)), p(i), 1 / 60));
};

const ball = (fn: (r: Recipe) => void): Recipe => {
  const r = defaultRecipe('ball'); r.id = 'picture'; r.decor.glitter = 0; r.decor.bubbles = 0; fn(r); return r;
};
const CORE: Record<FillerType, [string, string, number]> = {
  foam: ['#ffcf8f', '#ff9fb4', 0.35], silicone: ['#9cc6f7', '#e4f0ff', 0.15], jelly: ['#ff86a8', '#ffb3c6', 0.2], clay: ['#b07a5c', '#9b6649', 0.3],
  gel: ['#79dcc0', '#b6f2e0', 0.3], beads: ['#fff2f6', '#ff9ec4', 0.1], bubble: ['#a9dcff', '#e4f5ff', 0.2], cream: ['#fff1da', '#ffe0b8', 0.3],
  clear: ['#e4f6ff', '#ffffff', 0], fastfoam: ['#ffe25e', '#ffd02e', 0.2], densefoam: ['#b79be6', '#9d7fd8', 0.2], crystal: ['#cbb8ff', '#eadfff', 0.1],
  rubber: ['#ff7f63', '#f0644a', 0.1], cotton: ['#ffffff', '#f3f4fb', 0.2], air: ['#e4f3ff', '#ffffff', 0], liquid: ['#63bdfb', '#a5dcff', 0.2],
};
const SHELL_COLOR: Record<ShellType, [string, string]> = {
  sugar: ['#ff8fa6', '#fff0d8'], wax: ['#ffd0a0', '#fff6e8'], glaze: ['#a9c8f5', '#ffffff'], caramel: ['#d9812a', '#fff1d6'], thicksugar: ['#ff9fc0', '#fff4e0'],
  chocolate: ['#5c3220', '#fff0dc'], ice: ['#c4ecff', '#8ecbf0'], plaster: ['#f3efe8', '#ffc4b0'], egg: ['#f3d6b8', '#ffd34f'], biscuit: ['#d99f5c', '#fff3dc'],
  ceramic: ['#f7fbff', '#7fb4ea'], crystal: ['#d3c2ff', '#ff9fd0'], flex: ['#8fdcc4', '#f4fff9'], rainbow: ['#ff9ab8', '#fff4e0'],
};
/** Fillings run out of a plain pale ball, so the filling is what you see. */
const filled = (caps: Recipe['fillings']) => ball((r) => {
  const c = new THREE.Color(caps[0].color), pale = c.r * 0.3 + c.g * 0.6 + c.b * 0.1 > 0.62;
  r.shells = []; r.filler.color = pale ? '#e98aa2' : '#fff0dc'; r.filler.color2 = pale ? '#f3a9bb' : '#ffe0d2'; r.fillings = caps;
  for (const c of caps) { c.sliders.burst = 0.15; c.sliders.fill = 1; }
});

const GROUPS: Record<string, () => Shot[]> = {
  mold: () => MOLDS.map((m) => ({ id: m.id, recipe: Object.assign(applyMold(defaultRecipe('ball'), m.id), { id: 'picture' }), act: (w: World) => steps(w, 24), yaw: 0.35, pitch: 0.32, zoom: ['watermelon', 'chocolate', 'cube', 'bread', 'toast'].includes(m.id) ? 1.22 : 1.05 })),
  core: () => FILLER_TYPES.map((t) => ({
    id: t, recipe: ball((r) => { r.shells = []; r.filler.type = t; [r.filler.color, r.filler.color2, r.filler.swirl] = CORE[t]; }),
    act: press([0.05, 1.45, 0.62], 0.85, 1.4, true), yaw: 0.6, pitch: 0.34, zoom: 0.95,
  })),
  shell: () => SHELL_TYPES.map((t) => ({
    id: t, recipe: ball((r) => { r.shells = [defaultShell(t, SHELL_COLOR[t][0])]; r.filler.color = SHELL_COLOR[t][1]; r.filler.color2 = SHELL_COLOR[t][1]; }),
    act: press([0.1, 1.25, 0.85], 0.8, 1.5), yaw: 0.15, pitch: 0.42, zoom: 0.92,
  })),
  tool: () => HAND_TOOLS.map(([t]) => ({
    id: t, recipe: ball((r) => {
      const bare = t === 'stretch' || t === 'twist' || t === 'knead' || t === 'cut' || t === 'poke';
      if (bare) { r.shells = []; r.filler.type = t === 'stretch' ? 'jelly' : 'silicone'; r.filler.color = '#ffb0c4'; r.filler.color2 = '#fff0dc'; r.filler.swirl = 0.5; }
      else r.shells = [defaultShell(t === 'peel' ? 'flex' : t === 'scrape' ? 'glaze' : t === 'extrude' ? 'glaze' : 'sugar', t === 'peel' ? '#8fdcc4' : '#ff9db4')];
      if (t === 'extrude') r.shells = [];
      if (t === 'cut' || t === 'extrude') r.fillings = [{ ...defaultCapsule('jam', 0, 1, 0.1, 0.46), sliders: { visc: 0.4, speed: 0.8, fill: 1, pressure: 0.4, wall: 0.3, burst: 0.2, clarity: 0.6 } }];
    }), act: use(t), yaw: 0.32, pitch: 0.42, zoom: ['roller', 'plate', 'knead', 'extrude', 'twist'].includes(t) ? 1.2 : 0.98,
  })),
  cover: () => COVERAGE.map(([c]) => ({
    id: c, recipe: ball((r) => {
      const s = r.shells[0]; s.coverage = c;
      if (c === 'painted') for (let i = 0; i < 26; i++) { const a = -1.1 + (i / 25) * 2.4, y = 0.95 + 0.42 * Math.sin(i * 0.5); s.strokes.push({ x: 0.86 * Math.sin(a), y, z: 0.86 * Math.cos(a), r: 0.2, color: s.color, amount: 0.8 }); }
    }), act: (w: World) => steps(w, 10), yaw: 0.2, pitch: 0.3,
  })),
  filling: () => FILLING_TYPES.map((t: FillingType) => ({
    id: t, recipe: filled([{ type: t, color: FILLINGS[t].color, x: 0.05, y: 0.95, z: 0.42, rx: 0.58, ry: 0.55, rz: 0.5, sliders: { visc: 0.4, speed: 0.7, fill: 1, pressure: 0.6, wall: 0.3, burst: 0.15, clarity: 0.6 }, inner: null }]),
    act: burst(0.75), yaw: 0.25, pitch: 0.42, ...(FILLINGS[t].kind === 'gas' ? { zoom: 1.05 } : { zoom: 1, look: [0.14, 0.36, 0.72] as [number, number, number] }),
  })),
  quick: () => QUICK_FILLINGS.map(([name, make]) => ({ id: name, recipe: Object.assign(filled(make(MOLDS.find((m) => m.id === 'ball')!.bounds)), { filler: { ...defaultRecipe('ball').filler, color: '#6fb1f0', color2: '#6fb1f0' } }), xray: true, act: (w: World) => steps(w, 10), yaw: 0.35, pitch: 0.3, zoom: 0.85 })),
  face: () => FACES.map(([f]) => ({ id: f, recipe: ball((r) => { r.decor.face = f; r.shells[0].color = '#ffd9b0'; }), act: (w: World) => steps(w, 10), yaw: 0, pitch: 0.12, zoom: 0.88 })),
  pattern: () => PATTERNS.map(([p]) => ({ id: p, recipe: ball((r) => { r.decor.pattern = p; }), act: (w: World) => steps(w, 10), yaw: 0.3, pitch: 0.3, zoom: 0.85 })),
  decor: () => PARTICLES.map(([k]) => ({
    id: k, recipe: ball((r) => { r.shells = []; r.filler.type = k === 'glitter' || k === 'stars' ? 'cream' : 'jelly'; r.filler.color = { glitter: '#b05ad0', stars: '#4a5fd0', beads: '#9fd0f5', bubbles: '#2f93dc', chips: '#ffd98a', fruit: '#ffd98a' }[k]; r.filler.color2 = k === 'beads' ? '#ff8fbc' : k === 'chips' ? '#7a4526' : '#ffffff'; r.filler.swirl = 0; r.decor[k] = 1; r.decor.particleSize = 0.75; }),
    act: (w: World) => steps(w, 10), yaw: 0.3, pitch: 0.25, zoom: 0.8, quality: 'medium' as Quality,
  })),
};

/** The plain ball's surface: the place in a direction from its middle. */
const BALL = () => { const r = ball(() => {}); return assetFor(r).surface; };
const spot = (x: number, y: number, z: number): { p: P3; n: P3 } => { const l = Math.hypot(x, y, z); return onSkin(BALL(), [x / l, 0.992 + y / l, z / l], 0.6)!; };
/** A stroke over the front of the ball: `u` 0..1 -> direction. */
const over = (path: (u: number) => [number, number, number], n: number, f: (q: { p: P3; n: P3 }, i: number) => void) => { for (let i = 0; i < n; i++) f(spot(...path(n > 1 ? i / (n - 1) : 0)), i); };

Object.assign(GROUPS, {
  coat: (): Shot[] => COAT_TOOLS.map(([t]) => ({
    id: t, recipe: ball((r) => {
      const rand = rng(7), b: CoatBrush = { tool: t, size: t === 'roller' ? 0.26 : 0.24, color: '#ff7f9b', amount: 0.5, th: 2.3, m: null }, s = r.shells[0];
      r.filler.color = '#fff0dc'; r.filler.color2 = '#ffe2cc';
      s.coverage = t === 'wipe' || t === 'spatula' ? 'full' : 'painted'; s.color = t === 'spatula' ? '#ffb7c6' : '#ff8fa6'; if (t === 'spatula') { b.color = '#ff6f90'; }
      over((u) => (t === 'roller' ? [0, 0.75 - 1.1 * u, 1] : [-0.75 + 1.5 * u, 0.15 + 0.35 * Math.sin(u * 7), 1]), t === 'spray' ? 34 : 12, (q) => s.strokes.push(...coatDabs(b, q.p, q.n, [1, 0, 0], rand)));
    }), act: (w: World) => steps(w, 8), yaw: 0.12, pitch: 0.22, zoom: 0.86,
  })),
  mode: (): Shot[] => COLOR_MODES.map(([m]) => ({
    id: m, recipe: ball((r) => { const s = r.shells[0]; s.mode = m; [s.color, s.color2] = ({ solid: ['#ff8fa6', '#ffffff'], gradient: ['#ff7fae', '#ffd86b'], rainbow: ['#ff8fa6', '#ffffff'], marble: ['#f6f2ef', '#6a5a78'], galaxy: ['#2b2a6b', '#b05ad0'], pearl: ['#ffe3ec', '#c9e6ff'], metal: ['#e9b44c', '#ffffff'], neon: ['#4dff88', '#ffffff'] } as Record<string, [string, string]>)[m]; }),
    act: (w: World) => steps(w, 8), yaw: 0.3, pitch: 0.28, zoom: 0.84,
  })),
  paint: (): Shot[] => PAINT_CARDS.map(([id, t, s]) => ({
    id, recipe: ball((r) => {
      r.shells = []; r.filler.type = 'silicone'; r.filler.color = '#fff0dc'; r.filler.color2 = '#fff0dc'; r.filler.swirl = 0;
      const rand = rng(11), S = BALL(), b: PaintBrush = { tool: t, size: 0.15, color: '#ff5f86', a: 1, f: 'gloss', s: s ?? 'star', sym: 'none' };
      const lay = (q: { p: P3; n: P3 }, more: Partial<PaintBrush> = {}) => r.paint.push(...paintDabs({ ...b, ...more }, S, q.p, q.n, -1, true, rand));
      if (t === 'brush') over((u) => [-0.8 + 1.6 * u, 0.2 + 0.4 * Math.sin(u * 8), 1], 60, (q) => lay(q, { size: 0.11 }));
      else if (t === 'air') { over((u) => [-0.6 + 0.8 * u, 0.35, 1], 26, (q) => lay(q, { size: 0.36 })); over((u) => [0.1 + 0.5 * u, -0.25, 1], 26, (q) => lay(q, { size: 0.32, color: '#5fb4ff' })); }
      else if (t === 'splat') { lay(spot(-0.35, 0.35, 1), { size: 0.34 }); lay(spot(0.45, 0.1, 1), { size: 0.3, color: '#5fb4ff' }); lay(spot(-0.1, -0.4, 1), { size: 0.24, color: '#ffc21a' }); }
      else if (t === 'drip') for (const [i, x] of [-0.7, -0.4, -0.12, 0.2, 0.5, 0.78].entries()) { over((u) => [x - 0.15 + 0.3 * u, 0.95, 0.85], 6, (q) => lay(q, { tool: 'brush', size: 0.13, color: '#6b3d22' })); r.paint.push(...paintDabs({ ...b, size: 0.17, color: '#6b3d22' }, S, spot(x, 0.92, 0.85).p, spot(x, 0.92, 0.85).n, -1, true, rng(3 + i))); }
      else if (t === 'erase') { over((u) => [-0.85 + 1.7 * u, 0.55, 1], 26, (q) => lay(q, { tool: 'brush', size: 0.3 })); over((u) => [-0.85 + 1.7 * u, 0.05, 1], 26, (q) => lay(q, { tool: 'brush', size: 0.3 })); over((u) => [-0.7 + 1.4 * u, 0.25 + 0.25 * Math.sin(u * 9), 1], 70, (q) => lay(q, { size: 0.1 })); }
      else { lay(spot(0, 0.2, 1), { size: 0.36 }); lay(spot(-0.75, 0.55, 1), { size: 0.17, color: '#5fb4ff' }); lay(spot(0.7, 0.6, 1), { size: 0.17, color: '#ffc21a' }); }
    }), act: (w: World) => steps(w, 6), yaw: 0.02, pitch: 0.24, zoom: 0.84,
  })),
  finish: (): Shot[] => FINISHES.map(([f]) => ({
    id: f, recipe: ball((r) => {
      r.shells = []; r.filler.type = 'silicone'; r.filler.color = f === 'glow' ? '#4a3a66' : '#fff0dc'; r.filler.color2 = r.filler.color; r.filler.swirl = 0;
      const b: PaintBrush = { tool: 'stamp', size: 0.52, color: ({ matte: '#ff7f9b', gloss: '#ff4f7a', pearl: '#ffd6e6', metal: '#e8b23c', glow: '#6dffb0' } as Record<string, string>)[f], a: 1, f, s: 'heart', sym: 'none' }, q = spot(0, 0.12, 1);
      r.paint.push(...paintDabs(b, BALL(), q.p, q.n, -1, true, rng(1)));
    }), act: (w: World) => steps(w, 6), yaw: 0.12, pitch: 0.26, zoom: 0.78,
  })),
  adorn: (): Shot[] => ADORN.map(([k]) => ({
    id: k, recipe: ball((r) => {
      const S = BALL(), D = DECOR[k], small = D.size < 0.09 && !D.pair, rand = rng(5);
      r.shells[0].color = k === 'cream' || k === 'smile' || k === 'pearl' ? '#ff9db4' : k === 'chip' ? '#ffe2c0' : '#ffc9d6';
      const put = (x: number, y: number, z: number, s: number, count = 1, spread = 0, rot = 0) => { const q = spot(x, y, z); r.decor.placed.push(...decorAt({ kind: k, size: s, color: D.color, rot, attach: 1, count, spread, mirror: false }, S, q.p, q.n, rand)); };
      if (k === 'eyes') { put(-0.3, 0.2, 1, 2); put(0.3, 0.2, 1, 2); } else if (k === 'ears') { put(-0.62, 0.85, 0.1, 1.9); put(0.62, 0.85, 0.1, 1.9); } else if (k === 'wings') { put(-0.95, 0.35, 0.35, 1.7); put(0.95, 0.35, 0.35, 1.7); }
      else if (small) put(0, 0.35, 1, k === 'glitter' ? 1.5 : 1.35, k === 'glitter' ? 60 : 26, 0.75);
      else { put(0, 0.3, 1, k === 'smile' ? 2.6 : 2.2); if (k !== 'smile' && k !== 'bow') { put(-0.75, 0.75, 0.85, 1.3, 1, 0, 0.5); put(0.75, 0.7, 0.85, 1.3, 1, 0, -0.5); } }
      if (k === 'sprinkle' || k === 'bead' || k === 'glitter') { const c = k === 'glitter' ? ['#ffe9a8', '#ffb3d9', '#b3e5ff'] : ['#7fd4ff', '#ffd34f', '#ff7fae', '#9be15d', '#b79be6']; r.decor.placed.forEach((p, i) => { p.color = c[i % c.length]; }); }
    }), act: (w: World) => steps(w, 4), yaw: 0.05, pitch: k === 'ears' ? 0.16 : 0.26, zoom: k === 'ears' || k === 'wings' ? 1.12 : 0.84,
  })),
});

/** The demo recipes, as made and after being played with the way each is meant to be. */
const DEMO_USE: Record<string, Partial<Shot>> = {
  'bead-bear': { act: burst(3) }, 'choco-cream': { act: burst(1.6) },
  paw: { act: press([0.05, 1.0, 0.9], 0.95, 1.3, true) }, egg: { act: press([0.1, 1.3, 0.8], 0.95, 1.6) },
  orange: { act: (w) => { use('peel')(w); } }, donut: { act: (w) => { const s = new SqueezeTool(w, 2, 3); steps(w, 20); s.begin(1, 0, 0.45); steps(w, 110, (i) => s.update(Math.min(1, 0.3 + i / 70), 1 / 60)); s.end(); steps(w, 40, () => s.update(0, 1 / 60)); } },
};
Object.assign(GROUPS, {
  demo: (): Shot[] => DEMOS.flatMap((d) => {
    const top = d.id === 'donut' || d.id === 'cake', view = { yaw: 0.3, pitch: top ? 0.62 : 0.34, zoom: 0.98 };
    return [{ id: d.id, recipe: demoRecipe(d), act: (w: World) => steps(w, 24), ...view }, { id: d.id + '-in', recipe: demoRecipe(d), act: burst(1.1), ...view, zoom: 1.12, follow: true, ...DEMO_USE[d.id] }];
  }),
});

function snap(w: World, s: Shot): HTMLCanvasElement {
  const view = new ToyView(w, { xray: !!s.xray });
  stage.root.add(view.group);
  view.update();
  // Fit the toy (and, for a wider frame, what came out of it).
  const lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9], V = w.vis;
  for (let i = 0; i < w.visCount * 3; i++) { const k = i % 3; lo[k] = Math.min(lo[k], V[i]); hi[k] = Math.max(hi[k], V[i]); }
  const c = s.look ?? [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2], R = Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) / 2;
  const dist = (R * 0.86 * (s.zoom ?? 1)) / Math.tan((stage.camera.fov * Math.PI) / 360), pitch = s.pitch ?? 0.35;
  let yaw = s.yaw ?? 0.3;
  if (s.follow && w.spill.n > 5) {
    let x = 0, z = 0; for (let i = 0; i < w.spill.n; i++) { x += w.spill.x[i * 3] - c[0]; z += w.spill.x[i * 3 + 2] - c[2]; }
    // Not all the way round: its face and what is stuck on its front stay in sight.
    yaw = Math.max(-0.95, Math.min(0.95, Math.atan2(x, z) * 0.75));
  }
  stage.camera.position.set(c[0] + Math.sin(yaw) * Math.cos(pitch) * dist, c[1] + Math.sin(pitch) * dist, c[2] + Math.cos(yaw) * Math.cos(pitch) * dist);
  stage.camera.lookAt(c[0], c[1], c[2]);
  stage.render(); stage.render();
  const out = document.createElement('canvas'); out.width = out.height = OUT;
  const g = out.getContext('2d')!;
  g.imageSmoothingQuality = 'high';
  g.drawImage(canvas, 0, 0, OUT, OUT);
  stage.root.remove(view.group); view.dispose();
  return out;
}

/** A tool of the workbench by itself, laid out to be recognised at the size of a button. */
const TOOL: Record<string, { tilt: number; yaw?: number; pitch?: number; tint: string; zoom?: number }> = {
  bowl: { tilt: 0, pitch: 0.75, tint: '#ff9db4', zoom: 0.86 }, stick: { tilt: -0.6, tint: '#ff9db4', zoom: 0.8 }, palette: { tilt: 0, pitch: 0.95, tint: '#ff9db4', zoom: 0.95 }, dropper: { tilt: -0.6, tint: '#5fb4ff', zoom: 0.8 },
  syringe: { tilt: -0.7, tint: '#e0304a', zoom: 0.72 }, bag: { tilt: -0.55, tint: '#fff0cf', zoom: 0.8 }, spatula: { tilt: -0.6, tint: '#ff8fa6', zoom: 0.8 }, brush: { tilt: -0.6, tint: '#ff7f9b', zoom: 0.78 },
  tweezers: { tilt: -0.6, tint: '#fff', zoom: 0.8 }, knife: { tilt: -0.6, tint: '#fff', zoom: 0.8 }, mold: { tilt: 0, pitch: 0.35, tint: '#ff9db4', zoom: 0.95 }, roller: { tilt: -0.5, tint: '#8fdcc4', zoom: 0.84 },
  spray: { tilt: -0.35, tint: '#ff7f9b', zoom: 0.88 }, lamp: { tilt: 0.25, pitch: -0.12, tint: '#fff', zoom: 0.95 },
};
function snapTool(kind: PropKind): HTMLCanvasElement {
  const p = makeProp(kind), t = TOOL[kind], g = p.group;
  p.tint.color.set(t.tint);
  if (kind === 'bowl') { const m = new THREE.Mesh(new THREE.CircleGeometry(1.24, 60), new THREE.MeshPhysicalMaterial({ color: '#ff9db4', roughness: 0.3, clearcoat: 0.7 })); m.rotation.x = -Math.PI / 2; m.position.y = 0.58; g.add(m); const q = makeProp('stick').group; q.position.set(0.25, 0.3, 0.1); q.rotation.set(0.15, 0, -0.6); g.add(q); }
  if (kind === 'lamp') ((p.moving as THREE.Mesh).material as THREE.MeshStandardMaterial).emissiveIntensity = 2.6;
  g.rotation.set(0, 0, t.tilt);
  stage.root.add(g); g.updateMatrixWorld(true);
  const B = new THREE.Box3().setFromObject(g); g.position.y -= B.min.y - (kind === 'lamp' ? 0.6 : 0.02); g.updateMatrixWorld(true);
  B.setFromObject(g);
  const c = B.getCenter(new THREE.Vector3()), R = B.getSize(new THREE.Vector3()).length() / 2, dist = (R * (t.zoom ?? 1)) / Math.tan((stage.camera.fov * Math.PI) / 360), yaw = t.yaw ?? 0.25, pitch = t.pitch ?? 0.4;
  stage.camera.position.set(c.x + Math.sin(yaw) * Math.cos(pitch) * dist, c.y + Math.sin(pitch) * dist, c.z + Math.cos(yaw) * Math.cos(pitch) * dist); stage.camera.lookAt(c);
  stage.render(); stage.render();
  const out = document.createElement('canvas'); out.width = out.height = OUT;
  const x = out.getContext('2d')!; x.imageSmoothingQuality = 'high'; x.drawImage(canvas, 0, 0, OUT, OUT);
  stage.root.remove(g);
  return out;
}

interface Sheet { cols: number; ids: string[]; url: string; notes: string[] }
async function sheet(group: string, only?: string[]): Promise<Sheet> {
  if (group === 'bench') {
    const ids = BENCH_TOOLS.map(([id]) => id as string).filter((id) => !only || only.includes(id)), cols = Math.min(ids.length, 8), c = document.createElement('canvas');
    c.width = cols * OUT; c.height = Math.ceil(ids.length / cols) * OUT;
    ids.forEach((id, i) => c.getContext('2d')!.drawImage(snapTool(id as PropKind), (i % cols) * OUT, Math.floor(i / cols) * OUT));
    return { cols, ids, url: c.toDataURL('image/webp', 0.86), notes: [] };
  }
  OUT = group === 'demo' ? 256 : 176;
  const shots = GROUPS[group]().filter((s) => !only || only.includes(s.id)), cols = Math.min(shots.length, group === 'demo' ? 6 : 8), notes: string[] = [];
  const c = document.createElement('canvas'); c.width = cols * OUT; c.height = Math.ceil(shots.length / cols) * OUT;
  const g = c.getContext('2d')!;
  for (let i = 0; i < shots.length; i++) {
    const s = shots[i], w = new World(assetFor(s.recipe), s.recipe, s.quality ?? 'high');
    s.act?.(w);
    if (s.recipe.fillings.length && s.act && !s.xray) notes.push(`${s.id}: ${w.sacs.filter((q) => q.burst).length} burst, ${w.spill.n} out`);
    g.drawImage(snap(w, s), (i % cols) * OUT, Math.floor(i / cols) * OUT);
    await new Promise((r) => setTimeout(r));
  }
  return { cols, ids: shots.map((s) => s.id), url: c.toDataURL('image/webp', 0.86), notes };
}
Object.assign(window, { sheet, groups: [...Object.keys(GROUPS), 'bench'], pixelSize: SIZE });
