const Database = require('better-sqlite3');
const db = new Database('backend/cafe.db');

// Ensure 'Custom & Special' category exists
let customCat = db.prepare("SELECT id FROM categories WHERE slug = 'custom-special'").get();
if (!customCat) {
  const info = db.prepare("INSERT INTO categories (name, slug, icon, sort_order) VALUES ('Special & Custom', 'custom-special', '✨', 99)").run();
  customCat = { id: info.lastInsertRowid };
  console.log('✅ Created "Special & Custom" category ID:', customCat.id);
}

// Ensure placeholder item 999999 exists
let placeholder = db.prepare("SELECT id FROM menu_items WHERE id = 999999").get();
if (!placeholder) {
  db.prepare(`
    INSERT INTO menu_items (id, category_id, name, description, price, cost, prep_time, veg, available, kitchen_display)
    VALUES (999999, ?, 'Off-Menu Custom / Special Item', 'Custom item or promotional deal added from POS', 0, 0, 10, 1, 1, 1)
  `).run(customCat.id);
  console.log('✅ Created placeholder menu item ID 999999');
} else {
  console.log('ℹ️ Placeholder menu item 999999 already exists');
}

db.close();

