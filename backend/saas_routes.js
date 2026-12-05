'use strict';

/**
 * Townside Cafe SaaS — Phases 1, 4, 5, 6, 7, 8 Routes & Business Modules
 *
 * Implements cleanly separated SaaS capabilities:
 * - Phase 1: Self-serve Restaurant Registration, Email Verification, Password Reset,
 *            Onboarding Checklist, Multi-Branch Management, Team Invites & RBAC
 * - Phase 4: Offline POS Idempotent Sync Queue + Inventory Batches & Expiry Alerts
 * - Phase 5: Real Multi-Branch Analytics & Branch Comparison (replaces mock data)
 * - Phase 7: Real Historical Sales Forecasting, Menu Recommendations & Daily Business Reports
 * - Phase 8: Commercial SaaS Plans (Free Trial, Starter, Pro, Enterprise), Quotas,
 *            Stripe/Razorpay Tokenized Billing & Super Admin Subscription Overrides
 */

const crypto = require('crypto');
const security = require('./security');
const notifySvc = require('./services/notificationService');
const payGateway = require('./services/paymentGateway');
const billing = require('./billing');
const platformConsole = require('./platform_console');
const env = require('./config/env');
const { asRepo } = require('./db/repo');

function ensureSaasSchema(db, updateCafeSettings) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS branches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      cafe_id TEXT NOT NULL,
      name TEXT NOT NULL,
      code TEXT,
      address TEXT DEFAULT '',
      city TEXT DEFAULT '',
      country TEXT DEFAULT 'IN',
      phone TEXT DEFAULT '',
      timezone TEXT DEFAULT 'Asia/Kolkata',
      currency_code TEXT DEFAULT 'INR',
      currency_symbol TEXT DEFAULT '₹',
      is_primary INTEGER DEFAULT 0,
      status TEXT DEFAULT 'active',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(cafe_id, name)
    );
    CREATE INDEX IF NOT EXISTS idx_branches_cafe ON branches(cafe_id);

    CREATE TABLE IF NOT EXISTS email_verification_tokens (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      email TEXT NOT NULL,
      token_hash TEXT UNIQUE NOT NULL,
      expires_at INTEGER NOT NULL,
      used_at INTEGER,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS password_reset_tokens (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      email TEXT NOT NULL,
      token_hash TEXT UNIQUE NOT NULL,
      expires_at INTEGER NOT NULL,
      used_at INTEGER,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS staff_invitations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      cafe_id TEXT NOT NULL,
      branch_id INTEGER,
      email TEXT NOT NULL,
      phone TEXT DEFAULT '',
      role TEXT NOT NULL DEFAULT 'staff',
      token_hash TEXT UNIQUE NOT NULL,
      invited_by INTEGER,
      status TEXT DEFAULT 'pending',
      expires_at INTEGER NOT NULL,
      accepted_at INTEGER,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_invites_cafe ON staff_invitations(cafe_id);

    CREATE TABLE IF NOT EXISTS saas_plans (
      code TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT,
      price_usd_monthly REAL NOT NULL DEFAULT 0,
      price_usd_annual REAL NOT NULL DEFAULT 0,
      price_inr_monthly REAL NOT NULL DEFAULT 0,
      price_inr_annual REAL NOT NULL DEFAULT 0,
      max_branches INTEGER NOT NULL DEFAULT 1,
      max_staff INTEGER NOT NULL DEFAULT 5,
      max_menu_items INTEGER NOT NULL DEFAULT 100,
      features_json TEXT NOT NULL DEFAULT '{}',
      sort_order INTEGER DEFAULT 0,
      is_active INTEGER DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS tenant_subscriptions (
      cafe_id TEXT PRIMARY KEY,
      plan_code TEXT NOT NULL DEFAULT 'free_trial',
      status TEXT NOT NULL DEFAULT 'trialing',
      billing_cycle TEXT DEFAULT 'monthly',
      currency TEXT DEFAULT 'USD',
      trial_ends_at INTEGER,
      current_period_start INTEGER,
      current_period_end INTEGER,
      gateway_provider TEXT,
      gateway_customer_id TEXT,
      gateway_subscription_id TEXT,
      cancel_at_period_end INTEGER DEFAULT 0,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS billing_invoices (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      cafe_id TEXT NOT NULL,
      invoice_number TEXT UNIQUE NOT NULL,
      plan_code TEXT NOT NULL,
      billing_cycle TEXT DEFAULT 'monthly',
      amount REAL NOT NULL DEFAULT 0,
      currency TEXT DEFAULT 'USD',
      status TEXT DEFAULT 'paid',
      provider TEXT DEFAULT 'manual',
      provider_ref TEXT,
      period_start TEXT,
      period_end TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_invoices_cafe ON billing_invoices(cafe_id);

    CREATE TABLE IF NOT EXISTS inventory_batches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      cafe_id TEXT NOT NULL,
      branch_id INTEGER,
      inventory_item_id INTEGER NOT NULL,
      batch_number TEXT NOT NULL,
      quantity REAL NOT NULL DEFAULT 0,
      unit_cost REAL NOT NULL DEFAULT 0,
      expiry_date TEXT,
      received_date TEXT DEFAULT CURRENT_DATE,
      notes TEXT,
      status TEXT DEFAULT 'active',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_inv_batches_cafe_exp ON inventory_batches(cafe_id, expiry_date);

    CREATE TABLE IF NOT EXISTS daily_business_reports (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      cafe_id TEXT NOT NULL,
      report_date TEXT NOT NULL,
      summary_json TEXT NOT NULL,
      dispatched_channels TEXT DEFAULT '',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(cafe_id, report_date)
    );
  `);

  notifySvc.ensureNotificationTable(db);

  // Safe additive columns on core tables
  const alterStmts = [
    "ALTER TABLE users ADD COLUMN branch_id INTEGER",
    "ALTER TABLE users ADD COLUMN email_verified INTEGER DEFAULT 0",
    "ALTER TABLE users ADD COLUMN phone TEXT",
    "ALTER TABLE users ADD COLUMN locale TEXT DEFAULT 'en-US'",
    "ALTER TABLE users ADD COLUMN last_login_at TEXT",
    "ALTER TABLE cafes ADD COLUMN country_code TEXT DEFAULT 'IN'",
    "ALTER TABLE cafes ADD COLUMN currency_code TEXT DEFAULT 'INR'",
    "ALTER TABLE cafes ADD COLUMN timezone TEXT DEFAULT 'Asia/Kolkata'",
    "ALTER TABLE cafes ADD COLUMN locale TEXT DEFAULT 'en-IN'",
    "ALTER TABLE cafes ADD COLUMN date_format TEXT DEFAULT 'DD/MM/YYYY'",
    "ALTER TABLE cafes ADD COLUMN tax_system TEXT DEFAULT 'GST'",
    "ALTER TABLE cafes ADD COLUMN tax_label TEXT DEFAULT 'GST'",
    "ALTER TABLE cafes ADD COLUMN default_tax_rate REAL DEFAULT 5",
    "ALTER TABLE cafes ADD COLUMN language TEXT DEFAULT 'en'",
    "ALTER TABLE cafes ADD COLUMN phone_country_code TEXT DEFAULT '+91'",
    "ALTER TABLE cafes ADD COLUMN onboarding_json TEXT DEFAULT '{}'",
    "ALTER TABLE orders ADD COLUMN branch_id INTEGER",
    "ALTER TABLE orders ADD COLUMN client_order_uuid TEXT",
    "ALTER TABLE staff ADD COLUMN branch_id INTEGER",
    "ALTER TABLE inventory_items ADD COLUMN branch_id INTEGER",
    "ALTER TABLE inventory_items ADD COLUMN next_expiry_date TEXT",
    "ALTER TABLE tables ADD COLUMN branch_id INTEGER",
    "ALTER TABLE expenses ADD COLUMN branch_id INTEGER"
  ];
  for (const sql of alterStmts) {
    try { db.exec(sql); } catch (_) { }
  }
  try { db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_cafe_client_uuid ON orders(cafe_id, client_order_uuid) WHERE client_order_uuid IS NOT NULL'); } catch (_) { }

  // Mark existing Townside seeded owner/users as verified
  try {
    db.prepare("UPDATE users SET email_verified = 1 WHERE cafe_id = 'townside'").run();
  } catch (_) { }

  // Seed default primary branch for each active cafe missing a branch
  try {
    const cafes = db.prepare('SELECT * FROM cafes').all();
    for (const c of cafes) {
      const bCount = db.prepare('SELECT COUNT(*) as c FROM branches WHERE cafe_id = ?').get(c.id).c;
      if (bCount === 0) {
        db.prepare(`
          INSERT INTO branches (cafe_id, name, code, address, city, country, phone, timezone, currency_code, currency_symbol, is_primary, status)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'active')
        `).run(
          c.id,
          `${c.name} — Main Branch`,
          'MAIN',
          c.address || '',
          c.city || '',
          c.country_code || 'IN',
          c.phone || '',
          c.timezone || 'Asia/Kolkata',
          c.currency_code || 'INR',
          c.currency || '₹'
        );
      }
    }
  } catch (_) { }

  // Seed SaaS Commercial Plans (Free Trial, Starter, Professional, Enterprise)
  const plans = [
    ['free_trial', 'Free Trial (14 Days)', 'Try full cloud POS & QR menu free for 14 days', 0, 0, 0, 0, 1, 5, 100, JSON.stringify({ pos: true, kds: true, qr_menu: true, offline_pos: false, multi_branch: false, ai_insights: false, custom_domain: false }), 1],
    ['starter', 'Starter', 'Single-outlet POS, KDS, Inventory & Digital Menu', 29, 290, 999, 9990, 1, 10, 250, JSON.stringify({ pos: true, kds: true, qr_menu: true, offline_pos: true, multi_branch: false, ai_insights: false, custom_domain: false }), 2],
    ['professional', 'Professional', 'Multi-branch growth suite with AI forecasting, WhatsApp & Offline POS', 79, 790, 2499, 24990, 5, 50, 2000, JSON.stringify({ pos: true, kds: true, qr_menu: true, offline_pos: true, multi_branch: true, ai_insights: true, custom_domain: true }), 3],
    ['enterprise', 'Enterprise', 'Unlimited branches, staff, custom domains, dedicated SLA & API access', 199, 1990, 6999, 69990, 999, 9999, 50000, JSON.stringify({ pos: true, kds: true, qr_menu: true, offline_pos: true, multi_branch: true, ai_insights: true, custom_domain: true, webhooks: true }), 4]
  ];
  const insPlan = db.prepare(`
    INSERT OR IGNORE INTO saas_plans
    (code, name, description, price_usd_monthly, price_usd_annual, price_inr_monthly, price_inr_annual, max_branches, max_staff, max_menu_items, features_json, sort_order)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const p of plans) insPlan.run(...p);

  // Give Townside flagship & any existing cafe an active subscription
  try {
    const cafes = db.prepare('SELECT id FROM cafes').all();
    const now = Date.now();
    const oneYear = 365 * 86400 * 1000;
    const twoWeeks = 14 * 86400 * 1000;
    for (const c of cafes) {
      const existing = db.prepare('SELECT cafe_id FROM tenant_subscriptions WHERE cafe_id = ?').get(c.id);
      if (!existing) {
        const isFlagship = c.id === 'townside';
        db.prepare(`
          INSERT INTO tenant_subscriptions (cafe_id, plan_code, status, billing_cycle, currency, trial_ends_at, current_period_start, current_period_end, gateway_provider)
          VALUES (?, ?, ?, 'monthly', 'INR', ?, ?, ?, 'internal')
        `).run(
          c.id,
          isFlagship ? 'enterprise' : 'free_trial',
          isFlagship ? 'active' : 'trialing',
          isFlagship ? null : (now + twoWeeks),
          now,
          now + (isFlagship ? oneYear : twoWeeks)
        );
      }
    }
  } catch (_) { }
}

function getEffectiveSubscription(db, cafeId) {
  let sub = db.prepare('SELECT * FROM tenant_subscriptions WHERE cafe_id = ?').get(cafeId);
  if (!sub) {
    const now = Date.now();
    db.prepare(`
      INSERT OR IGNORE INTO tenant_subscriptions (cafe_id, plan_code, status, billing_cycle, currency, trial_ends_at, current_period_start, current_period_end)
      VALUES (?, 'free_trial', 'trialing', 'monthly', 'INR', ?, ?, ?)
    `).run(cafeId, now + 14 * 86400 * 1000, now, now + 14 * 86400 * 1000);
    sub = db.prepare('SELECT * FROM tenant_subscriptions WHERE cafe_id = ?').get(cafeId);
  }
  const plan = db.prepare('SELECT * FROM saas_plans WHERE code = ?').get(sub.plan_code) ||
    db.prepare("SELECT * FROM saas_plans WHERE code = 'free_trial'").get();
  const isTrialExpired = sub.status === 'trialing' && sub.trial_ends_at && Date.now() > Number(sub.trial_ends_at);
  return {
    ...sub,
    effective_status: isTrialExpired ? 'expired' : sub.status,
    trial_expired: Boolean(isTrialExpired),
    plan: plan ? { ...plan, features: JSON.parse(plan.features_json || '{}') } : null
  };
}

async function checkPlanLimit(db, cafeId, resource) {
  const sub = getEffectiveSubscription(db, cafeId);
  if (cafeId === billing.PRIMARY_CAFE) return { allowed: true };
  const st = await billing.billingState(db, cafeId);
  if (st.phase === 'grace' || st.phase === 'locked') {
    return { allowed: false, reason: 'Your plan has ended. Please choose a plan to add more.' };
  }
  if (!sub.plan) return { allowed: true };
  if (resource === 'branches') {
    const cnt = db.prepare("SELECT COUNT(*) as c FROM branches WHERE cafe_id = ? AND status = 'active'").get(cafeId).c;
    if (cnt >= sub.plan.max_branches) {
      return { allowed: false, reason: `Plan limit reached: max ${sub.plan.max_branches} branch(es) on '${sub.plan.name}' plan.` };
    }
  }
  if (resource === 'staff') {
    const cnt = db.prepare("SELECT COUNT(*) as c FROM users WHERE cafe_id = ?").get(cafeId).c;
    if (cnt >= sub.plan.max_staff) {
      return { allowed: false, reason: `Plan limit reached: max ${sub.plan.max_staff} user(s) on '${sub.plan.name}' plan.` };
    }
  }
  return { allowed: true };
}

function setupSaasRoutes(app, deps) {
  const { db, getActiveCafeId, getCafeSettings, updateCafeSettings, provisionNewCafeData, waGateway, broadcast, auditLog, prepareOrderItemsAndTotals, insertOrderItemsAndDeductStock, generateOrderNumber, branchSvc } = deps;
  const q = asRepo(db);  // Phase 7b-2c: query layer for transactional order writes
  const mems = require('./memberships').forDb(db);  // Phase 1 (1.4)

  ensureSaasSchema(db, updateCafeSettings);

  // ── 1. Health / Readiness Endpoint ──
  app.get('/api/health', (req, res) => {
    const t0 = Date.now();
    try {
      const ok = db.prepare('SELECT 1 as ok').get();
      res.json({
        ok: true,
        status: 'healthy',
        engine: 'sqlite',
        db_ok: Boolean(ok?.ok),
        latency_ms: Date.now() - t0,
        uptime_sec: Math.round(process.uptime()),
        timestamp: new Date().toISOString()
      });
    } catch (err) {
      res.status(503).json({ ok: false, status: 'unhealthy', error: err.message });
    }
  });

  // ── 2. Self-Serve Restaurant SaaS Registration ──
  app.post('/api/auth/register-restaurant', async (req, res) => {
    const rl = security.consumeRateLimit(`saas_reg:${security.getClientIp(req)}`, 8, 15 * 60 * 1000);
    if (!rl.allowed) return res.status(429).json({ error: `Too many registrations. Retry in ${rl.retryAfterSec}s.` });

    try {
      const b = req.body || {};
      const restaurantName = String(b.restaurant_name || b.cafe_name || '').trim();
      const ownerName = String(b.owner_name || b.name || '').trim();
      const email = String(b.email || '').trim().toLowerCase();
      const phone = String(b.phone || '').replace(/\D/g, '').slice(-15);
      const password = String(b.password || '').trim();
      const countryCode = String(b.country_code || 'IN').trim().toUpperCase().slice(0, 4);
      const currencyCode = String(b.currency_code || (countryCode === 'IN' ? 'INR' : 'USD')).trim().toUpperCase();
      const currencySymbol = String(b.currency_symbol || (currencyCode === 'INR' ? '₹' : currencyCode === 'EUR' ? '€' : currencyCode === 'GBP' ? '£' : '$')).trim();
      const timezone = String(b.timezone || (countryCode === 'IN' ? 'Asia/Kolkata' : 'UTC')).trim();
      const taxSystem = String(b.tax_system || (countryCode === 'IN' ? 'GST' : 'VAT')).trim();
      const taxRate = b.tax_rate !== undefined ? Number(b.tax_rate) : (countryCode === 'IN' ? 5 : 0);
      const city = String(b.city || '').trim();

      if (restaurantName.length < 2) return res.status(400).json({ error: 'Restaurant name (min 2 chars) is required' });
      if (ownerName.length < 2) return res.status(400).json({ error: 'Owner name is required' });
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'Valid email address is required' });
      if (password.length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters long' });

      const existingUser = db.prepare('SELECT id FROM users WHERE LOWER(TRIM(email)) = ?').get(email);
      if (existingUser) return res.status(409).json({ error: 'An account with this email already exists.' });

      const baseSlug = restaurantName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '') || 'restaurant';
      let cafeId = baseSlug;
      if (db.prepare('SELECT id FROM cafes WHERE id = ? OR slug = ?').get(cafeId, cafeId)) {
        cafeId = `${baseSlug}-${crypto.randomBytes(2).toString('hex')}`;
      }

      const defaultPin = String(b.manager_passcode || crypto.randomInt(100000, 1000000));
      const hashedPin = security.hashSecret(defaultPin);
      const hashedPw = security.hashSecret(password);
      const onboardingState = {
        profile_completed: true,
        locale_configured: Boolean(b.currency_code || b.timezone),
        branch_ready: true,
        menu_added: false,
        team_invited: false
      };

      const tx = db.transaction(() => {
        db.prepare(`
          INSERT INTO cafes
          (id, slug, name, tagline, food_type, logo, currency, phone, email, address, city, manager_passcode, manager_passcode_hash, status,
           country_code, currency_code, timezone, locale, tax_system, tax_label, default_tax_rate, onboarding_json)
          VALUES (?, ?, ?, ?, ?, '', ?, ?, ?, ?, ?, '[HASHED]', ?, 'active', ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          cafeId, cafeId, restaurantName,
          String(b.tagline || '').trim(),
          String(b.food_type || '').trim(),
          currencySymbol, phone, email, String(b.address || ''), city, hashedPin,
          countryCode, currencyCode, timezone, String(b.locale || 'en-US'), taxSystem, taxSystem, taxRate, JSON.stringify(onboardingState)
        );

        const branchInfo = db.prepare(`
          INSERT INTO branches (cafe_id, name, code, address, city, country, phone, timezone, currency_code, currency_symbol, is_primary, status)
          VALUES (?, ?, 'MAIN', ?, ?, ?, ?, ?, ?, ?, 1, 'active')
        `).run(cafeId, `${restaurantName} — Main Branch`, String(b.address || ''), city, countryCode, phone, timezone, currencyCode, currencySymbol);

        const userInfo = db.prepare(`
          INSERT INTO users (name, email, password, role, cafe_id, branch_id, email_verified, phone, locale)
          VALUES (?, ?, ?, 'owner', ?, ?, 0, ?, ?)
        `).run(ownerName, email, hashedPw, cafeId, branchInfo.lastInsertRowid, phone, String(b.locale || 'en-US'));

        const now = Date.now();
        const trialEnd = now + 14 * 86400 * 1000;
        db.prepare(`
          INSERT INTO tenant_subscriptions (cafe_id, plan_code, status, billing_cycle, currency, trial_ends_at, current_period_start, current_period_end)
          VALUES (?, 'free_trial', 'trialing', 'monthly', ?, ?, ?, ?)
        `).run(cafeId, currencyCode, trialEnd, now, trialEnd);

        return { userId: userInfo.lastInsertRowid, branchId: branchInfo.lastInsertRowid };
      });

      const created = tx();
      const cafeRow = db.prepare('SELECT * FROM cafes WHERE id = ?').get(cafeId);
      if (typeof provisionNewCafeData === 'function') {
        try { provisionNewCafeData(cafeRow); } catch (_) { }
      }
      updateCafeSettings(cafeId, {
        currency_symbol: currencySymbol,
        tax_rate: taxRate,
        cafe_name: restaurantName
      });

      // Create Email Verification Token
      const verifyToken = security.generateOpaqueToken(24);
      const verifyHash = security.hashToken(verifyToken);
      db.prepare(`
        INSERT INTO email_verification_tokens (user_id, email, token_hash, expires_at)
        VALUES (?, ?, ?, ?)
      `).run(created.userId, email, verifyHash, Date.now() + 24 * 3600 * 1000);

      await notifySvc.sendEmail(db, {
        cafeId,
        to: email,
        subject: `Verify your ${restaurantName} SaaS account`,
        text: `Welcome ${ownerName}!\nYour Restaurant ID: ${cafeId}\nVerify email token: ${verifyToken}`
      });

      const sess = security.createSessionRecord(db, {
        user: {
          id: created.userId,
          name: ownerName,
          email,
          phone,
          role: 'owner',
          is_super_admin: false,
          cafe_id: cafeId,
          cafe_name: restaurantName,
          branch_id: created.branchId,
          email_verified: false
        },
        cafe: cafeRow,
        req
      });

      auditLog(created.userId, ownerName, 'SAAS_TENANT_REGISTERED', 'cafe', null, null, { cafe_id: cafeId, country: countryCode }, `New restaurant "${restaurantName}" (${cafeId}) onboarded`);

      res.status(201).json({
        success: true,
        token: sess.token,
        session_id: sess.sessionId,
        user: sess.user,
        cafe: security.sanitizeCafePublic(cafeRow),
        branch_id: created.branchId,
        email_verification_required: true,
        ...(process.env.NODE_ENV !== 'production' ? { dev_verification_token: verifyToken } : {})
      });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/auth/verify-email', (req, res) => {
    const token = String(req.body?.token || '').trim();
    if (!token) return res.status(400).json({ error: 'Verification token is required' });
    const h = security.hashToken(token);
    const row = db.prepare('SELECT * FROM email_verification_tokens WHERE token_hash = ?').get(h);
    if (!row || row.used_at || Date.now() > Number(row.expires_at)) {
      return res.status(400).json({ error: 'Verification token is invalid or expired' });
    }
    db.prepare('UPDATE email_verification_tokens SET used_at = ? WHERE id = ?').run(Date.now(), row.id);
    db.prepare('UPDATE users SET email_verified = 1 WHERE id = ?').run(row.user_id);
    res.json({ success: true, message: 'Email verified successfully' });
  });

  app.post('/api/auth/resend-verification', security.requireAuth, async (req, res) => {
    // Session ids from passcode logins are not users-table ids: only ever match a user of the SAME business
    const user = db.prepare('SELECT id, email, name, cafe_id FROM users WHERE id = ? AND cafe_id = ?').get(req.authUser.id, req.cafeId);
    if (!user || !user.email) return res.status(404).json({ error: 'User email not found' });
    const verifyToken = security.generateOpaqueToken(24);
    db.prepare('INSERT INTO email_verification_tokens (user_id, email, token_hash, expires_at) VALUES (?, ?, ?, ?)')
      .run(user.id, user.email, security.hashToken(verifyToken), Date.now() + 24 * 3600 * 1000);
    await notifySvc.sendEmail(db, {
      cafeId: user.cafe_id || req.cafeId,
      to: user.email,
      subject: `Verify your ${req.cafe && req.cafe.name ? req.cafe.name : 'FoodFlow'} email`,
      text: `Verification token: ${verifyToken}`
    });
    res.json({
      success: true,
      message: 'Verification email dispatched',
      ...(process.env.NODE_ENV !== 'production' ? { dev_verification_token: verifyToken } : {})
    });
  });

  // ── 3. Email Password Reset Flow ──
  app.post('/api/auth/request-password-reset', async (req, res) => {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const rl = security.consumeRateLimit(`pw_reset_req:${security.getClientIp(req)}:${email}`, 5, 15 * 60 * 1000);
    if (!rl.allowed) return res.status(429).json({ error: `Too many requests. Retry in ${rl.retryAfterSec}s.` });
    if (!email) return res.status(400).json({ error: 'Email is required' });

    const user = db.prepare('SELECT id, name, email, cafe_id FROM users WHERE LOWER(TRIM(email)) = ?').get(email);
    let devToken = null;
    if (user) {
      const token = security.generateOpaqueToken(24);
      db.prepare('INSERT INTO password_reset_tokens (user_id, email, token_hash, expires_at) VALUES (?, ?, ?, ?)')
        .run(user.id, user.email, security.hashToken(token), Date.now() + 30 * 60 * 1000);
      await notifySvc.sendEmail(db, {
        cafeId: user.cafe_id || 'townside',
        to: user.email,
        subject: 'Password Reset Instructions',
        text: `Hi ${user.name}, use this one-time reset token within 30 minutes: ${token}`
      });
      if (process.env.NODE_ENV !== 'production') devToken = token;
    }
    res.json({
      success: true,
      message: 'If that email exists, password reset instructions have been dispatched.',
      ...(devToken ? { dev_reset_token: devToken } : {})
    });
  });

  app.post('/api/auth/confirm-password-reset', (req, res) => {
    const token = String(req.body?.token || '').trim();
    const newPassword = String(req.body?.new_password || '').trim();
    if (!token || newPassword.length < 8) {
      return res.status(400).json({ error: 'Valid reset token and new password (min 8 chars) are required' });
    }
    const row = db.prepare('SELECT * FROM password_reset_tokens WHERE token_hash = ?').get(security.hashToken(token));
    if (!row || row.used_at || Date.now() > Number(row.expires_at)) {
      return res.status(400).json({ error: 'Reset token is invalid or expired' });
    }
    db.prepare('UPDATE users SET password = ? WHERE id = ?').run(security.hashSecret(newPassword), row.user_id);
    db.prepare('UPDATE password_reset_tokens SET used_at = ? WHERE id = ?').run(Date.now(), row.id);
    db.prepare('UPDATE auth_sessions SET revoked_at = ? WHERE user_id = ?').run(Date.now(), row.user_id);
    res.json({ success: true, message: 'Password updated and existing sessions signed out.' });
  });

  // ── 4. Onboarding Checklist & Worldwide Localization Settings ──
  app.get('/api/saas/onboarding', (req, res) => {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    const c = db.prepare('SELECT onboarding_json FROM cafes WHERE id = ?').get(cafeId);
    let steps = {};
    try { steps = JSON.parse(c?.onboarding_json || '{}'); } catch (_) { }
    const menuCount = db.prepare('SELECT COUNT(*) as c FROM menu_items WHERE cafe_id = ?').get(cafeId).c;
    const branchCount = db.prepare("SELECT COUNT(*) as c FROM branches WHERE cafe_id = ? AND status = 'active'").get(cafeId).c;
    const userCount = db.prepare('SELECT COUNT(*) as c FROM users WHERE cafe_id = ?').get(cafeId).c;
    const computed = {
      profile_completed: true,
      locale_configured: Boolean(steps.locale_configured),
      branch_ready: branchCount >= 1,
      menu_added: Boolean(steps.menu_added || menuCount > 0),
      team_invited: Boolean(steps.team_invited || userCount > 1)
    };
    const done = Object.values(computed).filter(Boolean).length;
    res.json({
      cafe_id: cafeId,
      steps: computed,
      completed_count: done,
      total_steps: Object.keys(computed).length,
      pct: Math.round((done / Object.keys(computed).length) * 100)
    });
  });

  app.post('/api/saas/onboarding', (req, res) => {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    const c = db.prepare('SELECT onboarding_json FROM cafes WHERE id = ?').get(cafeId);
    let cur = {};
    try { cur = JSON.parse(c?.onboarding_json || '{}'); } catch (_) { }
    const next = { ...cur, ...(req.body || {}) };
    db.prepare('UPDATE cafes SET onboarding_json = ? WHERE id = ?').run(JSON.stringify(next), cafeId);
    res.json({ success: true, steps: next });
  });

  app.get('/api/saas/locale-settings', (req, res) => {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    const c = db.prepare('SELECT country_code, currency_code, currency, timezone, locale, date_format, tax_system, tax_label, default_tax_rate, language, phone_country_code, custom_domain, city FROM cafes WHERE id = ?').get(cafeId);
    res.json({ cafe_id: cafeId, ...(c || {}) });
  });

  app.put('/api/saas/locale-settings', (req, res) => {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    const b = req.body || {};
    db.prepare(`
      UPDATE cafes SET
        country_code = COALESCE(?, country_code),
        currency_code = COALESCE(?, currency_code),
        currency = COALESCE(?, currency),
        timezone = COALESCE(?, timezone),
        locale = COALESCE(?, locale),
        date_format = COALESCE(?, date_format),
        tax_system = COALESCE(?, tax_system),
        tax_label = COALESCE(?, tax_label),
        default_tax_rate = COALESCE(?, default_tax_rate),
        language = COALESCE(?, language),
        phone_country_code = COALESCE(?, phone_country_code),
        city = COALESCE(?, city),
        custom_domain = COALESCE(?, custom_domain)
      WHERE id = ?
    `).run(
      b.country_code || null, b.currency_code || null, b.currency_symbol || b.currency || null,
      b.timezone || null, b.locale || null, b.date_format || null,
      b.tax_system || null, b.tax_label || null, b.default_tax_rate !== undefined ? Number(b.tax_rate ?? b.default_tax_rate) : null,
      b.language || null, b.phone_country_code || null, b.city || null, b.custom_domain || null, cafeId
    );
    updateCafeSettings(cafeId, {
      ...(b.currency_symbol ? { currency_symbol: b.currency_symbol, cafe_currency: b.currency_symbol } : {}),
      ...(b.default_tax_rate !== undefined ? { tax_rate: Number(b.default_tax_rate) } : {})
    });
    const updated = db.prepare('SELECT country_code, currency_code, currency, timezone, locale, date_format, tax_system, tax_label, default_tax_rate, language, phone_country_code, custom_domain, city FROM cafes WHERE id = ?').get(cafeId);
    broadcast('settings_updated', { cafe_id: cafeId, section: 'locale' }, cafeId);
    res.json({ success: true, locale_settings: updated });
  });

  // ── 5. Multi-Branch Management & Real Cross-Branch Analytics ──
  app.get('/api/branches', (req, res) => {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    let rows = db.prepare("SELECT * FROM branches WHERE cafe_id = ? AND status != 'deleted' ORDER BY is_primary DESC, id ASC").all(cafeId);
    // Phase 6: staff tied to one branch see only that branch
    if (req.branch?.locked) rows = rows.filter(r => r.id === req.branch.id);
    res.json({ success: true, branches: rows });
  });

  app.post('/api/branches', async (req, res) => {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    const quota = await checkPlanLimit(db, cafeId, 'branches');
    if (!quota.allowed) return res.status(403).json({ error: quota.reason, upgrade_required: true });

    const b = req.body || {};
    const name = String(b.name || '').trim();
    if (name.length < 2) return res.status(400).json({ error: 'Branch name is required' });
    const cafeRow = db.prepare('SELECT * FROM cafes WHERE id = ?').get(cafeId);
    const code = String(b.code || name.replace(/[^a-zA-Z0-9]/g, '').slice(0, 6).toUpperCase() || 'BR');

    try {
      const info = db.prepare(`
        INSERT INTO branches (cafe_id, name, code, address, city, country, phone, timezone, currency_code, currency_symbol, is_primary, status)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'active')
      `).run(
        cafeId, name, code, String(b.address || ''), String(b.city || ''),
        String(b.country || cafeRow?.country_code || 'IN'),
        String(b.phone || ''),
        String(b.timezone || cafeRow?.timezone || 'UTC'),
        String(b.currency_code || cafeRow?.currency_code || 'USD'),
        String(b.currency_symbol || cafeRow?.currency || '$')
      );
      const branch = db.prepare('SELECT * FROM branches WHERE id = ?').get(info.lastInsertRowid);
      auditLog(req.authUser?.id, req.authUser?.name, 'CREATE', 'branch', branch.id, null, branch, `Added branch ${name}`);
      res.status(201).json({ success: true, branch });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.put('/api/branches/:id', (req, res) => {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    const row = db.prepare('SELECT * FROM branches WHERE id = ? AND cafe_id = ?').get(req.params.id, cafeId);
    if (!row) return res.status(404).json({ error: 'Branch not found' });
    const b = req.body || {};
    db.prepare(`
      UPDATE branches SET
        name = COALESCE(?, name),
        code = COALESCE(?, code),
        address = COALESCE(?, address),
        city = COALESCE(?, city),
        phone = COALESCE(?, phone),
        timezone = COALESCE(?, timezone),
        currency_code = COALESCE(?, currency_code),
        currency_symbol = COALESCE(?, currency_symbol),
        status = COALESCE(?, status)
      WHERE id = ? AND cafe_id = ?
    `).run(b.name || null, b.code || null, b.address ?? null, b.city ?? null, b.phone ?? null, b.timezone || null, b.currency_code || null, b.currency_symbol || null, b.status || null, row.id, cafeId);
    res.json({ success: true, branch: db.prepare('SELECT * FROM branches WHERE id = ?').get(row.id) });
  });

  app.delete('/api/branches/:id', (req, res) => {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    const row = db.prepare('SELECT * FROM branches WHERE id = ? AND cafe_id = ?').get(req.params.id, cafeId);
    if (!row) return res.status(404).json({ error: 'Branch not found' });
    if (row.is_primary) return res.status(400).json({ error: 'Primary branch cannot be deleted' });
    // Phase 6: do not lose stock that only this branch holds
    try {
      const held = db.prepare('SELECT COUNT(*) AS n FROM branch_stock WHERE cafe_id = ? AND branch_id = ? AND current_stock > 0').get(cafeId, row.id).n;
      if (held > 0) return res.status(400).json({ error: `This branch still holds stock of ${held} item(s). Move it to another branch first.` });
    } catch (_) { }
    db.prepare("UPDATE branches SET status = 'deleted' WHERE id = ? AND cafe_id = ?").run(row.id, cafeId);
    res.json({ success: true });
  });

  // Override mock branch-comparison with real tenant-scoped analytics
  app.get('/api/reports/branch-comparison', (req, res) => {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    const allBranches = db.prepare("SELECT * FROM branches WHERE cafe_id = ? AND status = 'active' ORDER BY is_primary DESC, id ASC").all(cafeId);
    const primaryBranchId = allBranches[0]?.id || 1;
    const branches = req.branch?.locked ? allBranches.filter(b => b.id === req.branch.id) : allBranches;
    const stats = branches.map(br => {
      const row = db.prepare(`
        SELECT COUNT(*) as total_orders,
               COALESCE(SUM(CASE WHEN payment_status = 'paid' THEN total ELSE 0 END), 0) as paid_revenue,
               COALESCE(SUM(total), 0) as gross_sales,
               SUM(CASE WHEN payment_status = 'paid' THEN 1 ELSE 0 END) as paid_orders
        FROM orders
        WHERE cafe_id = ? AND status != 'voided' AND (branch_id = ? OR (? = ? AND branch_id IS NULL))
      `).get(cafeId, br.id, br.id, primaryBranchId);
      const staffCnt = db.prepare('SELECT COUNT(*) as c FROM staff WHERE cafe_id = ? AND (branch_id = ? OR (? = ? AND branch_id IS NULL))').get(cafeId, br.id, br.id, primaryBranchId).c;
      const avgOrder = row.total_orders > 0 ? Math.round((row.gross_sales / row.total_orders) * 100) / 100 : 0;
      return {
        branch_id: br.id,
        branch_name: br.name,
        code: br.code,
        city: br.city,
        location: br.address || br.city || 'Branch',
        currency_symbol: br.currency_symbol,
        is_primary: Boolean(br.is_primary),
        status: br.status === 'active' ? 'Active' : br.status,
        total_orders: row.total_orders,
        order_count: row.total_orders,
        paid_orders: row.paid_orders,
        gross_sales: Math.round(row.gross_sales * 100) / 100,
        net_sales: Math.round(row.gross_sales * 100) / 100,
        paid_revenue: Math.round(row.paid_revenue * 100) / 100,
        avg_order_value: avgOrder,
        staff_count: staffCnt
      };
    });
    res.json({ success: true, cafe_id: cafeId, branches: stats });
  });

  // ── 6. Team Invitations & Role-Based Memberships ──
  app.get('/api/team', (req, res) => {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    let members = db.prepare('SELECT id, name, email, phone, role, cafe_id, branch_id, email_verified, locale, last_login_at, created_at FROM users WHERE cafe_id = ? ORDER BY id ASC').all(cafeId);
    // Phase 1 (1.4): the role and branches come from the membership; people from other businesses who were
    // invited here appear too; removed people do not.
    if (mems.tablesReady()) {
      const rawPrep = db.__rawPrepare || db.prepare.bind(db);
      const own = new Map(rawPrep('SELECT * FROM memberships WHERE cafe_id = ? AND user_id IS NOT NULL').all(cafeId).map(m => [m.user_id, m]));
      members = members.filter(u => !own.has(u.id) || own.get(u.id).status !== 'removed').map(u => {
        const m = own.get(u.id);
        return m ? { ...u, role: m.role_key, membership_id: m.id, membership_status: m.status, all_branches: !!m.all_branches, branch_ids: m.all_branches ? [] : mems.branchesOf(m.id), home_business: true } : { ...u, home_business: true };
      });
      const guests = rawPrep(`SELECT u.id, u.name, u.email, u.phone, m.role_key AS role, m.id AS membership_id, m.status AS membership_status, m.all_branches, u.last_login_at, m.created_at
        FROM memberships m JOIN users u ON u.id = m.user_id
        WHERE m.cafe_id = ? AND m.status != 'removed' AND COALESCE(u.cafe_id, '') != ? ORDER BY m.id`).all(cafeId, cafeId);
      for (const g of guests) {
        members.push({ ...g, cafe_id: cafeId, all_branches: !!g.all_branches, branch_ids: g.all_branches ? [] : mems.branchesOf(g.membership_id), home_business: false });
      }
    }
    const invites = db.prepare("SELECT id, email, phone, role, branch_id, status, expires_at, created_at FROM staff_invitations WHERE cafe_id = ? AND status = 'pending' ORDER BY id DESC").all(cafeId);
    res.json({ success: true, members, pending_invites: invites });
  });

  app.post('/api/team/invite', async (req, res) => {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    const quota = await checkPlanLimit(db, cafeId, 'staff');
    if (!quota.allowed) return res.status(403).json({ error: quota.reason, upgrade_required: true });

    const email = String(req.body?.email || '').trim().toLowerCase();
    const role = String(req.body?.role || 'cashier').trim().toLowerCase();
    const branchId = req.body?.branch_id ? Number(req.body.branch_id) : null;
    // Phase 6: an invited member can only be tied to a branch of this business
    if (branchId && !db.prepare("SELECT 1 FROM branches WHERE id = ? AND cafe_id = ? AND status = 'active'").get(branchId, cafeId)) {
      return res.status(400).json({ error: 'Branch not found for this business' });
    }
    const phone = String(req.body?.phone || '').replace(/\D/g, '');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'Valid invitee email required' });
    if (!security.isAssignableRole(cafeId, role)) return res.status(400).json({ error: 'Invalid role selected' });
    if (role === 'owner' && !canGrantOwner(req)) return res.status(403).json({ error: 'Only the business owner can add another owner' });

    const inviteToken = security.generateOpaqueToken(24);
    const info = db.prepare(`
      INSERT INTO staff_invitations (cafe_id, branch_id, email, phone, role, token_hash, invited_by, expires_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(cafeId, branchId, email, phone, role, security.hashToken(inviteToken), req.authUser?.id || null, Date.now() + 7 * 86400 * 1000);

    await notifySvc.sendEmail(db, {
      cafeId,
      to: email,
      subject: `You are invited to join ${req.cafe?.name || cafeId} (${role})`,
      text: `Accept invitation token: ${inviteToken}`
    });

    res.status(201).json({
      success: true,
      invite_id: info.lastInsertRowid,
      ...(process.env.NODE_ENV !== 'production' ? { dev_invite_token: inviteToken } : {})
    });
  });

  app.post('/api/auth/accept-invite', (req, res) => {
    const token = String(req.body?.token || '').trim();
    const name = String(req.body?.name || '').trim();
    const password = String(req.body?.password || '').trim();
    if (!token || !password) return res.status(400).json({ error: 'Invite token and password required' });
    const inv = db.prepare("SELECT * FROM staff_invitations WHERE token_hash = ? AND status = 'pending'").get(security.hashToken(token));
    if (!inv || Date.now() > Number(inv.expires_at)) return res.status(400).json({ error: 'Invitation is invalid or expired' });
    const rawPrep = db.__rawPrepare || db.prepare.bind(db);
    const existing = rawPrep('SELECT id, name, email, password, role, cafe_id FROM users WHERE LOWER(TRIM(email)) = ?').get(inv.email);
    if (existing) {
      // Phase 1 (1.4): someone who already has a FoodFlow account joins this business with their own password.
      if (!mems.tablesReady()) return res.status(409).json({ error: 'Account with this email already exists' });
      const rl = security.consumeRateLimit(`accept_invite:${security.getClientIp(req)}:${inv.email}`, 8, 10 * 60 * 1000);
      if (!rl.allowed) return res.status(429).json({ error: `Too many attempts. Retry in ${rl.retryAfterSec}s.` });
      if (String(existing.role || '').toLowerCase() === 'superadmin' || !existing.password || !security.verifySecret(password, existing.password).valid) {
        return res.status(401).json({ error: 'An account with this email already exists. Enter that account\'s password to join.', existing_account: true });
      }
      const m = mems.upsertUser(inv.cafe_id, existing.id, inv.role, { branchId: inv.branch_id || null, invitedBy: inv.invited_by || null });
      db.prepare("UPDATE staff_invitations SET status = 'accepted', accepted_at = ? WHERE id = ?").run(Date.now(), inv.id);
      const joinCafe = db.prepare('SELECT * FROM cafes WHERE id = ?').get(inv.cafe_id);
      const joinSess = security.createSessionRecord(db, {
        user: { id: existing.id, name: existing.name, email: existing.email, role: m.role_key, cafe_id: inv.cafe_id, cafe_name: joinCafe?.name, kind: 'user', membership_id: m.id },
        cafe: joinCafe,
        req
      });
      if (typeof auditLog === 'function') auditLog(existing.id, existing.name, 'MEMBERSHIP_JOINED', 'membership', m.id, null, JSON.stringify({ role: m.role_key }), `${existing.email} joined as ${m.role_key}`, existing.email);
      return res.json({ success: true, joined_existing_account: true, token: joinSess.token, user: joinSess.user, cafe: joinSess.cafe });
    }
    if (name.length < 2 || password.length < 8) {
      return res.status(400).json({ error: 'Invite token, full name, and password (min 8 chars) required' });
    }

    const uInfo = db.prepare(`
      INSERT INTO users (name, email, password, role, cafe_id, branch_id, email_verified, phone)
      VALUES (?, ?, ?, ?, ?, ?, 1, ?)
    `).run(name, inv.email, security.hashSecret(password), inv.role, inv.cafe_id, inv.branch_id || null, inv.phone || '');

    db.prepare("UPDATE staff_invitations SET status = 'accepted', accepted_at = ? WHERE id = ?").run(Date.now(), inv.id);
    const newMem = mems.upsertUser(inv.cafe_id, uInfo.lastInsertRowid, inv.role, { branchId: inv.branch_id || null, invitedBy: inv.invited_by || null });
    const cafeRow = db.prepare('SELECT * FROM cafes WHERE id = ?').get(inv.cafe_id);
    const sess = security.createSessionRecord(db, {
      user: { id: uInfo.lastInsertRowid, name, email: inv.email, role: inv.role, cafe_id: inv.cafe_id, cafe_name: cafeRow?.name, kind: 'user', ...(newMem ? { membership_id: newMem.id } : {}) },
      cafe: cafeRow,
      req
    });
    res.json({ success: true, token: sess.token, user: sess.user, cafe: sess.cafe });
  });

  function canGrantOwner(req) {
    return !!(req.authUser && (req.authUser.is_super_admin || String(req.authUser.role).toLowerCase() === 'owner'));
  }

  /** A sign-in account that belongs to this business: home users row, or a membership from another business. */
  function findTeamMember(cafeId, userId) {
    const rawPrep = db.__rawPrepare || db.prepare.bind(db);
    const u = rawPrep('SELECT id, name, email, cafe_id, role, branch_id FROM users WHERE id = ?').get(Number(userId));
    if (!u) return null;
    const m = mems.forUser(cafeId, u.id);
    const home = u.cafe_id === cafeId;
    if (!home && (!m || m.status === 'removed')) return null;
    if (home && m && m.status === 'removed') return null;
    return { user: u, membership: m, home, role: String(m ? m.role_key : u.role).toLowerCase() };
  }

  app.put('/api/team/:userId/role', (req, res) => {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    const role = String(req.body?.role || '').toLowerCase();
    if (!security.isAssignableRole(cafeId, role)) return res.status(400).json({ error: 'Invalid role' });
    const tm = findTeamMember(cafeId, req.params.userId);
    if (!tm) return res.status(404).json({ error: 'Team member not found' });
    // Phase 1 (1.3): only an owner (or Super Admin) can make or unmake an owner
    if ((role === 'owner' || tm.role === 'owner') && !canGrantOwner(req)) {
      return res.status(403).json({ error: 'Only the business owner can change an owner' });
    }
    // Phase 6: branch_id omitted = keep; '' / 'all' / null = all branches; a number must be a branch of this business
    const branchGiven = !!(req.body && Object.prototype.hasOwnProperty.call(req.body, 'branch_id'));
    let newBranch = null;
    if (branchGiven) {
      const raw = req.body.branch_id;
      if (raw !== null && raw !== '' && String(raw).toLowerCase() !== 'all') {
        const br = db.prepare("SELECT id FROM branches WHERE id = ? AND cafe_id = ? AND status = 'active'").get(Number(raw), cafeId);
        if (!br) return res.status(400).json({ error: 'Branch not found for this business' });
        newBranch = br.id;
      }
    }
    const userId = tm.user.id;
    if (tm.home) {
      // users.role / users.branch_id stay in step for older code
      if (branchGiven) db.prepare('UPDATE users SET role = ?, branch_id = ? WHERE id = ? AND cafe_id = ?').run(role, newBranch, userId, cafeId);
      else db.prepare('UPDATE users SET role = ? WHERE id = ? AND cafe_id = ?').run(role, userId, cafeId);
    }
    // Phase 1 (1.4): the membership is what sign-in reads
    if (mems.tablesReady()) {
      mems.upsertUser(cafeId, userId, role, branchGiven ? { branchId: newBranch } : { keepBranches: true });
    }
    // The role is fixed into a session at sign-in, so a changed role signs that person out of this business.
    let signedOut = 0;
    if (tm.role !== role) {
      signedOut = mems.tablesReady()
        ? mems.revokeUserSessions(cafeId, userId)
        : db.prepare('UPDATE auth_sessions SET revoked_at = ? WHERE user_id = ? AND cafe_id = ? AND revoked_at IS NULL').run(Date.now(), userId, cafeId).changes;
    }
    res.json({ success: true, sessions_signed_out: signedOut });
  });

  app.delete('/api/team/:userId', (req, res) => {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    if (Number(req.params.userId) === Number(req.authUser?.id) && req.authUser?.kind === 'user') {
      return res.status(400).json({ error: 'Cannot remove your own active user account' });
    }
    if (!mems.tablesReady()) {
      if (Number(req.params.userId) === Number(req.authUser?.id)) return res.status(400).json({ error: 'Cannot remove your own active user account' });
      const del = db.prepare('DELETE FROM users WHERE id = ? AND cafe_id = ?').run(req.params.userId, cafeId);
      if (del.changes === 0) return res.status(404).json({ error: 'Team member not found' });
      db.prepare('UPDATE auth_sessions SET revoked_at = ? WHERE user_id = ? AND cafe_id = ?').run(Date.now(), req.params.userId, cafeId);
      return res.json({ success: true });
    }
    const tm = findTeamMember(cafeId, req.params.userId);
    if (!tm) return res.status(404).json({ error: 'Team member not found' });
    if (tm.role === 'owner' && !canGrantOwner(req)) return res.status(403).json({ error: 'Only the business owner can remove an owner' });
    const elsewhere = mems.listForUser(tm.user.id).filter(x => x.cafe_id !== cafeId).length;
    let accountDeleted = false;
    if (tm.home && !elsewhere) {
      // The account belongs only to this business: delete it as before (its membership goes with it)
      db.prepare('DELETE FROM users WHERE id = ? AND cafe_id = ?').run(tm.user.id, cafeId);
      accountDeleted = true;
    } else {
      // The person also works for another business: only their access here ends
      if (tm.membership) mems.setStatus(tm.membership.id, 'removed');
      else mems.upsertUser(cafeId, tm.user.id, tm.role, { status: 'removed' });
    }
    mems.revokeUserSessions(cafeId, tm.user.id);
    res.json({ success: true, account_deleted: accountDeleted });
  });

  // ── 7. Offline POS Idempotent Sync Protocol ──
  app.post('/api/pos/offline-sync', async (req, res) => {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    const txList = Array.isArray(req.body?.transactions) ? req.body.transactions : [];
    if (!txList.length) return res.status(400).json({ error: 'transactions array required' });
    if (txList.length > 100) return res.status(400).json({ error: 'Max 100 offline transactions per batch' });

    const synced = [];
    const duplicates = [];
    const errors = [];

    for (const tx of txList) {
      const clientUuid = String(tx.client_order_uuid || tx.idem_key || '').trim();
      if (!clientUuid) {
        errors.push({ error: 'Missing client_order_uuid', tx });
        continue;
      }

      // Check idempotency across orders & idempotency_keys so bills are NEVER duplicated or lost
      const existingOrder = db.prepare('SELECT id, order_number, total, created_at FROM orders WHERE cafe_id = ? AND client_order_uuid = ?').get(cafeId, clientUuid);
      if (existingOrder) {
        duplicates.push({ client_order_uuid: clientUuid, server_order_id: existingOrder.id, order_number: existingOrder.order_number });
        continue;
      }

      try {
        const computed = prepareOrderItemsAndTotals(tx, cafeId, true);
        const orderNumber = generateOrderNumber(cafeId);
        // Phase 6: the branch must belong to this business (was trusted from the device before)
        let branchId;
        try {
          branchId = branchSvc
            ? await branchSvc.resolveWriteBranch(req, { requested: tx.branch_id, tableId: tx.table_id })
            : null;
        } catch (brErr) {
          errors.push({ client_order_uuid: clientUuid, error: brErr.message });
          continue;
        }
        const requestedStaffId = tx.staff_id ? Number(tx.staff_id) : null;
        const validStaffRow = requestedStaffId
          ? db.prepare('SELECT id FROM staff WHERE id = ? AND cafe_id = ?').get(requestedStaffId, cafeId)
          : null;
        const validStaffId = validStaffRow ? validStaffRow.id : null;
        // Phase 3a: a customer must belong to this business; the bill time must be a real, recent time
        const validCustomer = tx.customer_id ? db.prepare('SELECT id FROM customers WHERE id = ? AND cafe_id = ?').get(tx.customer_id, cafeId) : null;
        const madeAt = Date.parse(tx.created_at || '');
        const createdAt = Number.isFinite(madeAt) && madeAt <= Date.now() + 5 * 60000 && madeAt >= Date.now() - 45 * 86400000
          ? new Date(madeAt).toISOString().replace('T', ' ').slice(0, 19) : null;

        // Phase 7b-2c: the synced bill, its items, stock and payment commit together (repo.tx)
        const saved = await q.tx(async (t) => {
          const info = await t.run(`
            INSERT INTO orders
            (cafe_id, branch_id, client_order_uuid, order_number, type, table_id, customer_name, customer_phone, customer_id,
             subtotal, tax, discount, total, payment_status, payment_method, payment_details, amount_paid, amount_due,
             estimated_prep_time, staff_id, notes, status, kitchen_status, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', 'pending', COALESCE(?, CURRENT_TIMESTAMP), CURRENT_TIMESTAMP)
          `, [
            cafeId, branchId, clientUuid, orderNumber, tx.type || 'dine_in', tx.table_id || null,
            tx.customer_name || 'Walk-in Guest', tx.customer_phone || null, validCustomer ? validCustomer.id : null,
            computed.calculatedSubtotal, computed.finalTax, computed.finalDiscount, computed.finalTotal,
            computed.paymentStatus, tx.payment_method || 'cash', tx.payment_details || 'OFFLINE-SYNCED',
            computed.amountPaid, computed.amountDue, tx.estimated_prep_time || 15,
            validStaffId, tx.notes || null, createdAt
          ]);
          const orderId = info.lastInsertRowid;
          // Phase 2e (BUG-23): an offline bill keeps its till round-off as its own line too
          try { await t.run('UPDATE orders SET round_off = ? WHERE id = ? AND cafe_id = ?', [Number(computed.roundOff) || 0, orderId, cafeId]); } catch (_) { }
          await insertOrderItemsAndDeductStock(orderId, orderNumber, computed.orderItems, 'pending', cafeId, branchId, t);
          if (computed.amountPaid > 0) {
            await t.run('INSERT INTO payments (cafe_id, order_id, amount, method, reference, recorded_by, created_at) VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)',
              [cafeId, orderId, computed.amountPaid, tx.payment_method || 'cash', `OFFLINE:${clientUuid}`, validStaffId]);
          }
          auditLog(req.authUser?.id, req.authUser?.name, 'OFFLINE_SYNC_ORDER', 'order', orderId, null, { client_order_uuid: clientUuid, offline_ref: tx.offline_ref ? String(tx.offline_ref).slice(0, 40) : null }, `Synced offline bill ${orderNumber}${tx.offline_ref ? ` (made offline as ${String(tx.offline_ref).slice(0, 40)})` : ''}`);
          return { orderId, orderNumber };
        });
        synced.push({ client_order_uuid: clientUuid, server_order_id: saved.orderId, order_number: saved.orderNumber, total: computed.finalTotal });
      } catch (e) {
        errors.push({ client_order_uuid: clientUuid, error: e.message });
      }
    }

    if (synced.length > 0) {
      broadcast('offline_sync_completed', { cafe_id: cafeId, synced_count: synced.length }, cafeId);
    }

    res.json({ success: true, synced, duplicates, errors });
  });

  // ── 8. Inventory Batch Tracking & Expiry Alerts ──
  app.get('/api/inventory/expiry-alerts', (req, res) => {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    const days = Math.max(1, Math.min(90, Number(req.query.days) || 7));
    const cutoff = new Date(Date.now() + days * 86400 * 1000).toISOString().slice(0, 10);
    const today = new Date().toISOString().slice(0, 10);

    const batches = db.prepare(`
      SELECT b.*, i.name as item_name, i.unit
      FROM inventory_batches b
      JOIN inventory_items i ON i.id = b.inventory_item_id
      WHERE b.cafe_id = ? AND b.status = 'active' AND b.quantity > 0 AND b.expiry_date IS NOT NULL AND b.expiry_date <= ?
      ORDER BY b.expiry_date ASC
    `).all(cafeId, cutoff);

    const expired = batches.filter(b => b.expiry_date < today);
    const expiring_soon = batches.filter(b => b.expiry_date >= today);
    res.json({ success: true, cutoff_date: cutoff, expired, expiring_soon, total_alerts: batches.length });
  });

  app.post('/api/inventory/:id/batches', async (req, res) => {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    const item = db.prepare('SELECT * FROM inventory_items WHERE id = ? AND cafe_id = ?').get(req.params.id, cafeId);
    if (!item) return res.status(404).json({ error: 'Inventory item not found' });

    const quantity = Number(req.body?.quantity || 0);
    const batchNumber = String(req.body?.batch_number || `BATCH-${Date.now().toString().slice(-6)}`).trim();
    const expiryDate = req.body?.expiry_date ? String(req.body.expiry_date).trim() : null;
    if (quantity <= 0) return res.status(400).json({ error: 'Quantity must be > 0' });
    const batchBranch = branchSvc ? branchSvc.scopeFor(req).writeId : (item.branch_id || null);

    const info = db.prepare(`
      INSERT INTO inventory_batches (cafe_id, branch_id, inventory_item_id, batch_number, quantity, unit_cost, expiry_date, notes)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(cafeId, batchBranch, item.id, batchNumber, quantity, Number(req.body?.unit_cost || item.cost_per_unit || 0), expiryDate, req.body?.notes || null);

    db.prepare('UPDATE inventory_items SET next_expiry_date = CASE WHEN ? IS NOT NULL AND (next_expiry_date IS NULL OR ? < next_expiry_date) THEN ? ELSE next_expiry_date END WHERE id = ? AND cafe_id = ?')
      .run(expiryDate, expiryDate, expiryDate, item.id, cafeId);
    // Phase 6: a new batch adds stock to the branch it arrived at
    if (branchSvc) await branchSvc.addStock(cafeId, batchBranch, item.id, quantity);
    else db.prepare('UPDATE inventory_items SET current_stock = current_stock + ? WHERE id = ? AND cafe_id = ?').run(quantity, item.id, cafeId);

    res.status(201).json({ success: true, batch: db.prepare('SELECT * FROM inventory_batches WHERE id = ?').get(info.lastInsertRowid) });
  });

  // ── 9. Real Historical AI Forecasting, Menu Engineering & Daily Reports ──
  app.get('/api/ai/sales-forecast', (req, res) => {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    const rows = db.prepare(`
      SELECT DATE(created_at) as day, COUNT(*) as orders, COALESCE(SUM(total), 0) as revenue
      FROM orders
      WHERE cafe_id = ? AND status != 'voided' AND created_at >= datetime('now', '-30 days')
      GROUP BY DATE(created_at)
      ORDER BY day ASC
    `).all(cafeId);

    const totalRev = rows.reduce((s, r) => s + Number(r.revenue || 0), 0);
    const totalOrd = rows.reduce((s, r) => s + Number(r.orders || 0), 0);
    const daysObserved = Math.max(1, rows.length);
    const avgDailyRev = Math.round((totalRev / daysObserved) * 100) / 100;
    const avgDailyOrd = Math.round((totalOrd / daysObserved) * 10) / 10;

    // 7-day weighted projection from actual recent history
    const recent7 = rows.slice(-7);
    const recentAvg = recent7.length ? (recent7.reduce((s, r) => s + Number(r.revenue || 0), 0) / recent7.length) : avgDailyRev;
    const forecastDays = [];
    for (let i = 1; i <= 7; i++) {
      const d = new Date(Date.now() + i * 86400 * 1000);
      const dow = d.getUTCDay();
      const weekendBoost = (dow === 0 || dow === 5 || dow === 6) ? 1.12 : 0.96;
      forecastDays.push({
        date: d.toISOString().slice(0, 10),
        projected_revenue: Math.round(recentAvg * weekendBoost * 100) / 100,
        projected_orders: Math.max(0, Math.round(avgDailyOrd * weekendBoost))
      });
    }

    res.json({
      success: true,
      cafe_id: cafeId,
      data_source: 'historical_sqlite_orders',
      days_observed: rows.length,
      avg_daily_revenue: avgDailyRev,
      avg_daily_orders: avgDailyOrd,
      history: rows,
      forecast_7_days: forecastDays
    });
  });

  app.get('/api/ai/menu-recommendations', (req, res) => {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    const items = db.prepare(`
      SELECT m.id, m.name, m.price, m.cost, COALESCE(SUM(oi.qty), 0) as units_sold, COALESCE(SUM(oi.line_total), 0) as total_revenue
      FROM menu_items m
      LEFT JOIN order_items oi ON oi.menu_item_id = m.id AND oi.cafe_id = m.cafe_id
      WHERE m.cafe_id = ? AND m.available = 1
      GROUP BY m.id
      ORDER BY units_sold DESC, (m.price - m.cost) DESC
      LIMIT 40
    `).all(cafeId);

    const enriched = items.map(it => {
      const margin = Number(it.price || 0) - Number(it.cost || 0);
      const marginPct = it.price > 0 ? Math.round((margin / it.price) * 100) : 0;
      let category = 'Standard';
      if (it.units_sold > 0 && marginPct >= 55) category = 'Star (Promote & Feature)';
      else if (it.units_sold === 0 && marginPct >= 60) category = 'Puzzle (High Margin — Bundle into Combos)';
      else if (it.units_sold > 0 && marginPct < 40) category = 'Plowhorse (Review Cost or Portion)';
      return { ...it, unit_margin: Math.round(margin * 100) / 100, margin_pct: marginPct, quadrant: category };
    });

    res.json({ success: true, cafe_id: cafeId, recommendations: enriched.slice(0, 15) });
  });

  function buildDailySummary(cafeId, dateStr) {
    const ord = db.prepare(`
      SELECT COUNT(*) as orders,
             COALESCE(SUM(total), 0) as gross_sales,
             COALESCE(SUM(CASE WHEN payment_status='paid' THEN total ELSE 0 END), 0) as collected_revenue
      FROM orders
      WHERE cafe_id = ? AND status != 'voided' AND DATE(created_at) = ?
    `).get(cafeId, dateStr);
    const exp = db.prepare('SELECT COALESCE(SUM(amount), 0) as total_expenses FROM expenses WHERE cafe_id = ? AND DATE(date) = ?').get(cafeId, dateStr);
    const lowStock = db.prepare('SELECT COUNT(*) as c FROM inventory_items WHERE cafe_id = ? AND current_stock <= min_stock AND active = 1').get(cafeId).c;
    return {
      cafe_id: cafeId,
      report_date: dateStr,
      total_orders: ord.orders,
      gross_sales: Math.round(ord.gross_sales * 100) / 100,
      collected_revenue: Math.round(ord.collected_revenue * 100) / 100,
      total_expenses: Math.round((exp.total_expenses || 0) * 100) / 100,
      net_cashflow: Math.round((ord.collected_revenue - (exp.total_expenses || 0)) * 100) / 100,
      low_stock_count: lowStock
    };
  }

  app.get('/api/reports/daily-summary', (req, res) => {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    const dateStr = String(req.query.date || new Date().toISOString().slice(0, 10)).slice(0, 10);
    res.json({ success: true, summary: buildDailySummary(cafeId, dateStr) });
  });

  app.post('/api/reports/daily-summary/send', async (req, res) => {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    const dateStr = String(req.body?.date || new Date().toISOString().slice(0, 10)).slice(0, 10);
    const cafe = db.prepare('SELECT name, email, phone, currency FROM cafes WHERE id = ?').get(cafeId);
    const summary = buildDailySummary(cafeId, dateStr);
    const sym = cafe?.currency || '$';
    const text = `📊 ${cafe?.name || cafeId} Daily Summary (${dateStr})\nOrders: ${summary.total_orders}\nGross Sales: ${sym}${summary.gross_sales}\nCollected: ${sym}${summary.collected_revenue}\nExpenses: ${sym}${summary.total_expenses}\nNet: ${sym}${summary.net_cashflow}\nLow Stock Items: ${summary.low_stock_count}`;

    const dispatched = [];
    if (cafe?.email) {
      await notifySvc.sendEmail(db, { cafeId, to: cafe.email, subject: `${cafe.name} Daily Business Report — ${dateStr}`, text });
      dispatched.push('email');
    }
    if (cafe?.phone) {
      await notifySvc.sendWhatsApp(db, waGateway, { cafeId, toPhone: cafe.phone, text });
      dispatched.push('whatsapp');
    }
    db.prepare(`
      INSERT INTO daily_business_reports (cafe_id, report_date, summary_json, dispatched_channels)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(cafe_id, report_date) DO UPDATE SET summary_json = excluded.summary_json, dispatched_channels = excluded.dispatched_channels
    `).run(cafeId, dateStr, JSON.stringify(summary), dispatched.join(','));

    res.json({ success: true, summary, dispatched_channels: dispatched });
  });

  // ── 10. Commercial SaaS Subscriptions & Billing (Phase 5, see backend/billing.js) ──
  billing.ensureBillingSchema(db);
  if (!env.billingJobDisabled) billing.startBillingJob(db);

  const planView = (p) => ({ ...p, features: JSON.parse(p.features_json || '{}') });
  const billingCurrency = (req, provider) => {
    if (provider === 'razorpay') return 'INR';
    const asked = String(req.body?.currency || '').toUpperCase();
    if (asked === 'INR' || asked === 'USD') return asked;
    // Plans are priced in INR and USD only; anything else is charged in USD.
    return (req.cafe?.currency_code || 'INR') === 'INR' ? 'INR' : 'USD';
  };

  app.get('/api/saas/plans', (req, res) => {
    const rows = db.prepare('SELECT * FROM saas_plans WHERE is_active = 1 ORDER BY sort_order ASC').all();
    res.json({
      success: true,
      providers: payGateway.getConfiguredProviders(),
      plans: rows.map(planView)
    });
  });

  app.get('/api/billing/subscription', async (req, res) => {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    const sub = getEffectiveSubscription(db, cafeId);
    const branchesUsed = db.prepare("SELECT COUNT(*) as c FROM branches WHERE cafe_id = ? AND status = 'active'").get(cafeId).c;
    const usersUsed = db.prepare('SELECT COUNT(*) as c FROM users WHERE cafe_id = ?').get(cafeId).c;
    const menuUsed = db.prepare('SELECT COUNT(*) as c FROM menu_items WHERE cafe_id = ?').get(cafeId).c;
    res.json({
      success: true,
      subscription: sub,
      state: await billing.billingState(db, cafeId),
      usage: { branches: branchesUsed, staff_users: usersUsed, menu_items: menuUsed },
      providers: payGateway.getConfiguredProviders()
    });
  });

  // Small status for the banner every signed-in page shows (any role: cashiers must know why orders stop)
  app.get('/api/billing/status', async (req, res) => {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    const st = await billing.billingState(db, cafeId);
    res.json({ success: true, phase: st.phase, days_left: st.days_left, ends_at: st.ends_at, grace_ends_at: st.grace_ends_at, can_take_orders: st.can_take_orders, banner: st.banner });
  });

  app.get('/api/billing/invoices', (req, res) => {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    const rows = db.prepare('SELECT * FROM billing_invoices WHERE cafe_id = ? ORDER BY id DESC LIMIT 50').all(cafeId);
    res.json({ success: true, invoices: rows });
  });

  app.get('/api/billing/invoices/:number', (req, res) => {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    const inv = db.prepare('SELECT * FROM billing_invoices WHERE cafe_id = ? AND invoice_number = ?').get(cafeId, String(req.params.number));
    if (!inv) return res.status(404).json({ success: false, error: 'Invoice not found' });
    const plan = db.prepare('SELECT name FROM saas_plans WHERE code = ?').get(inv.plan_code);
    const cafe = db.prepare('SELECT name, address, city, phone, email FROM cafes WHERE id = ?').get(cafeId) || {};
    res.json({ success: true, invoice: { ...inv, plan_name: plan ? plan.name : inv.plan_code }, business: cafe });
  });

  app.post('/api/billing/checkout', async (req, res) => {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    if (cafeId === billing.PRIMARY_CAFE) {
      return res.status(400).json({ error: 'This business is on a complimentary plan. No payment is needed.' });
    }
    const planCode = String(req.body?.plan_code || '').trim();
    const billingCycle = req.body?.billing_cycle === 'annual' ? 'annual' : 'monthly';
    const provider = ['razorpay', 'stripe'].includes(req.body?.provider) ? req.body.provider : 'auto';

    const plan = db.prepare('SELECT * FROM saas_plans WHERE code = ? AND is_active = 1').get(planCode);
    if (!plan) return res.status(404).json({ error: 'Subscription plan not found' });
    if (billing.planAmount(plan, billingCycle, 'INR') <= 0) return res.status(400).json({ error: 'The free trial cannot be bought. Choose a paid plan.' });
    let currency = billingCurrency(req, provider);
    if (provider === 'auto' && currency !== 'INR' && !payGateway.getConfiguredProviders().stripe.enabled && payGateway.getConfiguredProviders().razorpay.enabled) currency = 'INR';

    try {
      const intent = await payGateway.createCheckoutIntent({ cafeId, plan, billingCycle, provider, currency });
      const amount = billing.planAmount(plan, billingCycle, intent.currency || currency);
      if (intent.mode === 'live') {
        // Remember what this gateway order is for: the payment is matched back to it, never trusted from the browser.
        db.prepare(`INSERT INTO billing_checkouts (reference, cafe_id, plan_code, billing_cycle, amount, currency, provider, status, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, 'created', ?)`).run(intent.reference, cafeId, plan.code, billingCycle, amount, intent.currency || currency, intent.provider, Date.now());
        const cafe = db.prepare('SELECT name, email, phone FROM cafes WHERE id = ?').get(cafeId) || {};
        return res.json({ success: true, activated: false, intent: { ...intent, plan_name: plan.name, business_name: cafe.name || '', prefill: { email: cafe.email || '', contact: cafe.phone || '' } } });
      }
      // No gateway keys: local/staging test activation only, never in production.
      if (intent.mode === 'test_pending_keys' && req.body?.confirm_test_activation && process.env.NODE_ENV !== 'production') {
        const r = await billing.activatePayment(db, { cafeId, planCode: plan.code, cycle: billingCycle, amount, currency, provider: 'test', providerRef: intent.reference });
        return res.json({ success: true, activated: true, invoice_number: r.invoice.invoice_number, subscription: getEffectiveSubscription(db, cafeId), intent });
      }
      res.json({ success: true, activated: false, intent });
    } catch (err) {
      res.status(502).json({ error: err.message });
    }
  });

  // Razorpay Checkout success callback (browser). The plan is activated only after the signature checks out
  // and the order is one this business created.
  app.post('/api/billing/razorpay/verify', async (req, res) => {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    const orderId = String(req.body?.razorpay_order_id || '');
    const paymentId = String(req.body?.razorpay_payment_id || '');
    const signature = String(req.body?.razorpay_signature || '');
    if (!env.razorpayKeySecret) return res.status(503).json({ success: false, error: 'Razorpay is not configured.' });
    const co = db.prepare("SELECT * FROM billing_checkouts WHERE reference = ? AND cafe_id = ? AND provider = 'razorpay'").get(orderId, cafeId);
    if (!co) return res.status(404).json({ success: false, error: 'Checkout not found for this business.' });
    if (!billing.verifyRazorpayPaymentSignature(env.razorpayKeySecret, orderId, paymentId, signature)) {
      return res.status(400).json({ success: false, error: 'Payment signature did not match. The plan was not changed.' });
    }
    const r = await billing.activatePayment(db, { cafeId, planCode: co.plan_code, cycle: co.billing_cycle, amount: co.amount, currency: co.currency, provider: 'razorpay', providerRef: paymentId });
    db.prepare("UPDATE billing_checkouts SET status = 'paid', payment_ref = ?, paid_at = ? WHERE reference = ? AND cafe_id = ?").run(paymentId, Date.now(), orderId, cafeId);
    res.json({ success: true, activated: true, duplicate: r.duplicate, invoice_number: r.invoice.invoice_number, subscription: getEffectiveSubscription(db, cafeId) });
  });

  // Gateway webhooks (public, signature-checked over the raw body). Activates the plan if the browser callback never arrived.
  app.post('/api/billing/webhook', async (req, res) => {
    const provider = String(req.query.provider || (req.get('stripe-signature') ? 'stripe' : 'razorpay')).toLowerCase();
    const ok = payGateway.verifyWebhookSignature(provider, req.rawBody, req.headers);
    if (!ok) return res.status(401).json({ error: 'Invalid billing webhook signature' });
    const ev = req.body || {};
    let reference = null; let paymentRef = null; let paidMinor = null; let paid = false;
    if (provider === 'razorpay' && (ev.event === 'payment.captured' || ev.event === 'order.paid')) {
      const pay = ev.payload?.payment?.entity || {};
      reference = pay.order_id || ev.payload?.order?.entity?.id || null;
      paymentRef = pay.id || null;
      paidMinor = Number(pay.amount);
      paid = !!(reference && paymentRef);
    } else if (provider === 'stripe' && ev.type === 'checkout.session.completed') {
      const s = ev.data?.object || {};
      reference = s.id || null;
      paymentRef = s.subscription || s.payment_intent || s.id || null;
      paidMinor = Number(s.amount_total);
      paid = !!reference && (s.payment_status === 'paid' || s.payment_status === 'no_payment_required');
    }
    if (!paid) return res.json({ received: true, provider, handled: false });
    const co = db.prepare('SELECT * FROM billing_checkouts WHERE reference = ? AND cafe_id IS NOT NULL AND provider = ?').get(reference, provider);
    if (!co) return res.json({ received: true, provider, handled: false, reason: 'unknown checkout' });
    if (Number.isFinite(paidMinor) && paidMinor > 0 && Math.round(co.amount * 100) !== paidMinor) {
      await billing.recordEvent(db, co.cafe_id, 'payment_amount_mismatch', Date.now(), { reference, paymentRef, paidMinor, expected: co.amount });
      return res.json({ received: true, provider, handled: false, reason: 'amount mismatch' });
    }
    const r = await billing.activatePayment(db, { cafeId: co.cafe_id, planCode: co.plan_code, cycle: co.billing_cycle, amount: co.amount, currency: co.currency, provider, providerRef: paymentRef });
    db.prepare("UPDATE billing_checkouts SET status = 'paid', payment_ref = ?, paid_at = ? WHERE reference = ? AND cafe_id = ?").run(paymentRef, Date.now(), reference, co.cafe_id);
    res.json({ received: true, provider, handled: true, duplicate: r.duplicate });
  });

  // Super Admin Subscription Controls
  app.get('/api/master/subscriptions', security.requireSuperAdmin, (req, res) => {
    const rows = db.prepare(`
      SELECT c.id as cafe_id, c.name as cafe_name, c.status as cafe_status, c.country_code, c.currency_code,
             s.plan_code, s.status as subscription_status, s.billing_cycle, s.trial_ends_at, s.current_period_end
      FROM cafes c
      LEFT JOIN tenant_subscriptions s ON s.cafe_id = c.id
      ORDER BY c.created_at DESC
    `).all();
    res.json({ success: true, subscriptions: rows });
  });

  // Super Admin: set a business's plan by hand (complimentary grant or manual period). Audited in platform_audit.
  app.put('/api/master/cafes/:id/subscription', security.requireSuperAdmin, async (req, res) => {
    const cafeId = String(req.params.id);
    const cafe = db.prepare('SELECT id FROM cafes WHERE id = ?').get(cafeId);
    if (!cafe) return res.status(404).json({ error: 'Cafe not found' });
    if (cafeId === billing.PRIMARY_CAFE) return res.status(400).json({ error: 'The primary business keeps its complimentary plan.' });
    const planCode = String(req.body?.plan_code || '').trim();
    const plan = db.prepare('SELECT * FROM saas_plans WHERE code = ?').get(planCode);
    if (!plan) return res.status(400).json({ error: 'Unknown plan.' });
    const status = String(req.body?.status || 'active');
    if (!billing.SUB_STATUSES.has(status)) return res.status(400).json({ error: 'Status must be trialing, active, past_due or cancelled.' });
    const days = Math.floor(Number(req.body?.days) || 30);
    if (days < 1 || days > 3660) return res.status(400).json({ error: 'Days must be between 1 and 3660.' });
    const reason = String(req.body?.reason || '').trim().slice(0, 300);
    if (!reason) return res.status(400).json({ error: 'A reason is required.' });
    const billingCycle = req.body?.billing_cycle === 'annual' ? 'annual' : 'monthly';
    const before = db.prepare('SELECT plan_code, status, current_period_end, trial_ends_at FROM tenant_subscriptions WHERE cafe_id = ?').get(cafeId) || null;
    const now = Date.now();
    const end = now + days * 86400 * 1000;
    db.prepare(`
      INSERT INTO tenant_subscriptions (cafe_id, plan_code, status, billing_cycle, trial_ends_at, current_period_start, current_period_end, gateway_provider, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'superadmin', CURRENT_TIMESTAMP)
      ON CONFLICT(cafe_id) DO UPDATE SET
        plan_code = excluded.plan_code, status = excluded.status, billing_cycle = excluded.billing_cycle,
        trial_ends_at = excluded.trial_ends_at,
        current_period_start = excluded.current_period_start, current_period_end = excluded.current_period_end,
        gateway_provider = 'superadmin', updated_at = CURRENT_TIMESTAMP
    `).run(cafeId, planCode, status, billingCycle, status === 'trialing' ? end : null, now, end);
    platformConsole.platformAudit(db, req, 'SUBSCRIPTION_SET', cafeId, { before, plan_code: planCode, status, days, billing_cycle: billingCycle, reason });
    res.json({ success: true, subscription: getEffectiveSubscription(db, cafeId), state: await billing.billingState(db, cafeId) });
  });

  // Super Admin: one business's invoices, and the billing job on demand
  app.get('/api/platform/cafes/:id/invoices', security.requireSuperAdmin, async (req, res) => {
    const rows = db.prepare('SELECT * FROM billing_invoices WHERE cafe_id = ? ORDER BY id DESC LIMIT 100').all(String(req.params.id));
    const events = db.prepare('SELECT kind, period_end, detail, created_at FROM billing_events WHERE cafe_id = ? ORDER BY id DESC LIMIT 50').all(String(req.params.id));
    res.json({ success: true, invoices: rows, events, state: await billing.billingState(db, String(req.params.id)) });
  });

  app.post('/api/platform/billing/run-sweep', security.requireSuperAdmin, async (req, res) => {
    const r = await billing.runBillingSweep(db);
    platformConsole.platformAudit(db, req, 'BILLING_SWEEP_RUN', null, { events: r.events.length });
    res.json({ success: true, ...r });
  });
}

module.exports = {
  ensureSaasSchema,
  setupSaasRoutes,
  getEffectiveSubscription,
  checkPlanLimit
};
