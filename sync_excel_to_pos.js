/**
 * sync_excel_to_pos.js
 * Safely imports and synchronizes all 40 items, recipes, ingredients and pricing
 * from Townside_Cafe_Master_Sheet.xlsx into cafe.db without losing existing orders.
 */

const xlsx = require('xlsx');
const path = require('path');
const fs = require('fs');
const Database = require('better-sqlite3');

const DB_PATH = path.join(__dirname, 'backend', 'cafe.db');
const BACKUP_PATH = path.join(__dirname, 'backend', `cafe_pre_excel_sync_${Date.now()}.db`);

// Step 1: Safe Backup
console.log('🔄 Creating database backup...');
fs.copyFileSync(DB_PATH, BACKUP_PATH);
console.log(`✅ Backup saved to: ${BACKUP_PATH}\n`);

const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

// Read Excel
console.log('📖 Reading Townside_Cafe_Master_Sheet.xlsx...');
const wb = xlsx.readFile(path.join(__dirname, 'Townside_Cafe_Master_Sheet.xlsx'));
const ws1 = wb.Sheets['1_Menu_&_Profitability'];
const rawRows = xlsx.utils.sheet_to_json(ws1, { defval: '' });

// ── Clean Master Items ──
const masterItems = [];

// Rows 0 to 35: Standard rows
for (let i = 0; i <= 35; i++) {
  const r = rawRows[i];
  if (!r) continue;
  const name = (r['Item Name'] || '').trim();
  const cat = (r['Category'] || '').trim();
  const cost = parseFloat(r['Making Cost (₹)']) || 0;
  const price = parseFloat(r['Selling Price (₹)']) || 0;
  const ingredients = (r['Ingredients'] || '').trim();
  const qty = (r['Quantity'] || '').trim();

  if (name && cat && price > 0) {
    masterItems.push({
      category: cat,
      name,
      ingredients,
      portion: qty || '1 portion',
      cost,
      price
    });
  }
}

// Rows 37 to 40 (Pizza rows with shifted columns)
// In sheet: Row 38 = Margherita, 39 = Exotic, 40 = Premium, 41 = Desi
const pizzaSpecs = [
  { name: 'Margherita Pizza (7")', cost: 76, price: 159, ingredients: 'Pizza Base, Pizza Sauce, Mozzarella Cheese' },
  { name: 'Exotic Range Pizza (7")', cost: 77, price: 169, ingredients: 'Pizza Base, Pizza Sauce, Mozzarella Cheese, Onion, capsicum, corn' },
  { name: 'Premium Range Pizza (7")', cost: 79, price: 179, ingredients: 'Pizza Base, Pizza Sauce, Mozzarella Cheese, Premium veggies, paneer, mushroom' },
  { name: 'Desi Range Pizza (7")', cost: 88, price: 209, ingredients: 'Pizza Base, Makhni/Tandoori Sauce, Mozzarella Cheese, Paneer, veggies' },
];

pizzaSpecs.forEach(p => {
  masterItems.push({
    category: 'Pizza',
    name: p.name,
    ingredients: p.ingredients,
    portion: 'Small (7")',
    cost: p.cost,
    price: p.price
  });
});

console.log(`✅ Loaded ${masterItems.length} valid master items from Excel.\n`);

// ── Category Mapping ──
const catConfig = {
  'Burgers':              { slug: 'burgers', icon: '🍔', color: '#e85d4a', order: 2 },
  'Sandwich':             { slug: 'sandwiches', icon: '🥪', color: '#5b8dd9', order: 3 },
  'Pasta':                { slug: 'pasta', icon: '🍝', color: '#4ecdc4', order: 4 },
  'Garlic Bread':         { slug: 'garlic', icon: '🥖', color: '#d97b5b', order: 5 },
  'Signature Wraps':      { slug: 'wraps', icon: '🌯', color: '#5ab85a', order: 6 },
  'Maggi Mania':          { slug: 'maggi', icon: '🍜', color: '#d4a843', order: 7 },
  'Crispy Bites & Sides': { slug: 'sides', icon: '🍟', color: '#4a9bd4', order: 8 },
  'Sweet Cravings':       { slug: 'sweets', icon: '🍰', color: '#d45b9b', order: 9 },
  'Shakes':               { slug: 'shakes', icon: '🥤', color: '#8b5bd4', order: 10 },
  'Coffee & Tea':         { slug: 'tea', icon: '☕', color: '#5b4a3f', order: 11 },
  'Pizza':                { slug: 'pizza', icon: '🍕', color: '#7c5cbf', order: 12 },
};

// Ensure categories exist
const getOrInsertCat = (catName) => {
  let cat = db.prepare('SELECT id FROM categories WHERE LOWER(TRIM(name)) = LOWER(?) OR slug = ?').get(catName, catConfig[catName]?.slug || catName.toLowerCase());
  if (!cat) {
    const cfg = catConfig[catName] || { icon: '🍽️', color: '#888888', order: 20, slug: catName.toLowerCase() };
    const info = db.prepare('INSERT INTO categories (name, slug, color, icon, sort_order, active) VALUES (?, ?, ?, ?, ?, 1)')
      .run(catName, cfg.slug, cfg.color, cfg.icon, cfg.order);
    return info.lastInsertRowid;
  }
  return cat.id;
};

// ── Inventory Ingredients Setup ──
console.log('📦 Setting up inventory items for recipe costing...');
const insertOrGetInv = (name, unit, costPerUnit) => {
  let item = db.prepare('SELECT id, cost_per_unit FROM inventory_items WHERE LOWER(TRIM(name)) = LOWER(?)').get(name.trim());
  if (!item) {
    const info = db.prepare('INSERT INTO inventory_items (name, unit, current_stock, min_stock, cost_per_unit, active) VALUES (?, ?, 50, 10, ?, 1)')
      .run(name.trim(), unit || 'pcs', costPerUnit || 10);
    return info.lastInsertRowid;
  } else if (costPerUnit && item.cost_per_unit === 0) {
    db.prepare('UPDATE inventory_items SET cost_per_unit = ? WHERE id = ?').run(costPerUnit, item.id);
  }
  return item.id;
};

// Common ingredients with unit costs
const commonIngs = {
  'Burger Bun': { unit: 'pcs', cost: 8 },
  'Herb Chilli Patty': { unit: 'pcs', cost: 15 },
  'Aloo Tikki': { unit: 'pcs', cost: 12 },
  'Fried Paneer Patty': { unit: 'pcs', cost: 35 },
  'Grilled Paneer': { unit: 'kg', cost: 300 },
  'Cheese Slice': { unit: 'pcs', cost: 12 },
  'Mozzarella Cheese': { unit: 'kg', cost: 320 },
  'White Cheese Dressing': { unit: 'kg', cost: 220 },
  'Bread Slices (Pair)': { unit: 'pair', cost: 10 },
  'Penne Pasta (Dry)': { unit: 'kg', cost: 90 },
  'Pizza Base (7")': { unit: 'pcs', cost: 25 },
  'Pizza Pasta Sauce': { unit: 'kg', cost: 120 },
  'Tandoori Sauce': { unit: 'kg', cost: 140 },
  'Peri-Peri Sauce': { unit: 'kg', cost: 140 },
  'Chilli Garlic Sauce': { unit: 'kg', cost: 120 },
  'Mayonnaise': { unit: 'kg', cost: 110 },
  'Maggi Noodles Pack': { unit: 'pcs', cost: 14 },
  'French Fries (Frozen)': { unit: 'kg', cost: 110 },
  'Veggie Nuggets': { unit: 'pcs', cost: 4.5 },
  'Veggie Strips': { unit: 'pcs', cost: 7.5 },
  'Chocolate Brownie Piece': { unit: 'pcs', cost: 35 },
  'Milk': { unit: 'liters', cost: 55 },
  'Coffee Powder / Beans': { unit: 'kg', cost: 800 },
  'Tea Leaves': { unit: 'kg', cost: 320 },
  'Tortilla Wrap': { unit: 'pcs', cost: 15 },
  'Butter': { unit: 'kg', cost: 480 },
  'Mixed Fresh Veggies': { unit: 'kg', cost: 50 },
};

const invIdMap = {};
for (const [name, spec] of Object.entries(commonIngs)) {
  invIdMap[name] = insertOrGetInv(name, spec.unit, spec.cost);
}

// ── Upsert Menu Items and Recipes ──
console.log('🍽️ Syncing Menu Items & Recipes...');
let updatedCount = 0;
let insertedCount = 0;
let recipeCount = 0;

const upsertStmt = db.transaction(() => {
  masterItems.forEach((item, idx) => {
    const catId = getOrInsertCat(item.category);
    const desc = `Ingredients: ${item.ingredients} | Portion: ${item.portion}`;

    // Check if exact item already exists
    let existing = db.prepare('SELECT id FROM menu_items WHERE LOWER(TRIM(name)) = LOWER(?)').get(item.name.trim());
    let menuItemId;

    if (existing) {
      db.prepare(`
        UPDATE menu_items
        SET category_id = ?, description = ?, price = ?, cost = ?, available = 1, sort_order = ?
        WHERE id = ?
      `).run(catId, desc, item.price, item.cost, idx + 1, existing.id);
      menuItemId = existing.id;
      updatedCount++;
    } else {
      const info = db.prepare(`
        INSERT INTO menu_items (category_id, name, description, price, cost, prep_time, veg, available, featured, sort_order, kitchen_display)
        VALUES (?, ?, ?, ?, ?, 10, 1, 1, 1, ?, 1)
      `).run(catId, item.name.trim(), desc, item.price, item.cost, idx + 1);
      menuItemId = info.lastInsertRowid;
      insertedCount++;
    }

    // Link or update Recipe
    let recipe = db.prepare('SELECT id FROM recipes WHERE menu_item_id = ?').get(menuItemId);
    let recipeId;
    if (!recipe) {
      const rInfo = db.prepare('INSERT INTO recipes (menu_item_id, yield_qty, notes) VALUES (?, 1, ?)').run(menuItemId, item.ingredients);
      recipeId = rInfo.lastInsertRowid;
      recipeCount++;
    } else {
      recipeId = recipe.id;
      db.prepare('UPDATE recipes SET notes = ? WHERE id = ?').run(item.ingredients, recipeId);
    }

    // Clear old recipe ingredients and add basic linked ingredient
    db.prepare('DELETE FROM recipe_ingredients WHERE recipe_id = ?').run(recipeId);

    // Map primary ingredient for cost tracking
    let primaryIngId = null;
    if (item.category === 'Burgers') primaryIngId = invIdMap['Burger Bun'];
    else if (item.category === 'Sandwich') primaryIngId = invIdMap['Bread Slices (Pair)'];
    else if (item.category === 'Pasta') primaryIngId = invIdMap['Penne Pasta (Dry)'];
    else if (item.category === 'Pizza') primaryIngId = invIdMap['Pizza Base (7")'];
    else if (item.category === 'Maggi Mania') primaryIngId = invIdMap['Maggi Noodles Pack'];
    else if (item.category === 'Signature Wraps') primaryIngId = invIdMap['Tortilla Wrap'];
    else if (item.category === 'Crispy Bites & Sides') primaryIngId = invIdMap['French Fries (Frozen)'];
    else if (item.category === 'Sweet Cravings') primaryIngId = invIdMap['Chocolate Brownie Piece'];
    else if (item.category === 'Shakes' || item.category === 'Coffee & Tea') primaryIngId = invIdMap['Milk'];
    else primaryIngId = invIdMap['Mixed Fresh Veggies'];

    if (primaryIngId) {
      // Calculate a quantity factor so recipe calculation reflects the Excel making cost
      const ingCost = db.prepare('SELECT cost_per_unit FROM inventory_items WHERE id = ?').get(primaryIngId).cost_per_unit || 10;
      const calcQty = item.cost > 0 && ingCost > 0 ? parseFloat((item.cost / ingCost).toFixed(3)) : 1;
      db.prepare('INSERT INTO recipe_ingredients (recipe_id, inventory_item_id, quantity) VALUES (?, ?, ?)')
        .run(recipeId, primaryIngId, calcQty);
    }
  });
});

upsertStmt();

console.log(`\n🎉 SYNC COMPLETED SUCCESSFULLY:`);
console.log(`   • Updated Menu Items: ${updatedCount}`);
console.log(`   • Inserted Menu Items: ${insertedCount}`);
console.log(`   • Recipes Configured: ${masterItems.length}`);
console.log(`   • Existing Orders Preserved: ${db.prepare('SELECT COUNT(*) as c FROM orders').get().c}`);
console.log(`   • Total Menu Items in POS: ${db.prepare('SELECT COUNT(*) as c FROM menu_items').get().c}`);

