'use strict';

/**
 * FoodFlow — memberships (Phase 1, task 1.4).
 *
 * A membership says: this person belongs to this business, with this role, in these branches.
 *   - sign-in accounts (`users`, email + password) can belong to several businesses
 *   - staff records (`staff`, phone + PIN) belong to the business that created them
 * Sign-in reads the role from the membership; `users.role` / `staff.role` are kept in step for older code.
 * A membership that is suspended or removed stops sign-in to that business and its open sessions.
 *
 * All queries here name cafe_id explicitly (or run outside a request) and use the unscoped prepare, because
 * "which businesses does this person belong to" is a question across businesses by nature.
 * Until migration 003 has run, every function returns null and callers keep their old behaviour.
 */

const { staffRoleKey } = require('./migrations/003_memberships');

const byDb = new WeakMap();

function forDb(db) {
  if (!byDb.has(db)) byDb.set(db, createMemberships(db));
  return byDb.get(db);
}

function createMemberships(db) {
  const raw = (sql) => (db.__rawPrepare ? db.__rawPrepare(sql) : db.prepare(sql));
  let ready = null;

  function tablesReady() {
    if (ready === true) return true;
    try { ready = !!raw("SELECT 1 FROM sqlite_master WHERE type='table' AND name='memberships'").get(); } catch (_) { ready = false; }
    return ready;
  }

  function branchesOf(membershipId) {
    return raw('SELECT branch_id FROM membership_branches WHERE membership_id = ? ORDER BY branch_id').all(membershipId).map(r => r.branch_id);
  }

  function withBranches(m) {
    if (!m) return null;
    return { ...m, branch_ids: m.all_branches ? [] : branchesOf(m.id) };
  }

  function forUser(cafeId, userId) {
    if (!tablesReady() || !cafeId || !userId) return null;
    return withBranches(raw('SELECT * FROM memberships WHERE cafe_id = ? AND user_id = ?').get(String(cafeId), Number(userId)));
  }

  function forStaff(cafeId, staffId) {
    if (!tablesReady() || !cafeId || !staffId) return null;
    return withBranches(raw('SELECT * FROM memberships WHERE cafe_id = ? AND staff_id = ?').get(String(cafeId), Number(staffId)));
  }

  function validBranch(cafeId, branchId) {
    if (!branchId) return null;
    try {
      const b = raw('SELECT id FROM branches WHERE id = ? AND cafe_id = ?').get(Number(branchId), String(cafeId));
      return b ? b.id : null;
    } catch (_) { return null; }
  }

  function setBranches(membershipId, cafeId, branchIds) {
    const ids = (branchIds || []).map(b => validBranch(cafeId, b)).filter(Boolean);
    raw('DELETE FROM membership_branches WHERE membership_id = ?').run(membershipId);
    const ins = raw('INSERT OR IGNORE INTO membership_branches (membership_id, branch_id) VALUES (?, ?)');
    for (const b of ids) ins.run(membershipId, b);
    raw("UPDATE memberships SET all_branches = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(ids.length ? 0 : 1, membershipId);
  }

  /** Create or update the membership of a sign-in account in a business. branchId null = all branches. */
  function upsertUser(cafeId, userId, roleKey, { branchId, status = 'active', invitedBy = null, keepBranches = false } = {}) {
    if (!tablesReady()) return null;
    const role = String(roleKey || 'staff').toLowerCase();
    const run = db.transaction(() => {
      let m = raw('SELECT * FROM memberships WHERE cafe_id = ? AND user_id = ?').get(String(cafeId), Number(userId));
      if (m) {
        raw('UPDATE memberships SET role_key = ?, status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(role, status, m.id);
      } else {
        const info = raw('INSERT INTO memberships (cafe_id, user_id, role_key, status, invited_by) VALUES (?, ?, ?, ?, ?)')
          .run(String(cafeId), Number(userId), role, status, invitedBy);
        m = { id: info.lastInsertRowid };
      }
      if (!keepBranches) setBranches(m.id, cafeId, branchId ? [branchId] : []);
      return m.id;
    });
    run();
    return forUser(cafeId, userId);
  }

  /** The membership a sign-in account uses in its home business (users.cafe_id); created if missing. */
  function ensureForUser(userRow) {
    if (!tablesReady() || !userRow || !userRow.cafe_id) return null;
    if (String(userRow.role || '').toLowerCase() === 'superadmin') return null;
    const have = forUser(userRow.cafe_id, userRow.id);
    if (have) return have;
    try {
      if (!raw('SELECT 1 FROM cafes WHERE id = ?').get(userRow.cafe_id)) return null;
      let branchId = userRow.branch_id;
      if (branchId === undefined) {
        try { branchId = (raw('SELECT branch_id FROM users WHERE id = ?').get(Number(userRow.id)) || {}).branch_id; } catch (_) { branchId = null; }
      }
      return upsertUser(userRow.cafe_id, userRow.id, userRow.role, { branchId: branchId || null });
    } catch (_) { return null; }
  }

  /** Bring a staff record's membership in line with the staff row (role, active/inactive, branch). */
  function syncStaff(staffId) {
    if (!tablesReady() || !staffId) return null;
    const s = raw('SELECT * FROM staff WHERE id = ?').get(Number(staffId));
    if (!s || !s.cafe_id) return null;
    try {
      if (!raw('SELECT 1 FROM cafes WHERE id = ?').get(s.cafe_id)) return null;
      const role = staffRoleKey(s.role);
      const status = String(s.status || 'active').toLowerCase() === 'active' ? 'active' : 'suspended';
      const run = db.transaction(() => {
        let m = raw('SELECT * FROM memberships WHERE cafe_id = ? AND staff_id = ?').get(s.cafe_id, s.id);
        if (m) {
          raw('UPDATE memberships SET role_key = ?, status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(role, m.status === 'removed' ? 'removed' : status, m.id);
        } else {
          m = { id: raw('INSERT INTO memberships (cafe_id, staff_id, role_key, status) VALUES (?, ?, ?, ?)').run(s.cafe_id, s.id, role, status).lastInsertRowid };
        }
        if (Object.prototype.hasOwnProperty.call(s, 'branch_id')) setBranches(m.id, s.cafe_id, s.branch_id ? [s.branch_id] : []);
      });
      run();
      return forStaff(s.cafe_id, s.id);
    } catch (_) { return null; }
  }

  /** Active memberships of a sign-in account, with business names, for the business switcher. */
  function listForUser(userId) {
    if (!tablesReady() || !userId) return [];
    return raw(`SELECT m.id AS membership_id, m.cafe_id, m.role_key, m.all_branches, c.name AS cafe_name, c.status AS cafe_status
      FROM memberships m JOIN cafes c ON c.id = m.cafe_id
      WHERE m.user_id = ? AND m.status = 'active' AND COALESCE(c.status, 'active') NOT IN ('suspended', 'archived', 'deleted')
      ORDER BY c.name`).all(Number(userId));
  }

  function setStatus(membershipId, status) {
    raw('UPDATE memberships SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(status, membershipId);
  }

  /**
   * Sign out a sign-in account (not a staff PIN session that happens to share the number) from one business.
   * Staff PIN sessions carry kind 'staff' in their session record.
   */
  function revokeUserSessions(cafeId, userId) {
    return raw(`UPDATE auth_sessions SET revoked_at = ? WHERE user_id = ? AND cafe_id = ? AND revoked_at IS NULL
      AND COALESCE(json_extract(user_json, '$.kind'), '') != 'staff'`).run(Date.now(), Number(userId), String(cafeId)).changes;
  }

  function revokeStaffSessions(cafeId, staffId) {
    return raw(`UPDATE auth_sessions SET revoked_at = ? WHERE cafe_id = ? AND revoked_at IS NULL
      AND json_extract(user_json, '$.kind') = 'staff' AND json_extract(user_json, '$.staff_id') = ?`).run(Date.now(), String(cafeId), Number(staffId)).changes;
  }

  return {
    tablesReady, resetReady: () => { ready = null; },
    forUser, forStaff, ensureForUser, upsertUser, syncStaff, listForUser, setStatus, setBranches, branchesOf,
    revokeUserSessions, revokeStaffSessions, staffRoleKey
  };
}

module.exports = { forDb, createMemberships, staffRoleKey };
