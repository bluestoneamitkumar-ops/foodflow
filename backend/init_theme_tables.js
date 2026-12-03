const Database = require('../node_modules/better-sqlite3');
const path = require('path');

const dbPath = path.join(__dirname, 'cafe.db');
const db = new Database(dbPath);
db.pragma('journal_mode = WAL');

db.exec(`
  CREATE TABLE IF NOT EXISTS theme_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    theme_name TEXT NOT NULL,
    theme_version TEXT NOT NULL DEFAULT '2.0.0',
    author TEXT DEFAULT 'Admin',
    theme_json TEXT NOT NULL,
    custom_css TEXT,
    css_enabled INTEGER DEFAULT 1,
    asset_mappings TEXT,
    action TEXT DEFAULT 'publish',
    status TEXT DEFAULT 'archived',
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS theme_draft (
    id INTEGER PRIMARY KEY,
    theme_name TEXT,
    theme_json TEXT,
    custom_css TEXT,
    css_enabled INTEGER DEFAULT 1,
    asset_mappings TEXT,
    updated_at TEXT DEFAULT CURRENT_TIMESTAMP
  );
`);

console.log('✓ Successfully created/verified theme_history and theme_draft tables in cafe.db');
