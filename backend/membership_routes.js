'use strict';

/**
 * FoodFlow — business switcher for people who work for more than one business (Phase 1, task 1.4).
 *
 *   GET  /api/auth/my-businesses     the businesses the signed-in email account belongs to (active memberships)
 *   POST /api/auth/switch-business   { cafe_id } -> a new session in that business, with the role from that
 *                                    membership. The current session stays valid (the browser replaces its token).
 *
 * Only email accounts (`users`) can belong to several businesses. Staff PIN, rider and owner-PIN sessions
 * belong to one business, so the list has just the current one and switching is refused.
 * Super Admin uses the platform console (and, from task 1.8, reasoned support access) instead.
 *
 * Branch access (task 1.5), permission 'users' (owner by default):
 *   GET /api/memberships                  everyone in this business (email accounts and staff) with role and branches
 *   PUT /api/memberships/:id/branches     { branch_ids: [..] } or { all_branches: true }
 * Branch access is read on every request, so a change applies at once without signing anyone out.
 */

function registerMembershipRoutes(app, db, { security, memberships }) {
  const raw = (sql) => (db.__rawPrepare ? db.__rawPrepare(sql) : db.prepare(sql));
  const isAccount = (u) => !!(u && !u.is_super_admin && u.kind === 'user' && Number(u.id) > 0);

  app.get('/api/auth/my-businesses', (req, res) => {
    const u = req.authUser;
    if (!u) return res.status(401).json({ error: 'Authentication required' });
    const current = req.cafeId || u.cafe_id;
    if (!isAccount(u) || !memberships.tablesReady()) {
      return res.json({ success: true, current_cafe_id: current, can_switch: false, businesses: [{ cafe_id: current, cafe_name: u.cafe_name || current, role: u.role }] });
    }
    const list = memberships.listForUser(u.id).map(m => ({ cafe_id: m.cafe_id, cafe_name: m.cafe_name, role: m.role_key, membership_id: m.membership_id }));
    res.json({ success: true, current_cafe_id: current, can_switch: list.length > 1, businesses: list });
  });

  app.post('/api/auth/switch-business', (req, res) => {
    const u = req.authUser;
    if (!u) return res.status(401).json({ error: 'Authentication required' });
    if (!isAccount(u)) return res.status(400).json({ error: 'This sign-in belongs to one business only' });
    if (!memberships.tablesReady()) return res.status(503).json({ error: 'Business switching is not available yet' });
    const target = String(req.body?.cafe_id || '').trim();
    if (!target) return res.status(400).json({ error: 'cafe_id required' });
    const m = memberships.forUser(target, u.id);
    // Same answer whether the business does not exist or the person is not a member: no probing of other businesses
    if (!m || m.status !== 'active') return res.status(403).json({ error: 'You are not a member of that business' });
    const cafe = raw('SELECT * FROM cafes WHERE id = ?').get(target);
    if (!cafe || ['suspended', 'archived', 'deleted'].includes(cafe.status)) {
      return res.status(403).json({ error: 'That business account is not active' });
    }
    const account = raw('SELECT id, name, email FROM users WHERE id = ?').get(Number(u.id));
    if (!account) return res.status(401).json({ error: 'Account not found' });
    const sess = security.createSessionRecord(db, {
      user: { id: account.id, name: account.name, email: account.email, role: m.role_key, cafe_id: cafe.id, cafe_name: cafe.name, kind: 'user', membership_id: m.id },
      cafe,
      req
    });
    try {
      // Written into the business being entered, so its owner sees who came in
      raw(`INSERT INTO audit_log (cafe_id, actor_id, actor_name, action, entity_type, entity_id, entity_name, old_values, new_values, changes_summary)
        VALUES (?, NULL, ?, 'AUTH_SWITCH_BUSINESS', 'security', ?, ?, NULL, NULL, ?)`)
        .run(cafe.id, account.name || account.email, String(m.id), account.email, `${account.email} switched in from ${req.cafeId || u.cafe_id} as ${m.role_key}`);
    } catch (_) { /* the audit row is best effort; the switch itself is already safe */ }
    res.json({ success: true, token: sess.token, user: sess.user, cafe: sess.cafe, session_id: sess.sessionId });
  });

  app.get('/api/memberships', (req, res) => {
    const cafeId = req.cafeId;
    if (!cafeId) return res.status(400).json({ error: 'No business selected' });
    if (!memberships.tablesReady()) return res.status(503).json({ error: 'Memberships are not set up on this database yet' });
    const rows = raw(`SELECT m.id, m.user_id, m.staff_id, m.role_key, m.status, m.all_branches,
        COALESCE(u.name, s.name) AS name, u.email AS email, COALESCE(u.phone, s.phone) AS phone,
        CASE WHEN m.user_id IS NOT NULL THEN 'account' ELSE 'staff' END AS kind
      FROM memberships m
      LEFT JOIN users u ON u.id = m.user_id
      LEFT JOIN staff s ON s.id = m.staff_id AND s.cafe_id = m.cafe_id
      WHERE m.cafe_id = ? AND m.status != 'removed' ORDER BY kind, name`).all(cafeId);
    res.json({
      success: true,
      memberships: rows.map(r => ({ ...r, all_branches: !!r.all_branches, branch_ids: r.all_branches ? [] : memberships.branchesOf(r.id) }))
    });
  });

  app.put('/api/memberships/:id/branches', (req, res) => {
    const cafeId = req.cafeId;
    if (!cafeId) return res.status(400).json({ error: 'No business selected' });
    if (!memberships.tablesReady()) return res.status(503).json({ error: 'Memberships are not set up on this database yet' });
    const m = raw('SELECT * FROM memberships WHERE id = ? AND cafe_id = ?').get(Number(req.params.id), cafeId);
    if (!m || m.status === 'removed') return res.status(404).json({ error: 'Team member not found' });
    const actorIsOwner = !!(req.authUser && (req.authUser.is_super_admin || String(req.authUser.role).toLowerCase() === 'owner'));
    if (String(m.role_key) === 'owner' && !actorIsOwner) return res.status(403).json({ error: 'Only the business owner can change an owner' });
    const body = req.body || {};
    let ids = [];
    if (!body.all_branches) {
      if (!Array.isArray(body.branch_ids) || !body.branch_ids.length) {
        return res.status(400).json({ error: 'Give branch_ids (a list) or all_branches: true' });
      }
      for (const b of body.branch_ids) {
        const br = raw("SELECT id FROM branches WHERE id = ? AND cafe_id = ? AND status = 'active'").get(Number(b), cafeId);
        if (!br) return res.status(400).json({ error: 'Branch not found for this business' });
        ids.push(br.id);
      }
      ids = [...new Set(ids)];
    }
    const before = { all_branches: !!m.all_branches, branch_ids: m.all_branches ? [] : memberships.branchesOf(m.id) };
    memberships.setBranches(m.id, cafeId, ids);
    // users.branch_id stays in step for an account's home business (older code reads it)
    if (m.user_id) {
      try { raw('UPDATE users SET branch_id = ? WHERE id = ? AND cafe_id = ?').run(ids.length === 1 ? ids[0] : null, m.user_id, cafeId); } catch (_) { }
    }
    const after = { all_branches: !ids.length, branch_ids: ids };
    try {
      raw(`INSERT INTO audit_log (cafe_id, actor_id, actor_name, action, entity_type, entity_id, entity_name, old_values, new_values, changes_summary)
        VALUES (?, NULL, ?, 'MEMBERSHIP_BRANCHES', 'membership', ?, ?, ?, ?, ?)`)
        .run(cafeId, req.authUser?.name || 'Owner', String(m.id), m.role_key, JSON.stringify(before), JSON.stringify(after),
          after.all_branches ? 'Access to all branches' : `Access to branches ${ids.join(', ')}`);
    } catch (_) { }
    res.json({ success: true, membership_id: m.id, ...after });
  });
}

module.exports = { registerMembershipRoutes };
