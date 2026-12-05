/* ============================================================
   TOWNSIDE EATS v10.0 — Luxury Forest & Gold White-Label Suite
   + Dynamic Cafe Rider Payout Policy (Salary, TA, DA, Comm%, Dist)
   + Category/Item Master Toppings + Sub-Categories + Gemini AI Icons
   + Auto-Sync UPI Scanner + Partner Brand Logos + KYC Offer Letter
   ============================================================ */
'use strict';

const IS_WEB = location.protocol === 'http:' || location.protocol === 'https:';
const IMG_BASE = IS_WEB ? '/images/' : 'images/';
const API = IS_WEB ? `${location.origin}/api` : 'https://townsidecafe.in/api';
const WSU = IS_WEB ? `${location.protocol==='https:'?'wss:':'ws:'}//${location.host}/ws` : 'wss://townsidecafe.in/ws';
// Townside's advertised codes. The server accepts them for Townside only (Phase 2b), so other businesses don't show them.
const TOWNSIDE_PROMOS = { TEGA10:10, TOWNSIDE10:10, WELCOME15:15, FREEDEL:0 };
function isTownsideCafe() { const id = (typeof S !== 'undefined' && S && S.activeCafe && S.activeCafe.id) || 'townside'; return id === 'townside'; }
function activePromos() { return isTownsideCafe() ? TOWNSIDE_PROMOS : {}; }

const CAT_IMG = {
  combos:`${IMG_BASE}img_pizza.jpg`, burgers:`${IMG_BASE}img_burgers.jpg`, pasta:`${IMG_BASE}img_pasta.jpg`,
  pizza:`${IMG_BASE}img_pizza.jpg`, sandwiches:`${IMG_BASE}img_sandwiches.jpg`, garlic:`${IMG_BASE}img_garlic.jpg`,
  wraps:`${IMG_BASE}img_wraps.jpg`, maggi:`${IMG_BASE}img_maggi.jpg`, sides:`${IMG_BASE}img_sides.jpg`,
  sweets:`${IMG_BASE}img_sweets.jpg`, shakes:`${IMG_BASE}img_shakes.jpg`, mojito:`${IMG_BASE}cat_mojito.png`,
  hotcoffee:`${IMG_BASE}img_coffee.jpg`, coldcoffee:`${IMG_BASE}img_coffee.jpg`, drinks:`${IMG_BASE}img_shakes.jpg`,
  kulhad:`${IMG_BASE}img_kulhad.jpg`, tea:`${IMG_BASE}img_tea.jpg`, soup:`${IMG_BASE}img_maggi.jpg`,
};

const DEFAULT_RIDER_POLICY = {
  mode: 'distance_order',
  basePay: 30,
  baseKm: 2,
  perKmRate: 8,
  commPct: 5,
  taDaily: 60,
  daDaily: 80,
  fixedSalary: 12000,
  milestoneBonus: 150,
  milestoneTarget: 12,
};

const DEFAULT_PREF_MASTER = {
  shakes: { enabled: true, title: 'Shake Add-ons & Sweetness', options: [
    { icon:'🍫', label:'Choco Chips' }, { icon:'🍨', label:'Ice Cream Scoop' },
    { icon:'🍯', label:'Less Sugar' }, { icon:'🧊', label:'Less Ice' }, { icon:'🥛', label:'Thick Style' }
  ]},
  drinks: { enabled: true, title: 'Beverage Preferences', options: [
    { icon:'🧊', label:'Less Ice' }, { icon:'🚫', label:'No Ice' },
    { icon:'🍯', label:'Less Sugar' }, { icon:'🍋', label:'Extra Lime' }
  ]},
  hotcoffee: { enabled: true, title: 'Brew & Sweetness Style', options: [
    { icon:'☕', label:'Strong Brew' }, { icon:'🍯', label:'Less Sugar' },
    { icon:'🚫', label:'Sugar Free' }, { icon:'🔥', label:'Extra Hot' }
  ]},
  coldcoffee: { enabled: true, title: 'Cold Coffee Preferences', options: [
    { icon:'☕', label:'Strong Shot' }, { icon:'🍨', label:'Vanilla Scoop' },
    { icon:'🍫', label:'Choco Drizzle' }, { icon:'🍯', label:'Less Sugar' }, { icon:'🧊', label:'Less Ice' }
  ]},
  tea: { enabled: true, title: 'Chai Brew Style', options: [
    { icon:'🌿', label:'Extra Ginger/Elaichi' }, { icon:'☕', label:'Kadak Brew' },
    { icon:'🍯', label:'Less Sugar' }, { icon:'🔥', label:'Extra Hot' }
  ]},
  kulhad: { enabled: true, title: 'Kulhad Preferences', options: [
    { icon:'🌿', label:'Extra Masala/Ginger' }, { icon:'🍯', label:'Less Sugar' },
    { icon:'🔥', label:'Piping Hot' }, { icon:'🧀', label:'Extra Cheese' }
  ]},
  mojito: { enabled: true, title: 'Mocktail Preferences', options: [
    { icon:'🍋', label:'Extra Mint & Lime' }, { icon:'🧊', label:'Light Ice' },
    { icon:'🌶️', label:'Masala Rim' }, { icon:'🍯', label:'Mild Sweet' }
  ]},
  pizza: { enabled: true, title: 'Pizza Toppings & Crust', options: [
    { icon:'🧀', label:'Extra Cheese' }, { icon:'🌶️', label:'Peri-Peri Spicy' },
    { icon:'🌽', label:'Sweet Corn' }, { icon:'🫑', label:'Olives & Jalapeno' }, { icon:'🥣', label:'Garlic Dip' }
  ]},
  garlic: { enabled: true, title: 'Garlic Bread Add-ons', options: [
    { icon:'🧀', label:'Extra Cheese' }, { icon:'🌶️', label:'Chilli Flakes' },
    { icon:'🥣', label:'Cheesy Dip' }, { icon:'🌿', label:'Oregano Blast' }
  ]},
  burgers: { enabled: true, title: 'Burger Customizations', options: [
    { icon:'🧀', label:'Extra Cheese Slice' }, { icon:'🥣', label:'Extra Mayo' },
    { icon:'🧅', label:'No Onion' }, { icon:'🌶️', label:'Spicy Sauce' }
  ]},
  sandwiches: { enabled: true, title: 'Sandwich Prep Style', options: [
    { icon:'🧀', label:'Extra Cheese' }, { icon:'🔥', label:'Crispy Grill' },
    { icon:'🧅', label:'No Onion' }, { icon:'🥣', label:'Mint & Mayo Dip' }
  ]},
  wraps: { enabled: true, title: 'Wrap Customizations', options: [
    { icon:'🧀', label:'Cheese Melt' }, { icon:'🌶️', label:'Spicy Tandoori' },
    { icon:'🧅', label:'No Onion' }, { icon:'🥣', label:'Extra Mayo' }
  ]},
  pasta: { enabled: true, title: 'Pasta Style & Toppings', options: [
    { icon:'🧀', label:'Loaded Cheese' }, { icon:'🌶️', label:'Extra Chilli Flakes' },
    { icon:'🌿', label:'Extra Herbs' }, { icon:'🧅', label:'No Onion/Garlic' }
  ]},
  maggi: { enabled: true, title: 'Maggi Cooking Style', options: [
    { icon:'🧀', label:'Cheese Topping' }, { icon:'🧈', label:'Extra Butter' },
    { icon:'🌶️', label:'Extra Spicy' }, { icon:'🥣', label:'Soupy Style' }
  ]},
  sides: { enabled: true, title: 'Sides & Dip Options', options: [
    { icon:'🌶️', label:'Peri-Peri Masala' }, { icon:'🧀', label:'Cheese Sauce' },
    { icon:'🥣', label:'Mayo Dip' }, { icon:'🍅', label:'Extra Ketchup' }
  ]},
  sweets: { enabled: true, title: 'Dessert Add-ons', options: [
    { icon:'🍨', label:'Vanilla Scoop' }, { icon:'🍫', label:'Hot Choco Sauce' },
    { icon:'🥜', label:'Roasted Nuts' }, { icon:'🔥', label:'Serve Warm' }
  ]},
  soup: { enabled: true, title: 'Soup Preferences', options: [
    { icon:'🧈', label:'Extra Butter' }, { icon:'🌶️', label:'Crushed Pepper' },
    { icon:'🍞', label:'Crispy Croutons' }, { icon:'🔥', label:'Piping Hot' }
  ]},
  combos: { enabled: true, title: 'Combo Meal Preferences', options: [
    { icon:'🧀', label:'Extra Cheese' }, { icon:'🌶️', label:'Make Spicy' },
    { icon:'🧊', label:'Less Ice Drink' }, { icon:'🥣', label:'Extra Dip' }
  ]},
};

/* Paid add-ons are picked from the dish description, not forced on every item.
 * Admin can override these four rates from the Toppings/Preferences Master. */
const ADDON_RATES = { dip:20, topping:30, cheese:40, sauce:20 };
const ADDON_IMG_RULES = [
  { re:/garlic\s*dip/i, file:'addon-garlic-dip' },
  { re:/mayo/i, file:'addon-mayo-dip' },
  { re:/cheesy\s*dip|cheese\s*sauce|extra\s*cheese|cheese\s*slice|cheese\s*melt|loaded\s*cheese|cheese\s*topping/i, file:'addon-cheese' },
  { re:/choco\s*sauce|chocolate\s*sauce/i, file:'addon-choco-sauce' },
  { re:/oreo/i, file:'addon-oreo' },
  { re:/ice\s*cream/i, file:'addon-ice-cream' },
  { re:/peri[-\s]?peri/i, file:'addon-peri-peri' },
  { re:/masala|soupy/i, file:'addon-maggi' },
  { re:/lime|mint/i, file:'addon-lime' },
  { re:/ketchup/i, file:'addon-sauce' },
  { re:/spicy\s*sauce|chilli\s*sauce|tom[-\s]?chilli/i, file:'addon-spicy-sauce' },
  { re:/dip/i, file:'addon-dip' },
  { re:/sauce|drizzle/i, file:'addon-sauce' },
  { re:/topping|spicy|veggie/i, file:'addon-topping' }
];
function addonImg(type, label) {
  const hit = ADDON_IMG_RULES.find(r => r.re.test(String(label || '')));
  if (!hit) return '';
  const p = `/menu_images/${hit.file}.jpg?v=10`;
  return (IS_WEB ? '' : 'https://townsidecafe.in') + p;
}
const RECIPE_ADDON_SETS = {
  pizza: [
    { icon:'🧀', label:'Extra Cheese', type:'cheese' },
    { icon:'🌽', label:'Extra Veg Topping', type:'topping' },
    { icon:'🧄', label:'Garlic Dip', type:'dip' },
    { icon:'🌶️', label:'Extra Sauce', type:'sauce' }
  ],
  burger: [
    { icon:'🧀', label:'Extra Cheese Slice', type:'cheese' },
    { icon:'🥣', label:'Extra Mayo Dip', type:'dip' },
    { icon:'🌶️', label:'Extra Sauce', type:'sauce' }
  ],
  wrap: [
    { icon:'🧀', label:'Cheese Melt', type:'cheese' },
    { icon:'🥣', label:'Extra Mayo Dip', type:'dip' },
    { icon:'🌶️', label:'Spicy Sauce', type:'sauce' }
  ],
  pasta: [
    { icon:'🧀', label:'Loaded Cheese', type:'cheese' },
    { icon:'🍄', label:'Extra Veg Topping', type:'topping' },
    { icon:'🧄', label:'Garlic Dip', type:'dip' },
    { icon:'🌶️', label:'Extra Chilli Sauce', type:'sauce' }
  ],
  fries: [
    { icon:'🧀', label:'Cheese Sauce', type:'cheese' },
    { icon:'🥣', label:'Mayo Dip', type:'dip' },
    { icon:'🌶️', label:'Peri-Peri Topping', type:'topping' },
    { icon:'🍅', label:'Extra Ketchup', type:'sauce' }
  ],
  garlic: [
    { icon:'🧀', label:'Extra Cheese', type:'cheese' },
    { icon:'🥣', label:'Cheesy Dip', type:'dip' },
    { icon:'🌶️', label:'Chilli Flakes Topping', type:'topping' }
  ],
  maggi: [
    { icon:'🧀', label:'Cheese Topping', type:'cheese' },
    { icon:'🌶️', label:'Extra Masala', type:'topping' },
    { icon:'🥣', label:'Soupy Style', type:'sauce' }
  ],
  sweets: [
    { icon:'🍨', label:'Ice Cream Scoop', type:'topping' },
    { icon:'🍫', label:'Hot Choco Sauce', type:'sauce' },
    { icon:'🍪', label:'Oreo Topping', type:'topping' }
  ],
  drinks: [
    { icon:'🧊', label:'Less Ice', type:'free' },
    { icon:'🍋', label:'Extra Lime', type:'topping' },
    { icon:'🍯', label:'Less Sugar', type:'free' }
  ]
};

const S = {
  page:'home', cart:[], mode:'takeaway', table:null,
  promo:null, pdisc:0, payMethod:'upi', noCutlery:false, tip:0,
  cafes:[], activeCafe:null,
  layoutCfg:{}, riderPolicy:{...DEFAULT_RIDER_POLICY}, prefMaster:{}, addonRates:{...ADDON_RATES},
  detItem:null, detQty:1, detExtras:[], detAddons:[],
  userGps:null, riderGps:null, riderActive:false, riderWatchId:null,
  cats:[], subcats:[], items:[], cat:'all', subcat:'all', filter:'all', vegOnly:false, q:'',
  adv:{ sort:'rec', maxPrice:0, maxPrep:0 }, ordTab:'active',
  favs:[], heroItem:null,
  ws:null, pos:null, cust:null, guest:false, authTab:'login', authBusy:false,
  history:[], kds:[], kdsFilter:'all', orderItemCache:{}, seenPendingIds:new Set(),
  notifs:[], addresses:[], _addrLabel:'Home', pendingOffer:null,
  mapOrderId:null, mapState:null,
  soundOn:true, tables:[], stock:[], staff:[],
  posCart:[], posType:'dine-in', posCat:'all',
  riderTab:'pool', partnerAuth:'pos',
  otpPending:false, otpTarget:'pos', kdsTimer:null, trackTimer:null,
  assignOrderId:null, rateOrderId:null, rateStars:5,
  upiSyncTimer:null, activeSyncOrder:null, activePendingPlacedOrder:null,
  _currentKycRiderId:null,
};

document.addEventListener('DOMContentLoaded', async () => {
  window.__loaderShownAt = Date.now();
  startAppLoaderAnimation();
  load('cart'); load('pos'); load('cust'); load('orders'); load('favs');
  buildTables();
  startLiveGps();
  try {
    await fetchCafes();
    await fetchCats();
    await fetchMenu();
    await loadCafeConfig(S.activeCafe?.id || 'townside');
  } catch (e) {
    console.warn('Initial load error:', e?.message || e);
  }
  loadReviews();
  loadGallery();
  connectWS();
  updateCartUI();
  updateProfileUI();
  initEnhancements();
  if (S.pos) {
    if (S.pos.isRider) showRiderDash();
    else showDash();
  } else {
    restorePendingOtp();
  }
  const h = (location.hash || '').toLowerCase();
  if (h === '#rider') { goto('pos'); setPartnerAuthTab('rlogin'); }
  else if (h === '#hiring') { goto('pos'); setPartnerAuthTab('rsignup'); }
  else if (h === '#pos') { goto('pos'); setPartnerAuthTab('pos'); }
  else if (h === '#track') { goto('orders'); }
  hideAppLoader();
});

// ══════════════ ANDROID BACK LOCK & EXTERNAL LAUNCH ══════════════
window.handleAndroidBack = function() {
  if (S.otpPending) { toast("🔐 OTP enter karein ya 'Exit to Menu' tap karein", 'er'); return true; }
  const authEl = document.getElementById('auth-screen');
  if (authEl && authEl.classList.contains('show')) { continueAsGuest(); return true; }
  const onb = document.getElementById('onb');
  if (onb && onb.classList.contains('show')) { skipOnboarding(); return true; }
  for (const id of ['dm','com','clm','mode-m','add-dish-m','cafe-m','pos-qr-m','assign-rider-m','letter-m','rider-kyc-m','rate-m','rider-policy-m','cat-master-m','pref-master-m','notif-m','addr-m','offers-m','filt-m','ordmap-m','reserve-m','reslist-m','slip-m','coupon-m']) {
    const m = document.getElementById(id);
    if (m && m.classList.contains('open')) {
      if (id === 'pos-qr-m') closePosQrModal();
      else if (id === 'ordmap-m') closeOrderMap();
      else m.classList.remove('open');
      return true;
    }
  }
  if (S.page !== 'home') { goto('home'); return true; }
  return false;
};

function openExternal(url) {
  if (window.AndroidBridge && window.AndroidBridge.openExternalUrl) {
    window.AndroidBridge.openExternalUrl(url);
  } else {
    window.location.href = url;
  }
}

function restorePendingOtp() {
  try {
    const raw = localStorage.getItem('ts_otp_pending');
    if (!raw) return;
    const p = JSON.parse(raw);
    if (p && p.phone && (Date.now() - p.ts) < 15 * 60 * 1000) {
      S.otpPending = true;
      S.otpTarget = p.target || 'pos';
      setPartnerAuthTab('pos');
      document.getElementById('pos-ph').value = p.phone;
      document.getElementById('phone-step').style.display = 'none';
      document.getElementById('verify-step').style.display = 'block';
      document.getElementById('otp-ph').textContent = p.phone;
      goto('pos');
    } else localStorage.removeItem('ts_otp_pending');
  } catch(e) {}
}
function cancelOtpToMenu() {
  S.otpPending = false;
  try { localStorage.removeItem('ts_otp_pending'); } catch(e) {}
  backPhone(); goto('home');
}

// ══════════════ SOUND, VOICE ANNOUNCEMENT & VIBRATION ══════════════
function toggleSoundAlert() {
  S.soundOn = !S.soundOn;
  const b = document.getElementById('sound-btn');
  if (b) b.textContent = S.soundOn ? '🔔 Sound ON' : '🔕 Muted';
  if (S.soundOn) {
    playChime('payment');
    speakVoice('Audio alerts active');
  }
}

function speakVoice(text) {
  try {
    if (!S.soundOn || !window.speechSynthesis) return;
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.rate = 1.0; u.pitch = 1.05; u.lang = 'en-IN';
    window.speechSynthesis.speak(u);
  } catch(e) {}
}

function playChime(type='order') {
  try {
    if (navigator.vibrate) {
      if (type === 'payment') navigator.vibrate([180, 80, 180, 80, 300]);
      else navigator.vibrate([220, 100, 220]);
    }
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    if (type === 'payment') {
      [523.25, 659.25, 783.99, 1046.50].forEach((freq, idx) => {
        const osc = ctx.createOscillator(), gain = ctx.createGain();
        osc.type = 'triangle'; osc.frequency.value = freq;
        const start = ctx.currentTime + idx * 0.09;
        gain.gain.setValueAtTime(0.22, start);
        gain.gain.exponentialRampToValueAtTime(0.001, start + 0.32);
        osc.connect(gain); gain.connect(ctx.destination);
        osc.start(start); osc.stop(start + 0.33);
      });
    } else {
      [587.33, 880].forEach((freq, idx) => {
        const osc = ctx.createOscillator(), gain = ctx.createGain();
        osc.type = 'sine'; osc.frequency.value = freq;
        const start = ctx.currentTime + idx * 0.14;
        gain.gain.setValueAtTime(0.2, start);
        gain.gain.exponentialRampToValueAtTime(0.001, start + 0.35);
        osc.connect(gain); gain.connect(ctx.destination);
        osc.start(start); osc.stop(start + 0.36);
      });
    }
  } catch(e) {}
}

// ══════════════ CAFE POLICY & PREFERENCES MASTER CONFIG ══════════════
async function loadCafeConfig(cafeId) {
  const cid = cafeId || S.activeCafe?.id || 'townside';
  try {
    const res = await fetch(`${API}/settings/layout-customizer?cafe=${encodeURIComponent(cid)}`);
    const data = await res.json();
    S.layoutCfg = data || {};
    const fc = data.footer_config || {};
    S.riderPolicy = { ...DEFAULT_RIDER_POLICY, ...(fc.rider_policy || {}) };
    S.prefMaster = fc.pref_master || {};
    S.addonRates = { ...ADDON_RATES, ...(fc.addon_rates || {}) };
    localStorage.setItem(`ts_cfg_${cid}`, JSON.stringify({ riderPolicy: S.riderPolicy, prefMaster: S.prefMaster, addonRates: S.addonRates }));
  } catch(e) {
    try {
      const cached = JSON.parse(localStorage.getItem(`ts_cfg_${cid}`) || '{}');
      S.riderPolicy = { ...DEFAULT_RIDER_POLICY, ...(cached.riderPolicy || {}) };
      S.prefMaster = cached.prefMaster || {};
      S.addonRates = { ...ADDON_RATES, ...(cached.addonRates || {}) };
    } catch(_) {}
  }
  renderPolicySummaryUI();
  updatePayoutExplainer(document.getElementById('rr-payout-model')?.value || S.riderPolicy.mode);
}

async function persistFooterPatch(patchObj) {
  const cid = S.activeCafe?.id || 'townside';
  const curFc = (S.layoutCfg && S.layoutCfg.footer_config) ? { ...S.layoutCfg.footer_config } : {};
  const nextFc = { ...curFc, ...patchObj };
  const payload = {
    greeting_position: S.layoutCfg?.greeting_position || 'top_ticker',
    header_style: S.layoutCfg?.header_style || 'classic',
    footer_config: nextFc,
    font_config: S.layoutCfg?.font_config || {},
    show_testimonials: S.layoutCfg?.show_testimonials !== false,
    show_birthdays: S.layoutCfg?.show_birthdays !== false,
    theme_greeting: S.layoutCfg?.theme_greeting,
    theme_banner_active: S.layoutCfg?.theme_banner_active !== false,
    theme_banner_text: S.layoutCfg?.theme_banner_text,
  };
  await api(`/settings/layout-customizer?cafe=${encodeURIComponent(cid)}`, 'POST', payload);
  if (!S.layoutCfg) S.layoutCfg = {};
  S.layoutCfg.footer_config = nextFc;
  localStorage.setItem(`ts_cfg_${cid}`, JSON.stringify({ riderPolicy: S.riderPolicy, prefMaster: S.prefMaster }));
}

function renderPolicySummaryUI() {
  const p = S.riderPolicy || DEFAULT_RIDER_POLICY;
  const sum = document.getElementById('admin-policy-summary');
  if (sum) {
    sum.textContent = `Base ₹${p.basePay} | +₹${p.perKmRate}/km (> ${p.baseKm}km) | ${p.commPct}% Comm | TA ₹${p.taDaily}/d | DA ₹${p.daDaily}/d | Sal ₹${p.fixedSalary}`;
  }
}

function openRiderPolicyModal() {
  const p = S.riderPolicy || DEFAULT_RIDER_POLICY;
  document.getElementById('rp-mode').value = p.mode || 'distance_order';
  document.getElementById('rp-base').value = p.basePay;
  document.getElementById('rp-basekm').value = p.baseKm;
  document.getElementById('rp-perkm').value = p.perKmRate;
  document.getElementById('rp-commpct').value = p.commPct;
  document.getElementById('rp-ta').value = p.taDaily;
  document.getElementById('rp-da').value = p.daDaily;
  document.getElementById('rp-salary').value = p.fixedSalary;
  document.getElementById('rp-bonus').value = p.milestoneBonus;
  document.getElementById('rp-target').value = p.milestoneTarget;
  document.getElementById('rider-policy-m').classList.add('open');
}

async function saveRiderPolicy() {
  const next = {
    mode: document.getElementById('rp-mode').value,
    basePay: Number(document.getElementById('rp-base').value) || 0,
    baseKm: Number(document.getElementById('rp-basekm').value) || 0,
    perKmRate: Number(document.getElementById('rp-perkm').value) || 0,
    commPct: Number(document.getElementById('rp-commpct').value) || 0,
    taDaily: Number(document.getElementById('rp-ta').value) || 0,
    daDaily: Number(document.getElementById('rp-da').value) || 0,
    fixedSalary: Number(document.getElementById('rp-salary').value) || 0,
    milestoneBonus: Number(document.getElementById('rp-bonus').value) || 0,
    milestoneTarget: Number(document.getElementById('rp-target').value) || 10,
  };
  S.riderPolicy = next;
  try {
    await persistFooterPatch({ rider_policy: next });
    renderPolicySummaryUI();
    updatePayoutExplainer(document.getElementById('rr-payout-model')?.value || next.mode);
    document.getElementById('rider-policy-m').classList.remove('open');
    toast('✅ Restaurant Rider Payout Policy Saved!', 'ok');
  } catch(e) { toast(`❌ ${e.message}`, 'er'); }
}

function calcOrderRiderPayout(order, policyOverride=null) {
  const p = policyOverride || S.riderPolicy || DEFAULT_RIDER_POLICY;
  const meta = parseOrderMeta(order.notes);
  const cLat = Number(S.activeCafe?.lat || 32.2733), cLng = Number(S.activeCafe?.lng || 75.6522);
  let distKm = 2.0;
  if (meta.custGps) {
    distKm = Math.max(0.5, haversineKm(cLat, cLng, meta.custGps.lat, meta.custGps.lng));
  }
  const extraKm = Math.max(0, distKm - Number(p.baseKm || 2));
  const distPay = Math.round(extraKm * Number(p.perKmRate || 0));
  const commPay = Math.round(Number(order.total || 0) * Number(p.commPct || 0) / 100);
  const totalPay = p.mode === 'salary' ? 0 : Math.round(Number(p.basePay || 0) + distPay + commPay);
  return { totalPay, distKm: distKm.toFixed(1), distPay, commPay };
}

// ══════════════ AUTO-SYNC UPI SCANNER ENGINE ══════════════
function startUpiAutoSync(orderIdentifier, expectedAmt, isPos = false) {
  stopUpiAutoSync();
  S.activeSyncOrder = { id: orderIdentifier, amount: expectedAmt, isPos };
  S.upiSyncTimer = setInterval(async () => {
    try {
      const res = await api(`/upi/payment-status/${encodeURIComponent(orderIdentifier)}`);
      if (res && (res.paid || res.status === 'paid' || res.payment_status === 'paid' || res.verified)) {
        onUpiPaymentAutoDetected(orderIdentifier, expectedAmt, res.utr || res.reference || 'AUTO-SYNC', isPos);
      }
    } catch(e) {}
  }, 2500);
}

function stopUpiAutoSync() {
  if (S.upiSyncTimer) { clearInterval(S.upiSyncTimer); S.upiSyncTimer = null; }
  S.activeSyncOrder = null;
}

function onUpiPaymentAutoDetected(orderIdentifier, amount, utrRef, isPos) {
  stopUpiAutoSync();
  playChime('payment');
  speakVoice(`Payment of rupees ${amount} received successfully on UPI!`);
  toast(`🎉 Payment of ₹${amount} Auto-Verified via UPI!`, 'ok');

  if (isPos) {
    closePosQrModal();
    submitPosBill(amount, utrRef);
  } else {
    document.getElementById('com')?.classList.remove('open');
    if (S.activePendingPlacedOrder) {
      S.activePendingPlacedOrder.payment_status = 'paid';
      save('orders');
    }
    syncLiveOrders();
  }
}

// ══════════════ LIVE GPS & NEARBY CAFES ══════════════
let _gpsWatchId = null, _gpsLastLat = null, _gpsLastLng = null;
function startLiveGps() {
  if (!navigator.geolocation) {
    document.getElementById('gps-badge').textContent = 'Pathankot';
    return;
  }
  // avoid stacking multiple watchers every time GPS is refreshed
  if (_gpsWatchId !== null) navigator.geolocation.clearWatch(_gpsWatchId);
  _gpsWatchId = navigator.geolocation.watchPosition(pos => {
    const lat = pos.coords.latitude, lng = pos.coords.longitude;
    // ignore sub-5m jitter so the nearby list does not re-render/flicker
    if (_gpsLastLat !== null && Math.abs(lat - _gpsLastLat) < 0.00005 && Math.abs(lng - _gpsLastLng) < 0.00005) return;
    _gpsLastLat = lat; _gpsLastLng = lng;
    S.userGps = { lat, lng };
    document.getElementById('gps-badge').textContent = 'Live GPS';
    document.getElementById('gps-detail-txt').textContent = `Live GPS: ${lat.toFixed(4)}, ${lng.toFixed(4)}`;
    sortAndRenderCafes();
  }, () => {
    document.getElementById('gps-badge').textContent = 'Pathankot';
  }, { enableHighAccuracy: true, maximumAge: 15000, timeout: 10000 });
}

function refreshGps() {
  toast('📡 Refreshing live GPS...', 'info');
  _gpsLastLat = null; _gpsLastLng = null;
  startLiveGps();
}

function haversineKm(lat1, lon1, lat2, lon2) {
  const R = 6371, dLat = (lat2-lat1)*Math.PI/180, dLon = (lon2-lon1)*Math.PI/180;
  const a = Math.sin(dLat/2)**2 + Math.cos(lat1*Math.PI/180)*Math.cos(lat2*Math.PI/180)*Math.sin(dLon/2)**2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
}

async function fetchCafes() {
  try { S.cafes = await api('/cafes'); }
  catch(e) {
    // Offline: never invent a business (or its UPI ID). The app retries when back online.
    S.cafes = [];
  }
  // A business's own QR code links to /Menu/?cafe=<id or slug>: open that business directly
  let qrCafe = '';
  try { qrCafe = (new URLSearchParams(window.location.search).get('cafe') || '').trim().toLowerCase(); } catch (_) { }
  const fromQr = qrCafe ? S.cafes.find(c => String(c.id).toLowerCase() === qrCafe || String(c.slug || '').toLowerCase() === qrCafe) : null;
  if (fromQr) {
    // White-label: a business's own QR shows only that business, never other cafes on the platform
    S.activeCafe = fromQr;
    S.cafes = [fromQr];
  } else if (!S.activeCafe && S.cafes.length) S.activeCafe = S.cafes[0];
  populateRiderCafeDropdown();
  sortAndRenderCafes();
  applyCafeBranding();
}

// White-label: every static brand slot shows the active business's own name
function applyCafeBranding() {
  const name = (S.activeCafe && S.activeCafe.name) || '';
  if (!name) return;
  document.querySelectorAll('.js-cafe-name').forEach(el => { el.textContent = name; });
  document.querySelectorAll('.js-cafe-name-upper').forEach(el => { el.textContent = name.toUpperCase(); });
  try { document.title = name; } catch (_) { }
  try { if (window.ffApplyTheme) window.ffApplyTheme(); } catch (_) { }
}
window.applyCafeBranding = applyCafeBranding;

function populateRiderCafeDropdown() {
  const sel = document.getElementById('rr-cafe');
  if (!sel || !S.cafes.length) return;
  sel.innerHTML = S.cafes.map(c => `<option value="${c.id}">${c.name} (${c.city || 'Branch'})</option>`).join('');
}

function onSignupCafeChange(cafeId) {
  loadCafeConfig(cafeId);
}

let _cafeStructKey = '';
function cafeDistanceLabel(c, long) {
  if (c._distKm === null || c._distKm === undefined) return long ? (c.city || '') : (c.city || 'Nearby');
  return long ? `${c._distKm.toFixed(1)} km away` : `${c._distKm.toFixed(1)} km`;
}
function cafeEtaLabel(c) {
  if (c._distKm === null || c._distKm === undefined) return '15 min';
  return `${Math.max(12, Math.round(10 + c._distKm * 4))} min`;
}
function updateCafeDistanceText() {
  S.cafes.forEach(c => {
    const short = cafeDistanceLabel(c, false), long = cafeDistanceLabel(c, true);
    document.querySelectorAll(`[data-cafe-dist="${c.id}"]`).forEach(el => {
      el.textContent = el.dataset.cafeLong === '1' ? long : short;
    });
    document.querySelectorAll(`[data-cafe-eta="${c.id}"]`).forEach(el => { el.textContent = cafeEtaLabel(c); });
  });
}

function sortAndRenderCafes(force) {
  if (!S.cafes.length) return;
  S.cafes.forEach(c => {
    const clat = Number(c.lat || c.latitude || 32.2733);
    const clng = Number(c.lng || c.longitude || 75.6522);
    c._distKm = S.userGps ? haversineKm(S.userGps.lat, S.userGps.lng, clat, clng) : null;
  });
  S.cafes.sort((a, b) => (a._distKm ?? 999) - (b._distKm ?? 999));
  if (!S.activeCafe) S.activeCafe = S.cafes[0];
  updateTopCafeBar();

  const sec = document.getElementById('nearby-sec');
  const strip = document.getElementById('cafe-strip');
  const mlist = document.getElementById('cafe-modal-list');
  sec.style.display = 'block';
  document.getElementById('nearby-cnt').textContent = `${S.cafes.length} Registered`;

  // Rebuild the list only when its structure changes (order / active cafe).
  // Pure GPS distance updates patch the text nodes in place, so the row
  // never gets destroyed and re-created — no more blinking.
  const structKey = S.cafes.map(c => `${c.id}${S.activeCafe && S.activeCafe.id === c.id ? '*' : ''}`).join(',');
  const structurallySame = strip && strip.children.length === S.cafes.length
    && (!mlist || mlist.children.length === S.cafes.length);
  if (!force && structKey === _cafeStructKey && structurallySame) {
    updateCafeDistanceText();
    return;
  }
  _cafeStructKey = structKey;

  const html = S.cafes.map(c => {
    const active = S.activeCafe && S.activeCafe.id === c.id;
    return `<div class="cafe-pill ${active?'on':''}" onclick="selectCafe('${c.id}')">
      <img src="${escHtml(c.logo || c.logo_fallback || '')}" alt="${escHtml(c.name)}" loading="lazy" onerror="this.onerror=null;this.src='${escHtml(c.logo_fallback || '')}'">
      <div style="min-width:0;flex:1;">
        <div style="font-size:13px;font-weight:800;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:#fff;">${c.name}</div>
        <div style="font-size:10px;color:var(--text2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">📍 <span data-cafe-dist="${c.id}">${cafeDistanceLabel(c, false)}</span> · ⏱ <span data-cafe-eta="${c.id}">${cafeEtaLabel(c)}</span></div>
      </div>
    </div>`;
  }).join('');
  strip.innerHTML = html;
  if (mlist) mlist.innerHTML = S.cafes.map(c => {
    const active = S.activeCafe && S.activeCafe.id === c.id;
    return `<div class="admin-menu-row ${active?'cafe-row-on':''}" style="margin:0 0 8px;" onclick="selectCafe('${c.id}');document.getElementById('cafe-m').classList.remove('open');">
      <div style="flex:1;min-width:0;">
        <div style="font-size:14px;font-weight:900;color:#fff;">${c.name} ${active?'✅':''}</div>
        <div style="font-size:11px;color:var(--text2);margin-top:2px;">${c.address || c.city || ''}</div>
        <div style="font-size:10px;color:var(--gold);font-weight:700;margin-top:2px;">📍 <span data-cafe-dist="${c.id}" data-cafe-long="1">${cafeDistanceLabel(c, true)}</span> · ${c.food_type || 'Fresh Kitchen'}</div>
      </div>
    </div>`;
  }).join('');
}

function selectCafe(id) {
  const c = S.cafes.find(x => x.id === id);
  if (!c) return;
  S.activeCafe = c;
  S.cat = 'all'; S.subcat = 'all';
  updateTopCafeBar();
  applyCafeBranding();
  sortAndRenderCafes();
  loadCafeConfig(id);
  fetchCats();
  fetchMenu();
  toast(`🏪 Switched to ${c.name}`, 'ok');
}

function updateTopCafeBar() {
  const c = S.activeCafe;
  if (!c) return;
  document.getElementById('tb-cafe-name').textContent = c.name;
  const addrShort = (c.address || c.city || '').split(',')[0];
  // The selected business's own logo (or initials badge) in the top bar and dish sheet.
  const logoSrc = c.logo || c.logo_fallback;
  if (logoSrc) {
    document.querySelectorAll('#topbar .avatar-btn img, .dm-top img').forEach(img => {
      img.style.display = '';
      img.src = logoSrc;
      img.onerror = c.logo_fallback ? function () { this.onerror = null; this.src = c.logo_fallback; } : null;
    });
  }
  const modeTxt = S.mode === 'dine-in' ? `Dine-In${S.table?' T'+S.table:''}` : S.mode === 'delivery' ? 'Delivery' : 'Takeaway';
  document.getElementById('tb-mode-sub').textContent = addrShort ? `${addrShort} · ${modeTxt}` : modeTxt;
  const mchip = document.getElementById('mode-chip-lbl');
  if (mchip) mchip.textContent = modeTxt;
}
function openCafeSheet() { sortAndRenderCafes(); document.getElementById('cafe-m').classList.add('open'); }

// ══════════════ REAL PRODUCT IMAGE RESOLVER ══════════════
const STITCH_ITEM_IMG = {
  'paneer tikka pizza': '/stitch_images/paneer_tikka_pizza.png',
  'makhni paneer pizza': '/stitch_images/paneer_tikka_pizza.png',
  'kadai paneer pizza': '/stitch_images/paneer_tikka_pizza.png',
  'paneer lababdar pizza': '/stitch_images/paneer_tikka_pizza.png',
  'classic veg burger': '/stitch_images/classic_veg_burger.png',
  'veggie burger': '/stitch_images/classic_veg_burger.png',
  'oreo thick shake': '/stitch_images/oreo_thick_shake.png',
  'oreo shake': '/stitch_images/oreo_thick_shake.png',
  'peri peri fries': '/stitch_images/peri_peri_fries.png',
  'saffron kulhad chai': '/stitch_images/saffron_kulhad_chai.png',
  'special masala kulhad': '/stitch_images/saffron_kulhad_chai.png',
  'kesar elaichi kulhad': '/stitch_images/saffron_kulhad_chai.png',
  'tandoori pizza': '/stitch_images/tandoori_pizza.png',
  'signature peri peri': '/stitch_images/tandoori_pizza.png',
  'peri peri pizza': '/stitch_images/tandoori_pizza.png'
};
function stitchItemImg(name) {
  const n = String(name || '').toLowerCase().trim();
  const key = Object.keys(STITCH_ITEM_IMG).find(k => n.includes(k));
  return key ? STITCH_ITEM_IMG[key] : '';
}
function smartFallback(item) {
  const stitch = stitchItemImg(item.name);
  if (stitch) return (IS_WEB ? '' : 'https://townsidecafe.in') + stitch;
  const n = (item.name || '').toLowerCase();
  if (n.includes('burger')) return `${IMG_BASE}img_burgers.jpg`;
  if (n.includes('wrap')) return `${IMG_BASE}img_wraps.jpg`;
  if (n.includes('maggi')) return `${IMG_BASE}img_maggi.jpg`;
  if (n.includes('pasta')) return `${IMG_BASE}img_pasta.jpg`;
  if (n.includes('garlic')) return `${IMG_BASE}img_garlic.jpg`;
  if (n.includes('fries') || n.includes('nugget') || n.includes('loaded')) return `${IMG_BASE}img_sides.jpg`;
  if (n.includes('sandwich')) return `${IMG_BASE}img_sandwiches.jpg`;
  if (n.includes('shake') || n.includes('pepsi') || n.includes('mojito')) return `${IMG_BASE}img_shakes.jpg`;
  if (n.includes('coffee') || n.includes('cappuccino') || n.includes('latte')) return `${IMG_BASE}img_coffee.jpg`;
  if (n.includes('kulhad')) return `${IMG_BASE}img_kulhad.jpg`;
  if (n.includes('tea') || n.includes('chai')) return `${IMG_BASE}img_tea.jpg`;
  if (n.includes('brownie') || n.includes('cake') || n.includes('sweet')) return `${IMG_BASE}img_sweets.jpg`;
  if (n.includes('pizza')) return `${IMG_BASE}img_pizza.jpg`;
  return CAT_IMG[item.category_slug] || `${IMG_BASE}img_pizza.jpg`;
}

function dishPhoto(name) {
  if (!window.DISH_IMG || !window.dishImgKey) return '';
  return window.DISH_IMG[window.dishImgKey(name)] || '';
}
function productImg(item) {
  const dish = dishPhoto(item.name);
  if (dish) return (IS_WEB ? '' : 'https://townsidecafe.in') + dish;
  const stitch = stitchItemImg(item.name);
  if (stitch) return (IS_WEB ? '' : 'https://townsidecafe.in') + stitch;
  const p = String(item.image || '');
  if (!p) return smartFallback(item);
  if (p.startsWith('/images/combos/') || p.startsWith('/images/dishes/')) {
    return IS_WEB ? p : p.slice(1);
  }
  const file = p.split('/').pop();
  if (file && (file.startsWith('img_') || file.startsWith('cat_'))) return IMG_BASE + file;
  if (p.startsWith('http')) return p;
  return (IS_WEB ? '' : 'https://townsidecafe.in') + (p.startsWith('/') ? p : '/' + p);
}

// ══════════════ NAV & MODES ══════════════
function goto(id) {
  if (S.otpPending && id !== 'pos') return toast("🔐 OTP enter karein ya 'Exit to Menu' tap karein", 'er');
  if (S.page === id) return;
  document.getElementById(`pg-${S.page}`)?.classList.remove('active');
  document.getElementById(`pg-${id}`)?.classList.add('active');
  S.page = id;
  document.querySelectorAll('.ni').forEach(n => n.classList.remove('on'));
  document.getElementById(`ni-${id}`)?.classList.add('on');
  updateFloatCart();
  if (id === 'orders') startTrackPoller();
  else stopTrackPoller();
}
function gotoCart() { goto('cart'); renderCart(); }
function openModeSheet() { document.getElementById('mode-m').classList.add('open'); }
function setMode(el, mode) {
  document.querySelectorAll('#mode-m [data-mode]').forEach(c => c.classList.remove('on'));
  el.classList.add('on'); S.mode = mode;
  document.getElementById('tblpicker').style.display = mode === 'dine-in' ? 'block' : 'none';
  updateTopCafeBar();
  if (S.page === 'cart') renderCart();
}
function buildTables() {
  const g = document.getElementById('tbl-g');
  if (!g) return;
  g.innerHTML = '';
  for (let i = 1; i <= 15; i++) {
    const b = document.createElement('button');
    b.className = 'fchip'; b.textContent = `T${i}`;
    b.onclick = () => {
      g.querySelectorAll('button').forEach(x => x.classList.remove('on'));
      b.classList.add('on'); S.table = i;
      document.getElementById('co-tbl').value = `Table ${i}`;
      updateTopCafeBar();
    };
    g.appendChild(b);
  }
}

// ══════════════ CATEGORIES, SUB-CATEGORIES & GEMINI AI ICON MASTER ══════════════
async function fetchCats() {
  try {
    const [catsRes, subsRes] = await Promise.all([
      api('/categories'),
      api('/subcategories').catch(() => [])
    ]);
    S.cats = Array.isArray(catsRes) ? catsRes : [];
    S.subcats = Array.isArray(subsRes) ? subsRes : [];
  } catch(e) {
    const slugs = [...new Set((window.STARTER_MENU_ITEMS||[]).map(i=>i.category_slug))];
    S.cats = slugs.map((s,i)=>({id:i+1,slug:s,name:s.charAt(0).toUpperCase()+s.slice(1),icon:'🍽️'}));
    S.subcats = [];
  }

  const c = document.getElementById('cats');
  const CAT_3D = { all:'all', offers:'offers', combos:'combos', pizza:'pizza', burgers:'burgers', sandwiches:'sandwiches', pasta:'pasta', garlic:'garlic', shakes:'shakes', coffee:'coffee', tea:'tea', mojito:'mojito', wraps:'wraps', sides:'sides', sweets:'sweets', pancakes:'pancakes', kulhad:'kulhad', maggi:'maggi', drinks:'drinks', hotcoffee:'hotcoffee', coldcoffee:'coldcoffee', soup:'maggi', dessert:'sweets', sandwich:'sandwiches', burger:'burgers', shake:'shakes', 'custom-special':'custom-special' };
  const icon3d = (slug, emoji) => {
    const file = CAT_3D[slug] || slug;
    return `<div class="cat-round-ico"><img class="cat-3d-img" src="/icons3d/${file}.png?v=3" alt="" onerror="this.style.display='none';this.parentNode.textContent='${emoji || '🍽️'}'"></div>`;
  };
  let h = `<div class="cat-item ${S.cat==='all'?'on':''}" data-s="all" onclick="pickCat(this,'all')"><div class="cat-round">${icon3d('all','🍽️')}</div><div class="cat-lbl">All</div></div>`;
  S.cats.forEach(cat => {
    const visual = icon3d(cat.slug, cat.icon);
    h += `<div class="cat-item ${S.cat===cat.slug?'on':''}" data-s="${cat.slug}" onclick="pickCat(this,'${cat.slug}')"><div class="cat-round">${visual}</div><div class="cat-lbl">${cat.name}</div></div>`;
  });
  c.innerHTML = h;
  document.getElementById('cat-cnt').textContent = `${S.cats.length} cats`;

  // Sync admin category dropdowns
  const catOpts = S.cats.map(x => `<option value="${x.id}">${x.icon||'🍽️'} ${x.name}</option>`).join('');
  ['nd-cat', 'nsc-cat'].forEach(id => { const el = document.getElementById(id); if (el) el.innerHTML = catOpts; });
  const pmSel = document.getElementById('pm-cat-sel');
  if (pmSel) pmSel.innerHTML = S.cats.map(x => `<option value="${x.slug}">${x.icon||'🍽️'} ${x.name}</option>`).join('');

  const pbc = document.getElementById('pb-cats');
  if (pbc) {
    pbc.innerHTML = `<button class="fchip on" onclick="setPosCat(this,'all')">All</button>` +
      S.cats.map(x => `<button class="fchip" onclick="setPosCat(this,'${x.slug}')">${x.icon||''} ${x.name}</button>`).join('');
  }
  renderSubCatBar();
}

function pickCat(el, slug) {
  document.querySelectorAll('#cats .cat-item').forEach(c => c.classList.remove('on'));
  el.classList.add('on'); S.cat = slug; S.subcat = 'all';
  document.getElementById('menu-title').textContent = slug === 'all' ? 'Full Menu' : el.querySelector('.cat-lbl').textContent;
  renderSubCatBar();
  filterMenu();
}

function renderSubCatBar() {
  const bar = document.getElementById('subcat-bar');
  if (!bar) return;
  if (S.cat === 'all') { bar.style.display = 'none'; bar.innerHTML = ''; return; }
  const catObj = S.cats.find(x => x.slug === S.cat);
  if (!catObj) { bar.style.display = 'none'; return; }
  const subs = S.subcats.filter(s => Number(s.category_id) === Number(catObj.id) && s.active !== 0);
  if (!subs.length) { bar.style.display = 'none'; bar.innerHTML = ''; return; }
  bar.style.display = 'flex';
  bar.innerHTML = `<button class="fchip ${S.subcat==='all'?'on':''}" onclick="pickSubCat(this,'all')">All ${catObj.name}</button>` +
    subs.map(s => `<button class="fchip ${String(S.subcat)===String(s.id)?'on':''}" onclick="pickSubCat(this,'${s.id}')">${s.name}</button>`).join('');
}

function pickSubCat(el, subId) {
  el.parentNode.querySelectorAll('.fchip').forEach(c => c.classList.remove('on'));
  el.classList.add('on');
  S.subcat = subId;
  filterMenu();
}

function setFilter(el, f) {
  document.querySelectorAll('.fchips .fchip[data-f]').forEach(c => c.classList.remove('on'));
  el.classList.add('on'); S.filter = f; filterMenu();
}
// ── Advanced filters (sort / budget / prep time) ──
function openFilterSheet() {
  const m = document.getElementById('filt-m');
  if (!S.adv) S.adv = { sort:'rec', maxPrice:0, maxPrep:0 };
  syncFilterUI();
  m.classList.add('open');
}
function closeFilterSheet() {
  const m = document.getElementById('filt-m');
  if (m) m.classList.remove('open');
}
function advCount() {
  const a = S.adv || {};
  return (a.sort && a.sort !== 'rec' ? 1 : 0) + (a.maxPrice > 0 ? 1 : 0) + (a.maxPrep > 0 ? 1 : 0);
}
function updateAdvChip() {
  const chip = document.getElementById('adv-chip');
  const cnt = document.getElementById('adv-cnt');
  const n = advCount();
  if (cnt) cnt.textContent = String(n);
  if (chip) chip.classList.toggle('has', n > 0);
}
function syncFilterUI() {
  if (!S.adv) S.adv = { sort:'rec', maxPrice:0, maxPrep:0 };
  document.querySelectorAll('#filt-m .fopt[data-adv]').forEach(btn => {
    const key = btn.dataset.adv;
    const on = String(S.adv[key] ?? '') === String(btn.dataset.val);
    btn.classList.toggle('on', on);
  });
  const apply = document.getElementById('filt-apply');
  if (apply) apply.textContent = advCount() ? `Show ${document.getElementById('dish-cnt')?.textContent || 'results'}` : 'Show All Dishes';
  updateAdvChip();
}
function pickAdv(el) {
  const key = el.dataset.adv;
  const raw = el.dataset.val;
  if (!S.adv) S.adv = { sort:'rec', maxPrice:0, maxPrep:0 };
  S.adv[key] = key === 'sort' ? raw : Number(raw);
  filterMenu();
  syncFilterUI();
}
function resetAdvFilters() {
  S.adv = { sort:'rec', maxPrice:0, maxPrep:0 };
  filterMenu();
  syncFilterUI();
  toast('↺ Filters reset', 'info');
}
function applyAdvFilters() {
  filterMenu();
  syncFilterUI();
  closeFilterSheet();
  const n = document.getElementById('dish-cnt')?.textContent || 'results';
  toast(`✨ Filters applied — ${n}`, 'ok');
}
function toggleVegOnly() {
  S.vegOnly = !S.vegOnly;
  const b = document.getElementById('veg-btn');
  b.style.background = S.vegOnly ? 'var(--gold)' : 'var(--green-card2)';
  b.style.color = S.vegOnly ? '#071a10' : 'var(--gold)';
  filterMenu();
}

// GEMINI AI AUTO ICON & SUB-CATEGORY GENERATOR
function smartIconGuess(name) {
  const n = name.toLowerCase();
  if (n.includes('momo') || n.includes('dimsum')) return '🥟';
  if (n.includes('waffle')) return '🧇';
  if (n.includes('pancake')) return '🥞';
  if (n.includes('ice') || n.includes('gelato') || n.includes('sundae')) return '🍨';
  if (n.includes('biryani') || n.includes('rice') || n.includes('pulao')) return '🍚';
  if (n.includes('noodle') || n.includes('chowmein') || n.includes('ramen')) return '🍜';
  if (n.includes('roll') || n.includes('kathi') || n.includes('wrap')) return '🌯';
  if (n.includes('taco') || n.includes('nachos')) return '🌮';
  if (n.includes('salad') || n.includes('bowl')) return '🥗';
  if (n.includes('juice') || n.includes('smoothie') || n.includes('lassi')) return '🥤';
  if (n.includes('thali') || n.includes('paneer') || n.includes('curry')) return '🍛';
  if (n.includes('donut') || n.includes('pastry') || n.includes('cake')) return '🍰';
  return '🍽️';
}

async function aiGenerateCategoryMeta() {
  const name = document.getElementById('nc-name').value.trim();
  if (!name) return toast('⚠️ Enter Category Name first', 'er');
  const btn = document.getElementById('nc-ai-btn');
  btn.disabled = true; btn.textContent = '✨ Thinking...';
  try {
    const prompt = `For a restaurant menu category named "${name}", return ONLY raw JSON (no markdown) with keys: {"icon":"single food emoji","subcategories":["3 to 4 short sub-category names"],"pref_title":"customization heading","toppings":["4 appropriate food emoji + short label"]}.`;
    const r = await api('/ai/generate', 'POST', { module: 'menu_category', prompt });
    const raw = (r.response || '').replace(/```json|```/g, '').trim();
    const parsed = JSON.parse(raw);
    document.getElementById('nc-icon').value = parsed.icon || smartIconGuess(name);
    document.getElementById('nc-subs').value = (parsed.subcategories || []).join(', ');
    // Cache auto-generated preferences for this category slug
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '_');
    if (Array.isArray(parsed.toppings) && parsed.toppings.length) {
      S.prefMaster[slug] = {
        enabled: true,
        title: parsed.pref_title || `${name} Preferences`,
        options: parsed.toppings.map(t => {
          const parts = t.trim().split(/\s+/);
          return parts.length > 1 ? { icon: parts[0], label: parts.slice(1).join(' ') } : { icon: '✨', label: t };
        })
      };
    }
    toast('✨ Gemini AI generated Icon, Sub-Cats & Toppings!', 'ok');
  } catch(e) {
    document.getElementById('nc-icon').value = smartIconGuess(name);
    document.getElementById('nc-subs').value = `Classic ${name}, Special ${name}, Cheesy ${name}`;
    toast('✨ Smart AI Icon & Sub-Cats filled!', 'ok');
  } finally {
    btn.disabled = false; btn.textContent = '✨ AI Icon';
  }
}

function openCatMasterModal() {
  renderSubCatAdminList();
  document.getElementById('cat-master-m').classList.add('open');
}

async function createCategoryWithAI() {
  const name = document.getElementById('nc-name').value.trim();
  if (!name) return toast('⚠️ Category name enter karein', 'er');
  let icon = document.getElementById('nc-icon').value.trim();
  if (!icon) {
    await aiGenerateCategoryMeta();
    icon = document.getElementById('nc-icon').value.trim() || smartIconGuess(name);
  }
  const subsRaw = document.getElementById('nc-subs').value.split(',').map(x => x.trim()).filter(Boolean);
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '_');
  try {
    const cat = await api('/categories', 'POST', { name, slug, icon, color: '#f5c842', actor_name: S.pos?.name || 'Owner' });
    for (const subName of subsRaw) {
      await api('/subcategories', 'POST', { category_id: cat.id, name: subName, actor_name: S.pos?.name || 'Owner' }).catch(()=>{});
    }
    if (S.prefMaster[slug]) {
      await persistFooterPatch({ pref_master: S.prefMaster }).catch(()=>{});
    }
    document.getElementById('nc-name').value = '';
    document.getElementById('nc-icon').value = '';
    document.getElementById('nc-subs').value = '';
    await fetchCats();
    renderSubCatAdminList();
    toast(`✅ Category "${icon} ${name}" + ${subsRaw.length} sub-cats created!`, 'ok');
  } catch(e) { toast(`❌ ${e.message}`, 'er'); }
}

async function createSubCategory() {
  const category_id = Number(document.getElementById('nsc-cat').value);
  const name = document.getElementById('nsc-name').value.trim();
  if (!category_id || !name) return toast('⚠️ Select category & enter sub-category name', 'er');
  try {
    await api('/subcategories', 'POST', { category_id, name, actor_name: S.pos?.name || 'Owner' });
    document.getElementById('nsc-name').value = '';
    await fetchCats();
    renderSubCatAdminList();
    toast(`✅ Sub-category "${name}" added!`, 'ok');
  } catch(e) { toast(`❌ ${e.message}`, 'er'); }
}

function renderSubCatAdminList() {
  const el = document.getElementById('subcat-admin-list');
  if (!el) return;
  if (!S.subcats.length) { el.innerHTML = `<div style="font-size:11px;color:var(--text3);">No sub-categories yet. Upar se add karein!</div>`; return; }
  el.innerHTML = S.subcats.map(s => `<div style="display:flex;justify-content:space-between;align-items:center;padding:8px 10px;background:rgba(5,20,12,0.8);border-radius:10px;margin-bottom:6px;border:1px solid var(--border);font-size:12px;">
    <div><strong>${s.name}</strong> <span style="font-size:10px;color:var(--gold);">(${s.category_name || 'Category'})</span></div>
    <button style="color:var(--red);font-weight:900;" onclick="deleteSubCat(${s.id})">✕</button>
  </div>`).join('');
}

async function deleteSubCat(id) {
  try {
    await api(`/subcategories/${id}`, 'DELETE', { actor_name: S.pos?.name || 'Owner' });
    await fetchCats(); renderSubCatAdminList();
    toast('🗑️ Sub-category removed', 'info');
  } catch(e) { toast(`❌ ${e.message}`, 'er'); }
}

function populateAddDishSubcats(catId) {
  const sel = document.getElementById('nd-subcat');
  if (!sel) return;
  const subs = S.subcats.filter(s => Number(s.category_id) === Number(catId));
  sel.innerHTML = `<option value="">None</option>` + subs.map(s => `<option value="${s.id}">${s.name}</option>`).join('');
}

// ══════════════ MASTER PREFERENCES / TOPPINGS ENGINE ══════════════
function getPrefsForItem(item) {
  const slug = String(item.category_slug || '').toLowerCase();
  const cname = String(item.category_name || '').toLowerCase();
  const n = String(item.name || '').toLowerCase();

  // Check if owner explicitly configured this category
  const customCfg = S.prefMaster && S.prefMaster[slug];
  const isBeverageOrSweet =
    n.includes('shake') || n.includes('smoothie') || n.includes('oreo') || n.includes('kitkat') ||
    n.includes('coffee') || n.includes('frappe') || n.includes('cappuccino') || n.includes('latte') ||
    n.includes('espresso') || n.includes('tea') || n.includes('chai') || n.includes('mojito') ||
    n.includes('brownie') || n.includes('cake') || n.includes('sundae') ||
    slug.includes('shake') || slug.includes('coffee') || slug.includes('tea') || slug.includes('mojito') ||
    slug.includes('drink') || slug.includes('sweet') || cname.includes('shake');

  if (customCfg && (!isBeverageOrSweet || !slug.includes('combo'))) {
    // Guard against accidental savory defaults (cheese/onion/mayo/spicy) on drinks/shakes
    if (isBeverageOrSweet && Array.isArray(customCfg.options)) {
      const cleanOpts = customCfg.options.filter(o => !/cheese|onion|mayo|spicy|garlic/i.test(o.label || ''));
      if (cleanOpts.length) return { ...customCfg, options: cleanOpts };
    } else {
      return customCfg;
    }
  }

  // Smart item-level override so shakes/coffees inside Combos/Specials NEVER get Cheese/Onion!
  if (n.includes('shake') || n.includes('smoothie') || n.includes('oreo') || n.includes('kitkat')) return DEFAULT_PREF_MASTER.shakes;
  if (n.includes('cold coffee') || n.includes('frappe')) return DEFAULT_PREF_MASTER.coldcoffee;
  if (n.includes('coffee') || n.includes('cappuccino') || n.includes('latte') || n.includes('espresso')) return DEFAULT_PREF_MASTER.hotcoffee;
  if (n.includes('tea') || n.includes('chai')) return DEFAULT_PREF_MASTER.tea;
  if (n.includes('mojito')) return DEFAULT_PREF_MASTER.mojito;
  if (n.includes('brownie') || n.includes('cake') || n.includes('sundae')) return DEFAULT_PREF_MASTER.sweets;

  if (DEFAULT_PREF_MASTER[slug]) return DEFAULT_PREF_MASTER[slug];
  if (slug.includes('shake') || cname.includes('shake')) return DEFAULT_PREF_MASTER.shakes;
  if (slug.includes('coffee')) return DEFAULT_PREF_MASTER.hotcoffee;
  if (slug.includes('tea') || slug.includes('chai')) return DEFAULT_PREF_MASTER.tea;
  if (slug.includes('mojito') || slug.includes('drink')) return DEFAULT_PREF_MASTER.mojito;
  if (slug.includes('pizza')) return DEFAULT_PREF_MASTER.pizza;
  if (slug.includes('burger')) return DEFAULT_PREF_MASTER.burgers;
  if (slug.includes('sandwich')) return DEFAULT_PREF_MASTER.sandwiches;
  if (slug.includes('pasta')) return DEFAULT_PREF_MASTER.pasta;
  if (slug.includes('sweet') || slug.includes('dessert')) return DEFAULT_PREF_MASTER.sweets;

  return { enabled: true, title: 'Customize Order', options: [{ icon:'🌶️', label:'Medium Spicy' }, { icon:'🔥', label:'Fresh & Hot' }] };
}

/* ── Recipe-aware paid add-ons ── */
function addonRates() { return { ...ADDON_RATES, ...(S.addonRates || {}) }; }
function addonKind(label) {
  const s = String(label || '').toLowerCase();
  if (/less |no |sugar|ice|kadak|brew|strong|ginger|elaichi|warm|piping|fresh|serve|light ice/i.test(s) && !/extra|topping/i.test(s)) return 'free';
  if (/scoop|chips|oreo|kitkat|sprinkle|nut|topping|olive|jalapeno|corn|masala|chilli flakes|peri.peri|lime|veggie/i.test(s)) return 'topping';
  if (/dip|mayo|ketchup|chutney/i.test(s)) return 'dip';
  if (/cheese|mozzarella/i.test(s)) return 'cheese';
  if (/sauce|drizzle|gravy|pesto/i.test(s)) return 'sauce';
  return 'free';
}
function addonCharge(opt) {
  if (opt && opt.charge !== undefined) return Number(opt.charge) || 0;
  const kind = opt && opt.type ? opt.type : addonKind(opt && opt.label);
  if (kind === 'free') return 0;
  return Number((addonRates())[kind]) || 0;
}
function recipeKeys(item) {
  const text = `${item?.name || ''} ${item?.description || ''}`.toLowerCase();
  const keys = [];
  if (/pizza/.test(text)) keys.push('pizza');
  if (/burger/.test(text)) keys.push('burger');
  if (/wrap/.test(text)) keys.push('wrap');
  if (/pasta/.test(text)) keys.push('pasta');
  if (/fries/.test(text)) keys.push('fries');
  if (/garlic bread/.test(text)) keys.push('garlic');
  if (/maggi/.test(text)) keys.push('maggi');
  if (/shake|brownie|cake|sundae|choco|dessert|oreo|kitkat/.test(text)) keys.push('sweets');
  if (/pepsi|cola|cold drink|mojito|coffee|tea|shake/.test(text)) keys.push('drinks');
  const isCombo = /combo|meal/i.test(item?.name || '') || String(item?.category_slug || '').toLowerCase() === 'combos';
  // Combos must not push a cold-drink add-on into every meal.
  return isCombo ? keys.filter(k => k !== 'drinks') : keys;
}
function buildDishAddons(item) {
  const keys = recipeKeys(item);
  const text = `${item?.name || ''} ${item?.description || ''}`.toLowerCase();
  const hasDrink = /pepsi|cola|cold drink|shake|coffee|tea|mojito/.test(text);
  const hasSavory = keys.some(k => k !== 'sweets' && k !== 'drinks');
  const seen = new Set(), out = [];
  const add = a => {
    const label = String(a?.label || '').trim();
    if (!label) return;
    const k = label.toLowerCase().replace(/\s+/g, ' ');
    if (seen.has(k)) return;
    if (!hasDrink && (/drink/i.test(label) || /\b(less ice|no ice|light ice)\b/i.test(label))) return;
    if (!hasSavory && /cheese|onion|mayo|garlic/i.test(label)) return;
    seen.add(k);
    const type = a.type || (a.charge === 0 ? 'free' : addonKind(label));
    out.push({ icon:a.icon || '✨', label, type, charge:addonCharge({ ...a, type }) });
  };
  keys.forEach(k => (RECIPE_ADDON_SETS[k] || []).forEach(add));
  const cfg = getPrefsForItem(item);
  if (cfg && cfg.enabled !== false && Array.isArray(cfg.options)) cfg.options.forEach(add);
  if (!out.length) add({ icon:'🌶️', label:'Medium Spicy', type:'free' });
  return out;
}

function openPrefMasterModal() {
  const sel = document.getElementById('pm-cat-sel');
  if (sel && sel.value) loadPrefMasterForCat(sel.value);
  document.getElementById('pref-master-m').classList.add('open');
}

function loadPrefMasterForCat(slug) {
  const cfg = (S.prefMaster && S.prefMaster[slug]) ? S.prefMaster[slug] : (DEFAULT_PREF_MASTER[slug] || { enabled: true, title: 'Customize & Add-ons', options: [] });
  document.getElementById('pm-enabled-sw').className = `switch ${cfg.enabled !== false ? 'on' : ''}`;
  document.getElementById('pm-title').value = cfg.title || 'Preferences / Add-ons';
  document.getElementById('pm-opts').value = (cfg.options || []).map(o => `${o.icon || '✨'} ${o.label}`).join(', ');
  const rates = addonRates();
  ['dip','topping','cheese','sauce'].forEach(k => {
    const el = document.getElementById(`pm-rate-${k}`);
    if (el) el.value = rates[k];
  });
}

async function aiSuggestPrefs() {
  const slug = document.getElementById('pm-cat-sel').value;
  const catObj = S.cats.find(x => x.slug === slug);
  const name = catObj ? catObj.name : slug;
  const btn = document.getElementById('pm-ai-btn');
  btn.disabled = true; btn.textContent = '✨ Thinking...';
  try {
    const prompt = `For a cafe menu category "${name}", suggest ONLY JSON {"title":"short customization title","options":["5 emoji + short option like 🍫 Choco Chips"]}. No Cheese/Onion on drinks or desserts!`;
    const r = await api('/ai/generate', 'POST', { module: 'pref_master', prompt });
    const parsed = JSON.parse((r.response || '').replace(/```json|```/g, '').trim());
    if (parsed.title) document.getElementById('pm-title').value = parsed.title;
    if (Array.isArray(parsed.options)) document.getElementById('pm-opts').value = parsed.options.join(', ');
    toast('✨ Gemini AI suggested matching options!', 'ok');
  } catch(e) {
    toast('✨ Default smart preferences loaded', 'info');
  } finally {
    btn.disabled = false; btn.textContent = '✨ Gemini AI Suggest';
  }
}

async function savePrefMaster() {
  const slug = document.getElementById('pm-cat-sel').value;
  const enabled = document.getElementById('pm-enabled-sw').classList.contains('on');
  const title = document.getElementById('pm-title').value.trim() || 'Preferences';
  const rawOpts = document.getElementById('pm-opts').value.split(',').map(x => x.trim()).filter(Boolean);
  const options = rawOpts.map(str => {
    const parts = str.split(/\s+/);
    const first = parts[0];
    if (parts.length > 1 && /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(first)) {
      return { icon: first, label: parts.slice(1).join(' ') };
    }
    return { icon: '✨', label: str };
  });
  S.prefMaster[slug] = { enabled, title, options };
  const rates = addonRates();
  ['dip','topping','cheese','sauce'].forEach(k => {
    const el = document.getElementById(`pm-rate-${k}`);
    if (el) rates[k] = Math.max(0, Number(el.value) || 0);
  });
  try {
    await persistFooterPatch({ pref_master: S.prefMaster, addon_rates: rates });
    S.addonRates = rates;
    document.getElementById('pref-master-m').classList.remove('open');
    toast('✅ Preferences & add-on charges saved!', 'ok');
  } catch(e) { toast(`❌ ${e.message}`, 'er'); }
}

// ══════════════ MENU FETCH & FILTER ══════════════
async function fetchMenu() {
  const c = document.getElementById('menu-cont');
  c.innerHTML = `<div class="dgrid">${Array(6).fill('<div class="ske" style="height:200px;border-radius:18px;"></div>').join('')}</div>`;
  try {
    const cid = S.activeCafe ? `?cafe_id=${S.activeCafe.id}` : '';
    S.items = await api('/menu' + cid);
  } catch(e) { S.items = window.STARTER_MENU_ITEMS || []; }
  updateHeroBanner();
  filterMenu();
  loadGallery();
}

function updateHeroBanner() {
  const feat = S.items.filter(i => i.available !== 0 && i.featured);
  const pick = feat[0] || S.items[0];
  if (!pick) return;
  S.heroItem = pick;
  document.getElementById('hero-name').textContent = pick.name;
  document.getElementById('hero-price').textContent = `₹${pick.price}`;
  document.getElementById('hero-sub').textContent = `${S.activeCafe?.name || 'Cafe'} · ${pick.category_name || 'Special'}`;
  const hi = document.getElementById('hero-img');
  hi.src = productImg(pick);
  hi.onerror = () => { hi.src = smartFallback(pick); };
}
function openFeaturedDish() { if (S.heroItem) openDM(enc(S.heroItem)); }
function getCartQty(id) { return S.cart.filter(c => c.id === id).reduce((s, c) => s + c.qty, 0); }

function filterMenu() {
  let items = S.items.filter(i => i.available !== 0);
  if (S.cat !== 'all') items = items.filter(i => i.category_slug === S.cat);
  if (S.subcat !== 'all') {
    const subObj = S.subcats.find(s => String(s.id) === String(S.subcat));
    const subWord = (subObj?.name || '').toLowerCase().split(' ')[0];
    items = items.filter(i => String(i.subcategory_id) === String(S.subcat) || (subWord && (i.name||'').toLowerCase().includes(subWord)));
  }
  if (S.vegOnly || S.filter === 'veg') items = items.filter(i => i.veg);
  if (S.filter === 'fast') items = items.filter(i => (i.prep_time || 15) <= 15);
  if (S.filter === 'under199') items = items.filter(i => i.price <= 199);
  if (S.filter === 'bestseller') items = items.filter(i => i.featured || i.is_combo || i.price >= 149);
  if (S.filter === 'fav') items = items.filter(i => S.favs.includes(i.id));
  if (S.q) {
    const q = S.q.toLowerCase();
    items = items.filter(i => i.name.toLowerCase().includes(q) || (i.description||'').toLowerCase().includes(q));
  }
  const adv = S.adv || {};
  if (adv.maxPrice > 0) items = items.filter(i => Number(i.price) <= adv.maxPrice);
  if (adv.maxPrep > 0) items = items.filter(i => (i.prep_time || 15) <= adv.maxPrep);
  if (adv.sort === 'price_asc') items.sort((a, b) => Number(a.price) - Number(b.price));
  else if (adv.sort === 'price_desc') items.sort((a, b) => Number(b.price) - Number(a.price));
  else if (adv.sort === 'fastest') items.sort((a, b) => (a.prep_time || 15) - (b.prep_time || 15));
  else if (adv.sort === 'name') items.sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
  document.getElementById('dish-cnt').textContent = `${items.length} items`;
  const c = document.getElementById('menu-cont');
  if (!items.length) { c.innerHTML = `<div class="empty"><div style="font-size:40px;">🔍</div><div>No dishes found</div></div>`; return; }
  const card = (i) => {
    const q = getCartQty(i.id);
    const fav = S.favs.includes(i.id);
    const fb = smartFallback(i);
    const name = escHtml(i.name);
    const desc = String(i.description || '').trim();
    const stepperHtml = q > 0
      ? `<div class="dc-step" onclick="event.stopPropagation()">
           <button onclick="quickDelta(${i.id},-1)">−</button>
           <span>${q}</span>
           <button onclick="quickDelta(${i.id},1)">+</button>
         </div>`
      : `<button class="dc-add-btn" onclick="event.stopPropagation();qadd('${enc(i)}')" aria-label="Add ${name}">+</button>`;
    return `<div class="dc" onclick="openDM('${enc(i)}')">
      <div class="dc-imgw">
        <img src="${productImg(i)}" alt="${name}" loading="lazy" onerror="this.onerror=null;this.src='${fb}'">
        ${i.featured ? `<span class="dc-bestseller">★ Bestseller</span>` : ''}
        <span class="dc-time">⏱ ${i.prep_time||15}m</span>
        <button class="dc-fav" onclick="event.stopPropagation();toggleFav(${i.id})">${fav?'❤️':'🤍'}</button>
      </div>
      <div class="dc-body">
        <div>
          <div class="dc-name">${name}</div>
          ${desc ? `<div class="dc-desc">${escHtml(desc)}</div>` : ''}
          <div class="dc-rate">${i.veg === 0 ? '' : '<span class="veg-sq"></span>'}</div>
        </div>
        <div class="dc-foot">
          <span class="dc-price-pill">₹${i.price}</span>
          ${stepperHtml}
        </div>
      </div>
    </div>`;
  };
  // "All" with no search, filter or sort: show the dishes under their category headings, in menu order
  const plainAll = S.cat === 'all' && !S.q && (!S.filter || S.filter === 'all') && !S.vegOnly
    && !(adv.sort && adv.sort !== 'rec') && !(adv.maxPrice > 0) && !(adv.maxPrep > 0);
  if (plainAll && (S.cats || []).length > 1) {
    const groups = [];
    const bySlug = new Map();
    (S.cats || []).forEach(cat => { const g = { cat, items: [] }; groups.push(g); bySlug.set(cat.slug, g); });
    const other = { cat: { name: 'More', slug: '' }, items: [] };
    items.forEach(i => (bySlug.get(i.category_slug) || other).items.push(i));
    groups.push(other);
    c.innerHTML = groups.filter(g => g.items.length).map(g =>
      `<h3 class="dgrp-h" data-s="${escHtml(g.cat.slug || '')}">${g.cat.icon ? escHtml(g.cat.icon) + ' ' : ''}${escHtml(g.cat.name)} <small>${g.items.length}</small></h3>` +
      `<div class="dgrid">${g.items.map(card).join('')}</div>`).join('');
    return;
  }
  c.innerHTML = `<div class="dgrid">${items.map(card).join('')}</div>`;
}

function quickDelta(id, d) {
  const it = S.cart.find(c => c.id === id);
  if (!it) return;
  it.qty += d;
  if (it.qty <= 0) S.cart = S.cart.filter(c => c !== it);
  save('cart'); updateCartUI(); filterMenu();
}

function toggleFav(id) { if (S.favs.includes(id)) S.favs = S.favs.filter(x => x !== id); else S.favs.push(id); save('favs'); filterMenu(); }
function doSearch(v) { S.q = v.trim(); document.getElementById('sclr').style.display = v ? 'block' : 'none'; filterMenu(); }
function clearSearch() { document.getElementById('sinp').value = ''; doSearch(''); }

// ══════════════ DISH DETAIL (DYNAMIC CATEGORY/ITEM PREFERENCES) ══════════════
function openDM(encoded) {
  const i = dec(encoded);
  S.detItem = i; S.detQty = 1; S.detExtras = [];
  S.detAddons = buildDishAddons(i);
  document.getElementById('dqn').textContent = '1';
  const dmImg = document.getElementById('dm-img');
  dmImg.src = productImg(i);
  dmImg.onerror = () => { dmImg.src = smartFallback(i); };
  document.getElementById('dm-cafe-lbl').textContent = `${S.activeCafe?.name || 'Cafe'} ✓`;
  document.getElementById('dm-name').textContent = i.name;
  document.getElementById('dm-cat').textContent = i.category_name || 'Fresh Kitchen';
  document.getElementById('dm-desc').textContent = i.description || 'Freshly prepared with quality ingredients.';
  renderRelatedItems(i);
  document.getElementById('dm-time').textContent = `${i.prep_time||15} min`;
  document.getElementById('dm-notes').value = '';

  const prefSec = document.getElementById('dm-pref-sec');
  const prefCfg = getPrefsForItem(i);
  if (S.detAddons.length) {
    prefSec.style.display = 'block';
    document.getElementById('dm-pref-title').textContent = `${prefCfg?.title || 'Add-ons'} · as per this dish`;
    document.getElementById('dm-extras').innerHTML = S.detAddons.map((a, idx) => {
      const img = addonImg(a.type, a.label), icon = escHtml(a.icon || '✨');
      return `
      <div class="topp-card" onclick="toggleExtra(this,${idx})">
        <div class="tiw">
          ${img ? `<img class="ti" src="${img}" alt="" loading="lazy" onerror="this.remove()">` : ''}
          <span class="te">${icon}</span>
        </div>
        <div class="tl">${escHtml(a.label)}</div>
        <div class="tp ${a.charge ? '' : 'free'}">${a.charge ? `+₹${a.charge}` : 'FREE'}</div>
      </div>`;
    }).join('');
  } else {
    prefSec.style.display = 'none';
    document.getElementById('dm-extras').innerHTML = '';
  }

  updateDmPrice();
  document.getElementById('dm').classList.add('open');
}
function toggleExtra(el, idx) {
  idx = Number(idx);
  el.classList.toggle('on');
  if (S.detExtras.includes(idx)) S.detExtras = S.detExtras.filter(x => x !== idx);
  else S.detExtras.push(idx);
  updateDmPrice();
}
function dqty(d) { S.detQty = Math.max(1, S.detQty + d); document.getElementById('dqn').textContent = S.detQty; updateDmPrice(); }
function selectedAddons() { return S.detExtras.map(i => S.detAddons[i]).filter(Boolean); }
function updateDmPrice() {
  if (!S.detItem) return;
  const extra = selectedAddons().reduce((s, a) => s + (Number(a.charge) || 0), 0);
  const tot = ((Number(S.detItem.price) || 0) + extra) * S.detQty;
  document.getElementById('dm-price').innerHTML = `₹${tot}${extra ? `<span style="font-size:11px;color:var(--text2);font-weight:700;"> +₹${extra * S.detQty} add-ons</span>` : ''}`;
  document.getElementById('dm-cta').textContent = `🛍️ Book Order ₹${tot}`;
}
function addFromDM() {
  if (!S.detItem) return;
  const picked = selectedAddons();
  const note = [...picked.map(a => a.label), document.getElementById('dm-notes').value.trim()].filter(Boolean).join(', ');
  addCart(S.detItem, S.detQty, note, picked);
  document.getElementById('dm').classList.remove('open');
  toast(`✅ ${S.detItem.name}${picked.length ? ` + ${picked.length} add-on${picked.length>1?'s':''}` : ''} added`, 'ok');
}

// ══════════════ CART, COUPONS, TIPS & AUTO-SYNC CHECKOUT ══════════════
function qadd(encoded) { const i = dec(encoded); addCart(i, 1, ''); toast(`✅ ${i.name} added`, 'ok'); }
function lineUnit(i) { return Number(i?.unitPrice ?? i?.price ?? 0) || 0; }
function addonSum(i) { return (Array.isArray(i?.addons) ? i.addons : []).reduce((s, a) => s + (Number(a?.charge) || 0), 0); }
function cartKey(item, notes, addons) {
  return `${item?.id ?? item?.name ?? 'item'}::${notes || ''}::${(addons || []).map(a => a.label).join('|')}`;
}
function comboParts(desc) {
  const parts = String(desc || '').split('+').map(s => s.trim()).filter(Boolean);
  return parts.length > 1 ? parts : undefined;
}
function addCart(item, qty, notes, addons) {
  addons = Array.isArray(addons) ? addons : [];
  const unitPrice = Math.round(((Number(item.price) || 0) + addonSum({ addons })) * 100) / 100;
  const key = cartKey(item, notes, addons);
  const ex = S.cart.find(c => (c.cartKey || cartKey(c, c.notes, c.addons)) === key);
  if (ex) ex.qty += qty;
  else S.cart.push({ ...item, qty, notes, cartKey:key, addons:[...addons], basePrice:Number(item.price) || 0, unitPrice });
  if (S.pendingOffer && activePromos()[S.pendingOffer] !== undefined) {
    S.promo = S.pendingOffer;
    S.pdisc = activePromos()[S.pendingOffer] || 0;
    const pi = document.getElementById('pi');
    if (pi) pi.value = S.pendingOffer;
    toast(`🏷️ ${S.pendingOffer} auto-applied to cart`, 'ok');
    S.pendingOffer = null;
  }
  save('cart'); updateCartUI(); filterMenu();
}
function changeQty(key, d) {
  key = String(key);
  const it = S.cart.find(c => (c.cartKey || cartKey(c, c.notes, c.addons)) === key);
  if (!it) return;
  it.qty += d;
  if (it.qty <= 0) S.cart = S.cart.filter(c => c !== it);
  save('cart'); updateCartUI(); renderCart(); filterMenu();
}
function totals() {
  const sub = S.cart.reduce((s, i) => s + lineUnit(i) * i.qty, 0);
  const disc = S.promo && activePromos()[S.promo] > 0 ? Math.round(sub * S.pdisc / 100) : 0;
  const freeDel = S.promo === 'FREEDEL' || sub >= 300;
  const del = S.mode === 'delivery' && sub > 0 ? (freeDel ? 0 : 40) : 0;
  const tip = S.mode === 'delivery' && sub > 0 ? (S.tip || 0) : 0;
  return { sub, disc, del, tip, total: Math.max(0, sub - disc + del + tip) };
}
function updateCartUI() {
  const n = S.cart.reduce((s, i) => s + i.qty, 0);
  const nb = document.getElementById('cart-nb');
  const bd = document.getElementById('bag-dot');
  if (nb) { nb.textContent = n; nb.className = `nb ${n>0?'on':''}`; }
  if (bd) { bd.textContent = n; bd.className = `bag-dot ${n>0?'on':''}`; }
  document.getElementById('cartcnt').textContent = `${n} item${n!==1?'s':''}`;
  updateFloatCart();
  if (S.page === 'cart') renderCart();
}
function updateFloatCart() {
  const fc = document.getElementById('float-cart');
  const n = S.cart.reduce((s, i) => s + i.qty, 0);
  if (n > 0 && S.page === 'home') {
    document.getElementById('fc-cnt').textContent = `${n}x`;
    document.getElementById('fc-tot').textContent = `₹${totals().total}`;
    fc.classList.add('show');
  } else fc.classList.remove('show');
}
function renderCart() {
  const list = document.getElementById('cart-list');
  const empty = document.getElementById('cart-empty');
  const summ = document.getElementById('csumm');
  const ex = document.getElementById('promo-extras');
  const cta = document.getElementById('cart-cta');
  if (!S.cart.length) {
    list.innerHTML = ''; empty.style.display = 'flex';
    summ.style.display = 'none'; ex.style.display = 'none'; cta.style.display = 'none'; return;
  }
  empty.style.display = 'none'; summ.style.display = 'block';
  ex.style.display = 'block'; cta.style.display = 'block';
  // Townside's quick-coupon chips only for Townside (Phase 2b); other businesses type their own codes
  const chipRow = ex.querySelector('.fchip') ? ex.querySelector('.fchip').parentElement : null;
  if (chipRow) chipRow.style.display = isTownsideCafe() ? 'flex' : 'none';
  const promoInput = document.getElementById('pi');
  if (promoInput && !isTownsideCafe()) promoInput.placeholder = 'Promo code';
  document.getElementById('tip-box').style.display = S.mode === 'delivery' ? 'block' : 'none';
  list.innerHTML = S.cart.map(it => {
    const fb = smartFallback(it);
    const key = it.cartKey || cartKey(it, it.notes, it.addons);
    const extra = addonSum(it);
    return `<div class="ci">
      <img src="${productImg(it)}" alt="${it.name}" onerror="this.onerror=null;this.src='${fb}'">
      <div style="flex:1;min-width:0;">
        <div style="font-size:13px;font-weight:800;color:#fff;">${escHtml(it.name)}</div>
        ${it.notes ? `<div style="font-size:11px;color:var(--text2);">📝 ${escHtml(it.notes)}</div>` : ''}
        ${extra ? `<div style="font-size:10px;font-weight:800;color:var(--gold-light);margin-top:2px;">+ ${escHtml((it.addons||[]).map(a=>a.label).join(', '))} · +₹${extra}/pc</div>` : ''}
        <div style="font-size:13px;font-weight:900;color:var(--gold);margin-top:2px;">₹${lineUnit(it) * it.qty}</div>
      </div>
      <div class="qtc">
        <button class="qtb" onclick="changeQty('${esc(key)}',-1)">−</button>
        <span class="qtn">${it.qty}</span>
        <button class="qtb" onclick="changeQty('${esc(key)}',1)">+</button>
      </div>
    </div>`;
  }).join('');
  const { sub, disc, del, tip, total } = totals();
  document.getElementById('csub').textContent = `₹${sub}`;
  document.getElementById('cdel').textContent = del === 0 ? 'FREE' : `₹${del}`;
  document.getElementById('ctot').textContent = `₹${total}`;
  const dr = document.getElementById('cdiscrow');
  dr.style.display = disc > 0 ? 'flex' : 'none';
  if (disc > 0) document.getElementById('cdisc').textContent = `-₹${disc}`;
  const tr = document.getElementById('ctiprow');
  tr.style.display = tip > 0 ? 'flex' : 'none';
  if (tip > 0) document.getElementById('ctip').textContent = `₹${tip}`;
  updateAppliedCouponUI();
}
function quickCoupon(code) { document.getElementById('pi').value = code; applyPromo(); }
function applyPromo() {
  const code = document.getElementById('pi').value.trim().toUpperCase();
  S.pendingOffer = null;
  const msg = document.getElementById('promo-msg');
  msg.style.display = 'block';
  if (!code) {
    S.promo = null; S.pdisc = 0; msg.style.color = 'var(--text2)'; msg.textContent = 'Enter a coupon code or choose from All coupons.';
    updateAppliedCouponUI(); renderCart(); return;
  }
  if (code in activePromos()) {
    S.promo = code; S.pdisc = activePromos()[code];
    msg.style.color = 'var(--gold)';
    msg.textContent = code === 'FREEDEL' ? '✅ Free Delivery unlocked!' : `✅ ${S.pdisc}% discount applied!`;
  } else {
    S.promo = null; S.pdisc = 0; msg.style.color = 'var(--red)';
    msg.textContent = Object.keys(activePromos()).length ? '❌ Invalid promo. Try: ' + Object.keys(activePromos()).join(', ') : '❌ Invalid promo code';
  }
  updateAppliedCouponUI(); renderCart();
}
function toggleCutlery() {
  S.noCutlery = !S.noCutlery;
  document.getElementById('cutlery-sw').className = `switch ${S.noCutlery?'on':''}`;
}
function setTip(amt, el) {
  S.tip = amt;
  el.parentNode.querySelectorAll('.fchip').forEach(b => b.classList.remove('on'));
  el.classList.add('on');
  renderCart();
}

function getUpiUri(amount, scheme='upi') {
  const pa = S.activeCafe?.upi_id || '';
  const pn = encodeURIComponent(S.activeCafe?.upi_merchant_name || S.activeCafe?.name || 'Cafe');
  const tn = encodeURIComponent((S.activeCafe?.name || 'Cafe') + ' Order Payment');
  const prefix = scheme === 'tez' ? 'tez://upi/pay' : scheme === 'phonepe' ? 'phonepe://pay' : scheme === 'paytmmp' ? 'paytmmp://pay' : 'upi://pay';
  return `${prefix}?pa=${pa}&pn=${pn}&am=${amount}&cu=INR&tn=${tn}`;
}

function setPayMethod(m, el) {
  S.payMethod = m;
  el.parentNode.querySelectorAll('.fchip').forEach(b => b.classList.remove('on'));
  el.classList.add('on');
  document.getElementById('upi-pay-box').style.display = m === 'upi' ? 'block' : 'none';
}

function openCheckout() {
  if (!S.cart.length) return;
  updateAuthSurfaces();
  if (S.cust) {
    document.getElementById('co-name').value = S.cust.name || '';
    document.getElementById('co-phone').value = S.cust.phone || '';
    if (S.cust.addr && !document.getElementById('co-addr').value) document.getElementById('co-addr').value = S.cust.addr;
  }
  const coPhone = document.getElementById('co-phone');
  if (coPhone) coPhone.readOnly = isLoggedIn();
  if (!document.getElementById('co-addr').value) {
    const def = S.addresses.find(a => a.def) || S.addresses[0];
    if (def) document.getElementById('co-addr').value = def.line;
  }
  renderSavedAddrChips();
  const tot = totals().total;
  document.getElementById('co-addr-sec').style.display = S.mode === 'delivery' ? 'block' : 'none';
  document.getElementById('co-tbl-sec').style.display = S.mode === 'dine-in' ? 'block' : 'none';
  document.getElementById('upi-amt-lbl').textContent = `₹${tot}`;
  document.getElementById('upi-id-lbl').textContent = `UPI: ${S.activeCafe?.upi_id || ''}`;
  const upiStr = getUpiUri(tot, 'upi');
  document.getElementById('upi-qr-img').src = `${API}/public/qr.svg?data=${encodeURIComponent(upiStr)}`;
  document.getElementById('com').classList.add('open');
  startUpiAutoSync(`TEMP-${Date.now()}`, tot, false);
}

function fillGpsAddress() {
  if (!S.userGps) return toast('📡 Fetching GPS...', 'info');
  document.getElementById('co-addr').value = `Near ${S.activeCafe?.city || 'Pathankot'} [GPS:${S.userGps.lat.toFixed(5)},${S.userGps.lng.toFixed(5)}]`;
  toast('📍 Live GPS coordinates added!', 'ok');
}

function launchUpiApp(scheme) { openExternal(getUpiUri(totals().total, scheme)); }

async function placeOrder() {
  const loggedInAtOrder = isLoggedIn();
  const name = document.getElementById('co-name').value.trim();
  const phone = loggedInAtOrder ? S.cust.phone : document.getElementById('co-phone').value.trim();
  const addr = document.getElementById('co-addr').value.trim();
  const utr = document.getElementById('co-utr').value.trim();
  if (!name) return toast('⚠️ Enter your name', 'er');
  if (phone.length < 10) return toast('⚠️ Enter valid 10-digit phone', 'er');
  if (S.mode === 'delivery' && !addr) return toast('⚠️ Enter delivery address', 'er');
  const btn = document.getElementById('pob');
  btn.disabled = true; btn.textContent = 'Placing Order...';
  const { disc, tip, total } = totals();
  const isUpiPaid = S.payMethod === 'upi';
  const noteParts = [];
  if (S.mode === 'delivery') noteParts.push(`Delivery: ${addr}`);
  if (S.noCutlery) noteParts.push('No Cutlery');
  if (tip > 0 && S.mode === 'delivery') noteParts.push(`Tip: ₹${tip}`);
  if (S.userGps && !addr.includes('[GPS:')) noteParts.push(`[GPS:${S.userGps.lat.toFixed(5)},${S.userGps.lng.toFixed(5)}]`);
  try {
    const r = await api('/orders', 'POST', {
      type: S.mode, customer_name: name, customer_phone: phone,
      customer_id: loggedInAtOrder ? S.cust.id : null,
      items: S.cart.map(i => ({
        menu_item_id: i.id, qty: i.qty, notes: i.notes || null,
        unit_price: lineUnit(i),
        customizations: (i.addons || []).map(a => ({
          customization_type: a.type || 'addon', name: a.label, price_adjustment: Number(a.charge) || 0
        })),
        sub_items: comboParts(i.description)
      })),
      discount: disc,
      payment_method: S.payMethod,
      payment_details: utr ? `UPI Ref: ${utr}` : (S.userGps ? `GPS: ${S.userGps.lat.toFixed(4)},${S.userGps.lng.toFixed(4)}` : null),
      amount_paid: isUpiPaid && utr ? total : 0,
      notes: noteParts.join(' | ') || null,
      ...(S.table ? { table_id: S.table } : {}),
    });
    stopUpiAutoSync();
    document.getElementById('com').classList.remove('open');
    const oid = r.order_number || r.id || `TS${Date.now()}`;
    if (!S.cust) {
      S.cust = { name, phone, addr };
      save('cust'); updateProfileUI(); updateAuthSurfaces();
    } else if (loggedInAtOrder && addr && !S.cust.addr) {
      S.cust.addr = addr; save('cust');
    }
    const placedOrder = {
      dbId: r.id || null, id: oid, cafeId: S.activeCafe?.id || 'townside',
      cafeName: S.activeCafe?.name || 'Cafe',
      trackToken: r.tracking_token || null,
      slipToken: r.slip_token || null,
      date: new Date().toISOString(), items: [...S.cart],
      total: r.total || total, mode: S.mode, status: 'active',
      kitchen_status: 'pending', payment_status: isUpiPaid && utr ? 'paid' : 'unpaid',
      notes: noteParts.join(' | '), gps: S.userGps,
      custPhone: phone || null,
      custId: loggedInAtOrder ? S.cust.id : null
    };
    S.activePendingPlacedOrder = placedOrder;
    S.history.unshift(placedOrder);
    save('orders');
    notifAdd('order', '🎉 Order Placed', `Order #${oid} kitchen ko bhej diya gaya hai. Live tracking shuru.`, `placed-${oid}`);
    S.cart = []; S.promo = null; S.pdisc = 0; S.tip = 0; save('cart');
    updateCartUI(); filterMenu();
    playChime('order');
    speakVoice(`Order placed successfully for ${name}!`);
    toast(`🎉 Order #${oid} sent to kitchen!`, 'ok');
    setTimeout(() => { goto('orders'); loadOrders(true); }, 500);
  } catch(e) { toast(`❌ ${e.message}`, 'er'); }
  finally { btn.disabled = false; btn.textContent = 'Confirm & Place Order 🎉'; }
}

// ══════════════ METADATA TAG PARSERS ══════════════
function parseOrderMeta(notes) {
  const raw = String(notes || '');
  const riderM = raw.match(/\[RIDER:([^:\]]*):([^:\]]*):([^:\]]*):([^\]]*)\]/);
  const rgpsM = raw.match(/\[RGPS:([-0-9.]+),([-0-9.]+)\]/);
  const cgpsM = raw.match(/\[GPS:([-0-9.]+),([-0-9.]+)\]/);
  const stageM = raw.match(/\[DSTAGE:([^\]]+)\]/);
  const cleanText = raw
    .replace(/\[RIDER:[^\]]+\]/g, '')
    .replace(/\[RGPS:[^\]]+\]/g, '')
    .replace(/\[DSTAGE:[^\]]+\]/g, '')
    .replace(/\[GPS:[^\]]+\]/g, '')
    .replace(/\s*\|\s*$/g, '')
    .replace(/^\s*\|\s*/g, '')
    .replace(/\|\s*\|/g, '|')
    .trim();
  return {
    cleanText,
    rider: riderM ? { id: riderM[1], name: riderM[2], phone: riderM[3], vehicle: riderM[4] } : null,
    riderGps: rgpsM ? { lat: Number(rgpsM[1]), lng: Number(rgpsM[2]) } : null,
    custGps: cgpsM ? { lat: Number(cgpsM[1]), lng: Number(cgpsM[2]) } : null,
    dstage: stageM ? stageM[1] : null,
  };
}
function buildNotesWithMeta(baseNotes, patch) {
  const m = parseOrderMeta(baseNotes);
  const parts = [];
  if (m.cleanText) parts.push(m.cleanText);
  const cg = patch.custGps !== undefined ? patch.custGps : m.custGps;
  if (cg) parts.push(`[GPS:${cg.lat.toFixed(5)},${cg.lng.toFixed(5)}]`);
  const r = patch.rider !== undefined ? patch.rider : m.rider;
  if (r) parts.push(`[RIDER:${r.id||''}:${r.name||''}:${r.phone||''}:${r.vehicle||''}]`);
  const rg = patch.riderGps !== undefined ? patch.riderGps : m.riderGps;
  if (rg) parts.push(`[RGPS:${rg.lat.toFixed(5)},${rg.lng.toFixed(5)}]`);
  const ds = patch.dstage !== undefined ? patch.dstage : m.dstage;
  if (ds) parts.push(`[DSTAGE:${ds}]`);
  return parts.join(' | ');
}
function timeAgo(iso) {
  if (!iso) return '';
  const diff = Math.max(0, Math.floor((Date.now() - new Date(iso.replace(' ', 'T') + (iso.includes('Z')?'':'Z')).getTime()) / 60000));
  if (isNaN(diff)) return '';
  if (diff < 1) return 'Just now';
  if (diff < 60) return `${diff}m ago`;
  return `${Math.floor(diff/60)}h ${diff%60}m ago`;
}

// ══════════════ CUSTOMER LIVE ORDER TRACKING ══════════════
function startTrackPoller() {
  stopTrackPoller();
  loadOrders(true);
  S.trackTimer = setInterval(() => { if (S.page === 'orders') syncLiveOrders(); }, 10000);
}
function stopTrackPoller() { if (S.trackTimer) { clearInterval(S.trackTimer); S.trackTimer = null; } }

async function loadOrders(forceSync = false) {
  load('orders');
  renderOrders();
  if (forceSync) await syncLiveOrders();
}

async function syncLiveOrders() {
    const activeWithId = visibleOrders().filter(o => o.dbId && !['completed','voided','cancelled'].includes(o.status));
  if (!activeWithId.length) return;
  let changed = false;
  await Promise.all(activeWithId.map(async h => {
    try {
      const tqs = h.trackToken ? `?track=${encodeURIComponent(h.trackToken)}` : '';
      const live = await api(`/orders/${h.dbId}${tqs}`);
      if (live && live.id) {
        const prevKey = orderStatusKey(h);
        h.status = live.status;
        h.kitchen_status = live.kitchen_status;
        h.payment_status = live.payment_status;
        h.notes = live.notes;
        h.total = live.total || h.total;
        h.estimated_prep_time = live.estimated_prep_time;
        if (Array.isArray(live.items) && live.items.length) {
          h.items = live.items.map(it => ({ id: it.menu_item_id || it.id, name: it.name, qty: it.qty, price: it.unit_price, notes: it.notes }));
        }
        const nextKey = orderStatusKey(h);
        if (prevKey !== nextKey) notifOrderStatus(h, nextKey);
        changed = true;
      }
    } catch(e) {}
  }));
  if (changed) { save('orders'); renderOrders(); }
  if (S.mapOrderId) refreshOrderMap(false);
}

function orderIsDone(o) {
  return ['completed', 'voided', 'cancelled'].includes((o.status || '').toLowerCase())
    || parseOrderMeta(o.notes).dstage === 'delivered';
}
function setOrdTab(el, t) {
  S.ordTab = t;
  document.querySelectorAll('#ord-tabs .ord-tab').forEach(b => b.classList.remove('on'));
  if (el) el.classList.add('on');
  renderOrders();
}
function switchOrdTab(t) {
  setOrdTab(document.querySelector(`#ord-tabs [data-ot="${t}"]`), t);
}
function renderOrders() {
  const c = document.getElementById('olist');
  if (!c) return;
  const all = visibleOrders();
  const active = all.filter(o => !orderIsDone(o));
  const done = all.filter(orderIsDone);
  const ca = document.getElementById('ord-cnt-active');
  const cd = document.getElementById('ord-cnt-completed');
  if (ca) ca.textContent = String(active.length);
  if (cd) cd.textContent = String(done.length);
  if (!S.history.length) {
    c.innerHTML = `<div class="empty"><div style="font-size:48px;">🛵</div><h3>No orders yet</h3><button class="btn primary sm" onclick="goto('home')">Order Food Now</button></div>`;
    return;
  }
  if (!all.length) {
    c.innerHTML = `<div class="empty">
      <div style="font-size:46px;">🔐</div>
      <h3>Login to see your orders</h3>
      <div style="font-size:12px;color:var(--text2);margin:6px 0 12px;">Aapke saved orders is account se linked hain. Login karke history & live tracking dekhein.</div>
      <button class="btn primary sm" onclick="showAuth('login')">Login / Register</button>
    </div>`;
    return;
  }
  const list = S.ordTab === 'completed' ? done : active;
  if (!list.length) {
    const isDone = S.ordTab === 'completed';
    c.innerHTML = `<div class="empty">
      <div style="font-size:44px;">${isDone ? '🍽️' : '🛵'}</div>
      <h3>${isDone ? 'No completed orders yet' : 'No active orders'}</h3>
      <div style="font-size:12px;color:var(--text2);margin:6px 0 12px;">${isDone ? 'Aapke past orders yahan dikhenge.' : 'Order karte hi live tracking yahan start ho jayegi.'}</div>
      <button class="btn primary sm" onclick="${isDone ? "switchOrdTab('active')" : "goto('home')"}">${isDone ? 'See Active Orders' : 'Order Food Now'}</button>
    </div>`;
    return;
  }
  c.innerHTML = list.map(o => {
    const meta = parseOrderMeta(o.notes);
    const isDel = o.mode === 'delivery';
    const steps = isDel ? ['Placed', 'Preparing', 'Ready', 'On Way', 'Delivered'] : ['Placed', 'Preparing', 'Ready', 'Served'];
    let idx = 0;
    const ks = (o.kitchen_status || 'pending').toLowerCase();
    const st = (o.status || 'active').toLowerCase();
    if (st === 'completed' || meta.dstage === 'delivered') idx = steps.length;
    else if (isDel && (meta.dstage === 'picked_up' || meta.dstage === 'arrived')) idx = 3;
    else if (ks === 'ready' || ks === 'served') idx = 2;
    else if (ks === 'preparing') idx = 1;

    const statusLbl = st === 'voided' || st === 'cancelled' ? 'Cancelled'
      : st === 'completed' || meta.dstage === 'delivered' ? 'Delivered'
      : meta.dstage === 'arrived' ? 'Rider at Doorstep'
      : meta.dstage === 'picked_up' ? 'Out for Delivery'
      : ks === 'ready' ? 'Food Ready'
      : ks === 'preparing' ? `Preparing (${o.estimated_prep_time||15}m)` : 'Order Placed';

    let riderHtml = '';
    if (isDel && st !== 'voided' && st !== 'cancelled') {
      const r = meta.rider;
      const rg = meta.riderGps;
      const cg = meta.custGps || o.gps || S.userGps;
      const km = (rg && cg) ? haversineKm(rg.lat, rg.lng, cg.lat, cg.lng) : null;
      const distStr = km !== null ? `${km.toFixed(1)} km · ~${Math.max(3, Math.round(km * 3.5))} min` : '—';
      const stageTxt = meta.dstage === 'assigned' ? 'Rider assigned — pickup pending'
        : meta.dstage === 'picked_up' ? 'On the way — order picked up'
        : meta.dstage === 'arrived' ? 'Rider aapke doorstep par hai'
        : 'Delivery partner assign ho raha hai';
      riderHtml = `<div class="ord-rider-card">
        <div class="ord-rider-top">
          <div class="ord-rider-ava">🛵</div>
          <div style="flex:1;min-width:0;">
            <div class="ord-rider-name">${r ? escHtml(r.name) : 'Assigning delivery partner…'}</div>
            <div class="ord-rider-sub">${escHtml(stageTxt)}</div>
          </div>
          <div class="ord-rider-eta">${distStr}</div>
        </div>
        <div class="ord-rider-acts">
          ${r && r.phone ? `<button class="btn secondary sm" style="flex:1;" onclick="openExternal('tel:${r.phone}')">📞 Call</button>` : ''}
          <button class="btn primary sm" style="flex:${r && r.phone ? 1 : 2};" onclick="openOrderMap('${o.id}')">🗺️ Live Map</button>
        </div>
      </div>`;
    }

    const doneOrCancelled = st === 'completed' || st === 'voided' || meta.dstage === 'delivered';
    const etaTable = isDel ? [28, 22, 14, 8, 0] : [18, 12, 5, 0];
    const etaMin = idx >= steps.length ? 0 : Math.max(4, etaTable[Math.min(idx, etaTable.length - 1)]);
    const trkHead = `<div class="trk-head"><span>Live Order Progress</span><span class="trk-eta">${idx >= steps.length ? '✅ Completed' : `⏱ ETA ~${etaMin} min`}</span></div>`;
    return `<div class="ocard">
      <div style="display:flex;justify-content:space-between;padding:12px 14px;border-bottom:1px solid var(--border);">
        <div><strong>#${o.id}</strong> · <span style="font-size:11px;color:var(--gold);font-weight:700;">${escHtml(o.cafeName||S.activeCafe?.name||'Cafe')}</span>
          <div style="font-size:11px;color:var(--text2);">${new Date(o.date).toLocaleString('en-IN',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'})} · ${o.mode}</div>
        </div>
        <span class="sbadge s-${st==='voided'?'cancelled':idx>=steps.length?'delivered':ks}">${statusLbl}</span>
      </div>
      <div style="padding:10px 14px;font-size:12px;color:var(--text);font-weight:600;line-height:1.5;">
        ${(o.items||[]).map(i=>`<div>• ${i.qty}× ${i.name}${i.notes?` <span style="color:var(--gold-light);">(${i.notes})</span>`:''}</div>`).join('')}
      </div>
      ${trkHead}
      <div class="trk"><div class="trk-row">${steps.map((s,i)=>`<div class="tstep ${i<idx?'done':''} ${i===idx?'cur':''}"><div class="tdot">${i<idx?'✓':(isDel?['📝','👨‍🍳','✅','🛵','🎉']:['📝','👨‍🍳','✅','🎉'])[i]}</div><div class="tlbl">${s}</div></div>`).join('')}</div></div>
      ${riderHtml}
      <div style="display:flex;justify-content:space-between;align-items:center;padding:10px 14px;border-top:1px solid var(--border);gap:8px;">
        <div>
          <span style="font-size:12px;color:var(--text2);">${o.payment_status==='paid'?'✅ Paid':'⏳ '+ (o.payment_status||'COD')}</span>
          <span style="font-size:16px;font-weight:900;color:var(--gold);margin-left:8px;font-family:'Outfit',sans-serif;">₹${o.total}</span>
        </div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end;">
          <button class="btn secondary sm" onclick="openSlipModal('${o.id}','bill')">🧾 Bill Slip</button>
          ${doneOrCancelled ? `<button class="btn secondary sm" onclick="openRateModal('${o.id}')">⭐ Rate</button>` : ''}
          <button class="btn primary sm" onclick="reorderItems('${o.id}')">🔄 Reorder</button>
        </div>
      </div>
    </div>`;
  }).join('');
}

function reorderItems(oid) {
  const o = S.history.find(x => String(x.id) === String(oid));
  if (!o || !o.items?.length) return;
  o.items.forEach(it => {
    const live = S.items.find(m => m.id === it.id || m.name === it.name) || it;
    addCart(live, it.qty || 1, it.notes || '');
  });
  toast('🛍️ Items added to cart!', 'ok');
  gotoCart();
}

function openRateModal(oid) {
  S.rateOrderId = oid; S.rateStars = 5;
  document.getElementById('rate-ord-lbl').textContent = `Order #${oid}`;
  document.getElementById('rate-txt').value = '';
  pickStar(5);
  document.getElementById('rate-m').classList.add('open');
}
function pickStar(n) {
  S.rateStars = n;
  const btns = document.querySelectorAll('#rate-stars button');
  btns.forEach((b, i) => b.style.opacity = i < n ? '1' : '0.28');
}
async function submitRating() {
  const oid = S.rateOrderId;
  const name = (S.cust && S.cust.name) ? S.cust.name : 'Guest Foodie';
  const msg = (document.getElementById('rate-txt')?.value || '').trim() || 'Loved the food and service!';
  document.getElementById('rate-m').classList.remove('open');
  try {
    await api('/theme/shoutouts', 'POST', {
      type: 'review', person_name: name, title: oid ? `Order #${oid}` : 'Verified Guest',
      message: msg, rating: S.rateStars
    });
    toast(`⭐ Thank you for ${S.rateStars}-star rating!`, 'ok');
    loadReviews();
  } catch (e) {
    toast('❌ ' + (e.message || 'Rating failed'), 'er');
  }
}

async function loadReviews() {
  const el = document.getElementById('reviews-strip');
  if (!el) return;
  el.innerHTML = '<div style="font-size:11px;color:var(--text2);padding:8px 0;">Loading reviews…</div>';
  try {
    const r = await api('/theme/shoutouts');
    const list = (r && Array.isArray(r.shoutouts)) ? r.shoutouts : (Array.isArray(r) ? r : []);
    renderReviews(list);
  } catch (e) {
    el.innerHTML = `<div style="font-size:11px;color:var(--text3);padding:8px 0;">Reviews unavailable</div>`;
  }
}

function renderReviews(list) {
  const el = document.getElementById('reviews-strip');
  if (!el) return;
  if (!list || !list.length) {
    el.innerHTML = '<div style="font-size:11px;color:var(--text3);padding:8px 0;">No reviews yet — be the first to rate!</div>';
    return;
  }
  el.innerHTML = list.slice(0, 12).map(rv => {
    const stars = '⭐'.repeat(Math.max(1, Math.min(5, Number(rv.rating) || 5)));
    return `<div style="min-width:250px;max-width:280px;background:var(--green-card);border:1px solid var(--border);border-radius:14px;padding:12px;flex-shrink:0;">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:6px;">
        <div style="font-size:12px;font-weight:900;color:#fff;">${escHtml(rv.person_name || 'Guest')}</div>
        <div style="font-size:11px;">${stars}</div>
      </div>
      <div style="font-size:10px;color:var(--gold-light);margin-bottom:4px;">${escHtml(rv.title || 'Verified Guest')}</div>
      <div style="font-size:11px;color:var(--text2);line-height:1.4;">${escHtml(rv.message || '')}</div>
    </div>`;
  }).join('');
}


// ══════════════ PARTNER PORTAL: OWNER/CHEF + RIDER LOGIN & HIRING ══════════════
function setPartnerAuthTab(tab) {
  S.partnerAuth = tab;
  document.getElementById('rp-pos').className = `tpill ${tab==='pos'?'on':''}`;
  document.getElementById('rp-rlogin').className = `tpill ${tab==='rlogin'?'on':''}`;
  document.getElementById('rp-rsignup').className = `tpill ${tab==='rsignup'?'on':''}`;
  document.getElementById('auth-pos-sec').style.display = tab === 'pos' ? 'block' : 'none';
  document.getElementById('auth-rlogin-sec').style.display = tab === 'rlogin' ? 'block' : 'none';
  document.getElementById('auth-rsignup-sec').style.display = tab === 'rsignup' ? 'block' : 'none';
  if (tab === 'pos' && typeof checkAppPosGatewayStatus === 'function') {
    checkAppPosGatewayStatus();
  }
  if (tab === 'rsignup') {
    populateRiderCafeDropdown();
    loadCafeConfig(document.getElementById('rr-cafe')?.value || S.activeCafe?.id || 'townside');
  }
}

function posTab(t) {
  document.getElementById('otp-t').className = `tpill ${t==='otp'?'on':''}`;
  document.getElementById('pass-t').className = `tpill ${t==='pass'?'on':''}`;
  document.getElementById('pos-otp').style.display = t === 'otp' ? 'block' : 'none';
  document.getElementById('pos-pass').style.display = t === 'pass' ? 'block' : 'none';
  if (t === 'pass' && !document.getElementById('pos-pc-ph').value) {
    document.getElementById('pos-pc-ph').value = document.getElementById('pos-ph').value || '';
  }
}
function backPhone() {
  S.otpPending = false;
  try { localStorage.removeItem('ts_otp_pending'); } catch(e) {}
  document.getElementById('phone-step').style.display = 'block';
  document.getElementById('verify-step').style.display = 'none';
}
async function checkAppPosGatewayStatus() {
  const el = document.getElementById('app-pos-gw-status');
  if (!el) return;
  try {
    const gw = await api('/auth/gateway-status');
    if (gw.connected) {
      const clean = String(gw.phone || '').replace(/\D/g, '').slice(-10);
      el.innerHTML = `<span style="color:#4ade80;font-weight:800;">🟢 WhatsApp Connected</span> (+91 ${clean || 'Active'})`;
      const phInp = document.getElementById('pos-ph');
      if (phInp && !phInp.value && clean) phInp.value = clean;
    } else {
      el.innerHTML = `<span style="color:#fca5a5;font-weight:800;">⚠️ WhatsApp Offline</span> — Master Passcode tab use karein`;
    }
  } catch (_) {
    el.textContent = 'WhatsApp status check unavailable';
  }
}

async function sendPosOTP(target='pos', overridePhone=null) {
  const ph = (overridePhone || document.getElementById('pos-ph').value).replace(/\D/g,'').slice(-10);
  if (ph.length < 10) return toast('⚠️ Enter valid 10-digit phone', 'er');
  document.getElementById('pos-ph').value = ph;
  S.otpTarget = target;
  setPartnerAuthTab('pos'); posTab('otp');
  const btn = document.getElementById('sotp-btn');
  if (btn) { btn.disabled = true; btn.textContent = 'Sending...'; }
  try {
    const res = await api('/auth/send-whatsapp-otp', 'POST', { phone: ph });
    S.otpPending = true;
    try { localStorage.setItem('ts_otp_pending', JSON.stringify({ phone: ph, target, ts: Date.now() })); } catch(e) {}
    document.getElementById('phone-step').style.display = 'none';
    document.getElementById('verify-step').style.display = 'block';
    document.getElementById('otp-ph').textContent = ph;
    const hint = document.getElementById('app-otp-hint-txt');
    if (hint) {
      hint.innerHTML = res.selfChatNotice
        ? `OTP sent to <strong>${ph}</strong> · WhatsApp mein <b>"Message Yourself"</b> chat check karein (sound silent ho sakta hai).`
        : `OTP sent to <strong>${ph}</strong> (WhatsApp check karein).`;
    }
    document.querySelectorAll('#otp-inputs .otpi').forEach(i => i.value = '');
    document.querySelectorAll('#otp-inputs .otpi')[0].focus();
    toast(res.selfChatNotice ? '📱 OTP sent to "Message Yourself" chat!' : '📱 WhatsApp OTP sent!', 'ok');
  } catch(e) { toast(`❌ ${e.message}`, 'er'); }
  finally { if (btn) { btn.disabled = false; btn.textContent = 'Send WhatsApp OTP'; } }
}

function resendPosOTP() {
  const ph = document.getElementById('pos-ph')?.value || '';
  if (!ph) return backPhone();
  sendPosOTP(S.otpTarget || 'pos', ph);
}
function onOtp(inp, idx) {
  if (inp.value && idx < 5) document.querySelectorAll('#otp-inputs .otpi')[idx+1].focus();
  const all = Array.from(document.querySelectorAll('#otp-inputs .otpi')).map(i => i.value).join('');
  if (all.length === 6) verifyPosOTP();
}
async function verifyPosOTP() {
  const otp = Array.from(document.querySelectorAll('#otp-inputs .otpi')).map(i => i.value).join('');
  if (otp.length < 6) return toast('⚠️ Enter 6-digit OTP', 'er');
  const ph = document.getElementById('pos-ph').value.trim();
  const btn = document.getElementById('votp-btn');
  btn.disabled = true; btn.textContent = 'Verifying...';
  try {
    const r = await api('/auth/verify-whatsapp-otp', 'POST', { phone: ph, otp });
    if (r.success === false) return toast(`❌ ${r.error || 'Wrong OTP'}`, 'er');
    S.otpPending = false; try { localStorage.removeItem('ts_otp_pending'); } catch(e) {}
    const roleStr = String(r.user?.role || r.role || '').toLowerCase();
    const isRider = S.otpTarget === 'rider' || roleStr.includes('rider') || roleStr.includes('delivery');
    S.pos = {
      token: r.token || null,
      id: r.user?.id || r.id || ph,
      role: r.user?.role || r.role || (isRider ? 'Delivery Rider' : 'Admin'),
      name: r.user?.name || r.name || (isRider ? 'Delivery Partner' : 'Owner'),
      phone: ph,
      cafeId: r.user?.cafe_id || S.activeCafe?.id || 'townside',
      isRider,
    };
    save('pos');
    if (typeof connectWS === 'function') connectWS(true);
    if (isRider) { showRiderDash(); toast(`🛵 Welcome Rider ${S.pos.name}!`, 'ok'); }
    else { showDash(); toast(`👑 POS Unlocked!`, 'ok'); }
  } catch(e) { toast(`❌ ${e.message}`, 'er'); }
  finally { btn.disabled = false; btn.textContent = 'Verify & Unlock ✓'; }
}
async function verifyPasscode() {
  const ph = (document.getElementById('pos-pc-ph').value || document.getElementById('pos-ph').value || '').replace(/\D/g,'').slice(-10);
  const code = document.getElementById('pos-pc').value.trim();
  if (ph.length !== 10) return toast('⚠️ Enter 10-digit registered mobile', 'er');
  if (!code) return toast('⚠️ Enter passcode', 'er');
  try {
    const r = await api('/auth/verify-master-passcode', 'POST', { phone: ph, passcode: code, cafeId: S.activeCafe?.id || 'townside' });
    if (r.success === false) return toast(`❌ ${r.error || 'Wrong passcode'}`, 'er');
    S.otpPending = false; try { localStorage.removeItem('ts_otp_pending'); } catch(e) {}
    S.pos = { token: r.token || null, id: r.user?.id || 1, role: r.user?.role || 'Owner', name: r.user?.name || 'Owner / Chef', phone: ph, isRider: false };
    save('pos');
    if (typeof connectWS === 'function') connectWS(true);
    showDash(); toast(`👑 POS Unlocked!`, 'ok');
  } catch(e) { toast(`❌ ${e.message || 'Wrong passcode'}`, 'er'); }
}

// ══════════════ RIDER HIRING, KYC & COMPLIANCE ══════════════
function formatAadhaar(inp) {
  let v = inp.value.replace(/\D/g, '').slice(0, 12);
  let parts = [];
  for (let i = 0; i < v.length; i += 4) parts.push(v.slice(i, i + 4));
  inp.value = parts.join(' ');
}

function updateDocBadge(input, badgeId) {
  const el = document.getElementById(badgeId);
  if (el) {
    if (input.files && input.files.length > 0) {
      el.textContent = `✅ Attached: ${input.files[0].name.slice(0,18)}...`;
      el.style.color = 'var(--gold)';
    } else {
      el.textContent = 'Doc not attached';
      el.style.color = 'var(--text3)';
    }
  }
}

function updatePayoutExplainer(model) {
  const box = document.getElementById('payout-explainer');
  if (!box) return;
  const p = S.riderPolicy || DEFAULT_RIDER_POLICY;
  const cafeName = S.activeCafe?.name || 'Cafe';
  if (model === 'salary') {
    box.innerHTML = `<strong>${cafeName} Fixed Salary + Allowance Policy:</strong><br>• Monthly Salary: <strong>₹${p.fixedSalary}/month</strong><br>• Travel Allowance (TA): <strong>₹${p.taDaily}/day</strong> · Daily Allowance (DA): <strong>₹${p.daDaily}/day</strong><br>• 100% customer tips credited directly`;
  } else if (model === 'hybrid') {
    box.innerHTML = `<strong>${cafeName} Hybrid Policy:</strong><br>• Monthly Salary: <strong>₹${p.fixedSalary}/mo</strong> + TA ₹${p.taDaily}/d + DA ₹${p.daDaily}/d<br>• Order Bonus: <strong>₹${p.basePay}/order + ${p.commPct}% Comm + ₹${p.perKmRate}/km</strong> (after ${p.baseKm}km)`;
  } else {
    box.innerHTML = `<strong>${cafeName} Dynamic Order & Distance Policy:</strong><br>• Base Pay: <strong>₹${p.basePay}/order</strong> + Order Comm: <strong>${p.commPct}%</strong><br>• Distance Rate: <strong>₹${p.perKmRate}/km</strong> beyond ${p.baseKm}km<br>• TA ₹${p.taDaily}/day + Milestone ₹${p.milestoneBonus} on ${p.milestoneTarget}+ orders<br>• 100% customer tips credited directly`;
  }
}

async function registerRiderWithCompliance() {
  const name = document.getElementById('rr-name').value.trim();
  const ph = document.getElementById('rr-ph').value.replace(/\D/g,'').slice(-10);
  const pin = document.getElementById('rr-pin').value.trim();
  const cafeId = document.getElementById('rr-cafe').value || S.activeCafe?.id || 'townside';
  const aadhar = document.getElementById('rr-aadhar').value.replace(/\s+/g,'').trim();
  const dl = document.getElementById('rr-dl').value.trim();
  const dlExp = document.getElementById('rr-dl-exp').value;
  const pcc = document.getElementById('rr-pcc').value.trim();
  const pccPs = document.getElementById('rr-pcc-ps').value.trim();
  const vtype = document.getElementById('rr-vtype').value;
  const vnum = document.getElementById('rr-vnum').value.trim() || 'Rider';
  const model = document.getElementById('rr-payout-model').value;
  const bank = document.getElementById('rr-bank').value.trim() || 'N/A';
  const upi = document.getElementById('rr-upi').value.trim() || `${ph}@upi`;

  if (!name) return toast('⚠️ Full Name enter karein', 'er');
  if (ph.length !== 10) return toast('⚠️ 10-digit mobile number enter karein', 'er');
  if (pin.length < 4) return toast('⚠️ 4-digit PIN enter karein', 'er');
  if (aadhar.length !== 12) return toast('⚠️ 12-digit Aadhaar Card number enter karein', 'er');
  if (!dl) return toast('⚠️ Driving License number enter karein', 'er');
  if (!pcc) return toast('⚠️ Police Clearance Certificate (PCC) number enter karein', 'er');

  const btn = document.getElementById('rr-btn');
  btn.disabled = true; btn.textContent = 'Submitting KYC & Generating Letter...';

  const p = S.riderPolicy || DEFAULT_RIDER_POLICY;
  const kycPayload = {
    aadhar, dl, dlExp: dlExp || '2030-01-01', pcc, pccPs: pccPs || 'District Sadar',
    vtype, vnum, model, bank, upi,
    policySnapshot: p,
    docStatus: 'pending_verification',
    offerDate: new Date().toLocaleDateString('en-IN', { day:'numeric', month:'short', year:'numeric' })
  };

  const addressField = `KYC:${JSON.stringify(kycPayload)}`;
  const aadharField = `UID:${aadhar}|PIN:${pin}`;
  const emergencyField = `${pccPs}|${vnum}|${upi}`;

  try {
    const sal = (model === 'salary' || model === 'hybrid') ? Number(p.fixedSalary || 0) : 0;
    const r = await api(`/rider/apply?cafe=${encodeURIComponent(cafeId)}`, 'POST', {
      name, phone: ph, pin, aadhar, salary: sal, address: addressField, emergency_contact: emergencyField
    });
    const staffId = r.staff_id;

    S.pos = {
      token: r.token || null,
      id: staffId, name, phone: ph, role: 'Delivery Rider',
      vehicle: `${vtype} ${vnum}`, cafeId, isRider: true, kyc: kycPayload
    };
    save('pos');
    if (typeof connectWS === 'function') connectWS(true);
    selectCafe(cafeId);

    try {
      const allKyc = JSON.parse(localStorage.getItem('ts_riders_kyc') || '{}');
      allKyc[staffId] = { id: staffId, name, phone: ph, ...kycPayload };
      localStorage.setItem('ts_riders_kyc', JSON.stringify(allKyc));
    } catch(e) {}

    toast('🎉 Rider Onboarding Complete! Offer Letter Generated', 'ok');
    playChime('payment');
    speakVoice(`Congratulations ${name}! Your Offer Letter is ready.`);
    showRiderDash();
    openOfferLetterModal(staffId, true);
  } catch(e) { toast(`❌ ${e.message}`, 'er'); }
  finally { btn.disabled = false; btn.textContent = '✅ Submit Documents & Generate Offer Letter'; }
}

async function loginRiderPin() {
  const ph = document.getElementById('rl-ph').value.replace(/\D/g,'').slice(-10);
  const pin = document.getElementById('rl-pin').value.trim();
  if (ph.length !== 10) return toast('⚠️ Enter 10-digit rider mobile', 'er');
  if (!pin) return toast('⚠️ Enter your 4-digit PIN', 'er');
  try {
    const r = await api('/rider/login', 'POST', { phone: ph, pin });
    const rider = r.rider || r.user || {};
    const kyc = rider.kyc || null;

    S.pos = {
      token: r.token || null,
      id: rider.id, name: rider.name, phone: ph, role: rider.role || 'Delivery Rider',
      vehicle: kyc ? `${kyc.vtype} ${kyc.vnum}` : 'Delivery Bike',
      cafeId: rider.cafe_id || S.activeCafe?.id || 'townside', isRider: true, kyc
    };
    save('pos');
    if (typeof connectWS === 'function') connectWS(true);
    showRiderDash();
    speakVoice(`Welcome back ${rider.name}`);
    toast(`🛵 Welcome back ${rider.name}!`, 'ok');
  } catch(e) { toast(`❌ ${e.message}`, 'er'); }
}

function loginRiderWhatsApp() {
  const ph = document.getElementById('rl-ph').value.replace(/\D/g,'').slice(-10);
  if (ph.length !== 10) return toast('⚠️ Enter registered 10-digit mobile first', 'er');
  sendPosOTP('rider', ph);
}

// ══════════════ OFFER LETTER & JOINING GENERATOR (DYNAMIC CAFE POLICY) ══════════════
function openOfferLetterModal(riderId, isCurrentRider=false) {
  let rider = null;
  if (isCurrentRider && S.pos?.isRider) rider = S.pos;
  else rider = S.staff.find(x => String(x.id) === String(riderId));

  let kyc = rider?.kyc || null;
  if (!kyc && rider?.address?.startsWith('KYC:')) {
    try { kyc = JSON.parse(rider.address.slice(4)); } catch(e) {}
  }
  if (!kyc) {
    try {
      const allKyc = JSON.parse(localStorage.getItem('ts_riders_kyc') || '{}');
      if (allKyc[riderId]) kyc = allKyc[riderId];
    } catch(e) {}
  }

  const cafeName = S.activeCafe?.name || 'Cafe';
  const cafeAddr = S.activeCafe?.address || 'Dalhousie Road, Pathankot';
  const p = kyc?.policySnapshot || S.riderPolicy || DEFAULT_RIDER_POLICY;

  const name = rider?.name || 'Rider Partner';
  const phone = rider?.phone || 'N/A';
  const aadharRaw = kyc?.aadhar || '123456789012';
  const maskedAadhar = aadharRaw.length === 12 ? `XXXX-XXXX-${aadharRaw.slice(-4)}` : aadharRaw;
  const dl = kyc?.dl || 'Verified DL';
  const pcc = kyc?.pcc ? `${kyc.pcc} (${kyc.pccPs || 'Verified'})` : 'Verified (Local PS)';
  const model = kyc?.model || p.mode || 'distance_order';

  document.getElementById('ol-cafe-title').textContent = `${cafeName.toUpperCase()} & LOGISTICS`;
  document.getElementById('ol-cafe-addr').textContent = cafeAddr;
  document.getElementById('ol-cafe-inline').textContent = cafeName;
  document.getElementById('ol-ref').textContent = `Ref: HR-RIDER/2026/${String(riderId||101).padStart(3,'0')}`;
  document.getElementById('ol-date').textContent = `Date: ${new Date().toLocaleDateString('en-IN', { day:'numeric', month:'short', year:'numeric' })}`;
  document.getElementById('ol-name').textContent = name;
  document.getElementById('ol-fname').textContent = name.split(' ')[0];
  document.getElementById('ol-phone').textContent = phone;
  document.getElementById('ol-aadhar').textContent = maskedAadhar;
  document.getElementById('ol-dl').textContent = dl;
  document.getElementById('ol-pcc').textContent = pcc;

  const termsEl = document.getElementById('ol-payout-terms');
  if (model === 'salary') {
    termsEl.innerHTML = `• Model: <strong>Fixed Monthly Salary + Allowances</strong><br>• Fixed Pay: <strong>₹${p.fixedSalary} / month</strong><br>• Travel Allowance (TA): <strong>₹${p.taDaily}/day</strong> · Daily Allowance (DA): <strong>₹${p.daDaily}/day</strong><br>• Customer Tips: <strong>100% direct transfer</strong> to bank/UPI`;
  } else if (model === 'hybrid') {
    termsEl.innerHTML = `• Model: <strong>Hybrid (Monthly Salary + TA/DA + Order & Distance Incentives)</strong><br>• Base Monthly Salary: <strong>₹${p.fixedSalary}/month</strong> | TA: ₹${p.taDaily}/day | DA: ₹${p.daDaily}/day<br>• Per-Order Incentive: <strong>₹${p.basePay}/order + ${p.commPct}% Commission + ₹${p.perKmRate}/km</strong> (after ${p.baseKm}km)<br>• Milestone Bonus: <strong>₹${p.milestoneBonus}</strong> on ${p.milestoneTarget}+ daily orders`;
  } else {
    termsEl.innerHTML = `• Model: <strong>Dynamic Distance & Order Commission Policy</strong><br>• Base Order Payout: <strong>₹${p.basePay} per delivered order</strong><br>• Order Value Commission: <strong>${p.commPct}% of order amount</strong><br>• Distance Rate: <strong>₹${p.perKmRate} per km</strong> beyond ${p.baseKm}km<br>• Daily Allowances: <strong>TA ₹${p.taDaily}/day</strong> · Milestone Bonus: <strong>₹${p.milestoneBonus}</strong> (${p.milestoneTarget}+ orders)<br>• Customer Tips: <strong>100% direct transfer</strong>`;
  }

  document.getElementById('letter-m').classList.add('open');
}

function printOfferLetter() { window.print(); }

function shareOfferLetterWhatsApp() {
  const cafe = S.activeCafe?.name || 'Cafe';
  const name = document.getElementById('ol-name').textContent;
  const ref = document.getElementById('ol-ref').textContent;
  const text = `*${cafe} — Official Offer & Joining Letter*\n\nCandidate: *${name}*\nRole: Express Delivery Partner\nRef No: ${ref}\nKYC & PCC Status: Cleared ✅\n\n_Generated via ${cafe} Partner Portal_`;
  openExternal(`whatsapp://send?text=${encodeURIComponent(text)}`);
}

// ══════════════ DASHBOARD SWITCHING & LOGOUT ══════════════
function showDash() {
  document.getElementById('pos-login').style.display = 'none';
  document.getElementById('rider-dash').style.display = 'none';
  document.getElementById('pos-dash').style.display = 'block';
  document.getElementById('pos-who').textContent = `${S.pos?.name || 'Admin'} · ${S.pos?.role || 'POS'}`;
  refreshDash();
  if (S.kdsTimer) clearInterval(S.kdsTimer);
  S.kdsTimer = setInterval(() => {
    if (S.pos && !S.pos.isRider) { loadKPIs(); loadKDS(false); }
  }, 15000);
}

function showRiderDash() {
  document.getElementById('pos-login').style.display = 'none';
  document.getElementById('pos-dash').style.display = 'none';
  document.getElementById('rider-dash').style.display = 'block';
  document.getElementById('rd-who').textContent = `${S.pos?.name || 'Rider'} · ${S.pos?.vehicle || 'Delivery Partner'}`;
  loadRiderPortal(true);
  if (S.kdsTimer) clearInterval(S.kdsTimer);
  S.kdsTimer = setInterval(() => {
    if (S.pos && S.pos.isRider) loadRiderPortal(false);
  }, 15000);
}

function posLogout() {
  try { if (S.pos?.token) api('/auth/logout', 'POST').catch(() => {}); } catch (_) {}
  S.pos = null; del('pos');
  if (S.kdsTimer) clearInterval(S.kdsTimer);
  if (typeof connectWS === 'function') connectWS(true);
  stopUpiAutoSync();
  if (S.riderWatchId) { navigator.geolocation.clearWatch(S.riderWatchId); S.riderWatchId = null; S.riderActive = false; }
  document.getElementById('pos-login').style.display = 'block';
  document.getElementById('pos-dash').style.display = 'none';
  document.getElementById('rider-dash').style.display = 'none';
  backPhone();
}

function setAdminTab(el, tab) {
  document.querySelectorAll('#pos-dash .atab').forEach(b => b.classList.remove('on'));
  el.classList.add('on');
  ['kds','billing','riders','tables','menu','stock','backup'].forEach(t => {
    const node = document.getElementById(`at-${t}`);
    if (node) node.style.display = t === tab ? 'block' : 'none';
  });
  if (tab === 'billing') { loadTablesAdmin(); renderPosMenu(''); }
  if (tab === 'riders') { renderPolicySummaryUI(); loadRidersTab(); }
  if (tab === 'tables') loadTablesAdmin();
  if (tab === 'menu') renderAdminMenu('');
  if (tab === 'stock') { loadStockAdmin(); loadStaffAdmin(); }
  if (tab === 'backup') { loadAppBackups(); }
}
function refreshDash() { loadCafeConfig(S.activeCafe?.id); loadKPIs(); loadKDS(true); loadTablesAdmin(); loadStaffAdmin(); loadAppBackupStatus(); toast('↻ POS Synced', 'info'); }

// ══════════════ KDS WITH FULL ITEM BREAKDOWN ══════════════
function setKdsFilter(el, kf) {
  el.parentNode.querySelectorAll('.fchip').forEach(b => b.classList.remove('on'));
  el.classList.add('on');
  S.kdsFilter = kf;
  renderKDS();
}

async function loadKPIs() {
  try {
    const r = await api('/dashboard/stats');
    document.getElementById('k-rev').textContent = `₹${Math.round(r.totalSales || 0)}`;
    document.getElementById('k-paid').textContent = `${r.paidOrders || 0} paid`;
    document.getElementById('k-ord').textContent = r.totalOrders || 0;
    document.getElementById('k-unpaid').textContent = `${r.unpaidOrders || 0} unpaid`;
    document.getElementById('k-kit').textContent = r.kitchenPending || 0;
    document.getElementById('k-low').textContent = r.lowStock || 0;
  } catch(e) {}
}

async function hydrateOrdersWithItems(orders, tickets) {
  const tMap = new Map();
  (tickets || []).forEach(t => tMap.set(Number(t.order_id), t));

  await Promise.all(orders.map(async o => {
    const t = tMap.get(Number(o.id));
    if (t) {
      o.ticket_id = o.ticket_id || t.id;
      o.ticket_status = o.ticket_status || t.status;
      try {
        const parsed = typeof t.items === 'string' ? JSON.parse(t.items) : (t.items || []);
        if (Array.isArray(parsed) && parsed.length) o.ticket_items = parsed;
      } catch(e) {}
    }
    if (Array.isArray(o.items) && o.items.length) {
      S.orderItemCache[o.id] = o.items;
    } else if (!S.orderItemCache[o.id]?.length) {
      try {
        const det = await api(`/orders/${o.id}`);
        if (det && Array.isArray(det.items) && det.items.length) {
          S.orderItemCache[o.id] = det.items;
        }
      } catch(e) {}
    }
    if (S.orderItemCache[o.id]?.length) {
      o.items = S.orderItemCache[o.id].map(di => {
        const ti = (o.ticket_items || []).find(x => x.name === di.name);
        return {
          ...di,
          sub_items: (di.sub_items?.length ? di.sub_items : ti?.sub_items) || [],
          customizations: di.customizations?.length ? di.customizations : (ti?.customizations || [])
        };
      });
    } else if (o.ticket_items?.length) {
      o.items = o.ticket_items;
    } else {
      o.items = [];
    }
  }));
}

async function loadKDS(silent = false) {
  try {
    const [ordersRes, kitchenRes] = await Promise.all([
      api('/orders'),
      api('/kitchen').catch(() => [])
    ]);
    const active = Array.isArray(ordersRes)
      ? ordersRes.filter(o => !['voided','cancelled','completed'].includes((o.status||'').toLowerCase()))
      : [];
    await hydrateOrdersWithItems(active, kitchenRes);

    let hasNew = false;
    active.forEach(o => {
      if ((o.kitchen_status === 'pending' || !o.kitchen_status) && !S.seenPendingIds.has(o.id)) {
        if (S.seenPendingIds.size > 0) hasNew = true;
        S.seenPendingIds.add(o.id);
      }
    });
    if (hasNew && S.soundOn && !silent) {
      playChime('order');
      speakVoice('New kitchen order received!');
      toast('🔔 New Order Received in Kitchen!', 'ok');
    }

    S.kds = active;
    renderKDS();
  } catch(e) {}
}

function renderOrderItemsHtml(o) {
  const items = (o.items && o.items.length) ? o.items : (o.ticket_items || []);
  if (!items.length) return `<div style="font-size:12px;color:var(--text3);">No item breakdown</div>`;
  return items.map(i => {
    const subs = Array.isArray(i.sub_items) ? i.sub_items : [];
    const custs = Array.isArray(i.customizations) ? i.customizations : [];
    const price = i.line_total || ((i.unit_price || 0) * (i.qty || 1));
    return `<div class="kds-item-row">
      <div style="flex:1;min-width:0;">
        <div style="display:flex;align-items:center;gap:6px;">
          <span class="kds-qty-pill">${i.qty || 1}×</span>
          <strong style="font-size:13px;color:#fff;">${i.name}</strong>
        </div>
        ${subs.map(s => `<div class="kds-subitem">↳ ${s}</div>`).join('')}
        ${custs.map(c => `<div class="kds-subitem">+ ${c.option_name || c.name || c}</div>`).join('')}
        ${i.notes ? `<span class="kds-note-pill">📝 ${i.notes}</span>` : ''}
      </div>
      ${price > 0 ? `<div style="font-size:12px;font-weight:900;color:var(--gold);flex-shrink:0;font-family:'Outfit',sans-serif;">₹${price}</div>` : ''}
    </div>`;
  }).join('');
}

function renderKDS() {
  const c = document.getElementById('kds-list');
  let list = S.kds;
  if (S.kdsFilter === 'pending') list = list.filter(o => (o.kitchen_status || 'pending') === 'pending');
  else if (S.kdsFilter === 'preparing') list = list.filter(o => o.kitchen_status === 'preparing');
  else if (S.kdsFilter === 'ready') list = list.filter(o => o.kitchen_status === 'ready');
  else if (S.kdsFilter === 'delivery') list = list.filter(o => o.type === 'delivery');

  if (!list.length) {
    c.innerHTML = `<div class="empty" style="padding:30px;"><div style="font-size:36px;">✅</div><div>All caught up in kitchen!</div></div>`;
    return;
  }

  c.innerHTML = list.map(o => {
    const ks = (o.kitchen_status || 'pending').toLowerCase();
    const meta = parseOrderMeta(o.notes);
    const ago = timeAgo(o.created_at);
    const tblStr = o.table_number ? `Table ${o.table_number}` : (o.table_id ? `Table ${o.table_id}` : '');
    const custPhone = o.customer_phone ? `<button style="color:var(--gold);font-weight:800;" onclick="openExternal('tel:${o.customer_phone}')">📞 ${o.customer_phone}</button>` : '';
    const riderBadge = meta.rider ? `<span style="background:rgba(245,200,66,0.15);border:1px solid var(--border);color:var(--gold-light);padding:2px 8px;border-radius:999px;font-weight:800;font-size:10px;">🛵 ${meta.rider.name}${meta.dstage?` (${meta.dstage})`:''}</span>` : '';
    const paid = o.payment_status === 'paid';

    return `<div class="kdscard">
      <div class="kds-h">
        <div style="min-width:0;">
          <div style="font-weight:900;font-size:14px;color:#fff;">#${o.order_number||o.id} · <span style="text-transform:capitalize;color:var(--gold);">${o.type||'order'}</span> ${tblStr?`<span style="background:rgba(245,200,66,0.18);color:var(--gold);padding:2px 7px;border-radius:6px;font-size:11px;margin-left:3px;border:1px solid var(--border);">🪑 ${tblStr}</span>`:''}</div>
          <div style="font-size:11px;color:var(--text2);margin-top:2px;">👤 ${o.customer_name||'Walk-in'} ${ago?`· ⏱ ${ago}`:''} · Est ${o.estimated_prep_time||15}m</div>
        </div>
        <div style="text-align:right;flex-shrink:0;">
          <span class="sbadge s-${ks}">${ks}</span>
          <div style="font-size:14px;font-weight:900;margin-top:3px;color:${paid?'var(--gold)':'#fca5a5'};font-family:'Outfit',sans-serif;">₹${o.total||0} · ${paid?'PAID':'UNPAID'}</div>
        </div>
      </div>

      <div class="kds-cust-bar">
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:6px;">
          <span>${custPhone || 'Walk-in Guest'}</span>
          ${riderBadge}
        </div>
        ${meta.cleanText ? `<div style="color:var(--gold-light);font-weight:700;">📍 ${meta.cleanText}</div>` : ''}
      </div>

      <div class="kds-items-box">${renderOrderItemsHtml(o)}</div>

      <div class="kds-tot-bar">
        <span>Sub ₹${o.subtotal||0} · Tax ₹${o.tax||0}${o.discount?` · Disc -₹${o.discount}`:''}</span>
        <strong style="color:var(--gold);font-family:'Outfit',sans-serif;">Total ₹${o.total||0}</strong>
      </div>

      <div class="kds-acts">
        ${ks === 'pending' ? `<button class="btn green sm" style="flex:1;" onclick="kdsAction(${o.id},'prep',${o.ticket_id||0})">👨‍🍳 Start Prep</button>` : ''}
        ${ks === 'preparing' ? `<button class="btn amber sm" style="flex:1;" onclick="kdsAction(${o.id},'ready',${o.ticket_id||0})">✅ Mark Ready</button>` : ''}
        ${o.ticket_id && (ks==='pending'||ks==='preparing') ? `<button class="btn secondary sm" onclick="addPrepTime(${o.ticket_id})">+5m</button>` : ''}
        ${o.type === 'delivery' || ks === 'ready' ? `<button class="btn blue sm" onclick="openAssignRider(${o.id})">🛵 ${meta.rider?'Reassign':'Assign Rider'}</button>` : ''}
        ${!paid ? `<button class="btn secondary sm" style="flex:1;" onclick="settleOrder(${o.id},${o.total||0},'cash',${o.ticket_id||0})">💰 Cash Paid</button><button class="btn primary sm" onclick="openOrderQr(${o.id},${o.total||0},${o.ticket_id||0})">📱 Auto-Sync QR</button>` : `<button class="btn green sm" style="flex:1;" onclick="kdsAction(${o.id},'done',${o.ticket_id||0})">✔ Complete</button>`}
        <button class="btn secondary sm" onclick="openSlipModal(${o.id},'kot')">🍳 KOT</button>
        <button class="btn secondary sm" onclick="openSlipModal(${o.id},'bill')">🧾 Bill</button>
        <button class="btn danger sm" onclick="kdsAction(${o.id},'cancel',${o.ticket_id||0})">✕</button>
      </div>
    </div>`;
  }).join('');
}

async function addPrepTime(ticketId) {
  try {
    await api(`/kitchen/${ticketId}/adjust-time`, 'POST', { delta_mins: 5 });
    toast('⏱ +5 mins added!', 'ok'); loadKDS(true);
  } catch(e) { toast(`❌ ${e.message}`, 'er'); }
}

async function kdsAction(id, act, ticketId=0) {
  try {
    if (act === 'prep') {
      await api(`/orders/${id}/start-prep`, 'POST', {});
      if (ticketId) await api(`/kitchen/${ticketId}/status`, 'PUT', { status: 'preparing' }).catch(()=>{});
    } else if (act === 'ready') {
      await api(`/orders/${id}`, 'PUT', { kitchen_status: 'ready' });
      if (ticketId) await api(`/kitchen/${ticketId}/status`, 'PUT', { status: 'ready' }).catch(()=>{});
      speakVoice(`Order #${id} is ready in kitchen!`);
    } else if (act === 'done') {
      await api(`/orders/${id}`, 'PUT', { status: 'completed', kitchen_status: 'served' });
      if (ticketId) await api(`/kitchen/${ticketId}/status`, 'PUT', { status: 'served' }).catch(()=>{});
    } else if (act === 'cancel') {
      await api(`/orders/${id}/cancel`, 'POST', { reason: 'Cancelled from POS' });
    }
    toast(`✅ Order updated`, 'ok'); loadKDS(true); loadKPIs();
  } catch(e) { toast(`❌ ${e.message}`, 'er'); }
}

async function settleOrder(id, amt, method='cash', ticketId=0) {
  try {
    const o = S.kds.find(x => x.id === id);
    const due = Math.max(0, Number(amt) - Number(o?.amount_paid || 0));
    if (due > 0) {
      await api('/payments', 'POST', { order_id: id, amount: due, method, recorded_by: S.pos?.id || null });
    }
    await api(`/orders/${id}`, 'PUT', { status: 'completed', kitchen_status: 'served' });
    if (ticketId) await api(`/kitchen/${ticketId}/status`, 'PUT', { status: 'served' }).catch(()=>{});
    playChime('payment');
    speakVoice(`Order #${id} paid and completed!`);
    toast(`💰 Order Paid (${method.toUpperCase()}) & Completed!`, 'ok');
    loadKDS(true); loadKPIs(); loadTablesAdmin();
  } catch(e) { toast(`❌ ${e.message}`, 'er'); }
}

function openOrderQr(id, amt, ticketId=0) {
  const vpa = S.activeCafe?.upi_id || '';
  document.getElementById('pos-qr-amt').textContent = `Order #${id} · ₹${amt}`;
  document.getElementById('pos-qr-vpa').textContent = `UPI ID: ${vpa}`;
  document.getElementById('pos-qr-img').src = `${API}/public/qr.svg?data=${encodeURIComponent(getUpiUri(amt,'upi'))}`;
  const btn = document.getElementById('pos-qr-confirm-btn');
  btn.textContent = '✅ Manually Confirm — Mark Paid';
  btn.onclick = () => { closePosQrModal(); settleOrder(id, amt, 'upi', ticketId); };
  document.getElementById('pos-qr-m').classList.add('open');
  startUpiAutoSync(id, amt, false);
}

function closePosQrModal() {
  stopUpiAutoSync();
  document.getElementById('pos-qr-m')?.classList.remove('open');
}

// ══════════════ POS 3-COL TOUCH BILLING GRID ══════════════
function setPosType(t, el) { S.posType = t; el.parentNode.querySelectorAll('.fchip').forEach(b => b.classList.remove('on')); el.classList.add('on'); }
function setPosCat(el, slug) {
  el.parentNode.querySelectorAll('.fchip').forEach(b => b.classList.remove('on'));
  el.classList.add('on'); S.posCat = slug; renderPosMenu(document.getElementById('pb-srch').value);
}
function renderPosMenu(q) {
  const l = document.getElementById('pb-menu-grid');
  const ql = (q||'').toLowerCase();
  const list = S.items.filter(i => i.available !== 0 && (S.posCat==='all' || i.category_slug===S.posCat) && (!ql || i.name.toLowerCase().includes(ql))).slice(0, 60);
  l.innerHTML = list.map(i => {
    const inBill = S.posCart.find(c => c.id === i.id);
    const fb = smartFallback(i);
    return `<div class="pos-tile ${inBill?'in-bill':''}" onclick="addPosItem(${i.id})">
      <img src="${productImg(i)}" alt="${i.name}" loading="lazy" onerror="this.onerror=null;this.src='${fb}'">
      ${inBill ? `<span class="pos-qty-badge">${inBill.qty}×</span>` : ''}
      <div class="pos-tile-b">
        <div class="pos-tile-n">${i.name}</div>
        <div class="pos-tile-p">₹${i.price}</div>
      </div>
    </div>`;
  }).join('');
}
function addPosItem(id) {
  const item = S.items.find(i => i.id === id);
  if (!item) return;
  const ex = S.posCart.find(c => c.id === id);
  if (ex) ex.qty++; else S.posCart.push({ id: item.id, name: item.name, price: item.price, qty: 1 });
  renderPosCart(); renderPosMenu(document.getElementById('pb-srch').value);
}
function renderPosCart() {
  const box = document.getElementById('pb-cart-box');
  if (!S.posCart.length) { box.style.display = 'none'; return; }
  box.style.display = 'block';
  const sub = S.posCart.reduce((s, i) => s + i.price * i.qty, 0);
  const disc = Math.max(0, Number(document.getElementById('pb-disc')?.value || 0));
  const tot = Math.max(0, sub - disc);
  document.getElementById('pb-cnt').textContent = S.posCart.reduce((s, i) => s + i.qty, 0);
  document.getElementById('pb-tot').textContent = `₹${tot}`;
  document.getElementById('pb-items').innerHTML = S.posCart.map(i => `<div style="display:flex;justify-content:space-between;padding:4px 0;color:#fff;"><span>${i.name} × ${i.qty}</span><span style="color:var(--gold);font-weight:800;">₹${i.price*i.qty} <button style="color:var(--red);margin-left:8px;font-weight:900;" onclick="remPosItem(${i.id})">✕</button></span></div>`).join('');
}
function remPosItem(id) { S.posCart = S.posCart.filter(c => c.id !== id); renderPosCart(); renderPosMenu(document.getElementById('pb-srch').value); }
function openPosUpiQr() {
  if (!S.posCart.length) return toast('Add items first', 'er');
  const sub = S.posCart.reduce((s, i) => s + i.price * i.qty, 0);
  const disc = Math.max(0, Number(document.getElementById('pb-disc')?.value || 0));
  const tot = Math.max(0, sub - disc);
  const vpa = S.activeCafe?.upi_id || '';
  document.getElementById('pos-qr-amt').textContent = `₹${tot}`;
  document.getElementById('pos-qr-vpa').textContent = `UPI ID: ${vpa}`;
  document.getElementById('pos-qr-img').src = `${API}/public/qr.svg?data=${encodeURIComponent(getUpiUri(tot,'upi'))}`;
  const btn = document.getElementById('pos-qr-confirm-btn');
  btn.textContent = '✅ Payment Received — Send KOT';
  btn.onclick = () => { closePosQrModal(); submitPosBill(tot); };
  document.getElementById('pos-qr-m').classList.add('open');
  startUpiAutoSync(`POS-${Date.now()}`, tot, true);
}
async function submitPosBill(paidAmt=null, utrRef=null) {
  if (!S.posCart.length) return;
  const pay = utrRef ? 'upi' : document.getElementById('pb-pay').value;
  const tbl = document.getElementById('pb-tbl').value;
  const cname = document.getElementById('pb-name').value.trim() || 'Walk-in Guest';
  const cphone = document.getElementById('pb-phone').value.trim() || null;
  const sub = S.posCart.reduce((s, i) => s + i.price * i.qty, 0);
  const disc = Math.max(0, Number(document.getElementById('pb-disc')?.value || 0));
  const tot = Math.max(0, sub - disc);
  const effectivePaid = paidAmt !== null ? paidAmt : (pay === 'unpaid' ? 0 : tot);
  const snapItems = S.posCart.map(i => ({ name: i.name, qty: i.qty, unit_price: i.price, line_total: i.price * i.qty }));
  try {
    const r = await api('/orders', 'POST', {
      type: S.posType, table_id: tbl ? Number(tbl) : null,
      customer_name: cname,
      customer_phone: cphone,
      items: S.posCart.map(i => ({ menu_item_id: i.id, qty: i.qty })),
      discount: disc, payment_method: pay === 'unpaid' ? null : pay,
      amount_paid: effectivePaid,
      payment_details: utrRef ? `Auto-Sync UPI: ${utrRef}` : null
    });
    S.posCart = []; document.getElementById('pb-disc').value = ''; renderPosCart(); renderPosMenu('');
    toast(`✅ Bill #${r.order_number || r.id} created & sent to kitchen!`, 'ok');
    const createdSnap = {
      id: r.id, order_number: r.order_number || r.id, type: S.posType,
      customer_name: cname, customer_phone: cphone, items: snapItems,
      subtotal: r.subtotal ?? sub, discount: r.discount ?? disc, tax: r.tax ?? 0,
      total: r.total ?? tot, payment_method: pay === 'unpaid' ? 'cash' : pay,
      payment_status: effectivePaid >= tot ? 'paid' : 'unpaid',
      created_at: new Date().toISOString()
    };
    openSlipModal(createdSnap, 'kot');
    loadKDS(true); loadKPIs();
  } catch(e) { toast(`❌ ${e.message}`, 'er'); }
}

// ══════════════ OWNER RIDERS MANAGEMENT & KYC INSPECTION ══════════════
async function loadRidersTab() {
  renderPolicySummaryUI();
  await Promise.all([loadKDS(true), loadStaffAdmin()]);
  const c = document.getElementById('riders-orders-list');
  const delOrders = S.kds.filter(o => o.type === 'delivery' || (o.notes||'').includes('Delivery'));
  if (!delOrders.length) {
    c.innerHTML = `<div class="empty" style="padding:22px;"><div style="font-size:32px;">📦</div><div>No active delivery orders</div></div>`;
  } else {
    c.innerHTML = delOrders.map(o => {
      const m = parseOrderMeta(o.notes);
      const calc = calcOrderRiderPayout(o);
      return `<div class="kdscard">
        <div class="kds-h">
          <div><strong>#${o.order_number||o.id}</strong> · ${o.customer_name||'Customer'}<div style="font-size:11px;color:var(--text2);">📞 ${o.customer_phone||'N/A'} · 📍 ~${calc.distKm} km (Rider Pay ₹${calc.totalPay})</div></div>
          <strong style="color:var(--gold);">₹${o.total||0}</strong>
        </div>
        <div class="kds-items-box">${renderOrderItemsHtml(o)}</div>
        <div style="padding:6px 14px;font-size:11px;color:var(--text2);">📍 ${m.cleanText||'Address'} ${m.rider?`· 🛵 <strong>${m.rider.name}</strong>`:''}</div>
        <div class="kds-acts">
          <button class="btn blue sm" style="flex:1;" onclick="openAssignRider(${o.id})">🛵 ${m.rider?'Change Rider':'Assign Rider'}</button>
          <button class="btn green sm" style="flex:1;" onclick="settleOrder(${o.id},${o.total||0},'cash',${o.ticket_id||0})">✅ Delivered & Paid</button>
        </div>
      </div>`;
    }).join('');
  }

  const rl = document.getElementById('admin-riders-list');
  const riders = S.staff.filter(st => (st.role||'').toLowerCase().includes('rider') || (st.role||'').toLowerCase().includes('delivery'));
  if (!riders.length) {
    rl.innerHTML = `<div class="empty" style="padding:20px;"><div>No riders registered yet. Naya rider add karein!</div></div>`;
  } else {
    rl.innerHTML = riders.map(st => {
      let kyc = null;
      if (st.address?.startsWith('KYC:')) {
        try { kyc = JSON.parse(st.address.slice(4)); } catch(e) {}
      }
      const isApproved = kyc?.docStatus === 'approved';
      return `<div class="admin-menu-row">
        <div style="flex:1;min-width:0;">
          <div style="display:flex;align-items:center;gap:6px;">
            <strong style="font-size:13px;color:#fff;">🛵 ${st.name}</strong>
            <span class="sbadge ${isApproved?'s-ready':'s-pending'}" style="font-size:9px;">${isApproved?'Approved':'Pending KYC'}</span>
          </div>
          <div style="font-size:11px;color:var(--text2);margin-top:2px;">📞 ${st.phone||''} · ${kyc ? `${kyc.vtype} (${kyc.vnum})` : 'Delivery Partner'}</div>
          <div style="display:flex;gap:6px;margin-top:6px;">
            <button class="btn secondary sm" style="padding:4px 8px;font-size:10px;" onclick="inspectRiderKyc(${st.id})">🔍 Inspect KYC Docs</button>
            <button class="btn primary sm" style="padding:4px 8px;font-size:10px;" onclick="openOfferLetterModal(${st.id})">📄 Offer Letter</button>
          </div>
        </div>
        <div class="switch ${st.status==='active'?'on':''}" onclick="toggleRiderStatus(${st.id},'${st.status}')"></div>
      </div>`;
    }).join('');
  }
}

async function inspectRiderKyc(riderId) {
  S._currentKycRiderId = riderId;
  const rider = S.staff.find(x => x.id === riderId);
  if (!rider) return;
  let kyc = null;
  if (rider.address?.startsWith('KYC:')) {
    try { kyc = JSON.parse(rider.address.slice(4)); } catch(e) {}
  }
  document.getElementById('kyc-rider-name').textContent = `${rider.name} · Phone: ${rider.phone}`;
  const d = document.getElementById('kyc-rider-details');
  d.innerHTML = `
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:8px;">
      <div><strong>Aadhaar:</strong> ${kyc?.aadhar || 'Attached'}</div>
      <div><strong>DL Number:</strong> ${kyc?.dl || 'Attached'}</div>
      <div><strong>DL Expiry:</strong> ${kyc?.dlExp || 'Valid'}</div>
      <div><strong>PCC Ref:</strong> ${kyc?.pcc || 'Verified'}</div>
      <div><strong>Police Station:</strong> ${kyc?.pccPs || 'Verified'}</div>
      <div><strong>Vehicle:</strong> ${kyc?.vtype || 'Bike'} (${kyc?.vnum || 'Reg'})</div>
      <div><strong>Payout Mode:</strong> ${kyc?.model || 'Dynamic Policy'}</div>
      <div><strong>UPI ID:</strong> ${kyc?.upi || rider.phone+'@upi'}</div>
    </div>
    <div style="font-size:11px;color:var(--gold-light);">Status: <strong>${kyc?.docStatus === 'approved' ? '✅ Documents Approved & Verified' : '⏳ Pending Owner Approval'}</strong></div>
  `;
  document.getElementById('rider-kyc-m').classList.add('open');
}

async function approveRiderKyc() {
  if (!S._currentKycRiderId) return;
  const rider = S.staff.find(x => x.id === S._currentKycRiderId);
  if (!rider) return;
  let kyc = {};
  if (rider.address?.startsWith('KYC:')) {
    try { kyc = JSON.parse(rider.address.slice(4)); } catch(e) {}
  }
  kyc.docStatus = 'approved';
  kyc.approvedAt = new Date().toISOString();
  try {
    await api(`/staff/${rider.id}`, 'PUT', { ...rider, address: `KYC:${JSON.stringify(kyc)}`, status: 'active' });
    toast(`✅ ${rider.name}'s Documents Approved & Joining Letter Issued!`, 'ok');
    document.getElementById('rider-kyc-m').classList.remove('open');
    loadRidersTab();
    openOfferLetterModal(rider.id);
  } catch(e) { toast(`❌ ${e.message}`, 'er'); }
}

async function toggleRiderStatus(id, cur) {
  const st = S.staff.find(x => x.id === id);
  if (!st) return;
  const next = cur === 'active' ? 'inactive' : 'active';
  try {
    await api(`/staff/${id}`, 'PUT', { ...st, status: next });
    toast(next === 'active' ? '🟢 Rider Activated' : '🔴 Rider Paused', 'ok');
    loadRidersTab();
  } catch(e) { toast(`❌ ${e.message}`, 'er'); }
}

async function openAssignRider(orderId) {
  S.assignOrderId = orderId;
  document.getElementById('assign-ord-lbl').textContent = `Select registered rider for Order #${orderId}`;
  await loadStaffAdmin();
  const riders = S.staff.filter(st => st.status === 'active' && ((st.role||'').toLowerCase().includes('rider') || (st.role||'').toLowerCase().includes('delivery')));
  const box = document.getElementById('assign-rider-list');
  if (!riders.length) {
    box.innerHTML = `<div class="empty" style="padding:20px;"><div>No active Delivery Riders registered yet. Rider Hiring se register karein!</div></div>`;
  } else {
    box.innerHTML = riders.map(r => `<div class="admin-menu-row" style="margin:0 0 8px;border:1px solid var(--border);cursor:pointer;" onclick="assignRiderToOrder(${orderId},${r.id})">
      <div>
        <div style="font-size:14px;font-weight:900;color:#fff;">🛵 ${r.name}</div>
        <div style="font-size:11px;color:var(--text2);">📞 ${r.phone||''}</div>
      </div>
      <button class="btn primary sm">Assign →</button>
    </div>`).join('');
  }
  document.getElementById('assign-rider-m').classList.add('open');
}

async function assignRiderToOrder(orderId, riderId) {
  const rider = S.staff.find(r => r.id === riderId);
  const o = S.kds.find(x => x.id === orderId) || (await api(`/orders/${orderId}`).catch(()=>null));
  if (!rider || !o) return;
  const newNotes = buildNotesWithMeta(o.notes, {
    rider: { id: rider.id, name: rider.name, phone: rider.phone, vehicle: 'Express Bike' },
    dstage: 'assigned'
  });
  try {
    await api(`/orders/${orderId}`, 'PUT', { notes: newNotes });
    document.getElementById('assign-rider-m').classList.remove('open');
    toast(`🛵 Assigned to ${rider.name}!`, 'ok');
    loadKDS(true);
    if (document.getElementById('at-riders').style.display === 'block') loadRidersTab();
  } catch(e) { toast(`❌ ${e.message}`, 'er'); }
}

// ══════════════ DEDICATED RIDER PARTNER PORTAL (DYNAMIC PAYOUT) ══════════════
function setRiderTab(el, tab) {
  document.querySelectorAll('#rider-dash .atab').forEach(b => b.classList.remove('on'));
  el.classList.add('on');
  S.riderTab = tab;
  renderRiderPortal();
}

let _riderGpsLastPush = 0;
function pushRiderGpsThrottled(force) {
  if (!S.riderActive || !S.riderGps || !S.pos?.isRider) return;
  const now = Date.now();
  if (!force && now - _riderGpsLastPush < 15000) return;
  _riderGpsLastPush = now;
  const myPhone = String(S.pos.phone || '').slice(-10);
  const myId = String(S.pos.id || '');
  const mine = (S._riderActiveOrders || []).filter(o => {
    const m = parseOrderMeta(o.notes);
    if (!m.rider) return false;
    return (myPhone && String(m.rider.phone || '').slice(-10) === myPhone) || (myId && String(m.rider.id) === myId);
  });
  mine.forEach(o => {
    const notes = buildNotesWithMeta(o.notes, { riderGps: S.riderGps });
    api(`/orders/${o.id}`, 'PUT', { notes }).catch(() => {});
  });
}
function toggleRiderGps() {
  S.riderActive = !S.riderActive;
  const sw = document.getElementById('rider-gps-sw');
  const card = document.getElementById('rd-duty-card');
  const title = document.getElementById('rd-duty-title');
  const txt = document.getElementById('rd-gps-txt');
  sw.className = `switch ${S.riderActive?'on':''}`;
  card.className = `duty-card ${S.riderActive?'online':''}`;
  if (S.riderActive && navigator.geolocation) {
    title.textContent = '🟢 ON DUTY — Live GPS Active';
    S.riderWatchId = navigator.geolocation.watchPosition(p => {
      S.riderGps = { lat: p.coords.latitude, lng: p.coords.longitude };
      txt.textContent = `Streaming GPS: ${S.riderGps.lat.toFixed(4)}, ${S.riderGps.lng.toFixed(4)}`;
      pushRiderGpsThrottled();
    }, () => {}, { enableHighAccuracy: true });
    toast('🛵 You are ON DUTY & GPS Live!', 'ok');
  } else {
    title.textContent = '🔴 OFF DUTY — Offline';
    if (S.riderWatchId) { navigator.geolocation.clearWatch(S.riderWatchId); S.riderWatchId = null; }
    txt.textContent = 'Toggle ON to stream live GPS & accept orders';
  }
}

async function loadRiderPortal(force=false) {
  try {
    await loadCafeConfig(S.pos?.cafeId || S.activeCafe?.id);
    const [ordersRes, kitchenRes] = await Promise.all([
      api('/orders'),
      api('/kitchen').catch(() => [])
    ]);
    const list = Array.isArray(ordersRes) ? ordersRes : [];
    const activeDel = list.filter(o => !['voided','cancelled','completed'].includes((o.status||'').toLowerCase()) && (o.type === 'delivery' || (o.notes||'').includes('Delivery')));
    await hydrateOrdersWithItems(activeDel, kitchenRes);
    S._riderAllOrders = list;
    S._riderActiveOrders = activeDel;
    renderRiderPortal();
  } catch(e) {}
}

function renderRiderPortal() {
  const all = S._riderAllOrders || [];
  const activeDel = S._riderActiveOrders || [];
  const myPhone = String(S.pos?.phone || '').slice(-10);
  const myId = String(S.pos?.id || '');
  const p = S.riderPolicy || DEFAULT_RIDER_POLICY;

  const isMine = o => {
    const m = parseOrderMeta(o.notes);
    if (!m.rider) return false;
    return (myPhone && String(m.rider.phone||'').slice(-10) === myPhone) || (myId && String(m.rider.id) === myId);
  };

  const poolOrders = activeDel.filter(o => !parseOrderMeta(o.notes).rider);
  const myActive = activeDel.filter(isMine);
  const myDone = all.filter(o => (o.status === 'completed' || parseOrderMeta(o.notes).dstage === 'delivered') && isMine(o));

  const tripEarnings = myDone.reduce((sum, o) => sum + calcOrderRiderPayout(o).totalPay, 0);
  const taDa = (Number(p.taDaily || 0) + Number(p.daDaily || 0));
  const bonus = myDone.length >= Number(p.milestoneTarget || 999) ? Number(p.milestoneBonus || 0) : 0;

  document.getElementById('rd-k-act').textContent = myActive.length;
  document.getElementById('rd-k-pool').textContent = `${poolOrders.length} waiting`;
  document.getElementById('rd-k-del').textContent = `${myDone.length} trips (+TA/DA ₹${taDa})`;
  document.getElementById('rd-k-earn').textContent = `₹${tripEarnings + taDa + bonus}`;

  const c = document.getElementById('rd-list');
  const showList = S.riderTab === 'pool' ? poolOrders : S.riderTab === 'active' ? myActive : myDone;
  if (!showList.length) {
    c.innerHTML = `<div class="empty" style="padding:36px;"><div style="font-size:40px;">${S.riderTab==='pool'?'🔔':S.riderTab==='active'?'🛵':'💰'}</div><div>No ${S.riderTab} orders right now</div></div>`;
    return;
  }

  c.innerHTML = showList.map(o => {
    const m = parseOrderMeta(o.notes);
    const paid = o.payment_status === 'paid';
    const dstage = m.dstage || 'assigned';
    const calc = calcOrderRiderPayout(o);
    const mapUrl = m.custGps ? `https://maps.google.com/?q=${m.custGps.lat},${m.custGps.lng}` : `https://maps.google.com/?q=${encodeURIComponent(m.cleanText || 'Pathankot')}`;

    let acts = '';
    if (S.riderTab === 'pool') {
      acts = `<button class="btn primary sm" style="flex:1;" onclick="riderAcceptOrder(${o.id})">✅ Accept (~${calc.distKm}km · Earn ₹${calc.totalPay})</button>`;
    } else if (S.riderTab === 'active') {
      acts = `
        ${dstage === 'assigned' ? `<button class="btn amber sm" style="flex:1;" onclick="riderUpdateStage(${o.id},'picked_up')">📦 Confirm Picked Up</button>` : ''}
        ${dstage === 'picked_up' ? `<button class="btn blue sm" style="flex:1;" onclick="riderUpdateStage(${o.id},'arrived')">📍 Reached Customer</button>` : ''}
        ${paid
          ? `<button class="btn green sm" style="flex:1;" onclick="riderDeliverOrder(${o.id},${o.total||0},true)">✅ Mark Delivered</button>`
          : `<button class="btn primary sm" style="flex:1;" onclick="riderDeliverOrder(${o.id},${o.total||0},false,'cash')">💵 Collect ₹${o.total||0} & Deliver</button>
             <button class="btn secondary sm" onclick="openRiderQr(${o.id},${o.total||0})">📱 Auto-Sync QR</button>`}
      `;
    }

    return `<div class="kdscard">
      <div class="kds-h">
        <div>
          <strong>#${o.order_number||o.id}</strong> · <span style="color:var(--gold);">${o.kitchen_status||'pending'}</span>
          <div style="font-size:11px;color:var(--text2);margin-top:2px;">👤 ${o.customer_name||'Customer'} · ⏱ ${timeAgo(o.created_at)} · 📍 ${calc.distKm} km</div>
        </div>
        <div style="text-align:right;">
          <span class="sbadge s-${paid?'delivered':'active'}">${paid?'PAID ONLINE':'COLLECT COD'}</span>
          <div style="font-size:15px;font-weight:900;margin-top:3px;color:var(--gold);font-family:'Outfit',sans-serif;">₹${o.total||0}</div>
          <div style="font-size:10px;color:var(--gold-light);">Payout: ₹${calc.totalPay}</div>
        </div>
      </div>
      <div class="kds-cust-bar">
        <div style="font-weight:700;color:var(--gold-light);">📍 Drop: ${m.cleanText || 'Customer Address'}</div>
        <div style="display:flex;gap:8px;margin-top:6px;">
          ${o.customer_phone ? `<button class="btn secondary sm" style="flex:1;" onclick="openExternal('tel:${o.customer_phone}')">📞 Call Customer</button>` : ''}
          <button class="btn secondary sm" style="flex:1;" onclick="openExternal('${mapUrl}')">🗺️ Open Maps</button>
        </div>
      </div>
      ${o.items?.length ? `<div class="kds-items-box">${renderOrderItemsHtml(o)}</div>` : ''}
      ${acts ? `<div class="kds-acts">${acts}</div>` : ''}
    </div>`;
  }).join('');
}

async function riderAcceptOrder(orderId) {
  const o = (S._riderActiveOrders || []).find(x => x.id === orderId);
  if (!o) return;
  const newNotes = buildNotesWithMeta(o.notes, {
    rider: { id: S.pos.id, name: S.pos.name, phone: S.pos.phone, vehicle: S.pos.vehicle || 'Bike' },
    riderGps: S.riderGps || S.userGps || null,
    dstage: 'assigned'
  });
  try {
    await api(`/orders/${orderId}`, 'PUT', { notes: newNotes });
    toast('🛵 Order Accepted! Pick up from Cafe', 'ok');
    speakVoice('Order accepted. Please proceed to kitchen for pickup.');
    S.riderTab = 'active';
    document.querySelectorAll('#rider-dash .atab').forEach(b => b.classList.toggle('on', b.dataset.rt === 'active'));
    await loadRiderPortal(true);
  } catch(e) { toast(`❌ ${e.message}`, 'er'); }
}

async function riderUpdateStage(orderId, stage) {
  const o = (S._riderActiveOrders || []).find(x => x.id === orderId);
  if (!o) return;
  const newNotes = buildNotesWithMeta(o.notes, {
    riderGps: S.riderGps || S.userGps || null,
    dstage: stage
  });
  try {
    await api(`/orders/${orderId}`, 'PUT', {
      notes: newNotes,
      ...(stage === 'picked_up' ? { kitchen_status: 'served' } : {})
    });
    toast(stage === 'picked_up' ? '📦 Picked up — On the way!' : '📍 Marked Arrived!', 'ok');
    await loadRiderPortal(true);
  } catch(e) { toast(`❌ ${e.message}`, 'er'); }
}

async function riderDeliverOrder(orderId, total, alreadyPaid, method='cash') {
  const o = (S._riderActiveOrders || []).find(x => x.id === orderId);
  const newNotes = buildNotesWithMeta(o?.notes || '', { riderGps: S.riderGps || S.userGps || null, dstage: 'delivered' });
  try {
    if (!alreadyPaid && total > 0) {
      await api('/payments', 'POST', { order_id: orderId, amount: total, method, recorded_by: S.pos?.id || null });
    }
    await api(`/orders/${orderId}`, 'PUT', { status: 'completed', kitchen_status: 'served', notes: newNotes });
    playChime('payment');
    speakVoice(`Order #${orderId} delivered successfully. Great job!`);
    toast('🎉 Delivered & Completed!', 'ok');
    await loadRiderPortal(true);
  } catch(e) { toast(`❌ ${e.message}`, 'er'); }
}

function openRiderQr(id, amt) {
  const vpa = S.activeCafe?.upi_id || '';
  document.getElementById('pos-qr-amt').textContent = `COD Order #${id} · ₹${amt}`;
  document.getElementById('pos-qr-vpa').textContent = `UPI ID: ${vpa}`;
  document.getElementById('pos-qr-img').src = `${API}/public/qr.svg?data=${encodeURIComponent(getUpiUri(amt,'upi'))}`;
  const btn = document.getElementById('pos-qr-confirm-btn');
  btn.textContent = '✅ Customer Paid UPI — Mark Delivered';
  btn.onclick = () => { closePosQrModal(); riderDeliverOrder(id, amt, false, 'upi'); };
  document.getElementById('pos-qr-m').classList.add('open');
  startUpiAutoSync(id, amt, false);
}

// ══════════════ TABLES, MENU ADMIN, STOCK & STAFF ══════════════
async function loadTablesAdmin() {
  try {
    S.tables = await api('/tables');
    const sel = document.getElementById('pb-tbl');
    if (sel) sel.innerHTML = `<option value="">No Table</option>` + S.tables.map(t => `<option value="${t.id}">${t.name || 'Table '+t.table_number} (${t.status})</option>`).join('');
    const g = document.getElementById('admin-tbl-grid');
    if (!g) return;
    g.innerHTML = S.tables.map(t => {
      const occ = t.status === 'occupied';
      return `<div class="tbl-card ${occ?'occ':'free'}" onclick="toggleTable(${t.id},'${t.status}')">
        <div style="font-size:15px;font-weight:900;color:#fff;">${t.name || 'T'+t.table_number}</div>
        <div style="font-size:10px;margin-top:4px;font-weight:800;color:${occ?'var(--gold)':'var(--green-light)'};">${occ?'OCCUPIED':'FREE'}</div>
        <div style="font-size:10px;color:var(--text3);margin-top:2px;">Seats: ${t.capacity||4}</div>
      </div>`;
    }).join('');
    loadReservationsAdmin();
  } catch(e) {}
}
async function toggleTable(id, status) {
  const next = status === 'occupied' ? 'free' : 'occupied';
  try {
    await api(`/tables/${id}`, 'PUT', { status: next, current_order_id: next === 'free' ? null : undefined });
    toast(`🪑 Table → ${next.toUpperCase()}`, 'ok'); loadTablesAdmin(); loadKPIs();
  } catch(e) { toast(`❌ ${e.message}`, 'er'); }
}
function renderAdminMenu(q) {
  const l = document.getElementById('admin-menu-list');
  const ql = (q||'').toLowerCase();
  const list = S.items.filter(i => !ql || i.name.toLowerCase().includes(ql)).slice(0, 60);
  l.innerHTML = list.map(i => `<div class="admin-menu-row">
    <div style="flex:1;min-width:0;">
      <div style="font-size:13px;font-weight:800;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:#fff;">${i.name}</div>
      <div style="font-size:11px;color:var(--text2);">₹${i.price} · ${i.category_name||''} · <button style="color:var(--gold);font-weight:800;" onclick="editItemPrice(${i.id},${i.price})">Edit Price</button></div>
    </div>
    <div class="switch ${i.available!==0?'on':''}" onclick="toggleMenuAvail(${i.id},${i.available!==0?0:1})"></div>
  </div>`).join('');
}
function openAddDishModal() {
  const catId = document.getElementById('nd-cat')?.value;
  if (catId) populateAddDishSubcats(catId);
  document.getElementById('add-dish-m').classList.add('open');
}
async function createNewDish() {
  const name = document.getElementById('nd-name').value.trim();
  const price = Number(document.getElementById('nd-price').value);
  const category_id = Number(document.getElementById('nd-cat').value);
  const subcategory_id = document.getElementById('nd-subcat')?.value ? Number(document.getElementById('nd-subcat').value) : null;
  if (!name || !price) return toast('⚠️ Enter name & price', 'er');
  try {
    await api('/menu', 'POST', { name, price, category_id, subcategory_id, veg: 1, available: 1, prep_time: 15 });
    document.getElementById('add-dish-m').classList.remove('open');
    document.getElementById('nd-name').value = ''; document.getElementById('nd-price').value = '';
    toast(`✅ ${name} added!`, 'ok'); await fetchMenu(); renderAdminMenu('');
  } catch(e) { toast(`❌ ${e.message}`, 'er'); }
}
async function toggleMenuAvail(id, avail) {
  try {
    await api(`/menu/${id}/quick-update`, 'PATCH', { available: avail });
    const it = S.items.find(x => x.id === id); if (it) it.available = avail;
    renderAdminMenu(document.getElementById('am-srch').value); filterMenu();
    toast(avail ? '🟢 In Stock' : '🔴 Sold Out (86)', 'ok');
  } catch(e) { toast(`❌ ${e.message}`, 'er'); }
}
async function editItemPrice(id, cur) {
  const np = prompt('Enter new price (₹):', cur);
  if (np === null || isNaN(Number(np))) return;
  try {
    await api(`/menu/${id}/quick-update`, 'PATCH', { price: Number(np) });
    const it = S.items.find(x => x.id === id); if (it) it.price = Number(np);
    renderAdminMenu(document.getElementById('am-srch').value); filterMenu();
    toast(`✅ Price → ₹${np}`, 'ok');
  } catch(e) { toast(`❌ ${e.message}`, 'er'); }
}
async function loadStockAdmin() {
  try {
    S.stock = await api('/inventory');
    document.getElementById('admin-stock-list').innerHTML = S.stock.slice(0, 40).map(s => {
      const low = Number(s.current_stock) <= Number(s.min_stock);
      return `<div class="admin-menu-row"><div><div style="font-size:13px;font-weight:800;color:#fff;">${s.name}</div><div style="font-size:11px;color:${low?'var(--red)':'var(--text2)'};">${s.current_stock} ${s.unit} (Min: ${s.min_stock})</div></div><div style="display:flex;gap:6px;"><button class="btn secondary sm" onclick="adjStock(${s.id},'out',1)">-1</button><button class="btn primary sm" onclick="adjStock(${s.id},'in',5)">+5</button></div></div>`;
    }).join('');
  } catch(e) {}
}
async function loadStaffAdmin() {
  try {
    S.staff = await api('/staff');
    const el = document.getElementById('admin-staff-list');
    if (el) el.innerHTML = S.staff.map(st => `<div class="admin-menu-row"><div><div style="font-size:13px;font-weight:800;color:#fff;">${st.name}</div><div style="font-size:11px;color:var(--text2);">${st.role||'Staff'} · ${st.phone||''}</div></div><span class="sbadge s-ready">${st.status||'active'}</span></div>`).join('');
  } catch(e) {}
}
async function adjStock(id, type, qty) {
  try { await api(`/inventory/${id}/adjust`, 'POST', { type, quantity: qty, reason: 'POS Mobile' }); toast('📦 Stock updated', 'ok'); loadStockAdmin(); loadKPIs(); }
  catch(e) { toast(`❌ ${e.message}`, 'er'); }
}

// ══════════════ CUSTOMER ACCOUNTS: LOGIN / REGISTER / ONBOARDING GATE ══════════════
const CUST_GUEST_KEY = 'ts_guest7';

function isLoggedIn() { return !!(S.cust && S.cust.token && S.cust.phone); }
function custDisplayName() { return (S.cust && S.cust.name) || 'Guest Foodie'; }

function authErr(msg) {
  const el = document.getElementById('auth-err');
  if (!el) return toast(msg, 'er');
  el.textContent = msg;
  el.classList.add('show');
}
function authClearErr() {
  const el = document.getElementById('auth-err');
  if (el) { el.textContent = ''; el.classList.remove('show'); }
}

function setAuthTab(tab) {
  S.authTab = tab === 'register' ? 'register' : 'login';
  const isReg = S.authTab === 'register';
  document.getElementById('auth-tab-login')?.classList.toggle('on', !isReg);
  document.getElementById('auth-tab-register')?.classList.toggle('on', isReg);
  document.getElementById('auth-pane-login')?.classList.toggle('on', !isReg);
  document.getElementById('auth-pane-register')?.classList.toggle('on', isReg);
  const sub = document.getElementById('auth-sub');
  if (sub) sub.textContent = isReg
    ? 'Naya account banayein — 20 seconds, phir order tracking + addresses ready.'
    : 'Login karein — orders, addresses aur offers sab sync rahenge.';
  authClearErr();
  setTimeout(() => {
    const f = document.getElementById(isReg ? 'auth-reg-name' : 'auth-login-phone');
    if (f && document.getElementById('auth-screen')?.classList.contains('show')) f.focus();
  }, 60);
}

function showAuth(tab, prefillPhone) {
  if (isLoggedIn()) return;
  setAuthTab(tab || S.authTab || 'login');
  const phone = prefillPhone || (S.cust && !S.cust.token ? S.cust.phone : '') || '';
  if (phone) {
    const a = document.getElementById('auth-login-phone'); if (a) a.value = phone;
    const b = document.getElementById('auth-reg-phone'); if (b) b.value = phone;
  }
  document.getElementById('auth-screen')?.classList.add('show');
}
function hideAuth() { document.getElementById('auth-screen')?.classList.remove('show'); }

async function authLogin() {
  if (S.authBusy) return;
  const phone = (document.getElementById('auth-login-phone')?.value || '').replace(/\D/g, '').slice(-10);
  const pin = (document.getElementById('auth-login-pin')?.value || '').trim();
  if (phone.length !== 10) return authErr('Kripya 10-digit mobile number enter karein.');
  if (!/^\d{4,6}$/.test(pin)) return authErr('PIN 4 se 6 digit ka hona chahiye.');
  const btn = document.getElementById('auth-login-btn');
  S.authBusy = true; if (btn) { btn.disabled = true; btn.textContent = 'Checking…'; }
  authClearErr();
  try {
    const r = await api('/customer/login', 'POST', { phone, pin });
    if (!r || !r.token) throw new Error(r?.error || 'Login failed');
    applyCustomerSession(r.customer, r.token, false);
    if (Array.isArray(r.orders)) mergeServerOrders(r.orders);
    finishAuthFlow(`Welcome back, ${r.customer?.name || 'Foodie'}!`);
  } catch(e) {
    const msg = e.message || 'Login nahi ho paya.';
    authErr(msg);
    if (/not registered|registered nahi|pin set nahi/i.test(msg)) {
      setAuthTab('register');
      const rp = document.getElementById('auth-reg-phone');
      if (rp && phone) rp.value = phone;
      authErr(msg);
    }
  } finally {
    S.authBusy = false;
    if (btn) { btn.disabled = false; btn.textContent = 'Login & Continue →'; }
  }
}

async function authRegister() {
  if (S.authBusy) return;
  const name = (document.getElementById('auth-reg-name')?.value || '').trim();
  const phone = (document.getElementById('auth-reg-phone')?.value || '').replace(/\D/g, '').slice(-10);
  const pin = (document.getElementById('auth-reg-pin')?.value || '').trim();
  const pin2 = (document.getElementById('auth-reg-pin2')?.value || '').trim();
  const address = (document.getElementById('auth-reg-addr')?.value || '').trim();
  if (name.length < 2) return authErr('Kripya apna naam enter karein.');
  if (phone.length !== 10) return authErr('Kripya 10-digit mobile number enter karein.');
  if (!/^\d{4,6}$/.test(pin)) return authErr('PIN 4 se 6 digit ka hona chahiye.');
  if (pin !== pin2) return authErr('Dono PIN match nahi kar rahe.');
  const btn = document.getElementById('auth-reg-btn');
  S.authBusy = true; if (btn) { btn.disabled = true; btn.textContent = 'Creating account…'; }
  authClearErr();
  try {
    const r = await api('/customer/register', 'POST', { name, phone, pin, address });
    if (!r || !r.token) throw new Error(r?.error || 'Registration failed');
    applyCustomerSession(r.customer, r.token, true);
    if (address && !S.addresses.some(a => (a.line || '').trim().toLowerCase() === address.toLowerCase())) {
      addrSave([{ id: 'a' + Date.now(), label: 'Home', line: address, name, phone, def: true }, ...S.addresses]);
      renderSavedAddrChips();
    }
    if (Array.isArray(r.orders)) mergeServerOrders(r.orders);
    finishAuthFlow(`🎉 Account ready — welcome ${name}!`);
  } catch(e) {
    const msg = e.message || 'Account create nahi ho paya.';
    authErr(msg);
    if (/already registered|pehle se registered/i.test(msg)) {
      setAuthTab('login');
      const lp = document.getElementById('auth-login-phone');
      if (lp && phone) lp.value = phone;
      authErr(msg);
    }
  } finally {
    S.authBusy = false;
    if (btn) { btn.disabled = false; btn.textContent = 'Create Account 🎉'; }
  }
}

function applyCustomerSession(customer, token, isNew) {
  const c = customer || {};
  S.cust = {
    id: c.id || null,
    name: c.name || 'Foodie',
    phone: c.phone || '',
    addr: c.address || '',
    token,
    loyalty_points: c.loyalty_points || 0,
    total_orders: c.total_orders || 0,
    isNew: !!isNew
  };
  S.guest = false;
  save('cust');
  try { localStorage.removeItem(CUST_GUEST_KEY); } catch(e) {}
  claimLocalOrders(S.cust.phone, S.cust.id);
  loadUserAddresses();
  updateProfileUI();
  updateAuthSurfaces();
  renderSavedAddrChips();
  renderOrders();
}

function finishAuthFlow(msg) {
  hideAuth();
  ['auth-login-pin', 'auth-reg-pin', 'auth-reg-pin2'].forEach(id => {
    const el = document.getElementById(id); if (el) el.value = '';
  });
  prefillCheckoutFromProfile();
  updateProfileUI();
  updateAuthSurfaces();
  renderOrders();
  if (msg) toast(msg, 'ok');
  syncCustomerOrders();
}

function prefillCheckoutFromProfile() {
  if (!isLoggedIn()) return;
  const n = document.getElementById('co-name');
  const p = document.getElementById('co-phone');
  const a = document.getElementById('co-addr');
  if (n && !n.value.trim()) n.value = S.cust.name || '';
  if (p) { p.value = S.cust.phone || ''; p.readOnly = true; }
  if (a && !a.value.trim() && S.cust.addr) a.value = S.cust.addr;
  renderSavedAddrChips();
}

function continueAsGuest() {
  try { localStorage.setItem(CUST_GUEST_KEY, '1'); } catch(e) {}
  S.guest = true;
  hideAuth();
  updateProfileUI();
  updateAuthSurfaces();
  toast('👋 Guest mode — login kabhi bhi profile se kar sakte hain', 'info');
}

async function logoutCustomer() {
  if (!isLoggedIn()) { showAuth('login'); return; }
  if (typeof confirm === 'function' && !confirm('Logout karna hai? Aapke saved orders device par rahenge.')) return;
  try { await api('/customer/logout', 'POST', {}); } catch(e) {}
  S.cust = null;
  S.guest = false;
  del('cust');
  try { localStorage.removeItem(CUST_GUEST_KEY); } catch(e) {}
  // Drop order notifications from the account we are leaving behind.
  try {
    S.notifs = (S.notifs || []).filter(n => n.type !== 'order');
    notifSave(); updateNotifBadge(); renderNotifs();
  } catch(e) {}
  const coPhone = document.getElementById('co-phone');
  if (coPhone) coPhone.readOnly = false;
  loadUserAddresses();
  updateProfileUI();
  updateAuthSurfaces();
  renderOrders();
  renderSavedAddrChips();
  toast('👋 Logged out', 'info');
  showAuth('login');
}

function updateAuthSurfaces() {
  const chip = document.getElementById('co-auth-chip');
  if (chip) {
    if (isLoggedIn()) {
      chip.style.display = 'block';
      chip.innerHTML = `<div style="display:flex;align-items:center;gap:8px;padding:9px 11px;border-radius:12px;background:rgba(74,222,128,.08);border:1px solid rgba(74,222,128,.3);font-size:11px;font-weight:700;color:#a7f3c9;">
        <span>✅</span><span style="flex:1;min-width:0;">Ordering as <b>${escHtml(S.cust.name)}</b> · +91 ${escHtml(S.cust.phone)}</span>
        <span style="color:var(--gold);font-weight:800;cursor:pointer;flex-shrink:0;" onclick="openCustLogin()">Edit</span>
      </div>`;
    } else {
      chip.style.display = 'block';
      chip.innerHTML = `<button onclick="showAuth('login')" style="width:100%;text-align:left;display:flex;align-items:center;gap:8px;padding:9px 11px;border-radius:12px;background:rgba(245,200,66,.08);border:1px solid var(--border);font-size:11px;font-weight:700;color:var(--gold-light);">
        <span>🔐</span><span style="flex:1;">Login for faster checkout &amp; order history</span><span style="color:var(--gold);">›</span>
      </button>`;
    }
  }
  const lo = document.getElementById('profile-logout');
  if (lo) lo.style.display = isLoggedIn() ? 'flex' : 'none';
  const accIcon = document.getElementById('profile-account-icon');
  const accLabel = document.getElementById('profile-account-label');
  if (accIcon) accIcon.textContent = isLoggedIn() ? '👤' : '🔐';
  if (accLabel) accLabel.textContent = isLoggedIn() ? 'Customer Profile & Saved Info' : 'Login / Register Account';
  const coPhone = document.getElementById('co-phone');
  if (coPhone) coPhone.readOnly = isLoggedIn();
}

function openCustLogin() {
  if (!isLoggedIn()) return showAuth('login', S.cust?.phone);
  document.getElementById('cl-name').value = S.cust.name || '';
  document.getElementById('cl-ph').value = S.cust.phone || '';
  document.getElementById('cl-ph').disabled = true;
  document.getElementById('cl-addr').value = S.cust.addr || '';
  document.getElementById('clm').classList.add('open');
}
async function saveCustSimple() {
  if (!isLoggedIn()) {
    document.getElementById('clm')?.classList.remove('open');
    return showAuth('login');
  }
  const n = document.getElementById('cl-name').value.trim();
  const a = document.getElementById('cl-addr').value.trim();
  if (n.length < 2) return toast('⚠️ Enter your name', 'er');
  S.cust.name = n; S.cust.addr = a;
  save('cust'); updateProfileUI(); updateAuthSurfaces();
  document.getElementById('clm').classList.remove('open');
  toast('✅ Profile updated', 'ok');
  try { await api('/customer/profile', 'PUT', { name: n, address: a }); }
  catch(e) { toast('⚠️ Saved locally — ' + e.message, 'er'); }
}
function updateProfileUI() {
  const av = document.getElementById('pav'), nm = document.getElementById('pname'), ph = document.getElementById('pphone');
  if (!av || !nm || !ph) return;
  if (isLoggedIn()) {
    av.textContent = (S.cust.name || 'F').charAt(0).toUpperCase();
    nm.textContent = S.cust.name || 'Foodie';
    ph.innerHTML = `+91 ${escHtml(S.cust.phone)} <span class="auth-badge">✓ VERIFIED</span>`;
  } else if (S.cust && S.cust.phone) {
    av.textContent = (S.cust.name || 'G').charAt(0).toUpperCase();
    nm.textContent = S.cust.name || 'Guest Foodie';
    ph.textContent = `+91 ${S.cust.phone} · Login to sync`;
  } else {
    av.textContent = '👤';
    nm.textContent = 'Guest Foodie';
    ph.textContent = 'Tap below to login / register';
  }
  updateAuthSurfaces();
}

function claimLocalOrders(phone, id) {
  if (!phone) return;
  let changed = false;
  (S.history || []).forEach(o => {
    if (!o.custPhone) {
      o.custPhone = phone; o.custId = id || null; changed = true;
    } else if (o.custPhone === phone && !o.custId) {
      o.custId = id || null; changed = true;
    }
  });
  if (changed) save('orders');
}
function visibleOrders() {
  const list = S.history || [];
  if (isLoggedIn()) return list.filter(o => !o.custPhone || o.custPhone === S.cust.phone);
  // Guests only see device orders that were never attached to an account.
  return list.filter(o => !o.custId);
}
function mergeServerOrders(list) {
  if (!Array.isArray(list)) return;
  list.forEach(o => {
    const mapped = {
      dbId: o.id, id: o.order_number || o.id, cafeId: o.cafe_id,
      cafeName: o.cafe_name || S.activeCafe?.name || 'Cafe',
      date: o.created_at, total: o.total, mode: o.type,
      status: o.status, kitchen_status: o.kitchen_status,
      payment_status: o.payment_status, notes: o.notes,
      estimated_prep_time: o.estimated_prep_time,
      custPhone: o.customer_phone,
      custId: o.customer_id || (isLoggedIn() && o.customer_phone === S.cust.phone ? S.cust.id : null),
      items: (o.items || []).map(it => ({
        id: it.menu_item_id, name: it.name, qty: it.qty,
        price: it.unit_price, notes: it.notes
      }))
    };
    const idx = (S.history || []).findIndex(h =>
      (h.dbId && mapped.dbId && String(h.dbId) === String(mapped.dbId)) ||
      String(h.id) === String(mapped.id));
    if (idx >= 0) {
      const old = S.history[idx];
      S.history[idx] = Object.assign({}, old, mapped, { custPhone: mapped.custPhone || old.custPhone });
    } else {
      S.history.push(mapped);
    }
  });
  S.history.sort((a, b) => new Date(b.date || 0) - new Date(a.date || 0));
  save('orders');
  renderOrders();
}
async function syncCustomerOrders() {
  if (!isLoggedIn()) return;
  try {
    const r = await api('/customer/orders');
    if (r && Array.isArray(r.orders)) mergeServerOrders(r.orders);
  } catch(e) {}
}
async function initCustomerAuth(deferPrompt) {
  if (isLoggedIn()) {
    updateProfileUI(); updateAuthSurfaces();
    syncCustomerOrders();
    try {
      const r = await api('/customer/me');
      if (r && r.customer) {
        S.cust = Object.assign({}, S.cust, {
          id: r.customer.id, name: r.customer.name || S.cust.name,
          phone: r.customer.phone || S.cust.phone, addr: r.customer.address || S.cust.addr,
          loyalty_points: r.customer.loyalty_points || 0, total_orders: r.customer.total_orders || 0
        });
        save('cust'); loadUserAddresses(); renderSavedAddrChips();
        updateProfileUI(); updateAuthSurfaces();
      }
      if (r && Array.isArray(r.orders)) mergeServerOrders(r.orders);
    } catch(e) {
      if (/session|login|401|expire/i.test(e.message || '')) {
        S.cust = null; del('cust');
        updateProfileUI(); updateAuthSurfaces(); renderOrders();
        if (!deferPrompt) showAuth('login');
      }
    }
    return;
  }
  let guest = false;
  try { guest = localStorage.getItem(CUST_GUEST_KEY) === '1'; } catch(e) {}
  S.guest = guest;
  updateProfileUI(); updateAuthSurfaces();
  // QR menu: let people see the dishes first; sign-in is asked for only when they need it
  if (!guest && !deferPrompt && isFullAppPage()) showAuth('login');
}
function isFullAppPage() { return /^\/app(\/|$)/i.test(location.pathname); }
// ══════════════ CUSTOMER ENHANCEMENTS: NOTIFICATIONS / ADDRESSES / OFFERS / ONBOARDING ══════════════
const NOTIF_KEY = 'ts_n7', ADDR_KEY = 'ts_addr7', ONB_KEY = 'ts_onb7';
const TOWNSIDE_OFFER_CARDS = [
  { code:'WELCOME15', icon:'🎁', eyebrow:'First order', title:'15% OFF', sub:'Up to ₹100 off on your first order', tone:'gold', best:'BEST' },
  { code:'TEGA10', icon:'🏷️', eyebrow:'Every order', title:'10% OFF', sub:'No minimum order value — applies to all dishes', tone:'green' },
  { code:'FREEDEL', icon:'🛵', eyebrow:'Delivery', title:'FREE DELIVERY', sub:'Delivery fee ₹0 on any order, any distance', tone:'amber' }
];

function activeOfferCards() { return isTownsideCafe() ? TOWNSIDE_OFFER_CARDS : []; }
function notifLoad() { try { return JSON.parse(localStorage.getItem(NOTIF_KEY) || '[]'); } catch(e) { return []; } }
function notifSave() { try { localStorage.setItem(NOTIF_KEY, JSON.stringify(S.notifs.slice(0, 40))); } catch(e) {} }
function notifAdd(type, title, body, key) {
  if (!S.notifs) S.notifs = [];
  if (key && S.notifs.some(n => n.key === key)) return;
  S.notifs.unshift({ id: 'n' + Date.now() + Math.random().toString(36).slice(2, 6), type, title, body, key: key || null, ts: Date.now(), read: false });
  S.notifs = S.notifs.slice(0, 40);
  notifSave(); updateNotifBadge();
}
function updateNotifBadge() {
  const dot = document.getElementById('notif-dot');
  if (!dot) return;
  const n = (S.notifs || []).filter(x => !x.read).length;
  dot.textContent = n > 9 ? '9+' : String(n);
  dot.classList.toggle('on', n > 0);
  dot.classList.toggle('pulse', n > 0);
}
function notifMarkAllRead() {
  S.notifs.forEach(n => n.read = true);
  notifSave(); updateNotifBadge(); renderNotifs();
}
function notifClear() {
  S.notifs = []; notifSave(); updateNotifBadge(); renderNotifs();
}
function notifIcon(type) { return type === 'order' ? '🛵' : type === 'offer' ? '🏷️' : type === 'reservation' ? '📅' : '🔔'; }
function notifTime(ts) {
  const m = Math.max(0, Math.floor((Date.now() - ts) / 60000));
  return m < 1 ? 'Just now' : m < 60 ? `${m}m ago` : `${Math.floor(m/60)}h ago`;
}
function renderNotifs() {
  const el = document.getElementById('notif-list');
  if (!el) return;
  if (!S.notifs.length) {
    el.innerHTML = `<div class="empty" style="padding:30px 10px;"><div style="font-size:38px;">🔔</div><div>No notifications yet</div></div>`;
    return;
  }
  el.innerHTML = S.notifs.map(n => `<div class="notif-item ${n.read?'':'unread'}">
    <div class="notif-ico">${notifIcon(n.type)}</div>
    <div style="flex:1;min-width:0;">
      <div class="notif-t">${escHtml(n.title)}</div>
      <div class="notif-b">${escHtml(n.body)}</div>
      <div class="notif-time">${notifTime(n.ts)}</div>
    </div>
    ${n.read?'':'<span class="notif-new"></span>'}
  </div>`).join('');
}
function openNotifSheet() {
  renderNotifs();
  document.getElementById('notif-m').classList.add('open');
  setTimeout(() => { notifMarkAllRead(); }, 500);
}
function orderStatusKey(h) {
  const m = parseOrderMeta(h.notes);
  return `${(h.kitchen_status||'pending')}|${(h.status||'active')}|${m.dstage||''}`;
}
function notifOrderStatus(h, key) {
  const st = String(h.status||'active').toLowerCase();
  const ks = String(h.kitchen_status||'pending').toLowerCase();
  const ds = parseOrderMeta(h.notes).dstage;
  let title = '', body = '';
  if (st === 'cancelled' || st === 'voided') { title = '❌ Order Cancelled'; body = `Order #${h.id} cancel ho gaya hai.`; }
  else if (st === 'completed' || ds === 'delivered') { title = '🎉 Order Delivered'; body = `Order #${h.id} delivered — enjoy your meal!`; }
  else if (ds === 'arrived') { title = '🚪 Rider at Doorstep'; body = `Order #${h.id} — rider aapke door pahunch gaya hai.`; }
  else if (ds === 'picked_up') { title = '🛵 Out for Delivery'; body = `Order #${h.id} rider ke saath nikal chuka hai.`; }
  else if (ks === 'ready' || ks === 'served') { title = '✅ Food Ready'; body = `Order #${h.id} ready hai — jaldi pick karein!`; }
  else if (ks === 'preparing') { title = '👨‍🍳 Kitchen Cooking'; body = `Order #${h.id} abhi ban raha hai.`; }
  else { title = '📝 Order Confirmed'; body = `Order #${h.id} confirm ho gaya hai.`; }
  notifAdd('order', title, body, `ord-${h.dbId || h.id}-${key}`);
}
function syncActiveOrders() {
  if (!S.history) return;
  if (!visibleOrders().some(o => o.dbId && !['completed','voided','cancelled'].includes(String(o.status||'').toLowerCase()))) return;
  if (syncActiveOrders._t) return;
  syncActiveOrders._t = setTimeout(() => {
    syncActiveOrders._t = null;
    syncLiveOrders();
  }, 1200);
}

/* ── Saved addresses (per account) ── */
function addrStoreKey() { return isLoggedIn() ? `${ADDR_KEY}_${S.cust.phone}` : ADDR_KEY; }
function addrLoad() { try { return JSON.parse(localStorage.getItem(addrStoreKey()) || '[]'); } catch(e) { return []; } }
function addrSave(list) { S.addresses = list; try { localStorage.setItem(addrStoreKey(), JSON.stringify(list)); } catch(e) {} }
function loadUserAddresses() {
  if (!isLoggedIn()) { S.addresses = addrLoad(); return; }
  const key = `${ADDR_KEY}_${S.cust.phone}`;
  let mine = [];
  try { mine = JSON.parse(localStorage.getItem(key) || '[]'); } catch(e) {}
  if (!mine.length) {
    let base = [];
    try { base = JSON.parse(localStorage.getItem(ADDR_KEY) || '[]'); } catch(e) {}
    if (base.length) {
      mine = base;
      try { localStorage.setItem(key, JSON.stringify(mine)); } catch(e) {}
    }
  }
  S.addresses = mine;
}
function addrIcon(label) { return label === 'Work' ? '💼' : label === 'Other' ? '📍' : '🏠'; }
function renderAddrList() {
  const el = document.getElementById('addr-list');
  if (!el) return;
  if (!S.addresses.length) {
    el.innerHTML = `<div style="font-size:11px;color:var(--text2);padding:6px 0 10px;">Abhi koi saved address nahi hai — neeche add karein.</div>`;
    return;
  }
  el.innerHTML = S.addresses.map(a => `<div class="addr-card ${a.def?'def':''}">
    <div class="addr-badge">${addrIcon(a.label)}</div>
    <div style="flex:1;min-width:0;">
      <div class="addr-title">${escHtml(a.label)} ${a.def?'<span class="addr-def">DEFAULT</span>':''}</div>
      <div class="addr-line">${escHtml(a.line)}</div>
      <div class="addr-meta">${escHtml(a.name||'')}${a.phone?' · '+escHtml(a.phone):''}</div>
    </div>
    <div class="addr-acts">
      <button onclick="pickAddr('${a.id}')" title="Use">✓</button>
      <button onclick="editAddr('${a.id}')" title="Edit">✏️</button>
      <button onclick="setDefaultAddr('${a.id}')" title="Default">⭐</button>
      <button onclick="delAddr('${a.id}')" title="Delete">🗑️</button>
    </div>
  </div>`).join('');
}
function openAddrSheet(prefill) {
  renderAddrList();
  if (prefill) {
    const setv = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };
    setv('ad-name', (document.getElementById('co-name')?.value || S.cust?.name || '').trim());
    setv('ad-phone', (document.getElementById('co-phone')?.value || S.cust?.phone || '').trim());
    setv('ad-line', (document.getElementById('co-addr')?.value || '').trim());
  }
  if (!prefill) S._editingAddrId = null;
  const btn = document.getElementById('ad-save-btn'); if (btn) btn.textContent = 'Save Address';
  const sel = document.getElementById('ad-label-sel'); if (sel) sel.value = S._addrLabel || 'Home';
  document.getElementById('addr-m').classList.add('open');
}
function saveAddrFromForm() {
  const name = document.getElementById('ad-name').value.trim();
  const phone = document.getElementById('ad-phone').value.trim();
  const line = document.getElementById('ad-line').value.trim();
  const label = document.getElementById('ad-label-sel').value;
  if (!line) return toast('⚠️ Address likhein', 'er');
  const list = [...S.addresses];
  if (S._editingAddrId) {
    const idx = list.findIndex(a => a.id === S._editingAddrId);
    if (idx >= 0) {
      list[idx] = { ...list[idx], label, name, phone, line };
      addrSave(list); renderAddrList();
      S._editingAddrId = null;
      const btn = document.getElementById('ad-save-btn'); if (btn) btn.textContent = 'Save Address';
      document.getElementById('ad-line').value = '';
      toast(`✏️ ${label} address updated!`, 'ok');
      return;
    }
  }
  list.push({ id: 'a' + Date.now(), label, name, phone, line, def: list.length === 0 });
  addrSave(list); renderAddrList();
  document.getElementById('ad-line').value = '';
  toast(`📍 ${label} address saved!`, 'ok');
}
function editAddr(id) {
  const a = (S.addresses || []).find(x => x.id === id);
  if (!a) return;
  S._editingAddrId = id;
  const setv = (elId, v) => { const el = document.getElementById(elId); if (el) el.value = v || ''; };
  setv('ad-name', a.name);
  setv('ad-phone', a.phone);
  setv('ad-line', a.line);
  const sel = document.getElementById('ad-label-sel'); if (sel) sel.value = a.label || 'Home';
  const btn = document.getElementById('ad-save-btn'); if (btn) btn.textContent = 'Update Address';
  toast('✏️ Editing address — save to update', 'info');
}

function pickAddr(id) {
  const a = S.addresses.find(x => x.id === id); if (!a) return;
  const ta = document.getElementById('co-addr');
  if (ta) ta.value = a.line;
  const nm = document.getElementById('co-name');
  if (nm && !nm.value && a.name) nm.value = a.name;
  const ph = document.getElementById('co-phone');
  if (ph && !ph.value && a.phone) ph.value = a.phone;
  document.getElementById('addr-m').classList.remove('open');
  renderSavedAddrChips();
  toast('📍 Address selected', 'ok');
}
function setDefaultAddr(id) {
  S.addresses.forEach(a => a.def = a.id === id);
  addrSave(S.addresses); renderAddrList(); toast('⭐ Default address set', 'ok');
}
function delAddr(id) {
  if (!confirm('Delete this saved address?')) return;
  addrSave(S.addresses.filter(a => a.id !== id)); renderAddrList(); toast('🗑️ Address removed', 'info');
}
function renderSavedAddrChips() {
  const el = document.getElementById('co-saved-addrs'); if (!el) return;
  el.innerHTML = S.addresses.length
    ? S.addresses.map(a => `<button class="fchip ${a.def?'on':''}" onclick="pickAddr('${a.id}')">${addrIcon(a.label)} ${escHtml(a.label)}</button>`).join('')
    : `<span style="font-size:11px;color:var(--text2);">No saved address</span>`;
}

/* ── Offers ── */
function offerTone(tone) { return tone === 'green' ? 'green' : tone === 'amber' ? 'amber' : 'gold'; }
function offerCardHtml(o) {
  return `<button type="button" class="offer-card ${offerTone(o.tone)}" onclick="applyOffer('${o.code}')" aria-label="${escHtml(o.title)} — code ${o.code}">
    <span class="offer-top">
      <span class="offer-ico">${o.icon}</span>
      <span class="offer-eyebrow">${escHtml(o.eyebrow || 'Limited time')}</span>
      ${o.best ? `<span class="offer-best">${escHtml(o.best)}</span>` : ''}
    </span>
    <span class="offer-title">${escHtml(o.title)}</span>
    <span class="offer-sub">${escHtml(o.sub)}</span>
    <span class="offer-foot">
      <span class="offer-code">${o.code}</span>
      <span class="offer-apply">Apply <b>→</b></span>
    </span>
  </button>`;
}
function updateOfferCount(extra) {
  const el = document.getElementById('offer-cnt');
  if (el) el.textContent = String(activeOfferCards().length + (extra ? 1 : 0));
}
function renderOffers() {
  const strip = document.getElementById('offer-strip');
  const sheet = document.getElementById('offers-sheet-list');
  if (!strip && !sheet) return;
  const html = activeOfferCards().map(offerCardHtml).join('');
  if (strip) strip.innerHTML = html;
  if (sheet) sheet.innerHTML = html;
  updateOfferCount();
  loadFestivalOffer();
}
async function loadFestivalOffer() {
  try {
    const f = await api('/festival/ribbon-control');
    if (!f || !f.banner_active || !f.text) return;
    const card = `<button type="button" class="offer-card festival" onclick="closeOffersSheet();goto('home')">
      <span class="offer-top">
        <span class="offer-ico">🎊</span>
        <span class="offer-eyebrow">${escHtml(f.badge || 'Special offer')}</span>
        <span class="offer-best live">LIVE</span>
      </span>
      <span class="offer-title">Festive Special</span>
      <span class="offer-sub">${escHtml(f.text)}</span>
      <span class="offer-foot">
        <span class="offer-code">TODAY</span>
        <span class="offer-apply">${escHtml(f.cta_text || 'Explore')} <b>→</b></span>
      </span>
    </button>`;
    ['offer-strip','offers-sheet-list'].forEach(id => {
      const el = document.getElementById(id);
      if (el && !el.querySelector('.festival')) el.insertAdjacentHTML('afterbegin', card);
    });
    updateOfferCount(1);
  } catch(e) {}
}
function applyOffer(code) {
  if (!(code in activePromos())) return;
  if (!S.cart.length) {
    S.pendingOffer = code;
    closeOffersSheet();
    toast(`🏷️ ${code} saved — cart me item add karte hi auto apply hoga`, 'ok');
    goto('home');
    return;
  }
  S.promo = code;
  S.pdisc = activePromos()[code] || 0;
  const pi = document.getElementById('pi');
  if (pi) pi.value = code;
  closeOffersSheet();
  gotoCart();
  toast(code === 'FREEDEL' ? '🛵 Free delivery applied!' : `🏷️ ${code} applied — ${S.pdisc}% off`, 'ok');
}
function openOffersSheet() { renderOffers(); document.getElementById('offers-m').classList.add('open'); }
function closeOffersSheet() { document.getElementById('offers-m').classList.remove('open'); }

/* ── Live order map: Leaflet + OpenStreetMap + OSRM (all open source) ── */
let _leafletPromise = null;
function ensureLeaflet() {
  if (window.L) return Promise.resolve(window.L);
  if (_leafletPromise) return _leafletPromise;
  _leafletPromise = new Promise((resolve, reject) => {
    if (!document.getElementById('leaflet-css')) {
      const link = document.createElement('link');
      link.id = 'leaflet-css'; link.rel = 'stylesheet';
      link.href = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css';
      document.head.appendChild(link);
    }
    const s = document.createElement('script');
    s.src = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js';
    s.async = true;
    let done = false;
    const timer = setTimeout(() => { if (!done) { done = true; reject(new Error('Leaflet timeout')); } }, 14000);
    const ok = () => { if (done) return; done = true; clearTimeout(timer); window.L ? resolve(window.L) : reject(new Error('Leaflet missing')); };
    const fail = () => { if (done) return; done = true; clearTimeout(timer); reject(new Error('Leaflet load failed')); };
    s.onload = ok;
    s.onerror = () => { s.onerror = null; s.src = 'https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.js'; s.onload = ok; s.onerror = fail; };
    document.body.appendChild(s);
  });
  return _leafletPromise;
}
function orderMapData(id) {
  const o = S.history.find(x => String(x.id) === String(id));
  if (!o) return null;
  const meta = parseOrderMeta(o.notes);
  const cafeRaw = S.activeCafe || {};
  const cafe = { lat: Number(cafeRaw.lat || 32.2733), lng: Number(cafeRaw.lng || 75.6522), name: cafeRaw.name || o.cafeName || 'Cafe' };
  const custRaw = meta.custGps || o.gps || S.userGps || null;
  const cust = custRaw && isFinite(custRaw.lat) && isFinite(custRaw.lng) ? { lat: Number(custRaw.lat), lng: Number(custRaw.lng), name: 'Delivery address' } : null;
  const riderRaw = meta.riderGps;
  const rider = riderRaw && isFinite(riderRaw.lat) && isFinite(riderRaw.lng) ? {
    lat: Number(riderRaw.lat), lng: Number(riderRaw.lng),
    name: meta.rider?.name || 'Delivery partner',
    phone: meta.rider?.phone || '', vehicle: meta.rider?.vehicle || 'Bike'
  } : null;
  const st = String(o.status || 'active').toLowerCase();
  const stage = st === 'completed' || meta.dstage === 'delivered' ? 'delivered' : (meta.dstage || 'assigned');
  return { o, meta, cafe, cust, rider, stage };
}
function orderMapStageLabel(stage) {
  return stage === 'delivered' ? 'Delivered' : stage === 'arrived' ? 'At Doorstep' : stage === 'picked_up' ? 'On the Way' : 'Assigned';
}
function orderMapDist(d) {
  const from = d.rider || d.cafe;
  if (!d.cust) return null;
  return haversineKm(from.lat, from.lng, d.cust.lat, d.cust.lng);
}
function orderMapInfoHtml(d) {
  const km = orderMapDist(d);
  const eta = km !== null ? Math.max(3, Math.round(km * 3.5)) : null;
  return `<div class="omap-stats">
      <div><b>${km !== null ? `${km.toFixed(1)} km` : '—'}</b><span>Distance</span></div>
      <div><b>${eta !== null ? `~${eta} min` : '—'}</b><span>ETA</span></div>
      <div><b>${orderMapStageLabel(d.stage)}</b><span>Status</span></div>
    </div>
    <div class="omap-rider"><span class="dot ${d.rider ? '' : 'off'}"></span><span>${d.rider ? `${escHtml(d.rider.name)} · ${escHtml(d.rider.vehicle)}` : 'Rider pickup ke baad live GPS yahan dikhega'}</span></div>`;
}
function setMapLoading(show) {
  const el = document.getElementById('omap-loading'); if (el) el.style.display = show ? 'flex' : 'none';
}
function openOrderMap(id) {
  const d = orderMapData(id);
  if (!d) return toast('❌ Order not found', 'er');
  S.mapOrderId = String(id);
  const sub = document.getElementById('omap-sub');
  if (sub) sub.textContent = `#${d.o.id} · ${d.o.cafeName || 'Cafe'} · ${d.o.mode === 'delivery' ? 'Delivery' : d.o.mode}`;
  document.getElementById('ordmap-m').classList.add('open');
  renderOrderMap(d, true);
  setTimeout(() => { if (S.mapState?.map) S.mapState.map.invalidateSize(); }, 380);
}
function closeOrderMap() {
  const el = document.getElementById('ordmap-m'); if (el) el.classList.remove('open');
  S.mapOrderId = null;
  destroyOrderMap();
}
function destroyOrderMap() {
  if (S.mapState?.map) { try { S.mapState.map.remove(); } catch(e) {} }
  S.mapState = null;
  const fb = document.getElementById('omap-fallback');
  if (fb) { fb.style.display = 'none'; fb.innerHTML = ''; }
}
function refreshOrderMap(manual) {
  if (!S.mapOrderId) return;
  const d = orderMapData(S.mapOrderId);
  if (!d) { closeOrderMap(); return; }
  renderOrderMap(d, false);
  if (manual) toast('🗺️ Map refreshed', 'info');
}
function renderOrderMap(d, first) {
  const info = document.getElementById('omap-info');
  if (info) info.innerHTML = orderMapInfoHtml(d);
  const eta = document.getElementById('omap-eta');
  const km = orderMapDist(d);
  if (eta) eta.textContent = d.stage === 'delivered' ? '✅ Delivered' : km !== null ? `${km.toFixed(1)} km · ~${Math.max(3, Math.round(km * 3.5))} min` : (d.cust ? 'Pickup pending' : 'Waiting for GPS');
  const call = document.getElementById('omap-call');
  if (call) call.style.display = d.rider?.phone ? 'flex' : 'none';

  if (!S.mapState) {
    setMapLoading(true);
    ensureLeaflet().then(() => {
      if (S.mapOrderId !== String(d.o.id)) return;
      initOrderMap(d);
      setMapLoading(false);
    }).catch(() => {
      _leafletPromise = null;
      renderMapFallback(d);
    });
    return;
  }
  setMapLoading(false);
  const st = S.mapState;
  if (st.markers.cust && d.cust) st.markers.cust.setLatLng([d.cust.lat, d.cust.lng]);
  if (d.cust && !st.markers.cust) st.markers.cust = L.marker([d.cust.lat, d.cust.lng], { icon: mapPinIcon('home', '🏠') }).addTo(st.map);
  if (d.rider) {
    if (!st.markers.rider) {
      st.markers.rider = L.marker([d.rider.lat, d.rider.lng], { icon: mapPinIcon('rider', '🛵'), title: d.rider.name }).addTo(st.map);
    } else st.markers.rider.setLatLng([d.rider.lat, d.rider.lng]);
  }
  drawOrderRoute(d);
  if (first) fitOrderMap(d);
}
function mapPinIcon(cls, emoji) {
  return L.divIcon({ className: '', html: `<div class="omap-pin ${cls}">${emoji}</div>`, iconSize: [38, 38], iconAnchor: [19, 19] });
}
function fitOrderMap(d) {
  if (!S.mapState?.map) return;
  const pts = [];
  if (d.cafe) pts.push([d.cafe.lat, d.cafe.lng]);
  if (d.cust) pts.push([d.cust.lat, d.cust.lng]);
  if (d.rider) pts.push([d.rider.lat, d.rider.lng]);
  if (!pts.length) return;
  if (pts.length === 1) S.mapState.map.setView(pts[0], 15);
  else S.mapState.map.fitBounds(pts, { padding: [34, 34], maxZoom: 16 });
}
function initOrderMap(d) {
  const map = L.map('omap', { zoomControl: true, attributionControl: true, preferCanvas: true }).setView([d.cafe.lat, d.cafe.lng], 14);
  L.tileLayer('https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png', {
    subdomains: 'abcd', maxZoom: 20, attribution: '&copy; OpenStreetMap &copy; CARTO'
  }).addTo(map);
  const st = { map, markers: {}, routeLayers: [] };
  S.mapState = st;
  st.markers.cafe = L.marker([d.cafe.lat, d.cafe.lng], { icon: mapPinIcon('cafe', '🏪'), title: d.cafe.name }).addTo(map);
  if (d.cust) st.markers.cust = L.marker([d.cust.lat, d.cust.lng], { icon: mapPinIcon('home', '🏠'), title: 'Delivery address' }).addTo(map);
  if (d.rider) st.markers.rider = L.marker([d.rider.lat, d.rider.lng], { icon: mapPinIcon('rider', '🛵'), title: d.rider.name }).addTo(map);
  fitOrderMap(d);
  drawOrderRoute(d);
}
async function drawOrderRoute(d) {
  const st = S.mapState;
  if (!st || !st.map) return;
  const add = (pts, color, weight, opacity, dash) => {
    if (!st.map) return null;
    const line = L.polyline(pts, { color, weight, opacity, dashArray: dash || null, interactive: false }).addTo(st.map);
    st.routeLayers.push(line); return line;
  };
  const A = d.rider ? [d.rider.lat, d.rider.lng] : [d.cafe.lat, d.cafe.lng];
  if (!d.cust) return;
  const B = [d.cust.lat, d.cust.lng];
  const routeKey = `${A[0].toFixed(4)},${A[1].toFixed(4)}|${B[0].toFixed(4)},${B[1].toFixed(4)}`;
  if (st.routeKey === routeKey && st.routeLayers.length) return;
  st.routeKey = routeKey;
  st.routeLayers.forEach(l => { try { l.remove(); } catch(e) {} });
  st.routeLayers = [];
  if (d.rider) add([[d.cafe.lat, d.cafe.lng], [d.rider.lat, d.rider.lng]], '#4fae7a', 3, .55, '6 8');
  add([A, B], '#f5c842', 7, .16);
  add([A, B], '#f5c842', 3.5, .95);
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 6500);
    const url = `https://router.project-osrm.org/route/v1/driving/${A[1]},${A[0]};${B[1]},${B[0]}?overview=full&geometries=geojson`;
    const res = await fetch(url, { signal: ctrl.signal });
    clearTimeout(timer);
    const j = await res.json();
    const route = j?.routes?.[0];
    if (!route?.geometry?.coordinates?.length || S.mapState !== st) return;
    st.routeLayers.forEach(l => { try { l.remove(); } catch(e) {} });
    st.routeLayers = [];
    if (d.rider) add([[d.cafe.lat, d.cafe.lng], [d.rider.lat, d.rider.lng]], '#4fae7a', 3, .55, '6 8');
    const pts = route.geometry.coordinates.map(c => [c[1], c[0]]);
    add(pts, '#f5c842', 7, .16);
    add(pts, '#f5c842', 3.5, .95);
    const etaEl = document.getElementById('omap-eta');
    if (etaEl && d.stage !== 'delivered') {
      etaEl.textContent = `${(route.distance / 1000).toFixed(1)} km · ~${Math.max(2, Math.round(route.duration / 60))} min`;
    }
  } catch(e) {}
}
function renderMapFallback(d) {
  setMapLoading(false);
  const fb = document.getElementById('omap-fallback');
  if (!fb) return;
  const pts = [{ lat: d.cafe.lat, lng: d.cafe.lng, e: '🏪' }];
  if (d.cust) pts.push({ lat: d.cust.lat, lng: d.cust.lng, e: '🏠' });
  if (d.rider) pts.push({ lat: d.rider.lat, lng: d.rider.lng, e: '🛵' });
  const lats = pts.map(p => p.lat), lngs = pts.map(p => p.lng);
  const minLat = Math.min(...lats), maxLat = Math.max(...lats), minLng = Math.min(...lngs), maxLng = Math.max(...lngs);
  const spanLat = maxLat - minLat || 0.01, spanLng = maxLng - minLng || 0.01;
  const xy = p => [30 + ((p.lng - minLng) / spanLng) * 240, 240 - ((p.lat - minLat) / spanLat) * 190];
  const cafe = xy(pts[0]);
  const cust = d.cust ? xy(pts[1]) : null;
  const rider = d.rider ? xy(pts[pts.length - 1]) : null;
  const route = rider
    ? `M${cafe[0]},${cafe[1]} L${rider[0]},${rider[1]}${cust ? ` L${cust[0]},${cust[1]}` : ''}`
    : (cust ? `M${cafe[0]},${cafe[1]} L${cust[0]},${cust[1]}` : '');
  fb.style.display = 'block';
  fb.innerHTML = `<svg viewBox="0 0 300 300" preserveAspectRatio="xMidYMid meet">
    <defs><pattern id="omapGrid" width="30" height="30" patternUnits="userSpaceOnUse"><path d="M30 0H0V30" fill="none" stroke="rgba(245,200,66,.08)" stroke-width="1"/></pattern></defs>
    <rect width="300" height="300" fill="#071a10"/><rect width="300" height="300" fill="url(#omapGrid)"/>
    <path d="${route}" fill="none" stroke="rgba(245,200,66,.18)" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"/>
    <path d="${route}" fill="none" stroke="#f5c842" stroke-width="3" stroke-dasharray="7 7" stroke-linecap="round" stroke-linejoin="round"/>
    ${[{ p: cafe, e: '🏪' }, ...(cust ? [{ p: cust, e: '🏠' }] : []), ...(rider ? [{ p: rider, e: '🛵' }] : [])].map(m => `<circle cx="${m.p[0]}" cy="${m.p[1]}" r="15" fill="#0a2314" stroke="#f5c842" stroke-width="2"/><text x="${m.p[0]}" y="${m.p[1] + 5}" text-anchor="middle" font-size="14">${m.e}</text>`).join('')}
  </svg><div class="fb-note">Offline preview · OpenStreetMap tiles unavailable</div>`;
}
function mapCallRider() {
  const p = orderMapData(S.mapOrderId)?.rider?.phone;
  if (p) openExternal('tel:' + p);
  else toast('📞 Rider number abhi available nahi hai', 'info');
}
function mapOpenExternal() {
  const d = orderMapData(S.mapOrderId);
  const p = d?.rider || d?.cust || d?.cafe;
  if (p) openExternal(`https://maps.google.com/?q=${p.lat},${p.lng}`);
}

/* ── First-run onboarding ── */
const ONB_SLIDES = [
  { emoji:'🌿', title:'Welcome', desc:'Fresh food, easy ordering and great offers — welcome to your new favourite.' },
  { emoji:'🍕', title:'Recipe-Accurate Menu', desc:'Har dish ke real photos, exact add-ons aur combo meals — jo dikhta hai wahi milta hai.' },
  { emoji:'🛵', title:'Live Order Tracking', desc:'Order place karein aur kitchen se doorstep tak har stage live track karein — ETA ke saath.' }
];
let _onbIndex = 0;
function maybeShowOnboarding() {
  // A guest who scanned a table QR wants the menu, not an intro: the intro is only for the full app (/app/).
  if (!isFullAppPage()) return false;
  try { if (localStorage.getItem(ONB_KEY) === '1') return false; } catch(e) {}
  _onbIndex = 0; renderOnbSlide();
  const el = document.getElementById('onb'); if (el) setTimeout(() => el.classList.add('show'), 350);
  return true;
}
function renderOnbSlide() {
  const s = ONB_SLIDES[_onbIndex];
  const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
  set('onb-emoji', s.emoji); set('onb-title', _onbIndex === 0 ? (S.activeCafe?.name || s.title) : s.title); set('onb-desc', s.desc);
  const dots = document.getElementById('onb-dots');
  if (dots) dots.innerHTML = ONB_SLIDES.map((_, i) => `<span class="onb-dot ${i===_onbIndex?'on':''}"></span>`).join('');
  const btn = document.getElementById('onb-next');
  if (btn) btn.textContent = _onbIndex === ONB_SLIDES.length - 1 ? 'Start Ordering 🎉' : 'Next ›';
  const skip = document.getElementById('onb-skip');
  if (skip) skip.style.visibility = _onbIndex === ONB_SLIDES.length - 1 ? 'hidden' : 'visible';
}
function onbNext() {
  if (_onbIndex >= ONB_SLIDES.length - 1) return finishOnboarding();
  _onbIndex++; renderOnbSlide();
}
function finishOnboarding() {
  try { localStorage.setItem(ONB_KEY, '1'); } catch(e) {}
  const el = document.getElementById('onb'); if (el) el.classList.remove('show');
  setTimeout(() => { if (!isLoggedIn()) showAuth('register', S.cust?.phone); }, 380);
}
function skipOnboarding() {
  try { localStorage.setItem(ONB_KEY, '1'); } catch(e) {}
  const el = document.getElementById('onb'); if (el) el.classList.remove('show');
  // Skipping the intro should not force an account — land straight in guest browsing.
  setTimeout(() => { if (!isLoggedIn()) continueAsGuest(); }, 260);
}
function initEnhancements() {
  S.notifs = notifLoad();
  loadUserAddresses();
  if (!S.notifs.length && isTownsideCafe()) notifAdd('offer', '🎁 Welcome to ' + (S.activeCafe?.name || 'our cafe'), 'First order par 15% off — code WELCOME15 use karein.', 'welcome-welcome15');
  updateNotifBadge();
  renderOffers();
  renderSavedAddrChips();
  updateAdvChip();
  initNetworkWatch();
  const onboardingShown = maybeShowOnboarding();
  updateProfileUI();
  updateAuthSurfaces();
  initCustomerAuth(onboardingShown);
}

function initNetworkWatch() {
  const banner = document.getElementById('net-banner');
  const paint = offline => { if (banner) banner.classList.toggle('on', !!offline); };
  if (typeof navigator !== 'undefined' && navigator.onLine === false) paint(true);
  if (typeof window === 'undefined' || !window.addEventListener) return;
  window.addEventListener('offline', () => {
    paint(true);
    toast('⚠️ Internet connection lost — saved data dikha rahe hain', 'er');
  });
  window.addEventListener('online', () => {
    paint(false);
    toast('✅ Back online — updating latest menu & orders', 'ok');
    fetchMenu();
    loadOrders(true);
    syncCustomerOrders();
  });
}

function connectWS(forceReconnect = false) {
  try {
    if (S.ws && forceReconnect) {
      try { S.ws.onclose = null; S.ws.close(); } catch (_) {}
      S.ws = null;
    }
    const tok = S.pos?.token || '';
    const cid = S.activeCafe?.slug || S.activeCafe?.id || 'townside';
    const qs = tok
      ? `?token=${encodeURIComponent(tok)}`
      : `?cafe=${encodeURIComponent(cid)}&scope=public`;
    const ws = new WebSocket(`${WSU}${qs}`);
    S.ws = ws;
    ws.onmessage = e => {
      try {
        const m = JSON.parse(e.data);
        if (m.type === 'order_created' || m.type === 'order_updated' || m.type === 'kitchen_ticket_updated') {
          if (S.pos && !S.pos.isRider) { loadKDS(false); loadKPIs(); }
          if (S.pos && S.pos.isRider) { loadRiderPortal(false); }
          syncActiveOrders();
          if (m.type === 'order_created' && S.pos && S.soundOn) {
            playChime('order');
            speakVoice('New order received in kitchen!');
            toast('🔔 New Order!', 'ok');
          }
        }
        if (m.type === 'PAYMENT_RECEIVED' || m.type === 'payment_recorded') {
          playChime('payment');
          const amt = m.amount || m.paidAmt || '';
          speakVoice(`Payment of rupees ${amt} received on UPI!`);
          toast(`💰 Payment Received: ₹${amt}!`, 'ok');
          if (S.pos && !S.pos.isRider) { loadKDS(true); loadKPIs(); }
          if (S.pos && S.pos.isRider) { loadRiderPortal(true); }
          if (S.activeSyncOrder) {
            onUpiPaymentAutoDetected(m.order_id || m.id || S.activeSyncOrder.id, amt, m.utr || 'WS-DETECTED', S.activeSyncOrder.isPos);
          }
          syncActiveOrders();
        }
        if (m.type === 'layout_updated') {
          loadCafeConfig(S.activeCafe?.id);
        }
        if (m.type === 'category_created' || m.type === 'subcategory_created' || m.type === 'subcategory_updated' || m.type === 'subcategory_deleted') {
          fetchCats();
        }
        if (m.type === 'reservation_created' || m.type === 'reservation_updated' || m.type === 'reservation_deleted') {
          if (document.getElementById('admin-res-list')) loadReservationsAdmin();
          if (document.getElementById('reslist-m')?.classList.contains('open')) loadMyReservations();
          notifAdd('reservation', '📅 Reservation update', `${m.name || 'Guest'} · ${m.date || ''} ${m.time || ''}`.trim(), `reservation-${m.id || ''}-${m.type || ''}`);
        }
        if (m.type === 'tables_updated' || m.type === 'table_updated') {
          if (document.getElementById('admin-tbl-grid')) loadTablesAdmin();
        }
        if (m.type === 'menu_updated' || m.type === 'menu_created') fetchMenu();
        if (m.type === 'backup_scheduled') {
          const qb = document.getElementById('app-backup-quick-btn');
          if (qb) qb.textContent = '⏳';
          const lbl = document.getElementById('app-backup-status-lbl');
          if (lbl) lbl.textContent = '⏳ Update detected — Auto-Backup queued...';
        }
        if (m.type === 'backup_created') {
          const qb = document.getElementById('app-backup-quick-btn');
          if (qb) {
            qb.textContent = '✅';
            setTimeout(() => loadAppBackupStatus(), 3500);
          }
          if (S.pos && !S.pos.isRider) {
            if (document.getElementById('at-backup')?.style.display === 'block') {
              loadAppBackups();
            } else {
              loadAppBackupStatus();
            }
          }
        }
        if (m.type === 'backup_config_updated') {
          if (S.pos && !S.pos.isRider) loadAppBackups();
        }
        if (m.type === 'daily_eod_backup_created') {
          handleAppDailyEodAutoDownload(m);
          if (S.pos && !S.pos.isRider) {
            if (document.getElementById('at-backup')?.style.display === 'block') loadAppBackups();
            else loadAppBackupStatus();
          }
        }
      } catch(x) {}
    };
    ws.onclose = () => setTimeout(connectWS, 5000);
  } catch(e) {}
}

async function api(path, method='GET', body=null) {
  const opts = { method, headers: { 'Content-Type': 'application/json' } };
  if (S.activeCafe?.id) opts.headers['X-Cafe-Id'] = S.activeCafe.id;
  if (S.pos?.token) opts.headers['Authorization'] = `Bearer ${S.pos.token}`;
  else if (S.cust?.token) opts.headers['Authorization'] = `Bearer ${S.cust.token}`;
  if (body) opts.body = JSON.stringify(body);
  const res = await fetch(API + path, opts);
  const txt = await res.text();
  if (!txt.trim()) throw new Error('Empty server response');
  let data; try { data = JSON.parse(txt); } catch(e) { throw new Error('Invalid JSON response'); }
  if (!res.ok) throw new Error(data.error || data.message || `HTTP ${res.status}`);
  return data;
}

const KEYS = { cart:'ts_c7', pos:'ts_p7', cust:'ts_u7', orders:'ts_o7', favs:'ts_f7' };
function save(k) { try { localStorage.setItem(KEYS[k], JSON.stringify(k==='cart'?S.cart:k==='pos'?S.pos:k==='cust'?S.cust:k==='favs'?S.favs:S.history.slice(0,30))); } catch(e){} }
function load(k) { try { const d = localStorage.getItem(KEYS[k]); if (d) { const p = JSON.parse(d); if (k==='cart') S.cart=p; else if (k==='pos') S.pos=p; else if (k==='cust') S.cust=p; else if (k==='favs') S.favs=p; else S.history=p; } } catch(e){} }
function del(k) { try { localStorage.removeItem(KEYS[k]); } catch(e){} }
function toast(msg, type='info') {
  const c = document.getElementById('tst'), t = document.createElement('div');
  t.className = `tk ${type==='er'?'er':type==='ok'?'ok':''}`; t.textContent = msg;
  c.appendChild(t); setTimeout(() => t.remove(), 3200);
}
function enc(o) { return btoa(encodeURIComponent(JSON.stringify(o))); }
function dec(s) { return JSON.parse(decodeURIComponent(atob(s))); }
function esc(s) { return (s||'').replace(/'/g, "\\'"); }

// ══════════════ THERMAL BILL SLIP & KOT VIEWER / WHATSAPP SENDER ══════════════
let _activeSlipOrder = null;
let _activeSlipMode = 'bill';

function escHtml(s) {
  return String(s || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

async function openSlipModal(orderOrId, initialMode = 'bill') {
  let ord = null;
  if (orderOrId && typeof orderOrId === 'object') {
    ord = orderOrId;
  } else {
    const key = String(orderOrId || '');
    ord = (S.kds || []).find(o => String(o.id) === key || String(o.order_number) === key)
      || (S.history || []).find(o => String(o.id) === key || String(o.dbId) === key || String(o.order_number) === key)
      || (S.riderOrders || []).find(o => String(o.id) === key || String(o.order_number) === key);
  }
  const lookupId = ord?.dbId || ord?.id || orderOrId;
  if ((!ord || !ord.items?.length) && lookupId) {
    try {
      const tqs = ord?.trackToken ? `?track=${encodeURIComponent(ord.trackToken)}` : '';
      const fresh = await api(`/orders/${lookupId}${tqs}`);
      if (fresh && fresh.id) ord = { ...(ord || {}), ...fresh };
    } catch (_) {}
  }
  if (!ord) { toast('Order details not loaded yet', 'er'); return; }
  _activeSlipOrder = ord;
  _activeSlipMode = initialMode === 'kot' ? 'kot' : 'bill';
  document.getElementById('slip-m').classList.add('open');
  switchSlipMode(_activeSlipMode);
}

function switchSlipMode(mode) {
  _activeSlipMode = mode === 'kot' ? 'kot' : 'bill';
  document.getElementById('slip-tab-bill')?.classList.toggle('on', _activeSlipMode === 'bill');
  document.getElementById('slip-tab-kot')?.classList.toggle('on', _activeSlipMode === 'kot');
  document.getElementById('slip-modal-title').textContent = _activeSlipMode === 'kot' ? '🍳 Kitchen Order Ticket (K.O.T.)' : '🧾 Thermal Bill Slip';
  renderSlipBody();
}

function renderSlipBody() {
  const box = document.getElementById('slip-paper-body');
  const o = _activeSlipOrder;
  if (!box || !o) return;
  const cafe = S.activeCafe || {};
  const cafeName = cafe.name || o.cafeName || 'Cafe';
  const cafeAddr = cafe.address || 'Bhanguri Mor, Pathankot';
  const orderNo = o.order_number || o.id || 'LIVE';
  const modeType = String(o.type || o.mode || 'takeaway').toUpperCase();
  const dt = new Date(o.created_at || o.date || Date.now());
  const dStr = isNaN(dt) ? '' : dt.toLocaleDateString('en-IN', { day:'numeric', month:'short', year:'numeric' });
  const tStr = isNaN(dt) ? '' : dt.toLocaleTimeString('en-IN', { hour:'2-digit', minute:'2-digit' });
  const items = (o.items && o.items.length) ? o.items : (o.ticket_items || []);
  const sub = Number(o.subtotal ?? items.reduce((s,i)=> s + Number(i.line_total || ((i.unit_price ?? i.price ?? 0) * (i.qty || 1))), 0));
  const disc = Number(o.discount || 0);
  const tax = Number(o.tax || 0);
  const tot = Number(o.total ?? Math.max(0, sub - disc + tax));
  const meta = parseOrderMeta(o.notes);

  const itemRows = items.length ? items.map(it => {
    const qty = it.qty || 1;
    const amt = Number(it.line_total ?? ((it.unit_price ?? it.price ?? 0) * qty));
    const subs = Array.isArray(it.sub_items) ? it.sub_items : [];
    const custs = Array.isArray(it.customizations) ? it.customizations.map(c => c.name || c.label || c).filter(Boolean) : [];
    return `<tr>
      <td>
        <strong>${escHtml(it.name || 'Item')}</strong>
        ${subs.map(s => `<div style="font-size:10px;color:#334155;">↳ ${escHtml(s)}</div>`).join('')}
        ${custs.length ? `<div style="font-size:10px;color:#0f172a;">+ ${escHtml(custs.join(', '))}</div>` : ''}
        ${it.notes ? `<div style="font-size:10px;color:#92400e;">📝 ${escHtml(it.notes)}</div>` : ''}
      </td>
      <td style="text-align:center;font-weight:800;">${qty}</td>
      ${_activeSlipMode === 'bill' ? `<td style="text-align:right;font-weight:800;">₹${amt.toFixed(2)}</td>` : ''}
    </tr>`;
  }).join('') : `<tr><td colspan="${_activeSlipMode === 'bill' ? 3 : 2}" style="text-align:center;color:#64748b;padding:10px;">No items recorded</td></tr>`;

  if (_activeSlipMode === 'kot') {
    box.innerHTML = `
      <div class="ts-hdr">
        <div style="font-size:18px;font-weight:900;letter-spacing:1.5px;">K.O.T. TICKET</div>
        <div style="font-size:11px;font-weight:800;">${escHtml(cafeName.toUpperCase())} KITCHEN</div>
      </div>
      <div class="ts-meta" style="background:#fef3c7;border-color:#f59e0b;">
        <div class="ts-row"><strong>KOT: #${escHtml(orderNo)}</strong><strong>[${escHtml(modeType)}]</strong></div>
        <div><strong>Date/Time:</strong> ${dStr} ${tStr}</div>
        <div><strong>Guest:</strong> ${escHtml(o.customer_name || 'Walk-in Guest')} · Est: ${o.estimated_prep_time || 15}m</div>
        ${meta.cleanText ? `<div style="color:#991b1b;font-weight:800;margin-top:3px;">📝 ${escHtml(meta.cleanText)}</div>` : ''}
      </div>
      <table class="ts-tbl">
        <thead><tr><th>ITEM DETAILS</th><th style="text-align:right;">QTY</th></tr></thead>
        <tbody>${itemRows}</tbody>
      </table>
      <div style="text-align:center;font-weight:900;border-top:1.5px solid #111;padding-top:6px;font-size:11px;">
        *** SEND TO KITCHEN / BARISTA ***
      </div>`;
    return;
  }

  const upiUri = getUpiUri(tot, 'upi');
  box.innerHTML = `
    <div class="ts-hdr">
      <div style="font-size:16px;font-weight:900;letter-spacing:0.6px;">${escHtml(cafeName.toUpperCase())}</div>
      <div style="font-size:10px;color:#374151;">${escHtml(cafeAddr)}</div>
      <div style="font-size:10px;color:#374151;">100% Pure Vegetarian</div>
    </div>
    <div class="ts-meta">
      <div class="ts-row"><strong>Bill: #${escHtml(orderNo)}</strong><strong>[${escHtml(modeType)}]</strong></div>
      <div><strong>Date:</strong> ${dStr} ${tStr}</div>
      <div><strong>Guest:</strong> ${escHtml(o.customer_name || 'Walk-in Guest')}${o.customer_phone ? ` (+91 ${escHtml(o.customer_phone)})` : ''}</div>
    </div>
    <table class="ts-tbl">
      <thead><tr><th>ITEM</th><th style="text-align:center;">QTY</th><th style="text-align:right;">AMT</th></tr></thead>
      <tbody>${itemRows}</tbody>
    </table>
    <div class="ts-tot">
      <div class="ts-row"><span>Subtotal:</span><span>₹${sub.toFixed(2)}</span></div>
      ${disc > 0 ? `<div class="ts-row" style="color:#b91c1c;"><span>Discount:</span><span>-₹${disc.toFixed(2)}</span></div>` : ''}
      ${tax > 0 ? `<div class="ts-row"><span>GST:</span><span>₹${tax.toFixed(2)}</span></div>` : ''}
      <div class="ts-row" style="font-size:15px;font-weight:900;border-top:1px dashed #111;padding-top:4px;margin-top:4px;">
        <span>NET TOTAL:</span><span>₹${tot.toFixed(2)}</span>
      </div>
      <div style="font-size:10.5px;font-weight:800;margin-top:3px;">
        Payment: ${escHtml((o.payment_method || 'CASH').toUpperCase())} · ${escHtml((o.payment_status || 'UNPAID').toUpperCase())}
      </div>
    </div>
    <div class="ts-qr">
      <div style="font-size:10.5px;font-weight:900;">SCAN &amp; PAY VIA UPI · ₹${tot.toFixed(2)}</div>
      <img src="${API}/public/qr.svg?data=${encodeURIComponent(upiUri)}" style="width:115px;height:115px;margin:6px auto;display:block;background:#fff;" onerror="this.style.display='none'">
      <div style="font-size:9px;color:#475569;">GPay · PhonePe · Paytm · BHIM</div>
    </div>`;
}

function printSlipModal() { window.print(); }

function getSlipBaseOrigin() {
  return IS_WEB ? location.origin : 'https://townsidecafe.in';
}

function openExternalSlipUrl() {
  const o = _activeSlipOrder;
  if (!o) return;
  const orderIdent = o.order_number || o.id || 'LIVE';
  const cafeQ = (S.activeCafe?.id && S.activeCafe.id !== 'townside') ? `?cafe=${encodeURIComponent(S.activeCafe.id)}` : '';
  const url = `${getSlipBaseOrigin()}/slip/${_activeSlipMode}/${encodeURIComponent(orderIdent)}${cafeQ}`;
  openExternal(url);
}

async function sendSlipWhatsApp(type = 'bill') {
  const o = _activeSlipOrder;
  if (!o) return;
  const isKot = type === 'kot';
  const orderIdent = o.dbId || o.id || o.order_number;
  const cafeName = S.activeCafe?.name || o.cafeName || 'Cafe';
  const items = (o.items && o.items.length) ? o.items : (o.ticket_items || []);
  const slipLink = `${getSlipBaseOrigin()}/slip/${isKot ? 'kot' : 'bill'}/${encodeURIComponent(o.order_number || orderIdent)}`;

  try {
    const endpoint = isKot ? '/whatsapp-gateway/send-kot' : '/whatsapp-gateway/send-bill';
    const payload = { order_id: orderIdent };
    if (!isKot && o.customer_phone) payload.phone = o.customer_phone;
    toast(`⏳ Sending ${isKot ? 'KOT' : 'Bill Slip'} via WhatsApp...`, 'info');
    await api(endpoint, 'POST', payload);
    toast(`✅ ${isKot ? 'KOT' : 'Bill Slip'} sent to WhatsApp!`, 'ok');
    return;
  } catch (_) {}

  const lines = items.map(it => `• ${it.qty || 1}x ${it.name}${it.notes ? ` (${it.notes})` : ''}`).join('\n');
  const txt = isKot
    ? `🍳 *K.O.T. TICKET #${o.order_number || o.id}* (${cafeName})\n🪑 ${(o.type || o.mode || 'takeaway').toUpperCase()}\n\n${lines || '• Order Items'}\n\n📄 Live KOT: ${slipLink}`
    : `🧾 *${cafeName} — Bill Slip #${o.order_number || o.id}*\n👤 ${o.customer_name || 'Guest'}\n\n${lines || '• Order Items'}\n\n💰 Total: ₹${Number(o.total || 0).toFixed(2)} (${(o.payment_status || 'UNPAID').toUpperCase()})\n📄 Live Slip: ${slipLink}`;
  const rawPhone = (!isKot && o.customer_phone) ? String(o.customer_phone).replace(/\D/g,'').slice(-10) : '';
  const waUrl = rawPhone.length === 10
    ? `whatsapp://send?phone=91${rawPhone}&text=${encodeURIComponent(txt)}`
    : `whatsapp://send?text=${encodeURIComponent(txt)}`;
  openExternal(waUrl);
}

// ══════════════ TABLE RESERVATIONS ══════════════
function openReserveModal() {
  const today = new Date().toISOString().slice(0, 10);
  const d = document.getElementById('res-date');
  if (d) { d.min = today; if (!d.value) d.value = today; }
  const t = document.getElementById('res-time');
  if (t && !t.value) t.value = '19:00';
  const nameEl = document.getElementById('res-name');
  const phoneEl = document.getElementById('res-phone');
  if (isLoggedIn()) {
    if (nameEl) nameEl.value = S.cust.name || '';
    if (phoneEl) { phoneEl.value = S.cust.phone || ''; phoneEl.readOnly = true; }
  } else {
    if (nameEl && !nameEl.value && S.cust && S.cust.name) nameEl.value = S.cust.name;
    if (phoneEl) phoneEl.readOnly = false;
    if (phoneEl && !phoneEl.value && S.cust && S.cust.phone) phoneEl.value = S.cust.phone;
  }
  document.getElementById('reserve-m')?.classList.add('open');
}
function closeReserveModal() {
  const phoneEl = document.getElementById('res-phone');
  if (phoneEl) phoneEl.readOnly = false;
  document.getElementById('reserve-m')?.classList.remove('open');
}

async function submitReservation() {
  const btn = document.getElementById('res-submit');
  const name = (document.getElementById('res-name')?.value || '').trim();
  const phoneRaw = (document.getElementById('res-phone')?.value || '').trim();
  const phone = phoneRaw.replace(/\D/g, '').slice(-10);
  const date = (document.getElementById('res-date')?.value || '').trim();
  const time = (document.getElementById('res-time')?.value || '').trim();
  const guests = Number(document.getElementById('res-guests')?.value || 2);
  const pref = document.getElementById('res-pref')?.value || 'any';
  const notes = (document.getElementById('res-notes')?.value || '').trim();
  if (name.length < 2) return toast('⚠️ Enter your name', 'er');
  if (phoneRaw && phone.length !== 10) return toast('⚠️ Enter valid 10-digit mobile', 'er');
  if (!date) return toast('⚠️ Select reservation date', 'er');
  if (!time) return toast('⚠️ Select reservation time', 'er');
  const today = new Date().toISOString().slice(0, 10);
  if (date < today) return toast('⚠️ Past date not allowed', 'er');
  if (!/^\d{2}:\d{2}$/.test(time)) return toast('⚠️ Select valid time', 'er');
  if (btn) { btn.disabled = true; btn.textContent = 'Booking…'; }
  try {
    const r = await api('/reservations', 'POST', {
      name, phone: phone || null, guests, reservation_date: date, reservation_time: time,
      seating_preference: pref, notes: notes || null, customer_id: (S.cust && S.cust.id) || null
    });
    closeReserveModal();
    toast('✅ Reservation requested — we will confirm shortly!', 'ok');
    openMyReservations();
    ['res-name','res-phone','res-notes'].forEach(id => { const el = document.getElementById(id); if (el) el.value = ''; });
  } catch (e) {
    toast('❌ ' + (e.message || 'Reservation failed'), 'er');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = 'Confirm Reservation →'; }
  }
}

function openMyReservations() {
  document.getElementById('reslist-m')?.classList.add('open');
  loadMyReservations();
}
function closeMyReservations() { document.getElementById('reslist-m')?.classList.remove('open'); }

async function loadMyReservations() {
  const el = document.getElementById('reslist');
  if (!el) return;
  el.innerHTML = '<div style="font-size:12px;color:var(--text2);padding:12px;">Loading reservations…</div>';
  let qs = '';
  if (S.cust && S.cust.id) qs = `?customer_id=${encodeURIComponent(S.cust.id)}`;
  else if (S.cust && S.cust.phone) qs = `?phone=${encodeURIComponent(S.cust.phone)}`;
  else {
    const p = (document.getElementById('res-phone')?.value || '').trim().replace(/\D/g, '').slice(-10);
    if (p.length === 10) qs = `?phone=${encodeURIComponent(p)}`;
  }
  if (!qs) {
    el.innerHTML = '<div class="empty"><div style="font-size:40px;">📅</div><div>Login or enter phone to see reservations</div></div>';
    return;
  }
  try {
    const list = await api('/reservations' + qs);
    renderMyReservations(Array.isArray(list) ? list : []);
  } catch (e) {
    el.innerHTML = `<div style="color:var(--red);font-size:12px;padding:12px;">${escHtml(e.message || 'Failed to load')}</div>`;
  }
}

function reservationStatusColor(s) {
  s = String(s || '').toLowerCase();
  if (s === 'confirmed') return 'var(--green-light)';
  if (s === 'seated') return 'var(--gold)';
  if (s === 'completed') return 'var(--text2)';
  if (s === 'cancelled' || s === 'no_show') return 'var(--red)';
  return 'var(--gold-light)';
}

function renderMyReservations(list) {
  const el = document.getElementById('reslist');
  if (!el) return;
  if (!list.length) {
    el.innerHTML = '<div class="empty"><div style="font-size:44px;">📅</div><h3>No reservations yet</h3><div style="font-size:12px;color:var(--text2);margin:6px 0 12px;">Book a table for dine-in and track status here.</div><button class="btn primary sm" onclick="closeMyReservations();openReserveModal()">Book a Table</button></div>';
    return;
  }
  el.innerHTML = list.map(r => `
    <div style="background:var(--green-card);border:1px solid var(--border);border-radius:14px;padding:12px;margin-bottom:10px;">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
        <div style="font-size:13px;font-weight:900;color:#fff;">${escHtml(r.name || 'Guest')}</div>
        <span style="font-size:10px;font-weight:900;color:${reservationStatusColor(r.status)};text-transform:uppercase;">${escHtml(r.status || 'pending')}</span>
      </div>
      <div style="font-size:11px;color:var(--text2);margin-top:4px;">📅 ${escHtml(r.reservation_date)} · ⏰ ${escHtml(r.reservation_time)} · 👥 ${Number(r.guests || 1)} guests</div>
      ${r.seating_preference && r.seating_preference !== 'any' ? `<div style="font-size:10px;color:var(--gold-light);margin-top:2px;">🪑 ${escHtml(r.seating_preference)}</div>` : ''}
      ${r.table_number ? `<div style="font-size:10px;color:var(--green-light);margin-top:2px;">Table ${escHtml(r.table_number)}</div>` : ''}
      ${r.notes ? `<div style="font-size:10px;color:var(--text3);margin-top:4px;">📝 ${escHtml(r.notes)}</div>` : ''}
      <div style="margin-top:8px;display:flex;gap:6px;flex-wrap:wrap;">
        ${String(r.status).toLowerCase() === 'pending' || String(r.status).toLowerCase() === 'confirmed' ? `<button class="btn danger sm" onclick="cancelReservation(${r.id})">Cancel</button>` : ''}
        ${r.phone ? `<button class="btn secondary sm" onclick='sendReservationWhatsApp(${JSON.stringify(r).replace(/'/g,"&#39;")})'>📱 WhatsApp</button>` : ''}
      </div>
    </div>`).join('');
}

async function cancelReservation(id) {
  try {
    await api(`/reservations/${id}`, 'PUT', { status: 'cancelled' });
    toast('Reservation cancelled', 'info');
    loadMyReservations();
  } catch (e) { toast('❌ ' + (e.message || 'Cancel failed'), 'er'); }
}

async function loadReservationsAdmin() {
  const el = document.getElementById('admin-res-list');
  if (!el) return;
  if (!S.tables || !S.tables.length) {
    try { S.tables = await api('/tables'); } catch (e) {}
  }
  el.innerHTML = '<div style="font-size:12px;color:var(--text2);padding:12px;">Loading reservations…</div>';
  try {
    const list = await api('/reservations');
    if (!Array.isArray(list) || !list.length) {
      el.innerHTML = '<div style="font-size:12px;color:var(--text3);padding:12px;">No reservations yet.</div>';
      return;
    }
    el.innerHTML = list.map(r => `
      <div style="background:var(--green-card);border:1px solid var(--border);border-radius:12px;padding:10px;margin-bottom:8px;">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
          <div style="font-size:12px;font-weight:900;color:#fff;">${escHtml(r.name || 'Guest')} · ${escHtml(r.phone || '-')}</div>
          <span style="font-size:10px;font-weight:900;color:${reservationStatusColor(r.status)};text-transform:uppercase;">${escHtml(r.status || 'pending')}</span>
        </div>
        <div style="font-size:11px;color:var(--text2);margin-top:3px;">📅 ${escHtml(r.reservation_date)} · ⏰ ${escHtml(r.reservation_time)} · 👥 ${Number(r.guests || 1)}${r.table_number ? ` · Table ${escHtml(r.table_number)}` : ''}</div>
        ${r.notes ? `<div style="font-size:10px;color:var(--text3);margin-top:3px;">📝 ${escHtml(r.notes)}</div>` : ''}
        <div style="margin-top:8px;">
          <select class="inp" style="font-size:11px;margin-bottom:6px;" onchange="updateReservationStatus(${r.id},'${r.status}',this.value)">
            <option value="">No table assigned</option>
            ${(S.tables||[]).map(t => `<option value="${t.id}" ${Number(r.table_id)===Number(t.id)?'selected':''}>${escHtml(t.name || 'Table '+t.table_number)}</option>`).join('')}
          </select>
        </div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;">
          <button class="btn secondary sm" onclick="updateReservationStatus(${r.id},'confirmed')">Confirm</button>
          <button class="btn secondary sm" onclick="updateReservationStatus(${r.id},'seated')">Seat</button>
          <button class="btn primary sm" onclick="updateReservationStatus(${r.id},'completed')">Complete</button>
          <button class="btn danger sm" onclick="updateReservationStatus(${r.id},'cancelled')">Cancel</button>
          ${r.phone ? `<button class="btn secondary sm" onclick='sendReservationWhatsApp(${JSON.stringify(r).replace(/'/g,"&#39;")})'>📱 WA</button>` : ''}
        </div>
      </div>`).join('');
  } catch (e) {
    el.innerHTML = `<div style="color:var(--red);font-size:12px;padding:12px;">${escHtml(e.message || 'Failed')}</div>`;
  }
}

async function updateReservationStatus(id, status, tableId) {
  const payload = { status };
  if (tableId !== undefined) payload.table_id = tableId ? Number(tableId) : null;
  try {
    await api(`/reservations/${id}`, 'PUT', payload);
    toast(`Reservation → ${status}${tableId ? ' · table assigned' : ''}`, 'ok');
    loadReservationsAdmin();
  } catch (e) { toast('❌ ' + (e.message || 'Update failed'), 'er'); }
}


// ══════════════ COUPON / OFFER UX POLISH ══════════════
const COUPON_TERMS = {
  TEGA10: '10% off on your entire cart',
  TOWNSIDE10: '10% off for Townside regulars',
  WELCOME15: '15% off on your first/next order',
  FREEDEL: 'Free delivery (otherwise free above ₹300)'
};

function updateAppliedCouponUI() {
  const box = document.getElementById('applied-coupon');
  if (!box) return;
  if (S.promo) {
    box.style.display = 'flex';
    const codeEl = document.getElementById('applied-coupon-code');
    const saveEl = document.getElementById('applied-coupon-save');
    if (codeEl) codeEl.textContent = S.promo;
    const { disc, del } = totals();
    const saving = S.promo === 'FREEDEL' ? (del === 0 ? 40 : 0) : disc;
    if (saveEl) saveEl.textContent = saving;
  } else {
    box.style.display = 'none';
  }
}

function bestCoupon() {
  if (!S.cart.length) return null;
  const sub = totals().sub;
  let best = null, bestBenefit = 0;
  Object.keys(activePromos()).forEach(code => {
    let benefit = 0;
    if (code === 'FREEDEL') {
      if (S.mode === 'delivery' && sub > 0 && sub < 300) benefit = 40;
    } else {
      benefit = Math.round(sub * (activePromos()[code] || 0) / 100);
    }
    if (benefit > bestBenefit) { bestBenefit = benefit; best = code; }
  });
  return bestBenefit > 0 ? best : null;
}

function applyBestCoupon() {
  if (!S.cart.length) return toast('⚠️ Add items to cart first', 'er');
  const best = bestCoupon();
  if (!best) return toast('ℹ️ No coupon benefit for this cart right now', 'info');
  S.promo = best;
  S.pdisc = activePromos()[best] || 0;
  const pi = document.getElementById('pi');
  if (pi) pi.value = best;
  const msg = document.getElementById('promo-msg');
  if (msg) {
    msg.style.display = 'block';
    msg.style.color = 'var(--gold)';
    msg.textContent = best === 'FREEDEL' ? '✅ Free Delivery unlocked!' : `✅ ${S.pdisc}% discount applied!`;
  }
  updateAppliedCouponUI();
  renderCart();
  toast(`🏷️ ${best} applied — best offer for this cart`, 'ok');
}

function removePromo() {
  S.promo = null;
  S.pdisc = 0;
  S.pendingOffer = null;
  const pi = document.getElementById('pi');
  if (pi) pi.value = '';
  const msg = document.getElementById('promo-msg');
  if (msg) msg.style.display = 'none';
  updateAppliedCouponUI();
  renderCart();
  toast('Coupon removed', 'info');
}

function openCouponSheet() {
  renderCouponSheet();
  document.getElementById('coupon-m')?.classList.add('open');
}
function closeCouponSheet() { document.getElementById('coupon-m')?.classList.remove('open'); }

function renderCouponSheet() {
  const el = document.getElementById('coupon-list');
  if (!el) return;
  const best = bestCoupon();
  el.innerHTML = Object.keys(activePromos()).map(code => {
    const isBest = code === best;
    return `<div style="background:var(--green-card);border:1px solid ${isBest ? 'var(--gold)' : 'var(--border)'};border-radius:12px;padding:10px;margin-bottom:8px;">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:4px;">
        <div style="font-size:13px;font-weight:900;color:#fff;">${code}</div>
        ${isBest ? '<span style="font-size:9px;font-weight:900;color:#071a10;background:var(--gold);padding:2px 6px;border-radius:999px;">BEST FOR CART</span>' : ''}
      </div>
      <div style="font-size:11px;color:var(--text2);margin-bottom:8px;">${COUPON_TERMS[code] || ''}</div>
      <button class="btn primary sm" style="width:100%;" onclick="applyCouponCode('${code}')">Apply ${code}</button>
    </div>`;
  }).join('');
}

function applyCouponCode(code) {
  const pi = document.getElementById('pi');
  if (pi) pi.value = code;
  applyPromo();
  closeCouponSheet();
}

// ══════════════ DISCOVERY COLLECTIONS ══════════════
function applyCollection(key) {
  S.cat = 'all';
  S.subcat = 'all';
  S.q = '';
  const search = document.getElementById('sinp');
  if (search) search.value = '';
  const clearBtn = document.getElementById('sclr');
  if (clearBtn) clearBtn.style.display = 'none';

  if (key === 'under199') S.filter = 'under199';
  else if (key === 'fast') S.filter = 'fast';
  else if (key === 'veg') S.filter = 'veg';
  else if (key === 'bestseller') S.filter = 'bestseller';
  else if (key === 'combos') {
    const comboCat = (S.cats || []).find(c => /combo/i.test(c.slug || '') || /combo/i.test(c.name || ''));
    if (comboCat) S.cat = comboCat.slug;
    S.filter = 'all';
  } else {
    S.filter = 'all';
  }
  filterMenu();
  const title = document.getElementById('menu-title');
  if (title) title.scrollIntoView({ behavior: 'smooth', block: 'start' });
  toast(`✨ Showing ${key === 'all' ? 'all dishes' : key.replace(/([A-Z])/g, ' $1').trim()}`, 'info');
}


// ══════════════ GALLERY + DISH DETAIL ENRICHMENT ══════════════
function renderRelatedItems(item) {
  const el = document.getElementById('dm-related');
  if (!el) return;
  const related = (S.items || []).filter(x =>
    x.id !== item.id && x.available !== 0 &&
    (x.category_slug === item.category_slug || x.category_name === item.category_name)
  ).slice(0, 8);
  if (!related.length) {
    el.innerHTML = '<div style="font-size:11px;color:var(--text3);padding:4px 0;">No related items yet.</div>';
    return;
  }
  el.innerHTML = related.map(r => {
    const fb = smartFallback(r);
    return `<div onclick="openDM('${enc(r)}')" style="min-width:92px;max-width:92px;cursor:pointer;">
      <img src="${productImg(r)}" alt="${escHtml(r.name)}" style="width:92px;height:72px;object-fit:cover;border-radius:10px;border:1px solid var(--border);" onerror="this.onerror=null;this.src='${fb}'">
      <div style="font-size:10px;font-weight:700;color:#fff;margin-top:4px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escHtml(r.name)}</div>
      <div style="font-size:10px;color:var(--gold);">₹${r.price}</div>
    </div>`;
  }).join('');
}

async function loadGallery() {
  const el = document.getElementById('gallery-strip');
  if (!el) return;
  const imgs = (S.items || []).filter(i => i.image || i.image_url).slice(0, 14);
  if (!imgs.length) {
    el.innerHTML = '<div style="font-size:11px;color:var(--text3);padding:4px 0;">Gallery loading…</div>';
    return;
  }
  el.innerHTML = imgs.map(i => {
    const fb = smartFallback(i);
    return `<img src="${productImg(i)}" alt="${escHtml(i.name)}" loading="lazy" style="width:110px;height:88px;object-fit:cover;border-radius:12px;border:1px solid var(--border);flex-shrink:0;" onerror="this.onerror=null;this.src='${fb}'" onclick="openDM('${enc(i)}')">`;
  }).join('');
}


function hideAppLoader() {
  stopAppLoaderAnimation();
  const el = document.getElementById('app-loader');
  if (!el) return;
  const minMs = 1800;
  const shownAt = window.__loaderShownAt || Date.now();
  const wait = Math.max(0, minMs - (Date.now() - shownAt));
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity .35s ease';
    setTimeout(() => { el.style.display = 'none'; }, 380);
  }, wait);
}


const APP_LOADER_ITEMS = [
  '/images/img_pizza.jpg',
  '/images/img_coffee.jpg',
  '/images/img_tea.jpg',
  '/images/img_burgers.jpg',
  '/images/img_shakes.jpg',
  '/images/img_sweets.jpg',
  '/images/img_pasta.jpg',
  '/images/img_maggi.jpg'
];

let _appLoaderTimer = null;
function startAppLoaderAnimation() {
  stopAppLoaderAnimation();
  const el = document.getElementById('app-loader-img');
  if (!el) return;
  el.style.transition = 'opacity .08s ease, transform .08s ease';
  let i = 0;
  const swap = () => {
    const node = document.getElementById('app-loader-img');
    if (!node) return;
    node.style.opacity = '0';
    node.style.transform = 'scale(.94)';
    setTimeout(() => {
      node.src = APP_LOADER_ITEMS[i % APP_LOADER_ITEMS.length];
      i++;
      node.style.opacity = '1';
      node.style.transform = 'scale(1)';
    }, 70);
  };
  swap();
  _appLoaderTimer = setInterval(swap, 150);
}
function stopAppLoaderAnimation() {
  if (_appLoaderTimer) { clearInterval(_appLoaderTimer); _appLoaderTimer = null; }
}


function sendReservationWhatsApp(r) {
  const cafe = (S.activeCafe && S.activeCafe.name) || 'Cafe';
  const raw = String((r && r.phone) || '').replace(/\D/g, '');
  const target = raw.length === 10 ? '91' + raw : raw;
  const msg = `🪑 Table Reservation - ${cafe}%0AName: ${r.name || 'Guest'}%0ADate: ${r.reservation_date || ''} ${r.reservation_time || ''}%0AGuests: ${r.guests || 1}%0APreference: ${r.seating_preference || 'any'}${r.notes ? '%0ANote: ' + r.notes : ''}%0AStatus: ${r.status || 'pending'}`;
  const url = target ? `https://wa.me/${target}?text=${msg}` : `https://wa.me/?text=${msg}`;
  openExternal(url);
}

// ══════════════ APP ADMIN LIVE AUTO-BACKUP & DAILY EOD ══════════════
let _appAutoBackupEnabled = true;
let _appDailyAutoDownloadEnabled = true;

function openAppBackupTab() {
  const btn = document.querySelector('#pos-dash .atab[data-at="backup"]');
  if (btn) setAdminTab(btn, 'backup');
}

async function triggerAppBlobDownload(url, fallbackName) {
  try {
    const res = await fetch(url);
    if (!res.ok) return false;
    const disp = res.headers.get('content-disposition') || '';
    const match = disp.match(/filename="?([^"]+)"?/i);
    const fname = (match && match[1]) ? match[1] : (fallbackName || 'townside_daily_backup.db');
    const blob = await res.blob();
    const objUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = objUrl;
    a.download = fname;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(objUrl), 4000);
    return true;
  } catch (_) {
    return false;
  }
}

async function handleAppDailyEodAutoDownload(payload) {
  try {
    if (!payload || !payload.auto_download) return;
    const istDate = payload.ist_date || payload.last_daily_eod_date;
    if (!istDate) return;
    const key = 'ts_app_last_daily_master_dl_date';
    if (localStorage.getItem(key) === istDate) return;
    localStorage.setItem(key, istDate);
    toast(`🌙 Downloading Daily Master ZIP (${istDate})...`, 'info');
    const ok = await triggerAppBlobDownload(`${API}/backup/download-daily-latest`, payload.filename || `Townside_Cafe_MASTER_FULL_${istDate}.zip`);
    if (ok) toast(`✅ Daily Master ZIP downloaded (${istDate})`, 'ok');
    else localStorage.removeItem(key);
  } catch (_) { }
}

function updateAppBackupUI(st) {
  if (!st) return;
  _appAutoBackupEnabled = !!st.live_backup_on_update;
  _appDailyAutoDownloadEnabled = st.daily_auto_download_enabled !== false;

  const sw = document.getElementById('app-auto-backup-sw');
  if (sw) sw.classList.toggle('on', _appAutoBackupEnabled);
  const dsw = document.getElementById('app-daily-autodl-sw');
  if (dsw) dsw.classList.toggle('on', _appDailyAutoDownloadEnabled);

  const expInp = document.getElementById('app-aws-expiry-date');
  if (expInp && st.aws_free_tier_end_date !== undefined) expInp.value = st.aws_free_tier_end_date || '';

  const expBanner = document.getElementById('app-aws-expiry-banner');
  const exp = st.aws_expiry_status;
  if (expBanner) {
    if (exp && exp.configured) {
      expBanner.style.display = 'block';
      if (exp.alert_level === 'critical' || exp.alert_level === 'expired') {
        expBanner.style.background = 'rgba(239,68,68,0.22)';
        expBanner.style.border = '1.5px solid rgba(239,68,68,0.7)';
        expBanner.style.color = '#fecaca';
        expBanner.textContent = `🚨 ${exp.message}`;
      } else if (exp.alert_level === 'warning') {
        expBanner.style.background = 'rgba(245,158,11,0.2)';
        expBanner.style.border = '1.5px solid rgba(245,158,11,0.65)';
        expBanner.style.color = '#fde68a';
        expBanner.textContent = `⚠️ ${exp.message}`;
      } else {
        expBanner.style.background = 'rgba(56,193,114,0.16)';
        expBanner.style.border = '1px solid rgba(56,193,114,0.45)';
        expBanner.style.color = '#bbf7d0';
        expBanner.textContent = `🛡️ ${exp.message}`;
      }
    } else {
      expBanner.style.display = 'none';
    }
  }

  const qb = document.getElementById('app-backup-quick-btn');
  if (qb) {
    if (exp && (exp.alert_level === 'critical' || exp.alert_level === 'expired')) {
      qb.textContent = '⚠️';
    } else {
      qb.textContent = st.pending ? '⏳' : '💾';
    }
    qb.style.opacity = _appAutoBackupEnabled ? '1' : '0.65';
  }
  const lbl = document.getElementById('app-backup-status-lbl');
  if (lbl) {
    if (st.pending) lbl.textContent = '⏳ Update detected — Auto-Backup syncing...';
    else if (_appAutoBackupEnabled) lbl.textContent = '🔄 Live Auto-Backup: ON (Every Update)';
    else lbl.textContent = '⏸️ Live Auto-Backup: OFF';
  }
  const meta = document.getElementById('app-backup-meta');
  if (meta) {
    const lb = st.last_backup;
    if (lb) {
      const dt = (lb.created_at || '').slice(0, 19).replace('T', ' ');
      meta.textContent = `Last: ${dt} · ${Math.round((lb.size_bytes || 0) / 1024)} KB · ${lb.trigger_type || 'auto'}`;
    } else {
      meta.textContent = 'No snapshots yet — tap Live Backup Now or edit anything.';
    }
  }
  const dMeta = document.getElementById('app-daily-latest-meta');
  if (dMeta) {
    const dl = st.daily_latest_file;
    if (dl) {
      const mb = ((dl.size_bytes || 0) / (1024 * 1024)).toFixed(1);
      dMeta.textContent = `Latest Master ZIP: ${dl.filename} (${mb} MB) · old auto-deleted`;
    } else {
      dMeta.textContent = `Scheduled ${st.daily_eod_time || '23:55'} IST · Master ZIP auto-downloads & deletes old daily`;
    }
  }

  if (st.daily_auto_download_enabled && st.last_daily_eod_date && st.daily_latest_file) {
    handleAppDailyEodAutoDownload({
      auto_download: true,
      ist_date: st.last_daily_eod_date,
      filename: st.daily_latest_file.filename
    });
  }
}

async function toggleAppDailyAutoDownload() {
  try {
    const next = !_appDailyAutoDownloadEnabled;
    const res = await api('/backup/config', 'POST', {
      daily_auto_download_enabled: next,
      actor_name: S.pos?.name || 'App Admin'
    });
    updateAppBackupUI({ ...(res.config || {}), daily_auto_download_enabled: next });
    toast(next ? '🌙 Daily Auto-Download: ON' : '⏸️ Daily Auto-Download: OFF', 'ok');
    loadAppBackups();
  } catch (e) {
    toast(e.message, 'err');
  }
}

async function saveAppAwsExpiryDate() {
  try {
    const val = document.getElementById('app-aws-expiry-date')?.value || '';
    const res = await api('/backup/config', 'POST', {
      aws_free_tier_end_date: val,
      actor_name: S.pos?.name || 'App Admin'
    });
    toast('✅ AWS expiry date saved!', 'ok');
    loadAppBackups();
    if (res?.config?.aws_expiry_status?.alert_level === 'critical') {
      toast('🚨 Pre-expiry backup triggered!', 'ok');
    }
  } catch (e) {
    toast(e.message, 'err');
  }
}

async function appRunDailyEodNow() {
  try {
    toast('🌙 Building Daily Master Project ZIP...', 'info');
    const res = await api('/backup/daily-eod', 'POST', {
      actor_name: S.pos?.name || 'App Admin'
    });
    const mb = ((res.size_bytes || 0) / (1024 * 1024)).toFixed(1);
    toast(`🌙 Daily Master ZIP ready (${mb} MB)`, 'ok');
    loadAppBackups();
  } catch (e) {
    toast(e.message, 'err');
  }
}

async function appDownloadDailyLatest() {
  toast('⬇️ Downloading Daily Master ZIP...', 'info');
  const ok = await triggerAppBlobDownload(`${API}/backup/download-daily-latest`, 'Townside_Cafe_MASTER_FULL_latest.zip');
  if (!ok) openExternal(`${API}/backup/download-daily-latest`);
}

async function appDownloadMasterZip() {
  toast('📦 Preparing Full Master ZIP (all code, apps, DB & media)...', 'info');
  const today = new Date().toISOString().slice(0, 10);
  const ok = await triggerAppBlobDownload(`${API}/backup/download-master-zip`, `Townside_Cafe_MASTER_FULL_${today}.zip`);
  if (!ok) toast('❌ Master ZIP download failed — verify login session', 'er');
}

async function appCopyAiHandoffPrompt() {
  try {
    const data = await api('/backup/ai-handoff-prompt');
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(data.content);
      toast('🤖 AI Handoff Prompt copied!', 'ok');
    } else {
      prompt('Copy AI Handoff Prompt:', (data.content || '').slice(0, 3000));
    }
  } catch (e) {
    toast(e.message, 'err');
  }
}

async function loadAppBackupStatus() {
  try {
    const st = await api('/backup/status');
    updateAppBackupUI(st);
  } catch (_) { }
}

async function loadAppBackups() {
  const box = document.getElementById('app-backups-list');
  if (box) box.innerHTML = '<div style="text-align:center;color:var(--text2);padding:16px;font-size:12px;">Loading live backups...</div>';
  try {
    const [bRes, st] = await Promise.all([
      api('/backup'),
      api('/backup/status').catch(() => null)
    ]);
    if (st) updateAppBackupUI(st);
    const files = bRes.files || [];
    if (!box) return;
    if (!files.length) {
      box.innerHTML = '<div style="text-align:center;color:var(--text2);padding:20px;font-size:12px;">No backups yet. Tap Live Backup Now above.</div>';
      return;
    }
    box.innerHTML = files.slice(0, 20).map(f => {
      const dt = (f.created_at || '').slice(0, 19).replace('T', ' ');
      const kb = Math.round((f.size_bytes || 0) / 1024);
      const trig = f.trigger_type === 'auto_update' ? '🔄 Auto' : (f.trigger_type === 'app_admin' ? '📱 App' : (f.trigger_type === 'pos_admin' ? '🖥️ POS' : '💾 Manual'));
      return `
        <div class="admin-menu-row" style="margin:0 0 8px;flex-direction:column;align-items:stretch;gap:8px;">
          <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;">
            <div style="min-width:0;flex:1;">
              <div style="font-size:12px;font-weight:800;color:#fff;word-break:break-all;">${escHtml(f.filename)}</div>
              <div style="font-size:10px;color:var(--text2);margin-top:2px;">${dt} · ${kb} KB · <b style="color:var(--gold);">${escHtml(trig)}</b>${f.note ? ' · ' + escHtml(f.note) : ''}</div>
            </div>
          </div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            <button class="btn secondary sm" style="flex:1;" onclick="appVerifyBackup('${esc(f.filename)}')">✓ Verify</button>
            <button class="btn secondary sm" style="flex:1;" onclick="appDownloadBackupFile('${esc(f.filename)}')">⬇️ Download</button>
            <button class="btn danger sm" onclick="appRestoreBackup('${esc(f.filename)}')">♻️ Restore</button>
          </div>
        </div>
      `;
    }).join('');
  } catch (e) {
    if (box) box.innerHTML = `<div style="color:#f87171;padding:12px;font-size:12px;">Error: ${escHtml(e.message)}</div>`;
  }
}

async function toggleAppAutoBackup() {
  try {
    const next = !_appAutoBackupEnabled;
    const res = await api('/backup/config', 'POST', {
      live_backup_on_update: next,
      actor_name: S.pos?.name || 'App Admin'
    });
    updateAppBackupUI({ ...(res.config || {}), live_backup_on_update: next });
    toast(next ? '🔄 Auto-Backup on Updates: ON' : '⏸️ Auto-Backup: OFF', 'ok');
    loadAppBackups();
  } catch (e) {
    toast(e.message, 'err');
  }
}

async function appCreateLiveBackup() {
  try {
    toast('⏳ Creating live backup...', 'info');
    const res = await api('/backup', 'POST', {
      trigger: 'app_admin',
      actor_name: S.pos?.name || 'App Admin',
      note: 'Live backup from Mobile App Admin'
    });
    toast(`✅ Live backup saved (${Math.round((res.size_bytes || 0) / 1024)} KB)`, 'ok');
    loadAppBackups();
  } catch (e) {
    toast(e.message, 'err');
  }
}

async function appDownloadLiveBackup() {
  const actor = encodeURIComponent(S.pos?.name || 'App Admin');
  await triggerAppBlobDownload(`${API}/backup/download-live?source=app_admin&actor=${actor}`, `townside_live_${Date.now()}.db`);
  setTimeout(() => loadAppBackups(), 1500);
}

async function appDownloadBackupFile(filename) {
  await triggerAppBlobDownload(`${API}/backup/download/${encodeURIComponent(filename)}`, filename);
}

async function appVerifyBackup(filename) {
  try {
    const r = await api(`/backup/verify/${encodeURIComponent(filename)}`);
    if (r.valid) toast(`✅ ${filename} 100% intact!`, 'ok');
    else toast('⚠️ Backup integrity error', 'err');
  } catch (e) {
    toast(e.message, 'err');
  }
}

async function appRestoreBackup(filename) {
  if (!confirm(`Restore database from ${filename}?\nA pre-restore safety snapshot will be saved automatically first.`)) return;
  try {
    const r = await api('/backup/restore', 'POST', {
      filename,
      actor_name: S.pos?.name || 'App Admin'
    });
    toast(`♻️ ${r.message}`, 'ok');
    loadAppBackups();
  } catch (e) {
    toast(e.message, 'err');
  }
}
