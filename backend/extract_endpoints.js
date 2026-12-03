const fs = require('fs');

function extractEndpoints(filePath) {
  const content = fs.readFileSync(filePath, 'utf8');
  const lines = content.split('\n');
  const endpoints = [];
  const regex = /(app|router)\.(get|post|put|patch|delete)\(\s*['"`]([^'"`]+)['"`]/g;
  
  let match;
  while ((match = regex.exec(content)) !== null) {
    endpoints.push({ method: match[2].toUpperCase(), path: match[3], file: filePath });
  }
  return endpoints;
}

const serverEndpoints = extractEndpoints('Menu/backend/server.js');
const themeEndpoints = extractEndpoints('Menu/backend/themeRoutes.js');

console.log('SERVER ENDPOINTS COUNT:', serverEndpoints.length);
console.log('THEME ENDPOINTS COUNT:', themeEndpoints.length);
console.log('TOTAL:', serverEndpoints.length + themeEndpoints.length);

const all = [...serverEndpoints, ...themeEndpoints];
console.log(JSON.stringify(all.slice(0, 30), null, 2));

