const db = require('better-sqlite3')('backend/cafe.db');

console.log('--- STARTING PHASE 8 ADVANCED UPGRADE MIGRATION ---');

// 1. Add passcode to staff table if not exists
try {
  db.prepare('ALTER TABLE staff ADD COLUMN passcode TEXT DEFAULT NULL').run();
  console.log('✓ Added passcode column to staff table');
} catch (e) {
  if (e.message.includes('duplicate column')) {
    console.log('ℹ passcode column already exists in staff table');
  } else {
    console.error('Staff table alter error:', e.message);
  }
}

// 2. Enhance combo_offers table with overheads & net profit columns
const comboCols = db.prepare('PRAGMA table_info(combo_offers)').all().map(c => c.name);
if (!comboCols.includes('overhead_cost')) {
  try { db.prepare('ALTER TABLE combo_offers ADD COLUMN overhead_cost REAL DEFAULT 0').run(); console.log('✓ Added overhead_cost to combo_offers'); } catch(e){}
}
if (!comboCols.includes('total_cafe_cost')) {
  try { db.prepare('ALTER TABLE combo_offers ADD COLUMN total_cafe_cost REAL DEFAULT 0').run(); console.log('✓ Added total_cafe_cost to combo_offers'); } catch(e){}
}
if (!comboCols.includes('net_profit')) {
  try { db.prepare('ALTER TABLE combo_offers ADD COLUMN net_profit REAL DEFAULT 0').run(); console.log('✓ Added net_profit to combo_offers'); } catch(e){}
}
if (!comboCols.includes('net_margin_pct')) {
  try { db.prepare('ALTER TABLE combo_offers ADD COLUMN net_margin_pct REAL DEFAULT 0').run(); console.log('✓ Added net_margin_pct to combo_offers'); } catch(e){}
}

// 3. Create social marketing tables
db.exec(`
  CREATE TABLE IF NOT EXISTS social_reward_rules (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    platform TEXT NOT NULL, -- instagram, facebook, google_review, feedback_form, loyalty_milestone
    action_type TEXT NOT NULL, -- follow_page, story_tag, reel_share, google_5star, feedback_form, visit_milestone
    reward_type TEXT NOT NULL, -- free_item, discount_amount, discount_pct, loyalty_points
    reward_item_id INTEGER,
    reward_item_name TEXT,
    discount_value REAL DEFAULT 0,
    min_order_amount REAL DEFAULT 0,
    validity_days INTEGER DEFAULT 14,
    description TEXT,
    badge_label TEXT DEFAULT '🎁 FREE REWARD',
    is_active INTEGER DEFAULT 1,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS social_reward_claims (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    rule_id INTEGER,
    customer_id INTEGER,
    customer_name TEXT,
    customer_phone TEXT NOT NULL,
    platform TEXT NOT NULL,
    social_handle TEXT,
    proof_note TEXT,
    reward_awarded TEXT NOT NULL,
    coupon_code TEXT UNIQUE,
    status TEXT DEFAULT 'verified', -- verified, redeemed, expired
    redeemed_order_id INTEGER,
    verified_by TEXT DEFAULT 'Owner (Admin)',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    redeemed_at DATETIME,
    FOREIGN KEY(rule_id) REFERENCES social_reward_rules(id)
  );

  CREATE TABLE IF NOT EXISTS customer_feedback (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    customer_id INTEGER,
    customer_name TEXT,
    customer_phone TEXT,
    rating_food INTEGER DEFAULT 5,
    rating_service INTEGER DEFAULT 5,
    rating_ambience INTEGER DEFAULT 5,
    comments TEXT,
    google_review_submitted INTEGER DEFAULT 0,
    reward_given TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
`);
console.log('✓ Created social marketing & customer loyalty tables');

// 4. Seed / Update 10 High-Profit Win-Win Festival Combos with complete Transparent Costing
const offers = [
  {
    id: 1,
    name: 'BOGO Burger Dhamaka (1+1 Free Feast)',
    code: 'BOGO-BURGER-FEAST',
    category: 'bogo',
    festival_tag: '🎉 1+1 BOGO Special',
    description: 'Buy 1 Makhani Paneer Burger and get Regular Salted Fries + Hot/Cold Coffee FREE! High perceived value meal for single/duo diners.',
    items_json: JSON.stringify([
      { menu_item_id: 54, name: 'Makhani Paneer Burger', qty: 1, standard_price: 119, making_cost: 52.89 },
      { menu_item_id: 110, name: 'Salted Fries', qty: 1, standard_price: 99, making_cost: 30.00 },
      { menu_item_id: 132, name: 'Classic Cold Coffee', qty: 1, standard_price: 99, making_cost: 25.00 }
    ]),
    normal_price: 317,
    offer_price: 189,
    making_cost: 107.89,
    overhead_cost: 22.00,
    total_cafe_cost: 129.89,
    customer_savings: 128,
    customer_savings_pct: 40.4,
    cafe_gross_profit: 81.11,
    profit_margin_pct: 42.9,
    net_profit: 59.11,
    net_margin_pct: 31.3,
    banner_badge: '🔥 BOGO 1+1 FREE',
    is_active: 1
  },
  {
    id: 2,
    name: '3-in-1 Triple Pizza Flavour Fest (All-Flavour Sampler)',
    code: 'PIZZA-TRIO-3IN1',
    category: 'pizza_combo',
    festival_tag: '🍕 Triple Pizza Trio',
    description: '3 Fresh Hand-Tossed 7-inch Personal Pizzas: Classic Margherita + Farmhouse Fresh Veggie + Paneer Tikka. Perfect for pizza lovers sharing distinct tastes.',
    items_json: JSON.stringify([
      { menu_item_id: 60, name: 'Margherita Pizza (7")', qty: 1, standard_price: 159, making_cost: 76.00 },
      { menu_item_id: 1, name: 'Pizza & Pepsi', qty: 1, standard_price: 189, making_cost: 82.50 },
      { menu_item_id: 6, name: 'Desi Pizza Meal', qty: 1, standard_price: 189, making_cost: 82.37 }
    ]),
    normal_price: 537,
    offer_price: 399,
    making_cost: 240.87,
    overhead_cost: 45.00,
    total_cafe_cost: 285.87,
    customer_savings: 138,
    customer_savings_pct: 25.7,
    cafe_gross_profit: 158.13,
    profit_margin_pct: 39.6,
    net_profit: 113.13,
    net_margin_pct: 28.4,
    banner_badge: '🍕 3-IN-1 COMBO',
    is_active: 1
  },
  {
    id: 3,
    name: 'Mega Festival Family Feast Pack (4-5 Persons)',
    code: 'FAMILY-FEAST-PACK',
    category: 'family_pack',
    festival_tag: '👨‍👩‍👧‍👦 Family Pack',
    description: 'Complete family banquet: 2x Makhani Burgers, 1x Margherita Pizza 9", 2x Special Masala Kulhad Chai, 1x Peri-Peri Fries & 1x Garlic Bread. Unbeatable value!',
    items_json: JSON.stringify([
      { menu_item_id: 54, name: 'Makhani Paneer Burger', qty: 2, standard_price: 119, making_cost: 52.89 },
      { menu_item_id: 61, name: 'Margherita Pizza (9")', qty: 1, standard_price: 269, making_cost: 99.00 },
      { menu_item_id: 151, name: 'Special Masala Kulhad (Medium)', qty: 2, standard_price: 69, making_cost: 25.00 },
      { menu_item_id: 111, name: 'Peri Peri Fries', qty: 1, standard_price: 119, making_cost: 35.00 }
    ]),
    normal_price: 764,
    offer_price: 549,
    making_cost: 289.78,
    overhead_cost: 60.00,
    total_cafe_cost: 349.78,
    customer_savings: 215,
    customer_savings_pct: 28.1,
    cafe_gross_profit: 259.22,
    profit_margin_pct: 47.2,
    net_profit: 199.22,
    net_margin_pct: 36.3,
    banner_badge: '👨‍👩‍👧‍👦 FAMILY PACK',
    is_active: 1
  },
  {
    id: 4,
    name: 'Evening Kulhad Chai & Desi Sandwich Combo',
    code: 'KULHAD-SANDWICH-CHAI',
    category: 'snack_combo',
    festival_tag: '☕ Evening Chai Adda',
    description: '2x Authentic Steaming Special Masala Kulhad Chai paired with 1x Paneer Tikka Grilled Sandwich. The quintessential Indian cafe conversation meal.',
    items_json: JSON.stringify([
      { menu_item_id: 151, name: 'Special Masala Kulhad (Medium)', qty: 2, standard_price: 69, making_cost: 25.00 },
      { menu_item_id: 97, name: 'Paneer Tikka Sandwich', qty: 1, standard_price: 179, making_cost: 52.30 }
    ]),
    normal_price: 317,
    offer_price: 199,
    making_cost: 102.30,
    overhead_cost: 22.00,
    total_cafe_cost: 124.30,
    customer_savings: 118,
    customer_savings_pct: 37.2,
    cafe_gross_profit: 96.70,
    profit_margin_pct: 48.6,
    net_profit: 74.70,
    net_margin_pct: 37.5,
    banner_badge: '☕ BESTSELLER',
    is_active: 1
  },
  {
    id: 5,
    name: 'Weekend Chillers Shake & Peri-Peri Fries Duo',
    code: 'CHILLER-SHAKE-DUO',
    category: 'beverage_combo',
    festival_tag: '🥤 Weekend Chiller',
    description: '2x Rich Cold Coffee / Mango Shakes with 1x Crispy Peri-Peri Fries. High gross margin youth magnet for afternoon and evening catchups.',
    items_json: JSON.stringify([
      { menu_item_id: 132, name: 'Classic Cold Coffee', qty: 2, standard_price: 99, making_cost: 25.00 },
      { menu_item_id: 111, name: 'Peri Peri Fries', qty: 1, standard_price: 119, making_cost: 35.00 }
    ]),
    normal_price: 317,
    offer_price: 229,
    making_cost: 85.00,
    overhead_cost: 25.00,
    total_cafe_cost: 110.00,
    customer_savings: 88,
    customer_savings_pct: 27.8,
    cafe_gross_profit: 144.00,
    profit_margin_pct: 62.9,
    net_profit: 119.00,
    net_margin_pct: 52.0,
    banner_badge: '⚡ 52% NET MARGIN',
    is_active: 1
  },
  {
    id: 6,
    name: 'Student & Youth Hangout Blast (Best for Couples/Friends)',
    code: 'STUDENT-HANGOUT-BLAST',
    category: 'snack_combo',
    festival_tag: '🎓 Student Special',
    description: '2x Veggie Burgers + 1x Crispy Peri-Peri Fries + 2x Chilled Virgin Mojitos. Budget-friendly delight for college & youth friends.',
    items_json: JSON.stringify([
      { menu_item_id: 8, name: 'Veggie Burger Meal', qty: 2, standard_price: 109, making_cost: 45.00 },
      { menu_item_id: 111, name: 'Peri Peri Fries', qty: 1, standard_price: 119, making_cost: 35.00 },
      { menu_item_id: 165, name: 'Virgin Mojito', qty: 2, standard_price: 109, making_cost: 28.00 }
    ]),
    normal_price: 555,
    offer_price: 349,
    making_cost: 181.00,
    overhead_cost: 38.00,
    total_cafe_cost: 219.00,
    customer_savings: 206,
    customer_savings_pct: 37.1,
    cafe_gross_profit: 168.00,
    profit_margin_pct: 48.1,
    net_profit: 130.00,
    net_margin_pct: 37.2,
    banner_badge: '🎓 YOUTH HIT',
    is_active: 1
  },
  {
    id: 7,
    name: 'Midnight Cravings & Friends Adda (4 Chai + Snacks)',
    code: 'MIDNIGHT-FRIENDS-ADDA',
    category: 'snack_combo',
    festival_tag: '🌙 Friends Adda',
    description: '4x Steaming Special Masala Kulhad Chai + 1x Cheesy Loaded Fries + 1x Paneer Tikka Sandwich. Made for 3-4 friends group evening sessions.',
    items_json: JSON.stringify([
      { menu_item_id: 151, name: 'Special Masala Kulhad (Medium)', qty: 4, standard_price: 69, making_cost: 25.00 },
      { menu_item_id: 113, name: 'Cheesy Fries', qty: 1, standard_price: 149, making_cost: 45.00 },
      { menu_item_id: 97, name: 'Paneer Tikka Sandwich', qty: 1, standard_price: 179, making_cost: 52.30 }
    ]),
    normal_price: 604,
    offer_price: 399,
    making_cost: 197.30,
    overhead_cost: 42.00,
    total_cafe_cost: 239.30,
    customer_savings: 205,
    customer_savings_pct: 33.9,
    cafe_gross_profit: 201.70,
    profit_margin_pct: 50.6,
    net_profit: 159.70,
    net_margin_pct: 40.0,
    banner_badge: '🌙 ADDA COMBO',
    is_active: 1
  },
  {
    id: 8,
    name: 'Pizza Party Bonanza (Pizza + Garlic Bread + Drinks)',
    code: 'PIZZA-PARTY-BONANZA',
    category: 'pizza_combo',
    festival_tag: '🍕 Pizza Party',
    description: '1x 9" Fresh Dough Margherita Pizza + 1x Cheesy Garlic Bread & Fries + 2x Classic Cold Coffees. Full party experience in one box!',
    items_json: JSON.stringify([
      { menu_item_id: 61, name: 'Margherita Pizza (9")', qty: 1, standard_price: 269, making_cost: 99.00 },
      { menu_item_id: 19, name: 'Garlic Bread & Fries', qty: 1, standard_price: 258, making_cost: 85.00 },
      { menu_item_id: 132, name: 'Classic Cold Coffee', qty: 2, standard_price: 99, making_cost: 25.00 }
    ]),
    normal_price: 725,
    offer_price: 499,
    making_cost: 234.00,
    overhead_cost: 55.00,
    total_cafe_cost: 289.00,
    customer_savings: 226,
    customer_savings_pct: 31.2,
    cafe_gross_profit: 265.00,
    profit_margin_pct: 53.1,
    net_profit: 210.00,
    net_margin_pct: 42.1,
    banner_badge: '🍕 PARTY SPECIAL',
    is_active: 1
  },
  {
    id: 9,
    name: 'Sunday Sweet Cravings & Brownie Dessert Duo',
    code: 'SUNDAY-SWEET-CRAVINGS',
    category: 'beverage_combo',
    festival_tag: '🍰 Sweet Treats',
    description: '2x Rich Warm Chocolate Brownies + 2x Classic Cold Coffees with Cream. High margin sweet finish for couples & families.',
    items_json: JSON.stringify([
      { menu_item_id: 116, name: 'Chocolate Brownie', qty: 2, standard_price: 99, making_cost: 38.00 },
      { menu_item_id: 132, name: 'Classic Cold Coffee', qty: 2, standard_price: 99, making_cost: 25.00 }
    ]),
    normal_price: 396,
    offer_price: 269,
    making_cost: 126.00,
    overhead_cost: 28.00,
    total_cafe_cost: 154.00,
    customer_savings: 127,
    customer_savings_pct: 32.1,
    cafe_gross_profit: 143.00,
    profit_margin_pct: 53.2,
    net_profit: 115.00,
    net_margin_pct: 42.8,
    banner_badge: '🍰 SWEET DUO',
    is_active: 1
  },
  {
    id: 10,
    name: 'Townside Party Platter & Blue Lagoon Cooler Sampler',
    code: 'TOWNSIDE-PARTY-PLATTER',
    category: 'snack_combo',
    festival_tag: '🌟 Party Sampler',
    description: '1x Veggie Nuggets 10pcs + 1x Peri-Peri Fries + 1x Paneer Tikka Sandwich + 2x Exotic Blue Lagoon Mocktails. Maximum snack variety!',
    items_json: JSON.stringify([
      { menu_item_id: 174, name: 'Veggie Nuggets - 10 pcs', qty: 1, standard_price: 149, making_cost: 45.00 },
      { menu_item_id: 111, name: 'Peri Peri Fries', qty: 1, standard_price: 119, making_cost: 35.00 },
      { menu_item_id: 97, name: 'Paneer Tikka Sandwich', qty: 1, standard_price: 179, making_cost: 52.30 },
      { menu_item_id: 166, name: 'Blue Lagoon', qty: 2, standard_price: 119, making_cost: 30.00 }
    ]),
    normal_price: 685,
    offer_price: 479,
    making_cost: 192.30,
    overhead_cost: 52.00,
    total_cafe_cost: 244.30,
    customer_savings: 206,
    customer_savings_pct: 30.1,
    cafe_gross_profit: 286.70,
    profit_margin_pct: 59.9,
    net_profit: 234.70,
    net_margin_pct: 49.0,
    banner_badge: '🌟 MEGA SAMPLER',
    is_active: 1
  }
];

// Clean existing and insert updated 10 offers
db.prepare('DELETE FROM combo_offers').run();
const insertOffer = db.prepare(`
  INSERT INTO combo_offers (
    id, name, code, category, festival_tag, description, items_json,
    normal_price, offer_price, making_cost, overhead_cost, total_cafe_cost,
    customer_savings, customer_savings_pct, cafe_gross_profit, profit_margin_pct,
    net_profit, net_margin_pct, banner_badge, is_active
  ) VALUES (
    @id, @name, @code, @category, @festival_tag, @description, @items_json,
    @normal_price, @offer_price, @making_cost, @overhead_cost, @total_cafe_cost,
    @customer_savings, @customer_savings_pct, @cafe_gross_profit, @profit_margin_pct,
    @net_profit, @net_margin_pct, @banner_badge, @is_active
  )
`);

offers.forEach(o => insertOffer.run(o));
console.log(`✓ Seeded ${offers.length} high-profit win-win combo offers with full transparent overhead & net profit calculations`);

// 5. Seed default Social Reward Rules (Admin configured free meals & viral marketing rules)
db.prepare('DELETE FROM social_reward_rules').run();
const insertRule = db.prepare(`
  INSERT INTO social_reward_rules (
    title, platform, action_type, reward_type, reward_item_id, reward_item_name,
    discount_value, min_order_amount, validity_days, description, badge_label, is_active
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
`);

const rules = [
  {
    title: 'Instagram Follow ➔ Free Special Kulhad Chai',
    platform: 'instagram',
    action_type: 'follow_page',
    reward_type: 'free_item',
    reward_item_id: 151,
    reward_item_name: 'Special Masala Kulhad (Medium)',
    discount_value: 69,
    min_order_amount: 99,
    validity_days: 30,
    description: 'Follow @townsidecafe on Instagram. Show your follow status to cashier and get 1 Free Medium Kulhad Chai on any order above ₹99!',
    badge_label: '📸 INSTA FOLLOW'
  },
  {
    title: 'Instagram Food Story Mention ➔ Free Peri-Peri Fries',
    platform: 'instagram',
    action_type: 'story_tag',
    reward_type: 'free_item',
    reward_item_id: 111,
    reward_item_name: 'Peri Peri Fries',
    discount_value: 119,
    min_order_amount: 149,
    validity_days: 14,
    description: 'Post a story of your food/drink at Townside Cafe and tag @townsidecafe. Show to staff and enjoy Free Hot Peri-Peri Fries on table!',
    badge_label: '📱 STORY MENTION'
  },
  {
    title: 'Google 5-Star Review with Photo ➔ Free Makhani Burger / ₹100 Off',
    platform: 'google_review',
    action_type: 'google_5star',
    reward_type: 'free_item',
    reward_item_id: 54,
    reward_item_name: 'Makhani Paneer Burger',
    discount_value: 119,
    min_order_amount: 199,
    validity_days: 60,
    description: 'Rate Townside Cafe 5-stars on Google Maps with a genuine food photo and review. Receive a Free Makhani Paneer Burger or ₹100 Flat Voucher for your next visit!',
    badge_label: '⭐ GOOGLE 5-STAR'
  },
  {
    title: 'Viral Reel Like & Share ➔ Free Virgin Mojito',
    platform: 'instagram',
    action_type: 'reel_share',
    reward_type: 'free_item',
    reward_item_id: 165,
    reward_item_name: 'Virgin Mojito',
    discount_value: 109,
    min_order_amount: 199,
    validity_days: 14,
    description: 'Like, comment and share our latest festival reel to your story or with 3 friends. Get a complimentary Virgin Mojito cooler with your meal.',
    badge_label: '🎬 REEL SHOUTOUT'
  },
  {
    title: 'Customer Feedback Survey ➔ Free Chocolate Brownie',
    platform: 'feedback_form',
    action_type: 'feedback_form',
    reward_type: 'free_item',
    reward_item_id: 116,
    reward_item_name: 'Chocolate Brownie',
    discount_value: 99,
    min_order_amount: 149,
    validity_days: 30,
    description: 'Fill out our 1-minute digital feedback card on table. Help us serve better and get a Free Warm Chocolate Brownie dessert!',
    badge_label: '📝 FEEDBACK BONUS'
  },
  {
    title: 'VIP Repeat Diner Milestone (5th Order) ➔ Free 7" Margherita Pizza',
    platform: 'loyalty_milestone',
    action_type: 'visit_milestone',
    reward_type: 'free_item',
    reward_item_id: 60,
    reward_item_name: 'Margherita Pizza (7")',
    discount_value: 159,
    min_order_amount: 249,
    validity_days: 30,
    description: 'Thank you for your repeat love! Completing 5 orders earns you a complimentary 7-inch Margherita Pizza on the house!',
    badge_label: '👑 VIP MILESTONE'
  }
];

rules.forEach(r => {
  insertRule.run(
    r.title, r.platform, r.action_type, r.reward_type,
    r.reward_item_id, r.reward_item_name, r.discount_value,
    r.min_order_amount, r.validity_days, r.description, r.badge_label
  );
});
console.log(`✓ Seeded ${rules.length} viral marketing & repeat customer reward rules`);

// 6. Seed sample claims and feedback so UI is immediately rich with realistic data
db.prepare('DELETE FROM social_reward_claims').run();
const insertClaim = db.prepare(`
  INSERT INTO social_reward_claims (
    rule_id, customer_id, customer_name, customer_phone, platform,
    social_handle, proof_note, reward_awarded, coupon_code, status, verified_by, created_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`);

insertClaim.run(1, 1, 'Rahul Sharma', '9876543210', 'instagram', '@rahul_sharma99', 'Verified active follow on Instagram', 'Free Special Masala Kulhad (Medium)', 'INSTA-7821', 'redeemed', 'Owner (Admin)', '2026-11-03 14:20:00');
insertClaim.run(2, 2, 'Pooja Verma', '9812345678', 'instagram', '@pooja_v_foodie', 'Posted story with Makhani Burger at Table 3', 'Free Peri Peri Fries', 'STORY-9142', 'verified', 'Cashier Aman', '2026-11-04 11:30:00');
insertClaim.run(3, 3, 'Amit Saini', '9419123456', 'google_review', '@amit_pathankot', '5-star review posted with photo of Cold Coffee', 'Free Makhani Paneer Burger', 'GOOGL-5520', 'verified', 'Owner (Admin)', '2026-11-04 12:45:00');

db.prepare('DELETE FROM customer_feedback').run();
const insertFeedback = db.prepare(`
  INSERT INTO customer_feedback (
    customer_id, customer_name, customer_phone, rating_food, rating_service,
    rating_ambience, comments, google_review_submitted, reward_given, created_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`);
insertFeedback.run(1, 'Rahul Sharma', '9876543210', 5, 5, 5, 'Makhani burger and kulhad tea are unmatched in Pathankot! Great vibe.', 1, 'Free Brownie with ice cream', '2026-11-03 15:10:00');
insertFeedback.run(2, 'Pooja Verma', '9812345678', 5, 4, 5, 'Loved the presentation and aesthetic interior. French fries were crispy and fresh.', 1, 'Free Peri-Peri Fries', '2026-11-04 11:45:00');

console.log('✓ Seeded sample social claims & customer feedback');
console.log('--- PHASE 8 ADVANCED UPGRADE MIGRATION COMPLETED SUCCESSFULLY ---');

