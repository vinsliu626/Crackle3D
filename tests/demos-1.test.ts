// The demo recipes: ordinary recipes that build, hold together, crack, and let their filling out when squeezed.
import { describe, expect, it } from 'vitest';
import { DEMOS } from '../src/game/demos';
import { checkDemos } from './democheck';
describe('demo recipes', () => {
  it('there are fifteen, each with its own id', () => { expect(DEMOS.length).toBe(15); expect(new Set(DEMOS.map((d) => d.id)).size).toBe(15); });
  checkDemos(0, 5);
});
