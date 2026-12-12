// The cost model, built only from this session's measurements (nothing persists yet, and lesson 2 says
// comparisons across days are not valid without a session term anyway).
//
// Two sources of step times:
//   drill   = movement-cost pairs after warm-up (the same pair several times in a row: optimistic, lesson 1)
//   context = steps inside sequences and practice words, first try only (warm-up or unrepeated): closest to real typing
// Targets use drill costs scaled by the measured context/drill ratio, plus three-key adjustments (lesson 3).
// Each pair's estimate starts at its kind's cost and moves to the pair's own measurements as they come in
// (drill times scaled by that ratio, and in-context times with the three-key adjustment taken off).
import { Attempt, MAX_STEP, Store } from "./engine.ts";
import { Finger, Kind, KINDS, kindOf } from "./geometry.ts";
import { diffCI, Est, medianCI, median, Diff } from "./stats.ts";
import { DayOffset, Obs, dayOffsets } from "./days.ts";
import { Target } from "./engine.ts";

// lay: the current layout's tag. In-context data counts only from this layout (it also measures how well the
// layout is known); drills count from every layout (finger movement is the same whatever the keys type).
export interface Ctx { fm: Record<string, Finger>; rowOf: (id: string) => number; lay?: string }
export interface Step { a: string; b: string; prev: string | null; ms: number; t: number; day: string }
/** Typed with this layout. Data from before layouts were tagged counts as the current layout. */
export const onLayout = (e: Attempt, lay?: string) => !lay || !e.lay || e.lay === lay;

const kept = (e: Attempt) => e.ivs && e.ivs.every(v => v < MAX_STEP);
export const pairKey = (a: string, b: string) => a + "→" + b;

export function drillTimes(attempts: Attempt[]): Map<string, number[]> {
  const m = new Map<string, number[]>();
  for (const e of attempts) if (e.mode === "pairs" && e.rep >= 2 && kept(e)) {
    const k = pairKey(e.keys[0], e.keys[1]); (m.get(k) ?? m.set(k, []).get(k)!).push(e.ivs![0]);
  }
  return m;
}

export function contextSteps(attempts: Attempt[], firstTryOnly = true): Step[] {
  const out: Step[] = [];
  for (const e of attempts) if ((e.mode === "seq" || e.mode === "practice") && kept(e) && (!firstTryOnly || e.rep <= 1))
    e.ivs!.forEach((ms, i) => out.push({ a: e.keys[i], b: e.keys[i + 1], prev: i ? e.keys[i - 1] : null, ms, t: e.t, day: e.day ?? "" }));
  return out;
}

/** Takes each day's offset out of the step times, so days can be pooled: times come out in the reference day's
 *  terms (the latest day, usually today). Offsets are fitted on drill pairs and in-context steps, kept apart. */
export function correctDays(attempts: Attempt[], fm: Record<string, Finger>): { attempts: Attempt[]; days: Map<string, DayOffset> } {
  const obs: Obs[] = [], day = (e: Attempt) => e.day ?? "";
  for (const e of drillTimesRaw(attempts)) obs.push({ key: "d|" + pairKey(e.keys[0], e.keys[1]), day: day(e), v: e.ivs![0] });
  for (const e of attempts) if ((e.mode === "seq" || e.mode === "practice") && kept(e) && e.rep <= 1)
    e.ivs!.forEach((ms, i) => obs.push({ key: "c|" + (e.lay ?? "") + "|" + pairKey(e.keys[i], e.keys[i + 1]), day: day(e),
      v: ms - threeKeyAdj(i ? e.keys[i - 1] : null, e.keys[i], e.keys[i + 1], fm) }));
  const days = dayOffsets(obs);
  // a day whose offset rests on too few shared measurements is left out, rather than pooled uncorrected
  const pooled = attempts.filter(e => days.get(day(e))?.used ?? true);
  if ([...days.values()].every(d => !d.off)) return { attempts: pooled, days };
  return { days, attempts: pooled.map(e => {
    const off = days.get(day(e))?.off ?? 0;
    return off && e.ivs ? { ...e, ivs: e.ivs.map(v => v - off) } : e;
  }) };
}
const drillTimesRaw = (attempts: Attempt[]) => attempts.filter(e => e.mode === "pairs" && e.rep >= 2 && kept(e));

// fallback drill costs (ms) when the session has no data for a kind yet; from early measurements of one typist
const DEF: Record<Kind, number> = { "same-row roll": 107, "one-row move": 121, "two-row jump": 155, "same finger": 175, "double": 115, "hand switch": 55 };
export const DEFAULT_FACTOR = 1.3;
// steps measured both ways before the factor comes from the data
export const FACTOR_MIN = 15;
// three-key adjustments in ms, applied after scaling; from early sequence measurements of one typist
export const THREE_KEY = { rollAfterRoll: 27, rollAfterSwitch: -15, switchAfterRoll: -9, sameFingerSkip: 18 };
// how many measurements the kind's cost counts as: with n of the pair's own, the estimate is n/(n+5) of the way to them
export const PRIOR_WEIGHT = 5;

/** The three-key adjustment (ms) for step a→b when p came before it (lesson 3). */
export function threeKeyAdj(p: string | null, a: string, b: string, fm: Record<string, Finger>): number {
  if (p == null) return 0;
  const s1 = fm[p][0] === fm[a][0], s2 = fm[a][0] === fm[b][0];
  let t = 0;
  if (s1 && s2) t += THREE_KEY.rollAfterRoll; if (!s1 && s2) t += THREE_KEY.rollAfterSwitch; if (s1 && !s2) t += THREE_KEY.switchAfterRoll;
  if (fm[p] === fm[b] && fm[p] !== fm[a] && p !== b) t += THREE_KEY.sameFingerSkip;
  return t;
}

export interface PairDetail {
  kind: Kind; prior: number;   // the kind's cost, in context terms
  est: number; n: number;      // estimate and the number of measurements behind it
  drill: Est; ctx: Est;        // drill times (raw) and in-context times (three-key adjustment taken off)
  vsKind: Diff;                // the pair's measurements against all measurements of its kind and hand
}

export class Model {
  drill: Map<string, number[]>;
  ctxSteps: Step[];
  kindDrill = new Map<string, number[]>();  // kind|hand -> pooled drill values
  kindMed = new Map<string, number>();
  factor: number; factorEst: Est; factorFromData: boolean;
  ctxByPair = new Map<string, number[]>();  // in-context times, three-key adjustment taken off
  attempts: Attempt[];                       // the store's attempts, each day's offset taken out
  days: Map<string, DayOffset>;
  today: string;                             // the latest day with data

  constructor(readonly store: Store, readonly c: Ctx) {
    // a key without a finger in this map (data typed before the map changed) can't be costed: leave such attempts out
    ({ attempts: this.attempts, days: this.days } = correctDays(store.attempts.filter(a => a.keys.every(k => c.fm[k])), c.fm));
    this.today = [...store.attempts, ...store.holds].reduce((d, e) => (e.day ?? "") > d ? e.day! : d, "");
    this.drill = drillTimes(this.attempts);
    this.ctxSteps = contextSteps(this.attempts.filter(e => onLayout(e, c.lay)));
    for (const [k, xs] of this.drill) { const [a, b] = k.split("→"); const kk = this.kindKey(a, b); (this.kindDrill.get(kk) ?? this.kindDrill.set(kk, []).get(kk)!).push(...xs); }
    for (const [k, xs] of this.kindDrill) if (xs.length >= 5) this.kindMed.set(k, median(xs)!);
    const ratios: number[] = [];
    for (const s of this.ctxSteps) { const d = this.pairMed(s.a, s.b); if (d != null) ratios.push(s.ms / d); }
    this.factorEst = medianCI(ratios);
    this.factorFromData = ratios.length >= FACTOR_MIN;
    this.factor = this.factorFromData ? this.factorEst.med! : DEFAULT_FACTOR;
    for (const s of this.ctxSteps) {
      const k = pairKey(s.a, s.b), v = s.ms - threeKeyAdj(s.prev, s.a, s.b, c.fm);
      (this.ctxByPair.get(k) ?? this.ctxByPair.set(k, []).get(k)!).push(v);
    }
  }

  kind(a: string, b: string) { return kindOf(a, b, this.c.fm, this.c.rowOf); }
  kindKey(a: string, b: string) { const k = this.kind(a, b); return k === "hand switch" ? k : k + "|" + this.c.fm[a][0]; }
  pairMed(a: string, b: string) { const xs = this.drill.get(pairKey(a, b)); return xs && xs.length >= 2 ? median(xs) : null; }
  kindCost(a: string, b: string) { return this.kindMed.get(this.kindKey(a, b)) ?? DEF[this.kind(a, b)]; }
  drillCost(a: string, b: string) { return this.pairMed(a, b) ?? this.kindCost(a, b); }

  /** The kind's cost in context terms: what a pair of this kind and hand is expected to take with no data of its own. */
  kindEst(a: string, b: string) { return this.kindCost(a, b) * this.factor; }
  /** All measurements of a pair in context terms: drill times scaled by the factor, and in-context times. */
  pairObs(a: string, b: string): number[] {
    const k = pairKey(a, b);
    return [...(this.drill.get(k) ?? []).map(v => v * this.factor), ...(this.ctxByPair.get(k) ?? [])];
  }
  /** The pair's estimate: its kind's cost, moved toward the median of its own measurements as they add up. */
  pairEst(a: string, b: string): number {
    const obs = this.pairObs(a, b), prior = this.kindEst(a, b);
    return obs.length ? (obs.length * median(obs)! + PRIOR_WEIGHT * prior) / (obs.length + PRIOR_WEIGHT) : prior;
  }
  pairDetail(a: string, b: string): PairDetail {
    const obs = this.pairObs(a, b), kk = this.kindKey(a, b);
    const kindObs: number[] = [];
    for (const k of new Set([...this.drill.keys(), ...this.ctxByPair.keys()])) {
      const [x, y] = k.split("→");
      if (this.kindKey(x, y) === kk) kindObs.push(...this.pairObs(x, y));
    }
    return { kind: this.kind(a, b), prior: this.kindEst(a, b), est: this.pairEst(a, b), n: obs.length,
      drill: medianCI(this.drill.get(pairKey(a, b)) ?? []), ctx: medianCI(this.ctxByPair.get(pairKey(a, b)) ?? []), vsKind: diffCI(obs, kindObs) };
  }

  predict(keys: string[]): Target {
    const steps: number[] = [];
    for (let i = 0; i + 1 < keys.length; i++)
      steps.push(this.pairEst(keys[i], keys[i + 1]) + threeKeyAdj(i ? keys[i - 1] : null, keys[i], keys[i + 1], this.c.fm));
    return { total: steps.reduce((a, b) => a + b, 0), steps, label: "your pair times" };
  }

  /** How much slower a pair is than its kind (ms, ≥ 0), from its estimate: a pair with few measurements counts little. */
  excess(a: string, b: string): number { return Math.max(0, this.pairEst(a, b) - this.kindEst(a, b)); }
}

export function wpmTarget(m: Model, keys: string[], wpm: number): Target {
  const shape = m.predict(keys), total = (keys.length - 1) * 12000 / wpm, f = total / shape.total;
  return { total, steps: shape.steps.map(v => v * f), label: `${wpm} WPM` };
}
export const wpmOf = (ivs: number[]) => ivs.length ? 12000 * ivs.length / ivs.reduce((a, b) => a + b, 0) : 0;

// ---------- summaries for the stats view ----------
export interface PairRow { a: string; b: string; kind: Kind; est: Est; vsKind: Diff; misses: number; ctx: Est }
export function pairRows(m: Model): PairRow[] {
  const miss = new Map<string, number>();
  for (const e of m.attempts) if (e.wrong && e.keys.length === 2) { const k = pairKey(e.keys[0], e.keys[1]); miss.set(k, (miss.get(k) ?? 0) + 1); }
  const rows: PairRow[] = [];
  for (const [k, xs] of m.drill) {
    const [a, b] = k.split("→");
    const others = (m.kindDrill.get(m.kindKey(a, b)) ?? []);
    rows.push({ a, b, kind: m.kind(a, b), est: medianCI(xs), vsKind: diffCI(xs, others), misses: miss.get(k) ?? 0,
      ctx: medianCI(m.ctxSteps.filter(s => s.a === a && s.b === b).map(s => s.ms)) });
  }
  return rows.sort((x, y) => (y.est.med ?? 0) - (x.est.med ?? 0));
}

export interface KindRow { kind: string; drill: Est; ctx: Est; diff: Diff }
export function kindRows(m: Model): KindRow[] {
  const rows: KindRow[] = [];
  for (const k of KINDS) for (const h of k === "hand switch" ? [""] : ["L", "R"]) {
    const key = h ? k + "|" + h : k, d = m.kindDrill.get(key) ?? [];
    const c = m.ctxSteps.filter(s => m.kindKey(s.a, s.b) === key).map(s => s.ms);
    if (d.length || c.length) rows.push({ kind: h ? `${k} (${h === "L" ? "left" : "right"})` : k, drill: medianCI(d), ctx: medianCI(c), diff: diffCI(c, d) });
  }
  return rows;
}

export interface FingerRow { f: string; land: Est; hold: Est }
export function fingerRows(m: Model): FingerRow[] {
  const land = new Map<string, number[]>(), hold = new Map<string, number[]>();
  for (const [k, xs] of m.drill) { const b = k.split("→")[1], f = m.c.fm[b]; if (k.split("→")[0] !== b) (land.get(f) ?? land.set(f, []).get(f)!).push(...xs); }
  for (const h of m.store.holds) if ((h.day ?? "") === m.today) { const f = m.c.fm[h.pos]; if (f) (hold.get(f) ?? hold.set(f, []).get(f)!).push(h.ms); }
  return ["L5", "L4", "L3", "L2", "R2", "R3", "R4", "R5"].map(f => ({ f, land: medianCI(land.get(f) ?? []), hold: medianCI(hold.get(f) ?? []) }));
}

export interface ThreeRow { label: string; est: Est }
/** Second step of three-key runs, grouped by what came before (from sequences and first tries of words). */
export function threeKeyRows(m: Model): { rows: ThreeRow[]; contrasts: { label: string; diff: Diff }[] } {
  const fm = m.c.fm, g: Record<string, number[]> = { "roll after roll": [], "roll after switch": [], "switch after roll": [], "switch after switch": [] };
  const firstRoll: number[] = [], firstSwitch: number[] = [];
  for (const s of m.ctxSteps) {
    const s2 = fm[s.a][0] === fm[s.b][0];
    if (s.a === s.b) continue;
    if (!s.prev) { (s2 ? firstRoll : firstSwitch).push(s.ms); continue; }
    const s1 = fm[s.prev][0] === fm[s.a][0];
    g[(s2 ? "roll" : "switch") + " after " + (s1 ? "roll" : "switch")].push(s.ms);
  }
  return {
    rows: Object.entries(g).map(([label, xs]) => ({ label, est: medianCI(xs) })),
    contrasts: [
      { label: "roll after roll − roll after switch", diff: diffCI(g["roll after roll"], g["roll after switch"]) },
      { label: "switch after roll − switch after switch", diff: diffCI(g["switch after roll"], g["switch after switch"]) },
    ],
  };
}

/** Drift within today: drill times of the first third against the last third. */
export function drift(m: Model): { first: Est; last: Est; diff: Diff } | null {
  const xs = m.attempts.filter(e => (e.day ?? "") === m.today && e.mode === "pairs" && e.rep >= 2 && kept(e) && e.keys[0] !== e.keys[1]);
  if (xs.length < 30) return null;
  const n = Math.floor(xs.length / 3), first = xs.slice(0, n), last = xs.slice(-n);
  // compare each pair against its own median so a different mix of pairs does not show up as drift
  const rel = (e: Attempt) => e.ivs![0] - (m.pairMed(e.keys[0], e.keys[1]) ?? e.ivs![0]);
  const f = first.map(rel), l = last.map(rel);
  return { first: medianCI(f), last: medianCI(l), diff: diffCI(l, f) };
}

/** Learning the current layout: per day, in-context step time against the drill time of the same pair
 *  (the context/drill factor). It falls toward the usual factor as the layout becomes familiar. */
export function factorByDay(m: Model): { day: string; est: Est }[] {
  const by = new Map<string, number[]>();
  for (const s of m.ctxSteps) { const d = m.pairMed(s.a, s.b); if (d != null) (by.get(s.day) ?? by.set(s.day, []).get(s.day)!).push(s.ms / d); }
  return [...by.keys()].sort().map(day => ({ day, est: medianCI(by.get(day)!) }));
}
