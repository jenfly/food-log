/* db.js + sync.js against fake IndexedDB and a fake Supabase.
   Needs fake-indexeddb:  npm install --prefix ~/.local fake-indexeddb
   Run:  NODE_PATH=~/.local/node_modules node tests/sync-test.js */
const assert = require('node:assert/strict');
const { indexedDB } = require('fake-indexeddb');
const L = require('../logic.js');
const { createStore } = require('../db.js');
const { createSync, SESSION_KEY } = require('../sync.js');
const { createFakeSupabase } = require('./fake-supabase.js');
const { test, run } = require('./run.js');

let dbn = 0;
function memStorage(init = {}) {
  const m = new Map(Object.entries(init));
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
}
function device(server, userId = 'u1') {
  const session = { access_token: 'tok-' + userId, refresh_token: 'r', expires_at: Date.now() + 3600e3, user: { id: userId, email: userId + '@example.com' } };
  const win = {
    localStorage: memStorage({ [SESSION_KEY]: JSON.stringify(session) }),
    location: { search: '', pathname: '/food-log/', hash: '', origin: 'http://localhost:8000' },
    history: { replaceState() {} },
    navigator: { onLine: true },
    fetch: (url, init) => server.fetch(url, init),
    crypto: globalThis.crypto, btoa: globalThis.btoa
  };
  const store = createStore(indexedDB, 'test-' + (++dbn));
  const sync = createSync(win, store, L);
  
  return { win, store, sync, async signIn(uid) {
    win.localStorage.setItem(SESSION_KEY, JSON.stringify(Object.assign({}, session, { access_token: 'tok-' + uid, user: { id: uid } })));
  } };
}
const food = (id, name, cal = 100) => L.makeFood(id, { name, base_qty: 1, base_unit: 'piece', calories: cal });
const byId = async (store, table) => Object.fromEntries((await store.all(table)).map((r) => [r.id, r]));

test('a food added on one device appears on the other', async () => {
  const s = createFakeSupabase(), a = device(s), b = device(s);
  await a.store.putLocal('foods', [food('f1', 'banana', 105)]);
  await a.sync.syncNow();
  assert.equal(a.sync.status().pending, 0);
  assert.equal(s.tables.foods.get('f1').user_id, 'u1');
  await b.sync.syncNow();
  const got = await byId(b.store, 'foods');
  assert.equal(got.f1.name, 'banana');
  assert.ok(got.f1.updated_at.endsWith('+00:00'), 'server timestamp came back');
});

test('a food added offline stays queued and syncs later', async () => {
  const s = createFakeSupabase(), a = device(s), b = device(s);
  s.setOffline(true); a.win.navigator.onLine = false;
  await a.store.putLocal('foods', [food('f2', 'yogurt')]);
  await a.sync.syncNow();
  assert.equal(a.sync.status().phase, 'offline');
  assert.equal(a.sync.status().pending, 1);
  s.setOffline(false); a.win.navigator.onLine = true;
  await a.sync.syncNow();
  assert.equal(a.sync.status().phase, 'idle');
  assert.equal(a.sync.status().pending, 0);
  await b.sync.syncNow();
  assert.ok((await byId(b.store, 'foods')).f2);
});

test('foods are pushed before entries, whatever order they were written in', async () => {
  const s = createFakeSupabase(), a = device(s);
  const f = food('f3', 'toast', 80);
  await a.store.putLocal('entries', [L.makeEntry('e1', f, 2, 'piece', '2026-12-16', 'breakfast')]);
  await a.store.putLocal('foods', [f]);
  await a.sync.syncNow();
  assert.equal(a.sync.status().error, null);
  assert.equal(s.tables.entries.get('e1').calories, 160);
});

test('1,004 entries push in batches and pull in pages, none skipped or repeated', async () => {
  const s = createFakeSupabase(), a = device(s), b = device(s);
  const f = food('f4', 'apple', 95);
  const entries = [];
  for (let i = 0; i < 1004; i++) entries.push(L.makeEntry('e' + String(i).padStart(4, '0'), f, 1, 'piece', '2026-12-01', 'pm_snack'));
  await a.store.putLocal('foods', [f]);
  await a.store.putLocal('entries', entries);
  await a.sync.syncNow();
  assert.equal(s.tables.entries.size, 1004);
  assert.equal(s.log.filter((l) => l.method === 'POST' && l.table === 'entries').length, 3, '500 + 500 + 4');
  s.log.length = 0;
  await b.sync.syncNow();
  assert.equal((await b.store.all('entries')).length, 1004);
  const gets = s.log.filter((l) => l.method === 'GET' && l.table === 'entries');
  assert.equal(gets.length, 2, 'one full page of 1,000 then a short one');
});

test('later pulls only ask for rows since the last pull minus five minutes', async () => {
  const s = createFakeSupabase(), a = device(s);
  await a.store.putLocal('foods', [food('f5', 'egg')]);
  await a.sync.syncNow();
  const mark = await a.store.getMeta('pull:foods');
  s.log.length = 0;
  await a.sync.syncNow();
  const q = decodeURIComponent(s.log.find((l) => l.method === 'GET' && l.table === 'foods').query);
  assert.ok(q.includes('updated_at=gte.' + L.pullSince(mark)), q);
});

test('when two devices edit the same row, the last to sync wins', async () => {
  const s = createFakeSupabase(), a = device(s), b = device(s);
  await a.store.putLocal('foods', [food('f6', 'oats')]);
  await a.sync.syncNow(); await b.sync.syncNow();
  const fa = (await byId(a.store, 'foods')).f6, fb = (await byId(b.store, 'foods')).f6;
  await a.store.putLocal('foods', [Object.assign({}, fa, { calories: 150 })]);
  await b.store.putLocal('foods', [Object.assign({}, fb, { calories: 160 })]);
  await a.sync.syncNow();
  await b.sync.syncNow();   // b's pull skips nothing it still owes; its push lands last
  await a.sync.syncNow();
  assert.equal(s.tables.foods.get('f6').calories, 160);
  assert.equal((await byId(a.store, 'foods')).f6.calories, 160);
  assert.equal((await byId(b.store, 'foods')).f6.calories, 160);
});

test('a pulled row never overwrites a local edit that has not been pushed yet', async () => {
  const s = createFakeSupabase(), a = device(s);
  await a.store.putLocal('foods', [food('f7', 'rice')]);
  await a.sync.syncNow();
  const local = Object.assign({}, (await byId(a.store, 'foods')).f7, { calories: 999 });
  await a.store.putLocal('foods', [local]);
  const applied = await a.store.applyRemote('foods', [Object.assign({}, local, { calories: 1 })]);
  assert.equal(applied.length, 0);
  assert.equal((await byId(a.store, 'foods')).f7.calories, 999);
});

test('an edit made while a push is in flight stays queued', async () => {
  const s = createFakeSupabase(), a = device(s);
  await a.store.putLocal('foods', [food('f8', 'kale')]);
  const realFetch = a.win.fetch;
  a.win.fetch = async (url, init) => {
    if (init.method === 'POST') { a.win.fetch = realFetch; await a.store.putLocal('foods', [food('f8', 'kale salad kit')]); }
    return realFetch(url, init);
  };
  await a.sync._pass();
  const box = await a.store.pending('foods');
  assert.equal(box.length, 1, 'second edit still pending');
  await a.sync.syncNow();
  assert.equal(s.tables.foods.get('f8').name, 'kale salad kit');
});

test('deletes sync as deleted_at', async () => {
  const s = createFakeSupabase(), a = device(s), b = device(s);
  await a.store.putLocal('foods', [food('f9', 'cookie')]);
  await a.sync.syncNow(); await b.sync.syncNow();
  const row = (await byId(a.store, 'foods')).f9;
  await a.store.putLocal('foods', [Object.assign({}, row, { deleted_at: new Date().toISOString() })]);
  await a.sync.syncNow(); await b.sync.syncNow();
  assert.ok((await byId(b.store, 'foods')).f9.deleted_at);
});

test('signed out: nothing is sent, changes wait in the outbox', async () => {
  const s = createFakeSupabase(), a = device(s);
  a.sync.signOut();
  await a.store.putLocal('foods', [food('f10', 'pear')]);
  await a.sync.syncNow();
  assert.equal(s.log.length, 0);
  assert.equal(a.sync.status().signedIn, false);
  assert.equal(a.sync.status().pending, 1);
});

test('a different account signing in starts this device over from the cloud', async () => {
  const s = createFakeSupabase(), a = device(s), other = device(s, 'u2');
  await other.store.putLocal('foods', [food('g1', 'u2 food')]);
  await other.sync.syncNow();
  await a.store.putLocal('foods', [food('f11', 'u1 food')]);
  await a.sync.syncNow();
  await a.signIn('u2');
  await a.sync.syncNow();
  const got = await byId(a.store, 'foods');
  assert.deepEqual(Object.keys(got), ['g1']);
  assert.equal(s.tables.foods.get('f11').user_id, 'u1');
});

test('photos sync: added offline, replaced and removed, and old rows without one still sync', async () => {
  const s = createFakeSupabase(), a = device(s), b = device(s);
  const P1 = 'data:image/webp;base64,AAAA', P2 = 'data:image/jpeg;base64,BBBB';
  const old = food('f20', 'oatmeal'); delete old.thumb; // a row from before photos
  await a.store.putLocal('foods', [old]);
  await a.sync.syncNow();
  assert.equal(a.sync.status().error, null);
  s.setOffline(true); a.win.navigator.onLine = false;
  await a.store.putLocal('foods', [Object.assign({}, (await byId(a.store, 'foods')).f20, { thumb: P1 })]);
  await a.sync.syncNow();
  assert.equal(a.sync.status().pending, 1);
  s.setOffline(false); a.win.navigator.onLine = true;
  await a.sync.syncNow(); await b.sync.syncNow();
  assert.equal((await byId(b.store, 'foods')).f20.thumb, P1);
  await b.store.putLocal('foods', [Object.assign({}, (await byId(b.store, 'foods')).f20, { thumb: P2 })]);
  await b.sync.syncNow(); await a.sync.syncNow();
  assert.equal((await byId(a.store, 'foods')).f20.thumb, P2);
  await a.store.putLocal('foods', [Object.assign({}, (await byId(a.store, 'foods')).f20, { thumb: null })]);
  await a.sync.syncNow(); await b.sync.syncNow();
  assert.equal((await byId(b.store, 'foods')).f20.thumb, null);
});

test('hidden units sync to a second device and survive a later edit there', async () => {
  const s = createFakeSupabase(), a = device(s), b = device(s);
  const broc = L.makeFood('b1', { name: 'broccoli', base_qty: 4, base_unit: 'floret', calories: 14 });
  const e = L.makeEntry('e1', broc, 4, 'floret', '2026-12-16', 'dinner');
  await a.store.putLocal('foods', [broc]); await a.store.putLocal('entries', [e]);
  await a.sync.syncNow();
  const draft = { name: 'Broccoli', base_qty: 4, base_unit: 'florets', calories: 14, nutrients: broc.nutrients, units: [] };
  const renamed = L.planUnits(broc, draft, { uses: L.unitUses('b1', { entries: [e] }) }).food;
  await a.store.putLocal('foods', [renamed]);
  await a.sync.syncNow();
  assert.equal((await a.store.pending()).length, 0);
  assert.equal(s.tables.entries.get('e1').food_name, 'broccoli', 'the entry was not rewritten');
  await b.sync.syncNow();
  const got = (await byId(b.store, 'foods')).b1;
  assert.deepEqual(got.units, [{ unit: 'floret', factor: 1, renamed_to: 'florets' }]);
  assert.equal(L.entryName((await byId(b.store, 'entries')).e1, { b1: got }), 'Broccoli');
  // An edit on device B that doesn't touch units keeps the hidden unit.
  const d2 = { name: 'Broccoli', base_qty: 4, base_unit: 'florets', calories: 15, nutrients: got.nutrients, units: [] };
  const edited = L.planUnits(got, d2, { uses: L.unitUses('b1', { entries: [e] }) }).food;
  await b.store.putLocal('foods', [edited]); await b.sync.syncNow(); await a.sync.syncNow();
  const back = (await byId(a.store, 'foods')).b1;
  assert.equal(back.calories, 15);
  assert.deepEqual(back.units, [{ unit: 'floret', factor: 1, renamed_to: 'florets' }]);
  assert.equal(L.scaleFood(back, 4, 'floret').calories, 15);
});

test('a 3-item basket keeps its order after a sync round trip and a copy', async () => {
  const s = createFakeSupabase(), a = device(s), b = device(s);
  const foods = [food('ft', 'toast'), food('fe', 'egg'), food('fc', 'coffee')];
  const byFood = Object.fromEntries(foods.map((f) => [f.id, f]));
  const basket = { date: '2026-12-16', slot: 'breakfast', items: foods.map((f) => ({ key: f.id, food_id: f.id, qty: 1, unit: 'piece' })) };
  // same millisecond base as a real tap; ids random, so getAll() order says nothing
  const entries = L.basketToEntries(basket, byFood, () => crypto.randomUUID(), '2026-12-16T15:00:00.000Z');
  await a.store.putLocal('foods', foods);
  await a.store.putLocal('entries', entries);
  await a.sync.syncNow();
  await b.sync.syncNow();
  await a.sync.syncNow();
  const meal = async (dev, date) => L.entriesForDay(await dev.store.all('entries'), date).breakfast;
  const names = (es) => es.map((e) => e.food_name);
  const onB = await meal(b, '2026-12-16');
  assert.equal(onB[0].created_at, '2026-12-16T15:00:00+00:00', 'server format came back');
  assert.deepEqual(names(onB), ['toast', 'egg', 'coffee']);
  assert.deepEqual(names(await meal(a, '2026-12-16')), ['toast', 'egg', 'coffee']);
  // copy the meal on b into its basket and log it to another day
  const copy = L.basketAdd(L.emptyBasket(), onB.map((e) => ({ key: e.id, food_id: e.food_id, qty: e.qty, unit: e.unit })),
    { kind: 'copy', slot: 'breakfast', today: '2026-12-17', nowSlot: 'lunch' });
  await b.store.putLocal('entries', L.basketToEntries(copy, byFood, () => crypto.randomUUID(), '2026-12-17T15:00:00.000Z'));
  await b.sync.syncNow();
  await a.sync.syncNow();
  assert.deepEqual(names(await meal(a, '2026-12-17')), ['toast', 'egg', 'coffee']);
});

run();
