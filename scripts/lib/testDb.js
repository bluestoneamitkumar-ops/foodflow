'use strict';
/**
 * Which database the test suites copy (Phase 4b).
 *
 * 1. FOODFLOW_TEST_DB, when set (e.g. FOODFLOW_TEST_DB=backend/cafe.db to test on a copy of the live data);
 * 2. test/fixtures/foodflow_fixture.db, the anonymised copy committed to git (cloud sessions use this);
 * 3. backend/cafe.db, the real database on the owner's PC (never committed).
 *
 * Every suite copies the chosen file to a temp file first, so the source is never modified.
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const FIXTURE = path.join(ROOT, 'test', 'fixtures', 'foodflow_fixture.db');
const LIVE = path.join(ROOT, 'backend', 'cafe.db');

function testDbSource() {
  const env = process.env.FOODFLOW_TEST_DB;
  const candidates = env ? [path.resolve(ROOT, env)] : [FIXTURE, LIVE];
  const found = candidates.find(p => fs.existsSync(p));
  if (!found) {
    console.error(`No test database found. Looked for: ${candidates.map(p => path.relative(ROOT, p)).join(', ')}.\n` +
      'Build the anonymised one on the PC with: node scripts/anonymise_db.js');
    process.exit(2);
  }
  if (!testDbSource.logged) {
    testDbSource.logged = true;
    console.log(`[test-db] using ${path.relative(ROOT, found)}`);
  }
  return found;
}

module.exports = { testDbSource, FIXTURE, LIVE };
