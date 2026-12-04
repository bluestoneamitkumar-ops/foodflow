'use strict';

/**
 * Versioned PostgreSQL Migration Runner
 * Applies SQL files in backend/db/migrations/*.sql idempotently inside transactions.
 */

const fs = require('fs');
const path = require('path');
const pgAdapter = require('./pgAdapter');

const MIGRATIONS_DIR = path.join(__dirname, 'migrations');

async function runPostgresMigrations() {
  const pool = pgAdapter.getPool();
  const files = fs.readdirSync(MIGRATIONS_DIR)
    .filter(f => f.endsWith('.sql'))
    .sort();

  const client = await pool.connect();
  const applied = [];
  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    const existingRows = await client.query('SELECT version FROM schema_migrations');
    const done = new Set(existingRows.rows.map(r => r.version));

    for (const f of files) {
      if (done.has(f)) continue;
      const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, f), 'utf8');
      await client.query('BEGIN');
      await client.query(sql);
      await client.query('INSERT INTO schema_migrations (version) VALUES ($1) ON CONFLICT DO NOTHING', [f]);
      await client.query('COMMIT');
      applied.push(f);
      console.log(`[PG Migrate] Applied ${f}`);
    }
    return { applied, total: files.length };
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (_) { }
    throw err;
  } finally {
    client.release();
  }
}

if (require.main === module) {
  runPostgresMigrations()
    .then(r => {
      console.log('[PG Migrate] Complete:', r);
      return pgAdapter.closePool();
    })
    .catch(err => {
      console.error('[PG Migrate] Failed:', err.message);
      process.exit(1);
    });
}

module.exports = { runPostgresMigrations };
