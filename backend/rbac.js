'use strict';

/**
 * FoodFlow — roles and permissions from the database (Phase 1, task 1.3).
 *
 * permissionsFor(cafeId, roleKey) -> Set of permission keys, or null when the role is unknown.
 *   1. the business's own role with that key (cafe_id = business) — lets an owner customise a role
 *   2. the system role (cafe_id NULL)
 * Results are cached per (business, role) for a short time; every write through this module clears the cache.
 * security.hasPermission() falls back to its hard-coded matrix only if these tables are missing.
 */

const CACHE_MS = 30 * 1000;

function createRbac(db) {
  const raw = (sql) => (db.__rawPrepare ? db.__rawPrepare(sql) : db.prepare(sql));
  const cache = new Map();
  let ready = null;

  function tablesReady() {
    if (ready === true) return true;
    try {
      ready = !!raw("SELECT 1 FROM sqlite_master WHERE type='table' AND name='role_permissions'").get();
    } catch (_) { ready = false; }
    return ready;
  }

  function findRole(cafeId, key) {
    const k = String(key || '').toLowerCase();
    if (!k) return null;
    if (cafeId) {
      const own = raw('SELECT * FROM roles WHERE cafe_id = ? AND key = ?').get(String(cafeId), k);
      if (own) return own;
    }
    return raw('SELECT * FROM roles WHERE cafe_id IS NULL AND key = ?').get(k) || null;
  }

  function permissionsFor(cafeId, roleKey) {
    if (!tablesReady()) return null;
    const ck = `${cafeId || ''}|${String(roleKey || '').toLowerCase()}`;
    const hit = cache.get(ck);
    if (hit && hit.at > Date.now() - CACHE_MS) return hit.perms;
    const role = findRole(cafeId, roleKey);
    const perms = role ? new Set(raw('SELECT permission_key FROM role_permissions WHERE role_id = ?').all(role.id).map(r => r.permission_key)) : null;
    cache.set(ck, { at: Date.now(), perms });
    return perms;
  }

  function invalidate() { cache.clear(); }

  function catalog() {
    return raw('SELECT key, module, description, platform_only FROM permissions ORDER BY module, key').all();
  }

  function rolesFor(cafeId) {
    const rows = raw(`SELECT r.*, (SELECT GROUP_CONCAT(permission_key, ',') FROM role_permissions rp WHERE rp.role_id = r.id) AS perms
      FROM roles r WHERE r.cafe_id IS NULL OR r.cafe_id = ? ORDER BY r.is_system DESC, r.name`).all(String(cafeId));
    const own = new Set(rows.filter(r => r.cafe_id).map(r => r.key));
    return rows.map(r => ({
      id: r.id,
      key: r.key,
      name: r.name,
      description: r.description,
      scope: r.scope,
      is_system: !!r.is_system,
      business_role: !!r.cafe_id,
      overridden: !r.cafe_id && own.has(r.key),
      permissions: (r.perms || '').split(',').filter(Boolean).sort()
    }));
  }

  /** A role key can be given to a team member of this business. */
  function isAssignable(cafeId, key) {
    const k = String(key || '').toLowerCase();
    if (!k || k === 'superadmin') return false;
    if (!tablesReady()) return null; // caller falls back to the hard-coded list
    return !!findRole(cafeId, k);
  }

  return { permissionsFor, invalidate, catalog, rolesFor, findRole, isAssignable, tablesReady, resetReady: () => { ready = null; } };
}

module.exports = { createRbac };
