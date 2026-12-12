import { test } from "node:test";
import assert from "node:assert/strict";
import { CODE_POS, ROW_IDS, fingerMap, handBoundary, homeKeys, positions, kindOf } from "../src/geometry.ts";
import { PRESETS, QWERTY_LAYOUT, QWERTY_WIDE_LAYOUT, layoutId, presetOf, presetText, swapTokens, parseLayout, toPositions, missingLetters } from "../src/layout.ts";
import { Run, newStore } from "../src/engine.ts";
import { Board, gapPairs, pairSet, pickSeqs, pickBalanced } from "../src/drills.ts";
import { Model, wpmTarget, pairRows, drift, PRIOR_WEIGHT, threeKeyAdj, factorByDay } from "../src/model.ts";
import { divBin, heatCells, timeBin, timeEdges } from "../src/heat.ts";
import { LETTER_W, SEG_GAP, barSegs, TOT_CAP, WordLog, band, totLen, wordWidth, scaleFor, tryRowHtml, TryRow, wordSummary } from "../src/trylog.ts";
import { medianCI, diffCI, rng, median } from "../src/stats.ts";
import { Obs, dayOf, dayOffsets } from "../src/days.ts";
import { FORMAT, byteSize, exportDoc, fmtBytes, mergeStore, parseDoc } from "../src/persist.ts";
import { parseVocab, filterEntries, ngrams, draw } from "../src/words.ts";
import { calibrateLive, practiceLive, seqLive, slowSteps } from "../src/live.ts";
import { IDLE_MS, PressClock, addTime, dayTotal, fmtHours, fmtMin, goalShare, goalText, lastDays, prune, streak } from "../src/practicetime.ts";

const fm = fingerMap({ left: "angle", right: "std" });
const P = positions("stagger"), rowOf = (id: string) => P.find(p => p.id === id)!.r;
// a custom layout (an early version of Ryroniq), to check that characters, not QWERTY names, drive input
const CUSTOM = "m l d p b j y ' a ; x\nt r s n f u h e i o .\nk g c w v / z _ , q";
const L = parseLayout(CUSTOM);
const B: Board = { use: P.filter(p => fm[p.id] && L.chr[p.id]).map(p => p.id), fm, home: homeKeys({ left: "angle", right: "std" }), rowOf };

/** Types keys into a run at exact times: one entry per press, [position, time]. */
function type(r: Run, presses: [string, number][]) { r.arm(); return presses.map(([p, t]) => { const x = r.press(p, p, t); if (x.type !== "step") r.arm(); return x; }); }

test("layout maps characters to positions and back", () => {
  assert.equal(L.pos["t"], "a"); assert.equal(L.chr["d"], "s");
  assert.deepEqual(toPositions(L, "the"), [L.pos.t, L.pos.h, L.pos.e]);
  assert.deepEqual(missingLetters(L), []);
  const w = parseLayout("a b _ @nav\n\n");
  assert.equal(w.label["r"], "@nav"); assert.equal(w.chr["e"], undefined);
});

test("QWERTY presets", () => {
  const q = parseLayout(QWERTY_LAYOUT); assert.equal(q.pos["t"], "t"); assert.deepEqual(missingLetters(q), []);
  const w = parseLayout(QWERTY_WIDE_LAYOUT), wide = fingerMap({ left: "std", right: "wide" });
  assert.deepEqual(missingLetters(w), []);
  assert.equal(w.pos["y"], "u"); assert.equal(w.pos["h"], "j"); assert.equal(w.pos["n"], "m"); assert.equal(w.pos["/"], "n");
  assert.equal(w.chr["y"], "["); assert.equal(w.chr["h"], ";"); assert.equal(w.chr["'"], "'"); assert.equal(w.chr["]"], "]");
  assert.deepEqual(Object.keys(w.pos).filter(c => !wide[w.pos[c]]), ["[", ";"], "only [ and ; sit on keys without a finger");
  assert.equal(wide[w.pos["j"]], "R2"); assert.equal(wide[w.pos["l"]], "R4"); assert.equal(wide[w.pos["'"]], "R5");
  assert.equal(wide[w.pos["["]], undefined); assert.equal(wide[w.pos[";"]], undefined);
});

test("hand boundary sits between the hands on each row", () => {
  const ps = positions("stagger"), r2 = (b: { r: number; x: number }[]) => b.map(({ r, x }) => [r, Math.round(x * 100) / 100]);
  assert.deepEqual(r2(handBoundary(ps, fingerMap({ left: "std", right: "std" }))), [[0, 4.97], [1, 5.22], [2, 5.72]]);
  // wide: y and h have no finger and n goes to the right index, so one x fits every row: the line is straight
  assert.deepEqual(r2(handBoundary(ps, fingerMap({ left: "std", right: "wide" }))), [[0, 5.72], [1, 5.72], [2, 5.72]]);
  assert.deepEqual(r2(handBoundary(positions("ortho"), fingerMap({ left: "std", right: "wide" }))), [[0, 4.97], [1, 4.97], [2, 4.97]]);
});

test("finger maps and kinds", () => {
  assert.equal(fm["z"], "L4"); assert.equal(fm["c"], "L2");
  const wide = fingerMap({ left: "std", right: "wide" });
  assert.equal(wide["y"], undefined); assert.equal(wide["h"], undefined); assert.equal(wide["n"], "R2"); assert.equal(wide["k"], "R2"); assert.equal(wide["]"], "R5");
  assert.equal(kindOf("f", "j", fm, rowOf), "hand switch");
  assert.equal(kindOf("f", "r", fm, rowOf), "same finger");
  assert.equal(kindOf("s", "f", fm, rowOf), "same-row roll");
  assert.equal(kindOf("q", "c", fm, rowOf), "two-row jump");
  assert.equal(kindOf("k", "k", fm, rowOf), "double");
});

test("engine times steps from the first key, keeps warm-up apart, repeats on a wrong key", () => {
  const st = newStore(), r = new Run([["s", "f"]], { mode: "pairs", reps: 3 }, st);
  type(r, [["s", 1000], ["f", 1100]]);              // warm-up
  type(r, [["s", 5000], ["d", 5080]]);              // wrong key at step 2
  type(r, [["s", 6000], ["f", 6090.4]]);            // rep 2 again
  const res = type(r, [["s", 7000], ["f", 7085]]);  // rep 3
  assert.equal(r.finished, true);
  const a = st.attempts;
  assert.deepEqual(a.map(x => [x.rep, x.ivs, x.wrong?.step ?? null]), [[1, [100], null], [2, null, 2], [2, [90.4], null], [3, [85], null]]);
  assert.equal(res[1].type, "complete");
  const m = new Model(st, { fm, rowOf });
  assert.deepEqual(m.drill.get("s→f"), [90.4, 85]);  // warm-up not included
});

test("the model leaves out attempts on a key that has no finger in the current map", () => {
  // y had the left index on the wide hand before; now it has no finger, and old data with it must not break the model
  const st = newStore(), r = new Run([["f", "y"], ["f", "u"]], { mode: "pairs", reps: 3 }, st);
  type(r, [["f", 1000], ["y", 1100], ["f", 2000], ["y", 2090], ["f", 3000], ["y", 3080]]);
  type(r, [["f", 4000], ["u", 4100], ["f", 5000], ["u", 5070], ["f", 6000], ["u", 6060]]);
  const wide = fingerMap({ left: "std", right: "wide" }), m = new Model(st, { fm: wide, rowOf });
  assert.equal(m.drill.get("f→y"), undefined);
  assert.deepEqual(m.drill.get("f→u"), [70, 60]);
});

test("presses before arm() are ignored", () => {
  const r = new Run([["s", "f"]], { mode: "pairs", reps: 1 }, newStore());
  assert.equal(r.press("s", "s", 1).type, "ignored");
});

test("until-target: passes on time, retries up to the cap, requeues once", () => {
  const st = newStore();
  const tgt = (k: string[]) => ({ total: k[0] === "a" ? 200 : 300, steps: k[0] === "a" ? [100, 100] : [150, 150], label: "t" });
  const r = new Run([["a", "s", "d"], ["j", "k", "l"]], { mode: "practice", reps: 3, until: { target: tgt, tol: 1 } }, st);
  const v = (x: any) => x[2].verdict;
  assert.equal(v(type(r, [["a", 0], ["s", 90], ["d", 180]])), "warm-up");   // fast but warm-up never passes
  const hit = type(r, [["a", 1000], ["s", 1100], ["d", 1199]])[2] as any;
  assert.equal(hit.verdict, "reached");
  assert.equal(r.cur!.join(""), "jkl");
  assert.equal(hit.target.total, 200, "the result carries its own target, not the next item's");
  assert.equal(v(type(r, [["j", 0], ["k", 150], ["l", 300]])), "warm-up");
  assert.equal(v(type(r, [["j", 0], ["k", 160], ["l", 301]])), "not yet");
  const last = type(r, [["j", 0], ["k", 160], ["l", 301]])[2] as any;
  assert.equal(last.verdict, "not reached"); assert.equal(last.requeued, true);
  assert.equal(r.cur!.join(""), "jkl"); assert.equal(r.total, 3); assert.equal(r.rep, 1);
});

test("hold times come from keyup", () => {
  const st = newStore(), r = new Run([["s", "f"]], { mode: "pairs", reps: 1 }, st);
  r.arm(); r.press("s", "s", 100, "KeyS"); r.press("f", "f", 200, "KeyF");
  r.release("KeyS", 180); r.release("KeyF", 260);
  assert.deepEqual(st.holds.map(h => [h.pos, h.ms]), [["s", 80], ["f", 60]]);
});

test("pair sets", () => {
  const home = pairSet(B, "home"); assert.ok(home.every(([a, b]) => B.home.includes(a) && B.home.includes(b)));
  assert.equal(home.length, 4 * 3 * 2);
  const reach = pairSet(B, "reach"); assert.ok(reach.every(([a, b]) => fm[a][0] === fm[b][0] && !(B.home.includes(a) && B.home.includes(b))));
  assert.ok(pairSet(B, "switch").every(([a, b]) => fm[a][0] !== fm[b][0]));
  assert.equal(pairSet(B, "double").length, B.use.length);
  const pick = pickBalanced(reach, 20, B, rng(3));
  assert.equal(pick.filter(p => fm[p[0]][0] === "L").length, 10);
});

test("sequences: balanced patterns, no repeated key, no same finger in a row", () => {
  const s = pickSeqs(B, 24, [3], false, rng(5));
  assert.equal(s.length, 24);
  for (const q of s) { assert.equal(new Set(q).size, q.length); for (let i = 1; i < q.length; i++) assert.notEqual(fm[q[i]], fm[q[i - 1]]); }
});

test("bootstrap intervals contain the median and flag noise", () => {
  const r = rng(1), xs = Array.from({ length: 40 }, () => 100 + r() * 40);
  const e = medianCI(xs); assert.ok(e.lo! <= e.med! && e.med! <= e.hi!);
  assert.equal(diffCI(xs, xs.map(x => x + 1)).noise, true);
  assert.equal(diffCI(xs, xs.map(x => x + 60)).noise, false);
  assert.equal(medianCI([1, 2]).lo, null);
});

test("model: context factor from data, three-key adjustment, WPM target", () => {
  const st = newStore();
  // drill: s→f at 100 ms (after warm-up)
  const d = new Run(Array(1).fill(["s", "f"]), { mode: "pairs", reps: 6 }, st);
  for (let i = 0; i < 6; i++) type(d, [["s", i * 1000], ["f", i * 1000 + 100]]);
  let m = new Model(st, { fm, rowOf });
  assert.equal(m.factorFromData, false);
  assert.equal(m.predict(["s", "f"]).total, 130);   // default factor 1.3
  // 16 sequences "s f" in context at 150 ms
  const q = new Run(Array.from({ length: 16 }, () => ["s", "f"]), { mode: "seq", reps: 1 }, st);
  for (let i = 0; i < 16; i++) type(q, [["s", i * 1000], ["f", i * 1000 + 150]]);
  m = new Model(st, { fm, rowOf });
  assert.equal(m.factorFromData, true); assert.equal(m.factor, 1.5);
  // second same-hand step after a same-hand step gets the roll-after-roll cost
  const p = m.predict(["a", "s", "f"]);
  assert.equal(p.steps[1], 150 + 27);
  const w = wpmTarget(m, ["s", "f", "j"], 60);
  assert.equal(Math.round(w.total), 400);
  assert.equal(Math.round(w.steps.reduce((a, b) => a + b, 0)), 400);
  assert.ok(m.excess("s", "f") >= 0);
});

test("drift compares each time against its own pair's median", () => {
  const st = newStore();
  const items = Array.from({ length: 12 }, (_, i) => i % 2 ? ["s", "f"] : ["j", "l"]);
  const r = new Run(items, { mode: "pairs", reps: 4 }, st);
  let t = 0, k = 0;
  while (!r.finished) { const [a, b] = r.cur!; const ms = 100 + k++; type(r, [[a, t], [b, t + ms]]); t += 1000; }
  const dr = drift(new Model(st, { fm, rowOf }))!;
  assert.ok(dr.diff.d! > 0 && !dr.diff.noise);  // steadily slower: fatigue shows up
  assert.equal(pairRows(new Model(st, { fm, rowOf })).length, 2);
});

test("words: min length, at least one selected letter, typeable only, n-grams, weighted draw", () => {
  const v = parseVocab("the that with zebra quiz have:500 have");
  assert.equal(v.length, 6); assert.equal(v.find(e => e.text === "have")!.w, 500);
  const typeable = (c: string) => c !== "q";
  const f = filterEntries(v, { minLen: 4, letters: new Set(["z"]), useLetters: true, typeable });
  assert.deepEqual(f.map(e => e.text), ["zebra"]);
  assert.deepEqual(filterEntries(v, { minLen: 4, letters: new Set(["z"]), useLetters: false, typeable }).map(e => e.text), ["that", "with", "zebra", "have"]);
  assert.equal(ngrams(parseVocab("that this"), 3)[0].text, "tha");
  const d = draw(v, 3, rng(2)); assert.equal(new Set(d).size, 3);
  assert.equal(median([3, 1, 2]), 2);
});

test("practice log: colour bands, one scale that fits every row, wrong keys", () => {
  assert.equal(band(67, 107), "fast"); assert.equal(band(90, 100), "fast");
  assert.equal(band(140, 135), "ok"); assert.equal(band(110, 100), "ok");
  assert.equal(band(100, 86), "slow"); assert.equal(band(125, 100), "slow");
  assert.equal(band(111, 86), "vslow");
  const row: TryRow = { text: "cannot", label: "try 2", ivs: [111, 67, 140, 67, 100], ref: [86, 107, 135, 69, 86], verdict: "not yet" };
  assert.deepEqual(scaleFor([row], 5000), { step: 1, tot: 1 }, "no more than 1 px per ms");
  const sc = scaleFor([row], 700), k = sc.step;
  assert.ok(k < 1 && wordWidth(row, k) <= 700 && wordWidth(row, k * 1.05) > 700, `step scale ${k} fills 700 px`);
  assert.equal(sc.tot, 1, "whole-word bars: at most 1 px per ms");
  assert.ok(Math.abs(scaleFor([row], 600).tot - (600 - 190) / 485) < 1e-9, "whole-word bars fill the room left by the ms · wpm text");
  const long = { ...row, ivs: [5000, 67, 140, 67, 100] };   // a step over the cap doesn't shrink every other row
  assert.ok(scaleFor([row, long], 700).step > k * 0.5);
  const huge = { ...row, text: "internationalization", ivs: Array(19).fill(100), ref: Array(19).fill(100) };
  assert.equal(scaleFor([row, huge], 700).step, k, "a word too long for any scale wraps and doesn't shrink the others");
  const phone = scaleFor([row, huge], 220);   // nothing fits on one line: each letter and its step still fit
  assert.ok(Math.abs(phone.step - (220 / 3 - LETTER_W) / 100) < 1e-9, `narrow: about three steps a line (scale ${phone.step})`);
  assert.ok(Math.abs(phone.tot - 220 / 1900) < 1e-9, "narrow: whole-word bars use the full width, the text goes below");
  const h = tryRowHtml(row, sc);
  assert.match(h, /<i class="b-vslow">111<\/i>\/86/); assert.match(h, /<i class="b-fast">67<\/i>\/107/);
  assert.match(h, /<i class="b-ok">485<\/i>\/483 ms · 124 wpm/);
  const w = tryRowHtml({ ...row, ivs: [], wrong: { step: 2, typed: "<" } }, sc);
  assert.match(w, /typed &lt; for n/);
  assert.match(w, /<b>c<\/b><b>a<\/b><b class="typed">&lt;<\/b><\/div>/, "shows what was typed, not the rest of the word");
});

test("practice log tabs: a new word is selected when its first try ends; a returning word moves to the front", () => {
  const L = new WordLog(), row = (text: string, label: string): TryRow => ({ text, label, ivs: [100], ref: [100] });
  L.add("c a", row("ca", "try 1")); L.add("c a", row("ca", "try 2"));
  assert.equal(L.sel, "c a"); assert.deepEqual(L.selected!.rows.map(r => r.label), ["try 2", "try 1"]);
  L.add("d o", row("do", "try 1"));
  assert.equal(L.sel, "d o"); assert.deepEqual(L.words.map(w => w.text), ["do", "ca"]);
  L.sel = "c a";                      // the user picks the old tab: later tries of the current word don't take it away
  L.add("d o", row("do", "try 2"));
  assert.equal(L.sel, "c a"); assert.equal(L.words[0].rows.length, 2);
  L.add("c a", row("ca", "try 1"));   // comes back at the end
  assert.deepEqual(L.words.map(w => w.text), ["ca", "do"]); assert.equal(L.selected!.rows.length, 3);
  L.clear(); assert.equal(L.words.length, 0); assert.equal(L.selected, undefined);
});

test("pair estimate: starts at its kind, moves to the pair's own times; in-context times lose the three-key adjustment", () => {
  const st = newStore();
  // drill s→f at 100 ms: kind (same-row roll, left) = 100, factor 1.3 (default) → kind estimate 130
  const d = new Run([["s", "f"]], { mode: "pairs", reps: 6 }, st);
  for (let i = 0; i < 6; i++) type(d, [["s", i * 1000], ["f", i * 1000 + 100]]);
  let m = new Model(st, { fm, rowOf });
  assert.equal(m.pairEst("s", "d"), 130, "no data of its own: the kind's estimate");
  // two words "a s d" in context, first tries: s→d after a roll at 227 ms → 227 − 27 = 200 in the pair's terms
  const q = new Run([["a", "s", "d"], ["a", "s", "d"]], { mode: "seq", reps: 1 }, st);
  for (let i = 0; i < 2; i++) type(q, [["a", i * 1000], ["s", i * 1000 + 100], ["d", i * 1000 + 327]]);
  m = new Model(st, { fm, rowOf });
  assert.equal(threeKeyAdj("a", "s", "d", fm), 27);
  assert.deepEqual(m.pairObs("s", "d"), [200, 200]);
  const want = (2 * 200 + PRIOR_WEIGHT * m.kindEst("s", "d")) / (2 + PRIOR_WEIGHT);
  assert.ok(Math.abs(m.pairEst("s", "d") - want) < 1e-9, "2 measurements: 2/7 of the way to them");
  assert.ok(Math.abs(m.predict(["a", "s", "d"]).steps[1] - (want + 27)) < 1e-9, "predict adds the three-key adjustment back");
  assert.ok(m.excess("s", "d") > 0 && m.excess("s", "d") < 70);
  const det = m.pairDetail("s", "d");
  assert.equal(det.n, 2); assert.equal(det.ctx.med, 200); assert.equal(det.drill.n, 0); assert.equal(det.kind, "same-row roll");
  // heat map cells from s: s→d measured, s→g not
  const cells = heatCells(m, ["a", "s", "d", "f", "g"], "s", "from");
  assert.equal(cells.find(c => c.id === "d")!.n, 2); assert.equal(cells.find(c => c.id === "g")!.n, 0);
  assert.deepEqual(heatCells(m, ["s", "d"], "d", "to").map(c => [c.a, c.b]), [["s", "d"]]);
});

test("heat map bins: shared time edges, against-kind steps with noise as neutral", () => {
  const e = timeEdges([100, 110, 120, 130, 140, 150, 160, 170, 180, 190, 200]);
  assert.deepEqual(e, [110, 126, 142, 158, 174, 190]);
  assert.equal(timeBin(90, e), 0); assert.equal(timeBin(110, e), 1); assert.equal(timeBin(250, e), 6);
  assert.equal(timeEdges([120, 121]).at(-1)! - timeEdges([120, 121])[0], 30, "at least 30 ms wide");
  assert.equal(divBin({ d: 60, lo: 30, hi: 90, noise: false }), 3); assert.equal(divBin({ d: -12, lo: -20, hi: -5, noise: false }), -1);
  assert.equal(divBin({ d: 60, lo: -10, hi: 90, noise: true }), 0, "within noise: neutral");
  assert.equal(divBin({ d: 5, lo: 1, hi: 9, noise: false }), 0);
});

test("fill gaps: the least measured same-hand pairs, half from each hand", () => {
  const counts: Record<string, number> = { "a f": 9, "f a": 9 };
  const got = gapPairs(B, (a, c) => counts[a + " " + c] ?? 0, 10, rng(3));
  assert.equal(got.length, 10);
  assert.ok(got.every(([a, c]) => fm[a][0] === fm[c][0] && a !== c), "same hand, no doubles");
  assert.equal(got.filter(([a]) => fm[a][0] === "L").length, 5);
  assert.ok(!got.some(([a, c]) => counts[a + " " + c]), "measured pairs come last");
});

test("days: local date; offsets from shared pairs, in the latest day's terms; days without shared pairs aren't corrected", () => {
  assert.equal(dayOf(new Date(2026, 11, 9, 23, 59).getTime()), "2026-12-09");
  assert.equal(dayOf(new Date(2026, 0, 2, 0, 1).getTime()), "2026-01-02");
  const obs: Obs[] = [];
  for (const [key, base] of [["p", 100], ["q", 150], ["r", 120]] as const)
    for (let i = 0; i < 5; i++) { obs.push({ key, day: "2026-12-01", v: base + 20 + (i - 2) }); obs.push({ key, day: "2026-12-02", v: base + (i - 2) }); }
  obs.push({ key: "only", day: "2026-11-30", v: 500 });
  const d = dayOffsets(obs);
  assert.equal(d.get("2026-12-02")!.ref, true); assert.equal(d.get("2026-12-02")!.off, 0);
  assert.equal(d.get("2026-12-01")!.off, 20, "a day 20 ms slower than the reference");
  const ci = d.get("2026-12-01")!.ci; assert.ok(ci.lo! <= 20 && ci.hi! >= 20 && ci.lo! > 0, `interval [${ci.lo}, ${ci.hi}]`);
  assert.equal(d.get("2026-11-30")!.corrected, false); assert.equal(d.get("2026-11-30")!.off, 0); assert.equal(d.get("2026-11-30")!.used, false);
  assert.equal(d.get("2026-12-01")!.used, true, "15 shared measurements"); assert.equal(d.get("2026-12-02")!.used, true);
  const one = dayOffsets(obs.filter(o => o.day === "2026-12-02"));
  assert.ok([...one.values()].every(x => x.off === 0 && !x.corrected), "one day: nothing to correct");
});

test("model: days are pooled after their offset is taken out", () => {
  const st = newStore();
  const drill = (day: string, ms: number, t0: number) => {
    const r = new Run([["s", "f"], ["d", "f"]], { mode: "pairs", reps: 6 }, st);   // 5 timed of each: 10 shared measurements
    for (let i = 0; i < 12; i++) type(r, [[i < 6 ? "s" : "d", t0 + i * 1000], ["f", t0 + i * 1000 + ms]]);
    for (const a of st.attempts) a.day ??= day;
  };
  drill("2026-12-01", 140, 0);        // a slow day
  drill("2026-12-02", 100, 100000);   // today
  const m = new Model(st, { fm, rowOf });
  assert.equal(m.today, "2026-12-02"); assert.equal(m.days.get("2026-12-01")!.off, 40);
  assert.deepEqual(m.drill.get("s→f"), Array(10).fill(100), "yesterday's times in today's terms");
  assert.equal(st.attempts[1].ivs![0], 140, "the saved data itself is not changed");
  const few = newStore(); few.attempts.push(...st.attempts.filter(a => a.day === "2026-12-02"), ...st.attempts.filter(a => a.day === "2026-12-01" && a.keys[0] === "s"));
  assert.equal(new Model(few, { fm, rowOf }).days.get("2026-12-01")!.used, false, "5 shared measurements: left out");
  // a day with a single shared measurement is left out of the model, not pooled
  st.attempts.push({ t: 0, day: "2026-11-20", sid: 9, mode: "pairs", keys: ["s", "f"], rep: 2, ivs: [300], wrong: null });
  const m2 = new Model(st, { fm, rowOf });
  assert.equal(m2.days.get("2026-11-20")!.used, false); assert.deepEqual(m2.drill.get("s→f"), Array(10).fill(100));
});

test("export file: round trip, plain errors, merge without duplicates and with new run ids", () => {
  const st = newStore();
  st.attempts.push({ t: 5, at: 1000, day: "2026-12-01", sid: 1, mode: "pairs", keys: ["s", "f"], rep: 2, ivs: [100], wrong: null });
  st.holds.push({ pos: "s", ms: 80, t: 4, at: 999, day: "2026-12-01" }); st.nextSid = 2;
  const doc = exportDoc(new Map([["stagger|std|std", st], ["ortho|std|std", newStore()]]), new Date(0));
  assert.deepEqual(Object.keys(doc.stores), ["stagger|std|std"], "empty data sets are left out");
  const back = parseDoc(JSON.stringify(doc));
  assert.equal(back.format, FORMAT); assert.equal(back.stores["stagger|std|std"].attempts[0].ivs![0], 100);
  assert.equal(doc.app, "pinkeyswear");
  assert.equal(parseDoc(JSON.stringify({ ...doc, app: "keyreach" })).app, "keyreach", "files from when the app was called Key Reach still import");
  assert.throws(() => parseDoc("nope"), /not JSON/);
  assert.throws(() => parseDoc('{"app":"other"}'), /isn't a PinKey Swear export/);
  assert.throws(() => parseDoc(JSON.stringify({ ...doc, format: 99 })), /newer version/);
  assert.throws(() => parseDoc(JSON.stringify({ ...doc, stores: { "stagger|std|std": { attempts: [{}], holds: [] } } })), /damaged/);
  // merging into a store that already has a run 1 of its own
  const local = newStore();
  local.attempts.push({ t: 1, at: 2000, day: "2026-12-02", sid: 1, mode: "seq", keys: ["a", "s", "d"], rep: 0, ivs: [90, 95], wrong: null }); local.nextSid = 2;
  const r = mergeStore(local, back.stores["stagger|std|std"]);
  assert.equal(r.attempts.length, 1); assert.equal(r.holds.length, 1); assert.equal(r.skipped, 0);
  assert.deepEqual(local.attempts.map(a => [a.at, a.sid]), [[1000, 2], [2000, 1]], "time order; the imported run gets a new id");
  const again = mergeStore(local, back.stores["stagger|std|std"]);
  assert.equal(again.attempts.length, 0); assert.equal(again.skipped, 1); assert.equal(again.holds.length, 0);
  assert.equal(fmtBytes(950), "950 bytes"); assert.equal(fmtBytes(1500), "1.5 KB"); assert.equal(fmtBytes(2_400_000), "2.4 MB");
  assert.equal(byteSize({ a: "é" }), 10);
});

test("emulation: every position has a physical key code; layouts get a stable tag", () => {
  for (const id of ROW_IDS.join("")) assert.ok(Object.values(CODE_POS).includes(id), `a code for ${id}`);
  assert.equal(CODE_POS.KeyQ, "q"); assert.equal(CODE_POS.Semicolon, ";"); assert.equal(CODE_POS.Quote, "'");
  const a = layoutId(parseLayout(QWERTY_LAYOUT));
  assert.equal(a, layoutId(parseLayout("  " + QWERTY_LAYOUT.replace(/ /g, "  "))), "spacing doesn't matter");
  assert.match(a, /^[0-9a-f]{8}$/);
  assert.notEqual(a, layoutId(parseLayout(QWERTY_LAYOUT.replace("a s", "s a"))), "swapped keys: another layout");
  assert.equal(layoutId(parseLayout(QWERTY_LAYOUT.replace("[ ]", "@nav ]"))), layoutId(parseLayout(QWERTY_LAYOUT.replace("[ ]", "_ ]"))), "keys that type nothing don't count");
});

test("layouts: drills count for every layout, in-context data only for its own", () => {
  const st = newStore();
  const d = new Run([["s", "f"]], { mode: "pairs", reps: 4 }, st);
  for (let i = 0; i < 4; i++) type(d, [["s", i * 1000], ["f", i * 1000 + 100]]);
  for (const x of st.attempts) x.lay = "B";   // drilled on layout B
  for (const [lay, ms] of [["A", 150], ["B", 300]] as const) {
    const q = new Run(Array.from({ length: 3 }, () => ["s", "f"]), { mode: "seq", reps: 1 }, st);
    for (let i = 0; i < 3; i++) type(q, [["s", i * 1000], ["f", i * 1000 + ms]]);
    for (const x of st.attempts) x.lay ??= lay;
  }
  const mA = new Model(st, { fm, rowOf, lay: "A" }), mB = new Model(st, { fm, rowOf, lay: "B" });
  assert.deepEqual(mA.drill.get("s→f"), [100, 100, 100], "B's drills count on A");
  assert.deepEqual(mA.ctxSteps.map(s => s.ms), [150, 150, 150]); assert.deepEqual(mB.ctxSteps.map(s => s.ms), [300, 300, 300]);
  assert.deepEqual(factorByDay(mA).map(r => r.est.med), [1.5]); assert.deepEqual(factorByDay(mB).map(r => r.est.med), [3]);
  delete st.attempts[st.attempts.length - 1].lay;   // untagged (older) data counts as the current layout
  assert.equal(new Model(st, { fm, rowOf, lay: "A" }).ctxSteps.length, 4);
});

test("presets: every version places all 26 letters once, each on a key with a finger", () => {
  for (const p of PRESETS) for (const left of ["std", "angle"] as const) for (const right of ["std", "wide"] as const) {
    const text = presetText(p, { left, right }), L = parseLayout(text), f = fingerMap({ left, right }), at = `${p.name} ${left}/${right}`;
    assert.deepEqual(missingLetters(L), [], at); assert.deepEqual(L.dupes, [], at); assert.deepEqual(L.tooLong, [], at);
    for (const c of "abcdefghijklmnopqrstuvwxyz") assert.ok(f[L.pos[c]], `${at}: ${c} has a finger`);
    assert.equal(presetOf("  " + text.replace(/ /g, "   ") + "\n"), p, `${at} is recognised, spacing aside`);
  }
  assert.equal(presetText(PRESETS[0], { left: "std", right: "wide" }), QWERTY_WIDE_LAYOUT);
  assert.equal(parseLayout(presetText(PRESETS.find(p => p.id === "colemak-dh")!, { left: "angle", right: "std" })).pos["z"], "b", "Colemak-DH angle: z on the b key");
  assert.equal(presetOf(QWERTY_LAYOUT.replace("a s", "s a")), null, "a typed layout is no preset");
});

test("swapping two keys in the layout text", () => {
  const s = swapTokens(QWERTY_LAYOUT, "a", "p");
  assert.equal(s, "q w e r t y u i o a [ ]\np s d f g h j k l ; '\nz x c v b n m , . /");
  assert.equal(swapTokens(s, "p", "a"), QWERTY_LAYOUT, "swapping back restores it");
  assert.equal(swapTokens("q w\na s\nz", "x", "w"), "q _\na s\nz w", "a short row is padded where needed");
  assert.equal(swapTokens("a  b   c\n", "q", "e"), "c b a\n\n", "spacing is tidied, missing rows kept empty");
});

test("practice log: the whole-word bar shows the real total, not the capped steps", () => {
  // from a real try: two steps over the 500 ms step cap; 3315 ms against 2400 ms must draw longer than the reference
  const row: TryRow = { text: "community", label: "try 3", ivs: [136, 1276, 168, 790, 490, 168, 204, 83], ref: [274, 274, 516, 240, 274, 274, 274, 274], verdict: "not yet" };
  assert.equal(totLen(row), 3315);
  const sc = { step: 0.2, tot: 0.25 }, h = tryRowHtml(row, sc);
  const act = actWidth(h);
  const ref = [...h.matchAll(/<span class="ref">(.*?)<\/span>/g)][0][1].match(/\d+(?=px)/g)!.map(Number).reduce((a, b) => a + b, 0);
  assert.ok(act > ref * 1.3, `actual bar ${act} px against reference ${ref} px`);
  const slow = { ...row, ivs: row.ivs.map(v => v * 2) };   // 6630 ms: cut at TOT_CAP × 2400
  assert.equal(totLen(slow), TOT_CAP * 2400);
  const hs = tryRowHtml(slow, sc), segs = [...hs.match(/<span class="acts">(.*?)<\/span>/)![1].matchAll(/<i class="act b-(\w+)( cut)?" style="width:(\d+)px"/g)];
  assert.equal(actWidth(hs), 1200, "cut at TOT_CAP × the target"); assert.ok(segs.at(-1)![2] && segs.filter(x => x[2]).length === 1, "the last segment drawn is marked cut");
});

test("numbers beside the drills: the pair just typed, set coverage, factor; sequence steps in context", () => {
  const st = newStore(), name = (ids: string[]) => ids.join("");
  const d = new Run([["s", "f"]], { mode: "pairs", reps: 5 }, st);
  for (let i = 0; i < 5; i++) type(d, [["s", i * 1000], ["f", i * 1000 + 100 + i]]);
  let m = new Model(st, { fm, rowOf });
  const g = calibrateLive(m, [["s", "f"], ["d", "f"]], ["s", "f"], name);
  assert.equal(g[0].title, `pair sf · ${m.kind("s", "f")}`);
  const drill = g[0].rows[0].val as { est: { n: number; med: number } };
  assert.equal(drill.est.n, 4); assert.equal(drill.est.med, 102.5);   // warm-up left out
  const so = Object.fromEntries(g[1].rows.map(r => [r.k, r.val]));
  assert.deepEqual(so.set, { text: "1 of 2" }); assert.deepEqual(so.factor, { text: "0 of 15 steps" });
  assert.equal(calibrateLive(m, [], null, name).length, 1, "nothing typed yet: only the totals");
  const q = new Run([["a", "s", "f"]], { mode: "seq", reps: 2 }, st);
  type(q, [["a", 0], ["s", 120], ["f", 260]]); type(q, [["a", 1000], ["s", 1100], ["f", 1200]]);
  m = new Model(st, { fm, rowOf });
  const s = seqLive(m, ["a", "s", "f"], name);
  assert.deepEqual(s[0].rows.map(r => [r.label, (r.val as any).est.n, (r.val as any).est.med]), [["as", 1, 120], ["sf", 1, 140]], "first tries only");
});

test("practice numbers: this run, slowest steps against the user's own times, the factor by day", () => {
  const st = newStore(), name = (ids: string[]) => ids.join("");
  const d = new Run([["s", "f"], ["f", "s"]], { mode: "pairs", reps: 4 }, st);
  for (let i = 0; i < 8; i++) type(d, [[d.cur![0], i * 1000], [d.cur![1], i * 1000 + 100]]);
  const before = new Model(st, { fm, rowOf });
  assert.deepEqual(practiceLive(before, before, [], null, null, name)[0].rows.map(r => r.label), ["nothing typed yet"]);
  // a run of "sfs" three times: s→f much slower than expected, f→s as expected
  const exp = before.predict(["s", "f", "s"]).steps;
  const p = new Run(Array.from({ length: 3 }, () => ["s", "f", "s"]), { mode: "practice", reps: 1 }, st);
  for (let i = 0; i < 3; i++) type(p, [["s", i * 1000], ["f", i * 1000 + exp[0] + 80 + i], ["s", i * 1000 + exp[0] + 80 + i + exp[1]]]);
  const m = new Model(st, { fm, rowOf }), run = st.attempts.filter(a => a.sid === p.sid);
  const slow = slowSteps(before, run, name);
  assert.deepEqual(slow.map(r => [r.label, r.pick, Math.round((r.val as any).diff.d)]), [["sf", ["s", "f"], 81]], "only the slow pair, with its excess");
  const g = practiceLive(m, before, run, { reached: [2, 3, 2], missed: 1 }, 40, name);
  const rows = Object.fromEntries(g[0].rows.map(r => [r.k, r]));
  assert.deepEqual(rows.reached.val, { text: "3" }); assert.deepEqual(rows.missed.val, { text: "1" });
  assert.equal((rows.tries.val as any).est.med, 2); assert.equal(rows.wpm.note, "goal 40 wpm"); assert.equal((rows.wpm.val as any).est.n, 3);
  assert.equal(g[2].rows[0].label, "today");
});

test("practice log: a line over a word's tries", () => {
  const r = (label: string, ivs: number[], pass = false): TryRow => ({ text: "abc", label, ivs, ref: [100, 100], pass });
  const w = { key: "a b c", text: "abc", rows: [r("try 3", [90, 100], true), r("try 2", [150, 150]), r("try 1", [200, 200])] };
  assert.equal(wordSummary(w), "3 tries · best 190 ms · median 300 ms · reached on try 3");
  assert.equal(wordSummary({ ...w, rows: [{ ...r("try 1", []), wrong: { step: 1, typed: "x" } }] }), "");
});

/** Drawn length in px of a row's actual whole-word bar: its step segments and the gaps between them. */
const actWidth = (h: string) => { const w = [...h.match(/<span class="acts">(.*?)<\/span>/)![1].matchAll(/width:(\d+)px/g)].map(x => +x[1]); return w.reduce((a, b) => a + b, 0) + SEG_GAP * (w.length - 1); };

test("practice log: both whole-word bars are split by step, gaps included in their length", () => {
  // from a real try: 1005 ms against 991 ms drew the target longer, because the 6 gaps between its steps added 12 px
  const ref = [155, 129, 119, 150, 117, 144, 177], k = 0.5;
  const w = barSegs(ref, k).map(g => g.w), drawn = w.reduce((a, b) => a + b, 0) + SEG_GAP * (ref.length - 1);
  assert.equal(drawn, Math.round(k * 991));
  const row: TryRow = { text: "practice", label: "try 8", ivs: [119, 113, 156, 252, 134, 177, 54], ref };
  const h = tryRowHtml(row, { step: 0.2, tot: k });
  assert.equal(actWidth(h), Math.round(k * 1005), `actual ${actWidth(h)} px, target ${drawn} px`);
  assert.deepEqual([...h.match(/<span class="acts">(.*?)<\/span>/)![1].matchAll(/b-(\w+)/g)].map(x => x[1]),
    ["fast", "fast", "vslow", "vslow", "slow", "slow", "fast"], "each step coloured against its own target");
});

test("practice time: key presses add the gaps between them, breaks of 5 s or more add nothing", () => {
  const c = new PressClock();
  assert.deepEqual([0, 200, 450, 450 + IDLE_MS, 450 + IDLE_MS + 300, 450 + IDLE_MS + 300 + IDLE_MS - 1].map(t => c.press(t)), [0, 200, 250, 0, 300, IDLE_MS - 1]);
  const dt = {};
  addTime(dt, "2026-12-12", "free", 90000); addTime(dt, "2026-12-12", "practice", 30000); addTime(dt, "2026-12-12", "free", 0);
  addTime(dt, "2026-09-01", "free", 1000); addTime(dt, "2026-09-20", "free", 1000);
  assert.equal(dayTotal(dt, "2026-12-12"), 120000);
  prune(dt, "2026-12-12");   // keeps 90 days: from 2026-09-13
  assert.deepEqual(Object.keys(dt).sort(), ["2026-09-20", "2026-12-12"]);
  assert.equal(goalText(8.5 * 60000, 15), "8 of 15 min today");
  assert.equal(goalText(17 * 60000, 15), "✓ 17 min today");
  assert.equal(goalText(8 * 60000, 0), "8 min today");
  assert.equal(goalShare(7.5 * 60000, 15), 0.5); assert.equal(goalShare(99 * 60000, 15), 1); assert.equal(goalShare(60000, 0), 0);
  assert.deepEqual([0, 30000, 61000].map(fmtMin), ["0 min", "under 1 min", "1 min"]);
});

test("practice time history: the last days, the streak at the goal, long totals", () => {
  const m = 60000, dt = { "2026-11-30": { free: 20 * m }, "2026-12-01": { free: 16 * m }, "2026-12-02": { practice: 10 * m, free: 5 * m },
    "2026-12-03": { free: 30 * m }, "2026-12-04": { free: 4 * m } };
  assert.deepEqual(lastDays(dt, "2026-12-04", 3).map(d => [d.day, d.ms / m]), [["2026-12-02", 15], ["2026-12-03", 30], ["2026-12-04", 4]]);
  assert.deepEqual(lastDays({}, "2026-03-01", 2).map(d => d.day), ["2026-02-28", "2026-03-01"], "across a month end");
  assert.equal(streak(dt, "2026-12-04", 15), 4, "today not reached yet doesn't break the streak");
  assert.equal(streak(dt, "2026-12-03", 15), 4, "a reached today counts");
  assert.equal(streak(dt, "2026-12-05", 15), 0, "a day missed breaks it");
  assert.equal(streak(dt, "2026-12-04", 20), 1, "a higher goal: only the 30 min day before");
  assert.equal(streak(dt, "2026-12-04", 0), 0, "no goal, no streak");
  assert.deepEqual([45 * m, 60 * m, 125.9 * m].map(fmtHours), ["45 min", "1 h 0 min", "2 h 5 min"]);
});
