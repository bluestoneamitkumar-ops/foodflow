'use strict';

/**
 * FoodFlow — "Export my business data" (Phase 1, task 1.2).
 *
 * GET /api/business/export  ->  one JSON file with every row that belongs to the signed-in business:
 *   - every table with a cafe_id column, filtered by the business from the session (never from the browser)
 *   - child tables without cafe_id, through their foreign key to an exported parent (e.g. campaign_rules)
 *   - the business's own row in `cafes`
 * Left out on purpose: sign-in sessions, OTP/reset/invite tokens, platform tables, global tables
 * (plans, legacy settings row), and machine queues. Secret-looking columns (passwords, passcodes, tokens,
 * API keys) are blanked, also inside *_json columns, and listed in `redacted`.
 *
 * Who: the business owner (permission 'export'); a Super Admin acting inside a business also may.
 */

const SKIP_TABLES = new Set([
  'auth_sessions', 'customer_sessions', 'wa_otp_codes', 'passcode_reset_codes', 'email_verification_tokens',
  'password_reset_tokens', 'staff_invitations', 'auth_lockouts', 'platform_admins', 'platform_auth_challenges',
  'platform_secrets', 'platform_audit', 'saas_plans', 'settings', 'schema_migrations', 'idempotency_keys',
  'outbox_events', 'webhook_events', 'sqlite_sequence'
]);
const SECRET_RE = /(password|passcode|token|secret|otp|api_key|apikey|private_key|mfa)/i;

const qi = (n) => `"${String(n).replace(/"/g, '""')}"`;

function redactJsonText(text, path, redacted) {
  let obj;
  try { obj = JSON.parse(text); } catch (_) { return text; }
  const walk = (o, at) => {
    if (!o || typeof o !== 'object') return;
    for (const k of Object.keys(o)) {
      if (SECRET_RE.test(k) && o[k] !== null && o[k] !== '') { o[k] = null; redacted.add(`${at}.${k}`); }
      else walk(o[k], `${at}.${k}`);
    }
  };
  walk(obj, path);
  return JSON.stringify(obj);
}

function buildExport(db, cafeId) {
  const raw = (sql) => (db.__rawPrepare ? db.__rawPrepare(sql) : db.prepare(sql));
  const tables = raw("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map(r => r.name);
  const info = {};
  for (const t of tables) {
    info[t] = {
      cols: raw(`PRAGMA table_info(${qi(t)})`).all().map(c => c.name),
      fks: raw(`PRAGMA foreign_key_list(${qi(t)})`).all()
    };
  }
  const out = {};
  const redacted = new Set();
  const clean = (t, rows) => rows.map((r) => {
    const o = { ...r };
    for (const k of Object.keys(o)) {
      if (o[k] === null || o[k] === '') continue;
      if (SECRET_RE.test(k)) { o[k] = null; redacted.add(`${t}.${k}`); }
      else if (/_json$/i.test(k) && typeof o[k] === 'string') o[k] = redactJsonText(o[k], `${t}.${k}`, redacted);
      else if (Buffer.isBuffer(o[k])) o[k] = { base64: o[k].toString('base64') };
    }
    return o;
  });

  // 1. the business row itself
  out.cafes = clean('cafes', raw('SELECT * FROM cafes WHERE id = ?').all(cafeId));
  // 2. tables with cafe_id
  const tenantTables = tables.filter(t => t !== 'cafes' && !SKIP_TABLES.has(t) && info[t].cols.includes('cafe_id'));
  for (const t of tenantTables) out[t] = clean(t, raw(`SELECT * FROM ${qi(t)} WHERE cafe_id = ?`).all(cafeId));
  // 3. child tables without cafe_id, through a foreign key to an exported tenant table
  for (const t of tables) {
    if (out[t] || SKIP_TABLES.has(t) || info[t].cols.includes('cafe_id')) continue;
    const fk = info[t].fks.find(f => tenantTables.includes(f.table));
    if (!fk) continue;
    const parentKey = fk.to || 'id';
    out[t] = clean(t, raw(`SELECT * FROM ${qi(t)} WHERE ${qi(fk.from)} IN (SELECT ${qi(parentKey)} FROM ${qi(fk.table)} WHERE cafe_id = ?)`).all(cafeId));
  }
  const counts = Object.fromEntries(Object.entries(out).map(([t, rows]) => [t, rows.length]));
  return {
    format: 'foodflow-business-export',
    version: 1,
    business_id: cafeId,
    exported_at: new Date().toISOString(),
    counts,
    redacted: [...redacted].sort(),
    tables: out
  };
}

function registerTenantExport(app, db, { auditLog } = {}) {
  app.get('/api/business/export', (req, res) => {
    try {
      const cafeId = req.cafeId; // resolved from the signed session by resolveCafeContext, never from the query
      if (!req.authUser || !cafeId) return res.status(401).json({ error: 'Sign in required' });
      const data = buildExport(db, cafeId);
      try {
        if (typeof auditLog === 'function') {
          auditLog(req.authUser.id || null, req.authUser.name || req.authUser.email || 'User', 'EXPORT', 'business', null, null,
            { tables: Object.keys(data.counts).length, rows: Object.values(data.counts).reduce((a, b) => a + b, 0) }, 'Downloaded business data export', cafeId);
        }
      } catch (_) { }
      const day = new Date().toISOString().slice(0, 10);
      const safeId = String(cafeId).replace(/[^a-z0-9_-]/gi, '_');
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${safeId}_export_${day}.json"`);
      res.setHeader('Cache-Control', 'no-store');
      res.send(JSON.stringify(data));
    } catch (err) {
      console.error('[export]', err);
      res.status(500).json({ error: 'Export failed' });
    }
  });
}

module.exports = { registerTenantExport, buildExport, SKIP_TABLES };
