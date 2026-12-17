/* Food Log: Track CSV import. Pure (no DOM, no storage), so tests run it in Node against the real
   export. Rules are in misc/import.md. Loaded as a classic script (window.Importer) or require()d.

   importCSV(text, existing) resolves to { foods, entries, newFoods, newEntries, reorder, skipped, problems }:
     foods/entries         every row the file describes, with stable ids
     newFoods/newEntries   only the ones this device doesn't already have
     reorder               live entries already here whose created_at the file corrects (only that changes)
   `existing` = { foods: [...], entries: [...] } currently on the device (including deleted rows,
   so an entry deleted after import doesn't come back on a second import). */
(function (root) {
  'use strict';
  var L = (typeof module !== 'undefined' && module.exports) ? require('./logic.js') : root.Logic;

  var TIME_ZONE = 'America/Los_Angeles'; // not America/Vancouver: see misc/import.md rule 2
  var COLS = {
    name: 'Food', brand: 'Brand', qty: 'Serving Quantity', unit: 'Serving Unit', calories: 'Calories',
    consumed: 'Consumed At', created: 'Created At'
  };
  var NUTRIENT_COLS = {
    'Total Fat': 'fat_g', 'Saturated Fat': 'sat_fat_g', 'Cholesterol': 'cholesterol_mg', 'Sodium': 'sodium_mg',
    'Total Carbohydrate': 'carbs_g', 'Dietary Fiber': 'fiber_g', 'Sugars': 'sugars_g', 'Protein': 'protein_g',
    'Potassium': 'potassium_mg', 'P': 'phosphorus_mg'
  };
  // Rule 5: the same food logged under two names.
  var NAME_MERGES = {
    'Levantine Flavours Falaf': 'Falafel - Levantine Flavours',
    'baby carrots': 'baby carrot'
  };
  // Rule 7: alternative units. factor = how many base units one alternative unit is.
  var ALT_UNITS = {
    'Loads of Raisins Raisin Bran': { base: 'g', units: [{ unit: 'cup', factor: 55 }] },
    'Natural Peanut Butter, Crunchy': { base: 'g', units: [{ unit: 'tbsp', factor: 15 }] },
    'sugar cookie': { base: 'large (4" diameter)', units: [{ unit: 'medium (3" diameter)', factor: 0.667 }] }
  };

  /* ---------- CSV (RFC 4180: quoted fields, "" escapes, commas and newlines inside quotes) ---------- */
  function parseCSV(text) {
    var rows = [], row = [], f = '', q = false, i = 0, n = text.length;
    if (text.charCodeAt(0) === 0xFEFF) i = 1; // byte-order mark
    for (; i < n; i++) {
      var c = text[i];
      if (q) {
        if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; }
        else f += c;
      } else if (c === '"') q = true;
      else if (c === ',') { row.push(f); f = ''; }
      else if (c === '\n' || c === '\r') {
        if (c === '\r' && text[i + 1] === '\n') i++;
        row.push(f); rows.push(row); row = []; f = '';
      } else f += c;
    }
    if (f !== '' || row.length) { row.push(f); rows.push(row); }
    return rows.filter(function (r) { return !(r.length === 1 && r[0].trim() === ''); });
  }

  /* ---------- time ---------- */
  var fmtCache = {};
  // 'YYYY-MM-DD HH:MM:SS' in UTC -> { date: 'YYYY-MM-DD', hour: 12.5 } in the given zone.
  function utcToLocal(s, tz) {
    var m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/.exec(String(s).trim());
    if (!m) return null;
    var d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0)));
    tz = tz || TIME_ZONE;
    var fmt = fmtCache[tz] || (fmtCache[tz] = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
    }));
    var p = {};
    fmt.formatToParts(d).forEach(function (x) { p[x.type] = x.value; });
    return { date: p.year + '-' + p.month + '-' + p.day, hour: Number(p.hour) + Number(p.minute) / 60 };
  }

  // 'YYYY-MM-DD HH:MM:SS' in UTC -> ms since 1970, or null if blank or unreadable.
  function utcMs(s) {
    var m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/.exec(String(s || '').trim());
    return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0)) : null;
  }

  /* ---------- ids ---------- */
  // A UUID made from a SHA-256 of `key`, so the same row always gets the same id.
  function hashUUID(key) {
    var c = root.crypto || (typeof globalThis !== 'undefined' && globalThis.crypto);
    return c.subtle.digest('SHA-256', new TextEncoder().encode(key)).then(function (buf) {
      var b = new Uint8Array(buf).slice(0, 16);
      b[6] = (b[6] & 0x0f) | 0x80; // version 8 (custom)
      b[8] = (b[8] & 0x3f) | 0x80; // RFC 4122 variant
      var h = Array.prototype.map.call(b, function (x) { return (x < 16 ? '0' : '') + x.toString(16); }).join('');
      return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
    });
  }
  function foodKey(name, brand) { return name.toLowerCase() + '\u0000' + (brand || '').toLowerCase(); }

  /* ---------- rows ---------- */
  function num(s) {
    s = String(s == null ? '' : s).trim();
    if (s === '') return null; // rule 4: blank is unknown, not 0
    var v = Number(s);
    return isFinite(v) ? v : NaN;
  }

  // Parse the file into clean rows. Returns { rows, problems }.
  function readRows(text, tz) {
    var all = parseCSV(text), problems = [];
    if (!all.length) return { rows: [], problems: ['The file is empty.'] };
    var head = all[0].map(function (h) { return h.trim(); }); // rule 1: trim headers
    var idx = {};
    head.forEach(function (h, i) { idx[h] = i; });
    var missing = Object.keys(COLS).map(function (k) { return COLS[k]; }).concat(Object.keys(NUTRIENT_COLS))
      .filter(function (h) { return idx[h] === undefined; });
    if (missing.length) return { rows: [], problems: ['Missing columns: ' + missing.join(', ')] };

    var rows = [];
    all.slice(1).forEach(function (r, i) {
      var line = i + 2;
      function get(h) { return r[idx[h]] == null ? '' : r[idx[h]]; }
      var rawName = get(COLS.name).trim();
      var name = NAME_MERGES[rawName] || rawName;
      var brand = get(COLS.brand).trim() || null;
      var unit = get(COLS.unit).trim(); // rule 1: units like " Piece  "
      var qty = num(get(COLS.qty)), calories = num(get(COLS.calories));
      var when = utcToLocal(get(COLS.consumed), tz);
      if (!name || !unit || !(qty > 0) || calories === null || isNaN(calories) || !when) {
        problems.push('Line ' + line + ' skipped: ' + (rawName || '(no name)'));
        return;
      }
      var nutrients = L.cleanNutrients({});
      Object.keys(NUTRIENT_COLS).forEach(function (h) {
        var v = num(get(h));
        nutrients[NUTRIENT_COLS[h]] = (v === null || isNaN(v)) ? null : v;
      });
      rows.push({
        line: line, name: name, brand: brand, qty: qty, unit: unit, calories: calories, nutrients: nutrients,
        date: when.date, slot: L.nearestSlot(when.hour), created: get(COLS.created).trim()
      });
    });
    return { rows: rows, problems: problems };
  }

  // Rule 6: one food per name + brand, its base taken from its largest-quantity row (in the base
  // unit when the food has alternative units). The CSV values are totals for the amount eaten.
  function buildFoods(rows) {
    var groups = {}, order = [];
    rows.forEach(function (r) {
      var k = foodKey(r.name, r.brand);
      if (!groups[k]) { groups[k] = []; order.push(k); }
      groups[k].push(r);
    });
    return order.map(function (k) {
      var g = groups[k], alt = ALT_UNITS[g[0].name];
      var pool = alt ? g.filter(function (r) { return r.unit === alt.base; }) : g;
      if (!pool.length) pool = g;
      var best = pool.reduce(function (a, b) { return b.qty > a.qty ? b : a; });
      return {
        key: k, name: best.name, brand: best.brand, base_qty: best.qty, base_unit: best.unit,
        calories: best.calories, nutrients: best.nutrients, units: alt ? alt.units : [], rows: g
      };
    });
  }

  /* An entry's id comes from its day, meal slot, food and amount, plus which repeat of that same
     line it is. The Created At time is left out on purpose: the catch-up CSV is made from day
     screenshots and repeats Dec 13, and those rows must match the export's rows to be skipped. */
  function entryKey(r, n) {
    return ['entry', r.date, r.slot, r.name.toLowerCase(), (r.brand || '').toLowerCase(), r.qty, r.unit.toLowerCase(), n].join('\u0000');
  }

  function importCSV(text, existing, opts) {
    opts = opts || {};
    existing = existing || {};
    var read = readRows(text, opts.timeZone);
    var rows = read.rows, now = opts.now || new Date().toISOString();
    var foods = buildFoods(rows);

    // Foods already on the device, by name + brand (any source), so entries attach to them.
    var have = {};
    (existing.foods || []).forEach(function (f) { if (!f.deleted_at) have[foodKey(f.name, f.brand)] = f; });
    var foodById = {};
    (existing.foods || []).forEach(function (f) { foodById[f.id] = f; });
    var haveEntry = {};
    (existing.entries || []).forEach(function (e) { haveEntry[e.id] = e; });

    var seen = {};
    var entryKeys = rows.map(function (r) {
      var base = entryKey(r, 0);
      seen[base] = (seen[base] || 0) + 1;
      return entryKey(r, seen[base] - 1);
    });

    return Promise.all([
      Promise.all(foods.map(function (f) { return hashUUID('food\u0000' + f.key); })),
      Promise.all(entryKeys.map(hashUUID))
    ]).then(function (ids) {
      var foodRows = [], newFoods = [], byKey = {};
      foods.forEach(function (f, i) {
        var row = {
          id: ids[0][i], name: f.name, brand: f.brand, base_qty: f.base_qty, base_unit: f.base_unit,
          calories: f.calories, nutrients: f.nutrients, units: f.units, source: 'csv', archived: false,
          created_at: now, updated_at: now, deleted_at: null
        };
        // A live food with the same name + brand, or this exact id (even if deleted since).
        var old = have[f.key] || foodById[row.id];
        byKey[f.key] = old || row; // keep the device's copy (and any edits to it)
        foodRows.push(row);
        if (!old) newFoods.push(row);
      });
      var entryRows = [], newEntries = [], reorder = [], nowMs = Date.parse(now);
      rows.forEach(function (r, i) {
        var food = byKey[foodKey(r.name, r.brand)];
        // Created At plus the row's position in ms, so a meal keeps the file's order
        // (rows logged together share one Created At).
        var made = utcMs(r.created);
        var created = new Date((made === null ? nowMs : made) + i).toISOString();
        // Rule 8: values come straight from the CSV, not recalculated.
        var e = {
          id: ids[1][i], log_date: r.date, slot: r.slot, food_id: food.id, food_name: r.name,
          qty: r.qty, unit: r.unit, calories: r.calories, nutrients: r.nutrients,
          created_at: created, updated_at: now, deleted_at: null
        };
        entryRows.push(e);
        var old = haveEntry[e.id];
        if (!old) newEntries.push(e);
        // Already here: repair only its order, from a real Created At, and never touch deleted rows.
        else if (made !== null && !old.deleted_at && Date.parse(old.created_at) !== Date.parse(created)) {
          reorder.push(Object.assign({}, old, { created_at: created }));
        }
      });
      return {
        foods: foodRows, entries: entryRows, newFoods: newFoods, newEntries: newEntries, reorder: reorder,
        skipped: { foods: foodRows.length - newFoods.length, entries: entryRows.length - newEntries.length },
        problems: read.problems
      };
    });
  }

  /* ---------- summaries (preview, tests, and later Trends) ---------- */
  // { 'YYYY-MM-DD': { calories, count } } for live entries.
  function dayTotals(entries) {
    var out = {};
    L.live(entries).forEach(function (e) {
      var d = out[e.log_date] || (out[e.log_date] = { calories: 0, count: 0 });
      d.calories += e.calories; d.count++;
    });
    return out;
  }
  // Average daily calories over the days in [from, to] that have entries.
  function averageCalories(entries, from, to) {
    var t = dayTotals(entries), days = 0, sum = 0;
    Object.keys(t).forEach(function (d) { if (d >= from && d <= to) { days++; sum += t[d].calories; } });
    return { days: days, average: days ? sum / days : 0 };
  }

  var api = {
    TIME_ZONE: TIME_ZONE, NAME_MERGES: NAME_MERGES, ALT_UNITS: ALT_UNITS,
    parseCSV: parseCSV, utcToLocal: utcToLocal, hashUUID: hashUUID, readRows: readRows, buildFoods: buildFoods,
    importCSV: importCSV, dayTotals: dayTotals, averageCalories: averageCalories
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Importer = api;
})(typeof window !== 'undefined' ? window : globalThis);
