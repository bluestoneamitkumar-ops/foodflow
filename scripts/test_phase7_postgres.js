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

    // 2b. New rows after the copy get fresh ids (the sequence continues after the copied ids)
    const maxBefore = await client.query('SELECT MAX(id)::int AS m FROM audit_log');
    const ins = await client.query(`INSERT INTO audit_log (cafe_id, entity_type, action) VALUES ('townside', 'phase7', 'seq_check') RETURNING id`);
    check('a new row after the copy gets an id above the copied ids', ins.rows[0].id > maxBefore.rows[0].m, `${ins.rows[0].id} vs ${maxBefore.rows[0].m}`);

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
  check('every CHECK constraint is carried over (none left unparsed)', s1.deferred.length === 0, JSON.stringify(s1.deferred));
  check('all foreign keys are generated (71 in the fixture)', s1.fkDdl.length === 71, String(s1.fkDdl.length));
  // audit_log.entity_id holds text such as 'menu_section' in live data, so it must not become BIGINT
  const auditDdl = s1.ddl.find(d => /CREATE TABLE "?audit_log"?\b/.test(d)) || '';
  check('audit_log.entity_id is TEXT in PostgreSQL (its SQLite values are text)', /"?entity_id"?\s+TEXT\b/.test(auditDdl), auditDdl.slice(0, 160));

  // 7. Foreign keys and CHECK constraints are enforced in PostgreSQL
  await withDb('constraints', async (client) => {
    await migrate({ sqlitePath: src, client });
    let fkErr = null;
    try { await client.query(`INSERT INTO staff_invitations (cafe_id, email) SELECT 'townside', 'x@x.invalid' WHERE FALSE`); } catch (e) { fkErr = e; }
    const fkCount = await client.query(`SELECT COUNT(*)::int c FROM information_schema.table_constraints WHERE constraint_type='FOREIGN KEY'`);
    check('foreign keys exist in PostgreSQL', fkCount.rows[0].c === 71, String(fkCount.rows[0].c));
    let chkErr = null;
    try { await client.query(`UPDATE reward_wallets SET available_points = -1 WHERE id = (SELECT MIN(id) FROM reward_wallets)`); } catch (e) { chkErr = e; }
    check('a CHECK constraint rejects a negative wallet balance', !!chkErr && /check/i.test(chkErr.message), chkErr ? chkErr.message : 'accepted');
    let orphanErr = null;
    try { await client.query(`INSERT INTO orders (cafe_id, order_number, table_id) VALUES ('townside', 'T-1', 999999999)`); } catch (e) { orphanErr = e; }
    check('an order pointing at a missing table is rejected', !!orphanErr && /foreign key/i.test(orphanErr.message), orphanErr ? orphanErr.message : 'accepted');
  });

  // 8. Orphan rows block the copy before anything is written
  const orphanSrc = path.join(tmp, 'orphan.db');
  fs.copyFileSync(fixture, orphanSrc);
  const od = new Database(orphanSrc);
  od.pragma('foreign_keys = OFF');
  od.prepare("INSERT INTO orders (cafe_id, order_number, table_id) VALUES ('townside', 'ORPHAN-1', 999999999)").run();
  od.close();
  await withDb('orphan', async (client) => {
    let err = null;
    try { await migrate({ sqlitePath: orphanSrc, client }); } catch (e) { err = e; }
    check('an orphan order blocks the copy', !!err && /orphan rows found/.test(err.message), err ? err.message.slice(0, 120) : 'no error');
    check('the orphan report names the table and count', !!err && (err.orphans || []).some(o => o.child === 'orders' && o.count === 1));
    const left = await client.query("SELECT COUNT(*)::int c FROM information_schema.tables WHERE table_schema='public'");
    check('nothing is written when orphans exist', left.rows[0].c === 0);
  });

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`\nPhase 7a PostgreSQL suite: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error('Suite error:', e); process.exit(1); });
