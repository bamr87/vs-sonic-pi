/**
 * One text change, in the coordinates of the document before the change
 * event (0-based lines and characters), as VS Code reports it in
 * `TextDocumentChangeEvent.contentChanges`.
 */
export interface LineChange {
  readonly startLine: number;
  readonly startCharacter: number;
  readonly endLine: number;
  readonly endCharacter: number;
  readonly text: string;
}

/**
 * Follows the lines of a document from the moment code was run through every
 * later edit, so a line number the server reports for that run (a `/flash`,
 * a `live_loop` scope, an error) still lands on the right line after the
 * user has typed above it. The Sonic Pi app does the same with its
 * `snapshotRunLines`.
 */
export class LineTracker {
  /** Run-time line → current line; -1 once the line has been deleted. */
  private readonly _map: Int32Array;

  constructor(lineCount: number) {
    this._map = new Int32Array(Math.max(0, lineCount));
    for (let i = 0; i < this._map.length; i++) this._map[i] = i;
  }

  /** How many lines the document had when the code ran. */
  get lineCount(): number {
    return this._map.length;
  }

  /** The current line of a run-time line, or undefined if it was deleted. */
  map(line: number): number | undefined {
    if (!Number.isInteger(line) || line < 0 || line >= this._map.length) {
      return undefined;
    }
    const current = this._map[line];
    return current < 0 ? undefined : current;
  }

  /**
   * Apply the changes of one change event. They do not overlap and all use
   * the document's coordinates from before the event, so applying them from
   * the bottom of the document up keeps each one's coordinates valid.
   */
  apply(changes: readonly LineChange[]): void {
    const ordered = [...changes].sort(
      (a, b) =>
        b.startLine - a.startLine || b.startCharacter - a.startCharacter
    );
    for (const change of ordered) this._applyOne(change);
  }

  private _applyOne(change: LineChange): void {
    const sl = change.startLine;
    const el = change.endLine;
    const inserted = countNewlines(change.text);
    // Typing within one line moves no line.
    if (sl === el && inserted === 0) return;

    const delta = inserted - (el - sl);
    const map = this._map;
    for (let i = 0; i < map.length; i++) {
      const cur = map[i];
      if (cur < sl) continue; // also skips deleted lines (-1)
      if (cur > el) {
        map[i] = cur + delta;
      } else if (sl === el) {
        // Lines inserted inside one line: its text after the insertion point
        // ends up `inserted` lines further down. From column 0 that is the
        // whole line, so it moves; otherwise its start stays put.
        map[i] = change.startCharacter === 0 ? sl + inserted : sl;
      } else if (cur === sl) {
        // A multi-line range from column 0 swallows the whole first line.
        map[i] = change.startCharacter === 0 ? -1 : sl;
      } else if (cur < el) {
        map[i] = -1;
      } else {
        // cur === el: what is left of the range's last line follows the
        // inserted text.
        map[i] = sl + inserted;
      }
    }
  }
}

function countNewlines(text: string): number {
  let n = 0;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) n++;
  }
  return n;
}
