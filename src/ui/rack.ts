// The tool rack of the workbench: every tool as a picture. Taking one opens the step it belongs to with it in hand.
import { h } from './dom';
import { picture } from './pictures';
import { BENCH_TOOLS, type BenchTool } from '../game/choices';

export function rack(on: BenchTool | null, pick: (id: BenchTool) => void): HTMLElement[] {
  return BENCH_TOOLS.map(([id, name, tip]) => h('button', { class: 'tool' + (id === on ? ' on' : ''), 'aria-pressed': String(id === on), title: tip, onclick: () => pick(id) }, picture('bench', id), h('span', null, name)));
}
