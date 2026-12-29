"use strict";
(() => {
  // src/engine.ts
  var MAX_STEP = 2e3;
  var newStore = () => ({ attempts: [], holds: [], nextSid: 1 });
  var Run = class {
    constructor(items, cfg, store2) {
      this.cfg = cfg;
      this.store = store2;
      this.sid = store2.nextSid++;
      this.queue = items.map((i) => [...i]);
      this.total = items.length;
      this.advance();
    }
    cfg;
    store;
    sid;
    queue;
    cur = null;
    rep = 0;
    attemptNo = 1;
    step = 0;
    armed = false;
    finished = false;
    done = 0;
    total;
    target = null;
    passed = 0;
    missed = 0;
    misses = 0;
    times = [];
    retried = /* @__PURE__ */ new Set();
    down = /* @__PURE__ */ new Map();
    retry = false;
    get repeated() {
      return this.cfg.reps > 1 || !!this.cfg.until;
    }
    get warmup() {
      return this.repeated && this.rep === 1;
    }
    /** Moves to the next item or repetition. The UI calls arm() when the cue is shown. */
    advance() {
      this.armed = false;
      this.step = 0;
      this.times = [];
      if (this.retry) {
        this.retry = false;
        this.attemptNo++;
        return;
      }
      this.attemptNo = 1;
      if (this.cur && this.repeated && this.rep < this.cfg.reps) {
        this.rep++;
        return;
      }
      if (this.cur) this.done++;
      this.cur = this.queue.shift() ?? null;
      if (!this.cur) {
        this.finished = true;
        return;
      }
      this.rep = this.repeated ? 1 : 0;
      this.target = this.cfg.until ? this.cfg.until.target(this.cur) : null;
    }
    arm() {
      if (!this.finished) this.armed = true;
    }
    press(pos, key, t, code = key) {
      if (!this.armed || !this.cur) return { type: "ignored" };
      const want = this.cur[this.step];
      if (pos !== want) {
        const attempt2 = { t, sid: this.sid, mode: this.cfg.mode, keys: this.cur, rep: this.rep, ivs: null, wrong: { step: this.step + 1, pos, key } };
        this.store.attempts.push(attempt2);
        this.misses++;
        this.retry = true;
        this.advance();
        return { type: "wrong", attempt: attempt2, want };
      }
      this.times.push(t);
      this.down.set(code, { pos, t });
      if (this.step < this.cur.length - 1) {
        this.step++;
        return { type: "step", step: this.step };
      }
      const ivs = this.times.slice(1).map((x, i) => Math.round((x - this.times[i]) * 10) / 10);
      const sum2 = ivs.reduce((a, b) => a + b, 0), kept2 = ivs.every((v) => v < MAX_STEP);
      const attempt = { t, sid: this.sid, mode: this.cfg.mode, keys: this.cur, rep: this.rep, ivs, wrong: null, ...this.target ? { target: Math.round(this.target.total) } : {} };
      this.store.attempts.push(attempt);
      let verdict = !kept2 ? "too slow" : this.warmup ? "warm-up" : null, requeued = false;
      if (this.cfg.until && this.target) {
        const hit = this.rep >= 2 && kept2 && sum2 <= this.target.total * this.cfg.until.tol;
        if (hit) {
          verdict = "reached";
          this.passed++;
          this.rep = this.cfg.reps;
        } else if (this.rep >= this.cfg.reps) {
          verdict = "not reached";
          this.missed++;
          const k = this.cur.join(" ");
          if (!this.retried.has(k)) {
            this.retried.add(k);
            this.queue.push(this.cur);
            this.total++;
            requeued = true;
          }
        } else if (verdict == null) verdict = "not yet";
      }
      const target = this.target;
      this.advance();
      return { type: "complete", attempt, verdict, requeued, target };
    }
    release(code, t) {
      const d = this.down.get(code);
      if (!d) return;
      this.down.delete(code);
      const ms = t - d.t;
      if (ms > 0 && ms < MAX_STEP) this.store.holds.push({ pos: d.pos, ms: Math.round(ms * 10) / 10, t });
    }
  };

  // src/db.ts
  var DB = "pinkeyswear";
  var OLD_DB = "keyreach";
  var VERSION = 1;
  function openDb(name) {
    return new Promise((ok, fail) => {
      const r = indexedDB.open(name, VERSION);
      r.onupgradeneeded = () => {
        const db2 = r.result;
        db2.createObjectStore("attempts", { autoIncrement: true });
        db2.createObjectStore("holds", { autoIncrement: true });
        db2.createObjectStore("meta");
      };
      r.onsuccess = () => ok(r.result);
      r.onerror = () => fail(r.error);
    });
  }
  var done = (t) => new Promise((ok, fail) => {
    t.oncomplete = () => ok();
    t.onerror = t.onabort = () => fail(t.error);
  });
  var all = (s) => new Promise((ok, fail) => {
    const r = s.getAll();
    r.onsuccess = () => ok(r.result);
    r.onerror = () => fail(r.error);
  });
  var req = (r) => new Promise((ok, fail) => {
    r.onsuccess = () => ok(r.result);
    r.onerror = () => fail(r.error);
  });
  async function migrate(to) {
    if (!(await indexedDB.databases()).some((d) => d.name === OLD_DB)) return;
    const from = await openDb(OLD_DB);
    const rt = from.transaction(["attempts", "holds", "meta"], "readonly"), meta = rt.objectStore("meta");
    const [as, hs, keys, sids] = await Promise.all([all(rt.objectStore("attempts")), all(rt.objectStore("holds")), req(meta.getAllKeys()), all(meta)]);
    from.close();
    const empty = await req(to.transaction("attempts").objectStore("attempts").count()) === 0;
    if (empty && (as.length || hs.length || keys.length)) {
      const t = to.transaction(["attempts", "holds", "meta"], "readwrite");
      for (const a of as) t.objectStore("attempts").add(a);
      for (const h of hs) t.objectStore("holds").add(h);
      keys.forEach((k, i) => t.objectStore("meta").put(sids[i], k));
      await done(t);
    }
    await req(indexedDB.deleteDatabase(OLD_DB));
  }
  var dbp = null;
  var db = () => dbp ??= openDb(DB).then(async (d) => {
    try {
      await migrate(d);
    } catch {
    }
    return d;
  });
  async function loadAll() {
    const t = (await db()).transaction(["attempts", "holds", "meta"], "readonly");
    const [as, hs] = await Promise.all([all(t.objectStore("attempts")), all(t.objectStore("holds"))]);
    const meta = t.objectStore("meta"), keys = await new Promise((ok, fail) => {
      const r = meta.getAllKeys();
      r.onsuccess = () => ok(r.result);
      r.onerror = () => fail(r.error);
    });
    const sids = await all(meta);
    const out = /* @__PURE__ */ new Map(), get = (k) => out.get(k) ?? out.set(k, newStore()).get(k);
    for (const { k, ...a } of as) get(k).attempts.push(a);
    for (const { k, ...h } of hs) get(k).holds.push(h);
    keys.forEach((k, i) => get(String(k)).nextSid = sids[i]);
    return out;
  }
  async function append(k, attempts, holds, nextSid) {
    const t = (await db()).transaction(["attempts", "holds", "meta"], "readwrite");
    for (const a of attempts) t.objectStore("attempts").add({ ...a, k });
    for (const h of holds) t.objectStore("holds").add({ ...h, k });
    t.objectStore("meta").put(nextSid, k);
    await done(t);
  }
  async function clearData() {
    const t = (await db()).transaction(["attempts", "holds", "meta"], "readwrite");
    for (const s of ["attempts", "holds", "meta"]) t.objectStore(s).clear();
    await done(t);
  }

  // src/stats.ts
  function rng(seed = 1) {
    let a = seed >>> 0;
    return () => {
      a = a + 1831565813 >>> 0;
      let t = a;
      t = Math.imul(t ^ t >>> 15, t | 1);
      t ^= t + Math.imul(t ^ t >>> 7, t | 61);
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }
  function median(xs) {
    if (!xs.length) return null;
    const s = [...xs].sort((a, b) => a - b), m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  }
  function quantile(sorted, q) {
    const i = (sorted.length - 1) * q, lo = Math.floor(i), hi = Math.ceil(i);
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (i - lo);
  }
  function resampleMedian(xs, r) {
    const s = new Array(xs.length);
    for (let i = 0; i < xs.length; i++) s[i] = xs[r() * xs.length | 0];
    return median(s);
  }
  function medianCI(xs, B2 = 600, seed = 7) {
    const med = median(xs);
    if (xs.length < 3) return { n: xs.length, med, lo: null, hi: null };
    const r = rng(seed), bs = [];
    for (let b = 0; b < B2; b++) bs.push(resampleMedian(xs, r));
    bs.sort((a, b) => a - b);
    return { n: xs.length, med, lo: quantile(bs, 0.025), hi: quantile(bs, 0.975) };
  }
  function diffCI(a, b, B2 = 600, seed = 11) {
    const ma = median(a), mb = median(b);
    if (ma == null || mb == null) return { d: null, lo: null, hi: null, noise: true };
    if (a.length < 3 || b.length < 3) return { d: ma - mb, lo: null, hi: null, noise: true };
    const r = rng(seed), bs = [];
    for (let i = 0; i < B2; i++) bs.push(resampleMedian(a, r) - resampleMedian(b, r));
    bs.sort((x, y) => x - y);
    const lo = quantile(bs, 0.025), hi = quantile(bs, 0.975);
    return { d: ma - mb, lo, hi, noise: lo <= 0 && hi >= 0 };
  }
  function shuffle(a, r = Math.random) {
    for (let i = a.length - 1; i > 0; i--) {
      const j = r() * (i + 1) | 0;
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  // src/days.ts
  function dayOf(epochMs) {
    const d = new Date(epochMs), p = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  }
  var MIN_SHARED = 10;
  function dayOffsets(obs) {
    const days = [...new Set(obs.map((o) => o.day))].sort();
    const daysOf = /* @__PURE__ */ new Map();
    for (const o of obs) (daysOf.get(o.key) ?? daysOf.set(o.key, /* @__PURE__ */ new Set()).get(o.key)).add(o.day);
    const shared = obs.filter((o) => daysOf.get(o.key).size > 1);
    const off = new Map(days.map((d) => [d, 0])), centre = /* @__PURE__ */ new Map();
    const byKey = group(shared, (o) => o.key), byDay = group(shared, (o) => o.day);
    for (let it = 0; it < 30; it++) {
      for (const [k, os] of byKey) centre.set(k, median(os.map((o) => o.v - off.get(o.day))));
      for (const [d, os] of byDay) off.set(d, median(os.map((o) => o.v - centre.get(o.key))));
    }
    const usable = days.filter((d) => byDay.has(d)), ref = usable[usable.length - 1];
    const shift2 = ref ? off.get(ref) : 0;
    const out = /* @__PURE__ */ new Map(), latest = days[days.length - 1];
    for (const d of days) {
      const os = byDay.get(d) ?? [], corrected = os.length > 0;
      const used = d === ref || d === latest || os.length >= MIN_SHARED;
      const res = os.map((o) => o.v - centre.get(o.key) - shift2);
      out.set(d, {
        day: d,
        off: corrected ? off.get(d) - shift2 : 0,
        ci: d === ref || !corrected ? { n: os.length, med: null, lo: null, hi: null } : medianCI(res),
        shared: os.length,
        ref: d === ref,
        corrected,
        used
      });
    }
    return out;
  }
  function group(xs, k) {
    const m = /* @__PURE__ */ new Map();
    for (const x of xs) (m.get(k(x)) ?? m.set(k(x), []).get(k(x))).push(x);
    return m;
  }

  // src/persist.ts
  var FORMAT = 1;
  var APPS = ["pinkeyswear", "keyreach"];
  function exportDoc(stores2, now = /* @__PURE__ */ new Date()) {
    const out = {};
    for (const [k, s] of stores2) if (s.attempts.length || s.holds.length) out[k] = s;
    return { app: "pinkeyswear", format: FORMAT, exported: now.toISOString(), stores: out };
  }
  function parseDoc(text) {
    let d;
    try {
      d = JSON.parse(text);
    } catch {
      throw new Error("This file isn't a PinKey Swear export (not JSON).");
    }
    if (!d || !APPS.includes(d.app) || typeof d.format !== "number" || typeof d.stores !== "object") throw new Error("This file isn't a PinKey Swear export.");
    if (d.format > FORMAT) throw new Error(`This file comes from a newer version (format ${d.format}); this page reads format ${FORMAT}.`);
    for (const [k, s] of Object.entries(d.stores)) {
      if (!/^[^|]+\|[^|]+\|[^|]+$/.test(k) || !Array.isArray(s?.attempts) || !Array.isArray(s?.holds)) throw new Error("This export is damaged (a data set is incomplete).");
      for (const a of s.attempts) if (typeof a?.t !== "number" || typeof a?.sid !== "number" || !Array.isArray(a?.keys) || typeof a?.mode !== "string")
        throw new Error("This export is damaged (an attempt is incomplete).");
    }
    return d;
  }
  var attemptId = (a) => `${a.at ?? a.t}|${a.mode}|${a.keys.join(" ")}|${a.rep}|${a.ivs?.join(",") ?? "x"}`;
  var holdId = (h) => `${h.at ?? h.t}|${h.pos}|${h.ms}`;
  function mergeStore(into, incoming) {
    const have = new Set(into.attempts.map(attemptId)), haveH = new Set(into.holds.map(holdId));
    const sid = /* @__PURE__ */ new Map(), attempts = [], holds = [];
    let skipped = 0;
    for (const a of incoming.attempts) {
      if (have.has(attemptId(a))) {
        skipped++;
        continue;
      }
      if (!sid.has(a.sid)) sid.set(a.sid, into.nextSid++);
      attempts.push({ ...a, sid: sid.get(a.sid) });
      have.add(attemptId(a));
    }
    for (const h of incoming.holds) if (!haveH.has(holdId(h))) {
      holds.push(h);
      haveH.add(holdId(h));
    }
    const byTime = (x, y) => (x.at ?? 0) - (y.at ?? 0);
    into.attempts.push(...attempts);
    into.attempts.sort(byTime);
    into.holds.push(...holds);
    into.holds.sort(byTime);
    return { attempts, holds, skipped };
  }
  var byteSize = (x) => new TextEncoder().encode(JSON.stringify(x)).length;
  function fmtBytes(n) {
    return n < 1e3 ? `${n} bytes` : n < 1e6 ? `${(n / 1e3).toFixed(n < 1e4 ? 1 : 0)} KB` : n < 1e9 ? `${(n / 1e6).toFixed(n < 1e7 ? 1 : 0)} MB` : `${(n / 1e9).toFixed(1)} GB`;
  }

  // src/heat.ts
  function heatCells(m, use, sel2, dir) {
    return use.filter((id) => id !== sel2).map((id) => {
      const [a, b] = dir === "from" ? [sel2, id] : [id, sel2];
      return { id, a, b, n: m.pairObs(a, b).length, est: m.pairEst(a, b) };
    });
  }
  function timeEdges(values) {
    if (!values.length) return [];
    const s = [...values].sort((x, y) => x - y), q = (p) => s[Math.round((s.length - 1) * p)];
    let lo = q(0.1), hi = q(0.9);
    if (hi - lo < 30) {
      const mid = (lo + hi) / 2;
      lo = mid - 15;
      hi = mid + 15;
    }
    return Array.from({ length: 6 }, (_, i) => Math.round(lo + (hi - lo) * i / 5));
  }
  var timeBin = (v, edges) => {
    let i = 0;
    while (i < edges.length && v >= edges[i]) i++;
    return i;
  };
  var DIV_STEPS = [10, 25, 50];
  function divBin(d) {
    if (d.d == null || d.noise) return 0;
    const a = Math.abs(d.d), k = a < DIV_STEPS[0] ? 0 : a < DIV_STEPS[1] ? 1 : a < DIV_STEPS[2] ? 2 : 3;
    return Math.sign(d.d) * k;
  }

  // src/trylog.ts
  function band(act, ref) {
    const r = act / ref;
    return r <= 0.9 ? "fast" : r <= 1.1 ? "ok" : r <= 1.25 ? "slow" : "vslow";
  }
  var BAR_CAP = 500;
  var GAP_MIN = 52;
  var LETTER_W = 30;
  var SUM_W = 190;
  var sum = (a) => a.reduce((x, y) => x + y, 0);
  var cap = (v) => Math.min(v, BAR_CAP);
  var TOT_CAP = 2;
  var totLen = (t) => {
    const a = sum(t.ivs), r = sum(t.ref);
    return r > 0 ? Math.min(a, TOT_CAP * r) : a;
  };
  function wordWidth(t, k) {
    let w = t.text.length * LETTER_W;
    for (let i = 0; i + 1 < t.text.length; i++) w += Math.max(GAP_MIN, k * cap(Math.max(t.ivs[i] ?? 0, t.ref[i] ?? 0)));
    return w;
  }
  function scaleFor(rows, avail) {
    const done2 = rows.filter((t) => !t.wrong);
    const fit = rows.filter((t) => wordWidth(t, 0) <= avail);
    const widest = Math.max(1, ...done2.flatMap((t) => t.ivs.map((a, i) => cap(Math.max(a, t.ref[i])))));
    let lo = 0.05, hi = Math.max(lo, Math.min(1, (avail - LETTER_W) / widest));
    if (!fit.length) {
      const steps = done2.flatMap((t) => t.ivs.map((a, i) => cap(Math.max(a, t.ref[i])))).sort((x, y) => x - y);
      const typical = steps.length ? steps[steps.length >> 1] : 1;
      lo = Math.max(lo, Math.min(hi, (avail / 3 - LETTER_W) / typical));
    } else if (fit.every((t) => wordWidth(t, hi) <= avail)) lo = hi;
    else for (let i = 0; i < 30; i++) {
      const mid = (lo + hi) / 2;
      if (fit.every((t) => wordWidth(t, mid) <= avail)) lo = mid;
      else hi = mid;
    }
    const most = Math.max(1, ...done2.map((t) => Math.max(totLen(t), sum(t.ref))));
    const room = avail - SUM_W >= avail / 2 ? avail - SUM_W : avail;
    return { step: lo, tot: Math.max(0.02, Math.min(1, room / most)) };
  }
  var esc = (s) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  var px = (v) => `${Math.round(v)}px`;
  var SEG_GAP = 2;
  function barSegs(vals, k, limit = Infinity) {
    const out = [];
    let at = 0, cum = 0;
    for (let i = 0; i < vals.length && cum < limit; i++) {
      cum += vals[i];
      const cut = cum > limit, end = Math.round(k * Math.min(cum, limit)), last = cut || i === vals.length - 1;
      out.push({ w: Math.max(1, end - at - (last ? 0 : SEG_GAP)), cut });
      at = end;
    }
    return out;
  }
  function tryRowHtml(t, sc) {
    const k = sc.step, kt = sc.tot;
    const who = `<div class="who">${esc(t.label)}${t.verdict ? `<span class="${t.pass ? "pass" : "v"}">${esc(t.verdict)}</span>` : ""}</div>`;
    if (t.wrong) {
      const s = t.wrong.step;
      const word2 = [...t.text].slice(0, s).map((c) => `<b>${esc(c)}</b>`).join("") + `<b class="typed">${esc(t.wrong.typed)}</b>`;
      return `<li class="tr">${who}<div class="tb"><div class="tot"><span class="wrong">wrong key: typed ${esc(t.wrong.typed)} for ${esc(t.text[s])}</span></div><div class="word">${word2}</div></div></li>`;
    }
    const act = sum(t.ivs), ref = sum(t.ref), bt = band(act, ref), wpm = act ? 12e3 * t.ivs.length / act : 0;
    const refs = barSegs(t.ref, kt).map((g) => `<i style="width:${g.w}px"></i>`).join("");
    const acts = barSegs(t.ivs, kt, totLen(t)).map((g, i) => `<i class="act b-${band(t.ivs[i], t.ref[i])}${g.cut ? " cut" : ""}" style="width:${g.w}px"></i>`).join("");
    const tot = `<div class="tot"><span class="bars"><span class="ref">${refs}</span><span class="acts">${acts}</span></span><span class="sum"><i class="b-${bt}">${Math.round(act)}</i>/${Math.round(ref)} ms \xB7 ${Math.round(wpm)} wpm</span></div>`;
    const word = [...t.text].map((c, i) => {
      if (i + 1 >= t.text.length) return `<b>${esc(c)}</b>`;
      const a = t.ivs[i], r = t.ref[i], b = band(a, r), w = Math.max(GAP_MIN, k * cap(Math.max(a, r)));
      return `<span class="u"><b>${esc(c)}</b><span class="gap" style="width:${px(w)}"><i class="ref" style="width:${px(k * cap(r))}"></i><i class="act b-${b}${a > BAR_CAP ? " cut" : ""}" style="width:${px(k * cap(a))}"></i><small><i class="b-${b}">${Math.round(a)}</i>/${Math.round(r)}</small></span></span>`;
    }).join("");
    return `<li class="tr">${who}<div class="tb">${tot}<div class="word">${word}</div></div></li>`;
  }
  var WordLog = class {
    words = [];
    sel = null;
    add(key, row) {
      if (this.words[0]?.key === key) {
        this.words[0].rows.unshift(row);
        return;
      }
      const i = this.words.findIndex((w2) => w2.key === key);
      const w = i >= 0 ? this.words.splice(i, 1)[0] : { key, text: row.text, rows: [] };
      w.rows.unshift(row);
      this.words.unshift(w);
      this.sel = key;
    }
    get selected() {
      return this.words.find((w) => w.key === this.sel);
    }
    clear() {
      this.words = [];
      this.sel = null;
    }
  };
  var tabsHtml = (log) => log.words.map((w, i) => `<button class="wt" data-i="${i}" aria-pressed="${w.key === log.sel}">${esc(w.text)}</button>`).join("");
  function wordSummary(w) {
    const done2 = w.rows.filter((t) => !t.wrong && t.ivs.length), tot = done2.map((t) => sum(t.ivs)).sort((a, b) => a - b);
    if (!tot.length) return "";
    const med = tot.length % 2 ? tot[tot.length >> 1] : (tot[tot.length / 2 - 1] + tot[tot.length / 2]) / 2;
    const hit = [...w.rows].reverse().find((t) => t.pass);
    return `${done2.length} ${done2.length === 1 ? "try" : "tries"} \xB7 best ${Math.round(tot[0])} ms \xB7 median ${Math.round(med)} ms` + (hit ? ` \xB7 reached on ${hit.label}` : "");
  }

  // src/geometry.ts
  var FINGER_NAME = { "5": "pinky", "4": "ring", "3": "middle", "2": "index" };
  var ROW_IDS = ["qwertyuiop[]", "asdfghjkl;'", "zxcvbnm,./"];
  var CODE_POS = {
    ...Object.fromEntries([..."qwertyuiopasdfghjklzxcvbnm"].map((c) => ["Key" + c.toUpperCase(), c])),
    BracketLeft: "[",
    BracketRight: "]",
    Semicolon: ";",
    Quote: "'",
    Comma: ",",
    Period: ".",
    Slash: "/"
  };
  var BOARDS = {
    stagger: { name: "Row-staggered (ordinary keyboard)", off: [0, 0.25, 0.75] },
    ortho: { name: "Ortholinear", off: [0, 0, 0] }
  };
  function positions(board) {
    const off = (BOARDS[board] ?? BOARDS.stagger).off;
    const out = [];
    ROW_IDS.forEach((row, r) => [...row].forEach((id, c) => out.push({ id, r, c, x: off[r] + c })));
    return out;
  }
  function fingerMap(o) {
    const m = {};
    const set = (f, ids) => {
      for (const id of ids) m[id] = f;
    };
    if (o.left === "angle") {
      set("L5", "qa");
      set("L4", "wsz");
      set("L3", "edx");
      set("L2", "rfcvtgb");
    } else {
      set("L5", "qaz");
      set("L4", "wsx");
      set("L3", "edc");
      set("L2", "rfvtgb");
    }
    if (o.right === "wide") {
      set("R2", "ujnmik,");
      set("R3", "ol.");
      set("R4", "p;/");
      set("R5", "[']");
    } else {
      set("R2", "yuhjnm");
      set("R3", "ik,");
      set("R4", "ol.");
      set("R5", "p;/['");
    }
    return m;
  }
  function handBoundary(ps2, fm, w = 0.94) {
    const gaps = [];
    for (const r of [...new Set(ps2.map((p) => p.r))]) {
      const row = ps2.filter((p) => p.r === r && fm[p.id]);
      const ls = row.filter((p) => fm[p.id][0] === "L").map((p) => p.x), rs = row.filter((p) => fm[p.id][0] === "R").map((p) => p.x);
      if (ls.length && rs.length) gaps.push({ r, lo: Math.max(...ls) + w, hi: Math.min(...rs) });
    }
    const lo = Math.max(...gaps.map((g) => g.lo)), hi = Math.min(...gaps.map((g) => g.hi));
    return gaps.map((g) => ({ r: g.r, x: lo <= hi ? (lo + hi) / 2 : (g.lo + g.hi) / 2 }));
  }
  var homeKeys = (o) => ["a", "s", "d", "f", ...o.right === "wide" ? ["k", "l", ";", "'"] : ["j", "k", "l", ";"]];
  var KINDS = ["same-row roll", "one-row move", "two-row jump", "same finger", "double", "hand switch"];
  function kindOf(a, b, fm, rowOf2) {
    if (a === b) return "double";
    if (fm[a][0] !== fm[b][0]) return "hand switch";
    if (fm[a] === fm[b]) return "same finger";
    return ["same-row roll", "one-row move", "two-row jump"][Math.abs(rowOf2(a) - rowOf2(b))];
  }

  // src/layout.ts
  var QWERTY_LAYOUT = "q w e r t y u i o p [ ]\na s d f g h j k l ; '\nz x c v b n m , . /";
  var QWERTY_WIDE_LAYOUT = "q w e r t [ y u i o p ]\na s d f g ; h j k l '\nz x c v b / n m , .";
  var PRESETS = [
    { id: "qwerty", name: "QWERTY", std: QWERTY_LAYOUT, wide: QWERTY_WIDE_LAYOUT },
    {
      id: "dvorak",
      name: "Dvorak",
      std: "' , . p y f g c r l / =\na o e u i d h t n s -\n; q j k x b m w v z",
      wide: "' , . p y / f g c r l =\na o e u i - d h t n s\n; q j k x z b m w v"
    },
    {
      id: "colemak",
      name: "Colemak",
      std: "q w f p g j l u y ; [ ]\na r s t d h n e i o '\nz x c v b k m , . /",
      wide: "q w f p g [ j l u y ; ]\na r s t d ' h n e i o\nz x c v b / k m , ."
    },
    {
      id: "colemak-dh",
      name: "Colemak-DH",
      std: "q w f p b j l u y ; [ ]\na r s t g m n e i o '\nz x c d v k h , . /",
      wide: "q w f p b [ j l u y ; ]\na r s t g ' m n e i o\nz x c d v / k h , .",
      angle: "q w f p b j l u y ; [ ]\na r s t g m n e i o '\nx c d v z k h , . /",
      angleWide: "q w f p b [ j l u y ; ]\na r s t g ' m n e i o\nx c d v z / k h , ."
    },
    {
      id: "gallium",
      name: "Gallium",
      std: "b l d c v j f o u , [ ]\nn r t s g y h a e i /\nx q m w z k p ' ; .",
      wide: "b l d c v [ j f o u , ]\nn r t s g / y h a e i\nx q m w z . k p ' ;"
    },
    // the author's layout. The brackets go on keys without a finger: [ ] at the top right on the standard hand,
    // the middle keys (y, h positions) on the wide one.
    {
      id: "vdo-stackr",
      name: "vdo-stackr",
      std: "v d o f p j l u y ; [ ]\ns t a c g m n e i r '\nk q b w z h x , . /",
      wide: "v d o f p [ j l u y ' ;\ns t a c g ] m n e i r\nk q b w z / h x , ."
    }
  ];
  function presetText(p, h) {
    const w = h.right === "wide";
    return h.left === "angle" && p.angle ? w ? p.angleWide : p.angle : w ? p.wide : p.std;
  }
  var norm = (t) => t.trim().split("\n").map((l) => l.trim().split(/\s+/).join(" ")).filter(Boolean).join("\n");
  var presetOf = (text) => PRESETS.find((p) => [p.std, p.wide, p.angle, p.angleWide].some((v) => v && norm(v) === norm(text))) ?? null;
  function parseLayout(text) {
    const L2 = { chr: {}, pos: {}, label: {}, dupes: [], tooLong: [] };
    const lines = text.split("\n").map((l) => l.trim()).filter(Boolean).slice(0, 3);
    lines.forEach((line, r) => {
      const toks = line.split(/\s+/);
      if (toks.length > ROW_IDS[r].length) L2.tooLong.push(r + 1);
      toks.forEach((tok, c) => {
        const id = ROW_IDS[r][c];
        if (!id) return;
        if ([...tok].length !== 1 || tok === "_") {
          if (tok !== "_") L2.label[id] = tok;
          return;
        }
        const ch2 = tok.toLowerCase();
        if (ch2 in L2.pos) {
          L2.dupes.push(ch2);
          return;
        }
        L2.pos[ch2] = id;
        L2.chr[id] = ch2;
      });
    });
    return L2;
  }
  function layoutId(L2) {
    const s = Object.keys(L2.chr).sort().map((id) => id + L2.chr[id]).join("");
    let h = 2166136261;
    for (const c of s) {
      h ^= c.codePointAt(0);
      h = Math.imul(h, 16777619) >>> 0;
    }
    return h.toString(16).padStart(8, "0");
  }
  function swapTokens(text, a, b) {
    const rows = text.split("\n").map((l) => l.trim()).filter(Boolean).slice(0, 3).map((l) => l.split(/\s+/));
    while (rows.length < 3) rows.push([]);
    const at = (id) => {
      const r = ROW_IDS.findIndex((x) => x.includes(id));
      return [r, ROW_IDS[r].indexOf(id)];
    };
    const [ra, ca] = at(a), [rb, cb] = at(b);
    for (const [r, c] of [[ra, ca], [rb, cb]]) while (rows[r].length <= c) rows[r].push("_");
    [rows[ra][ca], rows[rb][cb]] = [rows[rb][cb], rows[ra][ca]];
    return rows.map((r) => r.join(" ")).join("\n");
  }
  var missingLetters = (L2) => [..."abcdefghijklmnopqrstuvwxyz"].filter((c) => !(c in L2.pos));
  var toText = (L2, ids) => ids.map((id) => L2.chr[id] ?? "?").join("");

  // src/drills.ts
  var hand = (b, id) => b.fm[id][0];
  var PAIR_SETS = {
    reach: "Same hand, all except home\u2013home",
    home: "Same hand, home row only",
    all: "Same hand, every pair",
    double: "Double letters (same key twice)",
    switch: "Hand switches to every key",
    gaps: "Same hand, fewest measurements first"
  };
  function pairSet(b, set) {
    const out = [];
    if (set === "double") return b.use.map((a) => [a, a]);
    if (set === "switch") {
      const from = (h) => b.home.filter((id) => b.use.includes(id) && hand(b, id) !== h && /[23]$/.test(b.fm[id]));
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
  function gapPairs(b, count, size, r) {
    const all2 = shuffle(pairSet(b, "all"), r);
    const least = (h) => all2.filter((p) => hand(b, p[0]) === h).sort((x, y) => count(x[0], x[1]) - count(y[0], y[1])).slice(0, Math.ceil(size / 2));
    return pickBalanced([...least("L"), ...least("R")], size, b, r);
  }
  function pickBalanced(list, size, b, r) {
    const L2 = shuffle(list.filter((p) => hand(b, p[0]) === "L"), r), R = shuffle(list.filter((p) => hand(b, p[0]) === "R"), r);
    let nl = Math.min(L2.length, Math.ceil(size / 2));
    const nr = Math.min(R.length, size - nl);
    nl = Math.min(L2.length, size - nr);
    return shuffle([...L2.slice(0, nl), ...R.slice(0, nr)], r);
  }
  var PATTERNS = {
    3: { roll: ["LLL", "RRR"], alternating: ["LRL", "RLR"], mixed: ["LLR", "RLL", "LRR", "RRL"] },
    4: { roll: ["LLLL", "RRRR"], alternating: ["LRLR", "RLRL"], "two-and-two": ["LLRR", "RRLL"], mixed: ["LLLR", "RLLL", "LRRR", "RRRL", "LRRL", "RLLR", "LLRL", "LRLL", "RRLR", "RLRR"] }
  };
  function genSeq(b, pattern, allowSameFinger, r) {
    for (let t = 0; t < 300; t++) {
      const s = [];
      for (const h of pattern) {
        const last = s[s.length - 1];
        const pool = b.use.filter((q) => hand(b, q) === h && !s.includes(q) && (allowSameFinger || !last || b.fm[q] !== b.fm[last]));
        if (!pool.length) break;
        s.push(pool[r() * pool.length | 0]);
      }
      if (s.length === pattern.length) return s;
    }
    return null;
  }
  function pickSeqs(b, n, lens, allowSF, r) {
    const out = [];
    for (const L2 of lens) {
      const cats = Object.keys(PATTERNS[L2]), each = Math.ceil(n / lens.length / cats.length);
      for (const c of cats) for (let i = 0; i < each; i++) {
        const pats = PATTERNS[L2][c], s = genSeq(b, pats[r() * pats.length | 0], allowSF, r);
        if (s) out.push(s);
      }
    }
    return shuffle(out, r).slice(0, n);
  }
  function seqKind(hands) {
    if (/^(L+|R+)$/.test(hands)) return "roll";
    if (![...hands].some((c, i) => i && c === hands[i - 1])) return "alternating";
    if (hands === "LLRR" || hands === "RRLL") return "two-and-two";
    return "mixed";
  }

  // src/model.ts
  var onLayout = (e, lay) => !lay || !e.lay || e.lay === lay;
  var kept = (e) => e.ivs && e.ivs.every((v) => v < MAX_STEP);
  var pairKey = (a, b) => a + "\u2192" + b;
  function drillTimes(attempts) {
    const m = /* @__PURE__ */ new Map();
    for (const e of attempts) if (e.mode === "pairs" && e.rep >= 2 && kept(e)) {
      const k = pairKey(e.keys[0], e.keys[1]);
      (m.get(k) ?? m.set(k, []).get(k)).push(e.ivs[0]);
    }
    return m;
  }
  function contextSteps(attempts, firstTryOnly = true) {
    const out = [];
    for (const e of attempts) if ((e.mode === "seq" || e.mode === "practice") && kept(e) && (!firstTryOnly || e.rep <= 1))
      e.ivs.forEach((ms, i) => out.push({ a: e.keys[i], b: e.keys[i + 1], prev: i ? e.keys[i - 1] : null, ms, t: e.t, day: e.day ?? "" }));
    return out;
  }
  function correctDays(attempts, fm) {
    const obs = [], day = (e) => e.day ?? "";
    for (const e of drillTimesRaw(attempts)) obs.push({ key: "d|" + pairKey(e.keys[0], e.keys[1]), day: day(e), v: e.ivs[0] });
    for (const e of attempts) if ((e.mode === "seq" || e.mode === "practice") && kept(e) && e.rep <= 1)
      e.ivs.forEach((ms, i) => obs.push({
        key: "c|" + (e.lay ?? "") + "|" + pairKey(e.keys[i], e.keys[i + 1]),
        day: day(e),
        v: ms - threeKeyAdj(i ? e.keys[i - 1] : null, e.keys[i], e.keys[i + 1], fm)
      }));
    const days = dayOffsets(obs);
    const pooled = attempts.filter((e) => days.get(day(e))?.used ?? true);
    if ([...days.values()].every((d) => !d.off)) return { attempts: pooled, days };
    return { days, attempts: pooled.map((e) => {
      const off = days.get(day(e))?.off ?? 0;
      return off && e.ivs ? { ...e, ivs: e.ivs.map((v) => v - off) } : e;
    }) };
  }
  var drillTimesRaw = (attempts) => attempts.filter((e) => e.mode === "pairs" && e.rep >= 2 && kept(e));
  var DEF = { "same-row roll": 107, "one-row move": 121, "two-row jump": 155, "same finger": 175, "double": 115, "hand switch": 55 };
  var DEFAULT_FACTOR = 1.3;
  var FACTOR_MIN = 15;
  var THREE_KEY = { rollAfterRoll: 27, rollAfterSwitch: -15, switchAfterRoll: -9, sameFingerSkip: 18 };
  var PRIOR_WEIGHT = 5;
  function threeKeyAdj(p, a, b, fm) {
    if (p == null) return 0;
    const s1 = fm[p][0] === fm[a][0], s2 = fm[a][0] === fm[b][0];
    let t = 0;
    if (s1 && s2) t += THREE_KEY.rollAfterRoll;
    if (!s1 && s2) t += THREE_KEY.rollAfterSwitch;
    if (s1 && !s2) t += THREE_KEY.switchAfterRoll;
    if (fm[p] === fm[b] && fm[p] !== fm[a] && p !== b) t += THREE_KEY.sameFingerSkip;
    return t;
  }
  var Model = class {
    // the latest day with data
    constructor(store2, c) {
      this.store = store2;
      this.c = c;
      ({ attempts: this.attempts, days: this.days } = correctDays(store2.attempts.filter((a) => a.keys.every((k) => c.fm[k])), c.fm));
      this.today = [...store2.attempts, ...store2.holds].reduce((d, e) => (e.day ?? "") > d ? e.day : d, "");
      this.drill = drillTimes(this.attempts);
      this.ctxSteps = contextSteps(this.attempts.filter((e) => onLayout(e, c.lay)));
      for (const [k, xs] of this.drill) {
        const [a, b] = k.split("\u2192");
        const kk = this.kindKey(a, b);
        (this.kindDrill.get(kk) ?? this.kindDrill.set(kk, []).get(kk)).push(...xs);
      }
      for (const [k, xs] of this.kindDrill) if (xs.length >= 5) this.kindMed.set(k, median(xs));
      const ratios = [];
      for (const s of this.ctxSteps) {
        const d = this.pairMed(s.a, s.b);
        if (d != null) ratios.push(s.ms / d);
      }
      this.factorEst = medianCI(ratios);
      this.factorFromData = ratios.length >= FACTOR_MIN;
      this.factor = this.factorFromData ? this.factorEst.med : DEFAULT_FACTOR;
      for (const s of this.ctxSteps) {
        const k = pairKey(s.a, s.b), v = s.ms - threeKeyAdj(s.prev, s.a, s.b, c.fm);
        (this.ctxByPair.get(k) ?? this.ctxByPair.set(k, []).get(k)).push(v);
      }
    }
    store;
    c;
    drill;
    ctxSteps;
    kindDrill = /* @__PURE__ */ new Map();
    // kind|hand -> pooled drill values
    kindMed = /* @__PURE__ */ new Map();
    factor;
    factorEst;
    factorFromData;
    ctxByPair = /* @__PURE__ */ new Map();
    // in-context times, three-key adjustment taken off
    attempts;
    // the store's attempts, each day's offset taken out
    days;
    today;
    kind(a, b) {
      return kindOf(a, b, this.c.fm, this.c.rowOf);
    }
    kindKey(a, b) {
      const k = this.kind(a, b);
      return k === "hand switch" ? k : k + "|" + this.c.fm[a][0];
    }
    pairMed(a, b) {
      const xs = this.drill.get(pairKey(a, b));
      return xs && xs.length >= 2 ? median(xs) : null;
    }
    kindCost(a, b) {
      return this.kindMed.get(this.kindKey(a, b)) ?? DEF[this.kind(a, b)];
    }
    drillCost(a, b) {
      return this.pairMed(a, b) ?? this.kindCost(a, b);
    }
    /** The kind's cost in context terms: what a pair of this kind and hand is expected to take with no data of its own. */
    kindEst(a, b) {
      return this.kindCost(a, b) * this.factor;
    }
    /** All measurements of a pair in context terms: drill times scaled by the factor, and in-context times. */
    pairObs(a, b) {
      const k = pairKey(a, b);
      return [...(this.drill.get(k) ?? []).map((v) => v * this.factor), ...this.ctxByPair.get(k) ?? []];
    }
    /** The pair's estimate: its kind's cost, moved toward the median of its own measurements as they add up. */
    pairEst(a, b) {
      const obs = this.pairObs(a, b), prior = this.kindEst(a, b);
      return obs.length ? (obs.length * median(obs) + PRIOR_WEIGHT * prior) / (obs.length + PRIOR_WEIGHT) : prior;
    }
    pairDetail(a, b) {
      const obs = this.pairObs(a, b), kk = this.kindKey(a, b);
      const kindObs = [];
      for (const k of /* @__PURE__ */ new Set([...this.drill.keys(), ...this.ctxByPair.keys()])) {
        const [x, y] = k.split("\u2192");
        if (this.kindKey(x, y) === kk) kindObs.push(...this.pairObs(x, y));
      }
      return {
        kind: this.kind(a, b),
        prior: this.kindEst(a, b),
        est: this.pairEst(a, b),
        n: obs.length,
        drill: medianCI(this.drill.get(pairKey(a, b)) ?? []),
        ctx: medianCI(this.ctxByPair.get(pairKey(a, b)) ?? []),
        vsKind: diffCI(obs, kindObs)
      };
    }
    predict(keys) {
      const steps = [];
      for (let i = 0; i + 1 < keys.length; i++)
        steps.push(this.pairEst(keys[i], keys[i + 1]) + threeKeyAdj(i ? keys[i - 1] : null, keys[i], keys[i + 1], this.c.fm));
      return { total: steps.reduce((a, b) => a + b, 0), steps, label: "your pair times" };
    }
    /** How much slower a pair is than its kind (ms, ≥ 0), from its estimate: a pair with few measurements counts little. */
    excess(a, b) {
      return Math.max(0, this.pairEst(a, b) - this.kindEst(a, b));
    }
  };
  function wpmTarget(m, keys, wpm) {
    const shape = m.predict(keys), total = (keys.length - 1) * 12e3 / wpm, f = total / shape.total;
    return { total, steps: shape.steps.map((v) => v * f), label: `${wpm} WPM` };
  }
  var wpmOf = (ivs) => ivs.length ? 12e3 * ivs.length / ivs.reduce((a, b) => a + b, 0) : 0;
  function pairRows(m) {
    const miss = /* @__PURE__ */ new Map();
    for (const e of m.attempts) if (e.wrong && e.keys.length === 2) {
      const k = pairKey(e.keys[0], e.keys[1]);
      miss.set(k, (miss.get(k) ?? 0) + 1);
    }
    const rows = [];
    for (const [k, xs] of m.drill) {
      const [a, b] = k.split("\u2192");
      const others = m.kindDrill.get(m.kindKey(a, b)) ?? [];
      rows.push({
        a,
        b,
        kind: m.kind(a, b),
        est: medianCI(xs),
        vsKind: diffCI(xs, others),
        misses: miss.get(k) ?? 0,
        ctx: medianCI(m.ctxSteps.filter((s) => s.a === a && s.b === b).map((s) => s.ms))
      });
    }
    return rows.sort((x, y) => (y.est.med ?? 0) - (x.est.med ?? 0));
  }
  function kindRows(m) {
    const rows = [];
    for (const k of KINDS) for (const h of k === "hand switch" ? [""] : ["L", "R"]) {
      const key = h ? k + "|" + h : k, d = m.kindDrill.get(key) ?? [];
      const c = m.ctxSteps.filter((s) => m.kindKey(s.a, s.b) === key).map((s) => s.ms);
      if (d.length || c.length) rows.push({ kind: h ? `${k} (${h === "L" ? "left" : "right"})` : k, drill: medianCI(d), ctx: medianCI(c), diff: diffCI(c, d) });
    }
    return rows;
  }
  function fingerRows(m) {
    const land = /* @__PURE__ */ new Map(), hold = /* @__PURE__ */ new Map();
    for (const [k, xs] of m.drill) {
      const b = k.split("\u2192")[1], f = m.c.fm[b];
      if (k.split("\u2192")[0] !== b) (land.get(f) ?? land.set(f, []).get(f)).push(...xs);
    }
    for (const h of m.store.holds) if ((h.day ?? "") === m.today) {
      const f = m.c.fm[h.pos];
      if (f) (hold.get(f) ?? hold.set(f, []).get(f)).push(h.ms);
    }
    return ["L5", "L4", "L3", "L2", "R2", "R3", "R4", "R5"].map((f) => ({ f, land: medianCI(land.get(f) ?? []), hold: medianCI(hold.get(f) ?? []) }));
  }
  function threeKeyRows(m) {
    const fm = m.c.fm, g = { "roll after roll": [], "roll after switch": [], "switch after roll": [], "switch after switch": [] };
    const firstRoll = [], firstSwitch = [];
    for (const s of m.ctxSteps) {
      const s2 = fm[s.a][0] === fm[s.b][0];
      if (s.a === s.b) continue;
      if (!s.prev) {
        (s2 ? firstRoll : firstSwitch).push(s.ms);
        continue;
      }
      const s1 = fm[s.prev][0] === fm[s.a][0];
      g[(s2 ? "roll" : "switch") + " after " + (s1 ? "roll" : "switch")].push(s.ms);
    }
    return {
      rows: Object.entries(g).map(([label, xs]) => ({ label, est: medianCI(xs) })),
      contrasts: [
        { label: "roll after roll \u2212 roll after switch", diff: diffCI(g["roll after roll"], g["roll after switch"]) },
        { label: "switch after roll \u2212 switch after switch", diff: diffCI(g["switch after roll"], g["switch after switch"]) }
      ]
    };
  }
  function drift(m) {
    const xs = m.attempts.filter((e) => (e.day ?? "") === m.today && e.mode === "pairs" && e.rep >= 2 && kept(e) && e.keys[0] !== e.keys[1]);
    if (xs.length < 30) return null;
    const n = Math.floor(xs.length / 3), first = xs.slice(0, n), last = xs.slice(-n);
    const rel = (e) => e.ivs[0] - (m.pairMed(e.keys[0], e.keys[1]) ?? e.ivs[0]);
    const f = first.map(rel), l = last.map(rel);
    return { first: medianCI(f), last: medianCI(l), diff: diffCI(l, f) };
  }
  function factorByDay(m) {
    const by = /* @__PURE__ */ new Map();
    for (const s of m.ctxSteps) {
      const d = m.pairMed(s.a, s.b);
      if (d != null) (by.get(s.day) ?? by.set(s.day, []).get(s.day)).push(s.ms / d);
    }
    return [...by.keys()].sort().map((day) => ({ day, est: medianCI(by.get(day)) }));
  }

  // src/words-en.ts
  var EN_WORDS = `that with have this will your from they know want been good much some time very when come here just
like long make many more only over such take than them well were what about after again also back
because before being below between both came call could down each even every find first give going great
hand help high home into keep kind last left life line little look made most move must name never next
number off often open other ought part people place point right said same school seem should show side
since small sound still story study tell their there these thing think those though three through today
together under until upon used very water where which while white whole world would write year years young
always another answer around away back became become began begin better body book both bring brought
build business cannot change children city close country course does done during early earth enough
ever family father feel feet few field fire following food form found four free friend full gave
general given goes government group grow half hard head hear heard himself hold house however idea
important inside itself just keep land large later learn least leave letter light likely list live
local looking love making matter mean means might mind money month morning mother much music near
need night nothing notice now once order others paper party past perhaps person picture plan play
power present problem public question quite rather read real really reason remember rest result room
round running second seen sense service several shall short simple since sometimes soon special stand
start state stop street strong sure system taken talk team than thought times together took toward
town tree true turn unit until usually voice walk watch week went whether whose wide without woman
women word words work working write written wrong already although among area available away base
behind believe best bill black blue board book both break call care carry case cause center certain
chance check choose class clear cold common company continue control cost cover create cut dark data
deal death decide deep develop difference different direction doctor door draw dream drive easy eight
else energy enjoy event everyone everything example experience explain face fact fall fast fear feeling
figure fill final finally fine floor focus force forward front future game garden girl glass goal
green ground growth happen happy health heart heavy history hope hour human image include increase
industry information interest issue join kitchen language late lead level likely listen lose loss
lower main major market maybe measure meet member memory method middle minute miss model moment
moving natural nature necessary news nice note office officer page pain parent pass pattern pay
peace period personal phone physical piece policy position possible practice prepare pressure pretty
price private probably process produce product program project provide pull purpose push quality
quickly race radio raise range ready receive recent record red reduce region remain report research
return rich rise risk road role rule safe save scene science season seat security send series serious
seven share shot sign similar single sister situation size skill sleep slow social soft someone
something son source south space speak specific speech spend sport spring staff stage star step
stock store strategy structure student style subject success suddenly summer support surface table
teacher technology term test thank theory third thousand throw time total tough trade training travel
treat trial trip trouble truth type understand university upon value various view visit wait wall
weight west whatever window winter wish within wonder worker worry yourself yard yeah
able above accept across action activity actually add address admit adult affect afraid agency agent
ago agree ahead allow almost alone along amount analysis animal anyone anything appear apply approach
argue argument army arrive article artist assume attack attention audience author avoid ball bank bar
beautiful beat beyond billion bird blood born brother budget building buy camera campaign capital card
career cell central chair challenge character charge choice church citizen claim clearly coach collection
college color commercial community compare computer concern condition conference consider consumer
contain cultural culture cup current customer daughter debate decade decision defense degree democratic
describe design despite detail determine device dinner discover discuss discussion disease drop
economic economy edge education effect effort either election employee end enter entire environment
especially establish evening evidence exactly executive exist expect expert eye federal fight film
financial firm fish five foot foreign forget former fund ground guess gun hair hang herself hospital
hotel huge husband identify imagine indeed individual institution international investment itself
job kid kill knowledge lawyer leader leg less lie likely line little live long machine magazine
maintain manage management manager material media medical message military million mission modern
movie myself nation national network newspaper north occur offer official operation opportunity option
organization outside owner painting paper particular partner patient performance perhaps physical
plant player political politics popular population poor positive prevent production professional
property protect prove recently recognize red relate relationship religious remove represent republican
require resource respond response responsibility ring rock scientist score sea section seek sell
sense sentence serve shake share shoot shoulder sing sit site skin smile society soldier sort southern
station stay stuff successful suffer suggest sure tax television tend themselves therefore thus
tonight top traditional true trial try upon victim violence vote wear weapon western wife wind
yourself zero quiet quick quite queen quarter quote jump juice joke judge journey join jacket
zone zero lazy size amazing prize freeze breeze puzzle crazy frozen exact extra next text taxi
box fox mix fix six wax expand explore express expose oxygen anxiety maximum example extreme`;

  // src/words.ts
  function parseVocab(text) {
    const out = [], seen = /* @__PURE__ */ new Set();
    let rank = 0;
    for (const tok of text.split(/[\s,]+/)) {
      if (!tok) continue;
      const [raw, cnt] = tok.split(":");
      const w = raw.toLowerCase();
      if (!w || seen.has(w)) continue;
      seen.add(w);
      rank++;
      out.push({ text: w, w: cnt && +cnt > 0 ? +cnt : 1e3 / rank });
    }
    return out;
  }
  var BUILTIN = {
    en: { name: "English (built-in, ~900 common words)", text: EN_WORDS }
  };
  function filterEntries(list, f) {
    return list.filter((e) => e.text.length >= f.minLen && [...e.text].every(f.typeable) && (!f.useLetters || !f.letters.size || [...e.text].some((c) => f.letters.has(c))));
  }
  function ngrams(list, n) {
    const m = /* @__PURE__ */ new Map();
    for (const e of list) for (let i = 0; i + n <= e.text.length; i++) {
      const g = e.text.slice(i, i + n);
      m.set(g, (m.get(g) ?? 0) + e.w);
    }
    return [...m].map(([text, w]) => ({ text, w })).sort((a, b) => b.w - a.w);
  }
  function draw(list, n, r, weight = (e) => e.w) {
    const pool = list.map((e) => ({ t: e.text, w: Math.pow(weight(e), 0.6) })).filter((p) => p.w > 0);
    const out = [];
    let tot = pool.reduce((a, p) => a + p.w, 0);
    while (out.length < n && pool.length) {
      let x = r() * tot, i = 0;
      for (; i < pool.length - 1; i++) {
        x -= pool[i].w;
        if (x <= 0) break;
      }
      out.push(pool[i].t);
      tot -= pool[i].w;
      pool.splice(i, 1);
    }
    return out;
  }

  // src/live.ts
  function factorRow(m) {
    return m.factorFromData ? { k: "factor", label: "real typing \xF7 drill", val: { est: m.factorEst, ratio: true }, note: "practice targets use it" } : { k: "factor", label: "real typing \xF7 drill", val: { text: `${m.factorEst.n} of ${FACTOR_MIN} steps` }, note: `until then \xD7${m.factor}` };
  }
  function calibrateLive(m, set, last, name) {
    const out = [];
    if (last) {
      const [a, b] = last, k = pairKey(a, b), xs = m.drill.get(k) ?? [];
      const others = m.kindDrill.get(m.kindKey(a, b)) ?? [];
      out.push({ title: `pair ${name(last)} \xB7 ${m.kind(a, b)}`, rows: [
        { k: "drill|" + k, label: "drill time", val: { est: medianCI(xs) } },
        { k: "kind|" + k, label: "kind (same hand)", val: { est: medianCI(others) } }
      ] });
    }
    const today = m.attempts.filter((e) => (e.day ?? "") === m.today && e.mode === "pairs" && e.rep >= 2 && e.ivs).length;
    const measured = set.filter(([a, b]) => m.pairMed(a, b) != null).length, dr = drift(m);
    out.push({ title: "so far", rows: [
      { k: "set", label: "pairs in this set measured", val: { text: `${measured} of ${set.length}` }, note: "at least 2 timed tries" },
      { k: "today", label: "timed pairs today", val: { text: String(today) } },
      dr ? { k: "drift", label: "drift today (last \u2212 first third)", val: { diff: dr.diff } } : { k: "drift", label: "drift today", val: { text: "needs 30 timed pairs" } },
      factorRow(m)
    ] });
    return out;
  }
  function seqLive(m, last, name) {
    const out = [];
    if (last) out.push({ title: `sequence ${name(last)} \xB7 in context`, rows: last.slice(1).map((b, i) => {
      const a = last[i], k = pairKey(a, b);
      return { k: "ctx|" + k, label: name([a, b]), val: { est: medianCI(m.ctxSteps.filter((s) => s.a === a && s.b === b).map((s) => s.ms)) } };
    }) });
    const today = m.ctxSteps.filter((s) => s.day === m.today).length, tk = threeKeyRows(m).contrasts;
    out.push({ title: "so far", rows: [
      { k: "today", label: "steps in context today", val: { text: String(today) }, note: "first tries, this layout" },
      factorRow(m),
      { k: "rr", label: "roll after roll \u2212 after switch", val: { diff: tk[0].diff } },
      { k: "sr", label: "switch after roll \u2212 after switch", val: { diff: tk[1].diff } }
    ] });
    return out;
  }
  function practiceLive(m, before, run2, tally, wpmGoal, name) {
    const done2 = run2.filter((a) => a.ivs && a.ivs.every((v) => v < MAX_STEP));
    const rows = [];
    if (!run2.length) rows.push({ k: "none", label: "nothing typed yet", val: { text: "" } });
    else {
      if (tally) rows.push(
        { k: "reached", label: "words reached", val: { text: String(tally.reached.length) } },
        { k: "missed", label: "not reached", val: { text: String(tally.missed) }, note: "such a word comes back once, at the end" },
        { k: "tries", label: "tries to reach", val: { est: medianCI(tally.reached), unit: "" }, note: "try 1 is the warm-up" }
      );
      rows.push({
        k: "wpm",
        label: "first-try speed",
        val: { est: medianCI(done2.filter((a) => a.rep <= 1).map((a) => wpmOf(a.ivs))), unit: " wpm" },
        note: wpmGoal ? `goal ${wpmGoal} wpm` : void 0
      });
    }
    const out = [{ title: "this run", rows }];
    out.push({ title: "slowest steps this run \xB7 ms over your usual time", rows: slowSteps(before, done2, name) });
    const fd = factorByDay(m).slice(-2).reverse();
    out.push({ title: "learning this layout \xB7 real typing \xF7 drill", rows: !fd.length ? [{ k: "lday-none", label: "needs words with pairs also timed in Calibrate", val: { text: "" } }] : fd.map((d, i) => ({ k: "lday|" + d.day, label: d.day === m.today ? "today" : d.day || "unknown", val: { est: d.est, ratio: true }, note: i ? void 0 : "falls as the layout gets familiar" })) });
    return out;
  }
  function slowSteps(m, done2, name, most = 5) {
    const by = /* @__PURE__ */ new Map();
    for (const a of done2) {
      const exp = m.predict(a.keys).steps;
      a.ivs.forEach((v, i) => {
        const k = pairKey(a.keys[i], a.keys[i + 1]);
        (by.get(k) ?? by.set(k, []).get(k)).push(v - exp[i]);
      });
    }
    const rows = [...by].filter(([, xs]) => xs.length >= 2).map(([k, xs]) => ({ k, e: medianCI(xs) })).filter((r) => r.e.med > 0).sort((x, y) => y.e.med - x.e.med).slice(0, most);
    if (!rows.length) return [{ k: "slow-none", label: done2.length ? "no pair slower than expected yet" : "after a few words", val: { text: "" } }];
    return rows.map(({ k, e }) => {
      const ids = k.split("\u2192");
      return {
        k: "slow|" + k,
        label: name(ids),
        pick: ids,
        val: { diff: { d: e.med, lo: e.lo, hi: e.hi, noise: e.lo == null || e.lo <= 0 } }
      };
    });
  }

  // src/practicetime.ts
  var IDLE_MS = 5e3;
  var KEEP_DAYS = 90;
  var DEFAULT_GOAL = 15;
  var PressClock = class {
    last = null;
    /** The ms a press at time `t` adds (same clock for every press, e.g. KeyboardEvent.timeStamp). */
    press(t) {
      const d = this.last == null ? 0 : t - this.last;
      this.last = t;
      return d > 0 && d < IDLE_MS ? d : 0;
    }
  };
  function addTime(dt, day, tab2, ms) {
    if (ms <= 0) return;
    const d = dt[day] ??= {};
    d[tab2] = (d[tab2] ?? 0) + ms;
  }
  function prune(dt, today, keep = KEEP_DAYS) {
    const cut = shift(today, -keep);
    for (const d of Object.keys(dt)) if (d < cut) delete dt[d];
  }
  var dayTotal = (dt, day) => Object.values(dt[day] ?? {}).reduce((a, b) => a + b, 0);
  var fmtMin = (ms) => ms < 6e4 ? ms > 0 ? "under 1 min" : "0 min" : `${Math.floor(ms / 6e4)} min`;
  function goalText(ms, goal) {
    const m = Math.floor(ms / 6e4);
    if (!goal) return `${m} min today`;
    return m >= goal ? `\u2713 ${m} min today` : `${m} of ${goal} min today`;
  }
  var goalShare = (ms, goal) => goal ? Math.min(1, ms / (goal * 6e4)) : 0;
  var shift = (day, n) => {
    const t = /* @__PURE__ */ new Date(day + "T12:00:00");
    t.setDate(t.getDate() + n);
    const p = (x) => String(x).padStart(2, "0");
    return `${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())}`;
  };
  var lastDays = (dt, today, n) => Array.from({ length: n }, (_, i) => {
    const day = shift(today, i - n + 1);
    return { day, ms: dayTotal(dt, day) };
  });
  function streak(dt, today, goal) {
    if (!goal) return 0;
    const met = (d2) => dayTotal(dt, d2) >= goal * 6e4;
    let d = met(today) ? today : shift(today, -1), n = 0;
    while (met(d)) {
      n++;
      d = shift(d, -1);
    }
    return n;
  }
  var fmtHours = (ms) => {
    const m = Math.floor(ms / 6e4);
    return m < 60 ? fmtMin(ms) : `${Math.floor(m / 60)} h ${m % 60} min`;
  };

  // src/main.ts
  var $ = (id) => document.getElementById(id);
  var val = (id) => $(id).value;
  var esc2 = (s) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  var S = {
    board: "stagger",
    left: "std",
    right: "std",
    layout: QWERTY_LAYOUT,
    custom: "",
    qlabels: true,
    input: "char",
    letters: /* @__PURE__ */ new Set(),
    fold: { opts: false, live: false },
    guided: false,
    goal: DEFAULT_GOAL
  };
  var SETTINGS = "pinkeyswear.settings";
  var OLD_SETTINGS = "keyreach.settings";
  var savedSettings = (() => {
    try {
      const s = JSON.parse(localStorage.getItem(SETTINGS) ?? localStorage.getItem(OLD_SETTINGS) ?? "null");
      return s?.format === 1 ? s : null;
    } catch {
      return null;
    }
  })();
  if (savedSettings) {
    for (const k of ["board", "left", "right", "layout", "custom", "qlabels", "input", "fold", "guided", "goal"]) if (savedSettings[k] != null) S[k] = savedSettings[k];
    S.letters = new Set(savedSettings.letters ?? []);
  }
  var controlIds = () => [...document.querySelectorAll("#drill select[id], #drill input[id]")].map((e) => e.id);
  var settingsReady = false;
  function saveSettings() {
    if (!settingsReady) return;
    const controls = {};
    for (const id of controlIds()) {
      const e = $(id);
      controls[id] = e.type === "checkbox" ? e.checked : e.value;
    }
    try {
      localStorage.removeItem(OLD_SETTINGS);
      localStorage.setItem(SETTINGS, JSON.stringify({ format: 1, board: S.board, left: S.left, right: S.right, layout: S.layout, custom: S.custom, qlabels: S.qlabels, input: S.input, fold: S.fold, guided: S.guided, goal: S.goal, letters: [...S.letters], controls }));
    } catch {
    }
  }
  function restoreControls() {
    const c = savedSettings?.controls ?? {};
    for (const id of controlIds()) if (id in c) {
      const e = $(id);
      if (e.type === "checkbox") e.checked = !!c[id];
      else if (id !== "w-vocab" || [...e.options].some((o) => o.value === c[id])) e.value = String(c[id]);
    }
  }
  var stores = /* @__PURE__ */ new Map();
  var tab = "pairs";
  var run = null;
  var timer = 0;
  var P = [];
  var byId = {};
  var FM = {};
  var L;
  var B;
  var LAY = "";
  var rowOf = (id) => byId[id].r;
  var store = () => {
    const k = `${S.board}|${S.left}|${S.right}`;
    if (!stores.has(k)) stores.set(k, newStore());
    return stores.get(k);
  };
  var model = () => new Model(store(), { fm: FM, rowOf, lay: LAY });
  var ch = (id) => L.chr[id] ?? "?";
  var isDrillTab = () => tab === "pairs" || tab === "seq" || tab === "practice";
  function rebuild() {
    P = positions(S.board);
    byId = Object.fromEntries(P.map((p) => [p.id, p]));
    FM = fingerMap(S);
    L = parseLayout(S.layout);
    LAY = layoutId(L);
    B = { use: P.filter((p) => FM[p.id] && L.chr[p.id]).map((p) => p.id), fm: FM, home: homeKeys(S), rowOf };
    drawKeyboard();
    layoutCheck();
    paintLetters();
    paintPools();
    paintLive();
    saveSettings();
  }
  var kb = $("kb");
  var arrows = $("arrows");
  var U = 48;
  function drawKeys(host, before, make) {
    host.querySelectorAll(".k").forEach((e) => e.remove());
    const u = Math.max(26, Math.min(60, host.clientWidth / 13.2));
    host.style.setProperty("--u", u + "px");
    host.style.setProperty("--kw", (Math.max(...P.map((p) => p.x)) + 0.94) * u + "px");
    for (const p of P) {
      const el = document.createElement("div");
      el.dataset.id = p.id;
      el.style.left = p.x * u + "px";
      el.style.top = p.r * u * 1.06 + "px";
      make(p, el);
      host.insertBefore(el, before);
    }
    const rh = u * 1.06, gap = rh - u * 0.94;
    const pts = handBoundary(P, FM).flatMap(({ r, x }) => [[x * u, r * rh - gap / 2], [x * u, r * rh + u * 0.94 + gap / 2]]);
    host.querySelector("svg.split").innerHTML = pts.length ? `<path d="M${pts.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join("L")}"/>` : "";
    return u;
  }
  function keyFace(p, el, home) {
    const f = FM[p.id], c = L.chr[p.id];
    el.className = "k" + (f ? " f" + f[1] : " off") + (f && !c ? " mod" : "") + (home.includes(p.id) ? " home" : "");
    el.innerHTML = `<b>${esc2(c ?? L.label[p.id] ?? "")}</b><small>${S.qlabels && c !== p.id ? esc2(p.id) : ""}</small><span class="n"></span>`;
    if (!run && [...lit.values()].includes(p.id)) el.classList.add("press");
  }
  function drawKeyboard() {
    const home = homeKeys(S);
    U = drawKeys(kb, arrows, (p, el) => keyFace(p, el, home));
    drawLayoutKeys();
  }
  var lit = /* @__PURE__ */ new Map();
  var swapFrom = null;
  function drawLayoutKeys() {
    const host = $("ukb");
    if (!host.clientWidth) return;
    const home = homeKeys(S);
    drawKeys(host, null, (p, el) => {
      keyFace(p, el, home);
      el.tabIndex = 0;
      el.setAttribute("role", "button");
      if (p.id === swapFrom) el.classList.add("hsel");
      el.onclick = () => pickSwap(p.id);
      el.onkeydown = (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          pickSwap(p.id);
        } else if (e.key === "Escape") {
          swapFrom = null;
          drawLayoutKeys();
        }
      };
    });
  }
  function pickSwap(id) {
    if (swapFrom == null || swapFrom === id) {
      swapFrom = swapFrom === id ? null : id;
      drawLayoutKeys();
    } else {
      lt.value = S.layout = swapTokens(S.layout, swapFrom, id);
      swapFrom = null;
      paintPreset();
      rebuild();
      $("ukb").querySelector(`.k[data-id="${CSS.escape(id)}"]`)?.focus();
    }
  }
  new ResizeObserver(() => drawLayoutKeys()).observe($("ukb"));
  new ResizeObserver(() => {
    const nu = Math.max(26, Math.min(60, kb.clientWidth / 13.2));
    if (Math.abs(nu - U) > 0.5) {
      drawKeyboard();
      if (run?.cur) mark(run.cur, run.step);
    }
  }).observe(kb);
  var keyEl = (id) => kb.querySelector(`.k[data-id="${CSS.escape(id)}"]`);
  function clearMarks() {
    kb.querySelectorAll(".k").forEach((e) => {
      e.classList.remove("dim", "cur", "tgt", "ok", "bad", "want");
      e.querySelector(".n").textContent = "";
    });
    arrows.innerHTML = "";
  }
  function mark(keys, step) {
    clearMarks();
    for (const p of P) if (!keys.includes(p.id)) keyEl(p.id).classList.add("dim");
    keys.forEach((id, i) => {
      const el = keyEl(id), n = el.querySelector(".n");
      n.textContent = n.textContent ? n.textContent + "\xB7" + (i + 1) : String(i + 1);
      if (i < step) el.classList.add("ok");
      else if (i === step) {
        el.classList.remove("ok");
        el.classList.add("cur");
      } else if (!el.classList.contains("cur")) el.classList.add("tgt");
    });
    const ctr = (id) => [byId[id].x * U + U * 0.46, byId[id].r * U * 1.06 + U * 0.46];
    let g = `<defs><marker id="ah" viewBox="0 0 10 10" refX="6" refY="5" markerWidth="3.5" markerHeight="3.5" orient="auto"><path d="M0,0L10,5L0,10z" fill="var(--hot)"/></marker></defs>`;
    for (let i = 0; i + 1 < keys.length; i++) {
      const [x1, y1] = ctr(keys[i]), [x2, y2] = ctr(keys[i + 1]), dx = x2 - x1, dy = y2 - y1, d = Math.hypot(dx, dy);
      if (d < 1) continue;
      const m = Math.min(U * 0.4, d * 0.27), ux = dx / d, uy = dy / d;
      g += `<line x1="${x1 + ux * m}" y1="${y1 + uy * m}" x2="${x2 - ux * m * 1.15}" y2="${y2 - uy * m * 1.15}" stroke="var(--hot)" stroke-width="${Math.max(2.5, U * 0.07)}" stroke-linecap="round" marker-end="url(#ah)"/>`;
    }
    arrows.innerHTML = g;
  }
  var cue = $("cue");
  var info = $("info");
  var progress = $("progress");
  var tries = $("tries");
  function paintCue(keys, step, miss = false) {
    const sep = tab === "practice" ? "" : `<span class="sep">\u2192</span>`;
    cue.innerHTML = keys.map((id, i) => `<span class="c${i < step ? " done" : i === step ? " at" : ""}">${esc2(ch(id))}</span>`).join(sep);
    cue.classList.toggle("miss", miss);
  }
  var handsOf = (keys) => keys.map((k) => FM[k][0]).join("");
  function describe(keys) {
    if (keys.length === 2) {
      const m = model();
      return `${FINGER_NAME[FM[keys[0]][1]]} \u2192 ${FINGER_NAME[FM[keys[1]][1]]} \xB7 ${m.kind(keys[0], keys[1])}`;
    }
    return `${handsOf(keys)} \xB7 ${seqKind(handsOf(keys))}`;
  }
  function repLabel(r) {
    if (r.cfg.until) return `try ${r.rep} of up to ${r.cfg.reps}` + (r.rep === 1 ? " \xB7 warm-up" : "") + (r.target ? ` \xB7 target ${Math.round(r.target.total * r.cfg.until.tol)} ms (${r.target.label})` : "");
    return r.repeated ? `${r.rep} of ${r.cfg.reps} in a row` + (r.rep === 1 ? " \xB7 warm-up, kept apart" : "") : "";
  }
  var showKb = () => tab !== "practice" || $("w-kb").checked;
  var TRIES = { pairs: [], seq: [] };
  var PLOG = new WordLog();
  function addTry(t) {
    const l = TRIES[run?.cfg.mode ?? tab] ??= [];
    l.unshift(t);
    if (l.length > 50) l.pop();
    paintTries();
  }
  var clearLogs = () => {
    TRIES.pairs = [];
    TRIES.seq = [];
    PLOG.clear();
  };
  function addPracticeTry(keys, t) {
    PLOG.add(keys.join(" "), t);
    paintTries();
  }
  $("wtabs").onclick = (e) => {
    const b = e.target.closest("button.wt");
    if (!b) return;
    PLOG.sel = PLOG.words[+b.dataset.i].key;
    b.blur();
    paintTries();
  };
  function paintTries() {
    const p = tab === "practice";
    tries.classList.toggle("plog", p);
    $("wtabs").hidden = !p;
    $("tries-legend").innerHTML = p ? `tries of the selected word, newest first \xB7 <i class="sw ref"></i> ${val("w-mode") === "until" ? "target" : "time expected from your pair times"} \xB7 your time: <i class="sw b-fast"></i> 10% or more faster <i class="sw b-ok"></i> within 10% <i class="sw b-slow"></i> 10\u201325% slower <i class="sw b-vslow"></i> over 25% slower` : `last tries, newest first \xB7 step times in ms, <span class="slow">red</span> = slower than its share of the target`;
    if (p) {
      const narrow = tries.clientWidth < 560;
      tries.classList.toggle("narrow", narrow);
      const rows = PLOG.selected?.rows ?? [], sc = scaleFor(rows, tries.clientWidth - (narrow ? 12 : 120));
      $("wtabs").innerHTML = tabsHtml(PLOG);
      const w = PLOG.selected, line = w ? wordSummary(w) : "";
      tries.innerHTML = (line ? `<li class="wsum">${esc2(line)}</li>` : "") + rows.map((t) => tryRowHtml(t, sc)).join("");
      return;
    }
    tries.innerHTML = (TRIES[tab] ?? []).map((t) => {
      const steps = t.ivs.map((v, i) => {
        const ex = t.exp ? Math.round(t.exp[i]) : null, cls = ex == null ? "" : v - ex > 15 ? "slow" : ex - v > 15 ? "fast" : "";
        return `<span class="st">${esc2(t.text[i])}${esc2(t.text[i + 1])} <i class="${cls}">${Math.round(v)}</i>${ex == null ? "" : `/${ex}`}</span>`;
      }).join("");
      const head = `<b>${esc2(t.text)}</b> <span class="muted">${t.label}</span>`;
      if (t.wrong) return `<li>${head} \xB7 <span class="wrong">${t.wrong}</span> ${steps}</li>`;
      const sum2 = t.ivs.reduce((a, b) => a + b, 0);
      return `<li>${head} \xB7 ${Math.round(sum2)} ms \xB7 ${Math.round(wpmOf(t.ivs))} wpm${t.goal ?? ""}${t.verdict ? ` \xB7 <span class="${t.vclass}">${t.verdict}</span>` : ""} <span class="sts">${steps}</span></li>`;
    }).join("");
  }
  function practiceItems(m) {
    const vocab = parseVocab(val("w-vocab") === "custom" ? S.custom : BUILTIN[val("w-vocab")].text);
    const pool = practicePool(vocab), n = +val("w-n");
    const weight = val("w-focus") === "slow" ? (e) => {
      let x = 0;
      for (let i = 0; i + 1 < e.text.length; i++) x += m.excess(L.pos[e.text[i]], L.pos[e.text[i + 1]]);
      return e.w * (1 + x / 25);
    } : (e) => e.w;
    return draw(pool, n, Math.random, weight).map((w) => [...w].map((c) => L.pos[c]));
  }
  var vocabNow = () => parseVocab(val("w-vocab") === "custom" ? S.custom : BUILTIN[val("w-vocab")]?.text ?? "");
  function practicePool(vocab) {
    const typeable = (c) => !!L.pos[c] && B.use.includes(L.pos[c]);
    const useLetters = $("w-useletters").checked;
    const f = (minLen) => ({ minLen, letters: S.letters, useLetters, typeable });
    const src = val("w-src"), out = [];
    if (src === "w" || src === "m") out.push(...filterEntries(vocab, f(+val("w-min"))));
    const base = filterEntries(vocab, { ...f(3), useLetters: false });
    if (src === "t" || src === "m") out.push(...filterEntries(ngrams(base, 3), f(3)).slice(0, 400));
    if (src === "q" || src === "m") out.push(...filterEntries(ngrams(base, 4), f(4)).slice(0, 400));
    return out;
  }
  function start() {
    stop(true);
    if (!isDrillTab()) return;
    let items, cfg;
    if (tab === "pairs") {
      const set = val("p-set"), size = +val("p-size");
      if (set === "gaps") {
        const m = model();
        items = gapPairs(B, (a, c) => m.pairObs(a, c).length, size, Math.random);
      } else items = pickBalanced(pairSet(B, set), size, B, Math.random);
      cfg = { mode: "pairs", reps: +val("p-reps") };
    } else if (tab === "seq") {
      const lv = val("s-len");
      items = pickSeqs(B, +val("s-n"), lv === "34" ? [3, 4] : [+lv], $("s-sf").checked, Math.random);
      cfg = { mode: "seq", reps: +val("s-reps") };
    } else {
      const m = model();
      items = practiceItems(m);
      if (val("w-mode") === "until") {
        const wpm = Math.max(10, +$("w-wpm").value || 40), byWpm = val("w-tgt") === "wpm";
        cfg = { mode: "practice", reps: +val("w-cap"), until: { target: (k) => byWpm ? wpmTarget(m, k, wpm) : m.predict(k), tol: byWpm ? 1 : +val("w-tol") } };
      } else cfg = { mode: "practice", reps: +val("w-reps") };
    }
    clearEcho();
    lit.clear();
    kb.querySelectorAll(".press").forEach((e) => e.classList.remove("press"));
    if (tab === "practice") PLOG.clear();
    else TRIES[tab] = [];
    paintTries();
    if (!items.length) {
      info.textContent = "Nothing to practise with these settings (check the layout, the set or the letter filter).";
      return;
    }
    run = new Run(items, cfg, store());
    if (tab === "practice") {
      psid = run.sid;
      ptally = cfg.until ? { reached: [], missed: 0 } : null;
      pgoal = cfg.until && val("w-tgt") === "wpm" ? Math.max(10, +$("w-wpm").value || 40) : null;
    }
    $("start").blur();
    show(400);
  }
  function show(delay) {
    clearTimeout(timer);
    const r = run;
    if (r.finished) return finish();
    progress.textContent = `${r.done + 1} / ${r.total}`;
    paintCue(r.cur, 0);
    info.textContent = (r.cur.length <= 4 && tab !== "practice" ? describe(r.cur) + " \xB7 " : "") + repLabel(r) + (r.attemptNo > 1 ? ` \xB7 again (${r.attemptNo})` : "");
    if (showKb()) mark(r.cur, 0);
    else clearMarks();
    timer = window.setTimeout(() => r.arm(), delay);
  }
  function stop(silent = false) {
    clearTimeout(timer);
    if (run && !silent) finish("stopped");
    run = null;
  }
  function finish(word = "done") {
    const r = run;
    run = null;
    clearTimeout(timer);
    clearMarks();
    if (!r) return;
    cue.innerHTML = "";
    progress.textContent = word;
    const timed = store().attempts.filter((a) => a.sid === r.sid && a.ivs && a.rep !== 1).length;
    info.textContent = `${timed} timed attempts, ${r.misses} wrong key${r.misses === 1 ? "" : "s"}.` + (r.cfg.until ? ` Target reached on ${r.passed}, not reached on ${r.missed}.` : "") + " See stats.";
  }
  function onResult(res) {
    const r = run;
    if (res.type === "step") {
      paintCue(r.cur, res.step);
      if (showKb()) mark(r.cur, res.step);
      return;
    }
    if (res.type === "ignored") return;
    const a = res.attempt, text = toText(L, a.keys), label = a.rep ? `try ${a.rep}` : "";
    const tg = res.type === "complete" ? res.target : r.target;
    const exp = tg && a.mode === "practice" && r.cfg.until ? tg.steps.map((v2) => v2 * r.cfg.until.tol) : null;
    const ref = a.mode !== "practice" ? null : exp ?? model().predict(a.keys).steps;
    if (res.type === "wrong") {
      const w = a.wrong, typed = w.pos ? ch(w.pos) : w.key;
      if (ref) addPracticeTry(a.keys, { text, label, ivs: [], ref, wrong: { step: w.step - 1, typed } });
      else addTry({ text, label, ivs: [], exp, wrong: `key ${w.step}: typed ${esc2(typed)} for ${esc2(ch(res.want))}` });
      paintCue(a.keys, w.step - 1, true);
      info.textContent = `typed ${typed} instead of ${ch(res.want)}: same again`;
      if (showKb()) {
        mark(a.keys, w.step - 1);
        if (w.pos && keyEl(w.pos)) {
          keyEl(w.pos).classList.remove("dim");
          keyEl(w.pos).classList.add("bad");
        }
        keyEl(res.want).classList.add("want");
      }
      timer = window.setTimeout(() => show(0), 900);
      return;
    }
    const v = res.verdict, vclass = v === "reached" ? "pass" : "fail";
    if (a.mode === "pairs" || a.mode === "seq") lastItem[a.mode] = a.keys;
    else if (ptally && v === "reached") ptally.reached.push(a.rep);
    else if (ptally && v === "not reached") ptally.missed++;
    setTimeout(() => paintLive(true));
    if (ref) addPracticeTry(a.keys, { text, label, ivs: a.ivs, ref, pass: v === "reached", verdict: v ? res.requeued ? v + ", comes back at the end" : v : void 0 });
    else addTry({
      text,
      label,
      ivs: a.ivs,
      exp,
      verdict: v ? res.requeued ? v + ", comes back at the end" : v : void 0,
      vclass,
      goal: r.cfg.until && tg ? ` (target ${Math.round(tg.total * r.cfg.until.tol)} ms)` : ""
    });
    paintCue(a.keys, a.keys.length);
    info.textContent = a.ivs.map((x) => Math.round(x)).join(" + ") + ` = ${Math.round(a.ivs.reduce((x, y) => x + y, 0))} ms` + (v ? ` \xB7 ${v}` : "");
    timer = window.setTimeout(() => show(0), 260);
  }
  var echo = [];
  var echoOn = () => isDrillTab() || tab === "setup";
  var echoBox = () => tab === "setup" ? $("ucue") : cue;
  var echoKeyEl = (pos) => (tab === "setup" ? $("ukb") : kb).querySelector(`.k[data-id="${CSS.escape(pos)}"]`);
  function clearEcho() {
    echo = [];
    cue.innerHTML = "";
    $("ucue").innerHTML = "";
  }
  function echoKey(e) {
    const ep = S.input === "emulate" ? CODE_POS[e.code] : void 0;
    let pos = null, c;
    if (ep) {
      pos = ep;
      c = L.chr[ep];
    } else if ([...e.key].length === 1) {
      c = e.key === " " ? " " : e.key.toLowerCase();
      pos = c !== " " && S.input !== "emulate" ? L.pos[c] ?? null : null;
    } else return false;
    const el = pos && (tab === "setup" || showKb()) ? echoKeyEl(pos) : null;
    if (el) {
      el.classList.add("press");
      lit.set(e.code, pos);
    }
    if (c !== void 0) {
      echo.push({ c, ok: c === " " || pos != null });
      paintEcho();
    }
    return true;
  }
  function paintEcho() {
    if (echo.length > 200) echo = echo.slice(-200);
    const html = () => `<span class="echo">${echo.map((x) => x.c === " " ? `<span class="sp">\u2423</span>` : `<span${x.ok ? "" : ' class="bad"'}>${esc2(x.c)}</span>`).join("")}</span>`;
    const box = echoBox();
    box.classList.remove("miss");
    box.innerHTML = html();
    const room = box.clientWidth - 28;
    while (echo.length > 1 && box.firstElementChild.scrollWidth > room) {
      echo.shift();
      box.innerHTML = html();
    }
  }
  var unlight = (code) => {
    const p = lit.get(code);
    if (p) {
      lit.delete(code);
      if (![...lit.values()].includes(p)) document.querySelectorAll(`.k.press[data-id="${CSS.escape(p)}"]`).forEach((e) => e.classList.remove("press"));
    }
  };
  addEventListener("keydown", (e) => {
    const t = e.target;
    if (t.closest?.("input, textarea, select")) return;
    if (e.key === "Escape") {
      if (run) {
        e.preventDefault();
        stop();
      } else if (echoOn()) clearEcho();
      return;
    }
    if (!run) {
      if (e.key === "Backspace" && echoOn()) {
        e.preventDefault();
        echo.pop();
        if (echo.length) paintEcho();
        else echoBox().innerHTML = "";
        return;
      }
      if (e.key === "Enter" && isDrillTab() && !t.closest?.("button, a")) {
        e.preventDefault();
        start();
        return;
      }
      if (e.key === " " && t.matches?.(".k[role=button]")) return;
      if (echoOn() && !e.ctrlKey && !e.metaKey && !e.altKey && !e.repeat && e.key !== "Enter" && echoKey(e)) e.preventDefault();
      return;
    }
    countPress(e);
    if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
    const ep = S.input === "emulate" ? CODE_POS[e.code] : void 0;
    if (ep) {
      e.preventDefault();
      const c = L.chr[ep];
      onResult(run.press(c ? ep : null, c ?? e.code, e.timeStamp, e.code));
    } else {
      if ([...e.key].length !== 1) return;
      e.preventDefault();
      if (e.key === " ") return;
      const c = e.key.toLowerCase();
      onResult(run.press(S.input === "emulate" ? null : L.pos[c] ?? null, c, e.timeStamp, e.code));
    }
    flush();
  });
  addEventListener("keyup", (e) => {
    unlight(e.code);
    if (run) {
      run.release(e.code, e.timeStamp);
      flush();
    }
  });
  var dataState = "loading";
  var dataError = "";
  var savedRecs = /* @__PURE__ */ new WeakSet();
  function flush() {
    for (const st of stores.values()) for (const r of [...st.attempts, ...st.holds])
      if (r.at == null) {
        if ("keys" in r) r.lay = LAY;
        r.t = Math.round(r.t * 10) / 10;
        r.at = Math.round(performance.timeOrigin + r.t);
        r.day = dayOf(r.at);
      }
    if (dataState !== "ok") return;
    for (const [k, st] of stores) {
      const as = st.attempts.filter((a) => !savedRecs.has(a)), hs = st.holds.filter((h) => !savedRecs.has(h));
      if (!as.length && !hs.length) continue;
      for (const r of [...as, ...hs]) savedRecs.add(r);
      append(k, as, hs, st.nextSid).catch((e) => {
        dataState = "off";
        dataError = String(e?.message ?? e);
        paintUsage();
      });
    }
  }
  async function loadData() {
    try {
      const saved = await loadAll();
      for (const [k, s] of saved) {
        for (const r of [...s.attempts, ...s.holds]) savedRecs.add(r);
        const cur = stores.get(k);
        if (cur) {
          s.attempts.push(...cur.attempts);
          s.holds.push(...cur.holds);
          s.nextSid = Math.max(s.nextSid, cur.nextSid);
        }
        stores.set(k, s);
      }
      dataState = "ok";
    } catch (e) {
      dataState = "off";
      dataError = String(e?.message ?? e);
    }
    flush();
    paintUsage();
    paintLive();
    if (tab === "stats") paintStats();
  }
  function paintUsage() {
    const el = $("d-usage");
    if (dataState === "loading") {
      el.textContent = "Loading saved data\u2026";
      return;
    }
    if (dataState === "off") {
      el.textContent = `Saving doesn't work here${dataError ? ` (${dataError})` : ""}. Open the page from a web server (http://\u2026) rather than as a file.`;
      return;
    }
    const doc = exportDoc(stores), bytes = byteSize(doc), all2 = [...stores.values()];
    const n = all2.reduce((x, s) => x + s.attempts.length, 0);
    const days = new Set(all2.flatMap((s) => [...s.attempts, ...s.holds].map((r) => r.day)).filter(Boolean));
    el.innerHTML = !n ? "Nothing saved yet." : `Saved: <b>${fmtBytes(bytes)}</b> \xB7 ${n.toLocaleString("en")} attempts on ${days.size} day${days.size === 1 ? "" : "s"}` + (days.size ? ` \xB7 about ${fmtBytes(Math.round(bytes / days.size))} a day` : "") + `<span id="d-quota"></span>`;
    navigator.storage?.estimate?.().then((q) => {
      const s = document.getElementById("d-quota");
      if (s && q.quota) s.textContent = ` \xB7 the browser allows up to ${fmtBytes(q.quota)} for this site`;
    }).catch(() => {
    });
  }
  var dmsg = (t) => $("d-msg").textContent = t;
  $("d-export").onclick = () => {
    const url = URL.createObjectURL(new Blob([JSON.stringify(exportDoc(stores))], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `pinkey-swear-${dayOf(Date.now())}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1e3);
    dmsg("Exported all timing data.");
  };
  $("d-import").onclick = () => $("d-file").click();
  $("d-file").onchange = async (e) => {
    const input = e.target, f = input.files?.[0];
    input.value = "";
    if (!f) return;
    try {
      const doc = parseDoc(await f.text());
      let added = 0, skipped = 0;
      for (const [k, s] of Object.entries(doc.stores)) {
        const into = stores.get(k) ?? stores.set(k, newStore()).get(k);
        const r = mergeStore(into, s);
        added += r.attempts.length;
        skipped += r.skipped;
        for (const x of [...r.attempts, ...r.holds]) savedRecs.add(x);
        if (dataState === "ok" && (r.attempts.length || r.holds.length)) await append(k, r.attempts, r.holds, into.nextSid);
      }
      dmsg(`Imported ${added.toLocaleString("en")} attempts` + (skipped ? ` (${skipped.toLocaleString("en")} were already here)` : "") + ".");
    } catch (err) {
      dmsg(err?.message ?? String(err));
    }
    paintUsage();
  };
  var pending = null;
  function ask(text, yes, act) {
    $("d-ask").textContent = text;
    $("d-yes").textContent = yes;
    pending = act;
    $("d-confirm").hidden = false;
  }
  $("d-no").onclick = () => {
    $("d-confirm").hidden = true;
    pending = null;
  };
  $("d-yes").onclick = () => {
    $("d-confirm").hidden = true;
    const f = pending;
    pending = null;
    f?.();
  };
  $("d-clear").onclick = () => ask("Delete all saved timing data, for every board and finger map? This can't be undone: export first if you want a copy.", "Delete timing data", async () => {
    if (run) stop();
    try {
      if (dataState === "ok") await clearData();
      stores.clear();
      clearLogs();
      lastItem.pairs = lastItem.seq = null;
      psid = 0;
      ptally = null;
      paintTries();
      paintLive();
      dmsg("Timing data deleted.");
    } catch (e) {
      dmsg(`Couldn't delete: ${e?.message ?? e}`);
    }
    paintUsage();
  });
  $("d-reset").onclick = () => ask("Put every setting back to its default (layout, finger map, practice options, custom words)? Timing data stays.", "Reset settings", () => {
    settingsReady = false;
    try {
      localStorage.removeItem(SETTINGS);
      localStorage.removeItem(OLD_SETTINGS);
    } catch {
    }
    location.reload();
  });
  var lastItem = { pairs: null, seq: null };
  var psid = 0;
  var ptally = null;
  var pgoal = null;
  var fmtRatio = (e) => `\xD7${e.med.toFixed(2)}` + (e.lo != null ? ` <span class="ci">[${e.lo.toFixed(2)}, ${e.hi.toFixed(2)}]</span>` : "") + ` <span class="ci">n=${e.n}</span>`;
  var fmtLive = (v) => "text" in v ? esc2(v.text) : "diff" in v ? v.diff.d == null ? `<span class="ci">no data</span>` : fmtDiff(v.diff) : v.ratio && v.est.med != null ? fmtRatio(v.est) : fmtEst(v.est, v.unit ?? " ms");
  function paintLive(flash = false) {
    const el = $("live");
    if (!isDrillTab() || !B) return;
    const old = new Map([...el.querySelectorAll("[data-k]")].map((e) => [e.dataset.k, e.querySelector(".lval").innerHTML]));
    const m = model(), name = (ids) => ids.map(ch).join("");
    const groups = tab === "pairs" ? calibrateLive(m, pairSet(B, val("p-set")), lastItem.pairs, name) : tab === "seq" ? seqLive(m, lastItem.seq, name) : practiceLive(m, new Model({ ...store(), attempts: store().attempts.filter((a) => a.sid !== psid) }, m.c), psid ? store().attempts.filter((a) => a.sid === psid) : [], ptally, pgoal, name);
    const label = (r) => r.pick && r.pick.some((id) => /\p{L}/u.test(ch(id))) ? `<button class="chip lpick" data-ids="${esc2(r.pick.join(" "))}" title="add its letters to the letter filter">${esc2(r.label)}</button>` : esc2(r.label);
    el.innerHTML = `<p class="muted">Medians with a 95% interval. A number flashes when the last try changed it.` + (tab === "practice" ? " Click a slow pair to practise words with its letters." : "") + `</p>` + groups.map((g) => `<h4>${esc2(g.title)}</h4><dl>` + g.rows.map((r) => `<div data-k="${esc2(tab + "|" + r.k)}"><dt>${label(r)}${r.note ? `<small>${esc2(r.note)}</small>` : ""}</dt><dd class="lval">${fmtLive(r.val)}</dd></div>`).join("") + `</dl>`).join("");
    if (flash) for (const e of el.querySelectorAll("[data-k]")) {
      const was = old.get(e.dataset.k);
      if (was != null && was !== e.querySelector(".lval").innerHTML) e.classList.add("flash");
    }
  }
  $("live").onclick = (e) => {
    const b = e.target.closest("button.lpick");
    if (!b) return;
    for (const id of b.dataset.ids.split(" ")) {
      const c = ch(id);
      if (/\p{L}/u.test(c)) S.letters.add(c);
    }
    $("w-useletters").checked = true;
    b.blur();
    paintLetters();
    paintPools();
    saveSettings();
  };
  for (const k of ["opts", "live"]) {
    const d = $("f-" + k);
    d.open = !S.fold[k];
    d.addEventListener("toggle", () => {
      S.fold[k] = !d.open;
      saveSettings();
      if (d.open && k === "live") paintLive();
    });
  }
  var r0 = (x) => x == null ? "\u2013" : String(Math.round(x)).replace("-", "\u2212");
  var fmtEst = (e, unit = " ms") => e.med == null ? `<span class="ci">no data</span>` : `${r0(e.med)}${unit}` + (e.lo != null ? ` <span class="ci">[${r0(e.lo)}, ${r0(e.hi)}]</span>` : "") + ` <span class="ci">n=${e.n}</span>`;
  var fmtDiff = (d) => d.d == null ? "\u2013" : d.lo == null ? `${d.d > 0 ? "+" : ""}${r0(d.d)} <span class="noise">too few</span>` : d.noise ? `${d.d > 0 ? "+" : ""}${r0(d.d)} <span class="noise">within noise</span>` : `<b>${d.d > 0 ? "+" : ""}${r0(d.d)}</b> <span class="ci">[${r0(d.lo)}, ${r0(d.hi)}]</span>`;
  var pname = (a, b) => `${esc2(ch(a))}${esc2(ch(b))} <span class="ci">${esc2(a)}${esc2(b)}</span>`;
  var heat = { sel: "", dir: "from", mode: "time" };
  var handWord = (id) => FM[id][0] === "L" ? "left" : "right";
  var kindLabel = (m, a, b) => {
    const k = m.kind(a, b);
    return k === "hand switch" ? k : `${k} (${handWord(a)})`;
  };
  function paintHeat(m) {
    const host = document.getElementById("hkb");
    if (!host) return;
    if (!B.use.includes(heat.sel)) heat.sel = B.home.find((id) => B.use.includes(id) && FM[id] === "L2") ?? B.use[0];
    const cells = new Map(heatCells(m, B.use, heat.sel, heat.dir).map((c) => [c.id, c]));
    const measured = [];
    for (const a of B.use) for (const b of B.use) if (m.pairObs(a, b).length) measured.push(m.pairEst(a, b));
    const edges = timeEdges(measured), details = /* @__PURE__ */ new Map();
    const detail = (c) => details.get(c.id) ?? details.set(c.id, m.pairDetail(c.a, c.b)).get(c.id);
    const showDetail = (id) => {
      const c = id ? cells.get(id) : void 0;
      if (!c) {
        $("hdet").innerHTML = `Pairs ${heat.dir} <b>${esc2(ch(heat.sel))}</b> (${handWord(heat.sel)} ${FINGER_NAME[FM[heat.sel][1]]}).<br>Point at a key for its numbers; click a key to pick it.`;
        return;
      }
      const d = detail(c);
      $("hdet").innerHTML = `<b>${pname(c.a, c.b)}</b> \xB7 ${kindLabel(m, c.a, c.b)} \xB7 estimate <b>${Math.round(d.est)} ms</b> from ${d.n} measurement${d.n === 1 ? "" : "s"} (its kind: ${Math.round(d.prior)} ms)<br>drill ${fmtEst(d.drill)} \xB7 in context ${fmtEst(d.ctx)} \xB7 against its kind ${fmtDiff(d.vsKind)}`;
    };
    drawKeys(host, null, (p, el) => {
      const c = cells.get(p.id), ch0 = L.chr[p.id];
      el.innerHTML = `<b>${esc2(ch0 ?? L.label[p.id] ?? "")}</b><small></small>`;
      if (p.id === heat.sel) {
        el.className = "k hsel";
        el.querySelector("small").textContent = heat.dir === "from" ? "from" : "to";
        return;
      }
      if (!c) {
        el.className = "k off";
        return;
      }
      el.tabIndex = 0;
      el.onfocus = () => showDetail(p.id);
      el.setAttribute("role", "button");
      el.setAttribute("aria-label", `${ch0}: pick this key`);
      if (!c.n) {
        el.className = "k hnone";
        el.querySelector("small").textContent = "\u2013";
        return;
      }
      let cls, txt;
      if (heat.mode === "time") {
        cls = "h-s" + timeBin(c.est, edges);
        txt = String(Math.round(c.est));
      } else {
        const d = detail(c).vsKind, k = divBin(d);
        cls = "h-d" + (k < 0 ? "m" + -k : "p" + k);
        txt = d.d == null ? "\u2013" : (d.d > 0 ? "+" : "") + Math.round(d.d);
      }
      el.className = "k " + cls + (c.n < 3 ? " hfew" : "");
      el.querySelector("small").textContent = txt;
    });
    host.onpointerover = (e) => {
      const id = e.target.closest(".k")?.dataset.id;
      if (id) showDetail(id);
    };
    host.onpointerleave = () => showDetail(null);
    const pick = (e) => {
      const id = e.target.closest(".k")?.dataset.id;
      if (id && cells.has(id)) {
        heat.sel = id;
        paintHeat(m);
        host.querySelector(`.k[data-id="${CSS.escape(id)}"]`)?.focus();
      }
    };
    host.onclick = pick;
    host.onkeydown = (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        pick(e);
      }
    };
    showDetail(null);
    $("hleg").innerHTML = heat.mode === "time" ? edges.length ? edges.map((v, i) => `<span><i class="sw2 h-s${i}"></i>${i ? `${edges[i - 1]}\u2013${v}` : `under ${v}`}</span>`).join("") + `<span><i class="sw2 h-s6"></i>${edges[5]}+ ms</span>` : "" : [["m3", "50+ ms faster"], ["m2", "25\u201350 faster"], ["m1", "10\u201325 faster"], ["p0", "within 10 ms, or within noise"], ["p1", "10\u201325 slower"], ["p2", "25\u201350 slower"], ["p3", "50+ ms slower"]].map(([k, t]) => `<span><i class="sw2 h-d${k}"></i>${t}</span>`).join("");
    $("hleg").innerHTML += `<span><i class="sw2 hnone"></i>no data</span><span><i class="sw2 ${heat.mode === "time" ? "h-s3" : "h-dp2"} hfew"></i>faded: under 3 measurements</span>`;
  }
  var PT_DAYS = 30;
  var dayLabel = (d) => (/* @__PURE__ */ new Date(d + "T12:00:00")).toLocaleDateString("en", { month: "short", day: "numeric" });
  function practiceTimeHtml() {
    const today = dayOf(Date.now()), ds = lastDays(ptime, today, PT_DAYS), goalMs = S.goal * 6e4;
    const top = Math.max(goalMs * 1.25, ...ds.map((d) => d.ms), 6e4), on = ds.filter((d) => d.ms > 0).length;
    const st = streak(ptime, today, S.goal), week = ds.slice(-7).reduce((a, d) => a + d.ms, 0), month = ds.reduce((a, d) => a + d.ms, 0);
    const sum2 = [
      S.goal ? `<b>${st}</b> day${st === 1 ? "" : "s"} in a row at your goal of ${S.goal} min` + (st && dayTotal(ptime, today) < goalMs ? " (today not reached yet)" : "") : "no daily goal set",
      `last 7 days <b>${fmtHours(week)}</b>`,
      `last ${PT_DAYS} days <b>${fmtHours(month)}</b> on ${on} day${on === 1 ? "" : "s"}`
    ].join(" \xB7 ");
    const bars = ds.map((d) => `<span class="ptd${S.goal && d.ms >= goalMs ? " met" : ""}${d.day === today ? " today" : ""}" data-t="${esc2(dayLabel(d.day) + (d.day === today ? " (today)" : ""))}: ${esc2(fmtMin(d.ms))}${S.goal && d.ms >= goalMs ? ", goal met" : ""}"><i style="height:${(100 * d.ms / top).toFixed(1)}%"></i></span>`).join("");
    const labels = ds.map((d, i) => `<span>${i % 7 === 2 || d.day === today ? esc2(d.day === today ? "today" : dayLabel(d.day)) : ""}</span>`).join("");
    const goalLine = S.goal ? `<div class="ptgoal" style="bottom:${(100 * goalMs / top).toFixed(1)}%"></div>` : "";
    const legend = S.goal ? `<span class="ptkey"><i class="met"></i>goal met</span><span class="ptkey"><i></i>below the goal</span><span class="ptkey"><i class="line"></i>goal, ${S.goal} min</span>` : "";
    return `<h2>practice time</h2><p class="muted">${sum2}. Counted while you type in Calibrate, Sequences, Practice and Free; a pause of 5 seconds or more is a break. Set the goal with the bar at the top right.</p><div class="ptchart" role="img" aria-label="Practice time per day, last ${PT_DAYS} days: ${esc2(ds.filter((d) => d.ms > 0).map((d) => `${dayLabel(d.day)} ${fmtMin(d.ms)}`).join(", ") || "none")}">${goalLine}<div class="ptbars">${bars}</div></div><div class="ptx" aria-hidden="true">${labels}</div><p class="muted ptread">${legend}<span id="pt-read">Point at a day to see its time.</span></p>`;
  }
  $("stats").addEventListener("mouseover", (e) => {
    const b = e.target.closest(".ptd");
    if (b) $("pt-read").textContent = b.dataset.t;
  });
  function paintStats() {
    const st = store(), m = model(), el = $("stats");
    const all2 = st.attempts, wrong = all2.filter((a) => a.wrong).length;
    if (!all2.length) {
      el.innerHTML = practiceTimeHtml() + `<h2>your data</h2><p class="muted">Nothing measured yet with this board and finger map. Start with calibrate.</p>`;
      return;
    }
    const days = [...new Set(all2.map((a) => a.day ?? ""))].sort(), today = all2.filter((a) => (a.day ?? "") === m.today).length;
    let h = practiceTimeHtml() + `<h2>your data</h2><p class="muted">${all2.length} attempts` + (days.length > 1 ? ` on ${days.length} days (${today} today)` : "") + `, ${wrong} wrong key${wrong === 1 ? "" : "s"}.` + (days.length > 1 ? ` Times from other days are corrected for that day's overall speed (see days, at the end), so they count in today's terms.` : "") + ` Numbers are medians with a 95% bootstrap interval in brackets and the count n. A difference marked <span class="noise">within noise</span> has an interval that includes zero: the data can't tell the two apart yet.</p>`;
    h += `<h3>pairs on the keyboard</h3><p class="muted">Pick a key: the other keys show the time of each pair from it (or to it). Each time is an estimate that starts at the time of its kind (one-row move, hand switch\u2026) and moves to the pair's own measurements, from drills and real typing, as they come in.</p><div class="bar"><label>pairs <select id="h-dir"><option value="from">from the picked key</option><option value="to">to the picked key</option></select></label><label>colour <select id="h-mode"><option value="time">time</option><option value="kind">against its kind</option></select></label></div><div id="hkb" class="kbd"><svg class="split" aria-hidden="true"></svg></div><div id="hleg" class="hleg muted"></div><div id="hdet" class="muted" aria-live="polite"></div>`;
    h += `<h3>drills against real typing</h3><p class="muted">Drill = calibration pairs after warm-up, with any layout. In context = the same kind of step inside sequences and on the first try of practice words, with the layout in Setup. `;
    h += m.factorFromData ? `For the same pairs, in-context steps take <b>\xD7${m.factor.toFixed(2)}</b> <span class="ci">[${m.factorEst.lo.toFixed(2)}, ${m.factorEst.hi.toFixed(2)}], ${m.factorEst.n} steps</span> the drill time; practice targets use this factor.` : `Not enough steps measured both ways yet (${m.factorEst.n} of ${FACTOR_MIN}), so targets use a default factor of \xD7${DEFAULT_FACTOR}.`;
    h += `</p><div class="tablewrap"><table><tr><th>kind</th><th>drill</th><th>in context</th><th>context \u2212 drill</th></tr>` + kindRows(m).map((k) => `<tr><td>${k.kind}</td><td>${fmtEst(k.drill)}</td><td>${fmtEst(k.ctx)}</td><td>${fmtDiff(k.diff)}</td></tr>`).join("") + `</table></div>`;
    const fd = factorByDay(m);
    if (fd.length) h += `<h3>learning this layout</h3><p class="muted">Words and sequences typed with the layout in Setup, per day: how much longer a step takes than the same pair in drills. Drills count for every layout, so this falls as the layout becomes familiar.</p><div class="tablewrap"><table><tr><th>day</th><th>in context \xF7 drill</th></tr>` + fd.map((r) => `<tr><td>${esc2(r.day || "unknown")}</td><td>\xD7${r.est.med.toFixed(2)}` + (r.est.lo != null ? ` <span class="ci">[${r.est.lo.toFixed(2)}, ${r.est.hi.toFixed(2)}]</span>` : "") + ` <span class="ci">n=${r.est.n}</span></td></tr>`).join("") + `</table></div>`;
    h += `<h3>fingers</h3><p class="muted">Landing = drill time of pairs that end on this finger. Hold = how long keys stay down (keydown to keyup), from all modes, today only.</p><div class="tablewrap"><table><tr><th>finger</th><th>landing</th><th>hold</th></tr>` + fingerRows(m).map((f) => `<tr><td>${f.f[0] === "L" ? "left" : "right"} ${FINGER_NAME[f.f[1]]}</td><td>${fmtEst(f.land)}</td><td>${fmtEst(f.hold)}</td></tr>`).join("") + `</table></div>`;
    const tk = threeKeyRows(m);
    h += `<h3>three-key context</h3><p class="muted">The second step of a three-key run, by what came before (sequences and first tries of words).</p><div class="tablewrap"><table><tr><th>step</th><th>time</th></tr>` + tk.rows.map((r) => `<tr><td>${r.label}</td><td>${fmtEst(r.est)}</td></tr>`).join("") + tk.contrasts.map((c) => `<tr><td>${c.label}</td><td>${fmtDiff(c.diff)}</td></tr>`).join("") + `</table></div>`;
    const dr = drift(m);
    h += `<h3>drift during today</h3>` + (dr ? `<p class="muted">Each drill time against its pair's median, first third against last third of today's drills. Positive = slower later (fatigue), negative = faster (warming up or learning).</p><table><tr><td>first third</td><td>${fmtEst(dr.first)}</td></tr><tr><td>last third</td><td>${fmtEst(dr.last)}</td></tr><tr><td>last \u2212 first</td><td>${fmtDiff(dr.diff)}</td></tr></table>` : `<p class="muted">Needs at least 30 timed drill pairs.</p>`);
    const rows = pairRows(m);
    h += `<h3>pairs, slowest first</h3><p class="muted">vs kind = this pair against all pairs of the same kind and hand; a bold value is a real difference.</p><div class="tablewrap"><table><tr><th>pair</th><th>kind</th><th>drill</th><th>vs kind</th><th>in context</th><th>misses</th></tr>` + rows.map((r) => `<tr><td>${pname(r.a, r.b)}</td><td>${r.kind}</td><td>${fmtEst(r.est)}</td><td>${fmtDiff(r.vsKind)}</td><td>${fmtEst(r.ctx)}</td><td class="num">${r.misses || ""}</td></tr>`).join("") + `</table></div>`;
    if (days.length > 1) {
      h += `<h3>days</h3><p class="muted">How much slower each day was than the reference day, from the pairs typed on more than one day. This offset is taken out before days are combined; a day with too little in common with the others is left out (its data stays saved).</p><div class="tablewrap"><table><tr><th>day</th><th>attempts</th><th>offset</th><th>shared measurements</th></tr>` + days.map((d) => {
        const o = m.days.get(d), n = all2.filter((a) => (a.day ?? "") === d).length;
        const off = o && !o.used ? `<span class="noise">left out: ${o.shared ? `only ${o.shared} measurement${o.shared === 1 ? "" : "s"}` : "no pairs"} in common with other days (needs ${MIN_SHARED})</span>` : !o || !o.corrected ? `<span class="noise">no pairs in common with other days: counted as it is</span>` : o.ref ? "reference" : `${o.off > 0 ? "+" : ""}${r0(o.off)} ms` + (o.ci.lo != null ? ` <span class="ci">[${r0(o.ci.lo)}, ${r0(o.ci.hi)}]</span>` + (o.ci.lo <= 0 && o.ci.hi >= 0 ? ` <span class="noise">within noise</span>` : "") : ` <span class="noise">too few</span>`);
        return `<tr><td>${esc2(d || "unknown")}</td><td class="num">${n}</td><td>${off}</td><td class="num">${o?.shared ?? 0}</td></tr>`;
      }).join("") + `</table></div>`;
    }
    el.innerHTML = h;
    const dir = $("h-dir"), mode = $("h-mode");
    dir.value = heat.dir;
    mode.value = heat.mode;
    dir.onchange = () => {
      heat.dir = dir.value;
      paintHeat(m);
    };
    mode.onchange = () => {
      heat.mode = mode.value;
      paintHeat(m);
    };
    paintHeat(m);
  }
  var TAB_HINT = {
    pairs: "Type the two keys shown, several times in a row. The first time is a warm-up; the others measure the move between the keys.",
    seq: "Type short runs of keys that mix both hands. Only the first try of each counts as real typing.",
    practice: "Type real words until you reach the target. Pick letters, or click a slow pair under your numbers, to get words that have them.",
    stats: `What your data shows so far. Numbers in brackets are 95% intervals; "within noise" means the data can't tell yet.`,
    free: "Type the words shown, or anything you like. Nothing is marked wrong or timed: you just see what you pressed.",
    setup: "Set this once: your keyboard, which finger presses which key, and your layout. Type anywhere here to check your keys."
  };
  function showGuide(on) {
    $("guide").hidden = !on;
    if (!on && !S.guided) {
      S.guided = true;
      saveSettings();
    }
  }
  $("guide-close").onclick = () => showGuide(false);
  $("guide-setup").onclick = () => {
    showGuide(false);
    setTab("setup");
  };
  $("guide-show").onclick = () => {
    showGuide(true);
    $("guide").scrollIntoView({ behavior: "smooth" });
  };
  $("emu-note").onclick = (e) => {
    e.preventDefault();
    setTab("setup");
    $("u-layout-h").scrollIntoView({ behavior: "smooth" });
  };
  $("guide").addEventListener("click", (e) => {
    const b = e.target.closest("button.tablink");
    if (b) setTab(b.dataset.go);
  });
  function setTab(t) {
    if (run) stop();
    tab = t;
    document.querySelectorAll("nav button").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.tab === t)));
    $("drill").classList.toggle("on", isDrillTab() || t === "free");
    $("free").hidden = t !== "free";
    $("drill").classList.toggle("freeon", t === "free");
    $("opts-free").classList.toggle("on", t === "free");
    $("opts-words").classList.toggle("on", t === "practice" || t === "free");
    $("stats").classList.toggle("on", t === "stats");
    $("setup").classList.toggle("on", t === "setup");
    for (const m of ["pairs", "seq", "practice"]) $("opts-" + m).classList.toggle("on", m === t);
    clearEcho();
    info.textContent = isDrillTab() ? "press enter or click start \xB7 type to check your keys (esc clears)" : "";
    progress.textContent = "";
    kb.classList.toggle("hide", !showKb());
    clearMarks();
    paintTries();
    if (t === "stats") paintStats();
    paintLive();
    if (t === "setup") {
      paintUsage();
      drawLayoutKeys();
    }
    $("emu-note").hidden = !((isDrillTab() || t === "free") && S.input === "emulate");
    if (t === "free") {
      if (!fwords.length) newWords();
      fed.focus();
    }
    $("tabhint").textContent = TAB_HINT[t];
  }
  document.querySelectorAll("nav button").forEach((b) => b.onclick = () => setTab(b.dataset.tab));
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
    const letters = Object.keys(L.pos).filter((c) => /\p{L}/u.test(c) && B.use.includes(L.pos[c])).sort();
    $("w-letters").innerHTML = letters.map((c) => `<button class="chip${S.letters.has(c) ? " on" : ""}" data-c="${esc2(c)}">${esc2(c)}</button>`).join("");
  }
  $("w-letters").onclick = (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    const c = b.dataset.c;
    S.letters.has(c) ? S.letters.delete(c) : S.letters.add(c);
    b.classList.toggle("on");
    b.blur();
    if (S.letters.size) $("w-useletters").checked = true;
    paintPools();
    saveSettings();
    if (tab === "free") newWords();
  };
  $("w-clear").onclick = () => {
    S.letters.clear();
    $("w-useletters").checked = false;
    paintLetters();
    paintPools();
    saveSettings();
    if (tab === "free") newWords();
  };
  document.addEventListener("change", saveSettings);
  document.addEventListener("input", saveSettings);
  function paintPracticeOpts() {
    const until = val("w-mode") === "until", wpm = val("w-tgt") === "wpm";
    $("w-until").style.display = until ? "contents" : "none";
    $("w-fixed").style.display = until ? "none" : "contents";
    $("w-wpmwrap").style.display = wpm ? "" : "none";
    $("w-tolwrap").style.display = wpm ? "none" : "";
  }
  for (const id of ["w-mode", "w-tgt"]) $(id).onchange = () => {
    paintPracticeOpts();
    paintTries();
  };
  var triesW = 0;
  new ResizeObserver(() => {
    if (tab === "practice" && Math.abs(tries.clientWidth - triesW) > 8) {
      triesW = tries.clientWidth;
      paintTries();
    }
  }).observe(tries);
  $("p-set").addEventListener("change", () => paintLive());
  for (const id of ["p-set", "w-src", "w-vocab", "w-min", "w-useletters"]) $(id).addEventListener("change", paintPools);
  $("w-kb").onchange = () => kb.classList.toggle("hide", !showKb());
  $("p-set").innerHTML = Object.entries(PAIR_SETS).map(([k, v]) => `<option value="${k}">${v}</option>`).join("");
  $("u-board").innerHTML = Object.entries(BOARDS).map(([k, v]) => `<option value="${k}">${v.name}</option>`).join("");
  function paintVocabSelect() {
    const sel2 = $("w-vocab"), cur = sel2.value || "en";
    const n = parseVocab(S.custom).length;
    sel2.innerHTML = Object.entries(BUILTIN).map(([k, v]) => `<option value="${k}">${v.name}</option>`).join("") + `<option value="custom">my own words${n ? ` (${n})` : ""}</option>`;
    sel2.value = [...sel2.options].some((o) => o.value === cur) ? cur : "en";
    paintCustom();
  }
  function paintCustom() {
    $("w-custom").hidden = $("w-vocab").value !== "custom";
  }
  $("w-vocab").addEventListener("change", paintCustom);
  function layoutCheck() {
    const miss = missingLetters(L), n = Object.keys(L.pos).length;
    const unusable = Object.entries(L.pos).filter(([, id]) => !FM[id]).map(([c]) => c);
    const freeLetters = unusable.filter((c) => /[a-z]/.test(c)), freeOther = unusable.filter((c) => !/[a-z]/.test(c));
    const warn = [
      miss.length && `letters without a key: ${miss.join(" ")} (words with them are left out)`,
      freeLetters.length && `letters on keys without a finger: ${freeLetters.join(" ")} (never drilled)`,
      L.dupes.length && `listed twice: ${L.dupes.join(" ")}`,
      L.tooLong.length && `row ${L.tooLong.join(", ")} has too many keys`
    ].filter(Boolean);
    $("u-check").innerHTML = `${n} characters mapped` + (miss.length ? "" : "; all 26 letters placed") + (freeOther.length ? `; on keys this finger map leaves free: ${esc2(freeOther.join(" "))}` : "") + "." + warn.map((w) => ` <span class="warn" role="alert">\u26A0 ${esc2(w)}</span>`).join("");
  }
  var lt = $("u-layout");
  lt.value = S.layout;
  var sel = (id, v, f) => {
    const e = $(id);
    e.value = v;
    e.onchange = () => {
      if (run) stop();
      f(e.value);
      rebuild();
    };
  };
  sel("u-board", S.board, (v) => S.board = v);
  sel("u-input", S.input, (v) => S.input = v);
  var followPreset = (f) => (v) => {
    const p = presetOf(S.layout);
    f();
    if (p) lt.value = S.layout = presetText(p, S);
    paintPreset(v);
  };
  var ps = $("u-preset");
  function paintPreset(_) {
    const p = presetOf(S.layout);
    ps.innerHTML = (p ? "" : `<option value="">custom</option>`) + PRESETS.map((q) => `<option value="${q.id}">${q.name}</option>`).join("");
    ps.value = p?.id ?? "";
  }
  ps.onchange = () => {
    const p = PRESETS.find((q) => q.id === ps.value);
    if (!p) return;
    if (run) stop();
    lt.value = S.layout = presetText(p, S);
    paintPreset();
    rebuild();
  };
  sel("u-left", S.left, followPreset(() => S.left = $("u-left").value));
  sel("u-right", S.right, followPreset(() => S.right = $("u-right").value));
  lt.oninput = () => {
    S.layout = lt.value;
    paintPreset();
    rebuild();
  };
  paintPreset();
  $("u-qlabels").onchange = (e) => {
    S.qlabels = e.target.checked;
    drawKeyboard();
  };
  var vt = $("u-vocab");
  var vcheck = () => {
    const n = parseVocab(S.custom).length;
    $("u-vcheck").textContent = n ? `${n} words.` : "";
  };
  vt.oninput = () => {
    S.custom = vt.value;
    vcheck();
    paintVocabSelect();
    paintPools();
  };
  var FREE_TEXT = "pinkeyswear.free";
  var fed = $("fed");
  var ftime = $("ftime");
  var fwords = [];
  var felapsed = 0;
  var flast = 0;
  try {
    fed.value = localStorage.getItem(FREE_TEXT) ?? "";
  } catch {
  }
  function newWords() {
    const pool = practicePool(vocabNow());
    fwords = pool.length ? draw(pool, +val("f-n"), Math.random) : [];
    $("fwords").innerHTML = fwords.length ? fwords.map((w) => `<span>${esc2(w)}</span>`).join(" ") : `<span class="muted">No words match these settings (check the layout or the letter filter).</span>`;
    felapsed = 0;
    ftime.style.width = "0";
  }
  function freeChar(e) {
    if (S.input !== "emulate" || e.ctrlKey || e.metaKey || e.altKey) return null;
    const ep = CODE_POS[e.code];
    if (!ep) return null;
    const c = L.chr[ep] ?? "";
    return e.shiftKey ? c.toUpperCase() : c;
  }
  function insertText(c) {
    if (!document.execCommand("insertText", false, c)) {
      fed.setRangeText(c, fed.selectionStart, fed.selectionEnd, "end");
      fed.dispatchEvent(new Event("input"));
    }
  }
  fed.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      fed.blur();
      return;
    }
    countPress(e);
    if (e.key === "Tab" && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) {
      e.preventDefault();
      newWords();
      return;
    }
    const ep = S.input === "emulate" ? CODE_POS[e.code] : [...e.key].length === 1 ? L.pos[e.key.toLowerCase()] : void 0;
    if (ep && !e.ctrlKey && !e.metaKey && !e.altKey) {
      kb.querySelector(`.k[data-id="${CSS.escape(ep)}"]`)?.classList.add("press");
      lit.set(e.code, ep);
    }
    const c = freeChar(e);
    if (c != null) {
      e.preventDefault();
      if (c) insertText(c);
    }
  });
  var fsave = 0;
  fed.addEventListener("input", () => {
    clearTimeout(fsave);
    fsave = window.setTimeout(() => {
      try {
        localStorage.setItem(FREE_TEXT, fed.value);
      } catch {
      }
    }, 300);
  });
  $("fnext").onclick = () => {
    newWords();
    fed.focus();
  };
  $("fclear").onclick = () => {
    fed.focus();
    fed.select();
    if (fed.value) insertText("");
    if (fed.value) {
      fed.value = "";
      fed.dispatchEvent(new Event("input"));
    }
  };
  for (const id of ["f-n", "w-src", "w-vocab", "w-min", "w-useletters"]) $(id).addEventListener("change", () => {
    if (tab === "free") newWords();
  });
  $("f-every").addEventListener("change", () => {
    felapsed = 0;
    ftime.style.width = "0";
  });
  setInterval(() => {
    const now = performance.now(), dt = now - flast;
    flast = now;
    const every = +val("f-every") * 1e3;
    if (tab !== "free" || !every || document.activeElement !== fed || document.hidden) return;
    felapsed += Math.min(dt, 500);
    if (felapsed >= every) newWords();
    else ftime.style.width = `${100 * felapsed / every}%`;
  }, 100);
  var TIME_KEY = "pinkeyswear.time";
  var TAB_NAME = { pairs: "Calibrate", seq: "Sequences", practice: "Practice", free: "Free" };
  var MOD_KEYS = /* @__PURE__ */ new Set(["Shift", "Control", "Alt", "Meta", "CapsLock", "AltGraph"]);
  var readTime = () => {
    try {
      return JSON.parse(localStorage.getItem(TIME_KEY) ?? "{}") ?? {};
    } catch {
      return {};
    }
  };
  var ptime = readTime();
  var unsaved = {};
  var pclock = new PressClock();
  var tsave = 0;
  function saveTime() {
    clearTimeout(tsave);
    if (!Object.keys(unsaved).length) return;
    const all2 = readTime();
    for (const [d, tabs] of Object.entries(unsaved)) for (const [t, ms] of Object.entries(tabs)) addTime(all2, d, t, ms);
    prune(all2, dayOf(Date.now()));
    try {
      localStorage.setItem(TIME_KEY, JSON.stringify(all2));
      ptime = all2;
      unsaved = {};
    } catch {
    }
  }
  function countPress(e) {
    if (MOD_KEYS.has(e.key)) return;
    const ms = pclock.press(e.timeStamp);
    if (!ms) return;
    const today = dayOf(Date.now());
    addTime(ptime, today, tab, ms);
    addTime(unsaved, today, tab, ms);
    paintGoal();
    clearTimeout(tsave);
    tsave = window.setTimeout(saveTime, 1e3);
  }
  addEventListener("pagehide", saveTime);
  function paintGoal() {
    const today = dayOf(Date.now()), ms = dayTotal(ptime, today), met = !!S.goal && ms >= S.goal * 6e4;
    $("gtxt").textContent = goalText(ms, S.goal);
    $("gfill").style.width = `${100 * goalShare(ms, S.goal)}%`;
    $("goal").classList.toggle("met", met);
    $("goal").classList.toggle("nogoal", !S.goal);
    if (!$("goal-pop").hidden) {
      const by = Object.entries(ptime[today] ?? {}).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
      $("g-tabs").textContent = by.length ? "Today: " + by.map(([t, v]) => `${TAB_NAME[t] ?? t} ${fmtMin(v)}`).join(" \xB7 ") : "Nothing typed today yet.";
    }
  }
  var gsel = $("g-goal");
  gsel.value = String(S.goal);
  gsel.onchange = () => {
    S.goal = +gsel.value;
    saveSettings();
    paintGoal();
  };
  function showGoalPop(on) {
    $("goal-pop").hidden = !on;
    $("goal").setAttribute("aria-expanded", String(on));
    paintGoal();
  }
  $("goal").onclick = () => {
    showGoalPop($("goal-pop").hidden);
    $("goal").blur();
  };
  document.addEventListener("click", (e) => {
    if (!$("goal-pop").hidden && !e.target.closest(".goalwrap")) showGoalPop(false);
  });
  setInterval(paintGoal, 6e4);
  function clockRes() {
    let best = Infinity, last = performance.now();
    for (let i = 0; i < 2e4; i++) {
      const t = performance.now();
      if (t !== last) {
        best = Math.min(best, t - last);
        last = t;
      }
    }
    const r = best < 0.01 ? best.toFixed(3) : best.toFixed(2);
    $("clock").textContent = `timer ${r} ms${self.crossOriginIsolated ? " \xB7 isolated" : ""}`;
  }
  vt.value = S.custom;
  $("u-qlabels").checked = S.qlabels;
  vcheck();
  paintVocabSelect();
  restoreControls();
  paintCustom();
  paintPracticeOpts();
  settingsReady = true;
  rebuild();
  setTab("pairs");
  showGuide(!S.guided);
  clockRes();
  paintGoal();
  loadData();
  window.__pks = { store, model, get run() {
    return run;
  }, S, get words() {
    return fwords;
  }, get time() {
    return ptime;
  } };
})();
