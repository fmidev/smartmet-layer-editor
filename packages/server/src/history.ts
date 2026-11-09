// Undo/redo history of the API's own edits: in memory, per server process. It only holds bytes and
// hashes; checking and applying an entry is write.ts's job.
import { randomBytes } from "node:crypto";
import type { HistoryDto, HistoryEntryDto, RelPath } from "./dto.js";

export const MAX_HISTORY = 200;

/**
 * One file of an entry. `before` undefined: the entry created the file (undo removes it); `after`
 * undefined: the entry removed the file (undo creates it again).
 */
export interface HistoryFile {
  file: RelPath;
  before: Uint8Array | undefined;
  after: Uint8Array | undefined;
  /** "" when the file did not exist */
  beforeHash: string;
  afterHash: string;
  /** the mode a file the entry created gets when redo creates it again */
  mode: number;
}

export interface HistoryEntry {
  id: string;
  label: string;
  files: HistoryFile[];
}

const dto = (e: HistoryEntry): HistoryEntryDto => ({ id: e.id, label: e.label, files: e.files.map((f) => f.file) });

export class History {
  private undoStack: HistoryEntry[] = [];
  private redoStack: HistoryEntry[] = [];

  constructor(private readonly cap = MAX_HISTORY) {}

  static newId(): string {
    return randomBytes(9).toString("base64url");
  }

  /** A new edit: becomes the next undo; clears the redo stack; drops the oldest beyond the cap. */
  push(e: HistoryEntry): void {
    this.undoStack.push(e);
    if (this.undoStack.length > this.cap) this.undoStack.splice(0, this.undoStack.length - this.cap);
    this.redoStack = [];
  }

  nextUndo(): HistoryEntry | undefined {
    return this.undoStack.at(-1);
  }

  nextRedo(): HistoryEntry | undefined {
    return this.redoStack.at(-1);
  }

  /** The next undo entry has been undone. */
  undone(): void {
    const e = this.undoStack.pop();
    if (e !== undefined) this.redoStack.push(e);
  }

  /** The next redo entry has been redone. */
  redone(): void {
    const e = this.redoStack.pop();
    if (e !== undefined) this.undoStack.push(e);
  }

  /** Forgets every entry (e.g. the branch changed: the entries describe files of another branch). */
  clear(): void {
    this.undoStack = [];
    this.redoStack = [];
  }

  /** Whether there is anything to undo or redo. */
  empty(): boolean {
    return this.undoStack.length === 0 && this.redoStack.length === 0;
  }

  dto(): HistoryDto {
    return { undo: this.undoStack.map(dto).reverse(), redo: this.redoStack.map(dto).reverse() };
  }
}
