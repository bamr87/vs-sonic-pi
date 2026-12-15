# Sonic Pi VS Code Extension — Architecture Overview

> How the extension's functional components fit together: the component map, a reading order for the design documents, and the cross-cutting disposable, error-reporting and event-flow patterns.

The numbered documents beside this one hold the detailed design of each functional component of the **vs-sonic-pi** extension. Each is self-contained: it describes a module's purpose, public interface, internal design, configuration, data flow, error handling, and testing strategy. Every document is listed, with its summary, in the [docs index](README.md).

For the high-level product requirements, see [PRD.md](PRD.md).

---

## Component Map

```
extension.ts (entry point)
    │
    ├── ConnectionManager ·········· 02-connection-manager.md
    │       ├── OscTransport ······· 01-osc-transport.md
    │       ├── Heartbeat ·········· 02-connection-manager.md (§ Health Monitoring)
    │       ├── PortDiscovery ······ 08-daemon-spawner.md (Part 1)
    │       └── DaemonSpawner ······ 08-daemon-spawner.md (Part 2)
    │
    ├── CommandHandler ············· 03-command-handler.md
    │       ├── Run (buffer)
    │       ├── Run (selection)
    │       ├── Stop
    │       ├── Record
    │       ├── Beautify
    │       └── RunRegistry ········ 12-run-effects.md
    │               └── LineTracker
    │
    ├── LanguageProvider ··········· 04-language-provider.md
    │       ├── TextMate Grammar
    │       ├── Snippets
    │       ├── CompletionProvider
    │       ├── HoverProvider
    │       ├── DiagnosticsProvider
    │       └── LiveLoopLensProvider
    │
    ├── LogManager ················· 05-log-manager.md
    │       └── LogFormatter
    │
    ├── RunEffects ················· 12-run-effects.md
    │
    ├── VisualsView ················ 13-visuals-panel.md
    │       └── VisualsModel
    │
    ├── StatusBarManager ··········· 06-status-bar.md
    │
    └── ConfigManager ·············· 07-config-manager.md
```

---

## Reading Order

For someone new to the codebase, the recommended reading order is:

1. **[PRD.md](PRD.md)** — Start here for the big picture: vision, architecture diagrams, requirements, and phased delivery plan.
2. **[01 — OSC Transport](./01-osc-transport.md)** — Understand the networking foundation.
3. **[02 — Connection Manager](./02-connection-manager.md)** — Understand the state machine that everything else depends on.
4. **[07 — Configuration](./07-config-manager.md)** — Understand how settings flow into all modules.
5. **[03 — Command Handler](./03-command-handler.md)** — Understand how user actions become OSC messages.
6. **[05 — Log Manager](./05-log-manager.md)** — Understand how server output reaches the user.
7. **[04 — Language Provider](./04-language-provider.md)** — Understand the editor experience (syntax, completion, hover, diagnostics).
8. **[06 — Status Bar](./06-status-bar.md)** — Small but important UI piece.
9. **[08 — Daemon Spawner](./08-daemon-spawner.md)** — Advanced: auto-starting the server.
10. **[12 — Run Effects](./12-run-effects.md)** — How server messages about a run find their way back to the editor as flashes, live loop markers and error highlights.
11. **[13 — Visuals Panel](./13-visuals-panel.md)** — The bottom panel's timeline, process view and piano roll, built from the server's log messages.

---

## Cross-Cutting Concerns

### Disposable Pattern

Every module implements `vscode.Disposable`. All disposables are pushed to `context.subscriptions` in `activate()` so VS Code cleans them up automatically on deactivation. Modules that create sub-disposables (e.g., event listeners, timers) track them internally and dispose them in their own `dispose()` method.

### Error Reporting

Errors are surfaced to the user through three channels:

| Channel | Used for | Example |
|---------|----------|---------|
| `vscode.window.showErrorMessage` | Connection failures, missing server | "Cannot reach Sonic Pi server." |
| Output channel (`Sonic Pi Log`) | Server-reported errors, warnings | Runtime error with line number |
| Problems panel (Diagnostics) | Parsed errors with file/line info | Inline squiggle on the error line |
| Editor decorations (`RunEffects`) | The same errors, on the line itself | Line washed pink (runtime) or blue (syntax), message at the end of the line |

### Event Flow

```
User presses F5
    │
    ▼
CommandHandler.runBuffer()
    │
    ├── checks ConnectionManager.getState() → Connected?
    │       └── No → show error, offer to connect
    │
    ├── reads editor text
    │
    └── OscTransport.send('/save-and-run-buffer', ...)
            │
            ▼
        Sonic Pi Server evaluates code
            │
            ├── /multi_message → OscTransport → LogManager → Output channel
            ├── /error         → OscTransport → LogManager + DiagnosticsProvider
            └── (audio output via scsynth)
```

The phased delivery plan these components were built to is in [PRD.md § 11](PRD.md#11-phased-delivery-plan).
