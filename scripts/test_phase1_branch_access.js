'use strict';

/**
 * FoodFlow — Phase 1 task 1.5: branch access from memberships.
 *   node scripts/test_phase1_branch_access.js
 *
 * - A cashier with one branch is locked to it: the branch switcher shows only that branch, another branch
 *   answers 403, their orders land in their branch, an order of another branch is "not found".
 * - A cashier with two branches can switch between those two only; the primary branch stays out of reach.
 * - A staff PIN session follows the staff member's membership branch (before: staff were never locked).
 * - The owner changes someone's branches through /api/memberships; it applies at once, without signing out.
 * - Guard rails: a branch of another business is refused, another business cannot change this business's
 *   memberships, a cashier cannot change branches, a paused membership stops the open session at once.
 * - The owner still sees and works in every branch.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const Database = require('better-sqlite3');
const { testDbSource } = require('./lib/testDb');

const ROOT = path.resolve(__dirname, '..');
const security = require(path.join(ROOT, 'backend', 'security.js'));

const PORT = 5136;
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'foodflow-branch-access-test-'));
const TMP_DB = path.join(WORK, 'test.db');
const TOWN_PIN = '482913';
const BETA_PHONE = '9000000173';
const BETA_PIN = '615283';
const PW = 'Branch#Test#2026';

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`✅ PASS: ${name}`); }
  catch (e) { failed++; console.error(`❌ FAIL: ${name}\n   -> ${e.message}`); }
}
function req(method, p, { body, token, branch } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;
    const h = {};
    if (payload) { h['Content-Type'] = 'application/json'; h['Content-Length'] = Buffer.byteLength(payload); }
    if (token) h.Authorization = `Bearer ${token}`;
    if (branch !== undefined) h['X-Branch-Id'] = String(branch);
    const r = http.request({ hostname: '127.0.0.1', port: PORT, path: p, method, headers: h }, (res) => {
      const ch = []; res.on('data', c => ch.push(c));
      res.on('end', () => {
        const text = Buffer.concat(ch).toString();
        let json = null; try { json = JSON.parse(text); } catch (_) { }
        resolve({ status: res.statusCode, text, json });
      });
    });
    r.on('error', reject); if (payload) r.write(payload); r.end();
  });
}

async function main() {
  const src = new Database(testDbSource(), { readonly: true });
  await src.backup(TMP_DB);
  src.close();
  let dish;
  {
    const db = new Database(TMP_DB);
    db.prepare("UPDATE cafes SET manager_passcode = ? WHERE id = 'townside'").run(TOWN_PIN);
    db.prepare("INSERT INTO cafes (id, slug, name, status, phone, manager_passcode) VALUES ('cafe-beta', 'cafe-beta', 'Cafe Beta', 'active', ?, ?)").run(BETA_PHONE, BETA_PIN);
    dish = db.prepare("SELECT id FROM menu_items WHERE cafe_id = 'townside' AND available = 1 AND price > 0 AND id != 999999 ORDER BY id LIMIT 1").get().id;
    db.close();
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
    const B = {}; const ids = {};
    {
      const db = new Database(TMP_DB);
      const addBranch = (cafe, name, code, primary) => db.prepare("INSERT INTO branches (cafe_id, name, code, city, is_primary, status) VALUES (?, ?, ?, '', ?, 'active')").run(cafe, name, code, primary ? 1 : 0).lastInsertRowid;
      B.main = (db.prepare("SELECT id FROM branches WHERE cafe_id = 'townside' AND is_primary = 1 AND status = 'active'").get() || {}).id || addBranch('townside', 'Main', 'MAIN', true);
      B.north = addBranch('townside', 'North', 'NORTH', false);
      B.south = addBranch('townside', 'South', 'SOUTH', false);
      B.beta = addBranch('cafe-beta', 'Beta Main', 'BMAIN', true);
      const add = (name, email, role) => db.prepare("INSERT INTO users (name, email, password, role, cafe_id) VALUES (?, ?, ?, ?, 'townside')").run(name, email, security.hashSecret(PW), role).lastInsertRowid;
      ids.one = add('One Branch Cashier', 'one@branch.test', 'cashier');
      ids.two = add('Two Branch Cashier', 'two@branch.test', 'cashier');
      ids.legacy = db.prepare("INSERT INTO users (name, email, password, role, cafe_id, branch_id) VALUES ('Legacy North', 'legacy@branch.test', ?, 'cashier', 'townside', ?)").run(security.hashSecret(PW), B.north).lastInsertRowid;
      ids.staff = db.prepare("INSERT INTO staff (name, role, phone, passcode, cafe_id, status) VALUES ('South Waiter', 'Waiter', '9000000174', '7394', 'townside', 'active')").run().lastInsertRowid;
      db.close();
    }
    const login = async (email) => {
      const r = await req('POST', '/api/auth/login', { body: { email, password: PW } });
      assert.strictEqual(r.status, 200, `${email}: ${r.text.slice(0, 200)}`);
      return r.json;
    };
    const pinLogin = async (phone, passcode) => {
      const r = await req('POST', '/api/auth/verify-master-passcode', { body: { phone, passcode } });
      assert.strictEqual(r.status, 200, `${phone}: ${r.text.slice(0, 200)}`);
      return r.json;
    };
    const town = (await pinLogin('7696639192', TOWN_PIN)).token;
    const beta = (await pinLogin(BETA_PHONE, BETA_PIN)).token;
    const one = await login('one@branch.test');
    const two = await login('two@branch.test');
    const staffSess = await pinLogin('9000000174', '7394'); // creates the staff membership

    const list = async () => {
      const r = await req('GET', '/api/memberships', { token: town });
      assert.strictEqual(r.status, 200, r.text.slice(0, 200));
      return r.json.memberships;
    };
    const memOf = async (pred) => (await list()).find(pred);
    const setBranches = (tok, id, body) => req('PUT', `/api/memberships/${id}/branches`, { token: tok, body });
    const order = (tok, branch) => req('POST', '/api/orders', { token: tok, branch, body: { type: 'takeaway', items: [{ menu_item_id: dish, qty: 1 }], tax: 0 } });
    const orderBranch = (id) => { const db = new Database(TMP_DB, { readonly: true }); try { return db.prepare('SELECT branch_id FROM orders WHERE id = ?').get(id).branch_id; } finally { db.close(); } };
    const orderId = (r) => r.json.id || r.json.order?.id || r.json.order_id;

    await test('owner lists memberships (accounts and staff) and sets branches', async () => {
      const ms = await list();
      const m1 = ms.find(m => m.user_id === ids.one);
      const ms1 = ms.find(m => m.staff_id === ids.staff);
      assert.ok(m1 && ms1, 'membership missing');
      assert.strictEqual(m1.kind, 'account');
      assert.strictEqual(ms1.kind, 'staff');
      assert.strictEqual(m1.all_branches, true);
      assert.strictEqual((await setBranches(town, m1.id, { branch_ids: [B.north] })).status, 200);
      assert.strictEqual((await setBranches(town, ms.find(m => m.user_id === ids.two).id, { branch_ids: [B.north, B.south] })).status, 200);
      assert.strictEqual((await setBranches(town, ms1.id, { branch_ids: [B.south] })).status, 200);
      assert.deepStrictEqual((await memOf(m => m.user_id === ids.one)).branch_ids, [B.north]);
    });

    await test('one-branch cashier is locked to it (switcher, other branch, writes, row access)', async () => {
      const ctx = await req('GET', '/api/branches/context', { token: one.token });
      assert.strictEqual(ctx.status, 200, ctx.text);
      assert.deepStrictEqual(ctx.json.branches.map(b => b.id), [B.north]);
      assert.strictEqual(ctx.json.locked, true);
      assert.strictEqual(ctx.json.can_switch, false);
      assert.strictEqual((await req('GET', '/api/orders', { token: one.token, branch: B.south })).status, 403);
      const o = await order(one.token);
      assert.ok([200, 201].includes(o.status), o.text.slice(0, 200));
      assert.strictEqual(orderBranch(orderId(o)), B.north);
      const ownerOrder = await order(town, B.main);
      assert.ok([200, 201].includes(ownerOrder.status), ownerOrder.text.slice(0, 200));
      assert.strictEqual((await req('GET', `/api/orders/${orderId(ownerOrder)}`, { token: one.token })).status, 404);
    });

    await test('two-branch cashier switches between their two branches only', async () => {
      const ctx = await req('GET', '/api/branches/context', { token: two.token });
      assert.deepStrictEqual(ctx.json.branches.map(b => b.id).sort((a, b) => a - b), [B.north, B.south].sort((a, b) => a - b));
      assert.strictEqual(ctx.json.can_switch, true);
      const o = await order(two.token, B.south);
      assert.strictEqual(orderBranch(orderId(o)), B.south);
      const o2 = await order(two.token, B.north);
      assert.strictEqual(orderBranch(orderId(o2)), B.north);
      assert.strictEqual((await order(two.token, B.main)).status, 403);
      assert.strictEqual((await req('GET', `/api/orders/${orderId(o)}`, { token: two.token, branch: B.north })).status, 200, 'own other-branch row hidden');
    });

    await test('staff PIN session follows the staff membership branch', async () => {
      const ctx = await req('GET', '/api/branches/context', { token: staffSess.token });
      assert.deepStrictEqual(ctx.json.branches.map(b => b.id), [B.south]);
      const o = await order(staffSess.token);
      assert.ok([200, 201].includes(o.status), o.text.slice(0, 200));
      assert.strictEqual(orderBranch(orderId(o)), B.south);
    });

    await test('a branch change applies at once, without signing out', async () => {
      const m1 = await memOf(m => m.user_id === ids.one);
      assert.strictEqual((await setBranches(town, m1.id, { all_branches: true })).status, 200);
      const ctx = await req('GET', '/api/branches/context', { token: one.token });
      assert.strictEqual(ctx.json.locked, false);
      assert.ok(ctx.json.branches.length >= 3);
      assert.strictEqual((await setBranches(town, m1.id, { branch_ids: [B.south] })).status, 200);
      assert.strictEqual((await req('GET', '/api/orders', { token: one.token, branch: B.north })).status, 403);
      assert.strictEqual((await req('GET', '/api/orders', { token: one.token, branch: B.south })).status, 200);
    });

    await test('guard rails: other business branch, other business, cashier, bad body', async () => {
      const m1 = await memOf(m => m.user_id === ids.one);
      assert.strictEqual((await setBranches(town, m1.id, { branch_ids: [B.beta] })).status, 400);
      assert.strictEqual((await setBranches(town, m1.id, {})).status, 400);
      assert.strictEqual((await setBranches(beta, m1.id, { all_branches: true })).status, 404);
      assert.strictEqual((await setBranches(one.token, m1.id, { all_branches: true })).status, 403);
      const bl = await req('GET', '/api/memberships', { token: beta });
      assert.strictEqual(bl.status, 200);
      assert.ok(!bl.json.memberships.some(m => m.user_id === ids.one), 'beta sees townside membership');
    });

    await test('a paused membership stops the open session at once', async () => {
      const m2 = await memOf(m => m.user_id === ids.two);
      const db = new Database(TMP_DB);
      try { db.prepare("UPDATE memberships SET status = 'suspended' WHERE id = ?").run(m2.id); } finally { db.close(); }
      const r = await req('GET', '/api/orders', { token: two.token });
      assert.strictEqual(r.status, 401, r.text.slice(0, 200));
      assert.strictEqual(r.json.code, 'MEMBERSHIP_INACTIVE');
      assert.strictEqual((await req('POST', '/api/auth/login', { body: { email: 'two@branch.test', password: PW } })).status, 403);
    });

    await test('an account added the old way (users.branch_id) is locked to that branch at first sign-in', async () => {
      const l = await login('legacy@branch.test');
      const ctx = await req('GET', '/api/branches/context', { token: l.token });
      assert.strictEqual(ctx.json.locked, true);
      assert.deepStrictEqual(ctx.json.branches.map(b => b.id), [B.north]);
    });

    await test('owner still sees every branch and the change is audited', async () => {
      const ctx = await req('GET', '/api/branches/context', { token: town });
      assert.strictEqual(ctx.json.locked, false);
      for (const b of [B.main, B.north, B.south]) assert.ok(ctx.json.branches.some(x => x.id === b));
      assert.ok(!ctx.json.branches.some(x => x.id === B.beta));
      const db = new Database(TMP_DB, { readonly: true });
      try { assert.ok(db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'MEMBERSHIP_BRANCHES' AND cafe_id = 'townside'").get().n >= 4); } finally { db.close(); }
    });
  } finally {
    child.kill('SIGTERM');
    await new Promise(r => setTimeout(r, 300));
    fs.rmSync(WORK, { recursive: true, force: true });
  }
  console.log(`\nPhase 1.5 branch access: ${passed} passed, ${failed} failed`);
  if (failed) { console.log(logs.split('\n').filter(l => /error|❌/i.test(l)).slice(-20).join('\n')); process.exit(1); }
}

main().catch(e => { console.error(e); process.exit(1); });
