'use strict';

/**
 * Multi-Region SaaS Billing & Payment Gateway Adapter
 * Supports Stripe (International) & Razorpay (India) via configured API keys.
 * NEVER stores credit/debit card numbers or CVV on disk.
 */

const crypto = require('crypto');
const env = require('../config/env');

function getConfiguredProviders() {
  return {
    stripe: {
      enabled: Boolean(env.stripeSecretKey),
      webhook_configured: Boolean(env.stripeWebhookSecret),
      regions: ['GLOBAL', 'US', 'EU', 'UK', 'AU', 'SG', 'AE']
    },
    razorpay: {
      enabled: Boolean(env.razorpayKeyId && env.razorpayKeySecret),
      webhook_configured: Boolean(env.razorpayWebhookSecret),
      regions: ['IN']
    }
  };
}

async function createCheckoutIntent({ cafeId, plan, billingCycle = 'monthly', provider = 'auto', currency = 'USD', successUrl, cancelUrl }) {
  const chosen = provider === 'auto'
    ? (String(currency).toUpperCase() === 'INR' ? 'razorpay' : 'stripe')
    : provider;

  const amountMajor = billingCycle === 'annual'
    ? Number(currency === 'INR' ? plan.price_inr_annual : plan.price_usd_annual)
    : Number(currency === 'INR' ? plan.price_inr_monthly : plan.price_usd_monthly);

  const reference = `sub_${chosen}_${cafeId}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;

  if (chosen === 'stripe' && env.stripeSecretKey) {
    const params = new URLSearchParams();
    params.set('mode', 'subscription');
    params.set('success_url', successUrl || `${env.publicBaseUrl || 'http://localhost:5000'}/admin/?billing=success&ref=${reference}`);
    params.set('cancel_url', cancelUrl || `${env.publicBaseUrl || 'http://localhost:5000'}/admin/?billing=cancelled`);
    params.set('client_reference_id', `${cafeId}:${plan.code}:${billingCycle}`);
    params.set('metadata[cafe_id]', cafeId);
    params.set('metadata[plan_code]', plan.code);
    params.set('metadata[billing_cycle]', billingCycle);
    params.set('line_items[0][quantity]', '1');
    params.set('line_items[0][price_data][currency]', currency.toLowerCase());
    params.set('line_items[0][price_data][unit_amount]', String(Math.round(amountMajor * 100)));
    params.set('line_items[0][price_data][recurring][interval]', billingCycle === 'annual' ? 'year' : 'month');
    params.set('line_items[0][price_data][product_data][name]', `FoodFlow — ${plan.name}`);

    const resp = await fetch(`${env.stripeApiBase}/v1/checkout/sessions`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${env.stripeSecretKey}`,
        'Content-Type': 'application/x-www-form-urlencoded'
      },
      body: params.toString()
    });
    const session = await resp.json();
    if (!resp.ok) throw new Error(session?.error?.message || 'Stripe checkout session creation failed');
    return {
      mode: 'live',
      provider: 'stripe',
      reference: session.id,
      checkout_url: session.url,
      amount: amountMajor,
      currency
    };
  }

  if (chosen === 'razorpay' && env.razorpayKeyId && env.razorpayKeySecret) {
    const auth = Buffer.from(`${env.razorpayKeyId}:${env.razorpayKeySecret}`).toString('base64');
    const resp = await fetch(`${env.razorpayApiBase}/v1/orders`, {
      method: 'POST',
      headers: {
        'Authorization': `Basic ${auth}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        amount: Math.round(amountMajor * 100),
        currency: 'INR',
        receipt: reference.slice(0, 40),
        notes: { cafe_id: cafeId, plan_code: plan.code, billing_cycle: billingCycle }
      })
    });
    const order = await resp.json();
    if (!resp.ok) throw new Error(order?.error?.description || 'Razorpay order creation failed');
    return {
      mode: 'live',
      provider: 'razorpay',
      reference: order.id,
      razorpay_key_id: env.razorpayKeyId,
      amount: amountMajor,
      currency: 'INR'
    };
  }

  // Safe local/staging fallback when payment keys are not configured yet (zero card handling)
  return {
    mode: 'test_pending_keys',
    provider: chosen,
    reference,
    checkout_url: null,
    amount: amountMajor,
    currency,
    missing_env: chosen === 'stripe' ? ['STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET'] : ['RAZORPAY_KEY_ID', 'RAZORPAY_KEY_SECRET', 'RAZORPAY_WEBHOOK_SECRET']
  };
}

/**
 * rawBody must be the exact bytes the gateway sent (server.js keeps them as req.rawBody for
 * /api/billing/webhook). Re-serialised JSON does not match the gateway's signature.
 */
function verifyWebhookSignature(provider, rawBody, headers) {
  if (typeof rawBody !== 'string' || !rawBody) return false;
  const payload = rawBody;
  if (provider === 'stripe') {
    if (!env.stripeWebhookSecret) return false;
    const sigHeader = String(headers['stripe-signature'] || '');
    const parts = Object.fromEntries(sigHeader.split(',').map(p => p.split('=')));
    if (!parts.t || !parts.v1) return false;
    // Reject replays older than 5 minutes (Stripe's own default tolerance)
    if (Math.abs(Date.now() / 1000 - Number(parts.t)) > 300) return false;
    const expected = crypto.createHmac('sha256', env.stripeWebhookSecret).update(`${parts.t}.${payload}`).digest('hex');
    const a = Buffer.from(parts.v1, 'utf8');
    const b = Buffer.from(expected, 'utf8');
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }
  if (provider === 'razorpay') {
    if (!env.razorpayWebhookSecret) return false;
    const sig = String(headers['x-razorpay-signature'] || '');
    const expected = crypto.createHmac('sha256', env.razorpayWebhookSecret).update(payload).digest('hex');
    const a = Buffer.from(sig, 'utf8');
    const b = Buffer.from(expected, 'utf8');
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }
  return false;
}

module.exports = {
  getConfiguredProviders,
  createCheckoutIntent,
  verifyWebhookSignature
};
