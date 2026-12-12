// Physical model: key positions, board shapes and finger maps.
// A position is named by the QWERTY character printed on that physical key ("q", ";", ...).
// That name is only an id: what the key types comes from the user's layout.

export type Hand = "L" | "R";
export type Finger = "L5" | "L4" | "L3" | "L2" | "R2" | "R3" | "R4" | "R5";
export const FINGER_NAME: Record<string, string> = { "5": "pinky", "4": "ring", "3": "middle", "2": "index" };

export interface Pos { id: string; r: number; c: number; x: number }

export const ROW_IDS = ["qwertyuiop[]", "asdfghjkl;'", "zxcvbnm,./"];
/** Physical key (KeyboardEvent.code) -> position, for emulating a layout on a keyboard that sends plain QWERTY codes. */
export const CODE_POS: Record<string, string> = {
  ...Object.fromEntries([..."qwertyuiopasdfghjklzxcvbnm"].map(c => ["Key" + c.toUpperCase(), c])),
  BracketLeft: "[", BracketRight: "]", Semicolon: ";", Quote: "'", Comma: ",", Period: ".", Slash: "/",
};
export const BOARDS: Record<string, { name: string; off: number[] }> = {
  stagger: { name: "Row-staggered (ordinary keyboard)", off: [0, 0.25, 0.75] },
  ortho: { name: "Ortholinear", off: [0, 0, 0] },
};

export function positions(board: string): Pos[] {
  const off = (BOARDS[board] ?? BOARDS.stagger).off;
  const out: Pos[] = [];
  ROW_IDS.forEach((row, r) => [...row].forEach((id, c) => out.push({ id, r, c, x: off[r] + c })));
  return out;
}

export interface FingerOpts { left: "std" | "angle"; right: "std" | "wide" }

export function fingerMap(o: FingerOpts): Record<string, Finger> {
  const m: Record<string, Finger> = {};
  const set = (f: Finger, ids: string) => { for (const id of ids) m[id] = f; };
  if (o.left === "angle") { set("L5", "qa"); set("L4", "wsz"); set("L3", "edx"); set("L2", "rfcvtgb"); }
  else { set("L5", "qaz"); set("L4", "wsx"); set("L3", "edc"); set("L2", "rfvtgb"); }
  // wide: the whole right hand sits one key to the right. Of the middle column, n goes to the right index finger;
  // y and h have no finger (an awkward reach for either hand, like ] on the standard hand), so they are never drilled.
  if (o.right === "wide") { set("R2", "ujnmik,"); set("R3", "ol."); set("R4", "p;/"); set("R5", "[']"); }
  else { set("R2", "yuhjnm"); set("R3", "ik,"); set("R4", "ol."); set("R5", "p;/['"); }
  return m;
}

/** Per row, the x (in key units) halfway between the last left-hand key and the first right-hand key. `w` = drawn key width.
 *  When one x fits between the hands on every row, every row gets it, so the line is straight. */
export function handBoundary(ps: Pos[], fm: Record<string, Finger>, w = 0.94): { r: number; x: number }[] {
  const gaps: { r: number; lo: number; hi: number }[] = [];
  for (const r of [...new Set(ps.map(p => p.r))]) {
    const row = ps.filter(p => p.r === r && fm[p.id]);
    const ls = row.filter(p => fm[p.id][0] === "L").map(p => p.x), rs = row.filter(p => fm[p.id][0] === "R").map(p => p.x);
    if (ls.length && rs.length) gaps.push({ r, lo: Math.max(...ls) + w, hi: Math.min(...rs) });
  }
  const lo = Math.max(...gaps.map(g => g.lo)), hi = Math.min(...gaps.map(g => g.hi));
  return gaps.map(g => ({ r: g.r, x: lo <= hi ? (lo + hi) / 2 : (g.lo + g.hi) / 2 }));
}

export const homeKeys = (o: FingerOpts) => ["a", "s", "d", "f", ...(o.right === "wide" ? ["k", "l", ";", "'"] : ["j", "k", "l", ";"])];
export const handOf = (f: Finger | undefined): Hand | undefined => f ? (f[0] as Hand) : undefined;

export type Kind = "double" | "hand switch" | "same finger" | "same-row roll" | "one-row move" | "two-row jump";
export const KINDS: Kind[] = ["same-row roll", "one-row move", "two-row jump", "same finger", "double", "hand switch"];

export function kindOf(a: string, b: string, fm: Record<string, Finger>, rowOf: (id: string) => number): Kind {
  if (a === b) return "double";
  if (fm[a][0] !== fm[b][0]) return "hand switch";
  if (fm[a] === fm[b]) return "same finger";
  return (["same-row roll", "one-row move", "two-row jump"] as Kind[])[Math.abs(rowOf(a) - rowOf(b))];
}
