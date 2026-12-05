'use strict';

/**
 * FoodFlow — Phase 1 task 1.0: test servers never touch WhatsApp.   node scripts/test_phase1_whatsapp_off.js
 *
 * Every test suite starts the server with WHATSAPP_DISABLE_AUTO_INIT=1. Before Phase 1 the server ignored
 * that flag: each test run started the WhatsApp gateway on the shared session folders in backend/, so on the
 * owner's PC `npm test` could attach to the real WhatsApp number (and its auto-reply bot).
 *
 * - Start-up does not create, open or change backend/auth_info_baileys or backend/auth_info_cafes
 * - "Connect WhatsApp" from a signed-in owner answers status "disabled" and still touches no session folder
 * - The status the owner's screen reads also says "disabled"
 * - The server log says the gateway is off
 */

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const { spawn } = require('child_process');
const Database = require('better-sqlite3');
const { testDbSource } = require('./lib/testDb');

const ROOT = path.resolve(__dirname, '..');
const PORT = 5131;
const TMP_DB = path.join(os.tmpdir(), `foodflow_wa_off_${Date.now()}.db`);
const AUTH_DIRS = ['auth_info_baileys', 'auth_info_cafes'].map(d => path.join(ROOT, 'backend', d));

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

// Every file and folder under the WhatsApp session folders, with its modification time.
function snapshot() {
  const out = {};
  const walk = (p) => {
    if (!fs.existsSync(p)) return;
    const st = fs.statSync(p);
    out[p] = st.mtimeMs;
    if (st.isDirectory()) for (const n of fs.readdirSync(p)) walk(path.join(p, n));
  };
  AUTH_DIRS.forEach(walk);
  return out;
}
function assertUnchanged(before, when) {
  const after = snapshot();
  const added = Object.keys(after).filter(k => !(k in before));
  const changed = Object.keys(after).filter(k => k in before && after[k] !== before[k]);
  assert.deepStrictEqual(added, [], `${when}: new WhatsApp session files/folders: ${added.join(', ')}`);
  assert.deepStrictEqual(changed, [], `${when}: WhatsApp session files changed: ${changed.join(', ')}`);
}

async function main() {
  const src = new Database(testDbSource(), { readonly: true });
  await src.backup(TMP_DB);
  src.close();

  const before = snapshot();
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
    // give a gateway that (wrongly) starts in the background time to create its folder
    await new Promise(r => setTimeout(r, 3000));

    await test('Start-up does not create, open or change any WhatsApp session folder', async () => {
      assertUnchanged(before, 'after start-up');
    });

    await test('The server log says WhatsApp is off', async () => {
      assert.ok(/WA Gateway\] Disabled/.test(logs), 'no "disabled" line in the server log');
      assert.ok(!/Connection closed|Using live WA Web version/.test(logs), 'the gateway tried to connect');
    });

    const reg = await api('POST', '/api/auth/register-restaurant', {
      body: { restaurant_name: 'WA Off Test Cafe', owner_name: 'Test Owner', email: `waoff.${crypto.randomBytes(4).toString('hex')}@example.test`,
        password: 'StrongPassword#2026', country_code: 'IN', currency_code: 'INR', currency_symbol: '₹', timezone: 'Asia/Kolkata', city: 'Pune' }
    });
    assert.strictEqual(reg.status, 201, reg.text.slice(0, 300));
    const tok = reg.json.token;

    await test('"Connect WhatsApp" answers "disabled" and opens no session folder', async () => {
      const r = await api('POST', '/api/whatsapp-gateway/connect', { token: tok, body: { scope: 'cafe' } });
      assert.strictEqual(r.status, 200, r.text.slice(0, 200));
      assert.strictEqual(r.json?.status?.status, 'disabled', r.text.slice(0, 200));
      await new Promise(res => setTimeout(res, 1500));
      assertUnchanged(before, 'after connect');
    });

    await test('The WhatsApp status the owner sees is "disabled"', async () => {
      const r = await api('GET', '/api/whatsapp-gateway/status', { token: tok });
      assert.strictEqual(r.status, 200, r.text.slice(0, 200));
      assert.ok(/"status":"disabled"/.test(r.text), r.text.slice(0, 200));
      assert.ok(!/"connected":true/.test(r.text), 'reports connected');
    });
  } finally {
    child.kill('SIGTERM');
    await new Promise(r => setTimeout(r, 500));
    for (const f of [TMP_DB, `${TMP_DB}-wal`, `${TMP_DB}-shm`]) { try { fs.unlinkSync(f); } catch (_) { } }
  }
  console.log(`\nPhase 1 WhatsApp-off Result: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
