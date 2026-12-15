import { describe, it, expect } from "vitest";
import {
  multiMessageEntries,
  noteNameToMidi,
  parseArgs,
  parseArgValue,
  parseCue,
  parseSound,
  parseThreadName,
} from "../../src/ui/MusicEvents";

// Texts are as a from-source Sonic Pi 5.0.0 sent them.
describe("parseThreadName", () => {
  it("names a run's main thread after its job", () => {
    expect(parseThreadName('""', 3)).toEqual({ key: "run:3", kind: "main", name: "run 3" });
    expect(parseThreadName("", 3).key).toBe("run:3");
  });

  it("knows live_loops by their loop name", () => {
    expect(parseThreadName(":live_loop_keys", 1)).toEqual({ key: "live_loop:keys", kind: "live_loop", name: "keys" });
  });

  it("keeps other named threads, symbol or string", () => {
    expect(parseThreadName(":once", 1)).toEqual({ key: "thread:once", kind: "thread", name: "once" });
    expect(parseThreadName('"worker"', 1)).toEqual({ key: "thread:worker", kind: "thread", name: "worker" });
  });
});

describe("parseArgs", () => {
  it("reads floats, symbols, strings, booleans, lists and rings", () => {
    expect(parseArgs('{note: (ring 52.0, 55.0, 59.0), amp: 0.05, cutoff: 90, wave: :saw, path: "a, b", on: true, xs: [1, 2]}')).toEqual({
      note: [52, 55, 59],
      amp: 0.05,
      cutoff: 90,
      wave: ":saw",
      path: "a, b",
      on: true,
      xs: [1, 2],
    });
  });

  it("reads Ruby hash-rocket keys", () => {
    expect(parseArgs("{:n=>3}")).toEqual({ n: 3 });
  });

  it("returns nothing for no hash", () => {
    expect(parseArgs(undefined)).toEqual({});
    expect(parseArgValue("(ring)")).toEqual([]);
  });
});

describe("noteNameToMidi", () => {
  it("follows Sonic Pi (:c4 is 60)", () => {
    expect(noteNameToMidi(":c4")).toBe(60);
    expect(noteNameToMidi(":e3")).toBe(52);
    expect(noteNameToMidi(":fs4")).toBe(66);
    expect(noteNameToMidi(":eb3")).toBe(51);
    expect(noteNameToMidi(":a")).toBe(69);
    expect(noteNameToMidi(":rest")).toBeUndefined();
  });
});

describe("parseSound", () => {
  it("reads a synth note and adds up its envelope", () => {
    expect(parseSound("synth :beep, {note: 60.0, amp: 0.03, attack: 0.05, decay: 0.025, release: 0.5}")).toEqual({
      kind: "synth",
      synth: "beep",
      notes: [60],
      duration: 0.575,
      amp: 0.03,
    });
  });

  it("reads a chord sent as a ring", () => {
    const s = parseSound("synth :piano, {note: (ring 52.0, 55.0, 59.0), amp: 0.05, sustain: 0.1, release: 0.15}");
    expect(s).toMatchObject({ kind: "synth", synth: "piano", notes: [52, 55, 59], amp: 0.05 });
    expect(s?.kind === "synth" && s.duration).toBeCloseTo(0.25);
  });

  it("gives a rest no notes", () => {
    expect(parseSound("synth :piano, {note: :rest}")).toMatchObject({ notes: [] });
  });

  it("defaults release to 1 and amp to 1, and honours duration:", () => {
    expect(parseSound("synth :fm, {note: 40.0}")).toMatchObject({ duration: 1, amp: 1 });
    expect(parseSound("synth :fm, {note: 40.0, duration: 2.5}")).toMatchObject({ duration: 2.5 });
    expect(parseSound("synth :fm, {note: :e2}")).toMatchObject({ notes: [40] });
  });

  it("reads a sample as its file name, with or without opts", () => {
    expect(parseSound('sample "~/.local/opt/sonic-pi/etc/samples",\n           "bd_haus.flac", {amp: 0.1}')).toEqual({
      kind: "sample",
      sample: "bd_haus",
      amp: 0.1,
    });
    expect(parseSound('sample "/x/samples",\n           "loop_amen.flac"')).toEqual({ kind: "sample", sample: "loop_amen", amp: 1 });
  });

  it("skips sounds the server dropped and anything else", () => {
    expect(parseSound("!! Out of time, skipping: synth :beep, {note: 60.0}")).toBeUndefined();
    expect(parseSound("control node 1234, {note: 62.0}")).toBeUndefined();
    expect(parseSound('"hello"')).toBeUndefined();
  });
});

describe("parseCue", () => {
  it("reads cue, sync and synced by their message type", () => {
    expect(parseCue(4, "cue :tick, {:n=>3}")).toEqual({ kind: "cue", name: "tick" });
    expect(parseCue(6, "sync :tick")).toEqual({ kind: "sync", name: "tick" });
    expect(parseCue(5, 'synced "/{cue,set,live_loop}/tick" ')).toEqual({ kind: "synced", name: "tick" });
    expect(parseCue(4, 'cue "/osc/beat"')).toEqual({ kind: "cue", name: "beat" });
  });

  it("ignores other types", () => {
    expect(parseCue(0, "cue :tick")).toBeUndefined();
    expect(parseCue(1, '"hello"')).toBeUndefined();
  });
});

describe("multiMessageEntries", () => {
  it("pairs up types and texts", () => {
    const args = [1, ":live_loop_follow", "0.5", 4, 5, 'synced "/{cue,set,live_loop}/tick" ', 0, "synth :beep, {note: 72.0}", 1, '"hello"', 6, "sync :tick"];
    expect(multiMessageEntries(args)).toEqual([
      [5, 'synced "/{cue,set,live_loop}/tick" '],
      [0, "synth :beep, {note: 72.0}"],
      [1, '"hello"'],
      [6, "sync :tick"],
    ]);
  });
});
