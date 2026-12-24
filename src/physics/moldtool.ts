// Taking a toy out of its mold. The two halves of the mold are rigid and the toy sticks to both: every node near the
// surface is tied to its half by a spring that lets go once it is stretched too far. Pulling a half away stretches
// the toy and peels it off from the parting line outwards; how far it follows depends on how sticky and how soft it is.
// As in any peeling, the load sits at the edge of what still holds: a node whose neighbours are off lets go sooner, so
// no single spot is left behind and drawn out into a tip.
import type { World } from './world';

export class MoldTool {
  private readonly count = [0, 0];
  /** For every node of a half: its neighbours on the skin, as places in the same half's list. */
  private readonly near: number[][][] = [[], []];
  on = false;
  constructor(private readonly w: World) {}

  /** Closes the mold around the toy as it is now. */
  close(): void {
    const w = this.w, x = w.body.x, N = w.asset.tetNbr, T = w.asset.tet.tets, skin = new Map<number, Set<number>>(), cx = w.center()[0];
    for (let t = 0; t < N.length / 4; t++) for (let k = 0; k < 4; k++) if (N[t * 4 + k] < 0) {
      const f = [0, 1, 2, 3].filter((j) => j !== k).map((j) => T[t * 4 + j]);
      for (const a of f) { let s = skin.get(a); if (!s) skin.set(a, s = new Set()); for (const b of f) if (b !== a) s.add(b); }
    }
    for (let i = 0; i < 2; i++) {
      const g = w.grabs[i];
      g.nodes.length = g.ox.length = g.oy.length = g.oz.length = g.held.length = 0;
      for (const n of skin.keys()) if (x[n * 3] < cx === (i === 0)) { g.nodes.push(n); g.ox.push(x[n * 3]); g.oy.push(x[n * 3 + 1]); g.oz.push(x[n * 3 + 2]); g.held.push(true); }
      g.tx = g.ty = g.tz = 0; g.released = 0; g.stretch = 0;
      g.breakDistance = 0.03 + 0.12 * w.filler.stick;
      const place = new Map(g.nodes.map((n, k) => [n, k]));
      this.near[i] = g.nodes.map((n) => [...skin.get(n)!].flatMap((q) => place.get(q) ?? []));
      g.limit = g.nodes.map(() => g.breakDistance);
      // What a node's share of the skin can hold before it comes off the wall: enough to stretch the toy by a tenth
      // (hardly sticky) to a third (very sticky).
      g.compliance = g.breakDistance / (3 * w.filler.mu * (0.06 + 0.26 * w.filler.stick) * ((2 * Math.PI * w.extent() ** 2) / Math.max(1, g.nodes.length)));
      g.active = g.nodes.length > 0; g.still = true;
      this.count[i] = g.nodes.length;
    }
    this.on = true;
  }

  /** Moves half `i` (0 left, 1 right) out by `d`. */
  pull(i: 0 | 1, d: number): void { if (this.on) { const g = this.w.grabs[i]; g.tx = (i ? 1 : -1) * Math.max(0, d); g.still = d <= 0; } }

  /** Once per step, after the world let go of what was stretched too far. */
  after(): void {
    if (!this.on) return;
    const w = this.w;
    for (let i = 0; i < 2; i++) {
      const g = w.grabs[i];
      if (!g.active) continue;
      let left = 0;
      for (let k = 0; k < g.held.length; k++) {
        if (!g.held[k]) continue;
        left++;
        const near = this.near[i][k];
        let on = 0;
        for (const q of near) if (g.held[q]) on++;
        g.limit![k] = g.breakDistance * (near.length ? (on / near.length) ** 1.5 : 0);
      }
      if (left > this.count[i] * 0.02) continue;
      g.active = false; g.still = false; g.limit = undefined;
      // Air rushes into the gap: the smack of a half coming free.
      w.bus.emit('Demold', g.tx, w.center()[1], 0, Math.min(1, 0.45 + 0.5 * w.filler.stick), w.extent(), 0, 0);
    }
    if (!w.grabs[0].active && !w.grabs[1].active) this.on = false;
  }

  cancel(): void { if (this.on) { this.on = false; for (const g of this.w.grabs) { g.active = false; g.still = false; g.limit = undefined; } } }
}
