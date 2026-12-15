/**
 * Parse what the Sonic Pi server logs while code plays into musical events:
 * which thread played which notes or samples, and where threads cue and
 * sync. The server sends each `/log/multi_message` when its sounds play
 * (after the schedule-ahead wait), so arrival time is the time you hear.
 *
 * Message formats (spider-server.rb and lang/sound.rb, Sonic Pi 4 and 5):
 *   /log/multi_message [jobId, threadName.inspect, runtime, n, (type, text)×n]
 *   synth :piano, {note: (ring 52.0, 55.0, 59.0), amp: 0.05, release: 0.15}
 *   sample "~/sonic-pi/etc/samples",\n           "bd_haus.flac", {amp: 0.1}
 *   cue :tick, {:n=>3}   (type 4)   synced "/{cue,set,live_loop}/tick"  (5)
 *   sync :tick           (type 6)   puts output                         (1)
 */

export type ThreadKind = "main" | "live_loop" | "thread";

/** The thread a log message came from. */
export interface ThreadRef {
  /** Stable across runs for named threads; one per run for a run's main thread. */
  readonly key: string;
  readonly kind: ThreadKind;
  /** `keys` for `live_loop :keys`, `run 3` for run 3's main thread. */
  readonly name: string;
}

export type ArgValue = number | string | boolean | ArgValue[];

export interface SynthSound {
  readonly kind: "synth";
  readonly synth: string;
  /** MIDI note numbers; empty for a rest. */
  readonly notes: number[];
  /** attack + decay + sustain + release, in seconds (already BPM-scaled). */
  readonly duration: number;
  readonly amp: number;
}

export interface SampleSound {
  readonly kind: "sample";
  /** The sample's file name without its extension, e.g. `bd_haus`. */
  readonly sample: string;
  readonly amp: number;
}

export type Sound = SynthSound | SampleSound;

export type CueKind = "cue" | "sync" | "synced";

export interface CueMark {
  readonly kind: CueKind;
  /** The cue's last path segment, e.g. `tick` for `:tick` or `/live_loop/tick`. */
  readonly name: string;
}

/** Multi-message entry types (runtime.rb `__enqueue_multi_message`). */
export const MESSAGE_TYPE = {
  plain: 0,
  user: 1,
  cue: 4,
  synced: 5,
  sync: 6,
} as const;

const DEFAULT_RELEASE = 1;
const MAX_DURATION = 16;

/** The thread named by a multi-message's (Ruby-inspected) thread name. */
export function parseThreadName(raw: string, jobId: number): ThreadRef {
  const name = raw.trim();
  const main: ThreadRef = { key: `run:${jobId}`, kind: "main", name: `run ${jobId}` };
  if (name === "" || name === '""' || name === "nil") return main;
  let bare = name;
  if (bare.startsWith(":")) bare = bare.slice(1);
  else if (bare.length >= 2 && bare.startsWith('"') && bare.endsWith('"')) bare = bare.slice(1, -1);
  if (!bare) return main;
  const loop = /^live_loop_(.+)$/.exec(bare);
  if (loop) return { key: `live_loop:${loop[1]}`, kind: "live_loop", name: loop[1] };
  return { key: `thread:${bare}`, kind: "thread", name: bare };
}

/** Split `a, b, (c, d), "e, f"` at its top-level commas. */
function splitTopLevel(s: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote = false;
  let start = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quote) {
      if (c === "\\") i++;
      else if (c === '"') quote = false;
    } else if (c === '"') quote = true;
    else if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") depth--;
    else if (c === "," && depth === 0) {
      parts.push(s.slice(start, i).trim());
      start = i + 1;
    }
  }
  const last = s.slice(start).trim();
  if (last) parts.push(last);
  return parts;
}

/** One value as `arg_h_pp` prints it: a float, `:sym`, `"str"`, list or ring. */
export function parseArgValue(raw: string): ArgValue {
  const s = raw.trim();
  if (/^-?\d+(\.\d+)?(e-?\d+)?$/i.test(s)) return Number(s);
  if (s === "true") return true;
  if (s === "false") return false;
  if (s.startsWith(":")) return s;
  if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) return s.slice(1, -1);
  const list = /^\[([\s\S]*)\]$/.exec(s) ?? /^\((?:ring|ramp|spread)?\s*([\s\S]*)\)$/.exec(s);
  if (list) return list[1].trim() ? splitTopLevel(list[1]).map(parseArgValue) : [];
  return s;
}

/** The `{key: value, …}` hash printed after a synth or sample. */
export function parseArgs(raw: string | undefined): Record<string, ArgValue> {
  const args: Record<string, ArgValue> = {};
  if (!raw) return args;
  const body = raw.trim().replace(/^\{/, "").replace(/\}$/, "");
  for (const part of splitTopLevel(body)) {
    const m = /^:?([a-z_][a-z0-9_]*)(?::|\s*=>)\s*([\s\S]*)$/i.exec(part);
    if (m) args[m[1]] = parseArgValue(m[2]);
  }
  return args;
}

const NOTE_OFFSETS: Record<string, number> = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 };

/** MIDI number for a note name like `:e3` or `:fs4` (Sonic Pi: `:c4` is 60). */
export function noteNameToMidi(name: string): number | undefined {
  const m = /^:?([a-g])(s|b|#|f)?(-?\d+)?$/i.exec(name.trim());
  if (!m) return undefined;
  const accidental = m[2]?.toLowerCase();
  const shift = accidental === "s" || accidental === "#" ? 1 : accidental === "b" || accidental === "f" ? -1 : 0;
  const octave = m[3] === undefined ? 4 : Number(m[3]);
  return 12 * (octave + 1) + NOTE_OFFSETS[m[1].toLowerCase()] + shift;
}

function toNotes(value: ArgValue | undefined): number[] {
  if (value === undefined) return [];
  if (Array.isArray(value)) return value.flatMap(toNotes);
  if (typeof value === "number") return Number.isFinite(value) ? [value] : [];
  if (typeof value === "string") {
    if (value === ":rest" || value === ":r" || value === "nil") return [];
    const midi = noteNameToMidi(value);
    return midi === undefined ? [] : [midi];
  }
  return [];
}

const num = (v: ArgValue | undefined, fallback: number): number =>
  typeof v === "number" && Number.isFinite(v) ? v : fallback;

/** A sound from one plain log entry, or undefined for anything else. */
export function parseSound(text: string): Sound | undefined {
  const t = text.trim();
  if (t.startsWith("!!")) return undefined; // "!! Out of time, skipping: …"

  const synth = /^synth\s+:([^\s,]+),?\s*(\{[\s\S]*\})?$/.exec(t);
  if (synth) {
    const args = parseArgs(synth[2]);
    const notes = toNotes(args.note);
    const duration =
      args.duration !== undefined
        ? num(args.duration, DEFAULT_RELEASE)
        : num(args.attack, 0) + num(args.decay, 0) + num(args.sustain, 0) + num(args.release, DEFAULT_RELEASE);
    return {
      kind: "synth",
      synth: synth[1],
      notes,
      duration: Math.min(Math.max(duration, 0.02), MAX_DURATION),
      amp: num(args.amp, 1),
    };
  }

  const sample =
    /^sample\s+"([^"]*)",\s*"([^"]*)"(?:,\s*(\{[\s\S]*\}))?$/.exec(t) ??
    /^sample\s+"([^"]*)"()(?:,\s*(\{[\s\S]*\}))?$/.exec(t);
  if (sample) {
    const file = sample[2] || sample[1];
    const base = file.split(/[\\/]/).pop() ?? file;
    const args = parseArgs(sample[3]);
    return { kind: "sample", sample: base.replace(/\.[a-z0-9]+$/i, ""), amp: num(args.amp, 1) };
  }
  return undefined;
}

/** `:tick`, `"/cue/tick"` or `"/{cue,set,live_loop}/tick"` → `tick`. */
function cueName(raw: string): string {
  let s = raw.trim();
  if (s.startsWith(":")) s = s.slice(1);
  s = s.replace(/^"|"$/g, "");
  const parts = s.split("/").filter(Boolean);
  return parts.length ? parts[parts.length - 1] : s;
}

/** A cue, sync or synced entry, from its multi-message type and text. */
export function parseCue(type: number, text: string): CueMark | undefined {
  const t = text.trim();
  if (type === MESSAGE_TYPE.cue) {
    const m = /^(?:cue|set)\s+(:[^\s,]+|"[^"]*")/.exec(t);
    return m ? { kind: "cue", name: cueName(m[1]) } : undefined;
  }
  if (type === MESSAGE_TYPE.sync) {
    const m = /^sync\s+(:[^\s,]+|"[^"]*")/.exec(t);
    return m ? { kind: "sync", name: cueName(m[1]) } : undefined;
  }
  if (type === MESSAGE_TYPE.synced) {
    const m = /^synced\s+(:[^\s,]+|"[^"]*")/.exec(t);
    return m ? { kind: "synced", name: cueName(m[1]) } : undefined;
  }
  return undefined;
}

/** The entries of a `/log/multi_message`: [type, text] pairs. */
export function multiMessageEntries(args: unknown[]): Array<[number, string]> {
  const count = Number(args[3]);
  const entries: Array<[number, string]> = [];
  for (let i = 0; i < count; i++) {
    const type = Number(args[4 + i * 2]);
    const text = args[5 + i * 2];
    if (typeof text === "string" && Number.isFinite(type)) entries.push([type, text]);
  }
  return entries;
}
