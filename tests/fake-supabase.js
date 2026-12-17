/* An in-memory stand-in for the Supabase REST API, enough for sync.js:
   upsert on id (POST ?on_conflict=id), and GET with updated_at=gte / the keyset `or` filter,
   order=updated_at,id and limit. Mirrors the real schema's rules that matter: RLS by user,
   updated_at stamped by the server (one timestamp per request, like now() in a transaction),
   and the entries -> foods foreign key. Access tokens are 'tok-<userId>'. */
function createFakeSupabase(opts = {}) {
  const tables = { foods: new Map(), entries: new Map(), combos: new Map() };
  let clock = Date.parse('2026-12-16T10:00:00Z'), micro = 0;
  const maxRows = opts.maxRows || 1000;
  const log = [];
  let offline = false;

  function stamp() {
    clock += 1000; micro = (micro + 1) % 1000;
    return new Date(clock).toISOString().replace('Z', String(micro).padStart(3, '0') + '+00:00');
  }
  // How Postgres sends a timestamptz back: "+00:00", trailing zeros of the fraction dropped.
  function pgTime(iso) {
    return new Date(iso).toISOString().replace(/\.?0*Z$/, '+00:00');
  }
    function res(status, body) {
    const text = body === undefined ? '' : JSON.stringify(body);
    return { ok: status >= 200 && status < 300, status, text: async () => text, json: async () => JSON.parse(text || '{}') };
  }
  function cmp(a, b) { // order by updated_at, id
    const ta = Date.parse(a.updated_at), tb = Date.parse(b.updated_at);
    if (ta !== tb) return ta - tb;
    if (a.updated_at !== b.updated_at) return a.updated_at < b.updated_at ? -1 : 1;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  }

  async function fetch(url, init = {}) {
    if (offline) throw new TypeError('Failed to fetch');
    const u = new URL(url);
    const m = u.pathname.match(/^\/rest\/v1\/(\w+)$/);
    if (!m) return res(404, { message: 'not found' });
    const table = tables[m[1]];
    const auth = (init.headers || {}).Authorization || '';
    const user = auth.startsWith('Bearer tok-') ? auth.slice('Bearer tok-'.length) : null;
    if (!user) return res(401, { message: 'JWT' });
    log.push({ method: init.method, table: m[1], query: u.search });

    if (init.method === 'POST') {
      if (u.searchParams.get('on_conflict') !== 'id') return res(400, { message: 'expected upsert' });
      const rows = JSON.parse(init.body);
      const t = stamp();
      // check everything first: a failed statement writes nothing
      for (const r of rows) {
        const old = table.get(r.id);
        if (old && old.user_id !== user) return res(403, { message: 'new row violates row-level security policy' });
        if (m[1] === 'entries') {
          const f = tables.foods.get(r.food_id);
          if (!f || f.user_id !== user) return res(409, { message: 'violates foreign key constraint' });
        }
      }
      for (const r of rows) {
        const old = table.get(r.id);
        const row = Object.assign({}, old || {}, r, { user_id: user, updated_at: t });
        if (row.created_at) row.created_at = pgTime(row.created_at);
        table.set(r.id, row);
      }
      return res(201);
    }
    if (init.method === 'GET') {
      let rows = [...table.values()].filter((r) => r.user_id === user);
      const gte = u.searchParams.get('updated_at');
      if (gte) { const since = Date.parse(gte.replace(/^gte\./, '')); rows = rows.filter((r) => Date.parse(r.updated_at) >= since); }
      const or = u.searchParams.get('or');
      if (or) {
        const mm = or.match(/^\(updated_at\.gt\."([^"]+)",and\(updated_at\.eq\."([^"]+)",id\.gt\.([^)]+)\)\)$/);
        if (!mm) return res(400, { message: 'bad or ' + or });
        const cur = { updated_at: mm[1], id: mm[3] };
        rows = rows.filter((r) => cmp(r, cur) > 0);
      }
      rows.sort(cmp);
      const limit = Math.min(Number(u.searchParams.get('limit')) || maxRows, maxRows);
      return res(200, rows.slice(0, limit));
    }
    return res(405, { message: 'method' });
  }
  return { fetch, tables, log, setOffline(v) { offline = v; } };
}
module.exports = { createFakeSupabase };
