// The numbers beside a drill (Calibrate, Sequences): what the last attempt changed, from the current model. Pure;
// main.ts formats the rows and flashes the values that changed since the last attempt.
import { Attempt, MAX_STEP } from "./engine.ts";
import { FACTOR_MIN, Model, drift, factorByDay, pairKey, threeKeyRows, wpmOf } from "./model.ts";
import { Diff, Est, medianCI } from "./stats.ts";

// a row's key names what it measures: a value is compared (and flashed) only against the same key
export type LiveVal = { est: Est; ratio?: boolean; unit?: string } | { diff: Diff } | { text: string };
// pick: the row's label is a button that adds these positions' letters to the practice letter filter
export interface LiveRow { k: string; label: string; val: LiveVal; note?: string; pick?: string[] }
export interface LiveGroup { title: string; rows: LiveRow[] }

function factorRow(m: Model): LiveRow {
  return m.factorFromData ? { k: "factor", label: "real typing ÷ drill", val: { est: m.factorEst, ratio: true }, note: "practice targets use it" }
    : { k: "factor", label: "real typing ÷ drill", val: { text: `${m.factorEst.n} of ${FACTOR_MIN} steps` }, note: `until then ×${m.factor}` };
}

/** Calibrate: the pair just typed, how much of the chosen set is measured, today's drills, the drill/context factor. */
export function calibrateLive(m: Model, set: string[][], last: string[] | null, name: (ids: string[]) => string): LiveGroup[] {
  const out: LiveGroup[] = [];
  if (last) {
    const [a, b] = last, k = pairKey(a, b), xs = m.drill.get(k) ?? [];
    const others = (m.kindDrill.get(m.kindKey(a, b)) ?? []);
    out.push({ title: `pair ${name(last)} · ${m.kind(a, b)}`, rows: [
      { k: "drill|" + k, label: "drill time", val: { est: medianCI(xs) } },
      { k: "kind|" + k, label: "kind (same hand)", val: { est: medianCI(others) } },
    ] });
  }
  const today = m.attempts.filter(e => (e.day ?? "") === m.today && e.mode === "pairs" && e.rep >= 2 && e.ivs).length;
  const measured = set.filter(([a, b]) => m.pairMed(a, b) != null).length, dr = drift(m);
  out.push({ title: "so far", rows: [
    { k: "set", label: "pairs in this set measured", val: { text: `${measured} of ${set.length}` }, note: "at least 2 timed tries" },
    { k: "today", label: "timed pairs today", val: { text: String(today) } },
    dr ? { k: "drift", label: "drift today (last − first third)", val: { diff: dr.diff } } : { k: "drift", label: "drift today", val: { text: "needs 30 timed pairs" } },
    factorRow(m),
  ] });
  return out;
}

/** Sequences: each step of the sequence just typed (first tries only, with this layout), today's steps, three-key context. */
export function seqLive(m: Model, last: string[] | null, name: (ids: string[]) => string): LiveGroup[] {
  const out: LiveGroup[] = [];
  if (last) out.push({ title: `sequence ${name(last)} · in context`, rows: last.slice(1).map((b, i) => {
    const a = last[i], k = pairKey(a, b);
    return { k: "ctx|" + k, label: name([a, b]), val: { est: medianCI(m.ctxSteps.filter(s => s.a === a && s.b === b).map(s => s.ms)) } };
  }) });
  const today = m.ctxSteps.filter(s => s.day === m.today).length, tk = threeKeyRows(m).contrasts;
  out.push({ title: "so far", rows: [
    { k: "today", label: "steps in context today", val: { text: String(today) }, note: "first tries, this layout" },
    factorRow(m),
    { k: "rr", label: "roll after roll − after switch", val: { diff: tk[0].diff } },
    { k: "sr", label: "switch after roll − after switch", val: { diff: tk[1].diff } },
  ] });
  return out;
}

/** What the user's run of practice has reached so far (from the verdicts): the try each word was reached on,
 *  and how many times a word ran out of tries. Null when the words are repeated a fixed number of times. */
export interface Tally { reached: number[]; missed: number }

/** Practice: this run (reached, tries, first-try WPM), its slowest steps against the user's own pair times,
 *  and how the in-context/drill factor moved from the previous day to today. `run`: the run's attempts; `before`: the
 *  model without them, so a slow step is measured against the user's usual time and doesn't pull its own reference. */
export function practiceLive(m: Model, before: Model, run: Attempt[], tally: Tally | null, wpmGoal: number | null, name: (ids: string[]) => string): LiveGroup[] {
  const done = run.filter(a => a.ivs && a.ivs.every(v => v < MAX_STEP));
  const rows: LiveRow[] = [];
  if (!run.length) rows.push({ k: "none", label: "nothing typed yet", val: { text: "" } });
  else {
    if (tally) rows.push(
      { k: "reached", label: "words reached", val: { text: String(tally.reached.length) } },
      { k: "missed", label: "not reached", val: { text: String(tally.missed) }, note: "such a word comes back once, at the end" },
      { k: "tries", label: "tries to reach", val: { est: medianCI(tally.reached), unit: "" }, note: "try 1 is the warm-up" });
    rows.push({ k: "wpm", label: "first-try speed", val: { est: medianCI(done.filter(a => a.rep <= 1).map(a => wpmOf(a.ivs!))), unit: " wpm" },
      note: wpmGoal ? `goal ${wpmGoal} wpm` : undefined });
  }
  const out: LiveGroup[] = [{ title: "this run", rows }];
  out.push({ title: "slowest steps this run · ms over your usual time", rows: slowSteps(before, done, name) });
  const fd = factorByDay(m).slice(-2).reverse();
  out.push({ title: "learning this layout · real typing ÷ drill", rows: !fd.length ? [{ k: "lday-none", label: "needs words with pairs also timed in Calibrate", val: { text: "" } }] : fd.map((d, i) =>
    ({ k: "lday|" + d.day, label: d.day === m.today ? "today" : d.day || "unknown", val: { est: d.est, ratio: true }, note: i ? undefined : "falls as the layout gets familiar" })) });
  return out;
}

/** Steps of the run slower than the user's own pair times predict (the model, with three-key context): the median
 *  excess per pair over the run's tries, slowest first, pairs seen at least twice, at most 5. Click to practise its letters. */
export function slowSteps(m: Model, done: Attempt[], name: (ids: string[]) => string, most = 5): LiveRow[] {
  const by = new Map<string, number[]>();
  for (const a of done) {
    const exp = m.predict(a.keys).steps;
    a.ivs!.forEach((v, i) => { const k = pairKey(a.keys[i], a.keys[i + 1]); (by.get(k) ?? by.set(k, []).get(k)!).push(v - exp[i]); });
  }
  const rows = [...by].filter(([, xs]) => xs.length >= 2).map(([k, xs]) => ({ k, e: medianCI(xs) })).filter(r => r.e.med! > 0)
    .sort((x, y) => y.e.med! - x.e.med!).slice(0, most);
  if (!rows.length) return [{ k: "slow-none", label: done.length ? "no pair slower than expected yet" : "after a few words", val: { text: "" } }];
  return rows.map(({ k, e }) => {
    const ids = k.split("→");
    return { k: "slow|" + k, label: name(ids), pick: ids,
      val: { diff: { d: e.med, lo: e.lo, hi: e.hi, noise: e.lo == null || e.lo <= 0 } } };
  });
}
