import { randomBytes } from "crypto";
import * as vscode from "vscode";
import { RunLocation, RunRegistry } from "../commands/RunRegistry.js";
import { OscMessage } from "../types/osc.js";
import { DebugOff, RunInfo, ThreadInfo, VisualsModel, runLabel } from "./VisualsModel.js";

export type VisualsTab = "timeline" | "process" | "pianoRoll";
export const VISUALS_TABS: readonly VisualsTab[] = ["timeline", "process", "pianoRoll"];

export interface VisualsSettings {
  readonly reduceMotion: boolean;
}

/** A thread as the panel gets it: where its code is now, if known. */
export interface ThreadView extends ThreadInfo {
  where?: string;
  canReveal: boolean;
}

/** A run as the panel gets it: where its logging-off line is now, if known. */
export interface RunView extends Omit<RunInfo, "debugOff"> {
  debugOff?: DebugOff & { where?: string; canReveal: boolean };
}

/** How often new events are sent to a visible panel. */
const FLUSH_MS = 100;

/**
 * The "Sonic Pi Visuals" view in the bottom panel: a timeline of threads,
 * the runs and threads that are going (process), and a piano roll. The
 * model records what plays whether or not the view is open; the view gets
 * a snapshot when it opens and batches of new events while it is visible.
 */
export class VisualsView implements vscode.WebviewViewProvider, vscode.Disposable {
  static readonly viewId = "sonicpi.visuals";

  private _view: vscode.WebviewView | undefined;
  private _ready = false;
  private _connected = false;
  private _pendingTab: VisualsTab | undefined;
  private _timer: ReturnType<typeof setTimeout> | undefined;
  private _viewDisposables: vscode.Disposable[] = [];
  private readonly _disposables: vscode.Disposable[] = [];

  constructor(
    private readonly _model: VisualsModel,
    private readonly _runs: RunRegistry,
    private readonly _extensionUri: vscode.Uri,
    private readonly _settings: () => VisualsSettings
  ) {
    this._disposables.push(
      _runs.onDidStartRun((run) => _model.runCode(run.workspace, run.code))
    );
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this._disposeView();
    this._view = view;
    this._ready = false;
    const root = vscode.Uri.joinPath(this._extensionUri, "media", "visuals");
    view.webview.options = { enableScripts: true, localResourceRoots: [root] };
    view.webview.html = this.html(view.webview);
    this._viewDisposables.push(
      view.webview.onDidReceiveMessage((m: unknown) => this._onMessage(m)),
      view.onDidChangeVisibility(() => {
        if (view.visible) this._sendSnapshot();
      }),
      view.onDidDispose(() => {
        if (this._view === view) {
          this._view = undefined;
          this._ready = false;
        }
      })
    );
  }

  /** Feed a server message to the model, and on to the panel if it is showing. */
  handleMessage(msg: OscMessage): void {
    this._model.handleMessage(msg);
    this._schedule();
  }

  /** Reveal the panel, on `tab` when given. */
  async show(tab?: VisualsTab): Promise<void> {
    if (tab && !VISUALS_TABS.includes(tab)) tab = undefined;
    await vscode.commands.executeCommand(`${VisualsView.viewId}.focus`);
    if (!tab) return;
    if (this._ready && this._view) {
      void this._view.webview.postMessage({ type: "tab", tab });
    } else {
      this._pendingTab = tab;
    }
  }

  /** Settings changed (Reduce Motion). */
  refresh(): void {
    this._post({ type: "config", ...this._config() });
  }

  /** Connection state changed; nothing plays once disconnected. */
  setConnected(connected: boolean): void {
    this._connected = connected;
    if (!connected) this._model.stopAll();
    this.refresh();
    this._schedule();
  }

  html(webview: vscode.Webview): string {
    const root = vscode.Uri.joinPath(this._extensionUri, "media", "visuals");
    const script = webview.asWebviewUri(vscode.Uri.joinPath(root, "visuals.js"));
    const style = webview.asWebviewUri(vscode.Uri.joinPath(root, "visuals.css"));
    const nonce = makeNonce();
    const csp = [
      "default-src 'none'",
      `style-src ${webview.cspSource}`,
      `script-src 'nonce-${nonce}' ${webview.cspSource}`,
      `font-src ${webview.cspSource}`,
    ].join("; ");
    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="${csp}">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <link rel="stylesheet" href="${style}">
  <title>Sonic Pi Visuals</title>
</head>
<body>
  <header class="bar">
    <div class="tabs" role="tablist" aria-label="Visuals">
      <button role="tab" id="tab-timeline" aria-controls="panel-timeline" aria-selected="true" data-tab="timeline">Timeline</button>
      <button role="tab" id="tab-process" aria-controls="panel-process" aria-selected="false" tabindex="-1" data-tab="process">Process</button>
      <button role="tab" id="tab-pianoRoll" aria-controls="panel-pianoRoll" aria-selected="false" tabindex="-1" data-tab="pianoRoll">Piano roll</button>
    </div>
    <div class="tools">
      <span id="status" class="status" aria-live="polite"></span>
      <label class="window">Show <select id="window" aria-label="Time shown">
        <option value="5000">5 s</option>
        <option value="10000" selected>10 s</option>
        <option value="20000">20 s</option>
        <option value="30000">30 s</option>
        <option value="60000">60 s</option>
      </select></label>
      <button id="pause" class="tool" aria-pressed="false" title="Freeze the view; what plays is still recorded">Pause</button>
      <button id="clear" class="tool" title="Forget everything shown">Clear</button>
    </div>
  </header>
  <main>
    <section id="panel-timeline" role="tabpanel" aria-labelledby="tab-timeline">
      <canvas id="timeline" role="img" aria-label="Timeline"></canvas>
    </section>
    <section id="panel-process" role="tabpanel" aria-labelledby="tab-process" hidden>
      <div id="process" class="process"></div>
    </section>
    <section id="panel-pianoRoll" role="tabpanel" aria-labelledby="tab-pianoRoll" hidden>
      <canvas id="piano" role="img" aria-label="Piano roll"></canvas>
    </section>
    <div id="empty" class="empty" hidden></div>
    <div id="tip" class="tip" role="tooltip" hidden></div>
  </main>
  <script type="module" nonce="${nonce}" src="${script}"></script>
</body>
</html>`;
  }

  dispose(): void {
    if (this._timer) clearTimeout(this._timer);
    this._timer = undefined;
    this._disposeView();
    this._view = undefined;
    for (const d of this._disposables) d.dispose();
    this._disposables.length = 0;
  }

  private _onMessage(raw: unknown): void {
    if (!raw || typeof raw !== "object") return;
    const msg = raw as { type?: unknown; thread?: unknown; job?: unknown };
    switch (msg.type) {
      case "ready":
        this._ready = true;
        this.refresh();
        this._sendSnapshot();
        if (this._pendingTab) {
          this._post({ type: "tab", tab: this._pendingTab });
          this._pendingTab = undefined;
        }
        break;
      case "reveal":
        if (typeof msg.thread === "string") void this.reveal(msg.thread);
        break;
      case "revealDebugOff":
        if (typeof msg.job === "number") void this.revealDebugOff(msg.job);
        break;
      case "clear":
        this._model.clear();
        this._sendSnapshot();
        break;
    }
  }

  /** Open the code of a thread (a live_loop, or a run's main thread). */
  async reveal(threadKey: string): Promise<boolean> {
    const th = this._model.thread(threadKey);
    const loc = th ? this._locate(th) : undefined;
    return loc ? this._open(loc) : false;
  }

  /** Open the line where run `job`'s code turns sound logging off. */
  async revealDebugOff(job: number): Promise<boolean> {
    const run = this._model.run(job);
    const loc = run?.debugOff ? this._runs.resolve(run.workspace, run.debugOff.line) : undefined;
    return loc ? this._open(loc) : false;
  }

  private async _open(loc: RunLocation): Promise<boolean> {
    const doc = await vscode.workspace.openTextDocument(loc.uri);
    const pos = new vscode.Position(loc.line, 0);
    await vscode.window.showTextDocument(doc, {
      selection: new vscode.Range(pos, pos),
      preserveFocus: false,
    });
    return true;
  }

  private _locate(th: ThreadInfo): RunLocation | undefined {
    if (th.kind === "main") {
      const run = this._model.run(th.job);
      return run ? this._runs.resolveStart(run.workspace) : undefined;
    }
    if (th.workspace && th.line && th.line > 0) return this._runs.resolve(th.workspace, th.line);
    return undefined;
  }

  private _threadViews(threads: ThreadInfo[]): ThreadView[] {
    return threads.map((th) => {
      const loc = this._locate(th);
      return {
        ...th,
        canReveal: loc !== undefined,
        where: loc ? `${runLabel(loc.uri.fsPath || loc.uri.toString())}:${loc.line + 1}` : undefined,
      };
    });
  }

  private _runViews(runs: RunInfo[]): RunView[] {
    return runs.map((run) => {
      if (!run.debugOff) return run;
      const loc = this._runs.resolve(run.workspace, run.debugOff.line);
      return {
        ...run,
        debugOff: {
          ...run.debugOff,
          canReveal: loc !== undefined,
          where: loc ? `${runLabel(loc.uri.fsPath || loc.uri.toString())}:${loc.line + 1}` : undefined,
        },
      };
    });
  }

  private _config(): { reduceMotion: boolean; connected: boolean } {
    return { reduceMotion: this._settings().reduceMotion, connected: this._connected };
  }

  private _visible(): boolean {
    return this._view !== undefined && this._ready && this._view.visible;
  }

  private _schedule(): void {
    if (this._timer || !this._visible()) return;
    this._timer = setTimeout(() => {
      this._timer = undefined;
      this._flush();
    }, FLUSH_MS);
  }

  private _flush(): void {
    if (!this._visible()) return;
    const events = this._model.drain();
    if (events.length) this._post({ type: "events", now: Date.now(), events });
    if (this._model.changed) {
      const state = this._model.state();
      this._post({ type: "state", ...state, threads: this._threadViews(state.threads), runs: this._runViews(state.runs) });
    }
  }

  private _sendSnapshot(): void {
    if (!this._view || !this._ready) return;
    const snap = this._model.snapshot();
    this._post({ type: "snapshot", ...snap, threads: this._threadViews(snap.threads), runs: this._runViews(snap.runs) });
  }

  private _post(message: unknown): void {
    if (this._view) void this._view.webview.postMessage(message);
  }

  private _disposeView(): void {
    for (const d of this._viewDisposables) d.dispose();
    this._viewDisposables = [];
  }
}

function makeNonce(): string {
  return randomBytes(18).toString("base64");
}
