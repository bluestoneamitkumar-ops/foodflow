#!/usr/bin/env node
'use strict';

/**
 * Create a FoodFlow Platform Super Admin account.
 *
 *   node scripts/create_super_admin.js --email you@example.com --name "Your Name" [--db path/to/cafe.db]
 *
 * A strong random password is generated and printed ONCE. On first sign-in at /admin/platform-login.html
 * the account must enrol an authenticator app (TOTP) before any session is issued.
 * There is no HTTP endpoint that can create Super Admins.
 */

const path = require('path');

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : undefined;
}

const email = arg('email');
const name = arg('name') || 'Platform Admin';
const dbArg = arg('db');
if (!email) {
  console.error('Usage: node scripts/create_super_admin.js --email you@example.com --name "Your Name" [--db path]');
  process.exit(1);
}
if (dbArg) process.env.CAFE_DB_NAME = path.resolve(dbArg);

const Database = require('better-sqlite3');
const dbName = process.env.CAFE_DB_NAME || 'cafe.db';
const dbPath = path.isAbsolute(dbName) ? dbName : path.join(__dirname, '..', 'backend', dbName);
const db = new Database(dbPath);
const { createPlatformAdmin } = require('../backend/platform_admin');

try {
  const { email: created, password } = createPlatformAdmin(db, { email, name, password: process.env.SUPER_ADMIN_INITIAL_PASSWORD });
  console.log('Super Admin created.');
  console.log(`  Database : ${dbPath}`);
  console.log(`  Email    : ${created}`);
  if (!process.env.SUPER_ADMIN_INITIAL_PASSWORD) {
    console.log(`  Password : ${password}`);
    console.log('  Store this password in a password manager now. It is not shown again.');
  }
  console.log('  Next: sign in at /admin/platform-login.html and scan the QR code with an authenticator app.');
} catch (err) {
  console.error('Could not create Super Admin:', err.message);
  process.exit(1);
} finally {
  db.close();
}
