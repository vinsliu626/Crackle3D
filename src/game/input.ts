// Pointer Events -> physical tools. Desktop: left press/hold/drag = finger, right drag = orbit,
// wheel = zoom, Space (or the squeeze button) = two-sided squeeze, Shift-drag = pinch and pull.
// Touch: one finger press / long-press / rub, two-finger pinch-in = squeeze, pinch-out = stretch,
// two-finger drag = orbit. Pressure is virtual: it builds while held (pen pressure is used when real).
// Gestures are recognised here; the tools themselves run in the physics core, which this controller drives with
// commands (begin / end) and one [drive, pressure] pair per physics step.
import type { Stage } from '../render/stage';
import type { PhysicsClient } from './physics';
import { Drive, type Ray } from '../physics/protocol';

interface Pt { id: number; x: number; y: number; x0: number; y0: number; t0: number; type: string; pressure: number }
type Mode = 'idle' | 'paint' | 'press' | 'orbit' | 'pinch' | 'squeeze' | 'two' | 'two-squeeze' | 'two-stretch' | 'two-orbit';

export class InputController {
  mode: Mode = 'idle';
  /** Current virtual pressure 0..1 (shown in the HUD). */
  pressure = 0;
  squeezeHeld = false;
  /** Touch-friendly toggle: one finger pinches and pulls instead of pressing. */
  pinchMode = false;
  /** When set (DIY brush or sculpt), pointer strokes on the toy call it with rest-space points instead of pressing. */
  paint: ((x: number, y: number, z: number) => void) | null = null;
  private hit = new Float64Array(10);
  private lastPaint = 0;
  enabled = true;
  /** Called on the first user gesture (audio unlock). */
  onFirstGesture: (() => void) | null = null;
  private pts = new Map<number, Pt>();
  private holdT = 0;
  private ray: Ray | null = null;
  private ray2: Ray | null = null;
  private d0 = 0; private c0x = 0; private c0y = 0;
  private squeezeP = 0;
  private lastOrbit = { x: 0, y: 0 };
  private keySqueeze = false;
  private gestured = false;

  constructor(private canvas: HTMLCanvasElement, private stage: Stage, private phys: PhysicsClient) {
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

  /** Current pointer rays for the physics step request (press / pinch use the first, stretch both). */
  get rays(): [Ray | null, Ray | null] { return [this.ray, this.ray2]; }

  /** Hit test against the toy as last drawn. The core repeats it on its own (at most one frame newer) state. */
  private hits(ray: Ray): boolean {
    const w = this.phys.world;
    return !!w && w.raycast(ray, this.hit) >= 0;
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
      if (this.hits(ray)) { this.phys.tool({ op: 'pinchBegin', i: 0, ray, f }); this.mode = 'pinch'; this.ray = ray; this.holdT = 0; return; }
    }
    if (this.hits(ray)) { this.phys.tool({ op: 'fingerBegin', ray }); this.mode = 'press'; this.ray = ray; this.holdT = 0; return; }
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
    if (!this.hits(ray)) return false;
    this.lastPaint = now;
    // Rest-space point (the toy's undeformed shape): paint and sculpt stick to the material, not to where it sags.
    this.paint?.(this.hit[6], this.hit[7], this.hit[8]);
    return true;
  }

  private beginSqueeze(): void {
    const [rx, rz] = this.stage.right();
    this.phys.tool({ op: 'squeezeBegin', rx, rz, h: 0.45 });
    this.mode = 'squeeze';
    this.holdT = 0;
  }

  private endSingle(): void {
    if (this.mode === 'press') this.phys.tool({ op: 'fingerEnd' });
    if (this.mode === 'pinch') this.phys.tool({ op: 'pinchEnd', i: 0 });
    if (this.mode === 'squeeze') this.phys.tool({ op: 'squeezeEnd' });
    this.mode = 'idle';
    this.ray = null;
  }

  private beginTwo(): void {
    // A finger already pressing lets go; the two-finger gesture decides what happens next.
    if (this.mode === 'press') this.phys.tool({ op: 'fingerEnd' });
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
          this.phys.tool({ op: 'squeezeBegin', rx: horiz ? rx : -rz, rz: horiz ? rz : rx, h: 0.45 });
          this.mode = 'two-squeeze';
        } else {
          const f = this.stage.forward();
          const okA = this.hits(ra), okB = this.hits(rb);
          if (okA) this.phys.tool({ op: 'pinchBegin', i: 0, ray: ra, f });
          if (okB) this.phys.tool({ op: 'pinchBegin', i: 1, ray: rb, f });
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
    if (this.mode === 'two-squeeze') this.phys.tool({ op: 'squeezeEnd' });
    if (this.mode === 'two-stretch') { this.phys.tool({ op: 'pinchEnd', i: 0 }); this.phys.tool({ op: 'pinchEnd', i: 1 }); }
    this.mode = this.pts.size ? 'orbit' : 'idle';
    const rest = [...this.pts.values()][0];
    if (rest) this.lastOrbit = { x: rest.x, y: rest.y };
    this.ray = this.ray2 = null;
  }

  cancelAll(): void {
    this.phys.tool({ op: 'cancel' });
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

  /** Runs once per fixed physics step (before it is requested): appends that step's [drive, pressure]. */
  preStep(dt: number, out: number[]): void {
    switch (this.mode) {
      case 'press': this.pressure = this.virtualPressure(dt); out.push(Drive.Press, this.pressure); break;
      case 'pinch': this.pressure = this.virtualPressure(dt, 0.8); out.push(Drive.Pinch, this.pressure); break;
      case 'squeeze': this.pressure = this.virtualPressure(dt); out.push(Drive.Squeeze, this.pressure); break;
      case 'two-squeeze': this.pressure = this.squeezeP; out.push(Drive.Squeeze, this.squeezeP); break;
      case 'two-stretch': this.pressure = 0.5; out.push(Drive.Stretch, 0.5); break;
      // Idle drive lets a releasing finger finish lifting off.
      default: this.pressure = 0; out.push(Drive.Idle, 0);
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
