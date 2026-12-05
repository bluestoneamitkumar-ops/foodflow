'use strict';

/**
 * FoodFlow — Phase 3b: live multi-branch owner dashboard.
 *
 * GET /api/owner/branches-live?date=YYYY-MM-DD
 * One answer with, for every branch the signed-in user may see: today's sales and bills, yesterday for
 * comparison, money by payment method, refunds and voided bills, what is open right now (unpaid bills,
 * busy tables, dishes waiting in the kitchen), low stock, best seller, last bill time and the last 7 days.
 *
 * "Today" is the business's own day in its own time zone (cafes.timezone, Asia/Kolkata by default),
 * not the server's UTC day. Bill times are stored in UTC, so the day is turned into a UTC range.
 * Branch-service calls are awaited, so this works with the synchronous and the async branch service.
 */

const DAY_MS = 86400000;

function tzOffsetMinutes(timeZone, at) {
  try {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
      timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit'
    }).formatToParts(at).map(p => [p.type, p.value]));
    const asUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
    return Math.round((asUtc - at.getTime()) / 60000);
  } catch (_) { return 330; }
}
function localDay(timeZone, at = new Date()) {
  try { return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at); }
  catch (_) { return new Date(at.getTime() + 330 * 60000).toISOString().slice(0, 10); }
}
const sqlTime = (ms) => new Date(ms).toISOString().replace('T', ' ').slice(0, 19);
// [start, end) of a local calendar day, as UTC 'YYYY-MM-DD HH:MM:SS'
function utcRange(day, timeZone) {
  const midnightUtc = Date.parse(`${day}T00:00:00Z`);
  const start = midnightUtc - tzOffsetMinutes(timeZone, new Date(midnightUtc)) * 60000;
  const nextMid = midnightUtc + DAY_MS;
  const end = nextMid - tzOffsetMinutes(timeZone, new Date(nextMid)) * 60000;
  return [sqlTime(start), sqlTime(end)];
}
const shiftDay = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
const round2 = (n) => Math.round(Number(n || 0) * 100) / 100;

function setupOwnerLiveRoutes(app, { db, branchSvc }) {
  app.get('/api/owner/branches-live', async (req, res) => {
    try {
      const cafeId = req.cafeId;
      if (!cafeId) return res.status(401).json({ error: 'Sign in first' });
      const cafe = db.prepare('SELECT * FROM cafes WHERE id = ?').get(cafeId) || {};
      const timeZone = cafe.timezone || 'Asia/Kolkata';
      const today = localDay(timeZone);
      const day = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.date || '')) && String(req.query.date) <= today ? String(req.query.date) : today;
      const [dStart, dEnd] = utcRange(day, timeZone);
      const [yStart, yEnd] = utcRange(shiftDay(day, -1), timeZone);
      const weekDays = Array.from({ length: 7 }, (_, i) => shiftDay(day, i - 6));
      const [wStart] = utcRange(weekDays[0], timeZone);

      const scope = branchSvc.scopeFor(req);
      let branches = await branchSvc.listActive(cafeId);
      // The primary branch also owns bills saved before branches existed (branch_id NULL).
      const primary = typeof branchSvc.primaryId === 'function' ? await branchSvc.primaryId(cafeId) : null;
      if (!scope.isAll) branches = branches.filter(b => b.id === scope.id);
      const items = db.prepare('SELECT * FROM inventory_items WHERE cafe_id = ? AND active = 1').all(cafeId);

      const rows = [];
      for (const br of branches) {
        const bScope = branchSvc.makeScope(cafeId, br.id, false, primary);
        const w = branchSvc.where(bScope, 'o.branch_id');
        const tw = branchSvc.where(bScope, 't.branch_id');
        const sumDay = (s, e) => db.prepare(`
          SELECT COUNT(*) AS bills, COALESCE(SUM(o.total), 0) AS sales
          FROM orders o WHERE o.cafe_id = ? AND o.status != 'voided' AND datetime(o.created_at) >= ? AND datetime(o.created_at) < ?${w.sql}`)
          .get(cafeId, s, e, ...w.params);
        const t = sumDay(dStart, dEnd);
        const y = sumDay(yStart, yEnd);
        const methods = db.prepare(`
          SELECT LOWER(COALESCE(p.method, 'cash')) AS method, COALESCE(SUM(p.amount), 0) AS amount
          FROM payments p JOIN orders o ON o.id = p.order_id AND o.cafe_id = p.cafe_id
          WHERE p.cafe_id = ? AND datetime(p.created_at) >= ? AND datetime(p.created_at) < ?${w.sql}
          GROUP BY LOWER(COALESCE(p.method, 'cash')) ORDER BY amount DESC`).all(cafeId, dStart, dEnd, ...w.params);
        let refunds = 0;
        try {
          refunds = db.prepare(`
            SELECT COALESCE(SUM(r.amount), 0) AS s FROM refunds r JOIN orders o ON o.id = r.order_id AND o.cafe_id = r.cafe_id
            WHERE r.cafe_id = ? AND datetime(r.created_at) >= ? AND datetime(r.created_at) < ?${w.sql}`).get(cafeId, dStart, dEnd, ...w.params).s;
        } catch (_) { }
        const voided = db.prepare(`SELECT COUNT(*) AS c FROM orders o WHERE o.cafe_id = ? AND o.status = 'voided' AND datetime(o.created_at) >= ? AND datetime(o.created_at) < ?${w.sql}`)
          .get(cafeId, dStart, dEnd, ...w.params).c;
        const open = db.prepare(`
          SELECT COUNT(*) AS c, COALESCE(SUM(o.amount_due), 0) AS due FROM orders o
          WHERE o.cafe_id = ? AND o.status = 'active' AND COALESCE(o.payment_status, 'unpaid') != 'paid'${w.sql}`).get(cafeId, ...w.params);
        const busyTables = db.prepare(`SELECT COUNT(*) AS c FROM tables t WHERE t.cafe_id = ? AND t.status = 'occupied'${tw.sql}`).get(cafeId, ...tw.params).c;
        const allTables = db.prepare(`SELECT COUNT(*) AS c FROM tables t WHERE t.cafe_id = ?${tw.sql}`).get(cafeId, ...tw.params).c;
        const kitchen = db.prepare(`
          SELECT COUNT(*) AS c FROM order_items oi JOIN orders o ON o.id = oi.order_id AND o.cafe_id = oi.cafe_id
          WHERE o.cafe_id = ? AND o.status = 'active' AND oi.kitchen_status IN ('pending', 'preparing')${w.sql}`).get(cafeId, ...w.params).c;
        const top = db.prepare(`
          SELECT oi.name, SUM(oi.qty) AS qty FROM order_items oi JOIN orders o ON o.id = oi.order_id AND o.cafe_id = oi.cafe_id
          WHERE o.cafe_id = ? AND o.status != 'voided' AND datetime(o.created_at) >= ? AND datetime(o.created_at) < ?${w.sql}
          GROUP BY oi.name ORDER BY qty DESC LIMIT 1`).get(cafeId, dStart, dEnd, ...w.params);
        const last = db.prepare(`SELECT MAX(datetime(o.created_at)) AS at FROM orders o WHERE o.cafe_id = ? AND o.status != 'voided' AND datetime(o.created_at) < ?${w.sql}`)
          .get(cafeId, dEnd, ...w.params).at;
        const weekRows = db.prepare(`
          SELECT datetime(o.created_at) AS at, o.total FROM orders o
          WHERE o.cafe_id = ? AND o.status != 'voided' AND datetime(o.created_at) >= ? AND datetime(o.created_at) < ?${w.sql}`)
          .all(cafeId, wStart, dEnd, ...w.params);
        const week = weekDays.map(d => ({ date: d, sales: 0 }));
        for (const r of weekRows) {
          const d = localDay(timeZone, new Date(r.at.replace(' ', 'T') + 'Z'));
          const slot = week.find(x => x.date === d);
          if (slot) slot.sales = round2(slot.sales + Number(r.total || 0));
        }
        const stock = await branchSvc.overlayInventory(cafeId, bScope, items);
        const lowStock = (stock || []).filter(r => Number(r.current_stock) <= Number(r.min_stock || 0)).length;
        rows.push({
          branch_id: br.id,
          branch_name: br.name,
          city: br.city || null,
          is_primary: Boolean(br.is_primary),
          today: { bills: t.bills, sales: round2(t.sales), avg_bill: t.bills ? round2(t.sales / t.bills) : 0 },
          yesterday: { bills: y.bills, sales: round2(y.sales) },
          change_pct: y.sales > 0 ? Math.round(((t.sales - y.sales) / y.sales) * 1000) / 10 : null,
          payments: methods.map(m => ({ method: m.method, amount: round2(m.amount) })),
          collected: round2(methods.reduce((s, m) => s + Number(m.amount || 0), 0)),
          refunds: round2(refunds),
          voided,
          open_bills: open.c,
          open_due: round2(open.due),
          busy_tables: busyTables,
          tables: allTables,
          kitchen_waiting: kitchen,
          low_stock: lowStock,
          top_item: top ? top.name : null,
          last_bill_at: last ? last.replace(' ', 'T') + 'Z' : null,
          week
        });
      }
      const sum = (f) => round2(rows.reduce((s, r) => s + Number(f(r) || 0), 0));
      const totals = {
        bills: sum(r => r.today.bills), sales: sum(r => r.today.sales), yesterday_sales: sum(r => r.yesterday.sales),
        collected: sum(r => r.collected), refunds: sum(r => r.refunds), open_bills: sum(r => r.open_bills),
        kitchen_waiting: sum(r => r.kitchen_waiting), low_stock: sum(r => r.low_stock),
        week: weekDays.map((d, i) => ({ date: d, sales: sum(r => r.week[i].sales) }))
      };
      totals.change_pct = totals.yesterday_sales > 0 ? Math.round(((totals.sales - totals.yesterday_sales) / totals.yesterday_sales) * 1000) / 10 : null;
      res.json({ success: true, date: day, today, time_zone: timeZone, currency: cafe.currency || '₹', branches: rows, totals, generated_at: new Date().toISOString() });
    } catch (err) {
      console.error('branches-live error:', err);
      res.status(500).json({ error: 'Could not build the branch dashboard' });
    }
  });
}

module.exports = { setupOwnerLiveRoutes, _internal: { utcRange, localDay, tzOffsetMinutes } };
