# CLAUDE.md

Food Log: a small offline-first PWA that replaces Track as the daily food log. Vanilla JS, no build step, no npm dependencies, GitHub Pages (public repo `jenfly/food-log`). Data lives in IndexedDB on the device and syncs per row to tables in the Supabase project shared with Meal Planner, Journal and Well Tended.

## The plan

The build plan is split into `misc/`. Read the relevant file before changing behaviour; decisions there are settled.

- `misc/plan.md`: scope, decisions, build stages and checklist
- `misc/schema.sql`: the three tables (run once in the Supabase SQL editor)
- `misc/data-and-sync.md`: field rules, sign-in, row sync, service worker
- `misc/import.md`: CSV import rules and the expected numbers
- `misc/paste-format.md`: the JSON paste format and the Claude Project instructions
- `misc/screens.md`: Day, Basket, Trends and Foods
- `misc/combos-and-recipes.md`: Stage 6 combos, suggestions and recipes

Build one stage at a time and check it before starting the next.

## Files

Classic `<script>` tags, loaded in this order. No modules, no bundler.

- `logic.js`: pure functions (slots, dates, nutrition maths, row shapes, pull queries). No DOM, no storage, no network. Keep calculation and date logic here (import logic in `importer.js`) so it stays testable in Node.
- `db.js`: IndexedDB store (`foods`, `entries`, `combos`, `outbox`, `meta`). `putLocal()` writes rows and queues them for push in one transaction.
- `sync.js`: Google sign-in through Supabase (PKCE, session in localStorage `jenfly-supabase-auth`, shared with the sibling apps) and row sync: push the outbox (foods, then entries, then combos) as upserts, then pull changes since the last pull minus 5 minutes, keyset-paged on `updated_at, id`. Plain `fetch`, no supabase-js.
- `importer.js`: Track CSV import (pure). Stable hashed IDs, so re-importing adds nothing.
- `app.js`: UI. Renders template strings; one delegated click handler keyed on `data-action`. Every write goes through `save()`, which calls `Sync.noteLocalChange()`. Escape user text with `esc()`.
  - Sheets (`showSheet()`/`closeSheet()`): one at a time in `#sheet-root`; the first one pushes a history entry so the phone's back gesture closes it.
  - Swipe rows (`swipeRow()`): pointer events with `touch-action: pan-y`, so only a sideways drag opens a row; one open at a time.
  - Basket: `{ date, slot, items }` in IndexedDB `meta` (device only, never synced). Items point at foods, so logging uses the food's current nutrition.
  - Undo: `toast(msg, { label: 'Undo', fn })`. Deletes are soft (`deleted_at`), so undo just clears it.
  - Snacks view (`view.snacks`, menu > Day view): `separate` or `combined`, in localStorage `food-log-snack-view`, read before the first draw. Display only: `Logic.slotGroups()`/`groupForSlot()`/`dayGroups()` group the six slots into meals (the group key `snacks` covers all three snack slots); Meal pickers (basket, entry) always list the six slots; adding from Snacks starts the basket at the group's `saveAs` (`pm_snack`), and Log saves whatever slot the basket shows. `rankFoods()`/`rankCombos()` take `slots`.
  - Trends (`renderTrends()`): range (saved on the device) and nutrient (always opens on calories) feed `Logic.trendRange()`, `trendSummary()` and `trendBars()`; `trendUnit()` picks what a bar covers (day, 7-day block or month). Ranges end yesterday unless Include today is checked (off by default, saved on the device as `food-log-trend-today`); only logged days count; days without a value for the nutrient are left out, never 0.
  - Combos: `Logic.commonCombos()` finds foods logged together (suggestions on Add and in Foods > Combos); `rankCombos()` orders saved ones. Saved from the basket or a suggestion; listed under Foods > Combos. A combo puts each food in the basket.
  - Recipes (`openRecipe()`): a food with `recipe: { servings, items }`, base 1 serving, per-serving numbers from `Logic.recipeFood()`. Ingredients are picked with the Add page in pick mode (no recipes as ingredients). Saving a food recalculates the recipes that use it (`refreshRecipes()`).
  - Food photos: rows call `thumbHTML(foodId)` (bowl placeholder), then `fillThumbs(root)` swaps in `food.thumb` via `img.src` after `Logic.safeThumb()`. `showSheet()` fills its own content; lists rendered later fill themselves. The photo control (`photoRowHTML()`) is on the food and recipe pages; `makeThumb()` crops and encodes with `Logic.thumbCrop()`/`pickThumb()`. The file input `#photo-file` lives outside the sheets in `index.html`, like `#import-file`.
  - Names and units: past entries show the food's current name (`Logic.entryName()`; `food_name` is only the fallback) and their unit under its current name (`Logic.currentUnit()`). Calories and nutrients stay as logged. A unit a food loses stays as a hidden unit `{ unit, factor, renamed_to }`; saving a unit change goes through `Logic.planUnits()`, which can return a question that `askUnit()` shows over the page (Cancel returns to the form unsaved). `runUnitRepair()` fixes foods edited before this, once after the first sync; `askFoodUnits()` asks about what it couldn't fix when the food is copied, edited or opened. Basket rows that can't be logged say why (`basketLines()` gives `problem`), and so does the line above Log.
  - Other units (`unitRowHTML()`/`readUnitRows()`): rows are `[qty] [unit] = [base] <main unit>`, saved as `{ unit, factor: base / qty, qty, base }`; `Logic.unitPair()` shows older units readably. `foodDraft.rows` remembers each row's saved unit, so an unedited row keeps its exact factor.
  - Number fields (`remember()`/`setNum()`/`getNum()`): amount, calories and nutrients show 2 decimals; `foodDraft.exact` keeps the full value while the field still shows it, so an unedited field saves unchanged.
  - Rescale (`openRescale()`/`applyRescale()`): existing non-recipe foods; starts at `Logic.usualAmount()`, computes with `Logic.rescaleFood()` from `formFood()` (or from `foodDraft.rs.src`, the food before the last Apply, if nothing changed since), fills the form only. A new main unit re-renders the rows and puts converted hidden units in `foodDraft.hidden`, which `planUnits()` uses instead of the saved ones. Saving with only Amount typed over asks `askMismatch()`.
  - Food page (`openFoodForm()`): full screen; new foods get the paste box (`Logic.parsePasteFood()` fills the form, nothing saves until Save). Same name and brand offers "Update it". Existing foods and recipes have Add to basket (`addFoodToBasket()`, at `Logic.lastUsed()`): it saves any edits first, and writes nothing if `Logic.sameFoodData()` says nothing changed. Export (menu) uses `Logic.exportBackup()` and `Logic.entriesCSV()`.
- `sw.js`: cache-first app shell. **Bump `VERSION` whenever a cached file changes**, and add new files to `SHELL`. It deletes only `food-log-*` caches.

Rules that are easy to break:
- Today's date comes from `Logic.localDateISO()`, never `toISOString()`.
- Missing nutrients are `null`, never 0. Totals report how many items had a value.
- Show an entry's name with `Logic.entryName()`, never `entry.food_name`. Never rebuild `food.units` from the form's rows alone: hidden units must survive (`Logic.planUnits()` keeps them).
- Never save the group key `snacks` as an entry's slot: it is a display key only.
- Never hard-delete: set `deleted_at`.
- Row IDs come from `crypto.randomUUID()` on the device (imported rows use content hashes instead).
- Never commit CSV exports or real food data (`*.csv` is gitignored). Test data must be invented, except tests that read the real CSV from a path outside the repo.

## Running and testing

```
python3 -m http.server 8000        # then http://localhost:8000 (allowed as a sign-in redirect)
node tests/test.js                 # logic.js
node tests/units-test.js           # renamed foods and units (logic.js)
NODE_PATH=~/.local/node_modules node tests/sync-test.js   # db.js + sync.js, fake IndexedDB + fake Supabase
FOODS_CSV=/path/to/foods.csv node tests/import-test.js    # importer.js; without FOODS_CSV the real-export checks are skipped
NODE_PATH=~/.local/node_modules node tests/day-smoke.js  # Day screen + basket in jsdom (real index.html and scripts)
```

`day-smoke.js` also needs jsdom (`npm install --prefix ~/.local jsdom`). `sync-test.js` needs `npm install --prefix ~/.local fake-indexeddb` (a dev tool, not an app dependency).

## Screenshots for every UI change

Show screenshots of each affected view, with realistic invented data, before calling a UI change done. `node tests/shoot.js <out-dir> 390x780 <url>...` captures pages with headless Chrome; the URL hash names the file. Seed data by serving a scratch copy of the app whose `index.html` loads a seed script before `app.js`.

## Style

Layout follows Track's density (decided Dec 16, 2026): one top bar (Day / Trends / Foods tabs, basket, menu), a slim date row, the day's calories only (no macros on the Day screen for now; a configurable second number may come later), then a shaded band per meal with compact one-line rows and calories in a single right-hand column. Add and Basket are full-screen pages; the basket shows protein, carbs and fat under its total. Colours are Meal Planner's sage palette, brightened (`--card` is white, `--paper` and `--band` are light creams). No placeholder or hint text in inputs, no chevron icons. Foods can have a small photo (32 px square, left of the name; stored at 96 px); foods without one show the bowl placeholder (`ICON.bowl`), so names line up.
