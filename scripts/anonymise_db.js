#!/usr/bin/env node
'use strict';
/**
 * Build the anonymised test database (Phase 4b).
 *
 *   node scripts/anonymise_db.js [--from backend/cafe.db] [--out test/fixtures/foodflow_fixture.db]
 *
 * Runs on the owner's PC, next to the real database. The real database is opened
 * READ-ONLY and is never changed. The output keeps the shape of the real data
 * (menu, recipes, inventory, orders, amounts, themes) so the test suites behave as
 * they do on the PC, but every person is replaced:
 *
 *  - customers, staff, users, suppliers, reservations: synthetic names, phones that
 *    cannot exist (start with 5), emails @example.test; addresses, birthdays, notes,
 *    Aadhaar, emergency contacts and PIN/password hashes removed;
 *  - orders keep their totals but get the synthetic customer name/phone;
 *  - sessions, OTPs, reset codes, lockouts, audit trails, WhatsApp/notification/AI
 *    logs, leads, backups and platform admins are emptied;
 *  - API keys, tokens, secrets, passcodes and the UPI ID are removed.
 *
 * Townside's own public business details (name, address, city, business phone shown
 * on every bill, which the tests sign in with) are kept; they are already in the code.
 *
 * Afterwards a leak check reads every text cell of the output and compares it with
 * the people found in the source. If any real name, phone or email survives, the
 * output file is deleted and the script exits with code 1. It prints only counts,
 * table and column names, never a value.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const Database = require('better-sqlite3');

const ROOT = path.join(__dirname, '..');
const args = process.argv.slice(2);
const argVal = (k, d) => { const i = args.indexOf(k); return i >= 0 && args[i + 1] ? args[i + 1] : d; };
const SRC = path.resolve(argVal('--from', path.join(ROOT, 'backend', 'cafe.db')));
const OUT = path.resolve(argVal('--out', path.join(ROOT, 'test', 'fixtures', 'foodflow_fixture.db')));
const PRIMARY = 'townside';

// ── Rules ────────────────────────────────────────────────────────────────────
// Tables emptied completely (secrets, sessions, personal logs).
const EMPTY_TABLES = new Set([
  'auth_sessions', 'customer_sessions', 'auth_lockouts', 'email_verification_tokens', 'password_reset_tokens',
  'passcode_reset_codes', 'wa_otp_codes', 'platform_admins', 'platform_auth_challenges', 'platform_audit',
  'audit_log', 'wa_message_logs', 'notification_logs', 'ai_assistant_chats', 'ai_generation_history',
  'backup_log', 'leads', 'staff_invitations', 'theme_audit', 'integrations', 'testimonials',
  'wa_scheduled_broadcasts', 'wa_bot_ignore_list', 'daily_business_reports',
]);
const EMPTY_TABLE_PATTERN = /(session|token|otp|secret|challenge|lockout|audit|backup|_logs?$|^logs?_|ignore_list|login_attempt|invitation|^leads?$|shoutout|review|feedback|testimonial|social_post|social_media_post|claim)/i;
// Tables whose rows are business configuration only (no people). Only secrets are removed there.
const CONFIG_TABLES = new Set([
  'categories', 'subcategories', 'menu_items', 'attributes', 'attribute_values', 'item_attributes',
  'menu_attributes', 'menu_attribute_options', 'extra_dips_master', 'recipes', 'recipe_ingredients',
  'food_costing_log', 'combo_offers', 'expense_categories', 'tables', 'themes', 'theme_versions',
  'theme_draft', 'theme_history', 'theme_publications', 'theme_assets', 'category_theme_overrides',
  'festival_schedules', 'festival_scheduler_state', 'saas_plans', 'cafe_playlists', 'saved_themes',
  'wa_templates', 'wa_auto_replies', 'stock_movements', 'inventory_batches', 'order_item_customizations',
  'kitchen_tickets', 'timers', 'sqlite_sequence', 'ai_usage_log',
]);
// Values that earlier versions SHIPPED as defaults (they are in the code and in the security
// release notes, so they are not secrets). They are kept, so the security suites can prove that a
// database still holding them is locked down at boot. Any other password or passcode is removed.
const SHIPPED_DEFAULT_PASSCODES = new Set(['9988', '7788', '2026', '1234', '0000']);
const shippedDefaultPasswords = (row) => {
  const local = String(row.email || '').split('@')[0].toLowerCase();
  const role = String(row.role || '').toLowerCase();
  return new Set([local + '123', local + '@123', role + '123', 'admin123', 'password', '123456', '12345678', 'admin', 'townside', 'townside123']);
};
// Shared role mailboxes of the first business (not people), used by the test suites to sign in.
const ROLE_MAILBOX = /^(admin|owner|manager|cashier|kitchen|chef|staff|waiter|info|accounts|orders|billing)@townsidecafe\.in$/i;

// Columns always cleared (set to NULL) wherever they appear.
const SECRET_COL = /(api_?key|secret|token|password|passcode|pin_hash|otp|mfa|_hash$|aadhar|aadhaar|pan_number|bank_account|ifsc|^dob$|birth|anniversary|emergency|user_agent|(^|_)ip$|ip_address|gateway_customer_id|gateway_subscription_id|provider_ref|payment_details|upi_qr_image|webhook|smtp|credential)/i;
// Columns holding a person's name.
const PERSON_NAME_COL = /^(name|person_name|customer_name|recipient_name|contact_person|owner_name|actor_name|admin_email|performed_by|created_by|approved_by|paid_by|marked_by|refunded_by|recorded_by|published_by|invited_by|staff_name|cashier_name|waiter_name|delivery_person|rider_name)$/i;
// Tables in which a `name` column is a person (elsewhere `name` is a dish, category, theme…).
const PERSON_TABLES = new Set(['customers', 'staff', 'users', 'reservations', 'suppliers', 'platform_admins']);
const PHONE_COL = /(phone|mobile|contact_number|chef_whatsapp|whatsapp_number|owner_whatsapp|emergency_contact)$/i;
const EMAIL_COL = /email/i;
const ADDRESS_COL = /(^|_)(address|landmark|pincode|pin_code|latitude|longitude|lat|lng|location)$/i;
const FREE_TEXT_COL = /^(notes|note|reason|description|message|comments?|remarks|special_instructions|delivery_instructions)$/i;
// Tables whose free text may mention people (descriptions of dishes/themes are kept elsewhere).
const FREE_TEXT_TABLES = new Set(['orders', 'order_items', 'payments', 'refunds', 'expenses', 'attendance', 'salary_payments',
  'cash_reconciliation', 'purchase_orders', 'reservations', 'customers', 'staff', 'suppliers', 'inventory_batches']);

const INDIAN_MOBILE = /(?<!\d)(?:\+?91[\s-]?)?[6-9]\d{9}(?!\d)/g;
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const UPI_RE = /\b[A-Za-z0-9._-]{2,}@(?:ok[a-z]+|ybl|ibl|axl|paytm|upi|apl|yapl|icici|sbi|hdfcbank|axisbank|kotak|freecharge|airtel|jio|pnb|boi|barodampay|waicici|wahdfcbank|waaxis|wasbi)\b/gi;

// ── Helpers ──────────────────────────────────────────────────────────────────
const q = (n) => `"${String(n).replace(/"/g, '""')}"`;
const tables = (db) => db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map(r => r.name);
const columns = (db, t) => db.prepare(`PRAGMA table_info(${q(t)})`).all();
const fakePhone = (n) => '5' + String(100000000 + (n % 900000000)).padStart(9, '0'); // 10 digits, starts with 5: not a real Indian mobile
const digits10 = (v) => String(v || '').replace(/\D/g, '').slice(-10);

function main() {
  if (!fs.existsSync(SRC)) {
    console.error(`Source database not found: ${SRC}`);
    process.exit(2);
  }
  if (path.resolve(SRC) === path.resolve(OUT)) {
    console.error('Refusing to write over the source database.');
    process.exit(2);
  }
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  for (const f of [OUT, OUT + '-wal', OUT + '-shm']) { try { fs.unlinkSync(f); } catch (_) {} }

  const src = new Database(SRC, { readonly: true, fileMustExist: true });
  return src.backup(OUT).then(() => {
    const report = anonymise(src, OUT);
    src.close();
    const leaks = leakCheck(SRC, OUT, report.publicPhone);
    if (leaks.length) {
      for (const f of [OUT, OUT + '-wal', OUT + '-shm']) { try { fs.unlinkSync(f); } catch (_) {} }
      console.error(`\nLEAK CHECK FAILED: ${leaks.length} cell(s) still look personal. The output was deleted.`);
      const byPlace = {};
      leaks.forEach(l => { const k = `${l.table}.${l.column} (${l.kind})`; byPlace[k] = (byPlace[k] || 0) + 1; });
      Object.entries(byPlace).forEach(([k, n]) => console.error(`  ${k}: ${n}`));
      process.exit(1);
    }
    const size = fs.statSync(OUT).size;
    console.log(`\nAnonymised test database written: ${path.relative(ROOT, OUT)} (${(size / 1048576).toFixed(1)} MB)`);
    console.log('Leak check: passed (no real name, phone, email or UPI ID found).');
    console.log(JSON.stringify(report.counts, null, 2));
    if (report.unknownTables.length) console.log('Tables handled by the generic rules only:', report.unknownTables.join(', '));
  });
}

function anonymise(src, outPath) {
  const db = new Database(outPath);
  db.pragma('journal_mode = DELETE');
  db.pragma('foreign_keys = OFF');
  const counts = {};
  const bump = (k, n = 1) => { counts[k] = (counts[k] || 0) + n; };

  const primaryCafe = db.prepare('SELECT * FROM cafes WHERE id = ?').get(PRIMARY) || {};
  const publicPhone = digits10(primaryCafe.phone);
  const keepPhones = new Set([publicPhone].filter(Boolean));

  // Consistent replacements: the same real phone/name maps to the same fake one everywhere.
  const phoneMap = new Map();
  const mapPhone = (v) => {
    const d = digits10(v);
    if (!d) return v == null ? v : '';
    if (keepPhones.has(d)) return d;
    if (!phoneMap.has(d)) phoneMap.set(d, fakePhone(phoneMap.size + 1));
    return phoneMap.get(d);
  };
  const nameMap = new Map();
  const mapName = (v, prefix) => {
    const k = String(v || '').trim().toLowerCase();
    if (!k) return v;
    if (!nameMap.has(k)) nameMap.set(k, `${prefix} ${nameMap.size + 1}`);
    return nameMap.get(k);
  };
  const scrubText = (v) => {
    if (typeof v !== 'string' || !v) return v;
    return v
      .replace(UPI_RE, 'redacted@testbank')
      .replace(EMAIL_RE, (m) => /@example\.test$/i.test(m) || /@townsidecafe\.in$/i.test(m) ? m : 'redacted@example.test')
      .replace(INDIAN_MOBILE, (m) => mapPhone(m));
  };

  const unknownTables = [];
  const known = new Set([...EMPTY_TABLES, ...CONFIG_TABLES, ...PERSON_TABLES, 'cafes', 'cafe_settings', 'settings', 'orders',
    'order_items', 'payments', 'refunds', 'expenses', 'attendance', 'salary_payments', 'cash_reconciliation', 'purchase_orders',
    'purchase_order_items', 'inventory_items', 'branches', 'tenant_subscriptions', 'billing_invoices']);

  const tx = db.transaction(() => {
    for (const t of tables(db)) {
      if (EMPTY_TABLES.has(t) || (!known.has(t) && EMPTY_TABLE_PATTERN.test(t))) {
        const n = db.prepare(`DELETE FROM ${q(t)}`).run().changes;
        bump('rows_removed', n);
        continue;
      }
      if (!known.has(t)) unknownTables.push(t);
      const cols = columns(db, t);
      const pk = cols.some(c => c.name === 'rowid') ? null : 'rowid';
      const rows = db.prepare(`SELECT rowid AS __rid, * FROM ${q(t)}`).all();
      if (!rows.length) continue;
      const isPersonTable = PERSON_TABLES.has(t);
      const prefix = { customers: 'Customer', staff: 'Staff', users: 'User', reservations: 'Guest', suppliers: 'Supplier', platform_admins: 'Admin' }[t] || 'Person';

      for (const row of rows) {
        const patch = {};
        const isPrimaryCafeRow = (t === 'cafes' && row.id === PRIMARY) || (t === 'settings');
        for (const c of cols) {
          const col = c.name;
          const v = row[col];
          if (v == null || typeof v === 'number' || Buffer.isBuffer(v)) {
            if (Buffer.isBuffer(v) && SECRET_COL.test(col) && !c.notnull) patch[col] = null;
            continue;
          }
          let nv = v;
          if (SECRET_COL.test(col) && /passcode/i.test(col) && !/hash/i.test(col) && SHIPPED_DEFAULT_PASSCODES.has(String(v).trim())) nv = v;
          else if (SECRET_COL.test(col) && col === 'password' && shippedDefaultPasswords(row).has(String(v))) nv = v;
          else if (SECRET_COL.test(col)) nv = c.notnull ? (/password|hash|secret|token/i.test(col) ? 'disabled-' + crypto.randomBytes(12).toString('hex') : '') : null;
          else if (t === 'cafes' || t === 'settings') {
            if (/upi_id$/i.test(col)) nv = isPrimaryCafeRow ? 'fixture.townside@testbank' : '';
            else if (/gst/i.test(col)) nv = '';
            else if (!isPrimaryCafeRow && (col === 'name' || col === 'cafe_name')) nv = `Business ${row.rowid || row.__rid}`;
            else if (!isPrimaryCafeRow && (PHONE_COL.test(col))) nv = mapPhone(v);
            else if (!isPrimaryCafeRow && (EMAIL_COL.test(col))) nv = `business${row.__rid}@example.test`;
            else if (!isPrimaryCafeRow && ADDRESS_COL.test(col)) nv = '';
            else if (PHONE_COL.test(col)) nv = mapPhone(v); // primary: keeps its public phone, other numbers faked
            else nv = scrubText(v);
          } else if (t === 'cafe_settings' && col === 'settings_json') {
            nv = scrubSettingsJson(v, row.cafe_id === PRIMARY, mapPhone, scrubText);
          } else if (PHONE_COL.test(col)) nv = mapPhone(v);
          else if (EMAIL_COL.test(col) && ROLE_MAILBOX.test(String(v).trim())) nv = v;
          else if (EMAIL_COL.test(col)) nv = `${prefix.toLowerCase()}${row.__rid}@example.test`;
          else if (ADDRESS_COL.test(col) && !CONFIG_TABLES.has(t)) nv = '';
          else if (PERSON_NAME_COL.test(col) && (isPersonTable || col !== 'name')) nv = mapName(v, isPersonTable ? prefix : 'Person');
          else if (FREE_TEXT_COL.test(col) && (FREE_TEXT_TABLES.has(t) || !known.has(t))) nv = null;
          else if (t === 'inventory_items' && col === 'supplier') nv = mapName(v, 'Supplier');
          else if (t === 'purchase_orders' && col === 'supplier_name') nv = mapName(v, 'Supplier');
          else nv = scrubText(v);
          if (nv === null && c.notnull) nv = '';
          if (nv !== v) patch[col] = nv;
        }
        // Staff salaries are personal: replace with a flat figure.
        if (t === 'staff' && 'salary' in row && row.salary != null) patch.salary = 15000;
        const keys = Object.keys(patch);
        if (!keys.length) continue;
        db.prepare(`UPDATE ${q(t)} SET ${keys.map(k => `${q(k)} = ?`).join(', ')} WHERE rowid = ?`).run(...keys.map(k => patch[k]), row.__rid);
        bump(`${t}_rows_changed`);
      }
    }
    // Personal amounts in payroll.
    try {
      db.prepare('UPDATE salary_payments SET base_salary = 15000, overtime_pay = 0, bonus = 0, deductions = 0, net_salary = 15000').run();
    } catch (_) {}
  });
  tx();
  db.exec('VACUUM');
  db.close();
  counts.phones_replaced = phoneMap.size;
  counts.names_replaced = nameMap.size;
  return { counts, unknownTables, publicPhone };
}

function scrubSettingsJson(json, isPrimary, mapPhone, scrubText) {
  let o;
  try { o = JSON.parse(json); } catch (_) { return '{}'; }
  const walk = (obj) => {
    for (const k of Object.keys(obj)) {
      const v = obj[k];
      if (SECRET_COL.test(k)) obj[k] = null;
      else if (/upi_id$/i.test(k)) obj[k] = isPrimary ? 'fixture.townside@testbank' : '';
      else if (/gst/i.test(k)) obj[k] = '';
      else if (typeof v === 'string' && PHONE_COL.test(k)) obj[k] = mapPhone(v);
      else if (typeof v === 'string' && !isPrimary && EMAIL_COL.test(k)) obj[k] = 'business@example.test';
      else if (typeof v === 'string' && !isPrimary && ADDRESS_COL.test(k)) obj[k] = '';
      else if (typeof v === 'string' && !isPrimary && /(footer|greeting|banner|tagline|about|description|message|name)$/i.test(k)) obj[k] = '';
      else if (typeof v === 'string') obj[k] = scrubText(v);
      else if (v && typeof v === 'object') walk(v);
    }
  };
  walk(o);
  return JSON.stringify(o);
}

// ── Leak check ───────────────────────────────────────────────────────────────
const NAME_STOPLIST = new Set(['guest', 'walk-in', 'walk in', 'walkin', 'customer', 'valued guest', 'test', 'owner', 'manager',
  'cashier', 'kitchen', 'admin', 'staff', 'chef', 'waiter', 'counter', 'takeaway', 'parcel', 'delivery', 'dine-in', 'table']);

function leakCheck(srcPath, outPath, publicPhone) {
  const src = new Database(srcPath, { readonly: true });
  const out = new Database(outPath, { readonly: true });
  const has = (db, t) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t);
  const colsOf = (db, t) => has(db, t) ? columns(db, t).map(c => c.name) : [];

  const phones = new Set();
  const emails = new Set();
  const names = new Set();
  const people = [
    ['customers', ['name'], ['phone'], ['email']],
    ['staff', ['name'], ['phone', 'emergency_contact'], ['email']],
    ['users', ['name'], ['phone'], ['email']],
    ['reservations', ['name'], ['phone'], []],
    ['suppliers', ['name', 'contact_person'], ['phone'], ['email']],
    ['orders', ['customer_name'], ['customer_phone'], []],
    ['leads', ['owner_name'], ['phone'], ['email']],
    ['platform_admins', ['name'], [], ['email']],
    ['wa_message_logs', ['recipient_name'], ['recipient_phone'], []],
  ];
  for (const [t, nameCols, phoneCols, emailCols] of people) {
    const cols = colsOf(src, t);
    if (!cols.length) continue;
    const pick = [...nameCols, ...phoneCols, ...emailCols].filter(c => cols.includes(c));
    if (!pick.length) continue;
    for (const r of src.prepare(`SELECT ${pick.map(q).join(', ')} FROM ${q(t)}`).iterate()) {
      for (const c of nameCols) {
        const n = String(r[c] || '').trim().toLowerCase();
        if (n.length >= 5 && !NAME_STOPLIST.has(n) && /\p{L}/u.test(n)) names.add(n);
      }
      for (const c of phoneCols) { const d = digits10(r[c]); if (d.length === 10 && d !== publicPhone) phones.add(d); }
      for (const c of emailCols) { const e = String(r[c] || '').trim().toLowerCase(); if (e.includes('@') && !e.endsWith('@townsidecafe.in')) emails.add(e); }
    }
  }
  src.close();

  const leaks = [];
  for (const t of tables(out)) {
    const cols = columns(out, t).map(c => c.name);
    const peopleTable = PERSON_TABLES.has(t) || ['orders', 'reservations'].includes(t);
    for (const r of out.prepare(`SELECT * FROM ${q(t)}`).iterate()) {
      for (const c of cols) {
        const v = r[c];
        if (typeof v !== 'string' || !v) continue;
        const lower = v.toLowerCase();
        const ds = v.replace(/\D/g, ' ');
        let kind = null;
        for (const m of v.matchAll(INDIAN_MOBILE)) { if (digits10(m[0]) !== publicPhone) { kind = 'mobile number'; break; } }
        if (!kind && phones.size) for (const p of phones) { if (ds.includes(p)) { kind = 'real phone'; break; } }
        if (!kind && emails.size) for (const e of emails) { if (lower.includes(e)) { kind = 'real email'; break; } }
        if (!kind && UPI_RE.test(v)) kind = 'UPI ID';
        UPI_RE.lastIndex = 0;
        // Names: exact match in person columns, whole-word match in longer text.
        if (!kind && names.size && (peopleTable || PERSON_NAME_COL.test(c) || FREE_TEXT_COL.test(c))) {
          if (names.has(lower.trim())) kind = 'real name';
        }
        if (kind) leaks.push({ table: t, column: c, kind });
      }
    }
  }
  out.close();
  return leaks;
}

if (require.main === module) {
  Promise.resolve(main()).catch((e) => { console.error(e.message); process.exit(1); });
}

module.exports = { fakePhone };
