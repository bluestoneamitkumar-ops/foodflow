'use strict';

/**
 * FoodFlow — Phase 1 task 1.2: backups are Super Admin only; owners export their own business.
 *   node scripts/test_phase1_backups.js
 *
 * - The Townside owner and a Townside manager get 403 on every full-database backup route (list, create,
 *   download live/daily/file/master ZIP, restore, delete, verify, config). Townside is not special any more.
 * - The Super Admin can list backups and download a live copy (a real SQLite file).
 * - Restore (Super Admin): a damaged backup is refused and nothing changes; a good one is copied in with the
 *   online backup API (the marker row added after the backup is gone) and a pre-restore snapshot is kept.
 * - A test server keeps its backups beside its own temp database, never in backend/backups.
 * - The master ZIP leaves out .env files and WhatsApp session folders (when python3 is available to build it).
 * - "Export my business data": the owner gets only their business's rows (no other business anywhere),
 *   secrets blanked (staff passcodes, keys inside settings_json) and listed; a forged X-Cafe-Id is refused;
 *   a kitchen user may not export; the Super Admin can export a chosen business.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn, spawnSync } = require('child_process');
const Database = require('better-sqlite3');
const { testDbSource } = require('./lib/testDb');

const ROOT = path.resolve(__dirname, '..');
const security = require(path.join(ROOT, 'backend', 'security.js'));
const totp = require(path.join(ROOT, 'backend', 'totp.js'));
const { createPlatformAdmin } = require(path.join(ROOT, 'backend', 'platform_admin.js'));

const PORT = 5133;
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'foodflow-backup-test-'));
const TMP_DB = path.join(WORK, 'test.db');
const BACKUPS = path.join(WORK, 'backups');
const TOWN_PIN = '482913';
const BETA_PHONE = '9000000133';
const BETA_PIN = '615283';
const SA_EMAIL = 'backup.admin@platform.test';
const SA_PASSWORD = 'Platform#Backup#2026';
const MGR_PW = 'Manager#Backup#2026';
const KIT_PW = 'Kitchen#Backup#2026';
const DECOY_ENV = path.join(ROOT, '.env.phase1-backup-test');
const DECOY_WA = path.join(ROOT, 'backend', 'auth_info_phase1_backup_test');

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`✅ PASS: ${name}`); }
  catch (e) { failed++; console.error(`❌ FAIL: ${name}\n   -> ${e.message}`); }
}
function req(method, p, { body, token, headers = {}, binary = false } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;
    const h = { ...headers };
    if (payload) { h['Content-Type'] = 'application/json'; h['Content-Length'] = Buffer.byteLength(payload); }
    if (token) h.Authorization = `Bearer ${token}`;
    const r = http.request({ hostname: '127.0.0.1', port: PORT, path: p, method, headers: h }, (res) => {
      const ch = []; res.on('data', c => ch.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(ch);
        const text = binary ? '' : buf.toString();
        let json = null; if (!binary) { try { json = JSON.parse(text); } catch (_) { } }
        resolve({ status: res.statusCode, text, json, buf, headers: res.headers });
      });
    });
    r.on('error', reject); if (payload) r.write(payload); r.end();
  });
}

async function main() {
  const src = new Database(testDbSource(), { readonly: true });
  await src.backup(TMP_DB);
  src.close();
  {
    const pre = new Database(TMP_DB);
    pre.prepare("UPDATE cafes SET manager_passcode = ? WHERE id = 'townside'").run(TOWN_PIN);
    pre.prepare("INSERT INTO cafes (id, slug, name, status, phone, manager_passcode) VALUES ('cafe-beta', 'cafe-beta', 'Cafe Beta', 'active', ?, ?)").run(BETA_PHONE, BETA_PIN);
    createPlatformAdmin(pre, { email: SA_EMAIL, name: 'Backup Test Admin', password: SA_PASSWORD });
    const cat = pre.prepare("INSERT INTO categories (cafe_id, name, slug, icon, active, sort_order) VALUES ('cafe-beta', 'Beta Mains', 'beta-mains', 'x', 1, 1)").run().lastInsertRowid;
    pre.prepare("INSERT INTO menu_items (cafe_id, category_id, name, price, cost, veg, available) VALUES ('cafe-beta', ?, 'Beta Only Dosa', 120, 40, 1, 1)").run(cat);
    pre.prepare("INSERT INTO staff (name, role, phone, passcode, cafe_id, status) VALUES ('Beta Cashier', 'Cashier', '9000000134', '7777', 'cafe-beta', 'active')").run();
    pre.prepare("INSERT OR REPLACE INTO cafe_settings (cafe_id, settings_json, updated_at) VALUES ('cafe-beta', ?, CURRENT_TIMESTAMP)").run(JSON.stringify({ cafe_name: 'Cafe Beta', gemini_api_key: 'beta-secret-key-123', nested: { whatsapp_token: 'beta-wa-token' } }));
    pre.close();
  }
  fs.writeFileSync(DECOY_ENV, 'DECOY_SECRET=should-never-be-zipped\n');
  fs.mkdirSync(DECOY_WA, { recursive: true });
  fs.writeFileSync(path.join(DECOY_WA, 'creds.json'), '{"decoy":true}');

  const child = spawn(process.execPath, [path.join(ROOT, 'backend', 'server.js')], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), CAFE_DB_NAME: TMP_DB, CAFE_DB_JOURNAL: 'MEMORY', WHATSAPP_DISABLE_AUTO_INIT: '1', TRUST_PROXY: '0', BILLING_JOB_DISABLE: '1' },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let logs = '';
  child.stdout.on('data', d => { logs += d; });
  child.stderr.on('data', d => { logs += d; });
  const realBackupsBefore = fs.existsSync(path.join(ROOT, 'backend', 'backups')) ? fs.readdirSync(path.join(ROOT, 'backend', 'backups')).sort().join('|') : null;

  try {
    for (let i = 0; i < 120; i++) {
      try { if ((await req('GET', '/api/public/cafe-info')).status === 200) break; } catch (_) { }
      await new Promise(r => setTimeout(r, 250));
    }
    {
      // users gets its cafe_id column at start-up, so these are added once the server is up
      const db = new Database(TMP_DB);
      db.prepare("INSERT INTO users (name, email, password, role, cafe_id) VALUES ('Town Manager', 'mgr.backup@townside.test', ?, 'manager', 'townside')").run(security.hashSecret(MGR_PW));
      db.prepare("INSERT INTO users (name, email, password, role, cafe_id) VALUES ('Town Kitchen', 'kit.backup@townside.test', ?, 'kitchen', 'townside')").run(security.hashSecret(KIT_PW));
      db.close();
    }
    const login = async (p, b) => { const r = await req('POST', p, { body: b }); assert.strictEqual(r.status, 200, `${p}: ${r.text.slice(0, 200)}`); return r.json.token; };
    const town = await login('/api/auth/verify-master-passcode', { phone: '7696639192', passcode: TOWN_PIN });
    const beta = await login('/api/auth/verify-master-passcode', { phone: BETA_PHONE, passcode: BETA_PIN });
    const mgr = await login('/api/auth/login', { email: 'mgr.backup@townside.test', password: MGR_PW });
    const kit = await login('/api/auth/login', { email: 'kit.backup@townside.test', password: KIT_PW });
    const s1 = await req('POST', '/api/platform/auth/login', { body: { email: SA_EMAIL, password: SA_PASSWORD } });
    assert.strictEqual(s1.status, 200, s1.text);
    const s2 = await req('POST', '/api/platform/auth/verify-mfa', { body: { challenge_token: s1.json.challenge_token, code: totp.generateCode(s1.json.mfa_secret) } });
    assert.strictEqual(s2.status, 200, s2.text);
    const sa = s2.json.token;

    const routes = [
      ['GET', '/api/backup'], ['GET', '/api/backup/status'], ['POST', '/api/backup'], ['POST', '/api/backup/daily-eod'],
      ['GET', '/api/backup/download-live'], ['GET', '/api/backup/download-daily-latest'], ['GET', '/api/backup/download/x.db'],
      ['GET', '/api/backup/download-master-zip'], ['POST', '/api/backup/restore'], ['DELETE', '/api/backup/x.db'],
      ['GET', '/api/backup/verify/x.db'], ['POST', '/api/backup/config'], ['GET', '/api/backup/ai-handoff-prompt']
    ];

    await test('Townside owner and Townside manager get 403 on every full-database backup route', async () => {
      for (const [who, tok] of [['owner', town], ['manager', mgr]]) {
        for (const [m, p] of routes) {
          const r = await req(m, p, { token: tok, body: m === 'POST' ? { filename: 'x.db' } : undefined, binary: true });
          assert.strictEqual(r.status, 403, `Townside ${who} ${m} ${p} -> ${r.status}`);
        }
      }
    });

    let liveName;
    await test('Super Admin lists backups and downloads a live copy (a real SQLite file)', async () => {
      const l = await req('GET', '/api/backup', { token: sa });
      assert.strictEqual(l.status, 200, l.text.slice(0, 200));
      const d = await req('GET', '/api/backup/download-live', { token: sa, binary: true });
      assert.strictEqual(d.status, 200);
      assert.strictEqual(d.buf.slice(0, 15).toString(), 'SQLite format 3');
      liveName = (d.headers['content-disposition'] || '').match(/filename="?([^";]+)/)?.[1];
      assert.ok(liveName, 'file name');
    });

    await test('A test server keeps backups beside its own database, never in backend/backups', async () => {
      assert.ok(fs.existsSync(path.join(BACKUPS, liveName)), `expected ${liveName} in ${BACKUPS}`);
      const now = fs.existsSync(path.join(ROOT, 'backend', 'backups')) ? fs.readdirSync(path.join(ROOT, 'backend', 'backups')).sort().join('|') : null;
      assert.strictEqual(now, realBackupsBefore, 'backend/backups changed during the test');
    });

    await test('Restore refuses a damaged backup, then restores a good one and keeps a pre-restore snapshot', async () => {
      fs.writeFileSync(path.join(BACKUPS, 'damaged_test.db'), 'this is not a database');
      const bad = await req('POST', '/api/backup/restore', { token: sa, body: { filename: 'damaged_test.db' } });
      assert.strictEqual(bad.status, 400, bad.text);
      const db = new Database(TMP_DB);
      db.prepare("INSERT INTO expense_categories (name, cafe_id) VALUES ('after-backup-marker', 'cafe-beta')").run();
      db.close();
      const filesBefore = fs.readdirSync(BACKUPS).filter(f => f.endsWith('.db')).length;
      const ok = await req('POST', '/api/backup/restore', { token: sa, body: { filename: liveName } });
      assert.strictEqual(ok.status, 200, ok.text);
      const check = new Database(TMP_DB, { readonly: true });
      const marker = check.prepare("SELECT COUNT(*) AS c FROM expense_categories WHERE name = 'after-backup-marker'").get().c;
      assert.ok(check.prepare('PRAGMA integrity_check').get().integrity_check === 'ok');
      check.close();
      assert.strictEqual(marker, 0, 'row added after the backup should be gone');
      assert.ok(fs.readdirSync(BACKUPS).filter(f => f.endsWith('.db')).length > filesBefore, 'pre-restore snapshot saved');
    });

    await test('The master ZIP leaves out .env files and WhatsApp session folders', async () => {
      if (spawnSync('python3', ['--version']).status !== 0 && spawnSync('python', ['--version']).status !== 0) { console.log('   (python not found: ZIP not built here)'); return; }
      const z = await req('GET', '/api/backup/download-master-zip', { token: sa, binary: true });
      assert.strictEqual(z.status, 200, `status ${z.status}`);
      const zipFile = path.join(WORK, 'master.zip');
      fs.writeFileSync(zipFile, z.buf);
      const py = spawnSync('python3', ['-I', '-c', 'import sys,zipfile;print("\\n".join(zipfile.ZipFile(sys.argv[1]).namelist()))', zipFile], { encoding: 'utf8' });
      const names = py.stdout.split('\n').filter(Boolean);
      assert.ok(names.length > 10, 'zip has files');
      const bad = names.filter(n => /(^|\/)\.env($|\.(?!example$))/.test(n) || /auth_info/.test(n));
      assert.deepStrictEqual(bad, [], `secrets in the ZIP: ${bad.join(', ')}`);
      assert.ok(names.some(n => n.endsWith('.env.example')), '.env.example is kept');
    });

    await test('Owner export holds only their business, with secrets blanked and listed', async () => {
      const r = await req('GET', '/api/business/export', { token: beta });
      assert.strictEqual(r.status, 200, r.text.slice(0, 200));
      assert.ok(/attachment; filename="cafe-beta_export_/.test(r.headers['content-disposition'] || ''));
      const x = r.json;
      assert.strictEqual(x.business_id, 'cafe-beta');
      for (const [t, rows] of Object.entries(x.tables)) {
        for (const row of rows) {
          if ('cafe_id' in row) assert.strictEqual(row.cafe_id, 'cafe-beta', `${t} has a row of ${row.cafe_id}`);
        }
      }
      assert.ok(!r.text.includes('"townside"'), 'Townside id appears in the export');
      assert.ok(x.tables.menu_items.some(m => m.name === 'Beta Only Dosa'));
      assert.ok(x.tables.staff.length === 1 && x.tables.staff[0].passcode === null, 'staff passcode blanked');
      assert.ok(!r.text.includes('beta-secret-key-123') && !r.text.includes('beta-wa-token') && !r.text.includes('7777"'), 'a secret leaked');
      assert.ok(x.redacted.includes('staff.passcode') && x.redacted.some(k => /gemini_api_key/.test(k)), x.redacted.join(','));
      assert.ok(!('auth_sessions' in x.tables) && !('platform_admins' in x.tables) && !('saas_plans' in x.tables));
    });

    await test('A forged X-Cafe-Id is refused; a kitchen user may not export; Townside export has no Beta rows', async () => {
      const forged = await req('GET', '/api/business/export', { token: beta, headers: { 'X-Cafe-Id': 'townside' } });
      assert.strictEqual(forged.status, 403, forged.text.slice(0, 200));
      const q = await req('GET', '/api/business/export?cafe=townside', { token: beta });
      assert.strictEqual(q.status, 403, q.text.slice(0, 200));
      const k = await req('GET', '/api/business/export', { token: kit });
      assert.strictEqual(k.status, 403, k.text.slice(0, 200));
      const t = await req('GET', '/api/business/export', { token: town });
      assert.strictEqual(t.status, 200, t.text.slice(0, 200));
      assert.ok(!t.text.includes('Beta Only Dosa') && !t.text.includes('"cafe-beta"'), 'Beta data in the Townside export');
    });

    await test('The Super Admin can export a chosen business', async () => {
      const r = await req('GET', '/api/business/export', { token: sa, headers: { 'X-Cafe-Id': 'cafe-beta' } });
      assert.strictEqual(r.status, 200, r.text.slice(0, 200));
      assert.strictEqual(r.json.business_id, 'cafe-beta');
    });
  } finally {
    child.kill('SIGTERM');
    await new Promise(r => setTimeout(r, 500));
    try { fs.unlinkSync(DECOY_ENV); } catch (_) { }
    fs.rmSync(DECOY_WA, { recursive: true, force: true });
    fs.rmSync(WORK, { recursive: true, force: true });
  }
  if (failed) console.log(logs.split('\n').filter(l => /error|Error/.test(l)).slice(-15).join('\n'));
  console.log(`\nPhase 1 backups & export Result: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); try { fs.unlinkSync(DECOY_ENV); } catch (_) { } fs.rmSync(DECOY_WA, { recursive: true, force: true }); process.exit(1); });
