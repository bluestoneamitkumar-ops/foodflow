/**
 * FoodFlow — Offline POS: bills keep working when the internet drops, and sync themselves when it is back.
 *
 * Phase 3a:
 * - Menu, categories, tables, settings and the other lists the POS needs are kept on this device after each
 *   successful load, so the POS still opens and bills after an offline reload.
 * - A bill made offline is saved on this device (IndexedDB) under the signed-in business and synced on
 *   reconnect, on start-up and every 30 seconds while bills are waiting. The server's client_order_uuid check
 *   means a bill is never created twice, however often sync runs.
 * - Adding items to an offline ticket updates the waiting bill; once synced, its offline number points to
 *   the real bill.
 * - A bill the server refuses is never dropped: it moves to "needs attention" with the reason, where the
 *   owner can retry or discard it.
 * - Bills of one business never sync into another business signed in on the same device.
 */
(function () {
  'use strict';
  if (typeof window === 'undefined') return;

  const DB_NAME = 'townside_offline_pos_v1';
  const DB_VERSION = 2;
  const STORE_OUTBOX = 'outbox';
  const STORE_CACHE = 'cache';
  const STORE_FAILED = 'failed';
  const SYNC_EVERY_MS = 30000;
  const BATCH = 100;
  const OFF_MAP_KEY = 'foodflow_offline_order_map';
  // GET lists the POS reads; kept per business and branch so the POS opens offline
  const CACHED_READS = /^\/api\/(categories|menu|tables|settings|attributes|offers|inventory|staff|customers|suppliers|dips|branches\/context|billing\/status|auth\/me)$/;

  let dbPromise = null;
  let syncingNow = false;
  let lastSyncError = '';

  function openOfflineDb() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      if (!window.indexedDB) return reject(new Error('IndexedDB unavailable'));
      const req = window.indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = (e) => {
        const d = e.target.result;
        if (!d.objectStoreNames.contains(STORE_OUTBOX)) d.createObjectStore(STORE_OUTBOX, { keyPath: 'client_order_uuid' });
        if (!d.objectStoreNames.contains(STORE_CACHE)) d.createObjectStore(STORE_CACHE, { keyPath: 'key' });
        if (!d.objectStoreNames.contains(STORE_FAILED)) d.createObjectStore(STORE_FAILED, { keyPath: 'client_order_uuid' });
      };
      req.onsuccess = (e) => resolve(e.target.result);
      req.onerror = (e) => reject(e.target.error || new Error('IndexedDB open error'));
    });
    return dbPromise;
  }

  async function storeOp(store, mode, fn) {
    const d = await openOfflineDb();
    return await new Promise((resolve, reject) => {
      const tx = d.transaction(store, mode);
      let out;
      const req = fn(tx.objectStore(store));
      if (req) req.onsuccess = () => { out = req.result; };
      tx.oncomplete = () => resolve(out);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  }

  function genUuid() {
    if (window.crypto && window.crypto.randomUUID) return window.crypto.randomUUID();
    return `off-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  }
  function currentCafe() {
    try { return typeof window.getAdminActiveCafeId === 'function' ? String(window.getAdminActiveCafeId() || '') : ''; } catch (_) { return ''; }
  }
  function currentBranch() { return Number(localStorage.getItem('townside_active_branch_id') || 0) || null; }
  const mine = (r) => !r.cafe_id || r.cafe_id === currentCafe();

  async function listStore(store) { try { return (await storeOp(store, 'readonly', s => s.getAll())) || []; } catch (_) { return []; } }
  async function listOutbox() { return (await listStore(STORE_OUTBOX)).filter(mine); }
  async function listFailed() { return (await listStore(STORE_FAILED)).filter(mine); }
  const saveToOutbox = (record) => storeOp(STORE_OUTBOX, 'readwrite', s => { s.put(record); }).then(() => record);
  const removeFromOutbox = (uuid) => storeOp(STORE_OUTBOX, 'readwrite', s => { s.delete(uuid); });

  async function cacheSnapshot(key, data) {
    try { await storeOp(STORE_CACHE, 'readwrite', s => { s.put({ key, data, updated_at: Date.now() }); }); } catch (_) { }
  }
  async function readSnapshot(key) {
    try { return await storeOp(STORE_CACHE, 'readonly', s => s.get(key)); } catch (_) { return null; }
  }

  // Offline number → real bill, once synced (so later edits of that ticket reach the real bill)
  function offMap() { try { return JSON.parse(localStorage.getItem(OFF_MAP_KEY) || '{}'); } catch (_) { return {}; } }
  function rememberSynced(offRef, serverId) {
    if (!offRef || !serverId) return;
    const m = offMap(); m[offRef] = serverId;
    const keys = Object.keys(m); if (keys.length > 300) keys.slice(0, keys.length - 300).forEach(k => delete m[k]);
    try { localStorage.setItem(OFF_MAP_KEY, JSON.stringify(m)); } catch (_) { }
  }

  async function updateSyncBadge() {
    const btn = document.getElementById('saas-sync-pill');
    if (!btn) return;
    const queued = await listOutbox();
    const failed = await listFailed();
    const online = navigator.onLine !== false;
    btn.title = failed.length ? 'Some offline bills need attention: click to see them' : 'Offline POS outbox status';
    if (syncingNow) {
      btn.className = 'saas-pill-btn';
      btn.textContent = `🔄 Syncing (${queued.length})...`;
    } else if (!online) {
      btn.className = 'saas-pill-btn offline';
      btn.textContent = `📴 Offline Mode · Queued: ${queued.length}`;
    } else if (failed.length > 0) {
      btn.className = 'saas-pill-btn offline';
      btn.textContent = `⚠️ ${failed.length} bill(s) need attention`;
    } else if (queued.length > 0) {
      btn.className = 'saas-pill-btn offline';
      btn.textContent = `⚡ Sync Pending (${queued.length})`;
    } else {
      btn.className = 'saas-pill-btn online';
      btn.textContent = '🟢 POS Synced';
    }
  }

  async function flushOfflinePosQueue() {
    if (syncingNow || navigator.onLine === false) { await updateSyncBadge(); return { synced: 0 }; }
    const token = localStorage.getItem('townside_token');
    if (!token) return { synced: 0 };
    const queued = await listOutbox();
    if (!queued.length) { await updateSyncBadge(); return { synced: 0 }; }

    syncingNow = true;
    await updateSyncBadge();
    let syncedCount = 0, failedCount = 0;
    try {
      const apiBase = (typeof API !== 'undefined' && API) ? API : '/api';
      for (let i = 0; i < queued.length; i += BATCH) {
        const batch = queued.slice(i, i + BATCH);
        const res = await rawFetch(`${apiBase}/pos/offline-sync`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
          body: JSON.stringify({ transactions: batch })
        });
        if (!res.ok) { lastSyncError = `server answered ${res.status}`; break; } // kept; tried again later
        const data = await res.json();
        const byUuid = new Map(batch.map(r => [r.client_order_uuid, r]));
        for (const item of [...(data.synced || []), ...(data.duplicates || [])]) {
          const rec = byUuid.get(item.client_order_uuid);
          if (rec) rememberSynced(rec.offline_ref, item.server_order_id);
          await removeFromOutbox(item.client_order_uuid);
          syncedCount++;
        }
        for (const er of (data.errors || [])) {
          const rec = er.client_order_uuid && byUuid.get(er.client_order_uuid);
          if (!rec) continue;
          await storeOp(STORE_FAILED, 'readwrite', s => { s.put({ ...rec, failed_reason: String(er.error || 'Refused by the server'), failed_at: new Date().toISOString() }); });
          await removeFromOutbox(rec.client_order_uuid);
          failedCount++;
        }
        lastSyncError = '';
      }
      if (syncedCount > 0 && typeof notify === 'function') notify(`✅ Offline POS: ${syncedCount} bill(s) synced to the server`);
      if (failedCount > 0 && typeof notify === 'function') notify(`⚠️ ${failedCount} offline bill(s) were refused by the server: open the sync button to see why`);
    } catch (err) {
      lastSyncError = err.message;
      console.warn('[OfflinePOS] Sync retry deferred:', err.message);
    } finally {
      syncingNow = false;
      await updateSyncBadge();
    }
    return { synced: syncedCount, failed: failedCount };
  }

  async function retryFailed(uuid) {
    const all = await listFailed();
    for (const r of all.filter(x => !uuid || x.client_order_uuid === uuid)) {
      const { failed_reason, failed_at, ...rec } = r;
      await saveToOutbox(rec);
      await storeOp(STORE_FAILED, 'readwrite', s => { s.delete(r.client_order_uuid); });
    }
    return flushOfflinePosQueue();
  }
  async function discardFailed(uuid) {
    await storeOp(STORE_FAILED, 'readwrite', s => { s.delete(uuid); });
    await updateSyncBadge();
  }

  // Small list of refused bills, opened from the sync button
  async function showFailedBills() {
    const failed = await listFailed();
    if (!failed.length) return flushOfflinePosQueue();
    const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    let box = document.getElementById('ff-offline-failed');
    if (!box) {
      box = document.createElement('div');
      box.id = 'ff-offline-failed';
      box.style.cssText = 'position:fixed;inset:0;z-index:99999;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center;padding:16px';
      document.body.appendChild(box);
    }
    box.innerHTML = `<div style="background:#fff;color:#111;border-radius:14px;max-width:520px;width:100%;max-height:80vh;overflow:auto;padding:18px;font:14px/1.45 system-ui,sans-serif">
      <h3 style="margin:0 0 6px">Offline bills that need attention</h3>
      <p style="margin:0 0 12px;color:#555">The server refused these bills. They are still saved on this device.</p>
      ${failed.map(r => `<div style="border:1px solid #e5e7eb;border-radius:10px;padding:10px;margin-bottom:8px">
        <b>${esc(r.offline_ref || r.client_order_uuid)}</b> · ${esc((r.items || []).length)} item(s) · ₹${esc(Number(r.total || r.subtotal || 0).toFixed(2))}
        <div style="color:#b91c1c;margin:4px 0">${esc(r.failed_reason)}</div>
        <button type="button" data-ff-retry="${esc(r.client_order_uuid)}">Try again</button>
        <button type="button" data-ff-discard="${esc(r.client_order_uuid)}">Discard</button>
      </div>`).join('')}
      <button type="button" data-ff-close style="margin-top:6px">Close</button></div>`;
    box.onclick = async (e) => {
      const t = e.target;
      if (t === box || t.hasAttribute('data-ff-close')) { box.remove(); return; }
      if (t.dataset.ffRetry) { await retryFailed(t.dataset.ffRetry); box.remove(); showFailedBills(); }
      if (t.dataset.ffDiscard && window.confirm('Discard this bill from this device? It was never saved on the server.')) { await discardFailed(t.dataset.ffDiscard); box.remove(); showFailedBills(); }
    };
  }

  let rawFetch = window.fetch ? window.fetch.bind(window) : null;

  function installOfflineInterceptor() {
    if (!window.fetch || window.__tsOfflineInterceptorInstalled) return;
    window.__tsOfflineInterceptorInstalled = true;
    const prevFetch = window.fetch.bind(window);
    rawFetch = prevFetch;

    window.fetch = async function (input, init) {
      const url = typeof input === 'string' ? input : (input?.url || '');
      const method = String(init?.method || (typeof input !== 'string' && input?.method) || 'GET').toUpperCase();
      let u;
      try { u = new URL(url, location.href); } catch (_) { return prevFetch(input, init); }
      if (u.origin !== location.origin) return prevFetch(input, init);

      // 1. Reads the POS needs: remember them, and answer from the device when the network is gone
      if (method === 'GET' && CACHED_READS.test(u.pathname)) {
        const key = `${currentCafe()}|${currentBranch() || ''}|${u.pathname}${u.search}`;
        const fromDevice = async () => {
          const snap = await readSnapshot(key);
          if (!snap) return null;
          return new Response(snap.data, { status: 200, headers: { 'Content-Type': 'application/json', 'X-FoodFlow-Offline': '1' } });
        };
        if (navigator.onLine === false) { const r = await fromDevice(); if (r) return r; }
        try {
          const res = await prevFetch(input, init);
          if (res.ok) res.clone().text().then(t => cacheSnapshot(key, t)).catch(() => { });
          return res;
        } catch (netErr) {
          const r = await fromDevice();
          if (r) return r;
          throw netErr;
        }
      }

      // 2. An offline ticket that is changed again (more items, settle)
      const offEdit = method === 'PUT' && u.pathname.match(/^\/api\/orders\/(OFF-[\w-]+)$/);
      if (offEdit) {
        const offRef = offEdit[1];
        const synced = offMap()[offRef];
        if (synced) return prevFetch(url.replace(offRef, String(synced)), init); // already on the server
        const waiting = (await listOutbox()).find(r => r.offline_ref === offRef);
        if (waiting) {
          let body = null; try { body = JSON.parse(init?.body || '{}'); } catch (_) { }
          if (body && Array.isArray(body.items) && body.items.length) {
            await saveToOutbox({ ...waiting, ...body, client_order_uuid: waiting.client_order_uuid, offline_ref: offRef, cafe_id: waiting.cafe_id, created_at: waiting.created_at, updated_at: new Date().toISOString() });
            await updateSyncBadge();
            return new Response(JSON.stringify({ id: offRef, order_number: offRef, offline_queued: true, total: Number(body.total || 0) }), { status: 200, headers: { 'Content-Type': 'application/json' } });
          }
        }
        return prevFetch(input, init);
      }

      // 3. A new bill: straight to the server when online, kept on this device when not
      const isOrderPost = method === 'POST' && u.pathname === '/api/orders';
      if (!isOrderPost) return prevFetch(input, init);

      const bodyObj = (() => { try { return JSON.parse(init?.body || '{}'); } catch (_) { return null; } })();
      const handleOfflineSave = async () => {
        if (!bodyObj || !Array.isArray(bodyObj.items) || !bodyObj.items.length) throw new Error('Cannot queue empty offline order');
        const uuid = bodyObj.client_order_uuid || genUuid();
        const offRef = `OFF-${Date.now().toString(36).toUpperCase()}${Math.random().toString(36).slice(2, 4).toUpperCase()}`;
        await saveToOutbox({
          ...bodyObj,
          client_order_uuid: uuid,
          offline_ref: offRef,
          cafe_id: currentCafe() || null,
          branch_id: bodyObj.branch_id || currentBranch(),
          created_at: new Date().toISOString()
        });
        await updateSyncBadge();
        if (typeof notify === 'function') notify(`📴 Saved on this device (${offRef}). It syncs by itself when the internet is back.`);
        return new Response(JSON.stringify({
          id: offRef, order_number: offRef, client_order_uuid: uuid, offline_queued: true,
          subtotal: Number(bodyObj.subtotal || 0), tax: Number(bodyObj.tax || 0), discount: Number(bodyObj.discount || 0),
          total: Number(bodyObj.total || bodyObj.subtotal || 0)
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      };

      if (navigator.onLine === false) return handleOfflineSave();
      try {
        return await prevFetch(input, init);
      } catch (netErr) {
        return handleOfflineSave();
      }
    };
  }

  // Register Service Worker if supported on HTTP/HTTPS
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
    navigator.serviceWorker.register('/admin/sw.js').catch(() => { });
  }

  window.addEventListener('online', () => { flushOfflinePosQueue(); });
  window.addEventListener('offline', () => { updateSyncBadge(); });
  setInterval(async () => { if ((await listOutbox()).length) flushOfflinePosQueue(); }, SYNC_EVERY_MS);
  setTimeout(() => { flushOfflinePosQueue(); }, 3000);

  installOfflineInterceptor();

  window.TownsideOfflinePOS = {
    listOutbox,
    listFailed,
    cacheSnapshot,
    flushOfflinePosQueue,
    retryFailed,
    discardFailed,
    showFailedBills,
    updateSyncBadge,
    lastError: () => lastSyncError
  };
})();
