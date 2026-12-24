// Saving a toy as it is right now, broken or not. The whole state of the solver is an object graph (typed arrays,
// lists, a few classes); it is written out as it stands and laid back over a freshly made toy of the same recipe, so
// what goes on afterwards is exactly what would have gone on without the pause (tests/freeze.test.ts).
//
// Functions stay with the fresh toy. Things that are the same for every such toy (the mold's mesh, the material
// tables) are only referred to.
import { World } from './world';
import { ShellLayerState } from './world';
import { Contactor, Grab, SoftBody, VolumeGroup } from './softbody';
import { Shell } from './shell';
import { FragmentSystem } from './fragments';
import { FluidSystem, Spill } from './fluid';
import { DecorSystem } from './decor';
import { Cutter } from './cut';
import { FILLERS, FILLINGS, SHELLS } from './materials';
import type { BodyAsset } from '../geometry/build';

/** Plain data that IndexedDB can hold. */
export interface Frozen { v: number; key: string; nodes: unknown[]; buffers: number[]; data: ArrayBuffer }
/** Raise it when old saves can no longer be laid over a new toy. */
export const FREEZE_VERSION = 1;

const CLASSES: [string, { prototype: object }][] = [
  ['World', World], ['Layer', ShellLayerState], ['Contactor', Contactor], ['Grab', Grab], ['SoftBody', SoftBody], ['Group', VolumeGroup],
  ['Shell', Shell], ['Fragments', FragmentSystem], ['Fluid', FluidSystem], ['Spill', Spill], ['Decor', DecorSystem], ['Cutter', Cutter],
];
const ARRAYS = [Float32Array, Float64Array, Int32Array, Uint32Array, Uint8Array, Int16Array, Uint16Array, Int8Array, Uint8ClampedArray] as const;
/** Fields of the World that are not its state: the events of this very step, and how good the hardware is. */
const SKIP = new Set(['bus', 'quality', 'substeps']);

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is object => typeof v === 'object' && v !== null;

/** Everything reachable from the things that are the same for all toys of this recipe, in a fixed order. */
function shared(asset: BodyAsset): Map<object, number> {
  const ids = new Map<object, number>();
  const walk = (v: unknown): void => {
    if (!isObj(v) || ids.has(v)) return;
    ids.set(v, ids.size);
    if (ArrayBuffer.isView(v)) return;
    if (v instanceof Map) { for (const [k, x] of v) { walk(k); walk(x); } return; }
    for (const k of Object.keys(v)) walk((v as Obj)[k]);
  };
  for (const v of [asset, FILLERS, SHELLS, FILLINGS]) walk(v);
  return ids;
}

/** What a frozen state fits onto: the same mesh, tiles and layers. */
function keyOf(w: World): string {
  const N = w.made.tet.nodes; let h = 0;
  for (let i = 0; i < N.length; i++) h = (h * 31 + Math.round(N[i] * 1e4)) | 0;
  return [w.made.tet.tets.length / 4, w.made.surface.positions.length / 3, N.length / 3, h, ...w.layers.map((l) => `${l.shell.tileCount}/${l.shell.bondCount}/${l.real ? 1 : 0}`)].join(' ');
}

export function freeze(w: World, asset: BodyAsset): Frozen {
  const ext = shared(asset), ids = new Map<object, number>(), nodes: unknown[] = [], buffers: ArrayBufferLike[] = [], bufId = new Map<ArrayBufferLike, number>();
  const put = (v: unknown): unknown => {
    if (typeof v === 'function') return { f: 1 };
    if (!isObj(v)) return v;
    const e = ext.get(v);
    if (e !== undefined) return { e };
    const had = ids.get(v);
    if (had !== undefined) return { r: had };
    const id = nodes.length; ids.set(v, id); nodes.push(null);
    if (ArrayBuffer.isView(v)) {
      const t = ARRAYS.findIndex((C) => v instanceof C);
      if (t < 0) throw new Error('freeze: odd array');
      let b = bufId.get(v.buffer);
      if (b === undefined) { b = buffers.length; buffers.push(v.buffer); bufId.set(v.buffer, b); }
      nodes[id] = ['T', t, b, v.byteOffset, (v as Uint8Array).length];
    } else if (Array.isArray(v)) nodes[id] = ['A', v.map(put)];
    else if (v instanceof Map) nodes[id] = ['M', [...v].map(([k, x]) => [put(k), put(x)])];
    else if (v instanceof Set) nodes[id] = ['S', [...v].map(put)];
    else {
      const p = Object.getPrototypeOf(v) as object;
      const c = p === Object.prototype ? '' : CLASSES.find(([, C]) => C.prototype === p)?.[0];
      if (c === undefined) throw new Error(`freeze: unknown class ${(v as object).constructor?.name}`);
      const o: Obj = {};
      for (const k of Object.keys(v)) if (!(c === 'World' && SKIP.has(k))) o[k] = put((v as Obj)[k]);
      nodes[id] = ['O', c, o];
    }
    return { r: id };
  };
  put({ world: w, totals: { ...w.bus.totals } });
  const lens = buffers.map((b) => b.byteLength), data = new Uint8Array(lens.reduce((a, n) => a + n, 0));
  let at = 0;
  for (const b of buffers) { data.set(new Uint8Array(b), at); at += b.byteLength; }
  return { v: FREEZE_VERSION, key: keyOf(w), nodes, buffers: lens, data: data.buffer };
}

/** Does this state belong to a toy like the one just made? */
export const fits = (w: World, s: Frozen): boolean => s.v === FREEZE_VERSION && s.key === keyOf(w);

/** Lays a frozen state over a freshly made toy. Throws (leaving the toy unusable) if it does not fit. */
export function thaw(w: World, asset: BodyAsset, s: Frozen): void {
  if (!fits(w, s)) throw new Error('thaw: another toy');
  const things = [...shared(asset).keys()], src = new Uint8Array(s.data), starts: number[] = [];
  let sum = 0;
  for (const n of s.buffers) { starts.push(sum); sum += n; }
  if (sum !== src.length) throw new Error('thaw: damaged');
  const keep = new Set<object>(things), done: unknown[] = [], bufs: (ArrayBufferLike | undefined)[] = [], usedBuf = new Set<ArrayBufferLike>();
  for (const t of things) if (ArrayBuffer.isView(t)) usedBuf.add(t.buffer);
  const buffer = (b: number, live: ArrayBufferLike | null): ArrayBufferLike => {
    const had = bufs[b];
    if (had) return had;
    const n = s.buffers[b], from = src.subarray(starts[b], starts[b] + n);
    // Into the array that is there if it is the same size and nothing else has been put in it.
    const to = live && live.byteLength === n && !usedBuf.has(live) ? live : new ArrayBuffer(n);
    usedBuf.add(to); new Uint8Array(to).set(from);
    return (bufs[b] = to);
  };
  const get = (v: unknown, live: unknown): unknown => {
    if (!isObj(v)) return v;
    const m = v as { f?: 1; e?: number; r?: number };
    if (m.f) { if (typeof live !== 'function') throw new Error('thaw: lost function'); return live; }
    if (m.e !== undefined) return things[m.e];
    const id = m.r!;
    if (id in done) return done[id];
    const n = s.nodes[id] as unknown[], old = isObj(live) && !keep.has(live) ? live : null;
    const claim = <T extends object>(ok: boolean, make: () => T): T => { const o = ok ? (old as T) : make(); keep.add(o); done[id] = o; return o; };
    switch (n[0]) {
      case 'T': {
        const C = ARRAYS[n[1] as number], off = n[3] as number, len = n[4] as number, was = old instanceof C ? (old as Uint8Array) : null;
        const b = buffer(n[2] as number, was?.buffer ?? null);
        return claim(!!was && was.buffer === b && was.byteOffset === off && was.length === len, () => new C(b as ArrayBuffer, off, len));
      }
      case 'A': {
        const list = n[1] as unknown[], o = claim<unknown[]>(Array.isArray(old), () => []), was = o.slice();
        o.length = list.length;
        for (let i = 0; i < list.length; i++) o[i] = get(list[i], was[i]);
        return o;
      }
      case 'M': {
        const o = claim<Map<unknown, unknown>>(old instanceof Map, () => new Map()), was = new Map(o); o.clear();
        for (const [k, x] of n[1] as [unknown, unknown][]) { const kk = get(k, undefined); o.set(kk, get(x, was.get(kk))); }
        return o;
      }
      case 'S': { const o = claim<Set<unknown>>(old instanceof Set, () => new Set()); o.clear(); for (const x of n[1] as unknown[]) o.add(get(x, undefined)); return o; }
      case 'O': {
        const c = n[1] as string, proto = c ? CLASSES.find(([k]) => k === c)?.[1].prototype : Object.prototype;
        if (!proto) throw new Error('thaw: unknown class');
        const o = claim<object>(!!old && !Array.isArray(old) && Object.getPrototypeOf(old) === proto, () => Object.create(proto) as object) as Obj;
        const f = n[2] as Obj;
        for (const k of Object.keys(f)) o[k] = get(f[k], o[k]);
        // A field the fresh toy has and the saved one had not (a scratch array not made yet) goes.
        for (const k of Object.keys(o)) if (!(k in f) && !(c === 'World' && SKIP.has(k))) delete o[k];
        return o;
      }
      default: throw new Error('thaw: damaged');
    }
  };
  const root = get({ r: 0 }, { world: w, totals: {} }) as { world: World; totals: World['bus']['totals'] };
  if (root.world !== w) throw new Error('thaw: lost the world');
  Object.assign(w.bus.totals, root.totals);
  // No hand is on it any more.
  for (const c of w.contactors) { c.active = false; c.touching = false; }
  for (const g of w.grabs) g.active = false;
  w.tool = null; w.holding = true;
  for (const f of w.frags.list) f.held = false;
}
