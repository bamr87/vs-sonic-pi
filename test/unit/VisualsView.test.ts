import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import * as vscode from "vscode";
import { __test, EventEmitter, Uri } from "../__mocks__/vscode";
import { RunRegistry } from "../../src/commands/RunRegistry";
import { VisualsModel } from "../../src/ui/VisualsModel";
import { VisualsView } from "../../src/ui/VisualsView";
import { fakeDocument } from "./fakeDocument";

const EXT = Uri.file("/ext");

function fakeView() {
  const posted: any[] = [];
  const receive = new EventEmitter();
  const visibility = new EventEmitter();
  const disposed = new EventEmitter();
  const view = {
    visible: true,
    webview: {
      options: {} as any,
      html: "",
      cspSource: "vscode-resource:",
      asWebviewUri: (uri: { path: string }) => ({ toString: () => `vscode-resource:${uri.path}` }),
      postMessage: (m: unknown) => {
        posted.push(m);
        return Promise.resolve(true);
      },
      onDidReceiveMessage: (l: (m: unknown) => void) => receive.event(l),
    },
    onDidChangeVisibility: (l: () => void) => visibility.event(l),
    onDidDispose: (l: () => void) => disposed.event(l),
  };
  return {
    view,
    posted,
    send: (m: unknown) => receive.fire(m),
    setVisible: (v: boolean) => {
      view.visible = v;
      visibility.fire(undefined);
    },
  };
}

const multi = (thread: string, runtime: string, text: string) => ({
  address: "/log/multi_message",
  args: [1, thread, runtime, 1, 0, text],
});

describe("VisualsView", () => {
  let runs: RunRegistry;
  let model: VisualsModel;
  let view: VisualsView;
  let reduceMotion: boolean;

  beforeEach(() => {
    vi.useFakeTimers();
    __test.reset();
    runs = new RunRegistry();
    model = new VisualsModel();
    reduceMotion = false;
    view = new VisualsView(model, runs, EXT as any, () => ({ reduceMotion }));
  });

  afterEach(() => {
    view.dispose();
    runs.dispose();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("serves a page with a strict CSP, a nonce'd module script and its stylesheet", () => {
    const f = fakeView();
    view.resolveWebviewView(f.view as any);
    const html = f.view.webview.html;
    const nonce = /script-src 'nonce-([^']+)'/.exec(html)?.[1];
    expect(nonce).toBeTruthy();
    expect(html).toContain("default-src 'none'");
    expect(html).toContain(`<script type="module" nonce="${nonce}" src="vscode-resource:/ext/media/visuals/visuals.js">`);
    expect(html).toContain('href="vscode-resource:/ext/media/visuals/visuals.css"');
    expect(html).not.toMatch(/<script(?![^>]*nonce=)/);
    expect(f.view.webview.options).toMatchObject({ enableScripts: true });
    expect(f.view.webview.options.localResourceRoots[0].path).toBe("/ext/media/visuals");
    for (const tab of ["timeline", "process", "pianoRoll"]) expect(html).toContain(`data-tab="${tab}"`);
  });

  it("sends config and a snapshot when the page is ready, then batches of new events", () => {
    model.handleMessage(multi(":live_loop_keys", "0.0", "synth :piano, {note: 60.0}"));
    const f = fakeView();
    view.resolveWebviewView(f.view as any);
    view.handleMessage(multi(":live_loop_keys", "0.5", "synth :piano, {note: 62.0}"));
    vi.advanceTimersByTime(200);
    expect(f.posted).toEqual([]); // not ready yet

    f.send({ type: "ready" });
    expect(f.posted.map((m) => m.type)).toEqual(["config", "snapshot"]);
    expect(f.posted[0]).toEqual({ type: "config", reduceMotion: false, connected: false });
    expect(f.posted[1].events.map((ev: any) => ev.notes[0])).toEqual([60, 62]);
    expect(f.posted[1].threads[0]).toMatchObject({ key: "live_loop:keys", canReveal: false });

    f.posted.length = 0;
    view.handleMessage(multi(":live_loop_keys", "1.0", "synth :piano, {note: 64.0}"));
    view.handleMessage(multi(":live_loop_keys", "1.5", "synth :piano, {note: 65.0}"));
    expect(f.posted).toEqual([]);
    vi.advanceTimersByTime(100);
    expect(f.posted.map((m) => m.type)).toEqual(["events", "state"]);
    expect(f.posted[0].events.map((ev: any) => ev.notes[0])).toEqual([64, 65]);
  });

  it("sends nothing while hidden, and a fresh snapshot when shown again", () => {
    const f = fakeView();
    view.resolveWebviewView(f.view as any);
    f.send({ type: "ready" });
    f.posted.length = 0;
    f.setVisible(false);
    f.posted.length = 0;
    view.handleMessage(multi(":live_loop_keys", "0.0", "synth :piano, {note: 60.0}"));
    vi.advanceTimersByTime(500);
    expect(f.posted).toEqual([]);
    f.setVisible(true);
    expect(f.posted.map((m) => m.type)).toEqual(["snapshot"]);
    expect(f.posted[0].events).toHaveLength(1);
  });

  it("knows where a loop's code is now, and opens it", async () => {
    const doc = fakeDocument("/w/demo.spi", "# a\nuse_bpm 120\nlive_loop :keys do\n  play 60\n  sleep 1\nend\n");
    __test.textDocuments.push(doc);
    runs.begin(doc as any);
    const f = fakeView();
    view.resolveWebviewView(f.view as any);
    f.send({ type: "ready" });
    view.handleMessage({ address: "/live_loop/scope", args: [1, "keys", "/w/demo.spi", 3, 10] });
    vi.advanceTimersByTime(100);
    const state = f.posted.find((m) => m.type === "state");
    expect(state.threads[0]).toMatchObject({ key: "live_loop:keys", canReveal: true, where: "demo.spi:3" });

    const show = vi.spyOn(vscode.window, "showTextDocument");
    f.send({ type: "reveal", thread: "live_loop:keys" });
    await vi.waitFor(() => expect(show).toHaveBeenCalled());
    const [shown, options] = show.mock.calls[0] as any[];
    expect(shown).toBe(doc);
    expect(options.selection.start).toMatchObject({ line: 2, character: 0 });
    expect(await view.reveal("thread:unknown")).toBe(false);
  });

  it("opens a run's main thread at the start of the code that ran", async () => {
    const doc = fakeDocument("/w/demo.spi", "a\nb\nplay 60\nplay 62\n");
    __test.textDocuments.push(doc);
    const run = runs.begin(doc as any, new vscode.Range(2, 0, 3, 7) as any)!;
    model.handleMessage({ address: "/run/started", args: [4, run.workspace] });
    model.handleMessage({ address: "/log/multi_message", args: [4, '""', "0.0", 1, 0, "synth :beep, {note: 60.0}"] });
    const show = vi.spyOn(vscode.window, "showTextDocument");
    expect(await view.reveal("run:4")).toBe(true);
    expect((show.mock.calls[0] as any[])[1].selection.start.line).toBe(2);
  });

  it("focuses the panel and switches tab, once the page is ready", async () => {
    const exec = vi.spyOn(vscode.commands, "executeCommand");
    await view.show("pianoRoll");
    expect(exec).toHaveBeenCalledWith("sonicpi.visuals.focus");
    const f = fakeView();
    view.resolveWebviewView(f.view as any);
    f.send({ type: "ready" });
    expect(f.posted.at(-1)).toEqual({ type: "tab", tab: "pianoRoll" });
    await view.show("process");
    expect(f.posted.at(-1)).toEqual({ type: "tab", tab: "process" });
    f.posted.length = 0;
    await view.show("nonsense" as any);
    expect(f.posted).toEqual([]);
  });

  it("passes on Reduce Motion and the connection, and stops threads on disconnect", () => {
    const f = fakeView();
    view.resolveWebviewView(f.view as any);
    f.send({ type: "ready" });
    view.handleMessage(multi(":live_loop_keys", "0.0", "synth :piano, {note: 60.0}"));
    reduceMotion = true;
    view.refresh();
    expect(f.posted.at(-1)).toEqual({ type: "config", reduceMotion: true, connected: false });
    view.setConnected(true);
    expect(f.posted.at(-1)).toEqual({ type: "config", reduceMotion: true, connected: true });
    view.setConnected(false);
    expect(model.thread("live_loop:keys")?.state).toBe("stopped");
  });

  it("clears on request", () => {
    view.handleMessage(multi(":live_loop_keys", "0.0", "synth :piano, {note: 60.0}"));
    const f = fakeView();
    view.resolveWebviewView(f.view as any);
    f.send({ type: "ready" });
    f.posted.length = 0;
    f.send({ type: "clear" });
    expect(f.posted).toMatchObject([{ type: "snapshot", events: [], threads: [] }]);
  });

  it("tells the page where a run's code turns sound logging off, and opens that line", async () => {
    const doc = fakeDocument("/w/epic.spi", "use_bpm 76\nuse_debug false\nplay 60\n");
    __test.textDocuments.push(doc);
    const run = runs.begin(doc as any)!;
    const f = fakeView();
    view.resolveWebviewView(f.view as any);
    f.send({ type: "ready" });
    view.handleMessage({ address: "/run/started", args: [3, run.workspace] });
    vi.advanceTimersByTime(100);
    const state = f.posted.find((m) => m.type === "state");
    expect(state.runs[0].debugOff).toEqual({ statement: "use_debug false", line: 2, canReveal: true, where: "epic.spi:2" });

    const show = vi.spyOn(vscode.window, "showTextDocument");
    f.send({ type: "revealDebugOff", job: 3 });
    await vi.waitFor(() => expect(show).toHaveBeenCalled());
    const [shown, options] = show.mock.calls[0] as any[];
    expect(shown).toBe(doc);
    expect(options.selection.start).toMatchObject({ line: 1, character: 0 });
    expect(await view.revealDebugOff(99)).toBe(false);
  });

  it("stops listening for runs when disposed", () => {
    const doc = fakeDocument("/w/epic.spi", "use_debug false\n");
    __test.textDocuments.push(doc);
    view.dispose();
    const run = runs.begin(doc as any)!;
    model.handleMessage({ address: "/run/started", args: [5, run.workspace] });
    expect(model.run(5)?.debugOff).toBeUndefined();
  });
});
