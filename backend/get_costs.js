const db = require('better-sqlite3')('backend/cafe.db');
const itemIds = [54, 50, 51, 52, 53, 78, 66, 90, 72, 110, 111, 113, 165, 124, 146, 179, 96, 97];
const stmt = db.prepare(`
  SELECT r.id as recipe_id, m.id as item_id, m.name as item_name, m.price,
         (SELECT SUM(ri.quantity * CASE 
            WHEN ri.unit = 'gm' AND i.unit = 'kg' THEN i.cost_per_unit / 1000
            WHEN ri.unit = 'ml' AND i.unit IN ('liter', 'liters') THEN i.cost_per_unit / 1000
            ELSE i.cost_per_unit 
          END)
          FROM recipe_ingredients ri 
          JOIN inventory_items i ON ri.inventory_item_id = i.id 
          WHERE ri.recipe_id = r.id) as making_cost
  FROM menu_items m
  LEFT JOIN recipes r ON r.menu_item_id = m.id
  WHERE m.id IN (${itemIds.join(',')})
`);
console.log(JSON.stringify(stmt.all(), null, 2));
