// The choices the DIY editors offer that are not material tables: labels, in the order they are shown. Shared by the
// panels, the tool that takes the option pictures and the test that every option has one.
import type { Bounds } from '../geometry/tetmesh';
import { FILLINGS, type FillingSliders, type FillingType } from '../physics/materials';
import { defaultCapsule, type Capsule, type FaceKind, type Recipe, type ShellLayer } from './recipe';

export const FACES: [FaceKind, string][] = [['none', '无'], ['smile', '微笑'], ['cat', '猫咪'], ['sleepy', '困困'], ['wink', '眨眼'], ['blush', '腮红']];
export const PATTERNS: [string, string][] = [['none', '模具默认'], ['layers', '条纹'], ['rainbow', '彩虹'], ['grid', '格子'], ['seeds', '籽点'], ['galaxy', '星空'], ['icing', '糖霜'], ['caramel', '焦糖淋面'], ['peach', '蜜桃渐变'], ['macaron', '夹心']];
export type Particle = 'glitter' | 'stars' | 'beads' | 'bubbles' | 'chips' | 'fruit';
export const PARTICLES: [Particle & keyof Recipe['decor'], string][] = [['glitter', '亮片'], ['stars', '星星'], ['beads', '泡沫珠'], ['bubbles', '气泡'], ['chips', '碎粒'], ['fruit', '果粒']];
export const COVERAGE: [ShellLayer['coverage'], string][] = [['full', '整体浸裹'], ['top', '只裹上半'], ['bottom', '只裹下半'], ['painted', '笔刷涂抹']];

/** One-tap starting points; every value can be changed afterwards. */
export const QUICK_FILLINGS: [string, (B: Bounds) => Capsule[]][] = [
  ['草莓爆浆', (B) => [make(B, 'jam', { fill: 0.95, pressure: 0.5, burst: 0.3 })]],
  ['蜂蜜流心', (B) => [make(B, 'honey', { fill: 0.95, visc: 0.4, burst: 0.35 })]],
  ['双层流心', (B) => [{ ...make(B, 'creamfill', { fill: 0.95, visc: 0.3, pressure: 0.5, burst: 0.3 }), inner: { type: 'chocosauce', color: FILLINGS.chocosauce.color, ratio: 0.62 } }]],
  ['彩珠炸弹', (B) => [make(B, 'beadsfill', { fill: 1, pressure: 0.6, burst: 0.25 })]],
  ['隐藏爱心', (B) => [make(B, 'hiddenheart', { fill: 1, pressure: 0.4, burst: 0.3 })]],
  ['两个小囊', (B) => {
    const dx = (B.max[0] - B.min[0]) * 0.2;
    return [{ ...make(B, 'jam', { burst: 0.3 }, 0.62), x: -dx }, { ...make(B, 'blueberry', { burst: 0.3 }, 0.62), x: dx }];
  }],
];

/** The middle of the toy. */
export function center(B: Bounds): [number, number, number] { return [(B.min[0] + B.max[0]) / 2, (B.min[1] + B.max[1]) / 2, (B.min[2] + B.max[2]) / 2]; }
/** A sac that fits the toy: half of its smallest half-extent. */
function fitRadius(B: Bounds): number { return Math.max(0.2, Math.min(B.max[0] - B.min[0], B.max[1] - B.min[1], B.max[2] - B.min[2]) * 0.3); }
/** A new sac of this filling in the middle of the toy. */
export function make(B: Bounds, type: FillingType, s: Partial<FillingSliders> = {}, k = 1): Capsule {
  const [x, y, z] = center(B), c = defaultCapsule(type, x, y, z, fitRadius(B) * k);
  Object.assign(c.sliders, s);
  return c;
}
