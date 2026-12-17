/* CSV import tests: node tests/import-test.js
   The checks against the real Track export run when FOODS_CSV points at it (it is never in the repo):
     FOODS_CSV=~/path/to/foods.csv node tests/import-test.js */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const L = require('../logic.js');
const I = require('../importer.js');
const { test, run } = require('./run.js');

const HEAD = 'Food,Brand,Serving Quantity,Serving Unit,Calories,Total Fat,Saturated Fat,Cholesterol,Sodium,Total Carbohydrate,Dietary Fiber,Sugars,Protein,Potassium,P,Consumed At,Created At';
const csv = (...lines) => [HEAD, ...lines].join('\r\n') + '\r\n';

test('parseCSV handles quotes, commas, inch marks and blank lines', () => {
  const r = I.parseCSV('a,b\n"x, y","7"" long"\n\n"multi\nline",z\n');
  assert.deepEqual(r, [['a', 'b'], ['x, y', '7" long'], ['multi\nline', 'z']]);
});

test('times convert from UTC with America/Los_Angeles, across daylight time', () => {
  assert.deepEqual(I.utcToLocal('2025-10-22 19:00:00'), { date: '2025-10-22', hour: 12 });   // PDT
  assert.deepEqual(I.utcToLocal('2026-12-14 05:00:00'), { date: '2026-12-13', hour: 21 });   // PST
  assert.deepEqual(I.utcToLocal('2025-10-23 04:00:00'), { date: '2025-10-22', hour: 21 });
});

test('rows become foods and entries: trims, merges names, keeps blanks null', async () => {
  const text = csv(
    'Levantine Flavours Falaf,,100,g,250,10,1,0,300,30,5,1,9,200,,2025-10-22 19:00:00,2025-10-24 23:33:52',
    'Falafel - Levantine Flavours,,150, g ,375,15,1.5,0,450,45,7.5,1.5,13.5,300,90,2025-10-23 19:00:00,2025-10-24 23:33:52',
    '"Crackers, Thin",Brand Co,3,  Piece  ,60,2,0,0,90,9,1,0,1,20,10,2025-10-24 00:00:00,2025-10-24 23:33:52'
  );
  const r = await I.importCSV(text);
  assert.equal(r.foods.length, 2);
  const fal = r.foods.find((f) => f.name === 'Falafel - Levantine Flavours');
  assert.equal(fal.base_qty, 150, 'base from the largest-quantity row');
  assert.equal(fal.base_unit, 'g');
  assert.equal(fal.nutrients.phosphorus_mg, 90);
  assert.equal(fal.nutrients.calcium_mg, null);
  assert.equal(fal.source, 'csv');
  const first = r.entries[0];
  assert.equal(first.food_name, 'Falafel - Levantine Flavours');
  assert.equal(first.food_id, fal.id);
  assert.equal(first.nutrients.phosphorus_mg, null, 'blank P stays null');
  assert.equal(first.slot, 'lunch');
  const cr = r.entries[2];
  assert.equal(cr.unit, 'Piece');
  assert.equal(cr.slot, 'dinner');           // 00:00 UTC = 17:00 PDT
  assert.equal(cr.log_date, '2025-10-23');
});

test('ids are stable, and a second import adds nothing', async () => {
  const text = csv('egg,,2,large,143,9.52,3.12,372,142,0.72,0,0.38,12.56,138,198,2025-10-22 19:00:00,2025-10-24 23:33:52',
                   'egg,,2,large,143,9.52,3.12,372,142,0.72,0,0.38,12.56,138,198,2025-10-22 19:00:00,2025-10-24 23:40:00');
  const a = await I.importCSV(text), b = await I.importCSV(text);
  assert.deepEqual(a.entries.map((e) => e.id), b.entries.map((e) => e.id));
  assert.notEqual(a.entries[0].id, a.entries[1].id, 'two identical lines are two entries');
  assert.match(a.entries[0].id, /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  const again = await I.importCSV(text, { foods: a.foods, entries: a.entries });
  assert.equal(again.newFoods.length, 0);
  assert.equal(again.newEntries.length, 0);
});

test('re-import keeps later edits and deletions', async () => {
  const text = csv('egg,,2,large,143,9.52,3.12,372,142,0.72,0,0.38,12.56,138,198,2025-10-22 19:00:00,2025-10-24 23:33:52');
  const a = await I.importCSV(text);
  const edited = [Object.assign({}, a.foods[0], { calories: 150 })];
  const deleted = [Object.assign({}, a.entries[0], { deleted_at: '2026-12-17T00:00:00Z' })];
  const r = await I.importCSV(text, { foods: edited, entries: deleted });
  assert.equal(r.newFoods.length + r.newEntries.length, 0);
});

test('entries attach to a food already on the device with the same name and brand', async () => {
  const mine = L.makeFood('my-egg-id', { name: 'Egg', base_qty: 1, base_unit: 'large', calories: 72 });
  const text = csv('egg,,2,large,143,9.52,3.12,372,142,0.72,0,0.38,12.56,138,198,2025-10-22 19:00:00,2025-10-24 23:33:52');
  const r = await I.importCSV(text, { foods: [mine], entries: [] });
  assert.equal(r.newFoods.length, 0);
  assert.equal(r.newEntries[0].food_id, 'my-egg-id');
});

test('a catch-up row for the same day, meal and amount matches the export row', async () => {
  const exp = await I.importCSV(csv('apple,,1,"medium (3"" dia)",94.64,0.31,0.05,0,1.82,25.13,4.37,18.91,0.47,194.74,20.02,2026-12-13 20:00:00,2026-12-13 20:05:00'));
  const catchUp = await I.importCSV(csv('apple,,1,"medium (3"" dia)",95,,,,,,,,,,,2026-12-13 20:00:00,'), exp);
  assert.equal(catchUp.newEntries.length, 0);
  assert.equal(catchUp.reorder.length, 0, 'a blank Created At never reorders');
});

test('entries keep the file\'s order: Created At plus the row index in ms', async () => {
  const r = await I.importCSV(csv(
    'toast,,1,slice,80,,,,,,,,,,,2026-12-10 15:00:00,2026-12-10 16:05:00',
    'egg,,1,large,70,,,,,,,,,,,2026-12-10 15:00:00,2026-12-10 16:05:00',
    'coffee,,1,cup,5,,,,,,,,,,,2026-12-10 15:00:00,2026-12-10 16:05:00',
    'apple,,1,medium,95,,,,,,,,,,,2026-12-10 22:00:00,'), {}, { now: '2026-12-16T10:00:00.000Z' });
  assert.deepEqual(r.entries.map((e) => e.created_at),
    ['2026-12-10T16:05:00.000Z', '2026-12-10T16:05:00.001Z', '2026-12-10T16:05:00.002Z', '2026-12-16T10:00:00.003Z']);
  const shuffled = r.entries.slice().sort((a, b) => (a.id < b.id ? -1 : 1));
  assert.deepEqual(L.entriesForDay(shuffled, '2026-12-10').breakfast.map((e) => e.food_name), ['toast', 'egg', 'coffee']);
});

test('re-importing fixes the order of entries already here, changing nothing else', async () => {
  const text = csv(
    'toast,,1,slice,80,,,,,,,,,,,2026-12-10 15:00:00,2026-12-10 16:05:00',
    'egg,,1,large,70,,,,,,,,,,,2026-12-10 15:00:00,2026-12-10 16:05:00',
    'coffee,,1,cup,5,,,,,,,,,,,2026-12-10 15:00:00,2026-12-10 16:05:00',
    'tea,,1,cup,2,,,,,,,,,,,2026-12-10 20:00:00,2026-12-10 20:01:00');
  const fresh = await I.importCSV(text);
  // As the old importer left them: one shared created_at, then the user edited, deleted and synced.
  const old = fresh.entries.map((e) => Object.assign({}, e, { created_at: '2026-12-15T09:00:00.000Z', updated_at: '2026-12-15T09:00:00+00:00' }));
  old[1].qty = 2; old[1].calories = 140;                           // edited egg
  old[3].deleted_at = '2026-12-15T10:00:00Z';                      // deleted tea
  const r = await I.importCSV(text, { foods: fresh.foods, entries: old }, { now: '2026-12-16T10:00:00.000Z' });
  assert.equal(r.newFoods.length + r.newEntries.length, 0, 'no rows added');
  assert.equal(r.reorder.length, 3, 'deleted entries are left alone');
  r.reorder.forEach((e) => {
    const was = old.find((o) => o.id === e.id);
    assert.deepEqual(Object.assign({}, e, { created_at: was.created_at }), was, 'only created_at changes');
    assert.equal(e.deleted_at, null);
  });
  assert.equal(r.reorder.find((e) => e.food_name === 'egg').qty, 2, 'edit kept');
  const after = old.map((o) => r.reorder.find((e) => e.id === o.id) || o).sort((a, b) => (a.id < b.id ? -1 : 1));
  assert.deepEqual(L.entriesForDay(after, '2026-12-10').breakfast.map((e) => e.food_name), ['toast', 'egg', 'coffee']);
  const third = await I.importCSV(text, { foods: fresh.foods, entries: after });
  assert.equal(third.reorder.length, 0, 'a second re-import has nothing left to fix');
});

test('re-importing after a food is renamed and its unit changed adds no second copy', async () => {
  const text = csv('broccoli,,4,floret,14,,,,,,,,,,,2026-12-10 01:00:00,2026-12-10 01:05:00',
    'broccoli,,8,floret,28,,,,,,,,,,,2026-12-11 01:00:00,2026-12-11 01:05:00');
  const first = await I.importCSV(text);
  const f = first.foods[0];
  const old = Object.assign({}, f, { units: f.units || [] });
  const draft = { name: 'Broccoli florets', base_qty: 4, base_unit: 'florets', calories: 14, nutrients: f.nutrients, units: [] };
  const renamed = L.planUnits(old, draft, { uses: L.unitUses(f.id, { entries: first.entries }) }).food;
  assert.deepEqual(renamed.units, [{ unit: 'floret', factor: 1, renamed_to: 'florets' }]);
  const again = await I.importCSV(text, { foods: [renamed], entries: first.entries });
  assert.equal(again.newFoods.length, 0, 'no second Broccoli');
  assert.equal(again.newEntries.length, 0);
  const more = await I.importCSV(text + '\r\n' + 'broccoli,,2,floret,7,,,,,,,,,,,2026-12-12 01:00:00,2026-12-12 01:05:00', { foods: [renamed], entries: first.entries });
  assert.equal(more.newFoods.length, 0);
  assert.deepEqual(more.newEntries.map((e) => [e.food_id, e.unit, e.calories]), [[f.id, 'floret', 7]], 'a new row attaches to the renamed food');
  assert.equal(L.scaleFood(renamed, 2, 'floret').calories, 7);
});

test('bad lines are reported, not imported', async () => {
  const r = await I.importCSV(csv(',,1,g,5,,,,,,,,,,,2025-10-22 19:00:00,', 'x,,0,g,5,,,,,,,,,,,2025-10-22 19:00:00,'));
  assert.equal(r.entries.length, 0);
  assert.equal(r.problems.length, 2);
  assert.deepEqual((await I.importCSV('Food,Brand\nx,y\n')).problems.length, 1);
});

/* ---------- the real export ---------- */
const real = process.env.FOODS_CSV;
if (real) {
  let r;
  const load = async () => (r = r || await I.importCSV(fs.readFileSync(real, 'utf8')));
  const day = (d) => {
    const es = r.entries.filter((e) => e.log_date === d);
    return { calories: Math.round(es.reduce((s, e) => s + e.calories, 0)), count: es.length };
  };

  test('export: 124 foods, 1,004 entries, 85 days, no problems', async () => {
    await load();
    assert.deepEqual(r.problems, []);
    assert.equal(r.foods.length, 124);
    assert.equal(r.entries.length, 1004);
    assert.equal(new Set(r.entries.map((e) => e.log_date)).size, 85);
    assert.equal(new Set(r.entries.map((e) => e.id)).size, 1004);
  });
  test('export: Oct 22, 2025 to Jan 8, 2026 averages 1,770 over 79 days', async () => {
    await load();
    const a = I.averageCalories(r.entries, '2025-10-22', '2026-01-08');
    assert.equal(a.days, 79);
    assert.equal(Math.round(a.average), 1770);
  });
  test('Trends: a custom range of Oct 22, 2025 to Jan 8, 2026 shows 1,770 over 79 of 79 days', async () => {
    await load();
    const range = L.trendRange('custom', '2026-12-16', r.entries, { from: '2025-10-22', to: '2026-01-08' });
    const t = L.trendSummary(r.entries, 'calories', range);
    assert.deepEqual([L.fmtCal(t.average), t.days, t.span], ['1,770', 79, 79]);
  });
  test('Combos: banana + yogurt and the kale salad kit are suggested', async () => {
    await load();
    const t0 = Date.now();
    const g = L.commonCombos(r.entries);
    const ms = Date.now() - t0;
    const names = (x) => x.food_ids.map((id) => r.foods.find((f) => f.id === id).name).sort();
    const top = g.slice(0, 2).map((x) => [names(x), x.count, x.slot]);
    assert.deepEqual(top[0], [['Organic Plain Yogurt', 'banana'], 38, top[0][2]]);
    assert.deepEqual(top[1], [['Cranberries, Sweetened Dried', 'Dressing, Asian Sesame Vinaigrette', 'Dry Roasted Pumpkin Seeds - PC Organics', 'Kale salad'], 33, 'lunch']);
    assert.ok(ms < 1000, 'took ' + ms + ' ms');
  });
  test('export: day totals', async () => {
    await load();
    assert.deepEqual(day('2025-12-05'), { calories: 2478, count: 17 });
    assert.deepEqual(day('2026-12-11'), { calories: 2329, count: 9 });
    assert.deepEqual(day('2026-12-13'), { calories: 2058, count: 12 });
  });
  test('export: alternative units and merges', async () => {
    await load();
    const f = (n) => r.foods.find((x) => x.name === n);
    assert.deepEqual([f('Loads of Raisins Raisin Bran').base_unit, f('Loads of Raisins Raisin Bran').units], ['g', [{ unit: 'cup', factor: 55 }]]);
    assert.deepEqual([f('Natural Peanut Butter, Crunchy').base_unit, f('Natural Peanut Butter, Crunchy').units], ['g', [{ unit: 'tbsp', factor: 15 }]]);
    assert.deepEqual([f('sugar cookie').base_unit, f('sugar cookie').units], ['large (4" diameter)', [{ unit: 'medium (3" diameter)', factor: 0.667 }]]);
    assert.ok(!f('Levantine Flavours Falaf') && !f('baby carrots'));
  });
  test('export: foods rebuild every base-unit entry within 0.01 calories', async () => {
    await load();
    const byId = Object.fromEntries(r.foods.map((f) => [f.id, f]));
    let worst = 0;
    r.entries.forEach((e) => {
      const food = byId[e.food_id];
      if (e.unit !== food.base_unit) return;
      worst = Math.max(worst, Math.abs(L.scaleFood(food, e.qty, e.unit).calories - e.calories));
    });
    assert.ok(worst < 0.01, 'worst error ' + worst);
  });
  test('export: second import of the same file adds 0 rows', async () => {
    await load();
    const again = await I.importCSV(fs.readFileSync(real, 'utf8'), { foods: r.foods, entries: r.entries });
    assert.equal(again.newFoods.length + again.newEntries.length, 0);
  });
} else {
  console.log('  (FOODS_CSV not set: skipping checks against the real export)');
}

run();
