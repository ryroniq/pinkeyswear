// Practice time toward a daily goal, counted from key presses: each press adds the time since the previous one,
// unless that gap is a break (IDLE_MS or more), which adds nothing. Nothing counts without typing, so time away
// from the keyboard, with the page open or not, is left out. Pure; main.ts feeds the presses and keeps the record.

export const IDLE_MS = 5000;
export const KEEP_DAYS = 90;
export const DEFAULT_GOAL = 15;   // minutes; 0 = no goal
/** day (YYYY-MM-DD, local) -> tab -> ms */
export type DayTime = Record<string, Record<string, number>>;

export class PressClock {
  last: number | null = null;
  /** The ms a press at time `t` adds (same clock for every press, e.g. KeyboardEvent.timeStamp). */
  press(t: number): number {
    const d = this.last == null ? 0 : t - this.last;
    this.last = t;
    return d > 0 && d < IDLE_MS ? d : 0;
  }
}

export function addTime(dt: DayTime, day: string, tab: string, ms: number) {
  if (ms <= 0) return;
  const d = dt[day] ??= {};
  d[tab] = (d[tab] ?? 0) + ms;
}

/** Drops days more than `keep` days before `today`. */
export function prune(dt: DayTime, today: string, keep = KEEP_DAYS) {
  const cut = shift(today, -keep);
  for (const d of Object.keys(dt)) if (d < cut) delete dt[d];
}

export const dayTotal = (dt: DayTime, day: string) => Object.values(dt[day] ?? {}).reduce((a, b) => a + b, 0);

/** Whole minutes, rounded down; under a minute says so. */
export const fmtMin = (ms: number) => ms < 60000 ? (ms > 0 ? "under 1 min" : "0 min") : `${Math.floor(ms / 60000)} min`;

/** The line beside the bar: "8 of 15 min today", "✓ 17 min today" once the goal is reached, "8 min today" with no goal. */
export function goalText(ms: number, goal: number): string {
  const m = Math.floor(ms / 60000);
  if (!goal) return `${m} min today`;
  return m >= goal ? `✓ ${m} min today` : `${m} of ${goal} min today`;
}

/** Share of the goal reached, 0–1 (0 with no goal). */
export const goalShare = (ms: number, goal: number) => goal ? Math.min(1, ms / (goal * 60000)) : 0;

const shift = (day: string, n: number) => {
  const t = new Date(day + "T12:00:00"); t.setDate(t.getDate() + n);
  const p = (x: number) => String(x).padStart(2, "0");
  return `${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())}`;
};

/** The last `n` days up to `today`, oldest first, with their totals (days without practice are 0). */
export const lastDays = (dt: DayTime, today: string, n: number) =>
  Array.from({ length: n }, (_, i) => { const day = shift(today, i - n + 1); return { day, ms: dayTotal(dt, day) }; });

/** Days in a row that met the goal, up to today; today counts once it is met, and doesn't break the streak before. */
export function streak(dt: DayTime, today: string, goal: number): number {
  if (!goal) return 0;
  const met = (d: string) => dayTotal(dt, d) >= goal * 60000;
  let d = met(today) ? today : shift(today, -1), n = 0;
  while (met(d)) { n++; d = shift(d, -1); }
  return n;
}

/** Longer totals: "12 min", "1 h 5 min", rounded down to the minute. */
export const fmtHours = (ms: number) => { const m = Math.floor(ms / 60000); return m < 60 ? fmtMin(ms) : `${Math.floor(m / 60)} h ${m % 60} min`; };
