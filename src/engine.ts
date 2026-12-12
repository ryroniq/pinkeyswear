// The drill engine: a plain state machine fed with (position, time) presses, so tests can drive it with exact times.
// Times are KeyboardEvent.timeStamp values (ms, same clock as performance.now()).

export type Mode = "pairs" | "seq" | "practice";
export const MAX_STEP = 2000; // a step slower than this is logged but not counted

export interface Attempt {
  t: number;            // performance-clock time of the last press (restarts at every page load)
  at?: number;          // the same moment as epoch ms, set when it is saved
  day?: string;         // local date of `at`, "YYYY-MM-DD": the session, for the day correction
  lay?: string;         // layout tag (layoutId) when it was typed; none on data from before layouts were tagged
  sid: number;          // run id
  mode: Mode;
  keys: string[];       // positions
  rep: number;          // 1 = warm-up when the item repeats; 0 = not repeated
  ivs: number[] | null; // step times; null on a wrong press
  wrong: { step: number; pos: string | null; key: string } | null;
  target?: number;      // predicted total for practice-until-target
}
export interface Hold { pos: string; ms: number; t: number; at?: number; day?: string }
export interface Store { attempts: Attempt[]; holds: Hold[]; nextSid: number }
export const newStore = (): Store => ({ attempts: [], holds: [], nextSid: 1 });

export interface Target { total: number; steps: number[]; label: string }
export interface RunConfig {
  mode: Mode;
  reps: number;                          // times in a row (until-target: the cap)
  until?: { target: (keys: string[]) => Target; tol: number };
}

export type Verdict = "warm-up" | "reached" | "not yet" | "not reached" | "too slow" | null;
export type PressResult =
  | { type: "ignored" }
  | { type: "step"; step: number }
  | { type: "wrong"; attempt: Attempt; want: string }
  | { type: "complete"; attempt: Attempt; verdict: Verdict; requeued: boolean; target: Target | null };  // target: this attempt's, not the next item's

export class Run {
  readonly sid: number;
  queue: string[][];
  cur: string[] | null = null;
  rep = 0; attemptNo = 1; step = 0; armed = false; finished = false;
  done = 0; total: number;
  target: Target | null = null;
  passed = 0; missed = 0; misses = 0;
  private times: number[] = [];
  private retried = new Set<string>();
  private down = new Map<string, { pos: string; t: number }>();
  private retry = false;

  constructor(items: string[][], readonly cfg: RunConfig, readonly store: Store) {
    this.sid = store.nextSid++;
    this.queue = items.map(i => [...i]);
    this.total = items.length;
    this.advance();
  }

  get repeated() { return this.cfg.reps > 1 || !!this.cfg.until; }
  get warmup() { return this.repeated && this.rep === 1; }

  /** Moves to the next item or repetition. The UI calls arm() when the cue is shown. */
  private advance() {
    this.armed = false; this.step = 0; this.times = [];
    if (this.retry) { this.retry = false; this.attemptNo++; return; }
    this.attemptNo = 1;
    if (this.cur && this.repeated && this.rep < this.cfg.reps) { this.rep++; return; }
    if (this.cur) this.done++;
    this.cur = this.queue.shift() ?? null;
    if (!this.cur) { this.finished = true; return; }
    this.rep = this.repeated ? 1 : 0;
    this.target = this.cfg.until ? this.cfg.until.target(this.cur) : null;
  }

  arm() { if (!this.finished) this.armed = true; }

  press(pos: string | null, key: string, t: number, code = key): PressResult {
    if (!this.armed || !this.cur) return { type: "ignored" };
    const want = this.cur[this.step];
    if (pos !== want) {
      const attempt: Attempt = { t, sid: this.sid, mode: this.cfg.mode, keys: this.cur, rep: this.rep, ivs: null, wrong: { step: this.step + 1, pos, key } };
      this.store.attempts.push(attempt);
      this.misses++; this.retry = true; this.advance();
      return { type: "wrong", attempt, want };
    }
    this.times.push(t);
    this.down.set(code, { pos, t });
    if (this.step < this.cur.length - 1) { this.step++; return { type: "step", step: this.step }; }

    const ivs = this.times.slice(1).map((x, i) => Math.round((x - this.times[i]) * 10) / 10);
    const sum = ivs.reduce((a, b) => a + b, 0), kept = ivs.every(v => v < MAX_STEP);
    const attempt: Attempt = { t, sid: this.sid, mode: this.cfg.mode, keys: this.cur, rep: this.rep, ivs, wrong: null, ...(this.target ? { target: Math.round(this.target.total) } : {}) };
    this.store.attempts.push(attempt);
    let verdict: Verdict = !kept ? "too slow" : this.warmup ? "warm-up" : null, requeued = false;
    if (this.cfg.until && this.target) {
      const hit = this.rep >= 2 && kept && sum <= this.target.total * this.cfg.until.tol;
      if (hit) { verdict = "reached"; this.passed++; this.rep = this.cfg.reps; }   // ends this item
      else if (this.rep >= this.cfg.reps) {
        verdict = "not reached"; this.missed++;
        const k = this.cur.join(" ");
        if (!this.retried.has(k)) { this.retried.add(k); this.queue.push(this.cur); this.total++; requeued = true; }
      } else if (verdict == null) verdict = "not yet";
    }
    const target = this.target;
    this.advance();
    return { type: "complete", attempt, verdict, requeued, target };
  }

  release(code: string, t: number) {
    const d = this.down.get(code);
    if (!d) return;
    this.down.delete(code);
    const ms = t - d.t;
    if (ms > 0 && ms < MAX_STEP) this.store.holds.push({ pos: d.pos, ms: Math.round(ms * 10) / 10, t });
  }
}
