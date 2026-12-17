# Plan overview

Split from the original build plan (Dec 16, 2026). Other parts: [schema.sql](schema.sql), [data-and-sync.md](data-and-sync.md), [import.md](import.md), [paste-format.md](paste-format.md), [screens.md](screens.md).

## Scope and decisions

Build a small PWA that becomes the main food log, with all data in Supabase. About 40 foods make up 78% of past entries, so logging a repeat food quickly matters more than capturing new ones.

| Topic | Decision |
| --- | --- |
| Stack | Vanilla JS, no build step, GitHub Pages, public repo named food-log under `jenfly` |
| Cost | Free tools only: no paid APIs or API keys |
| Storage | Real tables (foods, entries, combos) in the existing Supabase project |
| New foods | Send a Track screenshot or label photo to a Claude Project, then paste the result into the app |
| Track | Used for lookup only once the app is live |
| Display | Calories are the main focus; all other nutrients are one tap away for a food, meal or day, and can be charted in Trends |
| Meal slots | Breakfast, AM snack, lunch, PM snack, dinner, late snack |
| Meal Planner | Separate app for now; it can share combos later |

**Not in this build:** OCR, barcode scanning, food database APIs, AI calls from the app, exercise, weight and goals.


## Build stages

Stages 1 to 4 are enough to stop logging in Track. Finish and check each stage before starting the next.

1. **Foundation.** Create the repo, app shell, service worker and tables. Add sign-in and row sync, and fix the cache cleanup in Meal Planner and Journal.
   - Done when a test food added on the phone appears on the computer, and one added offline syncs later.
2. **Import.** Build the CSV import with its preview and automated tests.
   - Done when every number in the Checks table matches.
3. **Day screen.** Add browsing, quick add, the basket, swipe to copy or delete, editing, undo, and nutrition details for entries, meals and days.
   - Done when a full day of usual foods can be logged from recents without typing a food name, and a past lunch can be copied, adjusted and logged to another day in one go.
4. **Paste food and export.** Add the paste box, manual form, and JSON and CSV export.
   - Done when the pizza example saves correctly and half a pizza logs as 450 calories.
5. **Trends.** Add averages, the weekly chart and the nutrient picker.
   - Done when Oct 22 to Jan 8 shows 1,770 over 79 days.
6. **Combos and recipes.** Add saved combos, saving a basket as a combo, and suggestions from history; recipes as foods made from other foods ([combos-and-recipes.md](combos-and-recipes.md)).
   - Done when banana + yogurt and the kale salad kit both appear as suggestions.


## Checklist

Keep logging in Track until stage 4 works.

- [ ] Scan a barcode in Track and check that it shows the same nutrition panel as View Food
- [ ] Create the Food label reader Project and try it with one screenshot and one label
- [ ] Run the SQL in Supabase
- [ ] Give this plan to Claude Code and build stages 1 to 4
- [ ] Screenshot every Track day from Dec 13 onward, and have Claude turn them into the catch-up CSV
- [ ] Import both CSVs, then start logging in the new app
