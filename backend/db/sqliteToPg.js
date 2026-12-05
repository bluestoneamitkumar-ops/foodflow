'use strict';

/**
 * Phase 7a — SQLite -> PostgreSQL schema generator, copier and verifier.
 *
 * - Reads the SOURCE SQLite file read-only (never writes to it).
 * - Generates PostgreSQL DDL from the live SQLite schema: every table, column, primary key,
 *   UNIQUE constraint, CHECK constraint, plain index and foreign key.
 * - Foreign keys are added AFTER the rows are copied. Before copying, `findOrphans` lists every
 *   child row whose parent is missing; if any exist the migration refuses to start (7b).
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

/**
 * Columns declared INTEGER in SQLite that the application also writes TEXT into (SQLite's affinity
 * allows it; PostgreSQL does not). Stored as TEXT in PostgreSQL; numeric values are converted to
 * their decimal string so the copy and its digest stay exact. Found by the branches parity suite:
 * branch transfers write "TR-<id>" into stock_movements.reference_id. Extend this list only after
 * checking the code that writes the column.
 */
const TEXT_COERCED = { stock_movements: ['reference_id'], audit_log: ['entity_id'] };
const isTextCoerced = (table, column) => (TEXT_COERCED[table] || []).includes(column);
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
  if (/^CURRENT_DATE$/i.test(d)) return "to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD')";
  if (/^NULL$/i.test(d)) return null;
  if (/^-?\d+(\.\d+)?$/.test(d)) return d;
  if (/^'.*'$/s.test(d)) return d;
  if (/^"(.*)"$/s.test(d)) return `'${d.slice(1, -1).replace(/'/g, "''")}'`;   // "combo" -> 'combo'
  throw new Error(`Unsupported SQLite default for ${type}: ${d}`);
}

/** Bodies of every CHECK (...) in a CREATE TABLE statement, balanced parentheses. */
function checkExpressions(sql) {
  const out = [];
  const re = /CHECK\s*\(/gi;
  let m;
  while ((m = re.exec(sql))) {
    let depth = 0, j = m.index + m[0].length - 1;
    for (; j < sql.length; j++) {
      if (sql[j] === '(') depth++;
      else if (sql[j] === ')') { depth--; if (depth === 0) break; }
    }
    out.push(sql.slice(m.index + m[0].length, j).trim());
  }
  return out;
}

const FK_ACTIONS = new Set(['NO ACTION', 'RESTRICT', 'CASCADE', 'SET NULL', 'SET DEFAULT']);
function normaliseAction(a) {
  const v = String(a || 'NO ACTION').toUpperCase();
  if (!FK_ACTIONS.has(v)) throw new Error(`Unknown foreign key action: ${a}`);
  return v;
}

/**
 * Child rows whose foreign key points at nothing. Same rule as SQLite's own check: NULL is allowed.
 * Returns [{ child, column, parent, count }]; an empty list means the copy may run.
 */
function findOrphans(sqlite) {
  const out = [];
  const tables = sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all().map(r => r.name);
  for (const t of tables) {
    const groups = new Map();
    for (const f of sqlite.prepare(`PRAGMA foreign_key_list(${quoteIdent(t)})`).all()) {
      if (!groups.has(f.id)) groups.set(f.id, { parent: f.table, cols: [], refs: [] });
      groups.get(f.id).cols.push(f.from);
      groups.get(f.id).refs.push(f.to);
    }
    for (const g of groups.values()) {
      const parentCols = g.refs.every(r => r) ? g.refs
        : sqlite.prepare(`PRAGMA table_info(${quoteIdent(g.parent)})`).all().filter(c => c.pk > 0).sort((a, b) => a.pk - b.pk).map(c => c.name);
      if (!parentCols.length || parentCols.length !== g.cols.length) continue;
      const notNull = g.cols.map(c => `x.${quoteIdent(c)} IS NOT NULL`).join(' AND ');
      const join = g.cols.map((c, i) => `p.${quoteIdent(parentCols[i])} = x.${quoteIdent(c)}`).join(' AND ');
      const row = sqlite.prepare(
        `SELECT COUNT(*) AS c FROM ${quoteIdent(t)} x WHERE ${notNull} AND NOT EXISTS (SELECT 1 FROM ${quoteIdent(g.parent)} p WHERE ${join})`
      ).get();
      if (row.c > 0) out.push({ child: t, columns: g.cols, parent: g.parent, count: row.c });
    }
  }
  return out;
}

/** Build the PostgreSQL DDL for every user table of an open SQLite database. */
function buildSchema(sqlite) {
  const tables = sqlite.prepare("SELECT name, sql FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all();
  const ddl = [];
  const fkDdl = [];
  const deferred = [];
  const info = {};

  for (const { name, sql } of tables) {
    const cols = sqlite.prepare(`PRAGMA table_info(${quoteIdent(name)})`).all();
    const fks = sqlite.prepare(`PRAGMA foreign_key_list(${quoteIdent(name)})`).all();
    if (/CHECK\s*\(/i.test(sql) && checkExpressions(sql).length === 0) deferred.push(`${name}: CHECK not parsed`);

    const pkCols = cols.filter(c => c.pk > 0).sort((a, b) => a.pk - b.pk);
    const singleIntPk = pkCols.length === 1 && INTEGER_TYPES.test(pkCols[0].type || '');
    const autoinc = singleIntPk && /AUTOINCREMENT/i.test(sql);

    const lines = cols.map(c => {
      let type = isTextCoerced(name, c.name) ? 'TEXT' : pgType(c.type);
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

    for (const expr of checkExpressions(sql)) lines.push(`CHECK (${expr})`);
    ddl.push(`CREATE TABLE ${quoteIdent(name)} (\n  ${lines.join(',\n  ')}\n);`);

    // Foreign keys: grouped by SQLite's constraint id, added after the copy.
    const groups = new Map();
    for (const f of fks) {
      if (!groups.has(f.id)) groups.set(f.id, { table: f.table, on_delete: f.on_delete, on_update: f.on_update, cols: [], refs: [] });
      const g = groups.get(f.id);
      g.cols.push(f.from);
      g.refs.push(f.to);
    }
    for (const [id, g] of groups) {
      let refs = g.refs;
      if (refs.some(r => r === null || r === undefined)) {
        // REFERENCES parent with no column list means the parent's primary key
        refs = sqlite.prepare(`PRAGMA table_info(${quoteIdent(g.table)})`).all().filter(c => c.pk > 0).sort((a, b) => a.pk - b.pk).map(c => c.name);
      }
      const cname = `fk_${name}_${id}`;
      fkDdl.push(`ALTER TABLE ${quoteIdent(name)} ADD CONSTRAINT ${quoteIdent(cname)} FOREIGN KEY (${g.cols.map(quoteIdent).join(', ')}) REFERENCES ${quoteIdent(g.table)} (${refs.map(quoteIdent).join(', ')}) ON DELETE ${normaliseAction(g.on_delete)} ON UPDATE ${normaliseAction(g.on_update)};`);
    }
    info[name] = { columns: cols.map(c => ({ name: c.name, type: isTextCoerced(name, c.name) ? 'TEXT' : pgType(c.type), sqlite: String(c.type || '').toUpperCase(), serial: !!(autoinc && c.pk), coerce: isTextCoerced(name, c.name) })) };
  }

  // Plain (non-unique, non-PK) indexes, straight from SQLite: their syntax is compatible.
  const indexes = sqlite.prepare("SELECT name, tbl_name, sql FROM sqlite_master WHERE type='index' AND sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY name").all();
  for (const ix of indexes) {
    const sqlText = ix.sql.replace(/^CREATE\s+(UNIQUE\s+)?INDEX\s+(IF\s+NOT\s+EXISTS\s+)?/i, (m, u) => `CREATE ${u || ''}INDEX IF NOT EXISTS `);
    ddl.push(`${sqlText};`);
  }
  return { ddl, fkDdl, deferred, tables: info };
}

function normaliseValue(v, col) {
  if (v === null || v === undefined) return null;
  if (col.coerce && typeof v === 'number') return String(v);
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

    const orphans = findOrphans(sqlite);
    if (orphans.length) {
      const err = new Error(`orphan rows found; fix or confirm them before migrating: ${JSON.stringify(orphans)}`);
      err.orphans = orphans;
      throw err;
    }

    const { ddl, fkDdl, deferred, tables } = buildSchema(sqlite);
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
      // Identity sequences must continue after the copied ids, or the next insert reuses id 1.
      for (const [name, meta] of Object.entries(tables)) {
        for (const c of meta.columns) {
          if (!c.serial) continue;
          await client.query(`SELECT setval(pg_get_serial_sequence($1, $2), COALESCE((SELECT MAX(${quoteIdent(c.name)}) FROM ${quoteIdent(name)}), 0) + 1, false)`,
            [quoteIdent(name), c.name]);
        }
      }
      // Foreign keys after the copy, so load order does not matter. A violation here rolls back everything.
      for (const stmt of fkDdl) await client.query(stmt);
      report.foreignKeys = fkDdl.length;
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
        if (c.coerce) return v === null || v === undefined ? null : String(v);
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

module.exports = { buildSchema, findOrphans, checkExpressions, migrate, verify, pgType, pgDefault };
