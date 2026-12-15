// Pure helpers for the Sonic Pi Visuals panel: time and pitch layout, note
// names, activity traces and labels. No DOM here, so the unit tests can
// import this module directly.

export const NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
export const SPARK = ["▁", "▂", "▄", "▆", "█"];

/** `E3` for 52 (Sonic Pi's `:c4` is 60). */
export function noteName(midi) {
  const n = Math.round(midi);
  return `${NOTE_NAMES[((n % 12) + 12) % 12]}${Math.floor(n / 12) - 1}`;
}

export function isBlackKey(midi) {
  return [1, 3, 6, 8, 10].includes(((Math.round(midi) % 12) + 12) % 12);
}

/** x for time `t` in a view that ends at `now` and shows `windowMs`. */
export function timeToX(t, now, windowMs, left, width) {
  return left + width * (1 - (now - t) / windowMs);
}

/** When an event stops being drawn: notes last their duration, the rest a moment. */
export function eventEnd(ev) {
  return ev.k === "note" ? ev.t + ev.dur : ev.t;
}

/** Events that overlap the window ending at `now`. */
export function inWindow(events, now, windowMs) {
  const from = now - windowMs;
  return events.filter((ev) => eventEnd(ev) >= from && ev.t <= now);
}

/**
 * The pitch range to draw: every note in view plus a margin, at least
 * `minSpan` semitones, and whole octaves from C so the keyboard reads well.
 */
export function pitchRange(events, minSpan = 24) {
  let lo = Infinity;
  let hi = -Infinity;
  for (const ev of events) {
    if (ev.k !== "note") continue;
    for (const n of ev.notes) {
      lo = Math.min(lo, n);
      hi = Math.max(hi, n);
    }
  }
  if (!Number.isFinite(lo)) {
    lo = 48;
    hi = 72;
  }
  lo = Math.floor(lo) - 2;
  hi = Math.ceil(hi) + 2;
  if (hi - lo < minSpan) {
    const mid = (lo + hi) / 2;
    lo = Math.round(mid - minSpan / 2);
    hi = lo + minSpan;
  }
  lo = Math.max(0, Math.floor(lo / 12) * 12);
  hi = Math.min(127, Math.ceil((hi + 1) / 12) * 12 - 1);
  return { lo, hi };
}

/** The pitches played in view, highest first: the rows of a folded piano roll. */
export function foldedPitches(events) {
  const set = new Set();
  for (const ev of events) {
    if (ev.k === "note") for (const n of ev.notes) set.add(Math.round(n));
  }
  return [...set].sort((a, b) => b - a);
}

/**
 * The piano roll's rows, highest pitch first. Every semitone of the range
 * when each row gets at least `minRowPx`; otherwise only the pitches played
 * (folded), as a DAW does when space is short.
 */
export function pianoRows(events, heightPx, minRowPx = 5) {
  const { lo, hi } = pitchRange(events);
  if (heightPx / (hi - lo + 1) >= minRowPx) {
    const rows = [];
    for (let m = hi; m >= lo; m--) rows.push(m);
    return { rows, folded: false };
  }
  const played = foldedPitches(events);
  return { rows: played.length ? played : [72, 67, 64, 60], folded: true };
}

/** A gap between time ticks that gives about six of them. */
export function tickStep(windowMs) {
  for (const step of [500, 1000, 2000, 5000, 10000, 15000, 30000]) {
    if (windowMs / step <= 8) return step;
  }
  return 60000;
}

/** `▁▂▆▁▄▁▆▁`: how much a thread played in each of `steps` slices of `stepMs`, oldest first. */
export function activityTrace(times, now, steps = 8, stepMs = 500) {
  const counts = new Array(steps).fill(0);
  for (const t of times) {
    const age = now - t;
    if (age < 0 || age >= steps * stepMs) continue;
    counts[steps - 1 - Math.floor(age / stepMs)]++;
  }
  const max = Math.max(1, ...counts);
  return counts.map((c) => (c === 0 ? SPARK[0] : SPARK[Math.max(1, Math.round((c / max) * (SPARK.length - 1)))])).join("");
}

/** `1m 03s`, `12s`, `0.4s`. */
export function formatDuration(ms) {
  if (ms < 10000) return `${(Math.max(0, ms) / 1000).toFixed(1)}s`;
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return `${m}m ${String(s % 60).padStart(2, "0")}s`;
}

/** What a thread is doing, for the Process view. */
export function threadState(th, now, recentMs = 1500) {
  if (th.state === "stopped") return { icon: "■", label: "stopped", cls: "stopped" };
  if (th.state === "waiting") return { icon: "⏸", label: `waiting for :${th.waitingFor ?? "?"}`, cls: "waiting" };
  if (now - th.lastT <= recentMs) return { icon: "●", label: "playing", cls: "playing" };
  return { icon: "○", label: "idle", cls: "idle" };
}

/** `⟳ keys`, `⇉ once`, `▶ run 2`. */
export function threadLabel(th) {
  const icon = th.kind === "live_loop" ? "⟳" : th.kind === "thread" ? "⇉" : "▶";
  return `${icon} ${th.name}`;
}

/** Lanes to draw: threads with something in view or still going, in order of appearance. */
export function lanesFor(threads, events) {
  const seen = new Set(events.map((ev) => ev.th).filter(Boolean));
  return threads.filter((th) => seen.has(th.key) || th.state !== "stopped").sort((a, b) => a.order - b.order);
}

/** Sample names in view, in order of first appearance, at most `max` (the rest share "other"). */
export function sampleRows(events, max = 6) {
  const names = [];
  for (const ev of events) {
    if (ev.k === "sample" && !names.includes(ev.sample)) names.push(ev.sample);
  }
  if (names.length <= max) return names;
  return [...names.slice(0, max - 1), "other"];
}

/**
 * Pairs of a cue (or a live_loop going round) and a `synced` it woke in
 * another thread, within `slackMs` of each other.
 */
export function cuePairs(events, slackMs = 250) {
  const cues = events.filter((ev) => (ev.k === "cue" && ev.cue === "cue") || ev.k === "iter");
  const pairs = [];
  for (const ev of events) {
    if (ev.k !== "cue" || ev.cue !== "synced") continue;
    let best;
    for (const c of cues) {
      if (c.th === ev.th) continue;
      const name = c.k === "iter" ? c.th.replace(/^live_loop:/, "") : c.name;
      if (name !== ev.name || Math.abs(c.t - ev.t) > slackMs) continue;
      if (!best || Math.abs(c.t - ev.t) < Math.abs(best.t - ev.t)) best = c;
    }
    if (best) pairs.push({ from: best, to: ev });
  }
  return pairs;
}

/** Spans a thread spent waiting in `sync`: from each sync to the next synced (or now). */
export function waitSpans(events, now) {
  const open = new Map();
  const spans = [];
  for (const ev of events) {
    if (ev.k !== "cue") continue;
    if (ev.cue === "sync") open.set(ev.th, ev);
    else if (ev.cue === "synced" && open.has(ev.th)) {
      spans.push({ th: ev.th, from: open.get(ev.th).t, to: ev.t, name: ev.name });
      open.delete(ev.th);
    }
  }
  for (const [th, ev] of open) spans.push({ th, from: ev.t, to: now, name: ev.name, open: true });
  return spans;
}

/** One line describing an event, for tooltips. */
export function describeEvent(ev, threadName) {
  const who = threadName ?? ev.th ?? "";
  switch (ev.k) {
    case "note":
      return `${who} · synth :${ev.synth} · ${ev.notes.map(noteName).join(" ")} · ${(ev.dur / 1000).toFixed(2)}s · amp ${ev.amp}`;
    case "sample":
      return `${who} · sample :${ev.sample} · amp ${ev.amp}`;
    case "cue":
      return ev.cue === "cue" ? `${who} cued :${ev.name}` : ev.cue === "sync" ? `${who} waits for :${ev.name}` : `${who} got :${ev.name}`;
    case "iter":
      return `${who} went round`;
    case "run":
      return `Run ${ev.job} started · ${ev.label}`;
    case "end":
      return `Run ${ev.job} ended`;
    case "error":
      return `Run ${ev.job} error · ${ev.text}`;
    default:
      return who;
  }
}

/**
 * Why a run's sounds are missing when its code turned Sonic Pi's sound
 * logging off, as parts: strings, `{ code }` and `{ where, job }` (the
 * line, which the Process view makes a link). `long` is for the empty
 * panel, which names the run and says what to change.
 */
export function debugOffHint(run, long = false) {
  const off = run.debugOff;
  if (!off) return [];
  const at = off.where ? [" (", { where: off.where, job: run.job }, ")"] : [];
  const code = { code: off.statement };
  if (off.statement === "use_debug false") {
    return long
      ? [`Run ${run.job} has `, code, ...at, ", which stops Sonic Pi logging its sounds, so there is nothing to draw. Remove it, or use ", { code: "use_debug true" }, ", and run again."]
      : [code, ...at, " stops Sonic Pi logging sounds, so this run's notes and samples can't be shown."];
  }
  return long
    ? [`Run ${run.job} plays inside `, code, ...at, ", which stops Sonic Pi logging those sounds, so there is nothing to draw. Move them out of that block to see them."]
    : ["Sounds inside ", code, ...at, " aren't logged, so they can't be shown."];
}

/**
 * What the empty panel says, as parts, or undefined when there is
 * something to draw. A run whose code turned logging off leaves the
 * Timeline and Piano roll blank; the Process tab shows its runs instead.
 */
export function emptyMessage({ events, threads, runs, connected, tab }) {
  if (!events.length && !threads.length) {
    return [
      connected
        ? "Run some Sonic Pi code (F5) to see its timeline, threads and piano roll here."
        : "Not connected to Sonic Pi. Connect, then run some code to see it here.",
    ];
  }
  if (tab === "process") return undefined;
  const latest = runs[0];
  if (!latest?.debugOff) return undefined;
  if (events.some((ev) => ev.k === "note" || ev.k === "sample")) return undefined;
  return debugOffHint(latest, true);
}
