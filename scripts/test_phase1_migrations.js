'use strict';

/**
 * FoodFlow — Phase 1 task 1.1: numbered migrations behind a verified backup.   node scripts/test_phase1_migrations.js
 *
 * Runs on temp copies of the anonymised fixture only.
 * - Nothing pending: no copy is made and nothing changes
 * - Pending: a full copy is saved and verified first (integrity + per-table manifest), then each migration runs
 *   in its own transaction and is recorded with the copy's name; a second run does nothing
 * - A failing migration is rolled back, not recorded, and the error names the copy; earlier ones stay applied
 * - A migration that deletes or rewrites existing business rows is caught by the after-check
 * - Rows the tenant guard would hide (cafe_id NULL) are still counted in the copy check
 * - Restore (roll back) refuses without --yes and while the server's -wal file exists, then swaps the copy in
 *   and keeps the replaced file
 * - The real server applies 001_baseline at start-up on a copy of the fixture, once
 * - `migrate.js dry-run` rehearses on a copy and leaves the original file byte-for-byte unchanged
 */

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn, spawnSync } = require('child_process');
const Database = require('better-sqlite3');
const { testDbSource } = require('./lib/testDb');
const mig = require('../backend/migrations');
const { installTenantGuard } = require('../backend/tenantGuard');

const ROOT = path.resolve(__dirname, '..');
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'foodflow-mig-test-'));
const PORT = 5132;

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`✅ PASS: ${name}`); }
  catch (e) { failed++; console.error(`❌ FAIL: ${name}\n   -> ${e.message}`); }
}
let n = 0;
async function freshCopy() {
  const file = path.join(WORK, `db${++n}.db`);
  const src = new Database(testDbSource(), { readonly: true });
  await src.backup(file);
  src.close();
  return file;
}
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const m = (id, up, touches = []) => ({ id, description: id, up, touches, checksum: 'test' });
const silent = () => {};
const copiesIn = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter(f => f.endsWith('.db')) : []);

function get(p) {
  return new Promise((resolve) => {
    const r = http.get({ hostname: '127.0.0.1', port: PORT, path: p }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
    r.on('error', () => resolve(0));
  });
}
async function bootOnce(file) {
  const child = spawn(process.execPath, [path.join(ROOT, 'backend', 'server.js')], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), CAFE_DB_NAME: file, CAFE_DB_JOURNAL: 'MEMORY', WHATSAPP_DISABLE_AUTO_INIT: '1', TRUST_PROXY: '0', BILLING_JOB_DISABLE: '1' },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let logs = '';
  child.stdout.on('data', d => { logs += d; });
  child.stderr.on('data', d => { logs += d; });
  for (let i = 0; i < 160 && child.exitCode === null; i++) {
    if (await get('/api/health') === 200) break;
    await new Promise(r => setTimeout(r, 250));
  }
  child.kill('SIGTERM');
  await new Promise(r => setTimeout(r, 600));
  return logs;
}

async function main() {
  await test('Nothing pending: no copy is made and nothing changes', async () => {
    const file = await freshCopy();
    const db = new Database(file);
    const dir = path.join(WORK, 'b1');
    const r = mig.applyPending(db, { Database, backupDir: dir, list: [], log: silent });
    db.close();
    assert.deepStrictEqual(r, { applied: [], backup: null });
    assert.strictEqual(copiesIn(dir).length, 0);
  });

  await test('Pending: verified copy first, each migration recorded with it, second run does nothing', async () => {
    const file = await freshCopy();
    const db = new Database(file);
    const dir = path.join(WORK, 'b2');
    const list = [
      m('901_new_table', d => d.exec('CREATE TABLE IF NOT EXISTS t_phase1_test (id INTEGER PRIMARY KEY, cafe_id TEXT NOT NULL, label TEXT)')),
      m('902_new_column', d => d.exec('ALTER TABLE t_phase1_test ADD COLUMN note TEXT'))
    ];
    const r = mig.applyPending(db, { Database, backupDir: dir, list, log: silent });
    assert.deepStrictEqual(r.applied, ['901_new_table', '902_new_column']);
    assert.ok(fs.existsSync(r.backup) && fs.existsSync(`${r.backup}.manifest.json`), 'copy + manifest saved');
    const copy = new Database(r.backup, { readonly: true });
    assert.ok(mig.integrityOk(copy));
    assert.ok(!copy.prepare("SELECT 1 FROM sqlite_master WHERE name='t_phase1_test'").get(), 'copy was taken before the change');
    copy.close();
    const rows = db.prepare('SELECT id, backup_file FROM schema_migrations ORDER BY id').all();
    assert.deepStrictEqual(rows.map(x => x.id), ['901_new_table', '902_new_column']);
    assert.ok(rows.every(x => x.backup_file === r.backup));
    const again = mig.applyPending(db, { Database, backupDir: dir, list, log: silent });
    assert.deepStrictEqual(again, { applied: [], backup: null });
    assert.strictEqual(copiesIn(dir).length, 1, 'no second copy');
    db.close();
  });

  await test('A failing migration is rolled back and not recorded; the error names the copy', async () => {
    const file = await freshCopy();
    const db = new Database(file);
    const list = [
      m('911_ok', d => d.exec('CREATE TABLE IF NOT EXISTS t_ok (id INTEGER PRIMARY KEY)')),
      m('912_broken', d => { d.exec('CREATE TABLE t_half (id INTEGER PRIMARY KEY)'); throw new Error('boom'); })
    ];
    let err;
    try { mig.applyPending(db, { Database, backupDir: path.join(WORK, 'b3'), list, log: silent }); } catch (e) { err = e; }
    assert.ok(err && /912_broken failed and was rolled back/.test(err.message) && /pre-migrate-.*\.db/.test(err.message), err && err.message);
    assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE name='t_ok'").get(), 'earlier migration kept');
    assert.ok(!db.prepare("SELECT 1 FROM sqlite_master WHERE name='t_half'").get(), 'half-done table rolled back');
    assert.deepStrictEqual(db.prepare('SELECT id FROM schema_migrations').all().map(x => x.id), ['911_ok']);
    db.close();
  });

  await test('Deleting or rewriting existing business rows is caught by the after-check', async () => {
    for (const [id, sql, expect] of [
      ['921_deletes', 'DELETE FROM expense_categories WHERE id = (SELECT MIN(id) FROM expense_categories)', /expense_categories: \d+ rows before, \d+ after/],
      ['922_rewrites', "UPDATE menu_items SET price = price + 1", /menu_items: existing rows changed/]
    ]) {
      const file = await freshCopy();
      const db = new Database(file);
      let err;
      try { mig.applyPending(db, { Database, backupDir: path.join(WORK, `b4${id}`), list: [m(id, d => d.exec(sql))], log: silent }); } catch (e) { err = e; }
      assert.ok(err && expect.test(err.message) && /Restore from/.test(err.message), `${id}: ${err && err.message}`);
      db.close();
    }
    // the same change is allowed when the migration declares the table it touches
    const file = await freshCopy();
    const db = new Database(file);
    const r = mig.applyPending(db, { Database, backupDir: path.join(WORK, 'b4ok'), list: [m('923_declared', d => d.exec("UPDATE menu_items SET price = price + 1"), ['menu_items'])], log: silent });
    assert.deepStrictEqual(r.applied, ['923_declared']);
    db.close();
  });

  await test('Rows hidden by the tenant guard (cafe_id NULL) are still counted in the copy check', async () => {
    const file = await freshCopy();
    const db = new Database(file);
    db.prepare("INSERT INTO expense_categories (name, cafe_id) VALUES ('orphan-null', NULL)").run();
    installTenantGuard(db, () => 'townside', { getScopedCafeId: () => null });
    const manifest = mig.tableManifest(db);
    const raw = new Database(file, { readonly: true });
    const total = raw.prepare('SELECT COUNT(*) AS c FROM expense_categories').get().c;
    raw.close();
    assert.strictEqual(manifest.expense_categories.rows, total, 'manifest saw every row');
    const r = mig.applyPending(db, { Database, backupDir: path.join(WORK, 'b5'), list: [m('931_noop', () => {})], log: silent });
    assert.deepStrictEqual(r.applied, ['931_noop']);
    db.close();
  });

  await test('Restore refuses without --yes and while the -wal file exists, then swaps the copy in', async () => {
    const file = await freshCopy();
    const db = new Database(file);
    const r = mig.applyPending(db, { Database, backupDir: path.join(WORK, 'b6'), list: [m('941_add', d => d.exec('CREATE TABLE t_restore (id INTEGER)'))], log: silent });
    db.close();
    const cli = (...a) => spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'migrate.js'), ...a], { encoding: 'utf8' });
    let out = cli('restore', '--db', file, '--from', r.backup);
    assert.notStrictEqual(out.status, 0); assert.ok(/--yes/.test(out.stderr), out.stderr);
    fs.writeFileSync(`${file}-wal`, 'x');
    out = cli('restore', '--db', file, '--from', r.backup, '--yes');
    assert.notStrictEqual(out.status, 0); assert.ok(/still seems to be running/.test(out.stderr), out.stderr);
    fs.unlinkSync(`${file}-wal`);
    out = cli('restore', '--db', file, '--from', r.backup, '--yes');
    assert.strictEqual(out.status, 0, out.stderr);
    const back = new Database(file, { readonly: true });
    assert.ok(!back.prepare("SELECT 1 FROM sqlite_master WHERE name='t_restore'").get(), 'migration undone');
    assert.ok(!back.prepare("SELECT 1 FROM sqlite_master WHERE name='schema_migrations'").get(), 'back to the pre-migration file');
    back.close();
    const kept = fs.readdirSync(WORK).filter(f => f.startsWith(path.basename(file) + '.before-restore-'));
    assert.strictEqual(kept.length, 1, 'replaced file kept');
    out = cli('verify-backup', '--file', r.backup);
    assert.strictEqual(out.status, 0, out.stderr);
  });

  await test('The server applies 001_baseline at start-up behind a copy, once', async () => {
    const file = await freshCopy();
    const logs1 = await bootOnce(file);
    const db = new Database(file, { readonly: true });
    const rows = db.prepare('SELECT id, backup_file FROM schema_migrations').all();
    db.close();
    assert.ok(rows.some(x => x.id === '001_baseline'), `not applied. Log:\n${logs1.split('\n').filter(l => /Migrat/.test(l)).join('\n')}`);
    const b = rows.find(x => x.id === '001_baseline').backup_file;
    assert.ok(b && fs.existsSync(b) && path.dirname(b) === path.join(WORK, 'backups', 'pre-migrate'), `copy beside the database: ${b}`);
    const logs2 = await bootOnce(file);
    assert.ok(!/\[Migrations\] .*pending/.test(logs2), 'second start found nothing pending');
    assert.strictEqual(copiesIn(path.join(WORK, 'backups', 'pre-migrate')).length, 1);
  });

  await test('dry-run rehearses on a copy and leaves the original unchanged', async () => {
    const file = await freshCopy();
    const before = sha(file);
    const out = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'migrate.js'), 'dry-run', '--db', file], { encoding: 'utf8', timeout: 120000 });
    assert.strictEqual(out.status, 0, out.stdout + out.stderr);
    assert.ok(/Migrations applied on the copy: .*001_baseline/.test(out.stdout), out.stdout);
    assert.strictEqual(sha(file), before, 'original file changed');
    const st = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'migrate.js'), 'status', '--db', file], { encoding: 'utf8' });
    assert.ok(/PENDING\s+001_baseline/.test(st.stdout), st.stdout);
  });

  fs.rmSync(WORK, { recursive: true, force: true });
  console.log(`\nPhase 1 migrations Result: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
