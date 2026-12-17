# CSV import

The import reads `foods.csv` through a file picker and creates 124 foods and 1,004 entries. Never commit the CSV, because the repo is public.

## Rules

1. **Parse as real CSV.** Some values contain quotes, commas and inch marks. Trim the headers and units (` Piece  ` has a trailing space).
2. **Convert times with `America/Los_Angeles`.** `Consumed At` is in UTC. Don’t use `America/Vancouver`: current time zone data puts BC on permanent daylight time, which shifts the December 2026 rows by an hour.
3. **Turn the hour into a slot.** Use the nearest of: 4 breakfast, 10 AM snack, 12 lunch, 15 PM snack, 17 dinner, 21 late snack. Two October rows fall an hour off these.
4. **Keep blanks as `null`.** The `P` column is phosphorus.
5. **Merge two pairs of names.** `Levantine Flavours Falaf` becomes `Falafel - Levantine Flavours`, and `baby carrots` becomes `baby carrot`.
6. **Group foods by name and brand.** Nutrients in the CSV are totals for the amount eaten. Take each food’s base quantity and nutrients from its largest-quantity row, which keeps rounding error under 0.01 calories.
7. **Add alternative units for three foods:**

| Food | Base unit | Alternative |
| --- | --- | --- |
| Loads of Raisins Raisin Bran | g | 1 cup = 55 g |
| Natural Peanut Butter, Crunchy | g | 1 tbsp = 15 g |
| sugar cookie | large (4" diameter) | 1 medium (3" diameter) = 0.667 large |

8. **Copy entry values straight from the CSV.** Don’t recalculate them.
9. **Build each ID from the row’s contents.** Hash the original row for entries, and name plus brand for foods, into a UUID. Skip IDs that already exist, so running the import twice adds nothing and keeps later edits.

### As built

- Logic lives in `importer.js` (pure, tested in Node by `tests/import-test.js`).
- Entry IDs hash the local date, meal slot, food name, brand, quantity, unit and which repeat of that line it is, not the whole raw row. `Created At` is left out so the catch-up CSV (made from screenshots, repeating Dec 13) matches export rows and skips them.
- Food IDs hash name + brand (case-insensitive). If a food with the same name and brand is already on the device (e.g. pasted), entries attach to it instead of creating a second food.
- Rows already on the device are skipped even if deleted since, so a re-import never brings back a deleted entry.
- An entry's `created_at` is the row's `Created At` plus its row index in ms (import time plus index when blank), so foods logged together keep the file's order. Re-importing updates only `created_at` on live entries already here whose value differs (rows with a `Created At` only); the preview shows how many will be reordered.
- For the three foods with alternative units, the base row is the largest-quantity row in the base unit.
- The two October rows an hour off (22:00 and 18:00 local) land in late snack and dinner.

## Checks

Show a preview before saving, and make these automated tests:

| Check | Expected |
| --- | --- |
| Foods | 124 |
| Entries | 1,004 |
| Days with entries | 85 |
| Average, Oct 22, 2025 to Jan 8, 2026 | 1,770 calories over 79 days |
| Dec 5, 2025 | 2,478 calories, 17 entries |
| Dec 11, 2026 | 2,329 calories, 9 entries |
| Dec 13, 2026 | 2,058 calories, 12 entries |
| Second import of the same file | 0 rows added |

## Catch-up days

The export ends on the evening of Dec 13, 2026. Days logged in Track after that arrive as a second CSV with the same columns, made from day screenshots, and go through the same import. Include Dec 13 in the screenshots to catch anything logged after the export.
