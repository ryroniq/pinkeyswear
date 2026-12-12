// Saved data: the export/import file format and merging. Pure; db.ts does the browser storage.
// Format 1: { app: "pinkeyswear", format: 1, exported, stores: { "board|left|right": { attempts, holds, nextSid } } }
// Timing data only: settings are a few choices, quickly set again, and a file shouldn't overwrite them.
import { Attempt, Hold, Store } from "./engine.ts";

export const FORMAT = 1;
// files exported while the app was called Key Reach say "keyreach"; they are read the same way
const APPS = ["pinkeyswear", "keyreach"];
export interface Doc { app: string; format: number; exported: string; stores: Record<string, Store> }

export function exportDoc(stores: Map<string, Store>, now = new Date()): Doc {
  const out: Record<string, Store> = {};
  for (const [k, s] of stores) if (s.attempts.length || s.holds.length) out[k] = s;
  return { app: "pinkeyswear", format: FORMAT, exported: now.toISOString(), stores: out };
}

/** Reads an export file. Throws an Error with a plain message when it isn't one this version can read. */
export function parseDoc(text: string): Doc {
  let d: any;
  try { d = JSON.parse(text); } catch { throw new Error("This file isn't a PinKey Swear export (not JSON)."); }
  if (!d || !APPS.includes(d.app) || typeof d.format !== "number" || typeof d.stores !== "object") throw new Error("This file isn't a PinKey Swear export.");
  if (d.format > FORMAT) throw new Error(`This file comes from a newer version (format ${d.format}); this page reads format ${FORMAT}.`);
  for (const [k, s] of Object.entries<any>(d.stores)) {
    if (!/^[^|]+\|[^|]+\|[^|]+$/.test(k) || !Array.isArray(s?.attempts) || !Array.isArray(s?.holds)) throw new Error("This export is damaged (a data set is incomplete).");
    for (const a of s.attempts) if (typeof a?.t !== "number" || typeof a?.sid !== "number" || !Array.isArray(a?.keys) || typeof a?.mode !== "string")
      throw new Error("This export is damaged (an attempt is incomplete).");
  }
  return d as Doc;
}

const attemptId = (a: Attempt) => `${a.at ?? a.t}|${a.mode}|${a.keys.join(" ")}|${a.rep}|${a.ivs?.join(",") ?? "x"}`;
const holdId = (h: Hold) => `${h.at ?? h.t}|${h.pos}|${h.ms}`;

/** Adds what `incoming` has and `into` hasn't (same moment and content = the same record). Runs in the incoming
 *  data get new run ids, so they never mix with local runs. Returns what was added, to be saved. */
export function mergeStore(into: Store, incoming: Store): { attempts: Attempt[]; holds: Hold[]; skipped: number } {
  const have = new Set(into.attempts.map(attemptId)), haveH = new Set(into.holds.map(holdId));
  const sid = new Map<number, number>(), attempts: Attempt[] = [], holds: Hold[] = [];
  let skipped = 0;
  for (const a of incoming.attempts) {
    if (have.has(attemptId(a))) { skipped++; continue; }
    if (!sid.has(a.sid)) sid.set(a.sid, into.nextSid++);
    attempts.push({ ...a, sid: sid.get(a.sid)! }); have.add(attemptId(a));
  }
  for (const h of incoming.holds) if (!haveH.has(holdId(h))) { holds.push(h); haveH.add(holdId(h)); }
  const byTime = (x: { at?: number; t: number }, y: { at?: number; t: number }) => (x.at ?? 0) - (y.at ?? 0);
  into.attempts.push(...attempts); into.attempts.sort(byTime);
  into.holds.push(...holds); into.holds.sort(byTime);
  return { attempts, holds, skipped };
}

/** Size in bytes of the data as it would be exported: what the user keeps in the browser, in plain terms. */
export const byteSize = (x: unknown) => new TextEncoder().encode(JSON.stringify(x)).length;

export function fmtBytes(n: number): string {
  return n < 1000 ? `${n} bytes` : n < 1e6 ? `${(n / 1e3).toFixed(n < 1e4 ? 1 : 0)} KB` : n < 1e9 ? `${(n / 1e6).toFixed(n < 1e7 ? 1 : 0)} MB` : `${(n / 1e9).toFixed(1)} GB`;
}
