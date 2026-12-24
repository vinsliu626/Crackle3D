// Application shell: owns the stage, the physics client (the simulation runs in a Web Worker; the main thread keeps
// a mirror of the toy), its view, input, audio and the fixed-step loop.
import { Vector3 } from 'three';
import { Stage } from './render/stage';
import { ToyView } from './render/toyview';
import type { Quality } from './physics/world';
import { PhysicsClient, ToyMirror, type LabOutcome, type PhysicsMode } from './game/physics';
import type { Ray } from './physics/protocol';
import { InputController } from './game/input';
import { Loop, FIXED_DT } from './game/loop';
import { loadAsset } from './game/assets';
import { defaultRecipe, Recipe, cloneRecipe, type PaintStroke } from './game/recipe';
import { toyKey } from './game/diy';
import type { Frozen } from './physics/freeze';
import { toHex } from './game/pigment';
import { AudioEngine } from './audio/engine';
import { pickQuality, probeRenderer } from './game/quality';
import type { VoiceCtx } from './audio/director';
import { PaintStore } from './render/paint';
import { BenchView } from './render/bench';
import type { Station } from './craft/stations';

export interface Look { xray: boolean; section: { offset: number; turn: number } | null; painting: number[] }

export interface AppHooks {
  /** After every fixed physics step, replayed from the core's snapshot (audio consumes the event bus here). */
  step?: (w: ToyMirror, dt: number) => void;
  /** After every rendered frame (HUD). */
  frame?: (w: ToyMirror) => void;
  /** First user gesture (audio unlock). */
  gesture?: () => void;
}

export class App {
  stage!: Stage;
  phys!: PhysicsClient;
  view!: ToyView;
  input!: InputController;
  loop!: Loop;
  hooks: AppHooks = {};
  readonly audio = new AudioEngine();
  private vctx: VoiceCtx | null = null;
  private vctxRecipe: Recipe | null = null;
  quality: Quality;
  /** Pauses physics (menus) while still rendering. */
  paused = false;
  private loading: Promise<void> | null = null;
  private thumbReq: ((url: string) => void) | null = null;

  private drives: number[] = [];
  /** The mirror the view on screen draws (the current one, or the previous toy while the new one's shaders compile). */
  viewMirror: ToyMirror | null = null;
  private viewVersion = -1;
  private pendingView: ToyView | null = null;
  private retiredView: ToyView | null = null;

  constructor(readonly canvas: HTMLCanvasElement, readonly ui: HTMLElement) {
    this.quality = defaultQuality();
  }

  /** The toy as last received from the physics core. */
  get world(): ToyMirror { return this.phys.world!; }

  async start(recipe: Recipe = defaultRecipe('ball')): Promise<void> {
    this.stage = new Stage(this.canvas, this.quality);
    window.addEventListener('resize', () => this.stage.resize());
    const [asset, phys] = await Promise.all([loadAsset(recipe), PhysicsClient.create(physicsMode())]);
    this.phys = phys;
    phys.onWorld = (m) => this.installView(m);
    phys.onStep = (m, dt) => this.afterStep(m, dt);
    await phys.load(cloneRecipe(recipe), asset, this.quality);
    this.input = new InputController(this.canvas, this.stage, phys);
    this.bench = new BenchView(this.stage);
    this.input.onFirstGesture = () => { void this.audio.unlock(); this.hooks.gesture?.(); };
    // Buttons make sound too (a press done for the player, the workbench): any click will do.
    document.addEventListener('click', () => void this.audio.unlock(), true);
    this.audio.panOf = (x, _y, z) => {
      const cam = this.stage.camera.position, [rx, rz] = this.stage.right();
      const dist = Math.hypot(x - cam.x, z - cam.z) || 1;
      return Math.max(-1, Math.min(1, ((x - cam.x) * rx + (z - cam.z) * rz) / (dist * 0.32)));
    };
    this.loop = new Loop((n) => this.advance(n), (ms) => this.draw(ms), () => phys.takeApplyMs());
    this.loop.start();
    exposeDebug(this);
  }

  /**
   * A new toy mirror arrived (load, fallback, quality change): builds its view and shows it once its shaders are
   * compiled. Until then the previous toy stays on screen. Disposing a material releases its shader program as soon
   * as no other material uses it, so the old view is disposed only after the new one has been drawn once: the
   * programs both use (nearly all of them) are kept instead of being deleted and compiled again, which used to
   * block the main thread for up to ~200 ms on every mold switch and every DIY edit.
   */
  private installView(m: ToyMirror): void {
    const next = new ToyView(m, { xray: this.look.xray, section: this.look.section, paint: this.paint, painting: this.look.painting });
    const built = m.version;
    this.drawn = this.look;
    this.pendingView?.dispose(); // a newer toy arrived before the previous one was shown
    this.pendingView = next;
    const swap = () => {
      if (this.pendingView !== next) return;
      this.pendingView = null;
      if (this.view) {
        this.stage.root.remove(this.view.group);
        this.retiredView?.dispose(); // two swaps between frames: the one in between was never drawn
        this.retiredView = this.view;
      }
      this.view = next;
      this.viewMirror = m;
      this.viewVersion = built;
      this.stage.root.add(next.group);
    };
    // Measured (headless Chrome, Intel UHD, D3D11): new shader variants take ~250–300 ms to compile in the
    // background; drawing before that blocks the page for up to ~270 ms, so the swap waits for the compile.
    void this.stage.precompile(next.group).then(swap);
  }

  /** Hands `n` fixed steps to the physics core; false while it is still busy with the previous batch. */
  private advance(n: number): boolean {
    if (this.paused) return true;
    if (!this.phys.canStep()) return false;
    const d = this.drives;
    d.length = 0;
    for (let i = 0; i < n; i++) this.input.preStep(FIXED_DT, d);
    const [ray, ray2] = this.input.rays;
    this.phys.frame(n, d, ray, ray2);
    return true;
  }

  private afterStep(m: ToyMirror, dt: number): void {
    if (this.vctxRecipe !== m.recipe) { this.audio.setToy(m.recipe.audio); this.vctx = AudioEngine.voiceCtx(m); this.vctxRecipe = m.recipe; }
    this.audio.process(m, this.vctx!);
    this.hooks.step?.(m, dt);
  }

  bench!: BenchView;
  /** What the hands are doing at the workbench (null: nothing, or a tool that works on the toy itself). */
  get station(): Station | null { return this.bench?.station ?? null; }
  set station(s: Station | null) {
    const was = this.bench.station;
    if (was === s) return;
    if (this.input.mode === 'grip') this.input.cancelAll();
    this.bench.station = s; this.input.grip = s;
    // While something is made in the bowl there is no toy on the mat.
    const away = !!s?.clears;
    this.paused = away; this.stage.toyShown(!away);
    if (away !== !!was?.clears) this.stage.goTo(away ? 0.86 : 0.5, away && this.stage.camera.aspect < 0.8 ? 7.9 : 6.4);
  }

  private lastTouch: [number, number, number] | null = null;
  /** The sounds of making things: from the station in use, or from how fast the tool in hand goes over the toy. */
  private hearHands(dt: number): void {
    const b = this.bench, t = b.touch?.p ?? null, l = this.lastTouch, v = t && l && dt > 0 ? Math.hypot(t[0] - l[0], t[1] - l[1], t[2] - l[2]) / dt : 0;
    this.lastTouch = t ? [...t] : null;
    this.audio.craft(this.station?.sound ?? null, b.hand && !this.station ? { prop: b.hand.prop, busy: b.busy && !!t, speed: v, pan: t ? this.audio.panOf(...t) : 0 } : null, dt);
  }

  private draw(ms: number): void {
    this.station?.tick(Math.min(0.05, ms / 1000));
    this.bench.busy = this.input.mode === 'paint';
    this.bench.update(Math.min(0.05, ms / 1000), this.viewMirror);
    this.hearHands(Math.min(0.05, ms / 1000));
    const v = this.viewMirror;
    if (v) {
      if (v.version !== this.viewVersion) { this.view.update(); this.viewVersion = v.version; }
      const c = v.center();
      this.stage.updateCamera(ms / 1000, this.paused && this.station?.kind === 'bowl' ? [0, 0.62, 0] : c);
      this.stage.updateBlob(c[0], c[2], v.extent() * 0.55, 1);
    }
    this.stage.render();
    if (this.retiredView) { this.retiredView.dispose(); this.retiredView = null; }
    if (this.thumbReq && !this.pendingView) { const done = this.thumbReq; this.thumbReq = null; done(this.snapshot()); }
    this.stage.adapt(ms);
    this.loop.stats.physMs = this.phys.physMs;
    this.hooks.frame?.(this.world);
  }

  /**
   * Loads a recipe; rebuilds the mold asset only when the mold changes. The toy is built in the physics core.
   * Loads run one after another, but the mold asset starts building at once (in its own worker, alongside a load
   * still running in the physics worker), and a queued load that a newer one has replaced is skipped: clicking the
   * mold step and then a mold must not wait for a rebuild of the old mold first.
   */
  async loadRecipe(recipe: Recipe, state?: Frozen): Promise<void> {
    const r = cloneRecipe(recipe);
    const ticket = ++this.loadTicket;
    // Mold geometry plus one fracture network per shell layer (cached by mold spec and layer tile sizes).
    const asset = loadAsset(r);
    asset.catch(() => {}); // a failure surfaces in run() below
    this.loadsPending++;
    const run = async () => {
      try {
        if (ticket !== this.loadTicket) return;
        const a = await asset;
        if (ticket !== this.loadTicket) return;
        // A stroke of a brush goes on while the toy is made anew under it.
        if (this.input.mode !== 'paint' && this.input.mode !== 'grip') this.input.cancelAll();
        this.asSaved = await this.phys.load(r, a, this.quality, state);
        this.loadedKey = toyKey(r);
      } finally {
        this.loadsPending--;
      }
    };
    this.loading = (this.loading ?? Promise.resolve()).then(run, run);
    return this.loading;
  }
  /**
   * Shows a changed recipe: when only the paint or the decorations differ from the toy that is there, they are put on
   * it as it is; anything else makes it anew.
   */
  async show(recipe: Recipe): Promise<void> {
    if (this.loadsPending || !this.phys.world || toyKey(recipe) !== this.loadedKey) return this.loadRecipe(recipe);
    const r = this.world.recipe;
    r.audio = { ...recipe.audio }; this.audio.setToy(r.audio);
    // Looked at in another way than it is drawn (coming from the see-through filling step to one that is not).
    if (this.drawn.xray !== this.look.xray || !this.drawn.section !== !this.look.section) this.installView(this.world);
    if (JSON.stringify(r.paint) !== JSON.stringify(recipe.paint)) {
      r.paint = recipe.paint.map((d) => ({ ...d }));
      const need = [...new Set(r.paint.map((d) => d.layer))].filter((l) => !this.paint.get(l));
      if (need.length) this.installView(this.world); else this.view.repaint();
    }
    if (JSON.stringify(r.decor.placed) !== JSON.stringify(recipe.decor.placed)) this.phys.setDecor(recipe.decor.placed);
  }
  private loadedKey = '';
  /** Whether the last toy that was put back as saved really is (else it is a new one of the same recipe). */
  asSaved = true;
  /** The next recipe shown is made anew, even if it is the one on the mat (which may have been played with). */
  stale(): void { this.loadedKey = ''; }
  /** Dabs of paint laid on the toy on screen, at once. */
  dab(list: PaintStroke[]): void { this.world.recipe.paint.push(...list); this.view.repaint(); }

  /**
   * The colour of the toy at a place on its surface (made shape): what is painted there, else its coat, else the core.
   * As mixed, not as lit.
   */
  colorAt(x: number, y: number, z: number): string {
    const w = this.world, top = layerAt(w, x, y, z);
    for (let l = top; l >= -1; l--) {
      const v = this.paint.get(l)?.at(x, y, z);
      if (v && v.cover > 0.5) return toHex(v.rgb);
      if (l < 0) break;
      const L = w.layers[l], t = tileAt(w, l, x, y, z);
      return toHex(L.shell.color.subarray(t * 3, t * 3 + 3));
    }
    return w.recipe.filler.color;
  }
  private loadTicket = 0;
  /** Loads asked for and not finished (queued, skipped ones included until their turn). */
  loadsPending = 0;

  /** Material lab standard press from the camera toward the top of the toy (runs in the physics core). */
  async labPress(): Promise<LabOutcome> {
    // A rebuild that reaches the core after the press starts cancels it: a press clicked right after changing the
    // material waits for the rebuilds already asked for, and then measures the new toy.
    while (this.loadsPending > 0) await this.loading?.catch(() => {});
    const w = this.world, c = w.center(), top = c[1] + w.extent() * 0.5;
    const cam = this.stage.camera.position;
    const dx = c[0] - cam.x, dy = top - cam.y, dz = c[2] - cam.z, l = Math.hypot(dx, dy, dz);
    const ray: Ray = { ox: cam.x, oy: cam.y, oz: cam.z, dx: dx / l, dy: dy / l, dz: dz / l };
    this.resetToy();
    return this.phys.labPress(ray).then((r) => { this.input.cancelAll(); return r; });
  }

  labCancel(): void { this.phys.labCancel(); }

  /** Square JPEG thumbnail of the next rendered frame (must be read right after rendering). */
  captureThumb(): Promise<string> {
    return new Promise((resolve) => { this.thumbReq = resolve; });
  }

  private snapshot(): string {
    const src = this.canvas, s = Math.min(src.width, src.height), c = document.createElement('canvas');
    // Around the toy, wherever the panels have pushed it.
    const m = this.viewMirror?.center() ?? [0, 0.9, 0], p = new Vector3(m[0], m[1], m[2]).project(this.stage.camera), px = ((p.x + 1) / 2) * src.width, py = ((1 - p.y) / 2) * src.height;
    c.width = c.height = 224;
    const g = c.getContext('2d')!;
    g.fillStyle = '#ffeef2'; g.fillRect(0, 0, 224, 224);
    g.drawImage(src, px - s / 2, py - s / 2, s, s, 0, 0, 224, 224);
    try { return c.toDataURL('image/jpeg', 0.82); } catch { return ''; }
  }

  /**
   * How the toy is drawn: see-through (the fillings inside show), cut open by a plane, and which layers are about to
   * be painted. `redraw` false: a load follows, which draws it anew anyway. Moving an open section needs no new view.
   */
  setLook(next: Partial<Look>, redraw = true): void {
    const was = this.look, now = { ...was, ...next };
    this.look = now;
    const v = this.view?.section;
    if (v && now.section) { v.offset = now.section.offset; v.turn = now.section.turn; this.viewVersion = -1; }
    const same = was.xray === now.xray && !was.section === !now.section && now.painting.every((l) => was.painting.includes(l));
    if (same || !redraw || !this.phys.world) return;
    this.installView(this.world);
  }
  look: Look = { xray: false, section: null, painting: [] };
  /** The look the view on screen (or the one about to be) was made for. */
  private drawn: Look = this.look;
  /** What is painted on the toy, kept from one view to the next. */
  readonly paint = new PaintStore();

  resetToy(): void { this.input.cancelAll(); this.phys.reset(); }

  setQuality(q: Quality): void {
    this.quality = q;
    try { localStorage.setItem('crackle.quality', q); } catch { /* private mode */ }
    this.stage.setQuality(q);
    this.phys.setQuality(q);
    this.installView(this.world);
  }
}

/** Tile of a layer nearest to a point of the made shape. */
function tileAt(w: ToyMirror, l: number, x: number, y: number, z: number): number {
  const C = w.layers[l].asset.tiles.centroid;
  let best = Infinity, at = 0;
  for (let t = 0; t < C.length / 3; t++) { const d = (C[t * 3] - x) ** 2 + (C[t * 3 + 1] - y) ** 2 + (C[t * 3 + 2] - z) ** 2; if (d < best) { best = d; at = t; } }
  return at;
}
/** The outermost coat there that is still on (-1 = the core shows). */
export function layerAt(w: ToyMirror, x: number, y: number, z: number): number {
  for (let l = w.layers.length - 1; l >= 0; l--) {
    if (!w.layers[l].real) continue;
    const t = tileAt(w, l, x, y, z), S = w.layers[l].shell;
    if (S.coated[t] && S.attached[t]) return l;
  }
  return -1;
}

/** ?physics=main runs the simulation on the main thread (comparison, debugging); the default is a Web Worker. */
function physicsMode(): PhysicsMode {
  try { return new URLSearchParams(location.search).get('physics') === 'main' ? 'main' : 'worker'; } catch { return 'worker'; }
}

function defaultQuality(): Quality {
  try {
    const q = localStorage.getItem('crackle.quality');
    if (q === 'low' || q === 'medium' || q === 'high' || q === 'ultra') return q;
  } catch { /* ignore */ }
  return pickQuality({ mobile: matchMedia('(pointer: coarse)').matches, cores: navigator.hardwareConcurrency || 4, renderer: probeRenderer() });
}

/** Read-only probes for automated browser tests (Playwright) and the performance report. */
function exposeDebug(app: App): void {
  (window as unknown as { __crackle: unknown }).__crackle = {
    audio: () => ({ ...app.audio.stats, ...app.audio.director.stats, ctx: app.audio.ctx?.state ?? 'none' }),
    stats: () => ({ ...app.world.stats, ...app.loop.stats, gpu: { ...app.stage.renderer.info.memory, programs: app.stage.renderer.info.programs?.length ?? 0 }, quality: app.quality, scale: app.stage.scale, cracks: app.world.cracks, detached: app.world.detached, layers: app.world.layers.map((l) => ({ cracks: l.shell.brokenCount, detached: l.shell.detachedCount, real: l.real })), frags: app.world.frags.count, particles: app.world.spill.n, sacs: app.world.sacs.map((s) => ({ ...s })), decor: { n: app.world.decor.n, loose: app.world.decor.looseCount }, events: { ...app.world.bus.totals }, physics: app.phys.mode }),
    mode: () => app.input.mode,
    /** The workbench: station in use and its readings. */
    bench: () => { const s = app.station as unknown as Record<string, unknown> | null; return s ? Object.fromEntries(['kind', 'held', 'tool', 'rate', 'tilt', 'volume', 'left', 'cure', 'size', 'out', 'free'].filter((k) => k in s).map((k) => [k, s[k]])) : null; },
    recipe: () => app.world.recipe,
    /** Width, height, depth and volume of the toy as it was made. */
    size: () => { const { bounds: b, tet: { nodes: X, tets: T } } = app.world.made; let v = 0; for (let t = 0; t < T.length; t += 4) { const d = (k: number, i: number) => X[T[t + k] * 3 + i] - X[T[t] * 3 + i]; v += Math.abs(d(1, 0) * (d(2, 1) * d(3, 2) - d(2, 2) * d(3, 1)) - d(1, 1) * (d(2, 0) * d(3, 2) - d(2, 2) * d(3, 0)) + d(1, 2) * (d(2, 0) * d(3, 1) - d(2, 1) * d(3, 0))) / 6; } return [...b.max.map((q, i) => q - b.min[i]), v]; },
    /**
     * The current toy is simulated and on screen (its view is drawn once its shaders are ready), and no rebuild is
     * queued or running.
     */
    ready: () => !!app.phys?.world && app.viewMirror === app.world && app.loadsPending === 0,
    /** The mold of the toy on screen. */
    mold: () => app.viewMirror?.recipe.mold ?? '',
    /** Toy centre (upper third) in client pixels, from the live camera. */
    toyScreen: () => {
      const c = app.world.center(), e = app.world.extent();
      const v = new Vector3(c[0], c[1] + e * 0.22, c[2]).project(app.stage.camera);
      const r = app.stage.renderer.domElement.getBoundingClientRect();
      return { x: r.left + (v.x + 1) / 2 * r.width, y: r.top + (1 - v.y) / 2 * r.height };
    },
    /** The GPU renderer string, so performance numbers can be reported against the hardware that produced them. */
    gl: () => {
      const g = app.stage.renderer.getContext();
      const ext = g.getExtension('WEBGL_debug_renderer_info');
      return String(ext ? g.getParameter(ext.UNMASKED_RENDERER_WEBGL) : g.getParameter(g.RENDERER));
    },
  };
}
