// Small statistics kit. Medians with bootstrap confidence intervals; a seeded RNG so tests are exact.

export function rng(seed = 1) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

export function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function quantile(sorted: number[], q: number) {
  const i = (sorted.length - 1) * q, lo = Math.floor(i), hi = Math.ceil(i);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (i - lo);
}

function resampleMedian(xs: number[], r: () => number) {
  const s = new Array(xs.length);
  for (let i = 0; i < xs.length; i++) s[i] = xs[(r() * xs.length) | 0];
  return median(s)!;
}

export interface Est { n: number; med: number | null; lo: number | null; hi: number | null }

/** Median with a 95% percentile-bootstrap interval. Fewer than 3 values: no interval. */
export function medianCI(xs: number[], B = 600, seed = 7): Est {
  const med = median(xs);
  if (xs.length < 3) return { n: xs.length, med, lo: null, hi: null };
  const r = rng(seed), bs: number[] = [];
  for (let b = 0; b < B; b++) bs.push(resampleMedian(xs, r));
  bs.sort((a, b) => a - b);
  return { n: xs.length, med, lo: quantile(bs, 0.025), hi: quantile(bs, 0.975) };
}

export interface Diff { d: number | null; lo: number | null; hi: number | null; noise: boolean }

/** Difference of medians (a − b) with a 95% bootstrap interval; noise = the interval contains 0. */
export function diffCI(a: number[], b: number[], B = 600, seed = 11): Diff {
  const ma = median(a), mb = median(b);
  if (ma == null || mb == null) return { d: null, lo: null, hi: null, noise: true };
  if (a.length < 3 || b.length < 3) return { d: ma - mb, lo: null, hi: null, noise: true };
  const r = rng(seed), bs: number[] = [];
  for (let i = 0; i < B; i++) bs.push(resampleMedian(a, r) - resampleMedian(b, r));
  bs.sort((x, y) => x - y);
  const lo = quantile(bs, 0.025), hi = quantile(bs, 0.975);
  return { d: ma - mb, lo, hi, noise: lo <= 0 && hi >= 0 };
}

export function shuffle<T>(a: T[], r: () => number = Math.random): T[] {
  for (let i = a.length - 1; i > 0; i--) { const j = (r() * (i + 1)) | 0; [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
