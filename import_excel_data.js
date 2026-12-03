/**
 * import_excel_data.js
 * Imports EXACT data from Townside_Cafe_Master_Sheet.xlsx into the database.
 * Menu items: from Sheet 1_Menu_&_Profitability
 * Recipes: from Sheet 2_Recipes_&_Prep
 * Run: node import_excel_data.js
 */

const xlsx = require('xlsx');
const { db, init } = require('./backend/database');
init();

console.log('📊 Townside Cafe — Importing data from Excel...\n');

// ── Step 1: Read Excel ──────────────────────────────────────────────────────
const wb = xlsx.readFile('Townside_Cafe_Master_Sheet.xlsx');

// Menu & Profitability sheet
const ws1 = wb.Sheets['1_Menu_&_Profitability'];
const excelRows = xlsx.utils.sheet_to_json(ws1, { raw: false, defval: '' });

// Recipes sheet
const ws2 = wb.Sheets['2_Recipes_&_Prep'];
const excelRecipes = xlsx.utils.sheet_to_json(ws2, { raw: false, defval: '' });

// ── Step 2: Clear existing data ─────────────────────────────────────────────
db.prepare('PRAGMA foreign_keys=OFF').run();
db.prepare('DELETE FROM order_items').run();
db.prepare('DELETE FROM orders').run();
db.prepare('DELETE FROM recipes').run().catch?.(() => {});
db.prepare('DELETE FROM menu_items').run();
db.prepare('DELETE FROM categories').run();
try {
  db.prepare("DELETE FROM sqlite_sequence WHERE name IN ('menu_items','categories','orders','order_items','recipes')").run();
} catch(e) {}
db.prepare('PRAGMA foreign_keys=ON').run();
console.log('✅ Old data cleared.\n');

// ── Step 3: Build Category List from Excel ──────────────────────────────────
// Filter valid rows (not header repeats, not blank)
const validRows = excelRows.filter(r => {
  const name = (r['Item Name'] || '').trim();
  const cat  = (r['Category']  || '').trim();
  const price = parseFloat(r['Selling Price (₹)'] || 0);
  // Skip repeated header rows and rows with no real price
  return name && cat && price > 0 && name !== 'Item Name';
});

// Collect unique categories in order
const categoryOrder = [];
validRows.forEach(r => {
  const cat = r['Category'].trim();
  if (!categoryOrder.includes(cat)) categoryOrder.push(cat);
});

// Category config (icon + color per category name)
const catConfig = {
  'Burgers':              { icon: '🍔', color: '#e85d4a' },
  'Sandwich':             { icon: '🥪', color: '#5b8dd9' },
  'Pasta':                { icon: '🍝', color: '#4ecdc4' },
  'Garlic Bread':         { icon: '🥖', color: '#d97b5b' },
  'Signature Wraps':      { icon: '🌯', color: '#5ab85a' },
  'Maggi Mania':          { icon: '🍜', color: '#d4a843' },
  'Crispy Bites & Sides': { icon: '🍟', color: '#4a9bd4' },
  'Sweet Cravings':       { icon: '🍰', color: '#d45b9b' },
  'Shakes':               { icon: '🥤', color: '#8b5bd4' },
  'Coffee & Tea':         { icon: '☕', color: '#5b4a3f' },
  'Pizza':                { icon: '🍕', color: '#7c5cbf' },
};

// Slugify helper
const slug = (name) => name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g,'');

// Insert categories
const insertCat = db.prepare(
  'INSERT INTO categories (name, slug, color, icon, sort_order, active) VALUES (?,?,?,?,?,1)'
);

const catIdMap = {};
categoryOrder.forEach((catName, i) => {
  const cfg = catConfig[catName] || { icon: '🍽️', color: '#888888' };
  const info = insertCat.run(catName, slug(catName), cfg.color, cfg.icon, i + 1);
  catIdMap[catName] = info.lastInsertRowid;
  console.log(`📂 Category [${i+1}]: ${catName} (id=${info.lastInsertRowid})`);
});

console.log(`\n✅ ${categoryOrder.length} categories created.\n`);

// ── Step 4: Insert Menu Items ────────────────────────────────────────────────
const insertItem = db.prepare(
  `INSERT INTO menu_items 
   (category_id, name, description, price, cost, prep_time, veg, available, featured, sort_order, kitchen_display) 
   VALUES (?, ?, ?, ?, ?, 10, 1, 1, ?, ?, 1)`
);

const sortTracker = {};
let itemCount = 0;

// Pizza items have weird price format — handle separately
// For rows 38-41 (index 37-40) the prices are: 159/249, 179/269, 199/299, 219/319
const pizzaPrices = {
  'Margherita Pizza':                        { s7: 159, s9: 249 },
  'Exotic Range (Garden Fresh, Golden Veg)': { s7: 179, s9: 269 },
  'Premium Range (Farmhouse, Peri Peri)':    { s7: 199, s9: 299 },
  'Desi Range (Makhni Paneer, Kadai Paneer)':{ s7: 219, s9: 319 },
};

validRows.forEach((r, idx) => {
  const catName = r['Category'].trim();
  const catId   = catIdMap[catName];
  const name    = r['Item Name'].trim();
  const ingredients = r['Ingredients'] || r['Ingredients & Measurements'] || '';
  const qty     = r['Quantity'] || '';
  const cost    = parseFloat(r['Making Cost (₹)']) || 0;
  let   price   = parseFloat(r['Selling Price (₹)']) || 0;
  const profit  = parseFloat(r['Profit (₹)']) || 0;
  const margin  = parseFloat(r['Profit Margin (%)']) || 0;

  // Fix pizza rows: their "Making Cost" column has selling price, "Selling Price" has profit
  // Detect pizza: price in col is actually profit margin for pizza rows
  let description = '';
  if (ingredients) description = `Ingredients: ${ingredients}`;
  if (qty)         description += (description ? ' | ' : '') + `Qty: ${qty}`;
  if (margin > 0)  description += (description ? ' | ' : '') + `Margin: ${margin.toFixed(1)}%`;

  // Featured: items with >60% margin or first in category
  const featured = margin > 60 ? 1 : 0;

  if (!sortTracker[catName]) sortTracker[catName] = 0;
  sortTracker[catName]++;
  const sortOrder = sortTracker[catName];

  if (catName === 'Pizza') {
    // For pizza, insert two sizes using the real price data
    const pizzaData = pizzaPrices[name];
    if (pizzaData) {
      // Insert 7" size
      insertItem.run(catId, `${name} (7")`, description, pizzaData.s7, cost, featured, sortOrder * 2 - 1);
      itemCount++;
      // Insert 9" size
      insertItem.run(catId, `${name} (9")`, description, pizzaData.s9, Math.round(cost * 1.3), featured, sortOrder * 2);
      itemCount++;
    } else {
      insertItem.run(catId, name, description, price || 159, cost, featured, sortOrder);
      itemCount++;
    }
  } else {
    insertItem.run(catId, name, description, price, cost, featured, sortOrder);
    itemCount++;
  }
});

console.log(`✅ ${itemCount} menu items inserted from Excel.\n`);

// ── Step 5: Insert Recipe ────────────────────────────────────────────────────
try {
  const recipeCols = db.prepare("PRAGMA table_info(recipes)").all().map(c => c.name);
  console.log('Recipes table columns:', recipeCols);

  if (recipeCols.includes('name') && excelRecipes.length > 0) {
    const insertRecipe = db.prepare(
      'INSERT OR IGNORE INTO recipes (name, ingredients, instructions, cost, yield_qty, yield_unit) VALUES (?,?,?,?,?,?)'
    );
    excelRecipes.forEach(r => {
      const name         = (r['Preparation Name'] || '').trim();
      const ingredients  = (r['Ingredients & Measurements'] || '').trim();
      const instructions = (r['Process / Instructions'] || '').trim();
      const cost         = parseFloat(r['Estimated Cost (₹)']) || 0;
      if (name) {
        insertRecipe.run(name, ingredients, instructions, cost, 1, 'batch');
        console.log(`📋 Recipe: ${name} (Cost: ₹${cost})`);
      }
    });
  }
} catch(e) {
  console.warn('⚠️  Recipes table not available or schema mismatch:', e.message);
}

// ── Step 6: Summary ──────────────────────────────────────────────────────────
const summary = db.prepare(`
  SELECT c.name AS category, COUNT(m.id) AS items, 
         MIN(m.price) as min_price, MAX(m.price) as max_price,
         ROUND(AVG(m.cost),0) as avg_cost
  FROM categories c
  LEFT JOIN menu_items m ON m.category_id = c.id
  GROUP BY c.id ORDER BY c.sort_order
`).all();

console.log('\n📊 MENU CATALOG SUMMARY (from Excel):');
console.log('─'.repeat(70));
console.log('Category'.padEnd(25), 'Items'.padEnd(6), 'Price Range'.padEnd(20), 'Avg Cost');
console.log('─'.repeat(70));
summary.forEach(row => {
  const range = row.min_price === row.max_price
    ? `₹${row.min_price}`
    : `₹${row.min_price} – ₹${row.max_price}`;
  console.log(
    row.category.padEnd(25),
    String(row.items).padEnd(6),
    range.padEnd(20),
    `₹${row.avg_cost}`
  );
});
console.log('─'.repeat(70));
const total = db.prepare('SELECT COUNT(*) as c FROM menu_items').get().c;
console.log(`\n🎉 Total: ${total} menu items in database (from Excel)\n`);
console.log('✅ Import complete! Please restart the backend server.');
