// Undo and redo for the graph document. An entry is the whole document before an edit. Documents are never changed in
// place, so the entries share everything an edit left alone.

const LIMIT = 100;
// Edits under the same merge key within this time are one step: the keys of one typed run, or one drag.
const MERGE_MS = 1000;

export interface EditOptions {
  // 'skip': the change is not an edit (selection, measured sizes). 'reset': a file was loaded in place of the document,
  // so the history starts over.
  track?: 'skip' | 'reset';
  // Edits with the same key within MERGE_MS of each other are one step.
  merge?: string;
}

export class UndoStack<T> {
  private past: T[] = [];
  private future: T[] = [];
  private key: string | undefined;
  private at = 0;
  // Edits made in one turn of the event loop (one handler, such as a delete that removes wires and nodes) are one step.
  private turnOpen = false;

  get canUndo(): boolean {
    return this.past.length > 0;
  }

  get canRedo(): boolean {
    return this.future.length > 0;
  }

  // Records the document as it was before an edit, once per edit and before the edit is applied.
  record(before: T, merge?: string, now = Date.now()): void {
    if (this.turnOpen) return;
    this.turnOpen = true;
    queueMicrotask(() => {
      this.turnOpen = false;
    });
    if (merge !== undefined && merge === this.key && now - this.at <= MERGE_MS) {
      this.at = now;
      return;
    }
    this.past.push(before);
    if (this.past.length > LIMIT) this.past.shift();
    this.future = [];
    this.key = merge;
    this.at = now;
  }

  // The document to go back to. `current` is what it replaces, and becomes the redo entry.
  undo(current: T): T | undefined {
    const previous = this.past.pop();
    if (previous === undefined) return undefined;
    this.future.push(current);
    this.key = undefined;
    return previous;
  }

  redo(current: T): T | undefined {
    const next = this.future.pop();
    if (next === undefined) return undefined;
    this.past.push(current);
    this.key = undefined;
    return next;
  }

  reset(): void {
    this.past = [];
    this.future = [];
    this.key = undefined;
  }
}
