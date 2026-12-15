import { describe, it, expect } from "vitest";
import { LineTracker, LineChange } from "../../src/commands/LineTracker";

const change = (
  startLine: number,
  startCharacter: number,
  endLine: number,
  endCharacter: number,
  text: string
): LineChange => ({ startLine, startCharacter, endLine, endCharacter, text });

const all = (t: LineTracker) =>
  Array.from({ length: t.lineCount }, (_, i) => t.map(i));

describe("LineTracker", () => {
  it("maps every line to itself before any edit", () => {
    expect(all(new LineTracker(4))).toEqual([0, 1, 2, 3]);
  });

  it("ignores typing within a line", () => {
    const t = new LineTracker(3);
    t.apply([change(1, 2, 1, 2, "play 60")]);
    expect(all(t)).toEqual([0, 1, 2]);
  });

  it("moves lines down when lines are inserted above them", () => {
    const t = new LineTracker(4);
    // Enter at the end of line 0, twice.
    t.apply([change(0, 9, 0, 9, "\n\n")]);
    expect(all(t)).toEqual([0, 3, 4, 5]);
  });

  it("moves a line down when lines are inserted at its start", () => {
    const t = new LineTracker(3);
    t.apply([change(1, 0, 1, 0, "use_bpm 90\n")]);
    expect(all(t)).toEqual([0, 2, 3]);
  });

  it("marks whole deleted lines as gone and pulls the rest up", () => {
    const t = new LineTracker(5);
    // Delete lines 1 and 2 (Ctrl+Shift+K twice): (1,0)-(3,0).
    t.apply([change(1, 0, 3, 0, "")]);
    expect(all(t)).toEqual([0, undefined, undefined, 1, 2]);
  });

  it("joins a line into the previous one when its line break is deleted", () => {
    const t = new LineTracker(3);
    // Backspace at the start of line 1.
    t.apply([change(0, 5, 1, 0, "")]);
    expect(all(t)).toEqual([0, 0, 1]);
  });

  it("applies several changes of one event from the bottom up", () => {
    const t = new LineTracker(6);
    // Multi-cursor Enter at the end of lines 1 and 3, in document order.
    t.apply([change(1, 4, 1, 4, "\n"), change(3, 4, 3, 4, "\n")]);
    expect(all(t)).toEqual([0, 1, 3, 4, 6, 7]);
  });

  it("keeps deleted lines deleted through later edits", () => {
    const t = new LineTracker(3);
    t.apply([change(1, 0, 2, 0, "")]);
    t.apply([change(0, 0, 0, 0, "\n")]);
    expect(all(t)).toEqual([1, undefined, 2]);
  });

  it("returns undefined for lines outside the run", () => {
    const t = new LineTracker(2);
    expect(t.map(-1)).toBeUndefined();
    expect(t.map(2)).toBeUndefined();
    expect(t.map(0.5)).toBeUndefined();
  });
});
