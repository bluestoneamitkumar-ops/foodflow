'use strict';

/**
 * Phase 7b part 2b-2: the branch service gives the same answers on SQLite and on PostgreSQL.
 *
 * Builds the SaaS + branch schema on a temp copy of the anonymised fixture (as the server does at
 * boot), copies it to PostgreSQL, runs one scenario on each engine and compares every result.
 * Covers primary/branch stock, overlay for one branch and for all branches, a stock transfer in one
 * transaction (including a refused over-transfer that must change nothing), and cross-business lookups.
 * Needs PG_TEST_URL; prints SKIP without it.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const Database = require('better-sqlite3');
const { Client, Pool } = require('pg');
const { testDbSource } = require('./lib/testDb');
const { createBranchService, ensureBranchSchema } = require('../backend/branches');
const { sqliteRepo, pgRepo } = require('../backend/db/repo');
const { migrate, verify } = require('../backend/db/sqliteToPg');
const { ensureSaasSchema } = require('../backend/saas_routes');

const PG_URL = (process.env.PG_TEST_URL || '').trim();
if (!PG_URL) {
  console.log('SKIP: PG_TEST_URL is not set. Branches PostgreSQL parity suite not run.');
  process.exit(0);
}

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`✅ PASS: ${name}`); }
  catch (err) { failed++; console.log(`❌ FAIL: ${name}\n   -> ${err.message}`); }
}

/** Same scenario on any repo. Plain values only, so the two engines can be compared. */
async function scenario(q, svc, ids) {
  const out = {};
  const { cafe, item, other } = ids;
  out.primary = await svc.primaryId(cafe);
  out.branches = (await svc.listActive(cafe)).map(b => b.name);
  out.other_business_branch = await svc.getActiveBranch(cafe, other);
  out.own_branch = (await svc.getActiveBranch(cafe, ids.branch)).name;

  out.primary_stock_before = await svc.getStock(cafe, null, item);
  out.branch_stock_before = await svc.getStock(cafe, ids.branch, item);
  out.add_primary = await svc.addStock(cafe, out.primary, item, 5);
  out.add_branch = await svc.addStock(cafe, ids.branch, item, 7);
  out.min_branch = (await svc.setMinStock(cafe, ids.branch, item, 3), await svc.getMinStock(cafe, ids.branch, { id: item, min_stock: 1 }));

  const rows = await q.all('SELECT * FROM inventory_items WHERE cafe_id = ? AND id = ?', [cafe, item]);
  out.overlay_branch = (await svc.overlayInventory(cafe, svc.makeScope(cafe, ids.branch, false, out.primary), rows))[0].current_stock;
  const all = await svc.overlayInventory(cafe, svc.makeScope(cafe, null, false, out.primary), rows);
  out.overlay_all_total = all[0].current_stock;
  out.overlay_all_split = all[0].branch_stocks.map(b => b.current_stock);

  // Transfer 4 from the branch to the primary, in one transaction
  const moved = await q.tx(async (t) => {
    const a = await svc.addStock(cafe, ids.branch, item, -4, t);
    const b = await svc.addStock(cafe, out.primary, item, 4, t);
    await t.run('INSERT INTO stock_movements (cafe_id, branch_id, inventory_item_id, type, quantity, reason, reference_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [cafe, ids.branch, item, 'transfer_out', 4, 'parity transfer', 'PARITY']);
    return { from: a.after, to: b.after };
  });
  out.moved = moved;
  out.branch_after_transfer = await svc.getStock(cafe, ids.branch, item);

  // A refused over-transfer changes nothing: the whole transaction rolls back
  let refused = false;
  try {
    await q.tx(async (t) => {
      await svc.addStock(cafe, ids.branch, item, -1000, t);
      throw new Error('stop');
    });
  } catch (_) { refused = true; }
  out.refused_rolled_back = refused;
  out.branch_after_refusal = await svc.getStock(cafe, ids.branch, item);
  out.primary_after = await svc.getStock(cafe, null, item);
  return out;
}

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-p7bb-'));
  const base = path.join(tmp, 'base.db');
  fs.copyFileSync(testDbSource(), base);
  const boot = new Database(base);
  ensureSaasSchema(boot, () => { });
  ensureBranchSchema(boot);
  const cafe = (boot.prepare("SELECT id FROM cafes WHERE id = 'townside'").get() || {}).id || 'townside';
  // Make sure there is a primary branch and one extra branch for this business and one for another
  if (!boot.prepare('SELECT 1 FROM branches WHERE cafe_id = ? AND is_primary = 1').get(cafe)) {
    boot.prepare("INSERT INTO branches (cafe_id, name, code, city, is_primary, status) VALUES (?, 'Main', 'M', '', 1, 'active')").run(cafe);
  }
  const primaryRow = boot.prepare('SELECT id FROM branches WHERE cafe_id = ? AND is_primary = 1').get(cafe);
  boot.prepare("INSERT INTO branches (cafe_id, name, code, city, is_primary, status) VALUES (?, 'North', 'N', '', 0, 'active')").run(cafe);
  const branch = boot.prepare("SELECT id FROM branches WHERE cafe_id = ? AND name = 'North'").get(cafe).id;
  boot.prepare("INSERT INTO branches (cafe_id, name, code, city, is_primary, status) VALUES ('parity-other', 'Elsewhere', 'E', '', 1, 'active')").run();
  const other = boot.prepare("SELECT id FROM branches WHERE cafe_id = 'parity-other'").get().id;
  const item = boot.prepare('SELECT id FROM inventory_items WHERE cafe_id = ? ORDER BY id LIMIT 1').get(cafe).id;
  boot.close();
  void primaryRow;

  const ids = { cafe, item, branch, other };

  // SQLite run on its own copy
  const sqlitePath = path.join(tmp, 'sqlite.db');
  fs.copyFileSync(base, sqlitePath);
  const sdb = new Database(sqlitePath);
  const sqliteOut = await scenario(sqliteRepo(sdb), createBranchService(sdb), ids);
  sdb.close();

  // PostgreSQL run on a fresh database filled from the same base
  const dbName = `ff_p7bb_${process.pid}`;
  const admin = new Client({ connectionString: PG_URL });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
  await admin.query(`CREATE DATABASE ${dbName}`);
  await admin.end();
  const u = new URL(PG_URL); u.pathname = '/' + dbName;
  let pgOut = null;
  let pool = null;
  const setup = new Client({ connectionString: u.toString() });
  await setup.connect();
  try {
    const report = await migrate({ sqlitePath: base, client: setup });
    const v = await verify({ sqlitePath: base, client: setup, report });
    assert.ok(v.ok, 'base copy verifies before the scenario');
    pool = new Pool({ connectionString: u.toString(), max: 4 });
    const pgRepoInst = pgRepo(pool);
    pgOut = await scenario(pgRepoInst, createBranchService(pgRepoInst), ids);
  } finally {
    if (pool) await pool.end();
    await setup.end().catch(() => { });
    const drop = new Client({ connectionString: PG_URL });
    await drop.connect();
    await drop.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
    await drop.end();
  }

  await test('SQLite and PostgreSQL give identical branch results for the same scenario', async () => {
    assert.deepStrictEqual(pgOut, sqliteOut);
  });
  await test('a branch of another business is not found on PostgreSQL', async () => {
    assert.strictEqual(pgOut.other_business_branch, null);
  });
  await test('a transfer moves stock atomically on PostgreSQL', async () => {
    assert.strictEqual(pgOut.branch_after_transfer, pgOut.branch_stock_before + 7 - 4);
  });
  await test('a refused transfer rolls back on PostgreSQL', async () => {
    assert.strictEqual(pgOut.refused_rolled_back, true);
    assert.strictEqual(pgOut.branch_after_refusal, pgOut.branch_after_transfer);
  });

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`\nPhase 7b branches PostgreSQL parity: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error('Suite error:', e); process.exit(1); });
