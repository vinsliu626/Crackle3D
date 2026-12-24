// Draws the decorations stuck on a toy (and those that have come off) where the solver says they are. Every kind is a
// small model built here from simple solids; its parts are tinted by the decoration's colour or keep their own.
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { DECOR_KINDS, type DecorKind } from '../game/recipe';
import { DECOR } from '../game/decorkinds';
import { hexRGB } from '../physics/materials';
import type { DecorView as DecorState } from '../physics/toystate';
import { lin } from './patterns';

type Part = [THREE.BufferGeometry, string?];
/** Colour of parts that take the decoration's own colour. */
const TINT = '#ffffff';

/** One model from parts; a part without a colour is tinted. Local axes: z out of the surface, y up, 1 = the kind's size. */
function model(parts: Part[], scale: number): THREE.BufferGeometry {
  const list = parts.map(([g, c]) => {
    const q = g.index ? g.toNonIndexed() : g, n = q.getAttribute('position').count, col = new Float32Array(n * 3), rgb = lin(hexRGB(c ?? TINT));
    for (let i = 0; i < n; i++) col.set(rgb, i * 3);
    q.setAttribute('color', new THREE.BufferAttribute(col, 3));
    // How much of the instance colour a part takes.
    q.setAttribute('aTint', new THREE.BufferAttribute(new Float32Array(n).fill(c ? 0 : 1), 1));
    for (const k of Object.keys(q.attributes)) if (!['position', 'normal', 'color', 'aTint'].includes(k)) q.deleteAttribute(k);
    return q;
  });
  const out = mergeGeometries(list)!;
  out.scale(scale, scale, scale);
  return out;
}
const outline = (pts: [number, number][]): THREE.Shape => new THREE.Shape(pts.map(([x, y]) => new THREE.Vector2(x, y)));
const slab = (s: THREE.Shape, depth: number, bevel = 0.08): THREE.BufferGeometry => {
  const g = new THREE.ExtrudeGeometry(s, { depth: Math.max(0.001, depth - bevel * 2), bevelEnabled: bevel > 0, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 2, curveSegments: 10, steps: 1 });
  g.translate(0, 0, bevel);
  return g;
};
const ball = (r: number, x = 0, y = 0, z = 0, sx = 1, sy = 1, sz = 1, w = 16): THREE.BufferGeometry => new THREE.SphereGeometry(r, w, Math.round(w * 0.7)).scale(sx, sy, sz).translate(x, y, z);

export const MODELS: Record<DecorKind, () => THREE.BufferGeometry> = {
  star: () => model([[slab(outline(Array.from({ length: 10 }, (_, i) => { const a = (i / 10) * Math.PI * 2 + Math.PI / 2, r = i % 2 ? 0.42 : 0.92; return [Math.cos(a) * r, Math.sin(a) * r]; })), 0.42, 0.1)]], DECOR.star.size),
  heart: () => {
    const s = new THREE.Shape();
    s.moveTo(0, -0.85); s.bezierCurveTo(-0.35, -0.5, -0.95, -0.05, -0.92, 0.35); s.bezierCurveTo(-0.88, 0.85, -0.25, 0.95, 0, 0.42); s.bezierCurveTo(0.25, 0.95, 0.88, 0.85, 0.92, 0.35); s.bezierCurveTo(0.95, -0.05, 0.35, -0.5, 0, -0.85);
    return model([[slab(s, 0.5, 0.14)]], DECOR.heart.size);
  },
  flower: () => model([...Array.from({ length: 5 }, (_, i): Part => { const a = (i / 5) * Math.PI * 2 + Math.PI / 2; return [ball(0.42, Math.cos(a) * 0.55, Math.sin(a) * 0.55, 0.12, 1, 1, 0.3, 12)]; }), [ball(0.3, 0, 0, 0.18, 1, 1, 0.6, 12), '#ffd75e']], DECOR.flower.size),
  bow: () => {
    const loop = (s: number): Part[] => [[ball(0.5, s * 0.52, 0.12, 0.22, 1, 0.72, 0.45, 14)], [ball(0.16, s * 0.55, 0.12, 0.42, 1.3, 0.5, 0.25, 10), '#ffffff'], [slab(outline([[s * 0.06, -0.05], [s * 0.62, -0.82], [s * 0.3, -0.78], [s * 0.18, -0.9], [-s * 0.02, -0.08]]), 0.14, 0.03)]];
    return model([...loop(1), ...loop(-1), [ball(0.24, 0, 0.1, 0.28, 0.9, 1.1, 0.8, 12)]], DECOR.bow.size);
  },
  fruit: () => {
    // A citrus slice: rind, white, and eight segments.
    const seg: Part[] = Array.from({ length: 8 }, (_, i): Part => {
      const a0 = (i / 8) * Math.PI * 2 + 0.07, a1 = ((i + 1) / 8) * Math.PI * 2 - 0.07, s = new THREE.Shape();
      const m = (a0 + a1) / 2;
      s.moveTo(Math.cos(m) * 0.1, Math.sin(m) * 0.1); s.lineTo(Math.cos(a0) * 0.76, Math.sin(a0) * 0.76); s.absarc(0, 0, 0.76, a0, a1, false); s.lineTo(Math.cos(m) * 0.1, Math.sin(m) * 0.1);
      return [slab(s, 0.4, 0.03)];
    });
    return model([[new THREE.CylinderGeometry(0.98, 0.98, 0.3, 36).rotateX(Math.PI / 2).translate(0, 0, 0.16)], [new THREE.CylinderGeometry(0.88, 0.88, 0.33, 36).rotateX(Math.PI / 2).translate(0, 0, 0.18), '#fff6e2'], ...seg], DECOR.fruit.size);
  },
  sprinkle: () => model([[new THREE.CapsuleGeometry(0.25, 1.4, 6, 10).translate(0, 0, 0.25)]], DECOR.sprinkle.size),
  pearl: () => model([[ball(1, 0, 0, 0.8, 1, 1, 1, 22)]], DECOR.pearl.size),
  bead: () => model([[new THREE.TorusGeometry(0.66, 0.4, 12, 22).translate(0, 0, 0.4)]], DECOR.bead.size),
  crystal: () => {
    const point = (x: number, y: number, h: number, r: number, tilt: number, turn: number): Part => {
      const g = mergeGeometries([new THREE.CylinderGeometry(r, r * 0.86, h, 6).toNonIndexed(), new THREE.ConeGeometry(r, r * 1.5, 6).translate(0, h / 2 + r * 0.75, 0).toNonIndexed()])!;
      g.rotateX(Math.PI / 2).translate(0, 0, h / 2).rotateX(tilt).rotateZ(turn).translate(x, y, 0);
      g.computeVertexNormals();
      return [g];
    };
    return model([point(0, 0, 0.95, 0.3, 0.05, 0), point(0.3, 0.1, 0.55, 0.2, -0.5, 1.9), point(-0.3, 0.05, 0.5, 0.19, -0.55, -1.7), point(0.05, -0.32, 0.42, 0.17, 0.6, 0.1)], DECOR.crystal.size);
  },
  glitter: () => model([[new THREE.CylinderGeometry(1, 1, 0.16, 6).rotateX(Math.PI / 2).translate(0, 0, 0.1)]], DECOR.glitter.size),
  eyes: () => model([[ball(1, 0, 0, 0.12, 1, 1.05, 0.45, 24)], [ball(0.72, 0, -0.02, 0.3, 1, 1.12, 0.42, 20), '#2b1d22'], [ball(0.24, -0.24, 0.32, 0.56, 1, 1, 0.35, 10), '#ffffff'], [ball(0.12, 0.24, -0.26, 0.56, 1, 1, 0.35, 8), '#ffffff']], DECOR.eyes.size),
  smile: () => model([
    [new THREE.TorusGeometry(0.38, 0.075, 8, 22, Math.PI).rotateZ(Math.PI).translate(0, -0.05, 0.08), '#4a2a30'],
    [ball(0.13, -0.6, 0.28, 0.06, 1, 1.25, 0.5, 12), '#4a2a30'], [ball(0.13, 0.6, 0.28, 0.06, 1, 1.25, 0.5, 12), '#4a2a30'],
    [ball(0.17, -0.82, -0.12, 0.04, 1.2, 0.7, 0.25, 10), '#ff9fb4'], [ball(0.17, 0.82, -0.12, 0.04, 1.2, 0.7, 0.25, 10), '#ff9fb4'],
  ], DECOR.smile.size),
  // An ear stands up out of the surface: its length is along z, its broad side looks ahead on the sides of a head.
  ears: () => model([[ball(0.68, 0, 0, 0.45, 0.4, 1, 1.2, 22)], [ball(0.44, 0.17, 0, 0.5, 0.32, 1, 1.2, 16), '#ff8fab'], [ball(0.44, -0.17, 0, 0.5, 0.32, 1, 1.2, 16), '#ff8fab']], DECOR.ears.size),
  wings: () => model([[ball(0.5, 0.05, 0.28, 0.46, 0.16, 0.62, 1.05, 14)], [ball(0.42, 0.02, -0.05, 0.38, 0.15, 0.5, 0.95, 14)], [ball(0.32, 0, -0.32, 0.26, 0.14, 0.42, 0.85, 14)]], DECOR.wings.size),
  cream: () => {
    // A piped rosette: a ribbed swirl that narrows upwards.
    const pts: number[] = [], idx: number[] = [], A = 60, R = 14;
    for (let j = 0; j <= R; j++) for (let i = 0; i <= A; i++) {
      const u = j / R, a = (i / A) * Math.PI * 2, rib = 1 + 0.16 * Math.cos(a * 7 + u * 5.5), r = Math.pow(1 - u, 0.72) * (0.95 + 0.12 * Math.sin(u * 14)) * rib;
      pts.push(Math.cos(a) * r, Math.sin(a) * r, u * 1.35);
    }
    for (let j = 0; j < R; j++) for (let i = 0; i < A; i++) { const o = j * (A + 1) + i; idx.push(o, o + 1, o + A + 1, o + 1, o + A + 2, o + A + 1); }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3)); g.setIndex(idx); g.computeVertexNormals();
    return model([[g]], DECOR.cream.size);
  },
  chip: () => model([[slab(outline([[-0.9, -0.4], [-0.3, -0.62], [0.55, -0.5], [0.95, 0.12], [0.35, 0.6], [-0.5, 0.5]]), 0.42, 0.08)]], DECOR.chip.size),
};

/** One decoration as an object of its own (the workbench: cream while it is being piped). */
export function decorModel(kind: DecorKind): THREE.Mesh { return new THREE.Mesh(MODELS[kind](), material(kind)); }

function material(kind: DecorKind): THREE.MeshPhysicalMaterial {
  const v = DECOR[kind].voice, o: THREE.MeshPhysicalMaterialParameters = { vertexColors: true, roughness: 0.42, clearcoat: 0.5, clearcoatRoughness: 0.15 };
  if (kind === 'pearl') Object.assign(o, { roughness: 0.16, clearcoat: 1, iridescence: 0.7, iridescenceIOR: 1.6 });
  else if (kind === 'crystal') Object.assign(o, { roughness: 0.06, clearcoat: 1, transparent: true, opacity: 0.82, flatShading: true, ior: 1.7, specularIntensity: 1 });
  else if (kind === 'glitter') Object.assign(o, { roughness: 0.18, metalness: 0.85, emissive: 0xffffff, emissiveIntensity: 0.12 });
  else if (kind === 'fruit') Object.assign(o, { roughness: 0.2, clearcoat: 0.9 });
  else if (v === 'felt') Object.assign(o, { roughness: 0.75, clearcoat: 0, sheen: 0.6, sheenRoughness: 0.6, sheenColor: new THREE.Color(1, 1, 1) });
  else if (v === 'cream') Object.assign(o, { roughness: 0.55, clearcoat: 0.15, sheen: 0.3 });
  const m = new THREE.MeshPhysicalMaterial(o);
  // Only the tinted parts take the colour of the decoration.
  m.onBeforeCompile = (s) => {
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nattribute float aTint;')
      .replace('#include <color_vertex>', '#include <color_vertex>\n#ifdef USE_INSTANCING_COLOR\nvColor.rgb = color.rgb * mix( vec3( 1.0 ), instanceColor.rgb, aTint );\n#endif');
  };
  m.customProgramCacheKey = () => 'decor';
  return m;
}

export class DecorView {
  readonly group = new THREE.Group();
  private meshes: { mesh: THREE.InstancedMesh; ids: Int32Array }[] = [];
  private built: readonly unknown[] | null = null;
  private readonly M = new THREE.Matrix4(); private readonly P = new THREE.Vector3(); private readonly Q = new THREE.Quaternion(); private readonly S = new THREE.Vector3();

  constructor(private readonly d: { readonly decor: DecorState }, private readonly clip?: THREE.Plane) { this.build(); }

  private build(): void {
    this.clear();
    const list = this.d.decor.placed;
    this.built = list;
    for (const kind of DECOR_KINDS) {
      const ids = list.flatMap((p, i) => (p.kind === kind ? [i] : []));
      if (!ids.length) continue;
      const mesh = new THREE.InstancedMesh(MODELS[kind](), material(kind), ids.length), c = new THREE.Color();
      ids.forEach((id, j) => mesh.setColorAt(j, c.setRGB(...lin(hexRGB(list[id].color)))));
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.castShadow = kind !== 'glitter'; mesh.receiveShadow = true; mesh.frustumCulled = false; mesh.renderOrder = 3.8;
      this.group.add(mesh); this.meshes.push({ mesh, ids: new Int32Array(ids) });
    }
  }

  update(): void {
    const d = this.d.decor;
    // Moved about in the editor: another set on the same toy.
    if (d.placed !== this.built) this.build();
    for (const { mesh, ids } of this.meshes) {
      for (let j = 0; j < ids.length; j++) {
        const i = ids[j], p = this.P.set(d.x[i * 3], d.x[i * 3 + 1], d.x[i * 3 + 2]);
        const shown = i < d.n && !(this.clip && d.state[i] === 1 && this.clip.distanceToPoint(p) < -0.02);
        this.Q.set(d.q[i * 4], d.q[i * 4 + 1], d.q[i * 4 + 2], d.q[i * 4 + 3]);
        this.S.setScalar(shown ? d.placed[i].s : 1e-5);
        // A loose one is placed by its middle, a stuck one by the face it is glued with.
        if (d.state[i] === 0) p.add(LIFT.set(0, 0, -DECOR[d.placed[i].kind].half * d.placed[i].s).applyQuaternion(this.Q));
        mesh.setMatrixAt(j, this.M.compose(p, this.Q, this.S));
      }
      mesh.instanceMatrix.needsUpdate = true;
    }
  }

  private clear(): void {
    for (const { mesh } of this.meshes) { this.group.remove(mesh); mesh.geometry.dispose(); (mesh.material as THREE.Material).dispose(); mesh.dispose(); }
    this.meshes = [];
  }
  dispose(): void { this.clear(); }
}
const LIFT = new THREE.Vector3();
