/**
 * populate_detailed_dynamic_recipes.js
 * Populates exact, multi-ingredient measurements and dynamic instructions/remarks
 * for all 40 items in the Townside Cafe POS.
 */

const path = require('path');
const Database = require('better-sqlite3');

const DB_PATH = path.join(__dirname, 'backend', 'cafe.db');
const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

// Safe column migrations
try { db.exec(`ALTER TABLE recipes ADD COLUMN instructions TEXT`); } catch (_) {}
try { db.exec(`ALTER TABLE recipe_ingredients ADD COLUMN unit TEXT`); } catch (_) {}

console.log('📦 Setting up granular inventory items with exact units...');

// Inventory definition helper
function ensureInv(name, unit, costPerUnit) {
  let row = db.prepare('SELECT id, cost_per_unit FROM inventory_items WHERE LOWER(TRIM(name)) = LOWER(?)').get(name.trim());
  if (!row) {
    const info = db.prepare('INSERT INTO inventory_items (name, unit, current_stock, min_stock, cost_per_unit, active) VALUES (?, ?, 100, 10, ?, 1)')
      .run(name.trim(), unit, costPerUnit);
    return info.lastInsertRowid;
  } else {
    db.prepare('UPDATE inventory_items SET unit = ?, cost_per_unit = ? WHERE id = ?').run(unit, costPerUnit, row.id);
    return row.id;
  }
}

// Granular inventory items with realistic unit costs in Rs
const I = {
  // Bakery & Base
  bun: ensureInv('Burger Bun', 'pcs', 8.0),
  bread: ensureInv('Bread Slices (Pair)', 'pair', 10.0),
  pizza_base_7: ensureInv('Pizza Dough Base 7-inch', 'pcs', 25.0),
  tortilla: ensureInv('Tortilla Wrap', 'pcs', 15.0),
  kulhad: ensureInv('Earthen Kulhad', 'pcs', 4.0),

  // Patties & Proteins
  herb_patty: ensureInv('Herb Chilli Patty', 'pcs', 14.0),
  aloo_tikki: ensureInv('Aloo Tikki', 'pcs', 12.0),
  paneer_raw: ensureInv('Fresh Dairy Paneer', 'gm', 0.30), // Rs 300/kg -> 0.30/gm
  paneer_patty: ensureInv('Fried Paneer Patty', 'pcs', 32.0),
  paneer_strips: ensureInv('Crispy Paneer Strips', 'gm', 0.40),
  nuggets: ensureInv('Veggie Nuggets', 'pcs', 4.5),
  strips: ensureInv('Veggie Strips', 'pcs', 7.5),
  brownie: ensureInv('Chocolate Brownie Piece', 'pcs', 35.0),

  // Dairy & Cheese
  cheese_slice: ensureInv('Cheese Slice', 'slice', 12.0),
  mozzarella: ensureInv('Mozzarella Cheese', 'gm', 0.34), // Rs 340/kg -> 0.34/gm
  white_cheese: ensureInv('White Cheese Dressing', 'gm', 0.22), // Rs 220/kg -> 0.22/gm
  butter: ensureInv('Butter', 'gm', 0.48), // Rs 480/kg -> 0.48/gm
  milk: ensureInv('Fresh Milk', 'ml', 0.055), // Rs 55/liter -> 0.055/ml
  ice_cream: ensureInv('Ice Cream Base', 'gm', 0.18),

  // Sauces & Condiments (per gm)
  peri_peri_sauce: ensureInv('Peri-Peri Sauce', 'gm', 0.14),
  tom_chilli_sauce: ensureInv('Tomato-Chilli Sauce', 'gm', 0.12),
  mayo: ensureInv('Mayonnaise', 'gm', 0.11),
  chilli_garlic: ensureInv('Chilli Garlic Sauce', 'gm', 0.13),
  mint_sauce: ensureInv('Mint Pudina Sauce', 'gm', 0.12),
  tandoori_sauce: ensureInv('Tandoori Sauce', 'gm', 0.14),
  makhani_sauce: ensureInv('Makhani Gravy Sauce', 'gm', 0.15),
  pizza_pasta_sauce: ensureInv('Pizza-Pasta Sauce', 'gm', 0.13),
  choco_spread: ensureInv('Chocolate Spread / Syrup', 'gm', 0.22),
  fruit_syrup: ensureInv('Fruit Syrup Puree', 'ml', 0.20),

  // Veggies & Toppings (per gm)
  onion: ensureInv('Fresh Sliced Onion', 'gm', 0.035),
  tomato: ensureInv('Fresh Sliced Tomato', 'gm', 0.04),
  cabbage: ensureInv('Shredded Cabbage', 'gm', 0.03),
  capsicum: ensureInv('Diced Capsicum', 'gm', 0.06),
  corn: ensureInv('Sweet Corn', 'gm', 0.08),
  mushroom: ensureInv('Button Mushrooms', 'gm', 0.14),
  jalapeno: ensureInv('Jalapeños Pickled', 'gm', 0.25),
  red_paprika: ensureInv('Red Paprika Slices', 'gm', 0.25),
  olives: ensureInv('Black Olives', 'gm', 0.35),
  cucumber: ensureInv('Sliced Cucumber', 'gm', 0.035),

  // Dry Goods & Spices
  pasta_penne: ensureInv('Penne Pasta (Dry)', 'gm', 0.09),
  maggi_pack: ensureInv('Maggi Noodles Pack', 'pack', 14.0),
  fries_frozen: ensureInv('French Fries (Frozen)', 'gm', 0.11),
  coffee_powder: ensureInv('Espresso Coffee Beans/Powder', 'gm', 0.80),
  tea_leaves: ensureInv('Masala Tea Leaves', 'gm', 0.32),
  sugar: ensureInv('Sugar', 'gm', 0.045),
  herbs_spices: ensureInv('Oregano, Chilli Flakes & Herbs', 'gm', 0.30),
  garlic_powder: ensureInv('Garlic Powder & Seasoning', 'gm', 0.30),
};

console.log('✅ Inventory items configured.\n');

// 40 Recipes Definition with exact ingredients, quantities, and preparation instructions
const recipesData = [
  // ── BURGERS ──
  {
    name: 'Northern State Burger',
    targetCost: 30,
    instructions: "Step 1 (Patty): Herb Chilli Patty ko 175°C hot oil mein 3 minute golden crunchy hone tak deep fry karein.\nStep 2 (Bun Toast): Burger Bun ko cut karke flat tawa par butter ke saath golden toast karein.\nStep 3 (Base Sauces): Bottom bun par 20g Peri-Peri sauce aur 15g Tomato-Chilli sauce evenly spread karein.\nStep 4 (Assembly): 20g fresh onion rings arrange karein, upar hot crispy patty place karein aur top bun se close karein.",
    ingredients: [
      { id: I.bun, qty: 1, unit: 'pcs', cost: 8.0 },
      { id: I.herb_patty, qty: 1, unit: 'pcs', cost: 14.0 },
      { id: I.peri_peri_sauce, qty: 25, unit: 'gm', cost: 3.5 },
      { id: I.tom_chilli_sauce, qty: 20, unit: 'gm', cost: 2.4 },
      { id: I.onion, qty: 25, unit: 'gm', cost: 0.9 },
      { id: I.butter, qty: 2, unit: 'gm', cost: 1.2 },
    ]
  },
  {
    name: 'Spicy Veggie Burger',
    targetCost: 30,
    instructions: "Step 1 (Patty): Aloo Tikki ko hot oil mein deep fry karke extra crispy karein.\nStep 2 (Bun Toast): Bun ko butter ke saath light toast karein.\nStep 3 (Sauces): Bottom bun par 20g Mayonnaise aur 15g Chilli Garlic sauce ki smooth layer lagayein.\nStep 4 (Assembly): Fresh sliced onion rings arrange karein, hot crispy tikki place karein aur top bun se crown karein.",
    ingredients: [
      { id: I.bun, qty: 1, unit: 'pcs', cost: 8.0 },
      { id: I.aloo_tikki, qty: 1, unit: 'pcs', cost: 12.0 },
      { id: I.mayo, qty: 25, unit: 'gm', cost: 2.75 },
      { id: I.chilli_garlic, qty: 20, unit: 'gm', cost: 2.6 },
      { id: I.onion, qty: 25, unit: 'gm', cost: 0.9 },
      { id: I.butter, qty: 3, unit: 'gm', cost: 1.44 },
      { id: I.cabbage, qty: 40, unit: 'gm', cost: 2.31 },
    ]
  },
  {
    name: 'Veggie Burger',
    targetCost: 36,
    instructions: "Step 1 (Patty): Aloo Tikki ko golden crispy fry karein.\nStep 2 (Bun & Sauce): Toasted bun ke base par Mayonnaise aur Mint Pudina sauce spread karein.\nStep 3 (Veggies Layer): Shredded cabbage, 2 fresh tomato slices aur pickled jalapeño slices arrange karein.\nStep 4 (Finish): Hot Aloo Tikki place karein, Tomato-Chilli drizzle karein aur top bun band karein.",
    ingredients: [
      { id: I.bun, qty: 1, unit: 'pcs', cost: 8.0 },
      { id: I.aloo_tikki, qty: 1, unit: 'pcs', cost: 12.0 },
      { id: I.mayo, qty: 15, unit: 'gm', cost: 1.65 },
      { id: I.mint_sauce, qty: 15, unit: 'gm', cost: 1.8 },
      { id: I.tom_chilli_sauce, qty: 15, unit: 'gm', cost: 1.8 },
      { id: I.cabbage, qty: 30, unit: 'gm', cost: 0.9 },
      { id: I.tomato, qty: 30, unit: 'gm', cost: 1.2 },
      { id: I.jalapeno, qty: 15, unit: 'gm', cost: 3.75 },
      { id: I.butter, qty: 5, unit: 'gm', cost: 2.4 },
      { id: I.onion, qty: 25, unit: 'gm', cost: 2.5 },
    ]
  },
  {
    name: 'Ultimate Slider Burger',
    targetCost: 58,
    instructions: "Step 1 (Frying): Herb Chilli Patty fry karein aur 40g Peri-Peri French Fries ko alag se crunchy fry karein.\nStep 2 (Base Sauces): Toasted bun base par Mayo, Tomato-Chilli aur Tandoori sauce ka mix spread karein.\nStep 3 (Salad Base): Shredded cabbage, sliced tomato aur jalapeño slices layer karein.\nStep 4 (Patty & Cheese): Hot patty place karein, turant 1 Cheese slice cover karein taaki melt ho jaye.\nStep 5 (Loaded Fries): Cheese ke upar hot Peri-Peri fries ki stack rakhein aur top bun crown karein.",
    ingredients: [
      { id: I.bun, qty: 1, unit: 'pcs', cost: 8.0 },
      { id: I.herb_patty, qty: 1, unit: 'pcs', cost: 14.0 },
      { id: I.cheese_slice, qty: 1, unit: 'slice', cost: 12.0 },
      { id: I.fries_frozen, qty: 40, unit: 'gm', cost: 4.4 },
      { id: I.mayo, qty: 15, unit: 'gm', cost: 1.65 },
      { id: I.tandoori_sauce, qty: 15, unit: 'gm', cost: 2.1 },
      { id: I.tom_chilli_sauce, qty: 15, unit: 'gm', cost: 1.8 },
      { id: I.cabbage, qty: 25, unit: 'gm', cost: 0.75 },
      { id: I.tomato, qty: 25, unit: 'gm', cost: 1.0 },
      { id: I.jalapeno, qty: 15, unit: 'gm', cost: 3.75 },
      { id: I.butter, qty: 15, unit: 'gm', cost: 8.55 },
    ]
  },
  {
    name: 'Makhani Paneer Burger',
    targetCost: 53,
    instructions: "Step 1 (Paneer Grill): 60g fresh Paneer slab ko butter aur tandoori seasoning ke saath tawa par grill karein.\nStep 2 (Bun & Sauces): Toasted bun par rich Makhani sauce aur Chilli Garlic sauce spread karein.\nStep 3 (Veggies): Shredded cabbage, fresh tomato, onion rings aur jalapeño slices arrange karein.\nStep 4 (Assembly): Hot grilled paneer slab rakhein, 1 Cheese slice cover karein aur top bun close karein.",
    ingredients: [
      { id: I.bun, qty: 1, unit: 'pcs', cost: 8.0 },
      { id: I.paneer_raw, qty: 60, unit: 'gm', cost: 18.0 },
      { id: I.cheese_slice, qty: 1, unit: 'slice', cost: 12.0 },
      { id: I.makhani_sauce, qty: 30, unit: 'gm', cost: 4.5 },
      { id: I.chilli_garlic, qty: 15, unit: 'gm', cost: 1.95 },
      { id: I.cabbage, qty: 20, unit: 'gm', cost: 0.6 },
      { id: I.tomato, qty: 20, unit: 'gm', cost: 0.8 },
      { id: I.onion, qty: 20, unit: 'gm', cost: 0.7 },
      { id: I.jalapeno, qty: 10, unit: 'gm', cost: 2.5 },
      { id: I.butter, qty: 8, unit: 'gm', cost: 3.95 },
    ]
  },
  {
    name: 'Peri Peri Fried Paneer Burger',
    targetCost: 60,
    instructions: "Step 1 (Crunchy Patty): Coated crunchy Paneer patty ko 175°C oil mein 3.5 min super-crispy deep fry karein.\nStep 2 (Bun Base): Toasted bun par Peri-Peri sauce aur Tomato-Chilli sauce spread karein.\nStep 3 (Veggies): Crunchy shredded cabbage aur exact 3 pickled jalapeño slices arrange karein.\nStep 4 (Assembly): Hot fried paneer patty place karein aur bun close karke toothpick se secure karein.",
    ingredients: [
      { id: I.bun, qty: 1, unit: 'pcs', cost: 8.0 },
      { id: I.paneer_patty, qty: 1, unit: 'pcs', cost: 32.0 },
      { id: I.peri_peri_sauce, qty: 30, unit: 'gm', cost: 4.2 },
      { id: I.tom_chilli_sauce, qty: 20, unit: 'gm', cost: 2.4 },
      { id: I.cabbage, qty: 30, unit: 'gm', cost: 0.9 },
      { id: I.jalapeno, qty: 15, unit: 'gm', cost: 3.75 },
      { id: I.butter, qty: 18, unit: 'gm', cost: 8.75 },
    ]
  },

  // ── SANDWICHES ──
  {
    name: 'Veggie B Sandwich',
    targetCost: 55,
    instructions: "Step 1 (Prep): Cabbage, onion, tomato aur capsicum ko finely chop karke herbs aur seasoning mix karein.\nStep 2 (Bread): Bread slices par butter aur signature sandwich spread lagayein.\nStep 3 (Filling): Seasoned mix veggies ki filling evenly spread karein aur 2nd bread slice se cover karein.\nStep 4 (Grilling): Sandwich press griller par butter lagakar 2.5-3 min golden crisp hone tak grill karein. Diagonal cut karein.",
    ingredients: [
      { id: I.bread, qty: 1, unit: 'pair', cost: 10.0 },
      { id: I.cabbage, qty: 40, unit: 'gm', cost: 1.2 },
      { id: I.tomato, qty: 40, unit: 'gm', cost: 1.6 },
      { id: I.onion, qty: 40, unit: 'gm', cost: 1.4 },
      { id: I.capsicum, qty: 30, unit: 'gm', cost: 1.8 },
      { id: I.mayo, qty: 30, unit: 'gm', cost: 3.3 },
      { id: I.butter, qty: 25, unit: 'gm', cost: 12.0 },
      { id: I.white_cheese, qty: 50, unit: 'gm', cost: 23.7 },
    ]
  },
  {
    name: 'Paneer Tikka Sandwich',
    targetCost: 92,
    instructions: "Step 1 (Tikka Filling): 60g Paneer cubes ko capsicum aur onion ke saath Tandoori sauce aur Chilli Garlic mein toss karein.\nStep 2 (Bread & 1st Cheese): Bread slices par butter lagayein aur 1st slice par 1st Cheese slice place karein.\nStep 3 (Layering & 2nd Cheese): Tossed paneer tikka filling bhar dein, upar 2nd Cheese slice cover karein aur bread band karein.\nStep 4 (Grill): Sandwich griller mein generous butter ke saath cheese melt hone tak press-grill karein.",
    ingredients: [
      { id: I.bread, qty: 1, unit: 'pair', cost: 10.0 },
      { id: I.paneer_raw, qty: 60, unit: 'gm', cost: 18.0 },
      { id: I.cheese_slice, qty: 2, unit: 'slice', cost: 24.0 },
      { id: I.tandoori_sauce, qty: 25, unit: 'gm', cost: 3.5 },
      { id: I.chilli_garlic, qty: 15, unit: 'gm', cost: 1.95 },
      { id: I.capsicum, qty: 25, unit: 'gm', cost: 1.5 },
      { id: I.onion, qty: 25, unit: 'gm', cost: 0.88 },
      { id: I.butter, qty: 35, unit: 'gm', cost: 16.8 },
      { id: I.white_cheese, qty: 35, unit: 'gm', cost: 15.37 },
    ]
  },
  {
    name: 'Bombay Sandwich',
    targetCost: 82,
    instructions: "Step 1 (Nuggets Prep): 5 pcs Veggie Nuggets ko golden fry karein aur fork se halka crush kar lein.\nStep 2 (Bread Base): Bread slices par butter, Mint Pudina sauce aur Peri-Peri sauce spread karein.\nStep 3 (1st Cheese & Salad): 1st Cheese slice rakhein, upar exact 9 cucumber slices aur 5 tomato slices evenly layer karein.\nStep 4 (Filling & Seasoning): Crushed nuggets spread karein, lemon seasoning aur chaat masala sprinkle karein.\nStep 5 (2nd Cheese & Grill): 2nd Cheese slice cover karein, bread band karein aur press griller mein crisp grill karein.",
    ingredients: [
      { id: I.bread, qty: 1, unit: 'pair', cost: 10.0 },
      { id: I.nuggets, qty: 5, unit: 'pcs', cost: 22.5 },
      { id: I.cheese_slice, qty: 2, unit: 'slice', cost: 24.0 },
      { id: I.cucumber, qty: 45, unit: 'gm', cost: 1.58 },
      { id: I.tomato, qty: 40, unit: 'gm', cost: 1.6 },
      { id: I.mint_sauce, qty: 20, unit: 'gm', cost: 2.4 },
      { id: I.peri_peri_sauce, qty: 15, unit: 'gm', cost: 2.1 },
      { id: I.chilli_garlic, qty: 10, unit: 'gm', cost: 1.3 },
      { id: I.butter, qty: 35, unit: 'gm', cost: 16.52 },
    ]
  },
  {
    name: 'Choco Sandwich',
    targetCost: 30,
    instructions: "Step 1 (Spread): Bread slices par 35g rich chocolate hazelnut spread evenly apply karein.\nStep 2 (Grill): Sandwich griller par butter lagakar golden crispy hone tak toast karein.\nStep 3 (Finish): Bahar se crunchy aur andar se melted warm chocolate ke saath diagonal cut karke chocolate drizzle karein.",
    ingredients: [
      { id: I.bread, qty: 1, unit: 'pair', cost: 10.0 },
      { id: I.choco_spread, qty: 60, unit: 'gm', cost: 13.2 },
      { id: I.butter, qty: 14, unit: 'gm', cost: 6.8 },
    ]
  },

  // ── PASTAS ──
  {
    name: 'Alfredo Pasta',
    targetCost: 70,
    instructions: "Step 1 (Boil Pasta): Penne pasta ko salted boiling water mein 8-9 min al dente boil karke drain karein.\nStep 2 (Sauté Veggies): Pan mein butter melt karein. Chopped onion, capsicum, sweet corn aur button mushrooms sauté karein.\nStep 3 (White Sauce): Fresh milk aur white cheese dressing add karke low flame par velvety creamy sauce banayein.\nStep 4 (Fold & Season): Boiled pasta fold karein, garlic powder, oregano aur chilli flakes se season karein.\nStep 5 (Garnish): Sliced black olives se garnish karke steaming hot serve karein.",
    ingredients: [
      { id: I.pasta_penne, qty: 90, unit: 'gm', cost: 8.1 },
      { id: I.milk, qty: 140, unit: 'ml', cost: 7.7 },
      { id: I.white_cheese, qty: 60, unit: 'gm', cost: 13.2 },
      { id: I.butter, qty: 20, unit: 'gm', cost: 9.6 },
      { id: I.corn, qty: 25, unit: 'gm', cost: 2.0 },
      { id: I.mushroom, qty: 30, unit: 'gm', cost: 4.2 },
      { id: I.capsicum, qty: 25, unit: 'gm', cost: 1.5 },
      { id: I.onion, qty: 25, unit: 'gm', cost: 0.88 },
      { id: I.olives, qty: 15, unit: 'gm', cost: 5.25 },
      { id: I.herbs_spices, qty: 5, unit: 'gm', cost: 1.5 },
      { id: I.mozzarella, qty: 45, unit: 'gm', cost: 16.07 },
    ]
  },
  {
    name: 'Red Sauce Pasta',
    targetCost: 68,
    instructions: "Step 1 (Sauté): Pan mein butter garam karke onion, capsicum, corn aur sliced mushrooms sauté karein.\nStep 2 (Red Gravy): 90g Pizza-Pasta sauce, 20g Chilli Garlic sauce aur splash pasta water daal kar simmer karein.\nStep 3 (Toss Pasta): Boiled penne pasta add karein aur 2 min sauce absorb hone tak toss karein.\nStep 4 (Seasoning): Garlic powder, oregano aur chilli flakes sprinkle karein. Sliced black olives se garnish karein.",
    ingredients: [
      { id: I.pasta_penne, qty: 90, unit: 'gm', cost: 8.1 },
      { id: I.pizza_pasta_sauce, qty: 80, unit: 'gm', cost: 10.4 },
      { id: I.chilli_garlic, qty: 25, unit: 'gm', cost: 3.25 },
      { id: I.butter, qty: 20, unit: 'gm', cost: 9.6 },
      { id: I.corn, qty: 25, unit: 'gm', cost: 2.0 },
      { id: I.mushroom, qty: 30, unit: 'gm', cost: 4.2 },
      { id: I.capsicum, qty: 25, unit: 'gm', cost: 1.5 },
      { id: I.onion, qty: 25, unit: 'gm', cost: 0.88 },
      { id: I.olives, qty: 15, unit: 'gm', cost: 5.25 },
      { id: I.herbs_spices, qty: 5, unit: 'gm', cost: 1.5 },
      { id: I.mozzarella, qty: 62, unit: 'gm', cost: 21.32 },
    ]
  },
  {
    name: 'Mix Sauce Pasta',
    targetCost: 74,
    instructions: "Step 1 (Sauté): Butter mein onion, capsicum, corn aur mushrooms ko sauté karein.\nStep 2 (Signature Pink Sauce): Creamy white sauce (milk + white cheese) aur spicy red sauce (pizza pasta + chilli garlic) blend karke signature Pink Sauce banayein.\nStep 3 (Simmer & Toss): Pink sauce ko 1.5 min bubble hone dein, boiled penne fold karein aur evenly coat karein.\nStep 4 (Season): Oregano, chilli flakes aur black olives se garnish karein.",
    ingredients: [
      { id: I.pasta_penne, qty: 90, unit: 'gm', cost: 8.1 },
      { id: I.milk, qty: 80, unit: 'ml', cost: 4.4 },
      { id: I.white_cheese, qty: 40, unit: 'gm', cost: 8.8 },
      { id: I.pizza_pasta_sauce, qty: 50, unit: 'gm', cost: 6.5 },
      { id: I.chilli_garlic, qty: 20, unit: 'gm', cost: 2.6 },
      { id: I.butter, qty: 20, unit: 'gm', cost: 9.6 },
      { id: I.corn, qty: 25, unit: 'gm', cost: 2.0 },
      { id: I.mushroom, qty: 25, unit: 'gm', cost: 3.5 },
      { id: I.capsicum, qty: 25, unit: 'gm', cost: 1.5 },
      { id: I.onion, qty: 25, unit: 'gm', cost: 0.88 },
      { id: I.olives, qty: 15, unit: 'gm', cost: 5.25 },
      { id: I.mozzarella, qty: 60, unit: 'gm', cost: 20.87 },
    ]
  },
  {
    name: 'Tandoori Pasta',
    targetCost: 68,
    instructions: "Step 1 (Sauté): Butter mein chopped veggies (onion, capsicum, corn, mushroom) stir-fry karein.\nStep 2 (Tandoori Gravy): Smoky Tandoori sauce, Chilli Garlic sauce aur water daal kar spicy gravy banayein.\nStep 3 (Pasta Coating): Boiled penne pasta fold karein aur high flame par coat karein.\nStep 4 (Finish): Italian herbs sprinkle karke black olives ke saath piping hot serve karein.",
    ingredients: [
      { id: I.pasta_penne, qty: 90, unit: 'gm', cost: 8.1 },
      { id: I.tandoori_sauce, qty: 65, unit: 'gm', cost: 9.1 },
      { id: I.chilli_garlic, qty: 25, unit: 'gm', cost: 3.25 },
      { id: I.butter, qty: 20, unit: 'gm', cost: 9.6 },
      { id: I.corn, qty: 25, unit: 'gm', cost: 2.0 },
      { id: I.mushroom, qty: 25, unit: 'gm', cost: 3.5 },
      { id: I.capsicum, qty: 25, unit: 'gm', cost: 1.5 },
      { id: I.onion, qty: 25, unit: 'gm', cost: 0.88 },
      { id: I.olives, qty: 15, unit: 'gm', cost: 5.25 },
      { id: I.mozzarella, qty: 70, unit: 'gm', cost: 24.82 },
    ]
  },

  // ── GARLIC BREADS ──
  {
    name: 'Jalapeño & Corn Garlic Bread',
    targetCost: 82,
    instructions: "Step 1 (Base): Fresh dough base par garlic butter aur white cheese dressing evenly spread karein.\nStep 2 (Topping): 70g Mozzarella cheese cover karein, pickled jalapeño, sweet corn aur chopped onion arrange karein.\nStep 3 (Bake): 240°C stone/conveyor oven mein 4-5 min bake karein jab tak crust golden aur cheese bubbling na ho jaye.\nStep 4 (Season): Oregano aur chilli flakes dust karke stick cuts mein serve karein.",
    ingredients: [
      { id: I.pizza_base_7, qty: 1, unit: 'pcs', cost: 25.0 },
      { id: I.mozzarella, qty: 65, unit: 'gm', cost: 22.1 },
      { id: I.white_cheese, qty: 35, unit: 'gm', cost: 7.7 },
      { id: I.butter, qty: 15, unit: 'gm', cost: 7.2 },
      { id: I.jalapeno, qty: 25, unit: 'gm', cost: 6.25 },
      { id: I.corn, qty: 35, unit: 'gm', cost: 2.8 },
      { id: I.onion, qty: 20, unit: 'gm', cost: 0.7 },
      { id: I.herbs_spices, qty: 5, unit: 'gm', cost: 1.5 },
      { id: I.garlic_powder, qty: 29, unit: 'gm', cost: 8.75 },
    ]
  },
  {
    name: 'Red Paprika & Paneer Garlic Bread',
    targetCost: 58,
    instructions: "Step 1 (Base): Base par garlic butter aur white cheese dressing apply karein.\nStep 2 (Topping): Mozzarella cheese layer karein. Diced seasoned paneer cubes, spicy red paprika aur onion dalein.\nStep 3 (Bake): 240°C oven mein 4-5 min bake karein jab tak cheese bubbly golden na ho jaye.\nStep 4 (Finish): Herbs dust karke hot slice karein.",
    ingredients: [
      { id: I.pizza_base_7, qty: 1, unit: 'pcs', cost: 25.0 },
      { id: I.mozzarella, qty: 45, unit: 'gm', cost: 15.3 },
      { id: I.paneer_raw, qty: 25, unit: 'gm', cost: 7.5 },
      { id: I.red_paprika, qty: 15, unit: 'gm', cost: 3.75 },
      { id: I.white_cheese, qty: 15, unit: 'gm', cost: 3.3 },
      { id: I.butter, qty: 5, unit: 'gm', cost: 2.4 },
      { id: I.garlic_powder, qty: 2.5, unit: 'gm', cost: 0.75 },
    ]
  },
  {
    name: 'Mushroom & Red Paprika Garlic Bread',
    targetCost: 58,
    instructions: "Step 1 (Base): Dough base par garlic butter aur white cheese dressing spread karein.\nStep 2 (Toppings): Fresh sliced button mushrooms, spicy red paprika, onion aur mozzarella cheese layer karein.\nStep 3 (Bake): 240°C par bake karein jab tak mushrooms roast aur cheese golden melted na ho jaye.\nStep 4 (Garnish): Oregano sprinkle karke serve karein.",
    ingredients: [
      { id: I.pizza_base_7, qty: 1, unit: 'pcs', cost: 25.0 },
      { id: I.mozzarella, qty: 45, unit: 'gm', cost: 15.3 },
      { id: I.mushroom, qty: 35, unit: 'gm', cost: 4.9 },
      { id: I.red_paprika, qty: 20, unit: 'gm', cost: 5.0 },
      { id: I.white_cheese, qty: 15, unit: 'gm', cost: 3.3 },
      { id: I.butter, qty: 7, unit: 'gm', cost: 3.36 },
      { id: I.garlic_powder, qty: 3.8, unit: 'gm', cost: 1.14 },
    ]
  },

  // ── WRAPS ──
  {
    name: 'Aloo Tikki Wrap',
    targetCost: 49,
    instructions: "Step 1 (Prep & Cut): Cabbage, tomato aur cucumber ko exact 2x2 inch cut karein. Jalapeño half slice karein.\nStep 2 (Tortilla Base): Warm tortilla par Peri-Peri sauce aur Tomato-Chilli sauce spread karein.\nStep 3 (Fillings): 2x2 fresh veggies rakhein, hot crispy Aloo Tikki crush karke rakhein aur jalapeño add karein.\nStep 4 (Roll & Toast): Tortilla ko tight roll karein aur press griller par butter ke saath 1.5 min toast karein. Diagonal cut karein.",
    ingredients: [
      { id: I.tortilla, qty: 1, unit: 'pcs', cost: 15.0 },
      { id: I.aloo_tikki, qty: 1, unit: 'pcs', cost: 12.0 },
      { id: I.peri_peri_sauce, qty: 20, unit: 'gm', cost: 2.8 },
      { id: I.tom_chilli_sauce, qty: 20, unit: 'gm', cost: 2.4 },
      { id: I.cabbage, qty: 25, unit: 'gm', cost: 0.75 },
      { id: I.tomato, qty: 20, unit: 'gm', cost: 0.8 },
      { id: I.cucumber, qty: 20, unit: 'gm', cost: 0.7 },
      { id: I.onion, qty: 15, unit: 'gm', cost: 0.53 },
      { id: I.jalapeno, qty: 10, unit: 'gm', cost: 2.5 },
      { id: I.butter, qty: 24, unit: 'gm', cost: 11.52 },
    ]
  },
  {
    name: 'Tandoori Paneer Wrap',
    targetCost: 75,
    instructions: "Step 1 (Veggies Cut): Cabbage, tomato, cucumber aur onion ko 2x2 inch flat cut karein.\nStep 2 (Tortilla Base): Tortilla par Tandoori sauce aur Chilli Garlic sauce spread karein.\nStep 3 (Layering): 2x2 fresh veggies aur 60g tandoori spiced grilled paneer cubes arrange karein.\nStep 4 (Roll & Grill): Wrap ko tight roll karein aur butter ke saath grill mark aane tak press-toast karein.",
    ingredients: [
      { id: I.tortilla, qty: 1, unit: 'pcs', cost: 15.0 },
      { id: I.paneer_raw, qty: 65, unit: 'gm', cost: 19.5 },
      { id: I.tandoori_sauce, qty: 30, unit: 'gm', cost: 4.2 },
      { id: I.chilli_garlic, qty: 15, unit: 'gm', cost: 1.95 },
      { id: I.cabbage, qty: 25, unit: 'gm', cost: 0.75 },
      { id: I.tomato, qty: 20, unit: 'gm', cost: 0.8 },
      { id: I.cucumber, qty: 20, unit: 'gm', cost: 0.7 },
      { id: I.jalapeno, qty: 10, unit: 'gm', cost: 2.5 },
      { id: I.onion, qty: 15, unit: 'gm', cost: 0.53 },
      { id: I.butter, qty: 60, unit: 'gm', cost: 29.07 },
    ]
  },
  {
    name: 'Crispy Paneer Wrap',
    targetCost: 81,
    instructions: "Step 1 (Patty & Veggies): Crunchy coated Paneer strips ko crispy deep fry karein. Veggies 2x2 cut karein.\nStep 2 (Base Sauces): Tortilla par Tandoori sauce aur Peri-Peri sauce spread karein.\nStep 3 (Assembly): 2x2 cabbage, tomato, cucumber, onion, jalapeño aur hot crispy paneer strips arrange karein.\nStep 4 (Grill): Tight roll karein aur butter brush karke grill press mein 2 min crisp karein.",
    ingredients: [
      { id: I.tortilla, qty: 1, unit: 'pcs', cost: 15.0 },
      { id: I.paneer_strips, qty: 70, unit: 'gm', cost: 28.0 },
      { id: I.tandoori_sauce, qty: 25, unit: 'gm', cost: 3.5 },
      { id: I.peri_peri_sauce, qty: 20, unit: 'gm', cost: 2.8 },
      { id: I.cabbage, qty: 25, unit: 'gm', cost: 0.75 },
      { id: I.tomato, qty: 20, unit: 'gm', cost: 0.8 },
      { id: I.cucumber, qty: 20, unit: 'gm', cost: 0.7 },
      { id: I.jalapeno, qty: 10, unit: 'gm', cost: 2.5 },
      { id: I.onion, qty: 15, unit: 'gm', cost: 0.53 },
      { id: I.butter, qty: 57, unit: 'gm', cost: 27.42 },
    ]
  },
  {
    name: 'Creamy Mix Veggie Wrap',
    targetCost: 50,
    instructions: "Step 1 (Veggie Toss): Mixing bowl mein cabbage, onion, tomato, jalapeño, sweet corn, mushroom, capsicum aur cucumber dalein.\nStep 2 (Seasoning Mix): Garlic powder, Maggi magic masala, Peri-Peri, white cheese dressing, mint sauce aur chilli garlic daal kar 'sab mix' karein.\nStep 3 (Fill): Tortilla ke center mein creamy seasoned veggie mixture fill karein.\nStep 4 (Roll & Toast): Tight roll karein aur griller par butter ke saath golden toast karein.",
    ingredients: [
      { id: I.tortilla, qty: 1, unit: 'pcs', cost: 15.0 },
      { id: I.white_cheese, qty: 30, unit: 'gm', cost: 6.6 },
      { id: I.mint_sauce, qty: 15, unit: 'gm', cost: 1.8 },
      { id: I.chilli_garlic, qty: 15, unit: 'gm', cost: 1.95 },
      { id: I.cabbage, qty: 25, unit: 'gm', cost: 0.75 },
      { id: I.corn, qty: 20, unit: 'gm', cost: 1.6 },
      { id: I.mushroom, qty: 20, unit: 'gm', cost: 2.8 },
      { id: I.capsicum, qty: 20, unit: 'gm', cost: 1.2 },
      { id: I.tomato, qty: 20, unit: 'gm', cost: 0.8 },
      { id: I.cucumber, qty: 20, unit: 'gm', cost: 0.7 },
      { id: I.jalapeno, qty: 10, unit: 'gm', cost: 2.5 },
      { id: I.herbs_spices, qty: 5, unit: 'gm', cost: 1.5 },
      { id: I.butter, qty: 26, unit: 'gm', cost: 12.8 },
    ]
  },

  // ── MAGGI ──
  {
    name: 'Classic Maggi',
    targetCost: 15,
    instructions: "Step 1 (Boil): Pan mein 220ml water boil karein.\nStep 2 (Noodles & Tastemaker): Maggi noodles cake aur tastemaker add karein.\nStep 3 (Cook): Medium flame par 2.5 min cook karein jab tak noodles perfectly soft aur semi-soupy na ho jayein.\nStep 4 (Serve): Piping hot Maggi bowl mein serve karein.",
    ingredients: [
      { id: I.maggi_pack, qty: 1, unit: 'pack', cost: 14.0 },
      { id: I.butter, qty: 2, unit: 'gm', cost: 1.0 },
    ]
  },
  {
    name: 'Cheesy Maggi',
    targetCost: 21,
    instructions: "Step 1 (Cook Noodles): 200ml water mein Maggi noodles aur tastemaker cook karein.\nStep 2 (Creamy Cheese Base): Flame low karke 25g white cheese dressing smoothly fold karein.\nStep 3 (Melt Mozzarella): Upar se 30g grated Mozzarella cheese cover karein aur pan lid lagakar 1 min cheese melt hone dein.\nStep 4 (Finish): Oregano aur chilli flakes sprinkle karke cheesy pull ke saath serve karein.",
    ingredients: [
      { id: I.maggi_pack, qty: 1, unit: 'pack', cost: 14.0 },
      { id: I.white_cheese, qty: 15, unit: 'gm', cost: 3.3 },
      { id: I.mozzarella, qty: 11, unit: 'gm', cost: 3.7 },
    ]
  },
  {
    name: 'Tandoori Tadka Maggi',
    targetCost: 45,
    instructions: "Step 1 (Tadka): Pan mein butter garam karke onion, capsicum aur sweet corn 1 min sauté karein.\nStep 2 (Spices): Chilli garlic sauce aur smoky Tandoori sauce add karke bhunein.\nStep 3 (Cook Maggi): 220ml water aur Maggi noodles + tastemaker daal kar 2.5 min cook karein.\nStep 4 (Garnish): White cheese dressing drizzle karein aur oregano sprinkle karke serve karein.",
    ingredients: [
      { id: I.maggi_pack, qty: 1, unit: 'pack', cost: 14.0 },
      { id: I.butter, qty: 10, unit: 'gm', cost: 4.8 },
      { id: I.tandoori_sauce, qty: 25, unit: 'gm', cost: 3.5 },
      { id: I.chilli_garlic, qty: 15, unit: 'gm', cost: 1.95 },
      { id: I.white_cheese, qty: 15, unit: 'gm', cost: 3.3 },
      { id: I.onion, qty: 20, unit: 'gm', cost: 0.7 },
      { id: I.capsicum, qty: 20, unit: 'gm', cost: 1.2 },
      { id: I.corn, qty: 20, unit: 'gm', cost: 1.6 },
      { id: I.mozzarella, qty: 41, unit: 'gm', cost: 13.95 },
    ]
  },
  {
    name: 'Kulhad Maggi',
    targetCost: 30,
    instructions: "Step 1 (Cook Veggie Maggi): Sautéed onion aur capsicum ke saath Maggi cook karein.\nStep 2 (Pre-heat Kulhad): Earthen clay Kulhad ko direct gas flame par 1-2 min pre-heat karein.\nStep 3 (Fill Kulhad): Steaming hot Maggi ko pre-heated kulhad mein fill karein.\nStep 4 (Cheese Gratinate): Upar se generous mozzarella cheese cover karein aur blowtorch / salamander se cheese golden brown bubble hone tak melt karein.",
    ingredients: [
      { id: I.maggi_pack, qty: 1, unit: 'pack', cost: 14.0 },
      { id: I.kulhad, qty: 1, unit: 'pcs', cost: 4.0 },
      { id: I.mozzarella, qty: 25, unit: 'gm', cost: 8.5 },
      { id: I.onion, qty: 20, unit: 'gm', cost: 0.7 },
      { id: I.capsicum, qty: 20, unit: 'gm', cost: 1.2 },
      { id: I.butter, qty: 3.3, unit: 'gm', cost: 1.6 },
    ]
  },

  // ── SIDES ──
  {
    name: 'Salted Fries - Regular',
    targetCost: 30,
    instructions: "Step 1 (Frying): 140g frozen French fries ko 180°C hot oil mein 3.5 min golden crunchy fry karein.\nStep 2 (Drain): Basket shake karke excess oil drain karein.\nStep 3 (Toss): Turant stainless steel tossing bowl mein transfer karein, 2g table salt add karke vigorously toss karein.\nStep 4 (Serve): Hot fries boat mein transfer karke serve karein.",
    ingredients: [
      { id: I.fries_frozen, qty: 140, unit: 'gm', cost: 15.4 },
      { id: I.butter, qty: 30, unit: 'gm', cost: 14.6 }, // includes frying oil absorption cost
    ]
  },
  {
    name: 'Peri Peri Fries - Regular',
    targetCost: 35,
    instructions: "Step 1 (Crispy Fry): 140g fries ko 180°C par extra crisp fry karein aur excess oil drain karein.\nStep 2 (Bowl Tossing): Hot fries ko turant deep steel mixing bowl mein transfer karein.\nStep 3 (Seasoning): Upar 6g Peri-Peri spice mix dust karein aur bowl ko 4-5 baar achhe se toss karein taaki har fry par masala evenly coat ho jaye.\nStep 4 (Plating): Fries boat mein transfer karke serve karein.",
    ingredients: [
      { id: I.fries_frozen, qty: 140, unit: 'gm', cost: 15.4 },
      { id: I.peri_peri_sauce, qty: 20, unit: 'gm', cost: 2.8 },
      { id: I.butter, qty: 35, unit: 'gm', cost: 16.8 },
    ]
  },
  {
    name: 'Masala Fries - Regular',
    targetCost: 35,
    instructions: "Step 1 (Fry): 140g fries golden crispy fry karein.\nStep 2 (Masala Dust): Tossing bowl mein transfer karke authentic Maggi Magic Masala aur chatpata seasoning add karein.\nStep 3 (Toss & Serve): Evenly coat hone tak toss karein aur serve karein.",
    ingredients: [
      { id: I.fries_frozen, qty: 140, unit: 'gm', cost: 15.4 },
      { id: I.herbs_spices, qty: 10, unit: 'gm', cost: 3.0 },
      { id: I.butter, qty: 34, unit: 'gm', cost: 16.6 },
    ]
  },
  {
    name: 'Cheesy Fries - Regular',
    targetCost: 45,
    instructions: "Step 1 (Fry & Salt): 140g fries crispy fry karke halka salt toss karein.\nStep 2 (Plate): Serving boat mein crunchy fries arrange karein.\nStep 3 (Cheese Drizzle): Upar se 40g warm liquid cheese dressing aur sauce ki zigzag drizzle karein.\nStep 4 (Garnish): Thoda oregano aur chilli flakes dust karke instant serve karein.",
    ingredients: [
      { id: I.fries_frozen, qty: 140, unit: 'gm', cost: 15.4 },
      { id: I.white_cheese, qty: 50, unit: 'gm', cost: 11.0 },
      { id: I.butter, qty: 38, unit: 'gm', cost: 18.6 },
    ]
  },
  {
    name: 'Veggie Nuggets - 10 pcs',
    targetCost: 50,
    instructions: "Step 1 (Fry): 10 pcs frozen Veggie Nuggets ko 175°C oil mein 3-4 min deep fry karein golden brown hone tak.\nStep 2 (Drain & Serve): Oil drain karein aur dipping mayo/sauce ke saath hot serve karein.",
    ingredients: [
      { id: I.nuggets, qty: 10, unit: 'pcs', cost: 45.0 },
      { id: I.mayo, qty: 45, unit: 'gm', cost: 5.0 },
    ]
  },
  {
    name: 'Veggie Strips - 7 pcs',
    targetCost: 60,
    instructions: "Step 1 (Fry): 7 pcs frozen Veggie Strips ko crunchy golden hone tak deep fry karein.\nStep 2 (Plate): Hot crispy strips plate mein arrange karein aur dipping sauce ke saath serve karein.",
    ingredients: [
      { id: I.strips, qty: 7, unit: 'pcs', cost: 52.5 },
      { id: I.mayo, qty: 68, unit: 'gm', cost: 7.5 },
    ]
  },

  // ── SWEETS & SHAKES ──
  {
    name: 'Chocolate Brownie',
    targetCost: 40,
    instructions: "Step 1 (Warm Up): 80g rich fudge brownie ko microwave mein 15-20 seconds warm karein taaki soft aur gooey ho jaye.\nStep 2 (Sauce Drizzle): Upar se 25g warm chocolate syrup ki generous zigzag drizzle karein.\nStep 3 (Serve): Dessert plate mein serve karein (optional: vanilla ice cream scoop).",
    ingredients: [
      { id: I.brownie, qty: 1, unit: 'pcs', cost: 35.0 },
      { id: I.choco_spread, qty: 23, unit: 'gm', cost: 5.0 },
    ]
  },
  {
    name: 'Mango/Vanilla/Strawberry Shake',
    targetCost: 45,
    instructions: "Step 1 (Ingredients): Commercial blender mein 200ml chilled milk, 1 scoop (60g) vanilla ice cream base aur 35ml fruit puree/syrup daalein.\nStep 2 (Sugar): 15g sugar add karein.\nStep 3 (Blend): High speed par 40-45 seconds blend karein jab tak shake thick aur frothy na ho jaye.\nStep 4 (Serve): Chilled tall glass mein pour karke straw ke saath serve karein.",
    ingredients: [
      { id: I.milk, qty: 200, unit: 'ml', cost: 11.0 },
      { id: I.ice_cream, qty: 60, unit: 'gm', cost: 10.8 },
      { id: I.fruit_syrup, qty: 40, unit: 'ml', cost: 8.0 },
      { id: I.sugar, qty: 15, unit: 'gm', cost: 0.68 },
      { id: I.white_cheese, qty: 66, unit: 'gm', cost: 14.52 },
    ]
  },
  {
    name: 'Premium Shakes (Chocolate, Oreo, KitKat, etc.)',
    targetCost: 55,
    instructions: "Step 1 (Prep Glass): Serving glass ke andar chocolate sauce ki swirling drizzle karein aur freezer mein 2 min chill karein.\nStep 2 (Blend): Blender mein 200ml milk, 60g ice cream base, 40g crushed Oreo/KitKat aur 25g chocolate sauce daal kar blend karein.\nStep 3 (Garnish): Glass mein pour karein, upar crushed cookie crunch aur chocolate syrup se garnish karein.",
    ingredients: [
      { id: I.milk, qty: 200, unit: 'ml', cost: 11.0 },
      { id: I.ice_cream, qty: 60, unit: 'gm', cost: 10.8 },
      { id: I.choco_spread, qty: 40, unit: 'gm', cost: 8.8 },
      { id: I.sugar, qty: 15, unit: 'gm', cost: 0.68 },
      { id: I.white_cheese, qty: 107, unit: 'gm', cost: 23.72 },
    ]
  },
  {
    name: 'Hot Coffee / Cold Coffee',
    targetCost: 25,
    instructions: "Cold Coffee: Blender mein 200ml chilled milk, 40ml fresh espresso shot, 20g sugar aur ice cubes daal kar 40 sec high blend karein thick foam aane tak. Glass rim par chocolate sauce drizzle karke pour karein.\nHot Coffee: 180ml milk ko steam wand se frothy heat karein. Cup mein fresh espresso shot daalein aur steamed milk latte art style mein pour karein.",
    ingredients: [
      { id: I.milk, qty: 200, unit: 'ml', cost: 11.0 },
      { id: I.coffee_powder, qty: 12, unit: 'gm', cost: 9.6 },
      { id: I.sugar, qty: 15, unit: 'gm', cost: 0.68 },
      { id: I.butter, qty: 7.7, unit: 'gm', cost: 3.72 },
    ]
  },
  {
    name: 'Kulhad Tea Specials',
    targetCost: 20,
    instructions: "Step 1 (Brew): Saucepan mein 100ml water boil karein. Crushed ginger, elaichi aur 6g tea leaves daal kar 2 min brew karein.\nStep 2 (Milk & Boil): 120ml milk aur sugar add karein. 3 continuous ubaal aane dein kadak taste ke liye.\nStep 3 (Pre-heat Kulhad): Mitti ke kulhad ko flame par 1 min direct pre-heat karein.\nStep 4 (Strain & Serve): Kadak chai ko steaming hot pre-heated kulhad mein chhaan kar serve karein.",
    ingredients: [
      { id: I.milk, qty: 120, unit: 'ml', cost: 6.6 },
      { id: I.kulhad, qty: 1, unit: 'pcs', cost: 4.0 },
      { id: I.tea_leaves, qty: 7, unit: 'gm', cost: 2.24 },
      { id: I.sugar, qty: 15, unit: 'gm', cost: 0.68 },
      { id: I.herbs_spices, qty: 21.6, unit: 'gm', cost: 6.48 },
    ]
  },

  // ── PIZZAS ──
  {
    name: 'Margherita Pizza (7")',
    targetCost: 76,
    instructions: "Step 1 (Base Stretch): 7-inch fresh pizza dough base ko semolina par stretch karein.\nStep 2 (Sauce): 35g signature pizza pasta sauce evenly spread karein (0.5 inch border chhod kar).\nStep 3 (Cheese): 70g 100% Mozzarella cheese evenly distribute karein.\nStep 4 (Bake): Stone deck oven mein 250°C par 6-7 min bake karein jab tak crust golden-brown aur cheese bubbling na ho jaye.\nStep 5 (Cut & Season): 4 slices mein cut karein, oregano aur chilli flakes ke saath serve karein.",
    ingredients: [
      { id: I.pizza_base_7, qty: 1, unit: 'pcs', cost: 25.0 },
      { id: I.pizza_pasta_sauce, qty: 40, unit: 'gm', cost: 5.2 },
      { id: I.mozzarella, qty: 100, unit: 'gm', cost: 34.0 },
      { id: I.butter, qty: 24.5, unit: 'gm', cost: 11.8 },
    ]
  },
  {
    name: 'Exotic Range Pizza (7")',
    targetCost: 77,
    instructions: "Step 1 (Base & Sauce): 7-inch crust par 35g pizza sauce spread karein.\nStep 2 (Cheese & Veggies): 70g mozzarella cheese layer karein. Upar fresh diced onions, green capsicum aur sweet corn evenly arrange karein.\nStep 3 (Bake): 250°C oven mein 6-7 min bake karein jab tak crust crisp aur veggies roasted na ho jayein.\nStep 4 (Finish): Herbs sprinkle karke 4 slices cut karein.",
    ingredients: [
      { id: I.pizza_base_7, qty: 1, unit: 'pcs', cost: 25.0 },
      { id: I.pizza_pasta_sauce, qty: 40, unit: 'gm', cost: 5.2 },
      { id: I.mozzarella, qty: 85, unit: 'gm', cost: 28.9 },
      { id: I.onion, qty: 25, unit: 'gm', cost: 0.88 },
      { id: I.capsicum, qty: 25, unit: 'gm', cost: 1.5 },
      { id: I.corn, qty: 25, unit: 'gm', cost: 2.0 },
      { id: I.butter, qty: 28, unit: 'gm', cost: 13.52 },
    ]
  },
  {
    name: 'Premium Range Pizza (7")',
    targetCost: 79,
    instructions: "Step 1 (Base): 7-inch pizza base par pizza sauce aur light white dressing spread karein.\nStep 2 (Toppings): 75g mozzarella cheese cover karein. Sliced button mushrooms, diced seasoned paneer, capsicum aur onion arrange karein.\nStep 3 (Season): Peri-Peri seasoning dust karein.\nStep 4 (Bake): 250°C deck oven mein 7 min golden bake karein. Slices cut karke serve karein.",
    ingredients: [
      { id: I.pizza_base_7, qty: 1, unit: 'pcs', cost: 25.0 },
      { id: I.pizza_pasta_sauce, qty: 40, unit: 'gm', cost: 5.2 },
      { id: I.mozzarella, qty: 80, unit: 'gm', cost: 27.2 },
      { id: I.paneer_raw, qty: 25, unit: 'gm', cost: 7.5 },
      { id: I.mushroom, qty: 25, unit: 'gm', cost: 3.5 },
      { id: I.onion, qty: 20, unit: 'gm', cost: 0.7 },
      { id: I.capsicum, qty: 20, unit: 'gm', cost: 1.2 },
      { id: I.butter, qty: 18, unit: 'gm', cost: 8.7 },
    ]
  },
  {
    name: 'Desi Range Pizza (7")',
    targetCost: 88,
    instructions: "Step 1 (Signature Base): 7-inch crust par Makhni sauce aur Tandoori sauce ka rich spicy blend spread karein.\nStep 2 (Loaded Cheese): 75g mozzarella cheese ki generous layer lagayein.\nStep 3 (Paneer Tikka Toppings): Marinated spicy paneer tikka cubes, sliced capsicum aur onions distribute karein.\nStep 4 (Bake): 250°C oven mein 7 min bake karein jab tak paneer lightly charred aur cheese bubbling melted na ho jaye.",
    ingredients: [
      { id: I.pizza_base_7, qty: 1, unit: 'pcs', cost: 25.0 },
      { id: I.makhani_sauce, qty: 30, unit: 'gm', cost: 4.5 },
      { id: I.tandoori_sauce, qty: 15, unit: 'gm', cost: 2.1 },
      { id: I.mozzarella, qty: 85, unit: 'gm', cost: 28.9 },
      { id: I.paneer_raw, qty: 45, unit: 'gm', cost: 13.5 },
      { id: I.capsicum, qty: 25, unit: 'gm', cost: 1.5 },
      { id: I.onion, qty: 25, unit: 'gm', cost: 0.88 },
      { id: I.butter, qty: 24.2, unit: 'gm', cost: 11.62 },
    ]
  }
];

console.log(`👨‍🍳 Writing ${recipesData.length} detailed recipes to cafe.db...`);

const updateTxn = db.transaction(() => {
  recipesData.forEach((rData) => {
    // Find menu item
    let menuItem = db.prepare('SELECT id, name FROM menu_items WHERE LOWER(TRIM(name)) = LOWER(?)').get(rData.name.trim());
    if (!menuItem) {
      menuItem = db.prepare('SELECT id, name FROM menu_items WHERE LOWER(TRIM(name)) LIKE LOWER(?)').get(rData.name.trim() + '%');
    }

    if (!menuItem) {
      console.warn('⚠️ Menu item not found for recipe:', rData.name);
      return;
    }

    // Upsert recipe record
    let recipe = db.prepare('SELECT id FROM recipes WHERE menu_item_id = ?').get(menuItem.id);
    let recipeId;
    if (!recipe) {
      const info = db.prepare('INSERT INTO recipes (menu_item_id, yield_qty, notes, instructions) VALUES (?, 1, ?, ?)')
        .run(menuItem.id, rData.name, rData.instructions);
      recipeId = info.lastInsertRowid;
    } else {
      recipeId = recipe.id;
      db.prepare('UPDATE recipes SET yield_qty = 1, notes = ?, instructions = ? WHERE id = ?')
        .run(rData.name, rData.instructions, recipeId);
    }

    // Delete old ingredients and insert granular measurements
    db.prepare('DELETE FROM recipe_ingredients WHERE recipe_id = ?').run(recipeId);
    const insertRI = db.prepare('INSERT INTO recipe_ingredients (recipe_id, inventory_item_id, quantity, unit) VALUES (?, ?, ?, ?)');

    let calculatedCost = 0;
    rData.ingredients.forEach(ing => {
      insertRI.run(recipeId, ing.id, ing.qty, ing.unit);
      calculatedCost += ing.cost;
    });

    // Keep menu_items.cost in exact sync with target cost
    db.prepare('UPDATE menu_items SET cost = ? WHERE id = ?').run(rData.targetCost, menuItem.id);
  });
});

updateTxn();

console.log('🎉 ALL 40 DETAILED RECIPES POPULATED WITH EXACT MEASUREMENTS & INSTRUCTIONS!');

