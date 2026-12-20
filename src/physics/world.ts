// One squishy on the table: soft filler + brittle shell + loose fragments + embedded inclusions.
// Fixed-step simulation, decoupled from rendering (see game/loop.ts).
import type { BodyAsset } from '../geometry/build';
import { applyEmbedding, embedPoints, Embedding, TetLocator } from '../geometry/embed';
import { computeNormals } from '../geometry/surface';
import { rng } from '../geometry/sdf';
import { SoftBody, Contactor, Grab } from './softbody';
import { Shell, DetachRequest } from './shell';
import { FragmentSystem } from './fragments';
import { EventBus } from './events';
import { resolveFiller, resolveShell, ResolvedFiller, ResolvedShell } from './materials';
import type { Recipe } from '../game/recipe';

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

export class World {
  readonly asset: BodyAsset;
  recipe!: Recipe;
  body!: SoftBody;
  shell!: Shell;
  readonly frags = new FragmentSystem();
  readonly bus = new EventBus();
  filler!: ResolvedFiller;
  shellMat!: ResolvedShell;
  hasShell = true;
  readonly vis: Float32Array;
  readonly visN: Float32Array;
  shellTop!: Float32Array; shellBot!: Float32Array; shellN!: Float32Array;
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

  setQuality(q: Quality): void {
    this.quality = q;
    this.substeps = SUBSTEPS[q];
    this.frags.maxActive = MAX_FRAGMENTS[q];
  }

  /** (Re)builds all simulation state for a recipe. */
  load(recipe: Recipe): void {
    this.recipe = recipe;
    this.filler = resolveFiller(recipe.filler.type, recipe.filler.sliders, recipe.decor.beads);
    this.shellMat = resolveShell(recipe.shell.type, recipe.shell.sliders);
    this.hasShell = recipe.shell.coverage !== 'none';
    this.body = new SoftBody(this.asset.tet, this.filler);
    this.body.contactors = this.contactors;
    this.body.grabs = this.grabs;
    // The other hand holds the toy: centre of mass and orientation (solver-side springs, see SoftBody).
    this.body.setAnchorHere();
    this.body.anchor.on = this.body.orient.on = this.holding;
    this.shell = new Shell(this.asset, this.shellMat);
    this.applyCoating();
    this.shell.reset();
    const cc = this.shell.copyCount;
    this.shellTop = new Float32Array(cc * 3); this.shellBot = new Float32Array(cc * 3); this.shellN = new Float32Array(cc * 3);
    let cx = 0, cy = 0, cz = 0;
    const x = this.body.x;
    for (let i = 0; i < this.body.n; i++) { cx += x[i * 3]; cy += x[i * 3 + 1]; cz += x[i * 3 + 2]; }
    this.restCOM = [cx / this.body.n, cy / this.body.n, cz / this.body.n];
    // The filler settles under its own weight before the coating hardens on it, then the hardened
    // coating and the filler settle together. Fracture is off during both phases, and the shell takes
    // its rest state from the final pose, so a toy at rest reads zero strain.
    this.updateMatFriction();
    this.body.setSkin(0, 0);
    const creep = this.filler.creep;
    this.filler.creep = 0;
    this.settleBody(240);
    this.body.restore(this.body.snapshot());
    this.body.captureSkinRest();
    this.setSkinStiffness();
    if (this.hasShell) { this.shell.updateSkin(this.body); this.settleBody(180); }
    this.filler.creep = creep;
    this.body.v.fill(0);
    this.body.captureMade();
    this.made = this.body.snapshot();
    this.frags.clear();
    this.frags.stick = this.filler.stick;
    this.frags.exposedNode = (n) => {
      const t = this.asset.tileOfNode[n];
      return t < 0 || !this.hasShell || !this.shell.coated[t] || !this.shell.attached[t];
    };
    this.buildInclusions();
    for (const c of this.contactors) c.active = false;
    for (const g of this.grabs) g.active = false;
    this.time = 0; this.frame = 0; this.prevDeform = 0;
    this.skin();
    this.shell.calibrate(this.body, this.vis, this.visN);
    this.writeShell();
  }

  /** Mat friction per surface node: smooth shell where it is coated and attached, tacky filler elsewhere. */
  private updateMatFriction(): void {
    const nf = this.body.nodeFriction, tile = this.asset.tileOfNode, sh = this.shell;
    const fill = Math.min(1.2, this.filler.friction * 1.2), shell = this.shellMat.friction;
    for (let i = 0; i < nf.length; i++) {
      const t = tile[i];
      nf[i] = this.hasShell && t >= 0 && sh.coated[t] && sh.attached[t] ? shell : fill;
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

  /** Live material change (lab): keeps the current deformation and fracture state. */
  updateMaterials(recipe: Recipe): void {
    this.recipe = recipe;
    this.filler = resolveFiller(recipe.filler.type, recipe.filler.sliders, recipe.decor.beads);
    this.shellMat = resolveShell(recipe.shell.type, recipe.shell.sliders);
    this.body.setMaterial(this.filler);
    this.shell.mat = this.shellMat;
    this.frags.stick = this.filler.stick;
    this.setSkinStiffness();
  }

  private setSkinStiffness(): void {
    if (!this.hasShell) { this.body.setSkin(0, 0); return; }
    const m = this.shellMat;
    // Membrane stiffness E*t; bending scales with t^3 relative to the edge length squared.
    const L = this.asset.tet.spacing;
    const Et = m.E * m.thickness;
    // Rigidity of the coating plates: hard thick sugar is close to rigid, thin soft wax gives.
    const rigid = Math.min(0.92, (Et / (Et + 8000)) * SKIN_SCALE.rigid);
    this.body.setSkin(Et * SKIN_SCALE.stretch, (m.E * m.thickness ** 3) / (L * L) * SKIN_SCALE.bend, rigid);
  }

  private applyCoating(): void {
    const sh = this.shell, r = this.recipe, T = this.asset.tiles;
    const base = hexRGB(r.shell.color);
    sh.coated.fill(this.hasShell && r.shell.coverage === 'full' ? 1 : 0);
    sh.thick.fill(1);
    for (let t = 0; t < sh.tileCount; t++) { sh.color[t * 3] = base[0]; sh.color[t * 3 + 1] = base[1]; sh.color[t * 3 + 2] = base[2]; }
    if (!this.hasShell || !r.shell.strokes.length) return;
    const amount = new Float32Array(sh.tileCount);
    for (const s of r.shell.strokes) {
      const c = hexRGB(s.color);
      for (let t = 0; t < sh.tileCount; t++) {
        const d = Math.hypot(T.centroid[t * 3] - s.x, T.centroid[t * 3 + 1] - s.y, T.centroid[t * 3 + 2] - s.z);
        if (d > s.r) continue;
        const f = (1 - d / s.r) * s.amount;
        amount[t] += f;
        const k = Math.min(1, f * 1.2);
        sh.color[t * 3] += (c[0] - sh.color[t * 3]) * k;
        sh.color[t * 3 + 1] += (c[1] - sh.color[t * 3 + 1]) * k;
        sh.color[t * 3 + 2] += (c[2] - sh.color[t * 3 + 2]) * k;
      }
    }
    for (let t = 0; t < sh.tileCount; t++) {
      if (r.shell.coverage === 'painted') sh.coated[t] = amount[t] > 0.15 ? 1 : 0;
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
    const inside = (p: number[]) => {
      if (loc.locate(p[0], p[1], p[2], wtmp, 0) < 0) return false;
      for (let k = 0; k < 4; k++) if (wtmp[k] < -0.02) return false;
      return true;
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
    sample(1, Math.round(d.beads * 160 + (r.filler.type === 'beads' ? 140 : 0)), 0.04 * ps, hexRGB(r.filler.color2));
    sample(2, Math.round(d.glitter * 260), 0.022, [1, 0.95, 0.8]);
    sample(3, Math.round(d.stars * 40), 0.07, [1, 0.86, 0.3]);
    sample(4, Math.round(d.chips * 60), 0.06, hexRGB(r.filler.color2));
    sample(5, Math.round(d.fruit * 10), 0.17, [1, 0.42, 0.42], 0.3);
    for (const p of d.placed) {
      const kind = { glitter: 2, star: 3, bead: 1, chip: 4, fruit: 5, heart: 6, pearl: 7 }[p.kind] ?? 2;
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
    this.body.restore(this.made);
    this.shell.reset();
    this.shell.skinDirty = true;
    this.shell.updateSkin(this.body);
    this.updateMatFriction();
    this.frags.clear();
    this.inc.popped.fill(0);
    for (const c of this.contactors) c.active = false;
    for (const g of this.grabs) g.active = false;
    this.prevDeform = 0;
    this.skin();
    this.writeShell();
  }
  private made!: Float64Array;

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
      this.shell.update(body, this.vis, this.visN, dt, Math.max(speed, this.compressionRate(dt)), pressing, this.bus, this.detachList);
      if (this.shell.skinDirty) { this.shell.updateSkin(body); this.updateMatFriction(); }
    }
    this.writeShell();
    for (const d of this.detachList) this.spawnFragment(d);
    const t2 = performance.now();
    this.frags.step(dt, body, this.contactors, this.bus, this.time);
    this.frags.write(this.shellTop, this.shellBot, this.shellN);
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

  /** Fingers rubbing across loose pieces peel them. */
  private rubShell(): void {
    const A = this.asset, sh = this.shell, x = this.body.x;
    for (const c of this.contactors) {
      if (!c.active || !c.touching || c.slip < 0.3) continue;
      const sn = this.body.surfNodes;
      for (let k = 0; k < sn.length; k++) {
        const i = sn[k];
        const d = Math.hypot(x[i * 3] - c.cx, x[i * 3 + 1] - c.cy, x[i * 3 + 2] - c.cz);
        if (d < c.radius * 1.3) sh.rub(A.tileOfNode[i], Math.min(2, c.slip * 0.25));
      }
    }
  }

  private spawnFragment(d: DetachRequest): void {
    const T = this.asset.tiles;
    const copies: number[] = [];
    let area = 0;
    for (const t of d.tiles) { for (let k = T.vertStart[t]; k < T.vertStart[t + 1]; k++) copies.push(k); area += T.area[t]; }
    const kick = 0.25 + d.energy * 1.0;
    const f = this.frags.create(d.tiles, copies, this.shellTop, this.shellBot, this.shellN, d.vx, d.vy, d.vz, kick, 1.4, this.shellMat.thickness, area);
    const p = f.pos;
    if (d.peel) this.bus.emit('ShellPeel', p[0], p[1], p[2], Math.min(1, 0.3 + d.energy), Math.sqrt(area), 0, 2);
    if (d.tiles.length >= 3 || d.energy > 0.5) this.bus.emit('ShellBreak', p[0], p[1], p[2], Math.min(1, 0.35 + d.tiles.length * 0.06 + d.energy * 0.4), Math.sqrt(area), 0, 2);
  }

  /** Writes per-copy shell vertex positions for every attached tile. */
  private writeShell(): void {
    const sh = this.shell, T = this.asset.tiles, V = this.vis, N = this.visN;
    const R0 = this.asset.surface.positions, N0 = this.asset.surface.normals;
    const top = this.shellTop, bot = this.shellBot, nrm = this.shellN;
    const th = this.shellMat.thickness;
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
        top[o] = px + nx * tt; top[o + 1] = py + ny * tt; top[o + 2] = pz + nz * tt;
        bot[o] = px + nx * 0.002; bot[o + 1] = py + ny * 0.002; bot[o + 2] = pz + nz * 0.002;
        nrm[o] = nx; nrm[o + 1] = ny; nrm[o + 2] = nz;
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

  private continuous(dt: number): void {
    const cs = this.bus.cont, body = this.body;
    let pressure = 0, force = 0, area = 0, slide = 0, shellContact = 0, pan = 0, n = 0;
    for (let i = 0; i < this.contactors.length; i++) {
      const c = this.contactors[i];
      const touching = c.active && c.touching;
      if (touching && !this.wasTouching[i]) {
        const sp = Math.hypot(c.ex - c.sx, c.ey - c.sy, c.ez - c.sz) / dt;
        this.bus.emit('Contact', c.cx, c.cy, c.cz, Math.min(1, 0.25 + sp * 0.2), c.radius, sp, this.shellNear(c) > 0.5 ? 2 : 0);
      }
      this.wasTouching[i] = touching;
      if (!touching) continue;
      const f = Math.hypot(c.fx, c.fy, c.fz) / (body.totalMass * 40);
      force = Math.max(force, f);
      area = Math.max(area, Math.min(1, c.area / 6));
      slide = Math.max(slide, c.slip);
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
    cs.exposure = this.hasShell ? 1 - this.shell.intactFraction() : 1;
    const vol = body.volume();
    cs.volumeRatio = vol / body.restVolume;
    cs.strain = deform;
    this.stats.deformation = deform;
    this.stats.volumeRatio = cs.volumeRatio;
    if (cs.rebound > 0.02) {
      this.reboundTimer -= dt;
      if (this.reboundTimer <= 0) {
        this.reboundTimer = 0.18;
        this.bus.emit('Rebound', this.restCOM[0], this.restCOM[1], this.restCOM[2], Math.min(1, cs.rebound * 8), deform, cs.rebound, 0);
      }
    }
    if (cs.slide > 0.4 && area > 0) this.bus.totals.Friction++;
    if (cs.compression > 0.05 && n > 0) this.bus.totals.Compression++;
    if (cs.stretch > 0.05) this.bus.totals.Stretch++;
  }

  /** Fraction of shell still attached near a contactor. */
  shellNear(c: Contactor): number {
    if (!this.hasShell) return 0;
    const A = this.asset, x = this.body.x, sh = this.shell, sn = this.body.surfNodes;
    let tot = 0, on = 0;
    for (let k = 0; k < sn.length; k += 2) {
      const i = sn[k];
      const d = Math.hypot(x[i * 3] - c.cx, x[i * 3 + 1] - c.cy, x[i * 3 + 2] - c.cz);
      if (d > c.radius * 1.4) continue;
      const t = A.tileOfNode[i];
      tot++;
      if (t >= 0 && sh.coated[t] && sh.attached[t]) on++;
    }
    return tot ? on / tot : 0;
  }

  /** Ray against the current visual surface. Returns distance or -1, and writes hit point/normal. */
  raycast(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, out: Float64Array): number {
    const P = this.vis, I = this.asset.surface.indices, N = this.visN;
    let best = Infinity, bt = -1, bu = 0, bv = 0;
    for (let t = 0; t < I.length; t += 3) {
      const a = I[t] * 3, b = I[t + 1] * 3, c = I[t + 2] * 3;
      const e1x = P[b] - P[a], e1y = P[b + 1] - P[a + 1], e1z = P[b + 2] - P[a + 2];
      const e2x = P[c] - P[a], e2y = P[c + 1] - P[a + 1], e2z = P[c + 2] - P[a + 2];
      const px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x;
      const det = e1x * px + e1y * py + e1z * pz;
      if (det < 1e-9) continue; // front faces only
      const inv = 1 / det;
      const sx = ox - P[a], sy = oy - P[a + 1], sz = oz - P[a + 2];
      const u = (sx * px + sy * py + sz * pz) * inv;
      if (u < 0 || u > 1) continue;
      const qx = sy * e1z - sz * e1y, qy = sz * e1x - sx * e1z, qz = sx * e1y - sy * e1x;
      const v = (dx * qx + dy * qy + dz * qz) * inv;
      if (v < 0 || u + v > 1) continue;
      const d = (e2x * qx + e2y * qy + e2z * qz) * inv;
      if (d > 0 && d < best) { best = d; bt = t; bu = u; bv = v; }
    }
    if (bt < 0) return -1;
    out[0] = ox + dx * best; out[1] = oy + dy * best; out[2] = oz + dz * best;
    const a = I[bt] * 3, b = I[bt + 1] * 3, c = I[bt + 2] * 3, w = 1 - bu - bv;
    let nx = N[a] * w + N[b] * bu + N[c] * bv, ny = N[a + 1] * w + N[b + 1] * bu + N[c + 1] * bv, nz = N[a + 2] * w + N[b + 2] * bu + N[c + 2] * bv;
    const l = Math.hypot(nx, ny, nz) || 1;
    nx /= l; ny /= l; nz /= l;
    out[3] = nx; out[4] = ny; out[5] = nz;
    // Rest-space hit (for painting and decorations): barycentric on rest positions.
    const R = this.asset.surface.positions;
    out[6] = R[a] * w + R[b] * bu + R[c] * bv; out[7] = R[a + 1] * w + R[b + 1] * bu + R[c + 1] * bv; out[8] = R[a + 2] * w + R[b + 2] * bu + R[c + 2] * bv;
    out[9] = bt / 3;
    return best;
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

export function hexRGB(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

function hashStr(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
