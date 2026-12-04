'use strict';

/**
 * FoodFlow — Phase 5: subscriptions & billing core.
 *
 * - billingState():   where a business stands today (trialing / active / grace / locked / complimentary),
 *                     the days left and the banner its owner should see.
 * - activatePayment(): turns one verified gateway payment into an active plan period + one invoice.
 *                     Idempotent on the gateway's payment reference, so a webhook and the browser
 *                     callback for the same payment never extend the plan twice.
 * - runBillingSweep(): the daily job: reminders 3 days and 1 day before a trial/plan ends, grace start,
 *                     lock. Each event is written once per period (billing_events) and shown as an
 *                     in-app notification; nothing is sent by WhatsApp or email.
 * - subscriptionGate(): Express middleware: after the 7-day grace, new POS/QR orders are refused (402);
 *                     menu-item plan limit. Old data stays readable and exportable.
 *
 * Owner decision (2026-12-04): 7 days grace after a trial or plan ends, then new orders are blocked.
 * The primary business (Townside) is complimentary and never locked.
 *
 * Every query names cafe_id explicitly, so the tenant guard (tenantGuard.js) leaves it alone; the
 * webhook runs without a signed-in business and must find the checkout by its gateway reference.
 */

const crypto = require('crypto');

const DAY = 86400000;
const GRACE_DAYS = 7;
const REMINDER_DAYS = [3, 1];
const PRIMARY_CAFE = 'townside';
const SUB_STATUSES = new Set(['trialing', 'active', 'past_due', 'cancelled']);

function ensureBillingSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS billing_checkouts (
      reference TEXT PRIMARY KEY,
      cafe_id TEXT NOT NULL,
      plan_code TEXT NOT NULL,
      billing_cycle TEXT NOT NULL DEFAULT 'monthly',
      amount REAL NOT NULL,
      currency TEXT NOT NULL,
      provider TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'created',
      payment_ref TEXT,
      created_at INTEGER NOT NULL,
      paid_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_billing_checkouts_cafe ON billing_checkouts(cafe_id);

    CREATE TABLE IF NOT EXISTS billing_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      cafe_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      period_end INTEGER NOT NULL DEFAULT 0,
      detail TEXT,
      created_at INTEGER NOT NULL,
      UNIQUE(cafe_id, kind, period_end)
    );
    CREATE INDEX IF NOT EXISTS idx_billing_events_cafe ON billing_events(cafe_id);
  `);
  const cols = new Set(db.prepare('PRAGMA table_info(billing_invoices)').all().map(c => c.name));
  if (cols.size) {
    if (!cols.has('paid_at')) { try { db.exec('ALTER TABLE billing_invoices ADD COLUMN paid_at INTEGER'); } catch (_) { } }
    if (!cols.has('cafe_name')) { try { db.exec('ALTER TABLE billing_invoices ADD COLUMN cafe_name TEXT'); } catch (_) { } }
  }
  try { db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_invoices_provider_ref ON billing_invoices(provider, provider_ref) WHERE provider_ref IS NOT NULL'); } catch (_) { }
  firstRunNotice(db);
}

/**
 * Once, when Phase 5 first starts on a database: a business whose trial/plan ended long ago would be
 * locked at once, without the 7 days' notice the owner chose. Move such an end date to "now" so every
 * business gets the full grace period from the day this version goes live.
 */
function firstRunNotice(db, now = Date.now()) {
  try {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='tenant_subscriptions'").get()) return;
    const done = db.prepare("SELECT 1 FROM billing_events WHERE cafe_id = '__platform__' AND kind = 'phase5_first_run'").get();
    if (done) return;
    const subs = db.prepare('SELECT * FROM tenant_subscriptions WHERE cafe_id IS NOT NULL').all();
    const moved = [];
    for (const sub of subs) {
      if (sub.cafe_id === PRIMARY_CAFE) continue;
      const end = periodEnd(sub);
      if (!end || end >= now) continue;
      if (sub.status === 'trialing') db.prepare('UPDATE tenant_subscriptions SET trial_ends_at = ?, current_period_end = ? WHERE cafe_id = ?').run(now, now, sub.cafe_id);
      else db.prepare('UPDATE tenant_subscriptions SET current_period_end = ? WHERE cafe_id = ?').run(now, sub.cafe_id);
      moved.push({ cafe_id: sub.cafe_id, old_end: end });
    }
    recordEvent(db, '__platform__', 'phase5_first_run', 0, { moved }, now);
  } catch (e) { console.warn('[billing] first-run notice failed:', e.message); }
}

const readSub = (db, cafeId) => db.prepare('SELECT * FROM tenant_subscriptions WHERE cafe_id = ?').get(cafeId);
const readPlan = (db, code) => code ? db.prepare('SELECT * FROM saas_plans WHERE code = ?').get(code) : null;

/** When the current trial or paid period ends (ms), or null for an open-ended plan. */
function periodEnd(sub) {
  if (!sub) return null;
  const v = sub.status === 'trialing' ? (sub.trial_ends_at || sub.current_period_end) : sub.current_period_end;
  return v ? Number(v) : null;
}

function fmtDate(ms) {
  try {
    return new Date(ms).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });
  } catch (_) { return new Date(ms).toISOString().slice(0, 10); }
}

/**
 * Where a business stands. Pure read: never writes.
 * phase: complimentary | trialing | active | grace | locked
 */
function billingState(db, cafeId, now = Date.now()) {
  const sub = readSub(db, cafeId);
  const plan = sub ? readPlan(db, sub.plan_code) : null;
  const base = {
    cafe_id: cafeId,
    plan_code: sub ? sub.plan_code : null,
    plan_name: plan ? plan.name : null,
    billing_cycle: sub ? sub.billing_cycle : null,
    status: sub ? sub.status : null,
    grace_days: GRACE_DAYS
  };
  if (cafeId === PRIMARY_CAFE) {
    return { ...base, phase: 'complimentary', complimentary: true, ends_at: null, days_left: null, grace_ends_at: null, can_take_orders: true, banner: null };
  }
  const comped = !!sub && ['internal', 'superadmin'].includes(String(sub.gateway_provider || ''));
  if (!sub) {
    // No row yet: getEffectiveSubscription() creates a trial on first read. Never block on a missing row.
    return { ...base, phase: 'trialing', complimentary: false, ends_at: null, days_left: null, grace_ends_at: null, can_take_orders: true, banner: null };
  }
  const end = periodEnd(sub);
  const isTrial = sub.status === 'trialing';
  if (!end) {
    return { ...base, phase: isTrial ? 'trialing' : 'active', complimentary: comped, ends_at: null, days_left: null, grace_ends_at: null, can_take_orders: true, banner: null };
  }
  const graceEnd = end + GRACE_DAYS * DAY;
  const what = isTrial ? 'free trial' : `${plan ? plan.name : 'plan'}`;
  if (now < end && sub.status !== 'past_due') {
    const daysLeft = Math.ceil((end - now) / DAY);
    const banner = daysLeft <= REMINDER_DAYS[0]
      ? { level: 'warn', message: `Your ${what} ends in ${daysLeft} day${daysLeft === 1 ? '' : 's'} (${fmtDate(end)}). Choose a plan to keep taking orders.` }
      : null;
    return { ...base, phase: isTrial ? 'trialing' : 'active', complimentary: comped, ends_at: end, days_left: daysLeft, grace_ends_at: graceEnd, can_take_orders: true, banner };
  }
  if (now < graceEnd) {
    const graceLeft = Math.ceil((graceEnd - now) / DAY);
    return {
      ...base, phase: 'grace', complimentary: comped, ends_at: end, days_left: 0, grace_ends_at: graceEnd, grace_days_left: graceLeft, can_take_orders: true,
      banner: { level: 'danger', message: `Your ${what} ended on ${fmtDate(end)}. New orders stop in ${graceLeft} day${graceLeft === 1 ? '' : 's'} (${fmtDate(graceEnd)}) unless you choose a plan. Your data is safe.` }
    };
  }
  return {
    ...base, phase: 'locked', complimentary: comped, ends_at: end, days_left: 0, grace_ends_at: graceEnd, grace_days_left: 0, can_take_orders: false,
    banner: { level: 'danger', message: `Your ${what} ended on ${fmtDate(end)}. New orders are paused until you choose a plan. You can still view and export all your data.` }
  };
}

function planAmount(plan, cycle, currency) {
  const inr = String(currency).toUpperCase() === 'INR';
  return Number(cycle === 'annual'
    ? (inr ? plan.price_inr_annual : plan.price_usd_annual)
    : (inr ? plan.price_inr_monthly : plan.price_usd_monthly)) || 0;
}

function nextInvoiceNumber(db, now) {
  const d = new Date(now + 5.5 * 3600000); // IST month
  const prefix = `FF-${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}-`;
  const row = db.prepare("SELECT invoice_number FROM billing_invoices WHERE cafe_id IS NOT NULL AND invoice_number LIKE ? ORDER BY invoice_number DESC LIMIT 1").get(prefix + '%');
  const last = row ? Number(String(row.invoice_number).slice(prefix.length)) || 0 : 0;
  return prefix + String(last + 1).padStart(5, '0');
}

function recordEvent(db, cafeId, kind, periodEndMs, detail, now = Date.now()) {
  const r = db.prepare('INSERT OR IGNORE INTO billing_events (cafe_id, kind, period_end, detail, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(cafeId, kind, periodEndMs || 0, detail == null ? null : JSON.stringify(detail), now);
  return r.changes > 0;
}

/**
 * Activate (or renew) a plan from ONE verified payment. Returns { invoice, duplicate }.
 * A renewal of the same plan before its end is added on after the current period, so nobody loses paid days.
 */
function activatePayment(db, { cafeId, planCode, cycle = 'monthly', amount, currency, provider, providerRef, now = Date.now() }) {
  if (!cafeId || !planCode || !provider || !providerRef) throw new Error('activatePayment: missing cafeId, planCode, provider or providerRef');
  const plan = readPlan(db, planCode);
  if (!plan) throw new Error('Unknown plan ' + planCode);
  const run = db.transaction(() => {
    const existing = db.prepare('SELECT * FROM billing_invoices WHERE cafe_id IS NOT NULL AND provider = ? AND provider_ref = ?').get(provider, providerRef);
    if (existing) return { invoice: existing, duplicate: true };
    const sub = readSub(db, cafeId);
    const curEnd = sub ? Number(sub.current_period_end) || 0 : 0;
    const extendsCurrent = sub && sub.status === 'active' && sub.plan_code === planCode && curEnd > now;
    const start = extendsCurrent ? curEnd : now;
    const end = start + (cycle === 'annual' ? 365 : 30) * DAY;
    db.prepare(`
      INSERT INTO tenant_subscriptions (cafe_id, plan_code, status, billing_cycle, currency, trial_ends_at, current_period_start, current_period_end, gateway_provider, cancel_at_period_end, updated_at)
      VALUES (?, ?, 'active', ?, ?, NULL, ?, ?, ?, 0, CURRENT_TIMESTAMP)
      ON CONFLICT(cafe_id) DO UPDATE SET
        plan_code = excluded.plan_code, status = 'active', billing_cycle = excluded.billing_cycle, currency = excluded.currency,
        trial_ends_at = NULL, current_period_start = excluded.current_period_start, current_period_end = excluded.current_period_end,
        gateway_provider = excluded.gateway_provider, cancel_at_period_end = 0, updated_at = CURRENT_TIMESTAMP
    `).run(cafeId, planCode, cycle, currency, extendsCurrent ? Number(sub.current_period_start) || now : now, end, provider);
    const cafe = db.prepare('SELECT name FROM cafes WHERE id = ?').get(cafeId) || {};
    const invNo = nextInvoiceNumber(db, now);
    db.prepare(`
      INSERT INTO billing_invoices (cafe_id, cafe_name, invoice_number, plan_code, billing_cycle, amount, currency, status, provider, provider_ref, period_start, period_end, paid_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'paid', ?, ?, ?, ?, ?)
    `).run(cafeId, cafe.name || cafeId, invNo, planCode, cycle, Number(amount) || 0, currency, provider, providerRef,
      new Date(start).toISOString(), new Date(end).toISOString(), now);
    recordEvent(db, cafeId, 'payment', end, { plan_code: planCode, cycle, amount, currency, provider, invoice_number: invNo }, now);
    const invoice = db.prepare('SELECT * FROM billing_invoices WHERE cafe_id = ? AND invoice_number = ?').get(cafeId, invNo);
    return { invoice, duplicate: false };
  });
  return run();
}

function notifyOwner(db, cafeId, subject, body) {
  try {
    db.prepare(`INSERT INTO notification_logs (cafe_id, channel, recipient, subject, body_preview, status, provider)
      VALUES (?, 'in_app', 'owner', ?, ?, 'delivered', 'billing')`).run(cafeId, subject.slice(0, 200), String(body || '').slice(0, 500));
  } catch (_) { }
}

/**
 * The daily billing job. Writes each reminder / grace / lock event once per period and an in-app
 * notification for the owner. Returns what it did, for the Super Admin console and tests.
 */
function runBillingSweep(db, now = Date.now()) {
  const cafes = db.prepare("SELECT id, name FROM cafes WHERE COALESCE(status, 'active') NOT IN ('archived', 'deleted')").all();
  const done = [];
  for (const c of cafes) {
    if (c.id === PRIMARY_CAFE) continue;
    const st = billingState(db, c.id, now);
    if (!st.ends_at) continue;
    const add = (kind, subject) => {
      if (recordEvent(db, c.id, kind, st.ends_at, { phase: st.phase, days_left: st.days_left }, now)) {
        notifyOwner(db, c.id, subject, st.banner ? st.banner.message : subject);
        done.push({ cafe_id: c.id, kind });
      }
    };
    if (st.phase === 'trialing' || st.phase === 'active') {
      if (st.days_left <= REMINDER_DAYS[1]) add('reminder_1d', 'Your plan ends tomorrow');
      else if (st.days_left <= REMINDER_DAYS[0]) add('reminder_3d', `Your plan ends in ${st.days_left} days`);
    } else if (st.phase === 'grace') {
      add('grace_started', 'Your plan has ended: 7 days grace');
    } else if (st.phase === 'locked') {
      add('locked', 'New orders paused: plan ended');
    }
  }
  return { checked: cafes.length, events: done, ran_at: now };
}

function startBillingJob(db, { intervalMs = 6 * 3600000, firstRunMs = 60000 } = {}) {
  const tick = () => {
    try {
      const r = runBillingSweep(db);
      if (r.events.length) console.log(`[billing] sweep: ${r.events.length} event(s)`, r.events.map(e => `${e.cafe_id}:${e.kind}`).join(', '));
    } catch (e) { console.warn('[billing] sweep failed:', e.message); }
  };
  const t1 = setTimeout(tick, firstRunMs); if (t1.unref) t1.unref();
  const t2 = setInterval(tick, intervalMs); if (t2.unref) t2.unref();
  return { stop: () => { clearTimeout(t1); clearInterval(t2); } };
}

/** Plan limit for menu items (branches and staff are checked in saas_routes.checkPlanLimit). */
function menuLimit(db, cafeId) {
  if (cafeId === PRIMARY_CAFE) return { allowed: true };
  const sub = readSub(db, cafeId);
  const plan = sub ? readPlan(db, sub.plan_code) : null;
  if (!plan || !plan.max_menu_items) return { allowed: true };
  const n = db.prepare('SELECT COUNT(*) AS c FROM menu_items WHERE cafe_id = ?').get(cafeId).c;
  if (n >= plan.max_menu_items) return { allowed: false, reason: `Plan limit reached: max ${plan.max_menu_items} menu items on '${plan.name}' plan.` };
  return { allowed: true };
}

function subscriptionGate(db) {
  return function (req, res, next) {
    if (req.method !== 'POST') return next();
    const p = req.path;
    const cafeId = req.cafeId;
    if (!cafeId) return next();
    try {
      if (p === '/orders' || p === '/pos/offline-sync') {
        const st = billingState(db, cafeId);
        if (!st.can_take_orders) {
          return res.status(402).json({
            success: false, code: 'SUBSCRIPTION_LOCKED', upgrade_required: true,
            error: 'New orders are paused because this business\'s plan has ended. The owner can choose a plan under SaaS Hub → Plans & Billing.'
          });
        }
      } else if (p === '/menu') {
        const lim = menuLimit(db, cafeId);
        if (!lim.allowed) return res.status(403).json({ success: false, upgrade_required: true, error: lim.reason });
      }
    } catch (e) {
      console.warn('[billing] gate check failed:', e.message);
    }
    next();
  };
}

const hmacHex = (secret, data) => crypto.createHmac('sha256', secret).update(data).digest('hex');
function safeEqualHex(a, b) {
  const x = Buffer.from(String(a || ''), 'utf8');
  const y = Buffer.from(String(b || ''), 'utf8');
  return x.length > 0 && x.length === y.length && crypto.timingSafeEqual(x, y);
}
/** Razorpay Checkout success signature: HMAC_SHA256(order_id + "|" + payment_id, key_secret). */
function verifyRazorpayPaymentSignature(secret, orderId, paymentId, signature) {
  if (!secret || !orderId || !paymentId || !signature) return false;
  return safeEqualHex(signature, hmacHex(secret, `${orderId}|${paymentId}`));
}

module.exports = {
  DAY, GRACE_DAYS, REMINDER_DAYS, PRIMARY_CAFE, SUB_STATUSES,
  ensureBillingSchema, billingState, periodEnd, planAmount, activatePayment, recordEvent,
  runBillingSweep, startBillingJob, subscriptionGate, menuLimit,
  verifyRazorpayPaymentSignature, hmacHex, safeEqualHex
};
