import { describe, it, expect } from "vitest";
import { statusBarContent } from "../../src/ui/StatusBarManager";
import { ConnectionState } from "../../src/types/sonicpi";

describe("statusBarContent", () => {
  it("shows the connection state when nothing is running", () => {
    expect(statusBarContent(ConnectionState.Connected, 0)).toMatchObject({
      icon: "$(check)",
      text: "Sonic Pi: Connected",
      command: "sonicpi.disconnect",
    });
  });

  it("counts running runs while connected (FR-14)", () => {
    expect(statusBarContent(ConnectionState.Connected, 1).text).toBe("Sonic Pi: 1 run");
    const two = statusBarContent(ConnectionState.Connected, 2);
    expect(two).toMatchObject({ icon: "$(pulse)", text: "Sonic Pi: 2 runs", command: "sonicpi.disconnect" });
  });

  it("ignores a stale count when not connected", () => {
    expect(statusBarContent(ConnectionState.Disconnected, 3).text).toBe("Sonic Pi: Disconnected");
  });
});
