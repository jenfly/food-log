/* Pure logic tests: node tests/test.js */
const assert = require('node:assert/strict');
const L = require('../logic.js');
const { test, run } = require('./run.js');

test('nearestSlot uses the plan hours', () => {
  assert.equal(L.nearestSlot(7), 'breakfast');
  assert.equal(L.nearestSlot(9), 'am_snack');
  assert.equal(L.nearestSlot(11), 'am_snack');   // tie 10/12 goes to the earlier slot
  assert.equal(L.nearestSlot(12.9), 'lunch');
  assert.equal(L.nearestSlot(16), 'pm_snack');   // tie 15/17
  assert.equal(L.nearestSlot(18), 'dinner');
  assert.equal(L.nearestSlot(20), 'late_snack');
  assert.equal(L.nearestSlot(23.5), 'late_snack');
  assert.equal(L.nearestSlot(1), 'breakfast');
});

test('localDateISO uses the local date, not UTC', () => {
  const d = new Date(2026, 11, 16, 23, 30); // 11:30 pm local
  assert.equal(L.localDateISO(d), '2026-12-16');
  assert.equal(L.addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(L.addDays('2026-03-01', -1), '2026-02-28');
});

test('dayLabel', () => {
  assert.equal(L.dayLabel('2026-12-16', '2026-12-16'), 'Today');
  assert.equal(L.dayLabel('2026-12-15', '2026-12-16'), 'Yesterday');
  assert.equal(L.dayLabel('2026-12-13', '2026-12-16'), 'Sunday, Dec 13');
  assert.equal(L.dayLabel('2025-12-05', '2026-12-16'), 'Friday, Dec 5, 2025');
});

const pizza = L.makeFood('f1', {
  name: 'Spinach, Thin Crust Pizza', brand: 'Dr.Oetker', base_qty: 1, base_unit: 'pizza', calories: 900,
  nutrients: { fat_g: 42, protein_g: 28, iron_mg: 7, vitamin_d_iu: null, bogus: 5 }, source: 'track_screenshot'
}, '2026-12-16T00:00:00.000Z');

test('makeFood keeps unknown nutrients null and drops unknown keys', () => {
  assert.equal(pizza.nutrients.vitamin_d_iu, null);
  assert.equal(pizza.nutrients.calcium_mg, null);
  assert.equal(pizza.nutrients.bogus, undefined);
  assert.equal(pizza.nutrients.fat_g, 42);
});

test('half a pizza is 450 calories', () => {
  const e = L.makeEntry('e1', pizza, 0.5, 'pizza', '2026-12-16', 'dinner');
  assert.equal(e.calories, 450);
  assert.equal(e.nutrients.protein_g, 14);
  assert.equal(e.nutrients.calcium_mg, null);
  assert.equal(e.food_name, 'Spinach, Thin Crust Pizza');
});

test('alternative units scale through the factor', () => {
  const pb = L.makeFood('f2', { name: 'Natural Peanut Butter, Crunchy', base_qty: 32, base_unit: 'g', calories: 190, units: [{ unit: 'tbsp', factor: 15 }] });
  assert.equal(L.unitFactor(pb, 'g'), 1);
  assert.equal(L.unitFactor(pb, 'tbsp'), 15);
  assert.equal(L.unitFactor(pb, 'cup'), null);
  assert.ok(Math.abs(L.scaleFood(pb, 1, 'tbsp').calories - 190 * 15 / 32) < 1e-9);
  assert.equal(L.scaleFood(pb, 1, 'cup'), null);
});

test('sumNutrition marks partial totals and never counts missing as zero', () => {
  const s = L.sumNutrition([
    { calories: 100, nutrients: { iron_mg: 2, protein_g: 5 } },
    { calories: 200, nutrients: { iron_mg: null, protein_g: 10 } },
    { calories: 50, nutrients: {} }
  ]);
  assert.equal(s.calories, 350);
  assert.deepEqual(s.nutrients.iron_mg, { value: 2, known: 1, of: 3 });
  assert.deepEqual(s.nutrients.protein_g, { value: 15, known: 2, of: 3 });
  assert.deepEqual(s.nutrients.calcium_mg, { value: 0, known: 0, of: 3 });
});

test('toServerRow sends only known columns, with defaults', () => {
  const r = L.toServerRow('foods', Object.assign({}, pizza, { updated_at: 'x', user_id: 'u', extra: 1 }));
  assert.deepEqual(Object.keys(r), L.COLUMNS.foods);
  assert.equal(r.updated_at, undefined);
  const c = L.toServerRow('combos', { id: 'c1', name: 'x', created_at: 't' });
  assert.deepEqual(c.items, []);
  assert.equal(c.deleted_at, null);
});

test('entriesForDay groups by slot, skips deleted and other days', () => {
  const rows = [
    { id: 'a', log_date: '2026-12-16', slot: 'lunch', created_at: '2', deleted_at: null },
    { id: 'b', log_date: '2026-12-16', slot: 'lunch', created_at: '1', deleted_at: null },
    { id: 'c', log_date: '2026-12-16', slot: 'dinner', created_at: '1', deleted_at: '2026-12-16' },
    { id: 'd', log_date: '2026-12-15', slot: 'dinner', created_at: '1', deleted_at: null }
  ];
  const g = L.entriesForDay(rows, '2026-12-16');
  assert.deepEqual(g.lunch.map((e) => e.id), ['b', 'a']);
  assert.equal(g.dinner.length, 0);
  assert.deepEqual(Object.keys(g), L.SLOTS);
});

test('pullSince backs off five minutes; pullQuery pages by updated_at, id', () => {
  assert.equal(L.pullSince(null), null);
  assert.equal(L.pullSince('2026-12-16T10:05:00.000000+00:00'), '2026-12-16T10:00:00.000Z');
  assert.equal(L.pullQuery(null, null, 1000), '?select=*&order=updated_at.asc,id.asc&limit=1000');
  assert.match(L.pullQuery('2026-12-16T10:00:00.000Z', null, 1000), /&updated_at=gte\.2026-12-16T10%3A00%3A00\.000Z$/);
  const q = decodeURIComponent(L.pullQuery('x', { updated_at: '2026-12-16T10:00:00.5+00:00', id: 'abc' }, 1000));
  assert.match(q, /or=\(updated_at\.gt\."2026-12-16T10:00:00\.5\+00:00",and\(updated_at\.eq\."2026-12-16T10:00:00\.5\+00:00",id\.gt\.abc\)\)$/);
});

run();
