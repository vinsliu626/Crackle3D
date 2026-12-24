// Every option the DIY editors offer has a picture, and the sheets hold no pictures of options that are gone.
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import index from '../src/assets/pictures/index.json';
import { MOLDS } from '../src/geometry/molds';
import { FILLING_TYPES } from '../src/physics/materials';
import { FILLER_TYPES, SHELL_TYPES } from '../src/game/recipe';
import { ADORN, BENCH_TOOLS, COAT_TOOLS, COLOR_MODES, COVERAGE, FACES, FINISHES, HAND_TOOLS, PAINT_CARDS, PARTICLES, PATTERNS, QUICK_FILLINGS } from '../src/game/choices';

const OPTIONS: Record<keyof typeof index, readonly string[]> = {
  mold: MOLDS.map((m) => m.id), core: FILLER_TYPES, shell: SHELL_TYPES, filling: FILLING_TYPES,
  cover: COVERAGE.map(([k]) => k), face: FACES.map(([k]) => k), pattern: PATTERNS.map(([k]) => k),
  coat: COAT_TOOLS.map(([k]) => k), mode: COLOR_MODES.map(([k]) => k), paint: PAINT_CARDS.map(([k]) => k), finish: FINISHES.map(([k]) => k), adorn: ADORN.map(([k]) => k),
  demo: DEMOS.flatMap((d) => [d.id, d.id + '-in']), bench: BENCH_TOOLS.map(([k]) => k), tool: HAND_TOOLS.map(([k]) => k), decor: PARTICLES.map(([k]) => k), quick: QUICK_FILLINGS.map(([k]) => k),
};

/** Pixel size of a webp file (lossy or extended header). */
function size(file: string): [number, number] {
  const b = readFileSync(file);
  if (b.toString('latin1', 12, 16) === 'VP8X') return [b.readUIntLE(24, 3) + 1, b.readUIntLE(27, 3) + 1];
  return [b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff];
}

import { DEMOS } from '../src/game/demos';

describe('DIY option pictures (npm run pictures)', () => {
  it.each(Object.keys(OPTIONS) as (keyof typeof index)[])('%s: one picture per option', (group) => {
    const { cols, ids } = index[group], file = `src/assets/pictures/${group}.webp`;
    expect([...ids].sort()).toEqual([...OPTIONS[group]].sort());
    expect(existsSync(file)).toBe(true);
    const [w, h] = size(file);
    expect(w % cols).toBe(0);
    expect(h).toBe((w / cols) * Math.ceil(ids.length / cols));
  });
  it('covers every group', () => expect(Object.keys(index).sort()).toEqual(Object.keys(OPTIONS).sort()));
});
