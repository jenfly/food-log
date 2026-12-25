# Screens

Three tabs cover everything: Day, Trends and Foods. Follow Meal Planner’s style: clean and compact, with no placeholder or hint text, no chevron icons, and no cards where a plain list works.

## Day

- Opens on today, with the calorie total at the top and entries grouped by meal slot.
- Tap the day total or a meal’s total to see all its nutrients. Calories stay the only number in the main list.
- If some foods have no value for a nutrient, mark that total as partial, such as “Iron 7 mg, 3 of 9 foods”. Never count a missing value as zero. Imported history has no calcium, iron or vitamin D.
- Move between days by arrow or date picker.
- Add opens one search list with recent and frequent foods first. Each food starts with the last quantity used and goes into the basket.
- Swipe left on a food or a meal header to show Delete and Copy. Delete removes the food or the whole meal, with undo. Copy puts it in the basket.
- Swiping must not interfere with vertical scrolling. Only one row stays open at a time, and tapping elsewhere closes it.
- Delete and Copy are also in the food and meal detail views, for use with a mouse.
- Tap an entry to see its full nutrition for the amount eaten, or to edit its quantity, slot or date.
- Get today’s date from the phone’s local date, never `toISOString()`, which switches to tomorrow in the late afternoon.
- Snacks view (⋯ menu > Day view > Snacks: **Separate** | **Combined**, added Dec 17, 2026). Separate (the default) shows the six slots. Combined shows Breakfast, Lunch, Dinner, Snacks: AM, PM and late snacks all appear under Snacks (AM first, then PM, then late, each by `created_at`, with no slot labels), and its total, nutrition, Copy and Delete cover all three. A day without snacks shows one empty Snacks row. It is display only: saved slots never change when switching, and the choice is kept on the device (`localStorage` `food-log-snack-view`), not synced. The Day screen redraws at once and the menu stays open.
- In Combined, the + on Snacks starts the basket at PM snack, and the basket's meal picker still lists all six slots, so a snack can be logged as AM, PM or late snack (changed Dec 17, 2026). Whatever the basket shows is saved; all of them appear under Snacks. The entry editor's Meal picker also lists the six slots. Adding to Snacks ranks foods and combos from all three snack slots; common combinations are still found from the saved slots, and say "mostly snacks". Import, export, backup, sync and Trends always use the six slots.

## Basket

Everything being logged goes through the basket: searched foods, copied foods and meals, and saved combos. Nothing reaches the log until Log is tapped.

- Each row shows the food, an editable quantity, its unit and its calories. Offer a unit picker only when the food has alternative units.
- Calories update as quantities change, with the basket total below. Tap the total to see the other nutrients.
- Swipe left to remove a row, or use Clear basket to empty it. Both can be undone.
- One date and meal slot apply to the whole basket, and both can be changed. The date starts as today for copies, or as the day being viewed for new foods.
- Copies keep their original slot. New foods use the slot they were added from, or the one closest to the current time.
- Adding or copying more foods adds to what is already there, without changing the date or slot already set.
- One button, such as “Log 6 foods”, saves everything at once and opens that day. Undo removes the whole batch.
- A basket icon shows the number of items. The contents are kept on the device if the app closes, but don’t sync to other devices.
- Copied foods use the food’s current nutrition, so a corrected food is right from then on.

## Trends

- Average daily calories for 7 days, 4 weeks, 12 weeks, all time, or a custom range (30 and 90 days became 4 and 12 weeks on Dec 24, 2026, so they divide into whole weeks).
- Count only days with entries, and show how many: “1,770 average, 79 of 79 days”.
- Leave today out of averages by default, since it’s usually incomplete. An Include today checkbox (remembered on the device) adds it; ranges keep their length, ending today.
- The bars suit the range, newest first (replaced Monday-to-Sunday weeks on Dec 24, 2026, which cut rolling ranges into partial weeks): **7 days** shows each day; **4 weeks** and **12 weeks** show whole 7-day blocks counted back from the last day; **All** shows calendar months; **Custom** shows days up to 14 days, 7-day blocks up to 92 days, then months. A month the range only partly covers shows its dates, such as "Dec 1–24 · 24 days". Block and month bars are averages per logged day.
- Tap a day to open it. Tap a block or month to list its days, then a day to open it.
- No comparison with the previous period and no weekday/weekend split (considered and declined, Dec 24, 2026).
- A nutrient picker switches the average and chart from calories to protein, fiber, sodium or any other stored nutrient. It always opens on calories, and uses the same partial marking as the Day screen.
- Leave gaps where nothing was logged; don’t plot them as zero.

## Foods

- Common combinations (moved from Trends on Dec 24, 2026): foods often logged in the same meal, under the saved combos in Foods > Combos, each with a Save button. Saved ones drop off this list. The search box filters both lists.
- Searchable library with add, edit and archive. Tap a food to see its full nutrition.
- Paste food, plus a manual form with the same fields.
- New food has two buttons at the bottom: **Save** (plain; also what Enter does) and **Save & add to basket** (primary). The second saves exactly as Save does, puts the food in the basket at its own amount and unit, and shows the basket in place of the food page (back closes it). An empty basket starts today, at the meal guessed from the time (`Logic.MEAL_GUESS`: before 10:30 Breakfast, to 14:30 Lunch, to 17:00 PM snack, to 20:30 Dinner, then Late snack); a basket with items keeps them and its date and meal. The meal picker at the top of the basket changes it. Edit food keeps the single Save.
- Paste onto an existing food (not a recipe): Edit food has a small **Paste from label** link near the top instead of the paste box. Tapping it shows the usual box and Paste button in its place, with the cursor in the box (the link hides while it's open); reopening the page starts with it closed. New food still shows the box straight away. The paste replaces amount, unit, calories and every nutrient (a `null` one becomes blank) but keeps the name and brand; if the label's differ, the notice says "Label says: <name>, <brand>" with **Use these**. Unit rows stay, pasted units are added, and a pasted unit with the same name (case ignored) updates that row's amounts; a row named like the new main unit goes, and hidden units are untouched. No duplicate notice. The message reads "Filled in from the label. Check it, then Save." and the notice adds "Days already logged keep their old numbers." Save goes through the normal path: a changed main unit is asked about only if it's used, and recipes using the food recalculate.
- Other units on the food page: one line per unit, `[ 10 ] [ g ] = [ 1 ] floret ×`, both amounts editable (decimals allowed) so a unit can be entered whichever way the label says it. A new row starts at 1 = 1 with an empty name and the cursor in the name; a new row left untouched is skipped on Save. Both amounts must be above 0 and the unit needs a name; a unit can't be listed twice. Amounts show rounded to 2 decimals; a row whose amounts weren't edited keeps its saved factor exactly. The unit question (below, in data-and-sync.md) uses the same `[ n ] old = [ m ] new` layout.
- Number fields on the food page (amount, calories, nutrients) show 2 decimals; the full value is kept behind each field and saved unless the field is edited.
- Rescale (existing foods only, not recipes): a **Rescale** link under Amount, Unit and Calories opens a small box in the page (the link hides while it's open): "Show this food per [ 175 ] [ g ]", a line "255 g · 161 cal → 175 g · 110 cal" that updates while typing (a short message instead for 0 or blank, and Apply is off), then Cancel and **Apply**. It starts with the amount and unit logged most often for this food (ties: the most recent), or the form's amount and unit if never logged or that unit is gone (`Logic.usualAmount()`). The unit is plain text when the food has one unit, otherwise a dropdown. It works from the numbers in the form, unsaved edits included. Apply puts the new amount, calories and every nutrient in the form, all by the same ratio (blanks stay blank); nothing saves until Save, and closing the page drops it. Choosing another unit makes it the main unit: the old main unit becomes an other unit and every other factor (hidden ones too) is converted, with no unit question, since the conversion is exact (`Logic.rescaleFood()`). Rescale changes no entries, combos, baskets or recipe totals, and the basket still starts with the last amount logged.
- Amount question: saving an existing food whose Amount was typed over with no nutrient edited asks "You changed the amount from 4 to 10 floret. Adjust the nutrients to match?" with **Keep as typed** and **Adjust** (both then save; tapping outside goes back to the form). Adjust multiplies the nutrients by new ÷ old amount, and calories too unless they were edited. Not asked after Rescale, when every nutrient is blank or 0, or when the unit changed too (the unit question applies instead).
- Photos: each food can have a small photo, shown at 32 × 32 px (stored at 96 × 96 for sharp phone screens) left of the name in the Day list, Add, the basket, the Foods list and the food page. Foods without one show the same bowl placeholder, so names line up. On the food (or recipe) page, tap the thumbnail or "Add photo" to choose one with the camera or gallery; "Remove" takes it off. Nothing saves until Save.
- A menu for sign-in, sync status, CSV import and export. Export gives a JSON backup of everything and a CSV of entries.
