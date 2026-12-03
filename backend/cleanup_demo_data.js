const path = require('path');
const Database = require('better-sqlite3');

const DB_NAME = process.env.CAFE_DB_NAME || 'cafe.db';
const DB_PATH = path.isAbsolute(DB_NAME) ? DB_NAME : path.join(__dirname, DB_NAME);
const db = new Database(DB_PATH);

db.pragma('busy_timeout = 5000');

const cleanTables = [
  'order_item_customizations',
  'order_items',
  'kitchen_tickets',
  'payments',
  'timers',
  'stock_movements',
  'social_reward_claims',
  'wa_message_logs',
  'refunds',
  'cash_reconciliation',
  'orders'
];

const runCleanup = db.transaction(() => {
  for (const t of cleanTables) {
    try {
      db.prepare(`DELETE FROM "${t}"`).run();
      db.prepare(`DELETE FROM sqlite_sequence WHERE name = ?`).run(t);
    } catch (_) {}
  }

  try {
    db.prepare(`DELETE FROM audit_log WHERE entity_type = 'order'`).run();
  } catch (_) {}

  try {
    db.prepare(`DELETE FROM customers WHERE phone IN ('9800000001', '9800000002', '9800000003') OR name IN ('Rajesh Verma', 'Preethi Singh', 'Ankur Mishra')`).run();
  } catch (_) {}

  try {
    db.prepare(`UPDATE tables SET status = 'free', current_order_id = NULL`).run();
  } catch (_) {}

  try {
    db.prepare(`UPDATE settings SET whatsapp_menu_url = 'https://townsidecafe.in/Menu/' WHERE whatsapp_menu_url LIKE '%localhost%' OR whatsapp_menu_url IS NULL OR whatsapp_menu_url = ''`).run();
  } catch (_) {}

  try {
    db.prepare(`UPDATE wa_templates SET body = REPLACE(body, 'http://localhost:5000', 'https://townsidecafe.in') WHERE body LIKE '%localhost:5000%'`).run();
    db.prepare(`UPDATE wa_auto_replies SET response = REPLACE(response, 'http://localhost:5000', 'https://townsidecafe.in') WHERE response LIKE '%localhost:5000%'`).run();
  } catch (_) {}
});

runCleanup();
db.pragma('wal_checkpoint(TRUNCATE)');

const counts = {
  orders: db.prepare('SELECT COUNT(*) as c FROM orders').get().c,
  order_items: db.prepare('SELECT COUNT(*) as c FROM order_items').get().c,
  menu_items: db.prepare('SELECT COUNT(*) as c FROM menu_items').get().c,
  categories: db.prepare('SELECT COUNT(*) as c FROM categories').get().c,
  customers: db.prepare('SELECT COUNT(*) as c FROM customers').get().c
};

console.log('✅ Demo cleanup complete:', JSON.stringify(counts));
db.close();
