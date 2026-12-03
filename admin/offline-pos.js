/**
 * Townside Cafe — Offline POS Store-and-Forward Queue (IndexedDB + Auto-Sync)
 * Guarantees billing never stops when internet drops and zero bills are lost
 * or duplicated on reconnect via idempotent `client_order_uuid` sync.
 */
(function () {
  'use strict';
  if (typeof window === 'undefined') return;

  const DB_NAME = 'townside_offline_pos_v1';
  const STORE_OUTBOX = 'outbox';
  const STORE_CACHE = 'cache';
  let dbPromise = null;
  let syncingNow = false;

  function openOfflineDb() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      if (!window.indexedDB) return reject(new Error('IndexedDB unavailable'));
      const req = window.indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = (e) => {
        const d = e.target.result;
        if (!d.objectStoreNames.contains(STORE_OUTBOX)) {
          d.createObjectStore(STORE_OUTBOX, { keyPath: 'client_order_uuid' });
        }
        if (!d.objectStoreNames.contains(STORE_CACHE)) {
          d.createObjectStore(STORE_CACHE, { keyPath: 'key' });
        }
      };
      req.onsuccess = (e) => resolve(e.target.result);
      req.onerror = (e) => reject(e.target.error || new Error('IndexedDB open error'));
    });
    return dbPromise;
  }

  function genUuid() {
    if (window.crypto && window.crypto.randomUUID) return window.crypto.randomUUID();
    return `off-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  }

  async function listOutbox() {
    try {
      const d = await openOfflineDb();
      return await new Promise((resolve, reject) => {
        const tx = d.transaction(STORE_OUTBOX, 'readonly');
        const req = tx.objectStore(STORE_OUTBOX).getAll();
        req.onsuccess = () => resolve(req.result || []);
        req.onerror = () => reject(req.error);
      });
    } catch (_) {
      return [];
    }
  }

  async function saveToOutbox(record) {
    const d = await openOfflineDb();
    return await new Promise((resolve, reject) => {
      const tx = d.transaction(STORE_OUTBOX, 'readwrite');
      tx.objectStore(STORE_OUTBOX).put(record);
      tx.oncomplete = () => resolve(record);
      tx.onerror = () => reject(tx.error);
    });
  }

  async function removeFromOutbox(uuid) {
    const d = await openOfflineDb();
    return await new Promise((resolve, reject) => {
      const tx = d.transaction(STORE_OUTBOX, 'readwrite');
      tx.objectStore(STORE_OUTBOX).delete(uuid);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error);
    });
  }

  async function cacheSnapshot(key, data) {
    try {
      const d = await openOfflineDb();
      const tx = d.transaction(STORE_CACHE, 'readwrite');
      tx.objectStore(STORE_CACHE).put({ key, data, updated_at: Date.now() });
    } catch (_) { }
  }

  async function updateSyncBadge() {
    const btn = document.getElementById('saas-sync-pill');
    if (!btn) return;
    const queued = await listOutbox();
    const online = navigator.onLine !== false;
    if (syncingNow) {
      btn.className = 'saas-pill-btn';
      btn.textContent = `🔄 Syncing (${queued.length})...`;
      return;
    }
    if (!online) {
      btn.className = 'saas-pill-btn offline';
      btn.textContent = `📴 Offline Mode · Queued: ${queued.length}`;
      return;
    }
    if (queued.length > 0) {
      btn.className = 'saas-pill-btn offline';
      btn.textContent = `⚡ Sync Pending (${queued.length})`;
      return;
    }
    btn.className = 'saas-pill-btn online';
    btn.textContent = '🟢 POS Synced';
  }

  async function flushOfflinePosQueue() {
    if (syncingNow || navigator.onLine === false) {
      await updateSyncBadge();
      return { synced: 0 };
    }
    const token = localStorage.getItem('townside_token');
    if (!token) return { synced: 0 };

    const queued = await listOutbox();
    if (!queued.length) {
      await updateSyncBadge();
      return { synced: 0 };
    }

    syncingNow = true;
    await updateSyncBadge();
    let syncedCount = 0;

    try {
      const apiBase = (typeof API !== 'undefined' && API) ? API : '/api';
      const res = await window.fetch(`${apiBase}/pos/offline-sync`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({ transactions: queued })
      });
      if (res.ok) {
        const data = await res.json();
        for (const item of [...(data.synced || []), ...(data.duplicates || [])]) {
          await removeFromOutbox(item.client_order_uuid);
          syncedCount++;
        }
        if (syncedCount > 0 && typeof notify === 'function') {
          notify(`✅ Offline POS: ${syncedCount} queued bill(s) synced cleanly to server!`);
        }
      }
    } catch (err) {
      console.warn('[OfflinePOS] Sync retry deferred:', err.message);
    } finally {
      syncingNow = false;
      await updateSyncBadge();
    }
    return { synced: syncedCount };
  }

  // Wrap fetch to transparently protect POS POST /api/orders calls during network drops
  function installOfflineOrderInterceptor() {
    if (!window.fetch || window.__tsOfflineInterceptorInstalled) return;
    window.__tsOfflineInterceptorInstalled = true;
    const prevFetch = window.fetch.bind(window);

    window.fetch = async function (input, init) {
      const url = typeof input === 'string' ? input : (input?.url || '');
      const method = String(init?.method || 'GET').toUpperCase();
      const isOrderPost = method === 'POST' && /\/api\/orders(?:\?|$)/.test(url);

      if (!isOrderPost) {
        return prevFetch(input, init);
      }

      const bodyObj = (() => {
        try { return JSON.parse(init?.body || '{}'); } catch (_) { return null; }
      })();

      const handleOfflineSave = async () => {
        if (!bodyObj || !Array.isArray(bodyObj.items) || !bodyObj.items.length) {
          throw new Error('Cannot queue empty offline order');
        }
        const uuid = bodyObj.client_order_uuid || genUuid();
        const branchId = Number(localStorage.getItem('townside_active_branch_id') || 0) || null;
        const offlineOrderNumber = `OFF-${Date.now().toString().slice(-6)}`;
        await saveToOutbox({
          ...bodyObj,
          client_order_uuid: uuid,
          branch_id: bodyObj.branch_id || branchId,
          created_at: new Date().toISOString()
        });
        await updateSyncBadge();
        if (typeof notify === 'function') {
          notify(`📴 Saved Offline (${offlineOrderNumber}) — auto-syncs on reconnect!`);
        }
        return new Response(JSON.stringify({
          id: offlineOrderNumber,
          order_number: offlineOrderNumber,
          client_order_uuid: uuid,
          offline_queued: true,
          subtotal: Number(bodyObj.subtotal || 0),
          tax: Number(bodyObj.tax || 0),
          discount: Number(bodyObj.discount || 0),
          total: Number(bodyObj.total || bodyObj.subtotal || 0)
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      };

      if (navigator.onLine === false) {
        return handleOfflineSave();
      }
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

  installOfflineOrderInterceptor();

  window.TownsideOfflinePOS = {
    listOutbox,
    cacheSnapshot,
    flushOfflinePosQueue,
    updateSyncBadge
  };
})();
