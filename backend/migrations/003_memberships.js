'use strict';

/**
 * Phase 1 task 1.4: memberships — who belongs to which business, with which role, in which branches.
 *
 *   memberships          one row per (business, person). A person is a sign-in account (`users`, email + password)
 *                        or a staff record (`staff`, phone + PIN). Exactly one of user_id / staff_id is set.
 *                        role_key names a role from `roles` (system role, or the business's own copy).
 *                        status: active | suspended | removed. all_branches = 1 means every branch.
 *   membership_branches  the branches of a membership when all_branches = 0
 *
 * Backfill (keeps today's behaviour exactly):
 *   - every `users` row with a business (cafe_id) and a role other than superadmin -> membership with the same role;
 *     users.branch_id set -> that one branch, else all branches
 *   - every `staff` row with a business -> membership; role_key is the staff role exactly as PIN sign-in reads it
 *     today (trimmed, lower case, spaces -> _), so "Waiter" -> waiter and "Delivery Rider" -> delivery_rider.
 *     A role that matches no row in `roles` keeps working exactly as today (no permissions); the migration report
 *     lists them so the owner can map them to a role later. Inactive staff -> suspended.
 * The owner's phone + PIN sign-in is the business itself and needs no membership.
 * `users` and `staff` keep their columns; later code keeps them in step (backend/memberships.js).
 */

function cols(db, table) {
  try { return new Set(db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name)); } catch (_) { return new Set(); }
}

function staffRoleKey(role) {
  return String(role || 'staff').trim().toLowerCase().replace(/\s+/g, '_') || 'staff';
}

module.exports = {
  id: '003_memberships',
  description: 'Memberships (users and staff per business, with role and branches), backfilled from users and staff',
  staffRoleKey,
  up(db) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS memberships (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        cafe_id TEXT NOT NULL REFERENCES cafes(id),
        user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
        staff_id INTEGER REFERENCES staff(id) ON DELETE CASCADE,
        role_key TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'removed')),
        all_branches INTEGER NOT NULL DEFAULT 1,
        invited_by INTEGER,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CHECK ((user_id IS NULL) <> (staff_id IS NULL))
      );
      CREATE UNIQUE INDEX IF NOT EXISTS ux_memberships_user ON memberships (cafe_id, user_id) WHERE user_id IS NOT NULL;
      CREATE UNIQUE INDEX IF NOT EXISTS ux_memberships_staff ON memberships (cafe_id, staff_id) WHERE staff_id IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_memberships_user ON memberships (user_id);
      CREATE INDEX IF NOT EXISTS idx_memberships_staff ON memberships (staff_id);
      CREATE TABLE IF NOT EXISTS membership_branches (
        membership_id INTEGER NOT NULL REFERENCES memberships(id) ON DELETE CASCADE,
        branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
        PRIMARY KEY (membership_id, branch_id)
      );
      CREATE INDEX IF NOT EXISTS idx_membership_branches_branch ON membership_branches (branch_id);
    `);

    const hasBranches = !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='branches'").get();
    const branchOk = (cafeId, branchId) => hasBranches && branchId &&
      !!db.prepare('SELECT 1 FROM branches WHERE id = ? AND cafe_id = ?').get(branchId, cafeId);
    const cafeOk = (cafeId) => !!db.prepare('SELECT 1 FROM cafes WHERE id = ?').get(cafeId);
    const insert = db.prepare(`INSERT OR IGNORE INTO memberships (cafe_id, user_id, staff_id, role_key, status, all_branches)
      VALUES (?, ?, ?, ?, ?, ?)`);
    const insBranch = db.prepare('INSERT OR IGNORE INTO membership_branches (membership_id, branch_id) VALUES (?, ?)');

    const uc = cols(db, 'users');
    if (uc.has('cafe_id')) {
      const rows = db.prepare(`SELECT id, cafe_id, role${uc.has('branch_id') ? ', branch_id' : ', NULL AS branch_id'} FROM users
        WHERE cafe_id IS NOT NULL AND cafe_id != '' AND LOWER(COALESCE(role, '')) != 'superadmin'`).all();
      for (const u of rows) {
        if (!cafeOk(u.cafe_id)) continue;
        const one = branchOk(u.cafe_id, u.branch_id);
        const info = insert.run(u.cafe_id, u.id, null, String(u.role || 'staff').toLowerCase(), 'active', one ? 0 : 1);
        if (info.changes && one) insBranch.run(info.lastInsertRowid, u.branch_id);
      }
    }

    const sc = cols(db, 'staff');
    if (sc.has('cafe_id')) {
      const rows = db.prepare(`SELECT id, cafe_id, role, status${sc.has('branch_id') ? ', branch_id' : ', NULL AS branch_id'} FROM staff
        WHERE cafe_id IS NOT NULL AND cafe_id != ''`).all();
      for (const s of rows) {
        if (!cafeOk(s.cafe_id)) continue;
        const one = branchOk(s.cafe_id, s.branch_id);
        const status = String(s.status || 'active').toLowerCase() === 'active' ? 'active' : 'suspended';
        const info = insert.run(s.cafe_id, null, s.id, staffRoleKey(s.role), status, one ? 0 : 1);
        if (info.changes && one) insBranch.run(info.lastInsertRowid, s.branch_id);
      }
    }
  }
};
