// The user's layout: three rows of tokens placed on the positions of ROW_IDS, in order.
// A single character is what that key types; "_" or a word such as @nav or lalt marks a key without a character.
import { ROW_IDS } from "./geometry.ts";

export interface Layout {
  chr: Record<string, string>;   // position -> character
  pos: Record<string, string>;   // character -> position
  label: Record<string, string>; // position -> label for keys without a character
  dupes: string[];
  tooLong: number[];             // rows with more tokens than positions
}

export const QWERTY_LAYOUT = "q w e r t y u i o p [ ]\na s d f g h j k l ; '\nz x c v b n m , . /";
// QWERTY for the wide right hand: the right-hand letters move one key right, [ and ; fill the middle keys
// (y and h positions, which have no finger, like ] on the standard hand), ' and ] stay on their own keys, / goes to n.
export const QWERTY_WIDE_LAYOUT = "q w e r t [ y u i o p ]\na s d f g ; h j k l '\nz x c v b / n m , .";

// Presets. Each has a version per finger map: wide versions follow QWERTY wide (right-hand letters one key right,
// the punctuation pushed out goes to the middle keys); angle versions only where the layout defines one.
// Sources: Colemak-DH from ColemakMods/mod-dh (xmodmap: ANSI with the Z angle mod, and matrix);
// Gallium Rowstag (v2) from GalileoBlues/Gallium (its images: / isn't placed there, so it goes on the ' key).
export interface Preset { id: string; name: string; std: string; wide: string; angle?: string; angleWide?: string }
export const PRESETS: Preset[] = [
  { id: "qwerty", name: "QWERTY", std: QWERTY_LAYOUT, wide: QWERTY_WIDE_LAYOUT },
  { id: "dvorak", name: "Dvorak",
    std: "' , . p y f g c r l / =\na o e u i d h t n s -\n; q j k x b m w v z",
    wide: "' , . p y / f g c r l =\na o e u i - d h t n s\n; q j k x z b m w v" },
  { id: "colemak", name: "Colemak",
    std: "q w f p g j l u y ; [ ]\na r s t d h n e i o '\nz x c v b k m , . /",
    wide: "q w f p g [ j l u y ; ]\na r s t d ' h n e i o\nz x c v b / k m , ." },
  { id: "colemak-dh", name: "Colemak-DH",
    std: "q w f p b j l u y ; [ ]\na r s t g m n e i o '\nz x c d v k h , . /",
    wide: "q w f p b [ j l u y ; ]\na r s t g ' m n e i o\nz x c d v / k h , .",
    angle: "q w f p b j l u y ; [ ]\na r s t g m n e i o '\nx c d v z k h , . /",
    angleWide: "q w f p b [ j l u y ; ]\na r s t g ' m n e i o\nx c d v z / k h , ." },
  { id: "gallium", name: "Gallium",
    std: "b l d c v j f o u , [ ]\nn r t s g y h a e i /\nx q m w z k p ' ; .",
    wide: "b l d c v [ j f o u , ]\nn r t s g / y h a e i\nx q m w z . k p ' ;" },
  // the author's layout. The brackets go on keys without a finger: [ ] at the top right on the standard hand,
  // the middle keys (y, h positions) on the wide one.
  { id: "vdo-stackr", name: "vdo-stackr",
    std: "v d o f p j l u y ; [ ]\ns t a c g m n e i r '\nk q b w z h x , . /",
    wide: "v d o f p [ j l u y ' ;\ns t a c g ] m n e i r\nk q b w z / h x , ." },
];
type Hands = { left: "std" | "angle"; right: "std" | "wide" };
export function presetText(p: Preset, h: Hands): string {
  const w = h.right === "wide";
  return h.left === "angle" && p.angle ? (w ? p.angleWide! : p.angle) : w ? p.wide : p.std;
}
const norm = (t: string) => t.trim().split("\n").map(l => l.trim().split(/\s+/).join(" ")).filter(Boolean).join("\n");
/** The preset this text is (any of its versions), or null for a layout the user typed. */
export const presetOf = (text: string) => PRESETS.find(p => [p.std, p.wide, p.angle, p.angleWide].some(v => v && norm(v) === norm(text))) ?? null;
export const presetFor = (h: Hands) => presetText(PRESETS[0], h);

export function parseLayout(text: string): Layout {
  const L: Layout = { chr: {}, pos: {}, label: {}, dupes: [], tooLong: [] };
  const lines = text.split("\n").map(l => l.trim()).filter(Boolean).slice(0, 3);
  lines.forEach((line, r) => {
    const toks = line.split(/\s+/);
    if (toks.length > ROW_IDS[r].length) L.tooLong.push(r + 1);
    toks.forEach((tok, c) => {
      const id = ROW_IDS[r][c];
      if (!id) return;
      if ([...tok].length !== 1 || tok === "_") { if (tok !== "_") L.label[id] = tok; return; }
      const ch = tok.toLowerCase();
      if (ch in L.pos) { L.dupes.push(ch); return; }
      L.pos[ch] = id; L.chr[id] = ch;
    });
  });
  return L;
}

/** A short tag for what the layout types where (keys that type nothing don't count): in-context data is kept per layout. */
export function layoutId(L: Layout): string {
  const s = Object.keys(L.chr).sort().map(id => id + L.chr[id]).join("");
  let h = 0x811c9dc5;   // FNV-1a, 32 bits
  for (const c of s) { h ^= c.codePointAt(0)!; h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, "0");
}

/** Swaps what two positions hold in the layout text. Short rows are padded with "_" where needed. */
export function swapTokens(text: string, a: string, b: string): string {
  const rows = text.split("\n").map(l => l.trim()).filter(Boolean).slice(0, 3).map(l => l.split(/\s+/));
  while (rows.length < 3) rows.push([]);
  const at = (id: string) => { const r = ROW_IDS.findIndex(x => x.includes(id)); return [r, ROW_IDS[r].indexOf(id)] as const; };
  const [ra, ca] = at(a), [rb, cb] = at(b);
  for (const [r, c] of [[ra, ca], [rb, cb]]) while (rows[r].length <= c) rows[r].push("_");
  [rows[ra][ca], rows[rb][cb]] = [rows[rb][cb], rows[ra][ca]];
  return rows.map(r => r.join(" ")).join("\n");
}

export const missingLetters = (L: Layout) => [..."abcdefghijklmnopqrstuvwxyz"].filter(c => !(c in L.pos));
export const toPositions = (L: Layout, word: string) => [...word].map(c => L.pos[c]);
export const toText = (L: Layout, ids: string[]) => ids.map(id => L.chr[id] ?? "?").join("");
