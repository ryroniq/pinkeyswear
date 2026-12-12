// Days: speed changes from day to day (lesson 2), so before data from different days is pooled, each day's
// overall offset is taken out. Additive model: time = pair's centre + day's offset + noise, fitted by
// alternating medians (median polish) on the pairs typed on more than one day. Pure.
import { medianCI, median, Est } from "./stats.ts";

/** Local calendar date of an epoch time, "YYYY-MM-DD". */
export function dayOf(epochMs: number): string {
  const d = new Date(epochMs), p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

// a day's offset counts only when it rests on this many measurements of pairs shared with other days
export const MIN_SHARED = 10;

export interface Obs { key: string; day: string; v: number }   // key: what was measured (e.g. a drill pair)
export interface DayOffset {
  day: string;
  off: number;          // ms slower than the reference day (negative = faster); 0 when not corrected
  ci: Est;              // interval of the offset (bootstrap of the day's residuals); none for the reference day
  shared: number;       // measurements of pairs also typed on another day
  ref: boolean;         // the reference day: the latest day that shares pairs (usually today)
  corrected: boolean;   // false: no pair in common with another day, so its offset can't be measured
  used: boolean;        // pooled with the other days: the reference, the latest day, or a day with MIN_SHARED shared measurements
}

export function dayOffsets(obs: Obs[]): Map<string, DayOffset> {
  const days = [...new Set(obs.map(o => o.day))].sort();
  const daysOf = new Map<string, Set<string>>();
  for (const o of obs) (daysOf.get(o.key) ?? daysOf.set(o.key, new Set()).get(o.key)!).add(o.day);
  const shared = obs.filter(o => daysOf.get(o.key)!.size > 1);
  const off = new Map(days.map(d => [d, 0])), centre = new Map<string, number>();
  const byKey = group(shared, o => o.key), byDay = group(shared, o => o.day);
  for (let it = 0; it < 30; it++) {
    for (const [k, os] of byKey) centre.set(k, median(os.map(o => o.v - off.get(o.day)!))!);
    for (const [d, os] of byDay) off.set(d, median(os.map(o => o.v - centre.get(o.key)!))!);
  }
  const usable = days.filter(d => byDay.has(d)), ref = usable[usable.length - 1];
  const shift = ref ? off.get(ref)! : 0;
  const out = new Map<string, DayOffset>(), latest = days[days.length - 1];
  for (const d of days) {
    const os = byDay.get(d) ?? [], corrected = os.length > 0;
    const used = d === ref || d === latest || os.length >= MIN_SHARED;
    const res = os.map(o => o.v - centre.get(o.key)! - shift);
    out.set(d, { day: d, off: corrected ? off.get(d)! - shift : 0, ci: d === ref || !corrected ? { n: os.length, med: null, lo: null, hi: null } : medianCI(res),
      shared: os.length, ref: d === ref, corrected, used });
  }
  return out;
}

function group<T>(xs: T[], k: (x: T) => string): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const x of xs) (m.get(k(x)) ?? m.set(k(x), []).get(k(x))!).push(x);
  return m;
}
