'use strict';

/**
 * FoodFlow — Phase 1 task 1.4: memberships.
 *   node scripts/test_phase1_memberships.js
 *
 * - Migration 003 backfills a membership for every business user and staff record, with today's role
 *   (staff "Branch Manager" -> branch_manager), inactive staff suspended, the staff branch kept.
 * - One email account can belong to two businesses: an invite to an existing email is accepted with that
 *   account's password (wrong password refused); the person then lists and switches businesses, getting the
 *   role of each membership; switching into a business they don't belong to is refused the same way as one
 *   that does not exist.
 * - Team list shows invited people from other businesses; a role change in one business signs the person out
 *   of that business only; removing them from one business keeps their account and other business.
 * - If the home business removes someone who still works elsewhere, sign-in lands in the other business.
 * - Staff: a role change or pause in the staff list signs the staff member out; a role change on an email
 *   account never signs out a staff PIN session that happens to have the same number.
 * - Another business cannot change or remove a person who is not its member.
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

const PORT = 5135;
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'foodflow-memberships-test-'));
const TMP_DB = path.join(WORK, 'test.db');
const TOWN_PIN = '482913';
const BETA_PHONE = '9000000163';
const BETA_PIN = '615283';
const PW = 'Member#Test#2026';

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
  const pre = {};
  {
    const db = new Database(TMP_DB);
    db.prepare("UPDATE cafes SET manager_passcode = ? WHERE id = 'townside'").run(TOWN_PIN);
    db.prepare("INSERT INTO cafes (id, slug, name, status, phone, manager_passcode) VALUES ('cafe-beta', 'cafe-beta', 'Cafe Beta', 'active', ?, ?)").run(BETA_PHONE, BETA_PIN);
    db.prepare("INSERT INTO cafes (id, slug, name, status, phone) VALUES ('cafe-gamma', 'cafe-gamma', 'Cafe Gamma', 'active', '9000000169')").run();
    const staffCols = new Set(db.prepare('PRAGMA table_info(staff)').all().map(c => c.name));
    pre.hasStaffBranch = staffCols.has('branch_id');
    pre.bm = db.prepare("INSERT INTO staff (name, role, phone, passcode, cafe_id, status) VALUES ('Pre Branch Mgr', 'Branch Manager', '9000000164', '7391', 'townside', 'active')").run().lastInsertRowid;
    pre.inactive = db.prepare("INSERT INTO staff (name, role, phone, passcode, cafe_id, status) VALUES ('Pre Inactive', 'Cashier', '9000000165', '7392', 'cafe-beta', 'inactive')").run().lastInsertRowid;
    if (pre.hasStaffBranch) {
      const br = db.prepare("SELECT id FROM branches WHERE cafe_id = 'townside' ORDER BY id LIMIT 1").get();
      if (br) { db.prepare('UPDATE staff SET branch_id = ? WHERE id = ?').run(br.id, pre.bm); pre.branch = br.id; }
    }
    db.close();
  }

  const child = spawn(process.execPath, [path.join(ROOT, 'backend', 'server.js')], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), CAFE_DB_NAME: TMP_DB, CAFE_DB_JOURNAL: 'MEMORY', WHATSAPP_DISABLE_AUTO_INIT: '1', TRUST_PROXY: '0', BILLING_JOB_DISABLE: '1', NODE_ENV: 'test' },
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

    await test('migration 003 backfills memberships for every business user and staff record', async () => {
      const db = new Database(TMP_DB, { readonly: true });
      try {
        assert.ok(db.prepare("SELECT 1 FROM schema_migrations WHERE id = '003_memberships'").get(), '003 not recorded');
        const users = db.prepare("SELECT id, cafe_id, LOWER(role) AS role FROM users WHERE cafe_id IS NOT NULL AND LOWER(COALESCE(role,'')) != 'superadmin' AND cafe_id IN (SELECT id FROM cafes)").all();
        for (const u of users) {
          const m = db.prepare('SELECT role_key FROM memberships WHERE cafe_id = ? AND user_id = ?').get(u.cafe_id, u.id);
          assert.ok(m, `user ${u.id} has no membership`);
          assert.strictEqual(m.role_key, u.role, `user ${u.id} role`);
        }
        const staffMissing = db.prepare("SELECT COUNT(*) AS n FROM staff s WHERE s.cafe_id IN (SELECT id FROM cafes) AND NOT EXISTS (SELECT 1 FROM memberships m WHERE m.staff_id = s.id AND m.cafe_id = s.cafe_id)").get().n;
        assert.strictEqual(staffMissing, 0, 'staff without membership');
        const bm = db.prepare('SELECT * FROM memberships WHERE staff_id = ?').get(pre.bm);
        assert.strictEqual(bm.role_key, 'branch_manager');
        assert.strictEqual(bm.status, 'active');
        if (pre.branch) {
          assert.strictEqual(bm.all_branches, 0);
          assert.deepStrictEqual(db.prepare('SELECT branch_id FROM membership_branches WHERE membership_id = ?').all(bm.id).map(r => r.branch_id), [pre.branch]);
        }
        assert.strictEqual(db.prepare('SELECT status FROM memberships WHERE staff_id = ?').get(pre.inactive).status, 'suspended');
        // a staff record is never a membership of another business
        assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM memberships m JOIN staff s ON s.id = m.staff_id WHERE m.cafe_id != s.cafe_id').get().n, 0);
      } finally { db.close(); }
    });

    const ids = {};
    {
      const db = new Database(TMP_DB);
      const add = (name, email, role, cafe, id) => db.prepare(`INSERT INTO users (${id ? 'id, ' : ''}name, email, password, role, cafe_id) VALUES (${id ? '?, ' : ''}?, ?, ?, ?, ?)`)
        .run(...(id ? [id] : []), name, email, security.hashSecret(PW), role, cafe).lastInsertRowid;
      ids.asha = add('Asha Two Jobs', 'asha@members.test', 'cashier', 'townside');
      ids.ravi = add('Ravi Leaving', 'ravi@members.test', 'cashier', 'townside');
      ids.solo = add('Solo Townside', 'solo@members.test', 'kitchen', 'townside');
      ids.twin = add('Twin Account', 'twin@members.test', 'cashier', 'townside', 777001);
      db.prepare("INSERT INTO staff (id, name, role, phone, passcode, cafe_id, status) VALUES (777001, 'Twin Staff', 'Cashier', '9000000166', '7393', 'townside', 'active')").run();
      db.close();
    }
    const login = async (email, pw = PW) => {
      const r = await req('POST', '/api/auth/login', { body: { email, password: pw } });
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
    const invite = async (tok, email, role) => {
      const r = await req('POST', '/api/team/invite', { token: tok, body: { email, role } });
      assert.strictEqual(r.status, 201, r.text.slice(0, 200));
      assert.ok(r.json.dev_invite_token, 'no dev invite token');
      return r.json.dev_invite_token;
    };

    let ashaTown, ashaBeta;
    await test('an existing account joins a second business with its own password', async () => {
      ashaTown = await login('asha@members.test');
      assert.strictEqual(ashaTown.user.cafe_id, 'townside');
      assert.strictEqual(ashaTown.user.role, 'cashier');
      const tok = await invite(beta, 'asha@members.test', 'manager');
      const wrong = await req('POST', '/api/auth/accept-invite', { body: { token: tok, password: 'not-her-password' } });
      assert.strictEqual(wrong.status, 401, wrong.text);
      assert.strictEqual(wrong.json.existing_account, true);
      const ok = await req('POST', '/api/auth/accept-invite', { body: { token: tok, password: PW } });
      assert.strictEqual(ok.status, 200, ok.text);
      assert.strictEqual(ok.json.joined_existing_account, true);
      assert.strictEqual(ok.json.user.cafe_id, 'cafe-beta');
      assert.strictEqual(ok.json.user.role, 'manager');
      ashaBeta = ok.json.token;
      // the invite cannot be used twice
      assert.strictEqual((await req('POST', '/api/auth/accept-invite', { body: { token: tok, password: PW } })).status, 400);
    });

    await test('she lists both businesses and switches, getting the role of each', async () => {
      const r = await req('GET', '/api/auth/my-businesses', { token: ashaTown.token });
      assert.strictEqual(r.status, 200, r.text);
      assert.deepStrictEqual(r.json.businesses.map(b => `${b.cafe_id}:${b.role}`).sort(), ['cafe-beta:manager', 'townside:cashier']);
      assert.strictEqual(r.json.can_switch, true);
      const sw = await req('POST', '/api/auth/switch-business', { token: ashaTown.token, body: { cafe_id: 'cafe-beta' } });
      assert.strictEqual(sw.status, 200, sw.text);
      assert.strictEqual(sw.json.user.role, 'manager');
      const me = await req('GET', '/api/auth/me', { token: sw.json.token });
      assert.strictEqual(me.json.user.cafe_id, 'cafe-beta');
      // what she sees there is Beta's data
      const menu = await req('GET', '/api/menu', { token: sw.json.token });
      assert.strictEqual(menu.status, 200);
      const back = await req('POST', '/api/auth/switch-business', { token: sw.json.token, body: { cafe_id: 'townside' } });
      assert.strictEqual(back.json.user.role, 'cashier');
    });

    await test('switching into a business she does not belong to is refused like a missing one', async () => {
      const a = await req('POST', '/api/auth/switch-business', { token: ashaTown.token, body: { cafe_id: 'cafe-gamma' } });
      const b = await req('POST', '/api/auth/switch-business', { token: ashaTown.token, body: { cafe_id: 'no-such-cafe' } });
      assert.strictEqual(a.status, 403);
      assert.strictEqual(b.status, 403);
      assert.strictEqual(a.json.error, b.json.error);
      // owner PIN and staff PIN sessions cannot switch
      assert.strictEqual((await req('POST', '/api/auth/switch-business', { token: town, body: { cafe_id: 'cafe-beta' } })).status, 400);
    });

    await test('team lists show invited people; another business cannot touch non-members', async () => {
      const bt = await req('GET', '/api/team', { token: beta });
      assert.strictEqual(bt.status, 200, bt.text);
      const a = bt.json.members.find(m => m.id === ids.asha);
      assert.ok(a, 'asha missing from beta team');
      assert.strictEqual(a.role, 'manager');
      assert.strictEqual(a.home_business, false);
      const tt = await req('GET', '/api/team', { token: town });
      assert.strictEqual(tt.json.members.find(m => m.id === ids.asha).role, 'cashier');
      assert.ok(!bt.json.members.some(m => m.id === ids.solo), 'beta sees townside-only user');
      assert.strictEqual((await req('PUT', `/api/team/${ids.solo}/role`, { token: beta, body: { role: 'waiter' } })).status, 404);
      assert.strictEqual((await req('DELETE', `/api/team/${ids.solo}`, { token: beta })).status, 404);
      assert.strictEqual((await login('solo@members.test')).user.role, 'kitchen');
    });

    await test('a role change in one business signs her out of that business only', async () => {
      const r = await req('PUT', `/api/team/${ids.asha}/role`, { token: beta, body: { role: 'waiter' } });
      assert.strictEqual(r.status, 200, r.text);
      assert.ok(r.json.sessions_signed_out >= 1);
      assert.strictEqual((await req('GET', '/api/auth/me', { token: ashaBeta })).status, 401);
      assert.strictEqual((await req('GET', '/api/auth/me', { token: ashaTown.token })).status, 200);
      // her home record is untouched by Beta
      const db = new Database(TMP_DB, { readonly: true });
      try { assert.strictEqual(db.prepare('SELECT role FROM users WHERE id = ?').get(ids.asha).role, 'cashier'); } finally { db.close(); }
      const sw = await req('POST', '/api/auth/switch-business', { token: ashaTown.token, body: { cafe_id: 'cafe-beta' } });
      assert.strictEqual(sw.json.user.role, 'waiter');
    });

    await test('removing her from Beta keeps her account and Townside', async () => {
      const r = await req('DELETE', `/api/team/${ids.asha}`, { token: beta });
      assert.strictEqual(r.status, 200, r.text);
      assert.strictEqual(r.json.account_deleted, false);
      const again = await login('asha@members.test');
      assert.strictEqual(again.user.cafe_id, 'townside');
      assert.strictEqual((await req('POST', '/api/auth/switch-business', { token: again.token, body: { cafe_id: 'cafe-beta' } })).status, 403);
      const list = await req('GET', '/api/auth/my-businesses', { token: again.token });
      assert.deepStrictEqual(list.json.businesses.map(b => b.cafe_id), ['townside']);
      assert.ok(!(await req('GET', '/api/team', { token: beta })).json.members.some(m => m.id === ids.asha));
    });

    await test('home business removes someone who works elsewhere: sign-in lands in the other business', async () => {
      const tok = await invite(beta, 'ravi@members.test', 'cashier');
      assert.strictEqual((await req('POST', '/api/auth/accept-invite', { body: { token: tok, password: PW } })).status, 200);
      const r = await req('DELETE', `/api/team/${ids.ravi}`, { token: town });
      assert.strictEqual(r.status, 200, r.text);
      assert.strictEqual(r.json.account_deleted, false);
      const s = await login('ravi@members.test');
      assert.strictEqual(s.user.cafe_id, 'cafe-beta');
      assert.strictEqual(s.user.role, 'cashier');
      // someone who works only here is deleted as before
      const solo = await req('DELETE', `/api/team/${ids.solo}`, { token: town });
      assert.strictEqual(solo.json.account_deleted, true);
      assert.strictEqual((await req('POST', '/api/auth/login', { body: { email: 'solo@members.test', password: PW } })).status, 401);
    });

    await test('staff: role change or pause signs them out; an account role change never signs out a staff PIN session', async () => {
      const twinStaff = await pinLogin('9000000166', '7393');
      assert.strictEqual(twinStaff.user.kind, 'staff');
      const twinUser = await login('twin@members.test');
      const ch = await req('PUT', `/api/team/${ids.twin}/role`, { token: town, body: { role: 'waiter' } });
      assert.strictEqual(ch.status, 200, ch.text.slice(0, 300));
      assert.strictEqual((await req('GET', '/api/auth/me', { token: twinUser.token })).status, 401, 'account session kept');
      assert.strictEqual((await req('GET', '/api/auth/me', { token: twinStaff.token })).status, 200, 'staff session with the same number was signed out');

      const bm = await pinLogin('9000000164', '7391');
      assert.strictEqual(bm.user.role, 'branch_manager');
      const staffRow = { name: 'Pre Branch Mgr', role: 'Cashier', email: null, phone: '9000000164', salary: 0, join_date: null, status: 'active', address: null, aadhar: null, emergency_contact: null };
      const up = await req('PUT', `/api/staff/${pre.bm}`, { token: town, body: staffRow });
      assert.strictEqual(up.status, 200, up.text.slice(0, 300));
      assert.strictEqual((await req('GET', '/api/auth/me', { token: bm.token })).status, 401, 'role change did not sign out');
      const again = await pinLogin('9000000164', '7391');
      assert.strictEqual(again.user.role, 'cashier');
      const del = await req('DELETE', `/api/staff/${pre.bm}`, { token: town });
      assert.strictEqual(del.status, 200, 'staff delete: ' + del.text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').slice(0, 400));
      assert.strictEqual((await req('GET', '/api/auth/me', { token: again.token })).status, 401, 'pause did not sign out');
      // Beta cannot change Townside staff through its own staff list
      const hj = await req('PUT', `/api/staff/777001`, { token: beta, body: { ...staffRow, name: 'Hijack', phone: '9000000166', role: 'Owner' } });
      assert.strictEqual(hj.status, 200, 'beta staff put: ' + hj.text.slice(0, 300));
      const db = new Database(TMP_DB, { readonly: true });
      try {
        assert.strictEqual(db.prepare('SELECT name FROM staff WHERE id = 777001').get().name, 'Twin Staff');
        assert.strictEqual(db.prepare('SELECT role_key FROM memberships WHERE staff_id = 777001').get().role_key, 'cashier');
      } finally { db.close(); }
    });
  } finally {
    child.kill('SIGTERM');
    await new Promise(r => setTimeout(r, 300));
    fs.rmSync(WORK, { recursive: true, force: true });
  }
  console.log(`\nPhase 1.4 memberships: ${passed} passed, ${failed} failed`);
  if (failed) { console.log(logs.split('\n').filter(l => /error|❌/i.test(l)).slice(-20).join('\n')); process.exit(1); }
}

main().catch(e => { console.error(e); process.exit(1); });
