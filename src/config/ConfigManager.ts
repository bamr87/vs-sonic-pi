import * as vscode from "vscode";
import { EffectsConfig, LogLevel, SonicPiConfig } from "../types/sonicpi.js";

export class ConfigManager implements vscode.Disposable {
  private readonly _onDidChangeConfig =
    new vscode.EventEmitter<SonicPiConfig>();
  readonly onDidChangeConfig = this._onDidChangeConfig.event;

  private _disposable: vscode.Disposable;

  constructor() {
    this._disposable = vscode.workspace.onDidChangeConfiguration((e) => {
      if (
        e.affectsConfiguration("sonicpi") ||
        e.affectsConfiguration("workbench.reduceMotion")
      ) {
        this._onDidChangeConfig.fire(this.getAll());
      }
    });
  }

  private get cfg(): vscode.WorkspaceConfiguration {
    return vscode.workspace.getConfiguration("sonicpi");
  }

  get host(): string {
    return this.cfg.get<string>("osc.host", "127.0.0.1");
  }

  get sendPort(): number {
    return this.clampPort(this.cfg.get<number>("osc.sendPort", 4557));
  }

  get listenPort(): number {
    return this.clampPort(this.cfg.get<number>("osc.listenPort", 4558));
  }

  get daemonPort(): number {
    return this.clampPort(this.cfg.get<number>("osc.daemonPort", 0), true);
  }

  get autoConnect(): boolean {
    return this.cfg.get<boolean>("autoConnect", true);
  }

  get heartbeatInterval(): number {
    const val = this.cfg.get<number>("heartbeatInterval", 2000);
    return Math.max(500, Math.min(10000, val));
  }

  get sonicPiPath(): string {
    return this.cfg.get<string>("sonicPiPath", "");
  }

  get audioInputs(): boolean {
    return this.cfg.get<boolean>("audioInputs", false);
  }

  /** Launcher command for the daemon; [] (the default) means run daemon.rb. */
  get daemonCommand(): string[] {
    const val = this.cfg.get<unknown>("daemonCommand", []);
    if (!Array.isArray(val)) return [];
    if (!val.every((part) => typeof part === "string")) return [];
    if (val.length > 0 && !val[0].trim()) return [];
    return val as string[];
  }

  get logLevel(): LogLevel {
    const val = this.cfg.get<string>("logLevel", "info");
    const valid: LogLevel[] = ["debug", "info", "warning", "error"];
    return valid.includes(val as LogLevel) ? (val as LogLevel) : "info";
  }

  /**
   * Run effects in the editor. VS Code's own `workbench.reduceMotion` is
   * read here too, so effects stop flashing when the user asks for less
   * motion ("auto" follows the OS, which extensions cannot read).
   */
  get effects(): EffectsConfig {
    const flag = (key: string, fallback: boolean): boolean => {
      const val = this.cfg.get<unknown>(`effects.${key}`, fallback);
      return typeof val === "boolean" ? val : fallback;
    };
    const reduceMotion = vscode.workspace
      .getConfiguration("workbench")
      .get<string>("reduceMotion", "auto");
    return {
      runFlash: flag("runFlash", true),
      flashCode: flag("flashCode", true),
      flashGutter: flag("flashGutter", false),
      liveLoops: flag("liveLoops", true),
      errorHighlight: flag("errorHighlight", true),
      reduceMotion: reduceMotion === "on",
    };
  }

  getAll(): SonicPiConfig {
    return {
      osc: {
        host: this.host,
        sendPort: this.sendPort,
        listenPort: this.listenPort,
        daemonPort: this.daemonPort,
      },
      autoConnect: this.autoConnect,
      heartbeatInterval: this.heartbeatInterval,
      sonicPiPath: this.sonicPiPath,
      audioInputs: this.audioInputs,
      daemonCommand: this.daemonCommand,
      logLevel: this.logLevel,
      effects: this.effects,
    };
  }

  private clampPort(port: number, allowZero = false): number {
    const min = allowZero ? 0 : 1;
    return Math.max(min, Math.min(65535, Math.floor(port)));
  }

  dispose(): void {
    this._onDidChangeConfig.dispose();
    this._disposable.dispose();
  }
}
