'use strict';

/**
 * FoodFlow — money rules (Phase 2b: BUG-02 … BUG-07).   node scripts/test_phase2_money.js
 *
 * - Payments: amount must be a positive number; no payments on voided/refunded bills; the bill is never wiped
 * - Refunds: amount must be positive; all refunds together never exceed what was paid;
 *   a partial refund keeps the bill "paid", a full refund marks it "refunded"
 * - Promo codes: the old built-in codes (TEGA10, TOWNSIDE10, WELCOME15) work only for Townside, which advertises them;
 *   any other business gets only codes from its own offers
 * - A combo with a code is never read as a % coupon; a "discount" offer gives exactly its discount_pct
 * - QR customers cannot invent add-ons or prices; known dish add-ons are charged from the menu
 * - Sold-out dishes cannot be ordered from the QR menu (staff POS can still ring them up)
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

const ROOT = path.resolve(__dirname, '..');
const PORT = 5101;
const TMP_DB = path.join(os.tmpdir(), `foodflow_money_${Date.now()}.db`);
const TOWN_PIN = 'Town#Money-Rules-1';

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

  try {
    for (let i = 0; i < 120; i++) {
      try { if ((await api('GET', '/api/public/cafe-info')).status === 200) break; } catch (_) { }
      await new Promise(r => setTimeout(r, 250));
    }
    const reg = await api('POST', '/api/auth/register-restaurant', {
      body: { restaurant_name: 'Money Rules Bakes', owner_name: 'Test Owner', email: `money.${crypto.randomBytes(4).toString('hex')}@example.test`,
        password: 'StrongPassword#2026', country_code: 'IN', currency_code: 'INR', currency_symbol: '₹', timezone: 'Asia/Kolkata', city: 'Pune' }
    });
    assert.strictEqual(reg.status, 201, reg.text.slice(0, 300));
    const tok = reg.json.token; const cid = reg.json.cafe.id;
    const q = `?cafe=${encodeURIComponent(cid)}`;

    const cat = db.prepare("INSERT INTO categories (cafe_id, name, slug, icon, active, sort_order) VALUES (?, 'Mains', ?, 'x', 1, 1)").run(cid, 'money_' + Date.now()).lastInsertRowid;
    const dish = db.prepare('INSERT INTO menu_items (cafe_id, category_id, name, price, cost, veg, available) VALUES (?, ?, ?, 100, 40, 1, 1)').run(cid, cat, 'Bun Maska').lastInsertRowid;
    const soldOut = db.prepare('INSERT INTO menu_items (cafe_id, category_id, name, price, cost, veg, available) VALUES (?, ?, ?, 100, 40, 1, 0)').run(cid, cat, 'Sold Out Cake').lastInsertRowid;

    const staffOrder = async (paid) => {
      const r = await api('POST', '/api/orders', { token: tok, body: { type: 'takeaway', items: [{ menu_item_id: dish, qty: 1 }], tax: 0, amount_paid: paid, payment_method: 'cash' } });
      assert.strictEqual(r.status, 200, r.text.slice(0, 200));
      return r.json;
    };
    const orderRow = (id) => db.prepare('SELECT status, payment_status, amount_paid, amount_due, total FROM orders WHERE id = ?').get(id);

    await test('Payments: negative, zero and non-numeric amounts are refused and the bill is unchanged', async () => {
      const o = await staffOrder(0);
      const before = orderRow(o.id);
      for (const amount of [-500, 0, 'abc', null, '']) {
        const r = await api('POST', '/api/payments', { token: tok, body: { order_id: o.id, amount, method: 'cash' } });
        assert.strictEqual(r.status, 400, `amount ${JSON.stringify(amount)} → ${r.status} ${r.text.slice(0, 120)}`);
      }
      assert.deepStrictEqual(orderRow(o.id), before);
      const ok = await api('POST', '/api/payments', { token: tok, body: { order_id: o.id, amount: '40.005', method: 'upi' } });
      assert.strictEqual(ok.status, 200, ok.text);
      const after = orderRow(o.id);
      assert.strictEqual(after.amount_paid, 40.01);
      assert.strictEqual(after.payment_status, 'partial');
      assert.strictEqual(after.amount_due, Math.round((o.total - 40.01) * 100) / 100);
    });

    await test('Payments: a voided bill cannot take money', async () => {
      const o = await staffOrder(0);
      assert.strictEqual((await api('POST', `/api/orders/${o.id}/cancel`, { token: tok, body: { reason: 'test' } })).status, 200);
      const r = await api('POST', '/api/payments', { token: tok, body: { order_id: o.id, amount: 10, method: 'cash' } });
      assert.strictEqual(r.status, 400, r.text);
      assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM payments WHERE order_id = ?').get(o.id).c, 0);
    });

    await test('Refunds: never negative, never more than paid in total; partial keeps "paid", full becomes "refunded"', async () => {
      const o = await staffOrder(100);
      assert.strictEqual(orderRow(o.id).payment_status, 'paid');
      for (const amount of [-50, 0, 'x']) {
        const r = await api('POST', '/api/refunds', { token: tok, body: { order_id: o.id, amount, reason: 't' } });
        assert.strictEqual(r.status, 400, `refund ${amount} → ${r.status}`);
      }
      assert.strictEqual((await api('POST', '/api/refunds', { token: tok, body: { order_id: o.id, amount: 60, reason: 'cold' } })).status, 200);
      assert.strictEqual(orderRow(o.id).payment_status, 'paid', 'partial refund keeps the bill paid');
      const over = await api('POST', '/api/refunds', { token: tok, body: { order_id: o.id, amount: 60, reason: 'again' } });
      assert.strictEqual(over.status, 400, '60 + 60 > 100 must be refused: ' + over.text);
      assert.strictEqual((await api('POST', '/api/refunds', { token: tok, body: { order_id: o.id, amount: 40, reason: 'rest' } })).status, 200);
      assert.strictEqual(orderRow(o.id).payment_status, 'refunded');
      const sum = db.prepare('SELECT SUM(amount) s FROM refunds WHERE order_id = ?').get(o.id).s;
      assert.strictEqual(sum, 100);
      const more = await api('POST', '/api/refunds', { token: tok, body: { order_id: o.id, amount: 1, reason: 'x' } });
      assert.strictEqual(more.status, 400);
    });

    await test("Promo codes: Townside's old built-in codes give nothing at another business", async () => {
      for (const code of ['TOWNSIDE10', 'TEGA10', 'WELCOME15']) {
        const r = await api('POST', `/api/orders${q}`, { body: { type: 'takeaway', items: [{ menu_item_id: dish, qty: 1 }], promo_code: code } });
        assert.strictEqual(r.status, 200, r.text.slice(0, 200));
        assert.strictEqual(r.json.discount, 0, `${code} gave ${r.json.discount}`);
      }
    });

    await test('Promo codes: Townside keeps the codes its menu advertises', async () => {
      const tDish = db.prepare("SELECT id, price FROM menu_items WHERE cafe_id = 'townside' AND available = 1 AND price > 0 ORDER BY id LIMIT 1").get();
      const r = await api('POST', '/api/orders', { body: { type: 'takeaway', items: [{ menu_item_id: tDish.id, qty: 1 }], promo_code: 'TEGA10' } });
      assert.strictEqual(r.status, 200, r.text.slice(0, 200));
      assert.strictEqual(r.json.discount, Math.round(tDish.price * 10) / 100);
    });

    await test("Promo codes: a business's own discount offer gives exactly its %, a cheap combo code gives no %", async () => {
      db.prepare(`INSERT INTO combo_offers (cafe_id, name, code, category, festival_tag, items_json, normal_price, offer_price, making_cost, customer_savings, customer_savings_pct, cafe_gross_profit, profit_margin_pct, offer_type, discount_pct, is_active) VALUES (?, ?, ?, ?, 'none', '[]', ?, ?, 0, 0, 0, 0, 0, ?, ?, 1)`).run(cid, 'Student 20', 'STUDENT20', 'offer', 0, 0, 'discount', 20);
      db.prepare(`INSERT INTO combo_offers (cafe_id, name, code, category, festival_tag, items_json, normal_price, offer_price, making_cost, customer_savings, customer_savings_pct, cafe_gross_profit, profit_margin_pct, offer_type, discount_pct, is_active) VALUES (?, ?, ?, ?, 'none', '[]', ?, ?, 0, 0, 0, 0, 0, ?, ?, 1)`).run(cid, 'Chai Combo', 'CHAICOMBO', 'combo', 70, 49, 'combo', 0);
      const a = await api('POST', `/api/orders${q}`, { body: { type: 'takeaway', items: [{ menu_item_id: dish, qty: 2 }], promo_code: 'student20' } });
      assert.strictEqual(a.json.discount, 40, 'STUDENT20 on ₹200: ' + a.text.slice(0, 200));
      const b = await api('POST', `/api/orders${q}`, { body: { type: 'takeaway', items: [{ menu_item_id: dish, qty: 2 }], promo_code: 'CHAICOMBO' } });
      assert.strictEqual(b.json.discount, 0, 'a ₹49 combo is not a 49% coupon: ' + b.text.slice(0, 200));
    });

    await test("QR add-ons: a paid add-on sent at ₹0 is charged the business's rate; free preferences stay free; owner prices win", async () => {
      const cheese = await api('POST', `/api/orders${q}`, { body: { type: 'takeaway', items: [{ menu_item_id: dish, qty: 2, customizations: [{ name: 'Extra Cheese', price_adjustment: 0 }, { name: 'Less Sugar', price_adjustment: 0 }] }] } });
      assert.strictEqual(cheese.status, 200, cheese.text.slice(0, 200));
      assert.strictEqual(cheese.json.subtotal, 280, '2 × (₹100 + ₹40 cheese + ₹0 less sugar): ' + cheese.text.slice(0, 200));
      const fc = { addon_rates: { cheese: 55 }, pref_master: { mains: { enabled: true, options: [{ label: 'Paneer Topping', charge: 70 }] } } };
      const saved = await api('POST', '/api/settings/layout-customizer', { token: tok, body: { footer_config: fc } });
      assert.strictEqual(saved.status, 200, 'owner saves add-on prices: ' + saved.text.slice(0, 200));
      const own = await api('POST', `/api/orders${q}`, { body: { type: 'takeaway', items: [{ menu_item_id: dish, qty: 1, customizations: [{ name: 'Extra Cheese', price_adjustment: 0 }, { name: 'paneer topping', price_adjustment: 5 }] }] } });
      assert.strictEqual(own.status, 200, own.text.slice(0, 200));
      assert.strictEqual(own.json.subtotal, 225, '₹100 + ₹55 own cheese rate + ₹70 own paneer price: ' + own.text.slice(0, 200));
      const many = await api('POST', `/api/orders${q}`, { body: { type: 'takeaway', items: [{ menu_item_id: dish, qty: 1, customizations: Array.from({ length: 13 }, (_, i) => ({ name: 'Less Ice ' + i })) }] } });
      assert.strictEqual(many.status, 400, 'more than 12 add-ons on one dish');
      const s = await api('POST', '/api/orders', { token: tok, body: { type: 'takeaway', tax: 0, items: [{ menu_item_id: dish, qty: 1, customizations: [{ name: 'Chef special garnish', price_adjustment: 0 }] }] } });
      assert.strictEqual(s.status, 200, 'staff keep full control: ' + s.text.slice(0, 200));
    });

    await test('QR add-ons: an extra dip from the menu is charged its menu price, whatever the browser sends', async () => {
      const cols = db.prepare('PRAGMA table_info(extra_dips_master)').all().map(c => c.name);
      if (!cols.length) return;
      const dipId = db.prepare('INSERT INTO extra_dips_master (cafe_id, name, price, active) VALUES (?, ?, 25, 1)').run(cid, 'Peri Peri Dip').lastInsertRowid;
      assert.ok(dipId);
      const r = await api('POST', `/api/orders${q}`, { body: { type: 'takeaway', items: [{ menu_item_id: dish, qty: 1, customizations: [{ customization_type: 'dip', name: 'Peri Peri Dip', price_adjustment: 1 }] }] } });
      assert.strictEqual(r.status, 200, r.text.slice(0, 200));
      assert.strictEqual(r.json.subtotal, 125, 'dip charged ₹25 from the menu: ' + r.text.slice(0, 200));
    });

    await test('Sold-out dishes: QR order refused, staff POS can still ring it up', async () => {
      const r = await api('POST', `/api/orders${q}`, { body: { type: 'takeaway', items: [{ menu_item_id: soldOut, qty: 1 }] } });
      assert.strictEqual(r.status, 400, r.text.slice(0, 200));
      const s = await api('POST', '/api/orders', { token: tok, body: { type: 'takeaway', tax: 0, items: [{ menu_item_id: soldOut, qty: 1 }] } });
      assert.strictEqual(s.status, 200, s.text.slice(0, 200));
    });
  } finally {
    child.kill();
    db.close();
    await new Promise(r => setTimeout(r, 600));
    for (const f of [TMP_DB, TMP_DB + '-wal', TMP_DB + '-shm']) { try { fs.unlinkSync(f); } catch (_) { } }
  }
  console.log(`\nPhase 2 money Result: ${passed} passed, ${failed} failed`);
  if (failed) { console.log(logs.slice(-1500)); process.exit(1); }
}

main().catch(e => { console.error(e); process.exit(1); });
