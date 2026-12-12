// Headless end-to-end check: serves public/, types into the page with real key events, checks what was recorded.
// Run: npm run build && npm run e2e   (needs Playwright's Chromium, or set CHROME=/path/to/chrome)
import { chromium } from "playwright";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join } from "node:path";

const root = new URL("../public/", import.meta.url).pathname;
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };
const server = createServer(async (req, res) => {
  try {
    const f = join(root, req.url === "/" ? "index.html" : req.url.split("?")[0]);
    const body = await readFile(f);
    res.writeHead(200, { "Content-Type": types[extname(f)] ?? "application/octet-stream",
      "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "require-corp" });
    res.end(body);
  } catch { res.writeHead(404); res.end(); }
}).listen(0);
const url = `http://127.0.0.1:${server.address().port}/`;

let failed = 0;
const check = (ok, what) => { console.log((ok ? "ok   " : "FAIL ") + what); if (!ok) failed++; };

const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined });
const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
const errors = [];
page.on("pageerror", e => errors.push(String(e)));
page.on("console", m => { if (m.type() === "error" && !/fonts\.(googleapis|gstatic)|ERR_TUNNEL|net::/.test(m.text() + (m.location()?.url ?? ""))) errors.push(m.text()); });
await page.goto(url);

const state = () => page.evaluate(() => { const r = window.__pks.run; return r ? { armed: r.armed, finished: r.finished, cur: r.cur, rep: r.rep } : null; });
const chars = keys => page.evaluate(k => k.map(id => window.__pks.S && document.querySelector(`#kb .k[data-id="${CSS.escape(id)}"] b`).textContent), keys);
async function typeItem(gap = 0) {
  await page.waitForFunction(() => !window.__pks.run || window.__pks.run.armed);
  const s = await state(); if (!s) return false;
  for (const c of await chars(s.cur)) { await page.keyboard.press(c); if (gap) await page.waitForTimeout(gap); }
  return true;
}
async function typeAll(gap = 0, limit = 500) { for (let i = 0; i < limit && await typeItem(gap); i++); }

check((await page.textContent("#clock")).includes("isolated"), "timer: " + await page.textContent("#clock"));
check(await page.evaluate(() => document.querySelector("#setup").contains(document.getElementById("clock")) && document.querySelector("header #guide-show.help") != null), "the timer resolution is in Setup, the help button in the header");
check(await page.textContent("#gtxt") === "0 of 15 min today" && await page.evaluate(() => document.querySelector(".hintrow").contains(document.getElementById("goal"))), "the line under the tabs shows today's practice time against the goal");

// 0. the guide: open on a first visit, its steps open their tabs, each tab says what it is for
check(await page.locator("#guide").isVisible() && /Calibrate/.test(await page.textContent("#tabhint") + await page.textContent("#guide")), "a first visit opens the guide");
check(/two keys shown/.test(await page.textContent("#tabhint")), "the calibrate tab says what it is for");
await page.click('#guide button.tablink[data-go="stats"]');
check(await page.getAttribute('nav button[data-tab="stats"]', "aria-selected") === "true" && /95% intervals/.test(await page.textContent("#tabhint")), "a step of the guide opens its tab, with its own line");
await page.click("#guide-setup");
check(await page.locator("#guide").isHidden() && await page.getAttribute('nav button[data-tab="setup"]', "aria-selected") === "true", "open setup closes the guide and goes to setup");
await page.click("#guide-show");
check(await page.locator("#guide").isVisible(), "the footer link brings the guide back");
await page.click("#guide-close");
await page.click('nav button[data-tab="pairs"]');

// 1. calibration pairs, 10 pairs x 4, started with Enter
await page.selectOption("#p-size", "10"); await page.selectOption("#p-reps", "4");
await page.locator("body").click({ position: { x: 5, y: 5 } });
await page.keyboard.press("Enter");
// one wrong key on the first item
await page.waitForFunction(() => window.__pks.run?.armed);
const first = await state(), [c1, c2] = await chars(first.cur);
await page.keyboard.press(c1);
await page.keyboard.press([..."zxq"].find(c => c !== c2));  // a wrong second key (pairs are random: it may be z)
await page.waitForTimeout(1000);
check((await page.textContent("#tries")).includes("typed"), "wrong key shows in last tries");
await typeAll(40);
let a = await page.evaluate(() => window.__pks.store().attempts);
check(a.filter(x => x.mode === "pairs" && x.ivs).length === 40, `40 clean pair attempts (got ${a.filter(x => x.ivs).length})`);
check(a.filter(x => x.wrong).length === 1 && a[0].wrong.step === 2, "the wrong press is logged at step 2");
const ivs = a.filter(x => x.ivs && x.rep > 1).map(x => x.ivs[0]);
const medIv = ivs.sort((x, y) => x - y)[ivs.length >> 1];
check(medIv > 30 && medIv < 90, `measured step time tracks the typing gap of 40 ms (median ${medIv} ms)`);
check(a.some(x => x.ivs && x.ivs[0] % 1 !== 0), "times have sub-millisecond precision");
const holds = await page.evaluate(() => window.__pks.store().holds.length);
check(holds > 40, `hold times recorded (${holds})`);
await page.waitForTimeout(50);
let live = await page.evaluate(() => ({ shown: !document.getElementById("live").hidden, text: document.getElementById("live").textContent,
  flashed: [...document.querySelectorAll("#live .flash")].map(e => e.dataset.k) }));
check(live.shown && /pair .+ · /.test(live.text) && /timed pairs today\D*30/.test(live.text), "calibrate: numbers beside the drill show the last pair and 30 timed pairs today");
check(live.flashed.includes("pairs|today"), `the count the last try changed flashes (${live.flashed.join(", ")})`);

// 2. sequences
await page.click('nav button[data-tab="seq"]');
await page.selectOption("#s-n", "12"); await page.selectOption("#s-reps", "4");
await page.click("#start"); await typeAll(30);
a = await page.evaluate(() => window.__pks.store().attempts.filter(x => x.mode === "seq"));
check(a.length === 48 && a.every(x => x.keys.length === 3 && x.ivs.length === 2), `48 sequence attempts with 2 steps each (got ${a.length})`);
live = await page.evaluate(() => ({ shown: !document.getElementById("live").hidden, text: document.getElementById("live").textContent }));
check(live.shown && /sequence .+ · in context/.test(live.text) && /steps in context today\D*24/.test(live.text), "sequences: numbers for the last sequence, 24 steps in context today");

// 3. practice with a letter filter, until 10 WPM (reached on try 2)
await page.click('nav button[data-tab="practice"]');
await page.selectOption("#w-n", "12"); await page.fill("#w-wpm", "10");
await page.click('#w-letters button[data-c="z"]');
check(await page.isChecked("#w-useletters"), "picking a letter turns the filter on");
const pool = await page.textContent("#w-pool");
await page.click("#start"); await typeAll(10);
a = await page.evaluate(() => window.__pks.store().attempts.filter(x => x.mode === "practice"));
const words = [...new Set(a.map(x => x.keys.join(" ")))];
const texts = await page.evaluate(ws => ws.map(w => w.split(" ").map(id => document.querySelector(`#kb .k[data-id="${CSS.escape(id)}"] b`).textContent).join("")), words);
check(words.length === 12 && texts.every(t => t.includes("z") && t.length >= 4), `12 words of 4+ letters, each with z (${pool}): ${texts.slice(0, 6).join(" ")} …`);
check(a.length === 24, `each word: warm-up then reached on try 2 (${a.length} attempts)`);
check((await page.textContent("#tries")).includes("reached"), "last tries shows the verdict");
check(await page.locator("#wtabs button.wt").count() === 12, "practice log has a tab for each word");
check(await page.locator("#tries li.tr").count() === 2 && await page.locator("#tries li.tr .gap i.act").count() >= 6, "the selected word shows its two tries, with bars");
check(await page.textContent('#wtabs button[aria-pressed="true"]') === await page.textContent("#wtabs button.wt"), "the newest word is selected");
await page.click('#wtabs button.wt[data-i="3"]');
const picked = await page.textContent('#wtabs button[aria-pressed="true"]');
check(picked === await page.textContent('#wtabs button.wt[data-i="3"]') && (await page.textContent("#tries li.tr .word")).replace(/\d|\//g, "") === picked, `picking a tab shows that word's tries (${picked})`);
const wide = await page.evaluate(() => [...document.querySelectorAll("#tries li.tr")].filter(li => li.scrollWidth > li.clientWidth + 1).map(li => li.textContent.slice(0, 40)).join(" | ") || 0);
check(wide === 0, `practice log rows fit the width (${wide} overflow)`);
const ptext = await page.textContent("#tries");
check(!ptext.includes("NaN") && /reached/.test(ptext), "each practice row compares with its own word's target");
check((await page.textContent("#progress")) === "done", "run ends with done");
await page.waitForTimeout(50);
let lv = await page.textContent("#live");
check(/words reached\s*12/.test(lv) && /not reached[^]*?0/.test(lv) && /first-try speed[^]*?wpm/.test(lv) && /learning this layout/.test(lv),
  "practice: numbers for the run (12 reached), first-try speed, learning this layout: " + lv.replace(/\s+/g, " "));
check(/^\d+ tries · best \d+ ms · median \d+ ms · reached on try 2$/.test(await page.textContent("#tries li.wsum")), "the word's log starts with its best and median time: " + await page.textContent("#tries li.wsum"));
// a slow run (400 ms a key, fixed 3 times): its pairs come out slower than usual and can be picked for the letter filter.
// 400 ms is above any pair's default estimate (at most about 230 ms), so this holds whatever words are drawn
// (at 150 ms it failed when the draw had only row jumps and same-finger steps).
await page.click("#w-clear"); await page.selectOption("#w-mode", "fixed"); await page.selectOption("#w-reps", "3"); await page.selectOption("#w-n", "12");
await page.click("#start");
for (let i = 0; i < 4; i++) await typeItem(400);
await page.click("#stop"); await page.waitForTimeout(50);
const slowPair = page.locator("#live button.lpick").first();
check(await slowPair.count() === 1, "slow steps of the run are listed: " + (await page.textContent("#live")).replace(/\s+/g, " ").slice(0, 200));
const pairText = await slowPair.textContent(); await slowPair.click();
const lettersOn = await page.evaluate(() => [...document.querySelectorAll("#w-letters .chip.on")].map(b => b.textContent).join(""));
check([...pairText].filter(c => /\p{L}/u.test(c)).every(c => lettersOn.includes(c)) && await page.isChecked("#w-useletters"), `clicking slow pair ${pairText} puts its letters in the filter (${lettersOn})`);
await page.click("#w-clear"); await page.selectOption("#w-mode", "until");
// folding: the settings fold away, and stay folded after a reload
await page.click("#f-opts > summary");
check(await page.locator("#w-n").isHidden(), "the settings fold away");

// 4. stats
await page.click('nav button[data-tab="stats"]');
const st = await page.textContent("#stats");
check(st.includes("drills against real typing") && st.includes("pairs, slowest first") && st.includes("left pinky"), "stats render");
check(/within noise|\[\d+–\d+\]/.test(st), "stats show intervals");
check(await page.getAttribute("#hkb .k.hsel", "data-id") === "f", "heat map starts on the left index home key");
// the key with the most measured pairs from it (the test data is random)
const busiest = await page.evaluate(() => {
  const m = window.__pks.model(), ids = [...document.querySelectorAll("#hkb .k[data-id]")].map(e => e.dataset.id);
  const count = a => ids.filter(b => b !== a && m.c.fm[a] && m.c.fm[b] && m.pairObs(a, b).length).length;
  return ids.reduce((x, y) => count(y) > count(x) ? y : x);
});
await page.click(`#hkb .k[data-id="${busiest}"]`);
check(await page.getAttribute("#hkb .k.hsel", "data-id") === busiest, `clicking a key picks it (${busiest})`);
const coloured = await page.locator('#hkb .k[class*="h-s"]').count();
check(coloured > 3, `heat map colours the measured pairs from it (${coloured} keys)`);
await page.hover('#hkb .k[class*="h-s"] >> nth=0');
check(/estimate \d+ ms from \d+ measurement/.test(await page.textContent("#hdet")), "pointing at a key shows its estimate and measurements");
{ // the details box keeps its height, and keeps the details over the gap between two keys
  const h1 = (await page.locator("#hdet").boundingBox()).height;
  const k1 = await page.locator('#hkb .k[class*="h-s"] >> nth=0').boundingBox();
  await page.mouse.move(k1.x + k1.width + 1.5, k1.y + k1.height / 2);   // in the gap to its right
  const over = await page.textContent("#hdet");
  await page.mouse.move(5, 5);                                           // off the keyboard
  const h2 = (await page.locator("#hdet").boundingBox()).height;
  check(/estimate/.test(over) && h1 === h2 && /Point at a key/.test(await page.textContent("#hdet")), `details box: steady height (${h1}/${h2}), kept over a gap, summary after leaving`);
}
await page.selectOption("#h-mode", "kind");
check(await page.locator('#hkb .k[class*="h-d"]').count() > 3 && (await page.textContent("#hleg")).includes("within noise"), "against its kind uses its own colours and legend");

// 5. a different finger map keeps its data apart
await page.click('nav button[data-tab="setup"]');
await page.selectOption("#u-right", "wide");
await page.click('nav button[data-tab="stats"]');
check((await page.textContent("#stats")).includes("Nothing measured yet"), "wide right hand starts with its own empty data");
await page.click('nav button[data-tab="setup"]'); await page.selectOption("#u-right", "std");
await page.click('nav button[data-tab="stats"]');
check(!(await page.textContent("#stats")).includes("Nothing measured yet"), "switching back brings the standard data back");
check((await page.inputValue("#u-layout")).startsWith("q w e r t y"), "standard right hand: QWERTY layout");
await page.click('nav button[data-tab="setup"]'); await page.selectOption("#u-right", "wide");
check((await page.inputValue("#u-layout")).startsWith("q w e r t [ y"), "wide right hand switches the preset to QWERTY wide");
check(await page.locator('#kb .k[data-id="u"] b').textContent() === "y", "QWERTY wide puts y on the u key");
check(await page.locator('#kb .k[data-id="y"] b').textContent() === "[" && await page.locator('#kb .k[data-id="h"] b').textContent() === ";", "QWERTY wide puts [ and ; on the middle keys");
check((await page.textContent("#u-check")).includes("leaves free: [ ;."), "QWERTY wide: only [ and ; are on keys without a finger");
check(await page.evaluate(() => { const ys = [...document.querySelectorAll("#kb svg.split path")].map(p => p.getAttribute("d")).join("").match(/M?L?([\d.]+),/g) ?? []; return new Set(ys.map(v => v.replace(/[ML,]/g, ""))).size === 1; }), "wide right hand: the line between the hands is straight");
check((await page.getAttribute("#split path", "d") ?? "").split("L").length === 6, "keyboard shows a line between the hands");
await page.screenshot({ path: "test/setup-wide.png", fullPage: true });
await page.selectOption("#u-right", "std");

// a key with a finger that types nothing (_) is faded during a run, like every key not in the item
await page.fill("#u-layout", "q w e r t y u i o _ [ ]\na s d f g h j k l ; '\nz x c v b n m , . /");
await page.click('nav button[data-tab="pairs"]'); await page.click("#start");
await page.waitForFunction(() => window.__pks.run?.armed);
check(await page.evaluate(() => document.querySelector('#kb .k[data-id="p"]').classList.contains("dim")), "a key that types nothing is faded during a run");
await page.click("#stop");
await page.click('nav button[data-tab="setup"]'); await page.selectOption("#u-preset", "qwerty");

// emulation: each row of the layout reversed, typed by physical key on a QWERTY keyboard. Playwright sends key "q"
// with code KeyQ; by character nearly every press would be wrong, by position (emulating) every press is right.
await page.fill("#u-layout", "] [ p o i u y t r e w q\n' ; l k j h g f d s a\n/ . , m n b v c x z");
await page.selectOption("#u-input", "emulate");
await page.click('nav button[data-tab="pairs"]');
check(await page.isVisible("#emu-note"), "the drill tabs say a layout is being emulated");
const nBefore = await page.evaluate(() => window.__pks.store().attempts.length);
const CODE = id => ({ "[": "BracketLeft", "]": "BracketRight", ";": "Semicolon", "'": "Quote", ",": "Comma", ".": "Period", "/": "Slash" }[id] ?? "Key" + id.toUpperCase());
await page.click("#start");
for (let i = 0; i < 12; i++) {
  await page.waitForFunction(() => window.__pks.run?.armed);
  for (const id of (await state()).cur) await page.keyboard.press(CODE(id));
}
await page.click("#stop");
const emu = await page.evaluate(n => window.__pks.store().attempts.slice(n), nBefore);
const lay = await page.evaluate(() => window.__pks.model().c.lay);
check(emu.length === 12 && emu.every(a => a.ivs && !a.wrong), `emulating: presses count by physical key (${emu.filter(a => !a.wrong).length} of ${emu.length} right)`);
// the same presses by character: what each pressed key's QWERTY character types in this layout is another key
const byChar = await page.evaluate(as => as.flatMap(a => a.keys).filter(id => { const L = window.__pks.S.layout.split("\n").map(r => r.trim().split(/\s+/)); const rows = ["qwertyuiop[]", "asdfghjkl;'", "zxcvbnm,./"]; const r = rows.findIndex(x => x.includes(id)); return L[r][rows[r].indexOf(id)] !== id; }).length, emu);
check(byChar >= emu.length, `the test layout really differs: ${byChar} pressed keys type something else than their QWERTY name`);
check(emu.every(a => a.lay === lay) && /^[0-9a-f]{8}$/.test(lay), "attempts are tagged with their layout");
await page.click("#emu-note");
check(await page.getAttribute('nav button[data-tab="setup"]', "aria-selected") === "true" && await page.locator("#u-layout-h").isVisible(), "the emulation note opens the layout in Setup");
await page.selectOption("#u-input", "char"); await page.selectOption("#u-preset", "qwerty");
// presets: picking one fills the layout; it follows the right-hand setting; typing changes it to custom
await page.selectOption("#u-preset", "colemak");
check((await page.inputValue("#u-layout")).startsWith("q w f p g j"), "the Colemak preset fills the layout");
await page.selectOption("#u-right", "wide");
check((await page.inputValue("#u-layout")).startsWith("q w f p g [ j"), "a preset follows the wide right hand");
await page.selectOption("#u-right", "std");
await page.fill("#u-layout", (await page.inputValue("#u-layout")).replace("q w", "w q"));
check(await page.inputValue("#u-preset") === "", "a changed layout shows as custom");
await page.selectOption("#u-preset", "qwerty");
// layout problems are warnings; the default QWERTY has none (] on a free key is only a note)
check(await page.locator("#u-check .warn").count() === 0, "QWERTY: no warnings");
await page.fill("#u-layout", "q w e r t y u i o p [ ]\na s d f g h j k l ; '\nz x c v b n , , . /");
const ws = await page.locator("#u-check .warn").allTextContents();
check(ws.some(w => w.includes("without a key: m")) && ws.some(w => w.includes("listed twice: ,")), `a broken layout shows warnings: ${ws.join(" | ")}`);
await page.selectOption("#u-preset", "qwerty");
// the layout drawn in Setup: two clicks swap two keys
await page.click('#ukb .k[data-id="a"]'); await page.click('#ukb .k[data-id=";"]');
const sw = await page.inputValue("#u-layout");
check(sw.split("\n")[1].startsWith("; s d") && sw.split("\n")[1].includes("l a '"), "two clicks on the Setup keyboard swap a and ;");
check(await page.textContent('#ukb .k[data-id="a"] b') === ";" && await page.inputValue("#u-preset") === "", "the drawing and the preset list follow the swap");
check(await page.textContent('#kb .k[data-id="a"] b') === ";", "the drill keyboard uses the swapped layout");
await page.selectOption("#u-preset", "qwerty");

await page.click('nav button[data-tab="practice"]');
await page.screenshot({ path: "test/practice.png" });
await page.click('nav button[data-tab="stats"]');
await page.screenshot({ path: "test/stats.png", fullPage: true });

// 6. saved data: timing data and settings survive a reload; usage, export, clear, import, reset
const count = () => page.evaluate(() => [...[window.__pks.store()]].reduce((n, s) => n + s.attempts.length, 0));
await page.waitForFunction(() => document.querySelector("#d-usage").textContent !== "Loading saved data…");
const before = await count();
check(await page.evaluate(() => window.__pks.store().attempts.every(a => a.at > 1.6e12 && /^\d{4}-\d\d-\d\d$/.test(a.day))), "each attempt gets its date and day");
await page.click('nav button[data-tab="practice"]');
const wpmBefore = await page.inputValue("#w-wpm");
await page.reload();
await page.waitForFunction(n => window.__pks.store().attempts.length >= n, before, { timeout: 5000 }).catch(() => {});
check(await count() === before, `timing data survives a reload (${await count()} of ${before})`);
check(await page.inputValue("#w-wpm") === wpmBefore && await page.inputValue("#w-n") === "12", "settings survive a reload");
check(await page.locator("#guide").isHidden(), "a closed guide stays closed after a reload");
check(!(await page.evaluate(() => document.getElementById("f-opts").open)) && await page.evaluate(() => document.getElementById("f-live").open), "the folded settings stay folded after a reload");
await page.click("#f-opts > summary");
await page.click('nav button[data-tab="stats"]');
check((await page.textContent("#stats")).includes(`${before} attempts`), "stats use the saved data");
await page.click('nav button[data-tab="setup"]');
check(/Saved: [\d.]+ (KB|MB|bytes) · [\d,]+ attempts on 1 day/.test(await page.textContent("#d-usage")), "setup shows the size of the saved data: " + await page.textContent("#d-usage"));
const [dl] = await Promise.all([page.waitForEvent("download"), page.click("#d-export")]);
const file = await dl.path(), exported = JSON.parse(await readFile(file, "utf8"));
check(exported.app === "pinkeyswear" && exported.format === 1 && exported.stores["stagger|std|std"].attempts.length === before, "export writes every attempt to a file");
await page.click("#d-clear");
check(await page.isVisible("#d-confirm") && await count() === before, "clearing asks first");
await page.click("#d-yes");
await page.waitForFunction(() => /Nothing saved yet/.test(document.querySelector("#d-usage").textContent));
await page.reload(); await page.waitForTimeout(300);
check(await count() === 0, "cleared data stays cleared after a reload");
await page.click('nav button[data-tab="setup"]');
await page.setInputFiles("#d-file", file);
await page.waitForFunction(() => /Imported/.test(document.querySelector("#d-msg").textContent));
check(await count() === before, `import brings the data back (${await count()})`);
await page.setInputFiles("#d-file", file);
await page.waitForFunction(() => /already here/.test(document.querySelector("#d-msg").textContent));
check(await count() === before && (await page.textContent("#d-msg")).startsWith("Imported 0 attempts"), "importing the same file again adds nothing");
await page.reload(); await page.waitForTimeout(300);
check(await count() === before, "imported data is saved");
await page.click('nav button[data-tab="setup"]'); await page.click("#d-reset"); await page.click("#d-yes");
await page.waitForLoadState("load"); await page.waitForTimeout(300);
check(await page.inputValue("#w-wpm") === "40" && await count() === before, "reset settings: defaults back, timing data kept");
check(await page.locator("#guide").isVisible(), "reset settings opens the guide again");
await page.click("#guide-close");

// wide screens: the settings are a sidebar right of the keyboard, the log under Start and Stop; narrow: settings below the log
await page.click('nav button[data-tab="practice"]');
const box = sel => page.locator(sel).boundingBox();
await page.setViewportSize({ width: 1500, height: 900 });
let [kbB, optB, logB, startB] = [await box("#kb"), await box(".dopts"), await box(".dlog"), await box("#start")];
check(optB.x > kbB.x + kbB.width && optB.y < startB.y && logB.y > startB.y && logB.x < kbB.x + 10, `wide screen: settings in a sidebar (x=${Math.round(optB.x)}), log under the buttons`);
await page.setViewportSize({ width: 800, height: 900 });
[optB, logB, startB] = [await box(".dopts"), await box(".dlog"), await box("#start")];
check(logB.y > startB.y && optB.y > logB.y, "narrow screen: the log under Start and Stop, the settings below it");
await page.setViewportSize({ width: 1200, height: 900 });
// the user's own words: chosen and pasted in the Practice settings, not in Setup
await page.click('nav button[data-tab="practice"]');
check(!(await page.isVisible("#u-vocab")) && await page.locator("#setup #u-vocab").count() === 0, "the box for your own words is hidden, and not in Setup");
await page.selectOption("#w-vocab", "custom");
check(await page.isVisible("#u-vocab"), "choosing your own words shows the box");
await page.fill("#u-vocab", "glass, grape, ghost:3\nglobe");
check((await page.textContent("#u-vcheck")).includes("4 words") && (await page.textContent("#w-vocab option[value=custom]")).includes("(4)"), "the box counts the words");
await page.click("#start"); await page.waitForFunction(() => window.__pks.run?.armed);
const own = await page.evaluate(() => [window.__pks.run.cur, ...window.__pks.run.queue].map(k => k.join("")));
await page.click("#stop");
check(own.length > 0 && own.every(w => ["glass", "grape", "ghost", "globe"].includes(w)), `practice draws from them: ${[...new Set(own)].join(" ")}`);
await page.selectOption("#w-vocab", "en");
check(!(await page.isVisible("#u-vocab")), "the box hides again for a built-in list");
// between runs, typing is echoed: the key lights up, the character goes into the cue box
await page.click('nav button[data-tab="pairs"]');
await page.keyboard.down("f");
check(await page.locator('#kb .k[data-id="f"].press').count() === 1, "a typed key lights up between runs");
await page.keyboard.up("f");
check(await page.locator("#kb .k.press").count() === 0, "and goes dark when released");
await page.keyboard.type("ab c1");
check(await page.textContent("#cue") === "fab␣c1" && await page.textContent("#cue .bad") === "1", "the cue shows what was typed: space as ␣, an unmapped key in red");
await page.keyboard.type("the quick brown fox jumps over the lazy dog ".repeat(3));
const fits = await page.evaluate(() => { const c = document.getElementById("cue"), e = c.querySelector(".echo"); return e.scrollWidth <= c.clientWidth && c.clientHeight < 140; });
check(fits && (await page.textContent("#cue")).endsWith("lazy␣dog␣") && !(await page.textContent("#cue")).startsWith("fab"), "a full cue drops its oldest characters");
await page.keyboard.press("Escape");
check(await page.textContent("#cue") === "", "esc clears the cue box");
await page.keyboard.type("dogs"); await page.keyboard.press("Backspace"); await page.keyboard.press("Backspace");
check(await page.textContent("#cue") === "do", "backspace deletes the last character");
await page.keyboard.press("Backspace"); await page.keyboard.press("Backspace"); await page.keyboard.press("Backspace");
check(await page.textContent("#cue") === "", "backspace on an empty box does nothing more");
await page.click('nav button[data-tab="setup"]');
await page.fill("#u-layout", "] [ p o i u y t r e w q\n' ; l k j h g f d s a\n/ . , m n b v c x z"); await page.selectOption("#u-input", "emulate");
await page.click('nav button[data-tab="pairs"]');
await page.keyboard.down("q");
check(await page.locator('#kb .k[data-id="q"].press').count() === 1 && await page.textContent("#cue") === "]", "emulating: the physical key lights up, the cue shows what the layout types there");
await page.keyboard.up("q");
await page.click('nav button[data-tab="setup"]'); await page.selectOption("#u-input", "char"); await page.selectOption("#u-preset", "qwerty");
// Setup has its own box beside the layout keyboard, working the same way
await page.locator("#setup h2").first().click();   // focus off the controls
await page.keyboard.down("j");
check(await page.locator('#ukb .k[data-id="j"].press').count() === 1, "Setup: a typed key lights up on the layout keyboard");
await page.keyboard.up("j"); await page.keyboard.type("ob x");
check(await page.textContent("#ucue") === "job␣x" && await page.textContent("#cue") === "", "Setup: the box beside the keyboard shows what was typed");
await page.keyboard.press("Backspace"); check(await page.textContent("#ucue") === "job␣", "Setup: backspace deletes");
await page.keyboard.press("Escape"); check(await page.textContent("#ucue") === "", "Setup: esc clears");
await page.locator('#ukb .k[data-id="g"]').focus(); await page.keyboard.press(" ");
check(await page.locator('#ukb .k[data-id="g"].hsel').count() === 1 && await page.textContent("#ucue") === "", "Setup: space on a focused key still picks it for a swap");
await page.keyboard.press("Escape");
// Calibrate and Sequences keep separate logs
await page.click('nav button[data-tab="seq"]'); const seqBefore = await page.locator("#tries li").count();
await page.click('nav button[data-tab="pairs"]'); await page.click("#start");
for (let i = 0; i < 2; i++) { await page.waitForFunction(() => window.__pks.run?.armed); for (const id of (await state()).cur) await page.keyboard.press(id); }
await page.click("#stop");
const calN = await page.locator("#tries li").count();
await page.click('nav button[data-tab="seq"]');
check(calN >= 2 && await page.locator("#tries li").count() === seqBefore, `Calibrate's tries (${calN}) don't show on Sequences`);
await page.click('nav button[data-tab="pairs"]');
check(await page.locator("#tries li").count() === calN, "and come back on Calibrate");
check(await page.evaluate(() => { const kb = document.querySelector("#kb").getBoundingClientRect(), ks = [...document.querySelectorAll("#kb .k")].map(k => k.getBoundingClientRect());
  return Math.abs((Math.min(...ks.map(k => k.left)) - kb.left) - (kb.right - Math.max(...ks.map(k => k.right)))) < 2; }), "the drill keyboard is centred");
// Free: random words and a text box; emulating, each physical key types the layout's character; nothing is recorded
await page.click('nav button[data-tab="setup"]');
await page.fill("#u-layout", "] [ p o i u y t r e w q\n' ; l k j h g f d s a\n/ . , m n b v c x z"); await page.selectOption("#u-input", "emulate");
await page.click('nav button[data-tab="free"]');
const nRec = await count();
const words0 = await page.evaluate(() => window.__pks.words);
check(words0.length === 3 && (await page.textContent("#fwords")).trim() === words0.join(" ") && await page.isHidden("#start") && await page.isHidden("#cue"),
  `Free shows 3 words from the word list (${words0.join(" ")}), without the run controls`);
check(await page.evaluate(() => document.activeElement.id) === "fed" && await page.isVisible("#emu-note"), "the text box has focus, and the emulation note shows");
await page.evaluate(() => { const f = document.querySelector("#fed"); f.value = ""; });
const freeMs = () => page.evaluate(() => Object.entries(window.__pks.time).sort().at(-1)?.[1]?.free ?? 0);
const fm0 = await freeMs();
for (const k of ["Shift+KeyP", "KeyD", "KeyD", "KeyR", "Enter", "KeyF"]) await page.keyboard.press(k);
const fm1 = await freeMs();
check(fm1 > fm0 && fm1 - fm0 < 3000, `typing in Free counts as practice time (${Math.round(fm1 - fm0)} ms for 6 quick presses)`);
check(await page.inputValue("#fed") === "Ello\nk", "emulating: physical keys type the layout's characters, with Shift and new lines: " + JSON.stringify(await page.inputValue("#fed")));
await page.keyboard.press("Backspace");
check(await page.inputValue("#fed") === "Ello\n", "backspace deletes as in any text box");
await page.keyboard.press("Control+z");
check(await page.inputValue("#fed") === "Ello\nk", "ctrl+z undoes");
await page.keyboard.press("ArrowLeft"); await page.keyboard.press("ArrowLeft"); await page.keyboard.press("KeyE");
check(await page.inputValue("#fed") === "Ellop\nk", "the cursor moves with the arrows, and typing goes in at the cursor");
await page.keyboard.down("KeyQ");
check(await page.locator('#kb .k[data-id="q"].press').count() === 1, "the key pressed lights up");
await page.keyboard.up("KeyQ"); await page.keyboard.press("Backspace");
await page.keyboard.press("Tab");
const words1 = await page.evaluate(() => window.__pks.words);
check(words1.join(" ") !== words0.join(" ") && await page.evaluate(() => document.activeElement.id) === "fed", "tab gives new words and keeps the focus");
await page.selectOption("#f-every", "5"); await page.selectOption("#f-n", "5"); await page.focus("#fed");
const words2 = await page.evaluate(() => window.__pks.words);
await page.waitForTimeout(5400);
const words3 = await page.evaluate(() => window.__pks.words);
check(words2.length === 5 && words3.join(" ") !== words2.join(" "), "the words change by themselves after the time set (5 s), 5 at a time");
const fm2 = await freeMs(); await page.keyboard.press("ArrowRight");
check(await freeMs() === fm2, "a pause of 5 s or more counts as a break: the next press adds nothing");
await page.click("#goal");
check(await page.isVisible("#goal-pop") && /Free (under 1|\d+) min/.test(await page.textContent("#g-tabs")), "the goal panel shows today's time per tab: " + await page.textContent("#g-tabs"));
await page.selectOption("#g-goal", "0");
check(/^\d+ min today$/.test(await page.textContent("#gtxt")) && await page.isHidden(".gbar"), "with no goal, only the minutes show");
await page.selectOption("#g-goal", "15"); await page.click("#tabhint");
check(await page.isHidden("#goal-pop"), "a click elsewhere closes the goal panel");
await page.focus("#fed");
// another open page saves its own time meanwhile: a save adds to what's stored instead of writing over it
await page.waitForTimeout(1200);
const other = await page.evaluate(() => { const t = JSON.parse(localStorage.getItem("pinkeyswear.time")), d = Object.keys(t).sort().at(-1); t[d].stats = 777777; localStorage.setItem("pinkeyswear.time", JSON.stringify(t)); return t[d].free; });
await page.keyboard.press("ArrowLeft"); await page.keyboard.press("ArrowRight"); await page.waitForTimeout(1200);
const saved = await page.evaluate(() => { const t = JSON.parse(localStorage.getItem("pinkeyswear.time")); return t[Object.keys(t).sort().at(-1)]; });
check(saved.stats === 777777 && saved.free > other, "time saved by another open page is kept, and this page's new time is added to it");
await page.waitForTimeout(400);   // the text is saved shortly after the last change
check(await count() === nRec, "nothing typed in Free is recorded as timing data");
await page.reload(); await page.click('nav button[data-tab="free"]');
check(await page.inputValue("#fed") === "Ellop\nk", "the text is kept after a reload");
await page.click('nav button[data-tab="stats"]');
check(await page.locator("#stats .ptd").count() === 30 && /in a row at your goal of 15 min/.test(await page.textContent("#stats")) && await page.locator("#stats .ptd.today i").evaluate(e => e.style.height !== "0.0%"),
  "Stats shows practice time for the last 30 days, today's bar and the streak");
await page.hover("#stats .ptd.today");
check(/^\w{3} \d+ \(today\): /.test(await page.textContent("#pt-read")), "pointing at a day shows its time: " + await page.textContent("#pt-read"));
await page.click('nav button[data-tab="free"]');
await page.selectOption("#f-every", "10"); await page.selectOption("#f-n", "3");
await page.click('nav button[data-tab="setup"]'); await page.selectOption("#u-input", "char"); await page.selectOption("#u-preset", "qwerty");

// data and settings saved under the old name (Key Reach) move to the new one
{
  const ctx = await browser.newContext(), p = await ctx.newPage();
  p.on("pageerror", e => errors.push(String(e)));
  await p.goto(url + "no-app-here");
  await p.evaluate(() => new Promise((ok, fail) => {
    localStorage.setItem("keyreach.settings", JSON.stringify({ format: 1, guided: true, qlabels: false }));
    const r = indexedDB.open("keyreach", 1);
    r.onupgradeneeded = () => { const d = r.result; d.createObjectStore("attempts", { autoIncrement: true }); d.createObjectStore("holds", { autoIncrement: true }); d.createObjectStore("meta"); };
    r.onsuccess = () => { const d = r.result, t = d.transaction(["attempts", "meta"], "readwrite");
      t.objectStore("attempts").add({ t: 1, sid: 1, keys: ["s", "f"], mode: "pairs", rep: 2, ivs: [90], at: Date.now(), day: "2026-01-01", k: "stagger|std|std" });
      t.objectStore("meta").put(2, "stagger|std|std");
      t.oncomplete = () => { d.close(); ok(); }; t.onerror = () => fail(t.error); };
    r.onerror = () => fail(r.error);
  }));
  await p.goto(url);
  await p.waitForFunction(() => window.__pks?.store().attempts.length === 1, null, { timeout: 5000 }).catch(() => {});
  const st = await p.evaluate(async () => ({ n: window.__pks.store().attempts.length, dbs: (await indexedDB.databases()).map(d => d.name),
    oldSet: localStorage.getItem("keyreach.settings"), newSet: !!localStorage.getItem("pinkeyswear.settings") }));
  check(st.n === 1 && !st.dbs.includes("keyreach") && st.dbs.includes("pinkeyswear"), `timing data saved as Key Reach moves to PinKey Swear (${st.n} attempt; ${st.dbs.join(", ")})`);
  check(await p.locator("#guide").isHidden() && !(await p.locator("#u-qlabels").isChecked()) && st.newSet && st.oldSet === null, "settings saved as Key Reach are kept and moved");
  await ctx.close();
}
check(await page.evaluate(() => { const m = document.querySelector("header .motto"); return m?.textContent === "This is my last layout." && m.nextElementSibling?.id === "guide-show"; }), "the header says the motto, just before the help button");
check(errors.length === 0, "no page errors" + (errors.length ? ": " + errors.join(" | ") : ""));
await browser.close(); server.close();
process.exit(failed ? 1 : 0);
