'use strict';

/**
 * FoodFlow — Platform (Super Admin) accounts.
 *
 * Super Admin is a separate identity from every cafe owner, staff member or customer:
 *  - stored in its own `platform_admins` table (never derived from a phone number or role string)
 *  - email + strong password (scrypt) + mandatory TOTP MFA
 *  - persistent account lockout and per-IP rate limiting
 *  - short-lived sessions (12h), revocable, re-validated against the table on every request
 *
 * Accounts are created only from the command line (scripts/create_super_admin.js),
 * never by an HTTP endpoint and never with a default password.
 */

const crypto = require('crypto');
const security = require('./security');
const totp = require('./totp');
const lockout = require('./lockout');
const envConfig = require('./config/env');

const PLATFORM_SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const CHALLENGE_TTL_MS = 5 * 60 * 1000;
const MIN_PASSWORD_LENGTH = 12;

function initPlatformAdminSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS platform_admins (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      mfa_secret_enc TEXT,
      mfa_enabled INTEGER NOT NULL DEFAULT 0,
      mfa_last_step INTEGER,
      status TEXT NOT NULL DEFAULT 'active',
      last_login_at INTEGER,
      password_changed_at INTEGER,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS platform_auth_challenges (
      token_hash TEXT PRIMARY KEY,
      admin_id INTEGER NOT NULL,
      purpose TEXT NOT NULL,
      pending_secret_enc TEXT,
      attempts INTEGER NOT NULL DEFAULT 0,
      expires_at INTEGER NOT NULL
    );
  `);
}

function validatePasswordStrength(pw) {
  const s = String(pw || '');
  if (s.length < MIN_PASSWORD_LENGTH) return `Password must be at least ${MIN_PASSWORD_LENGTH} characters.`;
  const classes = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter(r => r.test(s)).length;
  if (classes < 3) return 'Password must mix at least three of: lowercase, uppercase, digits, symbols.';
  return null;
}

function generateStrongPassword() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#%*-_';
  let out = '';
  const bytes = crypto.randomBytes(24);
  for (const b of bytes) out += alphabet[b % alphabet.length];
  // guarantee classes
  return out.slice(0, 20) + 'A' + 'z' + '7' + '#';
}

function createPlatformAdmin(db, { email, name, password }) {
  initPlatformAdminSchema(db);
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(cleanEmail)) throw new Error('A valid email address is required.');
  const pw = password || generateStrongPassword();
  const weak = validatePasswordStrength(pw);
  if (weak) throw new Error(weak);
  const now = Date.now();
  db.prepare(`INSERT INTO platform_admins (email, name, password_hash, created_at, password_changed_at) VALUES (?, ?, ?, ?, ?)`)
    .run(cleanEmail, String(name || 'Platform Admin').trim(), security.hashSecret(pw), now, now);
  return { email: cleanEmail, password: pw };
}

function getActivePlatformAdmin(db, id) {
  try {
    return db.prepare("SELECT * FROM platform_admins WHERE id = ? AND status = 'active'").get(id) || null;
  } catch (_) {
    return null;
  }
}

function issueChallenge(db, adminId, purpose, pendingSecretEnc = null) {
  const raw = security.generateOpaqueToken(32);
  db.prepare('DELETE FROM platform_auth_challenges WHERE expires_at < ? OR admin_id = ?').run(Date.now(), adminId);
  db.prepare('INSERT INTO platform_auth_challenges (token_hash, admin_id, purpose, pending_secret_enc, expires_at) VALUES (?, ?, ?, ?, ?)')
    .run(security.hashToken(raw), adminId, purpose, pendingSecretEnc, Date.now() + CHALLENGE_TTL_MS);
  return raw;
}

function setupPlatformAdminRoutes(app, db, auditLog) {
  initPlatformAdminSchema(db);
  lockout.initLockoutSchema(db);
  const mfaKey = envConfig.authSecret;

  const genericFail = (res, status = 401) =>
    res.status(status).json({ success: false, error: 'Invalid email, password or verification code.' });

  // Step 1: email + password
  app.post('/api/platform/auth/login', async (req, res) => {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    if (!email || !password) return res.status(400).json({ success: false, error: 'Email and password are required.' });

    const ipRl = security.consumeRateLimit(`platform_login_ip:${security.getClientIp(req)}`, 20, 15 * 60 * 1000);
    if (!ipRl.allowed) return res.status(429).json({ success: false, error: `Too many attempts. Retry in ${ipRl.retryAfterSec}s.` });

    const lockKey = `platform:${email}`;
    const lock = lockout.getLockStatus(db, lockKey);
    if (lock.locked) {
      return res.status(423).json({ success: false, locked: true, error: `Account temporarily locked. Retry in ${lock.retryAfterSec}s.` });
    }

    const admin = db.prepare("SELECT * FROM platform_admins WHERE email = ?").get(email);
    // Always run scrypt to keep timing similar for unknown accounts
    const check = security.verifySecret(password, admin ? admin.password_hash : 'scrypt$00$00');
    if (!admin || admin.status !== 'active' || !check.valid) {
      const f = lockout.recordFailure(db, lockKey);
      if (typeof auditLog === 'function') auditLog(null, email, 'PLATFORM_LOGIN_FAILED', 'security', null, null, null, `Failed Super Admin password attempt for ${email}`, 'Platform Auth');
      if (f.locked) return res.status(423).json({ success: false, locked: true, error: `Account temporarily locked. Retry in ${f.retryAfterSec}s.` });
      return genericFail(res);
    }

    if (admin.mfa_enabled && admin.mfa_secret_enc) {
      const challenge = issueChallenge(db, admin.id, 'mfa_verify');
      return res.json({ success: true, mfa_required: true, challenge_token: challenge });
    }

    // First login: MFA enrollment is mandatory before any session is issued
    const secret = totp.generateSecret();
    const challenge = issueChallenge(db, admin.id, 'mfa_enroll', totp.encryptSecret(secret, mfaKey));
    const otpauth = totp.otpauthUrl(secret, admin.email);
    let qr = null;
    try { qr = await require('qrcode').toDataURL(otpauth, { margin: 1, width: 220 }); } catch (_) { }
    return res.json({
      mfa_qr_data_url: qr,
      success: true,
      mfa_setup_required: true,
      challenge_token: challenge,
      mfa_secret: secret,
      otpauth_url: otpauth
    });
  });

  // Step 2: TOTP code (verifies enrollment or a normal login), then issues the session
  app.post('/api/platform/auth/verify-mfa', (req, res) => {
    const rawChallenge = String(req.body?.challenge_token || '');
    const code = String(req.body?.code || '');
    if (!rawChallenge || !code) return res.status(400).json({ success: false, error: 'Verification code is required.' });

    const ipRl = security.consumeRateLimit(`platform_mfa_ip:${security.getClientIp(req)}`, 20, 15 * 60 * 1000);
    if (!ipRl.allowed) return res.status(429).json({ success: false, error: `Too many attempts. Retry in ${ipRl.retryAfterSec}s.` });

    const ch = db.prepare('SELECT * FROM platform_auth_challenges WHERE token_hash = ?').get(security.hashToken(rawChallenge));
    if (!ch || ch.expires_at < Date.now()) return res.status(401).json({ success: false, error: 'Sign-in session expired. Please start again.' });

    const admin = getActivePlatformAdmin(db, ch.admin_id);
    if (!admin) return genericFail(res);

    const lockKey = `platform:${admin.email}`;
    const lock = lockout.getLockStatus(db, lockKey);
    if (lock.locked) return res.status(423).json({ success: false, locked: true, error: `Account temporarily locked. Retry in ${lock.retryAfterSec}s.` });

    const secretEnc = ch.purpose === 'mfa_enroll' ? ch.pending_secret_enc : admin.mfa_secret_enc;
    const secret = totp.decryptSecret(secretEnc, mfaKey);
    const step = secret ? totp.verifyCode(secret, code, { lastUsedStep: admin.mfa_last_step }) : null;

    if (step === null) {
      db.prepare('UPDATE platform_auth_challenges SET attempts = attempts + 1 WHERE token_hash = ?').run(ch.token_hash);
      if (ch.attempts + 1 >= 5) db.prepare('DELETE FROM platform_auth_challenges WHERE token_hash = ?').run(ch.token_hash);
      const f = lockout.recordFailure(db, lockKey);
      if (typeof auditLog === 'function') auditLog(null, admin.email, 'PLATFORM_MFA_FAILED', 'security', null, null, null, 'Failed Super Admin MFA code', 'Platform Auth');
      if (f.locked) return res.status(423).json({ success: false, locked: true, error: `Account temporarily locked. Retry in ${f.retryAfterSec}s.` });
      return genericFail(res);
    }

    db.prepare('DELETE FROM platform_auth_challenges WHERE token_hash = ?').run(ch.token_hash);
    lockout.clearFailures(db, lockKey);
    const now = Date.now();
    if (ch.purpose === 'mfa_enroll') {
      db.prepare('UPDATE platform_admins SET mfa_secret_enc = ?, mfa_enabled = 1, mfa_last_step = ?, last_login_at = ? WHERE id = ?')
        .run(secretEnc, step, now, admin.id);
    } else {
      db.prepare('UPDATE platform_admins SET mfa_last_step = ?, last_login_at = ? WHERE id = ?').run(step, now, admin.id);
    }

    const sess = security.createSessionRecord(db, {
      user: { id: admin.id, name: admin.name, email: admin.email, role: 'superadmin', platform_admin_id: admin.id, cafe_id: 'townside' },
      cafe: db.prepare("SELECT * FROM cafes WHERE id = 'townside'").get() || null,
      ttlMs: PLATFORM_SESSION_TTL_MS,
      req,
      platformAdmin: true
    });
    if (typeof auditLog === 'function') auditLog(null, admin.email, 'PLATFORM_LOGIN_SUCCESS', 'security', null, null, null, `Super Admin ${admin.email} signed in with MFA`, 'Platform Auth');
    return res.json({ success: true, token: sess.token, session_id: sess.sessionId, user: sess.user, expires_at: sess.expiresAt });
  });

  // Change own password (Super Admin only) — revokes all other platform sessions
  app.post('/api/platform/auth/change-password', security.requireSuperAdmin, (req, res) => {
    const admin = getActivePlatformAdmin(db, req.authUser.platform_admin_id);
    if (!admin) return res.status(403).json({ success: false, error: 'Super Admin account not found.' });
    const current = String(req.body?.current_password || '');
    const next = String(req.body?.new_password || '');
    if (!security.verifySecret(current, admin.password_hash).valid) return res.status(401).json({ success: false, error: 'Current password is incorrect.' });
    const weak = validatePasswordStrength(next);
    if (weak) return res.status(400).json({ success: false, error: weak });
    db.prepare('UPDATE platform_admins SET password_hash = ?, password_changed_at = ? WHERE id = ?').run(security.hashSecret(next), Date.now(), admin.id);
    const revoked = security.revokePlatformAdminSessions(db, admin.id, req.authSession?.sessionId);
    if (typeof auditLog === 'function') auditLog(null, admin.email, 'PLATFORM_PASSWORD_CHANGED', 'security', null, null, null, `Super Admin password changed; ${revoked} other session(s) revoked`, 'Platform Auth');
    return res.json({ success: true, revoked_sessions: revoked });
  });

  // Unlock a locked owner/staff/platform account (Super Admin only)
  app.post('/api/platform/security/unlock', security.requireSuperAdmin, (req, res) => {
    const key = String(req.body?.key || '').trim();
    if (!key) return res.status(400).json({ success: false, error: 'Lock key is required.' });
    lockout.adminUnlock(db, key);
    if (typeof auditLog === 'function') auditLog(null, req.authUser.email, 'ACCOUNT_UNLOCKED', 'security', null, null, null, `Unlocked ${key}`, 'Platform Auth');
    return res.json({ success: true });
  });

  app.get('/api/platform/security/lockouts', security.requireSuperAdmin, (req, res) => {
    const rows = db.prepare('SELECT key, failures, locked_until, lock_count, updated_at FROM auth_lockouts WHERE locked_until > ? ORDER BY updated_at DESC LIMIT 200').all(Date.now());
    return res.json({ success: true, lockouts: rows });
  });
}

module.exports = {
  PLATFORM_SESSION_TTL_MS,
  initPlatformAdminSchema,
  createPlatformAdmin,
  getActivePlatformAdmin,
  validatePasswordStrength,
  generateStrongPassword,
  setupPlatformAdminRoutes
};
