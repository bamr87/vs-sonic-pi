// Sonic Pi Visuals panel: Timeline, Process and Piano roll.
// Gets a snapshot and then batches of events from the extension
// (src/ui/VisualsView.ts); draws with canvas and the theme's colours.
import {
  activityTrace,
  cuePairs,
  debugOffHint,
  describeEvent,
  emptyMessage,
  eventEnd,
  formatDuration,
  inWindow,
  isBlackKey,
  lanesFor,
  noteName,
  pianoRows,
  sampleRows,
  threadLabel,
  threadState,
  tickStep,
  timeToX,
  waitSpans,
} from "./render.js";

const vscode = acquireVsCodeApi();
const saved = vscode.getState() || {};
const HISTORY_MS = 60000;
const TABS = ["timeline", "process", "pianoRoll"];

const S = {
  tab: TABS.includes(saved.tab) ? saved.tab : "timeline",
  windowMs: Number(saved.windowMs) || 10000,
  paused: false,
  pausedAt: 0,
  offset: 0,
  events: [],
  threads: [],
  byKey: new Map(),
  runs: [],
  links: [],
  reduceMotion: false,
  connected: false,
};

const $ = (id) => document.getElementById(id);
const timeline = $("timeline");
const piano = $("piano");
const tip = $("tip");
let hits = [];
let processAt = 0;
let holdUntil = 0;

// ---------------------------------------------------------------- colours
let C = {};
function readColors() {
  const cs = getComputedStyle(document.body);
  const v = (name, fallback) => cs.getPropertyValue(name).trim() || fallback;
  const accent = v("--vscode-sonicpi-liveLoopForeground", "#ff1493");
  C = {
    bg: v("--vscode-panel-background", v("--vscode-editor-background", "#1e1e1e")),
    fg: v("--vscode-foreground", "#cccccc"),
    muted: v("--vscode-descriptionForeground", "#9d9d9d"),
    grid: v("--vscode-panel-border", "#80808059"),
    accent,
    error: v("--vscode-errorForeground", "#f14c4c"),
    font: v("--vscode-font-family", "sans-serif"),
    mono: v("--vscode-editor-font-family", "monospace"),
    palette: [
      accent,
      v("--vscode-charts-blue", "#3794ff"),
      v("--vscode-charts-green", "#89d185"),
      v("--vscode-charts-yellow", "#cca700"),
      v("--vscode-charts-orange", "#d18616"),
      v("--vscode-charts-purple", "#b180d7"),
      v("--vscode-terminal-ansiCyan", "#29b8db"),
      v("--vscode-charts-red", "#f14c4c"),
    ],
  };
}
readColors();
new MutationObserver(() => {
  readColors();
  draw(true);
}).observe(document.body, { attributes: true, attributeFilter: ["class"] });

const colorOf = (key) => {
  const th = S.byKey.get(key);
  return th ? C.palette[th.order % C.palette.length] : C.muted;
};
const nameOf = (key) => S.byKey.get(key)?.name ?? key;
const now = () => (S.paused ? S.pausedAt : Date.now() + S.offset);

// ---------------------------------------------------------------- messages
window.addEventListener("message", (e) => {
  const m = e.data;
  if (!m || typeof m !== "object") return;
  switch (m.type) {
    case "snapshot": {
      const off = m.now - Date.now();
      S.offset = Math.abs(off) > 1000 ? off : 0;
      S.events = Array.isArray(m.events) ? m.events : [];
      setState(m);
      break;
    }
    case "events":
      if (Array.isArray(m.events)) S.events.push(...m.events);
      trim();
      break;
    case "state":
      setState(m);
      break;
    case "config":
      S.reduceMotion = !!m.reduceMotion;
      S.connected = !!m.connected;
      break;
    case "tab":
      selectTab(m.tab);
      break;
  }
  processAt = 0;
  wake();
});

function setState(m) {
  S.threads = Array.isArray(m.threads) ? m.threads : [];
  S.byKey = new Map(S.threads.map((th) => [th.key, th]));
  S.runs = Array.isArray(m.runs) ? m.runs : [];
  S.links = Array.isArray(m.links) ? m.links : [];
}

function trim() {
  const cutoff = Date.now() + S.offset - HISTORY_MS;
  if (S.events.length && eventEnd(S.events[0]) < cutoff) {
    S.events = S.events.filter((ev) => eventEnd(ev) >= cutoff);
  }
}

// ---------------------------------------------------------------- loop
let raf = 0;
let timer = 0;

function animating() {
  if (S.paused) return false;
  if (S.threads.some((th) => th.state !== "stopped")) return true;
  const last = S.events[S.events.length - 1];
  return !!last && now() - eventEnd(last) < S.windowMs;
}

function wake() {
  if (raf || timer) return;
  if (S.reduceMotion) timer = setTimeout(tick, 0);
  else raf = requestAnimationFrame(tick);
}

function tick() {
  raf = 0;
  timer = 0;
  draw(false);
  if (!animating()) return;
  // Reduce Motion: a still picture, redrawn once a second.
  if (S.reduceMotion) timer = setTimeout(tick, 1000);
  else raf = requestAnimationFrame(tick);
}

function draw(force) {
  updateChrome();
  if (S.tab === "timeline") drawTimeline();
  else if (S.tab === "pianoRoll") drawPiano();
  const t = Date.now();
  // Not while a pointer is down on it: a rebuild would swallow the click.
  if (S.tab === "process" && t >= holdUntil && (force || t - processAt > 250)) {
    processAt = t;
    renderProcess();
  }
}

new ResizeObserver(() => draw(true)).observe(document.querySelector("main"));

// ---------------------------------------------------------------- chrome
function updateChrome() {
  const status = $("status");
  const running = S.threads.filter((th) => th.state !== "stopped").length;
  status.textContent = S.paused
    ? "Paused"
    : running
      ? `● ${running} thread${running === 1 ? "" : "s"} running`
      : S.connected
        ? "Connected"
        : "Not connected";
  status.className = `status ${S.paused ? "paused" : running ? "live" : ""}`;
  const empty = $("empty");
  const message = emptyMessage({ events: S.events, threads: S.threads, runs: S.runs, connected: S.connected, tab: S.tab });
  empty.hidden = !message;
  // This runs every frame: rebuild the text only when it changes.
  const key = message ? JSON.stringify(message) : "";
  if (message && empty.dataset.key !== key) {
    empty.dataset.key = key;
    // One child: the overlay is a flex box, which would trim the spaces
    // around each text node if they were its items.
    const line = el("span");
    line.append(...richText(message, false));
    empty.replaceChildren(line);
  }
}

/** Strings, `{ code }` and `{ where, job }` parts as nodes; `links` makes `where` a button. */
function richText(parts, links) {
  return parts.map((p) => {
    if (typeof p === "string") return document.createTextNode(p);
    if (p.code !== undefined) return text("code", p.code);
    if (!links) return document.createTextNode(p.where);
    const btn = text("button", p.where, "link");
    btn.dataset.debugOff = String(p.job);
    btn.dataset.focusKey = `debug:${p.job}`;
    btn.title = "Open this line";
    return btn;
  });
}

function selectTab(tab) {
  if (!TABS.includes(tab)) return;
  S.tab = tab;
  for (const t of TABS) {
    const btn = $(`tab-${t}`);
    const on = t === tab;
    btn.setAttribute("aria-selected", String(on));
    btn.tabIndex = on ? 0 : -1;
    $(`panel-${t}`).hidden = !on;
  }
  hideTip();
  save();
  draw(true);
}

function save() {
  vscode.setState({ tab: S.tab, windowMs: S.windowMs });
}

const tablist = document.querySelector('[role="tablist"]');
tablist.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-tab]");
  if (btn) selectTab(btn.dataset.tab);
});
tablist.addEventListener("keydown", (e) => {
  const i = TABS.indexOf(S.tab);
  const next = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: TABS.length - 1 }[e.key];
  if (next === undefined) return;
  e.preventDefault();
  const tab = TABS[(next + TABS.length) % TABS.length];
  selectTab(tab);
  $(`tab-${tab}`).focus();
});

const windowSelect = $("window");
windowSelect.value = String(S.windowMs);
if (windowSelect.value !== String(S.windowMs)) {
  S.windowMs = 10000;
  windowSelect.value = "10000";
}
windowSelect.addEventListener("change", () => {
  S.windowMs = Number(windowSelect.value) || 10000;
  save();
  draw(true);
});

$("pause").addEventListener("click", () => {
  S.paused = !S.paused;
  S.pausedAt = Date.now() + S.offset;
  $("pause").textContent = S.paused ? "Resume" : "Pause";
  $("pause").setAttribute("aria-pressed", String(S.paused));
  draw(true);
  wake();
});

$("clear").addEventListener("click", () => {
  S.events = [];
  setState({});
  vscode.postMessage({ type: "clear" });
  draw(true);
});

// ---------------------------------------------------------------- canvas helpers
function fit(canvas) {
  const dpr = window.devicePixelRatio || 1;
  const w = Math.max(1, canvas.clientWidth);
  const h = Math.max(1, canvas.clientHeight);
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  ctx.textBaseline = "middle";
  return { ctx, w, h };
}

function ellipsize(ctx, text, max) {
  if (ctx.measureText(text).width <= max) return text;
  let s = text;
  while (s.length > 1 && ctx.measureText(`${s}…`).width > max) s = s.slice(0, -1);
  return `${s}…`;
}

function ampAlpha(amp) {
  return 0.35 + 0.65 * Math.min(1, Math.sqrt(Math.max(0, amp) / 0.5));
}

function drawAxis(ctx, t1, win, left, width, top, bottom) {
  const step = tickStep(win);
  ctx.font = `10px ${C.font}`;
  ctx.textAlign = "center";
  ctx.strokeStyle = C.grid;
  ctx.lineWidth = 1;
  for (let k = 0; k * step <= win; k++) {
    const x = Math.round(timeToX(t1 - k * step, t1, win, left, width)) + 0.5;
    ctx.globalAlpha = 0.6;
    ctx.beginPath();
    ctx.moveTo(x, top);
    ctx.lineTo(x, bottom);
    ctx.stroke();
    ctx.globalAlpha = 1;
    ctx.fillStyle = C.muted;
    const label = k === 0 ? "now" : `-${(k * step) / 1000}s`;
    ctx.fillText(label, Math.min(Math.max(x, left + 14), left + width - 12), top / 2);
  }
  ctx.textAlign = "left";
}

function drawNow(ctx, x, top, bottom) {
  ctx.strokeStyle = C.accent;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(x, top);
  ctx.lineTo(x, bottom);
  ctx.stroke();
  ctx.lineWidth = 1;
}

function drawMarkers(ctx, evs, x, top, bottom) {
  for (const ev of evs) {
    if (ev.k !== "run" && ev.k !== "end" && ev.k !== "error") continue;
    const px = Math.round(x(ev.t)) + 0.5;
    const color = ev.k === "error" ? C.error : ev.k === "run" ? C.fg : C.muted;
    ctx.strokeStyle = color;
    ctx.globalAlpha = ev.k === "end" ? 0.5 : 0.8;
    ctx.setLineDash(ev.k === "end" ? [3, 3] : []);
    ctx.beginPath();
    ctx.moveTo(px, top);
    ctx.lineTo(px, bottom);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;
    const label = ev.k === "run" ? `▶ Run ${ev.job}` : ev.k === "end" ? `■ ${ev.job}` : "⚠";
    ctx.font = `10px ${C.font}`;
    const lw = ctx.measureText(label).width + 6;
    ctx.fillStyle = C.bg;
    ctx.fillRect(px + 2, top + 1, lw, 13);
    ctx.fillStyle = color;
    ctx.fillText(label, px + 5, top + 8);
    hits.push({ x: px - 3, y: top, w: lw + 6, h: bottom - top, text: describeEvent(ev) });
  }
}

// ---------------------------------------------------------------- timeline
function drawTimeline() {
  const { ctx, w, h } = fit(timeline);
  hits = [];
  const t1 = now();
  const win = S.windowMs;
  const evs = inWindow(S.events, t1, win);
  const LABEL = Math.round(Math.min(180, Math.max(110, w * 0.15)));
  const TOP = 20;
  const RIGHT = 12;
  const plotW = Math.max(10, w - LABEL - RIGHT);
  const x = (t) => timeToX(t, t1, win, LABEL, plotW);
  drawAxis(ctx, t1, win, LABEL, plotW, TOP, h);

  const lanes = lanesFor(S.threads, evs);
  const fitsLanes = Math.max(1, Math.floor((h - TOP - 2) / 16));
  const shown = lanes.slice(0, fitsLanes);
  const laneH = shown.length ? Math.min(46, Math.max(16, (h - TOP - 2) / shown.length)) : 0;
  const laneTop = new Map(shown.map((th, i) => [th.key, TOP + i * laneH]));
  const center = (key) => laneTop.get(key) + laneH / 2;

  // Lane backgrounds and labels.
  ctx.font = `12px ${C.font}`;
  shown.forEach((th, i) => {
    const y = TOP + i * laneH;
    if (i % 2) {
      ctx.fillStyle = C.fg;
      ctx.globalAlpha = 0.035;
      ctx.fillRect(0, y, w, laneH);
      ctx.globalAlpha = 1;
    }
    const st = threadState(th, t1);
    ctx.globalAlpha = th.state === "stopped" ? 0.5 : 1;
    ctx.fillStyle = colorOf(th.key);
    ctx.fillRect(4, y + 3, 3, laneH - 6);
    ctx.fillStyle = C.fg;
    ctx.fillText(ellipsize(ctx, threadLabel(th), LABEL - 34), 12, y + laneH / 2);
    ctx.fillStyle = st.cls === "waiting" ? C.accent : C.muted;
    ctx.fillText(st.icon, LABEL - 18, y + laneH / 2);
    ctx.globalAlpha = 1;
    hits.push({
      x: 0,
      y,
      w: LABEL,
      h: laneH,
      text: `${threadLabel(th)} · ${st.label}${th.where ? ` · ${th.where}` : ""}${th.canReveal ? " · click to open its code" : ""}`,
      th: th.key,
    });
  });
  if (lanes.length > shown.length) {
    ctx.fillStyle = C.muted;
    ctx.font = `10px ${C.font}`;
    ctx.fillText(`+${lanes.length - shown.length} more`, 12, h - 7);
  }

  ctx.save();
  ctx.beginPath();
  ctx.rect(LABEL, TOP, plotW, h - TOP);
  ctx.clip();

  // Waiting in sync: a dashed line through the lane.
  for (const span of waitSpans(evs, t1)) {
    if (!laneTop.has(span.th)) continue;
    const y = Math.round(center(span.th)) + 0.5;
    ctx.strokeStyle = colorOf(span.th);
    ctx.globalAlpha = 0.55;
    ctx.setLineDash([2, 4]);
    ctx.beginPath();
    ctx.moveTo(x(span.from), y);
    ctx.lineTo(x(span.to), y);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;
  }

  for (const ev of evs) {
    if (!laneTop.has(ev.th)) continue;
    const y0 = laneTop.get(ev.th);
    const cy = y0 + laneH / 2;
    const color = colorOf(ev.th);
    const px = x(ev.t);
    if (ev.k === "iter") {
      ctx.strokeStyle = color;
      ctx.globalAlpha = 0.45;
      ctx.beginPath();
      ctx.moveTo(Math.round(px) + 0.5, y0 + 2);
      ctx.lineTo(Math.round(px) + 0.5, y0 + laneH - 2);
      ctx.stroke();
      ctx.globalAlpha = 1;
    } else if (ev.k === "note") {
      const bh = Math.max(4, laneH * 0.5);
      const bw = Math.max(2, x(ev.t + ev.dur) - px);
      ctx.fillStyle = color;
      ctx.globalAlpha = ampAlpha(ev.amp);
      roundRect(ctx, px, cy - bh / 2, bw, bh, Math.min(3, bh / 2));
      ctx.fill();
      ctx.globalAlpha = 1;
      if (bw > 34 && laneH >= 20) {
        ctx.font = `10px ${C.mono}`;
        ctx.fillStyle = C.bg;
        ctx.fillText(ellipsize(ctx, ev.notes.map(noteName).join(" "), bw - 6), px + 3, cy);
      }
      hits.push({ x: px, y: cy - bh / 2, w: bw, h: bh, text: describeEvent(ev, nameOf(ev.th)), th: ev.th });
    } else if (ev.k === "sample") {
      const r = Math.max(3, Math.min(7, laneH * 0.28));
      ctx.fillStyle = color;
      ctx.globalAlpha = ampAlpha(ev.amp);
      ctx.beginPath();
      ctx.moveTo(px, cy - r);
      ctx.lineTo(px + r, cy);
      ctx.lineTo(px, cy + r);
      ctx.lineTo(px - r, cy);
      ctx.closePath();
      ctx.fill();
      ctx.globalAlpha = 1;
      hits.push({ x: px - r, y: cy - r, w: 2 * r, h: 2 * r, text: describeEvent(ev, nameOf(ev.th)), th: ev.th });
    } else if (ev.k === "cue" && ev.cue === "cue") {
      ctx.fillStyle = C.fg;
      ctx.beginPath();
      ctx.moveTo(px - 4, y0 + 2);
      ctx.lineTo(px + 4, y0 + 2);
      ctx.lineTo(px, y0 + 8);
      ctx.closePath();
      ctx.fill();
      hits.push({ x: px - 5, y: y0, w: 10, h: 10, text: describeEvent(ev, nameOf(ev.th)), th: ev.th });
    }
  }

  // A cue waking another thread: an arrow from the cue to the synced thread.
  for (const { from, to } of cuePairs(evs)) {
    if (!laneTop.has(from.th) || !laneTop.has(to.th)) continue;
    const xa = x(from.t);
    const xb = x(to.t);
    const ya = center(from.th);
    const yb = center(to.th) + (yb0(from.th, to.th) ? -laneH * 0.3 : laneH * 0.3);
    ctx.strokeStyle = C.fg;
    ctx.fillStyle = C.fg;
    ctx.globalAlpha = 0.55;
    ctx.beginPath();
    ctx.moveTo(xa, ya);
    ctx.lineTo(xb, yb);
    ctx.stroke();
    const dir = Math.sign(yb - ya) || 1;
    ctx.beginPath();
    ctx.moveTo(xb, yb);
    ctx.lineTo(xb - 3, yb - 5 * dir);
    ctx.lineTo(xb + 3, yb - 5 * dir);
    ctx.closePath();
    ctx.fill();
    ctx.globalAlpha = 1;
    hits.push({ x: Math.min(xa, xb) - 3, y: Math.min(ya, yb), w: Math.abs(xb - xa) + 6, h: Math.abs(yb - ya), text: `${nameOf(from.th)} → :${to.name} → ${nameOf(to.th)}` });
  }
  function yb0(a, b) {
    return laneTop.get(b) > laneTop.get(a);
  }

  drawMarkers(ctx, evs, x, TOP, h);
  ctx.restore();
  drawNow(ctx, LABEL + plotW, TOP, h);

  const sounds = evs.filter((ev) => ev.k === "note" || ev.k === "sample").length;
  timeline.setAttribute(
    "aria-label",
    `Timeline of the last ${win / 1000} seconds: ${shown.length} thread${shown.length === 1 ? "" : "s"}, ${sounds} sounds. The Process tab lists the same threads as text.`
  );
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(x, y, w, h, r);
  else ctx.rect(x, y, w, h);
}

// ---------------------------------------------------------------- piano roll
function drawPiano() {
  const { ctx, w, h } = fit(piano);
  hits = [];
  const t1 = now();
  const win = S.windowMs;
  const evs = inWindow(S.events, t1, win);
  const notes = evs.filter((ev) => ev.k === "note");
  const drums = sampleRows(evs);
  const KEYS = 64;
  const TOP = 20;
  const RIGHT = 12;
  const plotW = Math.max(10, w - KEYS - RIGHT);
  const x = (t) => timeToX(t, t1, win, KEYS, plotW);
  const drumRowH = h < 260 ? 10 : 14;
  const drumH = drums.length ? drums.length * drumRowH + 8 : 0;
  const { rows, folded } = pianoRows(notes, h - TOP - drumH);
  const rowH = Math.max(1, (h - TOP - drumH) / rows.length);
  const rowOf = new Map(rows.map((m, i) => [m, i]));
  const y = (midi) => TOP + (rowOf.get(Math.round(midi)) ?? 0) * rowH;

  // Rows: black-key rows shaded; a line under each C (each row when folded).
  rows.forEach((m) => {
    if (isBlackKey(m)) {
      ctx.fillStyle = C.fg;
      ctx.globalAlpha = 0.045;
      ctx.fillRect(KEYS, y(m), plotW, rowH);
      ctx.globalAlpha = 1;
    }
    if (folded || m % 12 === 0) {
      ctx.strokeStyle = C.grid;
      ctx.globalAlpha = folded ? 0.5 : 1;
      ctx.beginPath();
      ctx.moveTo(KEYS, Math.round(y(m) + rowH) + 0.5);
      ctx.lineTo(KEYS + plotW, Math.round(y(m) + rowH) + 0.5);
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
  });
  drawAxis(ctx, t1, win, KEYS, plotW, TOP, h - drumH);

  // Keyboard, with the keys that are sounding now lit in their thread's colour.
  // Folded, each row is a labelled key for the pitch it holds.
  const sounding = new Map();
  for (const ev of notes) {
    if (ev.t <= t1 && t1 < ev.t + ev.dur) for (const n of ev.notes) sounding.set(Math.round(n), colorOf(ev.th));
  }
  const keyW = KEYS - 6;
  ctx.font = `9px ${C.font}`;
  ctx.textAlign = "right";
  for (const m of rows) {
    const black = isBlackKey(m);
    const lit = sounding.get(m);
    ctx.fillStyle = lit ?? (black ? "#1b1b1b" : "#e8e8e8");
    const kw = black && !folded ? keyW * 0.62 : keyW;
    ctx.fillRect(2, y(m), kw, Math.max(1, rowH - (folded ? 1 : 0.5)));
    const label = folded ? rowH >= 8 : m % 12 === 0 && rowH >= 3;
    if (label) {
      ctx.fillStyle = lit ? "#ffffff" : black ? "#d0d0d0" : "#555555";
      ctx.fillText(noteName(m), keyW - 1, y(m) + rowH / 2);
    }
  }
  ctx.textAlign = "left";

  ctx.save();
  ctx.beginPath();
  ctx.rect(KEYS, TOP, plotW, h - TOP);
  ctx.clip();
  for (const ev of notes) {
    const px = x(ev.t);
    const bw = Math.max(2, x(ev.t + ev.dur) - px);
    ctx.fillStyle = colorOf(ev.th);
    for (const n of ev.notes) {
      const ny = y(n);
      ctx.globalAlpha = ampAlpha(ev.amp);
      roundRect(ctx, px, ny + 0.5, bw, Math.max(1.5, rowH - 1), Math.min(2, rowH / 3));
      ctx.fill();
      ctx.globalAlpha = 1;
      hits.push({ x: px, y: ny, w: bw, h: Math.max(3, rowH), text: describeEvent({ ...ev, notes: [n] }, nameOf(ev.th)), th: ev.th });
    }
  }

  // Drum rows: one per sample, hits as short bars.
  if (drums.length) {
    const top = h - drumH + 4;
    ctx.strokeStyle = C.grid;
    ctx.beginPath();
    ctx.moveTo(KEYS, top - 2.5);
    ctx.lineTo(KEYS + plotW, top - 2.5);
    ctx.stroke();
    for (const ev of evs) {
      if (ev.k !== "sample") continue;
      const row = drums.includes(ev.sample) ? drums.indexOf(ev.sample) : drums.length - 1;
      const px = x(ev.t);
      ctx.fillStyle = colorOf(ev.th);
      ctx.globalAlpha = ampAlpha(ev.amp);
      ctx.fillRect(px - 1.5, top + row * drumRowH + 1, 3, drumRowH - 2);
      ctx.globalAlpha = 1;
      hits.push({ x: px - 4, y: top + row * drumRowH, w: 8, h: drumRowH, text: describeEvent(ev, nameOf(ev.th)), th: ev.th });
    }
  }
  drawMarkers(ctx, evs, x, TOP, h);
  ctx.restore();

  if (drums.length) {
    const top = h - drumH + 4;
    ctx.font = `${drumRowH - 1}px ${C.font}`;
    ctx.fillStyle = C.muted;
    drums.forEach((name, i) => ctx.fillText(ellipsize(ctx, name, KEYS - 6), 3, top + i * drumRowH + drumRowH / 2));
  }
  drawNow(ctx, KEYS + plotW, TOP, h);

  const lo = rows[rows.length - 1];
  const hi = rows[0];
  piano.setAttribute(
    "aria-label",
    `Piano roll of the last ${win / 1000} seconds${folded ? ", folded to the pitches played" : ""}: ${notes.length} notes from ${noteName(lo)} to ${noteName(hi)}${drums.length ? `, samples ${drums.join(", ")}` : ""}.`
  );
}

// ---------------------------------------------------------------- process
function renderProcess() {
  const root = $("process");
  const t1 = now();
  const focusKey = document.activeElement?.dataset?.focusKey;
  const recent = new Map();
  let sounds4s = 0;
  for (const ev of S.events) {
    if ((ev.k === "note" || ev.k === "sample") && t1 - ev.t < 4000 && ev.t <= t1) {
      sounds4s++;
      if (!recent.has(ev.th)) recent.set(ev.th, []);
      recent.get(ev.th).push(ev.t);
    }
  }

  const frag = document.createDocumentFragment();
  const playing = S.threads.filter((th) => threadState(th, t1).cls === "playing").length;
  const summary = el("p", "summary");
  summary.textContent = `${S.threads.length} thread${S.threads.length === 1 ? "" : "s"} · ${playing} playing · ${(sounds4s / 4).toFixed(1)} sounds/s`;
  frag.append(summary);

  const byJob = new Map();
  for (const th of S.threads) {
    if (!byJob.has(th.job)) byJob.set(th.job, []);
    byJob.get(th.job).push(th);
  }
  const runJobs = new Set(S.runs.map((r) => r.job));
  for (const run of S.runs.slice(0, 8)) {
    const section = el("section", `run ${run.endedT ? "ended" : "running"}`);
    const head = el("h3");
    head.append(text("span", `${run.endedT ? "■" : "▶"} Run ${run.job}`, "badge"), " ", text("span", run.label, "file"), " ");
    const age = run.endedT ? `ended after ${formatDuration(run.endedT - run.startedT)}` : `running ${formatDuration(t1 - run.startedT)}`;
    head.append(text("span", age, "muted"));
    if (run.error) head.append(" ", text("span", `⚠ ${run.error}`, "error"));
    section.append(head);
    if (run.debugOff) {
      const hint = el("p", "hint");
      hint.append(...richText(debugOffHint(run), run.debugOff.canReveal));
      section.append(hint);
    }
    const threads = byJob.get(run.job) ?? [];
    if (threads.length) section.append(threadTable(threads, recent, t1));
    frag.append(section);
  }
  const orphans = S.threads.filter((th) => !runJobs.has(th.job));
  if (orphans.length) {
    const section = el("section", "run");
    section.append(text("h3", "Threads"));
    section.append(threadTable(orphans, recent, t1));
    frag.append(section);
  }

  if (S.links.length) {
    const section = el("section", "cues");
    section.append(text("h3", "Cues between threads"));
    const list = el("ul");
    for (const link of [...S.links].sort((a, b) => b.lastT - a.lastT).slice(0, 12)) {
      const li = el("li");
      li.append(
        swatchName(link.from),
        text("span", ` —:${link.name}→ `, "arrow"),
        swatchName(link.to),
        text("span", ` ×${link.count} · ${formatDuration(t1 - link.lastT)} ago`, "muted")
      );
      list.append(li);
    }
    section.append(list);
    frag.append(section);
  }

  root.replaceChildren(frag);
  if (focusKey) root.querySelector(`[data-focus-key="${CSS.escape(focusKey)}"]`)?.focus();
}

function threadTable(threads, recent, t1) {
  const table = el("table");
  const head = el("tr");
  for (const h of ["Thread", "State", "Iterations", "Sounds", "Activity (4 s)", "Last sound", "Code"]) head.append(text("th", h));
  const thead = el("thead");
  thead.append(head);
  table.append(thead);
  const body = el("tbody");
  for (const th of [...threads].sort((a, b) => a.order - b.order)) {
    const st = threadState(th, t1);
    const tr = el("tr", st.cls);
    const name = el("td");
    name.append(swatchName(th.key));
    tr.append(name);
    tr.append(text("td", `${st.icon} ${st.label}`, `state ${st.cls}`));
    tr.append(text("td", th.kind === "live_loop" ? String(th.iterations) : "–", "num"));
    tr.append(text("td", String(th.sounds), "num"));
    const trace = text("td", activityTrace(recent.get(th.key) ?? [], t1), "trace");
    trace.style.color = colorOf(th.key);
    tr.append(trace);
    tr.append(text("td", th.last ?? "–", "last"));
    const code = el("td");
    if (th.canReveal) {
      const btn = text("button", th.where ?? "open", "link");
      btn.dataset.focusKey = `code:${th.key}`;
      btn.title = `Open the code of ${threadLabel(th)}`;
      btn.dataset.thread = th.key;
      code.append(btn);
    } else {
      code.append(text("span", "–", "muted"));
    }
    tr.append(code);
    body.append(tr);
  }
  table.append(body);
  return table;
}

function swatchName(key) {
  const th = S.byKey.get(key);
  const span = el("span", "who");
  const sw = el("span", "swatch");
  sw.style.background = colorOf(key);
  span.append(sw, th ? threadLabel(th) : key);
  return span;
}

function el(tag, cls) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  return node;
}

function text(tag, content, cls) {
  const node = el(tag, cls);
  node.textContent = content;
  return node;
}

const processRoot = $("process");
processRoot.addEventListener("pointerdown", () => {
  holdUntil = Date.now() + 600;
});
processRoot.addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-thread]");
  if (btn) vscode.postMessage({ type: "reveal", thread: btn.dataset.thread });
  const line = e.target.closest("button[data-debug-off]");
  if (line) vscode.postMessage({ type: "revealDebugOff", job: Number(line.dataset.debugOff) });
});

// ---------------------------------------------------------------- hover and click
function hitAt(canvas, e) {
  const r = canvas.getBoundingClientRect();
  const px = e.clientX - r.left;
  const py = e.clientY - r.top;
  for (let i = hits.length - 1; i >= 0; i--) {
    const hb = hits[i];
    if (px >= hb.x - 2 && px <= hb.x + hb.w + 2 && py >= hb.y && py <= hb.y + hb.h) return hb;
  }
  return undefined;
}

function hideTip() {
  tip.hidden = true;
}

for (const canvas of [timeline, piano]) {
  canvas.addEventListener("mousemove", (e) => {
    const hb = hitAt(canvas, e);
    const revealable = hb?.th && S.byKey.get(hb.th)?.canReveal;
    canvas.style.cursor = revealable ? "pointer" : "default";
    if (!hb) return hideTip();
    tip.textContent = hb.text;
    tip.hidden = false;
    const main = document.querySelector("main").getBoundingClientRect();
    const tx = Math.min(e.clientX - main.left + 12, main.width - tip.offsetWidth - 4);
    const ty = e.clientY - main.top + 14 + tip.offsetHeight > main.height ? e.clientY - main.top - tip.offsetHeight - 8 : e.clientY - main.top + 14;
    tip.style.left = `${Math.max(4, tx)}px`;
    tip.style.top = `${Math.max(4, ty)}px`;
  });
  canvas.addEventListener("mouseleave", hideTip);
  canvas.addEventListener("click", (e) => {
    const hb = hitAt(canvas, e);
    if (hb?.th && S.byKey.get(hb.th)?.canReveal) vscode.postMessage({ type: "reveal", thread: hb.th });
  });
}

selectTab(S.tab);
vscode.postMessage({ type: "ready" });
