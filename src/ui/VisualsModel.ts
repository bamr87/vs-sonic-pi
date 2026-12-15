import { OscMessage } from "../types/osc.js";
import { parseServerError } from "../commands/RunRegistry.js";
import { errorSummary } from "./RunEffects.js";
import {
  MESSAGE_TYPE,
  ThreadKind,
  ThreadRef,
  multiMessageEntries,
  parseCue,
  parseSound,
  parseThreadName,
} from "./MusicEvents.js";

/**
 * What the Visuals panel draws, kept on the extension side so the panel can
 * be opened at any time and still show the last minute. Times are epoch
 * milliseconds at which a sound was heard.
 */
export type VisualEvent =
  | { k: "note"; t: number; th: string; synth: string; notes: number[]; dur: number; amp: number }
  | { k: "sample"; t: number; th: string; sample: string; amp: number }
  | { k: "cue"; t: number; th: string; cue: "cue" | "sync" | "synced"; name: string }
  | { k: "iter"; t: number; th: string }
  | { k: "run"; t: number; job: number; label: string }
  | { k: "end"; t: number; job: number }
  | { k: "error"; t: number; job: number; text: string };

export type ThreadState = "running" | "waiting" | "stopped";

export interface ThreadInfo {
  key: string;
  kind: ThreadKind;
  name: string;
  job: number;
  /** Order of first appearance: the panel colours threads by it. */
  order: number;
  state: ThreadState;
  /** The cue a waiting thread is syncing on. */
  waitingFor?: string;
  iterations: number;
  sounds: number;
  firstT: number;
  lastT: number;
  /** The last thing it played, e.g. `synth :piano E3 G3 B3` or `sample :bd_haus`. */
  last?: string;
  /** Where its code is, as the server named it (workspace and 1-based line). */
  workspace?: string;
  line?: number;
}

export interface RunInfo {
  job: number;
  workspace: string;
  label: string;
  startedT: number;
  endedT?: number;
  error?: string;
  /** Where its code turns sound logging off, when this window sent it. */
  debugOff?: DebugOff;
}

/**
 * A line that stops Sonic Pi logging sounds. The server tells the editor
 * about a note or sample only by logging it, so the panel cannot show
 * sounds played after `use_debug false` or inside `with_debug false`.
 */
export interface DebugOff {
  statement: "use_debug false" | "with_debug false";
  /** 1-based line in the code that ran, as the server counts lines. */
  line: number;
}

/** A cue in one thread that another thread synced on. */
export interface CueLink {
  from: string;
  to: string;
  name: string;
  count: number;
  lastT: number;
}

export interface VisualsSnapshot {
  now: number;
  events: VisualEvent[];
  threads: ThreadInfo[];
  runs: RunInfo[];
  links: CueLink[];
}

/** How long events are kept, and at most how many. */
export const HISTORY_MS = 60_000;
const MAX_EVENTS = 6000;
const MAX_THREADS = 64;
const MAX_RUNS = 24;
const MAX_CUE_NAMES = 256;
const MAX_LINKS = 128;
/** A synced counts as caused by a cue this close to it in time. */
const LINK_WINDOW_MS = 250;
/** How many workspaces' code is remembered until its run starts. */
const MAX_CODES = 32;

const DEBUG_OFF = /^\s*(use_debug|with_debug)\s*\(?\s*false\b/;

/**
 * Where `code` turns sound logging off, or undefined. A `use_debug false`
 * hides everything after it, so it wins over an earlier `with_debug false`
 * block. Comment lines and `=begin`…`=end` blocks are skipped.
 */
export function findDebugOff(code: string): DebugOff | undefined {
  let block: DebugOff | undefined;
  let inComment = false;
  const lines = code.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (inComment) {
      if (/^=end\b/.test(line)) inComment = false;
      continue;
    }
    if (/^=begin\b/.test(line)) {
      inComment = true;
      continue;
    }
    const m = DEBUG_OFF.exec(line);
    if (!m) continue;
    if (m[1] === "use_debug") return { statement: "use_debug false", line: i + 1 };
    block ??= { statement: "with_debug false", line: i + 1 };
  }
  return block;
}

const NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];

/** `E3` for 52; Sonic Pi's `:c4` is 60. */
export function midiToName(midi: number): string {
  const n = Math.round(midi);
  return `${NOTE_NAMES[((n % 12) + 12) % 12]}${Math.floor(n / 12) - 1}`;
}

/** `run-effects-demo.spi` or `demo.spi:10-13` from a workspace name. */
export function runLabel(workspace: string): string {
  const base = workspace.split(/[\\/]/).pop() ?? workspace;
  return base || workspace || "untitled";
}

export class VisualsModel {
  private _events: VisualEvent[] = [];
  private _pending: VisualEvent[] = [];
  private readonly _threads = new Map<string, ThreadInfo>();
  private readonly _runs = new Map<number, RunInfo>();
  private readonly _links = new Map<string, CueLink>();
  /** Per job: epoch ms of its runtime 0, from the earliest-arriving message. */
  private readonly _epochs = new Map<number, number>();
  /** The latest cue of each name, for linking it to the threads it wakes. */
  private readonly _lastCue = new Map<string, { th: string; t: number }>();
  /** Per workspace: where the code last sent under it turns logging off. */
  private readonly _debugOff = new Map<string, DebugOff>();
  private _order = 0;
  private _changed = false;

  /** Whether threads, runs or links changed since the last `drain()`. */
  get changed(): boolean {
    return this._changed;
  }

  handleMessage(msg: OscMessage, now = Date.now()): void {
    switch (msg.address) {
      case "/log/multi_message":
        this._multiMessage(msg.args, now);
        break;
      case "/incoming/osc":
        this._incoming(msg.args, now);
        break;
      case "/run/started": {
        const job = Number(msg.args[0]);
        const workspace = String(msg.args[1] ?? "");
        if (!Number.isFinite(job)) return;
        const debugOff = this._debugOff.get(workspace);
        this._runs.set(job, { job, workspace, label: runLabel(workspace), startedT: now, ...(debugOff ? { debugOff } : {}) });
        this._trimRuns();
        this._push({ k: "run", t: now, job, label: runLabel(workspace) });
        this._changed = true;
        break;
      }
      case "/run/ended": {
        const job = Number(msg.args[0]);
        const run = this._runs.get(job);
        if (run && run.endedT === undefined) run.endedT = now;
        for (const th of this._threads.values()) {
          if (th.job === job) this._stop(th);
        }
        this._push({ k: "end", t: now, job });
        this._changed = true;
        break;
      }
      case "/runs/all-completed":
        this.stopAll(now);
        break;
      case "/live_loop/scope": {
        const [job, name, workspace, line] = msg.args;
        if (typeof name !== "string") return;
        // A later run that redefines a loop names itself here, but the loop
        // keeps running in the job that started it: keep that job.
        const th = this._thread({ key: `live_loop:${name}`, kind: "live_loop", name }, Number(job), now, false);
        th.workspace = String(workspace ?? "");
        th.line = Number(line);
        if (th.state === "stopped") th.state = "running";
        this._changed = true;
        break;
      }
      case "/live_loop/scope-ended": {
        const th = this._threads.get(`live_loop:${String(msg.args[1])}`);
        if (th) {
          this._stop(th);
          this._changed = true;
        }
        break;
      }
      case "/error":
      case "/syntax_error": {
        const err = parseServerError(msg);
        if (!err) return;
        const text = errorSummary(err.description);
        const run = this._runs.get(err.jobId);
        if (run) run.error = text;
        this._push({ k: "error", t: now, job: err.jobId, text });
        this._changed = true;
        break;
      }
    }
  }

  /**
   * Code about to be sent under `workspace`. Its run picks up whether it
   * turns sound logging off when the server reports it started.
   */
  runCode(workspace: string, code: string): void {
    this._debugOff.delete(workspace);
    const off = findDebugOff(code);
    if (!off) return;
    this._debugOff.set(workspace, off);
    if (this._debugOff.size > MAX_CODES) {
      const oldest = this._debugOff.keys().next().value;
      if (oldest !== undefined) this._debugOff.delete(oldest);
    }
  }

  /** Everything the panel needs to draw from scratch. */
  snapshot(now = Date.now()): VisualsSnapshot {
    this._trim(now);
    this._pending = [];
    this._changed = false;
    return {
      now,
      events: [...this._events],
      threads: this.threads(),
      runs: [...this._runs.values()].sort((a, b) => b.startedT - a.startedT),
      links: [...this._links.values()],
    };
  }

  /** Events since the last snapshot or drain. */
  drain(): VisualEvent[] {
    const out = this._pending;
    this._pending = [];
    return out;
  }

  /** Threads, runs and links, after a change; clears `changed`. */
  state(): Omit<VisualsSnapshot, "events" | "now"> {
    this._changed = false;
    return {
      threads: this.threads(),
      runs: [...this._runs.values()].sort((a, b) => b.startedT - a.startedT),
      links: [...this._links.values()],
    };
  }

  threads(): ThreadInfo[] {
    return [...this._threads.values()].sort((a, b) => a.order - b.order);
  }

  thread(key: string): ThreadInfo | undefined {
    return this._threads.get(key);
  }

  run(job: number): RunInfo | undefined {
    return this._runs.get(job);
  }

  /** Nothing plays any more (Stop, disconnect, all runs completed). */
  stopAll(now = Date.now()): void {
    for (const th of this._threads.values()) this._stop(th);
    for (const run of this._runs.values()) {
      if (run.endedT === undefined) run.endedT = now;
    }
    this._changed = true;
  }

  /** Forget everything (the panel's Clear button). */
  clear(): void {
    this._events = [];
    this._pending = [];
    this._threads.clear();
    this._runs.clear();
    this._links.clear();
    this._lastCue.clear();
    this._epochs.clear();
    this._order = 0;
    this._changed = true;
  }

  private _multiMessage(args: unknown[], now: number): void {
    const job = Number(args[0]);
    const runtime = Number(args[2]);
    if (!Number.isFinite(job)) return;
    const t = this._time(job, runtime, now);
    const ref = parseThreadName(String(args[1] ?? ""), job);
    const th = this._thread(ref, job, now);
    th.lastT = Math.max(th.lastT, t);
    if (th.state === "stopped") th.state = "running";

    for (const [type, text] of multiMessageEntries(args)) {
      if (type === MESSAGE_TYPE.plain) {
        const sound = parseSound(text);
        if (!sound) continue;
        if (sound.kind === "synth") {
          if (!sound.notes.length) continue; // a rest
          th.sounds++;
          th.last = `synth :${sound.synth} ${sound.notes.map(midiToName).join(" ")}`;
          this._push({ k: "note", t, th: ref.key, synth: sound.synth, notes: sound.notes, dur: sound.duration * 1000, amp: sound.amp });
        } else {
          th.sounds++;
          th.last = `sample :${sound.sample}`;
          this._push({ k: "sample", t, th: ref.key, sample: sound.sample, amp: sound.amp });
        }
        this._changed = true;
        continue;
      }
      const cue = parseCue(type, text);
      if (!cue) continue;
      this._push({ k: "cue", t, th: ref.key, cue: cue.kind, name: cue.name });
      if (cue.kind === "cue") {
        this._setLastCue(cue.name, ref.key, t);
      } else if (cue.kind === "sync") {
        th.state = "waiting";
        th.waitingFor = cue.name;
      } else {
        th.state = "running";
        th.waitingFor = undefined;
        this._link(cue.name, ref.key, t);
      }
      this._changed = true;
    }
  }

  /** `/incoming/osc [time, id, address, args]`: each live_loop cues its name every time round. */
  private _incoming(args: unknown[], now: number): void {
    const loop = /^\/live_loop\/(.+)$/.exec(String(args[2] ?? ""));
    if (!loop) return;
    const th = this._threads.get(`live_loop:${loop[1]}`);
    if (!th) return;
    th.iterations++;
    if (th.state === "stopped") th.state = "running";
    this._setLastCue(loop[1], th.key, now);
    this._push({ k: "iter", t: now, th: th.key });
    this._changed = true;
  }

  private _setLastCue(name: string, th: string, t: number): void {
    this._lastCue.delete(name);
    this._lastCue.set(name, { th, t });
    if (this._lastCue.size > MAX_CUE_NAMES) {
      const oldest = this._lastCue.keys().next().value;
      if (oldest !== undefined) this._lastCue.delete(oldest);
    }
  }

  private _link(name: string, to: string, t: number): void {
    const cue = this._lastCue.get(name);
    if (!cue || cue.th === to || Math.abs(t - cue.t) > LINK_WINDOW_MS) return;
    const key = `${cue.th}\n${name}\n${to}`;
    const link = this._links.get(key);
    if (link) {
      link.count++;
      link.lastT = t;
    } else {
      this._links.set(key, { from: cue.th, to, name, count: 1, lastT: t });
      if (this._links.size > MAX_LINKS) {
        const stalest = [...this._links.entries()].sort((a, b) => a[1].lastT - b[1].lastT)[0];
        this._links.delete(stalest[0]);
      }
    }
  }

  /**
   * When a job's `runtime` happened, in epoch ms. Messages arrive when their
   * sounds play, a little late at worst, so the earliest arrival minus its
   * runtime is the best estimate of the job's start.
   */
  private _time(job: number, runtime: number, now: number): number {
    if (!Number.isFinite(runtime)) return now;
    const epoch = now - runtime * 1000;
    const known = this._epochs.get(job);
    const best = known === undefined ? epoch : Math.min(known, epoch);
    this._epochs.set(job, best);
    if (this._epochs.size > MAX_RUNS * 4) {
      const oldest = this._epochs.keys().next().value;
      if (oldest !== undefined) this._epochs.delete(oldest);
    }
    return best + runtime * 1000;
  }

  private _thread(ref: ThreadRef, job: number, now: number, adoptJob = true): ThreadInfo {
    let th = this._threads.get(ref.key);
    if (!th) {
      th = {
        key: ref.key,
        kind: ref.kind,
        name: ref.name,
        job,
        order: this._order++,
        state: "running",
        iterations: 0,
        sounds: 0,
        firstT: now,
        lastT: now,
      };
      this._threads.set(ref.key, th);
      this._trimThreads();
      this._changed = true;
    } else if (adoptJob && th.job !== job && Number.isFinite(job)) {
      // The same named thread started again by a later run.
      th.job = job;
    }
    return th;
  }

  private _stop(th: ThreadInfo): void {
    th.state = "stopped";
    th.waitingFor = undefined;
  }

  private _push(ev: VisualEvent): void {
    this._events.push(ev);
    this._pending.push(ev);
    if (this._events.length > MAX_EVENTS) this._events.splice(0, this._events.length - MAX_EVENTS);
    if (this._pending.length > MAX_EVENTS) this._pending.splice(0, this._pending.length - MAX_EVENTS);
  }

  private _trim(now: number): void {
    const cutoff = now - HISTORY_MS;
    let i = 0;
    while (i < this._events.length && this._events[i].t < cutoff) i++;
    if (i) this._events.splice(0, i);
  }

  private _trimThreads(): void {
    if (this._threads.size <= MAX_THREADS) return;
    const stopped = [...this._threads.values()]
      .filter((th) => th.state === "stopped")
      .sort((a, b) => a.lastT - b.lastT);
    const victims = stopped.length ? stopped : [...this._threads.values()].sort((a, b) => a.lastT - b.lastT);
    for (const th of victims.slice(0, this._threads.size - MAX_THREADS)) this._threads.delete(th.key);
  }

  private _trimRuns(): void {
    if (this._runs.size <= MAX_RUNS) return;
    const oldest = [...this._runs.values()].sort((a, b) => a.startedT - b.startedT);
    for (const run of oldest.slice(0, this._runs.size - MAX_RUNS)) this._runs.delete(run.job);
  }
}
