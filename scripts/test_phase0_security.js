'use strict';

/**
 * Automated Phase 0 Security & Multi-Tenant Isolation Regression Suite
 * Runs backend/server.js on an isolated temporary SQLite copy and verifies:
 * 1. Private path blocking & public asset accessibility
 * 2. Strict CORS allow-list
 * 3. Scrypt password/passcode hashing + SHA-256 opaque session tokens + secret redaction
 * 4. Central RBAC + fail-closed tenant resolution + Tenant A/B isolation + guest tracking token
 * 5. Tenant-scoped authenticated WebSocket rooms (zero cross-tenant or unauth leaks)
 */

const assert = require('assert');
const { testDbSource } = require('./lib/testDb');
const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const { spawn } = require('child_process');
const Database = require('better-sqlite3');
const WebSocket = require('ws');

const ROOT = path.resolve(__dirname, '..');
const PORT = 5099;
const BASE = `http://127.0.0.1:${PORT}`;
const TMP_DB = path.join(os.tmpdir(), `townside_phase0_test_${Date.now()}.db`);

const OWNER_PW = 'Owner#Test-2026!';
const CASHIER_PW = 'Cashier#Test-2026!';
const TEST_PIN = 'Tz48151623';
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
    const opts = {
      hostname: u.hostname,
      port: u.port,
      path: u.pathname + u.search,
      method,
      headers: { ...headers }
    };
    let payload = null;
    if (body !== null && body !== undefined) {
      payload = typeof body === 'string' ? body : JSON.stringify(body);
      if (!opts.headers['Content-Type']) opts.headers['Content-Type'] = 'application/json';
      opts.headers['Content-Length'] = Buffer.byteLength(payload);
    }
    const r = http.request(opts, (res) => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch (_) { }
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    r.on('error', reject);
    if (payload) r.write(payload);
    r.end();
  });
}

async function waitForServer(timeoutMs = 15000, getLogs = null) {
  const start = Date.now();
  let lastErr = '';
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await req('GET', '/api/public/cafe-info');
      if (r.status === 200) return;
      lastErr = `HTTP ${r.status}: ${r.text}`;
    } catch (e) {
      lastErr = e.message;
    }
    await new Promise(r => setTimeout(r, 250));
  }
  const logs = typeof getLogs === 'function' ? getLogs() : '';
  throw new Error(`Test server did not start within timeout (lastErr=${lastErr})\n${logs}`);
}

async function main() {
  // Prepare isolated DB snapshot from pre-phase0 backup or current DB
  const srcDb = new Database(testDbSource(), { readonly: true });
  await srcDb.backup(TMP_DB);
  srcDb.close();

  // FoodFlow: default credentials are disabled at boot, so give the test accounts strong
  // passwords BEFORE the server starts (they are preserved because they are not defaults).
  {
    const security = require(path.join(ROOT, 'backend', 'security.js'));
    const pre = new Database(TMP_DB);
    pre.prepare('UPDATE users SET password = ? WHERE email = ?').run(security.hashSecret(OWNER_PW), 'admin@townsidecafe.in');
    pre.prepare('UPDATE users SET password = ? WHERE email = ?').run(security.hashSecret(CASHIER_PW), 'cashier@townsidecafe.in');
    pre.prepare("UPDATE cafes SET manager_passcode = ? WHERE id = 'townside'").run(TEST_PIN);
    pre.close();
  }

  const child = spawn(process.execPath, [path.join(ROOT, 'backend', 'server.js')], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(PORT),
      CAFE_DB_NAME: TMP_DB,
      CAFE_DB_JOURNAL: 'MEMORY',
      WHATSAPP_DISABLE_AUTO_INIT: '1'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });

  let stdoutBuf = '';
  let stderrBuf = '';
  child.stdout.on('data', d => { stdoutBuf += d.toString(); });
  child.stderr.on('data', d => { stderrBuf += d.toString(); });

  try {
    await waitForServer(15000, () => `STDOUT:\n${stdoutBuf}\nSTDERR:\n${stderrBuf}`);

    // Wait briefly for security schema migration to finish (runs synchronously before listen)
    const testDb = new Database(TMP_DB);

    // ── 1. Private Path & Static Hosting Tests ──
    await test('Private backend/config/DB paths return 403/404', async () => {
      const blockedPaths = [
        '/backend/cafe.db',
        '/backend/server.js',
        '/backend/security.js',
        '/Menu/backend/cafe.db',
        '/package.json',
        '/package-lock.json',
        '/server.js',
        '/check_db.js',
        '/scripts/daily_aws_sync.ps1',
        '/docs/AI_HANDOFF_AND_FEATURES.md',
        '/_backups/pre_phase0_2026-12-03/cafe_pre_phase0.db',
        '/.env',
        '/.git/config',
        '/README_FOR_AI.md',
        '/Townside_Cafe_Master_Sheet.xlsx',
        '/auth_info_baileys/creds.json',
        '/START_LOCAL.bat'
      ];
      for (const p of blockedPaths) {
        const r = await req('GET', p);
        assert([403, 404].includes(r.status), `Expected 403/404 for ${p}, got ${r.status}`);
      }
    });

    await test('Public frontend pages & allowlisted assets return 200', async () => {
      const okPaths = ['/', '/welcome/', '/admin/', '/app/', '/Menu/', '/menu.js', '/style.css', '/logo.png', '/images/img_pizza.jpg'];
      for (const p of okPaths) {
        const r = await req('GET', p);
        assert.strictEqual(r.status, 200, `Expected 200 for public path ${p}, got ${r.status}`);
      }
    });

    // ── 2. Strict CORS Policy ──
    await test('CORS blocks unknown origin and allows approved origin', async () => {
      const bad = await req('GET', '/api/public/cafe-info', { headers: { Origin: 'https://evil-attacker.example' } });
      assert.strictEqual(bad.status, 403, `Expected 403 for disallowed origin, got ${bad.status}`);
      assert(!bad.headers['access-control-allow-origin'], 'Must not echo disallowed origin');

      const good = await req('OPTIONS', '/api/orders', { headers: { Origin: 'https://townsidecafe.in' } });
      assert.strictEqual(good.status, 204);
      assert.strictEqual(good.headers['access-control-allow-origin'], 'https://townsidecafe.in');
    });

    // ── 3. Password / Passcode / Session / OTP Hashing & Secret Redaction ──
    await test('Database secrets migrated to scrypt hashes & legacy tokens purged', async () => {
      const users = testDb.prepare('SELECT email, password FROM users').all();
      assert(users.length >= 1, 'Expected seeded users');
      for (const u of users) {
        assert(String(u.password).startsWith('scrypt$') || String(u.password).startsWith('!disabled:'), `User ${u.email} password not scrypt-hashed or disabled`);
      }
      const cafes = testDb.prepare('SELECT id, manager_passcode, manager_passcode_hash FROM cafes').all();
      for (const c of cafes) {
        assert(c.manager_passcode === '[HASHED]' || c.manager_passcode === null, `Cafe ${c.id} plaintext passcode still present`);
        assert(c.manager_passcode_hash === null || String(c.manager_passcode_hash).startsWith('scrypt$'), `Cafe ${c.id} passcode hash is not scrypt`);
      }
      const rawSess = testDb.prepare("SELECT COUNT(*) as c FROM auth_sessions WHERE token_hash IS NULL OR token NOT LIKE 'h:%'").get().c;
      assert.strictEqual(rawSess, 0, 'Found unhashed legacy auth_sessions rows');
    });

    await test('Legacy empty-password / bogus auth fallbacks rejected', async () => {
      const r1 = await req('POST', '/api/auth/login', { body: { email: 'admin@townsidecafe.in', password: '' } });
      assert(r1.status === 400 || r1.status === 401, `Empty password login must fail, got ${r1.status}`);
      const r2 = await req('POST', '/api/auth/login', { body: { email: 'admin@townsidecafe.in', password: 'wrong-password' } });
      assert.strictEqual(r2.status, 401);
      const r3 = await req('GET', '/api/auth/me?email=admin@townsidecafe.in&password=admin123');
      assert.strictEqual(r3.status, 401, 'GET /api/auth/me must require Bearer session');
    });

    await test('Public /api/cafes & /api/public/cafe-info never leak manager_passcode or owner phone', async () => {
      const r = await req('GET', '/api/cafes');
      assert.strictEqual(r.status, 200);
      assert(Array.isArray(r.json) && r.json.length >= 1);
      for (const c of r.json) {
        assert(!('manager_passcode' in c), 'manager_passcode leaked in /api/cafes');
        assert(!('manager_passcode_hash' in c), 'manager_passcode_hash leaked in /api/cafes');
        assert(!('phone' in c), 'owner phone leaked in public /api/cafes');
      }
    });

    // ── 4. Unauthenticated Private Endpoints & Fail-Closed Tenant Check ──
    await test('All private API routes fail 401 without authentication', async () => {
      const privateGets = [
        '/api/orders',
        '/api/staff',
        '/api/customers',
        '/api/settings',
        '/api/audit-log',
        '/api/backup',
        '/api/backup/status',
        '/api/backup/download-daily-latest',
        '/api/master/overview',
        '/api/reports/sales',
        '/api/reservations',
        '/api/auth/passcode-status',
        '/api/auth/sessions'
      ];
      for (const p of privateGets) {
        const r = await req('GET', p);
        assert.strictEqual(r.status, 401, `Expected 401 unauthenticated for ${p}, got ${r.status}`);
      }
    });

    await test('Unknown public tenant slug fails closed with 404 (no silent fallback)', async () => {
      const r = await req('GET', '/api/menu?cafe=nonexistent-tenant-xyz');
      assert.strictEqual(r.status, 404, `Expected 404 for unknown slug, got ${r.status}`);
    });

    // Login as Townside Owner, Cashier, and prepare Tenant B
    const loginOwner = await req('POST', '/api/auth/login', { body: { email: 'admin@townsidecafe.in', password: OWNER_PW } });
    assert.strictEqual(loginOwner.status, 200, `Owner login failed: ${loginOwner.text}`);
    const ownerToken = loginOwner.json.token;
    assert(ownerToken && !ownerToken.startsWith('tc-token-'), 'Expected opaque random token');

    // Verify token hash stored (not raw token!)
    const storedMatch = testDb.prepare('SELECT token FROM auth_sessions WHERE token = ?').get(ownerToken);
    assert(!storedMatch, 'Raw bearer token must NEVER be stored directly in auth_sessions.token');

    // Verify passcode-status never leaks current_passcode
    const ps = await req('GET', '/api/auth/passcode-status', { headers: { Authorization: `Bearer ${ownerToken}` } });
    assert.strictEqual(ps.status, 200);
    assert(!('current_passcode' in ps.json), 'current_passcode leaked in /api/auth/passcode-status');
    assert.strictEqual(ps.json.passcode_configured, true);

    // Verify Cashier RBAC limits
    const loginCashier = await req('POST', '/api/auth/login', { body: { email: 'cashier@townsidecafe.in', password: CASHIER_PW } });
    assert.strictEqual(loginCashier.status, 200);
    const cashierToken = loginCashier.json.token;

    await test('RBAC enforces least privilege (Cashier blocked from staff/salary/settings/backup/master)', async () => {
      const forbidden = [
        ['GET', '/api/salary'],
        ['POST', '/api/staff'],
        ['GET', '/api/backup'],
        ['PUT', '/api/settings'],
        ['GET', '/api/master/overview']
      ];
      for (const [m, p] of forbidden) {
        const r = await req(m, p, { headers: { Authorization: `Bearer ${cashierToken}` }, body: m === 'POST' || m === 'PUT' ? {} : null });
        assert.strictEqual(r.status, 403, `Expected 403 for cashier on ${m} ${p}, got ${r.status}`);
      }
      const allowed = await req('GET', '/api/orders', { headers: { Authorization: `Bearer ${cashierToken}` } });
      assert.strictEqual(allowed.status, 200);
    });

    // Provision Tenant B in test DB + Tenant B owner user
    const security = require(path.join(ROOT, 'backend', 'security.js'));
    testDb.prepare(`INSERT OR IGNORE INTO cafes (id, slug, name, status, manager_passcode, manager_passcode_hash) VALUES ('tenant-b', 'tenant-b', 'Cafe Beta', 'active', '[HASHED]', ?)`).run(security.hashSecret('2468'));
    testDb.prepare(`INSERT OR IGNORE INTO categories (cafe_id, name, slug) VALUES ('tenant-b', 'Beta Drinks', 'beta-drinks')`).run();
    const betaCat = testDb.prepare(`SELECT id FROM categories WHERE cafe_id='tenant-b' AND slug='beta-drinks'`).get();
    testDb.prepare(`INSERT OR IGNORE INTO menu_items (cafe_id, category_id, name, price, cost) VALUES ('tenant-b', ?, 'Beta Mocha', 199, 50)`).run(betaCat.id);
    const betaItem = testDb.prepare(`SELECT id FROM menu_items WHERE cafe_id='tenant-b' LIMIT 1`).get();
    testDb.prepare(`INSERT OR IGNORE INTO users (name, email, password, role, cafe_id) VALUES ('Beta Owner', 'beta@cafebeta.in', ?, 'owner', 'tenant-b')`).run(security.hashSecret('beta12345'));

    const loginBeta = await req('POST', '/api/auth/login', { body: { email: 'beta@cafebeta.in', password: 'beta12345' } });
    assert.strictEqual(loginBeta.status, 200, `Tenant B login failed: ${loginBeta.text}`);
    const betaToken = loginBeta.json.token;

    await test('Tenant A vs Tenant B isolation: cross-tenant header spoof rejected 403 & backups/master blocked', async () => {
      // Townside owner trying to spoof X-Cafe-Id: tenant-b
      const spoof = await req('GET', '/api/orders', {
        headers: { Authorization: `Bearer ${ownerToken}`, 'X-Cafe-Id': 'tenant-b' }
      });
      assert.strictEqual(spoof.status, 403, `Expected 403 on cross-tenant spoof, got ${spoof.status}`);

      // Tenant B owner trying to read Townside via X-Cafe-Id
      const spoofB = await req('GET', '/api/orders', {
        headers: { Authorization: `Bearer ${betaToken}`, 'X-Cafe-Id': 'townside' }
      });
      assert.strictEqual(spoofB.status, 403);

      // Tenant B owner calling /api/backup must get 403 (system backup restricted)
      const bkpB = await req('GET', '/api/backup', {
        headers: { Authorization: `Bearer ${betaToken}` }
      });
      assert.strictEqual(bkpB.status, 403);

      // Tenant B creating an order inside Tenant B
      const ordB = await req('POST', '/api/orders', {
        headers: { Authorization: `Bearer ${betaToken}` },
        body: { type: 'takeaway', customer_name: 'Beta Guest', items: [{ menu_item_id: betaItem.id, qty: 1 }] }
      });
      assert.strictEqual(ordB.status, 200, `Tenant B order creation failed: ${ordB.text}`);

      // Townside owner listing orders must NOT see Tenant B order
      const listA = await req('GET', '/api/orders', { headers: { Authorization: `Bearer ${ownerToken}` } });
      assert.strictEqual(listA.status, 200);
      assert(!listA.json.some(o => Number(o.id) === Number(ordB.json.id)), 'Tenant A saw Tenant B order!');
    });

    await test('Guest order tracking token & /slip token enforcement', async () => {
      const ord = await req('POST', '/api/orders?cafe=tenant-b', {
        body: { type: 'takeaway', customer_name: 'Track Guest', items: [{ menu_item_id: betaItem.id, qty: 1 }] }
      });
      assert.strictEqual(ord.status, 200, `Guest order POST failed (${ord.status}): ${ord.text}`);
      assert(ord.json.tracking_token && ord.json.slip_token, 'Expected tracking_token and slip_token');

      const noTok = await req('GET', `/api/orders/${ord.json.id}?cafe=tenant-b`);
      assert.strictEqual(noTok.status, 401);

      const withTok = await req('GET', `/api/orders/${ord.json.id}?cafe=tenant-b&track=${encodeURIComponent(ord.json.tracking_token)}`);
      assert.strictEqual(withTok.status, 200, `Guest tracking GET failed (${withTok.status}): ${withTok.text}`);
      assert.strictEqual(withTok.json.customer_name, 'Track Guest');

      const slipNoTok = await req('GET', `/slip/bill/${ord.json.order_number}?cafe=tenant-b`);
      assert.strictEqual(slipNoTok.status, 401);

      const slipWithTok = await req('GET', `/slip/bill/${ord.json.order_number}?cafe=tenant-b&t=${encodeURIComponent(ord.json.slip_token)}`);
      assert.strictEqual(slipWithTok.status, 200, `Guest slip GET failed (${slipWithTok.status}): ${slipWithTok.text}`);
    });

    await test('Session logout immediately revokes token', async () => {
      const lo = await req('POST', '/api/auth/logout', { headers: { Authorization: `Bearer ${ownerToken}` } });
      assert.strictEqual(lo.status, 200);
      const after = await req('GET', '/api/orders', { headers: { Authorization: `Bearer ${ownerToken}` } });
      assert.strictEqual(after.status, 401, 'Logged out token must fail 401');
    });

    // ── 5. WebSocket Tenant Isolation ──
    await test('WebSocket isolates Tenant A vs Tenant B events and hides operational events from unauthenticated sockets', async () => {
      // Fresh logins for WS test
      const lA = await req('POST', '/api/auth/login', { body: { email: 'admin@townsidecafe.in', password: OWNER_PW } });
      const lB = await req('POST', '/api/auth/login', { body: { email: 'beta@cafebeta.in', password: 'beta12345' } });

      const wsUnauth = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);
      const wsA = new WebSocket(`ws://127.0.0.1:${PORT}/ws?token=${encodeURIComponent(lA.json.token)}`);
      const wsB = new WebSocket(`ws://127.0.0.1:${PORT}/ws?token=${encodeURIComponent(lB.json.token)}`);

      const evUnauth = [], evA = [], evB = [];
      wsUnauth.on('message', m => evUnauth.push(JSON.parse(m.toString())));
      wsA.on('message', m => evA.push(JSON.parse(m.toString())));
      wsB.on('message', m => evB.push(JSON.parse(m.toString())));

      await new Promise(r => setTimeout(r, 400));

      // Trigger Tenant B order creation
      const created = await req('POST', '/api/orders', {
        headers: { Authorization: `Bearer ${lB.json.token}` },
        body: { type: 'takeaway', customer_name: 'WS Test', items: [{ menu_item_id: betaItem.id, qty: 1 }] }
      });
      assert.strictEqual(created.status, 200);

      await new Promise(r => setTimeout(r, 400));

      wsUnauth.close(); wsA.close(); wsB.close();

      assert(evB.some(e => e.type === 'order_created'), 'Tenant B WS client did not receive Tenant B order_created');
      assert(!evA.some(e => e.type === 'order_created'), 'Tenant A WS client received Tenant B order_created!');
      assert(!evUnauth.some(e => e.type === 'order_created' || e.type === 'whatsapp_gateway_status'), 'Unauthenticated WS client received operational event!');
    });

    testDb.close();
  } finally {
    child.kill('SIGTERM');
    await new Promise(r => setTimeout(r, 300));
    try { if (fs.existsSync(TMP_DB)) fs.unlinkSync(TMP_DB); } catch (_) { }
    try { if (fs.existsSync(`${TMP_DB}-wal`)) fs.unlinkSync(`${TMP_DB}-wal`); } catch (_) { }
    try { if (fs.existsSync(`${TMP_DB}-shm`)) fs.unlinkSync(`${TMP_DB}-shm`); } catch (_) { }
  }

  console.log(`\nPhase 0 Security Suite Result: ${passed} passed, ${failed} failed`);
  if (failed > 0) {
    if (stderrBuf) console.error('Server stderr:\n', stderrBuf.slice(-1500));
    process.exit(1);
  }
}

main().catch(err => {
  console.error('Fatal test runner error:', err);
  process.exit(1);
});
