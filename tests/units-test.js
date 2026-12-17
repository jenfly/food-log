/* Renaming foods and changing their units: node tests/units-test.js
   Past entries show the food's current name; old units keep working as hidden units.
   Rules in misc/data-and-sync.md. All data is invented. */
const assert = require('node:assert/strict');
const L = require('../logic.js');
const { test, run } = require('./run.js');

const T0 = '2026-12-01T00:00:00.000Z';
function broccoli(patch) {
  return Object.assign(L.makeFood('b', { name: 'broccoli', base_qty: 4, base_unit: 'floret', calories: 14, nutrients: { protein_g: 1.2 } }, T0), patch || {});
}
function byId(foods) { const m = {}; foods.forEach((f) => { m[f.id] = f; }); return m; }
function entry(id, food, qty, unit, date, slot) { return L.makeEntry(id, food, qty, unit, date || '2026-12-16', slot || 'dinner', T0); }
function data(over) { return Object.assign({ entries: [], combos: [], foods: [], basket: L.emptyBasket() }, over || {}); }
// Saves a form edit the way the app does: answer every question in `answers`, fail on any other.
function plan(old, draft, uses, answers) {
  const r = L.planUnits(old, draft, { uses: uses || {}, answers: answers || {} });
  return r;
}
function draftOf(food, patch) {
  const visible = (food.units || []).filter((u) => !u.renamed_to).map((u) => Object.assign({}, u, { orig: u.unit })); // rows keep their typed amounts
  return Object.assign({ name: food.name, brand: food.brand, base_qty: food.base_qty, base_unit: food.base_unit, calories: food.calories, nutrients: food.nutrients, units: visible }, patch || {});
}

/* ---------- Fix 1: names come from the food ---------- */
test('a renamed food shows its new name on every past day, without editing entries', () => {
  const old = broccoli(), e = entry('e1', old, 4, 'floret');
  const renamed = Object.assign({}, old, { name: 'Broccoli' });
  const before = JSON.stringify(e);
  assert.equal(L.entryName(e, byId([renamed])), 'Broccoli');
  assert.equal(JSON.stringify(e), before, 'the entry is not changed');
  assert.equal(L.entryName(e, {}), 'broccoli', 'falls back to the saved name when the food is gone');
  const archived = Object.assign({}, renamed, { archived: true, deleted_at: T0 });
  assert.equal(L.entryName(e, byId([archived])), 'Broccoli', 'archived and deleted foods still show their current name');
  assert.ok(L.entriesCSV([e], [renamed]).includes(',Broccoli,'), 'the CSV uses the current name');
});

test('past calories never change after a name, unit or calorie edit', () => {
  const old = broccoli(), e = entry('e1', old, 4, 'floret');
  const edited = Object.assign({}, old, { name: 'Broccoli', base_unit: 'g', base_qty: 100, calories: 34 });
  assert.equal(e.calories, 14);
  assert.equal(L.sumNutrition([e]).calories, 14, 'day totals read the entry, not the food');
  assert.equal(L.entryName(e, byId([edited])), 'Broccoli');
});

/* ---------- Fix 2: hidden units ---------- */
test('hidden units are found by unitFactor but not listed by unitsOf', () => {
  const f = broccoli({ base_unit: 'florets', units: [{ unit: 'cup', factor: 8 }, { unit: 'floret', factor: 1, renamed_to: 'florets' }] });
  assert.equal(L.unitFactor(f, 'floret'), 1);
  assert.deepEqual(L.unitsOf(f), ['florets', 'cup']);
  assert.equal(L.displayUnit(f, 'floret'), 'florets');
  assert.equal(L.currentUnit(f, 'floret'), 'florets');
  assert.equal(L.displayUnit(f, 'cup'), 'cup');
  assert.equal(L.displayUnit(f, 'mystery'), 'mystery');
  // A hidden unit follows the factor of the unit it points to.
  const g = broccoli({ units: [{ unit: 'c', factor: 99, renamed_to: 'cup' }, { unit: 'cup', factor: 8 }] });
  assert.equal(L.unitFactor(g, 'c'), 8);
});

test('floret to florets or Floret is a rename: saved without a question, old entries copy with the right calories', () => {
  const old = broccoli(), e = entry('e1', old, 4, 'floret');
  const uses = L.unitUses('b', data({ entries: [e] }));
  for (const name of ['florets', 'Floret']) {
    const r = plan(old, draftOf(old, { name: 'Broccoli', base_unit: name }), uses);
    assert.ok(r.food, name + ': no question');
    assert.deepEqual(r.food.units, [{ unit: 'floret', factor: 1, renamed_to: name }]);
    assert.deepEqual(L.unitsOf(r.food), [name]);
    const line = L.basketLines({ items: [{ key: 'k', food_id: 'b', qty: e.qty, unit: L.currentUnit(r.food, e.unit) }] }, { b: r.food })[0];
    assert.equal(line.item.unit, name, 'the basket switches to the new name');
    assert.equal(line.scaled.calories, 14);
    assert.equal(line.problem, null);
    const logged = L.makeEntry('e2', r.food, line.item.qty, line.item.unit, '2026-12-17', 'dinner');
    assert.equal(logged.calories, 14);
    assert.equal(logged.food_name, 'Broccoli');
  }
});

test('an unused unit change asks nothing and keeps no hidden unit', () => {
  const old = broccoli();
  const r = plan(old, draftOf(old, { base_unit: 'g', base_qty: 44 }), {});
  assert.ok(r.food);
  assert.deepEqual(r.food.units, []);
});

test('floret to g asks for the conversion; a copied entry then has the right calories', () => {
  const old = broccoli({ units: [{ unit: 'cup', factor: 8 }] }), e = entry('e1', old, 4, 'floret');
  const uses = L.unitUses('b', data({ entries: [e] }));
  const d = draftOf(old, { name: 'Broccoli', base_unit: 'g', base_qty: 100, calories: 34 });
  const r = plan(old, d, uses);
  assert.ok(r.ask, 'asks');
  assert.equal(r.ask.from, 'floret');
  assert.equal(r.ask.to, 'g');
  assert.equal(r.ask.kind, 'main');
  assert.equal(r.ask.suggest, 10.294, '3.5 cal per floret / 0.34 cal per g');
  assert.deepEqual(r.ask.uses, { entries: 1, combos: 0, recipes: 0, basket: 0 });
  const done = plan(old, d, uses, { floret: { factor: 11 } });
  assert.deepEqual(done.food.units, [{ unit: 'cup', factor: 88 }, { unit: 'floret', factor: 11 }], 'other units are converted: 1 cup = 8 floret = 88 g');
  assert.equal(Math.round(L.scaleFood(done.food, 4, 'floret').calories * 100) / 100, 14.96, '4 floret = 44 g at the new 0.34 cal per g');
  // "Same unit, new name" instead: an alias, and other units are left alone.
  const same = plan(old, d, uses, { floret: { same: true } });
  assert.deepEqual(same.food.units, [{ unit: 'cup', factor: 8 }, { unit: 'floret', factor: 1, renamed_to: 'g' }]);
});

test('a factor edited in the same save is not converted', () => {
  const old = broccoli({ units: [{ unit: 'cup', factor: 8 }, { unit: 'head', factor: 20 }] }), e = entry('e1', old, 4, 'floret');
  const d = draftOf(old, { base_unit: 'g', base_qty: 44 });
  d.units[1].factor = 300; // head edited to 300 g
  const r = plan(old, d, L.unitUses('b', data({ entries: [e] })), { floret: { factor: 11 } });
  assert.deepEqual(r.food.units, [{ unit: 'cup', factor: 88 }, { unit: 'head', factor: 300 }, { unit: 'floret', factor: 11 }]);
});

test('renaming or removing a used other unit', () => {
  const pb = L.makeFood('pb', { name: 'Peanut butter', base_qty: 32, base_unit: 'g', calories: 190, units: [{ unit: 'tbsp', factor: 16 }] }, T0);
  const e = entry('e1', pb, 1, 'tbsp');
  const uses = L.unitUses('pb', data({ entries: [e] }));
  // tbsp -> Tbsp with the same factor: a rename.
  const d1 = draftOf(pb); d1.units[0].unit = 'Tbsp';
  const r1 = plan(pb, d1, uses);
  assert.deepEqual(r1.food.units, [{ unit: 'Tbsp', factor: 16 }, { unit: 'tbsp', factor: 16, renamed_to: 'Tbsp' }]);
  // Removed: asks, with 1 tbsp = 16 g suggested.
  const d2 = draftOf(pb, { units: [] });
  const r2 = plan(pb, d2, uses);
  assert.equal(r2.ask.kind, 'removed');
  assert.equal(r2.ask.to, 'g');
  assert.equal(r2.ask.suggest, 16);
  assert.deepEqual(plan(pb, d2, uses, { tbsp: { factor: 15 } }).food.units, [{ unit: 'tbsp', factor: 15 }], 'kept as a visible unit');
});

test('renaming a unit twice, then back to the original, still works', () => {
  let food = broccoli();
  const e = entry('e1', food, 4, 'floret');
  const uses = () => L.unitUses('b', data({ entries: [e] }));
  food = plan(food, draftOf(food, { base_unit: 'florets' }), uses()).food;
  food = plan(food, draftOf(food, { base_unit: 'pieces' }), uses()).food;
  assert.deepEqual(food.units, [{ unit: 'floret', factor: 1, renamed_to: 'pieces' }, { unit: 'florets', factor: 1, renamed_to: 'pieces' }], 'every older name points to the newest');
  assert.equal(L.scaleFood(food, 4, 'floret').calories, 14);
  food = plan(food, draftOf(food, { base_unit: 'floret' }), uses()).food;
  assert.deepEqual(food.units, [{ unit: 'florets', factor: 1, renamed_to: 'floret' }, { unit: 'pieces', factor: 1, renamed_to: 'floret' }], 'the name that is visible again is no longer hidden');
  assert.equal(L.scaleFood(food, 4, 'floret').calories, 14);
  assert.deepEqual(L.unitsOf(food), ['floret']);
});

test('hidden units survive a later edit that does not touch units', () => {
  const food = broccoli({ base_unit: 'florets', units: [{ unit: 'floret', factor: 1, renamed_to: 'florets' }] });
  const r = plan(food, draftOf(food, { calories: 15, name: 'Broccoli!' }), {});
  assert.deepEqual(r.food.units, [{ unit: 'floret', factor: 1, renamed_to: 'florets' }]);
});

test('a food with 0 calories asks instead of guessing', () => {
  const water = L.makeFood('w', { name: 'Water', base_qty: 1, base_unit: 'glass', calories: 0 }, T0);
  const e = entry('e1', water, 1, 'glass');
  const r = plan(water, draftOf(water, { base_unit: 'cup' }), L.unitUses('w', data({ entries: [e] })));
  assert.ok(r.ask);
  assert.equal(r.ask.suggest, null, 'left blank');
});

test('unitUses counts entries, combos, recipes and the basket, and finds the latest entry', () => {
  const f = broccoli(), e1 = entry('e1', f, 4, 'floret', '2026-12-10'), e2 = entry('e2', f, 8, 'floret', '2026-12-12');
  const gone = Object.assign(entry('e3', f, 1, 'floret'), { unit: 'head', deleted_at: T0 });
  const combo = L.makeCombo('c1', 'Dinner', [{ food_id: 'b', qty: 4, unit: 'floret' }]);
  const recipe = Object.assign(L.makeFood('r', { name: 'Stir fry', base_qty: 1, base_unit: 'serving', calories: 1 }, T0), { recipe: { servings: 2, items: [{ food_id: 'b', qty: 8, unit: 'floret' }] } });
  const basket = { date: '2026-12-17', slot: 'dinner', items: [{ key: 'k', food_id: 'b', qty: 2, unit: 'floret' }] };
  const u = L.unitUses('b', data({ entries: [e1, e2, gone], combos: [combo], foods: [f, recipe], basket }));
  assert.deepEqual(Object.keys(u), ['floret']);
  assert.deepEqual([u.floret.entries, u.floret.combos, u.floret.recipes, u.floret.basket], [2, 1, 1, 1]);
  assert.equal(u.floret.last.id, 'e2');
});

/* ---------- recipes ---------- */
test('refreshRecipes never saves a lower total because of an unknown unit', () => {
  const oats = L.makeFood('o', { name: 'Oats', base_qty: 40, base_unit: 'g', calories: 150, units: [{ unit: 'cup', factor: 80 }] }, T0);
  const milk = L.makeFood('m', { name: 'Milk', base_qty: 1, base_unit: 'cup', calories: 100 }, T0);
  const porridge = L.recipeFood(L.makeFood('p', { name: 'Porridge', base_qty: 1, base_unit: 'serving', calories: 0 }, T0),
    { servings: 2, items: [{ food_id: 'o', qty: 1, unit: 'cup' }, { food_id: 'm', qty: 1, unit: 'cup' }] }, byId([oats, milk]));
  assert.equal(porridge.calories, 200);
  const broken = Object.assign({}, oats, { units: [] }); // cup removed with no hidden unit (as before this fix)
  const r = L.refreshRecipes([broken, milk, porridge], 'o');
  assert.deepEqual(r.rows, []);
  assert.deepEqual(r.stuck.map((s) => [s.recipe.name, s.food.name, s.unit]), [['Porridge', 'Oats', 'cup']]);
  // With the hidden unit kept, the recipe keeps working and its total is right.
  const renamed = plan(oats, Object.assign(draftOf(oats), { units: [{ unit: 'cups', factor: 80, orig: 'cup' }] }), L.unitUses('o', data({ foods: [oats, milk, porridge] }))).food;
  const r2 = L.refreshRecipes([renamed, milk, porridge], 'o');
  assert.deepEqual(r2.stuck, []);
  assert.deepEqual(r2.rows, [], 'same numbers, nothing to save');
  const richer = Object.assign({}, renamed, { calories: 160 });
  assert.equal(L.refreshRecipes([richer, milk, porridge], 'o').rows[0].calories, 210);
});

test('recipe recalculations keep extra and hidden units', () => {
  const egg = L.makeFood('egg', { name: 'egg', base_qty: 1, base_unit: 'large', calories: 72 }, T0);
  const r = L.recipeFood(L.makeFood('r', { name: 'Omelette', base_qty: 1, base_unit: 'serving', calories: 0 }, T0), { servings: 2, items: [{ food_id: 'egg', qty: 4, unit: 'large' }] }, { egg });
  const kept = Object.assign({}, r, { units: r.units.concat([{ unit: 'omelette', factor: 2 }, { unit: 'portion', factor: 1, renamed_to: 'serving' }]) });
  const again = L.recipeFood(kept, { servings: 4, items: kept.recipe.items }, { egg });
  assert.deepEqual(again.units, [{ unit: 'whole recipe', factor: 4 }, { unit: 'omelette', factor: 2 }, { unit: 'portion', factor: 1, renamed_to: 'serving' }]);
});

test('Turn into a recipe asks about the old unit unless calories per unit match', () => {
  const egg = L.makeFood('egg', { name: 'egg', base_qty: 1, base_unit: 'large', calories: 70 }, T0);
  const cookie = L.makeFood('c', { name: 'Cookie', base_qty: 1, base_unit: 'cookie', calories: 140, units: [{ unit: 'g', factor: 0.04 }] }, T0);
  const e = entry('e1', cookie, 2, 'cookie');
  const uses = L.unitUses('c', data({ entries: [e] }));
  const asRecipe = L.recipeFood(Object.assign({}, cookie, { units: [] }), { servings: 1, items: [{ food_id: 'egg', qty: 2, unit: 'large' }] }, { egg });
  const r = plan(cookie, asRecipe, uses);
  assert.ok(r.food, '140 cal per cookie = 140 cal per serving: a rename');
  assert.deepEqual(r.food.units, [{ unit: 'whole recipe', factor: 1 }, { unit: 'cookie', factor: 1, renamed_to: 'serving' }], 'g was not used, so it goes');
  const asRecipe2 = L.recipeFood(Object.assign({}, cookie, { units: [] }), { servings: 4, items: [{ food_id: 'egg', qty: 2, unit: 'large' }] }, { egg });
  const r2 = plan(cookie, asRecipe2, uses);
  assert.equal(r2.ask.from, 'cookie');
  assert.equal(r2.ask.suggest, 4, '140 cal per cookie / 35 per serving');
});

/* ---------- repair of foods edited before this fix ---------- */
test('repair adds a hidden unit when calories per unit match, asks otherwise, and is safe to run twice', () => {
  const orig = broccoli();
  const e1 = entry('e1', orig, 4, 'floret', '2026-12-10'), e2 = entry('e2', orig, 8, 'floret', '2026-12-12');
  const edited = Object.assign({}, orig, { name: 'Broccoli', base_unit: 'florets' }); // edited before the fix
  const oats = L.makeFood('o', { name: 'Oats', base_qty: 40, base_unit: 'g', calories: 150 }, T0);
  const oe = L.makeEntry('e3', Object.assign({}, oats, { units: [{ unit: 'cup', factor: 80 }] }), 1, 'cup', '2026-12-11', 'breakfast', T0);
  const zero = L.makeFood('w', { name: 'Water', base_qty: 1, base_unit: 'cup', calories: 0 }, T0);
  const we = L.makeEntry('e4', Object.assign({}, zero, { base_unit: 'glass' }), 1, 'glass', '2026-12-11', 'lunch', T0);
  const ok = L.makeFood('ok', { name: 'Fine', base_qty: 1, base_unit: 'piece', calories: 10 }, T0);
  const okE = entry('e5', ok, 1, 'piece');
  const d = data({ foods: [edited, oats, zero, ok], entries: [e1, e2, oe, we, okE] });
  const r = L.unitRepairs(d);
  assert.deepEqual(r.fixed.map((f) => [f.name, f.units]), [['Broccoli', [{ unit: 'floret', factor: 1, renamed_to: 'florets' }]]]);
  assert.deepEqual(r.ask.map((q) => [q.food.name, q.from, q.to, q.suggest]), [['Oats', 'cup', 'g', 80], ['Water', 'glass', 'cup', null]]);
  assert.equal(r.ask[0].kind, 'repair');
  // Run again with the fix applied: nothing more to change.
  const d2 = data({ foods: [r.fixed[0], oats, zero, ok], entries: d.entries });
  const again = L.unitRepairs(d2);
  assert.deepEqual(again.fixed, []);
  assert.equal(again.ask.length, 2);
  // Answering a repair question.
  const oats2 = L.answerUnit(oats, r.ask[0], { factor: 80 });
  assert.deepEqual(oats2.units, [{ unit: 'cup', factor: 80 }]);
  const water2 = L.answerUnit(zero, r.ask[1], { same: true });
  assert.deepEqual(water2.units, [{ unit: 'glass', factor: 1, renamed_to: 'cup' }]);
  assert.deepEqual(L.unitRepairs(data({ foods: [r.fixed[0], oats2, water2, ok], entries: d.entries })), { fixed: [], ask: [] });
});

test('repair looks at combos, recipes and the basket too, and never changes entries', () => {
  const f = broccoli({ base_unit: 'florets' });
  const combo = L.makeCombo('c1', 'Dinner', [{ food_id: 'b', qty: 4, unit: 'floret' }]);
  const r = L.unitRepairs(data({ foods: [f], combos: [combo] }));
  assert.deepEqual(r.fixed, []);
  assert.equal(r.ask.length, 1, 'no entry to work out calories from, so it asks');
  assert.equal(r.ask[0].suggest, null);
  assert.ok(!('entries' in r));
});

/* ---------- entries and the basket ---------- */
test('old entries can have their amount edited after the unit changed', () => {
  const old = broccoli(), e = entry('e1', old, 4, 'floret');
  const broken = Object.assign({}, old, { base_unit: 'g' }); // no hidden unit at all
  const r = L.rescaleEntry(e, broken, 8, 'floret');
  assert.equal(r.calories, 28);
  assert.equal(r.unit, 'floret');
  assert.equal(L.rescaleEntry(e, broken, 8, 'g'), null, 'changing to another unit still needs the old one');
  const fixed = Object.assign({}, broken, { units: [{ unit: 'floret', factor: 11 }] });
  assert.equal(Math.round(L.rescaleEntry(e, fixed, 44, 'g').calories), 14, '44 g = 4 floret');
});

test('basket lines say why an item cannot be logged', () => {
  const f = broccoli({ base_unit: 'g' }), gone = Object.assign(L.makeFood('x', { name: 'Gone', base_qty: 1, base_unit: 'x', calories: 1 }, T0), { deleted_at: T0 });
  const b = { date: '2026-12-17', slot: 'dinner', items: [
    { key: '1', food_id: 'b', qty: 4, unit: 'floret' }, { key: '2', food_id: 'b', qty: 0, unit: 'g' },
    { key: '3', food_id: 'x', qty: 1, unit: 'x' }, { key: '4', food_id: 'nope', qty: 1, unit: 'x' }, { key: '5', food_id: 'b', qty: 40, unit: 'g' }] };
  assert.deepEqual(L.basketLines(b, byId([f, gone])).map((l) => l.problem), ['unit', 'amount', 'missing', 'missing', null]);
});

test('copying a whole meal works when one food in it was renamed with a new unit', () => {
  const orig = broccoli(), rice = L.makeFood('r', { name: 'Rice', base_qty: 1, base_unit: 'cup', calories: 200 }, T0);
  const meal = [entry('e1', orig, 4, 'floret'), entry('e2', rice, 1, 'cup')];
  const food = plan(orig, draftOf(orig, { name: 'Broccoli', base_unit: 'florets' }), L.unitUses('b', data({ entries: meal }))).food;
  const foods = byId([food, rice]);
  const items = meal.map((e, i) => ({ key: 'k' + i, food_id: e.food_id, qty: e.qty, unit: L.currentUnit(foods[e.food_id], e.unit) }));
  const basket = L.basketAdd(L.emptyBasket(), items, { kind: 'copy', slot: 'dinner', today: '2026-12-17' });
  assert.ok(L.basketLines(basket, foods).every((l) => !l.problem));
  const logged = L.basketToEntries(basket, foods, ((n) => () => 'n' + n++)(0), '2026-12-17T18:00:00.000Z');
  assert.deepEqual(logged.map((e) => [e.food_name, e.unit, e.calories]), [['Broccoli', 'florets', 14], ['Rice', 'cup', 200]]);
});

test('combos using the old unit still work', () => {
  const orig = broccoli();
  const combo = L.makeCombo('c1', 'Dinner', [{ food_id: 'b', qty: 8, unit: 'floret' }]);
  const food = plan(orig, draftOf(orig, { base_unit: 'florets' }), L.unitUses('b', data({ combos: [combo] }))).food;
  assert.equal(L.scaleFood(food, 8, combo.items[0].unit).calories, 28);
});

/* ---------- Other units typed both ways: "10 g = 1 floret" ---------- */
test('10 g = 1 floret saves a factor of 0.1, and 20 g has the same calories as 2 florets', () => {
  const old = broccoli();
  const r = plan(old, draftOf(old, { units: [L.unitFromPair('g', 10, 1)] }));
  assert.deepEqual(r.food.units, [{ unit: 'g', factor: 0.1, qty: 10, base: 1 }]);
  assert.equal(L.scaleFood(r.food, 20, 'g').calories, L.scaleFood(r.food, 2, 'floret').calories);
  assert.equal(L.scaleFood(r.food, 20, 'g').calories, 7);
});

test('30 g = 2 tbsp reads the same after saving; older units get a readable pair', () => {
  const f = L.makeFood('pb', { name: 'peanut butter', base_qty: 2, base_unit: 'tbsp', calories: 190, units: [L.unitFromPair('g', 30, 2)] }, T0);
  const saved = JSON.parse(JSON.stringify(f)); // as stored and synced
  assert.deepEqual(L.unitPair(saved.units[0]), { qty: 30, base: 2 });
  assert.deepEqual(L.unitPair({ unit: 'g', factor: 0.1 }), { qty: 10, base: 1 }, 'factor 0.1 shows as 10 = 1');
  assert.deepEqual(L.unitPair({ unit: 'cup', factor: 55 }), { qty: 1, base: 55 }, 'factor of 1 or more shows as 1 = factor');
  assert.deepEqual(L.unitPair({ unit: 'g', factor: 0.1, qty: 3, base: 7 }), { qty: 10, base: 1 }, 'amounts that disagree with the factor are ignored');
});

test('a row saved unedited keeps its factor; hidden renamed units survive; typed amounts follow a main-unit change', () => {
  const old = broccoli({ units: [{ unit: 'stalk', factor: 0.667 }, { unit: 'g', factor: 0.1, qty: 10, base: 1 }, { unit: 'piece', factor: 1, renamed_to: 'floret' }] });
  const r = plan(old, draftOf(old, { name: 'Broccoli' }));
  assert.deepEqual(r.food.units, old.units);
  // Main unit floret -> head, answered 1 floret = 0.05 head: other units convert, qty stays.
  const used = { floret: { entries: 1, combos: 0, recipes: 0, basket: 0, last: null } };
  const r2 = plan(old, draftOf(old, { base_unit: 'head', base_qty: 0.2, calories: 14 }), used, { floret: { factor: 0.05, qty: 20, base: 1 } });
  const g = r2.food.units.find((u) => u.unit === 'g');
  assert.deepEqual([g.qty, g.base], [10, 0.05]);
  assert.ok(Math.abs(g.factor - 0.005) < 1e-15);
  assert.deepEqual(r2.food.units.find((u) => u.unit === 'floret'), { unit: 'floret', factor: 0.05, qty: 20, base: 1 });
  assert.ok(r2.food.units.some((u) => u.unit === 'piece' && u.renamed_to === 'floret'), 'hidden unit kept');
});

/* ---------- Rescale: the same food per a different amount ---------- */
function yogurt() {
  return L.makeFood('y', { name: 'Greek yogurt', base_qty: 255, base_unit: 'g', calories: 160.65,
    nutrients: { protein_g: 10.2, carbs_g: 12.75, fat_g: 4.97 }, units: [{ unit: 'cup', factor: 255 }] }, T0);
}
function brocG() {
  return broccoli({ nutrients: L.cleanNutrients({ protein_g: 0.96 }),
    units: [{ unit: 'g', factor: 0.1, qty: 10, base: 1 }, { unit: 'cup', factor: 3 }, { unit: 'piece', factor: 1, renamed_to: 'floret' }] });
}
const asFood = (old, r) => Object.assign({}, old, r);

test('yogurt from 255 g to 175 g: 110.25 calories, 7 g protein, 8.75 g carbs; blanks stay blank', () => {
  const r = L.rescaleFood(yogurt(), 175, 'g');
  assert.deepEqual([r.base_qty, r.base_unit, r.calories, r.nutrients.protein_g, r.nutrients.carbs_g], [175, 'g', 110.25, 7, 8.75]);
  assert.equal(r.nutrients.fiber_g, null);
  assert.deepEqual(r.units, yogurt().units, 'same unit: other units unchanged');
});

test('4 floret with 14 calories and 0.96 g protein becomes 10 floret with 35 calories and 2.4 g protein', () => {
  const r = L.rescaleFood(broccoli({ nutrients: L.cleanNutrients({ protein_g: 0.96 }) }), 10, 'floret');
  assert.deepEqual([r.base_qty, r.calories, r.nutrients.protein_g], [10, 35, 2.4]);
});

test('switching the main unit from floret to g (10 g = 1 floret) keeps calories right in both units', () => {
  const old = brocG(), r = L.rescaleFood(old, 100, 'g'), f = asFood(old, r);
  assert.deepEqual([r.base_qty, r.base_unit, r.calories, r.nutrients.protein_g], [100, 'g', 35, 2.4]);
  assert.deepEqual(r.units, [{ unit: 'floret', factor: 10, qty: 1, base: 10 }, { unit: 'cup', factor: 30 }, { unit: 'piece', factor: 10, renamed_to: 'floret' }]);
  for (const [q, u] of [[4, 'floret'], [20, 'g'], [1, 'cup'], [2, 'piece']]) {
    assert.equal(L.scaleFood(f, q, u).calories, L.scaleFood(old, q, u).calories, q + ' ' + u);
  }
  // Without typed amounts, the old main unit's factor is 1 / factor.
  const plain = broccoli({ units: [{ unit: 'g', factor: 0.04 }] }), p = L.rescaleFood(plain, 100, 'g');
  assert.deepEqual(p.units, [{ unit: 'floret', factor: 25 }]);
});

test('rescaling there and back returns the original values', () => {
  const y = yogurt(), y2 = asFood(y, L.rescaleFood(y, 175, 'g')), back = asFood(y2, L.rescaleFood(y, 255, 'g'));
  assert.deepEqual(back, y);
  const b = brocG(), b2 = asFood(b, L.rescaleFood(b, 100, 'g')), b3 = asFood(b2, L.rescaleFood(b, 4, 'floret'));
  assert.deepEqual([b3.base_qty, b3.base_unit, b3.calories, b3.nutrients, b3.units], [b.base_qty, b.base_unit, b.calories, b.nutrients, b.units]);
  // Rescaling the saved, rescaled food back is exact too: float noise is removed (tidy).
  for (let q = 1; q < 600; q += 7.3) {
    const r = asFood(y, L.rescaleFood(y, q, 'g')), b = asFood(r, L.rescaleFood(r, 255, 'g'));
    assert.deepEqual([b.calories, b.nutrients], [y.calories, y.nutrients], 'via ' + q + ' g');
  }
  const b4 = asFood(b2, L.rescaleFood(b2, 4, 'floret'));
  assert.deepEqual([b4.calories, b4.units], [b.calories, b.units]);
});

test('rescale: entries, combos, baskets and recipes keep the same calories', () => {
  const old = brocG(), now = asFood(old, L.rescaleFood(old, 100, 'g'));
  const rice = L.makeFood('rice', { name: 'rice', base_qty: 1, base_unit: 'cup', calories: 200 }, T0);
  const rec = Object.assign(L.makeFood('stir', { name: 'stir fry' }, T0), { recipe: { servings: 2, items: [{ food_id: 'b', qty: 8, unit: 'floret' }, { food_id: 'b', qty: 50, unit: 'g' }, { food_id: 'rice', qty: 1, unit: 'cup' }] } });
  const before = L.recipeTotals(rec.recipe, byId([old, rice])), after = L.recipeTotals(rec.recipe, byId([now, rice]));
  assert.deepEqual([after.calories, after.nutrients], [before.calories, before.nutrients]);
  const basket = { date: '2026-12-17', slot: 'dinner', items: [{ key: 'k', food_id: 'b', qty: 6, unit: 'floret' }, { key: 'k2', food_id: 'b', qty: 30, unit: 'g' }] };
  const cal = (food) => L.basketLines(basket, byId([food])).map((l) => l.scaled.calories);
  assert.deepEqual(cal(now), cal(old));
});

test('the box starts with the most often logged amount, not the latest or largest', () => {
  const y = yogurt(), es = [];
  ['2026-12-01', '2026-12-02', '2026-12-03'].forEach((d, i) => es.push(entry('a' + i, y, 175, 'g', d)));
  es.push(entry('b1', y, 300, 'g', '2026-12-04'), entry('c1', y, 1, 'cup', '2026-12-05'), entry('c2', y, 1, 'cup', '2026-12-06'));
  assert.deepEqual(L.usualAmount(es, y), { qty: 175, unit: 'g' });
  es.push(entry('c3', y, 1, 'cup', '2026-11-01'));
  assert.deepEqual(L.usualAmount(es, y), { qty: 1, unit: 'cup' }, 'a tie goes to the most recent');
  assert.equal(L.usualAmount([], y), null, 'never logged');
  const gone = Object.assign({}, y, { units: [] });
  assert.equal(L.usualAmount(es.filter((e) => e.unit === 'cup'), gone), null, 'that unit no longer exists');
  const renamed = Object.assign({}, y, { units: [{ unit: 'mug', factor: 255 }, { unit: 'cup', factor: 255, renamed_to: 'mug' }] });
  assert.deepEqual(L.usualAmount(es, renamed), { qty: 1, unit: 'mug' }, 'shown under its current name');
});

run();
