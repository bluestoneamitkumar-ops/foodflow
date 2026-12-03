const { db } = require('./database.js');

console.log('--- Migrating Database for Theme Library, WhatsApp Bills, Testimonials & Mobile Enhancements ---');

// 1. Saved Themes Table (Preset Library)
db.exec(`
  CREATE TABLE IF NOT EXISTS saved_themes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    theme_key TEXT DEFAULT 'custom',
    description TEXT DEFAULT '',
    author TEXT DEFAULT 'Owner (Admin)',
    theme_config TEXT NOT NULL,
    custom_css TEXT DEFAULT '',
    css_enabled INTEGER DEFAULT 1,
    particle_type TEXT DEFAULT 'bokeh',
    occasion TEXT DEFAULT 'general',
    is_active INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
`);

// 2. Customer Shoutouts / Testimonials & Birthday Wishes Table
db.exec(`
  CREATE TABLE IF NOT EXISTS customer_shoutouts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    type TEXT NOT NULL DEFAULT 'review', -- 'birthday', 'anniversary', 'review', 'announcement'
    person_name TEXT NOT NULL,
    title TEXT DEFAULT '',
    message TEXT NOT NULL,
    rating INTEGER DEFAULT 5, -- 1 to 5 stars for reviews
    avatar_url TEXT DEFAULT '',
    date_active TEXT DEFAULT '', -- YYYY-MM-DD for birthdays/anniversaries
    is_active INTEGER DEFAULT 1,
    sort_order INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
`);

// 3. WhatsApp Templates Table
db.exec(`
  CREATE TABLE IF NOT EXISTS whatsapp_templates (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    template_key TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL,
    body_text TEXT NOT NULL,
    is_active INTEGER DEFAULT 1,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
`);

// 4. Check & add columns to settings table
const settingsCols = db.prepare('PRAGMA table_info(settings)').all().map(c => c.name);

if (!settingsCols.includes('greeting_position')) {
  db.exec("ALTER TABLE settings ADD COLUMN greeting_position TEXT DEFAULT 'top_ticker'");
  console.log('Added greeting_position to settings');
}
if (!settingsCols.includes('header_style')) {
  db.exec("ALTER TABLE settings ADD COLUMN header_style TEXT DEFAULT 'classic'");
  console.log('Added header_style to settings');
}
if (!settingsCols.includes('footer_config')) {
  db.exec("ALTER TABLE settings ADD COLUMN footer_config TEXT DEFAULT '{}'");
  console.log('Added footer_config to settings');
}
if (!settingsCols.includes('font_config')) {
  db.exec("ALTER TABLE settings ADD COLUMN font_config TEXT DEFAULT '{}'");
  console.log('Added font_config to settings');
}
if (!settingsCols.includes('show_testimonials')) {
  db.exec("ALTER TABLE settings ADD COLUMN show_testimonials INTEGER DEFAULT 1");
  console.log('Added show_testimonials to settings');
}
if (!settingsCols.includes('show_birthdays')) {
  db.exec("ALTER TABLE settings ADD COLUMN show_birthdays INTEGER DEFAULT 1");
  console.log('Added show_birthdays to settings');
}

// 5. Check & add column show_on_menu to categories table
const catCols = db.prepare('PRAGMA table_info(categories)').all().map(c => c.name);
if (!catCols.includes('show_on_menu')) {
  db.exec("ALTER TABLE categories ADD COLUMN show_on_menu INTEGER DEFAULT 1");
  console.log('Added show_on_menu to categories');
}

// Ensure custom-special is hidden by default unless owner enables it
db.prepare("UPDATE categories SET show_on_menu = 0 WHERE slug = 'custom-special' OR id = 18").run();

// 6. Pre-seed default WhatsApp Templates if empty
const waCount = db.prepare('SELECT COUNT(*) as c FROM whatsapp_templates').get().c;
if (waCount === 0) {
  const insertWa = db.prepare('INSERT INTO whatsapp_templates (template_key, title, body_text) VALUES (?, ?, ?)');
  
  insertWa.run(
    'bill_receipt',
    'Customer Bill & Digital Menu Share',
    `☕ *Townside Cafe — Sip · Bite · Vibe*
📍 Bhanguri Mor, Dalhousie Road, Nalloh
📞 Helpline: 7696639192
────────────────────
🧾 *Invoice #{ORDER_NO}*
📅 {DATE_TIME}
🍽️ Order: {ORDER_TYPE} {TABLE_INFO}
────────────────────
{ITEMS_LIST}
────────────────────
Subtotal: ₹{SUBTOTAL}
{TAX_LINE}
*Grand Total: ₹{TOTAL}*
Payment: {PAYMENT_STATUS}
────────────────────
🌐 *View Live Digital Menu & Secret Deals:*
http://localhost:5000/

✨ Thank you for choosing Townside Cafe! Show this bill on your next visit to unlock a surprise cafe bonus! 🎁`
  );

  insertWa.run(
    'birthday_wish',
    'Customer Birthday Greeting & Free Treat',
    `🎉 *Happy Birthday from Townside Cafe!* 🎂

Dear {CUSTOMER_NAME},
The entire Townside Cafe team wishes you a wonderful birthday filled with warmth, happiness, and delicious flavors! 🎈

🎁 *Your Exclusive Birthday Gift:*
Enjoy a complimentary *Chocolate Brownie with Ice Cream* or *Signature Chilled Shake* on us when you dine today!

🌐 Check our Celebration Combos: http://localhost:5000/
📍 Bhanguri Mor, Dalhousie Road, Nalloh
📞 Reserve your celebration table: 7696639192`
  );

  console.log('Pre-seeded WhatsApp templates');
}

// 7. Pre-seed Testimonials & Birthday Wishes if empty
const shoutCount = db.prepare('SELECT COUNT(*) as c FROM customer_shoutouts').get().c;
if (shoutCount === 0) {
  const insertShout = db.prepare('INSERT INTO customer_shoutouts (type, person_name, title, message, rating, sort_order) VALUES (?, ?, ?, ?, ?, ?)');
  
  insertShout.run('review', 'Rohit Sharma', 'Food Explorer', 'Townside Cafe ka Kulhad Chai aur Farm Fresh Pizza ekdum lajawab hai! Best cafe on Dalhousie Road.', 5, 1);
  insertShout.run('review', 'Simran Kaur', 'Local Guide', 'Super aesthetic cafe vibes! Paneer Tikka Sandwich and Hazelnut Cold Coffee are a must try.', 5, 2);
  insertShout.run('review', 'Amit Verma', 'Regular Visitor', '100% pure vegetarian heaven. Quality and cleanliness is 10/10. Highly recommended!', 5, 3);
  insertShout.run('birthday', 'Aarav', 'Birthday Spotlight', 'Wishing Aarav a very Happy 21st Birthday! Special table reserved with complimentary chocolate treat! 🎂🎉', 5, 4);

  console.log('Pre-seeded customer testimonials and birthday wishes');
}

// 8. Pre-seed Saved Themes Library with Classic Emerald & Festival Themes
const themeCount = db.prepare('SELECT COUNT(*) as c FROM saved_themes').get().c;
if (themeCount === 0) {
  const insertTheme = db.prepare(`
    INSERT INTO saved_themes (name, theme_key, description, author, theme_config, custom_css, particle_type, occasion, is_active)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const classicConfig = {
    hero_bg: 'hero_bg.jpg?v=6.0',
    logo: 'logo.png',
    circle_style: { border_color: '#f5c842', border_width: '2px', glow: '16px', style_preset: 'golden_glow' },
    icon_style: { border_color: '#f5c842', border_width: '2px', glow: '12px' },
    circle_foods: {
      pizza: { image: 'img_pizza.jpg', label: 'Pizza', left: '4%', right: '', top: '26%', rot: '-12' },
      burger: { image: 'img_burgers.jpg?v=6.0', label: 'Burger', left: '7%', right: '', top: '56%', rot: '8' },
      shake: { image: 'img_shakes.jpg', label: 'Shake', left: '21%', right: '', top: '76%', rot: '-6' },
      coffee: { image: 'img_coffee.jpg', label: 'Coffee', left: '', right: '4%', top: '26%', rot: '12' },
      sandwich: { image: 'img_sandwiches.jpg', label: 'Sandwich', left: '', right: '7%', top: '56%', rot: '-10' },
      pasta: { image: 'img_pasta.jpg?v=6.0', label: 'Pasta', left: '', right: '21%', top: '76%', rot: '7' }
    },
    category_icons: {
      combos: { image: 'cat_combos.png', svg: '' },
      pizza: { image: 'cat_pizza.png', svg: '' },
      burgers: { image: 'cat_burger.png', svg: '' },
      shakes: { image: 'cat_shake.png', svg: '' },
      coffee: { image: 'cat_coffee.png', svg: '' },
      tea: { image: 'cat_tea.png', svg: '' },
      mojito: { image: 'cat_mojito.png', svg: '' },
      sandwiches: { image: 'cat_sandwich.png', svg: '' },
      garlic: { image: 'cat_garlic.png', svg: '' },
      pasta: { image: 'cat_pasta.png', svg: '' }
    },
    section_banners: {
      combos: 'combos_bg.jpg',
      burgers: 'img_burgers.jpg',
      pasta: 'img_pasta.jpg',
      pizza: 'img_pizza.jpg',
      sandwiches: 'img_sandwiches.jpg',
      garlic: 'img_garlic.jpg',
      wraps: 'img_wraps.jpg',
      maggi: 'img_maggi.jpg',
      sides: 'img_sides.jpg',
      sweets: 'img_sweets.jpg',
      shakes: 'img_shakes.jpg',
      mojito: 'mojito_virgin.jpg',
      coffee: 'img_coffee.jpg',
      tea: 'img_tea.jpg'
    },
    palette: {
      bg_dark: '#0a2114',
      bg_mid: '#113620',
      gold: '#f5c842',
      card_bg: 'rgba(13, 38, 22, 0.82)',
      card_border: 'rgba(245, 200, 66, 0.22)'
    },
    particle_type: 'bokeh'
  };

  insertTheme.run(
    '🌲 Townside Classic Emerald Heritage',
    'classic',
    'Signature dark forest emerald green & warm amber gold atmosphere with rustic 3D wooden stage',
    'Townside Head Chef',
    JSON.stringify(classicConfig),
    '',
    'bokeh',
    'general',
    1
  );

  const diwaliConfig = {
    ...classicConfig,
    palette: {
      bg_dark: '#090212',
      bg_mid: '#170529',
      gold: '#f59e0b',
      card_bg: 'rgba(23, 5, 41, 0.75)',
      card_border: 'rgba(245, 158, 11, 0.35)'
    },
    circle_style: { border_color: '#f59e0b', border_width: '3px', glow: '24px', style_preset: 'golden_glow' },
    particle_type: 'golden_lanterns'
  };

  insertTheme.run(
    '🪔 Royal Diwali Radiance',
    'diwali',
    'Deep imperial amethyst & molten 24K gold with floating diya sparkles and festival lantern atmosphere',
    'Admin Team',
    JSON.stringify(diwaliConfig),
    `@keyframes diwaliDiyaGlow {
  0%, 100% { box-shadow: 0 0 15px rgba(245,158,11,0.4); }
  50% { box-shadow: 0 0 30px rgba(245,158,11,0.85); }
}
body[class*="theme-"] .food-circle { animation: diwaliDiyaGlow 3s ease-in-out infinite alternate; }`,
    'golden_lanterns',
    'diwali',
    0
  );

  console.log('Pre-seeded Saved Themes Library with Classic & Diwali themes');
}

console.log('--- Migration Finished Successfully! ---');

