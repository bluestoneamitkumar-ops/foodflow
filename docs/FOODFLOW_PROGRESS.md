# FoodFlow — Development Progress

Working copy: `D:\FoodFlow` (local git, no remote yet). Read-only backups: `D:\FoodFlow_backups`.
Original project folder `D:\Townside Cafe` and its `_backups` are untouched.

## Branches

| Branch | Content |
|---|---|
| `main` | Unmodified master ZIP 2026-12-02 (baseline) |
| `review/ai-session-2026-12-03` | Snapshot of the unreviewed AI changes made on 2026-12-03, kept for comparison |
| `phase1-security` | Phase 1 work (this report) |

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
