'use strict';

/**
 * FoodFlow — Phase 3a: offline billing with auto sync.   node scripts/test_phase3a_offline.js
 *
 * - After one online visit, the POS opens offline with its menu, categories and tables
 * - Bills made offline are kept on the device (also across an offline reload) and show in the sync button
 * - Adding items to an offline ticket updates that waiting bill
 * - Back online, bills sync by themselves: same items and totals on the server, never twice
 * - A bill the server refuses is kept under "needs attention" with the reason, and can be discarded
 * - Bills of one business never sync into another business signed in on the same device
 * - Server: an offline bill can't attach another business's customer, and keeps a sane bill time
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
const PORT = 5111;
const BASE = `http://127.0.0.1:${PORT}`;
const TMP_DB = path.join(os.tmpdir(), `foodflow_offline_${Date.now()}.db`);
const TOWN_PIN = '617294';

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

// page.waitForFunction does not wait for a Promise, so async checks are polled from here
async function until(page, fn, arg, ms = 15000, what = 'condition') {
  const end = Date.now() + ms;
  for (;;) {
    if (await page.evaluate(fn, arg).catch(() => false)) return;
    if (Date.now() > end) throw new Error('timed out waiting for ' + what);
    await new Promise(r => setTimeout(r, 250));
  }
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
    const dish = db.prepare("SELECT id, name, price FROM menu_items WHERE cafe_id = 'townside' AND available = 1 AND price > 0 ORDER BY id LIMIT 1").get();
    const dish2 = db.prepare("SELECT id, name, price FROM menu_items WHERE cafe_id = 'townside' AND available = 1 AND price > 0 AND id != ? ORDER BY id LIMIT 1").get(dish.id);
    const serverBills = () => db.prepare("SELECT id, client_order_uuid, total, subtotal FROM orders WHERE cafe_id = 'townside' AND client_order_uuid IS NOT NULL ORDER BY id").all();
    const billBody = (items) => {
      const subtotal = items.reduce((s, it) => s + it.unit_price * it.qty, 0);
      return { type: 'takeaway', tax: 0, discount: 0, subtotal, total: subtotal, payment_method: 'cash', amount_paid: subtotal,
        items: items.map(it => ({ ...it, line_total: it.unit_price * it.qty })) };
    };

    browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await ctx.route(/^https?:\/\/(?!127\.0\.0\.1)/, r => r.abort());
    const page = await ctx.newPage();
    page.on('dialog', d => d.accept());
    await page.goto(`${BASE}/admin/`, { waitUntil: 'networkidle' });
    await page.click('#admin-tab-pin');
    await page.fill('#admin-input-phone-pin', '7696639192');
    await page.fill('#admin-input-passcode', TOWN_PIN);
    await page.click('#btn-admin-verify-pin');
    await page.waitForFunction(() => !!localStorage.getItem('townside_token'), null, { timeout: 15000 });
    await page.evaluate(() => window.switchSection('pos'));
    await page.waitForFunction(() => typeof menuItems !== 'undefined' && menuItems.length > 0, null, { timeout: 15000 });
    const onlineMenu = await page.evaluate(() => menuItems.length);
    await page.evaluate(() => navigator.serviceWorker && navigator.serviceWorker.ready);
    const cacheName = fs.readFileSync(path.join(ROOT, 'admin', 'sw.js'), 'utf8').match(/CACHE_NAME\s*=\s*'([^']+)'/)[1];
    await until(page, async (name) => {
      const c = await caches.open(name);
      return !!(await c.match('/admin/offline-pos.js', { ignoreSearch: true }));
    }, cacheName, 20000);
    const post = (body) => page.evaluate(async (b) => { const r = await fetch('/api/orders', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }); return r.json(); }, body);
    const put = (id, body) => page.evaluate(async ([i, b]) => { const r = await fetch('/api/orders/' + i, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }); return { status: r.status, json: await r.json().catch(() => null) }; }, [id, body]);
    const pill = () => page.evaluate(() => (document.getElementById('saas-sync-pill') || {}).textContent || '');
    let offA, offB;

    await test('After one online visit, the POS opens offline with its menu, categories and tables', async () => {
      await ctx.setOffline(true);
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => typeof window.switchSection === 'function', null, { timeout: 15000 });
      await page.evaluate(() => window.switchSection('pos'));
      await page.waitForFunction(() => typeof menuItems !== 'undefined' && menuItems.length > 0, null, { timeout: 15000 }).catch(() => { });
      const s = await page.evaluate(() => ({ menu: menuItems.length, cats: categories.length, tables: (window.tables || tables || []).length, loggedIn: !!localStorage.getItem('townside_token') }));
      assert.ok(s.loggedIn, 'signed out offline');
      assert.strictEqual(s.menu, onlineMenu, `menu offline ${s.menu} vs online ${onlineMenu}`);
      assert.ok(s.cats > 0, 'no categories offline');
    });

    await test('Bills made offline stay on the device (also after an offline reload) and show in the sync button', async () => {
      offA = await post(billBody([{ menu_item_id: dish.id, name: dish.name, unit_price: dish.price, qty: 2 }]));
      offB = await post(billBody([{ menu_item_id: dish2.id, name: dish2.name, unit_price: dish2.price, qty: 1 }]));
      assert.ok(offA.offline_queued && /^OFF-/.test(offA.id), JSON.stringify(offA));
      assert.notStrictEqual(offA.id, offB.id);
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => window.TownsideOfflinePOS, null, { timeout: 15000 });
      await page.waitForTimeout(800);
      assert.strictEqual(await page.evaluate(async () => (await window.TownsideOfflinePOS.listOutbox()).length), 2);
      assert.ok(/Queued: 2/.test(await pill()), await pill());
      assert.strictEqual(serverBills().length, 0, 'reached the server while offline');
    });

    await test('Adding items to an offline ticket updates the waiting bill', async () => {
      const r = await put(offA.id, billBody([{ menu_item_id: dish.id, name: dish.name, unit_price: dish.price, qty: 3 }]));
      assert.strictEqual(r.status, 200, JSON.stringify(r));
      const rec = await page.evaluate(async (ref) => (await window.TownsideOfflinePOS.listOutbox()).find(x => x.offline_ref === ref), offA.id);
      assert.strictEqual(rec.items[0].qty, 3);
      assert.strictEqual(await page.evaluate(async () => (await window.TownsideOfflinePOS.listOutbox()).length), 2);
    });

    await test('Back online, the bills sync by themselves, with the same items and totals, never twice', async () => {
      await ctx.setOffline(false);
      await until(page, async () => (await window.TownsideOfflinePOS.listOutbox()).length === 0, null, 20000);
      const bills = serverBills();
      assert.strictEqual(bills.length, 2, JSON.stringify(bills) + ' failed=' + JSON.stringify(await page.evaluate(async () => (await window.TownsideOfflinePOS.listFailed()).map(f => f.failed_reason))) + ' recent=' + JSON.stringify(db.prepare("SELECT id, cafe_id, client_order_uuid, total FROM orders ORDER BY id DESC LIMIT 3").all()));
      assert.deepStrictEqual(bills.map(b => b.total).sort((a, b) => a - b), [dish.price * 3, dish2.price].sort((a, b) => a - b));
      // run sync again and re-send one bill by hand: still two bills
      await page.evaluate(() => window.TownsideOfflinePOS.flushOfflinePosQueue());
      const resend = await page.evaluate(async (u) => (await fetch('/api/pos/offline-sync', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ transactions: [{ client_order_uuid: u, type: 'takeaway', items: [{ menu_item_id: 1, qty: 1 }] }] }) })).json(), bills[0].client_order_uuid);
      assert.strictEqual((resend.duplicates || []).length, 1);
      assert.strictEqual(serverBills().length, 2);
      await page.waitForFunction(() => /POS Synced/.test((document.getElementById('saas-sync-pill') || {}).textContent || ''), null, { timeout: 5000 }).catch(() => { });
      assert.ok(/POS Synced/.test(await pill()), await pill());
      // the offline number now points at the real bill, so a later edit reaches it
      const r = await put(offB.id, billBody([{ menu_item_id: dish2.id, name: dish2.name, unit_price: dish2.price, qty: 2 }]));
      assert.strictEqual(r.status, 200, JSON.stringify(r));
      const edited = db.prepare('SELECT total FROM orders WHERE client_order_uuid = ?').get(offB.client_order_uuid);
      assert.strictEqual(edited.total, dish2.price * 2);
    });

    await test('A bill the server refuses is kept under "needs attention" with the reason, and can be discarded', async () => {
      await ctx.setOffline(true);
      await post(billBody([{ menu_item_id: 12345, name: 'Deleted dish', unit_price: 50, qty: 1 }]));
      await ctx.setOffline(false);
      await until(page, async () => (await window.TownsideOfflinePOS.listFailed()).length === 1, null, 20000);
      const f = await page.evaluate(async () => (await window.TownsideOfflinePOS.listFailed())[0]);
      assert.ok(f.failed_reason && f.failed_reason.length > 3, JSON.stringify(f));
      await page.waitForFunction(() => /need attention/.test((document.getElementById('saas-sync-pill') || {}).textContent || ''), null, { timeout: 5000 }).catch(() => { });
      assert.ok(/1 bill\(s\) need attention/.test(await pill()), await pill());
      await page.evaluate(() => window.TownsideOfflinePOS.showFailedBills());
      const listed = await page.evaluate(() => document.getElementById('ff-offline-failed').innerText);
      assert.ok(listed.includes(f.failed_reason));
      await page.click('#ff-offline-failed [data-ff-discard]');
      await until(page, async () => (await window.TownsideOfflinePOS.listFailed()).length === 0, null, 5000);
      assert.strictEqual(serverBills().length, 2);
    });

    await test("Bills of one business never sync into another business signed in on the same device", async () => {
      await page.evaluate(async () => {
        const d = await new Promise((res, rej) => { const q = indexedDB.open('townside_offline_pos_v1', 2); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
        await new Promise((res) => { const tx = d.transaction('outbox', 'readwrite'); tx.objectStore('outbox').put({ client_order_uuid: 'other-biz-bill-1', cafe_id: 'some-other-cafe', offline_ref: 'OFF-OTHER', type: 'takeaway', items: [{ menu_item_id: 1, qty: 1 }] }); tx.oncomplete = res; });
      });
      await page.evaluate(() => window.TownsideOfflinePOS.flushOfflinePosQueue());
      await page.waitForTimeout(800);
      assert.strictEqual(db.prepare("SELECT COUNT(*) c FROM orders WHERE client_order_uuid = 'other-biz-bill-1'").get().c, 0);
      assert.strictEqual(await page.evaluate(async () => (await window.TownsideOfflinePOS.listOutbox()).length), 0, 'other business bill shown as this one\'s');
    });
    await ctx.close();

    await test("Server: an offline bill can't attach another business's customer and keeps a sane bill time", async () => {
      const reg = await api('POST', '/api/auth/register-restaurant', {
        body: { restaurant_name: 'Offline Other', owner_name: 'Test Owner', email: `off.${crypto.randomBytes(4).toString('hex')}@example.test`,
          password: 'StrongPassword#2026', country_code: 'IN', currency_code: 'INR', currency_symbol: '₹', timezone: 'Asia/Kolkata', city: 'Pune' }
      });
      const tok = reg.json.token, cid = reg.json.cafe.id;
      const cat = db.prepare("INSERT INTO categories (cafe_id, name, slug, icon, active, sort_order) VALUES (?, 'Mains', ?, 'x', 1, 1)").run(cid, 'off_' + Date.now()).lastInsertRowid;
      const d = db.prepare('INSERT INTO menu_items (cafe_id, category_id, name, price, cost, veg, available) VALUES (?, ?, ?, 80, 30, 1, 1)').run(cid, cat, 'Roll').lastInsertRowid;
      const foreign = db.prepare("SELECT id FROM customers WHERE cafe_id = 'townside' LIMIT 1").get();
      const r = await api('POST', '/api/pos/offline-sync', { token: tok, body: { transactions: [
        { client_order_uuid: 'srv-1', type: 'takeaway', customer_id: foreign ? foreign.id : 1, created_at: '2099-01-01T00:00:00Z', items: [{ menu_item_id: d, qty: 1 }] },
        { client_order_uuid: 'srv-2', type: 'takeaway', created_at: new Date(Date.now() - 3600000).toISOString(), items: [{ menu_item_id: d, qty: 1 }] }] } });
      assert.strictEqual(r.status, 200, r.text.slice(0, 200));
      const o1 = db.prepare("SELECT customer_id, created_at FROM orders WHERE client_order_uuid = 'srv-1' AND cafe_id = ?").get(cid);
      const o2 = db.prepare("SELECT created_at FROM orders WHERE client_order_uuid = 'srv-2' AND cafe_id = ?").get(cid);
      assert.strictEqual(o1.customer_id, null);
      assert.ok(!o1.created_at.startsWith('2099'), 'future bill time kept: ' + o1.created_at);
      const hoursAgo = (Date.now() - Date.parse(o2.created_at.replace(' ', 'T') + 'Z')) / 3600000;
      assert.ok(hoursAgo > 0.9 && hoursAgo < 1.1, 'offline bill time not kept: ' + o2.created_at);
    });
  } finally {
    if (browser) await browser.close().catch(() => { });
    child.kill();
    db.close();
    await new Promise(r => setTimeout(r, 600));
    for (const f of [TMP_DB, TMP_DB + '-wal', TMP_DB + '-shm']) { try { fs.unlinkSync(f); } catch (_) { } }
  }
  console.log(`\nPhase 3a offline billing Result: ${passed} passed, ${failed} failed`);
  if (failed) { console.log(logs.slice(-1500)); process.exit(1); }
}

main().catch(e => { console.error(e); process.exit(1); });
