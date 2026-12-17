/* Food Log: sign-in and row sync with Supabase.

   Sign-in is the same as Meal Planner's sync.js: Google through Supabase Auth, PKCE flow, session
   kept in localStorage under `jenfly-supabase-auth`. That key is shared by every app on
   jenfly.github.io, so a device signed in to Meal Planner, Journal or Well Tended is signed in here
   too, and signing out here signs out of all of them.

   Sync is per row, not per document. The app reads and writes IndexedDB (db.js) and every local
   write is queued in its outbox. A sync pass:
     1. pushes queued rows, foods first, then entries, then combos (an entry must point to a food
        that already exists), as upserts on id;
     2. pulls rows changed since the last pull (minus 5 minutes of overlap), ordered by
        updated_at, id, a page at a time until a page comes back short.
   Row ids are made on the device (crypto.randomUUID()), so a retried push can't duplicate a row.
   Nothing is hard-deleted; deleted_at is just another column that syncs. If two devices edit the
   same row, the last one to sync wins (the server's trigger stamps updated_at on every write).

   No dependencies: plain fetch against Supabase Auth and PostgREST. The publishable key is meant
   to be public; row-level security keeps each user's rows private. */
(function (root) {
  'use strict';

  var SUPABASE_URL = 'https://rrremrggallytwfyfjpa.supabase.co';
  var SUPABASE_KEY = 'sb_publishable_TYvABVg0SSAn4YarBCFSQw_sPXF6jEo';
  var SESSION_KEY = 'jenfly-supabase-auth';
  var VERIFIER_KEY = 'food-log:sb-verifier';
  var PUSH_DELAY = 1500, RETRY_DELAY = 60000, POLL_EVERY = 5 * 60000;
  var PUSH_BATCH = 500, PAGE = 1000;

  function createSync(win, store, L) {
    var cfg = {}, session = null, phase = 'idle', lastError = null, syncedAt = null, pendingCount = 0;
    var timer = null, retryTimer = null, pollTimer = null, running = null, again = false, refreshing = null;

    /* The sign-in redirect lands back here with ?code=... (or ?error_description=...). Take it out
       of the address bar right away, before anything else touches the URL. */
    var redirect = { code: null, error: null };
    try {
      var qs0 = new URLSearchParams(win.location.search);
      if (qs0.has('code') || qs0.has('error_description')) {
        redirect.code = qs0.get('code');
        redirect.error = qs0.get('error_description') || qs0.get('error');
        ['code', 'error', 'error_code', 'error_description'].forEach(function (k) { qs0.delete(k); });
        var rest0 = qs0.toString();
        win.history.replaceState(win.history.state, '', win.location.pathname + (rest0 ? '?' + rest0 : '') + win.location.hash);
      }
    } catch (e) { /* no redirect handling */ }

    /* ---------- localStorage (session only; data lives in IndexedDB) ---------- */
    function readJSON(k) { try { var v = win.localStorage.getItem(k); return v ? JSON.parse(v) : null; } catch (e) { return null; } }
    function writeJSON(k, v) { try { win.localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; } }
    function loadSession() { var s = readJSON(SESSION_KEY); return s && s.access_token && s.refresh_token && s.user && s.user.id ? s : null; }
    function clearSession() { session = null; try { win.localStorage.removeItem(SESSION_KEY); } catch (e) { /* ignore */ } }

    function status() {
      var s = loadSession();
      return { signedIn: !!s, email: s ? s.user.email : null, phase: phase, syncedAt: syncedAt, pending: pendingCount, error: lastError };
    }
    function emit() { if (cfg.onChange) { try { cfg.onChange(status()); } catch (e) { /* UI problem must not break sync */ } } }
    function setPhase(p) { phase = p; emit(); }
    function refreshPending() {
      return store.pending().then(function (list) { pendingCount = list.length; emit(); }, function () { /* ignore */ });
    }

    /* ---------- auth (same flow as Meal Planner) ---------- */
    function b64url(bytes) {
      var s = ''; for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
      return win.btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    }
    function makePkce() {
      var rnd = new Uint8Array(48); win.crypto.getRandomValues(rnd);
      var verifier = b64url(rnd);
      return win.crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)).then(function (h) { return { verifier: verifier, challenge: b64url(new Uint8Array(h)) }; });
    }
    function authPost(path, body) {
      return win.fetch(SUPABASE_URL + path, { method: 'POST', headers: { apikey: SUPABASE_KEY, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
        .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { return { ok: r.ok, status: r.status, json: j }; }); });
    }
    function storeSession(resp) {
      var user = (resp.user && resp.user.id) ? { id: resp.user.id, email: resp.user.email } : (session && session.user);
      if (!resp.access_token || !resp.refresh_token || !user) throw new Error('auth-failed');
      session = { access_token: resp.access_token, refresh_token: resp.refresh_token, expires_at: Date.now() + (Number(resp.expires_in) || 3600) * 1000, user: user };
      writeJSON(SESSION_KEY, session);
    }
    function signIn() {
      return makePkce().then(function (p) {
        try { win.localStorage.setItem(VERIFIER_KEY, p.verifier); } catch (e) { throw new Error('storage-unavailable'); }
        var q = new URLSearchParams({ provider: 'google', redirect_to: win.location.origin + win.location.pathname, code_challenge: p.challenge, code_challenge_method: 's256' });
        win.location.href = SUPABASE_URL + '/auth/v1/authorize?' + q.toString();
      });
    }
    function finishRedirect() {
      if (redirect.error) { lastError = redirect.error; var e = redirect.error; redirect.error = null; if (cfg.onError) cfg.onError('Google sign-in did not finish: ' + e); return Promise.resolve(false); }
      if (!redirect.code) return Promise.resolve(false);
      var code = redirect.code, verifier = null; redirect.code = null;
      try { verifier = win.localStorage.getItem(VERIFIER_KEY); win.localStorage.removeItem(VERIFIER_KEY); } catch (e) { /* ignore */ }
      if (!verifier) return Promise.resolve(false); // a ?code= we did not start
      setPhase('signing-in');
      return authPost('/auth/v1/token?grant_type=pkce', { auth_code: code, code_verifier: verifier }).then(function (r) {
        if (!r.ok) throw new Error('auth-failed');
        storeSession(r.json);
        phase = 'idle'; emit();
        return true;
      }).catch(function (e) {
        lastError = e && e.message; phase = 'idle';
        if (cfg.onError) cfg.onError('Could not finish signing in. Try again.');
        emit();
        return false;
      });
    }
    // A valid access token, refreshed when about to expire. Another app on this origin may have
    // refreshed the shared session already, so re-read it first.
    function getToken(force) {
      session = loadSession() || session;
      if (!session) return Promise.reject(new Error('signed-out'));
      if (!force && Date.now() < session.expires_at - 60000) return Promise.resolve(session.access_token);
      if (refreshing) return refreshing;
      var used = session.refresh_token;
      refreshing = authPost('/auth/v1/token?grant_type=refresh_token', { refresh_token: used }).then(function (r) {
        if (r.ok && r.json.access_token) { storeSession(r.json); return session.access_token; }
        if (r.status >= 400 && r.status < 500) {
          var latest = loadSession();
          if (latest && latest.refresh_token !== used) { session = latest; return session.access_token; }
          clearSession(); throw new Error('signed-out');
        }
        throw new Error('auth-failed');
      }).then(function (t) { refreshing = null; return t; }, function (e) { refreshing = null; throw e; });
      return refreshing;
    }

    /* ---------- REST ---------- */
    function rest(method, table, query, body, token, prefer) {
      var opts = { method: method, headers: { apikey: SUPABASE_KEY, Authorization: 'Bearer ' + token, Accept: 'application/json' } };
      if (body !== undefined) {
        opts.headers['Content-Type'] = 'application/json';
        opts.body = JSON.stringify(body);
        if (opts.body.length < 60000) opts.keepalive = true; // lets a last push survive the page closing
      }
      if (prefer) opts.headers.Prefer = prefer;
      return win.fetch(SUPABASE_URL + '/rest/v1/' + table + query, opts).then(function (r) {
        return r.text().then(function (t) { var j = null; try { j = t ? JSON.parse(t) : null; } catch (e) { /* not JSON */ } return { ok: r.ok, status: r.status, json: j }; });
      });
    }
    function authed(call) {
      return getToken().then(call).then(function (r) {
        if (r.status !== 401) return r;
        return getToken(true).then(call);
      });
    }
    function httpError(r) {
      var msg = r.json && (r.json.message || r.json.error) ? ': ' + (r.json.message || r.json.error) : '';
      var e = new Error('http-' + r.status + msg); e.status = r.status; return e;
    }

    /* ---------- push ---------- */
    function pushTable(table) {
      return store.pending(table).then(function (box) {
        if (!box.length) return;
        return store.getMany(table, box.map(function (o) { return o.id; })).then(function (rows) {
          var items = [];
          box.forEach(function (o, i) { if (rows[i]) items.push({ o: o, row: rows[i] }); });
          // Rows with the same columns go together (recipe foods carry one more column).
          var groups = {}, batches = [];
          items.forEach(function (it) { var k = L.pushColumns(table, it.row).join(','); (groups[k] = groups[k] || []).push(it); });
          Object.keys(groups).forEach(function (k) {
            for (var i = 0; i < groups[k].length; i += PUSH_BATCH) batches.push(groups[k].slice(i, i + PUSH_BATCH));
          });
          return batches.reduce(function (p, batch) {
            return p.then(function () {
              var body = batch.map(function (it) { return L.toServerRow(table, it.row); });
              var q = '?on_conflict=id&columns=' + L.pushColumns(table, batch[0].row).join(',');
              return authed(function (t) { return rest('POST', table, q, body, t, 'resolution=merge-duplicates,return=minimal'); }).then(function (r) {
                if (!r.ok) throw httpError(r);
                return store.ack(table, batch.map(function (it) { return { id: it.o.id, seq: it.o.seq }; }));
              });
            });
          }, Promise.resolve());
        });
      });
    }

    /* ---------- pull ---------- */
    function pullTable(table, appliedAll) {
      var markKey = 'pull:' + table;
      return store.getMeta(markKey).then(function (mark) {
        var since = L.pullSince(mark), cursor = null;
        function page() {
          return authed(function (t) { return rest('GET', table, L.pullQuery(since, cursor, PAGE), undefined, t); }).then(function (r) {
            if (!r.ok || !Array.isArray(r.json)) throw httpError(r);
            var rows = r.json;
            if (!rows.length) return;
            return store.applyRemote(table, rows).then(function (applied) {
              if (applied.length) appliedAll[table] = (appliedAll[table] || []).concat(applied);
              cursor = rows[rows.length - 1];
              if (!mark || Date.parse(cursor.updated_at) > Date.parse(mark)) mark = cursor.updated_at;
              return store.setMeta(markKey, mark);
            }).then(function () { if (rows.length >= PAGE) return page(); });
          });
        }
        return page();
      });
    }

    /* ---------- one pass ---------- */
    function checkUser() {
      session = loadSession() || session;
      var uid = session.user.id;
      return store.getMeta('userId').then(function (known) {
        if (known === uid) return false;
        if (!known) return store.setMeta('userId', uid).then(function () { return false; });
        // A different account: this device's rows belong to someone else. Start over from the cloud.
        return store.wipe().then(function () { return store.setMeta('userId', uid); }).then(function () { return true; });
      });
    }
    function pass() {
      var applied = {}, wiped = false;
      return getToken().then(checkUser).then(function (w) {
        wiped = w;
        return L.TABLES.reduce(function (p, t) { return p.then(function () { return pushTable(t); }); }, Promise.resolve());
      }).then(function () {
        return L.TABLES.reduce(function (p, t) { return p.then(function () { return pullTable(t, applied); }); }, Promise.resolve());
      }).then(function () {
        syncedAt = Date.now(); lastError = null;
        if ((wiped || Object.keys(applied).length) && cfg.onPulled) cfg.onPulled(applied, wiped);
      });
    }
    function scheduleRetry(ms) { clearTimeout(retryTimer); retryTimer = setTimeout(run, ms || RETRY_DELAY); }
    function run() {
      if (!loadSession()) return refreshPending();
      if (running) { again = true; return running; }
      clearTimeout(retryTimer);
      setPhase('syncing');
      running = pass().then(function () {
        running = null;
        return refreshPending().then(function () {
          if (again) { again = false; return run(); }
          setPhase('idle');
        });
      }).catch(function (e) {
        running = null; again = false;
        lastError = e && e.message;
        if (lastError === 'signed-out') { phase = 'idle'; return refreshPending(); }
        var offline = (win.navigator && win.navigator.onLine === false) || e instanceof TypeError;
        phase = offline ? 'offline' : 'error';
        scheduleRetry();
        return refreshPending();
      });
      return running;
    }

    /* ---------- public ---------- */
    // Call after every local write (store.putLocal).
    function noteLocalChange() {
      refreshPending();
      if (!loadSession()) return;
      clearTimeout(timer); timer = setTimeout(run, PUSH_DELAY);
    }
    function signOut() {
      clearSession(); clearTimeout(timer); clearTimeout(retryTimer);
      lastError = null; setPhase('idle');
    }
    function init(options) {
      cfg = options || {}; session = loadSession();
      if (win.document && win.document.addEventListener) {
        win.document.addEventListener('visibilitychange', function () {
          if (win.document.hidden) { if (pendingCount) run(); } else run();
        });
      }
      if (win.addEventListener) win.addEventListener('online', function () { run(); });
      clearInterval(pollTimer);
      pollTimer = setInterval(function () { if (!win.document || !win.document.hidden) run(); }, POLL_EVERY);
      return finishRedirect().then(function () { return run(); });
    }

    return { init: init, signIn: signIn, signOut: signOut, syncNow: run, noteLocalChange: noteLocalChange, status: status,
      _pass: pass };
  }

  var api = { createSync: createSync, SUPABASE_URL: SUPABASE_URL, SESSION_KEY: SESSION_KEY };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SyncLib = api;
})(typeof window !== 'undefined' ? window : globalThis);
