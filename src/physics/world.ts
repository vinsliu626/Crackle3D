// One squishy on the table: a soft core (per-tet materials: blends, soft bands, regions, filling sacs) + any number
// of brittle shell layers (each its own fracture network) + loose fragments + embedded inclusions.
// Fixed-step simulation, decoupled from rendering (see game/loop.ts).
import type { BodyAsset } from '../geometry/build';
import { layerAsset } from './layers';
import { applyEmbedding, embedPoints, Embedding, TetLocator } from '../geometry/embed';
import { computeNormals } from '../geometry/surface';
import { rng } from '../geometry/sdf';
import { SoftBody, Contactor, Grab } from './softbody';
import { Shell, DetachRequest } from './shell';
import { FragmentSystem } from './fragments';
import { EventBus } from './events';
import { raycastSurface } from './raycast';
import { resolveShell, hexRGB, ResolvedFiller, ResolvedShell } from './materials';
import { buildStructure, type CoreStructure } from './structure';
import { FluidSystem, PARTICLE_BUDGET } from './fluid';
import type { Recipe, ShellLayer } from '../game/recipe';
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

export class World {
  readonly asset: BodyAsset;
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
  readonly vis: Float32Array;
  readonly visN: Float32Array;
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
    this.asset = asset;
    const nv = asset.surface.positions.length / 3;
    this.vis = new Float32Array(nv * 3);
    this.visN = new Float32Array(nv * 3);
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
    this.structure = buildStructure(this.asset, recipe);
    this.filler = this.structure.mats[0];
    this.hasShell = recipe.shells.length > 0;
    this.body = new SoftBody(this.asset.tet, this.filler);
    if (this.structure.mats.length > 1) this.body.setMaterials(this.structure.mats, this.structure.tetMat);
    this.body.contactors = this.contactors;
    this.body.grabs = this.grabs;
    this.fluid = new FluidSystem(this.body, this.asset, this.structure, PARTICLE_BUDGET[this.quality],
      (x, y, z, cache) => this.shellOpenAt(x, y, z, cache), (x, y, z) => this.nearestOpening(x, y, z), (i) => this.coatOn(i));
    this.tileBonds.clear();
    // The other hand holds the toy: centre of mass and orientation (solver-side springs, see SoftBody).
    this.body.setAnchorHere();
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
    this.made = this.body.snapshot();
    this.frags.clear();
    this.frags.stick = this.filler.stick;
    this.frags.exposedNode = (n) => this.exposedNode(n);
    this.buildInclusions();
    for (const c of this.contactors) c.active = false;
    for (const g of this.grabs) g.active = false;
    this.time = 0; this.frame = 0; this.prevDeform = 0;
    this.skin();
    for (const L of this.layers) L.shell.calibrate(this.body, this.vis, this.visN);
    this.writeShell();
    this.refreshStats();
  }

  /** Shell layers from the recipe (innermost first), or one uncoated ghost layer for a toy without a shell. */
  private buildLayers(): void {
    const r = this.recipe, A = this.asset;
    const list = r.shells.length ? r.shells : [defaultShell('sugar')];
    this.layers = list.map((s, i) => {
      const mat = resolveShell(s.type, s.sliders);
      const la = layerAsset(A, i);
      return new ShellLayerState(i, s, mat, new Shell(la, mat, i), la, r.shells.length > 0);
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
          if (q >= 0 && !below.shell.broken[q]) below.shell.conc[q] = Math.min(1.5, below.shell.conc[q] + 0.35);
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
      nf[i] = o >= 0 ? this.layers[o].mat.friction : Math.min(1.2, mats[nm[i]].friction * 1.2);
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
      const L = this.layers[i], mat = resolveShell(recipe.shells[i].type, recipe.shells[i].sliders);
      (L as { mat: ResolvedShell }).mat = mat;
      L.shell.mat = mat;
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
      return;
    }
    const K = b.skinK, Bk = b.bendK, ne = b.skinW.length;
    for (let e = 0; e < ne; e++) {
      let w = 0, bw = 0;
      for (const L of layers) { w += (L.k / K) * L.shell.skinW[e]; bw += (L.b / Bk) * L.shell.bendW[e]; }
      b.skinW[e] = w; b.bendW[e] = bw;
    }
    const nr = b.nodeRigid;
    for (let i = 0; i < b.n; i++) {
      let r = 0;
      for (const L of layers) { const t = L.asset.tileOfNode[i]; if (t >= 0 && L.shell.coated[t]) r = Math.max(r, L.rigid); }
      nr[i] = r;
    }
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
    if (!L.real || !s.strokes.length) return;
    const amount = new Float32Array(sh.tileCount);
    for (const k of s.strokes) {
      const c = hexRGB(k.color);
      for (let t = 0; t < sh.tileCount; t++) {
        const d = Math.hypot(T.centroid[t * 3] - k.x, T.centroid[t * 3 + 1] - k.y, T.centroid[t * 3 + 2] - k.z);
        if (d > k.r) continue;
        const f = (1 - d / k.r) * k.amount;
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
      // Extra coats thicken the shell locally (uneven thickness is real: it changes strength and stiffness).
      if (amount[t] > 0) sh.thick[t] = Math.min(2.2, 0.6 + amount[t] * 0.55);
    }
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
    this.fluid.reset();
    this.body.restore(this.made);
    for (const L of this.layers) { L.shell.reset(); L.shell.skinDirty = true; }
    this.updateSkin(true);
    this.updateMatFriction();
    this.frags.clear();
    this.inc.popped.fill(0);
    for (const c of this.contactors) c.active = false;
    for (const g of this.grabs) g.active = false;
    this.prevDeform = 0;
    this.keepSurf();
    this.skin();
    this.writeShell();
    this.refreshStats();
  }
  private made!: Float64Array;

  /** Stats describe the current toy also right after a load or reset, not the state before it (lab readings). */
  private refreshStats(): void {
    this.stats.deformation = this.body.deformation();
    this.stats.volumeRatio = this.body.volume() / this.body.restVolume;
    this.bus.cont.volumeRatio = this.stats.volumeRatio;
  }

  /** Visual skinning: physics nodes -> high-res surface positions and normals. */
  private skin(): void {
    applyEmbedding(this.asset.visEmbed, this.body.tets, this.body.x, this.vis);
    computeNormals(this.vis, this.asset.surface.indices, this.visN);
  }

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
    for (const g of this.grabs) if (g.active) pressing = true;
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
        const d = Math.hypot(x[i * 3] - c.cx, x[i * 3 + 1] - c.cy, x[i * 3 + 2] - c.cz);
        if (d >= c.radius * 1.3) continue;
        // Rubbing works on the outermost attached layer there (layer 0's tile on bare spots, where rub does nothing).
        const L = this.layers[Math.max(0, this.outerAt(i))];
        L.shell.rub(L.asset.tileOfNode[i], Math.min(2, c.slip * 0.25));
      }
    }
  }

  private spawnFragment(d: DetachRequest, layer: number): void {
    const L = this.layers[layer], T = L.asset.tiles;
    const copies: number[] = [];
    let area = 0;
    for (const t of d.tiles) { for (let k = T.vertStart[t]; k < T.vertStart[t + 1]; k++) copies.push(k); area += T.area[t]; }
    const kick = 0.25 + d.energy * 1.0;
    const f = this.frags.create(d.tiles, copies, L.top, L.bot, L.N, d.vx, d.vy, d.vz, kick, 1.4, L.mat.thickness, area, layer);
    const p = f.pos;
    if (d.peel) this.bus.emit('ShellPeel', p[0], p[1], p[2], Math.min(1, 0.3 + d.energy), Math.sqrt(area), 0, 2, layer);
    if (d.tiles.length >= 3 || d.energy > 0.5) this.bus.emit('ShellBreak', p[0], p[1], p[2], Math.min(1, 0.35 + d.tiles.length * 0.06 + d.energy * 0.4), Math.sqrt(area), 0, 2, layer);
    if (L.mat.powder > 0) this.bus.emit('Powder', p[0], p[1], p[2], Math.min(1, L.mat.powder * (0.3 + d.energy)), Math.sqrt(area), 0, 2, layer);
  }

  /** Writes per-copy shell vertex positions for every attached tile of every layer. */
  private writeShell(): void {
    const V = this.vis, N = this.visN;
    const R0 = this.asset.surface.positions, N0 = this.asset.surface.normals;
    for (const L of this.layers) {
      const sh = L.shell, T = L.asset.tiles;
      const top = L.top, bot = L.bot, nrm = L.N;
      const th = L.mat.thickness;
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
            if (t >= 0 && D.shell.coated[t] && D.shell.attached[t]) o += D.mat.thickness * D.shell.thick[t];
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
        const tt = th * sh.thick[t];
        const Rf = sh.fitR, o9 = t * 9, cx = sh.fitC[t * 3], cy = sh.fitC[t * 3 + 1], cz = sh.fitC[t * 3 + 2];
        const rx = sh.restC[t * 3], ry = sh.restC[t * 3 + 1], rz = sh.restC[t * 3 + 2];
        for (let k = s; k < e; k++) {
          const v = T.verts[k] * 3, o = k * 3;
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
      const o = sn[k] * 3, ux = x[o] - c.cx, uy = x[o + 1] - c.cy, uz = x[o + 2] - c.cz, d = Math.hypot(ux, uy, uz);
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
    for (const g of this.grabs) if (g.active) pressure = Math.max(pressure, 0.5);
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
      if (t >= 0 && L.shell.coated[t] && L.shell.attached[t]) d += L.mat.thickness;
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
      const d = Math.hypot(x[i * 3] - c.cx, x[i * 3 + 1] - c.cy, x[i * 3 + 2] - c.cz);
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
    const x = this.body.x, n = this.body.n;
    let cx = 0, cy = 0, cz = 0;
    for (let i = 0; i < n; i++) { cx += x[i * 3]; cy += x[i * 3 + 1]; cz += x[i * 3 + 2]; }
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
