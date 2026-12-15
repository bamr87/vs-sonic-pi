# Visuals Panel

> `VisualsModel` and `VisualsView`, the **Sonic Pi Visuals** view in the bottom panel: a timeline of every thread with its notes, samples, loop iterations and cues; a process view of the runs and threads that are going; and a piano roll of the notes played.

**Modules:** `src/ui/MusicEvents.ts`, `src/ui/VisualsModel.ts`, `src/ui/VisualsView.ts`, `media/visuals/` (the webview: `visuals.js`, `render.js`, `visuals.css`)  
**Phase:** 3 (PRD FR-24)  
**Dependencies:** `ConnectionManager` (server messages), `RunRegistry` (where a thread's code is now), `ConfigManager` (Reduce Motion), `RunEffects` (`errorSummary`)

---

## Purpose

[Run effects](12-run-effects.md) show what plays in the code itself. The Visuals panel shows the same music as music: when each thread played, which notes, how threads wait for and wake each other, and what is running. It uses the server messages the Sonic Pi app uses for its log and cue views; nothing extra is asked of the server.

| Tab | What it shows |
|-----|---------------|
| **Timeline** | One lane per thread (`⟳` live_loop, `⇉` in_thread, `▶` a run's main thread), the last 5–60 seconds scrolling towards a "now" line. Notes are bars as long as their envelope, with their note names when there is room. Samples are diamonds, a loop going round is a thin line, a `cue` is a small triangle, and a thread waiting in `sync` is a dashed line. An arrow joins a cue (or a loop going round) to the `sync` it wakes. Run starts, ends and errors are marked across all lanes. |
| **Process** | Each run (file, running time, its error if any, and a note with a link to the line when its code turns sound logging off) with a table of its threads: state (playing, idle, waiting for `:cue`, stopped), iterations, sounds, a four-second activity trace, the last sound, and a link to the thread's code. Below it, the cues that woke other threads and how often. |
| **Piano roll** | Pitch against time with a keyboard down the side; the keys that are sounding light up in their thread's colour. Samples get a row each underneath. When the panel is too short for every semitone, the roll folds to the pitches played, as a DAW does. |

Each thread has one colour in all three tabs. Hovering over a mark describes it; clicking a lane, a note or a Process link opens the thread's code. The panel can be paused (what plays is still recorded) and cleared.

## Server Protocol

| Message | Arguments | Used for |
|---------|-----------|----------|
| `/log/multi_message` | `jobId, threadName.inspect, runtime, n, (type, text)×n` | Notes, samples, cues and syncs. Sent when the sounds play (after the schedule-ahead wait), so arrival time is the time you hear. |
| `/incoming/osc` | `time, id, address, args` | `/live_loop/<name>`: a loop going round (iterations). |
| `/live_loop/scope` | `jobId, name, workspace, line, scope` | A loop's code location (Sonic Pi 5). |
| `/live_loop/scope-ended` | `jobId, name` | A loop stopped (Sonic Pi 5). |
| `/run/started`, `/run/ended`, `/runs/all-completed` | `jobId, workspace` / `jobId` / – | Runs (Sonic Pi 5). |
| `/error`, `/syntax_error` | as in [Run Effects](12-run-effects.md) | The run's error. |

Multi-message entry types (`runtime.rb`): `0` plain (sounds), `1` user output (`puts`), `4` cue, `5` synced, `6` sync. Thread names arrive Ruby-inspected: `""` is a run's main thread, `:live_loop_keys` the loop `keys`, `:once` a named `in_thread`.

Sound texts, as `lang/sound.rb` prints them:

```text
synth :piano, {note: (ring 52.0, 55.0, 59.0), amp: 0.05, sustain: 0.1, release: 0.15}
synth :piano, {note: :rest}
sample "~/sonic-pi/etc/samples",
           "bd_haus.flac", {amp: 0.1}
!! Out of time, skipping: synth :beep, {note: 60.0}
```

Times and lengths in them are already BPM-scaled seconds. A note lasts `attack + decay + sustain + release` (`duration:` when given; release defaults to 1). Skipped sounds and rests are not drawn.

## Timing

`runtime` is the time since the job started, in virtual (scheduled) time. Each message is sent when its sound plays, a little late at worst, so for each job `VisualsModel` keeps the earliest `arrival − runtime` as the job's start and places a sound at `start + runtime`. Sounds in one job keep their exact spacing; across jobs they line up with what you hear. Loop iterations use the arrival time of their `/incoming/osc`, which is also sent when it happens.

## VisualsModel

Pure state, no VS Code API. It is fed every server message whether or not the panel is open, so opening the panel shows the last minute.

- **Events:** notes, samples, cues, iterations, run starts and ends, and errors, as plain objects; the last 60 seconds and at most 6,000 of them.
- **Threads:** keyed by name (`live_loop:keys`, `thread:once`, `run:3`), with kind, state, iterations, sound count, last sound, the job running them and the loop's code location. At most 64; stopped ones go first. A run that redefines a running loop names itself in `/live_loop/scope`, but the loop keeps running in the job that started it, so the model keeps that job.
- **States:** a `sync` makes a thread *waiting* until its `synced`; `/live_loop/scope-ended`, `/run/ended` (for the job's threads), `/runs/all-completed` and a disconnect make threads *stopped*. *Playing* and *idle* are worked out in the panel from the last sound.
- **Cue links:** a `synced` within 250 ms of the latest cue of the same name from another thread (a `cue`, or a loop going round for `sync :loopname`) counts as that cue waking it.
- **Logging off:** Sonic Pi tells the editor about a sound only by logging it, so nothing played after `use_debug false` or inside `with_debug false` reaches the panel. `runCode(workspace, code)` is given the code of each run this window sends; `findDebugOff` finds an uncommented `use_debug false` (or failing that, the first `with_debug false`), and the run that `/run/started` reports for that workspace carries it as `debugOff` (the statement and its 1-based line). Runs this window did not send (the Sonic Pi app's, `init.rb`) never get one, so the panel only explains what it knows.
- `snapshot()` returns everything; `drain()` the events since; `state()` the threads, runs and links after a change.

## VisualsView

A `WebviewViewProvider` for the view `sonicpi.visuals` in the panel container `sonicpiVisuals`.

1. The page (strict CSP: `default-src 'none'`, scripts by nonce and from `media/visuals/` only) posts `ready`; the view answers with `config` (Reduce Motion, connected) and a `snapshot`.
2. While the view is visible, new events go out in batches every 100 ms (`events`), and changed threads, runs and links as `state`. A hidden view gets nothing and a fresh snapshot when shown again.
3. Threads go out with `where` (`demo.spi:21`) and `canReveal`, worked out through `RunRegistry.resolve` (a loop) or `RunRegistry.resolveStart` (a run's main thread), so they follow edits made since the run.
4. Runs go out with their `debugOff` line's `where` and `canReveal`, worked out through `RunRegistry.resolve` in the same way. The view hands the code of every run (`RunRegistry.onDidStartRun`) to the model.
5. The page posts `reveal` (open a thread's code), `revealDebugOff` (open the line where a run turns logging off) and `clear`.

`Sonic Pi: Show Visuals` (`sonicpi.showVisuals`, also in the Controls view) focuses the view; given `"timeline"`, `"process"` or `"pianoRoll"`, it switches to that tab.

## The Page

`media/visuals/visuals.js` is an ES module; `render.js` holds its pure helpers (time and pitch layout, note names, activity traces, cue pairs, wait spans, descriptions), which the unit tests import directly. Drawing is on canvas with the theme's colours, read from CSS variables, including the extension's own `--vscode-sonicpi-liveLoopForeground`, and re-read when the theme changes. Threads take colours from the theme's chart colours in order of appearance.

The page animates with `requestAnimationFrame` only while something is running or still in view. With Reduce Motion on it redraws once a second instead. The Process tab is HTML and redraws at most four times a second, holding off while a pointer is down so clicks land. Its table is the text equivalent of the two canvases, which carry a summary as their `aria-label`. The tabs follow the ARIA tab pattern (arrow keys, Home, End). The chosen tab and time span are kept in the webview state.

## Sonic Pi 4

Sonic Pi 4 sends `/log/multi_message` and `/incoming/osc` the same way, so the timeline, piano roll and thread table work with it. Run rows, loop code links and stopped states need Sonic Pi 5's `/run/*` and `/live_loop/scope*` messages.

## Known Limits

- Sonic Pi logs the first sounds of the first loop of a run under the run's main thread, so a `▶ run N` lane can hold a few sounds that belong to a loop.
- An unnamed `in_thread` logs under the run's main thread.
- Sample lengths are not sent, so samples are marks, not bars.
- Sounds are not logged after `use_debug false` or inside `with_debug false`, so the panel cannot show them. When the latest run's code from this window does that and there is nothing to draw, the Timeline and Piano roll say so and name the line; the run's row in the Process tab carries the same note, with a link to the line.

## Testing

- `test/unit/MusicEvents.test.ts`: thread names, argument hashes (rings, lists, symbols, strings, hash rockets), note names, synth and sample texts, rests and skipped sounds, cue/sync/synced, multi-message entries.
- `test/unit/VisualsModel.test.ts`: the message sequence a real Sonic Pi 5.0.0 sent for three loops (one syncing on another's cue) and an `in_thread`: threads, sounds, iterations, timing, waiting, cue links, stopping, a redefined loop keeping its job, errors, history and bounds; finding `use_debug false` and `with_debug false` in code and giving it to the run sent under that workspace.
- `test/unit/VisualsView.test.ts`: the page and its CSP; config and snapshot on ready; batching; nothing while hidden; code locations and opening them (loops and a run's start); the Show Visuals command and tabs; Reduce Motion, connection and Clear; a run's logging-off line, its location and opening it.
- `test/unit/visualsRender.test.ts`: the page's pure helpers, including the folded piano roll, the logging-off hints and what the empty panel says.

Verified in the Extension Development Host against a from-source Sonic Pi 5.0.0, playing four loops (one of them waiting on `sync :drums`), with each tab captured in a screenshot. The timeline showed a lane per loop, notes with their names, sample diamonds, iteration lines, the waiting loop's dashed line and the arrows from drums to the loop it wakes. The process table showed each loop's state ("waiting for :drums" included), iterations, sounds, activity and code line (`run-effects-demo.spi:21`, `:32`, `:44`, `:50`). The piano roll, in a short panel, folded to the 12 pitches played and showed the three samples in their own rows.
