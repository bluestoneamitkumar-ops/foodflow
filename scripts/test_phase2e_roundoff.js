'use strict';

/**
 * FoodFlow — BUG-23: the bill total is always the system's own sum.   node scripts/test_phase2e_roundoff.js
 *
 * - A staff-typed total far from the real sum is ignored: subtotal − discount + tax = total
 * - Cash rounding of up to ₹1 is allowed and kept as its own round-off line (also for edited and offline bills)
 * - The printed bill shows the round-off line
 */

const assert = require('assert');
const crypto = require('crypto');
const { testDbSource } = require('./lib/testDb');
const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const { spawn } = require('child_process');
const Database = require('better-sqlite3');
const { chromium } = require('playwright');

const ROOT = path.resolve(__dirname, '..');
const PORT = 5109;
const BASE = `http://127.0.0.1:${PORT}`;
const TMP_DB = path.join(os.tmpdir(), `foodflow_roundoff_${Date.now()}.db`);
const TOWN_PIN = '593817';

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`✅ PASS: ${name}`); }
  catch (e) { failed++; console.error(`❌ FAIL: ${name}\n   -> ${e.message}`); }
}
function api(method, p, { body, token } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;
    const headers = payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {};
    if (token) headers.Authorization = `Bearer ${token}`;
    const r = http.request({ hostname: '127.0.0.1', port: PORT, path: p, method, headers }, (res) => {
      const ch = []; res.on('data', c => ch.push(c));
      res.on('end', () => { const text = Buffer.concat(ch).toString(); let json = null; try { json = JSON.parse(text); } catch (_) { } resolve({ status: res.statusCode, text, json }); });
    });
    r.on('error', reject); if (payload) r.write(payload); r.end();
  });
}

async function main() {
  const src = new Database(testDbSource(), { readonly: true });
  await src.backup(TMP_DB);
  src.close();
  const db = new Database(TMP_DB);
  db.prepare("UPDATE cafes SET manager_passcode = ? WHERE id = 'townside'").run(TOWN_PIN);
  const child = spawn(process.execPath, [path.join(ROOT, 'backend', 'server.js')], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), CAFE_DB_NAME: TMP_DB, CAFE_DB_JOURNAL: 'MEMORY', WHATSAPP_DISABLE_AUTO_INIT: '1', TRUST_PROXY: '0', BILLING_JOB_DISABLE: '1' },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let logs = '';
  child.stdout.on('data', d => { logs += d; });
  child.stderr.on('data', d => { logs += d; });
  let browser;
  try {
    for (let i = 0; i < 120; i++) {
      try { if ((await api('GET', '/api/public/cafe-info')).status === 200) break; } catch (_) { }
      await new Promise(r => setTimeout(r, 250));
    }
    const reg = await api('POST', '/api/auth/register-restaurant', {
      body: { restaurant_name: 'Roundoff Diner', owner_name: 'Test Owner', email: `ro.${crypto.randomBytes(4).toString('hex')}@example.test`,
        password: 'StrongPassword#2026', country_code: 'IN', currency_code: 'INR', currency_symbol: '₹', timezone: 'Asia/Kolkata', city: 'Pune' }
    });
    assert.strictEqual(reg.status, 201, reg.text.slice(0, 200));
    const tok = reg.json.token, cid = reg.json.cafe.id;
    const cat = db.prepare("INSERT INTO categories (cafe_id, name, slug, icon, active, sort_order) VALUES (?, 'Mains', ?, 'x', 1, 1)").run(cid, 'ro_' + Date.now()).lastInsertRowid;
    const dish = db.prepare('INSERT INTO menu_items (cafe_id, category_id, name, price, cost, veg, available) VALUES (?, ?, ?, 99.5, 40, 1, 1)').run(cid, cat, 'Thali').lastInsertRowid;
    const row = (id) => db.prepare('SELECT subtotal, discount, tax, total, round_off FROM orders WHERE id = ?').get(id);

    await test('A staff-typed total far from the real sum is ignored; the stored bill adds up', async () => {
      const r = await api('POST', '/api/orders', { token: tok, body: { type: 'takeaway', tax: 10, discount: 5, total: 1, items: [{ menu_item_id: dish, qty: 2 }] } });
      assert.strictEqual(r.status, 200, r.text.slice(0, 200));
      const o = row(r.json.id);
      assert.strictEqual(o.total, 199 - 5 + 10);
      assert.strictEqual(o.round_off, 0);
      assert.strictEqual(r.json.total, 204);
    });

    await test('Cash rounding of up to ₹1 is kept as its own round-off line', async () => {
      const r = await api('POST', '/api/orders', { token: tok, body: { type: 'takeaway', tax: 0, total: 100, items: [{ menu_item_id: dish, qty: 1 }] } });
      const o = row(r.json.id);
      assert.deepStrictEqual({ total: o.total, round_off: o.round_off }, { total: 100, round_off: 0.5 });
      assert.strictEqual(Math.round((o.subtotal - o.discount + o.tax + o.round_off) * 100) / 100, o.total);
      const down = await api('POST', '/api/orders', { token: tok, body: { type: 'takeaway', tax: 0, total: 99, items: [{ menu_item_id: dish, qty: 1 }] } });
      assert.strictEqual(row(down.json.id).round_off, -0.5);
    });

    await test('Edited and offline-synced bills follow the same rule', async () => {
      const r = await api('POST', '/api/orders', { token: tok, body: { type: 'takeaway', tax: 0, items: [{ menu_item_id: dish, qty: 1 }] } });
      const ed = await api('PUT', `/api/orders/${r.json.id}`, { token: tok, body: { tax: 0, total: 200, items: [{ menu_item_id: dish, qty: 2 }] } });
      assert.strictEqual(ed.status, 200, ed.text.slice(0, 200));
      assert.deepStrictEqual({ total: row(r.json.id).total, round_off: row(r.json.id).round_off }, { total: 200, round_off: 1 });
      const ed2 = await api('PUT', `/api/orders/${r.json.id}`, { token: tok, body: { tax: 0, total: 5000, items: [{ menu_item_id: dish, qty: 2 }] } });
      assert.strictEqual(ed2.status, 200);
      assert.deepStrictEqual({ total: row(r.json.id).total, round_off: row(r.json.id).round_off }, { total: 199, round_off: 0 });
      const off = await api('POST', '/api/pos/offline-sync', { token: tok, body: { transactions: [{ client_order_uuid: crypto.randomUUID(), type: 'takeaway', tax: 0, total: 9999, items: [{ menu_item_id: dish, qty: 1 }] }] } });
      assert.strictEqual(off.status, 200, off.text.slice(0, 200));
      const sid = (off.json.synced || [])[0] && off.json.synced[0].server_order_id;
      assert.ok(sid, off.text.slice(0, 200));
      assert.deepStrictEqual({ total: row(sid).total, round_off: row(sid).round_off }, { total: 99.5, round_off: 0 });
    });

    await test('The printed bill shows the round-off line', async () => {
      browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
      const page = await (await browser.newContext()).newPage();
      await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, r => r.abort());
      await page.goto(`${BASE}/admin/`, { waitUntil: 'networkidle' });
      await page.click('#admin-tab-pin');
      await page.fill('#admin-input-phone-pin', '7696639192');
      await page.fill('#admin-input-passcode', TOWN_PIN);
      await page.click('#btn-admin-verify-pin');
      await page.waitForFunction(() => !!localStorage.getItem('townside_token'), null, { timeout: 15000 });
      await page.waitForTimeout(2000);
      const html = await page.evaluate(() => {
        renderReceipt(1, { order_number: 'T1', subtotal: 99.5, tax: 0, discount: 0, total: 100, round_off: 0.5, items: [{ name: 'Thali', qty: 1, unit_price: 99.5, line_total: 99.5 }] }, 'T1');
        return document.getElementById('receipt-preview-content').innerText;
      });
      assert.ok(/Round-off:\s*\+₹0\.50/.test(html), html.slice(-400));
    });
  } finally {
    if (browser) await browser.close().catch(() => { });
    child.kill();
    db.close();
    await new Promise(r => setTimeout(r, 600));
    for (const f of [TMP_DB, TMP_DB + '-wal', TMP_DB + '-shm']) { try { fs.unlinkSync(f); } catch (_) { } }
  }
  console.log(`\nPhase 2e round-off Result: ${passed} passed, ${failed} failed`);
  if (failed) { console.log(logs.slice(-1500)); process.exit(1); }
}

main().catch(e => { console.error(e); process.exit(1); });
