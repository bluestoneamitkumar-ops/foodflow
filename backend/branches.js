'use strict';

/**
 * FoodFlow — Phase 6: branches end-to-end.
 *
 * One place that decides WHICH branch a request works on, and how per-branch stock is kept.
 *
 * Branch of a request (req.branch):
 *   - Owner (and Super Admin, and staff with no branch assigned): may pick a branch with the
 *     `X-Branch-Id` header or `?branch_id=` query. Nothing / "all" = all branches (reads);
 *     writes then go to the primary branch.
 *   - Any other signed-in user whose membership lists branches (Phase 1, task 1.5; older sessions:
 *     users.branch_id): locked to those branches. Asking for another branch answers 403.
 *   - Public QR menu: the table's own branch; else a valid `branch_id` in the body; else primary.
 *
 * Existing data: rows written before Phase 6 have branch_id NULL. They belong to the primary
 * branch. Nothing is rewritten in the database; queries treat NULL as primary.
 *
 * Stock: the primary branch keeps using inventory_items.current_stock (so a single-branch
 * business works exactly as before). Every other branch keeps its own count in branch_stock.
 */

const { asRepo } = require('./db/repo');

const OWNER_ROLES = new Set(['owner', 'superadmin']);

function ensureBranchSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS branch_stock (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      cafe_id TEXT NOT NULL,
      branch_id INTEGER NOT NULL,
      inventory_item_id INTEGER NOT NULL,
      current_stock REAL NOT NULL DEFAULT 0,
      min_stock REAL,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(cafe_id, branch_id, inventory_item_id)
    );
    CREATE TABLE IF NOT EXISTS stock_transfers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      cafe_id TEXT NOT NULL,
      inventory_item_id INTEGER NOT NULL,
      from_branch_id INTEGER NOT NULL,
      to_branch_id INTEGER NOT NULL,
      quantity REAL NOT NULL,
      notes TEXT,
      created_by INTEGER,
      created_by_name TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
  `);
  for (const sql of [
    'ALTER TABLE stock_movements ADD COLUMN branch_id INTEGER',
    'ALTER TABLE purchase_orders ADD COLUMN branch_id INTEGER',
    'ALTER TABLE kitchen_tickets ADD COLUMN branch_id INTEGER',
    'CREATE INDEX IF NOT EXISTS idx_orders_cafe_branch ON orders(cafe_id, branch_id)',
    'CREATE INDEX IF NOT EXISTS idx_branch_stock_item ON branch_stock(cafe_id, inventory_item_id)'
  ]) {
    try { db.exec(sql); } catch (_) { }
  }
}

function createBranchService(dbHandle) {
  const db = dbHandle;               // raw SQLite handle: used only by the TEMPORARY sync helpers below
  const q = asRepo(dbHandle);        // engine-neutral access for everything else (Phase 7b)

  // ───────── Async, engine-neutral (Phase 7b) ─────────

  async function listActive(cafeId) {
    try {
      return await q.all("SELECT * FROM branches WHERE cafe_id = ? AND status = 'active' ORDER BY is_primary DESC, id ASC", [cafeId]);
    } catch (_) { return []; }
  }

  async function primaryId(cafeId, t) {
    try {
      const row = await (t || q).get("SELECT id FROM branches WHERE cafe_id = ? AND status != 'deleted' ORDER BY is_primary DESC, id ASC LIMIT 1", [cafeId]);
      return row ? row.id : null;
    } catch (_) { return null; }
  }

  async function getActiveBranch(cafeId, id) {
    const n = Number(id);
    if (!Number.isInteger(n) || n <= 0) return null;
    try {
      return (await q.get("SELECT * FROM branches WHERE id = ? AND cafe_id = ? AND status = 'active'", [n, cafeId])) || null;
    } catch (_) { return null; }
  }

  /**
   * Which branches a signed-in user may work in (Phase 1, task 1.5).
   *   { full: true }              every branch (owner, Super Admin, membership with all branches)
   *   { full: false, ids: [..] }  only these active branches of this business
   *   { denied: true }            the membership was paused or removed (session no longer valid)
   * Source: the membership named in the session. Older sessions without one fall back to users.branch_id
   * (email accounts only; a staff PIN session never reads a users row that happens to share its number).
   */
  async function accessFor(user, cafeId) {
    if (!user || user.is_super_admin || user.platform_admin_id) return { full: true };
    const role = String(user.role || '').toLowerCase();
    if (OWNER_ROLES.has(role)) return { full: true };
    if (user.membership_id) {
      let m = null;
      try { m = await q.get('SELECT id, cafe_id, status, all_branches FROM memberships WHERE id = ?', [Number(user.membership_id)]); } catch (_) { m = null; }
      if (m && m.cafe_id === cafeId) {
        if (m.status !== 'active') return { denied: true };
        if (m.all_branches) return { full: true };
        let rows = [];
        try {
          rows = await q.all(`SELECT mb.branch_id FROM membership_branches mb
            JOIN branches b ON b.id = mb.branch_id AND b.cafe_id = ? AND b.status = 'active'
            WHERE mb.membership_id = ? ORDER BY mb.branch_id`, [cafeId, m.id]);
        } catch (_) { rows = []; }
        return { full: false, ids: rows.map(r => Number(r.branch_id)) };
      }
    }
    if (user.kind === 'staff' || user.kind === 'owner_pin') return { full: true };
    try {
      const row = await q.get('SELECT branch_id FROM users WHERE id = ? AND cafe_id = ?', [user.id, cafeId]);
      return row && row.branch_id ? { full: false, ids: [Number(row.branch_id)] } : { full: true };
    } catch (_) { return { full: true }; }
  }

  /** The branch a signed-in user is tied to, or null when they may see every branch (first allowed branch). */
  async function lockedBranchFor(user, cafeId) {
    const a = await accessFor(user, cafeId);
    return (a.full || a.denied || !a.ids.length) ? null : a.ids[0];
  }

  /** Scope of one request. `primary` is the business's primary branch id (looked up once per request). */
  function makeScope(cafeId, branchId, locked, primary = null, allowed = null) {
    const id = branchId ? Number(branchId) : null;
    return {
      cafeId,
      id,                                   // null = all branches
      primaryId: primary,
      isAll: id === null,
      isPrimary: id === null || id === primary,
      locked: Boolean(locked),
      allowed: locked ? (allowed && allowed.length ? allowed.map(Number) : (id ? [id] : [])) : null, // branches a locked user may use
      writeId: id || primary                // where new rows go
    };
  }

  /** Express middleware for /api: sets req.branch. */
  async function middleware(req, res, next) {
    try {
      const cafeId = req.cafeId;
      if (!cafeId) return next();
      const raw = String(req.get?.('x-branch-id') || req.query?.branch_id || '').trim().toLowerCase();
      const wantsAll = raw === '' || raw === 'all' || raw === '0';
      const user = req.authUser || null;
      const access = await accessFor(user, cafeId);
      if (access.denied) {
        return res.status(401).json({ error: 'Your access to this business has been paused or removed.', code: 'MEMBERSHIP_INACTIVE' });
      }
      const primary = await primaryId(cafeId);

      if (!access.full) {
        const allowed = access.ids;
        if (!allowed.length) {
          return res.status(403).json({ error: 'No active branch is assigned to you. Ask the owner to assign one.', code: 'BRANCH_FORBIDDEN' });
        }
        // Phase 1 (1.5): a person may have several branches; "all" means their default branch (the primary one
        // if it is theirs), and asking for a branch outside their list answers 403.
        let current = allowed.includes(primary) ? primary : allowed[0];
        if (!wantsAll) {
          if (!allowed.includes(Number(raw))) {
            return res.status(403).json({ error: 'You can only work in your own branch.', code: 'BRANCH_FORBIDDEN' });
          }
          current = Number(raw);
        }
        req.branch = makeScope(cafeId, current, true, primary, allowed);
        const fullPath = `${req.baseUrl || ''}${req.path || ''}`;
        if (fullPath.startsWith('/api/branches') && req.method.toUpperCase() !== 'GET') {
          return res.status(403).json({ error: 'Only the owner can add or change branches.', code: 'BRANCH_FORBIDDEN' });
        }
        // A branch-locked user may not open/change a single row of a branch outside their list by its id.
        const rowBranch = await branchOfAddressedRow(cafeId, fullPath);
        if (rowBranch !== undefined && !rowInAllowed(req.branch, rowBranch)) {
          return res.status(404).json({ error: 'Not found in your branch', code: 'BRANCH_FORBIDDEN' });
        }
        return next();
      }
      if (wantsAll) {
        req.branch = makeScope(cafeId, null, false, primary);
        return next();
      }
      const br = await getActiveBranch(cafeId, raw);
      if (!br) return res.status(404).json({ error: 'Branch not found for this business', code: 'BRANCH_NOT_FOUND' });
      req.branch = makeScope(cafeId, br.id, false, primary);
      return next();
    } catch (err) {
      return next(err);
    }
  }

  // Routes that address one row by id: /api/<prefix>/<id>[/...]
  const ROW_ROUTES = [
    { re: /^\/api\/orders\/(\d+)(?:\/|$)/, sql: 'SELECT branch_id FROM orders WHERE id = ? AND cafe_id = ?' },
    { re: /^\/api\/tables\/(\d+)(?:\/|$)/, sql: 'SELECT branch_id FROM tables WHERE id = ? AND cafe_id = ?' },
    { re: /^\/api\/expenses\/(\d+)(?:\/|$)/, sql: 'SELECT branch_id FROM expenses WHERE id = ? AND cafe_id = ?' },
    { re: /^\/api\/kitchen\/(\d+)(?:\/|$)/, sql: 'SELECT o.branch_id FROM kitchen_tickets kt JOIN orders o ON o.id = kt.order_id WHERE kt.id = ? AND kt.cafe_id = ?' },
    { re: /^\/api\/purchase-orders\/(\d+)(?:\/|$)/, sql: 'SELECT branch_id FROM purchase_orders WHERE id = ? AND cafe_id = ?' }
  ];

  /** branch_id (may be null) of the row the path addresses; undefined when the path addresses none / row missing. */
  async function branchOfAddressedRow(cafeId, path) {
    for (const r of ROW_ROUTES) {
      const m = r.re.exec(path);
      if (!m) continue;
      try {
        const row = await q.get(r.sql, [Number(m[1]), cafeId]);
        return row ? (row.branch_id ?? null) : undefined;
      } catch (_) { return undefined; }
    }
    return undefined;
  }

  /** Scope for code paths without the middleware (jobs, tests). Pure: no DB read. */
  function scopeFor(req) {
    return req.branch || makeScope(req.cafeId, null, false, null);
  }

  /**
   * SQL condition for a branch_id column. All branches -> no condition.
   * Primary branch -> its own rows plus pre-Phase-6 rows (NULL). Pure: no DB read.
   */
  function where(scope, col = 'branch_id') {
    if (!scope || scope.isAll) return { sql: '', params: [] };
    if (scope.id === scope.primaryId) return { sql: ` AND (${col} = ? OR ${col} IS NULL)`, params: [scope.id] };
    return { sql: ` AND ${col} = ?`, params: [scope.id] };
  }

  /** Does a row's branch_id belong to the scope? Pure. */
  function rowInScope(scope, rowBranchId) {
    if (!scope || scope.isAll) return true;
    const rb = rowBranchId ? Number(rowBranchId) : scope.primaryId;
    return rb === scope.id;
  }

  /** Does a row's branch belong to any branch the (locked) user may use? Pure. */
  function rowInAllowed(scope, rowBranchId) {
    if (!scope || !scope.locked) return rowInScope(scope, rowBranchId);
    const rb = rowBranchId ? Number(rowBranchId) : scope.primaryId;
    return (scope.allowed || [scope.id]).includes(rb);
  }

  /**
   * Branch a NEW row (order, table, expense...) is written to.
   * A table's own branch wins; a locked user can only write to their branch; a requested
   * branch_id must be an active branch of the same business. Throws { status, message }.
   */
  async function resolveWriteBranch(req, { requested = null, tableId = null } = {}) {
    const cafeId = req.cafeId;
    const scope = scopeFor(req);
    const fail = (status, message) => { const e = new Error(message); e.statusCode = status; throw e; };
    let reqId = null;
    if (requested !== null && requested !== undefined && String(requested).trim() !== '' && String(requested).toLowerCase() !== 'all') {
      const br = await getActiveBranch(cafeId, requested);
      if (!br) fail(400, 'Branch not found for this business');
      reqId = br.id;
    }
    let tableBranch = null;
    if (tableId) {
      const t = await q.get('SELECT id, branch_id FROM tables WHERE id = ? AND cafe_id = ?', [tableId, cafeId]);
      if (t) tableBranch = t.branch_id ? Number(t.branch_id) : scope.primaryId;
    }
    if (scope.locked) {
      const allowed = scope.allowed && scope.allowed.length ? scope.allowed : [scope.id];
      if (reqId && !allowed.includes(reqId)) fail(403, 'You can only work in your own branch.');
      if (tableBranch && !allowed.includes(tableBranch)) fail(403, 'This table belongs to another branch.');
      if (tableBranch && reqId && reqId !== tableBranch) fail(400, 'This table belongs to another branch.');
      return tableBranch || reqId || scope.id;
    }
    if (tableBranch) {
      if (reqId && reqId !== tableBranch) fail(400, 'This table belongs to another branch.');
      return tableBranch;
    }
    if (reqId) return reqId;
    if (!scope.isAll) return scope.id;
    return scope.primaryId;
  }

  // ── Stock (async) ──
  async function isPrimaryBranch(cafeId, branchId, t) {
    return !branchId || Number(branchId) === await primaryId(cafeId, t);
  }

  async function getStock(cafeId, branchId, itemId, t) {
    if (await isPrimaryBranch(cafeId, branchId, t)) {
      const r = await (t || q).get('SELECT current_stock FROM inventory_items WHERE id = ? AND cafe_id = ?', [itemId, cafeId]);
      return r ? Number(r.current_stock || 0) : 0;
    }
    const r = await (t || q).get('SELECT current_stock FROM branch_stock WHERE cafe_id = ? AND branch_id = ? AND inventory_item_id = ?', [cafeId, branchId, itemId]);
    return r ? Number(r.current_stock || 0) : 0;
  }

  async function setStock(cafeId, branchId, itemId, value, t) {
    const v = Math.max(0, Math.round(Number(value || 0) * 10000) / 10000);
    if (await isPrimaryBranch(cafeId, branchId, t)) {
      await (t || q).run('UPDATE inventory_items SET current_stock = ? WHERE id = ? AND cafe_id = ?', [v, itemId, cafeId]);
      return v;
    }
    await (t || q).run(`
      INSERT INTO branch_stock (cafe_id, branch_id, inventory_item_id, current_stock, updated_at)
      VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(cafe_id, branch_id, inventory_item_id) DO UPDATE SET current_stock = excluded.current_stock, updated_at = CURRENT_TIMESTAMP
    `, [cafeId, Number(branchId), itemId, v]);
    return v;
  }

  /** Adds delta (negative = take out); never below zero. Returns { before, after }. */
  async function addStock(cafeId, branchId, itemId, delta, t) {
    const before = await getStock(cafeId, branchId, itemId, t);
    const after = await setStock(cafeId, branchId, itemId, before + Number(delta || 0), t);
    return { before, after };
  }

  async function getMinStock(cafeId, branchId, item) {
    if (await isPrimaryBranch(cafeId, branchId)) return Number(item.min_stock || 0);
    const r = await q.get('SELECT min_stock FROM branch_stock WHERE cafe_id = ? AND branch_id = ? AND inventory_item_id = ?', [cafeId, branchId, item.id]);
    return r && r.min_stock !== null && r.min_stock !== undefined ? Number(r.min_stock) : Number(item.min_stock || 0);
  }

  async function setMinStock(cafeId, branchId, itemId, value) {
    await q.run(`
      INSERT INTO branch_stock (cafe_id, branch_id, inventory_item_id, current_stock, min_stock, updated_at)
      VALUES (?, ?, ?, 0, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(cafe_id, branch_id, inventory_item_id) DO UPDATE SET min_stock = excluded.min_stock, updated_at = CURRENT_TIMESTAMP
    `, [cafeId, Number(branchId), itemId, Number(value || 0)]);
  }

  /**
   * Inventory rows as one branch sees them: current_stock/min_stock replaced with that branch's own.
   * For "all branches" current_stock is the total over every active branch (branch_stocks lists each).
   */
  async function overlayInventory(cafeId, scope, rows) {
    if (!rows.length) return rows;
    if (scope.isPrimary && !scope.isAll) return rows.map(r => ({ ...r, branch_id: scope.primaryId }));
    if (!scope.isAll) {
      const map = new Map((await q.all('SELECT inventory_item_id, current_stock, min_stock FROM branch_stock WHERE cafe_id = ? AND branch_id = ?', [cafeId, scope.id]))
        .map(r => [r.inventory_item_id, r]));
      return rows.map(r => {
        const bs = map.get(r.id);
        return {
          ...r,
          branch_id: scope.id,
          current_stock: bs ? Number(bs.current_stock || 0) : 0,
          min_stock: bs && bs.min_stock !== null && bs.min_stock !== undefined ? Number(bs.min_stock) : r.min_stock
        };
      });
    }
    const branches = await listActive(cafeId);
    if (branches.length <= 1) return rows;
    const others = await q.all(`
      SELECT bs.inventory_item_id, bs.branch_id, bs.current_stock FROM branch_stock bs
      JOIN branches b ON b.id = bs.branch_id AND b.cafe_id = bs.cafe_id AND b.status = 'active'
      WHERE bs.cafe_id = ?`, [cafeId]);
    const byItem = new Map();
    for (const o of others) {
      if (!byItem.has(o.inventory_item_id)) byItem.set(o.inventory_item_id, []);
      byItem.get(o.inventory_item_id).push(o);
    }
    return rows.map(r => {
      const list = byItem.get(r.id) || [];
      const branch_stocks = [{ branch_id: scope.primaryId, current_stock: Number(r.current_stock || 0) },
        ...list.map(o => ({ branch_id: o.branch_id, current_stock: Number(o.current_stock || 0) }))];
      const total = branch_stocks.reduce((s, b) => s + b.current_stock, 0);
      return { ...r, primary_stock: r.current_stock, current_stock: Math.round(total * 10000) / 10000, branch_stocks };
    });
  }

  // ───────── TEMPORARY sync helpers (Phase 7b-2b) ─────────
  // Order transactions (insertOrder, updateOrderTx and the recipe deduction) run inside synchronous
  // better-sqlite3 transactions, so they cannot await the async service above. These mirror
  // primaryId/addStock on the SQLite handle only. REMOVE them in the orders PR (Phase 7b-2c), when
  // those transactions move to repo.tx. Keep the logic identical to the async functions above.
  function primaryIdSync(cafeId) {
    try {
      const row = db.prepare("SELECT id FROM branches WHERE cafe_id = ? AND status != 'deleted' ORDER BY is_primary DESC, id ASC LIMIT 1").get(cafeId);
      return row ? row.id : null;
    } catch (_) { return null; }
  }
  function addStockSync(cafeId, branchId, itemId, delta) {
    const primary = !branchId || Number(branchId) === primaryIdSync(cafeId);
    let before;
    if (primary) {
      const r = db.prepare('SELECT current_stock FROM inventory_items WHERE id = ? AND cafe_id = ?').get(itemId, cafeId);
      before = r ? Number(r.current_stock || 0) : 0;
    } else {
      const r = db.prepare('SELECT current_stock FROM branch_stock WHERE cafe_id = ? AND branch_id = ? AND inventory_item_id = ?').get(cafeId, branchId, itemId);
      before = r ? Number(r.current_stock || 0) : 0;
    }
    const v = Math.max(0, Math.round((before + Number(delta || 0)) * 10000) / 10000);
    if (primary) {
      db.prepare('UPDATE inventory_items SET current_stock = ? WHERE id = ? AND cafe_id = ?').run(v, itemId, cafeId);
    } else {
      db.prepare(`
        INSERT INTO branch_stock (cafe_id, branch_id, inventory_item_id, current_stock, updated_at)
        VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)
        ON CONFLICT(cafe_id, branch_id, inventory_item_id) DO UPDATE SET current_stock = excluded.current_stock, updated_at = CURRENT_TIMESTAMP
      `).run(cafeId, Number(branchId), itemId, v);
    }
    return { before, after: v };
  }

  return {
    listActive, primaryId, getActiveBranch, lockedBranchFor, accessFor, makeScope, middleware, scopeFor, where, rowInScope, rowInAllowed, resolveWriteBranch,
    isPrimaryBranch, getStock, setStock, addStock, getMinStock, setMinStock, overlayInventory,
    primaryIdSync, addStockSync
  };
}

module.exports = { ensureBranchSchema, createBranchService, OWNER_ROLES };
