# Data model and sync

Tables are created by [schema.sql](schema.sql).

## How the fields work

- `foods.units` holds alternative units as `[{"unit": "tbsp", "factor": 15}]`, where 1 tbsp = 15 base units.
- Entry calories = `food.calories × qty × factor / base_qty`. The factor is 1 for the base unit.
- `nutrients` uses the paste format’s keys, such as `protein_g`. Unknown values are `null`, never 0.
- Entries copy the food name, calories and nutrients, so editing a food never changes past days.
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
