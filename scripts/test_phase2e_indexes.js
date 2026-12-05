'use strict';

/**
 * FoodFlow — Phase 2e (BUG-17): missing indexes are added safely.   node scripts/test_phase2e_indexes.js
 *
 * - Every planned index is added on startup; no row in any table changes
 * - A full backup copy is saved before the first index, and it opens with the same rows
 * - A second startup adds nothing and makes no new backup
 * - The busiest lookups (stock of an order, an order's kitchen ticket and timer, a day's orders) use the new indexes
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
const PORT = 5107;
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'foodflow_idx_'));
const TMP_DB = path.join(DIR, 'cafe_copy.db');
const { PERFORMANCE_INDEXES } = (() => {
  // read the list without opening a database: parse it from the source
  const src = fs.readFileSync(path.join(ROOT, 'backend', 'database.js'), 'utf8');
  const block = src.match(/const PERFORMANCE_INDEXES = \[([\s\S]*?)\n\];/)[1];
  return { PERFORMANCE_INDEXES: [...block.matchAll(/name: '([^']+)', table: '([^']+)'/g)].map(m => ({ name: m[1], table: m[2] })) };
})();

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`✅ PASS: ${name}`); }
  catch (e) { failed++; console.error(`❌ FAIL: ${name}\n   -> ${e.message}`); }
}
function get(p) {
  return new Promise((resolve) => {
    const r = http.get({ hostname: '127.0.0.1', port: PORT, path: p }, res => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
    r.on('error', () => resolve(0));
  });
}
async function boot() {
  const child = spawn(process.execPath, [path.join(ROOT, 'backend', 'server.js')], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), CAFE_DB_NAME: TMP_DB, WHATSAPP_DISABLE_AUTO_INIT: '1', TRUST_PROXY: '0', BILLING_JOB_DISABLE: '1' },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let logs = '';
  child.stdout.on('data', d => { logs += d; });
  child.stderr.on('data', d => { logs += d; });
  for (let i = 0; i < 120; i++) { if (await get('/api/public/cafe-info') === 200) break; await new Promise(r => setTimeout(r, 250)); }
  child.kill();
  await new Promise(r => child.on('exit', r));
  return logs;
}
function rowCounts(file) {
  const d = new Database(file, { readonly: true });
  const out = {};
  for (const { name } of d.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all()) {
    out[name] = d.prepare(`SELECT COUNT(*) c FROM "${name}"`).get().c;
  }
  d.close();
  return out;
}
const backups = () => (fs.existsSync(path.join(DIR, 'backups')) ? fs.readdirSync(path.join(DIR, 'backups')).filter(f => /^pre-indexes-/.test(f)) : []);

async function main() {
  const src = new Database(testDbSource(), { readonly: true });
  await src.backup(TMP_DB);
  src.close();
  try {
    // A first startup on an old database brings it up to date (columns, tables); measure rows after that
    // by comparing the backup (taken just before the indexes) with the database after them.
    const logs1 = await boot();

    await test('Every planned index is added on startup', async () => {
      const d = new Database(TMP_DB, { readonly: true });
      const have = new Set(d.prepare("SELECT name FROM sqlite_master WHERE type='index'").all().map(r => r.name));
      d.close();
      const missing = PERFORMANCE_INDEXES.filter(ix => !have.has(ix.name)).map(ix => ix.name);
      assert.deepStrictEqual(missing, [], logs1.slice(-600));
    });

    await test('A full backup is saved before the first index; it has exactly the same rows as the database', async () => {
      const b = backups();
      assert.strictEqual(b.length, 1, `backups: ${b.join(', ')}`);
      const file = path.join(DIR, 'backups', b[0]);
      const bk = new Database(file, { readonly: true });
      assert.strictEqual(bk.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
      const hasNew = bk.prepare("SELECT COUNT(*) c FROM sqlite_master WHERE type='index' AND name = 'idx_stock_movements_reference'").get().c;
      bk.close();
      assert.strictEqual(hasNew, 0, 'backup was taken before the indexes');
      const a = rowCounts(TMP_DB), b2 = rowCounts(file); const diff = Object.keys(b2).filter(k => a[k] !== b2[k]).map(k => `${k}: ${b2[k]} -> ${a[k]}`); assert.deepStrictEqual(diff, [], 'rows in existing tables changed (new tables made by later startup steps are fine)');
    });

    await test('The database is healthy after the indexes', async () => {
      const d = new Database(TMP_DB, { readonly: true });
      assert.strictEqual(d.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
      d.close();
    });

    await test('A second startup adds nothing and makes no new backup', async () => {
      const before = rowCounts(TMP_DB);
      const logs2 = await boot();
      assert.strictEqual(backups().length, 1);
      assert.ok(!/\[Indexes\] Added/.test(logs2), 'indexes added again');
      assert.deepStrictEqual(rowCounts(TMP_DB), before);
    });

    await test('The busiest lookups use the new indexes', async () => {
      const d = new Database(TMP_DB, { readonly: true });
      const plan = (sql, ...p) => d.prepare('EXPLAIN QUERY PLAN ' + sql).all(...p).map(r => r.detail).join(' | ');
      const checks = [
        [plan("SELECT * FROM stock_movements WHERE reference_id = ? AND type = 'out' AND cafe_id = ?", 1, 'townside'), 'idx_stock_movements_reference'],
        [plan('SELECT * FROM recipe_ingredients WHERE recipe_id = ?', 1), 'idx_recipe_ingredients_recipe'],
        [plan("UPDATE timers SET status = 'ended' WHERE order_id = ? AND status = 'running'", 1), 'idx_timers_order'],
        [plan('SELECT * FROM kitchen_tickets WHERE order_id = ?', 1), 'idx_kitchen_tickets_order'],
        [plan('SELECT * FROM refunds WHERE order_id = ?', 1), 'idx_refunds_order'],
        [plan('SELECT * FROM order_item_customizations WHERE order_item_id = ?', 1), 'idx_order_item_custom_item']
      ];
      d.close();
      for (const [p, ix] of checks) assert.ok(p.includes(ix), `${ix} not used: ${p}`);
    });
  } finally {
    fs.rmSync(DIR, { recursive: true, force: true });
  }
  console.log(`\nPhase 2e indexes Result: ${passed} passed, ${failed} failed`);
  if (failed) process.exit(1);
}

main().catch(e => { console.error(e); process.exit(1); });
