# CLAUDE.md — FoodFlow (first business: Townside Cafe)

Instructions for any Claude / AI coding session on this repository, on the owner's PC or in a
Claude Code cloud session started from the phone.

## What this is
FoodFlow is a multi-tenant restaurant/cafe platform. Townside Cafe (Bhatwan, Pathankot, Punjab)
is the first and primary business (`cafes.id = 'townside'`). Every other business must see only
its own data, name, logo, UPI ID and texts — never Townside's.

- Backend: Node.js ≥ 20, Express 5, SQLite (better-sqlite3, WAL), WebSocket `/ws` — `backend/server.js`
- Web POS + owner admin + Super Admin console: `admin/` (`index.html`, `admin.js`, `foodflow-ui.css|js`, `platform-console.js`)
- Customer QR app: `app/`; QR menu: `index.html`, `menu.js`, `Menu/`; landing page: `welcome/`
- Currency INR, timezone Asia/Kolkata. Owner's language: Hinglish is fine in chat; code and docs in English.

Read before changing anything: `docs/FOODFLOW_PROGRESS.md` (what is done, what is next),
`docs/FOODFLOW_FEATURE_INVENTORY.md`, `docs/MASTER_PROJECT_GUIDE.md`.

## Rules
1. Real business software: no fake live data, no invented reviews/ratings/customers, no demo numbers shown as real.
2. Never commit business data or secrets: `*.db`, backups, `.env`, WhatsApp sessions (`auth_info*/`),
   spreadsheets (`*.xlsx`, `*.csv`), ZIPs. `.gitignore` already covers these — keep it that way.
3. Tenant safety first: every query is scoped by `cafe_id` (see `backend/tenantGuard.js`); UI text,
   receipts, file names and defaults use the signed-in business's settings, never a Townside fallback.
4. Do not rebuild finished modules. Small, reviewed phases; one branch per phase; PR into `main`.
5. Every change keeps all suites green (`npm test`). Add a test for every bug you fix.
6. Ask the owner before anything that touches the live server, live database, payments or WhatsApp sending.

## Run
```bash
npm install            # in a cloud session: npm_config_nodedir=/opt/node22 npm install  (if node-gyp can't download headers)
npm run admin          # http://localhost:5000  (/admin/, /app/, /Menu/, /welcome)
```
Super Admin: `node scripts/create_super_admin.js --email <email> --name "<name>"`, then `/admin/platform-login.html`.
Environment variables: see `.env.example` (`AUTH_SECRET`, `NODE_ENV=production` on the server).

## Schema changes (Phase 1+)
New tables/columns/indexes go in a numbered file `backend/migrations/NNN_name.js` (rules in `backend/migrations/index.js`):
additive, idempotent, no `'townside'` fallback. The server applies pending migrations at start-up behind a verified full copy
(`<db folder>/backups/pre-migrate/`). Rehearse on a copy first: `node scripts/migrate.js dry-run --db <copy of cafe.db>`.
Roll back (server stopped): `node scripts/migrate.js restore --db <file> --from <pre-migrate copy> --yes`.

## Test
All test scripts copy `backend/cafe.db` to a temp file and start their own server on a spare port,
so the real database is never modified.
```bash
npm test               # all suites (auth, tenancy, security, SaaS, finance, E2E, console, cross-tenant, themes, phase 4a UI, 4b defaults, phase 5 billing, phase 6 branches)
npm run test:ui        # one suite; see package.json for the others
```
- Browser tests use Playwright. Where Playwright's Chromium cannot be downloaded (cloud sessions),
  point them at an installed Chrome: `CHROME_PATH=/usr/bin/google-chrome npm test`.
- **`backend/cafe.db` is not in git** (it holds real customer and sales data). Never commit it.
- Suites copy `test/fixtures/foodflow_fixture.db` (anonymised, committed) when it exists, else `backend/cafe.db`;
  `FOODFLOW_TEST_DB=<path>` overrides. Rebuild the fixture on the PC with `npm run build-test-db`
  (reads `backend/cafe.db` read-only, refuses to write if its leak check finds a real person).
- Screenshots for design review: `node scripts/shoot_ui.js [section ...]` (`THEME=dark` for dark mode) → `test-results/ui/`.

## Git workflow
- `main` = reviewed baseline. Work on a branch named after the phase, open a PR, the owner merges.
- Commit messages explain what changed for the business and how it was tested.
- The owner's PC copy lives in `D:\Townside Cafe\FoodFlow`; after a PR is merged, the PC copy pulls `main`.
