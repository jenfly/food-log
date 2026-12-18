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

  // "Save & add to basket" on a new food guesses the meal just eaten from the time of day.
  // Each cutoff is the hour (fractions allowed: 10.5 is 10:30) a slot starts; edit them here.
  var MEAL_GUESS = [
    { from: 0, slot: 'breakfast' },
    { from: 10.5, slot: 'lunch' },
    { from: 14.5, slot: 'pm_snack' },
    { from: 17, slot: 'dinner' },
    { from: 20.5, slot: 'late_snack' }
  ];
  function guessMeal(d) {
    d = d || new Date();
    var h = d.getHours() + d.getMinutes() / 60, slot = MEAL_GUESS[0].slot;
    MEAL_GUESS.forEach(function (m) { if (h >= m.from) slot = m.slot; });
    return slot;
  }

  /* ---------- snack view ----------
     How the Day screen shows snacks: 'separate' (the six slots) or 'combined' (Breakfast, Lunch,
     Dinner, Snacks). Display only: entries always keep one of the six SLOTS, which the meal pickers
     list in both views. The group key 'snacks' must never be saved as a slot; adding to Snacks
     starts at its saveAs, PM snack. */
  var SNACK_SLOTS = ['am_snack', 'pm_snack', 'late_snack'];
  function snackView(v) { return v === 'combined' ? 'combined' : 'separate'; }
  function slotGroups(view) {
    if (snackView(view) === 'combined') {
      return ['breakfast', 'lunch', 'dinner'].map(function (s) { return { key: s, label: SLOT_LABELS[s], slots: [s], saveAs: s }; })
        .concat([{ key: 'snacks', label: 'Snacks', slots: SNACK_SLOTS.slice(), saveAs: 'pm_snack' }]);
    }
    return SLOTS.map(function (s) { return { key: s, label: SLOT_LABELS[s], slots: [s], saveAs: s }; });
  }
  // The group showing a slot (or a group key) in this view; null when unknown. 'snacks' in
  // Separate is PM snack, where Combined saves snacks.
  function groupForSlot(slot, view) {
    if (slot === 'snacks' && snackView(view) === 'separate') slot = 'pm_snack';
    return slotGroups(view).filter(function (g) { return g.key === slot || g.slots.indexOf(slot) !== -1; })[0] || null;
  }
  // A day's entries by group, in the view's order: [{ group, rows }]. Within a group, rows follow
  // the slot order, then created_at.
  function dayGroups(entries, iso, view) {
    var bySlot = entriesForDay(entries, iso);
    return slotGroups(view).map(function (g) {
      return { group: g, rows: g.slots.reduce(function (a, s) { return a.concat(bySlot[s]); }, []) };
    });
  }
  // Slots that count as "this meal" when ranking: opts.slots, or the one opts.slot.
  function matchSlots(opts) {
    if (opts.slots) return opts.slots;
    return opts.slot ? [opts.slot] : [];
  }

  /* ---------- nutrients ---------- */
  // Keys match the paste format. Order is the display order.
  // Display order: protein, carbs, fiber, sugars, fat, saturated fat, cholesterol, sodium, then the rest.
  var NUTRIENTS = [
    { key: 'protein_g', label: 'Protein', unit: 'g' },
    { key: 'carbs_g', label: 'Carbs', unit: 'g' },
    { key: 'fiber_g', label: 'Fiber', unit: 'g' },
    { key: 'sugars_g', label: 'Sugars', unit: 'g' },
    { key: 'fat_g', label: 'Fat', unit: 'g' },
    { key: 'sat_fat_g', label: 'Saturated fat', unit: 'g' },
    { key: 'cholesterol_mg', label: 'Cholesterol', unit: 'mg' },
    { key: 'sodium_mg', label: 'Sodium', unit: 'mg' },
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

  /* ---------- amounts ----------
     `food.units` holds other units as { unit, factor } (1 unit = factor base units), plus the
     amounts as typed, { qty, base } (qty of the unit = base of the main unit, factor = base / qty),
     so "30 g = 2 tbsp" reads the same next time. qty and base are for showing only. A unit that was
     renamed or replaced stays on the food as a hidden unit { unit, factor, renamed_to }, so entries,
     combos, recipes and baskets that still use the old name keep working. Hidden units are never
     listed; they show as the name they point to, and take that unit's factor. */
  function findUnit(food, unit) {
    var list = (food.units || []).filter(function (x) { return x && x.unit === unit; });
    return list.filter(function (x) { return !x.renamed_to; })[0] || list[0] || null;
  }
  // How many base units one `unit` is. 1 for the base unit; null if the food has no such unit.
  function unitFactor(food, unit, depth) {
    if (!unit || unit === food.base_unit) return 1;
    var u = findUnit(food, unit);
    if (!u) return null;
    if (u.renamed_to && (depth || 0) < 8) {
      var t = unitFactor(food, u.renamed_to, (depth || 0) + 1);
      if (t !== null) return t;
    }
    return isNum(u.factor) && u.factor > 0 ? u.factor : null;
  }
  // The name a unit has now: a hidden unit's newest name, otherwise the unit itself.
  function currentUnit(food, unit) {
    var u = unit;
    for (var i = 0; i < 8 && food && u !== food.base_unit; i++) {
      var x = findUnit(food, u);
      if (!x || !x.renamed_to) break;
      u = x.renamed_to;
    }
    return food && (u === food.base_unit || (findUnit(food, u) && !findUnit(food, u).renamed_to)) ? u : unit;
  }
  // Calories in one `unit` of a food, or null if the unit is unknown.
  function calPerUnit(food, unit) {
    var f = unitFactor(food, unit);
    return f === null || !isNum(food.calories) || !(food.base_qty > 0) ? null : food.calories * f / food.base_qty;
  }
  // Two calories-per-unit values count as the same unit when both are above 0 and within 1%.
  function sameCal(a, b) { return isNum(a) && isNum(b) && a > 0 && b > 0 && Math.abs(a - b) <= 0.01 * Math.max(a, b); }
  function round3(v) { return Math.round(v * 1000) / 1000; }
  function round6(v) { return Math.round(v * 1e6) / 1e6; }
  // Removes float noise: snaps to 12 significant figures only when that changes the value by
  // float-noise amounts (110.25000000000001 -> 110.25); anything else keeps full precision. So a
  // multiply then divide (rescaling there and back) returns the original numbers.
  function tidy(v) {
    if (!isNum(v) || v === 0) return v;
    var r = Number(v.toPrecision(12));
    return Math.abs(r - v) <= 1e-13 * Math.abs(v) ? r : v;
  }

  // True when a unit carries typed amounts that agree with its factor.
  function hasPair(u) {
    return !!u && isNum(u.qty) && u.qty > 0 && isNum(u.base) && u.base > 0 && isNum(u.factor) && u.factor > 0 &&
      Math.abs(u.base / u.qty - u.factor) <= 1e-9 * u.factor;
  }
  // The amounts an other-unit row shows: { qty, base } meaning qty of the unit = base main units.
  // Units saved without them: 1 unit = factor when the factor is 1 or more, else 1/factor = 1.
  function unitPair(u) {
    if (hasPair(u)) return { qty: u.qty, base: u.base };
    if (!u || !isNum(u.factor) || !(u.factor > 0)) return { qty: 1, base: null };
    return u.factor >= 1 ? { qty: 1, base: u.factor } : { qty: tidy(1 / u.factor), base: 1 };
  }
  // A visible unit from typed amounts: factor = base / qty, unrounded.
  function unitFromPair(unit, qty, base) { return { unit: unit, factor: base / qty, qty: qty, base: base }; }
  // A visible unit as stored: name and factor, plus its typed amounts when they agree with the factor.
  function visibleUnit(u) {
    var v = { unit: u.unit, factor: u.factor };
    if (hasPair(u)) { v.qty = u.qty; v.base = u.base; }
    return v;
  }
  // A visible unit whose factor is multiplied by k (the main unit changed). Typed amounts follow:
  // the unit amount stays and the main amount is converted.
  function convertUnit(u, k) {
    if (hasPair(u)) { var b = tidy(u.base * k); return unitFromPair(u.unit, u.qty, b); }
    return { unit: u.unit, factor: tidy(u.factor * k) };
  }

  // Tidy a food's units: visible units first (no duplicates, not the base unit), then hidden ones.
  // A hidden unit whose name is visible again is dropped; the rest point at the newest visible
  // name (following older renames) and carry that unit's factor.
  function normalizeUnits(baseUnit, units) {
    var visible = [], names = {}, hidden = [], seenHidden = {};
    names[baseUnit] = true;
    (units || []).forEach(function (u) {
      if (!u || !u.unit || u.renamed_to) return;
      if (names[u.unit]) return;
      names[u.unit] = true; visible.push(visibleUnit(u));
    });
    var byName = {};
    (units || []).forEach(function (u) { if (u && u.unit && u.renamed_to && !byName[u.unit]) byName[u.unit] = u; });
    (units || []).forEach(function (u) {
      if (!u || !u.unit || !u.renamed_to || names[u.unit] || seenHidden[u.unit]) return;
      seenHidden[u.unit] = true;
      var t = u.renamed_to;
      for (var i = 0; i < 8 && !names[t] && byName[t]; i++) t = byName[t].renamed_to;
      if (!names[t]) { hidden.push({ unit: u.unit, factor: u.factor, renamed_to: u.renamed_to }); return; }
      var tf = t === baseUnit ? 1 : visible.filter(function (v) { return v.unit === t; })[0].factor;
      hidden.push({ unit: u.unit, factor: tf, renamed_to: t });
    });
    return visible.concat(hidden);
  }

  /* Where each unit of a food is used: { unit: { entries, combos, recipes, basket, last } }, where
     `last` is the most recent live entry with that unit. d = { entries, combos, foods, basket }. */
  function unitUses(foodId, d) {
    var out = {};
    function bump(unit, key) {
      var u = out[unit] || (out[unit] = { entries: 0, combos: 0, recipes: 0, basket: 0, last: null });
      u[key]++; return u;
    }
    (d.entries || []).forEach(function (e) {
      if (e.deleted_at || e.food_id !== foodId) return;
      var u = bump(e.unit, 'entries'), b = u.last;
      if (!b || e.log_date > b.log_date || (e.log_date === b.log_date && byCreated(e, b) > 0)) u.last = e;
    });
    live(d.combos || []).forEach(function (c) { (c.items || []).forEach(function (it) { if (it.food_id === foodId) bump(it.unit, 'combos'); }); });
    live(d.foods || []).forEach(function (f) {
      if (f.recipe) (f.recipe.items || []).forEach(function (it) { if (it.food_id === foodId) bump(it.unit, 'recipes'); });
    });
    ((d.basket && d.basket.items) || []).forEach(function (it) { if (it.food_id === foodId) bump(it.unit, 'basket'); });
    return out;
  }
  function addUses(a, b) { return { entries: a.entries + b.entries, combos: a.combos + b.combos, recipes: a.recipes + b.recipes, basket: a.basket + b.basket }; }
  function noUses() { return { entries: 0, combos: 0, recipes: 0, basket: 0 }; }
  function usedAny(u) { return u.entries + u.combos + u.recipes + u.basket > 0; }

  function unitQuestion(from, to, kind, oldCPU, newCPU, uses) {
    return { from: from, to: to, kind: kind, oldCPU: oldCPU, newCPU: newCPU, uses: uses,
      suggest: oldCPU > 0 && newCPU > 0 ? round3(oldCPU / newCPU) : null };
  }

  /* Saving a food whose units changed. `old` is the saved food; `draft` has the new fields, with
     `units` as the visible rows { unit, factor, orig } (orig: the name the row had when the form
     opened). opts.uses comes from unitUses(); opts.answers maps an old unit to { same: true } or
     { factor: n, qty, base } (1 old unit = n of the new unit; qty and base as typed, optional).
     draft.hidden, when given, replaces the food's hidden units (Rescale converts them).
     Each visible unit the food loses (the main unit changed, or another unit renamed or removed):
       - not used anywhere: dropped;
       - same calories per unit as its replacement: kept as a hidden unit pointing to it;
       - otherwise answered: "same" makes it hidden, a factor keeps it as a visible unit (and if it
         was the main unit, the other units' factors are converted, except ones edited in this save);
       - otherwise returns { ask: question } for the first one, so the app can ask and call again.
     Returns { food } when everything is settled. */
  function planUnits(old, draft, opts) {
    opts = opts || {};
    var uses = opts.uses || {}, answers = opts.answers || {};
    var oldHidden = draft.hidden || (old.units || []).filter(function (u) { return u && u.renamed_to; });
    var oldFactor = {};
    (old.units || []).forEach(function (u) { if (u && !u.renamed_to) oldFactor[u.unit] = u.factor; });
    var rows = (draft.units || []).map(function (r) { return Object.assign(visibleUnit(r), { orig: r.orig || null }); });
    rows.forEach(function (r) { r.edited = !(r.orig && oldFactor.hasOwnProperty(r.orig) && oldFactor[r.orig] === r.factor); });
    var added = [], aliases = [], dropped = {};
    var fields = {};
    Object.keys(draft).forEach(function (k) { if (k !== 'units' && k !== 'hidden') fields[k] = draft[k]; });
    function work() {
      return Object.assign({}, old, fields, { units: rows.map(visibleUnit).concat(added, oldHidden, aliases) });
    }
    function names() {
      var n = {}; n[draft.base_unit] = true;
      rows.concat(added).forEach(function (r) { n[r.unit] = true; });
      return n;
    }
    function usesOf(U) {
      var t = noUses();
      Object.keys(uses).forEach(function (raw) { if (currentUnit(old, raw) === U) t = addUses(t, uses[raw]); });
      return t;
    }
    // Settles one lost unit; returns a question if it needs an answer.
    function settle(U, to, kind) {
      var u = usesOf(U);
      if (!usedAny(u)) { dropped[U] = true; return null; }
      var w = work(), q = unitQuestion(U, to, kind, calPerUnit(old, U), calPerUnit(w, to), u);
      var a = answers[U];
      if (sameCal(q.oldCPU, q.newCPU) || (a && a.same)) {
        aliases.push({ unit: U, factor: unitFactor(w, to), renamed_to: to });
        return null;
      }
      if (a && a.factor > 0) {
        added.push(answeredUnit(U, a, unitFactor(w, to)));
        if (kind === 'main') rows.forEach(function (r, i) { if (!r.edited) rows[i] = Object.assign(convertUnit(r, a.factor), { orig: r.orig, edited: false }); });
        return null;
      }
      return q;
    }
    var q;
    if (!names()[old.base_unit]) {
      q = settle(old.base_unit, draft.base_unit, 'main');
      if (q) return { ask: q };
    }
    var lost = unitsOf(old).slice(1).filter(function (U) { return !names()[U]; });
    for (var i = 0; i < lost.length; i++) {
      var U = lost[i], row = rows.filter(function (r) { return r.orig === U; })[0];
      q = settle(U, row ? row.unit : draft.base_unit, row ? 'rename' : 'removed');
      if (q) return { ask: q };
    }
    // Hidden units that only led to a dropped (unused) unit go with it.
    var keepHidden = oldHidden.filter(function (h) { return !dropped[currentUnit(old, h.unit)]; });
    var units = normalizeUnits(draft.base_unit, rows.map(visibleUnit).concat(added, keepHidden, aliases));
    return { food: Object.assign({}, old, fields, { units: units }) };
  }

  // The unit kept from an answer "qty old = base new", where 1 new unit = tf main units.
  function answeredUnit(U, a, tf) {
    if (tf === 1 && a.qty > 0 && a.base > 0) return unitFromPair(U, a.qty, a.base);
    return { unit: U, factor: round6(a.factor * tf) };
  }
  // Apply an answer to a repair question (from unitRepairs) to a food.
  function answerUnit(food, q, ans) {
    var f = unitFactor(food, q.to);
    if (f === null) return food;
    var add = ans && ans.same ? { unit: q.from, factor: f, renamed_to: q.to } : answeredUnit(q.from, ans, f);
    return Object.assign({}, food, { units: normalizeUnits(food.base_unit, (food.units || []).concat([add])) });
  }

  /* Foods edited before hidden units existed have lost units that entries, combos, recipes or the
     basket still use. For each such unit: calories per unit from its most recent entry; if that
     matches one of the food's units (main unit first) within 1%, it becomes a hidden unit pointing
     there (`fixed`); otherwise a question is returned (`ask`). Only foods change. Safe to rerun.
     onlyId limits the check to one food. */
  function unitRepairs(d, onlyId) {
    var fixed = [], ask = [];
    live(d.foods || []).forEach(function (food) {
      if (onlyId && food.id !== onlyId) return;
      var uses = unitUses(food.id, d), add = [], qs = [];
      Object.keys(uses).forEach(function (u) {
        if (unitFactor(food, u) !== null) return;
        var last = uses[u].last, cpu = last && last.qty > 0 && isNum(last.calories) ? last.calories / last.qty : null;
        var match = unitsOf(food).filter(function (V) { return sameCal(cpu, calPerUnit(food, V)); })[0];
        if (match) { add.push({ unit: u, factor: unitFactor(food, match), renamed_to: match }); return; }
        var c = uses[u];
        qs.push(unitQuestion(u, food.base_unit, 'repair', cpu, calPerUnit(food, food.base_unit), { entries: c.entries, combos: c.combos, recipes: c.recipes, basket: c.basket }));
      });
      var f = food;
      if (add.length) { f = Object.assign({}, food, { units: normalizeUnits(food.base_unit, (food.units || []).concat(add)) }); fixed.push(f); }
      qs.forEach(function (q) { q.food = f; ask.push(q); });
    });
    return { fixed: fixed, ask: ask };
  }

  /* ---------- rescale: the same food shown per a different amount ----------
     The amount and unit logged most often for a food (ties: the most recent), as
     { qty, unit } with the unit's current name; null if never logged or that unit is gone. */
  function usualAmount(entries, food) {
    var by = {}, best = null;
    function later(a, b) { return a.log_date > b.log_date || (a.log_date === b.log_date && byCreated(a, b) > 0); }
    entries.forEach(function (e) {
      if (e.deleted_at || e.food_id !== food.id || !(e.qty > 0)) return;
      var u = currentUnit(food, e.unit), k = e.qty + '|' + u;
      var s = by[k] || (by[k] = { qty: e.qty, unit: u, n: 0, last: e });
      s.n++;
      if (later(e, s.last)) s.last = e;
    });
    Object.keys(by).forEach(function (k) {
      var s = by[k];
      if (!best || s.n > best.n || (s.n === best.n && later(s.last, best.last))) best = s;
    });
    return best && unitFactor(food, best.unit) !== null ? { qty: best.qty, unit: best.unit } : null;
  }
  /* The food per qty × unit, with the same nutrition per gram: { base_qty, base_unit, calories,
     nutrients, units }, or null if the unit is unknown or an amount isn't above 0. Amount,
     calories and every nutrient change by the same ratio; blanks stay blank. A different unit
     becomes the main unit: the old main unit is kept as an other unit, and every other unit's
     factor (hidden ones too) is converted, typed amounts with it. Full precision; float noise removed (tidy). */
  function rescaleFood(food, qty, unit) {
    var f = unitFactor(food, unit);
    if (f === null || !(qty > 0) || !(food.base_qty > 0)) return null;
    function scale(v) { return isNum(v) ? tidy(v * qty * f / food.base_qty) : null; }
    var nutrients = {};
    NUTRIENT_KEYS.forEach(function (k) { nutrients[k] = scale((food.nutrients || {})[k]); });
    var out = { base_qty: qty, base_unit: unit, calories: scale(food.calories), nutrients: nutrients };
    if (unit === food.base_unit) { out.units = (food.units || []).map(function (u) { return Object.assign({}, u); }); return out; }
    var nu = (food.units || []).filter(function (u) { return u && u.unit === unit && !u.renamed_to; })[0];
    var oldMain = nu && hasPair(nu) ? unitFromPair(food.base_unit, nu.base, nu.qty) : { unit: food.base_unit, factor: tidy(1 / f) };
    var units = [];
    (food.units || []).forEach(function (u) {
      if (!u || !u.unit) return;
      if (u === nu) { units.push(oldMain); return; }
      if (u.renamed_to) { units.push({ unit: u.unit, factor: isNum(u.factor) ? tidy(u.factor / f) : u.factor, renamed_to: u.renamed_to }); return; }
      units.push(hasPair(u) ? unitFromPair(u.unit, u.qty, tidy(u.base / f)) : { unit: u.unit, factor: tidy(u.factor / f) });
    });
    if (!nu) units.unshift(oldMain);
    out.units = normalizeUnits(unit, units);
    return out;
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
    foods: ['id', 'name', 'brand', 'base_qty', 'base_unit', 'calories', 'nutrients', 'units', 'source', 'archived', 'created_at', 'deleted_at', 'thumb'],
    entries: ['id', 'log_date', 'slot', 'food_id', 'food_name', 'qty', 'unit', 'calories', 'nutrients', 'created_at', 'deleted_at'],
    combos: ['id', 'name', 'items', 'created_at', 'deleted_at']
  };
  // Push order matters: an entry must point to a food that already exists on the server.
  var TABLES = ['foods', 'entries', 'combos'];
  var DEFAULTS = { brand: null, nutrients: {}, units: [], archived: false, deleted_at: null, items: [] };

  // Columns sent for one row. `recipe` goes only on recipe foods, so ordinary foods keep syncing
  // to a table that doesn't have that column yet.
  function pushColumns(table, row) {
    return table === 'foods' && row.recipe ? COLUMNS.foods.concat(['recipe']) : COLUMNS[table];
  }
  function toServerRow(table, row) {
    var out = {};
    pushColumns(table, row).forEach(function (c) {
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
      archived: false, created_at: t, updated_at: t, deleted_at: null, thumb: safeThumb(f.thumb)
    };
  }

  /* ---------- food photos ----------
     `foods.thumb` is a small square photo as a data URL (null for none). The database allows at
     most THUMB_MAX characters; only WebP, JPEG and PNG data URLs are ever shown. */
  var THUMB_MAX = 20000;
  var THUMB_SIZE = 96;
  // The thumb if it is safe to show, otherwise null.
  function safeThumb(v) {
    return typeof v === 'string' && v.length <= THUMB_MAX && /^data:image\/(webp|jpeg|png);base64,[A-Za-z0-9+\/=]+$/.test(v) ? v : null;
  }
  // Square crop from the centre of a w x h picture: { sx, sy, size }.
  function thumbCrop(w, h) {
    var size = Math.min(w, h);
    return { sx: Math.round((w - size) / 2), sy: Math.round((h - size) / 2), size: size };
  }
  // Encodes at quality 0.7, then lower, until the data URL fits. `encode(type, quality)` returns a
  // data URL; WebP is used when the browser can make it (it says so by returning a WebP URL),
  // otherwise JPEG. Returns null if nothing fits.
  function pickThumb(encode) {
    var type = /^data:image\/webp/.test(encode('image/webp', 0.7)) ? 'image/webp' : 'image/jpeg';
    for (var q = 0.7; q > 0.05; q = Math.round((q - 0.1) * 10) / 10) {
      var url = encode(type, q);
      if (url.length <= THUMB_MAX && safeThumb(url)) return url;
    }
    return null;
  }

  /* Bulk thumbnail import: a JSON file { v: 1, items: [{ food_id, name, brand, thumb }] }.
     Foods are matched by food_id only (name and brand are only for checking). Returns
     { items, skipped }: items are { food, thumb, current, same, tick } in the file's order, ticked
     unless the food already has a photo; skipped are { food_id, name, brand, reason }.
     Throws if the file is not this format at all. */
  function planThumbImport(text, foods) {
    var data;
    try { data = typeof text === 'string' ? JSON.parse(text) : text; } catch (e) { throw new Error('it is not JSON'); }
    if (!data || typeof data !== 'object' || data.v !== 1 || !Array.isArray(data.items)) throw new Error('it is not a thumbnails file (v 1 with items)');
    var byId = {};
    live(foods).forEach(function (f) { byId[f.id] = f; });
    var items = [], skipped = [], seen = {};
    data.items.forEach(function (it) {
      it = it && typeof it === 'object' ? it : {};
      var id = typeof it.food_id === 'string' ? it.food_id : '';
      var label = { food_id: id, name: typeof it.name === 'string' ? it.name : '', brand: typeof it.brand === 'string' ? it.brand : '' };
      var food = byId[id], thumb = safeThumb(it.thumb);
      var reason = !food ? 'food not found'
        : typeof it.thumb !== 'string' || !/^data:image\/(webp|jpeg|png);/.test(it.thumb) ? 'not a WebP, JPEG or PNG image'
        : it.thumb.length > THUMB_MAX ? 'image too large (' + it.thumb.length.toLocaleString('en-US') + ' characters)'
        : !thumb ? 'image is not valid base64'
        : seen[id] ? 'listed twice' : '';
      if (reason) { skipped.push(Object.assign(label, { reason: reason })); return; }
      seen[id] = true;
      var current = safeThumb(food.thumb);
      items.push({ food: food, thumb: thumb, current: current, same: current === thumb, tick: !current });
    });
    return { items: items, skipped: skipped };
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

  // Entry order within a meal: created_at as a time (the server sends it back as "+00:00", not
  // "Z"), then id, so rows with the same time come out the same on every device.
  function byCreated(a, b) {
    var ta = Date.parse(a.created_at) || 0, tb = Date.parse(b.created_at) || 0;
    if (ta !== tb) return ta - tb;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  }

  function entriesForDay(entries, iso) {
    var bySlot = {};
    SLOTS.forEach(function (s) { bySlot[s] = []; });
    live(entries).forEach(function (e) { if (e.log_date === iso && bySlot[e.slot]) bySlot[e.slot].push(e); });
    SLOTS.forEach(function (s) { bySlot[s].sort(byCreated); });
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

  // The units to choose from: the main unit, then the other visible units (hidden ones are left out).
  function unitsOf(food) {
    return [food.base_unit].concat((food.units || []).filter(function (u) { return u && !u.renamed_to && u.unit !== food.base_unit; }).map(function (u) { return u.unit; }));
  }
  // The name to show for an entry: the food's current name, or the saved copy if the food is gone.
  function entryName(entry, foodsById) {
    var f = foodsById[entry.food_id];
    return f && f.name ? f.name : entry.food_name;
  }

  // Amount last logged for a food, or its base amount if never logged.
  function lastUsed(entries, food) {
    var best = null;
    entries.forEach(function (e) {
      if (e.deleted_at || e.food_id !== food.id) return;
      if (!best || e.log_date > best.log_date || (e.log_date === best.log_date && byCreated(e, best) > 0)) best = e;
    });
    if (best && unitFactor(food, best.unit) !== null) return { qty: best.qty, unit: currentUnit(food, best.unit) };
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

  // opts.slot (one slot) or opts.slots (several, e.g. all snacks) counts double.
  function rankFoods(foods, entries, opts) {
    opts = opts || {};
    var match = matchSlots(opts);
    var since = opts.today ? addDays(opts.today, -90) : '';
    var stat = {};
    entries.forEach(function (e) {
      if (e.deleted_at) return;
      var s = stat[e.food_id] || (stat[e.food_id] = { score: 0, last: '' });
      if (e.log_date > s.last) s.last = e.log_date;
      if (e.log_date >= since) s.score += match.indexOf(e.slot) !== -1 ? 2 : 1;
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
  // so editing an imported entry keeps its numbers consistent). Keeping the unit scales by the
  // amount alone, so an old entry can always be edited; changing the unit needs the food's factors.
  function rescaleEntry(entry, food, qty, unit) {
    unit = unit || entry.unit;
    var fOld = 1, fNew = 1;
    if (unit !== entry.unit) {
      fOld = food ? unitFactor(food, entry.unit) : null; fNew = food ? unitFactor(food, unit) : null;
    }
    if (fOld === null || fNew === null || !(qty > 0) || !(entry.qty > 0)) return null;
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

  // Each item with its food, scaled nutrition, and `problem`: why it can't be logged, or null.
  // 'missing' (food gone or deleted), 'unit' (the food has no such unit), 'amount' (not above 0).
  function basketLines(basket, foodsById) {
    return basket.items.map(function (it) {
      var food = foodsById[it.food_id] || null;
      var ok = food && !food.deleted_at, scaled = ok ? scaleFood(food, it.qty, it.unit) : null;
      var problem = !ok ? 'missing' : !scaled ? 'unit' : !(it.qty > 0) ? 'amount' : null;
      return { item: it, food: food, scaled: ok ? scaled : null, problem: problem };
    });
  }

  // One base time, plus each item's position in ms, so the meal keeps the basket's order.
  function basketToEntries(basket, foodsById, newId, now) {
    var base = Date.parse(now || nowISO());
    return basket.items.map(function (it, i) {
      var e = makeEntry(newId(), foodsById[it.food_id], it.qty, it.unit, basket.date, basket.slot, now);
      e.created_at = new Date(base + i).toISOString();
      return e;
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

  /* ---------- paste a food (format in misc/paste-format.md) ---------- */
  var PASTE_SOURCES = ['track_screenshot', 'label_photo'];
  function toNum(v) {
    if (isNum(v)) return v;
    if (typeof v === 'string' && v.trim() !== '' && isFinite(Number(v))) return Number(v);
    return null;
  }
  function toText(v) { return typeof v === 'string' && v.trim() ? v.trim() : null; }
  // Reads the Food label reader's JSON, with or without code fences. Returns
  // { error } when it isn't JSON, otherwise { food, notes, missing, count, warning }:
  // `food` has makeFood's fields with blanks (null) for anything missing, `missing` names the
  // required form fields left blank, and `count` is how many foods were pasted (the first is used).
  function parsePasteFood(text) {
    text = String(text || '').trim();
    if (!text) return { error: 'Nothing to read' };
    var blocks = [], re = /```[a-zA-Z]*\s*([\s\S]*?)```/g, m;
    while ((m = re.exec(text))) blocks.push(m[1].trim());
    if (!blocks.length) blocks = [text];
    var data = null;
    try { data = JSON.parse(blocks[0]); } catch (e) {
      var a = blocks[0].indexOf('{'), b = blocks[0].lastIndexOf('}');
      if (a !== -1 && b > a) { try { data = JSON.parse(blocks[0].slice(a, b + 1)); } catch (e2) { data = null; } }
    }
    var count = blocks.length;
    if (Array.isArray(data)) { count = Math.max(count, data.length); data = data[0]; }
    if (!data || typeof data !== 'object') return { error: 'That isn’t valid JSON' };
    var qty = toNum(data.serving_qty), altQty = toNum(data.alt_qty);
    var unit = toText(data.serving_unit), altUnit = toText(data.alt_unit);
    var nutrients = {};
    NUTRIENT_KEYS.forEach(function (k) { nutrients[k] = toNum(data[k]); });
    // v2: a units list of { qty, unit, equals } ("qty unit = equals serving_unit"); v1: alt_qty/alt_unit.
    // Skip the serving unit itself and later duplicates (case and spacing ignored).
    var units = [], seen = {};
    var addUnit = function (name, q, base) {
      var key = String(name || '').trim().toLowerCase();
      if (!(q > 0) || !(base > 0) || !name || seen[key]) return;
      seen[key] = true;
      units.push(unitFromPair(name, q, base));
    };
    seen[String(unit || '').trim().toLowerCase()] = true;
    if (Array.isArray(data.units)) data.units.forEach(function (u) {
      if (u && typeof u === 'object') addUnit(toText(u.unit), toNum(u.qty), toNum(u.equals));
    });
    addUnit(altUnit, altQty, qty);
    var food = {
      name: toText(data.name), brand: toText(data.brand), base_qty: qty > 0 ? qty : null, base_unit: unit,
      calories: toNum(data.calories), nutrients: nutrients, units: units,
      source: PASTE_SOURCES.indexOf(data.source) !== -1 ? data.source : 'manual'
    };
    var missing = [];
    if (!food.name) missing.push('name');
    if (food.base_qty === null) missing.push('amount');
    if (!food.base_unit) missing.push('unit');
    if (food.calories === null || food.calories < 0) { food.calories = null; missing.push('calories'); }
    return { food: food, notes: toText(data.notes), missing: missing, count: count,
      warning: data.v === 1 || data.v === 2 ? null : 'This doesn’t say "v": 1 or "v": 2, so check every field' };
  }

  // A live food with the same name and brand (case and spacing ignored), or null.
  function sameFood(foods, name, brand, exceptId) {
    var k = function (s) { return String(s || '').trim().toLowerCase().replace(/\s+/g, ' '); };
    return foods.filter(function (f) {
      return !f.deleted_at && f.id !== exceptId && k(f.name) === k(name) && k(f.brand) === k(brand);
    })[0] || null;
  }

  /* ---------- export ---------- */
  // JSON backup: every row, including archived and deleted ones, so nothing is lost.
  function exportBackup(data, now) {
    return { app: 'food-log', v: 1, exported_at: now || nowISO(), foods: data.foods, entries: data.entries, combos: data.combos || [] };
  }
  function csvCell(v) {
    if (v === null || v === undefined) return '';
    var s = String(v);
    return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }
  // CSV of live entries, oldest first, in meal order; blank cells for missing nutrients.
  function entriesCSV(entries, foods) {
    var brand = {}, by = {};
    foods.forEach(function (f) { brand[f.id] = f.brand; by[f.id] = f; });
    var head = ['Date', 'Meal', 'Food', 'Brand', 'Amount', 'Unit', 'Calories'].concat(NUTRIENTS.map(function (n) { return n.label + ' (' + n.unit + ')'; }));
    var rows = live(entries).sort(function (a, b) {
      if (a.log_date !== b.log_date) return a.log_date < b.log_date ? -1 : 1;
      var sa = SLOTS.indexOf(a.slot), sb = SLOTS.indexOf(b.slot);
      if (sa !== sb) return sa - sb;
      return byCreated(a, b);
    }).map(function (e) {
      var n = e.nutrients || {};
      return [e.log_date, SLOT_LABELS[e.slot], entryName(e, by), brand[e.food_id], e.qty, currentUnit(by[e.food_id], e.unit), round2(e.calories)]
        .concat(NUTRIENT_KEYS.map(function (k) { return isNum(n[k]) ? round2(n[k]) : null; }));
    });
    return [head].concat(rows).map(function (r) { return r.map(csvCell).join(','); }).join('\r\n') + '\r\n';
  }
  function round2(v) { return Math.round(v * 100) / 100; }

  /* ---------- trends (rules in misc/screens.md) ---------- */
  // Whole days from a to b (b - a), safe across daylight-saving changes.
  function daysBetween(a, b) {
    var x = a.split('-').map(Number), y = b.split('-').map(Number);
    return Math.round((Date.UTC(y[0], y[1] - 1, y[2]) - Date.UTC(x[0], x[1] - 1, x[2])) / 864e5);
  }
  function weekStart(iso) { return addDays(iso, -((parseISODate(iso).getDay() + 6) % 7)); } // weeks start on Monday
  var TREND_RANGES = [['7', '7 days'], ['30', '30 days'], ['90', '90 days'], ['all', 'All'], ['custom', 'Custom']];
  // { from, to, span } for a range kind. Ranges end yesterday: today is usually incomplete.
  // 'all' starts at the first logged day; 'custom' uses custom.from/to, capped at yesterday.
  function trendRange(kind, today, entries, custom) {
    var to = addDays(today, -1), from;
    if (kind === 'all') {
      from = to;
      entries.forEach(function (e) { if (!e.deleted_at && e.log_date < from) from = e.log_date; });
    } else if (kind === 'custom' && custom && custom.from && custom.to) {
      var a = custom.from < custom.to ? custom.from : custom.to, b = custom.from < custom.to ? custom.to : custom.from;
      from = a; if (b < to) to = b;
    } else {
      from = addDays(today, -(parseInt(kind, 10) || 7));
    }
    return { from: from, to: to, span: from > to ? 0 : daysBetween(from, to) + 1 };
  }
  // Per logged day in [from, to]: { value, known, of } for 'calories' or a nutrient key.
  // `known` counts entries with a value, so a day can be partial; missing values are never 0.
  function dailyValues(entries, key, from, to) {
    var out = {};
    entries.forEach(function (e) {
      if (e.deleted_at || e.log_date < from || e.log_date > to) return;
      var d = out[e.log_date] || (out[e.log_date] = { value: 0, known: 0, of: 0 });
      var v = key === 'calories' ? e.calories : (e.nutrients || {})[key];
      d.of++;
      if (isNum(v)) { d.value += v; d.known++; }
    });
    return out;
  }
  // Average per day over the days that have a value. `days` counts them; known/of count entries.
  function averageOf(daily, dates) {
    var sum = 0, days = 0, known = 0, of = 0;
    dates.forEach(function (d) {
      var x = daily[d]; if (!x) return;
      known += x.known; of += x.of;
      if (x.known) { sum += x.value; days++; }
    });
    return { average: days ? sum / days : null, days: days, known: known, of: of, partial: known < of };
  }
  function trendSummary(entries, key, range) {
    var daily = dailyValues(entries, key, range.from, range.to);
    var r = averageOf(daily, Object.keys(daily));
    r.span = range.span; r.logged = Object.keys(daily).length;
    return r;
  }
  // Monday-to-Sunday weeks covering the range, oldest first. Weeks with nothing logged have
  // average null, so the chart leaves a gap. Each week lists its logged days with their values.
  function weeklyTrend(entries, key, range) {
    if (range.from > range.to) return [];
    var daily = dailyValues(entries, key, range.from, range.to), weeks = [];
    for (var w = weekStart(range.from); w <= range.to; w = addDays(w, 7)) {
      var dates = [];
      for (var i = 0; i < 7; i++) { var d = addDays(w, i); if (d >= range.from && d <= range.to && daily[d]) dates.push(d); }
      var a = averageOf(daily, dates);
      a.start = w; a.end = addDays(w, 6);
      a.days = dates.map(function (d) { return { date: d, value: daily[d].known ? daily[d].value : null, known: daily[d].known, of: daily[d].of }; });
      a.count = a.days.filter(function (d) { return d.known; }).length;
      weeks.push(a);
    }
    return weeks;
  }
  function weekLabel(start, today) {
    var a = parseISODate(start), b = parseISODate(addDays(start, 6));
    var s = MONTHS[a.getMonth()] + ' ' + a.getDate() + '–' + (a.getMonth() === b.getMonth() ? '' : MONTHS[b.getMonth()] + ' ') + b.getDate();
    var y = parseISODate(today).getFullYear();
    return a.getFullYear() === y && b.getFullYear() === y ? s : s + ', ' + b.getFullYear();
  }

  /* ---------- combos (plan in misc/combos-and-recipes.md) ----------
     A combo is { id, name, items: [{ food_id, qty, unit }] }. Logging one puts each food in the basket. */
  function idSet(items) {
    var seen = {}, out = [];
    items.forEach(function (it) { if (!seen[it.food_id]) { seen[it.food_id] = true; out.push(it.food_id); } });
    return out.sort();
  }
  function comboKey(items) { return idSet(items).join(','); }
  function containsAll(set, ids) { return ids.every(function (id) { return set[id]; }); }

  // Each meal (date + slot) with the set of foods in it, oldest entry first.
  function mealsOf(entries) {
    var byKey = {}, out = [];
    live(entries).forEach(function (e) {
      var k = e.log_date + '|' + e.slot, m = byKey[k];
      if (!m) { m = byKey[k] = { date: e.log_date, slot: e.slot, entries: [], set: {} }; out.push(m); }
      m.entries.push(e); m.set[e.food_id] = true;
    });
    out.forEach(function (m) { m.entries.sort(byCreated); });
    return out;
  }

  // "banana + Organic Plain Yogurt", or "Kale salad + 3 more".
  function comboName(items, foodsById) {
    var names = [], seen = {};
    items.forEach(function (it) { if (!seen[it.food_id]) { seen[it.food_id] = true; var f = foodsById[it.food_id]; names.push(f ? f.name : 'Missing food'); } });
    if (names.length <= 2) return names.join(' + ');
    return names[0] + ' + ' + (names.length - 1) + ' more';
  }

  // Groups of foods logged together in at least `min` meals (default 3). A group is kept only when
  // no larger group has the same count, so a four-food kit shows once instead of as six pairs.
  // Each: { key, food_ids, count, slot (the usual meal), last (date), items (amounts from the latest meal) }.
  // Most meals first, then bigger groups.
  function commonCombos(entries, opts) {
    var min = (opts && opts.min) || 3;
    var meals = mealsOf(entries), foodMeals = {};
    meals.forEach(function (m) { Object.keys(m.set).forEach(function (id) { foodMeals[id] = (foodMeals[id] || 0) + 1; }); });
    // Only foods seen in enough meals can be in a group; identical meals are counted together.
    var sets = {}, uniq = [];
    meals.forEach(function (m) {
      var ids = Object.keys(m.set).filter(function (id) { return foodMeals[id] >= min; }).sort();
      if (ids.length < 2) return;
      var k = ids.join(',');
      if (!sets[k]) { sets[k] = { ids: ids, has: {}, n: 0 }; ids.forEach(function (id) { sets[k].has[id] = true; }); uniq.push(sets[k]); }
      sets[k].n++;
    });
    var cand = {};
    uniq.forEach(function (s, i) {
      if (s.n >= 2) cand[s.ids.join(',')] = s.ids;
      for (var j = i + 1; j < uniq.length; j++) {
        var common = s.ids.filter(function (id) { return uniq[j].has[id]; });
        if (common.length >= 2) cand[common.join(',')] = common;
      }
    });
    var groups = Object.keys(cand).map(function (k) {
      var ids = cand[k], n = 0;
      uniq.forEach(function (s) { if (containsAll(s.has, ids)) n += s.n; });
      return { key: k, food_ids: ids, count: n };
    }).filter(function (g) { return g.count >= min; });
    groups = groups.filter(function (g) {
      return !groups.some(function (h) {
        if (h === g || h.count !== g.count || h.food_ids.length <= g.food_ids.length) return false;
        var has = {}; h.food_ids.forEach(function (id) { has[id] = true; });
        return containsAll(has, g.food_ids);
      });
    });
    groups.forEach(function (g) {
      var slots = {}, latest = null;
      meals.forEach(function (m) {
        if (!containsAll(m.set, g.food_ids)) return;
        slots[m.slot] = (slots[m.slot] || 0) + 1;
        if (!latest || m.date > latest.date) latest = m;
      });
      g.slot = SLOTS.reduce(function (best, s) { return (slots[s] || 0) > (slots[best] || 0) ? s : best; }, SLOTS[0]);
      g.last = latest.date;
      var inGroup = {}; g.food_ids.forEach(function (id) { inGroup[id] = true; });
      g.items = latest.entries.filter(function (e) { return inGroup[e.food_id]; }).map(function (e) { return { food_id: e.food_id, qty: e.qty, unit: e.unit }; });
    });
    return groups.sort(function (a, b) {
      return b.count - a.count || b.food_ids.length - a.food_ids.length || (b.last > a.last ? 1 : b.last < a.last ? -1 : 0);
    });
  }

  // Saved combos for a list: those whose foods were all logged together most often first (in the
  // last 90 days when `today` is given, with meals in `slot` or `slots` counting double), then by name.
  // `query` filters by words in the name.
  function rankCombos(combos, entries, opts) {
    opts = opts || {};
    var match = matchSlots(opts);
    var since = opts.today ? addDays(opts.today, -90) : '';
    var meals = mealsOf(entries).filter(function (m) { return m.date >= since; });
    var words = (opts.query || '').toLowerCase().split(/\s+/).filter(Boolean);
    return live(combos).filter(function (c) {
      var hay = c.name.toLowerCase();
      return words.every(function (w) { return hay.indexOf(w) !== -1; });
    }).map(function (c) {
      var ids = idSet(c.items || []), score = 0;
      if (ids.length) meals.forEach(function (m) { if (containsAll(m.set, ids)) score += match.indexOf(m.slot) !== -1 ? 2 : 1; });
      return { combo: c, score: score };
    }).sort(function (a, b) { return b.score - a.score || byName(a.combo, b.combo); })
      .map(function (x) { return x.combo; });
  }

  function makeCombo(id, name, items, now) {
    var t = now || nowISO();
    return { id: id, name: String(name).trim(), items: items.map(function (it) { return { food_id: it.food_id, qty: it.qty, unit: it.unit }; }),
      created_at: t, updated_at: t, deleted_at: null };
  }
  // A live combo with this name (ignoring case and spacing), if any.
  function comboNamed(combos, name, exceptId) {
    var norm = function (s) { return String(s || '').trim().replace(/\s+/g, ' ').toLowerCase(); };
    return live(combos).filter(function (c) { return c.id !== exceptId && norm(c.name) === norm(name); })[0] || null;
  }

  /* ---------- recipes ----------
     A recipe is a food with `recipe: { servings, items: [{ food_id, qty, unit }] }`. Its base amount
     is 1 serving and its calories and nutrients are per serving, worked out on save, so logging,
     search and Trends treat it like any other food. */
  var WHOLE_RECIPE = 'whole recipe';
  function round4(v) { return Math.round(v * 10000) / 10000; }

  // Per-serving totals. A nutrient is the sum over the ingredients that have it (known/of says how
  // many), and null only when none do. `ok` is false when an ingredient or its unit is missing.
  function recipeTotals(recipe, foodsById) {
    var servings = recipe && recipe.servings > 0 ? recipe.servings : 1;
    var lines = ((recipe && recipe.items) || []).map(function (it) {
      var food = foodsById[it.food_id];
      return { item: it, food: food || null, scaled: food && it.qty > 0 ? scaleFood(food, it.qty, it.unit) : null };
    });
    var good = lines.filter(function (l) { return l.scaled; });
    var sum = sumNutrition(good.map(function (l) { return l.scaled; }));
    var nutrients = {}, known = {};
    NUTRIENT_KEYS.forEach(function (k) {
      var t = sum.nutrients[k];
      nutrients[k] = t.known ? round4(t.value / servings) : null;
      known[k] = { known: t.known, of: lines.length };
    });
    return { servings: servings, lines: lines, ok: lines.length > 0 && good.length === lines.length,
      whole: sum.calories, calories: round4(sum.calories / servings), nutrients: nutrients, known: known };
  }

  // The food row for a recipe: `food` is the existing row (or a new one from makeFood).
  function recipeFood(food, recipe, foodsById) {
    var r = { servings: recipe.servings, items: recipe.items.map(function (it) { return { food_id: it.food_id, qty: it.qty, unit: it.unit }; }) };
    var t = recipeTotals(r, foodsById);
    return Object.assign({}, food, {
      base_qty: 1, base_unit: 'serving', calories: t.calories, nutrients: t.nutrients,
      // Units kept from the food (a unit it had before it became a recipe, hidden renamed units).
      units: [{ unit: WHOLE_RECIPE, factor: r.servings }].concat((food.units || []).filter(function (u) { return u && u.unit !== WHOLE_RECIPE; })),
      recipe: r
    });
  }

  // Recipes that use `foodId`, recalculated from `foods` (which already holds the changed food).
  // { rows, stuck }: rows are the recipes whose numbers changed. A recipe with an ingredient that
  // can't be worked out (unknown unit, missing food) is never saved with a lower total: it is left
  // alone and listed in `stuck` as { recipe, food, unit } for each such ingredient.
  function refreshRecipes(foods, foodId) {
    var byId = {}, rows = [], stuck = [];
    foods.forEach(function (f) { byId[f.id] = f; });
    live(foods).forEach(function (f) {
      if (!f.recipe || !(f.recipe.items || []).some(function (it) { return it.food_id === foodId; })) return;
      var t = recipeTotals(f.recipe, byId);
      if (!t.ok) {
        t.lines.forEach(function (l) { if (!l.scaled) stuck.push({ recipe: f, food: l.food, unit: l.item.unit }); });
        return;
      }
      var g = recipeFood(f, f.recipe, byId);
      if (JSON.stringify([g.calories, g.nutrients]) !== JSON.stringify([f.calories, cleanNutrients(f.nutrients)])) rows.push(g);
    });
    return { rows: rows, stuck: stuck };
  }

  var api = {
    SLOTS: SLOTS, SLOT_LABELS: SLOT_LABELS, SLOT_HOURS: SLOT_HOURS, nearestSlot: nearestSlot, MEAL_GUESS: MEAL_GUESS, guessMeal: guessMeal,
    SNACK_SLOTS: SNACK_SLOTS, snackView: snackView, slotGroups: slotGroups, groupForSlot: groupForSlot, dayGroups: dayGroups,
    NUTRIENTS: NUTRIENTS, NUTRIENT_KEYS: NUTRIENT_KEYS, cleanNutrients: cleanNutrients,
    unitFactor: unitFactor, scaleFood: scaleFood, currentUnit: currentUnit, displayUnit: currentUnit, calPerUnit: calPerUnit, sameCal: sameCal,
    normalizeUnits: normalizeUnits, unitPair: unitPair, usualAmount: usualAmount, rescaleFood: rescaleFood, unitFromPair: unitFromPair, hasPair: hasPair, tidy: tidy, unitUses: unitUses, planUnits: planUnits, answerUnit: answerUnit, unitRepairs: unitRepairs, entryName: entryName, sumNutrition: sumNutrition,
    localDateISO: localDateISO, parseISODate: parseISODate, addDays: addDays, dayLabel: dayLabel, dayParts: dayParts,
    fmtCal: fmtCal, fmtQty: fmtQty,
    COLUMNS: COLUMNS, TABLES: TABLES, toServerRow: toServerRow, makeFood: makeFood, makeEntry: makeEntry,
    live: live, byCreated: byCreated, entriesForDay: entriesForDay, mealsOf: mealsOf,
    slotNow: slotNow, unitsOf: unitsOf, lastUsed: lastUsed, rankFoods: rankFoods, sortFoods: sortFoods, FOOD_SORTS: FOOD_SORTS, rescaleEntry: rescaleEntry,
    emptyBasket: emptyBasket, basketAdd: basketAdd, basketLines: basketLines, basketToEntries: basketToEntries,
    fmtAmount: fmtAmount, nutrientRows: nutrientRows,
    daysBetween: daysBetween, weekStart: weekStart, TREND_RANGES: TREND_RANGES, trendRange: trendRange, dailyValues: dailyValues,
    trendSummary: trendSummary, weeklyTrend: weeklyTrend, weekLabel: weekLabel,
    commonCombos: commonCombos, rankCombos: rankCombos, comboKey: comboKey, comboName: comboName, makeCombo: makeCombo, comboNamed: comboNamed,
    WHOLE_RECIPE: WHOLE_RECIPE, recipeTotals: recipeTotals, recipeFood: recipeFood, refreshRecipes: refreshRecipes, pushColumns: pushColumns,
    parsePasteFood: parsePasteFood, sameFood: sameFood, exportBackup: exportBackup, entriesCSV: entriesCSV,
    THUMB_MAX: THUMB_MAX, THUMB_SIZE: THUMB_SIZE, safeThumb: safeThumb, thumbCrop: thumbCrop, pickThumb: pickThumb, planThumbImport: planThumbImport,
    PULL_OVERLAP_MS: PULL_OVERLAP_MS, pullSince: pullSince, pullQuery: pullQuery
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Logic = api;
})(typeof window !== 'undefined' ? window : globalThis);
