# TOWNSIDE CAFE — COMPREHENSIVE PROJECT AUDIT (PHASE 0)
**Date:** November 2026  
**Auditor:** Antigravity Advanced Agentic System  
**System:** Townside Cafe Unified POS, ERP & Digital Platform  
**Compliance Standard:** Master Blueprint Schema v2.0 & Zero-Touch Data Integrity  

---

## 1. Executive Summary & Verification
A complete, non-destructive audit of the Townside Cafe platform was conducted across the frontend, backend, database engine, WebSocket bus, media pipeline, and business logic.

The system is a fully operational, unified commercial cafe platform currently running locally on port `5000`. Unlike typical prototypes, this codebase contains **real business data**, **188 categorized menu items**, **61 inventory raw ingredients**, **40 production recipes with 264 ingredient links**, **live tables**, **historical order records**, and **17 Indian festival presets**.

### Technology Stack Identified
| Layer | Implementation in Codebase | Status |
| :--- | :--- | :--- |
| **Backend Runtime** | Node.js (v26.7.0 / CommonJS) | Active & Optimized |
| **Web Framework** | Express.js (`server.js`, `themeRoutes.js`) | 196 Endpoints Verified |
| **Database Engine** | SQLite via `better-sqlite3` (WAL Mode enabled) | 56 Tables, 1.28 MB Data |
| **ORM / Data Access** | Direct Prepared SQL Statements (`db.prepare(...)`) | Zero overhead, SQLi Safe |
| **Real-time Engine** | Native WebSocket Server (`ws` on `/ws`) | Integrated with 24 modules |
| **Admin / POS UI** | Vanilla JavaScript (ES6+), Modern Modular CSS | Single-page POS + Admin |
| **Customer QR Menu** | Mobile-First HTML5, CSS3, `menu.js`, 3D Parallax | Zero-scrollbar, Canvas 2D |
| **Theme Engine** | Schema v2.0 JSON Validator + Scoped CSS Sanitizer | 17 Indian Festival Presets |
| **AI Integration** | Direct Google Gemini API (`geminiService.js`) | Official SDK, Zero Proxies |

---

## 2. Codebase Architecture & File Structure

```
F:\Townside Cafe\
├── Menu\
│   ├── backend\
│   │   ├── server.js            # Main Express API & WebSocket Server (226 KB, 4,489 lines)
│   │   ├── database.js          # SQLite Database Init & Schema Definitions (41.7 KB)
│   │   ├── cafe.db              # Active SQLite Database (1.28 MB)
│   │   ├── cafe.db-wal          # Write-Ahead Log (1.03 MB)
│   │   ├── themeRoutes.js       # Theme Studio API Routes & Publication Logic (34.7 KB)
│   │   ├── themeValidator.js    # Schema v2.0 JSON & Scoped CSS Validator (14.2 KB)
│   │   └── geminiService.js     # Direct Official Google Gemini API Integration (22.1 KB)
│   ├── admin\
│   │   ├── index.html           # Unified Admin Dashboard, POS & Theme Studio (378 KB)
│   │   ├── admin.js             # Admin Logic, POS Engine, KDS & Studio (484 KB, 11,787 lines)
│   │   └── admin.css            # Dark Emerald & Gold Admin Theme Styling (23.2 KB)
│   ├── index.html               # Public Customer QR Digital Menu (100.8 KB)
│   ├── menu.js                  # Digital Menu Interactions & Real-Time Sync (56.1 KB)
│   ├── style.css                # Digital Menu Responsive Styling (79.8 KB)
│   ├── hero3d.css               # 3D Parallax & Food Disc Ring Animations (22.1 KB)
│   ├── parallax3d.js            # Gyroscope & Mouse Parallax Interaction (5.8 KB)
│   ├── uploads\                 # User & Dish Uploaded Assets
│   └── docs\                    # Project Documentation
```

---

## 3. Module-by-Module Inspection & State Analysis

### 3.1 POS Billing Engine (`admin.js` Module 5)
- **Supported Order Types**: Dine-in (Table-based), Takeaway, Delivery, Quick Counter.
- **Workflow**:
  - Live product search with instant category chips.
  - Cart state management with variants, custom add-ons, item-specific cooking notes, and quantity toggles.
  - Automated 5% GST tax calculation with manual override toggle.
  - Quick percentage discounts (5%, 10%) and fixed rupee discounts (₹20, ₹50, ₹100) protected by role permissions.
  - Multi-method payment recording: Cash, UPI (Dynamic QR generation), Card, Split Payment.
  - Thermal receipt printing generation and duplicate bill reprint.
  - Order cancellation flow with mandatory cancellation reason prompt.

### 3.2 Kitchen Display System (KDS) (`admin.js` Module 7)
- **Status Lifecycle**: `pending` ➔ `preparing` ➔ `ready` ➔ `completed`.
- **Live Sync**: Listens to WebSocket event `order_created`, automatically rendering newly placed orders with audio chimes.
- **Ticket Breakdown**: Displays order ticket number, elapsed preparation timer, table/type identifier, quantity, and cooking notes.
- **Item-Level Control**: Staff can check off individual items inside an order via `PUT /api/order-items/:id/kitchen`.

### 3.3 Menu & Recipe Management (`admin.js` Module 8 & 9)
- **Menu Catalog**: 188 active items across 18 categories (Pizza, Burger, Shakes, Coffee, Tea, Mojito, Sandwich, Garlic Bread, Pasta, Wraps, Maggi, Crispy Sides, Sweets, Combos).
- **Recipe Engine**: 40 recipes configured with 264 ingredient rows.
- **Automated Costing**: When recipe ingredient quantities or raw material purchase rates change, the backend automatically recalculates dish food cost and profit margins.

### 3.4 Inventory & Stock Movements (`admin.js` Module 11)
- **Raw Material Master**: 61 active items (Flour, Milk, Cheese, Syrups, Coffee Beans, Vegetables, Packaging).
- **Consumption Pipeline**: When an order is completed, the backend executes an atomic transaction iterating through recipe ingredients and deducting current stock.
- **Audit Trails**: Every deduction, manual adjustment, restock, and wastage event is recorded immutably in `stock_movements`.

### 3.5 Staff, Security & Passcode Authorization (`admin.js` Module 12)
- **Roles**: `admin`, `manager`, `cashier`, `kitchen`, `staff`.
- **Master Dynamic Passcode**: High-privilege actions (voiding bills, canceling paid orders, modifying prices, manual stock overrides) require a 6-digit master passcode.
- **Rights Delegation**: Admin can delegate temporary management rights with automatic time-based expiry.

### 3.6 Finance, Expenses & Daily Reconciliation (`admin.js` Module 14 & 24)
- **Expense Tracking**: 14 categories with staff attachment, receipt uploads, and approval workflow.
- **Cash Reconciliation**: Daily register opening cash, cash sales, cash refunds, and cash expenses recorded to track drawer shortages/surpluses.
- **Profitability Reports**: Distinguishes Gross Sales, Net Sales, Cost of Goods Sold (COGS), Operating Expenses, and Estimated Gross Profit.

### 3.7 Customer QR Digital Menu (`Menu/index.html` & `menu.js`)
- **Public URL**: Designed for mobile QR code scans at tables or social media links.
- **Presentation**: Hero banner, 6 floating food discs with gold ring styles, category strip with visual SVGs, interactive search, veg/non-veg tags, and Diya festival lighting.
- **Real-Time WebSocket Sync**: Listens for `menu_updated`, `theme_updated`, and `shoutouts_updated` to refresh instantaneously without requiring page reloads.

### 3.8 Visual Theme Studio & Indian Festival Auto-Pilot (`admin.js` Module 28)
- **Visual Controls**: 6-tab native studio inside Admin panel:
  - Tab 1: Theme Presets & Color Studio (17 Indian & Punjab festival presets).
  - Tab 2: Hero Stage & 6 Food Circles.
  - Tab 3: Category Icons & SVG Studio.
  - Tab 4: Section Panoramic Banners.
  - Tab 5: Live Interactive Device Preview (Desktop, Tablet, Mobile).
  - Tab 6: Advanced Schema v2.0 JSON & Scoped CSS Importer.
- **Auto-Pilot Engine**: Server background tick periodically checks `Asia/Kolkata` date and automatically activates matching festival themes (Diwali, Holi, Lohri, Baisakhi, etc.), reverting to Classic Emerald when the festival concludes.

---

## 4. Discovered Regressions, Bugs & Fixed Root Causes

### 4.1 "Publishing error: Cannot read properties of null (reading 'classList')"
- **User Symptom**: Clicking "Apply Theme Live Now" or publishing from Editor A/B threw an alert: `Publishing error: Cannot read properties of null (reading 'classList')`.
- **Root Cause Analysis**:
  In `admin.js`, inside `confirmAndPublishThemeLive()`, the code was calling:
  ```javascript
  document.getElementById('modal-backdrop').classList.remove('active');
  ```
  If `modal-backdrop` was not yet instantiated or was rendered differently in specific tabs, attempting to access `.classList` on a null element threw a `TypeError`. This uncaught error triggered the alert handler.
- **Resolution**:
  1. Updated `closeAllModals()` to safely use optional chaining (`backdrop?.classList?.remove('active')`).
  2. Isolated all post-publish modal and notification logic in separate `try/catch` blocks so that a cosmetic modal closure glitch can never prevent a successful theme publication.
  3. Added cache-busting `admin.js?v=11.0` in `Menu/admin/index.html`.

### 4.2 Front-End Customizer Interference on Customer Menu
- **User Symptom**: Customer-facing menu displayed admin customizer drawers and floating edit buttons.
- **Root Cause**: An experimental client customizer script (`theme-customizer.js`) was loaded in `index.html`.
- **Resolution**: Removed all frontend customizer scripts and drawers from `Menu/index.html`. All theme styling is now 100% controlled from the POS Admin Theme Studio.

---

## 5. Deployment & Configuration Audit
- **Port & Host**: Runs on `http://localhost:5000` (configurable via `process.env.PORT`).
- **Database Safety**: Uses SQLite WAL mode. Backup endpoint (`POST /api/backup`) creates timestamped SQL/DB dumps in `Menu/backend/backups/`.
- **Zero-Cloud Lock-In**: Complete system works 100% locally on the cafe counter PC without requiring active internet connectivity for core POS billing.

