const db = require('better-sqlite3')('backend/cafe.db');
const items = db.prepare(`
  SELECT id, name, price, category_id 
  FROM menu_items 
  WHERE name LIKE '%Burger%' OR name LIKE '%Pizza%' OR name LIKE '%Mojito%' OR name LIKE '%Fries%' OR name LIKE '%Tea%' OR name LIKE '%Chai%' OR name LIKE '%Sandwich%' OR name LIKE '%Shake%'
  ORDER BY name
`).all();
console.log(JSON.stringify(items, null, 2));
