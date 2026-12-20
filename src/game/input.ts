// Pointer Events -> physical tools. Desktop: left press/hold/drag = finger, right drag = orbit,
// wheel = zoom, Space (or the squeeze button) = two-sided squeeze, Shift-drag = pinch and pull.
// Touch: one finger press / long-press / rub, two-finger pinch-in = squeeze, pinch-out = stretch,
// two-finger drag = orbit. Pressure is virtual: it builds while held (pen pressure is used when real).
import type { World } from '../physics/world';
import { FingerTool, PinchTool, SqueezeTool, Ray } from '../physics/tools';
import type { Stage } from '../render/stage';

interface Pt { id: number; x: number; y: number; x0: number; y0: number; t0: number; type: string; pressure: number }
type Mode = 'idle' | 'paint' | 'press' | 'orbit' | 'pinch' | 'squeeze' | 'two' | 'two-squeeze' | 'two-stretch' | 'two-orbit';

export class InputController {
  mode: Mode = 'idle';
  /** Current virtual pressure 0..1 (shown in the HUD). */
  pressure = 0;
  squeezeHeld = false;
  /** Touch-friendly toggle: one finger pinches and pulls instead of pressing. */
  pinchMode = false;
  /** When set (DIY shell brush), pointer strokes on the toy paint instead of pressing. */
  paint: ((x: number, y: number, z: number) => void) | null = null;
  private w: World;
  private hit = new Float64Array(3);
  private lastPaint = 0;
  enabled = true;
  /** Called on the first user gesture (audio unlock). */
  onFirstGesture: (() => void) | null = null;
  private pts = new Map<number, Pt>();
  private finger: FingerTool;
  private finger2: FingerTool;
  private squeeze: SqueezeTool;
  private pinchA: PinchTool;
  private pinchB: PinchTool;
  private holdT = 0;
  private ray: Ray | null = null;
  private ray2: Ray | null = null;
  private d0 = 0; private c0x = 0; private c0y = 0;
  private squeezeP = 0;
  private lastOrbit = { x: 0, y: 0 };
  private keySqueeze = false;
  private gestured = false;

  constructor(private canvas: HTMLCanvasElement, private stage: Stage, world: World) {
    this.w = world;
    this.finger = new FingerTool(world, 0, 0.24);
    this.finger2 = new FingerTool(world, 1, 0.24);
    this.squeeze = new SqueezeTool(world, 2, 3);
    this.pinchA = new PinchTool(world, 0);
    this.pinchB = new PinchTool(world, 1);
    canvas.style.touchAction = 'none';
    canvas.addEventListener('pointerdown', this.down);
    canvas.addEventListener('pointermove', this.move);
    canvas.addEventListener('pointerup', this.up);
    canvas.addEventListener('pointercancel', this.up);
    canvas.addEventListener('lostpointercapture', this.up);
    canvas.addEventListener('wheel', this.wheel, { passive: false });
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    window.addEventListener('keydown', this.key);
    window.addEventListener('keyup', this.key);
    window.addEventListener('blur', () => this.cancelAll());
  }

  /** Re-binds the tools after the world is reloaded with a new recipe or mold. */
  setWorld(w: World): void {
    this.cancelAll();
    this.w = w;

    this.finger = new FingerTool(w, 0, 0.24);
    this.finger2 = new FingerTool(w, 1, 0.24);
    this.squeeze = new SqueezeTool(w, 2, 3);
    this.pinchA = new PinchTool(w, 0);
    this.pinchB = new PinchTool(w, 1);
  }

  private gesture(): void {
    if (this.gestured) return;
    this.gestured = true;
    this.onFirstGesture?.();
  }

  private down = (e: PointerEvent): void => {
    if (!this.enabled) return;
    e.preventDefault();
    this.gesture();
    try { this.canvas.setPointerCapture(e.pointerId); } catch { /* synthetic or already released pointer */ }
    const p: Pt = { id: e.pointerId, x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY, t0: performance.now(), type: e.pointerType, pressure: e.pressure };
    this.pts.set(e.pointerId, p);
    if (this.pts.size === 2 && e.pointerType === 'touch') { this.beginTwo(); return; }
    if (this.pts.size > 1) return;
    if (e.pointerType === 'mouse' && e.button === 2) { this.mode = 'orbit'; this.lastOrbit = { x: e.clientX, y: e.clientY }; return; }
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const ray = this.stage.ray(e.clientX, e.clientY);
    if (this.paint) {
      if (this.paintAt(ray, true)) { this.mode = 'paint'; return; }
      this.mode = 'orbit'; this.lastOrbit = { x: e.clientX, y: e.clientY }; return;
    }
    if (this.squeezeHeld || this.keySqueeze) { this.beginSqueeze(); return; }
    if (e.shiftKey || this.pinchMode) {
      const f = this.stage.forward();
      if (this.pinchA.begin(ray, f[0], f[1], f[2])) { this.mode = 'pinch'; this.ray = ray; this.holdT = 0; return; }
    }
    if (this.finger.begin(ray)) { this.mode = 'press'; this.ray = ray; this.holdT = 0; return; }
    this.mode = 'orbit';
    this.lastOrbit = { x: e.clientX, y: e.clientY };
  };

  private move = (e: PointerEvent): void => {
    const p = this.pts.get(e.pointerId);
    if (!p) return;
    p.x = e.clientX; p.y = e.clientY; p.pressure = e.pressure;
    if (this.mode === 'orbit') {
      const dx = e.clientX - this.lastOrbit.x, dy = e.clientY - this.lastOrbit.y;
      this.lastOrbit = { x: e.clientX, y: e.clientY };
      this.stage.rotate(-dx * 0.008, dy * 0.006);
      return;
    }
    if (this.mode === 'paint') { this.paintAt(this.stage.ray(e.clientX, e.clientY), false); return; }
    if (this.mode === 'press' || this.mode === 'pinch') this.ray = this.stage.ray(e.clientX, e.clientY);
    if (this.mode.startsWith('two')) this.moveTwo();
  };

  private up = (e: PointerEvent): void => {
    if (!this.pts.has(e.pointerId)) return;
    this.pts.delete(e.pointerId);
    if (this.mode.startsWith('two')) {
      if (this.pts.size < 2) this.endTwo();
      return;
    }
    if (this.pts.size === 0) this.endSingle();
  };

  private wheel = (e: WheelEvent): void => {
    e.preventDefault();
    this.stage.zoom(Math.exp(e.deltaY * 0.0012));
  };

  private key = (e: KeyboardEvent): void => {
    if ((e.target as HTMLElement)?.tagName === 'INPUT') return;
    if (e.code !== 'Space') return;
    e.preventDefault();
    const down = e.type === 'keydown';
    if (down === this.keySqueeze) return;
    this.keySqueeze = down;
    if (down) { this.gesture(); if (this.mode === 'idle') this.beginSqueeze(); }
    else if (this.mode === 'squeeze') this.endSingle();
  };

  private paintAt(ray: Ray, first: boolean): boolean {
    const now = performance.now();
    if (!first && now - this.lastPaint < 40) return true;
    const d = this.w.raycast(ray.ox, ray.oy, ray.oz, ray.dx, ray.dy, ray.dz, this.hit);
    if (d < 0) return false;
    this.lastPaint = now;
    this.paint?.(this.hit[0], this.hit[1], this.hit[2]);
    return true;
  }

  private beginSqueeze(): void {
    const [rx, rz] = this.stage.right();
    this.squeeze.begin(rx, rz, 0.45);
    this.mode = 'squeeze';
    this.holdT = 0;
  }

  private endSingle(): void {
    if (this.mode === 'press') this.finger.end();
    if (this.mode === 'pinch') this.pinchA.end();
    if (this.mode === 'squeeze') this.squeeze.end();
    this.mode = 'idle';
    this.ray = null;
  }

  private beginTwo(): void {
    // A finger already pressing lets go; the two-finger gesture decides what happens next.
    if (this.mode === 'press') this.finger.end();
    const [a, b] = [...this.pts.values()];
    this.d0 = Math.hypot(a.x - b.x, a.y - b.y);
    this.c0x = (a.x + b.x) / 2; this.c0y = (a.y + b.y) / 2;
    this.lastOrbit = { x: this.c0x, y: this.c0y };
    this.mode = 'two';
    this.squeezeP = 0;
  }

  private moveTwo(): void {
    const [a, b] = [...this.pts.values()];
    if (!a || !b) return;
    const d = Math.hypot(a.x - b.x, a.y - b.y);
    const cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2;
    if (this.mode === 'two') {
      const dd = d - this.d0, dc = Math.hypot(cx - this.c0x, cy - this.c0y);
      if (Math.abs(dd) > 22 && Math.abs(dd) > dc * 0.8) {
        const ra = this.stage.ray(a.x, a.y), rb = this.stage.ray(b.x, b.y);
        if (dd < 0) {
          // Pinch-in: squeeze from both sides along the screen axis between the fingers.
          const [rx, rz] = this.stage.right();
          const sx = b.x - a.x, sy = b.y - a.y;
          const horiz = Math.abs(sx) >= Math.abs(sy);
          this.squeeze.begin(horiz ? rx : -rz, horiz ? rz : rx, 0.45);
          this.mode = 'two-squeeze';
        } else {
          const f = this.stage.forward();
          const okA = this.pinchA.begin(ra, f[0], f[1], f[2]);
          const okB = this.pinchB.begin(rb, f[0], f[1], f[2]);
          this.ray = ra; this.ray2 = rb;
          this.mode = okA || okB ? 'two-stretch' : 'two-orbit';
        }
        this.holdT = 0;
      } else if (dc > 18) { this.mode = 'two-orbit'; this.lastOrbit = { x: cx, y: cy }; }
      return;
    }
    if (this.mode === 'two-squeeze') this.squeezeP = Math.min(1, Math.max(0, (this.d0 - d) / Math.max(60, this.d0 * 0.7)));
    if (this.mode === 'two-stretch') { this.ray = this.stage.ray(a.x, a.y); this.ray2 = this.stage.ray(b.x, b.y); }
    if (this.mode === 'two-orbit') {
      this.stage.rotate(-(cx - this.lastOrbit.x) * 0.008, (cy - this.lastOrbit.y) * 0.006);
      this.lastOrbit = { x: cx, y: cy };
      if (this.d0 > 0) this.stage.zoom(Math.pow(this.d0 / Math.max(1, d), 0.02));
    }
  }

  private endTwo(): void {
    if (this.mode === 'two-squeeze') this.squeeze.end();
    if (this.mode === 'two-stretch') { this.pinchA.end(); this.pinchB.end(); }
    this.mode = this.pts.size ? 'orbit' : 'idle';
    const rest = [...this.pts.values()][0];
    if (rest) this.lastOrbit = { x: rest.x, y: rest.y };
    this.ray = this.ray2 = null;
  }

  cancelAll(): void {
    this.finger.end(); this.finger2.end(); this.squeeze.end(); this.pinchA.end(); this.pinchB.end();
    this.pts.clear();
    this.mode = 'idle';
    this.keySqueeze = false;
  }

  /** Virtual pressure: a tap is a light press, holding presses deeper; pen pressure is used when real. */
  private virtualPressure(dt: number, maxP = 1): number {
    this.holdT += dt;
    const p = [...this.pts.values()][0];
    if (p && p.type === 'pen' && p.pressure > 0 && p.pressure !== 0.5) return Math.min(maxP, p.pressure * 1.1);
    // Tap = light press; it takes about three seconds of holding to reach full strength.
    const ramp = 0.2 + Math.pow(Math.min(1, this.holdT / 3), 1.3) * 0.8;
    return Math.min(maxP, ramp);
  }

  /** Runs once per fixed physics step, before World.step. */
  preStep(dt: number): void {
    switch (this.mode) {
      case 'press': {
        this.pressure = this.virtualPressure(dt);
        this.finger.update(this.ray, this.pressure, dt);
        break;
      }
      case 'pinch': this.pressure = this.virtualPressure(dt, 0.8); this.pinchA.update(this.ray, this.pressure); break;
      case 'squeeze': this.pressure = this.virtualPressure(dt); this.squeeze.update(this.pressure, dt); break;
      case 'two-squeeze': this.pressure = this.squeezeP; this.squeeze.update(this.squeezeP, dt); break;
      case 'two-stretch': this.pressure = 0.5; this.pinchA.update(this.ray, 0.5); this.pinchB.update(this.ray2, 0.5); break;
      default: {
        this.pressure = 0;
        // Let a releasing finger finish lifting off.
        this.finger.update(null, 0, dt);
        this.finger2.update(null, 0, dt);
        this.squeeze.update(0, dt);
      }
    }
  }

  dispose(): void {
    this.canvas.removeEventListener('pointerdown', this.down);
    this.canvas.removeEventListener('pointermove', this.move);
    this.canvas.removeEventListener('pointerup', this.up);
    this.canvas.removeEventListener('pointercancel', this.up);
    this.canvas.removeEventListener('wheel', this.wheel);
    window.removeEventListener('keydown', this.key);
    window.removeEventListener('keyup', this.key);
  }
}
