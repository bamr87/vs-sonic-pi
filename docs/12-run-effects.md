# Run Effects

> `RunRegistry` and `RunEffects`, which bring the Sonic Pi app's run-time visual feedback into the editor: the code that ran lights up, lines light up as they play, running `live_loop`s carry a live marker, and error lines are highlighted with their message.

**Modules:** `src/commands/RunRegistry.ts`, `src/commands/LineTracker.ts`, `src/ui/RunEffects.ts`  
**Phase:** 3 (PRD FR-23)  
**Dependencies:** `ConnectionManager` (server messages), `ConfigManager` (`sonicpi.effects.*`), `LiveLoopLens` (`findLiveLoops`)

---

## Purpose

The Sonic Pi 5 app shows what the music is doing in the code itself. When you press Run, the buffer flashes. As each sound plays, the line that made it lights up. A small oscilloscope sits on each running `live_loop`, and an error marks its line and shows a card with the message. This module gives the VS Code editor the same feedback, using what an extension can draw: editor decorations in theme colours, inline text after a line, a gutter icon, and the status bar.

| In the Sonic Pi app | In VS Code |
|---|---|
| The buffer flashes for 500 ms on Run | The lines that ran get the `sonicpi.runFlashBackground` wash for 500 ms |
| `/flash`: the line is washed in the accent colour (deep pink, alpha 90) from its first character, held 150 ms | The same wash in `sonicpi.lineFlashBackground`; a line that plays again before it fades stays lit (the app's per-line generation) |
| Optional gutter dot for each flash | `sonicpi.effects.flashGutter` draws a pink dot in the gutter |
| A mini oscilloscope pinned to each `live_loop` header | `● ▁▂▆▁▄▁▆▁` after the header: a one-second trace of how many sounds the loop made in each eighth of a second |
| Runtime errors marked pink, syntax errors blue, with an error card | The error line is washed pink or blue, with the message at the end of the line and a mark in the overview ruler |
| The Run button shows that code is running | The status bar shows `Sonic Pi: 2 runs` while jobs are running (FR-14) |
| Reduce motion preference | VS Code's `workbench.reduceMotion: "on"`: no flashes and a static `● live` marker |

The flash, scope and run messages exist only in Sonic Pi 5. With Sonic Pi 4 the run flash and error highlights still work, and the rest stays dark.

---

## Server Protocol

Every Sonic Pi 5 message used here names the **workspace** the code was evaluated under: the name the client sent with the code. The server uses it as the eval filename, so line numbers in these messages count lines of the code that was sent, from 1.

| Message | Arguments | Use |
|---|---|---|
| `/flash` | `job_id, workspace, line` | Light up the line. Sent at the time the sound plays: the server queues it like a delayed message so it arrives with the audio. Also sent for a `live_loop`'s header and `end` lines each time round, and for `with_fx` blocks. |
| `/live_loop/scope` | `job_id, name, workspace, line, scope_num` | A loop was (re)defined at `line`: show its marker. Sent again on every re-run. |
| `/live_loop/scope-ended` | `job_id, name` | The loop's thread ended (Stop, or an error): remove its marker. |
| `/run/started` | `job_id, workspace` | A job started: count it, and remember which workspace it ran so its errors find their document. |
| `/run/ended` | `job_id` | A job finished or was killed. |
| `/runs/all-completed` | — | No job is running. |
| `/error` | `job_id, desc, backtrace, line, first_col, last_col, error_line` | Runtime error. `first_col`/`last_col` are `-1` unless the server could find the expression's column span. |
| `/syntax_error` | `job_id, desc, error_line, line, line_s, first_col, last_col` | Syntax error. |

Sonic Pi 4 sends only `/error [job_id, desc, backtrace, line]` and `/syntax_error [job_id, desc, error_line, line, line_s]`.

---

## Workspace Names and Padding

So that these messages can be traced back to a document, every run sends a workspace name, and the code is sent so that the server's line numbers are the document's:

| Run | OSC | Workspace | Code sent |
|---|---|---|---|
| Run (F5) | `/save-and-run-buffer buffer_id, code, workspace` | The file's path, or the URI of an unsaved document | The document as it is |
| Run Selection, live_loop CodeLens | `/run-code code, workspace` | `<path>:<first>-<last>`, the 1-based lines that ran | Padded with one blank line per line above the selection and one space per column before it |

Blank lines and leading spaces change nothing in Ruby, so the padded code runs exactly as selected, and an error in a selection is reported at its line in the file (`buffer /music/song.spi:9-12, line 11`), not at its line within the selection. `/run-code` has taken an optional workspace argument since Sonic Pi 5, and Sonic Pi 4 ignores it.

A selection that ends at column 0 of a line (drag-selected whole lines) does not include that line.

---

## RunRegistry

`RunRegistry` knows every run this window sent. Run commands call `begin(document, range?)` before sending; it returns the code and workspace to send, keeps a **snapshot** of the run, and fires `onDidStartRun`, which clears diagnostics and starts the run flash.

A snapshot holds the document's URI and a `LineTracker` for it. `resolve(workspace, line)` maps a server line to the document line it is on now, or `undefined` for a workspace this window did not send (such as the app's own `workspace_zero`) or a line that has since been deleted.

Each workspace name has its own snapshot, so a loop re-run from its CodeLens maps through that run's snapshot while the other loops, still playing from the last full Run, map through theirs. A whole-document run replaces the snapshots of runs of parts of that document, since it redefines everything in it. At most 32 snapshots are kept, the least recently used going first.

`locateError(error)` puts an error on the document of the job that raised it: the job's workspace from `/run/started`, otherwise the last run (Sonic Pi 4), otherwise the active Sonic Pi editor. The registry also counts running jobs for the status bar (`activeRuns`, `onDidChangeActiveRuns`) and forgets them when the connection drops.

### LineTracker

The Sonic Pi app snapshots its run lines (`snapshotRunLines`) so flashes follow edits made while the music plays. `LineTracker` does the same: it maps each line of the document as it was when the code ran to the line it is on now, updated from every `onDidChangeTextDocument` event.

The changes of one event do not overlap and use the coordinates from before the event, so they are applied from the bottom of the document up. For each change from line `sl` to line `el` inserting `n` line breaks:

| Line at run time is… | It is now… |
|---|---|
| above `sl` | unchanged |
| below `el` | moved by `n − (el − sl)` |
| `sl`, with lines inserted inside it (`sl = el`) | `sl + n` if the insertion was at column 0, else `sl` |
| `sl`, with a range spanning several lines | deleted if the range starts at column 0, else `sl` |
| between `sl` and `el` | deleted |
| `el` (with `el > sl`) | `sl + n`, after the inserted text |

Typing within a line moves nothing and costs nothing.

---

## RunEffects

`RunEffects` turns the server's messages into decorations. It keeps, per document, the run flash, the lit lines and the error marks, and per running loop its workspace, header line and activity trace. Everything is stored in run coordinates and mapped through the registry each time it is drawn, so effects stay on the right line while the user types.

| Decoration | Range | Colour |
|---|---|---|
| Run flash | Whole lines that ran | `sonicpi.runFlashBackground` |
| Line flash | From the first non-blank character to the end of the line | `sonicpi.lineFlashBackground` |
| Gutter dot | The line (`media/effects/flash-dot.svg`) | Fixed deep pink |
| Live loop marker | After the header line: `● ` and an eight-step sparkline | `sonicpi.liveLoopForeground` |
| Runtime error | Whole line, `⚠ message` after it, overview ruler mark | `sonicpi.runtimeErrorBackground`, `sonicpi.runtimeErrorForeground` |
| Syntax error | The same | `sonicpi.syntaxErrorBackground`, `sonicpi.syntaxErrorForeground` |

Drawing is coalesced: messages arriving within 16 ms become one `setDecorations` pass over the visible editors of the documents they touched. One timer wakes at the earliest end of a flash to take it down, and the activity trace steps every 125 ms while any loop has made a sound in the last second, then stops.

A flash inside a running loop's block (found with `findLiveLoops` from the loop's header line, cached per document version) adds to that loop's current step. The error message shown is the headline of the server's text without its `Runtime Error` tag and `buffer …, line N` location; for a syntax error it is Ruby's own message. Error marks are cleared by the next run and when the document is edited, as its diagnostics are.

---

## Configuration

| Setting | Default | Effect |
|---|---|---|
| `sonicpi.effects.runFlash` | `true` | Light up the code that ran |
| `sonicpi.effects.flashCode` | `true` | Light up lines as they play |
| `sonicpi.effects.flashGutter` | `false` | Gutter dot as lines play |
| `sonicpi.effects.liveLoops` | `true` | Live loop markers |
| `sonicpi.effects.errorHighlight` | `true` | Error line highlights and messages |

`workbench.reduceMotion` set to `"on"` turns off everything that moves (run and line flashes, gutter dots, the trace). VS Code's `"auto"` follows the operating system, which extensions cannot read, so it is treated as off. All colours are theme colours and can be changed in `workbench.colorCustomizations`. The defaults follow the app: deep pink `#FF1493` for runtime feedback and dodger blue `#1E90FF` for syntax errors, with darker shades on light themes so the message text stays readable.

---

## Testing

| Suite | Covers |
|---|---|
| `test/unit/LineTracker.test.ts` | Insertions, deletions, joined lines, multi-cursor edits |
| `test/unit/RunRegistry.test.ts` | Workspace names, padding, drag-selections, resolving through edits, error location by job, run counting, Sonic Pi 4 and 5 error formats |
| `test/unit/RunEffects.test.ts` | Each decoration and its timing (fake timers), flashes following edits, the trace, reduce motion, settings, clearing |
| `test/unit/StatusBarManager.test.ts` | Run count in the status bar |

The effects were also checked against a from-source Sonic Pi 5.0.0 ([11-local-sonic-pi.md](11-local-sonic-pi.md)), with the real bundle driving the server: run flash for 518 ms, 96 `/flash` messages in 2.5 s landing on the sample, play, header and `end` lines, both loops' markers and traces, flashes landing two lines lower after two lines were typed above, a CodeLens re-run flashed under its own workspace while the other loop kept its lines, markers removed on Stop, a runtime error from a selection at its file line, and a syntax error line in blue.
