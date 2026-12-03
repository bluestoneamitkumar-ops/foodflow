const path = require('path');
const Database = require(path.join(__dirname, '../node_modules/better-sqlite3'));
const db = new Database(path.join(__dirname, 'cafe.db'));

const countBefore = db.prepare('SELECT COUNT(*) as c FROM combo_offers').get().c;
console.log('COMBO OFFERS BEFORE:', countBefore);

// Simulate what the endpoint does
const prompt = "Diwali par ek dhamaka combo banao jisme Farmhouse Pizza aur 2 Cold Coffee ho 299 me customer ko 25% discount mile";
const dishes = db.prepare('SELECT id, name, price, cost FROM menu_items WHERE available = 1').all();

const matched = [];
const lower = prompt.toLowerCase();
for (const d of dishes) {
  const dLower = d.name.toLowerCase();
  if (lower.includes(dLower) || lower.split(/\s+/).some(w => w.length > 3 && dLower.includes(w))) {
    if (matched.length < 4 && !matched.some(m => m.id === d.id)) {
      matched.push({ id: d.id, name: d.name, qty: 1, price: d.price, cost: d.cost });
    }
  }
}
console.log('MATCHED DISHES FROM DB:', matched);
console.log('TOTAL MATCHED:', matched.length);

db.close();

