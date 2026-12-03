const path = require('path');
const Database = require(path.join(__dirname, '../node_modules/better-sqlite3'));
const db = new Database(path.join(__dirname, 'cafe.db'));

const cols = db.prepare('PRAGMA table_info(settings)').all().map(c => c.name);
console.log('Columns count:', cols.length);
if (!cols.includes('theme_animation_code')) {
  db.prepare("ALTER TABLE settings ADD COLUMN theme_animation_code TEXT DEFAULT ''").run();
  console.log('Added theme_animation_code column to settings table.');
} else {
  console.log('theme_animation_code already exists.');
}
db.close();

