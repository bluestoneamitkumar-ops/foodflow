const Database = require('better-sqlite3');
const db = new Database('backend/cafe.db');

const cols = db.prepare("PRAGMA table_info(settings)").all().map(c => c.name);

function addColIfMissing(col, def) {
  if (!cols.includes(col)) {
    db.prepare(`ALTER TABLE settings ADD COLUMN ${col} ${def}`).run();
    console.log(`✅ Added settings column: ${col}`);
  } else {
    console.log(`ℹ️ Column ${col} already exists`);
  }
}

addColIfMissing('gemini_api_key', 'TEXT DEFAULT NULL');
addColIfMissing('active_theme', "TEXT DEFAULT 'diwali'");
addColIfMissing('theme_greeting', "TEXT DEFAULT '🪔 Shubh Deepavali! Welcome to Townside Cafe'");
addColIfMissing('theme_banner_active', 'INTEGER DEFAULT 1');
addColIfMissing('theme_banner_text', "TEXT DEFAULT 'Diwali Festival Special Combos & Value Deals Live Now!'");

// Set default active theme to diwali if currently null or classic
db.prepare(`
  UPDATE settings 
  SET active_theme = COALESCE(active_theme, 'diwali'),
      theme_greeting = COALESCE(theme_greeting, '🪔 Shubh Deepavali! Welcome to Townside Cafe'),
      theme_banner_text = COALESCE(theme_banner_text, 'Diwali Festival Special Combos & Value Deals Live Now!')
  WHERE id = 1
`).run();

console.log('✅ Settings migration complete!');
db.close();

