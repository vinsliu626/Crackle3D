// Builds mold assets (SDF -> tet mesh, visual surface, shell tile layers, embeddings) off the main thread.
import { buildAsset, type AssetReq } from '../game/assetbuild';

self.onmessage = (e: MessageEvent<{ key: string; req: AssetReq }>) => {
  const { key, req } = e.data;
  try {
    const asset = buildAsset(key, req);
    const transfer: ArrayBuffer[] = [];
    collect(asset, transfer, new Set());
    (self as unknown as Worker).postMessage({ key, asset }, transfer);
  } catch (err) {
    postMessage({ key, error: err instanceof Error ? err.message : String(err) });
  }
};

function collect(o: unknown, out: ArrayBuffer[], seen: Set<ArrayBuffer>): void {
  if (!o || typeof o !== 'object') return;
  if (ArrayBuffer.isView(o)) { const b = o.buffer as ArrayBuffer; if (!seen.has(b)) { seen.add(b); out.push(b); } return; }
  for (const v of Object.values(o as Record<string, unknown>)) collect(v, out, seen);
}
