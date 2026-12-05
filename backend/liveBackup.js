const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync } = require('child_process');

/**
 * Live Auto-Backup, Daily EOD Rotation & AWS Expiry Guard Engine
 * - Captures consistent SQLite WAL-checkpointed backups on demand or automatically after any live update.
 * - Runs Daily EOD snapshot at configured IST time (default 23:55 Asia/Kolkata) and deletes older daily files
 *   only after verifying the new daily snapshot's integrity.
 * - Includes AWS Free-Tier pre-expiry guard: forces proactive pre-expiry snapshots BEFORE the cutoff date.
 */
function initLiveBackup({ app, db, dbPath, backupDir, broadcast, auditLog }) {
  const dailyDir = path.join(backupDir, 'daily');
  if (!fs.existsSync(backupDir)) fs.mkdirSync(backupDir, { recursive: true });
  if (!fs.existsSync(dailyDir)) fs.mkdirSync(dailyDir, { recursive: true });

  // Backward-compatible schema migrations
  const migrations = [
    "ALTER TABLE backup_log ADD COLUMN trigger_type TEXT DEFAULT 'manual'",
    "ALTER TABLE backup_log ADD COLUMN actor_name TEXT",
    "ALTER TABLE backup_log ADD COLUMN note TEXT",
    "ALTER TABLE settings ADD COLUMN live_backup_on_update INTEGER DEFAULT 1",
    "ALTER TABLE settings ADD COLUMN auto_backup_debounce_sec INTEGER DEFAULT 10",
    "ALTER TABLE settings ADD COLUMN auto_backup_max_files INTEGER DEFAULT 30",
    "ALTER TABLE settings ADD COLUMN last_auto_backup_at TEXT",
    "ALTER TABLE settings ADD COLUMN last_update_event TEXT",
    "ALTER TABLE settings ADD COLUMN daily_eod_backup_enabled INTEGER DEFAULT 1",
    "ALTER TABLE settings ADD COLUMN daily_eod_time TEXT DEFAULT '23:55'",
    "ALTER TABLE settings ADD COLUMN daily_auto_download_enabled INTEGER DEFAULT 1",
    "ALTER TABLE settings ADD COLUMN last_daily_eod_date TEXT",
    "ALTER TABLE settings ADD COLUMN last_daily_eod_filename TEXT",
    "ALTER TABLE settings ADD COLUMN aws_free_tier_end_date TEXT"
  ];
  for (const sql of migrations) {
    try { db.prepare(sql).run(); } catch (_) { }
  }

  try {
    db.prepare(`
      UPDATE settings
      SET live_backup_on_update = COALESCE(live_backup_on_update, 1),
          auto_backup_debounce_sec = COALESCE(auto_backup_debounce_sec, 10),
          auto_backup_max_files = COALESCE(auto_backup_max_files, 30),
          daily_eod_backup_enabled = COALESCE(daily_eod_backup_enabled, 1),
          daily_eod_time = COALESCE(NULLIF(daily_eod_time, ''), '23:55'),
          daily_auto_download_enabled = COALESCE(daily_auto_download_enabled, 1)
      WHERE id = 1
    `).run();
  } catch (_) { }

  let pendingTimer = null;
  let pendingEvents = new Set();
  let lastTriggerAt = 0;

  const IGNORED_EVENTS = new Set([
    'connected',
    'backup_created',
    'backup_scheduled',
    'backup_config_updated',
    'daily_eod_backup_created',
    'whatsapp_gateway_status',
    'kitchen_prep_alert'
  ]);

  function istNow() {
    const now = new Date();
    const utcMs = now.getTime() + (now.getTimezoneOffset() * 60000);
    return new Date(utcMs + (5.5 * 60 * 60000));
  }

  function istDateStr(d = null) {
    const k = d ? new Date(d) : istNow();
    const y = k.getFullYear();
    const m = String(k.getMonth() + 1).padStart(2, '0');
    const day = String(k.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function istTimeStr(d = null) {
    const k = d ? new Date(d) : istNow();
    return `${String(k.getHours()).padStart(2, '0')}:${String(k.getMinutes()).padStart(2, '0')}`;
  }

  function daysBetweenDates(fromYmd, toYmd) {
    if (!fromYmd || !toYmd) return null;
    const a = new Date(`${fromYmd}T00:00:00Z`);
    const b = new Date(`${toYmd}T00:00:00Z`);
    if (Number.isNaN(a.getTime()) || Number.isNaN(b.getTime())) return null;
    return Math.round((b - a) / 86400000);
  }

  function computeAwsExpiryStatus(endDate) {
    if (!endDate || !/^\d{4}-\d{2}-\d{2}$/.test(String(endDate).trim())) {
      return {
        configured: false,
        end_date: null,
        days_remaining: null,
        alert_level: 'none',
        message: 'AWS Free-Tier end date not set (optional)'
      };
    }
    const cleanDate = String(endDate).trim();
    const today = istDateStr();
    const days = daysBetweenDates(today, cleanDate);
    if (days === null) {
      return { configured: false, end_date: null, days_remaining: null, alert_level: 'none', message: '' };
    }
    if (days < 0) {
      return {
        configured: true,
        end_date: cleanDate,
        days_remaining: days,
        alert_level: 'expired',
        message: `AWS Free-Tier date (${cleanDate}) passed ${Math.abs(days)} day(s) ago — ensure local backup is synced!`
      };
    }
    if (days <= 1) {
      return {
        configured: true,
        end_date: cleanDate,
        days_remaining: days,
        alert_level: 'critical',
        message: days === 0
          ? `URGENT: AWS Free-Tier ends TODAY (${cleanDate})! Pre-expiry backup active.`
          : `URGENT: AWS Free-Tier ends TOMORROW (${cleanDate})! Pre-expiry backup active.`
      };
    }
    if (days <= 7) {
      return {
        configured: true,
        end_date: cleanDate,
        days_remaining: days,
        alert_level: 'warning',
        message: `AWS Free-Tier ends in ${days} days (${cleanDate}). Daily pre-expiry backups active.`
      };
    }
    return {
      configured: true,
      end_date: cleanDate,
      days_remaining: days,
      alert_level: 'ok',
      message: `AWS Free-Tier active (${days} days left until ${cleanDate}).`
    };
  }

  function getConfig() {
    try {
      const row = db.prepare(`
        SELECT auto_backup, live_backup_on_update, auto_backup_debounce_sec,
               auto_backup_max_files, last_auto_backup_at, last_update_event,
               daily_eod_backup_enabled, daily_eod_time, daily_auto_download_enabled,
               last_daily_eod_date, last_daily_eod_filename, aws_free_tier_end_date
        FROM settings WHERE id = 1
      `).get();
      if (row) {
        const enabled = row.live_backup_on_update !== null && row.live_backup_on_update !== undefined
          ? Number(row.live_backup_on_update) === 1
          : Number(row.auto_backup || 0) === 1;
        return {
          live_backup_on_update: enabled,
          debounce_sec: Math.max(3, Math.min(300, Number(row.auto_backup_debounce_sec) || 10)),
          max_files: Math.max(5, Math.min(200, Number(row.auto_backup_max_files) || 30)),
          last_auto_backup_at: row.last_auto_backup_at || null,
          last_update_event: row.last_update_event || null,
          daily_eod_backup_enabled: row.daily_eod_backup_enabled !== null ? Number(row.daily_eod_backup_enabled) === 1 : true,
          daily_eod_time: /^\d{2}:\d{2}$/.test(String(row.daily_eod_time || '')) ? String(row.daily_eod_time) : '23:55',
          daily_auto_download_enabled: row.daily_auto_download_enabled !== null ? Number(row.daily_auto_download_enabled) === 1 : true,
          last_daily_eod_date: row.last_daily_eod_date || null,
          last_daily_eod_filename: row.last_daily_eod_filename || null,
          aws_free_tier_end_date: row.aws_free_tier_end_date || null,
          aws_expiry_status: computeAwsExpiryStatus(row.aws_free_tier_end_date)
        };
      }
    } catch (_) { }
    return {
      live_backup_on_update: true,
      debounce_sec: 10,
      max_files: 30,
      last_auto_backup_at: null,
      last_update_event: null,
      daily_eod_backup_enabled: true,
      daily_eod_time: '23:55',
      daily_auto_download_enabled: true,
      last_daily_eod_date: null,
      last_daily_eod_filename: null,
      aws_free_tier_end_date: null,
      aws_expiry_status: computeAwsExpiryStatus(null)
    };
  }

  function sanitizeFilename(name) {
    const base = path.basename(String(name || ''));
    if (!base || !base.endsWith('.db') || base.includes('..')) return null;
    return base;
  }

  function verifyDbFile(filePath) {
    const Database = require('better-sqlite3');
    const checkDb = new Database(filePath, { readonly: true });
    try {
      const check = checkDb.prepare('PRAGMA integrity_check').get();
      return !!(check && (check.integrity_check === 'ok' || check.integrity_check === 'OK'));
    } finally {
      checkDb.close();
    }
  }

  function pruneOldBackups(maxFiles) {
    try {
      const files = fs.readdirSync(backupDir)
        .filter(f => f.endsWith('.db'))
        .map(f => {
          const p = path.join(backupDir, f);
          const stat = fs.statSync(p);
          return { filename: f, path: p, mtimeMs: stat.mtimeMs };
        })
        .sort((a, b) => b.mtimeMs - a.mtimeMs);

      if (files.length <= maxFiles) return;
      for (const item of files.slice(maxFiles)) {
        try { fs.unlinkSync(item.path); } catch (_) { }
      }
    } catch (_) { }
  }

  function createLiveBackup({ trigger = 'manual', actorName = 'System', note = '' } = {}) {
    const safeTrigger = String(trigger || 'manual').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 24) || 'manual';
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const filename = `cafe_backup_${timestamp}_${safeTrigger}.db`;
    const destPath = path.join(backupDir, filename);

    try {
      db.pragma('wal_checkpoint(TRUNCATE)');
      fs.copyFileSync(dbPath, destPath);
      const stat = fs.statSync(destPath);
      const nowIso = new Date().toISOString();

      db.prepare(`
        INSERT INTO backup_log (filename, path, size_bytes, status, trigger_type, actor_name, note)
        VALUES (?, ?, ?, 'success', ?, ?, ?)
      `).run(filename, destPath, stat.size, safeTrigger, actorName || 'System', note || null);

      try {
        db.prepare(`
          UPDATE settings
          SET last_auto_backup_at = ?, last_update_event = COALESCE(?, last_update_event)
          WHERE id = 1
        `).run(nowIso, note || safeTrigger);
      } catch (_) { }

      const cfg = getConfig();
      pruneOldBackups(cfg.max_files);

      const payload = {
        filename,
        size_bytes: stat.size,
        size: stat.size,
        trigger_type: safeTrigger,
        actor_name: actorName || 'System',
        note: note || '',
        created_at: nowIso
      };
      broadcast('backup_created', payload);
      return { success: true, ...payload };
    } catch (err) {
      try {
        db.prepare(`
          INSERT INTO backup_log (filename, path, size_bytes, status, trigger_type, actor_name, note)
          VALUES (?, '', 0, 'failed', ?, ?, ?)
        `).run(filename, safeTrigger, actorName || 'System', err.message);
      } catch (_) { }
      throw err;
    }
  }

  let activeDailyBuildPromise = null;

  /**
   * Builds a complete, verified Master Project ZIP (`Townside_Cafe_Master/...`) at `outZipPath`
   * using an atomic WAL-safe SQLite snapshot of `cafe.db`.
   */
  async function buildMasterProjectZip(outZipPath) {
    const projectRoot = path.resolve(__dirname, '..');
    const ts = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const tmpDb = path.join(os.tmpdir(), `townside_master_db_${ts}.db`);

    try {
      await db.backup(tmpDb);
      if (!verifyDbFile(tmpDb)) {
        throw new Error('Atomic DB snapshot failed integrity check');
      }

      const pyScript = [
        'import os, sys, zipfile',
        'root = sys.argv[1]',
        'out_zip = sys.argv[2]',
        'clean_db = sys.argv[3]',
        'excl_dirs = {"node_modules", "_backups", "temp_chrome", "scratch", ".git", "auth_info_baileys", "auth_info_cafes", "backups", "aws-live-backup", ".wwebjs_auth", ".wwebjs_cache"}',
        // Phase 1 (S-02): never ship secrets or WhatsApp session keys inside a project ZIP
        'def is_secret(rel_cur, fn):',
        '    low = fn.lower()',
        '    if low == ".env" or (low.startswith(".env.") and low != ".env.example"): return True',
        '    if low.endswith((".pem", ".key", ".p12", ".pfx")): return True',
        '    if low.startswith("auth_info") or low.startswith("baileys_auth") or low.startswith("wa_session"): return True',
        '    parts = rel_cur.replace("\\\\", "/").split("/")',
        '    return any(p.startswith("auth_info") or p.startswith("baileys_auth") or p.startswith("wa_session") for p in parts)',
        'with zipfile.ZipFile(out_zip, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as zf:',
        '    for cur, dirs, files in os.walk(root):',
        '        rel_cur = os.path.relpath(cur, root)',
        '        dirs[:] = [d for d in dirs if d not in excl_dirs and "_bak_" not in d and "_old_" not in d and not d.startswith("auth_info")]',
        '        for fn in files:',
        '            if ".bak_" in fn or fn.endswith(".tar.gz") or fn.endswith(".zip") or fn.endswith(".tmp") or fn.endswith("-wal") or fn.endswith("-shm"):',
        '                continue',
        '            if is_secret(rel_cur, fn):',
        '                continue',
        '            if rel_cur == "backend" and fn == "cafe.db":',
        '                continue',
        '            full = os.path.join(cur, fn)',
        '            arc = fn if rel_cur == "." else os.path.join(rel_cur, fn)',
        '            try:',
        '                zf.write(full, os.path.join("Townside_Cafe_Master", arc))',
        '            except Exception:',
        '                pass',
        '    zf.write(clean_db, os.path.join("Townside_Cafe_Master", "backend", "cafe.db"))',
        'with zipfile.ZipFile(out_zip, "r") as zchk:',
        '    bad = zchk.testzip()',
        '    if bad is not None:',
        '        raise RuntimeError(f"ZIP CRC failed on {bad}")'
      ].join('\n');

      let built = false;
      let lastErr = '';
      for (const pyBin of ['python3', 'python']) {
        const run = spawnSync(pyBin, ['-c', pyScript, projectRoot, outZipPath, tmpDb], { timeout: 180000, encoding: 'utf8' });
        if (run.status === 0 && fs.existsSync(outZipPath) && fs.statSync(outZipPath).size > 1000) {
          built = true;
          break;
        }
        if (run.stderr) lastErr = run.stderr.trim();
      }

      if (!built && process.platform === 'win32') {
        const stage = path.join(os.tmpdir(), `ts_stage_${ts}`);
        const stagedRoot = path.join(stage, 'Townside_Cafe_Master');
        fs.mkdirSync(stagedRoot, { recursive: true });
        const psCmd = `robocopy "${projectRoot}" "${stagedRoot}" /E /XD node_modules _backups temp_chrome scratch auth_info_baileys backups aws-live-backup .git /XF *.bak_* *.tar.gz *.zip *.tmp *-wal *-shm > $null; Copy-Item "${tmpDb}" "${path.join(stagedRoot, 'backend', 'cafe.db')}" -Force; Compress-Archive -Path "${stagedRoot}" -DestinationPath "${outZipPath}" -Force; Remove-Item "${stage}" -Recurse -Force -ErrorAction SilentlyContinue`;
        const psRun = spawnSync('powershell', ['-NoProfile', '-Command', psCmd], { timeout: 240000, encoding: 'utf8' });
        if (fs.existsSync(outZipPath) && fs.statSync(outZipPath).size > 1000) {
          built = true;
        } else if (psRun.stderr) {
          lastErr = psRun.stderr.trim();
        }
      }

      if (!built) {
        throw new Error(`Failed to build Master ZIP archive${lastErr ? `: ${lastErr.slice(0, 200)}` : ' (python3/zip unavailable)'}`);
      }
      return outZipPath;
    } finally {
      try { if (fs.existsSync(tmpDb)) fs.unlinkSync(tmpDb); } catch (_) { }
    }
  }

  /**
   * Creates today's single authoritative Daily EOD Complete Master Project ZIP inside backend/backups/daily/
   * and deletes older daily EOD files ONLY after verifying the new ZIP archive's integrity.
   */
  async function runDailyEodBackup({ trigger = 'daily_eod', actorName = 'Daily EOD Scheduler', note = '' } = {}) {
    if (activeDailyBuildPromise) return activeDailyBuildPromise;

    activeDailyBuildPromise = (async () => {
      const todayIst = istDateStr();
      const filename = `Townside_Cafe_MASTER_FULL_${todayIst}.zip`;
      const destPath = path.join(dailyDir, filename);
      const tmpPath = path.join(dailyDir, `${filename}.${Date.now()}.tmp`);

      try {
        await buildMasterProjectZip(tmpPath);
        if (!fs.existsSync(tmpPath) || fs.statSync(tmpPath).size < 1000) {
          throw new Error('Daily EOD Master ZIP output is missing or empty');
        }

        if (fs.existsSync(destPath)) {
          try { fs.unlinkSync(destPath); } catch (_) { }
        }
        fs.renameSync(tmpPath, destPath);

        const stat = fs.statSync(destPath);
        const nowIso = new Date().toISOString();

        // Remove older daily EOD files (both legacy .db and previous .zip / .tmp) now that today's ZIP is verified
        const deletedOld = [];
        try {
          for (const f of fs.readdirSync(dailyDir)) {
            if (f !== filename && (f.endsWith('.zip') || f.endsWith('.db') || f.includes('.tmp'))) {
              try {
                fs.unlinkSync(path.join(dailyDir, f));
                deletedOld.push(f);
              } catch (_) { }
            }
          }
        } catch (_) { }

        try {
          db.prepare(`
            INSERT INTO backup_log (filename, path, size_bytes, status, trigger_type, actor_name, note)
            VALUES (?, ?, ?, 'success', ?, ?, ?)
          `).run(filename, destPath, stat.size, trigger, actorName, note || `Daily Master ZIP (${todayIst}) · rotated ${deletedOld.length} old`);
        } catch (_) { }

        try {
          db.prepare(`
            UPDATE settings
            SET last_daily_eod_date = ?, last_daily_eod_filename = ?, last_auto_backup_at = ?, updated_at = CURRENT_TIMESTAMP
            WHERE id = 1
          `).run(todayIst, filename, nowIso);
        } catch (_) { }

        const cfg = getConfig();
        const payload = {
          filename,
          is_master_zip: true,
          ist_date: todayIst,
          size_bytes: stat.size,
          trigger_type: trigger,
          deleted_old: deletedOld,
          auto_download: !!cfg.daily_auto_download_enabled,
          created_at: nowIso
        };
        broadcast('daily_eod_backup_created', payload);
        return { success: true, ...payload };
      } catch (err) {
        try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch (_) { }
        throw err;
      } finally {
        activeDailyBuildPromise = null;
      }
    })();

    return activeDailyBuildPromise;
  }

  function getLatestDailyFile() {
    try {
      const files = fs.readdirSync(dailyDir)
        .filter(f => f.endsWith('.zip') || f.endsWith('.db'))
        .map(f => {
          const p = path.join(dailyDir, f);
          const stat = fs.statSync(p);
          const isMasterZip = f.endsWith('.zip');
          return {
            filename: f,
            path: p,
            is_master_zip: isMasterZip,
            size_bytes: stat.size,
            created_at: (stat.mtime || stat.birthtime).toISOString(),
            mtimeMs: stat.mtimeMs
          };
        })
        .sort((a, b) => {
          if (a.is_master_zip !== b.is_master_zip) return a.is_master_zip ? -1 : 1;
          return b.mtimeMs - a.mtimeMs;
        });
      return files[0] || null;
    } catch (_) {
      return null;
    }
  }

  async function checkDailyEodSchedule() {
    try {
      const cfg = getConfig();
      const todayIst = istDateStr();
      const nowTime = istTimeStr();
      const latestDaily = getLatestDailyFile();

      // 1. Pre-expiry protection: if AWS Free-Tier ends today or tomorrow (0 <= days <= 1),
      //    take proactive Master ZIP snapshot BEFORE expiry cutoff instead of waiting for EOD or day after!
      const exp = cfg.aws_expiry_status;
      if (exp && exp.configured && exp.days_remaining !== null && exp.days_remaining >= 0 && exp.days_remaining <= 1) {
        const ageHours = latestDaily ? ((Date.now() - latestDaily.mtimeMs) / 3600000) : 999;
        if (!latestDaily || !latestDaily.is_master_zip || cfg.last_daily_eod_date !== todayIst || ageHours >= 6) {
          await runDailyEodBackup({
            trigger: 'aws_pre_expiry',
            actorName: 'AWS Expiry Guard',
            note: `Pre-expiry Master ZIP (${exp.days_remaining}d left before ${exp.end_date})`
          });
          return;
        }
      }

      // 2. Normal Daily EOD schedule (default 23:55 IST)
      if (!cfg.daily_eod_backup_enabled) return;
      if (cfg.last_daily_eod_date === todayIst && latestDaily && latestDaily.is_master_zip) return;
      if (nowTime >= cfg.daily_eod_time) {
        await runDailyEodBackup({
          trigger: 'daily_eod',
          actorName: 'Daily EOD Scheduler',
          note: `Auto EOD Master ZIP at ${nowTime} IST`
        });
      }
    } catch (err) {
      console.error('[LiveBackup] Daily EOD check error:', err.message);
    }
  }

  // Run scheduler tick every 60s (and once 5s after boot)
  const eodBootTimer = setTimeout(checkDailyEodSchedule, 5000);
  if (eodBootTimer.unref) eodBootTimer.unref();
  const eodInterval = setInterval(checkDailyEodSchedule, 60 * 1000);
  if (eodInterval.unref) eodInterval.unref();

  function notifyLiveUpdate(eventType, detail = '') {
    const evt = String(eventType || '').trim();
    if (!evt || IGNORED_EVENTS.has(evt)) return;

    const cfg = getConfig();
    if (!cfg.live_backup_on_update) return;

    pendingEvents.add(evt);
    lastTriggerAt = Date.now();

    if (pendingTimer) clearTimeout(pendingTimer);

    const delayMs = cfg.debounce_sec * 1000;
    try {
      broadcast('backup_scheduled', {
        pending: true,
        events: Array.from(pendingEvents),
        eta_ms: delayMs
      });
    } catch (_) { }

    pendingTimer = setTimeout(() => {
      pendingTimer = null;
      const eventsList = Array.from(pendingEvents);
      pendingEvents.clear();
      const summary = eventsList.slice(0, 5).join(', ') + (eventsList.length > 5 ? ` (+${eventsList.length - 5})` : '');
      try {
        createLiveBackup({
          trigger: 'auto_update',
          actorName: 'Live Auto-Sync',
          note: detail ? `${summary} (${detail})` : summary
        });
      } catch (err) {
        console.error('[LiveBackup] Auto-backup failed:', err.message);
      }
    }, delayMs);
  }

  function listBackups() {
    let logRows = [];
    try {
      logRows = db.prepare('SELECT * FROM backup_log ORDER BY id DESC LIMIT 100').all();
    } catch (_) { }
    const logMap = new Map();
    for (const r of logRows) {
      if (!logMap.has(r.filename)) logMap.set(r.filename, r);
    }

    const files = fs.readdirSync(backupDir)
      .filter(f => f.endsWith('.db'))
      .map(f => {
        const p = path.join(backupDir, f);
        const stat = fs.statSync(p);
        const meta = logMap.get(f);
        return {
          filename: f,
          path: p,
          size_bytes: stat.size,
          created_at: (stat.mtime || stat.birthtime).toISOString(),
          mtime_ms: stat.mtimeMs,
          trigger_type: meta?.trigger_type || (f.includes('_auto') ? 'auto_update' : 'manual'),
          actor_name: meta?.actor_name || 'System',
          note: meta?.note || ''
        };
      })
      .sort((a, b) => b.mtime_ms - a.mtime_ms);

    return {
      files,
      daily_latest: getLatestDailyFile(),
      log: logRows.slice(0, 20),
      config: getConfig()
    };
  }

  // ── API Routes (Protected: Server-wide backups restricted to SuperAdmin / Primary Host Owner) ──
  const security = require('./security');
  const crypto = require('crypto');

  function getOrInitBackupSyncKey() {
    db.exec(`CREATE TABLE IF NOT EXISTS platform_secrets (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    )`);
    let row = db.prepare('SELECT value FROM platform_secrets WHERE key = ?').get('backup_sync_key');
    if (!row) {
      const k = crypto.randomBytes(24).toString('hex');
      db.prepare('INSERT INTO platform_secrets (key, value) VALUES (?, ?)').run('backup_sync_key', k);
      return k;
    }
    return row.value;
  }

  function requireSystemBackupAccess(req, res, next) {
    // Allow automated Task Scheduler sync ONLY on /download-daily-latest with verified X-Backup-Sync-Key
    if (req.method === 'GET' && req.path === '/download-daily-latest') {
      const syncKey = String(req.get('x-backup-sync-key') || '').trim();
      if (syncKey) {
        try {
          const expected = getOrInitBackupSyncKey();
          const a = Buffer.from(syncKey, 'utf8');
          const b = Buffer.from(expected, 'utf8');
          if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
            req.isBackupSyncKey = true;
            return next();
          }
        } catch (_) { }
        return res.status(401).json({ error: 'Invalid backup sync key' });
      }
    }
    if (!req.authUser) {
      return res.status(401).json({ error: 'Authentication required for system backups' });
    }
    if (!security.hasPermission(req.authUser.role, 'backup', req.authUser.is_super_admin)) {
      return res.status(403).json({ error: 'Permission denied: backup access required' });
    }
    // Phase 1 (S-01): a full backup holds EVERY business's data, so only the Platform Super Admin may list,
    // download, restore or delete one. No business, Townside included, is special here. A business owner
    // downloads their own data with GET /api/business/export instead.
    if (!req.authUser.is_super_admin) {
      return res.status(403).json({ error: 'Full-database backup & restore is restricted to Platform SuperAdmin. Use "Export my business data" for your own data.' });
    }
    next();
  }

  app.use('/api/backup', requireSystemBackupAccess);

  app.get('/api/backup/sync-key', (req, res) => {
    if (!req.authUser?.is_super_admin) return res.status(403).json({ error: 'SuperAdmin only' });
    res.json({ success: true, sync_key: getOrInitBackupSyncKey() });
  });

  app.post('/api/backup/sync-key/rotate', (req, res) => {
    if (!req.authUser?.is_super_admin) return res.status(403).json({ error: 'SuperAdmin only' });
    const k = crypto.randomBytes(24).toString('hex');
    getOrInitBackupSyncKey();
    db.prepare('UPDATE platform_secrets SET value = ?, created_at = CURRENT_TIMESTAMP WHERE key = ?').run(k, 'backup_sync_key');
    res.json({ success: true, sync_key: k });
  });

  app.get('/api/backup', (req, res) => {
    try {
      res.json(listBackups());
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get('/api/backup/status', (req, res) => {
    try {
      const { files, daily_latest, config } = listBackups();
      const totalSize = files.reduce((acc, f) => acc + (f.size_bytes || 0), 0);
      res.json({
        ...config,
        ist_today: istDateStr(),
        ist_time: istTimeStr(),
        pending: !!pendingTimer,
        pending_events: Array.from(pendingEvents),
        last_trigger_at: lastTriggerAt || null,
        last_backup: files[0] || null,
        daily_latest_file: daily_latest ? {
          filename: daily_latest.filename,
          is_master_zip: !!daily_latest.is_master_zip,
          size_bytes: daily_latest.size_bytes,
          created_at: daily_latest.created_at
        } : null,
        total_files: files.length,
        total_size_bytes: totalSize
      });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/backup/config', (req, res) => {
    try {
      const {
        live_backup_on_update,
        debounce_sec,
        max_files,
        daily_eod_backup_enabled,
        daily_eod_time,
        daily_auto_download_enabled,
        aws_free_tier_end_date,
        actor_name
      } = req.body || {};

      const sets = [];
      const vals = [];

      if (live_backup_on_update !== undefined) {
        const val = live_backup_on_update ? 1 : 0;
        sets.push('live_backup_on_update = ?', 'auto_backup = ?');
        vals.push(val, val);
      }
      if (debounce_sec !== undefined) {
        sets.push('auto_backup_debounce_sec = ?');
        vals.push(Math.max(3, Math.min(300, Number(debounce_sec) || 10)));
      }
      if (max_files !== undefined) {
        sets.push('auto_backup_max_files = ?');
        vals.push(Math.max(5, Math.min(200, Number(max_files) || 30)));
      }
      if (daily_eod_backup_enabled !== undefined) {
        sets.push('daily_eod_backup_enabled = ?');
        vals.push(daily_eod_backup_enabled ? 1 : 0);
      }
      if (daily_eod_time !== undefined && /^\d{2}:\d{2}$/.test(String(daily_eod_time))) {
        sets.push('daily_eod_time = ?');
        vals.push(String(daily_eod_time));
      }
      if (daily_auto_download_enabled !== undefined) {
        sets.push('daily_auto_download_enabled = ?');
        vals.push(daily_auto_download_enabled ? 1 : 0);
      }
      if (aws_free_tier_end_date !== undefined) {
        const clean = String(aws_free_tier_end_date || '').trim();
        sets.push('aws_free_tier_end_date = ?');
        vals.push(/^\d{4}-\d{2}-\d{2}$/.test(clean) ? clean : null);
      }

      if (sets.length > 0) {
        db.prepare(`UPDATE settings SET ${sets.join(', ')}, updated_at = CURRENT_TIMESTAMP WHERE id = 1`).run(...vals);
      }

      const config = getConfig();
      if (!config.live_backup_on_update && pendingTimer) {
        clearTimeout(pendingTimer);
        pendingTimer = null;
        pendingEvents.clear();
      }
      if (typeof auditLog === 'function') {
        auditLog(null, actor_name || 'Admin', 'UPDATE', 'backup_config', 1, null, config, 'Updated live & daily backup settings', 'Live Backup Config');
      }
      broadcast('backup_config_updated', config);
      checkDailyEodSchedule();
      res.json({ success: true, config });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/backup', (req, res) => {
    try {
      const { trigger, actor_name, note } = req.body || {};
      if (pendingTimer) {
        clearTimeout(pendingTimer);
        pendingTimer = null;
        pendingEvents.clear();
      }
      const result = createLiveBackup({
        trigger: trigger || 'manual',
        actorName: actor_name || 'Admin',
        note: note || 'Manual live backup'
      });
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/backup/daily-eod', async (req, res) => {
    try {
      const { actor_name, note } = req.body || {};
      const result = await runDailyEodBackup({
        trigger: 'daily_eod_manual',
        actorName: actor_name || 'Admin',
        note: note || 'Manual Daily EOD Master ZIP (old daily rotated)'
      });
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get('/api/backup/download-daily-latest', async (req, res) => {
    try {
      let latest = getLatestDailyFile();
      const todayIst = istDateStr();
      if (!latest || !latest.is_master_zip) {
        await runDailyEodBackup({ trigger: 'daily_eod_ondemand', actorName: 'Auto Download', note: `Created on-demand Daily Master ZIP (${todayIst})` });
        latest = getLatestDailyFile();
      }
      if (!latest || !fs.existsSync(latest.path)) {
        return res.status(404).json({ error: 'Daily Master ZIP unavailable' });
      }
      res.download(latest.path, latest.filename);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get('/api/backup/download-live', (req, res) => {
    try {
      const source = String(req.query.source || 'live_download');
      const actor = String(req.query.actor || 'Admin');
      const result = createLiveBackup({
        trigger: source,
        actorName: actor,
        note: 'Direct live snapshot download'
      });
      const filePath = path.join(backupDir, result.filename);
      res.download(filePath, result.filename);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get('/api/backup/download/:filename', (req, res) => {
    const safe = sanitizeFilename(req.params.filename);
    if (!safe) return res.status(400).json({ error: 'Invalid backup filename' });
    const p = path.join(backupDir, safe);
    if (!fs.existsSync(p)) return res.status(404).json({ error: 'Backup not found' });
    res.download(p, safe);
  });

  app.get('/api/backup/download-master-zip', async (req, res) => {
    const todayIst = istDateStr();
    const zipName = `Townside_Cafe_MASTER_FULL_${todayIst}.zip`;
    const tmpZip = path.join(os.tmpdir(), `townside_master_${Date.now()}.zip`);

    try {
      await buildMasterProjectZip(tmpZip);
      res.download(tmpZip, zipName, () => {
        try { if (fs.existsSync(tmpZip)) fs.unlinkSync(tmpZip); } catch (_) { }
      });
    } catch (err) {
      try { if (fs.existsSync(tmpZip)) fs.unlinkSync(tmpZip); } catch (_) { }
      res.status(500).json({ error: err.message });
    }
  });

  app.get('/api/backup/ai-handoff-prompt', (req, res) => {
    try {
      const docPath = path.join(__dirname, '../docs/AI_HANDOFF_AND_FEATURES.md');
      if (!fs.existsSync(docPath)) {
        return res.status(404).json({ error: 'AI handoff doc not found' });
      }
      const content = fs.readFileSync(docPath, 'utf8');
      res.json({ success: true, path: 'docs/AI_HANDOFF_AND_FEATURES.md', content });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/backup/restore', async (req, res) => {
    const safe = sanitizeFilename(req.body?.filename);
    if (!safe) return res.status(400).json({ error: 'Valid filename required' });
    const srcPath = path.join(backupDir, safe);
    if (!fs.existsSync(srcPath)) return res.status(404).json({ error: 'Backup file not found' });
    try {
      // Phase 1: never overwrite the live file with a plain file copy (it ignores the WAL and open connections).
      // 1) the backup must pass an integrity check, 2) a pre-restore snapshot must succeed, 3) the pages are
      // copied with SQLite's online backup API, which locks the live database correctly while it writes.
      let usable = false;
      try { usable = verifyDbFile(srcPath); } catch (_) { usable = false; }
      if (!usable) return res.status(400).json({ error: `Backup ${safe} failed the integrity check; nothing was restored` });
      try {
        createLiveBackup({ trigger: 'pre_restore', actorName: req.body?.actor_name || 'Admin', note: `Before restoring ${safe}` });
      } catch (snapErr) {
        return res.status(500).json({ error: `Could not save a pre-restore snapshot (${snapErr.message}); nothing was restored` });
      }
      const Database = require('better-sqlite3');
      const src = new Database(srcPath, { readonly: true, fileMustExist: true });
      try { await src.backup(dbPath); } finally { src.close(); }
      if (typeof auditLog === 'function') {
        auditLog(null, req.body?.actor_name || 'Admin', 'RESTORE', 'database', null, null, { filename: safe }, `Restored database from ${safe}`, safe);
      }
      res.json({ success: true, message: 'Database restored safely (pre-restore snapshot saved). Please restart the server.' });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get('/api/backup/verify/:filename', (req, res) => {
    const safe = sanitizeFilename(req.params.filename);
    if (!safe) return res.status(400).json({ valid: false, error: 'Invalid filename' });
    const p = path.join(backupDir, safe);
    if (!fs.existsSync(p)) return res.status(404).json({ error: 'Backup not found' });
    try {
      const valid = verifyDbFile(p);
      res.json({ valid });
    } catch (err) {
      res.status(500).json({ valid: false, error: err.message });
    }
  });

  app.delete('/api/backup/:filename', (req, res) => {
    const safe = sanitizeFilename(req.params.filename);
    if (!safe) return res.status(400).json({ error: 'Invalid filename' });
    const p = path.join(backupDir, safe);
    if (fs.existsSync(p)) fs.unlinkSync(p);
    res.json({ success: true });
  });

  return {
    createLiveBackup,
    runDailyEodBackup,
    checkDailyEodSchedule,
    notifyLiveUpdate,
    getConfig,
    listBackups
  };
}

module.exports = { initLiveBackup };
