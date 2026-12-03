/**
 * seed_full_menu.js
 * Complete menu seed based on Townside Cafe index.html menu
 * Includes ALL categories, items, sizes, combos with exact prices & descriptions
 * Run: node seed_full_menu.js
 */

const { db, init } = require('./backend/database');
init();

console.log('🍵 Townside Cafe — Full Menu Seed from index.html data...\n');

// ── Clear everything ─────────────────────────────────────────────────────────
db.prepare('PRAGMA foreign_keys=OFF').run();
db.prepare('DELETE FROM order_items').run();
db.prepare('DELETE FROM orders').run();
db.prepare('DELETE FROM menu_items').run();
db.prepare('DELETE FROM categories').run();
try {
  db.prepare("DELETE FROM sqlite_sequence WHERE name IN ('menu_items','categories','orders','order_items')").run();
} catch(e) {}
db.prepare('PRAGMA foreign_keys=ON').run();
console.log('✅ Old data cleared.\n');

// ── Insert Categories ─────────────────────────────────────────────────────────
const insertCat = db.prepare(
  'INSERT INTO categories (name, slug, color, icon, sort_order, active) VALUES (?,?,?,?,?,1)'
);

const cats = [
  // slug used as key to map items
  ['Super Combos',          'combos',       '#e8b94a', '🍱', 1],
  ['Burgers',               'burgers',      '#e85d4a', '🍔', 2],
  ['Pasta',                 'pasta',        '#4ecdc4', '🍝', 3],
  ['Pizza',                 'pizza',        '#7c5cbf', '🍕', 4],
  ['Sandwich',              'sandwiches',   '#5b8dd9', '🥪', 5],
  ['Garlic Bread',          'garlic',       '#d97b5b', '🥖', 6],
  ['Signature Wraps',       'wraps',        '#5ab85a', '🌯', 7],
  ['Maggi Mania',           'maggi',        '#d4a843', '🍜', 8],
  ['Crispy Bites & Sides',  'sides',        '#4a9bd4', '🍟', 9],
  ['Sweet Cravings',        'sweets',       '#d45b9b', '🍰', 10],
  ['Shakes',                'shakes',       '#8b5bd4', '🥤', 11],
  ['Mojito & Mocktails',    'mojito',       '#2ecc71', '🍹', 12],
  ['Hot Coffee',            'hotcoffee',    '#8b6914', '☕', 13],
  ['Cold Coffee',           'coldcoffee',   '#5b4a3f', '❄️', 14],
  ['Cold Drinks',           'drinks',       '#2980b9', '🥤', 15],
  ['Tea Tales',             'tea',          '#c9a537', '🍵', 16],
  ['Kulhad Tea',            'kulhad',       '#a0522d', '🥃', 17],
];

const catMap = {};
cats.forEach(([name, slug, color, icon, sort]) => {
  const info = insertCat.run(name, slug, color, icon, sort);
  catMap[slug] = info.lastInsertRowid;
  console.log(`📂 [${sort}] ${name}`);
});

console.log(`\n✅ ${cats.length} categories created.\n`);

// ── Insert Menu Items Helper ──────────────────────────────────────────────────
const insertItem = db.prepare(`
  INSERT INTO menu_items 
  (category_id, name, description, price, cost, prep_time, veg, available, featured, sort_order, kitchen_display) 
  VALUES (?, ?, ?, ?, ?, ?, 1, 1, ?, ?, 1)
`);

let totalItems = 0;
let sortCounters = {};

function addItem(slug, name, desc, price, cost, prepTime, featured, sort) {
  const catId = catMap[slug];
  if (!catId) { console.warn('⚠️ Category not found:', slug); return; }
  if (!sortCounters[slug]) sortCounters[slug] = 0;
  sortCounters[slug]++;
  const sortOrder = sort || sortCounters[slug];
  insertItem.run(catId, name, desc || '', price, cost || 0, prepTime || 10, featured ? 1 : 0, sortOrder);
  totalItems++;
}

// ════════════════════════════════════════════════════════════════════════════
// 1. SUPER COMBOS (Value Meal Deals)
// ════════════════════════════════════════════════════════════════════════════
console.log('🍱 Adding Super Combos...');

// Pizza Combos
addItem('combos', 'Pizza & Pepsi', 'Margherita Small (7") + Pepsi Glass', 189, 95, 15, true);
addItem('combos', 'Pizza & Fries', 'Margherita Small (7") + Salted Fries', 258, 115, 15, false);
addItem('combos', 'Pizza Meal', 'Margherita Small (7") + Fries + Pepsi', 288, 130, 18, true);
addItem('combos', 'Exotic Pizza Meal', 'Exotic Small (7") + Pepsi', 199, 100, 15, false);
addItem('combos', 'Premium Pizza Meal', 'Premium Small (7") + Pepsi', 209, 105, 15, false);
addItem('combos', 'Desi Pizza Meal', 'Desi Small (7") + Pepsi', 239, 120, 15, false);

// Burger Combos
addItem('combos', 'Basic Burger Meal', 'Northern State Burger + Pepsi', 89, 45, 12, false);
addItem('combos', 'Veggie Burger Meal', 'Veggie Burger + Pepsi', 109, 52, 12, false);
addItem('combos', 'Burger & Fries', 'Veggie Burger + Salted Fries', 178, 75, 12, true);
addItem('combos', 'Burger Full Meal', 'Veggie Burger + Fries + Pepsi', 208, 90, 15, false);
addItem('combos', 'Paneer Burger Meal', 'Makhni Paneer Burger + Pepsi', 149, 72, 12, false);
addItem('combos', 'Premium Burger Meal', 'Peri Peri Fried Paneer Burger + Fries + Pepsi', 268, 130, 15, false);

// Wrap Combos
addItem('combos', 'Aloo Wrap Meal', 'Aloo Tikki Wrap + Pepsi', 169, 72, 12, false);
addItem('combos', 'Tandoori Wrap Meal', 'Tandoori Paneer Wrap + Pepsi', 189, 88, 12, false);
addItem('combos', 'Crispy Paneer Meal', 'Crispy Paneer Wrap + Pepsi', 209, 98, 12, false);
addItem('combos', 'Wrap & Fries', 'Aloo Tikki Wrap + Salted Fries', 238, 92, 12, false);
addItem('combos', 'Full Wrap Meal', 'Tandoori Paneer Wrap + Fries + Pepsi', 288, 115, 15, false);

// Garlic Bread Combos
addItem('combos', 'Garlic Bread & Pepsi', 'Jalapeño & Corn Garlic Bread + Pepsi', 189, 95, 10, false);
addItem('combos', 'Garlic Bread & Fries', 'Jalapeño & Corn Garlic Bread + Salted Fries', 258, 120, 12, false);
addItem('combos', 'Garlic Bread Full Meal', 'Garlic Bread + Fries + Pepsi', 288, 135, 15, false);
addItem('combos', 'Paneer Garlic Meal', 'Red Paprika & Paneer Garlic Bread + Pepsi', 199, 100, 10, false);

// Fries Combos
addItem('combos', 'Salted Fries & Pepsi', 'Salted Fries + Pepsi', 129, 55, 8, false);
addItem('combos', 'Peri Peri Fries Meal', 'Peri Peri Fries + Pepsi', 149, 62, 8, false);
addItem('combos', 'Masala Fries Meal', 'Masala Fries + Pepsi', 169, 68, 8, false);
addItem('combos', 'Cheesy Fries Meal', 'Cheesy Fries + Pepsi', 179, 75, 8, false);

// Maggi Combos
addItem('combos', 'Classic Maggi Meal', 'Classic Maggi + Pepsi', 99, 40, 10, false);
addItem('combos', 'Cheesy Maggi Meal', 'Cheesy Maggi + Pepsi', 139, 52, 10, false);
addItem('combos', 'Tandoori Maggi Meal', 'Tandoori Tadka Maggi + Pepsi', 169, 72, 10, false);
addItem('combos', 'Kulhad Maggi Meal', 'Kulhad Maggi + Water Bottle', 189, 65, 12, false);

// Pasta Combos
addItem('combos', 'Alfredo Pasta Meal', 'Alfredo Pasta + Pepsi', 209, 95, 15, false);
addItem('combos', 'Red Sauce Pasta Meal', 'Red Sauce Pasta + Pepsi', 209, 95, 15, false);
addItem('combos', 'Mix Sauce Pasta Meal', 'Mix Sauce Pasta + Pepsi', 219, 100, 15, false);
addItem('combos', 'Tandoori Pasta Meal', 'Tandoori Pasta + Pepsi', 219, 100, 15, false);
addItem('combos', 'Pasta & Garlic Bread', 'Alfredo Pasta + Jalapeño & Corn Garlic Bread', 338, 155, 18, false);
addItem('combos', 'Pasta Full Meal', 'Alfredo Pasta + Salted Fries + Pepsi', 308, 130, 18, false);

// Brownie & Chocolate Combos
addItem('combos', 'Brownie & Pepsi', 'Chocolate Brownie + Chilled Pepsi Glass', 129, 62, 5, true);
addItem('combos', 'Brownie Shake Combo', 'Chocolate Brownie + Vanilla Shake', 248, 100, 8, false);
addItem('combos', 'Choco Sandwich & Pepsi', 'Grilled Choco Sandwich + Pepsi Glass', 169, 65, 8, true);
addItem('combos', 'Chocolate Lover Combo', 'Choco Sandwich + Chocolate Shake', 318, 125, 10, false);
addItem('combos', 'Double Chocolate Combo', 'Chocolate Brownie + Grilled Choco Sandwich', 238, 70, 8, true);
addItem('combos', 'Brownie Oreo Combo', 'Chocolate Brownie + Oreo Shake', 278, 115, 8, false);

// Meal + Dessert Combos
addItem('combos', 'Pizza Dessert Meal', 'Margherita Small (7") + Chocolate Brownie', 258, 120, 18, false);
addItem('combos', 'Burger Dessert Meal', 'Veggie Burger + Rich Chocolate Brownie', 178, 78, 12, true);
addItem('combos', 'Wrap Dessert Meal', 'Aloo Tikki Wrap + Chocolate Brownie', 238, 90, 12, false);
addItem('combos', 'Pasta Dessert Meal', 'Alfredo Pasta + Chocolate Brownie', 278, 112, 15, false);
addItem('combos', 'Maggi Dessert Meal', 'Classic Maggi + Chocolate Brownie', 168, 55, 10, false);
addItem('combos', 'Fries Dessert Meal', 'Salted Fries + Chocolate Brownie', 198, 68, 8, false);
addItem('combos', 'Pizza Choco Meal', 'Margherita Small (7") + Choco Sandwich', 298, 130, 18, false);
addItem('combos', 'Burger Choco Meal', 'Veggie Burger + Grilled Choco Sandwich', 218, 88, 12, false);

// ════════════════════════════════════════════════════════════════════════════
// 2. BURGERS
// ════════════════════════════════════════════════════════════════════════════
console.log('🍔 Adding Burgers...');
addItem('burgers', 'Northern State Burger', 'Crispy veg patty, fresh onions, tomatoes & signature sauce', 59, 30, 10, false);
addItem('burgers', 'Spicy Veggie Burger', 'Zesty spiced patty topped with jalapeños & chipotle mayo', 69, 30, 10, false);
addItem('burgers', 'Veggie Burger', 'The classic all-time favorite loaded with crisp lettuce', 79, 36, 10, false);
addItem('burgers', 'Ultimate Slider Burger', 'Double cheese layer, caramelized onions & toasted sesame bun', 99, 58, 12, true);
addItem('burgers', 'Makhani Paneer Burger', 'Rich paneer slice glazed with creamy Delhi makhni gravy', 119, 53, 12, false);
addItem('burgers', 'Peri Peri Fried Paneer Burger', 'Crunchy peri-peri coated paneer slab with hot spicy drizzle', 139, 60, 12, true);

// ════════════════════════════════════════════════════════════════════════════
// 3. PASTA
// ════════════════════════════════════════════════════════════════════════════
console.log('🍝 Adding Pasta...');
addItem('pasta', 'Alfredo Pasta', 'Velvety white garlic cream sauce with garden vegetables', 179, 70, 12, false);
addItem('pasta', 'Red Sauce Pasta', 'Sun-ripened tomatoes, fresh basil, garlic & Italian herbs', 179, 68, 12, false);
addItem('pasta', 'Mix Sauce Pasta', 'The best of both worlds — pink sauce loaded with cheese', 189, 74, 12, true);
addItem('pasta', 'Tandoori Pasta', 'Desi tandoori spiced smoky sauce with crunchy bell peppers', 189, 68, 12, false);

// ════════════════════════════════════════════════════════════════════════════
// 4. PIZZA (3 sizes each)
// ════════════════════════════════════════════════════════════════════════════
console.log('🍕 Adding Pizza...');

// Margherita
addItem('pizza', 'Margherita Pizza (7")',   'Classic tomato base, 100% mozzarella — Small (7")',   159, 76, 15, false);
addItem('pizza', 'Margherita Pizza (9")',   'Classic tomato base, 100% mozzarella — Medium (9")',  269, 99, 18, false);
addItem('pizza', 'Margherita Pizza (12")',  'Classic tomato base, 100% mozzarella — Large (12")',  369, 145, 22, false);

// Exotic Range
addItem('pizza', 'Garden Fresh Pizza (7")',   'Fresh garden vegetables with tangy sauce — Small (7")',   169, 77, 15, false);
addItem('pizza', 'Garden Fresh Pizza (9")',   'Fresh garden vegetables with tangy sauce — Medium (9")',  279, 100, 18, false);
addItem('pizza', 'Garden Fresh Pizza (12")',  'Fresh garden vegetables with tangy sauce — Large (12")', 379, 148, 22, false);
addItem('pizza', 'Country Special Pizza (7")',  'Country special loaded veggies — Small (7")',   169, 77, 15, false);
addItem('pizza', 'Country Special Pizza (9")',  'Country special loaded veggies — Medium (9")',  279, 100, 18, false);
addItem('pizza', 'Country Special Pizza (12")', 'Country special loaded veggies — Large (12")', 379, 148, 22, false);
addItem('pizza', 'Golden Veg Pizza (7")',   'Golden veggies with special seasoning — Small (7")',   169, 77, 15, false);
addItem('pizza', 'Golden Veg Pizza (9")',   'Golden veggies with special seasoning — Medium (9")',  279, 100, 18, false);
addItem('pizza', 'Golden Veg Pizza (12")',  'Golden veggies with special seasoning — Large (12")', 379, 148, 22, false);

// Premium Range
addItem('pizza', 'Veggie Delight Pizza (7")',   'Premium loaded veggie delight — Small (7")',   179, 79, 15, false);
addItem('pizza', 'Veggie Delight Pizza (9")',   'Premium loaded veggie delight — Medium (9")',  289, 103, 18, false);
addItem('pizza', 'Veggie Delight Pizza (12")',  'Premium loaded veggie delight — Large (12")', 389, 152, 22, false);
addItem('pizza', 'Mexican Veg Pizza (7")',   'Spicy Mexican style loaded pizza — Small (7")',   179, 79, 15, false);
addItem('pizza', 'Mexican Veg Pizza (9")',   'Spicy Mexican style loaded pizza — Medium (9")',  289, 103, 18, false);
addItem('pizza', 'Mexican Veg Pizza (12")',  'Spicy Mexican style loaded pizza — Large (12")', 389, 152, 22, false);
addItem('pizza', 'Farm House Pizza (7")',   'Tomato, capsicum, mushroom, paneer — Small (7")',   179, 79, 15, false);
addItem('pizza', 'Farm House Pizza (9")',   'Tomato, capsicum, mushroom, paneer — Medium (9")',  289, 103, 18, false);
addItem('pizza', 'Farm House Pizza (12")',  'Tomato, capsicum, mushroom, paneer — Large (12")', 389, 152, 22, false);
addItem('pizza', 'Signature Peri Peri Pizza (7")',  'Fiery peri-peri spiced pizza — Small (7")',   179, 79, 15, true);
addItem('pizza', 'Signature Peri Peri Pizza (9")',  'Fiery peri-peri spiced pizza — Medium (9")',  289, 103, 18, true);
addItem('pizza', 'Signature Peri Peri Pizza (12")', 'Fiery peri-peri spiced pizza — Large (12")', 389, 152, 22, true);

// Veg Overload
addItem('pizza', 'Veg Overload Pizza (7")',  'Maximum veggie overload — Small (7")',   189, 88, 18, true);
addItem('pizza', 'Veg Overload Pizza (9")',  'Maximum veggie overload — Medium (9")',  299, 120, 20, true);
addItem('pizza', 'Veg Overload Pizza (12")', 'Maximum veggie overload — Large (12")', 399, 165, 25, true);

// Desi Range
addItem('pizza', 'Makhni Paneer Pizza (7")',    'Rich makhani paneer with creamy gravy base — Small (7")',   209, 88, 18, false);
addItem('pizza', 'Makhni Paneer Pizza (9")',    'Rich makhani paneer with creamy gravy base — Medium (9")',  319, 115, 20, false);
addItem('pizza', 'Makhni Paneer Pizza (12")',   'Rich makhani paneer with creamy gravy base — Large (12")', 419, 168, 25, false);
addItem('pizza', 'Kadai Paneer Pizza (7")',     'Spiced kadai masala with paneer chunks — Small (7")',   209, 88, 18, true);
addItem('pizza', 'Kadai Paneer Pizza (9")',     'Spiced kadai masala with paneer chunks — Medium (9")',  319, 115, 20, true);
addItem('pizza', 'Kadai Paneer Pizza (12")',    'Spiced kadai masala with paneer chunks — Large (12")', 419, 168, 25, true);
addItem('pizza', 'Paneer Lababdar Pizza (7")',  'Paneer lababdar gravy on pizza base — Small (7")',   209, 88, 18, false);
addItem('pizza', 'Paneer Lababdar Pizza (9")',  'Paneer lababdar gravy on pizza base — Medium (9")',  319, 115, 20, false);
addItem('pizza', 'Paneer Lababdar Pizza (12")', 'Paneer lababdar gravy on pizza base — Large (12")', 419, 168, 25, false);

// ════════════════════════════════════════════════════════════════════════════
// 5. SANDWICHES
// ════════════════════════════════════════════════════════════════════════════
console.log('🥪 Adding Sandwiches...');
addItem('sandwiches', 'Veggie B Sandwich', 'Fresh crunchy veggies layered in healthy toasted brown bread', 149, 55, 8, false);
addItem('sandwiches', 'Paneer Tikka Sandwich', 'Smoky marinated tandoori paneer cubes with mint mayonnaise', 179, 92, 10, true);
addItem('sandwiches', 'Bombay Sandwich', 'Authentic Mumbai street masala, potatoes, beetroot & spicy chutneys', 199, 82, 10, false);

// ════════════════════════════════════════════════════════════════════════════
// 6. GARLIC BREAD
// ════════════════════════════════════════════════════════════════════════════
console.log('🥖 Adding Garlic Bread...');
addItem('garlic', 'Jalapeño & Corn Garlic Bread', 'Cheesy garlic bread stuffed with spicy jalapeño & sweet corn', 159, 82, 8, false);
addItem('garlic', 'Red Paprika & Paneer Garlic Bread', 'Spiced paneer chunks, red paprika flakes & molten mozzarella', 169, 58, 8, false);
addItem('garlic', 'Mushroom & Red Paprika Garlic Bread', 'Earthy sautéed mushrooms, paprika seasoning & garlic glaze', 159, 58, 8, false);

// ════════════════════════════════════════════════════════════════════════════
// 7. SIGNATURE WRAPS
// ════════════════════════════════════════════════════════════════════════════
console.log('🌯 Adding Wraps...');
addItem('wraps', 'Aloo Tikki Wrap', 'Crispy golden potato tikki with mint chutney, crisp onions & spices', 139, 49, 10, false);
addItem('wraps', 'Tandoori Paneer Wrap', 'Charred tandoori cottage cheese cubes rolled with gourmet sauces', 159, 75, 10, true);
addItem('wraps', 'Crispy Paneer Wrap', 'Crispy fried spiced paneer strips with creamy house garlic mayo', 179, 81, 10, false);
addItem('wraps', 'Creamy Mixed Veggie Wrap', 'Loaded assortment of seasoned crunchy vegetables in rich dressing', 179, 50, 10, false);

// ════════════════════════════════════════════════════════════════════════════
// 8. MAGGI MANIA
// ════════════════════════════════════════════════════════════════════════════
console.log('🍜 Adding Maggi...');
addItem('maggi', 'Classic Maggi', 'The original 2-minute comfort noodles with authentic masala', 69, 15, 8, false);
addItem('maggi', 'Cheesy Maggi', 'Classic noodles crowned with a thick molten cheese blanket', 109, 21, 8, true);
addItem('maggi', 'Tandoori Tadka Maggi', 'Smoky tandoori tadka seasoning with butter & chili flakes', 139, 45, 10, false);
addItem('maggi', 'Kulhad Maggi', 'Baked inside an authentic earthen kulhad with herbs & extra cheese', 159, 30, 12, true);

// ════════════════════════════════════════════════════════════════════════════
// 9. CRISPY BITES & SIDES
// ════════════════════════════════════════════════════════════════════════════
console.log('🍟 Adding Sides...');
addItem('sides', 'Salted Fries', 'Golden crispy fries dusted with sea salt — Regular', 99, 30, 8, false);
addItem('sides', 'Peri Peri Fries', 'Tossed in fiery African peri-peri spice blend — Regular', 119, 35, 8, false);
addItem('sides', 'Masala Fries', 'Indian chatpata spice mix coated crispy fries — Regular', 139, 35, 8, false);
addItem('sides', 'Cheesy Fries', 'Smothered in creamy warm cheddar cheese sauce — Regular', 149, 45, 8, true);
addItem('sides', 'Veggie Nuggets', '10 crispy golden crumb bites served with tangy dip', 149, 50, 10, false);
addItem('sides', 'Veggie Strips', '7 pieces of crunchy seasoned vegetable fingers', 169, 60, 10, false);

// ════════════════════════════════════════════════════════════════════════════
// 10. SWEET CRAVINGS
// ════════════════════════════════════════════════════════════════════════════
console.log('🍰 Adding Sweets...');
addItem('sweets', 'Chocolate Brownie', 'Warm, dense, gooey chocolate fudge brownie with dark chocolate drizzle', 99, 40, 5, true);
addItem('sweets', 'Choco Sandwich', 'Warm chocolate stuffed golden grilled crispy sandwich', 139, 30, 8, true);

// ════════════════════════════════════════════════════════════════════════════
// 11. SHAKES
// ════════════════════════════════════════════════════════════════════════════
console.log('🥤 Adding Shakes...');
addItem('shakes', 'Mango Shake',           'Fresh mango blended thick milkshake',            149, 45, 5, false);
addItem('shakes', 'Strawberry Shake',      'Fresh strawberry blended milkshake',             149, 45, 5, false);
addItem('shakes', 'Vanilla Shake',         'Classic vanilla bean milkshake',                 149, 45, 5, false);
addItem('shakes', 'Black Currant Shake',   'Rich black currant flavoured creamy shake',      159, 50, 5, false);
addItem('shakes', 'Bubblegum Shake',       'Fun bubblegum flavoured thick shake',            159, 50, 5, false);
addItem('shakes', 'Butterscotch Shake',    'Creamy butterscotch caramel milkshake',          159, 50, 5, false);
addItem('shakes', 'Chocolate Shake',       'Thick creamy chocolate milkshake',               179, 55, 5, true);
addItem('shakes', 'Kesar Badam Shake',     'Premium saffron & almond rich shake',            179, 65, 5, false);
addItem('shakes', 'KitKat Shake',          'KitKat chocolate blended thick shake',           179, 55, 5, true);
addItem('shakes', 'Oreo Shake',            'Crushed Oreo cookie blended thick shake',        179, 55, 5, true);

// ════════════════════════════════════════════════════════════════════════════
// 12. MOJITO & MOCKTAILS
// ════════════════════════════════════════════════════════════════════════════
console.log('🍹 Adding Mojito & Mocktails...');
addItem('mojito', 'Virgin Mojito',      'Fresh mint, lime & soda',       109, 35, 5, true);
addItem('mojito', 'Blue Lagoon',        'Blue citrus, lemon & soda',     119, 38, 5, true);
addItem('mojito', 'Watermelon Cooler',  'Fresh watermelon & mint',       119, 38, 5, true);
addItem('mojito', 'Black Mojito',       'Black citrus, mint & soda',     119, 38, 5, false);

// ════════════════════════════════════════════════════════════════════════════
// 13. HOT COFFEE
// ════════════════════════════════════════════════════════════════════════════
console.log('☕ Adding Hot Coffee...');
addItem('hotcoffee', 'Classic Hot Coffee',   'Steaming artisanal blend brewed to rich velvety perfection', 59, 20, 5, true);
addItem('hotcoffee', 'Chocolate Hot Coffee', 'Rich cocoa infused espresso topped with frothy warm milk',   69, 24, 5, false);
addItem('hotcoffee', 'Vanilla Hot Coffee',   'Smooth French vanilla infused warmth with a creamy finish',  69, 24, 5, false);
addItem('hotcoffee', 'Caramel Hot Coffee',   'Golden caramel drizzle swirled into freshly brewed espresso', 79, 28, 5, false);

// ════════════════════════════════════════════════════════════════════════════
// 13. COLD COFFEE
// ════════════════════════════════════════════════════════════════════════════
console.log('❄️  Adding Cold Coffee...');
addItem('coldcoffee', 'Classic Cold Coffee',           'Thick, frothy chilled espresso frappe blended with ice',           99, 25, 5, false);
addItem('coldcoffee', 'Chocolate Cold Coffee',         'Dark chocolate syrup blended with rich creamy cold coffee',        119, 35, 5, false);
addItem('coldcoffee', 'Cold Coffee with Ice Cream',    'Creamy cold coffee crowned with a rich vanilla scoop',             129, 45, 5, true);
addItem('coldcoffee', 'Oreo Cold Coffee',              'Crushed chocolate Oreo cookies blended into thick coffee frappe',  149, 50, 5, false);
addItem('coldcoffee', 'Townside Special Cold Coffee',  'House special: chocolate swirls, nuts & ice cream',               159, 55, 5, true);

// ════════════════════════════════════════════════════════════════════════════
// 14. COLD DRINKS
// ════════════════════════════════════════════════════════════════════════════
console.log('🥤 Adding Cold Drinks...');
addItem('drinks', 'Pepsi Glass',    'Chilled refreshing soda',         30, 15, 1, false);
addItem('drinks', 'Water Bottle',   'Packaged pure mineral water',     30, 15, 1, false);

// ════════════════════════════════════════════════════════════════════════════
// 15. TEA TALES
// ════════════════════════════════════════════════════════════════════════════
console.log('🍵 Adding Tea Tales...');
addItem('tea', 'Black Pepper Tea',    'Freshly crushed black pepper infused with rich Assam black tea',          40, 12, 3, false);
addItem('tea', 'Cardamom Tea',        'Fragrant hand-crushed green elaichi simmered in rich milk tea',          40, 12, 3, false);
addItem('tea', 'Cinnamon Tea',        'Sweet-woody Ceylon dalchini infusion with robust tea leaves',            40, 12, 3, false);
addItem('tea', 'Ginger Tea',          'Freshly crushed spicy adrak simmered to a warm, comforting boil',       40, 12, 3, true);
addItem('tea', 'Green Tea',           'Antioxidant-rich whole green tea leaves, soothing & refreshing',        40, 12, 3, false);
addItem('tea', 'Gud Shakkar Tea',     'Traditional organic jaggery chai, naturally sweetened & rich',          40, 12, 3, false);
addItem('tea', 'Long Tea',            'Aromatic whole cloves (laung) infused with strong kadak chai',          40, 12, 3, false);
addItem('tea', 'Masala Tea',          'Authentic 7-spice royal masala blend slow-boiled to perfection',        40, 12, 3, true);
addItem('tea', 'Chocolate Tea',       'Smooth dark cocoa melted into steaming rich milk tea',                  50, 15, 3, false);
addItem('tea', 'Kesar Tea',           'Pure Kashmiri saffron strands steeped in fragrant golden chai',         50, 18, 3, false);
addItem('tea', 'Vanilla Tea',         'Warm sweet Madagascar vanilla bean notes blended with spiced tea',      50, 15, 3, false);

// ════════════════════════════════════════════════════════════════════════════
// 16. KULHAD TEA (3 sizes each)
// ════════════════════════════════════════════════════════════════════════════
console.log('🥃 Adding Kulhad Tea...');
addItem('kulhad', 'Special Masala Kulhad (Small)',   'Special masala kulhad chai — Small',     59, 20, 5, true);
addItem('kulhad', 'Special Masala Kulhad (Medium)',  'Special masala kulhad chai — Medium',    69, 25, 5, true);
addItem('kulhad', 'Special Masala Kulhad (Large)',   'Special masala kulhad chai — Large',     89, 32, 5, true);
addItem('kulhad', 'Kesar Elaichi Kulhad (Small)',    'Saffron cardamom kulhad tea — Small',    69, 25, 5, false);
addItem('kulhad', 'Kesar Elaichi Kulhad (Medium)',   'Saffron cardamom kulhad tea — Medium',   79, 30, 5, false);
addItem('kulhad', 'Kesar Elaichi Kulhad (Large)',    'Saffron cardamom kulhad tea — Large',    99, 38, 5, false);
addItem('kulhad', 'Gud Shakkar Kulhad (Small)',      'Jaggery kulhad chai — Small',            59, 20, 5, false);
addItem('kulhad', 'Gud Shakkar Kulhad (Medium)',     'Jaggery kulhad chai — Medium',           69, 25, 5, false);
addItem('kulhad', 'Gud Shakkar Kulhad (Large)',      'Jaggery kulhad chai — Large',            89, 32, 5, false);
addItem('kulhad', 'Rose Elaichi Kulhad (Small)',     'Rose cardamom kulhad chai — Small',      69, 25, 5, false);
addItem('kulhad', 'Rose Elaichi Kulhad (Medium)',    'Rose cardamom kulhad chai — Medium',     79, 30, 5, false);
addItem('kulhad', 'Rose Elaichi Kulhad (Large)',     'Rose cardamom kulhad chai — Large',      99, 38, 5, false);
addItem('kulhad', 'Rose Kulhad Tea (Small)',         'Classic rose kulhad tea — Small',        69, 25, 5, false);
addItem('kulhad', 'Rose Kulhad Tea (Medium)',        'Classic rose kulhad tea — Medium',       79, 30, 5, false);
addItem('kulhad', 'Rose Kulhad Tea (Large)',         'Classic rose kulhad tea — Large',        99, 38, 5, false);

// ════════════════════════════════════════════════════════════════════════════
// SUMMARY
// ════════════════════════════════════════════════════════════════════════════
const summary = db.prepare(`
  SELECT c.name AS category, c.icon, COUNT(m.id) AS items,
         MIN(m.price) as min_price, MAX(m.price) as max_price,
         ROUND(AVG(CASE WHEN m.cost > 0 THEN ((m.price - m.cost) * 100.0 / m.price) END), 1) as avg_margin
  FROM categories c
  LEFT JOIN menu_items m ON m.category_id = c.id
  GROUP BY c.id ORDER BY c.sort_order
`).all();

console.log('\n');
console.log('═'.repeat(75));
console.log('  📊 TOWNSIDE CAFE — COMPLETE MENU CATALOG');
console.log('═'.repeat(75));
console.log(`${'Category'.padEnd(28)} ${'Items'.padEnd(7)} ${'Price Range'.padEnd(22)} Avg Margin`);
console.log('─'.repeat(75));
summary.forEach(row => {
  const range = row.min_price === row.max_price
    ? `₹${row.min_price}`
    : `₹${row.min_price} – ₹${row.max_price}`;
  const margin = row.avg_margin ? row.avg_margin + '%' : '—';
  console.log(
    `${(row.icon + ' ' + row.category).padEnd(28)}`,
    `${String(row.items).padEnd(7)}`,
    `${range.padEnd(22)}`,
    margin
  );
});
console.log('═'.repeat(75));

const total = db.prepare('SELECT COUNT(*) as c FROM menu_items').get().c;
const totalCats = db.prepare('SELECT COUNT(*) as c FROM categories').get().c;
console.log(`\n🎉 TOTAL: ${total} items across ${totalCats} categories`);
console.log('\n✅ Seed complete! Restart the backend server now.\n');
console.log('👉 Open: http://localhost:5000/admin/index.html');
console.log('   Login: admin@townsidecafe.in / admin123');
