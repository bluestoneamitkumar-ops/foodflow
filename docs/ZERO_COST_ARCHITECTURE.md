# Zero-Cost Architecture

## Stack

| Layer | Technology | Cost | Notes |
|-------|-----------|------|-------|
| Runtime | Node.js | Free | LTS |
| Framework | Express v5 | Free | MIT |
| Database | SQLite + better-sqlite3 | Free | File-based, zero config |
| Real-time | WebSocket (`ws`) | Free | Server-sent updates |
| Frontend | Vanilla JS + HTML/CSS | Free | No build step, no framework |
| Images | Local files | Free | Served from disk |

## No Paid Integrations

The system deliberately avoids all third-party paid services:

- **Payments**: All payments recorded manually (cash, UPI, card terminal). No Stripe, Razorpay, or PayPal integration. UPI ID displayed for manual payment.
- **Delivery**: No delivery API (Zomato, Swiggy, etc.). All delivery orders tracked manually.
- **Email/SMS**: No notification service. Real-time updates via local WebSocket only.
- **Printing**: Browser `window.print()` for receipts. No thermal printer API.
- **Hosting**: Self-hosted on local machine. No cloud hosting required.

## Data Flow

```
Client (browser) ──HTTP──> Express API ──SQLite──> cafe.db (local file)
       │                              │
       └────WebSocket─────────────────┘ (real-time broadcast)
```

## Database Schema

Core tables: `users`, `categories`, `menu_items`, `inventory_items`, `recipes`, `recipe_ingredients`, `tables`, `settings`, `orders`, `order_items`, `order_item_customizations`, `payments`, `refunds`, `staff`, `expenses`, `stock_movements`, `kitchen_tickets`, `timers`, `audit_log`, `backup_log`, `integrations`.

## Security

- Passwords stored in plain text (demo system; change for production)
- No authentication middleware beyond login check
- CORS enabled for local network access
- SQLite WAL mode for concurrent reads
- Foreign keys enabled

## Backup & Restore

- Backups stored locally in `backend/backups/`
- SQLite WAL checkpoint before file copy for consistency
- Verify endpoint checks backup integrity by opening read-only
- Restore copies backup over live database (server restart required)

## Scalability Notes

- Single-file SQLite database limits concurrent writes
- Suitable for single-cafe use (1-5 terminals)
- For multiple locations, replicate the entire stack per site
