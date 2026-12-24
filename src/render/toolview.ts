// The hand tools as things in the scene. Each is placed from the pose the physics core reports (where the tool really
// is after the toy pushed back), never from the pointer. Hands are drawn as see-through palms and fingertips.
import * as THREE from 'three';
import type { ToyState } from '../physics/toystate';
import type { ToolName, ToolPose } from '../physics/protocol';

const V = (a: ArrayLike<number>) => new THREE.Vector3(a[0], a[1], a[2]);

export class ToolView {
  readonly group = new THREE.Group();
  private readonly made = new Map<ToolName, THREE.Group>();
  private readonly extras = new Map<ToolName, THREE.Group>();
  private shown: ToolName | null = null;
  private readonly M = new THREE.Matrix4();
  private readonly skin = new THREE.MeshPhysicalMaterial({ color: 0xf3c9ff, emissive: 0x6a3d7a, emissiveIntensity: 0.12, roughness: 0.45, sheen: 0.8, sheenColor: new THREE.Color(0xffffff), transparent: true, opacity: 0.5, depthWrite: false });
  private readonly steel = new THREE.MeshPhysicalMaterial({ color: 0xe8edf2, metalness: 0.9, roughness: 0.22, clearcoat: 0.4 });
  private readonly grip = new THREE.MeshPhysicalMaterial({ color: 0xff9db4, roughness: 0.4, clearcoat: 0.6 });
  private readonly wood = new THREE.MeshPhysicalMaterial({ color: 0xe9bd8a, roughness: 0.5, clearcoat: 0.25 });
  private readonly glass = new THREE.MeshPhysicalMaterial({ color: 0xeafcff, roughness: 0.03, clearcoat: 1, transparent: true, opacity: 0.42, side: THREE.DoubleSide });

  constructor(private readonly w: ToyState) {}

  update(): void {
    const pose = this.w.tool, kind = pose?.kind ?? null;
    if (kind !== this.shown) {
      for (const m of [this.made, this.extras]) for (const [k, g] of m) g.visible = k === kind;
      this.shown = kind;
    }
    if (!pose) return;
    let g = this.made.get(pose.kind);
    if (!g) {
      g = this.build(pose.kind);
      this.made.set(pose.kind, g); this.group.add(g);
      g.traverse((o) => { const m = o as THREE.Mesh; m.castShadow = m.material !== this.skin && m.material !== this.glass; m.frustumCulled = false; if (m.material === this.skin || m.material === this.glass) m.renderOrder = 6; });
    }
    this.place(g, pose);
  }

  /** Puts the model's x along `x`, y along `y` (made square to x). */
  private frame(g: THREE.Object3D, at: ArrayLike<number>, x: THREE.Vector3, y: THREE.Vector3): void {
    x.normalize();
    y.addScaledVector(x, -x.dot(y));
    if (y.lengthSq() < 1e-6) y.set(Math.abs(x.y) < 0.9 ? 0 : 1, Math.abs(x.y) < 0.9 ? 1 : 0, 0).addScaledVector(x, -x.y);
    y.normalize();
    const z = new THREE.Vector3().crossVectors(x, y);
    this.M.makeBasis(x, y, z);
    g.quaternion.setFromRotationMatrix(this.M);
    g.position.set(at[0], at[1], at[2]);
  }

  private place(g: THREE.Group, t: ToolPose): void {
    const w = this.w, E = w.extent();
    const d = V(t.d), a = V(t.a);
    switch (t.kind) {
      case 'cut': {
        this.frame(g, t.p, a.y < 0 ? a.negate() : a, d.negate());
        // The deeper it is in, the more of the blade it takes: the handle stays outside.
        const tall = Math.max(0.24, t.s + 0.16);
        g.children[0].scale.y = tall / 0.24; g.children[1].position.y = tall - 0.09; g.children[2].position.y = tall - 0.1;
        break;
      }
      case 'poke': this.frame(g, t.p, a, d.negate()); break;
      case 'scrape': this.frame(g, t.p, a, d.negate()); break;
      case 'roller': case 'ball': {
        this.frame(g, t.p, a, d.negate());
        const turn = g.children[0]; turn.rotation.x = t.s;
        if (t.kind === 'roller') g.scale.set(E * 0.95, 1, 1);
        break;
      }
      case 'plate': g.position.set(t.p[0], t.p[1], t.p[2]); g.scale.set(t.s, 1, t.s); break;
      case 'knead': {
        this.frame(g, t.p, a, d.clone().negate());
        const other = this.other('knead'), c = w.contactors[1];
        other.visible = c.active;
        this.frame(other, [c.cx, c.cy, c.cz], a.clone().negate(), new THREE.Vector3(-c.dirX, -c.dirY, -c.dirZ));
        break;
      }
      case 'extrude': {
        const c = w.contactors[2], e = w.contactors[3], up = new THREE.Vector3(0, 1, 0);
        this.frame(g, [c.cx, c.cy, c.cz], up.clone(), new THREE.Vector3(-c.dirX, 0, -c.dirZ));
        const o = this.other('extrude');
        o.visible = e.active;
        this.frame(o, [e.cx, e.cy, e.cz], up, new THREE.Vector3(-e.dirX, 0, -e.dirZ));
        for (const q of [g, o]) q.scale.setScalar(c.radius / 0.42);
        break;
      }
      case 'twist': {
        // Two hands around the toy: the upper one turns with the wrist, the lower one holds.
        g.position.set(t.p[0], t.p[1], t.p[2]); g.rotation.set(0, t.s, 0); g.scale.setScalar(E);
        const low = this.other('twist');
        low.visible = true; low.position.set(t.p[0], Math.max(0.16, 2 * w.center()[1] - t.p[1]), t.p[2]); low.scale.setScalar(E);
        break;
      }
      case 'peel': case 'tweezers': {
        // Held from above and in front, so the hand does not hide what it holds.
        this.frame(g, t.p, a, d.negate().add(new THREE.Vector3(0, t.kind === 'peel' ? 0.9 : 1.5, 0)));
        const open = t.kind === 'peel' ? 0.075 + t.s : 0.02 + t.s * 0.6;
        g.children[0].position.x = -open; g.children[1].position.x = open;
        break;
      }
    }
  }

  /** The second hand of a two-handed tool. */
  private other(k: ToolName): THREE.Group {
    let g = this.extras.get(k);
    if (!g) {
      g = this.build(k);
      this.extras.set(k, g); this.group.add(g);
      g.traverse((o) => { o.frustumCulled = false; o.renderOrder = 6; });
    }
    return g;
  }

  private build(k: ToolName): THREE.Group {
    const g = new THREE.Group(), add = (geo: THREE.BufferGeometry, mat: THREE.Material, x = 0, y = 0, z = 0, parent: THREE.Object3D = g) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); parent.add(m); return m; };
    switch (k) {
      case 'cut': {
        // Edge along x at y = 0, back of the blade above it, handle beyond the end.
        const s = new THREE.Shape();
        s.moveTo(-0.44, 0.02); s.quadraticCurveTo(-0.3, -0.01, 0, 0); s.lineTo(0.42, 0); s.lineTo(0.42, 0.24); s.lineTo(-0.2, 0.24); s.quadraticCurveTo(-0.4, 0.18, -0.44, 0.02);
        const b = new THREE.ExtrudeGeometry(s, { depth: 0.012, bevelEnabled: true, bevelThickness: 0.004, bevelSize: 0.004, bevelSegments: 1 });
        b.translate(0, 0, -0.006);
        add(b, this.steel);
        const h = add(new THREE.CapsuleGeometry(0.055, 0.42, 6, 14), this.grip, 0.68, 0.15, 0); h.rotation.z = Math.PI / 2; h.scale.z = 0.7;
        add(new THREE.BoxGeometry(0.05, 0.2, 0.05), this.steel, 0.43, 0.14, 0);
        break;
      }
      case 'poke': {
        const n = add(new THREE.ConeGeometry(0.018, 1.25, 12), this.steel, 0, 0.625, 0); n.rotation.x = Math.PI;
        add(new THREE.SphereGeometry(0.075, 20, 14), this.grip, 0, 1.28, 0);
        break;
      }
      case 'ball': {
        const t = new THREE.Group(); g.add(t);
        add(new THREE.SphereGeometry(0.3, 40, 28), this.glass, 0, 0, 0, t);
        for (const [c, r] of [[0xff8fb2, 0], [0x8fd0ff, 1.05], [0xffd76a, 2.1]] as const) {
          const curl = add(new THREE.TorusGeometry(0.15, 0.028, 8, 30, Math.PI * 1.3), new THREE.MeshPhysicalMaterial({ color: c, roughness: 0.3 }), 0, 0, 0, t); curl.rotation.set(r, r * 0.7, r);
        }
        break;
      }
      case 'roller': {
        const t = new THREE.Group(); g.add(t);
        add(new THREE.CylinderGeometry(0.2, 0.2, 2, 36), this.wood, 0, 0, 0, t).rotation.z = Math.PI / 2;
        // Grain rings make the turning visible.
        for (let i = 0; i < 5; i++) { const line = add(new THREE.BoxGeometry(1.96, 0.012, 0.012), this.grip, 0, 0, 0, t), q = (i / 5) * Math.PI * 2; line.position.set(0, Math.cos(q) * 0.198, Math.sin(q) * 0.198); }
        for (const s of [-1, 1]) { const h = add(new THREE.CapsuleGeometry(0.07, 0.24, 6, 14), this.grip, s * 1.18, 0, 0); h.rotation.z = Math.PI / 2; }
        break;
      }
      case 'scrape': {
        const s = new THREE.Shape();
        s.moveTo(-0.27, 0); s.lineTo(0.27, 0); s.lineTo(0.2, 0.34); s.lineTo(-0.2, 0.34); s.closePath();
        const b = new THREE.ExtrudeGeometry(s, { depth: 0.014, bevelEnabled: true, bevelThickness: 0.004, bevelSize: 0.004, bevelSegments: 1 }); b.translate(0, 0, -0.007);
        const plate = new THREE.Group(); plate.rotation.x = 0.7; g.add(plate);
        add(b, this.steel, 0, -0.03, 0, plate);
        add(new THREE.CapsuleGeometry(0.06, 0.4, 6, 14), this.wood, 0, 0.6, 0, plate);
        break;
      }
      case 'plate': {
        add(new THREE.CylinderGeometry(1, 1, 0.12, 64), this.glass);
        add(new THREE.TorusGeometry(1, 0.03, 10, 64), this.grip, 0, 0, 0).rotation.x = Math.PI / 2;
        break;
      }
      case 'knead': case 'extrude': {
        // A palm with four fingers and a thumb, pushing along -y.
        const p = add(new THREE.SphereGeometry(0.42, 32, 22), this.skin); p.scale.set(1, 0.62, 0.86); p.position.y = -0.06;
        for (let i = 0; i < 4; i++) { const f = add(new THREE.CapsuleGeometry(0.095 - i * 0.008, 0.34 - Math.abs(i - 1) * 0.05, 6, 12), this.skin, 0.42, 0.05, 0.26 - i * 0.175); f.rotation.z = Math.PI / 2 - 0.5; }
        const th = add(new THREE.CapsuleGeometry(0.1, 0.22, 6, 12), this.skin, 0.06, 0.02, 0.44); th.rotation.set(1.2, 0, -0.6);
        break;
      }
      case 'twist': {
        // Fingers curled around: a cuff with four ridges and a thumb.
        for (let i = 0; i < 4; i++) { const c = add(new THREE.TorusGeometry(0.98 - Math.abs(i - 1.5) * 0.03, 0.085, 10, 48, Math.PI * 1.25), this.skin, 0, 0.21 - i * 0.14, 0); c.rotation.set(Math.PI / 2, 0, -0.35); }
        const th = add(new THREE.CapsuleGeometry(0.1, 0.36, 6, 12), this.skin, 0.62, 0.05, 0.86); th.rotation.set(0, 0.7, 0.9);
        break;
      }
      case 'peel': {
        for (const s of [-1, 1]) { const f = add(new THREE.CapsuleGeometry(0.1, 0.5, 8, 16), this.skin, s * 0.09, 0.3, 0); f.rotation.z = -s * 0.28; f.geometry.translate(0, 0.08, 0); }
        break;
      }
      case 'tweezers': {
        for (const s of [-1, 1]) {
          const arm = new THREE.Group(); g.add(arm);
          const b = add(new THREE.CylinderGeometry(0.03, 0.009, 1.15, 10), this.steel, s * 0.06, 0.57, 0, arm); b.rotation.z = -s * 0.1; b.scale.z = 0.6;
          add(new THREE.SphereGeometry(0.035, 12, 8), this.steel, s * 0.12, 1.14, 0, arm);
        }
        add(new THREE.CapsuleGeometry(0.05, 0.16, 6, 12), this.grip, 0, 1.18, 0).rotation.z = Math.PI / 2;
        break;
      }
      default: break;
    }
    return g;
  }

  dispose(): void {
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) { m.geometry.dispose(); (m.material as THREE.Material).dispose(); } });
    for (const m of [this.skin, this.steel, this.grip, this.wood, this.glass]) m.dispose();
    this.group.clear(); this.made.clear(); this.extras.clear();
  }
}
