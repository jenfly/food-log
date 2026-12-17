# Paste format

One JSON block describes one food, whether it came from a Track screenshot or a label photo. This example comes from Track’s View Food screen:

```json
{
  "v": 1,
  "name": "Spinach, Thin Crust Pizza",
  "brand": "Dr.Oetker",
  "serving_qty": 1,
  "serving_unit": "pizza",
  "alt_qty": null,
  "alt_unit": null,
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
- Turn `alt_qty` and `alt_unit` into a `foods.units` entry with `factor = serving_qty / alt_qty`, `qty = alt_qty` and `base = serving_qty`, so 3 crackers = 20 g shows that way on the form.
- Fill an editable form, showing `notes` if present. Save only when the form is confirmed.
- If a food with the same name and brand exists, offer to update it instead of adding a second one.

## Claude Project instructions

Create a Project called Food label reader and paste this into its instructions:

```text
I will send a photo of a nutrition label or a screenshot from the Nutritionix Track app.
Reply with one JSON code block per food and nothing else.

Use exactly these keys, in this order:
v, name, brand, serving_qty, serving_unit, alt_qty, alt_unit, calories, fat_g, sat_fat_g,
cholesterol_mg, sodium_mg, carbs_g, fiber_g, sugars_g, protein_g, potassium_mg, calcium_mg,
iron_mg, phosphorus_mg, vitamin_d_iu, source, notes

Rules:
- v is always 1. All amounts are plain numbers without units.
- Copy the numbers shown. Never estimate, rescale or fill in from general knowledge.
- Use null for anything missing, unreadable or shown only as a % daily value.
- If the label says "less than 1 g", use 0.5 and mention it in notes.
- Use English names on bilingual labels. If the name or brand isn't visible, use null and say so in notes.
- serving_qty and serving_unit are the amount the numbers apply to. Prefer grams or mL when shown.
- If the serving is also given another way, such as "3 crackers (20 g)", put 20 and "g" in the
  serving fields, and 3 and "crackers" in the alt fields. Otherwise set both alt fields to null.
- If a label has two columns, use the food as sold and mention it in notes.
- Track screenshots: the amount is in the grey line under the food name, after the brand.
  Track shows 0 for vitamin D and phosphorus when it has no data, so use null for those zeros.
- source is "track_screenshot" or "label_photo".
- Put anything I should double-check in notes. Otherwise notes is null.
```
