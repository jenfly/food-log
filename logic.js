/* Food Log: pure logic. No DOM, no IndexedDB, no network, so it runs in plain Node for tests.
   Loaded as a classic script (window.Logic) and via require() in tests/. */
(function (root) {
  'use strict';

  /* ---------- meal slots ---------- */
  var SLOTS = ['breakfast', 'am_snack', 'lunch', 'pm_snack', 'dinner', 'late_snack'];
  var SLOT_LABELS = { breakfast: 'Breakfast', am_snack: 'AM snack', lunch: 'Lunch', pm_snack: 'PM snack', dinner: 'Dinner', late_snack: 'Late snack' };
  // Hour each slot is centred on. Used for the CSV import and for "the slot closest to now".
  var SLOT_HOURS = { breakfast: 4, am_snack: 10, lunch: 12, pm_snack: 15, dinner: 17, late_snack: 21 };

  // Nearest slot to a time of day (hour may have a fraction, e.g. 12.5 for 12:30).
  // Ties go to the earlier slot.
  function nearestSlot(hour) {
    var best = SLOTS[0], bestD = Infinity;
    SLOTS.forEach(function (s) {
      var d = Math.abs(hour - SLOT_HOURS[s]);
      if (d < bestD) { best = s; bestD = d; }
    });
    return best;
  }

  /* ---------- nutrients ---------- */
  // Keys match the paste format. Order is the display order.
  var NUTRIENTS = [
    { key: 'fat_g', label: 'Fat', unit: 'g' },
    { key: 'sat_fat_g', label: 'Saturated fat', unit: 'g' },
    { key: 'cholesterol_mg', label: 'Cholesterol', unit: 'mg' },
    { key: 'sodium_mg', label: 'Sodium', unit: 'mg' },
    { key: 'carbs_g', label: 'Carbs', unit: 'g' },
    { key: 'fiber_g', label: 'Fiber', unit: 'g' },
    { key: 'sugars_g', label: 'Sugars', unit: 'g' },
    { key: 'protein_g', label: 'Protein', unit: 'g' },
    { key: 'potassium_mg', label: 'Potassium', unit: 'mg' },
    { key: 'calcium_mg', label: 'Calcium', unit: 'mg' },
    { key: 'iron_mg', label: 'Iron', unit: 'mg' },
    { key: 'phosphorus_mg', label: 'Phosphorus', unit: 'mg' },
    { key: 'vitamin_d_iu', label: 'Vitamin D', unit: 'IU' }
  ];
  var NUTRIENT_KEYS = NUTRIENTS.map(function (n) { return n.key; });

  function isNum(v) { return typeof v === 'number' && isFinite(v); }

  // Keep only known nutrient keys; anything missing or non-numeric becomes null (never 0).
  function cleanNutrients(n) {
    var out = {};
    NUTRIENT_KEYS.forEach(function (k) { out[k] = n && isNum(n[k]) ? n[k] : null; });
    return out;
  }

  /* ---------- amounts ---------- */
  // How many base units one `unit` is. 1 for the base unit; null if the food has no such unit.
  function unitFactor(food, unit) {
    if (!unit || unit === food.base_unit) return 1;
    var u = (food.units || []).filter(function (x) { return x && x.unit === unit; })[0];
    return u && isNum(u.factor) && u.factor > 0 ? u.factor : null;
  }

  // Calories and nutrients for qty × unit of a food. Unknown nutrients stay null.
  function scaleFood(food, qty, unit) {
    var f = unitFactor(food, unit);
    if (f === null || !isNum(qty)) return null;
    var m = qty * f / food.base_qty;
    var src = food.nutrients || {}, nutrients = {};
    NUTRIENT_KEYS.forEach(function (k) { nutrients[k] = isNum(src[k]) ? src[k] * m : null; });
    return { calories: food.calories * m, nutrients: nutrients };
  }

  // Totals over a list of entries (or anything with calories + nutrients).
  // Each nutrient: { value, known, of }. `known < of` means the total is partial.
  function sumNutrition(items) {
    var out = { calories: 0, count: items.length, nutrients: {} };
    NUTRIENT_KEYS.forEach(function (k) { out.nutrients[k] = { value: 0, known: 0, of: items.length }; });
    items.forEach(function (it) {
      out.calories += isNum(it.calories) ? it.calories : 0;
      var n = it.nutrients || {};
      NUTRIENT_KEYS.forEach(function (k) {
        if (isNum(n[k])) { out.nutrients[k].value += n[k]; out.nutrients[k].known++; }
      });
    });
    return out;
  }

  /* ---------- dates ---------- */
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  // The device's local calendar date as YYYY-MM-DD. Never use toISOString() for this:
  // it is UTC, so in the late afternoon (Pacific) it is already tomorrow.
  function localDateISO(d) {
    d = d || new Date();
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }
  function parseISODate(iso) { var p = iso.split('-').map(Number); return new Date(p[0], p[1] - 1, p[2]); }
  function addDays(iso, n) { var d = parseISODate(iso); d.setDate(d.getDate() + n); return localDateISO(d); }

  var WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  // "Today", "Yesterday", "Tomorrow", else "Monday, Dec 14" (+ year when not this year).
  function dayLabel(iso, today) {
    if (iso === today) return 'Today';
    if (iso === addDays(today, -1)) return 'Yesterday';
    if (iso === addDays(today, 1)) return 'Tomorrow';
    var d = parseISODate(iso), s = WEEKDAYS[d.getDay()] + ', ' + MONTHS[d.getMonth()] + ' ' + d.getDate();
    return iso.slice(0, 4) === today.slice(0, 4) ? s : s + ', ' + d.getFullYear();
  }

  // Two-part day title for the date row: { main: 'Today' | 'Yesterday' | 'Tuesday', sub: 'Dec 15' }.
  function dayParts(iso, today) {
    var d = parseISODate(iso);
    var main = iso === today ? 'Today' : iso === addDays(today, -1) ? 'Yesterday' : iso === addDays(today, 1) ? 'Tomorrow' : WEEKDAYS[d.getDay()];
    var sub = MONTHS[d.getMonth()] + ' ' + d.getDate() + (iso.slice(0, 4) === today.slice(0, 4) ? '' : ', ' + d.getFullYear());
    return { main: main, sub: sub };
  }

  /* ---------- numbers ---------- */
  function fmtCal(n) { return Math.round(n).toLocaleString('en-US'); }
  // Short, unit-friendly quantity text: 1, 0.5, 1.25, 0.667.
  function fmtQty(n) { return String(Math.round(n * 1000) / 1000); }

  /* ---------- rows ---------- */
  // Columns this app sends to Supabase. user_id is filled by the database default and
  // updated_at by its trigger, so neither is sent.
  var COLUMNS = {
    foods: ['id', 'name', 'brand', 'base_qty', 'base_unit', 'calories', 'nutrients', 'units', 'source', 'archived', 'created_at', 'deleted_at'],
    entries: ['id', 'log_date', 'slot', 'food_id', 'food_name', 'qty', 'unit', 'calories', 'nutrients', 'created_at', 'deleted_at'],
    combos: ['id', 'name', 'items', 'created_at', 'deleted_at']
  };
  // Push order matters: an entry must point to a food that already exists on the server.
  var TABLES = ['foods', 'entries', 'combos'];
  var DEFAULTS = { brand: null, nutrients: {}, units: [], archived: false, deleted_at: null, items: [] };

  function toServerRow(table, row) {
    var out = {};
    COLUMNS[table].forEach(function (c) {
      out[c] = row[c] !== undefined ? row[c] : (DEFAULTS.hasOwnProperty(c) ? DEFAULTS[c] : null);
    });
    return out;
  }

  function nowISO() { return new Date().toISOString(); }

  // A new food from form fields. id comes from the caller (crypto.randomUUID() on the device).
  function makeFood(id, f, now) {
    var t = now || nowISO();
    return {
      id: id, name: String(f.name).trim(), brand: f.brand ? String(f.brand).trim() : null,
      base_qty: f.base_qty, base_unit: String(f.base_unit).trim(), calories: f.calories,
      nutrients: cleanNutrients(f.nutrients), units: f.units || [], source: f.source || 'manual',
      archived: false, created_at: t, updated_at: t, deleted_at: null
    };
  }

  // A new entry: copies the food's name and scaled nutrition so later food edits never change it.
  function makeEntry(id, food, qty, unit, logDate, slot, now) {
    var s = scaleFood(food, qty, unit);
    if (!s) throw new Error('unknown unit ' + unit + ' for ' + food.name);
    var t = now || nowISO();
    return {
      id: id, log_date: logDate, slot: slot, food_id: food.id, food_name: food.name,
      qty: qty, unit: unit || food.base_unit, calories: s.calories, nutrients: s.nutrients,
      created_at: t, updated_at: t, deleted_at: null
    };
  }

  function live(rows) { return rows.filter(function (r) { return !r.deleted_at; }); }

  function entriesForDay(entries, iso) {
    var bySlot = {};
    SLOTS.forEach(function (s) { bySlot[s] = []; });
    live(entries).forEach(function (e) { if (e.log_date === iso && bySlot[e.slot]) bySlot[e.slot].push(e); });
    SLOTS.forEach(function (s) { bySlot[s].sort(function (a, b) { return a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0; }); });
    return bySlot;
  }

  /* ---------- sync helpers ---------- */
  var PULL_OVERLAP_MS = 5 * 60 * 1000;
  // Where the next pull starts: the newest updated_at seen, minus the overlap.
  function pullSince(mark) {
    if (!mark) return null;
    return new Date(Date.parse(mark) - PULL_OVERLAP_MS).toISOString();
  }
  // PostgREST query for one page of rows changed since `since`, after the cursor (keyset paging
  // on updated_at, id so rows sharing a timestamp are neither skipped nor repeated).
  function pullQuery(since, cursor, limit) {
    var q = ['select=*', 'order=updated_at.asc,id.asc', 'limit=' + limit];
    if (cursor) {
      q.push('or=' + encodeURIComponent('(updated_at.gt."' + cursor.updated_at + '",and(updated_at.eq."' + cursor.updated_at + '",id.gt.' + cursor.id + '))'));
    } else if (since) {
      q.push('updated_at=gte.' + encodeURIComponent(since));
    }
    return '?' + q.join('&');
  }

  /* ---------- Day screen ---------- */
  // The slot for "now": the nearest slot to the current time of day.
  function slotNow(d) { d = d || new Date(); return nearestSlot(d.getHours() + d.getMinutes() / 60); }

  function unitsOf(food) { return [food.base_unit].concat((food.units || []).map(function (u) { return u.unit; })); }

  // Amount last logged for a food, or its base amount if never logged.
  function lastUsed(entries, food) {
    var best = null;
    entries.forEach(function (e) {
      if (e.deleted_at || e.food_id !== food.id) return;
      if (!best || e.log_date > best.log_date || (e.log_date === best.log_date && e.created_at > best.created_at)) best = e;
    });
    if (best && unitFactor(food, best.unit) !== null) return { qty: best.qty, unit: best.unit };
    return { qty: food.base_qty, unit: food.base_unit };
  }

  // Foods for the Add list: recent and frequent first. Counts entries in the last 90 days, with
  // the slot being added to counting double; ties go to the most recently logged. Foods never
  // logged follow, by name. Archived and deleted foods are left out; `query` filters by words.
  function byName(a, b) { var x = a.name.toLowerCase(), y = b.name.toLowerCase(); return x < y ? -1 : x > y ? 1 : 0; }

  // Foods tab order. 'used': most entries ever first, then most recently logged, then name.
  // 'recent': most recently logged first. 'name': A to Z. Never-logged foods go last, by name.
  var FOOD_SORTS = [['used', 'Most used'], ['recent', 'Recently used'], ['name', 'Name']];
  function sortFoods(foods, entries, mode) {
    var stat = {};
    entries.forEach(function (e) {
      if (e.deleted_at) return;
      var s = stat[e.food_id] || (stat[e.food_id] = { n: 0, last: '' });
      s.n++;
      if (e.log_date > s.last) s.last = e.log_date;
    });
    var none = { n: 0, last: '' };
    return foods.slice().sort(function (a, b) {
      var sa = stat[a.id] || none, sb = stat[b.id] || none;
      if (mode !== 'name') {
        if (mode !== 'recent' && sb.n !== sa.n) return sb.n - sa.n;
        if (sb.last !== sa.last) return sb.last > sa.last ? 1 : -1;
      }
      return byName(a, b);
    });
  }

  function rankFoods(foods, entries, opts) {
    opts = opts || {};
    var since = opts.today ? addDays(opts.today, -90) : '';
    var stat = {};
    entries.forEach(function (e) {
      if (e.deleted_at) return;
      var s = stat[e.food_id] || (stat[e.food_id] = { score: 0, last: '' });
      if (e.log_date > s.last) s.last = e.log_date;
      if (e.log_date >= since) s.score += (opts.slot && e.slot === opts.slot) ? 2 : 1;
    });
    var words = (opts.query || '').toLowerCase().split(/\s+/).filter(Boolean);
    return foods.filter(function (f) {
      if (f.deleted_at || f.archived) return false;
      var hay = (f.name + ' ' + (f.brand || '')).toLowerCase();
      return words.every(function (w) { return hay.indexOf(w) !== -1; });
    }).sort(function (a, b) {
      var sa = stat[a.id] || { score: 0, last: '' }, sb = stat[b.id] || { score: 0, last: '' };
      if (sb.score !== sa.score) return sb.score - sa.score;
      if (sb.last !== sa.last) return sb.last > sa.last ? 1 : -1;
      return a.name.toLowerCase() < b.name.toLowerCase() ? -1 : a.name.toLowerCase() > b.name.toLowerCase() ? 1 : 0;
    });
  }

  // An entry with a new amount, scaled from the entry's own values (not the food's current ones,
  // so editing an imported entry keeps its numbers consistent). Changing the unit needs the food's
  // factors; without the food, only the quantity can change.
  function rescaleEntry(entry, food, qty, unit) {
    unit = unit || entry.unit;
    var fOld = food ? unitFactor(food, entry.unit) : 1, fNew = food ? unitFactor(food, unit) : (unit === entry.unit ? 1 : null);
    if (fOld === null || fNew === null || !(qty > 0)) return null;
    var m = (qty * fNew) / (entry.qty * fOld);
    var nutrients = {};
    NUTRIENT_KEYS.forEach(function (k) { var v = entry.nutrients && entry.nutrients[k]; nutrients[k] = isNum(v) ? v * m : null; });
    return Object.assign({}, entry, { qty: qty, unit: unit, calories: entry.calories * m, nutrients: nutrients });
  }

  /* ---------- basket ----------
     { date, slot, items: [{ key, food_id, qty, unit }] }. Kept on the device only. Items point at
     foods, so the food's current nutrition is used when logging. */
  function emptyBasket() { return { date: null, slot: null, items: [] }; }

  // Add items. The first add sets the date and slot: copies use today and their own slot, new
  // foods use the day being viewed and the slot they were added from (or the one nearest now).
  // Later adds never change them.
  function basketAdd(basket, items, ctx) {
    var b = { date: basket.date, slot: basket.slot, items: basket.items.slice() };
    if (!b.items.length) {
      b.date = ctx.kind === 'copy' ? ctx.today : (ctx.viewDate || ctx.today);
      b.slot = ctx.slot || ctx.nowSlot;
    }
    items.forEach(function (it) { b.items.push({ key: it.key, food_id: it.food_id, qty: it.qty, unit: it.unit }); });
    return b;
  }

  // Each item with its food and scaled nutrition (null when the food or unit is missing).
  function basketLines(basket, foodsById) {
    return basket.items.map(function (it) {
      var food = foodsById[it.food_id];
      return { item: it, food: food || null, scaled: food ? scaleFood(food, it.qty, it.unit) : null };
    });
  }

  function basketToEntries(basket, foodsById, newId, now) {
    return basket.items.map(function (it) {
      return makeEntry(newId(), foodsById[it.food_id], it.qty, it.unit, basket.date, basket.slot, now);
    });
  }

  /* ---------- nutrient display ---------- */
  function fmtAmount(v, unit) {
    if (unit === 'g') return v < 10 ? String(Math.round(v * 10) / 10) : String(Math.round(v));
    return Math.round(v).toLocaleString('en-US');
  }
  // Rows for a nutrition panel from sumNutrition(): { label, text, partial }.
  // "7 mg", "7 mg, 3 of 9 foods" when partial, "No data" when no item had a value.
  function nutrientRows(sum) {
    return NUTRIENTS.map(function (n) {
      var t = sum.nutrients[n.key];
      if (!t.known) return { key: n.key, label: n.label, text: 'No data', partial: true, none: true };
      var text = fmtAmount(t.value, n.unit) + ' ' + n.unit;
      var partial = t.known < t.of;
      if (partial) text += ', ' + t.known + ' of ' + t.of + (t.of === 1 ? ' food' : ' foods');
      return { key: n.key, label: n.label, text: text, partial: partial, none: false };
    });
  }

  var api = {
    SLOTS: SLOTS, SLOT_LABELS: SLOT_LABELS, SLOT_HOURS: SLOT_HOURS, nearestSlot: nearestSlot,
    NUTRIENTS: NUTRIENTS, NUTRIENT_KEYS: NUTRIENT_KEYS, cleanNutrients: cleanNutrients,
    unitFactor: unitFactor, scaleFood: scaleFood, sumNutrition: sumNutrition,
    localDateISO: localDateISO, parseISODate: parseISODate, addDays: addDays, dayLabel: dayLabel, dayParts: dayParts,
    fmtCal: fmtCal, fmtQty: fmtQty,
    COLUMNS: COLUMNS, TABLES: TABLES, toServerRow: toServerRow, makeFood: makeFood, makeEntry: makeEntry,
    live: live, entriesForDay: entriesForDay,
    slotNow: slotNow, unitsOf: unitsOf, lastUsed: lastUsed, rankFoods: rankFoods, sortFoods: sortFoods, FOOD_SORTS: FOOD_SORTS, rescaleEntry: rescaleEntry,
    emptyBasket: emptyBasket, basketAdd: basketAdd, basketLines: basketLines, basketToEntries: basketToEntries,
    fmtAmount: fmtAmount, nutrientRows: nutrientRows,
    PULL_OVERLAP_MS: PULL_OVERLAP_MS, pullSince: pullSince, pullQuery: pullQuery
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Logic = api;
})(typeof window !== 'undefined' ? window : globalThis);
