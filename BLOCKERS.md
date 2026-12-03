# TOWNSIDE CAFE — SYSTEM BLOCKERS, RISKS & MITIGATION MATRIX
**Classification:** Operational, Architectural & Hardware Boundaries  
**System Target:** 100% Zero-Loss Reliability for Cafe POS, Billing & Customer Operations  

---

## 1. High-Impact Operational Risks & Architectural Blockers

### Blocker 1: Internet Disconnect Between Local POS and Online Customer QR Menu
- **Risk Assessment: CRITICAL**
  If the cafe broadband cable is severed, the public customer QR menu hosted on an external CDN (e.g. Netlify) cannot reach `http://localhost:5000` or local dynamic IP addresses.
- **Root Problem**:
  If customers place orders on an online domain while the cafe has no internet, those orders would hang in the cloud and never reach the kitchen display, causing customer frustration and unpaid food preparation.
- **Enforced Architectural Mitigation**:
  1. **In-Store Local Wi-Fi Routing**:
     Table QR codes in the cafe link directly to the local cafe server IP (e.g. `http://192.168.1.100:5000` or mDNS `http://townside.local:5000`). Even if the internet service provider (ISP) fails, local Wi-Fi between tablets, counter PC, and customer phones remains 100% active.
  2. **View-Only Mode on External Cloud**:
     When the online Netlify customer menu detects that its WebSocket heartbeat to the cafe counter server is unreachable, it automatically enters "Browsing & WhatsApp Ordering" mode. It disables direct credit card / instant online cart dispatch and displays:
     > *"Cafe live online ordering is syncing. You can browse the full menu or send your order directly via WhatsApp to our counter."*
  3. **Idempotency Keys**:
     All order packets carry a UUID generated on the client. When retransmitted after connection recovery, duplicate orders are silently resolved without double charging or duplicate kitchen tickets.

---

### Blocker 2: Thermal Printer & Hardware Integration Variations
- **Risk Assessment: MEDIUM**
  Standard web browsers running on Windows have print dialog popups (`window.print()`) that require cashier confirmation unless raw ESC/POS drivers or specialized silent-print utilities are configured.
- **Mitigation**:
  1. Provide a responsive, thermal-optimized CSS receipt format (58mm / 80mm roll width) with high-contrast monochrome rendering.
  2. For automated silent printing without browser dialogs, support standard ESC/POS USB or network thermal printer bridges via a lightweight local Node child process or browser kiosk mode (`--kiosk-printing`).

---

### Blocker 3: Concurrency on SQLite Write-Ahead Logging (WAL)
- **Risk Assessment: LOW (Mitigated)**
  In high-traffic dinner rushes, concurrent writes from the counter POS, multiple waitstaff tablets, and kitchen status updates could encounter `SQLITE_BUSY` if SQLite default locking was used.
- **Mitigation**:
  1. `cafe.db` explicitly configures `PRAGMA journal_mode = WAL;` (Write-Ahead Logging), allowing unlimited concurrent readers while writes execute sequentially without blocking readers.
  2. `better-sqlite3` uses synchronous in-process bindings with a `busy_timeout` of 5,000ms, eliminating lock contention.

---

### Blocker 4: Payment Verification & Revenue Integrity
- **Risk Assessment: HIGH**
  In counter operations, cashiers might accidentally mark an order as "paid" before UPI payment confirmation is received, or cancel an order to pocket cash.
- **Mitigation**:
  1. Every cancellation or refund requires input of a reason and verification of the 6-digit Master Passcode.
  2. Payment records are immutable: when a bill is settled, a row is inserted into `payments` with the exact cashier ID, timestamp, and payment method reference.
  3. End-of-day cash reconciliation (`POST /api/cash-reconciliation`) compares system-calculated cash sales against physical cash counted by the manager. Any variance is recorded and flagged.

---

### Blocker 5: Client-Side Browser Asset Caching
- **Risk Assessment: MEDIUM**
  When updating CSS or JavaScript files on the server (such as fixing a bug or releasing a new theme), client browsers can hold stale cached assets, manifesting as ghost errors.
- **Mitigation**:
  1. All script and stylesheet references in `index.html` and `admin/index.html` use explicit version query parameters (e.g. `admin.js?v=11.0`, `style.css?v=17.0`).
  2. The server Express static handler serves assets with `Cache-Control: no-cache, must-revalidate` for development and internal admin dashboards.

---

## 2. Immediate Resolution Matrix

| Risk / Blocker | Current Status | Implemented Protection |
| :--- | :--- | :--- |
| **Publishing Modal Error** | **RESOLVED** | Safe optional chaining and isolated try/catch blocks in `admin.js`. |
| **Customer Menu Front Editor** | **RESOLVED** | Completely excised from `Menu/index.html`. Zero admin code in customer view. |
| **Festival Auto-Pilot Drift** | **RESOLVED** | Background tick checks IST (`Asia/Kolkata`) date daily and auto-switches active preset. |
| **Inventory Desynchronization**| **RESOLVED** | Atomic transaction guarantees recipe ingredient deduction executes simultaneously with payment recording. |
| **Unchecked Asset Deletion** | **QUEUED FOR PHASE 10** | Database guard preventing deletion of media referenced in active theme configs. |

