'use strict';

/**
 * FoodFlow — Phase 1 task 1.3: roles and permissions as data.
 *   node scripts/test_phase1_roles.js
 *
 * - Migration 002 seeds the system roles exactly as the fallback matrix in security.js (nothing changes on day one,
 *   except manager loses 'backup' and the new branch_manager / waiter roles).
 * - A waiter can see and create orders, but cannot take payments, refund, cancel or void; a cashier still can.
 * - A staff member whose role is typed "Waiter" in the staff list gets the waiter role at passcode sign-in.
 * - The owner can list roles, create a business role, and change a system role for their business only;
 *   the change takes effect at once for that business and not for another business.
 * - Guard rails: 'owner'/'superadmin' cannot be changed, platform-only and unknown permissions are refused,
 *   a role still in use cannot be deleted, a non-owner cannot grant permissions they lack or make an owner,
 *   kitchen staff cannot read roles, another business cannot see or delete this business's roles.
 * - Changing a team member's role signs out their existing sessions.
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
const mig002 = require(path.join(ROOT, 'backend', 'migrations', '002_roles_permissions.js'));

const PORT = 5134;
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'foodflow-roles-test-'));
const TMP_DB = path.join(WORK, 'test.db');
const TOWN_PIN = '482913';
const BETA_PHONE = '9000000143';
const BETA_PIN = '615283';
const PW = 'Roles#Test#2026';

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`✅ PASS: ${name}`); }
  catch (e) { failed++; console.error(`❌ FAIL: ${name}\n   -> ${e.message}`); }
}
function req(method, p, { body, token, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;
    const h = { ...headers };
    if (payload) { h['Content-Type'] = 'application/json'; h['Content-Length'] = Buffer.byteLength(payload); }
    if (token) h.Authorization = `Bearer ${token}`;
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
  let townDish, betaDish;
  {
    const pre = new Database(TMP_DB);
    pre.prepare("UPDATE cafes SET manager_passcode = ? WHERE id = 'townside'").run(TOWN_PIN);
    pre.prepare("INSERT INTO cafes (id, slug, name, status, phone, manager_passcode) VALUES ('cafe-beta', 'cafe-beta', 'Cafe Beta', 'active', ?, ?)").run(BETA_PHONE, BETA_PIN);
    townDish = pre.prepare("SELECT id FROM menu_items WHERE cafe_id = 'townside' AND available = 1 AND price > 0 AND id != 999999 ORDER BY id LIMIT 1").get().id;
    const cat = pre.prepare("INSERT INTO categories (cafe_id, name, slug, icon, active, sort_order) VALUES ('cafe-beta', 'Beta Mains', 'beta-mains', 'x', 1, 1)").run().lastInsertRowid;
    betaDish = pre.prepare("INSERT INTO menu_items (cafe_id, category_id, name, price, cost, veg, available) VALUES ('cafe-beta', ?, 'Beta Dosa', 120, 40, 1, 1)").run(cat).lastInsertRowid;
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
    const ids = {};
    {
      // users gets its cafe_id column at start-up, so team members are added once the server is up
      const db = new Database(TMP_DB);
      const add = (name, email, role, cafe) => db.prepare('INSERT INTO users (name, email, password, role, cafe_id) VALUES (?, ?, ?, ?, ?)')
        .run(name, email, security.hashSecret(PW), role, cafe).lastInsertRowid;
      ids.waiter = add('Town Waiter', 'waiter@roles.test', 'waiter', 'townside');
      ids.cashier = add('Town Cashier', 'cashier@roles.test', 'cashier', 'townside');
      ids.kitchen = add('Town Kitchen', 'kitchen@roles.test', 'kitchen', 'townside');
      ids.mgr = add('Town Manager', 'mgr@roles.test', 'manager', 'townside');
      ids.betaWaiter = add('Beta Waiter', 'waiter@beta.roles.test', 'waiter', 'cafe-beta');
      db.prepare("INSERT INTO staff (name, role, phone, passcode, cafe_id, status) VALUES ('Staff Waiter', 'Waiter', '9000000144', '7391', 'townside', 'active')").run();
      db.close();
    }
    const login = async (email) => {
      const r = await req('POST', '/api/auth/login', { body: { email, password: PW } });
      assert.strictEqual(r.status, 200, `${email}: ${r.text.slice(0, 200)}`);
      return r.json.token;
    };
    const pinLogin = async (phone, passcode) => {
      const r = await req('POST', '/api/auth/verify-master-passcode', { body: { phone, passcode } });
      assert.strictEqual(r.status, 200, `${phone}: ${r.text.slice(0, 200)}`);
      return r.json;
    };
    const town = (await pinLogin('7696639192', TOWN_PIN)).token;
    const beta = (await pinLogin(BETA_PHONE, BETA_PIN)).token;
    let waiter = await login('waiter@roles.test');
    const cashier = await login('cashier@roles.test');
    const kitchen = await login('kitchen@roles.test');
    const mgr = await login('mgr@roles.test');
    const betaWaiter = await login('waiter@beta.roles.test');
    const order = (tok, dish, extra = {}) => req('POST', '/api/orders', { token: tok, body: { type: 'takeaway', items: [{ menu_item_id: dish, qty: 1 }], tax: 0, ...extra } });

    await test('migration 002 is recorded and seeds every system role exactly like the fallback matrix', async () => {
      const db = new Database(TMP_DB, { readonly: true });
      try {
        assert.ok(db.prepare("SELECT 1 FROM schema_migrations WHERE id = '002_roles_permissions'").get(), '002 not recorded');
        for (const [key, , , , perms] of mig002.ROLES) {
          const role = db.prepare('SELECT id FROM roles WHERE cafe_id IS NULL AND key = ?').get(key);
          assert.ok(role, `system role ${key} missing`);
          const got = db.prepare('SELECT permission_key FROM role_permissions WHERE role_id = ?').all(role.id).map(r => r.permission_key).sort();
          assert.deepStrictEqual(got, [...perms].sort(), `${key} seed differs from migration`);
          assert.deepStrictEqual(got, [...security.ROLE_PERMISSIONS[key]].sort(), `${key} seed differs from fallback matrix`);
        }
        const mgrPerms = db.prepare("SELECT permission_key FROM role_permissions rp JOIN roles r ON r.id = rp.role_id WHERE r.cafe_id IS NULL AND r.key = 'manager'").all().map(r => r.permission_key);
        assert.ok(!mgrPerms.includes('backup'), 'manager still has backup');
        assert.strictEqual(db.prepare("SELECT platform_only FROM permissions WHERE key = 'backup'").get().platform_only, 1);
      } finally { db.close(); }
    });

    let waiterOrder;
    await test('waiter can see orders and create an unpaid order', async () => {
      assert.strictEqual((await req('GET', '/api/orders', { token: waiter })).status, 200);
      const r = await order(waiter, townDish);
      assert.ok(r.status === 200 || r.status === 201, r.text.slice(0, 200));
      waiterOrder = r.json.id || r.json.order?.id || r.json.order_id;
      assert.ok(waiterOrder, 'no order id in ' + r.text.slice(0, 200));
    });

    await test('waiter cannot take payments, refund, cancel or void', async () => {
      const paid = await order(waiter, townDish, { amount_paid: 50, payment_method: 'cash' });
      assert.strictEqual(paid.status, 403, 'paid order: ' + paid.text.slice(0, 200));
      assert.strictEqual((await req('POST', '/api/payments', { token: waiter, body: { order_id: waiterOrder, amount: 10, method: 'cash' } })).status, 403);
      assert.strictEqual((await req('POST', '/api/refunds', { token: waiter, body: { order_id: waiterOrder, amount: 10, reason: 't' } })).status, 403);
      assert.strictEqual((await req('POST', `/api/orders/${waiterOrder}/cancel`, { token: waiter, body: { reason: 't' } })).status, 403);
      assert.strictEqual((await req('PUT', `/api/orders/${waiterOrder}`, { token: waiter, body: { status: 'voided' } })).status, 403);
      assert.strictEqual((await req('PUT', `/api/orders/${waiterOrder}`, { token: waiter, body: { amount_paid: 999 } })).status, 403);
      assert.strictEqual((await req('GET', '/api/reports/sales', { token: waiter })).status, 403, 'waiter reached reports');
    });

    await test('cashier still takes payments', async () => {
      const r = await order(cashier, townDish, { amount_paid: 1000, payment_method: 'cash' });
      assert.ok(r.status === 200 || r.status === 201, r.text.slice(0, 200));
      const pay = await req('POST', '/api/payments', { token: cashier, body: { order_id: waiterOrder, amount: 1, method: 'cash' } });
      assert.notStrictEqual(pay.status, 403, pay.text.slice(0, 200));
    });

    await test('staff typed "Waiter" in the staff list signs in with the waiter role', async () => {
      const s = await pinLogin('9000000144', '7391');
      assert.strictEqual(s.user.role, 'waiter');
      assert.strictEqual((await order(s.token, townDish, { amount_paid: 50 })).status, 403);
    });

    await test('owner lists roles and the permission catalog (no platform-only keys); kitchen and manager cannot', async () => {
      const r = await req('GET', '/api/roles', { token: town });
      assert.strictEqual(r.status, 200, r.text.slice(0, 200));
      const keys = r.json.roles.map(x => x.key);
      for (const k of ['owner', 'manager', 'branch_manager', 'cashier', 'waiter', 'kitchen', 'inventory']) assert.ok(keys.includes(k), `missing ${k}`);
      assert.ok(!r.json.permissions.some(p => p.key === 'backup'), 'backup offered to business');
      assert.ok(r.json.permissions.some(p => p.key === 'orders:payment'));
      assert.strictEqual((await req('GET', '/api/roles', { token: kitchen })).status, 403);
      assert.strictEqual((await req('POST', '/api/roles', { token: mgr, body: { key: 'x_role', name: 'X', permissions: [] } })).status, 403);
    });

    await test('guard rails: owner/superadmin locked, platform-only and unknown permissions refused, bad key refused', async () => {
      assert.strictEqual((await req('PUT', '/api/roles/owner', { token: town, body: { permissions: ['pos'] } })).status, 403);
      assert.strictEqual((await req('POST', '/api/roles', { token: town, body: { key: 'superadmin', name: 'Sneaky', permissions: [] } })).status, 403);
      assert.strictEqual((await req('POST', '/api/roles', { token: town, body: { key: 'bk', name: 'Backup', permissions: ['backup'] } })).status, 400);
      assert.strictEqual((await req('POST', '/api/roles', { token: town, body: { key: 'odd', name: 'Odd', permissions: ['launch_rockets'] } })).status, 400);
      assert.strictEqual((await req('POST', '/api/roles', { token: town, body: { key: 'Bad Key!', name: 'Bad', permissions: [] } })).status, 400);
      assert.strictEqual((await req('PUT', '/api/roles/nobody_has_this', { token: town, body: { name: 'N' } })).status, 404);
    });

    await test('owner changes the waiter role for Townside only; takes effect at once', async () => {
      assert.ok([200, 201].includes((await req('POST', '/api/customers', { token: waiter, body: { name: 'Walk In A', phone: '9000000151' } })).status));
      const r = await req('PUT', '/api/roles/waiter', { token: town, body: { permissions: ['pos', 'orders:read', 'orders:write', 'menu:read', 'categories:read'] } });
      assert.strictEqual(r.status, 201, r.text.slice(0, 200));
      assert.strictEqual(r.json.role.business_role, true);
      assert.strictEqual((await req('POST', '/api/customers', { token: waiter, body: { name: 'Walk In B', phone: '9000000152' } })).status, 403);
      // Cafe Beta's waiter still uses the system role
      assert.ok([200, 201].includes((await req('POST', '/api/customers', { token: betaWaiter, body: { name: 'Beta Guest', phone: '9000000153' } })).status));
      const listed = (await req('GET', '/api/roles', { token: town })).json.roles.filter(x => x.key === 'waiter');
      assert.ok(listed.some(x => x.overridden) && listed.some(x => x.business_role), 'override not shown');
      // deleting the business copy brings back the system role
      const d = await req('DELETE', '/api/roles/waiter', { token: town });
      assert.strictEqual(d.status, 200, d.text);
      assert.strictEqual(d.json.reverted_to_system_role, true);
      assert.ok([200, 201].includes((await req('POST', '/api/customers', { token: waiter, body: { name: 'Walk In C', phone: '9000000154' } })).status));
    });

    await test('owner creates a business role, assigns it, and cannot delete it while in use', async () => {
      const c = await req('POST', '/api/roles', { token: town, body: { key: 'senior_waiter', name: 'Senior Waiter', scope: 'branch', permissions: ['pos', 'orders:read', 'orders:write', 'orders:payment', 'menu:read'] } });
      assert.strictEqual(c.status, 201, c.text.slice(0, 200));
      assert.strictEqual((await req('POST', '/api/roles', { token: town, body: { key: 'senior_waiter', name: 'Again', permissions: [] } })).status, 409);
      const a = await req('PUT', `/api/team/${ids.cashier}/role`, { token: town, body: { role: 'senior_waiter' } });
      assert.strictEqual(a.status, 200, a.text);
      assert.strictEqual((await req('DELETE', '/api/roles/senior_waiter', { token: town })).status, 409);
      // Cafe Beta cannot use, see or delete Townside's role
      assert.strictEqual((await req('PUT', `/api/team/${ids.betaWaiter}/role`, { token: beta, body: { role: 'senior_waiter' } })).status, 400);
      const bl = await req('GET', '/api/roles', { token: beta });
      assert.strictEqual(bl.status, 200);
      assert.ok(!bl.json.roles.some(x => x.key === 'senior_waiter'), 'beta sees townside role');
      assert.strictEqual((await req('DELETE', '/api/roles/senior_waiter', { token: beta })).status, 404);
      const forged = await req('GET', '/api/roles', { token: beta, headers: { 'X-Cafe-Id': 'townside' } });
      assert.ok(forged.status !== 200 || !forged.json.roles.some(x => x.key === 'senior_waiter'), 'forged X-Cafe-Id read townside roles');
    });

    await test('changing a role signs the person out; a non-owner cannot make an owner or grant what they lack', async () => {
      const r = await req('PUT', `/api/team/${ids.waiter}/role`, { token: town, body: { role: 'cashier' } });
      assert.strictEqual(r.status, 200, r.text);
      assert.ok(r.json.sessions_signed_out >= 1, 'no session revoked');
      assert.strictEqual((await req('GET', '/api/orders', { token: waiter })).status, 401);
      assert.strictEqual((await req('PUT', `/api/team/${ids.waiter}/role`, { token: town, body: { role: 'superadmin' } })).status, 400);
      // an HR role with 'users' + 'roles' but no 'salary'
      assert.strictEqual((await req('POST', '/api/roles', { token: town, body: { key: 'hr', name: 'HR', permissions: ['users', 'roles', 'staff:read'] } })).status, 201);
      assert.strictEqual((await req('PUT', `/api/team/${ids.mgr}/role`, { token: town, body: { role: 'hr' } })).status, 200);
      const hr = await login('mgr@roles.test');
      assert.strictEqual((await req('PUT', `/api/team/${ids.waiter}/role`, { token: hr, body: { role: 'owner' } })).status, 403);
      assert.strictEqual((await req('POST', '/api/team/invite', { token: hr, body: { email: 'new.owner@roles.test', role: 'owner' } })).status, 403);
      assert.strictEqual((await req('POST', '/api/roles', { token: hr, body: { key: 'payroll', name: 'Payroll', permissions: ['salary'] } })).status, 403);
      assert.strictEqual((await req('POST', '/api/roles', { token: hr, body: { key: 'viewer', name: 'Viewer', permissions: ['staff:read'] } })).status, 201);
    });

    await test('role changes are written to the business audit log', async () => {
      const db = new Database(TMP_DB, { readonly: true });
      try {
        const rows = db.prepare("SELECT cafe_id, action FROM audit_log WHERE entity_type = 'role'").all();
        assert.ok(rows.some(r => r.action === 'ROLE_CREATE' && r.cafe_id === 'townside'), 'no ROLE_CREATE');
        assert.ok(rows.some(r => r.action === 'ROLE_DELETE'), 'no ROLE_DELETE');
      } finally { db.close(); }
    });
  } finally {
    child.kill('SIGTERM');
    await new Promise(r => setTimeout(r, 300));
    fs.rmSync(WORK, { recursive: true, force: true });
  }
  console.log(`\nPhase 1.3 roles: ${passed} passed, ${failed} failed`);
  if (failed) { console.log(logs.split('\n').filter(l => /error|❌/i.test(l)).slice(-20).join('\n')); process.exit(1); }
}

main().catch(e => { console.error(e); process.exit(1); });
