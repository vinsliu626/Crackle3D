// Mold asset cache. Builds run in a Web Worker; if workers are unavailable the build runs inline.
import type { BodyAsset } from '../geometry/build';
import { assetKey, assetRequest, buildAsset, type AssetReq } from './assetbuild';
import type { Recipe } from './recipe';
export { assetKey, assetRequest, type AssetReq } from './assetbuild';

const cache = new Map<string, Promise<BodyAsset>>();
let worker: Worker | null = null;
const pending = new Map<string, { resolve: (a: BodyAsset) => void; reject: (e: Error) => void; inline: () => void }>();

function getWorker(): Worker | null {
  if (worker) return worker;
  try {
    worker = new Worker(new URL('../workers/build.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (e: MessageEvent<{ key: string; asset?: BodyAsset; error?: string }>) => {
      const p = pending.get(e.data.key);
      if (!p) return;
      pending.delete(e.data.key);
      if (e.data.asset) p.resolve(e.data.asset); else p.reject(new Error(e.data.error ?? 'build failed'));
    };
    // A crashed worker: finish what was asked inline.
    worker.onerror = () => { for (const p of pending.values()) p.inline(); pending.clear(); worker = null; };
  } catch {
    worker = null;
  }
  return worker;
}

/** Loads (builds once, then caches) the asset for a request, a recipe, or a plain preset mold id. */
export function loadAsset(what: AssetReq | Recipe | string): Promise<BodyAsset> {
  const q: AssetReq = typeof what === 'string' ? { spec: { mold: what, edit: { sx: 1, sy: 1, sz: 1, round: 0, depth: 0.5, parts: [], bumps: [], cuts: [], outline: [], sym: true, fill: 1 } }, layers: [2], fine: false }
    : 'spec' in what ? what : assetRequest(what);
  const key = assetKey(q);
  let p = cache.get(key);
  if (p) return p;
  p = new Promise<BodyAsset>((resolve, reject) => {
    const inline = () => { try { resolve(buildAsset(key, q)); } catch (e) { reject(e as Error); } };
    const w = getWorker();
    if (!w) { inline(); return; }
    pending.set(key, { resolve, reject, inline });
    w.postMessage({ key, req: q });
  });
  cache.set(key, p);
  p.catch(() => cache.delete(key));
  // Keep the cache bounded (custom molds can produce many variants while editing).
  if (cache.size > 24) { const first = cache.keys().next().value; if (first !== undefined && first !== key) cache.delete(first); }
  return p;
}
