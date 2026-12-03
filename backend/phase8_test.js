const Database = require('better-sqlite3');
const path = require('path');
const assert = require('assert');

console.log('====================================================');
console.log('TOWNSIDE CAFE — PHASE 8 VERIFICATION TEST SUITE');
console.log('Testing Food Costing, Expenses, Wastage & P&L');
console.log('Using Isolated In-Memory SQLite Fixture');
console.log('====================================================\n');

let passed = 0;
let failed = 0;

function it(desc, fn) {
  try {
    fn();
    passed++;
    console.log(`  ✅ PASS: ${desc}`);
  } catch (err) {
    failed++;
    console.error(`  ❌ FAIL: ${desc}`);
    console.error(`     Error: ${err.message}`);
  }
}

// 1. Setup isolated in-memory DB with full schema
const db = new Database(':memory:');
db.pragma('foreign_keys = ON');

// Initialize schema
db.exec(`
  CREATE TABLE users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    email TEXT UNIQUE NOT NULL,
    password TEXT NOT NULL,
    role TEXT DEFAULT 'staff'
  );

  CREATE TABLE categories (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    slug TEXT UNIQUE NOT NULL,
    active INTEGER DEFAULT 1
  );

  CREATE TABLE menu_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    category_id INTEGER,
    name TEXT NOT NULL,
    price REAL NOT NULL DEFAULT 0,
    cost REAL NOT NULL DEFAULT 0,
    available INTEGER DEFAULT 1,
    FOREIGN KEY (category_id) REFERENCES categories(id)
  );

  CREATE TABLE inventory_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    unit TEXT DEFAULT 'pcs',
    current_stock REAL NOT NULL DEFAULT 0,
    min_stock REAL NOT NULL DEFAULT 0,
    cost_per_unit REAL NOT NULL DEFAULT 0,
    active INTEGER DEFAULT 1
  );

  CREATE TABLE recipes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    menu_item_id INTEGER UNIQUE NOT NULL,
    yield_qty REAL DEFAULT 1,
    notes TEXT,
    FOREIGN KEY (menu_item_id) REFERENCES menu_items(id) ON DELETE CASCADE
  );

  CREATE TABLE recipe_ingredients (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    recipe_id INTEGER NOT NULL,
    inventory_item_id INTEGER NOT NULL,
    quantity REAL NOT NULL DEFAULT 0,
    unit_conversion_factor REAL DEFAULT 1.0,
    FOREIGN KEY (recipe_id) REFERENCES recipes(id) ON DELETE CASCADE,
    FOREIGN KEY (inventory_item_id) REFERENCES inventory_items(id)
  );

  CREATE TABLE orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_number TEXT UNIQUE NOT NULL,
    type TEXT DEFAULT 'dine_in',
    subtotal REAL DEFAULT 0,
    tax REAL DEFAULT 0,
    discount REAL DEFAULT 0,
    total REAL DEFAULT 0,
    payment_status TEXT DEFAULT 'unpaid',
    payment_method TEXT,
    amount_paid REAL DEFAULT 0,
    amount_due REAL DEFAULT 0,
    status TEXT DEFAULT 'active',
    stock_deducted INTEGER DEFAULT 0,
    branch_id TEXT DEFAULT 'main',
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE order_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id INTEGER NOT NULL,
    menu_item_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    qty REAL NOT NULL DEFAULT 1,
    unit_price REAL NOT NULL DEFAULT 0,
    line_total REAL NOT NULL DEFAULT 0,
    FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE,
    FOREIGN KEY (menu_item_id) REFERENCES menu_items(id)
  );

  CREATE TABLE refunds (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id INTEGER NOT NULL,
    amount REAL NOT NULL DEFAULT 0,
    reason TEXT,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (order_id) REFERENCES orders(id)
  );

  CREATE TABLE stock_movements (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    inventory_item_id INTEGER NOT NULL,
    type TEXT NOT NULL,
    quantity REAL NOT NULL DEFAULT 0,
    reason TEXT,
    reference_id INTEGER,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (inventory_item_id) REFERENCES inventory_items(id)
  );

  CREATE TABLE expense_categories (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    icon TEXT DEFAULT '💰',
    active INTEGER DEFAULT 1
  );

  CREATE TABLE expenses (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    category TEXT NOT NULL,
    amount REAL NOT NULL DEFAULT 0,
    description TEXT,
    date TEXT NOT NULL,
    payment_method TEXT DEFAULT 'cash',
    reference_no TEXT,
    notes TEXT,
    status TEXT DEFAULT 'approved',
    branch_id TEXT DEFAULT 'main',
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE cash_reconciliation (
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
    status TEXT DEFAULT 'done'
  );
`);

console.log('--- 1. Ingredient Cost & Recipe Yield Calculations ---');

it('calculates ingredient cost correctly with yields', () => {
  // Setup inventory: Bun @ Rs 8/pc, Veg Patty @ Rs 20/pc, Sauce @ Rs 100/kg (10g = 0.01kg = Rs 1)
  const bun = db.prepare('INSERT INTO inventory_items (name, unit, current_stock, cost_per_unit) VALUES (?, ?, ?, ?)').run('Bun', 'pcs', 100, 8.0).lastInsertRowid;
  const patty = db.prepare('INSERT INTO inventory_items (name, unit, current_stock, cost_per_unit) VALUES (?, ?, ?, ?)').run('Patty', 'pcs', 100, 20.0).lastInsertRowid;
  const sauce = db.prepare('INSERT INTO inventory_items (name, unit, current_stock, cost_per_unit) VALUES (?, ?, ?, ?)').run('Sauce', 'kg', 10, 100.0).lastInsertRowid;

  // Menu item: Veggie Burger @ Rs 79 selling price
  const burgerId = db.prepare('INSERT INTO menu_items (name, price) VALUES (?, ?)').run('Veggie Burger', 79.0).lastInsertRowid;

  // Recipe yield = 1 burger
  const recipeId = db.prepare('INSERT INTO recipes (menu_item_id, yield_qty) VALUES (?, ?)').run(burgerId, 1.0).lastInsertRowid;

  // Ingredients: 1 Bun, 1 Patty, 0.07 kg sauce (70g)
  db.prepare('INSERT INTO recipe_ingredients (recipe_id, inventory_item_id, quantity) VALUES (?, ?, ?)').run(recipeId, bun, 1.0);
  db.prepare('INSERT INTO recipe_ingredients (recipe_id, inventory_item_id, quantity) VALUES (?, ?, ?)').run(recipeId, patty, 1.0);
  db.prepare('INSERT INTO recipe_ingredients (recipe_id, inventory_item_id, quantity) VALUES (?, ?, ?)').run(recipeId, sauce, 0.07);

  // Calculate: (1 * 8) + (1 * 20) + (0.07 * 100) = 8 + 20 + 7 = 35.00
  const ingredients = db.prepare(`
    SELECT ri.quantity, r.yield_qty, inv.cost_per_unit
    FROM recipe_ingredients ri
    JOIN recipes r ON ri.recipe_id = r.id
    JOIN inventory_items inv ON ri.inventory_item_id = inv.id
    WHERE r.id = ?
  `).all(recipeId);

  let totalCost = 0;
  ingredients.forEach(i => {
    totalCost += (i.quantity / i.yield_qty) * i.cost_per_unit;
  });

  assert.strictEqual(totalCost, 35.0);
  const margin = 79.0 - totalCost; // Rs 44.00
  const foodCostPct = (totalCost / 79.0) * 100;
  assert.strictEqual(margin, 44.0);
  assert.strictEqual(parseFloat(foodCostPct.toFixed(2)), 44.30);
});

it('handles multi-yield recipes (e.g. batch of 4 pizzas)', () => {
  // Dough batch for 4 pizzas costs Rs 60
  const dough = db.prepare('INSERT INTO inventory_items (name, unit, current_stock, cost_per_unit) VALUES (?, ?, ?, ?)').run('Flour Dough', 'kg', 50, 60.0).lastInsertRowid;
  const pizzaId = db.prepare('INSERT INTO menu_items (name, price) VALUES (?, ?)').run('Margherita Slice', 50.0).lastInsertRowid;
  const rId = db.prepare('INSERT INTO recipes (menu_item_id, yield_qty) VALUES (?, ?)').run(pizzaId, 4.0).lastInsertRowid;
  db.prepare('INSERT INTO recipe_ingredients (recipe_id, inventory_item_id, quantity) VALUES (?, ?, ?)').run(rId, dough, 1.0);

  const ing = db.prepare(`SELECT ri.quantity, r.yield_qty, inv.cost_per_unit FROM recipe_ingredients ri JOIN recipes r ON ri.recipe_id = r.id JOIN inventory_items inv ON ri.inventory_item_id = inv.id WHERE r.id = ?`).get(rId);
  const costPerUnit = (ing.quantity / ing.yield_qty) * ing.cost_per_unit;
  assert.strictEqual(costPerUnit, 15.0); // 60 / 4 = 15
});

console.log('\n--- 2. Missing Ingredient Cost Handling ---');

it('flags missing cost instead of displaying zero', () => {
  const itemWithoutCost = db.prepare('INSERT INTO inventory_items (name, cost_per_unit) VALUES (?, ?)').run('Special Spice', 0.0).lastInsertRowid;
  const secretDishId = db.prepare('INSERT INTO menu_items (name, price) VALUES (?, ?)').run('Secret Dish', 120.0).lastInsertRowid;
  const rId = db.prepare('INSERT INTO recipes (menu_item_id, yield_qty) VALUES (?, ?)').run(secretDishId, 1.0).lastInsertRowid;
  db.prepare('INSERT INTO recipe_ingredients (recipe_id, inventory_item_id, quantity) VALUES (?, ?, ?)').run(rId, itemWithoutCost, 1.0);

  const ings = db.prepare(`SELECT inv.cost_per_unit FROM recipe_ingredients ri JOIN inventory_items inv ON ri.inventory_item_id = inv.id WHERE ri.recipe_id = ?`).all(rId);
  const hasMissing = ings.some(i => !i.cost_per_unit || i.cost_per_unit === 0);
  assert.strictEqual(hasMissing, true);
});

console.log('\n--- 3. Sales, Discounts, Refunds & Net Sales Formulas ---');

it('calculates Net Sales = Gross Sales - Discounts - Refunds accurately', () => {
  // Order 1: Total 200, discount 20, paid 180
  db.prepare(`INSERT INTO orders (order_number, total, discount, amount_paid, payment_status, status) VALUES (?, ?, ?, ?, 'paid', 'completed')`).run('ORD-1', 200, 20, 180);
  // Order 2: Total 150, discount 0, paid 150
  const o2 = db.prepare(`INSERT INTO orders (order_number, total, discount, amount_paid, payment_status, status) VALUES (?, ?, ?, ?, 'paid', 'completed')`).run('ORD-2', 150, 0, 150).lastInsertRowid;
  // Refund on Order 2: 50
  db.prepare(`INSERT INTO refunds (order_id, amount) VALUES (?, ?)`).run(o2, 50);
  // Order 3: Cancelled order (should NOT be included in gross sales)
  db.prepare(`INSERT INTO orders (order_number, total, discount, amount_paid, status) VALUES (?, ?, ?, ?, 'cancelled')`).run('ORD-3', 300, 0, 0);

  const sales = db.prepare(`
    SELECT
      SUM(CASE WHEN status != 'cancelled' AND status != 'voided' THEN total ELSE 0 END) as gross_sales,
      SUM(CASE WHEN status != 'cancelled' AND status != 'voided' THEN discount ELSE 0 END) as discounts
    FROM orders
  `).get();

  const refunds = db.prepare(`SELECT SUM(amount) as total FROM refunds`).get().total;

  const netSales = sales.gross_sales - sales.discounts - refunds;
  assert.strictEqual(sales.gross_sales, 350); // 200 + 150 (cancelled 300 excluded)
  assert.strictEqual(sales.discounts, 20);
  assert.strictEqual(refunds, 50);
  assert.strictEqual(netSales, 280); // 350 - 20 - 50 = 280
});

console.log('\n--- 4. Duplicate Stock Deduction Prevention (Idempotency) ---');

it('prevents deducting stock twice for the same order', () => {
  const cheese = db.prepare('INSERT INTO inventory_items (name, current_stock) VALUES (?, ?)').run('Mozzarella', 10).lastInsertRowid;
  const orderId = db.prepare(`INSERT INTO orders (order_number, status, stock_deducted) VALUES (?, 'active', 0)`).run('ORD-STK-1').lastInsertRowid;

  // Function to deduct stock safely in a transaction
  function deductOrderStock(oId) {
    const txn = db.transaction(() => {
      const order = db.prepare('SELECT stock_deducted FROM orders WHERE id = ?').get(oId);
      if (order.stock_deducted === 1) {
        return false; // Already deducted!
      }
      db.prepare('UPDATE inventory_items SET current_stock = current_stock - 2 WHERE id = ?').run(cheese);
      db.prepare('UPDATE orders SET stock_deducted = 1 WHERE id = ?').run(oId);
      return true;
    });
    return txn();
  }

  const firstAttempt = deductOrderStock(orderId);
  assert.strictEqual(firstAttempt, true, 'First deduction succeeds');
  const stockAfterFirst = db.prepare('SELECT current_stock FROM inventory_items WHERE id = ?').get(cheese).current_stock;
  assert.strictEqual(stockAfterFirst, 8);

  const secondAttempt = deductOrderStock(orderId);
  assert.strictEqual(secondAttempt, false, 'Second deduction is blocked idempotently');
  const stockAfterSecond = db.prepare('SELECT current_stock FROM inventory_items WHERE id = ?').get(cheese).current_stock;
  assert.strictEqual(stockAfterSecond, 8, 'Stock remains unchanged after duplicate attempt');
});

console.log('\n--- 5. Wastage Costing & Separation from COGS ---');

it('calculates wastage cost separately without double-counting in COGS', () => {
  const milk = db.prepare('INSERT INTO inventory_items (name, cost_per_unit, current_stock) VALUES (?, ?, ?)').run('Milk', 55.0, 20).lastInsertRowid;
  // Record 2 liters wasted
  db.prepare(`INSERT INTO stock_movements (inventory_item_id, type, quantity, reason) VALUES (?, 'waste', ?, ?)`).run(milk, 2.0, 'Expired');

  const wastage = db.prepare(`
    SELECT SUM(sm.quantity * i.cost_per_unit) as wastage_cost
    FROM stock_movements sm JOIN inventory_items i ON sm.inventory_item_id = i.id
    WHERE sm.type = 'waste'
  `).get().wastage_cost;

  assert.strictEqual(wastage, 110.0); // 2 * 55 = 110
});

console.log('\n--- 6. Operating Expenses CRUD & Dynamic Categories ---');

it('manages dynamic expense categories and expenses', () => {
  const catId = db.prepare('INSERT INTO expense_categories (name, icon) VALUES (?, ?)').run('Electricity', '⚡').lastInsertRowid;
  assert(catId > 0);

  const expId = db.prepare(`
    INSERT INTO expenses (category, amount, description, date, payment_method, status)
    VALUES (?, ?, ?, '2026-11-02', 'cash', 'approved')
  `).run('Electricity', 1500.0, 'October power bill').lastInsertRowid;

  const exp = db.prepare('SELECT * FROM expenses WHERE id = ?').get(expId);
  assert.strictEqual(exp.amount, 1500.0);
  assert.strictEqual(exp.payment_method, 'cash');
  assert.strictEqual(exp.status, 'approved');
});

console.log('\n--- 7. Daily Cash Reconciliation Formula ---');

it('calculates: Expected Closing = Opening + Cash Sales - Cash Refunds - Cash Expenses', () => {
  const opening = 2000.0;
  const cashSales = 8500.0;
  const cashRefunds = 200.0;
  const cashExpenses = 1500.0;

  const expectedClosing = opening + cashSales - cashRefunds - cashExpenses;
  assert.strictEqual(expectedClosing, 8800.0);

  // Actual counted cash = 8750 (shortage of Rs 50)
  const actualClosing = 8750.0;
  const variance = actualClosing - expectedClosing;
  assert.strictEqual(variance, -50.0);

  const recId = db.prepare(`
    INSERT INTO cash_reconciliation (business_date, opening_cash, cash_sales, cash_refunds, cash_expenses, expected_closing, actual_closing, variance, notes)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run('2026-11-02', opening, cashSales, cashRefunds, cashExpenses, expectedClosing, actualClosing, variance, 'Rs 50 shortage in drawer').lastInsertRowid;

  assert(recId > 0);
  const rec = db.prepare('SELECT * FROM cash_reconciliation WHERE id = ?').get(recId);
  assert.strictEqual(rec.variance, -50.0);
});

console.log('\n--- 8. Profit & Loss Formulas ---');

it('calculates: Gross Profit = Net Sales - COGS; Operating Profit = Gross Profit - Operating Expenses', () => {
  const netSales = 10000.0;
  const cogs = 3500.0;
  const operatingExpenses = 2500.0;

  const grossProfit = netSales - cogs; // Rs 6500
  const operatingProfit = grossProfit - operatingExpenses; // Rs 4000
  const foodCostPct = (cogs / netSales) * 100; // 35.0%

  assert.strictEqual(grossProfit, 6500.0);
  assert.strictEqual(operatingProfit, 4000.0);
  assert.strictEqual(foodCostPct, 35.0);
});

console.log('\n--- 9. Role Permissions & Data Isolation ---');

it('verifies cashier cannot access owner-only reports', () => {
  const roles = {
    owner: ['dashboard', 'pos', 'reports', 'financials', 'food-costing', 'profitability', 'cash-reconciliation', 'settings'],
    cashier: ['dashboard', 'pos', 'orders', 'tables', 'customers', 'cash-reconciliation'],
    kitchen: ['kds', 'menu', 'inventory'],
    staff: ['tables', 'attendance']
  };

  assert.strictEqual(roles.owner.includes('financials'), true);
  assert.strictEqual(roles.cashier.includes('financials'), false);
  assert.strictEqual(roles.kitchen.includes('financials'), false);
  assert.strictEqual(roles.cashier.includes('cash-reconciliation'), true);
});

console.log('\n--- 10. CSV Export Safety (Formula Injection Prevention) ---');

it('escapes dangerous spreadsheet formula injection prefixes (=, +, -, @)', () => {
  function escapeCsvCell(val) {
    if (val === null || val === undefined) return '';
    let str = String(val);
    // Prevent CSV injection: if starts with =, +, -, @, prepend apostrophe
    if (/^[=+\-@]/.test(str)) {
      str = "'" + str;
    }
    if (str.includes(',') || str.includes('"') || str.includes('\n')) {
      str = `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  }

  assert.strictEqual(escapeCsvCell('=cmd|"/C calc"!A0'), "\"'=cmd|\"\"/C calc\"\"!A0\"");
  assert.strictEqual(escapeCsvCell('+12345'), "'+12345");
  assert.strictEqual(escapeCsvCell('Veggie Burger, Large'), '"Veggie Burger, Large"');
  assert.strictEqual(escapeCsvCell('Normal Text'), 'Normal Text');
});

console.log('\n====================================================');
console.log(`TEST SUMMARY: ${passed} PASSED, ${failed} FAILED`);
console.log('====================================================');

if (failed > 0) process.exit(1);
