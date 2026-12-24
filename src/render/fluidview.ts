// Draws the fillings: the sacs inside the toy (seen through a clear core or in the DIY see-through view) and the
// filling that has spilled out. Both come straight from the solver: a sac is the outer surface of the tets that hold
// its fluid right now (so it bulges, thins and collapses with them, and grows along a tear). Spilled liquids are one
// wet surface around the simulated particles (fluidsurface.ts); dry fillings are one solid piece per particle.
import * as THREE from 'three';
import type { ToyState } from '../physics/toystate';
import type { FluidStatics } from '../physics/protocol';
import { applySSS } from './sss';
import { FluidSurface } from './fluidsurface';
import { lin, mix, type RGB } from './patterns';

/** Pieces shown floating in a grain sac when it is full. */
const PIECES = 46;

export class FluidView {
  readonly group = new THREE.Group();
  private readonly sacs: SacMesh[] = [];
  private readonly spills: SpillMesh[] = [];
  /** Per particle: shading normal, position evened out over its neighbours, number of neighbours. */
  private readonly blobN: Float32Array; private readonly blobX: Float32Array;
  private readonly crowd: Uint8Array;
  private readonly grid = new Map<number, number[]>();

  constructor(private readonly w: ToyState, showSacs: boolean) {
    const F = w.fluids;
    this.blobN = new Float32Array(w.spill.cap * 3);
    this.blobX = new Float32Array(w.spill.cap * 3);
    this.crowd = new Uint8Array(w.spill.cap);
    F.forEach((f, id) => {
      // A fluid core fills the whole toy: the toy's own surface already is its outline.
      if (showSacs && f.capsule >= 0) {
        const hasInner = !f.inner && F.some((g) => g.capsule === f.capsule && g.inner);
        const m = new SacMesh(w, f, id, hasInner);
        this.sacs.push(m); this.group.add(m.group);
      }
      if (!f.gas) { const m = new SpillMesh(w, f, id); this.spills.push(m); this.group.add(m.group); }
    });
  }

  update(): void {
    for (const s of this.sacs) s.update();
    if (!this.spills.length) return;
    if (this.w.spill.n) this.smooth();
    for (const s of this.spills) s.update(this.blobN, this.blobX, this.crowd);
  }

  /**
   * Looks at every particle's neighbours: which way is out (away from their middle, and off the surface it lies on),
   * and where it would sit if the pile were even. Liquids are drawn at the evened-out position, so a puddle is smooth
   * instead of a heap of balls; the simulated particles themselves are not touched.
   */
  private smooth(): void {
    const P = this.w.spill, x = P.x, n = P.n, h = P.radius * 3.2, G = this.grid, N = this.blobN, X = this.blobX;
    const key = (i: number, j: number, k: number) => ((i + 2048) * 4096 + (j + 2048)) * 4096 + (k + 2048);
    G.clear();
    for (let i = 0; i < n; i++) {
      const k = key(Math.floor(x[i * 3] / h), Math.floor(x[i * 3 + 1] / h), Math.floor(x[i * 3 + 2] / h));
      const l = G.get(k);
      if (l) l.push(i); else G.set(k, [i]);
    }
    for (let i = 0; i < n; i++) {
      const o = i * 3, ci = Math.floor(x[o] / h), cj = Math.floor(x[o + 1] / h), ck = Math.floor(x[o + 2] / h);
      let gx = 0, gy = 0, gz = 0, c = 0, sx = 0, sy = 0, sz = 0, sw = 0;
      for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let d = -1; d <= 1; d++) {
        const l = G.get(key(ci + a, cj + b, ck + d));
        if (l) for (const j of l) {
          if (j === i) continue;
          const q = j * 3, dx = x[o] - x[q], dy = x[o + 1] - x[q + 1], dz = x[o + 2] - x[q + 2], r = Math.hypot(dx, dy, dz);
          if (r >= h || r < 1e-7) continue;
          const wt = 1 - r / h;
          gx += (dx / r) * wt; gy += (dy / r) * wt; gz += (dz / r) * wt; c++;
          if (P.comp[j] === P.comp[i]) { sx += dx * wt; sy += dy * wt; sz += dz * wt; sw += wt; }
        }
      }
      gx = gx * 0.6 + P.nrm[o] * 2.2; gy = gy * 0.6 + P.nrm[o + 1] * 2.2; gz = gz * 0.6 + P.nrm[o + 2] * 2.2;
      const l = Math.hypot(gx, gy, gz);
      if (l > 1e-4) { N[o] = gx / l; N[o + 1] = gy / l; N[o + 2] = gz / l; } else { N[o] = 0; N[o + 1] = 1; N[o + 2] = 0; }
      this.crowd[i] = Math.min(255, c);
      const e = sw > 0 ? (0.7 * Math.min(1, c / 6)) / sw : 0;
      X[o] = x[o] - sx * e; X[o + 1] = x[o + 1] - sy * e; X[o + 2] = x[o + 2] - sz * e;
    }
  }

  dispose(): void {
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      m.geometry.dispose();
      (m.material as THREE.Material).dispose();
      (m as THREE.InstancedMesh).isInstancedMesh && (m as THREE.InstancedMesh).dispose();
    });
  }
}

/** Filling colour under the bench light: thick coloured fluid absorbs, so it is deeper than the swatch; white stays white. */
export function deepColor(c: ArrayLike<number>): RGB {
  const l = lin([c[0], c[1], c[2]]), k = 0.55 + 0.4 * Math.min(l[0], l[1], l[2]);
  return [Math.pow(l[0], 1.1) * k, Math.pow(l[1], 1.1) * k, Math.pow(l[2], 1.1) * k];
}

/** Colour of one spilled blob or carried piece: the filling's own, a rainbow for mixed fillings, slight variation. */
function pieceColor(f: FluidStatics, k: number, out: THREE.Color): THREE.Color {
  const h = ((k * 2654435761) >>> 0) / 4294967296;
  if (f.type === 'rainbowfill') return out.setHSL((k * 0.0131) % 1, 0.82, 0.62, THREE.SRGBColorSpace);
  if (f.type === 'beadsfill' || f.type === 'sprinkles' || f.type === 'gummies' || f.type === 'starbits') {
    // Mixed colours around the chosen one, so the colour picker still decides the look.
    out.setRGB(...f.color, THREE.SRGBColorSpace);
    const hsl = { h: 0, s: 0, l: 0 };
    out.getHSL(hsl, THREE.SRGBColorSpace);
    return out.setHSL((hsl.h + Math.floor(h * 6) / 6) % 1, Math.max(0.6, hsl.s), Math.min(0.72, Math.max(0.5, hsl.l)), THREE.SRGBColorSpace);
  }
  const c = lin(mix(f.color, [1, 1, 1], h * 0.05) as RGB);
  return out.setRGB(c[0], c[1], c[2]);
}

function grainGeometry(kind: number): THREE.BufferGeometry {
  switch (kind) {
    case 2: return new THREE.OctahedronGeometry(1, 0).scale(1, 0.22, 1);
    case 3: return extrude(star(1.1, 0.5));
    case 4: return new THREE.CapsuleGeometry(0.42, 1.5, 4, 8).rotateZ(Math.PI / 2);
    case 6: return extrude(heart(1.1));
    case 7: return new THREE.OctahedronGeometry(1.1, 0);
    case 9: return bearHead();
    default: return new THREE.SphereGeometry(1, 12, 9);
  }
}

function fillMaterial(f: FluidStatics, sac = false): THREE.MeshPhysicalMaterial {
  const wet = f.gloss;
  const m = new THREE.MeshPhysicalMaterial({ roughness: 0.55 - 0.48 * wet, clearcoat: wet, clearcoatRoughness: 0.08, ior: 1.42, metalness: 0 });
  const clear = f.translucency;
  if (f.kind !== 'grain') {
    const c = deepColor(f.color);
    m.color.setRGB(c[0], c[1], c[2]);
    if (clear > 0.6) { m.transparent = true; m.opacity = 1 - (clear - 0.6) * (sac ? 1.2 : 0.8); }
  }
  const tint = lin(mix(f.color, [1, 0.8, 0.7], 0.25) as RGB);
  applySSS(m, { amount: 0.12 + clear * 0.4, tint: new THREE.Color(tint[0], tint[1], tint[2]), wrap: 0.35 + clear * 0.3, squash: 0 }, false);
  return m;
}

/** Spilled filling of one compartment. */
class SpillMesh {
  readonly group = new THREE.Group();
  /** Liquids and semi-fluids. */
  private readonly wet: FluidSurface | null = null;
  /** Dry pieces, one per particle. */
  private readonly dry: THREE.InstancedMesh | null = null;
  /** Solid pieces carried by a liquid (glitter in galaxy syrup, hidden hearts and animals): one per `every` particles. */
  private readonly extra: THREE.InstancedMesh | null = null;
  private readonly every: number = 0;
  private readonly special: boolean; private readonly rainbow: boolean;
  private colored = 0; private extraColored = 0;
  /** Particles drawn last time and where they were: a puddle at rest is not rebuilt. */
  private readonly last: Float32Array; private lastN = -1;
  private readonly M = new THREE.Matrix4(); private readonly Q = new THREE.Quaternion(); private readonly Q2 = new THREE.Quaternion();
  private readonly V = new THREE.Vector3(); private readonly S = new THREE.Vector3(); private readonly N = new THREE.Vector3();
  private readonly UP = new THREE.Vector3(0, 1, 0);
  private readonly C = new THREE.Color();

  constructor(private readonly w: ToyState, private readonly f: FluidStatics, private readonly id: number) {
    const cap = w.spill.cap, mat = fillMaterial(f);
    this.last = new Float32Array(cap * 3);
    this.special = f.kind === 'special'; this.rainbow = f.type === 'rainbowfill';
    if (f.kind === 'grain') {
      if (f.grain === 2) { mat.metalness = 0.85; mat.roughness = 0.2; }
      if (f.grain === 0) { mat.transparent = true; mat.opacity = 0.35; mat.depthWrite = false; }
      this.dry = this.setup(new THREE.InstancedMesh(grainGeometry(f.grain), mat, cap));
      return;
    }
    if (this.rainbow) { mat.vertexColors = true; mat.color.setRGB(1, 1, 1); }
    this.wet = new FluidSurface(w.spill.radius, mat, this.rainbow);
    this.wet.mesh.renderOrder = 4;
    this.group.add(this.wet.mesh);
    if (f.grain >= 0) {
      this.every = this.special ? Math.max(12, Math.round(cap / 9)) : 5;
      const em = this.special
        ? new THREE.MeshPhysicalMaterial({ roughness: 0.25, clearcoat: 0.9 })
        : new THREE.MeshStandardMaterial({ metalness: 0.9, roughness: 0.2 });
      this.extra = this.setup(new THREE.InstancedMesh(grainGeometry(f.grain), em, Math.ceil(cap / this.every) + 1));
    }
  }

  private setup(m: THREE.InstancedMesh): THREE.InstancedMesh {
    m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    m.frustumCulled = false; m.castShadow = true; m.receiveShadow = true;
    m.renderOrder = 4;
    m.count = 0; m.visible = false;
    // The colour buffer exists from the start, so the shader compiled in the background is the one that is drawn.
    m.setColorAt(0, this.C.set(0xffffff));
    this.group.add(m);
    return m;
  }

  /** Has anything moved by more than a sliver of a particle since it was last drawn? */
  private moved(): boolean {
    const P = this.w.spill, x = P.x, L = this.last, eps = P.radius * 0.03;
    let any = this.lastN !== P.n;
    if (!any) for (let i = 0; i < P.n * 3; i++) if (Math.abs(x[i] - L[i]) > eps) { any = true; break; }
    if (any) { L.set(x.subarray(0, P.n * 3)); this.lastN = P.n; }
    return any;
  }

  update(N: Float32Array, X: Float32Array, crowd: Uint8Array): void {
    if (!this.moved()) return;
    const P = this.w.spill, r = P.radius, n = P.n, x = P.x;
    this.wet?.begin();
    let c = 0, e = 0;
    for (let i = 0; i < n; i++) {
      if (P.comp[i] !== this.id) continue;
      const o = i * 3;
      if (this.wet) {
        const nx = P.nrm[o], ny = P.nrm[o + 1], nz = P.nrm[o + 2], touching = nx !== 0 || ny !== 0 || nz !== 0;
        // What lies on a surface wets it: flatter, and sunk to it. A lone drop spreads more than one in a pile.
        const flat = touching ? 0.62 + 0.2 * Math.min(1, crowd[i] / 8) : 1, sink = touching ? r * 0.4 : 0;
        if (this.rainbow) pieceColor(this.f, c, this.C);
        this.wet.add(X[o] - nx * sink, X[o + 1] - ny * sink, X[o + 2] - nz * sink, nx, ny, nz, flat, this.C.r, this.C.g, this.C.b);
      }
      if (this.dry || (c % this.every === (this.special ? 3 : 0) && this.extra && e < this.extra.instanceMatrix.count)) {
        // Loose pieces keep a fixed random turn; flat ones settle on their face.
        this.N.set(N[o], N[o + 1], N[o + 2]);
        this.Q.setFromUnitVectors(this.UP, this.N).multiply(this.Q2.setFromAxisAngle(this.UP, i * 2.399963));
        const src = this.wet ? X : x;
        this.V.set(src[o], src[o + 1], src[o + 2]);
        if (this.dry) {
          this.dry.setMatrixAt(c, this.M.compose(this.V, this.Q, this.S.setScalar(r * 0.92)));
          if (c >= this.colored) this.dry.setColorAt(c, pieceColor(this.f, c, this.C));
        } else {
          this.V.addScaledVector(this.N, r * (this.special ? 1.9 : 0.85));
          this.extra!.setMatrixAt(e, this.M.compose(this.V, this.Q, this.S.setScalar(r * (this.special ? 2.1 : 0.42))));
          if (e >= this.extraColored) this.extra!.setColorAt(e, this.special ? hiddenColor(this.f, this.C) : flakeColor(e, this.C));
          e++;
        }
      }
      c++;
    }
    this.wet?.end();
    if (this.dry) { this.flush(this.dry, c, this.colored); this.colored = Math.max(this.colored, c); }
    if (this.extra) { this.flush(this.extra, e, this.extraColored); this.extraColored = Math.max(this.extraColored, e); }
  }

  private flush(m: THREE.InstancedMesh, count: number, colored: number): void {
    m.count = count; m.visible = count > 0;
    if (!count) return;
    m.instanceMatrix.needsUpdate = true;
    if (count > colored) m.instanceColor!.needsUpdate = true;
  }
}

/** Glitter floating in a liquid. */
function flakeColor(k: number, out: THREE.Color): THREE.Color { return out.setHSL((k * 0.27) % 1, 0.6, 0.8); }

/** The surprise inside: a pale heart or bear that stands out from the filling around it. */
function hiddenColor(f: FluidStatics, out: THREE.Color): THREE.Color {
  const c = lin(mix(f.color, [1, 0.97, 0.9], 0.72) as RGB);
  return out.setRGB(c[0], c[1], c[2]);
}

/** One sac: the boundary surface of its fluid tets, evened out and subdivided. */
class SacMesh {
  readonly group = new THREE.Group();
  private readonly mesh: THREE.Mesh;
  private readonly pieces: THREE.InstancedMesh | null = null;
  /** Per piece: tet, 4 weights, size. */
  private readonly pieceTet: Int32Array; private readonly pieceW: Float32Array;
  private surf: Subdivided | null = null;
  private tetsNow = -1;
  private readonly M = new THREE.Matrix4();
  private readonly Q = new THREE.Quaternion(); private readonly V = new THREE.Vector3(); private readonly S = new THREE.Vector3();

  constructor(private readonly w: ToyState, f: FluidStatics, private readonly id: number, hasInner: boolean) {
    const mat = fillMaterial(f, true);
    if (f.kind === 'grain') { const c = lin(f.color as RGB); mat.color.setRGB(c[0], c[1], c[2]); }
    // Pieces and an inner filling have to show through.
    if (f.gas) { mat.transparent = true; mat.opacity = 0.3; }
    else if (hasInner) { mat.transparent = true; mat.opacity = 0.5; }
    else if (f.grain >= 0) { mat.transparent = true; mat.opacity = Math.min(mat.opacity, 0.45); }
    mat.depthWrite = !mat.transparent;
    this.mesh = new THREE.Mesh(new THREE.BufferGeometry(), mat);
    this.mesh.frustumCulled = false; this.mesh.renderOrder = f.inner ? 0.4 : 0.5;
    this.group.add(this.mesh);
    const tets: number[] = [];
    for (let t = 0; t < w.comp.length; t++) if (w.comp[t] === id) tets.push(t);
    const n = f.grain >= 0 && tets.length ? (f.kind === 'special' ? 3 : PIECES) : 0;
    this.pieceTet = new Int32Array(n); this.pieceW = new Float32Array(n * 4);
    if (n) {
      let seed = 7 + id;
      const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
      const special = f.kind === 'special';
      for (let k = 0; k < n; k++) {
        this.pieceTet[k] = tets[special ? Math.floor(((k + 0.5) / n) * tets.length) : Math.floor(rnd() * tets.length)];
        const a = [rnd(), rnd(), rnd(), rnd()].map((v) => -Math.log(Math.max(1e-6, v))), s = a[0] + a[1] + a[2] + a[3];
        for (let j = 0; j < 4; j++) this.pieceW[k * 4 + j] = special ? 0.25 : a[j] / s;
      }
      const pm = f.grain === 0
        ? new THREE.MeshPhysicalMaterial({ color: 0xffffff, transparent: true, opacity: 0.4, roughness: 0.05, clearcoat: 1, depthWrite: false })
        : new THREE.MeshPhysicalMaterial({ roughness: 0.3, clearcoat: 0.7, metalness: f.grain === 2 ? 0.85 : 0 });
      const m = new THREE.InstancedMesh(grainGeometry(f.grain), pm, n);
      const col = new THREE.Color();
      for (let k = 0; k < n; k++) m.setColorAt(k, special ? hiddenColor(f, col) : f.kind === 'grain' ? pieceColor(f, k, col) : flakeColor(k, col));
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      m.frustumCulled = false; m.renderOrder = 0.45;
      this.pieces = m; this.special = special;
      this.group.add(m);
    }
    this.update();
  }
  private special = false;
  private topoNow = 0;

  update(): void {
    const w = this.w, meta = w.sacs[this.id], fill = meta ? meta.fill : 1;
    // A merged sac's tets keep their own colour until its fluid is gone, so the shape is redrawn from the tet map.
    let count = 0;
    for (let t = 0; t < w.comp.length; t++) if (w.comp[t] === this.id) count++;
    // (So does a cut: it splits the mesh the sac is made of.)
    if (count !== this.tetsNow || w.topoVersion !== this.topoNow) { this.tetsNow = count; this.topoNow = w.topoVersion; this.rebuild(); }
    const empty = meta?.burst === true && fill < 0.02;
    this.mesh.visible = !!this.surf && !empty;
    if (this.mesh.visible) {
      this.surf!.evaluate(w.nodes);
      const g = this.mesh.geometry;
      g.getAttribute('position').needsUpdate = true;
      g.computeVertexNormals();
    }
    const m = this.pieces;
    if (!m) return;
    // Pieces leave with the fluid that carries them.
    const n = Math.round(this.pieceTet.length * Math.min(1, fill)), T = w.body.tets, X = w.nodes;
    m.count = n; m.visible = n > 0;
    const size = this.special ? 0.13 : 0.05;
    for (let k = 0; k < n; k++) {
      const t = this.pieceTet[k] * 4;
      this.V.set(0, 0, 0);
      for (let j = 0; j < 4; j++) { const o = T[t + j] * 3, a = this.pieceW[k * 4 + j]; this.V.x += X[o] * a; this.V.y += X[o + 1] * a; this.V.z += X[o + 2] * a; }
      this.Q.setFromAxisAngle(this.S.set(0.36, 0.8, 0.48), this.special ? 0 : k * 1.7);
      m.setMatrixAt(k, this.M.compose(this.V, this.Q, this.S.setScalar(size)));
    }
    m.instanceMatrix.needsUpdate = true;
  }

  /** The sac's tets changed (it tore further): new outline. */
  private rebuild(): void {
    const w = this.w, nbr = w.asset.tetNbr, T = w.body.tets, R = w.asset.tet.nodes, tri: number[] = [];
    for (let t = 0; t < w.comp.length; t++) {
      if (w.comp[t] !== this.id) continue;
      for (let k = 0; k < 4; k++) {
        const u = nbr[t * 4 + k];
        if (u >= 0 && w.comp[u] === this.id) continue;
        const v = [0, 1, 2, 3].filter((q) => q !== k).map((q) => T[t * 4 + q]), op = T[t * 4 + k] * 3;
        const [a, b, c] = v.map((q) => q * 3);
        const ux = R[b] - R[a], uy = R[b + 1] - R[a + 1], uz = R[b + 2] - R[a + 2], vx = R[c] - R[a], vy = R[c + 1] - R[a + 1], vz = R[c + 2] - R[a + 2];
        const out = (uy * vz - uz * vy) * (R[a] - R[op]) + (uz * vx - ux * vz) * (R[a + 1] - R[op + 1]) + (ux * vy - uy * vx) * (R[a + 2] - R[op + 2]);
        if (out >= 0) tri.push(v[0], v[1], v[2]); else tri.push(v[0], v[2], v[1]);
      }
    }
    this.surf = tri.length ? new Subdivided(tri, 2, R) : null;
    if (!this.surf) return;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.surf.out, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(this.surf.out.length), 3).setUsage(THREE.DynamicDrawUsage));
    g.setIndex(new THREE.BufferAttribute(this.surf.index, 1));
    this.mesh.geometry.dispose();
    this.mesh.geometry = g;
  }
}

/**
 * Loop subdivision of a closed triangle surface whose corners are physics nodes, prepared once as weights so it can be
 * evaluated from the moving nodes every frame. Edges shared by more than two faces (tets touching along an edge) use
 * the edge midpoint, which keeps the surface closed.
 */
export class Subdivided {
  readonly out: Float32Array;
  readonly index: Uint32Array;
  /** Smoothing pulls a small shape in; this puts its size back (about its middle). */
  private readonly size: number = 1;
  private readonly start: Uint32Array; private readonly node: Uint32Array; private readonly weight: Float32Array;

  /** `rest`: node positions at rest, to keep the volume of the unsmoothed shape. */
  constructor(tri: number[], levels: number, rest?: ArrayLike<number>) {
    type W = Map<number, number>;
    const ids = new Map<number, number>();
    let verts: W[] = [];
    let idx = tri.map((n) => { let i = ids.get(n); if (i === undefined) { i = verts.length; ids.set(n, i); verts.push(new Map([[n, 1]])); } return i; });
    const acc = (to: W, from: W, w: number) => { for (const [k, v] of from) to.set(k, (to.get(k) ?? 0) + v * w); };
    // The tets' corners zigzag along the sac's outline: even them out first (Taubin: smooths without shrinking).
    if (levels > 0) {
      const near: Set<number>[] = verts.map(() => new Set<number>());
      for (let t = 0; t < idx.length; t += 3) for (let k = 0; k < 3; k++) { near[idx[t + k]].add(idx[t + (k + 1) % 3]); near[idx[t + (k + 1) % 3]].add(idx[t + k]); }
      for (const a of [0.6, -0.63, 0.6, -0.63]) {
        verts = verts.map((v, i) => {
          const m: W = new Map();
          acc(m, v, 1 - a);
          for (const j of near[i]) acc(m, verts[j], a / near[i].size);
          return m;
        });
      }
    }
    for (let l = 0; l < levels; l++) {
      const N = verts.length, edges = new Map<number, { a: number; b: number; opp: number[]; id: number }>();
      const near: Set<number>[] = verts.map(() => new Set<number>());
      for (let t = 0; t < idx.length; t += 3) for (let k = 0; k < 3; k++) {
        const a = idx[t + k], b = idx[t + (k + 1) % 3], c = idx[t + (k + 2) % 3], key = Math.min(a, b) * N + Math.max(a, b);
        let e = edges.get(key);
        if (!e) { e = { a, b, opp: [], id: 0 }; edges.set(key, e); }
        e.opp.push(c); near[a].add(b); near[b].add(a);
      }
      const next: W[] = verts.map((v, i) => {
        const n = near[i].size, beta = n === 3 ? 3 / 16 : 3 / (8 * n), m: W = new Map();
        acc(m, v, 1 - n * beta);
        for (const j of near[i]) acc(m, verts[j], beta);
        return m;
      });
      for (const e of edges.values()) {
        e.id = next.length;
        const m: W = new Map(), two = e.opp.length === 2;
        acc(m, verts[e.a], two ? 3 / 8 : 0.5); acc(m, verts[e.b], two ? 3 / 8 : 0.5);
        if (two) for (const o of e.opp) acc(m, verts[o], 1 / 8);
        next.push(m);
      }
      const fine: number[] = [];
      const mid = (a: number, b: number) => edges.get(Math.min(a, b) * N + Math.max(a, b))!.id;
      for (let t = 0; t < idx.length; t += 3) {
        const a = idx[t], b = idx[t + 1], c = idx[t + 2], ab = mid(a, b), bc = mid(b, c), ca = mid(c, a);
        fine.push(a, ab, ca, ab, b, bc, ca, bc, c, ab, bc, ca);
      }
      verts = next; idx = fine;
    }
    this.index = new Uint32Array(idx);
    this.out = new Float32Array(verts.length * 3);
    this.start = new Uint32Array(verts.length + 1);
    const node: number[] = [], weight: number[] = [];
    verts.forEach((m, i) => { for (const [k, v] of m) { node.push(k); weight.push(v); } this.start[i + 1] = node.length; });
    this.node = new Uint32Array(node); this.weight = new Float32Array(weight);
    if (rest) {
      const drawn = enclosed(this.evaluate(rest), this.index), real = enclosed(rest, tri);
      if (drawn > 0 && real > 0) this.size = Math.min(4, Math.max(1, Math.cbrt(real / drawn)));
    }
  }

  evaluate(X: ArrayLike<number>): Float32Array {
    const P = this.out, n = this.start.length - 1;
    let mx = 0, my = 0, mz = 0;
    for (let i = 0; i < n; i++) {
      let x = 0, y = 0, z = 0;
      for (let q = this.start[i]; q < this.start[i + 1]; q++) { const o = this.node[q] * 3, w = this.weight[q]; x += X[o] * w; y += X[o + 1] * w; z += X[o + 2] * w; }
      P[i * 3] = x; P[i * 3 + 1] = y; P[i * 3 + 2] = z;
      mx += x; my += y; mz += z;
    }
    const k = this.size, q = (1 - k) / n;
    if (k !== 1) for (let i = 0; i < n * 3; i += 3) { P[i] = P[i] * k + mx * q; P[i + 1] = P[i + 1] * k + my * q; P[i + 2] = P[i + 2] * k + mz * q; }
    return P;
  }
}

/** Volume inside a closed triangle surface. */
function enclosed(P: ArrayLike<number>, tri: ArrayLike<number>): number {
  let v = 0;
  for (let t = 0; t < tri.length; t += 3) {
    const a = tri[t] * 3, b = tri[t + 1] * 3, c = tri[t + 2] * 3;
    v += P[a] * (P[b + 1] * P[c + 2] - P[b + 2] * P[c + 1]) + P[a + 1] * (P[b + 2] * P[c] - P[b] * P[c + 2]) + P[a + 2] * (P[b] * P[c + 1] - P[b + 1] * P[c]);
  }
  return v / 6;
}

function star(r: number, inner: number): THREE.Shape {
  const s = new THREE.Shape();
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * Math.PI * 2 + Math.PI / 2, q = i % 2 ? r * inner : r;
    if (i === 0) s.moveTo(Math.cos(a) * q, Math.sin(a) * q); else s.lineTo(Math.cos(a) * q, Math.sin(a) * q);
  }
  s.closePath();
  return s;
}
function heart(r: number): THREE.Shape {
  const s = new THREE.Shape();
  s.moveTo(0, -r * 0.9);
  s.bezierCurveTo(r * 1.2, -r * 0.1, r * 0.7, r * 0.95, 0, r * 0.45);
  s.bezierCurveTo(-r * 0.7, r * 0.95, -r * 1.2, -r * 0.1, 0, -r * 0.9);
  return s;
}
/** Flat pieces lie in the local xz plane (their thin axis is +y). */
function extrude(s: THREE.Shape): THREE.BufferGeometry {
  const g = new THREE.ExtrudeGeometry(s, { depth: 0.45, bevelEnabled: true, bevelThickness: 0.12, bevelSize: 0.1, bevelSegments: 2, curveSegments: 8 });
  g.center(); g.rotateX(-Math.PI / 2);
  return g;
}
/** A tiny bear head: one ball with two ears and a muzzle, merged by hand (one instanced draw). */
function bearHead(): THREE.BufferGeometry {
  const parts = [
    new THREE.SphereGeometry(1, 14, 10), new THREE.SphereGeometry(0.4, 10, 8).translate(-0.72, 0.3, -0.72), new THREE.SphereGeometry(0.4, 10, 8).translate(0.72, 0.3, -0.72),
    new THREE.SphereGeometry(0.38, 10, 8).translate(0, 0.78, 0.25),
  ];
  const pos: number[] = [], nor: number[] = [], idx: number[] = [];
  for (const p of parts) {
    const base = pos.length / 3;
    pos.push(...(p.getAttribute('position').array as Float32Array)); nor.push(...(p.getAttribute('normal').array as Float32Array));
    for (const i of p.getIndex()!.array) idx.push(base + i);
    p.dispose();
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setIndex(idx);
  return g;
}
