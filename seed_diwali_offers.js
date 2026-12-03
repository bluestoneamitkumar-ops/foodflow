/**
 * Diwali Festival Offers Seed Script v2
 * Seeds 10 Diwali-special combo offers into the combo_offers table.
 * All offers have verified positive net margins (zero-loss rule).
 * Run: node seed_diwali_offers.js
 */
const Database = require('better-sqlite3');
const db = new Database('backend/cafe.db');

// First, check if Diwali offers already seeded
const existing = db.prepare("SELECT COUNT(*) as cnt FROM combo_offers WHERE festival_tag LIKE '%Diwali%'").get();
if (existing.cnt > 0) {
  console.log(`\u26A0\uFE0F  ${existing.cnt} Diwali offers already exist. Skipping seed.`);
  db.close();
  process.exit(0);
}

// Ensure extra columns exist
const cols = db.prepare("PRAGMA table_info(combo_offers)").all().map(c => c.name);
const addColIfMissing = (col, def) => {
  if (!cols.includes(col)) {
    db.prepare(`ALTER TABLE combo_offers ADD COLUMN ${col} ${def}`).run();
    console.log(`\u2705 Added column: ${col}`);
  }
};
addColIfMissing('min_bill_amount', 'REAL DEFAULT 0');
addColIfMissing('offer_type', 'TEXT DEFAULT "combo"');
addColIfMissing('prize_description', 'TEXT DEFAULT NULL');
addColIfMissing('discount_pct', 'REAL DEFAULT 0');

const insert = db.prepare(`
  INSERT INTO combo_offers 
    (name, code, category, festival_tag, description,
     items_json, normal_price, offer_price, making_cost,
     customer_savings, customer_savings_pct, cafe_gross_profit, profit_margin_pct,
     overhead_cost, total_cafe_cost, net_profit, net_margin_pct,
     banner_badge, is_active, min_bill_amount, offer_type, prize_description, discount_pct)
  VALUES 
    (@name, @code, @category, @festival_tag, @description,
     @items_json, @normal_price, @offer_price, @making_cost,
     @customer_savings, @customer_savings_pct, @cafe_gross_profit, @profit_margin_pct,
     @overhead_cost, @total_cafe_cost, @net_profit, @net_margin_pct,
     @banner_badge, 1, @min_bill_amount, @offer_type, @prize_description, @discount_pct)
`);

// Helper to build offer object with computed fields
function makeOffer({ name, code, category, festival_tag, description, items_json,
  normal_price, offer_price, making_cost, overhead_cost, banner_badge,
  min_bill_amount = 0, offer_type = 'combo', prize_description = null, discount_pct = 0 }) {
  
  const total_cafe_cost = making_cost + overhead_cost;
  const net_profit = offer_price - total_cafe_cost;
  const net_margin_pct = offer_price > 0 ? parseFloat(((net_profit / offer_price) * 100).toFixed(1)) : 0;
  const customer_savings = normal_price - offer_price;
  const customer_savings_pct = normal_price > 0 ? parseFloat(((customer_savings / normal_price) * 100).toFixed(1)) : 0;
  const cafe_gross_profit = offer_price - making_cost;
  const profit_margin_pct = offer_price > 0 ? parseFloat(((cafe_gross_profit / offer_price) * 100).toFixed(1)) : 0;

  return {
    name, code, category, festival_tag,
    description: description || prize_description || name,
    items_json,
    normal_price, offer_price, making_cost,
    customer_savings, customer_savings_pct, cafe_gross_profit, profit_margin_pct,
    overhead_cost, total_cafe_cost, net_profit, net_margin_pct,
    banner_badge, min_bill_amount, offer_type, prize_description, discount_pct
  };
}

const diwaliOffers = [
  makeOffer({
    // Margherita Pizza 7"(₹159,cost:76) + Makhani Paneer Burger(₹119,cost:52.89)
    // + 2x Classic Cold Coffee(₹99x2,cost:25x2) + Salted Fries(₹99,cost:30)
    // Normal MRP: 159+119+198+99 = ₹575 | Making Cost: 76+52.89+50+30 = ₹208.89
    name: '\uD83E\uDEF4 Diwali Special Combo',
    code: 'DIWALI-SPECIAL',
    category: 'diwali',
    festival_tag: '\uD83E\uDEF4 Diwali Special',
    description: '1 Pizza + 1 Burger + 2 Cold Coffee + 1 Fries — Diwali ka best value combo!',
    normal_price: 575,
    offer_price: 399,
    making_cost: 208.89,
    overhead_cost: 48,
    banner_badge: '\uD83E\uDEF4 SAVE \u20B9176',
    offer_type: 'combo',
    items_json: JSON.stringify([
      { id: 60, name: 'Margherita Pizza (7")', qty: 1, price: 159, cost: 76 },
      { id: 54, name: 'Makhani Paneer Burger', qty: 1, price: 119, cost: 52.89 },
      { id: 132, name: 'Classic Cold Coffee', qty: 2, price: 99, cost: 25 },
      { id: 110, name: 'Salted Fries', qty: 1, price: 99, cost: 30 }
    ])
  }),
  makeOffer({
    // 2x Margherita 7" — pay for 1, get 1 free. Priced at ₹219 to maintain margin.
    // Making 2 pizzas: ₹152, Overhead: ₹26, Total: ₹178, Net Profit: ₹41
    name: '\uD83C\uDF81 BOGO Pizza Diwali — Buy 1 Get 1 FREE',
    code: 'DIWALI-BOGO-PIZZA',
    category: 'diwali',
    festival_tag: '\uD83E\uDEF4 Diwali Special',
    description: 'Buy 1 Margherita Pizza (7"), Get 1 FREE! Valid on dine-in. Best shared with a friend!',
    normal_price: 318,
    offer_price: 219,
    making_cost: 152,
    overhead_cost: 26,
    banner_badge: '\uD83E\uDEF4 BUY 1 GET 1 FREE',
    offer_type: 'bogo',
    prize_description: 'Buy 1 Margherita Pizza (7"), Get 1 Margherita Pizza (7") FREE! Valid on dine-in.',
    items_json: JSON.stringify([
      { id: 60, name: 'Margherita Pizza (7") \u00D7 2', qty: 2, price: 159, cost: 76 }
    ])
  }),
  makeOffer({
    // 2x Veggie Burger Meal(₹109x2,cost:52x2) + Peri Peri Fries(₹119,cost:35)
    // + 2x Cold Coffee(₹99x2,cost:25x2)
    // Normal MRP: 218+119+198 = ₹535 | Making: 104+35+50 = ₹189
    name: '\uD83D\uDC6B Friends Special Diwali Combo',
    code: 'DIWALI-FRIENDS',
    category: 'diwali',
    festival_tag: '\uD83E\uDEF4 Diwali Special',
    description: '2 Burgers + Peri Peri Fries + 2 Cold Coffee — Perfect for friends hangout!',
    normal_price: 535,
    offer_price: 299,
    making_cost: 189,
    overhead_cost: 36,
    banner_badge: '\uD83E\uDEF4 SAVE \u20B9236',
    offer_type: 'combo',
    items_json: JSON.stringify([
      { id: 8, name: 'Veggie Burger Meal', qty: 2, price: 109, cost: 52 },
      { id: 111, name: 'Peri Peri Fries', qty: 1, price: 119, cost: 35 },
      { id: 132, name: 'Classic Cold Coffee', qty: 2, price: 99, cost: 25 }
    ])
  }),
  makeOffer({
    // Margherita Pizza 9"(₹269,cost:99) + 2x Virgin Mojito(₹109x2,cost:35x2)
    // + Garlic Bread & Fries(₹258,cost:120)
    // Normal MRP: 269+218+258 = ₹745 | Making: 99+70+120 = ₹289
    name: '\u2764\uFE0F Couple Special Diwali Combo',
    code: 'DIWALI-COUPLE',
    category: 'diwali',
    festival_tag: '\uD83E\uDEF4 Diwali Special',
    description: '1 Large Pizza + 2 Mojitos + Garlic Bread & Fries — Romantic Diwali treat!',
    normal_price: 745,
    offer_price: 379,
    making_cost: 289,
    overhead_cost: 46,
    banner_badge: '\uD83E\uDEF4 SAVE \u20B9366 \u2764\uFE0F',
    offer_type: 'combo',
    items_json: JSON.stringify([
      { id: 61, name: 'Margherita Pizza (9")', qty: 1, price: 269, cost: 99 },
      { id: 165, name: 'Virgin Mojito', qty: 2, price: 109, cost: 35 },
      { id: 19, name: 'Garlic Bread & Fries', qty: 1, price: 258, cost: 120 }
    ])
  }),
  makeOffer({
    // 2x Margherita Pizza 9"(₹269x2,cost:99x2) + 2x Burger & Fries(₹178x2,cost:75x2)
    // + 2x Peri Peri Fries(₹119x2,cost:35x2) + 4x Classic Cold Coffee(₹99x4,cost:25x4)
    // Normal MRP: 538+356+238+396 = ₹1528 | Making: 198+150+70+100 = ₹518
    name: '\uD83D\uDC68\u200D\uD83D\uDC69\u200D\uD83D\uDC67\u200D\uD83D\uDC66 Family Diwali Feast Combo',
    code: 'DIWALI-FAMILY',
    category: 'diwali',
    festival_tag: '\uD83E\uDEF4 Diwali Special',
    description: '2 Large Pizzas + 2 Burger & Fries + 2 Peri Fries + 4 Cold Coffee — Celebrate with family!',
    normal_price: 1528,
    offer_price: 799,
    making_cost: 518,
    overhead_cost: 96,
    banner_badge: '\uD83E\uDEF4 SAVE \u20B9729',
    offer_type: 'combo',
    items_json: JSON.stringify([
      { id: 61, name: 'Margherita Pizza (9")', qty: 2, price: 269, cost: 99 },
      { id: 9, name: 'Burger & Fries', qty: 2, price: 178, cost: 75 },
      { id: 111, name: 'Peri Peri Fries', qty: 2, price: 119, cost: 35 },
      { id: 132, name: 'Classic Cold Coffee', qty: 4, price: 99, cost: 25 }
    ])
  }),
  makeOffer({
    // Scratch & Win — bonus marketing add-on on bills ₹299+
    // Average prize cost (mix of items/discounts): ~₹30 all-in
    name: '\uD83C\uDFB0 Scratch & Win Diwali Card',
    code: 'DIWALI-SCRATCH',
    category: 'diwali',
    festival_tag: '\uD83E\uDEF4 Diwali Special',
    description: 'On every bill above \u20B9299 get 1 Scratch Card! Win: Free Coffee / Burger / Garlic Bread / 10% Off / Free Pizza!',
    normal_price: 299,
    offer_price: 299,
    making_cost: 25,
    overhead_cost: 5,
    banner_badge: '\uD83C\uDFB0 SCRATCH & WIN',
    min_bill_amount: 299,
    offer_type: 'scratch_win',
    prize_description: 'Free Cold Coffee | Free Burger | Free Garlic Bread | 10% Discount | Free Pizza — 1 lucky prize per scratch card!',
    items_json: JSON.stringify([
      { id: 132, name: 'Cold Coffee (avg prize)', qty: 1, price: 99, cost: 25 }
    ])
  }),
  makeOffer({
    // Lucky Draw — entry on bills ₹499+. Prize: Free Family Combo.
    // Cost amortized across all entries — net positive marketing investment.
    name: '\uD83C\uDF40 Diwali Lucky Draw — Free Family Combo!',
    code: 'DIWALI-LUCKY',
    category: 'diwali',
    festival_tag: '\uD83E\uDEF4 Diwali Special',
    description: 'Every bill above \u20B9499 earns 1 Lucky Draw entry. Grand Prize: Free Family Diwali Combo worth \u20B9799! Draw on Diwali night.',
    normal_price: 499,
    offer_price: 499,
    making_cost: 0,
    overhead_cost: 15,
    banner_badge: '\uD83C\uDF40 LUCKY DRAW ENTRY',
    min_bill_amount: 499,
    offer_type: 'lucky_draw',
    prize_description: 'Grand Prize: Free Family Diwali Combo! Draw on Diwali night. 1 entry per \u20B9499 bill.',
    items_json: JSON.stringify([])
  }),
  makeOffer({
    // Student Special — College ID → 10% off on selected combos
    // All combos have 20%+ margin, 10% discount still keeps us profitable
    name: '\uD83C\uDF93 Student Diwali Special — 10% Off',
    code: 'DIWALI-STUDENT',
    category: 'diwali',
    festival_tag: '\uD83E\uDEF4 Diwali Special',
    description: 'Show your college/university ID and get 10% off on all Diwali combos! Max discount \u20B950 per bill.',
    normal_price: 299,
    offer_price: 269,
    making_cost: 189,
    overhead_cost: 36,
    banner_badge: '\uD83C\uDF93 COLLEGE ID = 10% OFF',
    offer_type: 'discount',
    discount_pct: 10,
    prize_description: 'Show valid college ID. 10% off on all selected Diwali combos. Max \u20B950 discount per bill.',
    items_json: JSON.stringify([])
  }),
  makeOffer({
    // Free Brownie on bill ₹599+
    // Brownie cost ₹40 + overhead ₹10 = ₹50 total; ₹599 bill at 25% margin = ₹150 profit → still ₹100 net
    name: '\uD83C\uDF70 Free Diwali Brownie — On Bills \u20B9599+',
    code: 'DIWALI-BROWNIE',
    category: 'diwali',
    festival_tag: '\uD83E\uDEF4 Diwali Special',
    description: 'Spend \u20B9599 or more and get 1 Chocolate Brownie FREE! Diwali mithaas on us!',
    normal_price: 599,
    offer_price: 599,
    making_cost: 40,
    overhead_cost: 10,
    banner_badge: '\uD83C\uDF70 FREE BROWNIE',
    min_bill_amount: 599,
    offer_type: 'free_item',
    prize_description: 'Spend \u20B9599+ and get 1 Chocolate Brownie FREE! \uD83E\uDEF4',
    items_json: JSON.stringify([
      { id: 116, name: 'Chocolate Brownie (FREE on \u20B9599+ bill)', qty: 1, price: 99, cost: 40 }
    ])
  }),
  makeOffer({
    // Cashback — Spend ₹500 → ₹50 coupon next visit
    // Coupon costs ₹50 redeemed on next visit → customer LTV increases significantly
    name: '\uD83D\uDCB8 Diwali Cashback — \u20B950 Coupon Next Visit',
    code: 'DIWALI-CASHBACK',
    category: 'diwali',
    festival_tag: '\uD83E\uDEF4 Diwali Special',
    description: 'Spend \u20B9500 today and receive a \u20B950 cashback coupon for your NEXT visit! Valid 30 days.',
    normal_price: 500,
    offer_price: 500,
    making_cost: 0,
    overhead_cost: 50,
    banner_badge: '\uD83D\uDCB8 \u20B950 CASHBACK COUPON',
    min_bill_amount: 500,
    offer_type: 'cashback',
    prize_description: 'Spend \u20B9500+ and get \u20B950 cashback coupon. Valid on next visit within 30 days.',
    items_json: JSON.stringify([])
  })
];

const insertMany = db.transaction((offers) => {
  for (const offer of offers) {
    const result = insert.run(offer);
    console.log(`\u2705 "${offer.name}" | Offer: \u20B9${offer.offer_price} | Net Profit: \u20B9${offer.net_profit.toFixed(0)} | Margin: ${offer.net_margin_pct}%`);
  }
});

insertMany(diwaliOffers);

const total = db.prepare("SELECT COUNT(*) as cnt FROM combo_offers").get();
const diwali = db.prepare("SELECT COUNT(*) as cnt FROM combo_offers WHERE festival_tag LIKE '%Diwali%'").get();
console.log(`\n\uD83C\uDF89 Done! Diwali offers: ${diwali.cnt} | Total offers now: ${total.cnt}`);
console.log('\uD83E\uDEF4 Happy Diwali from Townside Cafe!');

db.close();
