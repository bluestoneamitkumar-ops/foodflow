# Frontend Audit — Townside Cafe Admin

## Source files
- admin/index.html (~234KB), admin/admin.js (~295KB), admin/admin.css

## Backend API groups present (verified)
Auth/passcode, settings, AI/theme, dashboard stats, categories, attributes/options, menu items, inventory, recipes, orders/payments/refunds, customers, staff/attendance/salary, suppliers/POs, expenses, stock movements, kitchen tickets, tables, backup, integrations, audit log.

## Module status (high-level)
- Dashboard: WORKING (stats endpoint)
- POS/Billing: WORKING (orders/payment APIs)
- Order Management: WORKING
- Table Management: WORKING
- Menu Management: WORKING (CRUD)
- Categories: WORKING (CRUD)
- Recipe Management: WORKING
- Inventory: WORKING
- Stock Movements: WORKING
- Purchases/Suppliers: WORKING
- Expenses: WORKING
- Sales/Reports/PL: PARTIALLY (depends on data)
- Staff/Attendance/Salary: WORKING
- Customers: WORKING
- QR Menu: PARTIALLY (public theme endpoint)
- Branch Management: NOT IMPLEMENTED (single branch)
- Settings: WORKING
- Roles/Permissions: PARTIALLY (passcode-based)
- Attributes Master: WORKING (backend verified)

## Notes
No frontend code changes made. Server running on port 5000.
