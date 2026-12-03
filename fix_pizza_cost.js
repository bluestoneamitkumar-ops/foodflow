const { db, init } = require('./backend/database');
init();

// Fix pizza costs
const pizzaItems = db.prepare(
  "SELECT id, name, cost FROM menu_items WHERE category_id = (SELECT id FROM categories WHERE name='Pizza')"
).all();

console.log('Pizza items before fix:');
pizzaItems.forEach(p => console.log(p.id, p.name, 'cost:', p.cost));

const update = db.prepare('UPDATE menu_items SET cost = ? WHERE id = ?');

pizzaItems.forEach(p => {
  let cost = p.cost;
  const name = p.name;
  if (name.includes('Margherita') && name.includes('7"')) cost = 76;
  else if (name.includes('Margherita') && name.includes('9"')) cost = 99;
  else if (name.includes('Exotic') && name.includes('7"')) cost = 77;
  else if (name.includes('Exotic') && name.includes('9"')) cost = 100;
  else if (name.includes('Premium') && name.includes('7"')) cost = 79;
  else if (name.includes('Premium') && name.includes('9"')) cost = 103;
  else if (name.includes('Desi') && name.includes('7"')) cost = 88;
  else if (name.includes('Desi') && name.includes('9"')) cost = 115;

  update.run(cost, p.id);
  console.log('Updated:', name, '-> cost:', cost);
});

console.log('\nDone! Pizza costs fixed.');
