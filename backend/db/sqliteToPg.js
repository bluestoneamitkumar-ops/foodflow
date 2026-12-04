'use strict';

/**
 * Phase 7a — SQLite -> PostgreSQL schema generator, copier and verifier.
 *
 * - Reads the SOURCE SQLite file read-only (never writes to it).
 * - Generates PostgreSQL DDL from the live SQLite schema: every table, column, primary key,
 *   UNIQUE constraint and plain index. Foreign keys and CHECK constraints are NOT created in 7a
 *   (existing SQLite data may contain orphans); they are listed in `deferred` for 7b.
 * - Copies rows with parameterised batches. Refuses to coerce: a value whose SQLite storage
 *   class does not match the column's affinity aborts the migration instead of being changed.
 * - Verifies every table: row count AND an order-independent SHA-256 over all rows, computed the
 *   same way on both sides. Any difference fails the run.
 *
 * Storage choices (keep the application's SQL working unchanged):
 *   INTEGER -> BIGINT (AUTOINCREMENT primary key -> BIGSERIAL-style identity via DEFAULT nextval)
 *   REAL -> DOUBLE PRECISION, TEXT/DATETIME -> TEXT (dates stay text exactly as SQLite stores them)
 *   Booleans stay 0/1 integers, as in SQLite.
 */

const crypto = require('crypto');
const Database = require('better-sqlite3');

const INTEGER_TYPES = /INT/i;
const REAL_TYPES = /REAL|FLOA|DOUB/i;

function quoteIdent(name) {
  return `"${String(name).replace(/"/g, '""')}"`;
}

function pgType(sqliteType) {
  const t = String(sqliteType || '').toUpperCase();
  if (INTEGER_TYPES.test(t)) return 'BIGINT';
  if (REAL_TYPES.test(t)) return 'DOUBLE PRECISION';
  return 'TEXT';
}

// SQLite defaults are SQL expressions; translate the few that appear in this schema.
function pgDefault(dflt, type) {
  if (dflt === null || dflt === undefined) return null;
  const d = String(dflt).trim();
  if (/^CURRENT_TIMESTAMP$/i.test(d)) return "to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')";
  if (/^NULL$/i.test(d)) return null;
  if (/^-?\d+(\.\d+)?$/.test(d)) return d;
  if (/^'.*'$/s.test(d)) return d;
  if (/^"(.*)"$/s.test(d)) return `'${d.slice(1, -1).replace(/'/g, "''")}'`;   // "combo" -> 'combo'
  throw new Error(`Unsupported SQLite default for ${type}: ${d}`);
}

/** Build the PostgreSQL DDL for every user table of an open SQLite database. */
function buildSchema(sqlite) {
  const tables = sqlite.prepare("SELECT name, sql FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all();
  const ddl = [];
  const deferred = [];
  const info = {};

  for (const { name, sql } of tables) {
    const cols = sqlite.prepare(`PRAGMA table_info(${quoteIdent(name)})`).all();
    const fks = sqlite.prepare(`PRAGMA foreign_key_list(${quoteIdent(name)})`).all();
    if (fks.length) deferred.push(`${name}: ${fks.length} foreign key(s)`);
    if (/CHECK\s*\(/i.test(sql)) deferred.push(`${name}: CHECK constraint(s)`);

    const pkCols = cols.filter(c => c.pk > 0).sort((a, b) => a.pk - b.pk);
    const singleIntPk = pkCols.length === 1 && INTEGER_TYPES.test(pkCols[0].type || '');
    const autoinc = singleIntPk && /AUTOINCREMENT/i.test(sql);

    const lines = cols.map(c => {
      let type = pgType(c.type);
      let line = `${quoteIdent(c.name)} ${type}`;
      if (singleIntPk && c.pk && autoinc) {
        line = `${quoteIdent(c.name)} BIGSERIAL`;
      } else {
        const d = pgDefault(c.dflt_value, type);
        if (d !== null) line += ` DEFAULT ${d}`;
        if (c.notnull) line += ' NOT NULL';
      }
      return line;
    });
    if (pkCols.length) {
      lines.push(`PRIMARY KEY (${pkCols.map(c => quoteIdent(c.name)).join(', ')})`);
    }

    // UNIQUE constraints created in SQLite (origin 'u'); the PK index is covered above.
    const uniques = sqlite.prepare(`PRAGMA index_list(${quoteIdent(name)})`).all().filter(i => i.origin === 'u' && i.unique);
    for (const u of uniques) {
      const ucols = sqlite.prepare(`PRAGMA index_info(${quoteIdent(u.name)})`).all().sort((a, b) => a.seqno - b.seqno);
      if (ucols.some(c => c.name === null)) { deferred.push(`${name}: expression UNIQUE ${u.name}`); continue; }
      lines.push(`UNIQUE (${ucols.map(c => quoteIdent(c.name)).join(', ')})`);
    }

    ddl.push(`CREATE TABLE ${quoteIdent(name)} (\n  ${lines.join(',\n  ')}\n);`);
    info[name] = { columns: cols.map(c => ({ name: c.name, type: pgType(c.type), sqlite: String(c.type || '').toUpperCase() })) };
  }

  // Plain (non-unique, non-PK) indexes, straight from SQLite: their syntax is compatible.
  const indexes = sqlite.prepare("SELECT name, tbl_name, sql FROM sqlite_master WHERE type='index' AND sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY name").all();
  for (const ix of indexes) {
    const sqlText = ix.sql.replace(/^CREATE\s+(UNIQUE\s+)?INDEX\s+(IF\s+NOT\s+EXISTS\s+)?/i, (m, u) => `CREATE ${u || ''}INDEX IF NOT EXISTS `);
    ddl.push(`${sqlText};`);
  }
  return { ddl, deferred, tables: info };
}

function normaliseValue(v, col) {
  if (v === null || v === undefined) return null;
  if (col.type === 'TEXT') {
    if (typeof v !== 'string') throw new TypeError(`type mismatch: ${col.name} is TEXT but holds ${typeof v}`);
    return v;
  }
  if (col.type === 'BIGINT') {
    if (typeof v !== 'number' || !Number.isInteger(v)) throw new TypeError(`type mismatch: ${col.name} is INTEGER but holds ${typeof v === 'number' ? 'a real' : typeof v}`);
    return v;
  }
  // DOUBLE PRECISION accepts integers and reals
  if (typeof v !== 'number') throw new TypeError(`type mismatch: ${col.name} is REAL but holds ${typeof v}`);
  return v;
}

function rowHash(values) {
  return crypto.createHash('sha256').update(JSON.stringify(values)).digest('hex');
}

/** Order-independent digest of a table: hash each row, sort the hashes, hash the list. */
function digest(rowHashes) {
  rowHashes.sort();
  return crypto.createHash('sha256').update(rowHashes.join('\n')).digest('hex');
}

/**
 * Copy every table into an EMPTY PostgreSQL database, then verify.
 * `pg` is passed in so the caller decides the connection (and tests can use a local server).
 */
async function migrate({ sqlitePath, client, batchSize = 500, log = () => { } }) {
  const sqlite = new Database(sqlitePath, { readonly: true, fileMustExist: true });
  const report = { tables: {}, deferred: [], ok: false };
  try {
    const integrity = sqlite.pragma('integrity_check', { simple: true });
    if (integrity !== 'ok') throw new Error(`SQLite integrity_check failed: ${integrity}`);

    const { ddl, deferred, tables } = buildSchema(sqlite);
    report.deferred = deferred;

    await client.query('BEGIN');
    try {
      for (const stmt of ddl) await client.query(stmt);
      for (const [name, meta] of Object.entries(tables)) {
        const colDefs = meta.columns;
        const colList = colDefs.map(c => quoteIdent(c.name)).join(', ');
        const srcRows = sqlite.prepare(`SELECT ${colList} FROM ${quoteIdent(name)} ORDER BY rowid`).all();
        const hashes = [];
        for (let i = 0; i < srcRows.length; i += batchSize) {
          const batch = srcRows.slice(i, i + batchSize);
          const params = [];
          const tuples = batch.map(row => {
            const vals = colDefs.map(c => {
              const v = normaliseValue(row[c.name], c);
              params.push(v);
              return `$${params.length}`;
            });
            return `(${vals.join(', ')})`;
          });
          if (tuples.length) {
            await client.query(`INSERT INTO ${quoteIdent(name)} (${colList}) VALUES ${tuples.join(', ')}`, params);
          }
        }
        for (const row of srcRows) {
          hashes.push(rowHash(colDefs.map(c => normaliseValue(row[c.name], c))));
        }
        report.tables[name] = { rows: srcRows.length, digest: digest(hashes) };
        log(`[sqlite->pg] ${name}: ${srcRows.length} rows`);
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    }
    report.ok = true;
    return report;
  } finally {
    sqlite.close();
  }
}

/** Re-read every table from PostgreSQL and compare with the SQLite digests. */
async function verify({ sqlitePath, client, report }) {
  const sqlite = new Database(sqlitePath, { readonly: true, fileMustExist: true });
  const mismatches = [];
  try {
    const { tables } = buildSchema(sqlite);
    for (const [name, meta] of Object.entries(tables)) {
      const colDefs = meta.columns;
      const colList = colDefs.map(c => quoteIdent(c.name)).join(', ');
      const res = await client.query(`SELECT ${colList} FROM ${quoteIdent(name)}`);
      const hashes = res.rows.map(row => rowHash(colDefs.map(c => {
        const v = row[c.name];
        // int8 comes back as string unless the caller parsed it; the copy stored Number values
        return c.type === 'BIGINT' && typeof v === 'string' ? Number(v) : (v === undefined ? null : v);
      })));
      const expected = report.tables[name];
      const got = { rows: res.rows.length, digest: digest(hashes) };
      if (!expected || expected.rows !== got.rows || expected.digest !== got.digest) {
        mismatches.push({ table: name, expected: expected || null, got });
      }
    }
  } finally {
    sqlite.close();
  }
  return { ok: mismatches.length === 0, mismatches };
}

module.exports = { buildSchema, migrate, verify, pgType, pgDefault };
