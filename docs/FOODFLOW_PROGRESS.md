# FoodFlow — Development Progress

Working copy on the PC: `D:\Townside Cafe\FoodFlow` (moved there from `D:\FoodFlow`).
GitHub (private): `bluestoneamitkumar-ops/foodflow` — each phase is a branch + pull request into `main`.
Read-only backups: `D:\Townside Cafe\FoodFlow_backups`. Rules for AI sessions: `CLAUDE.md`.

## Branches

| Branch | Content |
|---|---|
| `main` | Unmodified master ZIP 2026-12-02 (baseline) |
| `review/ai-session-2026-12-03` | Snapshot of the unreviewed AI changes made on 2026-12-03, kept for comparison |
| `phase1-security` | Phase 1 security (release built from here) |
| `phase2-tenancy` | Phase 2 tenant-safe data |
| `phase3-console` | Phase 3 Super Admin console + Owner dashboard, Phase 4a redesign + themes |
| `phase4a-ui-polish` | Phase 4a finished: dark theme, receipts/print, welcome page, console on phone |
| `phase4b-tenant-defaults` | Phase 4b: neutral defaults for new businesses, anonymised test database |
| `phase5-subscriptions-billing` | Phase 5: subscriptions, Razorpay test-mode payments, trial/plan expiry, invoices |
| `phase6-branches` | Phase 6: branches end-to-end (POS, QR, kitchen, tables, expenses, stock + transfers, reports per branch) |

## Phase 0 — Baseline (done, 2026-12-03)
- Extracted the master ZIP (SHA-256 `72384C05…2E7D`) to `D:\FoodFlow`; read-only copies of ZIP and DB in `D:\FoodFlow_backups`.
- Git baseline excludes databases, backups, WhatsApp sessions, `.env`, ZIPs and business spreadsheets.
- Reproduced on a DB copy: public DB download, unauthenticated APIs, phone+passcode Super Admin.

## Phase 1 — Security (done, 2026-12-03)
- Adopted the 2026-12-03 security/tenant layer after review (it had kept the phone-based Super Admin and default credentials).
- Separate Super Admin with MFA, default credential removal, lockout, session revocation, WhatsApp linking lock-down (see `FOODFLOW_FEATURE_INVENTORY.md` §3).
- Test suites: auth 18/18, security 13/13, SaaS 10/10, finance 11/11, browser E2E 9/9.

## Going live with Phase 1 for Townside (needs your approval)
1. Set `AUTH_SECRET` (64 hex chars) and `NODE_ENV=production` on the server.
2. Back up the live database, then deploy.
3. `node scripts/create_super_admin.js --email <you> --name "<name>"` on the server; sign in at `/admin/platform-login.html` and scan the QR with an authenticator app.
4. Every existing session is signed out once. Passcode `9988` stops working: sign in with WhatsApp OTP (or set a new passcode from the Super Admin console) and choose a new passcode of 6+ characters.
5. Legacy `users` accounts with default passwords stay disabled until reset.

## Next phases
2. Tenant data model: scope the remaining tables and shared settings row, remove hardcoded Townside phone/UPI fallbacks, per-tenant backup/restore.
3. Identity: one staff/user model, owner email login + optional MFA, HttpOnly cookie sessions.
4. Super Admin console and Business Owner dashboard UI (tenants, plans, usage, lockouts, audit).
5. Subscriptions & billing with Razorpay/Stripe test mode; trial expiry jobs.
6. Branches end-to-end (POS, inventory, reports per branch).
7. PostgreSQL data-access layer and tested migration of Townside data.
8. UI/UX refresh (FoodFlow branding, navigation, responsive), PWA hardening.

## Phase 2 — Tenant-safe data (in progress, branch `phase2-tenancy`)
- Database tenant guard (`backend/tenantGuard.js`): INSERTs without cafe_id are stamped with the request's business; simple SELECT/UPDATE/DELETE are limited to it. 106 GET endpoints return identical status codes before and after.
- Fixed money-routing bugs: new businesses inherited Townside's UPI ID (column default); public callers could inject any UPI ID into a business's payment QR; receipts/slips fell back to Townside's UPI and phone.
- AI prompts, receipts, customer app and labels use each business's own name; a business's own QR link opens only that business (white-label).
- Tests: tenancy 8/8, second-business browser walkthrough 7/7, plus all earlier suites.
- Known, not yet fixed: built-in menu section labels say "Townside …"; theme presets are a shared library; menu links use the townsidecafe.in domain; global UNIQUE keys on `menu_attributes.code`, `whatsapp_templates.template_key`, `ai_usage_log`; seeded customer testimonials in Townside's data look like real reviews (owner should review).

## Phase 3 — Super Admin console + Owner dashboard (done, branch `phase3-console`)
- **Super Admin console** (Master Portal → top panel): every business with status, plan, trial days left, today/30-day sales, menu/staff/branch counts, last order. KPIs: businesses, trials, paying + MRR (complimentary plans such as Townside's are not counted as revenue), platform sales.
  - Suspend / reactivate / archive a business (reason required; staff are signed out and its QR menu closes; nothing is deleted). Townside cannot be suspended or archived.
  - Extend a free trial (1–90 days).
  - Locked accounts tab with Unlock; Platform audit tab.
- **"Delete business" now archives** instead of deleting the row (old behaviour orphaned all its orders and customers).
- **Separate platform audit trail** (`platform_audit`): Super Admin sign-ins and actions no longer get written into Townside's own audit log.
- **Owner dashboard** (Dashboard → Business overview): today's sales vs yesterday, orders, open/unpaid, average bill, 7-day chart, best sellers, branch split, low stock, plan/trial status and a setup checklist. Kitchen/cashier roles cannot open it.
- Passcode `7788` (old default in a settings migration) treated as a default/weak passcode; UI hints removed.
- APIs: `GET /api/platform/overview`, `POST /api/platform/cafes/:id/status`, `POST /api/platform/cafes/:id/extend-trial`, `GET /api/platform/audit`, `GET /api/owner/overview` (`backend/platform_console.js`; UI `admin/platform-console.js`).
- Tests: console/dashboard API 9/9, console browser walkthrough 6/6 (desktop + phone), and all earlier suites rerun: auth 18/18, tenancy 8/8, security 13/13, SaaS 10/10, finance 11/11, Townside E2E 9/9, second business E2E 7/7, smoke crawl 0 new 5xx.

## Phase 4a — Multi-tenant proof + professional redesign (branch `phase3-console`, 2026-12-03)
- **Cross-tenant attack test over every API** (`scripts/test_cross_tenant_all_apis.js`): signs in as a second business and calls all 373 `/api` routes with real Townside ids and hostile bodies, fingerprints every Townside table before/after, scans every GET for Townside markers. It found 3 real leaks (resend-verification matched a Townside user row by session id; shared festival themes exposed Townside ownership/branding; mail subject said Townside) — all fixed; now 0 findings. The public business directory (`/api/cafes`) is intentionally public.
- **Professional redesign, same features**: `admin/foodflow-ui.css|js` (sidebar with line icons, tidy top bar, cards/tables/forms/buttons/modals, POS, mobile) and `app/foodflow-app.css` (customer QR app). Light by default, dark still available. Each business's own theme colour becomes its brand colour in both the portal and the customer app (`--ff-brand`).
- Bug found by the redesign work: role-hidden menu items must keep inline `display:none` (guarded by a browser test: business owner never sees the Master Portal item).
- Bug fixed: Reports "Qty sold" showed `undefined` (API sends `qty`).
- Themes engine (calendar/festival auto themes, owner look settings, per-business isolation): suite 10/10.

## Phase 4a — finished (branch `phase4a-ui-polish`, 2026-12-04)
- **Receipts / print**: bills of other businesses no longer print Townside's greeting, `@townsidecafe`, "100% Pure Vegetarian Cafe" or the default Townside logo; footer = the business's own *Bill / receipt footer note*; GST label shows the real rate; thermal print fits 58/80 mm rolls in pure black.
- **Settings form** no longer pre-fills Townside's name/address/email/footer for a business with empty fields (saving used to copy them).
- Print title, shared/downloaded slip names, audit/directory CSV names and the UPI standee use the business's own name.
- **Dark theme**: readable badges, dark form controls, profit/loss colours.
- **Reports**: `-₹53,513.95` (was `₹-53,513.95`); honest labels — food cost is an estimate (35% of sales), salaries are monthly.
- Settings tabs scroll instead of clipping; header buttons and the top-bar business switcher never clipped.
- **Phone**: toasts above the bottom navigation; Super Admin console KPIs in two columns, one card per business, scrolling tabs.
- **Welcome page**: removed invented guest reviews and the "4.9 Rated" claim, removed a customer's name from the WhatsApp mock; sections can no longer stay invisible.
- Tests: new `scripts/test_phase4a_ui.js` 8/8; all earlier suites rerun: auth 18/18, tenancy 8/8, security 13/13, SaaS 10/10, finance 11/11, Townside E2E 9/9, second business E2E 7/7, console 9/9, console E2E 6/6, themes 10/10, cross-tenant all APIs 0 findings, smoke crawl no 5xx.
- Still Townside-specific on the server (next tenancy pass): new businesses default to `/logo.png`, tagline "Sip · Bite · Vibe" and "100% Pure Vegetarian" in `backend/server.js` / `database.js` / `auth_routes.js`; WhatsApp auto-reply texts and AI prompt describe Townside's menu; welcome page `/` is Townside's own site.

## Phase 4b — Neutral defaults for new businesses + anonymised test database (branch `phase4b-tenant-defaults`, 2026-12-04)
- **New businesses get neutral branding**: no logo (an initials badge is shown), empty tagline and food type, from one module (`backend/tenantDefaults.js`). Businesses created earlier that still carry Townside's `/logo.png` or "Sip · Bite · Vibe" stop showing them. Townside keeps its own values as its fallback; nothing is written to its row.
- Receipts/bill SVG/slips: no Townside tagline, address or "Pathankot" for other businesses; the WhatsApp bill message thanks the business by its own name (it said "Townside Cafe" for everyone).
- **WhatsApp**: new businesses get starter auto-replies and templates with placeholders (`{cafe}`, `{menu}`, `{menu_highlights}`, `{offers}`, `{address}`, `{review_link}`) filled from their own live menu, offers and settings when sent (`backend/businessProfile.js`); a line whose fact is missing is left out. Broadcasts fill the same placeholders. Townside's existing rules are untouched; the Townside-only seed on a fresh install was removed.
- **AI prompts**: business context, diet rule (pure veg only when the business says so and its menu has no non-veg item), festival greetings and example combo items come from the business itself; no more "Bhanguri Mor", "Punjab" or `TOWNSIDE` promo code. The combo prompt no longer leaks Townside dish names (cross-tenant suite finding on a fresh-install database).
- Invented data removed: seeded guest testimonials on fresh installs; "★ 4.8" on every dish and business in the customer app.
- **Test database**: `scripts/anonymise_db.js` builds `test/fixtures/foodflow_fixture.db` from the PC's `backend/cafe.db` (read-only) and deletes the output if its leak check finds any real name, phone, email or UPI ID. Suites use `scripts/lib/testDb.js`: `FOODFLOW_TEST_DB`, else the fixture, else `backend/cafe.db`.
- Fixture built on the PC on 2026-12-04 from `backend/cafe.db` (1.7 MB). Kept on purpose: Townside's public business details, the shared role mailboxes (admin@/cashier@… townsidecafe.in) and the passwords/passcode that earlier versions shipped as defaults (admin123, 9988…), so the security suites can prove those are locked down at boot. Everything else personal is replaced or removed.
- Tests on the anonymised database (cloud session, `npm test` + console E2E): auth 18/18, tenancy 8/8, security 13/13, SaaS 10/10, finance 11/11, Townside E2E 9/9, second business E2E 7/7, console 9/9, console E2E 6/6, cross-tenant all APIs 0 findings, themes 10/10, Phase 4a UI 8/8, Phase 4b defaults 9/9.

## Previously proposed: Phase 4b — server-side tenant defaults + test fixture database
1. New businesses get neutral defaults (no Townside logo/tagline/food type); customer app and QR menu follow.
2. WhatsApp auto-replies and AI prompts built from each business's own menu and settings.
3. A small anonymised fixture database (no real customers) so the test suites run in cloud sessions without the live `cafe.db`.
Then: Phase 5 subscriptions & billing (Razorpay/Stripe test mode, trial expiry jobs).

## Phase 5 — Subscriptions & billing (branch `phase5-subscriptions-billing`, 2026-12-04)
Owner decision (2026-12-04): when a free trial or a paid plan ends, the business gets **7 days' grace** with a warning,
then **new POS/QR orders are paused**; all old data stays visible and exportable. Townside is complimentary and never locked.
- **Billing rules** in one module (`backend/billing.js`): phases trialing → active → grace → locked; reminder 3 days and 1 day
  before the end; `past_due` counts as ended. Paying again reopens orders at once.
- **Order lock**: `POST /api/orders` (POS and QR menu) and `/api/pos/offline-sync` answer 402 `SUBSCRIPTION_LOCKED` after grace.
  Adding branches/staff is blocked during grace and lock; menu-item plan limit added (`max_menu_items`).
- **Razorpay test mode**: checkout creates a Razorpay order at the plan's own price (server side) and remembers it
  (`billing_checkouts`). The plan is activated only by a correctly signed payment for an order of the SAME business
  (`POST /api/billing/razorpay/verify`) or a signed webhook (`/api/billing/webhook?provider=razorpay`, checked over the raw request
  bytes, amount must match). Each payment counts once; renewing early adds the new period after the current one.
  Stripe checkout kept (signed `checkout.session.completed` webhook, 5-minute replay window). No real keys are in the code or tests:
  the suite runs against a local mock of the Razorpay API.
- **Invoices**: numbered `FF-YYYYMM-00001`, with the business's name; owners see and print only their own.
- **Daily job** (every 6 hours): writes each reminder/grace/lock event once per period (`billing_events`) and an in-app notice.
  It sends no WhatsApp or email. Super Admin can run it on demand.
- **First start safety**: when this version first runs on a database, any business whose trial ended long ago gets the full 7 days
  from that day (no instant lock). The anonymised test database has only Townside, so the live database should be the same.
- **Owner UI**: SaaS Hub → Plans & Billing shows the plan, phase, days left, usage bars, monthly/yearly prices in ₹,
  Razorpay Checkout and printable invoices. A banner on every signed-in page shows the reminder/grace/paused message
  (cashiers are told to inform the owner). The hub title no longer says "Townside".
- **Super Admin console**: grace/paused counts, "Set plan" (reason required, audited as `SUBSCRIPTION_SET`) and "Invoices" per business.
- Fixed: checkout product name said "Townside SaaS"; webhook signature was checked against re-serialised JSON (real gateway
  webhooks would always fail); new trials defaulted to USD.
- Tests: new `scripts/test_phase5_billing.js` 18/18 (unit rules, mock-Razorpay checkout, forged/other-business payments, webhook,
  invoice isolation, Super Admin controls, menu limit, browser banner + billing tab). All earlier suites rerun on the anonymised
  database: auth 18/18, tenancy 8/8, security 13/13, SaaS 10/10, finance 11/11, Townside E2E 9/9, second business E2E 7/7,
  console 9/9, console E2E 6/6, cross-tenant all APIs 0 findings (now 384 routes), themes 10/10, Phase 4a UI 8/8, Phase 4b defaults 9/9.

### Before going live with payments (needs the owner)
1. Confirm the plan prices (seeded: Starter ₹999, Professional ₹2,499, Enterprise ₹6,999 per month; yearly = 10 months).
2. Create a Razorpay account, use its **test** keys first, set `RAZORPAY_KEY_ID/SECRET/WEBHOOK_SECRET` on the server and add the webhook.
3. GST on subscription invoices: the platform's own GSTIN/legal name are not in the invoice yet (needs the owner's details).
4. Reminders are in-app only. Sending them by WhatsApp/email needs the owner's approval.

## Phase 6 — Branches end-to-end (branch `phase6-branches`, 2026-12-04)
Owner approved the plan on 2026-12-04. One module decides the branch of every request: `backend/branches.js`;
new routes in `backend/branch_routes.js`.
- **Which branch**: the owner picks a branch (or "All branches") in the header; the Web POS sends it as `X-Branch-Id`
  on every API call. Staff whose account has a branch (`users.branch_id`, set when inviting or in Team) are locked to it:
  asking for another branch answers 403, opening another branch's order/table/expense/kitchen ticket/PO by id answers 404,
  and they cannot add or change branches. Owners and staff without a branch see every branch, as before.
- **Old data is untouched**: rows from before Phase 6 have no branch and count as the main (primary) branch.
  Nothing in the database is rewritten. A one-branch business (Townside today) sees no switcher and works exactly as before.
- **Per branch**: POS and QR orders (a table's own branch wins), kitchen display, tables, expenses, purchase orders,
  stock movements, dashboard stats, sales/product/profit reports, Owner dashboard headline numbers.
- **Stock per branch**: the main branch keeps `inventory_items.current_stock`; every other branch has its own count in
  `branch_stock`. Recipe deduction, order edits, cancel/restore, manual adjust, waste, purchase-order receipt and new batches
  use the order's / chosen branch. "All branches" shows the total with a per-branch split.
  **Stock transfers** (`POST /api/inventory/transfers`, SaaS Hub → Branches → Move stock) move stock between branches in one
  transaction, refuse more than the source holds, and are audited (`STOCK_TRANSFER`). A branch that still holds stock cannot be deleted.
- **Reports**: SaaS Hub → Branches shows "Today by branch" (orders, sales, average bill, expenses, sales − expenses, best seller,
  low stock, total) from `GET /api/reports/branch-summary?start=&end=`; Team shows each member's branch and invites can pick one.
- Fixed: offline POS sync trusted any `branch_id` from the device (another business's branch could be written); team invite and
  role change accepted a branch of another business and could never clear a branch; Owner dashboard branch split showed 0 for the
  main branch because old orders have no branch.
- Tests: new `scripts/test_phase6_branches.js` 16/16 (scope rules, Townside unchanged, tables/orders/QR/kitchen/expenses per branch,
  per-branch stock + cancel restore + transfers, branch-locked cashier, cross-business branch ids refused in header/QR/offline sync/team,
  owner split, browser: header switcher on desktop and phone, Hub transfer). All earlier suites rerun on the anonymised database (see PR).

### Not in Phase 6 (later)
- Menu prices and availability are still shared by all branches of a business (per-branch prices/menus = later phase).
- Staff directory/attendance/payroll are not split per branch yet (`staff.branch_id` exists but screens ignore it).
- Financial dashboard, P&L summary, food costing, menu profitability and CSV exports are still business-wide.
- In "All branches" view, stock changes go to the main branch; changing a stock count there asks to pick a branch first.
- WebSocket live updates still reach every screen of the business; each screen reloads only its own branch's data.

## Phase 7a — PostgreSQL foundation (branch `claude/project-thread-ymf535`, 2026-12-04)
Owner approved 7a on 2026-12-04. SQLite stays the live engine; the running server is unchanged.
- **Schema generator** (`backend/db/sqliteToPg.js`): builds PostgreSQL DDL from the live SQLite schema: 102 tables, 91 indexes,
  primary keys, UNIQUE constraints, AUTOINCREMENT ids as identity columns, dates kept as text.
- **Copy + verify**: parameterised batches in one transaction (all or nothing). Type mismatches abort instead of being coerced.
  Every table is checked by row count and an order-independent SHA-256 digest, read back from PostgreSQL.
- **CLI** (`scripts/migrate_sqlite_to_pg.js`, see `docs/PHASE7_POSTGRES.md`): `--dry-run` needs no database; otherwise the target must be empty.
  The source is opened read-only.
- **Tests** (`scripts/test_phase7_postgres.js`, `npm run test:pg`, needs `PG_TEST_URL`; prints SKIP without it): copy and verify the
  anonymised fixture, detect a changed row, roll back a type mismatch, prove the source file is unchanged. 14/14 on PostgreSQL 16.
- Full `npm test` with `PG_TEST_URL` set: all 13 suites green.

### Not in 7a (moved to 7b)
- **Foreign keys (51 tables) and CHECK constraints** are not created yet. Existing data may contain orphans; 7b reports them first.
- **Query layer**: the ~1,600 synchronous SQLite calls are not converted. `DB_ENGINE` and `backend/db/pgAdapter.js` stay unused until 7b.
  Billing and branches were in the plan for this PR; they move to 7b to keep 7a reviewable.
- `backend/db/migrations/001_initial_postgres_saas.sql` and `scripts/migrate_sqlite_to_postgres.js` (unreviewed 3 Dec draft) are
  superseded and not used. Remove them after review.
- The real `backend/cafe.db` is not touched. A dry run on the PC copy is a 7c step and needs the owner's approval.


## Premium look and motion (branch `claude/project-thread-d5ep1f`, 2026-12-05)
Looks only: no feature, API, database or id changes. Design preview the owner approved: a private canvas of Dashboard, POS, Tables, Kitchen and the phone view.
- `admin/foodflow-pro.css` + `admin/foodflow-pro.js`, loaded after the Phase 4a layer: sidebar tabs in collapsible groups with "Jump to any tab" (Ctrl K), glass top bar with a shining New POS Bill action, softer cards that lift on hover, gradient primary buttons with press and ripple, page entrance animation per tab, scroll reveal for long tabs, ringing bell while alerts wait, pulsing late kitchen tickets.
- Dashboard overview (`platform-console.js`): animated hero with sales today (counts up, settles on the exact figure) and last 7 days bars, setup progress ring, KPI tiles with icons, best sellers and low stock meters.
- Brand colour still comes from each business; a second business never sees Townside. Reduced motion switches every animation off (older rules too) and shows everything at once.
- Test: `npm run test:premium` (groups keep every allowed tab, quick find, exact sales figure, second business, reduced motion).

### Premium look, part 3: customer menu
- `app/foodflow-menu-pro.css|js`, loaded by `index.html`, `Menu/index.html` and `app/index.html` (looks only; menu, cart and orders unchanged).
- Dish photos shimmer, then fade in once loaded; a photo already seen never fades again when the grid redraws.
- Live food cues picked from the dish name: steam on hot drinks and bowls, bubbles on cold drinks and shakes, a warm glow on oven dishes.
- Add to cart: the dish photo flies into the bag and the badge bumps. Category pill bob and underline, card entrance on category change, hover lift and light sweep, featured banner float, detail photo zoom.
- Uses each business's own dish photos; no stock photos were added. Everything is off under reduced motion.
- Tests: `scripts/test_premium_ui.js` (menu cues match dish names, cart count unchanged, no flicker, reduced motion still).

### One FoodFlow theme + QR menu new look
- Shared tokens in `app/ff-theme.css` (ink #0b1a13, cream, paper, line, brand gradient from each business's own colour, Plus Jakarta Sans), loaded by the QR menu, the owner app/POS (`/app/ff-theme.css`) and the welcome page.
- QR menu (`app/ff-qr.css|js`, in `index.html`, `Menu/index.html`, `app/index.html`): ink home with headline, search and categories; light menu sheet with sticky category tabs (gliding underline), dish rows, ink "View cart" pill; screens slide in; order ETA shown as a big live number. Elements are only regrouped: every id and handler is unchanged.
- Owner app/POS sidebar and backgrounds, and the welcome page colours and type, moved onto the same tokens.
- Fix: customer order cards no longer fall back to "Townside Cafe" for other businesses.
- Tests: `scripts/test_premium_ui.js` (regrouping keeps every part once, tabs pick the right dishes, cart pill, big ETA, same tokens on all three surfaces, reduced motion).
