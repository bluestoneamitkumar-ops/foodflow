'use strict';

/**
 * Phase 7b: engine-neutral query access.
 *
 * Modules that have moved to the query layer write SQL once, with `?` placeholders, and call
 *   await repo.get(sql, params)   -> first row or null
 *   await repo.all(sql, params)   -> array of rows
 *   await repo.run(sql, params)   -> { changes, lastInsertRowid }
 *   await repo.tx(async (t) => ...)  -> runs the callback in one transaction (COMMIT or ROLLBACK)
 *
 * Rules for SQL used through this layer (so it runs on both engines):
 *   - no `INSERT OR IGNORE` / `INSERT OR REPLACE`: write `ON CONFLICT (cols) DO NOTHING`
 *   - no `?` inside string literals (the PostgreSQL adapter rewrites `?` to `$n` outside literals)
 *   - `ON CONFLICT (cols) DO UPDATE` with `excluded.` is fine on both
 *
 * `asRepo(x)` accepts either a repo or a better-sqlite3 handle, so callers can pass `db` as before.
 */

function toPgPlaceholders(sql) {
  let n = 0;
  let out = '';
  let inStr = null;
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    if (inStr) {
      out += ch;
      if (ch === inStr) {
        if (sql[i + 1] === inStr) { out += sql[++i]; continue; }
        inStr = null;
      }
      continue;
    }
    if (ch === "'" || ch === '"') { inStr = ch; out += ch; continue; }
    if (ch === '?') { out += '$' + (++n); continue; }
    out += ch;
  }
  return out;
}

function makeRepo(engine, exec, tx) {
  const repo = {
    engine,
    async query(sql, params = []) { return exec(sql, params); },
    async get(sql, params = []) {
      const r = await exec(sql, params);
      return r.rows[0] || null;
    },
    async all(sql, params = []) {
      const r = await exec(sql, params);
      return r.rows;
    },
    async run(sql, params = []) {
      const r = await exec(sql, params);
      return { changes: r.rowCount, lastInsertRowid: r.lastInsertRowid ?? null };
    },
    tx,
  };
  return repo;
}

/** better-sqlite3: synchronous under the hood; transactions are explicit so awaits inside them are safe. */
function sqliteRepo(db) {
  const exec = async (sql, params) => {
    const stmt = db.prepare(sql);
    if (stmt.reader) {
      const rows = stmt.all(...params);
      return { rows, rowCount: rows.length };
    }
    const r = stmt.run(...params);
    return { rows: [], rowCount: r.changes, lastInsertRowid: r.lastInsertRowid };
  };
  // Node is single-threaded and these calls never yield to I/O, so no other request can run inside
  // the transaction. Manual BEGIN/COMMIT keeps the callback's awaits inside the transaction.
  const tx = async (fn) => {
    if (db.inTransaction) return fn(repo);
    db.exec('BEGIN IMMEDIATE');
    try {
      const out = await fn(repo);
      db.exec('COMMIT');
      return out;
    } catch (err) {
      try { db.exec('ROLLBACK'); } catch (_) { }
      throw err;
    }
  };
  const repo = makeRepo('sqlite', exec, tx);
  repo.raw = db;
  return repo;
}

/** PostgreSQL: a pool; a transaction takes one client for its whole callback. */
function pgRepo(pool) {
  const pg = require('pg');
  // int8 (BIGINT) comes back as a number, matching better-sqlite3. Values here stay far below 2^53.
  pg.types.setTypeParser(20, (v) => Number(v));
  const exec = async (sql, params, client = pool) => {
    const r = await client.query(toPgPlaceholders(sql), params);
    return { rows: r.rows, rowCount: r.rowCount };
  };
  const tx = async (fn) => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const txRepo = makeRepo('postgres', (sql, params) => exec(sql, params, client), tx);
      const out = await fn(txRepo);
      await client.query('COMMIT');
      return out;
    } catch (err) {
      try { await client.query('ROLLBACK'); } catch (_) { }
      throw err;
    } finally {
      client.release();
    }
  };
  return makeRepo('postgres', (sql, params) => exec(sql, params), tx);
}

function asRepo(x) {
  if (x && typeof x.get === 'function' && typeof x.tx === 'function') return x;
  return sqliteRepo(x);
}

module.exports = { sqliteRepo, pgRepo, asRepo, toPgPlaceholders };
