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
  var view = { tab: 'day', date: L.localDateISO(), foodQuery: '', showArchived: false, foodSort: 'used' };
  try { var savedSort = localStorage.getItem('food-log-food-sort'); if (L.FOOD_SORTS.some(function (o) { return o[0] === savedSort; })) view.foodSort = savedSort; } catch (e) {}
  var basket = L.emptyBasket();

  var ICON = {
    left: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 18l-6-6 6-6"/></svg>',
    right: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18l6-6-6-6"/></svg>',
    search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>',
    plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
    plusCircle: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round"><circle cx="12" cy="12" r="10" stroke-width="1.8"/><path d="M12 7.5v9M7.5 12h9" stroke-width="2.4"/></svg>',
    close: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>',
    basket: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 9h18l-2 10a2 2 0 0 1-2 1.6H7A2 2 0 0 1 5 19L3 9z"/><path d="M8 9l3-5M16 9l-3-5"/></svg>'
  };
  function slotOptions(sel) {
    return L.SLOTS.map(function (s) { return '<option value="' + s + '"' + (s === sel ? ' selected' : '') + '>' + L.SLOT_LABELS[s] + '</option>'; }).join('');
  }
  function unitOptions(food, sel) {
    return L.unitsOf(food).map(function (u) { return '<option' + (u === sel ? ' selected' : '') + '>' + esc(u) + '</option>'; }).join('');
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
    return store.putLocal(table, rows).then(function () { Sync.noteLocalChange(); });
  }
  function foodById(id) { return state.foods.filter(function (f) { return f.id === id; })[0]; }
  function entryById(id) { return state.entries.filter(function (e) { return e.id === id; })[0]; }
  function foodsById() { var m = {}; state.foods.forEach(function (f) { m[f.id] = f; }); return m; }
  function dayEntries(date, slot) {
    var g = L.entriesForDay(state.entries, date);
    return slot ? g[slot] : L.SLOTS.reduce(function (a, s) { return a.concat(g[s]); }, []);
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
  function setBasket(b) {
    basket = b;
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
  function itemRow(name, sub, cal) {
    return '<div class="main"><div class="n">' + esc(name) + '</div>' + (sub ? '<div class="s">' + esc(sub) + '</div>' : '') + '</div>' +
      '<div class="k">' + cal + '</div>';
  }
  function entrySub(e) {
    var f = foodById(e.food_id);
    return [f && f.brand, L.fmtQty(e.qty) + ' ' + e.unit].filter(Boolean).join(' · ');
  }
  function renderDay() {
    var today = L.localDateISO(), parts = L.dayParts(view.date, today);
    var groups = L.entriesForDay(state.entries, view.date);
    var h = '<div class="daterow">' +
      '<button class="arrow" data-action="day-prev" aria-label="Previous day">' + ICON.left + '</button>' +
      '<div class="date">' + esc(parts.main) + '<small>' + esc(parts.sub) + '</small>' +
      '<input type="date" id="day-picker" value="' + view.date + '" aria-label="Pick a date"></div>' +
      '<button class="arrow" data-action="day-next" aria-label="Next day">' + ICON.right + '</button></div>' +
      '<button class="summary" data-action="day-nutrition"><b>' + L.fmtCal(L.sumNutrition(dayEntries(view.date)).calories) + '</b><span>calories</span></button>';
    L.SLOTS.forEach(function (s) {
      var rows = groups[s];
      var inner = '<span class="band-name">' + L.SLOT_LABELS[s] + '</span>' +
        '<button class="band-add" data-action="add-open" data-slot="' + s + '" aria-label="Add to ' + L.SLOT_LABELS[s] + '">' + ICON.plusCircle + '</button>' +
        (rows.length ? '<button class="band-tot" data-action="meal-nutrition" data-slot="' + s + '">' + L.fmtCal(L.sumNutrition(rows).calories) + '</button>' : '');
      h += rows.length
        ? '<div class="band">' + swipeRow(actBtn('act-delete', 'Delete', 'meal-delete', 'data-slot="' + s + '"') + actBtn('act-copy', 'Copy', 'meal-copy', 'data-slot="' + s + '"'), inner) + '</div>'
        : '<div class="band empty">' + inner + '</div>' +
          '<button class="empty-meal" data-action="add-open" data-slot="' + s + '">No foods logged yet</button>';
      rows.forEach(function (e) {
        h += '<div class="item">' + swipeRow(actBtn('act-delete', 'Delete', 'entry-delete', 'data-id="' + esc(e.id) + '"') +
          actBtn('act-copy', 'Copy', 'entry-copy', 'data-id="' + esc(e.id) + '"'),
          itemRow(e.food_name, entrySub(e), L.fmtCal(e.calories)), '', 'data-action="entry-open" data-id="' + esc(e.id) + '"') + '</div>';
      });
    });
    openSwipe = null;
    $('panel-day').innerHTML = h;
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
      '<p class="count-line trend-key"><span class="avg-mark"></span> Average for the range</p>';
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
    document.body.classList.add('sheet-open');
    if (!sheetInHistory) { sheetInHistory = true; history.pushState({ sheet: true }, ''); }
  }
  window.addEventListener('popstate', function () {
    if (ignorePop) { ignorePop = false; return; }
    if (sheetInHistory) { sheetInHistory = false; clearSheet(); }
  });
  function clearSheet() { $('sheet-root').innerHTML = ''; sheetKind = null; foodDraft = null; pendingImport = null; openSwipe = null; document.body.classList.remove('sheet-open'); }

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
    showSheet('nutrition', '<h2>' + L.SLOT_LABELS[slot] + '</h2><p class="sheet-sub">' + esc(L.dayLabel(view.date, L.localDateISO())) + '</p>' +
      bigCal(L.sumNutrition(items).calories, plural(items.length, 'food')) + nutritionPanel(items) +
      '<div class="form-actions"><button class="btn-plain danger" data-action="meal-delete" data-slot="' + slot + '">Delete meal</button><span class="spacer"></span>' +
      '<button class="btn-plain" data-action="meal-copy" data-slot="' + slot + '">Copy</button>' +
      '<button class="btn-primary" data-action="sheet-close">Done</button></div>');
  }

  /* entry detail: full nutrition for the amount eaten; edit amount, slot or date */
  var editing = null;
  function openEntry(id) {
    var e = entryById(id); if (!e) return;
    var food = foodById(e.food_id);
    editing = { entry: e, food: food, draft: e };
    var multi = food && L.unitsOf(food).length > 1;
    showSheet('entry', '<h2>' + esc(e.food_name) + '</h2>' +
      '<div class="field-row">' +
      '<div class="field"><label for="en-qty">Amount</label><input type="number" id="en-qty" step="any" min="0" inputmode="decimal" value="' + L.fmtQty(e.qty) + '"></div>' +
      '<div class="field"><label for="en-unit">Unit</label>' + (multi ? '<select id="en-unit">' + unitOptions(food, e.unit) + '</select>' : '<input type="text" id="en-unit" value="' + esc(e.unit) + '" disabled>') + '</div></div>' +
      '<div class="field-row">' +
      '<div class="field"><label for="en-slot">Meal</label><select id="en-slot">' + slotOptions(e.slot) + '</select></div>' +
      '<div class="field"><label for="en-date">Date</label><input type="date" id="en-date" value="' + e.log_date + '"></div></div>' +
      '<div id="en-nut">' + bigCal(e.calories) + nutritionPanel([e]) + '</div>' +
      '<div class="form-actions"><button class="btn-plain danger" data-action="entry-delete" data-id="' + esc(e.id) + '">Delete</button><span class="spacer"></span>' +
      '<button class="btn-plain" data-action="entry-copy" data-id="' + esc(e.id) + '">Copy</button>' +
      '<button class="btn-primary" data-action="entry-save">Save</button></div>');
  }
  function updateEntryDraft() {
    if (!editing) return;
    var qty = parseFloat($('en-qty').value), unit = $('en-unit').value;
    var d = L.rescaleEntry(editing.entry, editing.food, qty, unit);
    editing.draft = d;
    $('en-nut').innerHTML = d ? bigCal(d.calories) + nutritionPanel([d]) : '<p class="menu-line err">Enter an amount above 0.</p>';
  }
  function saveEntry() {
    var d = editing && editing.draft;
    if (!d) { toast('Enter an amount above 0'); return; }
    var row = Object.assign({}, d, { slot: $('en-slot').value, log_date: $('en-date').value || d.log_date });
    var before = Object.assign({}, editing.entry);
    save('entries', [row]).then(function () {
      closeSheet(); render();
      if (row.log_date !== before.log_date) toast('Moved to ' + L.dayLabel(row.log_date, L.localDateISO()), { label: 'Undo', fn: function () { save('entries', [before]).then(render); } });
    });
  }

  /* add: one search list, recent and frequent first; tapping a food puts it in the basket */
  var adding = null;
  function openAdd(slot) {
    adding = { slot: slot, query: '', added: {} };
    showSheet('add', '<div class="searchbar"><button class="ibtn" data-action="sheet-close" aria-label="Back">' + ICON.left + '</button>' +
      '<div class="search-box">' + ICON.search + '<input type="search" id="add-search" aria-label="Search foods" autocomplete="off"></div>' +
      '<button class="ibtn" data-action="basket-open" aria-label="Basket">' + ICON.basket + '<span class="badge" id="add-count"></span></button></div>' +
      '<div class="screen-body"><div class="band-label" id="add-label"></div><div id="add-list"></div></div>' +
      '<div class="screen-foot" id="add-foot"></div>', 'full');
    renderAddList(); renderAddFoot();
  }
  function renderAddList() {
    var foods = L.rankFoods(state.foods, state.entries, { slot: adding.slot, today: L.localDateISO(), query: adding.query });
    $('add-label').textContent = L.SLOT_LABELS[adding.slot] + (adding.query ? ' · matching foods' : ' · usual foods first');
    $('add-list').innerHTML = foods.length ? foods.map(function (f) {
      var last = L.lastUsed(state.entries, f), sc = L.scaleFood(f, last.qty, last.unit);
      return '<div class="item plain' + (adding.added[f.id] ? ' added' : '') + '" data-action="add-food" data-id="' + esc(f.id) + '">' +
        itemRow(f.name, [f.brand, L.fmtQty(last.qty) + ' ' + last.unit].filter(Boolean).join(' · '), sc ? L.fmtCal(sc.calories) : '') + '</div>';
    }).join('') : '<p class="empty-note">No matching foods</p>';
  }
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
    var last = L.lastUsed(state.entries, f);
    setBasket(L.basketAdd(basket, [{ key: uuid(), food_id: f.id, qty: last.qty, unit: last.unit }],
      { kind: 'new', slot: adding.slot, viewDate: view.date, today: L.localDateISO(), nowSlot: L.slotNow() }));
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
      '<button class="btn-primary btn-big" data-action="basket-log" id="bk-log"></button>' +
      '<button class="link danger" data-action="basket-clear">Clear basket</button></div>';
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
      var unit = f && L.unitsOf(f).length > 1
        ? '<label class="pick"><span>' + esc(it.unit) + '</span><select data-bk-unit="' + k + '" aria-label="Unit">' + unitOptions(f, it.unit) + '</select></label>'
        : esc(it.unit);
      var content = '<div class="bgrid"><input type="number" step="any" min="0" inputmode="decimal" data-bk-qty="' + k + '" value="' + L.fmtQty(it.qty) + '" aria-label="Amount">' +
        '<div class="u">' + unit + '</div>' +
        '<div class="k" data-bk-cal="' + k + '">' + (l.scaled ? L.fmtCal(l.scaled.calories) : '–') + '</div>' +
        '<div class="n">' + esc(f ? f.name : 'Missing food') + '</div></div>';
      return swipeRow(actBtn('act-delete', 'Remove', 'basket-remove', 'data-key="' + k + '"'), content, 'basket-row');
    }).join('');
    updateBasketTotals();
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
    var ok = lines.every(function (l) { return l.scaled && l.item.qty > 0; });
    $('bk-total').innerHTML = 'Total<span class="k">' + L.fmtCal(sum.calories) + ' cal</span>';
    $('bk-macros').innerHTML = macro(sum, 'protein_g', 'protein') + macro(sum, 'carbs_g', 'carbs') + macro(sum, 'fat_g', 'fat');
    var btn = $('bk-log');
    btn.textContent = 'Log ' + plural(lines.length, 'food');
    btn.disabled = !ok;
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
    var foods = L.live(state.foods).filter(function (f) { return (view.showArchived || !f.archived) && foodMatches(f, view.foodQuery); });
    foods = L.sortFoods(foods, state.entries, view.foodSort);
    var archivedCount = L.live(state.foods).filter(function (f) { return f.archived; }).length;
    var p = $('panel-foods');
    if (!keepFocus || !$('food-search')) {
      p.innerHTML = '<div class="searchbar"><div class="search-box">' + ICON.search +
        '<input type="search" id="food-search" aria-label="Search foods" autocomplete="off" value="' + esc(view.foodQuery) + '"></div>' +
        '<button class="ibtn" data-action="food-new" aria-label="Add food">' + ICON.plus + '</button></div>' +
        '<div class="sortrow"><span id="food-count"></span><label class="pick"><span id="food-sort-label"></span>' +
        '<select id="food-sort" aria-label="Sort foods">' + L.FOOD_SORTS.map(function (o) {
          return '<option value="' + o[0] + '"' + (o[0] === view.foodSort ? ' selected' : '') + '>' + o[1] + '</option>';
        }).join('') + '</select></label></div>' +
        '<div id="food-list"></div>';
    }
    $('food-count').textContent = plural(foods.length, 'food');
    $('food-sort-label').textContent = L.FOOD_SORTS.filter(function (o) { return o[0] === view.foodSort; })[0][1];
    $('food-list').innerHTML = foods.map(function (f) {
      return '<div class="item plain' + (f.archived ? ' archived' : '') + '" data-action="food-open" data-id="' + esc(f.id) + '">' +
        itemRow(f.name, [f.brand, L.fmtQty(f.base_qty) + ' ' + f.base_unit].filter(Boolean).join(' · '), L.fmtCal(f.calories)) + '</div>';
    }).join('') +
      (archivedCount ? '<p class="count-line"><a href="#" data-action="toggle-archived">' + (view.showArchived ? 'Hide' : 'Show') + ' ' + archivedCount + ' archived</a></p>' : '');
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
    var n = r.newFoods.length + r.newEntries.length;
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
    save('foods', r.newFoods).then(function () { return save('entries', r.newEntries); }).then(function () {
      closeSheet();
      var last = r.newEntries.map(function (e) { return e.log_date; }).sort().pop();
      if (last) view.date = last;
      setTab('day');
      toast('Imported ' + r.newFoods.length + ' foods and ' + r.newEntries.length.toLocaleString('en-US') + ' entries');
    }).catch(function (e) { toast('Import failed: ' + (e && e.message)); });
  }

  /* ---------- food page: paste box, all fields, other units (paste rules in misc/paste-format.md) ---------- */
  var foodDraft = null; // { id, source, dupOk } while the food page is open
  function numVal(v) { return v === null || v === undefined ? '' : String(v); }
  function openFoodForm(food) {
    var f = food || { name: '', brand: '', base_qty: 1, base_unit: '', calories: '', nutrients: {}, units: [] };
    foodDraft = { id: food ? food.id : '', source: food ? food.source : 'manual', dupOk: false };
    var h = '<div class="screen-head"><button class="ibtn" data-action="sheet-close" aria-label="Close">' + ICON.close + '</button>' +
      '<h2 id="ff-title">' + (food ? 'Edit food' : 'New food') + '</h2></div>' +
      '<form id="food-form" class="screen-body ff" autocomplete="off" novalidate>';
    if (!food) {
      h += '<div class="ff-paste"><label for="ff-paste">Paste from Food label reader</label>' +
        '<textarea id="ff-paste" rows="3" spellcheck="false"></textarea>' +
        '<div class="ff-paste-row"><button type="button" class="btn-plain" data-action="paste-clipboard">Paste</button>' +
        '<span id="ff-paste-msg"></span></div></div>';
    }
    h += '<div id="ff-notice"></div><div class="ff-main">' +
      '<div class="field"><label for="ff-name">Name</label><input type="text" id="ff-name" value="' + esc(f.name) + '"></div>' +
      '<div class="field"><label for="ff-brand">Brand</label><input type="text" id="ff-brand" value="' + esc(f.brand || '') + '"></div>' +
      '<div class="field-row">' +
      '<div class="field"><label for="ff-qty">Amount</label><input type="number" id="ff-qty" step="any" min="0" inputmode="decimal" value="' + esc(numVal(f.base_qty)) + '"></div>' +
      '<div class="field"><label for="ff-unit">Unit</label><input type="text" id="ff-unit" value="' + esc(f.base_unit) + '"></div>' +
      '<div class="field"><label for="ff-cal">Calories</label><input type="number" id="ff-cal" step="any" min="0" inputmode="decimal" value="' + esc(numVal(f.calories)) + '"></div>' +
      '</div></div>' +
      '<div class="band-label">Other units</div><div id="ff-units"></div>' +
      '<button type="button" class="ff-addunit" data-action="ff-add-unit">' + ICON.plusCircle + 'Add a unit</button>' +
      '<div class="band-label">Nutrients</div><div class="ff-nuts">' +
      L.NUTRIENTS.map(function (n) {
        var v = f.nutrients ? f.nutrients[n.key] : null;
        return '<label class="ff-nut" for="ff-n-' + n.key + '"><span>' + esc(n.label) + '</span>' +
          '<input type="number" id="ff-n-' + n.key + '" data-nut="' + n.key + '" step="any" min="0" inputmode="decimal" value="' + esc(numVal(v)) + '">' +
          '<span class="u">' + n.unit + '</span></label>';
      }).join('') + '</div></form>' +
      '<div class="screen-foot">' +
      (food ? '<button type="button" class="btn-plain" data-action="food-archive" data-id="' + esc(food.id) + '">' + (food.archived ? 'Unarchive' : 'Archive') + '</button>' : '') +
      '<span></span><button type="submit" form="food-form" class="btn-primary">Save</button></div>';
    showSheet('food', h, 'full');
    renderUnitRows(f.units || []);
  }
  function renderUnitRows(units) {
    var base = $('ff-unit').value.trim();
    $('ff-units').innerHTML = units.map(function (u) {
      return '<div class="ff-unit-row"><span>1</span><input type="text" class="u-name" aria-label="Unit" value="' + esc(u.unit) + '">' +
        '<span>=</span><input type="number" class="u-factor" aria-label="Amount in the main unit" step="any" min="0" inputmode="decimal" value="' + esc(numVal(u.factor)) + '">' +
        '<span class="u-base">' + esc(base) + '</span>' +
        '<button type="button" class="ibtn" data-action="ff-remove-unit" aria-label="Remove unit">' + ICON.close + '</button></div>';
    }).join('');
  }
  function readUnitRows() {
    return Array.prototype.map.call(document.querySelectorAll('#ff-units .ff-unit-row'), function (r) {
      return { unit: r.querySelector('.u-name').value.trim(), factor: r.querySelector('.u-factor').value.trim() };
    });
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
    $('ff-name').value = f.name || ''; $('ff-brand').value = f.brand || '';
    $('ff-qty').value = numVal(f.base_qty); $('ff-unit').value = f.base_unit || ''; $('ff-cal').value = numVal(f.calories);
    L.NUTRIENT_KEYS.forEach(function (k) { $('ff-n-' + k).value = numVal(f.nutrients[k]); });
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
  function submitFoodForm() {
    var name = $('ff-name').value.trim(), unit = $('ff-unit').value.trim(), brand = $('ff-brand').value.trim() || null;
    var qty = parseFloat($('ff-qty').value), cal = parseFloat($('ff-cal').value);
    if (!name || !unit || !(qty > 0) || !(cal >= 0)) { toast('Fill in name, amount, unit and calories'); return; }
    var nutrients = {}, bad = null;
    L.NUTRIENTS.forEach(function (n) {
      var raw = $('ff-n-' + n.key).value.trim(), v = raw === '' ? null : parseFloat(raw);
      if (raw !== '' && !(v >= 0)) bad = n.label;
      nutrients[n.key] = raw === '' ? null : v;
    });
    if (bad) { toast(bad + ' must be a number or blank'); return; }
    var units = [], seen = {};
    readUnitRows().forEach(function (u) {
      if (!u.unit && !u.factor) return;
      var fct = parseFloat(u.factor);
      if (!u.unit || !(fct > 0)) bad = bad || 'Each other unit needs a name and an amount';
      else if (u.unit === unit || seen[u.unit]) bad = bad || u.unit + ' is listed twice';
      else { seen[u.unit] = true; units.push({ unit: u.unit, factor: fct }); }
    });
    if (bad) { toast(bad); return; }
    var existing = foodDraft.id ? foodById(foodDraft.id) : null;
    if (!existing && !foodDraft.dupOk) {
      var same = L.sameFood(state.foods, name, brand);
      if (same) { setNotice(dupNotice(same)); $('food-form').scrollTop = 0; return; }
    }
    var fields = { name: name, brand: brand, base_qty: qty, base_unit: unit, calories: cal, nutrients: L.cleanNutrients(nutrients), units: units };
    var row = existing ? Object.assign({}, existing, fields, { source: foodDraft.source || existing.source })
      : L.makeFood(uuid(), Object.assign(fields, { source: foodDraft.source }));
    save('foods', [row]).then(function () { closeSheet(); renderFoods(); toast(existing ? 'Saved ' + name : 'Added ' + name); });
  }
  function pasteFromClipboard() {
    if (!navigator.clipboard || !navigator.clipboard.readText) { $('ff-paste').focus(); toast('Long-press the box to paste'); return; }
    navigator.clipboard.readText().then(function (t) { $('ff-paste').value = t; applyPaste(t); })
      .catch(function () { $('ff-paste').focus(); toast('Long-press the box to paste'); });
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
    h += '</div><div class="menu-section"><p class="menu-title">Data</p>' +
      '<button class="btn-plain btn-block" data-action="import-pick">Import Track CSV</button>' +
      '<button class="btn-plain btn-block" data-action="export-json">Export JSON backup</button>' +
      '<button class="btn-plain btn-block" data-action="export-csv">Export entries CSV</button></div>' +
      '<p class="menu-line" id="app-version" style="margin:12px 0 0;font-size:11px">' + esc(appVersion) + '</p>';
    $('menu-panel').innerHTML = h;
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
      if (md.length) { if (sheetKind) closeSheet(); deleteEntries(md, L.SLOT_LABELS[el.dataset.slot].toLowerCase()); }
    }
    else if (a === 'entry-open') openEntry(el.dataset.id);
    else if (a === 'entry-copy') { var ec = entryById(el.dataset.id); if (ec) copyToBasket([ec]); }
    else if (a === 'entry-delete') { var ed = entryById(el.dataset.id); if (ed) { if (sheetKind) closeSheet(); deleteEntries([ed], ed.food_name); } }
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
    else if (a === 'food-new') openFoodForm(null);
    else if (a === 'food-open') openFoodForm(foodById(el.dataset.id));
    else if (a === 'food-archive') {
      var f = foodById(el.dataset.id);
      save('foods', [Object.assign({}, f, { archived: !f.archived })]).then(function () {
        closeSheet(); renderFoods(); toast(f.archived ? 'Unarchived' : 'Archived');
      });
    }
    else if (a === 'toggle-archived') { ev.preventDefault(); view.showArchived = !view.showArchived; renderFoods(); }
    else if (a === 'sign-in') Sync.signIn().catch(function () { toast('Could not start sign-in'); });
    else if (a === 'sign-out') { Sync.signOut(); renderMenu(); }
    else if (a === 'sync-now') Sync.syncNow();
    else if (a === 'import-pick') { var fi = $('import-file'); fi.value = ''; fi.click(); }
    else if (a === 'export-json') { toggleMenu(false); exportJSON(); }
    else if (a === 'export-csv') { toggleMenu(false); exportCSV(); }
    else if (a === 'paste-clipboard') pasteFromClipboard();
    else if (a === 'ff-add-unit') { var us = readUnitRows(); us.push({ unit: '', factor: '' }); renderUnitRows(us); var ns = document.querySelectorAll('#ff-units .u-name'); ns[ns.length - 1].focus(); }
    else if (a === 'ff-remove-unit') el.closest('.ff-unit-row').remove();
    else if (a === 'ff-add-anyway') { foodDraft.dupOk = true; setNotice(''); submitFoodForm(); }
    else if (a === 'ff-update-existing') {
      foodDraft.id = el.dataset.id; foodDraft.dupOk = true; setNotice('');
      $('ff-title').textContent = 'Update food'; toast('Save to update it');
    }
    else if (a === 'import-go') { el.disabled = true; runImport(); }
  });
  document.addEventListener('input', function (ev) {
    var t = ev.target;
    if (t.id === 'food-search') { view.foodQuery = t.value; renderFoods(true); }
    else if (t.id === 'ff-paste') applyPaste(t.value);
    else if (t.id === 'ff-unit') Array.prototype.forEach.call(document.querySelectorAll('#ff-units .u-base'), function (b) { b.textContent = t.value.trim(); });
    else if (t.id === 'add-search') { adding.query = t.value; renderAddList(); }
    else if (t.id === 'en-qty') updateEntryDraft();
    else if (t.dataset && t.dataset.bkQty) editBasketItem(t.dataset.bkQty, { qty: parseFloat(t.value) || 0 });
  });
  document.addEventListener('change', function (ev) {
    if (ev.target.id === 'import-file' && ev.target.files[0]) {
      toggleMenu(false); toast('Reading ' + ev.target.files[0].name + '…'); readImport(ev.target.files[0]); return;
    }
    var t = ev.target;
    if (t.id === 'day-picker' && t.value) { view.date = t.value; renderDay(); }
    else if (t.id === 'food-sort') {
      view.foodSort = t.value;
      try { localStorage.setItem('food-log-food-sort', t.value); } catch (e) {}
      renderFoods(true);
    }
    else if (t.id === 'en-unit') updateEntryDraft();
    else if (t.id === 'trend-key') { trend.key = t.value; renderTrends(); }
    else if ((t.id === 'trend-from' || t.id === 'trend-to') && t.value) { trend.custom[t.id === 'trend-from' ? 'from' : 'to'] = t.value; renderTrends(); }
    else if (t.id === 'bk-date' && t.value) { setBasket(Object.assign({}, basket, { date: t.value })); renderWhen(); }
    else if (t.id === 'bk-slot') { setBasket(Object.assign({}, basket, { slot: t.value })); renderWhen(); }
    else if (t.dataset && t.dataset.bkUnit) { t.previousElementSibling.textContent = t.value; editBasketItem(t.dataset.bkUnit, { unit: t.value }); }
  });
  document.addEventListener('submit', function (ev) {
    if (ev.target.id === 'food-form') { ev.preventDefault(); submitFoodForm(); }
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
      onPulled: function () { loadAll().then(function () { render(); if (sheetKind === 'basket') updateBasketTotals(); }); }
    });
  }).catch(function (e) { toast('Could not open storage: ' + (e && e.message)); });

  // Anything that goes wrong shows up instead of failing silently.
  window.addEventListener('error', function (e) { toast('Error: ' + (e.message || 'unknown')); });
  window.addEventListener('unhandledrejection', function (e) { toast('Error: ' + ((e.reason && e.reason.message) || e.reason)); });

  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    window.addEventListener('load', function () { navigator.serviceWorker.register('sw.js'); });
  }
})();
