import * as vscode from "vscode";
import { ConnectionState } from "../types/sonicpi.js";
import { ConnectionManager } from "../connection/ConnectionManager.js";
import { RunRegistry } from "../commands/RunRegistry.js";

interface StatusBarConfig {
  icon: string;
  text: string;
  tooltip: string;
  command: string | undefined;
}

const STATE_CONFIG: Record<ConnectionState, StatusBarConfig> = {
  [ConnectionState.Disconnected]: {
    icon: "$(debug-disconnect)",
    text: "Sonic Pi: Disconnected",
    tooltip: "Click to connect to Sonic Pi",
    command: "sonicpi.connect",
  },
  [ConnectionState.Connecting]: {
    icon: "$(loading~spin)",
    text: "Sonic Pi: Connecting...",
    tooltip: "Connecting to Sonic Pi...",
    command: undefined,
  },
  [ConnectionState.Connected]: {
    icon: "$(check)",
    text: "Sonic Pi: Connected",
    tooltip: "Click to disconnect from Sonic Pi",
    command: "sonicpi.disconnect",
  },
  [ConnectionState.Disconnecting]: {
    icon: "$(loading~spin)",
    text: "Sonic Pi: Disconnecting...",
    tooltip: "Disconnecting from Sonic Pi...",
    command: undefined,
  },
};

/**
 * Text, tooltip and click command for the status bar item. While connected
 * it also counts the runs Sonic Pi 5 reports as going (PRD FR-14).
 */
export function statusBarContent(
  state: ConnectionState,
  activeRuns: number
): StatusBarConfig {
  const config = STATE_CONFIG[state];
  if (state !== ConnectionState.Connected || activeRuns <= 0) return config;
  const runs = activeRuns === 1 ? "1 run" : `${activeRuns} runs`;
  return {
    icon: "$(pulse)",
    text: `Sonic Pi: ${runs}`,
    tooltip: `Connected to Sonic Pi, ${runs} going. Stop all with Shift+F5; click to disconnect.`,
    command: config.command,
  };
}

export class StatusBarManager implements vscode.Disposable {
  private readonly _item: vscode.StatusBarItem;
  private readonly _disposables: vscode.Disposable[] = [];

  constructor(
    private readonly _connectionManager: ConnectionManager,
    private readonly _runs?: RunRegistry
  ) {
    this._item = vscode.window.createStatusBarItem(
      vscode.StatusBarAlignment.Left,
      100
    );

    this.update();
    this._item.show();

    this._disposables.push(
      _connectionManager.onDidChangeState(() => this.update())
    );
    if (_runs) {
      this._disposables.push(_runs.onDidChangeActiveRuns(() => this.update()));
    }
  }

  private update(): void {
    const config = statusBarContent(
      this._connectionManager.state,
      this._runs?.activeRuns ?? 0
    );
    this._item.text = `${config.icon} ${config.text}`;
    this._item.tooltip = config.tooltip;
    this._item.command = config.command;
  }

  dispose(): void {
    this._item.dispose();
    for (const d of this._disposables) d.dispose();
    this._disposables.length = 0;
  }
}
