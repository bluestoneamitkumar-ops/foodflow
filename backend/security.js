'use strict';

/**
 * Townside Cafe — Phase 0 SaaS Security & Tenant Isolation Core
 *
 * Centralizes:
 * - Scrypt password & passcode hashing + legacy plaintext migration
 * - Cryptographically random opaque session tokens (SHA-256 hashed at rest)
 * - Short-lived, rate-limited, attempt-limited, hashed OTPs
 * - Strict CORS allow-list & explicit public static asset hosting (deny-by-default)
 * - Fail-closed multi-tenant context resolution
 * - Centralized RBAC matrix & fail-closed /api authorization guard
 * - HMAC tracking tokens for guest order receipts / slips
 */

const envConfig = require('./config/env');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

function timingSafeEqualStr(a, b) {
  const s1 = String(a || '');
  const s2 = String(b || '');
  if (!s1 || !s2) return false;
  const buf1 = Buffer.from(s1, 'utf8');
  const buf2 = Buffer.from(s2, 'utf8');
  if (buf1.length !== buf2.length) return false;
  return crypto.timingSafeEqual(buf1, buf2);
}

function verifyUpiWebhookRequest(db, req) {
  const provided = String(
    req.get('x-upi-webhook-secret') ||
    req.get('x-webhook-secret') ||
    req.get('x-razorpay-signature') ||
    req.query?.secret ||
    ''
  ).trim();
  if (!provided) return false;

  const candidates = [];
  if (process.env.UPI_WEBHOOK_SECRET) candidates.push(String(process.env.UPI_WEBHOOK_SECRET).trim());
  if (envConfig.upiWebhookSecret) candidates.push(String(envConfig.upiWebhookSecret).trim());
  try {
    if (db && req.cafeId) {
      const row = db.prepare('SELECT upi_gateway_api_secret FROM settings WHERE cafe_id = ?').get(req.cafeId);
      if (row && row.upi_gateway_api_secret) {
        candidates.push(String(row.upi_gateway_api_secret).trim());
      }
    }
  } catch (_) {}

  for (const expected of candidates) {
    if (expected && timingSafeEqualStr(provided, expected)) {
      return true;
    }
  }
  return false;
}

function verifyBackupSyncKeyRequest(db, req) {
  const syncKey = String(req.get('x-backup-sync-key') || '').trim();
  if (!syncKey) return false;
  try {
    const row = db.prepare('SELECT value FROM platform_secrets WHERE key = ?').get('backup_sync_key');
    if (row && row.value && timingSafeEqualStr(syncKey, row.value)) {
      return true;
    }
  } catch (_) {}
  return false;
}

const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const CUSTOMER_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const OTP_TTL_MS = 5 * 60 * 1000;
const OTP_MAX_ATTEMPTS = 5;
const OTP_COOLDOWN_MS = 15 * 1000;

// ── 1. Password / Passcode Hashing (scrypt + timingSafeEqual) ──

function isHashedSecret(stored) {
  return typeof stored === 'string' && stored.startsWith('scrypt$');
}

function hashSecret(plain) {
  const raw = String(plain ?? '');
  if (!raw) throw new Error('Cannot hash empty secret');
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(raw, salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

function verifySecret(plain, stored) {
  const raw = String(plain ?? '');
  const ref = String(stored ?? '');
  if (!raw || !ref || ref === '[HASHED]') {
    return { valid: false, needsRehash: false };
  }
  if (isHashedSecret(ref)) {
    const parts = ref.split('$');
    if (parts.length !== 3) return { valid: false, needsRehash: false };
    try {
      const [, salt, expectedHex] = parts;
      const actualBuf = crypto.scryptSync(raw, salt, 64);
      const expectedBuf = Buffer.from(expectedHex, 'hex');
      if (actualBuf.length !== expectedBuf.length) return { valid: false, needsRehash: false };
      return { valid: crypto.timingSafeEqual(actualBuf, expectedBuf), needsRehash: false };
    } catch (_) {
      return { valid: false, needsRehash: false };
    }
  }
  // Legacy unhashed value (should already be migrated on boot)
  try {
    const a = Buffer.from(raw, 'utf8');
    const b = Buffer.from(ref.trim(), 'utf8');
    if (a.length !== b.length) return { valid: false, needsRehash: false };
    return { valid: crypto.timingSafeEqual(a, b), needsRehash: true };
  } catch (_) {
    return { valid: false, needsRehash: false };
  }
}

// ── 2. Opaque Session Tokens & SHA-256 Token Hashing ──

function generateOpaqueToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('base64url');
}

function hashToken(token) {
  return crypto.createHash('sha256').update(String(token || '')).digest('hex');
}

function hashOtp(otp, salt = null) {
  const s = salt || crypto.randomBytes(16).toString('hex');
  const h = crypto.createHash('sha256').update(`${s}:${String(otp || '').trim()}`).digest('hex');
  return { salt: s, hash: `sha256$${s}$${h}` };
}

function verifyOtpHash(otp, stored) {
  const ref = String(stored || '');
  const parts = ref.split('$');
  if (parts.length !== 3 || parts[0] !== 'sha256') return false;
  const [, salt, expectedHex] = parts;
  const actualHex = crypto.createHash('sha256').update(`${salt}:${String(otp || '').trim()}`).digest('hex');
  try {
    const a = Buffer.from(actualHex, 'hex');
    const b = Buffer.from(expectedHex, 'hex');
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  } catch (_) {
    return false;
  }
}

// ── 3. Sliding-Window Rate Limiter ──

const rateBuckets = new Map();
function consumeRateLimit(key, maxHits = 10, windowMs = 60 * 1000) {
  const now = Date.now();
  let rec = rateBuckets.get(key);
  if (!rec || now >= rec.resetAt) {
    rec = { count: 0, resetAt: now + windowMs };
    rateBuckets.set(key, rec);
  }
  rec.count += 1;
  if (rateBuckets.size > 10000) {
    for (const [k, v] of rateBuckets.entries()) {
      if (now >= v.resetAt) rateBuckets.delete(k);
    }
  }
  return {
    allowed: rec.count <= maxHits,
    remaining: Math.max(0, maxHits - rec.count),
    retryAfterSec: Math.max(1, Math.ceil((rec.resetAt - now) / 1000))
  };
}

function getClientIp(req) {
  // req.ip honours app.set('trust proxy', N): only the hops we trust are used, so a client
  // cannot bypass rate limits by sending its own X-Forwarded-For header.
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

// ── 4. Platform Secret & HMAC Tracking Tokens ──

let cachedTrackingSecret = null;
function getTrackingSecret(db) {
  if (process.env.TRACKING_HMAC_SECRET) return process.env.TRACKING_HMAC_SECRET;
  if (cachedTrackingSecret) return cachedTrackingSecret;
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS platform_secrets (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    )`);
    let row = db.prepare('SELECT value FROM platform_secrets WHERE key = ?').get('tracking_hmac');
    if (!row) {
      const secret = crypto.randomBytes(32).toString('hex');
      db.prepare('INSERT INTO platform_secrets (key, value) VALUES (?, ?)').run('tracking_hmac', secret);
      cachedTrackingSecret = secret;
    } else {
      cachedTrackingSecret = row.value;
    }
  } catch (_) {
    cachedTrackingSecret = crypto.randomBytes(32).toString('hex');
  }
  return cachedTrackingSecret;
}

function makeTrackingToken(db, kind, identifier, cafeId) {
  const secret = getTrackingSecret(db);
  return crypto
    .createHmac('sha256', secret)
    .update(`${String(kind)}:${String(cafeId)}:${String(identifier)}`)
    .digest('base64url')
    .slice(0, 32);
}

function verifyTrackingToken(db, kind, identifier, cafeId, token) {
  const candidate = String(token || '').trim();
  if (!candidate) return false;
  const expected = makeTrackingToken(db, kind, identifier, cafeId);
  try {
    const a = Buffer.from(candidate, 'utf8');
    const b = Buffer.from(expected, 'utf8');
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  } catch (_) {
    return false;
  }
}

// ── 5. Schema Migration & Secret Scrubbing on Boot ──

function ensureCol(db, table, colDef) {
  const colName = colDef.trim().split(/\s+/)[0];
  try {
    const cols = db.prepare(`PRAGMA table_info("${table}")`).all().map(c => c.name);
    if (!cols.includes(colName)) {
      db.exec(`ALTER TABLE "${table}" ADD COLUMN ${colDef}`);
    }
  } catch (_) { }
}

function initSecuritySchemaAndMigrate(db) {
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS auth_sessions (
        token TEXT PRIMARY KEY,
        user_json TEXT NOT NULL,
        cafe_json TEXT,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS wa_otp_codes (
        phone TEXT PRIMARY KEY,
        otp TEXT NOT NULL,
        cafe_id TEXT,
        cafe_name TEXT,
        is_super_admin INTEGER DEFAULT 0,
        staff_id INTEGER,
        role TEXT,
        sent_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        attempts INTEGER DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS passcode_reset_codes (
        phone TEXT PRIMARY KEY,
        otp_hash TEXT NOT NULL,
        cafe_id TEXT NOT NULL,
        cafe_name TEXT,
        sent_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        attempts INTEGER DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS customer_sessions (
        token TEXT PRIMARY KEY,
        customer_id INTEGER NOT NULL,
        cafe_id TEXT,
        expires_at INTEGER NOT NULL,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP
      );
    `);

    ensureCol(db, 'auth_sessions', 'id TEXT');
    ensureCol(db, 'auth_sessions', 'token_hash TEXT');
    ensureCol(db, 'auth_sessions', 'user_id INTEGER');
    ensureCol(db, 'auth_sessions', 'cafe_id TEXT');
    ensureCol(db, 'auth_sessions', 'role TEXT');
    ensureCol(db, 'auth_sessions', 'user_agent TEXT');
    ensureCol(db, 'auth_sessions', 'ip TEXT');
    ensureCol(db, 'auth_sessions', 'revoked_at INTEGER');
    ensureCol(db, 'auth_sessions', 'last_seen_at INTEGER');
    db.exec('CREATE INDEX IF NOT EXISTS idx_auth_sessions_token_hash ON auth_sessions(token_hash)');

    ensureCol(db, 'customer_sessions', 'token_hash TEXT');
    db.exec('CREATE INDEX IF NOT EXISTS idx_customer_sessions_token_hash ON customer_sessions(token_hash)');

    ensureCol(db, 'wa_otp_codes', 'otp_hash TEXT');
    ensureCol(db, 'cafes', 'manager_passcode_hash TEXT');
    ensureCol(db, 'cafes', 'custom_domain TEXT');
    ensureCol(db, 'settings', 'manager_passcode_hash TEXT');
    ensureCol(db, 'staff', 'passcode_hash TEXT');
    ensureCol(db, 'users', 'cafe_id TEXT DEFAULT \'townside\'');
    db.exec("UPDATE users SET cafe_id = 'townside' WHERE cafe_id IS NULL OR cafe_id = ''");

    // Purge any legacy unhashed or predictable persisted session tokens
    db.prepare("DELETE FROM auth_sessions WHERE token_hash IS NULL OR token NOT LIKE 'h:%'").run();
    db.prepare("DELETE FROM customer_sessions WHERE token_hash IS NULL OR token NOT LIKE 'h:%'").run();
    // Purge legacy unhashed OTP rows
    db.prepare("DELETE FROM wa_otp_codes WHERE otp_hash IS NULL OR otp != '[HASHED]'").run();

    // Migrate plaintext users.password -> scrypt$...
    const users = db.prepare('SELECT id, password FROM users').all();
    const updUser = db.prepare('UPDATE users SET password = ? WHERE id = ?');
    for (const u of users) {
      if (u.password && !isHashedSecret(u.password)) {
        updUser.run(hashSecret(u.password), u.id);
      }
    }

    // Migrate cafes.manager_passcode -> manager_passcode_hash & scrub plaintext
    const cafes = db.prepare('SELECT id, manager_passcode, manager_passcode_hash FROM cafes').all();
    const updCafe = db.prepare('UPDATE cafes SET manager_passcode_hash = ?, manager_passcode = ? WHERE id = ?');
    for (const c of cafes) {
      const plain = String(c.manager_passcode || '').trim();
      if (plain && plain !== '[HASHED]') {
        const hashed = isHashedSecret(c.manager_passcode_hash) ? c.manager_passcode_hash : hashSecret(plain);
        updCafe.run(hashed, '[HASHED]', c.id);
      }
      // FoodFlow: no default passcode is ever assigned. A cafe without a passcode cannot use
      // passcode login until the owner sets one after OTP/password sign-in.
    }

    // Migrate primary settings.manager_passcode -> manager_passcode_hash & scrub plaintext
    const sRow = db.prepare('SELECT id, manager_passcode, manager_passcode_hash FROM settings WHERE id = 1').get();
    if (sRow) {
      const plain = String(sRow.manager_passcode || '').trim();
      if (plain && plain !== '[HASHED]') {
        const hashed = isHashedSecret(sRow.manager_passcode_hash) ? sRow.manager_passcode_hash : hashSecret(plain);
        db.prepare('UPDATE settings SET manager_passcode_hash = ?, manager_passcode = ? WHERE id = 1').run(hashed, '[HASHED]');
      } else if (!sRow.manager_passcode_hash) {
        const townsideHash = db.prepare("SELECT manager_passcode_hash FROM cafes WHERE id = 'townside'").get()?.manager_passcode_hash || null;
        if (townsideHash) db.prepare('UPDATE settings SET manager_passcode_hash = ?, manager_passcode = ? WHERE id = 1').run(townsideHash, '[HASHED]');
      }
    }

    // Migrate multi-tenant cafe_settings JSON plaintext manager_passcode -> manager_passcode_hash
    try {
      const csRows = db.prepare('SELECT cafe_id, settings_json FROM cafe_settings').all();
      const updCs = db.prepare('UPDATE cafe_settings SET settings_json = ? WHERE cafe_id = ?');
      for (const cs of csRows) {
        try {
          const parsed = JSON.parse(cs.settings_json || '{}');
          if (parsed.manager_passcode && parsed.manager_passcode !== '[HASHED]') {
            if (!isHashedSecret(parsed.manager_passcode_hash)) {
              parsed.manager_passcode_hash = hashSecret(String(parsed.manager_passcode).trim());
            }
            parsed.manager_passcode = '[HASHED]';
            updCs.run(JSON.stringify(parsed), cs.cafe_id);
          }
        } catch (_) { }
      }
    } catch (_) { }

    // Migrate staff.passcode -> staff.passcode_hash & scrub plaintext
    const staffRows = db.prepare('SELECT id, passcode, passcode_hash FROM staff').all();
    const updStaff = db.prepare('UPDATE staff SET passcode_hash = ?, passcode = ? WHERE id = ?');
    for (const st of staffRows) {
      const plain = String(st.passcode || '').trim();
      if (plain && plain !== '[HASHED]') {
        const hashed = isHashedSecret(st.passcode_hash) ? st.passcode_hash : hashSecret(plain);
        updStaff.run(hashed, '[HASHED]', st.id);
      }
    }
    disableDefaultCredentialAccounts(db);
    disableDefaultPasscodes(db);
    scrubInheritedTownsideDefaults(db);
    applySessionSecurityEpoch(db);
  } catch (err) {
    console.warn('[Security] Schema migration warning:', err.message);
  }
}

// Known default / demo passwords shipped by earlier versions. Accounts still using one are
// disabled (cannot log in) until reset by the owner or Super Admin.
const DEFAULT_PASSWORD_CANDIDATES = (u) => {
  const local = String(u.email || '').split('@')[0].toLowerCase();
  const role = String(u.role || '').toLowerCase();
  return [...new Set([local + '123', local + '@123', role + '123', 'admin123', 'password', '123456', '12345678', 'admin', 'townside', 'townside123'])];
};

// Passcodes that were shipped as defaults or are trivially guessable.
const WEAK_PASSCODES = new Set(['9988', '7788', '2026', '1234', '0000', '1111', '123456', '000000', '111111', '654321', '123123', '112233', '121212', '999999', '888888', '12345678']);

function validatePasscode(pin) {
  const p = String(pin ?? '').trim();
  if (p.length < 6) return 'Passcode must be at least 6 characters.';
  if (p.length > 32) return 'Passcode must be at most 32 characters.';
  if (WEAK_PASSCODES.has(p) || new Set(p).size === 1) return 'This passcode is too easy to guess. Choose another.';
  if (/^[0-9]+$/.test(p)) {
    const asc = '0123456789012345678901234567890123', desc = '9876543210987654321098765432109876';
    if (asc.includes(p) || desc.includes(p)) return 'Sequential passcodes are not allowed.';
  }
  return null;
}

// Cafes still protected by a shipped default passcode (e.g. 9988) lose passcode login until the
// owner signs in with WhatsApp OTP (or the Super Admin sets a new passcode).
const DEFAULT_PASSCODES = ['9988', '7788', '2026', '1234', '0000'];
const isDefaultPasscodeHash = (h) => !!h && String(h).startsWith('scrypt$') && DEFAULT_PASSCODES.some(pw => verifySecret(pw, h).valid);

function disableDefaultPasscodes(db) {
  ensureCol(db, 'cafes', 'passcode_reset_required INTEGER DEFAULT 0');
  let n = 0;
  // 1. cafes table (used by phone + passcode login)
  for (const c of db.prepare("SELECT id, manager_passcode_hash FROM cafes WHERE manager_passcode_hash LIKE 'scrypt$%'").all()) {
    if (isDefaultPasscodeHash(c.manager_passcode_hash)) {
      db.prepare('UPDATE cafes SET manager_passcode_hash = NULL, passcode_reset_required = 1 WHERE id = ?').run(c.id);
      n++;
    }
  }
  // 2. Primary settings row (Townside; used by in-app passcode checks)
  try {
    const s = db.prepare('SELECT manager_passcode_hash FROM settings WHERE id = 1').get();
    if (s && isDefaultPasscodeHash(s.manager_passcode_hash)) {
      db.prepare('UPDATE settings SET manager_passcode_hash = NULL WHERE id = 1').run();
      try { db.prepare("UPDATE cafes SET passcode_reset_required = 1 WHERE id = 'townside' AND manager_passcode_hash IS NULL").run(); } catch (_) { }
      n++;
    }
  } catch (_) { }
  // 3. Per-tenant JSON settings
  try {
    for (const row of db.prepare('SELECT cafe_id, settings_json FROM cafe_settings').all()) {
      let parsed = {};
      try { parsed = JSON.parse(row.settings_json || '{}'); } catch (_) { continue; }
      if (isDefaultPasscodeHash(parsed.manager_passcode_hash)) {
        delete parsed.manager_passcode_hash;
        parsed.manager_passcode = '[HASHED]';
        db.prepare('UPDATE cafe_settings SET settings_json = ? WHERE cafe_id = ?').run(JSON.stringify(parsed), row.cafe_id);
        n++;
      }
    }
  } catch (_) { }
  for (const st of db.prepare("SELECT id, passcode_hash FROM staff WHERE passcode_hash LIKE 'scrypt$%'").all()) {
    if (isDefaultPasscodeHash(st.passcode_hash)) {
      db.prepare('UPDATE staff SET passcode_hash = NULL WHERE id = ?').run(st.id);
      n++;
    }
  }
  if (n) console.warn(`[Security] Removed ${n} default passcode(s). Owners must set a new passcode after OTP sign-in.`);
  return n;
}

// The cafes table was created with Townside's UPI ID and name as column DEFAULTs, so every new
// business silently inherited Townside's payment details. Clear them and block it for future rows.
function scrubInheritedTownsideDefaults(db) {
  let cleared = 0;
  const cols = db.prepare('PRAGMA table_info(cafes)').all();
  for (const name of ['upi_id', 'upi_merchant_name']) {
    const col = cols.find(c => c.name === name);
    if (!col || !col.dflt_value || !/^'[^']*'$/.test(col.dflt_value)) continue;
    const lit = col.dflt_value; // SQL string literal taken from the schema itself
    cleared += db.prepare(`UPDATE cafes SET ${name} = NULL WHERE id <> 'townside' AND ${name} = ${lit}`).run().changes;
    db.exec(`CREATE TRIGGER IF NOT EXISTS ff_cafes_no_inherited_${name} AFTER INSERT ON cafes
      WHEN NEW.id <> 'townside' AND NEW.${name} = ${lit}
      BEGIN UPDATE cafes SET ${name} = NULL WHERE id = NEW.id; END;`);
  }
  if (cleared) console.warn(`[Security] Cleared ${cleared} inherited Townside UPI field(s) from other businesses.`);
  return cleared;
}

function disableDefaultCredentialAccounts(db) {
  ensureCol(db, 'users', 'must_reset_password INTEGER DEFAULT 0');
  ensureCol(db, 'users', 'disabled_reason TEXT');
  const rows = db.prepare("SELECT id, email, role, password FROM users WHERE password LIKE 'scrypt$%'").all();
  const upd = db.prepare("UPDATE users SET password = ?, must_reset_password = 1, disabled_reason = 'default_credentials' WHERE id = ?");
  let disabled = 0;
  for (const u of rows) {
    if (DEFAULT_PASSWORD_CANDIDATES(u).some(pw => verifySecret(pw, u.password).valid)) {
      upd.run('!disabled:default-credentials', u.id);
      disabled++;
    }
  }
  if (disabled) console.warn(`[Security] Disabled ${disabled} account(s) that still used a default password. Reset required.`);
  return disabled;
}

// One-time revocation of every pre-FoodFlow session plus any Super Admin session that was not
// issued to a platform_admins account (e.g. old phone-number based "superadmin" sessions).
const SESSION_EPOCH = 'foodflow-security-1';
function applySessionSecurityEpoch(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS platform_secrets (key TEXT PRIMARY KEY, value TEXT NOT NULL, created_at TEXT DEFAULT CURRENT_TIMESTAMP)`);
  const now = Date.now();
  const cur = db.prepare("SELECT value FROM platform_secrets WHERE key = 'session_epoch'").get();
  if (!cur || cur.value !== SESSION_EPOCH) {
    const r = db.prepare('UPDATE auth_sessions SET revoked_at = ? WHERE revoked_at IS NULL').run(now);
    try { db.prepare('DELETE FROM customer_sessions').run(); } catch (_) { }
    db.prepare("INSERT INTO platform_secrets (key, value) VALUES ('session_epoch', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(SESSION_EPOCH);
    console.warn(`[Security] Session epoch ${SESSION_EPOCH}: revoked ${r.changes} existing staff/owner session(s). Everyone signs in again.`);
  }
  db.prepare(`UPDATE auth_sessions SET revoked_at = ? WHERE revoked_at IS NULL AND (role = 'superadmin' OR user_json LIKE '%"is_super_admin":true%') AND user_json NOT LIKE '%"platform_admin_id":%'`).run(now);
}

// ── 6. Session Lifecycle & Lookup ──

function createSessionRecord(db, { user, cafe = null, ttlMs = SESSION_TTL_MS, req = null, platformAdmin = false }) {
  const requestedRole = String(user.role || 'staff').toLowerCase();
  if (!platformAdmin && (requestedRole === 'superadmin' || user.is_super_admin)) {
    // Defence in depth: only platform_admin.js may mint Super Admin sessions.
    throw new Error('Refusing to create Super Admin session outside the platform admin login');
  }
  const token = generateOpaqueToken(32);
  const tokenHash = hashToken(token);
  const storageKey = `h:${tokenHash.slice(0, 32)}`;
  const sessionId = crypto.randomUUID ? crypto.randomUUID() : crypto.randomBytes(16).toString('hex');
  const now = Date.now();
  const expiresAt = now + ttlMs;

  const safeUser = {
    id: user.id,
    name: user.name,
    email: user.email || '',
    phone: user.phone || '',
    role: requestedRole,
    is_super_admin: Boolean(platformAdmin),
    ...(platformAdmin ? { platform_admin_id: user.platform_admin_id } : {}),
    cafe_id: user.cafe_id || cafe?.id || 'townside',
    cafe_name: user.cafe_name || cafe?.name || '',
    // Phase 1 (1.4): who signed in — 'user' (email account), 'staff' (staff PIN / rider) or 'owner_pin'
    ...((user.kind || user.staff_id) ? { kind: String(user.kind || 'staff') } : {}),
    ...(user.staff_id ? { staff_id: Number(user.staff_id) } : {}),
    ...(user.membership_id ? { membership_id: Number(user.membership_id) } : {})
  };
  const safeCafe = cafe ? sanitizeCafePublic(cafe) : null;
  const ua = req ? String(req.get?.('user-agent') || '').slice(0, 180) : '';
  const ip = req ? getClientIp(req) : '';

  db.prepare(`
    INSERT INTO auth_sessions
    (token, id, token_hash, user_id, cafe_id, role, user_json, cafe_json, user_agent, ip, created_at, expires_at, last_seen_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    storageKey,
    sessionId,
    tokenHash,
    safeUser.id || null,
    safeUser.cafe_id,
    safeUser.role,
    JSON.stringify(safeUser),
    safeCafe ? JSON.stringify(safeCafe) : null,
    ua,
    ip,
    now,
    expiresAt,
    now
  );

  try {
    db.prepare('DELETE FROM auth_sessions WHERE expires_at < ? OR revoked_at IS NOT NULL').run(now - 24 * 60 * 60 * 1000);
  } catch (_) { }

  return { token, sessionId, user: safeUser, cafe: safeCafe, expiresAt };
}

function extractBearerToken(req) {
  const header = (req.get?.('authorization') || req.headers?.authorization || req.get?.('x-auth-token') || req.headers?.['x-auth-token'] || '').toString();
  if (header) {
    const m = header.match(/^Bearer\s+(.+)$/i);
    return (m ? m[1] : header).trim();
  }
  return String(req.query?.token || '').trim();
}

function verifySessionToken(db, rawToken) {
  const token = String(rawToken || '').trim();
  if (!token || token.length < 16) return null;
  const tokenHash = hashToken(token);
  const now = Date.now();
  try {
    const row = db.prepare(`
      SELECT id, token, token_hash, user_id, cafe_id, role, user_json, cafe_json, created_at, expires_at, revoked_at
      FROM auth_sessions
      WHERE token_hash = ?
    `).get(tokenHash);
    if (!row) return null;
    if (row.revoked_at || Number(row.expires_at) <= now) {
      return null;
    }
    const user = JSON.parse(row.user_json || '{}');
    const cafe = row.cafe_json ? JSON.parse(row.cafe_json) : null;
    const role = String(user.role || row.role || 'staff').toLowerCase();
    let isSuperAdmin = false;
    if (user.platform_admin_id) {
      // Re-validate against platform_admins on every request (disabled admin = no access)
      let adminRow = null;
      try { adminRow = db.prepare("SELECT id FROM platform_admins WHERE id = ? AND status = 'active'").get(user.platform_admin_id); } catch (_) { }
      if (!adminRow) return null;
      isSuperAdmin = true;
    } else if (user.is_super_admin || role === 'superadmin') {
      // Legacy/forged Super Admin session without a platform account: reject outright
      return null;
    }
    const cafeId = user.cafe_id || row.cafe_id || cafe?.id || 'townside';
    try {
      db.prepare('UPDATE auth_sessions SET last_seen_at = ? WHERE token = ?').run(now, row.token);
    } catch (_) { }
    return {
      sessionId: row.id,
      user: { ...user, role, is_super_admin: isSuperAdmin, cafe_id: cafeId },
      cafe,
      cafeId,
      role,
      isSuperAdmin,
      createdAt: row.created_at,
      expiresAt: row.expires_at
    };
  } catch (_) {
    return null;
  }
}

function revokePlatformAdminSessions(db, adminId, exceptSessionId = null) {
  const res = db.prepare(`UPDATE auth_sessions SET revoked_at = ? WHERE revoked_at IS NULL AND user_json LIKE ? AND (? IS NULL OR id != ?)`)
    .run(Date.now(), `%"platform_admin_id":${Number(adminId)}%`, exceptSessionId, exceptSessionId);
  return res.changes;
}

function revokeCafeSessions(db, cafeId, exceptSessionId = null) {
  const res = db.prepare('UPDATE auth_sessions SET revoked_at = ? WHERE revoked_at IS NULL AND cafe_id = ? AND (? IS NULL OR id != ?) AND user_json NOT LIKE \'%"platform_admin_id":%\'')
    .run(Date.now(), cafeId, exceptSessionId, exceptSessionId);
  return res.changes;
}

function revokeSessionByToken(db, rawToken) {
  if (!rawToken) return false;
  const tokenHash = hashToken(rawToken);
  const res = db.prepare('UPDATE auth_sessions SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL').run(Date.now(), tokenHash);
  return res.changes > 0;
}

function revokeSessionById(db, sessionId, actorUser) {
  if (!sessionId || !actorUser) return false;
  if (actorUser.is_super_admin) {
    const res = db.prepare('UPDATE auth_sessions SET revoked_at = ? WHERE id = ?').run(Date.now(), sessionId);
    return res.changes > 0;
  }
  const res = db.prepare('UPDATE auth_sessions SET revoked_at = ? WHERE id = ? AND cafe_id = ? AND user_id = ?')
    .run(Date.now(), sessionId, actorUser.cafe_id, actorUser.id);
  return res.changes > 0;
}

// ── 7. Sanitization / Secret Redaction ──

function maskSecret(val) {
  const s = String(val || '').trim();
  if (!s) return '';
  if (s.length <= 8) return '****';
  return `${s.slice(0, 4)}****${s.slice(-4)}`;
}

function sanitizeCafePublic(c) {
  if (!c) return null;
  return {
    id: c.id,
    slug: c.slug || c.id,
    name: c.name,
    tagline: c.tagline || '',
    food_type: c.food_type || '',
    logo: require('./tenantDefaults').resolveLogo(c.id, c.logo),
    logo_fallback: require('./tenantDefaults').initialsLogoDataUri(c.name, c.theme_color),
    currency: c.currency || '₹',
    address: c.address || '',
    city: c.city || '',
    theme_color: c.theme_color || '#10b981',
    status: c.status || 'active',
    upi_id: c.upi_id || '',
    upi_merchant_name: c.upi_merchant_name || c.name || '',
    lat: c.lat ?? null,
    lng: c.lng ?? null
  };
}

function sanitizeCafeAdmin(c) {
  if (!c) return null;
  const out = Object.assign({}, c);
  delete out.manager_passcode;
  delete out.manager_passcode_hash;
  out.passcode_configured = !!(c.manager_passcode_hash || (c.manager_passcode && c.manager_passcode !== '[HASHED]'));
  out.logo = require('./tenantDefaults').resolveLogo(c.id, c.logo);
  out.logo_fallback = require('./tenantDefaults').initialsLogoDataUri(c.name, c.theme_color);
  return out;
}

function sanitizeSettingsForClient(s) {
  if (!s) return s;
  const out = Object.assign({}, s);
  const hadPasscode = !!(out.manager_passcode_hash || (out.manager_passcode && out.manager_passcode !== '[HASHED]'));
  delete out.manager_passcode;
  delete out.manager_passcode_hash;
  out.passcode_configured = hadPasscode;

  for (const k of ['gemini_api_key', 'omniroute_api_key', 'upi_gateway_api_key', 'upi_gateway_api_secret']) {
    if (out[k]) {
      out[`has_${k}`] = true;
      out[k] = maskSecret(out[k]);
    } else {
      out[`has_${k}`] = false;
    }
  }
  return out;
}

// ── 8. Strict CORS Policy ──

function buildAllowedOrigins(db) {
  const set = new Set([
    'https://townsidecafe.in',
    'https://www.townsidecafe.in',
    'http://localhost:5000',
    'http://127.0.0.1:5000',
    'http://localhost',
    'https://localhost',
    'capacitor://localhost'
  ]);
  if (process.env.NODE_ENV !== 'production') {
    set.add('http://localhost:3000');
    set.add('http://localhost:5500');
    set.add('http://127.0.0.1:5500');
    set.add('http://localhost:5501');
  }
  if (process.env.CORS_ALLOWED_ORIGINS) {
    for (const o of process.env.CORS_ALLOWED_ORIGINS.split(',')) {
      const clean = o.trim().replace(/\/+$/, '');
      if (clean) set.add(clean);
    }
  }
  if (process.env.CORS_ORIGINS) {
    for (const o of process.env.CORS_ORIGINS.split(',')) {
      const clean = o.trim().replace(/\/+$/, '');
      if (clean) set.add(clean);
    }
  }
  try {
    const rows = db.prepare("SELECT custom_domain FROM cafes WHERE status = 'active' AND custom_domain IS NOT NULL AND custom_domain != ''").all();
    for (const r of rows) {
      const dom = String(r.custom_domain || '').trim().replace(/\/+$/, '');
      if (/^https?:\/\/[a-z0-9.-]+(?::\d+)?$/i.test(dom)) {
        set.add(dom.toLowerCase());
      }
    }
  } catch (_) { }
  return set;
}

function createCorsMiddleware(db) {
  return (req, res, next) => {
    const origin = req.get('origin');
    if (!origin) return next(); // Same-origin navigations / non-browser clients

    const normalized = origin.trim().replace(/\/+$/, '');
    const hostOrigin = `${req.protocol}://${req.get('host')}`;
    const allowed = buildAllowedOrigins(db);

    if (normalized === hostOrigin || allowed.has(normalized)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Auth-Token, X-Cafe-Id, X-Order-Track, X-Customer-Token');
      if (req.method === 'OPTIONS') return res.sendStatus(204);
      return next();
    }

    if (req.method === 'OPTIONS') {
      return res.status(403).json({ error: 'Origin not allowed by CORS policy' });
    }
    return res.status(403).json({ error: 'Origin not allowed by CORS policy' });
  };
}

// ── 9. Explicit Public Static Asset Hosting (Blocks Private Backend / DB / Scripts) ──

const BLOCKED_PATH_PREFIXES = /^\/(?:backend|data|scripts|docs|_backups|backups|backup_images|scratch|temp_chrome|node_modules|auth_info_baileys|private_proofs|\.git|\.vscode|\.remote-code-express)(?:\/|$)/i;
const BLOCKED_EXTENSIONS = /\.(?:db|db-wal|db-shm|sqlite|sqlite3|env|pem|key|crt|zip|tar|gz|tgz|bak|log|bat|ps1|sh|xlsx|xls|csv|md|map)$/i;
const BLOCKED_EXACT_NAMES = /^(?:package\.json|package-lock\.json|server\.js|START_LOCAL\.bat)$/i;

const PUBLIC_ROOT_ALLOWLIST = new Set([
  'index.html',
  'style.css',
  'menu.js',
  'hero3d.css',
  'parallax3d.js',
  'logo.png',
  'hero_bg.jpg',
  'welcome_cafe_bg.jpg',
  'combos_bg.jpg',
  'poster_vertical.jpg',
  'cat_combos.svg'
]);

function isAllowedRootPublicFile(relName) {
  if (!relName || relName.includes('/') || relName.includes('\\') || relName.includes('..')) return false;
  if (PUBLIC_ROOT_ALLOWLIST.has(relName)) return true;
  if (/^cat_[a-z0-9_-]+\.png$/i.test(relName)) return true;
  if (/^img_[a-z0-9_-]+\.jpg$/i.test(relName)) return true;
  if (/^mojito_[a-z0-9_-]+\.jpg$/i.test(relName)) return true;
  return false;
}

function setupPublicStaticHosting(app, express, rootDir, staticOptions) {
  // Global security headers & immediate fail-closed block on private files/folders
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(self), microphone=(), geolocation=(self)');
    res.setHeader('X-DNS-Prefetch-Control', 'off');
    if (req.secure || String(req.headers['x-forwarded-proto'] || '').toLowerCase() === 'https') {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }

    const p = req.path || '/';
    // Never allow path traversal or dotfiles except well-known
    if (p.includes('..') || (/\/\./.test(p) && !p.startsWith('/.well-known/'))) {
      return res.status(403).json({ error: 'Access denied' });
    }
    // Allow explicit API endpoints under /api/backup/* to pass through to RBAC,
    // while blocking static filesystem paths under /backend, /backups, etc.
    if (!p.startsWith('/api/') && !p.startsWith('/slip/')) {
      if (BLOCKED_PATH_PREFIXES.test(p) || BLOCKED_EXTENSIONS.test(p)) {
        return res.status(404).json({ error: 'Not found' });
      }
      const cleanSeg = p.replace(/^\/+/, '').split('/')[0];
      if (BLOCKED_EXACT_NAMES.test(cleanSeg)) {
        return res.status(404).json({ error: 'Not found' });
      }
    }
    next();
  });

  // Explicit public folder mounts ONLY
  app.use('/welcome', express.static(path.join(rootDir, 'welcome'), staticOptions));
  app.get('/welcome', (req, res) => res.sendFile(path.join(rootDir, 'welcome/index.html')));
  app.get('/', (req, res) => res.sendFile(path.join(rootDir, 'welcome/index.html')));

  app.use('/app', express.static(path.join(rootDir, 'app'), staticOptions));
  app.use('/Menu/app', express.static(path.join(rootDir, 'app'), staticOptions));
  app.use('/admin', express.static(path.join(rootDir, 'admin'), staticOptions));
  app.use('/Menu/admin', express.static(path.join(rootDir, 'admin'), staticOptions));
  app.use('/uploads', express.static(path.join(rootDir, 'uploads'), staticOptions));
  app.use('/Menu/uploads', express.static(path.join(rootDir, 'uploads'), staticOptions));
  app.use('/images', express.static(path.join(rootDir, 'images'), staticOptions));
  app.use('/Menu/images', express.static(path.join(rootDir, 'images'), staticOptions));
  app.use('/menu_images', express.static(path.join(rootDir, 'menu_images'), staticOptions));
  app.use('/Menu/menu_images', express.static(path.join(rootDir, 'menu_images'), staticOptions));
  app.use('/icons3d', express.static(path.join(rootDir, 'icons3d'), staticOptions));
  app.use('/Menu/icons3d', express.static(path.join(rootDir, 'icons3d'), staticOptions));
  app.use('/stitch_images', express.static(path.join(rootDir, 'stitch_images'), staticOptions));
  app.use('/Menu/stitch_images', express.static(path.join(rootDir, 'stitch_images'), staticOptions));
  app.use('/Menu', express.static(path.join(rootDir, 'Menu'), staticOptions));
  app.get('/pos', (req, res) => res.redirect('/admin/'));

  // Explicit allowlisted root public files (served under / and /Menu/)
  const serveAllowlistedRootAsset = (prefixLen) => (req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    const rel = req.path.slice(prefixLen).replace(/^\/+/, '');
    if (!isAllowedRootPublicFile(rel)) return next();
    const full = path.join(rootDir, rel);
    if (!fs.existsSync(full)) return res.status(404).end();
    return res.sendFile(full, {
      headers: {
        'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate'
      }
    });
  };
  app.get(/^\/Menu\/([^/]+)$/, serveAllowlistedRootAsset('/Menu/'.length));
  app.get(/^\/([^/]+)$/, serveAllowlistedRootAsset(1));
}

// ── 10. Centralized RBAC Matrix & Endpoint Classification ──

const ROLE_PERMISSIONS = {
  superadmin: new Set(['*']),
  owner: new Set([
    'pos', 'orders', 'kds', 'menu', 'categories', 'inventory', 'recipes',
    'suppliers', 'purchases', 'wastage', 'expenses', 'staff', 'attendance',
    'salary', 'customers', 'offers', 'marketing', 'reports', 'audit',
    'settings', 'themes', 'whatsapp', 'upi', 'backup', 'users', 'passcode', 'ai', 'feedback', 'export', 'roles'
  ]),
  manager: new Set([
    'pos', 'orders', 'kds', 'menu', 'categories', 'inventory', 'recipes',
    'suppliers', 'purchases', 'wastage', 'expenses', 'staff', 'attendance',
    'salary', 'customers', 'offers', 'marketing', 'reports', 'audit',
    'settings', 'themes', 'whatsapp', 'upi', 'passcode', 'ai', 'feedback'
  ]),
  branch_manager: new Set([
    'pos', 'orders', 'kds', 'menu:read', 'menu:kitchen', 'categories:read', 'inventory', 'recipes:read', 'expenses',
    'staff:read', 'attendance', 'customers', 'offers:read', 'reports', 'audit', 'passcode', 'feedback', 'whatsapp:dispatch', 'upi'
  ]),
  waiter: new Set([
    'pos', 'orders:read', 'orders:write', 'orders:rider', 'kds:read', 'menu:read', 'categories:read', 'customers',
    'offers:read', 'attendance:self', 'feedback'
  ]),
  cashier: new Set([
    'pos', 'orders', 'kds', 'menu:read', 'categories:read', 'customers', 'offers:read', 'upi', 'whatsapp:dispatch', 'feedback'
  ]),
  kitchen: new Set([
    'kds', 'orders:read', 'menu:read', 'menu:kitchen', 'inventory:read', 'recipes:read'
  ]),
  inventory: new Set([
    'inventory', 'recipes', 'suppliers', 'purchases', 'wastage', 'menu:read', 'categories:read'
  ]),
  accountant: new Set([
    'reports', 'expenses', 'salary', 'orders:read', 'audit', 'inventory:read', 'staff:read'
  ]),
  rider: new Set([
    'orders:read', 'orders:rider'
  ]),
  staff: new Set([
    'pos', 'orders:read', 'kds:read', 'menu:read', 'categories:read', 'attendance:self'
  ]),
  support: new Set([
    'orders:read', 'customers:read', 'menu:read', 'audit'
  ])
};

// Phase 1 (task 1.3): roles and permissions come from the database (backend/rbac.js). The matrix above is
// only the fallback for a database that has not run migration 002 yet.
let roleResolver = null;
let roleAssignable = null;
function setRoleResolver(fn, assignableFn) {
  roleResolver = typeof fn === 'function' ? fn : null;
  roleAssignable = typeof assignableFn === 'function' ? assignableFn : null;
}

/** A role key that a business may give to a team member (never 'superadmin'). */
function isAssignableRole(cafeId, role) {
  const r = String(role || '').toLowerCase();
  if (!r || r === 'superadmin') return false;
  if (roleAssignable) {
    try {
      const v = roleAssignable(cafeId || null, r);
      if (v !== null && v !== undefined) return !!v;
    } catch (_) { }
  }
  return !!ROLE_PERMISSIONS[r];
}

function permissionsForRole(role, cafeId) {
  const r = String(role || '').toLowerCase();
  if (roleResolver) {
    try {
      const fromDb = roleResolver(cafeId || null, r);
      if (fromDb !== null && fromDb !== undefined) return fromDb;
    } catch (_) { }
  }
  return ROLE_PERMISSIONS[r] || null;
}

function hasPermission(role, requiredPerm, isSuperAdmin = false, cafeId = null) {
  if (isSuperAdmin || String(role).toLowerCase() === 'superadmin') return true;
  if (!requiredPerm) return true;
  const perms = permissionsForRole(role, cafeId);
  if (!perms) return false;
  if (perms.has('*') || perms.has(requiredPerm)) return true;
  // Support broad -> :read or :write fallbacks: e.g., 'orders' grants 'orders:read'
  const base = requiredPerm.split(':')[0];
  if (perms.has(base)) return true;
  return false;
}

function fullRequestPath(req) {
  const combined = `${req.baseUrl || ''}${req.path || ''}` || '/';
  return combined.length > 1 ? combined.replace(/\/+$/, '') : combined;
}

// Public / customer-accessible API classification
function isPublicOrCustomerHandledEndpoint(req) {
  const m = req.method.toUpperCase();
  const p = fullRequestPath(req);

  // Auth & SaaS bootstrap endpoints
  if (m === 'POST' && [
    '/api/auth/login', '/api/login',
    '/api/auth/send-whatsapp-otp', '/api/auth/verify-whatsapp-otp',
    '/api/auth/verify-master-passcode',
    '/api/auth/request-passcode-reset', '/api/auth/confirm-passcode-reset',
    '/api/auth/register-restaurant', '/api/auth/verify-email',
    '/api/auth/request-password-reset', '/api/auth/confirm-password-reset',
    '/api/auth/accept-invite',
    '/api/auth/submit-lead',
    '/api/auth/request-qr',
    '/api/rider/login', '/api/rider/apply',
    '/api/platform/auth/login', '/api/platform/auth/verify-mfa'
  ].includes(p)) return 'public';

  if (m === 'GET' && ['/api/auth/gateway-status', '/api/auth/session', '/api/health', '/api/saas/plans'].includes(p)) return 'public';

  if (m === 'POST' && p === '/api/billing/webhook') return 'public';

  // Customer Auth routes handle their own requireCustomer checks
  if (p.startsWith('/api/customer/')) return 'customer';

  // Public QR Menu & Branding read endpoints
  if (m === 'GET' && (
    p.startsWith('/api/public/') ||
    p === '/api/cafes' ||
    /^\/api\/cafes\/[^/]+$/.test(p) ||
    p === '/api/menu' ||
    p === '/api/categories' ||
    p === '/api/subcategories' ||
    p === '/api/attributes' ||
    p === '/api/menu/sections' ||
    /^\/api\/menu-items\/\d+\/attributes$/.test(p) ||
    p === '/api/offers' ||
    p === '/api/settings/layout-customizer' ||
    p === '/api/theme/shoutouts' ||
    p === '/api/theme/animation' ||
    p === '/api/festival/ribbon-control' ||
    p === '/api/feedback' ||
    p === '/api/dips' ||
    p === '/api/music/playlists' ||
    p === '/api/whatsapp-gateway/status'
  )) return 'public';

  // Public cart/checkout/feedback/reservation creation & UPI QR generation/status check
  if (m === 'POST' && [
    '/api/pos/validate-cart',
    '/api/orders',
    '/api/reservations',
    '/api/feedback',
    '/api/marketing/claims',
    '/api/upi/generate-qr'
  ].includes(p)) return 'public';

  if (m === 'POST' && ['/api/upi/webhook', '/api/upi/auto-detect-alert'].includes(p)) {
    return 'upi_webhook';
  }

  if (m === 'GET' && p === '/api/backup/download-daily-latest' && req.get('x-backup-sync-key')) {
    return 'backup_sync';
  }

  if (m === 'GET' && (
    p === '/api/upi/qr-image' ||
    p.startsWith('/api/upi/payment-status/')
  )) return 'public';

  // Single order tracking / slip / reservation lookup: allowed ONLY via auth OR matching signed token / customer
  if (m === 'GET' && /^\/api\/orders\/\d+$/.test(p)) return 'order_read_or_track';
  if (m === 'GET' && p === '/api/reservations') return 'reservation_read_scoped';
  if (m === 'PUT' && /^\/api\/reservations\/\d+$/.test(p)) return 'reservation_write_scoped';

  // Viral module handles public promoter / admin roles internally, keep tenant-resolved
  if (p.startsWith('/api/v1/viral')) return 'viral_module';

  return null;
}

function getRequiredPermissionForRequest(req) {
  const m = req.method.toUpperCase();
  const p = fullRequestPath(req);
  const isRead = (m === 'GET' || m === 'HEAD');

  if (p.startsWith('/api/master/') || p.startsWith('/api/platform/')) return 'superadmin_only';
  if (p.startsWith('/api/backup')) {
    if (
      p === '/api/backup/restore' ||
      p === '/api/backup/config' ||
      p === '/api/backup/download-master-zip' ||
      p === '/api/backup/download-live' ||
      p === '/api/backup/download-daily-latest' ||
      p.startsWith('/api/backup/download/') ||
      p.startsWith('/api/backup/sync-key') ||
      (req.method.toUpperCase() === 'DELETE' && p.startsWith('/api/backup/'))
    ) {
      return 'superadmin_only';
    }
    return 'backup';
  }
  if (p === '/api/business/export') return 'export';
  if (p.startsWith('/api/audit')) return 'audit';
  if (p.startsWith('/api/auth/sessions') || p === '/api/auth/logout' || p === '/api/auth/logout-all' || p === '/api/auth/resend-verification') return 'authenticated_self';
  if (p.startsWith('/api/auth/passcode') || p.includes('passcode') || p === '/api/auth/transfer-rights') {
    return isRead ? 'pos' : 'passcode';
  }
  if (p === '/api/auth/change-password' || p === '/api/auth/me') return 'authenticated_self';
  if ((p === '/api/auth/my-businesses' && isRead) || (p === '/api/auth/switch-business' && m === 'POST')) return 'authenticated_self';
  if (p === '/api/auth/set-dynamic-passcode') return 'passcode';
  // Phase 6: every signed-in role may read which branch it works in (for the header / branch switcher)
  if (p === '/api/branches/context' && isRead) return 'authenticated_self';
  if (p.startsWith('/api/saas/') || p.startsWith('/api/branches')) return isRead ? 'pos' : 'settings';
  if (p.startsWith('/api/team')) return 'users';
  if (p === '/api/roles' || p.startsWith('/api/roles/')) return isRead ? 'users' : 'roles';
  if (p === '/api/memberships' || p.startsWith('/api/memberships/')) return 'users';
  // Every signed-in role sees why orders might stop (banner); plans, checkout and invoices stay owner-only
  if (p === '/api/billing/status' && isRead) return 'authenticated_self';
  if (p.startsWith('/api/billing/')) return 'settings';
  if (p === '/api/pos/offline-sync') return 'orders';
  if (p === '/api/settings' || p.startsWith('/api/settings/')) return 'settings';
  if (p.startsWith('/api/ai/')) return 'ai';
  if (p.startsWith('/api/cafes')) return 'settings';
  if (p.startsWith('/api/staff') || p.startsWith('/api/attendance') || p.startsWith('/api/salary')) {
    if (p.startsWith('/api/salary')) return 'salary';
    return isRead ? 'staff:read' : 'staff';
  }
  if (p.startsWith('/api/expenses') || p.startsWith('/api/expense-categories') || p.startsWith('/api/cash-reconciliation')) {
    return 'expenses';
  }
  if (p.startsWith('/api/reports/') || p.startsWith('/api/owner/')) return 'reports';
  if (p.startsWith('/api/inventory') || p.startsWith('/api/suppliers') || p.startsWith('/api/purchase-orders')) {
    return isRead ? 'inventory:read' : 'inventory';
  }
  if (p.startsWith('/api/recipes')) return isRead ? 'recipes:read' : 'recipes';
  if (p.startsWith('/api/kitchen') || p.startsWith('/api/timers') || p.startsWith('/api/order-items') || p === '/api/menu/kitchen') {
    return 'kds';
  }
  if (p.startsWith('/api/whatsapp')) {
    if (['/api/whatsapp-gateway/send-bill', '/api/whatsapp-gateway/send-slip', '/api/whatsapp-gateway/send-kot', '/api/whatsapp/bill-link', '/api/whatsapp/format-dispatch'].includes(p)) {
      return 'whatsapp:dispatch';
    }
    return 'whatsapp';
  }
  if (p.startsWith('/api/upi/')) return 'upi';
  if (p.startsWith('/api/theme') || p.startsWith('/api/themes') || p.startsWith('/api/festival')) return 'themes';
  if (p.startsWith('/api/offers') || p.startsWith('/api/marketing') || p.startsWith('/api/social-media-links')) return isRead ? 'offers:read' : 'offers';
  if (p.startsWith('/api/menu') || p.startsWith('/api/categories') || p.startsWith('/api/subcategories') || p.startsWith('/api/attributes') || p.startsWith('/api/dips') || p.startsWith('/api/music')) {
    return isRead ? 'menu:read' : 'menu';
  }
  if (p.startsWith('/api/customers')) return isRead ? 'customers:read' : 'customers';
  if (p.startsWith('/api/orders') || p.startsWith('/api/payments') || p.startsWith('/api/refunds') || p.startsWith('/api/tables') || p.startsWith('/api/reservations') || p.startsWith('/api/pos/')) {
    if (req.method.toUpperCase() === 'PUT' && /^\/api\/orders\/[^/]+$/i.test(p)) {
      return 'orders:rider'; // rider allowed ONLY on PUT /api/orders/:id (delivery fields checked further in route)
    }
    if (isRead) return 'orders:read';
    // Phase 1 (task 1.3): money actions have their own keys, so a role (e.g. waiter) can take orders without
    // taking payments, refunds or cancelling. A role with 'orders' still passes every one of them.
    if (p.startsWith('/api/refunds')) return 'orders:refund';
    if (p.startsWith('/api/payments')) return 'orders:payment';
    if (/^\/api\/orders\/[^/]+\/cancel$/i.test(p)) return 'orders:cancel';
    if (p === '/api/pos/offline-sync') return 'orders';
    return 'orders:write';
  }
  if (p === '/api/dashboard/stats') return 'pos';
  if (p === '/api/upload-image' || p === '/api/upload-document') return 'menu';
  if (p.startsWith('/api/slip/')) return 'pos';
  return 'owner_default';
}

// ── Phase 2a (BUG-01): visitors who are not signed in as staff cannot store HTML ──
// Text from the QR menu, reservations, feedback, social claims and sign-up forms is shown later in the
// staff POS. Angle brackets are removed from every string a visitor sends, so nothing they type can become
// markup or script there (or in receipts, WhatsApp texts and the kitchen ticket). Secrets are left exactly
// as typed: passwords, PINs, OTPs, tokens, signatures and codes.
const VISITOR_TEXT_KEEP_KEYS = /pass|pin|otp|token|secret|signature|hash|code|key|nonce/i;
function stripTagsFromVisitorInput(value, key = '', depth = 0) {
  if (depth > 8) return value;
  if (typeof value === 'string') {
    return VISITOR_TEXT_KEEP_KEYS.test(key) ? value : value.replace(/[<>]/g, '');
  }
  if (Array.isArray(value)) return value.map(v => stripTagsFromVisitorInput(v, key, depth + 1));
  if (value && typeof value === 'object') {
    for (const k of Object.keys(value)) value[k] = stripTagsFromVisitorInput(value[k], k, depth + 1);
  }
  return value;
}

// ── 11. Fail-Closed Multi-Tenant Context Resolver & Central API Guard ──

function createTenantAndAuthMiddleware({ db, tenantStorage, getCustomerFromReq }) {
  function resolveCafeContext(req, res, next) {
    const rawToken = extractBearerToken(req);
    const session = rawToken ? verifySessionToken(db, rawToken) : null;
    const requestedCandidate = String(req.query?.cafe || req.query?.cafeId || req.get?.('x-cafe-id') || '').trim();
    const isPublicEndpoint = Boolean(isPublicOrCustomerHandledEndpoint(req));

    // Attach verified auth session ONLY if token is genuinely valid
    if (session) {
      req.authSession = session;
      req.authUser = session.user;

      // Super Admin platform endpoints work across all tenants (no automatic tenant scoping)
      const platformPath = /^\/api\/(master|platform)\//.test(fullRequestPath(req));
      if (session.isSuperAdmin && platformPath && !requestedCandidate) {
        const home = db.prepare("SELECT * FROM cafes WHERE id = 'townside'").get() || null;
        req.cafe = home; req.cafeId = home ? home.id : 'townside';
        return tenantStorage.run({ cafeId: req.cafeId, user: session.user, cafe: home, unscoped: true }, next);
      }
      if (session.isSuperAdmin && requestedCandidate) {
        // SuperAdmin switching tenant: fail closed if target cafe does not exist!
        const target = db.prepare('SELECT * FROM cafes WHERE id = ? OR slug = ?').get(requestedCandidate, requestedCandidate);
        if (!target) {
          return res.status(404).json({ error: `Tenant cafe '${requestedCandidate}' not found` });
        }
        req.cafe = target;
        req.cafeId = target.id;
        return tenantStorage.run({ cafeId: target.id, user: session.user, cafe: target }, next);
      }

      // Non-superadmin authenticated user: session cafeId is authoritative.
      if (requestedCandidate) {
        const target = db.prepare('SELECT id, slug FROM cafes WHERE id = ? OR slug = ?').get(requestedCandidate, requestedCandidate);
        if (!target || String(target.id) !== String(session.cafeId)) {
          return res.status(403).json({ error: 'Cross-tenant access denied: tenant mismatch with authenticated membership' });
        }
      }

      const memberCafe = db.prepare('SELECT * FROM cafes WHERE id = ?').get(session.cafeId) || session.cafe;
      if (!memberCafe || ['deleted', 'suspended', 'archived'].includes(memberCafe.status)) {
        return res.status(403).json({ error: 'Cafe tenant is inactive or unavailable' });
      }
      req.cafe = memberCafe;
      req.cafeId = memberCafe.id;
      return tenantStorage.run({ cafeId: memberCafe.id, user: session.user, cafe: memberCafe }, next);
    }

    // Unauthenticated (or invalid token) request:
    // NEVER resolve a tenant from Referer on private APIs, and fail closed on unknown slug!
    let publicCandidate = requestedCandidate;
    if (!publicCandidate && isPublicEndpoint) {
      const ref = req.get?.('referer') || '';
      const m = ref.match(/[?&](?:cafe|cafeId)=([^&#]+)/i);
      if (m && m[1]) {
        try { publicCandidate = decodeURIComponent(m[1]).trim(); } catch (_) { publicCandidate = m[1].trim(); }
      }
    }

    if (publicCandidate) {
      const row = db.prepare("SELECT * FROM cafes WHERE (id = ? OR slug = ?) AND status = 'active'").get(publicCandidate, publicCandidate);
      if (!row) {
        return res.status(404).json({ error: `Cafe '${publicCandidate}' not found` });
      }
      req.cafe = row;
      req.cafeId = row.id;
      return tenantStorage.run({ cafeId: row.id, user: null, cafe: row }, next);
    }

    // Root domain default tenant ('townside') for unauthenticated requests ONLY if active cafe exists;
    // Private endpoints still fail 401 in authorizeApiRequest!
    const defaultCafe = db.prepare("SELECT * FROM cafes WHERE id = 'townside'").get();
    req.cafe = defaultCafe || { id: 'townside', slug: 'townside', name: 'Townside Cafe', status: 'active' };
    req.cafeId = req.cafe.id;
    return tenantStorage.run({ cafeId: req.cafeId, user: null, cafe: req.cafe }, next);
  }

  function authorizeApiRequest(req, res, next) {
    const classification = isPublicOrCustomerHandledEndpoint(req);
    const trackToken = String(req.query?.track || req.query?.t || req.get?.('x-order-track') || '').trim();
    const customerAuth = typeof getCustomerFromReq === 'function' ? getCustomerFromReq(req) : null;
    if (customerAuth && customerAuth.customer) {
      req.customer = customerAuth.customer;
    }
    if (!req.authUser && req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) {
      stripTagsFromVisitorInput(req.body);
    }

    if (classification === 'public' || classification === 'customer' || classification === 'viral_module') {
      return next();
    }

    if (classification === 'backup_sync') {
      if (verifyBackupSyncKeyRequest(db, req)) {
        req.isBackupSyncKey = true;
        return next();
      }
      return res.status(401).json({ error: 'Invalid backup sync key' });
    }

    if (classification === 'upi_webhook') {
      if (!req.authUser) {
        if (verifyUpiWebhookRequest(db, req)) {
          req.isVerifiedUpiWebhook = true;
          return next();
        }
        return res.status(401).json({ error: 'Authentication or valid UPI webhook secret required' });
      }
      // If authenticated user called webhook/alert directly, continue through tenant & RBAC check
    }

    if (classification === 'order_read_or_track') {
      if (req.authUser) return next();
      const orderId = String(fullRequestPath(req).split('/').pop() || '');
      if (trackToken && verifyTrackingToken(db, 'order', orderId, req.cafeId, trackToken)) {
        req.isTrackedGuest = true;
        return next();
      }
      if (req.customer) {
        const row = db.prepare('SELECT customer_id, customer_phone FROM orders WHERE id = ? AND cafe_id = ?').get(orderId, req.cafeId);
        if (row && (Number(row.customer_id) === Number(req.customer.id) || (req.customer.phone && String(row.customer_phone || '').slice(-10) === String(req.customer.phone).slice(-10)))) {
          return next();
        }
      }
      return res.status(401).json({ error: 'Authentication or order tracking token required' });
    }

    if (classification === 'reservation_read_scoped' || classification === 'reservation_write_scoped') {
      if (req.authUser) return next();
      if (req.customer) return next();
      if (trackToken && req.query?.id && verifyTrackingToken(db, 'reservation', req.query.id, req.cafeId, trackToken)) {
        return next();
      }
      if (classification === 'reservation_write_scoped') {
        const resId = fullRequestPath(req).split('/').pop();
        if (trackToken && verifyTrackingToken(db, 'reservation', resId, req.cafeId, trackToken)) {
          return next();
        }
      }
      return res.status(401).json({ error: 'Authentication required to access reservations' });
    }

    // Fail-closed private endpoint enforcement
    if (!req.authUser) {
      return res.status(401).json({ error: 'Authentication required. Please log in.' });
    }

    // Tenant membership verification (double check)
    if (!req.authUser.is_super_admin && String(req.authUser.cafe_id) !== String(req.cafeId)) {
      return res.status(403).json({ error: 'Forbidden: Tenant membership mismatch' });
    }

    const perm = getRequiredPermissionForRequest(req);
    if (perm === 'authenticated_self') return next();
    if (perm === 'superadmin_only') {
      if (!req.authUser.is_super_admin) {
        return res.status(403).json({ error: 'SuperAdmin privilege required' });
      }
      return next();
    }
    if (!hasPermission(req.authUser.role, perm, req.authUser.is_super_admin, req.cafeId)) {
      return res.status(403).json({ error: `Permission denied for role '${req.authUser.role}' (requires ${perm})` });
    }
    return next();
  }

  function authorizeSlipRequest(req, res, next) {
    if (req.authUser) return next();
    const p = fullRequestPath(req);
    const m = p.match(/\/(?:image\/)?(?:bill|kot)\/([^/?#]+)/i);
    const ident = m ? decodeURIComponent(m[1]) : '';
    const tok = String(req.query?.t || req.query?.track || '').trim();
    if (ident && tok && verifyTrackingToken(db, 'slip', ident, req.cafeId, tok)) {
      return next();
    }
    const custAuth = typeof getCustomerFromReq === 'function' ? getCustomerFromReq(req) : null;
    if (custAuth && custAuth.customer && ident && p.includes('/bill/')) {
      const ord = db.prepare('SELECT customer_id, customer_phone FROM orders WHERE (id = ? OR order_number = ?) AND cafe_id = ?').get(ident, ident, req.cafeId);
      if (ord && (Number(ord.customer_id) === Number(custAuth.customer.id) || String(ord.customer_phone || '').slice(-10) === String(custAuth.customer.phone || '').slice(-10))) {
        return next();
      }
    }
    return res.status(401).json({ error: 'Authentication or valid slip token required' });
  }

  return { resolveCafeContext, authorizeApiRequest, authorizeSlipRequest };
}

function requireAuth(req, res, next) {
  if (!req.authUser) return res.status(401).json({ error: 'Authentication required' });
  next();
}

function requireSuperAdmin(req, res, next) {
  if (!req.authUser) return res.status(401).json({ error: 'Authentication required' });
  if (!req.authUser.is_super_admin) return res.status(403).json({ error: 'SuperAdmin privilege required' });
  next();
}

function requirePermission(perm) {
  return (req, res, next) => {
    if (!req.authUser) return res.status(401).json({ error: 'Authentication required' });
    if (!hasPermission(req.authUser.role, perm, req.authUser.is_super_admin, req.cafeId)) {
      return res.status(403).json({ error: `Permission denied (requires ${perm})` });
    }
    next();
  };
}

module.exports = {
  setRoleResolver,
  isAssignableRole,
  permissionsForRole,
  stripTagsFromVisitorInput,
  scrubInheritedTownsideDefaults,
  validatePasscode,
  disableDefaultPasscodes,
  revokePlatformAdminSessions,
  revokeCafeSessions,
  disableDefaultCredentialAccounts,
  applySessionSecurityEpoch,
  SESSION_TTL_MS,
  CUSTOMER_SESSION_TTL_MS,
  OTP_TTL_MS,
  OTP_MAX_ATTEMPTS,
  OTP_COOLDOWN_MS,
  isHashedSecret,
  hashSecret,
  verifySecret,
  generateOpaqueToken,
  hashToken,
  hashOtp,
  verifyOtpHash,
  consumeRateLimit,
  getClientIp,
  makeTrackingToken,
  verifyTrackingToken,
  initSecuritySchemaAndMigrate,
  createSessionRecord,
  extractBearerToken,
  verifySessionToken,
  revokeSessionByToken,
  revokeSessionById,
  sanitizeCafePublic,
  sanitizeCafeAdmin,
  sanitizeSettingsForClient,
  createCorsMiddleware,
  setupPublicStaticHosting,
  hasPermission,
  createTenantAndAuthMiddleware,
  requireAuth,
  requireSuperAdmin,
  requirePermission,
  ROLE_PERMISSIONS,
  timingSafeEqualStr,
  verifyUpiWebhookRequest
};
