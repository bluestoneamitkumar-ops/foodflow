# Townside Cafe — Project Overview, Live Auto-Backup & AI Handoff Guide

Use this document (and the **Copyable AI Context Prompt** at the bottom) so any AI model immediately understands the unified project structure, recent add-ons, APIs, and safety rules.

---

## 1. Unified Workspace Architecture (`D:\Townside Cafe`)

- **Runtime & Stack:** Node.js + Express v5 (`backend/server.js`) + `better-sqlite3` (`backend/cafe.db` in WAL mode) + WebSockets (`ws` on `/ws`) + Vanilla JS/HTML/CSS frontends.
- **Entrypoint:** `npm run admin` -> `node backend/server.js` (default port `5000`).
- **Key Directories:**
  - `backend/` — Express API server (`server.js`), SQLite schema & multi-tenant helpers (`database.js`), Live Auto-Backup engine (`liveBackup.js`), Auth (`auth_routes.js`, `customer_auth.js`), UPI (`upi_routes.js`), Themes (`themeRoutes.js`), WhatsApp Baileys (`whatsapp_gateway.js`), Viral/Riders (`viral_routes.js`).
  - `admin/` — Web POS & Owner Admin Dashboard (`index.html`, `admin.js`).
  - `app/` — Mobile PWA / Customer & In-App POS/Rider/Admin Dashboard (`index.html`, `app.js`).
  - `Menu/` & root (`index.html`, `menu.js`, `style.css`) — Customer Digital QR Menu.
  - `welcome/` — Landing page (`/` and `/welcome`).
  - `scripts/` — Windows automation scripts (`daily_aws_sync.ps1`, `install_daily_backup_task.ps1`).
  - `_backups/` — Archived pre-merge PC snapshot (`pc_old_snapshot_2026-12-02.tar.gz`), AWS snapshot (`aws_townside_slim_2026-12-02.tar.gz`, `aws_cafe_live_snapshot_2026-12-02.db`), and `daily_latest/`.

---

## 2. Features Added in the Live Auto-Backup & Daily EOD Add-on

### A. Backend Live Auto-Backup & Daily EOD Engine (`backend/liveBackup.js`, wired into `backend/server.js`)
1. **Auto-Backup on Every Live Update:**
   - Hooked into `broadcast(type, payload)` and `auditLog(...)` in `backend/server.js`.
   - Any data mutation (orders, payments, menu items, categories, offers, settings, themes, tables, staff, inventory, recipes) schedules a debounced (default `10s`) WAL-checkpointed snapshot (`db.pragma('wal_checkpoint(TRUNCATE)')`) in `backend/backups/`.
   - Keeps up to `auto_backup_max_files` (default `30`) snapshots automatically so disk usage stays bounded.
2. **Daily End-of-Day (EOD) Complete Master Project ZIP + Old-File Auto-Cleanup:**
   - Runs on an `Asia/Kolkata` (`UTC+5:30`) 60-second scheduler at configured `daily_eod_time` (default `23:55` IST).
   - Uses `buildMasterProjectZip()` (atomic `await db.backup()` + `PRAGMA integrity_check` + Python `zipfile` with `testzip()`) to build `backend/backups/daily/Townside_Cafe_MASTER_FULL_YYYY-MM-DD.zip` containing ALL code, POS, Mobile App, QR Menu, media/uploads, `README_FOR_AI.md`, docs, scripts, and the clean live `backend/cafe.db`.
   - **Deletes older `*.zip` and `*.db` files in `backend/backups/daily/`** only after verification succeeds (so only the latest Complete Master ZIP is kept).
   - Broadcasts `daily_eod_backup_created` over WebSocket with `{ filename, is_master_zip: true, ist_date, size_bytes, auto_download }`, triggering automatic browser download in open Web POS & App Admin panels.
3. **AWS Free-Tier Pre-Expiry Guard:**
   - Configured via `aws_free_tier_end_date` (`YYYY-MM-DD`) in `settings`.
   - **Before expiry** (`0 <= days_remaining <= 1`), proactively triggers `aws_pre_expiry` daily EOD snapshots (every 6h if needed) instead of waiting until after expiry!
   - Exposes `aws_expiry_status` (`alert_level`: `none | ok | warning | critical | expired`) to both Web POS Admin and Mobile App Admin.
4. **Database Schema Additions (`settings` & `backup_log`):**
   - `backup_log`: `trigger_type`, `actor_name`, `note`
   - `settings`: `live_backup_on_update`, `auto_backup_debounce_sec`, `auto_backup_max_files`, `last_auto_backup_at`, `last_update_event`, `daily_eod_backup_enabled`, `daily_eod_time`, `daily_auto_download_enabled`, `last_daily_eod_date`, `last_daily_eod_filename`, `aws_free_tier_end_date`
5. **REST Endpoints & WebSocket Events:**
   - `GET /api/backup` — List backups, latest daily EOD file, recent log, and config.
   - `GET /api/backup/status` — Live status, IST date/time, pending state, daily latest file, and `aws_expiry_status`.
   - `POST /api/backup/config` — Update auto-backup, debounce, retention, daily EOD time, daily auto-download, and `aws_free_tier_end_date`.
   - `POST /api/backup` — Immediate manual live backup (`trigger`: `pos_admin | app_admin | manual`).
   - `POST /api/backup/daily-eod` — Immediate Daily EOD backup + old daily rotation.
   - `GET /api/backup/download-daily-latest` — Download the latest daily EOD `.db` file (creates on-demand if missing).
   - `GET /api/backup/download-live` — Create & download a fresh WAL-checkpointed live `.db` snapshot.
   - `GET /api/backup/download/:filename` — Safe basename-validated backup download.
   - `GET /api/backup/verify/:filename` — Read-only `PRAGMA integrity_check`.
   - `POST /api/backup/restore` — Saves a `pre_restore` snapshot first, then restores selected `.db`.
   - `DELETE /api/backup/:filename` — Delete a backup file.
   - `GET /api/backup/ai-handoff-prompt` — Returns this document for quick AI handoff.
   - WebSocket events: `backup_scheduled`, `backup_created`, `backup_config_updated`, `daily_eod_backup_created`.

### B. Web POS Admin (`admin/index.html`, `admin/admin.js`)
- Topbar quick status pill (`#topbar-backup-btn`) showing live backup / AWS expiry alert state.
- Upgraded **Live Auto-Backup, Daily EOD & AWS Safety** panel (`#section-backup`):
  - Toggles for `Auto-Backup on Updates`, `Daily EOD Snapshot`, `Auto-Download Latest`, delay selector (`5s/10s/30s/60s`), EOD IST time picker, and `AWS Free-Tier End Date` picker with urgent pre-expiry banner.
  - Buttons for **Live Backup Now**, **Run Daily EOD**, **Download Daily Latest**, **Download Live DB**, **Copy AI Prompt**, plus **Verify / Download / Restore / Delete** per snapshot.
  - Browser auto-downloads `download-daily-latest` via `fetch` + Blob once per IST day (`localStorage['ts_last_daily_dl_date']`).

### C. Mobile App Admin (`app/index.html`, `app/app.js`)
- Header quick button (`#app-backup-quick-btn`) + dedicated **`💾 Backup` tab** (`#at-backup`) inside `#pos-dash`.
- Touch switches for `Live Auto-Backup` and `Daily Auto-Download (EOD)`, `AWS End Date` input, action buttons (`Live Backup Now`, `Download Live DB`, `Daily EOD Now`, `Daily Latest`, `Copy AI Prompt`), and per-backup `Verify / Download / Restore` cards + once-per-day auto-download.

### D. Windows PC Daily Sync Scripts (`scripts/`)
- `scripts/daily_aws_sync.ps1`: Connects to AWS EC2 (`13.211.173.81`) via SSH/SCP, takes a WAL-safe DB snapshot + slim code archive into `D:\Townside Cafe\_backups\daily_latest\`, verifies DB integrity locally, and deletes yesterday's daily files.
- `scripts/install_daily_backup_task.ps1`: Registers Windows Task Scheduler job `TownsideCafeDailyAwsBackup` (`23:57` daily + at logon if missed).

---

## 3. Copyable AI Context Prompt (Paste Into Any New AI Chat)

```text
You are working on the Townside Cafe codebase at `D:\Townside Cafe`.
Architecture:
- Single unified Node.js + Express v5 + SQLite (`better-sqlite3`, WAL mode at `backend/cafe.db`) + WebSocket (`/ws`) app.
- Start command: `npm run admin` (runs `node backend/server.js` on port 5000).
- Frontends: `admin/` (Web POS & Owner Admin), `app/` (Mobile PWA + In-App POS/Rider/Admin), `welcome/` (`/`), `Menu/` & root `index.html` (QR Menu).
- `_backups/` contains archived pre-merge PC and AWS snapshots; do not edit `_backups/` as source code.

Live Auto-Backup, Daily EOD & AWS Expiry Guard Add-on:
- Implemented in `backend/liveBackup.js` and hooked into `broadcast()` + `auditLog()` in `backend/server.js`.
- Every live mutation triggers a debounced (10s) WAL-checkpointed backup in `backend/backups/` (retaining max 30 files) and broadcasts `backup_scheduled` / `backup_created`.
- An IST (`Asia/Kolkata`) scheduler runs Daily EOD backups at `23:55` IST into `backend/backups/daily/townside_daily_eod_YYYY-MM-DD.db`, verifies `PRAGMA integrity_check`, and deletes older daily files only after verification succeeds (`daily_eod_backup_created` WS event).
- `aws_free_tier_end_date` triggers proactive `aws_pre_expiry` backups when `0 <= days_remaining <= 1` (before expiry, never waiting until after).
- Both Web POS Admin (`admin/index.html`, `admin/admin.js` `#section-backup` + `#topbar-backup-btn`) and Mobile App Admin (`app/index.html`, `app/app.js` `#at-backup` + `#app-backup-quick-btn`) expose full controls, WebSocket live updates, and once-per-IST-day Blob auto-download via `/api/backup/download-daily-latest`.
- Windows offline sync scripts live in `scripts/daily_aws_sync.ps1` and `scripts/install_daily_backup_task.ps1`.

Rules when modifying this project:
1. Preserve SQLite WAL safety (`wal_checkpoint(TRUNCATE)` or `db.backup()`) and `cafe_id` multi-tenant isolation.
2. Keep `backend/liveBackup.js` hooks intact in `broadcast()` and `auditLog()` in `backend/server.js`.
3. Validate filenames with `path.basename` before filesystem operations and run `node -c` + HTTP/DB checks after edits.
```
