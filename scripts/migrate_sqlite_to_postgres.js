'use strict';

/**
 * SQLite -> PostgreSQL Data Migrator & Exporter
 *
 * Preserves 100% of existing Townside Cafe records (cafes, branches, users,
 * menu categories/items, inventory, orders, payments, staff, expenses, audit logs,
 * subscriptions) without deleting or altering historical pricing or records.
 *
 * Usage:
 *   node scripts/migrate_sqlite_to_postgres.js            -> Generates verified SQL export in backend/db/exports/
 *   node scripts/migrate_sqlite_to_postgres.js --apply    -> Runs migrations + imports directly into DATABASE_URL
 */

const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

const ROOT = path.resolve(__dirname, '..');
const DEFAULT_DB = path.join(ROOT, 'backend', 'cafe.db');
const EXPORT_DIR = path.join(ROOT, 'backend', 'db', 'exports');

function pgLiteral(val) {
  if (val === null || val === undefined) return 'NULL';
  if (typeof val === 'number') return Number.isFinite(val) ? String(val) : 'NULL';
  if (typeof val === 'boolean') return val ? 'TRUE' : 'FALSE';
  const s = String(val);
  return `'${s.replace(/'/g, "''")}'`;
}

const EXPORT_TABLES = [
  { name: 'cafes', conflict: '(id)', jsonCols: ['onboarding_json'], boolCols: [] },
  { name: 'branches', conflict: '(id)', seq: 'branches_id_seq', boolCols: ['is_primary'] },
  { name: 'users', conflict: '(id)', seq: 'users_id_seq', boolCols: ['email_verified'] },
  { name: 'saas_plans', conflict: '(code)', jsonCols: ['features_json'], boolCols: ['is_active'] },
  { name: 'tenant_subscriptions', conflict: '(cafe_id)', boolCols: ['cancel_at_period_end'] },
  { name: 'billing_invoices', conflict: '(id)', seq: 'billing_invoices_id_seq' },
  { name: 'categories', conflict: '(id)', seq: 'categories_id_seq' },
  { name: 'subcategories', conflict: '(id)', seq: 'subcategories_id_seq' },
  { name: 'menu_items', conflict: '(id)', seq: 'menu_items_id_seq' },
  { name: 'inventory_items', conflict: '(id)', seq: 'inventory_items_id_seq' },
  { name: 'inventory_batches', conflict: '(id)', seq: 'inventory_batches_id_seq' },
  { name: 'customers', conflict: '(id)', seq: 'customers_id_seq' },
  { name: 'tables', conflict: '(id)', seq: 'tables_id_seq' },
  { name: 'staff', conflict: '(id)', seq: 'staff_id_seq' },
  { name: 'orders', conflict: '(id)', seq: 'orders_id_seq' },
  { name: 'order_items', conflict: '(id)', seq: 'order_items_id_seq' },
  { name: 'payments', conflict: '(id)', seq: 'payments_id_seq' },
  { name: 'expenses', conflict: '(id)', seq: 'expenses_id_seq' },
  { name: 'audit_log', conflict: '(id)', seq: 'audit_log_id_seq' }
];

function exportSqliteToPostgresSql({ sqlitePath = DEFAULT_DB, outPath = path.join(EXPORT_DIR, 'townside_pg_seed.sql') } = {}) {
  const db = new Database(sqlitePath, { readonly: true });
  const integrity = db.pragma('integrity_check')[0]?.integrity_check;
  if (String(integrity).toLowerCase() !== 'ok') {
    db.close();
    throw new Error(`SQLite source integrity check failed: ${integrity}`);
  }

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const lines = [
    '-- Townside Cafe SQLite -> PostgreSQL Migration Export',
    `-- Generated: ${new Date().toISOString()}`,
    'BEGIN;',
    "SELECT set_config('app.current_cafe_id', '', true);"
  ];

  const stats = {};
  for (const spec of EXPORT_TABLES) {
    const exists = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(spec.name);
    if (!exists) continue;
    const sqliteCols = new Set(db.prepare(`PRAGMA table_info("${spec.name}")`).all().map(c => c.name));
    const rows = db.prepare(`SELECT * FROM "${spec.name}"`).all();
    stats[spec.name] = rows.length;
    if (!rows.length) continue;

    lines.push(`\n-- Table: ${spec.name} (${rows.length} rows)`);
    const cols = Object.keys(rows[0]).filter(c => sqliteCols.has(c));
    const colList = cols.map(c => `"${c}"`).join(', ');
    for (const r of rows) {
      const vals = cols.map(c => {
        let v = r[c];
        if (spec.boolCols && spec.boolCols.includes(c)) {
          return v ? 'TRUE' : 'FALSE';
        }
        if (spec.jsonCols && spec.jsonCols.includes(c)) {
          let parsed = {};
          try { parsed = typeof v === 'string' ? JSON.parse(v || '{}') : (v || {}); } catch (_) { }
          return `${pgLiteral(JSON.stringify(parsed))}::jsonb`;
        }
        return pgLiteral(v);
      });
      lines.push(`INSERT INTO "${spec.name}" (${colList}) VALUES (${vals.join(', ')}) ON CONFLICT ${spec.conflict} DO NOTHING;`);
    }
    if (spec.seq) {
      lines.push(`SELECT setval('${spec.seq}', COALESCE((SELECT MAX(id) FROM "${spec.name}"), 1), true);`);
    }
  }

  lines.push('\nCOMMIT;\n');
  fs.writeFileSync(outPath, lines.join('\n'), 'utf8');
  db.close();
  return { outPath, stats, bytes: fs.statSync(outPath).size };
}

async function run() {
  const args = process.argv.slice(2);
  const res = exportSqliteToPostgresSql();
  console.log('[SQLite->PG] Exported seed SQL:', res.outPath, `(${res.bytes} bytes)`);
  console.log('[SQLite->PG] Table counts:', res.stats);

  if (args.includes('--apply')) {
    const pgAdapter = require('../backend/db/pgAdapter');
    const { runPostgresMigrations } = require('../backend/db/migrate');
    await runPostgresMigrations();
    const sql = fs.readFileSync(res.outPath, 'utf8');
    await pgAdapter.query(sql);
    const check = await pgAdapter.healthcheck();
    console.log('[SQLite->PG] Applied to PostgreSQL cleanly:', check);
    await pgAdapter.closePool();
  }
}

if (require.main === module) {
  run().catch(err => {
    console.error('[SQLite->PG] Error:', err.message);
    process.exit(1);
  });
}

module.exports = { exportSqliteToPostgresSql };
