'use strict';

/**
 * FoodFlow — numbered schema migrations (Phase 1, task 1.1).
 *
 * Before Phase 1 every schema change ran as ad-hoc "create if missing" code on each start-up, with no record
 * of what ran and no safety copy. New schema changes go here instead:
 *
 *   backend/migrations/NNN_short_name.js   exports { id: 'NNN_short_name', description, touches?: [tables], up(db) }
 *
 * Rules for a migration
 *   - additive only: new tables, new columns, new indexes, new rows in its own new tables. Never DROP, never
 *     DELETE or rewrite existing business rows. If an existing table's rows must change, list it in `touches`.
 *   - idempotent: safe if the objects already exist (CREATE ... IF NOT EXISTS, add-column-if-missing).
 *   - no tenant fallback: never write cafe_id = 'townside' as a default for other tenants.
 *
 * How it runs (applyPending)
 *   1. Nothing pending  -> nothing happens (no copy, no change).
 *   2. A full copy of the database is saved first (VACUUM INTO) and checked: PRAGMA integrity_check, plus a
 *      manifest of every table's row count and a digest of its rows. No verified copy -> no change.
 *   3. Each migration runs in its own transaction and is recorded in schema_migrations.
 *   4. Afterwards the database is checked again: integrity, and every table that existed before still has the
 *      same rows (same count, same digest over its old columns) unless the migration listed it in `touches`.
 *      A failed check throws and names the copy to restore from.
 *
 * Roll back = restore the pre-migration copy with `node scripts/migrate.js restore` (server stopped).
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MIGRATIONS_DIR = __dirname;

function loadMigrations(dir = MIGRATIONS_DIR) {
  const files = fs.readdirSync(dir).filter(f => /^\d{3}_[a-z0-9_]+\.js$/.test(f)).sort();
  const seen = new Set();
  return files.map((f) => {
    const m = require(path.join(dir, f));
    const id = f.replace(/\.js$/, '');
    if (m.id !== id) throw new Error(`Migration ${f}: id must be '${id}'`);
    if (typeof m.up !== 'function') throw new Error(`Migration ${f}: missing up(db)`);
    if (seen.has(id)) throw new Error(`Migration ${id} defined twice`);
    seen.add(id);
    const checksum = crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, f))).digest('hex').slice(0, 16);
    return { ...m, checksum, touches: m.touches || [] };
  });
}

function ensureMigrationsTable(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    id TEXT PRIMARY KEY,
    description TEXT,
    checksum TEXT,
    applied_at TEXT NOT NULL,
    duration_ms INTEGER,
    backup_file TEXT
  )`);
}

function appliedIds(db) {
  // Read-only friendly: a database that never ran a migration simply has no table yet.
  const has = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='schema_migrations'").get();
  if (!has) return new Set();
  return new Set(db.prepare('SELECT id FROM schema_migrations').all().map(r => r.id));
}

function pendingMigrations(db, list = loadMigrations()) {
  const done = appliedIds(db);
  return list.filter(m => !done.has(m.id));
}

// Whole-database reads must see every tenant's rows: bypass the tenant guard's SQL rewrite.
const rawPrepare = (db, sql) => (db.__rawPrepare ? db.__rawPrepare(sql) : db.prepare(sql));
const qi = (n) => `"${String(n).replace(/"/g, '""')}"`;

/** Row count + digest of every user table (digest over the given columns, ordered by rowid when available). */
function tableManifest(db) {
  const out = {};
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map(r => r.name);
  for (const t of tables) {
    const cols = db.prepare(`PRAGMA table_info(${qi(t)})`).all().map(c => c.name);
    out[t] = { columns: cols, ...tableDigest(db, t, cols) };
  }
  return out;
}

function tableDigest(db, table, cols) {
  const h = crypto.createHash('sha256');
  let count = 0;
  const select = `SELECT ${cols.map(qi).join(', ')} FROM ${qi(table)}`;
  let rows;
  try { rows = rawPrepare(db, `${select} ORDER BY rowid`).raw().iterate(); }
  catch (_) { rows = rawPrepare(db, `${select} ORDER BY ${cols.map(qi).join(', ')}`).raw().iterate(); } // WITHOUT ROWID tables
  for (const r of rows) {
    count++;
    h.update(JSON.stringify(r, (k, v) => (Buffer.isBuffer(v) ? v.toString('base64') : (typeof v === 'bigint' ? String(v) : v))));
    h.update('\n');
  }
  return { rows: count, digest: h.digest('hex') };
}

function integrityOk(db) {
  const r = db.prepare('PRAGMA integrity_check').get();
  return !!r && String(Object.values(r)[0]).toLowerCase() === 'ok';
}

const KEEP_COPIES = 10;
// Keep the newest `keep` copies with this label (and their manifests); older ones are removed.
function pruneOld(dir, label, keep) {
  try {
    const old = fs.readdirSync(dir).filter(f => f.startsWith(`${label}-`) && f.endsWith('.db')).sort().reverse().slice(keep);
    for (const f of old) {
      for (const x of [f, `${f}.manifest.json`]) { try { fs.unlinkSync(path.join(dir, x)); } catch (_) { } }
    }
  } catch (_) { }
}

/**
 * Save and verify a full copy. Returns { file, manifestFile, manifest }.
 * `Database` is better-sqlite3 (passed in so this module has no hard dependency for tests/tools).
 */
function backupAndVerify(db, Database, backupDir, label = 'pre-migrate') {
  fs.mkdirSync(backupDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const file = path.join(backupDir, `${label}-${stamp}.db`);
  db.prepare('VACUUM INTO ?').run(file);
  const manifest = tableManifest(db);
  const copy = new Database(file, { readonly: true, fileMustExist: true });
  try {
    if (!integrityOk(copy)) throw new Error(`backup ${file} failed PRAGMA integrity_check`);
    for (const [t, m] of Object.entries(manifest)) {
      const c = tableDigest(copy, t, m.columns);
      if (c.rows !== m.rows || c.digest !== m.digest) throw new Error(`backup ${file} differs from the database in table ${t}`);
    }
  } finally { copy.close(); }
  const manifestFile = `${file}.manifest.json`;
  fs.writeFileSync(manifestFile, JSON.stringify({ created_at: new Date().toISOString(), tables: manifest }, null, 1));
  pruneOld(backupDir, label, KEEP_COPIES);
  return { file, manifestFile, manifest };
}

/** Every table that existed before still holds the same rows (old columns), except tables listed in `touched`. */
function verifyPreserved(db, before, touched = new Set()) {
  const problems = [];
  if (!integrityOk(db)) problems.push('PRAGMA integrity_check failed');
  for (const [t, m] of Object.entries(before)) {
    if (touched.has(t)) continue;
    const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t);
    if (!exists) { problems.push(`table ${t} disappeared`); continue; }
    const now = db.prepare(`PRAGMA table_info(${qi(t)})`).all().map(c => c.name);
    const lost = m.columns.filter(c => !now.includes(c));
    if (lost.length) { problems.push(`table ${t} lost column(s) ${lost.join(', ')}`); continue; }
    const d = tableDigest(db, t, m.columns);
    if (d.rows !== m.rows) problems.push(`table ${t}: ${m.rows} rows before, ${d.rows} after`);
    else if (d.digest !== m.digest) problems.push(`table ${t}: existing rows changed`);
  }
  return problems;
}

/**
 * Apply pending migrations with the backup gate. Options:
 *   Database   better-sqlite3 constructor (required when something is pending)
 *   backupDir  where the safety copy goes (default: <db folder>/backups/pre-migrate)
 *   dbPath     path of the database file (used for the default backupDir)
 *   list       migrations to consider (default: files in this folder)
 *   log        logger
 * Returns { applied: [ids], backup: file|null }.
 */
function applyPending(db, { Database, dbPath, backupDir, list, log = console.log } = {}) {
  const pending = pendingMigrations(db, list);
  if (!pending.length) return { applied: [], backup: null };
  if (!Database) throw new Error('applyPending needs the better-sqlite3 constructor');
  const dir = backupDir || path.join(path.dirname(dbPath || db.name), 'backups', 'pre-migrate');
  const { file, manifest } = backupAndVerify(db, Database, dir);
  ensureMigrationsTable(db);
  log(`[Migrations] ${pending.length} pending; verified backup saved first: ${file}`);

  const touched = new Set();
  const applied = [];
  for (const m of pending) {
    const t0 = Date.now();
    const run = db.transaction(() => {
      m.up(db);
      db.prepare('INSERT INTO schema_migrations (id, description, checksum, applied_at, duration_ms, backup_file) VALUES (?, ?, ?, ?, ?, ?)')
        .run(m.id, m.description || '', m.checksum, new Date().toISOString(), Date.now() - t0, file);
    });
    try { run(); }
    catch (err) {
      throw new Error(`Migration ${m.id} failed and was rolled back (${err.message}). Earlier migrations in this run: ${applied.join(', ') || 'none'}. Pre-migration copy: ${file}`);
    }
    m.touches.forEach(x => touched.add(x));
    applied.push(m.id);
    log(`[Migrations] applied ${m.id}`);
  }
  touched.add('schema_migrations');
  const problems = verifyPreserved(db, manifest, touched);
  if (problems.length) {
    throw new Error(`Post-migration check failed: ${problems.join('; ')}. Restore from ${file} (node scripts/migrate.js restore).`);
  }
  return { applied, backup: file };
}

module.exports = {
  loadMigrations, ensureMigrationsTable, pendingMigrations, appliedIds,
  tableManifest, tableDigest, integrityOk, backupAndVerify, verifyPreserved, applyPending,
  MIGRATIONS_DIR
};
