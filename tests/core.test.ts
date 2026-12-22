// The physics core + main-thread mirror must reproduce the single-threaded game exactly: same tool driving, same
// state, same events in the same steps. Runs the client inline (no Worker in Node); the worker only changes the
// transport (postMessage with transferred buffers), not this code.
import { describe, expect, it } from 'vitest';
import { asset, recipe, rayTo, World, FingerTool, SqueezeTool, PinchTool } from './helpers';
import { PhysicsClient, ToyMirror } from '../src/game/physics';
import { Drive, type Ray } from '../src/physics/protocol';
import type { PhysEventType } from '../src/physics/events';
import type { ToyState } from '../src/physics/toystate';

// Compile-time: the renderer can draw a World directly (inline core, tests) as well as the mirror.
export type WorldIsToyState = World extends ToyState ? true : never;
const worldIsToyState: WorldIsToyState = true;
void worldIsToyState;

const DT = 1 / 60;
const TOP: [number, number, number] = [0, 1.05, 0.2];
const SIDE: [number, number, number] = [0.55, 0.6, 0.55];

/** One scripted input step: an optional tool command, then the drive for the step. */
interface Step { cmd?: 'fingerBegin' | 'fingerEnd' | 'squeezeBegin' | 'squeezeEnd' | 'pinchBegin' | 'pinchEnd' | 'reset'; drive: number; p: number; ray: Ray | null }

function script(): Step[] {
  const s: Step[] = [];
  const top = rayTo(...TOP), side = rayTo(...SIDE);
  for (let i = 0; i < 10; i++) s.push({ drive: Drive.Idle, p: 0, ray: null });
  for (let i = 0; i < 120; i++) s.push({ cmd: i === 0 ? 'fingerBegin' : undefined, drive: Drive.Press, p: 0.2 + 0.8 * Math.min(1, i / 90), ray: top });
  for (let i = 0; i < 40; i++) s.push({ cmd: i === 0 ? 'fingerEnd' : undefined, drive: Drive.Idle, p: 0, ray: null });
  for (let i = 0; i < 60; i++) s.push({ cmd: i === 0 ? 'squeezeBegin' : undefined, drive: Drive.Squeeze, p: 0.7, ray: null });
  for (let i = 0; i < 30; i++) s.push({ cmd: i === 0 ? 'squeezeEnd' : undefined, drive: Drive.Idle, p: 0, ray: null });
  for (let i = 0; i < 45; i++) s.push({ cmd: i === 0 ? 'pinchBegin' : undefined, drive: Drive.Pinch, p: 0.6, ray: side });
  for (let i = 0; i < 20; i++) s.push({ cmd: i === 0 ? 'pinchEnd' : undefined, drive: Drive.Idle, p: 0, ray: null });
  for (let i = 0; i < 10; i++) s.push({ cmd: i === 0 ? 'reset' : undefined, drive: Drive.Idle, p: 0, ray: null });
  return s;
}

const F: [number, number, number] = [0, -0.52, -0.85];

describe('physics core and mirror', () => {
  it('reproduce the single-threaded world step for step: state, counts and every event', async () => {
    const r = recipe();
    // Reference: the World and tools driven exactly as the old main-thread loop did.
    const ref = new World(asset(), structuredClone(r), 'medium');
    const finger = new FingerTool(ref, 0, 0.24), finger2 = new FingerTool(ref, 1, 0.24);
    const squeeze = new SqueezeTool(ref, 2, 3), pinchA = new PinchTool(ref, 0);
    const refEvents: string[] = [];

    const client = await PhysicsClient.create('main');
    expect(client.mode).toBe('main');
    await client.load(structuredClone(r), asset(), 'medium');
    const got: string[] = [];
    client.onStep = (m) => { for (let i = 0; i < m.bus.count; i++) got.push(`${m.time.toFixed(4)} ${m.bus.events[i].type} ${m.bus.events[i].energy.toFixed(4)}`); };

    const steps = script();
    // Feed the core in uneven batches (1, 2 or 3 steps per frame), as the render loop does.
    let i = 0, batch = 0;
    while (i < steps.length) {
      const n = Math.min(steps.length - i, 1 + (batch++ % 3));
      const drives: number[] = [];
      for (let k = 0; k < n; k++) {
        const st = steps[i + k];
        // Commands only ever arrive between frames, so they belong to the first step of a batch.
        if (k === 0 && st.cmd) apply(st.cmd, client);
        else if (st.cmd) { // split the batch so the command lands before its step
          break;
        }
        drives.push(st.drive, st.p);
      }
      const used = drives.length / 2;
      for (let k = 0; k < used; k++) {
        const st = steps[i + k];
        if (k === 0 && st.cmd) applyRef(st.cmd);
        switch (st.drive) {
          case Drive.Press: finger.update(st.ray, st.p, DT); break;
          case Drive.Pinch: pinchA.update(st.ray, st.p); break;
          case Drive.Squeeze: squeeze.update(st.p, DT); break;
          default: finger.update(null, 0, DT); finger2.update(null, 0, DT); squeeze.update(0, DT);
        }
        ref.step(DT);
        for (let e = 0; e < ref.bus.count; e++) refEvents.push(`${ref.time.toFixed(4)} ${ref.bus.events[e].type} ${ref.bus.events[e].energy.toFixed(4)}`);
      }
      client.frame(used, drives, steps[i].ray, null);
      i += used;
      const m = client.world!;
      expect(m.time).toBeCloseTo(ref.time, 9);
      expect(m.shell.brokenCount).toBe(ref.shell.brokenCount);
      expect(m.frags.count).toBe(ref.frags.list.length);
    }

    const m = client.world!;
    expect(Array.from(m.vis)).toEqual(Array.from(ref.vis));
    expect(Array.from(m.shellTop)).toEqual(Array.from(ref.shellTop));
    expect(Array.from(m.body.J)).toEqual(Array.from(ref.body.J));
    expect(Array.from(m.shell.attached)).toEqual(Array.from(ref.shell.attached));
    expect(m.bus.totals).toEqual(ref.bus.totals);
    expect(got.length).toBeGreaterThan(300);
    expect(got).toEqual(refEvents);
    // The script really exercised fracture, fragments, squeeze and pinch.
    const t = ref.bus.totals as Record<PhysEventType, number>;
    expect(t.CrackPropagation).toBeGreaterThan(50);
    expect(t.Compression).toBeGreaterThan(0);
    expect(t.Stretch).toBeGreaterThan(0);

    function apply(cmd: NonNullable<Step['cmd']>, c: PhysicsClient): void {
      if (cmd === 'reset') { c.tool({ op: 'cancel' }); c.reset(); }
      else if (cmd === 'fingerBegin') c.tool({ op: 'fingerBegin', ray: rayTo(...TOP) });
      else if (cmd === 'fingerEnd') c.tool({ op: 'fingerEnd' });
      else if (cmd === 'squeezeBegin') c.tool({ op: 'squeezeBegin', rx: 1, rz: 0, h: 0.45 });
      else if (cmd === 'squeezeEnd') c.tool({ op: 'squeezeEnd' });
      else if (cmd === 'pinchBegin') c.tool({ op: 'pinchBegin', i: 0, ray: rayTo(...SIDE), f: F });
      else c.tool({ op: 'pinchEnd', i: 0 });
    }
    function applyRef(cmd: NonNullable<Step['cmd']>): void {
      if (cmd === 'reset') { finger.end(); finger2.end(); squeeze.end(); pinchA.end(); ref.reset(); }
      else if (cmd === 'fingerBegin') finger.begin(rayTo(...TOP));
      else if (cmd === 'fingerEnd') finger.end();
      else if (cmd === 'squeezeBegin') squeeze.begin(1, 0, 0.45);
      else if (cmd === 'squeezeEnd') squeeze.end();
      else if (cmd === 'pinchBegin') pinchA.begin(rayTo(...SIDE), F[0], F[1], F[2]);
      else pinchA.end();
    }
  });

  it('runs the material lab press in the core with the same numbers as the old main-thread script', async () => {
    const r = recipe();
    const ray = rayTo(...TOP);
    // Old script (ui.ts before the worker): reset, begin, ramp 0.7 over 1.2 s, hold to 2 s, release, watch to 2.6 s.
    const ref = new World(asset(), structuredClone(r), 'medium');
    for (let k = 0; k < 30; k++) ref.step(DT);
    ref.reset();
    const f = new FingerTool(ref, 0, 0.24);
    expect(f.begin(ray)).toBe(true);
    let t = 0, depth = 0, force = 0, minV = 1, want: number[] = [];
    for (;;) {
      t += DT;
      const p = t < 1.2 ? 0.7 * (t / 1.2) : t < 2 ? 0.7 : 0;
      if (t < 2) f.update(ray, p, DT); else f.end();
      if (t >= 2) f.update(null, 0, DT);
      depth = Math.max(depth, f.depth);
      const c = ref.contactors[0];
      force = Math.max(force, Math.hypot(c.fx, c.fy, c.fz) / (ref.body.totalMass * 40));
      minV = Math.min(minV, ref.stats.volumeRatio);
      if (t > 2.6) { want = [depth, force, ref.shell.brokenCount, ref.shell.detachedCount, minV]; break; }
      ref.step(DT);
    }

    const client = await PhysicsClient.create('main');
    await client.load(structuredClone(r), asset(), 'medium');
    for (let k = 0; k < 30; k++) client.frame(1, [Drive.Idle, 0], null, null);
    client.tool({ op: 'cancel' });
    client.reset();
    let result: number[] | null = null;
    void client.labPress(ray).then((o) => { result = 'result' in o ? [o.result.depth, o.result.force, o.result.cracks, o.result.detached, o.result.minV] : []; });
    for (let k = 0; k < 400 && !result; k++) { client.frame(1, [Drive.Press, 1], ray, null); await Promise.resolve(); }
    expect(result).toEqual(want);
    expect(want[2]).toBeGreaterThan(0);
  });

  it('a ray that misses the toy fails the lab press; reloading the same mold keeps lifetime totals and replaces the mirror', async () => {
    const client = await PhysicsClient.create('main');
    const r = recipe();
    await client.load(r, asset(), 'medium');
    const first = client.world as ToyMirror;
    expect(await client.labPress({ ox: 0, oy: 5, oz: 5, dx: 0, dy: 0, dz: -1 })).toEqual({ why: 'miss' });
    const top = rayTo(...TOP);
    client.tool({ op: 'fingerBegin', ray: top });
    for (let k = 0; k < 90; k++) client.frame(1, [Drive.Press, 1], top, null);
    const cracks = first.bus.totals.CrackPropagation;
    expect(cracks).toBeGreaterThan(0);
    await client.load(recipe((x) => { x.shells[0].type = 'wax'; }), asset(), 'medium');
    const second = client.world as ToyMirror;
    expect(second).not.toBe(first);
    expect(second.gen).toBe(first.gen + 1);
    expect(second.shell.brokenCount).toBe(0);
    expect(second.bus.totals.CrackPropagation).toBe(cracks);
  });
});

describe('stats after a reload or reset', () => {
  it('the lab measures the toy it presses, even when it starts before any step of a freshly built toy', async () => {
    const client = await PhysicsClient.create('main');
    const top = rayTo(...TOP);
    // Bare foam squashes to about 0.90 of its volume under a full press.
    await client.load(recipe((x) => { x.filler.type = 'foam'; x.shells = []; }), asset(), 'medium');
    client.tool({ op: 'fingerBegin', ray: top });
    for (let k = 0; k < 120; k++) client.frame(1, [Drive.Press, 1], top, null);
    const squashed = client.world!.stats.volumeRatio;
    expect(squashed).toBeLessThan(0.95);
    // Rebuild as silicone and start the lab press at once, with no step in between (what a quick click does
    // while the physics thread is still building the toy).
    client.tool({ op: 'cancel' });
    await client.load(recipe((x) => { x.filler.type = 'silicone'; }), asset(), 'medium');
    expect(client.world!.stats.volumeRatio).toBeGreaterThan(0.97);
    client.reset();
    let minV = 0;
    void client.labPress(top).then((o) => { minV = 'result' in o ? o.result.minV : -1; });
    for (let k = 0; k < 400 && !minV; k++) { client.frame(1, [Drive.Idle, 0], null, null); await Promise.resolve(); }
    expect(minV).toBeGreaterThan(0.97);
  });
});

describe('fluid state through the core', () => {
  it('sac burst, tear and spilled particles reach the mirror exactly as the World computed them', async () => {
    const { defaultCapsule } = await import('../src/game/recipe');
    const r = recipe((q) => { q.filler.type = 'foam'; q.shells = []; q.fillings = [defaultCapsule('jam', 0, 1, 0, 0.55)]; q.fillings[0].sliders.burst = 0.2; });
    const ref = new World(asset(), structuredClone(r), 'medium');
    const sq = new SqueezeTool(ref, 2, 3);
    const client = await PhysicsClient.create('main');
    await client.load(structuredClone(r), asset(), 'medium');
    client.tool({ op: 'squeezeBegin', rx: 1, rz: 0, h: 0.5 });
    sq.begin(1, 0, 0.5);
    for (let i = 0; i < 200; i++) {
      client.frame(1, [Drive.Squeeze, 1], null, null);
      sq.update(1, DT); ref.step(DT);
    }
    const m = client.world!;
    expect(ref.fluid.sacs[0].burst).toBe(true);
    expect(m.sacs[0].burst).toBe(true);
    expect(m.spill.n).toBe(ref.fluid.spill.n);
    expect(m.spill.n).toBeGreaterThan(0);
    expect(Array.from(m.spill.x.subarray(0, m.spill.n * 3))).toEqual(Array.from(ref.fluid.spill.x.subarray(0, ref.fluid.spill.n * 3)));
    expect(Array.from(m.comp)).toEqual(Array.from(ref.structure.comp));
  });
});
