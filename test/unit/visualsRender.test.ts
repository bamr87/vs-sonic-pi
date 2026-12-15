import { describe, it, expect } from "vitest";
// The webview's drawing helpers: plain ES module, no DOM.
import {
  activityTrace,
  cuePairs,
  debugOffHint,
  describeEvent,
  emptyMessage,
  formatDuration,
  inWindow,
  isBlackKey,
  lanesFor,
  noteName,
  pianoRows,
  pitchRange,
  sampleRows,
  threadLabel,
  threadState,
  tickStep,
  timeToX,
  waitSpans,
} from "../../media/visuals/render.js";

const note = (t: number, notes: number[], th = "live_loop:keys", dur = 250) => ({ k: "note", t, th, synth: "piano", notes, dur, amp: 0.5 });

describe("visuals render helpers", () => {
  it("names notes and keys", () => {
    expect(noteName(60)).toBe("C4");
    expect(noteName(52)).toBe("E3");
    expect([60, 61, 62, 63, 64, 65, 66].map(isBlackKey)).toEqual([false, true, false, true, false, false, true]);
  });

  it("maps time to x, with now at the right edge", () => {
    expect(timeToX(10_000, 10_000, 5000, 100, 500)).toBe(600);
    expect(timeToX(5000, 10_000, 5000, 100, 500)).toBe(100);
    expect(timeToX(7500, 10_000, 5000, 100, 500)).toBe(350);
  });

  it("keeps events that overlap the window, notes by their end", () => {
    const evs = [note(1000, [60], "a", 3000), note(2000, [60], "a", 100), note(9000, [60]), { k: "iter", t: 12_000, th: "a" }];
    expect(inWindow(evs, 10_000, 6000).map((e: any) => e.t)).toEqual([1000, 9000]);
  });

  it("fits the pitch range to whole octaves around the notes", () => {
    expect(pitchRange([note(0, [52, 55, 59])])).toEqual({ lo: 36, hi: 71 });
    expect(pitchRange([])).toEqual({ lo: 36, hi: 83 });
    const wide = pitchRange([note(0, [30]), note(0, [100])]);
    expect(wide.lo).toBeLessThanOrEqual(28);
    expect(wide.hi).toBeGreaterThanOrEqual(102);
    expect(wide.lo % 12).toBe(0);
    expect(wide.hi % 12).toBe(11);
  });

  it("folds the piano roll to the pitches played when rows would be too thin", () => {
    const evs = [note(0, [40]), note(0, [64, 67]), note(0, [83])];
    const roomy = pianoRows(evs, 1000);
    expect(roomy.folded).toBe(false);
    expect(roomy.rows[0]).toBeGreaterThan(roomy.rows.at(-1));
    expect(roomy.rows).toHaveLength(roomy.rows[0] - roomy.rows.at(-1) + 1);
    expect(pianoRows(evs, 120)).toEqual({ rows: [83, 67, 64, 40], folded: true });
  });

  it("picks tick steps that give a handful of ticks", () => {
    expect(tickStep(5000)).toBe(1000);
    expect(tickStep(10_000)).toBe(2000);
    expect(tickStep(60_000)).toBe(10_000);
  });

  it("draws an activity trace like the editor's loop marker", () => {
    expect(activityTrace([], 4000)).toBe("▁▁▁▁▁▁▁▁");
    expect(activityTrace([3900, 3800, 100], 4000)).toBe("▄▁▁▁▁▁▁█");
  });

  it("formats durations", () => {
    expect(formatDuration(400)).toBe("0.4s");
    expect(formatDuration(12_000)).toBe("12s");
    expect(formatDuration(63_000)).toBe("1m 03s");
  });

  it("describes a thread's state and kind", () => {
    expect(threadState({ state: "stopped", lastT: 0 }, 1000)).toMatchObject({ label: "stopped" });
    expect(threadState({ state: "waiting", waitingFor: "tick", lastT: 0 }, 1000)).toMatchObject({ label: "waiting for :tick" });
    expect(threadState({ state: "running", lastT: 900 }, 1000)).toMatchObject({ label: "playing" });
    expect(threadState({ state: "running", lastT: 0 }, 5000)).toMatchObject({ label: "idle" });
    expect(threadLabel({ kind: "live_loop", name: "keys" })).toBe("⟳ keys");
    expect(threadLabel({ kind: "thread", name: "once" })).toBe("⇉ once");
    expect(threadLabel({ kind: "main", name: "run 2" })).toBe("▶ run 2");
  });

  it("gives a lane to each thread in view or still going", () => {
    const threads = [
      { key: "b", order: 1, state: "running" },
      { key: "a", order: 0, state: "stopped" },
      { key: "c", order: 2, state: "stopped" },
    ];
    expect(lanesFor(threads, [note(0, [60], "a")]).map((th: any) => th.key)).toEqual(["a", "b"]);
  });

  it("gives each sample a row, folding the rest into other", () => {
    const evs = ["bd", "sn", "hat", "bd"].map((s, i) => ({ k: "sample", t: i, th: "x", sample: s, amp: 1 }));
    expect(sampleRows(evs)).toEqual(["bd", "sn", "hat"]);
    expect(sampleRows(evs, 2)).toEqual(["bd", "other"]);
  });

  it("pairs cues with the syncs they wake, including a loop going round", () => {
    const cue = { k: "cue", t: 1000, th: "live_loop:keys", cue: "cue", name: "tick" };
    const synced = { k: "cue", t: 1002, th: "live_loop:follow", cue: "synced", name: "tick" };
    const iter = { k: "iter", t: 2000, th: "live_loop:drums" };
    const synced2 = { k: "cue", t: 2001, th: "live_loop:bass", cue: "synced", name: "drums" };
    const late = { k: "cue", t: 5000, th: "live_loop:follow", cue: "synced", name: "tick" };
    const pairs = cuePairs([cue, synced, iter, synced2, late]);
    expect(pairs.map((p: any) => [p.from.th, p.to.th])).toEqual([
      ["live_loop:keys", "live_loop:follow"],
      ["live_loop:drums", "live_loop:bass"],
    ]);
  });

  it("finds the spans a thread waits in sync", () => {
    const evs = [
      { k: "cue", t: 100, th: "f", cue: "sync", name: "tick" },
      { k: "cue", t: 600, th: "f", cue: "synced", name: "tick" },
      { k: "cue", t: 700, th: "f", cue: "sync", name: "tick" },
    ];
    expect(waitSpans(evs, 900)).toEqual([
      { th: "f", from: 100, to: 600, name: "tick" },
      { th: "f", from: 700, to: 900, name: "tick", open: true },
    ]);
  });

  it("describes events for tooltips", () => {
    expect(describeEvent(note(0, [52, 55, 59]), "keys")).toBe("keys · synth :piano · E3 G3 B3 · 0.25s · amp 0.5");
    expect(describeEvent({ k: "sample", t: 0, th: "x", sample: "bd_haus", amp: 0.6 }, "beat")).toBe("beat · sample :bd_haus · amp 0.6");
    expect(describeEvent({ k: "cue", t: 0, th: "x", cue: "sync", name: "tick" }, "follow")).toBe("follow waits for :tick");
    expect(describeEvent({ k: "run", t: 0, job: 2, label: "demo.spi" })).toBe("Run 2 started · demo.spi");
  });

  it("explains a run whose code turned sound logging off", () => {
    const flat = (parts: any[]) => parts.map((p) => (typeof p === "string" ? p : p.code !== undefined ? `\`${p.code}\`` : `[${p.where}]`)).join("");
    const run = { job: 3, label: "epic.spi", debugOff: { statement: "use_debug false", line: 17, where: "epic.spi:17", canReveal: true } };
    expect(flat(debugOffHint(run))).toBe("`use_debug false` ([epic.spi:17]) stops Sonic Pi logging sounds, so this run's notes and samples can't be shown.");
    expect(flat(debugOffHint(run, true))).toBe(
      "Run 3 has `use_debug false` ([epic.spi:17]), which stops Sonic Pi logging its sounds, so there is nothing to draw. Remove it, or use `use_debug true`, and run again."
    );
    expect(debugOffHint(run).find((p: any) => p.where)).toEqual({ where: "epic.spi:17", job: 3 });

    const block = { job: 4, debugOff: { statement: "with_debug false", line: 2, canReveal: false } };
    expect(flat(debugOffHint(block))).toBe("Sounds inside `with_debug false` aren't logged, so they can't be shown.");
    expect(flat(debugOffHint(block, true))).toContain("Run 4 plays inside `with_debug false`, which stops");
    expect(debugOffHint({ job: 5 })).toEqual([]);
  });

  it("says why the panel is empty", () => {
    const base = { events: [] as any[], threads: [] as any[], runs: [] as any[], connected: true, tab: "timeline" };
    expect(emptyMessage(base)?.[0]).toMatch(/^Run some Sonic Pi code/);
    expect(emptyMessage({ ...base, connected: false })?.[0]).toMatch(/^Not connected/);

    const quiet = { job: 3, debugOff: { statement: "use_debug false", line: 17, where: "epic.spi:17", canReveal: true } };
    const ran = { ...base, events: [{ k: "run", t: 0, job: 3, label: "epic.spi" }], runs: [quiet] };
    expect(emptyMessage(ran)?.[0]).toBe("Run 3 has ");
    expect(emptyMessage({ ...ran, tab: "pianoRoll" })?.[0]).toBe("Run 3 has ");
    // The Process tab lists the run, with its own hint.
    expect(emptyMessage({ ...ran, tab: "process" })).toBeUndefined();
    // Sounds to draw, or a latest run that logs: nothing to explain.
    expect(emptyMessage({ ...ran, events: [...ran.events, note(10, [60])] })).toBeUndefined();
    expect(emptyMessage({ ...ran, runs: [{ job: 4 }, quiet] })).toBeUndefined();
  });
});
