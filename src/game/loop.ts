// Fixed-timestep loop: physics always advances in 1/60 s steps, rendering runs at display rate.
// If a frame falls far behind, extra simulation time is dropped (the toy slows down) rather than
// skipping physics work or stepping with a larger, unstable dt.
// The steps themselves run in the physics core (a Web Worker by default): advance() hands them over and returns
// false while the core is still busy with the previous batch, in which case the time waits for the next frame.
import { FIXED_DT } from '../physics/protocol';

export { FIXED_DT };

export class Loop {
  private acc = 0;
  private last = 0;
  private raf = 0;
  running = false;
  maxStepsPerFrame = 3;
  /**
   * Measured stats for the HUD and the performance report. physMs is filled in by the app (core-side time per
   * step); mainMs is main-thread work per frame (this tick, plus time spent applying snapshots via extraMs); steps
   * counts every physics step since the page opened, so steps / 60 is the toy's own clock.
   */
  stats = { fps: 0, frameMs: 0, stepsPerSec: 0, droppedMs: 0, physMs: 0, mainMs: 0, steps: 0 };
  private fpsAcc = 0; private fpsFrames = 0; private fpsSteps = 0;

  constructor(private advance: (steps: number) => boolean, private draw: (frameMs: number) => void, private extraMs: () => number = () => 0) {}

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
    const t0 = performance.now();
    const dt = Math.min(0.25, (now - this.last) / 1000);
    this.last = now;
    this.acc += dt;
    let n = 0, a = this.acc;
    while (a >= FIXED_DT && n < this.maxStepsPerFrame) { a -= FIXED_DT; n++; }
    const cap = this.maxStepsPerFrame * FIXED_DT;
    if (n > 0 && this.advance(n)) {
      this.acc = a;
      this.fpsSteps += n; this.stats.steps += n;
      if (this.acc >= FIXED_DT) { this.stats.droppedMs += this.acc * 1000; this.acc = 0; }
    } else if (this.acc > cap) {
      // The core is still busy: keep at most one batch worth of time waiting.
      this.stats.droppedMs += (this.acc - cap) * 1000;
      this.acc = cap;
    }
    this.draw(dt * 1000);
    this.fpsAcc += dt; this.fpsFrames++;
    this.stats.frameMs = this.stats.frameMs * 0.9 + dt * 1000 * 0.1;
    this.stats.mainMs = this.stats.mainMs * 0.9 + (performance.now() - t0 + this.extraMs()) * 0.1;
    if (this.fpsAcc >= 0.5) {
      this.stats.fps = this.fpsFrames / this.fpsAcc;
      this.stats.stepsPerSec = this.fpsSteps / this.fpsAcc;
      this.fpsAcc = 0; this.fpsFrames = 0; this.fpsSteps = 0;
    }
  };
}
