import { describe, it, expect, beforeEach } from "vitest";
import { VisualsModel, findDebugOff, midiToName, runLabel, HISTORY_MS } from "../../src/ui/VisualsModel";

const T0 = 1_800_000_000_000;
const msg = (address: string, ...args: unknown[]) => ({ address, args });
const multi = (job: number, thread: string, runtime: string, ...entries: Array<[number, string]>) =>
  msg("/log/multi_message", job, thread, runtime, entries.length, ...entries.flat());

// The messages a from-source Sonic Pi 5.0.0 sent for a run with three
// live_loops (one syncing on a cue from another) and an in_thread.
function playProbe(model: VisualsModel) {
  model.handleMessage(msg("/run/started", 1, "/tmp/probe.spi"), T0);
  model.handleMessage(msg("/live_loop/scope", 1, "beat", "/tmp/probe.spi", 2, 10), T0 + 12);
  model.handleMessage(msg("/live_loop/scope", 1, "keys", "/tmp/probe.spi", 6, 11), T0 + 12);
  model.handleMessage(msg("/live_loop/scope", 1, "follow", "/tmp/probe.spi", 14, 12), T0 + 12);
  model.handleMessage(multi(1, '""', "0.0", [0, 'sample "~/samples",\n           "bd_haus.flac", {amp: 0.1}']), T0 + 501);
  model.handleMessage(multi(1, ":once", "0.0", [0, "synth :beep, {note: 60.0, amp: 0.03, release: 0.5}"]), T0 + 502);
  model.handleMessage(multi(1, ":live_loop_keys", "0.0", [0, "synth :piano, {note: (ring 52.0, 55.0, 59.0), amp: 0.05, sustain: 0.1, release: 0.15}"]), T0 + 502);
  model.handleMessage(multi(1, ":live_loop_follow", "0.0", [6, "sync :tick"]), T0 + 505);
  model.handleMessage(msg("/incoming/osc", "7537740557185341/4194304", 6, "/live_loop/beat", "[]"), T0 + 505);
  model.handleMessage(msg("/incoming/osc", "7537740557185341/4194304", 8, "/live_loop/keys", "[]"), T0 + 505);
  model.handleMessage(multi(1, ":live_loop_keys", "0.25", [0, "synth :piano, {note: :rest}"]), T0 + 751);
  model.handleMessage(multi(1, ":live_loop_keys", "0.5", [4, "cue :tick, {:n=>3}"], [0, "synth :piano, {note: (ring 52.0, 55.0, 59.0), amp: 0.05}"]), T0 + 1001);
  model.handleMessage(
    multi(1, ":live_loop_follow", "0.5", [5, 'synced "/{cue,set,live_loop}/tick" '], [0, "synth :beep, {note: 72.0, amp: 0.03, release: 0.5}"], [1, '"hello"'], [6, "sync :tick"]),
    T0 + 1002
  );
  model.handleMessage(multi(1, ":live_loop_beat", "0.5", [0, 'sample "~/samples",\n           "bd_haus.flac", {amp: 0.1}']), T0 + 1001);
}

describe("VisualsModel", () => {
  let model: VisualsModel;
  beforeEach(() => {
    model = new VisualsModel();
  });

  it("names notes and runs", () => {
    expect(midiToName(60)).toBe("C4");
    expect(midiToName(52)).toBe("E3");
    expect(midiToName(61.4)).toBe("C#4");
    expect(runLabel("/home/x/demo.spi")).toBe("demo.spi");
    expect(runLabel("/home/x/demo.spi:10-13")).toBe("demo.spi:10-13");
  });

  it("turns a run into threads, sounds and loop iterations", () => {
    playProbe(model);
    const snap = model.snapshot(T0 + 1100);
    const byKey = new Map(snap.threads.map((th) => [th.key, th]));
    expect([...byKey.keys()]).toEqual(["live_loop:beat", "live_loop:keys", "live_loop:follow", "run:1", "thread:once"]);
    expect(byKey.get("live_loop:keys")).toMatchObject({ kind: "live_loop", sounds: 2, iterations: 1, workspace: "/tmp/probe.spi", line: 6, state: "running" });
    expect(byKey.get("live_loop:keys")?.last).toBe("synth :piano E3 G3 B3");
    expect(byKey.get("live_loop:beat")).toMatchObject({ sounds: 1, iterations: 1, last: "sample :bd_haus" });
    expect(byKey.get("run:1")).toMatchObject({ kind: "main", sounds: 1 });
    expect(byKey.get("thread:once")).toMatchObject({ kind: "thread", sounds: 1 });
    expect(snap.runs).toEqual([{ job: 1, workspace: "/tmp/probe.spi", label: "probe.spi", startedT: T0 }]);

    const kinds = snap.events.map((ev) => ev.k);
    expect(kinds.filter((k) => k === "note")).toHaveLength(4); // the rest is not a note
    expect(kinds.filter((k) => k === "sample")).toHaveLength(2);
    expect(kinds.filter((k) => k === "iter")).toHaveLength(2);
    const chord = snap.events.find((ev) => ev.k === "note" && ev.th === "live_loop:keys");
    expect(chord).toMatchObject({ notes: [52, 55, 59], synth: "piano", amp: 0.05 });
    expect(chord?.k === "note" && chord.dur).toBeCloseTo(250);
  });

  it("places each sound at its job's start plus its runtime", () => {
    playProbe(model);
    const notes = model.snapshot(T0 + 1100).events.filter((ev) => ev.k === "note" && ev.th === "live_loop:keys");
    // The earliest arrival (T0+501 at runtime 0) sets the job's start.
    expect(notes.map((ev) => ev.t)).toEqual([T0 + 501, T0 + 1001]);
  });

  it("shows a thread waiting in sync, and links the cue that woke it", () => {
    playProbe(model);
    const follow = model.thread("live_loop:follow");
    expect(follow).toMatchObject({ state: "waiting", waitingFor: "tick", sounds: 1 });
    expect(model.snapshot(T0 + 1100).links).toEqual([
      { from: "live_loop:keys", to: "live_loop:follow", name: "tick", count: 1, lastT: T0 + 1001 },
    ]);
  });

  it("links a sync on a live_loop to the loop going round", () => {
    model.handleMessage(msg("/live_loop/scope", 1, "drums", "/a.spi", 1, 1), T0);
    model.handleMessage(msg("/incoming/osc", "1/1", 1, "/live_loop/drums", "[]"), T0 + 500);
    model.handleMessage(multi(1, ":live_loop_bass", "0.5", [5, 'synced "/live_loop/drums"']), T0 + 510);
    expect(model.snapshot(T0 + 600).links).toMatchObject([{ from: "live_loop:drums", to: "live_loop:bass", name: "drums" }]);
  });

  it("stops loops on scope-ended and a run's threads when it ends", () => {
    playProbe(model);
    model.handleMessage(msg("/live_loop/scope-ended", 1, "beat"), T0 + 2000);
    expect(model.thread("live_loop:beat")?.state).toBe("stopped");
    expect(model.thread("live_loop:keys")?.state).toBe("running");
    model.handleMessage(msg("/run/ended", 1), T0 + 2100);
    expect(model.thread("live_loop:keys")?.state).toBe("stopped");
    expect(model.run(1)?.endedT).toBe(T0 + 2100);
  });

  it("keeps a loop under the run that runs it when a later run redefines it", () => {
    playProbe(model);
    model.handleMessage(msg("/run/started", 2, "/tmp/probe.spi"), T0 + 3000);
    model.handleMessage(msg("/live_loop/scope", 2, "keys", "/tmp/probe.spi", 6, 20), T0 + 3010);
    model.handleMessage(msg("/run/ended", 2), T0 + 3020);
    expect(model.thread("live_loop:keys")).toMatchObject({ job: 1, state: "running" });
  });

  it("records errors against their run", () => {
    playProbe(model);
    model.handleMessage(
      msg("/error", 1, "Runtime Error: [buffer /tmp/probe.spi, line 5] Sonic Pi doesn't know a function called `plya`.", "trace", 5, -1, -1, "plya 60"),
      T0 + 1500
    );
    expect(model.run(1)?.error).toContain("plya");
    expect(model.snapshot(T0 + 1600).events.at(-1)).toMatchObject({ k: "error", job: 1 });
  });

  it("hands out new events once, and reports state changes", () => {
    playProbe(model);
    expect(model.changed).toBe(true);
    model.snapshot(T0 + 1100);
    expect(model.drain()).toEqual([]);
    expect(model.changed).toBe(false);
    model.handleMessage(multi(1, ":live_loop_beat", "1.0", [0, 'sample "/s",\n "sn_dolf.flac"']), T0 + 1501);
    expect(model.drain().map((ev) => ev.k)).toEqual(["sample"]);
    expect(model.changed).toBe(true);
    expect(model.state().threads.length).toBe(5);
    expect(model.changed).toBe(false);
  });

  it("forgets events older than the history", () => {
    playProbe(model);
    // Notes at T0+501 (two) and T0+1001 (two).
    expect(model.snapshot(T0 + HISTORY_MS + 1000).events.filter((ev) => ev.k === "note")).toHaveLength(2);
    expect(model.snapshot(T0 + HISTORY_MS + 2000).events.filter((ev) => ev.k === "note")).toHaveLength(0);
  });

  it("stops everything, and clears", () => {
    playProbe(model);
    model.stopAll(T0 + 5000);
    expect(model.threads().every((th) => th.state === "stopped")).toBe(true);
    expect(model.run(1)?.endedT).toBe(T0 + 5000);
    model.clear();
    expect(model.snapshot(T0 + 5000)).toMatchObject({ events: [], threads: [], runs: [], links: [] });
  });

  it("stays bounded", () => {
    for (let i = 0; i < 7000; i++) {
      model.handleMessage(multi(1, `:t${i % 100}`, String(i / 100), [0, "synth :beep, {note: 60.0}"]), T0 + i * 10);
    }
    const snap = model.snapshot(T0 + 70_000);
    expect(snap.events.length).toBeLessThanOrEqual(6000);
    expect(snap.threads.length).toBeLessThanOrEqual(64);
  });

  it("finds where code turns sound logging off", () => {
    expect(findDebugOff("use_bpm 76\nuse_debug false\nplay 60")).toEqual({ statement: "use_debug false", line: 2 });
    expect(findDebugOff("  use_debug(false) # quiet log")).toEqual({ statement: "use_debug false", line: 1 });
    expect(findDebugOff("live_loop :a do\n  with_debug false do\n    play 60\n  end\nend")).toEqual({ statement: "with_debug false", line: 2 });
    // use_debug hides everything after it, so it wins over an earlier block.
    expect(findDebugOff("with_debug false do\nend\nuse_debug false\r\n")).toEqual({ statement: "use_debug false", line: 3 });
    // Comments, true, other words and =begin…=end blocks don't count.
    expect(findDebugOff("# use_debug false\nuse_debug true\nuse_debug falsey\nputs \"use_debug false\"")).toBeUndefined();
    expect(findDebugOff("=begin\nuse_debug false\n=end\nplay 60")).toBeUndefined();
  });

  it("gives a run the logging-off line of the code sent under its workspace", () => {
    model.runCode("/w/epic.spi", "use_bpm 76\nuse_debug false\n");
    model.handleMessage(msg("/run/started", 3, "/w/epic.spi"), T0);
    expect(model.run(3)?.debugOff).toEqual({ statement: "use_debug false", line: 2 });

    // Sent again without it: the next run has no hint, and the first keeps its own.
    model.runCode("/w/epic.spi", "use_bpm 76\n");
    model.handleMessage(msg("/run/started", 4, "/w/epic.spi"), T0 + 1000);
    expect(model.run(4)?.debugOff).toBeUndefined();
    expect(model.run(3)?.debugOff?.line).toBe(2);

    // Runs the editor did not send (the Sonic Pi app, init.rb) get none.
    model.handleMessage(msg("/run/started", 0, "init.rb"), T0 + 2000);
    expect(model.run(0)?.debugOff).toBeUndefined();
  });

  it("remembers the code of a bounded number of workspaces", () => {
    for (let i = 0; i < 40; i++) model.runCode(`/w/${i}.spi`, "use_debug false");
    model.handleMessage(msg("/run/started", 1, "/w/0.spi"), T0);
    model.handleMessage(msg("/run/started", 2, "/w/39.spi"), T0);
    expect(model.run(1)?.debugOff).toBeUndefined();
    expect(model.run(2)?.debugOff?.line).toBe(1);
  });
});
