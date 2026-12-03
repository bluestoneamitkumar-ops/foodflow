/**
 * fix_menu_seed.js
 * Clears and re-seeds categories and menu_items with the correct full dataset.
 * Run: node fix_menu_seed.js
 */

const { db, init } = require('./backend/database');
init();

console.log('🔧 Fixing Menu Catalog — clearing old data and re-seeding...\n');

// Disable FK constraints for bulk clear
db.prepare('PRAGMA foreign_keys=OFF').run();

// Clear dependent tables
db.prepare('DELETE FROM order_items').run();
db.prepare('DELETE FROM orders').run();
db.prepare('DELETE FROM menu_items').run();
db.prepare('DELETE FROM categories').run();

// Reset auto-increment sequences
try {
  db.prepare("DELETE FROM sqlite_sequence WHERE name IN ('menu_items','categories','orders','order_items')").run();
} catch(e) { /* ignore if no sequence table */ }

// Re-enable FK constraints
db.prepare('PRAGMA foreign_keys=ON').run();

console.log('✅ Old menu_items and categories cleared.');

// ── Insert Categories ──
const insertCat = db.prepare(
  'INSERT INTO categories (name, slug, color, icon, sort_order) VALUES (?,?,?,?,?)'
);

const cats = [
  ['Combos',           'combos',      '#e8b94a','🍔', 1],
  ['Burgers',          'burgers',     '#e85d4a','🍔', 2],
  ['Pasta',            'pasta',       '#4ecdc4','🍝', 3],
  ['Pizza',            'pizza',       '#7c5cbf','🍕', 4],
  ['Sandwiches',       'sandwiches',  '#5b8dd9','🥪', 5],
  ['Garlic Bread',     'garlic',      '#d97b5b','🥖', 6],
  ['Wraps',            'wraps',       '#5ab85a','🌯', 7],
  ['Maggi',            'maggi',       '#d4a843','🍜', 8],
  ['Sides',            'sides',       '#4a9bd4','🍟', 9],
  ['Sweets & Desserts','sweets',      '#d45b9b','🍰',10],
  ['Shakes',           'shakes',      '#8b5bd4','🥤',11],
  ['Cold Coffee',      'coldcoffee',  '#5b4a3f','☕',12],
  ['Hot Coffee',       'hotcoffee',   '#8b6914','☕',13],
  ['Mojito',           'mojito',      '#4a9b5b','🍹',14],
  ['Tea',              'tea',         '#c9a537','🍵',15],
  ['Kulhad Tea',       'kulhad',      '#a0522d','🥃',16],
  ['Pancakes',         'pancakes',    '#d4a843','🥞',17],
];

cats.forEach(c => insertCat.run(...c));
console.log(`✅ Inserted ${cats.length} categories.`);

// Helper to get category_id by slug
const getCat = (slug) => {
  const r = db.prepare('SELECT id FROM categories WHERE slug=?').get(slug);
  if (!r) { console.warn(`⚠️  Category slug '${slug}' not found!`); return null; }
  return r.id;
};

// ── Insert Menu Items ──
const insert = db.prepare(
  'INSERT INTO menu_items (category_id, name, description, price, cost, prep_time, veg, available, featured, sort_order, kitchen_display) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)'
);

let count = 0;
const addItem = (slug, name, desc, price, cost, prep, veg, featured, sort) => {
  const catId = getCat(slug);
  if (catId) {
    insert.run(catId, name, desc, price, cost, prep, veg ? 1 : 0, 1, featured ? 1 : 0, sort);
    count++;
  }
};

// COMBOS
addItem('combos','Pizza & Pepsi Combo','Margherita Small (7") + Pepsi 250ml',199,90,20,true,true,1);
addItem('combos','Burger + Fries Combo','Any burger + Crispy fries + Drink',219,95,15,true,true,2);
addItem('combos','Pasta + Garlic Bread Combo','Any pasta + 2pc garlic bread',229,100,18,true,false,3);
addItem('combos','Sandwich + Shake Combo','Grilled sandwich + Any shake',239,110,12,true,false,4);
addItem('combos','Full Meal Deal','1 Pizza + 2 Burgers + 4 Shakes',599,260,30,true,true,5);

// BURGERS
addItem('burgers','Veggie Burger','Classic veg patty with lettuce, tomato and signature sauce',79,32,10,true,true,1);
addItem('burgers','Crispy Veg Burger','Crispy fried veg patty with coleslaw',99,40,10,true,false,2);
addItem('burgers','Paneer Burger','Grilled paneer tikka patty with green chutney',129,55,12,true,true,3);
addItem('burgers','Aloo Tikki Burger','Spiced potato tikki with onion and mint chutney',79,30,10,true,false,4);
addItem('burgers','Double Patty Burger','Double veg patty with cheese slice',149,65,12,true,false,5);
addItem('burgers','Spicy Whopper Veg','Extra spicy veg burger with jalapenos',119,50,12,true,false,6);

// PIZZA
addItem('pizza','Margherita Pizza 7"','Classic tomato base with 100% mozzarella',129,52,15,true,true,1);
addItem('pizza','Margherita Pizza 9"','Classic tomato base with 100% mozzarella (Medium)',189,78,18,true,false,2);
addItem('pizza','Paneer Tikka Pizza 7"','Marinated paneer with capsicum and onion',179,75,18,true,true,3);
addItem('pizza','Paneer Tikka Pizza 9"','Marinated paneer with capsicum and onion (Medium)',249,105,20,true,false,4);
addItem('pizza','Veg Supreme 7"','Loaded with corn, capsicum, onion, mushroom, olives',199,88,18,true,false,5);
addItem('pizza','Veg Supreme 9"','Loaded with all veggies (Medium)',279,120,20,true,false,6);
addItem('pizza','Farmhouse Pizza 9"','Tomato, capsicum, mushroom, paneer, onion',259,112,20,true,false,7);
addItem('pizza','Cheese Burst 7"','Extra cheese stuffed crust pizza',189,85,18,true,true,8);

// PASTA
addItem('pasta','Alfredo Pasta','Velvety white garlic cream sauce with penne',179,72,12,true,true,1);
addItem('pasta','Arrabbiata Pasta','Spicy tomato & garlic red sauce with penne',169,68,12,true,false,2);
addItem('pasta','Pesto Pasta','Fresh basil pesto with spaghetti',199,85,12,true,false,3);
addItem('pasta','Pink Sauce Pasta','Cream + tomato blend pasta',189,80,12,true,true,4);
addItem('pasta','Paneer Pasta','Grilled paneer cubes in creamy white sauce',219,95,15,true,false,5);

// SANDWICHES
addItem('sandwiches','Veg Grilled Sandwich','Stuffed with veggies, cheese, grilled on tawa',99,40,8,true,true,1);
addItem('sandwiches','Paneer Grilled Sandwich','Paneer bhurji with bell peppers grilled',129,55,10,true,true,2);
addItem('sandwiches','Cheese Corn Sandwich','Sweet corn and cheese melt grilled sandwich',119,48,8,true,false,3);
addItem('sandwiches','Club Sandwich','Triple-decker with cheese, cucumber, tomato',149,62,10,true,true,4);
addItem('sandwiches','Aloo Mutter Sandwich','Spiced potato and peas filling',89,35,8,true,false,5);

// GARLIC BREAD
addItem('garlic','Plain Garlic Bread (4pc)','Crispy buttered garlic bread',79,28,6,true,true,1);
addItem('garlic','Cheesy Garlic Bread (4pc)','With mozzarella topping',99,38,8,true,true,2);
addItem('garlic','Garlic Bread with Dip','4pc garlic bread with cheese/schezwan dip',109,43,8,true,false,3);

// WRAPS
addItem('wraps','Veg Kathi Roll','Spiced veg filling in wheat paratha',99,38,10,true,false,1);
addItem('wraps','Paneer Kathi Roll','Paneer tikka in wheat paratha with chutney',129,55,10,true,true,2);
addItem('wraps','Aloo Wrap','Crispy aloo filling in tortilla wrap',89,33,8,true,false,3);

// MAGGI
addItem('maggi','Plain Maggi','Classic Masala Maggi',59,20,8,true,true,1);
addItem('maggi','Cheese Maggi','Maggi with grated cheese topping',79,28,8,true,false,2);
addItem('maggi','Masala Maggi','Spicy veggies with Maggi noodles',69,24,10,true,false,3);
addItem('maggi','Peri-Peri Maggi','Fiery Peri-Peri spiced Maggi',79,27,10,true,false,4);

// SIDES
addItem('sides','Crispy Fries','Golden crispy salted fries',79,28,8,true,true,1);
addItem('sides','Peri-Peri Fries','Fries tossed in peri-peri spice',89,32,8,true,true,2);
addItem('sides','Masala Fries','Fries with Indian spices',89,32,8,true,false,3);
addItem('sides','Onion Rings','Battered and fried onion rings',79,30,8,true,false,4);
addItem('sides','Paneer Tikka (6pc)','Tandoor-style grilled paneer',159,70,12,true,true,5);

// SWEETS & DESSERTS
addItem('sweets','Brownie with Ice Cream','Warm chocolate brownie + vanilla scoop',149,62,5,true,true,1);
addItem('sweets','Gulab Jamun (2pc)','Soft spongy gulab jamun in sugar syrup',69,22,3,true,false,2);
addItem('sweets','Ice Cream (2 Scoop)','Choice of flavour: vanilla, chocolate, strawberry',89,35,3,true,false,3);
addItem('sweets','Waffles','Belgian waffles with chocolate sauce',169,72,10,true,true,4);
addItem('sweets','Pancakes (3pc)','Fluffy pancakes with maple syrup',149,62,10,true,false,5);

// SHAKES
addItem('shakes','Chocolate Shake','Thick creamy chocolate milkshake',179,68,5,true,true,1);
addItem('shakes','Vanilla Shake','Classic vanilla bean milkshake',169,62,5,true,false,2);
addItem('shakes','Strawberry Shake','Fresh strawberry blended milkshake',179,70,5,true,true,3);
addItem('shakes','Butterscotch Shake','Creamy butterscotch caramel shake',189,75,5,true,false,4);
addItem('shakes','Oreo Shake','Oreo cookie blended thick shake',199,82,5,true,true,5);
addItem('shakes','Kitkat Shake','KitKat chocolate shake',199,82,5,true,false,6);
addItem('shakes','Mango Shake','Fresh mango blended shake (seasonal)',169,65,5,true,false,7);

// COLD COFFEE
addItem('coldcoffee','Classic Cold Coffee','Thick frothy chilled espresso frappe',99,38,5,true,true,1);
addItem('coldcoffee','Mocha Cold Coffee','Chocolate + coffee cold frappe',119,48,5,true,false,2);
addItem('coldcoffee','Hazelnut Cold Coffee','Hazelnut flavoured cold coffee',129,52,5,true,false,3);
addItem('coldcoffee','Cold Coffee with Ice Cream','Cold coffee float with vanilla scoop',149,62,5,true,true,4);

// HOT COFFEE
addItem('hotcoffee','Espresso','Strong double shot espresso',79,28,3,true,false,1);
addItem('hotcoffee','Cappuccino','Espresso with steamed milk foam',99,38,5,true,true,2);
addItem('hotcoffee','Latte','Espresso with steamed milk',99,38,5,true,false,3);
addItem('hotcoffee','Mocha','Chocolate espresso with steamed milk',119,48,5,true,false,4);

// MOJITO
addItem('mojito','Virgin Mojito','Fresh mint, lime & soda',109,35,5,true,true,1);
addItem('mojito','Blue Lagoon','Blue citrus, lemon & soda',119,38,5,true,true,2);
addItem('mojito','Watermelon Cooler','Fresh watermelon & mint',119,38,5,true,true,3);
addItem('mojito','Black Mojito','Black citrus, mint & soda',119,38,5,true,false,4);

// TEA
addItem('tea','Masala Tea','Handcrafted masala chai',40,12,3,true,true,1);
addItem('tea','Ginger Tea','Strong ginger adrak chai',40,12,3,true,false,2);
addItem('tea','Green Tea','Organic green tea',49,14,3,true,false,3);

// KULHAD TEA
addItem('kulhad','Kulhad Masala Tea','Traditional masala chai in earthen kulhad',59,18,5,true,true,1);
addItem('kulhad','Kulhad Ginger Tea','Strong ginger chai in kulhad',59,18,5,true,false,2);
addItem('kulhad','Special Kulhad Coffee','Frothy coffee in traditional kulhad',79,28,5,true,false,3);

// PANCAKES
addItem('pancakes','Classic Pancakes (3pc)','Fluffy pancakes with maple syrup & butter',149,58,10,true,true,1);
addItem('pancakes','Chocolate Pancakes (3pc)','Pancakes with chocolate sauce & cream',169,68,10,true,false,2);
addItem('pancakes','Fruit Pancakes (3pc)','Pancakes with fresh fruit toppings',179,72,12,true,false,3);

console.log(`\n✅ Inserted ${count} menu items across ${cats.length} categories.`);

// Verify
const verify = db.prepare(`
  SELECT c.name AS category, COUNT(m.id) AS items
  FROM categories c
  LEFT JOIN menu_items m ON m.category_id = c.id
  GROUP BY c.id
  ORDER BY c.sort_order
`).all();

console.log('\n📊 Menu Catalog Summary:');
verify.forEach(row => console.log(`   ${row.category.padEnd(20)} → ${row.items} items`));

const total = db.prepare('SELECT COUNT(*) as c FROM menu_items').get().c;
console.log(`\n🎉 Total menu items in DB: ${total}`);
console.log('\n✅ Done! Restart backend server to reflect changes.');
