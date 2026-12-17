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
  assert.deepEqual(L.dayParts('2026-12-16', '2026-12-16'), { main: 'Today', sub: 'Dec 16' });
  assert.deepEqual(L.dayParts('2026-12-15', '2026-12-16'), { main: 'Yesterday', sub: 'Dec 15' });
  assert.deepEqual(L.dayParts('2026-12-08', '2026-12-16'), { main: 'Tuesday', sub: 'Dec 8' });
  assert.deepEqual(L.dayParts('2025-12-05', '2026-12-16'), { main: 'Friday', sub: 'Dec 5, 2025' });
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

/* ---------- Day screen + basket ---------- */
const fd = (id, name, extra = {}) => Object.assign(L.makeFood(id, Object.assign({ name, base_qty: 1, base_unit: 'piece', calories: 100 }, extra)), extra);
const en = (id, food, date, slot, qty = 1, unit = 'piece', created = '2026-01-01T00:00:00Z') =>
  Object.assign(L.makeEntry(id, food, qty, unit, date, slot, created), {});

test('slotNow picks the slot nearest the time of day', () => {
  assert.equal(L.slotNow(new Date(2026, 11, 16, 12, 20)), 'lunch');
  assert.equal(L.slotNow(new Date(2026, 11, 16, 19, 30)), 'late_snack');
});

test('lastUsed returns the most recent amount, else the base amount', () => {
  const pb = fd('pb', 'peanut butter', { base_qty: 32, base_unit: 'g', units: [{ unit: 'tbsp', factor: 15 }] });
  assert.deepEqual(L.lastUsed([], pb), { qty: 32, unit: 'g' });
  const es = [en('1', pb, '2026-12-10', 'breakfast', 2, 'tbsp'), en('2', pb, '2026-12-12', 'breakfast', 16, 'g'),
    Object.assign(en('3', pb, '2026-12-14', 'breakfast', 3, 'tbsp'), { deleted_at: 'x' })];
  assert.deepEqual(L.lastUsed(es, pb), { qty: 16, unit: 'g' });
});

test('rankFoods puts recent and frequent first, this slot counting double', () => {
  const a = fd('a', 'apple'), b = fd('b', 'banana'), c = fd('c', 'cookie'), z = fd('z', 'zucchini');
  const arch = Object.assign(fd('x', 'archived thing'), { archived: true });
  const es = [en('1', a, '2026-12-10', 'pm_snack'), en('2', a, '2026-12-11', 'pm_snack'), en('3', a, '2026-12-12', 'pm_snack'),
    en('4', b, '2026-12-14', 'breakfast'), en('5', b, '2026-12-15', 'breakfast'),
    en('6', c, '2026-12-01', 'pm_snack'),
    en('7', z, '2025-01-01', 'breakfast'), en('8', z, '2025-01-02', 'breakfast'), en('9', z, '2025-01-03', 'breakfast')];
  const ids = (o) => L.rankFoods([z, c, b, a, arch], es, Object.assign({ today: '2026-12-16' }, o)).map((f) => f.id);
  assert.deepEqual(ids({ slot: 'breakfast' }), ['b', 'a', 'c', 'z'], 'old entries only count for recency');
  assert.deepEqual(ids({ slot: 'pm_snack' }), ['a', 'b', 'c', 'z'], 'b and c tie; b is more recent');
  assert.deepEqual(ids({ slot: 'pm_snack', query: 'an' }), ['b']);
});

test('sortFoods orders the Foods tab by most used, recently used or name', () => {
  const a = fd('a', 'apple'), b = fd('b', 'Banana'), c = fd('c', 'cookie'), z = fd('z', 'zucchini'), n = fd('n', 'never logged');
  const es = [en('1', a, '2026-12-10', 'lunch'), en('2', a, '2026-12-11', 'lunch'),
    en('3', b, '2026-12-15', 'breakfast'), en('4', c, '2026-12-01', 'lunch'), en('5', c, '2026-12-02', 'lunch'),
    en('6', z, '2025-01-01', 'lunch'), en('7', z, '2025-01-02', 'lunch'), en('8', z, '2025-01-03', 'lunch'),
    Object.assign(en('9', b, '2026-12-16', 'lunch'), { deleted_at: '2026-12-16T10:00:00Z' })];
  const ids = (m) => L.sortFoods([n, z, c, b, a], es, m).map((f) => f.id);
  assert.deepEqual(ids('used'), ['z', 'a', 'c', 'b', 'n'], 'all-time counts; a and c tie, a is more recent');
  assert.deepEqual(ids('recent'), ['b', 'a', 'c', 'z', 'n'], 'deleted entries do not count');
  assert.deepEqual(ids('name'), ['a', 'b', 'c', 'n', 'z']);
});

test('rescaleEntry scales the entry\'s own values and converts units', () => {
  const pb = fd('pb', 'pb', { base_qty: 32, base_unit: 'g', calories: 190, units: [{ unit: 'tbsp', factor: 15 }] });
  const e = Object.assign(en('1', pb, '2026-12-10', 'breakfast', 30, 'g'), { calories: 180, nutrients: Object.assign(L.cleanNutrients({}), { protein_g: 6 }) });
  const half = L.rescaleEntry(e, pb, 15, 'g');
  assert.equal(half.calories, 90);
  assert.equal(half.nutrients.protein_g, 3);
  assert.equal(half.nutrients.iron_mg, null);
  assert.equal(L.rescaleEntry(e, pb, 1, 'tbsp').calories, 90);
  assert.equal(L.rescaleEntry(e, null, 60).calories, 360);
  assert.equal(L.rescaleEntry(e, null, 1, 'tbsp'), null);
  assert.equal(L.rescaleEntry(e, pb, 0), null);
});

test('basket: first add sets date and slot, later adds keep them', () => {
  let b = L.emptyBasket();
  const ctx = { today: '2026-12-16', viewDate: '2026-12-14', nowSlot: 'dinner' };
  b = L.basketAdd(b, [{ key: 'k1', food_id: 'a', qty: 1, unit: 'piece' }], Object.assign({ kind: 'new' }, ctx));
  assert.deepEqual([b.date, b.slot], ['2026-12-14', 'dinner'], 'new food: day viewed, slot nearest now');
  b = L.basketAdd(b, [{ key: 'k2', food_id: 'b', qty: 2, unit: 'piece' }], Object.assign({ kind: 'copy', slot: 'lunch' }, ctx));
  assert.deepEqual([b.date, b.slot, b.items.length], ['2026-12-14', 'dinner', 2]);
  const c = L.basketAdd(L.emptyBasket(), [{ key: 'k', food_id: 'a', qty: 1, unit: 'piece' }], Object.assign({ kind: 'copy', slot: 'lunch' }, ctx));
  assert.deepEqual([c.date, c.slot], ['2026-12-16', 'lunch'], 'copy: today, its own slot');
  const d = L.basketAdd(L.emptyBasket(), [{ key: 'k', food_id: 'a', qty: 1, unit: 'piece' }], Object.assign({ kind: 'new', slot: 'am_snack' }, ctx));
  assert.equal(d.slot, 'am_snack', 'new food added from a slot uses that slot');
});

test('basket logs entries from the food\'s current nutrition', () => {
  const pizza = fd('p', 'pizza', { base_unit: 'pizza', calories: 900 });
  const b = { date: '2026-12-15', slot: 'dinner', items: [{ key: 'k', food_id: 'p', qty: 0.5, unit: 'pizza' }] };
  const lines = L.basketLines(b, { p: pizza });
  assert.equal(lines[0].scaled.calories, 450);
  let n = 0;
  const es = L.basketToEntries(b, { p: pizza }, () => 'id' + (++n), 'T');
  assert.deepEqual([es[0].id, es[0].log_date, es[0].slot, es[0].calories], ['id1', '2026-12-15', 'dinner', 450]);
});

test('nutrientRows marks partial and missing totals', () => {
  const rows = L.nutrientRows(L.sumNutrition([
    { calories: 1, nutrients: { iron_mg: 4, protein_g: 12.34, fat_g: 3.21 } },
    { calories: 1, nutrients: { iron_mg: 3, protein_g: 1 } },
    { calories: 1, nutrients: { protein_g: 1 } }]));
  const by = Object.fromEntries(rows.map((r) => [r.key, r]));
  assert.equal(by.iron_mg.text, '7 mg, 2 of 3 foods');
  assert.equal(by.protein_g.text, '14 g');
  assert.equal(by.fat_g.text, '3.2 g, 1 of 3 foods');
  assert.equal(by.calcium_mg.text, 'No data');
});

run();
