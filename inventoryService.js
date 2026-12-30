// ============================================================================
// JACKPOTLO ENTERPRISE LOTTERY INVENTORY SERVICE
// Authoritative Two-Level Lottery Inventory Management Engine
// Pack-Level (physical lifecycle) & Ticket-Level (position/remaining)
// ============================================================================

import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import { AsyncLocalStorage } from 'async_hooks';
import { isOhioBackward } from './src/ohio.js';

const lockStorage = new AsyncLocalStorage();
const txStorage = new AsyncLocalStorage();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const REAL_SERVER_DATA_DIR = path.join(__dirname, 'server_data');
const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : REAL_SERVER_DATA_DIR;
if (!fs.existsSync(DATA_DIR)) {
  try { fs.mkdirSync(DATA_DIR, { recursive: true }); } catch (_) { }
}

const INVENTORY_FILE = path.join(DATA_DIR, 'inventory_state.json');
const LEDGER_FILE = path.join(DATA_DIR, 'inventory_ledger.json');
const LOCK_FILE = path.join(DATA_DIR, 'inventory.lock');
const OUTBOX_FILE = path.join(DATA_DIR, 'inventory_outbox.json');

let dbPool = null;
let isDbConnected = false;

// Default In-Memory Storage Cache
let inventoryState = {
  centralWarehouse: [],    // Central warehouse physical packs
  storePacks: [],          // Authoritative store packs (lottery_pack_inventory)
  discrepancies: [],       // Reconciliation discrepancy records
  transfers: [],           // Store-to-store transfers
  reconciliations: []      // Shift reconciliations
};

let transactionLedger = []; // Append-only immutable ledger
let outboxQueue = [];       // Durable outbox queue for POS sales & retries

// ============================================================================
// CONCURRENCY & ATOMIC PERSISTENCE STRATEGY
// ============================================================================

let heartbeatTimer = null;

function startLockHeartbeat() {
  stopLockHeartbeat();
  heartbeatTimer = setInterval(() => {
    try {
      if (fs.existsSync(LOCK_FILE)) {
        const now = new Date();
        fs.utimesSync(LOCK_FILE, now, now);
      }
    } catch (_) { }
  }, 1000);
  if (heartbeatTimer.unref) heartbeatTimer.unref();
}

function stopLockHeartbeat() {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
}

// Inter-process file locking for JSON fallback with PID liveness check & heartbeat
function acquireFileLock(maxRetries = 200, delayMs = 25) {
  for (let i = 0; i < maxRetries; i++) {
    try {
      const fd = fs.openSync(LOCK_FILE, 'wx');
      fs.writeSync(fd, `${process.pid}\n${Date.now()}`);
      fs.closeSync(fd);
      return true;
    } catch (e) {
      try {
        if (fs.existsSync(LOCK_FILE)) {
          const stats = fs.statSync(LOCK_FILE);
          // Only evaluate staleness if lock is older than 5000ms
          if (Date.now() - stats.mtimeMs > 5000) {
            let lockPid = null;
            try {
              const content = fs.readFileSync(LOCK_FILE, 'utf8');
              lockPid = parseInt(content.split('\n')[0], 10);
            } catch (_) { }

            let isPidAlive = false;
            if (lockPid && !isNaN(lockPid)) {
              try {
                process.kill(lockPid, 0); // Check if process is alive
                isPidAlive = true;
              } catch (killErr) {
                if (killErr.code === 'ESRCH') {
                  isPidAlive = false; // Process is dead/crashed
                } else {
                  isPidAlive = true; // Permission error means process is alive
                }
              }
            }

            // CRITICAL: NEVER break a lock if the process is still running!
            // Only unlink if the process is confirmed dead!
            if (!isPidAlive) {
              try { fs.unlinkSync(LOCK_FILE); } catch (_) { }
            }
          }
        }
      } catch (_) { }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delayMs);
    }
  }
  return false;
}

function releaseFileLock() {
  stopLockHeartbeat();
  try {
    if (fs.existsSync(LOCK_FILE)) {
      // Verify we own the lock before unlinking
      try {
        const content = fs.readFileSync(LOCK_FILE, 'utf8');
        const lockPid = parseInt(content.split('\n')[0], 10);
        if (lockPid === process.pid) {
          fs.unlinkSync(LOCK_FILE);
        }
      } catch (_) {
        fs.unlinkSync(LOCK_FILE);
      }
    }
  } catch (_) { }
}

function preserveCorruptJsonFile(filePath) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return null;
    const backupPath = `${filePath}.corrupt.${Date.now()}`;
    fs.copyFileSync(filePath, backupPath);
    console.error(`❌ Preserved corrupt file copy at: ${backupPath}`);
    return backupPath;
  } catch (err) {
    console.error(`❌ Failed to preserve corrupt file copy for ${filePath}:`, err.message);
    return null;
  }
}

function updateRollingJsonBackup(filePath) {
  try {
    if (!filePath || !filePath.endsWith('.json') || !fs.existsSync(filePath)) return;
    const stat = fs.statSync(filePath);
    if (stat.size <= 2) return;
    const existing = fs.readFileSync(filePath, 'utf8');
    JSON.parse(existing);
    fs.copyFileSync(filePath, `${filePath}.bak`);
  } catch (_) {
    // Never overwrite a valid .bak copy with a corrupt/partial live file
  }
}

// Atomic file write using temp file + fsync + rolling .bak + rename with Windows retry (never truncates live target)
function atomicWriteFileSync(filePath, content) {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  let fd = null;
  try {
    fd = fs.openSync(tmpPath, 'w');
    fs.writeFileSync(fd, content, 'utf8');
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;

    updateRollingJsonBackup(filePath);

    let lastErr = null;
    for (let i = 0; i < 15; i++) {
      try {
        fs.renameSync(tmpPath, filePath);
        return;
      } catch (err) {
        lastErr = err;
        if ((err.code === 'EPERM' || err.code === 'EBUSY') && i < 14) {
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
          continue;
        }
        throw err;
      }
    }
    throw lastErr || new Error(`Atomic rename failed for ${filePath}`);
  } catch (err) {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch (_) { }
    }
    try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch (_) { }
    throw err;
  }
}

// In-process sequential queue with re-entrant support to prevent event loop race conditions
let mutexQueue = Promise.resolve();
export function withInventoryLock(fn) {
  if (lockStorage.getStore()) {
    return fn();
  }

  const execute = async () => {
    return lockStorage.run(true, async () => {
      const gotLock = acquireFileLock();
      if (gotLock) startLockHeartbeat();
      try {
        // Reload latest state from disk after acquiring lock to guarantee zero lost updates across processes
        loadFromDisk();
        return await fn();
      } finally {
        stopLockHeartbeat();
        if (gotLock) releaseFileLock();
      }
    });
  };
  const next = mutexQueue.then(execute, execute);
  mutexQueue = next;
  return next;
}

// Production safety verification: Prevents silent unsafe file fallback in production
export function isDbPersistenceRequired() {
  return process.env.REQUIRE_TEST_DB === 'true' ||
    (process.env.NODE_ENV === 'production' &&
      process.env.ALLOW_JSON_ONLY_STORAGE !== 'true' &&
      process.env.ALLOW_UNSAFE_FILE_STORAGE !== 'true');
}

function dbOfflineError(message, code = 'DB_OFFLINE') {
  return Object.assign(new Error(message), { code, statusCode: 503 });
}

function assertDbReadyForWrite(action = 'inventory write') {
  if (isDbPersistenceRequired() && (!isDbConnected || !dbPool)) {
    throw dbOfflineError(`Database offline — ${action} was not saved.`);
  }
}

async function execInvDbQuery(sql, params, failContext = 'inventory write') {
  assertDbReadyForWrite(failContext);
  const activeDb = txStorage.getStore() || dbPool;
  if (isDbConnected && activeDb) {
    try {
      return await activeDb.query(sql, params);
    } catch (dbErr) {
      throw dbOfflineError(`MySQL error during ${failContext}: ${dbErr.message}`);
    }
  }
  return null;
}

async function withInvDbTransaction(fn) {
  if (txStorage.getStore()) return fn();
  if (!isDbConnected || !dbPool || typeof dbPool.getConnection !== 'function') {
    return fn();
  }
  let conn = null;
  let inTx = false;
  const txLedgerStart = transactionLedger.length;
  try {
    try {
      conn = await dbPool.getConnection();
    } catch (connErr) {
      throw dbOfflineError(`MySQL connection error starting transaction: ${connErr.message}`);
    }
    if (typeof conn.beginTransaction === 'function') {
      await conn.beginTransaction();
      inTx = true;
    }
    const result = await txStorage.run(conn, () => fn());
    if (inTx && typeof conn.commit === 'function') {
      await conn.commit();
      inTx = false;
    }
    return result;
  } catch (err) {
    if (transactionLedger.length > txLedgerStart) {
      transactionLedger.length = txLedgerStart;
    }
    if (inTx && typeof conn?.rollback === 'function') {
      try { await conn.rollback(); } catch (_) { }
    }
    throw err;
  } finally {
    if (conn && typeof conn.release === 'function') {
      try { conn.release(); } catch (_) { }
    }
  }
}

export function assertProductionSafety() {
  if (process.env.NODE_ENV === 'production' && !isDbConnected && process.env.ALLOW_UNSAFE_FILE_STORAGE !== 'true') {
    throw new Error(
      'FATAL CONFIGURATION ERROR: Database connection (DATABASE_URL or DB_*) is required in production mode. ' +
      'Silently falling back to shared JSON files is unsafe in multi-node production clusters. ' +
      'To allow single-node file storage for staging/local development, set ALLOW_UNSAFE_FILE_STORAGE=true.'
    );
  }
}

// Helper: Generate Unique ID
function generateId(prefix = 'inv') {
  return `${prefix}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
}

// Helper: Normalize pack number without stripping leading zeros (preserves 0016624 vs 016624 / 045114)
export function cleanPackNum(p) {
  if (!p) return '';
  const trimmed = String(p).trim().replace(/^#/, '');
  const hyphenSeven = trimmed.match(/^(\d{6})[-_/\s.:](\d)$/);
  if (hyphenSeven) return `${hyphenSeven[1]}${hyphenSeven[2]}`;
  return trimmed;
}

function findStorePackByIdentifier({ storeId = null, packNumber = null, packId = null, gameId = null } = {}) {
  if (!storeId) return null;
  const cleanNum = cleanPackNum(packNumber);
  return inventoryState.storePacks.find(p => {
    if (p.store_id !== storeId) return false;
    if (packId) return p.pack_id === packId;
    if (!cleanNum || cleanPackNum(p.pack_number) !== cleanNum) return false;
    if (gameId && p.game_id && String(p.game_id) !== String(gameId)) return false;
    return true;
  }) || null;
}

function requireStorePack({ storeId, packNumber = null, packId = null, gameId = null, notFoundMessage = null } = {}) {
  const pack = findStorePackByIdentifier({ storeId, packNumber, packId, gameId });
  if (pack) return pack;
  const cleanNum = cleanPackNum(packNumber);
  const ownedByOtherStore = inventoryState.storePacks.some(p => {
    if (p.store_id === storeId) return false;
    if (packId) return p.pack_id === packId;
    if (!cleanNum || cleanPackNum(p.pack_number) !== cleanNum) return false;
    return !gameId || !p.game_id || String(p.game_id) === String(gameId);
  });
  if (ownedByOtherStore) {
    throw new Error(`Access Denied: Pack #${packNumber || packId} does not belong to store "${storeId}".`);
  }
  throw new Error(notFoundMessage || `Pack #${packNumber || packId} not found.`);
}

let diskLoadCorrupt = false;
const corruptFilesDetected = new Set();

function readJsonFileWithBackup(filePath) {
  if (!fs.existsSync(filePath)) return { found: false, data: null };
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    return { found: true, data: JSON.parse(raw), fromBackup: false };
  } catch (err) {
    console.error(`❌ Corrupt JSON detected in ${filePath}: ${err.message}`);
    if (!corruptFilesDetected.has(filePath)) {
      corruptFilesDetected.add(filePath);
      preserveCorruptJsonFile(filePath);
    }
    const bakPath = `${filePath}.bak`;
    if (fs.existsSync(bakPath)) {
      try {
        const bakRaw = fs.readFileSync(bakPath, 'utf8');
        const bakData = JSON.parse(bakRaw);
        console.warn(`⚠️ Recovered ${filePath} from backup copy ${bakPath}`);
        return { found: true, data: bakData, fromBackup: true };
      } catch (bakErr) {
        console.error(`❌ Backup ${bakPath} is also corrupt: ${bakErr.message}`);
      }
    }
    diskLoadCorrupt = true;
    return { found: true, data: null, corrupt: true };
  }
}

// Load State from JSON disk
function loadFromDisk() {
  const invRes = readJsonFileWithBackup(INVENTORY_FILE);
  if (invRes.found && invRes.data && typeof invRes.data === 'object') {
    const data = invRes.data;
    inventoryState = {
      centralWarehouse: Array.isArray(data.centralWarehouse) ? data.centralWarehouse : [],
      storePacks: Array.isArray(data.storePacks) ? data.storePacks : [],
      discrepancies: Array.isArray(data.discrepancies) ? data.discrepancies : [],
      transfers: Array.isArray(data.transfers) ? data.transfers : [],
      reconciliations: Array.isArray(data.reconciliations) ? data.reconciliations : []
    };
  }
  const ledgerRes = readJsonFileWithBackup(LEDGER_FILE);
  if (ledgerRes.found && Array.isArray(ledgerRes.data)) {
    transactionLedger = ledgerRes.data;
  }
  const outboxRes = readJsonFileWithBackup(OUTBOX_FILE);
  if (outboxRes.found && Array.isArray(outboxRes.data)) {
    outboxQueue = outboxRes.data;
  }
}

// Save State to JSON disk using atomic writes
function persistToDisk() {
  if (diskLoadCorrupt) {
    throw new Error('Refusing to overwrite corrupt inventory JSON files with empty/unrecovered state.');
  }
  const errors = [];
  for (const [filePath, payload] of [
    [INVENTORY_FILE, inventoryState],
    [LEDGER_FILE, transactionLedger],
    [OUTBOX_FILE, outboxQueue]
  ]) {
    try {
      atomicWriteFileSync(filePath, JSON.stringify(payload, null, 2));
    } catch (err) {
      console.error(`❌ Failed persisting ${filePath}:`, err.message);
      errors.push(`${path.basename(filePath)}: ${err.message}`);
    }
  }
  if (errors.length > 0) {
    throw new Error(`Inventory disk persistence failed: ${errors.join('; ')}`);
  }
}

// Initialize on load
loadFromDisk();

// Hydrate inventory state & transaction ledger from MySQL when local disk cache is absent/stale
export async function hydrateInventoryFromDatabase() {
  if (!isDbConnected || !dbPool) return false;
  return withInventoryLock(async () => {
    try {
      let hydrated = false;
      const [packRows] = await dbPool.query('SELECT * FROM lottery_pack_inventory ORDER BY id ASC');
      if (Array.isArray(packRows) && packRows.length > 0 && inventoryState.storePacks.length === 0) {
        inventoryState.storePacks = packRows.map(r => ({
          id: `spk_db_${r.id}`,
          pack_id: r.pack_id,
          store_id: r.store_id,
          game_id: r.game_id,
          game_name: r.game_name,
          pack_number: r.pack_number,
          barcode: r.barcode,
          ticket_price: Number(r.ticket_price),
          total_tickets: Number(r.total_tickets),
          start_ticket: Number(r.start_ticket),
          end_ticket: Number(r.end_ticket),
          next_ticket_to_sell: Number(r.next_ticket_to_sell),
          remaining_tickets: Number(r.remaining_tickets),
          tickets_sold: Number(r.tickets_sold),
          lifecycle_status: r.lifecycle_status,
          physical_location: r.physical_location,
          box_number: r.box_number !== null ? Number(r.box_number) : null,
          activated_at: r.activated_at || null,
          activated_by: r.activated_by || null,
          completed_at: r.completed_at || null,
          created_at: r.created_at || new Date().toISOString(),
          updated_at: r.updated_at || new Date().toISOString()
        }));
        hydrated = true;
      }

      const [cwRows] = await dbPool.query('SELECT * FROM central_warehouse_inventory ORDER BY id ASC');
      if (Array.isArray(cwRows) && cwRows.length > 0 && inventoryState.centralWarehouse.length === 0) {
        inventoryState.centralWarehouse = cwRows.map(r => ({
          id: `cwp_db_${r.id}`,
          pack_id: r.pack_id,
          game_id: r.game_id,
          game_name: r.game_name,
          pack_number: r.pack_number,
          barcode: r.barcode,
          ticket_price: Number(r.ticket_price),
          pack_size: Number(r.pack_size),
          start_ticket: Number(r.start_ticket),
          end_ticket: Number(r.end_ticket),
          status: r.status,
          reserved_store_id: r.reserved_store_id || null,
          allocation_reference: r.allocation_reference || null,
          dispatched_at: r.dispatched_at || null,
          received_at: r.received_at || null,
          created_at: r.created_at || new Date().toISOString()
        }));
        hydrated = true;
      }

      const [txRows] = await dbPool.query('SELECT * FROM inventory_transactions ORDER BY id ASC LIMIT 2000');
      if (Array.isArray(txRows) && txRows.length > 0 && transactionLedger.length === 0) {
        transactionLedger = txRows.map(r => ({
          transaction_id: r.transaction_id,
          pack_id: r.pack_id,
          game_id: r.game_id,
          store_id: r.store_id,
          previous_status: r.previous_status,
          new_status: r.new_status,
          previous_location: r.previous_location,
          new_location: r.new_location,
          previous_position: r.previous_position !== null ? Number(r.previous_position) : null,
          new_position: r.new_position !== null ? Number(r.new_position) : null,
          quantity_before: Number(r.quantity_before) || 0,
          quantity_changed: Number(r.quantity_changed) || 0,
          quantity_after: Number(r.quantity_after) || 0,
          transaction_type: r.transaction_type,
          source_ref_id: r.source_ref_id || null,
          user_id: r.user_id || 'system',
          reason: r.reason || '',
          timestamp: r.timestamp || new Date().toISOString()
        }));
        hydrated = true;
      }

      if (hydrated) {
        diskLoadCorrupt = false;
        corruptFilesDetected.clear();
        persistToDisk();
      }
      return hydrated;
    } catch (err) {
      console.warn('Notice hydrating inventory from MySQL:', err.message);
      return false;
    }
  });
}

// Initialize DB pool reference
export function initInventoryService(pool, connected = false) {
  const wasDisconnected = !isDbConnected;
  dbPool = pool;
  isDbConnected = Boolean(connected && pool);
  console.log(`📦 [InventoryService] Initialized with DB connected: ${isDbConnected}`);
  if (process.env.NODE_ENV === 'production' && !isDbConnected) {
    console.warn('⚠️ [INVENTORY WARNING] Running in production mode without database connection. File fallback active with atomic locks.');
  }
  if (wasDisconnected && isDbConnected && outboxQueue.some(i => i.status === 'PENDING' || i.status === 'RETRY')) {
    processOutbox().catch(() => { });
  }
}

// Reset state (useful for test isolation — never wipe real server_data)
export function resetInventoryForTesting() {
  if (path.resolve(DATA_DIR) === path.resolve(REAL_SERVER_DATA_DIR)) {
    throw new Error('Refusing resetInventoryForTesting() against real server_data directory; set process.env.DATA_DIR to an isolated temporary directory.');
  }
  inventoryState = {
    centralWarehouse: [],
    storePacks: [],
    discrepancies: [],
    transfers: [],
    reconciliations: []
  };
  transactionLedger = [];
  outboxQueue = [];
  diskLoadCorrupt = false;
  corruptFilesDetected.clear();
  persistToDisk();
}

// ============================================================================
// 1. APPEND-ONLY TRANSACTION LEDGER
// ============================================================================

export async function appendLedgerEntry(entry) {
  const transaction = {
    transaction_id: entry.transaction_id || generateId('tx'),
    pack_id: String(entry.pack_id || ''),
    game_id: String(entry.game_id || ''),
    store_id: entry.store_id || null,
    previous_status: entry.previous_status || null,
    new_status: entry.new_status,
    previous_location: entry.previous_location || null,
    new_location: entry.new_location,
    previous_position: entry.previous_position !== undefined ? entry.previous_position : null,
    new_position: entry.new_position !== undefined ? entry.new_position : null,
    quantity_before: Number(entry.quantity_before) || 0,
    quantity_changed: Number(entry.quantity_changed) || 0,
    quantity_after: Number(entry.quantity_after) || 0,
    transaction_type: entry.transaction_type,
    source_ref_id: entry.source_ref_id || null,
    user_id: entry.user_id || 'system',
    reason: entry.reason || '',
    timestamp: new Date().toISOString()
  };

  assertDbReadyForWrite('inventory ledger append');
  await execInvDbQuery(
    `INSERT INTO inventory_transactions 
     (transaction_id, pack_id, game_id, store_id, previous_status, new_status, 
      previous_location, new_location, previous_position, new_position, 
      quantity_before, quantity_changed, quantity_after, transaction_type, 
      source_ref_id, user_id, reason)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      transaction.transaction_id, transaction.pack_id, transaction.game_id, transaction.store_id,
      transaction.previous_status, transaction.new_status, transaction.previous_location, transaction.new_location,
      transaction.previous_position, transaction.new_position, transaction.quantity_before,
      transaction.quantity_changed, transaction.quantity_after, transaction.transaction_type,
      transaction.source_ref_id, transaction.user_id, transaction.reason
    ],
    'inventory ledger append'
  );

  transactionLedger.push(transaction);
  if (!txStorage.getStore()) {
    persistToDisk();
  }
  return transaction;
}

export function getInventoryLedger(filters = {}) {
  loadFromDisk();
  let list = [...transactionLedger];
  if (filters.storeId) {
    list = list.filter(t => t.store_id === filters.storeId);
  }
  if (filters.packId) {
    list = list.filter(t => t.pack_id === filters.packId);
  }
  if (filters.gameId) {
    list = list.filter(t => t.game_id === filters.gameId);
  }
  if (filters.transactionType) {
    list = list.filter(t => t.transaction_type === filters.transactionType);
  }
  return list;
}

// ============================================================================
// 2. CENTRAL WAREHOUSE INVENTORY
// ============================================================================

export async function intakeWarehousePack({
  gameId,
  gameName,
  packNumber,
  barcode = null,
  ticketPrice = 1.00,
  packSize = 100,
  startTicket = 0,
  endTicket = null,
  intakeUser = 'warehouse_admin'
}) {
  return withInventoryLock(async () => {
    const cleanPack = String(packNumber).trim();
    if (!cleanPack || !gameId) {
      throw new Error('Game ID and Pack Number are required for warehouse intake.');
    }

    // Prevent duplicate physical pack in warehouse
    const exists = inventoryState.centralWarehouse.find(
      p => p.game_id === String(gameId) && cleanPackNum(p.pack_number) === cleanPackNum(cleanPack)
    );
    if (exists) {
      throw new Error(`Pack #${cleanPack} for Game #${gameId} already exists in Central Warehouse.`);
    }

    const size = Number(packSize) || 100;
    const start = startTicket !== undefined && startTicket !== null ? Number(startTicket) : 0;
    const end = endTicket !== undefined && endTicket !== null ? Number(endTicket) : (start + size - 1);
    const packId = `pack_${gameId}_${cleanPack}`;

    const warehousePack = {
      id: generateId('cwp'),
      pack_id: packId,
      game_id: String(gameId),
      game_name: gameName || `Game #${gameId}`,
      pack_number: cleanPack,
      barcode: barcode || `${gameId}${cleanPack}0000`,
      ticket_price: Number(ticketPrice) || 1.00,
      pack_size: size,
      start_ticket: start,
      end_ticket: end,
      status: 'AVAILABLE', // AVAILABLE, RESERVED, DISPATCHED, RECEIVED_BY_STORE, RETURNED
      reserved_store_id: null,
      allocation_reference: null,
      dispatched_at: null,
      received_at: null,
      created_at: new Date().toISOString()
    };

    assertDbReadyForWrite('warehouse intake');
    await execInvDbQuery(
      `INSERT INTO central_warehouse_inventory
       (pack_id, game_id, game_name, pack_number, barcode, ticket_price, pack_size, start_ticket, end_ticket, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'AVAILABLE')`,
      [warehousePack.pack_id, warehousePack.game_id, warehousePack.game_name, warehousePack.pack_number,
      warehousePack.barcode, warehousePack.ticket_price, warehousePack.pack_size, warehousePack.start_ticket,
      warehousePack.end_ticket],
      'warehouse pack insert'
    );

    await appendLedgerEntry({
      pack_id: packId,
      game_id: String(gameId),
      store_id: null,
      previous_status: null,
      new_status: 'AVAILABLE',
      previous_location: null,
      new_location: 'CENTRAL_WAREHOUSE',
      previous_position: start,
      new_position: start,
      quantity_before: 0,
      quantity_changed: size,
      quantity_after: size,
      transaction_type: 'PACK_RECEIVED',
      user_id: intakeUser,
      reason: `Intake of new physical pack #${cleanPack} into central warehouse`
    });

    inventoryState.centralWarehouse.push(warehousePack);
    persistToDisk();
    return warehousePack;
  });
}

export function getWarehouseInventory(filters = {}) {
  loadFromDisk();
  let list = [...inventoryState.centralWarehouse];
  if (filters.gameId) {
    list = list.filter(p => p.game_id === String(filters.gameId));
  }
  if (filters.status) {
    list = list.filter(p => p.status === filters.status);
  }
  return list;
}

export function getWarehouseSummary() {
  loadFromDisk();
  const totalPacks = inventoryState.centralWarehouse.length;
  const availablePacks = inventoryState.centralWarehouse.filter(p => p.status === 'AVAILABLE').length;
  const reservedPacks = inventoryState.centralWarehouse.filter(p => p.status === 'RESERVED').length;
  const dispatchedPacks = inventoryState.centralWarehouse.filter(p => p.status === 'DISPATCHED').length;
  const returnedPacks = inventoryState.centralWarehouse.filter(p => p.status === 'RETURNED').length;

  const unopenedTicketCapacity = inventoryState.centralWarehouse
    .filter(p => p.status === 'AVAILABLE' || p.status === 'RESERVED')
    .reduce((sum, p) => sum + (p.pack_size || 0), 0);

  return {
    totalPhysicalPacks: totalPacks,
    availablePacks,
    reservedPacks,
    dispatchedPacks,
    returnedPacks,
    unopenedTicketCapacity
  };
}

// ============================================================================
// 3. STORE REQUEST & ALLOCATION WORKFLOW
// ============================================================================

export async function allocatePacksFromWarehouse({
  allocationReference,
  storeId,
  storeName,
  gameId,
  requestedQuantity = 1,
  packNumbers = [],
  allocatedBy = 'admin'
}) {
  return withInventoryLock(async () => {
    if (!storeId || !gameId) {
      throw new Error('Store ID and Game ID are required for allocation.');
    }

    let availableWarehousePacks = inventoryState.centralWarehouse.filter(
      p => p.game_id === String(gameId) && p.status === 'AVAILABLE'
    );

    if (Array.isArray(packNumbers) && packNumbers.length > 0) {
      const cleanNumbers = packNumbers.map(cleanPackNum);
      availableWarehousePacks = availableWarehousePacks.filter(p => cleanNumbers.includes(cleanPackNum(p.pack_number)));
    }

    const requestedCount = Number(requestedQuantity) || 1;
    const allocRef = allocationReference || `ALC-${Date.now().toString().slice(-6)}`;

    // Partial allocation: allocate available without exceeding warehouse inventory
    const countToAllocate = Math.min(requestedCount, availableWarehousePacks.length);
    const packsToDispatch = availableWarehousePacks.slice(0, countToAllocate);
    const outstandingCount = Math.max(0, requestedCount - countToAllocate);

    assertDbReadyForWrite('warehouse allocation');
    const allocatedPacks = [];
    const origStatuses = [];

    try {
      for (const pack of packsToDispatch) {
        await execInvDbQuery(
          `UPDATE central_warehouse_inventory SET status = 'DISPATCHED', reserved_store_id = ?, allocation_reference = ?, dispatched_at = NOW() WHERE pack_id = ?`,
          [storeId, allocRef, pack.pack_id],
          'warehouse allocation update'
        );
        await appendLedgerEntry({
          pack_id: pack.pack_id,
          game_id: pack.game_id,
          store_id: storeId,
          previous_status: 'AVAILABLE',
          new_status: 'DISPATCHED',
          previous_location: 'CENTRAL_WAREHOUSE',
          new_location: 'IN_TRANSIT',
          previous_position: pack.start_ticket,
          new_position: pack.start_ticket,
          quantity_before: pack.pack_size,
          quantity_changed: 0,
          quantity_after: pack.pack_size,
          transaction_type: 'PACK_DISPATCHED',
          source_ref_id: allocRef,
          user_id: allocatedBy,
          reason: `Allocated & dispatched pack #${pack.pack_number} to ${storeName || storeId}`
        });

        origStatuses.push({ pack, status: pack.status, reserved_store_id: pack.reserved_store_id, allocation_reference: pack.allocation_reference, dispatched_at: pack.dispatched_at });
        pack.status = 'DISPATCHED';
        pack.reserved_store_id = storeId;
        pack.allocation_reference = allocRef;
        pack.dispatched_at = new Date().toISOString();
        allocatedPacks.push(pack);
      }
    } catch (err) {
      for (const s of origStatuses) {
        s.pack.status = s.status;
        s.pack.reserved_store_id = s.reserved_store_id;
        s.pack.allocation_reference = s.allocation_reference;
        s.pack.dispatched_at = s.dispatched_at;
      }
      throw err;
    }

    persistToDisk();

    return {
      success: true,
      allocationReference: allocRef,
      storeId,
      gameId,
      requestedCount,
      allocatedCount: countToAllocate,
      outstandingCount,
      allocatedPacks
    };
  });
}

// ============================================================================
// 4. STORE RECEIPT CONFIRMATION & PHYSICAL PACK IDENTITY
// ============================================================================

export async function confirmStoreReceipt({
  storeId,
  packNumber,
  packId = null,
  gameId = null,
  receivedBy = 'cashier'
}) {
  return withInventoryLock(async () => {
    if (!storeId || (!packNumber && !packId)) {
      throw new Error('Store ID and Pack Identifier are required to confirm store receipt.');
    }
    assertDbReadyForWrite('store pack receipt');

    const cleanNum = cleanPackNum(packNumber);

    // Locate warehouse pack if present (scope by gameId when provided so same pack # across different games never collides)
    const warehousePack = inventoryState.centralWarehouse.find(p => {
      if (packId) return p.pack_id === packId;
      if (cleanPackNum(p.pack_number) !== cleanNum) return false;
      return !gameId || String(p.game_id) === String(gameId);
    });
    if (warehousePack && warehousePack.reserved_store_id && warehousePack.reserved_store_id !== storeId) {
      throw new Error(`Access Denied: Warehouse pack #${warehousePack.pack_number} is reserved for another store.`);
    }

    const effectiveGameId = String(warehousePack ? warehousePack.game_id : (gameId || '1001'));
    // Warehouse-allocated physical packs keep their warehouse packId for cross-store duplicate enforcement;
    // store-local packs use a store-scoped packId so separate stores (e.g., GA & SC) can hold identical numeric IDs.
    const authoritativePackId = warehousePack
      ? warehousePack.pack_id
      : `pack_${storeId}_${effectiveGameId}_${cleanNum}`;
    const actualPackNumber = warehousePack ? warehousePack.pack_number : String(packNumber).trim();
    const packSize = warehousePack ? warehousePack.pack_size : 100;
    const ticketPrice = warehousePack ? warehousePack.ticket_price : 1.00;
    const startTicket = warehousePack ? warehousePack.start_ticket : 0;
    const endTicket = warehousePack ? warehousePack.end_ticket : (startTicket + packSize - 1);
    const gameName = warehousePack ? warehousePack.game_name : `Game #${effectiveGameId}`;

    const existingPackInSystem = warehousePack
      ? inventoryState.storePacks.find(p => p.pack_id === warehousePack.pack_id || (p.game_id === effectiveGameId && cleanPackNum(p.pack_number) === cleanNum))
      : inventoryState.storePacks.find(p => p.store_id === storeId && p.game_id === effectiveGameId && cleanPackNum(p.pack_number) === cleanNum);

    if (existingPackInSystem) {
      // If already belongs to this store
      if (existingPackInSystem.store_id === storeId) {
        if (existingPackInSystem.physical_location === 'IN_TRANSIT') {
          await execInvDbQuery(
            `UPDATE lottery_pack_inventory SET physical_location = 'STORE', lifecycle_status = 'UNACTIVATED' WHERE pack_id = ? AND store_id = ?`,
            [existingPackInSystem.pack_id, storeId],
            'transfer receipt update'
          );
          existingPackInSystem.physical_location = 'STORE';
          existingPackInSystem.lifecycle_status = 'UNACTIVATED';
          existingPackInSystem.updated_at = new Date().toISOString();
          persistToDisk();
          return { success: true, transferred: true, pack: existingPackInSystem };
        }
        return {
          success: true,
          alreadyReceived: true,
          message: `Pack #${actualPackNumber} is already received in store inventory.`,
          pack: existingPackInSystem
        };
      }

      // If registered to another store and NOT in transit to this store: REJECT!
      if (existingPackInSystem.physical_location !== 'IN_TRANSIT') {
        throw new Error(
          `Conflict: Physical pack #${actualPackNumber} for Game #${effectiveGameId} already belongs to store "${existingPackInSystem.store_id}". The same physical pack cannot exist in two stores simultaneously.`
        );
      }
    }

    // Create authoritative Store Pack Record
    const storePack = {
      id: generateId('spk'),
      pack_id: authoritativePackId,
      store_id: storeId,
      game_id: effectiveGameId,
      game_name: gameName,
      pack_number: actualPackNumber,
      barcode: warehousePack ? warehousePack.barcode : `${effectiveGameId}${actualPackNumber}0000`,
      ticket_price: ticketPrice,
      total_tickets: packSize,
      start_ticket: startTicket,
      end_ticket: endTicket,
      next_ticket_to_sell: startTicket,
      remaining_tickets: packSize,
      tickets_sold: 0,
      lifecycle_status: 'UNACTIVATED',
      physical_location: 'STORE',
      box_number: null,
      activated_at: null,
      activated_by: null,
      completed_at: null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString()
    };

    await withInvDbTransaction(async () => {
      await execInvDbQuery(
        `INSERT INTO lottery_pack_inventory
         (pack_id, store_id, game_id, game_name, pack_number, barcode, ticket_price, total_tickets,
          start_ticket, end_ticket, next_ticket_to_sell, remaining_tickets, tickets_sold,
          lifecycle_status, physical_location)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'UNACTIVATED', 'STORE')
         ON DUPLICATE KEY UPDATE updated_at = CURRENT_TIMESTAMP`,
        [storePack.pack_id, storePack.store_id, storePack.game_id, storePack.game_name, storePack.pack_number,
         storePack.barcode, storePack.ticket_price, storePack.total_tickets, storePack.start_ticket,
         storePack.end_ticket, storePack.next_ticket_to_sell, storePack.remaining_tickets],
        'store pack insert'
      );

      if (warehousePack) {
        await execInvDbQuery(
          `UPDATE central_warehouse_inventory SET status = 'RECEIVED_BY_STORE', received_at = NOW() WHERE pack_id = ?`,
          [warehousePack.pack_id],
          'warehouse receipt sync'
        );
      }

      await appendLedgerEntry({
        pack_id: storePack.pack_id,
        game_id: storePack.game_id,
        store_id: storeId,
        previous_status: warehousePack ? 'DISPATCHED' : null,
        new_status: 'UNACTIVATED',
        previous_location: 'IN_TRANSIT',
        new_location: 'STORE',
        previous_position: startTicket,
        new_position: startTicket,
        quantity_before: packSize,
        quantity_changed: 0,
        quantity_after: packSize,
        transaction_type: 'PACK_RECEIVED_BY_STORE',
        user_id: receivedBy,
        reason: `Store confirmed receipt of physical pack #${actualPackNumber} (${packSize} unopened tickets)`
      });
    });

    inventoryState.storePacks.push(storePack);
    if (warehousePack) {
      warehousePack.status = 'RECEIVED_BY_STORE';
      warehousePack.received_at = new Date().toISOString();
    }

    persistToDisk();
    return { success: true, pack: storePack };
  });
}

// ============================================================================
// 5. PACK ACTIVATION LOGIC
// ============================================================================

export async function activatePack({
  storeId,
  packNumber,
  packId = null,
  boxNumber = null,
  activatedBy = 'cashier'
}) {
  return withInventoryLock(async () => {
    if (!storeId || (!packNumber && !packId)) {
      throw new Error('Store ID and Pack Identifier are required for activation.');
    }
    assertDbReadyForWrite('pack activation');

    const pack = requireStorePack({
      storeId,
      packNumber,
      packId,
      notFoundMessage: `Pack #${packNumber} not found in store inventory. Must be received first.`
    });

    if (pack.lifecycle_status === 'ACTIVE') {
      throw new Error(`Pack #${pack.pack_number} is already active.`);
    }
    if (pack.lifecycle_status === 'DEPLETED') {
      throw new Error(`Pack #${pack.pack_number} is completed/depleted and cannot be activated.`);
    }
    if (pack.lifecycle_status === 'DISCONTINUED') {
      throw new Error(`Pack #${pack.pack_number} is discontinued and cannot be activated.`);
    }

    const previousStatus = pack.lifecycle_status;
    const targetBox = boxNumber !== null && boxNumber !== undefined ? Number(boxNumber) : pack.box_number;
    const nowIso = new Date().toISOString();

    await execInvDbQuery(
      `UPDATE lottery_pack_inventory
       SET lifecycle_status = 'ACTIVE', box_number = ?, activated_at = NOW(), activated_by = ?,
           remaining_tickets = total_tickets, tickets_sold = 0, next_ticket_to_sell = start_ticket
       WHERE pack_id = ? AND store_id = ?`,
      [targetBox, activatedBy, pack.pack_id, storeId],
      'pack activation update'
    );

    await appendLedgerEntry({
      pack_id: pack.pack_id,
      game_id: pack.game_id,
      store_id: storeId,
      previous_status: previousStatus,
      new_status: 'ACTIVE',
      previous_location: 'STORE',
      new_location: 'STORE',
      previous_position: pack.start_ticket,
      new_position: pack.start_ticket,
      quantity_before: pack.total_tickets,
      quantity_changed: 0,
      quantity_after: pack.total_tickets,
      transaction_type: 'PACK_ACTIVATED',
      user_id: activatedBy,
      reason: `Activated pack #${pack.pack_number} in Box ${targetBox || 'unassigned'} (Remaining: ${pack.total_tickets}, Sold: 0)`
    });

    pack.lifecycle_status = 'ACTIVE';
    pack.box_number = targetBox;
    pack.activated_at = nowIso;
    pack.activated_by = activatedBy;
    pack.updated_at = nowIso;
    pack.remaining_tickets = pack.total_tickets;
    pack.tickets_sold = 0;
    pack.next_ticket_to_sell = pack.start_ticket;

    persistToDisk();
    return { success: true, pack };
  });
}

// ============================================================================
// 6. ATOMIC TICKET SALES & QUANTITY DEDUCTION
// ============================================================================

export async function recordTicketSale({
  storeId,
  packNumber,
  packId = null,
  quantity = 1,
  sourceRefId = null,
  cashier = 'master',
  barcode = null
}) {
  return withInventoryLock(async () => {
    if (!storeId || (!packNumber && !packId)) {
      throw new Error('Store ID and Pack Identifier are required for sale.');
    }
    assertDbReadyForWrite('ticket sale deduction');

    const pack = requireStorePack({ storeId, packNumber, packId });

    if (pack.lifecycle_status !== 'ACTIVE') {
      throw new Error(`Cannot sell tickets: Pack #${pack.pack_number} is ${pack.lifecycle_status}.`);
    }

    const qty = parseInt(quantity, 10);
    if (isNaN(qty) || qty <= 0) {
      throw new Error(`Invalid sale quantity: ${quantity}`);
    }

    // Idempotency Check: Prevent duplicate deductions if same transaction event submitted twice
    if (sourceRefId) {
      const existingTx = transactionLedger.find(
        t => t.source_ref_id === sourceRefId && t.pack_id === pack.pack_id && t.transaction_type === 'TICKET_SOLD'
      );
      if (existingTx) {
        return {
          success: true,
          duplicate: true,
          message: 'Duplicate sales transaction detected. Already processed.',
          pack,
          ticketsSold: 0,
          remainingTickets: pack.remaining_tickets,
          nextTicketToSell: pack.next_ticket_to_sell
        };
      }
    }

    // Overselling protection: Never sell more tickets than remain
    if (pack.remaining_tickets < qty) {
      throw new Error(`Insufficient tickets remaining in pack #${pack.pack_number}. Overselling prevented. (Remaining: ${pack.remaining_tickets}, Requested: ${qty})`);
    }

    const prevPosition = pack.next_ticket_to_sell;
    const prevRemaining = pack.remaining_tickets;
    const prevSold = pack.tickets_sold;
    const prevStatus = pack.lifecycle_status;
    const prevCompletedAt = pack.completed_at;
    const prevUpdatedAt = pack.updated_at;

    const nextPos = prevPosition + qty;
    const nextRemaining = prevRemaining - qty;
    const nextSold = prevSold + qty;
    const completed = nextRemaining === 0;
    const nowIso = new Date().toISOString();
    const nextStatus = completed ? 'DEPLETED' : 'ACTIVE';
    const nextCompletedAt = completed ? nowIso : prevCompletedAt;

    const txLedgerStart = transactionLedger.length;
    try {
      await withInvDbTransaction(async () => {
        await execInvDbQuery(
          `UPDATE lottery_pack_inventory
           SET next_ticket_to_sell = ?, remaining_tickets = ?, tickets_sold = ?,
               lifecycle_status = ?, completed_at = ?
           WHERE pack_id = ? AND store_id = ?`,
          [nextPos, nextRemaining, nextSold, nextStatus, nextCompletedAt || null, pack.pack_id, storeId],
          'ticket sale update'
        );

        await appendLedgerEntry({
          pack_id: pack.pack_id,
          game_id: pack.game_id,
          store_id: storeId,
          previous_status: 'ACTIVE',
          new_status: nextStatus,
          previous_location: 'STORE',
          new_location: 'STORE',
          previous_position: prevPosition,
          new_position: nextPos,
          quantity_before: prevRemaining,
          quantity_changed: -qty,
          quantity_after: nextRemaining,
          transaction_type: 'TICKET_SOLD',
          source_ref_id: sourceRefId,
          user_id: cashier,
          reason: `Sold ${qty} ticket(s) (Position: ${prevPosition} -> ${nextPos})`
        });

        if (completed) {
          await appendLedgerEntry({
            pack_id: pack.pack_id,
            game_id: pack.game_id,
            store_id: storeId,
            previous_status: 'ACTIVE',
            new_status: 'DEPLETED',
            previous_location: 'STORE',
            new_location: 'STORE',
            previous_position: nextPos,
            new_position: nextPos,
            quantity_before: 0,
            quantity_changed: 0,
            quantity_after: 0,
            transaction_type: 'PACK_COMPLETED',
            source_ref_id: sourceRefId,
            user_id: cashier,
            reason: `Pack #${pack.pack_number} depleted. All ${pack.total_tickets} tickets sold.`
          });
        }
      });
    } catch (ledgerErr) {
      if (transactionLedger.length > txLedgerStart) transactionLedger.length = txLedgerStart;
      pack.next_ticket_to_sell = prevPosition;
      pack.remaining_tickets = prevRemaining;
      pack.tickets_sold = prevSold;
      pack.lifecycle_status = prevStatus;
      pack.completed_at = prevCompletedAt;
      pack.updated_at = prevUpdatedAt;
      throw ledgerErr;
    }

    pack.next_ticket_to_sell = nextPos;
    pack.remaining_tickets = nextRemaining;
    pack.tickets_sold = nextSold;
    pack.lifecycle_status = nextStatus;
    pack.completed_at = nextCompletedAt;
    pack.updated_at = nowIso;

    persistToDisk();

    return {
      success: true,
      pack,
      ticketsSold: qty,
      remainingTickets: pack.remaining_tickets,
      nextTicketToSell: pack.next_ticket_to_sell,
      isCompleted: completed
    };
  });
}

// ============================================================================
// 7. SHIFT RECONCILIATION FORMULA & ACCURACY
// Formula: Expected Closing Position = Opening Position + POS Tickets Sold
// ============================================================================

export async function reconcileShift({
  storeId,
  shiftId,
  closingScans = [], // Array of { packNumber, closingPosition, barcode }
  closedBy = 'cashier',
  posLoggedSalesByPack = {}, // { [packNumber]: soldCount }
  openingPositionsByPack = {} // Optional { [packNumber]: openingPosition }
}) {
  return withInventoryLock(async () => {
    if (!storeId || !shiftId) {
      throw new Error('Store ID and Shift ID are required for reconciliation.');
    }
    assertDbReadyForWrite('shift reconciliation');

    // Idempotency: Duplicate shift close check
    const existingReconciliation = inventoryState.reconciliations.find(
      r => r.shift_id === shiftId && r.store_id === storeId
    );
    if (existingReconciliation) {
      return {
        success: true,
        duplicate: true,
        message: `Shift #${shiftId} has already been reconciled. Returning original record.`,
        reconciliation: existingReconciliation
      };
    }

    const activePacks = inventoryState.storePacks.filter(
      p => p.store_id === storeId && p.lifecycle_status === 'ACTIVE'
    );

    const results = [];
    const discrepancies = [];
    let totalShiftSales = 0;

    for (const pack of activePacks) {
      const scan = closingScans.find(s => cleanPackNum(s.packNumber) === cleanPackNum(pack.pack_number));

      // Determine if shift uses POS-logged sales comparison (Method A) or Scan-derived sales (Method B)
      const hasPosRecordedSales = posLoggedSalesByPack && (posLoggedSalesByPack[pack.pack_number] !== undefined);
      const posSold = hasPosRecordedSales ? Number(posLoggedSalesByPack[pack.pack_number]) : null;

      // Opening next-ticket position for this shift
      const openingPos = (openingPositionsByPack[pack.pack_number] !== undefined && openingPositionsByPack[pack.pack_number] !== null)
        ? Number(openingPositionsByPack[pack.pack_number])
        : (pack.next_ticket_to_sell - (posSold || 0));

      const expectedClosingPos = hasPosRecordedSales ? (openingPos + posSold) : openingPos;

      if (!scan) {
        // Missing pack scan: flag as discrepancy, DO NOT mark empty or delete!
        const disc = {
          discrepancy_id: generateId('disc'),
          pack_id: pack.pack_id,
          pack_number: pack.pack_number,
          store_id: storeId,
          shift_id: shiftId,
          opening_position: openingPos,
          expected_position: expectedClosingPos,
          scanned_position: null,
          difference: 0,
          discrepancy_type: 'PACK_NOT_SCANNED',
          reason: `Active pack #${pack.pack_number} was not scanned at shift close. Position preserved.`,
          status: 'OPEN',
          created_at: new Date().toISOString()
        };
        inventoryState.discrepancies.push(disc);
        discrepancies.push(disc);

        results.push({
          packNumber: pack.pack_number,
          openingPosition: openingPos,
          posSold: posSold || 0,
          expectedClosingPosition: expectedClosingPos,
          closingPosition: null,
          difference: 0,
          reconciled: false,
          discrepancyType: 'PACK_NOT_SCANNED',
          remainingTickets: pack.remaining_tickets,
          status: pack.lifecycle_status
        });
        continue;
      }

      const closingPos = parseInt(scan.closingPosition, 10);

      // Validate closing position is not earlier than opening position
      if (isNaN(closingPos) || closingPos < openingPos) {
        const disc = {
          discrepancy_id: generateId('disc'),
          pack_id: pack.pack_id,
          pack_number: pack.pack_number,
          store_id: storeId,
          shift_id: shiftId,
          opening_position: openingPos,
          expected_position: expectedClosingPos,
          scanned_position: isNaN(closingPos) ? null : closingPos,
          difference: isNaN(closingPos) ? 0 : (closingPos - openingPos),
          discrepancy_type: 'CLOSING_BEFORE_OPENING',
          reason: `Invalid position: Closing position (${closingPos}) is earlier than opening position (${openingPos}). Automatic deduction blocked.`,
          status: 'OPEN',
          created_at: new Date().toISOString()
        };
        inventoryState.discrepancies.push(disc);
        discrepancies.push(disc);

        results.push({
          packNumber: pack.pack_number,
          openingPosition: openingPos,
          posSold: posSold || 0,
          expectedClosingPosition: expectedClosingPos,
          closingPosition: closingPos,
          difference: closingPos - expectedClosingPos,
          reconciled: false,
          discrepancyType: 'CLOSING_BEFORE_OPENING',
          remainingTickets: pack.remaining_tickets,
          status: pack.lifecycle_status
        });
        continue;
      }

      // Validate position does not exceed pack boundary
      const maxAllowedPos = pack.end_ticket + 1;
      if (closingPos > maxAllowedPos) {
        const disc = {
          discrepancy_id: generateId('disc'),
          pack_id: pack.pack_id,
          pack_number: pack.pack_number,
          store_id: storeId,
          shift_id: shiftId,
          opening_position: openingPos,
          expected_position: expectedClosingPos,
          scanned_position: closingPos,
          difference: closingPos - maxAllowedPos,
          discrepancy_type: 'POSITION_EXCEEDS_PACK',
          reason: `Closing position (${closingPos}) exceeds maximum pack ticket boundary (${maxAllowedPos}).`,
          status: 'OPEN',
          created_at: new Date().toISOString()
        };
        inventoryState.discrepancies.push(disc);
        discrepancies.push(disc);

        results.push({
          packNumber: pack.pack_number,
          openingPosition: openingPos,
          posSold: posSold || 0,
          expectedClosingPosition: expectedClosingPos,
          closingPosition: closingPos,
          difference: closingPos - expectedClosingPos,
          reconciled: false,
          discrepancyType: 'POSITION_EXCEEDS_PACK',
          remainingTickets: pack.remaining_tickets,
          status: pack.lifecycle_status
        });
        continue;
      }

      if (hasPosRecordedSales) {
        // Method A: Compare expected closing position with physically scanned position
        const expectedClosingPos = openingPos + posSold;

        if (closingPos === expectedClosingPos) {
          // Reconciled successfully! POS already deducted during sales -> 0 additional deduction
          results.push({
            packNumber: pack.pack_number,
            openingPosition: openingPos,
            posSold,
            expectedClosingPosition: expectedClosingPos,
            closingPosition: closingPos,
            difference: 0,
            reconciled: true,
            remainingTickets: pack.remaining_tickets,
            status: pack.lifecycle_status
          });
        } else {
          // Mismatch! e.g. Expected 61, Scan 60.
          // Flag discrepancy. DO NOT deduct another ticket or overwrite either record!
          const diff = closingPos - expectedClosingPos;
          const disc = {
            discrepancy_id: generateId('disc'),
            pack_id: pack.pack_id,
            pack_number: pack.pack_number,
            store_id: storeId,
            shift_id: shiftId,
            opening_position: openingPos,
            pos_sold: posSold,
            expected_position: expectedClosingPos,
            scanned_position: closingPos,
            difference: diff,
            discrepancy_type: 'RECONCILIATION_MISMATCH',
            reason: `Position mismatch: Expected closing position ${expectedClosingPos} (opening ${openingPos} + POS sold ${posSold}), but physically scanned ${closingPos}. Discrepancy of ${diff} ticket(s). Records preserved without automatic deduction.`,
            status: 'OPEN',
            created_at: new Date().toISOString()
          };
          inventoryState.discrepancies.push(disc);
          discrepancies.push(disc);

          results.push({
            packNumber: pack.pack_number,
            openingPosition: openingPos,
            posSold,
            expectedClosingPosition: expectedClosingPos,
            closingPosition: closingPos,
            difference: diff,
            reconciled: false,
            discrepancyType: 'RECONCILIATION_MISMATCH',
            discrepancyId: disc.discrepancy_id,
            remainingTickets: pack.remaining_tickets,
            status: pack.lifecycle_status
          });
        }
      } else {
        // Method B: Shift sales derived from physical opening & closing positions
        const shiftSold = closingPos - openingPos;
        if (shiftSold > pack.remaining_tickets) {
          const disc = {
            discrepancy_id: generateId('disc'),
            pack_id: pack.pack_id,
            pack_number: pack.pack_number,
            store_id: storeId,
            shift_id: shiftId,
            opening_position: openingPos,
            expected_position: openingPos,
            scanned_position: closingPos,
            difference: shiftSold - pack.remaining_tickets,
            discrepancy_type: 'OVERSELL_DISCREPANCY',
            reason: `Calculated shift sale (${shiftSold}) exceeds remaining tickets (${pack.remaining_tickets}).`,
            status: 'OPEN',
            created_at: new Date().toISOString()
          };
          inventoryState.discrepancies.push(disc);
          discrepancies.push(disc);
        } else {
          const prevNext = pack.next_ticket_to_sell;
          const prevRem = pack.remaining_tickets;
          const prevSold = pack.tickets_sold;
          const prevStatus = pack.lifecycle_status;
          const prevCompleted = pack.completed_at;
          const nextPos = closingPos;
          const nextRem = prevRem - shiftSold;
          const nextSold = prevSold + shiftSold;
          const nextStatus = nextRem === 0 ? 'DEPLETED' : prevStatus;
          const nextCompleted = nextRem === 0 ? new Date().toISOString() : prevCompleted;

          await execInvDbQuery(
            `UPDATE lottery_pack_inventory
             SET next_ticket_to_sell = ?, remaining_tickets = ?, tickets_sold = ?, lifecycle_status = ?, completed_at = ?
             WHERE pack_id = ? AND store_id = ?`,
            [nextPos, nextRem, nextSold, nextStatus, nextCompleted || null, pack.pack_id, storeId],
            'shift reconciliation update'
          );

          await appendLedgerEntry({
            pack_id: pack.pack_id,
            game_id: pack.game_id,
            store_id: storeId,
            previous_status: 'ACTIVE',
            new_status: nextStatus,
            previous_location: 'STORE',
            new_location: 'STORE',
            previous_position: openingPos,
            new_position: closingPos,
            quantity_before: prevRem,
            quantity_changed: -shiftSold,
            quantity_after: nextRem,
            transaction_type: 'SHIFT_RECONCILIATION',
            source_ref_id: shiftId,
            user_id: closedBy,
            reason: `Shift #${shiftId} reconciliation: position ${openingPos} -> ${closingPos} (${shiftSold} tickets)`
          });

          pack.next_ticket_to_sell = nextPos;
          pack.remaining_tickets = nextRem;
          pack.tickets_sold = nextSold;
          pack.lifecycle_status = nextStatus;
          pack.completed_at = nextCompleted;
          totalShiftSales += shiftSold;

          results.push({
            packNumber: pack.pack_number,
            openingPosition: openingPos,
            closingPosition: closingPos,
            soldCount: shiftSold,
            reconciled: true,
            remainingTickets: pack.remaining_tickets,
            status: pack.lifecycle_status
          });
        }
      }
    }

    const reconciliationRecord = {
      reconciliation_id: generateId('recon'),
      shift_id: shiftId,
      store_id: storeId,
      totalShiftSales,
      discrepancyCount: discrepancies.length,
      results,
      discrepancies,
      closed_by: closedBy,
      timestamp: new Date().toISOString()
    };

    inventoryState.reconciliations.push(reconciliationRecord);
    persistToDisk();

    return {
      success: true,
      reconciliation: reconciliationRecord
    };
  });
}

// ============================================================================
// 8. MANUAL ADJUSTMENTS & INVENTORY CORRECTIONS
// ============================================================================

export async function adjustPackInventory({
  storeId,
  packNumber,
  packId = null,
  newNextTicket,
  newRemaining,
  reason,
  adjustedBy = 'admin'
}) {
  return withInventoryLock(async () => {
    if (!storeId || (!packNumber && !packId)) {
      throw new Error('Store ID and Pack Identifier are required.');
    }
    if (!reason || !String(reason).trim()) {
      throw new Error('An authorized reason is required for manual inventory adjustments.');
    }
    assertDbReadyForWrite('inventory adjustment');

    const pack = requireStorePack({ storeId, packNumber, packId });
    const prevPos = pack.next_ticket_to_sell;
    const prevRemaining = pack.remaining_tickets;
    const prevStatus = pack.lifecycle_status;
    const prevCompletedAt = pack.completed_at;

    const targetNextTicket = newNextTicket !== undefined && newNextTicket !== null ? Number(newNextTicket) : prevPos;
    const targetRemaining = newRemaining !== undefined && newRemaining !== null ? Number(newRemaining) : (pack.total_tickets - (targetNextTicket - pack.start_ticket));

    if (targetRemaining < 0 || targetRemaining > pack.total_tickets) {
      throw new Error(`Invalid remaining tickets: ${targetRemaining}. Must be between 0 and ${pack.total_tickets}.`);
    }

    const nextSold = pack.total_tickets - targetRemaining;
    const nextStatus = (targetRemaining === 0 && prevStatus === 'ACTIVE') ? 'DEPLETED' : prevStatus;
    const nextCompletedAt = (targetRemaining === 0 && prevStatus === 'ACTIVE') ? new Date().toISOString() : prevCompletedAt;

    await withInvDbTransaction(async () => {
      await execInvDbQuery(
        `UPDATE lottery_pack_inventory
         SET next_ticket_to_sell = ?, remaining_tickets = ?, tickets_sold = ?, lifecycle_status = ?, completed_at = ?
         WHERE pack_id = ? AND store_id = ?`,
        [targetNextTicket, targetRemaining, nextSold, nextStatus, nextCompletedAt || null, pack.pack_id, storeId],
        'inventory adjustment update'
      );

      await appendLedgerEntry({
        pack_id: pack.pack_id,
        game_id: pack.game_id,
        store_id: storeId,
        previous_status: prevStatus,
        new_status: nextStatus,
        previous_location: 'STORE',
        new_location: 'STORE',
        previous_position: prevPos,
        new_position: targetNextTicket,
        quantity_before: prevRemaining,
        quantity_changed: targetRemaining - prevRemaining,
        quantity_after: targetRemaining,
        transaction_type: 'INVENTORY_ADJUSTMENT',
        user_id: adjustedBy,
        reason: `Manual inventory adjustment: ${reason}`
      });
    });

    pack.next_ticket_to_sell = targetNextTicket;
    pack.remaining_tickets = targetRemaining;
    pack.tickets_sold = nextSold;
    pack.lifecycle_status = nextStatus;
    pack.completed_at = nextCompletedAt;
    pack.updated_at = new Date().toISOString();

    persistToDisk();
    return { success: true, pack };
  });
}

// ============================================================================
// 9. DISCONTINUATION & RETURNS
// ============================================================================

export async function discontinuePack({
  storeId,
  packNumber,
  packId = null,
  reason,
  discontinuedBy = 'admin'
}) {
  return withInventoryLock(async () => {
    if (!storeId || (!packNumber && !packId)) {
      throw new Error('Store ID and Pack Identifier are required.');
    }
    assertDbReadyForWrite('pack discontinuation');

    const pack = requireStorePack({ storeId, packNumber, packId });
    const prevStatus = pack.lifecycle_status;
    await execInvDbQuery(
      `UPDATE lottery_pack_inventory SET lifecycle_status = 'DISCONTINUED' WHERE pack_id = ? AND store_id = ?`,
      [pack.pack_id, storeId],
      'pack discontinuation update'
    );

    await appendLedgerEntry({
      pack_id: pack.pack_id,
      game_id: pack.game_id,
      store_id: storeId,
      previous_status: prevStatus,
      new_status: 'DISCONTINUED',
      previous_location: 'STORE',
      new_location: 'STORE',
      previous_position: pack.next_ticket_to_sell,
      new_position: pack.next_ticket_to_sell,
      quantity_before: pack.remaining_tickets,
      quantity_changed: 0,
      quantity_after: pack.remaining_tickets,
      transaction_type: 'PACK_DISCONTINUED',
      user_id: discontinuedBy,
      reason: `Pack discontinued. Remaining tickets preserved: ${pack.remaining_tickets}. Reason: ${reason || 'Lottery end of game'}`
    });

    pack.lifecycle_status = 'DISCONTINUED';
    pack.updated_at = new Date().toISOString();

    persistToDisk();
    return { success: true, pack };
  });
}

export async function returnPackToWarehouse({
  storeId,
  packNumber,
  packId = null,
  reason,
  returnedBy = 'owner'
}) {
  return withInventoryLock(async () => {
    if (!storeId || (!packNumber && !packId)) {
      throw new Error('Store ID and Pack Identifier are required.');
    }
    assertDbReadyForWrite('pack return');

    const pack = requireStorePack({ storeId, packNumber, packId });
    const prevLocation = pack.physical_location;
    const prevStatus = pack.lifecycle_status;
    const warehousePack = inventoryState.centralWarehouse.find(
      p => p.pack_id === pack.pack_id && cleanPackNum(p.pack_number) === cleanPackNum(pack.pack_number)
    );
    await withInvDbTransaction(async () => {
      await execInvDbQuery(
        `UPDATE lottery_pack_inventory SET physical_location = 'RETURNED', lifecycle_status = 'DISCONTINUED' WHERE pack_id = ? AND store_id = ?`,
        [pack.pack_id, storeId],
        'pack return update'
      );

      if (warehousePack) {
        await execInvDbQuery(
          `UPDATE central_warehouse_inventory SET status = 'RETURNED' WHERE pack_id = ?`,
          [warehousePack.pack_id],
          'warehouse return update'
        );
      }

      await appendLedgerEntry({
        pack_id: pack.pack_id,
        game_id: pack.game_id,
        store_id: storeId,
        previous_status: prevStatus,
        new_status: 'DISCONTINUED',
        previous_location: prevLocation,
        new_location: 'RETURNED',
        previous_position: pack.next_ticket_to_sell,
        new_position: pack.next_ticket_to_sell,
        quantity_before: pack.remaining_tickets,
        quantity_changed: -pack.remaining_tickets,
        quantity_after: 0,
        transaction_type: 'PACK_RETURNED',
        user_id: returnedBy,
        reason: `Pack returned to warehouse. Reason: ${reason || 'Store return'}`
      });
    });

    pack.physical_location = 'RETURNED';
    pack.lifecycle_status = 'DISCONTINUED';
    pack.updated_at = new Date().toISOString();
    if (warehousePack) {
      warehousePack.status = 'RETURNED';
    }

    persistToDisk();
    return { success: true, pack };
  });
}

// ============================================================================
// 10. STORE-TO-STORE TRANSFERS (Single Physical Pack Guarantee)
// ============================================================================

export async function transferPackBetweenStores({
  fromStoreId,
  toStoreId,
  packNumber,
  packId = null,
  requestedBy = 'manager'
}) {
  return withInventoryLock(async () => {
    if (!fromStoreId || !toStoreId || (!packNumber && !packId)) {
      throw new Error('From Store, To Store, and Pack Number are required for transfer.');
    }
    assertDbReadyForWrite('pack transfer');

    const pack = requireStorePack({ storeId: fromStoreId, packNumber, packId });
    if (pack.lifecycle_status === 'ACTIVE') {
      throw new Error(`Cannot transfer active pack #${pack.pack_number} while loaded in a box. Remove or return it from the box first.`);
    }

    const transferId = generateId('txf');
    const prevStatus = pack.lifecycle_status;
    const transferRecord = {
      transfer_id: transferId,
      pack_id: pack.pack_id,
      pack_number: pack.pack_number,
      game_id: pack.game_id,
      from_store_id: fromStoreId,
      to_store_id: toStoreId,
      status: 'IN_TRANSIT',
      requested_by: requestedBy,
      created_at: new Date().toISOString()
    };

    await withInvDbTransaction(async () => {
      await execInvDbQuery(
        `UPDATE lottery_pack_inventory
         SET store_id = ?, physical_location = 'IN_TRANSIT', lifecycle_status = 'UNACTIVATED', box_number = NULL
         WHERE pack_id = ? AND store_id = ?`,
        [toStoreId, pack.pack_id, fromStoreId],
        'pack transfer update'
      );

      await appendLedgerEntry({
        pack_id: pack.pack_id,
        game_id: pack.game_id,
        store_id: fromStoreId,
        previous_status: prevStatus,
        new_status: 'UNACTIVATED',
        previous_location: 'STORE',
        new_location: 'IN_TRANSIT',
        previous_position: pack.next_ticket_to_sell,
        new_position: pack.next_ticket_to_sell,
        quantity_before: pack.remaining_tickets,
        quantity_changed: 0,
        quantity_after: pack.remaining_tickets,
        transaction_type: 'PACK_TRANSFERRED',
        source_ref_id: transferId,
        user_id: requestedBy,
        reason: `Transfer pack #${pack.pack_number} from ${fromStoreId} to ${toStoreId}`
      });
    });

    pack.physical_location = 'IN_TRANSIT';
    pack.store_id = toStoreId;
    pack.lifecycle_status = 'UNACTIVATED';
    pack.box_number = null;
    pack.updated_at = new Date().toISOString();
    inventoryState.transfers.push(transferRecord);

    persistToDisk();
    return { success: true, transfer: transferRecord, pack };
  });
}

// ============================================================================
// 11. BARCODE NORMALIZATION (NEXT_TICKET vs LAST_SOLD)
// ============================================================================

export function normalizeScannedPosition(rawInput, mode = 'NEXT_TICKET') {
  let ticketNum = null;
  let packNum = null;
  let gameNum = null;

  if (typeof rawInput === 'object' && rawInput !== null) {
    ticketNum = rawInput.ticketNumber !== undefined ? rawInput.ticketNumber : null;
    packNum = rawInput.packNumber || null;
    gameNum = rawInput.gameNumber || null;
  } else if (typeof rawInput === 'number') {
    ticketNum = rawInput;
  } else {
    const s = String(rawInput || '').trim();
    const digits = s.replace(/[^0-9]/g, '');
    if (digits.length === 14) {
      gameNum = digits.slice(0, 4);
      packNum = digits.slice(4, 10);
      ticketNum = parseInt(digits.slice(10, 13), 10);
    } else {
      const parsedNum = parseInt(digits, 10);
      if (!isNaN(parsedNum)) ticketNum = parsedNum;
    }
  }

  if (ticketNum === null || isNaN(ticketNum)) {
    return { isValid: false, normalizedNextTicket: null, raw: rawInput };
  }

  // If scanner captures LAST_TICKET_SOLD, the next ticket to sell is ticketNum + 1.
  // If scanner captures NEXT_TICKET_TO_SELL, it is ticketNum directly.
  const normalizedNextTicket = (mode === 'LAST_SOLD' || mode === 'LAST_TICKET_SOLD')
    ? (ticketNum + 1)
    : ticketNum;

  return {
    isValid: true,
    scannedTicket: ticketNum,
    normalizedNextTicket,
    mode,
    packNumber: packNum,
    gameNumber: gameNum,
    raw: rawInput
  };
}

// ============================================================================
// 12. EXISTING DATA MIGRATION ENGINE
// ============================================================================

export async function migrateExistingInventoryData({
  sourceDir = DATA_DIR,
  storeId = 'store_amigo',
  dryRun = false
} = {}) {
  const report = {
    migratedPacks: 0,
    skippedDuplicates: 0,
    flaggedIncomplete: 0,
    details: []
  };

  // 1. Read pos_state file for this store
  const posFile = path.join(sourceDir, `pos_state_${storeId}.json`);
  const legacyFile = path.join(sourceDir, 'pos_state.json');
  const targetFile = fs.existsSync(posFile) ? posFile : (fs.existsSync(legacyFile) ? legacyFile : null);

  if (!targetFile) {
    return { ...report, message: 'No legacy POS state file found to migrate.' };
  }

  try {
    const stateData = JSON.parse(fs.readFileSync(targetFile, 'utf8'));

    // Migrate Active Dispensers
    if (Array.isArray(stateData.slots)) {
      for (const slot of stateData.slots) {
        if (!slot || !slot.packNumber || slot.packNumber === '---' || slot.gameName === 'EMPTY') {
          continue;
        }

        const cleanPack = cleanPackNum(slot.packNumber);
        const gameId = String(slot.gameId || slot.barcodePrefix || '1001');

        // Prevent duplicate packs within this store only
        const alreadyExists = inventoryState.storePacks.some(
          p => p.store_id === storeId && p.game_id === gameId && cleanPackNum(p.pack_number) === cleanPack
        );
        if (alreadyExists) {
          report.skippedDuplicates++;
          continue;
        }

        // Validate complete records
        if (slot.currentTicket === null || slot.currentTicket === undefined || isNaN(Number(slot.currentTicket))) {
          report.flaggedIncomplete++;
          const disc = {
            discrepancy_id: generateId('disc_mig'),
            pack_id: `pack_${storeId}_${gameId}_${cleanPack}`,
            pack_number: cleanPack,
            store_id: storeId,
            expected_position: 0,
            scanned_position: null,
            difference: 0,
            discrepancy_type: 'INCOMPLETE_MIGRATION_RECORD',
            reason: `Legacy slot #${slot.boxNumber} has missing or NaN currentTicket. Position unverified.`,
            status: 'OPEN',
            created_at: new Date().toISOString()
          };
          if (!dryRun) inventoryState.discrepancies.push(disc);
          report.details.push({ pack: cleanPack, status: 'FLAGGED_INCOMPLETE' });
          continue;
        }

        const packSize = Number(slot.packSize) || 100;
        const currentTicket = Number(slot.currentTicket);
        const startTicket = Number(slot.startTicket) || 0;
        const endTicket = startTicket + packSize - 1;
        const ticketsSold = isOhioBackward(slot, stateData)
          ? Math.max(0, startTicket - currentTicket)
          : Math.max(0, currentTicket - startTicket);
        const remainingTickets = Math.max(0, packSize - ticketsSold);

        if (!dryRun) {
          const packId = `pack_${storeId}_${gameId}_${cleanPack}`;
          const packObj = {
            id: generateId('spk'),
            pack_id: packId,
            store_id: storeId,
            game_id: gameId,
            game_name: slot.gameName,
            pack_number: cleanPack,
            barcode: `${gameId}${cleanPack}0000`,
            ticket_price: Number(slot.price) || 1.00,
            total_tickets: packSize,
            start_ticket: startTicket,
            end_ticket: endTicket,
            next_ticket_to_sell: currentTicket,
            remaining_tickets: remainingTickets,
            tickets_sold: ticketsSold,
            lifecycle_status: remainingTickets === 0 ? 'DEPLETED' : 'ACTIVE',
            physical_location: 'STORE',
            box_number: slot.boxNumber,
            activated_at: new Date().toISOString(),
            activated_by: 'system_migration',
            completed_at: remainingTickets === 0 ? new Date().toISOString() : null,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString()
          };

          inventoryState.storePacks.push(packObj);
          await appendLedgerEntry({
            pack_id: packId,
            game_id: gameId,
            store_id: storeId,
            previous_status: null,
            new_status: packObj.lifecycle_status,
            previous_location: null,
            new_location: 'STORE',
            previous_position: startTicket,
            new_position: currentTicket,
            quantity_before: packSize,
            quantity_changed: -ticketsSold,
            quantity_after: remainingTickets,
            transaction_type: 'PACK_ACTIVATED',
            user_id: 'migration',
            reason: `Migrated from active POS Box #${slot.boxNumber}`
          });
        }
        report.migratedPacks++;
        report.details.push({ pack: cleanPack, status: 'MIGRATED_ACTIVE' });
      }
    }

    // Migrate In-Stock Storage Inventory
    if (Array.isArray(stateData.inStockInventory)) {
      for (const inv of stateData.inStockInventory) {
        if (!inv || !inv.packNumber) continue;

        const cleanPack = cleanPackNum(inv.packNumber);
        const gameId = String(inv.gameNumber ? String(inv.gameNumber).replace(/[^0-9]/g, '') : '1001') || '1001';

        const alreadyExists = inventoryState.storePacks.some(
          p => p.store_id === storeId && p.game_id === gameId && cleanPackNum(p.pack_number) === cleanPack
        );
        if (alreadyExists) {
          report.skippedDuplicates++;
          continue;
        }

        const packSize = Number(inv.packSizeNum) || 100;
        if (!dryRun) {
          const packId = `pack_${storeId}_${gameId}_${cleanPack}`;
          const packObj = {
            id: generateId('spk'),
            pack_id: packId,
            store_id: storeId,
            game_id: gameId,
            game_name: inv.gameName || 'Scratch Off Game',
            pack_number: cleanPack,
            barcode: `${gameId}${cleanPack}0000`,
            ticket_price: Number(inv.price) || 1.00,
            total_tickets: packSize,
            start_ticket: 0,
            end_ticket: packSize - 1,
            next_ticket_to_sell: 0,
            remaining_tickets: packSize,
            tickets_sold: 0,
            lifecycle_status: 'UNACTIVATED',
            physical_location: 'STORE',
            box_number: null,
            activated_at: null,
            activated_by: null,
            completed_at: null,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString()
          };

          inventoryState.storePacks.push(packObj);
          await appendLedgerEntry({
            pack_id: packId,
            game_id: gameId,
            store_id: storeId,
            previous_status: null,
            new_status: 'UNACTIVATED',
            previous_location: null,
            new_location: 'STORE',
            previous_position: 0,
            new_position: 0,
            quantity_before: 0,
            quantity_changed: packSize,
            quantity_after: packSize,
            transaction_type: 'PACK_RECEIVED_BY_STORE',
            user_id: 'migration',
            reason: 'Migrated from store reserve stock'
          });
        }
        report.migratedPacks++;
        report.details.push({ pack: cleanPack, status: 'MIGRATED_UNACTIVATED' });
      }
    }

    if (!dryRun) {
      persistToDisk();
    }
  } catch (err) {
    report.error = err.message;
  }

  return report;
}

// ============================================================================
// 13. INVENTORY REPORTS & AUDIT TRAIL
// ============================================================================

export function getPackHistory(packNumberOrId, storeId = null) {
  const cleanNum = cleanPackNum(packNumberOrId);
  const pack = inventoryState.storePacks.find(p => {
    if (storeId && p.store_id !== storeId) return false;
    return p.pack_id === packNumberOrId || cleanPackNum(p.pack_number) === cleanNum;
  });

  const packId = pack ? pack.pack_id : packNumberOrId;
  let history = transactionLedger.filter(t => {
    if (storeId && t.store_id !== storeId) return false;
    return t.pack_id === packId || (!pack && cleanPackNum(t.pack_id) === cleanNum);
  });

  return {
    pack: pack || null,
    history
  };
}

export function getStoreInventorySummary(storeId) {
  if (!storeId) {
    throw new Error('Store ID is required for inventory summary.');
  }
  if (inventoryState.storePacks.length === 0) {
    loadFromDisk();
  }

  const packs = inventoryState.storePacks.filter(p => p.store_id === storeId);

  const totalReceivedPacks = packs.length;
  const unactivatedPacks = packs.filter(p => p.lifecycle_status === 'UNACTIVATED').length;
  const activePacks = packs.filter(p => p.lifecycle_status === 'ACTIVE').length;
  const completedPacks = packs.filter(p => p.lifecycle_status === 'DEPLETED').length;
  const discontinuedPacks = packs.filter(p => p.lifecycle_status === 'DISCONTINUED').length;

  const totalRemainingTickets = packs
    .filter(p => p.lifecycle_status === 'UNACTIVATED' || p.lifecycle_status === 'ACTIVE')
    .reduce((sum, p) => sum + (p.remaining_tickets || 0), 0);

  const sellableTickets = packs
    .filter(p => p.lifecycle_status === 'ACTIVE')
    .reduce((sum, p) => sum + (p.remaining_tickets || 0), 0);

  const totalTicketsSold = packs.reduce((sum, p) => sum + (p.tickets_sold || 0), 0);

  const openDiscrepancies = inventoryState.discrepancies.filter(
    d => d.store_id === storeId && d.status === 'OPEN'
  ).length;

  return {
    storeId,
    totalReceivedPacks,
    unactivatedPacks,
    activePacks,
    completedPacks,
    discontinuedPacks,
    totalRemainingTickets,
    sellableTickets,
    totalTicketsSold,
    openDiscrepancies
  };
}

export function getStorePackInventory(storeId, filters = {}) {
  loadFromDisk();
  let list = inventoryState.storePacks.filter(p => p.store_id === storeId);
  if (filters.status) {
    list = list.filter(p => p.lifecycle_status === filters.status);
  }
  if (filters.gameId) {
    list = list.filter(p => p.game_id === String(filters.gameId));
  }
  return list;
}

export function getGameWiseInventory(storeId = null) {
  loadFromDisk();
  const packs = storeId
    ? inventoryState.storePacks.filter(p => p.store_id === storeId)
    : inventoryState.storePacks;

  const gameMap = {};

  for (const pack of packs) {
    if (!gameMap[pack.game_id]) {
      gameMap[pack.game_id] = {
        gameId: pack.game_id,
        gameName: pack.game_name,
        ticketPrice: pack.ticket_price,
        totalPacks: 0,
        unactivatedPacks: 0,
        activePacks: 0,
        completedPacks: 0,
        discontinuedPacks: 0,
        totalTickets: 0,
        remainingTickets: 0,
        soldTickets: 0
      };
    }

    const g = gameMap[pack.game_id];
    g.totalPacks += 1;
    if (pack.lifecycle_status === 'UNACTIVATED') g.unactivatedPacks += 1;
    if (pack.lifecycle_status === 'ACTIVE') g.activePacks += 1;
    if (pack.lifecycle_status === 'DEPLETED') g.completedPacks += 1;
    if (pack.lifecycle_status === 'DISCONTINUED') g.discontinuedPacks += 1;

    g.totalTickets += pack.total_tickets || 0;
    g.remainingTickets += pack.remaining_tickets || 0;
    g.soldTickets += pack.tickets_sold || 0;
  }

  return Object.values(gameMap);
}

export function getDiscrepancyReport(storeId = null) {
  let list = [...inventoryState.discrepancies];
  if (storeId) {
    list = list.filter(d => d.store_id === storeId);
  }
  return list;
}

export async function recordDiscrepancy({
  storeId,
  packNumber = '',
  packId = null,
  shiftId = null,
  expectedPosition = 0,
  scannedPosition = null,
  difference = 0,
  discrepancyType = 'POS_INVENTORY_MISMATCH',
  reason = ''
} = {}) {
  return withInventoryLock(async () => {
    const cleanNum = cleanPackNum(packNumber);
    const disc = {
      discrepancy_id: generateId('disc'),
      pack_id: packId || `pack_${storeId || 'unknown'}_${cleanNum || 'unknown'}`,
      pack_number: cleanNum,
      store_id: storeId || 'unknown',
      shift_id: shiftId,
      expected_position: Number(expectedPosition) || 0,
      scanned_position: scannedPosition !== null && scannedPosition !== undefined ? Number(scannedPosition) : null,
      difference: Number(difference) || 0,
      discrepancy_type: discrepancyType,
      reason: String(reason || ''),
      status: 'OPEN',
      created_at: new Date().toISOString()
    };
    inventoryState.discrepancies.push(disc);
    persistToDisk();
    return disc;
  });
}

export async function resolveDiscrepancy({
  discrepancyId,
  resolvedBy = 'admin',
  status = 'RESOLVED',
  notes = ''
}) {
  return withInventoryLock(async () => {
    const disc = inventoryState.discrepancies.find(d => d.discrepancy_id === discrepancyId);
    if (!disc) {
      throw new Error(`Discrepancy record #${discrepancyId} not found.`);
    }

    disc.status = status;
    disc.resolved_by = resolvedBy;
    disc.resolved_at = new Date().toISOString();
    disc.resolution_notes = notes;

    persistToDisk();
    return { success: true, discrepancy: disc };
  });
}

// ============================================================================
// 14. DURABLE POS OUTBOX & RETRY RECONCILIATION
// ============================================================================

export async function recordToOutbox(event) {
  const item = {
    outbox_id: generateId('obx'),
    idempotency_key: event.sourceRefId || generateId('pos_sale'),
    store_id: event.storeId || 'store_amigo',
    pack_number: cleanPackNum(event.packNumber),
    quantity: Number(event.quantity) || 1,
    cashier: event.cashier || 'master',
    barcode: event.barcode || null,
    status: 'PENDING',
    retry_count: 0,
    created_at: new Date().toISOString(),
    error: null
  };
  outboxQueue.push(item);
  persistToDisk();
  return item;
}

export async function processOutbox() {
  const pending = outboxQueue.filter(item => item.status === 'PENDING' || item.status === 'RETRY');
  const results = [];
  for (const item of pending) {
    try {
      const res = await recordTicketSale({
        storeId: item.store_id,
        packNumber: item.pack_number,
        quantity: item.quantity,
        sourceRefId: item.idempotency_key,
        cashier: item.cashier,
        barcode: item.barcode
      });
      item.status = 'PROCESSED';
      item.processed_at = new Date().toISOString();
      item.error = null;
      results.push({ id: item.outbox_id, success: true, res });
    } catch (err) {
      item.retry_count++;
      item.error = err.message;
      if (err.message && (err.message.includes('Insufficient') || err.message.includes('DEPLETED'))) {
        item.status = 'FAILED';
      } else {
        item.status = item.retry_count > 5 ? 'DEAD_LETTER' : 'RETRY';
      }
      results.push({ id: item.outbox_id, success: false, error: err.message });
    }
  }
  persistToDisk();
  return results;
}

export function getOutboxStatus() {
  return {
    total: outboxQueue.length,
    pending: outboxQueue.filter(i => i.status === 'PENDING' || i.status === 'RETRY').length,
    processed: outboxQueue.filter(i => i.status === 'PROCESSED').length,
    failed: outboxQueue.filter(i => i.status === 'FAILED' || i.status === 'DEAD_LETTER').length,
    items: [...outboxQueue]
  };
}

