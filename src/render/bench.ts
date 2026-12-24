// Draws the workbench: the tools in hand, the bowl and what is in it, the mold, what pours. It reads the stations
// (craft/stations.ts) and the toy; nothing here changes either.
import * as THREE from 'three';
import type { Stage } from './stage';
import type { ToyMirror } from '../game/physics';
import { BowlStation, InjectStation, KnifeStation, LampStation, MoldStation, PipeStation, PourStation, type Station, type V3 } from '../craft/stations';
import { CN, N, RAW, type Bowl } from '../craft/bowl';
import type { DecorKind } from '../game/recipe';
import { DECOR } from '../game/decorkinds';
import { decorModel } from './decorview';
import { bowlRadius, disposeProp, makeProp, type Prop, type PropKind } from './props';

const UP = new THREE.Vector3(0, 1, 0), RINGS = 26, SEGS = 60;
/** What a brush, a can or a pair of tweezers holds while it works on the toy. */
export interface Hand { prop: PropKind; color: string; size: number; decor?: { kind: DecorKind; size: number } }

export class BenchView {
  readonly group = new THREE.Group();
  station: Station | null = null;
  hand: Hand | null = null;
  /** Where the hand's tool touches the toy: point and normal (null: away from it), and whether it is at work. */
  touch: { p: V3; n: V3 } | null = null;
  busy = false;
  private readonly props = new Map<string, Prop>();
  private readonly used = new Set<string>();
  private last = new THREE.Vector3();
  private roll = 0;
  private glow = 0;
  private readonly hemi: THREE.Color;
  constructor(private readonly stage: Stage) { this.hemi = stage.hemi.color.clone(); stage.scene.add(this.group); }

  /** A tool, shown this frame. */
  private get(kind: PropKind, key: string = kind): Prop {
    let p = this.props.get(key);
    if (!p) { p = makeProp(kind); this.props.set(key, p); this.group.add(p.group); }
    this.used.add(key); p.group.visible = true;
    return p;
  }

  update(dt: number, w: ToyMirror | null): void {
    this.used.clear();
    const s = this.station;
    if (this.drawn !== s) { this.clearStation(); this.drawn = s; }
    if (s instanceof BowlStation) this.bowl(s, dt);
    else if (s instanceof PourStation) this.pour(s);
    else if (w && s instanceof InjectStation) this.inject(s);
    else if (w && s instanceof PipeStation) this.pipe(s);
    else if (w && s instanceof KnifeStation) this.knife(s, w);
    else if (w && s instanceof MoldStation) this.mold(s, w);
    else if (w && s instanceof LampStation) this.lamp(s, dt);
    if (this.hand && this.touch && !s) this.inHand(this.hand, this.touch, dt);
    if (this.held && !(this.hand?.decor && this.touch && !s)) this.held.visible = false;
    if (!(s instanceof LampStation) && this.glow > 0) this.light(0, dt);
    for (const [k, p] of this.props) if (!this.used.has(k)) p.group.visible = false;
  }
  private drawn: Station | null = null;
  private readonly own: THREE.Object3D[] = [];
  private clearStation(): void {
    for (const o of this.own) { this.group.remove(o); o.traverse((q) => { const m = q as THREE.Mesh; if (m.isMesh) { m.geometry.dispose(); for (const x of Array.isArray(m.material) ? m.material : [m.material]) { (x as THREE.MeshPhysicalMaterial).map?.dispose(); x.dispose(); } } }); }
    this.own.length = 0;
    this.surface = null; this.stream = null; this.bubbles = null; this.shells = null; this.poured = null; this.ghost = null; this.cone = null; this.plane = null;
  }
  private keep<T extends THREE.Object3D>(o: T): T { this.own.push(o); this.group.add(o); return o; }

  /** Stands a tool on a point, leaning the way a right hand holds it. */
  private stand(o: THREE.Object3D, p: ArrayLike<number>, n: THREE.Vector3, off = 0, lean = 0.55): void {
    const [rx, rz] = this.stage.right(), f = this.stage.forward();
    const y = n.clone().multiplyScalar(0.8).addScaledVector(UP, 0.45).add(new THREE.Vector3(rx * lean - f[0] * 0.25, 0, rz * lean - f[2] * 0.25)).normalize();
    const x = new THREE.Vector3(rx, 0, rz).addScaledVector(y, -(rx * y.x + rz * y.z)).normalize();
    o.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, new THREE.Vector3().crossVectors(x, y)));
    o.position.set(p[0] + n.x * off, p[1] + n.y * off, p[2] + n.z * off);
  }

  // --- The bowl ----------------------------------------------------------------------------------------------------
  private surface: { mesh: THREE.Mesh; tex: THREE.DataTexture; seen: number; level: number } | null = null;
  private bubbles: { mesh: THREE.InstancedMesh; at: Float32Array } | null = null;
  private stream: THREE.Mesh | null = null;

  /** The mix seen from above: colours carried by the flow, and a skin that rises before the stick and dips behind it. */
  private skin(b: Bowl, radius: number, level: number): THREE.Mesh {
    let S = this.surface;
    if (!S) {
      const tex = new THREE.DataTexture(new Uint8Array(CN * CN * 4), CN, CN, THREE.RGBAFormat);
      tex.colorSpace = THREE.SRGBColorSpace; tex.magFilter = tex.minFilter = THREE.LinearFilter;
      const g = new THREE.BufferGeometry(), n = 1 + RINGS * SEGS, uv = new Float32Array(n * 2), I: number[] = [];
      uv[0] = uv[1] = 0.5;
      for (let r = 0; r < RINGS; r++) for (let q = 0; q < SEGS; q++) {
        const i = 1 + r * SEGS + q, a = (q / SEGS) * Math.PI * 2, k = (r + 1) / RINGS;
        uv[i * 2] = 0.5 + 0.48 * k * Math.cos(a); uv[i * 2 + 1] = 0.5 + 0.48 * k * Math.sin(a);
        const j = 1 + r * SEGS + ((q + 1) % SEGS);
        if (!r) I.push(0, j, i); else I.push(i, i - SEGS, j - SEGS, i, j - SEGS, j);
      }
      g.setAttribute('uv', new THREE.BufferAttribute(uv, 2)); g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3)); g.setIndex(I);
      const mesh = this.keep(new THREE.Mesh(g, new THREE.MeshPhysicalMaterial({ map: tex, roughness: 0.28, clearcoat: 0.7, clearcoatRoughness: 0.15, side: THREE.DoubleSide })));
      mesh.receiveShadow = true; mesh.frustumCulled = false;
      S = this.surface = { mesh, tex, seen: -1, level: -1 };
    }
    if (S.seen === b.version && S.level === level) return S.mesh;
    S.seen = b.version; S.level = level;
    const D = S.tex.image.data as Uint8Array, c = [0, 0, 0];
    for (let i = 0; i < CN * CN; i++) {
      b.colorAt(NEAR_C[i], c);
      for (let q = 0; q < 3; q++) D[i * 4 + q] = Math.round(255 * Math.min(1, Math.max(0, c[q])));
      D[i * 4 + 3] = 255;
    }
    S.tex.needsUpdate = true;
    const P = S.mesh.geometry.getAttribute('position') as THREE.BufferAttribute, U = S.mesh.geometry.getAttribute('uv') as THREE.BufferAttribute;
    for (let i = 0; i < P.count; i++) {
      const u = U.getX(i), v = U.getY(i), gx = Math.min(N - 2, Math.floor(u * N)), gy = Math.min(N - 2, Math.floor(v * N)), p = b.pressure[NEAR[gy * N + gx]];
      P.setXYZ(i, ((u - 0.5) / 0.48) * radius, Math.max(-0.12, Math.min(0.12, p * 0.055)), ((v - 0.5) / 0.48) * radius);
    }
    P.needsUpdate = true; S.mesh.geometry.computeVertexNormals();
    return S.mesh;
  }

  private bowl(s: BowlStation, dt: number): void {
    this.get('bowl').group.position.set(0, 0, 0);
    this.get('bowl').group.rotation.set(0, 0, 0); this.get('bowl').group.scale.setScalar(1);
    const y = s.level, R = bowlRadius(y), b = s.bowl, any = b.amount > 0, m = this.skin(b, R, y);
    m.visible = any; m.position.set(0, y, 0);
    const px = s.at.x * R, pz = s.at.y * R, yaw = this.stage.orbit.yaw;
    if (s.tool === 'stick') {
      const g = this.get('stick').group, on = b.rod.in;
      this.stand(g, on ? [b.rod.x * R, Math.max(0.1, y - 0.32), b.rod.y * R] : [px, y + 0.14, pz], UP, 0, 0.5);
    } else if (s.tool === 'jug') {
      const j = this.get('jug');
      j.tint.color.set(RAW[s.type]);
      j.group.position.set(px, y + 1.05, pz); j.group.rotation.set(0, yaw, 0.12 + 1.1 * s.tilt, 'YXZ');
      this.flow([px, y + 1.02, pz], y, s.rate, RAW[s.type]);
    } else {
      const d = this.get('dropper');
      d.tint.color.set(s.color); d.group.position.set(px, y + 0.52, pz); d.group.rotation.set(0, yaw, -0.35, 'YXZ');
      d.moving!.scale.set(s.held ? 0.8 : 1, 1.35, s.held ? 0.8 : 1);
    }
    s.drops.forEach((d, i) => { const g = this.drop(i); g.visible = true; g.position.set(d.x * R, y + d.h, d.y * R); (g.material as THREE.MeshPhysicalMaterial).color.set(d.color); });
    for (let i = s.drops.length; i < this.dropN; i++) this.drop(i).visible = false;
    if (s.tool !== 'jug' && this.stream) this.stream.visible = false;
    // Air beaten in shows as bubbles that ride on the mix.
    if (!this.bubbles) {
      const mesh = this.keep(new THREE.InstancedMesh(new THREE.SphereGeometry(1, 12, 8), new THREE.MeshPhysicalMaterial({ color: 0xffffff, transparent: true, opacity: 0.42, roughness: 0.05, clearcoat: 1, depthWrite: false }), 90)), at = new Float32Array(180);
      mesh.frustumCulled = false; mesh.renderOrder = 4;
      for (let i = 0; i < 90; i++) { const a = i * 2.4, r = 0.88 * Math.sqrt((i + 0.5) / 90); at[i * 2] = r * Math.cos(a); at[i * 2 + 1] = r * Math.sin(a); }
      this.bubbles = { mesh, at };
    }
    const { mesh, at } = this.bubbles, M = new THREE.Matrix4(), shown = any ? Math.round(90 * b.air) : 0;
    for (let i = 0; i < 90; i++) {
      const c = cell(at[i * 2], at[i * 2 + 1]);
      at[i * 2] += b.u[c] * dt; at[i * 2 + 1] += b.v[c] * dt;
      const l = Math.hypot(at[i * 2], at[i * 2 + 1]); if (l > 0.9) { at[i * 2] *= 0.9 / l; at[i * 2 + 1] *= 0.9 / l; }
      const r = i < shown ? 0.016 + 0.022 * ((i * 7) % 10) / 10 : 1e-5;
      M.makeScale(r, r * 0.6, r).setPosition(at[i * 2] * R, y + 0.006 + Math.max(-0.12, Math.min(0.12, b.pressure[c] * 0.055)), at[i * 2 + 1] * R);
      mesh.setMatrixAt(i, M);
    }
    mesh.instanceMatrix.needsUpdate = true;
  }
  private dropN = 0;
  private drop(i: number): THREE.Mesh {
    const have = this.own.filter((o) => o.name === 'drop') as THREE.Mesh[];
    if (have[i]) return have[i];
    const m = this.keep(new THREE.Mesh(new THREE.SphereGeometry(0.045, 16, 12), new THREE.MeshPhysicalMaterial({ roughness: 0.15, clearcoat: 1 }))); m.name = 'drop'; m.scale.y = 1.4; this.dropN = have.length + 1;
    return m;
  }

  /** A falling strand: thinner the further it falls (it speeds up, the flow stays the same). */
  private flow(from: V3, y: number, rate: number, color: string): void {
    let m = this.stream;
    if (!m) { m = this.stream = this.keep(new THREE.Mesh(new THREE.CylinderGeometry(1, 0.62, 1, 20, 6, true), new THREE.MeshPhysicalMaterial({ roughness: 0.2, clearcoat: 0.8 }))); m.frustumCulled = false; }
    m.visible = rate > 0;
    if (!m.visible) return;
    const l = Math.max(0.05, from[1] - y), r = 0.018 + 0.1 * Math.sqrt(rate);
    m.scale.set(r, l, r); m.position.set(from[0], y + l / 2, from[2]); (m.material as THREE.MeshPhysicalMaterial).color.set(color);
  }

  // --- Mold ----------------------------------------------------------------------------------------------------------
  private shells: { mesh: THREE.Mesh; plane: THREE.Plane }[] | null = null;
  private poured: { mesh: THREE.Mesh; plane: THREE.Plane } | null = null;
  /** The mold as two rigid halves: the toy's own outline a little outside it, split down the middle. */
  private halves(S: { positions: ArrayLike<number>; normals: ArrayLike<number>; indices: ArrayLike<number> }): { mesh: THREE.Mesh; plane: THREE.Plane }[] {
    if (this.shells) return this.shells;
    const P = Float32Array.from({ length: S.positions.length }, (_, i) => S.positions[i] + S.normals[i] * 0.055), g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(P, 3)); g.setAttribute('normal', new THREE.BufferAttribute(Float32Array.from(S.normals), 3)); g.setIndex(Array.from(S.indices));
    return (this.shells = [-1, 1].map((s) => {
      const plane = new THREE.Plane(new THREE.Vector3(s, 0, 0), 0);
      const mesh = this.keep(new THREE.Mesh(s < 0 ? g : g.clone(), new THREE.MeshPhysicalMaterial({ color: 0xffa9bf, roughness: 0.35, clearcoat: 0.6, transparent: true, opacity: 0.46, side: THREE.DoubleSide, depthWrite: false, clippingPlanes: [plane] })));
      mesh.renderOrder = 6; mesh.frustumCulled = false; mesh.castShadow = true;
      return { mesh, plane };
    }));
  }
  /** Moves half i (0 left, 1 right) to `out`, with the parting plane at x = cx. */
  private setHalf(h: { mesh: THREE.Mesh; plane: THREE.Plane }, i: number, out: number, cx: number, dx: number, dz: number): void {
    const x = (i ? 1 : -1) * out;
    h.mesh.position.set(dx + x, 0, dz); h.plane.constant = i ? -(cx + x) : cx + x;
    h.mesh.visible = out < 1.7;
    (h.mesh.material as THREE.MeshPhysicalMaterial).opacity = 0.46 * Math.min(1, Math.max(0, (1.75 - out) / 0.5));
  }

  private pour(s: PourStation): void {
    const S = s.surface, H = this.halves(S), [mx, my, mz] = s.mouth, t = s.table;
    H.forEach((h, i) => this.setHalf(h, i, 0, 0, 0, 0));
    this.get('funnel').group.position.set(mx, my + 0.1, mz);
    if (!this.poured) {
      const g = new THREE.BufferGeometry(), uv = new Float32Array((S.positions.length / 3) * 2);
      for (let i = 0; i < uv.length / 2; i++) { uv[i * 2] = 0.5 + S.positions[i * 3] * 0.42; uv[i * 2 + 1] = 0.5 + S.positions[i * 3 + 2] * 0.42; }
      g.setAttribute('position', new THREE.BufferAttribute(Float32Array.from(S.positions), 3)); g.setAttribute('normal', new THREE.BufferAttribute(Float32Array.from(S.normals), 3)); g.setAttribute('uv', new THREE.BufferAttribute(uv, 2)); g.setIndex(Array.from(S.indices));
      const plane = new THREE.Plane(new THREE.Vector3(0, -1, 0), 0), m = new THREE.MeshPhysicalMaterial({ map: this.surface?.tex ?? null, roughness: 0.3, clearcoat: 0.6, side: THREE.DoubleSide, clippingPlanes: [plane] });
      // Looking into the cut-open mix one sees the inside of its far wall: shaded as the level top it stands for.
      m.onBeforeCompile = (q) => { q.fragmentShader = q.fragmentShader.replace('#include <normal_fragment_begin>', '#include <normal_fragment_begin>\nif ( ! gl_FrontFacing ) { normal = normalize( ( viewMatrix * vec4( 0.0, 1.0, 0.0, 0.0 ) ).xyz ); nonPerturbedNormal = normal; }'); };
      m.customProgramCacheKey = () => 'poured';
      const mesh = this.keep(new THREE.Mesh(g, m)); mesh.frustumCulled = false;
      mesh.position.y = 0.02; // its foot lies on the mat, which would show through
      this.poured = { mesh, plane };
    }
    const y = t.y0 + t.h * s.level;
    // The bowl in the hand, tipping over its lip.
    const b = this.get('bowl').group, k = 0.52, a = 0.1 + 1.25 * s.tilt, yaw = this.stage.orbit.yaw, lip = new THREE.Vector3(mx, my + 0.78, mz);
    b.scale.setScalar(k);
    b.rotation.set(0, yaw, a, 'YXZ');
    b.position.copy(lip).sub(new THREE.Vector3(-1.36 * k, 0.93 * k, 0).applyEuler(b.rotation));
    const rest = Math.max(0, s.left), top = 0.16 + 0.42 * Math.min(1.45, rest), m = this.skin(s.bowl, bowlRadius(top) * k * 0.96, top);
    if (!(this.poured.mesh.material as THREE.MeshPhysicalMaterial).map) { (this.poured.mesh.material as THREE.MeshPhysicalMaterial).map = this.surface!.tex; (this.poured.mesh.material as THREE.MeshPhysicalMaterial).needsUpdate = true; }
    m.visible = rest > 0.002;
    // What is left runs towards the lip as the bowl tips, and stays level.
    m.position.copy(new THREE.Vector3(-0.55 * Math.sin(a) * (1 - Math.min(1, rest) * 0.6), top, 0).multiplyScalar(k).applyEuler(b.rotation).add(b.position)); m.rotation.set(0, yaw, a * 0.35, 'YXZ');
    this.poured.plane.constant = s.volume > 0 ? y : -9;
    const col = s.bowl.batch();
    this.flow([lip.x, lip.y, lip.z], Math.max(t.y0, y), s.rate, col?.color ?? '#ffffff');
  }

  private mold(s: MoldStation, w: ToyMirror): void {
    const S = w.made.surface, B = w.made.bounds, c = w.center(), H = this.halves(S);
    // The halves close where the toy lies.
    const dx = c[0] - (B.min[0] + B.max[0]) / 2, dz = c[2] - (B.min[2] + B.max[2]) / 2;
    if (!this.at0) this.at0 = [c[0], dx, dz];
    H.forEach((h, i) => this.setHalf(h, i, s.out[i], this.at0![0], this.at0![1], this.at0![2]));
  }
  private at0: V3 | null = null;
  /** The mold closes anew around the toy. */
  closeMold(): void { this.at0 = null; }

  // --- Needle, bag, knife, lamp --------------------------------------------------------------------------------------
  private ghost: THREE.Mesh | null = null;
  private cone: THREE.Mesh | null = null;
  private plane: THREE.Mesh | null = null;

  private inject(s: InjectStation): void {
    if (!s.hover && !s.held) return;
    const p = this.get(s.what), n = new THREE.Vector3(...s.dir).negate(), used = s.job ? Math.min(1, s.job.volume / 0.5) : 0;
    p.tint.color.set(s.color);
    this.stand(p.group, s.tip, n, 0, 0.3);
    if (s.what === 'syringe') p.moving!.position.y = -0.34 * used; else p.moving!.scale.set(1 - 0.35 * used, 1, 1 - 0.35 * used);
    if (!this.ghost) { this.ghost = this.keep(new THREE.Mesh(new THREE.SphereGeometry(1, 36, 24), new THREE.MeshPhysicalMaterial({ transparent: true, opacity: 0.9, roughness: 0.2, clearcoat: 0.8, depthTest: false }))); this.ghost.renderOrder = 7; }
    this.ghost.visible = !!s.job;
    if (s.job) { this.ghost.position.set(...s.tip); this.ghost.scale.setScalar(s.job.radius); (this.ghost.material as THREE.MeshPhysicalMaterial).color.set(s.color); }
  }

  private pipe(s: PipeStation): void {
    if (!s.hover && !s.held) return;
    const p = this.get('bag'), n = new THREE.Vector3(...s.n);
    p.tint.color.set(s.color);
    this.stand(p.group, s.tip, n, 0.03 + 2 * DECOR.cream.half * s.size, 0.3);
    if (!this.ghost) { this.ghost = this.keep(decorModel('cream')); this.ghost.castShadow = true; }
    const g = this.ghost.geometry;
    // The model is tinted per instance; on its own it takes the colour from the material.
    if (!g.getAttribute('aDone')) { g.setAttribute('aDone', new THREE.BufferAttribute(new Float32Array(g.getAttribute('position').count), 1)); (this.ghost.material as THREE.MeshPhysicalMaterial).vertexColors = false; }
    this.ghost.visible = s.held;
    this.ghost.position.set(...s.tip); this.ghost.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), n); this.ghost.scale.setScalar(Math.max(0.01, s.size)); (this.ghost.material as THREE.MeshPhysicalMaterial).color.set(s.color);
  }

  private knife(s: KnifeStation, w: ToyMirror): void {
    const c = w.center(), E = w.extent(), f = this.stage.forward(), on = (r: { ox: number; oy: number; oz: number; dx: number; dy: number; dz: number }, back: number) => {
      const t = ((c[0] - r.ox) * f[0] + (c[1] - r.oy) * f[1] + (c[2] - r.oz) * f[2] + back) / Math.max(1e-3, r.dx * f[0] + r.dy * f[1] + r.dz * f[2]);
      return new THREE.Vector3(r.ox + r.dx * t, r.oy + r.dy * t, r.oz + r.dz * t);
    };
    const at = s.held ? s.b : s.hover;
    if (at) this.stand(this.get('knife').group, on(at, -E * 1.05).toArray(), new THREE.Vector3(-f[0], -f[1], -f[2]), 0, 0.6);
    if (!this.plane) {
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(12), 3)); g.setIndex([0, 1, 2, 2, 1, 3]);
      this.plane = this.keep(new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: 0xff3f72, transparent: true, opacity: 0.45, side: THREE.DoubleSide, depthWrite: false }))); this.plane.frustumCulled = false; this.plane.renderOrder = 7;
    }
    this.plane.visible = s.held && !!s.a && !!s.b;
    if (this.plane.visible) {
      const P = this.plane.geometry.getAttribute('position') as THREE.BufferAttribute;
      [on(s.a!, -E * 1.05), on(s.b!, -E * 1.05), on(s.a!, E * 1.1), on(s.b!, E * 1.1)].forEach((v, i) => P.setXYZ(i, v.x, v.y, v.z));
      P.needsUpdate = true;
    }
  }

  private lamp(s: LampStation, dt: number): void {
    const p = this.get('lamp');
    p.group.position.set(...s.at); p.group.rotation.set(0, 0, 0);
    this.light(s.held ? 1 : 0, dt);
    ((p.moving as THREE.Mesh).material as THREE.MeshStandardMaterial).emissiveIntensity = 0.35 + 2.6 * this.glow;
    if (!this.cone) {
      const g = new THREE.CylinderGeometry(0.36, 1.2, 1, 48, 8, true), P = g.getAttribute('position'), c = new Float32Array(P.count * 4);
      for (let i = 0; i < P.count; i++) c.set([1, 1, 1, Math.max(0, P.getY(i) + 0.5) ** 1.6], i * 4);
      g.setAttribute('color', new THREE.BufferAttribute(c, 4));
      this.cone = this.keep(new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: 0x9a6cff, vertexColors: true, transparent: true, opacity: 0, side: THREE.DoubleSide, depthWrite: false }))); this.cone.renderOrder = 8;
    }
    this.cone.visible = this.glow > 0.02;
    this.cone.scale.y = s.at[1]; this.cone.position.set(s.at[0], s.at[1] / 2, s.at[2]); (this.cone.material as THREE.MeshBasicMaterial).opacity = 0.2 * this.glow;
  }
  /** Violet light over the bench, without another lamp in the scene (which would make every shader anew). */
  private light(on: number, dt: number): void {
    this.glow += (on - this.glow) * Math.min(1, dt * 7);
    if (on === 0 && this.glow < 0.005) this.glow = 0;
    this.stage.hemi.color.copy(this.hemi).lerp(VIOLET, 0.75 * this.glow); this.stage.hemi.intensity = 0.75 + 1.1 * this.glow; this.stage.key.intensity = 2.4 * (1 - 0.45 * this.glow);
  }

  // --- Working on the toy --------------------------------------------------------------------------------------------
  private inHand(h: Hand, t: { p: V3; n: V3 }, dt: number): void {
    const p = this.get(h.prop), n = new THREE.Vector3(...t.n), at = new THREE.Vector3(...t.p);
    p.tint.color.set(h.color);
    const k = h.prop === 'roller' ? h.size / 0.24 : h.prop === 'brush' || h.prop === 'spatula' || h.prop === 'sponge' ? 0.6 + 1.6 * h.size : h.prop === 'stamp' ? h.size / 0.15 : 0.9;
    p.group.scale.setScalar(Math.min(1.7, Math.max(0.5, k)));
    this.stand(p.group, t.p, n, h.prop === 'sponge' || h.prop === 'stamp' ? 0 : 0.01, h.prop === 'roller' || h.prop === 'stamp' || h.prop === 'sponge' ? 0.1 : 0.5);
    if (h.prop === 'roller') { const d = at.clone().sub(this.last), f = this.stage.forward(); if (d.length() < 0.5) this.roll += (d.y - d.x * f[0] - d.z * f[2] >= 0 ? -1 : 1) * d.length() / (0.15 * k); p.moving!.rotation.x = this.roll; }
    if (h.prop === 'spray' || h.prop === 'airbrush') { p.moving!.visible = this.busy; ((p.moving as THREE.Mesh).material as THREE.MeshBasicMaterial).color.set(h.color); }
    if (h.decor) {
      const key = `${h.decor.kind}`;
      if (this.heldKind !== key) { if (this.held) { this.group.remove(this.held); this.held.geometry.dispose(); (this.held.material as THREE.Material).dispose(); } this.held = decorModel(h.decor.kind); this.heldKind = key; this.group.add(this.held); }
      this.held!.visible = !this.busy; this.held!.position.copy(at).addScaledVector(n, 0.02); this.held!.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), n); this.held!.scale.setScalar(h.decor.size);
    }
    this.last.copy(at); void dt;
  }
  private held: THREE.Mesh | null = null;
  private heldKind = '';
  dispose(): void { this.clearStation(); for (const p of this.props.values()) disposeProp(p); this.stage.scene.remove(this.group); }
}
const VIOLET = new THREE.Color(0xa77dff);
const cell = (x: number, y: number, n = N) => { const i = Math.min(n - 2, Math.max(1, Math.floor(((x + 1) / 2) * n))), j = Math.min(n - 2, Math.max(1, Math.floor(((y + 1) / 2) * n))); return j * n + i; };
/** For every cell of the picture the nearest one inside the bowl, so colours do not fade to black at the wall. */
const nearest = (n: number) => {
  const out = new Int32Array(n * n);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const x = ((i + 0.5) * 2) / n - 1, y = ((j + 0.5) * 2) / n - 1, l = Math.hypot(x, y), k = l > 0.92 ? 0.92 / l : 1;
    out[j * n + i] = cell(x * k, y * k, n);
  }
  return out;
};
const NEAR = nearest(N), NEAR_C = nearest(CN);
