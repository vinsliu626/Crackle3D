// Application shell: owns the stage, the simulated toy, its view, input, audio and the fixed-step loop.
import { Vector3 } from 'three';
import { Stage } from './render/stage';
import { ToyView } from './render/toyview';
import { World, Quality } from './physics/world';
import { InputController } from './game/input';
import { Loop } from './game/loop';
import { loadAsset } from './game/assets';
import { defaultRecipe, Recipe, cloneRecipe } from './game/recipe';
import { AudioEngine } from './audio/engine';
import { pickQuality, probeRenderer } from './game/quality';
import type { VoiceCtx } from './audio/director';

export interface AppHooks {
  /** After every fixed physics step (audio consumes the event bus here). */
  step?: (w: World, dt: number) => void;
  /** After every rendered frame (HUD). */
  frame?: (w: World) => void;
  /** First user gesture (audio unlock). */
  gesture?: () => void;
}

export class App {
  stage!: Stage;
  world!: World;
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
  /** Scripted tool driver (material lab tests); replaces player input while it returns true. */
  script: ((dt: number) => boolean) | null = null;
  private thumbReq: ((url: string) => void) | null = null;

  constructor(readonly canvas: HTMLCanvasElement, readonly ui: HTMLElement) {
    this.quality = defaultQuality();
  }

  async start(recipe: Recipe = defaultRecipe('ball')): Promise<void> {
    this.stage = new Stage(this.canvas, this.quality);
    window.addEventListener('resize', () => this.stage.resize());
    const asset = await loadAsset(recipe.mold);
    this.world = new World(asset, recipe, this.quality);
    this.view = new ToyView(this.world);
    this.stage.root.add(this.view.group);
    this.input = new InputController(this.canvas, this.stage, this.world);
    this.input.onFirstGesture = () => { void this.audio.unlock(); this.hooks.gesture?.(); };
    this.audio.panOf = (x, _y, z) => {
      const cam = this.stage.camera.position, [rx, rz] = this.stage.right();
      const dist = Math.hypot(x - cam.x, z - cam.z) || 1;
      return Math.max(-1, Math.min(1, ((x - cam.x) * rx + (z - cam.z) * rz) / (dist * 0.32)));
    };
    this.loop = new Loop((dt) => this.step(dt), (ms) => this.draw(ms));
    this.loop.start();
    exposeDebug(this);
  }

  private step(dt: number): void {
    if (this.paused) return;
    if (this.script) { if (!this.script(dt)) { this.script = null; this.input.cancelAll(); } }
    else this.input.preStep(dt);
    this.world.step(dt);
    if (this.vctxRecipe !== this.world.recipe) { this.vctx = AudioEngine.voiceCtx(this.world); this.vctxRecipe = this.world.recipe; }
    this.audio.process(this.world, this.vctx!);
    this.hooks.step?.(this.world, dt);
  }

  private draw(ms: number): void {
    const w = this.world;
    this.view.update();
    const c = w.center();
    this.stage.updateCamera(ms / 1000, c);
    this.stage.updateBlob(c[0], c[2], w.extent() * 0.55, 1);
    this.stage.render();
    if (this.thumbReq) { const done = this.thumbReq; this.thumbReq = null; done(this.snapshot()); }
    this.stage.adapt(ms);
    this.hooks.frame?.(w);
  }

  /** Loads a recipe; rebuilds the mold asset only when the mold changes. */
  async loadRecipe(recipe: Recipe): Promise<void> {
    const r = cloneRecipe(recipe);
    const run = async () => {
      if (r.mold !== this.world.asset.id) {
        const asset = await loadAsset(r.mold);
        this.stage.root.remove(this.view.group);
        this.view.dispose();
        this.world = new World(asset, r, this.quality);
        this.view = new ToyView(this.world);
        this.stage.root.add(this.view.group);
        this.input.setWorld(this.world);
      } else {
        this.input.cancelAll();
        this.world.load(r);
        this.view.build();
      }
    };
    this.loading = (this.loading ?? Promise.resolve()).then(run, run);
    return this.loading;
  }

  /** Square JPEG thumbnail of the next rendered frame (must be read right after rendering). */
  captureThumb(): Promise<string> {
    return new Promise((resolve) => { this.thumbReq = resolve; });
  }

  private snapshot(): string {
    const src = this.canvas, s = Math.min(src.width, src.height), c = document.createElement('canvas');
    c.width = c.height = 224;
    const g = c.getContext('2d')!;
    g.fillStyle = '#ffeef2'; g.fillRect(0, 0, 224, 224);
    g.drawImage(src, (src.width - s) / 2, (src.height - s) / 2 - s * 0.04, s, s, 0, 0, 224, 224);
    try { return c.toDataURL('image/jpeg', 0.82); } catch { return ''; }
  }

  resetToy(): void { this.input.cancelAll(); this.world.reset(); }

  setQuality(q: Quality): void {
    this.quality = q;
    try { localStorage.setItem('crackle.quality', q); } catch { /* private mode */ }
    this.stage.setQuality(q);
    this.world.setQuality(q);
    this.view.build();
  }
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
    stats: () => ({ ...app.world.stats, ...app.loop.stats, quality: app.quality, scale: app.stage.scale, cracks: app.world.shell.brokenCount, detached: app.world.shell.detachedCount, frags: app.world.frags.list.length, events: { ...app.world.bus.totals } }),
    mode: () => app.input.mode,
    ready: () => !!app.world && !!app.view,
    mold: () => app.world.recipe.mold,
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
