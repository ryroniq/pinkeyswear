// UI wiring. All logic that matters for numbers lives in engine.ts / model.ts / drills.ts and is tested without a browser.
import { append, clearData, loadAll } from "./db.ts";
import { MIN_SHARED, dayOf } from "./days.ts";
import { byteSize, exportDoc, fmtBytes, mergeStore, parseDoc } from "./persist.ts";
import { Cell, Dir, divBin, heatCells, timeBin, timeEdges } from "./heat.ts";
import { TryRow, WordLog, scaleFor, tabsHtml, tryRowHtml, wordSummary } from "./trylog.ts";
import { BOARDS, CODE_POS, FINGER_NAME, Finger, Pos, fingerMap, handBoundary, homeKeys, positions } from "./geometry.ts";
import { Layout, PRESETS, QWERTY_LAYOUT, layoutId, swapTokens, missingLetters, parseLayout, presetOf, presetText, toText } from "./layout.ts";
import { Board, PAIR_SETS, gapPairs, pairSet, pickBalanced, pickSeqs, seqKind } from "./drills.ts";
import { Attempt, Hold, PressResult, Run, RunConfig, Store, newStore } from "./engine.ts";
import { DEFAULT_FACTOR, FACTOR_MIN, Model, PairDetail, factorByDay, drift, fingerRows, kindRows, pairRows, threeKeyRows, wpmOf, wpmTarget } from "./model.ts";
import { BUILTIN, Entry, draw, filterEntries, ngrams, parseVocab } from "./words.ts";
import { Diff, Est } from "./stats.ts";
import { LiveGroup, LiveVal, Tally, calibrateLive, practiceLive, seqLive } from "./live.ts";
import { DEFAULT_GOAL, DayTime, PressClock, addTime, dayTotal, fmtHours, fmtMin, goalShare, goalText, lastDays, prune, streak } from "./practicetime.ts";

type Tab = "pairs" | "seq" | "practice" | "free" | "stats" | "setup";
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const val = (id: string) => ($<HTMLSelectElement>(id)).value;
const esc = (s: string) => s.replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));

const S = { board: "stagger", left: "std" as "angle" | "std", right: "std" as "std" | "wide", layout: QWERTY_LAYOUT, custom: "", qlabels: true,
  input: "char" as "char" | "emulate", letters: new Set<string>(), fold: { opts: false, live: false }, guided: false, goal: DEFAULT_GOAL };
// ---------- saved settings (localStorage) ----------
// OLD_SETTINGS: the key used while the app was called Key Reach, read when nothing is saved under the new one
const SETTINGS = "pinkeyswear.settings", OLD_SETTINGS = "keyreach.settings";
const savedSettings: any = (() => { try { const s = JSON.parse(localStorage.getItem(SETTINGS) ?? localStorage.getItem(OLD_SETTINGS) ?? "null"); return s?.format === 1 ? s : null; } catch { return null; } })();
if (savedSettings) {
  for (const k of ["board", "left", "right", "layout", "custom", "qlabels", "input", "fold", "guided", "goal"] as const) if (savedSettings[k] != null) (S as any)[k] = savedSettings[k];
  S.letters = new Set(savedSettings.letters ?? []);
}
const controlIds = () => [...document.querySelectorAll<HTMLInputElement | HTMLSelectElement>("#drill select[id], #drill input[id]")].map(e => e.id);
let settingsReady = false;   // not before the saved values are back in the controls
function saveSettings() {
  if (!settingsReady) return;
  const controls: Record<string, string | boolean> = {};
  for (const id of controlIds()) { const e = $<HTMLInputElement>(id); controls[id] = e.type === "checkbox" ? e.checked : e.value; }
  try { localStorage.removeItem(OLD_SETTINGS); localStorage.setItem(SETTINGS, JSON.stringify({ format: 1, board: S.board, left: S.left, right: S.right, layout: S.layout, custom: S.custom, qlabels: S.qlabels, input: S.input, fold: S.fold, guided: S.guided, goal: S.goal, letters: [...S.letters], controls })); } catch { /* storage off: settings just aren't kept */ }
}
function restoreControls() {
  const c = savedSettings?.controls ?? {};
  for (const id of controlIds()) if (id in c) { const e = $<HTMLInputElement>(id); if (e.type === "checkbox") e.checked = !!c[id]; else if (id !== "w-vocab" || [...(e as unknown as HTMLSelectElement).options].some(o => o.value === c[id])) e.value = String(c[id]); }
}
const stores = new Map<string, Store>();
let tab: Tab = "pairs", run: Run | null = null, timer = 0;
let P: Pos[] = [], byId: Record<string, Pos> = {}, FM: Record<string, Finger> = {}, L: Layout, B: Board, LAY = "";
const rowOf = (id: string) => byId[id].r;
const store = () => { const k = `${S.board}|${S.left}|${S.right}`; if (!stores.has(k)) stores.set(k, newStore()); return stores.get(k)!; };
const model = () => new Model(store(), { fm: FM, rowOf, lay: LAY });
const ch = (id: string) => L.chr[id] ?? "?";
const isDrillTab = () => tab === "pairs" || tab === "seq" || tab === "practice";   // tabs with runs (timed)

// ---------- physical model ----------
function rebuild() {
  P = positions(S.board); byId = Object.fromEntries(P.map(p => [p.id, p]));
  FM = fingerMap(S); L = parseLayout(S.layout); LAY = layoutId(L);
  B = { use: P.filter(p => FM[p.id] && L.chr[p.id]).map(p => p.id), fm: FM, home: homeKeys(S), rowOf };
  drawKeyboard(); layoutCheck(); paintLetters(); paintPools(); paintLive(); saveSettings();
}

const kb = $("kb"), arrows = $("arrows");
let U = 48;
/** Draws the keys into `host` (a .kbd) at a size that fits its width, with the line between the hands; returns the key unit. */
function drawKeys(host: HTMLElement, before: Node | null, make: (p: Pos, el: HTMLElement) => void): number {
  host.querySelectorAll(".k").forEach(e => e.remove());
  const u = Math.max(26, Math.min(60, host.clientWidth / 13.2));
  host.style.setProperty("--u", u + "px");
  host.style.setProperty("--kw", (Math.max(...P.map(p => p.x)) + .94) * u + "px");   // the keyboard's drawn width
  for (const p of P) {
    const el = document.createElement("div");
    el.dataset.id = p.id; el.style.left = p.x * u + "px"; el.style.top = p.r * u * 1.06 + "px";
    make(p, el); host.insertBefore(el, before);
  }
  // a stepped line between the hands, behind the keys, so it shows in the gaps
  const rh = u * 1.06, gap = rh - u * .94;
  const pts = handBoundary(P, FM).flatMap(({ r, x }) => [[x * u, r * rh - gap / 2], [x * u, r * rh + u * .94 + gap / 2]]);
  host.querySelector("svg.split")!.innerHTML = pts.length ? `<path d="M${pts.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join("L")}"/>` : "";
  return u;
}
function keyFace(p: Pos, el: HTMLElement, home: string[]) {
  const f = FM[p.id], c = L.chr[p.id];
  el.className = "k" + (f ? " f" + f[1] : " off") + (f && !c ? " mod" : "") + (home.includes(p.id) ? " home" : "");
  el.innerHTML = `<b>${esc(c ?? L.label[p.id] ?? "")}</b><small>${S.qlabels && c !== p.id ? esc(p.id) : ""}</small><span class="n"></span>`;
  if (!run && [...lit.values()].includes(p.id)) el.classList.add("press");
}
function drawKeyboard() {
  const home = homeKeys(S);
  U = drawKeys(kb, arrows, (p, el) => keyFace(p, el, home));
  drawLayoutKeys();
}

// keys held down between runs (e.code -> position): lit, and lit again when a keyboard is redrawn
const lit = new Map<string, string>();
// Setup: the layout drawn as it is typed; pick two keys to swap their tokens in the text
let swapFrom: string | null = null;
function drawLayoutKeys() {
  const host = $("ukb"); if (!host.clientWidth) return;   // hidden tab: drawn when Setup opens
  const home = homeKeys(S);
  drawKeys(host, null, (p, el) => {
    keyFace(p, el, home);
    el.tabIndex = 0; el.setAttribute("role", "button");
    if (p.id === swapFrom) el.classList.add("hsel");
    el.onclick = () => pickSwap(p.id);
    el.onkeydown = e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); pickSwap(p.id); } else if (e.key === "Escape") { swapFrom = null; drawLayoutKeys(); } };
  });
}
function pickSwap(id: string) {
  if (swapFrom == null || swapFrom === id) { swapFrom = swapFrom === id ? null : id; drawLayoutKeys(); }
  else {
    lt.value = S.layout = swapTokens(S.layout, swapFrom, id); swapFrom = null;
    paintPreset(); rebuild();
    $("ukb").querySelector<HTMLElement>(`.k[data-id="${CSS.escape(id)}"]`)?.focus();
  }
}
new ResizeObserver(() => drawLayoutKeys()).observe($("ukb"));
new ResizeObserver(() => { const nu = Math.max(26, Math.min(60, kb.clientWidth / 13.2)); if (Math.abs(nu - U) > .5) { drawKeyboard(); if (run?.cur) mark(run.cur, run.step); } }).observe(kb);
const keyEl = (id: string) => kb.querySelector<HTMLElement>(`.k[data-id="${CSS.escape(id)}"]`)!;

function clearMarks() {
  kb.querySelectorAll<HTMLElement>(".k").forEach(e => { e.classList.remove("dim", "cur", "tgt", "ok", "bad", "want"); e.querySelector(".n")!.textContent = ""; });
  arrows.innerHTML = "";
}
function mark(keys: string[], step: number) {
  clearMarks();
  for (const p of P) if (!keys.includes(p.id)) keyEl(p.id).classList.add("dim");   // every key, also those that type nothing
  keys.forEach((id, i) => {
    const el = keyEl(id), n = el.querySelector(".n")!;
    n.textContent = n.textContent ? n.textContent + "·" + (i + 1) : String(i + 1);
    if (i < step) el.classList.add("ok"); else if (i === step) { el.classList.remove("ok"); el.classList.add("cur"); } else if (!el.classList.contains("cur")) el.classList.add("tgt");
  });
  const ctr = (id: string) => [byId[id].x * U + U * .46, byId[id].r * U * 1.06 + U * .46];
  let g = `<defs><marker id="ah" viewBox="0 0 10 10" refX="6" refY="5" markerWidth="3.5" markerHeight="3.5" orient="auto"><path d="M0,0L10,5L0,10z" fill="var(--hot)"/></marker></defs>`;
  for (let i = 0; i + 1 < keys.length; i++) {
    const [x1, y1] = ctr(keys[i]), [x2, y2] = ctr(keys[i + 1]), dx = x2 - x1, dy = y2 - y1, d = Math.hypot(dx, dy);
    if (d < 1) continue;
    const m = Math.min(U * .4, d * .27), ux = dx / d, uy = dy / d;
    g += `<line x1="${x1 + ux * m}" y1="${y1 + uy * m}" x2="${x2 - ux * m * 1.15}" y2="${y2 - uy * m * 1.15}" stroke="var(--hot)" stroke-width="${Math.max(2.5, U * .07)}" stroke-linecap="round" marker-end="url(#ah)"/>`;
  }
  arrows.innerHTML = g;
}

// ---------- cue line and last tries ----------
const cue = $("cue"), info = $("info"), progress = $("progress"), tries = $("tries");
function paintCue(keys: string[], step: number, miss = false) {
  const sep = tab === "practice" ? "" : `<span class="sep">→</span>`;
  cue.innerHTML = keys.map((id, i) => `<span class="c${i < step ? " done" : i === step ? " at" : ""}">${esc(ch(id))}</span>`).join(sep);
  cue.classList.toggle("miss", miss);
}
const handsOf = (keys: string[]) => keys.map(k => FM[k][0]).join("");
function describe(keys: string[]) {
  if (keys.length === 2) { const m = model(); return `${FINGER_NAME[FM[keys[0]][1]]} → ${FINGER_NAME[FM[keys[1]][1]]} · ${m.kind(keys[0], keys[1])}`; }
  return `${handsOf(keys)} · ${seqKind(handsOf(keys))}`;
}
function repLabel(r: Run) {
  if (r.cfg.until) return `try ${r.rep} of up to ${r.cfg.reps}` + (r.rep === 1 ? " · warm-up" : "") + (r.target ? ` · target ${Math.round(r.target.total * r.cfg.until.tol)} ms (${r.target.label})` : "");
  return r.repeated ? `${r.rep} of ${r.cfg.reps} in a row` + (r.rep === 1 ? " · warm-up, kept apart" : "") : "";
}
const showKb = () => tab !== "practice" || $<HTMLInputElement>("w-kb").checked;

interface TryLine { text: string; label: string; ivs: number[]; exp: number[] | null; verdict?: string; vclass?: string; wrong?: string; goal?: string }
// one log per tab: Calibrate and Sequences each keep their own last tries
const TRIES: Record<string, TryLine[]> = { pairs: [], seq: [] };
const PLOG = new WordLog();   // the practice log: tries with bars, one tab per word
function addTry(t: TryLine) { const l = TRIES[run?.cfg.mode ?? tab] ??= []; l.unshift(t); if (l.length > 50) l.pop(); paintTries(); }
const clearLogs = () => { TRIES.pairs = []; TRIES.seq = []; PLOG.clear(); };
function addPracticeTry(keys: string[], t: TryRow) { PLOG.add(keys.join(" "), t); paintTries(); }
$("wtabs").onclick = e => {
  const b = (e.target as HTMLElement).closest<HTMLButtonElement>("button.wt"); if (!b) return;
  PLOG.sel = PLOG.words[+b.dataset.i!].key; b.blur(); paintTries();
};
function paintTries() {
  const p = tab === "practice";
  tries.classList.toggle("plog", p); $("wtabs").hidden = !p;
  $("tries-legend").innerHTML = p
    ? `tries of the selected word, newest first · <i class="sw ref"></i> ${val("w-mode") === "until" ? "target" : "time expected from your pair times"} · your time: ` +
      `<i class="sw b-fast"></i> 10% or more faster <i class="sw b-ok"></i> within 10% <i class="sw b-slow"></i> 10–25% slower <i class="sw b-vslow"></i> over 25% slower`
    : `last tries, newest first · step times in ms, <span class="slow">red</span> = slower than its share of the target`;
  if (p) {
    const narrow = tries.clientWidth < 560;   // then "try 2" goes above the row instead of beside it
    tries.classList.toggle("narrow", narrow);
    const rows = PLOG.selected?.rows ?? [], sc = scaleFor(rows, tries.clientWidth - (narrow ? 12 : 120));
    $("wtabs").innerHTML = tabsHtml(PLOG);
    const w = PLOG.selected, line = w ? wordSummary(w) : "";
    tries.innerHTML = (line ? `<li class="wsum">${esc(line)}</li>` : "") + rows.map(t => tryRowHtml(t, sc)).join(""); return;
  }
  tries.innerHTML = (TRIES[tab] ?? []).map(t => {
    const steps = t.ivs.map((v, i) => {
      const ex = t.exp ? Math.round(t.exp[i]) : null, cls = ex == null ? "" : v - ex > 15 ? "slow" : ex - v > 15 ? "fast" : "";
      return `<span class="st">${esc(t.text[i])}${esc(t.text[i + 1])} <i class="${cls}">${Math.round(v)}</i>${ex == null ? "" : `/${ex}`}</span>`;
    }).join("");
    const head = `<b>${esc(t.text)}</b> <span class="muted">${t.label}</span>`;
    if (t.wrong) return `<li>${head} · <span class="wrong">${t.wrong}</span> ${steps}</li>`;
    const sum = t.ivs.reduce((a, b) => a + b, 0);
    return `<li>${head} · ${Math.round(sum)} ms · ${Math.round(wpmOf(t.ivs))} wpm${t.goal ?? ""}${t.verdict ? ` · <span class="${t.vclass}">${t.verdict}</span>` : ""} <span class="sts">${steps}</span></li>`;
  }).join("");
}

// ---------- runs ----------
function practiceItems(m: Model): string[][] {
  const vocab = parseVocab(val("w-vocab") === "custom" ? S.custom : BUILTIN[val("w-vocab")].text);
  const pool = practicePool(vocab), n = +val("w-n");
  const weight = val("w-focus") === "slow"
    ? (e: Entry) => { let x = 0; for (let i = 0; i + 1 < e.text.length; i++) x += m.excess(L.pos[e.text[i]], L.pos[e.text[i + 1]]); return e.w * (1 + x / 25); }
    : (e: Entry) => e.w;
  return draw(pool, n, Math.random, weight).map(w => [...w].map(c => L.pos[c]));
}
const vocabNow = () => parseVocab(val("w-vocab") === "custom" ? S.custom : BUILTIN[val("w-vocab")]?.text ?? "");
function practicePool(vocab: Entry[]): Entry[] {
  const typeable = (c: string) => !!L.pos[c] && B.use.includes(L.pos[c]);
  const useLetters = $<HTMLInputElement>("w-useletters").checked;
  const f = (minLen: number) => ({ minLen, letters: S.letters, useLetters, typeable });
  const src = val("w-src"), out: Entry[] = [];
  if (src === "w" || src === "m") out.push(...filterEntries(vocab, f(+val("w-min"))));
  const base = filterEntries(vocab, { ...f(3), useLetters: false });
  if (src === "t" || src === "m") out.push(...filterEntries(ngrams(base, 3), f(3)).slice(0, 400));
  if (src === "q" || src === "m") out.push(...filterEntries(ngrams(base, 4), f(4)).slice(0, 400));
  return out;
}

function start() {
  stop(true);
  if (!isDrillTab()) return;
  let items: string[][], cfg: RunConfig;
  if (tab === "pairs") {
    const set = val("p-set"), size = +val("p-size");
    if (set === "gaps") { const m = model(); items = gapPairs(B, (a, c) => m.pairObs(a, c).length, size, Math.random); }
    else items = pickBalanced(pairSet(B, set), size, B, Math.random);
    cfg = { mode: "pairs", reps: +val("p-reps") };
  } else if (tab === "seq") {
    const lv = val("s-len");
    items = pickSeqs(B, +val("s-n"), lv === "34" ? [3, 4] : [+lv], $<HTMLInputElement>("s-sf").checked, Math.random); cfg = { mode: "seq", reps: +val("s-reps") };
  } else {
    const m = model(); items = practiceItems(m);
    if (val("w-mode") === "until") {
      const wpm = Math.max(10, +$<HTMLInputElement>("w-wpm").value || 40), byWpm = val("w-tgt") === "wpm";
      cfg = { mode: "practice", reps: +val("w-cap"), until: { target: k => byWpm ? wpmTarget(m, k, wpm) : m.predict(k), tol: byWpm ? 1 : +val("w-tol") } };
    } else cfg = { mode: "practice", reps: +val("w-reps") };
  }
  clearEcho(); lit.clear(); kb.querySelectorAll(".press").forEach(e => e.classList.remove("press"));
  if (tab === "practice") PLOG.clear(); else TRIES[tab] = [];   // a new run starts its own tab's log afresh
  paintTries();
  if (!items.length) { info.textContent = "Nothing to practise with these settings (check the layout, the set or the letter filter)."; return; }
  run = new Run(items, cfg, store());
  if (tab === "practice") { psid = run.sid; ptally = cfg.until ? { reached: [], missed: 0 } : null; pgoal = cfg.until && val("w-tgt") === "wpm" ? Math.max(10, +$<HTMLInputElement>("w-wpm").value || 40) : null; }
  ($("start") as HTMLButtonElement).blur();
  show(400);
}
function show(delay: number) {
  clearTimeout(timer);
  const r = run!;
  if (r.finished) return finish();
  progress.textContent = `${r.done + 1} / ${r.total}`;
  paintCue(r.cur!, 0);
  info.textContent = (r.cur!.length <= 4 && tab !== "practice" ? describe(r.cur!) + " · " : "") + repLabel(r) + (r.attemptNo > 1 ? ` · again (${r.attemptNo})` : "");
  if (showKb()) mark(r.cur!, 0); else clearMarks();
  timer = window.setTimeout(() => r.arm(), delay);
}
function stop(silent = false) {
  clearTimeout(timer);
  if (run && !silent) finish("stopped");
  run = null;
}
function finish(word = "done") {
  const r = run; run = null; clearTimeout(timer); clearMarks();
  if (!r) return;
  cue.innerHTML = ""; progress.textContent = word;
  const timed = store().attempts.filter(a => a.sid === r.sid && a.ivs && a.rep !== 1).length;
  info.textContent = `${timed} timed attempts, ${r.misses} wrong key${r.misses === 1 ? "" : "s"}.` + (r.cfg.until ? ` Target reached on ${r.passed}, not reached on ${r.missed}.` : "") + " See stats.";
}

function onResult(res: PressResult) {
  const r = run!;
  if (res.type === "step") { paintCue(r.cur!, res.step); if (showKb()) mark(r.cur!, res.step); return; }
  if (res.type === "ignored") return;
  const a = res.attempt, text = toText(L, a.keys), label = a.rep ? `try ${a.rep}` : "";
  const tg = res.type === "complete" ? res.target : r.target;   // the run may already be on the next item
  const exp = tg && a.mode === "practice" && r.cfg.until ? tg.steps.map(v => v * r.cfg.until!.tol) : null;
  // the practice log compares with the target, or without one with the time expected from the user's pair times
  const ref = a.mode !== "practice" ? null : exp ?? model().predict(a.keys).steps;
  if (res.type === "wrong") {
    const w = a.wrong!, typed = w.pos ? ch(w.pos) : w.key;
    if (ref) addPracticeTry(a.keys, { text, label, ivs: [], ref, wrong: { step: w.step - 1, typed } }); else addTry({ text, label, ivs: [], exp, wrong: `key ${w.step}: typed ${esc(typed)} for ${esc(ch(res.want))}` });
    paintCue(a.keys, w.step - 1, true);
    info.textContent = `typed ${typed} instead of ${ch(res.want)}: same again`;
    if (showKb()) { mark(a.keys, w.step - 1); if (w.pos && keyEl(w.pos)) { keyEl(w.pos).classList.remove("dim"); keyEl(w.pos).classList.add("bad"); } keyEl(res.want).classList.add("want"); }
    timer = window.setTimeout(() => show(0), 900);
    return;
  }
  const v = res.verdict, vclass = v === "reached" ? "pass" : "fail";
  if (a.mode === "pairs" || a.mode === "seq") lastItem[a.mode] = a.keys;
  else if (ptally && v === "reached") ptally.reached.push(a.rep); else if (ptally && v === "not reached") ptally.missed++;
  setTimeout(() => paintLive(true));   // after the key event
  if (ref) addPracticeTry(a.keys, { text, label, ivs: a.ivs!, ref, pass: v === "reached", verdict: v ? (res.requeued ? v + ", comes back at the end" : v) : undefined });
  else addTry({ text, label, ivs: a.ivs!, exp, verdict: v ? (res.requeued ? v + ", comes back at the end" : v) : undefined, vclass,
    goal: r.cfg.until && tg ? ` (target ${Math.round(tg.total * r.cfg.until.tol)} ms)` : "" });
  paintCue(a.keys, a.keys.length);
  info.textContent = a.ivs!.map(x => Math.round(x)).join(" + ") + ` = ${Math.round(a.ivs!.reduce((x, y) => x + y, 0))} ms` + (v ? ` · ${v}` : "");
  timer = window.setTimeout(() => show(0), 260);
}

// Between runs, typing is echoed: the key lights up and the character goes into the cue box, so the layout,
// the finger map and emulation can be checked. Oldest characters drop out when the box is full.
// The drill tabs echo into the cue box over the drill keyboard; Setup into its own box beside the layout keyboard.
let echo: { c: string; ok: boolean }[] = [];
const echoOn = () => isDrillTab() || tab === "setup";
const echoBox = () => tab === "setup" ? $("ucue") : cue;
const echoKeyEl = (pos: string) => (tab === "setup" ? $("ukb") : kb).querySelector<HTMLElement>(`.k[data-id="${CSS.escape(pos)}"]`);
function clearEcho() { echo = []; cue.innerHTML = ""; $("ucue").innerHTML = ""; }
function echoKey(e: KeyboardEvent) {
  const ep = S.input === "emulate" ? CODE_POS[e.code] : undefined;
  let pos: string | null = null, c: string | undefined;
  if (ep) { pos = ep; c = L.chr[ep]; }
  else if ([...e.key].length === 1) { c = e.key === " " ? " " : e.key.toLowerCase(); pos = c !== " " && S.input !== "emulate" ? L.pos[c] ?? null : null; }
  else return false;
  const el = pos && (tab === "setup" || showKb()) ? echoKeyEl(pos) : null;
  if (el) { el.classList.add("press"); lit.set(e.code, pos!); }
  if (c !== undefined) { echo.push({ c, ok: c === " " || pos != null }); paintEcho(); }
  return true;
}
function paintEcho() {
  if (echo.length > 200) echo = echo.slice(-200);
  const html = () => `<span class="echo">${echo.map(x => x.c === " " ? `<span class="sp">␣</span>` : `<span${x.ok ? "" : ' class="bad"'}>${esc(x.c)}</span>`).join("")}</span>`;
  const box = echoBox();
  box.classList.remove("miss"); box.innerHTML = html();
  const room = box.clientWidth - 28;
  while (echo.length > 1 && (box.firstElementChild as HTMLElement).scrollWidth > room) { echo.shift(); box.innerHTML = html(); }
}
const unlight = (code: string) => { const p = lit.get(code); if (p) { lit.delete(code); if (![...lit.values()].includes(p)) document.querySelectorAll(`.k.press[data-id="${CSS.escape(p)}"]`).forEach(e => e.classList.remove("press")); } };

addEventListener("keydown", e => {
  const t = e.target as HTMLElement;
  if (t.closest?.("input, textarea, select")) return;
  if (e.key === "Escape") { if (run) { e.preventDefault(); stop(); } else if (echoOn()) clearEcho(); return; }
  if (!run) {
    if (e.key === "Backspace" && echoOn()) { e.preventDefault(); echo.pop(); if (echo.length) paintEcho(); else echoBox().innerHTML = ""; return; }
    if (e.key === "Enter" && isDrillTab() && !t.closest?.("button, a")) { e.preventDefault(); start(); return; }
    // Space on a focused Setup key picks it for a swap; anywhere else (a tab button after a click, say) it is echoed
    if (e.key === " " && t.matches?.(".k[role=button]")) return;   // (the key may already be redrawn, so not by its container)
    if (echoOn() && !e.ctrlKey && !e.metaKey && !e.altKey && !e.repeat && e.key !== "Enter" && echoKey(e)) e.preventDefault();
    return;
  }
  countPress(e);
  if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
  // emulating: the physical key gives the position, the layout gives the character
  const ep = S.input === "emulate" ? CODE_POS[e.code] : undefined;
  if (ep) {
    e.preventDefault();
    const c = L.chr[ep];
    onResult(run.press(c ? ep : null, c ?? e.code, e.timeStamp, e.code));
  } else {
    if ([...e.key].length !== 1) return;          // Shift, Tab, arrows...
    e.preventDefault();
    if (e.key === " ") return;                     // a space between words is not a mistake
    const c = e.key.toLowerCase();
    onResult(run.press(S.input === "emulate" ? null : L.pos[c] ?? null, c, e.timeStamp, e.code));
  }
  flush();
});
addEventListener("keyup", e => { unlight(e.code); if (run) { run.release(e.code, e.timeStamp); flush(); } });

// ---------- saved timing data (IndexedDB) ----------
let dataState: "loading" | "ok" | "off" = "loading", dataError = "";
const savedRecs = new WeakSet<object>();
/** Gives new records their date (epoch ms and local day) and saves them. Called after every press and release. */
function flush() {
  for (const st of stores.values()) for (const r of [...st.attempts, ...st.holds] as (Attempt | Hold)[])
    if (r.at == null) { if ("keys" in r) r.lay = LAY; r.t = Math.round(r.t * 10) / 10; r.at = Math.round(performance.timeOrigin + r.t); r.day = dayOf(r.at); }   // whole ms is enough for a date
  if (dataState !== "ok") return;
  for (const [k, st] of stores) {
    const as = st.attempts.filter(a => !savedRecs.has(a)), hs = st.holds.filter(h => !savedRecs.has(h));
    if (!as.length && !hs.length) continue;
    for (const r of [...as, ...hs]) savedRecs.add(r);
    append(k, as, hs, st.nextSid).catch(e => { dataState = "off"; dataError = String(e?.message ?? e); paintUsage(); });
  }
}
async function loadData() {
  try {
    const saved = await loadAll();
    for (const [k, s] of saved) {
      for (const r of [...s.attempts, ...s.holds]) savedRecs.add(r);
      const cur = stores.get(k);   // anything typed while loading is newer
      if (cur) { s.attempts.push(...cur.attempts); s.holds.push(...cur.holds); s.nextSid = Math.max(s.nextSid, cur.nextSid); }
      stores.set(k, s);
    }
    dataState = "ok";
  } catch (e: any) { dataState = "off"; dataError = String(e?.message ?? e); }
  flush(); paintUsage(); paintLive();
  if (tab === "stats") paintStats();
}

function paintUsage() {
  const el = $("d-usage");
  if (dataState === "loading") { el.textContent = "Loading saved data…"; return; }
  if (dataState === "off") { el.textContent = `Saving doesn't work here${dataError ? ` (${dataError})` : ""}. Open the page from a web server (http://…) rather than as a file.`; return; }
  const doc = exportDoc(stores), bytes = byteSize(doc), all = [...stores.values()];
  const n = all.reduce((x, s) => x + s.attempts.length, 0);
  const days = new Set(all.flatMap(s => [...s.attempts, ...s.holds].map(r => r.day)).filter(Boolean));
  el.innerHTML = !n ? "Nothing saved yet." :
    `Saved: <b>${fmtBytes(bytes)}</b> · ${n.toLocaleString("en")} attempts on ${days.size} day${days.size === 1 ? "" : "s"}` +
    (days.size ? ` · about ${fmtBytes(Math.round(bytes / days.size))} a day` : "") + `<span id="d-quota"></span>`;
  navigator.storage?.estimate?.().then(q => { const s = document.getElementById("d-quota"); if (s && q.quota) s.textContent = ` · the browser allows up to ${fmtBytes(q.quota)} for this site`; }).catch(() => {});
}

const dmsg = (t: string) => $("d-msg").textContent = t;
$("d-export").onclick = () => {
  const url = URL.createObjectURL(new Blob([JSON.stringify(exportDoc(stores))], { type: "application/json" }));
  const a = document.createElement("a"); a.href = url; a.download = `pinkey-swear-${dayOf(Date.now())}.json`; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  dmsg("Exported all timing data.");
};
$("d-import").onclick = () => $<HTMLInputElement>("d-file").click();
$<HTMLInputElement>("d-file").onchange = async e => {
  const input = e.target as HTMLInputElement, f = input.files?.[0]; input.value = "";
  if (!f) return;
  try {
    const doc = parseDoc(await f.text());
    let added = 0, skipped = 0;
    for (const [k, s] of Object.entries(doc.stores)) {
      const into = stores.get(k) ?? stores.set(k, newStore()).get(k)!;
      const r = mergeStore(into, s); added += r.attempts.length; skipped += r.skipped;
      for (const x of [...r.attempts, ...r.holds]) savedRecs.add(x);
      if (dataState === "ok" && (r.attempts.length || r.holds.length)) await append(k, r.attempts, r.holds, into.nextSid);
    }
    dmsg(`Imported ${added.toLocaleString("en")} attempts` + (skipped ? ` (${skipped.toLocaleString("en")} were already here)` : "") + ".");
  } catch (err: any) { dmsg(err?.message ?? String(err)); }
  paintUsage();
};
// clearing asks first, in the page (no browser pop-up)
let pending: (() => void) | null = null;
function ask(text: string, yes: string, act: () => void) { $("d-ask").textContent = text; $("d-yes").textContent = yes; pending = act; $("d-confirm").hidden = false; }
$("d-no").onclick = () => { $("d-confirm").hidden = true; pending = null; };
$("d-yes").onclick = () => { $("d-confirm").hidden = true; const f = pending; pending = null; f?.(); };
$("d-clear").onclick = () => ask("Delete all saved timing data, for every board and finger map? This can't be undone: export first if you want a copy.", "Delete timing data", async () => {
  if (run) stop();
  try { if (dataState === "ok") await clearData(); stores.clear(); clearLogs(); lastItem.pairs = lastItem.seq = null; psid = 0; ptally = null; paintTries(); paintLive(); dmsg("Timing data deleted."); }
  catch (e: any) { dmsg(`Couldn't delete: ${e?.message ?? e}`); }
  paintUsage();
});
$("d-reset").onclick = () => ask("Put every setting back to its default (layout, finger map, practice options, custom words)? Timing data stays.", "Reset settings", () => {
  settingsReady = false; try { localStorage.removeItem(SETTINGS); localStorage.removeItem(OLD_SETTINGS); } catch { /* nothing saved */ }
  location.reload();
});

// ---------- numbers beside Calibrate and Sequences ----------
// Repainted after each finished attempt; a value that changed since then flashes, so it is clear what the attempt moved.
const lastItem: Record<"pairs" | "seq", string[] | null> = { pairs: null, seq: null };
let psid = 0, ptally: Tally | null = null, pgoal: number | null = null;   // the last practice run: its id, verdicts, WPM goal
const fmtRatio = (e: Est) => `×${e.med!.toFixed(2)}` + (e.lo != null ? ` <span class="ci">[${e.lo.toFixed(2)}, ${e.hi!.toFixed(2)}]</span>` : "") + ` <span class="ci">n=${e.n}</span>`;
const fmtLive = (v: LiveVal) => "text" in v ? esc(v.text) : "diff" in v ? (v.diff.d == null ? `<span class="ci">no data</span>` : fmtDiff(v.diff)) : v.ratio && v.est.med != null ? fmtRatio(v.est) : fmtEst(v.est, v.unit ?? " ms");
function paintLive(flash = false) {
  const el = $("live");
  if (!isDrillTab() || !B) return;
  const old = new Map([...el.querySelectorAll<HTMLElement>("[data-k]")].map(e => [e.dataset.k!, e.querySelector(".lval")!.innerHTML]));
  const m = model(), name = (ids: string[]) => ids.map(ch).join("");
  const groups: LiveGroup[] = tab === "pairs" ? calibrateLive(m, pairSet(B, val("p-set")), lastItem.pairs, name) : tab === "seq" ? seqLive(m, lastItem.seq, name)
    : practiceLive(m, new Model({ ...store(), attempts: store().attempts.filter(a => a.sid !== psid) }, m.c), psid ? store().attempts.filter(a => a.sid === psid) : [], ptally, pgoal, name);
  const label = (r: LiveGroup["rows"][number]) => r.pick && r.pick.some(id => /\p{L}/u.test(ch(id)))
    ? `<button class="chip lpick" data-ids="${esc(r.pick.join(" "))}" title="add its letters to the letter filter">${esc(r.label)}</button>` : esc(r.label);
  el.innerHTML = `<p class="muted">Medians with a 95% interval. A number flashes when the last try changed it.` +
    (tab === "practice" ? " Click a slow pair to practise words with its letters." : "") + `</p>` +
    groups.map(g => `<h4>${esc(g.title)}</h4><dl>` + g.rows.map(r =>
      `<div data-k="${esc(tab + "|" + r.k)}"><dt>${label(r)}${r.note ? `<small>${esc(r.note)}</small>` : ""}</dt><dd class="lval">${fmtLive(r.val)}</dd></div>`).join("") + `</dl>`).join("");
  if (flash) for (const e of el.querySelectorAll<HTMLElement>("[data-k]")) {
    const was = old.get(e.dataset.k!);
    if (was != null && was !== e.querySelector(".lval")!.innerHTML) e.classList.add("flash");
  }
}

// a slow pair's letters go into the letter filter (and turn it on)
$("live").onclick = e => {
  const b = (e.target as HTMLElement).closest<HTMLButtonElement>("button.lpick"); if (!b) return;
  for (const id of b.dataset.ids!.split(" ")) { const c = ch(id); if (/\p{L}/u.test(c)) S.letters.add(c); }
  $<HTMLInputElement>("w-useletters").checked = true; b.blur();
  paintLetters(); paintPools(); saveSettings();
};
// the settings and the numbers fold away; the choice is kept
for (const k of ["opts", "live"] as const) {
  const d = $<HTMLDetailsElement>("f-" + k);
  d.open = !S.fold[k];
  d.addEventListener("toggle", () => { S.fold[k] = !d.open; saveSettings(); if (d.open && k === "live") paintLive(); });
}

// ---------- stats ----------
const r0 = (x: number | null) => x == null ? "–" : String(Math.round(x)).replace("-", "−");
const fmtEst = (e: Est, unit = " ms") => e.med == null ? `<span class="ci">no data</span>` :
  `${r0(e.med)}${unit}` + (e.lo != null ? ` <span class="ci">[${r0(e.lo)}, ${r0(e.hi)}]</span>` : "") + ` <span class="ci">n=${e.n}</span>`;
const fmtDiff = (d: Diff) => d.d == null ? "–" : d.lo == null ? `${d.d > 0 ? "+" : ""}${r0(d.d)} <span class="noise">too few</span>` :
  d.noise ? `${d.d > 0 ? "+" : ""}${r0(d.d)} <span class="noise">within noise</span>` : `<b>${d.d > 0 ? "+" : ""}${r0(d.d)}</b> <span class="ci">[${r0(d.lo)}, ${r0(d.hi)}]</span>`;
const pname = (a: string, b: string) => `${esc(ch(a))}${esc(ch(b))} <span class="ci">${esc(a)}${esc(b)}</span>`;

// ---------- pair heat map (stats) ----------
const heat = { sel: "", dir: "from" as Dir, mode: "time" as "time" | "kind" };
const handWord = (id: string) => FM[id][0] === "L" ? "left" : "right";
const kindLabel = (m: Model, a: string, b: string) => { const k = m.kind(a, b); return k === "hand switch" ? k : `${k} (${handWord(a)})`; };
function paintHeat(m: Model) {
  const host = document.getElementById("hkb"); if (!host) return;
  if (!B.use.includes(heat.sel)) heat.sel = B.home.find(id => B.use.includes(id) && FM[id] === "L2") ?? B.use[0];   // left index home
  const cells = new Map(heatCells(m, B.use, heat.sel, heat.dir).map(c => [c.id, c]));
  // one colour scale for all pairs, so a colour means the same time whichever key is picked
  const measured: number[] = [];
  for (const a of B.use) for (const b of B.use) if (m.pairObs(a, b).length) measured.push(m.pairEst(a, b));
  const edges = timeEdges(measured), details = new Map<string, PairDetail>();
  const detail = (c: Cell) => details.get(c.id) ?? details.set(c.id, m.pairDetail(c.a, c.b)).get(c.id)!;
  const showDetail = (id: string | null) => {
    const c = id ? cells.get(id) : undefined;
    if (!c) { $("hdet").innerHTML = `Pairs ${heat.dir} <b>${esc(ch(heat.sel))}</b> (${handWord(heat.sel)} ${FINGER_NAME[FM[heat.sel][1]]}).<br>Point at a key for its numbers; click a key to pick it.`; return; }
    const d = detail(c);
    $("hdet").innerHTML = `<b>${pname(c.a, c.b)}</b> · ${kindLabel(m, c.a, c.b)} · estimate <b>${Math.round(d.est)} ms</b> from ${d.n} measurement${d.n === 1 ? "" : "s"}` +
      ` (its kind: ${Math.round(d.prior)} ms)<br>drill ${fmtEst(d.drill)} · in context ${fmtEst(d.ctx)} · against its kind ${fmtDiff(d.vsKind)}`;
  };
  drawKeys(host, null, (p, el) => {
    const c = cells.get(p.id), ch0 = L.chr[p.id];
    el.innerHTML = `<b>${esc(ch0 ?? L.label[p.id] ?? "")}</b><small></small>`;
    if (p.id === heat.sel) { el.className = "k hsel"; el.querySelector("small")!.textContent = heat.dir === "from" ? "from" : "to"; return; }
    if (!c) { el.className = "k off"; return; }
    el.tabIndex = 0; el.onfocus = () => showDetail(p.id); el.setAttribute("role", "button"); el.setAttribute("aria-label", `${ch0}: pick this key`);
    if (!c.n) { el.className = "k hnone"; el.querySelector("small")!.textContent = "–"; return; }
    let cls: string, txt: string;
    if (heat.mode === "time") { cls = "h-s" + timeBin(c.est, edges); txt = String(Math.round(c.est)); }
    else { const d = detail(c).vsKind, k = divBin(d); cls = "h-d" + (k < 0 ? "m" + -k : "p" + k); txt = d.d == null ? "–" : (d.d > 0 ? "+" : "") + Math.round(d.d); }
    el.className = "k " + cls + (c.n < 3 ? " hfew" : "");
    el.querySelector("small")!.textContent = txt;
  });
  // over a gap between keys, keep what is shown; back to the summary only when the pointer leaves the keyboard
  host.onpointerover = e => { const id = (e.target as HTMLElement).closest<HTMLElement>(".k")?.dataset.id; if (id) showDetail(id); };
  host.onpointerleave = () => showDetail(null);
  const pick = (e: Event) => { const id = (e.target as HTMLElement).closest<HTMLElement>(".k")?.dataset.id; if (id && cells.has(id)) { heat.sel = id; paintHeat(m); (host.querySelector(`.k[data-id="${CSS.escape(id)}"]`) as HTMLElement | null)?.focus(); } };
  host.onclick = pick;
  host.onkeydown = e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); pick(e); } };
  showDetail(null);
  $("hleg").innerHTML = heat.mode === "time"
    ? (edges.length ? edges.map((v, i) => `<span><i class="sw2 h-s${i}"></i>${i ? `${edges[i - 1]}–${v}` : `under ${v}`}</span>`).join("") + `<span><i class="sw2 h-s6"></i>${edges[5]}+ ms</span>` : "")
    : [["m3", "50+ ms faster"], ["m2", "25–50 faster"], ["m1", "10–25 faster"], ["p0", "within 10 ms, or within noise"], ["p1", "10–25 slower"], ["p2", "25–50 slower"], ["p3", "50+ ms slower"]]
        .map(([k, t]) => `<span><i class="sw2 h-d${k}"></i>${t}</span>`).join("");
  $("hleg").innerHTML += `<span><i class="sw2 hnone"></i>no data</span><span><i class="sw2 ${heat.mode === "time" ? "h-s3" : "h-dp2"} hfew"></i>faded: under 3 measurements</span>`;
}

// practice time: the last 30 days as bars against the goal, the streak, and totals
const PT_DAYS = 30;
const dayLabel = (d: string) => new Date(d + "T12:00:00").toLocaleDateString("en", { month: "short", day: "numeric" });
function practiceTimeHtml(): string {
  const today = dayOf(Date.now()), ds = lastDays(ptime, today, PT_DAYS), goalMs = S.goal * 60000;
  const top = Math.max(goalMs * 1.25, ...ds.map(d => d.ms), 60000), on = ds.filter(d => d.ms > 0).length;
  const st = streak(ptime, today, S.goal), week = ds.slice(-7).reduce((a, d) => a + d.ms, 0), month = ds.reduce((a, d) => a + d.ms, 0);
  const sum = [
    S.goal ? `<b>${st}</b> day${st === 1 ? "" : "s"} in a row at your goal of ${S.goal} min` + (st && dayTotal(ptime, today) < goalMs ? " (today not reached yet)" : "") : "no daily goal set",
    `last 7 days <b>${fmtHours(week)}</b>`, `last ${PT_DAYS} days <b>${fmtHours(month)}</b> on ${on} day${on === 1 ? "" : "s"}`,
  ].join(" · ");
  const bars = ds.map(d => `<span class="ptd${S.goal && d.ms >= goalMs ? " met" : ""}${d.day === today ? " today" : ""}" data-t="${esc(dayLabel(d.day) + (d.day === today ? " (today)" : ""))}: ${esc(fmtMin(d.ms))}${S.goal && d.ms >= goalMs ? ", goal met" : ""}"><i style="height:${(100 * d.ms / top).toFixed(1)}%"></i></span>`).join("");
  const labels = ds.map((d, i) => `<span>${i % 7 === 2 || d.day === today ? esc(d.day === today ? "today" : dayLabel(d.day)) : ""}</span>`).join("");
  const goalLine = S.goal ? `<div class="ptgoal" style="bottom:${(100 * goalMs / top).toFixed(1)}%"></div>` : "";
  const legend = S.goal ? `<span class="ptkey"><i class="met"></i>goal met</span><span class="ptkey"><i></i>below the goal</span><span class="ptkey"><i class="line"></i>goal, ${S.goal} min</span>` : "";
  return `<h2>practice time</h2><p class="muted">${sum}. Counted while you type in Calibrate, Sequences, Practice and Free; a pause of 5 seconds or more is a break. Set the goal with the bar at the top right.</p>` +
    `<div class="ptchart" role="img" aria-label="Practice time per day, last ${PT_DAYS} days: ${esc(ds.filter(d => d.ms > 0).map(d => `${dayLabel(d.day)} ${fmtMin(d.ms)}`).join(", ") || "none")}">` +
    `${goalLine}<div class="ptbars">${bars}</div></div><div class="ptx" aria-hidden="true">${labels}</div><p class="muted ptread">${legend}<span id="pt-read">Point at a day to see its time.</span></p>`;
}
$("stats").addEventListener("mouseover", e => { const b = (e.target as HTMLElement).closest<HTMLElement>(".ptd"); if (b) $("pt-read").textContent = b.dataset.t!; });

function paintStats() {
  const st = store(), m = model(), el = $("stats");
  const all = st.attempts, wrong = all.filter(a => a.wrong).length;
  if (!all.length) { el.innerHTML = practiceTimeHtml() + `<h2>your data</h2><p class="muted">Nothing measured yet with this board and finger map. Start with calibrate.</p>`; return; }
  const days = [...new Set(all.map(a => a.day ?? ""))].sort(), today = all.filter(a => (a.day ?? "") === m.today).length;
  let h = practiceTimeHtml() + `<h2>your data</h2><p class="muted">${all.length} attempts` + (days.length > 1 ? ` on ${days.length} days (${today} today)` : "") +
    `, ${wrong} wrong key${wrong === 1 ? "" : "s"}.` + (days.length > 1 ? ` Times from other days are corrected for that day's overall speed (see days, at the end), so they count in today's terms.` : "") + ` Numbers are medians with a 95% bootstrap interval in brackets and the count n. A difference marked <span class="noise">within noise</span> has an interval that includes zero: the data can't tell the two apart yet.</p>`;

  h += `<h3>pairs on the keyboard</h3><p class="muted">Pick a key: the other keys show the time of each pair from it (or to it). ` +
    `Each time is an estimate that starts at the time of its kind (one-row move, hand switch…) and moves to the pair's own measurements, from drills and real typing, as they come in.</p>` +
    `<div class="bar"><label>pairs <select id="h-dir"><option value="from">from the picked key</option><option value="to">to the picked key</option></select></label>` +
    `<label>colour <select id="h-mode"><option value="time">time</option><option value="kind">against its kind</option></select></label></div>` +
    `<div id="hkb" class="kbd"><svg class="split" aria-hidden="true"></svg></div><div id="hleg" class="hleg muted"></div><div id="hdet" class="muted" aria-live="polite"></div>`;
  h += `<h3>drills against real typing</h3><p class="muted">Drill = calibration pairs after warm-up, with any layout. In context = the same kind of step inside sequences and on the first try of practice words, with the layout in Setup. `;
  h += m.factorFromData ? `For the same pairs, in-context steps take <b>×${m.factor.toFixed(2)}</b> <span class="ci">[${m.factorEst.lo!.toFixed(2)}, ${m.factorEst.hi!.toFixed(2)}], ${m.factorEst.n} steps</span> the drill time; practice targets use this factor.`
    : `Not enough steps measured both ways yet (${m.factorEst.n} of ${FACTOR_MIN}), so targets use a default factor of ×${DEFAULT_FACTOR}.`;
  h += `</p><div class="tablewrap"><table><tr><th>kind</th><th>drill</th><th>in context</th><th>context − drill</th></tr>` +
    kindRows(m).map(k => `<tr><td>${k.kind}</td><td>${fmtEst(k.drill)}</td><td>${fmtEst(k.ctx)}</td><td>${fmtDiff(k.diff)}</td></tr>`).join("") + `</table></div>`;

  const fd = factorByDay(m);
  if (fd.length) h += `<h3>learning this layout</h3><p class="muted">Words and sequences typed with the layout in Setup, per day: how much longer a step takes than the same pair in drills. ` +
    `Drills count for every layout, so this falls as the layout becomes familiar.</p><div class="tablewrap"><table><tr><th>day</th><th>in context ÷ drill</th></tr>` +
    fd.map(r => `<tr><td>${esc(r.day || "unknown")}</td><td>×${r.est.med!.toFixed(2)}` + (r.est.lo != null ? ` <span class="ci">[${r.est.lo.toFixed(2)}, ${r.est.hi!.toFixed(2)}]</span>` : "") + ` <span class="ci">n=${r.est.n}</span></td></tr>`).join("") + `</table></div>`;
  h += `<h3>fingers</h3><p class="muted">Landing = drill time of pairs that end on this finger. Hold = how long keys stay down (keydown to keyup), from all modes, today only.</p><div class="tablewrap"><table><tr><th>finger</th><th>landing</th><th>hold</th></tr>` +
    fingerRows(m).map(f => `<tr><td>${f.f[0] === "L" ? "left" : "right"} ${FINGER_NAME[f.f[1]]}</td><td>${fmtEst(f.land)}</td><td>${fmtEst(f.hold)}</td></tr>`).join("") + `</table></div>`;

  const tk = threeKeyRows(m);
  h += `<h3>three-key context</h3><p class="muted">The second step of a three-key run, by what came before (sequences and first tries of words).</p><div class="tablewrap"><table><tr><th>step</th><th>time</th></tr>` +
    tk.rows.map(r => `<tr><td>${r.label}</td><td>${fmtEst(r.est)}</td></tr>`).join("") +
    tk.contrasts.map(c => `<tr><td>${c.label}</td><td>${fmtDiff(c.diff)}</td></tr>`).join("") + `</table></div>`;

  const dr = drift(m);
  h += `<h3>drift during today</h3>` + (dr ? `<p class="muted">Each drill time against its pair's median, first third against last third of today's drills. Positive = slower later (fatigue), negative = faster (warming up or learning).</p><table><tr><td>first third</td><td>${fmtEst(dr.first)}</td></tr><tr><td>last third</td><td>${fmtEst(dr.last)}</td></tr><tr><td>last − first</td><td>${fmtDiff(dr.diff)}</td></tr></table>` : `<p class="muted">Needs at least 30 timed drill pairs.</p>`);

  const rows = pairRows(m);
  h += `<h3>pairs, slowest first</h3><p class="muted">vs kind = this pair against all pairs of the same kind and hand; a bold value is a real difference.</p><div class="tablewrap"><table><tr><th>pair</th><th>kind</th><th>drill</th><th>vs kind</th><th>in context</th><th>misses</th></tr>` +
    rows.map(r => `<tr><td>${pname(r.a, r.b)}</td><td>${r.kind}</td><td>${fmtEst(r.est)}</td><td>${fmtDiff(r.vsKind)}</td><td>${fmtEst(r.ctx)}</td><td class="num">${r.misses || ""}</td></tr>`).join("") + `</table></div>`;
  if (days.length > 1) {
    h += `<h3>days</h3><p class="muted">How much slower each day was than the reference day, from the pairs typed on more than one day. This offset is taken out before days are combined; a day with too little in common with the others is left out (its data stays saved).</p>` +
      `<div class="tablewrap"><table><tr><th>day</th><th>attempts</th><th>offset</th><th>shared measurements</th></tr>` +
      days.map(d => {
        const o = m.days.get(d), n = all.filter(a => (a.day ?? "") === d).length;
        const off = o && !o.used ? `<span class="noise">left out: ${o.shared ? `only ${o.shared} measurement${o.shared === 1 ? "" : "s"}` : "no pairs"} in common with other days (needs ${MIN_SHARED})</span>` :
          !o || !o.corrected ? `<span class="noise">no pairs in common with other days: counted as it is</span>` : o.ref ? "reference" :
          `${o.off > 0 ? "+" : ""}${r0(o.off)} ms` + (o.ci.lo != null ? ` <span class="ci">[${r0(o.ci.lo)}, ${r0(o.ci.hi)}]</span>` + (o.ci.lo <= 0 && o.ci.hi! >= 0 ? ` <span class="noise">within noise</span>` : "") : ` <span class="noise">too few</span>`);
        return `<tr><td>${esc(d || "unknown")}</td><td class="num">${n}</td><td>${off}</td><td class="num">${o?.shared ?? 0}</td></tr>`;
      }).join("") + `</table></div>`;
  }
  el.innerHTML = h;
  const dir = $<HTMLSelectElement>("h-dir"), mode = $<HTMLSelectElement>("h-mode");
  dir.value = heat.dir; mode.value = heat.mode;
  dir.onchange = () => { heat.dir = dir.value as Dir; paintHeat(m); };
  mode.onchange = () => { heat.mode = mode.value as typeof heat.mode; paintHeat(m); };
  paintHeat(m);
}

// ---------- guide ----------
// On a first visit the guide is open; "Got it" closes it for good, and the link in the header brings it back.
// One line under the tabs says what each tab is for.
const TAB_HINT: Record<Tab, string> = {
  pairs: "Type the two keys shown, several times in a row. The first time is a warm-up; the others measure the move between the keys.",
  seq: "Type short runs of keys that mix both hands. Only the first try of each counts as real typing.",
  practice: "Type real words until you reach the target. Pick letters, or click a slow pair under your numbers, to get words that have them.",
  stats: "What your data shows so far. Numbers in brackets are 95% intervals; \"within noise\" means the data can't tell yet.",
  free: "Type the words shown, or anything you like. Nothing is marked wrong or timed: you just see what you pressed.",
  setup: "Set this once: your keyboard, which finger presses which key, and your layout. Type anywhere here to check your keys.",
};
function showGuide(on: boolean) { $("guide").hidden = !on; if (!on && !S.guided) { S.guided = true; saveSettings(); } }
$("guide-close").onclick = () => showGuide(false);
$("guide-setup").onclick = () => { showGuide(false); setTab("setup"); };
$("guide-show").onclick = () => { showGuide(true); $("guide").scrollIntoView({ behavior: "smooth" }); };
// the emulation note leads to the layout in Setup
$("emu-note").onclick = e => { e.preventDefault(); setTab("setup"); $("u-layout-h").scrollIntoView({ behavior: "smooth" }); };
$("guide").addEventListener("click", e => { const b = (e.target as HTMLElement).closest<HTMLButtonElement>("button.tablink"); if (b) setTab(b.dataset.go as Tab); });

// ---------- controls ----------
function setTab(t: Tab) {
  if (run) stop();
  tab = t;
  document.querySelectorAll<HTMLButtonElement>("nav button").forEach(b => b.setAttribute("aria-selected", String(b.dataset.tab === t)));
  $("drill").classList.toggle("on", isDrillTab() || t === "free");
  $("free").hidden = t !== "free"; $("drill").classList.toggle("freeon", t === "free");
  $("opts-free").classList.toggle("on", t === "free"); $("opts-words").classList.toggle("on", t === "practice" || t === "free"); $("stats").classList.toggle("on", t === "stats"); $("setup").classList.toggle("on", t === "setup");
  for (const m of ["pairs", "seq", "practice"]) $("opts-" + m).classList.toggle("on", m === t);
  clearEcho(); info.textContent = isDrillTab() ? "press enter or click start · type to check your keys (esc clears)" : ""; progress.textContent = "";
  kb.classList.toggle("hide", !showKb());
  clearMarks(); paintTries();
  if (t === "stats") paintStats();
  paintLive();
  if (t === "setup") { paintUsage(); drawLayoutKeys(); }
  $("emu-note").hidden = !((isDrillTab() || t === "free") && S.input === "emulate");
  if (t === "free") { if (!fwords.length) newWords(); fed.focus(); }
  $("tabhint").textContent = TAB_HINT[t];
}
document.querySelectorAll<HTMLButtonElement>("nav button").forEach(b => b.onclick = () => setTab(b.dataset.tab as Tab));
$("start").onclick = () => start();
$("stop").onclick = () => stop();

function paintPools() {
  if (!B) return;
  const n = pairSet(B, val("p-set")).length;
  $("p-pool").textContent = `${n} pairs in this set`;
  const vocab = parseVocab(val("w-vocab") === "custom" ? S.custom : BUILTIN[val("w-vocab")]?.text ?? "");
  $("w-pool").textContent = `${practicePool(vocab).length} items match`;
}
function paintLetters() {
  const letters = Object.keys(L.pos).filter(c => /\p{L}/u.test(c) && B.use.includes(L.pos[c])).sort();
  $("w-letters").innerHTML = letters.map(c => `<button class="chip${S.letters.has(c) ? " on" : ""}" data-c="${esc(c)}">${esc(c)}</button>`).join("");
}
$("w-letters").onclick = e => {
  const b = (e.target as HTMLElement).closest<HTMLButtonElement>("button"); if (!b) return;
  const c = b.dataset.c!; S.letters.has(c) ? S.letters.delete(c) : S.letters.add(c);
  b.classList.toggle("on"); b.blur();
  if (S.letters.size) $<HTMLInputElement>("w-useletters").checked = true;
  paintPools(); saveSettings(); if (tab === "free") newWords();
};
$("w-clear").onclick = () => { S.letters.clear(); $<HTMLInputElement>("w-useletters").checked = false; paintLetters(); paintPools(); saveSettings(); if (tab === "free") newWords(); };
document.addEventListener("change", saveSettings); document.addEventListener("input", saveSettings);
function paintPracticeOpts() {
  const until = val("w-mode") === "until", wpm = val("w-tgt") === "wpm";
  $("w-until").style.display = until ? "contents" : "none"; $("w-fixed").style.display = until ? "none" : "contents";
  $("w-wpmwrap").style.display = wpm ? "" : "none"; $("w-tolwrap").style.display = wpm ? "none" : "";
}
for (const id of ["w-mode", "w-tgt"]) $(id).onchange = () => { paintPracticeOpts(); paintTries(); };
let triesW = 0;
new ResizeObserver(() => { if (tab === "practice" && Math.abs(tries.clientWidth - triesW) > 8) { triesW = tries.clientWidth; paintTries(); } }).observe(tries);
$("p-set").addEventListener("change", () => paintLive());
for (const id of ["p-set", "w-src", "w-vocab", "w-min", "w-useletters"]) $(id).addEventListener("change", paintPools);
$("w-kb").onchange = () => kb.classList.toggle("hide", !showKb());

$<HTMLSelectElement>("p-set").innerHTML = Object.entries(PAIR_SETS).map(([k, v]) => `<option value="${k}">${v}</option>`).join("");
$<HTMLSelectElement>("u-board").innerHTML = Object.entries(BOARDS).map(([k, v]) => `<option value="${k}">${v.name}</option>`).join("");
function paintVocabSelect() {
  const sel = $<HTMLSelectElement>("w-vocab"), cur = sel.value || "en";
  const n = parseVocab(S.custom).length;
  sel.innerHTML = Object.entries(BUILTIN).map(([k, v]) => `<option value="${k}">${v.name}</option>`).join("") + `<option value="custom">my own words${n ? ` (${n})` : ""}</option>`;
  sel.value = [...sel.options].some(o => o.value === cur) ? cur : "en";
  paintCustom();
}
// the box for the user's own words shows only while they are the source
function paintCustom() { $("w-custom").hidden = $<HTMLSelectElement>("w-vocab").value !== "custom"; }
$("w-vocab").addEventListener("change", paintCustom);

function layoutCheck() {
  const miss = missingLetters(L), n = Object.keys(L.pos).length;
  const unusable = Object.entries(L.pos).filter(([, id]) => !FM[id]).map(([c]) => c);
  // problems that change what can be practised are shown as warnings; punctuation on a free key (] on QWERTY) is only noted
  const freeLetters = unusable.filter(c => /[a-z]/.test(c)), freeOther = unusable.filter(c => !/[a-z]/.test(c));
  const warn = [
    miss.length && `letters without a key: ${miss.join(" ")} (words with them are left out)`,
    freeLetters.length && `letters on keys without a finger: ${freeLetters.join(" ")} (never drilled)`,
    L.dupes.length && `listed twice: ${L.dupes.join(" ")}`,
    L.tooLong.length && `row ${L.tooLong.join(", ")} has too many keys`,
  ].filter(Boolean) as string[];
  $("u-check").innerHTML = `${n} characters mapped` + (miss.length ? "" : "; all 26 letters placed") +
    (freeOther.length ? `; on keys this finger map leaves free: ${esc(freeOther.join(" "))}` : "") + "." +
    warn.map(w => ` <span class="warn" role="alert">⚠ ${esc(w)}</span>`).join("");
}
const lt = $<HTMLTextAreaElement>("u-layout"); lt.value = S.layout;
const sel = (id: string, v: string, f: (v: string) => void) => { const e = $<HTMLSelectElement>(id); e.value = v; e.onchange = () => { if (run) stop(); f(e.value); rebuild(); }; };
sel("u-board", S.board, v => S.board = v);
sel("u-input", S.input, v => S.input = v as typeof S.input);
// a preset follows the finger map (wide and angle versions); a layout the user typed is left alone
const followPreset = (f: () => void) => (v: string) => { const p = presetOf(S.layout); f(); if (p) lt.value = S.layout = presetText(p, S); paintPreset(v); };
const ps = $<HTMLSelectElement>("u-preset");
function paintPreset(_?: string) {
  const p = presetOf(S.layout);
  ps.innerHTML = (p ? "" : `<option value="">custom</option>`) + PRESETS.map(q => `<option value="${q.id}">${q.name}</option>`).join("");
  ps.value = p?.id ?? "";
}
ps.onchange = () => { const p = PRESETS.find(q => q.id === ps.value); if (!p) return; if (run) stop(); lt.value = S.layout = presetText(p, S); paintPreset(); rebuild(); };
sel("u-left", S.left, followPreset(() => S.left = $<HTMLSelectElement>("u-left").value as typeof S.left));
sel("u-right", S.right, followPreset(() => S.right = $<HTMLSelectElement>("u-right").value as typeof S.right));
lt.oninput = () => { S.layout = lt.value; paintPreset(); rebuild(); };
paintPreset();
$<HTMLInputElement>("u-qlabels").onchange = e => { S.qlabels = (e.target as HTMLInputElement).checked; drawKeyboard(); };
const vt = $<HTMLTextAreaElement>("u-vocab");
const vcheck = () => { const n = parseVocab(S.custom).length; $("u-vcheck").textContent = n ? `${n} words.` : ""; };
vt.oninput = () => { S.custom = vt.value; vcheck(); paintVocabSelect(); paintPools(); };

// ---------- free typing ----------
// Random words from the practice word list and filters, and a text box to type them in (or anything else).
// Nothing is checked, timed or saved as timing data. When emulating, each key press inserts the character the layout
// puts on that physical key; everything else (cursor, selection, lines, copy and paste, undo) is the browser's own.
// The text is kept in localStorage; the words change every few seconds while the box has focus.
const FREE_TEXT = "pinkeyswear.free";
const fed = $<HTMLTextAreaElement>("fed"), ftime = $("ftime");
let fwords: string[] = [], felapsed = 0, flast = 0;
try { fed.value = localStorage.getItem(FREE_TEXT) ?? ""; } catch { /* storage off */ }
function newWords() {
  const pool = practicePool(vocabNow());
  fwords = pool.length ? draw(pool, +val("f-n"), Math.random) : [];
  $("fwords").innerHTML = fwords.length ? fwords.map(w => `<span>${esc(w)}</span>`).join(" ")
    : `<span class="muted">No words match these settings (check the layout or the letter filter).</span>`;
  felapsed = 0; ftime.style.width = "0";
}
/** The character a key press types into the box: emulating, the layout's character on that physical key (upper case
 *  with Shift, for letters); null when the browser should handle the key itself. */
function freeChar(e: KeyboardEvent): string | null {
  if (S.input !== "emulate" || e.ctrlKey || e.metaKey || e.altKey) return null;
  const ep = CODE_POS[e.code]; if (!ep) return null;
  const c = L.chr[ep] ?? "";   // a key that types nothing in the layout types nothing here
  return e.shiftKey ? c.toUpperCase() : c;
}
function insertText(c: string) {
  // execCommand keeps the browser's undo; setRangeText where it isn't supported
  if (!document.execCommand("insertText", false, c)) { fed.setRangeText(c, fed.selectionStart, fed.selectionEnd, "end"); fed.dispatchEvent(new Event("input")); }
}
fed.addEventListener("keydown", e => {
  if (e.key === "Escape") { fed.blur(); return; }
  countPress(e);
  if (e.key === "Tab" && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) { e.preventDefault(); newWords(); return; }
  const ep = S.input === "emulate" ? CODE_POS[e.code] : [...e.key].length === 1 ? L.pos[e.key.toLowerCase()] : undefined;
  if (ep && !e.ctrlKey && !e.metaKey && !e.altKey) { kb.querySelector(`.k[data-id="${CSS.escape(ep)}"]`)?.classList.add("press"); lit.set(e.code, ep); }
  const c = freeChar(e);
  if (c != null) { e.preventDefault(); if (c) insertText(c); }
});
let fsave = 0;
fed.addEventListener("input", () => { clearTimeout(fsave); fsave = window.setTimeout(() => { try { localStorage.setItem(FREE_TEXT, fed.value); } catch { /* storage off */ } }, 300); });
$("fnext").onclick = () => { newWords(); fed.focus(); };
$("fclear").onclick = () => { fed.focus(); fed.select(); if (fed.value) insertText(""); if (fed.value) { fed.value = ""; fed.dispatchEvent(new Event("input")); } };
for (const id of ["f-n", "w-src", "w-vocab", "w-min", "w-useletters"]) $(id).addEventListener("change", () => { if (tab === "free") newWords(); });
$("f-every").addEventListener("change", () => { felapsed = 0; ftime.style.width = "0"; });
// the clock runs only while the box has focus and the page is visible, so words don't go by unseen
setInterval(() => {
  const now = performance.now(), dt = now - flast; flast = now;
  const every = +val("f-every") * 1000;
  if (tab !== "free" || !every || document.activeElement !== fed || document.hidden) return;
  felapsed += Math.min(dt, 500);
  if (felapsed >= every) newWords(); else ftime.style.width = `${100 * felapsed / every}%`;
}, 100);

// ---------- daily practice time ----------
// Counted from key presses in runs and in the Free box (practicetime.ts): a gap of 5 s or more is a break.
// Kept per day and tab in localStorage, apart from the timing data; the goal is a setting.
const TIME_KEY = "pinkeyswear.time";
const TAB_NAME: Record<string, string> = { pairs: "Calibrate", seq: "Sequences", practice: "Practice", free: "Free" };
const MOD_KEYS = new Set(["Shift", "Control", "Alt", "Meta", "CapsLock", "AltGraph"]);
// what's saved, plus what this page added since its last save: another open page may have saved in between,
// so a save adds this page's new time to what's stored instead of writing its own copy over it
const readTime = (): DayTime => { try { return JSON.parse(localStorage.getItem(TIME_KEY) ?? "{}") ?? {}; } catch { return {}; } };
let ptime: DayTime = readTime(), unsaved: DayTime = {};
const pclock = new PressClock();
let tsave = 0;
function saveTime() {
  clearTimeout(tsave);
  if (!Object.keys(unsaved).length) return;
  const all = readTime();
  for (const [d, tabs] of Object.entries(unsaved)) for (const [t, ms] of Object.entries(tabs)) addTime(all, d, t, ms);
  prune(all, dayOf(Date.now()));
  try { localStorage.setItem(TIME_KEY, JSON.stringify(all)); ptime = all; unsaved = {}; } catch { /* storage off: kept for this visit only */ }
}
function countPress(e: KeyboardEvent) {
  if (MOD_KEYS.has(e.key)) return;
  const ms = pclock.press(e.timeStamp);
  if (!ms) return;
  const today = dayOf(Date.now());
  addTime(ptime, today, tab, ms); addTime(unsaved, today, tab, ms);
  paintGoal();
  clearTimeout(tsave); tsave = window.setTimeout(saveTime, 1000);
}
addEventListener("pagehide", saveTime);
function paintGoal() {
  const today = dayOf(Date.now()), ms = dayTotal(ptime, today), met = !!S.goal && ms >= S.goal * 60000;
  $("gtxt").textContent = goalText(ms, S.goal);
  $("gfill").style.width = `${100 * goalShare(ms, S.goal)}%`;
  $("goal").classList.toggle("met", met); $("goal").classList.toggle("nogoal", !S.goal);
  if (!$("goal-pop").hidden) {
    const by = Object.entries(ptime[today] ?? {}).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
    $("g-tabs").textContent = by.length ? "Today: " + by.map(([t, v]) => `${TAB_NAME[t] ?? t} ${fmtMin(v)}`).join(" · ") : "Nothing typed today yet.";
  }
}
const gsel = $<HTMLSelectElement>("g-goal");
gsel.value = String(S.goal);
gsel.onchange = () => { S.goal = +gsel.value; saveSettings(); paintGoal(); };
function showGoalPop(on: boolean) { $("goal-pop").hidden = !on; $("goal").setAttribute("aria-expanded", String(on)); paintGoal(); }
$("goal").onclick = () => { showGoalPop($("goal-pop").hidden); ($("goal") as HTMLButtonElement).blur(); };
document.addEventListener("click", e => { if (!$("goal-pop").hidden && !(e.target as HTMLElement).closest(".goalwrap")) showGoalPop(false); });
setInterval(paintGoal, 60000);   // a new day starts at 0

// timer resolution in this browser (privacy rounding): smallest non-zero step of performance.now()
function clockRes() {
  let best = Infinity, last = performance.now();
  for (let i = 0; i < 20000; i++) { const t = performance.now(); if (t !== last) { best = Math.min(best, t - last); last = t; } }
  const r = best < 0.01 ? best.toFixed(3) : best.toFixed(2);
  $("clock").textContent = `timer ${r} ms${(self as any).crossOriginIsolated ? " · isolated" : ""}`;
}

vt.value = S.custom; $<HTMLInputElement>("u-qlabels").checked = S.qlabels; vcheck();
paintVocabSelect(); restoreControls(); paintCustom(); paintPracticeOpts(); settingsReady = true; rebuild(); setTab("pairs"); showGuide(!S.guided); clockRes(); paintGoal(); loadData();
(window as any).__pks = { store, model, get run() { return run; }, S, get words() { return fwords; }, get time() { return ptime; } };  // for headless tests and the console
