'use strict';

/**
 * Phase 7a suite: SQLite -> PostgreSQL schema, copy and verification.
 *
 * Needs a PostgreSQL server: set PG_TEST_URL (a superuser or CREATEDB role). It creates a
 * scratch database per run and drops it at the end. Without PG_TEST_URL the suite prints SKIP.
 * The source is always a COPY of the fixture; the original file is hashed before and after.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const Database = require('better-sqlite3');
const { Client } = require('pg');
const { buildSchema, migrate, verify } = require('../backend/db/sqliteToPg');
const { testDbSource } = require('./lib/testDb');

const PG_URL = (process.env.PG_TEST_URL || '').trim();
if (!PG_URL) {
  console.log('SKIP: PG_TEST_URL is not set. Phase 7a PostgreSQL suite not run.');
  process.exit(0);
}

let passed = 0, failed = 0;
function check(label, ok, detail = '') {
  if (ok) { passed++; console.log(`✅ PASS: ${label}`); }
  else { failed++; console.log(`❌ FAIL: ${label}${detail ? ' — ' + detail : ''}`); }
}
const sha = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

async function withDb(name, fn) {
  const admin = new Client({ connectionString: PG_URL });
  await admin.connect();
  const dbName = `ff_p7_${name}_${process.pid}`;
  await admin.query(`DROP DATABASE IF EXISTS ${dbName}`);
  await admin.query(`CREATE DATABASE ${dbName}`);
  await admin.end();
  const u = new URL(PG_URL); u.pathname = '/' + dbName;
  const client = new Client({ connectionString: u.toString() });
  await client.connect();
  try { return await fn(client); }
  finally {
    await client.end();
    const a2 = new Client({ connectionString: PG_URL });
    await a2.connect();
    await a2.query(`DROP DATABASE IF EXISTS ${dbName}`);
    await a2.end();
  }
}

(async () => {
  const fixture = testDbSource();
  const fixtureHash = sha(fixture);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-p7-'));
  const src = path.join(tmp, 'source.db');
  fs.copyFileSync(fixture, src);
  const srcDb = new Database(src, { readonly: true });
  const sourceTables = srcDb.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all().map(r => r.name);
  const sourceCounts = Object.fromEntries(sourceTables.map(t => [t, srcDb.prepare(`SELECT COUNT(*) c FROM "${t}"`).get().c]));
  srcDb.close();

  // 1. Full copy of the fixture, then verification
  let report;
  await withDb('copy', async (client) => {
    report = await migrate({ sqlitePath: src, client });
    check('copy of the fixture completes', report.ok === true);
    check(`all ${sourceTables.length} tables are created`, Object.keys(report.tables).length === sourceTables.length);
    const v = await verify({ sqlitePath: src, client, report });
    check('verification matches every table (count + digest)', v.ok, JSON.stringify(v.mismatches.slice(0, 3)));
    const cafe = await client.query("SELECT COUNT(*)::int c FROM cafes WHERE id = 'townside'");
    check('Townside row survives the copy', cafe.rows[0].c === 1);
    const countOk = sourceTables.every(t => report.tables[t].rows === sourceCounts[t]);
    check('row counts equal the source for every table', countOk);

    // 2. Schema details that the app relies on
    const pk = await client.query(`SELECT COUNT(*)::int c FROM information_schema.table_constraints WHERE table_name='orders' AND constraint_type='PRIMARY KEY'`);
    check('orders keeps its primary key', pk.rows[0].c === 1);
    const ident = await client.query(`SELECT column_default d FROM information_schema.columns WHERE table_name='orders' AND column_name='id'`);
    check('orders.id auto-increments (nextval default)', /nextval/.test(ident.rows[0].d || ''));
    const money = await client.query(`SELECT data_type t FROM information_schema.columns WHERE table_name='orders' AND column_name='total'`);
    check('money columns are double precision as in SQLite REAL', money.rows[0].t === 'double precision');

    // 3. Tampering after the copy must be caught by verification
    await client.query(`UPDATE orders SET total = total + 1 WHERE id = (SELECT MIN(id) FROM orders)`);
    const tampered = await verify({ sqlitePath: src, client, report });
    check('a changed row after the copy is detected', !tampered.ok && tampered.mismatches.some(m => m.table === 'orders'));
  });

  // 4. Type mismatch in the source aborts and leaves nothing behind
  const bad = path.join(tmp, 'bad.db');
  fs.copyFileSync(fixture, bad);
  const badDb = new Database(bad);
  badDb.prepare("UPDATE orders SET total = 'abc' WHERE id = (SELECT MIN(id) FROM orders)").run();
  badDb.close();
  await withDb('mismatch', async (client) => {
    let err = null;
    try { await migrate({ sqlitePath: bad, client }); } catch (e) { err = e; }
    check('a text value in a REAL column aborts the migration', !!err && /type mismatch/.test(err.message), err ? err.message : 'no error');
    const left = await client.query("SELECT COUNT(*)::int c FROM information_schema.tables WHERE table_schema='public'");
    check('failed copy rolls back (no tables left)', left.rows[0].c === 0);
  });

  // 5. Source file never changed
  check('the fixture file is byte-identical after the run', sha(fixture) === fixtureHash);

  // 6. Schema generator is deterministic
  const s1 = buildSchema(new Database(src, { readonly: true }));
  const s2 = buildSchema(new Database(src, { readonly: true }));
  check('generated DDL is identical across runs', JSON.stringify(s1.ddl) === JSON.stringify(s2.ddl));
  check('deferred items are reported, not silently dropped', s1.deferred.length > 0);

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`\nPhase 7a PostgreSQL suite: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error('Suite error:', e); process.exit(1); });
