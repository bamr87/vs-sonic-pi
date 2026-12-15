import * as vscode from "vscode";
import { OscMessage } from "../types/osc.js";
import { LineTracker } from "./LineTracker.js";

/** One run, ready to send: the code and the workspace name to send it under. */
export interface RunRequest {
  /**
   * The name the server knows this run by. Sonic Pi 5 echoes it back in
   * `/flash`, `/live_loop/scope` and `/run/started`, which is how those
   * messages find their way back to this document.
   */
  readonly workspace: string;
  /**
   * The code to send. Part of a document is padded with blank lines (and
   * spaces) so the server's line and column numbers are the document's.
   */
  readonly code: string;
  readonly uri: vscode.Uri;
  /** First and last document line that ran (0-based, inclusive). */
  readonly startLine: number;
  readonly endLine: number;
  /** Whether the whole document ran. */
  readonly whole: boolean;
}

/** A place in a document now: a 0-based line, after any edits since the run. */
export interface RunLocation {
  readonly uri: vscode.Uri;
  readonly line: number;
}

export type ServerErrorKind = "runtime" | "syntax";

/** An `/error` or `/syntax_error` message from the server. */
export interface ServerErrorInfo {
  readonly kind: ServerErrorKind;
  readonly jobId: number;
  readonly description: string;
  /** 1-based line within the run; 0 when the server could not tell. */
  readonly line: number;
  /** 0-based column span on that line, when the server sent one (Sonic Pi 5). */
  readonly firstColumn?: number;
  readonly lastColumn?: number;
}

/** Where an error is in a document now. */
export interface ErrorLocation extends RunLocation {
  readonly firstColumn?: number;
  readonly lastColumn?: number;
}

interface RunSnapshot {
  readonly workspace: string;
  readonly uri: vscode.Uri;
  readonly uriKey: string;
  readonly tracker: LineTracker;
  readonly whole: boolean;
  /** The run's first document line (0-based) when it was sent. */
  readonly startLine: number;
  lastUsed: number;
}

const MAX_SNAPSHOTS = 32;
const MAX_JOBS = 256;

/** The workspace name for a whole document: its path, like a file in the app. */
export function workspaceForDocument(uri: vscode.Uri): string {
  return uri.scheme === "file" ? uri.fsPath : uri.toString();
}

/** The workspace name for lines `startLine`–`endLine` (0-based) of a document. */
export function workspaceForLines(
  uri: vscode.Uri,
  startLine: number,
  endLine: number
): string {
  return `${workspaceForDocument(uri)}:${startLine + 1}-${endLine + 1}`;
}

/**
 * Pad code taken from `line`, `character` of a document so it starts at the
 * same line and column when the server evaluates it. Blank lines and leading
 * spaces change nothing in Ruby.
 */
export function padToPosition(
  code: string,
  line: number,
  character: number
): string {
  return "\n".repeat(Math.max(0, line)) + " ".repeat(Math.max(0, character)) + code;
}

/** Read an `/error` or `/syntax_error` message (Sonic Pi 4 or 5). */
export function parseServerError(msg: OscMessage): ServerErrorInfo | undefined {
  let kind: ServerErrorKind;
  let firstColumnArg: number;
  if (msg.address === "/error") {
    // [job_id, desc, backtrace, line, first_col?, last_col?, error_line?]
    kind = "runtime";
    firstColumnArg = 4;
  } else if (msg.address === "/syntax_error") {
    // [job_id, desc, error_line, line, line_s, first_col?, last_col?]
    kind = "syntax";
    firstColumnArg = 5;
  } else {
    return undefined;
  }

  const description = String(msg.args[1] ?? "");
  const lineArg = Number(msg.args[3]);
  const line =
    Number.isInteger(lineArg) && lineArg > 0
      ? lineArg
      : lineFromDescription(description);

  const first = Number(msg.args[firstColumnArg]);
  const last = Number(msg.args[firstColumnArg + 1]);
  const hasSpan =
    Number.isInteger(first) && Number.isInteger(last) && first >= 0 && last > first;

  return {
    kind,
    jobId: Number(msg.args[0] ?? 0),
    description,
    line,
    ...(hasSpan ? { firstColumn: first, lastColumn: last } : {}),
  };
}

/** "buffer <name>, line 4" in the error text, else any "line 4", else 0. */
function lineFromDescription(description: string): number {
  const match =
    description.match(/,\s*line\s+(\d+)/i) ?? description.match(/line\s+(\d+)/i);
  return match ? Number(match[1]) : 0;
}

/**
 * Knows every run this window sent to Sonic Pi: which document (and which
 * lines of it) each server workspace name stands for, how those lines have
 * moved since, and which jobs are running. Run commands record a run here
 * before sending it; editor effects, diagnostics and the status bar read
 * from it.
 */
export class RunRegistry implements vscode.Disposable {
  private readonly _snapshots = new Map<string, RunSnapshot>();
  private readonly _jobs = new Map<number, string>();
  private readonly _active = new Set<number>();
  private _last: RunSnapshot | undefined;
  private _clock = 0;
  private readonly _disposables: vscode.Disposable[] = [];

  private readonly _onDidStartRun = new vscode.EventEmitter<RunRequest>();
  /** Fires when code is about to be sent to the server. */
  readonly onDidStartRun = this._onDidStartRun.event;

  private readonly _onDidChangeActiveRuns = new vscode.EventEmitter<number>();
  /** Fires with the number of running jobs whenever it changes. */
  readonly onDidChangeActiveRuns = this._onDidChangeActiveRuns.event;

  constructor() {
    this._disposables.push(
      vscode.workspace.onDidChangeTextDocument((e) => this._onEdit(e))
    );
  }

  /** How many runs the server reports as still going (Sonic Pi 5). */
  get activeRuns(): number {
    return this._active.size;
  }

  /**
   * Record a run of `range` of `document` (all of it when no range is
   * given) and return what to send, or undefined when there is no code.
   */
  begin(
    document: vscode.TextDocument,
    range?: vscode.Range
  ): RunRequest | undefined {
    const whole = range === undefined;
    const text = whole ? document.getText() : document.getText(range);
    if (!text.trim()) return undefined;

    const uri = document.uri;
    let startLine = 0;
    let endLine = Math.max(0, document.lineCount - 1);
    let code = text;
    let workspace = workspaceForDocument(uri);
    if (range) {
      startLine = range.start.line;
      endLine = range.end.line;
      // Lines selected by dragging end at column 0 of the next line.
      if (range.end.character === 0 && endLine > startLine) endLine--;
      code = padToPosition(text, range.start.line, range.start.character);
      workspace = workspaceForLines(uri, startLine, endLine);
    }

    const uriKey = uri.toString();
    if (whole) {
      // A whole-document run redefines everything in it, so earlier runs of
      // parts of it no longer say where anything is.
      for (const [name, snap] of this._snapshots) {
        if (snap.uriKey === uriKey && !snap.whole) this._snapshots.delete(name);
      }
    }
    const snapshot: RunSnapshot = {
      workspace,
      uri,
      uriKey,
      tracker: new LineTracker(document.lineCount),
      whole,
      startLine,
      lastUsed: ++this._clock,
    };
    this._snapshots.delete(workspace);
    this._snapshots.set(workspace, snapshot);
    this._last = snapshot;
    this._evict();

    const request: RunRequest = { workspace, code, uri, startLine, endLine, whole };
    this._onDidStartRun.fire(request);
    return request;
  }

  /**
   * Where line `line` (1-based, as the server counts) of the run sent as
   * `workspace` is now, or undefined for a workspace this window did not
   * send or a line deleted since.
   */
  resolve(workspace: string, line: number): RunLocation | undefined {
    const snapshot = this._snapshots.get(workspace);
    if (!snapshot) return undefined;
    const current = snapshot.tracker.map(line - 1);
    if (current === undefined) return undefined;
    snapshot.lastUsed = ++this._clock;
    return { uri: snapshot.uri, line: current };
  }

  /**
   * Where the code sent as `workspace` starts now, or undefined for a
   * workspace this window did not send.
   */
  resolveStart(workspace: string): RunLocation | undefined {
    const snapshot = this._snapshots.get(workspace);
    if (!snapshot) return undefined;
    return this.resolve(workspace, snapshot.startLine + 1) ?? { uri: snapshot.uri, line: 0 };
  }

  /**
   * Where a server error is now. The job's own run when Sonic Pi said which
   * workspace started it, else the last run; failing both, the active
   * Sonic Pi editor, as before runs were tracked.
   */
  locateError(error: ServerErrorInfo): ErrorLocation | undefined {
    const workspace = this._jobs.get(error.jobId);
    const snapshot =
      (workspace !== undefined ? this._snapshots.get(workspace) : undefined) ??
      this._last;
    const columns =
      error.firstColumn !== undefined
        ? { firstColumn: error.firstColumn, lastColumn: error.lastColumn }
        : {};

    if (snapshot) {
      const mapped = error.line > 0 ? snapshot.tracker.map(error.line - 1) : undefined;
      if (mapped !== undefined) {
        return { uri: snapshot.uri, line: mapped, ...columns };
      }
      // Unknown, or deleted since the run: keep the server's number.
      return { uri: snapshot.uri, line: Math.max(0, error.line - 1), ...columns };
    }

    const editor = vscode.window.activeTextEditor;
    if (editor?.document.languageId !== "sonicpi") return undefined;
    return { uri: editor.document.uri, line: Math.max(0, error.line - 1), ...columns };
  }

  /** Follow `/run/started`, `/run/ended` and `/runs/all-completed`. */
  handleMessage(msg: OscMessage): void {
    switch (msg.address) {
      case "/run/started": {
        const jobId = Number(msg.args[0]);
        if (!Number.isFinite(jobId)) return;
        this._jobs.delete(jobId);
        this._jobs.set(jobId, String(msg.args[1] ?? ""));
        if (this._jobs.size > MAX_JOBS) {
          const oldest = this._jobs.keys().next().value;
          if (oldest !== undefined) this._jobs.delete(oldest);
        }
        this._setActive(() => this._active.add(jobId));
        break;
      }
      case "/run/ended":
        this._setActive(() => this._active.delete(Number(msg.args[0])));
        break;
      case "/runs/all-completed":
        this._setActive(() => this._active.clear());
        break;
    }
  }

  /** Forget running jobs, e.g. when the connection to the server is lost. */
  resetRuns(): void {
    this._setActive(() => this._active.clear());
  }

  private _setActive(change: () => void): void {
    const before = this._active.size;
    change();
    if (this._active.size !== before) {
      this._onDidChangeActiveRuns.fire(this._active.size);
    }
  }

  private _onEdit(e: vscode.TextDocumentChangeEvent): void {
    if (e.contentChanges.length === 0) return;
    const key = e.document.uri.toString();
    const changes = e.contentChanges.map((c) => ({
      startLine: c.range.start.line,
      startCharacter: c.range.start.character,
      endLine: c.range.end.line,
      endCharacter: c.range.end.character,
      text: c.text,
    }));
    for (const snapshot of this._snapshots.values()) {
      if (snapshot.uriKey === key) snapshot.tracker.apply(changes);
    }
  }

  private _evict(): void {
    while (this._snapshots.size > MAX_SNAPSHOTS) {
      let oldest: RunSnapshot | undefined;
      for (const snap of this._snapshots.values()) {
        if (snap !== this._last && (!oldest || snap.lastUsed < oldest.lastUsed)) {
          oldest = snap;
        }
      }
      if (!oldest) return;
      this._snapshots.delete(oldest.workspace);
    }
  }

  dispose(): void {
    for (const d of this._disposables) d.dispose();
    this._disposables.length = 0;
    this._onDidStartRun.dispose();
    this._onDidChangeActiveRuns.dispose();
  }
}
