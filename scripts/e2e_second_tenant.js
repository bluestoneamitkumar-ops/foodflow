'use strict';

/**
 * FoodFlow — browser end-to-end walkthrough of a SECOND business next to Townside Cafe.
 * Registers "Cafe Beta" through the public registration API, sets it up, and checks in a real
 * browser that its menu, QR ordering, POS and kitchen are fully separate from Townside.
 *
 *   node scripts/e2e_second_tenant.js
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
const PORT = 5092;
const BASE = `http://127.0.0.1:${PORT}`;
const TMP_DB = path.join(os.tmpdir(), `foodflow_e2e2_${Date.now()}.db`);
const OUT = path.join(ROOT, 'test-results', 'e2e');
const BETA_PHONE = '9000000002';
const BETA_PIN = 'Beta#Walk-2026';

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`✅ PASS: ${name}`); }
  catch (err) { failed++; console.error(`❌ FAIL: ${name}\n   -> ${err.message}`); }
}
function api(method, p, { token, body } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(BASE + p);
    const headers = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    let payload = null;
    if (body) { payload = JSON.stringify(body); headers['Content-Type'] = 'application/json'; headers['Content-Length'] = Buffer.byteLength(payload); }
    const r = http.request({ hostname: u.hostname, port: u.port, path: u.pathname + u.search, method, headers }, (res) => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => { const text = Buffer.concat(chunks).toString('utf8'); let json = null; try { json = JSON.parse(text); } catch (_) { } resolve({ status: res.statusCode, json, text }); });
    });
    r.on('error', reject);
    if (payload) r.write(payload);
    r.end();
  });
}
const listOf = (j, ...k) => Array.isArray(j) ? j : (k.map(x => j && j[x]).find(Array.isArray) || []);

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const src = new Database(testDbSource(), { readonly: true });
  await src.backup(TMP_DB);
  src.close();

  const child = spawn(process.execPath, [path.join(ROOT, 'backend', 'server.js')], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), CAFE_DB_NAME: TMP_DB, CAFE_DB_JOURNAL: 'MEMORY', WHATSAPP_DISABLE_AUTO_INIT: '1', TRUST_PROXY: '0' },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let logs = '';
  child.stdout.on('data', d => { logs += d; });
  child.stderr.on('data', d => { logs += d; });
  const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
  const pageErrors = [];
  try {
    for (let i = 0; i < 80; i++) { try { if ((await api('GET', '/api/public/cafe-info')).status === 200) break; } catch (_) { } await new Promise(r => setTimeout(r, 250)); }

    let betaId = null;
    await test('A new business registers through the public sign-up API', async () => {
      const r = await api('POST', '/api/auth/register-restaurant', { body: { restaurant_name: 'Cafe Beta', name: 'Cafe Beta', owner_name: 'Beta Owner', email: 'owner@cafebeta.test', password: 'Beta#Owner-2026', phone: BETA_PHONE, city: 'Ludhiana', business_type: 'cafe' } });
      assert([200, 201].includes(r.status), `register -> ${r.status}: ${r.text.slice(0, 300)}`);
      const db = new Database(TMP_DB);
      const row = db.prepare("SELECT id, upi_id, status FROM cafes WHERE phone LIKE ?").get('%' + BETA_PHONE);
      assert(row, 'cafe row not created');
      betaId = row.id;
      assert(!row.upi_id, `new business inherited a UPI ID: ${row.upi_id}`);
      // Owner activates the business (verification email would do this) and sets a passcode
      db.prepare("UPDATE cafes SET status = 'active', manager_passcode_hash = ? WHERE id = ?").run(require(path.join(ROOT, 'backend', 'security.js')).hashSecret(BETA_PIN), betaId);
      db.close();
    });

    let betaToken = null;
    await test('Cafe Beta owner signs in to the Web POS in the browser', async () => {
      const ctx = await browser.newContext({ viewport: { width: 1366, height: 850 } });
      const page = await ctx.newPage();
      page.on('pageerror', e => pageErrors.push(`admin :: ${e.message}`));
      await page.goto(`${BASE}/admin/`, { waitUntil: 'networkidle' });
      await page.click('#admin-tab-pin');
      await page.fill('#admin-input-phone-pin', BETA_PHONE);
      await page.fill('#admin-input-passcode', BETA_PIN);
      await page.click('#btn-admin-verify-pin');
      await page.waitForFunction(() => !!localStorage.getItem('townside_token'), null, { timeout: 15000 });
      await page.waitForTimeout(3000);
      betaToken = await page.evaluate(() => localStorage.getItem('townside_token'));
      const user = await page.evaluate(() => JSON.parse(localStorage.getItem('townside_user') || '{}'));
      assert.strictEqual(user.cafe_id, betaId);
      const text = await page.locator('body').innerText();
      assert(!/Bhanguri|7696639192|okhdfcbank/i.test(text), 'Cafe Beta dashboard shows Townside address/phone/UPI');
      await page.screenshot({ path: path.join(OUT, 'beta_dashboard.png') });
      await ctx.close();
    });

    let betaItem = null;
    await test('Cafe Beta builds its own menu (category + dish) with no Townside items mixed in', async () => {
      const c = await api('POST', '/api/categories', { token: betaToken, body: { name: 'Pizza', slug: 'pizza' } });
      assert([200, 201].includes(c.status), `category -> ${c.status}: ${c.text.slice(0, 200)}`);
      const catId = c.json.id;
      const m = await api('POST', '/api/menu', { token: betaToken, body: { category_id: catId, name: 'Beta Margherita', price: 249, cost: 90, veg: true } });
      assert([200, 201].includes(m.status), `menu -> ${m.status}: ${m.text.slice(0, 200)}`);
      betaItem = m.json.id;
      const menu = listOf((await api('GET', '/api/menu', { token: betaToken })).json, 'items', 'menu', 'data');
      assert.strictEqual(menu.length, 1, `Cafe Beta menu should have 1 item, has ${menu.length}`);
      const town = listOf((await api('GET', '/api/menu')).json, 'items', 'menu', 'data');
      assert(!town.some(i => i.name === 'Beta Margherita'), 'Beta dish visible on Townside menu');
    });

    await test('Cafe Beta public QR menu shows only its own dish (desktop and phone)', async () => {
      for (const vp of [{ width: 1366, height: 850 }, { width: 390, height: 844 }]) {
        const ctx = await browser.newContext({ viewport: vp });
        const p = await ctx.newPage();
        p.on('pageerror', e => pageErrors.push(`menu :: ${e.message}`));
        await p.goto(`${BASE}/Menu/?cafe=${betaId}`, { waitUntil: 'networkidle' });
        const skip = p.getByText('Skip', { exact: true });
        if (await skip.isVisible().catch(() => false)) await skip.click();
        await p.waitForTimeout(1500);
        await p.screenshot({ path: path.join(OUT, `beta_menu_${vp.width}.png`), fullPage: false });
        const body = await p.locator('body').innerText();
        assert(body.includes('Beta Margherita'), 'Beta dish not shown on its QR menu');
        const hit = body.replace(/Beta Margherita/g, '').match(/.{0,50}(Kulhad|Margherita Pizza|Townside).{0,50}/i);
        assert(!hit, `Townside content shown on Cafe Beta QR menu (${vp.width}px): ${hit && hit[0]}`);
        await ctx.close();
      }
    });

    await test('Guest order on Cafe Beta goes to Cafe Beta kitchen only', async () => {
      const r = await api('POST', `/api/orders?cafe=${betaId}`, { body: { type: 'dine-in', customer_name: 'Beta Guest', items: [{ menu_item_id: betaItem, qty: 2 }] } });
      assert([200, 201].includes(r.status), `order -> ${r.status}: ${r.text.slice(0, 200)}`);
      const db = new Database(TMP_DB, { readonly: true });
      const o = db.prepare("SELECT cafe_id, subtotal FROM orders WHERE customer_name = 'Beta Guest'").get();
      const t = db.prepare("SELECT cafe_id FROM kitchen_tickets WHERE order_id = (SELECT id FROM orders WHERE customer_name = 'Beta Guest')").get();
      db.close();
      assert.strictEqual(o.cafe_id, betaId);
      assert.strictEqual(Number(o.subtotal), 498);
      assert.strictEqual(t.cafe_id, betaId);
      const k = await api('GET', '/api/kitchen', { token: betaToken });
      assert(k.text.includes('Beta Guest') || k.text.includes('Beta Margherita'), 'Order missing from Cafe Beta KDS');
    });

    await test('Townside data is unchanged and never shown to Cafe Beta', async () => {
      for (const p of ['/api/orders', '/api/customers', '/api/inventory', '/api/recipes', '/api/expenses', '/api/kitchen']) {
        const r = await api('GET', p, { token: betaToken });
        assert.strictEqual(r.status, 200, `${p} -> ${r.status}`);
        assert(!/"cafe_id":"townside"|Bhanguri|7696639192/.test(r.text), `${p} leaks Townside data`);
      }
    });

    await test('No uncaught browser errors during the walkthrough', async () => {
      assert.strictEqual(pageErrors.length, 0, pageErrors.slice(0, 6).join('\n'));
    });
  } finally {
    await browser.close();
    child.kill();
    await new Promise(r => setTimeout(r, 800));
    try { fs.unlinkSync(TMP_DB); } catch (_) { }
  }
  if (failed) fs.writeFileSync(path.join(OUT, 'server_tenant2.log'), logs);
  console.log(`\nSecond-business E2E Result: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
main().catch(e => { console.error(e); process.exit(1); });
