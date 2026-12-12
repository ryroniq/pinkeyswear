// Browser storage for timing data: IndexedDB, one record per attempt and per hold (appending is cheap),
// tagged with its data set ("board|left|right"). Settings live in localStorage (main.ts).
import { Attempt, Hold, Store, newStore } from "./engine.ts";

// OLD_DB: the name used while the app was called Key Reach; its data moves to DB on the first load
const DB = "pinkeyswear", OLD_DB = "keyreach", VERSION = 1;
type Rec<T> = T & { k: string };

function openDb(name: string): Promise<IDBDatabase> {
  return new Promise((ok, fail) => {
    const r = indexedDB.open(name, VERSION);
    r.onupgradeneeded = () => {
      const db = r.result;
      db.createObjectStore("attempts", { autoIncrement: true });
      db.createObjectStore("holds", { autoIncrement: true });
      db.createObjectStore("meta");   // data set -> nextSid
    };
    r.onsuccess = () => ok(r.result); r.onerror = () => fail(r.error);
  });
}
const done = (t: IDBTransaction) => new Promise<void>((ok, fail) => { t.oncomplete = () => ok(); t.onerror = t.onabort = () => fail(t.error); });
const all = <T>(s: IDBObjectStore) => new Promise<T[]>((ok, fail) => { const r = s.getAll(); r.onsuccess = () => ok(r.result as T[]); r.onerror = () => fail(r.error); });
const req = <T>(r: IDBRequest<T>) => new Promise<T>((ok, fail) => { r.onsuccess = () => ok(r.result); r.onerror = () => fail(r.error); });

/** Copies the old database's records into the new one (only while the new one is empty, so a copy interrupted
 *  before the old one was deleted isn't made twice), then deletes the old one. */
async function migrate(to: IDBDatabase) {
  if (!(await indexedDB.databases()).some(d => d.name === OLD_DB)) return;
  const from = await openDb(OLD_DB);
  const rt = from.transaction(["attempts", "holds", "meta"], "readonly"), meta = rt.objectStore("meta");
  const [as, hs, keys, sids] = await Promise.all([all(rt.objectStore("attempts")), all(rt.objectStore("holds")), req(meta.getAllKeys()), all(meta)]);
  from.close();
  const empty = (await req(to.transaction("attempts").objectStore("attempts").count())) === 0;
  if (empty && (as.length || hs.length || keys.length)) {
    const t = to.transaction(["attempts", "holds", "meta"], "readwrite");
    for (const a of as) t.objectStore("attempts").add(a);
    for (const h of hs) t.objectStore("holds").add(h);
    keys.forEach((k, i) => t.objectStore("meta").put(sids[i], k));
    await done(t);
  }
  await req(indexedDB.deleteDatabase(OLD_DB));
}
let dbp: Promise<IDBDatabase> | null = null;
const db = () => dbp ??= openDb(DB).then(async d => { try { await migrate(d); } catch { /* the old data stays where it was */ } return d; });

/** Everything saved, by data set, in time order. */
export async function loadAll(): Promise<Map<string, Store>> {
  const t = (await db()).transaction(["attempts", "holds", "meta"], "readonly");
  const [as, hs] = await Promise.all([all<Rec<Attempt>>(t.objectStore("attempts")), all<Rec<Hold>>(t.objectStore("holds"))]);
  const meta = t.objectStore("meta"), keys = await new Promise<IDBValidKey[]>((ok, fail) => { const r = meta.getAllKeys(); r.onsuccess = () => ok(r.result); r.onerror = () => fail(r.error); });
  const sids = await all<number>(meta);
  const out = new Map<string, Store>(), get = (k: string) => out.get(k) ?? out.set(k, newStore()).get(k)!;
  for (const { k, ...a } of as) get(k).attempts.push(a);
  for (const { k, ...h } of hs) get(k).holds.push(h);
  keys.forEach((k, i) => get(String(k)).nextSid = sids[i]);
  return out;
}

export async function append(k: string, attempts: Attempt[], holds: Hold[], nextSid: number) {
  const t = (await db()).transaction(["attempts", "holds", "meta"], "readwrite");
  for (const a of attempts) t.objectStore("attempts").add({ ...a, k });
  for (const h of holds) t.objectStore("holds").add({ ...h, k });
  t.objectStore("meta").put(nextSid, k);
  await done(t);
}

export async function clearData() {
  const t = (await db()).transaction(["attempts", "holds", "meta"], "readwrite");
  for (const s of ["attempts", "holds", "meta"]) t.objectStore(s).clear();
  await done(t);
}
