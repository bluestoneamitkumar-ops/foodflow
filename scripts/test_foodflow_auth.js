'use strict';

/**
 * FoodFlow — Super Admin separation, default-credential removal, MFA, lockout and session
 * revocation regression suite.
 *
 * Runs backend/server.js against a temporary COPY of backend/cafe.db (the real DB is opened
 * read-only and never modified).
 *
 *   node scripts/test_foodflow_auth.js
 */

const assert = require('assert');
const { testDbSource } = require('./lib/testDb');
const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const { spawn } = require('child_process');
const Database = require('better-sqlite3');

const ROOT = path.resolve(__dirname, '..');
const PORT = 5097;
const BASE = `http://127.0.0.1:${PORT}`;
const TMP_DB = path.join(os.tmpdir(), `foodflow_auth_test_${Date.now()}.db`);
const security = require(path.join(ROOT, 'backend', 'security.js'));
const totp = require(path.join(ROOT, 'backend', 'totp.js'));
const { createPlatformAdmin } = require(path.join(ROOT, 'backend', 'platform_admin.js'));

const OWNER_PHONE = '7696639192';
const SA_EMAIL = 'platform-admin@foodflow.test';
const SA_PASSWORD = 'Plat#Admin-Test-2026';
const LEGACY_TOKEN = 'legacy-superadmin-token-abcdefghijklmnop';

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`✅ PASS: ${name}`);
  } catch (err) {
    failed++;
    console.error(`❌ FAIL: ${name}\n   -> ${err.message}`);
  }
}

function req(method, urlPath, { headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(BASE + urlPath);
    const opts = { hostname: u.hostname, port: u.port, path: u.pathname + u.search, method, headers: { ...headers } };
    let payload = null;
    if (body !== null && body !== undefined) {
      payload = JSON.stringify(body);
      opts.headers['Content-Type'] = 'application/json';
      opts.headers['Content-Length'] = Buffer.byteLength(payload);
    }
    const r = http.request(opts, (res) => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch (_) { }
        resolve({ status: res.statusCode, text, json });
      });
    });
    r.on('error', reject);
    if (payload) r.write(payload);
    r.end();
  });
}
const auth = (t) => ({ Authorization: `Bearer ${t}` });

function startServer(extraEnv = {}) {
  const child = spawn(process.execPath, [path.join(ROOT, 'backend', 'server.js')], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), CAFE_DB_NAME: TMP_DB, CAFE_DB_JOURNAL: 'MEMORY', WHATSAPP_DISABLE_AUTO_INIT: '1', TRUST_PROXY: '0', NODE_ENV: 'test', ...extraEnv },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let logs = '';
  child.stdout.on('data', d => { logs += d; });
  child.stderr.on('data', d => { logs += d; });
  child.getLogs = () => logs;
  return child;
}

async function waitForServer(child, timeoutMs = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await req('GET', '/api/public/cafe-info');
      if (r.status === 200) return;
    } catch (_) { }
    await new Promise(r => setTimeout(r, 250));
  }
  throw new Error('Server did not start:\n' + child.getLogs().slice(-3000));
}

function stopServer(child) {
  return new Promise((resolve) => {
    if (!child || child.exitCode !== null) return resolve();
    child.once('exit', () => resolve());
    child.kill();
    setTimeout(resolve, 3000);
  });
}

async function main() {
  // 1. Isolated copy of the real data
  const src = new Database(testDbSource(), { readonly: true });
  await src.backup(TMP_DB);
  src.close();

  // 2. Seed: a platform admin, plus a legacy phone-based Super Admin session that must die
  {
    const pre = new Database(TMP_DB);
    createPlatformAdmin(pre, { email: SA_EMAIL, name: 'Test Platform Admin', password: SA_PASSWORD });
    const cols = pre.prepare('PRAGMA table_info(auth_sessions)').all().map(c => c.name);
    if (!cols.includes('token_hash')) {
      for (const c of ['id TEXT', 'token_hash TEXT', 'user_id INTEGER', 'cafe_id TEXT', 'role TEXT', 'user_agent TEXT', 'ip TEXT', 'revoked_at INTEGER', 'last_seen_at INTEGER']) {
        pre.exec(`ALTER TABLE auth_sessions ADD COLUMN ${c}`);
      }
    }
    const h = security.hashToken(LEGACY_TOKEN);
    pre.prepare(`INSERT INTO auth_sessions (token, id, token_hash, user_id, cafe_id, role, user_json, created_at, expires_at)
      VALUES (?, 'legacy-sa', ?, 1, 'townside', 'superadmin', ?, ?, ?)`)
      .run('h:' + h.slice(0, 32), h, JSON.stringify({ id: 1, name: 'Amit Kumar (Platform Creator)', role: 'superadmin', is_super_admin: true, phone: OWNER_PHONE, cafe_id: 'townside' }), Date.now(), Date.now() + 86400000);
    pre.close();
  }

  let child = startServer();
  try {
    await waitForServer(child);
    const db = new Database(TMP_DB);

    await test('Owner phone + old default passcode 9988 no longer signs in (and never as Super Admin)', async () => {
      const r = await req('POST', '/api/auth/verify-master-passcode', { body: { phone: OWNER_PHONE, passcode: '9988' } });
      assert.notStrictEqual(r.status, 200, `Expected rejection, got 200: ${r.text}`);
      assert(!(r.json && r.json.token), 'No session token may be issued');
      const cafe = db.prepare("SELECT manager_passcode_hash, passcode_reset_required FROM cafes WHERE id = 'townside'").get();
      assert.strictEqual(cafe.manager_passcode_hash, null, 'Default passcode hash must be removed');
      assert.strictEqual(cafe.passcode_reset_required, 1, 'Cafe must be flagged for passcode reset');
    });

    await test('Shipped default user passwords (admin123 etc.) are disabled', async () => {
      for (const [email, pw] of [['admin@townsidecafe.in', 'admin123'], ['cashier@townsidecafe.in', 'cashier123'], ['manager@townsidecafe.in', 'manager123']]) {
        const r = await req('POST', '/api/auth/login', { body: { email, password: pw } });
        assert.strictEqual(r.status, 401, `${email} default password should fail, got ${r.status}`);
      }
      const n = db.prepare("SELECT COUNT(*) n FROM users WHERE must_reset_password = 1 AND password LIKE '!disabled:%'").get().n;
      assert(n >= 5, `Expected the 5 legacy accounts disabled, got ${n}`);
    });

    await test('Pre-existing sessions are revoked when the security release goes live (incl. legacy Super Admin)', async () => {
      const me = await req('GET', '/api/auth/me', { headers: auth(LEGACY_TOKEN) });
      assert.strictEqual(me.status, 401, `Legacy Super Admin token must be rejected, got ${me.status}`);
      const m = await req('GET', '/api/master/overview', { headers: auth(LEGACY_TOKEN) });
      assert.strictEqual(m.status, 401, `Legacy token must not reach /api/master, got ${m.status}`);
      const live = db.prepare('SELECT COUNT(*) n FROM auth_sessions WHERE revoked_at IS NULL AND expires_at > ?').get(Date.now()).n;
      assert.strictEqual(live, 0, `All pre-release sessions must be revoked, ${live} still live`);
    });

    await test('A forged Super Admin session row without a platform account is rejected', async () => {
      const raw = 'forged-token-0123456789abcdefghij';
      const h = security.hashToken(raw);
      db.prepare(`INSERT INTO auth_sessions (token, id, token_hash, user_id, cafe_id, role, user_json, created_at, expires_at)
        VALUES (?, 'forged', ?, 1, 'townside', 'superadmin', ?, ?, ?)`)
        .run('h:' + h.slice(0, 32), h, JSON.stringify({ id: 1, role: 'superadmin', is_super_admin: true, cafe_id: 'townside' }), Date.now(), Date.now() + 3600000);
      const r = await req('GET', '/api/master/overview', { headers: auth(raw) });
      assert.strictEqual(r.status, 401, `Expected 401, got ${r.status}`);
    });

    await test('Code refuses to mint a Super Admin session outside the platform login', async () => {
      assert.throws(() => security.createSessionRecord(db, { user: { id: 9, name: 'x', role: 'superadmin', cafe_id: 'townside' } }), /Refusing/);
      assert.throws(() => security.createSessionRecord(db, { user: { id: 9, name: 'x', role: 'owner', is_super_admin: true, cafe_id: 'townside' } }), /Refusing/);
    });

    let ownerToken = null;
    await test('Owner signs in with a new strong passcode set by Super Admin flow; owner is not Super Admin', async () => {
      const newPin = 'Kq7-Townside';
      db.prepare("UPDATE cafes SET manager_passcode_hash = ?, passcode_reset_required = 0 WHERE id = 'townside'").run(security.hashSecret(newPin));
      const r = await req('POST', '/api/auth/verify-master-passcode', { body: { phone: OWNER_PHONE, passcode: newPin } });
      assert.strictEqual(r.status, 200, r.text);
      assert.strictEqual(r.json.user.role, 'owner');
      assert.strictEqual(r.json.user.is_super_admin, false);
      ownerToken = r.json.token;
      for (const p of ['/api/master/overview', '/api/platform/security/lockouts']) {
        const m = await req('GET', p, { headers: auth(ownerToken) });
        assert.strictEqual(m.status, 403, `${p}: owner must get 403, got ${m.status}`);
      }
      const create = await req('POST', '/api/master/cafes', { headers: auth(ownerToken), body: { name: 'Evil', phone: '9000000001' } });
      assert.strictEqual(create.status, 403, `Owner must not create tenants, got ${create.status}`);
    });

    await test('Weak passcodes are rejected; only the owner can change the master passcode', async () => {
      for (const weak of ['1234', '9988', '123456', '000000', '111111']) {
        const r = await req('POST', '/api/auth/change-passcode', { headers: auth(ownerToken), body: { new_passcode: weak } });
        assert.strictEqual(r.status, 400, `"${weak}" should be rejected, got ${r.status}`);
      }
      db.prepare("INSERT INTO users (name, email, password, role, cafe_id) VALUES ('Mgr Test', 'mgr.test@townside.test', ?, 'manager', 'townside')").run(security.hashSecret('Manager#Strong-99'));
      const lm = await req('POST', '/api/auth/login', { body: { email: 'mgr.test@townside.test', password: 'Manager#Strong-99' } });
      assert.strictEqual(lm.status, 200, lm.text);
      const r = await req('POST', '/api/auth/change-passcode', { headers: auth(lm.json.token), body: { new_passcode: 'Mgr-Takeover-77' } });
      assert.strictEqual(r.status, 403, `Manager must not change the owner passcode, got ${r.status}`);
    });

    await test('Old default passcode 9988 no longer unlocks in-app protected actions (settings + tenant JSON scrubbed)', async () => {
      const s = db.prepare('SELECT manager_passcode_hash FROM settings WHERE id = 1').get();
      assert(!s.manager_passcode_hash || !security.verifySecret('9988', s.manager_passcode_hash).valid, 'settings row still accepts 9988');
      const r = await req('POST', '/api/auth/verify-passcode', { headers: auth(ownerToken), body: { passcode: '9988', module: 'menu' } });
      assert(!(r.json && r.json.authorized), `9988 must not authorise in-app actions: ${r.text}`);
      const t = await req('POST', '/api/auth/transfer-rights', { headers: auth(ownerToken), body: { current_passcode: '9988', new_passcode: 'Hijack-Pass-77' } });
      assert.strictEqual(t.status, 403, `transfer-rights with 9988 must fail, got ${t.status}`);
    });

    await test('Account lockout: 5 wrong passcodes lock the account even for the right passcode, across IPs', async () => {
      const phone = OWNER_PHONE;
      for (let i = 0; i < 5; i++) {
        await req('POST', '/api/auth/verify-master-passcode', { headers: { 'X-Forwarded-For': `10.0.0.${i}` }, body: { phone, passcode: `Wrong-Pass-${i}` } });
      }
      const r = await req('POST', '/api/auth/verify-master-passcode', { headers: { 'X-Forwarded-For': '10.9.9.9' }, body: { phone, passcode: 'Kq7-Townside' } });
      assert.strictEqual(r.status, 423, `Expected 423 locked, got ${r.status}: ${r.text}`);
      const row = db.prepare("SELECT locked_until FROM auth_lockouts WHERE key = ?").get(`pin:${phone}`);
      assert(row && row.locked_until > Date.now(), 'Lock must be persisted in auth_lockouts');
    });

    let saToken = null;
    let saSecret = null;
    await test('Super Admin: password step requires MFA enrolment before any session is issued', async () => {
      const r = await req('POST', '/api/platform/auth/login', { body: { email: SA_EMAIL, password: SA_PASSWORD } });
      assert.strictEqual(r.status, 200, r.text);
      assert.strictEqual(r.json.mfa_setup_required, true);
      assert(!r.json.token, 'No session before MFA');
      assert(r.json.mfa_qr_data_url && r.json.mfa_qr_data_url.startsWith('data:image/png'), 'QR code expected');
      saSecret = r.json.mfa_secret;
      const bad = await req('POST', '/api/platform/auth/verify-mfa', { body: { challenge_token: r.json.challenge_token, code: '000000' } });
      assert.strictEqual(bad.status, 401);
      const ok = await req('POST', '/api/platform/auth/verify-mfa', { body: { challenge_token: r.json.challenge_token, code: totp.generateCode(saSecret) } });
      assert.strictEqual(ok.status, 200, ok.text);
      assert.strictEqual(ok.json.user.is_super_admin, true);
      saToken = ok.json.token;
      const enc = db.prepare('SELECT mfa_secret_enc, mfa_enabled FROM platform_admins WHERE email = ?').get(SA_EMAIL);
      assert.strictEqual(enc.mfa_enabled, 1);
      assert(enc.mfa_secret_enc.startsWith('gcm$') && !enc.mfa_secret_enc.includes(saSecret), 'MFA secret must be encrypted at rest');
    });

    await test('Super Admin session reaches platform endpoints and can switch tenants', async () => {
      const r = await req('GET', '/api/master/overview', { headers: auth(saToken) });
      assert.strictEqual(r.status, 200, r.text);
      const l = await req('GET', '/api/platform/security/lockouts', { headers: auth(saToken) });
      assert.strictEqual(l.status, 200);
      assert(l.json.lockouts.some(x => x.key === `pin:${OWNER_PHONE}`), 'Owner lock should be visible to Super Admin');
      const u = await req('POST', '/api/platform/security/unlock', { headers: auth(saToken), body: { key: `pin:${OWNER_PHONE}` } });
      assert.strictEqual(u.status, 200);
      const again = await req('POST', '/api/auth/verify-master-passcode', { body: { phone: OWNER_PHONE, passcode: 'Kq7-Townside' } });
      assert.strictEqual(again.status, 200, `Owner should sign in after unlock, got ${again.status}`);
    });

    await test('Super Admin: second login needs a fresh TOTP code (replayed code rejected)', async () => {
      const r = await req('POST', '/api/platform/auth/login', { body: { email: SA_EMAIL, password: SA_PASSWORD } });
      assert.strictEqual(r.json.mfa_required, true);
      const lastStep = db.prepare('SELECT mfa_last_step FROM platform_admins WHERE email = ?').get(SA_EMAIL).mfa_last_step;
      const replay = await req('POST', '/api/platform/auth/verify-mfa', { body: { challenge_token: r.json.challenge_token, code: require(path.join(ROOT, 'backend', 'totp.js')).generateCode(saSecret, lastStep * 30000) } });
      assert.strictEqual(replay.status, 401, `Replayed code must fail, got ${replay.status}`);
    });

    await test('Super Admin password lockout after 5 failures (per account, any IP)', async () => {
      db.prepare('DELETE FROM auth_lockouts WHERE key = ?').run(`platform:${SA_EMAIL}`);
      for (let i = 0; i < 5; i++) {
        await req('POST', '/api/platform/auth/login', { headers: { 'X-Forwarded-For': `172.16.0.${i}` }, body: { email: SA_EMAIL, password: `nope-${i}` } });
      }
      const r = await req('POST', '/api/platform/auth/login', { body: { email: SA_EMAIL, password: SA_PASSWORD } });
      assert.strictEqual(r.status, 423, `Expected locked, got ${r.status}`);
    });

    await test('Spoofed X-Forwarded-For cannot bypass the per-IP limiter when no proxy is trusted', async () => {
      let limited = false;
      for (let i = 0; i < 30; i++) {
        const r = await req('POST', '/api/platform/auth/login', { headers: { 'X-Forwarded-For': `203.0.113.${i}` }, body: { email: `nobody${i}@x.test`, password: 'whatever-123' } });
        if (r.status === 429) { limited = true; break; }
      }
      assert(limited, 'Per-IP limiter should trigger despite rotating X-Forwarded-For');
    });

    await test('Disabling a platform admin kills its live session immediately', async () => {
      const before = await req('GET', '/api/master/overview', { headers: auth(saToken) });
      assert.strictEqual(before.status, 200);
      db.prepare("UPDATE platform_admins SET status = 'disabled' WHERE email = ?").run(SA_EMAIL);
      const after = await req('GET', '/api/master/overview', { headers: auth(saToken) });
      assert.strictEqual(after.status, 401, `Expected 401 after disable, got ${after.status}`);
    });

    await test('No HTTP endpoint can create a platform admin', async () => {
      for (const p of ['/api/platform/admins', '/api/platform/auth/register', '/api/master/admins']) {
        const r = await req('POST', p, { headers: auth(ownerToken), body: { email: 'x@y.z', password: 'Aa1!aaaaaaaa' } });
        assert([401, 403, 404].includes(r.status), `${p} returned ${r.status}`);
      }
      const n = db.prepare('SELECT COUNT(*) n FROM platform_admins').get().n;
      assert.strictEqual(n, 1);
    });

    await test('Static hosting never serves the database, source or secrets', async () => {
      for (const p of ['/backend/cafe.db', '/backend/server.js', '/backend/platform_admin.js', '/.env', '/README_FOR_AI.md', '/scripts/create_super_admin.js', '/package.json']) {
        const r = await req('GET', p);
        assert([403, 404].includes(r.status), `${p} returned ${r.status}`);
      }
    });

    db.close();
  } finally {
    await stopServer(child);
  }

  // 3. Restart: lockouts and revocations survive a restart
  child = startServer();
  try {
    await waitForServer(child);
    await test('Locks survive a server restart', async () => {
      const r = await req('POST', '/api/platform/auth/login', { body: { email: SA_EMAIL, password: SA_PASSWORD } });
      assert([401, 423].includes(r.status), `Disabled/locked admin must not log in after restart, got ${r.status}`);
    });
  } finally {
    await stopServer(child);
  }

  try { fs.unlinkSync(TMP_DB); } catch (_) { }
  console.log(`\nFoodFlow Auth Suite Result: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
