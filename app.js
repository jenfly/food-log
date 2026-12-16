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
  var view = { tab: 'day', date: L.localDateISO(), foodQuery: '', showArchived: false };

  var ICON = {
    left: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 18l-6-6 6-6"/></svg>',
    right: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18l6-6-6-6"/></svg>',
    search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>',
    plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>'
  };

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; });
  }
  function $(id) { return document.getElementById(id); }
  function uuid() { return crypto.randomUUID(); }

  var toastTimer = null;
  function toast(msg) {
    var t = $('toast'); t.textContent = msg; t.classList.add('show');
    clearTimeout(toastTimer); toastTimer = setTimeout(function () { t.classList.remove('show'); }, 2600);
  }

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

  /* ---------- Day ---------- */
  function renderDay() {
    var today = L.localDateISO();
    var groups = L.entriesForDay(state.entries, view.date);
    var all = [];
    L.SLOTS.forEach(function (s) { all = all.concat(groups[s]); });
    var total = L.sumNutrition(all).calories;
    var h = '<div class="day-nav">' +
      '<button class="icon-btn" data-action="day-prev" aria-label="Previous day">' + ICON.left + '</button>' +
      '<div class="day-title">' + esc(L.dayLabel(view.date, today)) +
      '<input type="date" id="day-picker" value="' + view.date + '" aria-label="Pick a date"></div>' +
      '<button class="icon-btn" data-action="day-next" aria-label="Next day">' + ICON.right + '</button></div>';
    h += '<div class="day-total"><div class="num">' + L.fmtCal(total) + '</div><div class="lbl">calories</div></div>';
    if (!all.length) h += '<div class="empty-day">Nothing logged</div>';
    L.SLOTS.forEach(function (s) {
      var rows = groups[s];
      if (!rows.length) return;
      h += '<div class="slot"><div class="slot-head"><span class="slot-name">' + L.SLOT_LABELS[s] + '</span>' +
        '<span class="slot-cal">' + L.fmtCal(L.sumNutrition(rows).calories) + '</span></div>';
      rows.forEach(function (e) {
        h += '<div class="row"><div class="row-main"><div class="row-name">' + esc(e.food_name) + '</div>' +
          '<div class="row-sub">' + esc(L.fmtQty(e.qty) + ' ' + e.unit) + '</div></div>' +
          '<div class="row-cal">' + L.fmtCal(e.calories) + '</div></div>';
      });
      h += '</div>';
    });
    $('panel-day').innerHTML = h;
  }

  /* ---------- Foods ---------- */
  function foodMatches(f, q) {
    if (!q) return true;
    var hay = (f.name + ' ' + (f.brand || '')).toLowerCase();
    return q.toLowerCase().split(/\s+/).every(function (w) { return hay.indexOf(w) !== -1; });
  }
  function renderFoods(keepFocus) {
    var foods = L.live(state.foods).filter(function (f) { return (view.showArchived || !f.archived) && foodMatches(f, view.foodQuery); });
    foods.sort(function (a, b) { return a.name.toLowerCase() < b.name.toLowerCase() ? -1 : 1; });
    var archivedCount = L.live(state.foods).filter(function (f) { return f.archived; }).length;
    var listHtml = foods.map(function (f) {
      return '<div class="row' + (f.archived ? ' archived' : '') + '" data-action="food-open" data-id="' + esc(f.id) + '">' +
        '<div class="row-main"><div class="row-name">' + esc(f.name) + '</div>' +
        '<div class="row-sub">' + esc([f.brand, L.fmtQty(f.base_qty) + ' ' + f.base_unit].filter(Boolean).join(' · ')) + '</div></div>' +
        '<div class="row-cal">' + L.fmtCal(f.calories) + '</div></div>';
    }).join('');
    var p = $('panel-foods');
    if (!keepFocus || !$('food-search')) {
      p.innerHTML = '<div class="foods-bar"><div class="search-wrap">' + ICON.search +
        '<input type="search" id="food-search" aria-label="Search foods" autocomplete="off" value="' + esc(view.foodQuery) + '"></div>' +
        '<button class="icon-btn" data-action="food-new" aria-label="Add food">' + ICON.plus + '</button></div>' +
        '<div id="food-list"></div>';
    }
    $('food-list').innerHTML = (foods.length ? '<div class="list">' + listHtml + '</div>' : '') +
      '<p class="count-line">' + foods.length + (foods.length === 1 ? ' food' : ' foods') +
      (archivedCount ? ' · <a href="#" data-action="toggle-archived">' + (view.showArchived ? 'hide' : 'show') + ' ' + archivedCount + ' archived</a>' : '') + '</p>';
  }

  function openFoodForm(food) {
    var f = food || { name: '', brand: '', base_qty: 1, base_unit: '', calories: '' };
    var h = '<div class="sheet-backdrop" data-action="sheet-close"><form class="sheet" id="food-form" autocomplete="off">' +
      '<h2>' + (food ? 'Edit food' : 'New food') + '</h2>' +
      '<div class="field"><label for="ff-name">Name</label><input type="text" id="ff-name" required value="' + esc(f.name) + '"></div>' +
      '<div class="field"><label for="ff-brand">Brand</label><input type="text" id="ff-brand" value="' + esc(f.brand || '') + '"></div>' +
      '<div class="field-row">' +
      '<div class="field"><label for="ff-qty">Amount</label><input type="number" id="ff-qty" step="any" min="0" required value="' + esc(f.base_qty) + '"></div>' +
      '<div class="field"><label for="ff-unit">Unit</label><input type="text" id="ff-unit" required value="' + esc(f.base_unit) + '"></div>' +
      '<div class="field"><label for="ff-cal">Calories</label><input type="number" id="ff-cal" step="any" min="0" required inputmode="decimal" value="' + esc(f.calories) + '"></div>' +
      '</div><div class="form-actions">' +
      (food ? '<button type="button" class="btn-plain" data-action="food-archive" data-id="' + esc(food.id) + '">' + (food.archived ? 'Unarchive' : 'Archive') + '</button><span class="spacer"></span>' : '') +
      '<button type="button" class="btn-plain" data-action="sheet-close">Cancel</button>' +
      '<button type="submit" class="btn-primary">Save</button></div></form></div>';
    $('sheet-root').innerHTML = h;
    $('food-form').dataset.id = food ? food.id : '';
    if (!food) $('ff-name').focus();
  }
  function closeSheet() { $('sheet-root').innerHTML = ''; pendingImport = null; }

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
    var h = '<div class="sheet-backdrop" data-action="sheet-close"><div class="sheet"><h2>Import from Track</h2><div class="list">' +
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
      (n ? 'Import' : 'Nothing new to import') + '</button></div></div></div>';
    $('sheet-root').innerHTML = h;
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

  function submitFoodForm(form) {
    var name = $('ff-name').value.trim(), unit = $('ff-unit').value.trim();
    var qty = parseFloat($('ff-qty').value), cal = parseFloat($('ff-cal').value);
    if (!name || !unit || !(qty > 0) || !(cal >= 0)) { toast('Fill in name, amount, unit and calories'); return; }
    var brand = $('ff-brand').value.trim() || null;
    var existing = form.dataset.id ? foodById(form.dataset.id) : null;
    var row = existing
      ? Object.assign({}, existing, { name: name, brand: brand, base_qty: qty, base_unit: unit, calories: cal })
      : L.makeFood(uuid(), { name: name, brand: brand, base_qty: qty, base_unit: unit, calories: cal, source: 'manual' });
    save('foods', [row]).then(function () { closeSheet(); renderFoods(); toast(existing ? 'Saved' : 'Added ' + name); });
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
      '<button class="btn-plain btn-block" data-action="import-pick">Import Track CSV</button></div>' +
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
  function render() { if (view.tab === 'day') renderDay(); else renderFoods(); }

  /* ---------- events ---------- */
  document.addEventListener('click', function (ev) {
    var tab = ev.target.closest('.tab');
    if (tab) { setTab(tab.dataset.tab); return; }
    if (ev.target.closest('#menu-btn')) { toggleMenu(); return; }
    var el = ev.target.closest('[data-action]');
    if (!ev.target.closest('.header-menu')) toggleMenu(false);
    if (!el) return;
    var a = el.dataset.action;
    if (a === 'sheet-close') { if (el === ev.target || el.tagName === 'BUTTON') closeSheet(); return; }
    if (a === 'day-prev') { view.date = L.addDays(view.date, -1); renderDay(); }
    else if (a === 'day-next') { view.date = L.addDays(view.date, 1); renderDay(); }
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
    else if (a === 'import-go') { el.disabled = true; runImport(); }
  });
  document.addEventListener('input', function (ev) {
    if (ev.target.id === 'food-search') { view.foodQuery = ev.target.value; renderFoods(true); }
  });
  document.addEventListener('change', function (ev) {
    if (ev.target.id === 'import-file' && ev.target.files[0]) {
      toggleMenu(false); toast('Reading ' + ev.target.files[0].name + '…'); readImport(ev.target.files[0]); return;
    }
    if (ev.target.id === 'day-picker' && ev.target.value) { view.date = ev.target.value; renderDay(); }
  });
  document.addEventListener('submit', function (ev) {
    if (ev.target.id === 'food-form') { ev.preventDefault(); submitFoodForm(ev.target); }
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
    render();
    return Sync.init({
      onChange: renderMenu,
      onError: toast,
      onPulled: function () { loadAll().then(function () { if (!$('food-form')) render(); }); }
    });
  }).catch(function (e) { toast('Could not open storage: ' + (e && e.message)); });

  // Anything that goes wrong shows up instead of failing silently.
  window.addEventListener('error', function (e) { toast('Error: ' + (e.message || 'unknown')); });
  window.addEventListener('unhandledrejection', function (e) { toast('Error: ' + ((e.reason && e.reason.message) || e.reason)); });

  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    window.addEventListener('load', function () { navigator.serviceWorker.register('sw.js'); });
  }
})();
