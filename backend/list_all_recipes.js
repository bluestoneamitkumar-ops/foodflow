const db = require('better-sqlite3')('backend/cafe.db');
const recipes = db.prepare(`
  SELECT r.id, r.menu_item_id, m.name, m.price,
         (SELECT SUM(ri.quantity * CASE 
            WHEN ri.unit = 'gm' AND i.unit = 'kg' THEN i.cost_per_unit / 1000
            WHEN ri.unit = 'ml' AND i.unit IN ('liter', 'liters') THEN i.cost_per_unit / 1000
            ELSE i.cost_per_unit 
          END)
          FROM recipe_ingredients ri 
          JOIN inventory_items i ON ri.inventory_item_id = i.id 
          WHERE ri.recipe_id = r.id) as making_cost
  FROM recipes r
  JOIN menu_items m ON r.menu_item_id = m.id
  ORDER BY r.id
`).all();
console.log(JSON.stringify(recipes, null, 2));
