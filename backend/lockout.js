'use strict';

/**
 * FoodFlow — persistent account-level lockout.
 *
 * Unlike the in-memory per-IP rate limiter, this survives restarts and applies to the
 * account (phone / email / platform admin) no matter which IP the attempts come from.
 * Policy: after MAX_FAILURES failures inside WINDOW_MS the key is locked; each further
 * lock doubles in length up to MAX_LOCK_MS.
 */

const MAX_FAILURES = 5;
const WINDOW_MS = 15 * 60 * 1000;
const BASE_LOCK_MS = 15 * 60 * 1000;
const MAX_LOCK_MS = 24 * 60 * 60 * 1000;

function initLockoutSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS auth_lockouts (
      key TEXT PRIMARY KEY,
      failures INTEGER NOT NULL DEFAULT 0,
      first_failure_at INTEGER,
      locked_until INTEGER,
      lock_count INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER
    )
  `);
}

function getLockStatus(db, key, now = Date.now()) {
  const row = db.prepare('SELECT * FROM auth_lockouts WHERE key = ?').get(key);
  if (row && row.locked_until && row.locked_until > now) {
    return { locked: true, retryAfterSec: Math.ceil((row.locked_until - now) / 1000) };
  }
  return { locked: false, retryAfterSec: 0 };
}

function recordFailure(db, key, now = Date.now()) {
  const row = db.prepare('SELECT * FROM auth_lockouts WHERE key = ?').get(key);
  let failures = 1;
  let first = now;
  let lockCount = row ? row.lock_count : 0;
  if (row && row.first_failure_at && now - row.first_failure_at < WINDOW_MS && !(row.locked_until && row.locked_until <= now && row.failures >= MAX_FAILURES)) {
    failures = row.failures + 1;
    first = row.first_failure_at;
  }
  let lockedUntil = null;
  if (failures >= MAX_FAILURES) {
    lockCount += 1;
    lockedUntil = now + Math.min(MAX_LOCK_MS, BASE_LOCK_MS * 2 ** (lockCount - 1));
  }
  db.prepare(`
    INSERT INTO auth_lockouts (key, failures, first_failure_at, locked_until, lock_count, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET failures = excluded.failures, first_failure_at = excluded.first_failure_at,
      locked_until = excluded.locked_until, lock_count = excluded.lock_count, updated_at = excluded.updated_at
  `).run(key, failures, first, lockedUntil, lockCount, now);
  return {
    locked: !!lockedUntil,
    remaining: Math.max(0, MAX_FAILURES - failures),
    retryAfterSec: lockedUntil ? Math.ceil((lockedUntil - now) / 1000) : 0
  };
}

function clearFailures(db, key) {
  db.prepare('UPDATE auth_lockouts SET failures = 0, first_failure_at = NULL, locked_until = NULL WHERE key = ?').run(key);
}

function adminUnlock(db, key) {
  db.prepare('DELETE FROM auth_lockouts WHERE key = ?').run(key);
}

module.exports = { MAX_FAILURES, initLockoutSchema, getLockStatus, recordFailure, clearFailures, adminUnlock };
