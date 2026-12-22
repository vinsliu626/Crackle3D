// Undo / redo for the DIY workbench: snapshots of the whole recipe as JSON (a recipe is plain data). The UI records
// a step when a (debounced) edit is applied, so a slider drag or a brush stroke is one step.
export class History {
  private past: string[] = [];
  private future: string[] = [];
  constructor(private readonly max = 80) {}

  /** Records the state an edit started from. */
  push(prev: string): void {
    if (this.past[this.past.length - 1] === prev) return;
    this.past.push(prev);
    if (this.past.length > this.max) this.past.shift();
    this.future.length = 0;
  }

  get canUndo(): boolean { return this.past.length > 0; }
  get canRedo(): boolean { return this.future.length > 0; }

  /** Returns the state to go back to, or null. `current` is kept for redo. */
  undo(current: string): string | null {
    const s = this.past.pop();
    if (s === undefined) return null;
    this.future.push(current);
    return s;
  }

  redo(current: string): string | null {
    const s = this.future.pop();
    if (s === undefined) return null;
    this.past.push(current);
    return s;
  }

  clear(): void { this.past.length = 0; this.future.length = 0; }
}
