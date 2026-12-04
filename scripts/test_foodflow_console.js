'use strict';

/**
 * FoodFlow — Phase 3: Super Admin console API + Business Owner dashboard API.
 * Runs the server on a temporary COPY of backend/cafe.db with a second business ("Cafe Beta").
 *
 *   node scripts/test_foodflow_console.js
 */

const assert = require('assert');
const { testDbSource } = require('./lib/testDb');
const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const { spawn } = require('child_process');
const Database = require('better-sqlite3');

const ROOT = path.resolve(__dirname, '..');
const PORT = 5093;
const BASE = `http://127.0.0.1:${PORT}`;
const TMP_DB = path.join(os.tmpdir(), `foodflow_console_test_${Date.now()}.db`);
const security = require(path.join(ROOT, 'backend', 'security.js'));
const totp = require(path.join(ROOT, 'backend', 'totp.js'));
const { createPlatformAdmin } = require(path.join(ROOT, 'backend', 'platform_admin.js'));

const TOWN_PIN = 'Town#Console-1';
const BETA_PIN = 'Beta#Console-2';
const BETA_PHONE = '9000000002';
const SA_EMAIL = 'platform.console@foodflow.test';
const SA_PASSWORD = 'Console#Platform-2026x';
const KITCHEN_PW = 'Kitchen#Strong-77';

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`✅ PASS: ${name}`); }
  catch (err) { failed++; console.error(`❌ FAIL: ${name}\n   -> ${err.message}`); }
}
function req(method, urlPath, { headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(BASE + urlPath);
    const opts = { hostname: u.hostname, port: u.port, path: u.pathname + u.search, method, headers: { ...headers } };
    let payload = null;
    if (body) { payload = JSON.stringify(body); opts.headers['Content-Type'] = 'application/json'; opts.headers['Content-Length'] = Buffer.byteLength(payload); }
    const r = http.request(opts, (res) => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null; try { json = JSON.parse(text); } catch (_) { }
        resolve({ status: res.statusCode, text, json });
      });
    });
    r.on('error', reject);
    if (payload) r.write(payload);
    r.end();
  });
}
const auth = (t) => ({ Authorization: `Bearer ${t}` });
const pinLogin = (phone, passcode) => req('POST', '/api/auth/verify-master-passcode', { body: { phone, passcode } });

async function main() {
  const src = new Database(testDbSource(), { readonly: true });
  await src.backup(TMP_DB);
  src.close();
  {
    const pre = new Database(TMP_DB);
    pre.prepare("UPDATE cafes SET manager_passcode = ? WHERE id = 'townside'").run(TOWN_PIN);
    pre.prepare(`INSERT INTO cafes (id, slug, name, status, phone, manager_passcode) VALUES ('cafe-beta', 'cafe-beta', 'Cafe Beta', 'active', ?, ?)`).run(BETA_PHONE, BETA_PIN);
    createPlatformAdmin(pre, { email: SA_EMAIL, name: 'Console Test Admin', password: SA_PASSWORD });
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

  try {
    for (let i = 0; i < 80; i++) {
      try { if ((await req('GET', '/api/public/cafe-info')).status === 200) break; } catch (_) { }
      await new Promise(r => setTimeout(r, 250));
    }
    const lt = await pinLogin('7696639192', TOWN_PIN);
    let lb = await pinLogin(BETA_PHONE, BETA_PIN);
    assert.strictEqual(lt.status, 200, 'Townside login: ' + lt.text);
    assert.strictEqual(lb.status, 200, 'Beta login: ' + lb.text);
    const townTok = lt.json.token;
    let betaTok = lb.json.token;

    const s1 = await req('POST', '/api/platform/auth/login', { body: { email: SA_EMAIL, password: SA_PASSWORD } });
    assert.strictEqual(s1.status, 200, s1.text);
    const s2 = await req('POST', '/api/platform/auth/verify-mfa', { body: { challenge_token: s1.json.challenge_token, code: totp.generateCode(s1.json.mfa_secret) } });
    assert.strictEqual(s2.status, 200, s2.text);
    const saTok = s2.json.token;

    // A Townside order for "today" so the dashboard has numbers to check
    {
      const db = new Database(TMP_DB);
      db.prepare("INSERT INTO users (name, email, password, role, cafe_id) VALUES ('Kitchen Test', 'kitchen.console@townside.test', ?, 'kitchen', 'townside')").run(security.hashSecret(KITCHEN_PW));
      db.prepare("INSERT INTO orders (order_number, type, customer_name, subtotal, total, payment_status, status, cafe_id, created_at) VALUES ('CONSOLE-1', 'dine-in', 'Console Guest', 300, 300, 'paid', 'paid', 'townside', CURRENT_TIMESTAMP)").run();
      db.close();
    }

    await test('Owner dashboard returns the business\'s own figures (matches the database)', async () => {
      const r = await req('GET', '/api/owner/overview', { headers: auth(townTok) });
      assert.strictEqual(r.status, 200, r.text.slice(0, 300));
      const db = new Database(TMP_DB, { readonly: true });
      const exp = db.prepare(`SELECT COUNT(*) n, COALESCE(SUM(total),0) s FROM orders WHERE cafe_id = 'townside' AND status NOT IN ('voided','cancelled','void','canceled') AND date(created_at, '+330 minutes') = date('now', '+330 minutes')`).get();
      db.close();
      assert.strictEqual(r.json.business.id, 'townside');
      assert.strictEqual(r.json.today.orders, exp.n);
      assert.strictEqual(r.json.today.sales, Math.round(exp.s * 100) / 100);
      assert(r.json.today.orders >= 1, 'today order missing');
      assert.strictEqual(r.json.last7.length, 7);
      assert.strictEqual(r.json.setup_total, 6);
      assert(r.json.subscription, 'subscription block missing');
    });

    await test('A second business sees only its own (empty) dashboard', async () => {
      const r = await req('GET', '/api/owner/overview', { headers: auth(betaTok) });
      assert.strictEqual(r.status, 200, r.text.slice(0, 300));
      assert.strictEqual(r.json.business.id, 'cafe-beta');
      assert.strictEqual(r.json.today.orders, 0);
      assert.strictEqual(r.json.menu_items, 0);
      assert(!/Console Guest|Townside|"townside"/.test(r.text), 'Townside data visible on Cafe Beta dashboard');
      const sw = await req('GET', '/api/owner/overview?cafe=townside', { headers: auth(betaTok) });
      assert.strictEqual(sw.status, 403, `tenant switch -> ${sw.status}`);
    });

    await test('Dashboard and console are closed to the public and to the wrong roles', async () => {
      assert.strictEqual((await req('GET', '/api/owner/overview')).status, 401);
      assert.strictEqual((await req('GET', '/api/platform/overview')).status, 401);
      assert.strictEqual((await req('GET', '/api/platform/overview', { headers: auth(townTok) })).status, 403, 'owner reached Super Admin console');
      assert.strictEqual((await req('POST', '/api/platform/cafes/cafe-beta/status', { headers: auth(townTok), body: { status: 'suspended', reason: 'x' } })).status, 403);
      const k = await req('POST', '/api/auth/login', { body: { email: 'kitchen.console@townside.test', password: KITCHEN_PW } });
      assert.strictEqual(k.status, 200, 'kitchen login: ' + k.text.slice(0, 200));
      const kd = await req('GET', '/api/owner/overview', { headers: auth(k.json.token) });
      assert.strictEqual(kd.status, 403, `kitchen role reached owner dashboard: ${kd.status}`);
    });

    await test('Super Admin console lists every business with plan, usage and sales, and no secrets', async () => {
      const r = await req('GET', '/api/platform/overview', { headers: auth(saTok) });
      assert.strictEqual(r.status, 200, r.text.slice(0, 300));
      const db = new Database(TMP_DB, { readonly: true });
      const n = db.prepare('SELECT COUNT(*) n FROM cafes').get().n;
      db.close();
      assert.strictEqual(r.json.totals.businesses, n);
      const ids = r.json.businesses.map(b => b.id);
      assert(ids.includes('townside') && ids.includes('cafe-beta'));
      const town = r.json.businesses.find(b => b.id === 'townside');
      assert(town.orders_today >= 1 && town.is_primary);
      assert(town.complimentary, 'primary business plan must be complimentary');
      assert.strictEqual(r.json.totals.paying, 0, 'complimentary plan counted as paying');
      assert.strictEqual(r.json.totals.mrr_inr, 0, 'complimentary plan counted as revenue');
      assert(!/scrypt\$|manager_passcode|password/i.test(r.text), 'console response leaks credential fields');
    });

    await test('Townside (primary business) cannot be suspended or archived', async () => {
      const r = await req('POST', '/api/platform/cafes/townside/status', { headers: auth(saTok), body: { status: 'suspended', reason: 'test' } });
      assert.strictEqual(r.status, 400);
      const d = await req('DELETE', '/api/master/cafes/townside', { headers: auth(saTok) });
      assert.strictEqual(d.status, 400);
    });

    await test('Suspending a business needs a reason, signs it out and closes its QR menu; reactivating restores it', async () => {
      const noReason = await req('POST', '/api/platform/cafes/cafe-beta/status', { headers: auth(saTok), body: { status: 'suspended' } });
      assert.strictEqual(noReason.status, 400);
      const s = await req('POST', '/api/platform/cafes/cafe-beta/status', { headers: auth(saTok), body: { status: 'suspended', reason: 'Unpaid invoice (test)' } });
      assert.strictEqual(s.status, 200, s.text);
      assert((await req('GET', '/api/orders', { headers: auth(betaTok) })).status >= 401, 'suspended session still works');
      assert.strictEqual((await req('GET', '/api/menu?cafe=cafe-beta')).status, 404, 'suspended QR menu still open');
      assert.notStrictEqual((await pinLogin(BETA_PHONE, BETA_PIN)).status, 200, 'suspended business can still sign in');
      const a = await req('POST', '/api/platform/cafes/cafe-beta/status', { headers: auth(saTok), body: { status: 'active' } });
      assert.strictEqual(a.status, 200);
      lb = await pinLogin(BETA_PHONE, BETA_PIN);
      assert.strictEqual(lb.status, 200, 'reactivated business cannot sign in: ' + lb.text);
      betaTok = lb.json.token;
    });

    await test('Super Admin can extend a free trial (bounded 1-90 days)', async () => {
      const bad = await req('POST', '/api/platform/cafes/cafe-beta/extend-trial', { headers: auth(saTok), body: { days: 500 } });
      assert.strictEqual(bad.status, 400);
      const before = (await req('GET', '/api/owner/overview', { headers: auth(betaTok) })).json.subscription;
      const r = await req('POST', '/api/platform/cafes/cafe-beta/extend-trial', { headers: auth(saTok), body: { days: 10 } });
      assert.strictEqual(r.status, 200, r.text);
      assert(Number(r.json.subscription.trial_ends_at) >= Number(before.trial_ends_at) + 10 * 86400000 - 5000, 'trial not extended');
    });

    await test('"Delete business" archives it and keeps all its records', async () => {
      const db0 = new Database(TMP_DB);
      db0.prepare("INSERT INTO orders (order_number, type, customer_name, subtotal, total, payment_status, status, cafe_id) VALUES ('BETA-KEEP', 'dine-in', 'Beta Keep', 50, 50, 'paid', 'paid', 'cafe-beta')").run();
      db0.close();
      const d = await req('DELETE', '/api/master/cafes/cafe-beta', { headers: auth(saTok) });
      assert.strictEqual(d.status, 200, d.text);
      const db = new Database(TMP_DB, { readonly: true });
      const row = db.prepare("SELECT status FROM cafes WHERE id = 'cafe-beta'").get();
      const kept = db.prepare("SELECT COUNT(*) n FROM orders WHERE cafe_id = 'cafe-beta'").get().n;
      db.close();
      assert(row, 'business row was deleted');
      assert.strictEqual(row.status, 'archived');
      assert(kept >= 1, 'business orders were deleted');
      assert((await req('GET', '/api/orders', { headers: auth(betaTok) })).status >= 401, 'archived business session still works');
    });

    await test('Platform actions are recorded in the platform audit, never in a business\'s own audit log', async () => {
      const r = await req('GET', '/api/platform/audit', { headers: auth(saTok) });
      assert.strictEqual(r.status, 200);
      const actions = r.json.events.map(e => e.action);
      for (const a of ['PLATFORM_LOGIN_SUCCESS', 'BUSINESS_SUSPENDED', 'BUSINESS_ACTIVE', 'TRIAL_EXTENDED', 'BUSINESS_ARCHIVED']) {
        assert(actions.includes(a), `missing platform audit event ${a}`);
      }
      assert(r.json.events.some(e => e.admin_email === SA_EMAIL), 'audit missing admin identity');
      const db = new Database(TMP_DB, { readonly: true });
      const leaked = db.prepare("SELECT COUNT(*) n FROM audit_log WHERE action LIKE 'PLATFORM_%'").get().n;
      db.close();
      assert.strictEqual(leaked, 0, 'Super Admin sign-ins written into a business audit log');
      assert.strictEqual((await req('GET', '/api/platform/audit', { headers: auth(townTok) })).status, 403);
    });
  } finally {
    child.kill();
    await new Promise(r => setTimeout(r, 800));
    try { fs.unlinkSync(TMP_DB); } catch (_) { }
  }
  if (failed) {
    fs.mkdirSync(path.join(ROOT, 'test-results'), { recursive: true });
    fs.writeFileSync(path.join(ROOT, 'test-results', 'server_console.log'), logs);
  }
  console.log(`\nConsole/Dashboard Result: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
main().catch(e => { console.error(e); process.exit(1); });
