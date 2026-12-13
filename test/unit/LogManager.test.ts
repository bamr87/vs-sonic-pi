import { describe, it, expect, vi } from "vitest";
import * as vscode from "vscode";
import { LogManager } from "../../src/log/LogManager";

function captureChannel(): string[] {
  const lines: string[] = [];
  vi.spyOn(vscode.window, "createOutputChannel").mockReturnValue({
    appendLine: (line: string) => lines.push(line),
    append: () => {},
    show: () => {},
    clear: () => {},
    dispose: () => {},
  } as unknown as ReturnType<typeof vscode.window.createOutputChannel>);
  return lines;
}

describe("LogManager /log/info", () => {
  it("shows the message, not the style, from the server's [style, message] args", () => {
    const lines = captureChannel();
    const log = new LogManager();
    log.handleMessage({ address: "/log/info", args: [0, "Stopping all runs..."] });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("Stopping all runs...");
    expect(lines[0]).not.toMatch(/\] 0$/);
  });

  it("accepts a lone message argument", () => {
    const lines = captureChannel();
    const log = new LogManager();
    log.handleMessage({ address: "/log/info", args: ["Hello"] });
    expect(lines[0]).toContain("Hello");
  });
});
