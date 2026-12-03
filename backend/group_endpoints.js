const fs = require('fs');

function extractEndpoints(filePath) {
  const content = fs.readFileSync(filePath, 'utf8');
  const endpoints = [];
  const regex = /(app|router)\.(get|post|put|patch|delete)\(\s*['"`]([^'"`]+)['"`]/g;
  let match;
  while ((match = regex.exec(content)) !== null) {
    endpoints.push({ method: match[2].toUpperCase(), path: match[3], file: filePath });
  }
  return endpoints;
}

const serverEndpoints = extractEndpoints('Menu/backend/server.js');
const themeEndpoints = extractEndpoints('Menu/backend/themeRoutes.js').map(e => ({
  ...e,
  path: '/api/theme' + (e.path === '/' ? '' : e.path)
}));

const all = [...serverEndpoints, ...themeEndpoints];

const groups = {};
for (const ep of all) {
  const parts = ep.path.split('/').filter(Boolean);
  let groupKey = parts.slice(0, 2).join('/');
  if (!groupKey) groupKey = 'root';
  if (!groups[groupKey]) groups[groupKey] = [];
  groups[groupKey].push(`${ep.method} ${ep.path}`);
}

console.log('ENDPOINT DOMAINS:');
for (const [k, eps] of Object.entries(groups)) {
  console.log(`\n### ${k} (${eps.length} endpoints):`);
  eps.forEach(e => console.log(`  - ${e}`));
}

