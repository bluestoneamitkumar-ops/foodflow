'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function loadDotEnv(envPath) {
  try {
    if (!fs.existsSync(envPath)) return;
    const content = fs.readFileSync(envPath, 'utf8');
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const eq = line.indexOf('=');
      if (eq <= 0) continue;
      const key = line.slice(0, eq).trim();
      let val = line.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (process.env[key] === undefined) {
        process.env[key] = val;
      }
    }
  } catch (err) {
    console.warn('[env] Could not read .env:', err.message);
  }
}

loadDotEnv(path.resolve(__dirname, '../../.env'));

const nodeEnv = (process.env.NODE_ENV || 'development').trim().toLowerCase();
const isProd = nodeEnv === 'production';

// Ephemeral fallback ONLY in non-production when AUTH_SECRET is not set.
let authSecret = (process.env.AUTH_SECRET || '').trim();
if (isProd && (authSecret.length < 32 || /change-me/i.test(authSecret))) {
  throw new Error('[SECURITY] AUTH_SECRET is too short or still the example value. Refusing to start in production.');
}
if (!authSecret) {
  if (isProd) {
    throw new Error('[SECURITY] AUTH_SECRET must be set in production (64 hex chars). Refusing to start.');
  }
  authSecret = crypto.createHash('sha256').update(`dev-local:${path.resolve(__dirname, '../..')}`).digest('hex');
}

const rawOrigins = (process.env.CORS_ORIGINS || '').trim();
const corsOrigins = rawOrigins
  ? rawOrigins.split(',').map(s => s.trim()).filter(Boolean)
  : [];

module.exports = {
  nodeEnv,
  isProd,
  port: Number(process.env.PORT) || 5000,
  publicBaseUrl: (process.env.PUBLIC_BASE_URL || '').trim(),
  corsOrigins,
  authSecret,
  sessionTtlMs: Math.max(1, Number(process.env.SESSION_TTL_HOURS) || 168) * 3600 * 1000,
  customerSessionTtlMs: Math.max(1, Number(process.env.CUSTOMER_SESSION_TTL_DAYS) || 30) * 86400 * 1000,
  rateLimitWindowMs: Math.max(1000, Number(process.env.RATE_LIMIT_WINDOW_MS) || 60000),
  rateLimitMax: Math.max(20, Number(process.env.RATE_LIMIT_MAX) || 300),
  authRateLimitMax: Math.max(5, Number(process.env.AUTH_RATE_LIMIT_MAX) || 25),
  dbEngine: (process.env.DB_ENGINE || 'sqlite').trim().toLowerCase(),
  databaseUrl: (process.env.DATABASE_URL || '').trim(),
  pgPoolMax: Math.max(2, Number(process.env.PG_POOL_MAX) || 20),
  pgSsl: String(process.env.PG_SSL || 'false').toLowerCase() === 'true',
  defaultCurrencyCode: (process.env.DEFAULT_CURRENCY_CODE || 'INR').trim(),
  defaultCurrencySymbol: (process.env.DEFAULT_CURRENCY_SYMBOL || '₹').trim(),
  defaultTimezone: (process.env.DEFAULT_TIMEZONE || 'Asia/Kolkata').trim(),
  defaultLocale: (process.env.DEFAULT_LOCALE || 'en-IN').trim(),
  defaultCountryCode: (process.env.DEFAULT_COUNTRY_CODE || 'IN').trim(),
  defaultTaxRate: Number(process.env.DEFAULT_TAX_RATE ?? 5),
  defaultTaxLabel: (process.env.DEFAULT_TAX_LABEL || 'GST').trim(),
  geminiApiKey: (process.env.GEMINI_API_KEY || '').trim(),
  upiWebhookSecret: (process.env.UPI_WEBHOOK_SECRET || '').trim(),
  stripeSecretKey: (process.env.STRIPE_SECRET_KEY || '').trim(),
  stripeWebhookSecret: (process.env.STRIPE_WEBHOOK_SECRET || '').trim(),
  razorpayKeyId: (process.env.RAZORPAY_KEY_ID || '').trim(),
  razorpayKeySecret: (process.env.RAZORPAY_KEY_SECRET || '').trim(),
  razorpayWebhookSecret: (process.env.RAZORPAY_WEBHOOK_SECRET || '').trim(),
  // API hosts can be pointed at a local mock in tests; defaults are the real gateways.
  razorpayApiBase: (process.env.RAZORPAY_API_BASE || 'https://api.razorpay.com').trim().replace(/\/+$/, ''),
  stripeApiBase: (process.env.STRIPE_API_BASE || 'https://api.stripe.com').trim().replace(/\/+$/, ''),
  billingJobDisabled: process.env.BILLING_JOB_DISABLE === '1',
  smtpHost: (process.env.SMTP_HOST || '').trim(),
  smtpPort: Number(process.env.SMTP_PORT) || 587,
  smtpSecure: String(process.env.SMTP_SECURE || 'false').toLowerCase() === 'true',
  smtpUser: (process.env.SMTP_USER || '').trim(),
  smtpPass: (process.env.SMTP_PASS || '').trim(),
  smtpFrom: (process.env.SMTP_FROM || 'noreply@townsidecafe.in').trim()
};
