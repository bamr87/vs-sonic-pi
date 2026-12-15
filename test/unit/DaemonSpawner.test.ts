import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir, platform } from "os";
import { join } from "path";
import { describe, it, expect, afterEach } from "vitest";
import {
  DaemonSpawner,
  findRubyForDaemon,
} from "../../src/connection/DaemonSpawner";

const tempDirs: string[] = [];

function makeInstall(withBundledRuby: boolean): {
  root: string;
  daemonRb: string;
} {
  const root = mkdtempSync(join(tmpdir(), "sonic-pi-test-"));
  tempDirs.push(root);

  const daemonDir = join(root, "app", "server", "ruby", "bin");
  mkdirSync(daemonDir, { recursive: true });
  const daemonRb = join(daemonDir, "daemon.rb");
  writeFileSync(daemonRb, "# daemon");

  if (withBundledRuby) {
    const rubyDir = join(root, "app", "server", "native", "ruby", "bin");
    mkdirSync(rubyDir, { recursive: true });
    const exe = platform() === "win32" ? "ruby.exe" : "ruby";
    writeFileSync(join(rubyDir, exe), "#!/bin/sh");
  }

  return { root, daemonRb };
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("findRubyForDaemon", () => {
  it("prefers the bundled ruby next to daemon.rb", () => {
    const { root, daemonRb } = makeInstall(true);
    const exe = platform() === "win32" ? "ruby.exe" : "ruby";
    expect(findRubyForDaemon(daemonRb)).toBe(
      join(root, "app", "server", "native", "ruby", "bin", exe)
    );
  });

  it("falls back to system ruby when no bundled interpreter exists", () => {
    const { daemonRb } = makeInstall(false);
    expect(findRubyForDaemon(daemonRb)).toBe("ruby");
  });

  it("falls back to system ruby for unrecognized paths", () => {
    expect(findRubyForDaemon("/weird/place/daemon.rb")).toBe("ruby");
  });
});

describe("DaemonSpawner.resolveLaunch", () => {
  it("runs daemon.rb with --no-scsynth-inputs by default", () => {
    const { root, daemonRb } = makeInstall(false);
    const spawner = new DaemonSpawner(root);
    expect(spawner.resolveLaunch()).toEqual({
      command: "ruby",
      args: [daemonRb, "--no-scsynth-inputs"],
    });
    expect(spawner.canSpawn()).toBe(true);
  });

  it("cannot spawn with neither daemon.rb nor a daemon command", () => {
    const spawner = new DaemonSpawner("/nonexistent/sonic-pi");
    expect(spawner.resolveLaunch()).toBeUndefined();
    expect(spawner.canSpawn()).toBe(false);
  });

  it("uses daemonCommand in place of ruby daemon.rb, appending the flags", () => {
    const spawner = new DaemonSpawner("/nonexistent/sonic-pi", {
      daemonCommand: ["/opt/bin/sonic-pi-local", "daemon"],
    });
    expect(spawner.resolveLaunch()).toEqual({
      command: "/opt/bin/sonic-pi-local",
      args: ["daemon", "--no-scsynth-inputs"],
    });
  });

  it("reads options at launch time, so a restart picks up changed settings", () => {
    const settings = { audioInputs: false };
    const spawner = new DaemonSpawner(undefined, {
      daemonCommand: ["launcher"],
      get audioInputs() {
        return settings.audioInputs;
      },
    });
    expect(spawner.resolveLaunch()?.args).toEqual(["--no-scsynth-inputs"]);
    settings.audioInputs = true;
    expect(spawner.resolveLaunch()?.args).toEqual([]);
  });
});

describe("DaemonSpawner.spawn", () => {
  const savedHome = process.env.SONIC_PI_HOME;
  afterEach(() => {
    if (savedHome === undefined) delete process.env.SONIC_PI_HOME;
    else process.env.SONIC_PI_HOME = savedHome;
  });

  it("parses a v5 port line split across stdout chunks and persists it", async () => {
    // spawn() saves port-info under SONIC_PI_HOME — keep it out of ~.
    const home = mkdtempSync(join(tmpdir(), "sonic-pi-home-"));
    tempDirs.push(home);
    process.env.SONIC_PI_HOME = home;

    // A stand-in daemon that writes its 6-value port line in two pieces —
    // the first piece alone would parse as a valid line with token -12.
    // Daemon port 0 keeps kill() to a plain SIGTERM (no OSC /daemon/exit).
    const script =
      "process.stdout.write('0 34512 34513 34514 34515 -12');" +
      "setTimeout(() => process.stdout.write('3456\\n'), 100);" +
      "setInterval(() => {}, 1000);";
    const spawner = new DaemonSpawner(undefined, {
      daemonCommand: [process.execPath, "-e", script],
      audioInputs: true, // no extra flag for node to choke on
    });

    try {
      const ports = await spawner.spawn();
      expect(ports.token).toBe(-123456);
      expect(ports.guiSendToServer).toBe(34513);
      expect(spawner.isRunning).toBe(true);
      expect(existsSync(join(home, ".sonic-pi", "port-info"))).toBe(true);
    } finally {
      spawner.kill();
    }
    expect(spawner.isRunning).toBe(false);
    expect(existsSync(join(home, ".sonic-pi", "port-info"))).toBe(false);
  });
});
