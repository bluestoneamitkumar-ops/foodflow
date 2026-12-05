// =====================================================
// TOWNSIDE CAFE — Dual Multi-Tenant WhatsApp Gateway Engine
// Repo 1 (system): Platform Auth, OTP & Passcode Reset
// Repo 2 (cafe:<id>): Per-Cafe Operations (Bills, KOT, Offers, Bot)
// Powered by Baileys Multi-Device Engine
// =====================================================

const path = require('path');
const fs = require('fs');

let makeWASocket, useMultiFileAuthState, DisconnectReason, Browsers, fetchLatestWaWebVersion;
let QRCode;
let cachedWaVersion = null;
let cachedWaVersionAt = 0;

const SYSTEM_AUTH_DIR = path.join(__dirname, 'auth_info_baileys');
const CAFE_AUTH_ROOT = path.join(__dirname, 'auth_info_cafes');

const sessions = new Map();

/**
 * WHATSAPP_DISABLE_AUTO_INIT=1 (or WHATSAPP_DISABLED=1) switches the WhatsApp gateway fully off:
 * no session at start-up, no session on "connect", no session folder opened, no network.
 * Every test server sets it, so `npm test` can never attach to the business's real WhatsApp
 * session (the auth folders live in backend/ and are shared, they are not copied with the temp DB).
 */
function isGatewayDisabled() {
  const on = (v) => /^(1|true|yes|on)$/i.test(String(v || '').trim());
  return on(process.env.WHATSAPP_DISABLE_AUTO_INIT) || on(process.env.WHATSAPP_DISABLED);
}
let globalStatusCallback = null;
let globalIncomingHandler = null;

// Logger (suppress noisy info/debug, surface real errors)
const dummyLogger = {
  level: 'error',
  trace: () => {},
  debug: () => {},
  info: () => {},
  warn: (...args) => console.warn('[Baileys warn]', ...args),
  error: (...args) => console.error('[Baileys error]', ...args),
  child: () => dummyLogger
};

async function ensureBaileysLoaded() {
  if (!makeWASocket) {
    const baileys = require('@whiskeysockets/baileys');
    makeWASocket = baileys.default || baileys;
    useMultiFileAuthState = baileys.useMultiFileAuthState;
    DisconnectReason = baileys.DisconnectReason;
    Browsers = baileys.Browsers;
    fetchLatestWaWebVersion = baileys.fetchLatestWaWebVersion;
  }
  if (!QRCode) {
    QRCode = require('qrcode');
  }
  if (fetchLatestWaWebVersion && (!cachedWaVersion || Date.now() - cachedWaVersionAt > 6 * 3600 * 1000)) {
    try {
      const res = await Promise.race([
        fetchLatestWaWebVersion(),
        new Promise((_, rej) => setTimeout(() => rej(new Error('version fetch timeout')), 3500))
      ]);
      if (res && Array.isArray(res.version)) {
        cachedWaVersion = res.version;
        cachedWaVersionAt = Date.now();
        console.log('🌐 [WA Gateway] Using live WA Web version:', cachedWaVersion.join('.'));
      }
    } catch (verErr) {
      console.warn('⚠️ [WA Gateway] Using bundled WA version fallback:', verErr.message);
    }
  }
}

function formatPhoneJid(rawPhone) {
  if (!rawPhone) return null;
  const str = String(rawPhone).trim();
  if (str.includes('@s.whatsapp.net') || str.includes('@lid')) {
    return str;
  }
  let digits = str.replace(/\D/g, '');
  if (digits.length === 11 && digits.startsWith('0')) {
    digits = '91' + digits.slice(1);
  } else if (digits.length === 10) {
    digits = '91' + digits;
  }
  return `${digits}@s.whatsapp.net`;
}

function formatPairingCodeDisplay(code) {
  const raw = String(code || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  if (raw.length === 8) return `${raw.slice(0, 4)}-${raw.slice(4)}`;
  return raw;
}

function isAuthorizedPhoneForScope(rawPhone, scopeKey, extraAllowedSet) {
  if (!rawPhone) return false;
  const clean = String(rawPhone).replace(/\D/g, '').slice(-10);
  if (!clean || clean.length !== 10) return false;

  if (extraAllowedSet && extraAllowedSet.has(clean)) return true;


  try {
    const dbModule = require('./database');
    const db = dbModule.db || dbModule;

    if (scopeKey === 'system') {
      // Platform OTP sender number: PLATFORM_WHATSAPP_NUMBER, else the first tenant's registered phone.
      const configured = String(process.env.PLATFORM_WHATSAPP_NUMBER || '').replace(/\D/g, '').slice(-10);
      if (configured) return clean === configured;
      const primary = db.prepare("SELECT phone FROM cafes WHERE id = 'townside'").get();
      return !!(primary && String(primary.phone || '').replace(/\D/g, '').slice(-10) === clean);
    }

    const cafeId = scopeKey.startsWith('cafe:') ? scopeKey.slice(5) : 'townside';
    const cafe = db.prepare("SELECT id, phone, status FROM cafes WHERE (id = ? OR slug = ?) AND status = 'active'").get(cafeId, cafeId);
    if (cafe && cafe.phone && cafe.phone.replace(/\D/g, '').slice(-10) === clean) return true;

    const staff = db.prepare("SELECT id, phone FROM staff WHERE cafe_id = ? AND phone LIKE ? AND status = 'active'").get(cafeId, '%' + clean);
    if (staff) return true;

    if (typeof dbModule.getCafeSettings === 'function') {
      const s = dbModule.getCafeSettings(cafeId);
      if (s?.chef_whatsapp && s.chef_whatsapp.replace(/\D/g, '').slice(-10) === clean) return true;
      if (s?.cafe_phone && s.cafe_phone.replace(/\D/g, '').slice(-10) === clean) return true;
    }
  } catch (err) {
    console.warn(`⚠️ [WA Security:${scopeKey}] Database check error:`, err.message);
  }
  return false;
}

function createGatewaySession(scopeKey, authDir) {
  let sock = null;
  let status = 'disconnected';
  let isPairing = false;
  let pairingTimeout = null;
  let lastQR = null;
  let lastQRDataUrl = null;
  let lastPairingCode = null;
  let pairingCodePhone = null;
  let isPairingCodePending = false;
  const authorizedPairingPhones = new Set();
  let connectedPhone = null;
  let connectedName = null;
  let reconnectAttempts = 0;
  const sentBotMessageIds = new Set();

  const isSystem = scopeKey === 'system';
  const cafeId = isSystem ? null : (scopeKey.startsWith('cafe:') ? scopeKey.slice(5) : scopeKey);

  function ensureAuthDir() {
    if (!fs.existsSync(authDir)) {
      fs.mkdirSync(authDir, { recursive: true });
    }
  }

  function getStatus() {
    return {
      scope: isSystem ? 'system' : 'cafe',
      cafeId,
      status,
      connected: status === 'connected',
      pairing: status === 'pairing' || isPairing,
      phone: connectedPhone,
      name: connectedName,
      qr: lastQRDataUrl,
      pairingCode: lastPairingCode,
      pairingPhone: pairingCodePhone,
      hasAuth: fs.existsSync(path.join(authDir, 'creds.json'))
    };
  }

  function notifyStatusChange(extraData = {}) {
    const payload = Object.assign({}, getStatus(), extraData);
    if (typeof globalStatusCallback === 'function') {
      try {
        globalStatusCallback(payload);
      } catch (_) {}
    }
  }

  function setPairingState(val) {
    isPairing = !!val;
    if (pairingTimeout) {
      clearTimeout(pairingTimeout);
      pairingTimeout = null;
    }
    if (isPairing) {
      status = 'pairing';
      notifyStatusChange();
      pairingTimeout = setTimeout(() => {
        if (status === 'pairing') {
          console.warn(`⚠️ [${scopeKey}] WhatsApp pairing timed out after 35s. Reverting to disconnected...`);
          isPairing = false;
          status = 'disconnected';
          notifyStatusChange();
        }
      }, 35000);
    }
  }

  async function init(resetAttempts = true) {
    if (isGatewayDisabled()) {
      status = 'disabled';
      notifyStatusChange();
      return false;
    }
    if (resetAttempts) reconnectAttempts = 0;
    try {
      await ensureBaileysLoaded();
    } catch (err) {
      status = 'error';
      console.warn(`⚠️ [${scopeKey}] WhatsApp Gateway packages loading:`, err.message);
      notifyStatusChange();
      return false;
    }

    ensureAuthDir();
    status = 'connecting';
    notifyStatusChange();

    try {
      if (sock) {
        try {
          sock.ev.removeAllListeners();
          if (sock.ws) sock.ws.close();
        } catch (_) {}
        sock = null;
      }

      const { state, saveCreds } = await useMultiFileAuthState(authDir);

      sock = makeWASocket({
        auth: state,
        ...(cachedWaVersion ? { version: cachedWaVersion } : {}),
        printQRInTerminal: false,
        logger: dummyLogger,
        browser: Browsers ? Browsers.ubuntu('Chrome') : ['Ubuntu', 'Chrome', '22.0.4'],
        countryCode: 'IN',
        qrTimeout: 90000,
        syncFullHistory: false,
        connectTimeoutMs: 60000,
        defaultQueryTimeoutMs: 60000
      });

      sock.ev.on('creds.update', async () => {
        try {
          await saveCreds();
        } catch (err) {
          console.warn(`⚠️ [${scopeKey}] saveCreds error:`, err.message);
        }
        if (!isPairingCodePending && (status === 'qr_ready' || lastQR)) {
          setPairingState(true);
        }
      });

      sock.ev.on('connection.update', async (update) => {
        const { connection, lastDisconnect, qr, isNewLogin } = update;

        if (qr) {
          lastQR = qr;
          status = 'qr_ready';
          isPairing = false;
          if (pairingTimeout) clearTimeout(pairingTimeout);
          try {
            lastQRDataUrl = await QRCode.toDataURL(qr, { margin: 2, scale: 6 });
          } catch (_) {
            lastQRDataUrl = null;
          }
          notifyStatusChange();
        }

        if (isNewLogin) {
          isPairingCodePending = false;
          setPairingState(true);
        }

        if (connection === 'close') {
          const statusCode = lastDisconnect?.error?.output?.statusCode;
          const isRestartRequired = statusCode === DisconnectReason?.restartRequired || statusCode === 515;
          const isLoggedOut = statusCode === DisconnectReason?.loggedOut || statusCode === 401;

          console.log(`🔌 [${scopeKey}] Connection closed (code=${statusCode}, pairing=${isPairing}, restart=${isRestartRequired})`);

          if (isPairing || isRestartRequired) {
            isPairingCodePending = false;
            setPairingState(true);
            setTimeout(() => {
              init(false).catch(e => console.warn(`[${scopeKey}] Pairing reconnect error:`, e.message));
            }, 250);
            return;
          }

          status = 'disconnected';
          isPairing = false;
          isPairingCodePending = false;
          if (pairingTimeout) clearTimeout(pairingTimeout);
          lastQR = null;
          lastQRDataUrl = null;
          lastPairingCode = null;
          pairingCodePhone = null;
          connectedPhone = null;
          connectedName = null;
          notifyStatusChange();

          if (isLoggedOut) {
            try { fs.rmSync(authDir, { recursive: true, force: true }); } catch (_) {}
            setTimeout(() => {
              init(true).catch(e => console.warn(`[${scopeKey}] Re-init error:`, e.message));
            }, 1500);
            return;
          }

          if (reconnectAttempts < 5) {
            reconnectAttempts++;
            const delayMs = Math.min(10000, reconnectAttempts * 2000);
            setTimeout(() => init(false), delayMs);
          }
        } else if (connection === 'open') {
          const userJid = sock.user?.id || '';
          connectedPhone = userJid.split(':')[0] || userJid.split('@')[0];
          connectedName = sock.user?.name || (isSystem ? 'Platform Auth' : 'Cafe WhatsApp');
          const cleanConnected = (connectedPhone || '').replace(/\D/g, '').slice(-10);

          const isAuthorized = isAuthorizedPhoneForScope(cleanConnected, scopeKey, authorizedPairingPhones);
          if (!isAuthorized) {
            console.warn(`🚫 [${scopeKey}] UNAUTHORIZED DEVICE REJECTED: +${connectedPhone}`);
            try {
              sock.ev.removeAllListeners();
              if (sock.ws) sock.ws.close();
              sock.logout().catch(() => {});
            } catch (_) {}
            sock = null;
            try { fs.rmSync(authDir, { recursive: true, force: true }); } catch (_) {}

            status = 'unauthorized_scan';
            isPairing = false;
            isPairingCodePending = false;
            if (pairingTimeout) clearTimeout(pairingTimeout);
            lastQR = null;
            lastQRDataUrl = null;
            lastPairingCode = null;
            pairingCodePhone = null;
            connectedPhone = null;
            connectedName = null;

            notifyStatusChange({
              unauthorized: true,
              rejectedPhone: cleanConnected,
              message: `⛔ Unauthorized WhatsApp Device (+91 ${cleanConnected})! Yeh number is portal/cafe ke liye authorized nahi hai.`
            });

            setTimeout(() => {
              init(true).catch(e => console.warn(`[${scopeKey}] QR re-init error:`, e.message));
            }, 2500);
            return;
          }

          status = 'connected';
          isPairing = false;
          isPairingCodePending = false;
          if (pairingTimeout) clearTimeout(pairingTimeout);
          reconnectAttempts = 0;
          lastQR = null;
          lastQRDataUrl = null;
          lastPairingCode = null;
          pairingCodePhone = null;

          console.log(`✅ [${scopeKey}] WhatsApp CONNECTED as +${connectedPhone} (${connectedName})`);
          notifyStatusChange();
        }
      });

      sock.ev.on('messages.upsert', async ({ messages }) => {
        try {
          for (const m of messages) {
            if (!m.message) continue;
            if (m.key?.id && sentBotMessageIds.has(m.key.id)) continue;

            const remoteJid = m.key.remoteJid;
            if (!remoteJid || remoteJid.includes('@g.us') || remoteJid.includes('status@broadcast') || remoteJid.includes('@newsletter')) continue;

            if (m.key.fromMe) {
              const cleanConnected = (connectedPhone || '').replace(/\D/g, '').slice(-10);
              const myLid = (sock?.user?.lid || '').replace(/\D/g, '');
              const isSelf = (cleanConnected && remoteJid.includes(cleanConnected)) ||
                             (myLid && remoteJid.includes(myLid)) ||
                             (sock?.user?.id && remoteJid.split('@')[0] === sock.user.id.split(':')[0]);
              if (!isSelf) continue;
            }

            const actualMsg = m.message.ephemeralMessage?.message || m.message.viewOnceMessage?.message || m.message;
            const text = (
              actualMsg.conversation ||
              actualMsg.extendedTextMessage?.text ||
              actualMsg.imageMessage?.caption ||
              actualMsg.buttonsResponseMessage?.selectedButtonId ||
              actualMsg.listResponseMessage?.singleSelectReply?.selectedRowId ||
              ''
            ).trim();

            if (!text) continue;

            const senderPhone = remoteJid.split('@')[0].replace(/[^0-9]/g, '');
            const senderName = m.pushName || (m.key.fromMe ? 'Owner (Self Test)' : 'Valued Guest');

            // Only route incoming customer bot messages when coming through a cafe ops gateway
            // (or system gateway acting as fallback for primary 'townside' cafe)
            if (typeof globalIncomingHandler === 'function') {
              const targetCafeId = isSystem ? 'townside' : cafeId;
              // If primary townside has its own dedicated ops session connected, let that session handle bot messages to avoid duplicate replies
              if (isSystem) {
                const dedicatedTownside = sessions.get('cafe:townside');
                if (dedicatedTownside && dedicatedTownside.isConnected()) continue;
              }
              await globalIncomingHandler({
                scope: scopeKey,
                cafeId: targetCafeId,
                phone: senderPhone,
                jid: remoteJid,
                name: senderName,
                text,
                rawMessage: m
              });
            }
          }
        } catch (upsertErr) {
          console.warn(`⚠️ [${scopeKey}] messages.upsert error:`, upsertErr.message);
        }
      });

      return true;
    } catch (err) {
      status = 'disconnected';
      console.error(`[${scopeKey}] WhatsApp init error:`, err);
      notifyStatusChange();
      return false;
    }
  }

  async function requestPairingCode(rawPhone, forceAuthorize = false) {
    if (status === 'connected' && sock) {
      throw new Error('WhatsApp is already connected! Disconnect first if you want to link another number.');
    }

    let digits = String(rawPhone || '').replace(/\D/g, '');
    if (digits.length === 11 && digits.startsWith('0')) {
      digits = '91' + digits.slice(1);
    } else if (digits.length === 10) {
      digits = '91' + digits;
    }
    if (digits.length < 11 || digits.length > 15) {
      throw new Error('Kripya valid 10-digit WhatsApp mobile number enter karein (e.g. 7696639192).');
    }

    const last10 = digits.slice(-10);
    if (forceAuthorize) {
      authorizedPairingPhones.add(last10);
    } else if (!isAuthorizedPhoneForScope(last10, scopeKey, authorizedPairingPhones)) {
      throw new Error(`Number +91 ${last10} is ${isSystem ? 'platform' : 'cafe'} ke liye authorized nahi hai!`);
    }

    // Always open a clean fresh socket before requesting a pairing code
    try {
      if (sock) {
        sock.ev.removeAllListeners();
        if (sock.ws) sock.ws.close();
        sock = null;
      }
      fs.rmSync(authDir, { recursive: true, force: true });
    } catch (_) {}

    lastQR = null;
    lastQRDataUrl = null;
    lastPairingCode = null;
    pairingCodePhone = null;
    isPairing = false;
    isPairingCodePending = true;

    await init(true);

    const waitStart = Date.now();
    while (Date.now() - waitStart < 15000) {
      if (sock && sock.ws?.isOpen && (status === 'qr_ready' || lastQR)) {
        break;
      }
      await new Promise(r => setTimeout(r, 200));
    }

    if (!sock || !sock.ws?.isOpen) {
      isPairingCodePending = false;
      throw new Error('WhatsApp socket ready nahi ho paya. 2 second baad dobara try karein.');
    }

    isPairingCodePending = true;
    await new Promise(r => setTimeout(r, 400));
    const rawCode = await sock.requestPairingCode(digits);
    const formattedCode = formatPairingCodeDisplay(rawCode);
    lastPairingCode = formattedCode;
    pairingCodePhone = last10;
    status = 'qr_ready';
    notifyStatusChange({ pairingCode: formattedCode, pairingPhone: last10 });
    console.log(`🔑 [${scopeKey}] Generated 8-digit Pairing Key ${formattedCode} for +${digits}`);
    return {
      success: true,
      code: rawCode,
      formattedCode,
      phone: digits,
      last10,
      scope: isSystem ? 'system' : 'cafe',
      cafeId
    };
  }

  async function sendText(toPhone, messageText) {
    // Wait briefly if socket is currently connecting/reconnecting
    if (status !== 'connected' || !sock) {
      for (let i = 0; i < 18 && (status === 'connecting' || status === 'pairing'); i++) {
        await new Promise(r => setTimeout(r, 250));
        if (status === 'connected' && sock) break;
      }
    }
    if (status !== 'connected' || !sock) {
      throw new Error(isSystem
        ? 'Platform System Auth WhatsApp disconnected hai.'
        : 'Cafe WhatsApp disconnected hai! Pehle Admin Panel → WhatsApp Gateway me apna WhatsApp link karein.');
    }
    const cleanText = (messageText || '').toString().trim();
    if (!cleanText) return { success: false, error: 'Empty message text blocked' };
    let jid = formatPhoneJid(toPhone);
    if (!jid) throw new Error('Invalid destination phone number');

    // If sending to own connected number, prefer normalized user JID
    const targetLast10 = String(toPhone || '').replace(/\D/g, '').slice(-10);
    const selfLast10 = String(connectedPhone || '').replace(/\D/g, '').slice(-10);
    if (targetLast10 && selfLast10 && targetLast10 === selfLast10) {
      jid = `91${selfLast10}@s.whatsapp.net`;
    }

    let result;
    try {
      result = await sock.sendMessage(jid, { text: cleanText });
    } catch (sendErr) {
      console.warn(`⚠️ [${scopeKey}] sendText transient error (${sendErr.message}), retrying once...`);
      await new Promise(r => setTimeout(r, 1500));
      for (let i = 0; i < 12 && (status !== 'connected' || !sock); i++) {
        await new Promise(r => setTimeout(r, 250));
      }
      if (status !== 'connected' || !sock) throw sendErr;
      result = await sock.sendMessage(jid, { text: cleanText });
    }

    if (result?.key?.id) {
      sentBotMessageIds.add(result.key.id);
      if (sentBotMessageIds.size > 1000) {
        const first = sentBotMessageIds.values().next().value;
        sentBotMessageIds.delete(first);
      }
    }
    return { success: true, messageId: result?.key?.id, jid };
  }

  async function sendImage(toPhone, imageBufferOrPath, caption = '') {
    if (status !== 'connected' || !sock) {
      throw new Error('Cafe WhatsApp is not connected. Please link your WhatsApp in Admin Panel.');
    }
    const jid = formatPhoneJid(toPhone);
    if (!jid) throw new Error('Invalid destination phone number');
    const imageBuffer = typeof imageBufferOrPath === 'string' ? fs.readFileSync(imageBufferOrPath) : imageBufferOrPath;
    const result = await sock.sendMessage(jid, {
      image: imageBuffer,
      caption: caption || undefined,
      mimetype: 'image/png'
    });
    return { success: true, messageId: result?.key?.id, jid };
  }

  async function sendDocument(toPhone, docBuffer, fileName, caption = '', mimetype = 'application/pdf') {
    if (status !== 'connected' || !sock) {
      throw new Error('Cafe WhatsApp is not connected. Please link your WhatsApp in Admin Panel.');
    }
    const jid = formatPhoneJid(toPhone);
    if (!jid) throw new Error('Invalid destination phone number');
    const buffer = typeof docBuffer === 'string' ? fs.readFileSync(docBuffer) : docBuffer;
    const result = await sock.sendMessage(jid, {
      document: buffer,
      mimetype,
      fileName: fileName || 'document.pdf',
      caption: caption || undefined
    });
    return { success: true, messageId: result?.key?.id, jid };
  }

  async function logout() {
    isPairing = false;
    isPairingCodePending = false;
    if (pairingTimeout) clearTimeout(pairingTimeout);
    try {
      if (sock) await sock.logout();
    } catch (_) {}
    try {
      fs.rmSync(authDir, { recursive: true, force: true });
    } catch (_) {}
    sock = null;
    status = 'disconnected';
    lastQR = null;
    lastQRDataUrl = null;
    lastPairingCode = null;
    pairingCodePhone = null;
    connectedPhone = null;
    connectedName = null;
    notifyStatusChange();
    return { success: true, scope: isSystem ? 'system' : 'cafe', cafeId };
  }

  return {
    scopeKey,
    isConnected: () => status === 'connected' && !!sock,
    init,
    getStatus,
    requestPairingCode,
    logout,
    sendText,
    sendImage,
    sendDocument
  };
}

function sanitizeCafeId(cafeId) {
  return String(cafeId || 'townside').replace(/[^a-zA-Z0-9_-]/g, '_');
}

function getSystemGateway() {
  if (!sessions.has('system')) {
    sessions.set('system', createGatewaySession('system', SYSTEM_AUTH_DIR));
  }
  return sessions.get('system');
}

function getCafeGateway(cafeId = 'townside') {
  const safeId = sanitizeCafeId(cafeId || 'townside');
  const key = `cafe:${safeId}`;
  if (!sessions.has(key)) {
    const dir = path.join(CAFE_AUTH_ROOT, safeId);
    sessions.set(key, createGatewaySession(key, dir));
  }
  return sessions.get(key);
}

/**
 * Resolve which gateway sends customer/kitchen operations for a cafe:
 * - Always prefers that cafe's own dedicated WhatsApp session.
 * - For primary 'townside' cafe ONLY, falls back to Platform System WhatsApp if no dedicated Townside Ops session is linked.
 * - Other cafes NEVER fall back to System WhatsApp — they strictly use their own WhatsApp!
 */
function resolveOpsGateway(cafeId = 'townside') {
  const safeId = sanitizeCafeId(cafeId || 'townside');
  const cafeGw = getCafeGateway(safeId);
  if (cafeGw.isConnected()) return { gw: cafeGw, usingFallback: false };
  if (safeId === 'townside') {
    const sysGw = getSystemGateway();
    if (sysGw.isConnected()) return { gw: sysGw, usingFallback: true };
  }
  return { gw: cafeGw, usingFallback: false };
}

function getCafeOpsStatus(cafeId = 'townside') {
  const safeId = sanitizeCafeId(cafeId || 'townside');
  const cafeGw = getCafeGateway(safeId);
  const st = cafeGw.getStatus();
  if (st.connected) {
    return Object.assign({}, st, { usingFallback: false, mode: 'cafe' });
  }
  if (safeId === 'townside') {
    const sysSt = getSystemGateway().getStatus();
    if (sysSt.connected) {
      return Object.assign({}, sysSt, {
        scope: 'cafe',
        cafeId: 'townside',
        usingFallback: true,
        mode: 'system_fallback',
        dedicatedStatus: st
      });
    }
  }
  return Object.assign({}, st, { usingFallback: false, mode: 'cafe' });
}

function getScopedGateway(scope = 'cafe', cafeId = 'townside') {
  return scope === 'system' ? getSystemGateway() : getCafeGateway(cafeId);
}

async function initAllSavedGateways(onStatusChange = null, onIncomingMessage = null) {
  if (onStatusChange) globalStatusCallback = onStatusChange;
  if (onIncomingMessage) globalIncomingHandler = onIncomingMessage;

  if (isGatewayDisabled()) {
    console.log('[WA Gateway] Disabled by WHATSAPP_DISABLE_AUTO_INIT / WHATSAPP_DISABLED: no WhatsApp session started.');
    return false;
  }

  // 1. Always initialize System Auth Gateway
  await getSystemGateway().init(true);

  // 2. Auto-restore any per-cafe gateways that already have saved credentials
  try {
    if (fs.existsSync(CAFE_AUTH_ROOT)) {
      const dirs = fs.readdirSync(CAFE_AUTH_ROOT, { withFileTypes: true });
      for (const d of dirs) {
        if (!d.isDirectory()) continue;
        const credsPath = path.join(CAFE_AUTH_ROOT, d.name, 'creds.json');
        if (fs.existsSync(credsPath)) {
          console.log(`🔄 [WA Gateway] Auto-restoring Cafe Operations session: ${d.name}`);
          await getCafeGateway(d.name).init(true);
        }
      }
    }
  } catch (err) {
    console.warn('⚠️ [WA Gateway] Auto-restore cafe sessions warning:', err.message);
  }
  return true;
}

// Legacy + Scoped API exports
async function initWhatsAppGateway(onStatusChange = null, resetAttempts = true) {
  if (onStatusChange) globalStatusCallback = onStatusChange;
  return getSystemGateway().init(resetAttempts);
}

function setIncomingMessageHandler(fn) {
  globalIncomingHandler = fn;
}

function isAuthorizedGatewayPhone(rawPhone, cafeId = null) {
  const scopeKey = cafeId ? `cafe:${sanitizeCafeId(cafeId)}` : 'system';
  return isAuthorizedPhoneForScope(rawPhone, scopeKey, null);
}

module.exports = {
  isGatewayDisabled,
  // Multi-session / Dual-repo APIs
  getSystemGateway,
  getCafeGateway,
  resolveOpsGateway,
  getCafeOpsStatus,
  getScopedGateway,
  initAllSavedGateways,
  sendCafeTextMessage: (cafeId, to, msg) => resolveOpsGateway(cafeId).gw.sendText(to, msg),
  sendCafeImageMessage: (cafeId, to, img, cap) => resolveOpsGateway(cafeId).gw.sendImage(to, img, cap),
  sendCafeDocumentMessage: (cafeId, to, doc, fn, cap, mime) => resolveOpsGateway(cafeId).gw.sendDocument(to, doc, fn, cap, mime),
  isCafeOpsConnected: (cafeId) => resolveOpsGateway(cafeId).gw.isConnected(),

  // Backward-compatible System Auth Gateway APIs (used by auth_routes.js)
  initWhatsAppGateway,
  getWhatsAppStatus: () => getSystemGateway().getStatus(),
  requestPairingCodeForPhone: (rawPhone, forceAuth = false) => getSystemGateway().requestPairingCode(rawPhone, forceAuth),
  logoutWhatsApp: () => getSystemGateway().logout(),
  sendTextMessage: (toPhone, msg) => getSystemGateway().sendText(toPhone, msg),
  sendImageMessage: (toPhone, img, cap) => getSystemGateway().sendImage(toPhone, img, cap),
  sendDocumentMessage: (toPhone, doc, fn, cap, mime) => getSystemGateway().sendDocument(toPhone, doc, fn, cap, mime),
  isAuthorizedGatewayPhone,
  formatPhoneJid,
  setIncomingMessageHandler
};
