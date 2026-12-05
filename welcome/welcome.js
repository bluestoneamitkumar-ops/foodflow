// =====================================================
// TOWNSIDE CAFE — Welcome & Auth Controller
// Real WhatsApp OTP Verification & QR First Pairing
// =====================================================

const API_ORIGIN = (() => {
  if (typeof window === 'undefined' || !window.location) return 'http://localhost:5000';
  if (window.location.protocol === 'file:') return 'http://localhost:5000';
  const port = window.location.port;
  if (port === '5500' || port === '5501' || port === '3000' || port === '8080') {
    return `${window.location.protocol}//${window.location.hostname || 'localhost'}:5000`;
  }
  return (window.location.origin && window.location.origin.startsWith('http')) ? window.location.origin : 'http://localhost:5000';
})();
const API = API_ORIGIN + '/api';
let currentPhone = '';
let currentRejectedPhone = '';
let resendTimer = null;
let resendSeconds = 45;
let ws = null;

document.addEventListener('DOMContentLoaded', () => {
  loadCafeSettings();
  initAmbientParticles();
  checkGatewayStatus();
  checkExistingSession();
  setupOTPInputs();
  connectStatusWebSocket();
});

// 1. Ambient Gold & Emerald Particle Animation
function initAmbientParticles() {
  const canvas = document.getElementById('ambient-particles');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');

  let width = (canvas.width = window.innerWidth);
  let height = (canvas.height = window.innerHeight);

  window.addEventListener('resize', () => {
    width = canvas.width = window.innerWidth;
    height = canvas.height = window.innerHeight;
  });

  const particles = [];
  const particleCount = Math.min(50, Math.floor(width / 25));

  for (let i = 0; i < particleCount; i++) {
    particles.push({
      x: Math.random() * width,
      y: Math.random() * height,
      size: Math.random() * 2.5 + 0.5,
      speedX: (Math.random() - 0.5) * 0.4,
      speedY: -Math.random() * 0.5 - 0.1,
      color: Math.random() > 0.4 ? 'rgba(245, 200, 66, ' : 'rgba(34, 197, 94, ',
      alpha: Math.random() * 0.6 + 0.2,
      pulseSpeed: Math.random() * 0.02 + 0.01
    });
  }

  function animate() {
    ctx.clearRect(0, 0, width, height);

    for (let p of particles) {
      p.x += p.speedX;
      p.y += p.speedY;
      p.alpha += Math.sin(Date.now() * 0.002) * p.pulseSpeed;

      if (p.y < 0) p.y = height;
      if (p.x < 0) p.x = width;
      if (p.x > width) p.x = 0;

      const currentAlpha = Math.max(0.1, Math.min(0.8, p.alpha));
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
      ctx.fillStyle = p.color + currentAlpha + ')';
      ctx.shadowBlur = 8;
      ctx.shadowColor = p.color + '0.5)';
      ctx.fill();
    }

    requestAnimationFrame(animate);
  }

  animate();
}

let welcomeGatewayPollTimer = null;

function stopWelcomePairingPoll() {
  if (welcomeGatewayPollTimer) {
    clearInterval(welcomeGatewayPollTimer);
    welcomeGatewayPollTimer = null;
  }
}

function startWelcomePairingPoll() {
  stopWelcomePairingPoll();
  welcomeGatewayPollTimer = setInterval(() => {
    const modal = document.getElementById('auth-modal');
    if (!modal || !modal.classList.contains('active')) {
      stopWelcomePairingPoll();
      return;
    }
    checkGatewayStatus();
  }, 3000);
}

function updateGatewayPillsUI(connected) {
  const textEl = document.getElementById('wa-gateway-text');
  const pillEl = document.getElementById('wa-gateway-indicator');
  const mobileTextEl = document.getElementById('mobile-wa-gateway-text');
  const mobilePillEl = document.getElementById('mobile-wa-gateway-indicator');

  const applyPillStyle = (el) => {
    if (!el) return;
    if (connected) {
      el.classList.remove('disconnected');
      el.style.background = 'rgba(34, 197, 94, 0.15)';
      el.style.borderColor = 'rgba(34, 197, 94, 0.4)';
      el.style.color = '#4ade80';
    } else {
      el.classList.add('disconnected');
      el.style.background = 'rgba(245, 200, 66, 0.15)';
      el.style.borderColor = 'rgba(245, 200, 66, 0.4)';
      el.style.color = '#fde68a';
    }
  };

  if (connected) {
    if (textEl) textEl.innerHTML = `<span class="hide-on-laptop">24x7 WhatsApp Active</span><span class="show-on-laptop">WhatsApp Active</span>`;
    if (mobileTextEl) mobileTextEl.textContent = '24x7 WhatsApp Active';
  } else {
    // Visitors don't need an internal "gateway offline" status: hide the pill until WhatsApp is live.
    if (textEl) textEl.textContent = '';
    if (mobileTextEl) mobileTextEl.textContent = '';
  }
  applyPillStyle(pillEl);
  applyPillStyle(mobilePillEl);
  [pillEl, mobilePillEl].forEach((el) => { if (el) el.style.display = connected ? '' : 'none'; });
}

// Re-check gateway status immediately when switching back from WhatsApp app on mobile
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    const modal = document.getElementById('auth-modal');
    if (modal && modal.classList.contains('active')) {
      checkGatewayStatus();
    }
  }
});

// 2. Gateway Status Check
async function checkGatewayStatus() {
  const textEl = document.getElementById('wa-gateway-text');
  const mobileTextEl = document.getElementById('mobile-wa-gateway-text');

  try {
    const res = await fetch(`${API}/auth/gateway-status`);
    const data = await res.json();

    if (data.connected) {
      updateGatewayPillsUI(true);
      stopWelcomePairingPoll();
      showPhoneInputState(data.phone);
    } else {
      updateGatewayPillsUI(false);
      showQRState(data.qr, data.pairingCode);
    }
  } catch (err) {
    if (textEl) textEl.textContent = '● Gateway Standby';
    if (mobileTextEl) mobileTextEl.textContent = '● Gateway Standby';
  }
}

// 3. Check Existing Logged-in Session
async function checkExistingSession() {
  const token = localStorage.getItem('townside_token');
  if (!token) return;

  try {
    const res = await fetch(`${API}/auth/session`, {
      headers: { 'Authorization': `Bearer ${token}` }
    });
    const data = await res.json();
    if (data.valid && data.user) {
      // User is already authenticated! Show 1-click continue
      const heroBtns = document.querySelector('.hero-cta-group');
      if (heroBtns && !heroBtns.querySelector('.hero-continue-btn')) {
        const directBtn = document.createElement('a');
        directBtn.href = '/admin/';
        directBtn.className = 'btn-gold hero-continue-btn';
        directBtn.style.cssText = 'font-size:1.02rem; padding:13px 28px; animation: ctaGlowPulse 2.4s ease-in-out infinite;';
        directBtn.innerHTML = `👑 Continue as ${data.user.name} ➔`;
        heroBtns.prepend(directBtn);
      }
    }
  } catch (_) { }
}

// 4. Modal Open & Close
function openAuthModal() {
  const modal = document.getElementById('auth-modal');
  if (!modal) return;
  modal.classList.add('active');
  clearAuthMsg();
  checkGatewayStatus().then(() => {
    const qrBox = document.getElementById('auth-wa-qr-box');
    if (qrBox && qrBox.style.display !== 'none') startWelcomePairingPoll();
  });
}

function closeAuthModal() {
  const modal = document.getElementById('auth-modal');
  if (modal) modal.classList.remove('active');
  stopWelcomePairingPoll();
  clearAuthMsg();
}

// Close on backdrop click
document.addEventListener('click', (e) => {
  const modal = document.getElementById('auth-modal');
  if (e.target === modal) closeAuthModal();
});

// Close on Escape key
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeAuthModal();
});

// 5. Switch Tabs
function switchAuthTab(tab) {
  const btns = {
    wa: document.getElementById('tab-btn-wa'),
    pin: document.getElementById('tab-btn-pin'),
    email: document.getElementById('tab-btn-email'),
    signup: document.getElementById('tab-btn-signup')
  };
  const panels = {
    wa: document.getElementById('auth-panel-wa'),
    pin: document.getElementById('auth-panel-pin'),
    email: document.getElementById('auth-panel-email'),
    signup: document.getElementById('auth-panel-signup')
  };

  clearAuthMsg();
  Object.entries(btns).forEach(([k, el]) => { if (el) el.classList.toggle('active', k === tab); });
  Object.entries(panels).forEach(([k, el]) => { if (el) el.style.display = k === tab ? 'block' : 'none'; });

  if (tab === 'pin') document.getElementById('auth-input-passcode')?.focus();
  if (tab === 'email') document.getElementById('saas-login-email')?.focus();
  if (tab === 'signup') document.getElementById('reg-cafe-name')?.focus();
}

async function handleSaasEmailLogin(e) {
  if (e) e.preventDefault();
  const email = document.getElementById('saas-login-email')?.value.trim();
  const password = document.getElementById('saas-login-password')?.value;
  const btn = document.getElementById('btn-saas-email-login');
  if (btn) { btn.disabled = true; btn.textContent = 'Signing in...'; }
  try {
    const res = await fetch(`${API}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password })
    });
    const data = await res.json();
    if (!res.ok || !data.token) throw new Error(data.error || 'Login failed');
    localStorage.setItem('townside_token', data.token);
    localStorage.setItem('townside_user', JSON.stringify(data.user));
    if (data.cafe) localStorage.setItem('townside_active_cafe', JSON.stringify(data.cafe));
    window.location.href = '/admin/';
  } catch (err) {
    showAuthMsg('❌ ' + err.message, 'error');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '🔓 Sign In with Email'; }
  }
}
window.handleSaasEmailLogin = handleSaasEmailLogin;

async function handleSaasRegister(e) {
  if (e) e.preventDefault();
  const [country_code, currency_code, currency_symbol, timezone, tax_system, tax_rate] = (document.getElementById('reg-country')?.value || 'IN|INR|₹|Asia/Kolkata|GST|5').split('|');
  const btn = document.getElementById('btn-saas-register');
  if (btn) { btn.disabled = true; btn.textContent = 'Provisioning Workspace...'; }
  try {
    const res = await fetch(`${API}/auth/register-restaurant`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        restaurant_name: document.getElementById('reg-cafe-name')?.value,
        owner_name: document.getElementById('reg-owner-name')?.value,
        email: document.getElementById('reg-email')?.value,
        phone: document.getElementById('reg-phone')?.value,
        password: document.getElementById('reg-password')?.value,
        country_code, currency_code, currency_symbol, timezone, tax_system, tax_rate: Number(tax_rate)
      })
    });
    const data = await res.json();
    if (!res.ok || !data.token) throw new Error(data.error || 'Registration failed');
    localStorage.setItem('townside_token', data.token);
    localStorage.setItem('townside_user', JSON.stringify(data.user));
    if (data.cafe) localStorage.setItem('townside_active_cafe', JSON.stringify(data.cafe));
    showAuthMsg(`🎉 Workspace created! Launching ${data.cafe?.name || 'POS'}...`, 'success');
    setTimeout(() => { window.location.href = '/admin/'; }, 600);
  } catch (err) {
    showAuthMsg('❌ ' + err.message, 'error');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '🚀 Start 14-Day Free Trial & Launch POS'; }
  }
}
window.handleSaasRegister = handleSaasRegister;

// 6. UI State Handlers for WhatsApp
function showQRState(qrDataUrl, pairingCode = null) {
  const qrBox = document.getElementById('auth-wa-qr-box');
  const phoneBox = document.getElementById('auth-wa-phone-box');
  const otpBox = document.getElementById('auth-wa-otp-box');
  const qrImg = document.getElementById('auth-qr-img');
  const keyResultBox = document.getElementById('welcome-pair-code-result');
  const keyValEl = document.getElementById('welcome-pair-code-value');

  if (phoneBox) phoneBox.style.display = 'none';
  if (otpBox) otpBox.style.display = 'none';
  if (qrBox) qrBox.style.display = 'block';

  if (pairingCode && keyResultBox && keyValEl) {
    keyResultBox.style.display = 'block';
    keyValEl.textContent = pairingCode;
  }

  const offNote = document.getElementById('auth-wa-offline-note');
  if (qrDataUrl && qrImg) {
    qrImg.src = qrDataUrl;
    if (offNote) offNote.style.display = 'none';
  } else {
    // Linking the WhatsApp sender is a Super Admin task: no broken QR, a clear note instead.
    if (qrBox) qrBox.style.display = 'none';
    if (offNote) offNote.style.display = 'block';
    if (qrImg) qrImg.removeAttribute('src');
  }
}

function showPhoneInputState(connectedPhone) {
  const qrBox = document.getElementById('auth-wa-qr-box');
  const phoneBox = document.getElementById('auth-wa-phone-box');
  const otpBox = document.getElementById('auth-wa-otp-box');
  const activePhoneEl = document.getElementById('auth-active-phone');
  const inputPhone = document.getElementById('auth-input-phone');

  if (qrBox) qrBox.style.display = 'none';
  if (otpBox) otpBox.style.display = 'none';
  if (phoneBox) phoneBox.style.display = 'block';
  const offNoteOn = document.getElementById('auth-wa-offline-note');
  if (offNoteOn) offNoteOn.style.display = 'none';

  if (activePhoneEl) activePhoneEl.textContent = '24x7 WhatsApp Active';
  if (inputPhone && !inputPhone.value) {
    const cleanPhone = String(connectedPhone || '').replace(/\D/g, '').slice(-10);
    inputPhone.value = cleanPhone.length === 10 ? cleanPhone : '';
    inputPhone.placeholder = 'Enter 10-digit Mobile Number';
  }
}

// 7. Request WhatsApp OTP
async function requestWhatsAppOTP(e) {
  if (e && e.preventDefault) e.preventDefault();
  clearAuthMsg();

  const phoneInput = document.getElementById('auth-input-phone');
  const submitBtn = document.getElementById('btn-send-otp');
  const rawPhone = (phoneInput?.value || '').trim();
  const clean = rawPhone.replace(/\D/g, '').slice(-10);

  if (clean.length !== 10) {
    showAuthMsg('Kripya 10-digit mobile number enter karein.', 'error');
    return;
  }

  currentPhone = clean;
  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.innerHTML = '⏳ Delivering OTP to WhatsApp...';
  }

  try {
    const res = await fetch(`${API}/auth/send-whatsapp-otp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone: clean })
    });
    const data = await res.json();

    if (data.success) {
      showAuthMsg(`✅ ${data.message}`, 'success');
      showOTPVerificationState(clean);
      startResendCountdown();
    } else if (data.not_registered) {
      showAuthMsg(data.error, 'error');
    } else if (data.needQR) {
      showAuthMsg(data.error, 'warning');
      showQRState();
    } else {
      showAuthMsg(data.error || 'OTP send nahi ho paya.', 'error');
    }
  } catch (err) {
    showAuthMsg('Server connect karne mein samasya aayi: ' + err.message, 'error');
  } finally {
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.innerHTML = '📲 Send WhatsApp OTP';
    }
  }
}

function showOTPVerificationState(phone) {
  startOTPExpiryCountdown('welcome-otp-expiry-val', 'welcome-otp-expiry-box', 'btn-verify-otp');
  const phoneBox = document.getElementById('auth-wa-phone-box');
  const otpBox = document.getElementById('auth-wa-otp-box');
  const targetPhoneEl = document.getElementById('otp-target-phone');

  if (phoneBox) phoneBox.style.display = 'none';
  if (otpBox) otpBox.style.display = 'block';
  if (targetPhoneEl) targetPhoneEl.textContent = `+91 ${phone}`;

  // Focus first OTP box
  const firstBox = document.querySelector('.otp-box[data-idx="0"]');
  if (firstBox) {
    firstBox.value = '';
    firstBox.focus();
  }
  document.querySelectorAll('.otp-box').forEach(b => b.value = '');
}

function changePhoneNumber() {
  const phoneBox = document.getElementById('auth-wa-phone-box');
  const otpBox = document.getElementById('auth-wa-otp-box');
  if (otpBox) otpBox.style.display = 'none';
  if (phoneBox) phoneBox.style.display = 'block';
  clearAuthMsg();
  if (resendTimer) clearInterval(resendTimer);
}

function startResendCountdown() {
  if (resendTimer) clearInterval(resendTimer);
  resendSeconds = 45;
  const btn = document.getElementById('btn-resend-otp');
  const countdownEl = document.getElementById('resend-countdown');

  if (btn) btn.disabled = true;

  resendTimer = setInterval(() => {
    resendSeconds--;
    if (countdownEl) countdownEl.textContent = `${resendSeconds}s`;
    if (resendSeconds <= 0) {
      clearInterval(resendTimer);
      if (btn) {
        btn.disabled = false;
        btn.innerHTML = '🔄 Resend OTP';
      }
    }
  }, 1000);
}

function resendWhatsAppOTP() {
  if (resendSeconds > 0) return;
  requestWhatsAppOTP();
}

// 8. Setup 6-digit OTP Input Behavior
function setupOTPInputs() {
  const boxes = document.querySelectorAll('.otp-box');
  boxes.forEach((box, idx) => {
    box.addEventListener('input', (e) => {
      const val = e.target.value.replace(/\D/g, '');
      e.target.value = val ? val[0] : '';
      if (val && idx < boxes.length - 1) {
        boxes[idx + 1].focus();
      }
      // If all 6 digits entered, auto verify
      const fullOtp = Array.from(boxes).map(b => b.value).join('');
      if (fullOtp.length === 6) {
        verifyWhatsAppOTP();
      }
    });

    box.addEventListener('keydown', (e) => {
      if (e.key === 'Backspace' && !box.value && idx > 0) {
        boxes[idx - 1].focus();
      }
    });

    box.addEventListener('paste', (e) => {
      e.preventDefault();
      const pasted = (e.clipboardData || window.clipboardData).getData('text').replace(/\D/g, '').slice(0, 6);
      if (!pasted) return;
      pasted.split('').forEach((char, i) => {
        if (boxes[i]) boxes[i].value = char;
      });
      if (boxes[Math.min(pasted.length, boxes.length - 1)]) {
        boxes[Math.min(pasted.length, boxes.length - 1)].focus();
      }
      if (pasted.length === 6) {
        verifyWhatsAppOTP();
      }
    });
  });
}

// 9. Verify WhatsApp OTP
async function verifyWhatsAppOTP(e) {
  if (e && e.preventDefault) e.preventDefault();
  clearAuthMsg();

  const boxes = document.querySelectorAll('.otp-box');
  const otp = Array.from(boxes).map(b => b.value).join('').trim();

  if (otp.length !== 6) {
    showAuthMsg('Kripya pura 6-digit OTP enter karein.', 'error');
    return;
  }

  const submitBtn = document.getElementById('btn-verify-otp');
  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.innerHTML = '⏳ Verifying code...';
  }

  try {
    const res = await fetch(`${API}/auth/verify-whatsapp-otp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone: currentPhone, otp })
    });
    const data = await res.json();

    if (data.success && data.token) {
      playSuccessSound();
      showAuthMsg(`🎉 Identity Verified! Welcome ${data.user.name}. Redirecting...`, 'success');

      // Save token in localStorage
      localStorage.setItem('townside_token', data.token);
      localStorage.setItem('townside_user', JSON.stringify(data.user));
      if (data.cafe) {
        localStorage.setItem('townside_active_cafe', JSON.stringify(data.cafe));
      }

      setTimeout(() => {
        window.location.href = '/admin/';
      }, 900);
    } else {
      showAuthMsg(data.error || 'Galat OTP hai. Kripya check karke dobara enter karein.', 'error');
      boxes.forEach(b => b.value = '');
      if (boxes[0]) boxes[0].focus();
    }
  } catch (err) {
    showAuthMsg('Verification error: ' + err.message, 'error');
  } finally {
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.innerHTML = '🚀 Verify OTP &amp; Enter Dashboard';
    }
  }
}

// 10. Verify Master Passcode
async function verifyMasterPasscode(e) {
  if (e && e.preventDefault) e.preventDefault();
  clearAuthMsg();

  const phoneInput = document.getElementById('auth-input-phone-pin');
  const pinInput = document.getElementById('auth-input-passcode');
  const phone = (phoneInput?.value || '').replace(/\D/g, '').slice(-10);
  const passcode = (pinInput?.value || '').trim();
  const submitBtn = document.getElementById('btn-verify-passcode');

  if (!phone || phone.length !== 10) {
    showAuthMsg('Kripya registered 10-digit owner WhatsApp mobile number enter karein.', 'error');
    if (phoneInput) phoneInput.focus();
    return;
  }
  if (!passcode) {
    showAuthMsg('Kripya secret Master Passcode enter karein.', 'error');
    if (pinInput) pinInput.focus();
    return;
  }

  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.innerHTML = '⏳ Verifying Passcode...';
  }

  try {
    const res = await fetch(`${API}/auth/verify-master-passcode`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone, passcode })
    });
    const data = await res.json();

    if (data.success && data.token) {
      playSuccessSound();
      showAuthMsg(`🎉 Passcode Accepted! Welcome ${data.user.name}. Redirecting...`, 'success');

      localStorage.setItem('townside_token', data.token);
      localStorage.setItem('townside_user', JSON.stringify(data.user));
      if (data.cafe) {
        localStorage.setItem('townside_active_cafe', JSON.stringify(data.cafe));
      }

      setTimeout(() => {
        window.location.href = '/admin/';
      }, 700);
    } else if (data.not_registered) {
      showAuthMsg(data.error, 'error');
    } else {
      showAuthMsg(data.error || 'Galat Master Passcode! Kripya sahi passcode daalein.', 'error');
    }
  } catch (err) {
    showAuthMsg('Passcode verification error: ' + err.message, 'error');
  } finally {
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.innerHTML = '🔓 Unlock &amp; Sign In';
    }
  }
}
window.verifyMasterPasscode = verifyMasterPasscode;

// Lead capture & registration request logic in welcome.js
function openLeadCaptureModal(phone = '', customReason = '') {
  const modal = document.getElementById('lead-capture-modal');
  if (!modal) return;
  const pInp = document.getElementById('lead-phone');
  if (pInp && phone) pInp.value = phone.replace(/\D/g, '').slice(-10);
  currentRejectedPhone = (phone || '').replace(/\D/g, '').slice(-10);

  const subEl = document.getElementById('lead-modal-subtitle');
  if (subEl) {
    if (customReason) {
      subEl.innerHTML = customReason;
    } else if (phone) {
      subEl.innerHTML = `Mobile number <b>+91 ${currentRejectedPhone}</b> abhi registered nahi hai. Bina portal owner permission ke access allow nahi hai. Kripya niche details fill karke request drop karein.`;
    } else {
      subEl.innerHTML = `Yeh portal protected hai. Bina registered account ya portal owner (Amit Kumar) ki permission ke login allow nahi hai. Access pane ke liye phone &amp; email drop karein.`;
    }
  }

  const msgEl = document.getElementById('lead-modal-msg');
  if (msgEl) msgEl.style.display = 'none';

  const btn = document.getElementById('btn-submit-lead');
  if (btn) {
    btn.style.display = 'flex';
    btn.disabled = false;
    btn.innerHTML = '<span>📩</span> Drop Registration Request (Send WhatsApp &amp; Email Alert)';
  }

  modal.style.display = 'flex';
  const cName = document.getElementById('lead-cafe-name');
  if (cName) setTimeout(() => cName.focus(), 80);
}
window.openLeadCaptureModal = openLeadCaptureModal;

function closeLeadCaptureModal() {
  const modal = document.getElementById('lead-capture-modal');
  if (modal) modal.style.display = 'none';
}
window.closeLeadCaptureModal = closeLeadCaptureModal;

async function submitLeadInquiry(e) {
  if (e && e.preventDefault) e.preventDefault();
  const cafe_name = document.getElementById('lead-cafe-name')?.value?.trim();
  const owner_name = document.getElementById('lead-owner-name')?.value?.trim();
  const phone = document.getElementById('lead-phone')?.value?.trim();
  const email = document.getElementById('lead-email')?.value?.trim();
  const city = document.getElementById('lead-city')?.value?.trim();
  const food_type = document.getElementById('lead-concept')?.value;
  const message = document.getElementById('lead-notes')?.value?.trim();
  const btn = document.getElementById('btn-submit-lead');
  const msgEl = document.getElementById('lead-modal-msg');

  const cleanPhone = (phone || '').replace(/\D/g, '').slice(-10);

  if (!cafe_name || !cleanPhone || cleanPhone.length !== 10) {
    if (msgEl) {
      msgEl.style.display = 'block';
      msgEl.style.background = 'rgba(239,68,68,0.2)';
      msgEl.style.color = '#f87171';
      msgEl.textContent = 'Cafe Name aur 10-digit WhatsApp number required hain.';
    }
    return;
  }

  if (!email || !email.includes('@')) {
    if (msgEl) {
      msgEl.style.display = 'block';
      msgEl.style.background = 'rgba(239,68,68,0.2)';
      msgEl.style.color = '#f87171';
      msgEl.textContent = 'Kripya valid Email Address enter karein (confirmation alert ke liye).';
    }
    return;
  }

  if (btn) {
    btn.disabled = true;
    btn.innerHTML = '⏳ Submitting & Dispatching Alerts...';
  }

  try {
    const res = await fetch(`${API}/auth/submit-lead`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cafe_name, owner_name, phone: cleanPhone, email, city, food_type, message })
    });
    const data = await res.json();

    if (data.success) {
      if (msgEl) {
        msgEl.style.display = 'block';
        msgEl.style.background = 'rgba(34,197,94,0.18)';
        msgEl.style.border = '1px solid rgba(34,197,94,0.45)';
        msgEl.style.color = '#4ade80';
        msgEl.innerHTML = `
          <div style="font-size:1.4rem; margin-bottom:4px">🎉</div>
          <div style="font-weight:900; font-size:1.02rem; color:#4ade80; margin-bottom:4px">Aapki Registration Request Drop Ho Gayi Hai!</div>
          <div style="font-size:0.8rem; color:#e2e8f0; line-height:1.55">
            Platform Owner <b>Amit Kumar</b> aapki details verify karenge.<br>
            Aapke WhatsApp (<b>+91 ${cleanPhone}</b>) aur Email (<b>${escapeHtml(email)}</b>) par confirmation message send kar diya gaya hai!
          </div>
          <div style="margin-top:12px; display:flex; gap:10px; justify-content:center; flex-wrap:wrap">
            <a href="https://wa.me/917696639192?text=Hello%20Amit%20Kumar,%20I%20have%20submitted%20my%20cafe%20(${encodeURIComponent(cafe_name)})%20registration%20request." target="_blank" style="background:#22c55e; color:#000; padding:7px 14px; border-radius:6px; font-weight:800; font-size:0.78rem; text-decoration:none; display:inline-flex; align-items:center; gap:4px">
              <span>💬 Direct WhatsApp Owner</span>
            </a>
            <a href="mailto:info@townsidecafe.in?subject=Cafe%20Registration%20Request%20-%20${encodeURIComponent(cafe_name)}" style="background:#3b82f6; color:#fff; padding:7px 14px; border-radius:6px; font-weight:800; font-size:0.78rem; text-decoration:none; display:inline-flex; align-items:center; gap:4px">
              <span>✉️ Direct Email Support</span>
            </a>
          </div>
        `;
      }
      playSuccessSound();
      if (btn) btn.style.display = 'none';
    } else {
      if (msgEl) {
        msgEl.style.display = 'block';
        msgEl.style.background = 'rgba(239,68,68,0.2)';
        msgEl.style.color = '#f87171';
        msgEl.textContent = data.error || 'Request submit nahi ho payi.';
      }
      if (btn) {
        btn.disabled = false;
        btn.innerHTML = '<span>📩</span> Drop Registration Request (Send WhatsApp &amp; Email Alert)';
      }
    }
  } catch (err) {
    if (msgEl) {
      msgEl.style.display = 'block';
      msgEl.style.background = 'rgba(239,68,68,0.2)';
      msgEl.style.color = '#f87171';
      msgEl.textContent = 'Server connection error: ' + err.message;
    }
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = '<span>📩</span> Drop Registration Request (Send WhatsApp &amp; Email Alert)';
    }
  }
}
window.submitLeadInquiry = submitLeadInquiry;

// 11. WebSocket Connection for Instant QR / Status Updates
function connectStatusWebSocket() {
  const token = localStorage.getItem('townside_token') || '';
  if (!token) return; // Auth WS connects only when session token is active
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const wsUrl = `${protocol}//${window.location.host}/ws?token=${encodeURIComponent(token)}`;

  try {
    ws = new WebSocket(wsUrl);
    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data);
        if (msg.type === 'whatsapp_gateway_status') {
          handleLiveGatewayUpdate(msg.payload);
        }
      } catch (_) { }
    };
    ws.onclose = () => {
      setTimeout(connectStatusWebSocket, 5000);
    };
  } catch (_) { }
}

function handleLiveGatewayUpdate(payload) {
  if (!payload) return;

  if (payload.unauthorized) {
    const unauthAlert = document.getElementById('auth-unauth-alert');
    const unauthDesc = document.getElementById('auth-unauth-desc');
    const rejected = payload.rejectedPhone || '';
    currentRejectedPhone = rejected;

    if (unauthAlert) {
      unauthAlert.style.display = 'block';
      if (unauthDesc) {
        unauthDesc.innerHTML = `Mobile number <b>+91 ${rejected}</b> hamare portal par registered nahi hai.<br>Authorized Townside Cafe staff/owner hi WhatsApp gateway link kar sakte hain.`;
      }
    }
    showAuthMsg(`⛔ Unauthorized WhatsApp Device (+91 ${rejected})! Sirf registered cafe owner ya authorized staff hi WhatsApp link kar sakte hain.`, 'error');
    return;
  }

  if (payload.connected) {
    updateGatewayPillsUI(true);
    stopWelcomePairingPoll();
    showPhoneInputState(payload.phone);
    showAuthMsg('🟢 WhatsApp linked successfully! Tap "Send WhatsApp OTP" below to login.', 'success');
  } else if (payload.qr || payload.pairingCode) {
    updateGatewayPillsUI(false);
    showQRState(payload.qr, payload.pairingCode);
  }
}

// Utility Helpers
function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
window.escapeHtml = escapeHtml;

function showAuthMsg(msg, type = 'info') {
  const box = document.getElementById('auth-msg-box');
  if (!box) return;
  box.textContent = msg;
  box.style.display = 'block';

  if (type === 'error') {
    box.style.background = 'rgba(239, 68, 68, 0.18)';
    box.style.border = '1px solid rgba(239, 68, 68, 0.45)';
    box.style.color = '#f87171';
  } else if (type === 'success') {
    box.style.background = 'rgba(34, 197, 94, 0.18)';
    box.style.border = '1px solid rgba(34, 197, 94, 0.45)';
    box.style.color = '#4ade80';
  } else if (type === 'warning') {
    box.style.background = 'rgba(245, 200, 66, 0.18)';
    box.style.border = '1px solid rgba(245, 200, 66, 0.45)';
    box.style.color = '#fde68a';
  }
}

function clearAuthMsg() {
  const box = document.getElementById('auth-msg-box');
  if (box) {
    box.textContent = '';
    box.style.display = 'none';
  }
}

function playSuccessSound() {
  try {
    const audio = document.getElementById('audio-success');
    if (audio) {
      audio.currentTime = 0;
      audio.play().catch(() => { });
    }
  } catch (_) { }
}

// Dynamic Cafe Settings Loader (Multi-Cafe SaaS / White-label Support)
async function loadCafeSettings() {
  try {
    const res = await fetch(`${API}/public/cafe-info`);
    if (!res.ok) return;
    const s = await res.json();
    if (!s) return;

    // 1. Cafe Name
    const cafeName = s.cafe_name || 'Townside Cafe';
    document.querySelectorAll('.dynamic-cafe-name').forEach(el => {
      el.textContent = cafeName;
    });

    // 2. Tagline
    if (s.cafe_tagline) {
      document.querySelectorAll('.dynamic-cafe-tagline').forEach(el => {
        el.textContent = s.cafe_tagline;
      });
    }

    // 3. Food Category Badge (Pure Veg vs Veg & Non-Veg)
    const foodType = s.cafe_food_type || '100% Pure Vegetarian';
    document.querySelectorAll('.dynamic-food-badge').forEach(el => {
      el.innerHTML = foodType.includes('Pure Veg') ? `🌱 ${foodType}` : `🍽️ ${foodType}`;
    });

    // 4. Address & Phone & Email
    if (s.cafe_address) {
      document.querySelectorAll('.dynamic-cafe-address').forEach(el => {
        el.textContent = s.cafe_address;
      });
    }
    if (s.cafe_phone) {
      const clean = s.cafe_phone.replace(/\D/g, '').slice(-10);
      document.querySelectorAll('.dynamic-cafe-phone').forEach(el => {
        el.textContent = '+91 ' + clean;
      });
    }
    if (s.cafe_email) {
      document.querySelectorAll('.dynamic-cafe-email').forEach(el => {
        el.textContent = s.cafe_email;
      });
    }

    // 5. Logo
    if (s.cafe_logo) {
      document.querySelectorAll('.brand-logo-ring img, .footer-brand img').forEach(img => {
        img.src = s.cafe_logo;
      });
    }
  } catch (err) {
    console.warn('Failed to dynamically load cafe settings:', err);
  }
}

// Mobile Navigation Drawer Toggle
function toggleMobileNav() {
  const drawer = document.getElementById('mobile-nav-drawer');
  const btn = document.getElementById('mobile-menu-btn');
  if (!drawer) return;
  const isActive = drawer.classList.contains('active');
  if (isActive) {
    drawer.classList.remove('active');
    if (btn) btn.textContent = '☰';
  } else {
    drawer.classList.add('active');
    if (btn) btn.textContent = '✕';
  }
}

function closeMobileNav() {
  const drawer = document.getElementById('mobile-nav-drawer');
  const btn = document.getElementById('mobile-menu-btn');
  if (drawer) drawer.classList.remove('active');
  if (btn) btn.textContent = '☰';
}

function copyPairingKey(valId, btnEl) {
  const el = document.getElementById(valId);
  const code = (el?.textContent || '').replace(/\s+/g, '').trim();
  if (!code || code.includes('-')) return;
  const done = () => {
    if (!btnEl) return;
    const orig = btnEl.textContent;
    btnEl.textContent = '✓ Copied!';
    setTimeout(() => { btnEl.textContent = orig; }, 1800);
  };
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(code).then(done).catch(() => {});
  } else {
    const ta = document.createElement('textarea');
    ta.value = code;
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); done(); } catch (_) {}
    ta.remove();
  }
}
window.copyPairingKey = copyPairingKey;

function toggleWelcomePairingKeyBox() {
  const box = document.getElementById('welcome-pairing-key-box');
  if (!box) return;
  const open = box.style.display === 'none';
  box.style.display = open ? 'block' : 'none';
  if (open) {
    const inp = document.getElementById('welcome-pair-phone-input');
    inp?.focus();
  }
}

async function requestWelcomeWhatsAppPairingKey() {
  const inp = document.getElementById('welcome-pair-phone-input');
  const btn = document.getElementById('welcome-get-key-btn');
  const resBox = document.getElementById('welcome-pair-code-result');
  const valEl = document.getElementById('welcome-pair-code-value');
  const clean = (inp?.value || '').replace(/\D/g, '').slice(-10);
  if (clean.length !== 10) {
    if (typeof showAuthMsg === 'function') showAuthMsg('⚠️ Valid 10-digit registered mobile number enter karein.', 'error');
    return;
  }
  if (btn) { btn.disabled = true; btn.textContent = 'Generating...'; }
  try {
    const res = await fetch(`${API}/whatsapp-gateway/pairing-code`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone: clean })
    });
    const d = await res.json();
    if (!res.ok || !d.success) throw new Error(d.error || 'Key generate failed');
    if (resBox) resBox.style.display = 'block';
    if (valEl) valEl.textContent = d.formattedCode || d.code;
    startWelcomePairingPoll();
    if (typeof showAuthMsg === 'function') showAuthMsg(`🔑 Key Ready: ${d.formattedCode || d.code}. Apne WhatsApp me enter karein!`, 'success');
  } catch (err) {
    if (typeof showAuthMsg === 'function') showAuthMsg('❌ ' + err.message, 'error');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = 'Get Key'; }
  }
}

// Close mobile drawer on resize or outside click
window.addEventListener('resize', () => {
  if (window.innerWidth > 1080) closeMobileNav();
});

document.addEventListener('click', (e) => {
  const drawer = document.getElementById('mobile-nav-drawer');
  const btn = document.getElementById('mobile-menu-btn');
  if (!drawer || !drawer.classList.contains('active')) return;
  if (!drawer.contains(e.target) && btn && !btn.contains(e.target)) {
    closeMobileNav();
  }
});


// ==========================================
// MULTI-CAFE SAAS & FRANCHISE ENGINE
// ==========================================
let currentCafesList = [];
let activeCafe = null;

async function loadCafesList() {
  try {
    const res = await fetch(`${API}/cafes`);
    if (!res.ok) return;
    const cafes = await res.json();
    if (!Array.isArray(cafes) || cafes.length === 0) return;

    currentCafesList = cafes;

    // Check if fresh session (after logout or fresh landing)
    const urlParams = new URLSearchParams(window.location.search);
    const isFresh = urlParams.get('fresh') === 'true';

    let saved = null;
    if (!isFresh) {
      const rawCafe = localStorage.getItem('townside_active_cafe');
      if (rawCafe) {
        try {
          saved = JSON.parse(rawCafe);
        } catch (_) {
          saved = { id: rawCafe, slug: rawCafe };
        }
      }
    } else {
      try {
        localStorage.removeItem('townside_active_cafe');
        localStorage.removeItem('townside_user');
        localStorage.removeItem('townside_token');
        sessionStorage.clear();
      } catch (_) { }
    }

    const matched = saved
      ? cafes.find(c => (typeof saved === 'string' ? (c.id === saved || c.slug === saved) : (c.id === saved.id || c.slug === saved.slug)))
      : null;
    if (matched) {
      applyActiveCafe(matched);
    } else {
      if (saved) localStorage.removeItem('townside_active_cafe');
      if (cafes.length > 0) applyActiveCafe(cafes[0]);
    }
    renderCafeDropdownList();
  } catch (err) {
    console.error('Failed to load multi-cafe list:', err);
  }
}

function renderCafeDropdownList() {
  const container = document.getElementById('cafe-options-list');
  if (!container) return;

  container.innerHTML = currentCafesList.map(c => {
    const isSelected = activeCafe && activeCafe.id === c.id;
    const isVeg = (c.food_type || '').includes('Pure Veg') && !(c.food_type || '').includes('Non-Veg');
    const badgeIcon = isVeg ? '🌱 Pure Veg' : '🍗 Multi-Cuisine';
    return `
      <div onclick="selectCafeStore('${c.id}')" style="display:flex; justify-content:space-between; align-items:center; padding:9px 12px; border-radius:8px; cursor:pointer; background:${isSelected ? 'rgba(245,200,66,0.18)' : 'rgba(255,255,255,0.03)'}; border:1px solid ${isSelected ? 'var(--gold)' : 'transparent'}; margin-bottom:5px; transition:all 0.15s ease">
        <div>
          <div style="font-size:0.86rem; font-weight:700; color:${isSelected ? 'var(--gold-light)' : 'var(--cream)'}">${escapeHtml(c.name)}</div>
          <div style="font-size:0.72rem; color:var(--text-muted); margin-top:2px">${escapeHtml(c.city || c.address || 'Smart Cloud Portal')}</div>
        </div>
        <span style="font-size:0.68rem; padding:3px 8px; border-radius:12px; background:rgba(0,0,0,0.4); border:1px solid ${isVeg ? '#22c55e' : '#f59e0b'}; color:${isVeg ? '#4ade80' : '#fbbf24'}; font-weight:700">${badgeIcon}</span>
      </div>
    `;
  }).join('');
}

function selectCafeStore(cafeId) {
  const found = currentCafesList.find(c => c.id === cafeId || c.slug === cafeId);
  if (!found) return;

  applyActiveCafe(found);
  renderCafeDropdownList();
  toggleCafeDropdown(false);
  playSuccessSound();
}

function applyActiveCafe(c) {
  if (!c) return;
  activeCafe = c;
  localStorage.setItem('townside_active_cafe', JSON.stringify(c));

  // 1. Update header button
  const headerBtnName = document.getElementById('header-cafe-name');
  if (headerBtnName) headerBtnName.textContent = c.name;

  // 2. Dynamic brand names across hero, header, footer
  document.querySelectorAll('.dynamic-cafe-name').forEach(el => {
    el.textContent = c.name;
  });

  // 3. Dynamic taglines
  if (c.tagline) {
    document.querySelectorAll('.dynamic-cafe-tagline').forEach(el => {
      el.textContent = c.tagline;
    });
  }

  // 4. Dynamic food badge (Pure Veg vs Multi-Cuisine)
  if (c.food_type) {
    const isVegOnly = c.food_type.includes('Pure Veg') && !c.food_type.includes('Non-Veg');
    document.querySelectorAll('.dynamic-food-badge').forEach(el => {
      el.innerHTML = isVegOnly ? `🌱 ${c.food_type}` : `🍽️ ${c.food_type}`;
      el.style.borderColor = isVegOnly ? '#22c55e' : 'var(--border-gold)';
      el.style.color = isVegOnly ? '#4ade80' : 'var(--gold-light)';
    });
  }

  // 5. Dynamic Phone
  if (c.phone) {
    document.querySelectorAll('.dynamic-cafe-phone').forEach(el => {
      el.textContent = `+91 ${c.phone}`;
      if (el.tagName === 'A') el.href = `tel:+91${c.phone}`;
    });
    const hotline = document.getElementById('footer-hotline');
    if (hotline) {
      hotline.textContent = `+91 ${c.phone}`;
      hotline.href = `tel:+91${c.phone}`;
    }
  }

  // 6. Dynamic Address
  if (c.address) {
    document.querySelectorAll('.dynamic-cafe-address').forEach(el => {
      el.textContent = c.address;
    });
  }

  // 7. Dynamic document title
  document.title = `${c.name} — ${c.tagline || 'Sip, Bite, Vibe'} | Smart Cloud POS & Cafe Operating System`;
}

function toggleCafeDropdown(forceState) {
  const menu = document.getElementById('cafe-dropdown-menu');
  if (!menu) return;
  const show = typeof forceState === 'boolean' ? forceState : (menu.style.display === 'none' || !menu.style.display);
  menu.style.display = show ? 'block' : 'none';
}

// Close dropdown on outside click
document.addEventListener('click', (e) => {
  const wrap = document.querySelector('.cafe-store-switcher-wrap');
  const menu = document.getElementById('cafe-dropdown-menu');
  if (!menu || menu.style.display === 'none') return;
  if (wrap && !wrap.contains(e.target)) {
    menu.style.display = 'none';
  }
});

// Make globally accessible
window.loadCafesList = loadCafesList;
window.selectCafeStore = selectCafeStore;
window.toggleCafeDropdown = toggleCafeDropdown;

// Initialize cafes list on page load
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => { if (typeof loadCafesList === 'function') loadCafesList(); });
} else {
  if (typeof loadCafesList === 'function') loadCafesList();
}


// ============================================================
// 🔐 PASSCODE RESET, FORMAT SELECTOR & OTP EXPIRY LOGIC
// ============================================================

let otpExpiryTimer = null;
let otpExpiryRemaining = 300; // 5 minutes (300s)

function startOTPExpiryCountdown(valElId, boxElId, submitBtnId) {
  if (otpExpiryTimer) clearInterval(otpExpiryTimer);
  otpExpiryRemaining = 300;

  const box = document.getElementById(boxElId);
  const val = document.getElementById(valElId);
  const btn = document.getElementById(submitBtnId);

  if (box) box.style.display = 'flex';

  function update() {
    const mins = Math.floor(otpExpiryRemaining / 60).toString().padStart(2, '0');
    const secs = (otpExpiryRemaining % 60).toString().padStart(2, '0');
    if (val) {
      val.textContent = `${mins}:${secs} min`;
      if (otpExpiryRemaining <= 60) {
        val.style.color = '#f87171';
      } else {
        val.style.color = 'var(--gold-light)';
      }
    }

    if (otpExpiryRemaining <= 0) {
      clearInterval(otpExpiryTimer);
      if (val) val.innerHTML = '<span style="color:#ef4444">⚠️ Expired</span>';
      if (btn) btn.disabled = true;
    }
    otpExpiryRemaining--;
  }

  update();
  otpExpiryTimer = setInterval(update, 1000);
}

function togglePasscodeVisibility(inputId, btn) {
  const inp = document.getElementById(inputId);
  if (!inp) return;
  if (inp.type === 'password') {
    inp.type = 'text';
    if (btn) btn.textContent = '🙈 Hide Passcode';
  } else {
    inp.type = 'password';
    if (btn) btn.textContent = '👁️ Show Passcode';
  }
}
window.togglePasscodeVisibility = togglePasscodeVisibility;

function openResetPasscodeModal() {
  const modal = document.getElementById('modal-reset-passcode');
  if (!modal) return;
  const s1 = document.getElementById('reset-step-1');
  const s2 = document.getElementById('reset-step-2');
  const msg = document.getElementById('reset-modal-msg');
  if (s1) s1.style.display = 'block';
  if (s2) s2.style.display = 'none';
  if (msg) msg.style.display = 'none';

  modal.style.display = 'flex';
  const pInp = document.getElementById('reset-input-phone');
  // Auto-fill from login input if already typed
  const fromAuth = document.getElementById('auth-input-phone-pin')?.value || document.getElementById('auth-input-phone')?.value || document.getElementById('admin-input-phone-pin')?.value || document.getElementById('admin-input-phone')?.value;
  if (pInp && fromAuth) pInp.value = fromAuth.replace(/\D/g, '').slice(-10);
  if (pInp) setTimeout(() => pInp.focus(), 80);
}
window.openResetPasscodeModal = openResetPasscodeModal;

function closeResetPasscodeModal() {
  const modal = document.getElementById('modal-reset-passcode');
  if (modal) modal.style.display = 'none';
}
window.closeResetPasscodeModal = closeResetPasscodeModal;

function onPasscodeFormatChange() {
  const sel = document.getElementById('reset-passcode-format')?.value;
  const inp = document.getElementById('reset-input-new-passcode');
  if (!inp) return;
  if (sel === 'num4') {
    inp.placeholder = 'Enter your PIN';
    inp.maxLength = 4;
  } else if (sel === 'num6') {
    inp.placeholder = 'Enter 6-digit PIN (e.g. 240988)';
    inp.maxLength = 6;
  } else if (sel === 'alpha') {
    inp.placeholder = 'Enter Alphanumeric Password (e.g. CafeBoss2026)';
    inp.maxLength = 24;
  } else {
    inp.placeholder = 'Enter Complex Password (e.g. Townside@2026!)';
    inp.maxLength = 32;
  }
}
window.onPasscodeFormatChange = onPasscodeFormatChange;

function autoGenerateSecretPasscode() {
  const sel = document.getElementById('reset-passcode-format')?.value || 'num4';
  const inp = document.getElementById('reset-input-new-passcode');
  if (!inp) return;

  let gen = '';
  if (sel === 'num4') {
    gen = Math.floor(1000 + Math.random() * 9000).toString();
  } else if (sel === 'num6') {
    gen = Math.floor(100000 + Math.random() * 900000).toString();
  } else if (sel === 'alpha') {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
    for (let i = 0; i < 8; i++) gen += chars.charAt(Math.floor(Math.random() * chars.length));
  } else {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
    const specials = '@#$%&*!';
    for (let i = 0; i < 6; i++) gen += chars.charAt(Math.floor(Math.random() * chars.length));
    gen += specials.charAt(Math.floor(Math.random() * specials.length));
    gen += Math.floor(10 + Math.random() * 90);
  }

  inp.type = 'text';
  inp.value = gen;
}
window.autoGenerateSecretPasscode = autoGenerateSecretPasscode;

async function handleRequestPasscodeReset(e) {
  if (e && e.preventDefault) e.preventDefault();
  const phone = document.getElementById('reset-input-phone')?.value?.replace(/\D/g, '').slice(-10);
  const btn = document.getElementById('btn-request-reset');
  const msg = document.getElementById('reset-modal-msg');

  if (!phone || phone.length !== 10) {
    if (msg) {
      msg.style.display = 'block';
      msg.style.background = 'rgba(239,68,68,0.2)';
      msg.style.color = '#f87171';
      msg.textContent = 'Kripya registered 10-digit WhatsApp number enter karein.';
    }
    return;
  }

  if (btn) { btn.disabled = true; btn.innerHTML = '⏳ Bhej rahe hain...'; }

  try {
    const res = await fetch(`${API}/auth/request-passcode-reset`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone })
    });
    const data = await res.json();

    if (data.success) {
      if (msg) {
        msg.style.display = 'block';
        msg.style.background = 'rgba(34,197,94,0.2)';
        msg.style.color = '#4ade80';
        msg.textContent = data.message;
      }
      document.getElementById('reset-step-1').style.display = 'none';
      document.getElementById('reset-step-2').style.display = 'block';
      setTimeout(() => document.getElementById('reset-input-otp')?.focus(), 100);
    } else {
      if (msg) {
        msg.style.display = 'block';
        msg.style.background = 'rgba(239,68,68,0.2)';
        msg.style.color = '#f87171';
        msg.textContent = data.error || 'Reset code nahi bhej paye.';
      }
    }
  } catch (err) {
    if (msg) {
      msg.style.display = 'block';
      msg.style.background = 'rgba(239,68,68,0.2)';
      msg.style.color = '#f87171';
      msg.textContent = 'Server connection error: ' + err.message;
    }
  } finally {
    if (btn) { btn.disabled = false; btn.innerHTML = '📲 Send WhatsApp Verification Code'; }
  }
}
window.handleRequestPasscodeReset = handleRequestPasscodeReset;

async function handleConfirmPasscodeReset(e) {
  if (e && e.preventDefault) e.preventDefault();
  const phone = document.getElementById('reset-input-phone')?.value?.replace(/\D/g, '').slice(-10);
  const otp = document.getElementById('reset-input-otp')?.value?.trim();
  const new_passcode = document.getElementById('reset-input-new-passcode')?.value?.trim();
  const btn = document.getElementById('btn-confirm-reset');
  const msg = document.getElementById('reset-modal-msg');

  if (!otp || !new_passcode) {
    if (msg) {
      msg.style.display = 'block';
      msg.style.background = 'rgba(239,68,68,0.2)';
      msg.style.color = '#f87171';
      msg.textContent = 'Verification code aur naya passcode dono daalein.';
    }
    return;
  }

  if (btn) { btn.disabled = true; btn.innerHTML = '⏳ Updating Passcode...'; }

  try {
    const res = await fetch(`${API}/auth/confirm-passcode-reset`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone, otp, new_passcode })
    });
    const data = await res.json();

    if (data.success) {
      if (msg) {
        msg.style.display = 'block';
        msg.style.background = 'rgba(34,197,94,0.2)';
        msg.style.color = '#4ade80';
        msg.innerHTML = `🎉 <b>${data.message}</b><br>Confirmation aapke WhatsApp par send kar di gayi hai.`;
      }
      if (typeof playSuccessSound === 'function') playSuccessSound();
      if (typeof notify === 'function') notify('🎉 ' + data.message);

      // Pre-fill on login screen
      const pInp1 = document.getElementById('auth-input-phone-pin');
      const pass1 = document.getElementById('auth-input-passcode');
      if (pInp1) pInp1.value = phone;
      if (pass1) pass1.value = new_passcode;

      const pInp2 = document.getElementById('admin-input-phone-pin');
      const pass2 = document.getElementById('admin-input-passcode');
      if (pInp2) pInp2.value = phone;
      if (pass2) pass2.value = new_passcode;

      setTimeout(() => {
        closeResetPasscodeModal();
      }, 1800);
    } else {
      if (msg) {
        msg.style.display = 'block';
        msg.style.background = 'rgba(239,68,68,0.2)';
        msg.style.color = '#f87171';
        msg.textContent = data.error || 'Passcode update nahi ho paya.';
      }
    }
  } catch (err) {
    if (msg) {
      msg.style.display = 'block';
      msg.style.background = 'rgba(239,68,68,0.2)';
      msg.style.color = '#f87171';
      msg.textContent = 'Server connection error: ' + err.message;
    }
  } finally {
    if (btn) { btn.disabled = false; btn.innerHTML = '💾 Update &amp; Save Secret Passcode'; }
  }
}
window.handleConfirmPasscodeReset = handleConfirmPasscodeReset;
