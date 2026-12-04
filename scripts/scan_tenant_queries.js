'use strict';

/**
 * Lists SQL statements on tenant tables (tables with a cafe_id column) that neither mention cafe_id
 * nor can be scoped automatically by backend/tenantGuard.js. These need an explicit cafe_id condition.
 *
 *   node scripts/scan_tenant_queries.js [path/to/db]
 */

const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

const ROOT = path.resolve(__dirname, '..');
const dbPath = process.argv[2] || path.join(ROOT, 'backend', 'cafe.db');
const d = new Database(dbPath, { readonly: true });
const { installTenantGuard, EXCLUDED_TABLES } = require(path.join(ROOT, 'backend', 'tenantGuard.js'));

const tables = d.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r => r.name);
const tenant = new Set(tables.filter(t => !EXCLUDED_TABLES.has(t) && d.prepare(`PRAGMA table_info("${t}")`).all().some(c => c.name === 'cafe_id')));

// Use an in-memory clone of the schema to run the real rewriter
const mem = new Database(':memory:');
for (const r of d.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND sql IS NOT NULL AND name NOT LIKE 'sqlite_%'").all()) {
  try { mem.exec(r.sql); } catch (_) { }
}
installTenantGuard(mem, () => 'townside', { getScopedCafeId: () => null });

const files = fs.readdirSync(path.join(ROOT, 'backend')).filter(f => f.endsWith('.js') && !/test|seed|migrate|setup_|inspect|find_|get_|list_|check_|clean|fix_|extract|group_|init_|add_|apply_|verify/i.test(f))
  .map(f => path.join(ROOT, 'backend', f)).concat([path.join(ROOT, 'backend', 'services', 'notificationService.js')]);
const re = /\.prepare\(\s*(`[\s\S]*?`|'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")/g;
let total = 0;
for (const f of files) {
  const src = fs.readFileSync(f, 'utf8');
  const hits = [];
  let m;
  while ((m = re.exec(src))) {
    const sql = m[1].slice(1, -1);
    if (!/^\s*(SELECT|UPDATE|DELETE)/i.test(sql) || /cafe_id/i.test(sql) || sql.includes('${')) continue;
    const t = [...sql.matchAll(/\b(?:FROM|UPDATE|JOIN|DELETE\s+FROM)\s+["`]?(\w+)/gi)].map(x => x[1]).filter(x => tenant.has(x));
    if (!t.length) continue;
    const rewritten = mem.__rewriteForTenant(sql);
    if (rewritten !== sql) continue; // guard covers it
    hits.push(`  ${src.slice(0, m.index).split('\n').length}: ${sql.replace(/\s+/g, ' ').trim().slice(0, 150)}`);
  }
  if (hits.length) { total += hits.length; console.log(`\n${path.relative(ROOT, f)} (${hits.length})\n${hits.join('\n')}`); }
}
console.log(`\nUncovered tenant queries: ${total}`);
