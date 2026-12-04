'use strict';

/**
 * FoodFlow — endpoint smoke crawl. Signs in as the Townside owner on a temporary DB copy and
 * calls every parameter-free GET endpoint, reporting server errors (5xx) and tenant-guard warnings.
 *
 *   node scripts/smoke_endpoints.js [--root <project dir>] [--json out.json]
 */

const fs = require('fs');
const { testDbSource } = require('./lib/testDb');
const path = require('path');
const os = require('os');
const http = require('http');
const { spawn } = require('child_process');
const Database = require('better-sqlite3');

const argv = process.argv.slice(2);
const opt = (n) => { const i = argv.indexOf(`--${n}`); return i > -1 ? argv[i + 1] : null; };
const ROOT = path.resolve(opt('root') || path.join(__dirname, '..'));
const DATA_ROOT = path.resolve(__dirname, '..');
const PORT = Number(opt('port') || 5094);
const BASE = `http://127.0.0.1:${PORT}`;
const TMP_DB = path.join(os.tmpdir(), `foodflow_smoke_${Date.now()}.db`);
const PIN = 'Smoke#Town-2026';

function req(method, p, token) {
  return new Promise((resolve) => {
    const u = new URL(BASE + p);
    const r = http.request({ hostname: u.hostname, port: u.port, path: u.pathname + u.search, method, headers: token ? { Authorization: `Bearer ${token}` } : {}, timeout: 20000 }, (res) => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => { const full = Buffer.concat(chunks).toString('utf8'); resolve({ status: res.statusCode, text: full.slice(0, 300), full }); });
    });
    r.on('timeout', () => { r.destroy(); resolve({ status: 0, text: 'timeout' }); });
    r.on('error', (e) => resolve({ status: 0, text: e.message }));
    r.end();
  });
}
function postJson(p, body) {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(body);
    const u = new URL(BASE + p);
    const r = http.request({ hostname: u.hostname, port: u.port, path: u.pathname, method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } }, (res) => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch (e) { reject(e); } });
    });
    r.on('error', reject);
    r.write(payload);
    r.end();
  });
}

function collectRoutes() {
  const files = ['server.js', 'auth_routes.js', 'saas_routes.js', 'customer_auth.js', 'upi_routes.js', 'liveBackup.js', 'platform_admin.js']
    .map(f => path.join(ROOT, 'backend', f)).filter(f => fs.existsSync(f));
  const set = new Set();
  for (const f of files) {
    const src = fs.readFileSync(f, 'utf8');
    for (const m of src.matchAll(/app\.get\(\s*['"`](\/api\/[^'"`]+)['"`]/g)) {
      if (!m[1].includes(':') && !/download|stream|export|qr-image|backup\/|\.zip|events$/.test(m[1])) set.add(m[1]);
    }
  }
  return [...set].sort();
}

async function main() {
  const src = new Database(testDbSource(), { readonly: true });
  await src.backup(TMP_DB);
  src.close();
  const asBeta = argv.includes('--beta');
  {
    const pre = new Database(TMP_DB);
    pre.prepare("UPDATE cafes SET manager_passcode = ? WHERE id = 'townside'").run(PIN);
    if (asBeta) pre.prepare("INSERT INTO cafes (id, slug, name, status, phone, manager_passcode) VALUES ('cafe-beta', 'cafe-beta', 'Cafe Beta', 'active', '9000000002', ?)").run(PIN);
    pre.close();
  }

  const child = spawn(process.execPath, [path.join(ROOT, 'backend', 'server.js')], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), CAFE_DB_NAME: TMP_DB, CAFE_DB_JOURNAL: 'MEMORY', WHATSAPP_DISABLE_AUTO_INIT: '1', TRUST_PROXY: '0' },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let logs = '';
  child.stdout.on('data', d => { logs += d; });
  child.stderr.on('data', d => { logs += d; });
  const results = [];
  try {
    for (let i = 0; i < 80; i++) { if ((await req('GET', '/api/public/cafe-info')).status === 200) break; await new Promise(r => setTimeout(r, 250)); }
    const login = await postJson('/api/auth/verify-master-passcode', { phone: asBeta ? '9000000002' : '7696639192', passcode: PIN });
    if (!login.token) throw new Error('login failed: ' + JSON.stringify(login).slice(0, 200));
    for (const p of collectRoutes()) {
      const r = await req('GET', p, login.token);
      // Another business must never see Townside's identifying data
      const leak = asBeta && r.status === 200 && /Townside|7696639192|okhdfcbank|Bhanguri/i.test(r.full || '') ? (r.full.match(/.{0,60}(Townside|7696639192|okhdfcbank|Bhanguri).{0,60}/i) || [''])[0] : undefined;
      results.push({ path: p, status: r.status, body: r.status >= 500 || r.status === 0 ? r.text : undefined, leak });
    }
  } finally {
    child.kill();
    await new Promise(r => setTimeout(r, 800));
    try { fs.unlinkSync(TMP_DB); } catch (_) { }
  }
  const errors = results.filter(r => r.status >= 500 || r.status === 0);
  const leaks = results.filter(r => r.leak);
  const guardWarnings = [...new Set((logs.match(/\[tenantGuard\][^\n]*/g) || []))];
  const out = { root: ROOT, total: results.length, byStatus: results.reduce((a, r) => (a[r.status] = (a[r.status] || 0) + 1, a), {}), errors, guardWarnings, results };
  if (opt('json')) fs.writeFileSync(opt('json'), JSON.stringify(out, null, 2));
  console.log(`Smoke crawl of ${results.length} GET endpoints:`, JSON.stringify(out.byStatus));
  for (const e of errors) console.log(`  5xx ${e.status} ${e.path} :: ${e.body}`);
  for (const w of guardWarnings) console.log('  ' + w);
  for (const l of leaks) console.log(`  LEAK ${l.path} :: ${l.leak}`);
  process.exit(errors.length ? 1 : 0);
}
main().catch(e => { console.error(e); process.exit(1); });
