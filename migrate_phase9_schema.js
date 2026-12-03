// migrate_phase9_schema.js
const Database = require('better-sqlite3');
const path = require('path');

const db = new Database(path.join(__dirname, 'backend', 'cafe.db'));
db.pragma('journal_mode = WAL');

console.log('📦 Running Phase 9 Database Migrations...');

// 1. Create menu_attributes table
db.exec(`
  CREATE TABLE IF NOT EXISTS menu_attributes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    code TEXT NOT NULL UNIQUE,
    field_type TEXT DEFAULT 'select', -- 'select', 'radio', 'checkbox', 'text'
    category_ids TEXT DEFAULT 'all',  -- 'all' or comma-separated category IDs e.g. '2,4'
    is_required INTEGER DEFAULT 0,
    sort_order INTEGER DEFAULT 0,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS menu_attribute_options (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    attribute_id INTEGER NOT NULL,
    label TEXT NOT NULL,
    price_delta REAL DEFAULT 0,
    is_default INTEGER DEFAULT 0,
    sort_order INTEGER DEFAULT 0,
    FOREIGN KEY (attribute_id) REFERENCES menu_attributes (id) ON DELETE CASCADE
  );
`);

// 2. Add columns to settings table if missing
const cols = db.prepare('PRAGMA table_info(settings)').all().map(c => c.name);
const addCol = (name, type, dflt) => {
  if (!cols.includes(name)) {
    console.log(`Adding column "${name}" to settings...`);
    db.prepare(`ALTER TABLE settings ADD COLUMN ${name} ${type} DEFAULT ${dflt}`).run();
  }
};

addCol('ai_provider', 'TEXT', "'omniroute'");
addCol('omniroute_url', 'TEXT', "'http://localhost:20128/v1'");
addCol('omniroute_api_key', 'TEXT', 'NULL');
addCol('omniroute_model', 'TEXT', "'gemini-1.5-flash'");
addCol('ai_custom_system_prompt', 'TEXT', 'NULL');
addCol('overhead_pct', 'REAL', '12.0');

// 3. Ensure settings row 1 has valid cafe info (not null)
const cur = db.prepare('SELECT * FROM settings WHERE id = 1').get();
if (cur) {
  db.prepare(`
    UPDATE settings SET
      cafe_name = COALESCE(cafe_name, 'Townside Cafe'),
      cafe_address = COALESCE(cafe_address, 'Bhanguri Mor, Dalhousie Road, Bhatwan, Nalloh – 145022'),
      cafe_phone = COALESCE(cafe_phone, '7696639192'),
      cafe_email = COALESCE(cafe_email, 'info@townsidecafe.in'),
      currency_symbol = COALESCE(currency_symbol, '₹'),
      tax_rate = COALESCE(tax_rate, 0),
      service_charge = COALESCE(service_charge, 0)
    WHERE id = 1
  `).run();
}

// 4. Seed default attributes if empty
const attrCount = db.prepare('SELECT count(*) as c FROM menu_attributes').get().c;
if (attrCount === 0) {
  console.log('Seeding standard cafe attributes...');
  
  const insertAttr = db.prepare(`
    INSERT INTO menu_attributes (name, code, field_type, category_ids, is_required, sort_order)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  const insertOpt = db.prepare(`
    INSERT INTO menu_attribute_options (attribute_id, label, price_delta, is_default, sort_order)
    VALUES (?, ?, ?, ?, ?)
  `);

  // Attribute 1: Spice Level
  const a1 = insertAttr.run('Spice Level', 'spice_level', 'radio', '2,3,5,8', 1, 1).lastInsertRowid;
  insertOpt.run(a1, 'Mild (No Chilli)', 0, 0, 1);
  insertOpt.run(a1, 'Medium Spicy', 0, 1, 2);
  insertOpt.run(a1, 'Extra Hot & Spicy 🔥', 0, 0, 3);

  // Attribute 2: Pizza Crust
  const a2 = insertAttr.run('Pizza Crust Type', 'pizza_crust', 'select', '4', 1, 2).lastInsertRowid;
  insertOpt.run(a2, 'Hand Tossed Classic', 0, 1, 1);
  insertOpt.run(a2, 'Thin & Crispy Crust', 20, 0, 2);
  insertOpt.run(a2, 'Cheese Burst Crust 🧀', 45, 0, 3);

  // Attribute 3: Beverage Temperature
  const a3 = insertAttr.run('Beverage Style', 'beverage_temp', 'radio', '11,12,13', 1, 3).lastInsertRowid;
  insertOpt.run(a3, 'Hot Brewed', 0, 1, 1);
  insertOpt.run(a3, 'Iced / Chilled', 15, 0, 2);

  // Attribute 4: Sweetness Level
  const a4 = insertAttr.run('Sweetness Level', 'sweetness', 'select', '9,10,11,12,13', 0, 4).lastInsertRowid;
  insertOpt.run(a4, 'Standard Sweetness', 0, 1, 1);
  insertOpt.run(a4, 'Less Sweet (50%)', 0, 0, 2);
  insertOpt.run(a4, 'Zero Sugar / Stevia', 10, 0, 3);

  // Attribute 5: Extra Add-ons
  const a5 = insertAttr.run('Extra Add-ons', 'extra_addons', 'checkbox', 'all', 0, 5).lastInsertRowid;
  insertOpt.run(a5, 'Extra Melted Cheese Slice', 25, 0, 1);
  insertOpt.run(a5, 'Peri Peri Seasoning Dust', 15, 0, 2);
  insertOpt.run(a5, 'Extra Dip (Tandoori/Mint Mayo)', 20, 0, 3);
}

console.log('✅ Phase 9 Database Migrations Complete!');

