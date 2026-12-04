'use strict';

/**
 * FoodFlow — Phase 4b: neutral defaults for new businesses, WhatsApp/AI text from each
 * business's own menu, Townside unchanged.
 * Runs the server on a temporary COPY of the test database (scripts/lib/testDb.js).
 *
 *   node scripts/test_phase4b_defaults.js
 */

const assert = require('assert');
const { testDbSource } = require('./lib/testDb');
const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const { spawn } = require('child_process');
const Database = require('better-sqlite3');

const ROOT = path.resolve(__dirname, '..');
const PORT = 5097;
const BASE = `http://127.0.0.1:${PORT}`;
const TMP_DB = path.join(os.tmpdir(), `foodflow_phase4b_test_${Date.now()}.db`);
const tenantDefaults = require(path.join(ROOT, 'backend', 'tenantDefaults.js'));
const businessProfile = require(path.join(ROOT, 'backend', 'businessProfile.js'));

const GAMMA_ID = 'cafe-gamma';
const GAMMA_PHONE = '9000000003';
const GAMMA_PIN = 'Gamma#Phase4b-3';
// Townside's own branding and details. The townsidecafe.in menu DOMAIN is a known, separate item
// (menu links), so it is not counted here.
const TOWNSIDE_MARKERS = /Townside(?!cafe\.in)|Bhatwan|Bhanguri|Dalhousie|Pathankot|Nalloh|7696639192|okhdfcbank|Sip · Bite · Vibe|Kulhad/i;

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`✅ PASS: ${name}`); }
  catch (err) { failed++; console.error(`❌ FAIL: ${name}\n   -> ${err.message}`); }
}
function req(method, urlPath, { headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(BASE + urlPath);
    const opts = { hostname: u.hostname, port: u.port, path: u.pathname + u.search, method, headers: { ...headers } };
    let payload = null;
    if (body) { payload = JSON.stringify(body); opts.headers['Content-Type'] = 'application/json'; opts.headers['Content-Length'] = Buffer.byteLength(payload); }
    const r = http.request(opts, (res) => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null; try { json = JSON.parse(text); } catch (_) { }
        resolve({ status: res.statusCode, text, json });
      });
    });
    r.on('error', reject);
    if (payload) r.write(payload);
    r.end();
  });
}
const auth = (t) => ({ Authorization: `Bearer ${t}` });
const noMarkers = (text, where) => {
  const m = String(text).match(TOWNSIDE_MARKERS);
  assert(!m, `${where} shows Townside text: "${m && m[0]}"`);
};

async function unitTests() {
  await test('Neutral defaults: other businesses get no Townside logo, tagline or food type', async () => {
    assert.strictEqual(tenantDefaults.resolveLogo('cafe-x', '', null), '');
    assert.strictEqual(tenantDefaults.resolveLogo('cafe-x', '/logo.png'), '', 'legacy /logo.png must read as "no logo"');
    assert.strictEqual(tenantDefaults.resolveTagline('cafe-x', 'Sip · Bite · Vibe'), '');
    assert.strictEqual(tenantDefaults.resolveFoodType('cafe-x', ''), '');
    assert.strictEqual(tenantDefaults.resolveLogo('cafe-x', '/uploads/x.png'), '/uploads/x.png');
    assert.strictEqual(tenantDefaults.resolveTagline('cafe-x', 'Momos & more'), 'Momos & more');
    // Townside keeps its own values as its fallback.
    assert.strictEqual(tenantDefaults.resolveLogo('townside', ''), '/logo.png');
    assert.strictEqual(tenantDefaults.resolveTagline('townside', ''), 'Sip · Bite · Vibe');
    assert.strictEqual(tenantDefaults.resolveFoodType('townside', ''), '100% Pure Vegetarian');
    const uri = tenantDefaults.initialsLogoDataUri('Himalayan Momo House', '#123456');
    assert(uri.startsWith('data:image/svg+xml;base64,'));
    assert(Buffer.from(uri.split(',')[1], 'base64').toString().includes('>HM<'));
  });

  await test('Message placeholders: empty facts are left out, never invented', async () => {
    const profile = { name: 'Gamma Kitchen', address: '', menuUrl: 'https://example.test/m', reviewUrl: '', currency: '₹',
      categories: [{ name: 'Momos', icon: '🥟' }], items: [], offers: [] };
    const out = businessProfile.renderPlaceholders('Hi {name} from *{cafe}*\n📍 {address}\n{menu_highlights}\n{offers}\n👉 {menu}', profile, { customerName: 'Asha' });
    assert.strictEqual(out, 'Hi Asha from *Gamma Kitchen*\n🥟 Momos\n👉 https://example.test/m');
    const kept = businessProfile.renderPlaceholders('Hi {name}, see {menu}', profile, { keepName: true });
    assert.strictEqual(kept, 'Hi {name}, see https://example.test/m');
    for (const r of [...businessProfile.defaultAutoReplies(), ...businessProfile.defaultTemplates()]) {
      noMarkers(r.response || r.body, 'starter message');
      assert(!/pure veg/i.test(r.response || r.body), 'starter message assumes Pure Veg');
      assert(!/\b(?:code|flat)\b.*\d+%/i.test(r.response || r.body), 'starter message invents a discount');
    }
  });

  await test('AI diet rule follows the business: pure veg only when it says so and its menu agrees', async () => {
    const base = { categories: [], items: [], offers: [] };
    assert(/Pure Vegetarian/.test(businessProfile.dietRule({ ...base, pureVeg: true })));
    assert(!/Vegetarian/.test(businessProfile.dietRule({ ...base, pureVeg: false })));
    assert(tenantDefaults.isPureVeg('100% Pure Vegetarian'));
    assert(!tenantDefaults.isPureVeg('Veg & Non-Veg'));
    assert(!tenantDefaults.isPureVeg(''));
  });
}

async function main() {
  await unitTests();

  const src = new Database(testDbSource(), { readonly: true });
  await src.backup(TMP_DB);
  src.close();

  // Townside's stored branding, read before the server starts: it must come back unchanged.
  let townExpected;
  {
    const pre = new Database(TMP_DB);
    const s = pre.prepare('SELECT * FROM settings WHERE id = 1').get() || {};
    townExpected = { cafe_name: s.cafe_name, tagline: s.cafe_tagline, food_type: s.cafe_food_type, logo: s.cafe_logo };
    // A business created BEFORE Phase 4b: it was given Townside's logo and tagline by the old defaults.
    pre.prepare(`INSERT INTO cafes (id, slug, name, tagline, food_type, logo, status, phone, city, manager_passcode)
      VALUES (?, ?, 'Gamma Momo Kitchen', 'Sip · Bite · Vibe', 'Veg & Non-Veg', '/logo.png', 'active', ?, 'Shimla', ?)`)
      .run(GAMMA_ID, GAMMA_ID, GAMMA_PHONE, GAMMA_PIN);
    const catCols = pre.prepare('PRAGMA table_info(categories)').all().map(c => c.name);
    const slugBase = 'gamma_' + Date.now();
    const insCat = pre.prepare(`INSERT INTO categories (cafe_id, name, slug, icon, active, sort_order) VALUES (?, ?, ?, ?, 1, ?)`);
    const momos = insCat.run(GAMMA_ID, 'Momos', slugBase + '_momos', '🥟', 1).lastInsertRowid;
    const thukpa = insCat.run(GAMMA_ID, 'Thukpa Bowls', slugBase + '_thukpa', '🍜', 2).lastInsertRowid;
    void catCols;
    const insItem = pre.prepare(`INSERT INTO menu_items (cafe_id, category_id, name, price, cost, veg, available, featured) VALUES (?, ?, ?, ?, ?, ?, 1, ?)`);
    insItem.run(GAMMA_ID, momos, 'Chicken Steam Momos', 140, 50, 0, 1);
    insItem.run(GAMMA_ID, momos, 'Veg Steam Momos', 110, 35, 1, 0);
    insItem.run(GAMMA_ID, thukpa, 'Veg Thukpa', 160, 55, 1, 0);
    // Starter auto-replies as a new business gets them.
    const hasAr = pre.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='wa_auto_replies'").get();
    if (hasAr) {
      const ins = pre.prepare('INSERT INTO wa_auto_replies (cafe_id, keyword, response, match_type, is_active) VALUES (?, ?, ?, ?, 1)');
      businessProfile.defaultAutoReplies().forEach(r => ins.run(GAMMA_ID, r.keyword, r.response, r.match_type));
    }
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

  try {
    for (let i = 0; i < 120; i++) {
      try { if ((await req('GET', '/api/public/cafe-info')).status === 200) break; } catch (_) { }
      await new Promise(r => setTimeout(r, 250));
    }
    const lg = await req('POST', '/api/auth/verify-master-passcode', { body: { phone: GAMMA_PHONE, passcode: GAMMA_PIN } });
    assert.strictEqual(lg.status, 200, 'Gamma login: ' + lg.text);
    const gammaTok = lg.json.token;

    await test('A newly registered business gets neutral branding and its own starter WhatsApp replies', async () => {
      const r = await req('POST', '/api/auth/register-restaurant', {
        body: { restaurant_name: 'Neutral Noodle Bar', owner_name: 'Test Owner', email: `owner.${Date.now()}@example.test`,
          password: 'StrongPassword#2026', country_code: 'IN', currency_code: 'INR', currency_symbol: '₹', timezone: 'Asia/Kolkata', city: 'Pune' }
      });
      assert.strictEqual(r.status, 201, r.text.slice(0, 300));
      const tok = r.json.token;
      const id = r.json.cafe.id;
      const s = await req('GET', '/api/settings', { headers: auth(tok) });
      assert.strictEqual(s.status, 200, s.text.slice(0, 200));
      assert.strictEqual(s.json.cafe_name, 'Neutral Noodle Bar');
      assert.strictEqual(s.json.cafe_tagline, '', 'tagline should be empty, got ' + s.json.cafe_tagline);
      assert.strictEqual(s.json.cafe_food_type, '', 'food type should be empty, got ' + s.json.cafe_food_type);
      assert.strictEqual(s.json.cafe_logo, '', 'logo should be empty, got ' + s.json.cafe_logo);
      assert(String(s.json.cafe_logo_fallback || '').startsWith('data:image/svg+xml'), 'initials badge missing');
      noMarkers(JSON.stringify({ ...s.json, whatsapp_menu_url: '' }), 'new business settings');
      const pub = await req('GET', `/api/public/cafe-info?cafe=${encodeURIComponent(id)}`);
      assert.strictEqual(pub.status, 200);
      assert.strictEqual(pub.json.cafe_logo, '');
      noMarkers(pub.text, 'new business public info');
      const ar = await req('GET', '/api/whatsapp-gateway/auto-replies', { headers: auth(tok) });
      assert.strictEqual(ar.status, 200, ar.text.slice(0, 200));
      assert(ar.json.length >= 3, 'starter auto-replies missing');
      noMarkers(ar.text, 'new business auto-replies');
      assert(!/pure veg/i.test(ar.text), 'auto-replies assume Pure Veg');
      const tp = await req('GET', '/api/whatsapp-gateway/templates', { headers: auth(tok) });
      assert.strictEqual(tp.status, 200);
      assert(tp.json.length >= 1, 'starter templates missing');
      noMarkers(tp.text, 'new business templates');
    });

    await test('A business created before Phase 4b stops showing Townside\'s logo and tagline; its own food type stays', async () => {
      const pub = await req('GET', `/api/public/cafe-info?cafe=${GAMMA_ID}`);
      assert.strictEqual(pub.status, 200);
      assert.strictEqual(pub.json.cafe_logo, '');
      assert.strictEqual(pub.json.cafe_tagline, '');
      assert.strictEqual(pub.json.cafe_food_type, 'Veg & Non-Veg');
      const list = await req('GET', '/api/cafes');
      const g = (list.json || []).find(c => c.id === GAMMA_ID);
      assert(g, 'gamma missing from directory');
      assert.strictEqual(g.logo, '');
      assert(String(g.logo_fallback || '').startsWith('data:image/svg+xml'));
      const s = await req('GET', '/api/settings', { headers: auth(gammaTok) });
      assert.strictEqual(s.json.cafe_logo, '');
      assert.strictEqual(s.json.cafe_tagline, '');
    });

    await test('Townside\'s name, tagline, food type and logo are unchanged', async () => {
      const pub = await req('GET', '/api/public/cafe-info');
      assert.strictEqual(pub.status, 200);
      assert.strictEqual(pub.json.cafe_name, townExpected.cafe_name || pub.json.cafe_name);
      assert.strictEqual(pub.json.cafe_tagline, townExpected.tagline || 'Sip · Bite · Vibe');
      assert.strictEqual(pub.json.cafe_food_type, townExpected.food_type || '100% Pure Vegetarian');
      assert.strictEqual(pub.json.cafe_logo, townExpected.logo || '/logo.png');
    });

    await test('WhatsApp auto-replies are built from the business\'s own menu, link and details', async () => {
      const db = new Database(TMP_DB, { readonly: true });
      try {
        const settings = { cafe_name: 'Gamma Momo Kitchen', whatsapp_menu_url: `${BASE}/Menu/?cafe=${GAMMA_ID}` };
        const profile = businessProfile.buildBusinessProfile(db, GAMMA_ID, settings);
        assert.deepStrictEqual(profile.categories.map(c => c.name), ['Momos', 'Thukpa Bowls']);
        assert.strictEqual(profile.pureVeg, false);
        const rules = db.prepare('SELECT keyword, response FROM wa_auto_replies WHERE cafe_id = ?').all(GAMMA_ID);
        const menuRule = rules.find(r => r.keyword === 'menu');
        assert(menuRule, 'menu auto-reply missing');
        const reply = businessProfile.renderPlaceholders(menuRule.response, profile, { customerName: 'Asha' });
        assert(reply.includes('Gamma Momo Kitchen') && reply.includes('🥟 Momos') && reply.includes('🍜 Thukpa Bowls'), reply);
        assert(reply.includes(`?cafe=${GAMMA_ID}`), 'menu link is not this business\'s');
        noMarkers(reply, 'Gamma menu auto-reply');
        const hiRule = rules.find(r => r.keyword === 'hi');
        const hi = businessProfile.renderPlaceholders(hiRule.response, profile, { customerName: 'Asha' });
        assert(!hi.includes('📍'), 'address line should be left out when no address is set');
        const offerRule = rules.find(r => r.keyword === 'offer');
        const off = businessProfile.renderPlaceholders(offerRule.response, profile, {});
        assert(!/\d+%|code:/i.test(off), 'offers reply invents a discount: ' + off);
      } finally { db.close(); }
    });

    await test('AI prompts describe the business\'s own menu and food type, not Townside\'s', async () => {
      const p = await req('GET', '/api/ai/master-combos-prompt', { headers: auth(gammaTok) });
      assert.strictEqual(p.status, 200, p.text.slice(0, 200));
      const prompt = p.json.prompt;
      assert(prompt.includes('Chicken Steam Momos'), 'own dishes missing from the prompt');
      assert(prompt.includes('Gamma Momo Kitchen'));
      assert(!/Pure Vegetarian/i.test(prompt), 'non-veg business told to stay Pure Vegetarian');
      assert(!/Veggie Burger|Kulhad/i.test(prompt), 'prompt still uses Townside example dishes');
      noMarkers(prompt, 'combo prompt');
      const t = await req('POST', '/api/whatsapp-gateway/generate-ai-template', { headers: auth(gammaTok), body: { rough_notes: 'Weekend 10% off on momos', category: 'offer', tone: 'Warm' } });
      assert.strictEqual(t.status, 200, t.text.slice(0, 200));
      const body = JSON.stringify(t.json);
      noMarkers(body, 'AI WhatsApp template');
      assert(!/Pure Vegetarian/i.test(body), 'template says Pure Vegetarian for a non-veg business');
      assert(!/TOWNSIDE/.test(body), 'Townside promo code');
    });

    await test('Bills and receipts of another business carry no Townside text', async () => {
      const s = await req('GET', '/api/settings', { headers: auth(gammaTok) });
      noMarkers(JSON.stringify({ ...s.json, whatsapp_menu_url: '' }), 'Gamma settings');
      const th = await req('GET', `/api/public/theme?cafe=${GAMMA_ID}`);
      assert.strictEqual(th.status, 200, th.text.slice(0, 200));
      noMarkers(th.text.replace(/https?:\/\/[^"]*townsidecafe\.in[^"]*/g, ''), 'Gamma public theme');
    });
  } finally {
    child.kill();
    await new Promise(r => setTimeout(r, 400));
    for (const f of [TMP_DB, TMP_DB + '-wal', TMP_DB + '-shm']) { try { fs.unlinkSync(f); } catch (_) { } }
  }

  console.log(`\nPhase 4b Defaults Result: ${passed} passed, ${failed} failed`);
  if (failed) {
    if (process.env.SHOW_SERVER_LOGS) console.log(logs.slice(-4000));
    process.exit(1);
  }
}

main().catch((e) => { console.error('Fatal:', e); process.exit(1); });
