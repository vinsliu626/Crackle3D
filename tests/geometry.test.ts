import { describe, it, expect } from 'vitest';
import { sphere } from '../src/geometry/sdf';
import { buildBody } from '../src/geometry/build';
import { signedTetVolume } from '../src/geometry/tetmesh';

describe('mold pipeline on the round squishy', () => {
  const body = buildBody('ball', sphere(0, 1, 0, 1), { min: [-1, 0, -1], max: [1, 2, 1] });

  it('builds a positively oriented tet mesh close to the sphere volume', () => {
    const { nodes, tets } = body.tet;
    let vol = 0, minVol = Infinity;
    for (let t = 0; t < tets.length / 4; t++) {
      const v = signedTetVolume(nodes, tets[t * 4], tets[t * 4 + 1], tets[t * 4 + 2], tets[t * 4 + 3]);
      vol += v; minVol = Math.min(minVol, v);
    }
    console.log(`nodes ${nodes.length / 3} tets ${tets.length / 4} surfTris ${body.tet.surface.length / 3} vol ${vol.toFixed(3)} minTet ${minVol.toExponential(2)} build ${body.buildMs.toFixed(0)}ms`);
    expect(minVol).toBeGreaterThan(0);
    expect(vol).toBeGreaterThan((4 / 3) * Math.PI * 0.9);
    expect(vol).toBeLessThan((4 / 3) * Math.PI * 1.05);
  });

  it('has a closed outward surface', () => {
    const s = body.tet.surface, p = body.tet.nodes;
    let v = 0;
    for (let t = 0; t < s.length; t += 3) {
      const a = s[t] * 3, b = s[t + 1] * 3, c = s[t + 2] * 3;
      v += p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) - p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c]) + p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c]);
    }
    expect(v / 6).toBeGreaterThan(3.7);
    const edges = body.tet.edgeOpposite;
    let open = 0;
    for (let i = 1; i < edges.length; i += 2) if (edges[i] < 0) open++;
    expect(open).toBe(0);
  });

  it('builds tiles and bonds over the visual surface', () => {
    const { tiles } = body;
    console.log(`visual verts ${body.surface.positions.length / 3} tris ${body.surface.indices.length / 3} tiles ${tiles.count} bonds ${tiles.bonds.count}`);
    expect(tiles.count).toBeGreaterThan(300);
    expect(tiles.bonds.count).toBeGreaterThan(tiles.count * 2);
    // Every visual vertex is embedded with weights that sum to one.
    const w = body.visEmbed.w;
    for (let i = 0; i < w.length; i += 4) expect(Math.abs(w[i] + w[i + 1] + w[i + 2] + w[i + 3] - 1)).toBeLessThan(1e-4);
  });
});
