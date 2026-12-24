// Brittle shell over the soft filler.
// - Tiles are a fixed Voronoi partition; bonds between neighboring tiles carry the shell's continuity.
// - Each frame, bond strain is measured from the real filler deformation: membrane stretch/compression
//   between probe points on both sides plus bending from the change of tile normals.
// - Damage grows with strain beyond 55% of the critical strain; bonds snap past snapRatio. Broken bonds
//   concentrate stress on the bonds that meet them (crack tips), so cracks run through the tile network.
// - Intact shell stiffens the filler surface through skin constraints (two-way coupling); breaking a bond
//   removes the skin edges that cross it, so the filler can bulge through the crack.
// - Small separated pieces become rigid plates riding the filler; their adhesion degrades with the
//   mismatch between the rigid plate and the deforming filler, rub, and overhang, until they peel off.
import type { BodyAsset } from '../geometry/build';
import type { SoftBody } from './softbody';
import { extractRotation, quatToMat } from './softbody';
import { membraneShare, plateShare, shellThickness, type ResolvedShell } from './materials';
import { applySurfaceEmbedding } from '../geometry/embed';
import type { EventBus } from './events';
import { CUT_NODES } from './protocol';

export const PIECE_MAX = 16;
/** Relaxation rate (1/s) of the shell rest state under slow loading, and the strain rate (1/s) above which it fades. */
const SHELL_RELAX = 0.35, SLOW_STRAIN_RATE = 0.004;

export interface DetachRequest { tiles: number[]; vx: number; vy: number; vz: number; energy: number; peel: boolean }

export class Shell {
  readonly asset: BodyAsset;
  /**
   * The layer's main material; tiles painted with another one say so in `tileMat` (index into `mats`, 0 = main).
   * Events about the shell carry layer + 4 x that index as their material.
   */
  mat: ResolvedShell;
  mats: ResolvedShell[];
  readonly tileMat: Uint8Array;
  /** Real thickness of each tile's coat, and its stiffness relative to the main material (membrane, bending). */
  readonly h: Float64Array;
  private stiff: Float64Array; private stiffB: Float64Array;
  /** Fracture values of every bond (from its two tiles; between two materials the weaker one decides). */
  private bCrit: Float64Array; private bComp: Float64Array; private bRate: Float64Array; private bSnap: Float64Array; private bYield: Float64Array; private bMat: Uint8Array;
  /** Per bond, by the coat's thickness there: its share of a stretch, and its bending strain per unit of curvature. */
  private bMem: Float64Array; private bPlate: Float64Array;
  /** How well this layer sticks to the coat below it (1 = as the material does by itself). */
  glue = 1;
  /** Layer index (innermost 0); crack events carry it so audio voices the right material. */
  readonly layer: number;
  /** Distance of this layer's inner face from the filler surface (sum of the coated layers below). */
  bendOffset = 0;
  /** This layer's share of the skin coupling (combined over layers by the world). */
  readonly skinW: Float32Array; readonly bendW: Float32Array;
  /** Set by the world: true where an attached outer layer covers this tile (a covered piece cannot peel). */
  covered: ((tile: number) => boolean) | null = null;
  /** Set by the world: adhesion support under a tile, 0..1 (1 = bonded to an intact inner layer). */
  support: ((tile: number) => number) | null = null;
  /** Called when a bond breaks (stress transfer to the layer below). */
  onBreak: ((bond: number) => void) | null = null;
  readonly tileCount: number;
  readonly bondCount: number;
  coated: Uint8Array; thick: Float32Array; color: Float32Array;
  attached: Uint8Array;
  comp: Int32Array; compSize: Int32Array; compRoot: Int32Array;
  adhesion: Float32Array;
  broken: Uint8Array; damage: Float32Array; strainNow: Float32Array; strainPrev: Float32Array;
  restOffset: Float32Array; conc: Float32Array;
  restDist: Float32Array; restAngle: Float32Array;
  /** Calibrated rest state; the live rest state relaxes within a small band around it. */
  restDist0: Float32Array; restAngle0: Float32Array;
  probes: Float32Array;
  tileN: Float32Array; tileRestN: Float32Array;
  /** Rigid fit per tile: rotation (9), current center (3). */
  fitR: Float32Array; fitC: Float32Array; fitQ: Float64Array;
  restC: Float32Array;
  needsFit: Uint8Array;
  /** Per tile-vertex copy flex weight: 1 follows the filler, 0 rigid. */
  vertFlex: Float32Array;
  vertBonds: Int32Array;
  /** Tile-vertex copies (CSR shared with tiles.verts). */
  readonly copyCount: number;
  skinDirty = true;
  brokenCount = 0;
  detachedCount = 0;
  coatedCount = 0;
  private samples: Uint32Array; private sampleStart: Uint32Array;
  private rubTile: Float32Array;
  private uf: Int32Array;
  private nodeN: Float64Array;

  constructor(asset: BodyAsset, mat: ResolvedShell, layer = 0) {
    this.asset = asset;
    this.mat = mat;
    this.mats = [mat];
    this.layer = layer;
    this.skinW = new Float32Array(asset.tet.surfaceEdges.length / 2);
    this.bendW = new Float32Array(this.skinW.length);
    this.nodeN = new Float64Array(asset.tet.nodes.length + CUT_NODES * 3);
    const T = asset.tiles, B = T.bonds;
    this.tileCount = T.count; this.bondCount = B.count;
    const n = T.count, b = B.count;
    this.tileMat = new Uint8Array(n); this.h = new Float64Array(n); this.stiff = new Float64Array(n); this.stiffB = new Float64Array(n);
    this.bCrit = new Float64Array(b); this.bComp = new Float64Array(b); this.bRate = new Float64Array(b); this.bSnap = new Float64Array(b); this.bYield = new Float64Array(b); this.bMem = new Float64Array(b); this.bPlate = new Float64Array(b);
    this.bMat = new Uint8Array(b);
    this.coated = new Uint8Array(n).fill(1);
    this.thick = new Float32Array(n).fill(1);
    this.color = new Float32Array(n * 3).fill(1);
    this.attached = new Uint8Array(n).fill(1);
    this.comp = new Int32Array(n); this.compSize = new Int32Array(n); this.compRoot = new Int32Array(n);
    this.adhesion = new Float32Array(n);
    this.broken = new Uint8Array(b); this.damage = new Float32Array(b);
    this.strainNow = new Float32Array(b); this.strainPrev = new Float32Array(b);
    this.restOffset = new Float32Array(b); this.conc = new Float32Array(b);
    this.restDist = new Float32Array(b); this.restAngle = new Float32Array(b);
    this.restDist0 = new Float32Array(b); this.restAngle0 = new Float32Array(b);
    this.probes = new Float32Array(b * 6);
    this.tileN = new Float32Array(n * 3); this.tileRestN = new Float32Array(T.normal);
    this.fitR = new Float32Array(n * 9); this.fitC = new Float32Array(n * 3); this.fitQ = new Float64Array(n * 4);
    this.restC = new Float32Array(T.centroid);
    this.needsFit = new Uint8Array(n);
    this.rubTile = new Float32Array(n);
    this.uf = new Int32Array(n);
    this.copyCount = T.vertStart[n];
    this.vertFlex = new Float32Array(this.copyCount).fill(1);
    // Up to two border bonds per vertex copy.
    this.vertBonds = new Int32Array(this.copyCount * 2).fill(-1);
    const P = asset.surface.positions;
    for (let i = 0; i < b; i++) {
      const a = i * 3;
      this.restDist[i] = Math.hypot(B.probeB[a] - B.probeA[a], B.probeB[a + 1] - B.probeA[a + 1], B.probeB[a + 2] - B.probeA[a + 2]) || 1e-3;
      const ta = B.a[i] * 3, tb = B.b[i] * 3;
      const d = T.normal[ta] * T.normal[tb] + T.normal[ta + 1] * T.normal[tb + 1] + T.normal[ta + 2] * T.normal[tb + 2];
      this.restAngle[i] = Math.acos(Math.max(-1, Math.min(1, d)));
    }
    for (let i = 0; i < n * 4; i += 4) this.fitQ[i + 3] = 1;
    // Map tile-vertex copies to the bonds of the border edges they sit on.
    const copyIndex = new Map<number, number>();
    for (let t = 0; t < n; t++) {
      copyIndex.clear();
      for (let k = T.vertStart[t]; k < T.vertStart[t + 1]; k++) copyIndex.set(T.verts[k], k);
      for (let e = T.edgeStart[t]; e < T.edgeStart[t + 1]; e++) {
        const bond = T.edgeBond[e];
        if (bond < 0) continue;
        for (const v of [T.edgeA[e], T.edgeB[e]]) {
          const c = copyIndex.get(v);
          if (c === undefined) continue;
          if (this.vertBonds[c * 2] < 0) this.vertBonds[c * 2] = bond;
          else if (this.vertBonds[c * 2] !== bond && this.vertBonds[c * 2 + 1] < 0) this.vertBonds[c * 2 + 1] = bond;
        }
      }
    }
    // Fit samples: up to 10 evenly spread vertices per tile.
    this.sampleStart = new Uint32Array(n + 1);
    const samples: number[] = [];
    for (let t = 0; t < n; t++) {
      const s = T.vertStart[t], e = T.vertStart[t + 1], cnt = e - s;
      const step = Math.max(1, Math.floor(cnt / 10));
      for (let k = s; k < e; k += step) samples.push(T.verts[k]);
      this.sampleStart[t + 1] = samples.length;
    }
    this.samples = new Uint32Array(samples);
    void P;
    this.setMats([mat]);
    this.recomputeComponents();
    this.coatedCount = n;
  }

  /** Thickness at each surface vertex: the coated tiles that meet there share it, so an uneven coat has no steps. */
  vertH = new Float32Array(0);
  private levelVerts(): void {
    const T = this.asset.tiles, n = this.asset.surface.positions.length / 3;
    if (this.vertH.length !== n) this.vertH = new Float32Array(n);
    const H = this.vertH.fill(0), cnt = new Uint8Array(n);
    for (let t = 0; t < this.tileCount; t++) if (this.coated[t]) for (let k = T.vertStart[t]; k < T.vertStart[t + 1]; k++) { H[T.verts[k]] += this.h[t]; cnt[T.verts[k]]++; }
    for (let v = 0; v < n; v++) if (cnt[v] > 1) H[v] /= cnt[v];
  }

  /** Material of a tile. */
  matOf(t: number): ResolvedShell { return this.mats[this.tileMat[t]]; }

  /** Sets the layer's materials (main first) and derives tile and bond values from `tileMat` and `thick`. */
  setMats(mats: ResolvedShell[]): void {
    this.mats = mats; this.mat = mats[0];
    const M = this.mat, B = this.asset.tiles.bonds;
    for (let t = 0; t < this.tileCount; t++) {
      if (this.tileMat[t] >= mats.length) this.tileMat[t] = 0;
      const m = this.matOf(t), k = m === M ? 1 : (m.E * m.thickness) / (M.E * M.thickness), th = this.thick[t];
      this.h[t] = m.thickness * th;
      this.stiff[t] = m === M ? th : th * k;
      this.stiffB[t] = m === M ? th : th * Math.cbrt((m.E * m.thickness ** 3) / (M.E * M.thickness ** 3));
    }
    for (let i = 0; i < this.bondCount; i++) {
      const a = this.matOf(B.a[i]), b = this.matOf(B.b[i]), w = a.critStrain <= b.critStrain ? a : b;
      this.bMat[i] = w === a ? this.tileMat[B.a[i]] : this.tileMat[B.b[i]];
      this.bCrit[i] = a === b ? a.critStrain : w.critStrain * 0.9;
      const r = (0.5 * (this.h[B.a[i]] + this.h[B.b[i]])) / shellThickness(w.base.defaultThickness);
      // The curved layers beneath an outer coat stretch it; its own usual half thickness bends.
      this.bMem[i] = membraneShare(r); this.bPlate[i] = 0.5 * shellThickness(w.base.defaultThickness) * plateShare(r);
      this.bComp[i] = w.compression; this.bRate[i] = w.damageRate; this.bSnap[i] = w.snapRatio; this.bYield[i] = w.yieldRate;
    }
    this.levelVerts();
    this.skinDirty = true;
  }

  /**
   * Takes the rest baseline from the same measurement path used at runtime (embedded probes and skinned
   * normals), so an undeformed toy reads exactly zero strain.
   */
  calibrate(body: SoftBody, vis: Float32Array, nrm: Float32Array): void {
    void vis; void nrm;
    applySurfaceEmbedding(this.asset.probeSurf, body.x, this.probes);
    this.tileNormals(body);
    const B = this.asset.tiles.bonds, P = this.probes, off = this.bondCount * 3;
    for (let i = 0; i < this.bondCount; i++) {
      const a = i * 3, b = off + i * 3;
      this.restDist[i] = Math.hypot(P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]) || 1e-3;
      const ta = B.a[i] * 3, tb = B.b[i] * 3;
      const d = this.tileN[ta] * this.tileN[tb] + this.tileN[ta + 1] * this.tileN[tb + 1] + this.tileN[ta + 2] * this.tileN[tb + 2];
      this.restAngle[i] = Math.acos(Math.max(-1, Math.min(1, d)));
    }
    this.restDist0.set(this.restDist); this.restAngle0.set(this.restAngle);
  }

  /**
   * Tile normals from the physics surface (area-weighted node normals interpolated at the tile centre),
   * so bending is measured on the coating's own geometry, not on the filler interior.
   */
  private tileNormals(body: SoftBody): void {
    const x = body.x, S = body.surf, nn = this.nodeN, end = body.outerTris * 3;
    nn.fill(0);
    for (let t = 0; t < end; t += 3) {
      const a = S[t] * 3, b = S[t + 1] * 3, c = S[t + 2] * 3;
      const ux = x[b] - x[a], uy = x[b + 1] - x[a + 1], uz = x[b + 2] - x[a + 2];
      const vx = x[c] - x[a], vy = x[c + 1] - x[a + 1], vz = x[c + 2] - x[a + 2];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      for (const o of [a, b, c]) { nn[o] += nx; nn[o + 1] += ny; nn[o + 2] += nz; }
    }
    const E = this.asset.tileSurf, T = E.tri, W = E.w;
    for (let t = 0; t < this.tileCount; t++) {
      let nx = 0, ny = 0, nz = 0;
      for (let k = 0; k < 3; k++) {
        const o = T[t * 3 + k] * 3, w = W[t * 3 + k];
        const l = Math.hypot(nn[o], nn[o + 1], nn[o + 2]) || 1;
        nx += (w * nn[o]) / l; ny += (w * nn[o + 1]) / l; nz += (w * nn[o + 2]) / l;
      }
      const l = Math.hypot(nx, ny, nz) || 1;
      this.tileN[t * 3] = nx / l; this.tileN[t * 3 + 1] = ny / l; this.tileN[t * 3 + 2] = nz / l;
    }
  }

  /** Reset fracture state (keeps coating/colors). */
  reset(): void {
    this.attached.fill(1);
    this.adhesion.fill(0);
    this.damage.fill(0); this.strainNow.fill(0); this.strainPrev.fill(0); this.restOffset.fill(0); this.conc.fill(0);
    if (this.restDist0[0] > 0) { this.restDist.set(this.restDist0); this.restAngle.set(this.restAngle0); }
    this.brokenCount = 0; this.detachedCount = 0;
    for (let i = 0; i < this.bondCount; i++) {
      const B = this.asset.tiles.bonds;
      this.broken[i] = this.coated[B.a[i]] && this.coated[B.b[i]] ? 0 : 1;
    }
    this.vertFlex.fill(1);
    for (let i = 0; i < this.tileCount * 4; i += 4) { this.fitQ[i] = this.fitQ[i + 1] = this.fitQ[i + 2] = 0; this.fitQ[i + 3] = 1; }
    this.recomputeComponents();
    this.coatedCount = 0;
    for (let t = 0; t < this.tileCount; t++) this.coatedCount += this.coated[t];
    this.skinDirty = true;
  }

  /** Recomputes connected shell components over intact bonds among attached, coated tiles. */
  recomputeComponents(): void {
    const n = this.tileCount, uf = this.uf, B = this.asset.tiles.bonds;
    for (let i = 0; i < n; i++) uf[i] = i;
    const find = (x: number) => { while (uf[x] !== x) { uf[x] = uf[uf[x]]; x = uf[x]; } return x; };
    for (let i = 0; i < this.bondCount; i++) {
      if (this.broken[i]) continue;
      const a = B.a[i], b = B.b[i];
      if (!this.attached[a] || !this.attached[b] || !this.coated[a] || !this.coated[b]) continue;
      const ra = find(a), rb = find(b);
      if (ra !== rb) uf[ra] = rb;
    }
    this.compSize.fill(0);
    for (let i = 0; i < n; i++) { const r = find(i); this.comp[i] = r; if (this.attached[i] && this.coated[i]) this.compSize[r]++; }
    for (let i = 0; i < n; i++) this.compRoot[i] = this.comp[i];
  }

  /** Recomputes skin weights on the soft body from coating, attachment and broken bonds. */
  updateSkin(body: SoftBody): void {
    if (!this.skinDirty) return;
    this.skinDirty = false;
    const A = this.asset;
    const ne = this.skinW.length;
    void body;
    for (let e = 0; e < ne; e++) {
      let w = 1, th = 0, tb = 0, cnt = 0;
      for (let k = A.skinTileStart[e]; k < A.skinTileStart[e + 1]; k++) {
        const t = A.skinTiles[k];
        if (!this.coated[t] || !this.attached[t]) { w = 0; break; }
        th += this.stiff[t]; tb += this.stiffB[t]; cnt++;
      }
      if (w > 0) for (let k = A.skinBondStart[e]; k < A.skinBondStart[e + 1]; k++) if (this.broken[A.skinBonds[k]]) { w = 0; break; }
      const tm = cnt ? th / cnt : 1, bm = cnt ? tb / cnt : 1;
      this.skinW[e] = w * tm;
      this.bendW[e] = w * bm * bm * bm;
    }
  }

  /**
   * One frame of fracture. `vis` / `nrm` are the skinned visual positions and normals of this frame.
   * `speed` is a 0..1 loading-rate measure (fast presses snap more readily).
   */
  update(body: SoftBody, vis: Float32Array, nrm: Float32Array, dt: number, speed: number, pressing: boolean, events: EventBus,
    detach: DetachRequest[]): void {
    const A = this.asset, T = A.tiles, B = T.bonds;
    void nrm;
    applySurfaceEmbedding(A.probeSurf, body.x, this.probes);
    this.tileNormals(body);
    const bc = this.bondCount, P = this.probes, off = bc * 3;
    let changed = false;
    let breaksThisFrame = 0;
    for (let i = 0; i < bc; i++) {
      if (this.broken[i]) continue;
      const a = i * 3, b = off + i * 3;
      const d = Math.hypot(P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]);
      const en = ((d - this.restDist[i]) / this.restDist[i]) * this.bMem[i] - this.restOffset[i];
      const ta = B.a[i] * 3, tb = B.b[i] * 3;
      const dot = this.tileN[ta] * this.tileN[tb] + this.tileN[ta + 1] * this.tileN[tb + 1] + this.tileN[ta + 2] * this.tileN[tb + 2];
      const ang = Math.acos(Math.max(-1, Math.min(1, dot)));
      const bend = ((this.bendOffset * this.bMem[i] + this.bPlate[i]) * Math.abs(ang - this.restAngle[i])) / this.restDist[i];
      const eps = Math.max(en, 0) + this.bComp[i] * Math.max(-en, 0) + bend;
      this.strainPrev[i] = this.strainNow[i];
      this.strainNow[i] = eps;
      // Sugar glass is viscoelastic: under very slow loading (settling, a toy at rest) the bond's rest
      // state follows the shape, within a small band; at the strain rates of a press it does not.
      const sr = Math.abs(eps - this.strainPrev[i]) / dt / SLOW_STRAIN_RATE;
      const kr = (SHELL_RELAX * dt) / (1 + sr * sr);
      const rd0 = this.restDist0[i], ra0 = this.restAngle0[i];
      this.restDist[i] = Math.min(rd0 * 1.03, Math.max(rd0 * 0.97, this.restDist[i] + (d - this.restDist[i]) * kr));
      this.restAngle[i] = Math.min(ra0 + 0.06, Math.max(ra0 - 0.06, this.restAngle[i] + (ang - this.restAngle[i]) * kr));
      const crit = this.bCrit[i] * 1.15;
      const ratio = (eps * (1 + 0.4 * this.conc[i])) / crit;
      // Ductile shells (wax) creep under sustained tension before they crack.
      if (this.bYield[i] > 0 && ratio > 0.4 && en > 0) this.restOffset[i] += (en * 0.5) * this.bYield[i] * dt;
      if (ratio > 0.55) {
        const rate = Math.min(1, Math.abs(this.strainNow[i] - this.strainPrev[i]) / (crit * dt * 4 + 1e-9));
        const x = (ratio - 0.55) / 0.45;
        this.damage[i] += x * x * this.bRate[i] * dt * (1 + 1.5 * speed + rate);
      }
      if (ratio > this.bSnap[i] || this.damage[i] >= 1) {
        this.breakBond(i, eps, crit, events);
        changed = true;
        breaksThisFrame++;
        if (breaksThisFrame > 60) break;
      }
    }
    if (changed) { this.recomputeComponents(); this.skinDirty = true; }

    // Rigid fits for tiles that are no longer fully continuous, and adhesion of small pieces.
    this.needsFit.fill(0);
    for (let t = 0; t < this.tileCount; t++) {
      if (!this.coated[t] || !this.attached[t]) continue;
      const root = this.comp[t];
      if (this.compSize[root] <= PIECE_MAX) this.needsFit[t] = 2;
      else {
        for (let e = T.edgeStart[t]; e < T.edgeStart[t + 1]; e++) {
          const bnd = T.edgeBond[e];
          if (bnd >= 0 && this.broken[bnd]) { this.needsFit[t] = 1; break; }
        }
      }
    }
    for (let t = 0; t < this.tileCount; t++) if (this.needsFit[t] === 1) this.fitTiles(t, -1, vis);
    // Pieces: fit once per component (root tile holds the result).
    const done = PIECE_SEEN;
    done.clear();
    let pieceChanged = false;
    for (let t = 0; t < this.tileCount; t++) {
      if (this.needsFit[t] !== 2) continue;
      const root = this.comp[t];
      if (done.has(root)) continue;
      done.add(root);
      const residual = this.fitTiles(root, root, vis);
      // Adhesion stress of the piece.
      let rub = 0, overhang = 0, area = 0;
      for (let u = 0; u < this.tileCount; u++) {
        if (this.comp[u] !== root || !this.attached[u]) continue;
        rub = Math.max(rub, this.rubTile[u]);
        overhang += Math.max(0, -this.tileN[u * 3 + 1]) * T.area[u];
        area += T.area[u];
      }
      const size = this.compSize[root], mat = this.matOf(root), thick = mat.thickness;
      const stress = residual * 14 + rub * 0.9 + (overhang / Math.max(area, 1e-6)) * 0.12 * thick * 30 + (pressing ? 0.05 : 0);
      const sup = this.support ? this.support(root) : 0;
      const grip = sup > 0 ? (1 - sup) * body.mat.stick + sup * (1 - 0.6 * mat.peel) : body.mat.stick;
      const strength = mat.adhesion * (0.55 + 0.1 * Math.sqrt(size)) * (0.6 + 0.8 * grip) * (this.glue === 1 ? 1 : 1 + sup * (this.glue - 1));
      if (this.covered && this.covered(root)) continue;
      if (stress > strength * 0.5) {
        const x = stress / strength - 0.5;
        this.adhesion[root] += x * x * 6 * dt;
      }
      if (this.adhesion[root] >= 1) {
        const tiles: number[] = [];
        for (let u = 0; u < this.tileCount; u++) if (this.comp[u] === root && this.attached[u] && this.coated[u]) tiles.push(u);
        // Average filler velocity under the piece.
        let vx = 0, vy = 0, vz = 0, c = 0;
        for (const u of tiles) {
          for (let k = this.sampleStart[u]; k < this.sampleStart[u + 1]; k += 3) {
            const vi = this.samples[k];
            const tet = A.visEmbed.tet[vi] * 4;
            for (let j = 0; j < 4; j++) {
              const nd = body.tets[tet + j] * 3;
              vx += body.v[nd]; vy += body.v[nd + 1]; vz += body.v[nd + 2]; c++;
            }
          }
        }
        c = c || 1;
        for (const u of tiles) { this.attached[u] = 0; this.detachedCount++; }
        detach.push({ tiles, vx: vx / c, vy: vy / c, vz: vz / c, energy: Math.min(1, residual * 6 + rub * 0.3), peel: rub > 0.25 || residual > 0.05 });
        pieceChanged = true;
      }
    }
    if (pieceChanged) { this.recomputeComponents(); this.skinDirty = true; }
    this.rubTile.fill(0);
    void size0;
  }

  private breakBond(i: number, eps: number, crit: number, events: EventBus): void {
    this.broken[i] = 1;
    this.brokenCount++;
    const B = this.asset.tiles.bonds, mat = this.mats[this.bMat[i]];
    let tip = false;
    for (let k = B.tipStart[i]; k < B.tipStart[i + 1]; k++) {
      const nb = B.tips[k];
      if (this.broken[nb]) tip = true;
      else this.conc[nb] = Math.min(1.5, this.conc[nb] + mat.tipConc);
    }
    // Released elastic energy of the bond ligament, normalized.
    const ligament = B.length[i] * 0.5 * (this.h[B.a[i]] + this.h[B.b[i]]);
    const energy = Math.min(1, (eps / crit) * (eps / crit) * ligament * 18 * (mat.E / 4e5));
    const m = B.mid;
    events.crack(tip ? 'CrackPropagation' : 'CrackStart', m[i * 3], m[i * 3 + 1], m[i * 3 + 2], energy, B.length[i], this.layer + 4 * this.bMat[i]);
    this.onBreak?.(i);
  }

  /**
   * A blade went through: `near` gives a point's signed distance from it (null where it has not been). Tiles across
   * the blade break out of the shell, the brittler the looser; bonds between its two sides are gone. Returns how many
   * tiles it hit.
   */
  slice(near: (x: number, y: number, z: number) => number | null, events: EventBus): number {
    const T = this.asset.tiles, B = T.bonds, R = this.asset.surface.positions, hit = new Uint8Array(this.tileCount), side = new Int8Array(this.tileCount);
    let n = 0;
    for (let t = 0; t < this.tileCount; t++) {
      if (!this.coated[t] || !this.attached[t]) continue;
      let lo = Infinity, hi = -Infinity;
      for (let k = T.vertStart[t]; k < T.vertStart[t + 1]; k++) {
        const v = T.verts[k] * 3, d = near(R[v], R[v + 1], R[v + 2]);
        if (d === null) continue;
        lo = Math.min(lo, d); hi = Math.max(hi, d);
      }
      if (lo === Infinity) continue;
      side[t] = lo + hi < 0 ? -1 : 1;
      if (lo < -0.012 && hi > 0.012) { hit[t] = 1; n++; }
    }
    let changed = false;
    for (let i = 0; i < this.bondCount; i++) {
      if (this.broken[i]) continue;
      const a = B.a[i], b = B.b[i];
      if (!(hit[a] || hit[b] || side[a] * side[b] < 0)) continue;
      this.breakBond(i, this.bCrit[i] * 1.1, this.bCrit[i], events);
      changed = true;
    }
    if (changed) { this.recomputeComponents(); this.skinDirty = true; }
    for (let t = 0; t < this.tileCount; t++) if (hit[t]) this.adhesion[t] = Math.max(this.adhesion[t], 0.35 + 0.5 / Math.max(1, this.matOf(t).snapRatio));
    return n;
  }

  /** Bonds around each tile (made on first use). */
  private bondsOf(t: number): number[] {
    if (!this.tileBonds) {
      const B = this.asset.tiles.bonds;
      this.tileBonds = Array.from({ length: this.tileCount }, () => []);
      for (let i = 0; i < B.count; i++) { this.tileBonds[B.a[i]].push(i); this.tileBonds[B.b[i]].push(i); }
    }
    return this.tileBonds[t];
  }
  private tileBonds: number[][] | null = null;

  /** A needle goes through this tile: it cracks loose from its neighbours. */
  puncture(t: number, events: EventBus): void {
    if (!this.coated[t] || !this.attached[t]) return;
    let any = false;
    for (const b of this.bondsOf(t)) if (!this.broken[b]) { this.breakBond(b, this.bCrit[b] * 1.2, this.bCrit[b], events); any = true; }
    if (any) { this.recomputeComponents(); this.skinDirty = true; }
  }

  /**
   * An edge drags over tile `t` by `amount` (distance x force). A loose or cracked tile is pried off; an intact one is
   * only scratched until its bonds give.
   */
  scrape(t: number, amount: number): void {
    if (!this.coated[t] || !this.attached[t]) return;
    const small = this.compSize[this.comp[t]] <= PIECE_MAX, L = this.bondsOf(t);
    let open = small;
    for (const b of L) if (this.broken[b]) { open = true; break; }
    const hold = 0.4 + this.matOf(t).adhesion;
    if (small) { this.adhesion[this.comp[t]] += (amount * 5) / hold; this.rubTile[t] = Math.max(this.rubTile[t], 0.8); }
    else for (const b of L) this.damage[b] += amount * (open ? 6 : 1.2);
  }

  /** Is tile `t` cracked on some side, or part of a small loose piece? */
  loose(t: number): boolean {
    if (this.compSize[this.comp[t]] <= PIECE_MAX) return true;
    for (const b of this.bondsOf(t)) if (this.broken[b]) return true;
    return false;
  }

  /**
   * Pulls the sheet of shell around tile `t` off: every attached tile within `radius` that still hangs together with it.
   * The bonds around it tear. Returns the tiles (none if an outer layer still covers it).
   */
  pullOff(t: number, radius: number, events: EventBus): number[] {
    if (!this.coated[t] || !this.attached[t] || this.covered?.(this.comp[t])) return [];
    const C = this.asset.tiles.centroid, B = this.asset.tiles.bonds, inP = new Set([t]), out = [t];
    for (let i = 0; i < out.length; i++) for (const b of this.bondsOf(out[i])) {
      if (this.broken[b]) continue;
      const u = B.a[b] === out[i] ? B.b[b] : B.a[b];
      if (inP.has(u) || !this.attached[u] || !this.coated[u]) continue;
      if (Math.hypot(C[u * 3] - C[t * 3], C[u * 3 + 1] - C[t * 3 + 1], C[u * 3 + 2] - C[t * 3 + 2]) > radius) continue;
      inP.add(u); out.push(u);
    }
    for (const q of out) for (const b of this.bondsOf(q)) {
      const u = B.a[b] === q ? B.b[b] : B.a[b];
      if (!this.broken[b] && !inP.has(u)) this.breakBond(b, this.bCrit[b], this.bCrit[b], events);
    }
    for (const q of out) { this.attached[q] = 0; this.detachedCount++; }
    this.recomputeComponents(); this.skinDirty = true;
    return out;
  }

  /** Shape-match a tile (root < 0) or a whole piece (all tiles with comp == root). Returns the RMS residual. */
  private fitTiles(tile: number, root: number, vis: Float32Array): number {
    const R0 = this.asset.surface.positions;
    let cx = 0, cy = 0, cz = 0, rx = 0, ry = 0, rz = 0, n = 0;
    const each = (fn: (v: number) => void) => {
      if (root < 0) { for (let k = this.sampleStart[tile]; k < this.sampleStart[tile + 1]; k++) fn(this.samples[k]); return; }
      for (let u = 0; u < this.tileCount; u++) {
        if (this.comp[u] !== root || !this.attached[u] || !this.coated[u]) continue;
        for (let k = this.sampleStart[u]; k < this.sampleStart[u + 1]; k++) fn(this.samples[k]);
      }
    };
    each((v) => { cx += vis[v * 3]; cy += vis[v * 3 + 1]; cz += vis[v * 3 + 2]; rx += R0[v * 3]; ry += R0[v * 3 + 1]; rz += R0[v * 3 + 2]; n++; });
    if (!n) return 0;
    cx /= n; cy /= n; cz /= n; rx /= n; ry /= n; rz /= n;
    const Am = FIT_A;
    Am.fill(0);
    each((v) => {
      const px = vis[v * 3] - cx, py = vis[v * 3 + 1] - cy, pz = vis[v * 3 + 2] - cz;
      const qx = R0[v * 3] - rx, qy = R0[v * 3 + 1] - ry, qz = R0[v * 3 + 2] - rz;
      Am[0] += px * qx; Am[1] += px * qy; Am[2] += px * qz;
      Am[3] += py * qx; Am[4] += py * qy; Am[5] += py * qz;
      Am[6] += pz * qx; Am[7] += pz * qy; Am[8] += pz * qz;
    });
    const q = this.fitQ, o = tile * 4;
    extractRotation(Am, q, o, 4);
    const R = FIT_R;
    quatToMat(q, o, R);
    let res = 0;
    each((v) => {
      const qx = R0[v * 3] - rx, qy = R0[v * 3 + 1] - ry, qz = R0[v * 3 + 2] - rz;
      const ex = R[0] * qx + R[1] * qy + R[2] * qz + cx - vis[v * 3];
      const ey = R[3] * qx + R[4] * qy + R[5] * qz + cy - vis[v * 3 + 1];
      const ez = R[6] * qx + R[7] * qy + R[8] * qz + cz - vis[v * 3 + 2];
      res += ex * ex + ey * ey + ez * ez;
    });
    const store = (u: number) => {
      for (let k = 0; k < 9; k++) this.fitR[u * 9 + k] = R[k];
      // Store translation so that rigid(v) = R * (rest(v) - restRef) + center.
      this.fitC[u * 3] = cx; this.fitC[u * 3 + 1] = cy; this.fitC[u * 3 + 2] = cz;
      this.restC[u * 3] = rx; this.restC[u * 3 + 1] = ry; this.restC[u * 3 + 2] = rz;
    };
    if (root < 0) store(tile);
    else for (let u = 0; u < this.tileCount; u++) if (this.comp[u] === root && this.attached[u]) store(u);
    return Math.sqrt(res / n);
  }

  /** Records finger rubbing over attached tiles (used for peeling). */
  rub(tile: number, amount: number): void {
    if (tile >= 0 && tile < this.tileCount) this.rubTile[tile] = Math.max(this.rubTile[tile], amount);
  }

  /** Coverage fraction of shell still attached. */
  intactFraction(): number {
    let a = 0, c = 0;
    for (let t = 0; t < this.tileCount; t++) if (this.coated[t]) { c++; if (this.attached[t]) a++; }
    return c ? a / c : 0;
  }
}

const FIT_A = new Float64Array(9);
const FIT_R = new Float64Array(9);
const PIECE_SEEN = new Set<number>();
const size0 = 0;
