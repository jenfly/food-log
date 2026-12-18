# Paste format

One JSON block describes one food, whether it came from a Track screenshot or a label photo. This example comes from Track’s View Food screen, which has no other units:

```json
{
  "v": 2,
  "name": "Spinach, Thin Crust Pizza",
  "brand": "Dr.Oetker",
  "serving_qty": 1,
  "serving_unit": "pizza",
  "units": [],
  "calories": 900,
  "fat_g": 42,
  "sat_fat_g": 11,
  "cholesterol_mg": 40,
  "sodium_mg": 1370,
  "carbs_g": 97,
  "fiber_g": 9,
  "sugars_g": 10,
  "protein_g": 28,
  "potassium_mg": 1050,
  "calcium_mg": 450,
  "iron_mg": 7,
  "phosphorus_mg": null,
  "vitamin_d_iu": null,
  "source": "track_screenshot",
  "notes": null
}
```

**What the app does with it**

- Accept the JSON with or without the surrounding code fence.
- Require `v`, `name`, `serving_qty`, `serving_unit` and `calories`. If one is missing, leave it blank in the form and block saving until it’s filled in. If the text isn’t valid JSON, say so and keep it.
- Each `units` entry reads "`qty` `unit` = `equals` `serving_unit`" and becomes a `foods.units` entry with `factor = equals / qty`, `qty` and `base = equals`, so a label's "3 crackers (20 g)", pasted as `serving_qty` 20, `serving_unit` "g" and `{ "qty": 3, "unit": "crackers", "equals": 20 }` shows as 3 crackers = 20 g on the form. `units` may be empty.
- Skip entries with a missing unit or an amount that isn't above 0, entries whose unit is `serving_unit`, and later duplicates (case and spacing ignored). A `units` value that isn't a list is ignored.
- Version 1 pastes still work: `alt_qty` and `alt_unit` become one more unit (`equals = serving_qty`). If both forms appear, both are used, minus duplicates.
- `v` should be 1 or 2. Anything else still fills the form, with a warning to check every field.
- Fill an editable form, showing `notes` if present. Save only when the form is confirmed.
- If a food with the same name and brand exists, offer to update it instead of adding a second one.
- Pasted onto an existing food (Edit food > Paste from label): fill amount, unit, calories and every nutrient (`null` becomes blank), and set the food's `source`. Keep the food's name and brand; if the pasted ones differ, show them with a button to use them instead. Keep the food's unit rows, add each pasted unit whose name isn't there (case ignored), and update a row with the same name but different amounts. Drop a row named like the new main unit. Hidden units are untouched. No duplicate notice. Saving uses the normal path (`Logic.planUnits()` asks about a changed main unit only if it's used; recipes recalculate). Past entries keep the numbers they were logged with, and the notice says so.

## Claude Project instructions

The rules for producing this JSON now live in the Food label reader skill.
