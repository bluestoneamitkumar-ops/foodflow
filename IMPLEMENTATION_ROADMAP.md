# TOWNSIDE CAFE — MASTER IMPLEMENTATION ROADMAP (PHASES 1–15)
**Status:** Phase 0 Complete ➔ Commencing Phased Implementation  
**Methodology:** Incremental, non-destructive, test-driven validation  
**Governing Rule:** Zero-Touch Safety on existing business data (188 menu items, 61 inventory items, 40 recipes, sales history)  

---

## Roadmap Overview & Progress Matrix

| Phase | Milestone Domain | Current State | Target Deliverables & Gaps to Close | Priority |
| :---: | :--- | :---: | :--- | :---: |
| **Phase 0** | **Mandatory Project Audit** | **100% COMPLETE** | Audit docs generated (`PROJECT_AUDIT`, `SYSTEM_ARCHITECTURE`, `DATABASE_AUDIT`, `IMPLEMENTATION_ROADMAP`, `BLOCKERS`) | Done |
| **Phase 1** | **Foundation & Admin Dashboard** | **95% COMPLETE** | Verify live endpoints for all 13 summary widgets; eliminate any legacy placeholder metrics. | High |
| **Phase 2** | **POS Billing & Orders** | **90% COMPLETE** | Implement client order idempotency keys; refine thermal receipt printing CSS layout. | Critical |
| **Phase 3** | **Kitchen Display System (KDS)** | **90% COMPLETE** | Verify delayed-order visual warning alerts (>15m, >25m); test audio chime on all browser engines. | High |
| **Phase 4** | **Menu & Recipe Management** | **95% COMPLETE** | Recalculate and persist food cost logs on ingredient price changes; protect historical order snapshots. | High |
| **Phase 5** | **Inventory & Purchases** | **85% COMPLETE** | Verify atomic stock deduction transaction during POS payment; test refund stock-reversal options. | High |
| **Phase 6** | **Staff & Finance** | **85% COMPLETE** | Implement daily cash drawer opening/closing reconciliation screen; refine true gross vs net operating profit distinction. | High |
| **Phase 7** | **Customer QR Digital Menu** | **95% COMPLETE** | Customer menu cleaned of admin edit drawers; verify responsive Diya lighting & zero-scrollbar rendering. | High |
| **Phase 8** | **Advanced Theme Studio** | **98% COMPLETE** | 17 Indian Festival Presets seeded; Auto-Pilot scheduler verified; Hero 6-disc stage & SVG studio operational. | Completed |
| **Phase 9** | **Publishing & Rollback** | **95% COMPLETE** | Fixed `null.classList` modal bug; validated Schema v2.0 JSON & Scoped CSS import engine with 1-click live publish. | Completed |
| **Phase 10** | **Media Library** | **80% COMPLETE** | Implement asset deletion reference checks (prevent deleting images currently assigned to live active themes). | Medium |
| **Phase 11** | **Multi-Branch Architecture** | **70% COMPLETE** | Maintain single-branch active profile (`branch_id = 1`) with zero multi-branch cloud subscription dependencies. | Medium |
| **Phase 12** | **API & Database Engineering** | **90% COMPLETE** | Ensure all 196 endpoints return standardized `{ success, data, error }` envelopes with WAL mode transactions. | High |
| **Phase 13** | **Real-Time Synchronization** | **92% COMPLETE** | Implement client reconnection backoff with event replay timestamp checking. | High |
| **Phase 14** | **Security, Backup & Deployment** | **90% COMPLETE** | Dynamic 6-digit master passcode verified; automated DB backup rotation script. | High |
| **Phase 15** | **Testing & Acceptance Criteria** | **85% COMPLETE** | Comprehensive automated test suite for order billing, stock deduction, festival scheduler, and theme rollback. | Critical |

---

## Detailed Action Plan by Phase

### Phase 1: Foundation & Admin Dashboard
- **Scope**: Ensure the 21 sidebar navigation destinations work smoothly without 404s.
- **Audit Findings**:
  - The dashboard at `GET /api/dashboard/stats` aggregates: Today's sales, order counts, pending/preparing/completed totals, low stock alerts, and payment breakdown.
- **Tasks**:
  1. Verify zero mock/hardcoded values in `#section-dashboard`.
  2. Ensure "Top Selling Products" and "Hourly Sales Trend" retrieve live records from `orders` and `order_items`.

### Phase 2: POS Billing & Order Management
- **Scope**: Flawless counter billing, dine-in table assignment, takeaway, discounts, and payments.
- **Tasks**:
  1. Add `client_order_uuid` to order payload to guarantee offline retransmission idempotency.
  2. Verify 5% GST tax calculation matches Punjab GST compliance.
  3. Ensure bill reprinting triggers receipt modal with itemized snapshots.

### Phase 3: Kitchen Display System (KDS)
- **Scope**: Live kitchen prep queue with timers and status sync.
- **Tasks**:
  1. Add colored urgency badges (Green < 10 mins, Yellow 10-20 mins, Red > 20 mins).
  2. Verify Web Audio chime triggers automatically on background or minimized KDS tabs.
  3. Test item-level status toggles (`PUT /api/order-items/:id/kitchen`).

### Phase 4: Menu & Recipe Management
- **Scope**: 188 menu items, categories, combos, and recipe costing.
- **Tasks**:
  1. Verify category ordering (`POST /api/categories/reorder`).
  2. Ensure modifying an ingredient's `cost_per_unit` in inventory updates `menu_items.cost` across all linked recipes in a single transaction.

### Phase 5: Inventory & Purchase Management
- **Scope**: Stock tracking, recipe-based consumption, and low-stock alerts.
- **Tasks**:
  1. Validate atomic stock deduction during `POST /api/payments`.
  2. Implement configurable refund stock reversal (`POST /api/refunds { return_to_stock: true/false }`).
  3. Build purchase order invoice generator with PDF/print view.

### Phase 6: Staff & Finance
- **Scope**: Roles, shift attendance, daily expenses, cash drawer reconciliation.
- **Tasks**:
  1. Complete cash drawer opening/closing reconciliation (`/api/cash-reconciliation`).
  2. Separate reports into:
     - Gross Sales (Sum of item prices)
     - Net Sales (Gross - Discounts - Refunds)
     - COGS (Sum of recipe ingredient costs for sold items)
     - Operating Profit (Net Sales - COGS - Operating Expenses)

### Phase 7: Customer QR Digital Menu
- **Scope**: High-speed, responsive customer menu.
- **Tasks**:
  1. Verify zero-scrollbar styling on iOS Safari and Android Chrome.
  2. Ensure Diya festival lighting adapts to screen height without obscuring category tabs.
  3. Validate WhatsApp order direct link generation with cart summary.

### Phase 8 & 9: Theme Studio, Presets, Publishing & Rollback
- **Scope**: 17 Indian festival presets, Auto-Pilot calendar, Schema v2.0 JSON importer, 1-click live publish, and rollback.
- **Completed**:
  - Implemented 6-tab native studio in Admin.
  - Implemented calendar scheduler tick in `server.js` (`Asia/Kolkata` date check).
  - Fixed `null.classList` publish error.
- **Next verification**:
  1. Run automated test asserting that publishing a theme creates an immutable record in `theme_history` and updates `settings`.
  2. Verify rollback endpoint restores previous theme configuration immediately.

### Phase 10: Media Library
- **Scope**: Safe asset manager.
- **Tasks**:
  1. Query active themes and categories before permitting file deletion.
  2. Generate image thumbnail previews for all uploaded dish photos in `Menu/uploads`.

### Phase 11: Multi-Branch Readiness
- **Scope**: Multi-location data schema with zero cost overhead.
- **Tasks**:
  1. Ensure tables include `branch_id INTEGER DEFAULT 1`.
  2. Ensure queries filter by active branch without requiring multi-tenant cloud subscription.

### Phase 12 & 13: Database & Real-Time Sync
- **Scope**: Transaction integrity and resilient WebSocket communication.
- **Tasks**:
  1. Add client WebSocket ping/pong heartbeat every 30 seconds.
  2. On reconnect, query missed events since last received timestamp.

### Phase 14 & 15: Security, Backup & Acceptance Suite
- **Scope**: Passcode protection, daily automated backups, end-to-end verification.
- **Tasks**:
  1. Build end-to-end automated verification script (`test_all_phases.js`) executing:
     - Order creation
     - KDS status progression
     - Payment & stock deduction
     - Theme publishing & rollback
     - Backup creation & integrity verification

