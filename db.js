/* Food Log: the on-device copy of every row, in IndexedDB.
   The app always reads and writes here; sync.js pushes and pulls in the background.
   (IndexedDB, not localStorage: every app on jenfly.github.io shares one localStorage limit.)

   Object stores:
     foods, entries, combos   rows keyed by id, same shape as the Supabase tables
     outbox                   { key: 'table:id', table, id, seq } — rows changed here and not yet pushed
     meta                     { k, v } — pull marks, the outbox counter, the signed-in user id

   An outbox entry holds only a pointer; the push reads the row as it is at push time. `seq` grows
   with every local write, so a push only clears entries that weren't changed again meanwhile. */
(function (root) {
  'use strict';

  var DB_NAME = 'food-log', DB_VERSION = 1;
  var TABLES = ['foods', 'entries', 'combos'];

  function req(r) {
    return new Promise(function (resolve, reject) {
      r.onsuccess = function () { resolve(r.result); };
      r.onerror = function () { reject(r.error); };
    });
  }
  function done(tx) {
    return new Promise(function (resolve, reject) {
      tx.oncomplete = function () { resolve(); };
      tx.onerror = function () { reject(tx.error); };
      tx.onabort = function () { reject(tx.error || new Error('aborted')); };
    });
  }

  function createStore(idb, name) {
    var dbp = null;
    function db() {
      if (dbp) return dbp;
      dbp = new Promise(function (resolve, reject) {
        var r = idb.open(name || DB_NAME, DB_VERSION);
        r.onupgradeneeded = function () {
          var d = r.result;
          TABLES.forEach(function (t) { if (!d.objectStoreNames.contains(t)) d.createObjectStore(t, { keyPath: 'id' }); });
          if (!d.objectStoreNames.contains('outbox')) d.createObjectStore('outbox', { keyPath: 'key' });
          if (!d.objectStoreNames.contains('meta')) d.createObjectStore('meta', { keyPath: 'k' });
        };
        r.onsuccess = function () { resolve(r.result); };
        r.onerror = function () { reject(r.error); };
        r.onblocked = function () { reject(new Error('database blocked by another tab')); };
      });
      return dbp;
    }

    function all(table) {
      return db().then(function (d) { return req(d.transaction(table).objectStore(table).getAll()); });
    }
    function getMany(table, ids) {
      return db().then(function (d) {
        var s = d.transaction(table).objectStore(table);
        return Promise.all(ids.map(function (id) { return req(s.get(id)); }));
      });
    }
    function getMeta(k) {
      return db().then(function (d) { return req(d.transaction('meta').objectStore('meta').get(k)); })
        .then(function (r) { return r ? r.v : null; });
    }
    function setMeta(k, v) {
      return db().then(function (d) {
        var tx = d.transaction('meta', 'readwrite');
        tx.objectStore('meta').put({ k: k, v: v });
        return done(tx);
      });
    }

    // Local edits: save the rows and queue them for push, all in one transaction.
    function putLocal(table, rows) {
      if (!rows.length) return Promise.resolve();
      return db().then(function (d) {
        var tx = d.transaction([table, 'outbox', 'meta'], 'readwrite');
        var meta = tx.objectStore('meta'), box = tx.objectStore('outbox'), s = tx.objectStore(table);
        var g = meta.get('seq');
        g.onsuccess = function () {
          var seq = (g.result ? g.result.v : 0);
          rows.forEach(function (row) {
            seq++;
            s.put(row);
            box.put({ key: table + ':' + row.id, table: table, id: row.id, seq: seq });
          });
          meta.put({ k: 'seq', v: seq });
        };
        return done(tx);
      });
    }

    function pending(table) {
      return db().then(function (d) { return req(d.transaction('outbox').objectStore('outbox').getAll()); })
        .then(function (list) { return table ? list.filter(function (o) { return o.table === table; }) : list; });
    }

    // After a push: clear the outbox entries that weren't changed again while the push was out.
    function ack(table, items) {
      return db().then(function (d) {
        var tx = d.transaction('outbox', 'readwrite'), box = tx.objectStore('outbox');
        items.forEach(function (it) {
          var key = table + ':' + it.id, g = box.get(key);
          g.onsuccess = function () { if (g.result && g.result.seq === it.seq) box.delete(key); };
        });
        return done(tx);
      });
    }

    // Rows pulled from the server. A row with an unpushed local change is skipped: the local
    // change goes up on the next push and wins (last to sync wins). Resolves to the rows applied.
    function applyRemote(table, rows) {
      if (!rows.length) return Promise.resolve([]);
      return db().then(function (d) {
        var tx = d.transaction([table, 'outbox'], 'readwrite'), box = tx.objectStore('outbox'), s = tx.objectStore(table);
        var applied = [];
        rows.forEach(function (row) {
          var g = box.get(table + ':' + row.id);
          g.onsuccess = function () { if (!g.result) { s.put(row); applied.push(row); } };
        });
        return done(tx).then(function () { return applied; });
      });
    }

    // Forget everything on this device (used when a different account signs in).
    function wipe() {
      return db().then(function (d) {
        var names = TABLES.concat(['outbox', 'meta']);
        var tx = d.transaction(names, 'readwrite');
        names.forEach(function (n) { tx.objectStore(n).clear(); });
        return done(tx);
      });
    }

    return { all: all, getMany: getMany, getMeta: getMeta, setMeta: setMeta, putLocal: putLocal,
      pending: pending, ack: ack, applyRemote: applyRemote, wipe: wipe };
  }

  var api = { createStore: createStore, TABLES: TABLES };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.FoodDB = api;
})(typeof window !== 'undefined' ? window : globalThis);
