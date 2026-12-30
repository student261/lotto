// =============================================================
// MySQL Database Synchronization Client
// Communicates with local Node.js Express backend (server.js)
// =============================================================

import { buildSyncBase } from './syncBase.js';

let isConnected = false;
// Stores the server has answered for since this page opened (store id -> time of the last answer)
const serverAnsweredAt = new Map();

export function msSinceServerAnswered(storeId) {
  return serverAnsweredAt.has(storeId) ? Date.now() - serverAnsweredAt.get(storeId) : Infinity;
}

// A blank copy this browser made up because the store has not loaded yet. It is not store data.
export function isBlankUnloadedState(state) {
  return Boolean(state) && !(Number(state.serverRevision) > 0) && !state.shiftStartedAt &&
    !(state.slots || []).some(s => s && s.packNumber) &&
    !['shiftHistory', 'inStockInventory', 'inventory', 'partialTakeOuts', 'soldOutThisShift', 'customGames', 'pendingTickets'].some(k => (state[k] || []).length > 0);
}
let dbInfo = { database: 'lotto_pos', host: 'localhost', port: 3306 };
let statusListeners = [];

export function onDbStatusChange(callback) {
  if (typeof callback === 'function') {
    statusListeners.push(callback);
    // Call immediately with current status
    callback(isConnected, dbInfo);
  }
}

export function getAuthHeaders(customHeaders = {}) {
  const headers = { 'Content-Type': 'application/json', ...customHeaders };
  if (typeof localStorage !== 'undefined' || typeof sessionStorage !== 'undefined') {
    const rawSess = (typeof sessionStorage !== 'undefined' ? sessionStorage.getItem('lotto_session_user') : null) ||
                    (typeof localStorage !== 'undefined' ? localStorage.getItem('lotto_session_user') : null);
    let sess = null;
    try { sess = rawSess ? JSON.parse(rawSess) : null; } catch (_) { }

    const adminToken = (typeof sessionStorage !== 'undefined' ? sessionStorage.getItem('lotto_admin_token') : null) ||
                       (typeof localStorage !== 'undefined' ? localStorage.getItem('lotto_admin_token') : null) ||
                       sess?.adminToken || null;
    const storeToken = (typeof sessionStorage !== 'undefined' ? sessionStorage.getItem('lotto_store_token') : null) ||
                       (typeof localStorage !== 'undefined' ? localStorage.getItem('lotto_store_token') : null) ||
                       sess?.storeToken || null;

    if (sess && (sess.isAdmin || sess.role === 'SUPER_ADMIN')) {
      if (adminToken) {
        headers['x-admin-token'] = adminToken;
        headers['Authorization'] = 'Bearer ' + adminToken;
      }
    } else if (sess && !sess.isAdmin) {
      if (storeToken) {
        headers['x-store-token'] = storeToken;
        headers['Authorization'] = 'Bearer ' + storeToken;
      }
    } else if (storeToken) {
      headers['x-store-token'] = storeToken;
      headers['Authorization'] = 'Bearer ' + storeToken;
    } else if (adminToken) {
      headers['x-admin-token'] = adminToken;
      headers['Authorization'] = 'Bearer ' + adminToken;
    }
  }
  return headers;
}

async function handleStoreAccessForbidden(res) {
  if (!res || res.status !== 403) return false;
  try {
    const data = await res.clone().json().catch(() => null);
    if (data && data.code === 'READ_ONLY_CLIENT_STORE') {
      if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
        window.dispatchEvent(new CustomEvent('lotto:read-only-client-store', { detail: data }));
      }
      return true;
    }
    if (data && (data.code === 'STORE_SUSPENDED' || data.code === 'SESSION_REVOKED' || data.code === 'SUBSCRIPTION_INACTIVE')) {
      if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
        window.dispatchEvent(new CustomEvent('jackpotlo:store-suspended', { detail: data }));
      }
      return true;
    }
  } catch (_) {}
  return false;
}

function notifyListeners() {
  statusListeners.forEach(cb => {
    try {
      cb(isConnected, dbInfo);
    } catch (e) {
      console.error('Error in DB status listener:', e);
    }
  });
}

/**
 * Check if the MySQL backend is reachable and connected to MySQL
 */
export async function checkMySQLStatus() {
  try {
    const res = await fetch('/api/db-status', { signal: AbortSignal.timeout(3000) });
    const data = await res.json().catch(() => null);
    if (res.ok && data) {
      isConnected = Boolean(data.connected);
      dbInfo = {
        database: data.database || 'jackpotlo',
        host: data.host || 'localhost',
        port: data.port || 3306,
        error: data.error || null
      };
    } else {
      isConnected = false;
      dbInfo = {
        ...dbInfo,
        error: data?.error || data?.message || `HTTP ${res.status}`
      };
    }
  } catch (err) {
    isConnected = false;
    dbInfo = { ...dbInfo, error: err?.message || 'Backend unreachable' };
  }
  notifyListeners();
  return isConnected;
}

function cleanQueueStoreId(storeId) {
  return String(storeId || (typeof window !== 'undefined' && typeof window.getCurrentStoreId === 'function' ? window.getCurrentStoreId() : '') || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_');
}

const LEGACY_PENDING_REPORTS_KEY = 'lotto_pending_reports_v1';
const LEGACY_PENDING_SCANS_KEY = 'lotto_pending_scans_v1';

function getPendingReportsKey(storeId) { return `lotto_pending_reports_v2_${cleanQueueStoreId(storeId)}`; }
function getPendingScansKey(storeId) { return `lotto_pending_scans_v2_${cleanQueueStoreId(storeId)}`; }
function getPendingInventoryKey(storeId) { return `lotto_pending_inventory_v2_${cleanQueueStoreId(storeId)}`; }
function getFailedSyncKey(storeId) { return `lotto_failed_sync_items_v2_${cleanQueueStoreId(storeId)}`; }

function readJsonList(key) {
  try {
    if (typeof localStorage === 'undefined') return [];
    const parsed = JSON.parse(localStorage.getItem(key) || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch (_) {
    return [];
  }
}

const STORE_COPY_PREFIX = 'lotto_track_pos_data_v3_';

function isStorageFullError(err) {
  return err?.name === 'QuotaExceededError' || err?.name === 'NS_ERROR_DOM_QUOTA_REACHED' || /quota/i.test(String(err?.message || ''));
}

// Spare copies of replaced old data, then copies of other stores that are already saved on the server
function removeSpareCopies(keepKey = null) {
  const keys = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)).filter(Boolean);
  const spare = keys.filter(k => k.startsWith('lotto_stale_archive_') || k.startsWith('lotto_pre_reset_backup_'));
  if (spare.length === 0 && keepKey) {
    for (const k of keys) {
      if (!k.startsWith(STORE_COPY_PREFIX) || k === keepKey) continue;
      try {
        const copy = JSON.parse(localStorage.getItem(k));
        if (copy && !copy.pendingServerSync && Number(copy.serverRevision) > 0) spare.push(k);
      } catch (_) { }
    }
  }
  spare.forEach(k => localStorage.removeItem(k));
  return spare.length;
}

// Closed shifts the server already has are left out of the browser copy. Revision 0 makes the next load bring them all back.
function withoutOldShifts(state, keep) {
  const closedMs = (h) => Date.parse(h?.endedAt || h?.startedAt || '') || 0;
  const history = Array.isArray(state?.shiftHistory) ? state.shiftHistory : [];
  const savedUntil = Number(state?.__syncBase?.lastClose) || 0;
  if (!savedUntil || history.length <= keep) return null;
  const newest = new Set([...history].sort((a, b) => closedMs(b) - closedMs(a)).slice(0, keep));
  return { ...state, serverRevision: 0, shiftHistory: history.filter(h => newest.has(h) || closedMs(h) > savedUntil) };
}

/** Save this store's copy in the browser. When the browser storage is full, old copies make room first. Throws only when nothing helps. */
export function writeStoreCopy(key, state) {
  const text = JSON.stringify(state);
  try {
    localStorage.setItem(key, text);
    return;
  } catch (err) {
    if (!isStorageFullError(err)) throw err;
    while (removeSpareCopies(key) > 0) {
      try { localStorage.setItem(key, text); return; } catch (_) { }
    }
    for (const keep of [30, 10, 3, 0]) {
      const smaller = withoutOldShifts(state, keep);
      if (!smaller) continue;
      try { localStorage.setItem(key, JSON.stringify(smaller)); return; } catch (_) { }
    }
    throw err;
  }
}

/** Sign-in and small saves need a little free space too. */
export function ensureStorageRoom() {
  const probe = 'lotto_storage_probe';
  const hasRoom = () => {
    try { localStorage.setItem(probe, 'x'.repeat(20000)); return true; } catch (_) { return false; } finally { try { localStorage.removeItem(probe); } catch (_) { } }
  };
  try {
    if (typeof localStorage === 'undefined' || hasRoom()) return;
    removeSpareCopies();
    for (const keep of [30, 10, 3, 0]) {
      if (hasRoom()) return;
      for (const key of Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)).filter(k => k?.startsWith(STORE_COPY_PREFIX))) {
        const smaller = withoutOldShifts(JSON.parse(localStorage.getItem(key) || 'null'), keep);
        if (smaller) localStorage.setItem(key, JSON.stringify(smaller));
      }
    }
  } catch (_) { }
}

function writeJsonList(key, items, maxLen = null) {
  try {
    if (typeof localStorage === 'undefined') return true;
    if (!items || items.length === 0) {
      localStorage.removeItem(key);
    } else {
      const toStore = (typeof maxLen === 'number' && maxLen > 0 && items.length > maxLen)
        ? items.slice(-maxLen)
        : items;
      if (toStore.length < items.length) {
        console.warn(`⚠️ [SyncQueue] Capping ${key} from ${items.length} to ${toStore.length} entries.`);
        emitSyncStatus({
          status: 'error',
          storeId: cleanQueueStoreId(null),
          queueCapped: true,
          error: `Sync queue ${key} exceeded ${maxLen} entries; oldest ${items.length - toStore.length} archived out.`
        });
      }
      const text = JSON.stringify(toStore);
      try {
        localStorage.setItem(key, text);
      } catch (fullErr) {
        if (!isStorageFullError(fullErr)) throw fullErr;
        ensureStorageRoom();
        localStorage.setItem(key, text);
      }
    }
    return true;
  } catch (err) {
    console.error(`Failed persisting sync queue ${key}:`, err?.message || err);
    emitSyncStatus({
      status: 'error',
      storeId: cleanQueueStoreId(null),
      storageQuotaExceeded: err?.name === 'QuotaExceededError' || /quota/i.test(String(err?.message || '')),
      error: `Browser storage failed for offline queue (${err?.message || 'storage full'}). Stay online until synced.`
    });
    return false;
  }
}

// One-time partition of any legacy global v1 queue items so Store B never sends Store A's items
function migrateLegacyQueueForStore(legacyKey, targetKey, storeId) {
  if (typeof localStorage === 'undefined') return;
  const legacyItems = readJsonList(legacyKey);
  if (legacyItems.length === 0) return;
  const cleanTarget = cleanQueueStoreId(storeId);
  const forThisStore = [];
  const otherStores = [];
  for (const item of legacyItems) {
    const names = getItemStoreNames(item);
    if (names.length > 0 && names.every(name => name === cleanTarget)) {
      forThisStore.push({
        ...item,
        storeId: storeId || cleanTarget,
        queueId: item.queueId || `q_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
      });
    } else {
      otherStores.push(item);
    }
  }
  if (forThisStore.length > 0) {
    const cur = readJsonList(targetKey);
    if (writeJsonList(targetKey, [...cur, ...forThisStore])) writeJsonList(legacyKey, otherStores);
  }
}

// OWNER RULE 35: a waiting item of another store, or without a store name, is never sent. It stays on this device and is written in the audit trail.
function getHeldItemsKey(storeId) { return `lotto_held_items_v1_${cleanQueueStoreId(storeId)}`; }

function getItemStoreNames(item) {
  return [item?.storeId, item?.payload?.storeId].map(v => String(v || '').trim()).filter(Boolean).map(cleanQueueStoreId);
}

// Returns a check: true when a waiting item does not belong to this store
function makeOtherStoreCheck(storeId, currentState) {
  const own = cleanQueueStoreId(storeId);
  let ownBooks = null;
  let otherBooks = null;
  const addBooks = (set, text) => { for (const m of String(text || '').matchAll(/"packNumber":"?0*(\d+)/g)) set.add(m[1]); };
  const loadBooks = () => {
    ownBooks = new Set();
    otherBooks = new Set();
    addBooks(ownBooks, JSON.stringify(currentState || null));
    for (const k of Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i))) {
      if (k?.startsWith(STORE_COPY_PREFIX)) addBooks(k === `${STORE_COPY_PREFIX}${storeId}` ? ownBooks : otherBooks, localStorage.getItem(k));
    }
  };
  return (item) => {
    const names = getItemStoreNames(item);
    if (names.length === 0 || names.some(name => name !== own)) return true;
    // An older version gave items without a store name to Amigo and marked them mig_
    if (own === 'store_amigo' && String(item.queueId || '').startsWith('mig_') && !item.payload?.storeId) return true;
    // Refused earlier because another store was signed in on the tab that made the sale
    if (item.code === 'STORE_ACCESS_DENIED' && !/report/.test(String(item.kind || ''))) return true;
    // Written into this store's list by a tab of another store: the book is only in the other store's copy
    const books = new Set();
    addBooks(books, JSON.stringify(item));
    if (books.size === 0) {
      const digits = String(item.payload?.barcode || item.barcode || '').replace(/\D/g, '');
      if (digits.length >= 10) [digits.slice(4, 10), digits.slice(4, 11)].forEach(b => books.add(b.replace(/^0+/, '')));
    }
    if (books.size === 0) return false;
    if (!ownBooks) loadBooks();
    return ![...books].some(b => ownBooks.has(b)) && [...books].some(b => otherBooks.has(b));
  };
}

function holdOtherStoreItems(storeId, isOtherStore) {
  const heldKey = getHeldItemsKey(storeId);
  for (const keyFn of [getPendingReportsKey, getPendingScansKey, getPendingInventoryKey]) {
    const list = readJsonList(keyFn(storeId));
    const other = list.filter(isOtherStore);
    if (other.length > 0 && writeJsonList(heldKey, [...readJsonList(heldKey), ...other])) {
      writeJsonList(keyFn(storeId), list.filter(x => !other.includes(x)));
    }
  }
}

// One audit entry for the items kept on this device. It is saved with the store's next normal save.
function recordHeldItems(storeId, isOtherStore, currentState) {
  if (!currentState || (typeof window !== 'undefined' && typeof window.__isAdminReadOnlyClientStore === 'function' && window.__isAdminReadOnlyClientStore(storeId))) return;
  const items = [
    ...readJsonList(getHeldItemsKey(storeId)),
    ...readJsonList(LEGACY_PENDING_REPORTS_KEY).filter(isOtherStore),
    ...readJsonList(LEGACY_PENDING_SCANS_KEY).filter(isOtherStore),
    ...readJsonList(getFailedSyncKey(storeId)).filter(isOtherStore)
  ];
  if (items.length === 0) return;
  let hash = 0;
  for (const ch of items.map(x => x?.queueId || JSON.stringify(x)).join('|')) hash = (hash * 31 + ch.charCodeAt(0)) | 0;
  const id = `held_${cleanQueueStoreId(storeId)}_${items.length}_${hash >>> 0}`;
  const trail = Array.isArray(currentState.auditTrail) ? currentState.auditTrail : [];
  if (trail.some(a => a?.id === id)) return;
  currentState.auditTrail = [{
    id,
    action: 'WAITING_ITEMS_NOT_SENT',
    timestamp: new Date().toISOString(),
    storeId,
    count: items.length,
    reason: 'Waiting items of another store or without a store name were kept on this device and not sent',
    items: items.slice(0, 50).map(x => {
      const p = x?.payload || x || {};
      return { queueId: x?.queueId || null, kind: x?.opType || x?.kind || x?.type || null, namedStore: p.storeId || x?.storeId || null, barcode: p.barcode || null, packNumber: p.packNumber || null, ticketNumber: p.ticketNumber ?? null, price: p.price ?? null, shiftNumber: p.shiftNumber ?? null, cashier: p.cashier || null, waitingSince: x?.queuedAt || x?.failedAt || null };
    })
  }, ...trail].slice(0, 500);
}

function readStoreQueue(keyFn, legacyKey, storeId) {
  const sid = storeId || cleanQueueStoreId(null);
  const key = keyFn(sid);
  if (legacyKey) migrateLegacyQueueForStore(legacyKey, key, sid);
  return readJsonList(key);
}

function queueStoreItem(keyFn, storeId, item) {
  const sid = storeId || cleanQueueStoreId(null);
  const key = keyFn(sid);
  const list = readJsonList(key);
  const queueId = item.queueId || `q_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  if (item.dedupKey && list.some(x => x?.dedupKey === item.dedupKey)) return queueId;
  list.push({ ...item, storeId: sid, queueId, queuedAt: new Date().toISOString() });
  writeJsonList(key, list);
  return queueId;
}

function removeQueueIdsAtomically(keyFn, storeId, removeIds) {
  if (!removeIds || removeIds.size === 0) return;
  const sid = storeId || cleanQueueStoreId(null);
  const key = keyFn(sid);
  const latest = readJsonList(key);
  const remaining = latest.filter(x => !x?.queueId || !removeIds.has(x.queueId));
  writeJsonList(key, remaining);
}

function recordFailedSyncItem(storeId, item, status, errorData, errMsg) {
  const sid = storeId || cleanQueueStoreId(null);
  const key = getFailedSyncKey(sid);
  const list = readJsonList(key);
  const code = errorData?.code || `HTTP_${status || 'ERR'}`;
  list.push({
    queueId: item?.queueId || `fail_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    storeId: sid,
    kind: item?.kind || item?.type || 'sync',
    httpStatus: status || null,
    code,
    error: errMsg || errorData?.message || errorData?.error || 'Permanent server rejection',
    failedAt: new Date().toISOString(),
    payload: item?.payload || item
  });
  writeJsonList(key, list, 500);
}

export async function retryFailedSyncItems(targetStoreId = null, currentState = null) {
  const sid = targetStoreId || cleanQueueStoreId(null);
  const failed = readJsonList(getFailedSyncKey(sid));
  if (failed.length === 0) return { retried: 0, remainingFailed: 0 };
  const remaining = [];
  let retried = 0;
  const isOtherStore = makeOtherStoreCheck(sid, currentState);
  for (const item of failed) {
    const kind = String(item?.kind || '');
    const payload = item?.payload;
    if (!payload || isOtherStore(item)) { remaining.push(item); continue; }
    if (kind === 'day_report' || kind === 'shift_report') {
      const type = kind === 'shift_report' ? 'shift' : 'day';
      queueStoreItem(getPendingReportsKey, sid, { kind: 'report', type, storeId: sid, dedupKey: `${type}:${payload.clientReportId || item.queueId}`, payload });
      retried++;
    } else if (kind === 'scan') {
      queueStoreItem(getPendingScansKey, sid, { kind: 'scan', storeId: sid, dedupKey: payload.sourceRefId || item.queueId, payload });
      retried++;
    } else if (kind === 'configure_ticket' || kind === 'pending_ticket') {
      queueStoreItem(getPendingInventoryKey, sid, { kind: 'inventory', opType: kind, storeId: sid, dedupKey: `${kind}:${sid}:${payload.barcode || item.queueId}`, payload });
      retried++;
    } else {
      remaining.push(item);
    }
  }
  writeJsonList(getFailedSyncKey(sid), remaining, 500);
  if (retried > 0) {
    await flushPendingOfflineQueues(currentState);
  }
  return { retried, remainingFailed: readJsonList(getFailedSyncKey(sid)).length };
}

export function getPendingOfflineCounts(targetStoreId = null) {
  const sid = targetStoreId || cleanQueueStoreId(null);
  const reports = readStoreQueue(getPendingReportsKey, LEGACY_PENDING_REPORTS_KEY, sid).length;
  const scans = readStoreQueue(getPendingScansKey, LEGACY_PENDING_SCANS_KEY, sid).length;
  const inventory = readStoreQueue(getPendingInventoryKey, null, sid).length;
  const failed = readStoreQueue(getFailedSyncKey, null, sid).length;
  return { reports, scans, inventory, failed, totalPending: reports + scans + inventory };
}

export function getFailedSyncItems(targetStoreId = null) {
  const sid = targetStoreId || cleanQueueStoreId(null);
  return readStoreQueue(getFailedSyncKey, null, sid);
}

async function classifyFailureResponse(res, storeId) {
  const status = res?.status || 0;
  const errData = await res.clone().json().catch(() => null);
  const code = errData?.code || '';
  const msg = errData?.message || errData?.error || `HTTP ${status}`;
  if (status === 401 || code === 'AUTH_REQUIRED') {
    return { retryable: true, authRequired: true, permanent: false, status, code, errData, msg };
  }
  if (status === 403) {
    const handled = await handleStoreAccessForbidden(res);
    const revocableAuth = handled || code === 'SESSION_REVOKED' || code === 'STORE_SUSPENDED' || code === 'SUBSCRIPTION_INACTIVE' || code === 'RETAILER_AUTH_REQUIRED';
    if (revocableAuth) {
      return { retryable: true, authRequired: true, permanent: false, status, code, errData, msg };
    }
    return { retryable: false, authRequired: false, permanent: true, status, code, errData, msg };
  }
  if (status === 400 || status === 404 || status === 422) {
    return { retryable: false, authRequired: false, permanent: true, status, code, errData, msg };
  }
  return { retryable: true, authRequired: false, permanent: false, status, code, errData, msg };
}

export function emitSyncStatus(detail) {
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new CustomEvent('lotto:sync-status', { detail }));
  }
}

function ensureClientReportId(type, data, storeId) {
  if (data.clientReportId) return data.clientReportId;
  if (type === 'shift') {
    data.clientReportId = data.id || `shift_${storeId}_${data.shiftNumber || 0}_${data.endedAt || data.startedAt || Date.now()}`;
  } else {
    data.clientReportId = `day_${storeId}_${data.reportDate || ''}_${Math.round((Number(data.totalSales) || 0) * 100)}_${Array.isArray(data.boxes) ? data.boxes.length : 0}`;
  }
  return data.clientReportId;
}

async function sendReportToServer(type, reportData, { isRetry = false, existingQueueId = null } = {}) {
  const endpoint = type === 'day' ? '/api/save-day-report' : '/api/save-shift-report';
  const storeId = reportData.storeId || (typeof window !== 'undefined' && window.getCurrentStoreId ? window.getCurrentStoreId() : '');
  const payload = { ...reportData, storeId };
  payload.clientReportId = ensureClientReportId(type, payload, storeId);

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: getAuthHeaders({ 'x-store-id': storeId }),
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(5000)
    });
    if (res.ok) {
      const result = await res.json().catch(() => ({}));
      if (result && result.persistedToDb === false) {
        if (!isRetry) queueStoreItem(getPendingReportsKey, storeId, { kind: 'report', type, storeId, dedupKey: `${type}:${payload.clientReportId}`, payload });
        emitSyncStatus({ status: 'pending', storeId, error: result.message || 'Database not yet confirmed' });
        return { ok: false, retryable: true, permanent: false, error: result.message || 'Not persisted to MySQL' };
      }
      console.log(`✅ [MySQL] ${type === 'day' ? 'Daily' : 'Shift #' + (payload.shiftNumber || '')} report saved (ID: ${result.insertId || 'OK'})`);
      emitSyncStatus({ status: 'synced', storeId });
      return { ok: true, result };
    }

    const cls = await classifyFailureResponse(res, storeId);
    if (cls.permanent) {
      recordFailedSyncItem(storeId, { queueId: existingQueueId, kind: `${type}_report`, payload }, cls.status, cls.errData, cls.msg);
      emitSyncStatus({ status: 'error', storeId, permanentFailure: true, error: cls.msg });
      return { ok: false, retryable: false, permanent: true, status: cls.status, error: cls.msg };
    }
    if (!isRetry) {
      queueStoreItem(getPendingReportsKey, storeId, { kind: 'report', type, storeId, dedupKey: `${type}:${payload.clientReportId}`, payload });
    }
    emitSyncStatus({ status: cls.authRequired ? 'error' : 'pending', storeId, error: cls.msg });
    return { ok: false, retryable: true, permanent: false, authRequired: cls.authRequired, status: cls.status, error: cls.msg };
  } catch (err) {
    if (!isRetry) {
      queueStoreItem(getPendingReportsKey, storeId, { kind: 'report', type, storeId, dedupKey: `${type}:${payload.clientReportId}`, payload });
    }
    const msg = err?.message || 'Network offline';
    emitSyncStatus({ status: 'pending', storeId, error: msg });
    console.warn(`⚠️ [MySQL] Could not save ${type} report (queued locally for ${storeId}):`, msg);
    return { ok: false, retryable: true, permanent: false, error: msg };
  }
}

/**
 * Save Daily Report to MySQL database
 */
export async function saveDayReportToDB(reportData) {
  if (!reportData) return false;
  const res = await sendReportToServer('day', reportData, { isRetry: false });
  return Boolean(res?.ok);
}

/**
 * Save Shift Report to MySQL database
 */
export async function saveShiftReportToDB(shiftData) {
  if (!shiftData) return false;
  const res = await sendReportToServer('shift', shiftData, { isRetry: false });
  return Boolean(res?.ok);
}

export async function fetchReportEmailStatuses(targetStoreId = null) {
  const storeId = targetStoreId || (typeof window !== 'undefined' && window.getCurrentStoreId ? window.getCurrentStoreId() : '');
  if (!storeId) return null;
  try {
    const res = await fetch(`/api/reports/email-status?storeId=${encodeURIComponent(storeId)}`, {
      headers: getAuthHeaders({ 'x-store-id': storeId }),
      signal: AbortSignal.timeout(5000)
    });
    if (!res.ok) return null;
    return await res.json().catch(() => null);
  } catch (_) {
    return null;
  }
}

export async function sendReportEmailViaServer(payload = {}) {
  const storeId = payload.storeId || (typeof window !== 'undefined' && window.getCurrentStoreId ? window.getCurrentStoreId() : '');
  try {
    const res = await fetch('/api/reports/send-email', {
      method: 'POST',
      headers: getAuthHeaders({ 'x-store-id': storeId }),
      body: JSON.stringify({ ...payload, storeId }),
      signal: AbortSignal.timeout(8000)
    });
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok && Boolean(data?.success), status: res.status, data };
  } catch (err) {
    return { ok: false, status: 0, data: { message: err?.message || 'Network error' } };
  }
}

let pageDeviceId = null;

// Identifies this browser tab so two tabs on one PC never bypass 409 STALE_STATE conflict checks
export function getDeviceId() {
  const storage = (typeof sessionStorage !== 'undefined')
    ? sessionStorage
    : (typeof localStorage !== 'undefined' ? localStorage : null);
  if (!storage) return 'node';
  const key = 'lotto_tab_device_id';
  let id = storage.getItem(key);
  // A copied browser tab copies this id too, so every opened page takes its own
  if (!id || id !== pageDeviceId) {
    id = pageDeviceId || ((typeof crypto !== 'undefined' && crypto.randomUUID) ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(36).slice(2));
    pageDeviceId = id;
    storage.setItem(key, id);
  }
  return id;
}

/**
 * Full POS state backup sync to MySQL (Isolated per storeId)
 */
let syncDebounceTimer = null;

function persistSyncFlagsToLocal(state, storeId) {
  try {
    if (typeof localStorage === 'undefined' || !state || !storeId) return true;
    writeStoreCopy(`${STORE_COPY_PREFIX}${storeId}`, state);
    return true;
  } catch (err) {
    console.error(`Failed saving sync flags locally for ${storeId}:`, err?.message || err);
    emitSyncStatus({
      status: 'error',
      storeId,
      storageQuotaExceeded: err?.name === 'QuotaExceededError' || /quota/i.test(String(err?.message || '')),
      error: `Browser storage full (${err?.message || 'QuotaExceededError'}). Changes are being synced to server — do not close this tab.`
    });
    return false;
  }
}

export async function syncPOSStateToDB(state, immediate = false, { timeoutMs = null } = {}) {
  if (!state) return { ok: false, offline: false, persistedToDb: false, status: 400, error: 'Missing state' };
  if (typeof window !== 'undefined' && typeof window.__isAdminReadOnlyClientStore === 'function' && window.__isAdminReadOnlyClientStore(state.storeId)) {
    return { ok: false, offline: false, persistedToDb: false, readOnly: true, status: 403, error: 'REAL CLIENT STORE: view only. Enable editing to make changes.' };
  }
  if (syncDebounceTimer) clearTimeout(syncDebounceTimer);

  const storeId = state.storeId || (typeof window !== 'undefined' && window.getCurrentStoreId ? window.getCurrentStoreId() : '');

  // Store unknown: nothing is saved into any store
  if (!storeId) return { ok: false, offline: false, persistedToDb: false, status: 400, error: 'Missing store' };

  const doSync = async () => {
    if (isBlankUnloadedState(state) && msSinceServerAnswered(storeId) === Infinity) {
      emitSyncStatus({ status: 'pending', storeId, error: 'Waiting to synchronize changes...' });
      return { ok: false, offline: true, persistedToDb: false, error: 'Store not loaded yet' };
    }
    try {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        state.pendingServerSync = true;
        persistSyncFlagsToLocal(state, storeId);
        emitSyncStatus({ status: 'offline', storeId, error: 'Browser offline' });
        return { ok: false, offline: true, persistedToDb: false, error: 'Browser offline' };
      }
      const headers = getAuthHeaders({ 'x-store-id': storeId });
      const body = JSON.stringify({ storeId, state: { ...state, __syncBase: undefined }, deviceId: getDeviceId() });
      const res = await fetch(`/api/sync-pos-state?storeId=${encodeURIComponent(storeId)}`, {
        method: 'POST',
        headers,
        body,
        // Browsers reject keepalive requests over 64 KB outright; a full rack is bigger, so send those normally
        keepalive: body.length < 60000,
        // A store with many closed shifts is a big save: give a slow line time to send it
        signal: AbortSignal.timeout(timeoutMs || Math.min(120000, Math.max(15000, Math.round(body.length / 20))))
      });
      if (res.status === 403) {
        state.pendingServerSync = true;
        persistSyncFlagsToLocal(state, storeId);
        await handleStoreAccessForbidden(res);
        const errData = await res.clone().json().catch(() => null);
        emitSyncStatus({ status: 'error', storeId, error: errData?.message || 'Store access denied' });
        return { ok: false, offline: false, persistedToDb: false, status: 403, error: errData?.message || 'Store access denied' };
      }
      if (res.status === 401) {
        state.pendingServerSync = true;
        persistSyncFlagsToLocal(state, storeId);
        emitSyncStatus({ status: 'error', storeId, error: 'Sign-in required for cloud sync (changes kept locally)' });
        return { ok: false, offline: false, persistedToDb: false, authRequired: true, status: 401, error: 'Authentication required' };
      }
      if (res.status === 409) {
        const errData = await res.clone().json().catch(() => null);
        if (errData && errData.code === 'STALE_SHIFT') {
          if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('lotto:stale-shift-rejected', { detail: { storeId, ...errData } }));
          }
          emitSyncStatus({ status: 'conflict', storeId, error: errData.message || 'Old data replaced. Latest store data loaded.' });
          return { ok: false, offline: false, persistedToDb: false, staleShift: true, conflict: true, code: 'STALE_SHIFT', status: 409, error: errData.message || 'Old data replaced. Latest store data loaded.' };
        }
        if (errData && errData.code === 'INTEGRITY_VIOLATION') {
          emitSyncStatus({ status: 'error', storeId, error: errData.message || 'Report blocked by integrity check.' });
          return { ok: false, offline: false, persistedToDb: false, integrityViolation: true, violations: errData.violations || [], code: 'INTEGRITY_VIOLATION', status: 409, error: errData.message || 'Report blocked by integrity check.' };
        }
        // Preserve unsent local edits until reconciled with the newer server state
        state.pendingServerSync = true;
        persistSyncFlagsToLocal(state, storeId);
        if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('lotto:server-state-newer', { detail: { storeId } }));
        emitSyncStatus({ status: 'conflict', storeId, error: 'Reconciling newer changes from another device' });
        return { ok: false, offline: false, persistedToDb: false, conflict: true, status: 409, error: 'Newer data saved from another device' };
      }
      if (res.status === 502 || res.status === 503 || res.status === 504) {
        const errData = await res.clone().json().catch(() => null);
        state.pendingServerSync = true;
        persistSyncFlagsToLocal(state, storeId);
        const msg = errData?.message || 'Database or backend unavailable';
        emitSyncStatus({ status: 'pending', storeId, error: msg });
        return { ok: false, offline: true, persistedToDb: false, status: res.status, error: msg };
      }
      if (!res.ok) {
        const errData = await res.clone().json().catch(() => null);
        state.pendingServerSync = true;
        persistSyncFlagsToLocal(state, storeId);
        const msg = errData?.message || errData?.error || `Server error (${res.status})`;
        emitSyncStatus({ status: 'pending', storeId, error: msg });
        return { ok: false, offline: false, persistedToDb: false, status: res.status, error: msg };
      }
      const okData = await res.json().catch(() => null);
      if (okData && okData.ignored) {
        state.pendingServerSync = true;
        persistSyncFlagsToLocal(state, storeId);
        if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('lotto:server-state-newer', { detail: { storeId, reason: 'ignored_uninitialized' } }));
        emitSyncStatus({ status: 'conflict', storeId, error: okData.message || 'Server state preserved — pulling latest store data' });
        return { ok: false, offline: false, ignored: true, persistedToDb: false, conflict: true, status: res.status, serverRevision: okData.serverRevision, error: okData.message || 'Server preserved existing state' };
      }
      if (okData && okData.persistedToDb === false) {
        state.pendingServerSync = true;
        persistSyncFlagsToLocal(state, storeId);
        emitSyncStatus({ status: 'pending', storeId, error: okData.message || 'Not yet saved to MySQL' });
        return { ok: false, offline: true, persistedToDb: false, status: res.status, error: okData.message || 'Database offline' };
      }
      if (okData?.serverRevision) state.serverRevision = okData.serverRevision;
      const sentState = JSON.parse(body).state;
      state.__syncBase = buildSyncBase(sentState);
      // Something was changed while this save was on its way: it still has to be sent
      if (state.pendingServerSync && state.lastSavedAt === sentState.lastSavedAt) delete state.pendingServerSync;
      persistSyncFlagsToLocal(state, storeId);
      emitSyncStatus({ status: 'synced', storeId, serverRevision: okData?.serverRevision });
      return { ok: true, offline: false, persistedToDb: true, status: res.status, serverRevision: okData?.serverRevision };
    } catch (e) {
      state.pendingServerSync = true;
      persistSyncFlagsToLocal(state, storeId);
      const msg = e?.message || 'Network offline';
      emitSyncStatus({ status: 'pending', storeId, error: msg });
      return { ok: false, offline: true, persistedToDb: false, error: msg };
    }
  };

  if (immediate || state.dataCleared) {
    syncDebounceTimer = null;
    return doSync();
  }

  state.pendingServerSync = true;
  persistSyncFlagsToLocal(state, storeId);
  emitSyncStatus({ status: 'pending', storeId, error: 'Waiting to synchronize changes...' });
  syncDebounceTimer = setTimeout(() => { void doSync(); }, 1000);
  return { ok: false, persistedToDb: false, pending: true, queued: true };
}

const activeQueueFlushes = new Map();

export async function flushPendingOfflineQueues(currentState = null) {
  const activeStoreId = (typeof window !== 'undefined' && typeof window.getCurrentStoreId === 'function' ? window.getCurrentStoreId() : '') || currentState?.storeId || '';
  if (activeQueueFlushes.has(activeStoreId)) {
    return activeQueueFlushes.get(activeStoreId);
  }

  let flushSettled = false;
  const runFlush = async () => {
    try {
      if (currentState && currentState.pendingServerSync) {
        await syncPOSStateToDB(currentState, true);
      }

      const isOtherStore = makeOtherStoreCheck(activeStoreId, currentState);
      if (activeStoreId) {
        holdOtherStoreItems(activeStoreId, isOtherStore);
        recordHeldItems(activeStoreId, isOtherStore, currentState);
      }

      const pendingReports = readStoreQueue(getPendingReportsKey, LEGACY_PENDING_REPORTS_KEY, activeStoreId);
      if (pendingReports.length > 0) {
        const removeIds = new Set();
        for (const item of pendingReports) {
          const itemSid = item?.storeId || item?.payload?.storeId || activeStoreId;
          if (itemSid !== activeStoreId || isOtherStore(item)) continue;
          const res = await sendReportToServer(item?.type === 'shift' ? 'shift' : 'day', item.payload, { isRetry: true, existingQueueId: item.queueId });
          if (res?.ok || res?.permanent) {
            if (item?.queueId) removeIds.add(item.queueId);
          }
        }
        removeQueueIdsAtomically(getPendingReportsKey, activeStoreId, removeIds);
      }

      const pendingScans = readStoreQueue(getPendingScansKey, LEGACY_PENDING_SCANS_KEY, activeStoreId);
      if (pendingScans.length > 0) {
        const removeIds = new Set();
        for (const scanItem of pendingScans) {
          const itemSid = scanItem?.storeId || activeStoreId;
          if (itemSid !== activeStoreId || isOtherStore(scanItem)) continue;
          const res = await sendScanToServer(scanItem?.payload || scanItem, { isRetry: true, existingQueueId: scanItem.queueId });
          if (res?.ok || res?.permanent) {
            if (scanItem?.queueId) removeIds.add(scanItem.queueId);
          }
        }
        removeQueueIdsAtomically(getPendingScansKey, activeStoreId, removeIds);
      }

      const pendingInv = readStoreQueue(getPendingInventoryKey, null, activeStoreId);
      if (pendingInv.length > 0) {
        const removeIds = new Set();
        for (const invItem of pendingInv) {
          const itemSid = invItem?.storeId || activeStoreId;
          if (itemSid !== activeStoreId || isOtherStore(invItem)) continue;
          const res = await sendInventoryOpToServer(invItem.opType, invItem.payload, { isRetry: true, existingQueueId: invItem.queueId });
          if (res?.ok || res?.permanent) {
            if (invItem?.queueId) removeIds.add(invItem.queueId);
          }
        }
        removeQueueIdsAtomically(getPendingInventoryKey, activeStoreId, removeIds);
      }
    } finally {
      flushSettled = true;
      activeQueueFlushes.delete(activeStoreId);
    }
  };

  const p = runFlush();
  if (!flushSettled) activeQueueFlushes.set(activeStoreId, p);
  return p;
}

/**
 * Permanently wipe server POS state file and DB tables for this store
 */
export async function clearPOSStateOnDB(targetStoreId = null) {
  if (syncDebounceTimer) {
    clearTimeout(syncDebounceTimer);
    syncDebounceTimer = null;
  }
  const storeId = targetStoreId || (typeof window !== 'undefined' && window.getCurrentStoreId ? window.getCurrentStoreId() : '');
  try {
    const res = await fetch(`/api/clear-pos-state?storeId=${encodeURIComponent(storeId)}`, {
      method: 'POST',
      headers: getAuthHeaders({ 'x-store-id': storeId }),
      body: JSON.stringify({ storeId }),
      signal: AbortSignal.timeout(3000)
    });
    if (res.ok) {
      const clearData = await res.clone().json().catch(() => null);
      if (clearData?.serverRevision && typeof window !== 'undefined' && window.state && (!window.state.storeId || window.state.storeId === storeId) && window.state.dataCleared) {
        window.state.serverRevision = Math.max(Number(window.state.serverRevision) || 0, Number(clearData.serverRevision) || 0);
      }
    }
    return res.ok;
  } catch (err) {
    return false;
  }
}

/**
 * Sync all past shifts from local storage to MySQL if not already present (uses composite/client ID keys, safe after shift # reset)
 */
export async function syncHistoricalShiftsToDB(shiftHistory = []) {
  if (!Array.isArray(shiftHistory) || shiftHistory.length === 0) return;
  try {
    const storeId = typeof window !== 'undefined' && window.getCurrentStoreId ? window.getCurrentStoreId() : '';
    const res = await fetch(`/api/shift-reports?storeId=${encodeURIComponent(storeId)}`, { headers: getAuthHeaders({ 'x-store-id': storeId }), signal: AbortSignal.timeout(4000) });
    if (!res.ok) return;
    const data = await res.json();
    const existingShifts = data.shifts || [];
    const existingKeys = new Set();
    for (const s of existingShifts) {
      if (!s) continue;
      if (s.client_report_id) existingKeys.add(`cid:${s.client_report_id}`);
      if (s.shift_number && s.started_at && s.ended_at) existingKeys.add(`ts:${s.shift_number}|${s.started_at}|${s.ended_at}`);
      if (s.shift_number && s.shift_date) existingKeys.add(`leg:${s.shift_number}|${s.shift_date}|${s.cashier || ''}|${Number(s.total_sales_revenue || 0).toFixed(2)}`);
    }

    for (const h of shiftHistory) {
      if (!h || !h.shiftNumber) continue;
      const cid = ensureClientReportId('shift', { ...h, storeId }, storeId);
      const tsKey = (h.startedAt && h.endedAt) ? `ts:${h.shiftNumber}|${h.startedAt}|${h.endedAt}` : null;
      const legKey = h.shiftDate ? `leg:${h.shiftNumber}|${h.shiftDate}|${h.cashier || h.cashierName || ''}|${Number(h.totalSalesRevenue || 0).toFixed(2)}` : null;
      if (existingKeys.has(`cid:${cid}`) || (tsKey && existingKeys.has(tsKey)) || (legKey && existingKeys.has(legKey))) {
        continue;
      }
      await sendReportToServer('shift', { ...h, storeId, clientReportId: cid }, { isRetry: false });
    }
  } catch (err) {
    // Silently continue if DB temporarily unavailable
  }
}

async function sendScanToServer(scanData, { isRetry = false, existingQueueId = null } = {}) {
  const storeId = scanData.storeId || (typeof window !== 'undefined' && typeof window.getCurrentStoreId === 'function' ? window.getCurrentStoreId() : '');
  const payload = {
    ...scanData,
    storeId,
    sourceRefId: scanData.sourceRefId || `scan_${storeId}_${cleanQueueStoreId(scanData.packNumber || 'p')}_${scanData.ticketNumber ?? 0}_${Date.now()}`
  };
  try {
    const res = await fetch('/api/log-scan', {
      method: 'POST',
      headers: getAuthHeaders({ 'x-store-id': storeId }),
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(4000)
    });
    if (res.ok) {
      const okData = await res.json().catch(() => ({}));
      if (okData && okData.persistedToDb === false) {
        if (!isRetry) queueStoreItem(getPendingScansKey, storeId, { kind: 'scan', storeId, dedupKey: payload.sourceRefId, payload });
        emitSyncStatus({ status: 'pending', storeId, error: okData.message || 'Scan not yet persisted to MySQL' });
        return { ok: false, retryable: true, permanent: false, error: okData.message || 'DB persistence pending' };
      }
      return { ok: true, result: okData };
    }
    const cls = await classifyFailureResponse(res, storeId);
    if (cls.permanent) {
      recordFailedSyncItem(storeId, { queueId: existingQueueId, kind: 'scan', payload }, cls.status, cls.errData, cls.msg);
      emitSyncStatus({ status: 'error', storeId, permanentFailure: true, error: cls.msg });
      return { ok: false, retryable: false, permanent: true, status: cls.status, error: cls.msg };
    }
    if (!isRetry) queueStoreItem(getPendingScansKey, storeId, { kind: 'scan', storeId, dedupKey: payload.sourceRefId, payload });
    emitSyncStatus({ status: cls.authRequired ? 'error' : 'pending', storeId, error: cls.msg });
    return { ok: false, retryable: true, permanent: false, status: cls.status, error: cls.msg };
  } catch (err) {
    if (!isRetry) queueStoreItem(getPendingScansKey, storeId, { kind: 'scan', storeId, dedupKey: payload.sourceRefId, payload });
    emitSyncStatus({ status: 'pending', storeId, error: err?.message || 'Network offline' });
    return { ok: false, retryable: true, permanent: false, error: err?.message || 'Network offline' };
  }
}

/**
 * Log an individual ticket scan / sale event to MySQL
 */
export async function logTicketScanToDB(scanData) {
  if (!scanData || !scanData.barcode) return { ok: false, skipped: true };
  return sendScanToServer(scanData, { isRetry: false });
}

async function sendInventoryOpToServer(opType, bodyPayload, { isRetry = false, existingQueueId = null } = {}) {
  const endpoint = opType === 'configure_ticket' ? '/api/inventory/configure-ticket' : '/api/inventory/pending-ticket';
  const storeId = bodyPayload.storeId || (typeof window !== 'undefined' && typeof window.getCurrentStoreId === 'function' ? window.getCurrentStoreId() : '');
  const payload = { ...bodyPayload, storeId };
  const dedupKey = `${opType}:${storeId}:${payload.barcode || ''}`;
  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: getAuthHeaders({ 'x-store-id': storeId }),
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(5000)
    });
    if (res.ok) {
      const data = await res.json().catch(() => ({}));
      if (data && data.persistedToDb === false) {
        if (!isRetry) queueStoreItem(getPendingInventoryKey, storeId, { kind: 'inventory', opType, storeId, dedupKey, payload });
        emitSyncStatus({ status: 'pending', storeId, error: data.message || 'Inventory write not confirmed in MySQL' });
        return { ok: false, retryable: true, permanent: false, error: data.message || 'Database offline' };
      }
      emitSyncStatus({ status: 'synced', storeId });
      return { ok: true, result: data };
    }
    const cls = await classifyFailureResponse(res, storeId);
    if (cls.permanent) {
      recordFailedSyncItem(storeId, { queueId: existingQueueId, kind: opType, payload }, cls.status, cls.errData, cls.msg);
      emitSyncStatus({ status: 'error', storeId, permanentFailure: true, error: cls.msg });
      return { ok: false, retryable: false, permanent: true, status: cls.status, error: cls.msg };
    }
    if (!isRetry) queueStoreItem(getPendingInventoryKey, storeId, { kind: 'inventory', opType, storeId, dedupKey, payload });
    emitSyncStatus({ status: cls.authRequired ? 'error' : 'pending', storeId, error: cls.msg });
    return { ok: false, retryable: true, permanent: false, status: cls.status, error: cls.msg };
  } catch (err) {
    if (!isRetry) queueStoreItem(getPendingInventoryKey, storeId, { kind: 'inventory', opType, storeId, dedupKey, payload });
    emitSyncStatus({ status: 'pending', storeId, error: err?.message || 'Network offline' });
    return { ok: false, retryable: true, permanent: false, error: err?.message || 'Network offline' };
  }
}

export async function savePendingTicketToDB(ticketData) {
  if (!ticketData || !ticketData.barcode) return { ok: false, skipped: true };
  return sendInventoryOpToServer('pending_ticket', ticketData, { isRetry: false });
}

export async function configureTicketOnDB(configData) {
  if (!configData || !configData.barcode) return { ok: false, skipped: true };
  return sendInventoryOpToServer('configure_ticket', configData, { isRetry: false });
}

export async function loadPOSStateFromDB(targetStoreId = null, { timeoutMs = null } = {}) {
  const storeId = targetStoreId || (typeof window !== 'undefined' && window.getCurrentStoreId ? window.getCurrentStoreId() : '');
  try {
    const headers = getAuthHeaders({ 'x-store-id': storeId });
    const res = await fetch(`/api/load-pos-state?storeId=${encodeURIComponent(storeId)}`, { headers, signal: AbortSignal.timeout(timeoutMs || (serverAnsweredAt.has(storeId) ? 4000 : 20000)) });
    if (res.status === 403) {
      await handleStoreAccessForbidden(res);
      const errData = await res.clone().json().catch(() => null);
      emitSyncStatus({ status: 'error', storeId, error: errData?.message || 'Store access denied loading state' });
      return null;
    }
    if (res.status === 401) {
      emitSyncStatus({ status: 'error', storeId, authRequired: true, error: 'Sign-in required to load store state from server' });
      return null;
    }
    if (res.ok) {
      const data = await res.json();
      if (data && data.success && data.state) {
        // Strict guard: ensure data belongs to the requested store
        if (!data.storeId || data.storeId === storeId) {
          serverAnsweredAt.set(storeId, Date.now());
          // The "not sent yet" mark belongs to the device that saved, not to every device that loads this copy
          delete data.state.pendingServerSync;
          if (Array.isArray(data.state.slots)) data.state.__syncBase = buildSyncBase(data.state);
          return data.state;
        }
      }
      if (data && data.success === false && data.storeId === storeId) serverAnsweredAt.set(storeId, Date.now());
      return null;
    }
    const errData = await res.clone().json().catch(() => null);
    emitSyncStatus({
      status: res.status >= 500 ? 'pending' : 'error',
      storeId,
      error: errData?.message || errData?.error || `Failed to load store state (HTTP ${res.status})`
    });
  } catch (err) {
    emitSyncStatus({
      status: 'pending',
      storeId,
      error: err?.message || 'Network error loading store state from server'
    });
  }
  return null;
}

/**
 * Periodically monitor database status
 */
export function initDatabaseSync(onStatus) {
  if (onStatus) onDbStatusChange(onStatus);
  checkMySQLStatus();
  setInterval(checkMySQLStatus, 10000);
}

