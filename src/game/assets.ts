// Mold asset cache. Builds run in a Web Worker; if workers are unavailable the build runs inline.
import type { BodyAsset } from '../geometry/build';
import { buildBody } from '../geometry/build';
import { getMold } from '../geometry/molds';

const cache = new Map<string, Promise<BodyAsset>>();
let worker: Worker | null = null;
const pending = new Map<string, { resolve: (a: BodyAsset) => void; reject: (e: Error) => void }>();

function getWorker(): Worker | null {
  if (worker) return worker;
  try {
    worker = new Worker(new URL('../workers/build.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (e: MessageEvent<{ id: string; asset?: BodyAsset; error?: string }>) => {
      const p = pending.get(e.data.id);
      if (!p) return;
      pending.delete(e.data.id);
      if (e.data.asset) p.resolve(e.data.asset); else p.reject(new Error(e.data.error ?? 'build failed'));
    };
    worker.onerror = () => { for (const p of pending.values()) p.reject(new Error('worker failed')); pending.clear(); worker = null; };
  } catch {
    worker = null;
  }
  return worker;
}

export function loadAsset(id: string): Promise<BodyAsset> {
  let p = cache.get(id);
  if (p) return p;
  p = new Promise<BodyAsset>((resolve, reject) => {
    const w = getWorker();
    const inline = () => { const m = getMold(id); resolve(buildBody(m.id, m.sdf, m.bounds, m.build)); };
    if (!w) { inline(); return; }
    pending.set(id, { resolve, reject: () => { try { inline(); } catch (e) { reject(e as Error); } } });
    w.postMessage({ id });
  });
  cache.set(id, p);
  p.catch(() => cache.delete(id));
  return p;
}
