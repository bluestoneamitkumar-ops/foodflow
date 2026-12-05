'use strict';

/**
 * FoodFlow — role & permission management API (Phase 1, task 1.3).
 *
 *   GET    /api/roles            roles this business can use (system + its own) and the permission catalog
 *   POST   /api/roles            create a business role, or a business copy of a system role (same key)
 *   PUT    /api/roles/:key       change a business role; for a system role key this creates the business copy
 *   DELETE /api/roles/:key       delete a business role (a copied system role falls back to the system version)
 *
 * Access (security.getRequiredPermissionForRequest): read needs 'users', write needs 'roles' (owner by default).
 * Rules:
 *   - the business comes from the session (req.cafeId), never from the body
 *   - 'owner' and 'superadmin' cannot be created, copied or changed by a business
 *   - platform-only permissions (e.g. 'backup') cannot be given to a business role
 *   - someone who is not the owner cannot give a permission they do not have themselves
 *   - a role that team members still hold cannot be deleted unless a system role with that key remains
 *   - every change clears the permission cache and is written to the business's audit log
 */

const KEY_RE = /^[a-z][a-z0-9_]{1,30}$/;
const PROTECTED = new Set(['owner', 'superadmin']);

function registerRolesRoutes(app, db, { rbac, security, auditLog }) {
  const raw = (sql) => (db.__rawPrepare ? db.__rawPrepare(sql) : db.prepare(sql));

  function ready(res) {
    if (rbac.tablesReady()) return true;
    res.status(503).json({ error: 'Roles are not set up on this database yet (migration 002 pending)' });
    return false;
  }

  function actorIsOwner(req) {
    return !!(req.authUser && (req.authUser.is_super_admin || String(req.authUser.role).toLowerCase() === 'owner'));
  }

  /** Returns { perms } or { error } after checking every key against the catalog and the actor's own rights. */
  function checkPermissions(req, list) {
    if (!Array.isArray(list)) return { error: 'permissions must be a list of permission keys' };
    const catalog = new Map(rbac.catalog().map(p => [p.key, p]));
    const perms = [...new Set(list.map(k => String(k || '').trim()).filter(Boolean))];
    for (const k of perms) {
      const p = catalog.get(k);
      if (!p) return { error: `Unknown permission '${k}'` };
      if (p.platform_only) return { error: `Permission '${k}' is for the platform team only` };
      if (!actorIsOwner(req) && !security.hasPermission(req.authUser.role, k, false, req.cafeId)) {
        return { error: `You cannot give a permission you do not have ('${k}')`, status: 403 };
      }
    }
    return { perms };
  }

  function usersHolding(cafeId, key) {
    let n = 0;
    try {
      // Phase 1 (1.4): memberships cover email accounts (including people from other businesses) and staff
      return raw("SELECT COUNT(*) AS n FROM memberships WHERE cafe_id = ? AND role_key = ? AND status != 'removed'").get(cafeId, key).n;
    } catch (_) { /* migration 003 not run yet: count the old columns */ }
    try { n += raw('SELECT COUNT(*) AS n FROM users WHERE cafe_id = ? AND LOWER(role) = ?').get(cafeId, key).n; } catch (_) { }
    try { n += raw("SELECT COUNT(*) AS n FROM staff WHERE cafe_id = ? AND LOWER(role) = ? AND COALESCE(status,'active') != 'deleted'").get(cafeId, key).n; } catch (_) { }
    return n;
  }

  function audit(req, action, key, oldV, newV) {
    try {
      if (typeof auditLog === 'function') {
        auditLog(req.authUser?.id, req.authUser?.name, action, 'role', null, oldV ? JSON.stringify(oldV) : null,
          newV ? JSON.stringify(newV) : null, `${action} role '${key}'`, key);
      }
    } catch (_) { }
  }

  const saveRole = db.transaction((cafeId, key, fields, perms) => {
    const now = new Date().toISOString();
    let role = raw('SELECT * FROM roles WHERE cafe_id = ? AND key = ?').get(cafeId, key);
    if (role) {
      raw('UPDATE roles SET name = ?, description = ?, scope = ?, updated_at = ? WHERE id = ?')
        .run(fields.name, fields.description, fields.scope, now, role.id);
    } else {
      const info = raw(`INSERT INTO roles (cafe_id, key, name, description, scope, is_system, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, 0, ?, ?)`).run(cafeId, key, fields.name, fields.description, fields.scope, now, now);
      role = { id: info.lastInsertRowid };
    }
    raw('DELETE FROM role_permissions WHERE role_id = ?').run(role.id);
    const ins = raw('INSERT INTO role_permissions (role_id, permission_key) VALUES (?, ?)');
    for (const p of perms) ins.run(role.id, p);
    return role.id;
  });

  function view(cafeId, key) {
    return rbac.rolesFor(cafeId).find(r => r.key === key && (r.business_role || !r.overridden)) || null;
  }

  app.get('/api/roles', (req, res) => {
    if (!ready(res)) return;
    const cafeId = req.cafeId;
    if (!cafeId) return res.status(400).json({ error: 'No business selected' });
    res.json({
      success: true,
      roles: rbac.rolesFor(cafeId),
      permissions: rbac.catalog().filter(p => !p.platform_only).map(p => ({ key: p.key, module: p.module, description: p.description }))
    });
  });

  function upsert(req, res, key, creating) {
    if (!ready(res)) return;
    const cafeId = req.cafeId;
    if (!cafeId) return res.status(400).json({ error: 'No business selected' });
    if (!KEY_RE.test(key)) return res.status(400).json({ error: 'Role key: 2-31 lowercase letters, digits or _' });
    if (PROTECTED.has(key)) return res.status(403).json({ error: `The '${key}' role cannot be changed` });

    const own = raw('SELECT * FROM roles WHERE cafe_id = ? AND key = ?').get(cafeId, key);
    const sys = raw('SELECT * FROM roles WHERE cafe_id IS NULL AND key = ?').get(key);
    if (creating && own) return res.status(409).json({ error: 'This business already has that role' });
    if (!creating && !own && !sys) return res.status(404).json({ error: 'Role not found' });

    const body = req.body || {};
    const base = own || sys || {};
    const name = String(body.name ?? base.name ?? '').trim().slice(0, 60);
    if (name.length < 2) return res.status(400).json({ error: 'Role name required' });
    const scope = String(body.scope ?? base.scope ?? 'business');
    if (!['business', 'branch'].includes(scope)) return res.status(400).json({ error: "scope must be 'business' or 'branch'" });
    const description = String(body.description ?? base.description ?? '').trim().slice(0, 200);

    let permList = body.permissions;
    if (permList === undefined && base.id) {
      permList = raw('SELECT permission_key FROM role_permissions WHERE role_id = ?').all(base.id).map(r => r.permission_key);
    }
    const checked = checkPermissions(req, permList || []);
    if (checked.error) return res.status(checked.status || 400).json({ error: checked.error });

    const before = own ? view(cafeId, key) : null;
    saveRole(cafeId, key, { name, description, scope }, checked.perms);
    rbac.invalidate();
    const after = view(cafeId, key);
    audit(req, own ? 'ROLE_UPDATE' : 'ROLE_CREATE', key, before, after);
    res.status(own ? 200 : 201).json({ success: true, role: after });
  }

  app.post('/api/roles', (req, res) => upsert(req, res, String(req.body?.key || '').trim().toLowerCase(), true));
  app.put('/api/roles/:key', (req, res) => upsert(req, res, String(req.params.key || '').trim().toLowerCase(), false));

  app.delete('/api/roles/:key', (req, res) => {
    if (!ready(res)) return;
    const cafeId = req.cafeId;
    const key = String(req.params.key || '').trim().toLowerCase();
    if (!cafeId) return res.status(400).json({ error: 'No business selected' });
    const own = raw('SELECT * FROM roles WHERE cafe_id = ? AND key = ?').get(cafeId, key);
    if (!own) return res.status(404).json({ error: 'This business has no role with that key (system roles cannot be deleted)' });
    const sys = raw('SELECT id FROM roles WHERE cafe_id IS NULL AND key = ?').get(key);
    const holders = usersHolding(cafeId, key);
    if (!sys && holders > 0) return res.status(409).json({ error: `${holders} team member(s) still have this role; give them another role first` });
    const before = view(cafeId, key);
    raw('DELETE FROM roles WHERE id = ?').run(own.id); // role_permissions cascade
    rbac.invalidate();
    audit(req, 'ROLE_DELETE', key, before, null);
    res.json({ success: true, reverted_to_system_role: !!sys });
  });
}

module.exports = { registerRolesRoutes };
