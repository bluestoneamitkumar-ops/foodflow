'use strict';

/**
 * FoodFlow — Phase 6: branches end-to-end.
 *   - branch scope rules (unit)
 *   - Townside (one branch) works exactly as before; its old orders count under its main branch
 *   - a business with 2 branches: tables, POS + QR orders, kitchen, expenses, reports per branch
 *   - per-branch stock: recipe deduction, cancel restore, transfers between branches
 *   - staff tied to one branch cannot see or change another branch
 *   - no branch of another business can be used (header, QR order, offline sync)
 *   - browser: branch switcher in the Web POS header
 * Runs the server on a temporary COPY of the test database (scripts/lib/testDb.js).
 *
 *   node scripts/test_phase6_branches.js
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const crypto = require('crypto');
const { spawn } = require('child_process');
const Database = require('better-sqlite3');
const { testDbSource } = require('./lib/testDb');

const ROOT = path.resolve(__dirname, '..');
const PORT = 5106;
const BASE = `http://127.0.0.1:${PORT}`;
const TMP_DB = path.join(os.tmpdir(), `foodflow_phase6_test_${Date.now()}.db`);
const security = require(path.join(ROOT, 'backend', 'security.js'));
const { createBranchService } = require(path.join(ROOT, 'backend', 'branches.js'));
const TOWN_PIN = 'Townside#Phase6-1';
const CASHIER_PASSWORD = 'NorthCashier#2026x';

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
    const payload = body ? JSON.stringify(body) : null;
    if (payload != null) { opts.headers['Content-Type'] = 'application/json'; opts.headers['Content-Length'] = Buffer.byteLength(payload); }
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
    if (payload != null) r.write(payload);
    r.end();
  });
}
const H = (tok, branch) => ({ Authorization: `Bearer ${tok}`, ...(branch !== undefined ? { 'X-Branch-Id': String(branch) } : {}) });

function unitTests() {
  return test('Branch scope rules: all / primary (includes old rows) / other branch', async () => {
    const db = new Database(':memory:');
    db.exec(`CREATE TABLE branches (id INTEGER PRIMARY KEY, cafe_id TEXT, name TEXT, code TEXT, city TEXT, is_primary INTEGER, status TEXT);
      INSERT INTO branches VALUES (1,'a','Main','M','',1,'active'),(2,'a','North','N','',0,'active'),(3,'b','Other','O','',1,'active');`);
    const svc = createBranchService(db);
    // primary branch id is passed in (the service looks it up once per request in middleware)
    assert.deepStrictEqual(svc.where(svc.makeScope('a', null, false, 1)), { sql: '', params: [] });
    assert.deepStrictEqual(svc.where(svc.makeScope('a', 1, false, 1), 'o.branch_id'), { sql: ' AND (o.branch_id = ? OR o.branch_id IS NULL)', params: [1] });
    assert.deepStrictEqual(svc.where(svc.makeScope('a', 2, false, 1)), { sql: ' AND branch_id = ?', params: [2] });
    assert.strictEqual(svc.rowInScope(svc.makeScope('a', 1, true, 1), null), true, 'old row belongs to primary');
    assert.strictEqual(svc.rowInScope(svc.makeScope('a', 2, true, 1), null), false);
    assert.strictEqual(await svc.primaryId('a'), 1, 'primary of business a');
    assert.strictEqual(await svc.getActiveBranch('a', 3), null, 'branch of another business is not found');
    db.close();
  });
}

async function main() {
  await unitTests();

  const src = new Database(testDbSource(), { readonly: true });
  await src.backup(TMP_DB);
  src.close();
  {
    const pre = new Database(TMP_DB);
    pre.prepare("UPDATE cafes SET manager_passcode = ? WHERE id = 'townside'").run(TOWN_PIN);
    pre.close();
  }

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
      try { if ((await req('GET', '/api/public/cafe-info')).status === 200) break; } catch (_) { }
      await new Promise(r => setTimeout(r, 250));
    }
    const register = async (name) => {
      const r = await req('POST', '/api/auth/register-restaurant', {
        body: { restaurant_name: name, owner_name: 'Test Owner', email: `owner.${crypto.randomBytes(4).toString('hex')}@example.test`,
          password: 'StrongPassword#2026', country_code: 'IN', currency_code: 'INR', currency_symbol: '₹', timezone: 'Asia/Kolkata', city: 'Pune' }
      });
      assert.strictEqual(r.status, 201, r.text.slice(0, 300));
      return { tok: r.json.token, id: r.json.cafe.id };
    };
    const A = await register('Alpha Two Branch Kitchen');
    const B = await register('Beta Single Bakes');
    const lt = await req('POST', '/api/auth/verify-master-passcode', { body: { phone: '7696639192', passcode: TOWN_PIN } });
    assert.strictEqual(lt.status, 200, 'Townside login: ' + lt.text);
    const townTok = lt.json.token;

    const db = new Database(TMP_DB);
    const future = new Date(Date.now() + 30 * 86400000).toISOString();
    db.prepare("UPDATE tenant_subscriptions SET plan_code = 'professional', status = 'active', current_period_end = ? WHERE cafe_id = ?").run(future, A.id);
    // Menu: one dish with a recipe using one stock item
    const catId = db.prepare("INSERT INTO categories (cafe_id, name, slug, icon, active, sort_order) VALUES (?, 'Mains', ?, '🍛', 1, 1)").run(A.id, 'alpha_p6_' + Date.now()).lastInsertRowid;
    const dishId = db.prepare('INSERT INTO menu_items (cafe_id, category_id, name, price, cost, veg, available) VALUES (?, ?, ?, 100, 40, 1, 1)').run(A.id, catId, 'Paneer Roll').lastInsertRowid;
    const invId = db.prepare("INSERT INTO inventory_items (cafe_id, name, unit, current_stock, min_stock, cost_per_unit, active) VALUES (?, 'Paneer', 'kg', 10, 1, 300, 1)").run(A.id).lastInsertRowid;
    const recipeId = db.prepare('INSERT INTO recipes (cafe_id, menu_item_id) VALUES (?, ?)').run(A.id, dishId).lastInsertRowid;
    db.prepare("INSERT INTO recipe_ingredients (cafe_id, recipe_id, inventory_item_id, quantity, unit) VALUES (?, ?, ?, 0.5, 'kg')").run(A.id, recipeId, invId);
    const stockOf = (branchId) => {
      const main = db.prepare("SELECT id FROM branches WHERE cafe_id = ? AND is_primary = 1").get(A.id).id;
      if (branchId === main) return db.prepare('SELECT current_stock FROM inventory_items WHERE id = ?').get(invId).current_stock;
      const r = db.prepare('SELECT current_stock FROM branch_stock WHERE cafe_id = ? AND branch_id = ? AND inventory_item_id = ?').get(A.id, branchId, invId);
      return r ? r.current_stock : 0;
    };

    let mainId; let northId; let northTable; let mainTable; let northOrder; let mainOrder; let cashierTok;

    await test('Townside (one branch) works as before: one branch, no switcher, old orders count under the main branch', async () => {
      const ctx = await req('GET', '/api/branches/context', { headers: H(townTok) });
      assert.strictEqual(ctx.status, 200, ctx.text);
      assert.strictEqual(ctx.json.branches.length, 1);
      assert.strictEqual(ctx.json.can_switch, false);
      const all = await req('GET', '/api/orders', { headers: H(townTok) });
      const main = await req('GET', '/api/orders', { headers: H(townTok, ctx.json.primary_branch_id) });
      assert.strictEqual(all.status, 200); assert.strictEqual(main.status, 200);
      assert.ok(all.json.length > 0, 'fixture has Townside orders');
      assert.strictEqual(main.json.length, all.json.length, 'every old order belongs to the main branch');
      const inv = await req('GET', '/api/inventory', { headers: H(townTok) });
      const raw = db.prepare("SELECT id, current_stock FROM inventory_items WHERE cafe_id = 'townside' AND active = 1").all();
      const byId = new Map(raw.map(r => [r.id, r.current_stock]));
      assert.ok(inv.json.every(r => byId.get(r.id) === r.current_stock), 'stock numbers unchanged');
    });

    await test('Owner adds a second branch; switcher lists both; a branch of another business is refused', async () => {
      const add = await req('POST', '/api/branches', { headers: H(A.tok), body: { name: 'Alpha North', city: 'Pune' } });
      assert.strictEqual(add.status, 201, add.text);
      northId = add.json.branch.id;
      const ctx = await req('GET', '/api/branches/context', { headers: H(A.tok) });
      assert.strictEqual(ctx.json.branches.length, 2);
      assert.strictEqual(ctx.json.can_switch, true);
      mainId = ctx.json.primary_branch_id;
      const betaMain = db.prepare('SELECT id FROM branches WHERE cafe_id = ?').get(B.id).id;
      const bad = await req('GET', '/api/orders', { headers: H(A.tok, betaMain) });
      assert.strictEqual(bad.status, 404, 'other business branch id must not work: ' + bad.status);
    });

    await test('Tables belong to a branch and each branch lists only its own tables', async () => {
      const t1 = await req('POST', '/api/tables', { headers: H(A.tok, northId), body: { table_number: 'N1', capacity: 4 } });
      const t2 = await req('POST', '/api/tables', { headers: H(A.tok, mainId), body: { table_number: 'M1', capacity: 2 } });
      assert.strictEqual(t1.json.branch_id, northId); assert.strictEqual(t2.json.branch_id, mainId);
      northTable = t1.json.id; mainTable = t2.json.id;
      const north = await req('GET', '/api/tables', { headers: H(A.tok, northId) });
      assert.ok(north.json.some(t => t.id === northTable) && !north.json.some(t => t.id === mainTable));
      const all = await req('GET', '/api/tables', { headers: H(A.tok) });
      assert.ok(all.json.some(t => t.id === northTable) && all.json.some(t => t.id === mainTable));
    });

    await test('Stock transfer moves stock between branches and refuses more than available', async () => {
      const tr = await req('POST', '/api/inventory/transfers', { headers: H(A.tok), body: { inventory_item_id: invId, from_branch_id: mainId, to_branch_id: northId, quantity: 4 } });
      assert.strictEqual(tr.status, 201, tr.text);
      assert.strictEqual(stockOf(mainId), 6); assert.strictEqual(stockOf(northId), 4);
      const tooMuch = await req('POST', '/api/inventory/transfers', { headers: H(A.tok), body: { inventory_item_id: invId, from_branch_id: northId, to_branch_id: mainId, quantity: 99 } });
      assert.strictEqual(tooMuch.status, 400);
      const north = await req('GET', '/api/inventory', { headers: H(A.tok, northId) });
      assert.strictEqual(north.json.find(r => r.id === invId).current_stock, 4);
      const all = await req('GET', '/api/inventory', { headers: H(A.tok) });
      const row = all.json.find(r => r.id === invId);
      assert.strictEqual(row.current_stock, 10, 'all-branches view shows the total');
      assert.strictEqual(row.branch_stocks.length, 2);
      const edit = { name: 'Paneer', unit: 'kg', min_stock: 1, cost_per_unit: 300, active: 1 };
      const allEdit = await req('PUT', `/api/inventory/${invId}`, { headers: H(A.tok), body: { ...edit, current_stock: 12 } });
      assert.strictEqual(allEdit.status, 400, 'changing the total in All branches view must ask for a branch');
      const northEdit = await req('PUT', `/api/inventory/${invId}`, { headers: H(A.tok, northId), body: { ...edit, current_stock: 4 } });
      assert.strictEqual(northEdit.status, 200, northEdit.text);
      assert.strictEqual(stockOf(northId), 4); assert.strictEqual(stockOf(mainId), 6);
      const list = await req('GET', '/api/inventory/transfers', { headers: H(A.tok, northId) });
      assert.strictEqual(list.json.transfers.length, 1);
    });

    await test('POS order in a branch is saved there, takes stock from that branch only, and shows on that kitchen screen', async () => {
      const o = await req('POST', '/api/orders', { headers: H(A.tok, northId), body: { type: 'takeaway', customer_name: 'North Guest', items: [{ menu_item_id: dishId, qty: 2 }] } });
      assert.strictEqual(o.status, 200, o.text);
      assert.strictEqual(o.json.branch_id, northId);
      northOrder = o.json.id;
      assert.strictEqual(stockOf(northId), 3, 'north 4 - 2 x 0.5');
      assert.strictEqual(stockOf(mainId), 6, 'main untouched');
      const m = await req('POST', '/api/orders', { headers: H(A.tok, mainId), body: { type: 'dine_in', table_id: mainTable, items: [{ menu_item_id: dishId, qty: 1 }] } });
      assert.strictEqual(m.json.branch_id, mainId);
      mainOrder = m.json.id;
      const kNorth = await req('GET', '/api/kitchen', { headers: H(A.tok, northId) });
      assert.ok(kNorth.json.some(k => k.order_id === northOrder) && !kNorth.json.some(k => k.order_id === mainOrder));
      const oMain = await req('GET', '/api/orders', { headers: H(A.tok, mainId) });
      assert.ok(oMain.json.some(x => x.id === mainOrder) && !oMain.json.some(x => x.id === northOrder));
    });

    await test('Cancelling a branch order puts the stock back in the same branch', async () => {
      const o = await req('POST', '/api/orders', { headers: H(A.tok, northId), body: { type: 'takeaway', items: [{ menu_item_id: dishId, qty: 2 }] } });
      assert.strictEqual(stockOf(northId), 2);
      const c = await req('POST', `/api/orders/${o.json.id}/cancel`, { headers: H(A.tok), body: { reason: 'test' } });
      assert.strictEqual(c.status, 200, c.text);
      assert.strictEqual(stockOf(northId), 3);
      assert.strictEqual(stockOf(mainId), 5.5);
    });

    await test('QR order on a table goes to that table\'s branch; another business\'s branch is refused', async () => {
      const q = await req('POST', `/api/orders?cafe=${encodeURIComponent(A.id)}`, { body: { type: 'dine_in', table_id: northTable, items: [{ menu_item_id: dishId, qty: 1 }] } });
      assert.strictEqual(q.status, 200, q.text);
      assert.strictEqual(q.json.branch_id, northTable && northId);
      const betaMain = db.prepare('SELECT id FROM branches WHERE cafe_id = ?').get(B.id).id;
      const bad = await req('POST', `/api/orders?cafe=${encodeURIComponent(A.id)}`, { body: { type: 'takeaway', branch_id: betaMain, items: [{ menu_item_id: dishId, qty: 1 }] } });
      assert.strictEqual(bad.status, 400, bad.text);
    });

    await test('Offline sync cannot write an order into another business\'s branch', async () => {
      const betaMain = db.prepare('SELECT id FROM branches WHERE cafe_id = ?').get(B.id).id;
      const uuid = 'p6-' + crypto.randomBytes(5).toString('hex');
      const r = await req('POST', '/api/pos/offline-sync', { headers: H(A.tok), body: { transactions: [{ client_order_uuid: uuid, branch_id: betaMain, type: 'takeaway', items: [{ menu_item_id: dishId, qty: 1 }] }] } });
      assert.ok([200, 207].includes(r.status), r.text);
      assert.strictEqual(db.prepare('SELECT COUNT(*) AS c FROM orders WHERE client_order_uuid = ?').get(uuid).c, 0);
      const uuid2 = 'p6-' + crypto.randomBytes(5).toString('hex');
      await req('POST', '/api/pos/offline-sync', { headers: H(A.tok), body: { transactions: [{ client_order_uuid: uuid2, branch_id: northId, type: 'takeaway', items: [{ menu_item_id: dishId, qty: 1 }] }] } });
      assert.strictEqual(db.prepare('SELECT branch_id FROM orders WHERE client_order_uuid = ?').get(uuid2).branch_id, northId);
    });

    await test('Expenses and the branch summary report are per branch', async () => {
      const e = await req('POST', '/api/expenses', { headers: H(A.tok, northId), body: { category: 'Rent', amount: 500 } });
      assert.strictEqual(e.json.branch_id, northId);
      const listMain = await req('GET', '/api/expenses', { headers: H(A.tok, mainId) });
      assert.ok(!listMain.json.some(x => x.id === e.json.id));
      const rep = await req('GET', '/api/reports/branch-summary', { headers: H(A.tok) });
      assert.strictEqual(rep.status, 200, rep.text);
      const n = rep.json.branches.find(b => b.branch_id === northId);
      const m = rep.json.branches.find(b => b.branch_id === mainId);
      const northSales = db.prepare("SELECT COALESCE(SUM(total),0) AS s, COUNT(*) AS c FROM orders WHERE cafe_id = ? AND branch_id = ? AND status != 'voided'").get(A.id, northId);
      assert.strictEqual(n.orders, northSales.c); assert.strictEqual(n.sales, Math.round(northSales.s * 100) / 100);
      assert.strictEqual(n.expenses, 500);
      assert.strictEqual(m.expenses, 0);
      assert.strictEqual(n.top_item, 'Paneer Roll');
      assert.strictEqual(rep.json.totals.orders, n.orders + m.orders);
      const dash = await req('GET', '/api/dashboard/stats', { headers: H(A.tok, northId) });
      assert.strictEqual(dash.json.todayExpenses, 500);
    });

    await test('Staff tied to one branch see only that branch and cannot touch another branch', async () => {
      const email = `north.cashier.${crypto.randomBytes(3).toString('hex')}@example.test`;
      db.prepare("INSERT INTO users (name, email, password, role, cafe_id, branch_id, email_verified) VALUES ('North Cashier', ?, ?, 'cashier', ?, ?, 1)")
        .run(email, security.hashSecret(CASHIER_PASSWORD), A.id, northId);
      const l = await req('POST', '/api/auth/login', { body: { email, password: CASHIER_PASSWORD } });
      assert.strictEqual(l.status, 200, l.text);
      cashierTok = l.json.token;
      const ctx = await req('GET', '/api/branches/context', { headers: H(cashierTok) });
      assert.strictEqual(ctx.json.locked, true); assert.strictEqual(ctx.json.current_branch_id, northId);
      assert.strictEqual(ctx.json.branches.length, 1);
      const orders = await req('GET', '/api/orders', { headers: H(cashierTok) });
      assert.ok(orders.json.length > 0 && orders.json.every(o => o.branch_id === northId), 'only north orders');
      assert.strictEqual((await req('GET', '/api/orders', { headers: H(cashierTok, mainId) })).status, 403);
      assert.strictEqual((await req('GET', `/api/orders/${mainOrder}`, { headers: H(cashierTok) })).status, 404);
      assert.strictEqual((await req('POST', `/api/orders/${mainOrder}/cancel`, { headers: H(cashierTok), body: { reason: 'x' } })).status, 404);
      const onMainTable = await req('POST', '/api/orders', { headers: H(cashierTok), body: { type: 'dine_in', table_id: mainTable, items: [{ menu_item_id: dishId, qty: 1 }] } });
      assert.strictEqual(onMainTable.status, 403, onMainTable.text);
      const own = await req('POST', '/api/orders', { headers: H(cashierTok), body: { type: 'takeaway', items: [{ menu_item_id: dishId, qty: 1 }] } });
      assert.strictEqual(own.json.branch_id, northId);
      const rep = await req('GET', '/api/reports/branch-comparison', { headers: H(A.tok) });
      assert.strictEqual(rep.json.branches.length, 2, 'owner sees both branches');
    });

    await test('Team: a member can only be tied to a branch of the same business; a branch with stock cannot be deleted', async () => {
      const betaMain = db.prepare('SELECT id FROM branches WHERE cafe_id = ?').get(B.id).id;
      const inv = await req('POST', '/api/team/invite', { headers: H(A.tok), body: { email: 'p6.invite@example.test', role: 'cashier', branch_id: betaMain } });
      assert.strictEqual(inv.status, 400, inv.text);
      const uid = db.prepare("INSERT INTO users (name, email, password, role, cafe_id, email_verified) VALUES ('Floating Manager', ?, ?, 'manager', ?, 1)")
        .run(`p6.mgr.${crypto.randomBytes(3).toString('hex')}@example.test`, security.hashSecret('Manager#P6-2026x'), A.id).lastInsertRowid;
      const bad = await req('PUT', `/api/team/${uid}/role`, { headers: H(A.tok), body: { role: 'manager', branch_id: betaMain } });
      assert.strictEqual(bad.status, 400, bad.text);
      const ok = await req('PUT', `/api/team/${uid}/role`, { headers: H(A.tok), body: { role: 'manager', branch_id: northId } });
      assert.strictEqual(ok.status, 200, ok.text);
      assert.strictEqual(db.prepare('SELECT branch_id FROM users WHERE id = ?').get(uid).branch_id, northId);
      const back = await req('PUT', `/api/team/${uid}/role`, { headers: H(A.tok), body: { role: 'manager', branch_id: '' } });
      assert.strictEqual(back.status, 200);
      assert.strictEqual(db.prepare('SELECT branch_id FROM users WHERE id = ?').get(uid).branch_id, null);
      const del = await req('DELETE', `/api/branches/${northId}`, { headers: H(A.tok) });
      assert.strictEqual(del.status, 400, 'north still has stock: ' + del.text);
    });

    await test('Owner dashboard branch split counts orders from before Phase 6 under the main branch', async () => {
      const townMain = db.prepare("SELECT id FROM branches WHERE cafe_id = 'townside' AND is_primary = 1").get().id;
      db.prepare("INSERT INTO orders (cafe_id, branch_id, order_number, type, subtotal, tax, discount, total, payment_status, status, created_at, updated_at) VALUES ('townside', NULL, ?, 'takeaway', 50, 0, 0, 50, 'paid', 'completed', datetime('now'), datetime('now'))")
        .run('P6-LEGACY-' + Date.now());
      const ov = await req('GET', '/api/owner/overview', { headers: H(townTok) });
      assert.strictEqual(ov.status, 200, ov.text);
      const main = (ov.json.branches || ov.json.overview?.branches || []).find(b => Number(b.id) === townMain);
      assert.ok(main, 'main branch in split: ' + JSON.stringify(ov.json).slice(0, 200));
      assert.ok(Number(main.orders_today) >= 1, 'legacy order counted: ' + JSON.stringify(main));
    });

    await test('Browser: owner switches branch in the Web POS header and the page reloads that branch', async () => {
      let chromium;
      try { ({ chromium } = require('playwright')); } catch (_) { ({ chromium } = require('playwright-core')); }
      const exe = process.env.CHROME_PATH && fs.existsSync(process.env.CHROME_PATH) ? process.env.CHROME_PATH : undefined;
      const browser = await chromium.launch({ headless: true, ...(exe ? { executablePath: exe } : {}) });
      try {
        const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
        const errors = [];
        page.on('pageerror', e => errors.push(e.message));
        await page.addInitScript(([tok, cafeId]) => {
          try {
            if (!sessionStorage.getItem('p6_seeded')) {
              localStorage.setItem('townside_token', tok);
              localStorage.setItem('townside_active_cafe', JSON.stringify({ id: cafeId }));
              sessionStorage.setItem('p6_seeded', '1');
            }
          } catch (_) { }
        }, [A.tok, A.id]);
        await page.goto(`${BASE}/admin/`, { waitUntil: 'domcontentloaded' });
        const sel = page.locator('#saas-branch-select');
        await sel.waitFor({ state: 'visible', timeout: 15000 });
        const options = await sel.locator('option').allTextContents();
        assert.ok(options.some(o => /All branches/i.test(o)) && options.some(o => /Alpha North/.test(o)), 'options: ' + options.join('|'));
        await Promise.all([page.waitForEvent('load'), sel.selectOption(String(northId))]);
        const current = await page.evaluate(() => (window.FF_BRANCH && window.FF_BRANCH.current()) || null);
        assert.strictEqual(String(current), String(northId), 'chosen branch remembered after reload');
        // Every API call now carries the branch: the tables list holds only North's table
        const tablesSeen = await page.evaluate(async () => (await (await fetch('/api/tables')).json()).map(t => t.table_number));
        assert.ok(tablesSeen.includes('N1') && !tablesSeen.includes('M1'), 'tables: ' + tablesSeen.join(','));
        await page.locator('#saas-branch-select').waitFor({ state: 'visible', timeout: 15000 });
        assert.strictEqual(await page.locator('#saas-branch-select').inputValue(), String(northId));
        fs.mkdirSync(path.join(ROOT, 'test-results', 'phase6'), { recursive: true });
        await page.screenshot({ path: path.join(ROOT, 'test-results', 'phase6', 'branch-switcher.png') });
        // On a phone the switcher stays in the header
        await page.setViewportSize({ width: 390, height: 844 });
        await page.waitForTimeout(400);
        assert.ok(await page.locator('#saas-branch-select').isVisible(), 'branch switcher visible on a phone');
        await page.screenshot({ path: path.join(ROOT, 'test-results', 'phase6', 'branch-switcher-phone.png') });
        assert.deepStrictEqual(errors, [], 'page errors: ' + errors.join(' | '));
      } finally {
        await browser.close();
      }
    });

    await test('Browser: SaaS Hub → Branches shows today by branch and moves stock between branches', async () => {
      let chromium;
      try { ({ chromium } = require('playwright')); } catch (_) { ({ chromium } = require('playwright-core')); }
      const exe = process.env.CHROME_PATH && fs.existsSync(process.env.CHROME_PATH) ? process.env.CHROME_PATH : undefined;
      const browser = await chromium.launch({ headless: true, ...(exe ? { executablePath: exe } : {}) });
      try {
        const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
        const errors = [];
        page.on('pageerror', e => errors.push(e.message));
        await page.addInitScript(([tok, cafeId]) => {
          try { localStorage.setItem('townside_token', tok); localStorage.setItem('townside_active_cafe', JSON.stringify({ id: cafeId })); } catch (_) { }
        }, [A.tok, A.id]);
        await page.goto(`${BASE}/admin/`, { waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => window.TownsideSaaS && typeof window.TownsideSaaS.openHub === 'function', null, { timeout: 15000 });
        await page.waitForTimeout(1500);
        await page.evaluate(() => window.TownsideSaaS.openHub('branches'));
        await page.locator('#sb-summary').waitFor({ state: 'visible', timeout: 15000 });
        const text = await page.locator('#sb-summary').innerText();
        assert.ok(/Alpha North/.test(text) && /Total/.test(text), 'summary: ' + text.slice(0, 200));
        const before = stockOf(northId);
        await page.selectOption('#tr-item', String(invId));
        await page.selectOption('#tr-from', String(northId));
        await page.selectOption('#tr-to', String(mainId));
        await page.fill('#tr-qty', '1');
        await page.click('#sb-transfer button.saas-btn');
        await page.waitForFunction(() => /Move stock/.test(document.body.innerText), null, { timeout: 10000 });
        await page.waitForTimeout(1200);
        assert.strictEqual(stockOf(northId), before - 1, 'north stock after UI transfer');
        await page.screenshot({ path: path.join(ROOT, 'test-results', 'phase6', 'hub-branches.png'), fullPage: false });
        assert.deepStrictEqual(errors, [], 'page errors: ' + errors.join(' | '));
      } finally {
        await browser.close();
      }
    });

    await test('Browser: a single-branch business (Townside) shows no branch switcher', async () => {
      let chromium;
      try { ({ chromium } = require('playwright')); } catch (_) { ({ chromium } = require('playwright-core')); }
      const exe = process.env.CHROME_PATH && fs.existsSync(process.env.CHROME_PATH) ? process.env.CHROME_PATH : undefined;
      const browser = await chromium.launch({ headless: true, ...(exe ? { executablePath: exe } : {}) });
      try {
        const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
        await page.addInitScript(([tok]) => { try { localStorage.setItem('townside_token', tok); } catch (_) { } }, [townTok]);
        await page.goto(`${BASE}/admin/`, { waitUntil: 'domcontentloaded' });
        await page.waitForTimeout(3000);
        const count = await page.locator('#saas-branch-select option').count();
        assert.strictEqual(count, 0, 'no branch options for one branch');
      } finally {
        await browser.close();
      }
    });

    db.close();
  } finally {
    child.kill();
    try { fs.unlinkSync(TMP_DB); } catch (_) { }
    if (failed) console.log(logs.split('\n').filter(l => /error|Error/.test(l)).slice(-20).join('\n'));
  }
  console.log(`\nPhase 6 branches: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch(err => { console.error(err); process.exit(1); });
