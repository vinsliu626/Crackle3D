// Builds mold assets (SDF -> tet mesh, visual surface, shell tiles, embeddings) off the main thread.
import { MOLDS } from '../geometry/molds';
import { buildBody } from '../geometry/build';

self.onmessage = (e: MessageEvent<{ id: string }>) => {
  const id = e.data.id;
  const m = MOLDS.find((x) => x.id === id);
  if (!m) { postMessage({ id, error: 'unknown mold' }); return; }
  try {
    const asset = buildBody(m.id, m.sdf, m.bounds, m.build);
    const transfer: ArrayBuffer[] = [];
    collect(asset, transfer, new Set());
    (self as unknown as Worker).postMessage({ id, asset }, transfer);
  } catch (err) {
    postMessage({ id, error: String(err) });
  }
};

function collect(o: unknown, out: ArrayBuffer[], seen: Set<ArrayBuffer>): void {
  if (!o || typeof o !== 'object') return;
  if (ArrayBuffer.isView(o)) { const b = o.buffer as ArrayBuffer; if (!seen.has(b)) { seen.add(b); out.push(b); } return; }
  for (const v of Object.values(o as Record<string, unknown>)) collect(v, out, seen);
}
