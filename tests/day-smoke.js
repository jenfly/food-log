/* Day screen + basket smoke test: the real index.html and scripts in jsdom, with fake IndexedDB.
   Run:  NODE_PATH=~/.local/node_modules node tests/day-smoke.js
   Covers stage 3's "done when": a full day of usual foods logged from recents without typing,
   and a past lunch copied, adjusted and logged to another day in one go. All data is invented. */
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const { JSDOM } = require('jsdom');
const { indexedDB, IDBKeyRange } = require('fake-indexeddb');
const { test, run } = require('./run.js');
const ROOT = path.join(__dirname, '..');
const tick = (ms = 15) => new Promise((r) => setTimeout(r, ms));
async function settle() { for (let i = 0; i < 8; i++) await tick(); }

async function boot(seed, opts = {}) {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8').replace(/<script src="[^"]+"><\/script>/g, '');
  const dom = new JSDOM(html, { url: 'http://localhost:8000/', runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window;
  Object.defineProperty(w, 'indexedDB', { value: indexedDB });
  w.IDBKeyRange = IDBKeyRange;
  Object.defineProperty(w, 'crypto', { value: globalThis.crypto });
  w.CSS = { escape: (s) => String(s).replace(/["\\]/g, '\\$&') };
  w.fetch = async () => { throw new TypeError('offline'); };
  const load = (f) => w.eval(fs.readFileSync(path.join(ROOT, f), 'utf8'));
  ['logic.js', 'db.js'].forEach(load);
  w.eval('window.__store = FoodDB.createStore(indexedDB, "smoke-' + Math.random() + '")');
  w.FoodDB.createStore = () => w.__store; // the app uses the seeded store
  await seed(w.Logic, w.__store);
  w.localStorage.clear();
  if (opts.snacks) w.localStorage.setItem('food-log-snack-view', opts.snacks);
  ['sync.js', 'importer.js', 'app.js'].forEach(load);
  await settle();
  const $ = (sel) => w.document.querySelector(sel);
  const $$ = (sel) => [...w.document.querySelectorAll(sel)];
  const click = async (el) => { assert.ok(el, 'element to click'); el.dispatchEvent(new w.MouseEvent('click', { bubbles: true })); await settle(); };
  const input = async (el, v, type = 'input') => { el.value = v; el.dispatchEvent(new w.Event(type, { bubbles: true })); await settle(); };
  const entries = async () => (await w.__store.all('entries')).filter((e) => !e.deleted_at);
  return { w, $, $$, click, input, entries, L: w.Logic };
}

// Invented history: two weeks of the same usual day.
async function usualHistory(L, store) {
  const today = L.localDateISO();
  const F = {
    bran: L.makeFood('f-bran', { name: 'Raisin bran', base_qty: 55, base_unit: 'g', calories: 190, units: [{ unit: 'cup', factor: 55 }] }),
    milk: L.makeFood('f-milk', { name: 'Milk, 1%', base_qty: 1, base_unit: 'cup', calories: 102, nutrients: { protein_g: 8, calcium_mg: 300 } }),
    banana: L.makeFood('f-banana', { name: 'banana', base_qty: 1, base_unit: 'medium', calories: 105, nutrients: { protein_g: 1.3 } }),
    salad: L.makeFood('f-salad', { name: 'Kale salad kit', base_qty: 1, base_unit: 'bag', calories: 480 }),
    falafel: L.makeFood('f-falafel', { name: 'Falafel', base_qty: 3, base_unit: 'pieces', calories: 190 }),
    yogurt: L.makeFood('f-yogurt', { name: 'Greek yogurt', base_qty: 175, base_unit: 'g', calories: 140 }),
    pasta: L.makeFood('f-pasta', { name: 'Pasta with sauce', base_qty: 1, base_unit: 'bowl', calories: 520 }),
    cookie: L.makeFood('f-cookie', { name: 'sugar cookie', base_qty: 1, base_unit: 'large', calories: 220 })
  };
  const day = {
    breakfast: [['bran', 55, 'g'], ['milk', 1, 'cup']], am_snack: [['banana', 1, 'medium']],
    lunch: [['salad', 0.5, 'bag'], ['falafel', 3, 'pieces']], pm_snack: [['yogurt', 175, 'g']],
    dinner: [['pasta', 1, 'bowl']], late_snack: [['cookie', 1, 'large']]
  };
  const es = [];
  for (let d = 1; d <= 14; d++) {
    const date = L.addDays(today, -d);
    Object.keys(day).forEach((slot) => day[slot].forEach(([k, q, u], i) =>
      es.push(L.makeEntry(`h${d}-${slot}-${i}`, F[k], q, u, date, slot, `2026-01-01T00:0${i}:00Z`))));
  }
  await store.putLocal('foods', Object.values(F));
  await store.putLocal('entries', es);
  return { today, F, day };
}

test('a full day of usual foods logs from recents without typing a food name', async () => {
  let ctx;
  const { $, $$, click, entries } = await boot(async (L, store) => { ctx = await usualHistory(L, store); });
  for (const slot of Object.keys(ctx.day)) {
    await click($(`[data-action="add-open"][data-slot="${slot}"]`));
    const want = ctx.day[slot].map(([k]) => ctx.F[k].id);
    const top = $$('#add-list [data-action="add-food"]').slice(0, want.length).map((r) => r.dataset.id);
    assert.deepEqual(top.sort(), [...want].sort(), `${slot}: usual foods are at the top`);
    for (const id of want) await click($(`#add-list [data-id="${id}"]`));
    await click($('#add-foot [data-action="basket-open"]'));
    assert.equal($('#bk-slot').value, slot);
    assert.equal($('#bk-date').value, ctx.today);
    await click($('#bk-log'));
  }
  const todays = (await entries()).filter((e) => e.log_date === ctx.today);
  assert.equal(todays.length, 8);
  assert.ok(todays.every((e) => ctx.day[e.slot].some(([k, q, u]) => ctx.F[k].id === e.food_id && e.qty === q && e.unit === u)), 'last-used amounts');
  assert.equal($('#panel-day .summary b').textContent, '1,707');
  assert.equal($('#basket-count').classList.contains('show'), false);
});

test('a past lunch is copied, adjusted and logged to another day in one go', async () => {
  let ctx;
  const { $, $$, click, input, entries, L } = await boot(async (L, store) => { ctx = await usualHistory(L, store); });
  await click($('[data-action="day-prev"]'));
  await click($('[data-action="day-prev"]'));
  await click($('#panel-day [data-action="meal-copy"][data-slot="lunch"]'));
  assert.equal($('#basket-count').textContent, '2');
  assert.ok($('#bk-list'), 'Copy opens the basket straight away');
  assert.equal($('#bk-date').value, ctx.today, 'copies start on today');
  assert.equal($('#bk-slot').value, 'lunch', 'copies keep their slot');
  await input($$('[data-bk-qty]')[0], '1'); // the whole salad kit instead of half
  assert.equal($('#bk-total').textContent, 'Total670 cal');
  const target = L.addDays(ctx.today, -1);
  await input($('#bk-date'), target, 'change');
  await input($('#bk-slot'), 'dinner', 'change');
  await click($('#bk-log'));
  const logged = (await entries()).filter((e) => e.created_at > '2026-02');
  assert.equal(logged.length, 2);
  assert.ok(logged.every((e) => e.log_date === target && e.slot === 'dinner'));
  assert.equal(logged.find((e) => e.food_id === 'f-salad').calories, 480);
  assert.equal($('#day-picker').value, target, 'opens the day it logged to');
  // Undo removes the whole batch and puts it back in the basket.
  await click($('#toast [data-action="toast-action"]'));
  assert.equal((await entries()).filter((e) => e.created_at > '2026-02').length, 0);
  assert.equal($('#basket-count').textContent, '2');
});

test('delete an entry with undo; delete a meal', async () => {
  let ctx;
  const { $, click, entries, L } = await boot(async (L, store) => { ctx = await usualHistory(L, store); });
  const y = L.addDays(ctx.today, -1);
  await click($('[data-action="day-prev"]'));
  const count = async () => (await entries()).filter((e) => e.log_date === y).length;
  const before = await count();
  await click($('[data-action="entry-delete"]'));
  assert.equal(await count(), before - 1);
  await click($('#toast [data-action="toast-action"]'));
  assert.equal(await count(), before);
  await click($('#panel-day [data-action="meal-delete"][data-slot="lunch"]'));
  assert.equal((await entries()).filter((e) => e.log_date === y && e.slot === 'lunch').length, 0);
});

test('entry detail edits amount, unit, meal and date, and shows partial nutrients', async () => {
  let ctx;
  const app = await boot(async (L, store) => { ctx = await usualHistory(L, store); });
  const { $, click, input, entries } = app;
  await click($('[data-action="day-prev"]'));
  await click($('[data-action="entry-open"][data-id="h1-breakfast-0"]'));
  assert.equal($('#en-unit').tagName, 'SELECT', 'unit picker for a food with alternative units');
  await input($('#en-unit'), 'cup', 'change');
  await input($('#en-qty'), '2');
  assert.match($('#en-nut .big-cal').textContent, /^380 /);
  await input($('#en-slot'), 'am_snack', 'change');
  await input($('#en-date'), ctx.today, 'change');
  await click($('[data-action="entry-save"]'));
  const e = (await entries()).find((x) => x.id === 'h1-breakfast-0');
  assert.deepEqual([e.qty, e.unit, e.calories, e.slot, e.log_date], [2, 'cup', 380, 'am_snack', ctx.today]);
  // Two days ago: bran has no protein value, milk has 8 g -> partial total
  await click($('[data-action="day-prev"]'));
  await click($('[data-action="day-prev"]'));
  await click($('#panel-day [data-action="meal-nutrition"][data-slot="breakfast"]'));
  assert.ok(app.w.document.body.textContent.includes('8 g, 1 of 2 foods'));
});

test('Copy in an entry or meal detail sheet opens the basket in its place', async () => {
  const { $, click, w } = await boot(async (L, store) => { await usualHistory(L, store); });
  await click($('[data-action="day-prev"]'));
  await click($('[data-action="entry-open"][data-id="h1-lunch-0"]'));
  const depth = w.history.length;
  await click($('#sheet-root [data-action="entry-copy"]'));
  assert.ok($('#bk-list'), 'basket open');
  assert.equal($('#bk-slot').value, 'lunch');
  assert.equal(w.history.length, depth, 'no extra history entry');
  await click($('.sheet-backdrop'));
  assert.equal($('#sheet-root').innerHTML, '');
  await click($('#panel-day [data-action="meal-nutrition"][data-slot="dinner"]'));
  await click($('#sheet-root [data-action="meal-copy"]'));
  assert.equal($('#basket-count').textContent, '2', 'dinner added to the lunch copy already there');
  assert.equal($('#bk-slot').value, 'lunch', 'basket keeps the slot it already had');
});

test('basket is kept on the device and clears with undo', async () => {
  let store;
  const { $, click } = await boot(async (L, s) => { store = s; await usualHistory(L, s); });
  await click($('[data-action="add-open"][data-slot="dinner"]'));
  await click($('#add-list [data-action="add-food"]'));
  assert.equal((await store.getMeta('basket')).items.length, 1);
  await click($('#add-foot [data-action="basket-open"]'));
  await click($('[data-action="basket-clear"]'));
  assert.equal((await store.getMeta('basket')).items.length, 0);
  await click($('#toast [data-action="toast-action"]'));
  assert.equal((await store.getMeta('basket')).items.length, 1);
});

test('Trends: averages leave out today, nutrient picker marks partial, week opens a day', async () => {
  let ctx;
  const { $, $$, click, input, w } = await boot(async (L, store) => {
    ctx = await usualHistory(L, store);
    await store.putLocal('entries', [L.makeEntry('today-1', ctx.F.bran, 550, 'g', ctx.today, 'lunch')]); // today: not averaged
  });
  await click($('[data-tab="trends"]'));
  await click($('[data-action="trend-range"][data-range="7"]'));
  assert.equal($('.trend-big b').textContent, '1,707');
  assert.match($('.trend-head').textContent, /7 of 7 days/);
  await click($('[data-action="trend-range"][data-range="all"]'));
  assert.match($('.trend-head').textContent, /14 of 14 days/);
  assert.ok($$('.week').length >= 2, 'weekly rows');
  await input($('#trend-key'), 'protein_g', 'change');
  assert.equal($('.trend-big b').textContent, '9.3 g', 'milk 8 g + banana 1.3 g');
  assert.match($('.trend-head .partial').textContent, /28 of 112 foods/);
  await click($('[data-action="week-open"]'));
  const day = $('#sheet-root [data-action="week-day"]');
  const date = day.dataset.date;
  await click(day);
  assert.equal(w.document.querySelector('.tab.active').dataset.tab, 'day');
  assert.equal($('#day-picker').value, date);
});

const PIZZA_PASTE = fs.readFileSync(path.join(__dirname, 'fixtures/pizza-paste.json'), 'utf8');

test('stage 4: the pasted pizza saves correctly and half a pizza logs as 450 calories', async () => {
  let ctx;
  const { $, click, input, entries, w } = await boot(async (L, store) => { ctx = await usualHistory(L, store); });
  await click($('[data-tab="foods"]'));
  await click($('[data-action="food-new"]')); await click($('[data-action="new-food"]'));
  await input($('#ff-paste'), 'Here it is:\n```json\n' + PIZZA_PASTE + '```');
  assert.equal($('#ff-name').value, 'Spinach, Thin Crust Pizza');
  assert.equal($('#ff-cal').value, '900');
  assert.equal($('#ff-n-sodium_mg').value, '1370');
  assert.equal($('#ff-n-vitamin_d_iu').value, '', 'null stays blank');
  await click($('.screen-foot [type="submit"]'));
  const foods = await w.__store.all('foods');
  const saved = foods.find((f) => f.name === 'Spinach, Thin Crust Pizza');
  assert.ok(saved, 'saved');
  assert.deepEqual([saved.brand, saved.base_qty, saved.base_unit, saved.calories, saved.source], ['Dr.Oetker', 1, 'pizza', 900, 'track_screenshot']);
  assert.deepEqual(saved.nutrients, { fat_g: 42, sat_fat_g: 11, cholesterol_mg: 40, sodium_mg: 1370, carbs_g: 97, fiber_g: 9, sugars_g: 10,
    protein_g: 28, potassium_mg: 1050, calcium_mg: 450, iron_mg: 7, phosphorus_mg: null, vitamin_d_iu: null });
  // Half a pizza for dinner
  await click($('[data-tab="day"]'));
  await click($('[data-action="add-open"][data-slot="dinner"]'));
  await input($('#add-search'), 'pizza');
  await click($(`#add-list [data-id="${saved.id}"]`));
  await click($('#add-foot [data-action="basket-open"]'));
  await input($('[data-bk-qty]'), '0.5');
  await click($('#bk-log'));
  const e = (await entries()).find((x) => x.food_id === saved.id);
  assert.deepEqual([e.qty, e.unit, e.calories, e.nutrients.protein_g, e.log_date], [0.5, 'pizza', 450, 14, ctx.today]);
});

test('a v2 paste shows every unit as a row, saves them, and the unit picker offers them all', async () => {
  const { $, $$, click, input, entries, w } = await boot(async (L, store) => { await usualHistory(L, store); });
  await click($('[data-tab="foods"]'));
  await click($('[data-action="food-new"]')); await click($('[data-action="new-food"]'));
  await input($('#ff-paste'), JSON.stringify({ v: 2, name: 'Lentil soup', brand: 'Invented Co', serving_qty: 150, serving_unit: 'g',
    units: [{ qty: 1, unit: 'serving', equals: 150 }, { qty: 0.75, unit: 'cup', equals: 150 }, { qty: 1, unit: 'box', equals: 300 },
      { qty: 150, unit: 'g', equals: 150 }, { qty: 1, unit: 'CUP', equals: 140 }],
    calories: 160, protein_g: 9, source: 'label_photo', notes: null }));
  assert.equal($('#ff-notice').textContent, '', 'no warning for v: 2');
  assert.deepEqual($$('#ff-units .ff-unit-row').map((r) => [r.querySelector('.u-qty').value, r.querySelector('.u-name').value,
    r.querySelector('.u-bqty').value, r.querySelector('.u-base').textContent]),
    [['1', 'serving', '150', 'g'], ['0.75', 'cup', '150', 'g'], ['1', 'box', '300', 'g']]);
  await click($('.screen-foot [type="submit"]'));
  const soup = (await w.__store.all('foods')).find((f) => f.name === 'Lentil soup');
  assert.deepEqual(soup.units, [{ unit: 'serving', factor: 150, qty: 1, base: 150 }, { unit: 'cup', factor: 200, qty: 0.75, base: 150 },
    { unit: 'box', factor: 300, qty: 1, base: 300 }]);
  await click($('[data-tab="day"]'));
  await click($('[data-action="add-open"][data-slot="lunch"]'));
  await input($('#add-search'), 'lentil');
  await click($(`#add-list [data-id="${soup.id}"]`));
  await click($('#add-foot [data-action="basket-open"]'));
  assert.deepEqual([...$('[data-bk-unit]').options].map((o) => o.value), ['g', 'serving', 'cup', 'box']);
  await input($('[data-bk-unit]'), 'cup', 'change');
  await input($('[data-bk-qty]'), '1');
  await click($('#bk-log'));
  const e = (await entries()).find((x) => x.food_id === soup.id);
  assert.deepEqual([e.qty, e.unit, Math.round(e.calories * 100) / 100, e.nutrients.protein_g], [1, 'cup', 213.33, 12]);
});

test('pasting a food that exists offers to update it; bad JSON keeps the text', async () => {
  const { $, click, input, w } = await boot(async (L, store) => { await usualHistory(L, store); });
  await click($('[data-tab="foods"]'));
  await click($('[data-action="food-new"]')); await click($('[data-action="new-food"]'));
  await input($('#ff-paste'), '{"v": 1, "name": "Falafel",');
  assert.match($('#ff-paste-msg').textContent, /valid JSON/);
  assert.equal($('#ff-name').value, '');
  await input($('#ff-paste'), JSON.stringify({ v: 1, name: 'falafel', brand: null, serving_qty: 3, serving_unit: 'pieces',
    alt_qty: 60, alt_unit: 'g', calories: 200, protein_g: 8, notes: 'Two columns; used as sold' }));
  assert.match($('#ff-notice').textContent, /Two columns/);
  assert.match($('#ff-notice').textContent, /You already have Falafel/);
  assert.equal($('#ff-units .u-name').value, 'g');
  assert.deepEqual([$('#ff-units .u-qty').value, $('#ff-units .u-bqty').value, $('#ff-units .u-base').textContent], ['60', '3', 'pieces'], '60 g = 3 pieces, as pasted');
  await click($('[data-action="ff-update-existing"]'));
  await click($('.screen-foot [type="submit"]'));
  const falafels = (await w.__store.all('foods')).filter((f) => /falafel/i.test(f.name));
  assert.equal(falafels.length, 1, 'updated, not added');
  assert.deepEqual([falafels[0].id, falafels[0].calories, falafels[0].nutrients.protein_g, falafels[0].units], ['f-falafel', 200, 8, [{ unit: 'g', factor: 0.05, qty: 60, base: 3 }]]);
  // A manual food with the same name is stopped once, then added on "Add another"
  await click($('[data-action="food-new"]')); await click($('[data-action="new-food"]'));
  await input($('#ff-name'), 'Banana'); await input($('#ff-qty'), '1'); await input($('#ff-unit'), 'small'); await input($('#ff-cal'), '90');
  await click($('.screen-foot [type="submit"]'));
  assert.ok($('[data-action="ff-add-anyway"]'));
  await click($('[data-action="ff-add-anyway"]'));
  assert.equal((await w.__store.all('foods')).filter((f) => /banana/i.test(f.name)).length, 2);
});

test('Save & add to basket: saves the new food, adds it at its own amount, keeps the basket', async () => {
  const { w, $, $$, click, input, L } = await boot(async (L, store) => { await usualHistory(L, store); });
  const newFood = async (name, qty, unit, cal) => {
    if (!$('[data-action="food-new"]')) await click($('[data-tab="foods"]'));
    await click($('[data-action="food-new"]')); await click($('[data-action="new-food"]'));
    await input($('#ff-name'), name); await input($('#ff-qty'), qty); await input($('#ff-unit'), unit); await input($('#ff-cal'), cal);
  };
  await newFood('Plum', '1', 'medium', '30');
  assert.deepEqual($$('.screen-foot [type="submit"]').map((b) => b.textContent), ['Save', 'Save & add to basket']);
  await click($('.screen-foot [data-then="basket"]'));
  const plum = (await w.__store.all('foods')).find((f) => f.name === 'Plum');
  assert.ok(plum, 'saved');
  assert.ok($('#bk-slot'), 'the basket is showing');
  assert.equal($('#bk-slot').value, L.guessMeal());
  assert.equal($('#bk-date').value, L.localDateISO());
  await input($('#bk-slot'), 'dinner', 'change');
  // A second new food joins the basket, which keeps its items and meal
  await click($('[data-action="sheet-close"]'));
  await newFood('Kiwi', '2', 'whole', '84');
  await click($('.screen-foot [data-then="basket"]'));
  assert.equal($('#bk-slot').value, 'dinner');
  const kiwi = (await w.__store.all('foods')).find((f) => f.name === 'Kiwi');
  const items = (await w.__store.getMeta('basket')).items.map((i) => [i.food_id, i.qty, i.unit]);
  assert.deepEqual(JSON.parse(JSON.stringify(items)), [[plum.id, 1, 'medium'], [kiwi.id, 2, 'whole']]);
  // Plain Save just saves and closes; Edit food has only Save
  await click($('[data-action="sheet-close"]'));
  await newFood('Pear', '1', 'medium', '100');
  await click($('.screen-foot .btn-plain[type="submit"]'));
  assert.ok(!$('#food-form') && !$('#bk-slot'), 'closed');
  assert.equal((await w.__store.getMeta('basket')).items.length, 2, 'basket untouched');
  await click($(`[data-action="food-open"][data-id="${plum.id}"]`));
  assert.deepEqual($$('.screen-foot [type="submit"]').map((b) => b.textContent), ['Save']);
});

test('stage 6: suggestions, saving combos from Add and the basket, the Combos list', async () => {
  const { w, $, $$, click, input } = await boot(async (L, store) => { await usualHistory(L, store); });
  const submit = async (id) => { $('#' + id).dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true })); await settle(); };
  await click($('[data-action="add-open"][data-slot="lunch"]'));
  const sug = $('#add-combos [data-action="add-suggestion"]');
  assert.ok(sug, 'the usual lunch is suggested');
  assert.equal(sug.dataset.key, 'f-falafel,f-salad');
  assert.match(sug.textContent, /Kale salad kit \+ Falafel.*Suggested/);
  assert.ok(!$$('#add-combos [data-action="add-suggestion"]').some((r) => r.dataset.key.includes('banana')), 'only suggestions for this meal');
  await click(sug);
  assert.equal($('#add-count').textContent, '2');
  assert.ok($('#add-combos .added'), 'marked as added');
  await click($('#add-combos [data-action="suggest-save"]'));
  assert.equal($('#cs-name').value, 'Kale salad kit + Falafel');
  $('#cs-name').value = 'Salad lunch';
  assert.match($('#cs-sub').textContent, /2 foods · 430 cal/);
  await input($$('[data-cq]')[0], '1');
  assert.match($('#cs-sub').textContent, /670 cal/, 'amounts are editable before saving');
  assert.equal($$('[data-ck]')[0].textContent, '480');
  await submit('combo-form');
  let combos = (await w.__store.all('combos')).filter((c) => !c.deleted_at);
  assert.deepEqual(combos.map((c) => [c.name, c.items.map((i) => [i.food_id, i.qty, i.unit])]), [['Salad lunch', [['f-salad', 1, 'bag'], ['f-falafel', 3, 'pieces']]]]);
  assert.ok($('#add-search'), 'back on the Add page');
  assert.ok($('#add-combos [data-action="add-combo"]'), 'saved combo listed');
  assert.ok(!$('#add-combos [data-action="add-suggestion"]'), 'no longer suggested');

  // Save the basket as a combo with the same name: it updates, then returns to the basket.
  await click($('#add-foot [data-action="basket-open"]'));
  await click($('[data-action="combo-save-basket"]'));
  $('#cs-name').value = 'salad LUNCH ';
  await submit('combo-form');
  combos = (await w.__store.all('combos')).filter((c) => !c.deleted_at);
  assert.equal(combos.length, 1, 'same name updates the combo');
  assert.ok($('#bk-log'), 'back in the basket');

  // Trends lists it as saved.
  await click($('.screen-head [data-action="sheet-close"]'));
  await click($('[data-tab="trends"]'));
  const tr = $$('.combo-item').map((r) => r.textContent);
  assert.ok(tr.some((t) => /Kale salad kit \+ Falafel/.test(t) && /Saved/.test(t) && /14 meals, mostly lunch/.test(t)), tr.join(' | '));

  // Foods tab: Combos list, rename, add to basket, delete with undo.
  await click($('[data-tab="foods"]'));
  await click($('[data-action="foods-mode"][data-mode="combos"]'));
  assert.equal($('#food-count').textContent, '1 combo');
  await click($('[data-action="combo-open"]'));
  assert.match($('.sheet').textContent, /Salad lunch.*430.*2 foods/s);
  assert.ok($('#combo-dirty').hidden);
  await input($$('[data-cq]')[1], '6');
  assert.equal($('#combo-total').textContent, '620');
  assert.ok(!$('#combo-dirty').hidden, 'Save changes shows after an edit');
  await click($('[data-action="combo-reset"]'));
  assert.equal($('#combo-total').textContent, '430', 'Undo puts the saved amounts back');
  await input($$('[data-cq]')[1], '6');
  await click($('[data-action="combo-save-amounts"]'));
  combos = (await w.__store.all('combos')).filter((c) => !c.deleted_at);
  assert.deepEqual(combos[0].items.map((i) => i.qty), [0.5, 6]);
  assert.ok($('#combo-dirty').hidden);
  await input($$('[data-cq]')[0], '2');
  await click($('[data-action="combo-rename"]'));
  $('#cs-name').value = 'Lunch salad';
  await submit('combo-form');
  assert.match($('.sheet h2').textContent, /Lunch salad/);
  assert.equal($$('[data-cq]')[0].value, '2', 'unsaved edits survive a rename');
  await click($('[data-action="combo-basket"]'));
  assert.deepEqual($$('[data-bk-qty]').map((i) => i.value), ['0.5', '3', '2', '6'], 'adds the amounts shown');
  await click($('.screen-head [data-action="sheet-close"]'));
  await click($('[data-action="combo-open"]'));
  await click($('[data-action="combo-delete"]'));
  assert.match($('#food-list').textContent, /No combos yet/);
  await click($('[data-action="toast-action"]'));
  assert.equal($('#food-count').textContent, '1 combo');
});

test('recipes: build from ingredients, per-serving totals, recalculated when a food changes', async () => {
  const { w, $, $$, click, input } = await boot(async (L, store) => { await usualHistory(L, store); });
  const submit = async (id) => { $('#' + id).dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true })); await settle(); };
  await click($('[data-tab="foods"]'));
  await click($('[data-action="food-new"]'));
  await click($('[data-action="new-recipe"]'));
  await input($('#rf-name'), 'Pasta bake');
  await input($('#rf-servings'), '4');
  await click($('[data-action="rf-add"]'));
  assert.equal($('#add-label').textContent, 'Choose an ingredient');
  assert.equal($('#add-combos').innerHTML, '', 'no combos when picking');
  await click($('#add-list [data-id="f-pasta"]'));
  assert.equal($('#rf-name').value, 'Pasta bake', 'draft kept');
  await click($('[data-action="rf-add"]'));
  await click($('#add-list [data-id="f-milk"]'));
  await input($$('[data-rf-qty]')[0], '2');
  assert.match($('#rf-total').textContent, /286 cal/);
  assert.match($('#rf-whole').textContent, /1,142 cal/);
  const prot = $$('.rf-nut').find((r) => /Protein/.test(r.textContent)).textContent;
  assert.match(prot, /1 of 2 ingredients/);
  assert.match(prot, /2g/);
  assert.match($$('.rf-nut').find((r) => /Calcium/.test(r.textContent)).textContent, /75/);
  await submit('recipe-form');
  let foods = await w.__store.all('foods');
  const r = foods.find((f) => f.name === 'Pasta bake');
  assert.deepEqual([r.base_qty, r.base_unit, r.calories, r.units], [1, 'serving', 285.5, [{ unit: 'whole recipe', factor: 4 }]]);
  assert.deepEqual(r.recipe, { servings: 4, items: [{ food_id: 'f-pasta', qty: 2, unit: 'bowl' }, { food_id: 'f-milk', qty: 1, unit: 'cup' }] });
  assert.match($('#food-list').textContent, /Pasta bake.*Recipe · makes 4 servings/s);

  // Change milk: the recipe follows.
  await click($('[data-action="food-open"][data-id="f-milk"]'));
  await input($('#ff-cal'), '110');
  await submit('food-form');
  assert.match($('#toast').textContent, /updated 1 recipe/);
  foods = await w.__store.all('foods');
  assert.equal(foods.find((f) => f.name === 'Pasta bake').calories, 287.5);

  // Open it again: the recipe page with its ingredients; removing one updates the total.
  await click($('[data-action="food-open"][data-id="' + r.id + '"]'));
  assert.equal($$('[data-rf-qty]').length, 2);
  await click($('[data-action="rf-remove"]'));
  assert.equal($$('[data-rf-qty]').length, 1);
  assert.match($('#rf-total').textContent, /28 cal/);

  // Turn an ordinary food into a recipe: it keeps its id.
  await click($('.screen-head [data-action="sheet-close"]'));
  await click($('[data-action="food-open"][data-id="f-cookie"]'));
  await click($('[data-action="ff-to-recipe"]'));
  assert.equal($('#rf-name').value, 'sugar cookie');
  await submit('recipe-form');
  assert.match($('#toast').textContent, /servings/);
  await input($('#rf-servings'), '12');
  await click($('[data-action="rf-add"]'));
  await click($('#add-list [data-id="f-milk"]'));
  await submit('recipe-form');
  // Past entries use "large" (220 cal); a serving is now 9.17 cal, so it asks what a large one is.
  assert.ok($('#ask-layer'), 'asks about the old unit');
  assert.match($('#ask-title').textContent, /You changed large to serving\. Past entries still use large\./);
  assert.equal($('#ask-x').value, '24');
  await click($('#ask-diff'));
  await click($('[data-action="ask-ok"]'));
  assert.ok(!$('#ask-layer'));
  foods = await w.__store.all('foods');
  const ck = foods.find((f) => f.id === 'f-cookie');
  assert.deepEqual([ck.recipe.servings, ck.base_unit, Math.round(ck.calories * 100) / 100], [12, 'serving', 9.17]);
  assert.deepEqual(ck.units, [{ unit: 'whole recipe', factor: 12 }, { unit: 'large', factor: 24, qty: 1, base: 24 }]);
});

test('food photos: rows show photo or placeholder; add, keep, remove and paste with a photo', async () => {
  const PHOTO = 'data:image/webp;base64,UklGRg==';
  let ctx;
  const { $, $$, click, input, w } = await boot(async (L, store) => {
    ctx = await usualHistory(L, store);
    await store.putLocal('foods', [Object.assign({}, ctx.F.banana, { thumb: PHOTO }),
      Object.assign({}, ctx.F.cookie, { thumb: 'data:image/svg+xml;base64,PHN2Zz4=' })]);
    await store.putLocal('entries', [L.makeEntry('t-ban', ctx.F.banana, 1, 'medium', L.localDateISO(), 'am_snack'),
      L.makeEntry('t-cookie', ctx.F.cookie, 1, 'large', L.localDateISO(), 'late_snack'),
      L.makeEntry('t-milk', ctx.F.milk, 1, 'cup', L.localDateISO(), 'breakfast')]);
  });
  const thumbOf = (root, id) => root.querySelector(`[data-thumb="${id}"]`);
  // Day: every entry row has a 40 px slot; the banana shows its photo, others (and the unsafe one) the bowl
  const day = $('#panel-day');
  assert.equal(day.querySelectorAll('.item').length, day.querySelectorAll('.item .thumb').length);
  assert.equal(thumbOf(day, 'f-banana').querySelector('img').src, PHOTO);
  assert.ok(thumbOf(day, 'f-milk').querySelector('svg') && !thumbOf(day, 'f-milk').querySelector('img'));
  assert.ok(!thumbOf(day, 'f-cookie').querySelector('img'), 'svg data URLs are not shown');
  // Add list and basket
  await click($('[data-action="add-open"][data-slot="am_snack"]'));
  assert.equal(thumbOf($('#add-list'), 'f-banana').querySelector('img').src, PHOTO);
  await click($('#add-list [data-id="f-banana"]')); await click($('#add-list [data-id="f-milk"]'));
  await click($('#add-foot [data-action="basket-open"]'));
  assert.equal(thumbOf($('#bk-list'), 'f-banana').querySelector('img').src, PHOTO);
  assert.ok(!thumbOf($('#bk-list'), 'f-milk').querySelector('img'));
  await click($('[data-action="sheet-close"]'));
  // Foods list and food page
  await click($('[data-tab="foods"]'));
  assert.equal(thumbOf($('#food-list'), 'f-banana').querySelector('img').src, PHOTO);
  await click($('#food-list [data-id="f-banana"]'));
  assert.equal($('#ff-thumb img').src, PHOTO);
  await input($('#ff-cal'), '110');
  await click($('.screen-foot [type="submit"]'));
  const get = async (id) => (await w.__store.all('foods')).find((f) => f.id === id);
  assert.equal((await get('f-banana')).thumb, PHOTO, 'editing other fields keeps the photo');

  // Picking a photo: fake bitmap (portrait) and canvas, since jsdom has neither
  const draws = [];
  w.createImageBitmap = async () => ({ width: 3000, height: 4000, close() {} });
  w.HTMLCanvasElement.prototype.getContext = function () { return { fillRect() {}, drawImage(...a) { draws.push(a); } }; };
  let made = 0;
  w.HTMLCanvasElement.prototype.toDataURL = function (type, q) { made++; return 'data:' + type + ';base64,' + (q > 0.65 ? 'A'.repeat(25000) : 'QUJD' + made); };
  const pick = async () => {
    const fi = $('#photo-file');
    Object.defineProperty(fi, 'files', { value: [new w.Blob(['x'], { type: 'image/jpeg' })], configurable: true });
    fi.dispatchEvent(new w.Event('change', { bubbles: true })); await settle();
  };
  await click($('#food-list [data-id="f-milk"]'));
  assert.match($('#ff-photo-links').textContent, /Add photo/);
  await pick();
  assert.deepEqual(draws[0].slice(1), [0, 500, 3000, 3000, 0, 0, 1500, 1500], 'centre square of a portrait photo');
  const last = draws[draws.length - 1];
  assert.deepEqual(last.slice(5), [0, 0, 96, 96]);
  const newThumb = $('#ff-thumb img').src;
  assert.match(newThumb, /^data:image\/webp;base64,QUJD/);
  assert.match($('#ff-photo-links').textContent, /Replace photo.*Remove/);
  await click($('.screen-foot [type="submit"]'));
  assert.equal((await get('f-milk')).thumb, newThumb);
  assert.ok((await get('f-milk')).thumb.length <= 20000);
  // Remove
  await click($('#food-list [data-id="f-milk"]'));
  await click($('[data-action="photo-remove"]'));
  assert.ok(!$('#ff-thumb img'));
  await click($('.screen-foot [type="submit"]'));
  assert.equal((await get('f-milk')).thumb, null);
  // A pasted new food can get a photo before saving
  await click($('[data-action="food-new"]')); await click($('[data-action="new-food"]'));
  await input($('#ff-paste'), PIZZA_PASTE);
  await pick();
  await click($('.screen-foot [type="submit"]'));
  const pizza = (await w.__store.all('foods')).find((f) => f.name === 'Spinach, Thin Crust Pizza');
  assert.match(pizza.thumb, /^data:image\/webp/);
});

test('thumbnail import: preview, ticks, skipped items, only thumb changes, one undo, re-import', async () => {
  const OLD = 'data:image/jpeg;base64,T0xE', NEW = 'data:image/webp;base64,TkVX', MILK = 'data:image/webp;base64,TUlMSw==', SALAD = 'data:image/png;base64,U0FMQUQ=';
  const { $, $$, click, w } = await boot(async (L, store) => {
    const { F } = await usualHistory(L, store);
    await store.putLocal('foods', [Object.assign({}, F.banana, { thumb: OLD })]);
  });
  const file = JSON.stringify({ v: 1, items: [
    { food_id: 'f-banana', name: 'Banana', thumb: NEW },
    { food_id: 'f-milk', name: 'Milk 1%', brand: 'Invented Dairy', thumb: MILK },
    { food_id: 'f-salad', name: 'Kale salad kit', thumb: SALAD },
    { food_id: 'f-ghost', name: 'Ghost food', brand: 'Nobody', thumb: NEW },
    { food_id: 'f-falafel', name: 'Falafel', thumb: 'data:image/gif;base64,R0lG' }
  ] });
  const pickFile = async (text) => {
    const fi = $('#thumbs-file');
    Object.defineProperty(fi, 'files', { value: [{ name: 'thumbnails.json', text: async () => text }], configurable: true });
    fi.dispatchEvent(new w.Event('change', { bubbles: true })); await settle();
  };
  const get = async (id) => (await w.__store.all('foods')).find((f) => f.id === id);
  // The ⋯ menu has the item; the Foods screen doesn't
  await click($('#menu-btn'));
  assert.ok($('#menu-panel [data-action="thumbs-pick"]'));
  await click($('#menu-btn'));
  await click($('[data-tab="foods"]'));
  assert.ok(!$('#panel-foods [data-action="thumbs-pick"]'));
  await pickFile(file);
  // Preview: names as stored in the app, the new pictures, the banana unticked beside its current photo
  const rows = $$('.ti-row');
  assert.deepEqual(rows.map((r) => r.querySelector('.n').textContent), ['banana', 'Milk, 1%', 'Kale salad kit']);
  assert.deepEqual(rows.map((r) => r.querySelector('input').checked), [false, true, true]);
  assert.equal(rows[1].querySelector('.ti-new img').src, MILK);
  assert.equal(rows[0].querySelector('.ti-cur img').src, OLD);
  assert.match(rows[0].textContent, /Has a photo/);
  assert.match($('.ti-skipped').textContent, /Ghost food · Nobody food not found/);
  assert.match($('.ti-skipped').textContent, /Falafel not a WebP, JPEG or PNG image/);
  assert.equal($('#ti-count').textContent, '2 of 3 ticked');
  // Untick the salad, then import
  const salad = rows[2].querySelector('input'); salad.checked = false;
  salad.dispatchEvent(new w.Event('change', { bubbles: true })); await settle();
  assert.equal($('#ti-go').textContent, 'Import 1 photo');
  const before = await get('f-milk');
  await click($('#ti-go'));
  const milk = await get('f-milk');
  assert.equal(milk.thumb, MILK);
  assert.deepEqual(Object.assign({}, milk, { thumb: null, updated_at: null }), Object.assign({}, before, { thumb: null, updated_at: null }), 'only thumb changes');
  assert.equal((await get('f-banana')).thumb, OLD, 'an unticked photo is never replaced');
  assert.equal((await get('f-salad')).thumb, null);
  assert.ok((await w.__store.pending('foods')).some((o) => o.id === 'f-milk'), 'queued to sync');
  assert.equal($('#food-list [data-thumb="f-milk"] img').src, MILK);
  assert.match($('#toast').textContent, /Added 1 photo/);
  // One undo for the lot
  await click($('#toast [data-action="toast-action"]'));
  assert.equal((await get('f-milk')).thumb, null);
  // The same file again: milk and salad have no photo, so they're ticked; after importing, a third pass changes nothing
  await pickFile(file);
  assert.deepEqual($$('.ti-row input').map((i) => i.checked), [false, true, true]);
  await click($('#ti-go'));
  assert.equal((await get('f-milk')).thumb, MILK);
  assert.equal((await get('f-salad')).thumb, SALAD);
  assert.equal((await get('f-banana')).thumb, OLD);
  await pickFile(file);
  assert.deepEqual($$('.ti-row input').map((i) => i.checked), [false, false, false]);
  assert.match($$('.ti-row')[1].textContent, /Same as its photo now/);
  assert.equal($('#ti-go').disabled, true);
  // A file in another format only shows a message
  await click($('[data-action="sheet-close"]'));
  await pickFile('{"hello": 1}');
  assert.ok(!$('.ti-row'));
  assert.match($('#toast').textContent, /not a thumbnails file/);
});

/* ---------- renaming foods and changing units (misc/data-and-sync.md) ---------- */
async function brocHistory(L, store, food) {
  const today = L.localDateISO(), y = L.addDays(today, -1);
  const broc = L.makeFood('f-broc', { name: 'broccoli', base_qty: 4, base_unit: 'floret', calories: 14, nutrients: { protein_g: 1.2 } });
  const rice = L.makeFood('f-rice', { name: 'Rice', base_qty: 1, base_unit: 'cup', calories: 200 });
  const es = [L.makeEntry('b1', broc, 4, 'floret', y, 'dinner', '2026-01-01T00:00:00Z'), L.makeEntry('b2', rice, 1, 'cup', y, 'dinner', '2026-01-01T00:00:01Z')];
  await store.putLocal('foods', [Object.assign({}, broc, food || {}), rice]);
  await store.putLocal('entries', es);
  return { today, y };
}
function smokeHelpers(t) {
  const submit = async (id) => { t.$('#' + id).dispatchEvent(new t.w.Event('submit', { bubbles: true, cancelable: true })); await settle(); };
  const food = async (id) => (await t.w.__store.all('foods')).find((f) => f.id === id);
  const editFood = async (id, fields) => {
    await t.click(t.$('.tab[data-tab="foods"]'));
    await t.click(t.$(`[data-action="food-open"][data-id="${id}"]`));
    for (const [k, v] of Object.entries(fields)) await t.input(t.$('#ff-' + k), v);
    await submit('food-form');
  };
  const copyDinner = async () => {
    await t.click(t.$('.tab[data-tab="day"]'));
    await t.click(t.$('[data-action="day-prev"]'));
    await t.click(t.$('[data-action="meal-copy"][data-slot="dinner"]'));
  };
  return { submit, food, editFood, copyDinner };
}

test('rename: past days show the new name, entries are not edited, a copy logs with the right calories', async () => {
  const t = await boot(async (L, store) => { await brocHistory(L, store); });
  const h = smokeHelpers(t), before = JSON.stringify(await t.entries());
  await h.editFood('f-broc', { name: 'Broccoli', unit: 'florets' });
  assert.ok(!t.$('#ask-layer'), 'floret to florets is a rename: no question');
  assert.deepEqual((await h.food('f-broc')).units, [{ unit: 'floret', factor: 1, renamed_to: 'florets' }]);
  assert.equal(JSON.stringify(await t.entries()), before, 'no entry changed');
  await t.click(t.$('.tab[data-tab="day"]'));
  await t.click(t.$('[data-action="day-prev"]'));
  const row = t.$('[data-action="entry-open"][data-id="b1"]').textContent;
  assert.match(row, /Broccoli/); assert.match(row, /4 florets/); assert.match(row, /14/);
  await t.click(t.$('[data-action="meal-copy"][data-slot="dinner"]'));
  assert.ok(!t.$('#ask-layer'));
  assert.deepEqual(t.$$('#bk-list .bgrid .u').map((u) => u.textContent), ['florets', 'cup']);
  assert.equal(t.$('#bk-log').disabled, false);
  assert.ok(t.$('#bk-why').hidden);
  await t.click(t.$('#bk-log'));
  const logged = (await t.entries()).filter((e) => e.log_date === t.L.localDateISO());
  assert.deepEqual(logged.map((e) => [e.food_name, e.unit, e.calories]).sort(), [['Broccoli', 'florets', 14], ['Rice', 'cup', 200]]);
});

test('floret to g asks; Cancel goes back to the form unsaved; the answer converts and copies log right', async () => {
  const t = await boot(async (L, store) => { await brocHistory(L, store); });
  const h = smokeHelpers(t);
  await h.editFood('f-broc', { name: 'Broccoli', unit: 'g', qty: '100', cal: '34' });
  assert.ok(t.$('#ask-layer'), 'asks');
  assert.equal(t.$('#ask-title').textContent, 'You changed floret to g. A past entry still uses floret.');
  assert.equal(t.$('#ask-x').value, '10.294');
  await t.click(t.$('[data-action="ask-ok"]'));
  assert.equal(t.$('#ask-err').textContent, 'Choose one', 'Save needs a choice');
  await t.click(t.$('.ask [data-action="ask-cancel"]'));
  assert.ok(!t.$('#ask-layer') && t.$('#food-form'), 'back on the form');
  assert.equal((await h.food('f-broc')).base_unit, 'floret', 'nothing saved');
  await h.submit('food-form');
  await t.input(t.$('#ask-x'), '11');
  assert.ok(t.$('#ask-diff').checked, 'typing a number picks Different unit');
  await t.click(t.$('[data-action="ask-ok"]'));
  const f = await h.food('f-broc');
  assert.deepEqual([f.name, f.base_unit, f.units], ['Broccoli', 'g', [{ unit: 'floret', factor: 11, qty: 1, base: 11 }]]);
  await h.copyDinner();
  assert.ok(!t.$('#ask-layer'));
  assert.deepEqual(t.$$('#bk-list .k').map((k) => k.textContent), ['15', '200'], '4 floret = 44 g = 15 cal');
  assert.equal(t.$('#bk-log').disabled, false);
});

test('a food edited before this fix: the matching unit is repaired at start; entries never change', async () => {
  const t = await boot(async (L, store) => { await brocHistory(L, store, { name: 'Broccoli', base_unit: 'florets' }); });
  const h = smokeHelpers(t);
  assert.deepEqual((await h.food('f-broc')).units, [{ unit: 'floret', factor: 1, renamed_to: 'florets' }]);
  assert.match(t.$('#toast').textContent, /Kept old units working for Broccoli/);
  assert.equal((await t.entries()).find((e) => e.id === 'b1').unit, 'floret');
});

test('a food edited before this fix with a different unit: asked on copy; the basket row says what to fix', async () => {
  const t = await boot(async (L, store) => { await brocHistory(L, store, { name: 'Broccoli', base_unit: 'g', base_qty: 100, calories: 34 }); });
  const h = smokeHelpers(t);
  assert.deepEqual((await h.food('f-broc')).units, [], 'not guessed');
  await h.copyDinner();
  assert.ok(t.$('#ask-layer'), 'asks on copy');
  assert.match(t.$('#ask-title').textContent, /^Broccoli no longer has the unit floret\. A past entry and your basket still use floret\.$/);
  await t.click(t.$('.ask [data-action="ask-cancel"]'));
  assert.match(t.$('#bk-list').textContent, /Choose a unit for Broccoli/);
  assert.equal(t.$('#bk-log').disabled, true);
  assert.equal(t.$('#bk-why').textContent, 'To log: Choose a unit for Broccoli.');
  assert.equal(t.$('[data-bk-unit]').value, 'floret', 'the picker shows the unit the item has');
  await t.click(t.$('#bk-list [data-action="unit-fix"]'));
  await t.input(t.$('#ask-x'), '11');
  await t.click(t.$('[data-action="ask-ok"]'));
  assert.deepEqual((await h.food('f-broc')).units, [{ unit: 'floret', factor: 11, qty: 1, base: 11 }]);
  assert.ok(!/Choose a unit/.test(t.$('#bk-list').textContent));
  assert.equal(t.$('#bk-log').disabled, false);
  assert.equal((await t.entries()).find((e) => e.id === 'b1').calories, 14, 'past calories stay');
});

test('picking a unit on the basket row also fixes it; a deleted food says so and offers Remove', async () => {
  const t = await boot(async (L, store) => {
    await brocHistory(L, store, { name: 'Broccoli', base_unit: 'g', base_qty: 100, calories: 34 });
    const gone = Object.assign(L.makeFood('f-gone', { name: 'Old granola', base_qty: 1, base_unit: 'cup', calories: 400 }), { deleted_at: '2026-12-01T00:00:00Z' });
    await store.putLocal('foods', [gone]);
    await store.setMeta('basket', { date: L.localDateISO(), slot: 'breakfast', items: [{ key: 'k1', food_id: 'f-gone', qty: 1, unit: 'cup' }, { key: 'k2', food_id: 'f-broc', qty: 4, unit: 'floret' }] });
  });
  await t.click(t.$('#basket-btn'));
  assert.match(t.$('#bk-list').textContent, /Old granola was deleted from your foods/);
  assert.equal(t.$('#bk-why').textContent, 'To log: Remove Old granola, which is no longer in your foods (and 1 more item).');
  await t.input(t.$('[data-bk-unit="k2"]'), 'g', 'change');
  assert.ok(!/Choose a unit/.test(t.$('#bk-list').textContent));
  await t.click(t.$('.bk-note [data-action="basket-remove"]'));
  assert.equal(t.$$('#bk-list .bgrid').length, 1);
  assert.equal(t.$('#bk-log').disabled, false);
});

test('an old entry whose unit the food lost can still have its amount edited', async () => {
  const t = await boot(async (L, store) => { await brocHistory(L, store, { name: 'Broccoli', base_unit: 'g', base_qty: 100, calories: 34 }); });
  await t.click(t.$('[data-action="day-prev"]'));
  await t.click(t.$('[data-action="entry-open"][data-id="b1"]'));
  assert.ok(t.$('#ask-layer'), 'asks when the entry is opened');
  await t.click(t.$('.ask [data-action="ask-cancel"]'));
  assert.match(t.$('.unit-note').textContent, /no longer has the unit floret/);
  await t.input(t.$('#en-qty'), '8');
  assert.match(t.$('#en-nut').textContent, /28/);
  await t.click(t.$('[data-action="entry-save"]'));
  const e = (await t.entries()).find((x) => x.id === 'b1');
  assert.deepEqual([e.qty, e.unit, e.calories], [8, 'floret', 28]);
});

/* ---------- other units typed both ways (misc/screens.md) ---------- */
test('other units: 10 g = 1 floret; unedited rows keep their factor; hidden units survive; reopen reads the same', async () => {
  const t = await boot(async (L, store) => {
    await brocHistory(L, store, { units: [{ unit: 'stalk', factor: 0.667 }, { unit: 'piece', factor: 1, renamed_to: 'floret' }] });
  });
  const h = smokeHelpers(t);
  await t.click(t.$('.tab[data-tab="foods"]'));
  await t.click(t.$('[data-action="food-open"][data-id="f-broc"]'));
  const rowVals = () => t.$$('#ff-units .ff-unit-row').map((r) => [r.querySelector('.u-qty').value, r.querySelector('.u-name').value, r.querySelector('.u-bqty').value, r.querySelector('.u-base').textContent]);
  assert.deepEqual(rowVals(), [['1.5', 'stalk', '1', 'floret']], 'an old factor of 0.667 shows as 1.5 = 1, rounded for display only');
  await t.click(t.$('[data-action="ff-add-unit"]'));
  assert.deepEqual(rowVals()[1], ['1', '', '1', 'floret'], 'a new row starts at 1 = 1 with an empty name');
  assert.equal(t.w.document.activeElement, t.$$('#ff-units .u-name')[1], 'the cursor is in the unit name');
  const last = () => t.$$('#ff-units .ff-unit-row')[1];
  await t.input(last().querySelector('.u-name'), 'g');
  await t.input(last().querySelector('.u-qty'), '0');
  await h.submit('food-form');
  assert.match(t.$('#toast').textContent, /Both amounts for g must be above 0/);
  await t.input(last().querySelector('.u-qty'), '10');
  await t.click(t.$('[data-action="ff-add-unit"]')); // left empty: skipped
  await h.submit('food-form');
  const f = await h.food('f-broc');
  assert.deepEqual(f.units, [{ unit: 'stalk', factor: 0.667 }, { unit: 'g', factor: 0.1, qty: 10, base: 1 }, { unit: 'piece', factor: 1, renamed_to: 'floret' }]);
  assert.equal(t.L.scaleFood(f, 20, 'g').calories, t.L.scaleFood(f, 2, 'floret').calories);
  await t.click(t.$('[data-action="food-open"][data-id="f-broc"]'));
  assert.deepEqual(rowVals(), [['1.5', 'stalk', '1', 'floret'], ['10', 'g', '1', 'floret']]);
});

test('unit question uses the same two-amount layout: 20 floret = 1 head', async () => {
  const t = await boot(async (L, store) => { await brocHistory(L, store); });
  const h = smokeHelpers(t);
  await h.editFood('f-broc', { unit: 'head', qty: '1', cal: '70.5' });
  assert.ok(t.$('#ask-layer'));
  assert.deepEqual([t.$('#ask-q').value, t.$('#ask-x').value], ['20', '1'], 'a suggestion below 1 (0.05) shows as 20 old = 1 new');
  await t.input(t.$('#ask-q'), '20');
  assert.ok(t.$('#ask-diff').checked);
  await t.click(t.$('[data-action="ask-ok"]'));
  const f = await h.food('f-broc');
  assert.deepEqual(f.units, [{ unit: 'floret', factor: 0.05, qty: 20, base: 1 }]);
});

/* ---------- pasting a label onto an existing food (misc/paste-format.md) ---------- */
async function pizzaHistory(L, store) {
  const today = L.localDateISO();
  const pz = L.makeFood('f-pz', { name: 'Thin crust pizza', brand: 'Invented Co', base_qty: 1, base_unit: 'pizza', calories: 880,
    nutrients: { protein_g: 30, sodium_mg: 1300, fiber_g: 6 },
    units: [{ unit: 'slice', factor: 0.125 }, { unit: 'half', factor: 0.5 }, { unit: 'slices', factor: 0.125, renamed_to: 'slice' }] });
  await store.putLocal('foods', [pz]);
  await store.putLocal('entries', [L.makeEntry('p1', pz, 0.5, 'pizza', L.addDays(today, -2), 'dinner', '2026-01-01T00:00:00Z'),
    L.makeEntry('p2', pz, 2, 'slice', L.addDays(today, -1), 'lunch', '2026-01-01T00:00:01Z')]);
}
const PIZZA_LABEL = JSON.stringify({ v: 2, name: 'Spinach thin crust pizza', brand: 'Invented Co', serving_qty: 100, serving_unit: 'g',
  units: [{ qty: 1, unit: 'Slice', equals: 55 }, { qty: 1, unit: 'serving', equals: 110 }],
  calories: 210, protein_g: 8, sodium_mg: 310, fiber_g: null, carbs_g: 24, source: 'label_photo', notes: null });

test('Edit food: Paste from label is a link that opens the box; New food shows the box straight away', async () => {
  const t = await boot(pizzaHistory);
  await t.click(t.$('.tab[data-tab="foods"]'));
  await t.click(t.$('[data-action="food-open"][data-id="f-pz"]'));
  assert.ok(t.$('[data-action="ff-open-paste"]'), 'the link');
  assert.ok(!t.$('#ff-paste'), 'no box yet');
  await t.click(t.$('[data-action="ff-open-paste"]'));
  assert.ok(t.$('#ff-paste'), 'the box');
  assert.equal(t.w.document.activeElement, t.$('#ff-paste'), 'focused');
  assert.ok(!t.$('[data-action="ff-open-paste"]'), 'the link is hidden while the box is open');
  // "Use these" takes the label's name and brand
  await t.input(t.$('#ff-paste'), PIZZA_LABEL);
  assert.match(t.$('#ff-notice').textContent, /Label says: Spinach thin crust pizza, Invented Co/);
  await t.click(t.$('[data-action="ff-use-label"]'));
  assert.equal(t.$('#ff-name').value, 'Spinach thin crust pizza');
  assert.ok(!t.$('[data-action="ff-use-label"]'));
  // Reopening starts with the box hidden again
  await t.click(t.$('[data-action="sheet-close"]'));
  await t.click(t.$('[data-action="food-open"][data-id="f-pz"]'));
  assert.ok(t.$('[data-action="ff-open-paste"]') && !t.$('#ff-paste'));
  await t.click(t.$('[data-action="sheet-close"]'));
  await t.click(t.$('[data-action="food-new"]')); await t.click(t.$('[data-action="new-food"]'));
  assert.ok(t.$('#ff-paste'), 'New food: the box straight away');
  assert.ok(!t.$('[data-action="ff-open-paste"]'));
});

test('a label pasted onto an existing food: name kept, nutrients replaced, units kept and added, main unit asked, entries unchanged', async () => {
  const t = await boot(pizzaHistory);
  const h = smokeHelpers(t), before = JSON.stringify(await t.entries());
  await t.click(t.$('.tab[data-tab="foods"]'));
  await t.click(t.$('[data-action="food-open"][data-id="f-pz"]'));
  await t.click(t.$('[data-action="ff-open-paste"]'));
  await t.input(t.$('#ff-paste'), PIZZA_LABEL);
  assert.equal(t.$('#ff-paste-msg').textContent, 'Filled in from the label. Check it, then Save.');
  assert.match(t.$('#ff-notice').textContent, /Days already logged keep their old numbers/);
  assert.match(t.$('#ff-notice').textContent, /Label says: Spinach thin crust pizza, Invented Co/);
  assert.ok(!t.$('[data-action="ff-update-existing"]'), 'no duplicate notice');
  assert.deepEqual([t.$('#ff-name').value, t.$('#ff-brand').value, t.$('#ff-qty').value, t.$('#ff-unit').value, t.$('#ff-cal').value],
    ['Thin crust pizza', 'Invented Co', '100', 'g', '210']);
  assert.deepEqual([nut(t, 'protein_g'), nut(t, 'fiber_g'), nut(t, 'carbs_g')], ['8', '', '24'], 'a null nutrient becomes blank');
  assert.deepEqual(t.$$('#ff-units .ff-unit-row').map((r) => [r.querySelector('.u-qty').value, r.querySelector('.u-name').value,
    r.querySelector('.u-bqty').value, r.querySelector('.u-base').textContent]),
    [['1', 'slice', '55', 'g'], ['2', 'half', '1', 'g'], ['1', 'serving', '110', 'g']], 'slice updated (case ignored), half kept, serving added');
  await h.submit('food-form');
  assert.ok(t.$('#ask-layer'), 'asks about pizza');
  assert.match(t.$('#ask-title').textContent, /pizza to g/);
  await t.input(t.$('#ask-q'), '1'); await t.input(t.$('#ask-x'), '440');
  await t.click(t.$('[data-action="ask-ok"]'));
  assert.ok(!t.$('#ask-layer'));
  const f = await h.food('f-pz');
  assert.deepEqual([f.name, f.brand, f.base_qty, f.base_unit, f.calories, f.source], ['Thin crust pizza', 'Invented Co', 100, 'g', 210, 'label_photo']);
  assert.deepEqual([f.nutrients.protein_g, f.nutrients.sodium_mg, f.nutrients.fiber_g, f.nutrients.carbs_g], [8, 310, null, 24]);
  assert.deepEqual(f.units, [{ unit: 'slice', factor: 55, qty: 1, base: 55 }, { unit: 'half', factor: 220 },
    { unit: 'serving', factor: 110, qty: 1, base: 110 }, { unit: 'pizza', factor: 440, qty: 1, base: 440 },
    { unit: 'slices', factor: 55, renamed_to: 'slice' }], 'the old units survive (half converted), new ones added, hidden kept');
  assert.equal(JSON.stringify(await t.entries()), before, 'past entries unchanged');
});

/* ---------- Rescale and the amount question (misc/screens.md) ---------- */
async function yogurtHistory(L, store) {
  const today = L.localDateISO();
  const yog = L.makeFood('f-yog', { name: 'Greek yogurt', base_qty: 255, base_unit: 'g', calories: 160.65,
    nutrients: { protein_g: 10.2, carbs_g: 12.75, fat_g: 4.97 }, units: [{ unit: 'cup', factor: 255 }] });
  const es = [];
  [5, 6, 7].forEach((d, i) => es.push(L.makeEntry('y' + i, yog, 175, 'g', L.addDays(today, -d), 'breakfast', '2026-01-01T00:00:0' + i + 'Z')));
  es.push(L.makeEntry('y8', yog, 300, 'g', L.addDays(today, -2), 'breakfast', '2026-01-01T00:00:08Z'));
  es.push(L.makeEntry('y9', yog, 255, 'g', L.addDays(today, -1), 'breakfast', '2026-01-01T00:00:09Z'));
  await store.putLocal('foods', [yog]);
  await store.putLocal('entries', es);
}
const nut = (t, k) => t.$('#ff-n-' + k).value;

test('rescale yogurt 255 g to 175 g: starts at the usual amount, previews, applies to the form, saves on Save only', async () => {
  const t = await boot(yogurtHistory);
  const h = smokeHelpers(t), before = JSON.stringify(await t.entries()), orig = await h.food('f-yog');
  await t.click(t.$('.tab[data-tab="foods"]'));
  await t.click(t.$('[data-action="food-open"][data-id="f-yog"]'));
  assert.ok(t.$('#rs-box').hidden);
  await t.click(t.$('#rs-link'));
  assert.ok(!t.$('#rs-box').hidden && t.$('#rs-link').hidden, 'the box opens in the page and the link hides');
  assert.equal(t.$('#rs-qty').value, '175', 'most often logged, not the latest (255) or largest (300)');
  assert.equal(t.$('#rs-unit').tagName, 'SELECT', 'a dropdown: the food has other units');
  assert.equal(t.$('#rs-unit').value, 'g');
  assert.equal(t.$('#rs-preview').textContent, '255 g · 161 cal → 175 g · 110 cal');
  await t.input(t.$('#rs-qty'), '0');
  assert.equal(t.$('#rs-preview').textContent, 'Enter an amount above 0');
  assert.equal(t.$('#rs-apply').disabled, true);
  await t.input(t.$('#rs-qty'), '');
  assert.equal(t.$('#rs-apply').disabled, true);
  await t.input(t.$('#rs-qty'), '175');
  await t.click(t.$('#rs-apply'));
  assert.ok(t.$('#rs-box').hidden && !t.$('#rs-link').hidden);
  assert.deepEqual([t.$('#ff-qty').value, t.$('#ff-unit').value, t.$('#ff-cal').value, nut(t, 'protein_g'), nut(t, 'carbs_g'), nut(t, 'fat_g'), nut(t, 'fiber_g')],
    ['175', 'g', '110.25', '7', '8.75', '3.41', ''], 'shown to 2 decimals; blanks stay blank');
  assert.deepEqual(await h.food('f-yog'), orig, 'nothing saved yet');
  // There and back in the same visit returns the original values exactly.
  await t.click(t.$('#rs-link'));
  await t.input(t.$('#rs-qty'), '255');
  assert.equal(t.$('#rs-preview').textContent, '175 g · 110 cal → 255 g · 161 cal');
  await t.click(t.$('#rs-apply'));
  await h.submit('food-form');
  assert.ok(!t.$('#ask-layer'), 'no amount question after Rescale');
  const back = await h.food('f-yog');
  assert.deepEqual([back.base_qty, back.calories, back.nutrients, back.units], [orig.base_qty, orig.calories, orig.nutrients, orig.units]);
  // Now save at 175 g.
  await t.click(t.$('[data-action="food-open"][data-id="f-yog"]'));
  await t.click(t.$('#rs-link'));
  await t.click(t.$('#rs-apply'));
  await h.submit('food-form');
  const f = await h.food('f-yog');
  assert.deepEqual([f.base_qty, f.base_unit, f.calories, f.nutrients.protein_g, f.nutrients.carbs_g, f.nutrients.fiber_g], [175, 'g', 110.25, 7, 8.75, null]);
  assert.ok(Math.abs(f.nutrients.fat_g - 4.97 * 175 / 255) < 1e-9, 'full precision saved, not 3.41');
  assert.match(t.$('[data-action="food-open"][data-id="f-yog"]').textContent, /175 g/, 'the Foods list shows the new serving size');
  assert.equal(JSON.stringify(await t.entries()), before, 'no entry changed');
  // A later visit: back to 255 g is within float noise of the original.
  await t.click(t.$('[data-action="food-open"][data-id="f-yog"]'));
  await t.click(t.$('#rs-link'));
  await t.input(t.$('#rs-qty'), '255');
  await t.click(t.$('#rs-apply'));
  await h.submit('food-form');
  const g = await h.food('f-yog');
  assert.deepEqual([g.base_qty, g.calories, g.nutrients.protein_g, g.nutrients.carbs_g, g.nutrients.fat_g], [255, 160.65, 10.2, 12.75, 4.97]);
  // The basket still starts with the last amount logged.
  await t.click(t.$('.tab[data-tab="day"]'));
  await t.click(t.$('[data-action="add-open"][data-slot="breakfast"]'));
  await t.click(t.$('#add-list [data-id="f-yog"]'));
  await t.click(t.$('[data-action="basket-open"]'));
  assert.equal(t.$('[data-bk-qty]').value, '255');
});

test('rescale: Cancel and closing without saving change nothing; unedited fields keep full precision', async () => {
  const t = await boot(async (L, store) => {
    await yogurtHistory(L, store);
    await store.putLocal('foods', [L.makeFood('f-pb', { name: 'Peanut butter', base_qty: 2, base_unit: 'tbsp', calories: 190, nutrients: { protein_g: 7.333333 } })]);
  });
  const h = smokeHelpers(t), orig = await h.food('f-yog');
  await t.click(t.$('.tab[data-tab="foods"]'));
  await t.click(t.$('[data-action="food-open"][data-id="f-yog"]'));
  await t.click(t.$('#rs-link'));
  await t.input(t.$('#rs-qty'), '100');
  await t.click(t.$('[data-action="rs-cancel"]'));
  assert.ok(t.$('#rs-box').hidden);
  assert.deepEqual([t.$('#ff-qty').value, t.$('#ff-cal').value], ['255', '160.65']);
  await t.click(t.$('#rs-link'));
  await t.click(t.$('#rs-apply'));
  await t.click(t.$('.screen-head [data-action="sheet-close"]'));
  assert.deepEqual(await h.food('f-yog'), orig);
  // One unit only: plain text; a rounded field saved unedited keeps its stored value.
  await t.click(t.$('[data-action="food-open"][data-id="f-pb"]'));
  assert.equal(nut(t, 'protein_g'), '7.33');
  await t.click(t.$('#rs-link'));
  assert.ok(!t.$('#rs-unit') && t.$('#rs-unit-text').textContent === 'tbsp');
  await t.click(t.$('[data-action="rs-cancel"]'));
  await t.input(t.$('#ff-name'), 'Peanut butter, crunchy');
  await h.submit('food-form');
  assert.equal((await h.food('f-pb')).nutrients.protein_g, 7.333333);
  // Not for new foods or recipes
  await t.click(t.$('[data-action="food-new"]')); await t.click(t.$('[data-action="new-food"]'));
  assert.ok(!t.$('#rs-link'));
});

test('rescale broccoli from 4 floret to 100 g (10 g = 1 floret): the old main unit is kept, no unit question, calories stay right', async () => {
  const t = await boot(async (L, store) => {
    await brocHistory(L, store, { nutrients: L.cleanNutrients({ protein_g: 0.96 }), units: [{ unit: 'g', factor: 0.1, qty: 10, base: 1 }, { unit: 'piece', factor: 1, renamed_to: 'floret' }] });
    const today = L.localDateISO();
    const stir = Object.assign(L.makeFood('f-stir', { name: 'Stir fry', base_qty: 1, base_unit: 'serving', calories: 0 }), { recipe: { servings: 2, items: [{ food_id: 'f-broc', qty: 8, unit: 'floret' }, { food_id: 'f-broc', qty: 40, unit: 'piece' }, { food_id: 'f-rice', qty: 1, unit: 'cup' }] } });
    const foods = await store.all('foods');
    await store.putLocal('foods', [L.recipeFood(stir, stir.recipe, Object.fromEntries(foods.map((f) => [f.id, f])))]);
    await store.putLocal('combos', [L.makeCombo('c1', 'Broccoli and rice', [{ food_id: 'f-broc', qty: 6, unit: 'floret' }, { food_id: 'f-rice', qty: 1, unit: 'cup' }])]);
    await store.setMeta('basket', { date: today, slot: 'dinner', items: [{ key: 'k1', food_id: 'f-broc', qty: 30, unit: 'g' }] });
  });
  const h = smokeHelpers(t), L = t.L, before = JSON.stringify(await t.entries());
  const stirBefore = await h.food('f-stir');
  const combo = (await t.w.__store.all('combos'))[0], comboBefore = JSON.stringify(combo);
  const cal = (f) => [[4, 'floret'], [30, 'g'], [6, 'floret'], [2, 'piece']].map(([q, u]) => L.scaleFood(f, q, u).calories);
  const calBefore = cal(await h.food('f-broc'));
  await t.click(t.$('.tab[data-tab="foods"]'));
  await t.click(t.$('[data-action="food-open"][data-id="f-broc"]'));
  await t.click(t.$('#rs-link'));
  assert.deepEqual([t.$('#rs-qty').value, t.$('#rs-unit').value], ['4', 'floret']);
  await t.input(t.$('#rs-unit'), 'g', 'change');
  await t.input(t.$('#rs-qty'), '100');
  assert.equal(t.$('#rs-preview').textContent, '4 floret · 14 cal → 100 g · 35 cal');
  await t.click(t.$('#rs-apply'));
  assert.deepEqual([t.$('#ff-qty').value, t.$('#ff-unit').value, t.$('#ff-cal').value, nut(t, 'protein_g')], ['100', 'g', '35', '2.4']);
  const rows = t.$$('#ff-units .ff-unit-row').map((r) => [r.querySelector('.u-qty').value, r.querySelector('.u-name').value, r.querySelector('.u-bqty').value, r.querySelector('.u-base').textContent]);
  assert.deepEqual(rows, [['1', 'floret', '10', 'g']]);
  await h.submit('food-form');
  assert.ok(!t.$('#ask-layer'), 'the conversion is exact: no unit question');
  const f = await h.food('f-broc');
  assert.deepEqual([f.base_qty, f.base_unit, f.calories, f.nutrients.protein_g], [100, 'g', 35, 2.4]);
  assert.deepEqual(f.units, [{ unit: 'floret', factor: 10, qty: 1, base: 10 }, { unit: 'piece', factor: 10, renamed_to: 'floret' }]);
  assert.deepEqual(cal(f), calBefore, 'the same calories in every unit');
  assert.equal(JSON.stringify(await t.entries()), before, 'entries unchanged');
  assert.equal(JSON.stringify((await t.w.__store.all('combos'))[0]), comboBefore, 'combo unchanged');
  const stir = await h.food('f-stir');
  assert.deepEqual([stir.calories, stir.nutrients], [stirBefore.calories, stirBefore.nutrients], 'recipe totals unchanged');
  await t.click(t.$('#basket-btn'));
  assert.deepEqual(t.$$('#bk-list .k').map((k) => k.textContent), ['11'], 'the basket item (30 g) still 10.5 cal');
});

test('amount typed over with no nutrient edits asks; Adjust scales nutrients (and calories if not edited)', async () => {
  const t = await boot(async (L, store) => { await brocHistory(L, store, { nutrients: L.cleanNutrients({ protein_g: 0.96, fiber_g: 0 }) }); });
  const h = smokeHelpers(t);
  await h.editFood('f-broc', { qty: '10' });
  assert.ok(t.$('#ask-layer'));
  assert.equal(t.$('#ask-title').textContent, 'You changed the amount from 4 to 10 floret. Adjust the nutrients to match?');
  await t.click(t.$('[data-action="mm-adjust"]'));
  let f = await h.food('f-broc');
  assert.deepEqual([f.base_qty, f.calories, f.nutrients.protein_g, f.nutrients.fiber_g, f.nutrients.fat_g], [10, 35, 2.4, 0, null]);
  // Amount and calories changed: still asks; Adjust leaves the typed calories.
  await h.editFood('f-broc', { qty: '5', cal: '20' });
  assert.equal(t.$('#ask-title').textContent, 'You changed the amount from 10 to 5 floret. Adjust the nutrients to match?');
  await t.click(t.$('[data-action="mm-adjust"]'));
  f = await h.food('f-broc');
  assert.deepEqual([f.base_qty, f.calories, f.nutrients.protein_g], [5, 20, 1.2]);
  // Keep as typed
  await h.editFood('f-broc', { qty: '6' });
  await t.click(t.$('[data-action="mm-keep"]'));
  f = await h.food('f-broc');
  assert.deepEqual([f.base_qty, f.calories, f.nutrients.protein_g], [6, 20, 1.2]);
  // Tapping outside goes back to the form, unsaved
  await h.editFood('f-broc', { qty: '7' });
  await t.click(t.$('#ask-layer'));
  assert.ok(!t.$('#ask-layer') && t.$('#food-form'));
  assert.equal((await h.food('f-broc')).base_qty, 6);
  await t.click(t.$('.screen-head [data-action="sheet-close"]'));
  // No question when a nutrient was edited too, or when the unit changed (the unit check applies)
  await h.editFood('f-broc', { qty: '8', 'n-protein_g': '1.5' });
  assert.ok(!t.$('#ask-layer'));
  assert.deepEqual([(await h.food('f-broc')).base_qty, (await h.food('f-broc')).nutrients.protein_g], [8, 1.5]);
  await h.editFood('f-broc', { qty: '9', unit: 'florets' });
  assert.ok(!t.$('#ask-layer') || !/Adjust the nutrients/.test(t.$('#ask-title').textContent));
});

test('no amount question when every nutrient is blank or 0', async () => {
  const t = await boot(async (L, store) => { await brocHistory(L, store, { nutrients: L.cleanNutrients({ fiber_g: 0 }) }); });
  const h = smokeHelpers(t);
  await h.editFood('f-broc', { qty: '10' });
  assert.ok(!t.$('#ask-layer'));
  assert.equal((await h.food('f-broc')).base_qty, 10);
});

/* ---------- snack view (Separate / Combined) ---------- */
const bandKeys = ($$) => $$('#panel-day .band-add').map((b) => b.dataset.slot);
const outboxSize = async (w) => (await w.__store.all('outbox')).length;

test('Snacks view: Separate by default; the menu switches views without touching entries', async () => {
  const { w, $, $$, click, entries, L } = await boot(async (L, store) => { await usualHistory(L, store); });
  assert.deepEqual(bandKeys($$), [...L.SLOTS], 'no saved choice: six meals as before');
  await click($('[data-action="day-prev"]'));
  const total = $('#panel-day .summary b').textContent;
  const before = JSON.stringify(await entries()), queued = await outboxSize(w);
  await click($('#menu-btn'));
  assert.equal($('[data-action="snack-view"].on').dataset.view, 'separate');
  await click($('[data-action="snack-view"][data-view="combined"]'));
  assert.deepEqual(bandKeys($$), ['breakfast', 'lunch', 'dinner', 'snacks']);
  assert.deepEqual($$('#panel-day .band-name').map((b) => b.textContent), ['Breakfast', 'Lunch', 'Dinner', 'Snacks']);
  assert.ok($('#menu-panel').classList.contains('open'), 'menu stays open');
  assert.equal($('[data-action="snack-view"].on').dataset.view, 'combined');
  assert.equal(w.localStorage.getItem('food-log-snack-view'), 'combined');
  assert.equal($('#panel-day .summary b').textContent, total, 'same day total');
  await click($('[data-action="snack-view"][data-view="separate"]'));
  assert.deepEqual(bandKeys($$), [...L.SLOTS]);
  assert.equal(JSON.stringify(await entries()), before, 'switching changes no entries');
  assert.equal(await outboxSize(w), queued, 'and queues nothing to sync');
});

test('Combined (remembered): snacks show AM, PM, late in one section; empty day has one Snacks row', async () => {
  const { $, $$, click } = await boot(async (L, store) => { await usualHistory(L, store); }, { snacks: 'combined' });
  assert.deepEqual(bandKeys($$), ['breakfast', 'lunch', 'dinner', 'snacks'], 'choice read before the first draw');
  assert.equal($$('#panel-day .empty-meal').length, 4, 'today has nothing: one empty row per meal');
  await click($('[data-action="day-prev"]'));
  const ids = $$('#panel-day [data-action="entry-open"]').map((r) => r.dataset.id);
  assert.deepEqual(ids.slice(-3), ['h1-am_snack-0', 'h1-pm_snack-0', 'h1-late_snack-0']);
  assert.equal($('#panel-day [data-action="meal-nutrition"][data-slot="snacks"]').textContent, String(105 + 140 + 220));
  assert.equal($('#panel-day .summary b').textContent, '1,707');
  await click($('#panel-day [data-action="meal-nutrition"][data-slot="snacks"]'));
  assert.equal($('#sheet-root h2').textContent, 'Snacks');
  assert.match($('#sheet-root').textContent, /3 foods/);
});

test('Combined: Snacks starts the basket at PM snack; AM or late snack can still be picked', async () => {
  let ctx;
  const { $, $$, click, input, entries, L } = await boot(async (L, store) => { ctx = await usualHistory(L, store); }, { snacks: 'combined' });
  await click($('[data-action="add-open"][data-slot="snacks"]'));
  assert.match($('#add-label').textContent, /^Snacks · /);
  const top = $$('#add-list [data-action="add-food"]').slice(0, 3).map((r) => r.dataset.id).sort();
  assert.deepEqual(top, ['f-banana', 'f-cookie', 'f-yogurt'], 'all three snack slots rank as snacks');
  await click($('#add-list [data-id="f-banana"]'));
  await click($('#add-foot [data-action="basket-open"]'));
  assert.equal($('#bk-slot').value, 'pm_snack', 'defaults to PM snack');
  assert.equal($('#bk-slot-label').textContent, 'PM snack');
  assert.deepEqual($$('#bk-slot option').map((o) => o.value), [...L.SLOTS], 'all six slots to choose from');
  await input($('#bk-slot'), 'am_snack', 'change');
  await click($('#bk-log'));
  assert.match($('#toast').textContent, /Logged 1 food to AM snack/);
  // Later: a snack left at the default
  await click($('[data-action="add-open"][data-slot="snacks"]'));
  await click($('#add-list [data-id="f-cookie"]'));
  await click($('#add-foot [data-action="basket-open"]'));
  await click($('#bk-log'));
  const mine = (await entries()).filter((e) => e.log_date === ctx.today);
  assert.deepEqual(mine.map((e) => e.food_id + ':' + e.slot).sort(), ['f-banana:am_snack', 'f-cookie:pm_snack']);
  // Both show under Snacks, AM first
  assert.deepEqual(bandKeys($$), ['breakfast', 'lunch', 'dinner', 'snacks']);
  assert.equal($('#panel-day [data-action="meal-nutrition"][data-slot="snacks"]').textContent, String(105 + 220));
  assert.deepEqual($$('#panel-day [data-action="entry-open"]').map((r) => mine.find((e) => e.id === r.dataset.id).food_id), ['f-banana', 'f-cookie']);
  // A late-snack basket logs as late snack
  await click($('[data-action="add-open"][data-slot="snacks"]'));
  await click($('#add-list [data-id="f-yogurt"]'));
  await click($('#add-foot [data-action="basket-open"]'));
  await input($('#bk-slot'), 'late_snack', 'change');
  await click($('#bk-log'));
  assert.equal((await entries()).find((e) => e.log_date === ctx.today && e.food_id === 'f-yogurt').slot, 'late_snack');
  assert.ok((await entries()).every((e) => L.SLOTS.includes(e.slot)), 'never saved as "snacks"');
});

test('Combined: the entry editor shows the real slot; editing keeps it, moving changes it', async () => {
  const { $, click, input, entries } = await boot(async (L, store) => { await usualHistory(L, store); }, { snacks: 'combined' });
  await click($('[data-action="day-prev"]'));
  for (const id of ['h1-am_snack-0', 'h1-late_snack-0']) {
    const slot = id.split('-')[1];
    await click($(`[data-action="entry-open"][data-id="${id}"]`));
    assert.equal($('#en-slot').value, slot);
    await input($('#en-qty'), '2');
    await click($('[data-action="entry-save"]'));
    const e = (await entries()).find((x) => x.id === id);
    assert.deepEqual([e.qty, e.slot], [2, slot]);
  }
  await click($('[data-action="entry-open"][data-id="h1-lunch-1"]'));
  await input($('#en-slot'), 'pm_snack', 'change');
  await click($('[data-action="entry-save"]'));
  assert.equal((await entries()).find((x) => x.id === 'h1-lunch-1').slot, 'pm_snack');
});

test('Combined: deleting Snacks undoes to the original slots; copying keeps the order shown', async () => {
  let ctx;
  const { $, $$, click, entries, L } = await boot(async (L, store) => { ctx = await usualHistory(L, store); }, { snacks: 'combined' });
  const y = L.addDays(ctx.today, -1);
  await click($('[data-action="day-prev"]'));
  await click($('#panel-day [data-action="meal-copy"][data-slot="snacks"]'));
  assert.equal($('#bk-slot').value, 'am_snack', 'the copy keeps its first snack slot');
  assert.deepEqual($$('#bk-list .n').map((n) => n.textContent), ['banana', 'Greek yogurt', 'sugar cookie']);
  await click($('.screen-head [data-action="sheet-close"]'));
  const snacks = async () => (await entries()).filter((e) => e.log_date === y && L.SNACK_SLOTS.includes(e.slot));
  await click($('#panel-day [data-action="meal-delete"][data-slot="snacks"]'));
  assert.equal((await snacks()).length, 0);
  assert.match($('#toast').textContent, /Deleted snacks/);
  await click($('#toast [data-action="toast-action"]'));
  assert.deepEqual((await snacks()).map((e) => e.id + ':' + e.slot).sort(),
    ['h1-am_snack-0:am_snack', 'h1-late_snack-0:late_snack', 'h1-pm_snack-0:pm_snack']);
});

run().then(() => process.exit(process.exitCode || 0)); // the app keeps a sync timer running
