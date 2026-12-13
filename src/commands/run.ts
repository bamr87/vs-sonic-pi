import * as vscode from "vscode";
import { ConnectionManager } from "../connection/ConnectionManager.js";
import { RunRegistry } from "./RunRegistry.js";

/**
 * Stable buffer id for a document. Re-running the same file must reuse the
 * same server-side buffer (like the GUI's workspace_zero..nine) so Sonic Pi
 * replaces the previous job instead of accumulating new buffers.
 */
export function bufferIdForDocument(documentKey: string): string {
  // FNV-1a 32-bit
  let hash = 0x811c9dc5;
  for (let i = 0; i < documentKey.length; i++) {
    hash ^= documentKey.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `vscode-${(hash >>> 0).toString(36)}`;
}

export async function runBuffer(
  connectionManager: ConnectionManager,
  runs: RunRegistry
): Promise<void> {
  const editor = vscode.window.activeTextEditor;
  if (!editor) {
    vscode.window.showWarningMessage("No active editor to run.");
    return;
  }

  const run = runs.begin(editor.document);
  if (!run) return;

  await connectionManager.transport!.send(
    "/save-and-run-buffer",
    bufferIdForDocument(editor.document.uri.toString()),
    run.code,
    run.workspace
  );
}

export async function runSelection(
  connectionManager: ConnectionManager,
  runs: RunRegistry
): Promise<void> {
  const editor = vscode.window.activeTextEditor;
  if (!editor) {
    vscode.window.showWarningMessage("No active editor to run.");
    return;
  }

  const selection = editor.selection;
  const range = selection.isEmpty
    ? editor.document.lineAt(selection.active.line).range
    : new vscode.Range(selection.start, selection.end);

  await runRange(connectionManager, runs, editor.document, range);
}

/**
 * Run part of a document (Run Selection, the live_loop CodeLens). The
 * workspace name tells Sonic Pi 5 to report back which lines play, and the
 * padding keeps its line numbers those of the document.
 */
export async function runRange(
  connectionManager: ConnectionManager,
  runs: RunRegistry,
  document: vscode.TextDocument,
  range: vscode.Range
): Promise<void> {
  const run = runs.begin(document, range);
  if (!run) return;
  await connectionManager.transport!.send("/run-code", run.code, run.workspace);
}
