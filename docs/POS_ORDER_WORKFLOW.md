# POS Order Workflow

## Overview
This document describes the end-to-end order lifecycle in the Townside Cafe zero-cost management system.

## Order States

| State | Meaning | Allowed Transitions |
|-------|---------|---------------------|
| `NEW` | Order created, not yet started | → PREPARING |
| `PREPARING` | Kitchen is preparing the order | → READY |
| `READY` | Order is ready for pickup/serving | → SERVED, COMPLETED |
| `SERVED` | Order has been served to customer | → COMPLETED |
| `COMPLETED` | Order fully closed | (terminal) |
| `voided` | Order cancelled before completion | (terminal) |

Payment states: `unpaid` → `partial` → `paid` → `refunded`

## POS Flow (Dine-in)

1. **Open POS** — Select "Dine-in", choose a free table, select staff
2. **Add items** — Tap menu tiles to add items to cart; adjust quantity with +/−
3. **Add notes** — Optional kitchen notes per item
4. **Server-side validation** — Clicking "Create Order" calls `POST /api/pos/validate-cart` which recalculates prices from the database (never trusts client totals)
5. **Order creation** — Validated cart is sent to `POST /api/orders` inside a transaction:
   - Order record inserted (status `NEW`, kitchen_status `pending`)
   - Order items inserted with price snapshots + customizations
   - Inventory deducted via recipe ingredients (exactly once at order creation)
   - Kitchen ticket created with estimated ready time
   - Prep timer created (source of truth for remaining time)
   - Table marked `occupied` with current_order_id
   - Audit log entry written
6. **Payment** — Record payment via `POST /api/payments`; updates amount_paid, amount_due, payment_status
7. **KDS workflow** — Kitchen updates ticket status via `PUT /api/kitchen/:id/status`:
   - pending → preparing → ready → served
8. **Order completion** — When status reaches `COMPLETED` or `SERVED`, table is freed and timer ended
9. **Cancellation** — Admin can cancel via `POST /api/orders/:id/cancel` (not allowed if COMPLETED/voided)
10. **Refund** — `POST /api/refunds` with audit; cannot exceed amount paid

## Key Design Principles

- **Server-side price calculation**: Client totals are ignored; prices are always recalculated from `menu_items` table
- **Inventory deducted once**: Recipe-based stock deduction happens only at order creation, not on status changes
- **Timer source of truth**: Timer `started_at` is persisted at creation; remaining time is computed server-side from wall clock
- **Double-submit prevention**: Frontend sets `posSubmitting` flag and disables the create button during order submission
- **Audit trail**: Every order create, status change, payment, refund, and cancellation is logged in `audit_log`

## API Endpoints

| Method | Endpoint | Purpose |
|--------|----------|---------|
| POST | `/api/pos/validate-cart` | Server-side cart validation & price calculation |
| POST | `/api/orders` | Create order (transactional) |
| GET | `/api/orders` | List orders with filters |
| GET | `/api/orders/:id` | Get order with items, payments, refunds |
| PUT | `/api/orders/:id` | Update order status/kitchen_status |
| POST | `/api/orders/:id/cancel` | Cancel/void an order |
| POST | `/api/payments` | Record a payment |
| POST | `/api/refunds` | Record a refund |
| GET | `/api/kitchen` | List kitchen tickets (KDS) |
| PUT | `/api/kitchen/:id/status` | Update kitchen ticket status |
| GET | `/api/reports/timer-status` | Timer remaining/overdue status |
