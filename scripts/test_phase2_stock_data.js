'use strict';

/**
 * FoodFlow — stock and data rules (Phase 2c: BUG-08 … BUG-12, BUG-14 … BUG-16).   node scripts/test_phase2_stock_data.js
 *
 * - A QR order can't be filed under someone else's customer account; staff can only pick their own customers
 * - Cancelling a bill takes it back out of the customer's visits and spend
 * - Waste and stock adjustments need a positive quantity and a known type; nothing is logged when refused
 * - Expenses must be a positive amount (new and edited)
 * - Kitchen item status is one of the kitchen's own steps
 * - Purchase orders: positive quantities, a received PO can't be cancelled, amount paid can be set back to 0
 * - Cancelling a bill restores stock and voids it together
 * - A combo sold through the POS or QR deducts the stock of the dishes inside it (and cancel puts it back)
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
const PORT = 5103;
const TMP_DB = path.join(os.tmpdir(), `foodflow_stock_${Date.now()}.db`);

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
    const register = async (name) => {
      const r = await api('POST', '/api/auth/register-restaurant', {
        body: { restaurant_name: name, owner_name: 'Test Owner', email: `stock.${crypto.randomBytes(4).toString('hex')}@example.test`,
          password: 'StrongPassword#2026', country_code: 'IN', currency_code: 'INR', currency_symbol: '₹', timezone: 'Asia/Kolkata', city: 'Pune' }
      });
      assert.strictEqual(r.status, 201, r.text.slice(0, 300));
      return { tok: r.json.token, cid: r.json.cafe.id };
    };
    const A = await register('Stock Rules Kitchen');
    const B = await register('Other Stock Cafe');
    const { tok, cid } = A;
    const q = `?cafe=${encodeURIComponent(cid)}`;

    const cat = db.prepare("INSERT INTO categories (cafe_id, name, slug, icon, active, sort_order) VALUES (?, 'Mains', ?, 'x', 1, 1)").run(cid, 'stock_' + Date.now()).lastInsertRowid;
    const roll = db.prepare('INSERT INTO menu_items (cafe_id, category_id, name, price, cost, veg, available) VALUES (?, ?, ?, 100, 40, 1, 1)').run(cid, cat, 'Paneer Roll').lastInsertRowid;
    const shake = db.prepare('INSERT INTO menu_items (cafe_id, category_id, name, price, cost, veg, available) VALUES (?, ?, ?, 80, 30, 1, 1)').run(cid, cat, 'Cold Shake').lastInsertRowid;
    const paneer = db.prepare("INSERT INTO inventory_items (cafe_id, name, unit, current_stock, min_stock, cost_per_unit, active) VALUES (?, 'Paneer', 'kg', 10, 1, 300, 1)").run(cid).lastInsertRowid;
    const milk = db.prepare("INSERT INTO inventory_items (cafe_id, name, unit, current_stock, min_stock, cost_per_unit, active) VALUES (?, 'Milk', 'l', 20, 1, 50, 1)").run(cid).lastInsertRowid;
    const addRecipe = (dish, inv, qty) => {
      const r = db.prepare('INSERT INTO recipes (cafe_id, menu_item_id) VALUES (?, ?)').run(cid, dish).lastInsertRowid;
      db.prepare("INSERT INTO recipe_ingredients (cafe_id, recipe_id, inventory_item_id, quantity, unit) VALUES (?, ?, ?, ?, 'u')").run(cid, r, inv, qty);
    };
    addRecipe(roll, paneer, 0.5);
    addRecipe(shake, milk, 0.3);
    const stock = (inv) => db.prepare('SELECT current_stock FROM inventory_items WHERE id = ?').get(inv).current_stock;
    const near = (a, b) => Math.abs(a - b) < 1e-9;

    await test("A QR order can't be filed under another person's customer account", async () => {
      const victim = db.prepare("INSERT INTO customers (cafe_id, name, phone, total_orders, total_spent) VALUES (?, 'Regular Guest', '9000000301', 0, 0)").run(cid).lastInsertRowid;
      const r = await api('POST', `/api/orders${q}`, { body: { type: 'takeaway', customer_name: 'Someone', customer_phone: '9000000399', customer_id: victim, items: [{ menu_item_id: roll, qty: 3 }] } });
      assert.strictEqual(r.status, 200, r.text.slice(0, 200));
      assert.strictEqual(db.prepare('SELECT customer_id FROM orders WHERE id = ?').get(r.json.id).customer_id, null);
      assert.deepStrictEqual(db.prepare('SELECT total_orders, total_spent FROM customers WHERE id = ?').get(victim), { total_orders: 0, total_spent: 0 });
    });

    await test("Staff can attach their own customer, not another business's", async () => {
      const own = db.prepare("INSERT INTO customers (cafe_id, name, phone, total_orders, total_spent) VALUES (?, 'Own Guest', '9000000302', 0, 0)").run(cid).lastInsertRowid;
      const foreign = db.prepare("INSERT INTO customers (cafe_id, name, phone, total_orders, total_spent) VALUES (?, 'Foreign Guest', '9000000303', 0, 0)").run(B.cid).lastInsertRowid;
      const a = await api('POST', '/api/orders', { token: tok, body: { type: 'takeaway', tax: 0, customer_id: own, items: [{ menu_item_id: roll, qty: 1 }] } });
      assert.strictEqual(db.prepare('SELECT customer_id FROM orders WHERE id = ?').get(a.json.id).customer_id, own);
      const b = await api('POST', '/api/orders', { token: tok, body: { type: 'takeaway', tax: 0, customer_id: foreign, items: [{ menu_item_id: roll, qty: 1 }] } });
      assert.strictEqual(b.status, 200, b.text.slice(0, 200));
      assert.strictEqual(db.prepare('SELECT customer_id FROM orders WHERE id = ?').get(b.json.id).customer_id, null);
    });

    await test("Cancelling a bill takes it back out of the customer's visits and spend", async () => {
      const cust = db.prepare("INSERT INTO customers (cafe_id, name, phone, total_orders, total_spent) VALUES (?, 'Cancel Guest', '9000000304', 4, 1000)").run(cid).lastInsertRowid;
      const o = await api('POST', '/api/orders', { token: tok, body: { type: 'takeaway', tax: 0, customer_id: cust, items: [{ menu_item_id: roll, qty: 2 }] } });
      assert.deepStrictEqual(db.prepare('SELECT total_orders, total_spent FROM customers WHERE id = ?').get(cust), { total_orders: 5, total_spent: 1200 });
      assert.strictEqual((await api('POST', `/api/orders/${o.json.id}/cancel`, { token: tok, body: { reason: 't' } })).status, 200);
      assert.deepStrictEqual(db.prepare('SELECT total_orders, total_spent FROM customers WHERE id = ?').get(cust), { total_orders: 4, total_spent: 1000 });
    });

    await test('Cancelling a bill restores its stock and voids it together', async () => {
      const before = stock(paneer);
      const o = await api('POST', '/api/orders', { token: tok, body: { type: 'takeaway', tax: 0, items: [{ menu_item_id: roll, qty: 2 }] } });
      assert.ok(near(stock(paneer), before - 1), `sold: ${before} -> ${stock(paneer)}`);
      await api('POST', `/api/orders/${o.json.id}/cancel`, { token: tok, body: { reason: 't' } });
      assert.ok(near(stock(paneer), before), `restored: ${before} -> ${stock(paneer)}`);
      assert.strictEqual(db.prepare('SELECT status FROM orders WHERE id = ?').get(o.json.id).status, 'voided');
      const again = await api('POST', `/api/orders/${o.json.id}/cancel`, { token: tok, body: { reason: 't' } });
      assert.strictEqual(again.status, 400, 'second cancel refused');
      assert.ok(near(stock(paneer), before), 'stock not restored twice');
    });

    await test('Waste and adjustments: positive quantity and known type only; refused requests log nothing', async () => {
      const before = stock(milk);
      const moves = () => db.prepare('SELECT COUNT(*) c FROM stock_movements WHERE inventory_item_id = ?').get(milk).c;
      const m0 = moves();
      for (const quantity of [-5, 0, 'lots', null]) {
        assert.strictEqual((await api('POST', '/api/inventory/waste', { token: tok, body: { inventory_item_id: milk, quantity, reason: 'x' } })).status, 400, `waste ${quantity}`);
        assert.strictEqual((await api('POST', `/api/inventory/${milk}/adjust`, { token: tok, body: { type: 'in', quantity } })).status, 400, `adjust ${quantity}`);
      }
      assert.strictEqual((await api('POST', `/api/inventory/${milk}/adjust`, { token: tok, body: { type: 'sideways', quantity: 1 } })).status, 400);
      assert.ok(near(stock(milk), before));
      assert.strictEqual(moves(), m0);
      assert.strictEqual((await api('POST', '/api/inventory/waste', { token: tok, body: { inventory_item_id: milk, quantity: 2, reason: 'spilt' } })).status, 200);
      assert.ok(near(stock(milk), before - 2));
      assert.strictEqual((await api('POST', `/api/inventory/${milk}/adjust`, { token: tok, body: { type: 'in', quantity: '1.5' } })).status, 200);
      assert.ok(near(stock(milk), before - 0.5));
    });

    await test('Expenses must be a positive amount, when added and when edited', async () => {
      for (const amount of [-9000, 0, 'abc']) {
        assert.strictEqual((await api('POST', '/api/expenses', { token: tok, body: { category: 'Rent', amount } })).status, 400, `amount ${amount}`);
      }
      const ok = await api('POST', '/api/expenses', { token: tok, body: { category: 'Rent', amount: 9000 } });
      assert.strictEqual(ok.status, 200, ok.text);
      const ed = await api('PUT', `/api/expenses/${ok.json.id}`, { token: tok, body: { category: 'Rent', amount: -1 } });
      assert.strictEqual(ed.status, 400, 'edit to a negative amount: ' + ed.text.slice(0, 120));
      assert.strictEqual(db.prepare('SELECT amount FROM expenses WHERE id = ?').get(ok.json.id).amount, 9000);
    });

    await test("Kitchen item status must be one of the kitchen's steps", async () => {
      const o = await api('POST', '/api/orders', { token: tok, body: { type: 'takeaway', tax: 0, items: [{ menu_item_id: shake, qty: 1 }] } });
      const it = db.prepare('SELECT id FROM order_items WHERE order_id = ?').get(o.json.id).id;
      assert.strictEqual((await api('PUT', `/api/order-items/${it}/kitchen`, { token: tok, body: { kitchen_status: 'banana' } })).status, 400);
      assert.strictEqual((await api('PUT', `/api/order-items/${it}/kitchen`, { token: tok, body: { kitchen_status: 'ready' } })).status, 200);
      assert.strictEqual(db.prepare('SELECT kitchen_status FROM order_items WHERE id = ?').get(it).kitchen_status, 'ready');
    });

    await test("Purchase orders: positive quantities; a received PO can't be cancelled; amount paid can go back to 0", async () => {
      const bad = await api('POST', '/api/purchase-orders', { token: tok, body: { supplier_name: 'Dairy', order_date: '2026-12-05', items: [{ inventory_item_id: milk, item_name: 'Milk', quantity: -10, unit_cost: 50 }] } });
      assert.strictEqual(bad.status, 400, bad.text.slice(0, 120));
      const po = await api('POST', '/api/purchase-orders', { token: tok, body: { supplier_name: 'Dairy', order_date: '2026-12-05', items: [{ inventory_item_id: milk, item_name: 'Milk', quantity: 10, unit_cost: 50 }] } });
      assert.strictEqual(po.status, 200, po.text);
      const before = stock(milk);
      assert.strictEqual((await api('PUT', `/api/purchase-orders/${po.json.id}`, { token: tok, body: { status: 'received', amount_paid: 500 } })).status, 200);
      assert.ok(near(stock(milk), before + 10));
      assert.strictEqual((await api('PUT', `/api/purchase-orders/${po.json.id}`, { token: tok, body: { amount_paid: 0 } })).status, 200);
      assert.strictEqual(db.prepare('SELECT amount_paid FROM purchase_orders WHERE id = ?').get(po.json.id).amount_paid, 0);
      const del = await api('DELETE', `/api/purchase-orders/${po.json.id}`, { token: tok });
      assert.strictEqual(del.status, 400, 'cancel a received PO: ' + del.text.slice(0, 120));
      assert.strictEqual(db.prepare('SELECT status FROM purchase_orders WHERE id = ?').get(po.json.id).status, 'received');
      assert.ok(near(stock(milk), before + 10));
    });

    await test('A combo deducts the stock of the dishes inside it, from the POS and the QR menu; cancel puts it back', async () => {
      const items = JSON.stringify([{ menu_item_id: roll, name: 'Paneer Roll', qty: 2 }, { menu_item_id: shake, name: 'Cold Shake', qty: 1 }]);
      const combo = db.prepare(`INSERT INTO combo_offers (cafe_id, name, code, category, festival_tag, items_json, normal_price, offer_price, making_cost, customer_savings, customer_savings_pct, cafe_gross_profit, profit_margin_pct, offer_type, is_active)
        VALUES (?, 'Roll Shake Combo', NULL, 'combo', 'none', ?, 280, 249, 0, 0, 0, 0, 0, 'combo', 1)`).run(cid, items).lastInsertRowid;
      const p0 = stock(paneer); const m0 = stock(milk);
      // The POS adds a combo as one line per dish, each marked with the combo's id (addComboToPOS)
      const pos = await api('POST', '/api/orders', { token: tok, body: { type: 'takeaway', tax: 0, items: [
        { menu_item_id: roll, is_combo: combo, name: 'Paneer Roll [Roll Shake Combo]', unit_price: 89, qty: 2 },
        { menu_item_id: shake, is_combo: combo, name: 'Cold Shake [Roll Shake Combo]', unit_price: 71, qty: 1 }] } });
      assert.strictEqual(pos.status, 200, pos.text.slice(0, 200));
      assert.ok(near(stock(paneer), p0 - 1) && near(stock(milk), m0 - 0.3), `POS combo: paneer ${p0}→${stock(paneer)}, milk ${m0}→${stock(milk)}`);
      assert.deepStrictEqual(db.prepare('SELECT menu_item_id FROM order_items WHERE order_id = ? ORDER BY id').all(pos.json.id).map(r => r.menu_item_id), [roll, shake], 'combo dish lines keep their own dish');
      // A whole combo as one line (combo id 900000 + id) deducts every dish inside it
      const whole = await api('POST', '/api/orders', { token: tok, body: { type: 'takeaway', tax: 0, items: [{ menu_item_id: 900000 + combo, is_combo: true, name: 'Roll Shake Combo', qty: 1 }] } });
      assert.strictEqual(whole.status, 200, whole.text.slice(0, 200));
      assert.ok(near(stock(paneer), p0 - 2) && near(stock(milk), m0 - 0.6), `whole combo: paneer ${stock(paneer)}, milk ${stock(milk)}`);
      await api('POST', `/api/orders/${whole.json.id}/cancel`, { token: tok, body: { reason: 't' } });
      assert.ok(near(stock(paneer), p0 - 1) && near(stock(milk), m0 - 0.3));
      const qr = await api('POST', `/api/orders${q}`, { body: { type: 'takeaway', items: [{ menu_item_id: 900000 + combo, qty: 2 }] } });
      assert.strictEqual(qr.status, 200, qr.text.slice(0, 200));
      assert.ok(near(stock(paneer), p0 - 3) && near(stock(milk), m0 - 0.9), `QR combo ×2: paneer ${stock(paneer)}, milk ${stock(milk)}`);
      await api('POST', `/api/orders/${qr.json.id}/cancel`, { token: tok, body: { reason: 't' } });
      assert.ok(near(stock(paneer), p0 - 1) && near(stock(milk), m0 - 0.3), 'cancel restores the combo stock');
    });
  } finally {
    child.kill();
    db.close();
    await new Promise(r => setTimeout(r, 600));
    for (const f of [TMP_DB, TMP_DB + '-wal', TMP_DB + '-shm']) { try { fs.unlinkSync(f); } catch (_) { } }
  }
  console.log(`\nPhase 2 stock/data Result: ${passed} passed, ${failed} failed`);
  if (failed) { console.log(logs.slice(-1500)); process.exit(1); }
}

main().catch(e => { console.error(e); process.exit(1); });
