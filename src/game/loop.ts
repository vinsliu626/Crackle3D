// Fixed-timestep loop: physics always advances in 1/60 s steps, rendering runs at display rate.
// If a frame falls far behind, extra simulation time is dropped (the toy slows down) rather than
// skipping physics work or stepping with a larger, unstable dt.
export const FIXED_DT = 1 / 60;

export class Loop {
  private acc = 0;
  private last = 0;
  private raf = 0;
  running = false;
  maxStepsPerFrame = 3;
  /** Measured stats for the HUD and the performance report. */
  stats = { fps: 0, frameMs: 0, stepsPerSec: 0, droppedMs: 0, physMs: 0 };
  private fpsAcc = 0; private fpsFrames = 0; private fpsSteps = 0;

  constructor(private step: (dt: number) => void, private draw: (frameMs: number) => void) {}

  start(): void {
    if (this.running) return;
    this.running = true;
    this.last = performance.now();
    this.acc = 0;
    this.raf = requestAnimationFrame(this.tick);
  }

  stop(): void { this.running = false; cancelAnimationFrame(this.raf); }

  private tick = (now: number): void => {
    if (!this.running) return;
    this.raf = requestAnimationFrame(this.tick);
    const dt = Math.min(0.25, (now - this.last) / 1000);
    this.last = now;
    this.acc += dt;
    let n = 0;
    const p0 = performance.now();
    while (this.acc >= FIXED_DT && n < this.maxStepsPerFrame) { this.step(FIXED_DT); this.acc -= FIXED_DT; n++; }
    const p1 = performance.now();
    if (this.acc >= FIXED_DT) { this.stats.droppedMs += this.acc * 1000; this.acc = 0; }
    this.draw(dt * 1000);
    this.fpsAcc += dt; this.fpsFrames++; this.fpsSteps += n;
    this.stats.physMs = this.stats.physMs * 0.9 + (n ? (p1 - p0) / n : 0) * 0.1;
    this.stats.frameMs = this.stats.frameMs * 0.9 + dt * 1000 * 0.1;
    if (this.fpsAcc >= 0.5) {
      this.stats.fps = this.fpsFrames / this.fpsAcc;
      this.stats.stepsPerSec = this.fpsSteps / this.fpsAcc;
      this.fpsAcc = 0; this.fpsFrames = 0; this.fpsSteps = 0;
    }
  };
}
