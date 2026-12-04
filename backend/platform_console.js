'use strict';

/**
 * FoodFlow — Super Admin console API and Business Owner dashboard API.
 *
 * Super Admin (/api/platform/*, platform admins only, enforced by the global middleware AND here):
 *   GET  /api/platform/overview              every business with plan, trial, usage and sales
 *   POST /api/platform/cafes/:id/status      suspend / reactivate / archive (never deletes data)
 *   POST /api/platform/cafes/:id/extend-trial
 *   GET  /api/platform/audit                 platform-level audit trail (separate from tenant audit logs)
 *
 * Business owner (/api/owner/*, 'reports' permission, always the signed-in business only):
 *   GET  /api/owner/overview                 today, last 7 days, top items, branches, stock, plan, setup checklist
 */

const security = require('./security');
const billing = require('./billing');

const IST_OFFSET = "'+330 minutes'";
const LIVE_ORDER = "status NOT IN ('voided','cancelled','void','canceled')";
const PROTECTED_CAFE = 'townside';
const CAFE_STATUSES = new Set(['active', 'suspended', 'archived']);

function initPlatformAuditSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS platform_audit (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      admin_id INTEGER,
      admin_email TEXT,
      action TEXT NOT NULL,
      target_business TEXT,
      detail TEXT,
      ip TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_platform_audit_created ON platform_audit(created_at);
  `);
}

function platformAudit(db, req, action, targetBusiness, detail) {
  try {
    const u = (req && req.authUser) || {};
    db.prepare('INSERT INTO platform_audit (admin_id, admin_email, action, target_business, detail, ip, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(u.platform_admin_id || null, u.email || (req && req._auditEmail) || null, action, targetBusiness || null,
        detail == null ? null : (typeof detail === 'string' ? detail : JSON.stringify(detail)),
        req ? security.getClientIp(req) : null, Date.now());
  } catch (e) {
    console.warn('[platform_audit] write failed:', e.message);
  }
}

const num = (v) => Math.round((Number(v) || 0) * 100) / 100;
const safe = (fn, fallback) => { try { return fn(); } catch (_) { return fallback; } };
const safeAsync = async (fn, fallback) => { try { return await fn(); } catch (_) { return fallback; } };
const tableExists = (db, t) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name = ?").get(t);

function setupPlatformConsoleRoutes(app, db, deps = {}) {
  initPlatformAuditSchema(db);
  const getSub = deps.getEffectiveSubscription;

  // Per-business aggregates in one pass per table (queries name cafe_id explicitly, so the tenant guard leaves them alone)
  function businessStats() {
    const by = (sql) => {
      const m = new Map();
      for (const r of safe(() => db.prepare(sql).all(), [])) m.set(r.cafe_id, r);
      return m;
    };
    return {
      orders: by(`
        SELECT cafe_id,
          SUM(CASE WHEN date(created_at, ${IST_OFFSET}) = date('now', ${IST_OFFSET}) THEN 1 ELSE 0 END) AS orders_today,
          SUM(CASE WHEN date(created_at, ${IST_OFFSET}) = date('now', ${IST_OFFSET}) THEN total ELSE 0 END) AS sales_today,
          SUM(CASE WHEN created_at >= datetime('now', '-30 days') THEN 1 ELSE 0 END) AS orders_30d,
          SUM(CASE WHEN created_at >= datetime('now', '-30 days') THEN total ELSE 0 END) AS sales_30d,
          MAX(created_at) AS last_order_at
        FROM orders WHERE ${LIVE_ORDER} GROUP BY cafe_id`),
      staff: by(`SELECT cafe_id, COUNT(*) AS n FROM staff WHERE COALESCE(status,'active') = 'active' GROUP BY cafe_id`),
      users: by(`SELECT cafe_id, COUNT(*) AS n FROM users GROUP BY cafe_id`),
      menu: by(`SELECT cafe_id, COUNT(*) AS n FROM menu_items GROUP BY cafe_id`),
      branches: tableExists(db, 'branches') ? by(`SELECT cafe_id, COUNT(*) AS n FROM branches WHERE status = 'active' GROUP BY cafe_id`) : new Map()
    };
  }

  app.get('/api/platform/overview', security.requireSuperAdmin, async (req, res) => {
    try {
      const cafes = db.prepare('SELECT * FROM cafes ORDER BY created_at ASC').all();
      const st = businessStats();
      const now = Date.now();
      const plans = new Map(safe(() => db.prepare('SELECT * FROM saas_plans').all(), []).map(p => [p.code, p]));
      const totals = { businesses: cafes.length, active: 0, suspended: 0, archived: 0, trialing: 0, trial_expired: 0, in_grace: 0, locked: 0, paying: 0, complimentary: 0, mrr_inr: 0, orders_today: 0, sales_today: 0, sales_30d: 0 };

      const businesses = await Promise.all(cafes.map(async c => {
        const sub = getSub ? safe(() => getSub(db, c.id), null) : null;
        const o = st.orders.get(c.id) || {};
        const status = c.status || 'active';
        if (totals[status] !== undefined) totals[status]++;
        const effective = sub ? sub.effective_status : null;
        if (effective === 'trialing') totals.trialing++;
        if (effective === 'expired') totals.trial_expired++;
        const plan = sub ? plans.get(sub.plan_code) : null;
        // Plans given by the platform itself (the primary business, manual Super Admin grants) are not revenue
        const comped = !!sub && ['internal', 'superadmin'].includes(String(sub.gateway_provider || ''));
        if (effective === 'active' && comped) totals.complimentary++;
        else if (effective === 'active' && plan && status === 'active' && Number(plan.price_inr_monthly) > 0) {
          totals.paying++;
          totals.mrr_inr += sub.billing_cycle === 'annual' ? Number(plan.price_inr_annual) / 12 : Number(plan.price_inr_monthly);
        }
        totals.orders_today += Number(o.orders_today) || 0;
        totals.sales_today += Number(o.sales_today) || 0;
        totals.sales_30d += Number(o.sales_30d) || 0;
        const trialEnds = sub && sub.trial_ends_at ? Number(sub.trial_ends_at) : null;
        const bstate = await safeAsync(() => billing.billingState(db, c.id, now), null);
        if (bstate && bstate.phase === 'grace') totals.in_grace++;
        if (bstate && bstate.phase === 'locked') totals.locked++;
        return {
          id: c.id,
          slug: c.slug,
          name: c.name,
          city: c.city || '',
          phone: c.phone || '',
          email: c.email || '',
          food_type: c.food_type || '',
          status,
          created_at: c.created_at,
          plan_code: sub ? sub.plan_code : null,
          plan_name: plan ? plan.name : (sub && sub.plan ? sub.plan.name : null),
          complimentary: !!sub && ['internal', 'superadmin'].includes(String(sub.gateway_provider || '')),
          subscription_status: effective,
          trial_ends_at: trialEnds,
          trial_days_left: trialEnds ? Math.ceil((trialEnds - now) / 86400000) : null,
          period_end: sub ? sub.current_period_end : null,
          billing_phase: bstate ? bstate.phase : null,
          grace_ends_at: bstate ? bstate.grace_ends_at : null,
          orders_today: Number(o.orders_today) || 0,
          sales_today: num(o.sales_today),
          orders_30d: Number(o.orders_30d) || 0,
          sales_30d: num(o.sales_30d),
          last_order_at: o.last_order_at || null,
          staff: (st.staff.get(c.id) || {}).n || 0,
          logins: (st.users.get(c.id) || {}).n || 0,
          menu_items: (st.menu.get(c.id) || {}).n || 0,
          branches: (st.branches.get(c.id) || {}).n || 0,
          is_primary: c.id === PROTECTED_CAFE
        };
      }));
      totals.mrr_inr = num(totals.mrr_inr);
      totals.sales_today = num(totals.sales_today);
      totals.sales_30d = num(totals.sales_30d);
      res.json({ success: true, platform: 'FoodFlow', generated_at: now, totals, businesses });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.post('/api/platform/cafes/:id/status', security.requireSuperAdmin, (req, res) => {
    const id = String(req.params.id);
    const status = String(req.body?.status || '').toLowerCase();
    const reason = String(req.body?.reason || '').trim().slice(0, 300);
    if (!CAFE_STATUSES.has(status)) return res.status(400).json({ success: false, error: 'Status must be active, suspended or archived.' });
    const cafe = db.prepare('SELECT id, name, status FROM cafes WHERE id = ?').get(id);
    if (!cafe) return res.status(404).json({ success: false, error: 'Business not found.' });
    if (id === PROTECTED_CAFE && status !== 'active') return res.status(400).json({ success: false, error: 'The primary business cannot be suspended or archived.' });
    if (status !== 'active' && !reason) return res.status(400).json({ success: false, error: 'A reason is required to suspend or archive a business.' });
    db.prepare('UPDATE cafes SET status = ? WHERE id = ?').run(status, id);
    const revoked = status === 'active' ? 0 : security.revokeCafeSessions(db, id);
    platformAudit(db, req, `BUSINESS_${status.toUpperCase()}`, id, { from: cafe.status, to: status, reason, revoked_sessions: revoked });
    res.json({ success: true, id, status, revoked_sessions: revoked });
  });

  app.post('/api/platform/cafes/:id/extend-trial', security.requireSuperAdmin, (req, res) => {
    const id = String(req.params.id);
    const days = Math.floor(Number(req.body?.days));
    if (!Number.isFinite(days) || days < 1 || days > 90) return res.status(400).json({ success: false, error: 'Days must be between 1 and 90.' });
    if (!db.prepare('SELECT 1 FROM cafes WHERE id = ?').get(id)) return res.status(404).json({ success: false, error: 'Business not found.' });
    const sub = getSub(db, id);
    if (sub.effective_status !== 'trialing' && sub.effective_status !== 'expired') {
      return res.status(400).json({ success: false, error: 'Only a business on a free trial can have its trial extended.' });
    }
    const base = Math.max(Date.now(), Number(sub.trial_ends_at) || 0);
    const end = base + days * 86400000;
    db.prepare("UPDATE tenant_subscriptions SET status = 'trialing', trial_ends_at = ?, current_period_end = ?, updated_at = CURRENT_TIMESTAMP WHERE cafe_id = ?").run(end, end, id);
    platformAudit(db, req, 'TRIAL_EXTENDED', id, { days, trial_ends_at: end });
    res.json({ success: true, subscription: getSub(db, id) });
  });

  app.get('/api/platform/audit', security.requireSuperAdmin, (req, res) => {
    const limit = Math.min(500, Math.max(1, Number(req.query.limit) || 100));
    const rows = db.prepare('SELECT * FROM platform_audit ORDER BY id DESC LIMIT ?').all(limit);
    res.json({ success: true, events: rows });
  });

  // ── Business Owner dashboard ──
  app.get('/api/owner/overview', security.requireAuth, async (req, res) => {
    try {
      const cafeId = req.cafeId;
      if (!cafeId) return res.status(400).json({ success: false, error: 'No business selected.' });
      const cafe = db.prepare('SELECT * FROM cafes WHERE id = ?').get(cafeId) || {};
      // Phase 6: headline numbers follow the branch chosen in the header (req.branch, backend/branches.js)
      const sc = req.branch && !req.branch.isAll ? req.branch : null;
      const brCond = (col) => !sc ? '' : (sc.id === sc.primaryId ? ` AND (${col} = ${Number(sc.id)} OR ${col} IS NULL)` : ` AND ${col} = ${Number(sc.id)}`);
      const B = brCond('branch_id');
      const OB = brCond('o.branch_id');
      const todayWhere = `cafe_id = ? AND ${LIVE_ORDER} AND date(created_at, ${IST_OFFSET}) = date('now', ${IST_OFFSET})${B}`;

      const today = db.prepare(`SELECT COUNT(*) AS orders, COALESCE(SUM(total),0) AS sales,
          SUM(CASE WHEN payment_status = 'paid' THEN 1 ELSE 0 END) AS paid_orders,
          SUM(CASE WHEN payment_status IN ('unpaid','partial') THEN 1 ELSE 0 END) AS unpaid_orders
        FROM orders WHERE ${todayWhere}`).get(cafeId);
      const yesterday = db.prepare(`SELECT COALESCE(SUM(total),0) AS sales, COUNT(*) AS orders FROM orders
        WHERE cafe_id = ? AND ${LIVE_ORDER} AND date(created_at, ${IST_OFFSET}) = date('now', ${IST_OFFSET}, '-1 day')${B}`).get(cafeId);
      const open = db.prepare(`SELECT COUNT(*) AS n FROM orders WHERE cafe_id = ? AND status IN ('active','pending','preparing','ready','new')${B}`).get(cafeId).n;
      const voidedToday = db.prepare(`SELECT COUNT(*) AS n FROM orders WHERE cafe_id = ? AND NOT (${LIVE_ORDER}) AND date(created_at, ${IST_OFFSET}) = date('now', ${IST_OFFSET})${B}`).get(cafeId).n;

      const seriesRows = db.prepare(`SELECT date(created_at, ${IST_OFFSET}) AS day, COUNT(*) AS orders, COALESCE(SUM(total),0) AS sales
        FROM orders WHERE cafe_id = ? AND ${LIVE_ORDER} AND date(created_at, ${IST_OFFSET}) >= date('now', ${IST_OFFSET}, '-6 days')${B}
        GROUP BY day`).all(cafeId);
      const byDay = new Map(seriesRows.map(r => [r.day, r]));
      const last7 = [];
      for (let i = 6; i >= 0; i--) {
        const d = db.prepare(`SELECT date('now', ${IST_OFFSET}, ?) AS d`).get(`-${i} days`).d;
        const r = byDay.get(d) || {};
        last7.push({ day: d, orders: Number(r.orders) || 0, sales: num(r.sales) });
      }

      const topItems = db.prepare(`SELECT oi.name AS name, SUM(oi.qty) AS qty, SUM(oi.line_total) AS sales
        FROM order_items oi JOIN orders o ON o.id = oi.order_id
        WHERE o.cafe_id = ? AND oi.cafe_id = ? AND o.${LIVE_ORDER} AND o.created_at >= datetime('now', '-7 days')${OB}
        GROUP BY oi.name ORDER BY qty DESC LIMIT 5`).all(cafeId, cafeId).map(r => ({ name: r.name, qty: Number(r.qty) || 0, sales: num(r.sales) }));

      const branches = tableExists(db, 'branches')
        ? db.prepare(`SELECT b.id, b.name, b.city, b.is_primary,
              (SELECT COUNT(*) FROM orders o WHERE o.cafe_id = b.cafe_id AND (o.branch_id = b.id OR (o.branch_id IS NULL AND b.is_primary = 1)) AND o.${LIVE_ORDER} AND date(o.created_at, ${IST_OFFSET}) = date('now', ${IST_OFFSET})) AS orders_today,
              (SELECT COALESCE(SUM(o.total),0) FROM orders o WHERE o.cafe_id = b.cafe_id AND (o.branch_id = b.id OR (o.branch_id IS NULL AND b.is_primary = 1)) AND o.${LIVE_ORDER} AND date(o.created_at, ${IST_OFFSET}) = date('now', ${IST_OFFSET})) AS sales_today
            FROM branches b WHERE b.cafe_id = ? AND b.status = 'active' ORDER BY b.is_primary DESC, b.id`).all(cafeId)
            .map(b => ({ ...b, sales_today: num(b.sales_today) }))
        : [];

      const lowStock = db.prepare(`SELECT name, current_stock, min_stock, unit FROM inventory_items
        WHERE cafe_id = ? AND COALESCE(active,1) = 1 AND min_stock > 0 AND current_stock <= min_stock
        ORDER BY (current_stock * 1.0 / min_stock) ASC LIMIT 8`).all(cafeId);
      const lowStockCount = db.prepare(`SELECT COUNT(*) AS n FROM inventory_items WHERE cafe_id = ? AND COALESCE(active,1) = 1 AND min_stock > 0 AND current_stock <= min_stock`).get(cafeId).n;

      const staffActive = db.prepare(`SELECT COUNT(*) AS n FROM staff WHERE cafe_id = ? AND COALESCE(status,'active') = 'active'`).get(cafeId).n;
      const menuItems = db.prepare('SELECT COUNT(*) AS n FROM menu_items WHERE cafe_id = ?').get(cafeId).n;
      const anyOrder = db.prepare('SELECT 1 FROM orders WHERE cafe_id = ? LIMIT 1').get(cafeId);

      const sub = getSub ? safe(() => getSub(db, cafeId), null) : null;
      const trialEnds = sub && sub.trial_ends_at ? Number(sub.trial_ends_at) : null;

      const setup = [
        { key: 'menu', label: 'Add your menu', done: menuItems > 0, section: 'menu' },
        { key: 'upi', label: 'Set your UPI ID for payments', done: !!cafe.upi_id, section: 'settings' },
        { key: 'passcode', label: 'Set a master passcode', done: !!cafe.manager_passcode_hash && !cafe.passcode_reset_required, section: 'settings' },
        { key: 'logo', label: 'Upload your logo', done: !!cafe.logo && cafe.logo !== '/logo.png', section: 'settings' },
        { key: 'staff', label: 'Add your staff', done: staffActive > 0, section: 'staff' },
        { key: 'first_order', label: 'Take your first order', done: !!anyOrder, section: 'pos' }
      ];

      const billingNow = sub ? await safeAsync(() => billing.billingState(db, cafeId), null) : null;
      res.json({
        success: true,
        business: { id: cafe.id, name: cafe.name, city: cafe.city || '', status: cafe.status },
        branch: sc ? (branches.find(b => b.id === sc.id) || { id: sc.id }) : null,
        today: {
          orders: Number(today.orders) || 0,
          sales: num(today.sales),
          avg_ticket: today.orders ? num(today.sales / today.orders) : 0,
          paid_orders: Number(today.paid_orders) || 0,
          unpaid_orders: Number(today.unpaid_orders) || 0,
          open_orders: open,
          voided: voidedToday
        },
        yesterday: { orders: Number(yesterday.orders) || 0, sales: num(yesterday.sales) },
        last7,
        top_items: topItems,
        branches,
        low_stock: { count: lowStockCount, items: lowStock },
        staff_active: staffActive,
        menu_items: menuItems,
        subscription: sub ? {
          plan_code: sub.plan_code,
          plan_name: sub.plan ? sub.plan.name : sub.plan_code,
          status: sub.effective_status,
          trial_ends_at: trialEnds,
          trial_days_left: trialEnds ? Math.ceil((trialEnds - Date.now()) / 86400000) : null,
          period_end: sub.current_period_end || null,
          billing: billingNow
        } : null,
        setup,
        setup_done: setup.filter(s => s.done).length,
        setup_total: setup.length
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });
}

module.exports = { setupPlatformConsoleRoutes, initPlatformAuditSchema, platformAudit };
