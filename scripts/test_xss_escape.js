'use strict';

/**
 * FoodFlow — stored XSS guard (Phase 2a, BUG-01).   node scripts/test_xss_escape.js
 *
 * Customers who are not signed in (QR menu, reservations, feedback, social claims, customer sign-up)
 * must never be able to run code in the staff POS.
 *
 * 1. Public forms: text sent by an anonymous visitor is stored without HTML tags
 *    (passwords and PINs are left exactly as typed).
 * 2. Old data: rows that already contain HTML (written before this fix) are shown as plain text
 *    on every POS tab, in the order detail, the kitchen ticket and the feedback/claims lists.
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
const PORT = 5099;
const BASE = `http://127.0.0.1:${PORT}`;
const TMP_DB = path.join(os.tmpdir(), `foodflow_xss_${Date.now()}.db`);
const TOWN_PIN = 'Town#Xss-Guard-1';

const SECTIONS = ['dashboard', 'pos', 'orders', 'tables', 'kds', 'menu', 'attributes', 'offers', 'recipes', 'inventory',
  'suppliers', 'customers', 'marketing', 'staff', 'attendance', 'expenses', 'cash-reconciliation', 'financials',
  'food-costing', 'profitability', 'reports', 'audit', 'backup', 'settings', 'visual-customizer', 'whatsapp-gateway'];

// Each payload records where it fired, so a failure names the field.
const P = (tag) => `<img src=x onerror="window.__xss=(window.__xss||[]).concat('${tag}')">`;
const S = (tag) => `<svg onload="window.__xss=(window.__xss||[]).concat('${tag}')"></svg>`;
// Breaks out of a quoted argument in an inline handler (no angle brackets, so it survives the input filter).
const Q = (tag) => `x');window.__xss=(window.__xss||[]).concat('${tag}');//`;

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`✅ PASS: ${name}`); }
  catch (e) { failed++; console.error(`❌ FAIL: ${name}\n   -> ${e.message}`); }
}
function api(method, p, body) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;
    const headers = payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {};
    const r = http.request({ hostname: '127.0.0.1', port: PORT, path: p, method, headers }, (res) => {
      const ch = []; res.on('data', c => ch.push(c));
      res.on('end', () => { const text = Buffer.concat(ch).toString(); let json = null; try { json = JSON.parse(text); } catch (_) { } resolve({ status: res.statusCode, text, json }); });
    });
    r.on('error', reject); if (payload) r.write(payload); r.end();
  });
}
const hasTag = (v) => /[<>]/.test(String(v == null ? '' : v));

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
    const dish = db.prepare("SELECT id FROM menu_items WHERE cafe_id = 'townside' AND available = 1 ORDER BY id LIMIT 1").get();
    assert.ok(dish, 'fixture has an available Townside dish');

    await test('Public forms store visitor text without HTML tags (QR order, reservation, feedback, claim, customer sign-up)', async () => {
      const o = await api('POST', '/api/orders', {
        type: 'takeaway', customer_name: P('api-name'), customer_phone: '9000000101', notes: S('api-notes'),
        items: [{ menu_item_id: dish.id, qty: 1, notes: P('api-item-notes'), customizations: [{ name: P('api-addon'), price_adjustment: 0 }] }]
      });
      assert.strictEqual(o.status, 200, o.text.slice(0, 200));
      const ord = db.prepare('SELECT customer_name, notes FROM orders WHERE id = ?').get(o.json.id);
      const items = db.prepare('SELECT id, notes FROM order_items WHERE order_id = ?').all(o.json.id);
      const custs = db.prepare(`SELECT name FROM order_item_customizations WHERE order_item_id IN (${items.map(() => '?').join(',')})`).all(...items.map(i => i.id));
      const ticket = db.prepare('SELECT items FROM kitchen_tickets WHERE order_id = ?').get(o.json.id);
      for (const [k, v] of Object.entries({ name: ord.customer_name, notes: ord.notes, item: items[0].notes, addon: custs[0] && custs[0].name, ticket: ticket.items })) {
        assert.ok(!hasTag(v), `order ${k} still holds a tag: ${v}`);
      }
      assert.ok(String(ord.customer_name).includes('img'), 'the visible text is kept (only < and > are removed)');

      const r = await api('POST', '/api/reservations', { name: P('api-resv'), phone: '9000000102', guests: 2, reservation_date: '2030-01-01', reservation_time: '19:00', notes: S('api-resv-notes') });
      assert.strictEqual(r.status, 200, r.text.slice(0, 200));
      const resv = db.prepare('SELECT name, notes FROM reservations WHERE id = ?').get(r.json.reservation.id);
      assert.ok(!hasTag(resv.name) && !hasTag(resv.notes), JSON.stringify(resv));

      const f = await api('POST', '/api/feedback', { customer_name: P('api-fb'), customer_phone: '9000000103', rating_food: 5, rating_service: 5, rating_ambience: 5, comments: S('api-fb-comments') });
      assert.ok(f.status < 300, f.text.slice(0, 200));
      const fb = db.prepare("SELECT customer_name, comments FROM customer_feedback WHERE customer_phone = '9000000103'").get();
      assert.ok(fb && !hasTag(fb.customer_name) && !hasTag(fb.comments), JSON.stringify(fb));

      const c = await api('POST', '/api/marketing/claims', { customer_phone: '9000000104', customer_name: P('api-claim'), platform: 'instagram', social_handle: S('api-handle'), proof_note: P('api-proof') });
      assert.ok(c.status < 300, c.text.slice(0, 200));
      const cl = db.prepare("SELECT customer_name, social_handle, proof_note FROM social_reward_claims WHERE customer_phone = '9000000104'").get();
      assert.ok(cl && !hasTag(cl.customer_name) && !hasTag(cl.social_handle) && !hasTag(cl.proof_note), JSON.stringify(cl));

      const reg = await api('POST', '/api/customer/register', { name: P('api-cust'), phone: '9000000105', pin: '4321', address: S('api-addr') });
      assert.ok(reg.status < 300, reg.text.slice(0, 200));
      const cu = db.prepare("SELECT name, address FROM customers WHERE phone = '9000000105' AND cafe_id = 'townside'").get();
      assert.ok(cu && !hasTag(cu.name) && !hasTag(cu.address), JSON.stringify(cu));
    });

    await test('Passwords are not altered: a new owner whose password contains < and > can sign in', async () => {
      const email = `xss.${Date.now()}@example.test`;
      const password = 'Strong<Pass>#2026';
      const reg = await api('POST', '/api/auth/register-restaurant', {
        restaurant_name: P('api-restaurant'), owner_name: 'Test Owner', email, password,
        country_code: 'IN', currency_code: 'INR', currency_symbol: '₹', timezone: 'Asia/Kolkata', city: 'Pune'
      });
      assert.strictEqual(reg.status, 201, reg.text.slice(0, 300));
      assert.ok(!hasTag(reg.json.cafe.name), 'business name stored without tags: ' + reg.json.cafe.name);
      const login = await api('POST', '/api/auth/login', { email, password });
      assert.strictEqual(login.status, 200, 'login with the exact password: ' + login.text.slice(0, 200));
    });

    // Old data written before this fix: put HTML straight into the database.
    const oldOrderId = (() => {
      const num = 'XSS' + Date.now();
      const id = db.prepare(`INSERT INTO orders (cafe_id, order_number, type, customer_name, customer_phone, subtotal, tax, discount, total, payment_status, amount_paid, amount_due, status, kitchen_status, notes, created_at, updated_at)
        VALUES ('townside', ?, 'takeaway', ?, ?, 100, 0, 0, 100, 'unpaid', 0, 100, 'active', 'pending', ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`)
        .run(num, P('old-order-name'), P('old-order-phone'), P('old-order-notes')).lastInsertRowid;
      const itemId = db.prepare(`INSERT INTO order_items (cafe_id, order_id, menu_item_id, name, qty, unit_price, line_total, kitchen_status, notes)
        VALUES ('townside', ?, ?, ?, 1, 100, 100, 'pending', ?)`).run(id, dish.id, P('old-item-name'), P('old-item-notes')).lastInsertRowid;
      db.prepare(`INSERT INTO order_item_customizations (cafe_id, order_item_id, customization_type, name, price_adjustment) VALUES ('townside', ?, 'addon', ?, 0)`).run(itemId, P('old-addon'));
      db.prepare(`INSERT INTO kitchen_tickets (cafe_id, order_id, ticket_number, items, priority, estimated_ready_at, status) VALUES ('townside', ?, ?, ?, 'normal', ?, 'pending')`)
        .run(id, '#' + num, JSON.stringify([{ name: P('old-ticket-item'), qty: 1, notes: P('old-ticket-notes'), sub_items: [], customizations: [{ name: P('old-ticket-addon') }] }]), new Date(Date.now() + 600000).toISOString());
      db.prepare(`INSERT INTO reservations (cafe_id, name, phone, guests, reservation_date, reservation_time, notes, status) VALUES ('townside', ?, '9000000201', 2, date('now'), '20:00', ?, 'pending')`).run(P('old-resv-name'), P('old-resv-notes'));
      db.prepare(`INSERT INTO customer_feedback (cafe_id, customer_name, customer_phone, rating_food, rating_service, rating_ambience, comments) VALUES ('townside', ?, '9000000202', 5, 5, 5, ?)`).run(P('old-fb-name'), P('old-fb-comments'));
      db.prepare(`INSERT INTO social_reward_claims (cafe_id, customer_name, customer_phone, platform, social_handle, proof_note, reward_awarded, coupon_code, status) VALUES ('townside', ?, '9000000203', 'instagram', ?, ?, 'Treat', 'INST-1111', 'pending')`).run(P('old-claim-name'), P('old-claim-handle'), P('old-claim-proof'));
      db.prepare(`INSERT INTO customers (cafe_id, name, phone, address, notes) VALUES ('townside', ?, '9000000204', ?, ?)`).run(P('old-cust-name'), P('old-cust-addr'), P('old-cust-notes'));
      db.prepare(`INSERT INTO customers (cafe_id, name, phone) VALUES ('townside', ?, '9000000205')`).run(Q('quote-cust-name'));
      return id;
    })();

    browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});

    for (const vp of [{ n: 'desktop', viewport: { width: 1440, height: 900 } }, { n: 'phone', viewport: { width: 390, height: 844 } }]) {
      await test(`Old data with HTML is shown as plain text on every POS tab, order detail, KOT and lists (${vp.n})`, async () => {
        const ctx = await browser.newContext({ viewport: vp.viewport });
        const page = await ctx.newPage();
        await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, r => r.abort());
        await page.goto(`${BASE}/admin/`, { waitUntil: 'networkidle' });
        await page.click('#admin-tab-pin');
        await page.fill('#admin-input-phone-pin', '7696639192');
        await page.fill('#admin-input-passcode', TOWN_PIN);
        await page.click('#btn-admin-verify-pin');
        await page.waitForFunction(() => !!localStorage.getItem('townside_token'), null, { timeout: 15000 });
        await page.waitForTimeout(2500);
        const fired = new Set();
        const collect = async (where) => {
          const x = await page.evaluate(() => { const v = window.__xss || []; window.__xss = []; return v; });
          x.forEach(t => fired.add(`${t} @ ${where}`));
        };
        for (const s of SECTIONS) {
          await page.evaluate((sec) => window.switchSection(sec), s).catch(() => { });
          await page.waitForTimeout(1200);
          await collect(s);
        }
        await page.evaluate(() => window.switchSection('customers')).catch(() => { });
        await page.waitForTimeout(1200);
        await page.evaluate(() => { window.sendCustomerBirthdayWish = () => { }; });
        const handlers = await page.$$eval('#section-customers [onclick], .content-section.active [onclick]', els => els.map(e => e.getAttribute('onclick')).filter(h => /sendCustomerBirthdayWish/.test(h)));
        assert.ok(handlers.length >= 2, 'customer Wish buttons found: ' + handlers.length);
        for (const h of handlers) { await page.evaluate((code) => { try { new Function(code)(); } catch (_) { } }, h); }
        await collect('customer buttons');
        for (const fn of ['viewOrderDetails', 'viewOrderKOT']) {
          await page.evaluate(([f, id]) => typeof window[f] === 'function' && window[f](id), [fn, oldOrderId]).catch(() => { });
          await page.waitForTimeout(1200);
          await collect(fn);
          await page.keyboard.press('Escape').catch(() => { });
        }
        await page.evaluate(() => typeof window.loadFeedbackList === 'function' && window.loadFeedbackList()).catch(() => { });
        await page.waitForTimeout(800);
        await collect('feedback list');
        await ctx.close();
        assert.strictEqual(fired.size, 0, 'script ran from stored text: ' + [...fired].join(', '));
      });
    }
  } finally {
    if (browser) await browser.close();
    child.kill();
    db.close();
    await new Promise(r => setTimeout(r, 600));
    for (const f of [TMP_DB, TMP_DB + '-wal', TMP_DB + '-shm']) { try { fs.unlinkSync(f); } catch (_) { } }
  }
  console.log(`\nXSS guard Result: ${passed} passed, ${failed} failed`);
  if (failed) { console.log(logs.slice(-1500)); process.exit(1); }
}

main().catch(e => { console.error(e); process.exit(1); });
