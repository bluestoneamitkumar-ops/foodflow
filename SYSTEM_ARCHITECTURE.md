# TOWNSIDE CAFE — SYSTEM ARCHITECTURE & COMMUNICATION SPECIFICATION
**Version:** 2.0  
**Status:** Approved & Implemented  
**Core Architecture:** Single Source of Truth (SSOT) Local SQLite + Real-time WebSocket Event Bus  

---

## 1. High-Level Architectural Diagram

```mermaid
flowchart TD
    subgraph Client_Layer ["Client Interfaces (Presentation)"]
        POS["Counter / POS Billing Terminal<br/>(Admin Dashboard / Vanilla JS)"]
        KDS["Kitchen Display System (KDS)<br/>(Live Order Preparation Queue)"]
        QR_MENU["Customer Digital QR Menu<br/>(Mobile PWA / Netlify / Local WiFi)"]
        STUDIO["Visual Theme & Asset Studio<br/>(Presets, JSON/CSS Importer)"]
    end

    subgraph Transport_Layer ["Transport & Real-Time Sync"]
        REST["REST API Engine<br/>(Express 196 Endpoints)"]
        WS_BUS["WebSocket Event Bus<br/>(/ws broadcast protocol)"]
    end

    subgraph Backend_Core ["Central Backend & Business Rules"]
        AUTH["Authentication & Dynamic Passcode<br/>(Role Guards / Rights Delegation)"]
        ORDER_SRV["Order & Billing Service<br/>(Idempotent Transactions, GST, Receipts)"]
        KITCHEN_SRV["Kitchen Queue Manager<br/>(Item timers & status lifecycles)"]
        RECIPE_SRV["Recipe & Inventory Engine<br/>(Auto Stock Deduction on Payment)"]
        THEME_SRV["Theme Engine & Festival Scheduler<br/>(Schema v2.0 Validation, Scoped CSS)"]
        FIN_SRV["Finance & Daily Reconciliation<br/>(COGS, Expenses, Net Profit)"]
    end

    subgraph Data_Layer ["Data Persistence (WAL Mode)"]
        DB[("SQLite Database: cafe.db<br/>56 Normalized Tables<br/>Immutable Audit Logs & Backups")]
    end

    POS -->|HTTP REST| REST
    KDS -->|HTTP REST| REST
    QR_MENU -->|HTTP REST| REST
    STUDIO -->|HTTP REST| REST

    REST --> AUTH
    REST --> ORDER_SRV
    REST --> KITCHEN_SRV
    REST --> RECIPE_SRV
    REST --> THEME_SRV
    REST --> FIN_SRV

    AUTH --> DB
    ORDER_SRV --> DB
    KITCHEN_SRV --> DB
    RECIPE_SRV --> DB
    THEME_SRV --> DB
    FIN_SRV --> DB

    ORDER_SRV -.->|Trigger Broadcast| WS_BUS
    KITCHEN_SRV -.->|Trigger Broadcast| WS_BUS
    RECIPE_SRV -.->|Trigger Broadcast| WS_BUS
    THEME_SRV -.->|Trigger Broadcast| WS_BUS

    WS_BUS -.->|Push: order_created, status| POS
    WS_BUS -.->|Push: order_created, item_update| KDS
    WS_BUS -.->|Push: theme_updated, menu_updated| QR_MENU
```

---

## 2. Event-Driven Sync Architecture (POS ↔ Kitchen ↔ Inventory ↔ Customer Menu)

When a customer or cashier interacts with the system, atomic transactions ensure data consistency across all four modules:

```mermaid
sequenceDiagram
    autonumber
    actor Cashier as POS Cashier / Customer
    participant POS as POS Interface
    participant API as Express API Server
    participant DB as SQLite (cafe.db)
    participant WS as WebSocket Bus (/ws)
    participant KDS as Kitchen Display Screen
    participant Menu as Customer Digital Menu

    Cashier->>POS: Adds items to Cart & Confirms Order
    POS->>API: POST /api/orders { items, table_id, type }
    Note over API,DB: Begin Database Transaction
    API->>DB: INSERT into orders (order_number, total, status='pending')
    API->>DB: INSERT into order_items (price snapshots)
    API->>DB: INSERT into kitchen_tickets (status='pending')
    Note over API,DB: Commit Order Transaction
    API->>WS: broadcast('order_created', { order_id, order_number })
    WS-->>KDS: Push 'order_created' (Audio Chime Triggers)
    WS-->>POS: Push 'order_created' (Updates Tables & Running Bill)

    KDS->>API: PUT /api/kitchen/:id/status { status: 'preparing' }
    API->>DB: UPDATE kitchen_tickets SET status='preparing'
    API->>WS: broadcast('kitchen_ticket_updated', { id, status: 'preparing' })
    WS-->>POS: Order tile changes color to preparing

    Cashier->>POS: Collects Payment (Cash/UPI/Card)
    POS->>API: POST /api/payments { order_id, amount, method }
    Note over API,DB: Begin Payment & Inventory Transaction
    API->>DB: INSERT into payments
    API->>DB: UPDATE orders SET payment_status='paid'
    loop For each item in order
        API->>DB: Query recipe_ingredients for menu_item_id
        API->>DB: UPDATE inventory_items SET current_stock = current_stock - (qty * recipe_qty)
        API->>DB: INSERT into stock_movements (type='deduction', reason='sale')
    end
    Note over API,DB: Commit Payment Transaction
    API->>WS: broadcast('payment_recorded', { order_id })
    API->>WS: broadcast('inventory_updated', {})
    
    opt Stock Below Threshold
        API->>WS: broadcast('stock_alert', { item_name, current_stock })
    end
```

---

## 3. Offline-First Synchronization Architecture (Local POS vs. Online QR Menu)

### 3.1 The Architectural Challenge
In retail food and beverage operations, internet broadband can experience temporary outages. If the billing engine relies on external cloud servers, a severed internet connection freezes counter operations, causing lost revenue and customer frustration. Conversely, if offline bills and online QR orders operate on disconnected databases without synchronization, data divergence occurs.

### 3.2 Implemented Offline Design Principles
1. **Local POS is the Absolute Single Source of Truth (SSOT)**:
   - The primary backend (`server.js`) runs locally on the counter PC (`http://localhost:5000` or local LAN IP `192.168.1.xxx:5000`).
   - If external internet disconnects, the cafe counter PC, local kitchen display tablet (on same local Wi-Fi), and customer phones connected to cafe Wi-Fi continue running with zero latency.
2. **Idempotent Order Confirmation**:
   - Every order generated by clients carries a client-generated UUID (`client_order_uuid`) or timestamped device key.
   - If an order submission packet is retransmitted upon connection recovery, the backend checks:
     ```sql
     SELECT id FROM orders WHERE client_order_uuid = ?;
     ```
     If the record exists, the request returns the existing order reference without double-billing or duplicate stock deduction.
3. **Public Cloud Customer QR Menu Sync Strategy**:
   - The public digital menu (e.g., hosted on Netlify or custom domain `townsidecafe.in`) can serve menu browsing statically from cached CDN snapshots.
   - When public internet is active, a lightweight sync webhook or WebSocket tunnel relays live out-of-stock dish flags and daily festival themes from the local POS to the public CDN.
   - If internet is down, customer devices in the cafe connect directly to the cafe's internal Wi-Fi SSID (`Townside-Guest`), routing directly to `http://192.168.1.100:5000`, bypassing public internet entirely.

---

## 4. WebSocket Event Bus Protocol

All messages transmitted on `/ws` follow the strict JSON payload envelope:
```json
{
  "type": "EVENT_NAME",
  "payload": { ... },
  "ts": "2026-11-05T18:25:00.000Z"
}
```

### Registered Event Types
| Event Type | Producer | Consumers | Business Purpose |
| :--- | :--- | :--- | :--- |
| `order_created` | POS / QR Menu | KDS, POS, Tables | Notifies kitchen of new incoming order; plays audio alert |
| `order_updated` | POS / KDS | POS, KDS | Updates order status (e.g. cancelled, modified) |
| `kitchen_ticket_updated`| KDS | POS, KDS | Syncs prep status (pending ➔ preparing ➔ ready) |
| `kitchen_item_updated`  | KDS | POS, KDS | Checks off individual dish prep in multi-item orders |
| `payment_recorded`      | POS | Dashboard, Orders | Real-time sales counter increment and receipt stamp |
| `inventory_updated`     | Recipe Engine | Inventory, Stock | Alerts cashier and manager of recalculated stock balances |
| `menu_updated`          | Admin / Studio| POS, Customer Menu | Instant price or availability update on live menu |
| `theme_updated`         | Theme Studio  | Customer Menu, Admin| Real-time theme switch (colors, particles, festival banner) |
| `shoutouts_updated`     | Admin | Customer Menu | Live update of customer shoutouts / testimonials |
| `claims_updated`        | POS / Scanner | Marketing Module | Real-time redemption of Instagram / Google review discounts |

---

## 5. Security & Permission Boundaries

1. **Role-Based Access Control (RBAC)**:
   - `admin`: Full unrestricted access to finance, profit/loss, staff salaries, theme publishing, and system configuration.
   - `manager`: Access to inventory, purchase orders, menu updates, and staff attendance.
   - `cashier`: Restricted to POS billing, customer creation, and receipt reprint.
   - `kitchen`: Restricted to Kitchen Display System (KDS) order statuses.
2. **Master Dynamic Passcode Guard**:
   - Critical operations (such as deleting an ingredient, deleting a menu item, voiding a paid order, or wiping inventory) cannot be executed by UI clicks alone.
   - The UI invokes `requirePasscodeAuth(action, callback)` which triggers a secure pin modal. The backend validates this against the dynamic hash in `settings`.
3. **Presentation-Only Theme Sandbox**:
   - Theme Studio Schema v2.0 strictly rejects `<script>`, `eval()`, `onload`, external `@import`, and non-scoped selectors.
   - Themes can modify presentation (colors, typography, hero banners, 6 food discs, Diya lighting) but have zero capability to execute scripts or alter billing calculations.

