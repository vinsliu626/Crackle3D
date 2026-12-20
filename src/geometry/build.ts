// Standard mold pipeline: SDF -> physics tet mesh + visual surface + shell tiles + embeddings.
// Every mold goes through this one path; no mold has its own deformation code.
import { buildTetMesh, TetMesh, Bounds } from './tetmesh';
import { buildSurface, SurfaceMesh } from './surface';
import { buildTiles, TileSet } from './tiles';
import { embedPoints, Embedding, SurfaceEmbedding, embedOnSurface } from './embed';
import type { SDF } from './sdf';

export interface BodyAsset {
  id: string;
  tet: TetMesh;
  surface: SurfaceMesh;
  visEmbed: Embedding;
  tiles: TileSet;
  /** Bond probes, A side then B side (2 * bonds). */
  /** Bond probes (A then B) bound to the physics surface. */
  probeSurf: SurfaceEmbedding;
  /** Tile centroids bound to the physics surface (tile normals come from the physics surface). */
  tileSurf: SurfaceEmbedding;
  /** Physics surface edge -> tiles touched (CSR) and bonds crossed (CSR). */
  skinTileStart: Uint32Array; skinTiles: Uint32Array;
  skinBondStart: Uint32Array; skinBonds: Uint32Array;
  /** Visual vertex -> one owning tile. */
  tileOfVert: Int32Array;
  /** Physics surface node -> owning tile (nearest), for fragment re-sticking and peeling. */
  tileOfNode: Int32Array;
  bounds: Bounds;
  buildMs: number;
}

export interface BuildOptions {
  targetNodes?: number;
  visualCell?: number;
  tileSize?: number;
  seed?: number;
}

export function buildBody(id: string, sdf: SDF, bounds: Bounds, opt: BuildOptions = {}): BodyAsset {
  const t0 = performance.now();
  const tet = buildTetMesh(sdf, bounds, opt.targetNodes ?? 520);
  // Rest the body on the table: lowest physics node at y = 0.
  let minY = Infinity;
  for (let i = 1; i < tet.nodes.length; i += 3) minY = Math.min(minY, tet.nodes[i]);
  for (let i = 1; i < tet.nodes.length; i += 3) tet.nodes[i] -= minY;
  const shifted: SDF = (x, y, z) => sdf(x, y + minY, z);
  const b2: Bounds = { min: [bounds.min[0], bounds.min[1] - minY, bounds.min[2]], max: [bounds.max[0], bounds.max[1] - minY, bounds.max[2]] };
  const surface = buildSurface(shifted, b2, opt.visualCell ?? 0.042);
  const visEmbed = embedPoints(tet.nodes, tet.tets, tet.spacing, surface.positions);
  const tiles = buildTiles(surface, opt.tileSize ?? 0.15, opt.seed ?? 7);
  const bc = tiles.bonds.count;
  const probes = new Float32Array(bc * 6);
  probes.set(tiles.bonds.probeA, 0);
  probes.set(tiles.bonds.probeB, bc * 3);
  const probeSurf = embedOnSurface(tet.nodes, tet.surface, probes);
  const tileSurf = embedOnSurface(tet.nodes, tet.surface, tiles.centroid);

  // Triangle centroid grid for nearest-tile queries.
  const I = surface.indices, P = surface.positions;
  const triCount = I.length / 3;
  const cell = (opt.tileSize ?? 0.15) * 0.6;
  const grid = new Map<number, number[]>();
  const cen = new Float32Array(triCount * 3);
  for (let t = 0; t < triCount; t++) {
    for (let k = 0; k < 3; k++) cen[t * 3 + k] = (P[I[t * 3] * 3 + k] + P[I[t * 3 + 1] * 3 + k] + P[I[t * 3 + 2] * 3 + k]) / 3;
    const key = gkey(cen[t * 3], cen[t * 3 + 1], cen[t * 3 + 2], cell);
    let l = grid.get(key);
    if (!l) { l = []; grid.set(key, l); }
    l.push(t);
  }
  const nearestTile = (x: number, y: number, z: number): number => {
    let best = -1, bd = Infinity;
    for (let ring = 0; ring < 5 && best < 0; ring++) {
      const ci = Math.floor(x / cell), cj = Math.floor(y / cell), ck = Math.floor(z / cell);
      for (let i = ci - ring; i <= ci + ring; i++) for (let j = cj - ring; j <= cj + ring; j++) for (let k = ck - ring; k <= ck + ring; k++) {
        const l = grid.get(((i + 512) * 1024 + (j + 512)) * 1024 + (k + 512));
        if (!l) continue;
        for (const t of l) {
          const d = (cen[t * 3] - x) ** 2 + (cen[t * 3 + 1] - y) ** 2 + (cen[t * 3 + 2] - z) ** 2;
          if (d < bd) { bd = d; best = t; }
        }
      }
    }
    return best < 0 ? 0 : tiles.tileOfTri[best];
  };

  const bondKey = new Map<number, number>();
  for (let i = 0; i < bc; i++) bondKey.set(tiles.bonds.a[i] * tiles.count + tiles.bonds.b[i], i);
  const ne = tet.surfaceEdges.length / 2;
  const tileLists: number[][] = [], bondLists: number[][] = [];
  const N = tet.nodes;
  for (let e = 0; e < ne; e++) {
    const a = tet.surfaceEdges[e * 2] * 3, b = tet.surfaceEdges[e * 2 + 1] * 3;
    const touched: number[] = [], crossed: number[] = [];
    let prev = -1;
    for (let s = 0; s <= 6; s++) {
      const f = s / 6;
      const tile = nearestTile(N[a] + (N[b] - N[a]) * f, N[a + 1] + (N[b + 1] - N[a + 1]) * f, N[a + 2] + (N[b + 2] - N[a + 2]) * f);
      if (!touched.includes(tile)) touched.push(tile);
      if (prev >= 0 && tile !== prev) {
        const bi = bondKey.get(Math.min(prev, tile) * tiles.count + Math.max(prev, tile));
        if (bi !== undefined && !crossed.includes(bi)) crossed.push(bi);
      }
      prev = tile;
    }
    tileLists.push(touched); bondLists.push(crossed);
  }
  const csr = (lists: number[][]) => {
    const start = new Uint32Array(lists.length + 1);
    for (let i = 0; i < lists.length; i++) start[i + 1] = start[i] + lists[i].length;
    const data = new Uint32Array(start[lists.length]);
    for (let i = 0; i < lists.length; i++) data.set(lists[i], start[i]);
    return [start, data] as const;
  };
  const [skinTileStart, skinTiles] = csr(tileLists);
  const [skinBondStart, skinBonds] = csr(bondLists);

  const tileOfVert = new Int32Array(P.length / 3).fill(-1);
  for (let t = 0; t < triCount; t++) for (let k = 0; k < 3; k++) {
    const v = I[t * 3 + k];
    if (tileOfVert[v] < 0) tileOfVert[v] = tiles.tileOfTri[t];
  }
  const tileOfNode = new Int32Array(N.length / 3).fill(-1);
  for (let i = 0; i < N.length / 3; i++) if (tet.isSurface[i]) tileOfNode[i] = nearestTile(N[i * 3], N[i * 3 + 1], N[i * 3 + 2]);

  return {
    id, tet, surface, visEmbed, tiles, probeSurf, tileSurf,
    skinTileStart, skinTiles, skinBondStart, skinBonds, tileOfVert, tileOfNode,
    bounds: b2, buildMs: performance.now() - t0,
  };
}

function gkey(x: number, y: number, z: number, cell: number): number {
  return ((Math.floor(x / cell) + 512) * 1024 + (Math.floor(y / cell) + 512)) * 1024 + (Math.floor(z / cell) + 512);
}
