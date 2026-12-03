const { db } = require('./backend/database.js');
const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all();
console.log('Tables in cafe.db:');
console.log(tables.map(t => t.name));

