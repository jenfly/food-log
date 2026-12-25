# Stage 6: combos and recipes

Planned and built Dec 16, 2026.

## Two different things

- **Combo**: foods often eaten together (banana + yogurt, the kale salad kit). Logging a combo puts each food in the basket as its own entry.
- **Recipe**: a food made from other foods, plus how many servings it makes (oatmeal cookies). It logs as one entry by the serving, like Track.

## Combos

Stored in the existing `combos` table: `items` is `[{"food_id", "qty", "unit"}]`. No schema change.

- **Save as combo**: a link on the Basket page next to Clear basket. A small sheet asks for a name and lists the foods with their basket amounts. Saving a name that already exists replaces that combo.
- **Foods tab**: a Foods / Combos switch under the search bar. The Combos list shows the name, its foods and total calories, sorted by most used. Tap one to see its foods with editable amounts and units (Save changes or Undo appears after an edit; Add to basket uses the amounts shown), plus Rename and Delete (soft delete). The Save as combo sheet has the same editable rows.
- **Add page**: when the search box is empty, a Combos band sits above the usual foods. It shows the combos used most in that meal slot, then up to two suggestions that aren't saved yet, marked Suggested and with a Save link. Searching also matches combo names. Tapping a combo adds all its foods to the basket, using the foods' current nutrition.
- **Common combinations** (Foods > Combos, below the saved combos; in Trends until Dec 24, 2026): groups of foods logged together in the same meal at least 3 times, showing how often and the usual meal. Each one has Save; groups a combo already covers exactly are left out.
- **Finding suggestions** (`Logic.commonCombos(entries)`, pure and testable):
  - Each date + slot is a meal, treated as a set of food IDs.
  - Candidates are the overlaps (2 or more foods) between pairs of meals. A candidate's count is the number of meals that contain all of it.
  - Keep a group only if no larger group has the same count. That way the kit shows as one group of 4 (33 meals), not as six pairs.
  - Amounts come from the most recent meal that had all the foods.
  - Name: "A + B", or "A + 3 more".
- **Done when** banana + yogurt (38 meals) and the kale salad kit (kale, cranberries, pumpkin seeds, dressing: 33 meals) both appear as suggestions from the real CSV, checked in `import-test.js`.

## Recipes

- **Schema**: one new column, which you run once in the Supabase SQL editor *before* the new version is deployed. The app will push this field, and Supabase rejects it until the column exists:

  ```sql
  alter table public.foods add column recipe jsonb;
  ```

  `recipe` is `{"servings": 16, "items": [{"food_id", "qty", "unit"}]}` (the same item shape as combos). Ordinary foods leave it null.
- A recipe is still a row in `foods`, so logging, the basket, search, Trends and sync work unchanged:
  - `base_qty` 1, `base_unit` "serving", `source` "manual".
  - `calories` and `nutrients` are the per-serving totals, stored on save.
  - An automatic extra unit `{"unit": "whole recipe", "factor": servings}`.
- **New**: the Foods tab + opens a small choice: Food or Recipe.
- **Recipe page** (full screen, like the food page):
  - Name, and "Makes N servings".
  - Ingredient rows laid out like the basket (amount, unit picker, name, calories), with swipe to remove. Add an ingredient opens the Add search, picking a food instead of logging it.
  - Below the ingredients: the per-serving total with protein, carbs and fat, the whole-recipe calories, and every nutrient per serving (read-only).
- **Missing values**:
  - A nutrient is summed over the ingredients that have it, and marked "2 of 3 ingredients" on the recipe page.
  - It is null only when no ingredient has it. (Making the whole value null whenever any ingredient lacks it would erase most of them, since imported foods have no iron or calcium.)
- **Keeping recipes current**: saving a food also recalculates and saves every recipe that uses it. Past entries don't change, since entries copy their nutrition.
- **Limits**:
  - A recipe can't be an ingredient of another recipe, which avoids loops.
  - Recipes can't be pasted from the Food label reader.
- **Imported Track recipes** (for example the Quaker cookies): an existing food's page gets "Turn into a recipe", which keeps the same ID so its history and rank stay together.
- **Export**: the JSON backup includes `recipe` automatically. The CSV is unchanged.

## Build order

1. `Logic.commonCombos`, `recipeTotals`, and the recipe/combo row shapes (`recipe` added to the foods columns), with tests.
2. Combos: save from the basket, Foods tab switch, combo sheet, Combos band on Add, Common combinations in Trends.
3. Recipes (after the SQL has been run): recipe page, choosing ingredients, recalculating on food save, Turn into a recipe.
4. Screenshots, smoke tests, bump the service worker version, update CLAUDE.md.
