// The physics side of the game: owns the World and the player's tools, applies the main thread's commands in
// order, advances fixed steps on request and answers each request with one packed snapshot. Runs in a Web Worker
// (workers/physics.worker.ts) or inline on the main thread (fallback, and ?physics=main for comparison).
import { World, type Quality } from './world';
import { freeze, thaw, type Frozen } from './freeze';
import type { Recipe } from '../game/recipe';
import { HandTools } from './hand';
import { MoldTool } from './moldtool';
import { FingerTool, PinchTool, SqueezeTool } from './tools';
import type { BodyAsset } from '../geometry/build';
import {
  CONT_KEYS, Drive, EVENT_SIZE, FIXED_DT, STEP_HEADER, layout, writeEvent,
  type FromCore, type LabResult, type Layout, type Meta, type Ray, type Snapshot, type Statics, type ToCore, type ToolOp,
} from './protocol';

type Post = (m: FromCore, transfer: Transferable[]) => void;

export class PhysicsCore {
  world: World | null = null;
  private asset: BodyAsset | null = null;
  private gen = 0;
  private L!: Layout;
  private pool: { f32: Float32Array; u8: Uint8Array }[] = [];
  private tools!: ToolDriver;
  /** Scratch for per-step headers and events; sized for the largest batch (3 steps of a full event bus). */
  private steps = new Float32Array(4 * (STEP_HEADER + 512 * EVENT_SIZE));

  constructor(private post: Post) {}

  handle(m: ToCore): void {
    try {
      switch (m.k) {
        case 'load': this.load(m.id, m.recipe, m.asset, m.quality, m.state); break;
        case 'freeze': {
          this.tools?.cancel();
          let state: Frozen | null = null;
          try { state = this.world && this.asset ? freeze(this.world, this.asset) : null; } catch (e) { console.error('[physics] freeze:', e); }
          this.post({ k: 'frozen', id: m.id, state }, state ? [state.data] : []);
          break;
        }
        case 'quality': this.world?.setQuality(m.q); break;
        case 'reset': this.world?.reset(); break;
        case 'decor': this.world?.setDecor(m.placed); this.decorV = m.v; break;
        case 'tool': this.tools?.op(m.t); break;
        case 'lab': this.lab(m.id, m.ray); break;
        case 'labCancel': this.tools?.cancelLab(); break;
        case 'frame': this.frame(m.steps, m.drives, m.ray, m.ray2, m.give); break;
      }
    } catch (e) {
      if (m.k === 'load') this.post({ k: 'failed', id: m.id, message: e instanceof Error ? e.message : String(e) }, []);
      this.post({ k: 'error', message: e instanceof Error ? `${e.message}\n${e.stack ?? ''}` : String(e) }, []);
    }
  }

  private load(id: number, recipe: Recipe, asset: BodyAsset | null, quality: Quality, state?: Frozen): void {
    this.tools?.cancelLab();
    let lost = false;
    if (asset || !this.world || !this.asset || state) {
      if (asset) this.asset = asset;
      if (!this.asset) throw new Error('load: no mold asset');
      this.world = new World(this.asset, recipe, quality);
      // As it was when it was put away; if that no longer fits (an old version's save), a new one.
      if (state) try { thaw(this.world, this.asset, state); this.world.setQuality(quality); } catch (e) {
        console.warn('[physics] saved toy not usable:', e); lost = true;
        this.world = new World(this.asset, recipe, quality);
      }
    } else {
      // Same mold: rebuild the toy in place (as the single-threaded game did), keeping lifetime event totals.
      this.world.setQuality(quality);
      this.world.load(recipe);
    }
    const w = this.world;
    this.gen++;
    this.tools = new ToolDriver(w, (lid, r, why) => this.post({ k: 'lab', id: lid, result: r, why }, []));
    this.L = layout({
      nv: w.vis.length / 3, nT: w.body.nT, ni: w.inc.count,
      layers: w.layers.map((l) => ({ cc: l.shell.copyCount, nb: l.shell.bondCount, nt: l.shell.tileCount })),
      nn: w.body.nCap, np: w.fluid.spill.cap,
    });
    this.pool = [];
    const inc = w.inc;
    const statics: Statics = {
      hasShell: w.hasShell, nT: w.body.nT,
      layers: w.layers.map((l) => ({ tileCount: l.shell.tileCount, bondCount: l.shell.bondCount, copyCount: l.shell.copyCount, color: l.shell.color.slice(), real: l.real, tileMat: l.shell.tileMat.slice(), thick: l.shell.thick.slice() })),
      tetMat: w.structure.tetMat.slice(), comp: w.structure.comp.slice(), notes: w.structure.notes.slice(),
      inc: { count: inc.count, kind: inc.kind.slice(), scale: inc.scale.slice(), color: inc.color.slice(), rot: inc.rot.slice() },
      fluids: w.fluids, particleR: w.fluid.radius, particleCap: w.fluid.spill.cap,
    };
    const old = !!state && !lost;
    this.sentTopo = old ? -1 : w.cutter.version; this.sentHoles = old ? -1 : w.holesVersion; this.decorV = 0;
    const snap = this.snapshot(0, 0, 0);
    this.post({ k: 'loaded', id, gen: this.gen, statics, snap, lost }, transfers(snap));
  }

  private decorV = 0;
  private sentTopo = 0; private sentHoles = 0;

  private lab(id: number, ray: Ray): void {
    if (!this.world) { this.post({ k: 'lab', id, result: null, why: 'cancelled' }, []); return; }
    this.tools.startLab(id, ray);
  }

  private frame(n: number, drives: number[], ray: Ray | null, ray2: Ray | null, give: ArrayBuffer[]): void {
    const w = this.world;
    if (!w) return;
    for (let i = 0; i + 1 < give.length; i += 2) {
      const f = give[i], u = give[i + 1];
      if (f.byteLength === this.L.f32Len * 4 && u.byteLength === this.L.u8Len && this.pool.length < 4) this.pool.push({ f32: new Float32Array(f), u8: new Uint8Array(u) });
    }
    const S = this.steps, bus = w.bus;
    let o = 0;
    const t0 = performance.now();
    for (let i = 0; i < n; i++) {
      this.tools.preStep(drives[i * 2] ?? Drive.Idle, drives[i * 2 + 1] ?? 0, ray, ray2, FIXED_DT);
      w.step(FIXED_DT);
      this.tools.postStep();
      S[o] = w.time; S[o + 1] = bus.count;
      for (let k = 0; k < CONT_KEYS.length; k++) S[o + 2 + k] = bus.cont[CONT_KEYS[k]];
      o += STEP_HEADER;
      for (let e = 0; e < bus.count; e++, o += EVENT_SIZE) writeEvent(S, o, bus.events[e]);
    }
    const physMs = n ? (performance.now() - t0) / n : 0;
    const snap = this.snapshot(n, o, physMs);
    this.post({ k: 'snap', snap }, transfers(snap));
  }

  private snapshot(nSteps: number, stepLen: number, physMs: number): Snapshot {
    const w = this.world!, L = this.L, inc = w.inc;
    const buf = this.pool.pop() ?? { f32: new Float32Array(L.f32Len), u8: new Uint8Array(L.u8Len) };
    const f = buf.f32, u = buf.u8;
    f.set(w.vis.subarray(0, w.visCount * 3), L.vis[0]); f.set(w.visN.subarray(0, w.visCount * 3), L.visN[0]);
    f.set(w.body.J, L.J[0]); f.set(inc.pos, L.incPos[0]); f.set(inc.popAt, L.incPopAt[0]);
    u.set(inc.popped, L.popped[0]);
    const x = w.body.x, no = L.nodes[0];
    for (let i = 0, n = w.body.n * 3; i < n; i++) f[no + i] = x[i];
    const sp = w.fluid.spill;
    f.set(sp.x.subarray(0, sp.n * 3), L.part[0]); f.set(sp.nrm.subarray(0, sp.n * 3), L.partN[0]);
    u.set(sp.comp.subarray(0, sp.n), L.partComp[0]);
    f.set(w.decor.x, L.decX[0]); f.set(w.decor.q, L.decQ[0]); u.set(w.decor.state, L.decS[0]);
    const comp = w.structure.comp, co = L.compT[0];
    for (let t = 0; t < comp.length; t++) f[co + t] = comp[t];
    w.layers.forEach((ly, i) => {
      const R = L.layers[i], sh = ly.shell;
      f.set(ly.top, R.top[0]); f.set(ly.bot, R.bot[0]); f.set(ly.N, R.N[0]); f.set(sh.damage, R.damage[0]);
      u.set(sh.coated, R.coated[0]); u.set(sh.broken, R.broken[0]); u.set(sh.attached, R.attached[0]);
    });
    const contactors: number[] = [];
    for (const c of w.contactors) contactors.push(c.active ? 1 : 0, c.radius, c.cx, c.cy, c.cz, c.dirX, c.dirY, c.dirZ, c.hidden ? 1 : 0);
    const grabs: number[] = [];
    for (const g of w.grabs) grabs.push(g.active ? 1 : 0, g.tx, g.ty, g.tz);
    const q = w.body.bodyQ;
    const meta: Meta = {
      time: w.time, center: w.center(), bodyQ: [q[0], q[1], q[2], q[3]], contactors, grabs,
      totals: { ...w.bus.totals }, stats: { ...w.stats },
      cracks: w.cracks, detached: w.detached, frags: w.frags.list.length, fragsActive: w.frags.activeCount(), physMs,
      layerCracks: w.layers.map((l) => l.shell.brokenCount), layerDetached: w.layers.map((l) => l.shell.detachedCount),
      particles: sp.n, sacs: w.sacs, tool: w.tool, pieces: w.cutter.pieces, cutArea: w.cutter.area,
      decor: w.decor.n, decorV: this.decorV, decorOff: w.decor.looseCount,
    };
    const snap: Snapshot = { gen: this.gen, f32: f, u8: u, steps: this.steps.slice(0, stepLen), nSteps, meta };
    if (w.cutter.version !== this.sentTopo) { this.sentTopo = w.cutter.version; snap.topo = w.cutter.topology(); }
    if (w.holesVersion !== this.sentHoles) { this.sentHoles = w.holesVersion; snap.holes = w.holes.flatMap((h) => [h.x, h.y, h.z, h.nx, h.ny, h.nz, h.r, h.tri]); }
    return snap;
  }
}

function transfers(s: Snapshot): Transferable[] { return [s.f32.buffer, s.u8.buffer, s.steps.buffer]; }

/** The player's tools, driven per step exactly as the single-threaded InputController.preStep drove them. */
class ToolDriver {
  private finger: FingerTool; private finger2: FingerTool; private squeeze: SqueezeTool;
  private pinchA: PinchTool; private pinchB: PinchTool;
  private hand: HandTools;
  private mold: MoldTool;
  private labRun: { id: number; f: FingerTool; ray: Ray; t: number; depth: number; force: number; minV: number } | null = null;

  constructor(private w: World, private labDone: (id: number, r: LabResult | null, why?: 'miss' | 'cancelled') => void) {
    this.finger = new FingerTool(w, 0, 0.24);
    this.finger2 = new FingerTool(w, 1, 0.24);
    this.squeeze = new SqueezeTool(w, 2, 3);
    this.pinchA = new PinchTool(w, 0);
    this.pinchB = new PinchTool(w, 1);
    this.hand = new HandTools(w);
    this.mold = new MoldTool(w);
  }

  op(t: ToolOp): void {
    switch (t.op) {
      case 'fingerBegin': this.finger.begin(t.ray); break;
      case 'fingerEnd': this.finger.end(); break;
      case 'pinchBegin': (t.i ? this.pinchB : this.pinchA).begin(t.ray, t.f[0], t.f[1], t.f[2]); break;
      case 'pinchEnd': (t.i ? this.pinchB : this.pinchA).end(); break;
      case 'squeezeBegin': this.squeeze.begin(t.rx, t.rz, t.h); break;
      case 'squeezeEnd': this.squeeze.end(); break;
      case 'handBegin': this.cancel(); this.hand.begin(t.tool, t.ray, t.f, t.r, t.outside); break;
      case 'handEnd': this.hand.end(); break;
      case 'moldOn': this.cancel(); this.mold.close(); break;
      case 'moldPull': this.mold.pull(t.i, t.d); break;
      case 'cancel': this.cancel(); break;
    }
  }

  cancel(): void {
    this.finger.end(); this.finger2.end(); this.squeeze.end(); this.pinchA.end(); this.pinchB.end(); this.hand.end(); this.mold.cancel();
  }

  /** Material lab standard press: 0.7 pressure ramped over 1.2 s, held to 2 s, then released and watched to 2.6 s. */
  startLab(id: number, ray: Ray): void {
    this.cancelLab();
    const f = new FingerTool(this.w, 0, 0.24);
    if (!f.begin(ray)) { this.labDone(id, null, 'miss'); return; }
    this.labRun = { id, f, ray, t: 0, depth: 0, force: 0, minV: 1 };
  }

  cancelLab(): void {
    const L = this.labRun;
    if (!L) return;
    this.labRun = null;
    L.f.end();
    this.labDone(L.id, null, 'cancelled');
  }

  /** After the world has stepped, still within that step's events. */
  postStep(): void { this.mold.after(); }

  preStep(drive: number, p: number, ray: Ray | null, ray2: Ray | null, dt: number): void {
    const L = this.labRun;
    if (L) {
      const w = this.w, c0 = w.contactors[0];
      L.t += dt;
      const lp = L.t < 1.2 ? 0.7 * (L.t / 1.2) : L.t < 2 ? 0.7 : 0;
      if (L.t < 2) L.f.update(L.ray, lp, dt); else L.f.end();
      if (L.t >= 2) L.f.update(null, 0, dt);
      L.depth = Math.max(L.depth, L.f.depth);
      L.force = Math.max(L.force, Math.hypot(c0.fx, c0.fy, c0.fz) / (w.body.totalMass * 40));
      L.minV = Math.min(L.minV, w.stats.volumeRatio);
      if (L.t > 2.6) {
        this.labRun = null;
        this.cancel();
        this.labDone(L.id, { depth: L.depth, force: L.force, cracks: w.cracks, detached: w.detached, minV: L.minV });
      }
      return;
    }
    switch (drive) {
      case Drive.Press: this.finger.update(ray, p, dt); break;
      case Drive.Pinch: this.pinchA.update(ray, p); break;
      case Drive.Squeeze: this.squeeze.update(p, dt); break;
      case Drive.Stretch: this.pinchA.update(ray, p); this.pinchB.update(ray2, p); break;
      case Drive.Hand: this.hand.update(ray, p, dt); break;
      default:
        if (this.hand.busy) { this.hand.update(null, 0, dt); break; }
        // Let a releasing finger finish lifting off.
        this.finger.update(null, 0, dt);
        this.finger2.update(null, 0, dt);
        this.squeeze.update(0, dt);
    }
  }
}
