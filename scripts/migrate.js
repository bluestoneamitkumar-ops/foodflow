#!/usr/bin/env node
'use strict';

/**
 * FoodFlow — schema migration tool (Phase 1, task 1.1).
 *
 *   node scripts/migrate.js status   --db <file>
 *       Which numbered migrations are applied / pending. Opens the file read-only.
 *
 *   node scripts/migrate.js dry-run  --db <file> [--keep]
 *       Rehearsal on a COPY: copies <file> to a temp folder, starts the real server on the copy (WhatsApp off,
 *       billing job off, spare port) so every start-up step and every pending migration runs exactly as it would
 *       live, stops it, then compares the copy with the original table by table. The original is only read.
 *
 *   node scripts/migrate.js verify-backup --file <backup.db>
 *       Integrity check of a backup, and a row-by-row comparison with its .manifest.json when present.
 *
 *   node scripts/migrate.js restore  --db <file> --from <backup.db> --yes
 *       Roll back: STOP THE SERVER FIRST. Verifies the backup, keeps the current file as
 *       <file>.before-restore-<time>, writes the backup to a temp file, verifies it, then swaps it in.
 *
 * The live server applies pending migrations itself at start-up, behind a verified copy
 * (backend/migrations/index.js). Use dry-run on a copy before restarting the live server with new migrations.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const Database = require('better-sqlite3');
const mig = require('../backend/migrations');

const ROOT = path.resolve(__dirname, '..');

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
}
const flag = (name) => process.argv.includes(`--${name}`);
function die(msg) { console.error(`ERROR: ${msg}`); process.exit(2); }
function needFile(p, what) {
  if (!p) die(`--${what} <file> is required`);
  const abs = path.resolve(p);
  if (!fs.existsSync(abs)) die(`${abs} does not exist`);
  return abs;
}

function status() {
  const file = needFile(arg('db'), 'db');
  const db = new Database(file, { readonly: true, fileMustExist: true });
  const list = mig.loadMigrations();
  let applied = new Map();
  try { applied = new Map(db.prepare('SELECT id, applied_at, backup_file FROM schema_migrations').all().map(r => [r.id, r])); } catch (_) { }
  db.close();
  console.log(`Database: ${file}`);
  for (const m of list) {
    const a = applied.get(m.id);
    console.log(`${a ? 'applied ' : 'PENDING '} ${m.id}${a ? `  (${a.applied_at})` : ''}  ${m.description || ''}`);
  }
  const pending = list.filter(m => !applied.has(m.id)).length;
  console.log(`\n${list.length - pending} applied, ${pending} pending.`);
}

function verifyBackupFile(file) {
  const db = new Database(file, { readonly: true, fileMustExist: true });
  try {
    if (!mig.integrityOk(db)) return [`${file}: PRAGMA integrity_check failed`];
    const mf = `${file}.manifest.json`;
    if (!fs.existsSync(mf)) return [];
    const { tables } = JSON.parse(fs.readFileSync(mf, 'utf8'));
    const problems = [];
    for (const [t, m] of Object.entries(tables)) {
      const d = mig.tableDigest(db, t, m.columns);
      if (d.rows !== m.rows || d.digest !== m.digest) problems.push(`table ${t} does not match the manifest`);
    }
    return problems;
  } finally { db.close(); }
}

function verifyBackup() {
  const file = needFile(arg('file'), 'file');
  const problems = verifyBackupFile(file);
  if (problems.length) { console.error(problems.join('\n')); process.exit(1); }
  console.log(`OK: ${file} passes the integrity check${fs.existsSync(`${file}.manifest.json`) ? ' and matches its manifest' : ''}.`);
}

function get(port, p) {
  return new Promise((resolve) => {
    const r = http.get({ hostname: '127.0.0.1', port, path: p }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
    r.on('error', () => resolve(0));
    r.setTimeout(2000, () => { r.destroy(); resolve(0); });
  });
}

async function dryRun() {
  const file = needFile(arg('db'), 'db');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'foodflow-migrate-dry-'));
  const copy = path.join(dir, 'copy.db');
  const src = new Database(file, { readonly: true, fileMustExist: true });
  if (!mig.integrityOk(src)) die(`${file} fails PRAGMA integrity_check; not rehearsing on a damaged file`);
  await src.backup(copy);
  const before = mig.tableManifest(src);
  const pendingBefore = mig.pendingMigrations(new Database(copy, { readonly: true }), mig.loadMigrations()).map(m => m.id);
  src.close();
  console.log(`Original (read only): ${file}\nCopy: ${copy}\nPending migrations: ${pendingBefore.join(', ') || 'none'}`);

  const port = 5900 + Math.floor(Math.random() * 90);
  const child = spawn(process.execPath, [path.join(ROOT, 'backend', 'server.js')], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(port), CAFE_DB_NAME: copy, CAFE_DB_JOURNAL: 'MEMORY', WHATSAPP_DISABLE_AUTO_INIT: '1', BILLING_JOB_DISABLE: '1', TRUST_PROXY: '0' },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let logs = '';
  child.stdout.on('data', d => { logs += d; });
  child.stderr.on('data', d => { logs += d; });
  let up = false;
  for (let i = 0; i < 160 && child.exitCode === null; i++) {
    if (await get(port, '/api/health') === 200) { up = true; break; }
    await new Promise(r => setTimeout(r, 250));
  }
  child.kill('SIGTERM');
  await new Promise(r => setTimeout(r, 800));
  const logFile = path.join(dir, 'server.log');
  fs.writeFileSync(logFile, logs);
  if (!up) { console.error(`Server did not start on the copy. Log: ${logFile}\n${logs.split('\n').filter(l => /Migrations|ERROR|Error/.test(l)).join('\n')}`); process.exit(1); }

  const after = new Database(copy, { readonly: true });
  const applied = after.prepare('SELECT id FROM schema_migrations').all().map(r => r.id).filter(id => pendingBefore.includes(id));
  const problems = mig.verifyPreserved(after, before);
  const now = mig.tableManifest(after);
  const added = Object.keys(now).filter(t => !(t in before));
  after.close();

  console.log(`\nServer started on the copy and stopped. Log: ${logFile}`);
  console.log(`Migrations applied on the copy: ${applied.join(', ') || 'none'}`);
  console.log(`New tables: ${added.join(', ') || 'none'}`);
  console.log(`Existing tables: ${Object.keys(before).length}; rows before: ${Object.values(before).reduce((a, m) => a + m.rows, 0)}`);
  if (problems.length) {
    console.log(`\nTables whose existing rows differ after start-up (review each; start-up jobs may legitimately touch some, e.g. sessions):`);
    problems.forEach(p => console.log(`  - ${p}`));
  } else {
    console.log('Every existing table still has exactly the same rows (count + digest over its old columns).');
  }
  if (!flag('keep')) { fs.rmSync(dir, { recursive: true, force: true }); console.log('Copy deleted (pass --keep to keep it).'); }
  process.exit(applied.length === pendingBefore.length ? 0 : 1);
}

function restore() {
  const file = needFile(arg('db'), 'db');
  const from = needFile(arg('from'), 'from');
  if (!flag('yes')) die('restore replaces the database file: stop the server, then re-run with --yes');
  for (const side of ['-wal', '-shm']) {
    if (fs.existsSync(file + side) && fs.statSync(file + side).size > 0) {
      die(`${file + side} exists: the server still seems to be running. Stop it first.`);
    }
  }
  const problems = verifyBackupFile(from);
  if (problems.length) die(`backup is not usable:\n${problems.join('\n')}`);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const keep = `${file}.before-restore-${stamp}`;
  fs.copyFileSync(file, keep);
  const tmp = `${file}.restore-tmp`;
  fs.copyFileSync(from, tmp);
  const t = new Database(tmp, { readonly: true });
  const ok = mig.integrityOk(t);
  t.close();
  if (!ok) { fs.unlinkSync(tmp); die('the copied backup failed the integrity check; nothing was replaced'); }
  fs.renameSync(tmp, file);
  console.log(`Restored ${file} from ${from}.\nThe file it replaced is kept as ${keep}.`);
}

const cmd = process.argv[2];
const run = { status, 'dry-run': dryRun, 'verify-backup': verifyBackup, restore }[cmd];
if (!run) {
  console.log('Usage: node scripts/migrate.js status|dry-run|verify-backup|restore  (see the header of this file)');
  process.exit(cmd ? 2 : 0);
}
Promise.resolve(run()).catch((e) => { console.error(e.message || e); process.exit(1); });
