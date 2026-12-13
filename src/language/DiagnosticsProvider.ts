import * as vscode from "vscode";
import { OscMessage } from "../types/osc.js";
import { RunRegistry, parseServerError } from "../commands/RunRegistry.js";

export class DiagnosticsProvider implements vscode.Disposable {
  private readonly _collection: vscode.DiagnosticCollection;
  private _disposables: vscode.Disposable[] = [];

  constructor(private readonly _runs: RunRegistry) {
    this._collection =
      vscode.languages.createDiagnosticCollection("sonicpi");

    this._disposables.push(
      vscode.workspace.onDidChangeTextDocument((e) => {
        if (e.document.languageId === "sonicpi") {
          this._collection.delete(e.document.uri);
        }
      }),
      // Stale errors from the previous run go when code is (re-)run.
      _runs.onDidStartRun(() => this._collection.clear())
    );
  }

  /**
   * `/error` and `/syntax_error` become a diagnostic on the document that
   * ran, at the line the server names as it is now (the run registry
   * follows edits made since), not whichever editor happens to be focused.
   */
  handleMessage(msg: OscMessage): void {
    const error = parseServerError(msg);
    if (!error) return;
    const location = this._runs.locateError(error);
    if (!location) return;

    const range =
      location.firstColumn !== undefined && location.lastColumn !== undefined
        ? new vscode.Range(
            location.line,
            location.firstColumn,
            location.line,
            location.lastColumn
          )
        : new vscode.Range(location.line, 0, location.line, 1000);
    const diagnostic = new vscode.Diagnostic(
      range,
      error.description,
      vscode.DiagnosticSeverity.Error
    );
    diagnostic.source = "Sonic Pi";

    const existing = this._collection.get(location.uri) || [];
    this._collection.set(location.uri, [...existing, diagnostic]);
  }

  clearAll(): void {
    this._collection.clear();
  }

  dispose(): void {
    for (const d of this._disposables) {
      d.dispose();
    }
    this._collection.dispose();
  }
}
