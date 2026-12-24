// Screens and HUD (plain DOM). Hash routes: #/home #/play #/asmr #/endless #/diy #/demos #/collection #/lab #/settings.
import { layerAt, type App } from '../app';
import { FILLERS, SHELLS, FillerType, ShellType } from '../physics/materials';
import { MOLD_IDS } from '../geometry/molds';
import { Recipe, defaultRecipe, defaultShell, outerShell, cloneRecipe, newId, FILLER_TYPES, SHELL_TYPES, sanitizeRecipe } from '../game/recipe';
import { DIY_STEPS, DIY_NAMES, DiyStep, applyMold, previewRecipe } from '../game/diy';
import { randomRecipe } from '../game/demos';
import { listToys, loadBroken, saveBroken, saveToy, getMeta, setMeta, exportJSON, importJSON, shareLink, parseShare, clearAll, type SavedToy } from '../store/saves';
import { demoCards, shellSummary, toyCard, type GalleryCtx } from './gallery';
import type { Quality } from '../physics/world';
import type { Frozen } from '../physics/freeze';
import { h, slider, range, select, toggleRow, download } from './dom';
import { dropper } from './colorpick';
import type { Touch } from './ctx';
import { SHELL_SLIDERS, coatAt, newShellUi, shellPanel } from './shellpanel';
import { newPaintUi, paintAt, paintPanel, type PaintCtx } from './paintpanel';
import { adornAt, adornPanel, newAdornUi } from './adornpanel';
import { structPanel } from './structpanel';
import { BenchUi } from './benchui';
import { demoldPanel, mixPanel } from './mixpanel';
import { rack } from './rack';
import { CHANNELS, DEFAULT_MIX } from '../audio/engine';
import { moldPanel, newMoldUi, sculptAt, type MoldCtx } from './moldpanel';
import { corePanel } from './corepanel';
import { fillPanel, newFillUi, placeSac, type FillCtx } from './fillpanel';
import { History } from '../game/history';
import { HAND_TOOLS, PARTICLES } from '../game/choices';
import { picture, pictured } from './pictures';

const FILLER_SLIDERS: ['soft' | 'elastic' | 'viscous' | 'rebound' | 'density', string, string][] = [['soft', '软硬', '越高越软，按得越深'], ['elastic', '弹性', '越高回弹越有力'], ['viscous', '黏滞', '越高越慢、越黏'], ['rebound', '回弹速度', '越高越快恢复原形'], ['density', '密度', '越高越重、越沉']];
export class UI {
  private screen = '';
  private hud: { el: HTMLElement; frame: () => void } | null = null;
  private recipe: Recipe = defaultRecipe('ball');
  private diyStep: DiyStep = 'mold';
  private settings = { showFps: false, haptics: true };
  private endlessCount = 0;
  private idleT = 0;
  private toastEl: HTMLElement;
  private draftTimer = 0;
  private reloadTimer = 0;
  /** DIY undo / redo, and the recipe as of the last recorded step. */
  private history = new History();
  private lastState = '';
  private moldUi = newMoldUi();
  private fillUi = newFillUi();
  private shellUi = newShellUi();
  private paintUi = newPaintUi();
  private adornUi = newAdornUi();
  private bench!: BenchUi;
  /** DIY: the list of all parts instead of the step's own panel; a cut through the toy (offset, turn). */
  private structOn = false;
  private cutAt: { offset: number; turn: number } | null = null;
  /** DIY advanced mode: every physical parameter, not just the main sliders. */
  private diyAdvanced = localStorage.getItem('crackle.diyAdvanced') === '1';
  private readonly coarse = matchMedia('(pointer: coarse)');
  /** Endless mode re-coats once this fraction of the shell has come off and the hands have been away for a moment. */
  private static readonly ENDLESS_EXPOSURE = 0.55;
  /** The recipe object last applied to the simulation for play (DIY previews and the lab clear it). */
  private applied: Recipe | null = null;

  constructor(private app: App, private root: HTMLElement) {
    this.toastEl = h('div', { class: 'toast', role: 'status', 'aria-live': 'polite' });
    try { Object.assign(this.settings, JSON.parse(localStorage.getItem('crackle.settings') ?? '{}')); } catch { /* ignore */ }
    window.addEventListener('hashchange', () => this.route());
    window.addEventListener('resize', () => this.frame(this.screen));
    app.hooks.frame = () => this.hud?.frame();
    app.hooks.step = (w, dt) => this.onStep(dt, w.bus.events, w.bus.count);
    this.app.audio.setVolume(Number(localStorage.getItem('crackle.volume') ?? 0.85), localStorage.getItem('crackle.muted') === '1');
    this.app.audio.settings.samples = localStorage.getItem('crackle.samples') !== '0';
    this.app.audio.setTone(Number(localStorage.getItem('crackle.tone') ?? 0.5));
    try { const m = JSON.parse(localStorage.getItem('crackle.mix') ?? '{}') as Record<string, unknown>; this.app.audio.setMix(Object.fromEntries(CHANNELS.flatMap(([c]) => (typeof m[c] === 'number' && Number.isFinite(m[c]) ? [[c, Math.min(1, Math.max(0, m[c] as number))]] : [])))); } catch { /* damaged entry: as mixed */ }
  }

  async init(): Promise<void> {
    const last = await getMeta<Recipe>('last');
    if (last) { this.recipe = sanitize(last); await this.make(); }
    else this.applied = null;
    this.route();
  }

  /** Puts the current recipe's toy on the mat: a new one, or the one that was put away half broken. */
  private make(state?: Frozen): Promise<void> {
    const r = this.applied = this.recipe;
    return this.app.loadRecipe(r, state).catch((e: Error) => { if (this.recipe === r) this.toast(`这个捏捏做不出来：${e.message}`); });
  }
  private go(hash: string): void { if (location.hash === hash) this.route(); else location.hash = hash; }

  private route(): void {
    const hash = location.hash || '#/home';
    const shared = parseShare(hash);
    if (shared) { this.recipe = shared; void this.make(); this.toast('已打开分享的捏捏，可在完成页保存到收藏'); history.replaceState(null, '', '#/play'); this.show('play'); return; }
    const name = hash.slice(2).split('/')[0] || 'home';
    this.show(['home', 'play', 'asmr', 'endless', 'diy', 'demos', 'collection', 'lab', 'settings'].includes(name) ? name : 'home');
  }

  private show(name: string): void {
    this.screen = name;
    this.hud = null;
    this.app.input.paint = this.app.input.paintEnd = null;
    this.touch = this.picking = null; this.xrayOn = false; this.cutAt = null; this.structOn = false;
    dropper.pick = name === 'diy' ? (done) => { this.picking = done; this.hold(); this.toast('点捏捏，取那里的颜色'); } : null;
    this.app.input.tool = 'finger';
    this.app.labCancel();
    this.app.station = null; this.app.bench.hand = null; this.app.bench.touch = null; this.app.input.hover = null;
    // Leaving the DIY filling step: solid again (every other way out of it reloads the toy anyway).
    this.app.setLook({ xray: false, section: null, painting: [] });
    this.root.replaceChildren(this.toastEl);
    document.body.dataset.screen = name;
    this.frame(name);
    if (name !== 'diy' && name !== 'lab' && this.applied !== this.recipe) void this.make();
    if (name === 'diy' || name === 'lab') this.applied = null;
    switch (name) {
      case 'home': this.home(); break;
      case 'play': case 'endless': this.play(name); break;
      case 'asmr': this.asmr(); break;
      case 'diy': this.diy(); break;
      case 'demos': this.demos(); break;
      case 'collection': void this.collection(); break;
      case 'lab': this.lab(); break;
      case 'settings': this.settingsScreen(); break;
    }
  }

  /** Frames the toy beside the menu or panel of each screen. */
  private frame(name: string): void {
    const phone = matchMedia('(max-width: 760px)').matches;
    const panel = name === 'diy' || name === 'lab';
    const folded = name === 'diy' && !!this.root.querySelector('.diy.folded');
    if (phone) this.app.stage.setShift(0, folded ? 0.05 : panel ? 0.24 : name === 'home' ? 0.22 : 0);
    // The middle of what the panel (and the tool rack, on the other side) leaves free.
    else this.app.stage.setShift(name === 'home' ? 0.17 : folded ? 0.03 : name === 'diy' ? -Math.min(0.16, 126 / window.innerWidth) : panel ? -Math.min(0.2, 200 / window.innerWidth) : 0, 0);
  }

  toast(msg: string): void {
    this.toastEl.textContent = msg;
    this.toastEl.classList.add('show');
    clearTimeout((this.toastEl as unknown as { t: number }).t);
    (this.toastEl as unknown as { t: number }).t = window.setTimeout(() => this.toastEl.classList.remove('show'), 2400);
  }

  private onStep(dt: number, events: { type: string }[], count: number): void {
    if (this.settings.haptics && this.coarse.matches && navigator.vibrate) {
      for (let i = 0; i < count; i++) {
        if (events[i].type === 'SacBurst') { navigator.vibrate(22); break; }
        if (events[i].type === 'ShellBreak') { navigator.vibrate(8); break; }
      }
    }
    if (this.screen === 'endless') {
      const w = this.app.world, c = w.bus.cont;
      const touching = w.contactors.some((k) => k.active);
      this.idleT = touching ? 0 : this.idleT + dt;
      if (w.hasShell && c.exposure > UI.ENDLESS_EXPOSURE && this.idleT > 1.2) {
        this.endlessCount++;
        this.idleT = 0;
        this.app.resetToy();
        this.toast(`重新裹上一层脆壳 · 第 ${this.endlessCount + 1} 层`);
      }
    }
  }

  // --- Home ----------------------------------------------------------------------------------------
  private home(): void {
    const menu = h('nav', { class: 'home-menu', 'aria-label': '主菜单' },
      h('button', { class: 'btn primary big', onclick: () => this.go('#/play') }, '开始解压'),
      h('button', { class: 'btn big', onclick: () => this.go('#/diy') }, 'DIY 工作台'),
      h('button', { class: 'btn big', onclick: () => this.go('#/demos') }, '示范配方'),
      h('button', { class: 'btn big', onclick: () => this.go('#/collection') }, '我的收藏'),
      h('div', { class: 'row' },
        h('button', { class: 'btn', onclick: () => this.go('#/asmr') }, '纯 ASMR'),
        h('button', { class: 'btn', onclick: () => this.go('#/endless') }, '无限脆壳'),
        h('button', { class: 'btn', onclick: () => this.go('#/lab') }, '材质实验室'),
        h('button', { class: 'btn', onclick: () => this.go('#/settings') }, '设置')),
    );
    this.root.append(h('section', { class: 'home' },
      h('header', { class: 'brand' }, h('h1', null, '脆脆工坊', h('span', null, '3D')), h('p', null, '亲手做一颗脆皮捏捏，再一点点把它捏碎')),
      menu,
      h('p', { class: 'hint' }, '现在就可以直接按一按这颗捏捏')));
  }

  // --- Play HUD ------------------------------------------------------------------------------------
  private play(mode: 'play' | 'endless'): void {
    const coarse = matchMedia('(pointer: coarse)').matches;
    const meter = h('div', { class: 'meter-fill' });
    const stat = h('div', { class: 'stat' });
    const plain = coarse
      ? '长按压深 · 双指捏合挤压、张开拉扯、平移转视角'
      : '左键按住越久压得越深 · 拖动揉搓 · 右键拖动转视角 · 滚轮缩放 · 空格两侧挤压 · Shift 拖动拉扯';
    const hint = h('p', { class: 'hint' }, plain);
    const strip = h('div', { class: 'toolstrip', role: 'group', 'aria-label': '解压工具' }, ...HAND_TOOLS.map(([id, name, tip]) => {
      const b = h('button', { class: 'tool' + (id === 'finger' ? ' on' : ''), 'aria-pressed': String(id === 'finger'), title: tip, onclick: () => {
        this.app.input.tool = id;
        hint.textContent = id === 'finger' ? plain : tip;
        for (const c of strip.children) { c.classList.toggle('on', c === b); c.setAttribute('aria-pressed', String(c === b)); }
        b.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
      } }, picture('tool', id), h('span', null, name));
      return b;
    }));
    const look = (k: 'section' | 'xray', name: string) => h('button', { class: 'chip', 'aria-pressed': 'false', onclick: (e: Event) => {
      const on = k === 'section' ? !this.app.look.section : !this.app.look.xray;
      this.app.setLook(k === 'section' ? { section: on ? { offset: 0, turn: 0 } : null } : { xray: on });
      (e.currentTarget as HTMLElement).setAttribute('aria-pressed', String(on));
    } }, name);
    const el = h('section', { class: 'hud' },
      h('header', { class: 'topbar' },
        h('button', { class: 'icon-btn', 'aria-label': '返回首页', onclick: () => this.go('#/home') }, '‹'),
        h('div', { class: 'title' }, mode === 'endless' ? '无限脆壳' : this.recipe.name),
        h('button', { class: 'icon-btn', 'aria-label': '设置', onclick: () => this.go('#/settings') }, '⚙')),
      h('aside', { class: 'side' },
        h('button', { class: 'chip', onclick: () => { this.app.resetToy(); this.toast('已恢复成刚做好的样子'); } }, '重置'),
        look('section', '剖面'), look('xray', '透视'),
        h('button', { class: 'chip', onclick: () => this.app.stage.resetView() }, '视角复位'),
        h('button', { class: 'chip', title: '把配方放进收藏，随时能照着再做一个', onclick: () => void this.saveCurrent() }, '收藏'),
        mode === 'play' ? h('button', { class: 'chip', title: '连同现在的裂纹、碎片和流出来的夹心一起存下，以后接着捏', onclick: () => void this.putAway() }, '存进度') : null,
        h('button', { class: 'chip', onclick: () => this.edit(this.recipe) }, '改造'),
        mode === 'play' && this.rolled === this.recipe.id ? h('button', { class: 'chip on', onclick: () => this.roll() }, '再随机') : null),
      h('footer', { class: 'bottom' },
        h('div', { class: 'meter', 'aria-label': '按压力度' }, meter),
        stat, hint, strip));
    this.root.append(el);
    let calm = 0;
    this.hud = {
      el, frame: () => {
        const w = this.app.world, s = this.app.loop.stats;
        if (this.whole?.of !== this.recipe) {
          calm = !this.app.loadsPending && this.app.viewMirror === w && w.recipe.id === this.recipe.id && !w.cracks && this.app.input.mode === 'idle' ? calm + 1 : 0;
          if (calm === 24) { const of = this.recipe; void this.app.captureThumb().then((thumb) => { if (!this.app.world.cracks) this.whole = { of, thumb }; }); }
        }
        meter.style.transform = `scaleX(${this.app.input.pressure.toFixed(3)})`;
        const parts = [`裂纹 ${w.cracks}`, `碎片 ${w.frags.count}`];
        if (w.pieces > 1) parts.push(`切成 ${w.pieces} 块`);
        if (w.sacs.length) {
          const whole = w.sacs.filter((q) => !q.burst && !q.merged), burst = w.sacs.length - whole.length;
          const load = whole.reduce((a, q) => Math.max(a, q.load), 0);
          parts.push(burst ? `爆浆 ${burst}/${w.sacs.length}` : `夹心压力 ${Math.round(Math.min(1, load) * 100)}%`);
        }
        if (mode === 'endless') parts.unshift(`第 ${this.endlessCount + 1} 层`);
        if (this.settings.showFps) parts.push(`${s.fps.toFixed(0)} FPS`, `物理 ${s.physMs.toFixed(1)} ms`, `渲染比例 ${this.app.stage.scale.toFixed(2)}`);
        stat.textContent = parts.join(' · ');
      },
    };
  }

  private asmr(): void {
    const exit = h('button', { class: 'asmr-exit', 'aria-label': '退出纯 ASMR', onclick: () => this.go('#/play') }, '×');
    this.root.append(h('section', { class: 'asmr' }, exit, h('p', { class: 'asmr-tip' }, '戴上耳机，慢慢按')));
    let t = 0;
    this.hud = { el: exit, frame: () => { t++; if (t === 180) this.root.querySelector('.asmr-tip')?.classList.add('gone'); } };
  }

  private async saveCurrent(): Promise<void> {
    const thumb = this.whole?.of === this.recipe ? this.whole.thumb : await this.app.captureThumb();
    try { await saveToy(this.recipe, thumb); } catch { this.toast(NO_ROOM); return; }
    await setMeta('last', this.recipe);
    this.toast(`「${this.recipe.name}」已放进收藏`);
  }

  /** The toy being played with, before anything happened to it: the picture its recipe is saved with. */
  private whole: { of: Recipe; thumb: string } | null = null;

  /** Puts the toy away as it is now: cracks, pieces, cuts and what ran out. */
  private async putAway(): Promise<void> {
    this.app.input.cancelAll();
    const r = this.recipe, thumb = await this.app.captureThumb(), cracks = this.app.world.cracks, state = await this.app.phys.freeze();
    if (!state) { this.toast('没存上，再点一次试试'); return; }
    try { await saveBroken(r, state, { thumb, cracks, whole: this.whole?.of === r ? this.whole.thumb : '' }); } catch { this.toast(NO_ROOM); return; }
    await setMeta('last', r);
    this.toast(`「${r.name}」现在的样子存好了，在收藏里点「接着捏」`);
  }

  // --- Ready-made toys, and what the cards of both walls do ---
  private readonly gallery: GalleryCtx = {
    play: (r) => { this.recipe = r; void setMeta('last', r); this.go('#/play'); },
    edit: (r) => this.edit(r),
    resume: (t) => void this.resume(t),
    share: (r) => void this.copy(shareLink(r)),
  };
  /** Opens a recipe in the workbench, at the step it was left at if it is the one that is open there. */
  private edit(r: Recipe): void {
    void getMeta<{ recipe: Recipe; step: DiyStep }>('draft').then((d) => setMeta('draft', { recipe: r, step: d?.recipe?.id === r.id ? d.step : 'mold' })).then(() => this.go('#/diy'));
  }
  private async resume(t: SavedToy): Promise<void> {
    const state = await loadBroken(t.id);
    this.recipe = cloneRecipe(t.recipe);
    void setMeta('last', this.recipe);
    const made = this.make(state ?? undefined);
    this.go('#/play');
    await made;
    if (!state || !this.app.asSaved) this.toast('当时的样子放不回来了，给你做了一个新的');
  }
  private rolled = '';
  /** Dice: a whole toy made up on the spot. */
  private roll(): void { const r = randomRecipe(); this.rolled = r.id; this.gallery.play(r); this.toast(`随机做出了「${r.name}」`); }
  private demos(): void {
    this.root.append(h('section', { class: 'page' }, this.bar('示范配方'),
      h('div', { class: 'row tools' }, h('button', { class: 'btn primary', onclick: () => this.roll() }, '随机做一个'), h('p', { class: 'small' }, '每一个都是普通的 DIY 配方，拿来改什么都行。图片是游戏里真的捏出来拍的。')),
      h('div', { class: 'cards wide' }, ...demoCards(this.gallery))));
  }
  private bar(title: string): HTMLElement {
    return h('header', { class: 'topbar' }, h('button', { class: 'icon-btn', 'aria-label': '返回首页', onclick: () => this.go('#/home') }, '‹'), h('div', { class: 'title' }, title), h('span'));
  }

  // --- DIY -----------------------------------------------------------------------------------------
  private async loadDraft(): Promise<void> {
    const d = await getMeta<{ recipe: Recipe; step: DiyStep }>('draft');
    if (d?.recipe) { this.recipe = sanitize(d.recipe); this.diyStep = DIY_STEPS.includes(d.step) ? d.step : 'mold'; }
  }

  private diy(): void {
    const panel = h('div', { class: 'panel-body' });
    const tabs = h('nav', { class: 'steps', 'aria-label': 'DIY 步骤' }), viewBar = h('div', { class: 'viewbar' });
    const struct = h('button', { class: 'chip mode', title: '从外到里的所有层', onclick: () => { this.structOn = !this.structOn; page = ''; render(); this.preview(true); } }, '结构');
    const tools = h('nav', { class: 'rack', 'aria-label': '工具架' });
    let page = '', at: DiyStep | '' = '';
    const go = (s: DiyStep) => { this.structOn = false; this.diyStep = s; render(); this.preview(true); };
    const render = () => {
      if (at !== this.diyStep) { at = this.diyStep; this.bench.opened(at); }
      tabs.replaceChildren(...DIY_STEPS.map((s, i) => h('button', { class: 'step' + (s === this.diyStep ? ' on' : ''), onclick: () => go(s) }, h('b', null, String(i + 1)), DIY_NAMES[s])));
      panel.replaceChildren(this.structOn ? structPanel(this.fillCtx(render), (step, i) => {
        this.structOn = false; this.diyStep = step;
        if (step === 'shell' && i !== undefined) this.shellUi.sel = i;
        if (step === 'filling' && i !== undefined) this.fillUi.sel = i;
        render(); this.preview(true);
      }) : this.diyPanel(render));
      struct.classList.toggle('on', this.structOn); struct.setAttribute('aria-pressed', String(this.structOn));
      this.viewBar(viewBar);
      // A new step or tab starts at its top; an edit within one keeps its place.
      const now = this.diyStep + (this.diyStep === 'mold' ? this.moldUi.tab : '');
      if (now !== page) { page = now; panel.scrollTop = 0; }
      this.look(false);
      const sculpt = this.diyStep === 'mold' && this.moldUi.tab === 'shape' && this.moldUi.sculpt.on;
      this.touch = this.structOn ? null : this.diyStep === 'shell' && this.shellUi.on ? (t) => coatAt(this.fillCtx(render), this.shellUi, t)
        : this.diyStep === 'paint' ? (t) => paintAt(this.paintCtx(render), this.paintUi, t)
        : this.diyStep === 'adorn' ? (t) => adornAt(this.paintCtx(render), this.adornUi, t)
        : this.diyStep === 'filling' && this.fillUi.tool === 'hand' && this.recipe.fillings.length ? (t) => placeSac(this.fillCtx(render), this.fillUi, ...t.p)
        : sculpt ? (t) => sculptAt(this.moldCtx(render), this.moldUi, this.app.world.asset.bounds, ...t.p) : null;
      this.hold();
      this.bench.sync();
      const left = tools.scrollLeft; tools.replaceChildren(...rack(this.structOn ? null : this.bench.current(), (id) => { this.structOn = false; this.bench.pick(id); })); tools.scrollLeft = left;
      const cur = tools.querySelector<HTMLElement>('.on'); if (cur && tools.scrollWidth > tools.clientWidth && (cur.offsetLeft < tools.scrollLeft || cur.offsetLeft + cur.offsetWidth > tools.scrollLeft + tools.clientWidth)) tools.scrollLeft = cur.offsetLeft - tools.clientWidth / 2 + 32;
      if (!sculpt) this.moldUi.sculpt.last = null;
    };
    this.bench = new BenchUi(this.app, {
      recipe: () => this.recipe, edit: (fn, delay) => this.moldCtx(render).edit(fn, delay), rerender: () => render(), toast: (m) => this.toast(m), step: () => this.diyStep, goto: go,
      away: () => this.structOn || !!this.picking, mold: this.moldUi, fill: this.fillUi, shell: this.shellUi, paint: this.paintUi, adorn: this.adornUi,
    });
    const fold = h('button', { class: 'fold', 'aria-label': '收起或展开面板', 'aria-expanded': 'true', onclick: () => { const on = el.classList.toggle('folded'); fold.setAttribute('aria-expanded', String(!on)); this.frame('diy'); } });
    const undo = h('button', { class: 'icon-btn', 'aria-label': '撤销', title: '撤销', onclick: () => this.undoRedo(-1, render) }, '↶');
    const redo = h('button', { class: 'icon-btn', 'aria-label': '重做', title: '重做', onclick: () => this.undoRedo(1, render) }, '↷');
    this.undoBar = () => { undo.disabled = !this.history.canUndo; redo.disabled = !this.history.canRedo; };
    const el = h('section', { class: 'diy' },
      h('header', { class: 'topbar' },
        h('button', { class: 'icon-btn', 'aria-label': '返回首页', onclick: () => this.go('#/home') }, '‹'),
        h('div', { class: 'title' }, 'DIY 工作台'),
        h('div', { class: 'tools' }, undo, redo,
          h('button', { class: 'icon-btn', 'aria-label': '随机做一个', title: '随机做一个（可以撤销）', onclick: () => { this.recipe = randomRecipe(); at = ''; render(); this.preview(true); } }, '⚄'),
          h('button', { class: 'icon-btn', 'aria-label': '新做一个', title: '新做一个', onclick: () => { this.recipe = defaultRecipe('ball'); at = ''; go('mold'); } }, '＋'))),
      viewBar, tools, h('aside', { class: 'panel' }, fold, tabs, h('div', { class: 'mode-row' }, struct,
        h('button', { class: 'chip mode' + (this.diyAdvanced ? ' on' : ''), 'aria-pressed': String(this.diyAdvanced), title: '高级模式显示每一个物理参数', onclick: (e: Event) => {
          this.diyAdvanced = !this.diyAdvanced; localStorage.setItem('crackle.diyAdvanced', this.diyAdvanced ? '1' : '0');
          (e.currentTarget as HTMLElement).classList.toggle('on', this.diyAdvanced); (e.currentTarget as HTMLElement).setAttribute('aria-pressed', String(this.diyAdvanced)); render();
        } }, '高级模式')), panel));
    this.root.append(el);
    let shown = '';
    this.hud = { el, frame: () => {
      this.bench.frame();
      // Structure notes of the toy on screen (a sac too small or too close to the edge...).
      const n = this.diyStep === 'filling' ? this.app.world.notes.join('；') : '';
      if (n !== shown) { shown = n; this.fillNotes.textContent = n; }
    } };
    this.whole = null;
    this.app.stale(); // the toy on the mat may have been played with
    void this.loadDraft().then(() => { this.history.clear(); this.lastState = JSON.stringify(this.recipe); this.undoBar?.(); render(); this.preview(true); });
  }

  // --- The toy in the editor: how it is looked at, and what a finger on it does ---
  /** What the current step does with a finger on the toy (null: turn it, press it). */
  private touch: ((t: Touch) => void) | null = null;
  private picking: ((hex: string) => void) | null = null;
  private hold(): void {
    const I = this.app.input;
    if (!this.touch && !this.picking) { I.paint = null; return; }
    I.paintEvery = this.diyStep === 'paint' || this.diyStep === 'shell' ? 0.016 : 0.05;
    I.paint = (x, y, z, nx, ny, nz, first) => {
      if (this.picking) { if (first) { const done = this.picking; this.picking = null; done(this.app.colorAt(x, y, z)); this.hold(); } return; }
      const [rx, rz] = this.app.stage.right();
      this.touch?.({ p: [x, y, z], n: [nx, ny, nz], first, across: [rx, 0, rz] });
    };
    // The whole stroke is one step to undo.
    I.paintEnd = () => { if (this.diyStep === 'paint' || this.diyStep === 'shell') this.preview(true); };
  }

  /** See-through and cut-open views; the filling step starts see-through. A reload redraws the toy anyway (`redraw` false). */
  private look(redraw = true): void {
    const xray = !this.cutAt && this.fillUi.xray && (this.diyStep === 'filling' || this.structOn || this.xrayOn);
    this.app.setLook({ xray, section: this.cutAt ? { ...this.cutAt } : null }, redraw);
  }
  private xrayOn = false;
  private viewBar(bar: HTMLElement): void {
    const c = this.cutAt, again = () => { this.look(); this.viewBar(bar); };
    bar.replaceChildren(
      h('div', { class: 'row' },
        h('button', { class: 'chip' + (c ? ' on' : ''), 'aria-pressed': String(!!c), title: '切开看里面的每一层（只是看，不会真的切坏）', onclick: () => { this.cutAt = c ? null : { offset: 0, turn: 0 }; again(); } }, '剖面'),
        c ? null : h('button', { class: 'chip' + (this.app.look.xray ? ' on' : ''), 'aria-pressed': String(this.app.look.xray), title: '把外面画成半透明', onclick: () => { const on = !this.app.look.xray; this.xrayOn = on; this.fillUi.xray = on || this.diyStep !== 'filling'; if (!on && this.diyStep === 'filling') this.fillUi.xray = false; again(); } }, '透视'),
        h('button', { class: 'chip', onclick: () => this.app.stage.resetView() }, '视角复位')),
      ...(c ? [range('切在哪里', c.offset, -0.95, 0.95, (v) => { c.offset = v; this.look(); }), range('转一转', c.turn, -Math.PI, Math.PI, (v) => { c.turn = v; this.look(); }, (v) => `${Math.round((v * 180) / Math.PI)}°`)] : []));
  }

  private paintCtx(rerender: () => void): PaintCtx {
    return {
      ...this.fillCtx(rerender),
      skin: () => this.app.world.made.surface,
      layerAt: ([x, y, z]) => layerAt(this.app.world, x, y, z),
      lay: (list) => {
        const need = [...new Set(list.map((d) => d.layer))].filter((l) => !this.app.paint.get(l));
        this.app.dab(list);
        if (need.length) this.app.setLook({ painting: [...new Set([...this.app.look.painting, ...need])] });
      },
      relayer: () => this.preview(true),
    };
  }

  private readonly fillNotes = h('p', { class: 'small warn', role: 'status' });
  private fillCtx(rerender: () => void): FillCtx {
    return { ...this.moldCtx(rerender), bounds: () => this.app.world.asset.bounds, setXray: () => this.look(), tune: () => this.bench.sync(), advanced: this.diyAdvanced };
  }

  /**
   * Applies the working recipe to the simulated toy and autosaves the draft. Waits until `delay` ms have passed without
   * another change; a negative delay lets changes that keep coming (a stroke of a brush) show every -delay ms.
   */
  private preview(now: boolean, delay = 220): void {
    const run = () => {
      this.reloadTimer = 0;
      if (delay >= 0 || this.app.input.mode !== 'paint') this.noteChange();
      const only = this.diyStep === 'paint' && typeof this.paintUi.layer === 'number' ? this.paintUi.layer + 1 : Infinity;
      return this.app.show(previewRecipe(this.recipe, this.diyStep, only)).then(() => { if (this.screen === 'diy') this.bench.shown(); }).catch((e: Error) => this.toast(`做不出来：${e.message}`));
    };
    if (now || delay >= 0 || !this.reloadTimer) {
      clearTimeout(this.reloadTimer);
      if (now) run(); else this.reloadTimer = window.setTimeout(run, Math.abs(delay));
    }
    clearTimeout(this.draftTimer);
    this.draftTimer = window.setTimeout(() => void setMeta('draft', { recipe: this.recipe, step: this.diyStep }), 600);
  }

  private diyPanel(rerender: () => void): HTMLElement {
    const r = this.recipe;
    const changed = () => { r.updated = Date.now(); this.preview(false); };
    switch (this.diyStep) {
      case 'mold': return h('div', null, moldPanel(this.moldCtx(rerender), this.moldUi), this.next(rerender));
      case 'filler': return h('div', null, corePanel({ ...this.moldCtx(rerender), bounds: () => this.app.world.asset.bounds, advanced: this.diyAdvanced }), this.next(rerender));
      case 'mix': return h('div', null, mixPanel({ ...this.paintCtx(rerender), startPour: () => void this.bench.startPour(), stopPour: (d) => this.bench.stopPour(d), pickTool: (t) => this.bench.pickMix(t) }, this.bench.mix, this.bench.live), this.next(rerender));
      case 'filling': return h('div', null, fillPanel(this.fillCtx(rerender), this.fillUi, this.fillNotes), this.next(rerender));
      case 'decor': return h('div', null,
        h('p', { class: 'lead' }, '颗粒会混进填充物里，跟着软体一起变形；气泡挤压到一定程度会被挤破。贴在外面的装饰在后面「贴装饰」那一步。'),
        ...PARTICLES.map(([k, label]) => pictured('decor', k, slider(label, r.decor[k], (v) => { r.decor[k] = v; changed(); }))),
        slider('颗粒大小', r.decor.particleSize, (v) => { r.decor.particleSize = v; changed(); }),
        this.next(rerender));
      case 'demold': return h('div', null, demoldPanel({ ...this.fillCtx(rerender), close: () => this.bench.closeAgain(), pullBoth: () => this.bench.pullBoth() }, this.bench.demold, this.bench.live), this.next(rerender));
      case 'shell': return h('div', null, shellPanel(this.fillCtx(rerender), this.shellUi), this.next(rerender));
      case 'paint': return h('div', null, paintPanel(this.paintCtx(rerender), this.paintUi), this.next(rerender));
      case 'adorn': return h('div', null, adornPanel(this.paintCtx(rerender), this.adornUi), this.next(rerender));
      case 'finish': {
        const name = h('input', { class: 'name', maxLength: 24, value: r.name, 'aria-label': '名字', oninput: (e: Event) => { r.name = (e.target as HTMLInputElement).value.replace(/[<>]/g, '') || '我的捏捏'; } });
        return h('div', null,
          h('p', { class: 'lead' }, '给它起个名字吧。'),
          (r.filler.cure ?? 1) < 1 ? h('p', { class: 'small warn' }, `内芯只固化了 ${Math.round(r.filler.cure! * 100)}%，会偏软偏黏。喜欢就这样，不喜欢就 `, h('button', { class: 'chip', onclick: () => { this.moldCtx(rerender).edit((q) => { delete q.filler.cure; }, 0); rerender(); } }, '固化好')) : null,
          name,
          h('details', { class: 'mixer' }, h('summary', null, '这个捏捏的声音'),
            ...([['pitch', '音高', '往左低沉，往右清亮'], ['bright', '清脆', '往左圆润发闷，往右干脆'], ['room', '回声', '往左贴着耳朵，往右像在小房间里']] as const).map(([k, label, tip]) => slider(label, r.audio[k], (v) => this.moldCtx(rerender).edit((q) => { q.audio[k] = v; }, 60), tip)),
            h('p', { class: 'small' }, '调完在捏捏上按一下就能听到，或者：'),
            h('button', { class: 'chip', onclick: () => void this.app.labPress().then((o) => { if (!('result' in o) && o.why === 'miss') this.toast('没有按到捏捏'); }) }, '帮我按一下')),
          h('div', { class: 'col' },
            h('button', { class: 'btn primary', onclick: async () => { await this.saveCurrent(); } }, '保存到收藏'),
            h('button', { class: 'btn', onclick: () => { void setMeta('last', r); this.go('#/play'); } }, '开始捏'),
            h('button', { class: 'btn', onclick: () => void this.copy(shareLink(r)) }, '复制分享链接'),
            h('button', { class: 'btn', onclick: () => { this.recipe = cloneRecipe(r); this.recipe.id = newId(); this.diyStep = 'mold'; rerender(); this.toast('已复制一份，可以继续改'); } }, '再做一个变体')));
      }
    }
  }

  private moldCtx(rerender: () => void): MoldCtx {
    return {
      recipe: () => this.recipe,
      pickPreset: (id) => { this.recipe = applyMold(this.recipe, id); rerender(); this.preview(true); },
      edit: (fn, delay = 220) => { fn(this.recipe); this.recipe.updated = Date.now(); this.preview(delay <= 0, delay); },
      rerender,
      toast: (m) => this.toast(m),
    };
  }

  /** Records an undo step if the recipe changed since the last one. */
  private noteChange(): void {
    const now = JSON.stringify(this.recipe);
    if (now === this.lastState) return;
    if (this.lastState) this.history.push(this.lastState);
    this.lastState = now;
    this.undoBar?.();
  }
  private undoBar: (() => void) | null = null;

  private undoRedo(dir: -1 | 1, rerender: () => void): void {
    clearTimeout(this.reloadTimer);
    this.noteChange();
    const cur = JSON.stringify(this.recipe);
    const s = dir < 0 ? this.history.undo(cur) : this.history.redo(cur);
    if (s === null) return;
    this.recipe = sanitize(JSON.parse(s) as Recipe);
    this.lastState = JSON.stringify(this.recipe);
    this.undoBar?.();
    this.bench.opened(this.diyStep);
    rerender();
    this.preview(true);
    this.toast(dir < 0 ? '已撤销' : '已重做');
  }

  private next(rerender: () => void): HTMLElement {
    const i = DIY_STEPS.indexOf(this.diyStep);
    if (i >= DIY_STEPS.length - 1) return h('span');
    return h('button', { class: 'btn primary next', onclick: () => { this.diyStep = DIY_STEPS[i + 1]; rerender(); this.preview(true); } }, `下一步：${DIY_NAMES[DIY_STEPS[i + 1]]}`);
  }

  private async copy(text: string): Promise<void> {
    try { await navigator.clipboard.writeText(text); this.toast('分享链接已复制'); }
    catch { prompt('复制这个链接分享：', text); }
  }

  // --- Collection ----------------------------------------------------------------------------------
  private async collection(): Promise<void> {
    const grid = h('div', { class: 'cards' });
    const file = h('input', { type: 'file', accept: 'application/json,.json', class: 'hidden', onchange: async (e: Event) => {
      const f = (e.target as HTMLInputElement).files?.[0];
      if (!f) return;
      try {
        if (f.size > 4e7) throw new Error('文件太大');
        const list = importJSON(await f.text());
        for (const r of list) try { await saveToy(r); } catch { throw new Error(NO_ROOM); }
        this.toast(`导入了 ${list.length} 个捏捏`);
        void fill();
      } catch (err) { this.toast('导入失败：' + String((err as Error).message ?? err).slice(0, 40)); }
    } }) as HTMLInputElement;
    const fill = async () => {
      const toys = await listToys();
      grid.replaceChildren(...(toys.length ? toys.map((t) => toyCard(t, this.gallery, fill)) : [h('p', { class: 'empty' }, '收藏还是空的。去 DIY 工作台做一个，从示范配方里挑一个，或在游玩时点「收藏」。')]));
      return toys;
    };
    this.root.append(h('section', { class: 'page' }, this.bar('我的收藏'),
      h('div', { class: 'row tools' },
        h('button', { class: 'btn', onclick: () => this.roll() }, '随机做一个'),
        h('button', { class: 'btn', onclick: () => file.click() }, '导入 JSON'),
        h('button', { class: 'btn', onclick: async () => { const toys = await listToys(); download('crackle-collection.json', exportJSON(toys.map((t) => t.recipe))); } }, '全部导出'),
        file),
      grid));
    await fill();
  }

  // --- Material lab --------------------------------------------------------------------------------
  private lab(): void {
    const r = cloneRecipe(this.recipe);
    // Shell sliders stay put when the lab switches the shell off and on again.
    const labShell = cloneRecipe(r).shells.at(-1) ?? defaultShell('sugar');
    const out = h('div', { class: 'readout' });
    const runs = h('table', { class: 'runs' }, h('tr', null, ...['材质', '最大压深', '峰值力', '裂纹', '剥落', '最小体积'].map((x) => h('th', null, x))));
    const apply = () => void this.app.loadRecipe(r);
    const test = async () => {
      // The standard press runs in the physics core (same steps, same tools); the numbers come back when it ends.
      const out = await this.app.labPress();
      if (this.screen !== 'lab') return;
      if (!('result' in out)) { this.toast(out.why === 'miss' ? '没有按到捏捏' : '测试被打断了，再试一次'); return; }
      const res = out.result;
      runs.append(h('tr', null, ...[`${FILLERS[r.filler.type].name}${r.shells.length ? ' + ' + shellSummary(r) : ''}`, res.depth.toFixed(2), res.force.toFixed(2), String(res.cracks), String(res.detached), res.minV.toFixed(3)].map((x) => h('td', null, x))));
    };
    this.root.append(h('section', { class: 'lab' },
      h('header', { class: 'topbar' },
        h('button', { class: 'icon-btn', 'aria-label': '返回首页', onclick: () => this.go('#/home') }, '‹'),
        h('div', { class: 'title' }, '材质实验室'),
        h('span')),
      h('aside', { class: 'panel' }, h('div', { class: 'panel-body' },
        h('p', { class: 'lead' }, '同一个标准按压（0.7 力度、1.2 秒加压、保持 0.8 秒）测出来的数据都来自正在运行的求解器。'),
        h('label', { class: 'field' }, '填充', select(FILLER_TYPES.map((t) => [t, FILLERS[t as FillerType].name]), r.filler.type, (v) => { r.filler.type = v as FillerType; apply(); })),
        h('label', { class: 'field' }, '脆壳', select([['none', '无壳'], ...SHELL_TYPES.map((t) => [t, SHELLS[t as ShellType].name] as [string, string])], outerShell(r)?.type ?? 'none', (v) => {
          if (v === 'none') r.shells = [];
          else { const o = outerShell(r); if (o) { o.type = v as ShellType; o.coverage = 'full'; } else r.shells = [{ ...defaultShell(v as ShellType), sliders: { ...labShell.sliders } }]; }
          apply();
        })),
        ...FILLER_SLIDERS.map(([k, label]) => slider(label, r.filler.sliders[k], (v) => { r.filler.sliders[k] = v; apply(); })),
        ...SHELL_SLIDERS.map(([k, label]) => slider('壳·' + label, labShell.sliders[k], (v) => { labShell.sliders[k] = v; const o = outerShell(r); if (o) o.sliders[k] = v; apply(); })),
        h('div', { class: 'row' }, h('button', { class: 'btn primary', onclick: () => void test() }, '标准按压测试'), h('button', { class: 'btn', onclick: () => this.app.resetToy() }, '重置')),
        out, runs))));
    apply();
    this.hud = {
      el: out, frame: () => {
        const w = this.app.world, s = w.stats, l = this.app.loop.stats, e = w.bus.totals;
        out.textContent = `体积比 ${s.volumeRatio.toFixed(3)} · 形变 ${s.deformation.toFixed(3)} · 裂纹 ${w.cracks}/${w.layers.reduce((a, l) => a + (l.real ? l.shell.bondCount : 0), 0)} · 碎片 ${w.frags.count}（活动 ${w.frags.active}）\n`
          + `物理 ${l.physMs.toFixed(1)} ms/步（求解 ${s.stepMs.toFixed(1)} · 壳 ${s.shellMs.toFixed(1)} · 碎片 ${s.fragMs.toFixed(1)}）· ${l.fps.toFixed(0)} FPS\n`
          + `事件 接触 ${e.Contact} · 裂纹起始 ${e.CrackStart} · 扩展 ${e.CrackPropagation} · 碎裂 ${e.ShellBreak} · 剥落 ${e.ShellPeel} · 碰撞 ${e.FragmentImpact} · 气泡 ${e.BubblePop} · 回弹 ${e.Rebound}`;
      },
    };
  }

  // --- Settings ------------------------------------------------------------------------------------
  private settingsScreen(): void {
    const save = () => localStorage.setItem('crackle.settings', JSON.stringify(this.settings));
    const a = this.app.audio;
    this.root.append(h('section', { class: 'page narrow' },
      h('header', { class: 'topbar' },
        h('button', { class: 'icon-btn', 'aria-label': '返回', onclick: () => history.length > 1 ? history.back() : this.go('#/home') }, '‹'),
        h('div', { class: 'title' }, '设置'),
        h('span')),
      h('h3', null, '画质与性能'),
      h('div', { class: 'seg' }, ...(['low', 'medium', 'high', 'ultra'] as Quality[]).map((q) => h('button', { class: this.app.quality === q ? 'on' : '', onclick: (e: Event) => {
        this.app.setQuality(q);
        (e.target as HTMLElement).parentElement!.querySelectorAll('button').forEach((b) => b.classList.remove('on'));
        (e.target as HTMLElement).classList.add('on');
      } }, { low: '低', medium: '中', high: '高', ultra: '极高' }[q]))),
      h('p', { class: 'small' }, '画质只改变渲染分辨率、阴影和物理子步数，不会关掉软体、裂纹或碎片物理。'),
      toggleRow('显示帧率与物理耗时', this.settings.showFps, (v) => { this.settings.showFps = v; save(); }),
      h('h3', null, '声音'),
      slider('主音量', a.settings.volume, (v) => { a.setVolume(v); localStorage.setItem('crackle.volume', String(v)); }),
      slider('音色', a.settings.tone, (v) => { a.setTone(v); localStorage.setItem('crackle.tone', String(v)); }, '往左更柔和、更闷，往右更清脆、更亮'),
      h('p', { class: 'small' }, '音色：往左更柔和，往右更清脆。觉得刺耳就往左拉。'),
      h('details', { class: 'mixer' }, h('summary', null, '分开调每种声音'),
        ...CHANNELS.map(([c, name, tip]) => h('div', null, slider(name, a.settings.mix[c], (v) => { a.setMix({ [c]: v }); localStorage.setItem('crackle.mix', JSON.stringify(a.settings.mix)); }), h('p', { class: 'small' }, tip))),
        h('button', { class: 'chip', onclick: () => { a.setMix({ ...DEFAULT_MIX }); localStorage.removeItem('crackle.mix'); this.show('settings'); } }, '恢复默认')),
      toggleRow('静音', a.settings.muted, (v) => { a.setVolume(a.settings.volume, v); localStorage.setItem('crackle.muted', v ? '1' : '0'); }),
      toggleRow('使用真实录音颗粒（CC0）', a.settings.samples, (v) => { a.settings.samples = v; localStorage.setItem('crackle.samples', v ? '1' : '0'); }),
      toggleRow('碎裂时手机震动', this.settings.haptics, (v) => { this.settings.haptics = v; save(); }),
      h('h3', null, '数据'),
      h('button', { class: 'btn danger', onclick: async () => { if (confirm('清除所有收藏和草稿？此操作无法撤销。')) { await clearAll(); this.toast('已清除'); } } }, '清除所有本地数据'),
      h('p', { class: 'small' }, '所有数据只保存在这台设备的浏览器里（IndexedDB），不会上传。音频素材授权见 audio/LICENSES.md。')));
  }
}

const NO_ROOM = '存不下了：这个浏览器给的空间已经用完';
function sanitize(r: Recipe): Recipe { return sanitizeRecipe(r, MOLD_IDS); }
