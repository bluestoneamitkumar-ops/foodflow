const path = require('path');
const Database = require(path.join(__dirname, '../node_modules/better-sqlite3'));
const db = new Database(path.join(__dirname, 'cafe.db'));

const s = db.prepare('SELECT gemini_api_key, ai_provider, omniroute_url FROM settings WHERE id = 1').get();
console.log('CURRENT:', s);

if (s.gemini_api_key && !s.gemini_api_key.startsWith('AIzaSy')) {
  console.log('Key is invalid/OmniRoute token! Clearing to allow user to paste fresh Gemini key.');
  db.prepare(`
    UPDATE settings SET
      gemini_api_key = '',
      ai_provider = 'gemini',
      omniroute_url = '',
      omniroute_api_key = ''
    WHERE id = 1
  `).run();
}

console.log('UPDATED SETTINGS:', db.prepare('SELECT gemini_api_key, ai_provider, omniroute_url FROM settings WHERE id = 1').get());
db.close();

