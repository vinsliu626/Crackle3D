// Physics -> audio event bus. Pooled, allocation free per frame.
export type PhysEventType =
  | 'Contact' | 'Friction' | 'Compression' | 'Stretch'
  | 'CrackStart' | 'CrackPropagation' | 'ShellBreak' | 'ShellPeel'
  | 'FragmentImpact' | 'StickyRelease' | 'BubblePop' | 'Rebound'
  // DIY 2.0: fillings, decorations and the new tools.
  | 'SacBurst' | 'Spill' | 'FluidImpact' | 'DecorImpact' | 'DecorDetach' | 'Cut' | 'Pierce' | 'Scrape' | 'CoreTear' | 'Powder'
  // The workbench: half a mold coming off.
  | 'Demold';

export interface PhysEvent {
  type: PhysEventType;
  x: number; y: number; z: number;
  /** Normalized 0..1 energy (fracture energy, impact energy, pop strength...). */
  energy: number;
  /** Size in body units (crack length, fragment radius, bubble radius). */
  size: number;
  /** Speed in body units per second where meaningful. */
  speed: number;
  /** 0 = gel / filler, 1 = table, 2 = shell, 3 = filling, 4 = decoration. */
  surface: number;
  /** Material index within its surface kind: shell layer (innermost 0), filling sac, decoration kind, core material. */
  mat: number;
  /** Physics time stamp (seconds since world start). */
  time: number;
}

/** Continuous per-frame drive values for looping layers. */
export interface ContinuousState {
  pressure: number;      // 0..1 applied virtual pressure (max over tools)
  force: number;         // reaction force magnitude, normalized
  area: number;          // contact area, normalized 0..1
  slide: number;         // tangential slip speed of the contact (units/s)
  compression: number;   // rate of deformation increase, 1/s
  stretch: number;       // grab stretch rate
  rebound: number;       // rate of deformation recovery, 1/s
  exposure: number;      // fraction of filler exposed (shell gone)
  shellContact: number;  // 0..1 fraction of the contact on intact shell
  pan: number;           // -1..1 contact position relative to the camera
  volumeRatio: number;
  strain: number;
  /** Filling volume leaving the toy per second (body units^3/s). */
  outflow: number;
  /** Filling volume moving inside the toy per second. */
  slosh: number;
  /** Highest sac pressure relative to its burst pressure, 0..1+. */
  sacLoad: number;
  /** Hand tool working on the toy (index in TOOLS, 0 = none), how fast it moves over or through it, how hard it pushes (0..1). */
  tool: number; toolSpeed: number; toolForce: number;
}

export class EventBus {
  readonly events: PhysEvent[] = [];
  count = 0;
  time = 0;
  readonly cont: ContinuousState = { pressure: 0, force: 0, area: 0, slide: 0, compression: 0, stretch: 0, rebound: 0, exposure: 0, shellContact: 0, pan: 0, volumeRatio: 1, strain: 0, outflow: 0, slosh: 0, sacLoad: 0, tool: 0, toolSpeed: 0, toolForce: 0 };
  /** Lifetime totals per type, used by tests and the lab readout. */
  readonly totals: Record<PhysEventType, number> = {
    Contact: 0, Friction: 0, Compression: 0, Stretch: 0, CrackStart: 0, CrackPropagation: 0, ShellBreak: 0,
    ShellPeel: 0, FragmentImpact: 0, StickyRelease: 0, BubblePop: 0, Rebound: 0,
    SacBurst: 0, Spill: 0, FluidImpact: 0, DecorImpact: 0, DecorDetach: 0, Cut: 0, Pierce: 0, Scrape: 0, CoreTear: 0, Powder: 0, Demold: 0,
  };
  /** Optional sink for synchronous inspection (tests, debug log). */
  listener: ((e: PhysEvent) => void) | null = null;

  constructor(capacity = 512) {
    for (let i = 0; i < capacity; i++) this.events.push({ type: 'Contact', x: 0, y: 0, z: 0, energy: 0, size: 0, speed: 0, surface: 0, mat: 0, time: 0 });
  }

  beginFrame(time: number): void { this.count = 0; this.time = time; }

  emit(type: PhysEventType, x: number, y: number, z: number, energy: number, size = 0, speed = 0, surface = 0, mat = 0): void {
    this.totals[type]++;
    if (this.count >= this.events.length) return;
    const e = this.events[this.count++];
    e.type = type; e.x = x; e.y = y; e.z = z; e.energy = energy; e.size = size; e.speed = speed; e.surface = surface; e.mat = mat; e.time = this.time;
    if (this.listener) this.listener(e);
  }

  crack(type: 'CrackStart' | 'CrackPropagation', x: number, y: number, z: number, energy: number, length: number, layer = 0): void {
    this.emit(type, x, y, z, energy, length, 0, 2, layer);
  }
}
