'use strict';

/**
 * FoodFlow — Phase 3b: live multi-branch owner dashboard.   node scripts/test_phase3b_branches_live.js
 *
 * - Each branch shows its own sales, bills, avg bill, money by payment method, refunds, voided bills,
 *   open bills, busy tables, dishes waiting in the kitchen, best seller and the last 7 days
 * - Totals add up across branches; yesterday comparison is right
 * - "Today" is the business's own day in India time: a bill at 00:30 IST counts today, 23:30 IST yesterday
 *   counts yesterday (the server works in UTC)
 * - The branch summary report uses the same India-time day; bills with no branch (from before branches) count
 *   under the main branch
 * - Another business sees none of it; a signed-out request is refused
 * - The owner's dashboard shows one card per branch, with names shown as plain text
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
const PORT = 5113;
const BASE = `http://127.0.0.1:${PORT}`;
const TMP_DB = path.join(os.tmpdir(), `foodflow_branches_live_${Date.now()}.db`);
const OWNER_PHONE = '9000000888';
const OWNER_PIN = '730415';

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`✅ PASS: ${name}`); }
  catch (e) { failed++; console.error(`❌ FAIL: ${name}\n   -> ${e.message}`); }
}
function api(method, p, { body, token, branch } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;
    const headers = payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {};
    if (token) headers.Authorization = `Bearer ${token}`;
    if (branch !== undefined) headers['X-Branch-Id'] = String(branch);
    const r = http.request({ hostname: '127.0.0.1', port: PORT, path: p, method, headers }, (res) => {
      const ch = []; res.on('data', c => ch.push(c));
      res.on('end', () => { const text = Buffer.concat(ch).toString(); let json = null; try { json = JSON.parse(text); } catch (_) { } resolve({ status: res.statusCode, text, json }); });
    });
    r.on('error', reject); if (payload) r.write(payload); r.end();
  });
}
const istDay = (ms) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
// UTC 'YYYY-MM-DD HH:MM:SS' for a given IST wall-clock time
const utcOfIst = (day, hh, mm) => new Date(Date.parse(`${day}T${hh}:${mm}:00+05:30`)).toISOString().replace('T', ' ').slice(0, 19);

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
  let browser;
  try {
    for (let i = 0; i < 120; i++) {
      try { if ((await api('GET', '/api/public/cafe-info')).status === 200) break; } catch (_) { }
      await new Promise(r => setTimeout(r, 250));
    }
    const register = async (name) => {
      const r = await api('POST', '/api/auth/register-restaurant', {
        body: { restaurant_name: name, owner_name: 'Test Owner', email: `bl.${crypto.randomBytes(4).toString('hex')}@example.test`,
          password: 'StrongPassword#2026', country_code: 'IN', currency_code: 'INR', currency_symbol: '₹', timezone: 'Asia/Kolkata', city: 'Pune' }
      });
      assert.strictEqual(r.status, 201, r.text.slice(0, 300));
      return { tok: r.json.token, cid: r.json.cafe.id };
    };
    const A = await register('Two Branch Kitchen');
    const B = await register('Elsewhere Cafe');
    // a plan with room for two branches (the trial allows one)
    db.prepare("UPDATE tenant_subscriptions SET plan_code = 'professional', status = 'active', current_period_end = ? WHERE cafe_id = ?").run(new Date(Date.now() + 30 * 86400000).toISOString(), A.cid);
    const add = await api('POST', '/api/branches', { token: A.tok, body: { name: 'Mall <Road>', city: 'Pune' } });
    assert.strictEqual(add.status, 201, add.text);
    const mall = add.json.branch.id;
    const main = (await api('GET', '/api/branches/context', { token: A.tok })).json.primary_branch_id;

    const cat = db.prepare("INSERT INTO categories (cafe_id, name, slug, icon, active, sort_order) VALUES (?, 'Mains', ?, 'x', 1, 1)").run(A.cid, 'bl_' + Date.now()).lastInsertRowid;
    const thali = db.prepare('INSERT INTO menu_items (cafe_id, category_id, name, price, cost, veg, available) VALUES (?, ?, ?, 100, 40, 1, 1)').run(A.cid, cat, 'Thali').lastInsertRowid;
    const lassi = db.prepare('INSERT INTO menu_items (cafe_id, category_id, name, price, cost, veg, available) VALUES (?, ?, ?, 50, 20, 1, 1)').run(A.cid, cat, 'Lassi').lastInsertRowid;
    const order = async (branch, items, extra = {}) => {
      const r = await api('POST', '/api/orders', { token: A.tok, branch, body: { type: 'takeaway', tax: 0, items, ...extra } });
      assert.strictEqual(r.status, 200, r.text.slice(0, 200));
      return r.json.id;
    };
    const setTime = (id, t) => { db.prepare('UPDATE orders SET created_at = ? WHERE id = ?').run(t, id); db.prepare('UPDATE payments SET created_at = ? WHERE order_id = ?').run(t, id); };

    const today = istDay(Date.now());
    const yday = istDay(Date.parse(`${today}T12:00:00+05:30`) - 86400000);
    // Main branch: two paid bills today (cash 200, UPI 50), one open unpaid bill, one voided bill
    const m1 = await order(main, [{ menu_item_id: thali, qty: 2 }], { payment_method: 'cash', amount_paid: 200 });
    const m2 = await order(main, [{ menu_item_id: lassi, qty: 1 }], { payment_method: 'upi', amount_paid: 50 });
    const mOpen = await order(main, [{ menu_item_id: thali, qty: 1 }]);
    const mVoid = await order(main, [{ menu_item_id: thali, qty: 1 }]);
    await api('POST', `/api/orders/${mVoid}/cancel`, { token: A.tok, body: { reason: 't' } });
    // a bill at 00:30 IST today counts today; one at 23:30 IST yesterday counts yesterday
    const early = await order(main, [{ menu_item_id: lassi, qty: 2 }], { payment_method: 'cash', amount_paid: 100 });
    setTime(early, utcOfIst(today, '00', '30'));
    const late = await order(main, [{ menu_item_id: thali, qty: 4 }], { payment_method: 'cash', amount_paid: 400 });
    setTime(late, utcOfIst(yday, '23', '30'));
    // refund 20 on m1
    assert.strictEqual((await api('POST', '/api/refunds', { token: A.tok, body: { order_id: m1, amount: 20, reason: 't' } })).status, 200);
    // Mall branch: one bill today, card 100; one occupied table
    await order(mall, [{ menu_item_id: thali, qty: 1 }], { payment_method: 'card', amount_paid: 100 });
    const t = await api('POST', '/api/tables', { token: A.tok, branch: mall, body: { table_number: 'M1', capacity: 2 } });
    db.prepare("UPDATE tables SET status = 'occupied' WHERE id = ?").run(t.json.id);
    // a low-stock item
    db.prepare("INSERT INTO inventory_items (cafe_id, name, unit, current_stock, min_stock, cost_per_unit, active) VALUES (?, 'Paneer', 'kg', 0.5, 2, 300, 1)").run(A.cid);

    let live;
    await test('Each branch shows its own sales, bills, payments, refunds, voids, open bills and kitchen', async () => {
      const r = await api('GET', '/api/owner/branches-live', { token: A.tok });
      assert.strictEqual(r.status, 200, r.text.slice(0, 300));
      live = r.json;
      assert.strictEqual(live.date, today);
      const m = live.branches.find(b => b.branch_id === main);
      const mm = live.branches.find(b => b.branch_id === mall);
      assert.ok(m && mm, 'both branches listed');
      // today main: 200 + 50 + 100 (open bill) + 100 (00:30 IST) = 450 over 4 bills; the voided bill is left out
      assert.deepStrictEqual(m.today, { bills: 4, sales: 450, avg_bill: 112.5 });
      assert.strictEqual(m.voided, 1);
      assert.deepStrictEqual(m.payments.map(p => [p.method, p.amount]).sort(), [['cash', 300], ['upi', 50]]);
      assert.strictEqual(m.collected, 350);
      assert.strictEqual(m.refunds, 20);
      assert.strictEqual(m.open_bills, 1);
      assert.strictEqual(m.open_due, 100);
      assert.ok(m.kitchen_waiting >= 1, 'kitchen waiting');
      assert.strictEqual(m.top_item, 'Thali');
      assert.deepStrictEqual(mm.today, { bills: 1, sales: 100, avg_bill: 100 });
      assert.deepStrictEqual(mm.payments, [{ method: 'card', amount: 100 }]);
      assert.strictEqual(mm.busy_tables, 1);
      assert.strictEqual(mm.tables, 1);
    });

    await test("India time decides the day: 00:30 IST counts today, 23:30 IST yesterday counts yesterday", async () => {
      const m = live.branches.find(b => b.branch_id === main);
      assert.deepStrictEqual(m.yesterday, { bills: 1, sales: 400 });
      assert.strictEqual(m.change_pct, 12.5);
      assert.strictEqual(m.week.length, 7);
      assert.strictEqual(m.week[6].date, today);
      assert.strictEqual(m.week[6].sales, 450);
      assert.strictEqual(m.week[5].sales, 400);
      const past = await api('GET', `/api/owner/branches-live?date=${yday}`, { token: A.tok });
      assert.strictEqual(past.json.branches.find(b => b.branch_id === main).today.sales, 400);
    });

    await test('Totals add up across branches', async () => {
      assert.strictEqual(live.totals.sales, 550);
      assert.strictEqual(live.totals.bills, 5);
      assert.strictEqual(live.totals.collected, 450);
      assert.strictEqual(live.totals.yesterday_sales, 400);
      assert.strictEqual(live.totals.week[6].sales, 550);
      assert.ok(live.totals.low_stock >= 1);
    });

    await test('Branch summary report counts India days too: 00:30 IST today, 23:30 IST yesterday', async () => {
      const r = await api('GET', `/api/reports/branch-summary?start=${today}&end=${today}`, { token: A.tok });
      assert.strictEqual(r.status, 200, r.text.slice(0, 300));
      assert.strictEqual(r.json.time_zone, 'Asia/Kolkata');
      const m = r.json.branches.find(b => b.branch_id === main);
      assert.strictEqual(m.orders, 4, JSON.stringify(m));
      assert.strictEqual(m.sales, 450);
      const y = await api('GET', `/api/reports/branch-summary?start=${yday}&end=${yday}`, { token: A.tok });
      const my = y.json.branches.find(b => b.branch_id === main);
      assert.strictEqual(my.orders, 1, JSON.stringify(my));
      assert.strictEqual(my.sales, 400);
      const both = await api('GET', `/api/reports/branch-summary?start=${yday}&end=${today}`, { token: A.tok });
      assert.strictEqual(both.json.totals.sales, 950);
      // no dates given = the business's today
      const dflt = await api('GET', '/api/reports/branch-summary', { token: A.tok });
      assert.strictEqual(dflt.json.start, today);
      assert.strictEqual(dflt.json.totals.sales, 550);
    });

    await test('Bills saved before branches existed (no branch) count under the main branch', async () => {
      const legacy = await order(main, [{ menu_item_id: lassi, qty: 1 }], { payment_method: 'cash', amount_paid: 50 });
      db.prepare('UPDATE orders SET branch_id = NULL WHERE id = ?').run(legacy);
      const r = await api('GET', '/api/owner/branches-live', { token: A.tok });
      const m = r.json.branches.find(b => b.branch_id === main);
      const mm = r.json.branches.find(b => b.branch_id === mall);
      assert.deepStrictEqual(m.today, { bills: 5, sales: 500, avg_bill: 100 }, JSON.stringify(m.today));
      assert.strictEqual(mm.today.sales, 100);
      const rep = await api('GET', `/api/reports/branch-summary?start=${today}&end=${today}`, { token: A.tok });
      assert.strictEqual(rep.json.branches.find(b => b.branch_id === main).sales, 500);
      // take it out again so the dashboard test below sees the same day as before
      db.prepare("UPDATE orders SET branch_id = ?, status = 'voided' WHERE id = ?").run(main, legacy);
    });

    await test('Another business sees none of it; a signed-out request is refused', async () => {
      const other = await api('GET', '/api/owner/branches-live', { token: B.tok });
      assert.strictEqual(other.status, 200);
      assert.ok(other.json.branches.every(b => b.today.sales === 0 && !/Mall/.test(b.branch_name)), JSON.stringify(other.json.branches));
      assert.strictEqual((await api('GET', '/api/owner/branches-live')).status, 401);
    });

    await test("The owner's dashboard shows one card per branch, names as plain text", async () => {
      db.prepare("UPDATE cafes SET phone = ?, manager_passcode = ?, manager_passcode_hash = NULL, status = 'active' WHERE id = ?").run(OWNER_PHONE, OWNER_PIN, A.cid);
      browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
      const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      await ctx.route(/^https?:\/\/(?!127\.0\.0\.1)/, r => r.abort());
      const page = await ctx.newPage();
      const errs = []; page.on('pageerror', e => errs.push(e.message));
      await page.goto(`${BASE}/admin/`, { waitUntil: 'networkidle' });
      await page.click('#admin-tab-pin');
      await page.fill('#admin-input-phone-pin', OWNER_PHONE);
      await page.fill('#admin-input-passcode', OWNER_PIN);
      await page.click('#btn-admin-verify-pin');
      await page.waitForFunction(() => !!localStorage.getItem('townside_token'), null, { timeout: 15000 });
      await page.waitForSelector('#owner-branches-live .ff-bl-card', { timeout: 15000 });
      const r = await page.evaluate(() => ({
        cards: document.querySelectorAll('#owner-branches-live .ff-bl-card').length,
        text: document.getElementById('owner-branches-live').innerText,
        html: document.getElementById('owner-branches-live').innerHTML
      }));
      assert.strictEqual(r.cards, 2);
      const logo = await page.evaluate(() => document.querySelector('.brand .logo img').getAttribute('src'));
      assert.ok(logo && logo !== '/logo.png', 'sidebar shows Townside\'s logo for another business: ' + logo);
      assert.ok(r.text.includes('Mall <Road>'), 'branch name not shown as text');
      assert.ok(!r.html.includes('<Road>'), 'branch name inserted as HTML');
      assert.ok(/All 2 branches right now/.test(r.text), r.text.slice(0, 200));
      assert.ok(r.text.includes('₹550'), 'total missing: ' + r.text.slice(0, 200));
      await page.screenshot({ path: path.join(ROOT, 'test-results', 'branches_live.png') }).catch(() => { });
      assert.deepStrictEqual(errs, [], errs.join(' | '));
      await ctx.close();
    });
  } finally {
    if (browser) await browser.close().catch(() => { });
    child.kill();
    db.close();
    await new Promise(r => setTimeout(r, 600));
    for (const f of [TMP_DB, TMP_DB + '-wal', TMP_DB + '-shm']) { try { fs.unlinkSync(f); } catch (_) { } }
  }
  console.log(`\nPhase 3b branches live Result: ${passed} passed, ${failed} failed`);
  if (failed) { console.log(logs.slice(-1500)); process.exit(1); }
}

main().catch(e => { console.error(e); process.exit(1); });
