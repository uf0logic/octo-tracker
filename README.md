# octo-tracker

Simple, lightweight and free fasting tracker with built-in calories calculator.

This repo contains **FastPet**, a gentle, ADHD-friendly intermittent fasting
tracker built as an installable Progressive Web App. It's plain HTML, CSS, and
JavaScript — no frameworks, no build step. Open it in a browser and it runs.

## What it does

- **Two-meal rhythm**: log when you start and finish eating; FastPet calculates
  the fasting windows in between. After the first meal of the day it targets a
  short fast (8h by default); after later meals it targets a long one (16h).
- **One primary action**: a single big button toggles between *Start Eating*
  and *Finish Eating & Start Fast*. No decision trees.
- **Grow a plant**: a small SVG plant grows leaves as you stay consistent,
  wilts a little when fasts get cut short, and gets watered after a good one.
- **Plant diary**: a 7-day heatmap of successes and misses, plus a day-by-day
  meal log you can step through.
- **Gentle by design**: dark mode by default, a 10-second Undo after each log,
  a single quiet reminder 5 minutes before a fast ends, and a press pulse for
  reassurance. Optional food notes slide up when a fast begins and can be
  skipped with one tap.
- **Private**: no account, no sign-up. Everything is stored locally in your
  browser via `localStorage`.

## Running it

FastPet works from a plain file open, but two features — offline caching (the
service worker) and the *Add to Home Screen* install prompt — require the app
to be served over `http(s)://` rather than `file://`.

To try the full experience locally, serve the folder with any static server.
For example, with Python:

```sh
cd octo-tracker
python3 -m http.server 8000
# then open http://localhost:8000 in your browser
```

Or with Node (no install needed if you have npx):

```sh
cd octo-tracker
npx serve .
```

On a phone, open the served URL and use your browser's menu to **Add to Home
Screen** to install it. After three successful fasts, FastPet also shows its own
install nudge.

## Project structure

```
octo-tracker/
├── index.html      # app shell: header, plant, timer ring, action button, panels
├── style.css       # theming (dark default + light), plant/timer/panel animations
├── app.js          # FastingTracker + Plant classes, UI wiring, SW registration
├── sw.js           # offline app-shell cache (cache-first + navigation fallback)
├── manifest.json   # PWA manifest (name "FastPet", icons, standalone)
└── icons/          # 192/512 + maskable PNG icons and their source SVGs
```

## Editing

Everything is vanilla and framework-free, so it's easy to tweak with any editor:

- All user-facing text lives in a single `STRINGS` object at the top of
  `app.js`, ready for future localisation.
- Theme colours and animations are CSS custom properties and keyframes in
  `style.css`.
- A future calorie database can hook into the food-notes flow: look for the
  `// --- CALORIE TRACKER MODULE STARTS HERE ---` markers in `index.html` and
  `app.js`. Meal notes are already saved alongside each meal record.
- Set `const DEBUG = true;` near the top of `app.js` for verbose console logs.

> Note: if you change any of the cached files, bump the `CACHE` version string
> in `sw.js` (e.g. `fastpet-v1` → `fastpet-v2`) so clients pick up the update.

## License

See [LICENSE](./LICENSE) (GNU AGPL v3).
