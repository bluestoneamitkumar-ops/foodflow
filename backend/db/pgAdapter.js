'use strict';

/**
 * Dual PostgreSQL Connection Pool + Tenant-Scoped Transaction Wrapper
 * Uses `pg` when installed & `DB_ENGINE=postgres`; provides deterministic
 * tenant-isolation via `SET LOCAL app.current_cafe_id = $1` for PostgreSQL RLS.
 */

const env = require('../config/env');

let pgPool = null;
let pgModule = null;

function loadPgModule() {
  if (pgModule) return pgModule;
  try {
    pgModule = require('pg');
    return pgModule;
  } catch (err) {
    return null;
  }
}

function getPool() {
  if (pgPool) return pgPool;
  const pg = loadPgModule();
  if (!pg) {
    throw new Error('PostgreSQL driver "pg" is not installed. Run `npm install pg` to enable DB_ENGINE=postgres.');
  }
  if (!env.databaseUrl) {
    throw new Error('DATABASE_URL environment variable is required when DB_ENGINE=postgres.');
  }
  pgPool = new pg.Pool({
    connectionString: env.databaseUrl,
    max: env.pgPoolMax,
    ssl: env.pgSsl ? { rejectUnauthorized: false } : false,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 10000
  });
  pgPool.on('error', (err) => {
    console.error('[PostgreSQL Pool Error]:', err.message);
  });
  return pgPool;
}

async function query(sql, params = []) {
  const pool = getPool();
  return pool.query(sql, params);
}

async function queryOne(sql, params = []) {
  const res = await query(sql, params);
  return res.rows[0] || null;
}

async function withTenantTransaction(cafeId, fn) {
  const pool = getPool();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    if (cafeId) {
      await client.query("SELECT set_config('app.current_cafe_id', $1, true)", [String(cafeId)]);
    }
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (_) { }
    throw err;
  } finally {
    client.release();
  }
}

async function healthcheck() {
  const t0 = Date.now();
  const res = await query('SELECT 1 AS ok');
  return { ok: res.rows[0]?.ok === 1, engine: 'postgres', latency_ms: Date.now() - t0 };
}

async function closePool() {
  if (pgPool) {
    await pgPool.end();
    pgPool = null;
  }
}

module.exports = {
  isPgDriverInstalled: () => Boolean(loadPgModule()),
  getPool,
  query,
  queryOne,
  withTenantTransaction,
  healthcheck,
  closePool
};
