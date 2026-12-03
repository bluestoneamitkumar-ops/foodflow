const { db } = require('./backend/database.js');

const checkTables = ['themes', 'theme_history', 'theme_versions', 'festival_schedules', 'customer_feedback', 'settings'];
checkTables.forEach(t => {
  try {
    const cols = db.prepare(`PRAGMA table_info(${t})`).all();
    console.log(`\nTable ${t}:`);
    console.log(cols.map(c => `${c.name} (${c.type})`).join(', '));
  } catch (e) {
    console.log(`Error checking ${t}:`, e.message);
  }
});

