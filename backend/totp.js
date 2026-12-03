'use strict';

/**
 * FoodFlow — RFC 6238 TOTP (Google Authenticator / Authy / Microsoft Authenticator compatible).
 * No external dependencies. Secrets are stored encrypted at rest with AES-256-GCM.
 */

const crypto = require('crypto');

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32Encode(buf) {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

function base32Decode(str) {
  const clean = String(str || '').toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const out = [];
  for (const ch of clean) {
    value = (value << 5) | B32.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

function generateSecret(bytes = 20) {
  return base32Encode(crypto.randomBytes(bytes));
}

function hotp(secretB32, counter, digits = 6) {
  const key = base32Decode(secretB32);
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac('sha1', key).update(msg).digest();
  const offset = h[h.length - 1] & 0x0f;
  const code = ((h[offset] & 0x7f) << 24) | (h[offset + 1] << 16) | (h[offset + 2] << 8) | h[offset + 3];
  return String(code % 10 ** digits).padStart(digits, '0');
}

function currentStep(nowMs = Date.now(), period = 30) {
  return Math.floor(nowMs / 1000 / period);
}

function generateCode(secretB32, nowMs = Date.now()) {
  return hotp(secretB32, currentStep(nowMs));
}

/**
 * Verify a code within ±window steps. Returns the matched step (for replay protection) or null.
 * Codes for steps <= lastUsedStep are rejected so an intercepted code cannot be reused.
 */
function verifyCode(secretB32, code, { window = 1, lastUsedStep = null, nowMs = Date.now() } = {}) {
  const c = String(code || '').replace(/\s+/g, '');
  if (!/^\d{6}$/.test(c) || !secretB32) return null;
  const step = currentStep(nowMs);
  for (let w = -window; w <= window; w++) {
    const s = step + w;
    if (lastUsedStep !== null && lastUsedStep !== undefined && s <= Number(lastUsedStep)) continue;
    const expected = hotp(secretB32, s);
    if (crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(c))) return s;
  }
  return null;
}

function otpauthUrl(secretB32, accountName, issuer = 'FoodFlow') {
  const label = encodeURIComponent(`${issuer}:${accountName}`);
  return `otpauth://totp/${label}?secret=${secretB32}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
}

// ── Encryption at rest for MFA secrets ──
function deriveKey(masterSecret) {
  return crypto.createHash('sha256').update(`foodflow-mfa:${String(masterSecret || '')}`).digest();
}

function encryptSecret(plain, masterSecret) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', deriveKey(masterSecret), iv);
  const enc = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `gcm$${iv.toString('base64')}$${tag.toString('base64')}$${enc.toString('base64')}`;
}

function decryptSecret(stored, masterSecret) {
  const parts = String(stored || '').split('$');
  if (parts.length !== 4 || parts[0] !== 'gcm') return null;
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', deriveKey(masterSecret), Buffer.from(parts[1], 'base64'));
    decipher.setAuthTag(Buffer.from(parts[2], 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(parts[3], 'base64')), decipher.final()]).toString('utf8');
  } catch (_) {
    return null;
  }
}

module.exports = {
  base32Encode,
  base32Decode,
  generateSecret,
  generateCode,
  verifyCode,
  currentStep,
  otpauthUrl,
  encryptSecret,
  decryptSecret
};
