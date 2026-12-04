'use strict';

/**
 * Phase 7a CLI: copy a SQLite FoodFlow database into an EMPTY PostgreSQL database and verify it.
 *
 *   node scripts/migrate_sqlite_to_pg.js --source <file.db> --target <postgresql://...> [--dry-run]
 *
 * --dry-run  prints the generated DDL summary and the row counts; connects to nothing.
 * The source is opened read-only. The target must have no tables in the public schema.
 * The live server keeps using SQLite; this tool does not switch it. See docs/PHASE7_POSTGRES.md.
 */

const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

function arg(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : null;
}

async function main() {
  const source = arg('--source');
  const target = arg('--target') || process.env.DATABASE_URL;
  const dryRun = process.argv.includes('--dry-run');
  if (!source || !fs.existsSync(source)) throw new Error('--source <file.db> is required and must exist');
  const { buildSchema, migrate, verify } = require('../backend/db/sqliteToPg');

  if (dryRun) {
    const db = new Database(path.resolve(source), { readonly: true, fileMustExist: true });
    const s = buildSchema(db);
    const counts = Object.fromEntries(s.ddl.filter(x => x.startsWith('CREATE TABLE')).map(x => [x.match(/"([^"]+)"/)[1], 0]));
    console.log(`[dry-run] ${Object.keys(counts).length} tables, ${s.ddl.length - Object.keys(counts).length} indexes`);
    console.log('[dry-run] deferred (not created in 7a):', s.deferred.length ? s.deferred : 'none');
    db.close();
    return;
  }
  if (!target) throw new Error('--target <postgresql://...> (or DATABASE_URL) is required');

  const { Client } = require('pg');
  const client = new Client({ connectionString: target, ssl: process.env.PG_SSL === 'true' ? { rejectUnauthorized: false } : undefined });
  await client.connect();
  try {
    const existing = await client.query("SELECT COUNT(*)::int c FROM information_schema.tables WHERE table_schema = 'public'");
    if (existing.rows[0].c > 0) throw new Error('target database is not empty; use a new database');
    const report = await migrate({ sqlitePath: path.resolve(source), client, log: m => console.log(m) });
    const v = await verify({ sqlitePath: path.resolve(source), client, report });
    if (!v.ok) throw new Error(`verification failed: ${JSON.stringify(v.mismatches.slice(0, 3))}`);
    console.log(`[sqlite->pg] OK: ${Object.keys(report.tables).length} tables verified. Deferred: ${report.deferred.length}`);
  } finally {
    await client.end();
  }
}

main().catch(e => { console.error('[sqlite->pg] FAILED:', e.message); process.exit(1); });
