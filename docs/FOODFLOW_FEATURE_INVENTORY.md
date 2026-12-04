# FoodFlow — Feature Inventory & Gap Analysis

Baseline: `Townside_Cafe_MASTER_FULL_2026-12-02.zip` (git `main` root commit).
Updated: 2026-12-03, after Phase 1 (security).

The existing product is large and real: ~430 API endpoints, 117 SQLite tables, a 1.2 MB Web POS
(`admin/`), a customer QR menu (`/Menu/`), a mobile PWA (`app/`) and a landing/registration site
(`welcome/`). It is a working single-cafe POS with partial multi-tenant plumbing. FoodFlow keeps
this code and upgrades it module by module.

Status key: **Works** = verified running against Townside data · **Partial** = exists but not
tenant-safe or incomplete · **Missing** = must be built.

## 1. Existing modules (verified)

| Module | Where | Status | Notes |
|---|---|---|---|
| Customer QR menu | `/Menu/`, `menu.js`, `/api/menu` | Works | 188 items / 18 categories render on desktop and phone (E2E). |
| QR / online ordering | `POST /api/orders` | Works | Server recomputes prices (client price ignored, E2E-verified). |
| Web POS billing | `admin/` POS, `/api/orders`, `/api/payments`, `/api/refunds` | Works | Owner browser login + POS order + status change verified. |
| Tables & reservations | `/api/tables`, `/api/reservations` | Works | Not yet branch-aware in UI. |
| Kitchen Display (KDS) | `/api/kitchen`, `kitchen_tickets`, `/api/timers` | Works | Tickets created for every order. |
| Menu, categories, attributes, dips, combos | `/api/menu*`, `/api/categories`, `/api/attributes` | Works | |
| Inventory, suppliers, purchase orders, batches/expiry | `/api/inventory`, `/api/suppliers`, `/api/purchase-orders` | Works | 61 items intact; stock deducts on order. |
| Recipes & food costing, menu profitability | `/api/recipes`, `/api/reports/*` | Works | 40 recipes intact. |
| Expenses, cash reconciliation, P&L, reports | `/api/expenses`, `/api/cash-reconciliation`, `/api/reports` (16) | Works | Finance suite 11/11. |
| Staff, attendance, salary | `/api/staff`, `/api/attendance`, `/api/salary` | Works | |
| Customers CRM, loyalty, offers, festival engine, marketing, referrals ("viral") | `/api/customers`, `/api/offers`, `/api/festival*`, `/api/marketing`, `/api/v1/viral` | Works | Viral module has its own auth; needs a dedicated review. |
| WhatsApp gateway (Baileys): OTP, bills, KOTs, bot | `whatsapp_gateway.js`, `/api/whatsapp*` (44) | Works | Unofficial WhatsApp Web client: account-ban risk for a commercial SaaS. |
| UPI payments (dynamic QR, bank-alert matching) | `upi_routes.js` | Partial | No real payment-gateway confirmation; relies on alerts/webhooks. |
| Themes / visual studio / AI (Gemini) | `themeRoutes.js`, `geminiService.js`, `/api/ai` (23) | Works | AI needs an API key per tenant. |
| Backups (live snapshots, daily ZIP, restore) | `liveBackup.js`, `/api/backup` (15) | Partial | Single-tenant: restore replaces the whole DB, which is unsafe once there are many tenants. |
| PWA / offline POS | `admin/sw.js`, `offline-pos.js`, `/api/pos/offline-sync` | Partial | Idempotent sync verified; offline UI needs real-device testing. |

## 2. SaaS capabilities

| Capability | Status | What exists / what is missing |
|---|---|---|
| Super Admin account | **Done (Phase 1)** | Separate `platform_admins` account, email + password + mandatory TOTP MFA, lockout, 12 h sessions, CLI-only creation. Sign-in page `/admin/platform-login.html`. |
| Super Admin dashboard | Partial | `/api/master/*` (tenant list/create/edit/suspend, broadcast) and an admin.js "SaaS Hub". Needs: proper console UI, plans/billing view, lockout/unlock UI, audit view, impersonation with audit. |
| Business Owner dashboard | Works (single business) | Needs multi-branch switcher wiring, subscription/usage panel, onboarding checklist UI. |
| Tenant registration & onboarding | Partial | `POST /api/auth/register-restaurant`, email verification, checklist API (SaaS suite 10/10). Needs real email delivery and UI polish. |
| Multi-tenant data isolation | Partial | Fail-closed tenant resolution, RBAC and cross-tenant tests pass. Gaps: 29 tables have no `cafe_id` (incl. `settings`, `attributes`, `media_assets`, viral campaign tables); Townside's settings live in a shared single row; many UI/receipt defaults still hardcode Townside's phone/UPI (risk: another tenant's customers could see Townside's UPI ID when theirs is unset). |
| Multiple branches | Partial | `branches` table, quota guard, branch comparison; `branch_id` only on 8 tables. |
| Staff accounts, roles, permissions | Partial | RBAC matrix (owner, manager, cashier, kitchen, inventory, accountant, rider, staff, support), invitations. Two identity systems (users table vs staff + passcodes) need merging. |
| Subscriptions & free trials | Partial | Plans (Free Trial, Starter, Professional, Enterprise), plan limits enforced for branches. No billing UI, no renewal/expiry jobs. |
| Payment integration (SaaS billing) | Partial | `paymentGateway.js` Stripe/Razorpay checkout + HMAC webhooks, never run against a real sandbox. Needs keys (test mode) from you. |
| Business settings & branding | Partial | Per-tenant JSON settings + themes. Hardcoded Townside text/phone/UPI still in UI (see above). |
| Backup & restore per tenant | Missing | Only whole-database backup/restore. |
| PostgreSQL production target | Partial | `001_initial_postgres_saas.sql` (RLS), exporter preserves Townside data. App still uses better-sqlite3 synchronously everywhere: a data-access layer is needed before it can run on PostgreSQL. |
| Email delivery | Partial | SMTP code present, not configured. |
| Audit log | Works | `audit_log`, change history UI; now records failed logins and Super Admin actions. |

## 3. Security status

Fixed in Phase 1 (tests in `scripts/test_foodflow_auth.js`, `scripts/test_phase0_security.js`):

- Whole project folder (DB, source) was publicly downloadable — blocked, deny-by-default static hosting.
- Most APIs, including `/api/master/*`, needed no login — fail-closed auth + RBAC on every `/api` route.
- Owner phone + passcode `9988` granted Super Admin — removed; Super Admin is a separate MFA account.
- Shipped default passwords (`admin123`, `cashier123`, …) — accounts disabled until reset.
- Default passcode `9988` (also in docs) — removed from cafes, settings row and tenant settings; owners must set a new one (6+ characters, no trivial PINs).
- Account-level lockout (5 failures, escalating, persistent) on passcode, OTP and Super Admin logins.
- All sessions from before the release are revoked; passcode changes revoke the cafe's sessions.
- Public WhatsApp linking QR removed; linking the OTP sender is Super Admin only.
- Rate limits can no longer be bypassed with a spoofed `X-Forwarded-For`.
- `AUTH_SECRET` is mandatory in production.

Still open (next phases):

1. Merge the two staff identity systems and give owners email + password + optional MFA.
2. Tenant-scope the remaining 29 tables and the shared `settings` row; remove hardcoded Townside phone/UPI fallbacks.
3. Review `viral_routes.js` public endpoints and upload endpoints (file type/size limits).
4. Session tokens live in `localStorage` (XSS-exposed); move to HttpOnly cookies with CSRF protection.
5. 30 MB JSON body limit; add per-route limits.
6. Content-Security-Policy (the UI relies on inline scripts/handlers, so this needs refactoring first).
7. WhatsApp via an unofficial client: plan a move to the WhatsApp Business Cloud API for paying tenants.

## 4. Test inventory

| Suite | Command | Result (2026-12-03) |
|---|---|---|
| Super Admin / credentials / MFA / lockout / revocation | `npm run test:auth` | 18/18 |
| Static hosting, CORS, RBAC, tenant isolation, WebSocket isolation | `npm run test:security` | 13/13 |
| Registration, password reset, plans, branches, invites, offline sync, PG export | `npm run test:saas` | 10/10 |
| Finance, recipes, wastage, P&L, CSV safety | `npm run test:finance` | 11/11 |
| Browser E2E of Townside workflows (Playwright) | `npm run test:e2e` | 9/9 |

All suites run against temporary copies of the database; the real data is opened read-only.
