# Townside Cafe — Complete Master Project Guide

This Master Folder contains the **entire Townside Cafe platform**: Backend API, Database, Web POS & Admin Dashboard, Mobile PWA/WebView App, Digital QR Menu, Automated Backups, and Setup Scripts.

---

## 1. How the System & Apps Are Built

| Module | Path | URL Route | Purpose |
| :--- | :--- | :--- | :--- |
| **Backend API & WS** | `backend/server.js` | `:5000/api/*`, `/ws` | Express v5 REST API + WebSocket real-time bus |
| **Database Engine** | `backend/database.js`, `backend/cafe.db` | SQLite WAL | 102+ tables (`cafes`, `menu_items`, `orders`, `customers`, `staff`, `settings`, `backup_log`, `wa_otp_codes`) |
| **Web POS & Admin** | `admin/index.html`, `admin/admin.js` | `/admin/` | Counter billing, KDS, Inventory, Recipes, Theme Studio, WhatsApp Gateway, Live Backups |
| **Mobile App (PWA / WebView)** | `app/index.html`, `app/app.js`, `app/images/` | `/app/` | Customer ordering app + In-app Owner/Chef POS + Rider Hiring & Tracking + Backup Tab |
| **Customer QR Menu** | `index.html`, `menu.js`, `style.css`, `Menu/` | `/Menu/` | Public QR digital menu + table ordering + theme presets |
| **Welcome Landing** | `welcome/index.html`, `welcome/welcome.js` | `/` and `/welcome` | SaaS showcase + Owner/Staff quick login modal |

---

## 2. How Customer Base & Authentication Work

1. **Customer Accounts (`backend/customer_auth.js`):**
   - Stored in SQLite `customers` table (`cafe_id`, `name`, `phone`, `address`, `email`, `pin_hash`, `total_orders`, `total_spent`, `loyalty_points`) and `customer_sessions` (`token`, 30-day session).
   - Endpoints: `POST /api/customer/register`, `POST /api/customer/login`, `GET /api/customer/me`, `PUT /api/customer/me`.
   - Uses **Mobile Number + 4–6 digit PIN** (scrypt salted hash) + **Guest Checkout** (`Continue as Guest`).
   - Note: `Google Sign-In` is not active because Android WebView (`wv`) blocks Google OAuth popups by policy; if web-only Google Sign-In is added later, configure a Google Cloud OAuth Client ID.
2. **Admin / POS / Staff Auth (`backend/auth_routes.js`, `backend/whatsapp_gateway.js`):**
   - **WhatsApp OTP Login:** Powered by `@whiskeysockets/baileys` (`backend/auth_info_baileys/`).
     - `POST /api/auth/send-whatsapp-otp` checks `cafes.phone`, `staff.phone`, or master number `7696639192`.
     - OTPs persist in SQLite `wa_otp_codes` table (survives server restarts, 15s resend cooldown, 5-min expiry).
     - **Important:** When the WhatsApp bot number and Owner number are the same (`7696639192`), OTP arrives in WhatsApp's **"Message Yourself"** chat (notifications may be silent on the phone).
   - **Emergency Master Passcode:** Works anytime even if WhatsApp is offline (`POST /api/auth/verify-master-passcode`, default PIN `9988` for `7696639192`).

---

## 3. Backup, Daily EOD & Full Master ZIP System (`backend/liveBackup.js`)

- **Auto-Backup on Every Live Update:** Debounced (`10s`) WAL-checkpointed snapshot in `backend/backups/`.
- **Daily EOD Backup (`23:55` IST):** Saves `backend/backups/daily/townside_daily_eod_YYYY-MM-DD.db`, verifies `PRAGMA integrity_check`, deletes older daily files, and triggers auto-download in open POS/App Admin browsers.
- **AWS Free-Tier Pre-Expiry Guard:** Set `aws_free_tier_end_date` in POS/App Backup settings to trigger proactive pre-expiry snapshots (`<= 1 day` remaining) before cutoff.
- **Full Master ZIP Download:** `GET /api/backup/download-master-zip` (or **Download Full Master ZIP** button in POS/App Admin) packages all source code, apps, menus, images, uploads, docs, and a fresh WAL-checkpointed `backend/cafe.db` into a single `.zip` file.

---

## 4. How to Run Locally on Windows / Linux / Mac

1. Install Node.js (v18+ / v20+ / v24+).
2. Open terminal in this root folder (`D:\Townside Cafe`) and run:
   ```bash
   npm install
   npm run admin
   ```
   *(Or double-click `START_LOCAL.bat` on Windows.)*
3. Open in browser:
   - Welcome: `http://localhost:5000/`
   - POS & Admin: `http://localhost:5000/admin/`
   - Mobile App: `http://localhost:5000/app/`
   - Digital Menu: `http://localhost:5000/Menu/`
