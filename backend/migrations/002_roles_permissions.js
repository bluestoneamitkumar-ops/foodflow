'use strict';

/**
 * Phase 1 task 1.3: roles and permissions become data.
 *
 *   permissions       catalog of every permission key the API checks (key, module, description)
 *   roles             system roles (cafe_id NULL, is_system = 1) and a business's own roles (cafe_id = business)
 *                     A business role with the same key as a system role replaces it for that business only.
 *   role_permissions  which permission keys a role has
 *
 * The system roles are seeded EXACTLY from the matrix that was hard-coded in backend/security.js before this
 * migration, so every existing role behaves the same on day one, with two changes from the approved plan:
 *   - `manager` no longer has `backup` (full backups are Super Admin only since task 1.2)
 *   - new roles `branch_manager` and `waiter`
 * The seed is a snapshot written here on purpose: a migration must not change meaning when the code changes.
 */

const PERMISSIONS = [
  ['pos', 'POS', 'Open the POS and dashboard'],
  ['orders', 'Orders', 'All order actions (create, edit, take payments, refunds, cancel)'],
  ['orders:read', 'Orders', 'See orders, tables and reservations'],
  ['orders:write', 'Orders', 'Create orders, manage tables and reservations'],
  ['orders:rider', 'Orders', 'Edit an open order (riders: delivery fields only)'],
  ['orders:payment', 'Orders', 'Take payments and settle bills'],
  ['orders:refund', 'Orders', 'Give refunds'],
  ['orders:cancel', 'Orders', 'Cancel (void) orders'],
  ['kds', 'Kitchen', 'Kitchen display: update kitchen tickets and timers'],
  ['kds:read', 'Kitchen', 'See the kitchen display'],
  ['menu', 'Menu', 'Change menu, categories, add-ons, images'],
  ['menu:read', 'Menu', 'See the menu'],
  ['menu:kitchen', 'Menu', 'Kitchen view of the menu (mark items sold out)'],
  ['categories', 'Menu', 'Change categories'],
  ['categories:read', 'Menu', 'See categories'],
  ['inventory', 'Inventory', 'Change stock, suppliers and purchase orders'],
  ['inventory:read', 'Inventory', 'See stock, suppliers and purchase orders'],
  ['recipes', 'Inventory', 'Change recipes'],
  ['recipes:read', 'Inventory', 'See recipes and costing'],
  ['suppliers', 'Inventory', 'Suppliers (legacy key)'],
  ['purchases', 'Inventory', 'Purchases (legacy key)'],
  ['wastage', 'Inventory', 'Wastage (legacy key)'],
  ['expenses', 'Finance', 'Expenses and cash reconciliation'],
  ['salary', 'Finance', 'Salaries'],
  ['reports', 'Finance', 'Reports and owner dashboards'],
  ['staff', 'Team', 'Change staff records'],
  ['staff:read', 'Team', 'See staff records'],
  ['attendance', 'Team', 'Attendance of everyone'],
  ['attendance:self', 'Team', 'Own attendance'],
  ['users', 'Team', 'Invite team members and change their role or branch'],
  ['roles', 'Team', 'Create and edit roles and their permissions'],
  ['customers', 'Customers', 'Add and change customers'],
  ['customers:read', 'Customers', 'See customers'],
  ['offers', 'Marketing', 'Change offers and combos'],
  ['offers:read', 'Marketing', 'See offers'],
  ['marketing', 'Marketing', 'Campaigns and social marketing'],
  ['feedback', 'Marketing', 'Customer feedback'],
  ['settings', 'Business', 'Business settings, branches, plan and billing'],
  ['themes', 'Business', 'Themes and festival looks'],
  ['whatsapp', 'Business', 'WhatsApp setup and messages'],
  ['whatsapp:dispatch', 'Business', 'Send bills, slips and KOTs on WhatsApp'],
  ['upi', 'Business', 'UPI payment setup and QR'],
  ['passcode', 'Business', 'Manager passcode and approvals'],
  ['audit', 'Business', 'Audit log'],
  ['ai', 'Business', 'AI helpers'],
  ['export', 'Business', 'Download all business data'],
  ['backup', 'Platform', 'Full-database backups (Platform Super Admin only)']
];

const MANAGER = ['pos', 'orders', 'kds', 'menu', 'categories', 'inventory', 'recipes', 'suppliers', 'purchases', 'wastage',
  'expenses', 'staff', 'attendance', 'salary', 'customers', 'offers', 'marketing', 'reports', 'audit', 'settings', 'themes',
  'whatsapp', 'upi', 'passcode', 'ai', 'feedback'];

const ROLES = [
  ['owner', 'Business Owner', 'Everything in the business, all branches', 'business',
    ['pos', 'orders', 'kds', 'menu', 'categories', 'inventory', 'recipes', 'suppliers', 'purchases', 'wastage', 'expenses',
      'staff', 'attendance', 'salary', 'customers', 'offers', 'marketing', 'reports', 'audit', 'settings', 'themes',
      'whatsapp', 'upi', 'backup', 'users', 'passcode', 'ai', 'feedback', 'export', 'roles']],
  ['manager', 'Manager', 'Runs the whole business day to day (all branches)', 'business', MANAGER],
  ['branch_manager', 'Branch Manager', 'Runs the branches assigned to them', 'branch',
    ['pos', 'orders', 'kds', 'menu:read', 'menu:kitchen', 'categories:read', 'inventory', 'recipes:read', 'expenses',
      'staff:read', 'attendance', 'customers', 'offers:read', 'reports', 'audit', 'passcode', 'feedback', 'whatsapp:dispatch', 'upi']],
  ['cashier', 'Cashier', 'Billing, payments and customers', 'branch',
    ['pos', 'orders', 'kds', 'menu:read', 'categories:read', 'customers', 'offers:read', 'upi', 'whatsapp:dispatch', 'feedback']],
  ['waiter', 'Waiter', 'Takes orders and manages tables; no payments, refunds or cancellations', 'branch',
    ['pos', 'orders:read', 'orders:write', 'orders:rider', 'kds:read', 'menu:read', 'categories:read', 'customers',
      'offers:read', 'attendance:self', 'feedback']],
  ['kitchen', 'Kitchen Staff', 'Kitchen display and recipes', 'branch',
    ['kds', 'orders:read', 'menu:read', 'menu:kitchen', 'inventory:read', 'recipes:read']],
  ['inventory', 'Inventory Manager', 'Stock, recipes, suppliers and purchases', 'branch',
    ['inventory', 'recipes', 'suppliers', 'purchases', 'wastage', 'menu:read', 'categories:read']],
  ['accountant', 'Accountant', 'Reports, expenses and salaries', 'business',
    ['reports', 'expenses', 'salary', 'orders:read', 'audit', 'inventory:read', 'staff:read']],
  ['rider', 'Rider', 'Delivery orders only', 'branch', ['orders:read', 'orders:rider']],
  ['staff', 'Staff', 'Basic POS access', 'branch',
    ['pos', 'orders:read', 'kds:read', 'menu:read', 'categories:read', 'attendance:self']],
  ['support', 'Support', 'Read-only help desk', 'business', ['orders:read', 'customers:read', 'menu:read', 'audit']]
];

module.exports = {
  id: '002_roles_permissions',
  description: 'Roles and permissions as data (system roles seeded from the previous hard-coded matrix; + branch_manager, waiter)',
  PERMISSIONS,
  ROLES,
  up(db) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS permissions (
        key TEXT PRIMARY KEY,
        module TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        platform_only INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS roles (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        cafe_id TEXT REFERENCES cafes(id),
        key TEXT NOT NULL,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        scope TEXT NOT NULL DEFAULT 'business' CHECK (scope IN ('business', 'branch')),
        is_system INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE UNIQUE INDEX IF NOT EXISTS ux_roles_cafe_key ON roles (COALESCE(cafe_id, ''), key);
      CREATE INDEX IF NOT EXISTS idx_roles_cafe ON roles (cafe_id);
      CREATE TABLE IF NOT EXISTS role_permissions (
        role_id INTEGER NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
        permission_key TEXT NOT NULL REFERENCES permissions(key),
        PRIMARY KEY (role_id, permission_key)
      );
    `);
    const insPerm = db.prepare('INSERT OR IGNORE INTO permissions (key, module, description, platform_only) VALUES (?, ?, ?, ?)');
    for (const [key, module, description] of PERMISSIONS) insPerm.run(key, module, description, key === 'backup' ? 1 : 0);
    const findRole = db.prepare('SELECT id FROM roles WHERE cafe_id IS NULL AND key = ?');
    const insRole = db.prepare('INSERT INTO roles (cafe_id, key, name, description, scope, is_system) VALUES (NULL, ?, ?, ?, ?, 1)');
    const insRp = db.prepare('INSERT OR IGNORE INTO role_permissions (role_id, permission_key) VALUES (?, ?)');
    for (const [key, name, description, scope, perms] of ROLES) {
      let row = findRole.get(key);
      if (!row) row = { id: insRole.run(key, name, description, scope).lastInsertRowid };
      for (const p of perms) insRp.run(row.id, p);
    }
  }
};
