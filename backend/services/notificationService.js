'use strict';

/**
 * Multi-Channel Notification Service (Email + WhatsApp Cloud/Baileys)
 * Works strictly via configured environment credentials; queues auditable
 * records in `notification_logs` when external SMTP/Cloud credentials are absent.
 */

const net = require('net');
const tls = require('tls');
const env = require('../config/env');

function ensureNotificationTable(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS notification_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      cafe_id TEXT NOT NULL DEFAULT 'townside',
      channel TEXT NOT NULL,
      recipient TEXT NOT NULL,
      subject TEXT,
      body_preview TEXT,
      status TEXT NOT NULL DEFAULT 'queued',
      provider TEXT,
      error_message TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_notif_logs_cafe ON notification_logs(cafe_id);
  `);
}

function logNotification(db, { cafeId, channel, recipient, subject, body, status, provider, error }) {
  try {
    ensureNotificationTable(db);
    db.prepare(`
      INSERT INTO notification_logs (cafe_id, channel, recipient, subject, body_preview, status, provider, error_message)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      cafeId || 'townside',
      channel,
      String(recipient || '').slice(0, 180),
      subject ? String(subject).slice(0, 200) : null,
      String(body || '').slice(0, 500),
      status,
      provider || 'local',
      error ? String(error).slice(0, 300) : null
    );
  } catch (_) { }
}

/**
 * Minimal zero-dependency SMTP client for AUTH LOGIN + STARTTLS/TLS.
 * Uses env.smtpHost / smtpPort / smtpUser / smtpPass / smtpFrom.
 */
function sendSmtpMail({ to, subject, text, html }) {
  return new Promise((resolve, reject) => {
    if (!env.smtpHost || !env.smtpUser || !env.smtpPass) {
      return resolve({ sent: false, configured: false, provider: 'not_configured' });
    }

    const host = env.smtpHost;
    const port = Number(env.smtpPort) || 587;
    const fromAddr = env.smtpFrom || env.smtpUser;
    const socket = env.smtpSecure
      ? tls.connect({ host, port, servername: host, timeout: 10000 })
      : net.connect({ host, port, timeout: 10000 });

    let stage = 0;
    let buf = '';

    const writeLine = (line) => socket.write(`${line}\r\n`);
    const cleanup = (err, resObj) => {
      try { socket.destroy(); } catch (_) { }
      if (err) reject(err);
      else resolve(resObj);
    };

    socket.on('timeout', () => cleanup(new Error('SMTP timeout')));
    socket.on('error', (err) => cleanup(err));
    socket.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      const lines = buf.split('\r\n');
      buf = lines.pop() || '';
      for (const line of lines) {
        if (!line || /^\d{3}-/.test(line)) continue;
        const code = parseInt(line.slice(0, 3), 10);
        if (code >= 400) return cleanup(new Error(`SMTP ${line}`));

        if (stage === 0 && code === 220) {
          stage = 1;
          writeLine(`EHLO townside-saas`);
        } else if (stage === 1 && code === 250) {
          stage = 2;
          writeLine('AUTH LOGIN');
        } else if (stage === 2 && code === 334) {
          stage = 3;
          writeLine(Buffer.from(env.smtpUser).toString('base64'));
        } else if (stage === 3 && code === 334) {
          stage = 4;
          writeLine(Buffer.from(env.smtpPass).toString('base64'));
        } else if (stage === 4 && code === 235) {
          stage = 5;
          writeLine(`MAIL FROM:<${fromAddr}>`);
        } else if (stage === 5 && code === 250) {
          stage = 6;
          writeLine(`RCPT TO:<${to}>`);
        } else if (stage === 6 && code === 250) {
          stage = 7;
          writeLine('DATA');
        } else if (stage === 7 && code === 354) {
          stage = 8;
          const bodyContent = html || text || '';
          const msg = [
            `From: <${fromAddr}>`,
            `To: <${to}>`,
            `Subject: ${subject}`,
            `MIME-Version: 1.0`,
            `Content-Type: ${html ? 'text/html' : 'text/plain'}; charset=UTF-8`,
            '',
            bodyContent.replace(/^\./gm, '..'),
            '.'
          ].join('\r\n');
          socket.write(`${msg}\r\n`);
        } else if (stage === 8 && code === 250) {
          stage = 9;
          writeLine('QUIT');
          return cleanup(null, { sent: true, configured: true, provider: 'smtp' });
        }
      }
    });
  });
}

async function sendEmail(db, { cafeId, to, subject, text, html }) {
  if (!to) return { sent: false, error: 'Missing recipient' };
  try {
    const res = await sendSmtpMail({ to, subject, text, html });
    logNotification(db, {
      cafeId,
      channel: 'email',
      recipient: to,
      subject,
      body: text || html,
      status: res.sent ? 'sent' : 'logged_only',
      provider: res.provider
    });
    return res;
  } catch (err) {
    logNotification(db, {
      cafeId,
      channel: 'email',
      recipient: to,
      subject,
      body: text || html,
      status: 'failed',
      provider: 'smtp',
      error: err.message
    });
    return { sent: false, configured: Boolean(env.smtpHost), error: err.message };
  }
}

async function sendWhatsApp(db, waGateway, { cafeId, toPhone, text }) {
  const clean = String(toPhone || '').replace(/\D/g, '');
  if (!clean) return { sent: false, error: 'Missing phone' };

  // Option 1: Official WhatsApp Cloud API if configured
  const cloudToken = (process.env.WHATSAPP_CLOUD_TOKEN || '').trim();
  const cloudPhoneId = (process.env.WHATSAPP_CLOUD_PHONE_ID || '').trim();
  if (cloudToken && cloudPhoneId) {
    try {
      const resp = await fetch(`https://graph.facebook.com/v20.0/${encodeURIComponent(cloudPhoneId)}/messages`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${cloudToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          to: clean,
          type: 'text',
          text: { body: String(text || '').slice(0, 4000) }
        })
      });
      const json = await resp.json();
      const ok = resp.ok && Boolean(json?.messages?.[0]?.id);
      logNotification(db, {
        cafeId,
        channel: 'whatsapp',
        recipient: clean,
        body: text,
        status: ok ? 'sent' : 'failed',
        provider: 'whatsapp_cloud',
        error: ok ? null : JSON.stringify(json)
      });
      return { sent: ok, provider: 'whatsapp_cloud', response: json };
    } catch (err) {
      logNotification(db, { cafeId, channel: 'whatsapp', recipient: clean, body: text, status: 'failed', provider: 'whatsapp_cloud', error: err.message });
    }
  }

  // Option 2: Active Baileys tenant or system gateway
  if (waGateway) {
    try {
      if (typeof waGateway.sendCafeTextMessage === 'function' && waGateway.isCafeOpsConnected?.(cafeId)) {
        await waGateway.sendCafeTextMessage(cafeId, clean, text);
        logNotification(db, { cafeId, channel: 'whatsapp', recipient: clean, body: text, status: 'sent', provider: 'baileys_cafe' });
        return { sent: true, provider: 'baileys_cafe' };
      }
      const sysStatus = waGateway.getWhatsAppStatus?.();
      if (sysStatus?.connected && typeof waGateway.sendTextMessage === 'function') {
        await waGateway.sendTextMessage(clean, text);
        logNotification(db, { cafeId, channel: 'whatsapp', recipient: clean, body: text, status: 'sent', provider: 'baileys_system' });
        return { sent: true, provider: 'baileys_system' };
      }
    } catch (err) {
      logNotification(db, { cafeId, channel: 'whatsapp', recipient: clean, body: text, status: 'failed', provider: 'baileys', error: err.message });
      return { sent: false, error: err.message };
    }
  }

  logNotification(db, { cafeId, channel: 'whatsapp', recipient: clean, body: text, status: 'logged_only', provider: 'not_connected' });
  return { sent: false, configured: false, provider: 'not_connected' };
}

module.exports = {
  ensureNotificationTable,
  sendEmail,
  sendWhatsApp
};
