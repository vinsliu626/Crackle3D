// Local saves: IndexedDB (recipes with thumbnails, the DIY draft and the last played toy).
// Falls back to an in-memory store when IndexedDB is unavailable (some private modes).
import { Recipe, sanitizeRecipe, cloneRecipe, newId } from '../game/recipe';
import { MOLD_IDS } from '../geometry/molds';
import { toyKey } from '../game/diy';
import type { Frozen } from '../physics/freeze';

/** The toy put away half broken: how it looked, when, and how much of it is broken. The state itself is kept apart. */
export interface Broken { thumb: string; at: number; cracks: number; bytes: number }
export interface SavedToy { id: string; recipe: Recipe; thumb: string; updated: number; broken?: Broken }

const DB = 'crackle3d', VER = 1;
let dbp: Promise<IDBDatabase | null> | null = null;
const memory = { toys: new Map<string, SavedToy>(), meta: new Map<string, unknown>() };

function open(): Promise<IDBDatabase | null> {
  if (dbp) return dbp;
  dbp = new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB, VER);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('toys')) db.createObjectStore('toys', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta');
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbp;
}

function tx<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return open().then((db) => new Promise<T>((resolve, reject) => {
    if (!db) { reject(new Error('no-idb')); return; }
    const t = db.transaction(store, mode);
    const r = fn(t.objectStore(store));
    // A write counts once it is on the disk: running out of room shows only when the transaction ends.
    if (mode === 'readwrite') t.oncomplete = () => resolve(r.result); else r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
    t.onabort = () => reject(t.error ?? new Error('aborted'));
  }));
}
/** Writes to the database; without one (some private modes) to memory. Fails when there is no room. */
async function write(store: 'toys' | 'meta', key: string, value: unknown): Promise<void> {
  if (await open()) await tx(store, 'readwrite', (s) => (store === 'toys' ? s.put(value) : s.put(value, key)));
  else (memory[store] as Map<string, unknown>).set(key, value);
}

export async function listToys(): Promise<SavedToy[]> {
  let all: SavedToy[];
  try { all = await tx<SavedToy[]>('toys', 'readonly', (s) => s.getAll() as IDBRequest<SavedToy[]>); }
  catch { all = [...memory.toys.values()]; }
  return all.map((t) => ({ ...t, recipe: sanitizeRecipe(t.recipe, MOLD_IDS) })).sort((a, b) => b.updated - a.updated);
}

async function getToy(id: string): Promise<SavedToy | undefined> {
  try { return await tx<SavedToy | undefined>('toys', 'readonly', (s) => s.get(id) as IDBRequest<SavedToy | undefined>); } catch { return memory.toys.get(id); }
}
const putToy = (rec: SavedToy) => write('toys', rec.id, rec);
/** What makes two recipes the same toy to go on with: also where things are stuck on it. */
const same = (a: Recipe, b: Recipe) => toyKey(a) === toyKey(b) && JSON.stringify(a.decor.placed) === JSON.stringify(b.decor.placed);

export async function saveToy(recipe: Recipe, thumb = ''): Promise<SavedToy> {
  const r = sanitizeRecipe(cloneRecipe(recipe), MOLD_IDS), old = await getToy(r.id);
  r.updated = Date.now();
  const rec: SavedToy = { id: r.id, recipe: r, thumb, updated: r.updated };
  // The half broken one stays as long as it is still the same toy.
  if (old?.broken) { if (same(sanitizeRecipe(old.recipe, MOLD_IDS), r)) rec.broken = old.broken; else await deleteMeta(stateKey(r.id)); }
  await putToy(rec);
  return rec;
}

const stateKey = (id: string) => 'state:' + id;
interface Packed extends Omit<Frozen, 'data'> { data: ArrayBuffer; gz: boolean }
async function pipe(data: ArrayBuffer, t: GenericTransformStream): Promise<ArrayBuffer> { return new Response(new Blob([data]).stream().pipeThrough(t as ReadableWritablePair<Uint8Array, BufferSource>)).arrayBuffer(); }

/** Puts the toy away as it is now, next to its recipe. Throws if there is no room for it. */
export async function saveBroken(recipe: Recipe, state: Frozen, look: { thumb: string; cracks: number; whole: string }): Promise<SavedToy> {
  const gz = typeof CompressionStream !== 'undefined', data = gz ? await pipe(state.data, new CompressionStream('gzip')) : state.data;
  const old = await getToy(recipe.id), rec = await saveToy(recipe, old?.thumb || look.whole);
  const packed: Packed = { v: state.v, key: state.key, nodes: state.nodes, buffers: state.buffers, data, gz };
  await write('meta', stateKey(rec.id), packed);
  rec.broken = { thumb: look.thumb, at: Date.now(), cracks: look.cracks, bytes: data.byteLength };
  await putToy(rec);
  return rec;
}
export async function loadBroken(id: string): Promise<Frozen | null> {
  const p = await getMeta<Packed>(stateKey(id));
  if (!p) return null;
  try { return { v: p.v, key: p.key, nodes: p.nodes, buffers: p.buffers, data: p.gz ? await pipe(p.data, new DecompressionStream('gzip')) : p.data }; } catch { return null; }
}
async function deleteMeta(key: string): Promise<void> {
  try { await tx('meta', 'readwrite', (s) => s.delete(key)); } catch { memory.meta.delete(key); }
}

export async function deleteToy(id: string): Promise<void> {
  await deleteMeta(stateKey(id));
  try { await tx('toys', 'readwrite', (s) => s.delete(id)); } catch { memory.toys.delete(id); }
}

export async function duplicateToy(t: SavedToy): Promise<SavedToy> {
  const r = cloneRecipe(t.recipe);
  r.id = newId(); r.name = (r.name + ' 副本').slice(0, 24); r.created = Date.now();
  return saveToy(r, t.thumb);
}

export async function getMeta<T>(key: string): Promise<T | undefined> {
  try { return await tx<T>('meta', 'readonly', (s) => s.get(key) as IDBRequest<T>); }
  catch { return memory.meta.get(key) as T | undefined; }
}

export async function setMeta(key: string, value: unknown): Promise<void> {
  try { await tx('meta', 'readwrite', (s) => s.put(value, key)); } catch { memory.meta.set(key, value); }
}

export async function clearAll(): Promise<void> {
  try { await tx('toys', 'readwrite', (s) => s.clear()); await tx('meta', 'readwrite', (s) => s.clear()); } catch { memory.toys.clear(); memory.meta.clear(); }
}

// --- JSON export / import and share links ----------------------------------------------------------

export function exportJSON(recipes: Recipe[]): string {
  return JSON.stringify({ format: 'crackle3d', v: 1, recipes }, null, 1);
}

/** Parses an export file or a single recipe; every recipe is sanitized. */
export function importJSON(text: string): Recipe[] {
  const data = JSON.parse(text) as unknown;
  const list = Array.isArray((data as { recipes?: unknown[] })?.recipes) ? (data as { recipes: unknown[] }).recipes : [data];
  return list.slice(0, 200).map((r) => {
    const s = sanitizeRecipe(r, MOLD_IDS);
    s.id = newId();
    return s;
  });
}

export function shareLink(r: Recipe): string {
  // Long brush histories would make huge links: keep the most recent strokes.
  const lite = cloneRecipe(r);
  for (const sh of lite.shells) if (sh.strokes.length > 300) sh.strokes = sh.strokes.slice(-300);
  if (lite.paint.length > 600) lite.paint = lite.paint.slice(-600);
  const json = JSON.stringify(lite);
  const b64 = btoa(String.fromCharCode(...new TextEncoder().encode(json))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const url = new URL(location.href);
  url.hash = `#/share/${b64}`;
  return url.toString();
}

export function parseShare(hash: string): Recipe | null {
  const m = /^#\/share\/([A-Za-z0-9_-]+)$/.exec(hash);
  if (!m || m[1].length > 60000) return null;
  try {
    const b64 = m[1].replace(/-/g, '+').replace(/_/g, '/');
    const bin = atob(b64 + '==='.slice((b64.length + 3) % 4));
    const json = new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
    const r = sanitizeRecipe(JSON.parse(json), MOLD_IDS);
    r.id = newId();
    return r;
  } catch {
    return null;
  }
}
