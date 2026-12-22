// Main-thread side of the physics: a client that sends commands and step requests to the physics core (in a Web
// Worker by default) and a mirror of the toy built from the snapshots the core sends back. Rendering, audio, HUD
// and picking read the mirror; nothing on the main thread simulates.
import type { BodyAsset } from '../geometry/build';
import type { Recipe } from './recipe';
import type { Quality } from '../physics/world';
import { resolveCore, resolveShell, type ResolvedFiller, type ResolvedShell } from '../physics/materials';
import { layerAsset } from '../physics/layers';
import { defaultShell } from './recipe';
import type { ContinuousState, PhysEvent, PhysEventType } from '../physics/events';
import type { ContactorView, GrabView, LayerView, ShellView, ToyState } from '../physics/toystate';
import { raycastSurface } from '../physics/raycast';
import {
  CONT_KEYS, EVENT_SIZE, EVENT_TYPES, FIXED_DT, STEP_HEADER, layout, readEvent,
  type FromCore, type FluidStatics, type SacMeta, type LabResult, type Layout, type Ray, type Snapshot, type Statics, type ToCore, type ToolOp,
} from '../physics/protocol';

export type PhysicsMode = 'worker' | 'main';
export type LabOutcome = { result: LabResult } | { why: 'miss' | 'cancelled' };

/** The toy as the main thread sees it: the latest snapshot from the physics core. */
export class ToyMirror implements ToyState {
  readonly filler: ResolvedFiller;
  readonly shellMat: ResolvedShell;
  readonly hasShell: boolean;
  time = 0;
  readonly vis: Float32Array; readonly visN: Float32Array;
  readonly shellTop: Float32Array; readonly shellBot: Float32Array; readonly shellN: Float32Array;
  readonly body: { J: Float32Array; tets: Uint32Array; nT: number; n: number; bodyQ: Float64Array };
  readonly layers: (LayerView & { shell: ShellView & { brokenCount: number; detachedCount: number } })[];
  readonly shell: LayerView['shell'] & { brokenCount: number; detachedCount: number };
  /** Core material per tet and compartment per tet (cross-section view; tears change comp). */
  readonly tetMat: Uint8Array; readonly comp: Int16Array;
  /** Physics node positions (sac surfaces, cross-section). */
  readonly nodes: Float32Array;
  /** Spilled filling: particle positions and compartment, how many are in use, radius; how to draw each compartment. */
  readonly spill: { x: Float32Array; nrm: Float32Array; comp: Uint8Array; n: number; radius: number; cap: number };
  readonly fluids: FluidStatics[];
  /** Per sac: load, fill, burst, open, merged. */
  sacs: SacMeta[] = [];
  private readonly compT: Float32Array;
  readonly notes: string[];
  cracks = 0; detached = 0;
  readonly inc: ToyState['inc'];
  readonly contactors: (ContactorView & { -readonly [K in keyof ContactorView]: ContactorView[K] })[] = [];
  readonly grabs: (GrabView & { -readonly [K in keyof GrabView]: GrabView[K] })[] = [];
  /** Events and continuous drive values of the step being replayed (audio, haptics, endless mode). */
  readonly bus: { events: PhysEvent[]; count: number; cont: ContinuousState; totals: Record<PhysEventType, number> };
  stats = { stepMs: 0, shellMs: 0, fragMs: 0, deformation: 0, volumeRatio: 1, maxStrain: 0 };
  frags = { count: 0, active: 0 };
  /** Increments with every applied snapshot (the view skips GPU uploads when nothing changed). */
  version = 0;
  private readonly f32: Float32Array;
  private readonly u8: Uint8Array;
  private readonly c: [number, number, number] = [0, 0, 0];
  private readonly hit = new Float64Array(10);

  constructor(readonly asset: BodyAsset, readonly recipe: Recipe, public quality: Quality, readonly gen: number, st: Statics) {
    const nT = st.nT;
    this.filler = resolveCore(recipe.filler.type, recipe.filler.sliders, recipe.filler.blend, recipe.decor.beads);
    const shells = recipe.shells.length ? recipe.shells : [defaultShell('sugar')];
    this.hasShell = st.hasShell;
    const nv = asset.surface.positions.length / 3;
    const L: Layout = layout({ nv, nT, ni: st.inc.count, layers: st.layers.map((l) => ({ cc: l.copyCount, nb: l.bondCount, nt: l.tileCount })), nn: asset.tet.nodes.length / 3, np: st.particleCap });
    this.f32 = new Float32Array(L.f32Len);
    this.u8 = new Uint8Array(L.u8Len);
    const f = (r: readonly [number, number]) => this.f32.subarray(r[0], r[1]);
    const u = (r: readonly [number, number]) => this.u8.subarray(r[0], r[1]);
    this.vis = f(L.vis); this.visN = f(L.visN);
    this.layers = st.layers.map((ls, i) => {
      const R = L.layers[i];
      return {
        index: i, real: ls.real, mat: resolveShell(shells[i].type, shells[i].sliders), asset: layerAsset(asset, i),
        top: f(R.top), bot: f(R.bot), N: f(R.N),
        shell: {
          coated: u(R.coated), broken: u(R.broken), attached: u(R.attached), damage: f(R.damage), color: ls.color,
          copyCount: ls.copyCount, tileCount: ls.tileCount, bondCount: ls.bondCount, brokenCount: 0, detachedCount: 0,
        },
      };
    });
    const top = this.layers[this.layers.length - 1];
    this.shellMat = top.mat;
    this.shellTop = top.top; this.shellBot = top.bot; this.shellN = top.N;
    this.shell = top.shell;
    this.tetMat = st.tetMat; this.comp = st.comp; this.notes = st.notes;
    this.nodes = f(L.nodes); this.compT = f(L.compT);
    this.spill = { x: f(L.part), nrm: f(L.partN), comp: u(L.partComp), n: 0, radius: st.particleR, cap: st.particleCap };
    this.fluids = st.fluids;
    this.body = { J: f(L.J), tets: asset.tet.tets, nT, n: asset.tet.nodes.length / 3, bodyQ: new Float64Array([0, 0, 0, 1]) };
    this.inc = { ...st.inc, pos: f(L.incPos), popped: u(L.popped), popAt: f(L.incPopAt) };
    for (let i = 0; i < 4; i++) this.contactors.push({ active: false, radius: 0.25, cx: 0, cy: 0, cz: 0, dirX: 0, dirY: 0, dirZ: 0 });
    for (let i = 0; i < 2; i++) this.grabs.push({ active: false, tx: 0, ty: 0, tz: 0 });
    const events: PhysEvent[] = [];
    for (let i = 0; i < 512; i++) events.push({ type: 'Contact', x: 0, y: 0, z: 0, energy: 0, size: 0, speed: 0, surface: 0, mat: 0, time: 0 });
    const totals = Object.fromEntries(EVENT_TYPES.map((t) => [t, 0])) as Record<PhysEventType, number>;
    const cont = Object.fromEntries(CONT_KEYS.map((k) => [k, 0])) as unknown as ContinuousState;
    cont.volumeRatio = 1;
    this.bus = { events, count: 0, cont, totals };
  }

  /** Copies a snapshot in (the arrays the GPU buffers point at keep their identity). */
  apply(s: Snapshot): void {
    this.f32.set(s.f32);
    this.u8.set(s.u8);
    const m = s.meta;
    this.time = m.time;
    this.c[0] = m.center[0]; this.c[1] = m.center[1]; this.c[2] = m.center[2];
    this.body.bodyQ.set(m.bodyQ);
    for (let i = 0; i < this.contactors.length; i++) {
      const c = this.contactors[i], o = i * 8, a = m.contactors;
      c.active = a[o] === 1; c.radius = a[o + 1]; c.cx = a[o + 2]; c.cy = a[o + 3]; c.cz = a[o + 4]; c.dirX = a[o + 5]; c.dirY = a[o + 6]; c.dirZ = a[o + 7];
    }
    for (let i = 0; i < this.grabs.length; i++) {
      const g = this.grabs[i], o = i * 4, a = m.grabs;
      g.active = a[o] === 1; g.tx = a[o + 1]; g.ty = a[o + 2]; g.tz = a[o + 3];
    }
    Object.assign(this.bus.totals, m.totals);
    Object.assign(this.stats, m.stats);
    this.cracks = m.cracks; this.detached = m.detached;
    for (let i = 0; i < this.layers.length; i++) { this.layers[i].shell.brokenCount = m.layerCracks[i] ?? 0; this.layers[i].shell.detachedCount = m.layerDetached[i] ?? 0; }
    this.frags.count = m.frags; this.frags.active = m.fragsActive;
    this.spill.n = m.particles;
    this.sacs = m.sacs;
    const C = this.comp, T = this.compT;
    for (let t = 0; t < C.length; t++) C[t] = T[t];
    this.version++;
  }

  /** Loads one step's events and continuous values from a snapshot; returns the offset of the next step. */
  readStep(S: Float32Array, o: number): number {
    const b = this.bus, n = S[o + 1];
    this.time = S[o];
    for (let k = 0; k < CONT_KEYS.length; k++) b.cont[CONT_KEYS[k]] = S[o + 2 + k];
    o += STEP_HEADER;
    const cnt = Math.min(n, b.events.length);
    for (let e = 0; e < cnt; e++) readEvent(S, o + e * EVENT_SIZE, b.events[e]);
    b.count = cnt;
    return o + n * EVENT_SIZE;
  }

  center(): [number, number, number] { return [this.c[0], this.c[1], this.c[2]]; }

  extent(): number {
    const B = this.asset.bounds;
    return Math.max(B.max[0] - B.min[0], B.max[1] - B.min[1], B.max[2] - B.min[2]) * 0.5;
  }

  /** Ray against the toy as last drawn (picking and painting). See raycastSurface for out. */
  raycast(r: Ray, out: Float64Array = this.hit): number {
    return raycastSurface(this.vis, this.visN, this.asset.surface.indices, this.asset.surface.positions, r.ox, r.oy, r.oz, r.dx, r.dy, r.dz, out);
  }
}

interface LoadRec { id: number; recipe: Recipe; asset: BodyAsset; done?: () => void; fail?: (e: Error) => void }

export class PhysicsClient {
  mode: PhysicsMode;
  /** Current toy mirror (replaced on every load). */
  world: ToyMirror | null = null;
  /** After every replayed physics step: audio and HUD hooks read world.bus here. */
  onStep: ((m: ToyMirror, dt: number) => void) | null = null;
  /** A new mirror was installed (load, or the worker fell back to inline physics). */
  onWorld: ((m: ToyMirror) => void) | null = null;
  /** Core-side milliseconds per step (moving average). */
  physMs = 0;
  /**
   * Main-thread milliseconds spent applying worker snapshots (copy + audio/HUD step replay) since the last
   * takeApplyMs(). Inline, that work happens inside the frame tick and is already counted there.
   */
  private applyMs = 0;
  private worker: Worker | null = null;
  private core: { handle(m: ToCore): void } | null = null;
  private inflight = false;
  private loading = 0;
  private nextId = 1;
  private quality: Quality = 'medium';
  private loads = new Map<number, LoadRec>();
  private current: LoadRec | null = null;
  private labs = new Map<number, (r: LabOutcome) => void>();
  private give: ArrayBuffer[] = [];

  private constructor(mode: PhysicsMode) { this.mode = mode; }

  /** Starts the physics thread; falls back to inline physics when module workers are unavailable. */
  static async create(prefer: PhysicsMode): Promise<PhysicsClient> {
    const c = new PhysicsClient(prefer);
    if (prefer === 'worker') {
      try {
        const w = new Worker(new URL('../workers/physics.worker.ts', import.meta.url), { type: 'module' });
        w.onmessage = (e: MessageEvent<FromCore>) => c.receive(e.data);
        w.onerror = (e) => { e.preventDefault(); void c.fallback(e.message || 'worker error'); };
        w.onmessageerror = () => void c.fallback('message could not be deserialised');
        c.worker = w;
        return c;
      } catch (e) {
        console.warn('[physics] worker unavailable, running physics on the main thread:', e);
      }
    }
    await c.inline();
    return c;
  }

  private async inline(): Promise<void> {
    const { PhysicsCore } = await import('../physics/core');
    this.core = new PhysicsCore((m) => this.receive(m));
    this.mode = 'main';
  }

  private async fallback(reason: string): Promise<void> {
    if (!this.worker) return;
    console.warn(`[physics] worker failed (${reason}); continuing with physics on the main thread`);
    this.worker.terminate();
    this.worker = null;
    this.inflight = false;
    this.give = [];
    for (const r of this.labs.values()) r({ why: 'cancelled' });
    this.labs.clear();
    await this.inline();
    // Rebuild the latest toy (pending loads are replayed under their own id so their callers resolve).
    const pending = [...this.loads.values()];
    const replay = pending.length ? pending[pending.length - 1] : this.current;
    for (const r of pending) if (r !== replay) { this.loads.delete(r.id); this.loading--; r.done?.(); }
    if (replay) {
      if (!this.loads.has(replay.id)) { this.loads.set(replay.id, replay); this.loading++; }
      this.send({ k: 'load', id: replay.id, recipe: replay.recipe, asset: replay.asset, quality: this.quality });
    }
  }

  private send(m: ToCore, transfer: Transferable[] = []): void {
    if (this.worker) this.worker.postMessage(m, transfer);
    else this.core?.handle(m);
  }

  /** Builds the toy for a recipe in the physics core. Resolves once the new mirror is installed. */
  load(recipe: Recipe, asset: BodyAsset, quality: Quality): Promise<void> {
    this.quality = quality;
    const id = this.nextId++;
    const sameMold = this.current !== null && this.current.asset === asset;
    const rec: LoadRec = { id, recipe, asset };
    const p = new Promise<void>((resolve, reject) => { rec.done = resolve; rec.fail = reject; });
    this.loads.set(id, rec);
    this.loading++;
    this.current = rec;
    this.send({ k: 'load', id, recipe, asset: sameMold ? null : asset, quality });
    return p;
  }

  setQuality(q: Quality): void {
    this.quality = q;
    if (this.world) this.world.quality = q;
    this.send({ k: 'quality', q });
  }

  reset(): void { this.send({ k: 'reset' }); }
  tool(t: ToolOp): void { this.send({ k: 'tool', t }); }

  /** Material lab standard press, measured in the core. */
  labPress(ray: Ray): Promise<LabOutcome> {
    const id = this.nextId++;
    const p = new Promise<LabOutcome>((resolve) => this.labs.set(id, resolve));
    this.send({ k: 'lab', id, ray });
    return p;
  }

  labCancel(): void { this.send({ k: 'labCancel' }); }

  /** True when the core can take a step request now (no request outstanding, no toy being built). */
  canStep(): boolean { return !this.inflight && this.loading === 0 && this.world !== null; }

  /** Requests `steps` fixed steps. drives: [code, pressure] per step. */
  frame(steps: number, drives: number[], ray: Ray | null, ray2: Ray | null): void {
    this.inflight = true;
    const give = this.give;
    this.give = [];
    this.send({ k: 'frame', steps, drives, ray, ray2, give }, give);
  }

  takeApplyMs(): number { const v = this.applyMs; this.applyMs = 0; return v; }

  private receive(m: FromCore): void {
    switch (m.k) {
      case 'snap': this.onSnap(m.snap); break;
      case 'loaded': {
        const rec = this.loads.get(m.id) ?? (this.current?.id === m.id ? this.current : null);
        if (!rec) return;
        const t0 = performance.now();
        const mirror = new ToyMirror(rec.asset, rec.recipe, this.quality, m.gen, m.statics);
        mirror.apply(m.snap);
        this.world = mirror;
        if (this.loads.delete(m.id)) this.loading--;
        this.inflight = false;
        if (this.worker) this.applyMs += performance.now() - t0;
        this.onWorld?.(mirror);
        rec.done?.();
        break;
      }
      case 'lab': { const r = this.labs.get(m.id); this.labs.delete(m.id); r?.(m.result ? { result: m.result } : { why: m.why ?? 'cancelled' }); break; }
      case 'error': console.error('[physics]', m.message); break;
    }
  }

  private onSnap(s: Snapshot): void {
    this.inflight = false;
    const w = this.world;
    if (!w || s.gen !== w.gen) return;
    const t0 = performance.now();
    w.apply(s);
    this.give.push(s.f32.buffer as ArrayBuffer, s.u8.buffer as ArrayBuffer);
    let o = 0;
    for (let i = 0; i < s.nSteps; i++) { o = w.readStep(s.steps, o); this.onStep?.(w, FIXED_DT); }
    w.time = s.meta.time;
    if (s.nSteps) this.physMs = this.physMs ? this.physMs * 0.9 + s.meta.physMs * 0.1 : s.meta.physMs;
    if (this.worker) this.applyMs += performance.now() - t0;
  }
}
