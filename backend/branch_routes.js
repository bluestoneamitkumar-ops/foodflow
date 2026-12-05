'use strict';

/**
 * FoodFlow — Phase 6 routes: branch context for the UI, stock transfers between branches,
 * and a per-branch business summary for owners.
 */

const { asRepo } = require('./db/repo');
const { localDay, utcRange } = require('./owner_live_routes')._internal;

function setupBranchRoutes(app, { db, branchSvc, auditLog, broadcast }) {
  const q = asRepo(db);
  const round2 = (n) => Math.round(Number(n || 0) * 100) / 100;

  // Which branches this user may see / switch between (header branch switcher).
  app.get('/api/branches/context', async (req, res) => {
    const cafeId = req.cafeId;
    const scope = branchSvc.scopeFor(req);
    let branches = (await branchSvc.listActive(cafeId)).map(b => ({
      id: b.id, name: b.name, code: b.code, city: b.city, is_primary: Boolean(b.is_primary)
    }));
    // Phase 1 (1.5): a locked user sees only the branches of their membership, and may switch among them
    const allowed = scope.locked ? (scope.allowed && scope.allowed.length ? scope.allowed : [scope.id]) : null;
    if (allowed) branches = branches.filter(b => allowed.includes(b.id));
    res.json({
      success: true,
      branches,
      primary_branch_id: scope.primaryId,
      current_branch_id: scope.id,
      locked: scope.locked,
      can_switch: branches.length > 1
    });
  });

  // ── Stock transfers ──
  app.get('/api/inventory/transfers', async (req, res) => {
    const cafeId = req.cafeId;
    const scope = branchSvc.scopeFor(req);
    let sql = `
      SELECT st.*, i.name AS item_name, i.unit, bf.name AS from_branch_name, bt.name AS to_branch_name
      FROM stock_transfers st
      JOIN inventory_items i ON i.id = st.inventory_item_id AND i.cafe_id = st.cafe_id
      LEFT JOIN branches bf ON bf.id = st.from_branch_id AND bf.cafe_id = st.cafe_id
      LEFT JOIN branches bt ON bt.id = st.to_branch_id AND bt.cafe_id = st.cafe_id
      WHERE st.cafe_id = ?`;
    const params = [cafeId];
    if (!scope.isAll) { sql += ' AND (st.from_branch_id = ? OR st.to_branch_id = ?)'; params.push(scope.id, scope.id); }
    sql += ' ORDER BY st.id DESC LIMIT 200';
    res.json({ success: true, transfers: await q.all(sql, params) });
  });

  app.post('/api/inventory/transfers', async (req, res) => {
    const cafeId = req.cafeId;
    const scope = branchSvc.scopeFor(req);
    const b = req.body || {};
    const qty = Number(b.quantity);
    if (!Number.isFinite(qty) || qty <= 0) return res.status(400).json({ error: 'Quantity must be more than 0' });
    const item = await q.get('SELECT * FROM inventory_items WHERE id = ? AND cafe_id = ? AND active = 1', [Number(b.inventory_item_id), cafeId]);
    if (!item) return res.status(404).json({ error: 'Stock item not found' });
    const from = await branchSvc.getActiveBranch(cafeId, b.from_branch_id ?? scope.writeId);
    const to = await branchSvc.getActiveBranch(cafeId, b.to_branch_id);
    if (!from || !to) return res.status(400).json({ error: 'Choose two branches of this business' });
    if (from.id === to.id) return res.status(400).json({ error: 'From and To branch must be different' });
    if (scope.locked && from.id !== scope.id) {
      return res.status(403).json({ error: 'You can only send stock out of your own branch.', code: 'BRANCH_FORBIDDEN' });
    }
    const available = await branchSvc.getStock(cafeId, from.id, item.id);
    if (available < qty) {
      return res.status(400).json({ error: `Only ${available} ${item.unit || ''} of ${item.name} in ${from.name}`.trim(), available });
    }
    const actorId = req.authUser?.id || null;
    const actorName = req.authUser?.name || null;
    // One repo transaction: the two stock moves, the transfer row and both movements commit together.
    const result = await q.tx(async (t) => {
      const out = await branchSvc.addStock(cafeId, from.id, item.id, -qty, t);
      const inn = await branchSvc.addStock(cafeId, to.id, item.id, qty, t);
      const info = await t.run(`
        INSERT INTO stock_transfers (cafe_id, inventory_item_id, from_branch_id, to_branch_id, quantity, notes, created_by, created_by_name)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, [cafeId, item.id, from.id, to.id, qty, b.notes ? String(b.notes).slice(0, 300) : null, actorId, actorName]);
      const transferId = info.lastInsertRowid;
      await t.run('INSERT INTO stock_movements (cafe_id, branch_id, inventory_item_id, type, quantity, reason, reference_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [cafeId, from.id, item.id, 'transfer_out', qty, `Transfer to ${to.name}`, `TR-${transferId}`]);
      await t.run('INSERT INTO stock_movements (cafe_id, branch_id, inventory_item_id, type, quantity, reason, reference_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [cafeId, to.id, item.id, 'transfer_in', qty, `Transfer from ${from.name}`, `TR-${transferId}`]);
      return { id: transferId, from_stock: out.after, to_stock: inn.after };
    });
    if (typeof auditLog === 'function') {
      auditLog(actorId, actorName, 'STOCK_TRANSFER', 'inventory', item.id, null,
        { from_branch_id: from.id, to_branch_id: to.id, quantity: qty },
        `Moved ${qty} ${item.unit || ''} ${item.name} from ${from.name} to ${to.name}`, item.name);
    }
    if (typeof broadcast === 'function') broadcast('inventory_adjusted', { cafe_id: cafeId, id: item.id });
    res.status(201).json({ success: true, transfer_id: result.id, from_branch_stock: result.from_stock, to_branch_stock: result.to_stock });
  });

  // ── Per-branch business summary (owner dashboard / reports) ──
  app.get('/api/reports/branch-summary', async (req, res) => {
    const cafeId = req.cafeId;
    const scope = branchSvc.scopeFor(req);
    // Days are the business's own calendar days (cafes.timezone, Asia/Kolkata by default), not UTC days.
    const cafeRow = db.prepare('SELECT timezone FROM cafes WHERE id = ?').get(cafeId) || {};
    const timeZone = cafeRow.timezone || 'Asia/Kolkata';
    const today = localDay(timeZone);
    const start = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.start || '')) ? String(req.query.start) : today;
    const end = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.end || '')) ? String(req.query.end) : today;
    // Bill times are stored in UTC: turn [start day, end day] into a UTC range [from, to).
    const fromUtc = utcRange(start, timeZone)[0];
    const toUtc = utcRange(end, timeZone)[1];
    let branches = await branchSvc.listActive(cafeId);
    const primary = await branchSvc.primaryId(cafeId);
    if (!scope.isAll) branches = branches.filter(b => b.id === scope.id);
    const items = db.prepare('SELECT * FROM inventory_items WHERE cafe_id = ? AND active = 1').all(cafeId);

    const rows = [];
    for (const br of branches) {
      const bScope = branchSvc.makeScope(cafeId, br.id, false, primary);
      const w = branchSvc.where(bScope, 'branch_id');
      const ow = branchSvc.where(bScope, 'o.branch_id');
      const sales = db.prepare(`
        SELECT COUNT(*) AS orders, COALESCE(SUM(total), 0) AS sales,
               COALESCE(SUM(CASE WHEN payment_status = 'paid' THEN total ELSE 0 END), 0) AS paid
        FROM orders WHERE cafe_id = ? AND status != 'voided' AND created_at >= ? AND created_at < ?${w.sql}`)
        .get(cafeId, fromUtc, toUtc, ...w.params);
      const exp = db.prepare(`SELECT COALESCE(SUM(amount), 0) AS s FROM expenses WHERE cafe_id = ? AND date BETWEEN ? AND ?${w.sql}`)
        .get(cafeId, start, end, ...w.params).s;
      const top = db.prepare(`
        SELECT oi.name, SUM(oi.qty) AS qty FROM order_items oi JOIN orders o ON o.id = oi.order_id AND o.cafe_id = oi.cafe_id
        WHERE o.cafe_id = ? AND o.status != 'voided' AND o.created_at >= ? AND o.created_at < ?${ow.sql}
        GROUP BY oi.name ORDER BY qty DESC LIMIT 1`).get(cafeId, fromUtc, toUtc, ...ow.params);
      const stock = await branchSvc.overlayInventory(cafeId, bScope, items);
      const lowStock = stock.filter(r => Number(r.current_stock) <= Number(r.min_stock || 0)).length;
      rows.push({
        branch_id: br.id,
        branch_name: br.name,
        code: br.code,
        is_primary: Boolean(br.is_primary),
        orders: sales.orders,
        sales: round2(sales.sales),
        paid: round2(sales.paid),
        avg_bill: sales.orders ? round2(sales.sales / sales.orders) : 0,
        expenses: round2(exp),
        net: round2(sales.sales - exp),
        top_item: top ? top.name : null,
        low_stock: lowStock
      });
    }
    const totals = rows.reduce((t, r) => ({
      orders: t.orders + r.orders, sales: round2(t.sales + r.sales), expenses: round2(t.expenses + r.expenses), net: round2(t.net + r.net)
    }), { orders: 0, sales: 0, expenses: 0, net: 0 });
    res.json({ success: true, start, end, time_zone: timeZone, branches: rows, totals });
  });
}

module.exports = { setupBranchRoutes };
