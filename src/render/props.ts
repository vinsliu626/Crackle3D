// The workbench tools as objects: each is modelled with the end that does the work at the origin and its body along +y.
import * as THREE from 'three';

export type PropKind =
  | 'bowl' | 'stick' | 'jug' | 'palette' | 'dropper' | 'syringe' | 'bag' | 'spatula' | 'brush' | 'tweezers' | 'knife' | 'mold' | 'roller' | 'spray' | 'lamp'
  | 'sponge' | 'paintbrush' | 'airbrush' | 'stamp' | 'funnel';

export interface Prop {
  group: THREE.Group;
  /** What takes the colour of the paint, filling or mix in it. */
  tint: THREE.MeshPhysicalMaterial;
  /** The part that moves by itself: a plunger, a turning roll, the bag's belly, a lamp's glass. */
  moving?: THREE.Object3D;
}

const PM = (o: THREE.MeshPhysicalMaterialParameters) => new THREE.MeshPhysicalMaterial(o);
const V2 = (x: number, y: number) => new THREE.Vector2(x, y);
const lathe = (pts: [number, number][], n = 48) => new THREE.LatheGeometry(pts.map(([x, y]) => V2(x, y)), n);

/** Profile of the bowl's inner wall, floor to rim (see BowlStation.radius). */
export function bowlRadius(y: number): number { const t = Math.min(1, Math.max(0, (y - 0.05) / 0.87)); return 0.45 + 0.85 * Math.sqrt(1 - (1 - t) ** 2); }

export function makeProp(kind: PropKind): Prop {
  const g = new THREE.Group();
  const steel = PM({ color: 0xe8edf2, metalness: 0.9, roughness: 0.22, clearcoat: 0.4 }), grip = PM({ color: 0xff9db4, roughness: 0.4, clearcoat: 0.6 });
  const wood = PM({ color: 0xe9bd8a, roughness: 0.5, clearcoat: 0.25 }), white = PM({ color: 0xfffaf5, roughness: 0.35, clearcoat: 0.7 });
  const glass = PM({ color: 0xeafcff, roughness: 0.04, clearcoat: 1, transparent: true, opacity: 0.3, side: THREE.DoubleSide, depthWrite: false });
  const tint = PM({ color: 0xff8fa6, roughness: 0.3, clearcoat: 0.6 });
  const add = (geo: THREE.BufferGeometry, m: THREE.Material, x = 0, y = 0, z = 0, to: THREE.Object3D = g) => { const o = new THREE.Mesh(geo, m); o.position.set(x, y, z); o.castShadow = m !== glass; o.receiveShadow = true; to.add(o); return o; };
  let moving: THREE.Object3D | undefined;
  switch (kind) {
    case 'bowl': {
      const wall: [number, number][] = [[0, 0.03], [0.3, 0.035]];
      for (let i = 0; i <= 14; i++) { const y = 0.05 + (0.87 * i) / 14; wall.push([bowlRadius(y), y]); }
      wall.push([1.34, 0.95], [1.38, 0.93]);
      for (let i = 13; i >= 0; i--) { const y = 0.05 + (0.87 * i) / 14; wall.push([bowlRadius(y) + 0.06, y - 0.05]); }
      wall.push([0.4, -0.02], [0, -0.02]);
      add(lathe(wall, 72), PM({ color: 0xbfe3e0, roughness: 0.32, clearcoat: 0.85, side: THREE.DoubleSide }));
      const band = add(new THREE.TorusGeometry(1.33, 0.022, 8, 72), grip, 0, 0.8, 0); band.rotation.x = Math.PI / 2; band.scale.setScalar(1.028);
      break;
    }
    case 'stick': {
      const b = add(new THREE.CapsuleGeometry(0.062, 1.9, 6, 16), wood, 0, 0.98, 0); b.scale.set(1, 1, 0.72);
      const e = add(new THREE.SphereGeometry(0.1, 20, 14), wood, 0, 0.1, 0); e.scale.set(1, 1.35, 0.5);
      add(new THREE.CylinderGeometry(0.066, 0.066, 0.12, 20), grip, 0, 1.75, 0).scale.z = 0.76;
      break;
    }
    case 'jug': {
      // Lip at the origin, body to the right of it; tips about the lip.
      const body = new THREE.Group(); body.position.set(0.36, -0.52, 0); g.add(body);
      add(lathe([[0, 0], [0.27, 0], [0.31, 0.06], [0.3, 0.34], [0.33, 0.56], [0.31, 0.56], [0.28, 0.34], [0.285, 0.07], [0, 0.03]]), glass, 0, 0, 0, body).renderOrder = 5;
      moving = add(new THREE.CylinderGeometry(0.275, 0.268, 0.36, 36), tint, 0, 0.23, 0, body);
      const lip = add(new THREE.ConeGeometry(0.1, 0.16, 20, 1, true, 0, Math.PI), glass, -0.32, 0.5, 0, body); lip.rotation.set(Math.PI, Math.PI / 2, 0);
      const h = add(new THREE.TorusGeometry(0.15, 0.032, 10, 28, Math.PI), grip, 0.31, 0.3, 0, body); h.rotation.z = -Math.PI / 2;
      add(new THREE.TorusGeometry(0.322, 0.014, 8, 40), white, 0, 0.56, 0, body).rotation.x = Math.PI / 2;
      break;
    }
    case 'palette': {
      const s = new THREE.Shape(); s.absellipse(0, 0, 0.62, 0.46, 0, Math.PI * 2, false, 0);
      const hole = new THREE.Path(); hole.absellipse(0.34, -0.2, 0.09, 0.075, 0, Math.PI * 2, false, 0); s.holes.push(hole);
      const geo = new THREE.ExtrudeGeometry(s, { depth: 0.04, bevelEnabled: true, bevelThickness: 0.012, bevelSize: 0.012, bevelSegments: 3, curveSegments: 40 });
      const p = add(geo, wood, 0, 0.05, 0); p.rotation.x = -Math.PI / 2;
      ['#ff5f86', '#ffc21a', '#5fb4ff', '#6dcf7a', '#8f6be0', '#ffffff'].forEach((c, i) => { const a = 0.75 + i * 0.78, b = add(new THREE.SphereGeometry(0.095, 20, 14), PM({ color: c, roughness: 0.25, clearcoat: 0.8 }), Math.cos(a) * 0.42, 0.115, -Math.sin(a) * 0.29); b.scale.y = 0.38; });
      break;
    }
    case 'dropper': {
      add(lathe([[0.012, 0], [0.03, 0.14], [0.055, 0.22], [0.055, 0.78], [0.05, 0.78], [0.05, 0.22], [0.024, 0.14], [0.006, 0]], 24), glass).renderOrder = 5;
      add(new THREE.CylinderGeometry(0.046, 0.03, 0.42, 20), tint, 0, 0.36, 0);
      const bulb = add(new THREE.SphereGeometry(0.11, 24, 18), grip, 0, 0.95, 0); bulb.scale.y = 1.35; moving = bulb;
      add(new THREE.CylinderGeometry(0.072, 0.072, 0.07, 24), white, 0, 0.8, 0);
      break;
    }
    case 'syringe': {
      add(new THREE.CylinderGeometry(0.012, 0.009, 0.62, 10), steel, 0, 0.31, 0);
      add(new THREE.CylinderGeometry(0.06, 0.03, 0.09, 20), white, 0, 0.65, 0);
      add(new THREE.CylinderGeometry(0.115, 0.115, 0.66, 32, 1, true), glass, 0, 1.02, 0).renderOrder = 5;
      add(new THREE.CylinderGeometry(0.105, 0.105, 0.5, 32), tint, 0, 0.95, 0);
      add(new THREE.TorusGeometry(0.15, 0.022, 8, 32), grip, 0, 1.35, 0).rotation.x = Math.PI / 2;
      moving = new THREE.Group(); g.add(moving);
      add(new THREE.CylinderGeometry(0.1, 0.1, 0.05, 28), grip, 0, 1.22, 0, moving);
      add(new THREE.CylinderGeometry(0.03, 0.03, 0.5, 14), white, 0, 1.47, 0, moving);
      add(new THREE.CylinderGeometry(0.13, 0.13, 0.04, 28), grip, 0, 1.73, 0, moving);
      break;
    }
    case 'bag': {
      add(lathe([[0.028, 0], [0.075, 0.22], [0.068, 0.22], [0.02, 0.01]], 10), steel);
      moving = add(lathe([[0.075, 0.2], [0.2, 0.55], [0.27, 0.85], [0.23, 1.08], [0.1, 1.2], [0.05, 1.22]], 28), tint);
      const cloth = PM({ color: 0xffffff, roughness: 0.7, sheen: 0.6, side: THREE.DoubleSide });
      add(lathe([[0.05, 1.2], [0.1, 1.3], [0.2, 1.46], [0.17, 1.5]], 14), cloth);
      add(new THREE.TorusGeometry(0.075, 0.025, 8, 24), grip, 0, 1.22, 0).rotation.x = Math.PI / 2;
      break;
    }
    case 'spatula': {
      const s = new THREE.Shape(); s.moveTo(-0.2, 0); s.quadraticCurveTo(0, -0.05, 0.2, 0); s.lineTo(0.13, 0.52); s.lineTo(-0.13, 0.52); s.closePath();
      const b = new THREE.ExtrudeGeometry(s, { depth: 0.012, bevelEnabled: true, bevelThickness: 0.004, bevelSize: 0.004, bevelSegments: 1 }); b.translate(0, 0, -0.006);
      add(b, steel); add(new THREE.BoxGeometry(0.34, 0.05, 0.03), tint, 0, 0.035, 0.012);
      add(new THREE.CapsuleGeometry(0.06, 0.55, 6, 16), wood, 0, 0.86, 0);
      break;
    }
    case 'brush': case 'paintbrush': {
      const k = kind === 'brush' ? 1 : 0.55;
      const hair = add(lathe([[0.004, 0], [0.09 * k, 0.12], [0.12 * k, 0.26], [0.1 * k, 0.34]], 24), tint); if (kind === 'brush') hair.scale.z = 0.5;
      const f = add(new THREE.CylinderGeometry(0.085 * k, 0.1 * k, 0.14, 24), steel, 0, 0.4, 0); if (kind === 'brush') f.scale.z = 0.55;
      add(lathe([[0, 0.46], [0.07 * k, 0.47], [0.085 * k, 0.75], [0.05 * k, 1.35], [0.03 * k, 1.5], [0, 1.52]], 24), kind === 'brush' ? wood : grip);
      break;
    }
    case 'tweezers': {
      for (const s of [-1, 1]) {
        const b = add(new THREE.CylinderGeometry(0.03, 0.009, 1.15, 10), steel, s * 0.07, 0.57, 0); b.rotation.z = -s * 0.09; b.scale.z = 0.6;
        add(new THREE.SphereGeometry(0.035, 12, 8), steel, s * 0.12, 1.14, 0);
      }
      add(new THREE.CapsuleGeometry(0.05, 0.2, 6, 12), grip, 0, 1.18, 0).rotation.z = Math.PI / 2;
      break;
    }
    case 'knife': {
      const s = new THREE.Shape(); s.moveTo(0, 0); s.quadraticCurveTo(0.17, 0.12, 0.17, 0.4); s.lineTo(0.17, 0.92); s.lineTo(-0.03, 0.92); s.closePath();
      const b = new THREE.ExtrudeGeometry(s, { depth: 0.012, bevelEnabled: true, bevelThickness: 0.004, bevelSize: 0.004, bevelSegments: 1 }); b.translate(0, 0, -0.006);
      add(b, steel); add(new THREE.CapsuleGeometry(0.062, 0.42, 6, 16), grip, 0.07, 1.2, 0).scale.z = 0.75;
      break;
    }
    case 'mold': {
      // Two halves of a silicone block, one laid open: the hollow is a ball.
      for (const s of [-1, 1]) {
        const half = new THREE.Group(); half.position.set(s * 0.5, 0, 0); half.rotation.y = s * -0.5; g.add(half);
        const sh = new THREE.Shape(); sh.moveTo(-0.44, 0); sh.lineTo(0.44, 0); sh.lineTo(0.44, 0.92); sh.lineTo(-0.44, 0.92); sh.closePath();
        const h = new THREE.Path(); h.absarc(0, 0.46, 0.32, 0, Math.PI * 2, false); sh.holes.push(h);
        const geo = new THREE.ExtrudeGeometry(sh, { depth: 0.2, bevelEnabled: true, bevelThickness: 0.03, bevelSize: 0.03, bevelSegments: 3, curveSegments: 40 });
        add(geo, grip, 0, 0.03, -0.1, half);
        const cup = add(new THREE.SphereGeometry(0.33, 32, 20, 0, Math.PI * 2, 0, Math.PI / 2), PM({ color: 0xffc3d0, roughness: 0.5, side: THREE.DoubleSide }), 0, 0.49, 0.13, half); cup.rotation.x = -Math.PI / 2; cup.scale.y = 0.62;
      }
      break;
    }
    case 'roller': {
      moving = new THREE.Group(); moving.position.y = 0.15; g.add(moving);
      add(new THREE.CylinderGeometry(0.15, 0.15, 0.72, 36), tint, 0, 0, 0, moving).rotation.z = Math.PI / 2;
      for (let i = 0; i < 6; i++) { const a = (i / 6) * Math.PI * 2; add(new THREE.BoxGeometry(0.7, 0.01, 0.02), white, 0, Math.cos(a) * 0.15, Math.sin(a) * 0.15, moving).rotation.x = a; }
      const wire = new THREE.CatmullRomCurve3([[0.36, 0.15, 0], [0.47, 0.15, 0], [0.47, 0.42, 0], [0, 0.52, 0], [0, 0.72, 0]].map((p) => new THREE.Vector3(...p)), false, 'catmullrom', 0.15);
      add(new THREE.TubeGeometry(wire, 40, 0.022, 10), steel); add(new THREE.CapsuleGeometry(0.066, 0.5, 6, 16), grip, 0, 1.02, 0);
      break;
    }
    case 'spray': case 'airbrush': {
      const y = 0.42;
      add(new THREE.CylinderGeometry(0.03, 0.02, 0.1, 16), steel, 0, y, 0);
      if (kind === 'spray') {
        add(lathe([[0, 0.5], [0.09, 0.5], [0.17, 0.62], [0.18, 1.25], [0.17, 1.29], [0, 1.29]]), tint); add(new THREE.CylinderGeometry(0.07, 0.07, 0.1, 24), white, 0, 0.5, 0);
        add(new THREE.CylinderGeometry(0.183, 0.183, 0.2, 36), white, 0, 0.92, 0);
      } else {
        add(new THREE.CapsuleGeometry(0.05, 0.75, 6, 16), steel, 0, 0.88, 0); add(lathe([[0, 0], [0.05, 0.02], [0.12, 0.16], [0.12, 0.2], [0, 0.2]], 24), tint, 0.13, 0.72, 0).rotation.z = -0.5;
        add(new THREE.CapsuleGeometry(0.02, 0.08, 4, 8), grip, -0.07, 0.95, 0);
      }
      moving = new THREE.Mesh(new THREE.ConeGeometry(0.2, 0.4, 28, 1, true), new THREE.MeshBasicMaterial({ color: 0xff8fa6, transparent: true, opacity: 0.22, depthWrite: false, side: THREE.DoubleSide }));
      moving.position.y = 0.2; moving.visible = false; g.add(moving);
      break;
    }
    case 'lamp': {
      // Hangs over the toy, shining down (-y).
      add(lathe([[0.1, 0.34], [0.16, 0.32], [0.46, 0.04], [0.48, 0], [0.45, 0], [0.42, 0.04], [0.12, 0.28], [0.1, 0.28]]), PM({ color: 0xcdb8ff, roughness: 0.35, clearcoat: 0.7, side: THREE.DoubleSide }));
      moving = add(new THREE.SphereGeometry(0.18, 28, 18), new THREE.MeshStandardMaterial({ color: 0xe7dcff, emissive: 0x8a5cff, emissiveIntensity: 0.35 }), 0, 0.14, 0);
      add(new THREE.CapsuleGeometry(0.055, 0.3, 6, 16), grip, 0, 0.52, 0);
      break;
    }
    case 'sponge': add(new THREE.BoxGeometry(0.42, 0.18, 0.28, 4, 2, 3), PM({ color: 0xffe28a, roughness: 0.95 }), 0, 0.1, 0); add(new THREE.BoxGeometry(0.42, 0.06, 0.28), PM({ color: 0x8fd6b8, roughness: 0.95 }), 0, 0.22, 0); break;
    case 'stamp': {
      add(new THREE.CylinderGeometry(0.15, 0.15, 0.05, 32), tint, 0, 0.025, 0); add(lathe([[0, 0.05], [0.15, 0.05], [0.13, 0.12], [0.05, 0.22], [0.06, 0.4], [0.11, 0.52], [0.09, 0.62], [0, 0.65]], 28), wood);
      break;
    }
    case 'funnel': add(lathe([[0.05, -0.1], [0.055, 0.06], [0.24, 0.26], [0.25, 0.26], [0.07, 0.05], [0.065, -0.1]], 32), white); break;
  }
  return { group: g, tint, moving };
}

export function disposeProp(p: Prop): void { p.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) { m.geometry.dispose(); (m.material as THREE.Material).dispose(); } }); p.tint.dispose(); }
