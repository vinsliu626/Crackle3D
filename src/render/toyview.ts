// Draws one World: the high-density visual filler surface (driven by the tet embedding), the shell layers
// (shellview.ts: outer face, inner face and the fracture walls of each layer), loose fragments,
// inclusions, face, accessories and the virtual fingers. Reads simulation buffers (the main-thread mirror of the
// physics core, or a World directly); never writes them.
import * as THREE from 'three';
import type { ToyState } from '../physics/toystate';
import { hexRGB } from '../physics/materials';
import { getMold } from '../geometry/molds';
import { applySSS } from './sss';
import { fillerColor, lin, mix } from './patterns';
import { ShellLayerView } from './shellview';
import { FluidView, deepColor } from './fluidview';
import { inRegion } from '../physics/structure';
import { depthField, insideMaterial, insideUniforms, updateSacs } from './inside';
import type { InsideUniforms, LookParams } from './sss';
import { PaintStore } from './paint';
import { SectionView } from './section';
import { DecorView } from './decorview';
import { ToolView } from './toolview';
import { GFX } from './stage';

const KIND_COUNT = 8;
/** Texels of the paint volume along the toy's longest side. */
const PAINT_RES = { low: 72, medium: 104, high: 128, ultra: 144 } as const;

export interface ToyViewOptions {
  /** Drawn see-through, so the sacs inside can be placed and watched. */
  xray?: boolean;
  /** Cut open by an upright plane: where (-1..1) and which way (radians). */
  section?: { offset: number; turn: number } | null;
  /** Paint volumes kept between views; layers that are about to be painted get one at once. */
  paint?: PaintStore; painting?: number[];
}

export class ToyView {
  readonly group = new THREE.Group();
  private world: ToyState;
  private filler!: THREE.Mesh;
  /** Cut faces (shares the filler's points). */
  private cut!: THREE.Mesh;
  private inside!: InsideUniforms;
  private topoSeen = 0; private holesSeen = -1;
  private holes: { mesh: THREE.InstancedMesh; at: { v: number[]; w: number[]; r: number; tile: number }[] } | null = null;
  private tools!: ToolView;
  section: SectionView | null = null;
  private decor: DecorView | null = null;
  readonly paint: PaintStore;
  private readonly ownPaint: boolean;
  private readonly xray: boolean;

  private squash!: Float32Array;
  private nodeJ!: Float32Array;
  private nodeCount!: Float32Array;
  /** One view per shell layer, innermost first. */
  private shells: ShellLayerView[] = [];
  /** Filling sacs and spilled filling (null when the toy has no fluid). */
  private fluid: FluidView | null = null;
  /**
   * A clear core bends the light of what is behind it (high quality). What is itself see-through is missing from that
   * picture, so a core with fillings is drawn as tinted glass instead: the sacs have to show.
   */
  private refracts = false;
  /** Surface colours as made, and how many tets held fluid when they were last tinted. */
  private baseCol!: Float32Array; private fluidTets = -1;
  /** Outermost layer's copy -> tile (face and decals ride on it). */
  private get copyTile(): Int32Array { return this.shells[this.shells.length - 1].copyTile; }
  private inc: (THREE.InstancedMesh | null)[] = [];
  private incIdx: Int32Array[] = [];
  private fingers: THREE.Mesh[] = [];
  private pinchMarks: THREE.Mesh[] = [];
  private anchors: { mesh: THREE.Object3D; vert: number; copy: number; lift: number; spin: number }[] = [];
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

  constructor(world: ToyState, readonly opts: ToyViewOptions = {}) {
    this.world = world;
    this.xray = !!opts.xray;
    this.ownPaint = !opts.paint;
    this.paint = opts.paint ?? new PaintStore();
    this.build();
  }

  /** Rebuilds everything for the world's current recipe (after load or DIY edits). */
  build(): void {
    this.disposeChildren();
    const w = this.world, A = w.asset, gfx = GFX[w.quality];
    const r = w.recipe, fb = w.filler.base;
    // A cut adds points: the buffers have room for them from the start.
    const F = w.made.surface, nv = w.vis.length / 3, n0 = F.positions.length / 3;
    const clip = this.opts.section ? [(this.section = new SectionView(w)).plane] : undefined;
    if (this.section) { this.section.offset = this.opts.section!.offset; this.section.turn = this.opts.section!.turn; this.group.add(this.section.group); }
    const vols = this.paint.sync(r.paint, A.bounds, PAINT_RES[w.quality], this.opts.painting);
    const paintOf = (layer: number): Pick<LookParams, 'paint'> => { const v = vols.get(layer); return v ? { paint: { color: v.texC, finish: v.texF, min: v.min, size: v.size } } : {}; };

    // --- Filler ---------------------------------------------------------------------------------
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(w.vis, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('normal', new THREE.BufferAttribute(w.visN, 3).setUsage(THREE.DynamicDrawUsage));
    const col = new Float32Array(nv * 3);
    const c1 = hexRGB(r.filler.color), c2 = hexRGB(r.filler.color2);
    const P0 = F.positions;
    // Core regions that reach the surface show their own colour (same test the solver uses per tet).
    const regionCol = r.regions.map((q) => hexRGB(q.color));
    for (let v = 0; v < n0; v++) {
      const x = P0[v * 3], y = P0[v * 3 + 1], z = P0[v * 3 + 2];
      let base = fillerColor(P0.subarray(v * 3, v * 3 + 3), c1, c2, r.filler.swirl);
      for (let k = r.regions.length - 1; k >= 0; k--) if (inRegion(r.regions[k], x, y, z, 0, A.bounds)) { base = regionCol[k]; break; }
      const c = lin(base);
      col[v * 3] = c[0]; col[v * 3 + 1] = c[1]; col[v * 3 + 2] = c[2];
    }
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    this.baseCol = col.slice(); this.fluidTets = -1; this.nPoints = n0; this.depthOf = depthField(r);
    this.squash = new Float32Array(nv);
    g.setAttribute('aSquash', new THREE.BufferAttribute(this.squash, 1).setUsage(THREE.DynamicDrawUsage));
    const made = new Float32Array(nv * 3);
    made.set(P0);
    g.setAttribute('aMade', new THREE.BufferAttribute(made, 3));
    g.setAttribute('aDepth', new THREE.BufferAttribute(new Float32Array(nv).fill(9), 1));
    // Room for the triangles of a cut toy (a closed surface has at most two per point).
    g.setIndex(new THREE.BufferAttribute(new Uint32Array(nv * 6), 1));
    this.nodeJ = new Float32Array(w.nodes.length / 3);
    this.nodeCount = new Float32Array(w.nodes.length / 3);

    const translucent = fb.translucency;
    const useTransmission = this.refracts = gfx.transmission && translucent > 0.5 && !this.xray && !w.fluids.length;
    const fm = new THREE.MeshPhysicalMaterial({
      vertexColors: true, roughness: fb.roughness, metalness: 0,
      sheen: fb.sheen, sheenRoughness: 0.75, sheenColor: new THREE.Color().setRGB(...lin(mix(c1, [1, 1, 1], 0.5))),
      clearcoat: fb.clearcoat, clearcoatRoughness: 0.18,
      ior: 1.42,
    });
    if (useTransmission) {
      fm.transmission = translucent * 0.85; fm.thickness = 1.2;
      fm.attenuationColor = new THREE.Color().setRGB(...lin(c1)); fm.attenuationDistance = 1.4 - translucent;
    } else if (this.xray) {
      fm.transparent = true; fm.opacity = 0.36; fm.depthWrite = false;
    } else if (translucent > 0.5) {
      fm.transparent = true; fm.opacity = 1 - translucent * 0.62;
    }
    if (clip) fm.clippingPlanes = clip;
    const fmode = r.filler.mode;
    applySSS(fm, { amount: 0.2 + translucent * 0.7, tint: new THREE.Color().setRGB(...lin(mix(c1, [1, 0.6, 0.55], 0.35))), wrap: 0.35 + translucent * 0.4, squash: 0.9 - translucent * 0.6 }, true, {
      bounds: A.bounds, ...paintOf(-1),
      ...(fmode !== 'solid' ? { mode: { mode: fmode, c1: new THREE.Color().setRGB(...lin(c1)), c2: new THREE.Color().setRGB(...lin(c2)) } } : {}),
    });

    this.filler = new THREE.Mesh(g, fm);
    this.filler.castShadow = true; this.filler.receiveShadow = !this.xray;
    this.filler.frustumCulled = false;
    this.filler.renderOrder = 2;
    this.group.add(this.filler);
    // Cut faces: the same points, their own triangles, and the look of the inside.
    this.inside = insideUniforms(r, w.filler.porosity);
    const cg = new THREE.BufferGeometry();
    for (const [k, a] of Object.entries(g.attributes)) cg.setAttribute(k, a);
    cg.setIndex(new THREE.BufferAttribute(new Uint32Array((nv - n0) * 6), 1));
    this.cut = new THREE.Mesh(cg, insideMaterial(w, this.inside));
    this.cut.visible = false; this.cut.castShadow = this.cut.receiveShadow = true; this.cut.frustumCulled = false; this.cut.renderOrder = 2;
    this.group.add(this.cut);
    this.applyTopology();

    // --- Shell layers ---------------------------------------------------------------------------
    this.shells = w.layers.map((L, i) => new ShellLayerView(w, L, i === w.layers.length - 1, { paint: vols.get(i), clip, ghost: this.xray }));
    for (const s of this.shells) for (const m of s.meshes) this.group.add(m);
    // --- Fillings -------------------------------------------------------------------------------
    if (w.fluids.length) {
      this.fluid = new FluidView(w, (this.xray || translucent > 0.5) && !this.section);
      this.group.add(this.fluid.group);
    }
    // --- Inclusions -----------------------------------------------------------------------------
    this.buildInclusions();
    // --- Face and accessories -------------------------------------------------------------------
    this.buildFace();
    this.decor = new DecorView(w, this.section?.plane);
    this.group.add(this.decor.group);
    // --- Virtual fingers ------------------------------------------------------------------------
    this.tools = new ToolView(w);
    this.group.add(this.tools.group);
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

  private buildInclusions(): void {
    const inc = this.world.inc, seen = this.refracts;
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
      // Seen through a see-through core, so they need some light of their own. (A transmissive core only shows what is
      // drawn opaque behind it.)
      new THREE.MeshPhysicalMaterial({ color: 0xffffff, roughness: 0.02, emissive: 0xffffff, emissiveIntensity: 0.3, transparent: !seen, opacity: seen ? 1 : 0.7, clearcoat: 1, depthWrite: seen }),
      new THREE.MeshPhysicalMaterial({ roughness: 0.3, clearcoat: 0.6 }),
      new THREE.MeshStandardMaterial({ metalness: 0.6, roughness: 0.18, emissive: 0xfff2cc, emissiveIntensity: 2.6 }),
      new THREE.MeshStandardMaterial({ metalness: 0.4, roughness: 0.25, emissive: 0xffc21a, emissiveIntensity: 2.2 }),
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
    const P = w.made.surface.positions, nv = P.length / 3;
    const B = A.bounds;
    const cx = (B.min[0] + B.max[0]) / 2, cy = (B.min[1] + B.max[1]) / 2;
    const ex = (B.max[0] - B.min[0]) / 2, ey = (B.max[1] - B.min[1]) / 2;
    const OA = w.layers[w.layers.length - 1].asset, T = OA.tiles;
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
      const t = OA.tileOfVert[v];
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
      const SNr = w.made.surface.normals;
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
      // A cat's mouth is two small curves side by side.
      for (const x of face === 'cat' ? [-0.055, 0.055] : [0]) {
        const mm = new THREE.Mesh(new THREE.TorusGeometry((x ? 0.055 : 0.09) * s, 0.016 * s, 6, 20, Math.PI), dark);
        mm.rotation.z = Math.PI; mm.position.x = x * s;
        mouth.add(mm);
      }
      if (face === 'cat') {
        const nose = new THREE.Mesh(new THREE.SphereGeometry(0.035 * s, 10, 8).scale(1.3, 0.8, 0.5), pink);
        nose.position.y = 0.06 * s; mouth.add(nose);
      }
      add(mouth, nearestFront(0, -0.08), 0.004);
      if (face === 'blush' || face === 'smile') {
        const big = face === 'blush' ? 1.75 : 1;
        for (const fx of [-0.55, 0.55]) {
          const b = new THREE.Group();
          b.add(new THREE.Mesh(new THREE.CircleGeometry(0.1 * big * s, 24).scale(1.3, 0.75, 1), pink));
          // Bashful: little strokes across big red cheeks.
          if (face === 'blush') for (const x of [-0.06, 0, 0.06]) {
            const l = new THREE.Mesh(new THREE.CapsuleGeometry(0.008 * s, 0.07 * s, 3, 6), new THREE.MeshStandardMaterial({ color: 0xe0486a, roughness: 0.6 }));
            l.position.set(x * s, 0, 0.004); l.rotation.z = -0.35; b.add(l);
          }
          add(b, nearestFront(fx, -0.08), 0.003);
        }
      }
      if (face === 'cat') for (const side of [-1, 1]) {
        const wh = new THREE.Group();
        for (const k of [-1, 0, 1]) {
          const l = new THREE.Mesh(new THREE.CapsuleGeometry(0.009 * s, 0.24 * s, 3, 6), dark);
          l.position.set(side * 0.03 * s, k * 0.07 * s, 0.01); l.rotation.z = Math.PI / 2 + side * k * 0.22; wh.add(l);
        }
        add(wh, nearestFront(side * 0.56, -0.06), 0.006);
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

  /**
   * The toy was cut (or is whole again): new triangles for the outside and the cut faces; points the cut added take
   * their made place, and on the outside also the colour, of the points they lie between.
   */
  private applyTopology(): void {
    const w = this.world, A = w.asset, t = w.topo, g = this.filler.geometry, cg = this.cut.geometry;
    const I = A.surface.indices, outer = t ? t.outer : I.length, idx = g.index!, ci = cg.index!;
    (idx.array as Uint32Array).set(I.subarray(0, outer)); idx.needsUpdate = true; g.setDrawRange(0, outer);
    (ci.array as Uint32Array).set(I.subarray(outer)); ci.needsUpdate = true; cg.setDrawRange(0, I.length - outer);
    this.cut.visible = I.length > outer;
    this.nodeCount.fill(0);
    const T = w.body.tets;
    for (let q = 0; q < w.body.nT * 4; q++) this.nodeCount[T[q]]++;
    const made = g.getAttribute('aMade') as THREE.BufferAttribute;
    (made.array as Float32Array).set(A.surface.positions); made.needsUpdate = true;
    if (t) {
      const B = this.baseCol, c1 = lin(hexRGB(w.recipe.filler.color)), n0 = t.parents.length / 2;
      for (let v = 0; v < n0; v++) {
        const a = t.parents[v * 2], b = t.parents[v * 2 + 1], k = t.mix[v];
        if (v < this.nPoints) continue;
        for (let j = 0; j < 3; j++) B[v * 3 + j] = a >= 0 ? B[a * 3 + j] + (B[b * 3 + j] - B[a * 3 + j]) * k : c1[j];
      }
      const D = this.depthOf, dp = g.getAttribute('aDepth') as THREE.BufferAttribute, P = A.surface.positions;
      if (D) { for (let v = this.nPoints; v < n0; v++) (dp.array as Float32Array)[v] = Math.max(0, D(P[v * 3], P[v * 3 + 1], P[v * 3 + 2])); dp.needsUpdate = true; }
      const col = g.getAttribute('color') as THREE.BufferAttribute;
      (col.array as Float32Array).set(B); col.needsUpdate = true;
    }
    this.fluidTets = -1;
    this.topoSeen = w.topoVersion; this.holesSeen = -1;
  }
  /** Points of the uncut toy. */
  private nPoints = 0;
  private depthOf: ((x: number, y: number, z: number) => number) | null = null;

  /** Needle holes sit on the triangle they were made in and move with it. */
  private updateHoles(): void {
    const w = this.world;
    if (this.holesSeen !== w.holesVersion) {
      this.holesSeen = w.holesVersion;
      if (this.holes) { this.group.remove(this.holes.mesh); this.holes.mesh.geometry.dispose(); (this.holes.mesh.material as THREE.Material).dispose(); this.holes = null; }
      if (w.holes.length) {
        const P = w.asset.surface.positions, I = w.asset.surface.indices, top = w.layers[w.layers.length - 1].asset;
        const at = w.holes.map((q) => {
          // The corners nearest to the hole (the mesh may have been cut since it was made).
          let best = Infinity, v = [0, 0, 0];
          for (let t = 0; t < I.length; t += 3) {
            let s = 0;
            for (let j = 0; j < 3; j++) { const o = I[t + j] * 3; s += Math.hypot(P[o] - q.x, P[o + 1] - q.y, P[o + 2] - q.z); }
            if (s < best) { best = s; v = [I[t], I[t + 1], I[t + 2]]; }
          }
          const d = v.map((i) => 1 / (0.002 + Math.hypot(P[i * 3] - q.x, P[i * 3 + 1] - q.y, P[i * 3 + 2] - q.z))), sum = d[0] + d[1] + d[2];
          return { v, w: d.map((k) => k / sum), r: q.r, tile: v[0] < top.tileOfVert.length ? top.tileOfVert[v[0]] : -1 };
        });
        const geo = new THREE.SphereGeometry(1, 16, 8).scale(1, 1, 0.12);
        const mesh = new THREE.InstancedMesh(geo, new THREE.MeshStandardMaterial({ color: 0x4a2a30, roughness: 0.9 }), at.length);
        mesh.frustumCulled = false; mesh.renderOrder = 3.6;
        this.group.add(mesh);
        this.holes = { mesh, at };
      }
    }
    const H = this.holes;
    if (!H) return;
    const X = w.vis, N = w.visN, L = w.layers[w.layers.length - 1];
    H.at.forEach((q, i) => {
      const p = this.V.set(0, 0, 0), n = this.S.set(0, 0, 0);
      for (let j = 0; j < 3; j++) { const o = q.v[j] * 3, k = q.w[j]; p.x += X[o] * k; p.y += X[o + 1] * k; p.z += X[o + 2] * k; n.x += N[o] * k; n.y += N[o + 1] * k; n.z += N[o + 2] * k; }
      n.normalize();
      let lift = 0.001;
      if (q.tile >= 0) for (const l of w.layers) { const t = l === L ? q.tile : l.asset.tileOfVert[q.v[0]]; if (l.real && t >= 0 && l.shell.coated[t] && l.shell.attached[t]) lift += l.shell.thick[t]; }
      this.Q.setFromUnitVectors(this.UP, n);
      p.addScaledVector(n, lift);
      H.mesh.setMatrixAt(i, this.M.compose(p, this.Q, this.S.setScalar(q.r * 1.15)));
    });
    H.mesh.instanceMatrix.needsUpdate = true;
  }

  /** Lays a new dab without rebuilding anything (the recipe's list already has it). */
  repaint(): void { this.paint.sync(this.world.recipe.paint, this.world.asset.bounds, PAINT_RES[this.world.quality], this.opts.painting); }

  /** Copies simulation state into the GPU buffers. Call once per rendered frame. */
  update(): void {
    const w = this.world, A = w.asset;
    if (w.topoVersion !== this.topoSeen) this.applyTopology();
    // Compression shading: per-node volume ratio, interpolated with the visual embedding.
    const J = w.body.J, T = w.body.tets, nj = this.nodeJ;
    nj.fill(0);
    for (let t = 0; t < w.body.nT; t++) { const j = J[t]; for (let k = 0; k < 4; k++) nj[T[t * 4 + k]] += j; }
    for (let i = 0; i < nj.length; i++) nj[i] /= Math.max(1, this.nodeCount[i]);
    const E = A.visEmbed, sq = this.squash;
    for (let v = 0; v < w.visCount; v++) {
      const t = E.tet[v] * 4, o = v * 4;
      if (o >= E.w.length) { sq[v] = 1 - (nj[T[t]] + nj[T[t + 1]] + nj[T[t + 2]] + nj[T[t + 3]]) / 4; continue; }
      const j = E.w[o] * nj[T[t]] + E.w[o + 1] * nj[T[t + 1]] + E.w[o + 2] * nj[T[t + 2]] + E.w[o + 3] * nj[T[t + 3]];
      sq[v] = 1 - j;
    }
    const fg = this.filler.geometry;
    fg.getAttribute('position').needsUpdate = true;
    fg.getAttribute('normal').needsUpdate = true;
    fg.getAttribute('aSquash').needsUpdate = true;

    if (w.hasShell) for (const s of this.shells) s.update();
    if (this.fluid) { this.updateWound(); this.fluid.update(); if (this.cut.visible) updateSacs(this.inside, w); }
    this.updateHoles();
    this.section?.update(w.center());
    this.tools.update();
    this.decor?.update();
    this.updateInclusions();
    this.updateAnchors();
    this.updateSpecks();
    this.updateFingers();
  }

  /** Where a tear has reached the surface, the filling shows: those tets hold fluid now. */
  private updateWound(): void {
    const w = this.world, comp = w.comp;
    let n = 0;
    for (let t = 0; t < comp.length; t++) if (comp[t] >= 0) n++;
    if (n === this.fluidTets) return;
    this.fluidTets = n;
    const attr = this.filler.geometry.getAttribute('color') as THREE.BufferAttribute, C = attr.array as Float32Array, E = w.asset.visEmbed;
    C.set(this.baseCol);
    const F = w.fluids, cols = F.map((f) => deepColor(f.color));
    for (let v = 0; v < Math.min(w.visCount, E.tet.length); v++) {
      const c = comp[E.tet[v]];
      // Only sacs: a fluid core has its own colour everywhere already.
      if (c < 0 || F[c].capsule < 0) continue;
      C[v * 3] = cols[c][0]; C[v * 3 + 1] = cols[c][1]; C[v * 3 + 2] = cols[c][2];
    }
    attr.needsUpdate = true;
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
        // What the section took away took these along.
        if (this.section && this.section.plane.distanceToPoint(this.V) < 0) s = 0;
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
      m.visible = c.active && !c.hidden && w.tool?.kind !== 'extrude';
      if (!m.visible) continue;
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
      // Twisting hands and peeling fingers have their own models.
      m.visible = g.active && !w.tool;
      if (m.visible) m.position.set(g.tx, g.ty, g.tz);
    }
  }

  private disposeChildren(): void {
    if (this.fluid) { this.group.remove(this.fluid.group); this.fluid.dispose(); this.fluid = null; }
    this.tools?.dispose();
    this.decor?.dispose(); this.decor = null;
    this.section?.dispose(); this.section = null; this.holes = null;
    if (this.ownPaint) this.paint.clear();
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
    this.fingers = []; this.pinchMarks = []; this.inc = []; this.incIdx = []; this.anchors = []; this.speck = null; this.shells = [];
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
