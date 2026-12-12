// The practice log: one row per try, with bars for the target and the actual time of each step.
// Pure: builds HTML strings; main.ts puts them on the page.

export type Band = "fast" | "ok" | "slow" | "vslow";
/** Actual time against its reference: ≥10% faster, within ±10%, 10–25% slower, more than 25% slower. */
export function band(act: number, ref: number): Band {
  const r = act / ref;
  return r <= 0.9 ? "fast" : r <= 1.1 ? "ok" : r <= 1.25 ? "slow" : "vslow";
}

export interface TryRow {
  text: string;            // the characters typed
  label: string;           // "try 2"
  ivs: number[];           // step times (empty on a wrong key)
  ref: number[];           // reference per step: the target's share, or the time expected from the user's pair times
  verdict?: string; pass?: boolean;
  wrong?: { step: number; typed: string };  // step = index of the key that was wrong (0 = first)
}

export const BAR_CAP = 500;        // ms: longer steps are drawn at this length, marked as cut
export const GAP_MIN = 52;         // px: room for "111/86" under a step's bars
export const LETTER_W = 30;        // px: a big letter and its margins
export const SUM_W = 190;          // px: "1513/1200 ms · 48 wpm" after the whole-word bars

const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
const cap = (v: number) => Math.min(v, BAR_CAP);
export const TOT_CAP = 2;          // the whole-word bar is drawn from the real total, cut at this many times the reference
/** Drawn length in ms of a try's whole-word bar: the real total (not its capped steps), at most TOT_CAP × the reference. */
export const totLen = (t: TryRow) => { const a = sum(t.ivs), r = sum(t.ref); return r > 0 ? Math.min(a, TOT_CAP * r) : a; };
/** Width in px of a row's word line (letters and step bars) at `k` px per ms. */
export function wordWidth(t: TryRow, k: number): number {
  let w = t.text.length * LETTER_W;
  for (let i = 0; i + 1 < t.text.length; i++) w += Math.max(GAP_MIN, k * cap(Math.max(t.ivs[i] ?? 0, t.ref[i] ?? 0)));
  return w;
}
export interface Scale { step: number; tot: number }  // px per ms for step bars and for whole-word bars
/** Scales shared by all rows, so rows compare, each at most 1 px per ms.
 *  step: the largest that fits every word line into `avail` px; a word too long for any scale wraps and is left out.
 *    Never so large that one letter and its step don't fit on a line. If no word fits on one line (a phone),
 *    about three typical steps go on a line.
 *  tot: the largest that fits every whole-word line (bars and the ms · wpm text; on a narrow log the text goes below). */
export function scaleFor(rows: TryRow[], avail: number): Scale {
  const done = rows.filter(t => !t.wrong);
  const fit = rows.filter(t => wordWidth(t, 0) <= avail);
  const widest = Math.max(1, ...done.flatMap(t => t.ivs.map((a, i) => cap(Math.max(a, t.ref[i])))));
  let lo = 0.05, hi = Math.max(lo, Math.min(1, (avail - LETTER_W) / widest));
  if (!fit.length) {
    const steps = done.flatMap(t => t.ivs.map((a, i) => cap(Math.max(a, t.ref[i])))).sort((x, y) => x - y);
    const typical = steps.length ? steps[steps.length >> 1] : 1;
    lo = Math.max(lo, Math.min(hi, (avail / 3 - LETTER_W) / typical));
  } else if (fit.every(t => wordWidth(t, hi) <= avail)) lo = hi;
  else for (let i = 0; i < 30; i++) { const mid = (lo + hi) / 2; if (fit.every(t => wordWidth(t, mid) <= avail)) lo = mid; else hi = mid; }
  const most = Math.max(1, ...done.map(t => Math.max(totLen(t), sum(t.ref))));
  const room = avail - SUM_W >= avail / 2 ? avail - SUM_W : avail;
  return { step: lo, tot: Math.max(0.02, Math.min(1, room / most)) };
}

const esc = (s: string) => s.replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
const px = (v: number) => `${Math.round(v)}px`;

export const SEG_GAP = 2;          // px between the step segments of a whole-word bar (CSS: .tr .bars .ref, .acts gap)
export interface Seg { w: number; cut: boolean }
/** Segments (px) of a whole-word bar, one per step: placed by running total, so with the gaps between them the bar
 *  is exactly k × its total, and the target's bar and the actual bar compare. Drawn up to `limit` ms: the segment that
 *  crosses it ends there, is marked cut, and later steps are left out. */
export function barSegs(vals: number[], k: number, limit = Infinity): Seg[] {
  const out: Seg[] = [];
  let at = 0, cum = 0;
  for (let i = 0; i < vals.length && cum < limit; i++) {
    cum += vals[i];
    const cut = cum > limit, end = Math.round(k * Math.min(cum, limit)), last = cut || i === vals.length - 1;
    out.push({ w: Math.max(1, end - at - (last ? 0 : SEG_GAP)), cut }); at = end;
  }
  return out;
}

export function tryRowHtml(t: TryRow, sc: Scale): string {
  const k = sc.step, kt = sc.tot;
  const who = `<div class="who">${esc(t.label)}${t.verdict ? `<span class="${t.pass ? "pass" : "v"}">${esc(t.verdict)}</span>` : ""}</div>`;
  if (t.wrong) {
    // what was actually typed: the right keys up to the mistake, then the wrong one (the word itself is on its tab)
    const s = t.wrong.step;
    const word = [...t.text].slice(0, s).map(c => `<b>${esc(c)}</b>`).join("") + `<b class="typed">${esc(t.wrong.typed)}</b>`;
    return `<li class="tr">${who}<div class="tb"><div class="tot"><span class="wrong">wrong key: typed ${esc(t.wrong.typed)} for ${esc(t.text[s])}</span></div><div class="word">${word}</div></div></li>`;
  }
  const act = sum(t.ivs), ref = sum(t.ref), bt = band(act, ref), wpm = act ? 12000 * t.ivs.length / act : 0;
  // the target and the actual time, both split by step: each actual step coloured by how it went against its own target
  const refs = barSegs(t.ref, kt).map(g => `<i style="width:${g.w}px"></i>`).join("");
  const acts = barSegs(t.ivs, kt, totLen(t)).map((g, i) => `<i class="act b-${band(t.ivs[i], t.ref[i])}${g.cut ? " cut" : ""}" style="width:${g.w}px"></i>`).join("");
  const tot = `<div class="tot"><span class="bars"><span class="ref">${refs}</span><span class="acts">${acts}</span></span>` +
    `<span class="sum"><i class="b-${bt}">${Math.round(act)}</i>/${Math.round(ref)} ms · ${Math.round(wpm)} wpm</span></div>`;
  // each letter with the step after it, so a long word wraps between steps and never starts a line with bars
  const word = [...t.text].map((c, i) => {
    if (i + 1 >= t.text.length) return `<b>${esc(c)}</b>`;
    const a = t.ivs[i], r = t.ref[i], b = band(a, r), w = Math.max(GAP_MIN, k * cap(Math.max(a, r)));
    return `<span class="u"><b>${esc(c)}</b><span class="gap" style="width:${px(w)}"><i class="ref" style="width:${px(k * cap(r))}"></i>` +
      `<i class="act b-${b}${a > BAR_CAP ? " cut" : ""}" style="width:${px(k * cap(a))}"></i><small><i class="b-${b}">${Math.round(a)}</i>/${Math.round(r)}</small></span></span>`;
  }).join("");
  return `<li class="tr">${who}<div class="tb">${tot}<div class="word">${word}</div></div></li>`;
}

/** Tries grouped by word, one tab per word, newest word first. Only the selected word's tries are shown.
 *  The selection moves to a new word when its first try ends (the best time to look at the last word is
 *  after it is finished and before the next one is done), or when the user picks a tab. */
export interface WordTab { key: string; text: string; rows: TryRow[] }  // rows: newest first
export class WordLog {
  words: WordTab[] = [];
  sel: string | null = null;
  add(key: string, row: TryRow) {
    if (this.words[0]?.key === key) { this.words[0].rows.unshift(row); return; }
    // a new current word, or one that comes back at the end: its tab moves to the front and is selected
    const i = this.words.findIndex(w => w.key === key);
    const w = i >= 0 ? this.words.splice(i, 1)[0] : { key, text: row.text, rows: [] };
    w.rows.unshift(row); this.words.unshift(w); this.sel = key;
  }
  get selected(): WordTab | undefined { return this.words.find(w => w.key === this.sel); }
  clear() { this.words = []; this.sel = null; }
}

export const tabsHtml = (log: WordLog) => log.words.map((w, i) =>
  `<button class="wt" data-i="${i}" aria-pressed="${w.key === log.sel}">${esc(w.text)}</button>`).join("");

/** One line over a word's tries: best and median time of its finished tries, and the try it was reached on. */
export function wordSummary(w: WordTab): string {
  const done = w.rows.filter(t => !t.wrong && t.ivs.length), tot = done.map(t => sum(t.ivs)).sort((a, b) => a - b);
  if (!tot.length) return "";
  const med = tot.length % 2 ? tot[tot.length >> 1] : (tot[tot.length / 2 - 1] + tot[tot.length / 2]) / 2;
  const hit = [...w.rows].reverse().find(t => t.pass);
  return `${done.length} ${done.length === 1 ? "try" : "tries"} · best ${Math.round(tot[0])} ms · median ${Math.round(med)} ms` + (hit ? ` · reached on ${hit.label}` : "");
}
