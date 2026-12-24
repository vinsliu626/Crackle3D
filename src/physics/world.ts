// One squishy on the table: a soft core (per-tet materials: blends, soft bands, regions, filling sacs) + any number
// of brittle shell layers (each its own fracture network) + loose fragments + embedded inclusions.
// Fixed-step simulation, decoupled from rendering (see game/loop.ts).
import type { BodyAsset } from '../geometry/build';
import { layerAsset, layerMaterials } from './layers';
import { applyEmbedding, barycentric, embedPoints, Embedding, TetLocator } from '../geometry/embed';
import { computeNormals } from '../geometry/surface';
import { rng } from '../geometry/sdf';
import { SoftBody, Contactor, Grab } from './softbody';
import { Shell, DetachRequest } from './shell';
import { FragmentSystem, type Fragment } from './fragments';
import { EventBus } from './events';
import { raycastSurface } from './raycast';
import { resolveShell, hexRGB, ResolvedFiller, ResolvedShell } from './materials';
import { buildStructure, type CoreStructure } from './structure';
import { FluidSystem, PARTICLE_BUDGET } from './fluid';
import { Cutter, CUT_NODES, CUT_VERTS, type Blade, type Topology } from './cut';
import type { ToolPose } from './protocol';
import type { CutRegion } from '../geometry/capmesh';
import type { Placed, Recipe, ShellLayer } from '../game/recipe';
import { DecorSystem } from './decor';
import { defaultShell } from '../game/recipe';

export { hexRGB };

export type Quality = 'low' | 'medium' | 'high' | 'ultra';
export const SUBSTEPS: Record<Quality, number> = { low: 7, medium: 9, high: 11, ultra: 14 };
export const MAX_FRAGMENTS: Record<Quality, number> = { low: 40, medium: 80, high: 130, ultra: 200 };

export interface Inclusions {
  /** Kind per point: 0 bubble, 1 bead, 2 glitter, 3 star, 4 chip, 5 fruit, 6 heart, 7 pearl, 8 face part. */
  kind: Uint8Array;
  rest: Float32Array;
  pos: Float32Array;
  scale: Float32Array;
  color: Float32Array;
  rot: Float32Array;
  popped: Uint8Array;
  popAt: Float32Array;
  threshold: Float32Array;
  embed: Embedding;
  count: number;
}

export { layerAsset };

/** One shell layer in the simulation. */
export class ShellLayerState {
  readonly top: Float32Array; readonly bot: Float32Array; readonly N: Float32Array;
  /** This layer's membrane / bending stiffness and plate rigidity (see World.setSkinStiffness). */
  k = 0; b = 0; rigid = 0;
  /** Bond of the layer below nearest to each of this layer's bonds (-1 for the innermost layer). */
  bondBelow: Int32Array;
  constructor(readonly index: number, readonly recipe: ShellLayer, readonly mat: ResolvedShell, readonly shell: Shell, readonly asset: BodyAsset, readonly real: boolean) {
    const cc = shell.copyCount;
    this.top = new Float32Array(cc * 3); this.bot = new Float32Array(cc * 3); this.N = new Float32Array(cc * 3);
    this.bondBelow = new Int32Array(shell.bondCount).fill(-1);
  }
}

/** A hole a needle left: where it went in (made shape), the way out of the toy there, and how wide. */
export interface Hole { x: number; y: number; z: number; nx: number; ny: number; nz: number; r: number; tri: number }

export class World {
  /** The toy's mesh. A cut replaces parts of it (cut.ts); the mold's own asset is never written to. */
  readonly asset: BodyAsset;
  readonly cutter: Cutter;
  holes: Hole[] = [];
  /** Piece the holding hand has (only after a cut went all the way through). */
  private heldPiece = 0;
  recipe!: Recipe;
  body!: SoftBody;
  /** Outermost shell layer (the ghost layer when the toy has no shell). */
  shell!: Shell;
  layers: ShellLayerState[] = [];
  structure!: CoreStructure;
  /** Filling sacs, fluid cores and spilled filling. */
  fluid!: FluidSystem;
  /** Per layer: tile -> bonds (CSR), for the shell gate. */
  private tileBonds = new Map<number, { start: Int32Array; list: Int32Array }>();
  readonly frags = new FragmentSystem();
  readonly bus = new EventBus();
  /** Base core material (blend resolved). */
  filler!: ResolvedFiller;
  /** Outermost layer's material. */
  shellMat!: ResolvedShell;
  hasShell = true;
  /** Visible points: the first `visCount` are in use (cuts add some). */
  readonly vis: Float32Array;
  readonly visN: Float32Array;
  visCount: number;
  private visA: Float32Array; private visNA: Float32Array;
  inc!: Inclusions;
  quality: Quality = 'high';
  substeps = SUBSTEPS.high;
  time = 0;
  frame = 0;
  readonly contactors: Contactor[] = [new Contactor(), new Contactor(), new Contactor(), new Contactor()];
  readonly grabs: Grab[] = [new Grab(), new Grab()];
  /** Gentle invisible hand: keeps the toy where the player squeezes it (translation + roll only). */
  holding = true;
  private restCOM = [0, 0, 0];
  private prevDeform = 0;
  private reboundTimer = 0;
  private wasTouching: boolean[] = [false, false, false, false];
  private detachList: DetachRequest[] = [];
  /** Per-copy inner offset scratch (outer layers sit on the coated layers below them). */
  private offScratch = new Float32Array(0);
  /** Stats for the lab / tests. */
  stats = { stepMs: 0, shellMs: 0, fragMs: 0, deformation: 0, volumeRatio: 1, maxStrain: 0 };

  constructor(asset: BodyAsset, recipe: Recipe, quality: Quality = 'high') {
    this.asset = { ...asset };
    const nv = asset.surface.positions.length / 3;
    this.vis = new Float32Array((nv + CUT_VERTS) * 3);
    this.visN = new Float32Array((nv + CUT_VERTS) * 3);
    this.visCount = nv;
    this.visA = this.vis.subarray(0, nv * 3); this.visNA = this.visN.subarray(0, nv * 3);
    this.cutter = new Cutter(asset, this.asset, () => this.layers.map((L) => L.asset), () => this.body);
    this.setQuality(quality);
    this.load(recipe);
  }

  get shellTop(): Float32Array { return this.layers[this.layers.length - 1].top; }
  get shellBot(): Float32Array { return this.layers[this.layers.length - 1].bot; }
  get shellN(): Float32Array { return this.layers[this.layers.length - 1].N; }
  /** Broken bonds and detached tiles over all real layers. */
  get cracks(): number { let n = 0; for (const L of this.layers) if (L.real) n += L.shell.brokenCount; return n; }
  get detached(): number { let n = 0; for (const L of this.layers) if (L.real) n += L.shell.detachedCount; return n; }

  setQuality(q: Quality): void {
    this.quality = q;
    this.substeps = SUBSTEPS[q];
    this.frags.maxActive = MAX_FRAGMENTS[q];
  }

  /** (Re)builds all simulation state for a recipe. */
  load(recipe: Recipe): void {
    this.recipe = recipe;
    this.cutter.reset(); this.sizeVis(); this.holes = []; this.holesVersion++; this.heldPiece = 0;
    this.structure = buildStructure(this.asset, recipe);
    this.filler = this.structure.mats[0];
    this.hasShell = recipe.shells.length > 0;
    this.body = new SoftBody(this.asset.tet, this.filler, CUT_NODES);
    if (this.structure.mats.length > 1) this.body.setMaterials(this.structure.mats, this.structure.tetMat);
    this.body.contactors = this.contactors;
    this.body.grabs = this.grabs;
    this.fluid = new FluidSystem(this.body, this.asset, this.structure, PARTICLE_BUDGET[this.quality],
      (x, y, z, cache) => this.shellOpenAt(x, y, z, cache), (x, y, z) => this.nearestOpening(x, y, z), (i) => this.coatOn(i));
    this.tileBonds.clear();
    // The other hand holds the toy: centre of mass and orientation (solver-side springs, see SoftBody).
    this.body.setAnchorHere();
    this.anchorMade = [this.body.anchor.x, this.body.anchor.z];
    this.body.anchor.on = this.body.orient.on = this.holding;
    this.buildLayers();
    for (const L of this.layers) { this.applyCoating(L); L.shell.reset(); }
    let cx = 0, cy = 0, cz = 0;
    const x = this.body.x;
    for (let i = 0; i < this.body.n; i++) { cx += x[i * 3]; cy += x[i * 3 + 1]; cz += x[i * 3 + 2]; }
    this.restCOM = [cx / this.body.n, cy / this.body.n, cz / this.body.n];
    // The core settles under its own weight before the coating hardens on it, then the hardened coating and the
    // core settle together. Fracture is off during both phases, and the shell takes its rest state from the final
    // pose, so a toy at rest reads zero strain.
    this.updateMatFriction();
    this.body.setSkin(0, 0);
    const creeps = this.structure.mats.map((m) => m.creep);
    for (const m of this.structure.mats) m.creep = 0;
    this.settleBody(240);
    this.body.restore(this.body.snapshot());
    this.body.captureSkinRest();
    this.setSkinStiffness();
    if (this.hasShell) { this.updateSkin(true); this.settleBody(180); }
    this.structure.mats.forEach((m, i) => { m.creep = creeps[i]; });
    this.body.v.fill(0);
    this.body.captureMade();
    this.fresh = this.body.snapshot();
    this.frags.clear();
    this.frags.stick = this.filler.stick;
    this.frags.exposedNode = (n) => this.exposedNode(n);
    this.buildInclusions();
    for (const c of this.contactors) c.active = false;
    for (const g of this.grabs) g.active = false;
    this.tool = null; this.holding = true;
    this.time = 0; this.frame = 0; this.prevDeform = 0;
    this.skin();
    for (const L of this.layers) L.shell.calibrate(this.body, this.vis, this.visN);
    this.writeShell();
    this.setDecor(recipe.decor.placed);
    this.refreshStats();
  }

  /** Decorations stuck on the outside. */
  decor!: DecorSystem;
  /** Sticks this set of decorations on the toy as it is now (the editor moves them about without rebuilding the toy). */
  setDecor(placed: readonly Placed[]): void {
    this.recipe.decor.placed = placed as Placed[];
    this.decor = new DecorSystem(this, placed.filter((p) => p.nx !== undefined));
  }

  /** Shell layers from the recipe (innermost first), or one uncoated ghost layer for a toy without a shell. */
  private buildLayers(): void {
    const r = this.recipe, A = this.asset;
    const list = r.shells.length ? r.shells : [defaultShell('sugar')];
    this.layers = list.map((s, i) => {
      const mat = resolveShell(s.type, s.sliders);
      const la = layerAsset(A, i), sh = new Shell(la, mat, i);
      sh.glue = s.glue === 0.5 ? 1 : Math.pow(2, (s.glue - 0.5) * 3.2);
      return new ShellLayerState(i, s, mat, sh, la, r.shells.length > 0);
    });
    let off = 0;
    for (const L of this.layers) { L.shell.bendOffset = off; off += L.mat.thickness; }
    const top = this.layers[this.layers.length - 1];
    this.shell = top.shell;
    this.shellMat = top.mat;
    // Inter-layer coupling.
    for (let i = 0; i < this.layers.length; i++) {
      const L = this.layers[i];
      if (i + 1 < this.layers.length) L.shell.covered = (root) => this.coveredAbove(i, root);
      if (i > 0) {
        L.shell.support = (root) => this.supportBelow(i, root);
        const below = this.layers[i - 1], Bm = L.asset.tiles.bonds.mid, Bb = below.asset.tiles.bonds.mid;
        for (let b = 0; b < L.shell.bondCount; b++) {
          let best = -1, bd = Infinity;
          for (let q = 0; q < below.shell.bondCount; q++) {
            const d = (Bm[b * 3] - Bb[q * 3]) ** 2 + (Bm[b * 3 + 1] - Bb[q * 3 + 1]) ** 2 + (Bm[b * 3 + 2] - Bb[q * 3 + 2]) ** 2;
            if (d < bd) { bd = d; best = q; }
          }
          L.bondBelow[b] = bd < 0.04 ? best : -1;
        }
        // A crack in this layer loads the layer below at the same place (stress transfer through the interface).
        L.shell.onBreak = (bond) => {
          const q = L.bondBelow[bond];
          if (q >= 0 && !below.shell.broken[q]) below.shell.conc[q] = Math.min(1.5, below.shell.conc[q] + 0.35 * L.shell.glue);
        };
      }
    }
  }

  /** Is any tile of layer i's piece `root` still covered by an attached outer layer? */
  private coveredAbove(i: number, root: number): boolean {
    const L = this.layers[i], sh = L.shell, T = L.asset.tiles;
    for (let u = 0; u < sh.tileCount; u++) {
      if (sh.comp[u] !== root || !sh.attached[u]) continue;
      const v = T.verts[T.vertStart[u]];
      for (let j = i + 1; j < this.layers.length; j++) {
        const O = this.layers[j], ot = O.asset.tileOfVert[v];
        if (ot >= 0 && O.shell.coated[ot] && O.shell.attached[ot]) return true;
      }
    }
    return false;
  }

  /** Fraction of layer i's piece `root` that sits on the attached layer below. */
  private supportBelow(i: number, root: number): number {
    const L = this.layers[i], sh = L.shell, T = L.asset.tiles, D = this.layers[i - 1];
    let on = 0, n = 0;
    for (let u = 0; u < sh.tileCount; u++) {
      if (sh.comp[u] !== root || !sh.attached[u]) continue;
      const dt = D.asset.tileOfVert[T.verts[T.vertStart[u]]];
      n++;
      if (dt >= 0 && D.shell.coated[dt] && D.shell.attached[dt]) on++;
    }
    return n ? on / n : 0;
  }

  /** Node with no attached shell above it (fragments can stick to exposed sticky core). */
  private exposedNode(n: number): boolean {
    if (!this.hasShell) return true;
    for (const L of this.layers) {
      const t = L.asset.tileOfNode[n];
      if (t >= 0 && L.shell.coated[t] && L.shell.attached[t]) return false;
    }
    return true;
  }

  /** Outermost layer with an attached, coated tile at surface node n (-1: bare core). */
  private outerAt(n: number): number {
    if (!this.hasShell) return -1;
    for (let i = this.layers.length - 1; i >= 0; i--) {
      const L = this.layers[i], t = L.asset.tileOfNode[n];
      if (t >= 0 && L.shell.coated[t] && L.shell.attached[t]) return i;
    }
    return -1;
  }

  /** Mat friction per surface node: the outermost attached shell where coated, the (tacky) core elsewhere. */
  private updateMatFriction(): void {
    const nf = this.body.nodeFriction, mats = this.body.mats, nm = this.body.nodeMat;
    for (let i = 0; i < nf.length; i++) {
      const o = this.outerAt(i);
      nf[i] = o >= 0 ? this.layers[o].shell.matOf(this.layers[o].asset.tileOfNode[i]).friction : Math.min(1.2, mats[nm[i]].friction * 1.2);
    }
  }

  /** Steps the body alone until it is at rest (or the frame budget runs out). */
  private settleBody(maxFrames: number): void {
    const still = 2e-6 * this.body.totalMass;
    for (let f = 0; f < maxFrames; f++) {
      this.body.step(1 / 60, this.substeps);
      if (f > 20 && this.body.kinetic() < still) break;
    }
  }

  /** Live material change (lab): keeps the current deformation and fracture state (same structure). */
  updateMaterials(recipe: Recipe): void {
    this.recipe = recipe;
    const s = buildStructure(this.asset, recipe);
    this.structure = s;
    this.filler = s.mats[0];
    this.body.setMaterials(s.mats, s.tetMat);
    this.fluid = new FluidSystem(this.body, this.asset, s, PARTICLE_BUDGET[this.quality],
      (x, y, z, cache) => this.shellOpenAt(x, y, z, cache), (x, y, z) => this.nearestOpening(x, y, z), (i) => this.coatOn(i));
    const n = Math.min(recipe.shells.length, this.layers.length);
    for (let i = 0; i < n; i++) {
      const L = this.layers[i], mats = layerMaterials(recipe.shells[i]).mats;
      (L as { mat: ResolvedShell }).mat = mats[0];
      L.shell.setMats(mats);
    }
    this.shellMat = this.layers[this.layers.length - 1].mat;
    this.frags.stick = this.filler.stick;
    this.setSkinStiffness();
  }

  private setSkinStiffness(): void {
    if (!this.hasShell) { this.body.setSkin(0, 0); return; }
    // Membrane stiffness E*t; bending scales with t^3 relative to the edge length squared.
    const L = this.asset.tet.spacing;
    let K = 0, Bk = 0, R = 0;
    for (const S of this.layers) {
      const m = S.mat, Et = m.E * m.thickness;
      S.k = Et * SKIN_SCALE.stretch;
      S.b = (m.E * m.thickness ** 3) / (L * L) * SKIN_SCALE.bend;
      // Rigidity of the coating plates: hard thick sugar is close to rigid, thin soft wax gives.
      S.rigid = Math.min(0.92, (Et / (Et + 8000)) * SKIN_SCALE.rigid);
      K = Math.max(K, S.k); Bk = Math.max(Bk, S.b); R = Math.max(R, S.rigid);
    }
    this.body.setSkin(K, Bk, R);
    this.updateSkin(true);
  }

  /**
   * Combines the layers' skin coupling on the core surface: an edge is as stiff as the intact layers over it
   * together (sum of E*t), so cracking the outer layer leaves the inner one carrying the load.
   */
  private updateSkin(force = false): void {
    const layers = this.layers;
    let dirty = force;
    for (const L of layers) if (L.shell.skinDirty) { L.shell.updateSkin(this.body); dirty = true; }
    if (!dirty || !this.hasShell) return;
    const b = this.body;
    if (layers.length === 1) {
      b.skinW.set(layers[0].shell.skinW); b.bendW.set(layers[0].shell.bendW);
      this.cutSkin();
      return;
    }
    const K = b.skinK, Bk = b.bendK, ne = b.skinW.length;
    for (let e = 0; e < ne; e++) {
      let w = 0, bw = 0;
      for (const L of layers) { w += (L.k / K) * L.shell.skinW[e]; bw += (L.b / Bk) * L.shell.bendW[e]; }
      b.skinW[e] = w; b.bendW[e] = bw;
    }
    this.cutSkin();
    const nr = b.nodeRigid;
    for (let i = 0; i < b.n; i++) {
      let r = 0;
      for (const L of layers) { const t = L.asset.tileOfNode[i]; if (t >= 0 && L.shell.coated[t]) r = Math.max(r, L.rigid); }
      nr[i] = r;
    }
  }

  /** No coating holds across a cut. */
  private cutSkin(): void {
    const b = this.body, C = b.skinCut;
    if (C) for (let e = 0; e < C.length; e++) if (C[e]) b.skinW[e] = b.bendW[e] = 0;
  }

  private applyCoating(L: ShellLayerState): void {
    const sh = L.shell, s = L.recipe, T = L.asset.tiles;
    const base = hexRGB(s.color);
    const B = this.asset.bounds, H = B.max[1] - B.min[1];
    for (let t = 0; t < sh.tileCount; t++) {
      const y = T.centroid[t * 3 + 1];
      sh.coated[t] = !L.real ? 0 : s.coverage === 'full' ? 1 : s.coverage === 'top' ? (y > B.min[1] + H * (1 - s.cover) ? 1 : 0)
        : s.coverage === 'bottom' ? (y < B.min[1] + H * s.cover ? 1 : 0) : 0;
    }
    sh.thick.fill(1);
    for (let t = 0; t < sh.tileCount; t++) { sh.color[t * 3] = base[0]; sh.color[t * 3 + 1] = base[1]; sh.color[t * 3 + 2] = base[2]; }
    sh.tileMat.fill(0);
    if (!L.real || !s.strokes.length) { sh.setMats([L.mat]); return; }
    const base1 = Uint8Array.from(sh.coated), amount = new Float32Array(sh.tileCount), { types, mats } = layerMaterials(s), wiped = new Uint8Array(sh.tileCount), set = new Float32Array(sh.tileCount);
    for (const k of s.strokes) {
      const c = hexRGB(k.color), mi = k.m ? types.indexOf(k.m) : -1;
      for (let t = 0; t < sh.tileCount; t++) {
        const d = Math.hypot(T.centroid[t * 3] - k.x, T.centroid[t * 3 + 1] - k.y, T.centroid[t * 3 + 2] - k.z);
        if (d > k.r) continue;
        const f = (1 - d / k.r) * k.amount;
        if (k.th === 0) { if (f > 0.25) { wiped[t] = 1; amount[t] = 0; set[t] = 0; } continue; }
        if (f > 0.12) wiped[t] = 0;
        if (mi >= 0 && f > 0.12) sh.tileMat[t] = mi;
        if (k.th !== undefined) { const from = set[t] || sh.thick[t]; set[t] = from + (k.th - from) * Math.min(1, f * 1.6); }
        amount[t] += f;
        const q = Math.min(1, f * 1.2);
        sh.color[t * 3] += (c[0] - sh.color[t * 3]) * q;
        sh.color[t * 3 + 1] += (c[1] - sh.color[t * 3 + 1]) * q;
        sh.color[t * 3 + 2] += (c[2] - sh.color[t * 3 + 2]) * q;
      }
    }
    for (let t = 0; t < sh.tileCount; t++) {
      if (s.coverage === 'painted') sh.coated[t] = amount[t] > 0.15 ? 1 : 0;
      else if (s.coverage !== 'full' && amount[t] > 0.15) sh.coated[t] = 1;
      if (wiped[t]) sh.coated[t] = 0;
      // Extra coats thicken the shell locally (uneven thickness is real: it changes strength and stiffness).
      if (set[t]) sh.thick[t] = Math.min(2.5, Math.max(0.3, set[t]));
      // On a dipped coat every stroke adds; a brushed-on one starts thin.
      else if (amount[t] > 0) sh.thick[t] = Math.min(2.2, (base1[t] ? 1 : 0.6) + amount[t] * 0.55);
    }
    sh.setMats(mats);
  }

  private buildInclusions(): void {
    const r = this.recipe, A = this.asset;
    const rand = rng(hashStr(r.id) ^ 0x5bd1e995);
    const kinds: number[] = [], pts: number[] = [], scl: number[] = [], cols: number[] = [], rots: number[] = [], thr: number[] = [];
    const nodes = A.tet.nodes;
    const B = A.bounds;
    // Interior rejection sampling against the tet mesh hull (point inside some tet = valid embedding).
    const loc = new TetLocator(nodes, A.tet.tets, A.tet.spacing);
    const wtmp = new Float32Array(4);
    const comp = this.structure.comp;
    const inside = (p: number[]) => {
      const t = loc.locate(p[0], p[1], p[2], wtmp, 0);
      if (t < 0) return false;
      for (let k = 0; k < 4; k++) if (wtmp[k] < -0.02) return false;
      // Core decor lives in the solid core, not in the filling sacs.
      return comp[t] < 0;
    };
    const sample = (kind: number, count: number, size: number, color: [number, number, number], shallow = 0) => {
      let tries = 0;
      while (count > 0 && tries++ < count * 40) {
        const p = [B.min[0] + rand() * (B.max[0] - B.min[0]), B.min[1] + rand() * (B.max[1] - B.min[1]), B.min[2] + rand() * (B.max[2] - B.min[2])];
        if (!inside(p)) continue;
        if (shallow > 0 && !nearSurface(p, shallow)) continue;
        kinds.push(kind); pts.push(p[0], p[1], p[2]); scl.push(size * (0.7 + rand() * 0.6));
        cols.push(color[0], color[1], color[2]); rots.push(rand() * Math.PI * 2); thr.push(rand());
        count--;
      }
    };
    const surfP = A.surface.positions;
    const nearSurface = (p: number[], dist: number) => {
      // Cheap check against a subsample of visual vertices.
      for (let i = 0; i < surfP.length; i += 3 * 7) {
        if (Math.hypot(surfP[i] - p[0], surfP[i + 1] - p[1], surfP[i + 2] - p[2]) < dist) return true;
      }
      return false;
    };
    const d = r.decor;
    const bubbleCount = Math.round(d.bubbles * 70 + (r.filler.type === 'bubble' ? 90 : 0));
    sample(0, bubbleCount, 0.035 + 0.05 * rand(), [1, 1, 1]);
    const ps = 0.6 + d.particleSize * 0.9;
    // In a core you cannot see into, decorations sit in its skin; scattered through the middle nobody would see them.
    const skin = this.filler.base.translucency > 0.5 ? 0 : 0.05;
    sample(1, Math.round(d.beads * 160 + (r.filler.type === 'beads' ? 140 : 0)), 0.04 * ps, hexRGB(r.filler.color2), skin);
    sample(2, Math.round(d.glitter * 260), 0.03, [1, 0.95, 0.8], skin);
    sample(3, Math.round(d.stars * 40), 0.07, [1, 0.86, 0.3], skin);
    sample(4, Math.round(d.chips * 60), 0.06, hexRGB(r.filler.color2), skin);
    sample(5, Math.round(d.fruit * 10), 0.17, [1, 0.42, 0.42], 0.3);
    for (const p of d.placed) {
      // Decorations with a surface normal are surface decor (decor.ts); the rest are embedded in the core.
      if (p.nx !== undefined) continue;
      const kind = ({ glitter: 2, star: 3, bead: 1, chip: 4, fruit: 5, heart: 6, pearl: 7 } as Record<string, number>)[p.kind] ?? 2;
      kinds.push(kind); pts.push(p.x, p.y, p.z); scl.push(0.06 * p.s);
      const c = hexRGB(p.color); cols.push(c[0], c[1], c[2]); rots.push(p.rot); thr.push(0.5);
    }
    const count = kinds.length;
    const rest = new Float32Array(pts);
    this.inc = {
      kind: new Uint8Array(kinds), rest, pos: new Float32Array(rest), scale: new Float32Array(scl), color: new Float32Array(cols),
      rot: new Float32Array(rots), popped: new Uint8Array(count), popAt: new Float32Array(count), threshold: new Float32Array(thr),
      embed: embedPoints(nodes, A.tet.tets, A.tet.spacing, rest), count,
    };
  }

  /** Full reset of the toy to its freshly made state (shell intact again). */
  reset(): void {
    if (this.cutter.active) {
      this.cutter.reset(); this.sizeVis();
      if (this.incMade) { this.inc.embed.tet.set(this.incMade.tet); this.inc.embed.w.set(this.incMade.w); this.incMade = null; }
    }
    if (this.cutter.pieces > 1 || this.body.held) { this.body.anchor.x = this.anchorMade[0]; this.body.anchor.z = this.anchorMade[1]; }
    this.holes = []; this.holesVersion++; this.heldPiece = 0;
    this.body.unsplit();
    this.fluid.reset();
    this.body.restore(this.fresh);
    for (const L of this.layers) { L.shell.reset(); L.shell.skinDirty = true; }
    this.updateSkin(true);
    this.updateMatFriction();
    this.frags.clear();
    this.inc.popped.fill(0);
    for (const c of this.contactors) c.active = false;
    for (const g of this.grabs) g.active = false;
    this.tool = null; this.holding = true;
    this.prevDeform = 0;
    this.keepSurf();
    this.skin();
    this.writeShell();
    this.decor.reset();
    this.refreshStats();
  }
  private fresh!: Float64Array;

  /** Stats describe the current toy also right after a load or reset, not the state before it (lab readings). */
  private refreshStats(): void {
    this.stats.deformation = this.body.deformation();
    this.stats.volumeRatio = this.body.volume() / this.body.restVolume;
    this.bus.cont.volumeRatio = this.stats.volumeRatio;
  }

  /** Visual skinning: physics nodes -> high-res surface positions and normals. */
  private skin(): void {
    applyEmbedding(this.asset.visEmbed, this.body.tets, this.body.x, this.visA);
    computeNormals(this.visA, this.asset.surface.indices, this.visNA);
  }
  private sizeVis(): void {
    const n = this.asset.surface.positions.length;
    this.visCount = n / 3;
    this.visA = this.vis.subarray(0, n); this.visNA = this.visN.subarray(0, n);
  }

  // --- Cutting (tools.ts drives it) ------------------------------------------------------------------------------

  private incMade: Embedding | null = null;
  private anchorMade = [0, 0];

  /** Sets a blade (made shape) against the piece under visible triangle `tri`. */
  cutBegin(blade: Blade, tri: number): boolean { return this.cutter.begin(blade, this.tetAt(tri)); }

  /** The blade has passed through `region`: opens what it reached. Returns the new cut area and whether it is through. */
  cutAdvance(region: CutRegion): { area: number; done: boolean } {
    if (!this.incMade) this.incMade = { tet: this.inc.embed.tet.slice(), w: this.inc.embed.w.slice() };
    const r = this.cutter.advance(region, {
      shell: (near) => { if (this.hasShell) for (const L of this.layers) L.shell.slice(near, this.bus); },
      faces: (list) => this.fluid.openFaces(list, this.bus),
    });
    if (r.area <= 0) return r;
    this.cutter.rebindPoints(this.inc.rest, this.inc.embed);
    this.sizeVis();
    if (this.hasShell) { this.updateSkin(true); this.updateMatFriction(); }
    this.regroup();
    return r;
  }

  /** Separate pieces move on their own: the hand keeps the largest, the others lie free. */
  private regroup(): void {
    const C = this.cutter, b = this.body;
    if (C.pieces < 2) { b.pieceOf = null; b.setHeld(null); return; }
    const vol = new Float64Array(C.pieces);
    for (let t = 0; t < b.nT; t++) vol[C.piece[t]] += b.v00[t];
    b.pieceOf = new Int32Array(b.nCap);
    for (let t = 0; t < b.nT; t++) for (let k = 0; k < 4; k++) b.pieceOf[b.tets[t * 4 + k]] = C.piece[t];
    let big = 0;
    for (let i = 1; i < vol.length; i++) if (vol[i] > vol[big]) big = i;
    this.hold(big, false);
  }

  private hold(piece: number, asIs: boolean): void {
    const b = this.body, P = b.pieceOf;
    if (!P) return;
    this.heldPiece = piece;
    const H = new Uint8Array(b.nCap);
    for (let i = 0; i < b.n; i++) if (P[i] === piece) H[i] = 1;
    b.setHeld(H, asIs);
    b.setAnchorHere();
  }

  /** A tool touches the toy at visible triangle `tri`: the hand takes the piece that belongs to. */
  touchPiece(tri: number): void {
    if (this.cutter.pieces < 2) return;
    const p = this.cutter.piece[this.tetAt(tri)];
    if (p !== this.heldPiece) this.hold(p, true);
  }

  // --- Needle, peeling, scraping (hand.ts drives them) -------------------------------------------------------------

  /** Where the hand tool is, for drawing it (null = none in use). */
  tool: ToolPose | null = null;
  /** The cut mesh for the view (null = whole) and a number that changes with it. */
  /** The mold's own mesh, as it was before any cut. */
  get made(): BodyAsset { return this.cutter.made; }
  get topo(): Topology | null { return this.cutter.topology(); }
  get topoVersion(): number { return this.cutter.version; }

  /** What a hand tool does right now, for the continuous sounds (TOOLS index, speed, force 0..1). */
  toolState = { kind: 0, speed: 0, force: 0 };
  /** Bumped whenever a hole is added or they are gone. */
  holesVersion = 0;

  /** Tet that contains a world point now, or -1. */
  tetAtPoint(x: number, y: number, z: number): number {
    const T = this.body.tets, X = this.body.x, b = [0, 0, 0, 0];
    for (let t = 0; t < this.body.nT; t++) {
      const o = T[t * 4] * 3;
      if (Math.abs(X[o] - x) > 0.6 || Math.abs(X[o + 1] - y) > 0.6 || Math.abs(X[o + 2] - z) > 0.6) continue;
      barycentric(X, T, t, x, y, z, b);
      if (Math.min(b[0], b[1], b[2], b[3]) > -1e-3) return t;
    }
    return -1;
  }

  /** Tile of a layer nearest to a point of the made surface. */
  tileAt(layer: number, x: number, y: number, z: number): number { return this.nearestTile(this.layers[layer], x, y, z); }
  /** Is a tile cracked on some side already? */
  loose(layer: number, tile: number): boolean { return this.layers[layer].shell.loose(tile); }

  /** Outermost attached shell tile at a point of the made surface: [layer, tile], or null on the bare core. */
  tileUnder(x: number, y: number, z: number): [number, number] | null {
    if (!this.hasShell) return null;
    for (let i = this.layers.length - 1; i >= 0; i--) {
      const L = this.layers[i], t = this.nearestTile(L, x, y, z);
      if (L.shell.coated[t] && L.shell.attached[t]) return [i, t];
    }
    return null;
  }

  /** A needle breaks the surface at `hit` (a raycast result): the tiles there crack and a hole stays. */
  pierce(hit: ArrayLike<number>, r: number, energy: number): void {
    let surf = 0, layer = 0;
    if (this.hasShell) for (const L of this.layers) {
      const t = this.nearestTile(L, hit[6], hit[7], hit[8]);
      if (!L.shell.coated[t] || !L.shell.attached[t]) continue;
      L.shell.puncture(t, this.bus);
      surf = 2; layer = L.index;
    }
    const N = this.asset.surface.normals, I = this.asset.surface.indices, v = I[hit[9] * 3] * 3;
    if (this.holes.length >= 60) this.holes.shift();
    this.holes.push({ x: hit[6], y: hit[7], z: hit[8], nx: N[v], ny: N[v + 1], nz: N[v + 2], r, tri: hit[9] });
    this.holesVersion++;
    this.bus.emit('Pierce', hit[0], hit[1], hit[2], energy, r, 0, surf, surf ? layer : 0);
  }

  /** The needle's tip goes through tet `t` (see FluidSystem.puncture for `path`): the material there is torn up. */
  pierceTet(t: number, path: number[]): void {
    this.body.weaken([t], 0.35);
    this.fluid.puncture(t, path, this.bus);
    const inc = this.inc;
    for (let i = 0; i < inc.count; i++) if (inc.embed.tet[i] === t && inc.kind[i] === 0 && !inc.popped[i]) this.popBubble(i, 0.8);
  }

  /** Pulls a sheet of shell off and returns the loose piece. */
  peel(layer: number, tile: number, radius: number): Fragment | null {
    const L = this.layers[layer], tiles = L.shell.pullOff(tile, radius, this.bus);
    if (!tiles.length) return null;
    this.updateSkin(); this.updateMatFriction();
    return this.spawnFragment({ tiles, vx: 0, vy: 0, vz: 0, energy: 0.15, peel: true }, layer);
  }

  /** An edge (contactor `c`) drags over the toy by `dist` this step. Returns what it scrapes: shell 2 or core 0, and the material code. */
  scrapeUnder(c: Contactor, dist: number, force: number, vx: number, vy: number, vz: number): [number, number] {
    let surf = 0, mat = 0;
    if (this.hasShell) for (let i = this.layers.length - 1; i >= 0; i--) {
      const L = this.layers[i], T = L.asset.tiles, sh = L.shell, V = this.vis;
      if (!L.real) continue;
      let hit = false;
      for (let t = 0; t < sh.tileCount; t++) {
        if (!sh.coated[t] || !sh.attached[t]) continue;
        const v = T.verts[(T.vertStart[t] + T.vertStart[t + 1]) >> 1] * 3;
        if (c.dist(V[v], V[v + 1], V[v + 2]) > c.radius + 0.1) continue;
        if (!hit) mat = i + 4 * sh.tileMat[t];
        hit = true;
        sh.scrape(t, dist * (0.4 + force));
      }
      if (hit) { surf = 2; break; }
    }
    this.fluid.scrape(c, vx, vy, vz);
    return [surf, mat];
  }

  private popBubble(i: number, energy: number): void {
    const inc = this.inc;
    inc.popped[i] = 1; inc.popAt[i] = this.time;
    this.bus.emit('BubblePop', inc.pos[i * 3], inc.pos[i * 3 + 1], inc.pos[i * 3 + 2], energy, inc.scale[i], 0, 0);
  }

  /** Tet behind a visible triangle. */
  tetAt(tri: number): number { return this.asset.visEmbed.tet[this.asset.surface.indices[tri * 3]]; }

  /** Advance one fixed frame (dt seconds). Tools must have set their contactors before this call. */
  step(dt: number): void {
    const t0 = performance.now();
    this.bus.beginFrame(this.time);
    const body = this.body;
    body.step(dt, this.substeps);
    this.body.anchor.on = this.body.orient.on = this.holding;
    for (const g of this.grabs) if (g.active) {
      const torn = body.tearGrab(g);
      if (torn > 0 && this.filler.stick > 0.2) {
        const p = [g.tx, g.ty, g.tz];
        this.bus.emit('StickyRelease', p[0], p[1], p[2], Math.min(1, torn * 0.08 + this.filler.stick * 0.4), torn, g.stretch / dt, 0);
      }
    }
    this.skin();
    const t1 = performance.now();
    // Loading rate for fracture: how fast the contact force changed.
    let pressing = false, speed = 0;
    for (const c of this.contactors) if (c.active && c.touching) { pressing = true; speed = Math.max(speed, Math.min(1, c.slip / 6)); }
    for (const g of this.grabs) if (g.active && !g.still) pressing = true;
    this.detachList.length = 0;
    if (this.hasShell) {
      this.rubShell();
      const rate = Math.max(speed, this.compressionRate(dt));
      let skinChanged = false;
      for (const L of this.layers) {
        const before = this.detachList.length;
        L.shell.update(body, this.vis, this.visN, dt, rate, pressing, this.bus, this.detachList);
        for (let k = before; k < this.detachList.length; k++) (this.detachList[k] as DetachRequest & { layer?: number }).layer = L.index;
        if (L.shell.skinDirty) skinChanged = true;
      }
      if (skinChanged) { this.updateSkin(); this.updateMatFriction(); }
    }
    this.writeShell();
    for (const d of this.detachList) this.spawnFragment(d, (d as DetachRequest & { layer?: number }).layer ?? 0);
    this.fluid.step(dt, this.bus, this.time);
    const t2 = performance.now();
    this.frags.step(dt, body, this.contactors, this.bus, this.time);
    for (const L of this.layers) this.frags.write(L.top, L.bot, L.N, L.index);
    this.decor.step(dt, this.contactors, this.bus, this.time);
    this.inclusions();
    this.continuous(dt);
    this.time += dt;
    this.frame++;
    const t3 = performance.now();
    this.stats.stepMs = t1 - t0; this.stats.shellMs = t2 - t1; this.stats.fragMs = t3 - t2;
  }

  private compressionRate(dt: number): number {
    return Math.min(1, Math.max(0, (this.body.deformation() - this.prevDeform) / dt) * 0.8);
  }

  /** Fingers rubbing across loose pieces peel them (always the outermost attached layer under the finger). */
  private rubShell(): void {
    const x = this.body.x;
    for (const c of this.contactors) {
      if (!c.active || !c.touching || c.slip < 0.3) continue;
      const sn = this.body.surfNodes;
      for (let k = 0; k < sn.length; k++) {
        const i = sn[k];
        const d = c.shape ? c.dist(x[i * 3], x[i * 3 + 1], x[i * 3 + 2]) : Math.hypot(x[i * 3] - c.cx, x[i * 3 + 1] - c.cy, x[i * 3 + 2] - c.cz);
        if (d >= c.radius * 1.3) continue;
        // Rubbing works on the outermost attached layer there (layer 0's tile on bare spots, where rub does nothing).
        const L = this.layers[Math.max(0, this.outerAt(i))];
        L.shell.rub(L.asset.tileOfNode[i], Math.min(2, c.slip * 0.25));
      }
    }
  }

  private spawnFragment(d: DetachRequest, layer: number): Fragment {
    const L = this.layers[layer], T = L.asset.tiles;
    const copies: number[] = [];
    let area = 0;
    for (const t of d.tiles) { for (let k = T.vertStart[t]; k < T.vertStart[t + 1]; k++) copies.push(k); area += T.area[t]; }
    const kick = 0.25 + d.energy * 1.0;
    const m = L.shell.matOf(d.tiles[0]), code = layer + 4 * L.shell.tileMat[d.tiles[0]];
    const f = this.frags.create(d.tiles, copies, L.top, L.bot, L.N, d.vx, d.vy, d.vz, kick, 1.4, L.shell.h[d.tiles[0]], area, layer, code);
    const p = f.pos;
    if (d.peel) this.bus.emit('ShellPeel', p[0], p[1], p[2], Math.min(1, 0.3 + d.energy), Math.sqrt(area), 0, 2, code);
    if (d.tiles.length >= 3 || d.energy > 0.5) this.bus.emit('ShellBreak', p[0], p[1], p[2], Math.min(1, 0.35 + d.tiles.length * 0.06 + d.energy * 0.4), Math.sqrt(area), 0, 2, code);
    if (m.powder > 0) this.bus.emit('Powder', p[0], p[1], p[2], Math.min(1, m.powder * (0.3 + d.energy)), Math.sqrt(area), 0, 2, code);
    return f;
  }

  /** Writes per-copy shell vertex positions for every attached tile of every layer. */
  private writeShell(): void {
    const V = this.vis, N = this.visN;
    const R0 = this.asset.surface.positions, N0 = this.asset.surface.normals;
    for (const L of this.layers) {
      const sh = L.shell, T = L.asset.tiles;
      const top = L.top, bot = L.bot, nrm = L.N;
      // Inner offset per copy: the outer layer sits on the coated, attached layers below it.
      let off: Float32Array | null = null;
      if (L.index > 0) {
        if (this.offScratch.length < sh.copyCount) this.offScratch = new Float32Array(sh.copyCount);
        off = this.offScratch;
        for (let k = 0; k < sh.copyCount; k++) {
          const v = T.verts[k];
          let o = 0;
          for (let j = 0; j < L.index; j++) {
            const D = this.layers[j], t = D.asset.tileOfVert[v];
            if (t >= 0 && D.shell.coated[t] && D.shell.attached[t]) o += D.shell.vertH[v];
          }
          off[k] = o;
        }
      }
      for (let t = 0; t < sh.tileCount; t++) {
        if (!sh.attached[t]) continue;
        const s = T.vertStart[t], e = T.vertStart[t + 1];
        if (!this.hasShell || !sh.coated[t]) {
          for (let k = s; k < e; k++) for (let j = 0; j < 3; j++) { top[k * 3 + j] = 0; bot[k * 3 + j] = 0; nrm[k * 3 + j] = 0; }
          continue;
        }
        const mode = sh.needsFit[t];
        const H = sh.vertH, Rf = sh.fitR, o9 = t * 9, cx = sh.fitC[t * 3], cy = sh.fitC[t * 3 + 1], cz = sh.fitC[t * 3 + 2];
        const rx = sh.restC[t * 3], ry = sh.restC[t * 3 + 1], rz = sh.restC[t * 3 + 2];
        for (let k = s; k < e; k++) {
          const v = T.verts[k] * 3, o = k * 3, tt = H[T.verts[k]];
          let flex = 1;
          if (mode === 2) flex = 0;
          else if (mode === 1) {
            const b0 = sh.vertBonds[k * 2], b1 = sh.vertBonds[k * 2 + 1];
            if ((b0 >= 0 && sh.broken[b0]) || (b1 >= 0 && sh.broken[b1])) flex = 0;
          }
          let px = V[v], py = V[v + 1], pz = V[v + 2], nx = N[v], ny = N[v + 1], nz = N[v + 2];
          if (flex < 1) {
            const qx = R0[v] - rx, qy = R0[v + 1] - ry, qz = R0[v + 2] - rz;
            // Brittle release: a broken plate shrinks a hair toward its center, opening a visible hairline.
            const shrink = 0.985;
            const gx = (Rf[o9] * qx + Rf[o9 + 1] * qy + Rf[o9 + 2] * qz) * shrink + cx;
            const gy = (Rf[o9 + 3] * qx + Rf[o9 + 4] * qy + Rf[o9 + 5] * qz) * shrink + cy;
            const gz = (Rf[o9 + 6] * qx + Rf[o9 + 7] * qy + Rf[o9 + 8] * qz) * shrink + cz;
            const mx = Rf[o9] * N0[v] + Rf[o9 + 1] * N0[v + 1] + Rf[o9 + 2] * N0[v + 2];
            const my = Rf[o9 + 3] * N0[v] + Rf[o9 + 4] * N0[v + 1] + Rf[o9 + 5] * N0[v + 2];
            const mz = Rf[o9 + 6] * N0[v] + Rf[o9 + 7] * N0[v + 1] + Rf[o9 + 8] * N0[v + 2];
            px = gx; py = gy; pz = gz; nx = mx; ny = my; nz = mz;
          }
          if (off) {
            const ko = off[k];
            top[o] = px + nx * (ko + tt); top[o + 1] = py + ny * (ko + tt); top[o + 2] = pz + nz * (ko + tt);
            bot[o] = px + nx * (ko + 0.002); bot[o + 1] = py + ny * (ko + 0.002); bot[o + 2] = pz + nz * (ko + 0.002);
          } else {
            top[o] = px + nx * tt; top[o + 1] = py + ny * tt; top[o + 2] = pz + nz * tt;
            bot[o] = px + nx * 0.002; bot[o + 1] = py + ny * 0.002; bot[o + 2] = pz + nz * 0.002;
          }
          nrm[o] = nx; nrm[o + 1] = ny; nrm[o + 2] = nz;
        }
      }
    }
  }

  private inclusions(): void {
    const inc = this.inc;
    if (!inc.count) return;
    applyEmbedding(inc.embed, this.body.tets, this.body.x, inc.pos);
    const J = this.body.J, S = this.body.strain;
    const compressible = this.filler.lambda / this.filler.mu < 8;
    for (let i = 0; i < inc.count; i++) {
      if (inc.kind[i] !== 0 || inc.popped[i]) continue;
      const t = inc.embed.tet[i];
      const th = inc.threshold[i];
      const squeezed = compressible ? J[t] < 0.9 - 0.18 * th : S[t] > 0.32 + 0.35 * th;
      if (squeezed) {
        inc.popped[i] = 1;
        inc.popAt[i] = this.time;
        this.bus.emit('BubblePop', inc.pos[i * 3], inc.pos[i * 3 + 1], inc.pos[i * 3 + 2], 0.4 + 0.6 * (1 - th), inc.scale[i], 0, 0);
        // Air leaves: the local reference volume shrinks slightly and permanently.
        this.body.v0[t] *= 0.985; this.body.vRest[t] *= 0.985;
      }
    }
  }

  /**
   * How fast the skin under a contactor really slides along it, over the whole frame. (Contactor.slip averages the
   * substeps, where nodes pushed out of the finger tremble: it reads 10+ units/s under a finger that rests, and the
   * rubbing sound made from it was a constant hiss. The solver and the shell keep using slip.)
   */
  private slideUnder(c: Contactor, dt: number): number {
    const x = this.body.x, sn = this.body.surfNodes, P = this.prevSurf, r = c.radius * 1.08;
    const mx = c.ex - c.sx, my = c.ey - c.sy, mz = c.ez - c.sz;
    let sum = 0, n = 0;
    for (let k = 0; k < sn.length; k++) {
      const o = sn[k] * 3, ux = x[o] - c.cx, uy = x[o + 1] - c.cy, uz = x[o + 2] - c.cz, d = c.shape ? c.dist(x[o], x[o + 1], x[o + 2]) : Math.hypot(ux, uy, uz);
      if (d > r || d < 1e-6) continue;
      const vx = x[o] - P[k * 3] - mx, vy = x[o + 1] - P[k * 3 + 1] - my, vz = x[o + 2] - P[k * 3 + 2] - mz;
      const vn = (vx * ux + vy * uy + vz * uz) / d;
      sum += Math.sqrt(Math.max(0, vx * vx + vy * vy + vz * vz - vn * vn)); n++;
    }
    return n ? sum / n / dt : 0;
  }
  /** Skin positions at the end of the last frame. */
  private prevSurf = new Float64Array(0);
  private keepSurf(): void {
    const x = this.body.x, sn = this.body.surfNodes;
    if (this.prevSurf.length !== sn.length * 3) this.prevSurf = new Float64Array(sn.length * 3);
    for (let k = 0; k < sn.length; k++) for (let j = 0; j < 3; j++) this.prevSurf[k * 3 + j] = x[sn[k] * 3 + j];
  }

  private continuous(dt: number): void {
    if (this.prevSurf.length !== this.body.surfNodes.length * 3) this.keepSurf();
    const cs = this.bus.cont, body = this.body;
    let pressure = 0, force = 0, area = 0, slide = 0, shellContact = 0, pan = 0, n = 0;
    for (let i = 0; i < this.contactors.length; i++) {
      const c = this.contactors[i];
      const touching = c.active && c.touching;
      if (touching && !this.wasTouching[i]) {
        const sp = Math.hypot(c.ex - c.sx, c.ey - c.sy, c.ez - c.sz) / dt;
        const near = this.shellNear(c);
        this.bus.emit('Contact', c.cx, c.cy, c.cz, Math.min(1, 0.25 + sp * 0.2), c.radius, sp, near > 0.5 ? 2 : 0, near > 0.5 ? this.nearLayer : 0);
      }
      this.wasTouching[i] = touching;
      if (!touching) continue;
      const f = Math.hypot(c.fx, c.fy, c.fz) / (body.totalMass * 40);
      force = Math.max(force, f);
      area = Math.max(area, Math.min(1, c.area / 6));
      slide = Math.max(slide, this.slideUnder(c, dt));
      shellContact = Math.max(shellContact, this.shellNear(c));
      pan += c.cx; n++;
    }
    for (const g of this.grabs) if (g.active && !g.still) pressure = Math.max(pressure, 0.5);
    const deform = body.deformation();
    const rate = (deform - this.prevDeform) / dt;
    this.prevDeform = deform;
    cs.pressure = pressure;
    cs.force = force; cs.area = area; cs.slide = slide; cs.shellContact = shellContact;
    cs.pan = n ? pan / n : 0;
    cs.compression = Math.max(0, rate);
    cs.rebound = n === 0 ? Math.max(0, -rate) : 0;
    let st = 0;
    for (const g of this.grabs) if (g.active) st = Math.max(st, g.stretch);
    cs.stretch = st;
    cs.exposure = this.hasShell ? 1 - this.intactFraction() : 1;
    const vol = body.volume();
    cs.volumeRatio = vol / body.restVolume;
    cs.strain = deform;
    cs.outflow = this.fluid.stats.outflow;
    cs.slosh = this.fluid.stats.slosh;
    cs.sacLoad = this.fluid.stats.sacLoad;
    cs.tool = this.toolState.kind; cs.toolSpeed = this.toolState.speed; cs.toolForce = this.toolState.force;
    this.stats.deformation = deform;
    this.stats.volumeRatio = cs.volumeRatio;
    if (cs.rebound > 0.02) {
      this.reboundTimer -= dt;
      if (this.reboundTimer <= 0) {
        this.reboundTimer = 0.18;
        this.bus.emit('Rebound', this.restCOM[0], this.restCOM[1], this.restCOM[2], Math.min(1, cs.rebound * 8), deform, cs.rebound, 0);
      }
    }
    this.keepSurf();
    if (cs.slide > 0.4 && area > 0) this.bus.totals.Friction++;
    if (cs.compression > 0.05 && n > 0) this.bus.totals.Compression++;
    if (cs.stretch > 0.05) this.bus.totals.Stretch++;
  }

  /**
   * Whether every shell layer is open at a rest-space surface point: in each real layer the tile there is uncoated,
   * detached, or has a broken bond along its edge (a crack). `cache` holds the nearest tile per layer.
   */
  private shellOpenAt(x: number, y: number, z: number, cache: Int32Array): boolean {
    for (const L of this.layers) {
      if (!L.real) continue;
      let t = cache[L.index];
      if (t < 0) { t = this.nearestTile(L, x, y, z); cache[L.index] = t; }
      if (!this.tileOpen(L, t)) return false;
    }
    return true;
  }

  private tileOpen(L: ShellLayerState, t: number): boolean {
    const sh = L.shell;
    if (!sh.coated[t] || !sh.attached[t]) return true;
    let tb = this.tileBonds.get(L.index);
    if (!tb) {
      const B = L.asset.tiles.bonds, n = sh.tileCount, cnt = new Int32Array(n + 1);
      for (let i = 0; i < B.count; i++) { cnt[B.a[i] + 1]++; cnt[B.b[i] + 1]++; }
      for (let i = 0; i < n; i++) cnt[i + 1] += cnt[i];
      const list = new Int32Array(B.count * 2), fill = cnt.slice();
      for (let i = 0; i < B.count; i++) { list[fill[B.a[i]]++] = i; list[fill[B.b[i]]++] = i; }
      tb = { start: cnt, list };
      this.tileBonds.set(L.index, tb);
    }
    for (let q = tb.start[t]; q < tb.start[t + 1]; q++) if (sh.broken[tb.list[q]]) return true;
    return false;
  }

  // The fluid as the view reads it (ToyState).
  get nodes(): ArrayLike<number> { return this.body.x; }
  get comp(): Int16Array { return this.structure.comp; }
  get spill() { return this.fluid.spill; }
  get fluids() { return this.fluid.statics(); }
  get sacs() { return this.fluid.meta(); }

  /** The whole core is a liquid or a gas inside a skin. */
  get fluidCore(): boolean { return !!this.structure.mats[0].fluid; }

  /** Thickness of the coating attached over a surface node now. */
  private coatOn(i: number): number {
    let d = 0;
    for (const L of this.layers) {
      if (!L.real) continue;
      const t = L.asset.tileOfNode[i];
      if (t >= 0 && L.shell.coated[t] && L.shell.attached[t]) d += L.shell.h[t];
    }
    return d;
  }

  private nearestTile(L: ShellLayerState, x: number, y: number, z: number): number {
    const C = L.asset.tiles.centroid;
    let best = 0, bd = Infinity;
    for (let t = 0; t < L.shell.tileCount; t++) {
      const d = (C[t * 3] - x) ** 2 + (C[t * 3 + 1] - y) ** 2 + (C[t * 3 + 2] - z) ** 2;
      if (d < bd) { bd = d; best = t; }
    }
    return best;
  }

  /** Nearest rest-space point where every layer is open (where fluid under an intact shell heads), or null. */
  private nearestOpening(x: number, y: number, z: number): [number, number, number] | null {
    const real = this.layers.filter((L) => L.real);
    if (!real.length) return [x, y, z];
    const outer = real[real.length - 1], C = outer.asset.tiles.centroid, cache = new Int32Array(8);
    let best: [number, number, number] | null = null, bd = Infinity;
    for (let t = 0; t < outer.shell.tileCount; t++) {
      if (!this.tileOpen(outer, t)) continue;
      const px = C[t * 3], py = C[t * 3 + 1], pz = C[t * 3 + 2];
      const d = (px - x) ** 2 + (py - y) ** 2 + (pz - z) ** 2;
      if (d >= bd) continue;
      cache.fill(-1); cache[outer.index] = t;
      if (!this.shellOpenAt(px, py, pz, cache)) continue;
      bd = d; best = [px, py, pz];
    }
    return best;
  }

  /** Fraction of the surface covered by some attached shell (over all real layers' coverage union). */
  intactFraction(): number {
    if (this.layers.length === 1) return this.shell.intactFraction();
    let covered = 0, coated = 0;
    const sn = this.body.surfNodes;
    for (let k = 0; k < sn.length; k++) {
      const i = sn[k];
      let any = false, on = false;
      for (const L of this.layers) { const t = L.asset.tileOfNode[i]; if (t >= 0 && L.shell.coated[t]) { any = true; if (L.shell.attached[t]) on = true; } }
      if (any) { coated++; if (on) covered++; }
    }
    return coated ? covered / coated : 0;
  }

  /** Outermost layer under the last contactor passed to shellNear (for contact voicing). */
  nearLayer = 0;

  /** Fraction of shell still attached near a contactor (any layer). */
  shellNear(c: Contactor): number {
    if (!this.hasShell) return 0;
    const x = this.body.x, sn = this.body.surfNodes;
    let tot = 0, on = 0, top = -1;
    for (let k = 0; k < sn.length; k += 2) {
      const i = sn[k];
      const d = c.shape ? c.dist(x[i * 3], x[i * 3 + 1], x[i * 3 + 2]) : Math.hypot(x[i * 3] - c.cx, x[i * 3 + 1] - c.cy, x[i * 3 + 2] - c.cz);
      if (d > c.radius * 1.4) continue;
      tot++;
      const o = this.outerAt(i);
      if (o >= 0) { on++; top = Math.max(top, o); }
    }
    this.nearLayer = Math.max(0, top);
    return tot ? on / tot : 0;
  }

  /** Ray against the current visual surface. Returns distance or -1, and writes hit point/normal (see raycastSurface). */
  raycast(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, out: Float64Array): number {
    return raycastSurface(this.vis, this.visN, this.asset.surface.indices, this.asset.surface.positions, ox, oy, oz, dx, dy, dz, out);
  }

  center(): [number, number, number] {
    const x = this.body.x, H = this.body.held;
    let cx = 0, cy = 0, cz = 0, n = 0;
    for (let i = 0; i < this.body.n; i++) { if (H && !H[i]) continue; cx += x[i * 3]; cy += x[i * 3 + 1]; cz += x[i * 3 + 2]; n++; }
    return [cx / n, cy / n, cz / n];
  }

  /** Approximate body extents for tool placement. */
  extent(): number {
    const B = this.asset.bounds;
    return Math.max(B.max[0] - B.min[0], B.max[1] - B.min[1], B.max[2] - B.min[2]) * 0.5;
  }
}

/** Membrane and bending stiffness of the hardened coating relative to E*t and E*t^3/L^2. */
export const SKIN_SCALE = { stretch: 0.9, bend: 1.4, rigid: 1 };


function hashStr(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
