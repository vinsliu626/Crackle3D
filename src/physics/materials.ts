// Material catalogue and the single place where recipe sliders become physical parameters.
// Every slider listed in the DIY panel flows through resolveMaterial(), so it changes the solver and the sound.

export type FillerType = 'foam' | 'silicone' | 'jelly' | 'clay' | 'gel' | 'beads' | 'bubble' | 'cream' | 'clear';
export type ShellType = 'sugar' | 'wax' | 'glaze' | 'caramel';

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
  /** Visual: translucency 0..1, roughness, sheen, clearcoat. */
  translucency: number; roughness: number; sheen: number; clearcoat: number;
  /** Sound family. */
  voice: 'foam' | 'silicone' | 'jelly' | 'clay' | 'gel' | 'beads' | 'bubble' | 'cream' | 'clear';
}

export const FILLERS: Record<FillerType, FillerBase> = {
  foam: { name: '慢回弹海绵', mu: 1600, bulk: 1.2, damping: 5.5, creep: 4, relax: 0.88, recover: 0.3, plastic: 0, yieldStrain: 9, friction: 0.55, stick: 0.12, density: 0.55, translucency: 0.05, roughness: 0.82, sheen: 0.6, clearcoat: 0, voice: 'foam' },
  silicone: { name: '硅胶', mu: 3000, bulk: 12, damping: 1.6, creep: 0.05, relax: 0.05, recover: 6, plastic: 0, yieldStrain: 9, friction: 0.7, stick: 0.18, density: 1.1, translucency: 0.35, roughness: 0.38, sheen: 0, clearcoat: 0.6, voice: 'silicone' },
  jelly: { name: '果冻', mu: 1100, bulk: 30, damping: 0.7, creep: 0.08, relax: 0.08, recover: 4, plastic: 0, yieldStrain: 9, friction: 0.35, stick: 0.3, density: 1.0, translucency: 0.8, roughness: 0.12, sheen: 0, clearcoat: 1, voice: 'jelly' },
  clay: { name: '软泥', mu: 1250, bulk: 14, damping: 7, creep: 1.6, relax: 0.8, recover: 0.08, plastic: 0.9, yieldStrain: 0.12, friction: 0.85, stick: 0.45, density: 1.3, translucency: 0.02, roughness: 0.7, sheen: 0.2, clearcoat: 0, voice: 'clay' },
  gel: { name: '黏稠凝胶', mu: 900, bulk: 25, damping: 6, creep: 1.2, relax: 0.65, recover: 0.7, plastic: 0.25, yieldStrain: 0.3, friction: 0.95, stick: 0.85, density: 1.15, translucency: 0.55, roughness: 0.2, sheen: 0, clearcoat: 0.8, voice: 'gel' },
  beads: { name: '泡沫颗粒', mu: 2200, bulk: 2.5, damping: 4.5, creep: 0.8, relax: 0.3, recover: 1.6, plastic: 0.05, yieldStrain: 0.5, friction: 0.75, stick: 0.1, density: 0.45, translucency: 0.25, roughness: 0.6, sheen: 0.3, clearcoat: 0.2, voice: 'beads' },
  bubble: { name: '气泡填充', mu: 1400, bulk: 3, damping: 3.2, creep: 0.5, relax: 0.28, recover: 1.4, plastic: 0, yieldStrain: 9, friction: 0.5, stick: 0.25, density: 0.75, translucency: 0.6, roughness: 0.18, sheen: 0, clearcoat: 0.8, voice: 'bubble' },
  cream: { name: '奶油', mu: 700, bulk: 10, damping: 6.5, creep: 1.8, relax: 0.72, recover: 0.3, plastic: 0.55, yieldStrain: 0.18, friction: 0.6, stick: 0.55, density: 0.9, translucency: 0.08, roughness: 0.55, sheen: 0.8, clearcoat: 0.1, voice: 'cream' },
  clear: { name: '透明流动胶', mu: 560, bulk: 40, damping: 2.4, creep: 2.2, relax: 0.8, recover: 0.6, plastic: 0.35, yieldStrain: 0.22, friction: 0.45, stick: 0.65, density: 1.05, translucency: 0.95, roughness: 0.05, sheen: 0, clearcoat: 1, voice: 'clear' },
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
  defaultBrittle: number; defaultTough: number;
  voice: 'sugar' | 'wax' | 'glaze' | 'caramel';
}

export const SHELLS: Record<ShellType, ShellBase> = {
  sugar: { name: '糖壳', E: 5.5e5, strain: 0.012, compression: 0.33, roughness: 0.22, clearcoat: 1, translucency: 0.3, defaultBrittle: 0.75, defaultTough: 0.3, voice: 'sugar' },
  wax: { name: '薄蜡', E: 2.2e5, strain: 0.03, compression: 0.45, roughness: 0.55, clearcoat: 0.25, translucency: 0.45, defaultBrittle: 0.3, defaultTough: 0.65, voice: 'wax' },
  glaze: { name: '干燥涂层', E: 3.2e5, strain: 0.009, compression: 0.4, roughness: 0.85, clearcoat: 0, translucency: 0.05, defaultBrittle: 0.85, defaultTough: 0.15, voice: 'glaze' },
  caramel: { name: '焦糖', E: 8e5, strain: 0.011, compression: 0.3, roughness: 0.12, clearcoat: 1, translucency: 0.55, defaultBrittle: 0.7, defaultTough: 0.45, voice: 'caramel' },
};

/** Normalized sliders stored in a recipe (all 0..1). */
export interface FillerSliders { soft: number; elastic: number; viscous: number; rebound: number; density: number }
export interface ShellSliders { hardness: number; thickness: number; brittle: number; tough: number; adhesion: number }

export interface ResolvedFiller {
  type: FillerType;
  mu: number; lambda: number; gamma: number;
  damping: number; creep: number; relax: number; recover: number; plastic: number; yieldStrain: number;
  friction: number; stick: number; density: number;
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

export function resolveFiller(type: FillerType, s: FillerSliders, particles = 0): ResolvedFiller {
  const base = FILLERS[type] ?? FILLERS.foam;
  const soft = clamp01(s.soft), elastic = clamp01(s.elastic), viscous = clamp01(s.viscous), rebound = clamp01(s.rebound), density = clamp01(s.density);
  // Packed beads stiffen the composite a little (Einstein-like filler reinforcement, capped).
  const reinforce = 1 + 0.35 * clamp01(particles);
  const mu = base.mu * Math.pow(2, lerp(1.25, -1.6, soft)) * reinforce;
  const lambda = mu * base.bulk;
  return {
    type, base, mu, lambda, gamma: 1 + mu / lambda,
    damping: base.damping * lerp(1.7, 0.45, elastic) * lerp(0.75, 1.6, viscous),
    creep: base.creep * lerp(0.5, 1.9, viscous) * lerp(1.3, 0.6, elastic),
    relax: Math.min(0.92, base.relax * lerp(0.6, 1.35, viscous)),
    recover: base.recover * Math.pow(3, lerp(-1.2, 1.2, rebound)) * lerp(0.7, 1.3, elastic),
    plastic: base.plastic * lerp(1.6, 0.25, elastic),
    yieldStrain: base.yieldStrain,
    friction: Math.min(1, base.friction * lerp(0.7, 1.35, viscous)),
    stick: Math.min(1, base.stick * lerp(0.4, 1.6, viscous)),
    density: base.density * lerp(0.6, 1.6, density),
  };
}

export function resolveShell(type: ShellType, s: ShellSliders): ResolvedShell {
  const base = SHELLS[type] ?? SHELLS.sugar;
  const hard = clamp01(s.hardness), thick = clamp01(s.thickness), brittle = clamp01(s.brittle), tough = clamp01(s.tough), adh = clamp01(s.adhesion);
  return {
    type, base,
    thickness: 0.016 + 0.05 * thick,
    E: base.E * Math.pow(2.4, lerp(-1.2, 1.2, hard)),
    critStrain: SHELL_STRAIN_CALIBRATION * base.strain * lerp(0.65, 1.7, tough) * lerp(1.3, 0.75, brittle) * lerp(1.15, 0.85, hard),
    compression: base.compression,
    damageRate: lerp(3, 40, brittle) / lerp(0.7, 2.2, tough),
    snapRatio: lerp(1.15, 2.1, tough) * lerp(1.25, 0.9, brittle),
    yieldRate: Math.max(0, 0.45 - brittle) * 1.6,
    adhesion: lerp(0.15, 1, adh),
    friction: 0.25 + 0.6 * base.roughness,
  };
}
