import { describe, it, expect, beforeEach } from "vitest";
import { __test, Range, Uri } from "../__mocks__/vscode";
import {
  RunRegistry,
  padToPosition,
  parseServerError,
  workspaceForDocument,
  workspaceForLines,
} from "../../src/commands/RunRegistry";
import { changeEvent, fakeDocument } from "./fakeDocument";

const SONG = [
  "use_bpm 120", // 0
  "", // 1
  "live_loop :beat do", // 2
  "  sample :bd_haus", // 3
  "  sleep 1", // 4
  "end", // 5
].join("\n");

describe("workspace names", () => {
  it("names a whole file by its path and part of it by its lines", () => {
    const uri = Uri.file("/music/song.spi") as any;
    expect(workspaceForDocument(uri)).toBe("/music/song.spi");
    expect(workspaceForLines(uri, 2, 5)).toBe("/music/song.spi:3-6");
  });

  it("names an unsaved document by its URI", () => {
    expect(workspaceForDocument(Uri.parse("untitled:Untitled-1") as any)).toBe(
      "untitled:Untitled-1"
    );
  });

  it("pads code so it starts at its line and column", () => {
    expect(padToPosition("play 60", 2, 4)).toBe("\n\n    play 60");
  });
});

describe("parseServerError", () => {
  it("reads a Sonic Pi 5 runtime error with its column span", () => {
    const error = parseServerError({
      address: "/error",
      args: [7, "Runtime Error boom\n\nbuffer /a.spi, line 4\n", "trace", 4, 2, 9, "  plya 60"],
    });
    expect(error).toEqual({
      kind: "runtime",
      jobId: 7,
      description: "Runtime Error boom\n\nbuffer /a.spi, line 4\n",
      line: 4,
      firstColumn: 2,
      lastColumn: 9,
    });
  });

  it("reads a Sonic Pi 5 syntax error", () => {
    const error = parseServerError({
      address: "/syntax_error",
      args: [3, "Syntax Error …", "end end", 6, "6", 0, 3],
    });
    expect(error).toMatchObject({ kind: "syntax", jobId: 3, line: 6, firstColumn: 0, lastColumn: 3 });
  });

  it("reads a Sonic Pi 4 error and takes the line from the text when needed", () => {
    const error = parseServerError({
      address: "/error",
      args: [1, "Runtime Error: [buffer 0, line 12] - NameError", "trace", -1],
    });
    expect(error).toMatchObject({ kind: "runtime", line: 12 });
    expect(error?.firstColumn).toBeUndefined();
  });

  it("ignores other messages", () => {
    expect(parseServerError({ address: "/flash", args: [] })).toBeUndefined();
  });
});

describe("RunRegistry", () => {
  let runs: RunRegistry;

  beforeEach(() => {
    __test.reset();
    runs = new RunRegistry();
  });

  it("sends a whole document unpadded under its path", () => {
    const doc = fakeDocument("/music/song.spi", SONG);
    const run = runs.begin(doc as any);
    expect(run).toMatchObject({
      workspace: "/music/song.spi",
      code: SONG,
      startLine: 0,
      endLine: 5,
      whole: true,
    });
  });

  it("sends part of a document padded to its place, under its lines", () => {
    const doc = fakeDocument("/music/song.spi", SONG);
    const run = runs.begin(doc as any, new Range(2, 0, 5, 3) as any);
    expect(run?.workspace).toBe("/music/song.spi:3-6");
    expect(run?.code).toBe("\n\nlive_loop :beat do\n  sample :bd_haus\n  sleep 1\nend");
  });

  it("does not count the line a drag-selection ends at column 0 of", () => {
    const doc = fakeDocument("/music/song.spi", SONG);
    const run = runs.begin(doc as any, new Range(3, 0, 5, 0) as any);
    expect(run).toMatchObject({ startLine: 3, endLine: 4, workspace: "/music/song.spi:4-5" });
  });

  it("sends nothing for blank code", () => {
    const doc = fakeDocument("/music/song.spi", SONG);
    expect(runs.begin(doc as any, new Range(1, 0, 1, 0) as any)).toBeUndefined();
  });

  it("tells listeners a run is starting", () => {
    const doc = fakeDocument("/music/song.spi", SONG);
    const seen: string[] = [];
    runs.onDidStartRun((r) => seen.push(r.workspace));
    runs.begin(doc as any);
    expect(seen).toEqual(["/music/song.spi"]);
  });

  it("resolves the server's 1-based lines to document lines", () => {
    const doc = fakeDocument("/music/song.spi", SONG);
    runs.begin(doc as any);
    expect(runs.resolve("/music/song.spi", 4)).toEqual({ uri: doc.uri, line: 3 });
    expect(runs.resolve("/elsewhere.spi", 4)).toBeUndefined();
    expect(runs.resolve("/music/song.spi", 0)).toBeUndefined();
  });

  it("follows lines through edits made after the run", () => {
    const doc = fakeDocument("/music/song.spi", SONG);
    runs.begin(doc as any);
    // Two lines typed at the top while the loop plays.
    __test.onDidChangeTextDocument.fire(changeEvent(doc, 0, 11, 0, 11, "\n\n"));
    expect(runs.resolve("/music/song.spi", 4)?.line).toBe(5);
    // The sample line is deleted.
    __test.onDidChangeTextDocument.fire(changeEvent(doc, 5, 0, 6, 0, ""));
    expect(runs.resolve("/music/song.spi", 4)).toBeUndefined();
  });

  it("leaves other documents' runs alone when one is edited", () => {
    const a = fakeDocument("/a.spi", SONG);
    const b = fakeDocument("/b.spi", SONG);
    runs.begin(a as any);
    runs.begin(b as any);
    __test.onDidChangeTextDocument.fire(changeEvent(a, 0, 0, 0, 0, "\n"));
    expect(runs.resolve("/a.spi", 3)?.line).toBe(3);
    expect(runs.resolve("/b.spi", 3)?.line).toBe(2);
  });

  it("drops runs of parts of a document when all of it runs again", () => {
    const doc = fakeDocument("/music/song.spi", SONG);
    runs.begin(doc as any, new Range(2, 0, 5, 3) as any);
    expect(runs.resolve("/music/song.spi:3-6", 3)).toBeDefined();
    runs.begin(doc as any);
    expect(runs.resolve("/music/song.spi:3-6", 3)).toBeUndefined();
  });

  it("puts an error on the document of the job that raised it", () => {
    const a = fakeDocument("/a.spi", SONG);
    const b = fakeDocument("/b.spi", SONG);
    runs.begin(a as any);
    runs.handleMessage({ address: "/run/started", args: [1, "/a.spi"] });
    runs.begin(b as any);
    runs.handleMessage({ address: "/run/started", args: [2, "/b.spi"] });

    const location = runs.locateError({ kind: "runtime", jobId: 1, description: "", line: 4, firstColumn: 2, lastColumn: 8 });
    expect(location).toEqual({ uri: a.uri, line: 3, firstColumn: 2, lastColumn: 8 });
  });

  it("falls back to the last run for a job it does not know (Sonic Pi 4)", () => {
    const doc = fakeDocument("/a.spi", SONG);
    runs.begin(doc as any);
    expect(runs.locateError({ kind: "syntax", jobId: 99, description: "", line: 6 })).toEqual({
      uri: doc.uri,
      line: 5,
    });
  });

  it("falls back to the active Sonic Pi editor when nothing ran here", () => {
    const doc = fakeDocument("/a.spi", SONG);
    __test.activeTextEditor = { document: doc };
    expect(runs.locateError({ kind: "runtime", jobId: 1, description: "", line: 2 })).toEqual({
      uri: doc.uri,
      line: 1,
    });
    __test.activeTextEditor = { document: fakeDocument("/a.txt", "", "plaintext") };
    expect(runs.locateError({ kind: "runtime", jobId: 1, description: "", line: 2 })).toBeUndefined();
  });

  it("counts running jobs from the server's run messages", () => {
    const counts: number[] = [];
    runs.onDidChangeActiveRuns((n) => counts.push(n));
    runs.handleMessage({ address: "/run/started", args: [1, "/a.spi"] });
    runs.handleMessage({ address: "/run/started", args: [2, "/a.spi"] });
    runs.handleMessage({ address: "/run/ended", args: [1] });
    expect(runs.activeRuns).toBe(1);
    runs.handleMessage({ address: "/runs/all-completed", args: [] });
    runs.handleMessage({ address: "/runs/all-completed", args: [] });
    expect(counts).toEqual([1, 2, 1, 0]);
    runs.handleMessage({ address: "/run/started", args: [3, "/a.spi"] });
    runs.resetRuns();
    expect(runs.activeRuns).toBe(0);
  });
});
