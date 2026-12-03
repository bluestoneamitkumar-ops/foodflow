const Database = require('better-sqlite3');
const path = require('path');
const db = new Database(path.join(__dirname, 'cafe.db'));

const s = db.prepare('SELECT id, active_theme, theme_greeting, theme_banner_active, theme_banner_text, theme_config FROM settings WHERE id = 1').get();
console.log('active_theme:', s.active_theme);
console.log('theme_greeting:', s.theme_greeting);
console.log('theme_banner_text:', s.theme_banner_text);
try {
  const cfg = JSON.parse(s.theme_config);
  console.log('theme_config.palette:', cfg.palette);
  console.log('theme_config.colors:', cfg.colors);
} catch (e) {
  console.log('cfg error:', e.message);
}

