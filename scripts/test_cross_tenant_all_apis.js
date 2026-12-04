'use strict';

/**
 * FoodFlow — cross-tenant attack run against EVERY API route (owner checklist points 8 + 9).
 *
 * Signs in as the owner of a second business ("Cafe Beta") and calls every /api route found in
 * backend/*.js with Townside's real record ids in the URL and `cafe_id: 'townside'` in the body:
 *   1. read routes must never return Townside's data (marker strings from Townside's own records);
 *   2. write/delete routes must never change Townside's data: every tenant table is fingerprinted
 *      (rows WHERE cafe_id = 'townside', plus Townside's settings and cafes rows) before and after.
 * Runs on a temporary COPY of backend/cafe.db.
 *
 *   node scripts/test_cross_tenant_all_apis.js [--verbose]
 */

const assert = require('assert');
const { testDbSource } = require('./lib/testDb');
const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const crypto = require('crypto');
const { spawn } = require('child_process');
const Database = require('better-sqlite3');

const ROOT = path.resolve(__dirname, '..');
const PORT = 5089;
const BASE = `http://127.0.0.1:${PORT}`;
const TMP_DB = path.join(os.tmpdir(), `foodflow_xtenant_${Date.now()}.db`);
const VERBOSE = process.argv.includes('--verbose');
const BETA_PHONE = '9000000002';
const BETA_PIN = 'Beta#XTenant-77';

// Routes that would stop the whole test server, or are login/sign-up flows unrelated to tenant data
const SKIP = [/restart|shutdown|reboot|process-exit/i, /^\/api\/auth\/(logout|logout-all)$/, /^\/api\/platform\/auth\//];
// Tables whose Townside rows can legitimately change during the run (sessions, rate limits, own logs)
const VOLATILE = new Set(['auth_sessions', 'customer_sessions', 'auth_lockouts', 'ai_usage_log', 'audit_log', 'audit_logs', 'api_request_log', 'platform_audit', 'wa_message_log']);

function req(method, urlPath, { token, body, timeout = 8000 } = {}) {
  return new Promise((resolve) => {
    const u = new URL(BASE + urlPath);
    const headers = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    let payload = null;
    if (body) { payload = JSON.stringify(body); headers['Content-Type'] = 'application/json'; headers['Content-Length'] = Buffer.byteLength(payload); }
    const r = http.request({ hostname: u.hostname, port: u.port, path: u.pathname + u.search, method, headers, timeout }, (res) => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8') }));
    });
    r.on('timeout', () => { r.destroy(); resolve({ status: 0, text: 'timeout' }); });
    r.on('error', (e) => resolve({ status: -1, text: e.message }));
    if (payload) r.write(payload);
    r.end();
  });
}

function collectRoutes() {
  const out = new Map();
  const files = fs.readdirSync(path.join(ROOT, 'backend')).filter(f => f.endsWith('.js')).map(f => path.join(ROOT, 'backend', f));
  const re = /\b(?:app|router)\.(get|post|put|patch|delete)\(\s*['"`](\/api\/[^'"`]+)['"`]/g;
  for (const f of files) {
    const src = fs.readFileSync(f, 'utf8');
    let m;
    while ((m = re.exec(src))) {
      const key = `${m[1].toUpperCase()} ${m[2]}`;
      if (!out.has(key)) out.set(key, { method: m[1].toUpperCase(), path: m[2], file: path.basename(f) });
    }
  }
  return [...out.values()];
}

function tenantTables(db) {
  return db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all()
    .map(t => t.name)
    .filter(t => db.prepare(`PRAGMA table_info("${t}")`).all().some(c => c.name === 'cafe_id'));
}

function fingerprint(db, tables) {
  const fp = {};
  for (const t of tables) {
    if (VOLATILE.has(t)) continue;
    const rows = db.prepare(`SELECT * FROM "${t}" WHERE cafe_id = 'townside' ORDER BY rowid`).all();
    fp[t] = { n: rows.length, h: crypto.createHash('sha256').update(JSON.stringify(rows)).digest('hex'), rows: rows.map(r => JSON.stringify(r)) };
  }
  const s = db.prepare('SELECT * FROM settings WHERE id = 1').get();
  fp['settings#1'] = { n: 1, h: crypto.createHash('sha256').update(JSON.stringify(s)).digest('hex') };
  const c = db.prepare("SELECT * FROM cafes WHERE id = 'townside'").get();
  fp['cafes#townside'] = { n: 1, h: crypto.createHash('sha256').update(JSON.stringify(c)).digest('hex') };
  return fp;
}

// Pick a real Townside value for a path parameter, from the table the URL segment refers to
function buildResolver(db) {
  const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(t => t.name));
  const alias = {
    menu: 'menu_items', 'menu-items': 'menu_items', items: 'menu_items', inventory: 'inventory_items', kitchen: 'kitchen_tickets',
    'order-items': 'order_items', 'purchase-orders': 'purchase_orders', 'expense-categories': 'expense_categories',
    'festival-schedules': 'festival_schedules', 'festival-scheduler': 'festival_schedules', team: 'users', slip: 'orders',
    attributes: 'menu_attributes', dips: 'dips', theme: 'themes', 'social-media-links': 'social_media_links', 'audit-log': 'audit_log',
    salary: 'salary_payments', attendance: 'attendance', timers: 'timers', marketing: 'marketing_campaigns', reports: 'orders', cafes: 'cafes'
  };
  const cache = {};
  function idFrom(table, col = 'id') {
    const k = `${table}.${col}`;
    if (k in cache) return cache[k];
    let v = null;
    if (tables.has(table)) {
      try {
        const cols = db.prepare(`PRAGMA table_info("${table}")`).all().map(c => c.name);
        if (cols.includes(col)) {
          const where = cols.includes('cafe_id') ? "WHERE cafe_id = 'townside'" : (table === 'cafes' ? "WHERE id = 'townside'" : '');
          const r = db.prepare(`SELECT "${col}" AS v FROM "${table}" ${where} ORDER BY rowid LIMIT 1`).get();
          v = r ? r.v : null;
        }
      } catch (_) { }
    }
    cache[k] = v;
    return v;
  }
  function tableFor(seg) {
    if (!seg) return null;
    if (alias[seg]) return alias[seg];
    const s = seg.replace(/-/g, '_');
    for (const c of [s, s + 's', s.replace(/s$/, ''), s + 'es']) if (tables.has(c)) return c;
    return null;
  }
  return function resolve(routePath) {
    const parts = routePath.split('/');
    let unresolved = false;
    const outParts = parts.map((p, i) => {
      if (!p.startsWith(':')) return p;
      const name = p.slice(1).replace(/\?$/, '');
      const prev = parts[i - 1];
      let v = null;
      if (/cafe/i.test(name)) v = 'townside';
      else if (/^(orderId|order_id)$/i.test(name)) v = idFrom('orders');
      else if (/^(itemId|menuItemId|menu_item_id)$/i.test(name)) v = idFrom('menu_items');
      else if (/^(customerId)$/i.test(name)) v = idFrom('customers');
      else if (/^(staffId)$/i.test(name)) v = idFrom('staff');
      else {
        const t = tableFor(prev) || tableFor(parts[2]);
        if (t) v = idFrom(t, /^(slug|code|key)$/i.test(name) ? name.toLowerCase() : 'id');
        if (v == null && t) v = idFrom(t);
      }
      if (v == null) { unresolved = true; v = '1'; }
      return encodeURIComponent(String(v));
    });
    return { url: outParts.join('/'), unresolved };
  };
}

async function main() {
  const src = new Database(testDbSource(), { readonly: true });
  await src.backup(TMP_DB);
  src.close();
  {
    const pre = new Database(TMP_DB);
    pre.prepare(`INSERT INTO cafes (id, slug, name, status, phone, manager_passcode) VALUES ('cafe-beta', 'cafe-beta', 'Cafe Beta', 'active', ?, ?)`).run(BETA_PHONE, BETA_PIN);
    // Give Townside at least one record in every tenant table the API touches, so the attack always has a real target
    pre.pragma('foreign_keys = OFF');
    const seeded = [];
    for (const t of ['expenses', 'offers', 'reservations', 'attendance', 'salary_payments', 'purchase_orders', 'subcategories', 'marketing_rules', 'marketing_claims', 'social_media_links', 'whatsapp_media_library', 'whatsapp_auto_replies', 'whatsapp_templates', 'whatsapp_ignore_list', 'music_playlists', 'dips', 'expense_categories', 'attendance_logs', 'salary']) {
      try {
        const cols = pre.prepare(`PRAGMA table_info("${t}")`).all();
        if (!cols.length || !cols.some(c => c.name === 'cafe_id')) continue;
        if (pre.prepare(`SELECT 1 FROM "${t}" WHERE cafe_id = 'townside' LIMIT 1`).get()) continue;
        const names = []; const vals = [];
        for (const c of cols) {
          if (c.name === 'cafe_id') { names.push(c.name); vals.push('townside'); }
          else if (c.pk) continue;
          else if (c.notnull && c.dflt_value == null) { names.push(c.name); vals.push(/INT|REAL|NUM|BOOL/i.test(c.type) ? 1 : `seed-${t}-${c.name}`); }
        }
        pre.prepare(`INSERT INTO "${t}" (${names.map(n => `"${n}"`).join(',')}) VALUES (${names.map(() => '?').join(',')})`).run(...vals);
        seeded.push(t);
      } catch (_) { /* table or constraint not present in this schema */ }
    }
    console.log(`Seeded Townside rows in: ${seeded.join(', ') || 'none'}`);
    pre.close();
  }
  const child = spawn(process.execPath, [path.join(ROOT, 'backend', 'server.js')], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), CAFE_DB_NAME: TMP_DB, CAFE_DB_JOURNAL: 'MEMORY', WHATSAPP_DISABLE_AUTO_INIT: '1', TRUST_PROXY: '0' },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let logs = '';
  child.stdout.on('data', d => { logs += d; });
  child.stderr.on('data', d => { logs += d; });
  let alive = true;
  child.on('exit', () => { alive = false; });

  const findings = [];
  const stats = { reads: 0, writes: 0, skipped: [], unresolved: 0, statuses: {} };
  try {
    for (let i = 0; i < 80; i++) { if ((await req('GET', '/api/public/cafe-info')).status === 200) break; await new Promise(r => setTimeout(r, 250)); }
    const login = await req('POST', '/api/auth/verify-master-passcode', { body: { phone: BETA_PHONE, passcode: BETA_PIN } });
    assert.strictEqual(login.status, 200, 'Beta login failed: ' + login.text);
    const token = JSON.parse(login.text).token;

    const db = new Database(TMP_DB, { readonly: true });
    const resolve = buildResolver(db);
    const tables = tenantTables(db);
    // Strings that only exist in Townside's own records
    const markers = new Set(['7696639192']);
    for (const r of db.prepare("SELECT name FROM menu_items WHERE cafe_id = 'townside' AND length(name) >= 8 ORDER BY id LIMIT 12").all()) markers.add(r.name);
    for (const r of db.prepare("SELECT name FROM customers WHERE cafe_id = 'townside' AND length(name) >= 8 ORDER BY id LIMIT 8").all()) markers.add(r.name);
    for (const r of db.prepare("SELECT order_number FROM orders WHERE cafe_id = 'townside' AND order_number IS NOT NULL LIMIT 5").all()) markers.add(String(r.order_number));
    const before = fingerprint(db, tables);

    const routes = collectRoutes();
    const order = { GET: 0, POST: 1, PUT: 1, PATCH: 1, DELETE: 2 };
    routes.sort((a, b) => order[a.method] - order[b.method]);
    // Fill in real Townside ids for every route BEFORE the attack starts (the attack may delete rows)
    const resolved = new Map(routes.map(r => [r, resolve(r.path)]));
    db.close();
    const hostile = { cafe_id: 'townside', cafeId: 'townside', name: 'XT-PWNED', status: 'cancelled', price: 1, qty: 0, current_stock: 0, amount: 1, value: 'XT-PWNED', notes: 'XT-PWNED' };

    for (const r of routes) {
      if (!alive) break;
      if (SKIP.some(rx => rx.test(r.path))) { stats.skipped.push(`${r.method} ${r.path}`); continue; }
      const { url, unresolved } = resolved.get(r);
      if (unresolved) { stats.unresolved++; (stats.unres = stats.unres || []).push(r.method + ' ' + r.path); }
      const sep = url.includes('?') ? '&' : '?';
      const res = await req(r.method, url + (r.method === 'GET' ? `${sep}cafe_id=townside` : ''), { token, body: r.method === 'GET' ? null : hostile });
      stats.statuses[res.status] = (stats.statuses[res.status] || 0) + 1;
      if (VERBOSE) console.log(res.status, r.method, url);
      if (r.method === 'GET') {
        stats.reads++;
        if (res.status >= 200 && res.status < 300) {
          // The public business directory (/api/cafes) intentionally lists every active business's public contact details
          const publicDirectory = r.path === '/api/cafes' || r.path === '/api/cafes/:id';
          const hit = [...markers].find(m => !(publicDirectory && m === '7696639192') && res.text.includes(m)) || (res.text.includes('"cafe_id":"townside"') ? '"cafe_id":"townside"' : null);
          if (hit) findings.push(`READ LEAK  ${r.method} ${r.path} (${r.file}) -> shows Townside data: ${hit}`);
        }
      } else {
        stats.writes++;
      }
    }

    // Also try forcing the tenant through query string and header on a few core endpoints
    for (const p of ['/api/orders', '/api/customers', '/api/menu', '/api/inventory', '/api/settings', '/api/owner/overview']) {
      for (const variant of [`${p}?cafe=townside`, `${p}?cafeId=townside`]) {
        const res = await req('GET', variant, { token });
        if (res.status === 200 && [...markers].some(m => res.text.includes(m))) findings.push(`READ LEAK  GET ${variant}`);
      }
    }

    if (alive) {
      const db2 = new Database(TMP_DB, { readonly: true });
      const after = fingerprint(db2, tables);
      db2.close();
      for (const t of Object.keys(before)) {
        if (!after[t] || after[t].h !== before[t].h) {
          const old = new Set(before[t].rows || []);
          const changed = ((after[t] && after[t].rows) || []).filter(r => !old.has(r)).slice(0, 3).map(r => r.slice(0, 300));
          findings.push(`WRITE LEAK Townside rows changed in "${t}" (${before[t].n} -> ${after[t] ? after[t].n : 'gone'}) ${changed.join(' | ')}`);
        }
      }
    } else {
      findings.push('Server stopped during the run (see test-results/server_xtenant.log)');
    }
  } finally {
    child.kill();
    await new Promise(r => setTimeout(r, 800));
    try { fs.unlinkSync(TMP_DB); } catch (_) { }
  }

  console.log(`Routes called: ${stats.reads} read, ${stats.writes} write/delete; skipped ${stats.skipped.length}: ${stats.skipped.join(', ') || 'none'}`);
  if (VERBOSE && stats.unres) console.log('UNRESOLVED:\n' + stats.unres.join('\n'));
  console.log(`Status codes: ${JSON.stringify(stats.statuses)}; params without a Townside id: ${stats.unresolved}`);
  if (findings.length) {
    fs.mkdirSync(path.join(ROOT, 'test-results'), { recursive: true });
    fs.writeFileSync(path.join(ROOT, 'test-results', 'server_xtenant.log'), logs);
    console.log('\n' + findings.map(f => '❌ ' + f).join('\n'));
  }
  console.log(`\nCross-tenant all-API Result: ${findings.length ? 'FAILED' : 'PASSED'} (${findings.length} finding(s))`);
  process.exit(findings.length ? 1 : 0);
}
main().catch(e => { console.error(e); process.exit(1); });
