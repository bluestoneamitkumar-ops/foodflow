'use strict';

/**
 * FoodFlow — database-level tenant guard for SQLite.
 *
 * The legacy code base has ~430 endpoints written for a single cafe. 66 tables declare
 * `cafe_id TEXT DEFAULT 'townside'`, and ~200 queries read or modify rows by id or by flags
 * without a cafe_id condition. Rather than trusting every one of those queries, this guard
 * rewrites SQL at prepare time:
 *
 *  1. INSERT into a tenant table without a cafe_id column
 *       -> adds cafe_id = current_cafe_id()  (request tenant, or the legacy default outside requests)
 *  2. Simple SELECT / UPDATE / DELETE on a tenant table that never mentions cafe_id
 *       -> adds  <table>.cafe_id = COALESCE(tenant_scope(), <table>.cafe_id)
 *     tenant_scope() is the tenant of the current HTTP request, or NULL outside a request
 *     (startup, background jobs, scripts) and for Super Admin platform endpoints, in which
 *     case the predicate is a no-op and behaviour is unchanged.
 *
 * Statements the guard cannot rewrite safely (sub-queries, UNION, multi-row VALUES) are left
 * alone and must carry their own cafe_id condition; scripts/scan_tenant_queries.js lists them.
 * Identity tables used for cross-tenant sign-in lookups are excluded on purpose.
 */

const EXCLUDED_TABLES = new Set([
  'cafes', 'users', 'staff', 'auth_sessions', 'customer_sessions', 'wa_otp_codes', 'passcode_reset_codes',
  'staff_invitations', 'email_verification_tokens', 'password_reset_tokens', 'platform_admins',
  'platform_auth_challenges', 'auth_lockouts', 'platform_secrets', 'saas_plans'
]);

const NOT_ALIAS = new Set(['where', 'join', 'left', 'right', 'inner', 'outer', 'cross', 'natural', 'full',
  'order', 'group', 'limit', 'on', 'using', 'having', 'set', 'window', 'union', 'indexed', 'not', 'returning']);

// Scan SQL at paren depth 0 outside string literals; returns index of the first keyword match at/after `from`.
function findTopLevel(sql, regex, from = 0) {
  let depth = 0;
  let inStr = null;
  for (let i = from; i < sql.length; i++) {
    const ch = sql[i];
    if (inStr) {
      if (ch === inStr) { if (sql[i + 1] === inStr) { i++; continue; } inStr = null; }
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') { inStr = ch; continue; }
    if (ch === '(') { depth++; continue; }
    if (ch === ')') { depth--; continue; }
    if (depth === 0 && /\s/.test(sql[i - 1] || ' ')) {
      regex.lastIndex = 0;
      const m = regex.exec(sql.slice(i));
      if (m && m.index === 0) return { index: i, length: m[0].length };
    }
  }
  return null;
}

function installTenantGuard(db, getActiveCafeId, { getScopedCafeId = () => null, log = () => {} } = {}) {
  if (db.__tenantGuardInstalled) return;
  db.__tenantGuardInstalled = true;

  db.function('current_cafe_id', { deterministic: false }, () => getActiveCafeId('townside'));
  db.function('tenant_scope', { deterministic: false }, () => getScopedCafeId());

  const origPrepare = db.prepare.bind(db);
  const origExec = db.exec.bind(db);
  const colCache = new Map();

  function columnsOf(table) {
    const key = table.toLowerCase();
    if (colCache.has(key)) return colCache.get(key);
    let cols = null;
    try {
      const rows = origPrepare(`PRAGMA table_info("${table.replace(/"/g, '')}")`).all();
      cols = rows.length ? new Set(rows.map(r => r.name.toLowerCase())) : null;
    } catch (_) { cols = null; }
    if (cols) colCache.set(key, cols);
    return cols;
  }
  const isTenantTable = (t) => !EXCLUDED_TABLES.has(t.toLowerCase()) && !!columnsOf(t)?.has('cafe_id');

  // ── 1. INSERT stamping ──
  const INSERT_RE = /^(\s*INSERT\s+(?:OR\s+\w+\s+)?INTO\s+["`]?(\w+)["`]?\s*)\(([^)]*)\)(\s*VALUES\s*)\(/i;
  function rewriteInsert(sql) {
    const m = INSERT_RE.exec(sql);
    if (!m) return sql;
    const table = m[2];
    if (table.toLowerCase() === 'cafes' || !columnsOf(table)?.has('cafe_id')) return sql;
    const listed = m[3].split(',').map(c => c.trim().replace(/["`]/g, '').toLowerCase());
    if (listed.includes('cafe_id')) return sql;
    const start = m[0].length;
    let depth = 1, inStr = null, i = start;
    for (; i < sql.length; i++) {
      const ch = sql[i];
      if (inStr) { if (ch === inStr) { if (sql[i + 1] === inStr) { i++; continue; } inStr = null; } continue; }
      if (ch === "'" || ch === '"') { inStr = ch; continue; }
      if (ch === '(') depth++;
      else if (ch === ')') { depth--; if (depth === 0) break; }
    }
    if (depth !== 0) return sql;
    if (/^\s*,\s*\(/.test(sql.slice(i + 1))) { log(`[tenantGuard] multi-row INSERT into ${table} without cafe_id not rewritten`); return sql; }
    return `${sql.slice(0, m[1].length)}(${m[3]}, cafe_id)${m[4]}(${sql.slice(start, i)}, current_cafe_id())${sql.slice(i + 1)}`;
  }

  // ── 2. SELECT / UPDATE / DELETE scoping ──
  function injectPredicate(sql, ref, afterIdx, endRegex) {
    const pred = `${ref}.cafe_id = COALESCE(tenant_scope(), ${ref}.cafe_id)`;
    const where = findTopLevel(sql, /WHERE\b/iy, afterIdx);
    if (where) {
      const condStart = where.index + where.length;
      const end = findTopLevel(sql, endRegex, condStart);
      const condEnd = end ? end.index : sql.replace(/[\s;]+$/, '').length;
      return `${sql.slice(0, condStart)} (${sql.slice(condStart, condEnd)}) AND ${pred} ${sql.slice(condEnd)}`;
    }
    const end = findTopLevel(sql, endRegex, afterIdx);
    const at = end ? end.index : sql.replace(/[\s;]+$/, '').length;
    return `${sql.slice(0, at)} WHERE ${pred} ${sql.slice(at)}`;
  }

  function rewriteScoped(sql) {
    if (/cafe_id/i.test(sql)) return sql;                 // already tenant-aware
    if (/\(\s*SELECT\b/i.test(sql)) return sql;            // sub-queries: leave to explicit code
    const head = sql.trimStart().slice(0, 6).toUpperCase();

    if (head === 'SELECT') {
      if (findTopLevel(sql, /(UNION|INTERSECT|EXCEPT)\b/iy, 0)) return sql;
      const from = findTopLevel(sql, /FROM\s+["`]?(\w+)["`]?(?:\s+(?:AS\s+)?(\w+))?/iy, 0);
      if (!from) return sql;
      const fm = /FROM\s+["`]?(\w+)["`]?(?:\s+(?:AS\s+)?(\w+))?/iy;
      fm.lastIndex = 0;
      const parts = fm.exec(sql.slice(from.index));
      const table = parts[1];
      if (!isTenantTable(table)) return sql;
      let alias = parts[2] && !NOT_ALIAS.has(parts[2].toLowerCase()) ? parts[2] : null;
      const ref = alias || table;
      const tableEnd = from.index + (alias ? parts[0].length : parts[0].length - (parts[2] ? parts[2].length : 0));
      return injectPredicate(sql, ref, tableEnd, /(GROUP\s+BY|ORDER\s+BY|LIMIT|HAVING|WINDOW)\b/iy);
    }
    if (head === 'UPDATE') {
      const m = /^\s*UPDATE\s+(?:OR\s+\w+\s+)?["`]?(\w+)["`]?/i.exec(sql);
      if (!m || !isTenantTable(m[1])) return sql;
      if (/\bFROM\b/i.test(sql.slice(m[0].length))) return sql; // UPDATE ... FROM: leave alone
      return injectPredicate(sql, m[1], m[0].length, /(RETURNING|ORDER\s+BY|LIMIT)\b/iy);
    }
    if (head === 'DELETE') {
      const m = /^\s*DELETE\s+FROM\s+["`]?(\w+)["`]?/i.exec(sql);
      if (!m || !isTenantTable(m[1])) return sql;
      return injectPredicate(sql, m[1], m[0].length, /(RETURNING|ORDER\s+BY|LIMIT)\b/iy);
    }
    return sql;
  }

  function rewrite(sql) {
    if (typeof sql !== 'string') return sql;
    if (/^\s*(CREATE|ALTER|DROP)\s/i.test(sql)) { colCache.clear(); return sql; }
    if (/^\s*INSERT\b/i.test(sql)) return rewriteInsert(sql);
    if (/^\s*(SELECT|UPDATE|DELETE)\b/i.test(sql)) {
      try { return rewriteScoped(sql); } catch (e) { log(`[tenantGuard] rewrite skipped: ${e.message}`); return sql; }
    }
    return sql;
  }

  db.prepare = (sql) => {
    const out = rewrite(sql);
    if (out === sql) return origPrepare(sql);
    try {
      return origPrepare(out);
    } catch (e) {
      // Never break a working query because of the guard: fall back and report it
      log(`[tenantGuard] could not prepare rewritten SQL (${e.message}); using original: ${String(sql).replace(/\s+/g, ' ').slice(0, 160)}`);
      return origPrepare(sql);
    }
  };
  db.exec = (sql) => {
    if (typeof sql === 'string' && /\b(CREATE|ALTER|DROP)\s+TABLE\b/i.test(sql)) colCache.clear();
    return origExec(sql);
  };
  db.__rewriteForTenant = rewrite;
  // Unscoped prepare for whole-database maintenance only (backup checks, migrations): never for request code.
  db.__rawPrepare = origPrepare;
}

module.exports = { installTenantGuard, EXCLUDED_TABLES };
