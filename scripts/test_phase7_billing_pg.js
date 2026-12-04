'use strict';

/**
 * Phase 7b part 2a: the billing core gives the same answers on SQLite and on PostgreSQL.
 *
 * It builds the SaaS + billing schema on a temp copy of the anonymised fixture (the same schema the
 * server creates at boot), copies that to PostgreSQL with the Phase 7a tool, then runs one scenario
 * on each engine and compares every result. Needs PG_TEST_URL; prints SKIP without it.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const Database = require('better-sqlite3');
const { Client, Pool } = require('pg');
const { testDbSource } = require('./lib/testDb');
const billing = require('../backend/billing');
const { sqliteRepo, pgRepo } = require('../backend/db/repo');
const { migrate, verify } = require('../backend/db/sqliteToPg');
const { ensureSaasSchema } = require('../backend/saas_routes');

const PG_URL = (process.env.PG_TEST_URL || '').trim();
if (!PG_URL) {
  console.log('SKIP: PG_TEST_URL is not set. Billing PostgreSQL parity suite not run.');
  process.exit(0);
}

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`✅ PASS: ${name}`); }
  catch (err) { failed++; console.log(`❌ FAIL: ${name}\n   -> ${err.message}`); }
}

const DAY = 86400000;
const NOW = Date.UTC(2026, 11, 4, 6, 0, 0); // fixed clock for both engines

/** The same scenario on any repo. Returns plain values only, so the two engines can be compared. */
async function scenario(q) {
  const out = {};
  out.townside = (await billing.billingState(q, 'townside', NOW)).phase;
  out.fresh_phase = (await billing.billingState(q, 'parity-new', NOW)).phase;

  const first = await billing.activatePayment(q, { cafeId: 'parity-new', planCode: 'starter', cycle: 'monthly', amount: 999, currency: 'INR', provider: 'razorpay', providerRef: 'pay_parity_1', now: NOW });
  out.first = { duplicate: first.duplicate, number: first.invoice.invoice_number, amount: first.invoice.amount, status: first.invoice.status };
  const again = await billing.activatePayment(q, { cafeId: 'parity-new', planCode: 'starter', cycle: 'monthly', amount: 999, currency: 'INR', provider: 'razorpay', providerRef: 'pay_parity_1', now: NOW + 1000 });
  out.again_duplicate = again.duplicate;
  const renew = await billing.activatePayment(q, { cafeId: 'parity-new', planCode: 'starter', cycle: 'monthly', amount: 999, currency: 'INR', provider: 'razorpay', providerRef: 'pay_parity_2', now: NOW + 20 * DAY });
  out.renew_number = renew.invoice.invoice_number;

  const st = await billing.billingState(q, 'parity-new', NOW + 20 * DAY);
  out.active = { phase: st.phase, days_left: st.days_left, can_take_orders: st.can_take_orders };
  out.locked_later = (await billing.billingState(q, 'parity-new', NOW + 200 * DAY)).phase;

  out.recorded_once = await billing.recordEvent(q, 'parity-new', 'custom_kind', 5, { a: 1 }, NOW);
  out.recorded_again = await billing.recordEvent(q, 'parity-new', 'custom_kind', 5, { a: 1 }, NOW);

  const sweepA = await billing.runBillingSweep(q, NOW + 20 * DAY + 2 * DAY + 1000);
  out.sweep_kinds = sweepA.events.map(e => `${e.cafe_id}:${e.kind}`).sort();
  const sweepB = await billing.runBillingSweep(q, NOW + 20 * DAY + 2 * DAY + 2000);
  out.sweep_again = sweepB.events.length;

  out.next_invoice = await billing.nextInvoiceNumber(q, NOW);
  out.menu_limit = (await billing.menuLimit(q, 'parity-new')).allowed;
  return out;
}

async function sqliteCopy(src, name) {
  const dst = path.join(os.tmpdir(), `ff_p7b_${name}_${process.pid}.db`);
  fs.copyFileSync(src, dst);
  return dst;
}

(async () => {
  // 1. Build the schema the server creates at boot, on a temp copy of the fixture
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-p7b-'));
  const base = path.join(tmp, 'base.db');
  fs.copyFileSync(testDbSource(), base);
  const boot = new Database(base);
  ensureSaasSchema(boot, () => { });
  billing.ensureBillingSchema(boot);
  boot.close();

  // 2. SQLite run on its own copy
  const sqlitePath = await sqliteCopy(base, 'sqlite');
  const sdb = new Database(sqlitePath);
  const sqliteOut = await scenario(sqliteRepo(sdb));
  sdb.close();

  // 3. PostgreSQL run on a fresh database filled from the same base
  const admin = new Client({ connectionString: PG_URL });
  await admin.connect();
  const dbName = `ff_p7b_${process.pid}`;
  await admin.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
  await admin.query(`CREATE DATABASE ${dbName}`);
  await admin.end();
  const u = new URL(PG_URL); u.pathname = '/' + dbName;
  const setup = new Client({ connectionString: u.toString() });
  await setup.connect();
  let pgOut = null;
  let pool = null;
  try {
    const report = await migrate({ sqlitePath: base, client: setup });
    const v = await verify({ sqlitePath: base, client: setup, report });
    assert.ok(v.ok, 'base copy verifies before the scenario');

    pool = new Pool({ connectionString: u.toString(), max: 4 });
    pgOut = await scenario(pgRepo(pool));
  } finally {
    if (pool) await pool.end();
    await setup.end().catch(() => { });
    const drop = new Client({ connectionString: PG_URL });
    await drop.connect();
    await drop.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
    await drop.end();
  }

  await test('SQLite and PostgreSQL give identical billing results for the same scenario', async () => {
    assert.deepStrictEqual(pgOut, sqliteOut);
  });
  await test('Townside stays complimentary on both engines', async () => {
    assert.strictEqual(pgOut.townside, 'complimentary');
  });
  await test('a repeated payment reference is recognised as a duplicate on PostgreSQL', async () => {
    assert.strictEqual(pgOut.again_duplicate, true);
    assert.strictEqual(pgOut.first.duplicate, false);
  });
  await test('an event is recorded once per period on PostgreSQL', async () => {
    assert.strictEqual(pgOut.recorded_once, true);
    assert.strictEqual(pgOut.recorded_again, false);
  });
  await test('the daily job writes its events once on PostgreSQL', async () => {
    assert.strictEqual(pgOut.sweep_again, 0);
  });
  await test('invoice numbers are sequential on PostgreSQL', async () => {
    assert.strictEqual(pgOut.first.number.endsWith('00001'), true);
    assert.strictEqual(pgOut.renew_number.endsWith('00002'), true);
  });

  for (const f of [base, sqlitePath]) { try { fs.unlinkSync(f); } catch (_) { } }
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`\nPhase 7b billing PostgreSQL parity: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error('Suite error:', e); process.exit(1); });
