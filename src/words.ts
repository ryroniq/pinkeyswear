// Vocabulary, letter filter and n-gram chunks for practice.
import { EN_WORDS } from "./words-en.ts";

export interface Entry { text: string; w: number }

/** Words separated by whitespace or commas; "word:123" gives a count, otherwise rank order sets the weight. */
export function parseVocab(text: string): Entry[] {
  const out: Entry[] = [], seen = new Set<string>();
  let rank = 0;
  for (const tok of text.split(/[\s,]+/)) {
    if (!tok) continue;
    const [raw, cnt] = tok.split(":");
    const w = raw.toLowerCase();
    if (!w || seen.has(w)) continue;
    seen.add(w); rank++;
    out.push({ text: w, w: cnt && +cnt > 0 ? +cnt : 1000 / rank }); // Zipf-like when no counts are given
  }
  return out;
}

export const BUILTIN: Record<string, { name: string; text: string }> = {
  en: { name: "English (built-in, ~900 common words)", text: EN_WORDS },
};

export interface Filter {
  minLen: number;
  letters: Set<string>;   // empty or disabled = no letter filter
  useLetters: boolean;
  typeable: (ch: string) => boolean;
}

/** Keeps items the layout can type, of the minimum length, containing at least one selected letter. */
export function filterEntries(list: Entry[], f: Filter): Entry[] {
  return list.filter(e => e.text.length >= f.minLen && [...e.text].every(f.typeable) &&
    (!f.useLetters || !f.letters.size || [...e.text].some(c => f.letters.has(c))));
}

/** Letter chunks of length n taken from inside the words, weighted by the words' weights. */
export function ngrams(list: Entry[], n: number): Entry[] {
  const m = new Map<string, number>();
  for (const e of list) for (let i = 0; i + n <= e.text.length; i++) { const g = e.text.slice(i, i + n); m.set(g, (m.get(g) ?? 0) + e.w); }
  return [...m].map(([text, w]) => ({ text, w })).sort((a, b) => b.w - a.w);
}

/** Weighted draw without replacement. weight() can boost entries (e.g. ones with slow pairs). */
export function draw(list: Entry[], n: number, r: () => number, weight: (e: Entry) => number = e => e.w): string[] {
  const pool = list.map(e => ({ t: e.text, w: Math.pow(weight(e), 0.6) })).filter(p => p.w > 0);
  const out: string[] = [];
  let tot = pool.reduce((a, p) => a + p.w, 0);
  while (out.length < n && pool.length) {
    let x = r() * tot, i = 0;
    for (; i < pool.length - 1; i++) { x -= pool[i].w; if (x <= 0) break; }
    out.push(pool[i].t); tot -= pool[i].w; pool.splice(i, 1);
  }
  return out;
}
