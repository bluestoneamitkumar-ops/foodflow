const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');
const { AsyncLocalStorage } = require('async_hooks');
const tenantDefaults = require('./tenantDefaults');

const tenantStorage = new AsyncLocalStorage();
function getActiveCafeId(fallback = 'townside') {
  return tenantStorage.getStore()?.cafeId || fallback;
}

const dbName = process.env.CAFE_DB_NAME || 'cafe.db';
// Allow an absolute DB path (e.g. on a tmpfs where the project mount is read-only).
const dbPath = path.isAbsolute(dbName) ? dbName : path.join(__dirname, dbName);
const db = new Database(dbPath);

// WAL journal mode is preferred for performance, but it requires creating
// -shm / -wal sidecar files, which fails on some read-only / FUSE mounts.
// Fall back to MEMORY journal mode (still fully durable within a session) so
// the server can start in every environment.
const requestedJournal = (process.env.CAFE_DB_JOURNAL || 'WAL').toUpperCase();
try {
  const mode = db.pragma(`journal_mode = ${requestedJournal}`);
  const actual = Array.isArray(mode) ? mode[0]?.journal_mode : mode?.journal_mode;
  if (actual) {
    console.log(`[db] journal_mode = ${actual}`);
  } else {
    console.warn('[db] journal_mode set, unexpected response:', JSON.stringify(mode));
  }
} catch (e) {
  console.warn(`[db] ${requestedJournal} journal mode unavailable, falling back to MEMORY:`, e.message);
  try { db.pragma('journal_mode = MEMORY'); } catch (_) {}
}
db.pragma('foreign_keys = ON');

// FoodFlow: INSERTs that forget cafe_id are stamped with the current request's tenant instead of
// silently falling back to the 'townside' column default (see tenantGuard.js).
require('./tenantGuard').installTenantGuard(db, getActiveCafeId, {
  // Tenant of the current HTTP request; null outside requests and for Super Admin platform endpoints
  getScopedCafeId: () => { const st = tenantStorage.getStore(); return st && !st.unscoped && st.cafeId ? st.cafeId : null; },
  log: (m) => console.warn(m)
});

function init() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      email TEXT UNIQUE NOT NULL,
      password TEXT NOT NULL,
      role TEXT DEFAULT 'staff',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS categories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      slug TEXT UNIQUE NOT NULL,
      color TEXT DEFAULT '#f5c842',
      icon TEXT DEFAULT '🍽️',
      active INTEGER DEFAULT 1,
      sort_order INTEGER DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS menu_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      category_id INTEGER,
      name TEXT NOT NULL,
      description TEXT,
      price REAL NOT NULL DEFAULT 0,
      cost REAL NOT NULL DEFAULT 0,
      prep_time INTEGER DEFAULT 10,
      veg INTEGER DEFAULT 1,
      available INTEGER DEFAULT 1,
      image TEXT,
      featured INTEGER DEFAULT 0,
      sort_order INTEGER DEFAULT 0,
      kitchen_display INTEGER DEFAULT 1,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (category_id) REFERENCES categories(id)
    );

    CREATE TABLE IF NOT EXISTS inventory_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      unit TEXT DEFAULT 'pcs',
      current_stock REAL NOT NULL DEFAULT 0,
      min_stock REAL NOT NULL DEFAULT 0,
      cost_per_unit REAL NOT NULL DEFAULT 0,
      supplier TEXT,
      supplier_id INTEGER,
      active INTEGER DEFAULT 1,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS recipes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      menu_item_id INTEGER UNIQUE NOT NULL,
      yield_qty REAL DEFAULT 1,
      notes TEXT,
      FOREIGN KEY (menu_item_id) REFERENCES menu_items(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS recipe_ingredients (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      recipe_id INTEGER NOT NULL,
      inventory_item_id INTEGER NOT NULL,
      quantity REAL NOT NULL DEFAULT 0,
      FOREIGN KEY (recipe_id) REFERENCES recipes(id) ON DELETE CASCADE,
      FOREIGN KEY (inventory_item_id) REFERENCES inventory_items(id)
    );

    CREATE TABLE IF NOT EXISTS tables (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      table_number TEXT NOT NULL UNIQUE,
      capacity INTEGER DEFAULT 4,
      status TEXT DEFAULT 'free',
      current_order_id INTEGER,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS reservations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      cafe_id TEXT DEFAULT 'townside',
      customer_id INTEGER,
      name TEXT NOT NULL,
      phone TEXT,
      guests INTEGER DEFAULT 2,
      reservation_date TEXT NOT NULL,
      reservation_time TEXT NOT NULL,
      seating_preference TEXT DEFAULT 'any',
      notes TEXT,
      table_id INTEGER,
      status TEXT DEFAULT 'pending',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (customer_id) REFERENCES customers(id),
      FOREIGN KEY (table_id) REFERENCES tables(id)
    );

    CREATE TABLE IF NOT EXISTS settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      cafe_name TEXT DEFAULT 'Townside Cafe',
      cafe_address TEXT,
      cafe_phone TEXT,
      cafe_email TEXT,
      gst_number TEXT,
      tax_rate REAL DEFAULT 0,
      service_charge REAL DEFAULT 0,
      upi_id TEXT,
      upi_qr_image TEXT,
      currency_symbol TEXT DEFAULT '₹',
      receipt_footer TEXT,
      backup_path TEXT,
      auto_backup INTEGER DEFAULT 0,
      backup_retention_days INTEGER DEFAULT 30,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_number TEXT UNIQUE NOT NULL,
      type TEXT DEFAULT 'dine_in',
      table_id INTEGER,
      customer_name TEXT,
      customer_phone TEXT,
      customer_id INTEGER,
      subtotal REAL DEFAULT 0,
      tax REAL DEFAULT 0,
      discount REAL DEFAULT 0,
      total REAL DEFAULT 0,
      payment_status TEXT DEFAULT 'unpaid',
      payment_method TEXT,
      payment_details TEXT,
      amount_paid REAL DEFAULT 0,
      amount_due REAL DEFAULT 0,
      kitchen_status TEXT DEFAULT 'pending',
      prep_started_at TEXT,
      estimated_prep_time INTEGER DEFAULT 15,
      status TEXT DEFAULT 'active',
      staff_id INTEGER,
      notes TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (table_id) REFERENCES tables(id),
      FOREIGN KEY (staff_id) REFERENCES staff(id),
      FOREIGN KEY (customer_id) REFERENCES customers(id)
    );

    CREATE TABLE IF NOT EXISTS order_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id INTEGER NOT NULL,
      menu_item_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      qty REAL NOT NULL DEFAULT 1,
      unit_price REAL NOT NULL DEFAULT 0,
      line_total REAL NOT NULL DEFAULT 0,
      kitchen_status TEXT DEFAULT 'pending',
      kitchen_printed INTEGER DEFAULT 0,
      notes TEXT,
      FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE,
      FOREIGN KEY (menu_item_id) REFERENCES menu_items(id)
    );

    CREATE TABLE IF NOT EXISTS payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id INTEGER NOT NULL,
      amount REAL NOT NULL DEFAULT 0,
      method TEXT NOT NULL,
      reference TEXT,
      notes TEXT,
      recorded_by INTEGER,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (order_id) REFERENCES orders(id),
      FOREIGN KEY (recorded_by) REFERENCES staff(id)
    );

    CREATE TABLE IF NOT EXISTS refunds (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id INTEGER NOT NULL,
      amount REAL NOT NULL DEFAULT 0,
      reason TEXT,
      refunded_by INTEGER,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (order_id) REFERENCES orders(id),
      FOREIGN KEY (refunded_by) REFERENCES staff(id)
    );

    CREATE TABLE IF NOT EXISTS staff (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      role TEXT NOT NULL,
      email TEXT,
      phone TEXT,
      salary REAL DEFAULT 0,
      join_date TEXT,
      status TEXT DEFAULT 'active',
      address TEXT,
      aadhar TEXT,
      emergency_contact TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS attendance (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      staff_id INTEGER NOT NULL,
      date TEXT NOT NULL,
      check_in TEXT,
      check_out TEXT,
      status TEXT DEFAULT 'present',
      overtime_hours REAL DEFAULT 0,
      notes TEXT,
      marked_by INTEGER,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(staff_id, date),
      FOREIGN KEY (staff_id) REFERENCES staff(id),
      FOREIGN KEY (marked_by) REFERENCES staff(id)
    );

    CREATE TABLE IF NOT EXISTS salary_payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      staff_id INTEGER NOT NULL,
      month TEXT NOT NULL,
      base_salary REAL DEFAULT 0,
      overtime_pay REAL DEFAULT 0,
      bonus REAL DEFAULT 0,
      deductions REAL DEFAULT 0,
      net_salary REAL DEFAULT 0,
      payment_date TEXT,
      payment_method TEXT DEFAULT 'cash',
      status TEXT DEFAULT 'pending',
      notes TEXT,
      paid_by INTEGER,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (staff_id) REFERENCES staff(id),
      FOREIGN KEY (paid_by) REFERENCES staff(id)
    );

    CREATE TABLE IF NOT EXISTS customers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      phone TEXT UNIQUE,
      email TEXT,
      address TEXT,
      dob TEXT,
      notes TEXT,
      total_orders INTEGER DEFAULT 0,
      total_spent REAL DEFAULT 0,
      loyalty_points INTEGER DEFAULT 0,
      active INTEGER DEFAULT 1,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS suppliers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      contact_person TEXT,
      phone TEXT,
      email TEXT,
      address TEXT,
      gst_number TEXT,
      payment_terms TEXT,
      notes TEXT,
      active INTEGER DEFAULT 1,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS purchase_orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      po_number TEXT UNIQUE NOT NULL,
      supplier_id INTEGER,
      supplier_name TEXT,
      order_date TEXT NOT NULL,
      expected_date TEXT,
      received_date TEXT,
      status TEXT DEFAULT 'pending',
      subtotal REAL DEFAULT 0,
      tax REAL DEFAULT 0,
      total REAL DEFAULT 0,
      amount_paid REAL DEFAULT 0,
      payment_status TEXT DEFAULT 'unpaid',
      payment_method TEXT,
      notes TEXT,
      created_by INTEGER,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (supplier_id) REFERENCES suppliers(id),
      FOREIGN KEY (created_by) REFERENCES staff(id)
    );

    CREATE TABLE IF NOT EXISTS purchase_order_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      po_id INTEGER NOT NULL,
      inventory_item_id INTEGER,
      item_name TEXT NOT NULL,
      unit TEXT DEFAULT 'pcs',
      quantity REAL NOT NULL DEFAULT 0,
      unit_cost REAL NOT NULL DEFAULT 0,
      line_total REAL NOT NULL DEFAULT 0,
      received_qty REAL DEFAULT 0,
      FOREIGN KEY (po_id) REFERENCES purchase_orders(id) ON DELETE CASCADE,
      FOREIGN KEY (inventory_item_id) REFERENCES inventory_items(id)
    );

    CREATE TABLE IF NOT EXISTS expenses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      category TEXT NOT NULL,
      amount REAL NOT NULL DEFAULT 0,
      description TEXT,
      date TEXT NOT NULL,
      staff_id INTEGER,
      receipt_number TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (staff_id) REFERENCES staff(id)
    );

    CREATE TABLE IF NOT EXISTS stock_movements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      inventory_item_id INTEGER NOT NULL,
      type TEXT NOT NULL,
      quantity REAL NOT NULL DEFAULT 0,
      reason TEXT,
      reference_id INTEGER,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (inventory_item_id) REFERENCES inventory_items(id)
    );

    CREATE TABLE IF NOT EXISTS kitchen_tickets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id INTEGER NOT NULL,
      ticket_number TEXT,
      items TEXT NOT NULL,
      status TEXT DEFAULT 'pending',
      priority TEXT DEFAULT 'normal',
      estimated_ready_at TEXT,
      started_cooking_at TEXT,
      served_at TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (order_id) REFERENCES orders(id)
    );

    CREATE TABLE IF NOT EXISTS timers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id INTEGER,
      table_id INTEGER,
      type TEXT NOT NULL,
      duration_seconds INTEGER NOT NULL,
      started_at TEXT,
      ended_at TEXT,
      status TEXT DEFAULT 'running',
      alert_sent INTEGER DEFAULT 0,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (order_id) REFERENCES orders(id),
      FOREIGN KEY (table_id) REFERENCES tables(id)
    );

    CREATE TABLE IF NOT EXISTS backup_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      filename TEXT NOT NULL,
      path TEXT NOT NULL,
      size_bytes INTEGER DEFAULT 0,
      status TEXT DEFAULT 'success',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS integrations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      type TEXT NOT NULL,
      enabled INTEGER DEFAULT 0,
      config TEXT,
      note TEXT,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS audit_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      actor_id INTEGER,
      actor_name TEXT,
      action TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id INTEGER,
      old_values TEXT,
      new_values TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (actor_id) REFERENCES staff(id)
    );

    CREATE TABLE IF NOT EXISTS order_item_customizations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_item_id INTEGER NOT NULL,
      customization_type TEXT NOT NULL,
      name TEXT NOT NULL,
      price_adjustment REAL DEFAULT 0,
      FOREIGN KEY (order_item_id) REFERENCES order_items(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_orders_created_at ON orders(created_at);
    CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);
    CREATE INDEX IF NOT EXISTS idx_orders_type ON orders(type);
    CREATE INDEX IF NOT EXISTS idx_orders_payment_status ON orders(payment_status);
    CREATE INDEX IF NOT EXISTS idx_orders_table_id ON orders(table_id);
    CREATE INDEX IF NOT EXISTS idx_order_items_order_id ON order_items(order_id);
    CREATE INDEX IF NOT EXISTS idx_order_items_menu_item_id ON order_items(menu_item_id);
    CREATE INDEX IF NOT EXISTS idx_payments_order_id ON payments(order_id);
    CREATE INDEX IF NOT EXISTS idx_stock_movements_item_id ON stock_movements(inventory_item_id);
    CREATE INDEX IF NOT EXISTS idx_stock_movements_created_at ON stock_movements(created_at);
    CREATE INDEX IF NOT EXISTS idx_kitchen_tickets_status ON kitchen_tickets(status);
    CREATE INDEX IF NOT EXISTS idx_audit_log_created_at ON audit_log(created_at);
    CREATE INDEX IF NOT EXISTS idx_audit_log_entity ON audit_log(entity_type, entity_id);
    CREATE INDEX IF NOT EXISTS idx_attendance_staff_date ON attendance(staff_id, date);
    CREATE INDEX IF NOT EXISTS idx_customers_phone ON customers(phone);

    CREATE TABLE IF NOT EXISTS expense_categories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      icon TEXT DEFAULT '💰',
      active INTEGER DEFAULT 1,
      sort_order INTEGER DEFAULT 0,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS cash_reconciliation (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      business_date TEXT NOT NULL UNIQUE,
      opening_cash REAL DEFAULT 0,
      cash_sales REAL DEFAULT 0,
      cash_refunds REAL DEFAULT 0,
      cash_expenses REAL DEFAULT 0,
      expected_closing REAL DEFAULT 0,
      actual_closing REAL DEFAULT 0,
      variance REAL DEFAULT 0,
      notes TEXT,
      performed_by INTEGER,
      status TEXT DEFAULT 'draft',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (performed_by) REFERENCES staff(id)
    );

    CREATE TABLE IF NOT EXISTS food_costing_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      menu_item_id INTEGER NOT NULL,
      recipe_version TEXT,
      calculated_cost REAL,
      method TEXT DEFAULT 'weighted_avg',
      is_complete INTEGER DEFAULT 0,
      missing_ingredients TEXT,
      calculated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (menu_item_id) REFERENCES menu_items(id)
    );
    CREATE TABLE IF NOT EXISTS themes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      slug TEXT UNIQUE NOT NULL,
      occasion TEXT,
      status TEXT DEFAULT 'draft',
      config TEXT,
      created_by INTEGER,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (created_by) REFERENCES staff(id)
    );

    CREATE TABLE IF NOT EXISTS theme_assets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      theme_id INTEGER NOT NULL,
      asset_type TEXT NOT NULL,
      storage_key TEXT NOT NULL,
      mime_type TEXT,
      width INTEGER,
      height INTEGER,
      alt_text TEXT,
      approval_status TEXT DEFAULT 'pending',
      provider_metadata TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (theme_id) REFERENCES themes(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS theme_publications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      theme_id INTEGER NOT NULL,
      version INTEGER NOT NULL,
      published_at TEXT DEFAULT CURRENT_TIMESTAMP,
      published_by INTEGER,
      starts_at TEXT,
      ends_at TEXT,
      status TEXT DEFAULT 'active',
      FOREIGN KEY (theme_id) REFERENCES themes(id)
    );

    CREATE TABLE IF NOT EXISTS theme_audit (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      action TEXT NOT NULL,
      actor_id INTEGER,
      theme_id INTEGER,
      version INTEGER,
      metadata TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_themes_status ON themes(status);
    CREATE INDEX IF NOT EXISTS idx_theme_assets_theme ON theme_assets(theme_id);
    CREATE INDEX IF NOT EXISTS idx_theme_publications_theme ON theme_publications(theme_id);
    CREATE TABLE IF NOT EXISTS attributes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      slug TEXT UNIQUE NOT NULL,
      applies_to TEXT DEFAULT 'item',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS attribute_values (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      attribute_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      price_modifier REAL DEFAULT 0,
      sort_order INTEGER DEFAULT 0,
      FOREIGN KEY (attribute_id) REFERENCES attributes(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS item_attributes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      menu_item_id INTEGER NOT NULL,
      attribute_id INTEGER NOT NULL,
      FOREIGN KEY (menu_item_id) REFERENCES menu_items(id) ON DELETE CASCADE,
      FOREIGN KEY (attribute_id) REFERENCES attributes(id) ON DELETE CASCADE,
      UNIQUE(menu_item_id, attribute_id)
    );

    CREATE INDEX IF NOT EXISTS idx_attr_values_attr ON attribute_values(attribute_id);
    CREATE INDEX IF NOT EXISTS idx_item_attrs_item ON item_attributes(menu_item_id);
  `);

  // Run migrations for new columns on existing tables
  try { db.exec(`ALTER TABLE staff ADD COLUMN address TEXT`); } catch(_) {}
  try { db.exec(`ALTER TABLE staff ADD COLUMN aadhar TEXT`); } catch(_) {}
  try { db.exec(`ALTER TABLE staff ADD COLUMN emergency_contact TEXT`); } catch(_) {}
  try { db.exec(`ALTER TABLE inventory_items ADD COLUMN supplier_id INTEGER`); } catch(_) {}
  try { db.exec(`ALTER TABLE orders ADD COLUMN customer_id INTEGER`); } catch(_) {}
  try { db.exec(`ALTER TABLE orders ADD COLUMN notes TEXT`); } catch(_) {}
  try { db.exec(`ALTER TABLE orders ADD COLUMN scheduled_for TEXT`); } catch(_) {}
  try { db.exec(`ALTER TABLE orders ADD COLUMN prep_reminder_sent INTEGER DEFAULT 0`); } catch(_) {}
  try { db.exec(`ALTER TABLE expenses ADD COLUMN receipt_number TEXT`); } catch(_) {}

  // Phase 8 migrations
  try { db.exec(`ALTER TABLE expenses ADD COLUMN payment_method TEXT`); } catch(_) {}
  try { db.exec(`ALTER TABLE expenses ADD COLUMN reference_no TEXT`); } catch(_) {}
  try { db.exec(`ALTER TABLE expenses ADD COLUMN notes TEXT`); } catch(_) {}
  try { db.exec(`ALTER TABLE expenses ADD COLUMN status TEXT DEFAULT 'approved'`); } catch(_) {}
  try { db.exec(`ALTER TABLE expenses ADD COLUMN approved_by INTEGER`); } catch(_) {}
  try { db.exec(`ALTER TABLE recipes ADD COLUMN instructions TEXT`); } catch(_) {}
  try { db.exec(`ALTER TABLE audit_log ADD COLUMN entity_name TEXT`); } catch(_) {}
  try { db.exec(`ALTER TABLE audit_log ADD COLUMN changes_summary TEXT`); } catch(_) {}
  try { db.exec(`ALTER TABLE recipe_ingredients ADD COLUMN unit TEXT DEFAULT 'pcs'`); } catch(_) {}

  // ── Central AI Engine tables ──
  db.exec(`
    CREATE TABLE IF NOT EXISTS ai_generation_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      provider TEXT NOT NULL,
      model TEXT,
      module TEXT,
      prompt TEXT,
      response TEXT,
      token_input INTEGER DEFAULT 0,
      token_output INTEGER DEFAULT 0,
      estimated_cost REAL DEFAULT 0,
      status TEXT DEFAULT 'success',
      error_message TEXT,
      actor_id INTEGER,
      actor_name TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS ai_usage_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      date TEXT NOT NULL,
      provider TEXT NOT NULL,
      module TEXT,
      request_count INTEGER DEFAULT 0,
      token_input INTEGER DEFAULT 0,
      token_output INTEGER DEFAULT 0,
      estimated_cost REAL DEFAULT 0,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(date, provider, module)
    );
  `);
  try { db.exec(`CREATE INDEX IF NOT EXISTS idx_ai_gen_history_created ON ai_generation_history(created_at)`); } catch(_) {}
  try { db.exec(`CREATE INDEX IF NOT EXISTS idx_ai_gen_history_module ON ai_generation_history(module)`); } catch(_) {}
  try { db.exec(`CREATE INDEX IF NOT EXISTS idx_ai_usage_date ON ai_usage_log(date)`); } catch(_) {}

  // ── Subcategories table ──
  db.exec(`
    CREATE TABLE IF NOT EXISTS subcategories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      category_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      slug TEXT NOT NULL,
      active INTEGER DEFAULT 1,
      sort_order INTEGER DEFAULT 0,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE CASCADE
    );
  `);
  try { db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_subcategories_cat_slug ON subcategories(category_id, slug)`); } catch(_) {}
  try { db.exec(`CREATE INDEX IF NOT EXISTS idx_subcategories_category ON subcategories(category_id)`); } catch(_) {}

  // ── Theme overrides & version history (per-category independence + undo/redo) ──
  db.exec(`
    CREATE TABLE IF NOT EXISTS category_theme_overrides (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      category_id INTEGER NOT NULL,
      theme_config TEXT,
      css TEXT,
      active INTEGER DEFAULT 0,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE CASCADE,
      UNIQUE(category_id)
    );
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS theme_versions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      category_id INTEGER,
      theme_id INTEGER,
      label TEXT,
      config TEXT,
      css TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE CASCADE,
      FOREIGN KEY (theme_id) REFERENCES themes(id) ON DELETE SET NULL
    );
  `);
  try { db.exec(`CREATE INDEX IF NOT EXISTS idx_theme_versions_category ON theme_versions(category_id, created_at DESC)`); } catch(_) {}
  try { db.exec(`CREATE INDEX IF NOT EXISTS idx_theme_versions_theme ON theme_versions(theme_id, created_at DESC)`); } catch(_) {}

  // ── Festival Theme Scheduler tables ──
  db.exec(`
    CREATE TABLE IF NOT EXISTS festival_schedules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      festival_name TEXT NOT NULL,
      festival_date TEXT NOT NULL,
      theme_id INTEGER,
      days_before INTEGER DEFAULT 2,
      days_after INTEGER DEFAULT 2,
      priority INTEGER DEFAULT 5,
      recurring INTEGER DEFAULT 1,
      enabled INTEGER DEFAULT 1,
      region TEXT DEFAULT 'IN',
      manual_override INTEGER DEFAULT 0,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (theme_id) REFERENCES themes(id) ON DELETE SET NULL
    );
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS festival_scheduler_state (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      enabled INTEGER DEFAULT 1,
      last_tick TEXT,
      last_applied_theme_id INTEGER,
      manual_override_theme_id INTEGER,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
  `);
  db.exec(`INSERT OR IGNORE INTO festival_scheduler_state (id, enabled) VALUES (1, 1)`);
  try { db.exec(`CREATE INDEX IF NOT EXISTS idx_festival_schedules_date ON festival_schedules(festival_date)`); } catch(_) {}
  try { db.exec(`CREATE INDEX IF NOT EXISTS idx_festival_schedules_enabled ON festival_schedules(enabled)`); } catch(_) {}

  seed();
}

function seed() {
  // Users: FoodFlow never seeds login accounts with default passwords.
  // Owners and staff are created through registration, invitations or the
  // Super Admin console; see security.disableDefaultCredentialAccounts().
  try {
    db.prepare("UPDATE users SET role='owner' WHERE email='admin@townsidecafe.in' AND role='admin'").run();
  } catch (_) {}

  // Categories (from master sheet data)
  const catCount = db.prepare('SELECT COUNT(*) as c FROM categories').get().c;
  if (catCount === 0) {
    const insertCat = db.prepare('INSERT INTO categories (name, slug, color, icon, sort_order) VALUES (?, ?, ?, ?, ?)');
    const cats = [
      ['Combos','combos','#e8b94a','🍔',1],
      ['Burgers','burgers','#e85d4a','🍔',2],
      ['Pasta','pasta','#4ecdc4','🍝',3],
      ['Pizza','pizza','#7c5cbf','🍕',4],
      ['Sandwiches','sandwiches','#5b8dd9','🥪',5],
      ['Garlic Bread','garlic','#d97b5b','🥖',6],
      ['Wraps','wraps','#5ab85a','🌯',7],
      ['Maggi','maggi','#d4a843','🍜',8],
      ['Sides','sides','#4a9bd4','🍟',9],
      ['Sweets & Desserts','sweets','#d45b9b','🍰',10],
      ['Shakes','shakes','#8b5bd4','🥤',11],
      ['Cold Coffee','coldcoffee','#5b4a3f','☕',12],
      ['Hot Coffee','hotcoffee','#8b6914','☕',13],
      ['Mojito','mojito','#4a9b5b','🍹',14],
      ['Tea','tea','#c9a537','🍵',15],
      ['Kulhad Tea','kulhad','#a0522d','🥃',16],
      ['Pancakes','pancakes','#d4a843','🥞',17],
    ];
    cats.forEach(c => insertCat.run(...c));
  }

  // Menu items with real data from master sheet
  const menuCount = db.prepare('SELECT COUNT(*) as c FROM menu_items').get().c;
  if (menuCount === 0) {
    const getCat = (slug) => {
      const r = db.prepare("SELECT id FROM categories WHERE slug=?").get(slug);
      return r ? r.id : null;
    };
    const insert = db.prepare('INSERT INTO menu_items (category_id, name, description, price, cost, prep_time, veg, available, featured, sort_order, kitchen_display) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)');

    // COMBOS
    const combos = getCat('combos');
    insert.run(combos, 'Pizza & Pepsi Combo', 'Margherita Small (7") + Pepsi 250ml', 199, 90, 20, 1, 1, 1, 1);
    insert.run(combos, 'Burger + Fries Combo', 'Any burger + Crispy fries + Drink', 219, 95, 15, 1, 1, 1, 2);
    insert.run(combos, 'Pasta + Garlic Bread Combo', 'Any pasta + 2pc garlic bread', 229, 100, 18, 1, 1, 0, 3);
    insert.run(combos, 'Sandwich + Shake Combo', 'Grilled sandwich + Any shake', 239, 110, 12, 1, 1, 0, 4);
    insert.run(combos, 'Full Meal Deal', '1 Pizza + 2 Burgers + 4 Shakes', 599, 260, 30, 1, 1, 1, 5);

    // BURGERS
    const burgers = getCat('burgers');
    insert.run(burgers, 'Veggie Burger', 'Classic veg patty with lettuce, tomato and signature sauce', 79, 32, 10, 1, 1, 1, 1);
    insert.run(burgers, 'Crispy Veg Burger', 'Crispy fried veg patty with coleslaw', 99, 40, 10, 1, 1, 0, 2);
    insert.run(burgers, 'Paneer Burger', 'Grilled paneer tikka patty with green chutney', 129, 55, 12, 1, 1, 1, 3);
    insert.run(burgers, 'Aloo Tikki Burger', 'Spiced potato tikki with onion and mint chutney', 79, 30, 10, 1, 1, 0, 4);
    insert.run(burgers, 'Double Patty Burger', 'Double veg patty with cheese slice', 149, 65, 12, 1, 1, 0, 5);
    insert.run(burgers, 'Spicy Whopper Veg', 'Extra spicy veg burger with jalapenos', 119, 50, 12, 1, 1, 0, 6);

    // PIZZA
    const pizza = getCat('pizza');
    insert.run(pizza, 'Margherita Pizza 7"', 'Classic tomato base with 100% mozzarella', 129, 52, 15, 1, 1, 1, 1);
    insert.run(pizza, 'Margherita Pizza 9"', 'Classic tomato base with 100% mozzarella (Medium)', 189, 78, 18, 1, 1, 0, 2);
    insert.run(pizza, 'Paneer Tikka Pizza 7"', 'Marinated paneer with capsicum and onion', 179, 75, 18, 1, 1, 1, 3);
    insert.run(pizza, 'Paneer Tikka Pizza 9"', 'Marinated paneer with capsicum and onion (Medium)', 249, 105, 20, 1, 1, 0, 4);
    insert.run(pizza, 'Veg Supreme 7"', 'Loaded with corn, capsicum, onion, mushroom, olives', 199, 88, 18, 1, 1, 0, 5);
    insert.run(pizza, 'Veg Supreme 9"', 'Loaded with all veggies (Medium)', 279, 120, 20, 1, 1, 0, 6);
    insert.run(pizza, 'Farmhouse Pizza 9"', 'Tomato, capsicum, mushroom, paneer, onion', 259, 112, 20, 1, 1, 0, 7);
    insert.run(pizza, 'Cheese Burst 7"', 'Extra cheese stuffed crust pizza', 189, 85, 18, 1, 1, 1, 8);

    // PASTA
    const pasta = getCat('pasta');
    insert.run(pasta, 'Alfredo Pasta', 'Velvety white garlic cream sauce with penne', 179, 72, 12, 1, 1, 1, 1);
    insert.run(pasta, 'Arrabbiata Pasta', 'Spicy tomato & garlic red sauce with penne', 169, 68, 12, 1, 1, 0, 2);
    insert.run(pasta, 'Pesto Pasta', 'Fresh basil pesto with spaghetti', 199, 85, 12, 1, 1, 0, 3);
    insert.run(pasta, 'Pink Sauce Pasta', 'Cream + tomato blend pasta', 189, 80, 12, 1, 1, 1, 4);
    insert.run(pasta, 'Paneer Pasta', 'Grilled paneer cubes in creamy white sauce', 219, 95, 15, 1, 1, 0, 5);

    // SANDWICHES
    const sandwiches = getCat('sandwiches');
    insert.run(sandwiches, 'Veg Grilled Sandwich', 'Stuffed with veggies, cheese, grilled on tawa', 99, 40, 8, 1, 1, 1, 1);
    insert.run(sandwiches, 'Paneer Grilled Sandwich', 'Paneer bhurji with bell peppers grilled', 129, 55, 10, 1, 1, 1, 2);
    insert.run(sandwiches, 'Cheese Corn Sandwich', 'Sweet corn and cheese melt grilled sandwich', 119, 48, 8, 1, 1, 0, 3);
    insert.run(sandwiches, 'Club Sandwich', 'Triple-decker with cheese, cucumber, tomato', 149, 62, 10, 1, 1, 1, 4);
    insert.run(sandwiches, 'Aloo Mutter Sandwich', 'Spiced potato and peas filling', 89, 35, 8, 1, 1, 0, 5);

    // GARLIC BREAD
    const garlic = getCat('garlic');
    insert.run(garlic, 'Plain Garlic Bread (4pc)', 'Crispy buttered garlic bread', 79, 28, 6, 1, 1, 1, 1);
    insert.run(garlic, 'Cheesy Garlic Bread (4pc)', 'With mozzarella topping', 99, 38, 8, 1, 1, 1, 2);
    insert.run(garlic, 'Garlic Bread with Dip', '4pc garlic bread with cheese/schezwan dip', 109, 43, 8, 1, 1, 0, 3);

    // WRAPS
    const wraps = getCat('wraps');
    insert.run(wraps, 'Veg Kathi Roll', 'Spiced veg filling in wheat paratha', 99, 38, 10, 1, 1, 0, 1);
    insert.run(wraps, 'Paneer Kathi Roll', 'Paneer tikka in wheat paratha with chutney', 129, 55, 10, 1, 1, 1, 2);
    insert.run(wraps, 'Aloo Wrap', 'Crispy aloo filling in tortilla wrap', 89, 33, 8, 1, 1, 0, 3);

    // MAGGI
    const maggi = getCat('maggi');
    insert.run(maggi, 'Plain Maggi', 'Classic Masala Maggi', 59, 20, 8, 1, 1, 1, 1);
    insert.run(maggi, 'Cheese Maggi', 'Maggi with grated cheese topping', 79, 28, 8, 1, 1, 0, 2);
    insert.run(maggi, 'Masala Maggi', 'Spicy veggies with Maggi noodles', 69, 24, 10, 1, 1, 0, 3);
    insert.run(maggi, 'Peri-Peri Maggi', 'Fiery Peri-Peri spiced Maggi', 79, 27, 10, 1, 1, 0, 4);

    // SIDES
    const sides = getCat('sides');
    insert.run(sides, 'Crispy Fries', 'Golden crispy salted fries', 79, 28, 8, 1, 1, 1, 1);
    insert.run(sides, 'Peri-Peri Fries', 'Fries tossed in peri-peri spice', 89, 32, 8, 1, 1, 1, 2);
    insert.run(sides, 'Masala Fries', 'Fries with Indian spices', 89, 32, 8, 1, 1, 0, 3);
    insert.run(sides, 'Onion Rings', 'Battered and fried onion rings', 79, 30, 8, 1, 1, 0, 4);
    insert.run(sides, 'Paneer Tikka (6pc)', 'Tandoor-style grilled paneer', 159, 70, 12, 1, 1, 1, 5);

    // SWEETS & DESSERTS
    const sweets = getCat('sweets');
    insert.run(sweets, 'Brownie with Ice Cream', 'Warm chocolate brownie + vanilla scoop', 149, 62, 5, 1, 1, 1, 1);
    insert.run(sweets, 'Gulab Jamun (2pc)', 'Soft spongy gulab jamun in sugar syrup', 69, 22, 3, 1, 1, 0, 2);
    insert.run(sweets, 'Ice Cream (2 Scoop)', 'Choice of flavour: vanilla, chocolate, strawberry', 89, 35, 3, 1, 1, 0, 3);
    insert.run(sweets, 'Waffles', 'Belgian waffles with chocolate sauce', 169, 72, 10, 1, 1, 1, 4);
    insert.run(sweets, 'Pancakes (3pc)', 'Fluffy pancakes with maple syrup', 149, 62, 10, 1, 1, 0, 5);

    // SHAKES
    const shakes = getCat('shakes');
    insert.run(shakes, 'Chocolate Shake', 'Thick creamy chocolate milkshake', 179, 68, 5, 1, 1, 1, 1);
    insert.run(shakes, 'Vanilla Shake', 'Classic vanilla bean milkshake', 169, 62, 5, 1, 1, 0, 2);
    insert.run(shakes, 'Strawberry Shake', 'Fresh strawberry blended milkshake', 179, 70, 5, 1, 1, 1, 3);
    insert.run(shakes, 'Butterscotch Shake', 'Creamy butterscotch caramel shake', 189, 75, 5, 1, 1, 0, 4);
    insert.run(shakes, 'Oreo Shake', 'Oreo cookie blended thick shake', 199, 82, 5, 1, 1, 1, 5);
    insert.run(shakes, 'Kitkat Shake', 'KitKat chocolate shake', 199, 82, 5, 1, 1, 0, 6);
    insert.run(shakes, 'Mango Shake', 'Fresh mango blended shake (seasonal)', 169, 65, 5, 1, 1, 0, 7);

    // COLD COFFEE
    const coldcoffee = getCat('coldcoffee');
    insert.run(coldcoffee, 'Classic Cold Coffee', 'Thick frothy chilled espresso frappe', 99, 38, 5, 1, 1, 1, 1);
    insert.run(coldcoffee, 'Mocha Cold Coffee', 'Chocolate + coffee cold frappe', 119, 48, 5, 1, 1, 0, 2);
    insert.run(coldcoffee, 'Hazelnut Cold Coffee', 'Hazelnut flavoured cold coffee', 129, 52, 5, 1, 1, 0, 3);
    insert.run(coldcoffee, 'Cold Coffee with Ice Cream', 'Cold coffee float with vanilla scoop', 149, 62, 5, 1, 1, 1, 4);

    // HOT COFFEE
    const hotcoffee = getCat('hotcoffee');
    insert.run(hotcoffee, 'Espresso', 'Strong double shot espresso', 79, 28, 3, 1, 1, 0, 1);
    insert.run(hotcoffee, 'Cappuccino', 'Espresso with steamed milk foam', 99, 38, 5, 1, 1, 1, 2);
    insert.run(hotcoffee, 'Latte', 'Espresso with steamed milk', 99, 38, 5, 1, 1, 0, 3);
    insert.run(hotcoffee, 'Mocha', 'Chocolate espresso with steamed milk', 119, 48, 5, 1, 1, 0, 4);

    // MOJITO
    const mojito = getCat('mojito');
    insert.run(mojito, 'Virgin Mojito', 'Classic mint-lime refresher', 99, 32, 5, 1, 1, 1, 1);
    insert.run(mojito, 'Watermelon Mojito', 'Fresh watermelon & mint cooler', 119, 42, 5, 1, 1, 0, 2);
    insert.run(mojito, 'Blue Lagoon Mojito', 'Blue curacao flavoured mojito', 119, 42, 5, 1, 1, 0, 3);
    insert.run(mojito, 'Strawberry Mojito', 'Strawberry infused refreshing mojito', 119, 42, 5, 1, 1, 1, 4);
    insert.run(mojito, 'Kiwi Mojito', 'Fresh kiwi mint mojito', 119, 42, 5, 1, 1, 0, 5);

    // TEA
    const tea = getCat('tea');
    insert.run(tea, 'Masala Tea', 'Handcrafted masala chai', 40, 12, 3, 1, 1, 1, 1);
    insert.run(tea, 'Ginger Tea', 'Strong ginger adrak chai', 40, 12, 3, 1, 1, 0, 2);
    insert.run(tea, 'Green Tea', 'Organic green tea', 49, 14, 3, 1, 1, 0, 3);

    // KULHAD TEA
    const kulhad = getCat('kulhad');
    insert.run(kulhad, 'Kulhad Masala Tea', 'Traditional masala chai in earthen kulhad', 59, 18, 5, 1, 1, 1, 1);
    insert.run(kulhad, 'Kulhad Ginger Tea', 'Strong ginger chai in kulhad', 59, 18, 5, 1, 1, 0, 2);
    insert.run(kulhad, 'Special Kulhad Coffee', 'Frothy coffee in traditional kulhad', 79, 28, 5, 1, 1, 0, 3);
  }

  // Inventory
  const invCount = db.prepare('SELECT COUNT(*) as c FROM inventory_items').get().c;
  if (invCount === 0) {
    const insertInv = db.prepare('INSERT INTO inventory_items (name, unit, current_stock, min_stock, cost_per_unit, supplier) VALUES (?, ?, ?, ?, ?, ?)');
    const items = [
      ['Mozzarella Cheese','kg',25,5,320,'Dairy Fresh'],
      ['Paneer','kg',20,5,280,'Dairy Fresh'],
      ['Potato','kg',50,10,25,'Veg Mart'],
      ['Tomato','kg',30,5,40,'Veg Mart'],
      ['Onion','kg',25,8,30,'Veg Mart'],
      ['Capsicum','kg',10,3,60,'Veg Mart'],
      ['Mushroom','kg',8,2,120,'Veg Mart'],
      ['Corn (Canned)','can',20,5,45,'Food Bazaar'],
      ['Burger Buns','pcs',150,30,8,'Bakery Plus'],
      ['Pizza Base (7")','pcs',50,10,25,'Bakery Plus'],
      ['Pizza Base (9")','pcs',40,8,35,'Bakery Plus'],
      ['Pasta (Penne)','kg',15,3,80,'Food Bazaar'],
      ['Pasta (Spaghetti)','kg',10,2,80,'Food Bazaar'],
      ['Bread Loaf','pcs',20,5,35,'Bakery Plus'],
      ['Coffee Beans','kg',10,2,900,'Roast House'],
      ['Tea Leaves (Masala)','kg',15,3,320,'Tea Co'],
      ['Tea Leaves (Green)','kg',5,1,450,'Tea Co'],
      ['Milk','liters',80,15,55,'Dairy Fresh'],
      ['Cream','liters',10,3,180,'Dairy Fresh'],
      ['Butter','kg',8,2,480,'Dairy Fresh'],
      ['Chocolate Syrup','liter',8,2,220,'Sweet Supplies'],
      ['Ice Cream (Vanilla)','liter',10,3,180,'Sweet Supplies'],
      ['Ice Cream (Chocolate)','liter',8,2,180,'Sweet Supplies'],
      ['Mayonnaise','kg',5,1,120,'Food Bazaar'],
      ['Tomato Sauce','kg',8,2,85,'Food Bazaar'],
      ['Garlic','kg',5,1,120,'Veg Mart'],
      ['Ginger','kg',3,1,100,'Veg Mart'],
      ['Maggi Noodles (pack)','pcs',50,15,14,'Food Bazaar'],
      ['Oreo Cookies','pcs',60,20,12,'Food Bazaar'],
      ['KitKat','pcs',40,15,25,'Food Bazaar'],
      ['Strawberry Pulp','kg',5,1,180,'Sweet Supplies'],
      ['Mango Pulp','kg',5,1,120,'Sweet Supplies'],
      ['Mint Leaves','bunch',20,5,10,'Veg Mart'],
      ['Lemon','kg',3,1,50,'Veg Mart'],
      ['Sugar','kg',20,5,45,'Food Bazaar'],
      ['Peri-Peri Spice Mix','kg',2,0.5,380,'Food Bazaar'],
      ['Olive Oil','liter',3,1,380,'Food Bazaar'],
      ['Wheat Flour','kg',25,5,40,'Food Bazaar'],
      ['Maida','kg',20,5,38,'Food Bazaar'],
      ['Cooking Oil','liter',20,5,130,'Food Bazaar'],
    ];
    items.forEach(i => insertInv.run(...i));
  }

  // Tables
  const tableCount = db.prepare('SELECT COUNT(*) as c FROM tables').get().c;
  if (tableCount === 0) {
    const insertTable = db.prepare('INSERT INTO tables (table_number, capacity, status) VALUES (?, ?, ?)');
    // Indoor tables
    for (let i = 1; i <= 8; i++) insertTable.run(`T${i}`, 4, 'free');
    // Large tables
    insertTable.run('T9', 6, 'free');
    insertTable.run('T10', 6, 'free');
    // Outdoor/terrace
    insertTable.run('OT1', 2, 'free');
    insertTable.run('OT2', 2, 'free');
  }

  // Settings
  const settingsCount = db.prepare('SELECT COUNT(*) as c FROM settings').get().c;
  if (settingsCount === 0) {
    db.prepare('INSERT INTO settings (id, cafe_name, cafe_address, cafe_phone, gst_number, tax_rate, service_charge, currency_symbol, receipt_footer) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run('Townside Cafe', 'Bhanguri Mor, Dalhousie Road, Bhatwan, Nalloh, Punjab – 145022', '7696639192', '03XXXXX1234Z1Z', 5, 0, '₹', 'Thank you for visiting Townside Cafe!\nBhatwan, Pathankot, Punjab\nFollow us on Instagram @TownsideCafe');
  }

  // Staff
  const staffCount = db.prepare('SELECT COUNT(*) as c FROM staff').get().c;
  if (staffCount === 0) {
    const insertStaff = db.prepare('INSERT INTO staff (name, role, email, phone, salary, join_date, status) VALUES (?, ?, ?, ?, ?, ?, ?)');
    const today = new Date().toISOString().split('T')[0];
    insertStaff.run('Amit Kumar (Owner)','Owner','admin@townsidecafe.in','7696639192',0,today,'active');
    insertStaff.run('Rahul Sharma','Manager','manager@townsidecafe.in','9876543210',25000,today,'active');
    insertStaff.run('Priya Kumari','Cashier','cashier@townsidecafe.in','9876543211',15000,today,'active');
    insertStaff.run('Ravi Kumar','Kitchen','kitchen@townsidecafe.in','9876543212',14000,today,'active');
    insertStaff.run('Suresh Waiter','General Staff','','9876543213',10000,today,'active');
  }

  // Suppliers
  const supCount = db.prepare('SELECT COUNT(*) as c FROM suppliers').get().c;
  if (supCount === 0) {
    const insertSup = db.prepare('INSERT INTO suppliers (name, contact_person, phone, address, payment_terms) VALUES (?, ?, ?, ?, ?)');
    insertSup.run('Dairy Fresh Pvt Ltd','Ramesh Garg','9876500001','Pathankot, Punjab','Net 15 days');
    insertSup.run('Veg Mart Wholesale','Mohit Kapoor','9876500002','Bhatwan Market, Pathankot','Cash on Delivery');
    insertSup.run('Bakery Plus','Gurpreet Singh','9876500003','Main Road, Pathankot','Weekly payment');
    insertSup.run('Roast House Coffee','Anil Mehta','9876500004','Chandigarh, Punjab','Net 30 days');
    insertSup.run('Tea Co','Sanjay Kumar','9876500005','Pathankot, Punjab','Cash on Delivery');
    insertSup.run('Food Bazaar','Vivek Sharma','9876500006','Pathankot, Punjab','Net 7 days');
    insertSup.run('Sweet Supplies','Rakesh Gupta','9876500007','Pathankot, Punjab','Cash on Delivery');
  }

  // Sample customers skipped in production (enable only if SEED_DEMO=1)
  if (process.env.SEED_DEMO === '1') {
    const custCount = db.prepare('SELECT COUNT(*) as c FROM customers').get().c;
    if (custCount === 0) {
      const insertCust = db.prepare('INSERT INTO customers (name, phone, email, notes, loyalty_points) VALUES (?, ?, ?, ?, ?)');
      insertCust.run('Rajesh Verma', '9800000001', '', 'Regular customer, loves paneer pizza', 120);
      insertCust.run('Preethi Singh', '9800000002', 'preethi@example.com', 'Prefers veg only', 85);
      insertCust.run('Ankur Mishra', '9800000003', '', '', 0);
    }
  }

  // Integrations
  const integCount = db.prepare('SELECT COUNT(*) as c FROM integrations').get().c;
  if (integCount === 0) {
    const insertInt = db.prepare('INSERT INTO integrations (name, type, enabled, config, note) VALUES (?, ?, ?, ?, ?)');
    insertInt.run('None (Manual)','payment',0,'{}','All payments recorded manually. No external payment gateway.');
    insertInt.run('None (Manual)','delivery',0,'{}','All deliveries recorded manually. No external delivery API.');
  }

  // Expense Categories
  const expCatCount = db.prepare('SELECT COUNT(*) as c FROM expense_categories').get().c;
  if (expCatCount === 0) {
    const insertExpCat = db.prepare('INSERT INTO expense_categories (name, icon, sort_order) VALUES (?, ?, ?)');
    [
      ['Rent', '🏠', 1], ['Electricity', '⚡', 2], ['Water', '💧', 3], ['Gas/LPG', '🔥', 4],
      ['Staff Wages', '👥', 5], ['Cleaning Supplies', '🧹', 6], ['Repairs & Maintenance', '🔧', 7],
      ['Internet & Telephone', '📡', 8], ['Packaging', '📦', 9], ['Transport', '🚗', 10],
      ['Raw Material Purchase', '🛒', 11], ['Marketing', '📢', 12], ['Other', '💼', 13]
    ].forEach(([name, icon, sort_order]) => insertExpCat.run(name, icon, sort_order));
  }

  // Cafe Playlists & YouTube Station Manager
  db.exec(`
    CREATE TABLE IF NOT EXISTS cafe_playlists (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      url TEXT NOT NULL,
      embed_url TEXT NOT NULL,
      sort_order INTEGER DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS extra_dips_master (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      price REAL NOT NULL DEFAULT 20,
      icon TEXT DEFAULT '🥫',
      active INTEGER DEFAULT 1,
      sort_order INTEGER DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS leads (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      cafe_name TEXT NOT NULL,
      owner_name TEXT,
      phone TEXT NOT NULL,
      email TEXT,
      city TEXT,
      food_type TEXT,
      message TEXT,
      status TEXT DEFAULT 'pending',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      approved_at DATETIME,
      notes TEXT
    );
  `);

  // Seed default extra dips if table is empty
  try {
    const dipCount = db.prepare('SELECT COUNT(*) as c FROM extra_dips_master').get()?.c || 0;
    if (dipCount === 0) {
      const insertDip = db.prepare('INSERT INTO extra_dips_master (name, price, icon, active, sort_order) VALUES (?, ?, ?, 1, ?)');
      const defaultDips = [
        ['Cheese Dip', 20, '🧀', 1],
        ['Peri Peri Mayo', 25, '🌶️', 2],
        ['Mint Mayo / Green Chutney', 20, '🌿', 3],
        ['Tandoori Mayo', 20, '🔥', 4],
        ['Garlic Mayo', 20, '🧄', 5],
        ['Sweet Chilli Sauce', 20, '🍯', 6],
        ['Chipotle Dip', 25, '🥑', 7],
        ['Hot Salsa', 20, '🍅', 8]
      ];
      defaultDips.forEach(([name, price, icon, sort_order]) => insertDip.run(name, price, icon, sort_order));
    }
  } catch (err) {
    console.error('Error seeding extra_dips_master:', err);
  }

  // Settings columns for WhatsApp & Chef Dispatch
  try {
    const sCols = db.prepare('PRAGMA table_info(settings)').all().map(c => c.name);
    const addSCol = (colName, colType, dfltVal) => {
      if (!sCols.includes(colName)) {
        db.prepare(`ALTER TABLE settings ADD COLUMN ${colName} ${colType} DEFAULT ${dfltVal}`).run();
      }
    };
    addSCol('chef_whatsapp', 'TEXT', "'9876543212'");
    addSCol('whatsapp_auto_send_customer', 'INTEGER', '1');
    addSCol('whatsapp_auto_send_chef', 'INTEGER', '1');
    addSCol('whatsapp_gateway_url', 'TEXT', "''");
    addSCol('whatsapp_auto_birthday', 'INTEGER', '1');
    addSCol('whatsapp_birthday_message', 'TEXT', "''");
    addSCol('whatsapp_auto_menu', 'INTEGER', '1');
    addSCol('whatsapp_auto_feedback', 'INTEGER', '1');
    addSCol('whatsapp_auto_loyalty', 'INTEGER', '1');
    addSCol('whatsapp_auto_greeting', 'INTEGER', '1');
    addSCol('whatsapp_incoming_bot', 'INTEGER', '1');
    addSCol('whatsapp_menu_url', 'TEXT', "'https://townsidecafe.in/Menu/'");
    addSCol('whatsapp_feedback_message', 'TEXT', "''");
    addSCol('whatsapp_loyalty_message', 'TEXT', "''");
    addSCol('whatsapp_greeting_message', 'TEXT', "''");
  } catch (err) {
    console.error('Error migrating whatsapp settings cols:', err);
  }

  // Multi-Tenant SaaS Per-Cafe Settings & Tenant Isolation
  db.exec(`
    CREATE TABLE IF NOT EXISTS cafe_settings (
      cafe_id TEXT PRIMARY KEY,
      settings_json TEXT NOT NULL DEFAULT '{}',
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS cafes (
      id TEXT PRIMARY KEY,
      slug TEXT UNIQUE,
      name TEXT NOT NULL,
      tagline TEXT DEFAULT '',
      food_type TEXT DEFAULT '',
      logo TEXT DEFAULT '',
      currency TEXT DEFAULT '₹',
      phone TEXT,
      email TEXT,
      address TEXT,
      city TEXT,
      manager_passcode TEXT,
      theme_color TEXT DEFAULT '#10b981',
      status TEXT DEFAULT 'active',
      upi_id TEXT,
      upi_merchant_name TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS menu_attributes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      cafe_id TEXT DEFAULT 'townside',
      name TEXT NOT NULL,
      code TEXT NOT NULL,
      field_type TEXT DEFAULT 'select',
      category_ids TEXT DEFAULT 'all',
      is_required INTEGER DEFAULT 0,
      sort_order INTEGER DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS menu_attribute_options (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      cafe_id TEXT DEFAULT 'townside',
      attribute_id INTEGER NOT NULL,
      label TEXT NOT NULL,
      price_delta REAL DEFAULT 0,
      is_default INTEGER DEFAULT 0,
      sort_order INTEGER DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS ai_assistant_chats (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      cafe_id TEXT DEFAULT 'townside',
      role TEXT NOT NULL,
      message TEXT NOT NULL,
      context_page TEXT DEFAULT 'dashboard',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS theme_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      cafe_id TEXT DEFAULT 'townside',
      theme_name TEXT NOT NULL,
      theme_json TEXT NOT NULL,
      custom_css TEXT DEFAULT '',
      css_enabled INTEGER DEFAULT 1,
      published_by TEXT DEFAULT 'Owner',
      published_at TEXT DEFAULT CURRENT_TIMESTAMP,
      is_active INTEGER DEFAULT 1
    );
    CREATE TABLE IF NOT EXISTS theme_draft (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      cafe_id TEXT DEFAULT 'townside',
      theme_name TEXT DEFAULT 'Untitled Draft',
      theme_json TEXT NOT NULL,
      custom_css TEXT DEFAULT '',
      css_enabled INTEGER DEFAULT 1,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
  `);
  try {
    const orderCols = db.prepare('PRAGMA table_info("orders")').all().map(c => c.name);
    if (!orderCols.includes('stock_deducted')) {
      db.exec('ALTER TABLE orders ADD COLUMN stock_deducted INTEGER DEFAULT 0');
    }
  } catch (_) {}

  ensureMultiTenantColumns();
  migrateUniqueConstraintsForMultiTenant();
  ensurePerformanceIndexes();
}

// ── Phase 2e (BUG-17): indexes on columns every order, cancel and report looks up ──
// Additive only: CREATE INDEX IF NOT EXISTS never changes or deletes a row. Before the first index is
// added to a database, a full copy is saved next to it (backups/pre-indexes-<time>.db), as the owner's
// rule asks for any database change. Once the indexes exist this does nothing at startup.
const PERFORMANCE_INDEXES = [
  { name: 'idx_stock_movements_reference', table: 'stock_movements', cols: ['cafe_id', 'reference_id'] },
  { name: 'idx_recipe_ingredients_recipe', table: 'recipe_ingredients', cols: ['recipe_id'] },
  { name: 'idx_kitchen_tickets_order', table: 'kitchen_tickets', cols: ['order_id'] },
  { name: 'idx_timers_order', table: 'timers', cols: ['order_id'] },
  { name: 'idx_order_item_custom_item', table: 'order_item_customizations', cols: ['order_item_id'] },
  { name: 'idx_refunds_order', table: 'refunds', cols: ['order_id'] },
  { name: 'idx_orders_cafe_created', table: 'orders', cols: ['cafe_id', 'created_at'] },
  { name: 'idx_customers_cafe_phone', table: 'customers', cols: ['cafe_id', 'phone'] },
  { name: 'idx_payments_cafe_created', table: 'payments', cols: ['cafe_id', 'created_at'] },
  { name: 'idx_audit_log_cafe_created', table: 'audit_log', cols: ['cafe_id', 'created_at'] }
];

// Additive columns (Phase 2e): a new column with a default never changes an existing value
const ADDITIVE_COLUMNS = [
  { table: 'orders', col: 'round_off', sql: 'REAL DEFAULT 0' } // BUG-23: till rounding kept as its own line
];

function ensurePerformanceIndexes() {
  const missing = [];
  const missingCols = [];
  for (const c of ADDITIVE_COLUMNS) {
    try {
      if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(c.table)) continue;
      const cols = db.prepare(`PRAGMA table_info("${c.table}")`).all().map(x => x.name);
      if (!cols.includes(c.col)) missingCols.push(c);
    } catch (_) {}
  }
  for (const ix of PERFORMANCE_INDEXES) {
    try {
      if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name=?").get(ix.name)) continue;
      if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(ix.table)) continue;
      const cols = db.prepare(`PRAGMA table_info("${ix.table}")`).all().map(c => c.name);
      if (ix.cols.every(c => cols.includes(c))) missing.push(ix);
    } catch (_) {}
  }
  if (!missing.length && !missingCols.length) return { created: [], backup: null };

  let backup = null;
  try {
    const dir = path.join(path.dirname(dbPath), 'backups');
    fs.mkdirSync(dir, { recursive: true });
    backup = path.join(dir, `pre-indexes-${new Date().toISOString().replace(/[:.]/g, '-')}.db`);
    db.prepare('VACUUM INTO ?').run(backup);
    // keep only the three newest pre-index copies
    const old = fs.readdirSync(dir).filter(f => /^pre-indexes-.*\.db$/.test(f)).sort().reverse().slice(3);
    for (const f of old) { try { fs.unlinkSync(path.join(dir, f)); } catch (_) {} }
  } catch (err) {
    // No copy, no change: the indexes only make things faster, so skip them rather than risk the data
    console.warn('[Indexes] Skipped: could not save a backup first:', err.message);
    return { created: [], backup: null };
  }

  const created = [];
  for (const c of missingCols) {
    try { db.exec(`ALTER TABLE "${c.table}" ADD COLUMN "${c.col}" ${c.sql}`); created.push(`${c.table}.${c.col}`); }
    catch (err) { console.warn(`[Schema] ${c.table}.${c.col}:`, err.message); }
  }
  for (const ix of missing) {
    try {
      db.exec(`CREATE INDEX IF NOT EXISTS "${ix.name}" ON "${ix.table}"(${ix.cols.map(c => `"${c}"`).join(', ')})`);
      created.push(ix.name);
    } catch (err) {
      console.warn(`[Indexes] ${ix.name}:`, err.message);
    }
  }
  if (created.length) console.log(`✅ [Indexes] Added ${created.length} index(es)/column(s); backup saved first: ${backup}`);
  return { created, backup };
}

const MULTI_TENANT_TABLES = [
  'categories', 'subcategories', 'menu_items', 'combo_offers', 'menu_attributes',
  'menu_attribute_options', 'orders', 'order_items', 'order_item_customizations',
  'customers', 'tables', 'users', 'staff', 'attendance', 'salary_payments',
  'inventory_items', 'recipes', 'recipe_ingredients', 'suppliers',
  'purchase_orders', 'purchase_order_items', 'expenses', 'expense_categories',
  'cash_reconciliation', 'kitchen_tickets', 'payments', 'refunds', 'timers',
  'stock_movements', 'food_costing_log', 'audit_log', 'backup_log', 'themes',
  'theme_assets', 'theme_publications', 'theme_versions', 'theme_draft',
  'theme_history', 'theme_audit', 'saved_themes', 'category_theme_overrides',
  'festival_schedules', 'festival_scheduler_state', 'cafe_playlists',
  'extra_dips_master', 'testimonials', 'customer_feedback',
  'customer_shoutouts', 'reservations', 'social_media_posts',
  'social_reward_rules', 'social_reward_claims', 'wa_templates',
  'wa_auto_replies', 'wa_message_logs', 'wa_scheduled_broadcasts',
  'wa_media_library', 'wa_bot_ignore_list', 'whatsapp_templates',
  'ai_assistant_chats', 'ai_generation_history', 'ai_usage_log'
];

function ensureMultiTenantColumns(extraTables = []) {
  const targets = Array.from(new Set([...MULTI_TENANT_TABLES, ...extraTables]));
  for (const tbl of targets) {
    try {
      const exists = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(tbl);
      if (!exists) continue;
      const cols = db.prepare(`PRAGMA table_info("${tbl}")`).all().map(c => c.name);
      if (!cols.includes('cafe_id')) {
        db.exec(`ALTER TABLE "${tbl}" ADD COLUMN cafe_id TEXT DEFAULT 'townside'`);
        db.exec(`UPDATE "${tbl}" SET cafe_id = 'townside' WHERE cafe_id IS NULL OR cafe_id = ''`);
      }
      db.exec(`CREATE INDEX IF NOT EXISTS "idx_${tbl}_cafe_id" ON "${tbl}"(cafe_id)`);
    } catch (err) {
      console.warn(`[Multi-Tenant] Column migration warning for ${tbl}:`, err.message);
    }
  }
}

function migrateUniqueConstraintsForMultiTenant() {
  // Rebuild tables that previously had global single-column UNIQUE constraints
  // so multiple cafes can independently create T1, pizza slug, promo codes, etc.
  const rebuildSpecs = [
    {
      table: 'categories',
      needsCheck: (sql) => /slug\s+TEXT\s+UNIQUE/i.test(sql) && !/UNIQUE\s*\(\s*cafe_id\s*,\s*slug\s*\)/i.test(sql),
      rewriteSql: (sql) => sql.replace(/slug\s+TEXT\s+UNIQUE(\s+NOT\s+NULL)?/i, 'slug TEXT$1').replace(/\)\s*;?\s*$/, ', UNIQUE(cafe_id, slug))')
    },
    {
      table: 'tables',
      needsCheck: (sql) => /table_number\s+TEXT[^,]*UNIQUE/i.test(sql) && !/UNIQUE\s*\(\s*cafe_id\s*,\s*table_number\s*\)/i.test(sql),
      rewriteSql: (sql) => sql.replace(/table_number\s+TEXT(\s+NOT\s+NULL)?\s+UNIQUE/i, 'table_number TEXT$1').replace(/\)\s*;?\s*$/, ', UNIQUE(cafe_id, table_number))')
    },
    {
      table: 'customers',
      needsCheck: (sql) => /phone\s+TEXT\s+UNIQUE/i.test(sql) && !/UNIQUE\s*\(\s*cafe_id\s*,\s*phone\s*\)/i.test(sql),
      rewriteSql: (sql) => sql.replace(/phone\s+TEXT\s+UNIQUE/i, 'phone TEXT').replace(/\)\s*;?\s*$/, ', UNIQUE(cafe_id, phone))')
    },
    {
      table: 'orders',
      needsCheck: (sql) => /order_number\s+TEXT\s+UNIQUE/i.test(sql) && !/UNIQUE\s*\(\s*cafe_id\s*,\s*order_number\s*\)/i.test(sql),
      rewriteSql: (sql) => sql.replace(/order_number\s+TEXT\s+UNIQUE(\s+NOT\s+NULL)?/i, 'order_number TEXT$1').replace(/\)\s*;?\s*$/, ', UNIQUE(cafe_id, order_number))')
    },
    {
      table: 'combo_offers',
      needsCheck: (sql) => /code\s+TEXT\s+UNIQUE/i.test(sql) && !/UNIQUE\s*\(\s*cafe_id\s*,\s*code\s*\)/i.test(sql),
      rewriteSql: (sql) => sql.replace(/code\s+TEXT\s+UNIQUE/i, 'code TEXT').replace(/\)\s*;?\s*$/, ', UNIQUE(cafe_id, code))')
    },
    {
      table: 'cash_reconciliation',
      needsCheck: (sql) => /business_date\s+TEXT[^,]*UNIQUE/i.test(sql) && !/UNIQUE\s*\(\s*cafe_id\s*,\s*business_date\s*\)/i.test(sql),
      rewriteSql: (sql) => sql.replace(/business_date\s+TEXT(\s+NOT\s+NULL)?\s+UNIQUE/i, 'business_date TEXT$1').replace(/\)\s*;?\s*$/, ', UNIQUE(cafe_id, business_date))')
    },
    {
      table: 'themes',
      needsCheck: (sql) => /slug\s+TEXT\s+UNIQUE/i.test(sql) && !/UNIQUE\s*\(\s*cafe_id\s*,\s*slug\s*\)/i.test(sql),
      rewriteSql: (sql) => sql.replace(/slug\s+TEXT\s+UNIQUE(\s+NOT\s+NULL)?/i, 'slug TEXT$1').replace(/\)\s*;?\s*$/, ', UNIQUE(cafe_id, slug))')
    },
    {
      table: 'saved_themes',
      needsCheck: (sql) => /name\s+TEXT[^,]*UNIQUE/i.test(sql) && !/UNIQUE\s*\(\s*cafe_id\s*,\s*name\s*\)/i.test(sql),
      rewriteSql: (sql) => sql.replace(/name\s+TEXT(\s+NOT\s+NULL)?\s+UNIQUE/i, 'name TEXT$1').replace(/\)\s*;?\s*$/, ', UNIQUE(cafe_id, name))')
    },
    {
      table: 'expense_categories',
      needsCheck: (sql) => /name\s+TEXT[^,]*UNIQUE/i.test(sql) && !/UNIQUE\s*\(\s*cafe_id\s*,\s*name\s*\)/i.test(sql),
      rewriteSql: (sql) => sql.replace(/name\s+TEXT(\s+NOT\s+NULL)?\s+UNIQUE/i, 'name TEXT$1').replace(/\)\s*;?\s*$/, ', UNIQUE(cafe_id, name))')
    },
    {
      table: 'purchase_orders',
      needsCheck: (sql) => /po_number\s+TEXT[^,]*UNIQUE/i.test(sql) && !/UNIQUE\s*\(\s*cafe_id\s*,\s*po_number\s*\)/i.test(sql),
      rewriteSql: (sql) => sql.replace(/po_number\s+TEXT(\s+NOT\s+NULL)?\s+UNIQUE/i, 'po_number TEXT$1').replace(/\)\s*;?\s*$/, ', UNIQUE(cafe_id, po_number))')
    }
  ];

  for (const spec of rebuildSpecs) {
    try {
      const row = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name=?").get(spec.table);
      if (!row || !row.sql || !spec.needsCheck(row.sql)) continue;

      const newSql = spec.rewriteSql(row.sql).replace(new RegExp(`CREATE\\s+TABLE\\s+(IF\\s+NOT\\s+EXISTS\\s+)?["'\`]?${spec.table}["'\`]?`, 'i'), `CREATE TABLE "${spec.table}__mt_new"`);
      const cols = db.prepare(`PRAGMA table_info("${spec.table}")`).all().map(c => `"${c.name}"`).join(', ');

      db.pragma('foreign_keys = OFF');
      const tx = db.transaction(() => {
        db.exec(newSql);
        db.exec(`INSERT INTO "${spec.table}__mt_new" (${cols}) SELECT ${cols} FROM "${spec.table}"`);
        db.exec(`DROP TABLE "${spec.table}"`);
        db.exec(`ALTER TABLE "${spec.table}__mt_new" RENAME TO "${spec.table}"`);
        db.exec(`CREATE INDEX IF NOT EXISTS "idx_${spec.table}_cafe_id" ON "${spec.table}"(cafe_id)`);
      });
      tx();
      db.pragma('foreign_keys = ON');
      console.log(`✅ [Multi-Tenant] Migrated UNIQUE constraint on "${spec.table}" to UNIQUE(cafe_id, ...)`);
    } catch (err) {
      try { db.pragma('foreign_keys = ON'); } catch (_) {}
      console.warn(`[Multi-Tenant] Rebuild warning for ${spec.table}:`, err.message);
    }
  }
}

function getCafeSettings(cafeId = null) {
  const id = String(cafeId || getActiveCafeId() || 'townside').trim() || 'townside';
  const primary = db.prepare('SELECT * FROM settings WHERE id = 1').get() || {};
  if (id === 'townside') {
    return Object.assign({}, primary, {
      cafe_id: 'townside',
      cafe_logo_fallback: tenantDefaults.initialsLogoDataUri(primary.cafe_name || 'Townside Cafe', '#10b981')
    });
  }

  let cafeRow = null;
  try {
    cafeRow = db.prepare('SELECT * FROM cafes WHERE id = ? OR slug = ?').get(id, id);
  } catch (_) {}
  const resolvedId = cafeRow ? cafeRow.id : id;

  let stored = {};
  try {
    const cs = db.prepare('SELECT settings_json FROM cafe_settings WHERE cafe_id = ?').get(resolvedId);
    if (cs && cs.settings_json) {
      stored = JSON.parse(cs.settings_json);
    }
  } catch (_) {}

  const slug = cafeRow?.slug || resolvedId;
  const defaults = {
    id: 1,
    cafe_id: resolvedId,
    cafe_name: cafeRow?.name || 'Cafe',
    cafe_tagline: tenantDefaults.resolveTagline(resolvedId, cafeRow?.tagline),
    cafe_food_type: tenantDefaults.resolveFoodType(resolvedId, cafeRow?.food_type),
    cafe_logo: tenantDefaults.resolveLogo(resolvedId, cafeRow?.logo),
    cafe_currency: cafeRow?.currency || '₹',
    currency_symbol: cafeRow?.currency || '₹',
    cafe_phone: cafeRow?.phone || '',
    cafe_email: cafeRow?.email || '',
    cafe_address: cafeRow?.address || cafeRow?.city || '',
    chef_whatsapp: cafeRow?.phone || '',
    gst_number: '',
    tax_rate: 0,
    service_charge: 0,
    upi_id: cafeRow?.upi_id || '',
    upi_merchant_name: cafeRow?.upi_merchant_name || cafeRow?.name || '',
    upi_qr_image: '',
    receipt_footer: `Thank you for visiting ${cafeRow?.name || 'our cafe'}!`,
    manager_passcode: null,
    passcode_enabled: 1,
    active_theme: 'classic',
    theme_greeting: '',
    theme_banner_active: 0,
    theme_banner_text: '',
    theme_config: JSON.stringify({
      palette: { accent: cafeRow?.theme_color || '#f5c842', gold: cafeRow?.theme_color || '#f5c842' },
      logo: { image: tenantDefaults.resolveLogo(resolvedId, cafeRow?.logo) }
    }),
    greeting_position: 'top',
    header_style: '{}',
    footer_config: '{}',
    font_config: '{}',
    menu_section_visibility: '{}',
    whatsapp_auto_send_customer: 1,
    whatsapp_auto_send_chef: 1,
    whatsapp_auto_birthday: 1,
    whatsapp_auto_menu: 1,
    whatsapp_auto_feedback: 1,
    whatsapp_auto_loyalty: 1,
    whatsapp_auto_greeting: 1,
    whatsapp_incoming_bot: 1,
    wa_auto_prep_remind: 1,
    whatsapp_menu_url: `https://townsidecafe.in/Menu/?cafe=${encodeURIComponent(slug)}`
  };

  const cafeName = stored.cafe_name || cafeRow?.name || defaults.cafe_name;
  const cafeLogo = tenantDefaults.resolveLogo(resolvedId, stored.cafe_logo, cafeRow?.logo);
  const merged = Object.assign({}, defaults, stored, {
    cafe_id: resolvedId,
    cafe_name: cafeName,
    cafe_tagline: tenantDefaults.resolveTagline(resolvedId, stored.cafe_tagline, cafeRow?.tagline),
    cafe_food_type: tenantDefaults.resolveFoodType(resolvedId, stored.cafe_food_type, cafeRow?.food_type),
    cafe_logo: cafeLogo,
    // Shown wherever a logo is needed and the business has not uploaded one.
    cafe_logo_fallback: tenantDefaults.initialsLogoDataUri(cafeName, cafeRow?.theme_color),
    cafe_phone: stored.cafe_phone || cafeRow?.phone || defaults.cafe_phone,
    cafe_email: stored.cafe_email !== undefined ? stored.cafe_email : (cafeRow?.email || ''),
    cafe_address: stored.cafe_address !== undefined ? stored.cafe_address : (cafeRow?.address || '')
  });
  // A theme config saved before Phase 4b may still point at the platform's built-in logo.
  try {
    const tc = typeof merged.theme_config === 'string' ? JSON.parse(merged.theme_config) : merged.theme_config;
    if (tc && tc.logo && typeof tc.logo === 'object' && tc.logo.image !== undefined) {
      const img = tenantDefaults.resolveLogo(resolvedId, tc.logo.image);
      if (img !== tc.logo.image) { tc.logo.image = img; merged.theme_config = JSON.stringify(tc); }
    }
  } catch (_) {}
  return merged;
}

function updateCafeSettings(cafeId = null, patch = {}) {
  const id = String(cafeId || getActiveCafeId() || 'townside').trim() || 'townside';
  const cleanPatch = Object.assign({}, patch);
  delete cleanPatch.id;
  delete cleanPatch.cafe_id;

  if (id === 'townside') {
    const sCols = db.prepare('PRAGMA table_info(settings)').all().map(c => c.name);
    const keys = Object.keys(cleanPatch).filter(k => sCols.includes(k) && cleanPatch[k] !== undefined);
    if (keys.length > 0) {
      const sets = keys.map(k => `"${k}" = ?`).join(', ');
      db.prepare(`UPDATE settings SET ${sets}, updated_at = CURRENT_TIMESTAMP WHERE id = 1`).run(...keys.map(k => cleanPatch[k]));
    }
    try {
      db.prepare(`UPDATE cafes SET name = COALESCE(?, name), tagline = COALESCE(?, tagline), food_type = COALESCE(?, food_type), logo = COALESCE(?, logo), phone = COALESCE(?, phone), email = COALESCE(?, email), address = COALESCE(?, address), upi_id = COALESCE(?, upi_id), upi_merchant_name = COALESCE(?, upi_merchant_name) WHERE id = 'townside'`)
        .run(cleanPatch.cafe_name ?? null, cleanPatch.cafe_tagline ?? null, cleanPatch.cafe_food_type ?? null, cleanPatch.cafe_logo ?? null, cleanPatch.cafe_phone ?? null, cleanPatch.cafe_email ?? null, cleanPatch.cafe_address ?? null, cleanPatch.upi_id ?? null, cleanPatch.upi_merchant_name ?? null);
    } catch (_) {}
    return getCafeSettings('townside');
  }

  let existing = {};
  try {
    const row = db.prepare('SELECT settings_json FROM cafe_settings WHERE cafe_id = ?').get(id);
    if (row && row.settings_json) existing = JSON.parse(row.settings_json);
  } catch (_) {}

  const merged = Object.assign({}, existing, cleanPatch);
  db.prepare(`
    INSERT INTO cafe_settings (cafe_id, settings_json, updated_at)
    VALUES (?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(cafe_id) DO UPDATE SET settings_json = excluded.settings_json, updated_at = CURRENT_TIMESTAMP
  `).run(id, JSON.stringify(merged));

  try {
    db.prepare(`
      UPDATE cafes SET
        name = COALESCE(?, name),
        tagline = COALESCE(?, tagline),
        food_type = COALESCE(?, food_type),
        logo = COALESCE(?, logo),
        phone = COALESCE(?, phone),
        email = COALESCE(?, email),
        address = COALESCE(?, address),
        upi_id = COALESCE(?, upi_id),
        upi_merchant_name = COALESCE(?, upi_merchant_name),
        manager_passcode = COALESCE(?, manager_passcode)
      WHERE id = ?
    `).run(
      cleanPatch.cafe_name ?? null,
      cleanPatch.cafe_tagline ?? null,
      cleanPatch.cafe_food_type ?? null,
      cleanPatch.cafe_logo ?? null,
      cleanPatch.cafe_phone ?? null,
      cleanPatch.cafe_email ?? null,
      cleanPatch.cafe_address ?? null,
      cleanPatch.upi_id ?? null,
      cleanPatch.upi_merchant_name ?? null,
      cleanPatch.manager_passcode ?? null,
      id
    );
  } catch (_) {}

  return getCafeSettings(id);
}

function provisionNewCafeData(cafeRow) {
  if (!cafeRow || !cafeRow.id || cafeRow.id === 'townside') return;
  const cafeId = cafeRow.id;
  const slug = cafeRow.slug || cafeId;
  const menuUrl = `https://townsidecafe.in/Menu/?cafe=${encodeURIComponent(slug)}`;

  const { hashSecret, isHashedSecret } = require('./security');
  const rawPin = String(cafeRow.manager_passcode || '').trim();
  const pinHash = cafeRow.manager_passcode_hash || (rawPin && rawPin !== '[HASHED]' ? (isHashedSecret(rawPin) ? rawPin : hashSecret(rawPin)) : null);
  updateCafeSettings(cafeId, {
    cafe_name: cafeRow.name,
    cafe_tagline: tenantDefaults.resolveTagline(cafeId, cafeRow.tagline),
    cafe_food_type: tenantDefaults.resolveFoodType(cafeId, cafeRow.food_type),
    cafe_logo: tenantDefaults.resolveLogo(cafeId, cafeRow.logo),
    cafe_phone: cafeRow.phone || '',
    cafe_email: cafeRow.email || '',
    cafe_address: cafeRow.address || cafeRow.city || '',
    chef_whatsapp: cafeRow.phone || '',
    manager_passcode: '[HASHED]',
    manager_passcode_hash: pinHash,
    whatsapp_menu_url: menuUrl
  });

  // Seed 6 starter tables for new cafe if none exist
  try {
    const tCnt = db.prepare('SELECT COUNT(*) as c FROM tables WHERE cafe_id = ?').get(cafeId)?.c || 0;
    if (tCnt === 0) {
      const ins = db.prepare('INSERT INTO tables (cafe_id, table_number, capacity, status) VALUES (?, ?, ?, ?)');
      for (let i = 1; i <= 6; i++) {
        ins.run(cafeId, `T${i}`, 4, 'free');
      }
    }
  } catch (e) {
    console.warn('[Multi-Tenant] Table provisioning warning:', e.message);
  }

  // Seed default expense categories for new cafe
  try {
    const eCnt = db.prepare('SELECT COUNT(*) as c FROM expense_categories WHERE cafe_id = ?').get(cafeId)?.c || 0;
    if (eCnt === 0) {
      const insE = db.prepare('INSERT OR IGNORE INTO expense_categories (cafe_id, name, icon, sort_order) VALUES (?, ?, ?, ?)');
      [['Rent', '🏠', 1], ['Electricity', '⚡', 2], ['Staff Wages', '👥', 3], ['Raw Material', '🛒', 4], ['Other', '💼', 5]]
        .forEach(([n, ic, s]) => insE.run(cafeId, n, ic, s));
    }
  } catch (_) {}

  // Starter WhatsApp auto-replies and templates. They hold placeholders ({cafe}, {menu},
  // {menu_highlights}, {offers}, {address}) that are filled from this business's own live
  // menu, offers and settings each time a message is sent (backend/businessProfile.js).
  try {
    const { defaultAutoReplies, defaultTemplates } = require('./businessProfile');
    const has = (t) => !!db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(t);
    if (has('wa_auto_replies')) {
      const arCnt = db.prepare('SELECT COUNT(*) as c FROM wa_auto_replies WHERE cafe_id = ?').get(cafeId)?.c || 0;
      if (arCnt === 0) {
        const insAr = db.prepare('INSERT INTO wa_auto_replies (cafe_id, keyword, response, is_active, match_type) VALUES (?, ?, ?, 1, ?)');
        defaultAutoReplies().forEach(r => insAr.run(cafeId, r.keyword, r.response, r.match_type));
      }
    }
    if (has('wa_templates')) {
      const tCnt = db.prepare('SELECT COUNT(*) as c FROM wa_templates WHERE cafe_id = ?').get(cafeId)?.c || 0;
      if (tCnt === 0) {
        const insT = db.prepare('INSERT INTO wa_templates (cafe_id, name, category, icon, body) VALUES (?, ?, ?, ?, ?)');
        defaultTemplates().forEach(t => insT.run(cafeId, t.name, t.category, t.icon, t.body));
      }
    }
  } catch (e) {
    console.warn('[Multi-Tenant] WhatsApp starter provisioning warning:', e.message);
  }
}

module.exports = {
  db,
  init,
  tenantStorage,
  getActiveCafeId,
  ensureMultiTenantColumns,
  ensurePerformanceIndexes,
  PERFORMANCE_INDEXES,
  getCafeSettings,
  updateCafeSettings,
  provisionNewCafeData
};
