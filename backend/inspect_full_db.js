const Database = require('better-sqlite3');
const path = require('path');

const dbPath = path.join(__dirname, 'cafe.db');
const db = new Database(dbPath, { readonly: true });

const tables = db.prepare("SELECT name, type FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all();

console.log('TOTAL TABLES:', tables.length);
const summary = [];
for (const t of tables) {
  try {
    const count = db.prepare(`SELECT COUNT(*) as c FROM "${t.name}"`).get().c;
    const cols = db.prepare(`PRAGMA table_info("${t.name}")`).all().map(c => c.name);
    summary.push({ name: t.name, count, colsCount: cols.length, sampleCols: cols.slice(0, 6).join(', ') });
  } catch (e) {
    summary.push({ name: t.name, error: e.message });
  }
}
console.log(JSON.stringify(summary, null, 2));

