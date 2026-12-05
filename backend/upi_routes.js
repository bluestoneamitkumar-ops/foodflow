const QRCode = require('qrcode');
const http = require('http');
const https = require('https');
const security = require('./security');

/**
 * ⚡ Antigravity Multi-Cafe SaaS — UPI Payment Gateway Engine
 * Powered by NPCI Dynamic UPI Specifications & mynkdev-21/upi-gateway (appnk.site) Integration
 */
function setupUPIRoutes(app, db, waGateway, broadcast, auditLog) {

  const { getCafeSettings, updateCafeSettings, getActiveCafeId } = require('./database');
  const recentUPIAlerts = [];

  function recordUPIAlert(alert) {
    recentUPIAlerts.unshift({ ...alert, cafe_id: alert.cafe_id || getActiveCafeId('townside'), detectedAt: Date.now() });
    const cutoff = Date.now() - 20 * 60 * 1000;
    while (recentUPIAlerts.length > 50 || (recentUPIAlerts.length && recentUPIAlerts[recentUPIAlerts.length - 1].detectedAt < cutoff)) {
      recentUPIAlerts.pop();
    }
  }

  function settleOrderAsUPIPaid(order, utrRef, sourceLabel = 'UPI Auto-Detect') {
    if (!order) return null;
    const cleanUTR = (utrRef || 'UPI-VERIFIED').trim();
    const paidAmt = Number(order.total || 0);
    const nextStatus = (order.kitchen_status === 'ready' || order.kitchen_status === 'served') ? 'completed' : (order.status || 'active');

    db.prepare(`
      UPDATE orders SET
        status = ?,
        payment_status = 'paid',
        payment_method = 'upi',
        amount_paid = ?,
        amount_due = 0,
        upi_ref = ?,
        upi_status = 'verified',
        updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(nextStatus, paidAmt, cleanUTR, order.id);

    try {
      const orderCafeId = order.cafe_id || getActiveCafeId('townside');
      const existingPay = db.prepare("SELECT id FROM payments WHERE order_id = ? AND method = 'upi' AND amount >= ?").get(order.id, paidAmt);
      if (!existingPay && paidAmt > 0) {
        db.prepare('INSERT INTO payments (cafe_id, order_id, amount, method, reference, notes, created_at) VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)')
          .run(orderCafeId, order.id, paidAmt, 'upi', cleanUTR, sourceLabel);
      }
    } catch (_) {}

    const updatedOrder = db.prepare('SELECT * FROM orders WHERE id = ?').get(order.id);
    const updatedCafeId = updatedOrder?.cafe_id || order.cafe_id || getActiveCafeId('townside');
    const timeStr = new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' });

    if (typeof broadcast === 'function') {
      const evtPayload = {
        cafe_id: updatedCafeId,
        payment_method: 'upi',
        order_id: updatedOrder.id,
        order_number: updatedOrder.order_number,
        amount: paidAmt,
        utr: cleanUTR,
        source: sourceLabel,
        time: timeStr
      };
      broadcast('PAYMENT_RECEIVED', evtPayload);
      broadcast('payment_recorded', { cafe_id: updatedCafeId, order_id: updatedOrder.id, order_number: updatedOrder.order_number, amount: paidAmt, method: 'upi', new_amount_paid: paidAmt, payment_status: 'paid', utr: cleanUTR });
    }

    if (typeof auditLog === 'function') {
      auditLog(1, sourceLabel, 'PAYMENT_UPI_SETTLED', 'billing', updatedOrder.id, null, null,
        `₹${paidAmt.toFixed(2)} settled via UPI (UTR: ${cleanUTR}, Source: ${sourceLabel})`, 'UPI Engine');
    }

    if (typeof app.locals?.dispatchPostPaymentCustomerNotifications === 'function') {
      setTimeout(() => {
        app.locals.dispatchPostPaymentCustomerNotifications(updatedOrder.id).catch(() => {});
      }, 200);
    }

    return updatedOrder;
  }

  function parseAndMatchUPIAlert(input = {}, fallbackCafeId = null) {
    const rawText = String(input.text || input.message || '').trim();
    const explicitAmount = Number(input.amount || 0);
    const explicitOrderIdent = input.order_id || input.order_number || null;
    const cafeId = input.cafe_id || fallbackCafeId || getActiveCafeId('townside');

    const lower = rawText.toLowerCase();
    const isPaymentKeywords = /(credited|received|paid|upi|utr|rrn|gpay|phonepe|paytm|bhim|cred|vpa)/i.test(lower);
    if (!explicitAmount && !isPaymentKeywords) {
      return { isPaymentAlert: false, detected: false };
    }

    let amount = explicitAmount > 0 ? explicitAmount : 0;
    if (!amount && rawText) {
      const amtMatch = rawText.match(/(?:rs\.?|inr|₹)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i) ||
        rawText.match(/([0-9][0-9,]*(?:\.[0-9]{1,2})?)\s*(?:rs|inr|₹|credited|received|paid)/i);
      if (amtMatch) {
        amount = parseFloat(amtMatch[1].replace(/,/g, '')) || 0;
      }
    }

    let utr = String(input.utr || input.bank_ref_no || input.rrn || '').trim();
    if (!utr && rawText) {
      const utrMatch = rawText.match(/(?:utr|rrn|ref(?:\s*no)?|upi\s*ref|txn)[:\s#-]*([a-zA-Z0-9]{8,22})/i) ||
        rawText.match(/\b(\d{12})\b/);
      if (utrMatch) utr = utrMatch[1];
    }

    if (amount <= 0 && !utr && !explicitOrderIdent) {
      return { isPaymentAlert: isPaymentKeywords, detected: false };
    }

    let matchedOrder = null;
    if (explicitOrderIdent) {
      matchedOrder = db.prepare("SELECT * FROM orders WHERE (id = ? OR order_number = ?) AND cafe_id = ? AND status != 'voided'").get(explicitOrderIdent, explicitOrderIdent, cafeId);
    }
    if (!matchedOrder && amount > 0) {
      const candidates = db.prepare(`
        SELECT * FROM orders
        WHERE cafe_id = ?
          AND payment_status != 'paid'
          AND status != 'voided'
          AND datetime(created_at) >= datetime('now', '-60 minutes')
        ORDER BY id DESC LIMIT 15
      `).all(cafeId);
      matchedOrder = candidates.find(o => Math.abs(Number(o.total || 0) - amount) <= 1.0) || null;
    }

    const alertObj = {
      cafe_id: cafeId,
      amount,
      utr: utr || `UPI-AUTO-${Date.now().toString().slice(-6)}`,
      app: input.app || (/phonepe/i.test(lower) ? 'PhonePe' : (/gpay|google pay/i.test(lower) ? 'GPay' : (/paytm/i.test(lower) ? 'Paytm' : 'UPI'))),
      raw: rawText.slice(0, 200),
      sender: input.sender || 'Alert Hook',
      order_number: explicitOrderIdent || (matchedOrder ? matchedOrder.order_number : null),
      matched_order_id: matchedOrder ? matchedOrder.id : null,
      consumed: Boolean(matchedOrder)
    };
    recordUPIAlert(alertObj);

    if (matchedOrder && matchedOrder.payment_status !== 'paid') {
      const updated = settleOrderAsUPIPaid(matchedOrder, alertObj.utr, `${alertObj.app} Auto-Detect`);
      return {
        isPaymentAlert: true,
        detected: true,
        matched: true,
        matched_order_id: updated.id,
        order_number: updated.order_number,
        amount: Number(updated.total),
        utr: alertObj.utr,
        source: alertObj.app
      };
    }

    return {
      isPaymentAlert: true,
      detected: true,
      matched: false,
      amount: alertObj.amount,
      utr: alertObj.utr,
      source: alertObj.app
    };
  }

  if (app.locals) {
    app.locals.processUPIAlert = parseAndMatchUPIAlert;
  }

  // Helper: Get active cafe UPI configuration
  function getUPIConfig(cafeId = null) {
    const targetCafeId = cafeId || getActiveCafeId('townside');
    let row = null;
    try {
      row = db.prepare("SELECT * FROM cafes WHERE id = ? OR slug = ?").get(targetCafeId, targetCafeId);
    } catch (_) { }

    let setting = null;
    try {
      setting = getCafeSettings(targetCafeId);
    } catch (_) { }

    const upiId = (setting && setting.upi_id) || (row && row.upi_id) || '';
    const merchantName = (setting && setting.upi_merchant_name) || (row && row.upi_merchant_name) || (setting && setting.cafe_name) || (row && row.name) || 'Cafe POS';
    const gatewayUrl = (setting && setting.upi_gateway_url) || 'https://appnk.site';
    const apiKey = (setting && setting.upi_gateway_api_key) || '';
    const apiSecret = (setting && setting.upi_gateway_api_secret) || '';
    const gatewayMode = (setting && setting.upi_gateway_mode) || 'direct_upi';

    return {
      upi_id: upiId,
      upi_merchant_name: merchantName,
      upi_gateway_url: gatewayUrl,
      upi_gateway_api_key: apiKey,
      upi_gateway_api_secret: apiSecret,
      upi_gateway_mode: gatewayMode
    };
  }

  // 1. GET /api/upi/config
  app.get('/api/upi/config', (req, res) => {
    try {
      const cfg = getUPIConfig();
      res.json({
        success: true,
        upi_id: cfg.upi_id,
        upi_merchant_name: cfg.upi_merchant_name,
        upi_gateway_url: cfg.upi_gateway_url,
        upi_gateway_mode: cfg.upi_gateway_mode,
        has_api_key: Boolean(cfg.upi_gateway_api_key),
        has_api_secret: Boolean(cfg.upi_gateway_api_secret),
        supported_apps: ['GPay', 'PhonePe', 'Paytm', 'BHIM', 'Amazon Pay', 'CRED']
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 2. POST /api/upi/config
  app.post('/api/upi/config', (req, res) => {
    try {
      const {
        upi_id,
        upi_merchant_name,
        upi_gateway_url,
        upi_gateway_api_key,
        upi_gateway_api_secret,
        upi_gateway_mode,
        cafe_id
      } = req.body;

      const cleanUpiId = (upi_id || '').trim();
      const cleanMerchant = (upi_merchant_name || '').trim();
      const cleanUrl = (upi_gateway_url || 'https://appnk.site').trim();
      const cleanMode = (upi_gateway_mode || 'direct_upi').trim();

      if (!cleanUpiId) {
        return res.status(400).json({ success: false, error: 'Merchant UPI ID is required (e.g. yourbusiness@okaxis)' });
      }

      const targetCafeId = cafe_id || req.cafeId || getActiveCafeId('townside');
      updateCafeSettings(targetCafeId, {
        upi_id: cleanUpiId,
        upi_merchant_name: cleanMerchant || 'Cafe POS',
        upi_gateway_url: cleanUrl,
        ...(upi_gateway_api_key !== undefined ? { upi_gateway_api_key } : {}),
        ...(upi_gateway_api_secret !== undefined ? { upi_gateway_api_secret } : {}),
        upi_gateway_mode: cleanMode
      });

      res.json({
        success: true,
        message: 'UPI Payment Gateway configuration updated successfully!'
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 3. POST /api/upi/generate-qr
  // Generates Dynamic Amount-Embedded UPI QR Code & Intent Strings
  app.post('/api/upi/generate-qr', async (req, res) => {
    try {
      const {
        amount,
        order_id,
        order_number,
        customer_name,
        customer_phone,
        note,
        cafe_id,
        upi_id,
        upi_merchant_name
      } = req.body;

      const numAmount = parseFloat(amount || 0);

      // Tenant comes from the verified request context, never from the body. Only signed-in staff with
      // UPI permission may preview a different VPA (settings screen); the public always gets the configured one.
      const canOverride = !!(req.authUser && security.hasPermission(req.authUser.role, 'upi', req.authUser.is_super_admin, req.cafeId));
      const cfg = getUPIConfig(req.cafeId || cafe_id);
      const activeVpa = String((canOverride && upi_id) || cfg.upi_id || '').trim();
      const activeMerchant = String((canOverride && upi_merchant_name) || cfg.upi_merchant_name || 'Cafe').trim();
      if (!activeVpa) {
        return res.status(400).json({ success: false, error: 'UPI payments are not configured for this business yet.' });
      }
      const displayOrderNo = order_number || order_id || ('ORD-' + Date.now());
      const txNote = note || `Order #${displayOrderNo} - ${activeMerchant}`;

      // NPCI UPI Specification URI
      // Format: upi://pay?pa={vpa}&pn={name}&am={amount}&cu=INR&tn={note}&tr={ref}
      // CRITICAL: pa must have literal '@' and not '%40' for PhonePe, GPay, Paytm, BHIM scanner recognition
      const cleanNote = (txNote || 'Cafe Payment').replace(/[^\w\s]/g, '').trim().slice(0, 30);
      let upiQuery = `pa=${activeVpa}&pn=${encodeURIComponent(activeMerchant)}&cu=INR`;
      if (numAmount > 0) {
        upiQuery += `&am=${numAmount.toFixed(2)}`;
      }
      if (cleanNote) {
        upiQuery += `&tn=${encodeURIComponent(cleanNote)}`;
      }

      const upiString = `upi://pay?${upiQuery}`;

      // Generate High-Resolution QR Code Data URL
      const qrDataUrl = await QRCode.toDataURL(upiString, {
        errorCorrectionLevel: 'M',
        margin: 2,
        scale: 7,
        color: {
          dark: '#000000',
          light: '#ffffff'
        }
      });

      // App-specific intent deep links for mobile devices
      const rawQuery = `?${upiQuery}`;
      const appIntents = {
        gpay: `gpay://upi/pay${rawQuery}`,
        phonepe: `phonepe://pay${rawQuery}`,
        paytm: `paytmmp://pay${rawQuery}`,
        bhim: `upi://pay${rawQuery}`,
        cred: `cred://upi/pay${rawQuery}`,
        generic: upiString
      };

      // Optional: If self-hosted mynkdev-21/upi-gateway or appnk.site is configured with API keys
      let gatewayOrder = null;
      if (cfg.upi_gateway_mode === 'gateway_api' && cfg.upi_gateway_api_key && cfg.upi_gateway_api_secret) {
        try {
          gatewayOrder = await callExternalUPIGateway(cfg, {
            amount: numAmount.toFixed(2),
            order_id: String(displayOrderNo),
            customer_mobile: (customer_phone || '').replace(/\D/g, '').slice(-10) || '9999999999',
            customer_name: customer_name || 'Walk-in Guest',
            note: txNote
          });
        } catch (gwErr) {
          console.warn('[UPI Gateway] External API call fallback to direct UPI:', gwErr.message);
        }
      }

      res.json({
        success: true,
        order_id: displayOrderNo,
        amount: numAmount.toFixed(2),
        currency: '₹',
        upi_id: activeVpa,
        merchant_name: activeMerchant,
        upi_string: upiString,
        qr_data_url: qrDataUrl,
        app_intents: appIntents,
        gateway_mode: cfg.upi_gateway_mode,
        gateway_order: gatewayOrder,
        supported_apps: [
          { name: 'Google Pay', key: 'gpay', icon: '🔵' },
          { name: 'PhonePe', key: 'phonepe', icon: '🟣' },
          { name: 'Paytm', key: 'paytm', icon: '🔷' },
          { name: 'BHIM', key: 'bhim', icon: '🟠' },
          { name: 'Amazon Pay', key: 'amazon', icon: '🟡' },
          { name: 'CRED', key: 'cred', icon: '⚫' }
        ]
      });
    } catch (err) {
      console.error('[UPI QR Error]:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 3b. GET /api/upi/qr-image
  // Returns raw PNG image buffer for <img> tags in thermal receipts and bills
  app.get('/api/upi/qr-image', async (req, res) => {
    try {
      const amount = parseFloat(req.query.amount || 0);
      const orderId = req.query.order_id || ('ORD-' + Date.now());
      const canOverride = !!(req.authUser && security.hasPermission(req.authUser.role, 'upi', req.authUser.is_super_admin, req.cafeId));
      const cfg = getUPIConfig(req.cafeId || req.query.cafe_id);
      const activeVpa = String((canOverride && (req.query.vpa || req.query.upi_id)) || cfg.upi_id || '').trim();
      const activeMerchant = String((canOverride && (req.query.pn || req.query.merchant_name)) || cfg.upi_merchant_name || 'Cafe').trim();
      if (!activeVpa) {
        return res.status(404).json({ success: false, error: 'UPI payments are not configured for this business yet.' });
      }

      const cleanNote = (req.query.note || `Bill - ${activeMerchant}`).replace(/[^\w\s]/g, '').trim().slice(0, 30);
      let upiQuery = `pa=${activeVpa}&pn=${encodeURIComponent(activeMerchant)}&cu=INR`;
      if (amount > 0) upiQuery += `&am=${amount.toFixed(2)}`;
      if (cleanNote) upiQuery += `&tn=${encodeURIComponent(cleanNote)}`;
      const upiString = `upi://pay?${upiQuery}`;

      const buffer = await QRCode.toBuffer(upiString, {
        type: 'png',
        errorCorrectionLevel: 'M',
        margin: 1,
        scale: 6
      });

      res.type('png').send(buffer);
    } catch (err) {
      res.status(500).send('Error generating QR code');
    }
  });

  // 4. POST /api/upi/verify-payment
  // Verifies UPI payment (via UTR reference or Gateway hook) and marks order settled
  app.post('/api/upi/verify-payment', async (req, res) => {
    try {
      const cafeId = req.cafeId || getActiveCafeId('townside');
      const {
        order_id,
        order_number,
        utr_ref,
        amount,
        cashier_name
      } = req.body;

      const targetId = order_id || order_number;
      if (!targetId) {
        return res.status(400).json({ success: false, error: 'Order reference is required.' });
      }

      // Check if order exists in database for this cafe tenant
      let existingOrder = null;
      try {
        existingOrder = db.prepare("SELECT * FROM orders WHERE (id = ? OR order_number = ?) AND cafe_id = ?").get(targetId, targetId, cafeId);
      } catch (_) { }

      if (!existingOrder) {
        return res.status(404).json({ success: false, error: 'Order not found for this cafe' });
      }

      const cleanUTR = (utr_ref || '').trim();
      const updated = settleOrderAsUPIPaid(existingOrder, cleanUTR || 'UPI-APP-CONFIRMED', cashier_name || req.authUser?.name || 'POS Cashier');
      return res.json({
        success: true,
        order_id: updated.id,
        order_number: updated.order_number,
        payment_method: 'upi',
        utr: cleanUTR || 'UPI-APP-CONFIRMED',
        message: '🎉 Payment successfully verified & order settled via UPI!'
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 4b. GET /api/upi/payment-status/:orderIdentifier
  // Live auto-detection polling endpoint: checks DB payment state, recent UPI credit alerts, and optional gateway API
  app.get('/api/upi/payment-status/:orderIdentifier', async (req, res) => {
    try {
      const ident = req.params.orderIdentifier;
      const cafeId = req.cafeId || req.query.cafe_id || getActiveCafeId('townside');
      const expectedAmt = parseFloat(req.query.amount || 0);
      const cfg = getUPIConfig(cafeId);

      let order = null;
      if (ident && ident !== 'LIVE' && ident !== 'NEW') {
        order = db.prepare('SELECT * FROM orders WHERE (id = ? OR order_number = ?) AND cafe_id = ?').get(ident, ident, cafeId);
      }

      // 1. Check if order is already settled via webhook or payment alert
      if (order && order.payment_status === 'paid') {
        return res.json({
          success: true,
          paid: true,
          status: 'paid',
          payment_method: order.payment_method || 'upi',
          utr: order.upi_ref || 'UPI-CONFIRMED',
          amount: Number(order.total || expectedAmt),
          order_id: order.id,
          order_number: order.order_number,
          source: 'database_webhook',
          gateway_mode: cfg.upi_gateway_mode
        });
      }

      // 2. Check recent unconsumed UPI credit alerts matching THIS cafe + order or exact amount (within 15 mins)
      const targetAmt = expectedAmt > 0 ? expectedAmt : (order ? Number(order.total || 0) : 0);
      const cutoff = Date.now() - 15 * 60 * 1000;
      const matchingAlert = recentUPIAlerts.find(a =>
        !a.consumed &&
        a.detectedAt >= cutoff &&
        String(a.cafe_id || cafeId) === String(cafeId) && (
          (ident && a.order_number && String(a.order_number) === String(ident)) ||
          (targetAmt > 0 && a.amount > 0 && Math.abs(a.amount - targetAmt) <= 1.0)
        )
      );

      if (matchingAlert) {
        matchingAlert.consumed = true;
        if (order) {
          settleOrderAsUPIPaid(order, matchingAlert.utr, `${matchingAlert.app} Alert Auto-Detect`);
        }
        return res.json({
          success: true,
          paid: true,
          status: 'paid',
          payment_method: 'upi',
          utr: matchingAlert.utr,
          amount: targetAmt || matchingAlert.amount,
          order_id: order ? order.id : ident,
          order_number: order ? order.order_number : ident,
          source: `auto_alert_${matchingAlert.app}`,
          gateway_mode: cfg.upi_gateway_mode
        });
      }

      // 3. Query external UPI gateway status API if configured with live API keys
      if (cfg.upi_gateway_mode === 'gateway_api' && cfg.upi_gateway_api_key && cfg.upi_gateway_api_secret && ident && ident !== 'LIVE' && ident !== 'NEW') {
        try {
          const gwStatus = await checkExternalUPIGatewayStatus(cfg, order ? order.order_number : ident);
          const sLower = String(gwStatus?.status || gwStatus?.data?.status || '').toLowerCase();
          if (sLower === 'success' || sLower === 'completed' || sLower === 'paid') {
            const utr = gwStatus?.utr || gwStatus?.data?.utr || gwStatus?.data?.upi_txn_id || 'GW-AUTO-CONFIRMED';
            if (order) settleOrderAsUPIPaid(order, utr, 'Gateway API Poll');
            return res.json({
              success: true,
              paid: true,
              status: 'paid',
              payment_method: 'upi',
              utr,
              amount: targetAmt,
              order_id: order ? order.id : ident,
              order_number: order ? order.order_number : ident,
              source: 'gateway_api',
              gateway_mode: cfg.upi_gateway_mode
            });
          }
        } catch (_) { }
      }

      res.json({
        success: true,
        paid: false,
        status: order ? order.payment_status : 'pending',
        gateway_mode: cfg.upi_gateway_mode
      });
    } catch (err) {
      res.status(500).json({ success: false, paid: false, error: err.message });
    }
  });

  // 4c. POST /api/upi/auto-detect-alert
  // Receives bank SMS / PhonePe / GPay / Paytm notification alerts (Tasker/Webhook/Forwarder)
  app.post('/api/upi/auto-detect-alert', (req, res) => {
    try {
      if (!req.isVerifiedUpiWebhook && !req.authUser) {
        return res.status(401).json({ success: false, error: 'Authentication or valid webhook secret required' });
      }
      const cafeId = req.cafeId || req.body?.cafe_id || getActiveCafeId('townside');
      const result = parseAndMatchUPIAlert(req.body || {}, cafeId);
      res.json({ success: true, ...result });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 5. POST /api/upi/webhook
  // Webhook receiver for mynkdev-21/upi-gateway (appnk.site) automated notifications
  app.post('/api/upi/webhook', (req, res) => {
    try {
      if (!req.isVerifiedUpiWebhook && !req.authUser) {
        return res.status(401).json({ success: false, error: 'Authentication or valid webhook secret required' });
      }
      const payload = req.body || {};
      const cafeId = req.cafeId || payload.cafe_id || getActiveCafeId('townside');

      const orderNo = payload.order_id || payload.order_number || payload.merchant_order_id;
      const status = (payload.status || '').toLowerCase();
      const utr = payload.utr || payload.bank_ref_no || payload.rrn || '';
      const amount = Number(payload.amount || 0);

      if (status === 'success' || status === 'completed' || status === 'paid') {
        let matched = orderNo ? db.prepare("SELECT * FROM orders WHERE (order_number = ? OR id = ?) AND cafe_id = ?").get(orderNo, orderNo, cafeId) : null;
        if (!matched && amount > 0) {
          const candidates = db.prepare("SELECT * FROM orders WHERE cafe_id = ? AND payment_status != 'paid' AND status != 'voided' ORDER BY id DESC LIMIT 10").all(cafeId);
          matched = candidates.find(o => Math.abs(Number(o.total || 0) - amount) <= 1.0) || null;
        }
        if (matched) {
          settleOrderAsUPIPaid(matched, utr || 'WEBHOOK-CONFIRMED', 'Gateway Webhook');
        } else if (amount > 0) {
          parseAndMatchUPIAlert({ cafe_id: cafeId, amount, utr: utr || 'WEBHOOK-CONFIRMED', order_number: orderNo, text: `UPI paid ₹${amount}` }, cafeId);
        }
      }

      res.status(200).json({ status: 'ok', received: true });
    } catch (err) {
      console.error('[UPI Webhook Error]:', err);
      res.status(500).json({ status: 'error', message: err.message });
    }
  });
}

function checkExternalUPIGatewayStatus(cfg, orderId) {
  return new Promise((resolve, reject) => {
    try {
      const url = new URL('/api/v1/check-order-status', cfg.upi_gateway_url);
      const isHttps = url.protocol === 'https:';
      const client = isHttps ? https : http;
      const bodyData = JSON.stringify({ order_id: String(orderId) });
      const options = {
        hostname: url.hostname,
        port: url.port || (isHttps ? 443 : 80),
        path: url.pathname + url.search,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(bodyData),
          'X-Api-Key': cfg.upi_gateway_api_key,
          'X-Api-Secret': cfg.upi_gateway_api_secret,
          'Accept': 'application/json'
        },
        timeout: 2500
      };
      const req = client.request(options, (res) => {
        let resData = '';
        res.on('data', c => resData += c);
        res.on('end', () => {
          try { resolve(JSON.parse(resData)); } catch (_) { resolve({}); }
        });
      });
      req.on('error', reject);
      req.on('timeout', () => { req.destroy(); reject(new Error('Status poll timed out')); });
      req.write(bodyData);
      req.end();
    } catch (e) { reject(e); }
  });
}

// Helper: Call external mynkdev-21 / appnk.site UPI Gateway
function callExternalUPIGateway(cfg, orderData) {
  return new Promise((resolve, reject) => {
    try {
      const url = new URL('/api/v1/orders', cfg.upi_gateway_url);
      const isHttps = url.protocol === 'https:';
      const client = isHttps ? https : http;

      const bodyData = JSON.stringify({
        amount: orderData.amount,
        order_id: orderData.order_id,
        customer_mobile: orderData.customer_mobile,
        customer_name: orderData.customer_name,
        remark: orderData.note
      });

      const options = {
        hostname: url.hostname,
        port: url.port || (isHttps ? 443 : 80),
        path: url.pathname + url.search,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(bodyData),
          'X-Api-Key': cfg.upi_gateway_api_key,
          'X-Api-Secret': cfg.upi_gateway_api_secret,
          'Accept': 'application/json'
        },
        timeout: 4000
      };

      const req = client.request(options, (res) => {
        let resData = '';
        res.on('data', chunk => resData += chunk);
        res.on('end', () => {
          try {
            resolve(JSON.parse(resData));
          } catch (_) {
            resolve({ raw: resData, status: res.statusCode });
          }
        });
      });

      req.on('error', reject);
      req.on('timeout', () => {
        req.destroy();
        reject(new Error('Gateway request timed out'));
      });

      req.write(bodyData);
      req.end();
    } catch (e) {
      reject(e);
    }
  });
}

module.exports = { setupUPIRoutes };
