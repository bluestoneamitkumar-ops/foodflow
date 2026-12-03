-- ============================================================================
-- TOWNSIDE CAFE MANAGEMENT SYSTEM — POSTGRESQL / SUPABASE PRODUCTION SCHEMA
-- Location: Bhatwan, Pathankot, Punjab, India
-- Currency: INR (Stored as NUMERIC(10, 2))
-- Timezone: Asia/Kolkata
-- Architecture: Supabase / PostgreSQL Enterprise Database
-- ============================================================================

-- Enable UUID extension
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- 1. ENUMS
DO $$ BEGIN
    CREATE TYPE order_type_enum AS ENUM ('dine_in', 'takeaway', 'delivery');
EXCEPTION
    WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
    CREATE TYPE order_status_enum AS ENUM ('active', 'completed', 'voided', 'cancelled');
EXCEPTION
    WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
    CREATE TYPE kitchen_status_enum AS ENUM ('pending', 'preparing', 'ready', 'served', 'cancelled');
EXCEPTION
    WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
    CREATE TYPE payment_status_enum AS ENUM ('unpaid', 'partial', 'paid', 'refunded');
EXCEPTION
    WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
    CREATE TYPE payment_mode_enum AS ENUM ('cash', 'upi', 'card', 'split', 'bank_transfer');
EXCEPTION
    WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
    CREATE TYPE stock_movement_type_enum AS ENUM ('in', 'out', 'waste', 'recipe_deduction', 'adjustment');
EXCEPTION
    WHEN duplicate_object THEN null;
END $$;

-- 2. MENU CATEGORIES
CREATE TABLE IF NOT EXISTS menu_categories (
    id SERIAL PRIMARY KEY,
    name VARCHAR(100) NOT NULL UNIQUE,
    slug VARCHAR(100) NOT NULL UNIQUE,
    icon VARCHAR(50) DEFAULT '🍽️',
    color VARCHAR(20) DEFAULT '#2e7d52',
    sort_order INT DEFAULT 0,
    created_at TIMESTAMPTZ DEFAULT (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata'),
    updated_at TIMESTAMPTZ DEFAULT (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata')
);

-- 3. MENU ITEMS
CREATE TABLE IF NOT EXISTS menu_items (
    id SERIAL PRIMARY KEY,
    category_id INT REFERENCES menu_categories(id) ON DELETE SET NULL,
    category_name VARCHAR(100),
    name VARCHAR(150) NOT NULL,
    size VARCHAR(50),
    description TEXT,
    ingredients_summary TEXT,
    serving_quantity VARCHAR(100),
    making_cost_inr NUMERIC(10, 2) NOT NULL DEFAULT 0.00 CHECK (making_cost_inr >= 0),
    selling_price_inr NUMERIC(10, 2) NOT NULL CHECK (selling_price_inr >= 0),
    profit_inr NUMERIC(10, 2) GENERATED ALWAYS AS (selling_price_inr - making_cost_inr) STORED,
    profit_margin_pct NUMERIC(6, 2),
    prep_time_minutes INT DEFAULT 10,
    is_veg BOOLEAN DEFAULT TRUE,
    is_available BOOLEAN DEFAULT TRUE,
    is_featured BOOLEAN DEFAULT FALSE,
    show_on_kds BOOLEAN DEFAULT TRUE,
    created_at TIMESTAMPTZ DEFAULT (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata'),
    updated_at TIMESTAMPTZ DEFAULT (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata')
);

-- 4. INVENTORY / RAW INGREDIENTS
CREATE TABLE IF NOT EXISTS ingredients (
    id SERIAL PRIMARY KEY,
    name VARCHAR(150) NOT NULL UNIQUE,
    unit VARCHAR(50) NOT NULL, -- 'kg', 'liters', 'pcs', 'can', 'pack', 'gm', 'ml'
    current_stock NUMERIC(12, 3) NOT NULL DEFAULT 0.000 CHECK (current_stock >= 0),
    min_stock_alert NUMERIC(12, 3) NOT NULL DEFAULT 0.000,
    cost_per_unit_inr NUMERIC(10, 2) NOT NULL DEFAULT 0.00 CHECK (cost_per_unit_inr >= 0),
    supplier_name VARCHAR(150),
    created_at TIMESTAMPTZ DEFAULT (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata'),
    updated_at TIMESTAMPTZ DEFAULT (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata')
);

-- 5. MASTER PREPARATION RECIPES
CREATE TABLE IF NOT EXISTS recipes (
    id SERIAL PRIMARY KEY,
    preparation_name VARCHAR(150) NOT NULL UNIQUE,
    menu_item_id INT REFERENCES menu_items(id) ON DELETE SET NULL,
    yield_quantity NUMERIC(10, 2) DEFAULT 1.00,
    yield_unit VARCHAR(50) DEFAULT 'serving',
    ingredients_and_measurements TEXT NOT NULL,
    process_instructions TEXT NOT NULL,
    estimated_cost_inr NUMERIC(10, 2) DEFAULT 0.00 CHECK (estimated_cost_inr >= 0),
    created_at TIMESTAMPTZ DEFAULT (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata'),
    updated_at TIMESTAMPTZ DEFAULT (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata')
);

-- 6. RECIPE INGREDIENTS JUNCTION (For automated inventory deduction)
CREATE TABLE IF NOT EXISTS recipe_ingredients (
    id SERIAL PRIMARY KEY,
    recipe_id INT NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
    ingredient_id INT NOT NULL REFERENCES ingredients(id) ON DELETE RESTRICT,
    quantity_required NUMERIC(12, 3) NOT NULL CHECK (quantity_required > 0),
    unit VARCHAR(50) NOT NULL,
    notes VARCHAR(200)
);

-- 7. DINE-IN TABLES
CREATE TABLE IF NOT EXISTS tables (
    id SERIAL PRIMARY KEY,
    table_number VARCHAR(20) NOT NULL UNIQUE,
    capacity INT NOT NULL DEFAULT 4,
    status VARCHAR(20) DEFAULT 'free' CHECK (status IN ('free', 'occupied', 'reserved')),
    current_order_id INT,
    created_at TIMESTAMPTZ DEFAULT (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata')
);

-- 8. CUSTOMERS (CRM & Loyalty)
CREATE TABLE IF NOT EXISTS customers (
    id SERIAL PRIMARY KEY,
    name VARCHAR(150) NOT NULL,
    phone VARCHAR(20) UNIQUE,
    email VARCHAR(150),
    address TEXT,
    loyalty_points INT DEFAULT 0,
    total_orders INT DEFAULT 0,
    total_spent_inr NUMERIC(12, 2) DEFAULT 0.00,
    last_visit TIMESTAMPTZ,
    created_at TIMESTAMPTZ DEFAULT (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata')
);

-- 9. SUPPLIERS
CREATE TABLE IF NOT EXISTS suppliers (
    id SERIAL PRIMARY KEY,
    name VARCHAR(150) NOT NULL,
    contact_person VARCHAR(150),
    phone VARCHAR(20),
    email VARCHAR(150),
    gstin VARCHAR(50),
    address TEXT,
    created_at TIMESTAMPTZ DEFAULT (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata')
);

-- 10. ORDERS
CREATE TABLE IF NOT EXISTS orders (
    id SERIAL PRIMARY KEY,
    order_number VARCHAR(50) NOT NULL UNIQUE,
    type order_type_enum NOT NULL DEFAULT 'dine_in',
    table_id INT REFERENCES tables(id) ON DELETE SET NULL,
    customer_id INT REFERENCES customers(id) ON DELETE SET NULL,
    customer_name VARCHAR(150),
    customer_phone VARCHAR(20),
    subtotal_inr NUMERIC(10, 2) NOT NULL DEFAULT 0.00 CHECK (subtotal_inr >= 0),
    tax_inr NUMERIC(10, 2) NOT NULL DEFAULT 0.00 CHECK (tax_inr >= 0),
    discount_inr NUMERIC(10, 2) NOT NULL DEFAULT 0.00 CHECK (discount_inr >= 0),
    total_inr NUMERIC(10, 2) NOT NULL CHECK (total_inr >= 0),
    payment_status payment_status_enum NOT NULL DEFAULT 'unpaid',
    payment_mode payment_mode_enum DEFAULT 'cash',
    amount_paid_inr NUMERIC(10, 2) DEFAULT 0.00 CHECK (amount_paid_inr >= 0),
    amount_due_inr NUMERIC(10, 2) DEFAULT 0.00 CHECK (amount_due_inr >= 0),
    order_status order_status_enum NOT NULL DEFAULT 'active',
    kitchen_status kitchen_status_enum NOT NULL DEFAULT 'pending',
    notes TEXT,
    is_sample_data BOOLEAN DEFAULT FALSE,
    created_at TIMESTAMPTZ DEFAULT (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata'),
    updated_at TIMESTAMPTZ DEFAULT (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata')
);

-- 11. ORDER LINE ITEMS
CREATE TABLE IF NOT EXISTS order_items (
    id SERIAL PRIMARY KEY,
    order_id INT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    menu_item_id INT REFERENCES menu_items(id) ON DELETE SET NULL,
    item_name VARCHAR(150) NOT NULL,
    size VARCHAR(50),
    qty INT NOT NULL CHECK (qty > 0),
    unit_price_inr NUMERIC(10, 2) NOT NULL CHECK (unit_price_inr >= 0),
    line_total_inr NUMERIC(10, 2) NOT NULL CHECK (line_total_inr >= 0),
    kitchen_status kitchen_status_enum DEFAULT 'pending',
    notes VARCHAR(250)
);

-- 12. EXPENSES
CREATE TABLE IF NOT EXISTS expenses (
    id SERIAL PRIMARY KEY,
    date DATE NOT NULL DEFAULT CURRENT_DATE,
    category VARCHAR(100) NOT NULL,
    description TEXT NOT NULL,
    amount_inr NUMERIC(10, 2) NOT NULL CHECK (amount_inr >= 0),
    payment_mode payment_mode_enum DEFAULT 'upi',
    remarks_bill_no VARCHAR(150),
    bill_invoice_url TEXT,
    is_sample_data BOOLEAN DEFAULT FALSE,
    created_at TIMESTAMPTZ DEFAULT (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata')
);

-- 13. DAILY FINANCIAL SUMMARIES
CREATE TABLE IF NOT EXISTS daily_summaries (
    id SERIAL PRIMARY KEY,
    date DATE NOT NULL UNIQUE,
    total_orders INT DEFAULT 0,
    total_sales_inr NUMERIC(12, 2) DEFAULT 0.00,
    total_expenses_inr NUMERIC(12, 2) DEFAULT 0.00,
    net_cashflow_inr NUMERIC(12, 2) DEFAULT 0.00,
    notes TEXT,
    created_at TIMESTAMPTZ DEFAULT (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata'),
    updated_at TIMESTAMPTZ DEFAULT (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata')
);

-- 14. INVENTORY TRANSACTIONS / AUDIT
CREATE TABLE IF NOT EXISTS inventory_transactions (
    id SERIAL PRIMARY KEY,
    ingredient_id INT NOT NULL REFERENCES ingredients(id) ON DELETE RESTRICT,
    type stock_movement_type_enum NOT NULL,
    quantity NUMERIC(12, 3) NOT NULL,
    unit_cost_inr NUMERIC(10, 2),
    total_cost_inr NUMERIC(12, 2),
    reason VARCHAR(250),
    reference_order_id INT REFERENCES orders(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ DEFAULT (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata')
);

-- 15. INDEXES FOR HIGH PERFORMANCE
CREATE INDEX IF NOT EXISTS idx_menu_items_category ON menu_items(category_id);
CREATE INDEX IF NOT EXISTS idx_orders_created_at ON orders(created_at);
CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(order_status);
CREATE INDEX IF NOT EXISTS idx_order_items_order ON order_items(order_id);
CREATE INDEX IF NOT EXISTS idx_expenses_date ON expenses(date);
CREATE INDEX IF NOT EXISTS idx_daily_summaries_date ON daily_summaries(date);
CREATE INDEX IF NOT EXISTS idx_inventory_tx_ingredient ON inventory_transactions(ingredient_id);
