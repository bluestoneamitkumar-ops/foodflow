# TOWNSIDE CAFE — COMPREHENSIVE DATABASE AUDIT (PHASE 0)
**Database Engine:** SQLite 3 (via `better-sqlite3` v11.7.0)  
**Configuration:** `PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;`  
**Database File:** `Menu/backend/cafe.db` (1.28 MB) | `cafe.db-wal` (1.03 MB)  
**Total Tables:** 56 active tables | **Integrity Status:** Verified Healthy  

---

## 1. Complete Schema & Table Inventory

The following table documents all 56 tables present in `cafe.db`, their active row count, column count, and core responsibilities:

| # | Table Name | Rows | Columns | Primary Key / Key Columns | Domain |
| :--- | :--- | :---: | :---: | :--- | :--- |
| 1 | `users` | 2 | 6 | `id` (email, password, role) | Authentication |
| 2 | `settings` | 1 | 41 | `id` (cafe_name, gst, passcodes, active_theme) | System Config |
| 3 | `audit_log` | 232 | 11 | `id` (actor_id, action, entity_type, diff_json) | Security Audit |
| 4 | `backup_log` | 5 | 6 | `id` (filename, path, size_bytes, status) | Maintenance |
| 5 | `categories` | 18 | 8 | `id` (name, slug, color, icon, sort_order) | Catalog |
| 6 | `subcategories` | 0 | 7 | `id` (category_id, name, slug, active) | Catalog |
| 7 | `menu_items` | 188 | 14 | `id` (category_id, name, price, cost, veg) | Catalog |
| 8 | `attributes` | 0 | 5 | `id` (name, slug, applies_to) | Catalog |
| 9 | `attribute_values` | 0 | 5 | `id` (attribute_id, name, price_modifier) | Catalog |
| 10 | `item_attributes` | 0 | 3 | `id` (menu_item_id, attribute_id) | Catalog |
| 11 | `menu_attributes` | 10 | 8 | `id` (name, code, field_type, category_ids) | Catalog |
| 12 | `menu_attribute_options` | 24 | 6 | `id` (attribute_id, label, price_delta) | Catalog |
| 13 | `category_theme_overrides` | 18 | 7 | `id` (category_id, theme_config, css) | Presentation |
| 14 | `tables` | 10 | 6 | `id` (table_number, capacity, status) | Table Management |
| 15 | `orders` | 29 | 25 | `id` (order_number, type, table_id, total, status) | Billing & Sales |
| 16 | `order_items` | 41 | 10 | `id` (order_id, menu_item_id, qty, unit_price) | Billing & Sales |
| 17 | `order_item_customizations` | 0 | 5 | `id` (order_item_id, customization_type, name) | Billing & Sales |
| 18 | `payments` | 19 | 8 | `id` (order_id, amount, method, reference) | Billing & Sales |
| 19 | `refunds` | 5 | 6 | `id` (order_id, amount, reason, refunded_by) | Billing & Sales |
| 20 | `cash_reconciliation` | 0 | 14 | `id` (business_date, opening_cash, cash_sales) | Financial Control |
| 21 | `kitchen_tickets` | 37 | 9 | `id` (order_id, ticket_number, items, status) | Kitchen Display |
| 22 | `timers` | 37 | 10 | `id` (order_id, table_id, duration_seconds) | Kitchen Display |
| 23 | `inventory_items` | 61 | 10 | `id` (name, unit, current_stock, min_stock, cost) | Inventory |
| 24 | `stock_movements` | 95 | 7 | `id` (inventory_item_id, type, quantity, reason) | Inventory |
| 25 | `suppliers` | 7 | 11 | `id` (name, contact_person, phone, email) | Inventory |
| 26 | `purchase_orders` | 0 | 17 | `id` (po_number, supplier_id, order_date, total) | Inventory |
| 27 | `purchase_order_items` | 0 | 9 | `id` (po_id, inventory_item_id, item_name, qty) | Inventory |
| 28 | `recipes` | 40 | 5 | `id` (menu_item_id, yield_qty, instructions) | Recipe Engine |
| 29 | `recipe_ingredients` | 264 | 5 | `id` (recipe_id, inventory_item_id, quantity, unit) | Recipe Engine |
| 30 | `food_costing_log` | 0 | 8 | `id` (menu_item_id, recipe_version, calculated_cost) | Recipe Engine |
| 31 | `staff` | 3 | 13 | `id` (name, role, email, phone, salary) | HR & Staff |
| 32 | `attendance` | 0 | 10 | `id` (staff_id, date, check_in, check_out, status) | HR & Staff |
| 33 | `salary_payments` | 0 | 14 | `id` (staff_id, month, base_salary, net_paid) | HR & Staff |
| 34 | `expenses` | 1 | 13 | `id` (category, amount, description, date, status) | Financial Control |
| 35 | `expense_categories` | 14 | 6 | `id` (name, icon, active, sort_order) | Financial Control |
| 36 | `customers` | 4 | 12 | `id` (name, phone, email, address, visits) | CRM & Loyalty |
| 37 | `customer_feedback` | 2 | 11 | `id` (customer_name, rating_food, rating_service) | CRM & Loyalty |
| 38 | `customer_shoutouts` | 4 | 11 | `id` (person_name, message, rating, is_featured) | CRM & Loyalty |
| 39 | `combo_offers` | 24 | 27 | `id` (name, code, category, price, discount_pct) | Marketing |
| 40 | `social_reward_rules` | 9 | 15 | `id` (title, platform, reward_type, min_bill) | Marketing |
| 41 | `social_reward_claims` | 8 | 15 | `id` (rule_id, customer_name, coupon_code, status) | Marketing |
| 42 | `whatsapp_templates` | 2 | 6 | `id` (template_key, title, body_text) | Marketing |
| 43 | `themes` | 18 | 9 | `id` (name, slug, occasion, status, config) | Theme Engine |
| 44 | `theme_versions` | 19 | 7 | `id` (theme_id, label, config, css) | Theme Engine |
| 45 | `saved_themes` | 1 | 13 | `id` (name, theme_key, author, theme_config) | Theme Engine |
| 46 | `theme_draft` | 1 | 7 | `id` (theme_name, theme_json, custom_css) | Theme Engine |
| 47 | `theme_history` | 55 | 11 | `id` (theme_name, theme_version, author, action) | Theme Engine |
| 48 | `theme_assets` | 0 | 11 | `id` (theme_id, asset_type, storage_key, url) | Asset Pipeline |
| 49 | `theme_audit` | 0 | 7 | `id` (action, actor_id, theme_id, version) | Theme Engine |
| 50 | `theme_publications` | 3 | 8 | `id` (theme_id, version, published_by, starts_at) | Theme Engine |
| 51 | `festival_schedules` | 18 | 13 | `id` (festival_name, festival_date, theme_id) | Festival Auto-Pilot |
| 52 | `festival_scheduler_state` | 1 | 6 | `id` (enabled, last_tick, last_applied_theme_id) | Festival Auto-Pilot |
| 53 | `ai_assistant_chats` | 4 | 5 | `id` (role, message, context_page, created_at) | AI Subsystem |
| 54 | `ai_generation_history` | 7 | 14 | `id` (provider, model, module, prompt, response) | AI Subsystem |
| 55 | `ai_usage_log` | 3 | 9 | `id` (date, provider, request_count, token_input) | AI Subsystem |
| 56 | `integrations` | 2 | 7 | `id` (name, type, enabled, config) | Integrations |

---

## 2. Relational Entity Domain Clusters

### 2.1 POS Billing & Orders Cluster
```
tables (id)
   │
   └── orders (id, table_id, order_number, total, status, payment_status)
         ├── order_items (id, order_id, menu_item_id, qty, unit_price)
         │     └── order_item_customizations (id, order_item_id, name, price_adjustment)
         ├── payments (id, order_id, amount, method, reference)
         ├── refunds (id, order_id, amount, reason, refunded_by)
         ├── kitchen_tickets (id, order_id, status, ticket_number)
         └── timers (id, order_id, duration_seconds)
```

### 2.2 Menu, Recipe & Inventory Cluster
```
categories (id)
   │
   └── menu_items (id, category_id, name, price, cost)
         │
         └── recipes (id, menu_item_id, yield_qty)
               │
               └── recipe_ingredients (id, recipe_id, inventory_item_id, quantity)
                     │
                     └── inventory_items (id, name, unit, current_stock, cost_per_unit)
                           ├── stock_movements (id, inventory_item_id, type, quantity)
                           └── purchase_order_items (id, po_id, inventory_item_id)
                                 └── purchase_orders (id, supplier_id, po_number)
                                       └── suppliers (id, name, phone)
```

### 2.3 Theme Studio & Indian Festival Scheduler Cluster
```
themes (id, slug, name, occasion, status, config)
   ├── festival_schedules (id, festival_name, festival_date, theme_id, days_before, days_after)
   │     └── festival_scheduler_state (id, enabled, last_tick, last_applied_theme_id)
   ├── theme_versions (id, theme_id, label, config, css)
   ├── theme_history (id, theme_name, theme_version, theme_json, custom_css, status, action)
   └── theme_publications (id, theme_id, version, published_by)
```

---

## 3. Data Integrity & Safety Invariants
1. **Foreign Key Enforcement**: `db.pragma('foreign_keys = ON')` ensures cascade deletes only where appropriate (e.g. deleting a draft recipe deletes its ingredient rows, but deleting a menu item NEVER corrupts historical `order_items`).
2. **Snapshot Pricing**: `order_items` stores copies of `unit_price` at the instant of order creation. If a menu price is adjusted later in Menu Management, previous sales and receipts remain unchanged.
3. **Transaction Immutability**: `stock_movements`, `audit_log`, `payments`, and `theme_history` are append-only. No operational controller deletes historical audit entries.
4. **Theme Sandbox Zero-Touch Guarantee**: The `themeRoutes.js` and `themeValidator.js` controllers operate exclusively on `settings`, `themes`, `theme_history`, and `festival_schedules`. Under no circumstances can theme editing modify prices, stock quantities, or order totals.

