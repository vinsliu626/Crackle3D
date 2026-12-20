// Draws one World: the high-density visual filler surface (driven by the tet embedding), the two-layer
// shell (outer face, inner face and the fracture walls that show its thickness), loose fragments,
// inclusions, face, accessories and the virtual fingers. Reads simulation buffers; never writes them.
import * as THREE from 'three';
import type { World } from '../physics/world';
import { hexRGB } from '../physics/world';
import { getMold } from '../geometry/molds';
import { applySSS } from './sss';
import { shellPattern, fillerColor, lin, mix, RGB } from './patterns';
import { GFX } from './stage';

const KIND_COUNT = 8;

export class ToyView {
  readonly group = new THREE.Group();
  private world: World;
  private filler!: THREE.Mesh;

  private squash!: Float32Array;
  private nodeJ!: Float32Array;
  private nodeCount!: Float32Array;
  private top!: THREE.Mesh; private bot!: THREE.Mesh; private walls!: THREE.Mesh;
  private wallMat!: THREE.MeshPhysicalMaterial;
  private copyColor!: Float32Array; private baseCopyColor!: Float32Array;
  private copyTile!: Int32Array;
  // Wall edges: copy A, copy B, owning tile, bond (or -1), and visibility state.
  private wA!: Int32Array; private wB!: Int32Array; private wTile!: Int32Array; private wBond!: Int32Array; private wOn!: Uint8Array;
  private wallPos!: Float32Array; private wallN!: Float32Array;
  private tileDamage!: Float32Array;
  private inc: (THREE.InstancedMesh | null)[] = [];
  private incIdx: Int32Array[] = [];
  private fingers: THREE.Mesh[] = [];
  private pinchMarks: THREE.Mesh[] = [];
  private anchors: { mesh: THREE.Object3D; vert: number; copy: number; lift: number; spin: number }[] = [];
  private frame = 0;
  private fingerGeo: THREE.BufferGeometry | null = null;
  private padGeo: THREE.BufferGeometry | null = null;
  /** Small decals on the shell surface (strawberry seeds, galaxy stars): ride on shell copies. */
  private speck: { mesh: THREE.InstancedMesh; vert: Int32Array; copy: Int32Array; size: number } | null = null;
  private readonly M = new THREE.Matrix4();
  private readonly Q = new THREE.Quaternion();
  private readonly Q2 = new THREE.Quaternion();
  private readonly V = new THREE.Vector3();
  private readonly S = new THREE.Vector3();
  private readonly UP = new THREE.Vector3(0, 0, 1);

  constructor(world: World) {
    this.world = world;
    this.build();
  }

  /** Rebuilds everything for the world's current recipe (after load or DIY edits). */
  build(): void {
    this.disposeChildren();
    const w = this.world, A = w.asset, gfx = GFX[w.quality];
    const r = w.recipe, fb = w.filler.base;
    const nv = A.surface.positions.length / 3;

    // --- Filler ---------------------------------------------------------------------------------
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(w.vis, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('normal', new THREE.BufferAttribute(w.visN, 3).setUsage(THREE.DynamicDrawUsage));
    const col = new Float32Array(nv * 3);
    const c1 = hexRGB(r.filler.color), c2 = hexRGB(r.filler.color2);
    const P0 = A.surface.positions;
    for (let v = 0; v < nv; v++) {
      const c = lin(fillerColor(P0.subarray(v * 3, v * 3 + 3), c1, c2, r.filler.swirl));
      col[v * 3] = c[0]; col[v * 3 + 1] = c[1]; col[v * 3 + 2] = c[2];
    }
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    this.squash = new Float32Array(nv);
    g.setAttribute('aSquash', new THREE.BufferAttribute(this.squash, 1).setUsage(THREE.DynamicDrawUsage));
    g.setIndex(new THREE.BufferAttribute(A.surface.indices, 1));
    this.nodeJ = new Float32Array(w.body.n);
    this.nodeCount = new Float32Array(w.body.n);
    const T = w.body.tets;
    for (let t = 0; t < w.body.nT; t++) for (let k = 0; k < 4; k++) this.nodeCount[T[t * 4 + k]]++;

    const translucent = fb.translucency;
    const useTransmission = gfx.transmission && translucent > 0.5;
    const fm = new THREE.MeshPhysicalMaterial({
      vertexColors: true, roughness: fb.roughness, metalness: 0,
      sheen: fb.sheen, sheenRoughness: 0.75, sheenColor: new THREE.Color().setRGB(...lin(mix(c1, [1, 1, 1], 0.5))),
      clearcoat: fb.clearcoat, clearcoatRoughness: 0.18,
      ior: 1.42,
    });
    if (useTransmission) {
      fm.transmission = translucent * 0.85; fm.thickness = 1.2;
      fm.attenuationColor = new THREE.Color().setRGB(...lin(c1)); fm.attenuationDistance = 1.4 - translucent;
    } else if (translucent > 0.5) {
      fm.transparent = true; fm.opacity = 1 - translucent * 0.45;
    }
    applySSS(fm, { amount: 0.2 + translucent * 0.7, tint: new THREE.Color().setRGB(...lin(mix(c1, [1, 0.6, 0.55], 0.35))), wrap: 0.35 + translucent * 0.4, squash: 0.9 - translucent * 0.6 }, true);

    this.filler = new THREE.Mesh(g, fm);
    this.filler.castShadow = true; this.filler.receiveShadow = true;
    this.filler.frustumCulled = false;
    this.filler.renderOrder = 2;
    this.group.add(this.filler);

    // --- Shell ----------------------------------------------------------------------------------
    this.buildShell();
    // --- Inclusions -----------------------------------------------------------------------------
    this.buildInclusions();
    // --- Face and accessories -------------------------------------------------------------------
    this.buildFace();
    // --- Virtual fingers ------------------------------------------------------------------------
    const fingerMat = new THREE.MeshPhysicalMaterial({ color: 0xf3c9ff, emissive: 0x6a3d7a, emissiveIntensity: 0.15, roughness: 0.45, sheen: 0.8, sheenColor: new THREE.Color(0xffffff), transparent: true, opacity: 0.55, depthWrite: false });
    const cap = new THREE.CapsuleGeometry(1, 2.2, 10, 20);
    this.padGeo = new THREE.CapsuleGeometry(1, 0.7, 10, 20);
    this.fingerGeo = cap;
    for (let i = 0; i < w.contactors.length; i++) {
      const m = new THREE.Mesh(cap, fingerMat);
      m.visible = false; m.renderOrder = 5;
      this.fingers.push(m); this.group.add(m);
    }
    const pinchGeo = new THREE.SphereGeometry(0.09, 16, 12);
    for (let i = 0; i < w.grabs.length; i++) {
      const m = new THREE.Mesh(pinchGeo, fingerMat);
      m.visible = false; m.renderOrder = 5;
      this.pinchMarks.push(m); this.group.add(m);
    }
    this.update();
  }

  private buildShell(): void {
    const w = this.world, A = w.asset, T = A.tiles, sh = w.shell, r = w.recipe;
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
    // Colours: painted tile colour through the pattern, sampled per vertex so stripes and grooves run continuously
    // across tile borders (they only show as edges once the shell actually cracks), then a faint per-tile variation.
    const mold = getMold(r.mold);
    const pattern = r.decor.pattern !== 'none' ? r.decor.pattern : mold.pattern;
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
    const sb = w.shellMat.base;
    const sm = new THREE.MeshPhysicalMaterial({ vertexColors: true, roughness: sb.roughness, clearcoat: sb.clearcoat, clearcoatRoughness: 0.06, ior: 1.5, specularIntensity: 0.9 });
    // Candy glass (caramel, wax) is see-through, more so when thin: the filler shows through the intact shell.
    const see = Math.min(0.5, Math.max(0, (sb.translucency - 0.25) * 1.3)) * (1 - 0.45 * r.shell.sliders.thickness);
    if (see > 0.01) { sm.transparent = true; sm.opacity = 1 - see; }
    applySSS(sm, { amount: 0.15 + sb.translucency * 0.6, tint: new THREE.Color(1, 0.86, 0.8), wrap: 0.25, squash: 0 }, false);

    const colorAttr = new THREE.BufferAttribute(this.copyColor, 3).setUsage(THREE.DynamicDrawUsage);
    const index = new THREE.BufferAttribute(new Uint32Array(idx), 1);
    const gt = new THREE.BufferGeometry();
    gt.setAttribute('position', new THREE.BufferAttribute(w.shellTop, 3).setUsage(THREE.DynamicDrawUsage));
    gt.setAttribute('normal', new THREE.BufferAttribute(w.shellN, 3).setUsage(THREE.DynamicDrawUsage));
    gt.setAttribute('color', colorAttr);
    gt.setIndex(index);
    this.top = new THREE.Mesh(gt, sm);
    const gb = new THREE.BufferGeometry();
    gb.setAttribute('position', new THREE.BufferAttribute(w.shellBot, 3).setUsage(THREE.DynamicDrawUsage));
    gb.setAttribute('normal', gt.getAttribute('normal'));
    gb.setAttribute('color', colorAttr);
    gb.setIndex(index);
    const bm = sm.clone();
    bm.transparent = false; bm.opacity = 1;
    bm.side = THREE.BackSide; bm.clearcoat = 0; bm.roughness = Math.min(1, sb.roughness + 0.3);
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
    for (const m of [this.top, this.bot, this.walls]) { m.castShadow = true; m.receiveShadow = true; m.frustumCulled = false; m.renderOrder = 3; this.group.add(m); }
    this.top.visible = this.bot.visible = this.walls.visible = w.hasShell;
  }

  private buildInclusions(): void {
    const inc = this.world.inc;
    const geos: THREE.BufferGeometry[] = [
      new THREE.SphereGeometry(1, 14, 10),                       // bubble
      new THREE.SphereGeometry(1, 12, 9),                        // bead
      new THREE.OctahedronGeometry(1, 0).scale(1, 0.25, 1),       // glitter flake
      extrudeShape(starShape(1, 0.45), 0.35),                    // star
      new THREE.BoxGeometry(1.4, 0.5, 0.9),                      // chip
      new THREE.SphereGeometry(1, 16, 12).scale(1, 0.7, 1),      // fruit chunk
      extrudeShape(heartShape(1), 0.4),                          // heart
      new THREE.SphereGeometry(1, 16, 12),                       // pearl
    ];
    const mats: THREE.Material[] = [
      new THREE.MeshPhysicalMaterial({ color: 0xffffff, roughness: 0.02, transparent: true, opacity: 0.32, clearcoat: 1, ior: 1.33, depthWrite: false }),
      new THREE.MeshPhysicalMaterial({ roughness: 0.3, clearcoat: 0.6 }),
      new THREE.MeshStandardMaterial({ metalness: 0.9, roughness: 0.18 }),
      new THREE.MeshStandardMaterial({ metalness: 0.75, roughness: 0.25 }),
      new THREE.MeshStandardMaterial({ roughness: 0.55 }),
      new THREE.MeshPhysicalMaterial({ roughness: 0.25, clearcoat: 0.8, sheen: 0.3 }),
      new THREE.MeshPhysicalMaterial({ roughness: 0.3, clearcoat: 0.7 }),
      new THREE.MeshPhysicalMaterial({ color: 0xfffaf2, roughness: 0.15, clearcoat: 1, iridescence: 0.6, iridescenceIOR: 1.6 }),
    ];
    this.inc = []; this.incIdx = [];
    for (let k = 0; k < KIND_COUNT; k++) {
      const ids: number[] = [];
      for (let i = 0; i < inc.count; i++) if (inc.kind[i] === k) ids.push(i);
      this.incIdx.push(new Int32Array(ids));
      if (!ids.length) { this.inc.push(null); geos[k].dispose(); continue; }
      const m = new THREE.InstancedMesh(geos[k], mats[k], ids.length);
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      if (k !== 0 && k !== 7) {
        const c = new THREE.Color();
        ids.forEach((id, j) => { c.setRGB(...lin([inc.color[id * 3], inc.color[id * 3 + 1], inc.color[id * 3 + 2]])); m.setColorAt(j, c); });
      }
      m.frustumCulled = false;
      m.castShadow = k !== 0;
      m.renderOrder = 1;
      this.inc.push(m); this.group.add(m);
    }
  }

  /** Face features and mold accessories ride on the shell copy (so they fly off with a piece) or the filler. */
  private buildFace(): void {
    const w = this.world, A = w.asset, r = w.recipe, mold = getMold(r.mold);
    this.anchors = [];
    const P = A.surface.positions, nv = P.length / 3;
    const B = A.bounds;
    const cx = (B.min[0] + B.max[0]) / 2, cy = (B.min[1] + B.max[1]) / 2;
    const ex = (B.max[0] - B.min[0]) / 2, ey = (B.max[1] - B.min[1]) / 2;
    const T = A.tiles;
    const nearestFront = (fx: number, fy: number) => {
      let best = -1, bs = -Infinity;
      const tx = cx + fx * ex, ty = cy + fy * ey;
      for (let v = 0; v < nv; v++) {
        const d = Math.hypot(P[v * 3] - tx, P[v * 3 + 1] - ty);
        const s = P[v * 3 + 2] - d * 6;
        if (s > bs) { bs = s; best = v; }
      }
      return best;
    };
    const copyOfVert = (v: number) => {
      const t = A.tileOfVert[v];
      if (t < 0) return -1;
      for (let k = T.vertStart[t]; k < T.vertStart[t + 1]; k++) if (T.verts[k] === v) return k;
      return -1;
    };
    const add = (obj: THREE.Object3D, v: number, lift: number, spin = 0) => {
      obj.traverse((o) => { if ((o as THREE.Mesh).isMesh) { o.castShadow = true; } });
      this.anchors.push({ mesh: obj, vert: v, copy: copyOfVert(v), lift, spin });
      this.group.add(obj);
    };
    const pattern = r.decor.pattern !== 'none' ? r.decor.pattern : mold.pattern;
    this.speck = null;
    if (pattern === 'seeds' || pattern === 'galaxy' || pattern === 'rind') {
      const melon = pattern === 'rind', seeds = pattern === 'seeds' || melon, want = melon ? 40 : seeds ? 90 : 120;
      const SNr = A.surface.normals;
      const verts: number[] = [];
      let k = 0;
      // Even spread: stride through the vertex list with a golden-ratio jitter, skipping the very top.
      for (let i = 0; i < nv && verts.length < want; i++) {
        k = (k + 0.6180339887) % 1;
        const v = Math.floor(k * nv);
        if (melon ? SNr[v * 3 + 1] < 0.9 || Math.hypot(P[v * 3], P[v * 3 + 2]) > 0.75 * (B.max[0] - B.min[0]) / 2 : seeds && P[v * 3 + 1] > B.max[1] - (B.max[1] - B.min[1]) * 0.12) continue;
        if (verts.every((u) => Math.hypot(P[u * 3] - P[v * 3], P[u * 3 + 1] - P[v * 3 + 1], P[u * 3 + 2] - P[v * 3 + 2]) > 0.16)) verts.push(v);
      }
      // Local +y is the surface normal: decals are flat along it and lie in the surface.
      const geo = seeds ? new THREE.SphereGeometry(1, 8, 6).scale(0.6, 0.35, 1) : new THREE.OctahedronGeometry(1, 0).scale(1, 0.3, 1);
      const mat = seeds ? new THREE.MeshPhysicalMaterial({ color: melon ? 0x2a1712 : 0xffe08a, roughness: 0.35, clearcoat: 0.6 }) : new THREE.MeshStandardMaterial({ color: 0xfff3d0, emissive: 0xfff0c0, emissiveIntensity: 0.6, roughness: 0.3 });
      const mesh = new THREE.InstancedMesh(geo, mat, verts.length);
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.frustumCulled = false;
      this.group.add(mesh);
      this.speck = { mesh, vert: new Int32Array(verts), copy: new Int32Array(verts.map(copyOfVert)), size: melon ? 0.05 : 0.028 };
    }
    const face = r.decor.face !== 'none' ? r.decor.face : mold.face;
    const dark = new THREE.MeshPhysicalMaterial({ color: 0x3b2a2f, roughness: 0.25, clearcoat: 1 });
    const pink = new THREE.MeshStandardMaterial({ color: 0xff8fa8, roughness: 0.6, transparent: true, opacity: 0.75 });
    const s = Math.min(ex, ey);
    if (face !== 'none') {
      const eye = (fx: number, closed: boolean) => {
        const m = closed
          ? new THREE.Mesh(new THREE.TorusGeometry(0.07 * s, 0.014 * s, 6, 16, Math.PI), dark)
          : new THREE.Mesh(new THREE.SphereGeometry(0.075 * s, 16, 12).scale(0.85, 1.1, 0.35), dark);
        if (closed) m.rotation.z = Math.PI;
        const g = new THREE.Group(); g.add(m);
        add(g, nearestFront(fx, 0.12), 0.004);
      };
      const sleepy = face === 'sleepy';
      eye(-0.32, sleepy);
      eye(0.32, sleepy || face === 'wink');
      const mouth = new THREE.Group();
      const mm = new THREE.Mesh(new THREE.TorusGeometry(0.09 * s, 0.016 * s, 6, 20, Math.PI), dark);
      mm.rotation.z = Math.PI;
      mouth.add(mm);
      if (face === 'cat') {
        const nose = new THREE.Mesh(new THREE.SphereGeometry(0.035 * s, 10, 8).scale(1.3, 0.8, 0.5), pink);
        nose.position.y = 0.06 * s; mouth.add(nose);
      }
      add(mouth, nearestFront(0, -0.08), 0.004);
      if (face === 'blush' || face === 'cat' || face === 'smile') {
        for (const fx of [-0.55, 0.55]) {
          const b = new THREE.Group();
          b.add(new THREE.Mesh(new THREE.CircleGeometry(0.1 * s, 20).scale(1.3, 0.75, 1), pink));
          add(b, nearestFront(fx, -0.08), 0.003);
        }
      }
    }
    for (const acc of mold.accessories) {
      let best = 0, bd = Infinity;
      for (let v = 0; v < nv; v++) {
        const d = Math.hypot(P[v * 3] - acc.at[0], P[v * 3 + 1] - acc.at[1], P[v * 3 + 2] - acc.at[2]);
        if (d < bd) { bd = d; best = v; }
      }
      const color = new THREE.Color().setRGB(...lin(hexRGB(acc.color)));
      const mat = new THREE.MeshPhysicalMaterial({ color, roughness: acc.kind === 'cherry' ? 0.12 : 0.5, clearcoat: acc.kind === 'cherry' ? 1 : 0.2, sheen: acc.kind === 'leaf' ? 0.3 : 0 });
      const g = new THREE.Group();
      const sc = acc.scale;
      if (acc.kind === 'leaf') {
        const leaf = new THREE.Mesh(new THREE.SphereGeometry(0.22 * sc, 18, 10).scale(1, 0.12, 0.45), mat);
        leaf.position.set(0.16 * sc, 0, 0.04 * sc); leaf.rotation.y = 0.4; g.add(leaf);
      } else if (acc.kind === 'stem') {
        const st = new THREE.Mesh(new THREE.CylinderGeometry(0.025 * sc, 0.035 * sc, 0.32 * sc, 10), mat);
        st.position.z = 0.15 * sc; st.rotation.x = Math.PI / 2 + 0.2; g.add(st);
      } else if (acc.kind === 'cherry') {
        const ch = new THREE.Mesh(new THREE.SphereGeometry(0.16 * sc, 20, 14), mat);
        ch.position.z = 0.14 * sc; g.add(ch);
        const st = new THREE.Mesh(new THREE.CylinderGeometry(0.012 * sc, 0.012 * sc, 0.3 * sc, 6), new THREE.MeshStandardMaterial({ color: 0x5d8a3c, roughness: 0.6 }));
        st.position.z = 0.36 * sc; st.rotation.x = Math.PI / 2 - 0.3; g.add(st);
      } else {
        for (let i = 0; i < 4; i++) {
          const ring = new THREE.Mesh(new THREE.TorusGeometry((0.2 - i * 0.045) * sc, 0.06 * sc, 10, 24), mat);
          ring.position.z = (0.04 + i * 0.07) * sc; g.add(ring);
        }
      }
      add(g, best, 0, acc.kind === 'cream' ? 0 : 0.3);
    }
  }

  /** Copies simulation state into the GPU buffers. Call once per rendered frame. */
  update(): void {
    const w = this.world, A = w.asset;
    this.frame++;
    // Compression shading: per-node volume ratio, interpolated with the visual embedding.
    const J = w.body.J, T = w.body.tets, nj = this.nodeJ;
    nj.fill(0);
    for (let t = 0; t < w.body.nT; t++) { const j = J[t]; for (let k = 0; k < 4; k++) nj[T[t * 4 + k]] += j; }
    for (let i = 0; i < nj.length; i++) nj[i] /= Math.max(1, this.nodeCount[i]);
    const E = A.visEmbed, sq = this.squash;
    for (let v = 0; v < sq.length; v++) {
      const t = E.tet[v] * 4, o = v * 4;
      const j = E.w[o] * nj[T[t]] + E.w[o + 1] * nj[T[t + 1]] + E.w[o + 2] * nj[T[t + 2]] + E.w[o + 3] * nj[T[t + 3]];
      sq[v] = 1 - j;
    }
    const fg = this.filler.geometry;
    fg.getAttribute('position').needsUpdate = true;
    fg.getAttribute('normal').needsUpdate = true;
    fg.getAttribute('aSquash').needsUpdate = true;

    if (w.hasShell) {
      this.top.geometry.getAttribute('position').needsUpdate = true;
      this.top.geometry.getAttribute('normal').needsUpdate = true;
      this.bot.geometry.getAttribute('position').needsUpdate = true;
      this.updateWalls();
      if (this.frame % 3 === 0) this.updateDamageTint();
    }
    this.updateInclusions();
    this.updateAnchors();
    this.updateSpecks();
    this.updateFingers();
  }

  private updateWalls(): void {
    const w = this.world, sh = w.shell, bonds = w.asset.tiles.bonds;
    const top = w.shellTop, bot = w.shellBot, N = w.shellN;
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

  /** Stress whitening: bonds accumulating damage turn the sugar pale before they snap. */
  private updateDamageTint(): void {
    const w = this.world, sh = w.shell, T = w.asset.tiles, td = this.tileDamage;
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
      const k = d * 0.35;
      for (let c = T.vertStart[t]; c < T.vertStart[t + 1]; c++) for (let j = 0; j < 3; j++) this.copyColor[c * 3 + j] = this.baseCopyColor[c * 3 + j] * (1 - k) + k;
    }
    if (changed) this.top.geometry.getAttribute('color').needsUpdate = true;
  }

  private updateInclusions(): void {
    const w = this.world, inc = w.inc, bq = w.body.bodyQ;
    this.Q2.set(bq[0], bq[1], bq[2], bq[3]);
    for (let k = 0; k < KIND_COUNT; k++) {
      const m = this.inc[k];
      if (!m) continue;
      const ids = this.incIdx[k];
      for (let j = 0; j < ids.length; j++) {
        const i = ids[j];
        let s = inc.scale[i];
        if (inc.popped[i]) s *= Math.max(0, 1 - (w.time - inc.popAt[i]) / 0.12);
        this.V.set(inc.pos[i * 3], inc.pos[i * 3 + 1], inc.pos[i * 3 + 2]);
        this.Q.setFromAxisAngle(this.UP, inc.rot[i]).premultiply(this.Q2);
        this.S.setScalar(Math.max(1e-5, s));
        this.M.compose(this.V, this.Q, this.S);
        m.setMatrixAt(j, this.M);
      }
      m.instanceMatrix.needsUpdate = true;
    }
  }

  private updateAnchors(): void {
    const w = this.world, V = w.vis, N = w.visN, top = w.shellTop, SN = w.shellN, sh = w.shell;
    for (const a of this.anchors) {
      let px: number, py: number, pz: number, nx: number, ny: number, nz: number;
      const onShell = w.hasShell && a.copy >= 0 && sh.coated[this.copyTile[a.copy]];
      if (onShell) { const c = a.copy * 3; px = top[c]; py = top[c + 1]; pz = top[c + 2]; nx = SN[c]; ny = SN[c + 1]; nz = SN[c + 2]; }
      else { const v = a.vert * 3; px = V[v]; py = V[v + 1]; pz = V[v + 2]; nx = N[v]; ny = N[v + 1]; nz = N[v + 2]; }
      a.mesh.position.set(px + nx * a.lift, py + ny * a.lift, pz + nz * a.lift);
      this.V.set(nx, ny, nz).normalize();
      a.mesh.quaternion.setFromUnitVectors(this.UP, this.V);
      if (a.spin) a.mesh.rotateZ(a.spin);
    }
  }

  private updateSpecks(): void {
    const sp = this.speck;
    if (!sp) return;
    const w = this.world, sh = w.shell, top = w.shellTop, SN = w.shellN, V = w.vis, N = w.visN;
    for (let i = 0; i < sp.vert.length; i++) {
      const c = sp.copy[i];
      const onShell = w.hasShell && c >= 0 && sh.coated[this.copyTile[c]];
      const o = (onShell ? c : sp.vert[i]) * 3, Pp = onShell ? top : V, Nn = onShell ? SN : N;
      this.V.set(Nn[o], Nn[o + 1], Nn[o + 2]).normalize();
      this.Q.setFromUnitVectors(this.UP, this.V);
      this.S.setScalar(onShell ? sp.size : sp.size * 0.8);
      this.M.compose(this.V.set(Pp[o] + Nn[o] * 0.004, Pp[o + 1] + Nn[o + 1] * 0.004, Pp[o + 2] + Nn[o + 2] * 0.004), this.Q, this.S);
      sp.mesh.setMatrixAt(i, this.M);
    }
    sp.mesh.instanceMatrix.needsUpdate = true;
  }

  private updateFingers(): void {
    const w = this.world;
    for (let i = 0; i < this.fingers.length; i++) {
      const c = w.contactors[i], m = this.fingers[i];
      m.visible = c.active;
      if (!c.active) continue;
      let ax = -c.dirX, ay = -c.dirY, az = -c.dirZ;
      if (ax * ax + ay * ay + az * az < 0.5) { ax = 0; ay = 1; az = 0; }
      // Side pads (two-sided squeeze) push horizontally: draw them as fingers coming down from above-outside,
      // thumb-and-finger style, instead of long bars lying across the bench. The tip stays on the contact sphere.
      const side = Math.abs(c.dirY) < 0.2;
      if (side) { ax *= 0.5; ay = 0.85; az *= 0.5; }
      const geo = side ? this.padGeo : this.fingerGeo, half = side ? 0.35 : 1.1;
      if (geo && m.geometry !== geo) m.geometry = geo;
      this.V.set(ax, ay, az).normalize();
      m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), this.V);
      // Pads are drawn thumb-sized; the visible tip is moved along the push direction so it still touches the toy
      // exactly where the (larger) contact sphere does.
      const rv = side ? c.radius * 0.6 : c.radius, shift = c.radius - rv;
      const tx = c.cx + c.dirX * shift, ty = c.cy + c.dirY * shift, tz = c.cz + c.dirZ * shift;
      m.scale.setScalar(rv);
      m.position.set(tx + this.V.x * half * rv, ty + this.V.y * half * rv, tz + this.V.z * half * rv);
    }
    for (let i = 0; i < this.pinchMarks.length; i++) {
      const g = w.grabs[i], m = this.pinchMarks[i];
      m.visible = g.active;
      if (g.active) m.position.set(g.tx, g.ty, g.tz);
    }
  }

  private disposeChildren(): void {
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) {
        m.geometry?.dispose();
        const mats = Array.isArray(m.material) ? m.material : [m.material];
        for (const mt of mats) mt?.dispose();
      }
    });
    // Finger and pad shapes are swapped at runtime, so one of them is not attached to any mesh: free both.
    this.fingerGeo?.dispose(); this.padGeo?.dispose();
    this.group.clear();
    this.fingers = []; this.pinchMarks = []; this.inc = []; this.incIdx = []; this.anchors = []; this.speck = null;
  }

  dispose(): void { this.disposeChildren(); }
}

function starShape(r: number, inner: number): THREE.Shape {
  const s = new THREE.Shape();
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * Math.PI * 2 + Math.PI / 2, rr = i % 2 ? r * inner : r;
    if (i === 0) s.moveTo(Math.cos(a) * rr, Math.sin(a) * rr); else s.lineTo(Math.cos(a) * rr, Math.sin(a) * rr);
  }
  s.closePath();
  return s;
}

function heartShape(r: number): THREE.Shape {
  const s = new THREE.Shape();
  s.moveTo(0, -r * 0.9);
  s.bezierCurveTo(r * 1.2, -r * 0.1, r * 0.7, r * 0.95, 0, r * 0.45);
  s.bezierCurveTo(-r * 0.7, r * 0.95, -r * 1.2, -r * 0.1, 0, -r * 0.9);
  return s;
}

function extrudeShape(s: THREE.Shape, depth: number): THREE.BufferGeometry {
  const g = new THREE.ExtrudeGeometry(s, { depth, bevelEnabled: true, bevelThickness: 0.12, bevelSize: 0.1, bevelSegments: 2 });
  g.center();
  return g;
}
