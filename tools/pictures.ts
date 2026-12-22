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
import { FILLER_TYPES, SHELL_TYPES, defaultRecipe, defaultShell, type Recipe } from '../src/game/recipe';
import { COVERAGE, FACES, PARTICLES, PATTERNS, QUICK_FILLINGS } from '../src/game/choices';

const OUT = 176, SIZE = 320;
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
  while (k++ < 330 && !w.sacs.some((q) => q.burst)) { s.update(Math.min(1, 0.25 + k / 200), 1 / 60); w.step(1 / 60); }
  steps(w, Math.round(after * 60), () => s.update(1, 1 / 60));
  s.end(); steps(w, 26, () => s.update(0, 1 / 60));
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

function snap(w: World, s: Shot): HTMLCanvasElement {
  const view = new ToyView(w, !!s.xray);
  stage.root.add(view.group);
  view.update();
  // Fit the toy (and, for a wider frame, what came out of it).
  const lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9], V = w.vis;
  for (let i = 0; i < V.length; i++) { const k = i % 3; lo[k] = Math.min(lo[k], V[i]); hi[k] = Math.max(hi[k], V[i]); }
  const c = s.look ?? [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2], R = Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) / 2;
  const dist = (R * 0.86 * (s.zoom ?? 1)) / Math.tan((stage.camera.fov * Math.PI) / 360), yaw = s.yaw ?? 0.3, pitch = s.pitch ?? 0.35;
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

interface Sheet { cols: number; ids: string[]; url: string; notes: string[] }
async function sheet(group: string, only?: string[]): Promise<Sheet> {
  const shots = GROUPS[group]().filter((s) => !only || only.includes(s.id)), cols = Math.min(shots.length, 8), notes: string[] = [];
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
Object.assign(window, { sheet, groups: Object.keys(GROUPS), pixelSize: SIZE });
