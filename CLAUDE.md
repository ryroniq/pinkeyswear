# PinKey Swear

A typing-practice website that measures how each user's own fingers move, and uses those measurements to drive practice and, later, layout design. It sits in the same space as keybr.com, monkeytype.com and ngram-type, but it is for understanding and analysis, not competition: per-finger and per-pair stats, preferences, habits, fatigue, efficient practice, and optional layout optimization.

The owner is the main user (niche field), but the site is public, so a first-time visitor must not be confused. The owner can code, but mostly lets Claude write the code. The owner uses kanata with a custom layout, an angle mod on the left hand and sometimes a "wide" right hand.

## How to work here
- **Propose before large changes.** For a new feature or a structural change, outline the approach first and ask about decisions that are the owner's to make. Small fixes: just do them.
- **Build in stages.** Test headless before calling anything done: `npm test` and `npm run e2e` must both pass, and add tests for new behaviour.
- **Look at UI changes.** Check them in a headless screenshot, in light and in dark mode.
- **Numbers come with uncertainty.** When analysing data, report every number with its interval, and say plainly when a difference is within noise.
- **Write plainly.** User-facing text is short and literal, with no jargon a visitor wouldn't know. Use sentence case, except tab names.

## Commands
    npm install          # esbuild, typescript, tsx, playwright, @types/node
    npm run build        # src/main.ts -> public/app.js (esbuild, IIFE bundle, so public/index.html also works from file://)
    npm run typecheck    # tsc --noEmit (src only)
    npm test             # node:test via tsx: test/*.test.ts, logic with exact, made-up times
    npm run e2e          # test/e2e.mjs: serves public/ with COOP/COEP, drives headless Chrome with real key events
                         # needs `npx playwright install chromium`, or CHROME=/path/to/chrome
`public/app.js` is a build output but is committed, so `public/` can be deployed as it is. Rebuild after every change to `src/`.

## Deploy
Static files only: copy `public/` to the owner's web server. Optional headers `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp` give about 5 µs timer resolution instead of 0.1 ms (Chrome) or 1 ms (Firefox). Under COEP every cross-origin resource needs CORS or CORP: the Google Fonts `<link>` therefore carries `crossorigin="anonymous"`. Keep that in mind for anything else loaded from another origin.

## Architecture
No framework, no runtime dependencies. Logic is pure TypeScript and tested in Node; `main.ts` is the only file that touches the DOM.

| file | role |
|---|---|
| `src/geometry.ts` | key positions (named by the QWERTY character at that spot: an id, not what the key types), board shapes (row-stagger, ortho), finger maps (left std/angle, right std/wide), home keys, step kinds |
| `src/layout.ts` | the user's layout (and `layoutId`, a short tag of what it types where): 3 rows of tokens on the positions in `ROW_IDS` order; `_` or a word (`@mod`, `@nav`) = a key that types nothing. Presets (one list in Setup, kept short): QWERTY, Dvorak, Colemak, Colemak-DH, Gallium (Rowstag), and the owner's Ryroniq, each with a wide version and, where the layout defines one, an angle version (Colemak-DH); `presetOf` recognises any version. QWERTY stays the default |
| `src/engine.ts` | `Run`: state machine fed with `press(position, key, timeStamp, code)` and `release(code, timeStamp)`. Warm-up, retry on a wrong key, repeat N times or until a target with a cap, requeue once. Writes `Attempt`s and `Hold`s to a `Store` |
| `src/drills.ts` | pair sets (reach, home, all, double, switch; gaps = least-measured pairs first), balanced picking, 3–4 key sequences with balanced hand patterns |
| `src/model.ts` | cost model from the current store: drill pair times, in-context steps, context/drill factor, three-key adjustments, per-pair estimates (`pairEst`: the kind's cost, moved toward the pair's own drill×factor and in-context times as they add up, weight `PRIOR_WEIGHT`), targets (model or WPM), `excess()` for practice focus, and the summaries shown in Stats |
| `src/stats.ts` | median, percentile-bootstrap CI of the median and of a difference (seeded RNG: deterministic), shuffle |
| `src/words.ts`, `src/words-en.ts` | vocabulary parsing (`word` or `word:count`; rank gives a Zipf weight), filter (min length, typeable, at least one selected letter), n-gram chunks from words, weighted draw without replacement. The built-in list (~900 words) was written for this app; replace it with an open-corpus list when there is network access (check the licence) |
| `src/heat.ts` | the pair heat map in Stats: cells for a picked key (from or to it), shared time edges, against-kind bins (within noise = neutral) |
| `src/days.ts` | local day of a time; per-day offsets (median polish) with intervals; which days are pooled (`MIN_SHARED`) |
| `src/persist.ts` | export file format 1 (parse with plain errors, merge without duplicates, new run ids for imported runs), byte size |
| `src/db.ts` | IndexedDB: load everything, append records, clear, move data from the old `keyreach` database once (browser only; tested by e2e) |
| `src/live.ts` | "your numbers" in the drill sidebar (under the settings; both fold away, kept in settings). Calibrate: the pair just typed, set coverage, today's counts, drift, the context/drill factor. Sequences: the sequence just typed, three-key contrasts. Practice: this run (reached, tries, first-try WPM), its slowest steps against a model without the run (a click puts the letters in the filter), the factor today and the day before. main.ts flashes a value the last attempt changed (rows are matched by key) |
| `src/practicetime.ts` | daily practice time toward a goal: each key press adds the gap since the previous one, unless it is a break (`IDLE_MS`, 5 s); per day and tab; pruned to 90 days; the bar's text; the last days and the streak for Stats |
| `src/trylog.ts` | the Practice log: `WordLog` (one tab per word, newest first; selection moves to a new word when its first try ends, or to a picked tab), colour band of a time against its reference (±10%, 10–25%, over 25%), one px-per-ms scale for all rows (step bars and whole-word bars apart; long words wrap), whole-word bars split by step (`barSegs`: placed by running total, so the gaps don't lengthen a bar; the actual one coloured per step and faded where cut), row HTML |
| `src/main.ts` | UI: tabs, keyboard drawing with numbered targets and arrows, the layout drawn in Setup (two clicks swap keys; the text stays the source), cue line, last-tries panel, the Free tab (words and text box), stats tables, setup. `window.__pks` exposes `store`, `model`, `run`, `S` for e2e tests and the console |

## Invariants: don't break these
- **Input is by character, not by physical key code**, unless the user picks emulation. By default `e.key` (lower-cased) is mapped to a position through the layout, so kanata and OS layouts work without switching to QWERTY. With Setup → typing → emulate, `e.code` gives the position (`CODE_POS`, geometry.ts) and the layout gives the character, so a layout can be tried on a plain QWERTY keyboard (kanata off or passing keys through). Otherwise `e.code` is only used to pair a keyup with its keydown, for hold times.
- **Times are `KeyboardEvent.timeStamp`**, never `performance.now()` inside the handler: a busy main thread must not shift them. Keep sub-millisecond values (rounded to 0.1 ms).
- **Only first key to last key is timed.** Finding the keys costs nothing. A step over 2000 ms (`MAX_STEP`) is logged but not counted.
- **Warm-up, timed and cued data are never mixed.** In a repeated item, rep 1 is warm-up. "In context" means sequences and the first try (rep ≤ 1) of practice words. Later tries of the same word are drill-like.
- **Data from different finger maps or boards is never mixed.** The store key is `board|left|right`. Positions are physical, so a changed layout doesn't split the store, but each attempt carries `lay` (`layoutId`, layout.ts): drills count for every layout, in-context data only for the current one (`onLayout`, model.ts), because it also measures how well the layout is known. Untagged older data counts as the current layout.
- **Days are pooled only after a day correction.** A session is a calendar day (`Attempt.day`). `correctDays` (model.ts) takes each day's additive offset out (`dayOffsets`, days.ts: median polish on pairs typed on more than one day, drill and in-context kept apart), so pooled times are in the latest day's terms. A day other than the latest with fewer than `MIN_SHARED` shared measurements is left out of the model, never pooled uncorrected. Drift and hold times use today only. A mixed model can replace this later.
- **A wrong key repeats the attempt.** Other policies may come later, as options.

## Lessons from early measurements (one typist; design constraints)
1. Drill times are optimistic: hand switch 53 ms in drills against 82 ms in sequences. Targets and layout scores must be calibrated against in-context typing. This is why the model has the context/drill factor (default ×1.3 until 15 steps are measured both ways).
2. Speed changes from day to day (about 23 ms between two days) and with practice. Compare within a session, or correct for session effects.
3. Three-key context matters: a second same-hand roll in a row costs more, and a switch after a roll is cheap. Bigram-only models miss this. The `THREE_KEY` defaults come from those measurements; the Stats tab measures them per user.
4. Comfort and speed go together for the owner, so speed stands in for comfort. Fatigue and strength aren't measured directly yet; hold times and drift during a session are the first signals.
5. Conventions don't hold for every individual (e.g. a fast left pinky, slow inner diagonals). Find out per user; don't assume.
6. A layout optimizer needs a home-row cost, or it moves frequent letters off the home row (reaches are nearly free in drills).
7. Different finger maps, different layouts, and warm-up against timed presses must be stored and tagged separately.

## Product decisions so far
- **Name:** PinKey Swear (the capital K is the pun: pinky, key, and the swear of "this is my last layout"); `pinkeyswear` in storage names, `pinkey-swear` in file names. It was called Key Reach: on load, the `keyreach` database and `keyreach.settings` move to the new names (db.ts, main.ts), and export files with `app: "keyreach"` still import. The header shows the motto "This is my last layout." just before the help button.
- **Look:** the PinKey Swear palette (oxford-blue band, white panels, magenta `--hot` for targets, finger colours, light and dark via `light-dark()`), with Red Hat Display and Red Hat Text. Keyboard-first, minimal.
- **Defaults are for a first-time visitor:** QWERTY layout, standard finger map. A preset follows the finger map (wide and angle versions) unless the user typed their own layout.
- **First visit:** a guide over the tabs (what the site is, the tabs in order, privacy, tap-hold) opens until "Got it" (`guided` in settings; Reset settings or the header link brings it back). One line under the tabs says what each tab is for (`TAB_HINT`, main.ts). Keep both short and in step with the tabs.
- **Practice:** no keybr-style unlocking. The user selects letters, and only words containing at least one of them are drawn (toggleable). Words shorter than 4 letters are left out by default; short sequences are covered by the n-gram chunks. The vocabulary can be selected, or pasted by the user (as in monkeytype).
- **Free** (tab name is a placeholder; the owner will name it): random words from the practice word list and filters (shared settings), 1, 3 or 5 at a time, new ones every 5, 10 or 20 s (the clock runs only while the box has focus) or on Tab, and a plain `<textarea>` to type them or anything else. Nothing is checked, timed or recorded: for building muscle memory without the stress of backspacing or of hidden typos. Emulating, the box's keydown inserts the layout's character (`execCommand("insertText")`, so undo still works); cursor, lines, copy and paste stay the browser's. The text is kept in localStorage (`pinkeyswear.free`).
- **Practice time:** one daily total toward one goal (setting `goal`, minutes, default 15, 0 = off), kept per tab so the panel can show a breakdown. Counted from key presses in runs and in the Free box only; a pause of 5 s or more adds nothing, so time away never counts. Stored in localStorage (`pinkeyswear.time`, day → tab → ms), not in the timing data or the export; records older than 90 days are deleted. Stats starts with it: the last 30 days as bars against the goal line, the streak of days at the goal (today doesn't break it until the day is over), and 7- and 30-day totals. A save adds this page's unsaved time to what's stored, so two open pages don't overwrite each other. The bar sits on the right of the line under the tabs; the timer resolution is in Setup → saved data.
- **Pass rules:** a WPM goal (5 keystrokes = 1 word, over timed steps) or the user's own pair times within a tolerance. The cap on tries is set by the user; an item that isn't reached comes back once at the end.
- **Saving:** settings in localStorage (`pinkeyswear.settings`, format 1), timing data in IndexedDB (`pinkeyswear`, one record per attempt and hold, appended after every press and release). Records get `at` (epoch ms) and `day` when saved. Setup → saved data shows the size, and has export/import (JSON file, format 1, timing data only; import skips duplicates and gives imported runs new ids), clear timing data, and reset settings, each confirmed in the page (no browser dialogs).

## Roadmap (not yet decided in detail: ask before starting)
- Mixed model with a per-day term, to replace the median-polish day correction, once there is enough data to fit it.
- Compacting stored data if it grows too fast (hold times are about 70% of the bytes: about 110 bytes per keystroke in all).
- Split boards; finger-map editor.
- Comparison of two layouts on the user's own data; optimizer with constraints (fixed keys, mnemonic groups, home-row cost).
- Other mistake policies; other languages; an optional account and sync. Privacy: timing data stays the user's.

## Gotchas
- **Saved data belongs to the exact origin** (scheme, host and port): `localhost:8080` and `localhost:8081`, or a local copy and the deployed site, have separate data. Pages opened as `file://` may not save at all (Setup says so). Browsers can evict site data: hence export.
- **kanata tap-hold** (home-row mods) delays the keydown until kanata decides between tap and hold, which shifts timings for those keys. Mention it wherever timing quality is explained.
- **Space is ignored** while a run is active (not a mistake); unmapped printable keys count as wrong.
- **Positions without a finger** (`]` on the standard right hand; `y` and `h` on the wide one, where the line between the hands is straight) are never drilled. Characters placed there are flagged in Setup.
