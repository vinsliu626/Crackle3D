// Draws one shell layer: its outer face, inner face and the fracture walls that show its thickness. Every layer has
// its own tile network (see geometry/build.ts), so layers crack along different lines and each one is drawn from its
// own simulation buffers (LayerView). Reads them; never writes them.
import * as THREE from 'three';
import type { LayerView, ToyState } from '../physics/toystate';
import { getMold } from '../geometry/molds';
import { applySSS } from './sss';
import { shellPattern, lin, RGB } from './patterns';

export class ShellLayerView {
  readonly meshes: THREE.Mesh[] = [];
  top!: THREE.Mesh; bot!: THREE.Mesh; walls!: THREE.Mesh;
  private wallMat!: THREE.MeshPhysicalMaterial;
  private copyColor!: Float32Array; private baseCopyColor!: Float32Array;
  /** Owning tile of each shell vertex copy. */
  copyTile!: Int32Array;
  // Wall edges: copy A, copy B, owning tile, bond (or -1), and visibility state.
  private wA!: Int32Array; private wB!: Int32Array; private wTile!: Int32Array; private wBond!: Int32Array; private wOn!: Uint8Array;
  private wallPos!: Float32Array; private wallN!: Float32Array;
  private tileDamage!: Float32Array;
  private frame = 0;

  constructor(private readonly w: ToyState, readonly L: LayerView, outermost: boolean) {
    this.build(outermost);
  }

  private build(outermost: boolean): void {
    const w = this.w, L = this.L, A = L.asset, T = A.tiles, sh = L.shell, r = w.recipe;
    const nv = A.surface.positions.length / 3;
    const cc = sh.copyCount;
    // (tile, visual vertex) -> copy
    const copyOf = new Map<number, number>();
    this.copyTile = new Int32Array(cc);
    for (let t = 0; t < T.count; t++) for (let k = T.vertStart[t]; k < T.vertStart[t + 1]; k++) { copyOf.set(t * nv + T.verts[k], k); this.copyTile[k] = t; }
    const I = A.surface.indices;
    const idx: number[] = [];
    for (let t = 0; t < T.count; t++) for (let k = T.triStart[t]; k < T.triStart[t + 1]; k++) {
      const tri = T.tris[k];
      for (let j = 0; j < 3; j++) idx.push(copyOf.get(t * nv + I[tri * 3 + j])!);
    }
    // Colours: painted tile colour through the pattern (outermost layer: the mold's pattern), sampled per vertex so
    // stripes and grooves run continuously across tile borders (they only show as edges once the shell actually
    // cracks), then a faint per-tile variation.
    const mold = getMold(r.mold);
    const pattern = outermost ? (r.decor.pattern !== 'none' ? r.decor.pattern : r.mold === 'custom' ? 'none' : mold.pattern) : 'none';
    const SP = A.surface.positions, SN = A.surface.normals;
    this.copyColor = new Float32Array(cc * 3);
    this.baseCopyColor = new Float32Array(cc * 3);
    for (let t = 0; t < T.count; t++) {
      const base: RGB = [sh.color[t * 3], sh.color[t * 3 + 1], sh.color[t * 3 + 2]];
      const h = ((t * 2654435761) >>> 0) / 4294967296;
      const v = 0.985 + h * 0.03;
      for (let k = T.vertStart[t]; k < T.vertStart[t + 1]; k++) {
        const vi = T.verts[k];
        const c = lin(shellPattern(pattern, SP.subarray(vi * 3, vi * 3 + 3), SN.subarray(vi * 3, vi * 3 + 3), base, A.bounds, h));
        for (let j = 0; j < 3; j++) this.baseCopyColor[k * 3 + j] = c[j] * v;
      }
    }
    this.copyColor.set(this.baseCopyColor);
    const sb = L.mat.base;
    const sm = new THREE.MeshPhysicalMaterial({ vertexColors: true, roughness: L.mat.roughness, clearcoat: L.mat.clearcoat, clearcoatRoughness: 0.06, ior: 1.5, specularIntensity: 0.9 });
    // Candy glass (caramel, wax, ice, crystal) is see-through, more so when thin: what is below shows through.
    const thick = r.shells[L.index]?.sliders.thickness ?? 0.5;
    const see = Math.min(0.5, Math.max(0, (L.mat.translucency - 0.25) * 1.3)) * (1 - 0.45 * thick);
    if (see > 0.01) { sm.transparent = true; sm.opacity = 1 - see; }
    applySSS(sm, { amount: 0.15 + sb.translucency * 0.6, tint: new THREE.Color(1, 0.86, 0.8), wrap: 0.25, squash: 0 }, false);

    const colorAttr = new THREE.BufferAttribute(this.copyColor, 3).setUsage(THREE.DynamicDrawUsage);
    const index = new THREE.BufferAttribute(new Uint32Array(idx), 1);
    const gt = new THREE.BufferGeometry();
    gt.setAttribute('position', new THREE.BufferAttribute(L.top, 3).setUsage(THREE.DynamicDrawUsage));
    gt.setAttribute('normal', new THREE.BufferAttribute(L.N, 3).setUsage(THREE.DynamicDrawUsage));
    gt.setAttribute('color', colorAttr);
    gt.setIndex(index);
    this.top = new THREE.Mesh(gt, sm);
    const gb = new THREE.BufferGeometry();
    gb.setAttribute('position', new THREE.BufferAttribute(L.bot, 3).setUsage(THREE.DynamicDrawUsage));
    gb.setAttribute('normal', gt.getAttribute('normal'));
    gb.setAttribute('color', colorAttr);
    gb.setIndex(index);
    const bm = sm.clone();
    bm.transparent = false; bm.opacity = 1;
    bm.side = THREE.BackSide; bm.clearcoat = 0; bm.roughness = Math.min(1, L.mat.roughness + 0.3);
    applySSS(bm, { amount: 0.2, tint: new THREE.Color(1, 0.9, 0.85), wrap: 0.3, squash: 0 }, false);
    this.bot = new THREE.Mesh(gb, bm);
    // Fracture walls along every tile border; collapsed until the border actually opens.
    const ne = T.edgeStart[T.count];
    this.wA = new Int32Array(ne); this.wB = new Int32Array(ne); this.wTile = new Int32Array(ne); this.wBond = new Int32Array(ne); this.wOn = new Uint8Array(ne);
    for (let t = 0; t < T.count; t++) for (let e = T.edgeStart[t]; e < T.edgeStart[t + 1]; e++) {
      this.wA[e] = copyOf.get(t * nv + T.edgeA[e])!; this.wB[e] = copyOf.get(t * nv + T.edgeB[e])!; this.wTile[e] = t; this.wBond[e] = T.edgeBond[e];
    }
    this.wallPos = new Float32Array(ne * 4 * 3);
    this.wallN = new Float32Array(ne * 4 * 3);
    const wallCol = new Float32Array(ne * 4 * 3);
    const widx = new Uint32Array(ne * 6);
    for (let e = 0; e < ne; e++) {
      const t = this.wTile[e], k = T.vertStart[t];
      // Freshly broken sugar glass is paler than its surface (micro-fractures scatter light).
      for (let q = 0; q < 4; q++) for (let j = 0; j < 3; j++) wallCol[(e * 4 + q) * 3 + j] = Math.min(1, this.baseCopyColor[k * 3 + j] * 0.75 + 0.3);
      const o = e * 4;
      widx.set([o, o + 1, o + 2, o, o + 2, o + 3], e * 6);
    }
    const gw = new THREE.BufferGeometry();
    gw.setAttribute('position', new THREE.BufferAttribute(this.wallPos, 3).setUsage(THREE.DynamicDrawUsage));
    gw.setAttribute('normal', new THREE.BufferAttribute(this.wallN, 3).setUsage(THREE.DynamicDrawUsage));
    gw.setAttribute('color', new THREE.BufferAttribute(wallCol, 3));
    gw.setIndex(new THREE.BufferAttribute(widx, 1));
    this.wallMat = new THREE.MeshPhysicalMaterial({ vertexColors: true, roughness: 0.45, clearcoat: 0.3, side: THREE.DoubleSide });
    applySSS(this.wallMat, { amount: 0.5, tint: new THREE.Color(1, 0.95, 0.9), wrap: 0.5, squash: 0 }, false);
    this.walls = new THREE.Mesh(gw, this.wallMat);
    this.tileDamage = new Float32Array(T.count);
    for (const m of [this.top, this.bot, this.walls]) {
      m.castShadow = true; m.receiveShadow = true; m.frustumCulled = false; m.renderOrder = 3 + L.index * 0.1;
      m.visible = L.real;
      this.meshes.push(m);
    }
  }

  update(): void {
    if (!this.L.real) return;
    this.frame++;
    this.top.geometry.getAttribute('position').needsUpdate = true;
    this.top.geometry.getAttribute('normal').needsUpdate = true;
    this.bot.geometry.getAttribute('position').needsUpdate = true;
    this.updateWalls();
    if (this.frame % 3 === 0) this.updateDamageTint();
  }

  private updateWalls(): void {
    const L = this.L, sh = L.shell, bonds = L.asset.tiles.bonds;
    const top = L.top, bot = L.bot, N = L.N;
    const P = this.wallPos, WN = this.wallN;
    const ne = this.wA.length;
    let dirty = false;
    for (let e = 0; e < ne; e++) {
      const t = this.wTile[e];
      let on = sh.coated[t] === 1;
      if (on) {
        const b = this.wBond[e];
        if (b >= 0) {
          const other = bonds.a[b] === t ? bonds.b[b] : bonds.a[b];
          on = sh.broken[b] === 1 || !sh.coated[other] || sh.attached[t] !== sh.attached[other];
        }
      }
      const o = e * 12;
      if (!on) {
        if (this.wOn[e]) { P.fill(0, o, o + 12); this.wOn[e] = 0; dirty = true; }
        continue;
      }
      this.wOn[e] = 1; dirty = true;
      const a = this.wA[e] * 3, b = this.wB[e] * 3;
      // quad: top a, top b, bottom b, bottom a
      P[o] = top[a]; P[o + 1] = top[a + 1]; P[o + 2] = top[a + 2];
      P[o + 3] = top[b]; P[o + 4] = top[b + 1]; P[o + 5] = top[b + 2];
      P[o + 6] = bot[b]; P[o + 7] = bot[b + 1]; P[o + 8] = bot[b + 2];
      P[o + 9] = bot[a]; P[o + 10] = bot[a + 1]; P[o + 11] = bot[a + 2];
      // Outward wall normal: edge direction x shell normal.
      const ex = top[b] - top[a], ey = top[b + 1] - top[a + 1], ez = top[b + 2] - top[a + 2];
      const nx = (N[a] + N[b]), ny = (N[a + 1] + N[b + 1]), nz = (N[a + 2] + N[b + 2]);
      let wx = ey * nz - ez * ny, wy = ez * nx - ex * nz, wz = ex * ny - ey * nx;
      const l = Math.hypot(wx, wy, wz) || 1; wx /= l; wy /= l; wz /= l;
      for (let q = 0; q < 4; q++) { WN[o + q * 3] = wx; WN[o + q * 3 + 1] = wy; WN[o + q * 3 + 2] = wz; }
    }
    if (dirty) {
      this.walls.geometry.getAttribute('position').needsUpdate = true;
      this.walls.geometry.getAttribute('normal').needsUpdate = true;
    }
  }

  /** Stress whitening: bonds accumulating damage turn the shell pale before they snap. */
  private updateDamageTint(): void {
    const L = this.L, sh = L.shell, T = L.asset.tiles, td = this.tileDamage;
    let changed = false;
    for (let t = 0; t < T.count; t++) {
      let d = 0;
      for (let e = T.edgeStart[t]; e < T.edgeStart[t + 1]; e++) {
        const b = T.edgeBond[e];
        if (b >= 0) d = Math.max(d, sh.broken[b] ? 0.55 : sh.damage[b]);
      }
      d = Math.min(1, d);
      if (Math.abs(d - td[t]) < 0.02) continue;
      td[t] = d; changed = true;
      const k = d * this.L.mat.base.whiten;
      for (let c = T.vertStart[t]; c < T.vertStart[t + 1]; c++) for (let j = 0; j < 3; j++) this.copyColor[c * 3 + j] = this.baseCopyColor[c * 3 + j] * (1 - k) + k;
    }
    if (changed) this.top.geometry.getAttribute('color').needsUpdate = true;
  }
}
