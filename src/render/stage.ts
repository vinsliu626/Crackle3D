// Scene, camera, lights and the healing workbench. WebGL2 through three's WebGLRenderer.
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import type { Ray } from '../physics/tools';
import type { Quality } from '../physics/world';

export interface GfxProfile {
  pixelRatio: number; shadowMap: number; shadowRadius: number; transmission: boolean; walls: boolean; antialias: boolean;
}
export const GFX: Record<Quality, GfxProfile> = {
  low: { pixelRatio: 1, shadowMap: 512, shadowRadius: 3, transmission: false, walls: true, antialias: false },
  medium: { pixelRatio: 1.5, shadowMap: 1024, shadowRadius: 4, transmission: false, walls: true, antialias: true },
  high: { pixelRatio: 2, shadowMap: 2048, shadowRadius: 5, transmission: true, walls: true, antialias: true },
  ultra: { pixelRatio: 2.5, shadowMap: 4096, shadowRadius: 6, transmission: true, walls: true, antialias: true },
};

export class Stage {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(32, 1, 0.05, 60);
  readonly key = new THREE.DirectionalLight(0xfff1e0, 2.4);
  readonly rim = new THREE.DirectionalLight(0xd8e8ff, 1.1);
  readonly hemi = new THREE.HemisphereLight(0xfff6ee, 0xf2c9c0, 0.75);
  readonly root = new THREE.Group();
  /** Orbit camera around the toy (radians, units). */
  orbit = { yaw: 0, pitch: 0.5, dist: 6.4, tx: 0, ty: 0.85, tz: 0 };
  private orbitGoal = { yaw: 0, pitch: 0.5, dist: 6.4 };
  quality: Quality = 'high';
  /** Adaptive resolution: render scale applied on top of the profile's pixel ratio. */
  scale = 1;
  private frameMs: number[] = [];
  private blob: THREE.Mesh;
  private canvas: HTMLCanvasElement;
  /** Screen-space framing shift (fractions of the viewport): +x moves the toy right, +y up. */
  private shift = { x: 0, y: 0 };

  constructor(canvas: HTMLCanvasElement, quality: Quality) {
    this.canvas = canvas;
    const gl = canvas.getContext('webgl2', { antialias: GFX[quality].antialias, alpha: true, powerPreference: 'high-performance' });
    if (!gl) throw new Error('WebGL2 不可用');
    this.renderer = new THREE.WebGLRenderer({ canvas, context: gl, antialias: GFX[quality].antialias, alpha: true });
    const r = this.renderer;
    r.outputColorSpace = THREE.SRGBColorSpace;
    r.toneMapping = THREE.ACESFilmicToneMapping;
    r.toneMappingExposure = 1.02;
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFShadowMap;
    r.setClearColor(0x000000, 0);
    r.localClippingEnabled = true; // the cross-section

    const pm = new THREE.PMREMGenerator(r);
    this.scene.environment = pm.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environmentIntensity = 0.55;
    pm.dispose();

    this.key.position.set(-2.6, 5.2, 3.4);
    this.key.castShadow = true;
    const sc = this.key.shadow.camera as THREE.OrthographicCamera;
    sc.left = -2.6; sc.right = 2.6; sc.top = 2.6; sc.bottom = -2.6; sc.near = 1; sc.far = 14;
    this.key.shadow.bias = -0.0006;
    this.key.shadow.normalBias = 0.02;
    this.rim.position.set(2.5, 2.2, -3.5);
    this.scene.add(this.key, this.key.target, this.rim, this.hemi, this.root);

    this.buildBench();
    this.blob = this.makeContactBlob();
    this.scene.add(this.blob);
    this.setQuality(quality);
    this.resize();
  }

  setQuality(q: Quality): void {
    this.quality = q;
    const p = GFX[q];
    this.key.shadow.mapSize.set(p.shadowMap, p.shadowMap);
    this.key.shadow.radius = p.shadowRadius;
    if (this.key.shadow.map) { this.key.shadow.map.dispose(); this.key.shadow.map = null; }
    this.scale = 1;
    this.resize();
  }

  resize(): void {
    const w = this.canvas.clientWidth || window.innerWidth, h = this.canvas.clientHeight || window.innerHeight;
    const pr = Math.min(window.devicePixelRatio || 1, GFX[this.quality].pixelRatio) * this.scale;
    this.renderer.setPixelRatio(Math.max(0.5, pr));
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / Math.max(1, h);
    // Portrait screens: widen the view so the toy stays inside the frame.
    this.camera.fov = this.camera.aspect < 0.8 ? 44 : 32;
    this.applyShift(w, h);
  }

  /** Keeps the toy clear of menus and panels by shifting the projection window (rays stay exact). */
  setShift(x: number, y: number): void {
    this.shift = { x, y };
    this.applyShift(this.canvas.clientWidth || window.innerWidth, this.canvas.clientHeight || window.innerHeight);
  }

  private applyShift(w: number, h: number): void {
    if (this.shift.x || this.shift.y) this.camera.setViewOffset(w, h, -this.shift.x * w, this.shift.y * h, w, h);
    else this.camera.clearViewOffset();
    this.camera.updateProjectionMatrix();
  }

  /** Called once per rendered frame with the measured frame time; adjusts resolution, never physics. */
  adapt(ms: number): void {
    this.frameMs.push(ms);
    if (this.frameMs.length < 45) return;
    const avg = this.frameMs.reduce((a, b) => a + b, 0) / this.frameMs.length;
    this.frameMs.length = 0;
    const old = this.scale;
    if (avg > 21 && this.scale > 0.55) this.scale = Math.max(0.55, this.scale - 0.12);
    else if (avg < 13 && this.scale < 1) this.scale = Math.min(1, this.scale + 0.08);
    if (old !== this.scale) this.resize();
  }

  rotate(dYaw: number, dPitch: number): void {
    this.orbitGoal.yaw += dYaw;
    this.orbitGoal.pitch = Math.min(1.25, Math.max(0.08, this.orbitGoal.pitch + dPitch));
  }
  zoom(f: number): void { this.orbitGoal.dist = Math.min(10, Math.max(3, this.orbitGoal.dist * f)); }
  /** Turns the view to a height and distance, keeping the side it is seen from. */
  goTo(pitch: number, dist: number): void { this.orbitGoal.pitch = pitch; this.orbitGoal.dist = dist; }
  /** Puts the toy (and its shadow) away, or back on the mat. */
  toyShown(on: boolean): void { this.root.visible = on; this.blob.visible = on; }
  resetView(): void { this.orbitGoal = { yaw: 0, pitch: 0.5, dist: 6.4 }; }

  /** Eases the camera toward its goal and follows the toy's centre gently. */
  updateCamera(dt: number, focus: [number, number, number] | null): void {
    const o = this.orbit, g = this.orbitGoal, k = 1 - Math.exp(-dt * 12);
    o.yaw += (g.yaw - o.yaw) * k; o.pitch += (g.pitch - o.pitch) * k; o.dist += (g.dist - o.dist) * k;
    if (focus) {
      const kf = 1 - Math.exp(-dt * 2.5);
      o.tx += (focus[0] - o.tx) * kf; o.tz += (focus[2] - o.tz) * kf;
      o.ty += (Math.max(0.6, focus[1]) - o.ty) * kf;
    }
    const cp = Math.cos(o.pitch);
    this.camera.position.set(o.tx + Math.sin(o.yaw) * cp * o.dist, o.ty + Math.sin(o.pitch) * o.dist, o.tz + Math.cos(o.yaw) * cp * o.dist);
    this.camera.lookAt(o.tx, o.ty, o.tz);
  }

  /** World-space ray through a client pixel. */
  ray(clientX: number, clientY: number): Ray {
    const rect = this.canvas.getBoundingClientRect();
    const nx = ((clientX - rect.left) / rect.width) * 2 - 1, ny = -((clientY - rect.top) / rect.height) * 2 + 1;
    const v = new THREE.Vector3(nx, ny, 0.5).unproject(this.camera);
    const o = this.camera.position;
    const d = v.sub(o).normalize();
    return { ox: o.x, oy: o.y, oz: o.z, dx: d.x, dy: d.y, dz: d.z };
  }

  /** Horizontal camera right vector (for the two-sided squeeze). */
  right(): [number, number] { return [Math.cos(this.orbit.yaw), -Math.sin(this.orbit.yaw)]; }
  forward(): [number, number, number] {
    const d = new THREE.Vector3(); this.camera.getWorldDirection(d); return [d.x, d.y, d.z];
  }

  /** Soft ambient-occlusion blob under the toy (contact shadow), scaled by footprint and contact. */
  updateBlob(cx: number, cz: number, radius: number, strength: number): void {
    this.blob.position.set(cx, 0.003, cz);
    this.blob.scale.setScalar(Math.max(0.3, radius) * 2.6);
    (this.blob.material as THREE.MeshBasicMaterial).opacity = 0.55 * strength;
  }

  render(): void { this.renderer.render(this.scene, this.camera); }

  /**
   * Compiles the shaders an object needs to be drawn in this scene, before it is added to it. With
   * KHR_parallel_shader_compile the browser compiles them off the main thread and this resolves once they are
   * linked; drawing the object then does not block on compilation. Resolves after `timeoutMs` at the latest.
   */
  precompile(obj: THREE.Object3D, timeoutMs = 1500): Promise<void> {
    let timer = 0;
    const done = this.renderer.compileAsync(obj, this.camera, this.scene).then(() => {}, () => {});
    const late = new Promise<void>((resolve) => { timer = window.setTimeout(resolve, timeoutMs); });
    return Promise.race([done, late]).finally(() => clearTimeout(timer));
  }

  private buildBench(): void {
    // Table: warm pale wood with a subtle procedural grain.
    const wood = new THREE.CanvasTexture(grainCanvas());
    wood.colorSpace = THREE.SRGBColorSpace;
    wood.wrapS = wood.wrapT = THREE.RepeatWrapping;
    wood.repeat.set(2, 2);
    const table = new THREE.Mesh(new THREE.CircleGeometry(9, 64), new THREE.MeshStandardMaterial({ color: 0xf3dfcf, map: wood, roughness: 0.78 }));
    table.rotation.x = -Math.PI / 2;
    table.position.y = -0.032;
    table.receiveShadow = true;
    this.scene.add(table);
    // Soft silicone work mat (the toy sinks into it a little: see SoftBody.solveTable).
    const shape = roundedRect(4.4, 3.4, 0.45);
    const geo = new THREE.ExtrudeGeometry(shape, { depth: 0.03, bevelEnabled: true, bevelThickness: 0.012, bevelSize: 0.03, bevelSegments: 4, curveSegments: 10 });
    geo.rotateX(-Math.PI / 2);
    geo.translate(0, -0.042, 0);
    const matTex = new THREE.CanvasTexture(matCanvas());
    matTex.colorSpace = THREE.SRGBColorSpace;
    const uv = geo.getAttribute('position');
    const uvs = new Float32Array(uv.count * 2);
    for (let i = 0; i < uv.count; i++) { uvs[i * 2] = uv.getX(i) / 4.4 + 0.5; uvs[i * 2 + 1] = uv.getZ(i) / 3.4 + 0.5; }
    geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    const mat = new THREE.Mesh(geo, new THREE.MeshPhysicalMaterial({ color: 0xffffff, map: matTex, roughness: 0.62, sheen: 0.4, sheenColor: new THREE.Color(0xffe8ef), sheenRoughness: 0.8 }));
    mat.receiveShadow = true;
    this.scene.add(mat);
    // A ceramic cup of tools and a glitter jar at the edge of the mat (static props, no physics).
    const cup = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.27, 0.62, 40, 1, true), new THREE.MeshPhysicalMaterial({ color: 0xbfe3e0, roughness: 0.35, clearcoat: 0.8, side: THREE.DoubleSide }));
    cup.position.set(-2.75, 0.28, -1.5);
    cup.castShadow = cup.receiveShadow = true;
    const cupBase = new THREE.Mesh(new THREE.CircleGeometry(0.27, 40), cup.material);
    cupBase.rotation.x = -Math.PI / 2; cupBase.position.set(-2.75, -0.02, -1.5);
    this.scene.add(cup, cupBase);
    const tools = [[0xf7b2c4, 0.1, 0.2], [0xfde2a6, -0.12, -0.18], [0xb9d8ff, 0.05, -0.05]];
    for (const [c, ax, az] of tools) {
      const stick = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 1.1, 12), new THREE.MeshStandardMaterial({ color: c as number, roughness: 0.5 }));
      stick.position.set(-2.75 + (ax as number), 0.62, -1.5 + (az as number));
      stick.rotation.set((az as number) * 1.2, 0, -(ax as number) * 1.4);
      stick.castShadow = true;
      const tip = new THREE.Mesh(new THREE.SphereGeometry(0.075, 16, 12), new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.4 }));
      tip.position.set(0, 0.56, 0);
      stick.add(tip);
      this.scene.add(stick);
    }
    const jar = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.2, 0.34, 32), new THREE.MeshPhysicalMaterial({ color: 0xffffff, roughness: 0.08, transmission: 0, transparent: true, opacity: 0.38, clearcoat: 1 }));
    jar.position.set(2.7, 0.15, -1.35);
    const glitter = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.18, 0.18, 32), new THREE.MeshStandardMaterial({ color: 0xffc6e0, metalness: 0.8, roughness: 0.25 }));
    glitter.position.set(2.7, 0.08, -1.35);
    const lid = new THREE.Mesh(new THREE.CylinderGeometry(0.215, 0.215, 0.08, 32), new THREE.MeshStandardMaterial({ color: 0xf6a6b8, roughness: 0.4 }));
    lid.position.set(2.7, 0.36, -1.35);
    for (const m of [jar, glitter, lid]) { m.castShadow = true; this.scene.add(m); }
  }

  private makeContactBlob(): THREE.Mesh {
    const c = document.createElement('canvas');
    c.width = c.height = 128;
    const g = c.getContext('2d')!;
    const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    grad.addColorStop(0, 'rgba(70,40,50,0.9)');
    grad.addColorStop(0.45, 'rgba(70,40,50,0.35)');
    grad.addColorStop(1, 'rgba(70,40,50,0)');
    g.fillStyle = grad; g.fillRect(0, 0, 128, 128);
    const tex = new THREE.CanvasTexture(c);
    const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, opacity: 0.5 }));
    m.rotation.x = -Math.PI / 2;
    m.renderOrder = 1;
    return m;
  }

  dispose(): void { this.renderer.dispose(); }
}

function roundedRect(w: number, h: number, r: number): THREE.Shape {
  const s = new THREE.Shape(), x = -w / 2, y = -h / 2;
  s.moveTo(x + r, y); s.lineTo(x + w - r, y); s.quadraticCurveTo(x + w, y, x + w, y + r);
  s.lineTo(x + w, y + h - r); s.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  s.lineTo(x + r, y + h); s.quadraticCurveTo(x, y + h, x, y + h - r);
  s.lineTo(x, y + r); s.quadraticCurveTo(x, y, x + r, y);
  return s;
}

function grainCanvas(): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = c.height = 512;
  const g = c.getContext('2d')!;
  g.fillStyle = '#f6e6d6'; g.fillRect(0, 0, 512, 512);
  for (let i = 0; i < 140; i++) {
    const y = Math.random() * 512, a = 0.03 + Math.random() * 0.05;
    g.strokeStyle = `rgba(170,120,90,${a})`;
    g.lineWidth = 1 + Math.random() * 3;
    g.beginPath(); g.moveTo(0, y);
    for (let x = 0; x <= 512; x += 32) g.lineTo(x, y + Math.sin(x * 0.02 + i) * 4);
    g.stroke();
  }
  return c;
}

function matCanvas(): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = 1024; c.height = 792;
  const g = c.getContext('2d')!;
  g.fillStyle = '#ffe4ea'; g.fillRect(0, 0, c.width, c.height);
  // Cutting-mat grid, soft and low contrast.
  g.strokeStyle = 'rgba(255,255,255,0.55)';
  g.lineWidth = 2;
  for (let x = 0; x < c.width; x += 46) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, c.height); g.stroke(); }
  for (let y = 0; y < c.height; y += 46) { g.beginPath(); g.moveTo(0, y); g.lineTo(c.width, y); g.stroke(); }
  g.strokeStyle = 'rgba(232,150,170,0.35)';
  g.lineWidth = 3;
  g.beginPath(); g.arc(c.width / 2, c.height / 2, 240, 0, Math.PI * 2); g.stroke();
  g.fillStyle = 'rgba(232,150,170,0.45)';
  g.font = '28px sans-serif';
  g.fillText('CRACKLE · 脆脆工坊', 40, c.height - 40);
  return c;
}
