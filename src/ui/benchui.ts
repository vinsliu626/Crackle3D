// Puts the right station on the workbench for the step and the tool in hand, and what it makes into the recipe.
import type { App } from '../app';
import { compileMold } from '../geometry/moldspec';
import { FILLINGS } from '../physics/materials';
import { LIMITS, defaultCapsule, type Recipe } from '../game/recipe';
import { previewRecipe, type DiyStep } from '../game/diy';
import type { BenchTool } from '../game/choices';
import { DECOR } from '../game/decorkinds';
import { LevelTable } from '../craft/pour';
import { BowlStation, InjectStation, KnifeStation, LampStation, MoldStation, PipeStation, PourStation, type Station, type V3 } from '../craft/stations';
import type { Hand } from '../render/bench';
import type { PropKind } from '../render/props';
import { h } from './dom';
import type { MoldUi } from './moldpanel';
import type { FillUi } from './fillpanel';
import type { ShellUi } from './shellpanel';
import type { PaintUi } from './paintpanel';
import type { AdornUi } from './adornpanel';
import { cast, mixReadout, newDemoldUi, newMixUi, openMix, type MixUi } from './mixpanel';

export interface BenchHost {
  recipe(): Recipe;
  edit(fn: (r: Recipe) => void, delay?: number): void;
  rerender(): void;
  toast(m: string): void;
  step(): DiyStep;
  goto(s: DiyStep): void;
  /** Something else has the panel or the pointer (structure list, colour dropper): hands off. */
  away(): boolean;
  mold: MoldUi; fill: FillUi; shell: ShellUi; paint: PaintUi; adorn: AdornUi;
}

const COAT: Record<ShellUi['coat']['tool'], PropKind> = { brush: 'brush', spray: 'spray', spatula: 'spatula', roller: 'roller', wipe: 'sponge' };
const PAINT: Record<PaintUi['brush']['tool'], PropKind> = { brush: 'paintbrush', air: 'airbrush', splat: 'paintbrush', drip: 'dropper', stamp: 'stamp', erase: 'sponge' };

export class BenchUi {
  readonly mix = newMixUi(); readonly demold = newDemoldUi();
  readonly live = h('p', { class: 'readout', role: 'status' });
  private key = '';
  private pour: PourStation | null = null;
  private toy = -1;
  constructor(private readonly app: App, private readonly on: BenchHost) {}

  /** A step was opened (also when it is opened again). */
  opened(step: DiyStep): void {
    if (step === 'mix') { this.pour = null; openMix(this.mix, this.on.recipe()); }
    if (step === 'demold') Object.assign(this.demold, newDemoldUi());
  }

  /** After the panel was drawn: the station and the tool in hand that go with it. */
  sync(): void {
    const step = this.on.step(), app = this.app, key = this.on.away() ? '' : this.want(step);
    if (key !== this.key) {
      if (this.key === 'mold') app.phys.tool({ op: 'cancel' });
      this.key = key;
      app.station = key ? this.make(key) : null;
      if (key === 'mold') this.shown(true);
    }
    this.tune(app.station);
    document.querySelector('.diy')?.classList.toggle('away', !!app.station?.clears);
    app.bench.hand = this.on.away() || app.station ? null : this.hand(step);
    app.input.hover = app.bench.hand ? (q) => { app.bench.touch = q ? { p: [q[0], q[1], q[2]], n: [q[3], q[4], q[5]] } : null; } : null;
    if (!app.bench.hand) app.bench.touch = null;
  }

  private want(step: DiyStep): string {
    const { mold, fill, shell, adorn } = this.on;
    switch (step) {
      case 'mold': return mold.tab === 'shape' && mold.knife ? 'knife' : '';
      case 'mix': return this.mix.phase === 'bowl' ? 'bowl' : this.mix.phase === 'pour' && this.pour ? 'pour' : '';
      case 'filling': return fill.tool === 'hand' ? '' : fill.tool;
      case 'demold': return this.demold.tool === 'lamp' ? 'lamp' : this.demold.tool === 'mold' && !this.demold.out ? 'mold' : '';
      case 'shell': return shell.lamp && this.on.recipe().shells.length ? 'shell-lamp' : '';
      case 'adorn': return adorn.brush.kind === 'cream' && adorn.brush.count <= 1 && adorn.sel === null ? 'pipe' : '';
      default: return '';
    }
  }

  private make(key: string): Station | null {
    const app = this.app, on = this.on, world = () => app.world;
    switch (key) {
      case 'bowl': return new BowlStation(this.mix.bowl);
      case 'pour': return this.pour;
      case 'knife': return new KnifeStation(world, (c) => {
        const r = on.recipe();
        if (r.moldEdit.cuts.length >= LIMITS.cuts) { on.toast(`最多切 ${LIMITS.cuts} 刀`); return; }
        // Cuts live in the mold's own space, before the build set it on the mat.
        const lift = compileMold({ mold: r.mold, edit: r.moldEdit }).bounds.min[1] - app.world.made.bounds.min[1];
        on.edit((q) => { q.moldEdit.cuts.push({ ...c, d: c.d + c.ny * lift }); }, 0); on.rerender();
      }, (m) => on.toast(m));
      case 'syringe': case 'bag': return new InjectStation(key, world, (p, r) => {
        if (on.recipe().fillings.length >= LIMITS.fillings) { on.toast(`最多 ${LIMITS.fillings} 个夹心`); return; }
        on.edit((q) => { q.fillings.push({ ...defaultCapsule(on.fill.type, ...p, r), color: on.fill.color }); on.fill.sel = q.fillings.length - 1; }, 0); on.rerender();
      });
      case 'pipe': return new PipeStation(world, (p, n, s) => {
        const b = on.adorn.brush, list = [{ p, n }, ...(b.mirror && Math.abs(p[0]) > 0.03 ? [{ p: [-p[0], p[1], p[2]] as V3, n: [-n[0], n[1], n[2]] as V3 }] : [])];
        if (on.recipe().decor.placed.length + list.length > LIMITS.placed) { on.toast(`最多贴 ${LIMITS.placed} 个`); return; }
        on.edit((q) => { for (const o of list) q.decor.placed.push({ kind: 'cream', x: o.p[0], y: o.p[1], z: o.p[2], nx: o.n[0], ny: o.n[1], nz: o.n[2], s: s, color: b.color, rot: b.rot, attach: b.attach }); }, 0); on.rerender();
      }, (p) => on.recipe().decor.placed.some((q) => q.nx !== undefined && q.kind !== 'glitter' && Math.hypot(q.x - p[0], q.y - p[1], q.z - p[2]) < DECOR[q.kind].size * q.s * 0.7));
      case 'mold': return new MoldStation(world, (i, d) => app.phys.tool({ op: 'moldPull', i, d }), () => { this.demold.out = true; on.toast('啵——脱模成功'); on.rerender(); });
      case 'lamp': return new LampStation(world, () => on.recipe().filler.cure ?? 1, (c) => { if (c !== (on.recipe().filler.cure ?? 1)) { on.edit((r) => { if (c >= 0.995) delete r.filler.cure; else r.filler.cure = c; }, 0); on.toast(c >= 0.995 ? '固化好了' : `固化了 ${Math.round(c * 100)}%`); on.rerender(); } });
      case 'shell-lamp': { const L = () => on.recipe().shells[Math.min(on.shell.sel, on.recipe().shells.length - 1)]; return new LampStation(world, () => L()?.sliders.cure ?? 1, (c) => { if (L() && c !== (L().sliders.cure ?? 1)) { on.edit(() => { L().sliders.cure = c >= 0.995 ? 1 : c; }, 0); on.toast(c >= 0.995 ? '这层壳固化好了' : `这层壳固化了 ${Math.round(c * 100)}%`); on.rerender(); } }); }
    }
    return null;
  }

  /** What the panel says about the tool in hand. */
  private tune(s: Station | null): void {
    if (s instanceof BowlStation) { s.tool = this.mix.tool; s.type = this.mix.type; s.color = this.mix.color; if (s.tool !== 'stick') this.mix.bowl.lift(); }
    if (s instanceof InjectStation) { const f = this.on.fill; s.color = f.color; s.depth = f.depth; s.thick = { liquid: 0.15, semi: 0.6, grain: 0.7, special: 0.6, gas: 0 }[FILLINGS[f.type].kind]; }
    if (s instanceof PipeStation) s.color = this.on.adorn.brush.color;
  }

  private hand(step: DiyStep): Hand | null {
    const { shell, paint, adorn } = this.on;
    if (step === 'shell' && shell.on) return { prop: COAT[shell.coat.tool], color: shell.coat.color, size: shell.coat.size };
    if (step === 'paint') return { prop: PAINT[paint.brush.tool], color: paint.brush.color, size: paint.brush.size };
    if (step === 'adorn') return { prop: 'tweezers', color: adorn.brush.color, size: 0.2, ...(adorn.sel === null ? { decor: { kind: adorn.brush.kind, size: adorn.brush.size } } : {}) };
    return null;
  }

  /** The toy of the current recipe is there: the mold closes around it. */
  shown(again = false): void {
    const gen = this.app.world.gen;
    if (this.key !== 'mold' || (!again && gen === this.toy)) return;
    this.toy = gen;
    this.app.bench.closeMold();
    this.app.station = this.make('mold');
    this.app.phys.tool({ op: 'moldOn' });
  }
  pullBoth(): void { if (this.app.station instanceof MoldStation) this.app.station.both(); }
  /** Back into the mold, as it came out of the bowl. */
  closeAgain(): void { this.demold.out = false; this.demold.tool = 'mold'; this.app.resetToy(); this.on.rerender(); }

  async startPour(): Promise<void> {
    const app = this.app, r = this.on.recipe();
    // The empty mold, whole: an earlier pour may have left the toy lower.
    await app.show({ ...previewRecipe(r, 'mix'), moldEdit: { ...r.moldEdit, fill: 1 } });
    if (this.on.step() !== 'mix' || this.mix.phase !== 'bowl') return;
    const M = app.world.made, P = M.surface.positions;
    let top = 1;
    for (let i = 1; i < P.length; i += 3) if (P[i] > P[top]) top = i;
    this.pour = new PourStation(this.mix.bowl, new LevelTable(M.tet.nodes, M.tet.tets), M.surface, [P[top - 1], P[top], P[top + 1]]);
    this.mix.phase = 'pour'; this.on.rerender();
  }
  stopPour(done: boolean): void {
    const p = this.pour;
    if (!p) return;
    if (!done) { this.mix.phase = 'bowl'; this.pour = null; this.on.rerender(); return; }
    if (p.level < 0.3) { this.on.toast('再倒一点，至少要到模具三分之一高'); return; }
    this.on.edit((r) => { cast(r, this.mix.bowl, p.level); }, 0);
    this.mix.bowl.take(p.volume); this.mix.remember(this.on.recipe());
    this.mix.phase = 'done'; this.pour = null; this.on.rerender();
  }

  pickMix(t: MixUi['tool']): void { this.mix.tool = t; this.on.rerender(); }

  private seen = 0;
  /** Every drawn frame: live readings. */
  frame(): void {
    const app = this.app, now = performance.now();
    if (app.bench.touch && app.input.mode === 'idle' && matchMedia('(pointer: coarse)').matches) app.bench.touch = null;
    if (now - this.seen < 150) return;
    this.seen = now;
    const s = app.station, step = this.on.step();
    const t = step === 'mix' ? mixReadout(this.mix, this.pour) : s instanceof LampStation ? `固化 ${Math.round(s.cure * 100)}%` : '';
    if (this.live.textContent !== t) this.live.textContent = t;
    this.live.classList.toggle('hidden', !t);
  }

  /** The tool of the rack that is in hand now. */
  current(): BenchTool | null {
    const { mold, fill, shell, adorn } = this.on;
    switch (this.on.step()) {
      case 'mold': return mold.tab === 'shape' && mold.knife ? 'knife' : 'mold';
      case 'mix': return this.mix.phase !== 'bowl' ? 'mold' : this.mix.tool === 'jug' ? 'bowl' : this.mix.tool;
      case 'filling': return fill.tool === 'hand' ? null : fill.tool;
      case 'demold': return this.demold.tool;
      case 'shell': return shell.lamp ? 'lamp' : shell.on && shell.coat.tool !== 'wipe' ? shell.coat.tool : null;
      case 'paint': return 'palette';
      case 'adorn': return adorn.brush.kind === 'cream' ? 'bag' : 'tweezers';
      default: return null;
    }
  }

  /** A tool taken from the rack: the step it belongs to, with it in hand. */
  pick(id: BenchTool): void {
    const { mold, fill, shell, adorn } = this.on, step = this.on.step();
    const at = (s: DiyStep, set: () => void) => { if (step !== s) this.on.goto(s); set(); this.on.rerender(); };
    switch (id) {
      case 'mold': return step === 'demold' ? this.closeAgain() : at('mold', () => { mold.tab = 'preset'; mold.knife = false; });
      case 'knife': return at('mold', () => { mold.tab = 'shape'; mold.knife = true; mold.sculpt.on = false; });
      case 'bowl': return at('mix', () => { this.mix.phase = 'bowl'; this.mix.tool = 'jug'; });
      case 'stick': case 'dropper': return at('mix', () => { this.mix.phase = 'bowl'; this.mix.tool = id; });
      case 'syringe': return at('filling', () => { fill.tool = 'syringe'; });
      case 'lamp': return step === 'shell' && this.on.recipe().shells.length ? at('shell', () => { shell.lamp = true; shell.on = false; }) : at('demold', () => { this.demold.tool = 'lamp'; });
      case 'brush': case 'spray': case 'spatula': case 'roller': return at('shell', () => { shell.on = true; shell.lamp = false; shell.coat.tool = id; });
      case 'palette': return at('paint', () => {});
      case 'tweezers': return at('adorn', () => { if (adorn.brush.kind === 'cream') { adorn.brush.kind = 'star'; adorn.brush.color = DECOR.star.color; } });
      case 'bag': return step === 'filling' ? at('filling', () => { fill.tool = 'bag'; }) : at('adorn', () => { adorn.sel = null; adorn.brush.kind = 'cream'; adorn.brush.color = DECOR.cream.color; adorn.brush.count = 1; });
    }
  }
}
