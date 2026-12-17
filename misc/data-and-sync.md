# Data model and sync

Tables are created by [schema.sql](schema.sql).

## How the fields work

- `foods.units` holds alternative units as `[{"unit": "tbsp", "factor": 15}]`, where 1 tbsp = 15 base units. Renamed units stay in the same list with `renamed_to` (below).
- Visible units also keep the amounts as typed: `{"unit": "g", "factor": 0.1, "qty": 10, "base": 1}` is 10 g = 1 floret. `factor` = base ÷ qty, unrounded, and every calculation uses `factor`; `qty` and `base` are only for showing the row the same way next time, and are ignored if they don't agree with `factor`. Units saved without them show as 1 unit = factor main units when the factor is 1 or more, otherwise 1 ÷ factor units = 1 main unit (`Logic.unitPair()`). A saved factor changes only when its row is edited, or when factors are converted because the main unit changed, and then `base` is converted with it (`qty` stays). Hidden units have no `qty` or `base`.
- Rescale (food page) keeps the nutrition per gram and saves full precision; only the form rounds, to 2 decimals. Results go through `Logic.tidy()`, which snaps away float noise (110.25000000000001 becomes 110.25) and leaves every other value at full precision, so 255 g → 175 g → 255 g returns the original numbers, even across saves. Within one visit the page also rescales from the food as it was before the last Apply. A new main unit keeps the old one as an other unit (its typed amounts swapped, 10 g = 1 floret becoming 1 floret = 10 g) and divides every other factor, hidden ones included, by the new unit's factor. Entries, combos and baskets are never touched, and recipes keep their totals.
- Entry calories = `food.calories × qty × factor / base_qty`. The factor is 1 for the base unit.
- `nutrients` uses the paste format’s keys, such as `protein_g`. Unknown values are `null`, never 0.
- Names come from the food: past entries always show the food's current name (looked up by `food_id`), even for archived and deleted foods. `entries.food_name` is still filled in when an entry is logged, but only as the fallback when the food can't be found; renaming a food never rewrites old entries. Calories and nutrients stay as logged, so editing a food never changes past days' numbers. Copies use the food's current nutrition.
- When a food loses a unit (its main unit changes, or another unit is renamed or removed), the old unit stays on the food as a hidden unit, `{"unit": "floret", "factor": 1, "renamed_to": "florets"}`, so entries, combos, recipes and baskets that use it keep working without being edited. Hidden units are found by `unitFactor()` but not listed by `unitsOf()` or the food form; they show as their `renamed_to` name and take that unit's factor. Renaming again points every older name at the newest one; changing back removes the hidden unit that matches a visible one. Anything entering the basket with an old name switches to the new one (same amount).
- Saving a unit change (food form, paste with **Update it**, **Turn into a recipe**) asks only if the old unit is used somewhere. Same calories per unit (within 1%, both above 0) is a rename, saved without asking. Otherwise it asks: same unit with a new name (hidden unit), or a different unit, n old = m new (kept as a visible unit, with those amounts when the new unit is the main unit; if it was the main unit, the other units' factors are converted too, except any edited in the same save). `Logic.planUnits()` decides.
- Foods edited before hidden units existed are repaired once after the first sync (`Logic.unitRepairs()`): a used unit the food no longer has gets a hidden unit when the calories per unit from its latest entry match one of the food's units within 1%; otherwise the same question is asked when the food is copied, edited or opened in Foods. Only foods change, never entries; it is safe to run again.
- Recalculating recipes never saves a lower total because an ingredient's unit is unknown: that recipe is left alone and named in a message.
- `combos.items` is `[{"food_id", "qty", "unit"}]`.
- `foods.recipe` is `{"servings", "items": [{"food_id", "qty", "unit"}]}` for recipes and null otherwise. A recipe's calories and nutrients are per serving. The app sends the `recipe` column only on recipe foods, so ordinary foods still sync before the column exists.
- `foods.thumb` is an optional photo: a 96 × 96 px square (shown at 32 px) as a WebP (or JPEG) data URL of at most 20,000 characters, null for none. It is made on the device (centred square, quality 0.7, lower if it doesn't fit); the original photo is never stored. It syncs with the food (always sent, so the column must exist), is in the JSON backup but not the CSV, and is never copied into entries: lists look it up by `food_id`. Only `data:image/webp`, `jpeg` or `png` URLs are shown, set through `img.src`.
- Nothing is hard-deleted. Set `deleted_at`, so the deletion syncs to other devices.


## Sign-in and sync

- Reuse the sign-in code and the `jenfly-supabase-auth` session key from Meal Planner’s `sync.js`. A device already signed in to a sibling app is then signed in here.
- Supabase already allows redirects to `https://jenfly.github.io/**` and `http://localhost:8000/**`, so sign-in needs no new setup. Keep the Google client in Testing mode.
- Replace the whole-document sync with row sync. The app reads and writes IndexedDB, queues changed rows, and upserts them in the background.
- Use IndexedDB, not `localStorage`, because all the apps share one storage limit on `jenfly.github.io`.
- Generate row IDs on the device with `crypto.randomUUID()`, so retries can’t create duplicates.
- Push foods before entries, since each entry must point to an existing food.
- Pull rows changed since the last pull, with a 5-minute overlap, ordered by `updated_at, id`. Fetch in pages until one comes back short: Supabase returns at most 1,000 rows per request by default, and the import has 1,004.
- If two devices edit the same row, the last one to sync wins.

## Service worker

Meal Planner and Journal currently delete every cache on `jenfly.github.io` that isn’t theirs when they update. That would wipe this app’s offline files. Change their `activate` filter to delete only their own old caches, as Well Tended does:

```js
keys.filter((k) => k.startsWith('meal-planner-') && k !== CACHE_NAME)
```

Use `journal-app-` in Journal and `food-log-` in this app.
