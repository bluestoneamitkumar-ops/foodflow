# Townside Cafe — Master Project (AI Quick-Start & Feature Map)

If you are an AI model opening this folder, read this file first together with:
- [docs/MASTER_PROJECT_GUIDE.md](docs/MASTER_PROJECT_GUIDE.md)
- [docs/AI_HANDOFF_AND_FEATURES.md](docs/AI_HANDOFF_AND_FEATURES.md)

## Quick Run
```bash
npm install
npm run admin
```
Starts the Express v5 + SQLite (WAL) + WebSocket (`/ws`) server on `http://localhost:5000`:
- `/` & `/welcome` -> Landing & Owner Login (`welcome/`)
- `/admin/` -> Web POS & Owner Admin Dashboard (`admin/`)
- `/app/` -> Mobile PWA / Android WebView App + In-App POS/Rider/Backup (`app/`)
- `/Menu/` -> Customer QR Digital Menu (`index.html`, `menu.js`, `style.css`, `Menu/`)

## What Is Included in This Master ZIP
- `backend/` — Full Node.js backend (`server.js`, `database.js`, `liveBackup.js`, `auth_routes.js`, `customer_auth.js`, `whatsapp_gateway.js`, `upi_routes.js`, `themeRoutes.js`, `viral_routes.js`, `festivalEngine.js`, `geminiService.js`) + atomic verified live database `backend/cafe.db`.
- `admin/`, `app/`, `Menu/`, `welcome/` — All frontend code & 500+ media assets (`app/images/`, `images/`, `uploads/`, `menu_images/`, `icons3d/`, `stitch_images/`).
- `data/` — Excel import templates & schema data.
- `scripts/` — Windows Task Scheduler daily backup sync scripts (`daily_aws_sync.ps1`, `install_daily_backup_task.ps1`).
- `docs/` — Architecture, audits, master project guide, and copyable AI handoff prompt.

## Recent Add-Ons Implemented
1. **Live Update Auto-Backup (`backend/liveBackup.js`):** Every live mutation (`broadcast` / `auditLog`) schedules a debounced WAL-checkpointed `.db` snapshot in `backend/backups/` (max 30 retained).
2. **Daily EOD Complete Master Project ZIP + Auto-Download (`23:55` IST):**
   - Builds `backend/backups/daily/Townside_Cafe_MASTER_FULL_YYYY-MM-DD.zip` (atomic `db.backup()` + all code/apps/media/docs), verifies ZIP & SQLite integrity, deletes older daily ZIPs, and broadcasts `daily_eod_backup_created` so open Web POS & App Admin browsers auto-download it.
3. **AWS Free-Tier Pre-Expiry Guard:** Configuring `aws_free_tier_end_date` triggers proactive `aws_pre_expiry` Master ZIP backups before expiry (`<= 1 day` remaining), never waiting until the day after.
4. **Admin WhatsApp OTP Hardening (`backend/auth_routes.js`, `backend/whatsapp_gateway.js`):**
   - SQLite-persisted OTPs (`wa_otp_codes`), `15s` cooldown, Baileys transient send-retry, `selfChatNotice` for `"Message Yourself"`, and Master Passcode fallback (per-cafe passcode, 6+ characters, account lockout).
