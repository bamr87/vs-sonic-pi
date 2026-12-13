import * as vscode from "vscode";
import { OscMessage } from "../types/osc.js";
import { EffectsConfig } from "../types/sonicpi.js";
import {
  RunRegistry,
  RunRequest,
  ServerErrorKind,
  parseServerError,
} from "../commands/RunRegistry.js";
import { findLiveLoops, LiveLoopBlock } from "../language/LiveLoopLens.js";

/** How long the code that was run stays lit (the app's highlight on Run). */
export const RUN_FLASH_MS = 500;
/** How long a line stays lit when it plays (the app's kFlashHoldMs). */
export const LINE_FLASH_MS = 150;
/** One step of a live_loop's activity trace. */
export const SCOPE_STEP_MS = 125;
/** How many steps the trace shows (one second). */
export const SCOPE_STEPS = 8;

const SPARK = ["▁", "▂", "▄", "▆", "█"];

/** A row of block characters, one per step, taller for more sounds. */
export function sparkline(steps: readonly number[]): string {
  return steps
    .map((n) => SPARK[Math.max(0, Math.min(SPARK.length - 1, n))])
    .join("");
}

/**
 * The one-line message shown at the end of an error line: the headline of
 * the server's error text, without the "Runtime Error"/"Syntax Error" tag
 * or the "buffer …, line N" location the editor already shows.
 */
export function errorSummary(description: string): string {
  const lines = decodeEntities(description)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !/^buffer\s/i.test(l));
  const head = (lines[0] ?? "")
    .replace(/^(Runtime|Syntax)\s+Error:?\s*/i, "")
    .trim();
  const detail = lines[1];
  let text = head;
  if (!text) text = detail ?? "Error";
  else if (detail && /couldn't read your code/i.test(head)) text = detail;
  return text.length > 160 ? `${text.slice(0, 157)}…` : text;
}

function decodeEntities(text: string): string {
  return text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");
}

interface ErrorMark {
  readonly line: number;
  readonly kind: ServerErrorKind;
  readonly message: string;
}

/** Something lit for a while, at a line of a run as the server counts it. */
interface Lit {
  readonly workspace: string;
  /** 1-based line of the run. */
  readonly line: number;
  until: number;
}

interface DocEffects {
  readonly uri: vscode.Uri;
  runFlash?: { workspace: string; startLine: number; endLine: number; until: number };
  /**
   * Lit lines, keyed by run line. They are mapped to document lines when
   * drawn, so a flash still lit while the user types lands where it should.
   */
  readonly flashes: Map<string, Lit>;
  errors: ErrorMark[];
}

interface LiveLoop {
  readonly name: string;
  workspace: string;
  /** The header line as the server sent it (1-based, at run time). */
  line: number;
  /** Sounds per step, oldest first; the last step is filling now. */
  readonly steps: number[];
}

/**
 * The Sonic Pi app's run effects, in the editor. When code runs, the code
 * that ran lights up; on Sonic Pi 5 each line lights up as it plays, each
 * running `live_loop` header carries a live marker with a one-second
 * activity trace (where the app pins a mini oscilloscope), and an error
 * line is washed pink (runtime) or blue (syntax) with the message at its
 * end. Line numbers from the server are mapped through the run registry,
 * so the effects follow edits made while the music plays.
 */
export class RunEffects implements vscode.Disposable {
  private readonly _docs = new Map<string, DocEffects>();
  private readonly _loops = new Map<string, LiveLoop>();
  private readonly _blocks = new Map<string, { version: number; blocks: LiveLoopBlock[] }>();
  private readonly _disposables: vscode.Disposable[] = [];

  private readonly _runFlashType: vscode.TextEditorDecorationType;
  private readonly _lineFlashType: vscode.TextEditorDecorationType;
  private readonly _gutterType: vscode.TextEditorDecorationType;
  private readonly _loopType: vscode.TextEditorDecorationType;
  private readonly _runtimeErrorType: vscode.TextEditorDecorationType;
  private readonly _syntaxErrorType: vscode.TextEditorDecorationType;

  private _dirty = new Set<string>();
  private _renderTimer: ReturnType<typeof setTimeout> | undefined;
  private _expiryTimer: ReturnType<typeof setTimeout> | undefined;
  private _expiryAt = Infinity;
  private _scopeTimer: ReturnType<typeof setInterval> | undefined;

  constructor(
    private readonly _runs: RunRegistry,
    private readonly _settings: () => EffectsConfig,
    extensionUri: vscode.Uri
  ) {
    const color = (id: string) => new vscode.ThemeColor(id);
    this._runFlashType = vscode.window.createTextEditorDecorationType({
      isWholeLine: true,
      backgroundColor: color("sonicpi.runFlashBackground"),
    });
    this._lineFlashType = vscode.window.createTextEditorDecorationType({
      backgroundColor: color("sonicpi.lineFlashBackground"),
      rangeBehavior: vscode.DecorationRangeBehavior.ClosedClosed,
    });
    this._gutterType = vscode.window.createTextEditorDecorationType({
      gutterIconPath: vscode.Uri.joinPath(extensionUri, "media", "effects", "flash-dot.svg"),
      gutterIconSize: "contain",
    });
    this._loopType = vscode.window.createTextEditorDecorationType({
      after: {
        color: color("sonicpi.liveLoopForeground"),
        margin: "0 0 0 1.5em",
      },
    });
    this._runtimeErrorType = vscode.window.createTextEditorDecorationType({
      isWholeLine: true,
      backgroundColor: color("sonicpi.runtimeErrorBackground"),
      overviewRulerColor: color("sonicpi.runtimeErrorForeground"),
      overviewRulerLane: vscode.OverviewRulerLane.Right,
      after: {
        color: color("sonicpi.runtimeErrorForeground"),
        margin: "0 0 0 2em",
        fontStyle: "italic",
      },
    });
    this._syntaxErrorType = vscode.window.createTextEditorDecorationType({
      isWholeLine: true,
      backgroundColor: color("sonicpi.syntaxErrorBackground"),
      overviewRulerColor: color("sonicpi.syntaxErrorForeground"),
      overviewRulerLane: vscode.OverviewRulerLane.Right,
      after: {
        color: color("sonicpi.syntaxErrorForeground"),
        margin: "0 0 0 2em",
        fontStyle: "italic",
      },
    });

    this._disposables.push(
      this._runFlashType,
      this._lineFlashType,
      this._gutterType,
      this._loopType,
      this._runtimeErrorType,
      this._syntaxErrorType,
      _runs.onDidStartRun((run) => this._onRun(run)),
      vscode.window.onDidChangeVisibleTextEditors(() => this._scheduleRender()),
      vscode.workspace.onDidChangeTextDocument((e) => {
        if (e.contentChanges.length === 0) return;
        const key = e.document.uri.toString();
        const doc = this._docs.get(key);
        // Errors go when the code is edited, as their diagnostics do.
        if (doc && doc.errors.length > 0) doc.errors = [];
        this._scheduleRender(key);
      }),
      vscode.workspace.onDidCloseTextDocument((d) => {
        const key = d.uri.toString();
        this._docs.delete(key);
        this._blocks.delete(key);
      })
    );
  }

  /** React to a server message: `/flash`, live_loop scopes and errors. */
  handleMessage(msg: OscMessage): void {
    switch (msg.address) {
      case "/flash":
        this._onFlash(String(msg.args[1] ?? ""), Number(msg.args[2]));
        break;
      case "/live_loop/scope":
        this._onLoopScope(
          String(msg.args[1] ?? ""),
          String(msg.args[2] ?? ""),
          Number(msg.args[3])
        );
        break;
      case "/live_loop/scope-ended":
        this._onLoopEnded(String(msg.args[1] ?? ""));
        break;
      case "/error":
      case "/syntax_error":
        this._onError(msg);
        break;
    }
  }

  /** Settings changed: draw again with the new ones. */
  refresh(): void {
    if (this._settings().reduceMotion) {
      for (const doc of this._docs.values()) {
        doc.flashes.clear();
        doc.runFlash = undefined;
      }
    }
    this._scheduleRender();
  }

  /** The connection is gone: nothing is playing any more. */
  reset(): void {
    this._loops.clear();
    for (const doc of this._docs.values()) {
      doc.flashes.clear();
      doc.runFlash = undefined;
    }
    this._stopScope();
    this._scheduleRender();
  }

  private _onRun(run: RunRequest): void {
    // A new run starts with a clean slate, as the app clears its markers.
    for (const doc of this._docs.values()) doc.errors = [];
    const settings = this._settings();
    if (settings.runFlash && !settings.reduceMotion) {
      const until = Date.now() + RUN_FLASH_MS;
      this._doc(run.uri).runFlash = {
        workspace: run.workspace,
        startLine: run.startLine,
        endLine: run.endLine,
        until,
      };
      this._scheduleExpiry(until);
    }
    this._scheduleRender();
  }

  private _onFlash(workspace: string, line: number): void {
    const settings = this._settings();
    const location = this._runs.resolve(workspace, line);
    if (!location) return;
    const key = location.uri.toString();

    if ((settings.flashCode || settings.flashGutter) && !settings.reduceMotion) {
      const until = Date.now() + LINE_FLASH_MS;
      // A line that plays again before its flash ends stays lit for longer
      // instead of flashing twice, like the app's per-line generation.
      this._doc(location.uri).flashes.set(`${line}\n${workspace}`, {
        workspace,
        line,
        until,
      });
      this._scheduleExpiry(until);
      this._scheduleRender(key);
    }

    if (settings.liveLoops) {
      const loop = this._loopAt(key, location.line);
      if (loop) {
        loop.steps[loop.steps.length - 1]++;
        this._startScope();
        this._scheduleRender(key);
      }
    }
  }

  private _onLoopScope(name: string, workspace: string, line: number): void {
    if (!name || !this._runs.resolve(workspace, line)) return;
    const existing = this._loops.get(name);
    if (existing) {
      existing.workspace = workspace;
      existing.line = line;
    } else {
      this._loops.set(name, {
        name,
        workspace,
        line,
        steps: new Array<number>(SCOPE_STEPS).fill(0),
      });
    }
    this._scheduleRender();
  }

  private _onLoopEnded(name: string): void {
    if (this._loops.delete(name)) this._scheduleRender();
    if (this._loops.size === 0) this._stopScope();
  }

  private _onError(msg: OscMessage): void {
    const error = parseServerError(msg);
    if (!error) return;
    const location = this._runs.locateError(error);
    if (!location) return;
    const doc = this._doc(location.uri);
    doc.errors = [
      ...doc.errors.filter((e) => e.line !== location.line),
      { line: location.line, kind: error.kind, message: errorSummary(error.description) },
    ];
    this._scheduleRender(location.uri.toString());
  }

  /** The running live_loop whose block holds `line` of a document. */
  private _loopAt(key: string, line: number): LiveLoop | undefined {
    if (this._loops.size === 0) return undefined;
    const document = vscode.workspace.textDocuments.find(
      (d) => d.uri.toString() === key
    );
    if (!document) return undefined;
    const blocks = this._blocksOf(document);
    for (const loop of this._loops.values()) {
      const header = this._runs.resolve(loop.workspace, loop.line);
      if (!header || header.uri.toString() !== key) continue;
      const block = blocks.find((b) => b.startLine === header.line);
      if (block && line >= block.startLine && line <= block.endLine) return loop;
    }
    return undefined;
  }

  private _blocksOf(document: vscode.TextDocument): LiveLoopBlock[] {
    const key = document.uri.toString();
    const cached = this._blocks.get(key);
    if (cached && cached.version === document.version) return cached.blocks;
    const blocks = findLiveLoops(document.getText());
    this._blocks.set(key, { version: document.version, blocks });
    return blocks;
  }

  private _doc(uri: vscode.Uri): DocEffects {
    const key = uri.toString();
    let doc = this._docs.get(key);
    if (!doc) {
      doc = { uri, flashes: new Map(), errors: [] };
      this._docs.set(key, doc);
    }
    return doc;
  }

  // --- timers -------------------------------------------------------------

  /** Draw soon; many flashes arriving together become one redraw. */
  private _scheduleRender(key?: string): void {
    this._dirty.add(key ?? "*");
    if (this._renderTimer) return;
    this._renderTimer = setTimeout(() => {
      this._renderTimer = undefined;
      const dirty = this._dirty;
      this._dirty = new Set();
      this._render(dirty.has("*") ? undefined : dirty);
    }, 16);
  }

  /** Wake up when the earliest flash ends, to take it down. */
  private _scheduleExpiry(until: number): void {
    if (until >= this._expiryAt && this._expiryTimer) return;
    if (this._expiryTimer) clearTimeout(this._expiryTimer);
    this._expiryAt = until;
    this._expiryTimer = setTimeout(() => this._expire(), Math.max(0, until - Date.now()) + 1);
  }

  private _expire(): void {
    this._expiryTimer = undefined;
    this._expiryAt = Infinity;
    const now = Date.now();
    let next = Infinity;
    for (const [key, doc] of this._docs) {
      let changed = false;
      for (const [id, lit] of doc.flashes) {
        if (lit.until <= now) {
          doc.flashes.delete(id);
          changed = true;
        } else {
          next = Math.min(next, lit.until);
        }
      }
      if (doc.runFlash) {
        if (doc.runFlash.until <= now) {
          doc.runFlash = undefined;
          changed = true;
        } else {
          next = Math.min(next, doc.runFlash.until);
        }
      }
      if (changed) this._scheduleRender(key);
    }
    if (next !== Infinity) this._scheduleExpiry(next);
  }

  private _startScope(): void {
    if (this._scopeTimer || this._settings().reduceMotion) return;
    this._scopeTimer = setInterval(() => this._stepScope(), SCOPE_STEP_MS);
  }

  private _stepScope(): void {
    let busy = false;
    for (const loop of this._loops.values()) {
      loop.steps.shift();
      loop.steps.push(0);
      if (loop.steps.some((n) => n > 0)) busy = true;
    }
    this._scheduleRender();
    // Quiet for a whole trace: stop until the next sound.
    if (!busy) this._stopScope();
  }

  private _stopScope(): void {
    if (this._scopeTimer) clearInterval(this._scopeTimer);
    this._scopeTimer = undefined;
  }

  // --- drawing ------------------------------------------------------------

  private _render(keys?: Set<string>): void {
    const settings = this._settings();
    const now = Date.now();
    for (const editor of vscode.window.visibleTextEditors) {
      const key = editor.document.uri.toString();
      if (keys && !keys.has(key)) continue;
      this._renderEditor(editor, this._docs.get(key), settings, now);
    }
  }

  private _renderEditor(
    editor: vscode.TextEditor,
    doc: DocEffects | undefined,
    settings: EffectsConfig,
    now: number
  ): void {
    const document = editor.document;
    const lastLine = document.lineCount - 1;

    const runFlash: vscode.Range[] = [];
    const flash = doc?.runFlash;
    if (flash && flash.until > now && settings.runFlash && !settings.reduceMotion) {
      const at = (line: number) =>
        Math.min(this._runs.resolve(flash.workspace, line + 1)?.line ?? line, lastLine);
      runFlash.push(new vscode.Range(at(flash.startLine), 0, at(flash.endLine), 0));
    }
    editor.setDecorations(this._runFlashType, runFlash);

    const washes: vscode.Range[] = [];
    const dots: vscode.Range[] = [];
    if (doc && !settings.reduceMotion) {
      for (const lit of doc.flashes.values()) {
        if (lit.until <= now) continue;
        const line = this._runs.resolve(lit.workspace, lit.line)?.line;
        if (line === undefined || line > lastLine) continue;
        const text = document.lineAt(line);
        if (text.isEmptyOrWhitespace) continue;
        washes.push(
          new vscode.Range(line, text.firstNonWhitespaceCharacterIndex, line, text.text.length)
        );
        dots.push(new vscode.Range(line, 0, line, 0));
      }
    }
    editor.setDecorations(this._lineFlashType, settings.flashCode ? washes : []);
    editor.setDecorations(this._gutterType, settings.flashGutter ? dots : []);

    editor.setDecorations(
      this._loopType,
      settings.liveLoops ? this._loopMarkers(document, settings) : []
    );

    const runtime: vscode.DecorationOptions[] = [];
    const syntax: vscode.DecorationOptions[] = [];
    if (doc && settings.errorHighlight) {
      for (const error of doc.errors) {
        if (error.line > lastLine) continue;
        const end = document.lineAt(error.line).text.length;
        const option: vscode.DecorationOptions = {
          range: new vscode.Range(error.line, 0, error.line, end),
          hoverMessage: error.message,
          renderOptions: { after: { contentText: `⚠ ${error.message}` } },
        };
        (error.kind === "syntax" ? syntax : runtime).push(option);
      }
    }
    editor.setDecorations(this._runtimeErrorType, runtime);
    editor.setDecorations(this._syntaxErrorType, syntax);
  }

  private _loopMarkers(
    document: vscode.TextDocument,
    settings: EffectsConfig
  ): vscode.DecorationOptions[] {
    const key = document.uri.toString();
    const markers: vscode.DecorationOptions[] = [];
    for (const loop of this._loops.values()) {
      const header = this._runs.resolve(loop.workspace, loop.line);
      if (!header || header.uri.toString() !== key) continue;
      if (header.line >= document.lineCount) continue;
      const end = document.lineAt(header.line).text.length;
      const trace = settings.reduceMotion ? "live" : sparkline(loop.steps);
      markers.push({
        range: new vscode.Range(header.line, end, header.line, end),
        hoverMessage: `live_loop :${loop.name} is running`,
        renderOptions: { after: { contentText: `● ${trace}` } },
      });
    }
    return markers;
  }

  dispose(): void {
    if (this._renderTimer) clearTimeout(this._renderTimer);
    if (this._expiryTimer) clearTimeout(this._expiryTimer);
    this._stopScope();
    for (const d of this._disposables) d.dispose();
    this._disposables.length = 0;
  }
}
