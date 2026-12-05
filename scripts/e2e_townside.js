'use strict';

/**
 * FoodFlow — browser end-to-end checks of the existing Townside Cafe workflows (Playwright).
 *
 * Runs the real server against a temporary COPY of backend/cafe.db. Checks:
 *  - customer QR menu loads with the real Townside menu (desktop + mobile)
 *  - guest QR order is priced by the server and reaches the kitchen
 *  - owner signs in to the Web POS with phone + passcode in the browser
 *  - authenticated owner sees existing Townside data (menu, inventory, recipes, orders, customers)
 *  - staff POS order + payment, and the Super Admin sign-in page
 *  - no uncaught JavaScript errors on the main pages
 *
 *   node scripts/e2e_townside.js            (screenshots go to test-results/e2e/)
 */

const assert = require('assert');
const { testDbSource } = require('./lib/testDb');
const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const { spawn } = require('child_process');
const Database = require('better-sqlite3');
const { chromium } = require('playwright');

const ROOT = path.resolve(__dirname, '..');
const PORT = 5096;
const BASE = `http://127.0.0.1:${PORT}`;
const TMP_DB = path.join(os.tmpdir(), `foodflow_e2e_${Date.now()}.db`);
const OUT = path.join(ROOT, 'test-results', 'e2e');
const OWNER_PHONE = '7696639192';
const TEST_PIN = 'E2e-Town-4821';

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`✅ PASS: ${name}`); }
  catch (err) { failed++; console.error(`❌ FAIL: ${name}\n   -> ${err.message}`); }
}

function api(method, urlPath, { token, body } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(BASE + urlPath);
    const headers = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    let payload = null;
    if (body) { payload = JSON.stringify(body); headers['Content-Type'] = 'application/json'; headers['Content-Length'] = Buffer.byteLength(payload); }
    const r = http.request({ hostname: u.hostname, port: u.port, path: u.pathname + u.search, method, headers }, (res) => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null; try { json = JSON.parse(text); } catch (_) { }
        resolve({ status: res.statusCode, json, text });
      });
    });
    r.on('error', reject);
    if (payload) r.write(payload);
    r.end();
  });
}
const listOf = (j, ...keys) => {
  if (Array.isArray(j)) return j;
  for (const k of keys) if (j && Array.isArray(j[k])) return j[k];
  return [];
};

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const src = new Database(testDbSource(), { readonly: true });
  const baseline = {
    menu: src.prepare("SELECT COUNT(*) n FROM menu_items WHERE cafe_id = 'townside' OR cafe_id IS NULL").get().n,
    inventory: src.prepare('SELECT COUNT(*) n FROM inventory_items').get().n,
    recipes: src.prepare('SELECT COUNT(*) n FROM recipes').get().n,
    orders: src.prepare('SELECT COUNT(*) n FROM orders').get().n,
    categories: src.prepare('SELECT COUNT(*) n FROM categories').get().n
  };
  await src.backup(TMP_DB);
  src.close();
  { const pre = new Database(TMP_DB); pre.prepare("UPDATE cafes SET manager_passcode = ? WHERE id = 'townside'").run(TEST_PIN); pre.close(); }

  const child = spawn(process.execPath, [path.join(ROOT, 'backend', 'server.js')], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), CAFE_DB_NAME: TMP_DB, CAFE_DB_JOURNAL: 'MEMORY', WHATSAPP_DISABLE_AUTO_INIT: '1', TRUST_PROXY: '0' },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let logs = '';
  child.stdout.on('data', d => { logs += d; });
  child.stderr.on('data', d => { logs += d; });

  const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
  try {
    for (let i = 0; i < 80; i++) {
      try { if ((await api('GET', '/api/public/cafe-info')).status === 200) break; } catch (_) { }
      await new Promise(r => setTimeout(r, 250));
    }

    const pageErrors = [];
    const ctx = await browser.newContext({ viewport: { width: 1366, height: 850 } });
    const page = await ctx.newPage();
    page.on('pageerror', e => pageErrors.push(`${page.url()} :: ${e.message}`));

    await test('Customer QR menu shows the real Townside menu (desktop)', async () => {
      await page.goto(`${BASE}/Menu/`, { waitUntil: 'networkidle' });
      const skip = page.getByText('Skip', { exact: true });
      // the QR menu no longer shows an intro card; skip it only if one is really open
      if (await page.locator('#onb.show').count()) await skip.click();
      await page.waitForTimeout(1500);
      const pub = await api('GET', '/api/menu');
      const items = listOf(pub.json, 'items', 'menu', 'data');
      assert(items.length > 0, `Public menu API returned no items (status ${pub.status})`);
      const sample = items.find(i => i.name && i.name.length > 3);
      const bodyText = await page.locator('body').innerText();
      assert(bodyText.includes(sample.name) || bodyText.toLowerCase().includes(String(sample.name).toLowerCase()), `Menu page does not show "${sample.name}"`);
      await page.screenshot({ path: path.join(OUT, 'menu_desktop.png') });
    });

    await test('Customer QR menu works on a phone-sized screen', async () => {
      const m = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
      const mp = await m.newPage();
      mp.on('pageerror', e => pageErrors.push(`mobile ${mp.url()} :: ${e.message}`));
      await mp.goto(`${BASE}/Menu/`, { waitUntil: 'networkidle' });
      const skip = mp.getByText('Skip', { exact: true });
      if (await mp.locator('#onb.show').count()) await skip.click();
      await mp.waitForTimeout(1200);
      const overflow = await mp.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      assert(overflow <= 2, `Horizontal overflow of ${overflow}px on mobile`);
      await mp.screenshot({ path: path.join(OUT, 'menu_mobile.png') });
      await m.close();
    });

    let guestOrderId = null;
    await test('Guest QR order is priced by the server (client price ignored) and creates a kitchen ticket', async () => {
      const pub = await api('GET', '/api/menu');
      const item = listOf(pub.json, 'items', 'menu', 'data').find(i => Number(i.price) > 0 && (i.available === undefined || i.available));
      const r = await api('POST', '/api/orders', { body: { type: 'dine-in', customer_name: 'E2E Guest', items: [{ menu_item_id: item.id, name: item.name, qty: 2, price: 1, unit_price: 1 }], total: 2 } });
      assert([200, 201].includes(r.status), `Order failed ${r.status}: ${r.text.slice(0, 200)}`);
      const order = r.json.order || r.json;
      guestOrderId = order.id || r.json.id || r.json.order_id;
      const db = new Database(TMP_DB, { readonly: true });
      const row = db.prepare('SELECT subtotal, total FROM orders WHERE id = ?').get(guestOrderId);
      const ticket = db.prepare('SELECT id FROM kitchen_tickets WHERE order_id = ?').get(guestOrderId);
      db.close();
      assert(row, 'Order not stored');
      assert(Math.abs(Number(row.subtotal) - Number(item.price) * 2) < 0.01, `Subtotal ${row.subtotal} should be ${Number(item.price) * 2}`);
      assert(ticket, 'Kitchen ticket not created');
    });

    let ownerToken = null;
    await test('Owner signs in to the Web POS in the browser with phone + passcode', async () => {
      await page.goto(`${BASE}/admin/`, { waitUntil: 'networkidle' });
      await page.click('#admin-tab-pin');
      await page.fill('#admin-input-phone-pin', OWNER_PHONE);
      await page.fill('#admin-input-passcode', TEST_PIN);
      await page.click('#btn-admin-verify-pin');
      await page.waitForFunction(() => !!localStorage.getItem('townside_token'), null, { timeout: 15000 });
      await page.waitForTimeout(2500);
      ownerToken = await page.evaluate(() => localStorage.getItem('townside_token'));
      const user = await page.evaluate(() => JSON.parse(localStorage.getItem('townside_user') || '{}'));
      assert.strictEqual(user.role, 'owner');
      assert.strictEqual(user.is_super_admin, false);
      await page.screenshot({ path: path.join(OUT, 'admin_after_login.png') });
    });

    await test('Owner sees all existing Townside data through the API', async () => {
      const checks = [
        ['/api/menu', baseline.menu, 'menu items', ['items', 'menu', 'data']],
        ['/api/inventory', baseline.inventory, 'inventory items', ['items', 'inventory', 'data']],
        ['/api/recipes', baseline.recipes, 'recipes', ['recipes', 'items', 'data']],
        ['/api/categories', baseline.categories, 'categories', ['categories', 'items', 'data']]
      ];
      for (const [p, expected, label, keys] of checks) {
        const r = await api('GET', p, { token: ownerToken });
        assert.strictEqual(r.status, 200, `${p} -> ${r.status}`);
        const n = listOf(r.json, ...keys).length;
        assert(n >= expected, `${label}: API shows ${n}, database has ${expected}`);
      }
      const o = await api('GET', '/api/orders?limit=500', { token: ownerToken });
      assert.strictEqual(o.status, 200, `/api/orders -> ${o.status}`);
      const orders = listOf(o.json, 'orders', 'data', 'items');
      assert(orders.length >= baseline.orders + 1, `orders: ${orders.length} < ${baseline.orders + 1}`);
      assert(orders.some(x => Number(x.id) === Number(guestOrderId)), 'Guest QR order not visible to owner');
    });

    await test('Owner POS order with cash payment and kitchen status update', async () => {
      const menu = listOf((await api('GET', '/api/menu', { token: ownerToken })).json, 'items', 'menu', 'data');
      const item = menu.find(i => Number(i.price) > 0);
      const r = await api('POST', '/api/orders', { token: ownerToken, body: { type: 'takeaway', customer_name: 'Walk-in', items: [{ menu_item_id: item.id, name: item.name, qty: 1 }], payment_method: 'cash', amount_paid: Number(item.price) * 1.5 } });
      assert([200, 201].includes(r.status), `POS order failed ${r.status}: ${r.text.slice(0, 200)}`);
      const id = (r.json.order && r.json.order.id) || r.json.id || r.json.order_id;
      const up = await api('PUT', `/api/orders/${id}`, { token: ownerToken, body: { status: 'preparing' } });
      assert([200, 201].includes(up.status), `Status update failed ${up.status}: ${up.text.slice(0, 200)}`);
    });

    await test('Kitchen and dashboard endpoints respond for the owner', async () => {
      for (const p of ['/api/dashboard/stats', '/api/kitchen', '/api/settings', '/api/expenses', '/api/customers']) {
        const r = await api('GET', p, { token: ownerToken });
        assert.strictEqual(r.status, 200, `${p} -> ${r.status} ${r.text.slice(0, 120)}`);
      }
    });

    await test('Super Admin sign-in page loads and rejects bad credentials', async () => {
      const p2 = await ctx.newPage();
      await p2.goto(`${BASE}/admin/platform-login.html`, { waitUntil: 'networkidle' });
      await p2.fill('#pa-email', 'nobody@example.com');
      await p2.fill('#pa-password', 'Wrong-Password-1!');
      await p2.click('#pa-login-btn');
      await p2.waitForFunction(() => document.getElementById('pa-error').textContent.length > 0, null, { timeout: 10000 });
      await p2.screenshot({ path: path.join(OUT, 'platform_login.png') });
      await p2.close();
    });

    await test('Welcome page and mobile app shell load without JavaScript errors', async () => {
      for (const u of ['/', '/app/']) {
        await page.goto(`${BASE}${u}`, { waitUntil: 'networkidle' });
        await page.waitForTimeout(1000);
      }
      await page.screenshot({ path: path.join(OUT, 'app_shell.png') });
      assert.strictEqual(pageErrors.length, 0, `Uncaught page errors:\n${pageErrors.slice(0, 8).join('\n')}`);
    });

    await ctx.close();
  } finally {
    await browser.close();
    child.kill();
    await new Promise(r => setTimeout(r, 800));
    try { fs.unlinkSync(TMP_DB); } catch (_) { }
  }
  if (failed) fs.writeFileSync(path.join(OUT, 'server.log'), logs);
  console.log(`\nTownside E2E Result: ${passed} passed, ${failed} failed (screenshots in test-results/e2e)`);
  process.exit(failed ? 1 : 0);
}

main().catch(e => { console.error(e); process.exit(1); });
