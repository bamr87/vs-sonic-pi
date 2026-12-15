import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { spawnSync } from "child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { join, resolve } from "path";

// Regression for #47: both data scripts must fail fast, with one actionable
// line, when SONIC_PI_PATH does not point at a Sonic Pi checkout.
const repoRoot = resolve(__dirname, "../..");
const tsx = join(repoRoot, "node_modules/.bin/tsx");

let work: string;

beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), "vs-sonic-pi-scripts-"));
});

afterEach(() => {
  rmSync(work, { recursive: true, force: true });
});

/** Run a copy of copy-tutorial.sh from a scratch tree, so its media/ is the scratch one. */
function copyTutorial(sonicPiPath: string | undefined, ...args: string[]) {
  const scripts = join(work, "repo/scripts");
  mkdirSync(scripts, { recursive: true });
  copyFileSync(join(repoRoot, "scripts/copy-tutorial.sh"), join(scripts, "copy-tutorial.sh"));
  const env = { ...process.env };
  if (sonicPiPath === undefined) delete env.SONIC_PI_PATH;
  else env.SONIC_PI_PATH = sonicPiPath;
  return spawnSync("bash", [join(scripts, "copy-tutorial.sh"), ...args], {
    env,
    encoding: "utf-8",
  });
}

const scratchMedia = () => join(work, "repo/media");

describe("scripts/copy-tutorial.sh", () => {
  it("fails when SONIC_PI_PATH does not exist, and copies nothing", () => {
    const r = copyTutorial(join(work, "nonexistent"));
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("SONIC_PI_PATH");
    expect(r.stderr).toContain("etc/doc/tutorial");
    expect(r.stdout).not.toContain("Copied");
    expect(existsSync(scratchMedia())).toBe(false);
  });

  it("fails when etc/doc/tutorial exists but holds no chapters", () => {
    const root = join(work, "sonic-pi");
    mkdirSync(join(root, "etc/doc/tutorial"), { recursive: true });
    const r = copyTutorial(root);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("SONIC_PI_PATH");
    expect(r.stderr).toContain("etc/doc/tutorial");
    expect(r.stdout).not.toContain("Copied");
  });

  it("warns on stderr when the images are missing and still copies the text", () => {
    const root = join(work, "sonic-pi");
    mkdirSync(join(root, "etc/doc/tutorial"), { recursive: true });
    writeFileSync(join(root, "etc/doc/tutorial/01-Welcome.md"), "# Welcome\n");
    const r = copyTutorial(root);
    expect(r.status).toBe(0);
    expect(r.stderr).toMatch(/warning: .*etc\/doc\/images\/tutorial/);
    expect(r.stdout).toContain("Chapters: 1");
    expect(readdirSync(join(scratchMedia(), "tutorial"))).toContain("01-Welcome.md");
  });

  it("copies images when they exist", () => {
    const root = join(work, "sonic-pi");
    mkdirSync(join(root, "etc/doc/tutorial"), { recursive: true });
    mkdirSync(join(root, "etc/doc/images/tutorial"), { recursive: true });
    writeFileSync(join(root, "etc/doc/tutorial/01-Welcome.md"), "# Welcome\n");
    writeFileSync(join(root, "etc/doc/images/tutorial/a.png"), "png");
    const r = copyTutorial(root);
    expect(r.status).toBe(0);
    expect(r.stderr).toBe("");
    expect(r.stdout).toContain("Images: 1");
  });

  it.each(["--help", "-h"])("prints usage for %s and exits 0", (flag) => {
    const r = copyTutorial(join(work, "nonexistent"), flag);
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/^Usage: /);
  });
});

describe("scripts/extract-sonic-pi-data.ts", () => {
  function extract(sonicPiPath: string) {
    return spawnSync(tsx, [join(repoRoot, "scripts/extract-sonic-pi-data.ts")], {
      env: { ...process.env, SONIC_PI_PATH: sonicPiPath },
      encoding: "utf-8",
    });
  }

  it("exits 1 with one line naming the first missing input, no stack trace", () => {
    const r = extract(join(work, "nonexistent"));
    expect(r.status).toBe(1);
    const lines = r.stderr.trim().split("\n");
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("etc/doc/cheatsheets/synths.md");
    expect(lines[0]).toContain("SONIC_PI_PATH");
    expect(r.stderr + r.stdout).not.toContain("at readFileSync");
  });

  it("checks scale.rb before reading any cheatsheet", () => {
    const root = join(work, "sonic-pi");
    mkdirSync(join(root, "etc/doc/cheatsheets"), { recursive: true });
    for (const f of ["synths.md", "fx.md", "samples.md"]) {
      writeFileSync(join(root, "etc/doc/cheatsheets", f), "");
    }
    const r = extract(root);
    expect(r.status).toBe(1);
    expect(r.stderr.trim().split("\n")).toHaveLength(1);
    expect(r.stderr).toContain("app/server/ruby/lib/sonicpi/scale.rb");
    expect(r.stdout).not.toContain("Reading cheatsheets");
  });
});
