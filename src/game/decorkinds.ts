// The 16 decorations that can be stuck on a toy: what they are called, how big they are, how they behave once they come
// off, and what they sound like when they land. Shared by the editor, the physics and the view.
import type { DecorKind } from './recipe';

/** What a decoration sounds like when it lands. */
export type DecorVoice = 'glass' | 'candy' | 'felt' | 'cream' | 'crumb';
export interface DecorDef {
  name: string;
  /** Size at scale 1 (half of its longest side), and half its thickness, in body units. */
  size: number; half: number;
  /** Weight relative to the others, bounce and slip on the table. */
  mass: number; bounce: number; friction: number;
  voice: DecorVoice;
  color: string;
  /** Placed in pairs (left and right) unless asked otherwise. */
  pair?: boolean;
}
export const DECOR: Record<DecorKind, DecorDef> = {
  star: { name: '星星', size: 0.13, half: 0.032, mass: 0.5, bounce: 0.35, friction: 0.5, voice: 'candy', color: '#ffd34f' },
  heart: { name: '爱心', size: 0.13, half: 0.036, mass: 0.5, bounce: 0.35, friction: 0.5, voice: 'candy', color: '#ff5f86' },
  flower: { name: '小花', size: 0.14, half: 0.03, mass: 0.35, bounce: 0.12, friction: 0.8, voice: 'felt', color: '#ff9ec4' },
  bow: { name: '蝴蝶结', size: 0.19, half: 0.055, mass: 0.45, bounce: 0.08, friction: 0.9, voice: 'felt', color: '#ff7f9b' },
  fruit: { name: '水果切片', size: 0.17, half: 0.03, mass: 0.7, bounce: 0.1, friction: 0.8, voice: 'cream', color: '#ffa53d' },
  sprinkle: { name: '彩色糖粒', size: 0.06, half: 0.016, mass: 0.08, bounce: 0.4, friction: 0.35, voice: 'candy', color: '#7fd4ff' },
  pearl: { name: '珍珠', size: 0.055, half: 0.055, mass: 0.35, bounce: 0.55, friction: 0.2, voice: 'glass', color: '#fff4ea' },
  bead: { name: '小珠子', size: 0.05, half: 0.05, mass: 0.2, bounce: 0.5, friction: 0.25, voice: 'glass', color: '#8fd0ff' },
  crystal: { name: '水晶', size: 0.18, half: 0.06, mass: 0.7, bounce: 0.3, friction: 0.4, voice: 'glass', color: '#9f7dff' },
  glitter: { name: '亮粉', size: 0.028, half: 0.004, mass: 0.01, bounce: 0.1, friction: 0.9, voice: 'crumb', color: '#ffe9a8' },
  eyes: { name: '可爱眼睛', size: 0.085, half: 0.045, mass: 0.35, bounce: 0.4, friction: 0.4, voice: 'glass', color: '#ffffff', pair: true },
  smile: { name: '表情', size: 0.15, half: 0.02, mass: 0.25, bounce: 0.1, friction: 0.8, voice: 'felt', color: '#ffffff' },
  ears: { name: '动物耳朵', size: 0.22, half: 0.07, mass: 0.9, bounce: 0.06, friction: 0.9, voice: 'felt', color: '#ffb8a0', pair: true },
  wings: { name: '小翅膀', size: 0.26, half: 0.04, mass: 0.5, bounce: 0.06, friction: 0.9, voice: 'felt', color: '#ffffff', pair: true },
  cream: { name: '奶油装饰', size: 0.15, half: 0.1, mass: 0.8, bounce: 0.02, friction: 1, voice: 'cream', color: '#fffaf0' },
  chip: { name: '巧克力碎片', size: 0.08, half: 0.018, mass: 0.2, bounce: 0.25, friction: 0.6, voice: 'candy', color: '#5c3220' },
};
