const db = require('better-sqlite3')('backend/cafe.db');

console.log('--- Step 1: Upgrading settings with Passcode & Rights Delegation ---');
const settingsCols = db.prepare('PRAGMA table_info(settings)').all().map(c => c.name);
if (!settingsCols.includes('manager_passcode')) {
  db.prepare("ALTER TABLE settings ADD COLUMN manager_passcode TEXT DEFAULT '7788'").run();
}
if (!settingsCols.includes('passcode_enabled')) {
  db.prepare("ALTER TABLE settings ADD COLUMN passcode_enabled INTEGER DEFAULT 1").run();
}
if (!settingsCols.includes('passcode_delegated_to')) {
  db.prepare("ALTER TABLE settings ADD COLUMN passcode_delegated_to INTEGER DEFAULT 1").run();
}
if (!settingsCols.includes('passcode_delegated_name')) {
  db.prepare("ALTER TABLE settings ADD COLUMN passcode_delegated_name TEXT DEFAULT 'Owner (Admin)'").run();
}
if (!settingsCols.includes('passcode_modules')) {
  db.prepare("ALTER TABLE settings ADD COLUMN passcode_modules TEXT DEFAULT 'recipe,menu,inventory,expense,discount,settings,offers'").run();
}
console.log('✓ Settings table upgraded.');

console.log('--- Step 2: Upgrading audit_log table ---');
const auditCols = db.prepare('PRAGMA table_info(audit_log)').all().map(c => c.name);
if (!auditCols.includes('entity_name')) {
  db.prepare("ALTER TABLE audit_log ADD COLUMN entity_name TEXT").run();
}
if (!auditCols.includes('changes_summary')) {
  db.prepare("ALTER TABLE audit_log ADD COLUMN changes_summary TEXT").run();
}
console.log('✓ audit_log table upgraded.');

console.log('--- Step 3: Creating combo_offers table ---');
db.prepare(`
  CREATE TABLE IF NOT EXISTS combo_offers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    code TEXT UNIQUE,
    category TEXT NOT NULL,
    festival_tag TEXT NOT NULL,
    description TEXT,
    items_json TEXT NOT NULL,
    normal_price REAL NOT NULL,
    offer_price REAL NOT NULL,
    making_cost REAL NOT NULL,
    customer_savings REAL NOT NULL,
    customer_savings_pct REAL NOT NULL,
    cafe_gross_profit REAL NOT NULL,
    profit_margin_pct REAL NOT NULL,
    banner_badge TEXT,
    is_active INTEGER DEFAULT 1,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )
`).run();
console.log('✓ combo_offers table ready.');

console.log('--- Step 4: Seeding 5 Win-Win Festival & Combo Offers ---');
const offers = [
  {
    name: 'BOGO Burger Dhamaka (1+1 Free Feast)',
    code: 'BOGO-BURGER-FEAST',
    category: 'bogo',
    festival_tag: '🎉 1+1 BOGO Special',
    description: 'Buy 1 Makhani Paneer Burger and get Regular Salted Fries + Hot/Cold Coffee FREE! High perceived value meal for single/duo diners.',
    banner_badge: '🔥 BOGO 1+1 FREE',
    items: [
      { menu_item_id: 54, name: 'Makhani Paneer Burger', qty: 1, standard_price: 119, making_cost: 52.89 },
      { menu_item_id: 170, name: 'Salted Fries - Regular', qty: 1, standard_price: 99, making_cost: 29.80 },
      { menu_item_id: 178, name: 'Hot Coffee / Cold Coffee', qty: 1, standard_price: 99, making_cost: 24.97 }
    ],
    offer_price: 189
  },
  {
    name: '3-in-1 Triple Pizza Flavour Fest (All-Flavour Sampler)',
    code: 'PIZZA-TRIO-3IN1',
    category: 'pizza_combo',
    festival_tag: '🍕 All-Flavour Pizza Trio',
    description: 'Enjoy 3 Medium (7") Pizzas: Classic Margherita + Exotic Farm Veggie + Desi Paneer Delight. Ideal for groups & pizza lovers.',
    banner_badge: '🍕 3-IN-1 COMBO',
    items: [
      { menu_item_id: 60, name: 'Margherita Pizza (7")', qty: 1, standard_price: 159, making_cost: 75.96 },
      { menu_item_id: 180, name: 'Exotic Range Pizza (7")', qty: 1, standard_price: 169, making_cost: 76.92 },
      { menu_item_id: 182, name: 'Desi Range Pizza (7")', qty: 1, standard_price: 209, making_cost: 87.99 }
    ],
    offer_price: 399
  },
  {
    name: 'Mega Festival Family Feast Pack (4-5 Persons)',
    code: 'FAMILY-FEAST-PACK',
    category: 'family_pack',
    festival_tag: '👨‍👩‍👧‍👦 Family Festival Pack',
    description: 'Ultimate family gathering feast: 1 Premium Pizza (7") + 1 Makhani Paneer Burger + 1 Northern State Burger + 1 Peri Peri Fries + 2 Coffee/Drinks.',
    banner_badge: '👨‍👩‍👧‍👦 FAMILY PACK',
    items: [
      { menu_item_id: 181, name: 'Premium Range Pizza (7")', qty: 1, standard_price: 179, making_cost: 78.94 },
      { menu_item_id: 54, name: 'Makhani Paneer Burger', qty: 1, standard_price: 119, making_cost: 52.89 },
      { menu_item_id: 50, name: 'Northern State Burger', qty: 1, standard_price: 59, making_cost: 29.74 },
      { menu_item_id: 171, name: 'Peri Peri Fries - Regular', qty: 1, standard_price: 119, making_cost: 35.00 },
      { menu_item_id: 178, name: 'Hot Coffee / Cold Coffee', qty: 2, standard_price: 198, making_cost: 49.94 }
    ],
    offer_price: 499
  },
  {
    name: 'Evening Kulhad Chai & Desi Sandwich Combo',
    code: 'CHAI-SNACK-DUO',
    category: 'snack_combo',
    festival_tag: '☕ Evening Chai & Snack',
    description: '2 Authentic Earthen Kulhad Masala Teas paired with 1 Hot Crispy Grilled Veggie Sandwich. Best afternoon traffic driver.',
    banner_badge: '☕ BESTSELLER',
    items: [
      { menu_item_id: 179, name: 'Kulhad Tea Specials', qty: 2, standard_price: 138, making_cost: 39.99 },
      { menu_item_id: 96, name: 'Veggie B Sandwich', qty: 1, standard_price: 149, making_cost: 42.30 }
    ],
    offer_price: 179
  },
  {
    name: 'Weekend Chillers Shake & Peri-Peri Fries Duo',
    code: 'CHILLERS-SHAKE-FRIES',
    category: 'beverage_combo',
    festival_tag: '🥤 Weekend Chillers Duo',
    description: '1 Premium Thick Shake (Chocolate/Oreo/KitKat) + 1 Fruit Shake (Mango/Vanilla/Strawberry) + 1 Crunchy Peri-Peri Fries.',
    banner_badge: '⚡ 55% MARGIN',
    items: [
      { menu_item_id: 177, name: 'Premium Shakes (Chocolate, Oreo, KitKat, etc.)', qty: 1, standard_price: 179, making_cost: 54.82 },
      { menu_item_id: 176, name: 'Mango/Vanilla/Strawberry Shake', qty: 1, standard_price: 149, making_cost: 45.00 },
      { menu_item_id: 171, name: 'Peri Peri Fries - Regular', qty: 1, standard_price: 119, making_cost: 35.00 }
    ],
    offer_price: 299
  }
];

// Clean existing and re-insert
db.prepare('DELETE FROM combo_offers').run();

const insertOfferStmt = db.prepare(`
  INSERT INTO combo_offers (
    name, code, category, festival_tag, description, items_json,
    normal_price, offer_price, making_cost, customer_savings,
    customer_savings_pct, cafe_gross_profit, profit_margin_pct,
    banner_badge, is_active
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
`);

for (const o of offers) {
  const normalPrice = o.items.reduce((s, it) => s + (it.standard_price * (it.qty || 1)), 0);
  const makingCost = Math.round(o.items.reduce((s, it) => s + (it.making_cost * (it.qty || 1)), 0) * 100) / 100;
  const customerSavings = Math.round((normalPrice - o.offer_price) * 100) / 100;
  const savingsPct = Math.round((customerSavings / normalPrice) * 1000) / 10;
  const cafeProfit = Math.round((o.offer_price - makingCost) * 100) / 100;
  const marginPct = Math.round((cafeProfit / o.offer_price) * 1000) / 10;

  insertOfferStmt.run(
    o.name, o.code, o.category, o.festival_tag, o.description,
    JSON.stringify(o.items),
    normalPrice, o.offer_price, makingCost,
    customerSavings, savingsPct,
    cafeProfit, marginPct,
    o.banner_badge
  );
  console.log(`✓ Inserted: ${o.name} | Normal: ₹${normalPrice} ➔ Offer: ₹${o.offer_price} | Cost: ₹${makingCost} | Cafe Profit: ₹${cafeProfit} (${marginPct}%)`);
}

console.log('All 5 Win-Win Offers Successfully Initialized in cafe.db!');
