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

test('guessMeal picks the meal just eaten from the time', () => {
  const at = (h, m) => L.guessMeal(new Date(2026, 11, 17, h, m));
  assert.equal(at(0, 30), 'breakfast');
  assert.equal(at(10, 29), 'breakfast');
  assert.equal(at(10, 30), 'lunch');
  assert.equal(at(14, 29), 'lunch');
  assert.equal(at(14, 30), 'pm_snack');
  assert.equal(at(16, 59), 'pm_snack');
  assert.equal(at(17, 0), 'dinner');
  assert.equal(at(20, 29), 'dinner');
  assert.equal(at(20, 30), 'late_snack');
  assert.equal(at(23, 59), 'late_snack');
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
    { id: 'a', log_date: '2026-12-16', slot: 'lunch', created_at: '2026-12-16T20:00:00.002Z', deleted_at: null },
    { id: 'b', log_date: '2026-12-16', slot: 'lunch', created_at: '2026-12-16T20:00:00.001Z', deleted_at: null },
    { id: 'c', log_date: '2026-12-16', slot: 'dinner', created_at: '2026-12-16T20:00:00.001Z', deleted_at: '2026-12-16' },
    { id: 'd', log_date: '2026-12-15', slot: 'dinner', created_at: '2026-12-16T20:00:00.001Z', deleted_at: null }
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

test('sortFoods orders the Foods tab by most used, recently used, recently added or name', () => {
  const a = fd('a', 'apple'), b = fd('b', 'Banana'), c = fd('c', 'cookie'), z = fd('z', 'zucchini'), n = fd('n', 'never logged');
  const es = [en('1', a, '2026-12-10', 'lunch'), en('2', a, '2026-12-11', 'lunch'),
    en('3', b, '2026-12-15', 'breakfast'), en('4', c, '2026-12-01', 'lunch'), en('5', c, '2026-12-02', 'lunch'),
    en('6', z, '2025-01-01', 'lunch'), en('7', z, '2025-01-02', 'lunch'), en('8', z, '2025-01-03', 'lunch'),
    Object.assign(en('9', b, '2026-12-16', 'lunch'), { deleted_at: '2026-12-16T10:00:00Z' })];
  const ids = (m) => L.sortFoods([n, z, c, b, a], es, m).map((f) => f.id);
  assert.deepEqual(ids('used'), ['z', 'a', 'c', 'b', 'n'], 'all-time counts; a and c tie, a is more recent');
  assert.deepEqual(ids('recent'), ['b', 'a', 'c', 'z', 'n'], 'deleted entries do not count');
  assert.deepEqual(ids('name'), ['a', 'b', 'c', 'n', 'z']);
  const made = (f, t) => Object.assign(f, { created_at: t });
  made(a, '2026-12-01T00:00:00Z'); made(b, '2026-12-03T09:00:00+00:00'); made(c, '2026-12-03T08:00:00Z');
  made(z, '2026-12-03T09:00:00Z'); made(n, '2026-12-20T00:00:00Z');
  assert.deepEqual(ids('added'), ['n', 'b', 'z', 'c', 'a'], 'newest created first, logging ignored; same time ties by name');
});

test('sameFoodData ignores updated_at and key order', () => {
  const f = fd('a', 'apple', { nutrients: { protein: 1, fat: null }, units: [{ unit: 'g', factor: 0.01 }] });
  const g = Object.assign({ updated_at: 'later' }, JSON.parse(JSON.stringify(f)));
  g.nutrients = { fat: null, protein: 1 };
  assert.ok(L.sameFoodData(f, g));
  assert.ok(!L.sameFoodData(f, Object.assign({}, g, { calories: 101 })));
  assert.ok(!L.sameFoodData(f, Object.assign({}, g, { units: [] })));
});

test('trendRange ends yesterday; all starts at the first logged day; custom is capped', () => {
  const es = [{ log_date: '2026-11-02' }, { log_date: '2026-10-01', deleted_at: 'x' }, { log_date: '2026-12-16' }];
  assert.deepEqual(L.trendRange('7', '2026-12-16', es), { from: '2026-12-09', to: '2026-12-15', span: 7 });
  assert.deepEqual(L.trendRange('28', '2026-12-16', es).span, 28);
  assert.deepEqual(L.trendRange('all', '2026-12-16', es), { from: '2026-11-02', to: '2026-12-15', span: 44 });
  assert.deepEqual(L.trendRange('custom', '2026-12-16', es, { from: '2026-12-20', to: '2026-12-01' }), { from: '2026-12-01', to: '2026-12-15', span: 15 });
  assert.deepEqual(L.trendRange('7', '2026-12-16', es, null, true), { from: '2026-12-10', to: '2026-12-16', span: 7 }, 'with today: same length, ends today');
  assert.deepEqual(L.trendRange('all', '2026-12-16', es, null, true).to, '2026-12-16');
  assert.deepEqual(L.trendRange('custom', '2026-12-16', es, { from: '2026-12-01', to: '2026-12-20' }, true), { from: '2026-12-01', to: '2026-12-16', span: 16 });
  assert.equal(L.daysBetween('2026-03-07', '2026-03-09'), 2, 'across the DST change');
});

test('trendSummary counts logged days only and marks partial nutrients', () => {
  const e = (d, cal, fiber) => ({ log_date: d, calories: cal, nutrients: { fiber_g: fiber } });
  const es = [e('2026-12-10', 1000, 5), e('2026-12-10', 800, null), e('2026-12-12', 2000, null), e('2026-12-15', 1500, 3),
    Object.assign(e('2026-12-14', 9999, 9), { deleted_at: 'x' }), e('2026-12-16', 500, 1)];
  const range = L.trendRange('7', '2026-12-16', es);
  const cal = L.trendSummary(es, 'calories', range);
  assert.deepEqual([cal.average, cal.days, cal.span, cal.partial], [1766.6666666666667, 3, 7, false], 'today and the deleted entry are left out');
  const fib = L.trendSummary(es, 'fiber_g', range);
  assert.deepEqual([fib.average, fib.days, fib.logged, fib.known, fib.of, fib.partial], [4, 2, 3, 2, 4, true], 'Dec 12 has no fiber value, so it is not a 0');
});

test('trendUnit: days, 7-day blocks or months to suit the range', () => {
  assert.deepEqual(['7', '28', '84', 'all'].map((k) => L.trendUnit(k, 5)), ['day', 'block', 'block', 'month']);
  assert.deepEqual([1, 14, 15, 92, 93].map((n) => L.trendUnit('custom', n)), ['day', 'day', 'block', 'block', 'month']);
});

test('trendBars: blocks count back from the last day, gaps for empty bars, days listed', () => {
  const e = (d, cal) => ({ log_date: d, calories: cal, nutrients: {} });
  const es = [e('2026-11-30', 1000), e('2026-12-01', 2000), e('2026-12-15', 1800), e('2026-12-15', 200)];
  const bars = (range, unit) => L.trendBars(es, 'calories', range, unit);
  const range = { from: '2026-12-01', to: '2026-12-15', span: 15 };
  const b = bars(range, 'block');
  assert.deepEqual(b.map((x) => [x.start, x.end, x.average, x.count, x.cut]), [
    ['2026-12-01', '2026-12-01', 2000, 1, true], ['2026-12-02', '2026-12-08', null, 0, false], ['2026-12-09', '2026-12-15', 2000, 1, false]]);
  assert.deepEqual(b[2].days, [{ date: '2026-12-15', value: 2000, known: 2, of: 2 }]);
  for (const [kind, n] of [['28', 4], ['84', 12]]) {
    const w = bars(L.trendRange(kind, '2026-12-16', es), 'block');
    assert.equal(w.length, n);
    assert.ok(w.every((x) => !x.cut && L.daysBetween(x.start, x.end) === 6), 'only whole blocks');
  }
  assert.equal(bars(L.trendRange('7', '2026-12-16', es), 'day').length, 7, 'one bar per day, empty ones too');
  assert.deepEqual(bars({ from: '2026-10-22', to: '2026-12-15' }, 'month').map((x) => [x.start, x.end, x.cut]),
    [['2026-10-22', '2026-10-31', true], ['2026-11-01', '2026-11-30', false], ['2026-12-01', '2026-12-15', true]]);
  assert.deepEqual(bars({ from: '2026-12-16', to: '2026-12-15' }, 'day'), []);
});

test('spanLabel and monthLabel', () => {
  assert.equal(L.spanLabel('2026-12-18', '2026-12-24', '2026-12-25'), 'Dec 18–24');
  assert.equal(L.spanLabel('2026-11-27', '2026-12-03', '2026-12-25'), 'Nov 27–Dec 3');
  assert.equal(L.spanLabel('2025-12-29', '2026-01-04', '2026-12-16'), 'Dec 29–Jan 4, 2026');
  assert.equal(L.spanLabel('2026-12-01', '2026-12-01', '2026-12-16'), 'Dec 1');
  assert.equal(L.monthLabel('2025-10-22'), 'Oct 2025');
});

const PIZZA_PASTE = require('node:fs').readFileSync(require('node:path').join(__dirname, 'fixtures/pizza-paste.json'), 'utf8');

test('parsePasteFood reads the pizza example, fenced or not', () => {
  for (const text of [PIZZA_PASTE, 'Here you go:\n```json\n' + PIZZA_PASTE + '```\n']) {
    const r = L.parsePasteFood(text);
    assert.equal(r.error, undefined);
    assert.deepEqual(r.missing, []);
    assert.equal(r.warning, null);
    assert.equal(r.count, 1);
    assert.deepEqual([r.food.name, r.food.brand, r.food.base_qty, r.food.base_unit, r.food.calories, r.food.source],
      ['Spinach, Thin Crust Pizza', 'Dr.Oetker', 1, 'pizza', 900, 'track_screenshot']);
    assert.equal(r.food.nutrients.sodium_mg, 1370);
    assert.equal(r.food.nutrients.vitamin_d_iu, null);
    assert.deepEqual(r.food.units, []);
    const f = L.makeFood('p', r.food);
    assert.equal(L.makeEntry('e', f, 0.5, 'pizza', '2026-12-16', 'dinner').calories, 450);
  }
});

test('parsePasteFood: alt units, blanks for missing fields, bad JSON, several foods', () => {
  const r = L.parsePasteFood(JSON.stringify({ v: 1, name: 'Rice crackers', brand: null, serving_qty: 20, serving_unit: 'g',
    alt_qty: 3, alt_unit: 'crackers', calories: null, fat_g: '1.5', source: 'label_photo', notes: 'Check the fat' }));
  assert.deepEqual(r.food.units, [{ unit: 'crackers', factor: 20 / 3, qty: 3, base: 20 }], '3 crackers = 20 g, as pasted');
  assert.deepEqual(r.missing, ['calories']);
  assert.equal(r.food.calories, null);
  assert.equal(r.food.nutrients.fat_g, 1.5);
  assert.equal(r.notes, 'Check the fat');
  assert.equal(L.parsePasteFood('{"name": "x",').error, 'That isn’t valid JSON');
  assert.ok(L.parsePasteFood('{"name": "x"}').warning, 'no v: 1');
  const two = L.parsePasteFood('```json\n{"v":1,"name":"a"}\n```\n```json\n{"v":1,"name":"b"}\n```');
  assert.equal(two.count, 2);
  assert.equal(two.food.name, 'a');
  assert.deepEqual(two.missing, ['amount', 'unit', 'calories']);
});

test('parsePasteFood v2: every valid, distinct unit comes through', () => {
  const r = L.parsePasteFood(JSON.stringify({ v: 2, name: 'Lentil soup', brand: 'Invented Co', serving_qty: 150, serving_unit: 'g',
    units: [
      { qty: 0.75, unit: 'cup', equals: 150 },
      { qty: 150, unit: ' G ', equals: 150 },
      { qty: 1, unit: 'box', equals: 300 },
      { qty: 1, unit: 'Cup', equals: 140 },
      { qty: 0, unit: 'spoon', equals: 10 },
      { qty: 1, unit: '', equals: 10 }
    ],
    calories: 160, source: 'label_photo', notes: null }));
  assert.equal(r.warning, null);
  assert.deepEqual(r.missing, []);
  assert.deepEqual(r.food.units, [
    { unit: 'cup', factor: 200, qty: 0.75, base: 150 },
    { unit: 'box', factor: 300, qty: 1, base: 300 }
  ]);
  const f = L.makeFood('s', r.food);
  assert.equal(Math.round(L.makeEntry('e', f, 1, 'cup', '2026-12-16', 'lunch').calories * 100) / 100, 213.33, '1 cup = 200 g');
  assert.deepEqual(L.parsePasteFood('{"v":2,"name":"a","serving_qty":1,"serving_unit":"g","units":"cup"}').food.units, [], 'units not a list');
  const both = L.parsePasteFood(JSON.stringify({ v: 2, name: 'Crackers', serving_qty: 20, serving_unit: 'g',
    units: [{ qty: 3, unit: 'crackers', equals: 20 }, { qty: 1, unit: 'box', equals: 200 }], alt_qty: 4, alt_unit: 'Crackers', calories: 90 }));
  assert.deepEqual(both.food.units.map(u => u.unit), ['crackers', 'box'], 'alt pair used too, minus duplicates');
  const alt = L.parsePasteFood(JSON.stringify({ v: 1, name: 'Crackers', serving_qty: 20, serving_unit: 'g',
    units: [{ qty: 1, unit: 'box', equals: 200 }], alt_qty: 3, alt_unit: 'crackers', calories: 90 }));
  assert.deepEqual(alt.food.units.map(u => u.unit), ['box', 'crackers']);
  assert.ok(L.parsePasteFood('{"v":3,"name":"x"}').warning.includes('"v": 2'));
});

test('sameFood matches name and brand, ignoring case and spacing', () => {
  const fs = [fd('a', 'Spinach, Thin Crust Pizza', { brand: 'Dr.Oetker' }), fd('b', 'banana'),
    Object.assign(fd('c', 'gone'), { deleted_at: '2026-01-01' })];
  assert.equal(L.sameFood(fs, ' spinach,  thin crust pizza', 'dr.oetker').id, 'a');
  assert.equal(L.sameFood(fs, 'Spinach, Thin Crust Pizza', null), null);
  assert.equal(L.sameFood(fs, 'Banana', ''), fs[1]);
  assert.equal(L.sameFood(fs, 'banana', null, 'b'), null, 'skips the food being edited');
  assert.equal(L.sameFood(fs, 'gone', null), null);
});

test('entriesCSV: live entries in date and meal order, quoted text, blank unknowns', () => {
  const p = fd('p', 'Pizza, thin', { brand: 'Dr. "O"', calories: 900, nutrients: L.cleanNutrients({ protein_g: 28 }) });
  const es = [en('2', p, '2026-12-16', 'dinner', 0.5), en('1', p, '2026-12-16', 'lunch', 1),
    Object.assign(en('3', p, '2026-12-15', 'lunch'), { deleted_at: '2026-12-15T00:00:00Z' })];
  const lines = L.entriesCSV(es, [p]).trim().split('\r\n');
  assert.equal(lines.length, 3);
  assert.equal(lines[0].split(',').slice(0, 8).join(','), 'Date,Meal,Food,Brand,Amount,Unit,Calories,Protein (g)');
  assert.equal(lines[1], '2026-12-16,Lunch,"Pizza, thin","Dr. ""O""",1,piece,900,28' + ','.repeat(12));
  assert.equal(lines[2], '2026-12-16,Dinner,"Pizza, thin","Dr. ""O""",0.5,piece,450,14' + ','.repeat(12));
  const b = L.exportBackup({ foods: [p], entries: es }, '2026-12-16T00:00:00Z');
  assert.deepEqual([b.app, b.v, b.foods.length, b.entries.length, b.combos.length], ['food-log', 1, 1, 3, 0]);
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
  const es = L.basketToEntries(b, { p: pizza }, () => 'id' + (++n), '2026-12-15T02:00:00.000Z');
  assert.deepEqual([es[0].id, es[0].log_date, es[0].slot, es[0].calories], ['id1', '2026-12-15', 'dinner', 450]);
});

test('byCreated compares times, not strings, then id', () => {
  const s = (rows) => rows.slice().sort(L.byCreated).map((r) => r.id);
  // "+00:00" from the server against "Z" from this device; "00+" sorts before "00.5" as text
  assert.deepEqual(s([{ id: 'x', created_at: '2026-12-16T20:00:00.5+00:00' }, { id: 'y', created_at: '2026-12-16T20:00:00.100Z' }]), ['y', 'x']);
  assert.deepEqual(s([{ id: 'b', created_at: '2026-12-16T20:00:00Z' }, { id: 'a', created_at: '2026-12-16T20:00:00.000+00:00' }]), ['a', 'b'], 'same time: by id');
});

test('a 3-item basket keeps its order with random ids, and copying the meal keeps it too', () => {
  const foods = { t: fd('t', 'toast'), e: fd('e', 'egg'), c: fd('c', 'coffee') };
  const items = ['t', 'e', 'c'].map((id) => ({ key: 'k' + id, food_id: id, qty: 1, unit: 'piece' }));
  const order = (g) => g.map((e) => e.food_id);
  for (let run = 0; run < 20; run++) {
    const b = { date: '2026-12-16', slot: 'breakfast', items };
    const es = L.basketToEntries(b, foods, () => crypto.randomUUID(), '2026-12-16T15:00:00.000Z');
    assert.deepEqual(es.map((e) => e.created_at), ['2026-12-16T15:00:00.000Z', '2026-12-16T15:00:00.001Z', '2026-12-16T15:00:00.002Z']);
    const shuffled = es.slice().sort(() => Math.random() - 0.5);
    const meal = L.entriesForDay(shuffled, '2026-12-16').breakfast;
    assert.deepEqual(order(meal), ['t', 'e', 'c']);
    assert.deepEqual(order(L.mealsOf(shuffled)[0].entries), ['t', 'e', 'c']);
    // copy the meal (as app.js does): Day order into the basket, then log it again
    const copy = L.basketAdd(L.emptyBasket(), meal.map((e) => ({ key: e.id, food_id: e.food_id, qty: e.qty, unit: e.unit })),
      { kind: 'copy', slot: 'breakfast', today: '2026-12-17', nowSlot: 'lunch' });
    assert.deepEqual(copy.items.map((it) => it.food_id), ['t', 'e', 'c']);
    const again = L.basketToEntries(copy, foods, () => crypto.randomUUID(), '2026-12-17T15:00:00.000Z');
    assert.deepEqual(order(L.entriesForDay(again.slice().reverse(), '2026-12-17').breakfast), ['t', 'e', 'c']);
  }
});

test('editing an entry keeps its created_at', () => {
  const egg = fd('e', 'egg', { calories: 70 });
  const e = L.makeEntry('x', egg, 1, 'piece', '2026-12-16', 'breakfast', '2026-12-16T15:00:00.002Z');
  const d = L.rescaleEntry(e, egg, 2, 'piece');
  assert.equal(d.calories, 140);
  assert.equal(d.created_at, '2026-12-16T15:00:00.002Z');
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

/* ---------- combos and recipes ---------- */
const meal = (date, slot, foods, t = '0') => foods.map((f, i) => ({ id: date + slot + f[0] + i, log_date: date, slot, food_id: f[0], qty: f[1] || 1, unit: f[2] || 'piece', calories: 1, nutrients: {}, created_at: '2026-01-01T00:0' + i + ':0' + t + 'Z', deleted_at: null }));

test('commonCombos finds pairs and kits, and keeps a kit whole', () => {
  let es = [];
  for (let d = 1; d <= 6; d++) es = es.concat(meal('2026-11-0' + d, 'am_snack', [['banana'], ['yogurt', 175, 'g']]));
  for (let d = 1; d <= 4; d++) es = es.concat(meal('2026-11-0' + d, 'lunch', [['kale'], ['cran', 15, 'g'], ['seeds'], ['dressing'], d === 4 ? ['falafel'] : ['carrot']]));
  es = es.concat(meal('2026-11-09', 'lunch', [['kale', 0.5, 'bag'], ['cran', 20, 'g'], ['seeds'], ['dressing']]));
  es = es.concat(meal('2026-11-08', 'dinner', [['pasta'], ['banana']]));
  es.push(Object.assign(meal('2026-11-07', 'am_snack', [['banana'], ['yogurt']])[0], {}), ...meal('2026-11-07', 'am_snack', [['yogurt']]).map((e) => Object.assign(e, { deleted_at: 'x' })));
  const g = L.commonCombos(es);
  const keys = g.map((x) => x.key);
  assert.equal(keys[0], 'banana,yogurt');
  assert.equal(g[0].count, 6, 'a deleted yogurt does not count');
  assert.equal(g[0].slot, 'am_snack');
  assert.equal(keys[1], 'cran,dressing,kale,seeds');
  assert.equal(g[1].count, 5);
  assert.equal(g[1].slot, 'lunch');
  assert.deepEqual(g[1].items.map((i) => [i.food_id, i.qty]), [['kale', 0.5], ['cran', 20], ['seeds', 1], ['dressing', 1]], 'amounts come from the latest meal');
  assert.ok(keys.includes('carrot,cran,dressing,kale,seeds'), 'kit + carrot (3 meals) is its own group');
  assert.ok(!keys.includes('cran,kale'), 'no pairs from inside the kit');
  assert.equal(L.commonCombos(es, { min: 7 }).length, 0);
});

test('comboName, comboNamed and rankCombos', () => {
  const by = { a: fd('a', 'banana'), b: fd('b', 'yogurt'), c: fd('c', 'kale') };
  assert.equal(L.comboName([{ food_id: 'a' }, { food_id: 'b' }], by), 'banana + yogurt');
  assert.equal(L.comboName([{ food_id: 'c' }, { food_id: 'a' }, { food_id: 'b' }], by), 'kale + 2 more');
  const c1 = L.makeCombo('1', ' Snack ', [{ food_id: 'a', qty: 1, unit: 'piece', key: 'x' }], 'T');
  const c2 = L.makeCombo('2', 'Salad', [{ food_id: 'c', qty: 1, unit: 'piece' }], 'T');
  assert.deepEqual(c1.items, [{ food_id: 'a', qty: 1, unit: 'piece' }]);
  assert.equal(L.comboNamed([c1, c2], 'snack ').id, '1');
  assert.equal(L.comboNamed([c1, c2], 'snack', '1'), null);
  const es = meal('2026-12-10', 'lunch', [['c']]).concat(meal('2026-12-11', 'lunch', [['c']]), meal('2026-12-12', 'pm_snack', [['a']]));
  assert.deepEqual(L.rankCombos([c1, c2], es, {}).map((c) => c.id), ['2', '1']);
  assert.deepEqual(L.rankCombos([c1, c2], es, { slot: 'pm_snack', today: '2026-12-16' }).map((c) => c.id), ['2', '1'], '2 lunches = 1 pm snack x 2; tie goes by name');
  assert.deepEqual(L.rankCombos([c1, c2], es, { query: 'sal' }).map((c) => c.id), ['2']);
  assert.deepEqual(L.rankCombos([c1, Object.assign({}, c2, { deleted_at: 'x' })], es, {}).map((c) => c.id), ['1']);
});

test('recipe per serving, with partial nutrients', () => {
  const by = {
    mix: fd('mix', 'cookie mix', { base_qty: 100, base_unit: 'g', calories: 464.2, nutrients: { protein_g: 5, iron_mg: 2 } }),
    egg: fd('egg', 'egg', { base_unit: 'large', calories: 72, nutrients: { protein_g: 6.3, iron_mg: 0.9 } }),
    butter: fd('butter', 'butter', { base_qty: 14, base_unit: 'g', calories: 102, nutrients: { protein_g: 0.1 }, units: [{ unit: 'tbsp', factor: 14 }] })
  };
  const recipe = { servings: 16, items: [{ food_id: 'mix', qty: 450, unit: 'g' }, { food_id: 'egg', qty: 1, unit: 'large' }, { food_id: 'butter', qty: 2, unit: 'tbsp' }] };
  const t = L.recipeTotals(recipe, by);
  assert.ok(t.ok);
  assert.equal(Math.round(t.whole), 2365);
  assert.equal(Math.round(t.calories), 148);
  assert.deepEqual(t.known.iron_mg, { known: 2, of: 3 });
  assert.equal(t.nutrients.calcium_mg, null, 'no ingredient has it');
  assert.equal(Math.round(t.nutrients.iron_mg * 1000), Math.round((9 + 0.9) / 16 * 1000));
  const food = L.recipeFood(L.makeFood('r', { name: 'Cookies', base_qty: 1, base_unit: 'x', calories: 0 }), recipe, by);
  assert.deepEqual([food.base_qty, food.base_unit, Math.round(food.calories)], [1, 'serving', 148]);
  assert.deepEqual(food.units, [{ unit: 'whole recipe', factor: 16 }]);
  assert.equal(Math.round(L.scaleFood(food, 1, 'whole recipe').calories), 2365);
  assert.ok(!L.recipeTotals({ servings: 2, items: [{ food_id: 'gone', qty: 1, unit: 'g' }] }, by).ok);
  assert.ok(!L.recipeTotals({ servings: 2, items: [] }, by).ok);
});

test('refreshRecipes recalculates recipes that use a changed food', () => {
  const egg = fd('egg', 'egg', { base_unit: 'large', calories: 72 });
  const toast = fd('toast', 'toast', { calories: 80 });
  const r1 = L.recipeFood(L.makeFood('r1', { name: 'Eggs on toast', base_qty: 1, base_unit: 's', calories: 0 }), { servings: 1, items: [{ food_id: 'egg', qty: 2, unit: 'large' }, { food_id: 'toast', qty: 1, unit: 'piece' }] }, { egg, toast });
  const r2 = L.recipeFood(L.makeFood('r2', { name: 'Toast', base_qty: 1, base_unit: 's', calories: 0 }), { servings: 1, items: [{ food_id: 'toast', qty: 1, unit: 'piece' }] }, { egg, toast });
  assert.equal(r1.calories, 224);
  const egg2 = Object.assign({}, egg, { calories: 80 });
  const out = L.refreshRecipes([egg2, toast, r1, r2], 'egg').rows;
  assert.deepEqual(out.map((f) => [f.id, f.calories]), [['r1', 240]]);
  assert.deepEqual(L.refreshRecipes([egg, toast, r1, r2], 'egg'), { rows: [], stuck: [] }, 'nothing changed');
});

test('recipe column is pushed only for recipe foods', () => {
  const plain = fd('a', 'apple');
  assert.ok(!('recipe' in L.toServerRow('foods', plain)));
  const r = Object.assign({}, plain, { recipe: { servings: 2, items: [] } });
  assert.deepEqual(L.toServerRow('foods', r).recipe, { servings: 2, items: [] });
  assert.ok(L.pushColumns('foods', r).includes('recipe'));
  assert.ok(!L.pushColumns('entries', r).includes('recipe'));
});

/* ---------- food photos ---------- */
const WEBP = 'data:image/webp;base64,UklGRhIAAABXRUJQVlA4';
test('safeThumb accepts only small WebP, JPEG and PNG data URLs', () => {
  assert.equal(L.safeThumb(WEBP), WEBP);
  assert.equal(L.safeThumb('data:image/jpeg;base64,/9j/4AAQ=='), 'data:image/jpeg;base64,/9j/4AAQ==');
  assert.equal(L.safeThumb('data:image/png;base64,iVBORw0KGgo='), 'data:image/png;base64,iVBORw0KGgo=');
  for (const bad of [null, undefined, '', 42, 'data:image/svg+xml;base64,PHN2Zz4=', 'javascript:alert(1)',
    'https://example.com/a.jpg', 'data:image/png;base64,abc" onerror="x', 'data:text/html;base64,PGI+',
    'data:image/webp;base64,' + 'A'.repeat(L.THUMB_MAX)]) assert.equal(L.safeThumb(bad), null, String(bad).slice(0, 40));
});

test('thumbCrop takes the centred square', () => {
  assert.deepEqual(L.thumbCrop(3000, 4000), { sx: 0, sy: 500, size: 3000 });
  assert.deepEqual(L.thumbCrop(4032, 3024), { sx: 504, sy: 0, size: 3024 });
  assert.deepEqual(L.thumbCrop(120, 120), { sx: 0, sy: 0, size: 120 });
});

test('pickThumb: WebP at 0.7, lower quality until it fits, JPEG without WebP', () => {
  const calls = [];
  const fake = (webp, sizes) => (type, q) => {
    calls.push([type, q]);
    const t = type === 'image/webp' && !webp ? 'image/png' : type; // browsers without WebP return PNG
    return 'data:' + t + ';base64,' + 'A'.repeat(sizes(q));
  };
  let url = L.pickThumb(fake(true, () => 8000));
  assert.ok(url.startsWith('data:image/webp;base64,'));
  calls.length = 0;
  url = L.pickThumb(fake(true, (q) => (q > 0.45 ? 30000 : 9000)));
  assert.ok(url.startsWith('data:image/webp') && url.length < L.THUMB_MAX);
  assert.deepEqual(calls.map((c) => c[1]), [0.7, 0.7, 0.6, 0.5, 0.4]);
  url = L.pickThumb(fake(false, () => 8000));
  assert.ok(url.startsWith('data:image/jpeg;base64,'));
  assert.equal(L.pickThumb(fake(true, () => 30000)), null);
});

test('thumb goes with the food row: new foods, old rows, server rows, JSON backup but not CSV', () => {
  const f = L.makeFood('t1', { name: 'Apple', base_qty: 1, base_unit: 'medium', calories: 95 });
  assert.equal(f.thumb, null);
  assert.equal(L.makeFood('t2', { name: 'Pear', base_qty: 1, base_unit: 'medium', calories: 100, thumb: WEBP }).thumb, WEBP);
  assert.equal(L.makeFood('t3', { name: 'Fig', base_qty: 1, base_unit: 'x', calories: 1, thumb: 'javascript:1' }).thumb, null);
  const old = Object.assign({}, f); delete old.thumb; // saved before photos existed
  assert.equal(L.toServerRow('foods', old).thumb, null);
  const withPhoto = Object.assign({}, f, { thumb: WEBP });
  assert.equal(L.toServerRow('foods', withPhoto).thumb, WEBP);
  const e = L.makeEntry('e1', withPhoto, 1, 'medium', '2026-12-16', 'lunch');
  assert.ok(!('thumb' in e), 'entries never copy the photo');
  assert.equal(L.exportBackup({ foods: [withPhoto], entries: [e] }).foods[0].thumb, WEBP);
  assert.ok(!L.entriesCSV([e], [withPhoto]).includes('data:image'));
  const r = L.recipeFood(withPhoto, { servings: 2, items: [{ food_id: 't1', qty: 1, unit: 'medium' }] }, { t1: f });
  assert.equal(r.thumb, WEBP, 'recipes keep their photo');
});

/* ---------- snack view ---------- */
test('slotGroups: Separate is the six slots; Combined is Breakfast, Lunch, Dinner, Snacks', () => {
  assert.deepEqual(L.slotGroups('separate').map((g) => g.key), L.SLOTS);
  assert.deepEqual(L.slotGroups(undefined).map((g) => g.key), L.SLOTS, 'missing value is Separate');
  assert.deepEqual(L.slotGroups('nonsense').map((g) => g.key), L.SLOTS, 'unknown value is Separate');
  const c = L.slotGroups('combined');
  assert.deepEqual(c.map((g) => g.label), ['Breakfast', 'Lunch', 'Dinner', 'Snacks']);
  assert.deepEqual(c[3].slots, ['am_snack', 'pm_snack', 'late_snack']);
  assert.equal(c[3].saveAs, 'pm_snack');
});

test('groupForSlot: snack slots show under Snacks in Combined; every group saves a real slot', () => {
  assert.equal(L.groupForSlot('late_snack', 'combined').key, 'snacks');
  assert.equal(L.groupForSlot('late_snack', 'separate').key, 'late_snack');
  assert.equal(L.groupForSlot('snacks', 'separate').key, 'pm_snack');
  assert.equal(L.groupForSlot('lunch', 'combined').key, 'lunch');
  assert.equal(L.groupForSlot('snacks', 'combined').saveAs, 'pm_snack', 'adding to Snacks starts at PM snack');
  for (const v of ['separate', 'combined']) L.slotGroups(v).forEach((g) => assert.ok(L.SLOTS.includes(g.saveAs), g.key));
});

test('dayGroups: snacks in AM, PM, late order, then created_at; totals match', () => {
  const d = '2026-12-16';
  const rows = [
    { id: 'l', log_date: d, slot: 'late_snack', created_at: '2026-12-16T01:00:00Z', calories: 50, deleted_at: null },
    { id: 'p2', log_date: d, slot: 'pm_snack', created_at: '2026-12-16T03:00:00Z', calories: 20, deleted_at: null },
    { id: 'p1', log_date: d, slot: 'pm_snack', created_at: '2026-12-16T02:00:00Z', calories: 30, deleted_at: null },
    { id: 'a', log_date: d, slot: 'am_snack', created_at: '2026-12-16T09:00:00Z', calories: 40, deleted_at: null },
    { id: 'b', log_date: d, slot: 'breakfast', created_at: '2026-12-16T09:00:00Z', calories: 300, deleted_at: null }
  ];
  const c = L.dayGroups(rows, d, 'combined');
  assert.deepEqual(c.map((x) => x.group.key), ['breakfast', 'lunch', 'dinner', 'snacks']);
  assert.deepEqual(c[3].rows.map((e) => e.id), ['a', 'p1', 'p2', 'l']);
  const s = L.dayGroups(rows, d, 'separate');
  assert.equal(s.length, 6);
  const total = (gs) => gs.reduce((t, x) => t + x.rows.reduce((u, e) => u + e.calories, 0), 0);
  assert.equal(total(c), total(s));
});

test('rankFoods and rankCombos count every slot in opts.slots as a match', () => {
  const nut = fd('nut', 'Almonds'), chip = fd('chip', 'Chips');
  const es = [en('1', nut, '2026-12-10', 'late_snack'), en('2', nut, '2026-12-11', 'am_snack'),
    en('3', chip, '2026-12-10', 'lunch'), en('4', chip, '2026-12-11', 'lunch'), en('5', chip, '2026-12-12', 'pm_snack')];
  const opts = { today: '2026-12-17' };
  assert.equal(L.rankFoods([nut, chip], es, Object.assign({ slot: 'pm_snack' }, opts))[0].id, 'chip');
  assert.equal(L.rankFoods([nut, chip], es, Object.assign({ slots: L.SNACK_SLOTS }, opts))[0].id, 'chip', 'a tie at 4 each goes to chips, logged later');
  es.push(en('6', nut, '2026-12-13', 'late_snack'));
  assert.equal(L.rankFoods([nut, chip], es, Object.assign({ slots: L.SNACK_SLOTS }, opts))[0].id, 'nut');
  const combos = [L.makeCombo('cA', 'A', [{ food_id: 'nut', qty: 1, unit: 'piece' }]), L.makeCombo('cB', 'B', [{ food_id: 'chip', qty: 1, unit: 'piece' }])];
  assert.equal(L.rankCombos(combos, es, Object.assign({ slots: L.SNACK_SLOTS }, opts))[0].id, 'cA');
  assert.equal(L.rankCombos(combos, es, Object.assign({ slot: 'lunch' }, opts))[0].id, 'cB');
});

run();
