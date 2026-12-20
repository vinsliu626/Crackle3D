// Screens and HUD (plain DOM). Hash routes: #/home #/play #/asmr #/endless #/diy #/collection #/lab #/settings.
import type { App } from '../app';
import { FILLERS, SHELLS, FillerType, ShellType } from '../physics/materials';
import { MOLDS, MOLD_IDS, SERIES_NAMES, getMold, Series } from '../geometry/molds';
import { Recipe, defaultRecipe, cloneRecipe, newId, FILLER_TYPES, SHELL_TYPES, FaceKind, sanitizeRecipe } from '../game/recipe';
import { DIY_STEPS, DIY_NAMES, DiyStep, applyMold, previewRecipe } from '../game/diy';
import { listToys, saveToy, deleteToy, duplicateToy, getMeta, setMeta, exportJSON, importJSON, shareLink, parseShare, clearAll, SavedToy } from '../store/saves';
import { FingerTool } from '../physics/tools';
import type { Quality } from '../physics/world';

type Props = Record<string, unknown> & { class?: string; style?: string };
function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props | null = null, ...kids: (Node | string | null | false | undefined)[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (props) for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
    else if (k === 'class') el.className = String(v);
    else if (k === 'style') el.setAttribute('style', String(v));
    else if (k in el && typeof v !== 'string') (el as unknown as Record<string, unknown>)[k] = v;
    else el.setAttribute(k, String(v));
  }
  for (const c of kids) if (c !== null && c !== undefined && c !== false) el.append(c);
  return el;
}

const FACES: [FaceKind, string][] = [['none', '无'], ['smile', '微笑'], ['cat', '猫咪'], ['sleepy', '困困'], ['wink', '眨眼'], ['blush', '腮红']];
const PATTERNS: [string, string][] = [['none', '模具默认'], ['layers', '条纹'], ['rainbow', '彩虹'], ['grid', '格子'], ['seeds', '籽点'], ['galaxy', '星空'], ['icing', '糖霜'], ['caramel', '焦糖淋面'], ['peach', '蜜桃渐变'], ['macaron', '夹心']];
const FILLER_SLIDERS: [keyof Recipe['filler']['sliders'], string, string][] = [['soft', '软硬', '越高越软，按得越深'], ['elastic', '弹性', '越高回弹越有力'], ['viscous', '黏滞', '越高越慢、越黏'], ['rebound', '回弹速度', '越高越快恢复原形'], ['density', '密度', '越高越重、越沉']];
const SHELL_SLIDERS: [keyof Recipe['shell']['sliders'], string, string][] = [['hardness', '硬度', '越硬越脆响、越难压'], ['thickness', '厚度', '越厚越结实、声音越低'], ['brittle', '脆性', '越脆裂纹走得越快'], ['tough', '韧性', '越韧越不容易碎'], ['adhesion', '附着力', '越高碎片越难剥落']];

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
  }

  async init(): Promise<void> {
    const last = await getMeta<Recipe>('last');
    if (last) { this.recipe = sanitize(last); await this.app.loadRecipe(this.recipe); this.applied = this.recipe; }
    else this.applied = null;
    this.route();
  }

  private go(hash: string): void { if (location.hash === hash) this.route(); else location.hash = hash; }

  private route(): void {
    const hash = location.hash || '#/home';
    const shared = parseShare(hash);
    if (shared) { this.recipe = shared; this.applied = shared; void this.app.loadRecipe(shared); this.toast('已打开分享的捏捏，可在完成页保存到收藏'); history.replaceState(null, '', '#/play'); this.show('play'); return; }
    const name = hash.slice(2).split('/')[0] || 'home';
    this.show(['home', 'play', 'asmr', 'endless', 'diy', 'collection', 'lab', 'settings'].includes(name) ? name : 'home');
  }

  private show(name: string): void {
    this.screen = name;
    this.hud = null;
    this.app.input.paint = null;
    this.app.input.pinchMode = false;
    this.app.input.squeezeHeld = false;
    this.app.script = null;
    this.root.replaceChildren(this.toastEl);
    document.body.dataset.screen = name;
    this.frame(name);
    if (name !== 'diy' && name !== 'lab' && this.applied !== this.recipe) { void this.app.loadRecipe(this.recipe); this.applied = this.recipe; }
    if (name === 'diy' || name === 'lab') this.applied = null;
    switch (name) {
      case 'home': this.home(); break;
      case 'play': case 'endless': this.play(name); break;
      case 'asmr': this.asmr(); break;
      case 'diy': this.diy(); break;
      case 'collection': void this.collection(); break;
      case 'lab': this.lab(); break;
      case 'settings': this.settingsScreen(); break;
    }
  }

  /** Frames the toy beside the menu or panel of each screen. */
  private frame(name: string): void {
    const phone = matchMedia('(max-width: 760px)').matches;
    const panel = name === 'diy' || name === 'lab';
    if (phone) this.app.stage.setShift(0, panel ? 0.22 : name === 'home' ? 0.22 : 0);
    else this.app.stage.setShift(name === 'home' ? 0.17 : panel ? -Math.min(0.2, 200 / window.innerWidth) : 0, 0);
  }

  toast(msg: string): void {
    this.toastEl.textContent = msg;
    this.toastEl.classList.add('show');
    clearTimeout((this.toastEl as unknown as { t: number }).t);
    (this.toastEl as unknown as { t: number }).t = window.setTimeout(() => this.toastEl.classList.remove('show'), 2400);
  }

  private onStep(dt: number, events: { type: string }[], count: number): void {
    if (this.settings.haptics && this.coarse.matches && navigator.vibrate) {
      for (let i = 0; i < count; i++) if (events[i].type === 'ShellBreak') { navigator.vibrate(8); break; }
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
      h('button', { class: 'btn big', onclick: () => this.go('#/collection') }, '我的收藏'),
      h('button', { class: 'btn big', onclick: () => this.go('#/lab') }, '材质实验室'),
      h('div', { class: 'row' },
        h('button', { class: 'btn', onclick: () => this.go('#/asmr') }, '纯 ASMR'),
        h('button', { class: 'btn', onclick: () => this.go('#/endless') }, '无限脆壳'),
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
    const squeeze = h('button', { class: 'chip', 'aria-pressed': 'false', onclick: () => toggle('squeeze') }, '两侧挤压');
    const pinch = h('button', { class: 'chip', 'aria-pressed': 'false', onclick: () => toggle('pinch') }, '拉扯');
    const toggle = (k: 'squeeze' | 'pinch') => {
      const inp = this.app.input;
      if (k === 'squeeze') { inp.squeezeHeld = !inp.squeezeHeld; inp.pinchMode = false; }
      else { inp.pinchMode = !inp.pinchMode; inp.squeezeHeld = false; }
      squeeze.setAttribute('aria-pressed', String(inp.squeezeHeld));
      pinch.setAttribute('aria-pressed', String(inp.pinchMode));
    };
    const el = h('section', { class: 'hud' },
      h('header', { class: 'topbar' },
        h('button', { class: 'icon-btn', 'aria-label': '返回首页', onclick: () => this.go('#/home') }, '‹'),
        h('div', { class: 'title' }, mode === 'endless' ? '无限脆壳' : this.recipe.name),
        h('button', { class: 'icon-btn', 'aria-label': '设置', onclick: () => this.go('#/settings') }, '⚙')),
      h('aside', { class: 'side' },
        h('button', { class: 'chip', onclick: () => { this.app.resetToy(); this.toast('已恢复成刚做好的样子'); } }, '重置'),
        squeeze, pinch,
        h('button', { class: 'chip', onclick: () => this.app.stage.resetView() }, '视角复位'),
        h('button', { class: 'chip', onclick: () => void this.saveCurrent() }, '收藏'),
        h('button', { class: 'chip', onclick: () => this.go('#/diy') }, '改造')),
      h('footer', { class: 'bottom' },
        h('div', { class: 'meter', 'aria-label': '按压力度' }, meter),
        stat,
        h('p', { class: 'hint' }, coarse
          ? '单指按住越久压得越深 · 拖动揉搓 · 双指捏合挤压 · 双指张开拉伸 · 双指平移转视角'
          : '左键按住越久压得越深 · 拖动揉搓 · 右键拖动转视角 · 滚轮缩放 · 空格两侧挤压 · Shift 拖动拉扯')));
    this.root.append(el);
    this.hud = {
      el, frame: () => {
        const w = this.app.world, s = this.app.loop.stats;
        meter.style.transform = `scaleX(${this.app.input.pressure.toFixed(3)})`;
        const parts = [`裂纹 ${w.shell.brokenCount}`, `碎片 ${w.frags.list.length}`];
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
    const thumb = await this.app.captureThumb();
    await saveToy(this.recipe, thumb);
    await setMeta('last', this.recipe);
    this.toast(`「${this.recipe.name}」已放进收藏`);
  }

  // --- DIY -----------------------------------------------------------------------------------------
  private async loadDraft(): Promise<void> {
    const d = await getMeta<{ recipe: Recipe; step: DiyStep }>('draft');
    if (d?.recipe) { this.recipe = sanitize(d.recipe); this.diyStep = DIY_STEPS.includes(d.step) ? d.step : 'mold'; }
  }

  private diy(): void {
    const panel = h('div', { class: 'panel-body' });
    const tabs = h('nav', { class: 'steps', 'aria-label': 'DIY 步骤' });
    const render = () => {
      tabs.replaceChildren(...DIY_STEPS.map((s, i) => h('button', { class: 'step' + (s === this.diyStep ? ' on' : ''), onclick: () => { this.diyStep = s; render(); this.preview(true); } }, h('b', null, String(i + 1)), DIY_NAMES[s])));
      panel.replaceChildren(this.diyPanel(render));
      this.app.input.paint = this.diyStep === 'shell' && this.brush.on ? (x, y, z) => this.paintStroke(x, y, z) : null;
    };
    const el = h('section', { class: 'diy' },
      h('header', { class: 'topbar' },
        h('button', { class: 'icon-btn', 'aria-label': '返回首页', onclick: () => this.go('#/home') }, '‹'),
        h('div', { class: 'title' }, 'DIY 工作台'),
        h('button', { class: 'icon-btn', 'aria-label': '新做一个', title: '新做一个', onclick: () => { this.recipe = defaultRecipe('ball'); this.diyStep = 'mold'; render(); this.preview(true); } }, '＋')),
      h('aside', { class: 'panel' }, tabs, panel));
    this.root.append(el);
    void this.loadDraft().then(() => { render(); this.preview(true); });
  }

  private brush = { on: false, size: 0.22, color: '#ff8fa6' };

  private paintStroke(x: number, y: number, z: number): void {
    const s = this.recipe.shell;
    if (s.strokes.length >= 4000) { this.toast('笔刷次数已满'); return; }
    s.strokes.push({ x, y, z, r: this.brush.size, color: this.brush.color, amount: 0.6 });
    if (s.coverage === 'none') s.coverage = 'painted';
    this.preview(false, 120);
  }

  /** Applies the working recipe to the simulated toy (debounced) and autosaves the draft. */
  private preview(now: boolean, delay = 220): void {
    clearTimeout(this.reloadTimer);
    const run = () => void this.app.loadRecipe(previewRecipe(this.recipe, this.diyStep));
    if (now) run(); else this.reloadTimer = window.setTimeout(run, delay);
    clearTimeout(this.draftTimer);
    this.draftTimer = window.setTimeout(() => void setMeta('draft', { recipe: this.recipe, step: this.diyStep }), 600);
  }

  private diyPanel(rerender: () => void): HTMLElement {
    const r = this.recipe;
    const changed = () => { r.updated = Date.now(); this.preview(false); };
    switch (this.diyStep) {
      case 'mold': {
        const box = h('div', { class: 'molds' });
        for (const series of Object.keys(SERIES_NAMES) as Series[]) {
          box.append(h('h3', null, SERIES_NAMES[series]));
          box.append(h('div', { class: 'grid' }, ...MOLDS.filter((m) => m.series === series).map((m) =>
            h('button', { class: 'mold' + (m.id === r.mold ? ' on' : ''), style: `--c1:${m.shell};--c2:${m.filler}`, onclick: () => {
              this.recipe = applyMold(this.recipe, m.id); rerender(); this.preview(true);
            } }, h('i', null), m.name))));
        }
        return h('div', null, h('p', { class: 'lead' }, '选一个模具。每个模具都走同一条物理管线：形状变成四面体软体网格和脆壳碎片拼图。'), box, this.next(rerender));
      }
      case 'filler': return h('div', null,
        h('p', { class: 'lead' }, '倒进模具的填充物。材质和每个滑块都会改变手感、回弹和声音，随时可以按一按试试。'),
        h('div', { class: 'chips' }, ...FILLER_TYPES.map((t) => h('button', { class: 'chip' + (t === r.filler.type ? ' on' : ''), onclick: () => { r.filler.type = t as FillerType; rerender(); changed(); } }, FILLERS[t as FillerType].name))),
        h('div', { class: 'colors' }, color('主色', r.filler.color, (v) => { r.filler.color = v; changed(); }), color('混色', r.filler.color2, (v) => { r.filler.color2 = v; changed(); }), slider('混色纹理', r.filler.swirl, (v) => { r.filler.swirl = v; changed(); })),
        ...FILLER_SLIDERS.map(([k, label, tip]) => slider(label, r.filler.sliders[k], (v) => { r.filler.sliders[k] = v; changed(); }, tip)),
        this.next(rerender));
      case 'decor': return h('div', null,
        h('p', { class: 'lead' }, '装饰会嵌进填充物里，跟着软体一起变形；气泡挤压到一定程度会被挤破。'),
        ...([['glitter', '亮片'], ['stars', '星星'], ['beads', '泡沫珠'], ['bubbles', '气泡'], ['chips', '碎粒'], ['fruit', '果粒']] as const).map(([k, label]) => slider(label, r.decor[k], (v) => { r.decor[k] = v; changed(); })),
        slider('颗粒大小', r.decor.particleSize, (v) => { r.decor.particleSize = v; changed(); }),
        h('h3', null, '表情'),
        h('div', { class: 'chips' }, ...FACES.map(([k, label]) => h('button', { class: 'chip' + (r.decor.face === k ? ' on' : ''), onclick: () => { r.decor.face = k; rerender(); changed(); } }, label))),
        h('h3', null, '脆壳花纹'),
        h('div', { class: 'chips' }, ...PATTERNS.map(([k, label]) => h('button', { class: 'chip' + (r.decor.pattern === k ? ' on' : ''), onclick: () => { r.decor.pattern = k; rerender(); changed(); } }, label))),
        this.next(rerender));
      case 'demold': return h('div', null,
        h('p', { class: 'lead' }, '填充已经定型。脱模后它会自己在垫子上坐稳，你可以先感受一下没有壳的手感。'),
        h('button', { class: 'btn primary', onclick: () => { this.app.resetToy(); this.toast('啵——脱模成功'); } }, '脱模'),
        this.next(rerender));
      case 'shell': return h('div', null,
        h('p', { class: 'lead' }, '给它裹一层脆壳。壳的厚度、硬度和脆性决定裂纹怎么走、碎片多大、声音多脆。'),
        h('div', { class: 'chips' }, ...SHELL_TYPES.map((t) => h('button', { class: 'chip' + (t === r.shell.type ? ' on' : ''), onclick: () => { r.shell.type = t as ShellType; rerender(); changed(); } }, SHELLS[t as ShellType].name))),
        h('div', { class: 'seg' }, ...([['full', '整体浸裹'], ['painted', '笔刷涂抹'], ['none', '不要壳']] as const).map(([k, label]) =>
          h('button', { class: r.shell.coverage === k ? 'on' : '', onclick: () => { r.shell.coverage = k; if (k === 'painted') this.brush.on = true; rerender(); changed(); } }, label))),
        color('壳色', r.shell.color, (v) => { r.shell.color = v; changed(); }),
        ...SHELL_SLIDERS.map(([k, label, tip]) => slider(label, r.shell.sliders[k], (v) => { r.shell.sliders[k] = v; changed(); }, tip)),
        h('h3', null, '笔刷（在捏捏上涂抹，多涂几层会更厚）'),
        h('div', { class: 'row' },
          h('button', { class: 'chip' + (this.brush.on ? ' on' : ''), onclick: () => { this.brush.on = !this.brush.on; rerender(); } }, this.brush.on ? '笔刷开' : '笔刷关'),
          h('button', { class: 'chip', onclick: () => { r.shell.strokes = []; changed(); this.toast('已清除笔刷'); } }, '清除笔刷')),
        color('笔刷色', this.brush.color, (v) => { this.brush.color = v; }),
        slider('笔刷大小', (this.brush.size - 0.08) / 0.4, (v) => { this.brush.size = 0.08 + v * 0.4; }),
        this.next(rerender));
      case 'finish': {
        const name = h('input', { class: 'name', maxLength: 24, value: r.name, 'aria-label': '名字', oninput: (e: Event) => { r.name = (e.target as HTMLInputElement).value.replace(/[<>]/g, '') || '我的捏捏'; } });
        return h('div', null,
          h('p', { class: 'lead' }, '给它起个名字吧。'),
          name,
          h('div', { class: 'col' },
            h('button', { class: 'btn primary', onclick: async () => { await this.saveCurrent(); } }, '保存到收藏'),
            h('button', { class: 'btn', onclick: () => { void setMeta('last', r); this.go('#/play'); } }, '开始捏'),
            h('button', { class: 'btn', onclick: () => void this.copy(shareLink(r)) }, '复制分享链接'),
            h('button', { class: 'btn', onclick: () => { this.recipe = cloneRecipe(r); this.recipe.id = newId(); this.diyStep = 'mold'; rerender(); this.toast('已复制一份，可以继续改'); } }, '再做一个变体')));
      }
    }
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
        if (f.size > 4e6) throw new Error('文件太大');
        const list = importJSON(await f.text());
        for (const r of list) await saveToy(r);
        this.toast(`导入了 ${list.length} 个捏捏`);
        void fill();
      } catch (err) { this.toast('导入失败：' + String((err as Error).message ?? err).slice(0, 40)); }
    } }) as HTMLInputElement;
    const fill = async () => {
      const toys = await listToys();
      grid.replaceChildren(...(toys.length ? toys.map((t) => this.card(t, fill)) : [h('p', { class: 'empty' }, '收藏还是空的。去 DIY 工作台做一个，或在游玩时点「收藏」。')]));
      return toys;
    };
    this.root.append(h('section', { class: 'page' },
      h('header', { class: 'topbar' },
        h('button', { class: 'icon-btn', 'aria-label': '返回首页', onclick: () => this.go('#/home') }, '‹'),
        h('div', { class: 'title' }, '我的收藏'),
        h('span')),
      h('div', { class: 'row tools' },
        h('button', { class: 'btn', onclick: () => file.click() }, '导入 JSON'),
        h('button', { class: 'btn', onclick: async () => { const toys = await listToys(); download('crackle-collection.json', exportJSON(toys.map((t) => t.recipe))); } }, '全部导出'),
        file),
      grid));
    await fill();
  }

  private card(t: SavedToy, refill: () => Promise<unknown>): HTMLElement {
    const r = t.recipe;
    return h('article', { class: 'card' },
      t.thumb ? h('img', { src: t.thumb, alt: r.name }) : h('div', { class: 'swatch', style: `--c1:${r.shell.color};--c2:${r.filler.color}` }),
      h('h3', null, r.name),
      h('p', null, `${getMold(r.mold).name} · ${FILLERS[r.filler.type].name} · ${r.shell.coverage === 'none' ? '无壳' : SHELLS[r.shell.type].name}`),
      h('div', { class: 'row' },
        h('button', { class: 'chip', onclick: () => { this.recipe = cloneRecipe(r); void setMeta('last', r); this.go('#/play'); } }, '玩'),
        h('button', { class: 'chip', onclick: () => { this.recipe = cloneRecipe(r); this.diyStep = 'filler'; void setMeta('draft', { recipe: r, step: 'filler' }).then(() => this.go('#/diy')); } }, '编辑'),
        h('button', { class: 'chip', onclick: async () => { await duplicateToy(t); void refill(); } }, '复制'),
        h('button', { class: 'chip', onclick: () => download(`${r.name}.json`, exportJSON([r])) }, '导出'),
        h('button', { class: 'chip', onclick: () => void this.copy(shareLink(r)) }, '分享'),
        h('button', { class: 'chip danger', onclick: async () => { if (confirm(`删除「${r.name}」？此操作无法撤销。`)) { await deleteToy(t.id); void refill(); } } }, '删除')));
  }

  // --- Material lab --------------------------------------------------------------------------------
  private lab(): void {
    const r = cloneRecipe(this.recipe);
    const out = h('div', { class: 'readout' });
    const runs = h('table', { class: 'runs' }, h('tr', null, ...['材质', '最大压深', '峰值力', '裂纹', '剥落', '最小体积'].map((x) => h('th', null, x))));
    const apply = () => void this.app.loadRecipe(r);
    const test = () => {
      const w = this.app.world;
      this.app.resetToy();
      const f = new FingerTool(w, 0, 0.24);
      const c = w.center(), top = c[1] + w.extent() * 0.5;
      const cam = this.app.stage.camera.position;
      const dx = c[0] - cam.x, dy = top - cam.y, dz = c[2] - cam.z, l = Math.hypot(dx, dy, dz);
      const ray = { ox: cam.x, oy: cam.y, oz: cam.z, dx: dx / l, dy: dy / l, dz: dz / l };
      if (!f.begin(ray)) { this.toast('没有按到捏捏'); return; }
      let t = 0, depth = 0, force = 0, minV = 1;
      this.app.script = (dt) => {
        t += dt;
        const p = t < 1.2 ? 0.7 * (t / 1.2) : t < 2 ? 0.7 : 0;
        if (t < 2) f.update(ray, p, dt); else f.end();
        if (t >= 2) f.update(null, 0, dt);
        depth = Math.max(depth, f.depth);
        force = Math.max(force, Math.hypot(w.contactors[0].fx, w.contactors[0].fy, w.contactors[0].fz) / (w.body.totalMass * 40));
        minV = Math.min(minV, w.stats.volumeRatio);
        if (t > 2.6) {
          runs.append(h('tr', null, ...[`${FILLERS[r.filler.type].name}${r.shell.coverage === 'none' ? '' : ' + ' + SHELLS[r.shell.type].name}`, depth.toFixed(2), force.toFixed(2), String(w.shell.brokenCount), String(w.shell.detachedCount), minV.toFixed(3)].map((x) => h('td', null, x))));
          return false;
        }
        return true;
      };
    };
    this.root.append(h('section', { class: 'lab' },
      h('header', { class: 'topbar' },
        h('button', { class: 'icon-btn', 'aria-label': '返回首页', onclick: () => this.go('#/home') }, '‹'),
        h('div', { class: 'title' }, '材质实验室'),
        h('span')),
      h('aside', { class: 'panel' }, h('div', { class: 'panel-body' },
        h('p', { class: 'lead' }, '同一个标准按压（0.7 力度、1.2 秒加压、保持 0.8 秒）测出来的数据都来自正在运行的求解器。'),
        h('label', { class: 'field' }, '填充', select(FILLER_TYPES.map((t) => [t, FILLERS[t as FillerType].name]), r.filler.type, (v) => { r.filler.type = v as FillerType; apply(); })),
        h('label', { class: 'field' }, '脆壳', select([['none', '无壳'], ...SHELL_TYPES.map((t) => [t, SHELLS[t as ShellType].name] as [string, string])], r.shell.coverage === 'none' ? 'none' : r.shell.type, (v) => {
          if (v === 'none') r.shell.coverage = 'none'; else { r.shell.coverage = 'full'; r.shell.type = v as ShellType; }
          apply();
        })),
        ...FILLER_SLIDERS.map(([k, label]) => slider(label, r.filler.sliders[k], (v) => { r.filler.sliders[k] = v; apply(); })),
        ...SHELL_SLIDERS.map(([k, label]) => slider('壳·' + label, r.shell.sliders[k], (v) => { r.shell.sliders[k] = v; apply(); })),
        h('div', { class: 'row' }, h('button', { class: 'btn primary', onclick: test }, '标准按压测试'), h('button', { class: 'btn', onclick: () => this.app.resetToy() }, '重置')),
        out, runs))));
    apply();
    this.hud = {
      el: out, frame: () => {
        const w = this.app.world, s = w.stats, l = this.app.loop.stats, e = w.bus.totals;
        out.textContent = `体积比 ${s.volumeRatio.toFixed(3)} · 形变 ${s.deformation.toFixed(3)} · 裂纹 ${w.shell.brokenCount}/${w.shell.bondCount} · 碎片 ${w.frags.list.length}（活动 ${w.frags.activeCount()}）\n`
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
      slider('音量', a.settings.volume, (v) => { a.setVolume(v); localStorage.setItem('crackle.volume', String(v)); }),
      toggleRow('静音', a.settings.muted, (v) => { a.setVolume(a.settings.volume, v); localStorage.setItem('crackle.muted', v ? '1' : '0'); }),
      toggleRow('使用真实录音颗粒（CC0）', a.settings.samples, (v) => { a.settings.samples = v; localStorage.setItem('crackle.samples', v ? '1' : '0'); }),
      toggleRow('碎裂时手机震动', this.settings.haptics, (v) => { this.settings.haptics = v; save(); }),
      h('h3', null, '数据'),
      h('button', { class: 'btn danger', onclick: async () => { if (confirm('清除所有收藏和草稿？此操作无法撤销。')) { await clearAll(); this.toast('已清除'); } } }, '清除所有本地数据'),
      h('p', { class: 'small' }, '所有数据只保存在这台设备的浏览器里（IndexedDB），不会上传。音频素材授权见 audio/LICENSES.md。')));
  }
}

function sanitize(r: Recipe): Recipe { return sanitizeRecipe(r, MOLD_IDS); }

function slider(label: string, value: number, on: (v: number) => void, tip?: string): HTMLElement {
  const out = h('output', null, Math.round(value * 100).toString());
  const input = h('input', { type: 'range', min: '0', max: '100', value: String(Math.round(value * 100)), 'aria-label': label, oninput: (e: Event) => {
    const v = Number((e.target as HTMLInputElement).value) / 100;
    out.textContent = String(Math.round(v * 100));
    on(v);
  } });
  return h('label', { class: 'slider', title: tip ?? '' }, h('span', null, label), input, out);
}

function color(label: string, value: string, on: (v: string) => void): HTMLElement {
  return h('label', { class: 'color' }, h('input', { type: 'color', value, 'aria-label': label, oninput: (e: Event) => on((e.target as HTMLInputElement).value) }), h('span', null, label));
}

function select(opts: [string, string][], value: string, on: (v: string) => void): HTMLSelectElement {
  const s = h('select', { onchange: (e: Event) => on((e.target as HTMLSelectElement).value) }, ...opts.map(([v, l]) => h('option', { value: v, selected: v === value }, l)));
  s.value = value;
  return s;
}

function toggleRow(label: string, value: boolean, on: (v: boolean) => void): HTMLElement {
  return h('label', { class: 'toggle' }, h('span', null, label), h('input', { type: 'checkbox', checked: value, onchange: (e: Event) => on((e.target as HTMLInputElement).checked) }));
}

function download(name: string, text: string): void {
  const a = h('a', { href: URL.createObjectURL(new Blob([text], { type: 'application/json' })), download: name.replace(/[\\/:*?"<>|]/g, '_') });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
