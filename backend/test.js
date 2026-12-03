const http = require('http');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

const PORT = 5000;
const BASE = `http://localhost:${PORT}`;
let passed = 0;
let failed = 0;
let serverProc = null;

function req(method, url, body) {
  if (!url.startsWith('http')) url = BASE + url;
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const opts = {
      hostname: u.hostname,
      port: u.port || PORT,
      path: u.pathname + u.search,
      method,
      headers: { 'Content-Type': 'application/json' },
    };
    const r = http.request(opts, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => {
        try { resolve({ status: res.statusCode, body: JSON.parse(data) }); }
        catch { resolve({ status: res.statusCode, body: data }); }
      });
    });
    r.on('error', reject);
    if (body) r.write(JSON.stringify(body));
    r.end();
  });
}

function assert(cond, msg) {
  if (cond) { passed++; console.log(`  PASS: ${msg}`); }
  else { failed++; console.log(`  FAIL: ${msg}`); }
}

async function waitForServer(retries = 30) {
  for (let i = 0; i < retries; i++) {
    try {
      await req('GET', `${BASE}/api/dashboard/stats`);
      return true;
    } catch { await new Promise(r => setTimeout(r, 500)); }
  }
  return false;
}

async function runTests() {
  console.log('=== Townside Cafe API Test Suite ===\n');

  // ── 1. Login success ──
  console.log('1. Authentication');
  const loginRes = await req('POST', `${BASE}/api/auth/login`, {
    email: 'admin@townsidecafe.in', password: 'admin123',
  });
  assert(loginRes.status === 200, 'Admin login returns 200');
  assert(loginRes.body.user && (loginRes.body.user.role === 'admin' || loginRes.body.user.role === 'owner'), 'Admin user has admin or owner role');
  assert(loginRes.body.token, 'Login returns token');

  // ── 2. Login failure ──
  const badLogin = await req('POST', `${BASE}/api/auth/login`, {
    email: 'admin@townsidecafe.in', password: 'wrong',
  });
  assert(badLogin.status === 401, 'Wrong password returns 401');

  // ── 3. Dashboard stats ──
  console.log('\n2. Dashboard');
  const stats = await req('GET', `${BASE}/api/dashboard/stats`);
  assert(stats.status === 200, 'Dashboard stats returns 200');
  assert(typeof stats.body.totalSales === 'number', 'Has totalSales');
  assert(typeof stats.body.totalOrders === 'number', 'Has totalOrders');
  assert(typeof stats.body.lowStock === 'number', 'Has lowStock');
  assert(typeof stats.body.kitchenPending === 'number', 'Has kitchenPending');
  assert(typeof stats.body.freeTables === 'number', 'Has freeTables');
  assert(Array.isArray(stats.body.recentOrders), 'Has recentOrders array');
  assert(Array.isArray(stats.body.lowStockItems), 'Has lowStockItems array');

  // ── 4. Menu ──
  console.log('\n3. Menu');
  const menu = await req('GET', `${BASE}/api/menu`);
  assert(menu.status === 200, 'Menu returns 200');
  assert(Array.isArray(menu.body) && menu.body.length > 0, 'Returns menu items');
  assert(menu.body[0].category_name, 'Items include category_name');
  const veggie = menu.body.find(m => m.name === 'Veggie Burger') || menu.body[0];

  // ── 5. Tables ──
  console.log('\n4. Tables');
  const tables = await req('GET', `${BASE}/api/tables`);
  assert(tables.status === 200, 'Tables returns 200');
  assert(Array.isArray(tables.body), 'Returns tables array');
  assert(tables.body.some(t => t.table_number === 'T1'), 'Has table T1');

  // ── 6. POS validate-cart ──
  console.log('\n5. POS validate-cart');
  const validateRes = await req('POST', `${BASE}/api/pos/validate-cart`, {
    items: [{ menu_item_id: veggie.id, qty: 2, notes: 'No onions', customizations: [] }],
    discount: 0,
    tax_rate_override: 5,
    staff_id: 1,
  });
  assert(validateRes.status === 200, 'Validate cart returns 200');
  assert(validateRes.body.subtotal === veggie.price * 2, `Subtotal = ${veggie.price} * 2 = ${veggie.price * 2}`);
  assert(validateRes.body.tax === Math.round(veggie.price * 2 * 0.05 * 100) / 100, `Tax = 5% of subtotal`);
  assert(validateRes.body.total === Math.round(veggie.price * 2 * 1.05 * 100) / 100, `Total correct`);
  assert(validateRes.body.items[0].name === veggie.name, 'Item name correct');
  assert(validateRes.body.items[0].unit_price === veggie.price, 'Unit price correct');

  // ── 7. POS validate-cart rejects unavailable ──
  const badValidate = await req('POST', `${BASE}/api/pos/validate-cart`, {
    items: [{ menu_item_id: 99999, qty: 1 }],
    discount: 0,
  });
  assert(badValidate.status === 400, 'Rejects unavailable item with 400');

  // Seed a recipe for Veggie Burger using Mozzarella Cheese
  const recipeRes = await req('POST', `${BASE}/api/recipes`, {
    menu_item_id: veggie.id,
    yield_qty: 1,
    ingredients: [
      { inventory_item_id: 1, quantity: 0.2 }, // Mozzarella Cheese (id=1)
    ],
  });
  assert(recipeRes.status === 200, 'Recipe seeded for Veggie Burger');

  // ── 8. Create order ──
  console.log('\n6. Orders');
  const beforeStock = await req('GET', `${BASE}/api/inventory`);
  const mozzarella = beforeStock.body.find(i => i.name === 'Mozzarella Cheese');
  const mozzStockBefore = mozzarella.current_stock;

  const orderRes = await req('POST', `${BASE}/api/orders`, {
    type: 'dine_in',
    table_id: 2,
    customer_name: 'Test Customer',
    customer_phone: '9999999999',
    items: [
      { menu_item_id: veggie.id, name: veggie.name, qty: 1, unit_price: veggie.price, line_total: veggie.price, notes: 'No onions', customizations: [] },
    ],
    subtotal: veggie.price,
    tax: Math.round(veggie.price * 0.05 * 100) / 100,
    discount: 0,
    total: Math.round(veggie.price * 1.05 * 100) / 100,
    amount_paid: 0,
    staff_id: 1,
    estimated_prep_time: 15,
  });
  assert(orderRes.status === 200, 'Create order returns 200');
  assert(orderRes.body.id, 'Order has id');
  assert(orderRes.body.order_number, 'Order has order_number');
  const orderId = orderRes.body.id;

  // Check inventory deducted (Mozzarella used in Veggie Burger recipe)
  const afterStock = await req('GET', `${BASE}/api/inventory`);
  const mozzAfter = afterStock.body.find(i => i.name === 'Mozzarella Cheese');
  assert(mozzAfter.current_stock < mozzStockBefore, 'Inventory deducted after order');

  // Check kitchen ticket exists
  const kitchen = await req('GET', `${BASE}/api/kitchen`);
  assert(kitchen.status === 200, 'Kitchen endpoint returns 200');
  assert(kitchen.body.some(t => t.order_id === orderId), 'Kitchen ticket created for order');

  // Check timer exists
  const timers = await req('GET', `${BASE}/api/timers`);
  assert(Array.isArray(timers.body), 'Timers returns array');
  assert(timers.body.some(t => t.order_id === orderId), 'Timer created for order');

  // Check table occupied
  const tables2 = await req('GET', `${BASE}/api/tables`);
  const t2 = tables2.body.find(t => t.id === 2);
  assert(t2.status === 'occupied', 'Table marked occupied');
  assert(t2.current_order_id === orderId, 'Table has current_order_id');

  // ── 9. Kitchen status flow ──
  console.log('\n7. Kitchen Status Flow');
  const ticket = kitchen.body.find(t => t.order_id === orderId);

  // NEW -> PREPARING
  const r1 = await req('PUT', `/api/kitchen/${ticket.id}/status`, { status: 'preparing' });
  assert(r1.status === 200, 'pending -> preparing allowed');

  // PREPARING -> READY
  const r2 = await req('PUT', `/api/kitchen/${ticket.id}/status`, { status: 'ready' });
  assert(r2.status === 200, 'preparing -> ready allowed');

  // READY -> SERVED
  const r3 = await req('PUT', `/api/kitchen/${ticket.id}/status`, { status: 'served' });
  assert(r3.status === 200, 'ready -> served allowed');

  // Order status flow: NEW -> PREPARING -> READY -> COMPLETED
  const os1 = await req('PUT', `/api/orders/${orderId}`, { status: 'PREPARING' });
  assert(os1.status === 200, 'Order NEW -> PREPARING allowed');
  const os2 = await req('PUT', `/api/orders/${orderId}`, { status: 'READY' });
  assert(os2.status === 200, 'Order PREPARING -> READY allowed');
  const os3 = await req('PUT', `/api/orders/${orderId}`, { status: 'COMPLETED' });
  assert(os3.status === 200, 'Order READY -> COMPLETED allowed');

  // Table freed after completion
  const tables3 = await req('GET', `${BASE}/api/tables`);
  const t2b = tables3.body.find(t => t.id === 2);
  assert(t2b.status === 'free', 'Table freed after order completed');
  assert(t2b.current_order_id === null, 'Table current_order_id cleared');

  // ── 10. Payment ──
  console.log('\n8. Payments');
  const order2Res = await req('POST', `${BASE}/api/orders`, {
    type: 'takeaway',
    customer_name: 'Walk-in',
    items: [{ menu_item_id: veggie.id, name: veggie.name, qty: 1, unit_price: veggie.price, line_total: veggie.price, notes: '', customizations: [] }],
    subtotal: veggie.price, tax: Math.round(veggie.price * 0.05 * 100) / 100, discount: 0, total: Math.round(veggie.price * 1.05 * 100) / 100,
    amount_paid: 0, staff_id: 1,
  });
  assert(order2Res.status === 200, 'Second order created');

  const order2Total = order2Res.body.total;
  const payRes = await req('POST', `${BASE}/api/payments`, {
    order_id: order2Res.body.id,
    amount: order2Total,
    method: 'cash',
    reference: null,
    recorded_by: 1,
  });
  assert(payRes.status === 200, 'Payment recorded returns 200');
  assert(payRes.body.amount_paid === order2Total, 'amount_paid updated');
  assert(payRes.body.payment_status === 'paid', 'payment_status = paid');

  const order2 = await req('GET', `/api/orders/${order2Res.body.id}`);
  assert(order2.body.amount_paid === order2Total, `Order amount_paid = ${order2Total}`);
  assert(order2.body.amount_due === 0, 'Order amount_due = 0');

  // ── 11. Cancel order ──
  console.log('\n9. Order Cancellation');
  const order3Res = await req('POST', `${BASE}/api/orders`, {
    type: 'dine_in',
    table_id: 3,
    items: [{ menu_item_id: veggie.id, name: veggie.name, qty: 1, unit_price: veggie.price, line_total: veggie.price, notes: '', customizations: [] }],
    subtotal: veggie.price, tax: Math.round(veggie.price * 0.05 * 100) / 100, discount: 0, total: Math.round(veggie.price * 1.05 * 100) / 100,
    amount_paid: 0, staff_id: 1,
  });
  assert(order3Res.status === 200, 'Third order created for cancel test');

  const cancelRes = await req('POST', `/api/orders/${order3Res.body.id}/cancel`, {
    reason: 'Test cancel', staff_id: 1, staff_name: 'Admin',
  });
  assert(cancelRes.status === 200, 'Cancel order returns 200');

  const order3 = await req('GET', `/api/orders/${order3Res.body.id}`);
  assert(order3.body.status === 'voided', 'Order status = voided');
  assert(order3.body.kitchen_status === 'cancelled', 'Kitchen status = cancelled');

  const tables4 = await req('GET', `${BASE}/api/tables`);
  const t3 = tables4.body.find(t => t.id === 3);
  assert(t3.status === 'free', 'Table freed after cancel');
  assert(t3.current_order_id === null, 'Table current_order_id cleared after cancel');

  // ── 12. Refund ──
  console.log('\n10. Refunds');
  const refundRes = await req('POST', `${BASE}/api/refunds`, {
    order_id: order2Res.body.id,
    amount: 10,
    reason: 'Test refund',
    refunded_by: 1,
    refunded_by_name: 'Admin',
  });
  assert(refundRes.status === 200, 'Refund recorded returns 200');

  // Refund exceeding amount paid should fail
  const overRefund = await req('POST', `${BASE}/api/refunds`, {
    order_id: order2Res.body.id,
    amount: 100,
    reason: 'Excessive',
    refunded_by: 1,
  });
  assert(overRefund.status === 400, 'Refund exceeding amount paid returns 400');

  // ── 13. Timer status ──
  console.log('\n11. Timer Status');
  const order4Res = await req('POST', `${BASE}/api/orders`, {
    type: 'dine_in',
    table_id: 4,
    items: [{ menu_item_id: 7, name: 'Masala Tea', qty: 1, unit_price: 40, line_total: 40, notes: '', customizations: [] }],
    subtotal: 40, tax: 2, discount: 0, total: 42,
    amount_paid: 0, staff_id: 1, estimated_prep_time: 1,
  });
  assert(order4Res.status === 200, 'Fourth order for timer test');

  const timerStatus = await req('GET', `${BASE}/api/reports/timer-status`);
  assert(timerStatus.status === 200, 'Timer status returns 200');
  const t4 = timerStatus.body.find(t => t.order_id === order4Res.body.id);
  assert(t4, 'Timer found for order');
  assert(typeof t4.remaining_seconds === 'number', 'Has remaining_seconds');
  assert(typeof t4.is_overdue === 'boolean', 'Has is_overdue');

  // ── 14. Backup ──
  console.log('\n12. Backup');
  const backupRes = await req('POST', `${BASE}/api/backup`);
  assert(backupRes.status === 200, 'Create backup returns 200');
  assert(backupRes.body.filename, 'Backup has filename');

const verifyRes = await req('GET', `/api/backup/verify/${backupRes.body.filename}`);
assert(verifyRes.status === 200, 'Verify backup returns 200');
assert(verifyRes.body.valid === true, 'Backup is valid: ' + JSON.stringify(verifyRes.body));

  // ── 15. Audit log ──
  console.log('\n13. Audit Log');
  const auditRes = await req('GET', `${BASE}/api/audit-log`);
  assert(auditRes.status === 200, 'Audit log returns 200');
  assert(Array.isArray(auditRes.body), 'Returns audit entries array');
  assert(auditRes.body.some(a => a.action === 'order_created'), 'Has order_created entry');

  // ── Summary ──
  console.log(`\n=== Results: ${passed} passed, ${failed} failed ===`);
  process.exit(failed > 0 ? 1 : 0);
}

// ── Start server with test database ──
process.env.CAFE_DB_NAME = 'cafe_test.db';

// Remove old test db if exists
const testDbPath = path.join(__dirname, 'cafe_test.db');
if (fs.existsSync(testDbPath)) fs.unlinkSync(testDbPath);

serverProc = spawn('node', ['server.js'], {
  cwd: path.join(__dirname),
  env: { ...process.env, CAFE_DB_NAME: 'cafe_test.db' },
  stdio: ['ignore', 'pipe', 'pipe'],
});

let serverReady = false;
serverProc.stdout.on('data', (d) => {
  const s = d.toString();
  if (s.includes('running on http://localhost:')) serverReady = true;
});
serverProc.stderr.on('data', (d) => {
  process.stderr.write(d);
});

setTimeout(async () => {
  if (!serverReady && !(await waitForServer())) {
    console.error('Server failed to start');
    serverProc.kill();
    process.exit(1);
  }
  try { await runTests(); } catch (e) { console.error('Test error:', e); process.exit(1); }
  serverProc.kill();
  // Cleanup test db
  try { fs.unlinkSync(testDbPath); } catch {}
  const shm = testDbPath + '-shm';
  const wal = testDbPath + '-wal';
  if (fs.existsSync(shm)) fs.unlinkSync(shm);
  if (fs.existsSync(wal)) fs.unlinkSync(wal);
}, 2000);
