// The choices the DIY editors offer that are not material tables: labels, in the order they are shown. Shared by the
// panels, the tool that takes the option pictures and the test that every option has one.
import type { Bounds } from '../geometry/tetmesh';
import type { ToolName } from '../physics/protocol';
import { FILLINGS, type FillingSliders, type FillingType } from '../physics/materials';
import { DECOR_KINDS, defaultCapsule, type Capsule, type ColorMode, type DecorKind, type FaceKind, type Finish, type PaintTool, type Recipe, type ShellLayer, type StampShape } from './recipe';
import { DECOR } from './decorkinds';
import type { CoatTool, Symmetry } from './brushes';

export const FACES: [FaceKind, string][] = [['none', '无'], ['smile', '微笑'], ['cat', '猫咪'], ['sleepy', '困困'], ['wink', '眨眼'], ['blush', '腮红']];
export const PATTERNS: [string, string][] = [['none', '模具默认'], ['layers', '条纹'], ['rainbow', '彩虹'], ['grid', '格子'], ['seeds', '籽点'], ['galaxy', '星空'], ['icing', '糖霜'], ['caramel', '焦糖淋面'], ['peach', '蜜桃渐变'], ['macaron', '夹心']];
export type Particle = 'glitter' | 'stars' | 'beads' | 'bubbles' | 'chips' | 'fruit';
export const PARTICLES: [Particle & keyof Recipe['decor'], string][] = [['glitter', '亮片'], ['stars', '星星'], ['beads', '泡沫珠'], ['bubbles', '气泡'], ['chips', '碎粒'], ['fruit', '果粒']];
/** The ways to play with a finished toy, in the order of the tool strip, and what the pointer does with each. */
export const HAND_TOOLS: [ToolName, string, string][] = [
  ['finger', '手指按压', '按住越久压得越深，拖动揉搓'], ['squeeze', '双侧挤压', '按住捏捏，两只手从两侧合拢'], ['knead', '揉捏', '两只手掌前后夹住，拖动来回揉'], ['stretch', '拉伸', '捏住一点往外拖'],
  ['twist', '扭转', '按住后左右拖：上面拧，下面不动'], ['ball', '滚压', '玻璃球在表面滚动，把壳压裂'], ['cut', '切割', '从捏捏边上按住划过去，来回拉切得更深'], ['poke', '戳刺', '按住不放，针会一直扎进去'],
  ['peel', '剥离脆皮', '捏住壳往外拖，整片撕下来'], ['scrape', '刮除涂层', '按住来回刮，涂层一点点掉粉'], ['plate', '压板挤压', '按住，整块板往下压'], ['roller', '滚筒碾压', '按住前后滚，碾碎一整片'],
  ['tweezers', '镊子夹碎片', '夹起一片脆皮或掉落的碎片'], ['extrude', '挤出夹心', '两掌合拢，把里面的夹心挤出来'],
];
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

export type BenchTool = 'bowl' | 'stick' | 'palette' | 'dropper' | 'syringe' | 'bag' | 'spatula' | 'brush' | 'tweezers' | 'knife' | 'mold' | 'roller' | 'spray' | 'lamp';
/** The tools of the workbench, in the order one needs them. */
export const BENCH_TOOLS: [BenchTool, string, string][] = [
  ['mold', '模具', '选一个模具，或自己画一个'], ['knife', '切割刀', '在捏捏上划一条线，切掉一块'], ['bowl', '搅拌碗', '倒材料，调一碗内芯'], ['stick', '搅拌棒', '在碗里画圈搅拌'],
  ['dropper', '滴管', '往碗里滴颜料'], ['syringe', '注射器', '按住捏捏，把夹心打进去'], ['lamp', '固化灯', '照一照，让内芯定型'], ['brush', '刷子', '刷上一层脆壳'],
  ['spray', '喷涂', '喷一层薄薄的壳'], ['spatula', '刮刀', '把壳抹成想要的厚度'], ['roller', '滚筒', '滚出一条匀匀的壳'], ['palette', '调色盘', '调颜色，画在捏捏上'],
  ['tweezers', '镊子', '夹着装饰贴上去'], ['bag', '裱花袋', '挤一朵奶油花'],
];

export const COAT_TOOLS: [CoatTool, string, string][] = [
  ['brush', '刷子', '来回刷，刷得越多越厚'], ['spray', '喷涂', '按住喷一层薄雾，边缘柔和'], ['spatula', '刮刀', '把这里抹成设定的厚度，能抹薄也能堆厚'], ['roller', '滚筒', '一次滚出一宽条，厚度均匀'], ['wipe', '擦掉', '把这里的壳擦干净，露出里面'],
];
export const COLOR_MODES: [ColorMode, string][] = [['solid', '纯色'], ['gradient', '渐变'], ['rainbow', '彩虹'], ['marble', '大理石'], ['galaxy', '星空'], ['pearl', '珠光'], ['metal', '金属'], ['neon', '荧光']];
/** Colour modes that use the second colour. */
export const TWO_COLORS: ColorMode[] = ['gradient', 'marble', 'galaxy', 'pearl'];
/** Paint tools; a stamp is one card per shape. */
export const PAINT_CARDS: [string, PaintTool, StampShape | null, string, string][] = [
  ['brush', 'brush', null, '画笔', '实实的一笔'], ['air', 'air', null, '喷枪', '按住慢慢喷，边缘柔和'], ['splat', 'splat', null, '泼墨', '甩上去一摊，周围溅开小点'], ['drip', 'drip', null, '滴落', '从点的地方顺着表面往下流'],
  ['stamp-star', 'stamp', 'star', '星星印章', '盖一个星星'], ['stamp-heart', 'stamp', 'heart', '爱心印章', '盖一个爱心'], ['stamp-flower', 'stamp', 'flower', '小花印章', '盖一朵小花'], ['stamp-dot', 'stamp', 'dot', '圆点印章', '盖一个圆点'],
  ['erase', 'erase', null, '橡皮擦', '擦掉画上去的颜色'],
];
export const FINISHES: [Finish, string][] = [['matte', '哑光'], ['gloss', '亮面'], ['pearl', '珠光'], ['metal', '金属'], ['glow', '荧光']];
export const SYMMETRY: [Symmetry, string][] = [['none', '不对称'], ['x', '左右对称'], ['xz', '四面对称']];
export const ADORN: [DecorKind, string][] = DECOR_KINDS.map((k) => [k, DECOR[k].name]);
