# PinKey Swear

*This is my last layout.*

A typing practice site for learning a new keyboard layout. It measures how your own fingers move from key to key, then uses those times to choose what you practise. It is for understanding your typing, not for racing: every number comes with how sure it is.

## What it does

- **Calibrate**: type two keys several times in a row. This times each finger movement on its own.
- **Sequences**: short runs of 3 or 4 keys that mix both hands, closer to real typing.
- **Practice**: real words, repeated until you reach a target (a WPM goal or your own pair times). Pick letters, or click your slowest pairs, to get words that have them.
- **Free**: random words to copy, and a plain text box to type them in, or anything else. Nothing is marked wrong and nothing is timed: you just see what you pressed.
- **Stats**: daily practice time against a goal, pair times on the keyboard, drills against real typing, three-key context, each finger (with hold times), drift during the day, and how quickly the layout is getting familiar. Numbers are medians with 95% intervals, and differences the data can't tell apart yet are marked "within noise".
- **Setup**: your keyboard (row-staggered or ortho), which finger presses which key (standard, angle mod on the left, a "wide" right hand), and your layout. Presets: QWERTY, Dvorak, Colemak, Colemak-DH, Gallium and Ryroniq. Any other layout can be typed in or edited by swapping keys.

It reads the characters your keyboard sends, so it works with kanata or an OS layout without switching to QWERTY. To try a layout without changing your setup, choose to emulate it on a plain QWERTY keyboard.

Your data stays in your browser and is never sent anywhere. Setup shows how much is saved, and has export, import and clear.

## Run it

Open `public/index.html` in a browser, or serve the `public/` folder from any web server. Pages opened as `file://` may not keep your data, so a server is better for regular use.

## Deploy

Copy `public/` (`index.html`, `app.js`, `style.css`) to a web server. It works in a subdirectory.

For the finest timer, send these two headers with the page:

    Cross-Origin-Opener-Policy: same-origin
    Cross-Origin-Embedder-Policy: require-corp

With them, browsers time key events to about 5 µs. Without them, Chrome rounds to 0.1 ms and Firefox to 1 ms, which is still far below what an ordinary keyboard can resolve. Setup → saved data shows the resolution you are getting.

nginx:  `add_header Cross-Origin-Opener-Policy same-origin; add_header Cross-Origin-Embedder-Policy require-corp;`
Caddy:  `header { Cross-Origin-Opener-Policy same-origin  Cross-Origin-Embedder-Policy require-corp }`

Saved data belongs to the exact web address (scheme, host and port), so a local copy and the deployed site keep separate data.

## Develop

No framework and no runtime dependencies: TypeScript bundled by esbuild into one file. `public/app.js` is committed, so `public/` can be deployed as it is.

    npm install
    npm run build      # src/*.ts -> public/app.js
    npm run typecheck
    npm test           # logic tests with exact, made-up times
    npm run e2e        # headless Chrome types into the real page (run `npx playwright install chromium` once)

## How it works

- **Input**: each key's character (`KeyboardEvent.key`) is mapped to a physical position through your layout. When emulating, the physical key (`KeyboardEvent.code`) gives the position and the layout gives the character. Times come from `KeyboardEvent.timeStamp`, set when the key arrives, so a busy page can't delay them. Only first key to last key is timed: finding the keys costs nothing.
- **Runs** (`src/engine.ts`): the first try of a repeated item is a warm-up and is kept apart. A wrong key repeats the attempt. A step over 2 s is logged but not counted.
- **Model** (`src/model.ts`): calibration drills give the cost of each pair; sequences and first tries of words give in-context times. Targets scale drill costs by your measured in-context/drill ratio and add three-key adjustments. Each day's overall speed is corrected before days are combined.
- **Data** is kept apart for each board and finger map. Words and sequences count for the layout they were typed in; drills count for every layout.
- **Practice time** is counted from key presses: a pause of 5 seconds or more is a break and adds nothing.

## Licence

ISC. See [LICENSE](LICENSE).
