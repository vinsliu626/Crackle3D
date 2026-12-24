// Material catalogue and the single place where recipe sliders become physical parameters.
// Every slider in the DIY panels flows through resolveCore() / resolveShell() / resolveFilling(), so it changes the
// solver and the sound. Neutral slider values (0.5, cure 1) give exactly the catalogue values.

/** Core (body) materials. The first nine are the original fillers; their numbers are unchanged. */
export type FillerType =
  | 'foam' | 'silicone' | 'jelly' | 'clay' | 'gel' | 'beads' | 'bubble' | 'cream' | 'clear'
  | 'fastfoam' | 'densefoam' | 'crystal' | 'rubber' | 'cotton' | 'air' | 'liquid';
/** Shell (coating) materials. The first four are the original shells; their numbers are unchanged. */
export type ShellType =
  | 'sugar' | 'wax' | 'glaze' | 'caramel'
  | 'thicksugar' | 'chocolate' | 'ice' | 'plaster' | 'egg' | 'biscuit' | 'ceramic' | 'crystal' | 'flex' | 'rainbow';

export type FillerVoice = 'foam' | 'silicone' | 'jelly' | 'clay' | 'gel' | 'beads' | 'bubble' | 'cream' | 'clear' | 'rubber' | 'cotton' | 'air' | 'liquid';
export type ShellVoice = 'sugar' | 'wax' | 'glaze' | 'caramel' | 'chocolate' | 'ice' | 'plaster' | 'egg' | 'biscuit' | 'ceramic' | 'crystal' | 'flex';

export interface FillerBase {
  name: string;
  /** Shear modulus (body units). */
  mu: number;
  /** Bulk-to-shear ratio. High is nearly incompressible. */
  bulk: number;
  /** Velocity damping per second. */
  damping: number;
  /** Maxwell relaxation rate of the internal rest shape under strain (1/s). */
  creep: number;
  /** Fraction of a held strain that relaxes (standard linear solid arm). The rest stays elastic. */
  relax: number;
  /** Recovery rate of the internal rest shape toward the reference (1/s). Low = slow rebound. */
  recover: number;
  /** Fraction of the relaxed state that becomes permanent per second once strain exceeds yield. */
  plastic: number;
  yieldStrain: number;
  friction: number;
  stick: number;
  density: number;
  /** Tensile strength (fluid-network pressure units): resistance to tearing by cuts, needles and burst fillings. */
  tensile: number;
  /** Fraction of a tet's volume a liquid can soak into (open-cell sponge, cotton). 0 = closed. */
  porosity: number;
  /** Fluid cores have no shear stiffness of their own; their tets join the fluid network (see fluid.ts). */
  fluid?: 'liquid' | 'gas';
  /** Visual: translucency 0..1, roughness, sheen, clearcoat. */
  translucency: number; roughness: number; sheen: number; clearcoat: number;
  /** Sound family. */
  voice: FillerVoice;
}

const F = (o: Omit<FillerBase, 'tensile' | 'porosity'> & Partial<Pick<FillerBase, 'tensile' | 'porosity'>>): FillerBase => ({ tensile: 1, porosity: 0, ...o });

export const FILLERS: Record<FillerType, FillerBase> = {
  foam: F({ name: '慢回弹海绵', mu: 1600, bulk: 1.2, damping: 5.5, creep: 4, relax: 0.88, recover: 0.3, plastic: 0, yieldStrain: 9, friction: 0.55, stick: 0.12, density: 0.55, translucency: 0.05, roughness: 0.82, sheen: 0.6, clearcoat: 0, voice: 'foam', tensile: 0.8, porosity: 0.55 }),
  silicone: F({ name: '硅胶', mu: 3000, bulk: 12, damping: 1.6, creep: 0.05, relax: 0.05, recover: 6, plastic: 0, yieldStrain: 9, friction: 0.7, stick: 0.18, density: 1.1, translucency: 0.35, roughness: 0.38, sheen: 0, clearcoat: 0.6, voice: 'silicone', tensile: 2.4 }),
  jelly: F({ name: '果冻', mu: 1100, bulk: 30, damping: 0.7, creep: 0.08, relax: 0.08, recover: 4, plastic: 0, yieldStrain: 9, friction: 0.35, stick: 0.3, density: 1.0, translucency: 0.8, roughness: 0.12, sheen: 0, clearcoat: 1, voice: 'jelly', tensile: 0.6 }),
  clay: F({ name: '软泥', mu: 1250, bulk: 14, damping: 7, creep: 1.6, relax: 0.8, recover: 0.08, plastic: 0.9, yieldStrain: 0.12, friction: 0.85, stick: 0.45, density: 1.3, translucency: 0.02, roughness: 0.7, sheen: 0.2, clearcoat: 0, voice: 'clay', tensile: 0.5 }),
  gel: F({ name: '黏稠凝胶', mu: 900, bulk: 25, damping: 6, creep: 1.2, relax: 0.65, recover: 0.7, plastic: 0.25, yieldStrain: 0.3, friction: 0.95, stick: 0.85, density: 1.15, translucency: 0.55, roughness: 0.2, sheen: 0, clearcoat: 0.8, voice: 'gel', tensile: 0.7 }),
  beads: F({ name: '泡沫颗粒', mu: 2200, bulk: 2.5, damping: 4.5, creep: 0.8, relax: 0.3, recover: 1.6, plastic: 0.05, yieldStrain: 0.5, friction: 0.75, stick: 0.1, density: 0.45, translucency: 0.25, roughness: 0.6, sheen: 0.3, clearcoat: 0.2, voice: 'beads', tensile: 0.9, porosity: 0.3 }),
  bubble: F({ name: '气泡填充', mu: 1400, bulk: 3, damping: 3.2, creep: 0.5, relax: 0.28, recover: 1.4, plastic: 0, yieldStrain: 9, friction: 0.5, stick: 0.25, density: 0.75, translucency: 0.6, roughness: 0.18, sheen: 0, clearcoat: 0.8, voice: 'bubble', tensile: 0.8 }),
  cream: F({ name: '奶油胶', mu: 700, bulk: 10, damping: 6.5, creep: 1.8, relax: 0.72, recover: 0.3, plastic: 0.55, yieldStrain: 0.18, friction: 0.6, stick: 0.55, density: 0.9, translucency: 0.08, roughness: 0.55, sheen: 0.8, clearcoat: 0.1, voice: 'cream', tensile: 0.5 }),
  clear: F({ name: '透明流动胶', mu: 560, bulk: 40, damping: 2.4, creep: 2.2, relax: 0.8, recover: 0.6, plastic: 0.35, yieldStrain: 0.22, friction: 0.45, stick: 0.65, density: 1.05, translucency: 0.95, roughness: 0.05, sheen: 0, clearcoat: 1, voice: 'clear', tensile: 0.6 }),
  fastfoam: F({ name: '快回弹海绵', mu: 1500, bulk: 1.3, damping: 3.2, creep: 1.2, relax: 0.45, recover: 5, plastic: 0, yieldStrain: 9, friction: 0.55, stick: 0.1, density: 0.5, translucency: 0.05, roughness: 0.8, sheen: 0.55, clearcoat: 0, voice: 'foam', tensile: 0.9, porosity: 0.55 }),
  densefoam: F({ name: '高密度海绵', mu: 4200, bulk: 1.8, damping: 7.5, creep: 2.5, relax: 0.7, recover: 0.9, plastic: 0, yieldStrain: 9, friction: 0.65, stick: 0.1, density: 0.95, translucency: 0.03, roughness: 0.85, sheen: 0.45, clearcoat: 0, voice: 'foam', tensile: 1.6, porosity: 0.35 }),
  crystal: F({ name: '水晶胶', mu: 2100, bulk: 28, damping: 1.1, creep: 0.1, relax: 0.08, recover: 5, plastic: 0, yieldStrain: 9, friction: 0.55, stick: 0.35, density: 1.08, translucency: 0.97, roughness: 0.03, sheen: 0, clearcoat: 1, voice: 'jelly', tensile: 1.4 }),
  rubber: F({ name: '橡胶', mu: 5200, bulk: 16, damping: 2.2, creep: 0.04, relax: 0.04, recover: 8, plastic: 0, yieldStrain: 9, friction: 0.9, stick: 0.08, density: 1.2, translucency: 0.02, roughness: 0.55, sheen: 0.1, clearcoat: 0.2, voice: 'rubber', tensile: 3.5 }),
  cotton: F({ name: '棉花', mu: 520, bulk: 0.9, damping: 6.5, creep: 2.2, relax: 0.6, recover: 0.5, plastic: 0.12, yieldStrain: 0.45, friction: 0.8, stick: 0.05, density: 0.22, translucency: 0.02, roughness: 0.95, sheen: 0.9, clearcoat: 0, voice: 'cotton', tensile: 0.3, porosity: 0.8 }),
  air: F({ name: '空气填充', mu: 90, bulk: 1.6, damping: 2.5, creep: 3, relax: 0.9, recover: 3, plastic: 0, yieldStrain: 9, friction: 0.5, stick: 0.05, density: 0.05, translucency: 0.7, roughness: 0.2, sheen: 0, clearcoat: 0.7, voice: 'air', tensile: 0.2, fluid: 'gas' }),
  liquid: F({ name: '液体填充', mu: 110, bulk: 45, damping: 2.8, creep: 4, relax: 0.92, recover: 1, plastic: 0, yieldStrain: 9, friction: 0.35, stick: 0.4, density: 1.0, translucency: 0.85, roughness: 0.06, sheen: 0, clearcoat: 1, voice: 'liquid', tensile: 0.2, fluid: 'liquid' }),
};

export interface ShellBase {
  name: string;
  /** Young's modulus for the membrane, body units. */
  E: number;
  /** Critical strain before damage grows fast. */
  strain: number;
  /** Compression is resisted better than tension. */
  compression: number;
  roughness: number; clearcoat: number; translucency: number;
  defaultBrittle: number; defaultTough: number; defaultThickness: number;
  /** Index into TILE_SIZES at the neutral fragment-size slider: the typical size of a broken piece. */
  tile: number;
  /** Breaks into dust as well as pieces (plaster, biscuit). */
  powder: number;
  /** How readily pieces let go of the layer below once they are loose (wax, flexible coating peel). */
  peel: number;
  /** Bends and tears instead of snapping (flexible coating). */
  ductile: number;
  /** How pale stressed material turns before it snaps (glassy sugar whitens strongly, chocolate and wax barely). */
  whiten: number;
  voice: ShellVoice;
}

const S = (o: Omit<ShellBase, 'tile' | 'powder' | 'peel' | 'ductile' | 'defaultThickness' | 'whiten'> & Partial<ShellBase>): ShellBase => ({ tile: 2, powder: 0, peel: 0, ductile: 0, defaultThickness: 0.45, whiten: 0.35, ...o });

export const SHELLS: Record<ShellType, ShellBase> = {
  sugar: S({ name: '薄糖壳', E: 5.5e5, strain: 0.012, compression: 0.33, roughness: 0.22, clearcoat: 1, translucency: 0.3, defaultBrittle: 0.75, defaultTough: 0.3, voice: 'sugar' }),
  wax: S({ name: '薄蜡壳', E: 2.2e5, strain: 0.03, compression: 0.45, roughness: 0.55, clearcoat: 0.25, translucency: 0.45, defaultBrittle: 0.3, defaultTough: 0.65, voice: 'wax', peel: 0.6, whiten: 0.15 }),
  glaze: S({ name: '干燥涂层', E: 3.2e5, strain: 0.009, compression: 0.4, roughness: 0.85, clearcoat: 0, translucency: 0.05, defaultBrittle: 0.85, defaultTough: 0.15, voice: 'glaze' }),
  caramel: S({ name: '焦糖', E: 8e5, strain: 0.011, compression: 0.3, roughness: 0.12, clearcoat: 1, translucency: 0.55, defaultBrittle: 0.7, defaultTough: 0.45, voice: 'caramel' }),
  thicksugar: S({ name: '厚糖壳', E: 6.5e5, strain: 0.014, compression: 0.3, roughness: 0.2, clearcoat: 1, translucency: 0.25, defaultBrittle: 0.65, defaultTough: 0.4, defaultThickness: 0.8, tile: 3, voice: 'sugar' }),
  chocolate: S({ name: '巧克力壳', E: 4.2e5, strain: 0.016, compression: 0.42, roughness: 0.35, clearcoat: 0.45, translucency: 0.02, defaultBrittle: 0.55, defaultTough: 0.5, defaultThickness: 0.6, tile: 3, whiten: 0.1, voice: 'chocolate' }),
  ice: S({ name: '冰晶壳', E: 7.5e5, strain: 0.008, compression: 0.28, roughness: 0.04, clearcoat: 1, translucency: 0.85, defaultBrittle: 0.9, defaultTough: 0.15, tile: 1, voice: 'ice' }),
  plaster: S({ name: '石膏质感壳', E: 3.6e5, strain: 0.007, compression: 0.45, roughness: 0.95, clearcoat: 0, translucency: 0, defaultBrittle: 0.9, defaultTough: 0.1, tile: 1, powder: 1, whiten: 0.2, voice: 'plaster' }),
  egg: S({ name: '蛋壳质感', E: 6e5, strain: 0.007, compression: 0.25, roughness: 0.5, clearcoat: 0.2, translucency: 0.05, defaultBrittle: 0.95, defaultTough: 0.2, defaultThickness: 0.15, tile: 0, whiten: 0.2, voice: 'egg' }),
  biscuit: S({ name: '饼干质感壳', E: 3e5, strain: 0.012, compression: 0.5, roughness: 0.9, clearcoat: 0, translucency: 0, defaultBrittle: 0.75, defaultTough: 0.35, defaultThickness: 0.65, tile: 2, powder: 0.6, whiten: 0.12, voice: 'biscuit' }),
  ceramic: S({ name: '陶瓷质感壳', E: 1.1e6, strain: 0.009, compression: 0.25, roughness: 0.15, clearcoat: 0.9, translucency: 0.05, defaultBrittle: 0.85, defaultTough: 0.25, tile: 3, voice: 'ceramic' }),
  crystal: S({ name: '水晶质感壳', E: 9e5, strain: 0.01, compression: 0.27, roughness: 0.03, clearcoat: 1, translucency: 0.9, defaultBrittle: 0.8, defaultTough: 0.3, tile: 3, voice: 'crystal' }),
  flex: S({ name: '柔韧涂层', E: 1.2e5, strain: 0.06, compression: 0.6, roughness: 0.4, clearcoat: 0.5, translucency: 0.3, defaultBrittle: 0.1, defaultTough: 0.9, defaultThickness: 0.3, tile: 2, peel: 1, ductile: 1, whiten: 0.06, voice: 'flex' }),
  rainbow: S({ name: '彩色脆皮', E: 5e5, strain: 0.011, compression: 0.33, roughness: 0.2, clearcoat: 1, translucency: 0.25, defaultBrittle: 0.75, defaultTough: 0.3, voice: 'sugar' }),
};

/** Shell tile (fracture piece) sizes, body units. Index 2 (0.15) is the original single-layer size. */
export const TILE_SIZES = [0.09, 0.12, 0.15, 0.19, 0.24] as const;

/**
 * Normalized sliders stored in a recipe (all 0..1). The first five are the original basic sliders; the rest are the
 * advanced ones (absent in old saves = 0.5 = the catalogue value).
 */
export interface FillerSliders {
  soft: number; elastic: number; viscous: number; rebound: number; density: number;
  damping?: number; compress?: number; tensile?: number; plastic?: number; friction?: number; clarity?: number; gloss?: number;
}
export interface ShellSliders {
  hardness: number; thickness: number; brittle: number; tough: number; adhesion: number;
  strength?: number; energy?: number; chip?: number; rough?: number; clarity?: number; gloss?: number;
  /** Degree of cure 0..1 (1 = fully set, the catalogue state). */
  cure?: number;
}
export const FILLER_ADV_KEYS = ['damping', 'compress', 'tensile', 'plastic', 'friction', 'clarity', 'gloss'] as const;
export const SHELL_ADV_KEYS = ['strength', 'energy', 'chip', 'rough', 'clarity', 'gloss', 'cure'] as const;

export interface ResolvedFiller {
  type: FillerType;
  mu: number; lambda: number; gamma: number;
  damping: number; creep: number; relax: number; recover: number; plastic: number; yieldStrain: number;
  friction: number; stick: number; density: number;
  tensile: number; porosity: number;
  fluid: 'liquid' | 'gas' | null;
  /** Visual parameters after the clarity / gloss sliders and the blend. */
  translucency: number; roughness: number; sheen: number; clearcoat: number;
  /** Dominant component's catalogue entry (voice, name). */
  base: FillerBase;
}

export interface ResolvedShell {
  type: ShellType;
  /** World thickness. */
  thickness: number;
  E: number;
  critStrain: number;
  compression: number;
  /** Damage rate multiplier once strain passes 55% of critical. */
  damageRate: number;
  /** Strain ratio at which a bond snaps instantly. */
  snapRatio: number;
  /** Bond rest strain adapts at this rate (ductile wax bends before it breaks). */
  yieldRate: number;
  adhesion: number;
  friction: number;
  /** Stress concentration a broken bond adds to the bonds at its crack tips (fracture energy). */
  tipConc: number;
  /** Index into TILE_SIZES. */
  tile: number;
  powder: number; peel: number;
  /** Visual. */
  roughness: number; clearcoat: number; translucency: number;
  base: ShellBase;
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
/**
 * The simulated coating is far softer than real candy (a solver limit; see PHYSICS.md), so it reaches a
 * given load at larger strain. Critical strains are scaled by this calibration factor so that a light
 * press cracks under the finger and a strong press cracks the contact patch, as with a real toy.
 */
export const SHELL_STRAIN_CALIBRATION = 3;
const clamp01 = (x: number) => (Number.isFinite(x) ? Math.min(1, Math.max(0, x)) : 0.5);
/** Advanced slider value, 0.5 (neutral) when absent. */
const adv = (v: number | undefined, d = 0.5) => (v === undefined ? d : clamp01(v));
/** 2^((v - 0.5) * k): exactly 1 at the neutral value. */
const pow2 = (v: number, k: number) => (v === 0.5 ? 1 : Math.pow(2, (v - 0.5) * k));

export function resolveFiller(type: FillerType, s: FillerSliders, particles = 0): ResolvedFiller {
  const base = FILLERS[type] ?? FILLERS.foam;
  const soft = clamp01(s.soft), elastic = clamp01(s.elastic), viscous = clamp01(s.viscous), rebound = clamp01(s.rebound), density = clamp01(s.density);
  const damp = adv(s.damping), comp = adv(s.compress), tens = adv(s.tensile), plas = adv(s.plastic), fric = adv(s.friction), clar = adv(s.clarity), gloss = adv(s.gloss);
  // Packed beads stiffen the composite a little (Einstein-like filler reinforcement, capped).
  const reinforce = 1 + 0.35 * clamp01(particles);
  const mu = base.mu * Math.pow(2, lerp(1.25, -1.6, soft)) * reinforce;
  // Compressibility slider: up to 4x softer (or stiffer) bulk response.
  const lambda = mu * base.bulk * pow2(1 - comp, 4);
  let plastic = base.plastic * lerp(1.6, 0.25, elastic), yieldStrain = base.yieldStrain;
  if (plas < 0.5) plastic *= plas / 0.5;
  else if (plas > 0.5) { plastic += (plas - 0.5) * 2 * 0.8; yieldStrain = Math.min(yieldStrain, lerp(1, 0.12, (plas - 0.5) * 2)); }
  return {
    type, base, mu, lambda, gamma: 1 + mu / lambda,
    damping: base.damping * lerp(1.7, 0.45, elastic) * lerp(0.75, 1.6, viscous) * pow2(damp, 2.4),
    creep: base.creep * lerp(0.5, 1.9, viscous) * lerp(1.3, 0.6, elastic),
    relax: Math.min(0.92, base.relax * lerp(0.6, 1.35, viscous)),
    recover: base.recover * Math.pow(3, lerp(-1.2, 1.2, rebound)) * lerp(0.7, 1.3, elastic),
    plastic,
    yieldStrain,
    friction: Math.min(1.2, Math.min(1, base.friction * lerp(0.7, 1.35, viscous)) * pow2(fric, 1.6)),
    stick: Math.min(1, base.stick * lerp(0.4, 1.6, viscous)),
    density: base.density * lerp(0.6, 1.6, density),
    tensile: base.tensile * pow2(tens, 3.2),
    porosity: base.porosity,
    fluid: base.fluid ?? null,
    translucency: clar === 0.5 ? base.translucency : Math.min(1, Math.max(0, base.translucency + (clar - 0.5) * 1.2)),
    roughness: gloss === 0.5 ? base.roughness : Math.min(1, Math.max(0.02, base.roughness - (gloss - 0.5) * 1.2)),
    sheen: base.sheen,
    clearcoat: gloss === 0.5 ? base.clearcoat : Math.min(1, Math.max(0, base.clearcoat + (gloss - 0.5) * 1.4)),
  };
}

export interface BlendPart { type: FillerType; ratio: number }

/**
 * A mixed core (e.g. 70% slow foam + 30% silicone): every component is resolved with the same sliders, then the
 * parameters are interpolated by volume fraction — geometric (log) for moduli and rates, which span orders of
 * magnitude, linear for fractions. This is an equivalent-material approximation, not a micro-structure model
 * (see PHYSICS.md "混合材料"). `blend` lists the other components; the main type gets the remaining fraction.
 */
export function resolveCore(type: FillerType, sliders: FillerSliders, blend: readonly BlendPart[] | undefined, particles = 0): ResolvedFiller {
  const first = resolveFiller(type, sliders, particles);
  const parts = (blend ?? []).filter((b) => b.ratio > 0 && FILLERS[b.type] && b.type !== type);
  if (!parts.length) return first;
  const raw = parts.map((b) => ({ r: resolveFiller(b.type, sliders, particles), w: Math.min(1, Math.max(0, b.ratio)) }));
  const sum = raw.reduce((a, o) => a + o.w, 0);
  const wOthers = Math.min(0.95, sum);
  const comps = [{ r: first, w: 1 - wOthers }, ...raw.map((o) => ({ r: o.r, w: (o.w / Math.max(1e-9, sum)) * wOthers }))];
  const geo = (f: (r: ResolvedFiller) => number) => Math.exp(comps.reduce((a, c) => a + c.w * Math.log(Math.max(1e-6, f(c.r))), 0));
  const lin = (f: (r: ResolvedFiller) => number) => comps.reduce((a, c) => a + c.w * f(c.r), 0);
  const dom = comps.reduce((a, c) => (c.w > a.w ? c : a));
  const mu = geo((r) => r.mu), bulk = geo((r) => r.lambda / r.mu);
  // A mix is fluid only if it is mostly fluid; a little liquid in foam is a wet foam.
  const fluidW = comps.reduce((a, c) => a + (c.r.fluid ? c.w : 0), 0);
  return {
    type: dom.r.type, base: dom.r.base,
    mu, lambda: mu * bulk, gamma: 1 + 1 / bulk,
    damping: geo((r) => r.damping), creep: geo((r) => r.creep), relax: Math.min(0.92, lin((r) => r.relax)),
    recover: geo((r) => r.recover), plastic: lin((r) => r.plastic), yieldStrain: geo((r) => r.yieldStrain),
    friction: lin((r) => r.friction), stick: lin((r) => r.stick), density: lin((r) => r.density),
    tensile: geo((r) => r.tensile), porosity: lin((r) => r.porosity),
    fluid: fluidW > 0.6 ? (dom.r.fluid ?? 'liquid') : null,
    translucency: lin((r) => r.translucency), roughness: lin((r) => r.roughness), sheen: lin((r) => r.sheen), clearcoat: lin((r) => r.clearcoat),
  };
}

/**
 * A core that is not fully cured yet (`c` 0..1): the network is still loose, so it is softer, creeps and keeps dents,
 * sticks more and tears more easily.
 */
export function cured(f: ResolvedFiller, c = 1): ResolvedFiller {
  const k = 1 - Math.min(1, Math.max(0, c));
  if (k <= 0) return f;
  return {
    ...f, mu: f.mu * (1 - 0.72 * k), lambda: f.lambda * (1 - 0.72 * k), creep: f.creep * (1 + 3 * k), relax: f.relax + (0.92 - f.relax) * 0.7 * k,
    recover: f.recover * (1 - 0.6 * k), plastic: Math.min(1, f.plastic + 0.45 * k), yieldStrain: f.yieldStrain * (1 - 0.6 * k), damping: f.damping * (1 + 0.8 * k),
    stick: Math.min(1, f.stick + 0.55 * k), tensile: f.tensile * (1 - 0.65 * k), clearcoat: Math.min(1, f.clearcoat + 0.6 * k), roughness: f.roughness * (1 - 0.5 * k),
  };
}

/** World thickness of a coat from its slider. */
export const shellThickness = (slider: number) => 0.016 + 0.05 * slider;

/**
 * Strain in a coat of `r` times its material's usual thickness against the usual one, for the same load. Stretch: the
 * coat's section (t) shares the pull with the soft core. Bending: a moment M strains a plate by M / (E t^2), again
 * shared with the core. So thick coats need a harder press. The tet mesh is far coarser than the coat and cannot
 * show this by itself: it bends the same whatever lies on it, which would make thick coats (more strain at the
 * surface for the same curvature) crack first.
 */
export const membraneShare = (r: number) => 2 / (1 + r);
export const plateShare = (r: number) => 2 / (1 + r * r);

export function resolveShell(type: ShellType, s: ShellSliders): ResolvedShell {
  const base = SHELLS[type] ?? SHELLS.sugar;
  const hard = clamp01(s.hardness), thick = clamp01(s.thickness), brittle = clamp01(s.brittle), tough = clamp01(s.tough), adh = clamp01(s.adhesion);
  const str = adv(s.strength), gc = adv(s.energy), chip = adv(s.chip), rough = adv(s.rough), clar = adv(s.clarity), gloss = adv(s.gloss), cure = adv(s.cure, 1);
  // Uncured coating is softer, stretches further before it cracks, and flows a little (ductile).
  const soft = cure >= 1 ? 1 : 1 - 0.65 * (1 - cure);
  const stretchy = cure >= 1 ? 1 : 1 + 1.2 * (1 - cure);
  const tile = Math.max(0, Math.min(TILE_SIZES.length - 1, base.tile + Math.round((chip - 0.5) * 4)));
  const roughness = rough === 0.5 && gloss === 0.5 ? base.roughness : Math.min(1, Math.max(0.02, base.roughness + (rough - 0.5) * 0.9 - (gloss - 0.5) * 0.6));
  return {
    type, base,
    thickness: shellThickness(thick),
    E: base.E * Math.pow(2.4, lerp(-1.2, 1.2, hard)) * soft,
    critStrain: SHELL_STRAIN_CALIBRATION * base.strain * lerp(0.65, 1.7, tough) * lerp(1.3, 0.75, brittle) * lerp(1.15, 0.85, hard) * pow2(str, 1.4) * stretchy,
    compression: base.compression,
    damageRate: lerp(3, 40, brittle) / lerp(0.7, 2.2, tough) / pow2(gc, 1.6),
    snapRatio: lerp(1.15, 2.1, tough) * lerp(1.25, 0.9, brittle) * (1 + base.ductile * 0.6),
    yieldRate: Math.max(0, 0.45 - brittle) * 1.6 + base.ductile * 0.5 + (cure >= 1 ? 0 : (1 - cure) * 0.8),
    adhesion: lerp(0.15, 1, adh),
    friction: 0.25 + 0.6 * roughness,
    tipConc: 0.75 / pow2(gc, 1),
    tile, powder: base.powder, peel: base.peel,
    roughness,
    clearcoat: gloss === 0.5 ? base.clearcoat : Math.min(1, Math.max(0, base.clearcoat + (gloss - 0.5) * 1.4)),
    translucency: clar === 0.5 ? base.translucency : Math.min(0.97, Math.max(0, base.translucency + (clar - 0.5) * 1.3)),
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Fillings: independent sacs inside the core (see fluid.ts). Liquids flow at any pressure difference; semi-fluids
// are Bingham-like (no flow below their yield pressure); grains are carried by their binder and leave as particles;
// air is a compressible gas.
export type FillingKind = 'liquid' | 'semi' | 'grain' | 'gas' | 'special';
export type FillingVoice = 'jam' | 'honey' | 'syrup' | 'milk' | 'cream' | 'gel' | 'grain' | 'air' | 'solid';
export type FillingType =
  | 'jam' | 'blueberry' | 'honey' | 'chocosauce' | 'caramelsauce' | 'milk' | 'syrup' | 'clearliquid' | 'galaxyliquid'
  | 'creamfill' | 'custard' | 'gelfill' | 'slime' | 'jellyfill' | 'cheese' | 'mallow'
  | 'beadsfill' | 'foambeads' | 'crystalgrain' | 'sprinkles' | 'microbubbles' | 'glitterfill' | 'starbits' | 'gummies'
  | 'hiddenheart' | 'hiddenanimal' | 'rainbowfill' | 'airpocket';

export interface FillingBase {
  name: string; kind: FillingKind;
  /** Flow conductance scale 0..1 (milk 1, honey 0.12). */
  flow: number;
  /** Pressure below which it does not flow (Bingham yield), fluid-network pressure units. */
  yieldP: number;
  density: number;
  color: string; translucency: number; gloss: number;
  /** How strongly spilled filling sticks to surfaces and itself. */
  stick: number;
  /** Discrete pieces carried in the binder: inclusion kind (0 bubble, 1 bead, 2 glitter, 3 star, 4 chip, 6 heart, 7 pearl, 9 animal), or -1. */
  grain: number;
  voice: FillingVoice;
}

const FL = (o: FillingBase) => o;
export const FILLINGS: Record<FillingType, FillingBase> = {
  jam: FL({ name: '草莓果酱', kind: 'liquid', flow: 0.35, yieldP: 0.02, density: 1.3, color: '#e0233f', translucency: 0.45, gloss: 0.9, stick: 0.7, grain: -1, voice: 'jam' }),
  blueberry: FL({ name: '蓝莓果酱', kind: 'liquid', flow: 0.33, yieldP: 0.02, density: 1.3, color: '#3b3fa8', translucency: 0.4, gloss: 0.9, stick: 0.7, grain: -1, voice: 'jam' }),
  honey: FL({ name: '蜂蜜', kind: 'liquid', flow: 0.12, yieldP: 0, density: 1.4, color: '#f2a516', translucency: 0.75, gloss: 1, stick: 0.85, grain: -1, voice: 'honey' }),
  chocosauce: FL({ name: '巧克力酱', kind: 'liquid', flow: 0.2, yieldP: 0.03, density: 1.25, color: '#5a2d16', translucency: 0.05, gloss: 0.8, stick: 0.75, grain: -1, voice: 'jam' }),
  caramelsauce: FL({ name: '焦糖酱', kind: 'liquid', flow: 0.18, yieldP: 0.01, density: 1.35, color: '#c97a2a', translucency: 0.55, gloss: 0.95, stick: 0.8, grain: -1, voice: 'honey' }),
  milk: FL({ name: '牛奶', kind: 'liquid', flow: 1, yieldP: 0, density: 1.03, color: '#fbf8f0', translucency: 0.15, gloss: 0.6, stick: 0.15, grain: -1, voice: 'milk' }),
  syrup: FL({ name: '彩色糖浆', kind: 'liquid', flow: 0.55, yieldP: 0, density: 1.3, color: '#ff5fb8', translucency: 0.7, gloss: 1, stick: 0.55, grain: -1, voice: 'syrup' }),
  clearliquid: FL({ name: '透明液体', kind: 'liquid', flow: 0.9, yieldP: 0, density: 1, color: '#d9f3ff', translucency: 0.95, gloss: 1, stick: 0.1, grain: -1, voice: 'milk' }),
  galaxyliquid: FL({ name: '星空液体', kind: 'liquid', flow: 0.5, yieldP: 0, density: 1.1, color: '#3b2a8f', translucency: 0.6, gloss: 1, stick: 0.4, grain: 2, voice: 'syrup' }),
  creamfill: FL({ name: '奶油', kind: 'semi', flow: 0.22, yieldP: 0.12, density: 0.85, color: '#fff7ec', translucency: 0.05, gloss: 0.4, stick: 0.6, grain: -1, voice: 'cream' }),
  custard: FL({ name: '卡仕达酱', kind: 'semi', flow: 0.25, yieldP: 0.08, density: 1.1, color: '#ffd45c', translucency: 0.1, gloss: 0.6, stick: 0.65, grain: -1, voice: 'cream' }),
  gelfill: FL({ name: '黏稠凝胶', kind: 'semi', flow: 0.15, yieldP: 0.1, density: 1.15, color: '#9be8ff', translucency: 0.7, gloss: 0.95, stick: 0.9, grain: -1, voice: 'gel' }),
  slime: FL({ name: '软泥', kind: 'semi', flow: 0.12, yieldP: 0.16, density: 1.2, color: '#86e36a', translucency: 0.3, gloss: 0.7, stick: 0.8, grain: -1, voice: 'gel' }),
  jellyfill: FL({ name: '果冻', kind: 'semi', flow: 0.18, yieldP: 0.22, density: 1.05, color: '#ff8fb8', translucency: 0.8, gloss: 1, stick: 0.35, grain: -1, voice: 'gel' }),
  cheese: FL({ name: '芝士状夹心', kind: 'semi', flow: 0.14, yieldP: 0.18, density: 1.1, color: '#ffcf4a', translucency: 0.1, gloss: 0.5, stick: 0.75, grain: -1, voice: 'cream' }),
  mallow: FL({ name: '棉花糖状夹心', kind: 'semi', flow: 0.12, yieldP: 0.17, density: 0.5, color: '#ffe3f1', translucency: 0.05, gloss: 0.3, stick: 0.85, grain: -1, voice: 'cream' }),
  beadsfill: FL({ name: '彩色小珠', kind: 'grain', flow: 0.6, yieldP: 0.04, density: 0.9, color: '#ff9ad5', translucency: 0.3, gloss: 0.8, stick: 0.05, grain: 1, voice: 'grain' }),
  foambeads: FL({ name: '泡沫颗粒', kind: 'grain', flow: 0.55, yieldP: 0.05, density: 0.3, color: '#ffffff', translucency: 0.1, gloss: 0.2, stick: 0.05, grain: 1, voice: 'grain' }),
  crystalgrain: FL({ name: '水晶颗粒', kind: 'grain', flow: 0.6, yieldP: 0.04, density: 1.2, color: '#c9f1ff', translucency: 0.8, gloss: 1, stick: 0.05, grain: 7, voice: 'grain' }),
  sprinkles: FL({ name: '彩色糖粒', kind: 'grain', flow: 0.65, yieldP: 0.03, density: 1.1, color: '#ffd23f', translucency: 0.1, gloss: 0.6, stick: 0.1, grain: 4, voice: 'grain' }),
  microbubbles: FL({ name: '小气泡', kind: 'grain', flow: 0.7, yieldP: 0.01, density: 0.6, color: '#eaf8ff', translucency: 0.9, gloss: 1, stick: 0.2, grain: 0, voice: 'air' }),
  glitterfill: FL({ name: '亮粉', kind: 'grain', flow: 0.6, yieldP: 0.02, density: 1.0, color: '#ffe9a8', translucency: 0.6, gloss: 1, stick: 0.3, grain: 2, voice: 'syrup' }),
  starbits: FL({ name: '星星碎片', kind: 'grain', flow: 0.55, yieldP: 0.04, density: 1.0, color: '#ffd23f', translucency: 0.3, gloss: 0.9, stick: 0.1, grain: 3, voice: 'grain' }),
  gummies: FL({ name: '彩色软胶颗粒', kind: 'grain', flow: 0.4, yieldP: 0.06, density: 1.15, color: '#7ee0a5', translucency: 0.6, gloss: 0.9, stick: 0.4, grain: 6, voice: 'gel' }),
  hiddenheart: FL({ name: '隐藏小爱心', kind: 'special', flow: 0.3, yieldP: 0.05, density: 1.0, color: '#ff4f7b', translucency: 0.2, gloss: 0.8, stick: 0.3, grain: 6, voice: 'solid' }),
  hiddenanimal: FL({ name: '隐藏小动物', kind: 'special', flow: 0.3, yieldP: 0.05, density: 1.0, color: '#ffd8a8', translucency: 0.1, gloss: 0.6, stick: 0.3, grain: 9, voice: 'solid' }),
  rainbowfill: FL({ name: '多色彩虹夹心', kind: 'liquid', flow: 0.3, yieldP: 0.04, density: 1.2, color: '#ff6b9a', translucency: 0.4, gloss: 0.9, stick: 0.6, grain: -1, voice: 'jam' }),
  airpocket: FL({ name: '空气夹层', kind: 'gas', flow: 1, yieldP: 0, density: 0.01, color: '#ffffff', translucency: 0.95, gloss: 1, stick: 0, grain: -1, voice: 'air' }),
};
export const FILLING_TYPES = Object.keys(FILLINGS) as FillingType[];

/** Sliders of one filling sac (0..1). */
export interface FillingSliders {
  /** Viscosity (thicker flows slower). */ visc: number;
  /** Flow speed multiplier. */ speed: number;
  /** Fraction of the sac filled (the rest is air, so an under-filled sac is soft and compressible). */ fill: number;
  /** Pre-pressure: an over-filled sac bulges at rest. */ pressure: number;
  /** Sac wall thickness (wall stiffness and strength). */ wall: number;
  /** Burst threshold of the sac wall. */ burst: number;
  /** Opacity of the filling (0 clear .. 1 opaque around the catalogue value at 0.5). */ clarity: number;
}

export interface ResolvedFilling {
  type: FillingType; base: FillingBase;
  /** Flow conductance per unit pressure difference (1/s). */
  conduct: number;
  yieldP: number;
  /** Liquid volume fraction of the sac (rest is gas). */
  fill: number;
  /** Rest over-fill (1 = none). */
  overfill: number;
  /** Wall burst pressure (rise over rest, x core shear modulus) and wall stiffness multiplier. */
  burstP: number; wallMu: number;
  density: number; stick: number; translucency: number;
  gas: boolean;
}

export function resolveFilling(type: FillingType, s: FillingSliders): ResolvedFilling {
  const base = FILLINGS[type] ?? FILLINGS.jam;
  const visc = clamp01(s.visc), speed = clamp01(s.speed), fill = clamp01(s.fill), pres = clamp01(s.pressure), wall = clamp01(s.wall), burst = clamp01(s.burst);
  const gas = base.kind === 'gas';
  return {
    type, base,
    conduct: 9 * base.flow * pow2(1 - visc, 3) * pow2(speed, 2.4),
    yieldP: base.yieldP * pow2(visc, 2),
    fill: gas ? 0 : lerp(0.35, 1, fill),
    overfill: 1 + 0.28 * pres,
    // Burst: rise of the sac pressure over its own rest pressure, x core shear modulus. Measured (tests/fluid.test.ts,
    // foam ball): a firm finger press raises it ~0.15, the full two-sided squeeze ~0.22. So burst 0 pops at a light
    // touch, the default pops under a firm squeeze, and burst 1 with a thick wall does not pop by hand.
    burstP: lerp(0.03, 0.26, burst) * lerp(0.75, 1.3, wall),
    wallMu: lerp(1.2, 6, wall),
    density: base.density, stick: base.stick,
    translucency: Math.min(1, Math.max(0, base.translucency + (0.5 - clamp01(s.clarity)) * 0.8)),
    gas,
  };
}

/** '#rrggbb' -> 0..1 RGB as stored in recipes. Shared by physics (shell paint) and rendering. */
export function hexRGB(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}
