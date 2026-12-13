import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { __test, window, Range, Uri } from "../__mocks__/vscode";
import { RunRegistry } from "../../src/commands/RunRegistry";
import {
  RunEffects,
  LINE_FLASH_MS,
  RUN_FLASH_MS,
  SCOPE_STEP_MS,
  errorSummary,
  sparkline,
} from "../../src/ui/RunEffects";
import type { EffectsConfig } from "../../src/types/sonicpi";
import { changeEvent, fakeDocument, fakeEditor } from "./fakeDocument";

const SONG = [
  "use_bpm 120", // 0
  "", // 1
  "live_loop :beat do", // 2
  "  sample :bd_haus", // 3
  "  sleep 1", // 4
  "end", // 5
].join("\n");

const DEFAULTS: EffectsConfig = {
  runFlash: true,
  flashCode: true,
  flashGutter: false,
  liveLoops: true,
  errorHighlight: true,
  reduceMotion: false,
};

describe("sparkline", () => {
  it("draws taller blocks for more sounds per step", () => {
    expect(sparkline([0, 1, 2, 3, 4, 9])).toBe("▁▂▄▆██");
  });
});

describe("errorSummary", () => {
  it("keeps the headline of a Sonic Pi 5 runtime error", () => {
    expect(
      errorSummary(
        "Runtime Error Unknown synth :prophett\n\nbuffer /a.spi, line 4\nArgumentError"
      )
    ).toBe("Unknown synth :prophett");
  });

  it("shows what Ruby said for a syntax error", () => {
    expect(
      errorSummary(
        "Syntax Error Sonic Pi couldn't read your code\n\nbuffer /a.spi, line 6\nSyntaxError: unexpected end-of-input"
      )
    ).toBe("SyntaxError: unexpected end-of-input");
  });

  it("decodes HTML entities and shortens long messages", () => {
    expect(errorSummary("Runtime Error a &lt;b&gt;")).toBe("a <b>");
    expect(errorSummary("x".repeat(400))).toHaveLength(158);
  });
});

describe("RunEffects", () => {
  const created: Array<{ key: string; options: any }> = [];
  const originalCreate = window.createTextEditorDecorationType;
  let settings: EffectsConfig;
  let runs: RunRegistry;
  let effects: RunEffects;
  let doc: ReturnType<typeof fakeDocument>;
  let editor: ReturnType<typeof fakeEditor>;

  const lineFlash = () => editor.of(created, (o) => o.rangeBehavior !== undefined);
  const gutter = () => editor.of(created, (o) => o.gutterIconPath !== undefined);
  const runFlash = () =>
    editor.of(created, (o) => o.backgroundColor?.id === "sonicpi.runFlashBackground");
  const loops = () =>
    editor.of(created, (o) => o.after?.color?.id === "sonicpi.liveLoopForeground");
  const runtimeErrors = () =>
    editor.of(created, (o) => o.backgroundColor?.id === "sonicpi.runtimeErrorBackground");
  const syntaxErrors = () =>
    editor.of(created, (o) => o.backgroundColor?.id === "sonicpi.syntaxErrorBackground");

  beforeEach(() => {
    vi.useFakeTimers();
    __test.reset();
    created.length = 0;
    (window as any).createTextEditorDecorationType = (options: any) => {
      const type = originalCreate(options);
      created.push(type);
      return type;
    };
    settings = { ...DEFAULTS };
    runs = new RunRegistry();
    effects = new RunEffects(runs, () => settings, Uri.file("/ext") as any);
    doc = fakeDocument("/music/song.spi", SONG);
    editor = fakeEditor(doc);
    __test.visibleTextEditors = [editor];
    __test.textDocuments = [doc];
  });

  afterEach(() => {
    effects.dispose();
    runs.dispose();
    (window as any).createTextEditorDecorationType = originalCreate;
    vi.useRealTimers();
  });

  const flash = (line: number, workspace = "/music/song.spi") =>
    effects.handleMessage({ address: "/flash", args: [1, workspace, line] });

  it("lights up the code that ran, then lets it go", () => {
    runs.begin(doc as any);
    vi.advanceTimersByTime(20);
    expect(runFlash()).toEqual([new Range(0, 0, 5, 0)]);
    vi.advanceTimersByTime(RUN_FLASH_MS);
    expect(runFlash()).toEqual([]);
  });

  it("lights up only the part that ran", () => {
    runs.begin(doc as any, new Range(2, 0, 5, 3) as any);
    vi.advanceTimersByTime(20);
    expect(runFlash()).toEqual([new Range(2, 0, 5, 0)]);
  });

  it("lights a line from its first character as it plays", () => {
    runs.begin(doc as any);
    flash(4);
    vi.advanceTimersByTime(20);
    expect(lineFlash()).toEqual([new Range(3, 2, 3, 17)]);
    expect(gutter()).toEqual([]);
    vi.advanceTimersByTime(LINE_FLASH_MS);
    expect(lineFlash()).toEqual([]);
  });

  it("keeps a line lit while it keeps playing", () => {
    runs.begin(doc as any);
    flash(4);
    vi.advanceTimersByTime(100);
    flash(4);
    vi.advanceTimersByTime(100);
    expect(lineFlash()).toHaveLength(1);
    vi.advanceTimersByTime(LINE_FLASH_MS);
    expect(lineFlash()).toEqual([]);
  });

  it("shows a gutter dot when asked to, and nothing for code it did not send", () => {
    settings.flashGutter = true;
    runs.begin(doc as any);
    flash(4);
    flash(4, "workspace_zero");
    vi.advanceTimersByTime(20);
    expect(gutter()).toEqual([new Range(3, 0, 3, 0)]);
  });

  it("follows edits made after the run", () => {
    runs.begin(doc as any);
    doc.setText(`# drums\n${SONG}`);
    __test.onDidChangeTextDocument.fire(changeEvent(doc, 0, 0, 0, 0, "# drums\n"));
    flash(4);
    vi.advanceTimersByTime(20);
    expect(lineFlash()).toEqual([new Range(4, 2, 4, 17)]);
  });

  it("moves a line that is still lit when lines are typed above it", () => {
    runs.begin(doc as any);
    flash(4);
    vi.advanceTimersByTime(20);
    doc.setText(`# drums\n${SONG}`);
    __test.onDidChangeTextDocument.fire(changeEvent(doc, 0, 0, 0, 0, "# drums\n"));
    vi.advanceTimersByTime(20);
    expect(lineFlash()).toEqual([new Range(4, 2, 4, 17)]);
  });

  it("does not flash when the user asks for less motion", () => {
    settings.reduceMotion = true;
    runs.begin(doc as any);
    flash(4);
    vi.advanceTimersByTime(20);
    expect(runFlash()).toEqual([]);
    expect(lineFlash()).toEqual([]);
  });

  it("marks a running live_loop with a trace of its activity", () => {
    runs.begin(doc as any);
    effects.handleMessage({ address: "/live_loop/scope", args: [1, "beat", "/music/song.spi", 3, 10] });
    vi.advanceTimersByTime(20);
    expect(loops()).toHaveLength(1);
    expect(loops()[0].range).toEqual(new Range(2, 18, 2, 18));
    expect(loops()[0].renderOptions.after.contentText).toBe("● ▁▁▁▁▁▁▁▁");

    flash(3);
    flash(4);
    vi.advanceTimersByTime(20);
    expect(loops()[0].renderOptions.after.contentText).toBe("● ▁▁▁▁▁▁▁▄");
    vi.advanceTimersByTime(SCOPE_STEP_MS);
    expect(loops()[0].renderOptions.after.contentText).toBe("● ▁▁▁▁▁▁▄▁");

    effects.handleMessage({ address: "/live_loop/scope-ended", args: [1, "beat"] });
    vi.advanceTimersByTime(20);
    expect(loops()).toEqual([]);
  });

  it("drops live_loop markers when the connection goes", () => {
    runs.begin(doc as any);
    effects.handleMessage({ address: "/live_loop/scope", args: [1, "beat", "/music/song.spi", 3, 10] });
    effects.reset();
    vi.advanceTimersByTime(20);
    expect(loops()).toEqual([]);
  });

  it("highlights error lines with the message until the next run or edit", () => {
    runs.begin(doc as any);
    effects.handleMessage({
      address: "/error",
      args: [1, "Runtime Error Unknown sample :bd_hause\n\nbuffer /music/song.spi, line 4\n", "", 4, 2, 8, ""],
    });
    effects.handleMessage({
      address: "/syntax_error",
      args: [1, "Syntax Error Sonic Pi couldn't read your code\n\nbuffer /music/song.spi, line 6\nSyntaxError: x", "end", 6, "6", -1, -1],
    });
    vi.advanceTimersByTime(20);
    expect(runtimeErrors()).toHaveLength(1);
    expect(runtimeErrors()[0].range).toEqual(new Range(3, 0, 3, 17));
    expect(runtimeErrors()[0].renderOptions.after.contentText).toBe("⚠ Unknown sample :bd_hause");
    expect(syntaxErrors()[0].renderOptions.after.contentText).toBe("⚠ SyntaxError: x");

    __test.onDidChangeTextDocument.fire(changeEvent(doc, 3, 2, 3, 2, "x"));
    vi.advanceTimersByTime(20);
    expect(runtimeErrors()).toEqual([]);
    expect(syntaxErrors()).toEqual([]);
  });

  it("hides what the settings turn off", () => {
    settings.flashCode = false;
    settings.errorHighlight = false;
    runs.begin(doc as any);
    flash(4);
    effects.handleMessage({ address: "/error", args: [1, "Runtime Error x", "", 4] });
    vi.advanceTimersByTime(20);
    expect(lineFlash()).toEqual([]);
    expect(runtimeErrors()).toEqual([]);
  });
});
