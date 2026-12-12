// The pair heat map in Stats: pick a key, every other key shows the pair from (or to) it. Pure.
import { Model } from "./model.ts";
import { Diff } from "./stats.ts";

export type Dir = "from" | "to";
export interface Cell { id: string; a: string; b: string; n: number; est: number }

/** One cell per usable key other than `sel`: the pair sel→key ("from") or key→sel ("to"). */
export function heatCells(m: Model, use: string[], sel: string, dir: Dir): Cell[] {
  return use.filter(id => id !== sel).map(id => {
    const [a, b] = dir === "from" ? [sel, id] : [id, sel];
    return { id, a, b, n: m.pairObs(a, b).length, est: m.pairEst(a, b) };
  });
}

/** Six edges for seven time bins, from the 10th to the 90th percentile of the estimates of every measured pair,
 *  so one colour means the same time whichever key is picked. At least 30 ms from first to last edge. */
export function timeEdges(values: number[]): number[] {
  if (!values.length) return [];
  const s = [...values].sort((x, y) => x - y), q = (p: number) => s[Math.round((s.length - 1) * p)];
  let lo = q(0.1), hi = q(0.9);
  if (hi - lo < 30) { const mid = (lo + hi) / 2; lo = mid - 15; hi = mid + 15; }
  return Array.from({ length: 6 }, (_, i) => Math.round(lo + (hi - lo) * i / 5));
}
/** 0 (fastest) to 6 (slowest). */
export const timeBin = (v: number, edges: number[]) => { let i = 0; while (i < edges.length && v >= edges[i]) i++; return i; };

/** Against its kind: −3 (50 ms or more faster) to +3 (50 ms or more slower); 0 within 10 ms, or within noise. */
export const DIV_STEPS = [10, 25, 50];
export function divBin(d: Diff): number {
  if (d.d == null || d.noise) return 0;
  const a = Math.abs(d.d), k = a < DIV_STEPS[0] ? 0 : a < DIV_STEPS[1] ? 1 : a < DIV_STEPS[2] ? 2 : 3;
  return Math.sign(d.d) * k;
}
