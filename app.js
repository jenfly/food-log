/* Food Log UI. Reads and writes IndexedDB through `store`; every write calls Sync.noteLocalChange().
   Rendering is plain template strings into each panel; clicks go through one delegated handler
   keyed on data-action. All user text goes through esc(). */
(function () {
  'use strict';
  var L = window.Logic;
  var store = window.FoodDB.createStore(window.indexedDB);
  var Sync = window.SyncLib.createSync(window, store, L);
  window.Sync = Sync;

  var state = { foods: [], entries: [], combos: [] };
  var view = { tab: 'day', date: L.localDateISO(), foodQuery: '', showArchived: false, foodSort: 'used', foodsMode: 'foods' };
  // Snacks as three meals or one (device only; read before the first draw so nothing flashes).
  try { view.snacks = L.snackView(localStorage.getItem('food-log-snack-view')); } catch (e) { view.snacks = 'separate'; }
  try { var savedSort = localStorage.getItem('food-log-food-sort'); if (L.FOOD_SORTS.some(function (o) { return o[0] === savedSort; })) view.foodSort = savedSort; } catch (e) {}
  var basket = L.emptyBasket();

  var ICON = {
    left: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 18l-6-6 6-6"/></svg>',
    right: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18l6-6-6-6"/></svg>',
    search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>',
    plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
    plusCircle: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round"><circle cx="12" cy="12" r="10" stroke-width="1.8"/><path d="M12 7.5v9M7.5 12h9" stroke-width="2.4"/></svg>',
    close: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>',
    basket: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 9h18l-2 10a2 2 0 0 1-2 1.6H7A2 2 0 0 1 5 19L3 9z"/><path d="M8 9l3-5M16 9l-3-5"/></svg>',
    // Placeholder for foods without a photo: a plain bowl (drawn for this app).
    bowl: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 8h17a8.5 7 0 0 1-17 0z"/><path d="M9.5 16.5h5"/></svg>'
  };
  // Meal picker options: always the six saved slots, also in Combined, so a snack can be logged
  // (or moved) as AM, PM or late snack while all of them show under Snacks.
  function slotOptions(sel) {
    return L.SLOTS.map(function (s) { return '<option value="' + s + '"' + (s === sel ? ' selected' : '') + '>' + L.SLOT_LABELS[s] + '</option>'; }).join('');
  }
  // The Day screen group (meal) showing a slot or group key: { key, label, slots, saveAs }.
  function group(slot) { return L.groupForSlot(slot, view.snacks); }
  function slotLabel(slot) { var g = group(slot); return g ? g.label : ''; }
  // Options for a food's unit picker. A renamed (hidden) unit shows as its new name; a unit the
  // food doesn't have at all stays selected as its own option, so the picker always matches the item.
  function unitOptions(food, sel) {
    var list = L.unitsOf(food), cur = L.currentUnit(food, sel), known = list.indexOf(cur) !== -1;
    return (known ? '' : '<option value="' + esc(sel) + '" selected>' + esc(sel) + '</option>') + list.map(function (u) {
      return '<option value="' + esc(u) + '"' + (known && u === cur ? ' selected' : '') + '>' + esc(u) + '</option>';
    }).join('');
  }
  // The unit cell of a basket-style row: a picker when there is a choice (or the unit is unknown).
  function unitPick(food, unit, attr) {
    var shown = food ? L.currentUnit(food, unit) : unit;
    if (!food || (L.unitsOf(food).length < 2 && L.unitFactor(food, unit) !== null)) return esc(shown);
    return '<label class="pick"><span>' + esc(shown) + '</span><select ' + attr + ' aria-label="Unit">' + unitOptions(food, unit) + '</select></label>';
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; });
  }
  function $(id) { return document.getElementById(id); }
  function uuid() { return crypto.randomUUID(); }

  // toast(msg) or toast(msg, { label: 'Undo', fn: ... }) for a message with one action button.
  var toastTimer = null, toastAction = null;
  function toast(msg, action) {
    var t = $('toast');
    t.innerHTML = esc(msg) + (action ? '<button data-action="toast-action">' + esc(action.label) + '</button>' : '');
    toastAction = action ? action.fn : null;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.remove('show'); toastAction = null; }, action ? 6000 : 2600);
  }
  function hideToast() { clearTimeout(toastTimer); $('toast').classList.remove('show'); toastAction = null; }
  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : (many || one + 's')); }

  /* ---------- data ---------- */
  function loadAll() {
    return Promise.all(L.TABLES.map(function (t) { return store.all(t); })).then(function (r) {
      state.foods = r[0]; state.entries = r[1]; state.combos = r[2];
    });
  }
  function save(table, rows) {
    var now = new Date().toISOString();
    rows.forEach(function (r) { r.updated_at = now; });
    var byId = {};
    rows.forEach(function (r) { byId[r.id] = r; });
    state[table] = state[table].filter(function (r) { return !byId[r.id]; }).concat(rows);
    if (table === 'foods') setBasket(basket); // basket items move to a renamed unit's new name
    return store.putLocal(table, rows).then(function () { Sync.noteLocalChange(); });
  }
  function foodById(id) { return state.foods.filter(function (f) { return f.id === id; })[0]; }
  function entryById(id) { return state.entries.filter(function (e) { return e.id === id; })[0]; }
  function foodsById() { var m = {}; state.foods.forEach(function (f) { m[f.id] = f; }); return m; }
  // A day's entries in display order: all of them, or one meal (a slot or group key).
  function dayEntries(date, slot) {
    var key = slot && group(slot) ? group(slot).key : null;
    return L.dayGroups(state.entries, date, view.snacks).reduce(function (a, x) {
      return !key || x.group.key === key ? a.concat(x.rows) : a;
    }, []);
  }

  // Soft-delete entries, with undo.
  function deleteEntries(rows, what) {
    var now = new Date().toISOString();
    var before = rows.map(function (e) { return Object.assign({}, e); });
    save('entries', rows.map(function (e) { return Object.assign({}, e, { deleted_at: now }); })).then(function () {
      render();
      toast('Deleted ' + what, { label: 'Undo', fn: function () {
        save('entries', before.map(function (e) { return Object.assign({}, e, { deleted_at: null }); })).then(render);
      } });
    });
  }

  /* ---------- basket (kept in IndexedDB meta on this device; never synced) ---------- */
  // Items whose unit was renamed switch to the new name (same amount).
  function setBasket(b) {
    var by = foodsById(), changed = false;
    var items = b.items.map(function (it) {
      var f = by[it.food_id], u = f ? L.currentUnit(f, it.unit) : it.unit;
      if (u === it.unit) return it;
      changed = true; return Object.assign({}, it, { unit: u });
    });
    basket = changed ? Object.assign({}, b, { items: items }) : b;
    store.setMeta('basket', basket).catch(function () { /* keeps working in memory */ });
    var n = basket.items.length, badge = $('basket-count');
    badge.textContent = n; badge.classList.toggle('show', n > 0);
  }
  function itemsFromEntries(rows) {
    return rows.map(function (e) { return { key: uuid(), food_id: e.food_id, qty: e.qty, unit: e.unit }; });
  }
  // Copy entries into the basket and open it. From a detail sheet, the basket replaces that
  // sheet in place (same history entry), so back still closes it.
  function copyToBasket(rows) {
    setBasket(L.basketAdd(basket, itemsFromEntries(rows), { kind: 'copy', slot: rows[0].slot, today: L.localDateISO(), nowSlot: L.slotNow() }));
    openBasket();
    askBasketUnits();
  }

  /* ---------- swipe rows ----------
     Markup: <div class="swipe" data-swipe> <div class="swipe-actions">buttons</div>
             <div class="swipe-content">...</div> </div>
     touch-action: pan-y on the content leaves vertical scrolling to the browser; only a mostly
     sideways drag opens the row. One row open at a time; a tap anywhere else closes it. */
  function swipeRow(actions, content, cls, contentAttrs) {
    return '<div class="swipe' + (cls ? ' ' + cls : '') + '" data-swipe><div class="swipe-actions">' + actions +
      '</div><div class="swipe-content" ' + (contentAttrs || '') + '>' + content + '</div></div>';
  }
  function actBtn(cls, label, action, data) {
    return '<button class="' + cls + '" data-action="' + action + '" ' + data + '>' + label + '</button>';
  }
  var openSwipe = null, drag = null, swallowClick = false;
  function setSwipe(row, x, animate) {
    var c = row.querySelector('.swipe-content');
    c.classList.toggle('dragging', !animate);
    c.style.transform = x ? 'translateX(' + x + 'px)' : '';
  }
  function closeSwipe() { if (openSwipe) { setSwipe(openSwipe, 0, true); openSwipe.classList.remove('open'); openSwipe = null; } }
  document.addEventListener('pointerdown', function (ev) {
    swallowClick = false; // a swallowed tap that turned into a scroll never clicked
    var row = ev.target.closest('[data-swipe]');
    if (openSwipe && row !== openSwipe && !ev.target.closest('.swipe-actions')) { closeSwipe(); swallowClick = true; return; }
    if (!row || ev.target.closest('input, select, textarea, .swipe-actions') || (ev.pointerType === 'mouse' && ev.button !== 0)) return;
    drag = { row: row, id: ev.pointerId, x0: ev.clientX, y0: ev.clientY, base: row === openSwipe ? -row.querySelector('.swipe-actions').offsetWidth : 0, mode: null };
  });
  document.addEventListener('pointermove', function (ev) {
    if (!drag || ev.pointerId !== drag.id) return;
    var dx = ev.clientX - drag.x0, dy = ev.clientY - drag.y0;
    if (!drag.mode) {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
      drag.mode = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
      if (drag.mode === 'y') { drag = null; return; }
      if (openSwipe && openSwipe !== drag.row) closeSwipe();
      try { drag.row.setPointerCapture(ev.pointerId); } catch (e) { /* ignore */ }
    }
    var w = drag.row.querySelector('.swipe-actions').offsetWidth;
    setSwipe(drag.row, Math.max(-w, Math.min(0, drag.base + dx)), false);
  });
  function endDrag(ev) {
    if (!drag || ev.pointerId !== drag.id) return;
    var d = drag; drag = null;
    if (d.mode !== 'x') return;
    swallowClick = true;
    var w = d.row.querySelector('.swipe-actions').offsetWidth;
    var x = Math.max(-w, Math.min(0, d.base + (ev.clientX - d.x0)));
    if (x < -w / 2) { setSwipe(d.row, -w, true); d.row.classList.add('open'); openSwipe = d.row; }
    else { setSwipe(d.row, 0, true); d.row.classList.remove('open'); if (openSwipe === d.row) openSwipe = null; }
  }
  document.addEventListener('pointerup', endDrag);
  document.addEventListener('pointercancel', endDrag);

  // Drag a sheet down by its handle to close it: past 90px (or a quick flick) closes, otherwise it springs back.
  var sheetDrag = null;
  document.addEventListener('pointerdown', function (ev) {
    var g = ev.target.closest('.sheet-grab');
    if (!g || (ev.pointerType === 'mouse' && ev.button !== 0)) return;
    var sh = g.closest('.sheet');
    sheetDrag = { sheet: sh, id: ev.pointerId, y0: ev.clientY, t0: Date.now(), dy: 0 };
    sh.classList.add('dragging');
    try { g.setPointerCapture(ev.pointerId); } catch (e) { /* ignore */ }
  });
  document.addEventListener('pointermove', function (ev) {
    if (!sheetDrag || ev.pointerId !== sheetDrag.id) return;
    sheetDrag.dy = Math.max(0, ev.clientY - sheetDrag.y0);
    sheetDrag.sheet.style.transform = 'translateY(' + sheetDrag.dy + 'px)';
  });
  function endSheetDrag(ev) {
    if (!sheetDrag || ev.pointerId !== sheetDrag.id) return;
    var d = sheetDrag; sheetDrag = null;
    d.sheet.classList.remove('dragging');
    var fast = d.dy > 30 && d.dy / Math.max(1, Date.now() - d.t0) > 0.5;
    if (ev.type === 'pointerup' && (d.dy > 90 || fast)) {
      d.sheet.style.transform = 'translateY(100%)';
      setTimeout(function () { if (d.sheet.isConnected) closeSheet(); }, 160);
    } else d.sheet.style.transform = '';
  }
  document.addEventListener('pointerup', endSheetDrag);
  document.addEventListener('pointercancel', endSheetDrag);

  /* ---------- Day ---------- */
  // Compact rows like Track: a date row, the day's calories, then a shaded band per meal with
  // its entries below. Calories sit in one right-hand column all the way down.
  function itemRow(name, sub, cal, foodId) {
    return thumbHTML(foodId) + '<div class="main"><div class="n">' + esc(name) + '</div>' + (sub ? '<div class="s">' + esc(sub) + '</div>' : '') + '</div>' +
      '<div class="k">' + cal + '</div>';
  }
  /* Food photos: rows render a placeholder span, then fillThumbs() swaps in the food's photo.
     The data URL is checked (L.safeThumb) and set through img.src, never written into HTML. */
  function thumbHTML(foodId) { return '<span class="thumb" data-thumb="' + esc(foodId || '') + '">' + ICON.bowl + '</span>'; }
  function setThumb(el, url) {
    var t = L.safeThumb(url);
    if (!t) { if (el.classList.contains('photo')) { el.innerHTML = ICON.bowl; el.classList.remove('photo'); } return; }
    var img = el.querySelector('img');
    if (!img) { img = document.createElement('img'); img.alt = ''; el.replaceChildren(img); el.classList.add('photo'); }
    img.src = t;
  }
  function fillThumbs(root) {
    var by = foodsById();
    Array.prototype.forEach.call((root || document).querySelectorAll('[data-thumb]'), function (el) {
      var f = by[el.dataset.thumb]; setThumb(el, f && f.thumb);
    });
  }
  function entrySub(e, f) {
    return [f && f.brand, L.fmtQty(e.qty) + ' ' + (f ? L.currentUnit(f, e.unit) : e.unit)].filter(Boolean).join(' · ');
  }
  function renderDay() {
    var today = L.localDateISO(), parts = L.dayParts(view.date, today);
    var by = foodsById();
    var h = '<div class="daterow">' +
      '<button class="arrow" data-action="day-prev" aria-label="Previous day">' + ICON.left + '</button>' +
      '<div class="date">' + esc(parts.main) + '<small>' + esc(parts.sub) + '</small>' +
      '<input type="date" id="day-picker" value="' + view.date + '" aria-label="Pick a date"></div>' +
      '<button class="arrow" data-action="day-next" aria-label="Next day">' + ICON.right + '</button></div>' +
      '<button class="summary" data-action="day-nutrition"><b>' + L.fmtCal(L.sumNutrition(dayEntries(view.date)).calories) + '</b><span>calories</span></button>';
    L.dayGroups(state.entries, view.date, view.snacks).forEach(function (x) {
      var rows = x.rows, s = x.group.key, label = x.group.label;
      var inner = '<span class="band-name">' + label + '</span>' +
        '<button class="band-add" data-action="add-open" data-slot="' + s + '" aria-label="Add to ' + label + '">' + ICON.plusCircle + '</button>' +
        (rows.length ? '<button class="band-tot" data-action="meal-nutrition" data-slot="' + s + '">' + L.fmtCal(L.sumNutrition(rows).calories) + '</button>' : '');
      h += rows.length
        ? '<div class="band">' + swipeRow(actBtn('act-delete', 'Delete', 'meal-delete', 'data-slot="' + s + '"') + actBtn('act-copy', 'Copy', 'meal-copy', 'data-slot="' + s + '"'), inner) + '</div>'
        : '<div class="band empty">' + inner + '</div>' +
          '<button class="empty-meal" data-action="add-open" data-slot="' + s + '">No foods logged yet</button>';
      rows.forEach(function (e) {
        h += '<div class="item">' + swipeRow(actBtn('act-delete', 'Delete', 'entry-delete', 'data-id="' + esc(e.id) + '"') +
          actBtn('act-copy', 'Copy', 'entry-copy', 'data-id="' + esc(e.id) + '"'),
          itemRow(L.entryName(e, by), entrySub(e, by[e.food_id]), L.fmtCal(e.calories), e.food_id), '', 'data-action="entry-open" data-id="' + esc(e.id) + '"') + '</div>';
      });
    });
    openSwipe = null;
    $('panel-day').innerHTML = h;
    fillThumbs($('panel-day'));
  }

  /* ---------- Trends (rules in misc/screens.md) ---------- */
  // Range persists on the device; the nutrient always opens on calories.
  var trend = { range: '30', key: 'calories', custom: null };
  try { var savedRange = localStorage.getItem('food-log-trend-range'); if (L.TREND_RANGES.some(function (o) { return o[0] === savedRange; })) trend.range = savedRange; } catch (e) {}
  function trendNutrient(key) { return L.NUTRIENTS.filter(function (n) { return n.key === key; })[0]; }
  function trendFmt(v, key) {
    if (v === null) return '';
    if (key === 'calories') return L.fmtCal(v);
    var n = trendNutrient(key);
    return L.fmtAmount(v, n.unit) + ' ' + n.unit;
  }
  function trendLabel(key) { return key === 'calories' ? 'Calories' : trendNutrient(key).label; }
  function shortDay(iso, today) { var p = L.dayParts(iso, today); return p.sub; }
  function renderTrends() {
    var today = L.localDateISO();
    if (!trend.custom) trend.custom = { from: L.addDays(today, -30), to: L.addDays(today, -1) };
    var range = L.trendRange(trend.range, today, state.entries, trend.custom);
    var sum = L.trendSummary(state.entries, trend.key, range);
    var weeks = L.weeklyTrend(state.entries, trend.key, range).reverse();
    var max = weeks.reduce(function (m, w) { return w.average !== null && w.average > m ? w.average : m; }, 0);
    var h = '<div class="seg" role="group" aria-label="Range">' + L.TREND_RANGES.map(function (o) {
      return '<button data-action="trend-range" data-range="' + o[0] + '"' + (o[0] === trend.range ? ' class="on" aria-pressed="true"' : ' aria-pressed="false"') + '>' + o[1] + '</button>';
    }).join('') + '</div>';
    if (trend.range === 'custom') {
      h += '<div class="when trend-when"><label class="pick"><span>' + esc(L.dayLabel(trend.custom.from, today)) + '</span><input type="date" id="trend-from" value="' + trend.custom.from + '" aria-label="From"></label>' +
        '<span>to</span><label class="pick"><span>' + esc(L.dayLabel(trend.custom.to, today)) + '</span><input type="date" id="trend-to" value="' + trend.custom.to + '" aria-label="To"></label></div>';
    }
    h += '<div class="trend-head"><label class="pick"><span>' + esc(trendLabel(trend.key)) + '</span><select id="trend-key" aria-label="Nutrient">' +
      '<option value="calories"' + (trend.key === 'calories' ? ' selected' : '') + '>Calories</option>' +
      L.NUTRIENTS.map(function (n) { return '<option value="' + n.key + '"' + (n.key === trend.key ? ' selected' : '') + '>' + esc(n.label) + '</option>'; }).join('') +
      '</select></label>';
    if (sum.average === null) {
      h += '<p class="trend-big"><b>–</b></p><p class="trend-sub">' + (sum.logged ? 'No ' + esc(trendLabel(trend.key).toLowerCase()) + ' data in this range' : 'Nothing logged in this range') + '</p></div>';
      $('panel-trends').innerHTML = h; return;
    }
    h += '<p class="trend-big"><b>' + esc(trendFmt(sum.average, trend.key)) + '</b> <span>average</span></p>' +
      '<p class="trend-sub">' + sum.days.toLocaleString('en-US') + ' of ' + sum.span.toLocaleString('en-US') + (sum.span === 1 ? ' day' : ' days') + ' · ' +
      esc(shortDay(range.from, today)) + ' to ' + esc(shortDay(range.to, today)) + (range.from.slice(0, 4) !== range.to.slice(0, 4) || range.to.slice(0, 4) !== today.slice(0, 4) ? ', ' + range.to.slice(0, 4) : '') + '</p>' +
      (sum.partial ? '<p class="trend-sub partial">Partial: ' + sum.known.toLocaleString('en-US') + ' of ' + sum.of.toLocaleString('en-US') + ' foods have a value</p>' : '') +
      (trend.range !== 'custom' ? '<p class="trend-sub">Today is left out</p>' : '') + '</div>';
    var avgPct = max ? sum.average / max * 100 : 0;
    h += '<div class="band-label">Weekly average per logged day</div><div class="weeks" style="--avg:' + avgPct.toFixed(1) + '%">' + weeks.map(function (w) {
      var label = L.weekLabel(w.start, today);
      if (w.average === null) {
        return '<div class="week empty"><span class="wl">' + esc(label) + '</span><span class="track"></span><span class="wv">' + (w.days.length ? 'No data' : '') + '</span></div>';
      }
      var pct = (w.average / max * 100).toFixed(1);
      return '<button class="week' + (w.partial ? ' partial' : '') + '" data-action="week-open" data-start="' + w.start + '" title="' + esc(label + ': ' + trendFmt(w.average, trend.key) + ' average over ' + plural(w.count, 'day')) + '">' +
        '<span class="wl">' + esc(label) + '<small>' + plural(w.count, 'day') + '</small></span>' +
        '<span class="track"><span class="bar" style="width:' + pct + '%"></span></span>' +
        '<span class="wv">' + esc(trendFmt(w.average, trend.key)) + '</span></button>';
    }).join('') + '</div>' +
      '<p class="count-line trend-key"><span class="avg-mark"></span> Average for the range</p>' + commonCombosHTML();
    $('panel-trends').innerHTML = h;
  }
  function openWeek(start) {
    var today = L.localDateISO(), range = L.trendRange(trend.range, today, state.entries, trend.custom);
    var w = L.weeklyTrend(state.entries, trend.key, range).filter(function (x) { return x.start === start; })[0];
    if (!w) return;
    var byDate = {}; w.days.forEach(function (d) { byDate[d.date] = d; });
    var rows = '';
    for (var i = 0; i < 7; i++) {
      var d = L.addDays(start, i);
      if (d < range.from || d > range.to) continue;
      var x = byDate[d];
      rows += '<button class="row week-day" data-action="week-day" data-date="' + d + '"><span class="row-name">' + esc(L.dayLabel(d, today)) + '</span>' +
        '<span class="row-cal' + (x && x.known < x.of ? ' partial' : '') + '">' + (x ? (x.known ? esc(trendFmt(x.value, trend.key)) : 'No data') : 'Nothing logged') + '</span></button>';
    }
    showSheet('week', '<h2>' + esc(L.weekLabel(start, today)) + '</h2>' +
      '<p class="sheet-sub">' + esc(trendLabel(trend.key)) + ': ' + esc(trendFmt(w.average, trend.key)) + ' average over ' + plural(w.count, 'day') + '</p>' +
      '<div class="list">' + rows + '</div>' +
      '<div class="form-actions"><button class="btn-plain" data-action="sheet-close">Close</button></div>');
  }

  /* ---------- sheets ----------
     One sheet at a time in #sheet-root. Opening the first one pushes a history entry so the
     phone's back gesture closes the sheet instead of leaving the app. */
  var sheetInHistory = false, ignorePop = false, sheetKind = null;
  // cls 'full' makes a full-screen page (Add, Basket) instead of a sheet from the bottom.
  function showSheet(kind, inner, cls) {
    sheetKind = kind; openSwipe = null;
    var grab = cls === 'full' ? '' : '<div class="sheet-grab" aria-hidden="true"></div>';
    $('sheet-root').innerHTML = '<div class="sheet-backdrop' + (cls ? ' ' + cls : '') + '" data-action="sheet-close"><div class="sheet' + (cls ? ' ' + cls : '') + '">' + grab + inner + '</div></div>';
    fillThumbs($('sheet-root'));
    document.body.classList.add('sheet-open');
    if (!sheetInHistory) { sheetInHistory = true; history.pushState({ sheet: true }, ''); }
  }
  window.addEventListener('popstate', function () {
    if (ignorePop) { ignorePop = false; return; }
    if (sheetInHistory) { sheetInHistory = false; clearSheet(); }
  });
  function clearSheet() { closeAsk(); $('sheet-root').innerHTML = ''; sheetKind = null; foodDraft = null; recipeDraft = null; comboSave = null; comboDraft = null; pendingImport = null; openSwipe = null; document.body.classList.remove('sheet-open'); }

  function nutritionPanel(items) {
    return '<div class="nut-list">' + L.nutrientRows(L.sumNutrition(items)).map(function (r) {
      return '<div class="nut-row' + (r.none ? ' none' : r.partial ? ' partial' : '') + '"><span>' + esc(r.label) + '</span><span class="v">' + esc(r.text) + '</span></div>';
    }).join('') + '</div>';
  }
  function bigCal(n, sub) { return '<p class="big-cal">' + L.fmtCal(n) + ' <small>calories' + (sub ? ' · ' + esc(sub) : '') + '</small></p>'; }

  function openDayNutrition() {
    var items = dayEntries(view.date);
    showSheet('nutrition', '<h2>' + esc(L.dayLabel(view.date, L.localDateISO())) + '</h2>' +
      bigCal(L.sumNutrition(items).calories, plural(items.length, 'food')) + nutritionPanel(items) +
      '<div class="form-actions"><button class="btn-plain" data-action="sheet-close">Close</button></div>');
  }
  function openMealNutrition(slot) {
    var items = dayEntries(view.date, slot);
    showSheet('nutrition', '<h2>' + slotLabel(slot) + '</h2><p class="sheet-sub">' + esc(L.dayLabel(view.date, L.localDateISO())) + '</p>' +
      bigCal(L.sumNutrition(items).calories, plural(items.length, 'food')) + nutritionPanel(items) +
      '<div class="form-actions"><button class="btn-plain danger" data-action="meal-delete" data-slot="' + slot + '">Delete meal</button><span class="spacer"></span>' +
      '<button class="btn-plain" data-action="meal-copy" data-slot="' + slot + '">Copy</button>' +
      '<button class="btn-primary" data-action="sheet-close">Done</button></div>');
  }

  /* entry detail: full nutrition for the amount eaten; edit amount, slot or date */
  var editing = null;
  function openEntry(id, noAsk) {
    var e = entryById(id); if (!e) return;
    var food = foodById(e.food_id);
    editing = { entry: e, food: food, draft: e };
    var unknown = food && !food.deleted_at && L.unitFactor(food, e.unit) === null;
    var multi = food && (L.unitsOf(food).length > 1 || unknown);
    showSheet('entry', '<h2>' + esc(L.entryName(e, foodsById())) + '</h2>' +
      '<div class="field-row">' +
      '<div class="field"><label for="en-qty">Amount</label><input type="number" id="en-qty" step="any" min="0" inputmode="decimal" value="' + L.fmtQty(e.qty) + '"></div>' +
      '<div class="field"><label for="en-unit">Unit</label>' + (multi ? '<select id="en-unit">' + unitOptions(food, e.unit) + '</select>' : '<input type="text" id="en-unit" value="' + esc(food ? L.currentUnit(food, e.unit) : e.unit) + '" disabled>') + '</div></div>' +
      (unknown ? '<div class="unit-note"><span>' + esc(food.name) + ' no longer has the unit ' + esc(e.unit) + '. You can still change the amount.</span><button class="link" data-action="unit-fix" data-food="' + esc(food.id) + '" data-then="entry" data-id="' + esc(e.id) + '">Fix</button></div>' : '') +
      '<div class="field-row">' +
      '<div class="field"><label for="en-slot">Meal</label><select id="en-slot">' + slotOptions(e.slot) + '</select></div>' +
      '<div class="field"><label for="en-date">Date</label><input type="date" id="en-date" value="' + e.log_date + '"></div></div>' +
      '<div id="en-nut">' + bigCal(e.calories) + nutritionPanel([e]) + '</div>' +
      '<div class="form-actions"><button class="btn-plain danger" data-action="entry-delete" data-id="' + esc(e.id) + '">Delete</button><span class="spacer"></span>' +
      '<button class="btn-plain" data-action="entry-copy" data-id="' + esc(e.id) + '">Copy</button>' +
      '<button class="btn-primary" data-action="entry-save">Save</button></div>');
    if (unknown && !noAsk) askFoodUnits(food.id, function () { openEntry(id, true); });
  }
  function updateEntryDraft() {
    if (!editing) return;
    var qty = parseFloat($('en-qty').value), unit = $('en-unit').value, e = editing.entry;
    // The entry's own unit shows under its newest name; picking that keeps the unit as it is.
    if (editing.food && unit === L.currentUnit(editing.food, e.unit)) unit = e.unit;
    var d = L.rescaleEntry(e, editing.food, qty, unit);
    editing.draft = d;
    $('en-nut').innerHTML = d ? bigCal(d.calories) + nutritionPanel([d])
      : '<p class="menu-line err">' + (qty > 0 ? 'Fix the unit first: ' + esc(e.unit) + ' can’t be changed to ' + esc(unit) + '.' : 'Enter an amount above 0.') + '</p>';
  }
  function saveEntry() {
    var d = editing && editing.draft;
    if (!d) { toast(parseFloat($('en-qty').value) > 0 ? 'Fix the unit first' : 'Enter an amount above 0'); return; }
    var row = Object.assign({}, d, { slot: $('en-slot').value, log_date: $('en-date').value || d.log_date });
    var before = Object.assign({}, editing.entry);
    save('entries', [row]).then(function () {
      closeSheet(); render();
      if (row.log_date !== before.log_date) toast('Moved to ' + L.dayLabel(row.log_date, L.localDateISO()), { label: 'Undo', fn: function () { save('entries', [before]).then(render); } });
    });
  }

  /* add: one search list, recent and frequent first; tapping a food puts it in the basket */
  var adding = null;
  // pick: choosing a recipe ingredient instead of filling the basket (no combos, no recipes, no basket).
  // slot: a slot or group key; adding.slot is the group key in the current view.
  function openAdd(slot, pick) {
    var g = slot ? group(slot) : null;
    adding = { slot: g ? g.key : null, slots: g ? g.slots : [], query: '', added: {}, pick: !!pick };
    showSheet('add', '<div class="searchbar' + (pick ? ' picking' : '') + '"><button class="ibtn" data-action="' + (pick ? 'add-back' : 'sheet-close') + '" aria-label="Back">' + ICON.left + '</button>' +
      '<div class="search-box">' + ICON.search + '<input type="search" id="add-search" aria-label="Search foods" autocomplete="off"></div>' +
      (pick ? '' : '<button class="ibtn" data-action="basket-open" aria-label="Basket">' + ICON.basket + '<span class="badge" id="add-count"></span></button>') + '</div>' +
      '<div class="screen-body"><div id="add-combos"></div><div class="band-label" id="add-label"></div><div id="add-list"></div></div>' +
      (pick ? '' : '<div class="screen-foot" id="add-foot"></div>'), 'full');
    renderAddList(); if (!pick) renderAddFoot();
  }
  function renderAddList() {
    var foods = L.rankFoods(state.foods, state.entries, { slots: adding.slots, today: L.localDateISO(), query: adding.query });
    if (adding.pick) {
      foods = foods.filter(function (f) { return !f.recipe && f.id !== (recipeDraft && recipeDraft.id); });
      $('add-label').textContent = adding.query ? 'Matching foods' : 'Choose an ingredient';
    } else {
      $('add-label').textContent = slotLabel(adding.slot) + (adding.query ? ' · matching foods' : ' · usual foods first');
      renderAddCombos();
    }
    $('add-list').innerHTML = foods.length ? foods.map(function (f) {
      var last = L.lastUsed(state.entries, f), sc = L.scaleFood(f, last.qty, last.unit);
      return '<div class="item plain' + (adding.added[f.id] ? ' added' : '') + '" data-action="add-food" data-id="' + esc(f.id) + '">' +
        itemRow(f.name, [f.brand, L.fmtQty(last.qty) + ' ' + last.unit].filter(Boolean).join(' · '), sc ? L.fmtCal(sc.calories) : '', f.id) + '</div>';
    }).join('') : '<p class="empty-note">No matching foods</p>';
    fillThumbs($('add-list'));
  }
  // The slot new foods from Add start in: the meal's saved slot (Snacks starts as PM snack; the
  // basket's picker can change it).
  function addingSlot() { var g = adding && adding.slot ? group(adding.slot) : null; return g ? g.saveAs : null; }
  function basketTotal() {
    return L.basketLines(basket, foodsById()).reduce(function (s, l) { return s + (l.scaled ? l.scaled.calories : 0); }, 0);
  }
  function renderAddFoot() {
    var n = basket.items.length, badge = $('add-count');
    badge.textContent = n; badge.classList.toggle('show', n > 0);
    $('add-foot').innerHTML = '<span>' + (n ? plural(n, 'food') + ' · ' + L.fmtCal(basketTotal()) + ' cal' : '') + '</span>' +
      '<button class="btn-primary" data-action="basket-open"' + (n ? '' : ' disabled') + '>Basket</button>';
  }
  function addFood(id) {
    var f = foodById(id); if (!f) return;
    if (adding.pick) { pickIngredient(f); return; }
    var last = L.lastUsed(state.entries, f);
    setBasket(L.basketAdd(basket, [{ key: uuid(), food_id: f.id, qty: last.qty, unit: last.unit }],
      { kind: 'new', slot: addingSlot(), viewDate: view.date, today: L.localDateISO(), nowSlot: L.slotNow() }));
    adding.added[f.id] = true;
    var row = document.querySelector('#add-list [data-id="' + CSS.escape(id) + '"]');
    if (row) row.classList.add('added');
    renderAddFoot();
  }

  /* basket: one date and meal for everything; nothing is logged until Log is tapped.
     Rows line up in three columns: amount box (same width in every row) + unit, the food name
     under them, and calories on the right. */
  function openBasket() {
    adding = null;
    hideToast();
    var n = basket.items.length;
    var h = '<div class="screen-head"><button class="ibtn" data-action="sheet-close" aria-label="Close">' + ICON.close + '</button>' +
      '<h2>Basket</h2><button class="link" data-action="basket-more">Add more</button></div><div class="screen-body">';
    if (!n) {
      showSheet('basket', h + '<p class="empty-note">The basket is empty</p></div>', 'full'); return;
    }
    h += '<div class="when"><b>When</b><label class="pick"><span id="bk-date-label"></span><input type="date" id="bk-date" value="' + basket.date + '" aria-label="Date"></label>' +
      '<label class="pick"><span id="bk-slot-label"></span><select id="bk-slot" aria-label="Meal">' + slotOptions(basket.slot) + '</select></label></div>' +
      '<div id="bk-list"></div>' +
      '<button class="total-band" data-action="basket-nutrition" id="bk-total"></button>' +
      '<div class="macros" id="bk-macros"></div>' +
      '<p class="bk-why" id="bk-why" role="status" hidden></p>' +
      '<button class="btn-primary btn-big" data-action="basket-log" id="bk-log"></button>' +
      '<div class="bk-links"><button class="link danger" data-action="basket-clear">Clear basket</button>' +
      '<button class="link" data-action="combo-save-basket">Save as combo</button></div></div>';
    showSheet('basket', h, 'full');
    renderWhen();
    renderBasketList();
  }
  function renderWhen() {
    $('bk-date-label').textContent = L.dayLabel(basket.date, L.localDateISO());
    $('bk-slot-label').textContent = L.SLOT_LABELS[basket.slot];
  }
  function renderBasketList() {
    var lines = L.basketLines(basket, foodsById());
    $('bk-list').innerHTML = lines.map(function (l) {
      var it = l.item, f = l.food, k = esc(it.key);
      var note = l.problem === 'missing'
        ? '<div class="bk-note"><span>' + esc(f ? f.name + ' was deleted from your foods' : 'This food is no longer in your foods') + '</span>' +
          '<button class="link" data-action="basket-remove" data-key="' + k + '">Remove</button></div>'
        : l.problem === 'unit'
        ? '<div class="bk-note"><span>Choose a unit for ' + esc(f.name) + '</span>' +
          '<button class="link" data-action="unit-fix" data-food="' + esc(f.id) + '" data-then="basket">Fix</button></div>' : '';
      var content = '<div class="bgrid' + (note ? ' needs' : '') + '">' + thumbHTML(it.food_id) + '<input type="number" step="any" min="0" inputmode="decimal" data-bk-qty="' + k + '" value="' + L.fmtQty(it.qty) + '" aria-label="Amount">' +
        '<div class="u">' + (l.problem === 'missing' ? esc(it.unit) : unitPick(f, it.unit, 'data-bk-unit="' + k + '"')) + '</div>' +
        '<div class="k" data-bk-cal="' + k + '">' + (l.scaled ? L.fmtCal(l.scaled.calories) : '–') + '</div>' +
        '<div class="n">' + esc(f ? f.name : 'Missing food') + '</div>' + note + '</div>';
      return swipeRow(actBtn('act-delete', 'Remove', 'basket-remove', 'data-key="' + k + '"'), content, 'basket-row');
    }).join('');
    fillThumbs($('bk-list'));
    updateBasketTotals();
  }
  // Why Log is disabled, for the line above it ('' when it can log).
  function basketWhy(lines) {
    var bad = lines.filter(function (l) { return l.problem; });
    if (!bad.length) return '';
    var l = bad[0], name = l.food ? l.food.name : 'a missing food';
    var why = l.problem === 'missing' ? 'Remove ' + name + ', which is no longer in your foods'
      : l.problem === 'unit' ? 'Choose a unit for ' + name : 'Enter an amount for ' + name;
    return 'To log: ' + why + (bad.length > 1 ? ' (and ' + plural(bad.length - 1, 'more item') + ')' : '') + '.';
  }
  function macro(sum, key, label) {
    var t = sum.nutrients[key];
    return '<div><b>' + (t.known ? L.fmtAmount(t.value, 'g') + ' g' : '–') + '</b> ' + label + '</div>';
  }
  function updateBasketTotals() {
    var lines = L.basketLines(basket, foodsById());
    lines.forEach(function (l) {
      var c = document.querySelector('[data-bk-cal="' + CSS.escape(l.item.key) + '"]');
      if (c) c.textContent = l.scaled ? L.fmtCal(l.scaled.calories) : '–';
    });
    var sum = L.sumNutrition(lines.filter(function (l) { return l.scaled; }).map(function (l) { return l.scaled; }));
    var why = basketWhy(lines);
    $('bk-total').innerHTML = 'Total<span class="k">' + L.fmtCal(sum.calories) + ' cal</span>';
    $('bk-macros').innerHTML = macro(sum, 'protein_g', 'protein') + macro(sum, 'carbs_g', 'carbs') + macro(sum, 'fat_g', 'fat');
    var btn = $('bk-log');
    btn.textContent = 'Log ' + plural(lines.length, 'food');
    btn.disabled = !!why;
    $('bk-why').textContent = why; $('bk-why').hidden = !why;
  }
  function editBasketItem(key, patch) {
    setBasket(Object.assign({}, basket, { items: basket.items.map(function (it) { return it.key === key ? Object.assign({}, it, patch) : it; }) }));
    updateBasketTotals();
  }
  function removeBasketItem(key) {
    var before = basket;
    setBasket(Object.assign({}, basket, { items: basket.items.filter(function (it) { return it.key !== key; }) }));
    if (basket.items.length) renderBasketList(); else openBasket();
    toast('Removed', { label: 'Undo', fn: function () { setBasket(before); if (sheetKind === 'basket') openBasket(); } });
  }
  function clearBasket() {
    var before = basket;
    setBasket(L.emptyBasket());
    closeSheet();
    toast('Basket cleared', { label: 'Undo', fn: function () { setBasket(before); openBasket(); } });
  }
  function openBasketNutrition() {
    var items = L.basketLines(basket, foodsById()).filter(function (l) { return l.scaled; }).map(function (l) { return l.scaled; });
    showSheet('nutrition', '<h2>Basket</h2>' + bigCal(L.sumNutrition(items).calories, plural(items.length, 'food')) + nutritionPanel(items) +
      '<div class="form-actions"><button class="btn-primary" data-action="basket-open">Back to basket</button></div>');
  }
  function logBasket() {
    var b = basket;
    var entries = L.basketToEntries(b, foodsById(), uuid);
    save('entries', entries).then(function () {
      setBasket(L.emptyBasket());
      closeSheet();
      view.date = b.date;
      setTab('day');
      toast('Logged ' + plural(entries.length, 'food') + ' to ' + L.SLOT_LABELS[b.slot], { label: 'Undo', fn: function () {
        var now = new Date().toISOString();
        save('entries', entries.map(function (e) { return Object.assign({}, e, { deleted_at: now }); })).then(function () {
          setBasket(b); render();
        });
      } });
    });
  }

  /* ---------- Foods ---------- */
  function foodMatches(f, q) {
    if (!q) return true;
    var hay = (f.name + ' ' + (f.brand || '')).toLowerCase();
    return q.toLowerCase().split(/\s+/).every(function (w) { return hay.indexOf(w) !== -1; });
  }
  function renderFoods(keepFocus) {
    var p = $('panel-foods'), combos = view.foodsMode === 'combos';
    if (!keepFocus || !$('food-search') || p.dataset.mode !== view.foodsMode) {
      p.dataset.mode = view.foodsMode;
      p.innerHTML = '<div class="searchbar"><div class="search-box">' + ICON.search +
        '<input type="search" id="food-search" aria-label="' + (combos ? 'Search combos' : 'Search foods') + '" autocomplete="off" value="' + esc(view.foodQuery) + '"></div>' +
        '<button class="ibtn" data-action="food-new" aria-label="New food or recipe">' + ICON.plus + '</button></div>' +
        '<div class="seg foods-seg" role="group" aria-label="Show">' + [['foods', 'Foods'], ['combos', 'Combos']].map(function (o) {
          return '<button data-action="foods-mode" data-mode="' + o[0] + '"' + (o[0] === view.foodsMode ? ' class="on" aria-pressed="true"' : ' aria-pressed="false"') + '>' + o[1] + '</button>';
        }).join('') + '</div>' +
        '<div class="sortrow"><span id="food-count"></span>' + (combos ? '<span>Most used</span>' : '<label class="pick"><span id="food-sort-label"></span>' +
        '<select id="food-sort" aria-label="Sort foods">' + L.FOOD_SORTS.map(function (o) {
          return '<option value="' + o[0] + '"' + (o[0] === view.foodSort ? ' selected' : '') + '>' + o[1] + '</option>';
        }).join('') + '</select></label>') + '</div>' +
        '<div id="food-list"></div>';
    }
    if (combos) { renderComboList(); return; }
    var foods = L.live(state.foods).filter(function (f) { return (view.showArchived || !f.archived) && foodMatches(f, view.foodQuery); });
    foods = L.sortFoods(foods, state.entries, view.foodSort);
    var archivedCount = L.live(state.foods).filter(function (f) { return f.archived; }).length;
    $('food-count').textContent = plural(foods.length, 'food');
    $('food-sort-label').textContent = L.FOOD_SORTS.filter(function (o) { return o[0] === view.foodSort; })[0][1];
    $('food-list').innerHTML = foods.map(function (f) {
      var sub = f.recipe ? 'Recipe · makes ' + L.fmtQty(f.recipe.servings) + (f.recipe.servings === 1 ? ' serving' : ' servings')
        : [f.brand, L.fmtQty(f.base_qty) + ' ' + f.base_unit].filter(Boolean).join(' · ');
      return '<div class="item plain' + (f.archived ? ' archived' : '') + '" data-action="food-open" data-id="' + esc(f.id) + '">' +
        itemRow(f.name, sub, L.fmtCal(f.calories), f.id) + '</div>';
    }).join('') +
      (archivedCount ? '<p class="count-line"><a href="#" data-action="toggle-archived">' + (view.showArchived ? 'Hide' : 'Show') + ' ' + archivedCount + ' archived</a></p>' : '');
    fillThumbs($('food-list'));
  }

  // Close the open sheet (and drop the history entry it added).
  function closeSheet() {
    clearSheet(); editing = null; adding = null;
    if (sheetInHistory) { sheetInHistory = false; ignorePop = true; history.back(); }
  }

  /* ---------- CSV import (rules in misc/import.md) ---------- */
  var pendingImport = null;
  function shortDate(iso) { return L.dayLabel(iso, '0000-00-00'); }
  function readImport(file) {
    file.text().then(function (text) {
      return window.Importer.importCSV(text, { foods: state.foods, entries: state.entries });
    }).then(showImportPreview).catch(function (e) { toast('Could not read that file: ' + (e && e.message)); });
  }
  function showImportPreview(r) {
    var dates = r.newEntries.map(function (e) { return e.log_date; }).sort();
    var totals = window.Importer.dayTotals(r.newEntries), days = Object.keys(totals).length;
    var cal = Object.keys(totals).reduce(function (s, d) { return s + totals[d].calories; }, 0);
    function line(label, value) { return '<div class="row"><div class="row-name">' + label + '</div><div class="row-cal">' + value + '</div></div>'; }
    var h = '<h2>Import from Track</h2><div class="list">' +
      line('New foods', r.newFoods.length.toLocaleString('en-US') + (r.skipped.foods ? ' <span class="row-sub">(' + r.skipped.foods + ' already here)</span>' : '')) +
      line('New entries', r.newEntries.length.toLocaleString('en-US') + (r.skipped.entries ? ' <span class="row-sub">(' + r.skipped.entries.toLocaleString('en-US') + ' already here)</span>' : ''));
    if (r.reorder.length) h += line('Entries to reorder', r.reorder.length.toLocaleString('en-US'));
    if (r.newEntries.length) {
      h += line('Days', days.toLocaleString('en-US')) +
        line('From', esc(shortDate(dates[0]))) + line('To', esc(shortDate(dates[dates.length - 1]))) +
        line('Average per day', L.fmtCal(cal / days) + ' cal');
    }
    h += '</div>';
    if (r.problems.length) {
      h += '<p class="menu-line err" style="margin-top:12px">' + r.problems.length + ' lines could not be read and will be left out:</p>' +
        '<p class="menu-line">' + r.problems.slice(0, 8).map(esc).join('<br>') + (r.problems.length > 8 ? '<br>…' : '') + '</p>';
    }
    var n = r.newFoods.length + r.newEntries.length + r.reorder.length;
    h += '<div class="form-actions" style="margin-top:14px"><button type="button" class="btn-plain" data-action="sheet-close">Cancel</button>' +
      '<button type="button" class="btn-primary" data-action="import-go"' + (n ? '' : ' disabled') + '>' +
      (n ? 'Import' : 'Nothing new to import') + '</button></div>';
    showSheet('import', h);
    pendingImport = r;
  }
  function runImport() {
    var r = pendingImport;
    if (!r) return;
    pendingImport = null;
    // Foods first, so every entry points to a food that exists.
    // Reordered entries change only created_at (Importer keeps every other field as it is here).
    save('foods', r.newFoods).then(function () { return save('entries', r.newEntries.concat(r.reorder)); }).then(function () {
      closeSheet();
      var last = r.newEntries.map(function (e) { return e.log_date; }).sort().pop();
      if (last) view.date = last;
      setTab('day');
      toast('Imported ' + r.newFoods.length + ' foods and ' + r.newEntries.length.toLocaleString('en-US') + ' entries' +
        (r.reorder.length ? ', reordered ' + r.reorder.length.toLocaleString('en-US') : ''));
    }).catch(function (e) { toast('Import failed: ' + (e && e.message)); });
  }

  /* ---------- thumbnail import: photos for many foods from one JSON file ----------
     The file and its checks are in Logic.planThumbImport(). Only `thumb` changes, through save(),
     so the photos sync; foods that already have a photo start unticked. One undo for the lot. */
  var thumbImport = null; // { items, skipped } while the preview is open
  function readThumbImport(file) {
    file.text().then(function (text) { showThumbImport(L.planThumbImport(text, state.foods)); })
      .catch(function (e) { toast('Could not read that file: ' + (e && e.message)); });
  }
  function showThumbImport(plan) {
    thumbImport = plan;
    var rows = plan.items.map(function (it, i) {
      var f = it.food, note = it.same ? 'Same as its photo now' : it.current ? 'Has a photo: tick to replace it' : '';
      return '<label class="ti-row"><input type="checkbox" data-ti="' + i + '"' + (it.tick ? ' checked' : '') + '>' +
        '<span class="thumb ti-new" data-ti-img="' + i + '">' + ICON.bowl + '</span>' +
        '<div class="main"><div class="n">' + esc(f.name) + '</div>' + (f.brand ? '<div class="s">' + esc(f.brand) + '</div>' : '') +
        (note ? '<div class="s ti-note">' + note + '</div>' : '') + '</div>' +
        (it.current ? '<span class="ti-cur"><span class="thumb" data-ti-cur="' + i + '">' + ICON.bowl + '</span><small>Now</small></span>' : '') + '</label>';
    }).join('');
    var skipped = plan.skipped.length ? '<p class="ti-head err">Skipped ' + plural(plan.skipped.length, 'item') + '</p><div class="ti-skipped">' +
      plan.skipped.map(function (k) {
        return '<p><b>' + esc([k.name, k.brand].filter(Boolean).join(' · ') || k.food_id || 'No food ID') + '</b> ' + esc(k.reason) + '</p>';
      }).join('') + '</div>' : '';
    var h = '<div class="screen-head"><button class="ibtn" data-action="sheet-close" aria-label="Close">' + ICON.close + '</button>' +
      '<h2>Import thumbnails</h2></div><div class="screen-body">' +
      (plan.items.length ? '<p class="ti-head">' + plural(plan.items.length, 'photo') + ' for foods in the app. Only ticked foods change.</p>' + rows
        : '<p class="empty-note">No photos in this file match a food here</p>') +
      skipped + '</div><div class="screen-foot"><span id="ti-count"></span>' +
      '<button type="button" class="btn-primary" data-action="thumbs-go" id="ti-go"></button></div>';
    showSheet('thumbs', h, 'full');
    plan.items.forEach(function (it, i) {
      setThumb(document.querySelector('[data-ti-img="' + i + '"]'), it.thumb);
      if (it.current) setThumb(document.querySelector('[data-ti-cur="' + i + '"]'), it.current);
    });
    updateThumbCount();
  }
  function updateThumbCount() {
    var n = thumbImport.items.filter(function (it) { return it.tick; }).length;
    $('ti-count').textContent = n + ' of ' + thumbImport.items.length + ' ticked';
    $('ti-go').textContent = n ? 'Import ' + plural(n, 'photo') : 'Import';
    $('ti-go').disabled = !n;
  }
  function runThumbImport() {
    var plan = thumbImport; if (!plan) return;
    thumbImport = null;
    var picked = plan.items.filter(function (it) { return it.tick; });
    var before = {};
    var rows = picked.map(function (it) {
      var f = foodById(it.food.id) || it.food; // the latest copy, in case a sync landed meanwhile
      before[f.id] = f.thumb == null ? null : f.thumb;
      return Object.assign({}, f, { thumb: it.thumb });
    });
    save('foods', rows).then(function () {
      closeSheet(); render();
      toast('Added ' + plural(rows.length, 'photo'), { label: 'Undo', fn: function () {
        var back = Object.keys(before).map(function (id) { return Object.assign({}, foodById(id), { thumb: before[id] }); });
        save('foods', back).then(function () { render(); toast('Photos put back'); });
      } });
    }).catch(function (e) { toast('Import failed: ' + (e && e.message)); });
  }

  /* ---------- food page: paste box, all fields, other units (paste rules in misc/paste-format.md) ---------- */
  var foodDraft = null; // { id, source, dupOk } while the food page is open
  function openFoodForm(food) {
    var f = food || { name: '', brand: '', base_qty: 1, base_unit: '', calories: '', nutrients: {}, units: [] };
    recipeDraft = null;
    // exact: full values behind the rounded number fields; rows: saved other units; rs: the food as it
    // was before the first Rescale; rescaled: Apply was used; mismatchOk: the amount question was answered.
    foodDraft = { id: food ? food.id : '', source: food ? food.source : 'manual', dupOk: false, thumb: food ? L.safeThumb(food.thumb) : null, thumbChanged: false,
      rows: {}, exact: {}, hidden: null, rs: null, rescaled: false, mismatchOk: false, editing: !!food };
    var h = '<div class="screen-head"><button class="ibtn" data-action="sheet-close" aria-label="Close">' + ICON.close + '</button>' +
      '<h2 id="ff-title">' + (food ? 'Edit food' : 'New food') + '</h2></div>' +
      '<form id="food-form" class="screen-body ff" autocomplete="off" novalidate>';
    // New foods show the paste box; an existing food (not a recipe) has a link that opens it.
    if (!food) h += pasteBoxHTML();
    else if (!food.recipe) h += '<div id="ff-paste-slot"><button type="button" class="link ff-paste-link" data-action="ff-open-paste">Paste from label</button></div>';
    h += '<div id="ff-notice"></div>' + photoRowHTML() + '<div class="ff-main">' +
      '<div class="field"><label for="ff-name">Name</label><input type="text" id="ff-name" value="' + esc(f.name) + '"></div>' +
      '<div class="field"><label for="ff-brand">Brand</label><input type="text" id="ff-brand" value="' + esc(f.brand || '') + '"></div>' +
      '<div class="field-row">' +
      '<div class="field"><label for="ff-qty">Amount</label><input type="number" id="ff-qty" step="any" min="0" inputmode="decimal" value="' + esc(remember('ff-qty', f.base_qty)) + '"></div>' +
      '<div class="field"><label for="ff-unit">Unit</label><input type="text" id="ff-unit" value="' + esc(f.base_unit) + '"></div>' +
      '<div class="field"><label for="ff-cal">Calories</label><input type="number" id="ff-cal" step="any" min="0" inputmode="decimal" value="' + esc(remember('ff-cal', f.calories)) + '"></div>' +
      '</div>' + (food && !food.recipe ? '<button type="button" class="link rs-link" id="rs-link" data-action="ff-rescale">Rescale</button><div class="rs-box" id="rs-box" hidden></div>' : '') +
      '</div>' +
      '<div class="band-label">Other units</div><div id="ff-units"></div>' +
      '<button type="button" class="ff-addunit" data-action="ff-add-unit">' + ICON.plusCircle + 'Add a unit</button>' +
      '<div class="band-label">Nutrients</div><div class="ff-nuts">' +
      L.NUTRIENTS.map(function (n) {
        var v = f.nutrients ? f.nutrients[n.key] : null;
        return '<label class="ff-nut" for="ff-n-' + n.key + '"><span>' + esc(n.label) + '</span>' +
          '<input type="number" id="ff-n-' + n.key + '" data-nut="' + n.key + '" step="any" min="0" inputmode="decimal" value="' + esc(remember('ff-n-' + n.key, v)) + '">' +
          '<span class="u">' + n.unit + '</span></label>';
      }).join('') + '</div>' +
      (food ? '<button type="button" class="ff-addunit ff-to-recipe" data-action="ff-to-recipe" data-id="' + esc(food.id) + '">' + ICON.plusCircle + 'Turn into a recipe</button>' : '') +
      '</form>' +
      '<div class="screen-foot">' +
      (food ? '<button type="button" class="btn-plain" data-action="food-archive" data-id="' + esc(food.id) + '">' + (food.archived ? 'Unarchive' : 'Archive') + '</button>' : '') +
      '<span></span>' + (food ? '<button type="submit" form="food-form" class="btn-primary">Save</button>'
        // New food: plain Save comes first, so Enter in a field just saves.
        : '<button type="submit" form="food-form" class="btn-plain">Save</button>' +
          '<button type="submit" form="food-form" class="btn-primary" data-then="basket">Save &amp; add to basket</button>') + '</div>';
    showSheet('food', h, 'full');
    // Only visible units are rows; hidden (renamed) units stay on the food when it is saved.
    renderUnitRows((f.units || []).filter(function (u) { return !u.renamed_to; }).map(function (u) { return Object.assign({}, u, { orig: u.unit }); }));
    renderPhotoRow();
  }
  function pasteBoxHTML() {
    return '<div class="ff-paste"><label for="ff-paste">Paste from Food label reader</label>' +
      '<textarea id="ff-paste" rows="3" spellcheck="false"></textarea>' +
      '<div class="ff-paste-row"><button type="button" class="btn-plain" data-action="paste-clipboard">Paste</button>' +
      '<span id="ff-paste-msg"></span></div></div>';
  }
  function openPasteBox() {
    var slot = $('ff-paste-slot'); if (!slot) return;
    slot.innerHTML = pasteBoxHTML();
    $('ff-paste').focus();
  }
  /* Other units: "[qty] [unit] = [base] <main unit>". Amounts show rounded to 2 decimals; each row
     remembers its saved factor (foodDraft.rows), so a row that isn't edited keeps it exactly. */
  function shown(v) { return typeof v !== 'number' || !isFinite(v) ? '' : String(Math.round(v * 100) / 100); }
  /* Amount, calories and nutrients show 2 decimals too. foodDraft.exact keeps each field's full
     value, used for as long as the field still shows it, so saving an unedited field never
     replaces the stored value with the rounded one. */
  function remember(id, v) {
    var t = shown(v);
    foodDraft.exact[id] = { shown: t, value: typeof v === 'number' && isFinite(v) ? v : null };
    return t;
  }
  function setNum(id, v) { $(id).value = remember(id, v); }
  function getNum(id) {
    var raw = $(id).value.trim(), x = foodDraft.exact[id];
    if (x && raw === x.shown) return x.value;
    return raw === '' ? null : parseFloat(raw);
  }
  function fieldEdited(id) { var x = foodDraft.exact[id]; return !x || $(id).value.trim() !== x.shown; }
  var rowSeq = 0;
  function unitRowHTML(u) {
    var k = 'r' + (++rowSeq), p = u.factor > 0 ? L.unitPair(u) : { qty: u.qty, base: u.base };
    var row = foodDraft.rows[k] = { q: shown(p.qty), b: shown(p.base), unit: u.factor > 0 ? u : null };
    return '<div class="ff-unit-row" data-k="' + k + '" data-orig="' + esc(u.orig || '') + '">' +
      '<input type="number" class="u-qty" aria-label="Amount of this unit" step="any" min="0" inputmode="decimal" value="' + esc(row.q) + '">' +
      '<input type="text" class="u-name" aria-label="Unit" value="' + esc(u.unit) + '">' +
      '<span class="u-eq">=</span><input type="number" class="u-bqty" aria-label="Amount in the main unit" step="any" min="0" inputmode="decimal" value="' + esc(row.b) + '">' +
      '<span class="u-base">' + esc($('ff-unit').value.trim()) + '</span>' +
      '<button type="button" class="ibtn" data-action="ff-remove-unit" aria-label="Remove unit">' + ICON.close + '</button></div>';
  }
  function renderUnitRows(units) {
    foodDraft.rows = {};
    $('ff-units').innerHTML = units.map(unitRowHTML).join('');
  }
  function addUnitRow() {
    $('ff-units').insertAdjacentHTML('beforeend', unitRowHTML({ unit: '', qty: 1, base: 1 }));
    var ns = document.querySelectorAll('#ff-units .u-name'); ns[ns.length - 1].focus();
  }
  // Each row as { unit, factor, qty, base, orig, q, b } (q and b: the amounts as typed). A row whose
  // amounts weren't edited keeps its saved unit exactly; an edited one gets factor = base / qty.
  function readUnitRows() {
    return Array.prototype.map.call(document.querySelectorAll('#ff-units .ff-unit-row'), function (r) {
      var x = foodDraft.rows[r.dataset.k] || {}, q = r.querySelector('.u-qty').value.trim(), b = r.querySelector('.u-bqty').value.trim();
      var out = { unit: r.querySelector('.u-name').value.trim(), orig: r.dataset.orig || '', q: q, b: b };
      if (x.unit && q === x.q && b === x.b) {
        out.factor = x.unit.factor;
        if (L.hasPair(x.unit)) { out.qty = x.unit.qty; out.base = x.unit.base; }
      } else {
        out.qty = parseFloat(q); out.base = parseFloat(b);
        out.factor = out.qty > 0 && out.base > 0 ? out.base / out.qty : NaN;
      }
      return out;
    });
  }
  // Checked other units for saving, or { error }. An untouched new row (no name, amounts 1 and 1) is skipped.
  function checkedUnits(mainUnit) {
    var units = [], seen = {}, bad = null;
    readUnitRows().forEach(function (u) {
      if (!u.unit && (u.q === '' || u.q === '1') && (u.b === '' || u.b === '1')) return;
      if (!u.unit) bad = bad || 'Each other unit needs a name';
      else if (!(u.factor > 0)) bad = bad || 'Both amounts for ' + u.unit + ' must be above 0';
      else if (u.unit === mainUnit || seen[u.unit]) bad = bad || u.unit + ' is listed twice';
      else {
        seen[u.unit] = true;
        var v = { unit: u.unit, factor: u.factor, orig: u.orig };
        if (u.qty > 0 && u.base > 0) { v.qty = u.qty; v.base = u.base; }
        units.push(v);
      }
    });
    return bad ? { error: bad } : { units: units };
  }
  function setNotice(html) { $('ff-notice').innerHTML = html; }
  function dupNotice(existing) {
    return '<div class="ff-note dup"><p>You already have <b>' + esc(existing.name) + '</b>' + (existing.brand ? ' (' + esc(existing.brand) + ')' : '') + '.</p>' +
      '<div class="form-actions" style="justify-content:flex-start"><button type="button" class="btn-primary" data-action="ff-update-existing" data-id="' + esc(existing.id) + '">Update it</button>' +
      '<button type="button" class="btn-plain" data-action="ff-add-anyway">Add another</button></div></div>';
  }
  // Fill the form from pasted text. Bad JSON leaves the text and the form as they are.
  function applyPaste(text) {
    var msg = $('ff-paste-msg');
    if (!text.trim()) { msg.textContent = ''; return; }
    var r = L.parsePasteFood(text);
    if (r.error) { msg.textContent = r.error; msg.className = 'err'; return; }
    var f = r.food;
    if (foodDraft.editing) { pasteOntoFood(r); return; }
    $('ff-name').value = f.name || ''; $('ff-brand').value = f.brand || '';
    setNum('ff-qty', f.base_qty); $('ff-unit').value = f.base_unit || ''; setNum('ff-cal', f.calories);
    L.NUTRIENT_KEYS.forEach(function (k) { setNum('ff-n-' + k, f.nutrients[k]); });
    renderUnitRows(f.units);
    foodDraft.source = f.source; foodDraft.dupOk = false;
    msg.className = '';
    msg.textContent = 'Filled in' + (r.count > 1 ? ' the first of ' + r.count + ' foods' : '') + '. Check it, then Save.';
    var notes = [];
    if (r.missing.length) notes.push('Fill in ' + r.missing.join(', ') + '.');
    if (r.warning) notes.push(r.warning + '.');
    if (r.notes) notes.push('Notes: ' + r.notes);
    var existing = L.sameFood(state.foods, f.name, f.brand);
    setNotice((notes.length ? '<div class="ff-note">' + notes.map(function (n) { return '<p>' + esc(n) + '</p>'; }).join('') + '</div>' : '') +
      (existing ? dupNotice(existing) : ''));
  }
  /* A label pasted onto the food being edited (misc/paste-format.md): amount, unit, calories and
     nutrients are replaced; name and brand stay (the notice offers the label's). Unit rows stay;
     pasted units are added, or update the row with the same name (case ignored). A row named like
     the new main unit goes. Hidden units are untouched; Save settles a changed main unit. */
  function pasteOntoFood(r) {
    var f = r.food, key = function (s) { return String(s || '').trim().toLowerCase().replace(/\s+/g, ' '); };
    setNum('ff-qty', f.base_qty); $('ff-unit').value = f.base_unit || ''; setNum('ff-cal', f.calories);
    L.NUTRIENT_KEYS.forEach(function (k) { setNum('ff-n-' + k, f.nutrients[k]); });
    var rows = {};
    Array.prototype.forEach.call(document.querySelectorAll('#ff-units .ff-unit-row'), function (el) {
      var k = key(el.querySelector('.u-name').value);
      if (k && k === key(f.base_unit)) el.remove();
      else if (k && !rows[k]) rows[k] = el;
    });
    f.units.forEach(function (u) {
      var el = rows[key(u.unit)];
      if (!el) { $('ff-units').insertAdjacentHTML('beforeend', unitRowHTML(u)); return; }
      var p = L.unitPair(u), q = shown(p.qty), b = shown(p.base), x = foodDraft.rows[el.dataset.k];
      if (x && x.unit && x.q === el.querySelector('.u-qty').value.trim() && x.b === el.querySelector('.u-bqty').value.trim() &&
          Math.abs(x.unit.factor - u.factor) <= 1e-9 * u.factor) return; // same amounts: leave the row exactly as saved
      el.querySelector('.u-qty').value = q; el.querySelector('.u-bqty').value = b;
      foodDraft.rows[el.dataset.k] = { q: q, b: b, unit: u };
    });
    Array.prototype.forEach.call(document.querySelectorAll('#ff-units .u-base'), function (b) { b.textContent = $('ff-unit').value.trim(); });
    foodDraft.source = f.source;
    foodDraft.label = { name: f.name, brand: f.brand };
    var msg = $('ff-paste-msg');
    msg.className = '';
    msg.textContent = 'Filled in from the label' + (r.count > 1 ? ' (the first of ' + r.count + ' foods)' : '') + '. Check it, then Save.';
    var notes = ['Days already logged keep their old numbers.'];
    var missing = r.missing.filter(function (m) { return m !== 'name'; });
    if (missing.length) notes.push('Fill in ' + missing.join(', ') + '.');
    if (r.warning) notes.push(r.warning + '.');
    if (r.notes) notes.push('Notes: ' + r.notes);
    var differs = (f.name && key(f.name) !== key($('ff-name').value)) || (f.brand && key(f.brand) !== key($('ff-brand').value));
    setNotice('<div class="ff-note">' + notes.map(function (n) { return '<p>' + esc(n) + '</p>'; }).join('') + '</div>' +
      (differs ? '<div class="ff-note dup" id="ff-label-name"><p>Label says: <b>' + esc([f.name, f.brand].filter(Boolean).join(', ')) + '</b></p>' +
        '<div class="form-actions" style="justify-content:flex-start"><button type="button" class="btn-plain" data-action="ff-use-label">Use these</button></div></div>' : ''));
  }
  function useLabelName() {
    var l = foodDraft && foodDraft.label; if (!l) return;
    if (l.name) $('ff-name').value = l.name;
    if (l.brand) $('ff-brand').value = l.brand;
    var n = $('ff-label-name'); if (n) n.remove();
  }
  // answers: what the unit questions were answered with so far (Logic.planUnits).
  function submitFoodForm(answers) {
    var name = $('ff-name').value.trim(), unit = $('ff-unit').value.trim(), brand = $('ff-brand').value.trim() || null;
    var qty = getNum('ff-qty'), cal = getNum('ff-cal');
    if (!name || !unit || !(qty > 0) || !(cal >= 0)) { toast('Fill in name, amount, unit and calories'); return; }
    var nutrients = {}, bad = null;
    L.NUTRIENTS.forEach(function (n) {
      var raw = $('ff-n-' + n.key).value.trim(), v = getNum('ff-n-' + n.key);
      if (raw !== '' && !(v >= 0)) bad = n.label;
      nutrients[n.key] = raw === '' ? null : v;
    });
    if (bad) { toast(bad + ' must be a number or blank'); return; }
    var cu = checkedUnits(unit);
    if (cu.error) { toast(cu.error); return; }
    var units = cu.units;
    var existing = foodDraft.id ? foodById(foodDraft.id) : null;
    if (!existing && !foodDraft.dupOk) {
      var same = L.sameFood(state.foods, name, brand);
      if (same) { setNotice(dupNotice(same)); $('food-form').scrollTop = 0; return; }
    }
    // The amount typed over but no nutrient edited: offer to scale the nutrients to match.
    if (existing && foodDraft.editing && foodDraft.id === existing.id && !foodDraft.rescaled && !foodDraft.mismatchOk &&
        unit === existing.base_unit && qty !== existing.base_qty && fieldEdited('ff-qty') &&
        !L.NUTRIENT_KEYS.some(function (k) { return fieldEdited('ff-n-' + k); }) &&
        L.NUTRIENT_KEYS.some(function (k) { return nutrients[k] > 0; })) {
      askMismatch(existing.base_qty, qty, unit);
      return;
    }
    var fields = { name: name, brand: brand, base_qty: qty, base_unit: unit, calories: cal, nutrients: L.cleanNutrients(nutrients), units: units };
    if (foodDraft.hidden) fields.hidden = foodDraft.hidden; // converted by Rescale
    if (foodDraft.thumbChanged) fields.thumb = foodDraft.thumb; // otherwise an existing food keeps its photo
    var row;
    if (existing) {
      // Units the food loses keep working for past entries, combos, recipes and the basket.
      var plan = L.planUnits(existing, fields, { uses: L.unitUses(existing.id, usesData()), answers: answers || {} });
      if (plan.ask) {
        askUnit(plan.ask, existing, function (ans) { var a = Object.assign({}, answers); a[plan.ask.from] = ans; submitFoodForm(a); });
        return;
      }
      row = Object.assign(plan.food, { source: foodDraft.source || existing.source });
    } else {
      fields.units = units.map(function (u) { var v = Object.assign({}, u); delete v.orig; return v; });
      row = L.makeFood(uuid(), Object.assign(fields, { source: foodDraft.source }));
    }
    var rr = L.refreshRecipes(state.foods.filter(function (x) { return x.id !== row.id; }).concat([row]), row.id);
    var toBasket = foodDraft.toBasket;
    save('foods', [row].concat(rr.rows)).then(function () {
      var msg = (existing ? 'Saved ' : 'Added ') + name + (rr.rows.length ? ' and updated ' + plural(rr.rows.length, 'recipe') : '') + stuckText(rr.stuck);
      renderFoods();
      if (toBasket) { addNewToBasket(row); toast(msg); return; }
      closeSheet(); toast(msg);
    });
  }
  // "Save & add to basket": the food at its own amount, then the basket in place of the food page
  // (same history entry, so back closes it). An empty basket starts today at the meal guessed from
  // the time (Logic.guessMeal); one with items keeps its date and meal. Either can be changed there.
  function addNewToBasket(food) {
    setBasket(L.basketAdd(basket, [{ key: uuid(), food_id: food.id, qty: food.base_qty, unit: food.base_unit }],
      { kind: 'new', slot: L.guessMeal(), today: L.localDateISO(), viewDate: L.localDateISO() }));
    foodDraft = null;
    openBasket();
  }
  /* ---------- Rescale: show the food per a different amount (misc/screens.md) ---------- */
  // The food as the form has it now, at full precision: { food } or { error }.
  function formFood() {
    var unit = $('ff-unit').value.trim(), qty = getNum('ff-qty'), cal = getNum('ff-cal');
    if (!unit || !(qty > 0) || !(cal >= 0)) return { error: 'Fill in amount, unit and calories first' };
    var cu = checkedUnits(unit), nutrients = {}, bad = false;
    if (cu.error) return { error: cu.error };
    L.NUTRIENT_KEYS.forEach(function (k) { var v = getNum('ff-n-' + k); if (v !== null && !(v >= 0)) bad = true; nutrients[k] = v === null ? null : v; });
    if (bad) return { error: 'Nutrients must be numbers or blank' };
    var saved = foodById(foodDraft.id);
    var hidden = foodDraft.hidden || ((saved && saved.units) || []).filter(function (u) { return u && u.renamed_to; });
    var units = cu.units.map(function (u) { var v = Object.assign({}, u); delete v.orig; return v; }).concat(hidden);
    return { food: { id: foodDraft.id, base_qty: qty, base_unit: unit, calories: cal, nutrients: nutrients, units: units } };
  }
  // What to rescale from: the food as it was before the last Apply if nothing was edited since
  // (so going there and back is exact), otherwise the form as it is.
  function rescaleBasis() {
    var r = formFood();
    if (r.error) return r;
    if (foodDraft.rs && foodDraft.rs.key === JSON.stringify(r.food)) return { food: foodDraft.rs.src, now: r.food };
    return { food: r.food, now: r.food };
  }
  function openRescale() {
    var b = rescaleBasis();
    if (b.error) { toast(b.error); return; }
    var list = L.unitsOf(b.now), saved = foodById(foodDraft.id), start = saved && L.usualAmount(state.entries, saved);
    if (!start || list.indexOf(start.unit) === -1) start = { qty: b.now.base_qty, unit: b.now.base_unit };
    var unitCtl = list.length > 1
      ? '<select id="rs-unit" aria-label="Unit">' + list.map(function (u) { return '<option value="' + esc(u) + '"' + (u === start.unit ? ' selected' : '') + '>' + esc(u) + '</option>'; }).join('') + '</select>'
      : '<span class="rs-unit" id="rs-unit-text">' + esc(start.unit) + '</span>';
    $('rs-box').innerHTML = '<div class="rs-line"><label for="rs-qty">Show this food per</label>' +
      '<input type="number" id="rs-qty" step="any" min="0" inputmode="decimal" value="' + esc(shown(start.qty)) + '">' + unitCtl + '</div>' +
      '<p class="rs-preview" id="rs-preview" aria-live="polite"></p>' +
      '<div class="form-actions"><button type="button" class="btn-plain" data-action="rs-cancel">Cancel</button><span class="spacer"></span>' +
      '<button type="button" class="btn-primary" data-action="rs-apply" id="rs-apply">Apply</button></div>';
    $('rs-box').hidden = false; $('rs-link').hidden = true;
    updateRescale();
  }
  function closeRescale() { var bx = $('rs-box'); if (!bx) return; bx.hidden = true; bx.innerHTML = ''; $('rs-link').hidden = false; }
  function rescaleOpen() { var bx = $('rs-box'); return !!bx && !bx.hidden; }
  // { basis, result, qty, unit } for the box as typed, or { error }.
  function rescalePlan() {
    var b = rescaleBasis();
    if (b.error) return b;
    var qty = parseFloat($('rs-qty').value), unit = $('rs-unit') ? $('rs-unit').value : $('rs-unit-text').textContent;
    if (!(qty > 0)) return { error: 'Enter an amount above 0' };
    var r = L.rescaleFood(b.food, qty, unit);
    return r ? { basis: b, result: r, qty: qty, unit: unit } : { error: 'Can’t work out ' + unit + ' for this food' };
  }
  function updateRescale() {
    if (!rescaleOpen()) return;
    var p = rescalePlan(), el = $('rs-preview');
    $('rs-apply').disabled = !!p.error;
    el.classList.toggle('err', !!p.error);
    if (p.error) { el.textContent = p.error; return; }
    var now = p.basis.now;
    el.textContent = shown(now.base_qty) + ' ' + now.base_unit + ' · ' + L.fmtCal(now.calories) + ' cal → ' +
      shown(p.qty) + ' ' + p.unit + ' · ' + L.fmtCal(p.result.calories) + ' cal';
  }
  // Puts the rescaled numbers in the form. Nothing is saved until Save.
  function applyRescale() {
    var p = rescalePlan();
    if (p.error) { updateRescale(); return; }
    var r = p.result, src = p.basis.food;
    setNum('ff-qty', r.base_qty); setNum('ff-cal', r.calories);
    L.NUTRIENT_KEYS.forEach(function (k) { setNum('ff-n-' + k, r.nutrients[k]); });
    if (JSON.stringify(r.units) !== JSON.stringify(p.basis.now.units) || r.base_unit !== p.basis.now.base_unit) {
      // A new main unit: rows keep the name they had when the page opened, so renames still count.
      var saved = foodById(foodDraft.id), origs = {}, had = {};
      readUnitRows().forEach(function (u) { if (u.unit) origs[u.unit] = u.orig; });
      if (saved) L.unitsOf(saved).slice(1).forEach(function (u) { had[u] = true; });
      $('ff-unit').value = r.base_unit;
      renderUnitRows(r.units.filter(function (u) { return !u.renamed_to; }).map(function (u) {
        return Object.assign({}, u, { orig: origs.hasOwnProperty(u.unit) ? origs[u.unit] : had[u.unit] ? u.unit : '' });
      }));
      foodDraft.hidden = r.units.filter(function (u) { return u.renamed_to; });
    }
    foodDraft.rescaled = true;
    closeRescale();
    foodDraft.rs = { src: src, key: JSON.stringify(formFood().food) };
  }

  // Asked on Save when only the amount was typed over: scale the nutrients (and calories, if not
  // edited) by new ÷ old, or keep them as typed. Either way it then saves.
  function askMismatch(from, to, unit) {
    closeAsk();
    asking = { q: null, onAnswer: null, onCancel: null };
    var el = document.createElement('div');
    el.className = 'ask-layer'; el.id = 'ask-layer'; el.dataset.action = 'ask-cancel';
    el.innerHTML = '<div class="ask" role="dialog" aria-modal="true" aria-labelledby="ask-title">' +
      '<p id="ask-title">You changed the amount from ' + esc(shown(from)) + ' to ' + esc(shown(to)) + ' ' + esc(unit) + '. Adjust the nutrients to match?</p>' +
      '<div class="form-actions"><button type="button" class="btn-plain" data-action="mm-keep">Keep as typed</button><span class="spacer"></span>' +
      '<button type="button" class="btn-primary" data-action="mm-adjust" data-from="' + from + '" data-to="' + to + '">Adjust</button></div></div>';
    document.body.appendChild(el);
  }
  function answerMismatch(adjust, from, to) {
    closeAsk();
    if (!foodDraft || !$('food-form')) return;
    if (adjust) {
      var k = to / from;
      L.NUTRIENT_KEYS.forEach(function (n) { var v = getNum('ff-n-' + n); if (v !== null) setNum('ff-n-' + n, L.tidy(v * k)); });
      if (!fieldEdited('ff-cal')) setNum('ff-cal', L.tidy(getNum('ff-cal') * k));
    }
    foodDraft.mismatchOk = true;
    submitFoodForm();
  }

  // " · Porridge not updated: check the unit of Oats (cup)" for recipes refreshRecipes left alone.
  function stuckText(stuck) {
    if (!stuck.length) return '';
    var seen = {}, parts = [];
    stuck.forEach(function (x) {
      var k = x.recipe.id + '|' + (x.food ? x.food.id : '') + '|' + x.unit;
      if (seen[k]) return; seen[k] = true;
      parts.push(x.recipe.name + ' not updated: ' + (x.food ? 'check the unit of ' + x.food.name + ' (' + x.unit + ')' : 'an ingredient is missing'));
    });
    return '. ' + parts.join('; ');
  }
  function pasteFromClipboard() {
    if (!navigator.clipboard || !navigator.clipboard.readText) { $('ff-paste').focus(); toast('Long-press the box to paste'); return; }
    navigator.clipboard.readText().then(function (t) { $('ff-paste').value = t; applyPaste(t); })
      .catch(function () { $('ff-paste').focus(); toast('Long-press the box to paste'); });
  }

  /* ---------- food photo: one small square thumbnail, made on the device ----------
     The food page and the recipe page share this control; it edits `thumb` on whichever draft is open.
     The original photo is never stored or sent. */
  function photoDraft() { return foodDraft || recipeDraft; }
  function photoRowHTML() {
    return '<div class="ff-photo"><button type="button" class="thumb-btn" data-action="photo-pick" aria-label="Choose a photo">' +
      '<span class="thumb" id="ff-thumb">' + ICON.bowl + '</span></button><div id="ff-photo-links"></div></div>';
  }
  function renderPhotoRow() {
    var d = photoDraft(), el = $('ff-thumb'); if (!d || !el) return;
    setThumb(el, d.thumb);
    $('ff-photo-links').innerHTML = d.thumb
      ? '<button type="button" class="link" data-action="photo-pick">Replace photo</button><button type="button" class="link danger" data-action="photo-remove">Remove</button>'
      : '<button type="button" class="link" data-action="photo-pick">Add photo</button>';
  }
  function setDraftThumb(url) {
    var d = photoDraft(); if (!d) return;
    d.thumb = url; d.thumbChanged = true;
    renderPhotoRow();
  }
  // The picked file as something drawable, upright: createImageBitmap applies the photo's rotation
  // (EXIF); where that option or format isn't supported, an <img> does the same.
  function loadPicture(file) {
    function viaImg() {
      return new Promise(function (resolve, reject) {
        var url = URL.createObjectURL(file), img = new Image();
        img.onload = function () { URL.revokeObjectURL(url); resolve(img); };
        img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('not a picture this browser can open')); };
        img.src = url;
      });
    }
    return window.createImageBitmap ? createImageBitmap(file, { imageOrientation: 'from-image' }).catch(viaImg) : viaImg();
  }
  function canvas(size) { var c = document.createElement('canvas'); c.width = c.height = size; return c; }
  // Centre square, scaled down in halves (smoother than one big step), on white for transparent PNGs.
  function makeThumb(file) {
    return loadPicture(file).then(function (pic) {
      var S = L.THUMB_SIZE, c = L.thumbCrop(pic.naturalWidth || pic.width, pic.naturalHeight || pic.height);
      var src = pic, sx = c.sx, sy = c.sy, size = c.size;
      if (!size) throw new Error('the picture is empty');
      while (size > S * 2) {
        var half = Math.round(size / 2), t = canvas(half), tc = t.getContext('2d');
        tc.imageSmoothingQuality = 'high';
        tc.drawImage(src, sx, sy, size, size, 0, 0, half, half);
        src = t; sx = sy = 0; size = half;
      }
      var out = canvas(S), ctx = out.getContext('2d');
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, S, S);
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(src, sx, sy, size, size, 0, 0, S, S);
      if (pic.close) pic.close();
      var url = L.pickThumb(function (type, q) { return out.toDataURL(type, q); });
      if (!url) throw new Error('the photo would not fit');
      return url;
    });
  }
  function photoChosen(file) {
    var d = photoDraft(); if (!d) return;
    makeThumb(file).then(function (url) { if (photoDraft() === d) setDraftThumb(url); })
      .catch(function (e) { toast('Could not use that photo: ' + (e && e.message)); });
  }

  /* ---------- combos (plan in misc/combos-and-recipes.md) ----------
     Saved combos live in state.combos; suggestions come from Logic.commonCombos() over all history. */
  var commonCache = { entries: null, list: [] };
  function commonList() {
    if (commonCache.entries !== state.entries) commonCache = { entries: state.entries, list: L.commonCombos(state.entries) };
    return commonCache.list;
  }
  function savedByKey() {
    var m = {};
    L.live(state.combos).forEach(function (c) { m[L.comboKey(c.items || [])] = c; });
    return m;
  }
  // Suggestions whose foods all still exist and aren't archived.
  function usableSuggestions() {
    var by = foodsById();
    return commonList().filter(function (g) {
      return g.food_ids.every(function (id) { var f = by[id]; return f && !f.deleted_at && !f.archived; });
    });
  }
  function suggestionByKey(key) { return commonList().filter(function (g) { return g.key === key; })[0]; }
  function comboByIdNow(id) { return state.combos.filter(function (c) { return c.id === id; })[0]; }
  function itemsCal(items) {
    var by = foodsById();
    return items.reduce(function (s, it) { var f = by[it.food_id], sc = f && L.scaleFood(f, it.qty, it.unit); return s + (sc ? sc.calories : 0); }, 0);
  }
  function itemsNames(items) {
    var by = foodsById(), seen = {}, out = [];
    items.forEach(function (it) { if (!seen[it.food_id]) { seen[it.food_id] = true; out.push(by[it.food_id] ? by[it.food_id].name : 'Missing food'); } });
    return out;
  }
  function comboRow(name, sub, cal, attrs, extra, cls) {
    return '<div class="item plain combo-item' + (cls ? ' ' + cls : '') + '" ' + attrs + '><div class="main"><div class="n">' + name + '</div>' +
      '<div class="s">' + esc(sub) + '</div></div><div class="k' + (extra ? ' tight' : '') + '">' + L.fmtCal(cal) + '</div>' + (extra || '') + '</div>';
  }
  function slotWord(slot) {
    var g = group(slot);
    if (g && g.key === 'snacks') return 'snacks';
    return slot === 'am_snack' || slot === 'pm_snack' ? L.SLOT_LABELS[slot].replace('snack', 'snacks') : L.SLOT_LABELS[slot].toLowerCase();
  }

  // Add page: saved combos for this meal, then up to two suggestions that aren't saved yet.
  function renderAddCombos() {
    var saved = L.rankCombos(state.combos, state.entries, { slots: adding.slots, today: L.localDateISO(), query: adding.query });
    if (!adding.query) saved = saved.slice(0, 4);
    var keys = savedByKey(), sugg = adding.query ? [] : usableSuggestions().filter(function (g) {
      return adding.slots.indexOf(g.slot) !== -1 && !keys[g.key];
    }).slice(0, 2);
    var h = saved.map(function (c) {
      return comboRow(esc(c.name), itemsNames(c.items).join(' · '), itemsCal(c.items), 'data-action="add-combo" data-id="' + esc(c.id) + '"', '', adding.added['c:' + c.id] ? 'added' : '');
    }).join('') + sugg.map(function (g) {
      return comboRow(esc(L.comboName(g.items, foodsById())) + '<span class="tag">Suggested</span>', itemsNames(g.items).join(' · '), itemsCal(g.items),
        'data-action="add-suggestion" data-key="' + esc(g.key) + '"', '<button class="save-link" data-action="suggest-save" data-key="' + esc(g.key) + '" data-back="add">Save</button>',
        adding.added['s:' + g.key] ? 'added' : '');
    }).join('');
    $('add-combos').innerHTML = h ? '<div class="band-label">Combos</div>' + h : '';
  }
  function addItems(items, mark) {
    setBasket(L.basketAdd(basket, items.map(function (it) { return { key: uuid(), food_id: it.food_id, qty: it.qty, unit: it.unit }; }),
      { kind: 'new', slot: addingSlot(), viewDate: view.date, today: L.localDateISO(), nowSlot: L.slotNow() }));
    if (adding && mark) { adding.added[mark] = true; renderAddCombos(); renderAddFoot(); }
  }
  function usableItems(items) {
    var by = foodsById();
    // An item whose unit is unknown still goes in: its basket row says how to fix it.
    var ok = items.filter(function (it) { var f = by[it.food_id]; return f && !f.deleted_at; });
    if (ok.length < items.length) toast(plural(items.length - ok.length, 'food') + ' in it no longer exist' + (items.length - ok.length === 1 ? 's' : ''));
    return ok;
  }

  // Save sheet for a new combo (from the basket, a suggestion, or rename). `back` says where to return.
  var comboSave = null; // { items, back, slot, renameId }
  /* Editable amounts for the save sheet and the combo sheet: comboDraft = { id, items: [{ key, food_id, qty, unit }], dirty }.
     Rows look like the basket's (amount box, unit picker, calories). */
  var comboDraft = null;
  function draftItems(items) {
    var by = foodsById();
    return items.map(function (it) { var f = by[it.food_id]; return { key: uuid(), food_id: it.food_id, qty: it.qty, unit: f ? L.currentUnit(f, it.unit) : it.unit }; });
  }
  function comboRowsHTML(items) {
    var by = foodsById();
    return '<div class="combo-rows">' + items.map(function (it) {
      var f = by[it.food_id], k = esc(it.key);
      var unit = unitPick(f, it.unit, 'data-cu="' + k + '"');
      return '<div class="bgrid">' + thumbHTML(it.food_id) + '<input type="number" step="any" min="0" inputmode="decimal" data-cq="' + k + '" value="' + L.fmtQty(it.qty) + '" aria-label="Amount">' +
        '<div class="u">' + unit + '</div><div class="k" data-ck="' + k + '"></div><div class="n">' + esc(f ? f.name : 'Missing food') + '</div></div>';
    }).join('') + '</div>';
  }
  function updateComboDraft() {
    if (!comboDraft) return;
    var by = foodsById();
    comboDraft.items.forEach(function (it) {
      var f = by[it.food_id], sc = f && it.qty > 0 ? L.scaleFood(f, it.qty, it.unit) : null, c = document.querySelector('[data-ck="' + CSS.escape(it.key) + '"]');
      if (c) c.textContent = sc ? L.fmtCal(sc.calories) : '–';
    });
    var cal = L.fmtCal(itemsCal(comboDraft.items.filter(function (it) { return it.qty > 0; })));
    var t = $('combo-total'); if (t) t.textContent = cal;
    var sub = $('cs-sub'); if (sub) sub.textContent = plural(comboDraft.items.length, 'food') + ' · ' + cal + ' cal';
    var bar = $('combo-dirty'); if (bar) bar.hidden = !comboDraft.dirty;
  }
  function editComboDraft(key, patch) {
    comboDraft.items.forEach(function (it) { if (it.key === key) Object.assign(it, patch); });
    comboDraft.dirty = true;
    updateComboDraft();
  }
  function draftReady() {
    if (comboDraft.items.some(function (it) { return !(it.qty > 0); })) { toast('Each food needs an amount'); return null; }
    return comboDraft.items.map(function (it) { return { food_id: it.food_id, qty: it.qty, unit: it.unit }; });
  }

  // Save sheet for a new combo (from the basket or a suggestion), or rename. `back` says where to return.
  var comboSave = null; // { items, back, slot, renameId }
  function openComboSave(ctx) {
    comboSave = ctx;
    var rename = ctx.renameId ? comboByIdNow(ctx.renameId) : null;
    var name = rename ? rename.name : ctx.name || L.comboName(ctx.items, foodsById());
    if (!rename) comboDraft = { id: null, items: draftItems(ctx.items), dirty: false };
    showSheet('combo-save', '<h2>' + (rename ? 'Rename combo' : 'Save as combo') + '</h2><form id="combo-form" autocomplete="off" novalidate>' +
      '<div class="field"><label for="cs-name">Name</label><input type="text" id="cs-name" value="' + esc(name) + '"></div></form>' +
      (rename ? '' : '<p class="sheet-sub" id="cs-sub"></p>' + comboRowsHTML(comboDraft.items)) +
      '<div class="form-actions"><button class="btn-plain" data-action="combo-save-cancel">Cancel</button>' +
      '<button class="btn-primary" type="submit" form="combo-form">Save</button></div>');
    if (!rename) updateComboDraft();
  }
  function comboSaveDone() {
    var ctx = comboSave; comboSave = null;
    if (!ctx) return closeSheet();
    if (ctx.back === 'basket') openBasket();
    else if (ctx.back === 'add') openAdd(ctx.slot);
    else if (ctx.back === 'combo') openCombo(ctx.renameId, true);
    else { closeSheet(); render(); }
  }
  function submitComboSave() {
    var ctx = comboSave, name = $('cs-name').value.trim();
    if (!ctx) return;
    if (!name) { toast('Give the combo a name'); return; }
    var same = L.comboNamed(state.combos, name, ctx.renameId);
    var row, msg, items;
    if (ctx.renameId) {
      if (same) { toast('There is already a combo called ' + same.name); return; }
      row = Object.assign({}, comboByIdNow(ctx.renameId), { name: name }); msg = 'Renamed to ' + name;
    } else {
      items = draftReady(); if (!items) return;
      if (same) { row = Object.assign({}, same, { items: items }); msg = 'Updated ' + same.name; }
      else { row = L.makeCombo(uuid(), name, items); msg = 'Saved ' + name; }
    }
    save('combos', [row]).then(function () { toast(msg); comboSaveDone(); });
  }

  // A saved combo with editable amounts. Changes are kept only when Save changes is tapped;
  // Add to basket uses the amounts shown. keepDraft: coming back from Rename with edits in progress.
  function openCombo(id, keepDraft) {
    var c = comboByIdNow(id); if (!c) return;
    if (!keepDraft || !comboDraft || comboDraft.id !== id) comboDraft = { id: id, items: draftItems(c.items), dirty: false };
    showSheet('combo', '<h2>' + esc(c.name) + '</h2>' +
      '<p class="big-cal"><span id="combo-total"></span> <small>calories · ' + plural(c.items.length, 'food') + '</small></p>' +
      comboRowsHTML(comboDraft.items) +
      '<div class="combo-dirty" id="combo-dirty" hidden><span>Amounts changed</span><button class="btn-plain" data-action="combo-reset">Undo</button>' +
      '<button class="btn-primary" data-action="combo-save-amounts">Save changes</button></div>' +
      '<div class="form-actions"><button class="btn-plain danger" data-action="combo-delete" data-id="' + esc(c.id) + '">Delete</button>' +
      '<button class="btn-plain" data-action="combo-rename" data-id="' + esc(c.id) + '">Rename</button><span class="spacer"></span>' +
      '<button class="btn-primary" data-action="combo-basket" data-id="' + esc(c.id) + '">Add to basket</button></div>');
    updateComboDraft();
  }
  function saveComboAmounts() {
    var c = comboByIdNow(comboDraft.id), items = draftReady(); if (!c || !items) return;
    save('combos', [Object.assign({}, c, { items: items })]).then(function () {
      comboDraft.dirty = false; updateComboDraft(); toast('Saved ' + c.name);
    });
  }
  function deleteCombo(id) {
    var c = comboByIdNow(id); if (!c) return;
    save('combos', [Object.assign({}, c, { deleted_at: new Date().toISOString() })]).then(function () {
      closeSheet(); render();
      toast('Deleted ' + c.name, { label: 'Undo', fn: function () { save('combos', [Object.assign({}, c, { deleted_at: null })]).then(render); } });
    });
  }
  function renderComboList() {
    var list = L.rankCombos(state.combos, state.entries, { query: view.foodQuery });
    $('food-count').textContent = plural(list.length, 'combo');
    $('food-list').innerHTML = list.map(function (c) {
      return comboRow(esc(c.name), itemsNames(c.items).join(' · '), itemsCal(c.items), 'data-action="combo-open" data-id="' + esc(c.id) + '"');
    }).join('') + (list.length ? '' : '<p class="empty-note">' + (view.foodQuery ? 'No matching combos' : 'No combos yet') + '</p>') +
      '<p class="count-line">Save a combo from the basket, or from Common combinations in Trends.</p>';
  }

  // Trends: foods often logged in the same meal, from all history.
  function commonCombosHTML() {
    var keys = savedByKey(), by = foodsById();
    var list = usableSuggestions().slice(0, 8);
    if (!list.length) return '';
    return '<div class="band-label trend-combos">Common combinations</div>' + list.map(function (g) {
      var names = itemsNames(g.items);
      var sub = g.count + ' meals, mostly ' + slotWord(g.slot) + (names.length > 2 ? ' · ' + names.join(' · ') : '');
      var saved = keys[g.key];
      return comboRow(esc(L.comboName(g.items, by)), sub, itemsCal(g.items), '', saved
        ? '<span class="save-link done">Saved</span>'
        : '<button class="save-link" data-action="suggest-save" data-key="' + esc(g.key) + '" data-back="trends">Save</button>', 'static');
    }).join('') + '<p class="count-line">Foods logged together in at least 3 meals, from all your history.</p>';
  }

  /* ---------- recipes: a food made from other foods, logged by the serving ---------- */
  var recipeDraft = null; // { id, convert, name, servings, items: [{ key, food_id, qty, unit }] }
  function openNewChoice() {
    showSheet('new', '<h2>New</h2><button class="choice" data-action="new-food"><b>Food</b><span>Paste from Food label reader, or type it in</span></button>' +
      '<button class="choice" data-action="new-recipe"><b>Recipe</b><span>Made from foods you already have; logs by the serving</span></button>');
  }
  function openRecipe(food, convert) {
    foodDraft = null; // coming from the food page ("Turn into a recipe")
    recipeDraft = {
      id: food ? food.id : '', convert: !!convert, name: food ? food.name : '',
      servings: food && food.recipe ? food.recipe.servings : '', thumb: food ? L.safeThumb(food.thumb) : null, thumbChanged: false,
      items: food && food.recipe ? draftItems(food.recipe.items) : []
    };
    renderRecipePage();
  }
  function renderRecipePage() {
    var d = recipeDraft, food = d.id ? foodById(d.id) : null, by = foodsById();
    adding = null;
    var h = '<div class="screen-head"><button class="ibtn" data-action="sheet-close" aria-label="Close">' + ICON.close + '</button>' +
      '<h2>' + (d.convert ? 'Turn into a recipe' : food ? 'Edit recipe' : 'New recipe') + '</h2></div>' +
      '<form id="recipe-form" class="screen-body ff" autocomplete="off" novalidate>' + photoRowHTML() + '<div class="ff-main">' +
      '<div class="field"><label for="rf-name">Name</label><input type="text" id="rf-name" value="' + esc(d.name) + '"></div>' +
      '<label class="servings" for="rf-servings"><span>Makes</span><input type="number" id="rf-servings" step="any" min="0" inputmode="decimal" value="' + esc(d.servings === '' ? '' : L.fmtQty(d.servings)) + '"><span>servings</span></label></div>' +
      '<div class="band-label">Ingredients</div><div id="rf-list">' + (d.items.length ? d.items.map(function (it) {
        var f = by[it.food_id], k = esc(it.key);
        var unit = unitPick(f, it.unit, 'data-rf-unit="' + k + '"');
        var content = '<div class="bgrid">' + thumbHTML(it.food_id) + '<input type="number" step="any" min="0" inputmode="decimal" data-rf-qty="' + k + '" value="' + L.fmtQty(it.qty) + '" aria-label="Amount">' +
          '<div class="u">' + unit + '</div><div class="k" data-rf-cal="' + k + '"></div>' +
          '<div class="n">' + esc(f ? f.name : 'Missing food') + '</div></div>';
        return swipeRow(actBtn('act-delete', 'Remove', 'rf-remove', 'data-key="' + k + '"'), content, 'basket-row');
      }).join('') : '<p class="empty-note rf-empty">No ingredients yet</p>') + '</div>' +
      '<button type="button" class="ff-addunit" data-action="rf-add">' + ICON.plusCircle + 'Add an ingredient</button>' +
      '<div class="total-band static" id="rf-total"></div><div class="macros" id="rf-macros"></div><div class="rf-whole" id="rf-whole"></div>' +
      '<div class="band-label">Nutrients per serving</div><div id="rf-nuts"></div></form>' +
      '<div class="screen-foot">' + (food && !d.convert ? '<button type="button" class="btn-plain" data-action="food-archive" data-id="' + esc(food.id) + '">' + (food.archived ? 'Unarchive' : 'Archive') + '</button>' : '') +
      '<span></span><button type="submit" form="recipe-form" class="btn-primary">Save</button></div>';
    showSheet('recipe', h, 'full');
    renderPhotoRow();
    updateRecipeTotals();
  }
  function updateRecipeTotals() {
    var d = recipeDraft, servings = d.servings > 0 ? d.servings : 1;
    var t = L.recipeTotals({ servings: servings, items: d.items }, foodsById());
    t.lines.forEach(function (l) {
      var c = document.querySelector('[data-rf-cal="' + CSS.escape(l.item.key) + '"]');
      if (c) c.textContent = l.scaled ? L.fmtCal(l.scaled.calories) : '–';
    });
    var any = d.items.length > 0;
    $('rf-total').innerHTML = 'Per serving<span class="k">' + (any ? L.fmtCal(t.calories) + ' cal' : '–') + '</span>';
    function mac(key, label) { var v = t.nutrients[key]; return '<div><b>' + (v === null ? '–' : L.fmtAmount(v, 'g') + ' g') + '</b> ' + label + '</div>'; }
    $('rf-macros').innerHTML = mac('protein_g', 'protein') + mac('carbs_g', 'carbs') + mac('fat_g', 'fat');
    $('rf-whole').textContent = 'Whole recipe: ' + L.fmtCal(t.whole) + ' cal' + (d.servings > 0 ? '' : ' · fill in the servings');
    $('rf-nuts').innerHTML = L.NUTRIENTS.map(function (n) {
      var v = t.nutrients[n.key], k = t.known[n.key];
      var note = !any ? '' : !k.known ? 'No values' : k.known < k.of ? k.known + ' of ' + k.of + ' ingredients' : '';
      return '<div class="ff-nut rf-nut"><span>' + esc(n.label) + (note ? '<small>' + note + '</small>' : '') + '</span>' +
        '<span class="v">' + (v === null ? '–' : esc(L.fmtAmount(v, n.unit === 'g' ? 'g' : n.unit))) + '</span><span class="u">' + n.unit + '</span></div>';
    }).join('');
  }
  function readRecipeHead() {
    if (!recipeDraft || !$('rf-name')) return;
    recipeDraft.name = $('rf-name').value;
    var sv = $('rf-servings').value.trim();
    recipeDraft.servings = sv === '' ? '' : parseFloat(sv) || 0;
  }
  function pickIngredient(f) {
    var last = L.lastUsed(state.entries, f);
    recipeDraft.items.push({ key: uuid(), food_id: f.id, qty: last.qty, unit: last.unit });
    renderRecipePage();
    var body = $('recipe-form'); if (body) body.scrollTop = $('rf-list').offsetTop + $('rf-list').offsetHeight - 200;
  }
  function submitRecipe(answers) {
    readRecipeHead();
    var d = recipeDraft, name = d.name.trim();
    if (!name) { toast('Give the recipe a name'); return; }
    if (!(d.servings > 0)) { toast('Fill in how many servings it makes'); return; }
    if (!d.items.length) { toast('Add at least one ingredient'); return; }
    if (d.items.some(function (it) { return !(it.qty > 0); })) { toast('Each ingredient needs an amount'); return; }
    var by = foodsById(), t = L.recipeTotals({ servings: d.servings, items: d.items }, by);
    if (!t.ok) { toast('An ingredient is missing'); return; }
    var existing = d.id ? foodById(d.id) : null;
    var same = L.sameFood(state.foods, name, existing ? existing.brand : null, d.id);
    if (same) { toast('You already have a food called ' + same.name); return; }
    var base = existing || L.makeFood(uuid(), { name: name, base_qty: 1, base_unit: 'serving', calories: 0, source: 'manual' });
    var turning = existing && !existing.recipe; // Turn into a recipe: its old units are replaced
    var row = L.recipeFood(Object.assign({}, base, { name: name }, d.thumbChanged ? { thumb: d.thumb } : {}, turning ? { units: [] } : {}), { servings: d.servings, items: d.items }, by);
    if (turning) {
      var plan = L.planUnits(existing, row, { uses: L.unitUses(existing.id, usesData()), answers: answers || {} });
      if (plan.ask) {
        askUnit(plan.ask, existing, function (ans) { var a = Object.assign({}, answers); a[plan.ask.from] = ans; submitRecipe(a); });
        return;
      }
      row = plan.food;
    }
    save('foods', [row]).then(function () {
      closeSheet(); renderFoods();
      toast((existing ? 'Saved ' : 'Added ') + name + ' · ' + L.fmtCal(row.calories) + ' cal per serving');
    });
  }

  /* ---------- unit questions (rules in misc/data-and-sync.md) ----------
     When a food loses a unit that entries, combos, recipes or the basket still use, and calories per
     unit don't match its replacement, one question at a time is shown over the page: is it the same
     unit with a new name, or a different unit (1 old = n new)? Logic.planUnits / unitRepairs decide
     when to ask; Cancel leaves everything as it was. */
  var asking = null; // { q, onAnswer, onCancel }
  function usesData() { return { entries: state.entries, combos: state.combos, foods: state.foods, basket: basket }; }
  function usesPhrase(u, unit) {
    var parts = [];
    if (u.entries) parts.push(u.entries === 1 ? 'a past entry' : 'past entries');
    if (u.combos) parts.push(u.combos === 1 ? 'a combo' : 'combos');
    if (u.recipes) parts.push(u.recipes === 1 ? 'a recipe' : 'recipes');
    if (u.basket) parts.push('your basket');
    var t = parts.length > 1 ? parts.slice(0, -1).join(', ') + ' and ' + parts[parts.length - 1] : parts[0] || 'something';
    var one = parts.length === 1 && (/^a /.test(t) || t === 'your basket');
    return t.charAt(0).toUpperCase() + t.slice(1) + ' still ' + (one ? 'uses ' : 'use ') + unit + '.';
  }
  function askUnit(q, food, onAnswer, onCancel) {
    closeAsk();
    asking = { q: q, onAnswer: onAnswer, onCancel: onCancel || null };
    var from = '<b>' + esc(q.from) + '</b>', to = '<b>' + esc(q.to) + '</b>';
    var head = q.kind === 'removed' ? 'You removed ' + from + '.'
      : q.kind === 'repair' ? '<b>' + esc(food ? food.name : 'This food') + '</b> no longer has the unit ' + from + '.'
      : 'You changed ' + from + ' to ' + to + '.';
    var same = q.kind === 'removed' ? 'Same as ' + to : q.kind === 'repair' ? 'Same unit, now called ' + to : 'Same unit, new name';
    // The suggestion shown as "1 old = x new", or "x old = 1 new" when below 1.
    var sp = q.suggest > 0 ? L.unitPair({ factor: q.suggest }) : { qty: 1, base: null };
    var sq = L.fmtQty(sp.qty), sx = sp.base === null ? '' : L.fmtQty(sp.base);
    var el = document.createElement('div');
    el.className = 'ask-layer'; el.id = 'ask-layer'; el.dataset.action = 'ask-cancel';
    el.innerHTML = '<div class="ask" role="dialog" aria-modal="true" aria-labelledby="ask-title">' +
      '<p id="ask-title">' + head + ' ' + esc(usesPhrase(q.uses, q.from)) + '</p>' +
      '<label class="ask-opt"><input type="radio" name="ask-choice" value="same"><span>' + same + '</span></label>' +
      '<label class="ask-opt"><input type="radio" name="ask-choice" value="diff" id="ask-diff"><span>' + (q.kind === 'removed' ? 'Keep it' : 'Different unit') + ':</span>' +
      '<span class="ask-conv"><input type="number" id="ask-q" step="any" min="0" inputmode="decimal" aria-label="Amount of ' + esc(q.from) + '" value="' + esc(sq) + '">' +
      '<span>' + esc(q.from) + ' =</span>' +
      '<input type="number" id="ask-x" step="any" min="0" inputmode="decimal" aria-label="Amount of ' + esc(q.to) + '" value="' + esc(sx) + '">' +
      '<span>' + esc(q.to) + '</span></span></label>' +
      '<p class="ask-err" id="ask-err" role="alert"></p>' +
      '<div class="form-actions"><button type="button" class="btn-plain" data-action="ask-cancel">Cancel</button><span class="spacer"></span>' +
      '<button type="button" class="btn-primary" data-action="ask-ok">Save</button></div></div>';
    document.body.appendChild(el);
  }
  function closeAsk() { var el = $('ask-layer'); if (el) el.remove(); asking = null; }
  function cancelAsk() { var a = asking; closeAsk(); if (a && a.onCancel) a.onCancel(); }
  function answerAsk() {
    if (!asking) return;
    var pick = document.querySelector('input[name="ask-choice"]:checked'), x = parseFloat($('ask-x').value), n = parseFloat($('ask-q').value);
    if (!pick) { $('ask-err').textContent = 'Choose one'; return; }
    if (pick.value === 'diff' && !(x > 0 && n > 0)) { $('ask-err').textContent = 'Both amounts must be above 0'; return; }
    var a = asking; closeAsk();
    a.onAnswer(pick.value === 'same' ? { same: true } : { factor: x / n, qty: n, base: x });
  }

  // Units of one food that entries, combos, recipes or the basket use but the food no longer has
  // (it was edited before hidden units existed). Matching ones are fixed without asking; the rest
  // are asked one by one. then() runs when nothing is left to ask; onCancel when a question is cancelled.
  function askFoodUnits(foodId, then, onCancel) {
    var r = L.unitRepairs(usesData(), foodId), qs = r.ask;
    (r.fixed.length ? saveUnitFixes(r.fixed) : Promise.resolve()).then(function () {
      if (!qs.length) { if (then) then(); return; }
      var q = qs[0];
      askUnit(q, foodById(foodId), function (ans) {
        saveUnitFixes([L.answerUnit(foodById(foodId), q, ans)]).then(function () { askFoodUnits(foodId, then, onCancel); });
      }, onCancel);
    });
  }
  // Save repaired foods, and recalculate recipes that use them (they may have been saved too low).
  function saveUnitFixes(rows) {
    var by = {}; rows.forEach(function (f) { by[f.id] = f; });
    var foods = state.foods.map(function (f) { return by[f.id] || f; }), more = {};
    rows.forEach(function (f) {
      L.refreshRecipes(foods, f.id).rows.forEach(function (g) { if (!by[g.id]) more[g.id] = g; });
    });
    return save('foods', rows.concat(Object.keys(more).map(function (k) { return more[k]; })));
  }
  // After a copy: ask about the first basket item whose unit is unknown, then the next.
  function askBasketUnits() {
    var l = L.basketLines(basket, foodsById()).filter(function (x) { return x.problem === 'unit'; })[0];
    if (!l) return;
    askFoodUnits(l.food.id, function () { if (sheetKind === 'basket') { renderBasketList(); askBasketUnits(); } });
  }
  // Once after the first sync: fix what can be fixed, note what needs an answer (shown in the menu).
  var repairReport = null;
  function runUnitRepair() {
    return loadAll().then(function () {
      var r = L.unitRepairs(usesData()), seen = {};
      repairReport = { fixed: r.fixed.map(function (f) { return f.name; }), ask: [] };
      r.ask.forEach(function (q) { if (!seen[q.food.id]) { seen[q.food.id] = true; repairReport.ask.push(q.food.name); } });
      if (window.console && (r.fixed.length || r.ask.length)) console.info('Food Log unit check', repairReport);
      if (!r.fixed.length) return;
      return saveUnitFixes(r.fixed).then(function () {
        render(); if (sheetKind === 'basket') renderBasketList();
        toast('Kept old units working for ' + repairReport.fixed.join(', '));
      });
    }).catch(function (e) { toast('Unit check failed: ' + (e && e.message)); });
  }

  /* ---------- export ---------- */
  function download(name, text, type) {
    var url = URL.createObjectURL(new Blob([text], { type: type }));
    var a = document.createElement('a');
    a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 10000);
  }
  function exportJSON() {
    download('food-log-backup-' + L.localDateISO() + '.json', JSON.stringify(L.exportBackup(state), null, 1), 'application/json');
    toast('Exported ' + plural(L.live(state.foods).length, 'food') + ' and ' + plural(L.live(state.entries).length, 'entry', 'entries'));
  }
  function exportCSV() {
    download('food-log-entries-' + L.localDateISO() + '.csv', L.entriesCSV(state.entries, state.foods), 'text/csv');
    toast('Exported ' + plural(L.live(state.entries).length, 'entry', 'entries'));
  }

  /* ---------- menu + sync status ---------- */
  // The service worker's cache name, e.g. "food-log-v4", shown at the bottom of the menu.
  var appVersion = '';
  if (window.caches) {
    caches.keys().then(function (keys) {
      appVersion = keys.filter(function (k) { return k.indexOf('food-log-') === 0; }).sort().pop() || '';
      var el = $('app-version'); if (el) el.textContent = appVersion;
    }).catch(function () { /* ignore */ });
  }
  function ago(ms) {
    var s = Math.round((Date.now() - ms) / 1000);
    if (s < 60) return 'just now';
    if (s < 3600) return Math.round(s / 60) + ' min ago';
    if (s < 86400) return Math.round(s / 3600) + ' h ago';
    return Math.round(s / 86400) + ' d ago';
  }
  function syncLine(st) {
    if (!st.signedIn) return st.pending ? st.pending + ' changes saved on this device only' : 'Saved on this device only';
    if (st.phase === 'signing-in') return 'Signing in…';
    if (st.phase === 'syncing') return 'Syncing…';
    if (st.phase === 'offline') return 'Offline. ' + st.pending + ' changes waiting.';
    if (st.phase === 'error') return 'Sync failed: ' + st.error;
    if (st.pending) return st.pending + ' changes waiting';
    return st.syncedAt ? 'Synced ' + ago(st.syncedAt) : 'Signed in';
  }
  function renderMenu() {
    var st = Sync.status();
    var dot = $('sync-dot');
    dot.className = 'sync-dot' + (st.phase === 'error' ? ' error' : st.pending ? ' pending' : '');
    var h = '<div class="menu-section"><p class="menu-title">Sync</p>' +
      '<p class="menu-line' + (st.phase === 'error' ? ' err' : '') + '">' + esc(syncLine(st)) + '</p>';
    if (st.signedIn) {
      h += '<p class="menu-line">' + esc(st.email || '') + '</p>' +
        '<div class="form-actions" style="justify-content:flex-start"><button class="btn-plain" data-action="sync-now">Sync now</button>' +
        '<button class="btn-plain" data-action="sign-out">Sign out</button></div>' +
        '<p class="menu-line" style="margin:8px 0 0">Signing out also signs out Meal Planner, Journal and Well Tended on this device.</p>';
    } else {
      h += '<button class="btn-primary btn-block" data-action="sign-in">Sign in with Google</button>' +
        '<p class="menu-line" style="margin:8px 0 0">Same account as Meal Planner, Journal and Well Tended.</p>';
    }
    h += '</div><div class="menu-section"><p class="menu-title">Day view</p>' +
      '<div class="menu-seg"><span>Snacks</span><div class="seg" role="group" aria-label="Snacks">' + [['separate', 'Separate'], ['combined', 'Combined']].map(function (o) {
        return '<button data-action="snack-view" data-view="' + o[0] + '"' + (o[0] === view.snacks ? ' class="on" aria-pressed="true"' : ' aria-pressed="false"') + '>' + o[1] + '</button>';
      }).join('') + '</div></div>' +
      '</div><div class="menu-section"><p class="menu-title">Data</p>' +
      '<button class="btn-plain btn-block" data-action="import-pick">Import Track CSV</button>' +
      '<button class="btn-plain btn-block" data-action="export-json">Export JSON backup</button>' +
      '<button class="btn-plain btn-block" data-action="export-csv">Export entries CSV</button>' +
      '<button class="btn-plain btn-block" data-action="thumbs-pick">Import thumbnails</button>' +
      (repairReport && (repairReport.fixed.length || repairReport.ask.length) ? '<p class="menu-line" style="margin:10px 0 0">' +
        (repairReport.fixed.length ? 'Old units kept working for ' + esc(repairReport.fixed.join(', ')) + '. ' : '') +
        (repairReport.ask.length ? 'Units to check (open in Foods): ' + esc(repairReport.ask.join(', ')) + '.' : '') + '</p>' : '') + '</div>' +
      '<p class="menu-line" id="app-version" style="margin:12px 0 0;font-size:11px">' + esc(appVersion) + '</p>';
    $('menu-panel').innerHTML = h;
  }
  // Display only: changes no entries. The menu stays open and the page keeps its scroll position.
  function setSnackView(v) {
    view.snacks = L.snackView(v);
    try { localStorage.setItem('food-log-snack-view', view.snacks); } catch (e) {}
    renderMenu();
    if (view.tab === 'day') { var y = window.scrollY; renderDay(); if (window.scrollY !== y) window.scrollTo(0, y); }
  }
  function toggleMenu(open) {
    var p = $('menu-panel');
    open = open === undefined ? !p.classList.contains('open') : open;
    p.classList.toggle('open', open);
    $('menu-btn').setAttribute('aria-expanded', String(open));
    if (open) renderMenu();
  }

  /* ---------- tabs ---------- */
  function setTab(t) {
    view.tab = t;
    document.querySelectorAll('.tab').forEach(function (b) { b.classList.toggle('active', b.dataset.tab === t); });
    document.querySelectorAll('.panel').forEach(function (p) { p.classList.toggle('active', p.id === 'panel-' + t); });
    render();
  }
  function render() { if (view.tab === 'day') renderDay(); else if (view.tab === 'trends') renderTrends(); else renderFoods(); }

  /* ---------- events ---------- */
  document.addEventListener('click', function (ev) {
    if (swallowClick) { swallowClick = false; if (!ev.target.closest('.swipe-actions')) return; }
    if (openSwipe && !ev.target.closest('.swipe-actions')) { closeSwipe(); return; }
    var tab = ev.target.closest('.tab');
    if (tab) { setTab(tab.dataset.tab); return; }
    if (ev.target.closest('#menu-btn')) { toggleMenu(); return; }
    var el = ev.target.closest('[data-action]');
    if (!ev.target.closest('.header-menu')) toggleMenu(false);
    if (!el) return;
    var a = el.dataset.action;
    if (a === 'sheet-close') { if (el === ev.target || el.tagName === 'BUTTON') closeSheet(); return; }
    if (a === 'toast-action') { var fn = toastAction; hideToast(); if (fn) fn(); return; }
    closeSwipe();
    if (a === 'day-prev') { view.date = L.addDays(view.date, -1); renderDay(); }
    else if (a === 'day-nutrition') openDayNutrition();
    else if (a === 'meal-nutrition') openMealNutrition(el.dataset.slot);
    else if (a === 'meal-copy') { var mc = dayEntries(view.date, el.dataset.slot); if (mc.length) copyToBasket(mc); }
    else if (a === 'meal-delete') {
      var md = dayEntries(view.date, el.dataset.slot);
      if (md.length) { if (sheetKind) closeSheet(); deleteEntries(md, slotLabel(el.dataset.slot).toLowerCase()); }
    }
    else if (a === 'entry-open') openEntry(el.dataset.id);
    else if (a === 'entry-copy') { var ec = entryById(el.dataset.id); if (ec) copyToBasket([ec]); }
    else if (a === 'entry-delete') { var ed = entryById(el.dataset.id); if (ed) { if (sheetKind) closeSheet(); deleteEntries([ed], L.entryName(ed, foodsById())); } }
    else if (a === 'entry-save') saveEntry();
    else if (a === 'add-open') openAdd(el.dataset.slot);
    else if (a === 'add-food') addFood(el.dataset.id);
    else if (a === 'basket-open') openBasket();
    else if (a === 'basket-more') openAdd(basket.slot || L.slotNow());
    else if (a === 'basket-remove') removeBasketItem(el.dataset.key);
    else if (a === 'basket-clear') clearBasket();
    else if (a === 'basket-nutrition') openBasketNutrition();
    else if (a === 'basket-log') { el.disabled = true; logBasket(); }
    else if (a === 'day-next') { view.date = L.addDays(view.date, 1); renderDay(); }
    else if (a === 'trend-range') {
      trend.range = el.dataset.range;
      try { localStorage.setItem('food-log-trend-range', trend.range); } catch (e) {}
      renderTrends();
    }
    else if (a === 'week-open') openWeek(el.dataset.start);
    else if (a === 'week-day') { closeSheet(); view.date = el.dataset.date; setTab('day'); }
    else if (a === 'food-new') openNewChoice();
    else if (a === 'new-food') openFoodForm(null);
    else if (a === 'new-recipe') openRecipe(null);
    else if (a === 'food-open') {
      var foId = el.dataset.id;
      var openFo = function () { var fo = foodById(foId); if (fo && fo.recipe) openRecipe(fo); else openFoodForm(fo); };
      askFoodUnits(foId, openFo, openFo); // a cancelled question still opens the food
    }
    else if (a === 'unit-fix') {
      var then = el.dataset.then, eid = el.dataset.id;
      askFoodUnits(el.dataset.food, function () { if (then === 'entry') openEntry(eid, true); else if (then === 'basket' && sheetKind === 'basket') renderBasketList(); });
    }
    else if (a === 'ask-ok') answerAsk();
    else if (a === 'ask-cancel') { if (el === ev.target || el.tagName === 'BUTTON') cancelAsk(); }
    else if (a === 'ff-to-recipe') openRecipe(foodById(el.dataset.id), true);
    else if (a === 'foods-mode') { view.foodsMode = el.dataset.mode; renderFoods(); }
    else if (a === 'add-combo') { var ac = comboByIdNow(el.dataset.id), ai = ac ? usableItems(ac.items) : []; if (ai.length) addItems(ai, 'c:' + ac.id); }
    else if (a === 'add-suggestion') { var sg = suggestionByKey(el.dataset.key); if (sg) addItems(sg.items, 's:' + sg.key); }
    else if (a === 'suggest-save') { var ss = suggestionByKey(el.dataset.key); if (ss) openComboSave({ items: ss.items, back: el.dataset.back, slot: adding && adding.slot }); }
    else if (a === 'combo-save-basket') openComboSave({ items: basket.items, back: 'basket' });
    else if (a === 'combo-save-cancel') comboSaveDone();
    else if (a === 'combo-open') openCombo(el.dataset.id);
    else if (a === 'combo-delete') deleteCombo(el.dataset.id);
    else if (a === 'combo-rename') openComboSave({ renameId: el.dataset.id, back: 'combo' });
    else if (a === 'combo-basket') {
      var cb = comboByIdNow(el.dataset.id), cd = cb && comboDraft && comboDraft.id === cb.id ? draftReady() : cb && cb.items;
      var ci = cd ? usableItems(cd) : [];
      if (ci.length) { adding = null; addItems(ci); openBasket(); askBasketUnits(); }
    }
    else if (a === 'combo-save-amounts') saveComboAmounts();
    else if (a === 'combo-reset') openCombo(comboDraft.id);
    else if (a === 'add-back') { if (recipeDraft) renderRecipePage(); else closeSheet(); }
    else if (a === 'rf-add') { readRecipeHead(); openAdd(null, true); }
    else if (a === 'rf-remove') {
      readRecipeHead();
      recipeDraft.items = recipeDraft.items.filter(function (it) { return it.key !== el.dataset.key; });
      renderRecipePage();
    }
    else if (a === 'food-archive') {
      var f = foodById(el.dataset.id);
      save('foods', [Object.assign({}, f, { archived: !f.archived })]).then(function () {
        closeSheet(); renderFoods(); toast(f.archived ? 'Unarchived' : 'Archived');
      });
    }
    else if (a === 'toggle-archived') { ev.preventDefault(); view.showArchived = !view.showArchived; renderFoods(); }
    else if (a === 'sign-in') Sync.signIn().catch(function () { toast('Could not start sign-in'); });
    else if (a === 'snack-view') setSnackView(el.dataset.view);
    else if (a === 'sign-out') { Sync.signOut(); renderMenu(); }
    else if (a === 'sync-now') Sync.syncNow();
    else if (a === 'import-pick') { var fi = $('import-file'); fi.value = ''; fi.click(); }
    else if (a === 'thumbs-pick') { var tf = $('thumbs-file'); tf.value = ''; tf.click(); }
    else if (a === 'export-json') { toggleMenu(false); exportJSON(); }
    else if (a === 'export-csv') { toggleMenu(false); exportCSV(); }
    else if (a === 'paste-clipboard') pasteFromClipboard();
    else if (a === 'ff-open-paste') openPasteBox();
    else if (a === 'ff-use-label') useLabelName();
    else if (a === 'photo-pick') { var pf = $('photo-file'); pf.value = ''; pf.click(); }
    else if (a === 'photo-remove') { var pd = photoDraft(), was = pd && pd.thumb; setDraftThumb(null); if (was) toast('Photo removed', { label: 'Undo', fn: function () { if (photoDraft() === pd) setDraftThumb(was); } }); }
    else if (a === 'ff-add-unit') addUnitRow();
    else if (a === 'ff-rescale') openRescale();
    else if (a === 'rs-cancel') closeRescale();
    else if (a === 'rs-apply') applyRescale();
    else if (a === 'mm-keep') answerMismatch(false);
    else if (a === 'mm-adjust') answerMismatch(true, parseFloat(el.dataset.from), parseFloat(el.dataset.to));
    else if (a === 'ff-remove-unit') el.closest('.ff-unit-row').remove();
    else if (a === 'ff-add-anyway') { foodDraft.dupOk = true; setNotice(''); submitFoodForm(); }
    else if (a === 'ff-update-existing') {
      foodDraft.id = el.dataset.id; foodDraft.dupOk = true; setNotice('');
      if (!foodDraft.thumbChanged) { var ue = foodById(el.dataset.id); foodDraft.thumb = ue ? L.safeThumb(ue.thumb) : null; renderPhotoRow(); }
      $('ff-title').textContent = 'Update food'; toast('Save to update it');
    }
    else if (a === 'import-go') { el.disabled = true; runImport(); }
    else if (a === 'thumbs-go') { el.disabled = true; runThumbImport(); }
  });
  document.addEventListener('input', function (ev) {
    var t = ev.target;
    if (t.id === 'food-search') { view.foodQuery = t.value; renderFoods(true); }
    else if (t.id === 'ff-paste') applyPaste(t.value);
    else if (t.id === 'ff-unit') { Array.prototype.forEach.call(document.querySelectorAll('#ff-units .u-base'), function (b) { b.textContent = t.value.trim(); }); updateRescale(); }
    else if (t.closest && t.closest('#food-form') && rescaleOpen()) updateRescale(); // the box follows the form, unsaved edits included
    else if (t.id === 'add-search') { adding.query = t.value; renderAddList(); }
    else if (t.id === 'ask-x' || t.id === 'ask-q') { var dr = $('ask-diff'); if (dr) dr.checked = true; }
    else if (t.id === 'en-qty') updateEntryDraft();
    else if (t.dataset && t.dataset.bkQty) editBasketItem(t.dataset.bkQty, { qty: parseFloat(t.value) || 0 });
    else if (t.dataset && t.dataset.cq && comboDraft) editComboDraft(t.dataset.cq, { qty: parseFloat(t.value) || 0 });
    else if (t.id === 'rf-name' || t.id === 'rf-servings') { readRecipeHead(); if (t.id === 'rf-servings') updateRecipeTotals(); }
    else if (t.dataset && t.dataset.rfQty && recipeDraft) {
      recipeDraft.items.forEach(function (it) { if (it.key === t.dataset.rfQty) it.qty = parseFloat(t.value) || 0; });
      updateRecipeTotals();
    }
  });
  document.addEventListener('change', function (ev) {
    if (ev.target.id === 'import-file' && ev.target.files[0]) {
      toggleMenu(false); toast('Reading ' + ev.target.files[0].name + '…'); readImport(ev.target.files[0]); return;
    }
    if (ev.target.id === 'thumbs-file' && ev.target.files[0]) { toggleMenu(false); readThumbImport(ev.target.files[0]); return; }
    if (ev.target.dataset && ev.target.dataset.ti && thumbImport) { thumbImport.items[+ev.target.dataset.ti].tick = ev.target.checked; updateThumbCount(); return; }
    if (ev.target.id === 'photo-file') { if (ev.target.files[0]) photoChosen(ev.target.files[0]); return; }
    var t = ev.target;
    if (t.id === 'day-picker' && t.value) { view.date = t.value; renderDay(); }
    else if (t.id === 'food-sort') {
      view.foodSort = t.value;
      try { localStorage.setItem('food-log-food-sort', t.value); } catch (e) {}
      renderFoods(true);
    }
    else if (t.id === 'en-unit') updateEntryDraft();
    else if (t.id === 'rs-unit') updateRescale();
    else if (t.id === 'trend-key') { trend.key = t.value; renderTrends(); }
    else if ((t.id === 'trend-from' || t.id === 'trend-to') && t.value) { trend.custom[t.id === 'trend-from' ? 'from' : 'to'] = t.value; renderTrends(); }
    else if (t.id === 'bk-date' && t.value) { setBasket(Object.assign({}, basket, { date: t.value })); renderWhen(); }
    else if (t.id === 'bk-slot') { setBasket(Object.assign({}, basket, { slot: t.value })); renderWhen(); }
    else if (t.dataset && t.dataset.bkUnit) { editBasketItem(t.dataset.bkUnit, { unit: t.value }); renderBasketList(); }
    else if (t.dataset && t.dataset.cu && comboDraft) { t.previousElementSibling.textContent = t.value; editComboDraft(t.dataset.cu, { unit: t.value }); }
    else if (t.dataset && t.dataset.rfUnit && recipeDraft) {
      t.previousElementSibling.textContent = t.value;
      recipeDraft.items.forEach(function (it) { if (it.key === t.dataset.rfUnit) it.unit = t.value; });
      updateRecipeTotals();
    }
  });
  document.addEventListener('submit', function (ev) {
    if (ev.target.id === 'food-form') {
      ev.preventDefault();
      if (foodDraft) foodDraft.toBasket = !!(ev.submitter && ev.submitter.dataset.then === 'basket');
      submitFoodForm();
    }
    else if (ev.target.id === 'recipe-form') { ev.preventDefault(); submitRecipe(); }
    else if (ev.target.id === 'combo-form') { ev.preventDefault(); submitComboSave(); }
  });
  // A day left open past midnight moves on to the new today when the app comes back.
  var lastToday = view.date;
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) return;
    var t = L.localDateISO();
    if (t !== lastToday) { if (view.date === lastToday) view.date = t; lastToday = t; render(); }
  });

  /* ---------- start ---------- */
  loadAll().then(function () {
    return store.getMeta('basket').then(function (b) { setBasket(b && Array.isArray(b.items) ? b : L.emptyBasket()); });
  }).then(function () {
    render();
    return Sync.init({
      onChange: renderMenu,
      onError: toast,
      onPulled: function () { loadAll().then(function () { setBasket(basket); render(); if (sheetKind === 'basket') renderBasketList(); }); }
    }).then(runUnitRepair, function (e) { runUnitRepair(); throw e; });
  }).catch(function (e) { toast('Could not open storage: ' + (e && e.message)); });

  // Anything that goes wrong shows up instead of failing silently.
  window.addEventListener('error', function (e) { toast('Error: ' + (e.message || 'unknown')); });
  window.addEventListener('unhandledrejection', function (e) { toast('Error: ' + ((e.reason && e.reason.message) || e.reason)); });

  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    window.addEventListener('load', function () { navigator.serviceWorker.register('sw.js'); });
  }
})();
