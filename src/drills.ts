// What to drill: pair sets for calibration, balanced 3–4 key sequences.
import { Finger, Hand } from "./geometry.ts";
import { shuffle } from "./stats.ts";

export interface Board {
  use: string[];                     // positions that have a finger and a character
  fm: Record<string, Finger>;
  home: string[];
  rowOf: (id: string) => number;
}
const hand = (b: Board, id: string) => b.fm[id][0] as Hand;

export const PAIR_SETS: Record<string, string> = {
  reach: "Same hand, all except home–home",
  home: "Same hand, home row only",
  all: "Same hand, every pair",
  double: "Double letters (same key twice)",
  switch: "Hand switches to every key",
  gaps: "Same hand, fewest measurements first",
};

export function pairSet(b: Board, set: string): string[][] {
  const out: string[][] = [];
  if (set === "double") return b.use.map(a => [a, a]);
  if (set === "switch") {
    // from the resting index and middle fingers of the other hand to every key
    const from = (h: Hand) => b.home.filter(id => b.use.includes(id) && hand(b, id) !== h && /[23]$/.test(b.fm[id]));
    for (const k of b.use) for (const f of from(hand(b, k))) out.push([f, k]);
    return out;
  }
  for (const a of b.use) for (const c of b.use) {
    if (a === c || hand(b, a) !== hand(b, c)) continue;
    const hh = b.home.includes(a) && b.home.includes(c);
    if (set === "home" ? hh : set === "reach" ? !hh : true) out.push([a, c]);
  }
  return out;
}

/** Same-hand pairs with the fewest measurements (`count`), half from each hand; ties in random order. */
export function gapPairs(b: Board, count: (a: string, c: string) => number, size: number, r: () => number): string[][] {
  const all = shuffle(pairSet(b, "all"), r);
  const least = (h: Hand) => all.filter(p => hand(b, p[0]) === h).sort((x, y) => count(x[0], x[1]) - count(y[0], y[1])).slice(0, Math.ceil(size / 2));
  return pickBalanced([...least("L"), ...least("R")], size, b, r);
}

/** Picks `size` items, half from each starting hand when possible, in random order. */
export function pickBalanced(list: string[][], size: number, b: Board, r: () => number): string[][] {
  const L = shuffle(list.filter(p => hand(b, p[0]) === "L"), r), R = shuffle(list.filter(p => hand(b, p[0]) === "R"), r);
  let nl = Math.min(L.length, Math.ceil(size / 2)); const nr = Math.min(R.length, size - nl); nl = Math.min(L.length, size - nr);
  return shuffle([...L.slice(0, nl), ...R.slice(0, nr)], r);
}

export const PATTERNS: Record<number, Record<string, string[]>> = {
  3: { roll: ["LLL", "RRR"], alternating: ["LRL", "RLR"], mixed: ["LLR", "RLL", "LRR", "RRL"] },
  4: { roll: ["LLLL", "RRRR"], alternating: ["LRLR", "RLRL"], "two-and-two": ["LLRR", "RRLL"], mixed: ["LLLR", "RLLL", "LRRR", "RRRL", "LRRL", "RLLR", "LLRL", "LRLL", "RRLR", "RLRR"] },
};

export function genSeq(b: Board, pattern: string, allowSameFinger: boolean, r: () => number): string[] | null {
  for (let t = 0; t < 300; t++) {
    const s: string[] = [];
    for (const h of pattern) {
      const last = s[s.length - 1];
      const pool = b.use.filter(q => hand(b, q) === h && !s.includes(q) && (allowSameFinger || !last || b.fm[q] !== b.fm[last]));
      if (!pool.length) break;
      s.push(pool[(r() * pool.length) | 0]);
    }
    if (s.length === pattern.length) return s;
  }
  return null;
}

/** Equal parts of each hand-pattern category, shuffled. lens: [3], [4] or [3, 4]. */
export function pickSeqs(b: Board, n: number, lens: number[], allowSF: boolean, r: () => number): string[][] {
  const out: string[][] = [];
  for (const L of lens) {
    const cats = Object.keys(PATTERNS[L]), each = Math.ceil(n / lens.length / cats.length);
    for (const c of cats) for (let i = 0; i < each; i++) {
      const pats = PATTERNS[L][c], s = genSeq(b, pats[(r() * pats.length) | 0], allowSF, r);
      if (s) out.push(s);
    }
  }
  return shuffle(out, r).slice(0, n);
}

export function seqKind(hands: string): string {
  if (/^(L+|R+)$/.test(hands)) return "roll";
  if (![...hands].some((c, i) => i && c === hands[i - 1])) return "alternating";
  if (hands === "LLRR" || hands === "RRLL") return "two-and-two";
  return "mixed";
}
