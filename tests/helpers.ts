// Shared harness for physics tests: builds molds once and scripts presses like a player would.
import { buildBody, BodyAsset } from '../src/geometry/build';
import { MOLDS } from '../src/geometry/molds';
import { World } from '../src/physics/world';
import { FingerTool, PinchTool, SqueezeTool, Ray } from '../src/physics/tools';
import { defaultRecipe, Recipe } from '../src/game/recipe';
import { extractRotation, quatToMat } from '../src/physics/softbody';

const cache = new Map<string, BodyAsset>();
export function asset(id = 'ball'): BodyAsset {
  let a = cache.get(id);
  if (!a) {
    const m = MOLDS.find((x) => x.id === id)!;
    a = buildBody(m.id, m.sdf, m.bounds, m.build);
    cache.set(id, a);
  }
  return a;
}

export function recipe(patch: (r: Recipe) => void = () => {}): Recipe {
  const r = defaultRecipe('ball');
  r.id = 'testrecipe01';
  patch(r);
  return r;
}

export const CAM = { x: 0, y: 2.7, z: 4.4 };

/** Ray from the test camera toward a world point. */
export function rayTo(x: number, y: number, z: number): Ray {
  const dx = x - CAM.x, dy = y - CAM.y, dz = z - CAM.z, l = Math.hypot(dx, dy, dz);
  return { ox: CAM.x, oy: CAM.y, oz: CAM.z, dx: dx / l, dy: dy / l, dz: dz / l };
}

export function settle(w: World, seconds = 0.8): void {
  for (let i = 0; i < seconds * 60; i++) w.step(1 / 60);
}

export interface PressResult {
  maxDepth: number; peakDeform: number; cracks: number; detached: number; frames: number;
  finite: boolean; minVolume: number; maxVolume: number; displaced: Float64Array;
}

/** Ramps virtual pressure 0 -> p over `ramp` s, holds, then releases and lets it recover. */
export function press(w: World, target: [number, number, number], p = 1, ramp = 1.0, hold = 0.8, recover = 0.0, radius = 0.24): PressResult {
  const f = new FingerTool(w, 0, radius);
  const ray = rayTo(...target);
  if (!f.begin(ray)) throw new Error('finger missed the toy');
  let maxDepth = 0, peak = 0, minV = Infinity, maxV = 0, frames = 0;
  const total = ramp + hold;
  for (let t = 0; t < total; t += 1 / 60) {
    const pr = p * Math.min(1, t / ramp);
    f.update(ray, pr, 1 / 60);
    w.step(1 / 60);
    frames++;
    maxDepth = Math.max(maxDepth, f.depth);
    peak = Math.max(peak, w.stats.deformation);
    minV = Math.min(minV, w.stats.volumeRatio); maxV = Math.max(maxV, w.stats.volumeRatio);
  }
  const displaced = new Float64Array(w.body.n);
  for (let i = 0; i < w.body.n; i++) displaced[i] = Math.hypot(w.body.x[i * 3] - w.body.rest[i * 3], w.body.x[i * 3 + 1] - w.body.rest[i * 3 + 1], w.body.x[i * 3 + 2] - w.body.rest[i * 3 + 2]);
  f.end();
  for (let t = 0; t < recover; t += 1 / 60) { f.update(ray, 0, 1 / 60); w.step(1 / 60); frames++; }
  return { maxDepth, peakDeform: peak, cracks: w.shell.brokenCount, detached: w.shell.detachedCount, frames, finite: w.body.isFinite(), minVolume: minV, maxVolume: maxV, displaced };
}

export { World, FingerTool, PinchTool, SqueezeTool };
export { rayTo as _rayTo };

/**
 * Per-node displacement from a reference pose with the best-fit rigid motion removed (Kabsch via
 * shape matching), so locality tests measure deformation, not the toy shifting in the hand.
 */
export function deformation(w: World, ref: Float64Array): Float64Array {
  const x = w.body.x, n = w.body.n;
  let cx = 0, cy = 0, cz = 0, rx = 0, ry = 0, rz = 0;
  for (let i = 0; i < n; i++) { cx += x[i * 3]; cy += x[i * 3 + 1]; cz += x[i * 3 + 2]; rx += ref[i * 3]; ry += ref[i * 3 + 1]; rz += ref[i * 3 + 2]; }
  cx /= n; cy /= n; cz /= n; rx /= n; ry /= n; rz /= n;
  const A = new Float64Array(9);
  for (let i = 0; i < n; i++) {
    const px = x[i * 3] - cx, py = x[i * 3 + 1] - cy, pz = x[i * 3 + 2] - cz;
    const qx = ref[i * 3] - rx, qy = ref[i * 3 + 1] - ry, qz = ref[i * 3 + 2] - rz;
    A[0] += px * qx; A[1] += px * qy; A[2] += px * qz; A[3] += py * qx; A[4] += py * qy; A[5] += py * qz; A[6] += pz * qx; A[7] += pz * qy; A[8] += pz * qz;
  }
  const q = new Float64Array([0, 0, 0, 1]), R = new Float64Array(9);
  extractRotation(A, q, 0, 30);
  quatToMat(q, 0, R);
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const qx = ref[i * 3] - rx, qy = ref[i * 3 + 1] - ry, qz = ref[i * 3 + 2] - rz;
    const gx = cx + R[0] * qx + R[1] * qy + R[2] * qz, gy = cy + R[3] * qx + R[4] * qy + R[5] * qz, gz = cz + R[6] * qx + R[7] * qy + R[8] * qz;
    out[i] = Math.hypot(x[i * 3] - gx, x[i * 3 + 1] - gy, x[i * 3 + 2] - gz);
  }
  return out;
}
