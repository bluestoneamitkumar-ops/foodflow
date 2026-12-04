'use strict';

/**
 * FoodFlow — tenant data-isolation regression suite (Phase 2).
 * Runs the server on a temporary COPY of backend/cafe.db with a second tenant ("Cafe Beta").
 *
 *   node scripts/test_foodflow_tenancy.js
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
const PORT = 5095;
const BASE = `http://127.0.0.1:${PORT}`;
const TMP_DB = path.join(os.tmpdir(), `foodflow_tenancy_test_${Date.now()}.db`);
const security = require(path.join(ROOT, 'backend', 'security.js'));

const TOWN_PIN = 'Town#Tenancy-1';
const BETA_PIN = 'Beta#Tenancy-2';
const BETA_PHONE = '9000000002';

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
        const buf = Buffer.concat(chunks);
        const text = buf.toString('utf8');
        let json = null; try { json = JSON.parse(text); } catch (_) { }
        resolve({ status: res.statusCode, text, json, headers: res.headers });
      });
    });
    r.on('error', reject);
    if (payload) r.write(payload);
    r.end();
  });
}
const auth = (t) => ({ Authorization: `Bearer ${t}` });

async function main() {
  const src = new Database(testDbSource(), { readonly: true });
  await src.backup(TMP_DB);
  src.close();
  let townUpi = null;
  {
    const pre = new Database(TMP_DB);
    pre.prepare("UPDATE cafes SET manager_passcode = ? WHERE id = 'townside'").run(TOWN_PIN);
    townUpi = (pre.prepare('SELECT upi_id FROM settings WHERE id = 1').get() || {}).upi_id;
    pre.prepare(`INSERT INTO cafes (id, slug, name, status, phone, manager_passcode) VALUES ('cafe-beta', 'cafe-beta', 'Cafe Beta', 'active', ?, ?)`).run(BETA_PHONE, BETA_PIN);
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

    const lt = await req('POST', '/api/auth/verify-master-passcode', { body: { phone: '7696639192', passcode: TOWN_PIN } });
    const lb = await req('POST', '/api/auth/verify-master-passcode', { body: { phone: BETA_PHONE, passcode: BETA_PIN } });
    assert.strictEqual(lt.status, 200, 'Townside login: ' + lt.text);
    assert.strictEqual(lb.status, 200, 'Beta login: ' + lb.text);
    const townTok = lt.json.token;
    const betaTok = lb.json.token;

    await test('A business without a UPI ID never gets another business\'s UPI ID', async () => {
      const r = await req('POST', '/api/upi/generate-qr?cafe=cafe-beta', { body: { amount: 100, order_id: 'X1' } });
      assert.strictEqual(r.status, 400, `Expected 400 (not configured), got ${r.status}: ${r.text.slice(0, 200)}`);
      if (townUpi) assert(!r.text.includes(townUpi), 'Townside UPI ID leaked into Cafe Beta payment');
      const img = await req('GET', '/api/upi/qr-image?cafe=cafe-beta&amount=50');
      assert.strictEqual(img.status, 404, `qr-image should 404 for unconfigured tenant, got ${img.status}`);
    });

    await test('Public callers cannot inject their own UPI ID into a business\'s payment QR', async () => {
      if (!townUpi) return; // nothing to compare against
      const r = await req('POST', '/api/upi/generate-qr', { body: { amount: 120, order_id: 'X2', upi_id: 'attacker@upi', upi_merchant_name: 'Townside Cafe', cafe_id: 'cafe-beta' } });
      assert.strictEqual(r.status, 200, r.text.slice(0, 200));
      assert(!r.text.includes('attacker@upi'), 'Attacker VPA accepted from public request');
      assert(r.text.includes(townUpi), 'Configured Townside VPA should be used');
    });

    await test('Body cafe_id cannot redirect a payment QR to another tenant', async () => {
      const r = await req('POST', '/api/upi/generate-qr?cafe=cafe-beta', { body: { amount: 10, cafe_id: 'townside' } });
      assert.strictEqual(r.status, 400, `Expected Cafe Beta (unconfigured) context, got ${r.status}`);
    });

    await test('Each owner only sees their own menu, orders, customers, inventory and settings', async () => {
      for (const p of ['/api/orders', '/api/customers', '/api/inventory', '/api/expenses', '/api/staff']) {
        const rb = await req('GET', p, { headers: auth(betaTok) });
        assert.strictEqual(rb.status, 200, `${p} beta -> ${rb.status}`);
        const body = rb.text;
        assert(!body.includes('"cafe_id":"townside"'), `${p}: Cafe Beta sees Townside rows`);
      }
      const sb = await req('GET', '/api/settings', { headers: auth(betaTok) });
      assert.strictEqual(sb.status, 200);
      assert.notStrictEqual(sb.json.cafe_name, 'Townside Cafe', 'Cafe Beta settings show Townside name');
      if (townUpi) assert(!sb.text.includes(townUpi), 'Cafe Beta settings expose Townside UPI ID');
    });

    await test('Owner cannot switch tenant with ?cafe= or X-Cafe-Id', async () => {
      const a = await req('GET', '/api/orders?cafe=townside', { headers: auth(betaTok) });
      assert.strictEqual(a.status, 403, `query switch -> ${a.status}`);
      const b = await req('GET', '/api/orders', { headers: { ...auth(betaTok), 'X-Cafe-Id': 'townside' } });
      assert.strictEqual(b.status, 403, `header switch -> ${b.status}`);
    });

    await test('Owner cannot modify another tenant\'s records by id', async () => {
      const db = new Database(TMP_DB, { readonly: true });
      const townItem = db.prepare("SELECT id, price FROM menu_items WHERE cafe_id = 'townside' LIMIT 1").get();
      const townOrder = db.prepare("SELECT id FROM orders WHERE cafe_id = 'townside' LIMIT 1").get();
      db.close();
      const r1 = await req('PUT', `/api/menu/${townItem.id}`, { headers: auth(betaTok), body: { price: 1 } });
      const r2 = await req('PUT', `/api/orders/${townOrder.id}`, { headers: auth(betaTok), body: { status: 'cancelled' } });
      const r3 = await req('GET', `/api/orders/${townOrder.id}`, { headers: auth(betaTok) });
      const db2 = new Database(TMP_DB, { readonly: true });
      const after = db2.prepare('SELECT price FROM menu_items WHERE id = ?').get(townItem.id);
      const ord = db2.prepare('SELECT status FROM orders WHERE id = ?').get(townOrder.id);
      db2.close();
      assert.strictEqual(Number(after.price), Number(townItem.price), `Townside menu price changed by Cafe Beta (status ${r1.status})`);
      assert.notStrictEqual(ord.status, 'cancelled', `Townside order cancelled by Cafe Beta (status ${r2.status})`);
      assert(r3.status === 404 || r3.status === 403, `Cafe Beta can read Townside order (${r3.status})`);
    });

    await test('Records created by Cafe Beta are stored under Cafe Beta (no silent Townside default)', async () => {
      const r = await req('POST', '/api/festival-schedules', { headers: auth(betaTok), body: { festival_name: 'Beta Fest', festival_date: '2027-01-15' } });
      assert([200, 201].includes(r.status), `create -> ${r.status}: ${r.text.slice(0, 200)}`);
      const db = new Database(TMP_DB, { readonly: true });
      const row = db.prepare("SELECT cafe_id FROM festival_schedules WHERE festival_name = 'Beta Fest'").get();
      db.close();
      assert(row, 'festival schedule not stored');
      assert.strictEqual(row.cafe_id, 'cafe-beta', `stored under ${row.cafe_id}`);
      const t = await req('GET', '/api/festival-schedules', { headers: auth(townTok) });
      assert(!t.text.includes('Beta Fest'), 'Townside can see Cafe Beta festival schedule');
    });

    await test('Townside owner still sees all Townside data', async () => {
      const r = await req('GET', '/api/settings', { headers: auth(townTok) });
      assert.strictEqual(r.status, 200);
      assert.strictEqual(r.json.cafe_name, 'Townside Cafe');
    });
  } finally {
    child.kill();
    await new Promise(r => setTimeout(r, 800));
    try { fs.unlinkSync(TMP_DB); } catch (_) { }
  }
  if (failed) console.log(logs.slice(-3000));
  console.log(`\nFoodFlow Tenancy Suite Result: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
main().catch(e => { console.error(e); process.exit(1); });
