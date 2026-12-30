import express from 'express';
import cors from 'cors';
import mysql from 'mysql2/promise';
import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import https from 'https';
import zlib from 'zlib';
import { fileURLToPath } from 'url';
import * as inventoryService from './inventoryService.js';
import { normalizeLotteryJurisdiction, resolveJurisdictionUpdate, parseStrictJurisdictionCode, resolveStrictStoreJurisdiction, DEFAULT_FIRST_TICKET_NUMBER } from './src/scel.js';
import { OHIO_FIRST_TICKET_NUMBER, isOhioBackward } from './src/ohio.js';
import { deduplicateSoldOutRecords, isSameSoldOutPackForBoxReport } from './src/lotteryEngine.js';
import {
  computeReportBoxSoldCount,
  calculateSoldOutRecordSalesAmount,
  resolveHistoricalShiftTotals,
  isStrictPackCollision,
  isPackNumberMatch,
  calculateExpectedDrawerCash,
  calculateSlotRemainingTickets,
  isCountUpOnly,
  generateShiftId,
  compareShiftRecency,
  isEntryInShiftWindow,
  collectPriorClosedPackState,
  findShiftIntegrityViolations,
  dropRemovedShifts,
  getSalesByScanDay,
  getShiftPeriodText,
  restoreOwnStoreName
} from './src/data.js';
import { getCorrectionsForShift, getScreenDayReportData, isSameBusinessDay } from './src/dayReportData.js';
import { sendMail, isMailConfigured, getMailConfigStatus, normalizeRecipients, MAX_REPORT_RECIPIENTS } from './src/server/mailer.js';
import { runNightlyIntegrityCheck, startNightlyIntegrityScheduler } from './src/server/integrityCheck.js';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const REAL_SERVER_DATA_DIR = path.resolve(path.join(__dirname, 'server_data'));
const HAS_EXPLICIT_DATA_DIR = Boolean(String(process.env.DATA_DIR || '').trim());
const DATA_DIR = HAS_EXPLICIT_DATA_DIR ? path.resolve(process.env.DATA_DIR) : REAL_SERVER_DATA_DIR;
const IS_TEST_PROCESS =
  process.env.NODE_ENV === 'test' ||
  process.env.IS_TEST_BACKEND === 'true' ||
  process.env.REQUIRE_TEST_DB === 'true' ||
  process.env.NO_SERVER_LISTEN === 'true' ||
  process.env.ALLOW_LOCAL_TEST_PAYMENT === 'true' ||
  process.env.ALLOW_JSON_ONLY_STORAGE === 'true' ||
  String(process.env.DB_NAME || process.env.MYSQLDATABASE || '').trim().toLowerCase() === 'jackpotlo_test' ||
  /\/jackpotlo_test(?:$|[?])/i.test(String(process.env.MYSQL_URL || process.env.DATABASE_URL || '')) ||
  (process.env.NODE_ENV !== 'production' &&
    ['127.0.0.1', 'localhost'].includes(String(process.env.HOST || '').trim().toLowerCase()) &&
    Boolean(String(process.env.PORT || process.env.SERVER_PORT || '').trim()) &&
    String(process.env.PORT || process.env.SERVER_PORT || '').trim() !== '3001') ||
  String(process.env.npm_lifecycle_event || '').includes('test') ||
  /[/\\]tests[/\\]|(?:^|[/\\])reproduce-[^/\\]*\.mjs$|\.test\.m?js$/i.test(process.argv[1] || '');
const pointsToRealServerData = process.platform === 'win32'
  ? DATA_DIR.toLowerCase() === REAL_SERVER_DATA_DIR.toLowerCase()
  : DATA_DIR === REAL_SERVER_DATA_DIR;
if (IS_TEST_PROCESS && (!HAS_EXPLICIT_DATA_DIR || pointsToRealServerData)) {
  throw new Error(
    `Refusing to run test with DATA_DIR pointing at real server_data (${REAL_SERVER_DATA_DIR}). ` +
    `Set process.env.DATA_DIR to a temporary directory before importing or spawning server.js.`
  );
}

const app = express();
const PORT = process.env.PORT || process.env.SERVER_PORT || 3001;

app.use(cors());
app.use(express.json({
  limit: '75mb',
  verify: (req, _res, buf) => {
    req.rawBody = buf;
  }
}));

// Number parsing utilities to ensure zero NaNs in database
const parseNum = (val, defaultVal = 0) => {
  if (val === null || val === undefined || val === '' || val === '-') return defaultVal;
  const n = parseFloat(String(val).replace(/[^0-9.-]/g, ''));
  return isNaN(n) ? defaultVal : n;
};

const parseIntSafe = (val, defaultVal = 0) => {
  if (val === null || val === undefined || val === '' || val === '-') return defaultVal;
  const n = parseInt(String(val).replace(/[^0-9-]/g, ''), 10);
  return isNaN(n) ? defaultVal : n;
};

// Store time: Georgia, South Carolina and Ohio are all US Eastern. Reports and emails use this clock,
// whatever the clock of the server computer is.
const STORE_TIME_ZONE = 'America/New_York';
const SERVER_TIME_ZONE = process.env.TZ || Intl.DateTimeFormat().resolvedOptions().timeZone;
const STORE_DATE_FORMAT = new Intl.DateTimeFormat('en-CA', { timeZone: STORE_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' });
// Runs the shared (browser) report code on the store's clock. fn must be synchronous: the server's own zone is put back at once.
const withStoreTime = (fn) => {
  process.env.TZ = STORE_TIME_ZONE;
  try {
    return fn();
  } finally {
    process.env.TZ = SERVER_TIME_ZONE;
  }
};

// Format a timestamp/ISO string into the store's local YYYY-MM-DD business date
// (avoids UTC midnight rollover pushing late-evening sales to the next calendar day).
const formatLocalBusinessDate = (val = null) => {
  if (typeof val === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(val.trim())) return val.trim();
  const d = val ? new Date(val) : new Date();
  if (isNaN(d.getTime())) return STORE_DATE_FORMAT.format(new Date());
  // A plain day without a time ("12/30/2026") is already the store's day
  if (typeof val === 'string' && !val.includes(':')) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }
  return STORE_DATE_FORMAT.format(d);
};

const buildShiftReportPersistencePayload = (h = {}, targetStoreId = 'store_amigo', fallbackStoreJur = null) => {
  const floatVal = parseNum(h.drawerFloat, 0);
  const resolvedTotals = resolveHistoricalShiftTotals(h);
  const lottoSales = parseNum(resolvedTotals.sales, 0);
  const onlineSales = parseNum(h.onlineSales, 0);
  const cashes = parseNum(h.cashes, 0);
  const onlineCashes = parseNum(h.onlineCashes, 0);
  const expectedCash = calculateExpectedDrawerCash({
    drawerFloat: floatVal,
    scratchSales: lottoSales,
    onlineSales,
    scratchCashes: cashes,
    onlineCashes
  });
  const actualCash = parseNum(h.actualCashCounted, expectedCash);
  const overShort = Number((actualCash - expectedCash).toFixed(2));
  const shiftDate = h.endedAt
    ? formatLocalBusinessDate(h.endedAt)
    : (h.startedAt ? formatLocalBusinessDate(h.startedAt) : formatLocalBusinessDate());
  const effectiveJur = parseStrictJurisdictionCode(h.lotteryJurisdiction || fallbackStoreJur) || null;
  const snapshotSlots = Array.isArray(h.slots) && h.slots.length > 0
    ? h.slots
    : (Array.isArray(h.slotsSnapshot) ? h.slotsSnapshot : []);
  const soldOutRows = Array.isArray(h.soldOutThisShift)
    ? h.soldOutThisShift
    : (Array.isArray(h.soldOutSnapshot) ? h.soldOutSnapshot : []);
  return {
    storeId: targetStoreId,
    shiftNumber: parseIntSafe(h.shiftNumber, 1),
    shiftDate,
    cashier: h.cashier || 'master',
    totalTicketsSold: parseIntSafe(resolvedTotals.tickets, 0),
    totalSalesRevenue: lottoSales,
    onlineSales,
    cashes,
    onlineCashes,
    drawerFloat: floatVal,
    actualCashCounted: actualCash,
    expectedCash,
    drawerOverShort: overShort,
    lotteryJurisdiction: effectiveJur,
    startedAt: h.startedAt || null,
    endedAt: h.endedAt || null,
    snapshotSlots,
    soldOutRows
  };
};

// Database configuration - Supports Railway MYSQL_URL/DATABASE_URL & individual DB_* / MYSQL* variables
function getDatabaseConfig() {
  const config = {
    host: process.env.DB_HOST || process.env.MYSQLHOST || 'localhost',
    user: process.env.DB_USER || process.env.MYSQLUSER || 'root',
    password: process.env.DB_PASSWORD || process.env.MYSQLPASSWORD || '',
    port: parseInt(process.env.DB_PORT || process.env.MYSQLPORT || '3306', 10),
    database: process.env.DB_NAME || process.env.MYSQLDATABASE || 'jackpotlo',
    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0,
    connectTimeout: 10000,
    enableKeepAlive: true,
    keepAliveInitialDelay: 10000,
    multipleStatements: true
  };

  const dbUrl = process.env.MYSQL_URL || process.env.DATABASE_URL;
  if (dbUrl) {
    try {
      const parsed = new URL(dbUrl);
      config.host = parsed.hostname;
      config.port = parseInt(parsed.port || '3306', 10);
      config.user = decodeURIComponent(parsed.username || 'root');
      config.password = decodeURIComponent(parsed.password || '');
      const pathDb = (parsed.pathname || '').replace(/^\//, '');
      if (pathDb) config.database = pathDb;
    } catch (e) {
      console.warn('Could not parse connection URL, falling back to individual parameters:', e.message);
    }
  }

  // Isolation Guard: Test backend must never connect to production databases
  const isTestBackend = process.env.IS_TEST_BACKEND === 'true' || process.env.REQUIRE_TEST_DB === 'true';
  if (isTestBackend) {
    if (config.database !== 'jackpotlo_test') {
      throw new Error(`DATABASE ISOLATION VIOLATION: IS_TEST_BACKEND is active, but target database is "${config.database}". Refusing to run against non-test database!`);
    }
  }

  // Load CA certificate if present for remote managed MySQL SSL connections (skip loopback unless explicitly required)
  const isLoopbackDb = config.host === 'localhost' || config.host === '127.0.0.1';
  const sslEnabled = process.env.DB_SSL !== 'false' && (!isLoopbackDb || process.env.DB_SSL_REQUIRED === 'true');
  const caCertPath = process.env.DB_SSL_CA || process.env.DB_SSL_CA_PATH || path.join(__dirname, 'ca.pem');
  if (sslEnabled && fs.existsSync(caCertPath)) {
    try {
      config.ssl = {
        ca: fs.readFileSync(caCertPath, 'utf8'),
        rejectUnauthorized: true
      };
    } catch (_) { }
  }

  return config;
}

const dbConfig = getDatabaseConfig();

let pool = null;
let isDbConnected = false;
let isDbInitialized = false;
let dbLastError = null;
let isDbConnecting = false;
let dbReconnectTimer = null;

function isFatalDbConnectionError(err) {
  if (!err) return false;
  if (err.fatal) return true;
  const code = String(err.code || '').toUpperCase();
  return ['ENOTFOUND', 'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'PROTOCOL_CONNECTION_LOST', 'PROTOCOL_ENQUEUE_AFTER_FATAL_ERROR', 'ER_SERVER_SHUTDOWN'].includes(code);
}

function markDatabaseOffline(err) {
  isDbConnected = false;
  dbLastError = err?.message || 'MySQL connection lost';
  inventoryService.initInventoryService(null, false);
}

function setMockDatabaseForTest(mockPool, connected = true) {
  if (process.env.IS_TEST_BACKEND !== 'true' && process.env.NODE_ENV !== 'test') {
    throw new Error('setMockDatabaseForTest is allowed only in test environments.');
  }
  pool = mockPool || null;
  isDbConnected = Boolean(mockPool && connected);
  isDbInitialized = isDbConnected;
  dbLastError = isDbConnected ? null : 'Test DB disabled';
  inventoryService.initInventoryService(pool, isDbConnected);
}

function parseDbBoxNumberOrNull(rawBox, isFullBook = false) {
  if (isFullBook || rawBox === null || rawBox === undefined || rawBox === '' || rawBox === '—') return null;
  const n = parseInt(String(rawBox).trim(), 10);
  return (!isNaN(n) && n > 0) ? n : null;
}

function isBadFieldDbErr(err) {
  const code = String(err?.code || '');
  const msg = String(err?.message || '');
  return code === 'ER_BAD_FIELD_ERROR' || err?.errno === 1054 || /Unknown column/i.test(msg);
}

function isBadNullBoxDbErr(err) {
  const code = String(err?.code || '');
  const msg = String(err?.message || '');
  return code === 'ER_BAD_NULL_ERROR' || err?.errno === 1048 || /cannot be null/i.test(msg);
}

async function insertDayBoxSaleRow(db, reportId, reportDate, row = {}) {
  const isFullBook = Boolean(row.isFullBookSale || String(row.box ?? row.boxNumber ?? '') === '—');
  const dbBoxNumber = parseDbBoxNumberOrNull(row.box ?? row.boxNumber, isFullBook);
  const fullBookFlag = (isFullBook || dbBoxNumber === null) ? 1 : 0;
  const baseParams = [
    reportId,
    reportDate,
    dbBoxNumber,
    row.name || row.game || '',
    row.pack,
    parseNum(row.price, 0),
    parseIntSafe(row.open, 0),
    parseIntSafe(row.close, 0),
    row.sold,
    parseNum(row.total, 0)
  ];
  try {
    await db.query(
      `INSERT INTO day_box_sales (
        report_id, date, box_number, game_name, pack_number, ticket_price,
        opening_ticket, closing_ticket, tickets_sold, sales_amount, is_full_book_sale
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [...baseParams, fullBookFlag]
    );
  } catch (err) {
    const missingCol = isBadFieldDbErr(err);
    const notNullBox = isBadNullBoxDbErr(err);
    if (!missingCol && !notNullBox) throw err;
    const legacySql = `INSERT INTO day_box_sales (
      report_id, date, box_number, game_name, pack_number, ticket_price,
      opening_ticket, closing_ticket, tickets_sold, sales_amount
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;
    if (missingCol) {
      try {
        await db.query(legacySql, baseParams);
        return;
      } catch (err2) {
        if (!isBadNullBoxDbErr(err2)) throw err2;
      }
    }
    const fallbackBox = dbBoxNumber === null ? 0 : dbBoxNumber;
    const paramsWithZeroBox = [baseParams[0], baseParams[1], fallbackBox, ...baseParams.slice(3)];
    if (!missingCol) {
      try {
        await db.query(
          `INSERT INTO day_box_sales (
            report_id, date, box_number, game_name, pack_number, ticket_price,
            opening_ticket, closing_ticket, tickets_sold, sales_amount, is_full_book_sale
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [...paramsWithZeroBox, fullBookFlag]
        );
        return;
      } catch (err3) {
        if (!isBadFieldDbErr(err3)) throw err3;
      }
    }
    await db.query(legacySql, paramsWithZeroBox);
  }
}

async function insertShiftBoxSaleRow(db, row = {}) {
  const isFullBook = Boolean(row.isFullBookSale || row.boxNumber === null || String(row.boxNumber ?? '') === '—');
  const dbBoxNumber = parseDbBoxNumberOrNull(row.boxNumber, isFullBook);
  const fullBookFlag = (isFullBook || dbBoxNumber === null) ? 1 : 0;
  const baseParams = [
    row.shiftId,
    row.shiftNumber,
    row.shiftDate,
    dbBoxNumber,
    row.gameName,
    String(row.gameNumber || ''),
    row.packNumber,
    parseNum(row.price, 0),
    row.startTicket || 0,
    row.closeTicket ?? 0,
    row.sold || 0,
    parseNum(row.amount, 0),
    row.isCountdown ? 1 : 0,
    row.isSoldOut ? 1 : 0,
    row.isReturned ? 1 : 0
  ];
  try {
    await db.query(
      `INSERT INTO shift_box_sales (
        shift_id, shift_number, date, box_number, game_name, game_number, pack_number,
        ticket_price, start_ticket, close_ticket, tickets_sold, sales_amount,
        is_countdown, is_sold_out, is_returned, is_full_book_sale
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [...baseParams, fullBookFlag]
    );
  } catch (err) {
    const missingCol = isBadFieldDbErr(err);
    const notNullBox = isBadNullBoxDbErr(err);
    if (!missingCol && !notNullBox) throw err;
    const legacySql = `INSERT INTO shift_box_sales (
      shift_id, shift_number, date, box_number, game_name, game_number, pack_number,
      ticket_price, start_ticket, close_ticket, tickets_sold, sales_amount,
      is_countdown, is_sold_out, is_returned
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;
    if (missingCol) {
      try {
        await db.query(legacySql, baseParams);
        return;
      } catch (err2) {
        if (!isBadNullBoxDbErr(err2)) throw err2;
      }
    }
    const fallbackBox = dbBoxNumber === null ? 0 : dbBoxNumber;
    const paramsWithZeroBox = [baseParams[0], baseParams[1], baseParams[2], fallbackBox, ...baseParams.slice(4)];
    if (!missingCol) {
      try {
        await db.query(
          `INSERT INTO shift_box_sales (
            shift_id, shift_number, date, box_number, game_name, game_number, pack_number,
            ticket_price, start_ticket, close_ticket, tickets_sold, sales_amount,
            is_countdown, is_sold_out, is_returned, is_full_book_sale
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [...paramsWithZeroBox, fullBookFlag]
        );
        return;
      } catch (err3) {
        if (!isBadFieldDbErr(err3)) throw err3;
      }
    }
    await db.query(legacySql, paramsWithZeroBox);
  }
}

function isDbPersistenceRequired() {
  return process.env.ALLOW_JSON_ONLY_STORAGE !== 'true';
}

// Initialize Database, Tables & Clean Views (Safe for local and cloud environments)
async function initDatabase() {
  if (isDbConnecting) return false;
  isDbConnecting = true;
  let candidatePool = null;
  try {
    // 1. In local non-production development only, attempt database creation if on localhost
    const isLocal = dbConfig.host === 'localhost' || dbConfig.host === '127.0.0.1';
    if (isLocal && process.env.NODE_ENV !== 'production') {
      try {
        const adminConn = await mysql.createConnection({
          host: dbConfig.host,
          user: dbConfig.user,
          password: dbConfig.password,
          port: dbConfig.port,
          connectTimeout: 10000
        });
        await adminConn.query(`CREATE DATABASE IF NOT EXISTS \`${dbConfig.database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;`);
        await adminConn.end();
      } catch (_) { }
    }

    // Close previous pool cleanly before reconnecting
    if (pool) {
      try { await pool.end(); } catch (_) { }
      pool = null;
    }

    // 2. Connect pool directly to target database and verify socket immediately
    candidatePool = mysql.createPool(dbConfig);
    await candidatePool.query('SELECT 1');
    pool = candidatePool;

    // 3. Execute safe schema.sql (uses CREATE TABLE IF NOT EXISTS)
    const schemaPath = path.join(__dirname, 'schema.sql');
    if (fs.existsSync(schemaPath)) {
      const schemaSql = fs.readFileSync(schemaPath, 'utf8');
      await pool.query(schemaSql);
      console.log('✅ [MySQL] Enterprise database schema and human-readable views verified.');
    }

    // 4. Run automatic data migration & purge empty boxes BEFORE accepting DB-ready traffic
    await migrateCleanData(pool);

    // 5. Hydrate central state from persistent MySQL tables BEFORE reporting connected
    await syncAdminStateFromDatabase(pool);

    isDbConnected = true;
    isDbInitialized = true;
    dbLastError = null;
    inventoryService.initInventoryService(pool, true);
    await inventoryService.hydrateInventoryFromDatabase();
    console.log(`✅ [MySQL] Connected & synchronized with database "${dbConfig.database}" at ${dbConfig.host}:${dbConfig.port}`);
    return true;
  } catch (err) {
    if (candidatePool && candidatePool !== pool) {
      try { await candidatePool.end(); } catch (_) { }
    }
    isDbConnected = false;
    isDbInitialized = false;
    dbLastError = err.message;
    inventoryService.initInventoryService(null, false);
    console.warn(`⚠️ [MySQL] Connection error at ${dbConfig.host}:${dbConfig.port}: ${err.message}`);
    return false;
  } finally {
    isDbConnecting = false;
  }
}

function startDbReconnectLoop() {
  if (dbReconnectTimer) return;
  dbReconnectTimer = setInterval(async () => {
    if (isDbConnecting) return;
    if (!isDbConnected || !pool) {
      await initDatabase();
      return;
    }
    try {
      await pool.query('SELECT 1');
    } catch (err) {
      markDatabaseOffline(err);
      await initDatabase();
    }
  }, 15000);
  if (dbReconnectTimer.unref) dbReconnectTimer.unref();
}

const ADMIN_TEST_STORES = [
  {
    storeId: 'store_admin_test_ga',
    storeName: 'Admin Test Store (GA)',
    ownerUsername: 'admin',
    retailerNumber: 'GA-TEST',
    address: '',
    phone: '',
    reportEmail: '',
    totalBoxes: 65,
    authorizationStatus: 'APPROVED',
    operationalStatus: 'ACTIVE',
    subscriptionStatus: 'ACTIVE',
    documentStatus: 'APPROVED',
    retailerAuthStatus: 'VALID',
    softwareAccessStatus: 'ACTIVE',
    lotteryJurisdiction: 'GA',
    lotteryState: 'GA',
    isTestStore: true
  },
  {
    storeId: 'store_admin_test_sc',
    storeName: 'Admin Test Store (SC)',
    ownerUsername: 'admin',
    retailerNumber: 'SC-TEST',
    address: '',
    phone: '',
    reportEmail: '',
    totalBoxes: 65,
    authorizationStatus: 'APPROVED',
    operationalStatus: 'ACTIVE',
    subscriptionStatus: 'ACTIVE',
    documentStatus: 'APPROVED',
    retailerAuthStatus: 'VALID',
    softwareAccessStatus: 'ACTIVE',
    lotteryJurisdiction: 'SC',
    lotteryState: 'SC',
    isTestStore: true
  },
  {
    storeId: 'store_admin_test_oh',
    storeName: 'Admin Test Store (OH)',
    ownerUsername: 'admin',
    retailerNumber: 'OH-TEST',
    address: '',
    phone: '',
    reportEmail: '',
    totalBoxes: 65,
    authorizationStatus: 'APPROVED',
    operationalStatus: 'ACTIVE',
    subscriptionStatus: 'ACTIVE',
    documentStatus: 'APPROVED',
    retailerAuthStatus: 'VALID',
    softwareAccessStatus: 'ACTIVE',
    lotteryJurisdiction: 'OH',
    lotteryState: 'OH',
    isTestStore: true
  }
];
const ADMIN_TEST_STORE_IDS = new Set(ADMIN_TEST_STORES.map(s => s.storeId));
const ADMIN_EDIT_UNLOCK_MS = 30 * 60 * 1000;
const adminStoreEditUnlocks = new Map();

function isAdminTestStoreId(storeId) {
  return ADMIN_TEST_STORE_IDS.has(String(storeId || '').trim());
}

function isTestStoreRecord(storeRec, storeId = null) {
  return Boolean(storeRec?.isTestStore) || isAdminTestStoreId(storeId || storeRec?.storeId);
}

function isNonClientWriteProtectedStore(storeId, storeRec = null) {
  const sid = String(storeId || '').trim();
  return sid === 'store_admin' || isTestStoreRecord(storeRec, sid);
}

function getAdminUnlockMapKey(req, storeId) {
  const adminKey = String(req?.adminSession?.jti || req?.adminSession?.username || 'admin').trim().toLowerCase();
  return `${adminKey}:${String(storeId || '').trim()}`;
}

function getAdminEditUnlock(req, storeId) {
  const key = getAdminUnlockMapKey(req, storeId);
  const entry = adminStoreEditUnlocks.get(key);
  if (!entry) return null;
  if (Date.now() >= Number(entry.expiresAt || 0)) {
    adminStoreEditUnlocks.delete(key);
    return null;
  }
  return entry;
}

function checkAdminWritableStore(req, res, storeId) {
  if (!req.adminSession) return true;
  const sid = String(storeId || '').trim();
  if (!sid) return true;
  const st = getAdminState();
  const storeRec = (st.stores || []).find(s => s && s.storeId === sid) || null;
  if (isNonClientWriteProtectedStore(sid, storeRec)) return true;
  const unlock = getAdminEditUnlock(req, sid);
  if (!unlock) {
    res.status(403).json({
      success: false,
      code: 'READ_ONLY_CLIENT_STORE',
      storeId: sid,
      message: 'REAL CLIENT STORE: view only. Enable editing (unlocks for 30 minutes) before making changes.'
    });
    return false;
  }
  if (!req._adminRealStoreWriteLogged) {
    req._adminRealStoreWriteLogged = true;
    recordAuditEvent(st, {
      adminUsername: req.adminSession?.username || 'admin',
      actorRole: 'ADMIN',
      actionType: 'ADMIN_REAL_STORE_WRITE',
      targetEntity: 'stores',
      targetId: sid,
      storeId: sid,
      details: {
        method: req.method,
        path: req.path,
        unlockExpiresAt: new Date(unlock.expiresAt).toISOString()
      }
    });
    saveAdminState(st);
  }
  return true;
}

function ensureAdminTestStores(st, { persist = false } = {}) {
  if (!st || !Array.isArray(st.stores)) return false;
  let changed = false;
  for (const tpl of ADMIN_TEST_STORES) {
    const idx = st.stores.findIndex(s => s && s.storeId === tpl.storeId);
    if (idx < 0) {
      st.stores.push({ ...tpl });
      changed = true;
    } else {
      const cur = st.stores[idx];
      const patch = {};
      if (!cur.isTestStore) patch.isTestStore = true;
      if (cur.ownerUsername !== 'admin') patch.ownerUsername = 'admin';
      if (cur.retailerAuthStatus !== 'VALID') patch.retailerAuthStatus = 'VALID';
      if (cur.authorizationStatus !== 'APPROVED') patch.authorizationStatus = 'APPROVED';
      if (cur.operationalStatus !== 'ACTIVE') patch.operationalStatus = 'ACTIVE';
      if (cur.subscriptionStatus !== 'ACTIVE') patch.subscriptionStatus = 'ACTIVE';
      if (cur.documentStatus !== 'APPROVED') patch.documentStatus = 'APPROVED';
      if (cur.softwareAccessStatus !== 'ACTIVE') patch.softwareAccessStatus = 'ACTIVE';
      if (cur.lotteryJurisdiction !== tpl.lotteryJurisdiction) patch.lotteryJurisdiction = tpl.lotteryJurisdiction;
      if (cur.lotteryState !== tpl.lotteryState) patch.lotteryState = tpl.lotteryState;
      if (Object.keys(patch).length > 0) {
        st.stores[idx] = { ...cur, ...patch };
        changed = true;
      }
    }
    if (persist) {
      try {
        const posPath = getPosStateFilePath(tpl.storeId);
        if (!fs.existsSync(posPath)) {
          writeJsonFileAtomic(posPath, JSON.stringify(buildCleanStorePosState({
            storeId: tpl.storeId,
            storeName: tpl.storeName,
            totalBoxes: tpl.totalBoxes,
            lotteryJurisdiction: tpl.lotteryJurisdiction,
            lotteryState: tpl.lotteryState
          }), null, 2));
        }
      } catch (_) { }
    }
  }
  if (persist && changed && !adminStateFileCorrupt) {
    saveAdminState(st);
  }
  return changed;
}

function shortenEmailError(err) {
  const cleaned = String(err || '').replace(/\s+/g, ' ').trim();
  if (!cleaned) return '';
  return cleaned.length > 60 ? `${cleaned.slice(0, 57)}...` : cleaned;
}

function formatEmailFailureLabel(lastError) {
  const shortErr = shortenEmailError(lastError);
  return shortErr ? `Email failed: ${shortErr}` : 'Email failed';
}

// Hydrates in-memory cache with database-backed stores, catalog, and admins so state survives container restarts
async function syncAdminStateFromDatabase(db) {
  try {
    const st = getAdminState();

    // Sync admin users
    try {
      const [adminRows] = await db.query('SELECT * FROM admin_users');
      if (adminRows.length > 0) {
        adminRows.forEach(row => {
          const existing = st.admins.find(a => (a.username || '').toLowerCase() === (row.username || '').toLowerCase());
          if (existing) {
            existing.password_hash = row.password_hash;
            existing.full_name = row.full_name || existing.full_name;
            existing.email = row.email || existing.email;
            existing.is_active = row.is_active;
          } else {
            st.admins.push({
              id: row.id,
              username: row.username,
              password_hash: row.password_hash,
              full_name: row.full_name,
              email: row.email,
              role: row.role || 'SUPER_ADMIN',
              is_active: row.is_active
            });
          }
        });
      }
    } catch (_) { }

    // Sync stores (including separated compliance, subscription, suspension & tokenVersion columns)
    let hadStoreDbReadOk = false;
    try {
      // SENIOR DEVELOPER APPROVAL REQUIRED BEFORE DEPLOY:
      // Reads first_ticket_number, numbering_direction, and tickets_per_pack from lottery_states.
      const [stateRows] = await db.query('SELECT * FROM lottery_states').catch(() => [[]]);
      stateRows.forEach(row => upsertLotteryStateInMemory(st, {
        code: row.code,
        name: row.name,
        bookDigits: Number(row.book_digits),
        barcodeRule: row.barcode_rule,
        isActive: Boolean(row.is_active),
        ...(row.first_ticket_number !== undefined && row.first_ticket_number !== null && Number.isFinite(Number(row.first_ticket_number)) ? { firstTicketNumber: Number(row.first_ticket_number) } : {}),
        ...(typeof row.numbering_direction === 'string' && /^(ASC|DESC)$/i.test(row.numbering_direction.trim()) ? { numberingDirection: row.numbering_direction.trim().toUpperCase() } : {}),
        ...(Number(row.tickets_per_pack) > 0 ? { ticketsPerPack: Number(row.tickets_per_pack) } : {})
      }));

      const [storeRows] = await db.query('SELECT * FROM stores');
      hadStoreDbReadOk = true;
      if (storeRows.length > 0) {
        storeRows.forEach(row => {
          const idx = st.stores.findIndex(s => s.storeId === row.store_id);
          const merged = applyStoreDbRow(idx >= 0 ? { ...st.stores[idx] } : {}, row);
          if (idx >= 0) {
            st.stores[idx] = merged;
          } else {
            st.stores.push(merged);
          }
        });
      }
      if (hadStoreDbReadOk) {
        ensureAdminTestStores(st, { persist: true });
        for (const ts of ADMIN_TEST_STORES) {
          await db.query(
            `INSERT IGNORE INTO stores (store_id, store_name, owner_username, retailer_number, address, phone, total_boxes, authorization_status, operational_status, subscription_status, document_status, retailer_auth_status, software_access_status, lottery_jurisdiction, lottery_state)
             VALUES (?, ?, 'admin', ?, '', '', 65, 'APPROVED', 'ACTIVE', 'ACTIVE', 'APPROVED', 'VALID', 'ACTIVE', ?, ?)`,
            [ts.storeId, ts.storeName, ts.retailerNumber, ts.lotteryJurisdiction, ts.lotteryState]
          ).catch(() => { });
          await db.query(
            `INSERT IGNORE INTO store_pos_state (store_id, state_data) VALUES (?, ?)`,
            [ts.storeId, JSON.stringify(buildCleanStorePosState({ storeId: ts.storeId, storeName: ts.storeName, totalBoxes: 65, lotteryJurisdiction: ts.lotteryJurisdiction, lotteryState: ts.lotteryState }))]
          ).catch(() => { });
        }
      }
    } catch (_) { }

    // Sync store applications
    try {
      const [appRows] = await db.query('SELECT * FROM store_applications ORDER BY id DESC LIMIT 200');
      if (appRows.length > 0) {
        if (!Array.isArray(st.applications)) st.applications = [];
        appRows.forEach(row => {
          let docs = [];
          let licenseFiles = [];
          let subscription = null;
          try { docs = typeof row.documents === 'string' ? JSON.parse(row.documents) : (row.documents || []); } catch (_) { }
          try { if (row.license_files_json) licenseFiles = JSON.parse(row.license_files_json); } catch (_) { }
          try { if (row.subscription_json) subscription = typeof row.subscription_json === 'string' ? JSON.parse(row.subscription_json) : row.subscription_json; } catch (_) { }
          const appKey = row.app_id || `db_app_${row.id}`;
          const appObj = {
            id: appKey,
            storeId: row.store_id,
            storeName: row.store_name,
            applicantName: row.applicant_name,
            ownerUsername: row.owner_username || '',
            applicantEmail: row.applicant_email || '',
            applicantPhone: row.applicant_phone || '',
            businessTaxId: row.business_tax_id || '',
            lotteryRetailerId: row.lottery_retailer_id || '',
            licenseExpiry: row.license_expiry || '',
            address: row.address || '',
            documentsUrl: row.documents_url || '',
            applicantNotes: row.applicant_notes || '',
            documents: Array.isArray(docs) ? docs : [],
            licenseFiles: Array.isArray(licenseFiles) ? licenseFiles : [],
            subscription,
            documentStatus: row.document_status || (row.status === 'APPROVED' ? 'APPROVED' : (row.status === 'MORE_INFO_REQUIRED' ? 'ACTION_REQUIRED' : 'PENDING_REVIEW')),
            retailerAuthStatus: row.retailer_auth_status || 'PENDING_VERIFICATION',
            status: row.status || 'PENDING',
            adminNotes: row.admin_notes || '',
            reviewedBy: row.reviewed_by || null,
            reviewedAt: row.reviewed_at || null,
            resubmissionCount: Number(row.resubmission_count) || 0,
            resubmittedAt: row.resubmitted_at || null,
            createdAt: row.created_at ? new Date(row.created_at).toISOString() : new Date().toISOString()
          };
          const idx = st.applications.findIndex(a => a.id === appKey || (a.storeId && a.storeId === row.store_id));
          if (idx >= 0) {
            st.applications[idx] = { ...st.applications[idx], ...appObj, licenseFiles: appObj.licenseFiles.length ? appObj.licenseFiles : (st.applications[idx].licenseFiles || []) };
          } else {
            st.applications.push(appObj);
          }
        });
      }
    } catch (_) { }

    // Sync payment transactions
    try {
      const [payRows] = await db.query('SELECT * FROM payment_transactions ORDER BY id DESC LIMIT 300');
      if (payRows.length > 0) {
        st.paymentTransactions = payRows.map(r => ({
          paymentRef: r.payment_ref,
          provider: r.provider,
          providerEventId: r.provider_event_id,
          storeId: r.store_id,
          planId: r.plan_id,
          billingCycle: r.billing_cycle,
          amountCents: Number(r.amount_cents) || 0,
          currency: r.currency || 'usd',
          paymentStatus: r.payment_status,
          consumed: Boolean(r.consumed),
          consumedAt: r.consumed_at || null
        }));
      }
    } catch (_) { }

    // Sync audit logs
    try {
      const [auditRows] = await db.query('SELECT * FROM admin_audit_logs ORDER BY created_at DESC LIMIT 200');
      if (auditRows.length > 0) {
        if (!Array.isArray(st.auditLogs)) st.auditLogs = [];
        auditRows.forEach(r => {
          if (!st.auditLogs.some(x => x.id === r.id)) {
            let details = {};
            try { details = r.details_json ? JSON.parse(r.details_json) : {}; } catch (_) { }
            st.auditLogs.push({
              id: r.id,
              adminUsername: r.admin_username,
              actorRole: r.actor_role,
              actionType: r.action_type,
              targetEntity: r.target_entity,
              targetId: r.target_id,
              storeId: r.store_id,
              details,
              createdAt: r.created_at
            });
          }
        });
      }
    } catch (_) { }

    // Sync store users
    try {
      const [userRows] = await db.query('SELECT * FROM store_users');
      if (userRows.length > 0) {
        if (!Array.isArray(st.storeUsers)) st.storeUsers = [];
        userRows.forEach(row => {
          const userObj = {
            id: row.id,
            storeId: row.store_id,
            username: row.username,
            email: row.email,
            normalizedEmail: row.normalized_email || (row.email ? row.email.toLowerCase().trim() : ''),
            passwordHash: row.password_hash,
            fullName: row.full_name,
            role: row.role || 'STORE_USER',
            accountStatus: row.account_status || 'APPROVED',
            isActive: Boolean(row.is_active),
            approvedBy: row.approved_by,
            approvedAt: row.approved_at,
            ...(row.tour_seen !== undefined && row.tour_seen !== null ? { tourSeen: Boolean(Number(row.tour_seen)) } : {})
          };
          const idx = st.storeUsers.findIndex(u => u.id === row.id || (u.storeId === row.store_id && u.username === row.username));
          if (idx >= 0) {
            st.storeUsers[idx] = { ...st.storeUsers[idx], ...userObj };
          } else {
            st.storeUsers.push(userObj);
          }
        });
      }
    } catch (_) { }

    // Sync catalog
    try {
      const [catRows] = await db.query('SELECT * FROM lottery_ticket_catalog');
      if (catRows.length > 0) {
        catRows.forEach(row => {
          const idx = st.catalog.findIndex(g => g.gameId === row.game_id);
          const gameObj = {
            gameId: row.game_id,
            gameCode: row.game_code || row.game_id,
            gameName: row.game_name,
            price: Number(row.price),
            packSize: Number(row.pack_size),
            packValue: Number(row.pack_value),
            isActive: Boolean(row.is_active)
          };
          if (idx >= 0) {
            st.catalog[idx] = { ...st.catalog[idx], ...gameObj };
          } else {
            st.catalog.push(gameObj);
          }
        });
      }
    } catch (_) { }

    // Hydrate admin sub-collections & legacy registered_users from MySQL KV if local file was absent/wiped
    let hadKvSnapshot = false;
    let hadKvDbReadOk = false;
    try {
      const [kvRows] = await db.query(
        "SELECT state_key, state_json FROM platform_state_kv WHERE state_key IN ('admin_state_snapshot', 'registered_users')"
      );
      hadKvDbReadOk = true;
      for (const kv of (kvRows || [])) {
        if (!kv?.state_json) continue;
        try {
          const parsed = JSON.parse(kv.state_json);
          if (kv.state_key === 'admin_state_snapshot' && parsed && typeof parsed === 'object') {
            hadKvSnapshot = true;
            for (const listKey of ['ticketRequests', 'approvedTickets', 'allocations', 'feedback']) {
              if (Array.isArray(parsed[listKey]) && (!Array.isArray(st[listKey]) || st[listKey].length === 0)) {
                st[listKey] = parsed[listKey];
              }
            }
            if (Array.isArray(parsed.lotteryStates)) {
              for (const snapState of parsed.lotteryStates) {
                if (!snapState || !snapState.code) continue;
                const codeKey = String(snapState.code).trim().toUpperCase();
                const existingState = getLotteryStates(st).find(s => s.code === codeKey);
                upsertLotteryStateInMemory(st, {
                  ...(existingState || snapState),
                  code: codeKey,
                  ...(existingState?.firstTicketNumber === undefined && snapState.firstTicketNumber !== undefined && snapState.firstTicketNumber !== null && Number.isFinite(Number(snapState.firstTicketNumber)) ? { firstTicketNumber: Number(snapState.firstTicketNumber) } : {}),
                  ...(!existingState?.numberingDirection && typeof snapState.numberingDirection === 'string' && /^(ASC|DESC)$/i.test(snapState.numberingDirection.trim()) ? { numberingDirection: snapState.numberingDirection.trim().toUpperCase() } : {}),
                  ...(!(Number(existingState?.ticketsPerPack) > 0) && Number(snapState.ticketsPerPack) > 0 ? { ticketsPerPack: Number(snapState.ticketsPerPack) } : {})
                });
              }
            }
          } else if (kv.state_key === 'registered_users' && Array.isArray(parsed) && !fs.existsSync(USERS_FILE)) {
            writeJsonFileAtomic(USERS_FILE, JSON.stringify(parsed, null, 2));
          }
        } catch (_) { }
      }
    } catch (_) { }

    if (adminStateFileCorrupt) {
      if (hadStoreDbReadOk && hadKvDbReadOk && hadKvSnapshot) {
        saveAdminState(st, { allowOverwriteRecovered: true });
      } else {
        console.error('❌ admin_state.json is corrupt and MySQL snapshot hydration was incomplete — refusing to overwrite admin_state.json or platform_state_kv.');
      }
    } else if (hadStoreDbReadOk && hadKvDbReadOk) {
      saveAdminState(st);
    } else {
      console.warn('⚠️ Partial DB read during boot hydration — skipped overwriting admin_state.json / admin_state_snapshot.');
    }
  } catch (err) {
    console.warn('Notice syncing database state on boot:', err.message);
  }
}

// MySQL 8.0 & MariaDB safe column migration helper
async function ensureColumn(db, tableName, colName, colDef) {
  try {
    const [rows] = await db.query(
      `SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ? LIMIT 1`,
      [tableName, colName]
    );
    if (!rows || rows.length === 0) {
      await db.query(`ALTER TABLE \`${tableName}\` ADD COLUMN \`${colName}\` ${colDef}`);
    }
  } catch (err) {
    console.warn(`Notice migrating ${tableName}.${colName}:`, err.message);
  }
}

async function ensureNullableBoxNumberColumn(db, tableName) {
  try {
    const [rows] = await db.query(
      `SELECT IS_NULLABLE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = 'box_number' LIMIT 1`,
      [tableName]
    );
    if (rows && rows.length > 0 && String(rows[0].IS_NULLABLE || '').toUpperCase() === 'NO') {
      await db.query(`ALTER TABLE \`${tableName}\` MODIFY COLUMN \`box_number\` INT NULL`);
    }
  } catch (err) {
    console.warn(`Notice migrating nullable box_number on ${tableName}:`, err.message);
  }
}

// Automatic Data Migration Helper - Purges empty boxes and ensures schema/columns exist
async function migrateCleanData(db) {
  try {
    // 1. Ensure core & compliance tables/columns exist safely across MySQL 8.0 and MariaDB
    await ensureNullableBoxNumberColumn(db, 'day_box_sales');
    await ensureNullableBoxNumberColumn(db, 'shift_box_sales');
    await ensureColumn(db, 'day_box_sales', 'date', "VARCHAR(20) NOT NULL DEFAULT ''");
    await ensureColumn(db, 'day_box_sales', 'is_full_book_sale', 'TINYINT(1) NOT NULL DEFAULT 0');
    await ensureColumn(db, 'shift_box_sales', 'date', "VARCHAR(30) NOT NULL DEFAULT ''");
    await ensureColumn(db, 'shift_box_sales', 'is_full_book_sale', 'TINYINT(1) NOT NULL DEFAULT 0');
    await ensureColumn(db, 'active_dispensers', 'date', "DATE NOT NULL DEFAULT (CURRENT_DATE)");
    await ensureColumn(db, 'store_inventory', 'store_id', "VARCHAR(60) NOT NULL DEFAULT 'store_amigo'");
    await ensureColumn(db, 'daily_reports', 'store_id', "VARCHAR(60) NOT NULL DEFAULT 'store_amigo'");
    await ensureColumn(db, 'daily_reports', 'client_report_id', 'VARCHAR(120) NULL');
    await ensureColumn(db, 'daily_reports', 'online_cashes', 'DECIMAL(10, 2) NOT NULL DEFAULT 0.00');
    await ensureColumn(db, 'daily_reports', 'lottery_jurisdiction', 'VARCHAR(10) NULL');
    await ensureColumn(db, 'shift_reports', 'store_id', "VARCHAR(60) NOT NULL DEFAULT 'store_amigo'");
    await ensureColumn(db, 'shift_reports', 'client_report_id', 'VARCHAR(120) NULL');
    await ensureColumn(db, 'shift_reports', 'online_sales', 'DECIMAL(10, 2) NOT NULL DEFAULT 0.00');
    await ensureColumn(db, 'shift_reports', 'online_cashes', 'DECIMAL(10, 2) NOT NULL DEFAULT 0.00');
    await ensureColumn(db, 'shift_reports', 'lottery_jurisdiction', 'VARCHAR(10) NULL');
    await ensureColumn(db, 'shift_reports', 'sold_out_snapshot', 'LONGTEXT NULL');
    await ensureColumn(db, 'shift_reports', 'started_at', 'VARCHAR(40) NULL');
    await ensureColumn(db, 'shift_reports', 'ended_at', 'VARCHAR(40) NULL');
    await ensureColumn(db, 'shift_box_sales', 'game_number', "VARCHAR(20) NOT NULL DEFAULT ''");
    await ensureColumn(db, 'shift_box_sales', 'is_countdown', 'TINYINT(1) NOT NULL DEFAULT 0');
    await ensureColumn(db, 'shift_box_sales', 'is_sold_out', 'TINYINT(1) NOT NULL DEFAULT 0');
    await ensureColumn(db, 'shift_box_sales', 'is_returned', 'TINYINT(1) NOT NULL DEFAULT 0');
    await ensureColumn(db, 'ticket_scans_log', 'shift_number', 'INT NOT NULL DEFAULT 1');
    await ensureColumn(db, 'ticket_scans_log', 'store_id', "VARCHAR(60) NOT NULL DEFAULT 'store_amigo'");
    await ensureColumn(db, 'store_users', 'tour_seen', 'TINYINT(1) NOT NULL DEFAULT 1');

    await db.query(`
      CREATE TABLE IF NOT EXISTS \`store_pos_state\` (
        \`store_id\` VARCHAR(60) PRIMARY KEY,
        \`state_data\` LONGTEXT NOT NULL,
        \`updated_at\` TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
    `);

    await db.query(`
      CREATE TABLE IF NOT EXISTS \`payment_transactions\` (
        \`id\` INT AUTO_INCREMENT PRIMARY KEY,
        \`payment_ref\` VARCHAR(140) UNIQUE NOT NULL,
        \`provider\` VARCHAR(40) NOT NULL,
        \`provider_event_id\` VARCHAR(140) NULL,
        \`store_id\` VARCHAR(60) NULL,
        \`plan_id\` VARCHAR(40) NOT NULL,
        \`billing_cycle\` VARCHAR(20) NOT NULL DEFAULT 'monthly',
        \`amount_cents\` INT NOT NULL,
        \`currency\` VARCHAR(10) NOT NULL DEFAULT 'usd',
        \`payment_status\` VARCHAR(30) NOT NULL DEFAULT 'PENDING',
        \`consumed\` TINYINT(1) NOT NULL DEFAULT 0,
        \`consumed_at\` VARCHAR(40) NULL,
        \`raw_payload\` LONGTEXT NULL,
        \`created_at\` TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        \`updated_at\` TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
    `);

    await db.query(`
      CREATE TABLE IF NOT EXISTS \`admin_audit_logs\` (
        \`id\` VARCHAR(80) PRIMARY KEY,
        \`admin_username\` VARCHAR(80) NOT NULL,
        \`actor_role\` VARCHAR(40) NOT NULL DEFAULT 'ADMIN',
        \`action_type\` VARCHAR(80) NOT NULL,
        \`target_entity\` VARCHAR(60) NOT NULL,
        \`target_id\` VARCHAR(80) NOT NULL,
        \`store_id\` VARCHAR(60) NULL,
        \`details_json\` TEXT NULL,
        \`created_at\` VARCHAR(40) NOT NULL
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
    `);

    await db.query(`
      CREATE TABLE IF NOT EXISTS \`revoked_admin_tokens\` (
        \`jti\` VARCHAR(80) PRIMARY KEY,
        \`token_hash\` VARCHAR(64) NOT NULL,
        \`expires_at\` TIMESTAMP NOT NULL,
        \`revoked_at\` TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX \`idx_revoked_exp\` (\`expires_at\`),
        INDEX \`idx_token_hash\` (\`token_hash\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
    `);

    await db.query(`
      CREATE TABLE IF NOT EXISTS \`pos_state_backups\` (
        \`id\` VARCHAR(80) PRIMARY KEY,
        \`store_id\` VARCHAR(60) NOT NULL,
        \`backup_reason\` VARCHAR(60) NOT NULL DEFAULT 'snapshot',
        \`server_revision\` INT NOT NULL DEFAULT 1,
        \`shift_count\` INT NOT NULL DEFAULT 0,
        \`active_box_count\` INT NOT NULL DEFAULT 0,
        \`inventory_count\` INT NOT NULL DEFAULT 0,
        \`state_data\` LONGTEXT NOT NULL,
        \`created_by\` VARCHAR(80) NULL,
        \`created_at\` TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX \`idx_backup_store_created\` (\`store_id\`, \`created_at\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
    `);

    await db.query(`
      CREATE TABLE IF NOT EXISTS \`platform_state_kv\` (
        \`state_key\` VARCHAR(80) PRIMARY KEY,
        \`state_json\` LONGTEXT NOT NULL,
        \`updated_at\` TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
    `);

    // Safe store-scoped uniqueness migration for lottery_pack_inventory & report idempotency indexes
    try {
      const hasIndex = async (tableName, indexName) => {
        const [idxRows] = await db.query(
          `SELECT 1 FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = ? LIMIT 1`,
          [tableName, indexName]
        );
        return Array.isArray(idxRows) && idxRows.length > 0;
      };
      if (!(await hasIndex('daily_reports', 'uk_daily_client_report'))) {
        const [dupDaily] = await db.query(
          `SELECT store_id, client_report_id FROM daily_reports WHERE client_report_id IS NOT NULL GROUP BY store_id, client_report_id HAVING COUNT(*) > 1 LIMIT 1`
        ).catch(() => [[]]);
        if (!dupDaily || dupDaily.length === 0) {
          await db.query('ALTER TABLE `daily_reports` ADD UNIQUE KEY `uk_daily_client_report` (`store_id`, `client_report_id`)');
        }
      }
      if (!(await hasIndex('shift_reports', 'uk_shift_client_report'))) {
        const [dupShift] = await db.query(
          `SELECT store_id, client_report_id FROM shift_reports WHERE client_report_id IS NOT NULL GROUP BY store_id, client_report_id HAVING COUNT(*) > 1 LIMIT 1`
        ).catch(() => [[]]);
        if (!dupShift || dupShift.length === 0) {
          await db.query('ALTER TABLE `shift_reports` ADD UNIQUE KEY `uk_shift_client_report` (`store_id`, `client_report_id`)');
        }
      }
      if ((await hasIndex('lottery_pack_inventory', 'uk_physical_game_pack')) &&
        !(await hasIndex('lottery_pack_inventory', 'uk_store_physical_game_pack'))) {
        const [dupInv] = await db.query(
          `SELECT store_id, game_id, pack_number FROM lottery_pack_inventory GROUP BY store_id, game_id, pack_number HAVING COUNT(*) > 1 LIMIT 1`
        ).catch(() => [[]]);
        if (dupInv && dupInv.length > 0) {
          console.warn('⚠️ [MySQL Migration] Conflicting duplicate (store_id, game_id, pack_number) rows exist in lottery_pack_inventory — skipping unique index alteration.');
        } else {
          await db.query('ALTER TABLE `lottery_pack_inventory` DROP INDEX `uk_physical_game_pack`, ADD UNIQUE KEY `uk_store_physical_game_pack` (`store_id`, `game_id`, `pack_number`)');
        }
      }
    } catch (idxErr) {
      console.warn('⚠️ [MySQL Migration] Index migration notice:', idxErr.message);
    }

    // Safe startup cleanup: Purge revoked records expired more than 1 hour ago (clock-skew safe)
    try {
      await db.query(`DELETE FROM revoked_admin_tokens WHERE expires_at < (NOW() - INTERVAL 1 HOUR)`);
    } catch (cleanErr) {
      console.warn('Notice cleaning expired revoked admin tokens on startup:', cleanErr.message);
    }
    // Logins that were logged out before this restart
    try {
      const [revokedRows] = await db.query('SELECT jti FROM revoked_admin_tokens');
      for (const row of (Array.isArray(revokedRows) ? revokedRows : [])) if (row?.jti) revokedAdminTokens.add(row.jti);
    } catch (_) { }

    // Separated store subscription, document, retailer authorization, software access, suspension & token_version columns
    const storeMigrations = [
      ['owner_name', 'VARCHAR(120) NULL'],
      ['owner_email', 'VARCHAR(150) NULL'],
      ['tax_id', 'VARCHAR(60) NULL'],
      ['license_expiry', 'VARCHAR(40) NULL'],
      ['subscription_status', "VARCHAR(30) NOT NULL DEFAULT 'ACTIVE'"],
      ['document_status', "VARCHAR(30) NOT NULL DEFAULT 'APPROVED'"],
      ['retailer_auth_status', "VARCHAR(30) NOT NULL DEFAULT 'VALID'"],
      ['software_access_status', "VARCHAR(30) NOT NULL DEFAULT 'ACTIVE'"],
      ['subscription_plan', 'VARCHAR(50) NULL'],
      ['subscription_billing_cycle', 'VARCHAR(20) NULL'],
      ['subscription_amount_paid', 'DECIMAL(10, 2) NULL'],
      ['payment_ref', 'VARCHAR(140) NULL'],
      ['payment_provider', 'VARCHAR(40) NULL'],
      ['paid_at', 'VARCHAR(40) NULL'],
      ['token_version', 'INT NOT NULL DEFAULT 1'],
      ['suspension_reason', 'TEXT NULL'],
      ['suspended_at', 'VARCHAR(40) NULL'],
      ['suspended_by', 'VARCHAR(60) NULL'],
      ['reapproved_at', 'VARCHAR(40) NULL'],
      ['reapproved_by', 'VARCHAR(60) NULL'],
      ['reapproval_notes', 'TEXT NULL'],
      ['last_suspension_reason', 'TEXT NULL'],
      ['subscription_json', 'TEXT NULL'],
      ['lottery_jurisdiction', "VARCHAR(10) NOT NULL DEFAULT 'GA'"],
      ['lottery_state', 'VARCHAR(10) NULL']
    ];
    for (const [col, def] of storeMigrations) {
      await ensureColumn(db, 'stores', col, def);
    }
    await db.query(`CREATE TABLE IF NOT EXISTS lottery_states (
      code VARCHAR(10) NOT NULL PRIMARY KEY,
      name VARCHAR(60) NOT NULL,
      book_digits TINYINT NOT NULL DEFAULT 7,
      barcode_rule VARCHAR(4) NOT NULL DEFAULT 'GA',
      is_active TINYINT(1) NOT NULL DEFAULT 1,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    )`);
    // SENIOR DEVELOPER APPROVAL REQUIRED BEFORE DEPLOY:
    // Persist custom state numbering rules in MySQL lottery_states table. Do not run on production without senior approval.
    const lotteryStateMigrations = [
      ['first_ticket_number', 'INT NULL'],
      ['numbering_direction', 'VARCHAR(8) NULL'],
      ['tickets_per_pack', 'INT NULL']
    ];
    for (const [col, def] of lotteryStateMigrations) {
      await ensureColumn(db, 'lottery_states', col, def);
    }

    const appMigrations = [
      ['app_id', 'VARCHAR(80) NULL'],
      ['owner_username', 'VARCHAR(80) NULL'],
      ['license_expiry', 'VARCHAR(40) NULL'],
      ['documents_url', 'TEXT NULL'],
      ['applicant_notes', 'TEXT NULL'],
      ['document_status', "VARCHAR(30) NULL DEFAULT 'PENDING_REVIEW'"],
      ['retailer_auth_status', "VARCHAR(30) NULL DEFAULT 'PENDING_VERIFICATION'"],
      ['subscription_json', 'TEXT NULL'],
      ['license_files_json', 'LONGTEXT NULL'],
      ['resubmission_count', 'INT NOT NULL DEFAULT 0'],
      ['resubmitted_at', 'VARCHAR(40) NULL']
    ];
    for (const [col, def] of appMigrations) {
      await ensureColumn(db, 'store_applications', col, def);
    }

    const auditMigrations = [
      ['actor_role', "VARCHAR(40) NOT NULL DEFAULT 'ADMIN'"],
      ['store_id', 'VARCHAR(60) NULL'],
      ['details_json', 'TEXT NULL'],
      ['created_at', "VARCHAR(40) NULL"]
    ];
    for (const [col, def] of auditMigrations) {
      await ensureColumn(db, 'admin_audit_logs', col, def);
    }

    // 2. Non-destructive check for legacy empty-box rows (never DELETE rows automatically at startup)
    try {
      const [[dayEmpty]] = await db.query(`
        SELECT COUNT(*) AS cnt FROM day_box_sales
        WHERE game_name = 'EMPTY' OR game_name = 'Empty Slot' OR pack_number = '---' OR pack_number IS NULL
      `);
      const [[shiftEmpty]] = await db.query(`
        SELECT COUNT(*) AS cnt FROM shift_box_sales
        WHERE game_name = 'EMPTY' OR game_name = 'Empty Slot' OR pack_number = '---' OR pack_number IS NULL
      `);
      const [[dispEmpty]] = await db.query(`
        SELECT COUNT(*) AS cnt FROM active_dispensers
        WHERE game_name IS NULL OR game_name = 'EMPTY' OR game_name = 'Empty Slot' OR pack_number IS NULL OR pack_number = '---'
      `);
      if ((dayEmpty?.cnt || 0) + (shiftEmpty?.cnt || 0) + (dispEmpty?.cnt || 0) > 0) {
        console.warn(`⚠️ [Migration] Legacy empty rows preserved (not auto-deleted): day_box_sales=${dayEmpty?.cnt || 0}, shift_box_sales=${shiftEmpty?.cnt || 0}, active_dispensers=${dispEmpty?.cnt || 0}`);
      }
    } catch (cntErr) {
      console.warn('Migration empty-row audit warning:', cntErr.message);
    }

    // 3. Populate missing dates in day_box_sales from daily_reports
    await db.query(`
      UPDATE day_box_sales dbs
      INNER JOIN daily_reports dr ON dbs.report_id = dr.id
      SET dbs.date = dr.report_date
      WHERE dbs.date = '' OR dbs.date IS NULL
    `);

    // 4. Populate missing dates in shift_box_sales from shift_reports
    await db.query(`
      UPDATE shift_box_sales sbs
      INNER JOIN shift_reports sr ON sbs.shift_id = sr.id
      SET sbs.date = COALESCE(sr.shift_date, sr.started_at, 'CURRENT')
      WHERE sbs.date = '' OR sbs.date IS NULL
    `);

    // 5. Migrate any un-migrated daily reports (WITHOUT empty boxes)
    const [dReports] = await db.query('SELECT * FROM daily_reports');
    for (const dr of dReports) {
      const [existing] = await db.query('SELECT COUNT(*) as c FROM day_box_sales WHERE report_id = ?', [dr.id]);
      if (existing[0].c === 0 && dr.boxes_data) {
        let boxes = [];
        try { boxes = JSON.parse(dr.boxes_data); } catch (_) { }
        for (const b of boxes) {
          // SKIP EMPTY BOXES
          const bName = b.name || b.game;
          if (b.isEmpty || !bName || bName === 'EMPTY' || !b.pack || b.pack === '---') continue;

          if (b.isMultiPack && Array.isArray(b.subRows)) {
            for (const sr of b.subRows) {
              const srName = sr.name || sr.game;
              if (!srName || srName === 'EMPTY' || !sr.pack || sr.pack === '---') continue;
              const openT = parseIntSafe(sr.open, 0);
              const closeT = parseIntSafe(sr.close, 0);
              const sold = computeReportBoxSoldCount({ ...sr, open: openT, close: closeT });
              await insertDayBoxSaleRow(db, dr.id, dr.report_date, { ...sr, box: b.box, name: srName, open: openT, close: closeT, sold });
            }
          } else {
            const openT = parseIntSafe(b.open, 0);
            const closeT = parseIntSafe(b.close, 0);
            const sold = computeReportBoxSoldCount({ ...b, open: openT, close: closeT });
            await insertDayBoxSaleRow(db, dr.id, dr.report_date, { ...b, name: bName, open: openT, close: closeT, sold });
          }
        }
      }
    }

    // 6. Migrate any un-migrated shift reports (WITHOUT empty boxes)
    const [sReports] = await db.query('SELECT * FROM shift_reports');
    for (const sr of sReports) {
      const [existing] = await db.query('SELECT COUNT(*) as c FROM shift_box_sales WHERE shift_id = ?', [sr.id]);
      if (existing[0].c === 0 && sr.slots_snapshot) {
        let slots = [];
        try { slots = JSON.parse(sr.slots_snapshot); } catch (_) { }
        const sDate = sr.shift_date || (sr.started_at ? formatLocalBusinessDate(sr.started_at) : formatLocalBusinessDate());
        for (const s of slots) {
          // SKIP EMPTY OR PENDING BOXES
          if (!s.packNumber || s.packNumber === '---' || s.status === 'EMPTY' || s.status === 'PENDING_ACTIVATION' || s.isEmpty || !s.gameName || s.gameName === 'Empty Slot') continue;

          const sold = computeReportBoxSoldCount(s, { jurisdiction: sr.lottery_jurisdiction || s.jurisdiction });
          const amt = sold * parseNum(s.price, 0);
          await insertShiftBoxSaleRow(db, {
            shiftId: sr.id,
            shiftNumber: sr.shift_number,
            shiftDate: sDate,
            boxNumber: s.boxNumber,
            gameName: s.gameName,
            gameNumber: s.barcodePrefix || s.gameNumber || '',
            packNumber: s.packNumber,
            price: parseNum(s.price, 0),
            startTicket: s.startTicket || 0,
            closeTicket: s.currentTicket ?? 0,
            sold,
            amount: amt,
            isCountdown: isCountUpOnly(s, { jurisdiction: sr.lottery_jurisdiction || s.jurisdiction }) ? false : Boolean(s.isCountdown),
            isSoldOut: s.status === 'SOLD_OUT' || Boolean(s.isSoldOut),
            isReturned: Boolean(s.isReturned),
            isFullBookSale: Boolean(s.isFullBookSale)
          });
        }
      }
    }

    // 6b. Ensure default admin & core store accounts exist in MySQL with PBKDF2-hashed credentials
    try {
      const defHashes = getDefaultSeedHashes();
      await db.query(
        `INSERT IGNORE INTO stores (store_id, store_name, owner_username, retailer_number, address, phone, total_boxes, authorization_status, operational_status, subscription_status, document_status, retailer_auth_status, software_access_status, lottery_jurisdiction, lottery_state)
         VALUES
           ('store_amigo', 'AMIGO FOOD MART', 'amigo', 'GA-89412', '2300 MOODY RD WARNER ROBINS, GA, 31088', '(478) 923-4567', 65, 'APPROVED', 'ACTIVE', 'ACTIVE', 'APPROVED', 'VALID', 'ACTIVE', 'GA', 'GA'),
           ('store_downtown', 'DOWNTOWN QUICK MART', 'downtown_owner', 'GA-94103', '104 N COMMERCIAL BLVD, WARNER ROBINS, GA, 31088', '(478) 953-8821', 60, 'APPROVED', 'ACTIVE', 'ACTIVE', 'APPROVED', 'VALID', 'ACTIVE', 'GA', 'GA'),
           ('store_anish', 'ANISH STORE', 'anish', 'SC-88510', 'South Carolina, USA', '(478) 555-0188', 65, 'APPROVED', 'ACTIVE', 'ACTIVE', 'APPROVED', 'VALID', 'ACTIVE', 'SC', 'SC'),
           ('store_admin_test_ga', 'Admin Test Store (GA)', 'admin', 'GA-TEST', '', '', 65, 'APPROVED', 'ACTIVE', 'ACTIVE', 'APPROVED', 'VALID', 'ACTIVE', 'GA', 'GA'),
           ('store_admin_test_sc', 'Admin Test Store (SC)', 'admin', 'SC-TEST', '', '', 65, 'APPROVED', 'ACTIVE', 'ACTIVE', 'APPROVED', 'VALID', 'ACTIVE', 'SC', 'SC'),
           ('store_admin_test_oh', 'Admin Test Store (OH)', 'admin', 'OH-TEST', '', '', 65, 'APPROVED', 'ACTIVE', 'ACTIVE', 'APPROVED', 'VALID', 'ACTIVE', 'OH', 'OH')`
      );
      for (const ts of ADMIN_TEST_STORES) {
        await db.query(
          `INSERT IGNORE INTO store_pos_state (store_id, state_data) VALUES (?, ?)`,
          [ts.storeId, JSON.stringify(buildCleanStorePosState({ storeId: ts.storeId, storeName: ts.storeName, totalBoxes: 65, lotteryJurisdiction: ts.lotteryJurisdiction, lotteryState: ts.lotteryState }))]
        ).catch(() => { });
      }

      const [admRows] = await db.query("SELECT id, username, email, password_hash FROM admin_users WHERE LOWER(username) = 'admin' LIMIT 1");
      if (admRows.length === 0) {
        await db.query(
          `INSERT INTO admin_users (id, username, password_hash, full_name, email, role, is_active)
           VALUES ('adm_001', 'admin', ?, 'Platform Administrator', 'amigofoodmart2300@gmail.com', 'SUPER_ADMIN', 1)`,
          [defHashes.admin]
        );
      } else {
        const row = admRows[0];
        // Upgrade legacy insecure '1234' schema seed so admin login matches provisioned PBKDF2 credentials
        if (verifyPassword('1234', row.password_hash)) {
          await db.query('UPDATE admin_users SET password_hash = ? WHERE id = ?', [defHashes.admin, row.id]);
        }
        if (!row.email || row.email.toLowerCase() === 'admin@jackpotlo.com') {
          await db.query("UPDATE admin_users SET email = 'amigofoodmart2300@gmail.com' WHERE id = ?", [row.id]);
        }
      }

      await db.query(
        `INSERT IGNORE INTO store_users (id, store_id, username, email, normalized_email, password_hash, full_name, role, account_status, is_active, approved_by, approved_at)
         VALUES
           ('usr_amigo_1', 'store_amigo', 'amigo', 'amigofoodmart2300@gmail.com', 'amigofoodmart2300@gmail.com', ?, 'Amigo Food Mart', 'STORE_USER', 'APPROVED', 1, 'SYSTEM_SEED', CURRENT_TIMESTAMP),
           ('usr_anish_1', 'store_anish', 'anish', 'anish', 'anish', ?, 'Anish Store', 'STORE_USER', 'APPROVED', 1, 'SYSTEM_SEED', CURRENT_TIMESTAMP)`,
        [defHashes.amigo, defHashes.anish]
      );
    } catch (seedErr) {
      console.warn('⚠️ [MySQL Migration] Default account seed notice:', seedErr.message);
    }

    // 7. Sync active dispensers from pos_state (ONLY loaded active boxes)
    const [pState] = await db.query('SELECT state_data FROM pos_state WHERE id = 1');
    if (pState.length > 0 && pState[0].state_data) {
      let state = {};
      try { state = JSON.parse(pState[0].state_data); } catch (_) { }
      await syncStateToNormalizedTables(state, db);
    }
  } catch (err) {
    console.warn('⚠️ [MySQL Migration] Notice during database cleanup:', err.message);
  }
}

// Sync POS state to active_dispensers (ONLY ACTIVE LOADED BOXES - ZERO EMPTY BOXES)
async function syncStateToNormalizedTables(state, db) {
  if (!state || !db) return;

  if (Array.isArray(state.slots)) {
    const activeBoxNums = [];

    for (const s of state.slots) {
      const isActive = (s.status === 'ACTIVE' || s.status === 'SOLD_OUT') &&
        s.packNumber && s.packNumber !== '---' &&
        s.gameName && s.gameName !== 'EMPTY' && s.gameName !== 'Empty Slot' &&
        !s.isEmpty;

      if (!isActive) {
        // Remove empty box from active_dispensers table
        await db.query('DELETE FROM active_dispensers WHERE box_number = ?', [s.boxNumber]);
      } else {
        activeBoxNums.push(s.boxNumber);
        const sold = computeReportBoxSoldCount(s);
        const rem = calculateSlotRemainingTickets(s);
        const amt = sold * parseNum(s.price, 0);

        await db.query(
          `INSERT INTO active_dispensers (
            box_number, date, game_name, ticket_price, pack_number,
            start_ticket, current_ticket, tickets_sold, tickets_remaining, sales_revenue
          ) VALUES (?, CURRENT_DATE(), ?, ?, ?, ?, ?, ?, ?, ?)
          ON DUPLICATE KEY UPDATE
            date=CURRENT_DATE(),
            game_name=VALUES(game_name),
            ticket_price=VALUES(ticket_price),
            pack_number=VALUES(pack_number),
            start_ticket=VALUES(start_ticket),
            current_ticket=VALUES(current_ticket),
            tickets_sold=VALUES(tickets_sold),
            tickets_remaining=VALUES(tickets_remaining),
            sales_revenue=VALUES(sales_revenue)`,
          [
            s.boxNumber, s.gameName, parseNum(s.price, 0),
            s.packNumber, s.startTicket || 0, s.currentTicket || 0,
            sold, rem, amt
          ]
        );
      }
    }

    // Clean any boxes not in active list
    if (activeBoxNums.length > 0) {
      await db.query('DELETE FROM active_dispensers WHERE box_number NOT IN (?)', [activeBoxNums]);
    } else {
      await db.query('DELETE FROM active_dispensers');
    }
  }

  // 2. Sync reserve inventory packs
  if (Array.isArray(state.inventory)) {
    for (const inv of state.inventory) {
      if (!inv.packNumber) continue;
      const pPrice = parseNum(inv.price, 1);
      const pSize = parseIntSafe(inv.packSize) || (pPrice >= 50 ? 18 : Math.floor(300 / pPrice)); // may arrive as "10 tickets"
      const todayStr = new Date().toLocaleDateString('en-US');

      await db.query(
        `INSERT INTO store_inventory (
          date_received, pack_number, game_name, ticket_price, pack_size, location
        ) VALUES (?, ?, ?, ?, ?, ?)
        ON DUPLICATE KEY UPDATE
          game_name=VALUES(game_name),
          ticket_price=VALUES(ticket_price),
          pack_size=VALUES(pack_size),
          location=VALUES(location)`,
        [
          todayStr, inv.packNumber, inv.gameName || 'Scratch Off',
          pPrice, pSize, inv.status === 'SAFE' ? 'SAFE' : 'STORAGE'
        ]
      );
    }
  }
}

// =============================================================
// API ROUTES
// =============================================================

// Root Service Info Endpoint
app.get('/', (req, res, next) => {
  // Built site present: '/' is the LottoTrack Pro landing page (served by express.static below)
  if (fs.existsSync(path.join(__dirname, 'dist', 'index.html'))) return next();
  res.json({
    service: 'Jackpotlo API',
    status: 'running',
    health: '/api/health'
  });
});

// Safe Cloud & Railway Health Check Endpoint
app.get(['/health', '/api/health'], async (req, res) => {
  let dbHealthy = false;
  if (isDbInitialized && pool) {
    try {
      await pool.query('SELECT 1');
      dbHealthy = true;
      isDbConnected = true;
      dbLastError = null;
    } catch (err) {
      markDatabaseOffline(err);
    }
  }
  const databaseStatus = dbHealthy ? 'connected' : (isDbConnecting ? 'initializing' : 'offline');
  res.status(200).json({
    status: 'ok',
    uptime: Math.floor(process.uptime()),
    timestamp: new Date().toISOString(),
    database: databaseStatus,
    databaseName: dbHealthy ? dbConfig.database : undefined,
    databaseError: !dbHealthy ? (dbLastError || (isDbConnecting ? 'Initializing database' : 'MySQL not connected')) : undefined,
    version: '1.0.0'
  });
});

// 1. Health & Connection Status Check
app.get('/api/db-status', async (req, res) => {
  if (!pool || !isDbInitialized) {
    return res.status(503).json({
      connected: false,
      initializing: Boolean(isDbConnecting),
      message: isDbConnecting ? 'MySQL schema migration & hydration in progress...' : 'MySQL Pool is not initialized.',
      error: dbLastError || 'Database offline'
    });
  }
  try {
    await pool.query('SELECT 1 + 1 AS solution');
    isDbConnected = true;
    dbLastError = null;
    res.json({
      connected: true,
      initialized: true,
      database: dbConfig.database,
      host: dbConfig.host,
      port: dbConfig.port,
      status: 'Online & Synced'
    });
  } catch (err) {
    markDatabaseOffline(err);
    res.status(500).json({ connected: false, error: err.message });
  }
});

// 2. Save Daily Report (Saves Parent + Itemized Active Box Sales with Date)
app.post('/api/save-day-report', requireStoreActive, async (req, res) => {
  const d = req.body || {};
  const targetStoreId = (req.storeSession && !req.adminSession)
    ? req.storeSession.storeId
    : (d.storeId || req.authorizedStoreId);
  if (!targetStoreId) {
    return res.status(400).json({ success: false, code: 'STORE_REQUIRED', message: 'Store ID is required.' });
  }
  const existingPos = await loadExistingPosState(targetStoreId, getPosStateFilePath(targetStoreId));
  const corrCheck = validateIncomingReportCorrections(req, existingPos, d);
  if (!corrCheck.ok) {
    return res.status(corrCheck.status).json({ success: false, code: corrCheck.code, message: corrCheck.message });
  }
  if (!isDbConnected || !pool) return res.status(503).json({ success: false, persistedToDb: false, code: 'DB_OFFLINE', message: 'MySQL is offline.' });

  let conn = null;
  try {
    const reportDate = d.reportDate || formatLocalBusinessDate();
    const reportTime = d.reportTime || new Date().toLocaleTimeString('en-US');
    const scratchSales = parseNum(d.totalScratcherSales, 0);
    const onlineSales = parseNum(d.onlineSales, 0);
    const scratchCashes = parseNum(d.cashes, 0);
    const onlineCashes = parseNum(d.onlineCashes, 0);
    const net = (parseNum(d.totalSales, 0) || (scratchSales + onlineSales)) -
      (parseNum(d.totalCashes, 0) || (scratchCashes + onlineCashes));

    const dayStoreRecord = (getAdminState()?.stores || []).find(s => s.storeId === targetStoreId) || req.storeRecord;
    const dayJur = parseStrictJurisdictionCode(d.lotteryJurisdiction || dayStoreRecord?.lotteryJurisdiction) || null;
    const clientReportId = String(d.clientReportId || d.id || '').trim().slice(0, 120) || null;

    conn = await pool.getConnection();
    await conn.beginTransaction();

    if (clientReportId) {
      const [existing] = await conn.query(
        'SELECT id FROM daily_reports WHERE store_id = ? AND client_report_id = ? LIMIT 1',
        [targetStoreId, clientReportId]
      );
      if (existing && existing.length > 0) {
        await conn.commit();
        return res.json({ success: true, persistedToDb: true, duplicate: true, insertId: existing[0].id, message: 'Daily report already persisted.' });
      }
    }

    const query = `
      INSERT INTO daily_reports (
        report_date, report_time, user_id, store_name, total_scratcher_sales,
        online_sales, cashes, online_cashes, total_sales, net_balance, boxes_data, store_id, lottery_jurisdiction, client_report_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `;

    const [result] = await conn.query(query, [
      reportDate,
      reportTime,
      d.userId || d.cashier || 'master',
      d.storeName || dayStoreRecord?.storeName || '',
      scratchSales,
      onlineSales,
      scratchCashes,
      onlineCashes,
      parseNum(d.totalSales, 0) || (scratchSales + onlineSales),
      net,
      JSON.stringify(d.boxes || []),
      targetStoreId,
      dayJur,
      clientReportId
    ]);

    const reportId = result.insertId;

    // Insert Itemized Day Box Sales (NO EMPTY BOXES - DATE ALWAYS INCLUDED)
    if (Array.isArray(d.boxes) && d.boxes.length > 0) {
      for (const b of d.boxes) {
        // Skip empty dispenser boxes
        const bName = b.name || b.game;
        if (b.isEmpty || !bName || bName === 'EMPTY' || !b.pack || b.pack === '---') continue;

        if (b.isMultiPack && Array.isArray(b.subRows)) {
          for (const sr of b.subRows) {
            const srName = sr.name || sr.game;
            if (!srName || srName === 'EMPTY' || !sr.pack || sr.pack === '---') continue;
            const openT = parseIntSafe(sr.open, 0);
            const closeT = parseIntSafe(sr.close, 0);
            const sold = computeReportBoxSoldCount({ ...sr, open: openT, close: closeT });
            await insertDayBoxSaleRow(conn, reportId, reportDate, { ...sr, box: b.box, name: srName, open: openT, close: closeT, sold });
          }
        } else {
          const openT = parseIntSafe(b.open, 0);
          const closeT = parseIntSafe(b.close, 0);
          const sold = computeReportBoxSoldCount({ ...b, open: openT, close: closeT });
          await insertDayBoxSaleRow(conn, reportId, reportDate, { ...b, name: bName, open: openT, close: closeT, sold });
        }
      }
    }

    // Queued together with the report, so a server stop right after the save never loses the email
    await queueWithReport(() => enqueueSavedDayReportEmail({
      storeId: targetStoreId,
      storeName: d.storeName || dayStoreRecord?.storeName || targetStoreId,
      reportId: clientReportId || String(reportId),
      reportDate,
      cashier: d.userId || d.cashier || 'master',
      boxes: Array.isArray(d.boxes) ? d.boxes : [],
      totalLotterySales: scratchSales,
      expectedCash: parseNum(d.expectedCash, net),
      overShort: parseNum(d.drawerOverShort, 0),
      db: conn
    }), 'Day report');
    await conn.commit();
    kickEmailOutboxWorker();
    res.json({ success: true, persistedToDb: true, insertId: reportId, emailConfigured: isMailConfigured(), message: 'Daily report saved with date and active boxes!' });
  } catch (err) {
    if (conn) {
      try { await conn.rollback(); } catch (_) { }
    }
    if (err?.code === 'ER_DUP_ENTRY' && (d.clientReportId || d.id)) {
      try {
        const dupStore = (req.storeSession && !req.adminSession) ? req.storeSession.storeId : (d.storeId || req.authorizedStoreId);
        const cid = String(d.clientReportId || d.id).trim().slice(0, 120);
        const [ex] = await pool.query('SELECT id FROM daily_reports WHERE store_id = ? AND client_report_id = ? LIMIT 1', [dupStore, cid]);
        if (ex && ex.length > 0) {
          return res.json({ success: true, persistedToDb: true, duplicate: true, insertId: ex[0].id, message: 'Daily report already persisted.' });
        }
      } catch (_) { }
    }
    if (isFatalDbConnectionError(err)) {
      markDatabaseOffline(err);
      return res.status(503).json({ success: false, persistedToDb: false, code: 'DB_OFFLINE', message: 'Database connection lost — daily report was not saved.' });
    }
    console.error('Error saving daily report to MySQL:', err);
    res.status(500).json({ success: false, persistedToDb: false, error: err.message });
  } finally {
    if (conn) {
      try { conn.release(); } catch (_) { }
    }
  }
});

// 3. Get All Daily Reports
app.get('/api/day-reports', requireStoreActive, async (req, res) => {
  if (!isDbConnected || !pool) return res.status(503).json({ success: false, persistedToDb: false, code: 'DB_OFFLINE', message: 'MySQL is offline.' });
  try {
    const scopedStoreId = (req.storeSession && !req.adminSession)
      ? req.storeSession.storeId
      : (req.query.storeId || req.authorizedStoreId);
    const [rows] = await pool.query('SELECT * FROM daily_reports WHERE store_id = ? ORDER BY id DESC LIMIT 100', [scopedStoreId]);
    res.json({ success: true, reports: rows });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 4. Get Itemized Box Sales for a Day Report
app.get('/api/day-report/:id/boxes', requireStoreActive, async (req, res) => {
  if (!isDbConnected || !pool) return res.status(503).json({ success: false, persistedToDb: false, code: 'DB_OFFLINE', message: 'MySQL is offline.' });
  try {
    const scopedStoreId = (req.storeSession && !req.adminSession)
      ? req.storeSession.storeId
      : (req.query.storeId || req.authorizedStoreId);
    const [rows] = await pool.query(
      'SELECT b.* FROM day_box_sales b INNER JOIN daily_reports r ON b.report_id = r.id WHERE b.report_id = ? AND r.store_id = ? ORDER BY COALESCE(b.box_number, 999999)',
      [req.params.id, scopedStoreId]
    );
    res.json({ success: true, boxes: rows });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Quietly log previously-sold-out active pack in auditTrail only (Owner decision, 23 Dec 2026)
function appendQuietStaleSoldOutConflict(targetState, rec, hit, contextLabel = 'server') {
  if (!targetState || !rec || !rec.packNumber || !hit) return false;
  if (!Array.isArray(targetState.auditTrail)) targetState.auditTrail = [];
  const boxVal = rec.boxNumber ?? null;
  const already = targetState.auditTrail.some(a =>
    a && a.action === 'STALE_SOLDOUT_CONFLICT' &&
    isPackNumberMatch(a.packNumber, rec.packNumber) &&
    Number(a.boxNumber ?? -1) === Number(boxVal ?? -1) &&
    String(a.shiftId || '') === String(targetState.shiftId || '')
  );
  if (already) return false;
  targetState.auditTrail.unshift({
    id: `stale_so_srv_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    action: 'STALE_SOLDOUT_CONFLICT',
    timestamp: new Date().toISOString(),
    shiftId: targetState.shiftId || null,
    boxNumber: boxVal,
    packNumber: rec.packNumber,
    gameName: rec.gameName || 'Scratch-Off',
    priorSource: 'shiftHistory',
    priorShiftNumber: hit.shiftNumber ?? null,
    priorShiftDate: hit.shiftDate || null,
    context: contextLabel
  });
  if (targetState.auditTrail.length > 500) {
    targetState.auditTrail = targetState.auditTrail.slice(0, 500);
  }
  return true;
}

// 5. Save Shift Report (Saves Parent + Itemized Active Box Sales with Date)
app.post('/api/save-shift-report', requireStoreActive, async (req, res) => {
  const h = req.body || {};
  const targetStoreId = (req.storeSession && !req.adminSession)
    ? req.storeSession.storeId
    : (h.storeId || req.authorizedStoreId);
  if (!targetStoreId) {
    return res.status(400).json({ success: false, code: 'STORE_REQUIRED', message: 'Store ID is required.' });
  }
  const existingPos = await loadExistingPosState(targetStoreId, getPosStateFilePath(targetStoreId));
  // A close removed on the server is not saved again from a device that still has it
  if (h.endedAt && existingPos?.removedShiftEnds?.includes(h.endedAt)) {
    return res.json({ success: true, persistedToDb: true, duplicate: true, message: 'Shift was removed from the server.' });
  }
  const corrCheck = validateIncomingReportCorrections(req, existingPos, h);
  if (!corrCheck.ok) {
    return res.status(corrCheck.status).json({ success: false, code: corrCheck.code, message: corrCheck.message });
  }
  // Layer 2: reject live report save from an older shift than the server's current shift (never merge old boxes)
  const isLiveOrIdentifiedShift = Boolean(h && (h.shiftId || h.isLiveShiftClose));
  if (existingPos && h && !h.isHistoricalBackfill && isLiveOrIdentifiedShift && compareShiftRecency({ shiftId: h.shiftId || null, shiftStartedAt: h.startedAt || h.shiftStartedAt || null, shiftHistory: [] }, existingPos) < 0) {
    const alreadyArchived = Array.isArray(existingPos.shiftHistory) && existingPos.shiftHistory.some(ex =>
      ex && ((h.shiftId && (ex.shiftId === h.shiftId || ex.id === h.shiftId)) || (h.clientReportId && ex.id === h.clientReportId) || (h.startedAt && ex.startedAt === h.startedAt && h.endedAt && ex.endedAt === h.endedAt))
    );
    if (!alreadyArchived) {
      return res.status(409).json({
        success: false,
        code: 'STALE_SHIFT',
        storeId: targetStoreId,
        serverShiftId: existingPos.shiftId || null,
        serverShiftStartedAt: existingPos.shiftStartedAt || null,
        message: 'Old data replaced. Latest store data loaded.'
      });
    }
  }
  // Reject any new integrityOverrides submitted with a blank reason
  if (Array.isArray(h.integrityOverrides)) {
    for (const ov of h.integrityOverrides) {
      if (ov && !String(ov.reason || '').trim()) {
        return res.status(400).json({ success: false, code: 'REASON_REQUIRED', message: 'A written reason is required for an integrity override.' });
      }
    }
  }
  // Layer 3: validate open >= last close (respecting overrides with written reason from any signed-in store user; sold-out-again packs are normal store work)
  const incomingReportViolations = findShiftIntegrityViolations({
    storeId: targetStoreId,
    lotteryJurisdiction: h.lotteryJurisdiction || existingPos?.lotteryJurisdiction || null,
    customGames: Array.isArray(h.customGames) ? h.customGames : (existingPos?.customGames || []),
    shiftId: h.shiftId || null,
    shiftStartedAt: h.startedAt || h.shiftStartedAt || null,
    slots: Array.isArray(h.slotsSnapshot) ? h.slotsSnapshot : (Array.isArray(h.slots) ? h.slots : []),
    soldOutThisShift: Array.isArray(h.soldOutSnapshot) ? h.soldOutSnapshot : (Array.isArray(h.soldOutThisShift) ? h.soldOutThisShift : []),
    shiftHistory: existingPos?.shiftHistory || [],
    partialTakeOuts: existingPos?.partialTakeOuts || [],
    integrityOverrides: Array.isArray(h.integrityOverrides) ? h.integrityOverrides : (existingPos?.integrityOverrides || [])
  }, { existingSlotsOverride: existingPos?.slots, excludeShiftId: h.shiftId || h.id || null, excludeShiftStartedAt: h.startedAt || h.shiftStartedAt || null });
  if (incomingReportViolations.length > 0 && !h.isHistoricalBackfill) {
    return res.status(409).json({
      success: false,
      code: 'INTEGRITY_VIOLATION',
      storeId: targetStoreId,
      violations: incomingReportViolations,
      message: incomingReportViolations[0].message
    });
  }
  if (!isDbConnected || !pool) return res.status(503).json({ success: false, persistedToDb: false, code: 'DB_OFFLINE', message: 'MySQL is offline.' });

  let conn = null;
  let rawClientId = null;
  try {
    const shiftStoreRecord = (getAdminState()?.stores || []).find(s => s.storeId === targetStoreId) || req.storeRecord;
    const payload = buildShiftReportPersistencePayload(h, targetStoreId, shiftStoreRecord?.lotteryJurisdiction || null);
    const {
      shiftNumber,
      shiftDate,
      cashier,
      totalTicketsSold,
      totalSalesRevenue: lottoSales,
      onlineSales,
      cashes,
      onlineCashes,
      drawerFloat: floatVal,
      actualCashCounted: actualCash,
      expectedCash,
      drawerOverShort: overShort,
      lotteryJurisdiction: effectiveJur,
      startedAt,
      endedAt,
      snapshotSlots,
      soldOutRows
    } = payload;
    const shiftCustomGames = Array.isArray(h.customGames) ? h.customGames : [];

    rawClientId = String(h.clientReportId || h.id || (shiftNumber && endedAt ? `shift_${targetStoreId}_${shiftNumber}_${endedAt}` : '')).trim().slice(0, 120) || null;

    conn = await pool.getConnection();
    await conn.beginTransaction();

    if (rawClientId || (shiftNumber && startedAt && endedAt)) {
      const [existing] = await conn.query(
        `SELECT id FROM shift_reports
         WHERE store_id = ?
           AND ((? IS NOT NULL AND client_report_id = ?) OR (? IS NOT NULL AND ? IS NOT NULL AND shift_number = ? AND started_at = ? AND ended_at = ?))
         LIMIT 1`,
        [targetStoreId, rawClientId, rawClientId, startedAt || null, endedAt || null, shiftNumber, startedAt || '', endedAt || '']
      );
      if (existing && existing.length > 0) {
        await conn.commit();
        return res.json({ success: true, persistedToDb: true, duplicate: true, insertId: existing[0].id, expectedCash, shiftDate, message: 'Shift report already persisted.' });
      }
    }

    const query = `
      INSERT INTO shift_reports (
        shift_number, shift_date, cashier, total_tickets_sold, total_sales_revenue,
        online_sales, cashes, online_cashes, drawer_float, actual_cash_counted, expected_cash,
        drawer_over_short, slots_snapshot, sold_out_snapshot, lottery_jurisdiction, started_at, ended_at, store_id, client_report_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `;

    const [result] = await conn.query(query, [
      shiftNumber,
      shiftDate,
      cashier,
      totalTicketsSold,
      lottoSales,
      onlineSales,
      cashes,
      onlineCashes,
      floatVal,
      actualCash,
      expectedCash,
      overShort,
      JSON.stringify(snapshotSlots),
      JSON.stringify(soldOutRows),
      effectiveJur,
      startedAt,
      endedAt,
      targetStoreId,
      rawClientId
    ]);

    const shiftId = result.insertId;

    // Insert Itemized Shift Box Sales (NO EMPTY BOXES, includes sold-out/replaced rolls & Not in box full-book sales once)
    const shiftStateConfig = getStoreLotteryFormat(getAdminState(), shiftStoreRecord);
    const shiftCorrs = withStoreTime(() => getCorrectionsForShift({ dayReportCorrections: Array.isArray(h.dayReportCorrections) ? h.dayReportCorrections : [], shiftHistory: [h] }, h));
    const findCorrForShiftItem = (boxNum, packNum, isFbs = false) => shiftCorrs.find(c => {
      const cFbs = Boolean(c.isFullBookSale || String(c.boxNumber ?? c.box ?? '').trim() === '—');
      if (isFbs || cFbs) return isFbs && cFbs && (!packNum || !c.packNumber || isPackNumberMatch(packNum, c.origPackNumber || c.packNumber));
      if (Number(c.boxNumber ?? c.box) !== Number(boxNum)) return false;
      return (!c.origPackNumber && !c.packNumber) || !packNum || isPackNumberMatch(packNum, c.origPackNumber || c.packNumber) || isPackNumberMatch(packNum, c.newPackNumber || c.packNumber);
    }) || null;

    const shiftBoxRowsForEmail = [];
    const dedupedSoldOutRows = deduplicateSoldOutRecords(soldOutRows, { includeReturns: true, customGames: shiftCustomGames, jurisdiction: effectiveJur });
    for (const so of dedupedSoldOutRows) {
      if (!so || !so.packNumber || so.packNumber === '---' || !so.gameName) continue;
      const soCtx = { jurisdiction: so.jurisdiction || effectiveJur, customGames: shiftCustomGames, ...(shiftStateConfig ? { stateConfig: shiftStateConfig } : {}) };
      const corr = findCorrForShiftItem(so.isFullBookSale ? '—' : so.boxNumber, so.packNumber, Boolean(so.isFullBookSale));
      const sold = corr ? parseIntSafe(corr.newSold, 0) : computeReportBoxSoldCount(so, soCtx);
      const amt = corr ? parseNum(corr.newAmount, sold * parseNum(so.price, 0)) : calculateSoldOutRecordSalesAmount(so, soCtx);
      const rowData = {
        shiftId,
        shiftNumber,
        shiftDate,
        boxNumber: so.isFullBookSale ? null : so.boxNumber,
        gameName: corr?.newGameName || so.gameName,
        gameNumber: corr?.newGameNumber !== undefined ? corr.newGameNumber : (so.barcodePrefix || so.gameNumber || ''),
        packNumber: corr?.newPackNumber || so.packNumber,
        price: corr?.newPrice !== undefined ? parseNum(corr.newPrice, 0) : parseNum(so.price, 0),
        startTicket: corr?.newOpen ?? so.startTicket ?? 0,
        closeTicket: corr?.newClose ?? so.closeTicket ?? so.currentTicket ?? 0,
        sold,
        amount: amt,
        isCountdown: isCountUpOnly(so, soCtx) ? false : Boolean(so.isCountdown),
        isSoldOut: !so.isReturned,
        isReturned: Boolean(so.isReturned),
        isFullBookSale: Boolean(so.isFullBookSale)
      };
      shiftBoxRowsForEmail.push(rowData);
      await insertShiftBoxSaleRow(conn, rowData);
    }
    if (snapshotSlots.length > 0) {
      for (const s of snapshotSlots) {
        // Skip empty, pending, or prior-shift carried sold-out dispenser boxes
        if (!s.packNumber || s.packNumber === '---' || s.status === 'EMPTY' || s.status === 'PENDING_ACTIVATION' || s.isEmpty || s.carriedOverSoldOut || !s.gameName || s.gameName === 'Empty Slot') continue;
        // Skip if identical physical pack for this box already recorded in soldOutRows
        const dupSoldOut = dedupedSoldOutRows.some(so =>
          so && isSameSoldOutPackForBoxReport(so, s, { customGames: shiftCustomGames, jurisdiction: s.jurisdiction || effectiveJur }) &&
          Number(so.startTicket ?? 0) === Number(s.startTicket ?? 0)
        );
        if (dupSoldOut) continue;

        const slotCtx = { jurisdiction: s.jurisdiction || effectiveJur, customGames: shiftCustomGames, ...(shiftStateConfig ? { stateConfig: shiftStateConfig } : {}) };
        const corr = findCorrForShiftItem(s.boxNumber, s.packNumber, Boolean(s.isFullBookSale));
        const sold = corr ? parseIntSafe(corr.newSold, 0) : computeReportBoxSoldCount(s, slotCtx);
        const effPrice = corr?.newPrice !== undefined ? parseNum(corr.newPrice, 0) : parseNum(s.price, 0);
        const amt = corr ? parseNum(corr.newAmount, sold * effPrice) : (sold * effPrice);
        const rowData = {
          shiftId,
          shiftNumber,
          shiftDate,
          boxNumber: s.boxNumber,
          gameName: corr?.newGameName || s.gameName,
          gameNumber: corr?.newGameNumber !== undefined ? corr.newGameNumber : (s.barcodePrefix || s.gameNumber || ''),
          packNumber: corr?.newPackNumber || s.packNumber,
          price: effPrice,
          startTicket: corr?.newOpen ?? s.startTicket ?? 0,
          closeTicket: corr?.newClose ?? s.currentTicket ?? 0,
          sold,
          amount: amt,
          isCountdown: isCountUpOnly(s, slotCtx) ? false : Boolean(s.isCountdown),
          isSoldOut: s.status === 'SOLD_OUT' || Boolean(s.isSoldOut),
          isReturned: false,
          isFullBookSale: Boolean(s.isFullBookSale)
        };
        shiftBoxRowsForEmail.push(rowData);
        await insertShiftBoxSaleRow(conn, rowData);
      }
    }

    await queueWithReport(() => enqueueSavedShiftReportEmail({
      storeId: targetStoreId,
      storeName: h.storeName || shiftStoreRecord?.storeName || targetStoreId,
      reportId: rawClientId || String(shiftId),
      shiftNumber,
      reportDate: shiftDate,
      startedAt,
      endedAt,
      cashier,
      rows: shiftBoxRowsForEmail,
      salesByDay: getSalesByScanDay(shiftBoxRowsForEmail, h.startedAt, h.endedAt, h.scanDays),
      totalLotterySales: lottoSales,
      expectedCash,
      overShort,
      db: conn
    }), 'Shift report');
    await conn.commit();
    kickEmailOutboxWorker();
    res.json({ success: true, persistedToDb: true, insertId: shiftId, expectedCash, shiftDate, emailConfigured: isMailConfigured(), message: 'Shift report saved with date and active boxes!' });
  } catch (err) {
    if (conn) {
      try { await conn.rollback(); } catch (_) { }
    }
    if (err?.code === 'ER_DUP_ENTRY' && rawClientId) {
      try {
        const [ex] = await pool.query('SELECT id FROM shift_reports WHERE store_id = ? AND client_report_id = ? LIMIT 1', [targetStoreId, rawClientId]);
        if (ex && ex.length > 0) {
          return res.json({ success: true, persistedToDb: true, duplicate: true, insertId: ex[0].id, message: 'Shift report already persisted.' });
        }
      } catch (_) { }
    }
    if (isFatalDbConnectionError(err)) {
      markDatabaseOffline(err);
      return res.status(503).json({ success: false, persistedToDb: false, code: 'DB_OFFLINE', message: 'Database connection lost — shift report was not saved.' });
    }
    console.error('Error saving shift report to MySQL:', err);
    res.status(500).json({ success: false, persistedToDb: false, error: err.message });
  } finally {
    if (conn) {
      try { conn.release(); } catch (_) { }
    }
  }
});

// 6. Get All Shift Reports
app.get('/api/shift-reports', requireStoreActive, async (req, res) => {
  if (!isDbConnected || !pool) return res.status(503).json({ success: false, persistedToDb: false, code: 'DB_OFFLINE', message: 'MySQL is offline.' });
  try {
    const scopedStoreId = (req.storeSession && !req.adminSession)
      ? req.storeSession.storeId
      : (req.query.storeId || req.authorizedStoreId);
    const [rows] = await pool.query('SELECT * FROM shift_reports WHERE store_id = ? ORDER BY shift_number DESC LIMIT 100', [scopedStoreId]);
    res.json({ success: true, shifts: rows });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 7. Get Itemized Box Sales for a Shift
app.get('/api/shift-report/:id/boxes', requireStoreActive, async (req, res) => {
  if (!isDbConnected || !pool) return res.status(503).json({ success: false, persistedToDb: false, code: 'DB_OFFLINE', message: 'MySQL is offline.' });
  try {
    const scopedStoreId = (req.storeSession && !req.adminSession)
      ? req.storeSession.storeId
      : (req.query.storeId || req.authorizedStoreId);
    const [rows] = await pool.query(
      'SELECT b.* FROM shift_box_sales b INNER JOIN shift_reports r ON b.shift_id = r.id WHERE b.shift_id = ? AND r.store_id = ? ORDER BY COALESCE(b.box_number, 999999)',
      [req.params.id, scopedStoreId]
    );
    res.json({ success: true, boxes: rows });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 7b. Real Report Email Send-Again / Queue (owner/manager only, same store only)
app.post('/api/reports/send-email', requireStoreActive, async (req, res) => {
  try {
    if (!isServerSessionAuthorizedForReportCorrection(req)) {
      return res.status(403).json({ success: false, code: 'UNAUTHORIZED_ROLE', message: 'Only owners and managers can send or retry report emails.' });
    }
    const bodyStoreId = String(req.body?.storeId || '').trim();
    if (req.storeSession && !req.adminSession && bodyStoreId && bodyStoreId !== req.storeSession.storeId) {
      return res.status(403).json({ success: false, code: 'FORBIDDEN_STORE', message: 'Cannot send emails for another store.' });
    }
    const storeId = (req.storeSession && !req.adminSession)
      ? req.storeSession.storeId
      : (bodyStoreId || req.authorizedStoreId || '');
    if (!storeId) {
      return res.status(400).json({ success: false, code: 'STORE_REQUIRED', message: 'Store ID is required.' });
    }

    const { reportType: rawType, reportDate, shiftNumber, targetEmail, recipients: rawRecipients, reportId: rawReportId, reason } = req.body || {};
    const reportType = String(rawType || 'SHIFT').toUpperCase().includes('DAY') ? 'DAY' : 'SHIFT';

    let explicitRecipients = null;
    if (rawRecipients !== undefined || (typeof targetEmail === 'string' && targetEmail.trim() !== '')) {
      const check = normalizeRecipients(rawRecipients !== undefined ? rawRecipients : targetEmail, MAX_REPORT_RECIPIENTS);
      if (check.invalid.length > 0 || check.valid.length === 0) {
        return res.status(400).json({
          success: false,
          code: 'INVALID_EMAIL',
          message: check.invalid.length > 0 ? `Invalid recipient email address: ${check.invalid[0]}` : 'No valid recipient email address provided.'
        });
      }
      explicitRecipients = check.valid;
    }

    const posState = await loadExistingPosState(storeId, getPosStateFilePath(storeId));
    const st = getAdminState();
    const storeRec = (st.stores || []).find(s => s.storeId === storeId);
    // Only the store's own recipients: any other address is dropped and the store's own list is used
    if (explicitRecipients) {
      const own = resolveReportRecipients(storeId, posState, storeRec, { includeDisabledAutoSend: true });
      explicitRecipients = explicitRecipients.filter(e => own.includes(e));
      if (explicitRecipients.length === 0) explicitRecipients = null;
    }
    const storeName = storeRec?.storeName || posState?.storeName || storeId;
    const recipients = isTestStoreRecord(storeRec, storeId)
      ? resolveReportRecipients(storeId, posState, storeRec)
      : (explicitRecipients || resolveReportRecipients(storeId, posState, storeRec, { includeDisabledAutoSend: true }));
    if (recipients.length === 0) {
      return res.status(400).json({
        success: false,
        code: 'NO_RECIPIENTS',
        message: isTestStoreRecord(storeRec, storeId)
          ? 'Test stores only email OWNER_REPORT_COPY_EMAIL (not set).'
          : 'No valid report email addresses are configured for this store.'
      });
    }
    const rawCopyEmailSend = normalizeRecipients([process.env.OWNER_REPORT_COPY_EMAIL || ''], 1).valid[0] || '';
    const storeOwnEmailsSend = getConfiguredStoreReportEmails(posState, storeRec);
    const hideCopyInSendResp = !req.adminSession && Boolean(rawCopyEmailSend) && !storeOwnEmailsSend.includes(rawCopyEmailSend) && !explicitRecipients?.includes(rawCopyEmailSend);
    const visibleSendRecipients = hideCopyInSendResp ? recipients.filter(r => r !== rawCopyEmailSend) : recipients;

    const dDate = resolveReportEmailDay(posState, reportDate);
    const reportId = String(rawReportId || (reportType === 'DAY'
      ? `day_${storeId}_${dDate}`
      : `shift_${storeId}_${parseIntSafe(shiftNumber || posState?.shiftNumber, 1)}_${posState?.shiftEndedAt || formatLocalBusinessDate(reportDate)}`)).trim().slice(0, 120);

    let msg;
    if (reportType === 'SHIFT') {
      const savedShift = findSavedShiftForEmail(posState, rawReportId, shiftNumber);
      const built = savedShift
        ? buildShiftEmailDataFromPosState(storeId, savedShift, storeRec, { correctionState: posState })
        : buildShiftEmailDataFromPosState(storeId, posState, storeRec, { shiftNumber, reportDate: posState?.shiftStatus === 'SHIFT_ENDED' && posState?.shiftEndedAt ? null : reportDate });
      msg = buildReportEmailMessage({
        storeName,
        reportType: 'SHIFT',
        reportDate: built.reportDate,
        shiftNumber: built.shiftNumber,
        startedAt: built.startedAt,
        endedAt: built.endedAt,
        cashier: built.cashier,
        rows: built.rows,
        salesByDay: built.salesByDay,
        totalLotterySales: built.totalLotterySales,
        expectedCash: built.expectedCash,
        overShort: built.overShort,
        isCorrection: Boolean(reason),
        correctionReason: reason || ''
      });
    } else {
      const built = buildDayEmailDataFromPosState(storeId, posState, storeRec, dDate);
      msg = buildReportEmailMessage({
        storeName,
        reportType: 'DAY',
        reportDate: dDate,
        cashier: posState?.cashierName || 'Owner',
        rows: built.rows,
        totalLotterySales: built.totalLotterySales,
        expectedCash: built.expectedCash,
        overShort: built.overShort,
        isCorrection: Boolean(reason),
        correctionReason: reason || ''
      });
    }

    const enq = await enqueueReportEmails({
      storeId,
      reportType,
      reportId,
      subject: msg.subject,
      html: msg.html,
      recipients,
      allowNewVersion: true
    });

    if (isDbConnected && pool) {
      try {
        await pool.query(
          `INSERT INTO audit_logs (id, store_id, admin_username, action_type, target_entity, target_id, details)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [
            `mail_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            storeId,
            req.adminSession?.username || req.storeSession?.username || 'SYSTEM_MAILER',
            'REPORT_EMAIL_QUEUED',
            reportType,
            reportId,
            JSON.stringify({ reportDate, shiftNumber, recipients, version: enq.version, queuedCount: enq.queuedCount, status: enq.emailConfigured ? 'QUEUED' : 'NOT_CONFIGURED' })
          ]
        );
      } catch (_) { }
    }

    const configured = enq.emailConfigured;
    return res.json({
      success: true,
      reportId,
      reportType,
      version: enq.version,
      recipients: visibleSendRecipients,
      queuedCount: enq.queuedCount,
      emailConfigured: configured,
      status: configured ? 'QUEUED' : 'NOT_CONFIGURED',
      label: configured ? 'Email queued' : 'Email not set up',
      message: configured
        ? `Email queued for ${visibleSendRecipients.length} recipient${visibleSendRecipients.length === 1 ? '' : 's'}.`
        : 'Email not set up — report stays queued until email is configured.'
    });
  } catch (err) {
    console.error('Error queueing report email:', err);
    return res.status(500).json({ success: false, message: 'Failed to queue report email.' });
  }
});

// 7c. Real Report Email Outbox Status (per store)
app.get('/api/reports/email-status', requireStoreActive, async (req, res) => {
  try {
    const qStoreId = String(req.query.storeId || '').trim();
    if (req.storeSession && !req.adminSession && qStoreId && qStoreId !== req.storeSession.storeId) {
      return res.status(403).json({ success: false, code: 'FORBIDDEN_STORE', message: 'Cannot inspect another store\'s email status.' });
    }
    const storeId = (req.storeSession && !req.adminSession)
      ? req.storeSession.storeId
      : (qStoreId || req.authorizedStoreId || '');
    if (!storeId) {
      return res.status(400).json({ success: false, code: 'STORE_REQUIRED', message: 'Store ID is required.' });
    }
    const isPrivileged = isServerSessionAuthorizedForReportCorrection(req);
    const mailCfg = getMailConfigStatus();
    const configured = mailCfg.configured;
    const rawCopyEmail = normalizeRecipients([process.env.OWNER_REPORT_COPY_EMAIL || ''], 1).valid[0] || '';
    let hideOwnerCopyEmail = '';
    if (!req.adminSession && rawCopyEmail) {
      const posForStatus = await loadExistingPosState(storeId, getPosStateFilePath(storeId));
      const storeRecForStatus = (getAdminState()?.stores || []).find(s => s.storeId === storeId) || null;
      const storeOwnEmails = getConfiguredStoreReportEmails(posForStatus, storeRecForStatus);
      if (!storeOwnEmails.includes(rawCopyEmail)) {
        hideOwnerCopyEmail = rawCopyEmail;
      }
    }
    const rows = await listReportEmailOutboxRows(storeId);
    const byKey = {};
    let latestShift = null;
    let latestDay = null;
    for (const row of rows) {
      if (hideOwnerCopyEmail && String(row.recipient || '').trim().toLowerCase() === hideOwnerCopyEmail) {
        continue;
      }
      const k = `${row.report_type}:${row.report_id}`;
      if (!byKey[k]) {
        byKey[k] = { reportType: row.report_type, reportId: row.report_id, version: row.version, items: [], createdAt: row.created_at };
      }
      if (row.version > byKey[k].version) {
        byKey[k].version = row.version;
        byKey[k].items = [row];
        byKey[k].createdAt = row.created_at;
      } else if (row.version === byKey[k].version) {
        byKey[k].items.push(row);
      }
    }
    const summarize = (group) => {
      const items = group.items || [];
      const hasFailed = items.some(x => x.status === 'FAILED');
      const allSent = items.length > 0 && items.every(x => x.status === 'SENT');
      const lastError = items.find(x => x.last_error)?.last_error || null;
      const status = hasFailed ? 'FAILED' : (allSent ? 'SENT' : (configured ? 'QUEUED' : (isPrivileged ? 'NOT_CONFIGURED' : 'QUEUED')));
      const label = status === 'SENT'
        ? 'Emailed'
        : (status === 'FAILED' ? formatEmailFailureLabel(lastError) : (status === 'NOT_CONFIGURED' ? 'Email not set up' : 'Email queued'));
      return {
        reportType: group.reportType,
        reportId: group.reportId,
        version: group.version,
        status,
        label,
        recipients: items.map(x => ({ recipient: x.recipient, status: x.status, attempts: x.attempts, lastError: x.last_error || null, sentAt: x.sent_at || null, messageId: x.brevo_message_id || null })),
        attempts: items.reduce((m, x) => Math.max(m, Number(x.attempts) || 0), 0),
        lastError,
        sentAt: items.find(x => x.sent_at)?.sent_at || null,
        createdAt: group.createdAt
      };
    };
    const reports = {};
    for (const [k, g] of Object.entries(byKey)) {
      const s = summarize(g);
      reports[k] = s;
      if (s.reportType === 'SHIFT' && (!latestShift || new Date(s.createdAt) >= new Date(latestShift.createdAt))) latestShift = s;
      if (s.reportType === 'DAY' && (!latestDay || new Date(s.createdAt) >= new Date(latestDay.createdAt))) latestDay = s;
    }
    return res.json({
      success: true,
      storeId,
      emailConfigured: configured,
      mailProvider: mailCfg.provider,
      emailReason: mailCfg.reason,
      isPrivileged,
      reports,
      latestShift,
      latestDay
    });
  } catch (err) {
    console.error('Error reading email status:', err);
    return res.status(500).json({ success: false, message: 'Failed to read email status.' });
  }
});

// Persistent storage paths for multi-client state & users synchronization
const LICENSES_DIR = path.join(DATA_DIR, 'licenses');
if (!fs.existsSync(DATA_DIR)) {
  try { fs.mkdirSync(DATA_DIR, { recursive: true }); } catch (_) { }
}
if (!fs.existsSync(LICENSES_DIR)) {
  try { fs.mkdirSync(LICENSES_DIR, { recursive: true }); } catch (_) { }
}
const POS_STATE_FILE = path.join(DATA_DIR, 'pos_state.json');
const USERS_FILE = path.join(DATA_DIR, 'registered_users.json');

const ALLOWED_LICENSE_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.tif', '.tiff',
  '.pdf', '.txt', '.csv',
  '.zip', '.7z', '.rar', '.tar', '.gz',
  '.enc', '.gpg', '.pgp', '.asc', '.p7m', '.p7s'
]);

const MIME_BY_EXT = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.tif': 'image/tiff',
  '.tiff': 'image/tiff',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.zip': 'application/zip',
  '.7z': 'application/x-7z-compressed',
  '.rar': 'application/vnd.rar',
  '.tar': 'application/x-tar',
  '.gz': 'application/gzip',
  '.enc': 'application/octet-stream',
  '.gpg': 'application/pgp-encrypted',
  '.pgp': 'application/pgp-encrypted',
  '.asc': 'application/pgp-signature',
  '.p7m': 'application/pkcs7-mime',
  '.p7s': 'application/pkcs7-signature'
};

const ARCHIVE_EXTS = new Set(['.zip', '.7z', '.rar', '.tar', '.gz']);
const ENCRYPTED_EXTS = new Set(['.enc', '.gpg', '.pgp', '.asc', '.p7m', '.p7s']);

function sanitizeRelativePath(rawPath, fallbackName) {
  const cleaned = String(rawPath || fallbackName || 'file')
    .replace(/\\/g, '/')
    .split('/')
    .map(seg => seg.trim())
    .filter(seg => seg && seg !== '.' && seg !== '..' && !seg.startsWith('__MACOSX'))
    .join('/');
  return cleaned || fallbackName || 'file';
}

// Parse PKZIP Central Directory without external dependencies (supports ZipCrypto/AES encrypted flag detection)
function parseZipDirectory(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 22) return null;
  const minOffset = Math.max(0, buf.length - 65557);
  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= minOffset; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) return null;

  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);
  const entries = [];
  let pos = cdOffset;

  for (let i = 0; i < totalEntries && pos + 46 <= buf.length; i++) {
    if (buf.readUInt32LE(pos) !== 0x02014b50) break;
    const flags = buf.readUInt16LE(pos + 8);
    const method = buf.readUInt16LE(pos + 10);
    const compressedSize = buf.readUInt32LE(pos + 20);
    const uncompressedSize = buf.readUInt32LE(pos + 24);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const localHeaderOffset = buf.readUInt32LE(pos + 42);
    const entryName = buf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');
    pos += 46 + nameLen + extraLen + commentLen;

    if (!entryName || entryName.endsWith('/')) continue;
    const ext = path.extname(entryName).toLowerCase();
    entries.push({
      name: entryName,
      ext,
      method,
      encrypted: (flags & 1) !== 0 || ENCRYPTED_EXTS.has(ext),
      compressedSize,
      uncompressedSize,
      localHeaderOffset
    });
  }
  return entries;
}

function extractZipEntry(buf, targetName) {
  const entries = parseZipDirectory(buf);
  if (!entries) return { error: 'Not a valid ZIP archive.' };
  const entry = entries.find(e => e.name === targetName);
  if (!entry) return { error: 'Entry not found in ZIP archive.' };
  if (entry.encrypted) return { error: 'Entry is password-encrypted inside the ZIP. Download the archive and open with the provided password.' };
  if (entry.uncompressedSize > 15 * 1024 * 1024) return { error: 'ZIP entry exceeds 15 MB preview limit.' };

  const lh = entry.localHeaderOffset;
  if (lh + 30 > buf.length || buf.readUInt32LE(lh) !== 0x04034b50) {
    return { error: 'Invalid local ZIP file header.' };
  }
  const lNameLen = buf.readUInt16LE(lh + 26);
  const lExtraLen = buf.readUInt16LE(lh + 28);
  const dataStart = lh + 30 + lNameLen + lExtraLen;
  const dataEnd = Math.min(buf.length, dataStart + entry.compressedSize);
  const raw = buf.subarray(dataStart, dataEnd);

  try {
    const out = entry.method === 0
      ? raw
      : entry.method === 8
        ? zlib.inflateRawSync(raw, { maxOutputLength: 15 * 1024 * 1024 })
        : null;
    if (!out) return { error: `ZIP compression method (${entry.method}) cannot be previewed inline. Download the ZIP file instead.` };
    return { buffer: out, entry };
  } catch (err) {
    return { error: `Failed to decompress ZIP entry: ${err.message}` };
  }
}

function saveLicenseAttachments(appId, files = []) {
  if (!Array.isArray(files) || files.length === 0) return [];
  const saved = [];
  const maxFiles = Math.min(files.length, 25);
  let totalBytes = 0;

  for (let i = 0; i < maxFiles; i++) {
    const f = files[i] || {};
    const dataUrl = String(f.dataUrl || f.data || '');
    const match = /^data:([a-zA-Z0-9.+/-]*);base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
    if (!match) continue;

    const declaredMime = String(match[1] || f.mimeType || '').toLowerCase();
    const origName = String(f.name || `license_${i + 1}`).trim();
    let ext = path.extname(origName).toLowerCase();
    if (!ext && declaredMime) {
      const mimeEntry = Object.entries(MIME_BY_EXT).find(([, m]) => m.split(';')[0] === declaredMime);
      if (mimeEntry) ext = mimeEntry[0];
    }
    if (!ALLOWED_LICENSE_EXTENSIONS.has(ext)) continue;

    const buf = Buffer.from(match[2], 'base64');
    // Limit each file to 15 MB and cumulative payload to 45 MB
    if (buf.length === 0 || buf.length > 15 * 1024 * 1024 || totalBytes + buf.length > 45 * 1024 * 1024) continue;
    totalBytes += buf.length;

    const relativePath = sanitizeRelativePath(f.relativePath || origName, origName);
    const safeBase = path.basename(origName).replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 60) || `license_${i + 1}${ext}`;
    const storedName = `app_${appId}_${i + 1}_${safeBase.endsWith(ext) ? safeBase : safeBase + ext}`;
    writeBufferAtomic(path.join(LICENSES_DIR, storedName), buf);

    const mimeType = MIME_BY_EXT[ext] || declaredMime || 'application/octet-stream';
    let zipEntries = null;
    let hasEncryptedEntries = false;
    if (ext === '.zip') {
      const parsed = parseZipDirectory(buf);
      if (parsed) {
        zipEntries = parsed.map(({ name, ext: entryExt, uncompressedSize, encrypted }) => ({
          name,
          ext: entryExt,
          size: uncompressedSize,
          encrypted
        }));
        hasEncryptedEntries = parsed.some(e => e.encrypted);
      }
    }

    const isEncrypted = ENCRYPTED_EXTS.has(ext) || hasEncryptedEntries || Boolean(f.isEncrypted);
    const isArchive = ARCHIVE_EXTS.has(ext);
    const sha256 = crypto.createHash('sha256').update(buf).digest('hex');

    saved.push({
      id: `lic_${appId}_${i + 1}`,
      name: path.basename(relativePath) || origName,
      relativePath,
      ext,
      storedName,
      mimeType,
      size: buf.length,
      sha256,
      isArchive,
      isEncrypted,
      zipEntries
    });
  }
  return saved;
}

function getPosStateFilePath(storeId = 'store_amigo') {
  const cleanId = String(storeId || 'store_amigo').replace(/[^a-zA-Z0-9_-]/g, '_');
  return path.join(DATA_DIR, `pos_state_${cleanId}.json`);
}

function preserveCorruptJsonFile(filePath) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return null;
    const backupPath = `${filePath}.corrupt.${Date.now()}`;
    fs.copyFileSync(filePath, backupPath);
    console.error(`❌ Preserved corrupt JSON copy at: ${backupPath}`);
    return backupPath;
  } catch (err) {
    console.error(`❌ Failed to preserve corrupt JSON copy for ${filePath}:`, err.message);
    return null;
  }
}

function writeBufferAtomic(filePath, buf) {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const tmpFile = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  let fd = null;
  try {
    fd = fs.openSync(tmpFile, 'w');
    fs.writeFileSync(fd, buf);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    let lastErr = null;
    for (let i = 0; i < 15; i++) {
      try {
        fs.renameSync(tmpFile, filePath);
        return;
      } catch (renameErr) {
        lastErr = renameErr;
        if ((renameErr.code === 'EPERM' || renameErr.code === 'EBUSY') && i < 14) {
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
          continue;
        }
        throw renameErr;
      }
    }
    throw lastErr || new Error(`Atomic rename failed for ${filePath}`);
  } catch (err) {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch (_) { }
    }
    try { if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile); } catch (_) { }
    throw err;
  }
}

function writeJsonFileAtomic(filePath, jsonText) {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const tmpFile = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  let fd = null;
  try {
    fd = fs.openSync(tmpFile, 'w');
    fs.writeFileSync(fd, jsonText, 'utf8');
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;

    // Keep one rolling .bak copy of the last valid JSON (skip write-once archive snapshots)
    if (filePath.endsWith('.json') && !filePath.includes('pre_clear_backups') && fs.existsSync(filePath)) {
      try {
        const stat = fs.statSync(filePath);
        if (stat.size > 2) {
          const prev = fs.readFileSync(filePath, 'utf8');
          JSON.parse(prev);
          fs.copyFileSync(filePath, `${filePath}.bak`);
        }
      } catch (_) { }
    }

    let lastErr = null;
    for (let i = 0; i < 15; i++) {
      try {
        fs.renameSync(tmpFile, filePath);
        return;
      } catch (renameErr) {
        lastErr = renameErr;
        if ((renameErr.code === 'EPERM' || renameErr.code === 'EBUSY') && i < 14) {
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
          continue;
        }
        throw renameErr;
      }
    }
    throw lastErr || new Error(`Atomic rename failed for ${filePath}`);
  } catch (err) {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch (_) { }
    }
    try { if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile); } catch (_) { }
    throw err;
  }
}

const corruptPosFilesPreserved = new Set();
const storeStateMutexes = new Map();
function withStoreStateLock(storeId, fn) {
  const key = String(storeId || 'store_amigo');
  const prev = storeStateMutexes.get(key) || Promise.resolve();
  const next = prev.then(fn, fn);
  storeStateMutexes.set(key, next.catch(() => { }));
  return next.finally(() => {
    if (storeStateMutexes.get(key) === next) storeStateMutexes.delete(key);
  });
}

function readPosStateDiskFile(targetFile) {
  if (!targetFile || !fs.existsSync(targetFile)) return { state: null, corrupt: false };
  try {
    return { state: JSON.parse(fs.readFileSync(targetFile, 'utf8')), corrupt: false };
  } catch (err) {
    console.error(`❌ Corrupt JSON detected in ${targetFile}: ${err.message}`);
    if (!corruptPosFilesPreserved.has(targetFile)) {
      corruptPosFilesPreserved.add(targetFile);
      preserveCorruptJsonFile(targetFile);
    }
    const bakFile = `${targetFile}.bak`;
    if (fs.existsSync(bakFile)) {
      try {
        const bakParsed = JSON.parse(fs.readFileSync(bakFile, 'utf8'));
        console.warn(`⚠️ Recovered ${targetFile} from backup ${bakFile}`);
        return { state: bakParsed, corrupt: false, fromBackup: true };
      } catch (_) { }
    }
    return { state: null, corrupt: true };
  }
}

async function loadExistingPosState(storeId, targetFile, dbConn = null, { beforeWrite = false } = {}) {
  let dbState = null;
  let diskState = null;
  let diskCorrupt = false;
  const queryable = dbConn || (isDbConnected && pool ? pool : null);
  if (queryable) {
    try {
      const lockClause = dbConn ? ' FOR UPDATE' : '';
      let [rows] = await queryable.query(`SELECT state_data FROM store_pos_state WHERE store_id = ? LIMIT 1${lockClause}`, [storeId]);
      if (rows.length === 0 && storeId === 'store_amigo') {
        const [legacyRows] = await queryable.query(`SELECT state_data FROM pos_state WHERE id = 1 LIMIT 1${lockClause}`);
        rows = legacyRows;
      }
      if (rows.length > 0 && rows[0].state_data) {
        dbState = JSON.parse(rows[0].state_data);
      }
    } catch (err) {
      if (isFatalDbConnectionError(err)) markDatabaseOffline(err);
      // A failed read is not an empty store: never save over data that could not be read
      if (beforeWrite && !(err instanceof SyntaxError)) throw Object.assign(new Error(err.message), { code: 'DB_OFFLINE', statusCode: 503 });
    }
  }
  const diskRes = readPosStateDiskFile(targetFile);
  diskState = diskRes.state;
  diskCorrupt = diskRes.corrupt;
  if (!dbState && !diskState && diskCorrupt) {
    throw Object.assign(new Error(`State file for ${storeId} is corrupt; refusing to overwrite it. Corrupt copy preserved.`), { code: 'CORRUPT_STATE_FILE', statusCode: 500 });
  }
  if (dbState && diskState) {
    return (Number(diskState.serverRevision) || 0) > (Number(dbState.serverRevision) || 0) ? diskState : dbState;
  }
  return dbState || diskState || null;
}

function posStateHasCommittedData(obj) {
  if (!obj || typeof obj !== 'object') return false;
  return Boolean(
    (obj.slots || []).some(s => s && (s.status === 'ACTIVE' || s.status === 'SOLD_OUT') && s.packNumber) ||
    obj.shiftStatus === 'SHIFT_ENDED' ||
    (obj.soldOutThisShift || []).length > 0 ||
    (obj.shiftHistory || []).length > 0 ||
    (obj.inStockInventory || []).length > 0 ||
    (obj.inventory || []).length > 0 ||
    (obj.partialTakeOuts || []).length > 0 ||
    (obj.auditTrail || []).length > 0 ||
    (obj.customGames || []).length > 0 ||
    (obj.scPackCorrections && Object.keys(obj.scPackCorrections).length > 0) ||
    Boolean(obj.dayReportCorrection) ||
    (Array.isArray(obj.dayReportCorrections) && obj.dayReportCorrections.length > 0) ||
    (Array.isArray(obj.correctionsApplied) && obj.correctionsApplied.length > 0)
  );
}

const SERVER_OWNER_MANAGER_ROLES = new Set([
  'STORE_OWNER', 'OWNER', 'MANAGER', 'STORE_MANAGER', 'OWNER / ADMIN', 'SUPER_ADMIN', 'ADMIN'
]);

function isServerSessionStoreOwner(req) {
  if (req?.adminSession) return true;
  const sess = req?.storeSession;
  if (!sess) return false;
  const role = String(sess.role || '').trim().toUpperCase();
  if (SERVER_OWNER_MANAGER_ROLES.has(role)) return true;
  if (role === 'STORE_USER') {
    const ownerUser = String(req?.storeRecord?.ownerUsername || '').trim().toLowerCase();
    const sessUser = String(sess.username || '').trim().toLowerCase();
    return Boolean(sess.isStoreOwner || (ownerUser && sessUser && ownerUser === sessUser));
  }
  return false;
}

function isServerSessionAuthorizedForReportCorrection(req) {
  if (req?.adminSession) return true;
  const sess = req?.storeSession;
  if (!sess) return false;
  return Boolean(sess.username || sess.userId || sess.storeId || sess.role || sess.isStoreOwner);
}

function collectCorrectionRecords(obj) {
  if (!obj || typeof obj !== 'object') return [];
  const list = [];
  const pushItem = (c) => {
    if (!c || typeof c !== 'object') return;
    list.push(c);
  };
  if (Array.isArray(obj.dayReportCorrections)) obj.dayReportCorrections.forEach(pushItem);
  if (Array.isArray(obj.correctionsApplied)) obj.correctionsApplied.forEach(pushItem);
  if (obj.dayReportCorrection && typeof obj.dayReportCorrection === 'object') {
    const leg = obj.dayReportCorrection;
    if (!list.some(c => c && ((c.id && leg.id && c.id === leg.id) || (
      Number(c.boxNumber ?? c.box ?? 0) === Number(leg.boxNumber ?? leg.box ?? 0) &&
      String(c.packNumber ?? c.pack ?? '') === String(leg.packNumber ?? leg.pack ?? '') &&
      String(c.correctedAt || '') === String(leg.correctedAt || '')
    )))) {
      list.push(leg);
    }
  }
  return list;
}

function correctionMatchesExisting(inc, ex) {
  if (!inc || !ex) return false;
  return Number(inc.boxNumber ?? inc.box ?? 0) === Number(ex.boxNumber ?? ex.box ?? 0) &&
    String(inc.packNumber ?? inc.pack ?? '') === String(ex.packNumber ?? ex.pack ?? '') &&
    String(inc.date || '') === String(ex.date || '') &&
    String(inc.field || 'close').toLowerCase() === String(ex.field || 'close').toLowerCase() &&
    Number(inc.newOpen ?? 0) === Number(ex.newOpen ?? 0) &&
    Number(inc.newClose ?? 0) === Number(ex.newClose ?? 0) &&
    Number(inc.newSold ?? 0) === Number(ex.newSold ?? 0) &&
    String(inc.reason || '').trim() === String(ex.reason || '').trim() &&
    String(inc.correctedAt || '') === String(ex.correctedAt || '');
}

function validateIncomingReportCorrections(req, existingObj, incomingObj) {
  const incomingCorrs = collectCorrectionRecords(incomingObj);
  const existingCorrs = collectCorrectionRecords(existingObj);
  const existingById = new Map();
  for (const ex of existingCorrs) {
    if (ex?.id) existingById.set(String(ex.id), ex);
  }
  const existingAuditKeys = new Set(
    (Array.isArray(existingObj?.auditTrail) ? existingObj.auditTrail : [])
      .filter(a => a && a.action === 'REPORT_LINE_CORRECTION')
      .map(a => a.id || `${a.timestamp || ''}|${a.box || ''}|${a.packNumber || ''}|${a.reason || ''}`)
  );

  for (const inc of incomingCorrs) {
    const exMatch = (inc.id && existingById.get(String(inc.id))) || existingCorrs.find(ex => correctionMatchesExisting(inc, ex));
    if (exMatch && correctionMatchesExisting(inc, exMatch)) {
      if (exMatch.original) inc.original = exMatch.original;
      continue;
    }
    if (!isServerSessionAuthorizedForReportCorrection(req)) {
      return { ok: false, status: 403, code: 'UNAUTHORIZED_ROLE', message: 'Access denied: only a Store Owner or Manager can save report corrections.' };
    }
    const reason = String(inc.reason || '').trim();
    if (!reason) {
      return { ok: false, status: 400, code: 'REASON_REQUIRED', message: 'A reason is required for every report correction.' };
    }
    const isFullBookCorr = Boolean(inc.isFullBookSale || String(inc.boxNumber ?? inc.box ?? '') === '—');
    const boxNum = Number(inc.boxNumber ?? inc.box);
    if (!isFullBookCorr && (!Number.isFinite(boxNum) || boxNum < 1)) {
      return { ok: false, status: 400, code: 'INVALID_CORRECTION', message: 'Report correction must identify a valid box number.' };
    }
    for (const numField of ['newOpen', 'newClose', 'newSold']) {
      if (inc[numField] !== undefined && inc[numField] !== null) {
        const val = Number(inc[numField]);
        if (!Number.isFinite(val) || val < 0) {
          return { ok: false, status: 400, code: 'INVALID_CORRECTION', message: `Report correction ${numField} must be a non-negative number.` };
        }
      }
    }
    if (exMatch?.original) {
      inc.original = exMatch.original;
    }
  }

  const incomingAuditCorrs = (Array.isArray(incomingObj?.auditTrail) ? incomingObj.auditTrail : [])
    .filter(a => a && a.action === 'REPORT_LINE_CORRECTION');
  for (const aud of incomingAuditCorrs) {
    const key = aud.id || `${aud.timestamp || ''}|${aud.box || ''}|${aud.packNumber || ''}|${aud.reason || ''}`;
    if (existingAuditKeys.has(key)) continue;
    if (!isServerSessionAuthorizedForReportCorrection(req)) {
      return { ok: false, status: 403, code: 'UNAUTHORIZED_ROLE', message: 'Access denied: only a Store Owner or Manager can record report correction audit entries.' };
    }
    if (!String(aud.reason || '').trim()) {
      return { ok: false, status: 400, code: 'REASON_REQUIRED', message: 'A reason is required for every report correction audit entry.' };
    }
  }

  return { ok: true };
}

async function archivePosStateBackup(storeId, stateObj, reason = 'backup', createdBy = 'system') {
  if (!stateObj || stateObj.dataCleared) return null;
  if (!posStateHasCommittedData(stateObj)) return null;
  const cleanId = String(storeId || 'store_amigo').replace(/[^a-zA-Z0-9_-]/g, '_');
  const cleanReason = String(reason || 'backup').replace(/[^a-zA-Z0-9_-]/g, '_');
  const backupTs = Date.now();
  const backupRand = crypto.randomBytes(3).toString('hex');
  const backupId = `bkp_${cleanId}_${backupTs}_${backupRand}`;
  const envelope = {
    id: backupId,
    archivedAt: new Date().toISOString(),
    reason,
    storeId,
    serverRevision: Number(stateObj.serverRevision) || 1,
    createdBy,
    state: stateObj
  };
  let backupFile = null;
  try {
    const backupDir = path.join(DATA_DIR, 'pre_clear_backups');
    backupFile = path.join(backupDir, `pos_state_${cleanId}_${cleanReason}_${backupTs}_${backupRand}.json`);
    writeJsonFileAtomic(backupFile, JSON.stringify(envelope));
  } catch (err) {
    console.warn(`Warning archiving POS state disk backup for ${storeId}:`, err.message);
  }
  if (isDbConnected && pool) {
    try {
      const activeCount = (stateObj.slots || []).filter(s => s && s.status === 'ACTIVE' && s.packNumber).length;
      const shiftCount = Array.isArray(stateObj.shiftHistory) ? stateObj.shiftHistory.length : 0;
      const invCount = Array.isArray(stateObj.inStockInventory) ? stateObj.inStockInventory.length : 0;
      await pool.query(
        `INSERT INTO pos_state_backups (id, store_id, backup_reason, server_revision, shift_count, active_box_count, inventory_count, state_data, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [backupId, storeId, cleanReason, Number(stateObj.serverRevision) || 1, shiftCount, activeCount, invCount, JSON.stringify(stateObj), String(createdBy || 'system').slice(0, 80)]
      );
      return { backupId, backupFile, persistedToDb: true };
    } catch (dbErr) {
      if (isFatalDbConnectionError(dbErr)) markDatabaseOffline(dbErr);
      console.warn(`Warning archiving MySQL POS backup for ${storeId}:`, dbErr.message);
    }
  }
  return backupFile ? { backupId, backupFile, persistedToDb: false } : null;
}

function mergePreservedShiftHistory(existingHistory, incomingHistory) {
  const merged = new Map();
  const keyOf = (sh) => sh ? `${sh.id || ''}|${sh.shiftNumber || ''}|${sh.startedAt || ''}|${sh.endedAt || ''}` : '';
  for (const sh of (Array.isArray(existingHistory) ? existingHistory : [])) {
    if (sh) merged.set(keyOf(sh), sh);
  }
  for (const sh of (Array.isArray(incomingHistory) ? incomingHistory : [])) {
    if (sh) merged.set(keyOf(sh), sh);
  }
  return Array.from(merged.values()).sort((a, b) => new Date(a?.endedAt || a?.startedAt || 0) - new Date(b?.endedAt || b?.startedAt || 0));
}

const ALLOWED_REMOVAL_MUTATIONS = new Set([
  'ACTIVATE_INTO_BOX', 'SOLD_OUT', 'RETURN', 'FULL_BOOK_SALE', 'ARCHIVE_DELETE',
  'UNDO_ACTIVATION', 'UNDO_SOLD_OUT', 'UNDO_FULL_BOOK_SALE', 'UNDO_ADD_TO_IN_STOCK',
  'UNDO_RETURN', 'LOADED_BY_MISTAKE', 'SET_COUNT_ZERO', 'EDIT_BOOK',
  'RESOLVE_PENDING', 'MOVE_BOX', 'DISCONTINUED', 'DAMAGED', 'RESTORE_ARCHIVED',
  'RESET_SHIFT_SALES'
]);

function mergePreservedPosState(existingObj, incomingObj) {
  if (!existingObj || !incomingObj || incomingObj.__explicitWipe || incomingObj.dataCleared) return incomingObj;
  if (Array.isArray(existingObj.shiftHistory) && existingObj.shiftHistory.length > 0) {
    incomingObj.shiftHistory = dropRemovedShifts(mergePreservedShiftHistory(existingObj.shiftHistory, incomingObj.shiftHistory), existingObj);
    if (existingObj.removedShiftEnds) incomingObj.removedShiftEnds = existingObj.removedShiftEnds;
  }
  // Preserve append-only audit trail across syncs
  if (Array.isArray(existingObj.auditTrail) || Array.isArray(incomingObj.auditTrail)) {
    const seen = new Map();
    for (const item of [...(Array.isArray(incomingObj.auditTrail) ? incomingObj.auditTrail : []), ...(Array.isArray(existingObj.auditTrail) ? existingObj.auditTrail : [])]) {
      if (!item) continue;
      const k = item.id || `${item.timestamp || item.createdAt || ''}|${item.action || item.type || ''}|${item.packNumber || ''}`;
      if (!seen.has(k)) seen.set(k, item);
    }
    incomingObj.auditTrail = Array.from(seen.values()).slice(0, 500);
  }
  // Preserve SC check-digit manual corrections & custom games missing from incoming payload
  if (existingObj.scPackCorrections && typeof existingObj.scPackCorrections === 'object' && !Array.isArray(existingObj.scPackCorrections)) {
    const nextCorr = { ...(incomingObj.scPackCorrections && typeof incomingObj.scPackCorrections === 'object' ? incomingObj.scPackCorrections : {}) };
    for (const [k, v] of Object.entries(existingObj.scPackCorrections)) {
      if (v && !(k in nextCorr)) nextCorr[k] = v;
    }
    incomingObj.scPackCorrections = nextCorr;
  }
  if (Array.isArray(existingObj.customGames) && existingObj.customGames.length > 0) {
    const curGames = Array.isArray(incomingObj.customGames) ? [...incomingObj.customGames] : [];
    const curKeys = new Set(curGames.map(g => `${g?.gameNumber || g?.gameId || g?.barcodePrefix || ''}|${g?.jurisdiction || 'GA'}`));
    for (const eg of existingObj.customGames) {
      if (!eg) continue;
      const k = `${eg.gameNumber || eg.gameId || eg.barcodePrefix || ''}|${eg.jurisdiction || 'GA'}`;
      if (!curKeys.has(k)) curGames.push(eg);
    }
    incomingObj.customGames = curGames;
  }
  if ((!Array.isArray(incomingObj.settingsReportEmails) || incomingObj.settingsReportEmails.length === 0) && !incomingObj.settingsReportEmailsCleared) {
    if (Array.isArray(existingObj.settingsReportEmails) && existingObj.settingsReportEmails.length > 0) {
      incomingObj.settingsReportEmails = [...existingObj.settingsReportEmails];
    } else if (existingObj.settingsReportEmailsCleared) {
      incomingObj.settingsReportEmailsCleared = true; // the owner removed the last report email
    }
  }
  if ((incomingObj.settingsReportEmailAutoSend === undefined || incomingObj.settingsReportEmailAutoSend === null || typeof incomingObj.settingsReportEmailAutoSend !== 'object' || Array.isArray(incomingObj.settingsReportEmailAutoSend)) &&
    existingObj.settingsReportEmailAutoSend && typeof existingObj.settingsReportEmailAutoSend === 'object' && !Array.isArray(existingObj.settingsReportEmailAutoSend)) {
    incomingObj.settingsReportEmailAutoSend = { ...existingObj.settingsReportEmailAutoSend };
  }
  if (existingObj.dayReportCorrection && !incomingObj.dayReportCorrection) {
    incomingObj.dayReportCorrection = existingObj.dayReportCorrection;
  }
  if (Array.isArray(existingObj.dayReportCorrections) && existingObj.dayReportCorrections.length > 0) {
    const corrMap = new Map();
    for (const c of existingObj.dayReportCorrections) {
      if (c && c.id) corrMap.set(c.id, c);
    }
    for (const c of (Array.isArray(incomingObj.dayReportCorrections) ? incomingObj.dayReportCorrections : [])) {
      if (c && c.id) corrMap.set(c.id, c);
    }
    incomingObj.dayReportCorrections = Array.from(corrMap.values());
    if (!incomingObj.dayReportCorrection && incomingObj.dayReportCorrections.length > 0) {
      incomingObj.dayReportCorrection = incomingObj.dayReportCorrections[incomingObj.dayReportCorrections.length - 1];
    }
  }

  // Merge named inventory mutations (consumed only when new relative to existingObj)
  const existingMuts = Array.isArray(existingObj.inventoryMutations) ? existingObj.inventoryMutations : [];
  const incomingMuts = Array.isArray(incomingObj.inventoryMutations) ? incomingObj.inventoryMutations : [];
  const existingMutIds = new Set(existingMuts.map(m => m?.id).filter(Boolean));
  const newNamedMuts = incomingMuts.filter(m => m && m.id && !existingMutIds.has(m.id) && ALLOWED_REMOVAL_MUTATIONS.has(String(m.action || '').toUpperCase()));
  const mutMap = new Map();
  for (const m of [...existingMuts, ...incomingMuts]) {
    if (m && m.id && !mutMap.has(m.id)) mutMap.set(m.id, m);
  }
  if (mutMap.size > 0) {
    incomingObj.inventoryMutations = Array.from(mutMap.values()).slice(-500);
  }

  // Core protection (#2): never silently drop active boxes, in-stock books, reserve inventory,
  // partial take-outs, same-shift sold-out rows, or pending tickets absent from an incoming save.
  const customGames = Array.isArray(incomingObj.customGames) ? incomingObj.customGames : [];
  const jur = parseStrictJurisdictionCode(incomingObj.lotteryJurisdiction || existingObj.lotteryJurisdiction) || null;
  const isOccupiedSlot = (s) => Boolean(s && s.packNumber && s.packNumber !== '---' && s.status !== 'EMPTY');
  const packMatch = (a, b) => {
    if (!a || !b) return false;
    if (a.id && b.id && a.id === b.id) return true;
    if (!a.packNumber || !b.packNumber) return false;
    return isStrictPackCollision(a, b, customGames, a.jurisdiction || b.jurisdiction || jur);
  };
  const hasNewMutation = (rec, actions = null) => newNamedMuts.some(m => {
    if (actions && !actions.has(String(m.action || '').toUpperCase())) return false;
    if (m.barcode && rec?.barcode && m.barcode === rec.barcode) return true;
    if (m.recordId && rec?.id && m.recordId === rec.id) return true;
    if (m.packNumber && rec?.packNumber) {
      return isStrictPackCollision(rec, {
        packNumber: m.packNumber,
        basePackNumber: m.basePackNumber,
        checkDigit: m.checkDigit,
        gameNumber: m.gameNumber,
        barcodePrefix: m.gameNumber || m.barcodePrefix,
        gameId: m.gameId,
        jurisdiction: m.jurisdiction || rec.jurisdiction || jur
      }, customGames, m.jurisdiction || rec.jurisdiction || jur);
    }
    return false;
  });

  // Layer 1: compare shift windows strictly by shiftId / shiftStartedAt (NEVER shiftNumber, which resets daily).
  const shiftRecency = compareShiftRecency(incomingObj, existingObj);
  const isNewShiftWindow = shiftRecency > 0;
  const hasResetShiftSalesMut = newNamedMuts.some(m => String(m.action || '').toUpperCase() === 'RESET_SHIFT_SALES');
  if (incomingObj.shiftStartedAt && !incomingObj.shiftId) {
    incomingObj.shiftId = existingObj.shiftId && shiftRecency === 0
      ? existingObj.shiftId
      : generateShiftId(incomingObj.storeId || existingObj.storeId || 'store', incomingObj.shiftStartedAt);
  }
  const priorClosed = collectPriorClosedPackState(incomingObj, {
    historyOverride: existingObj.shiftHistory,
    partialTakeOutsOverride: existingObj.partialTakeOuts,
    excludeShiftId: incomingObj.shiftId || null,
    excludeShiftStartedAt: incomingObj.shiftStartedAt || null
  });
  const incSlots = Array.isArray(incomingObj.slots) ? incomingObj.slots : [];
  const incInStock = Array.isArray(incomingObj.inStockInventory) ? [...incomingObj.inStockInventory] : [];
  const incInventory = Array.isArray(incomingObj.inventory) ? [...incomingObj.inventory] : [];
  const incSoldOut = (Array.isArray(incomingObj.soldOutThisShift) ? incomingObj.soldOutThisShift : [])
    .filter(so => so && isEntryInShiftWindow(so, incomingObj, null, { allowLegacyUnstamped: true }));
  const incPto = Array.isArray(incomingObj.partialTakeOuts) ? [...incomingObj.partialTakeOuts] : [];
  const incPending = Array.isArray(incomingObj.pendingTickets) ? [...incomingObj.pendingTickets] : [];

  const isPresentInList = (rec, list) => list.some(item => packMatch(rec, item));
  const isAccountedForInIncoming = (rec) =>
    incSlots.some(s => isOccupiedSlot(s) && packMatch(rec, s)) ||
    isPresentInList(rec, incInStock) ||
    isPresentInList(rec, incInventory) ||
    isPresentInList(rec, incSoldOut) ||
    isPresentInList(rec, incPto) ||
    hasNewMutation(rec);

  const pushAudit = (action, rec, note) => {
    if (!Array.isArray(incomingObj.auditTrail)) incomingObj.auditTrail = [];
    incomingObj.auditTrail.unshift({
      id: `srv_keep_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
      action,
      boxNumber: rec?.boxNumber ?? null,
      packNumber: rec?.packNumber ?? null,
      gameName: rec?.gameName ?? null,
      note,
      timestamp: new Date().toISOString()
    });
    incomingObj.auditTrail = incomingObj.auditTrail.slice(0, 500);
  };

  // Preserve same-shift soldOutThisShift entries ONLY (never pull old-shift rows into a new shift)
  if (!isNewShiftWindow && !hasResetShiftSalesMut && Array.isArray(existingObj.soldOutThisShift) && existingObj.soldOutThisShift.length > 0) {
    const soKey = (so) => so ? `${so.isFullBookSale ? 'FBS' : Number(so.boxNumber || 0)}|${String(so.basePackNumber || so.packNumber || '').replace(/\D/g, '')}|${Boolean(so.isReturned)}|${Number(so.startTicket ?? 0)}|${Number(so.closeTicket ?? so.currentTicket ?? 0)}` : '';
    const seenSo = new Set(incSoldOut.map(soKey).filter(Boolean));
    // Marked Sold Out by mistake and put back in its box later in this shift: the old Sold Out record is gone for good
    const isPutBackSince = (so) => incSlots.some(s => s && s.recoveredFromSoldOut && s.status === 'ACTIVE' && packMatch(so, s) &&
      new Date(s.activatedAtIso || 0) > new Date(so.soldOutAtIso || NaN));
    for (const exSo of existingObj.soldOutThisShift) {
      if (!exSo || !exSo.packNumber) continue;
      if (isPutBackSince(exSo)) continue;
      if (!isEntryInShiftWindow(exSo, incomingObj, null, { allowLegacyUnstamped: true })) continue;
      if (priorClosed.findClosedForever(exSo)) continue;
      const k = soKey(exSo);
      if (k && seenSo.has(k)) continue;
      if (isPresentInList(exSo, incSoldOut.filter(x => Boolean(x?.isReturned) === Boolean(exSo.isReturned) && Boolean(x?.isFullBookSale) === Boolean(exSo.isFullBookSale)))) continue;
      if (hasNewMutation(exSo, new Set(['UNDO_SOLD_OUT', 'UNDO_FULL_BOOK_SALE', 'UNDO_RETURN', 'ARCHIVE_DELETE', 'RESTORE_SOLD_OUT']))) continue;
      incSoldOut.push(exSo);
      if (k) seenSo.add(k);
    }
  }

  // Preserve active/staged/sold-out slots missing from incoming payload ONLY within the same shift window
  // (never mix old-shift slots into a newer shift, and never resurrect packs closed in earlier shifts)
  if (!isNewShiftWindow && Array.isArray(existingObj.slots) && existingObj.slots.length > 0) {
    const nextSlots = Array.isArray(incomingObj.slots) ? [...incomingObj.slots] : [];
    for (const exSlot of existingObj.slots) {
      if (!isOccupiedSlot(exSlot)) continue;
      if (priorClosed.findClosedForever(exSlot)) continue;
      const bNum = Number(exSlot.boxNumber);
      const incIdx = nextSlots.findIndex(s => Number(s?.boxNumber) === bNum);
      const incSlot = incIdx >= 0 ? nextSlots[incIdx] : null;
      if (incSlot && isOccupiedSlot(incSlot) && packMatch(exSlot, incSlot)) continue;
      if (isAccountedForInIncoming(exSlot)) continue;
      if (!incSlot || !isOccupiedSlot(incSlot)) {
        if (incIdx >= 0) nextSlots[incIdx] = exSlot;
        else nextSlots.push(exSlot);
        pushAudit('SERVER_PRESERVED_MISSING_BOX', exSlot, `Preserved Box #${bNum} pack ${exSlot.packNumber} missing from incoming sync.`);
      } else {
        const hadSales = exSlot.status === 'SOLD_OUT' || exSlot.isSoldOut || Number(exSlot.ticketsSold || 0) > 0 || Number(exSlot.currentTicket || 0) > Number(exSlot.startTicket || 0)
          || (isOhioBackward(exSlot, { jurisdiction: jur }) && Number(exSlot.currentTicket || 0) < Number(exSlot.startTicket || 0));
        if (hadSales && !isPresentInList(exSlot, incSoldOut)) {
          incSoldOut.push({ ...exSlot, closeTicket: exSlot.closeTicket ?? exSlot.currentTicket ?? 0 });
        } else if (!hadSales && !isPresentInList(exSlot, incInStock)) {
          incInStock.push({ ...exSlot, boxNumber: null, box: null, status: 'IN_STOCK', statusLabel: 'In stock', statusBadgeClass: 'badge-in-stock' });
        }
        pushAudit('SERVER_PRESERVED_REPLACED_BOX', exSlot, `Preserved prior Box #${bNum} pack ${exSlot.packNumber} replaced without a removal record.`);
      }
    }
    incomingObj.slots = nextSlots.sort((a, b) => Number(a?.boxNumber || 0) - Number(b?.boxNumber || 0));
  }

  // Merge integrityOverrides (append-only)
  if (Array.isArray(existingObj.integrityOverrides) || Array.isArray(incomingObj.integrityOverrides)) {
    const ovMap = new Map();
    for (const ov of [...(Array.isArray(existingObj.integrityOverrides) ? existingObj.integrityOverrides : []), ...(Array.isArray(incomingObj.integrityOverrides) ? incomingObj.integrityOverrides : [])]) {
      if (ov && ov.id) ovMap.set(ov.id, ov);
    }
    incomingObj.integrityOverrides = Array.from(ovMap.values()).slice(-200);
  }

  // Preserve inStockInventory books unless moved to slots/soldOut/partialTakeOuts or removed via named mutation
  if (Array.isArray(existingObj.inStockInventory) && existingObj.inStockInventory.length > 0) {
    for (const exInv of existingObj.inStockInventory) {
      if (!exInv || !exInv.packNumber) continue;
      if (isPresentInList(exInv, incInStock)) continue;
      if (isAccountedForInIncoming(exInv)) continue;
      incInStock.push(exInv);
    }
  }
  // Preserve legacy reserve inventory list
  if (Array.isArray(existingObj.inventory) && existingObj.inventory.length > 0) {
    for (const exLeg of existingObj.inventory) {
      if (!exLeg || !exLeg.packNumber) continue;
      if (isPresentInList(exLeg, incInventory)) continue;
      if (isAccountedForInIncoming(exLeg)) continue;
      incInventory.push(exLeg);
    }
  }
  // Preserve partialTakeOuts unless restored to active/in-stock or covered by a named mutation
  if (Array.isArray(existingObj.partialTakeOuts) && existingObj.partialTakeOuts.length > 0) {
    for (const exPto of existingObj.partialTakeOuts) {
      if (!exPto || !exPto.packNumber) continue;
      if (isPresentInList(exPto, incPto)) continue;
      if (incSlots.some(s => isOccupiedSlot(s) && packMatch(exPto, s))) continue;
      if (isPresentInList(exPto, incInStock) || isPresentInList(exPto, incInventory)) continue;
      if (hasNewMutation(exPto)) continue;
      incPto.push(exPto);
    }
  }
  // Preserve pendingTickets unless resolved/activated/accounted for
  if (Array.isArray(existingObj.pendingTickets) && existingObj.pendingTickets.length > 0) {
    const seenPt = new Set(incPending.map(pt => pt?.barcode).filter(Boolean));
    for (const exPt of existingObj.pendingTickets) {
      if (!exPt || !exPt.barcode || seenPt.has(exPt.barcode)) continue;
      if (isAccountedForInIncoming(exPt)) continue;
      incPending.push(exPt);
      seenPt.add(exPt.barcode);
    }
  }

  if (incInStock.length > 0 || Array.isArray(incomingObj.inStockInventory) || Array.isArray(existingObj.inStockInventory)) incomingObj.inStockInventory = incInStock;
  if (incInventory.length > 0 || Array.isArray(incomingObj.inventory) || Array.isArray(existingObj.inventory)) incomingObj.inventory = incInventory;
  if (incSoldOut.length > 0 || Array.isArray(incomingObj.soldOutThisShift) || Array.isArray(existingObj.soldOutThisShift)) incomingObj.soldOutThisShift = incSoldOut;
  if (incPto.length > 0 || Array.isArray(incomingObj.partialTakeOuts) || Array.isArray(existingObj.partialTakeOuts)) incomingObj.partialTakeOuts = incPto;
  if (incPending.length > 0 || Array.isArray(incomingObj.pendingTickets) || Array.isArray(existingObj.pendingTickets)) incomingObj.pendingTickets = incPending;

  return incomingObj;
}

// 8. Full POS State Sync (Synchronizes active loaded boxes with Date)
app.post('/api/sync-pos-state', requireStoreActive, async (req, res) => {
  try {
    const raw = req.body;
    if (!raw) return res.status(400).json({ success: false, message: 'Missing state payload' });
    const stateObj = (raw && raw.state) ? raw.state : raw;
    const requestedStoreId = req.query.storeId || raw.storeId || stateObj.storeId || req.authorizedStoreId;
    const storeId = (req.storeSession && !req.adminSession) ? req.storeSession.storeId : requestedStoreId;
    if (!storeId) {
      return res.status(400).json({ success: false, code: 'STORE_REQUIRED', message: 'Store ID is required.' });
    }

    // Allow closing/ending an already-open shift even if Retailer Auth changed to PENDING mid-shift; block non-close sales syncs
    const isShiftCloseSync = stateObj.shiftStatus === 'SHIFT_ENDED' || stateObj.shiftStatus === 'SCANNING_END_SHIFT';
    const hasSyncedLotterySales =
      (Array.isArray(stateObj.slots) && stateObj.slots.some(s => s && ((Number(s.ticketsSold) || 0) > 0 || ((Number(s.currentTicket) || 0) > (Number(s.startTicket) || 0)) || (isOhioBackward(s, stateObj) && (Number(s.currentTicket) || 0) < (Number(s.startTicket) || 0))))) ||
      (Array.isArray(stateObj.soldBarcodes) && stateObj.soldBarcodes.length > 0) ||
      (Array.isArray(stateObj.soldOutThisShift) && stateObj.soldOutThisShift.some(x => (Number(x?.ticketsSold) || 0) > 0)) ||
      (Array.isArray(stateObj.shiftHistory) && stateObj.shiftHistory.some(sh => (Number(sh?.totalTicketsSold) || 0) > 0 || (Number(sh?.totalSalesRevenue) || 0) > 0)) ||
      (Array.isArray(stateObj.dayReports) && stateObj.dayReports.some(dr => (Number(dr?.totalScratcherSales) || 0) > 0));
    if (!isShiftCloseSync && hasSyncedLotterySales) {
      const authChk = await checkStoreRetailerAuthForSales(req, storeId);
      if (!authChk.allowed) {
        return res.status(403).json({
          success: false,
          code: 'RETAILER_AUTH_REQUIRED',
          retailerAuthStatus: authChk.retailerAuthStatus,
          message: 'Access Denied: Offline/synced lottery ticket sales cannot be recorded until official lottery retailer authorization is VALID.'
        });
      }
    }
    stateObj.storeId = storeId;
    if (stateObj.__explicitWipe) {
      return res.status(403).json({
        success: false,
        code: 'CLEAR_DATA_DISABLED',
        message: 'Clear Data has been disabled to protect store records.'
      });
    }
    const adminSt = getAdminState();
    const syncJurRes = resolveStrictStoreJurisdiction({
      storeId,
      explicitJurisdiction: req.storeRecord?.lotteryJurisdiction || adminSt?.stores?.find(s => s.storeId === storeId)?.lotteryJurisdiction,
      lotteryState: req.storeRecord?.lotteryState || adminSt?.stores?.find(s => s.storeId === storeId)?.lotteryState,
      storesList: adminSt?.stores || [],
      lotteryStates: getLotteryStates(adminSt)
    });
    if (syncJurRes.ok) {
      stateObj.lotteryJurisdiction = syncJurRes.jurisdiction;
      if (syncJurRes.stateCode) stateObj.lotteryState = syncJurRes.stateCode;
      if (syncJurRes.stateConfig) stateObj.stateConfig = syncJurRes.stateConfig;
    } else if (!parseStrictJurisdictionCode(stateObj.lotteryJurisdiction)) {
      stateObj.lotteryJurisdiction = null;
    }
    if (storeId === 'store_admin' && (stateObj.storeName === 'AMIGO FOOD MART' || stateObj.storeName === 'ANISH STORE')) {
      stateObj.storeName = 'ADMIN STORE';
      stateObj.storeAddress = 'Platform Head Office, Warner Robins, GA, 31088';
      stateObj.retailerNumber = 'GA-ADM01';
      stateObj.cashierName = 'Platform Administrator';
    }
    restoreOwnStoreName(stateObj, storeId, req.storeRecord || adminSt?.stores?.find(s => s.storeId === storeId));
    const targetFile = getPosStateFilePath(storeId);
    const baseRevision = Number(stateObj.serverRevision) || 0;
    let nextRevision = baseRevision + 1;

    await withStoreStateLock(storeId, async () => {
      let conn = null;
      let txOpen = false;
      try {
        if (isDbConnected && pool && typeof pool.getConnection === 'function') {
          try {
            conn = await pool.getConnection();
            await conn.beginTransaction();
            txOpen = true;
          } catch (connErr) {
            if (isFatalDbConnectionError(connErr)) markDatabaseOffline(connErr);
            if (conn) { try { conn.release(); } catch (_) { } conn = null; }
            txOpen = false;
          }
        }

        // Safety guard against uninitialized/stale clients wiping active or historical store data,
        // while locking the MySQL row inside a transaction so concurrent devices cannot overwrite each other.
        const existingObj = await loadExistingPosState(storeId, targetFile, txOpen ? conn : null, { beforeWrite: true });
        const corrValidation = validateIncomingReportCorrections(req, existingObj, stateObj);
        if (!corrValidation.ok) {
          if (txOpen) { await conn.rollback(); txOpen = false; }
          res.status(corrValidation.status).json({
            success: false,
            code: corrValidation.code,
            message: corrValidation.message
          });
          return;
        }
        if (existingObj) {
          const incomingActive = (stateObj.slots || []).filter(s => s && s.status === 'ACTIVE' && s.packNumber).length;
          const incomingHasCommittedState = posStateHasCommittedData(stateObj);
          const existingHasCommittedState = posStateHasCommittedData(existingObj);
          const existingWasCleared = Boolean(existingObj.dataCleared);
          const incomingHasRealData =
            incomingActive > 0 ||
            (stateObj.slots || []).some(s => s && s.status === 'SOLD_OUT' && s.packNumber) ||
            (stateObj.soldOutThisShift || []).length > 0 ||
            (stateObj.shiftHistory || []).length > 0 ||
            (stateObj.inStockInventory || []).length > 0 ||
            (stateObj.inventory || []).length > 0 ||
            (stateObj.partialTakeOuts || []).length > 0 ||
            (stateObj.auditTrail || []).length > 0 ||
            (stateObj.customGames || []).length > 0 ||
            Boolean(stateObj.scPackCorrections && Object.keys(stateObj.scPackCorrections).length > 0) ||
            Boolean(stateObj.dayReportCorrection) ||
            (Array.isArray(stateObj.dayReportCorrections) && stateObj.dayReportCorrections.length > 0) ||
            stateObj.shiftStatus === 'IN_PROGRESS' ||
            stateObj.shiftStatus === 'SCANNING_END_SHIFT' ||
            Number(stateObj.onlineSales || 0) > 0 ||
            Number(stateObj.cashes || 0) > 0 ||
            Number(stateObj.onlineCashes || 0) > 0;
          if (stateObj.dataCleared && !incomingHasRealData) {
            if (txOpen) { await conn.rollback(); txOpen = false; }
            res.status(403).json({
              success: false,
              code: 'CLEAR_DATA_DISABLED',
              message: 'Clear Data has been disabled to protect store records.'
            });
            return;
          }
          // A store with 0 boxes that has loaded the current data may start its shift
          const startsShiftOnEmptyStore = stateObj.shiftStatus === 'IN_PROGRESS' && Boolean(stateObj.shiftStartedAt) &&
            baseRevision >= (Number(existingObj.serverRevision) || 1) && !(existingObj.slots || []).some(s => s && s.packNumber);
          if (incomingActive === 0 && !incomingHasCommittedState && existingHasCommittedState && !startsShiftOnEmptyStore && !stateObj.__explicitWipe && !stateObj.dataCleared) {
            if (txOpen) { await conn.rollback(); txOpen = false; }
            res.json({ success: true, ignored: true, persistedToDb: false, storeId, serverRevision: Number(existingObj.serverRevision) || 1, message: 'Existing store POS state preserved (client uninitialized).' });
            return;
          }
          // Layer 2: server is the boss — reject older shift payloads outright (409 STALE_SHIFT), no merge.
          // Applies identically to store sessions AND admin/support unlock writes.
          if (existingObj && compareShiftRecency(stateObj, existingObj) < 0) {
            if (txOpen) { await conn.rollback(); txOpen = false; }
            res.status(409).json({
              success: false,
              code: 'STALE_SHIFT',
              storeId,
              serverShiftId: existingObj.shiftId || null,
              serverShiftStartedAt: existingObj.shiftStartedAt || null,
              serverRevision: Number(existingObj.serverRevision) || 1,
              message: 'Old data replaced. Latest store data loaded.'
            });
            return;
          }
          // Reject any new integrityOverrides submitted without a written reason (any signed-in user of that store may submit a reason)
          const exOvIds = new Set((Array.isArray(existingObj?.integrityOverrides) ? existingObj.integrityOverrides : []).map(o => o?.id).filter(Boolean));
          for (const ov of (Array.isArray(stateObj.integrityOverrides) ? stateObj.integrityOverrides : [])) {
            if (!ov || (ov.id && exOvIds.has(ov.id))) continue;
            if (!String(ov.reason || '').trim()) {
              if (txOpen) { await conn.rollback(); txOpen = false; }
              res.status(400).json({ success: false, code: 'REASON_REQUIRED', message: 'A written reason is required for an integrity override.' });
              return;
            }
          }
          // Layer 3: block closing a shift if any box opens lower than last close (sold-out-again packs are logged quietly in auditTrail only)
          if (stateObj.shiftStatus === 'SHIFT_ENDED' && existingObj?.shiftStatus !== 'SHIFT_ENDED') {
            const violations = findShiftIntegrityViolations(stateObj, {
              historyOverride: existingObj?.shiftHistory,
              partialTakeOutsOverride: existingObj?.partialTakeOuts,
              existingOverrides: existingObj?.integrityOverrides,
              existingSlotsOverride: existingObj?.slots,
              excludeShiftId: stateObj.shiftId || existingObj?.shiftId || null,
              excludeShiftStartedAt: stateObj.shiftStartedAt || existingObj?.shiftStartedAt || null,
              onStaleSoldOutConflict: (rec, hit) => appendQuietStaleSoldOutConflict(stateObj, rec, hit, 'sync-pos-state')
            });
            if (violations.length > 0) {
              if (txOpen) { await conn.rollback(); txOpen = false; }
              res.status(409).json({
                success: false,
                code: 'INTEGRITY_VIOLATION',
                storeId,
                violations,
                message: violations[0].message
              });
              return;
            }
          }
          // Reject a copy older than what another device/tab already saved
          const existingRevision = Number(existingObj.serverRevision) || 1;
          const sameDevice = baseRevision > 0 && raw.deviceId && raw.deviceId === existingObj.lastWriterDeviceId && !existingWasCleared;
          // An older copy never reopens a shift that is already closed, also not from the same device
          const reopensClosedShift = existingObj.shiftStatus === 'SHIFT_ENDED' && stateObj.shiftStatus !== 'SHIFT_ENDED' && compareShiftRecency(stateObj, existingObj) === 0;
          if (baseRevision < existingRevision && (!sameDevice || reopensClosedShift)) {
            if (txOpen) { await conn.rollback(); txOpen = false; }
            res.status(409).json({ success: false, code: 'STALE_STATE', storeId, serverRevision: existingRevision, message: 'Newer data was saved from another device. Reload to continue.' });
            return;
          }
          // Ensure shiftId persists cleanly across saves of the same shift
          if (!stateObj.shiftId) {
            stateObj.shiftId = (existingObj.shiftId && compareShiftRecency(stateObj, existingObj) === 0)
              ? existingObj.shiftId
              : generateShiftId(storeId, stateObj.shiftStartedAt);
          }
          // Clear any stale legacy dataCleared flag from a previously cleared store on a normal save
          stateObj.dataCleared = false;
          delete stateObj.__explicitWipe;
          mergePreservedPosState(existingObj, stateObj);
          nextRevision = Math.max(existingRevision, baseRevision) + 1;
        } else if (stateObj.dataCleared) {
          if (txOpen) { await conn.rollback(); txOpen = false; }
          res.status(403).json({
            success: false,
            code: 'CLEAR_DATA_DISABLED',
            message: 'Clear Data has been disabled to protect store records.'
          });
          return;
        }
        const existingRevision = existingObj ? (Number(existingObj.serverRevision) || 1) : baseRevision;
        stateObj.serverRevision = nextRevision;
        stateObj.lastWriterDeviceId = typeof raw.deviceId === 'string' ? raw.deviceId.slice(0, 64) : null;
        const stateJson = JSON.stringify(stateObj);

        let dbWriteOk = false;
        const dbExec = txOpen ? conn : (isDbConnected && pool ? pool : null);
        if (dbExec) {
          try {
            await dbExec.query(
              `INSERT INTO store_pos_state (store_id, state_data) VALUES (?, ?)
               ON DUPLICATE KEY UPDATE state_data = VALUES(state_data), updated_at = CURRENT_TIMESTAMP`,
              [storeId, stateJson]
            );
            if (storeId === 'store_amigo') {
              await dbExec.query(
                `INSERT INTO pos_state (id, state_data) VALUES (1, ?)
                 ON DUPLICATE KEY UPDATE state_data = VALUES(state_data)`,
                [stateJson]
              );
              await syncStateToNormalizedTables(stateObj, dbExec);
            }
            if (txOpen) {
              await conn.commit();
              txOpen = false;
            }
            dbWriteOk = true;
          } catch (dbErr) {
            if (txOpen) { try { await conn.rollback(); } catch (_) { } txOpen = false; }
            if (isFatalDbConnectionError(dbErr)) markDatabaseOffline(dbErr);
            console.warn('MySQL state sync warning:', dbErr.message);
          }
        }

        // Do not advance serverRevision on disk cache during a MySQL outage (prevents self-409 on DB reconnect).
        // When explicitly running JSON-only mode without MySQL, disk IS the primary store so advance revision for 409 detection.
        const persistNextRev = dbWriteOk || (!isDbConnected && process.env.ALLOW_JSON_ONLY_STORAGE === 'true');
        const diskStateObj = persistNextRev ? stateObj : { ...stateObj, serverRevision: existingRevision, persistedToDb: false };
        let diskWriteOk = false;
        try {
          writeJsonFileAtomic(targetFile, persistNextRev ? stateJson : JSON.stringify(diskStateObj));
          diskWriteOk = true;
        } catch (fsErr) {
          console.warn(`Warning writing ${targetFile}:`, fsErr.message);
        }

        // Never falsely report DB synchronization success when MySQL did not persist the write
        const dbRequired = isDbPersistenceRequired();
        if ((dbRequired && !dbWriteOk) || (!dbWriteOk && !diskWriteOk)) {
          res.status(503).json({
            success: false,
            persistedToDb: false,
            diskFallbackSaved: diskWriteOk,
            code: 'DB_OFFLINE',
            storeId,
            serverRevision: existingRevision,
            message: dbLastError ? `Database offline (${dbLastError}) — saved to local fallback only, NOT saved to MySQL.` : 'Database offline — changes were not persisted to MySQL.'
          });
          return;
        }

        // Capture durable backup snapshot on every closed shift milestone
        const prevShiftLen = Array.isArray(existingObj?.shiftHistory) ? existingObj.shiftHistory.length : 0;
        const nextShiftLen = Array.isArray(stateObj.shiftHistory) ? stateObj.shiftHistory.length : 0;
        const shiftJustClosed = stateObj.shiftStatus === 'SHIFT_ENDED' && (existingObj?.shiftStatus !== 'SHIFT_ENDED' || (stateObj.shiftEndedAt && stateObj.shiftEndedAt !== existingObj?.shiftEndedAt));
        if (dbWriteOk && stateObj.shiftStatus === 'SHIFT_ENDED' && (nextShiftLen > prevShiftLen || existingObj?.shiftStatus !== 'SHIFT_ENDED')) {
          await archivePosStateBackup(storeId, stateObj, 'shift_close', req.storeSession?.username || req.adminSession?.username || stateObj.cashierName || 'system');
        }

        const stateCommitted = dbWriteOk || (!isDbConnected && diskWriteOk && process.env.ALLOW_JSON_ONLY_STORAGE === 'true');
        if (stateCommitted) {
          const storeRecForMail = (adminSt?.stores || []).find(s => s.storeId === storeId) || req.storeRecord;
          if (shiftJustClosed) {
            const closeReportId = `shift_${storeId}_${parseIntSafe(stateObj.shiftNumber, 1)}_${stateObj.shiftEndedAt || formatLocalBusinessDate()}`.slice(0, 120);
            const built = buildShiftEmailDataFromPosState(storeId, stateObj, storeRecForMail);
            const msg = buildReportEmailMessage({
              storeName: storeRecForMail?.storeName || stateObj.storeName || storeId,
              reportType: 'SHIFT',
              reportDate: built.reportDate,
              shiftNumber: built.shiftNumber,
              startedAt: built.startedAt,
              endedAt: built.endedAt,
              cashier: built.cashier,
              rows: built.rows,
              salesByDay: built.salesByDay,
              totalLotterySales: built.totalLotterySales,
              expectedCash: built.expectedCash,
              overShort: built.overShort
            });
            void enqueueReportEmails({
              storeId,
              reportType: 'SHIFT',
              reportId: closeReportId,
              subject: msg.subject,
              html: msg.html,
              posState: stateObj,
              storeRec: storeRecForMail
            }).catch(e => console.warn('Shift close email enqueue warning:', e.message));
          }

          const existingCorrIds = new Set(collectCorrectionRecords(existingObj).map(c => c?.id).filter(Boolean));
          const newCorrs = (Array.isArray(stateObj.dayReportCorrections) ? stateObj.dayReportCorrections : []).filter(c => c && c.id && !existingCorrIds.has(c.id));
          if (newCorrs.length > 0) {
            const latestCorr = newCorrs[newCorrs.length - 1];
            const cDate = formatLocalBusinessDate(latestCorr.targetDate || latestCorr.dateKey || latestCorr.date || stateObj.shiftEndedAt || null);
            const built = buildDayEmailDataFromPosState(storeId, stateObj, storeRecForMail, cDate);
            const msg = buildReportEmailMessage({
              storeName: storeRecForMail?.storeName || stateObj.storeName || storeId,
              reportType: latestCorr.shiftNumber ? 'SHIFT' : 'DAY',
              reportDate: cDate,
              shiftNumber: latestCorr.shiftNumber || stateObj.shiftNumber || 1,
              startedAt: stateObj.shiftStartedAt || null,
              endedAt: stateObj.shiftEndedAt || null,
              cashier: latestCorr.correctedBy || stateObj.cashierName || 'Owner',
              rows: built.rows,
              totalLotterySales: built.totalLotterySales,
              expectedCash: built.expectedCash,
              overShort: built.overShort,
              isCorrection: true,
              correctionReason: latestCorr.reason || 'Manual correction'
            });
            void enqueueReportEmails({
              storeId,
              reportType: latestCorr.shiftNumber ? 'SHIFT' : 'DAY',
              reportId: `corr_${cDate}_${latestCorr.shiftNumber || 'day'}`,
              subject: msg.subject,
              html: msg.html,
              posState: stateObj,
              storeRec: storeRecForMail,
              allowNewVersion: true
            }).catch(e => console.warn('Correction email enqueue warning:', e.message));
          }
        }

        res.json({ success: true, persistedToDb: dbWriteOk, storeId, serverRevision: nextRevision, dataCleared: Boolean(stateObj.dataCleared), emailConfigured: isMailConfigured(), message: `Active dispensers and state synchronized for store ${storeId}!` });
      } finally {
        if (txOpen && conn) {
          try { await conn.rollback(); } catch (_) { }
        }
        if (conn) {
          try { conn.release(); } catch (_) { }
        }
      }
    });
  } catch (err) {
    if (err?.code === 'CORRUPT_STATE_FILE') {
      return res.status(500).json({ success: false, code: 'CORRUPT_STATE_FILE', error: err.message, message: err.message });
    }
    if (err?.code === 'DB_OFFLINE') {
      return res.status(503).json({ success: false, persistedToDb: false, code: 'DB_OFFLINE', message: 'Database offline — changes were not persisted to MySQL.' });
    }
    console.error('Error synchronizing POS state:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// 9. Load POS State from MySQL or fallback JSON store (Isolated per storeId)
app.get('/api/load-pos-state', requireStoreActive, async (req, res) => {
  try {
    const requestedStoreId = req.query.storeId || req.authorizedStoreId;
    const storeId = (req.storeSession && !req.adminSession) ? req.storeSession.storeId : requestedStoreId;
    const targetFile = getPosStateFilePath(storeId);

    const normalizeAdminLeak = (obj) => {
      if (obj && storeId === 'store_admin' && (obj.storeName === 'AMIGO FOOD MART' || obj.storeName === 'ANISH STORE')) {
        obj.storeName = 'ADMIN STORE';
        obj.storeAddress = 'Platform Head Office, Warner Robins, GA, 31088';
        obj.retailerNumber = 'GA-ADM01';
        obj.cashierName = 'Platform Administrator';
      }
      if (obj) {
        const adminStLoad = getAdminState();
        const storeEntry = (adminStLoad?.stores || []).find(s => s.storeId === storeId);
        restoreOwnStoreName(obj, storeId, storeEntry);
        const loadJurRes = resolveStrictStoreJurisdiction({
          storeId,
          explicitJurisdiction: req.storeRecord?.lotteryJurisdiction || storeEntry?.lotteryJurisdiction,
          lotteryState: req.storeRecord?.lotteryState || storeEntry?.lotteryState,
          storesList: adminStLoad?.stores || [],
          lotteryStates: getLotteryStates(adminStLoad)
        });
        obj.lotteryJurisdiction = loadJurRes.ok ? loadJurRes.jurisdiction : (parseStrictJurisdictionCode(obj.lotteryJurisdiction) || null);
        if (loadJurRes.ok && loadJurRes.stateCode) obj.lotteryState = loadJurRes.stateCode;
        if (loadJurRes.ok && loadJurRes.stateConfig) obj.stateConfig = loadJurRes.stateConfig;
        obj.serverRevision = Number(obj.serverRevision) || 1;
      }
      return obj;
    };

    // 1. Read both MySQL and disk backup safely so a newer/unsynced disk copy is never masked
    let dbStateObj = null;
    let dbUpdatedAt = null;
    if (isDbConnected && pool) {
      try {
        let [rows] = await pool.query('SELECT state_data, updated_at FROM store_pos_state WHERE store_id = ?', [storeId]);
        if (rows.length === 0 && storeId === 'store_amigo') {
          const [legacyRows] = await pool.query('SELECT state_data, updated_at FROM pos_state WHERE id = 1');
          rows = legacyRows;
        }
        if (rows.length > 0 && rows[0].state_data) {
          dbStateObj = normalizeAdminLeak(JSON.parse(rows[0].state_data));
          dbStateObj.storeId = storeId;
          dbUpdatedAt = rows[0].updated_at;
        }
      } catch (dbErr) {
        console.warn('MySQL read error, falling back to JSON file:', dbErr.message);
      }
    }

    const diskRead = readPosStateDiskFile(targetFile);
    let diskStateObj = null;
    let diskUpdatedAt = null;
    if (diskRead.state) {
      diskStateObj = normalizeAdminLeak(diskRead.state);
      diskStateObj.storeId = storeId;
      try { diskUpdatedAt = fs.statSync(targetFile).mtime; } catch (_) { }
    }

    if (dbStateObj && diskStateObj) {
      const dbRev = Number(dbStateObj.serverRevision) || 1;
      const diskRev = Number(diskStateObj.serverRevision) || 1;
      if (diskRev > dbRev || (diskStateObj.persistedToDb === false && diskRev >= dbRev)) {
        return res.json({ success: true, storeId, state: diskStateObj, updatedAt: diskUpdatedAt || dbUpdatedAt, source: 'disk_ahead', diskFallbackAhead: true });
      }
      return res.json({ success: true, storeId, state: dbStateObj, updatedAt: dbUpdatedAt, source: 'mysql' });
    }
    if (dbStateObj) {
      return res.json({ success: true, storeId, state: dbStateObj, updatedAt: dbUpdatedAt, source: 'mysql' });
    }
    if (diskStateObj) {
      return res.json({ success: true, storeId, state: diskStateObj, updatedAt: diskUpdatedAt, source: diskRead.fromBackup ? 'disk_backup' : 'disk' });
    }
    if (diskRead.corrupt) {
      return res.status(500).json({ success: false, storeId, code: 'CORRUPT_STATE_FILE', message: `Stored state file for ${storeId} is unreadable and has been preserved for recovery.` });
    }

    res.json({ success: false, storeId, message: `No stored state found in backend for store ${storeId}.` });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 9a. Clear POS State blocked permanently (returns 403 so no screen, cached PWA or direct request can wipe store data)
app.post('/api/clear-pos-state', requireStoreActive, async (req, res) => {
  return res.status(403).json({
    success: false,
    code: 'CLEAR_DATA_DISABLED',
    message: 'Clear Data has been removed and permanently disabled to protect store records.'
  });
});

// 9a-1. Capture an explicit pre-action POS backup snapshot (Delete Book, Reset Sales, Discontinued/Damaged)
app.post('/api/pos-backups/snapshot', requireStoreActive, async (req, res) => {
  try {
    const requestedStoreId = req.query.storeId || req.body?.storeId || req.authorizedStoreId;
    const storeId = (req.storeSession && !req.adminSession) ? req.storeSession.storeId : requestedStoreId;
    const reason = String(req.body?.reason || 'manual_snapshot').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 48) || 'manual_snapshot';
    const targetFile = getPosStateFilePath(storeId);
    const currentObj = await loadExistingPosState(storeId, targetFile);
    if (!currentObj) {
      return res.json({ success: true, backup: null, message: 'No existing store state to snapshot.' });
    }
    const actor = req.adminSession?.username || req.storeSession?.username || 'system';
    const backup = await archivePosStateBackup(storeId, currentObj, reason, actor);
    res.json({ success: true, storeId, backup });
  } catch (err) {
    res.status(err?.statusCode || 500).json({ success: false, code: err?.code, error: err.message });
  }
});

// 9a-2. List Available POS Backup Snapshots (MySQL + Disk, isolated per storeId)
app.get('/api/pos-backups', requireStoreActive, async (req, res) => {
  try {
    const requestedStoreId = req.query.storeId || req.authorizedStoreId;
    const storeId = (req.storeSession && !req.adminSession) ? req.storeSession.storeId : requestedStoreId;
    const byId = new Map();
    if (isDbConnected && pool) {
      try {
        const [rows] = await pool.query(
          `SELECT id, store_id, backup_reason, server_revision, shift_count, active_box_count, inventory_count, created_by, created_at
           FROM pos_state_backups WHERE store_id = ? ORDER BY created_at DESC LIMIT 50`,
          [storeId]
        );
        for (const r of (rows || [])) {
          byId.set(r.id, {
            id: r.id,
            storeId: r.store_id,
            reason: r.backup_reason,
            serverRevision: Number(r.server_revision) || 1,
            shiftCount: Number(r.shift_count) || 0,
            activeBoxCount: Number(r.active_box_count) || 0,
            inventoryCount: Number(r.inventory_count) || 0,
            createdBy: r.created_by || 'system',
            createdAt: r.created_at,
            source: 'mysql'
          });
        }
      } catch (dbErr) {
        if (isFatalDbConnectionError(dbErr)) markDatabaseOffline(dbErr);
      }
    }
    const backupDir = path.join(DATA_DIR, 'pre_clear_backups');
    if (fs.existsSync(backupDir)) {
      const cleanId = String(storeId).replace(/[^a-zA-Z0-9_-]/g, '_');
      for (const fname of fs.readdirSync(backupDir)) {
        if (!fname.startsWith(`pos_state_${cleanId}_`) || !fname.endsWith('.json')) continue;
        try {
          const env = JSON.parse(fs.readFileSync(path.join(backupDir, fname), 'utf8'));
          const bid = env.id || fname;
          if (!byId.has(bid) && env.storeId === storeId && env.state) {
            byId.set(bid, {
              id: bid,
              storeId,
              reason: env.reason || 'disk_backup',
              serverRevision: Number(env.serverRevision || env.state?.serverRevision) || 1,
              shiftCount: Array.isArray(env.state.shiftHistory) ? env.state.shiftHistory.length : 0,
              activeBoxCount: (env.state.slots || []).filter(s => s && s.status === 'ACTIVE' && s.packNumber).length,
              inventoryCount: Array.isArray(env.state.inStockInventory) ? env.state.inStockInventory.length : 0,
              createdBy: env.createdBy || 'system',
              createdAt: env.archivedAt,
              source: 'disk',
              fileName: fname
            });
          }
        } catch (_) { }
      }
    }
    const backups = Array.from(byId.values()).sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
    res.json({ success: true, storeId, backups });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 9a-3. Restore Store POS State from Backup Snapshot (MySQL or Disk, strictly scoped)
app.post('/api/restore-pos-backup', requireStoreActive, async (req, res) => {
  try {
    const { backupId, storeId: bodyStoreId } = req.body || {};
    const requestedStoreId = req.query.storeId || bodyStoreId || req.authorizedStoreId;
    const storeId = (req.storeSession && !req.adminSession) ? req.storeSession.storeId : requestedStoreId;
    if (!backupId) return res.status(400).json({ success: false, message: 'backupId is required.' });

    let restoredState = null;
    if (isDbConnected && pool) {
      const [rows] = await pool.query(
        'SELECT state_data FROM pos_state_backups WHERE id = ? AND store_id = ? LIMIT 1',
        [String(backupId), storeId]
      );
      if (rows.length > 0 && rows[0].state_data) {
        restoredState = JSON.parse(rows[0].state_data);
      }
    }
    if (!restoredState) {
      const backupDir = path.join(DATA_DIR, 'pre_clear_backups');
      if (fs.existsSync(backupDir)) {
        const cleanId = String(storeId).replace(/[^a-zA-Z0-9_-]/g, '_');
        for (const fname of fs.readdirSync(backupDir)) {
          if (!fname.startsWith(`pos_state_${cleanId}_`) || !fname.endsWith('.json')) continue;
          try {
            const env = JSON.parse(fs.readFileSync(path.join(backupDir, fname), 'utf8'));
            if ((env.id === backupId || fname === backupId) && env.storeId === storeId && env.state) {
              restoredState = env.state;
              break;
            }
          } catch (_) { }
        }
      }
    }
    if (!restoredState) {
      return res.status(404).json({ success: false, message: `Backup "${backupId}" not found for store ${storeId}.` });
    }

    const targetFile = getPosStateFilePath(storeId);
    const currentObj = await loadExistingPosState(storeId, targetFile);
    const actor = req.adminSession?.username || req.storeSession?.username || 'system';
    if (currentObj && !currentObj.dataCleared) {
      await archivePosStateBackup(storeId, currentObj, 'pre_restore', actor);
    }

    const nextRevision = Math.max(Number(currentObj?.serverRevision) || 1, Number(restoredState.serverRevision) || 1) + 1;
    restoredState.storeId = storeId;
    restoredState.dataCleared = false;
    delete restoredState.__explicitWipe;
    restoredState.serverRevision = nextRevision;
    restoredState.restoredFromBackupId = backupId;
    restoredState.restoredAt = new Date().toISOString();
    const stateJson = JSON.stringify(restoredState);

    writeJsonFileAtomic(targetFile, stateJson);
    let dbWriteOk = false;
    if (isDbConnected && pool) {
      await pool.query(
        `INSERT INTO store_pos_state (store_id, state_data) VALUES (?, ?)
         ON DUPLICATE KEY UPDATE state_data = VALUES(state_data), updated_at = CURRENT_TIMESTAMP`,
        [storeId, stateJson]
      );
      if (storeId === 'store_amigo') {
        await pool.query(
          `INSERT INTO pos_state (id, state_data) VALUES (1, ?)
           ON DUPLICATE KEY UPDATE state_data = VALUES(state_data)`,
          [stateJson]
        );
        await syncStateToNormalizedTables(restoredState, pool);
      }
      dbWriteOk = true;
    }
    if (isDbPersistenceRequired() && !dbWriteOk) {
      return res.status(503).json({ success: false, persistedToDb: false, code: 'DB_OFFLINE', message: 'MySQL offline — backup restore could not persist to database.' });
    }
    recordAuditEvent(getAdminState(), {
      adminUsername: actor,
      actorRole: req.adminSession ? 'ADMIN' : 'STORE',
      actionType: 'RESTORE_POS_BACKUP',
      targetEntity: 'store_pos_state',
      targetId: storeId,
      storeId,
      details: { backupId, nextRevision }
    });
    res.json({ success: true, persistedToDb: dbWriteOk, storeId, serverRevision: nextRevision, state: restoredState, message: `Restored backup ${backupId} for store ${storeId}.` });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

function getStoreUsersFilePath(storeId = 'store_amigo') {
  const cleanId = String(storeId || 'store_amigo').replace(/[^a-zA-Z0-9_-]/g, '_');
  return path.join(DATA_DIR, `registered_users_${cleanId}.json`);
}

function isPlatformAdminAccountRecord(u) {
  if (!u || typeof u !== 'object') return false;
  const role = String(u.role || '').toUpperCase();
  const sName = String(u.signInName || u.username || '').toLowerCase();
  return Boolean(u.isAdmin === true || role === 'SUPER_ADMIN' || sName === 'admin' || sName === 'superadmin');
}

function filterUsersForStorePartition(list, storeId) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const u of list) {
    if (!u || typeof u !== 'object') continue;
    if (isPlatformAdminAccountRecord(u)) continue;
    if (u.storeId && u.storeId !== storeId) continue;
    out.push({ ...u, storeId });
  }
  return out;
}

// 9b. Multi-client User Accounts Sync (MySQL + File fallback, strictly partitioned per storeId)
app.post('/api/sync-users', requireStoreActive, async (req, res) => {
  try {
    const storeId = (req.storeSession && !req.adminSession)
      ? req.storeSession.storeId
      : (req.query.storeId || req.body?.storeId || req.headers['x-store-id'] || req.authorizedStoreId);
    const rawBody = req.body;
    const rawUsers = Array.isArray(rawBody) ? rawBody : (Array.isArray(rawBody?.users) ? rawBody.users : null);
    if (!rawUsers) {
      return res.status(400).json({ success: false, message: 'Expected array of users' });
    }
    const scopedUsers = filterUsersForStorePartition(rawUsers, storeId);
    const storeUsersFile = getStoreUsersFilePath(storeId);
    const allowEmpty = Boolean(req.adminSession && rawBody?.allowEmpty === true);
    if (scopedUsers.length === 0 && !allowEmpty) {
      let existingCount = 0;
      if (isDbConnected && pool) {
        try {
          const [rows] = await pool.query('SELECT state_json FROM platform_state_kv WHERE state_key = ? LIMIT 1', [`registered_users:${storeId}`]);
          if (rows.length > 0 && rows[0].state_json) {
            existingCount = Math.max(existingCount, filterUsersForStorePartition(JSON.parse(rows[0].state_json), storeId).length);
          }
        } catch (_) { }
      }
      if (fs.existsSync(storeUsersFile)) {
        try {
          existingCount = Math.max(existingCount, filterUsersForStorePartition(JSON.parse(fs.readFileSync(storeUsersFile, 'utf8')), storeId).length);
        } catch (_) { }
      }
      if (existingCount > 0) {
        return res.status(400).json({
          success: false,
          code: 'EMPTY_USERS_REJECTED',
          message: `Refusing to overwrite ${existingCount} existing user account(s) for ${storeId} with an empty list.`
        });
      }
    }
    const serialized = JSON.stringify(scopedUsers, null, 2);
    writeJsonFileAtomic(storeUsersFile, serialized);
    let dbOk = false;
    if (isDbConnected && pool) {
      try {
        await pool.query(
          `INSERT INTO platform_state_kv (state_key, state_json) VALUES (?, ?)
           ON DUPLICATE KEY UPDATE state_json = VALUES(state_json), updated_at = CURRENT_TIMESTAMP`,
          [`registered_users:${storeId}`, serialized]
        );
        dbOk = true;
      } catch (dbErr) {
        if (isFatalDbConnectionError(dbErr)) markDatabaseOffline(dbErr);
      }
    }
    if (isDbPersistenceRequired() && !dbOk) {
      return res.status(503).json({ success: false, persistedToDb: false, code: 'DB_OFFLINE', message: 'Users cached locally only — database offline.' });
    }
    return res.json({ success: true, storeId, persistedToDb: dbOk, count: scopedUsers.length });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get('/api/load-users', requireStoreActive, async (req, res) => {
  try {
    const storeId = (req.storeSession && !req.adminSession)
      ? req.storeSession.storeId
      : (req.query.storeId || req.headers['x-store-id'] || req.authorizedStoreId);
    const storeUsersFile = getStoreUsersFilePath(storeId);
    if (isDbConnected && pool) {
      try {
        const [rows] = await pool.query(
          'SELECT state_json FROM platform_state_kv WHERE state_key = ? LIMIT 1',
          [`registered_users:${storeId}`]
        );
        if (rows.length > 0 && rows[0].state_json) {
          const parsed = filterUsersForStorePartition(JSON.parse(rows[0].state_json), storeId);
          return res.json({ success: true, storeId, users: parsed, source: 'mysql' });
        }
        if (storeId === 'store_amigo') {
          const [legacyRows] = await pool.query("SELECT state_json FROM platform_state_kv WHERE state_key = 'registered_users' LIMIT 1");
          if (legacyRows.length > 0 && legacyRows[0].state_json) {
            const parsed = filterUsersForStorePartition(JSON.parse(legacyRows[0].state_json), 'store_amigo');
            return res.json({ success: true, storeId, users: parsed, source: 'mysql' });
          }
        }
      } catch (dbErr) {
        if (isFatalDbConnectionError(dbErr)) markDatabaseOffline(dbErr);
      }
    }
    if (fs.existsSync(storeUsersFile)) {
      const raw = fs.readFileSync(storeUsersFile, 'utf8');
      return res.json({ success: true, storeId, users: filterUsersForStorePartition(JSON.parse(raw), storeId), source: 'disk' });
    }
    if (storeId === 'store_amigo' && fs.existsSync(USERS_FILE)) {
      const raw = fs.readFileSync(USERS_FILE, 'utf8');
      return res.json({ success: true, storeId, users: filterUsersForStorePartition(JSON.parse(raw), 'store_amigo'), source: 'disk' });
    }
    res.json({ success: false, storeId, users: [], message: 'No users found for store' });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 10. Live Active Dispenser Rack (Isolated by storeId)
app.get('/api/active-dispensers', requireStoreActive, async (req, res) => {
  const scopedStoreId = (req.storeSession && !req.adminSession)
    ? req.storeSession.storeId
    : (req.query.storeId || req.authorizedStoreId);
  if (scopedStoreId !== 'store_amigo') {
    try {
      const storeFile = getPosStateFilePath(scopedStoreId);
      const sObj = await loadExistingPosState(scopedStoreId, storeFile);
      const slots = (sObj?.slots || []).filter(s => s && s.status === 'ACTIVE' && s.packNumber);
      return res.json({ success: true, storeId: scopedStoreId, dispensers: slots });
    } catch (_) {
      return res.json({ success: true, storeId: scopedStoreId, dispensers: [] });
    }
  }
  if (!isDbConnected || !pool) return res.status(503).json({ success: false, persistedToDb: false, code: 'DB_OFFLINE', message: 'MySQL is offline.' });
  try {
    const [rows] = await pool.query('SELECT * FROM active_dispensers ORDER BY box_number');
    res.json({ success: true, dispensers: rows });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 11. Store Inventory (Table Query - Scoped by store_id)
app.get('/api/inventory', requireStoreActive, async (req, res) => {
  if (!isDbConnected || !pool) return res.status(503).json({ success: false, persistedToDb: false, code: 'DB_OFFLINE', message: 'MySQL is offline.' });
  try {
    const scopedStoreId = (req.storeSession && !req.adminSession)
      ? req.storeSession.storeId
      : (req.query.storeId || req.authorizedStoreId);
    const [rows] = await pool.query('SELECT * FROM store_inventory WHERE store_id = ? ORDER BY location, id DESC', [scopedStoreId]);
    res.json({ success: true, inventory: rows });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 12. Log Ticket Scan / Sale with Date & Time & Authoritative Inventory Update
app.post('/api/log-scan', requireStoreActive, async (req, res) => {
  try {
    const s = req.body || {};
    const now = new Date();
    const dateStr = now.toLocaleDateString('en-US');
    const timeStr = now.toLocaleTimeString('en-US');
    const storeId = (req.storeSession && !req.adminSession)
      ? req.storeSession.storeId
      : (s.storeId || req.headers['x-store-id'] || req.authorizedStoreId);
    const cleanPack = (s.packNumber && s.packNumber !== '---') ? String(s.packNumber).trim() : null;

    if (!s.action || s.action === 'SOLD') {
      const authChk = await checkStoreRetailerAuthForSales(req, storeId);
      if (!authChk.allowed) {
        return res.status(403).json({
          success: false,
          code: 'RETAILER_AUTH_REQUIRED',
          retailerAuthStatus: authChk.retailerAuthStatus,
          message: 'Access Denied: Official lottery retailer authorization must be VALID before scanning or recording ticket sales.'
        });
      }
    }

    let inventoryResult = null;
    let inventoryError = null;

    // 1. Authoritative Lottery Inventory Update for real POS sales
    if (cleanPack && (!s.action || s.action === 'SOLD')) {
      try {
        const saleRefId = s.sourceRefId || `pos_sale_${Date.now()}_${cleanPack}_${s.ticketNumber || 0}`;
        inventoryResult = await inventoryService.recordTicketSale({
          storeId,
          packNumber: cleanPack,
          quantity: 1,
          sourceRefId: saleRefId,
          cashier: s.cashier || 'master',
          barcode: s.barcode
        });
      } catch (invErr) {
        if (invErr?.code === 'DB_OFFLINE' || invErr?.statusCode === 503) {
          return res.status(503).json({
            success: false,
            persistedToDb: false,
            code: 'DB_OFFLINE',
            message: invErr.message
          });
        }
        inventoryError = invErr.message;
        console.warn(`[POS Inventory Notice] Sale update for pack #${cleanPack}: ${invErr.message}`);
        try {
          if (typeof inventoryService.recordDiscrepancy === 'function') {
            await inventoryService.recordDiscrepancy({
              storeId,
              packNumber: cleanPack,
              shiftId: s.shiftNumber ? String(s.shiftNumber) : null,
              scannedPosition: s.ticketNumber !== undefined ? Number(s.ticketNumber) : null,
              discrepancyType: 'POS_INVENTORY_SALE_WARNING',
              reason: `POS scan logged while inventoryService rejected sale deduction: ${invErr.message}`
            });
          }
        } catch (_) { }
      }
    }

    if (isDbPersistenceRequired() && (!isDbConnected || !pool)) {
      return res.status(503).json({
        success: false,
        persistedToDb: false,
        code: 'DB_OFFLINE',
        message: 'Database is offline — scan was not persisted to MySQL.'
      });
    }

    // 2. Insert into ticket_scans_log (MySQL when connected)
    let scanDbOk = false;
    if (isDbConnected && pool) {
      try {
        await pool.query(
          `INSERT INTO ticket_scans_log (
            date, time, barcode, box_number, game_name, pack_number,
            ticket_number, ticket_price, cashier, shift_number, store_id
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            dateStr, timeStr, s.barcode || 'UNKNOWN', s.boxNumber || 0,
            s.gameName || 'Scratch Off', s.packNumber || '---',
            parseIntSafe(s.ticketNumber, 0), parseNum(s.price, 0),
            s.cashier || 'master', parseIntSafe(s.shiftNumber, 1),
            storeId
          ]
        );
        scanDbOk = true;
      } catch (dbErr) {
        if (isFatalDbConnectionError(dbErr)) markDatabaseOffline(dbErr);
        console.warn('MySQL log-scan insert warning:', dbErr.message);
        if (isDbPersistenceRequired()) {
          return res.status(503).json({
            success: false,
            persistedToDb: false,
            code: 'DB_OFFLINE',
            message: `Database error persisting ticket scan: ${dbErr.message}`
          });
        }
      }
    }

    res.json({
      success: true,
      persistedToDb: scanDbOk,
      message: inventoryError ? `Scan recorded with inventory warning: ${inventoryError}` : 'Scan logged and pack inventory updated.',
      inventory: inventoryResult,
      inventoryWarning: inventoryError || null,
      inventoryError: inventoryError || null,
      notice: inventoryError || null
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 13. Query Human-Readable SQL Views Directly (Admin-only: schema views aggregate across stores with no store_id column)
app.get('/api/views/:viewName', (req, res, next) => {
  const rawToken = req.headers['x-admin-token'] || req.headers['authorization'] || req.headers['x-store-token'] || '';
  if (!String(rawToken).trim()) {
    return res.status(401).json({ success: false, code: 'AUTH_REQUIRED', message: 'Authentication required.' });
  }
  next();
}, requireAdminRole, async (req, res) => {
  const ALLOWED_VIEW_SQL = Object.freeze({
    v_current_dispenser_rack: 'SELECT * FROM `v_current_dispenser_rack` LIMIT 200',
    v_daily_sales_overview: 'SELECT * FROM `v_daily_sales_overview` LIMIT 200',
    v_shift_settlement_audit: 'SELECT * FROM `v_shift_settlement_audit` LIMIT 200',
    v_top_selling_games: 'SELECT * FROM `v_top_selling_games` LIMIT 200'
  });
  const { viewName } = req.params;
  const safeViewSql = Object.prototype.hasOwnProperty.call(ALLOWED_VIEW_SQL, viewName) ? ALLOWED_VIEW_SQL[viewName] : null;
  if (!safeViewSql) {
    return res.status(400).json({ success: false, message: 'Invalid view name. Allowed: ' + Object.keys(ALLOWED_VIEW_SQL).join(', ') });
  }
  if (!isDbConnected || !pool) return res.status(503).json({ success: false, persistedToDb: false, code: 'DB_OFFLINE', message: 'MySQL is offline.' });
  try {
    const [rows] = await pool.query(safeViewSql);
    res.json({ success: true, view: viewName, rows });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ============================================================================
// 14. ENTERPRISE ROLE-BASED ADMIN & TICKET MANAGEMENT APIS
// ============================================================================

const ADMIN_STATE_FILE = path.join(DATA_DIR, 'admin_state.json');

const PBKDF2_ROUNDS = 600000;
const PBKDF2_DIGEST = 'sha256';
const PBKDF2_KEYLEN = 32;

function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.pbkdf2Sync(password, salt, PBKDF2_ROUNDS, PBKDF2_KEYLEN, PBKDF2_DIGEST).toString('hex');
  return `pbkdf2$${PBKDF2_DIGEST}$${PBKDF2_ROUNDS}$${salt}$${hash}`;
}

function verifyPassword(password, storedHash) {
  if (!password || !storedHash || typeof storedHash !== 'string') return false;
  if (storedHash.startsWith('pbkdf2$')) {
    const parts = storedHash.split('$');
    // Format 1: Modern 5-part format -> pbkdf2$digest$iterations$salt$hash
    if (parts.length === 5) {
      const digest = parts[1];
      const iterations = parseInt(parts[2], 10);
      const salt = parts[3];
      const originalHash = parts[4];
      if (isNaN(iterations) || !salt || !originalHash) return false;
      try {
        const keylen = Buffer.from(originalHash, 'hex').length;
        const testHash = crypto.pbkdf2Sync(password, salt, iterations, keylen, digest).toString('hex');
        return crypto.timingSafeEqual(Buffer.from(testHash, 'hex'), Buffer.from(originalHash, 'hex'));
      } catch (_) {
        return false;
      }
    }
    // Format 2: Legacy 4-part format -> pbkdf2$iterations$salt$hash (sha512)
    if (parts.length === 4) {
      const iterations = parseInt(parts[1], 10);
      const salt = parts[2];
      const originalHash = parts[3];
      if (isNaN(iterations) || !salt || !originalHash) return false;
      try {
        const testHash = crypto.pbkdf2Sync(password, salt, iterations, 64, 'sha512').toString('hex');
        return crypto.timingSafeEqual(Buffer.from(testHash, 'hex'), Buffer.from(originalHash, 'hex'));
      } catch (_) {
        return false;
      }
    }
    // Format 3: Legacy 3-part format -> pbkdf2$salt$hash (sha256, 600000 rounds)
    if (parts.length === 3) {
      const salt = parts[1];
      const originalHash = parts[2];
      if (!salt || !originalHash) return false;
      try {
        const keylen = Buffer.from(originalHash, 'hex').length;
        const testHash = crypto.pbkdf2Sync(password, salt, PBKDF2_ROUNDS, keylen, PBKDF2_DIGEST).toString('hex');
        return crypto.timingSafeEqual(Buffer.from(testHash, 'hex'), Buffer.from(originalHash, 'hex'));
      } catch (_) {
        return false;
      }
    }
  }
  // Format 3: Plaintext fallback with timing-safe comparison
  try {
    const b1 = Buffer.from(String(password));
    const b2 = Buffer.from(String(storedHash));
    return b1.length === b2.length && crypto.timingSafeEqual(b1, b2);
  } catch (_) {
    return storedHash === password;
  }
}

function needsPasswordRehash(storedHash) {
  if (!storedHash || typeof storedHash !== 'string') return true;
  if (!storedHash.startsWith('pbkdf2$')) return true;
  const parts = storedHash.split('$');
  if (parts.length === 5) {
    const digest = parts[1];
    const iterations = parseInt(parts[2], 10);
    return digest !== PBKDF2_DIGEST || iterations < PBKDF2_ROUNDS;
  }
  return true;
}

let cachedDefaultSeedHashes = null;
function getDefaultSeedHashes() {
  if (!cachedDefaultSeedHashes) {
    cachedDefaultSeedHashes = {
      admin: hashPassword('aj123456@'),
      amigo: hashPassword('0000'),
      anish: hashPassword('AX123456@')
    };
  }
  return cachedDefaultSeedHashes;
}

// =============================================================================
// JSON Web Token (JWT RFC 7519) Authentication Engine
// =============================================================================
const JWT_SECRET = process.env.JWT_SECRET || process.env.SESSION_SECRET || 'jackpotlo_jwt_production_secret_2026_supersecure#99';

function base64UrlEncode(str) {
  return Buffer.from(str)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function base64UrlDecode(str) {
  let base64 = str.replace(/-/g, '+').replace(/_/g, '/');
  while (base64.length % 4) {
    base64 += '=';
  }
  return Buffer.from(base64, 'base64').toString('utf8');
}

function generateJWT(payload, expiresInSeconds = 86400) {
  const header = { alg: 'HS256', typ: 'JWT' };
  const now = Math.floor(Date.now() / 1000);
  const fullPayload = {
    ...payload,
    jti: crypto.randomBytes(8).toString('hex'),
    iat: now,
    exp: now + expiresInSeconds
  };
  const encHeader = base64UrlEncode(JSON.stringify(header));
  const encPayload = base64UrlEncode(JSON.stringify(fullPayload));
  const data = `${encHeader}.${encPayload}`;
  const signature = crypto
    .createHmac('sha256', JWT_SECRET)
    .update(data)
    .digest('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
  return `${data}.${signature}`;
}

function verifyJWT(token) {
  if (!token || typeof token !== 'string') return null;
  const clean = token.startsWith('Bearer ') ? token.slice(7).trim() : token.trim();
  const parts = clean.split('.');
  if (parts.length !== 3) return null;
  const [encHeader, encPayload, signature] = parts;
  const data = `${encHeader}.${encPayload}`;
  const expectedSig = crypto
    .createHmac('sha256', JWT_SECRET)
    .update(data)
    .digest('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');

  const sigBuf = Buffer.from(signature);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }

  try {
    const payload = JSON.parse(base64UrlDecode(encPayload));
    const now = Math.floor(Date.now() / 1000);
    if (payload.exp && payload.exp < now) {
      return null;
    }
    return payload;
  } catch (_) {
    return null;
  }
}

const activeAdminSessions = new Map();
const revokedAdminTokens = new Set();

// Logged-out logins are also kept in the admin state file, so a restart does not forget them
function rememberRevokedToken(st, token) {
  const payload = verifyJWT(token);
  if (!payload?.jti) return false;
  const now = Math.floor(Date.now() / 1000);
  st.revokedTokens = (Array.isArray(st.revokedTokens) ? st.revokedTokens : []).filter(r => r && r.exp > now && r.jti !== payload.jti).slice(-1999);
  st.revokedTokens.push({ jti: payload.jti, exp: payload.exp || now + 86400 });
  return true;
}

function isRevokedBeforeRestart(jti) {
  if (!jti) return false;
  if (revokedAdminTokens.has(jti)) return true;
  return (getAdminState().revokedTokens || []).some(r => r && r.jti === jti);
}

async function isTokenRevokedAsync(token, dbOverride = null) {
  if (!token || typeof token !== 'string') return true;
  const cleanToken = token.startsWith('Bearer ') ? token.slice(7).trim() : token.trim();

  // Fast L1 in-memory check
  if (revokedAdminTokens.has(cleanToken)) return true;

  const payload = verifyJWT(cleanToken);
  if (payload && payload.jti && revokedAdminTokens.has(payload.jti)) {
    return true;
  }

  const activePool = dbOverride || pool;
  const dbReady = dbOverride ? true : (isDbConnected && pool);

  // L2 persistent database check
  if (dbReady && activePool) {
    try {
      const tokenHash = crypto.createHash('sha256').update(cleanToken).digest('hex');
      const jti = payload?.jti || '';
      const [rows] = await activePool.query(
        'SELECT 1 FROM revoked_admin_tokens WHERE jti = ? OR token_hash = ? LIMIT 1',
        [jti, tokenHash]
      );
      if (rows && rows.length > 0) {
        revokedAdminTokens.add(cleanToken);
        if (jti) revokedAdminTokens.add(jti);
        return true;
      }
    } catch (err) {
      // Fail closed: if revocation database check fails, treat as revoked
      console.warn('Revocation DB check failed, failing closed:', err.message);
      return true;
    }
  }

  return false;
}

async function revokeAdminTokenAsync(token, dbOverride = null) {
  if (!token || typeof token !== 'string') return;
  const cleanToken = token.startsWith('Bearer ') ? token.slice(7).trim() : token.trim();

  revokedAdminTokens.add(cleanToken);
  activeAdminSessions.delete(cleanToken);

  const payload = verifyJWT(cleanToken);
  const tokenHash = crypto.createHash('sha256').update(cleanToken).digest('hex');
  const jti = payload?.jti || `leg_${tokenHash.slice(0, 32)}`;
  if (payload?.jti) revokedAdminTokens.add(payload.jti);

  const activePool = dbOverride || pool;
  const dbReady = dbOverride ? true : (isDbConnected && pool);

  if (dbReady && activePool) {
    const expSeconds = payload?.exp || (Math.floor(Date.now() / 1000) + 86400);
    await activePool.query(
      `INSERT INTO revoked_admin_tokens (jti, token_hash, expires_at)
       VALUES (?, ?, FROM_UNIXTIME(?))
       ON DUPLICATE KEY UPDATE revoked_at = CURRENT_TIMESTAMP`,
      [jti, tokenHash, expSeconds]
    );

    // Clean up expired revocation records so table does not grow indefinitely (with 1-hour clock-skew safety margin)
    try {
      await activePool.query('DELETE FROM revoked_admin_tokens WHERE expires_at < (NOW() - INTERVAL 1 HOUR)');
    } catch (_) { }
  }
}

async function cleanExpiredRevokedTokensAsync(dbOverride = null) {
  const activePool = dbOverride || pool;
  const dbReady = dbOverride ? true : (isDbConnected && pool);
  if (!dbReady || !activePool) return { affectedRows: 0 };
  try {
    const [result] = await activePool.query('DELETE FROM revoked_admin_tokens WHERE expires_at < (NOW() - INTERVAL 1 HOUR)');
    return result || { affectedRows: 0 };
  } catch (err) {
    console.warn('Revocation cleanup warning:', err.message);
    return { affectedRows: 0 };
  }
}

async function getActiveAdminSessionAsync(token, dbOverride = null) {
  if (!token || typeof token !== 'string') return null;
  const cleanToken = token.startsWith('Bearer ') ? token.slice(7).trim() : token.trim();

  // 1. Check persistent revocation (fail-closed)
  const isRevoked = await isTokenRevokedAsync(cleanToken, dbOverride);
  if (isRevoked) {
    activeAdminSessions.delete(cleanToken);
    return null;
  }

  // 2. Check in-memory session cache
  const cached = activeAdminSessions.get(cleanToken);
  if (cached) {
    if (new Date(cached.expiresAt) <= new Date()) {
      activeAdminSessions.delete(cleanToken);
      return null;
    }
    return cached;
  }

  // 3. Verify via cryptographic JWT verification
  if (cleanToken.split('.').length === 3) {
    const jwtPayload = verifyJWT(cleanToken);
    // Admin requirement: require valid session identifier (jti)
    if (!jwtPayload || !jwtPayload.jti || isRevokedBeforeRestart(jwtPayload.jti)) {
      return null;
    }
    if (jwtPayload && (jwtPayload.isAdmin || jwtPayload.role === 'SUPER_ADMIN' || jwtPayload.mode === 'ADMIN')) {
      const session = {
        token: cleanToken,
        jti: jwtPayload.jti,
        username: jwtPayload.username || jwtPayload.sub,
        fullName: jwtPayload.fullName || jwtPayload.username,
        email: jwtPayload.email,
        role: jwtPayload.role || 'SUPER_ADMIN',
        createdAt: new Date((jwtPayload.iat || Math.floor(Date.now() / 1000)) * 1000).toISOString(),
        expiresAt: new Date((jwtPayload.exp || Math.floor(Date.now() / 1000) + 86400) * 1000).toISOString()
      };
      activeAdminSessions.set(cleanToken, session);
      return session;
    }
  }

  // 4. Legacy admin session store
  const st = getAdminState();
  const sessionRecord = (st.adminSessions || []).find(s => s.token === cleanToken);
  if (sessionRecord) {
    if (new Date(sessionRecord.expiresAt) > new Date()) {
      activeAdminSessions.set(cleanToken, sessionRecord);
      return sessionRecord;
    } else {
      st.adminSessions = (st.adminSessions || []).filter(s => s.token !== cleanToken);
      saveAdminState(st);
    }
  }

  return null;
}

function getActiveAdminSession(token) {
  if (!token || typeof token !== 'string') return null;
  const cleanToken = token.startsWith('Bearer ') ? token.slice(7).trim() : token.trim();
  if (revokedAdminTokens.has(cleanToken)) return null;

  const payload = verifyJWT(cleanToken);
  if (payload && payload.jti && revokedAdminTokens.has(payload.jti)) return null;

  const cached = activeAdminSessions.get(cleanToken);
  if (cached) {
    if (new Date(cached.expiresAt) <= new Date()) {
      activeAdminSessions.delete(cleanToken);
      return null;
    }
    return cached;
  }

  // 1. Verify via cryptographic JWT verification
  if (cleanToken.split('.').length === 3) {
    if (!payload || !payload.jti || isRevokedBeforeRestart(payload.jti)) return null;
    if (payload && (payload.isAdmin || payload.role === 'SUPER_ADMIN' || payload.mode === 'ADMIN')) {
      const session = {
        token: cleanToken,
        jti: payload.jti,
        username: payload.username || payload.sub,
        fullName: payload.fullName || payload.username,
        email: payload.email,
        role: payload.role || 'SUPER_ADMIN',
        createdAt: new Date((payload.iat || Math.floor(Date.now() / 1000)) * 1000).toISOString(),
        expiresAt: new Date((payload.exp || Math.floor(Date.now() / 1000) + 86400) * 1000).toISOString()
      };
      activeAdminSessions.set(cleanToken, session);
      return session;
    }
  }

  // 2. Legacy admin session store
  const st = getAdminState();
  const sessionRecord = (st.adminSessions || []).find(s => s.token === cleanToken);
  if (sessionRecord) {
    if (new Date(sessionRecord.expiresAt) > new Date()) {
      activeAdminSessions.set(cleanToken, sessionRecord);
      return sessionRecord;
    } else {
      st.adminSessions = (st.adminSessions || []).filter(s => s.token !== cleanToken);
      saveAdminState(st);
    }
  }
  return null;
}

const activeStoreSessions = new Map();
const revokedStoreTokens = new Set();

const SUBSCRIPTION_PLANS = [
  {
    id: 'starter',
    name: 'Starter',
    priceMonthly: 49,
    priceAnnual: 490,
    maxBoxes: 65,
    description: 'Essential lottery POS & shift controls for single-counter retailers.',
    features: ['Up to 65 Dispenser Boxes', 'Real-Time Shift & Day Reports', 'Barcode & Scanner Support']
  },
  {
    id: 'pro',
    name: 'Growth Pro',
    priceMonthly: 99,
    priceAnnual: 990,
    maxBoxes: 100,
    description: 'Complete POS automation, pack inventory reconciliation & compliance tracking.',
    features: ['Up to 100 Dispenser Boxes', 'Automated Reconciliation & Reports', 'Priority Verification Support']
  },
  {
    id: 'enterprise',
    name: 'Enterprise',
    priceMonthly: 179,
    priceAnnual: 1790,
    maxBoxes: 100,
    description: 'Full multi-staff compliance, audit trails & dedicated onboarding.',
    features: ['Up to 100 Dispenser Boxes', 'Full Compliance Audit History', 'Dedicated Onboarding & SLA']
  }
];

function applyStoreDbRow(target, row) {
  if (!row || typeof row !== 'object') return target;
  const out = target && typeof target === 'object' ? target : {};
  out.storeId = row.store_id;
  out.storeName = row.store_name || out.storeName;
  out.ownerName = row.owner_name || out.ownerName || '';
  out.ownerUsername = row.owner_username || out.ownerUsername;
  out.ownerEmail = row.owner_email || out.ownerEmail || '';
  out.retailerNumber = row.retailer_number || out.retailerNumber;
  out.taxId = row.tax_id || out.taxId || '';
  out.licenseExpiry = row.license_expiry || out.licenseExpiry || '';
  out.address = row.address || out.address;
  out.phone = row.phone || out.phone;
  out.totalBoxes = Number(row.total_boxes) || out.totalBoxes || 65;
  if (row.authorization_status) out.authorizationStatus = row.authorization_status;
  if (row.operational_status) out.operationalStatus = row.operational_status;
  if (row.subscription_status) out.subscriptionStatus = row.subscription_status;
  if (row.document_status) out.documentStatus = row.document_status;
  if (row.retailer_auth_status) out.retailerAuthStatus = row.retailer_auth_status;
  if (row.software_access_status) out.softwareAccessStatus = row.software_access_status;
  if (row.token_version !== undefined && row.token_version !== null) {
    out.tokenVersion = Math.max(1, Number(row.token_version) || 1);
  }
  if (row.suspension_reason !== undefined && row.suspension_reason !== null) out.suspensionReason = row.suspension_reason;
  if (row.suspended_at !== undefined && row.suspended_at !== null) out.suspendedAt = row.suspended_at;
  if (row.suspended_by !== undefined && row.suspended_by !== null) out.suspendedBy = row.suspended_by;
  if (row.reapproved_at !== undefined && row.reapproved_at !== null) out.reapprovedAt = row.reapproved_at;
  if (row.reapproved_by !== undefined && row.reapproved_by !== null) out.reapprovedBy = row.reapproved_by;
  if (row.reapproval_notes !== undefined && row.reapproval_notes !== null) out.reapprovalNotes = row.reapproval_notes;
  if (row.last_suspension_reason !== undefined && row.last_suspension_reason !== null) out.lastSuspensionReason = row.last_suspension_reason;
  if (row.subscription_json) {
    try {
      out.subscription = typeof row.subscription_json === 'string' ? JSON.parse(row.subscription_json) : row.subscription_json;
    } catch (_) { }
  }
  const dbJur = resolveStrictStoreJurisdiction({
    storeId: out.storeId,
    explicitJurisdiction: parseStrictJurisdictionCode(row.lottery_jurisdiction) || parseStrictJurisdictionCode(out.lotteryJurisdiction)
  });
  out.lotteryJurisdiction = dbJur.ok ? dbJur.jurisdiction : null;
  out.lotteryState = row.lottery_state || out.lotteryState || out.lotteryJurisdiction || null;
  return normalizeStoreStatuses(out);
}

async function persistStoreComplianceToMySQL(store, dbOverride = null) {
  const activePool = dbOverride || pool;
  const dbReady = dbOverride ? true : (isDbConnected && pool);
  if (!dbReady || !activePool || !store || !store.storeId) return;
  normalizeStoreStatuses(store);

  // Strictly validate jurisdiction/state without defaulting to GA
  const resolvedJur = parseStrictJurisdictionCode(store.lotteryJurisdiction)
    || parseStrictJurisdictionCode(store.lotteryState)
    || null;
  if (!resolvedJur) {
    const err = new Error(`Store "${store.storeId}" has no valid lottery state/jurisdiction configured; refusing to default to GA.`);
    err.code = 'STATE_REQUIRED';
    throw err;
  }

  try {
    const subJson = store.subscription ? JSON.stringify(store.subscription) : null;
    const updateJurisdiction = resolvedJur;
    const insertJurisdiction = resolvedJur;
    const updateState = typeof store.lotteryState === 'string' && store.lotteryState.trim()
      ? store.lotteryState.trim().toUpperCase()
      : updateJurisdiction;
    const insertState = updateState;

    await activePool.query(
      `INSERT INTO stores (
        store_id, store_name, owner_username, owner_name, owner_email, retailer_number, tax_id, license_expiry,
        address, phone, total_boxes, authorization_status, operational_status,
        subscription_status, document_status, retailer_auth_status, software_access_status,
        subscription_plan, subscription_billing_cycle, subscription_amount_paid, payment_ref, payment_provider, paid_at,
        token_version, suspension_reason, suspended_at, suspended_by,
        reapproved_at, reapproved_by, reapproval_notes, last_suspension_reason, subscription_json, lottery_jurisdiction, lottery_state
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON DUPLICATE KEY UPDATE
        store_name = VALUES(store_name),
        owner_username = VALUES(owner_username),
        owner_name = VALUES(owner_name),
        owner_email = VALUES(owner_email),
        retailer_number = VALUES(retailer_number),
        tax_id = VALUES(tax_id),
        license_expiry = VALUES(license_expiry),
        address = VALUES(address),
        phone = VALUES(phone),
        authorization_status = VALUES(authorization_status),
        operational_status = VALUES(operational_status),
        subscription_status = VALUES(subscription_status),
        document_status = VALUES(document_status),
        retailer_auth_status = VALUES(retailer_auth_status),
        software_access_status = VALUES(software_access_status),
        subscription_plan = VALUES(subscription_plan),
        subscription_billing_cycle = VALUES(subscription_billing_cycle),
        subscription_amount_paid = VALUES(subscription_amount_paid),
        payment_ref = VALUES(payment_ref),
        payment_provider = VALUES(payment_provider),
        paid_at = VALUES(paid_at),
        token_version = VALUES(token_version),
        suspension_reason = VALUES(suspension_reason),
        suspended_at = VALUES(suspended_at),
        suspended_by = VALUES(suspended_by),
        reapproved_at = VALUES(reapproved_at),
        reapproved_by = VALUES(reapproved_by),
        reapproval_notes = VALUES(reapproval_notes),
        last_suspension_reason = VALUES(last_suspension_reason),
        subscription_json = VALUES(subscription_json),
        lottery_jurisdiction = COALESCE(?, lottery_jurisdiction),
        lottery_state = COALESCE(?, lottery_state),
        updated_at = CURRENT_TIMESTAMP`,
      [
        store.storeId,
        store.storeName || store.storeId,
        store.ownerUsername || 'owner',
        store.ownerName || null,
        store.ownerEmail || null,
        store.retailerNumber || null,
        store.taxId || null,
        store.licenseExpiry || null,
        store.address || null,
        store.phone || null,
        Math.min(100, Math.max(1, Number(store.totalBoxes) || 65)),
        store.authorizationStatus || 'APPROVED',
        store.operationalStatus || 'ACTIVE',
        store.subscriptionStatus || 'ACTIVE',
        store.documentStatus || 'APPROVED',
        store.retailerAuthStatus || 'VALID',
        store.softwareAccessStatus || 'ACTIVE',
        store.subscription?.planId || null,
        store.subscription?.billingCycle || null,
        store.subscription?.amountPaid != null ? Number(store.subscription.amountPaid) : null,
        store.subscription?.paymentRef || null,
        store.subscription?.provider || null,
        store.subscription?.paidAt || null,
        Math.max(1, Number(store.tokenVersion) || 1),
        store.suspensionReason || '',
        store.suspendedAt || null,
        store.suspendedBy || null,
        store.reapprovedAt || null,
        store.reapprovedBy || null,
        store.reapprovalNotes || null,
        store.lastSuspensionReason || null,
        subJson,
        insertJurisdiction,
        insertState,
        updateJurisdiction,
        updateState
      ]
    );

    // Keep memory cache synchronized safely without overwriting existing jurisdiction
    const st = getAdminState();
    const existingStore = (st.stores || []).find(s => s.storeId === store.storeId);
    if (updateJurisdiction) {
      store.lotteryJurisdiction = updateJurisdiction;
    } else if (existingStore && existingStore.lotteryJurisdiction) {
      store.lotteryJurisdiction = existingStore.lotteryJurisdiction;
    } else {
      store.lotteryJurisdiction = parseStrictJurisdictionCode(store.lotteryJurisdiction) || null;
    }
  } catch (dbErr) {
    console.warn('MySQL persistStoreCompliance error:', dbErr.message);
  }
}

async function refreshStoreFromMySQL(storeId) {
  if (!isDbConnected || !pool || !storeId) return null;
  try {
    const [rows] = await pool.query('SELECT * FROM stores WHERE store_id = ? LIMIT 1', [storeId]);
    if (!rows || rows.length === 0) return null;
    const st = getAdminState();
    const idx = (st.stores || []).findIndex(s => s.storeId === storeId);
    const updated = applyStoreDbRow(idx >= 0 ? { ...st.stores[idx] } : {}, rows[0]);
    if (idx >= 0) st.stores[idx] = updated;
    else st.stores.push(updated);
    saveAdminState(st);
    return updated;
  } catch (_) {
    return null;
  }
}

async function checkStoreRetailerAuthForSales(req, explicitStoreId = null) {
  const storeId = (req.storeSession && !req.adminSession)
    ? req.storeSession.storeId
    : (explicitStoreId || req.authorizedStoreId);
  let storeRec = await refreshStoreFromMySQL(storeId);
  if (!storeRec) {
    const st = getAdminState();
    storeRec = (st.stores || []).find(s => s.storeId === storeId) || null;
  }
  if (storeRec) {
    normalizeStoreStatuses(storeRec);
    if (storeRec.retailerAuthStatus !== 'VALID') {
      return {
        allowed: false,
        storeId,
        retailerAuthStatus: storeRec.retailerAuthStatus,
        softwareAccessStatus: storeRec.softwareAccessStatus
      };
    }
  }
  return { allowed: true, storeId };
}

function normalizeStoreStatuses(store) {
  if (!store || typeof store !== 'object') return store;
  const legacySuspended = store.softwareAccessStatus === 'SUSPENDED' || store.authorizationStatus === 'SUSPENDED' || store.authorizationStatus === 'REJECTED';
  store.subscriptionStatus = store.subscriptionStatus || (store.subscription && store.subscription.status) || 'ACTIVE';
  store.documentStatus = store.documentStatus || 'APPROVED';
  store.retailerAuthStatus = store.retailerAuthStatus || 'VALID';
  store.softwareAccessStatus = legacySuspended ? 'SUSPENDED' : (store.softwareAccessStatus || 'ACTIVE');
  store.tokenVersion = Math.max(1, Number(store.tokenVersion) || 1);

  // Maintain backwards-compatible status mirrors for existing callers & legacy metrics
  store.authorizationStatus = store.softwareAccessStatus === 'SUSPENDED' ? 'SUSPENDED' : 'APPROVED';
  store.operationalStatus = store.softwareAccessStatus === 'SUSPENDED' ? 'INACTIVE' : 'ACTIVE';
  store.canSellLottery = (
    store.softwareAccessStatus === 'ACTIVE' &&
    store.subscriptionStatus === 'ACTIVE' &&
    store.retailerAuthStatus === 'VALID'
  );
  return store;
}

function sanitizeStoreForAdmin(store, st = null) {
  if (!store || typeof store !== 'object') return null;
  normalizeStoreStatuses(store);
  const { password, passwordHash, requestedPassword, requestedPasswordHash, ...safeStore } = store;
  if (st) {
    const linkedApp = (st.applications || []).find(a => a.storeId === store.storeId);
    if (linkedApp) {
      safeStore.applicationId = linkedApp.id;
      safeStore.taxId = safeStore.taxId || linkedApp.businessTaxId || '';
      safeStore.licenseExpiry = safeStore.licenseExpiry || linkedApp.licenseExpiry || '';
      safeStore.licenseFilesCount = Array.isArray(linkedApp.licenseFiles) ? linkedApp.licenseFiles.length : 0;
      safeStore.resubmissionCount = Number(linkedApp.resubmissionCount) || 0;
      safeStore.lastResubmittedAt = linkedApp.resubmittedAt || null;
      safeStore.applicantNotes = linkedApp.applicantNotes || '';
      safeStore.adminNotes = linkedApp.adminNotes || '';
    }
    safeStore.auditCount = (st.auditLogs || []).filter(l => l.targetId === store.storeId || l.storeId === store.storeId).length;
  }
  const safeJur = resolveStrictStoreJurisdiction({
    storeId: store.storeId,
    explicitJurisdiction: store.lotteryJurisdiction,
    storesList: st?.stores || []
  });
  safeStore.lotteryJurisdiction = safeJur.ok ? safeJur.jurisdiction : null;
  safeStore.lotteryState = store.lotteryState || safeStore.lotteryJurisdiction || null;
  return safeStore;
}

function sanitizeApplicationForAdmin(appRec) {
  if (!appRec || typeof appRec !== 'object') return null;
  const { requestedPassword, requestedPasswordHash, ...safeApp } = appRec;
  return safeApp;
}

function recordAuditEvent(st, { adminUsername = 'system', actorRole = 'ADMIN', actionType, targetEntity, targetId, storeId = null, details = {} }) {
  if (!st) return;
  if (!Array.isArray(st.auditLogs)) st.auditLogs = [];
  const entry = {
    id: `aud_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    adminUsername,
    actorRole,
    actionType,
    targetEntity,
    targetId: String(targetId || ''),
    storeId: storeId || (targetEntity === 'stores' ? String(targetId || '') : null),
    details,
    createdAt: new Date().toISOString()
  };
  st.auditLogs.unshift(entry);
  if (isDbConnected && pool) {
    pool.query(
      `INSERT IGNORE INTO admin_audit_logs (id, admin_username, actor_role, action_type, target_entity, target_id, store_id, details_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [entry.id, entry.adminUsername, entry.actorRole, entry.actionType, entry.targetEntity, entry.targetId, entry.storeId, JSON.stringify(entry.details || {}), entry.createdAt]
    ).catch(() => { });
  }
}

function buildCleanStorePosState({ storeId, storeName, address = '', retailerNumber = '', ownerName = '', ownerEmail = '', totalBoxes = 65, lotteryJurisdiction = null, lotteryState = null }) {
  const boxCount = Math.min(100, Math.max(1, Number(totalBoxes) || 65));
  const strictJur = parseStrictJurisdictionCode(lotteryJurisdiction) || null;
  const cleanState = typeof lotteryState === 'string' && lotteryState.trim() ? lotteryState.trim().toUpperCase() : strictJur;
  const cleanEmail = String(ownerEmail || '').trim();
  return {
    storeId,
    storeName,
    storeAddress: address,
    retailerNumber,
    totalSlots: boxCount,
    ...(strictJur ? { lotteryJurisdiction: strictJur } : {}),
    ...(cleanState ? { lotteryState: cleanState } : {}),
    ...(cleanEmail ? { reportEmail: cleanEmail, settingsReportEmails: [cleanEmail], settingsReportEmailAutoSend: { [cleanEmail.toLowerCase()]: true } } : { reportEmail: '', settingsReportEmails: [], settingsReportEmailAutoSend: {} }),
    shiftNumber: 1,
    shiftStatus: 'SHIFT_NOT_STARTED',
    settings: {
      storeName,
      storeAddress: address,
      cashierName: ownerName || 'Owner',
      reportEmail: cleanEmail
    },
    slots: Array.from({ length: boxCount }, (_, i) => ({
      boxNumber: i + 1,
      gameName: '',
      price: 1,
      packNumber: '',
      startTicket: 0,
      currentTicket: 0,
      ticketsSold: 0,
      status: 'EMPTY'
    })),
    inStockInventory: [],
    shiftHistory: [],
    dayReports: [],
    partialTakeOuts: [],
    soldOutThisShift: [],
    lastSavedAt: new Date().toISOString()
  };
}

function ensureStorePosStateFile(storeParams) {
  const storeStateFile = getPosStateFilePath(storeParams.storeId);
  if (!fs.existsSync(storeStateFile)) {
    const cleanState = buildCleanStorePosState(storeParams);
    try {
      writeJsonFileAtomic(storeStateFile, JSON.stringify(cleanState, null, 2));
    } catch (_) { }
    return cleanState;
  }
  return null;
}

function isStoreTokenStillValid(session, tokenVersionInJwt = null) {
  if (!session || !session.storeId) return false;
  const st = getAdminState();
  const storeRec = (st.stores || []).find(s => s.storeId === session.storeId);
  if (storeRec) {
    normalizeStoreStatuses(storeRec);
    if (storeRec.softwareAccessStatus === 'SUSPENDED') return false;
    const minVersion = Number(storeRec.tokenVersion) || 1;
    const tokVer = Number(tokenVersionInJwt ?? session.tokenVersion) || 1;
    if (tokVer < minVersion) return false;
  }
  return true;
}

function getActiveStoreSession(token) {
  if (!token || typeof token !== 'string') return null;
  const cleanToken = token.startsWith('Bearer ') ? token.slice(7).trim() : token.trim();
  if (revokedStoreTokens.has(cleanToken)) return null;

  const cached = activeStoreSessions.get(cleanToken);
  if (cached) {
    if (new Date(cached.expiresAt) <= new Date() || !isStoreTokenStillValid(cached, cached.tokenVersion)) {
      revokedStoreTokens.add(cleanToken);
      activeStoreSessions.delete(cleanToken);
      return null;
    }
    return cached;
  }

  // 1. Verify via cryptographic JWT verification (checks persisted tokenVersion & suspension status)
  if (cleanToken.split('.').length === 3) {
    const jwtPayload = verifyJWT(cleanToken);
    if (jwtPayload && jwtPayload.storeId) {
      if (revokedStoreTokens.has(cleanToken) || isRevokedBeforeRestart(jwtPayload.jti)) return null;
      const session = {
        token: cleanToken,
        userId: jwtPayload.userId || jwtPayload.sub,
        storeId: jwtPayload.storeId,
        username: jwtPayload.username,
        email: jwtPayload.email,
        role: jwtPayload.role || 'STORE_USER',
        isStoreOwner: Boolean(jwtPayload.isStoreOwner),
        tokenVersion: Number(jwtPayload.tokenVersion) || 1,
        createdAt: new Date((jwtPayload.iat || Math.floor(Date.now() / 1000)) * 1000).toISOString(),
        expiresAt: new Date((jwtPayload.exp || Math.floor(Date.now() / 1000) + 86400) * 1000).toISOString()
      };
      if (!isStoreTokenStillValid(session, session.tokenVersion)) {
        revokedStoreTokens.add(cleanToken);
        return null;
      }
      activeStoreSessions.set(cleanToken, session);
      return session;
    }
  }

  // 2. Legacy store session store
  const st = getAdminState();
  const sessionRecord = (st.storeSessions || []).find(s => s.token === cleanToken);
  if (sessionRecord) {
    if (revokedStoreTokens.has(cleanToken)) return null;
    if (new Date(sessionRecord.expiresAt) > new Date() && isStoreTokenStillValid(sessionRecord, sessionRecord.tokenVersion)) {
      activeStoreSessions.set(cleanToken, sessionRecord);
      return sessionRecord;
    } else {
      st.storeSessions = (st.storeSessions || []).filter(s => s.token !== cleanToken);
      saveAdminState(st);
    }
  }
  return null;
}

function revokeStoreSessions(storeId, existingSt = null) {
  for (const [token, sess] of activeStoreSessions.entries()) {
    if (sess.storeId === storeId) {
      revokedStoreTokens.add(token);
      activeStoreSessions.delete(token);
    }
  }
  const st = existingSt || getAdminState();
  const storeRec = (st.stores || []).find(s => s.storeId === storeId);
  if (storeRec) {
    storeRec.tokenVersion = Math.max(1, Number(storeRec.tokenVersion) || 1) + 1;
  }
  if (Array.isArray(st.storeSessions)) {
    st.storeSessions.forEach(s => {
      if (s.storeId === storeId) revokedStoreTokens.add(s.token);
    });
    st.storeSessions = st.storeSessions.filter(s => s.storeId !== storeId);
  }
  if (!existingSt) {
    saveAdminState(st);
  }
}

let adminStateFileCorrupt = false;
const corruptAdminFilesPreserved = new Set();

function getAdminState() {
  const defaultCatalog = [
    { gameId: '1650', gameName: '5X Money', gameCode: '1650', price: 1.00, packSize: 300, packValue: 300.00, isActive: true },
    { gameId: '1602', gameName: 'Jr Jumbo', gameCode: '1602', price: 1.00, packSize: 300, packValue: 300.00, isActive: true },
    { gameId: '1631', gameName: 'Loteria', gameCode: '1631', price: 2.00, packSize: 150, packValue: 300.00, isActive: true },
    { gameId: '1644', gameName: 'Hit 100', gameCode: '1644', price: 2.00, packSize: 150, packValue: 300.00, isActive: true },
    { gameId: '1590', gameName: 'Cross Word', gameCode: '1590', price: 3.00, packSize: 100, packValue: 300.00, isActive: true },
    { gameId: '1611', gameName: 'Treasure Hunt', gameCode: '1611', price: 3.00, packSize: 100, packValue: 300.00, isActive: true },
    { gameId: '1688', gameName: 'Lucky 7s', gameCode: '1688', price: 5.00, packSize: 60, packValue: 300.00, isActive: true },
    { gameId: '1711', gameName: '50X Money', gameCode: '1711', price: 10.00, packSize: 30, packValue: 300.00, isActive: true },
    { gameId: '1720', gameName: 'Hit 1000', gameCode: '1720', price: 20.00, packSize: 30, packValue: 600.00, isActive: true },
    { gameId: '1770', gameName: '500X The Money', gameCode: '1770', price: 50.00, packSize: 20, packValue: 1000.00, isActive: true }
  ];

  const defHashes = getDefaultSeedHashes();
  const defaultStores = [
    { storeId: 'store_amigo', storeName: 'AMIGO FOOD MART', ownerUsername: 'amigo', retailerNumber: 'GA-89412', address: '2300 MOODY RD WARNER ROBINS, GA, 31088', phone: '(478) 923-4567', reportEmail: 'amigofoodmart2300@gmail.com', totalBoxes: 65, authorizationStatus: 'APPROVED', operationalStatus: 'ACTIVE', lotteryJurisdiction: 'GA', lotteryState: 'GA' },
    { storeId: 'store_downtown', storeName: 'DOWNTOWN QUICK MART', ownerUsername: 'downtown_owner', retailerNumber: 'GA-94103', address: '104 N COMMERCIAL BLVD, WARNER ROBINS, GA, 31088', phone: '(478) 953-8821', totalBoxes: 60, authorizationStatus: 'APPROVED', operationalStatus: 'ACTIVE', lotteryJurisdiction: 'GA', lotteryState: 'GA' },
    { storeId: 'store_anish', storeName: 'ANISH STORE', ownerUsername: 'anish', retailerNumber: 'SC-88510', address: 'South Carolina, USA', phone: '(478) 555-0188', totalBoxes: 65, authorizationStatus: 'APPROVED', operationalStatus: 'ACTIVE', lotteryJurisdiction: 'SC', lotteryState: 'SC' }
  ];

  const defaultApps = [
    {
      id: 1,
      storeId: 'store_metro',
      storeName: 'METRO EXPRESS MART',
      applicantName: 'Sarah Jenkins',
      applicantEmail: 'sarah@metromart.com',
      applicantPhone: '(478) 555-0199',
      businessTaxId: 'TAX-98214',
      lotteryRetailerId: 'GA-77120',
      address: '450 Northside Dr, Macon, GA 31210',
      documents: ['GA_Lottery_License_2026.pdf', 'Storefront_Photo.jpg'],
      status: 'PENDING',
      adminNotes: '',
      createdAt: new Date().toISOString()
    }
  ];

  const defaultAdmins = [
    { id: 'adm_001', username: 'admin', password_hash: defHashes.admin, full_name: 'Platform Administrator', email: 'amigofoodmart2300@gmail.com', role: 'SUPER_ADMIN', is_active: 1, created_at: new Date().toISOString() }
  ];

  let st = {
    admins: defaultAdmins,
    adminSessions: [],
    stores: defaultStores,
    applications: defaultApps,
    catalog: defaultCatalog,
    ticketRequests: [
      {
        id: 1,
        storeId: 'store_amigo',
        storeName: 'AMIGO FOOD MART',
        gameId: '1720',
        gameName: 'Hit 1000',
        price: 20,
        packSize: 30,
        requestedBy: 'amigo',
        status: 'PENDING',
        adminDecisionReason: '',
        reviewedBy: null,
        reviewedAt: null,
        createdAt: new Date().toISOString()
      }
    ],
    approvedTickets: [
      { storeId: 'store_amigo', gameId: '1650', approvedBy: 'admin', approvedAt: new Date().toISOString(), status: 'ACTIVE' },
      { storeId: 'store_amigo', gameId: '1602', approvedBy: 'admin', approvedAt: new Date().toISOString(), status: 'ACTIVE' },
      { storeId: 'store_amigo', gameId: '1631', approvedBy: 'admin', approvedAt: new Date().toISOString(), status: 'ACTIVE' },
      { storeId: 'store_amigo', gameId: '1644', approvedBy: 'admin', approvedAt: new Date().toISOString(), status: 'ACTIVE' },
      { storeId: 'store_amigo', gameId: '1590', approvedBy: 'admin', approvedAt: new Date().toISOString(), status: 'ACTIVE' },
      { storeId: 'store_amigo', gameId: '1611', approvedBy: 'admin', approvedAt: new Date().toISOString(), status: 'ACTIVE' },
      { storeId: 'store_amigo', gameId: '1688', approvedBy: 'admin', approvedAt: new Date().toISOString(), status: 'ACTIVE' },
      { storeId: 'store_amigo', gameId: '1711', approvedBy: 'admin', approvedAt: new Date().toISOString(), status: 'ACTIVE' }
    ],
    allocations: [
      {
        id: 1,
        allocationReference: 'ALC-2026-001',
        storeId: 'store_amigo',
        storeName: 'AMIGO FOOD MART',
        gameId: '1650',
        gameName: '5X Money',
        packNumber: '128842',
        packSize: 300,
        ticketPrice: 1.00,
        packValue: 300.00,
        totalTickets: 300,
        allocatedBy: 'admin',
        allocationDate: new Date().toISOString().split('T')[0],
        status: 'ALLOCATED',
        receivedAt: null,
        createdAt: new Date().toISOString()
      }
    ],
    feedback: [
      {
        id: 'fb_101',
        storeId: 'store_amigo',
        storeName: 'AMIGO FOOD MART',
        userId: 'amigo',
        cashierName: 'Maulik',
        category: 'SCANNER',
        severity: 'MEDIUM',
        subject: 'Barcode scanner delay on ticket #1658',
        message: 'Scanner takes 2 seconds to recognize ticket 1658 during peak rush. Scanner beep registers but UI takes a second to update.',
        systemContext: { register: 'Register 1', shift: 13 },
        status: 'PENDING',
        adminNotes: '',
        reviewedBy: null,
        reviewedAt: null,
        createdAt: new Date().toISOString()
      }
    ],
    auditLogs: [
      {
        id: 'aud_init',
        adminUsername: 'system',
        actionType: 'SYSTEM_BOOTSTRAP',
        targetEntity: 'platform',
        targetId: 'jackpotlo',
        details: { message: 'Initialized enterprise lottery management system' },
        createdAt: new Date().toISOString()
      }
    ]
  };

  if (fs.existsSync(ADMIN_STATE_FILE)) {
    try {
      const raw = fs.readFileSync(ADMIN_STATE_FILE, 'utf8');
      st = { ...st, ...JSON.parse(raw) };
      if (!Array.isArray(st.feedback)) st.feedback = [];
      if (!Array.isArray(st.storeUsers)) st.storeUsers = [];
      if (!Array.isArray(st.storeSessions)) st.storeSessions = [];
    } catch (parseErr) {
      console.error(`❌ Corrupt admin_state.json detected: ${parseErr.message}`);
      if (!corruptAdminFilesPreserved.has(ADMIN_STATE_FILE)) {
        corruptAdminFilesPreserved.add(ADMIN_STATE_FILE);
        preserveCorruptJsonFile(ADMIN_STATE_FILE);
      }
      const bakPath = `${ADMIN_STATE_FILE}.bak`;
      let recovered = false;
      if (fs.existsSync(bakPath)) {
        try {
          st = { ...st, ...JSON.parse(fs.readFileSync(bakPath, 'utf8')) };
          if (!Array.isArray(st.feedback)) st.feedback = [];
          if (!Array.isArray(st.storeUsers)) st.storeUsers = [];
          if (!Array.isArray(st.storeSessions)) st.storeSessions = [];
          recovered = true;
          console.warn(`⚠️ Recovered admin_state.json from backup ${bakPath}`);
        } catch (bakErr) {
          console.error(`❌ Backup ${bakPath} is also corrupt: ${bakErr.message}`);
        }
      }
      if (!recovered) {
        adminStateFileCorrupt = true;
      }
    }
  } else {
    try {
      st.storeUsers = [
        {
          id: 'usr_amigo_1',
          storeId: 'store_amigo',
          username: 'amigo',
          email: 'amigofoodmart2300@gmail.com',
          normalizedEmail: 'amigofoodmart2300@gmail.com',
          passwordHash: defHashes.amigo,
          fullName: 'Amigo Food Mart',
          role: 'STORE_USER',
          accountStatus: 'APPROVED',
          isActive: true
        },
        {
          id: 'usr_anish_1',
          storeId: 'store_anish',
          username: 'anish',
          email: 'anish',
          normalizedEmail: 'anish',
          passwordHash: defHashes.anish,
          fullName: 'Anish Store',
          role: 'STORE_USER',
          accountStatus: 'APPROVED',
          isActive: true
        }
      ];
      st.storeSessions = [];
      writeJsonFileAtomic(ADMIN_STATE_FILE, JSON.stringify(st, null, 2));
    } catch (_) { }
  }
  if (Array.isArray(st.stores)) {
    st.stores.forEach(s => {
      if (!s) return;
      if (s.storeId === 'store_anish') {
        s.lotteryJurisdiction = 'SC';
        s.lotteryState = s.lotteryState && s.lotteryState !== 'GA' ? s.lotteryState : 'SC';
      } else if (s.storeId === 'store_amigo') {
        s.lotteryJurisdiction = 'GA';
        s.lotteryState = s.lotteryState || 'GA';
      }
    });
  }
  ensureAdminTestStores(st, { persist: false });
  return st;
}

function saveAdminState(st, options = {}) {
  try {
    if (adminStateFileCorrupt && !options.allowOverwriteRecovered) {
      console.error('❌ Refusing to overwrite corrupt admin_state.json or platform_state_kv snapshot until recovered.');
      return false;
    }
    const payload = JSON.stringify(st, null, 2);
    writeJsonFileAtomic(ADMIN_STATE_FILE, payload);
    if (options.allowOverwriteRecovered) {
      adminStateFileCorrupt = false;
      corruptAdminFilesPreserved.delete(ADMIN_STATE_FILE);
    }
    if (isDbConnected && pool && st && typeof st === 'object') {
      // Persist non-session admin config/requests/allocations snapshot to MySQL for container restarts
      const dbMirror = JSON.stringify({
        stores: st.stores || [],
        catalog: st.catalog || [],
        ticketRequests: st.ticketRequests || [],
        approvedTickets: st.approvedTickets || [],
        allocations: st.allocations || [],
        feedback: st.feedback || [],
        lotteryStates: st.lotteryStates || []
      });
      pool.query(
        `INSERT INTO platform_state_kv (state_key, state_json) VALUES ('admin_state_snapshot', ?)
         ON DUPLICATE KEY UPDATE state_json = VALUES(state_json), updated_at = CURRENT_TIMESTAMP`,
        [dbMirror]
      ).catch(dbErr => {
        if (isFatalDbConnectionError(dbErr)) markDatabaseOffline(dbErr);
      });
    }
    return true;
  } catch (e) {
    console.error('Error saving admin state file:', e);
    return false;
  }
}

const PROVISION_KEY = process.env.ADMIN_PROVISION_KEY || 'lotto_admin_secret_key';

// Security Middleware: Require Platform Administrator privileges
// OWNER RULE 36: every store a request names (header, address, body). Two different stores in one request are refused.
function getRequestStoreIds(req) {
  return [
    req.headers['x-store-id'],
    req.params?.storeId,
    req.query?.storeId,
    req.body?.storeId,
    req.body?.fromStoreId,
    req.body?.state?.storeId
  ].flat().map(v => String(v || '').trim()).filter(Boolean);
}

function refuseTwoStores(req, res) {
  const [storeId, ...others] = getRequestStoreIds(req);
  const mismatchId = others.find(id => id !== storeId);
  if (!mismatchId) return false;
  res.status(403).json({
    success: false,
    code: 'STORE_ACCESS_DENIED',
    message: `Access Denied: Store session for "${storeId}" cannot access "${mismatchId}".`
  });
  return true;
}

async function requireAdminRole(req, res, next) {
  const rawToken = req.headers['x-admin-token'] || req.headers['authorization'] || '';
  const token = rawToken.startsWith('Bearer ') ? rawToken.slice(7).trim() : rawToken.trim();

  if (!token) {
    return res.status(403).json({
      success: false,
      message: 'Access Denied: Missing administrator authorization token.'
    });
  }

  // Allow server internal provision key or strictly validated session token
  if (token === PROVISION_KEY) {
    req.adminSession = { username: 'SUPER_ADMIN', role: 'SUPER_ADMIN' };
    if (refuseTwoStores(req, res)) return;
    return next();
  }

  try {
    const session = await getActiveAdminSessionAsync(token);
    if (session) {
      req.adminSession = session;
      if (refuseTwoStores(req, res)) return;
      return next();
    }
  } catch (err) {
    console.warn('Admin authorization verification failed closed:', err.message);
    return res.status(403).json({
      success: false,
      message: 'Access Denied: Revocation verification error.'
    });
  }

  return res.status(403).json({
    success: false,
    message: 'Access Denied: Only authorized Platform Administrators can access this endpoint.'
  });
}

// Security Middleware: Enforce Store Active Status & Invalidate on Suspension (MySQL + Memory)
async function requireStoreActive(req, res, next) {
  const explicitStoreId = String(req.headers['x-store-id'] || req.body?.storeId || req.query?.storeId || '').trim();

  // Platform Administrator has root audit visibility over all stores
  const rawAdminToken = req.headers['x-admin-token'] || req.headers['authorization'] || '';
  const adminToken = rawAdminToken.startsWith('Bearer ') ? rawAdminToken.slice(7).trim() : rawAdminToken.trim();
  if (adminToken) {
    const adminSess = adminToken === PROVISION_KEY
      ? { username: 'SUPER_ADMIN', role: 'SUPER_ADMIN' }
      : await getActiveAdminSessionAsync(adminToken);
    if (adminSess) {
      if (!explicitStoreId) {
        return res.status(400).json({
          success: false,
          code: 'STORE_REQUIRED',
          message: 'Store ID is required when an admin accesses a store endpoint.'
        });
      }
      if (refuseTwoStores(req, res)) return;
      req.adminSession = adminSess;
      req.authorizedStoreId = explicitStoreId;
      if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) && !checkAdminWritableStore(req, res, explicitStoreId)) {
        return;
      }
      return next();
    }
  }

  const rawToken = req.headers['x-store-token'] || req.headers['authorization'] || '';
  const token = rawToken.startsWith('Bearer ') ? rawToken.slice(7).trim() : rawToken.trim();

  // If a store session token is provided, verify it is active AND strictly scoped to its assigned storeId
  if (token && (token.startsWith('str_') || token.startsWith('ey') || token.split('.').length === 3)) {
    const session = getActiveStoreSession(token);
    if (!session) {
      // Check if token belonged to a suspended store so UI displays the exact suspension reason
      const jwtInfo = token.split('.').length === 3 ? verifyJWT(token) : null;
      const stCheck = getAdminState();
      const targetStore = jwtInfo?.storeId ? (stCheck.stores || []).find(s => s.storeId === jwtInfo.storeId) : null;
      if (targetStore) normalizeStoreStatuses(targetStore);
      if (targetStore && targetStore.softwareAccessStatus === 'SUSPENDED') {
        return res.status(403).json({
          success: false,
          code: 'STORE_SUSPENDED',
          storeId: targetStore.storeId,
          storeName: targetStore.storeName,
          suspensionReason: targetStore.suspensionReason || 'Suspended by lottery administration.',
          suspendedAt: targetStore.suspendedAt || null,
          canSubmitCorrection: true,
          message: `Access Denied: Store "${targetStore.storeName}" is suspended. Reason: ${targetStore.suspensionReason || 'Suspended by administration.'}`
        });
      }
      return res.status(403).json({
        success: false,
        code: 'SESSION_REVOKED',
        message: 'Access Denied: Store session is invalid or has been revoked due to store status change. Please log in again.'
      });
    }
    const mismatchId = getRequestStoreIds(req).find(id => session.storeId && id !== session.storeId);
    if (mismatchId) {
      return res.status(403).json({
        success: false,
        code: 'STORE_ACCESS_DENIED',
        message: `Access Denied: Store session for "${session.storeId}" cannot access "${mismatchId}".`
      });
    }
    req.storeSession = session;
    req.authorizedStoreId = session.storeId;
  }

  // Enforce fail-closed authentication on all store POS routes (prevent anonymous access/overwrites)
  if (!req.adminSession && !req.storeSession) {
    return res.status(401).json({
      success: false,
      code: 'AUTH_REQUIRED',
      message: 'Authentication required. Please sign in to access store POS data.'
    });
  }

  const storeId = req.storeSession?.storeId || explicitStoreId;
  if (!storeId) {
    return res.status(400).json({
      success: false,
      code: 'STORE_REQUIRED',
      message: 'Store ID is required.'
    });
  }
  req.authorizedStoreId = storeId;

  if (isDbConnected && pool) {
    await refreshStoreFromMySQL(storeId);
  }
  const st = getAdminState();
  const store = (st.stores || []).find(s => s.storeId === storeId);
  if (req.storeSession && store) {
    normalizeStoreStatuses(store);
    const minTokenVer = Math.max(1, Number(store.tokenVersion) || 1);
    const sessTokenVer = Number(req.storeSession.tokenVersion) || 1;
    if (sessTokenVer < minTokenVer) {
      revokedStoreTokens.add(req.storeSession.token);
      activeStoreSessions.delete(req.storeSession.token);
      return res.status(403).json({
        success: false,
        code: store.softwareAccessStatus === 'SUSPENDED' ? 'STORE_SUSPENDED' : 'SESSION_REVOKED',
        storeId: store.storeId,
        storeName: store.storeName,
        suspensionReason: store.suspensionReason || undefined,
        canSubmitCorrection: store.softwareAccessStatus === 'SUSPENDED',
        message: 'Access Denied: Store session has been revoked across devices. Please sign in again.'
      });
    }
  }
  if (store) {
    normalizeStoreStatuses(store);
    if (store.softwareAccessStatus === 'SUSPENDED' || store.authorizationStatus === 'SUSPENDED') {
      return res.status(403).json({
        success: false,
        code: 'STORE_SUSPENDED',
        storeId: store.storeId,
        storeName: store.storeName,
        suspensionReason: store.suspensionReason || 'Suspended by lottery administration.',
        suspendedAt: store.suspendedAt || null,
        canSubmitCorrection: true,
        message: `Access Denied: Store "${store.storeName}" has been suspended. Reason: ${store.suspensionReason || 'Contact administrator.'}`
      });
    }
    if (store.subscriptionStatus && store.subscriptionStatus !== 'ACTIVE') {
      return res.status(403).json({
        success: false,
        code: 'SUBSCRIPTION_INACTIVE',
        storeId: store.storeId,
        subscriptionStatus: store.subscriptionStatus,
        message: `Access Denied: Store "${store.storeName}" subscription is ${store.subscriptionStatus}.`
      });
    }
    if (store.authorizationStatus === 'REJECTED') {
      return res.status(403).json({
        success: false,
        code: 'STORE_REJECTED',
        message: `Access Denied: Store "${store.storeName}" application was rejected.`
      });
    }
  }
  req.storeRecord = store || null;
  next();
}

// After 5 wrong passwords in a row the next tries for that login wait a short time (3 seconds at most). Never a lock-out.
const wrongPasswordTries = new Map();
const WRONG_PASSWORD_WINDOW_MS = 15 * 60_000;
async function waitAfterWrongPasswords(login) {
  const entry = wrongPasswordTries.get(login);
  if (!entry || Date.now() - entry.at > WRONG_PASSWORD_WINDOW_MS || entry.count < 5) return;
  await new Promise(r => setTimeout(r, Math.min(3000, (entry.count - 4) * 500)));
}
function noteWrongPassword(login) {
  if (wrongPasswordTries.size > 5000) wrongPasswordTries.clear();
  const entry = wrongPasswordTries.get(login);
  const recent = entry && Date.now() - entry.at <= WRONG_PASSWORD_WINDOW_MS;
  wrongPasswordTries.set(login, { count: (recent ? entry.count : 0) + 1, at: Date.now() });
}

// The exact password, or without outer spaces (older logins were saved that way). Returns the text that matched.
function matchPassword(password, storedHash) {
  const exact = String(password ?? '');
  const trimmed = exact.trim();
  if (exact && verifyPassword(exact, storedHash)) return exact;
  return trimmed && trimmed !== exact && verifyPassword(trimmed, storedHash) ? trimmed : null;
}

// 14a. Unified Login Endpoint (Strict Hash-Verified Identity Resolution)
app.post('/api/auth/login', async (req, res) => {
  try {
    const rawIdentifier = (req.body?.identifier || req.body?.email || req.body?.username || '').trim();
    const rawPassword = req.body?.password != null ? String(req.body.password) : '';

    if (!rawIdentifier || !rawPassword) {
      return res.status(400).json({ success: false, message: 'Please provide both ID / email address and password.' });
    }

    const normIdentifier = rawIdentifier.toLowerCase();
    await waitAfterWrongPasswords(normIdentifier);
    const st = getAdminState();
    const isTurnedOff = (a) => a.is_active !== undefined && a.is_active !== null && !Number(a.is_active);
    const turnedOffAdmins = new Set();

    // 1. Retrieve ALL candidate records for this identifier (supports ID, username, storeId, or email)
    const adminCandidates = [];
    const storeCandidates = [];

    if (isDbConnected && pool) {
      try {
        const [adminRows] = await pool.query(
          'SELECT * FROM admin_users WHERE (LOWER(email) = ? OR LOWER(username) = ? OR LOWER(id) = ?)',
          [normIdentifier, normIdentifier, normIdentifier]
        );
        for (const row of adminRows) {
          if (isTurnedOff(row)) turnedOffAdmins.add((row.username || '').toLowerCase());
          else adminCandidates.push(row);
        }
      } catch (_) { }

      try {
        const [storeRows] = await pool.query(
          'SELECT * FROM store_users WHERE (LOWER(email) = ? OR LOWER(username) = ? OR LOWER(normalized_email) = ? OR LOWER(id) = ? OR LOWER(store_id) = ?) AND is_active = 1',
          [normIdentifier, normIdentifier, normIdentifier, normIdentifier, normIdentifier]
        );
        if (storeRows.length > 0) storeCandidates.push(...storeRows);
      } catch (_) { }
    }

    // In-memory state fallbacks (merged without dropping DB candidates)
    if (Array.isArray(st.admins)) {
      for (const a of st.admins) {
        const isMatch = (
          (a.email || '').toLowerCase().trim() === normIdentifier ||
          (a.username || '').toLowerCase().trim() === normIdentifier ||
          (a.id || '').toLowerCase().trim() === normIdentifier
        ) && !isTurnedOff(a) && !turnedOffAdmins.has((a.username || '').toLowerCase());
        if (isMatch && !adminCandidates.some(c => (c.username || '').toLowerCase() === (a.username || '').toLowerCase())) {
          adminCandidates.push(a);
        }
      }
    }
    if (Array.isArray(st.storeUsers)) {
      for (const u of st.storeUsers) {
        const isMatch = (
          (u.email || '').toLowerCase().trim() === normIdentifier ||
          (u.username || '').toLowerCase().trim() === normIdentifier ||
          (u.normalizedEmail || '').toLowerCase().trim() === normIdentifier ||
          (u.id || '').toLowerCase().trim() === normIdentifier ||
          (u.storeId || u.store_id || '').toLowerCase().trim() === normIdentifier
        ) && u.isActive !== false;
        if (isMatch && !storeCandidates.some(c => c.id === u.id || ((c.store_id || c.storeId) === (u.storeId || u.store_id) && (c.username || '').toLowerCase() === (u.username || '').toLowerCase()))) {
          storeCandidates.push(u);
        }
      }
    }

    // 2. Verify submitted password strictly against stored PBKDF2 hashes across matching candidates
    let matchedAdmin = adminCandidates.find(a => matchPassword(rawPassword, a.password_hash) !== null) || null;
    let isAdminMatch = Boolean(matchedAdmin);
    // The page says who may sign in there: /signin stores only, /admin/signin the admin only
    const signInMode = String(req.body?.mode || '').toUpperCase();
    if (signInMode === 'STORE') isAdminMatch = false;
    if (signInMode === 'ADMIN') storeCandidates.length = 0;

    let matchedStoreUser = null;
    let isStoreMatch = false;
    for (const candidate of storeCandidates) {
      const sHash = candidate.password_hash || candidate.passwordHash;
      const matchedPassword = matchPassword(rawPassword, sHash);
      if (matchedPassword !== null) {
        matchedStoreUser = candidate;
        isStoreMatch = true;
        if (needsPasswordRehash(sHash)) {
          const upgraded = hashPassword(matchedPassword);
          candidate.password_hash = upgraded;
          candidate.passwordHash = upgraded;
          candidate.updatedAt = new Date().toISOString();
          saveAdminState(st);
          if (isDbConnected && pool) {
            try {
              await pool.query('UPDATE store_users SET password_hash = ? WHERE id = ?', [upgraded, candidate.id]);
            } catch (_) { }
          }
        }
        break;
      }
    }

    // Disambiguate if both identity hashes match the same password
    if (isAdminMatch && isStoreMatch) {
      const mode = (req.body?.mode || '').toUpperCase();
      if (mode === 'ADMIN') {
        isStoreMatch = false;
      } else if (mode === 'STORE') {
        isAdminMatch = false;
      } else if (normIdentifier === 'admin' || normIdentifier === 'adm_001' || normIdentifier === 'store_admin' || normIdentifier === 'admin@jackpotlo.com') {
        isStoreMatch = false;
      } else {
        isAdminMatch = false;
      }
    }

    // Reject if neither identity matched
    if (!isAdminMatch && !isStoreMatch) {
      noteWrongPassword(normIdentifier);
      return res.status(401).json({
        success: false,
        message: 'Invalid email or password.'
      });
    }

    wrongPasswordTries.delete(normIdentifier);

    // 3. Branch A: Verified Platform Administrator
    if (isAdminMatch) {
      // Upgrade legacy hash if necessary
      if (needsPasswordRehash(matchedAdmin.password_hash)) {
        matchedAdmin.password_hash = hashPassword(matchPassword(rawPassword, matchedAdmin.password_hash));
        matchedAdmin.updated_at = new Date().toISOString();
        if (isDbConnected && pool) {
          try {
            await pool.query('UPDATE admin_users SET password_hash = ? WHERE id = ?', [matchedAdmin.password_hash, matchedAdmin.id]);
          } catch (_) { }
        }
      }

      // Issue standard signed RFC 7519 JSON Web Token (JWT)
      const token = generateJWT({
        sub: matchedAdmin.username,
        userId: matchedAdmin.id,
        username: matchedAdmin.username,
        fullName: matchedAdmin.full_name,
        email: matchedAdmin.email,
        role: matchedAdmin.role || 'SUPER_ADMIN',
        storeId: 'store_admin',
        storeName: 'ADMIN STORE',
        isAdmin: true,
        mode: 'ADMIN'
      }, 86400);

      const session = {
        token,
        username: matchedAdmin.username,
        fullName: matchedAdmin.full_name,
        email: matchedAdmin.email,
        role: matchedAdmin.role || 'SUPER_ADMIN',
        createdAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString()
      };

      revokedAdminTokens.delete(token);
      activeAdminSessions.set(token, session);
      if (!Array.isArray(st.adminSessions)) st.adminSessions = [];
      st.adminSessions = st.adminSessions.filter(s => new Date(s.expiresAt) > new Date()).slice(-49);
      st.adminSessions.push(session);

      st.auditLogs.unshift({
        id: 'aud_' + Date.now(),
        adminUsername: matchedAdmin.username,
        actionType: 'ADMIN_LOGIN',
        targetEntity: 'admin_users',
        targetId: matchedAdmin.username,
        details: { ip: req.ip, authMode: 'UNIFIED_AUTOMATIC' },
        createdAt: new Date().toISOString()
      });
      saveAdminState(st);

      return res.json({
        success: true,
        mode: 'ADMIN',
        storeId: 'store_admin',
        storeName: 'ADMIN STORE',
        lotteryJurisdiction: 'GA',
        role: matchedAdmin.role || 'SUPER_ADMIN',
        isAdmin: true,
        redirect: '/admin',
        token,
        jwt: token,
        accessToken: token,
        tokenType: 'Bearer',
        user: {
          username: matchedAdmin.username,
          name: matchedAdmin.full_name,
          role: matchedAdmin.role || 'SUPER_ADMIN',
          email: matchedAdmin.email,
          storeId: 'store_admin',
          storeName: 'ADMIN STORE',
          lotteryJurisdiction: 'GA'
        }
      });
    }

    // 4. Branch B: Verified Store User
    if (isStoreMatch) {
      const uNameSlug = (matchedStoreUser.username || matchedStoreUser.email || '').toLowerCase().replace(/[^a-z0-9_]/g, '_');
      const targetStoreId = matchedStoreUser.store_id || matchedStoreUser.storeId || (uNameSlug.includes('amigo') ? 'store_amigo' : `store_${uNameSlug}`);
      let storeRec = isDbConnected && pool ? await refreshStoreFromMySQL(targetStoreId) : null;
      if (!storeRec) {
        storeRec = (st.stores || []).find(s => s.storeId === targetStoreId);
      }
      if (storeRec) normalizeStoreStatuses(storeRec);

      const userStatus = matchedStoreUser.account_status || matchedStoreUser.accountStatus || 'PENDING';
      if (storeRec && (storeRec.softwareAccessStatus === 'SUSPENDED' || storeRec.authorizationStatus === 'SUSPENDED')) {
        return res.status(403).json({
          success: false,
          code: 'STORE_SUSPENDED',
          storeId: storeRec.storeId,
          storeName: storeRec.storeName,
          suspensionReason: storeRec.suspensionReason || 'Account suspended by administration.',
          suspendedAt: storeRec.suspendedAt || null,
          subscriptionStatus: storeRec.subscriptionStatus,
          documentStatus: storeRec.documentStatus,
          retailerAuthStatus: storeRec.retailerAuthStatus,
          softwareAccessStatus: 'SUSPENDED',
          canSubmitCorrection: true,
          message: `Store Suspended: "${storeRec.storeName}" software access is SUSPENDED. Reason: ${storeRec.suspensionReason || 'Please resolve compliance issues and submit corrected documents.'}`
        });
      }

      if (userStatus !== 'APPROVED') {
        return res.status(403).json({
          success: false,
          code: userStatus === 'SUSPENDED' ? 'STORE_SUSPENDED' : 'STORE_USER_NOT_APPROVED',
          storeId: targetStoreId,
          storeName: storeRec?.storeName || '',
          suspensionReason: storeRec?.suspensionReason || '',
          canSubmitCorrection: userStatus === 'SUSPENDED',
          message: userStatus === 'SUSPENDED'
            ? `Access Denied: This store account has been suspended.${storeRec?.suspensionReason ? ' Reason: ' + storeRec.suspensionReason : ''}`
            : (userStatus === 'REJECTED'
              ? 'Access Denied: This store account application was rejected.'
              : 'Access Denied: Account is pending administrator approval. Only approved accounts can log in.')
        });
      }

      if (storeRec) {
        if (storeRec.subscriptionStatus && storeRec.subscriptionStatus !== 'ACTIVE') {
          return res.status(403).json({
            success: false,
            code: 'SUBSCRIPTION_INACTIVE',
            storeId: storeRec.storeId,
            subscriptionStatus: storeRec.subscriptionStatus,
            message: `Access Denied: Subscription for "${storeRec.storeName}" is ${storeRec.subscriptionStatus}.`
          });
        }
        if (storeRec.authorizationStatus !== 'APPROVED' || storeRec.softwareAccessStatus !== 'ACTIVE') {
          return res.status(403).json({
            success: false,
            code: 'STORE_NOT_APPROVED',
            message: storeRec.authorizationStatus === 'REJECTED'
              ? `Access Denied: Store "${storeRec.storeName}" application was rejected.`
              : `Access Denied: Store "${storeRec.storeName}" software access is not active.`
          });
        }
        if (storeRec.operationalStatus === 'INACTIVE') {
          return res.status(403).json({
            success: false,
            code: 'STORE_INACTIVE',
            message: `Access Denied: Store "${storeRec.storeName}" is currently inactive.`
          });
        }
      }

      const isStoreOwner = Boolean(
        storeRec && storeRec.ownerUsername && matchedStoreUser.username &&
        String(storeRec.ownerUsername).trim().toLowerCase() === String(matchedStoreUser.username).trim().toLowerCase()
      );
      const tokenVersion = Number(storeRec?.tokenVersion) || 1;
      const token = generateJWT({
        sub: matchedStoreUser.id || matchedStoreUser.username,
        userId: matchedStoreUser.id,
        storeId: targetStoreId,
        username: matchedStoreUser.username,
        email: matchedStoreUser.email,
        role: matchedStoreUser.role || 'STORE_USER',
        isStoreOwner,
        isAdmin: false,
        mode: 'STORE',
        tokenVersion
      }, 86400);

      const storeSession = {
        token,
        userId: matchedStoreUser.id,
        storeId: targetStoreId,
        username: matchedStoreUser.username,
        email: matchedStoreUser.email,
        role: matchedStoreUser.role || 'STORE_USER',
        isStoreOwner,
        tokenVersion,
        createdAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString()
      };

      activeStoreSessions.set(token, storeSession);
      if (!Array.isArray(st.storeSessions)) st.storeSessions = [];
      st.storeSessions = st.storeSessions.filter(s => new Date(s.expiresAt) > new Date()).slice(-99);
      st.storeSessions.push(storeSession);
      saveAdminState(st);

      const statuses = storeRec ? {
        subscriptionStatus: storeRec.subscriptionStatus,
        documentStatus: storeRec.documentStatus,
        retailerAuthStatus: storeRec.retailerAuthStatus,
        softwareAccessStatus: storeRec.softwareAccessStatus,
        canSellLottery: Boolean(storeRec.canSellLottery)
      } : {
        subscriptionStatus: 'ACTIVE',
        documentStatus: 'APPROVED',
        retailerAuthStatus: 'VALID',
        softwareAccessStatus: 'ACTIVE',
        canSellLottery: true
      };

      const loginJurRes = resolveStrictStoreJurisdiction({
        storeId: targetStoreId,
        explicitJurisdiction: storeRec?.lotteryJurisdiction,
        lotteryState: storeRec?.lotteryState,
        storesList: st.stores,
        lotteryStates: getLotteryStates(st)
      });
      const jurisdiction = loginJurRes.ok ? loginJurRes.jurisdiction : null;
      const lotteryFormat = loginJurRes.ok
        ? getStoreLotteryFormat(st, { ...(storeRec || {}), storeId: targetStoreId, lotteryJurisdiction: jurisdiction, lotteryState: storeRec?.lotteryState || loginJurRes.stateCode })
        : null;
      const availableStates = getLotteryStates(st).filter(s => s.isActive !== false && (jurisdiction === 'OH' || !isAdminOnlyLotteryState(s)));

      return res.json({
        success: true,
        mode: 'STORE',
        role: matchedStoreUser.role || 'STORE_USER',
        isAdmin: false,
        redirect: '/',
        token,
        jwt: token,
        accessToken: token,
        tokenType: 'Bearer',
        storeId: targetStoreId,
        storeName: storeRec ? storeRec.storeName : (targetStoreId === 'store_amigo' ? 'Amigo Food Mart' : `${matchedStoreUser.full_name || matchedStoreUser.username || 'Store'} Mart`),
        storeAddress: storeRec?.address || '',
        retailerNumber: storeRec?.retailerNumber || '',
        lotteryJurisdiction: jurisdiction,
        lotteryState: loginJurRes.ok ? loginJurRes.stateCode : (storeRec?.lotteryState || null),
        lotteryFormat,
        lotteryStates: availableStates,
        jurisdictionConfigured: loginJurRes.ok,
        jurisdictionError: loginJurRes.ok ? null : loginJurRes.error,
        statuses,
        subscription: storeRec?.subscription || null,
        suspensionReason: '',
        user: {
          id: matchedStoreUser.id,
          username: matchedStoreUser.username,
          name: matchedStoreUser.full_name || matchedStoreUser.fullName || matchedStoreUser.username,
          email: matchedStoreUser.email,
          role: matchedStoreUser.role || 'STORE_USER',
          isStoreOwner,
          storeId: targetStoreId,
          storeName: storeRec ? storeRec.storeName : (targetStoreId === 'store_amigo' ? 'Amigo Food Mart' : `${matchedStoreUser.full_name || matchedStoreUser.username || 'Store'} Mart`),
          storeAddress: storeRec?.address || '',
          retailerNumber: storeRec?.retailerNumber || '',
          lotteryJurisdiction: jurisdiction,
          ...statuses
        }
      });
    }
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

function isTourFeatureEnabled() {
  const v = String(process.env.TOUR_ENABLED ?? '').trim().toLowerCase();
  return v !== 'false' && v !== '0';
}

function findMatchedStoreUserRecord(st, session) {
  if (!st || !session) return null;
  const users = Array.isArray(st.storeUsers) ? st.storeUsers : [];
  const uid = String(session.userId || '').trim();
  const uname = String(session.username || '').trim().toLowerCase();
  const sid = String(session.storeId || '').trim();
  return users.find(u =>
    u && (u.storeId || u.store_id) === sid &&
    ((uid && u.id === uid) || (uname && String(u.username || '').trim().toLowerCase() === uname))
  ) || null;
}

async function evaluateUserTourEligibility(req) {
  if (!isTourFeatureEnabled()) return { eligible: false, tourEnabled: false, reason: 'disabled' };
  if (req.adminSession || !req.storeSession || req.storeSession.isAdmin) {
    return { eligible: false, tourEnabled: true, reason: 'admin' };
  }
  const sid = String(req.storeSession.storeId || '').trim();
  const st = getAdminState();
  const storeRec = req.storeRecord || (st?.stores || []).find(s => s.storeId === sid) || null;
  if (!sid || isTestStoreRecord(storeRec, sid)) {
    return { eligible: false, tourEnabled: true, reason: 'test_store' };
  }
  const roleUp = String(req.storeSession.role || '').trim().toUpperCase();
  if (['CASHIER', 'MANAGER', 'SHIFT_MANAGER', 'AUDITOR', 'CLERK', 'STAFF'].includes(roleUp)) {
    return { eligible: false, tourEnabled: true, reason: 'non_owner_role' };
  }
  const isOwner = Boolean(req.storeSession.isStoreOwner) || roleUp === 'OWNER' || roleUp === 'STORE_OWNER';
  if (!isOwner) {
    return { eligible: false, tourEnabled: true, reason: 'not_owner' };
  }

  let dbTourSeen = null;
  if (isDbConnected && pool) {
    try {
      const [rows] = await pool.query(
        'SELECT tour_seen FROM store_users WHERE store_id = ? AND (id = ? OR LOWER(username) = ?) LIMIT 1',
        [sid, req.storeSession.userId || '', String(req.storeSession.username || '').toLowerCase()]
      );
      if (rows && rows.length > 0 && rows[0].tour_seen !== undefined && rows[0].tour_seen !== null) {
        dbTourSeen = Boolean(Number(rows[0].tour_seen));
      }
    } catch (_) { }
  }
  const memUser = findMatchedStoreUserRecord(st, req.storeSession);
  const userTourSeen = dbTourSeen !== null
    ? (memUser?.tourSeen === true ? true : dbTourSeen)
    : (memUser ? memUser.tourSeen !== false : true);
  if (userTourSeen !== false) {
    return { eligible: false, tourEnabled: true, reason: 'already_seen_or_existing' };
  }

  try {
    const posState = await loadExistingPosState(sid, getPosStateFilePath(sid));
    if (Array.isArray(posState?.shiftHistory) && posState.shiftHistory.length > 0) {
      if (memUser) {
        memUser.tourSeen = true;
        saveAdminState(st);
      }
      return { eligible: false, tourEnabled: true, reason: 'existing_store_history' };
    }
  } catch (_) { }

  return { eligible: true, tourEnabled: true, reason: 'first_owner_login' };
}

app.get('/api/auth/tour-status', requireStoreActive, async (req, res) => {
  try {
    const status = await evaluateUserTourEligibility(req);
    return res.json({ success: true, ...status });
  } catch (err) {
    return res.json({ success: true, tourEnabled: false, eligible: false, reason: 'error' });
  }
});

app.post('/api/auth/tour-seen', requireStoreActive, async (req, res) => {
  try {
    if (req.adminSession || !req.storeSession || req.storeSession.isAdmin) {
      return res.json({ success: true, tourSeen: false, skipped: 'admin' });
    }
    const sid = String(req.storeSession.storeId || '').trim();
    const st = getAdminState();
    const u = findMatchedStoreUserRecord(st, req.storeSession);
    if (u) {
      u.tourSeen = true;
      u.tourSeenAt = new Date().toISOString();
      saveAdminState(st);
    }
    if (isDbConnected && pool) {
      try {
        await pool.query(
          'UPDATE store_users SET tour_seen = 1 WHERE store_id = ? AND (id = ? OR LOWER(username) = ?)',
          [sid, req.storeSession.userId || '', String(req.storeSession.username || '').toLowerCase()]
        );
      } catch (_) { }
    }
    return res.json({ success: true, tourSeen: true });
  } catch (err) {
    return res.status(500).json({ success: false, message: 'Could not save tour status.' });
  }
});

// Ends every login of one admin (except the one in use), also after a restart
async function endAdminLogins(st, username, keepToken = '') {
  const name = String(username || '').toLowerCase();
  const tokens = new Set([...(st.adminSessions || []), ...activeAdminSessions.values()]
    .filter(s => s && s.token && s.token !== keepToken && (s.username || '').toLowerCase() === name).map(s => s.token));
  for (const token of tokens) {
    rememberRevokedToken(st, token);
    await revokeAdminTokenAsync(token).catch(err => console.warn('Admin login revoke warning:', err.message));
  }
}

// 14b. Secure Administrator Provisioning Endpoint
app.post('/api/admin/provision', async (req, res) => {
  try {
    const key = req.headers['x-admin-provision-key'] || req.body?.provisionKey;
    const expectedKey = process.env.ADMIN_PROVISION_KEY || 'lotto_admin_secret_key';
    const st = getAdminState();

    if (key !== expectedKey) {
      return res.status(403).json({ success: false, message: 'Invalid admin provisioning key.' });
    }

    const { username, password, fullName, email } = req.body || {};
    if (!username || !password) {
      return res.status(400).json({ success: false, message: 'Username and password required.' });
    }

    if (String(password).length < 8 && process.env.NODE_ENV === 'production') {
      return res.status(400).json({ success: false, message: 'Password must be at least 8 characters in production.' });
    }

    const normUser = String(username).trim().toLowerCase();
    const existing = st.admins.find(a => (a.username || '').toLowerCase() === normUser);
    const hashedPassword = hashPassword(String(password).trim());

    if (existing) {
      existing.password_hash = hashedPassword;
      existing.full_name = fullName || existing.full_name;
      existing.email = email || existing.email;
      existing.is_active = 1;
      existing.updated_at = new Date().toISOString();
    } else {
      st.admins.push({
        id: `adm_${Date.now()}`,
        username: normUser,
        password_hash: hashedPassword,
        full_name: fullName || `${username} Admin`,
        email: email || `${normUser}@jackpotlo.com`,
        role: 'SUPER_ADMIN',
        is_active: 1,
        created_at: new Date().toISOString()
      });
    }

    // Revoke any existing sessions for this admin
    await endAdminLogins(st, normUser);
    if (Array.isArray(st.adminSessions)) {
      st.adminSessions = st.adminSessions.filter(s => (s.username || '').toLowerCase() !== normUser);
    }
    for (const [t, s] of activeAdminSessions.entries()) {
      if ((s.username || '').toLowerCase() === normUser) {
        revokedAdminTokens.add(t);
        activeAdminSessions.delete(t);
      }
    }

    st.auditLogs.unshift({
      id: `aud_${Date.now()}`,
      adminUsername: 'API_PROVISION',
      actionType: 'ADMIN_PROVISIONED',
      targetEntity: 'admin_users',
      targetId: normUser,
      details: { username: normUser, fullName },
      createdAt: new Date().toISOString()
    });

    saveAdminState(st);

    if (isDbConnected && pool) {
      try {
        await pool.query(
          `INSERT INTO admin_users (id, username, password_hash, full_name, email, role, is_active)
           VALUES (?, ?, ?, ?, ?, 'SUPER_ADMIN', 1)
           ON DUPLICATE KEY UPDATE password_hash = VALUES(password_hash), full_name = VALUES(full_name), email = VALUES(email), is_active = 1`,
          [`adm_${Date.now()}`, normUser, hashedPassword, fullName || `${username} Admin`, email || `${normUser}@jackpotlo.com`]
        );
      } catch (dbErr) {
        console.warn('MySQL admin provision warning:', dbErr.message);
      }
    }

    res.json({ success: true, message: `Administrator "${normUser}" provisioned successfully with cryptographically hashed credentials.` });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 14b-2. Administrator Password Change Endpoint
app.post('/api/admin/change-password', requireAdminRole, async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body || {};
    if (!currentPassword || !newPassword) {
      return res.status(400).json({ success: false, message: 'Current password and new password are required.' });
    }

    if (String(newPassword).length < 8) {
      return res.status(400).json({ success: false, message: 'New password must be at least 8 characters long.' });
    }

    if (newPassword === '1234' || newPassword.toLowerCase() === 'admin') {
      return res.status(400).json({ success: false, message: 'Insecure password rejected. Choose a strong password.' });
    }

    const st = getAdminState();
    const sessionUser = req.adminSession?.username;
    const adminRec = st.admins.find(a => (a.username || '').toLowerCase() === (sessionUser || '').toLowerCase());
    if (!adminRec) {
      return res.status(404).json({ success: false, message: 'Administrator account not found.' });
    }

    if (matchPassword(currentPassword, adminRec.password_hash) === null) {
      return res.status(401).json({ success: false, message: 'Current password is incorrect.' });
    }

    adminRec.password_hash = hashPassword(newPassword);
    adminRec.updated_at = new Date().toISOString();

    // Revoke other sessions
    const currentToken = req.headers['x-admin-token'] || req.headers['authorization']?.replace(/^Bearer\s+/i, '');
    await endAdminLogins(st, adminRec.username, currentToken);
    if (Array.isArray(st.adminSessions)) {
      st.adminSessions = st.adminSessions.filter(s => s.token === currentToken || (s.username || '').toLowerCase() !== adminRec.username.toLowerCase());
    }

    st.auditLogs.unshift({
      id: `aud_${Date.now()}`,
      adminUsername: adminRec.username,
      actionType: 'ADMIN_PASSWORD_CHANGED',
      targetEntity: 'admin_users',
      targetId: adminRec.username,
      details: { message: 'Password securely changed and hashed with PBKDF2-HMAC-SHA256 (600,000 iterations)' },
      createdAt: new Date().toISOString()
    });

    saveAdminState(st);

    if (isDbConnected && pool) {
      try {
        await pool.query(
          'UPDATE admin_users SET password_hash = ? WHERE username = ?',
          [adminRec.password_hash, adminRec.username]
        );
      } catch (dbErr) {
        console.warn('MySQL admin password change warning:', dbErr.message);
      }
    }

    res.json({ success: true, message: `Password for administrator "${adminRec.username}" successfully updated.` });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 14b-3. Administrator & Store Logout Endpoint (Revokes Server Session Tokens)
app.post(['/api/admin/logout', '/api/auth/logout'], async (req, res) => {
  try {
    const rawAuth = req.headers['authorization'] || req.body?.token || '';
    const bearer = rawAuth.startsWith('Bearer ') ? rawAuth.slice(7).trim() : rawAuth.trim();
    const adminToken = (req.headers['x-admin-token'] || '').trim() || (req.headers['x-store-token'] ? '' : bearer);
    const storeToken = (req.headers['x-store-token'] || '').trim() || (!req.headers['x-admin-token'] ? bearer : '');

    let stateChanged = false;
    const st = getAdminState();

    if (adminToken) {
      if (rememberRevokedToken(st, adminToken)) stateChanged = true;
      await revokeAdminTokenAsync(adminToken);
      if (Array.isArray(st.adminSessions)) {
        const before = st.adminSessions.length;
        st.adminSessions = st.adminSessions.filter(s => s.token !== adminToken);
        if (st.adminSessions.length !== before) stateChanged = true;
      }
    }

    if (storeToken) {
      revokedStoreTokens.add(storeToken);
      activeStoreSessions.delete(storeToken);
      if (rememberRevokedToken(st, storeToken)) {
        stateChanged = true;
        if (storeToken !== adminToken) await revokeAdminTokenAsync(storeToken).catch(err => console.warn('Store logout revoke warning:', err.message));
      }
      if (Array.isArray(st.storeSessions)) {
        const before = st.storeSessions.length;
        st.storeSessions = st.storeSessions.filter(s => s.token !== storeToken);
        if (st.storeSessions.length !== before) stateChanged = true;
      }
    }

    if (stateChanged) saveAdminState(st);
    return res.json({ success: true, message: 'Session revoked successfully.' });
  } catch (err) {
    console.error('Logout error:', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

// 14c. Admin Dashboard: Overview Metrics
app.get('/api/admin/overview', requireAdminRole, (req, res) => {
  const st = getAdminState();
  const clientStores = (st.stores || []).filter(s => !isTestStoreRecord(s));
  const testStoresCount = (st.stores || []).length - clientStores.length;
  const totalStores = clientStores.length;
  const pendingApplications = st.applications.filter(a => a.status === 'PENDING').length;
  const approvedStores = clientStores.filter(s => s.authorizationStatus === 'APPROVED').length;
  const suspendedStores = clientStores.filter(s => s.authorizationStatus === 'SUSPENDED').length;
  const totalCatalogGames = st.catalog.length;
  const pendingRequests = st.ticketRequests.filter(r => r.status === 'PENDING').length;
  const totalAllocations = st.allocations.length;
  const pendingFeedback = (st.feedback || []).filter(f => f.status === 'PENDING').length;

  res.json({
    success: true,
    stats: {
      totalStores,
      testStoresCount,
      pendingApplications,
      approvedStores,
      suspendedStores,
      totalCatalogGames,
      pendingRequests,
      totalAllocations,
      pendingFeedback
    },
    recentFeedback: (st.feedback || []).slice(0, 5),
    recentActivity: st.auditLogs.slice(0, 10)
  });
});

// 14c-2. Public: Subscription Plans Catalog & Payment Gateway Config
app.get('/api/subscription/plans', (req, res) => {
  res.json({ success: true, plans: SUBSCRIPTION_PLANS });
});

function isStripeConfigured() {
  return Boolean(process.env.STRIPE_SECRET_KEY && String(process.env.STRIPE_SECRET_KEY).trim().length > 10);
}

function isLocalTestPaymentEnabled() {
  return process.env.ALLOW_LOCAL_TEST_PAYMENT === 'true';
}

function getTestWebhookSecret() {
  return process.env.STRIPE_WEBHOOK_SECRET || process.env.TEST_PAYMENT_WEBHOOK_SECRET || JWT_SECRET;
}

function stripeHttpsRequest(method, apiPath, formParams = null) {
  return new Promise((resolve, reject) => {
    const secretKey = String(process.env.STRIPE_SECRET_KEY || '').trim();
    const postData = formParams ? new URLSearchParams(formParams).toString() : null;
    const req = https.request({
      hostname: 'api.stripe.com',
      port: 443,
      path: apiPath,
      method,
      headers: {
        'Authorization': `Bearer ${secretKey}`,
        ...(postData ? {
          'Content-Type': 'application/x-www-form-urlencoded',
          'Content-Length': Buffer.byteLength(postData)
        } : {})
      }
    }, (resp) => {
      let raw = '';
      resp.on('data', chunk => { raw += chunk; });
      resp.on('end', () => {
        try {
          const parsed = JSON.parse(raw || '{}');
          resolve({ statusCode: resp.statusCode || 500, body: parsed });
        } catch (err) {
          reject(err);
        }
      });
    });
    req.on('error', reject);
    if (postData) req.write(postData);
    req.end();
  });
}

function verifyStripeWebhookSignature(rawBodyBuf, sigHeader, secret) {
  if (!rawBodyBuf || !sigHeader || !secret) return false;
  const parts = String(sigHeader).split(',').reduce((acc, p) => {
    const [k, v] = p.split('=');
    if (k && v) acc[k.trim()] = v.trim();
    return acc;
  }, {});
  const timestamp = parts.t;
  const sig = parts.v1;
  if (!timestamp || !sig) return false;
  const expected = crypto
    .createHmac('sha256', secret)
    .update(`${timestamp}.${Buffer.isBuffer(rawBodyBuf) ? rawBodyBuf.toString('utf8') : String(rawBodyBuf)}`)
    .digest('hex');
  try {
    return crypto.timingSafeEqual(Buffer.from(sig, 'hex'), Buffer.from(expected, 'hex'));
  } catch (_) {
    return false;
  }
}

async function getPaymentTransaction(paymentRef) {
  if (!paymentRef) return null;
  if (isDbConnected && pool) {
    try {
      const [rows] = await pool.query('SELECT * FROM payment_transactions WHERE payment_ref = ? LIMIT 1', [paymentRef]);
      if (rows && rows.length > 0) {
        const r = rows[0];
        return {
          paymentRef: r.payment_ref,
          provider: r.provider,
          providerEventId: r.provider_event_id,
          storeId: r.store_id,
          planId: r.plan_id,
          billingCycle: r.billing_cycle,
          amountCents: Number(r.amount_cents) || 0,
          currency: r.currency || 'usd',
          paymentStatus: r.payment_status,
          consumed: Boolean(r.consumed),
          consumedAt: r.consumed_at || null
        };
      }
    } catch (_) { }
  }
  const st = getAdminState();
  return (st.paymentTransactions || []).find(tx => tx.paymentRef === paymentRef) || null;
}

async function upsertPaymentTransaction(tx) {
  const st = getAdminState();
  if (!Array.isArray(st.paymentTransactions)) st.paymentTransactions = [];
  const idx = st.paymentTransactions.findIndex(x => x.paymentRef === tx.paymentRef);
  if (idx >= 0) st.paymentTransactions[idx] = { ...st.paymentTransactions[idx], ...tx };
  else st.paymentTransactions.unshift(tx);
  saveAdminState(st);

  if (isDbConnected && pool) {
    try {
      await pool.query(
        `INSERT INTO payment_transactions (
          payment_ref, provider, provider_event_id, store_id, plan_id, billing_cycle,
          amount_cents, currency, payment_status, consumed, consumed_at, raw_payload
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON DUPLICATE KEY UPDATE
          provider_event_id = COALESCE(VALUES(provider_event_id), provider_event_id),
          store_id = COALESCE(VALUES(store_id), store_id),
          amount_cents = VALUES(amount_cents),
          payment_status = VALUES(payment_status),
          consumed = GREATEST(consumed, VALUES(consumed)),
          consumed_at = COALESCE(VALUES(consumed_at), consumed_at),
          raw_payload = COALESCE(VALUES(raw_payload), raw_payload),
          updated_at = CURRENT_TIMESTAMP`,
        [
          tx.paymentRef,
          tx.provider || 'stripe',
          tx.providerEventId || null,
          tx.storeId || null,
          tx.planId || 'pro',
          tx.billingCycle || 'monthly',
          Number(tx.amountCents) || 0,
          tx.currency || 'usd',
          tx.paymentStatus || 'PENDING',
          tx.consumed ? 1 : 0,
          tx.consumedAt || null,
          tx.rawPayload ? JSON.stringify(tx.rawPayload) : null
        ]
      );
    } catch (dbErr) {
      console.warn('MySQL payment_transactions upsert warning:', dbErr.message);
    }
  }
}

app.get('/api/payments/config', (req, res) => {
  const stripeReady = isStripeConfigured();
  const testReady = isLocalTestPaymentEnabled();
  res.json({
    success: true,
    gateway: stripeReady ? 'stripe' : (testReady ? 'stripe_test_harness' : 'none'),
    configured: stripeReady,
    webhookConfigured: Boolean(process.env.STRIPE_WEBHOOK_SECRET),
    testHarnessEnabled: testReady
  });
});

app.post('/api/payments/create-checkout-session', async (req, res) => {
  try {
    const planId = String(req.body?.planId || 'pro').toLowerCase().trim();
    const billingCycle = String(req.body?.billingCycle || 'monthly').toLowerCase() === 'annual' ? 'annual' : 'monthly';
    const plan = SUBSCRIPTION_PLANS.find(p => p.id === planId);
    if (!plan) return res.status(400).json({ success: false, message: `Unknown subscription plan: ${planId}` });

    const expectedAmount = billingCycle === 'annual' ? plan.priceAnnual : plan.priceMonthly;
    const expectedCents = Math.round(expectedAmount * 100);

    if (isStripeConfigured()) {
      const origin = String(req.headers.origin || req.body?.returnOrigin || `http://localhost:${PORT}`).replace(/\/$/, '');
      const stripeRes = await stripeHttpsRequest('POST', '/v1/checkout/sessions', {
        mode: 'payment',
        success_url: `${origin}/?checkout_session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${origin}/?checkout_cancelled=1`,
        'line_items[0][quantity]': '1',
        'line_items[0][price_data][currency]': 'usd',
        'line_items[0][price_data][unit_amount]': String(expectedCents),
        'line_items[0][price_data][product_data][name]': `Jackpotlo ${plan.name} (${billingCycle})`,
        'metadata[planId]': plan.id,
        'metadata[billingCycle]': billingCycle
      });
      if (stripeRes.statusCode >= 400 || !stripeRes.body?.id) {
        return res.status(502).json({
          success: false,
          code: 'PAYMENT_GATEWAY_ERROR',
          message: stripeRes.body?.error?.message || 'Failed to create Stripe Checkout session.'
        });
      }
      await upsertPaymentTransaction({
        paymentRef: stripeRes.body.id,
        provider: 'stripe',
        planId: plan.id,
        billingCycle,
        amountCents: expectedCents,
        currency: 'usd',
        paymentStatus: 'PENDING',
        consumed: false
      });
      return res.json({
        success: true,
        gateway: 'stripe',
        sessionId: stripeRes.body.id,
        checkoutUrl: stripeRes.body.url,
        amountCents: expectedCents
      });
    }

    if (isLocalTestPaymentEnabled()) {
      const sessionId = `cs_test_${Date.now()}_${crypto.randomBytes(6).toString('hex')}`;
      await upsertPaymentTransaction({
        paymentRef: sessionId,
        provider: 'stripe_test_harness',
        planId: plan.id,
        billingCycle,
        amountCents: expectedCents,
        currency: 'usd',
        paymentStatus: 'PENDING',
        consumed: false
      });
      return res.json({
        success: true,
        gateway: 'stripe_test_harness',
        sessionId,
        amountCents: expectedCents
      });
    }

    return res.status(503).json({
      success: false,
      code: 'PAYMENT_GATEWAY_NOT_CONFIGURED',
      gateway: 'none',
      message: 'Live payment gateway is not configured on this server (STRIPE_SECRET_KEY missing). Configure merchant credentials before charging customers.'
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// Trusted Payment Webhook (Stripe HMAC-SHA256 verified, idempotent event ledger)
app.post('/api/payments/webhook', async (req, res) => {
  const sigHeader = req.headers['stripe-signature'];
  const webhookSecret = isStripeConfigured()
    ? process.env.STRIPE_WEBHOOK_SECRET
    : (isLocalTestPaymentEnabled() ? getTestWebhookSecret() : null);

  if (!webhookSecret) {
    return res.status(503).json({ success: false, code: 'WEBHOOK_NOT_CONFIGURED', message: 'Stripe webhook secret is not configured.' });
  }
  const verified = verifyStripeWebhookSignature(req.rawBody || JSON.stringify(req.body || {}), sigHeader, webhookSecret);
  if (!verified) {
    return res.status(400).json({ success: false, code: 'INVALID_WEBHOOK_SIGNATURE', message: 'Invalid payment webhook signature.' });
  }

  const event = req.body || {};
  const obj = event?.data?.object || {};
  const paymentRef = obj.id || obj.payment_intent || '';
  if (!paymentRef) {
    return res.status(400).json({ success: false, message: 'Missing payment object ID in webhook event.' });
  }

  const existing = await getPaymentTransaction(paymentRef);
  if (existing && existing.providerEventId && event.id && existing.providerEventId === event.id) {
    return res.json({ received: true, duplicate: true, paymentRef });
  }

  let mappedStatus = 'PENDING';
  if (event.type === 'checkout.session.completed' && obj.payment_status === 'paid') mappedStatus = 'PAID';
  else if (event.type === 'payment_intent.succeeded' || obj.status === 'succeeded') mappedStatus = 'PAID';
  else if (event.type === 'checkout.session.expired' || obj.status === 'canceled') mappedStatus = 'CANCELLED';
  else if (event.type === 'payment_intent.payment_failed' || obj.payment_status === 'unpaid') mappedStatus = 'FAILED';

  await upsertPaymentTransaction({
    paymentRef,
    provider: isStripeConfigured() ? 'stripe' : 'stripe_test_harness',
    providerEventId: event.id || `evt_${Date.now()}`,
    planId: obj.metadata?.planId || existing?.planId || 'pro',
    billingCycle: obj.metadata?.billingCycle || existing?.billingCycle || 'monthly',
    amountCents: Number(obj.amount_total ?? obj.amount_received ?? obj.amount ?? existing?.amountCents ?? 0),
    currency: String(obj.currency || 'usd').toLowerCase(),
    paymentStatus: mappedStatus,
    consumed: existing?.consumed || false,
    rawPayload: { eventType: event.type, paymentStatus: obj.payment_status || obj.status }
  });

  // Lifetime license: provision the account even if the buyer closed the tab before returning
  if (mappedStatus === 'PAID' && (obj.metadata?.planId || existing?.planId) === 'lifetime') {
    try { await finalizeLifetimePurchase(paymentRef); } catch (e) { console.warn('License webhook provisioning warning:', e.message); }
  }

  res.json({ received: true, paymentRef, paymentStatus: mappedStatus });
});

async function verifyAndLockSubscriptionPayment({ paymentRef, plan, billingCycle }) {
  const expectedAmount = billingCycle === 'annual' ? plan.priceAnnual : plan.priceMonthly;
  const expectedCents = Math.round(expectedAmount * 100);
  const cleanRef = String(paymentRef || '').trim();

  if (!cleanRef) {
    return { ok: false, status: 402, code: 'PAYMENT_SESSION_REQUIRED', message: 'A server-verified payment session/reference is required.' };
  }

  // 1. Idempotency check in MySQL + memory ledger
  const existingTx = await getPaymentTransaction(cleanRef);
  if (existingTx && existingTx.consumed) {
    return {
      ok: false,
      status: 409,
      code: 'DUPLICATE_PAYMENT',
      message: `Payment reference "${cleanRef}" was already used to activate a store subscription.`
    };
  }

  // 2. Live Stripe API Verification when STRIPE_SECRET_KEY is configured
  if (isStripeConfigured()) {
    const endpoint = cleanRef.startsWith('pi_')
      ? `/v1/payment_intents/${encodeURIComponent(cleanRef)}`
      : `/v1/checkout/sessions/${encodeURIComponent(cleanRef)}`;
    const stripeRes = await stripeHttpsRequest('GET', endpoint);
    if (stripeRes.statusCode >= 400 || !stripeRes.body?.id) {
      return { ok: false, status: 402, code: 'PAYMENT_NOT_FOUND', message: 'Unable to verify payment with Stripe.' };
    }
    const obj = stripeRes.body;
    const isPaid = cleanRef.startsWith('pi_') ? obj.status === 'succeeded' : obj.payment_status === 'paid';
    const paidCents = Number(cleanRef.startsWith('pi_') ? (obj.amount_received ?? obj.amount) : obj.amount_total) || 0;
    const currency = String(obj.currency || 'usd').toLowerCase();

    if (!isPaid) {
      await upsertPaymentTransaction({
        paymentRef: cleanRef, provider: 'stripe', planId: plan.id, billingCycle,
        amountCents: paidCents, currency, paymentStatus: obj.status === 'canceled' ? 'CANCELLED' : 'FAILED', consumed: false
      });
      return { ok: false, status: 402, code: 'PAYMENT_NOT_COMPLETED', message: `Stripe reports payment is not paid (status: ${obj.payment_status || obj.status}).` };
    }
    if (currency !== 'usd' || paidCents !== expectedCents) {
      return {
        ok: false,
        status: 400,
        code: 'PAYMENT_AMOUNT_MISMATCH',
        message: `Payment amount (${paidCents} cents ${currency}) does not match selected plan "${plan.name}" (${expectedCents} cents usd).`
      };
    }
    await upsertPaymentTransaction({
      paymentRef: cleanRef, provider: 'stripe', planId: plan.id, billingCycle,
      amountCents: paidCents, currency, paymentStatus: 'PAID', consumed: false
    });
    return { ok: true, provider: 'stripe', paymentRef: cleanRef, amountPaid: expectedAmount, amountCents: paidCents };
  }

  // 3. Test-Harness Verification ONLY when explicitly enabled for automated audit testing
  if (isLocalTestPaymentEnabled()) {
    if (!existingTx) {
      return { ok: false, status: 402, code: 'PAYMENT_NOT_VERIFIED', message: 'No confirmed payment webhook/session found for this payment reference.' };
    }
    if (existingTx.paymentStatus !== 'PAID') {
      return { ok: false, status: 402, code: 'PAYMENT_NOT_COMPLETED', message: `Payment has status ${existingTx.paymentStatus} and cannot activate a subscription.` };
    }
    if (Number(existingTx.amountCents) !== expectedCents || String(existingTx.currency || 'usd').toLowerCase() !== 'usd') {
      return {
        ok: false,
        status: 400,
        code: 'PAYMENT_AMOUNT_MISMATCH',
        message: `Verified payment amount (${existingTx.amountCents} cents) does not match plan "${plan.name}" (${expectedCents} cents).`
      };
    }
    return { ok: true, provider: existingTx.provider || 'stripe_test_harness', paymentRef: cleanRef, amountPaid: expectedAmount, amountCents: expectedCents };
  }

  // 4. Fail Closed when no real payment gateway is configured
  return {
    ok: false,
    status: 503,
    code: 'PAYMENT_GATEWAY_NOT_CONFIGURED',
    message: 'Payment gateway is not configured on this server (STRIPE_SECRET_KEY missing). Subscriptions cannot be activated without server-verified payment.'
  };
}

// 14c-3. Public: Customer Subscription Checkout & Immediate Store Registration
app.post('/api/subscriptions/checkout-and-register', async (req, res) => {
  try {
    const b = req.body || {};
    const planId = String(b.planId || 'pro').toLowerCase().trim();
    const billingCycle = String(b.billingCycle || 'monthly').toLowerCase() === 'annual' ? 'annual' : 'monthly';
    const plan = SUBSCRIPTION_PLANS.find(p => p.id === planId);
    if (!plan) {
      return res.status(400).json({ success: false, message: `Unknown subscription plan: ${planId}` });
    }

    const storeName = String(b.storeName || b.name || '').trim();
    const applicantName = String(b.applicantName || b.ownerName || '').trim();
    const applicantEmail = String(b.applicantEmail || b.email || '').trim();
    const applicantPhone = String(b.applicantPhone || b.phone || '').trim();
    const businessTaxId = String(b.businessTaxId || b.taxId || '').trim();
    const lotteryRetailerId = String(b.lotteryRetailerId || b.retailerId || '').trim();
    const licenseExpiry = String(b.licenseExpiry || '').trim();
    const address = String(b.address || '').trim();
    const rawUsername = String(b.username || '').trim();
    const requestedPassword = String(b.password || b.desiredPassword || '').trim();
    const archivePassword = String(b.archivePassword || '').trim();
    const documentsUrl = String(b.documentsUrl || b.licenseUrl || '').trim();
    const applicantNotes = String(b.notes || b.applicantNotes || '').trim();
    const paymentMethodLabel = String(b.paymentMethodLabel || 'Card •••• 4242').trim();
    const chosenState = resolveLotteryStateInput(getAdminState(), b.lotteryState || b.state || b.lotteryJurisdiction, { publicSignUp: true });
    if (chosenState.error) {
      return res.status(400).json({
        success: false,
        field: 'lotteryState',
        code: 'STATE_REQUIRED',
        message: 'Please choose a valid active lottery state for your store.'
      });
    }
    const lotteryJurisdiction = chosenState.entry.barcodeRule;
    const lotteryState = chosenState.entry.code;

    if (!storeName || !applicantName || !applicantEmail || !applicantPhone || !address) {
      return res.status(400).json({
        success: false,
        message: 'Store Name, Owner Name, Email, Phone Number, and Physical Address are required.'
      });
    }
    if (!requestedPassword || requestedPassword.length < 4) {
      return res.status(400).json({
        success: false,
        message: 'Please create a store login password (minimum 4 characters).'
      });
    }

    const paymentRefInput = String(b.paymentSessionId || b.paymentRef || '').trim();
    const paymentVerification = await verifyAndLockSubscriptionPayment({
      paymentRef: paymentRefInput,
      plan,
      billingCycle
    });
    if (!paymentVerification.ok) {
      return res.status(paymentVerification.status).json({
        success: false,
        code: paymentVerification.code,
        message: paymentVerification.message
      });
    }
    const paymentRef = paymentVerification.paymentRef;

    const st = getAdminState();
    const normEmail = applicantEmail.toLowerCase().trim();
    const slugBase = (rawUsername || applicantEmail.split('@')[0] || storeName)
      .toLowerCase()
      .replace(/[^a-z0-9_]/g, '_')
      .replace(/^_+|_+$/g, '') || 'owner';
    const ownerUser = slugBase;

    const duplicateUser = (st.storeUsers || []).find(u =>
      (u.normalizedEmail && u.normalizedEmail === normEmail) ||
      (u.email && u.email.toLowerCase().trim() === normEmail) ||
      (rawUsername && u.username && u.username.toLowerCase().trim() === ownerUser)
    );
    if (duplicateUser) {
      return res.status(409).json({
        success: false,
        message: 'An account with this email or Login ID already exists. Please sign in or choose another Login ID.'
      });
    }

    const nowIso = new Date().toISOString();
    const storeSlug = storeName.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 24) || 'store';
    const storeId = `store_${storeSlug}_${String(Date.now()).slice(-5)}`;
    const appId = `app_${Date.now()}_${Math.floor(100 + Math.random() * 900)}`;

    const rawUploads = Array.isArray(b.licenseFiles) ? b.licenseFiles : [];
    const licenseFiles = saveLicenseAttachments(appId, rawUploads);
    if (rawUploads.length > 0 && licenseFiles.length === 0) {
      return res.status(400).json({
        success: false,
        message: 'Uploaded files must be supported document/image/archive formats and under 15 MB each.'
      });
    }

    const docLabels = licenseFiles.map(f => f.relativePath || f.name);
    if (documentsUrl && /^https?:\/\//i.test(documentsUrl)) docLabels.push(documentsUrl);

    const amountPaid = paymentVerification.amountPaid;
    const subscriptionInfo = {
      planId: plan.id,
      planName: plan.name,
      billingCycle,
      amountPaid,
      amountCents: paymentVerification.amountCents,
      currency: 'USD',
      provider: paymentVerification.provider,
      paymentRef,
      paymentMethodLabel,
      status: 'ACTIVE',
      paidAt: nowIso
    };

    const passwordHash = hashPassword(requestedPassword);
    const userId = `usr_${Date.now()}`;

    const newStore = {
      storeId,
      storeName,
      ownerName: applicantName,
      ownerUsername: ownerUser,
      ownerEmail: applicantEmail,
      retailerNumber: lotteryRetailerId || 'PENDING-VERIFY',
      taxId: businessTaxId,
      licenseExpiry,
      address,
      phone: applicantPhone,
      totalBoxes: 65,
      subscriptionStatus: 'ACTIVE',
      documentStatus: 'PENDING_REVIEW',
      retailerAuthStatus: 'PENDING_VERIFICATION',
      softwareAccessStatus: 'ACTIVE',
      authorizationStatus: 'APPROVED',
      operationalStatus: 'ACTIVE',
      lotteryJurisdiction,
      lotteryState,
      subscription: subscriptionInfo,
      tokenVersion: 1,
      suspensionReason: '',
      suspendedAt: null,
      suspendedBy: null,
      reapprovedAt: null,
      reapprovedBy: null,
      suspensionHistory: [],
      createdAt: nowIso,
      updatedAt: nowIso
    };
    normalizeStoreStatuses(newStore);
    st.stores.push(newStore);

    if (!Array.isArray(st.storeUsers)) st.storeUsers = [];
    st.storeUsers.push({
      id: userId,
      storeId,
      username: ownerUser,
      email: applicantEmail,
      normalizedEmail: normEmail,
      passwordHash,
      fullName: applicantName,
      role: 'Owner',
      accountStatus: 'APPROVED',
      isActive: true,
      tourSeen: false,
      createdAt: nowIso
    });

    const newApp = {
      id: appId,
      storeId,
      storeName,
      lotteryJurisdiction,
      lotteryState,
      applicantName,
      ownerUsername: ownerUser,
      applicantEmail,
      applicantPhone,
      businessTaxId,
      lotteryRetailerId,
      licenseExpiry,
      address,
      documentsUrl: /^https?:\/\//i.test(documentsUrl) ? documentsUrl : '',
      applicantNotes,
      archivePassword,
      licenseFiles,
      documents: docLabels,
      subscription: subscriptionInfo,
      documentStatus: 'PENDING_REVIEW',
      retailerAuthStatus: 'PENDING_VERIFICATION',
      status: 'PENDING',
      adminNotes: '',
      reviewedBy: null,
      reviewedAt: null,
      reviewHistory: [],
      resubmissionCount: 0,
      createdAt: nowIso
    };
    st.applications.unshift(newApp);

    // Ensure clean isolated POS workspace exists immediately
    const cleanState = buildCleanStorePosState({
      storeId,
      storeName,
      address,
      retailerNumber: newStore.retailerNumber,
      ownerName: applicantName,
      ownerEmail: applicantEmail,
      totalBoxes: newStore.totalBoxes,
      lotteryJurisdiction: newStore.lotteryJurisdiction,
      lotteryState: newStore.lotteryState
    });
    ensureStorePosStateFile({
      storeId,
      storeName,
      address,
      retailerNumber: newStore.retailerNumber,
      ownerName: applicantName,
      ownerEmail: applicantEmail,
      totalBoxes: newStore.totalBoxes,
      lotteryJurisdiction: newStore.lotteryJurisdiction,
      lotteryState: newStore.lotteryState
    });

    // Consume verified payment reference atomically so duplicate callbacks cannot create duplicate subscriptions
    await upsertPaymentTransaction({
      paymentRef,
      provider: paymentVerification.provider,
      storeId,
      planId: plan.id,
      billingCycle,
      amountCents: paymentVerification.amountCents,
      currency: 'usd',
      paymentStatus: 'PAID',
      consumed: true,
      consumedAt: nowIso
    });

    await persistStoreComplianceToMySQL(newStore);
    if (isDbConnected && pool) {
      try {
        await pool.query(
          `INSERT INTO store_applications (
            store_id, store_name, applicant_name, owner_username, applicant_email, applicant_phone,
            business_tax_id, lottery_retailer_id, license_expiry, address, documents_url, applicant_notes,
            documents, license_files_json, subscription_json, document_status, retailer_auth_status, status, app_id
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING_REVIEW', 'PENDING_VERIFICATION', 'PENDING', ?)`,
          [
            storeId, storeName, applicantName, ownerUser, applicantEmail, applicantPhone,
            businessTaxId, lotteryRetailerId, licenseExpiry, address, newApp.documentsUrl, applicantNotes,
            JSON.stringify(docLabels), JSON.stringify(licenseFiles), JSON.stringify(subscriptionInfo), appId
          ]
        );
        await pool.query(
          `INSERT IGNORE INTO store_pos_state (store_id, state_data) VALUES (?, ?)`,
          [storeId, JSON.stringify(cleanState)]
        );
        await pool.query(
          `INSERT INTO store_users (id, store_id, username, email, normalized_email, password_hash, full_name, role, account_status, is_active, approved_by, approved_at, tour_seen)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'Owner', 'APPROVED', 1, 'SUBSCRIPTION_SELF_SERVICE', CURRENT_TIMESTAMP, 0)`,
          [userId, storeId, ownerUser, applicantEmail, normEmail, passwordHash, applicantName]
        );
      } catch (dbErr) {
        console.warn('MySQL subscription provisioning warning:', dbErr.message);
      }
    }

    // Record required audit trail events (no plaintext password!)
    recordAuditEvent(st, {
      adminUsername: ownerUser,
      actorRole: 'CUSTOMER',
      actionType: 'SUBSCRIPTION_PAYMENT_COMPLETED',
      targetEntity: 'stores',
      targetId: storeId,
      storeId,
      details: { planId: plan.id, planName: plan.name, billingCycle, amountPaid, paymentRef, paymentMethodLabel }
    });
    recordAuditEvent(st, {
      adminUsername: ownerUser,
      actorRole: 'CUSTOMER',
      actionType: 'STORE_ACCOUNT_CREATED',
      targetEntity: 'stores',
      targetId: storeId,
      storeId,
      details: { storeName, username: ownerUser, email: applicantEmail, retailerNumber: newStore.retailerNumber, immediateSoftwareAccess: 'ACTIVE' }
    });
    recordAuditEvent(st, {
      adminUsername: ownerUser,
      actorRole: 'CUSTOMER',
      actionType: 'DOCUMENTS_SUBMITTED',
      targetEntity: 'store_applications',
      targetId: appId,
      storeId,
      details: { storeId, fileCount: licenseFiles.length, retailerNumber: lotteryRetailerId || null }
    });

    // Issue immediate live session JWT
    const token = generateJWT({
      sub: userId,
      userId,
      storeId,
      username: ownerUser,
      email: applicantEmail,
      role: 'Owner',
      isAdmin: false,
      mode: 'STORE',
      tokenVersion: 1
    }, 86400);

    const storeSession = {
      token,
      userId,
      storeId,
      username: ownerUser,
      email: applicantEmail,
      role: 'Owner',
      tokenVersion: 1,
      createdAt: nowIso,
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString()
    };
    activeStoreSessions.set(token, storeSession);
    if (!Array.isArray(st.storeSessions)) st.storeSessions = [];
    st.storeSessions.push(storeSession);

    saveAdminState(st);

    const statuses = {
      subscriptionStatus: newStore.subscriptionStatus,
      documentStatus: newStore.documentStatus,
      retailerAuthStatus: newStore.retailerAuthStatus,
      softwareAccessStatus: newStore.softwareAccessStatus,
      canSellLottery: false
    };

    res.status(201).json({
      success: true,
      message: `Subscription activated (${plan.name}) and store "${storeName}" is ready for immediate software access. Lottery selling unlocks once official retailer authorization is verified.`,
      token,
      mode: 'STORE',
      isAdmin: false,
      storeId,
      storeName,
      storeAddress: address,
      retailerNumber: newStore.retailerNumber,
      totalBoxes: newStore.totalBoxes,
      lotteryJurisdiction,
      lotteryState,
      lotteryFormat: {
        code: chosenState.entry.code,
        name: chosenState.entry.name,
        bookDigits: chosenState.entry.bookDigits,
        barcodeRule: chosenState.entry.barcodeRule
      },
      subscription: subscriptionInfo,
      statuses,
      application: sanitizeApplicationForAdmin(newApp),
      user: {
        id: userId,
        username: ownerUser,
        name: applicantName,
        email: applicantEmail,
        role: 'Owner',
        isStoreOwner: true,
        storeId,
        storeName,
        storeAddress: address,
        retailerNumber: newStore.retailerNumber,
        lotteryJurisdiction,
        lotteryState,
        ...statuses
      }
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// 14c-3b. Public: LottoTrack Pro one-time purchase ($699 lifetime license)
// Flow: /start (validate + hold hashed signup, open checkout) -> pay -> /complete (verify payment,
// create store + owner + auto-generated license, issue session). No admin review is required.
const LIFETIME_LICENSE = { id: 'lifetime', name: 'LottoTrack Pro Lifetime License', price: 699, amountCents: 69900, defaultBoxes: 65, maxBoxes: 100 };
const PENDING_SIGNUP_TTL_MS = 24 * 60 * 60 * 1000;

function generateLicenseKey(userId) {
  const hex = crypto.createHmac('sha256', JWT_SECRET).update(`ltp-license:${userId}`).digest('hex').toUpperCase();
  return `LTP-${hex.slice(0, 4)}-${hex.slice(4, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}`;
}

function storeEmailTaken(st, normEmail) {
  return (st.storeUsers || []).some(u =>
    (u.normalizedEmail && u.normalizedEmail === normEmail) ||
    (u.email && String(u.email).toLowerCase().trim() === normEmail)
  );
}

function isPolarConfigured() {
  return Boolean(process.env.POLAR_ACCESS_TOKEN && process.env.POLAR_PRODUCT_ID);
}

async function polarRequest(method, apiPath, body) {
  const base = process.env.POLAR_SERVER === 'sandbox' ? 'https://sandbox-api.polar.sh' : 'https://api.polar.sh';
  const resp = await fetch(`${base}${apiPath}`, {
    method,
    headers: { Authorization: `Bearer ${process.env.POLAR_ACCESS_TOKEN}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined
  });
  return { statusCode: resp.status, body: await resp.json().catch(() => ({})) };
}

function getPurchaseGateway() {
  if (isPolarConfigured()) return 'polar';
  if (isStripeConfigured()) return 'stripe';
  if (isLocalTestPaymentEnabled()) return 'test';
  return 'none';
}

app.get('/api/purchase/config', (req, res) => {
  res.json({ success: true, price: LIFETIME_LICENSE.price, currency: 'USD', gateway: getPurchaseGateway() });
});

app.post('/api/purchase/start', async (req, res) => {
  try {
    const storeName = String(req.body?.storeName || '').trim();
    const email = String(req.body?.email || '').trim();
    const password = String(req.body?.password || '');
    const normEmail = email.toLowerCase();

    if (storeName.length < 2 || storeName.length > 80) {
      return res.status(400).json({ success: false, field: 'storeName', message: 'Enter your store name.' });
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ success: false, field: 'email', message: 'Enter a valid email address.' });
    }
    if (password.length < 8) {
      return res.status(400).json({ success: false, field: 'password', message: 'Password must be at least 8 characters.' });
    }
    const chosenState = resolveLotteryStateInput(getAdminState(), req.body?.lotteryState, { publicSignUp: true });
    if (chosenState.error) {
      return res.status(400).json({ success: false, field: 'lotteryState', message: 'Choose the state your store sells lottery in.' });
    }
    if (storeEmailTaken(getAdminState(), normEmail)) {
      return res.status(409).json({ success: false, field: 'email', message: 'An account with this email already exists. Sign in instead.' });
    }

    const gateway = getPurchaseGateway();
    if (gateway === 'none') {
      return res.status(503).json({
        success: false,
        code: 'PAYMENT_GATEWAY_NOT_CONFIGURED',
        message: 'Payments are not set up on this server yet. Set POLAR_ACCESS_TOKEN + POLAR_PRODUCT_ID (or ALLOW_LOCAL_TEST_PAYMENT=true for local testing).'
      });
    }

    let paymentRef = '';
    let checkoutUrl = null;
    if (gateway === 'polar') {
      const origin = String(req.headers.origin || `http://localhost:${PORT}`).replace(/\/$/, '');
      const polarRes = await polarRequest('POST', '/v1/checkouts/', {
        products: [process.env.POLAR_PRODUCT_ID],
        customer_email: email,
        success_url: `${origin}/signup?checkout_id={CHECKOUT_ID}`,
        return_url: `${origin}/signup?checkout_cancelled=1`,
        metadata: { planId: LIFETIME_LICENSE.id, storeName }
      });
      if (polarRes.statusCode === 422 && JSON.stringify(polarRes.body?.detail || '').includes('customer_email')) {
        return res.status(400).json({ success: false, field: 'email', message: 'Enter a real email address you can receive mail at.' });
      }
      if (polarRes.statusCode >= 400 || !polarRes.body?.id || !polarRes.body?.url) {
        console.warn('Polar checkout error:', polarRes.statusCode, JSON.stringify(polarRes.body).slice(0, 500));
        return res.status(502).json({ success: false, code: 'PAYMENT_GATEWAY_ERROR', message: 'Could not start checkout. Please try again.' });
      }
      paymentRef = polarRes.body.id;
      checkoutUrl = polarRes.body.url;
    } else if (gateway === 'stripe') {
      const origin = String(req.headers.origin || `http://localhost:${PORT}`).replace(/\/$/, '');
      const stripeRes = await stripeHttpsRequest('POST', '/v1/checkout/sessions', {
        mode: 'payment',
        customer_email: email,
        success_url: `${origin}/signup?checkout_session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${origin}/signup?checkout_cancelled=1`,
        'line_items[0][quantity]': '1',
        'line_items[0][price_data][currency]': 'usd',
        'line_items[0][price_data][unit_amount]': String(LIFETIME_LICENSE.amountCents),
        'line_items[0][price_data][product_data][name]': LIFETIME_LICENSE.name,
        'metadata[planId]': LIFETIME_LICENSE.id,
        'metadata[billingCycle]': 'one_time'
      });
      if (stripeRes.statusCode >= 400 || !stripeRes.body?.id) {
        return res.status(502).json({ success: false, code: 'PAYMENT_GATEWAY_ERROR', message: stripeRes.body?.error?.message || 'Could not start checkout.' });
      }
      paymentRef = stripeRes.body.id;
      checkoutUrl = stripeRes.body.url;
    } else {
      paymentRef = `cs_test_${Date.now()}_${crypto.randomBytes(6).toString('hex')}`;
    }

    await upsertPaymentTransaction({
      paymentRef,
      provider: gateway === 'test' ? 'stripe_test_harness' : gateway,
      planId: LIFETIME_LICENSE.id,
      billingCycle: 'one_time',
      amountCents: LIFETIME_LICENSE.amountCents,
      currency: 'usd',
      paymentStatus: 'PENDING',
      consumed: false
    });

    // Hold the signup server-side (hashed password only) until payment is verified
    const st = getAdminState();
    const cutoff = Date.now() - PENDING_SIGNUP_TTL_MS;
    st.pendingSignups = (st.pendingSignups || []).filter(p => new Date(p.createdAt).getTime() > cutoff);
    st.pendingSignups.push({ paymentRef, storeName, email, normalizedEmail: normEmail, passwordHash: hashPassword(password), lotteryState: chosenState.entry.code, createdAt: new Date().toISOString() });
    saveAdminState(st);

    res.json({ success: true, gateway, paymentRef, checkoutUrl, amountCents: LIFETIME_LICENSE.amountCents });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// Local test mode only: stands in for the card processor. Never available when a real gateway is configured.
app.post('/api/purchase/test-confirm', async (req, res) => {
  if (getPurchaseGateway() !== 'test') {
    return res.status(404).json({ success: false, message: 'Not available.' });
  }
  const paymentRef = String(req.body?.paymentRef || '').trim();
  const tx = await getPaymentTransaction(paymentRef);
  if (!tx || tx.planId !== LIFETIME_LICENSE.id) {
    return res.status(404).json({ success: false, message: 'Checkout session not found.' });
  }
  if (!tx.consumed) {
    await upsertPaymentTransaction({ ...tx, paymentStatus: 'PAID', providerEventId: `evt_test_${Date.now()}` });
  }
  res.json({ success: true, paymentRef });
});

async function verifyLifetimePayment(paymentRef) {
  if (isPolarConfigured()) {
    const polarRes = await polarRequest('GET', `/v1/checkouts/${encodeURIComponent(paymentRef)}`);
    const obj = polarRes.body || {};
    if (polarRes.statusCode >= 400 || !obj.id) return { ok: false, status: 402, message: 'Could not verify the payment.' };
    if (obj.status !== 'succeeded') return { ok: false, status: 402, message: 'Payment has not completed yet.' };
    // Check the product and its list price (`amount` is before discounts, so owner-issued discount codes still activate)
    if (obj.product_id !== process.env.POLAR_PRODUCT_ID || String(obj.currency).toLowerCase() !== 'usd' || Number(obj.amount) !== LIFETIME_LICENSE.amountCents) {
      return { ok: false, status: 400, message: 'Payment does not match the LottoTrack Pro license.' };
    }
    return { ok: true, provider: 'polar' };
  }
  if (isStripeConfigured()) {
    const stripeRes = await stripeHttpsRequest('GET', `/v1/checkout/sessions/${encodeURIComponent(paymentRef)}`);
    const obj = stripeRes.body || {};
    if (stripeRes.statusCode >= 400 || !obj.id) return { ok: false, status: 402, message: 'Could not verify the payment.' };
    if (obj.payment_status !== 'paid') return { ok: false, status: 402, message: 'Payment has not completed yet.' };
    if (String(obj.currency).toLowerCase() !== 'usd' || Number(obj.amount_total) !== LIFETIME_LICENSE.amountCents) {
      return { ok: false, status: 400, message: 'Payment amount does not match the license price.' };
    }
    return { ok: true, provider: 'stripe' };
  }
  const tx = await getPaymentTransaction(paymentRef);
  if (!tx || tx.paymentStatus !== 'PAID') return { ok: false, status: 402, message: 'Payment has not completed yet.' };
  if (Number(tx.amountCents) !== LIFETIME_LICENSE.amountCents) return { ok: false, status: 400, message: 'Payment amount does not match the license price.' };
  return { ok: true, provider: tx.provider || 'stripe_test_harness' };
}

async function finalizeLifetimePurchase(paymentRef) {
  const ref = String(paymentRef || '').trim();
  if (!ref) return { ok: false, status: 400, message: 'Missing checkout session.' };

  const existingTx = await getPaymentTransaction(ref);
  if (existingTx?.consumed) return { ok: true, alreadyActivated: true };

  const verification = await verifyLifetimePayment(ref);
  if (!verification.ok) return verification;

  // Synchronous section: claim the pending signup and create the account before any await (no double provisioning)
  const st = getAdminState();
  const pendingIdx = (st.pendingSignups || []).findIndex(p => p.paymentRef === ref);
  if (pendingIdx < 0) return { ok: true, alreadyActivated: true };
  const pending = st.pendingSignups[pendingIdx];
  // No default state: a store is only created with the state that was chosen (owner, 30 Dec 2026)
  const stateEntry = getLotteryStates(st).find(s => s.code === String(pending.lotteryState || '').trim().toUpperCase());
  if (!stateEntry) return { ok: false, status: 400, message: 'Choose the state your store sells lottery in.' };
  st.pendingSignups.splice(pendingIdx, 1);
  if (storeEmailTaken(st, pending.normalizedEmail)) {
    saveAdminState(st);
    return { ok: false, status: 409, message: 'An account with this email already exists. Sign in instead, or contact support for a refund.' };
  }

  const nowIso = new Date().toISOString();
  const { storeName, email, normalizedEmail, passwordHash } = pending;
  const takenNames = new Set((st.storeUsers || []).map(u => String(u.username || '').toLowerCase()));
  const baseUser = email.split('@')[0].toLowerCase().replace(/[^a-z0-9_]/g, '_').replace(/^_+|_+$/g, '') || 'owner';
  let username = baseUser;
  for (let n = 2; takenNames.has(username); n++) username = `${baseUser}_${n}`;
  const storeSlug = storeName.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 24) || 'store';
  const storeId = `store_${storeSlug}_${String(Date.now()).slice(-5)}`;
  const userId = `usr_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
  const license = {
    key: generateLicenseKey(userId),
    userId,
    type: 'LIFETIME',
    status: 'ACTIVE',
    issuedAt: nowIso,
    paymentRef: ref
  };
  const subscriptionInfo = {
    planId: LIFETIME_LICENSE.id,
    planName: LIFETIME_LICENSE.name,
    billingCycle: 'one_time',
    amountPaid: LIFETIME_LICENSE.price,
    amountCents: LIFETIME_LICENSE.amountCents,
    currency: 'USD',
    provider: verification.provider,
    paymentRef: ref,
    status: 'ACTIVE',
    paidAt: nowIso
  };

  const newStore = {
    storeId,
    storeName,
    ownerName: storeName,
    ownerUsername: username,
    ownerEmail: email,
    retailerNumber: '',
    address: '',
    phone: '',
    totalBoxes: LIFETIME_LICENSE.defaultBoxes,
    subscriptionStatus: 'ACTIVE',
    documentStatus: 'APPROVED',
    retailerAuthStatus: 'VALID',
    softwareAccessStatus: 'ACTIVE',
    lotteryJurisdiction: stateEntry.barcodeRule,
    lotteryState: stateEntry.code,
    subscription: subscriptionInfo,
    license,
    tokenVersion: 1,
    suspensionReason: '',
    suspensionHistory: [],
    createdAt: nowIso,
    updatedAt: nowIso
  };
  normalizeStoreStatuses(newStore);
  st.stores.push(newStore);
  if (!Array.isArray(st.storeUsers)) st.storeUsers = [];
  st.storeUsers.push({
    id: userId,
    storeId,
    username,
    email,
    normalizedEmail,
    passwordHash,
    fullName: storeName,
    role: 'Owner',
    accountStatus: 'APPROVED',
    isActive: true,
    tourSeen: false,
    licenseKey: license.key,
    createdAt: nowIso
  });
  recordAuditEvent(st, {
    adminUsername: username,
    actorRole: 'CUSTOMER',
    actionType: 'LICENSE_PURCHASED',
    targetEntity: 'stores',
    targetId: storeId,
    storeId,
    details: { storeName, email, licenseKey: license.key, amountPaid: LIFETIME_LICENSE.price, paymentRef: ref }
  });

  const token = generateJWT({ sub: userId, userId, storeId, username, email, role: 'Owner', isAdmin: false, mode: 'STORE', tokenVersion: 1 }, 86400);
  const storeSession = {
    token, userId, storeId, username, email, role: 'Owner', tokenVersion: 1,
    createdAt: nowIso, expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString()
  };
  activeStoreSessions.set(token, storeSession);
  if (!Array.isArray(st.storeSessions)) st.storeSessions = [];
  st.storeSessions.push(storeSession);
  saveAdminState(st);

  ensureStorePosStateFile({
    storeId,
    storeName,
    ownerName: storeName,
    ownerEmail: email,
    totalBoxes: newStore.totalBoxes,
    lotteryJurisdiction: stateEntry.barcodeRule,
    lotteryState: stateEntry.code
  });
  await upsertPaymentTransaction({
    paymentRef: ref, provider: verification.provider, storeId, planId: LIFETIME_LICENSE.id, billingCycle: 'one_time',
    amountCents: LIFETIME_LICENSE.amountCents, currency: 'usd', paymentStatus: 'PAID', consumed: true, consumedAt: nowIso
  });
  await persistStoreComplianceToMySQL(newStore);
  if (isDbConnected && pool) {
    try {
      await pool.query('UPDATE stores SET lottery_jurisdiction = ?, lottery_state = ? WHERE store_id = ?', [stateEntry.barcodeRule, stateEntry.code, storeId]);
      await pool.query(
        `INSERT IGNORE INTO store_pos_state (store_id, state_data) VALUES (?, ?)`,
        [storeId, JSON.stringify(buildCleanStorePosState({ storeId, storeName, ownerName: storeName, ownerEmail: email, totalBoxes: newStore.totalBoxes, lotteryJurisdiction: stateEntry.barcodeRule, lotteryState: stateEntry.code }))]
      );
      await pool.query(
        `INSERT INTO store_users (id, store_id, username, email, normalized_email, password_hash, full_name, role, account_status, is_active, approved_by, approved_at, tour_seen)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'Owner', 'APPROVED', 1, 'LICENSE_PURCHASE', CURRENT_TIMESTAMP, 0)`,
        [userId, storeId, username, email, normalizedEmail, passwordHash, storeName]
      );
    } catch (dbErr) {
      console.warn('MySQL license provisioning warning:', dbErr.message);
    }
  }

  const statuses = {
    subscriptionStatus: newStore.subscriptionStatus,
    documentStatus: newStore.documentStatus,
    retailerAuthStatus: newStore.retailerAuthStatus,
    softwareAccessStatus: newStore.softwareAccessStatus,
    canSellLottery: newStore.canSellLottery
  };
  sendWelcomeEmail({ email, storeName, licenseKey: license.key }).catch(e => console.warn('Welcome email warning:', e.message));

  return {
    ok: true,
    data: {
      success: true,
      token,
      mode: 'STORE',
      isAdmin: false,
      storeId,
      storeName,
      totalBoxes: newStore.totalBoxes,
      licenseKey: license.key,
      lotteryJurisdiction: stateEntry.barcodeRule,
      lotteryState: stateEntry.code,
      lotteryFormat: { code: stateEntry.code, name: stateEntry.name, bookDigits: stateEntry.bookDigits, barcodeRule: stateEntry.barcodeRule },
      statuses,
      user: { id: userId, username, name: storeName, email, role: 'Owner', isStoreOwner: true, storeId, storeName, lotteryJurisdiction: stateEntry.barcodeRule, lotteryState: stateEntry.code, ...statuses }
    }
  };
}

app.post('/api/purchase/complete', async (req, res) => {
  try {
    const result = await finalizeLifetimePurchase(req.body?.paymentRef || req.body?.checkoutSessionId);
    if (!result.ok) return res.status(result.status || 400).json({ success: false, message: result.message });
    if (result.alreadyActivated) {
      return res.json({ success: true, alreadyActivated: true, message: 'Your license is already active. Sign in to continue.' });
    }
    res.status(201).json(result.data);
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// 14c-3c. Transactional email (Brevo) + password reset
// Links always use PUBLIC_SITE_URL, never the request's Origin header (a forged Origin would send reset tokens to another site).
const PUBLIC_SITE_URL = String(process.env.PUBLIC_SITE_URL || 'http://localhost:5173').replace(/\/$/, '');
const RESET_TOKEN_TTL_MS = 30 * 60 * 1000;
const RESET_RESEND_COOLDOWN_MS = 60 * 1000;

const escapeHtml = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

async function sendEmail({ to, subject, html }) {
  const res = await sendMail({ to, subject, html });
  if (!res.ok && !res.notConfigured) {
    console.warn('Email send error:', res.error);
  }
  return Boolean(res.ok);
}

// Persistent report email outbox (MySQL report_email_outbox + atomic JSON fallback in DATA_DIR)
const EMAIL_OUTBOX_FILE = path.join(DATA_DIR, 'report_email_outbox.json');
const EMAIL_RETRY_DELAYS_MS = [60_000, 5 * 60_000, 30 * 60_000, 2 * 60 * 60_000];
const MAX_EMAIL_ATTEMPTS = EMAIL_RETRY_DELAYS_MS.length + 1;
let _outboxWorkerTimer = null;
let _outboxProcessing = false;
let _outboxPendingKick = false;
let _warnedOutboxTableMissing = false;
const EMAIL_CLAIM_MS = 10 * 60_000;
const STUCK_EMAIL_MAX_AGE_MS = 24 * 60 * 60_000;
// Emails already sent whose "SENT" could not be saved yet: they are marked again, never sent again
const _sentNotSaved = new Map();

function toMySqlDateTime(ms) {
  return new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
}

function readJsonOutbox() {
  try {
    if (!fs.existsSync(EMAIL_OUTBOX_FILE)) return [];
    const parsed = JSON.parse(fs.readFileSync(EMAIL_OUTBOX_FILE, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    console.warn('Email outbox JSON read warning:', err.message);
    return [];
  }
}

function writeJsonOutbox(rows) {
  writeJsonFileAtomic(EMAIL_OUTBOX_FILE, JSON.stringify(rows, null, 2));
}

function isStoreEmailAutoSendEnabled(posState, email) {
  const clean = String(email || '').trim().toLowerCase();
  if (!clean) return false;
  const map = posState?.settingsReportEmailAutoSend;
  if (!map || typeof map !== 'object' || Array.isArray(map)) return true;
  for (const [k, v] of Object.entries(map)) {
    if (String(k || '').trim().toLowerCase() === clean) return v !== false;
  }
  return true;
}

function getConfiguredStoreReportEmails(posState = null, storeRec = null, sid = storeRec?.storeId || posState?.storeId) {
  const raw = [];
  // The Settings list is authoritative once it has an email, or once the owner removed the last one
  if (Array.isArray(posState?.settingsReportEmails) && (posState.settingsReportEmails.length > 0 || posState.settingsReportEmailsCleared)) {
    raw.push(...posState.settingsReportEmails);
  } else if (Array.isArray(posState?.settingsReportEmails)) {
    // Empty list, never cleared: the store's own old email. settings.targetEmails can hold another store's address, so it is not used
    const own = storeRec?.reportEmail || '';
    const isOtherStores = (email) => {
      const mail = String(email).trim().toLowerCase();
      return (sid !== 'store_amigo' && mail === 'amigofoodmart2300@gmail.com') ||
        (getAdminState()?.stores || []).some(s => s && s.storeId !== sid && [s.reportEmail, s.ownerEmail].some(e => String(e || '').trim().toLowerCase() === mail));
    };
    const old = posState.reportEmail || own;
    if (old && (old === own || !isOtherStores(old))) raw.push(old);
  } else if (posState?.reportEmail) {
    raw.push(posState.reportEmail);
  } else if (posState?.settings?.targetEmails) {
    raw.push(posState.settings.targetEmails);
  } else if (storeRec?.reportEmail) {
    raw.push(storeRec.reportEmail);
  }
  return normalizeRecipients(raw, MAX_REPORT_RECIPIENTS).valid;
}

function resolveReportRecipients(storeId, posState = null, storeRec = null, options = {}) {
  const includeDisabledAutoSend = Boolean(options?.includeDisabledAutoSend);
  const st = getAdminState();
  const sRec = storeRec || (st?.stores || []).find(s => s.storeId === storeId) || null;
  if (isTestStoreRecord(sRec, storeId)) {
    return process.env.OWNER_REPORT_COPY_EMAIL
      ? normalizeRecipients([process.env.OWNER_REPORT_COPY_EMAIL], MAX_REPORT_RECIPIENTS).valid
      : [];
  }
  const storeCandidates = getConfiguredStoreReportEmails(posState, sRec, storeId);
  const filteredStore = includeDisabledAutoSend
    ? storeCandidates
    : storeCandidates.filter(email => isStoreEmailAutoSendEnabled(posState, email));
  const out = [...filteredStore];
  if (process.env.OWNER_REPORT_COPY_EMAIL) {
    const copyList = normalizeRecipients([process.env.OWNER_REPORT_COPY_EMAIL], 1).valid;
    for (const c of copyList) {
      if (!out.includes(c)) out.push(c);
    }
  }
  return out;
}

function formatBalanceLabel(overShort) {
  const val = Number(overShort) || 0;
  if (Math.abs(val) < 0.005) return 'Balanced';
  return val > 0 ? `Over $${val.toFixed(2)}` : `Short $${Math.abs(val).toFixed(2)}`;
}

function formatTimeShort(ts) {
  if (!ts) return '—';
  const d = new Date(ts);
  if (isNaN(d.getTime())) return String(ts);
  return d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: STORE_TIME_ZONE });
}

function buildReportEmailMessage({
  storeName,
  reportType,
  reportDate,
  shiftNumber,
  startedAt,
  endedAt,
  cashier,
  rows = [],
  salesByDay = null,
  totalLotterySales = 0,
  expectedCash = 0,
  overShort = 0,
  isCorrection = false,
  correctionReason = ''
}) {
  const sName = String(storeName || 'Store').trim();
  const dStr = formatLocalBusinessDate(reportDate);
  const balanceLabel = formatBalanceLabel(overShort);
  const baseSubject = reportType === 'SHIFT'
    ? `Shift Report - ${sName} - ${dStr} - Shift #${parseIntSafe(shiftNumber, 1)} - ${balanceLabel}`
    : `Day Report - ${sName} - ${dStr}`;
  const subject = isCorrection ? `CORRECTED: ${baseSubject}` : baseSubject;

  const rowHtml = rows.length > 0
    ? rows.map(r => {
      const boxLbl = r.isFullBookSale || r.boxNumber === null || r.boxNumber === undefined || r.boxNumber === '' ? '—' : String(r.boxNumber);
      const gLbl = `${r.gameNumber ? `#${r.gameNumber} · ` : ''}${r.gameName || 'Scratch-Off'}${r.isReturned ? ' (RETURNED)' : (r.isSoldOut ? ' (SOLD OUT)' : '')}`;
      const price = Number(r.price || 0);
      const open = r.startTicket ?? r.open ?? 0;
      const close = r.closeTicket ?? r.close ?? 0;
      const sold = Number(r.sold || 0);
      const amt = Number(r.amount || 0);
      return `<tr>
        <td style="padding:6px 8px;border-bottom:1px solid #e5e7eb">${escapeHtml(boxLbl)}</td>
        <td style="padding:6px 8px;border-bottom:1px solid #e5e7eb">${escapeHtml(gLbl)}</td>
        <td style="padding:6px 8px;border-bottom:1px solid #e5e7eb;text-align:right">$${price.toFixed(2)}</td>
        <td style="padding:6px 8px;border-bottom:1px solid #e5e7eb;text-align:right">${escapeHtml(open)}</td>
        <td style="padding:6px 8px;border-bottom:1px solid #e5e7eb;text-align:right">${escapeHtml(close)}</td>
        <td style="padding:6px 8px;border-bottom:1px solid #e5e7eb;text-align:right">${sold}</td>
        <td style="padding:6px 8px;border-bottom:1px solid #e5e7eb;text-align:right">$${amt.toFixed(2)}</td>
      </tr>`;
    }).join('')
    : `<tr><td colspan="7" style="padding:10px;text-align:center;color:#6b7280">No ticket sales recorded.</td></tr>`;

  const corrBanner = isCorrection
    ? `<div style="background:#fef3c7;border:1px solid #f59e0b;color:#92400e;padding:10px 12px;border-radius:6px;margin-bottom:14px;font-size:13px"><strong>CORRECTED REPORT</strong>${correctionReason ? ` — Reason: ${escapeHtml(correctionReason)}` : ''}</div>`
    : '';
  const [openText, closeText] = startedAt && endedAt && formatLocalBusinessDate(startedAt) !== formatLocalBusinessDate(endedAt)
    ? getShiftPeriodText(startedAt, endedAt)
    : [formatTimeShort(startedAt), formatTimeShort(endedAt)];
  const byDayHtml = salesByDay
    ? `<p style="font-size:13px;margin:0 0 6px"><strong>Sales by scan date</strong></p>
    <table cellpadding="0" cellspacing="0" style="border-collapse:collapse;font-size:12px;margin-bottom:16px">${salesByDay.map(d => `<tr>
        <td style="padding:6px 8px;border-bottom:1px solid #e5e7eb">${escapeHtml(d.label)}</td>
        <td style="padding:6px 8px;border-bottom:1px solid #e5e7eb;text-align:right">${d.tickets} ${d.tickets === 1 ? 'ticket' : 'tickets'}</td>
        <td style="padding:6px 8px;border-bottom:1px solid #e5e7eb;text-align:right">$${d.amount.toFixed(2)}</td>
      </tr>`).join('')}</table>`
    : '';
  const shiftMeta = reportType === 'SHIFT'
    ? `<br><strong>Shift:</strong> #${escapeHtml(parseIntSafe(shiftNumber, 1))} (${escapeHtml(openText)} – ${escapeHtml(closeText)})`
    : '';
  const bodyHtml = `${corrBanner}
    <p style="font-size:13px;line-height:1.6;margin:0 0 14px">
      <strong>Store:</strong> ${escapeHtml(sName)}<br>
      <strong>Date:</strong> ${escapeHtml(dStr)}${shiftMeta}<br>
      <strong>Cashier:</strong> ${escapeHtml(cashier || '—')}
    </p>
    <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;font-size:12px;margin-bottom:16px">
      <thead>
        <tr style="background:#f3f4f6;text-align:left">
          <th style="padding:7px 8px;border-bottom:2px solid #d1d5db">Box</th>
          <th style="padding:7px 8px;border-bottom:2px solid #d1d5db">Game</th>
          <th style="padding:7px 8px;border-bottom:2px solid #d1d5db;text-align:right">Price</th>
          <th style="padding:7px 8px;border-bottom:2px solid #d1d5db;text-align:right">Open</th>
          <th style="padding:7px 8px;border-bottom:2px solid #d1d5db;text-align:right">Close</th>
          <th style="padding:7px 8px;border-bottom:2px solid #d1d5db;text-align:right">Sold</th>
          <th style="padding:7px 8px;border-bottom:2px solid #d1d5db;text-align:right">Amount</th>
        </tr>
      </thead>
      <tbody>${rowHtml}</tbody>
    </table>
    ${byDayHtml}
    <p style="font-size:14px;line-height:1.7;margin:0">
      <strong>Total Lottery Sales:</strong> $${Number(totalLotterySales || 0).toFixed(2)}<br>
      <strong>Cash Expected:</strong> $${Number(expectedCash || 0).toFixed(2)}<br>
      <strong>Drawer Status:</strong> ${escapeHtml(balanceLabel)}
    </p>`;
  return { subject: subject.slice(0, 255), html: emailLayout(escapeHtml(reportType === 'SHIFT' ? 'Shift Report' : 'Day Report'), bodyHtml) };
}

function buildShiftEmailDataFromPosState(storeId, posState, storeRec, overrides = {}) {
  const stObj = posState || {};
  const jur = parseStrictJurisdictionCode(stObj.lotteryJurisdiction || storeRec?.lotteryJurisdiction) || null;
  const customGames = Array.isArray(stObj.customGames) ? stObj.customGames : [];
  const shiftStateConfig = getStoreLotteryFormat(getAdminState(), storeRec);
  const shiftNum = parseIntSafe(overrides.shiftNumber ?? stObj.shiftNumber, 1);
  const reportDate = formatLocalBusinessDate(overrides.reportDate || stObj.shiftEndedAt || stObj.shiftStartedAt || null);
  const soldOutRows = deduplicateSoldOutRecords(stObj.soldOutThisShift || [], { includeReturns: true, customGames, jurisdiction: jur });
  const shiftCorrs = withStoreTime(() => getCorrectionsForShift(overrides.correctionState || stObj, { startedAt: stObj.shiftStartedAt, endedAt: stObj.shiftEndedAt }));
  const findCorr = (boxNum, packNum, isFbs = false) => shiftCorrs.find(c => {
    const cFbs = Boolean(c.isFullBookSale || String(c.boxNumber ?? c.box ?? '').trim() === '—');
    if (isFbs || cFbs) return isFbs && cFbs && (!packNum || !c.packNumber || isPackNumberMatch(packNum, c.origPackNumber || c.packNumber));
    if (Number(c.boxNumber ?? c.box) !== Number(boxNum)) return false;
    return (!c.origPackNumber && !c.packNumber) || !packNum || isPackNumberMatch(packNum, c.origPackNumber || c.packNumber) || isPackNumberMatch(packNum, c.newPackNumber || c.packNumber);
  }) || null;

  const rows = [];
  for (const so of soldOutRows) {
    if (!so || !so.packNumber || so.packNumber === '---' || !so.gameName) continue;
    const ctx = { jurisdiction: so.jurisdiction || jur, customGames, ...(shiftStateConfig ? { stateConfig: shiftStateConfig } : {}) };
    const corr = findCorr(so.isFullBookSale ? '—' : so.boxNumber, so.packNumber, Boolean(so.isFullBookSale));
    const sold = corr ? parseIntSafe(corr.newSold, 0) : computeReportBoxSoldCount(so, ctx);
    const amount = corr ? parseNum(corr.newAmount, sold * parseNum(so.price, 0)) : calculateSoldOutRecordSalesAmount(so, ctx);
    rows.push({
      boxNumber: so.isFullBookSale ? null : so.boxNumber,
      gameName: corr?.newGameName || so.gameName,
      gameNumber: corr?.newGameNumber !== undefined ? corr.newGameNumber : (so.barcodePrefix || so.gameNumber || ''),
      packNumber: so.packNumber,
      price: corr?.newPrice !== undefined ? parseNum(corr.newPrice, 0) : parseNum(so.price, 0),
      startTicket: corr?.newOpen ?? so.startTicket ?? 0,
      closeTicket: corr?.newClose ?? so.closeTicket ?? so.currentTicket ?? 0,
      sold,
      amount,
      isSoldOut: !so.isReturned,
      isReturned: Boolean(so.isReturned),
      isFullBookSale: Boolean(so.isFullBookSale)
    });
  }
  for (const s of (Array.isArray(stObj.slots) ? stObj.slots : [])) {
    if (!s || !s.packNumber || s.packNumber === '---' || s.status === 'EMPTY' || s.status === 'PENDING_ACTIVATION' || s.isEmpty || s.carriedOverSoldOut || !s.gameName || s.gameName === 'Empty Slot') continue;
    if (soldOutRows.some(so => so && isSameSoldOutPackForBoxReport(so, s, { customGames, jurisdiction: s.jurisdiction || jur }) && Number(so.startTicket ?? 0) === Number(s.startTicket ?? 0))) continue;
    const ctx = { jurisdiction: s.jurisdiction || jur, customGames, ...(shiftStateConfig ? { stateConfig: shiftStateConfig } : {}) };
    const corr = findCorr(s.boxNumber, s.packNumber, Boolean(s.isFullBookSale));
    const sold = corr ? parseIntSafe(corr.newSold, 0) : computeReportBoxSoldCount(s, ctx);
    const effPrice = corr?.newPrice !== undefined ? parseNum(corr.newPrice, 0) : parseNum(s.price, 0);
    const amount = corr ? parseNum(corr.newAmount, sold * effPrice) : (sold * effPrice);
    rows.push({
      boxNumber: s.boxNumber,
      gameName: corr?.newGameName || s.gameName,
      gameNumber: corr?.newGameNumber !== undefined ? corr.newGameNumber : (s.barcodePrefix || s.gameNumber || ''),
      packNumber: s.packNumber,
      price: effPrice,
      startTicket: corr?.newOpen ?? s.startTicket ?? 0,
      closeTicket: corr?.newClose ?? s.currentTicket ?? 0,
      sold,
      amount,
      isSoldOut: s.status === 'SOLD_OUT' || Boolean(s.isSoldOut),
      isReturned: false,
      isFullBookSale: Boolean(s.isFullBookSale)
    });
  }
  const totalLotterySales = rows.reduce((sum, r) => sum + (Number(r.amount) || 0), 0);
  const expectedCash = calculateExpectedDrawerCash({
    drawerFloat: parseNum(stObj.drawerFloat, 0),
    scratchSales: totalLotterySales,
    onlineSales: parseNum(stObj.onlineSales, 0),
    scratchCashes: parseNum(stObj.cashes, 0),
    onlineCashes: parseNum(stObj.onlineCashes, 0)
  });
  const actualCash = stObj.actualCashCounted !== undefined ? parseNum(stObj.actualCashCounted, expectedCash) : expectedCash;
  return {
    shiftNumber: shiftNum,
    reportDate,
    startedAt: stObj.shiftStartedAt || null,
    endedAt: stObj.shiftEndedAt || null,
    cashier: stObj.cashierName || 'Cashier',
    rows,
    salesByDay: getSalesByScanDay(rows, stObj.shiftStartedAt, stObj.shiftEndedAt, stObj.scanDays),
    totalLotterySales,
    expectedCash,
    overShort: Number((actualCash - expectedCash).toFixed(2))
  };
}

// The day a Day Report email is about. The Daily report tab sends its button text ("Today", "Mon, Dec 14").
function resolveReportEmailDay(posState, reportDate) {
  if (typeof reportDate !== 'string' || /\d{4}/.test(reportDate)) return formatLocalBusinessDate(reportDate);
  const ends = [{ endedAt: posState?.shiftEndedAt, startedAt: posState?.shiftStartedAt }, ...(Array.isArray(posState?.shiftHistory) ? posState.shiftHistory : [])]
    .map(h => h?.endedAt || h?.startedAt).filter(Boolean).sort((a, b) => new Date(b) - new Date(a));
  return formatLocalBusinessDate(withStoreTime(() => ends.find(t => isSameBusinessDay(t, reportDate))) || null);
}

// "Send again" for an older shift: the saved shift itself, in the shape of the live state. Null = the shift on screen now.
function findSavedShiftForEmail(posState, reportId, shiftNumber) {
  const id = String(reportId || '').trim();
  if (id && posState?.shiftEndedAt && id.includes(posState.shiftEndedAt)) return null;
  const saved = (Array.isArray(posState?.shiftHistory) ? posState.shiftHistory : []).filter(Boolean)
    .sort((a, b) => new Date(b.endedAt || b.startedAt || 0) - new Date(a.endedAt || a.startedAt || 0));
  const num = parseIntSafe(shiftNumber, 0);
  const h = (id && saved.find(x => x.id === id || x.shiftId === id || (x.endedAt && id.includes(x.endedAt)))) ||
    (num > 0 && num !== parseIntSafe(posState?.shiftNumber, 1) && saved.find(x => parseIntSafe(x.shiftNumber, 0) === num));
  return h ? {
    ...posState, shiftNumber: h.shiftNumber, shiftStartedAt: h.startedAt, shiftEndedAt: h.endedAt, cashierName: h.cashier || h.cashierName, slots: h.slotsSnapshot, soldOutThisShift: h.soldOutSnapshot, scanDays: h.scanDays,
    drawerFloat: h.drawerFloat, onlineSales: h.onlineSales, cashes: h.cashes, onlineCashes: h.onlineCashes, actualCashCounted: h.actualCashCounted
  } : null;
}

function buildDayEmailDataFromPosState(storeId, posState, storeRec, reportDate) {
  const built = buildShiftEmailDataFromPosState(storeId, posState, storeRec, { reportDate });
  const hasSavedShift = (Array.isArray(posState?.shiftHistory) ? posState.shiftHistory : [])
    .some(h => h && (h.endedAt || h.startedAt) && formatLocalBusinessDate(h.endedAt || h.startedAt) === reportDate);
  const isLiveDay = reportDate === formatLocalBusinessDate() || reportDate === formatLocalBusinessDate(posState?.shiftEndedAt || null);
  // Only one shift that day: the shift is the day
  if (!hasSavedShift && isLiveDay) return { ...built, reportDate };
  // The whole day, the same numbers as the Day Report on screen
  const [y, m, d] = reportDate.split('-');
  const state = { ...posState, lotteryJurisdiction: posState?.lotteryJurisdiction || storeRec?.lotteryJurisdiction };
  // The last shift of an earlier day moves to the history only when the next shift starts: until then add it here
  if (state.shiftStatus === 'SHIFT_ENDED' && state.shiftEndedAt && reportDate !== formatLocalBusinessDate() && reportDate === formatLocalBusinessDate(state.shiftEndedAt)) {
    const last = { shiftNumber: state.shiftNumber, shiftId: state.shiftId, cashier: state.cashierName, startedAt: state.shiftStartedAt, endedAt: state.shiftEndedAt, slotsSnapshot: state.slots, soldOutSnapshot: state.soldOutThisShift };
    Object.assign(state, { shiftHistory: [last, ...(state.shiftHistory || []).filter(h => h?.endedAt !== last.endedAt)], slots: [], soldOutThisShift: [] });
  }
  const day = withStoreTime(() => getScreenDayReportData(state, { showEmptyBoxes: false, targetDate: `${m}/${d}/${y}` }));
  return {
    ...built,
    reportDate,
    rows: day.boxes.filter(b => b && !b.isEmpty && b.packNumber && b.packNumber !== '---' && !b.isCarriedSoldOut).map(b => ({
      boxNumber: b.isFullBookSale ? null : b.boxNumber,
      gameName: b.gameName,
      gameNumber: b.gameNumber || '',
      price: b.price,
      startTicket: parseIntSafe(b.open, 0),
      closeTicket: parseIntSafe(b.close, 0),
      sold: b.ticketsSold,
      amount: b.amount,
      isSoldOut: Boolean(b.isSoldOut),
      isReturned: Boolean(b.isReturned),
      isFullBookSale: Boolean(b.isFullBookSale)
    })),
    totalLotterySales: day.totalInstantSales,
    expectedCash: day.expectedCash,
    overShort: 0
  };
}

async function listReportEmailOutboxRows(storeId) {
  if (isDbConnected && pool) {
    try {
      const [rows] = await pool.query(
        'SELECT id, store_id, report_type, report_id, version, recipient, status, attempts, next_attempt_at, last_error, brevo_message_id, created_at, sent_at FROM report_email_outbox WHERE store_id = ? ORDER BY created_at DESC LIMIT 200',
        [storeId]
      );
      return Array.isArray(rows) ? rows : [];
    } catch (err) {
      if (err?.code === 'ER_NO_SUCH_TABLE') {
        if (!_warnedOutboxTableMissing) {
          _warnedOutboxTableMissing = true;
          console.warn('⚠️ [EmailOutbox] MySQL table report_email_outbox missing; using JSON fallback.');
        }
      } else {
        console.warn('Email outbox MySQL read warning:', err.message);
      }
    }
  }
  return readJsonOutbox()
    .filter(r => r && r.store_id === storeId)
    .sort((a, b) => new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime())
    .slice(0, 200);
}

async function enqueueReportEmails({
  storeId,
  reportType,
  reportId,
  version = null,
  subject,
  html,
  posState = null,
  storeRec = null,
  recipients = null,
  allowNewVersion = false,
  db = null
}) {
  const emailConfigured = isMailConfigured();
  const effRecipients = Array.isArray(recipients) && recipients.length > 0
    ? normalizeRecipients(recipients, MAX_REPORT_RECIPIENTS).valid
    : resolveReportRecipients(storeId, posState || await loadExistingPosState(storeId, getPosStateFilePath(storeId)), storeRec);
  if (effRecipients.length === 0) {
    return { queuedCount: 0, version: 1, recipients: [], emailConfigured };
  }
  const cleanType = reportType === 'DAY' ? 'DAY' : 'SHIFT';
  const cleanReportId = String(reportId || '').trim().slice(0, 120);
  const nowIso = new Date().toISOString();
  const nowMysql = toMySqlDateTime(Date.now());
  let resolvedVersion = version || 1;
  let queuedCount = 0;
  const queuedInDb = new Set();
  const outboxDb = db && !_warnedOutboxTableMissing ? db : pool;

  if (isDbConnected && pool) {
    try {
      if (allowNewVersion) {
        const [mvRows] = await outboxDb.query(
          'SELECT COALESCE(MAX(version), 0) AS max_ver FROM report_email_outbox WHERE store_id = ? AND report_type = ? AND report_id = ?',
          [storeId, cleanType, cleanReportId]
        );
        resolvedVersion = Number(mvRows?.[0]?.max_ver || 0) + 1;
      }
      for (const recipient of effRecipients) {
        const [ins] = await outboxDb.query(
          `INSERT IGNORE INTO report_email_outbox
            (store_id, report_type, report_id, version, recipient, subject, html_body, status, attempts, next_attempt_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'QUEUED', 0, ?)`,
          [storeId, cleanType, cleanReportId, resolvedVersion, recipient, subject.slice(0, 255), html, nowMysql]
        );
        if (ins?.affectedRows > 0) queuedCount++;
        queuedInDb.add(recipient);
      }
      if (!db) kickEmailOutboxWorker();
      return { queuedCount, version: resolvedVersion, recipients: effRecipients, emailConfigured };
    } catch (err) {
      // These end the report's own transaction: the report is saved again by the device
      if (db && (err?.code === 'ER_LOCK_DEADLOCK' || isFatalDbConnectionError(err))) throw err;
      if (err?.code === 'ER_NO_SUCH_TABLE') {
        if (!_warnedOutboxTableMissing) {
          _warnedOutboxTableMissing = true;
          console.warn('⚠️ [EmailOutbox] MySQL table report_email_outbox missing; using JSON fallback.');
        }
      } else {
        console.warn('Email outbox MySQL insert warning (falling back to JSON):', err.message);
      }
    }
  }

  const all = readJsonOutbox();
  if (allowNewVersion) {
    const maxVer = all
      .filter(r => r && r.store_id === storeId && r.report_type === cleanType && r.report_id === cleanReportId)
      .reduce((m, r) => Math.max(m, Number(r.version) || 0), 0);
    resolvedVersion = maxVer + 1;
  }
  for (const recipient of effRecipients) {
    if (queuedInDb.has(recipient)) continue;
    const exists = all.some(r =>
      r && r.store_id === storeId && r.report_type === cleanType &&
      r.report_id === cleanReportId && r.recipient === recipient && Number(r.version) === Number(resolvedVersion)
    );
    if (exists) continue;
    all.push({
      id: `out_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      store_id: storeId,
      report_type: cleanType,
      report_id: cleanReportId,
      version: resolvedVersion,
      recipient,
      subject: subject.slice(0, 255),
      html_body: html,
      status: 'QUEUED',
      attempts: 0,
      next_attempt_at: nowIso,
      last_error: null,
      brevo_message_id: null,
      created_at: nowIso,
      sent_at: null,
      updated_at: nowIso
    });
    queuedCount++;
  }
  if (queuedCount > 0) writeJsonOutbox(all);
  if (!db) kickEmailOutboxWorker();
  return { queuedCount, version: resolvedVersion, recipients: effRecipients, emailConfigured };
}

async function enqueueSavedShiftReportEmail({ storeId, storeName, reportId, shiftNumber, reportDate, startedAt, endedAt, cashier, rows, salesByDay = null, totalLotterySales, expectedCash, overShort, db = null }) {
  const msg = buildReportEmailMessage({ storeName, reportType: 'SHIFT', reportDate, shiftNumber, startedAt, endedAt, cashier, rows, salesByDay, totalLotterySales, expectedCash, overShort });
  return enqueueReportEmails({ storeId, reportType: 'SHIFT', reportId, subject: msg.subject, html: msg.html, db });
}

async function enqueueSavedDayReportEmail({ storeId, storeName, reportId, reportDate, cashier, boxes, totalLotterySales, expectedCash, overShort, db = null }) {
  const rows = (Array.isArray(boxes) ? boxes : [])
    .filter(b => b && !b.isEmpty && (b.name || b.game) && (b.name || b.game) !== 'EMPTY' && b.pack && b.pack !== '---')
    .flatMap(b => (b.isMultiPack && Array.isArray(b.subRows))
      ? b.subRows.map(sr => ({ boxNumber: b.box, gameName: sr.name || sr.game, gameNumber: sr.gameNumber || '', price: sr.price, startTicket: sr.open, closeTicket: sr.close, sold: sr.sold, amount: sr.amount, isSoldOut: sr.isSoldOut }))
      : [{ boxNumber: b.isFullBookSale ? null : b.box, gameName: b.name || b.game, gameNumber: b.gameNumber || '', price: b.price, startTicket: b.open, closeTicket: b.close, sold: b.sold, amount: b.amount, isSoldOut: b.isSoldOut, isFullBookSale: b.isFullBookSale }]);
  const msg = buildReportEmailMessage({ storeName, reportType: 'DAY', reportDate, cashier, rows, totalLotterySales, expectedCash, overShort });
  // The report is saved every time it is opened, but it is emailed again only when its numbers changed
  const dayId = `day_${storeId}_${formatLocalBusinessDate(reportDate)}_n`;
  const numbersId = `${dayId}${crypto.createHash('sha256').update(JSON.stringify([rows, totalLotterySales, expectedCash, overShort])).digest('hex').slice(0, 16)}`;
  const sent = (await listReportEmailOutboxRows(storeId)).filter(r => r.report_type === 'DAY' && String(r.report_id).startsWith(dayId));
  if (sent[0]?.report_id === numbersId) return { queuedCount: 0 };
  const version = 1 + Math.max(0, ...sent.filter(r => r.report_id === numbersId).map(r => Number(r.version) || 1));
  return enqueueReportEmails({ storeId, reportType: 'DAY', reportId: numbersId, version, subject: msg.subject, html: msg.html, db });
}

async function queueWithReport(queueFn, label) {
  try {
    await queueFn();
  } catch (err) {
    if (err?.code === 'ER_LOCK_DEADLOCK' || isFatalDbConnectionError(err)) throw err;
    console.warn(`${label} email enqueue warning:`, err.message);
  }
}

function kickEmailOutboxWorker() {
  setImmediate(() => { void processEmailOutboxOnce(); });
}

async function processEmailOutboxOnce() {
  if (_outboxProcessing) {
    _outboxPendingKick = true;
    return;
  }
  _outboxProcessing = true;
  try {
    if (!isMailConfigured()) {
      // Trigger the single startup warning without burning attempts or marking FAILED
      await sendMail({ to: [], subject: '', html: '' });
      return;
    }
    const nowMs = Date.now();
    let dbQueueDone = false;
    if (isDbConnected && pool) {
      try {
        const [dueRows] = await pool.query(
          `SELECT id, recipient, subject, html_body, attempts
           FROM report_email_outbox
           WHERE ((status = 'QUEUED') OR (status = 'FAILED' AND attempts < ?))
             AND next_attempt_at <= ?
           ORDER BY id ASC
           LIMIT 20`,
          [MAX_EMAIL_ATTEMPTS, toMySqlDateTime(nowMs)]
        );
        for (const row of (dueRows || [])) {
          let res = _sentNotSaved.get(String(row.id));
          if (!res) {
            // Take the row before sending, so two servers never send it both. If this server stops here it is due again later
            const [claim] = await pool.query(
              `UPDATE report_email_outbox
               SET next_attempt_at = ?
               WHERE id = ? AND attempts = ? AND status <> 'SENT' AND next_attempt_at <= ?`,
              [toMySqlDateTime(Date.now() + EMAIL_CLAIM_MS), row.id, row.attempts, toMySqlDateTime(nowMs)]
            );
            if (claim?.affectedRows === 0) continue;
            res = await sendMail({ to: row.recipient, subject: row.subject, html: row.html_body });
          }
          if (res.notConfigured) {
            await pool.query('UPDATE report_email_outbox SET next_attempt_at = ? WHERE id = ?', [toMySqlDateTime(nowMs), row.id]);
            break;
          }
          if (res.ok) _sentNotSaved.set(String(row.id), res);
          if (res.ok) {
            await pool.query(
              `UPDATE report_email_outbox
               SET status = 'SENT', attempts = attempts + 1, brevo_message_id = ?, last_error = NULL, sent_at = ?
               WHERE id = ?`,
              [res.messageId || null, toMySqlDateTime(Date.now()), row.id]
            );
            _sentNotSaved.delete(String(row.id));
          } else {
            const nextAttempts = (Number(row.attempts) || 0) + 1;
            const delayMs = nextAttempts <= EMAIL_RETRY_DELAYS_MS.length
              ? EMAIL_RETRY_DELAYS_MS[nextAttempts - 1]
              : 365 * 24 * 60 * 60_000;
            await pool.query(
              `UPDATE report_email_outbox
               SET status = 'FAILED', attempts = ?, last_error = ?, next_attempt_at = ?
               WHERE id = ?`,
              [nextAttempts, String(res.error || 'Send failed').slice(0, 1000), toMySqlDateTime(Date.now() + delayMs), row.id]
            );
          }
        }
        dbQueueDone = true;
      } catch (err) {
        if (err?.code !== 'ER_NO_SUCH_TABLE') {
          console.warn('Email outbox worker MySQL error:', err.message);
          return;
        }
      }
    }

    const dueCandidates = readJsonOutbox().filter(row => {
      if (!row) return false;
      const isDueStatus = row.status === 'QUEUED' || (row.status === 'FAILED' && (Number(row.attempts) || 0) < MAX_EMAIL_ATTEMPTS);
      if (!isDueStatus) return false;
      // Emails kept in the file while the database could not take them: send them too, but never old ones
      if (dbQueueDone && !(nowMs - new Date(row.created_at || 0).getTime() < STUCK_EMAIL_MAX_AGE_MS)) return false;
      const nextMs = row.next_attempt_at ? new Date(row.next_attempt_at).getTime() : 0;
      return nextMs <= nowMs;
    });
    for (const candidate of dueCandidates) {
      const res = _sentNotSaved.get(candidate.id) || await sendMail({ to: candidate.recipient, subject: candidate.subject, html: candidate.html_body });
      if (res.notConfigured) break;
      if (res.ok) _sentNotSaved.set(candidate.id, res);
      const latestAll = readJsonOutbox();
      const row = latestAll.find(r => r && r.id === candidate.id);
      if (!row) continue;
      row.attempts = (Number(row.attempts) || 0) + 1;
      row.updated_at = new Date().toISOString();
      if (res.ok) {
        row.status = 'SENT';
        row.brevo_message_id = res.messageId || null;
        row.last_error = null;
        row.sent_at = new Date().toISOString();
      } else {
        row.status = 'FAILED';
        row.last_error = String(res.error || 'Send failed').slice(0, 1000);
        const delayMs = row.attempts <= EMAIL_RETRY_DELAYS_MS.length
          ? EMAIL_RETRY_DELAYS_MS[row.attempts - 1]
          : 365 * 24 * 60 * 60_000;
        row.next_attempt_at = new Date(Date.now() + delayMs).toISOString();
      }
      writeJsonOutbox(latestAll);
      _sentNotSaved.delete(candidate.id);
    }
  } catch (err) {
    console.warn('Email outbox worker error:', err.message);
  } finally {
    _outboxProcessing = false;
    if (_outboxPendingKick) {
      _outboxPendingKick = false;
      kickEmailOutboxWorker();
    }
  }
}

function startEmailOutboxWorker() {
  if (_outboxWorkerTimer) return;
  const pollMs = 15_000;
  _outboxWorkerTimer = setInterval(() => {
    void processEmailOutboxOnce();
  }, pollMs);
  if (typeof _outboxWorkerTimer.unref === 'function') _outboxWorkerTimer.unref();
  kickEmailOutboxWorker();
}

function emailLayout(title, bodyHtml) {
  return `<!doctype html><html><body style="margin:0;background:#f5f5f5;font-family:Arial,Helvetica,sans-serif;color:#0a0a0a">
<table width="100%" cellpadding="0" cellspacing="0" style="padding:24px 12px"><tr><td align="center">
<table width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border-radius:12px;overflow:hidden;border-top:4px solid #1D4ED8">
<tr><td style="background:#0B1B3F;padding:18px 24px;color:#ffffff;font-size:18px;font-weight:800">
<span style="display:inline-block;width:26px;height:26px;line-height:26px;text-align:center;background:#1D4ED8;color:#ffffff;border-radius:6px;font-weight:900;margin-right:8px">&#10003;</span>LottoTrack <span style="background:#ffffff;color:#0B1B3F;font-size:11px;padding:2px 6px;border-radius:4px;vertical-align:3px">PRO</span></td></tr>
<tr><td style="padding:28px 24px 8px"><h1 style="margin:0 0 12px;font-size:22px">${title}</h1>${bodyHtml}</td></tr>
<tr><td style="padding:16px 24px 24px;font-size:12px;color:#737373">LottoTrack Pro, retail lottery POS and shift tracking.</td></tr>
</table></td></tr></table></body></html>`;
}

const emailButton = (href, label) =>
  `<p style="margin:24px 0"><a href="${href}" style="background:#1D4ED8;color:#ffffff;text-decoration:none;font-weight:700;padding:12px 22px;border-radius:6px;display:inline-block">${label}</a></p>`;

function sendWelcomeEmail({ email, storeName, licenseKey }) {
  return sendEmail({
    to: email,
    subject: 'Your LottoTrack Pro license',
    html: emailLayout('Welcome to LottoTrack Pro', `
<p style="font-size:15px;line-height:1.6">Thanks for your purchase. <strong>${escapeHtml(storeName)}</strong> is licensed to use LottoTrack Pro.</p>
<p style="font-size:13px;color:#525252;margin:20px 0 6px">Your license key</p>
<p style="font-family:Consolas,Menlo,monospace;font-size:18px;font-weight:700;background:#0B1B3F;color:#93C5FD;padding:12px 16px;border-radius:8px;margin:0">${escapeHtml(licenseKey)}</p>
${emailButton(`${PUBLIC_SITE_URL}/signin`, 'Sign in to LottoTrack Pro')}
<p style="font-size:13px;color:#525252;line-height:1.6">Sign in with this email address (${escapeHtml(email)}) and the password you chose. Keep this email for your records.</p>`)
  });
}

app.post('/api/auth/forgot-password', async (req, res) => {
  const generic = { success: true, message: 'If an account exists for that email, a reset link is on its way. It expires in 30 minutes.' };
  try {
    const normEmail = String(req.body?.email || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normEmail)) {
      return res.status(400).json({ success: false, message: 'Enter the email address you signed up with.' });
    }
    const st = getAdminState();
    const user = (st.storeUsers || []).find(u =>
      (u.normalizedEmail || String(u.email || '').toLowerCase().trim()) === normEmail && u.isActive !== false);
    // Same answer whether or not the account exists, so the form can't be used to discover customers
    if (!user) return res.json(generic);
    if (user.resetRequestedAt && Date.now() - new Date(user.resetRequestedAt).getTime() < RESET_RESEND_COOLDOWN_MS) {
      return res.json(generic);
    }

    const token = crypto.randomBytes(32).toString('hex');
    user.resetTokenHash = crypto.createHash('sha256').update(token).digest('hex');
    user.resetTokenExpiresAt = new Date(Date.now() + RESET_TOKEN_TTL_MS).toISOString();
    user.resetRequestedAt = new Date().toISOString();
    saveAdminState(st);

    const link = `${PUBLIC_SITE_URL}/reset-password?token=${token}`;
    await sendEmail({
      to: user.email,
      subject: 'Reset your LottoTrack Pro password',
      html: emailLayout('Reset your password', `
<p style="font-size:15px;line-height:1.6">We got a request to reset the password for <strong>${escapeHtml(user.email)}</strong>.</p>
${emailButton(link, 'Choose a new password')}
<p style="font-size:13px;color:#525252;line-height:1.6">This link works once and expires in 30 minutes. If you didn't ask for this, ignore this email; your password won't change.</p>`)
    });
    res.json(generic);
  } catch (err) {
    console.warn('Forgot-password error:', err.message);
    res.json(generic);
  }
});

app.post('/api/auth/reset-password', async (req, res) => {
  try {
    const token = String(req.body?.token || '').trim();
    const password = String(req.body?.password || '');
    if (password.length < 8) {
      return res.status(400).json({ success: false, field: 'password', message: 'Password must be at least 8 characters.' });
    }
    const tokenHash = /^[0-9a-f]{64}$/.test(token) ? crypto.createHash('sha256').update(token).digest('hex') : '';
    const st = getAdminState();
    const user = tokenHash && (st.storeUsers || []).find(u => u.resetTokenHash === tokenHash);
    if (!user || new Date(user.resetTokenExpiresAt).getTime() < Date.now()) {
      return res.status(400).json({ success: false, code: 'RESET_LINK_INVALID', message: 'This reset link is invalid or has expired. Request a new one.' });
    }

    user.passwordHash = hashPassword(password);
    delete user.resetTokenHash;
    delete user.resetTokenExpiresAt;
    // Sign out every existing session for this store (tokens carry the store's tokenVersion)
    const store = (st.stores || []).find(s => s.storeId === user.storeId);
    if (store) store.tokenVersion = Math.max(1, Number(store.tokenVersion) || 1) + 1;
    saveAdminState(st);

    if (isDbConnected && pool) {
      try {
        await pool.query('UPDATE store_users SET password_hash = ? WHERE id = ?', [user.passwordHash, user.id]);
        if (store) await persistStoreComplianceToMySQL(store);
      } catch (dbErr) {
        console.warn('MySQL password reset warning:', dbErr.message);
      }
    }
    recordAuditEvent(st, {
      adminUsername: user.username, actorRole: 'CUSTOMER', actionType: 'PASSWORD_RESET',
      targetEntity: 'store_users', targetId: user.id, storeId: user.storeId, details: { email: user.email }
    });
    saveAdminState(st);
    res.json({ success: true, email: user.email, message: 'Password updated. Sign in with your new password.' });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// 14c-4. Authenticated Store: Fetch Live Account Status & Compliance Notifications
app.get('/api/store/account-status', requireStoreActive, (req, res) => {
  const storeId = req.authorizedStoreId;
  const st = getAdminState();
  const store = (st.stores || []).find(s => s.storeId === storeId);
  if (!store) return res.status(404).json({ success: false, message: 'Store not found' });
  normalizeStoreStatuses(store);
  const linkedApp = (st.applications || []).find(a => a.storeId === storeId);
  const notifications = [];
  if (store.softwareAccessStatus === 'ACTIVE' && store.retailerAuthStatus !== 'VALID') {
    notifications.push({
      type: 'warning',
      code: 'RETAILER_AUTH_PENDING',
      title: 'Official Lottery Retailer Authorization Pending Verification',
      message: 'Your Jackpotlo subscription & software access are ACTIVE, but actual lottery ticket sales are locked until official lottery retailer authorization is verified for this business location.'
    });
  }
  if (store.documentStatus === 'ACTION_REQUIRED' || store.documentStatus === 'REJECTED') {
    notifications.push({
      type: 'error',
      code: 'DOCUMENTS_ACTION_REQUIRED',
      title: 'Action Required on Submitted Documents',
      message: linkedApp?.adminNotes || 'Administrator requested updated or corrected documents.'
    });
  }
  if (store.reapprovedAt && !store.suspensionReason) {
    notifications.push({
      type: 'success',
      code: 'ACCESS_RESTORED',
      title: 'Account Reapproved',
      message: `Your store was reapproved at ${new Date(store.reapprovedAt).toLocaleString()}.${store.reapprovalNotes ? ' Note: ' + store.reapprovalNotes : ''}`
    });
  }
  const statusJurRes = resolveStrictStoreJurisdiction({
    storeId: store.storeId,
    explicitJurisdiction: store.lotteryJurisdiction,
    storesList: st.stores
  });
  const statusJur = statusJurRes.ok ? statusJurRes.jurisdiction : null;
  res.json({
    success: true,
    storeId: store.storeId,
    storeName: store.storeName,
    retailerNumber: store.retailerNumber,
    isStoreOwner: isServerSessionStoreOwner({ storeSession: req.storeSession, storeRecord: store }),
    lotteryJurisdiction: statusJur,
    lotteryFormat: statusJurRes.ok ? getStoreLotteryFormat(st, { ...store, lotteryJurisdiction: statusJur, lotteryState: store.lotteryState || statusJurRes.stateCode }) : null,
    jurisdictionConfigured: statusJurRes.ok,
    jurisdictionError: statusJurRes.ok ? null : statusJurRes.error,
    statuses: {
      subscriptionStatus: store.subscriptionStatus,
      documentStatus: store.documentStatus,
      retailerAuthStatus: store.retailerAuthStatus,
      softwareAccessStatus: store.softwareAccessStatus,
      canSellLottery: store.canSellLottery
    },
    subscription: store.subscription || null,
    suspensionReason: store.suspensionReason || '',
    suspendedAt: store.suspendedAt || null,
    reapprovedAt: store.reapprovedAt || null,
    documentReviewNotes: linkedApp?.adminNotes || '',
    notifications
  });
});

// 14c-5. Store Customer: Submit Corrected Business / Retailer Documents (Never Self-Reactivates Suspended Access!)
app.post('/api/store/resubmit-documents', async (req, res) => {
  try {
    const b = req.body || {};
    const rawToken = req.headers['x-store-token'] || req.headers['authorization'] || '';
    const token = rawToken.startsWith('Bearer ') ? rawToken.slice(7).trim() : rawToken.trim();
    const st = getAdminState();

    let targetStore = null;
    let actorUser = null;

    if (token) {
      const sess = getActiveStoreSession(token);
      if (sess && sess.storeId) {
        targetStore = (st.stores || []).find(s => s.storeId === sess.storeId);
        actorUser = (st.storeUsers || []).find(u => u.storeId === sess.storeId && (u.id === sess.userId || u.username === sess.username));
      }
    }

    if (!targetStore) {
      const id = String(b.identifier || b.email || b.username || '').trim().toLowerCase();
      const pw = String(b.password || '');
      if (!id || !pw) {
        return res.status(401).json({ success: false, message: 'Please enter your Login ID/Email and password to submit corrected documents.' });
      }
      let matchedUser = null;
      if (isDbConnected && pool) {
        try {
          const [uRows] = await pool.query(
            'SELECT * FROM store_users WHERE (LOWER(email) = ? OR LOWER(username) = ? OR LOWER(normalized_email) = ? OR LOWER(id) = ? OR LOWER(store_id) = ?) AND is_active = 1 LIMIT 1',
            [id, id, id, id, id]
          );
          if (uRows && uRows.length > 0) {
            matchedUser = {
              id: uRows[0].id,
              storeId: uRows[0].store_id,
              username: uRows[0].username,
              email: uRows[0].email,
              normalizedEmail: uRows[0].normalized_email,
              passwordHash: uRows[0].password_hash,
              fullName: uRows[0].full_name,
              role: uRows[0].role
            };
          }
        } catch (_) { }
      }
      if (!matchedUser) {
        matchedUser = (st.storeUsers || []).find(u =>
          (u.username && u.username.toLowerCase().trim() === id) ||
          (u.email && u.email.toLowerCase().trim() === id) ||
          (u.normalizedEmail && u.normalizedEmail === id)
        );
      }
      if (!matchedUser || matchPassword(pw, matchedUser.passwordHash) === null) {
        return res.status(401).json({ success: false, message: 'Invalid store credentials. Corrected documents not accepted.' });
      }
      actorUser = matchedUser;
      targetStore = isDbConnected && pool ? await refreshStoreFromMySQL(matchedUser.storeId) : null;
      if (!targetStore) {
        targetStore = (st.stores || []).find(s => s.storeId === matchedUser.storeId);
      }
    }

    if (!targetStore) {
      return res.status(404).json({ success: false, message: 'Associated store record not found.' });
    }
    normalizeStoreStatuses(targetStore);

    const rawUploads = Array.isArray(b.licenseFiles) ? b.licenseFiles : [];
    const notes = String(b.notes || b.correctionNotes || '').trim();
    const newRetailerId = String(b.retailerId || b.lotteryRetailerId || '').trim();
    const newTaxId = String(b.taxId || b.businessTaxId || '').trim();
    const newExpiry = String(b.licenseExpiry || '').trim();
    const newAddress = String(b.address || '').trim();

    if (rawUploads.length === 0 && !notes && !newRetailerId) {
      return res.status(400).json({ success: false, message: 'Please upload corrected document(s) or provide updated retailer details.' });
    }

    let linkedApp = (st.applications || []).find(a => a.storeId === targetStore.storeId);
    const appId = linkedApp ? linkedApp.id : `app_${targetStore.storeId}`;
    const savedFiles = rawUploads.length > 0 ? saveLicenseAttachments(`${appId}_resub_${Date.now()}`, rawUploads) : [];
    if (rawUploads.length > 0 && savedFiles.length === 0) {
      return res.status(400).json({ success: false, message: 'Uploaded files must be valid documents/images/archives under 15 MB.' });
    }

    const nowIso = new Date().toISOString();
    if (newRetailerId) targetStore.retailerNumber = newRetailerId;
    if (newTaxId) targetStore.taxId = newTaxId;
    if (newExpiry) targetStore.licenseExpiry = newExpiry;
    if (newAddress) targetStore.address = newAddress;

    // CRITICAL: Corrected submission sets documentStatus to PENDING_REVIEW; NEVER changes softwareAccessStatus from SUSPENDED!
    targetStore.documentStatus = 'PENDING_REVIEW';
    targetStore.updatedAt = nowIso;

    if (!linkedApp) {
      linkedApp = {
        id: appId,
        storeId: targetStore.storeId,
        storeName: targetStore.storeName,
        applicantName: actorUser?.fullName || targetStore.ownerName || targetStore.ownerUsername,
        ownerUsername: targetStore.ownerUsername,
        applicantEmail: actorUser?.email || targetStore.ownerEmail || '',
        applicantPhone: targetStore.phone || '',
        businessTaxId: targetStore.taxId || '',
        lotteryRetailerId: targetStore.retailerNumber || '',
        licenseExpiry: targetStore.licenseExpiry || '',
        address: targetStore.address || '',
        licenseFiles: [],
        documents: [],
        status: 'PENDING',
        resubmissionCount: 0,
        reviewHistory: [],
        createdAt: nowIso
      };
      st.applications.unshift(linkedApp);
    }

    if (savedFiles.length > 0) {
      linkedApp.licenseFiles = [...savedFiles, ...(Array.isArray(linkedApp.licenseFiles) ? linkedApp.licenseFiles : [])];
      const newLabels = savedFiles.map(f => f.relativePath || f.name);
      linkedApp.documents = [...newLabels, ...(Array.isArray(linkedApp.documents) ? linkedApp.documents : [])];
    }
    if (newRetailerId) linkedApp.lotteryRetailerId = newRetailerId;
    if (newTaxId) linkedApp.businessTaxId = newTaxId;
    if (newExpiry) linkedApp.licenseExpiry = newExpiry;
    if (newAddress) linkedApp.address = newAddress;
    if (notes) linkedApp.applicantNotes = notes;
    linkedApp.status = 'PENDING';
    linkedApp.documentStatus = 'PENDING_REVIEW';
    linkedApp.resubmittedAt = nowIso;
    linkedApp.resubmissionCount = (Number(linkedApp.resubmissionCount) || 0) + 1;

    recordAuditEvent(st, {
      adminUsername: actorUser?.username || targetStore.ownerUsername || 'customer',
      actorRole: 'CUSTOMER',
      actionType: 'CORRECTED_DOCUMENTS_SUBMITTED',
      targetEntity: 'stores',
      targetId: targetStore.storeId,
      storeId: targetStore.storeId,
      details: {
        fileCount: savedFiles.length,
        notes,
        retailerIdUpdated: newRetailerId || null,
        softwareAccessRemains: targetStore.softwareAccessStatus
      }
    });

    normalizeStoreStatuses(targetStore);
    saveAdminState(st);
    await persistStoreComplianceToMySQL(targetStore);
    if (isDbConnected && pool && linkedApp) {
      try {
        await pool.query(
          `UPDATE store_applications SET document_status = ?, status = ?, resubmission_count = ?, resubmitted_at = ?, applicant_notes = COALESCE(?, applicant_notes), documents = ?, license_files_json = ? WHERE store_id = ?`,
          [linkedApp.documentStatus, linkedApp.status, linkedApp.resubmissionCount || 0, linkedApp.resubmittedAt || nowIso, notes || null, JSON.stringify(linkedApp.documents || []), JSON.stringify(linkedApp.licenseFiles || []), targetStore.storeId]
        );
      } catch (dbErr) { console.warn('MySQL resubmit update warning:', dbErr.message); }
    }
    return res.json({
      success: true,
      storeId: targetStore.storeId,
      documentStatus: targetStore.documentStatus,
      softwareAccessStatus: targetStore.softwareAccessStatus,
      retailerAuthStatus: targetStore.retailerAuthStatus,
      resubmissionCount: linkedApp.resubmissionCount,
      message: targetStore.softwareAccessStatus === 'SUSPENDED'
        ? 'Corrected documents received and queued for Admin review. Software access remains SUSPENDED until an administrator reapproves the account.'
        : 'Updated documents received and queued for Admin review.'
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// 14d. Admin: Stores List (Sanitized — never exposes passwords/hashes; test stores sorted first)
app.get('/api/admin/stores', requireAdminRole, (req, res) => {
  const st = getAdminState();
  ensureAdminTestStores(st, { persist: true });
  const ordered = [...(st.stores || [])].sort((a, b) => Number(isTestStoreRecord(b)) - Number(isTestStoreRecord(a)));
  const stores = ordered.map(s => sanitizeStoreForAdmin(s, st));
  res.json({ success: true, stores });
});

app.get('/api/admin/stores/:storeId/edit-lock-status', requireAdminRole, (req, res) => {
  const { storeId } = req.params;
  const st = getAdminState();
  const store = (st.stores || []).find(s => s.storeId === storeId);
  const testStore = isTestStoreRecord(store, storeId);
  const realClientStore = !isNonClientWriteProtectedStore(storeId, store);
  const unlock = realClientStore ? getAdminEditUnlock(req, storeId) : null;
  res.json({
    success: true,
    storeId,
    isTestStore: testStore,
    isRealClientStore: realClientStore,
    unlocked: Boolean(unlock),
    expiresAt: unlock ? unlock.expiresAt : null,
    remainingMs: unlock ? Math.max(0, unlock.expiresAt - Date.now()) : 0
  });
});

app.post('/api/admin/stores/:storeId/unlock-edit', requireAdminRole, (req, res) => {
  const { storeId } = req.params;
  const confirmStoreName = String(req.body?.confirmStoreName || '').trim();
  const st = getAdminState();
  const store = (st.stores || []).find(s => s.storeId === storeId);
  if (!store) return res.status(404).json({ success: false, message: 'Store not found' });
  if (isNonClientWriteProtectedStore(storeId, store)) {
    return res.json({ success: true, storeId, unlocked: true, isTestStore: isTestStoreRecord(store, storeId), expiresAt: null });
  }
  if (!confirmStoreName || confirmStoreName.toLowerCase() !== String(store.storeName || '').trim().toLowerCase()) {
    return res.status(400).json({
      success: false,
      code: 'STORE_NAME_MISMATCH',
      message: `Please type the exact store name ("${store.storeName}") to unlock editing.`
    });
  }
  const expiresAt = Date.now() + ADMIN_EDIT_UNLOCK_MS;
  adminStoreEditUnlocks.set(getAdminUnlockMapKey(req, storeId), {
    storeId,
    storeName: store.storeName,
    unlockedBy: req.adminSession?.username || 'admin',
    unlockedAt: Date.now(),
    expiresAt
  });
  recordAuditEvent(st, {
    adminUsername: req.adminSession?.username || 'admin',
    actorRole: 'ADMIN',
    actionType: 'ADMIN_STORE_EDIT_UNLOCK',
    targetEntity: 'stores',
    targetId: storeId,
    storeId,
    details: { storeName: store.storeName, durationMinutes: 30, expiresAt: new Date(expiresAt).toISOString() }
  });
  saveAdminState(st);
  res.json({ success: true, storeId, unlocked: true, expiresAt, remainingMs: ADMIN_EDIT_UNLOCK_MS });
});

app.post('/api/admin/stores/:storeId/lock-edit', requireAdminRole, (req, res) => {
  const { storeId } = req.params;
  adminStoreEditUnlocks.delete(getAdminUnlockMapKey(req, storeId));
  const st = getAdminState();
  const store = (st.stores || []).find(s => s.storeId === storeId);
  recordAuditEvent(st, {
    adminUsername: req.adminSession?.username || 'admin',
    actorRole: 'ADMIN',
    actionType: 'ADMIN_STORE_EDIT_LOCK',
    targetEntity: 'stores',
    targetId: storeId,
    storeId,
    details: { storeName: store?.storeName || storeId }
  });
  saveAdminState(st);
  res.json({ success: true, storeId, unlocked: false, expiresAt: null });
});

app.get('/api/admin/email-status', requireAdminRole, async (req, res) => {
  try {
    const mailCfg = getMailConfigStatus();
    const st = getAdminState();
    const admRec = (st.admins || []).find(a =>
      a && ((req.adminSession?.id && a.id === req.adminSession.id) ||
        (req.adminSession?.username && String(a.username || '').toLowerCase() === String(req.adminSession.username).toLowerCase()))
    ) || null;
    const adminEmail = String(admRec?.email || req.adminSession?.email || '').trim();
    let rows = [];
    if (isDbConnected && pool) {
      try {
        const [dbRows] = await pool.query(
          'SELECT id, store_id, report_type, report_id, version, recipient, status, attempts, next_attempt_at, last_error, brevo_message_id, created_at, sent_at FROM report_email_outbox ORDER BY created_at DESC LIMIT 50'
        );
        rows = Array.isArray(dbRows) ? dbRows : [];
      } catch (err) {
        if (err?.code !== 'ER_NO_SUCH_TABLE') throw err;
        rows = readJsonOutbox()
          .sort((a, b) => new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime())
          .slice(0, 50);
      }
    } else {
      rows = readJsonOutbox()
        .sort((a, b) => new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime())
        .slice(0, 50);
    }
    res.json({
      success: true,
      configured: mailCfg.configured,
      provider: mailCfg.provider,
      reason: mailCfg.reason,
      adminEmail,
      rows: rows.map(r => ({
        id: r.id,
        store_id: r.store_id,
        report_type: r.report_type,
        report_id: r.report_id,
        version: r.version,
        recipient: r.recipient,
        status: r.status,
        attempts: r.attempts,
        last_error: r.last_error || null,
        brevo_message_id: r.brevo_message_id || null,
        created_at: r.created_at,
        sent_at: r.sent_at || null
      }))
    });
  } catch (err) {
    console.error('Error loading admin email status:', err);
    res.status(500).json({ success: false, message: 'Failed to load email status.' });
  }
});

app.post('/api/admin/email-status/send-test', requireAdminRole, async (req, res) => {
  const st = getAdminState();
  const admRec = (st.admins || []).find(a =>
    a && ((req.adminSession?.id && a.id === req.adminSession.id) ||
      (req.adminSession?.username && String(a.username || '').toLowerCase() === String(req.adminSession.username).toLowerCase()))
  ) || null;
  const adminEmail = String(admRec?.email || req.adminSession?.email || '').trim();
  const norm = normalizeRecipients(adminEmail, 1);
  if (norm.valid.length === 0) {
    return res.status(400).json({
      success: false,
      ok: false,
      notConfigured: false,
      error: 'No valid email address is set on the admin account.',
      recipient: adminEmail || null
    });
  }
  const recipient = norm.valid[0];
  const result = await sendMail({
    to: recipient,
    subject: 'LottoTrack Pro - Test Email',
    html: emailLayout('Test Email', `<p>This is a real test email sent from the LottoTrack Pro Admin Email Status page at ${escapeHtml(new Date().toISOString())}.</p>`)
  });
  return res.status(result.ok ? 200 : (result.notConfigured ? 503 : 502)).json({
    success: result.ok,
    ok: result.ok,
    notConfigured: Boolean(result.notConfigured),
    provider: result.provider,
    status: result.status,
    messageId: result.messageId || null,
    error: result.error || null,
    recipient
  });
});

// 14d-2. Admin: Full Store Inspection Details (Subscription, Business Info, Docs, Retailer Auth, Audit Trail — ZERO passwords)
app.get('/api/admin/stores/:storeId/details', requireAdminRole, (req, res) => {
  const { storeId } = req.params;
  const st = getAdminState();
  const store = (st.stores || []).find(s => s.storeId === storeId);
  if (!store) return res.status(404).json({ success: false, message: 'Store not found' });

  const safeStore = sanitizeStoreForAdmin(store, st);
  const linkedApp = (st.applications || []).find(a => a.storeId === storeId);
  const users = (st.storeUsers || [])
    .filter(u => u.storeId === storeId)
    .map(u => ({
      id: u.id,
      username: u.username,
      email: u.email,
      fullName: u.fullName,
      role: u.role,
      accountStatus: u.accountStatus,
      isActive: u.isActive,
      createdAt: u.createdAt
    }));
  const auditHistory = (st.auditLogs || []).filter(l => l.targetId === storeId || l.storeId === storeId).slice(0, 50);

  res.json({
    success: true,
    store: safeStore,
    application: sanitizeApplicationForAdmin(linkedApp),
    users,
    auditHistory
  });
});

// 14e-1. Admin: Verify Store Documents & Official Retailer Authorization (Kept Distinct!)
app.post('/api/admin/stores/:storeId/verify-documents', requireAdminRole, async (req, res) => {
  const { storeId } = req.params;
  const { documentStatus, retailerAuthStatus, adminNotes, adminUsername } = req.body || {};
  const st = getAdminState();
  const store = (st.stores || []).find(s => s.storeId === storeId);
  if (!store) return res.status(404).json({ success: false, message: 'Store not found' });
  normalizeStoreStatuses(store);

  const actor = req.adminSession?.username || adminUsername || 'admin';
  const nowIso = new Date().toISOString();
  const validDocStatuses = ['PENDING_REVIEW', 'APPROVED', 'ACTION_REQUIRED', 'REJECTED'];
  const validRetailerStatuses = ['PENDING_VERIFICATION', 'VALID', 'INVALID', 'SUSPENDED'];

  if (documentStatus) {
    if (!validDocStatuses.includes(documentStatus)) {
      return res.status(400).json({ success: false, message: `Invalid documentStatus: ${documentStatus}` });
    }
    store.documentStatus = documentStatus;
  }
  if (retailerAuthStatus) {
    if (!validRetailerStatuses.includes(retailerAuthStatus)) {
      return res.status(400).json({ success: false, message: `Invalid retailerAuthStatus: ${retailerAuthStatus}` });
    }
    store.retailerAuthStatus = retailerAuthStatus;
  }

  store.updatedAt = nowIso;
  normalizeStoreStatuses(store);

  const linkedApp = (st.applications || []).find(a => a.storeId === storeId);
  if (linkedApp) {
    if (documentStatus) {
      linkedApp.documentStatus = documentStatus;
      linkedApp.status = documentStatus === 'APPROVED' ? 'APPROVED' : (documentStatus === 'ACTION_REQUIRED' ? 'MORE_INFO_REQUIRED' : (documentStatus === 'REJECTED' ? 'REJECTED' : 'PENDING'));
    }
    if (retailerAuthStatus) linkedApp.retailerAuthStatus = retailerAuthStatus;
    if (adminNotes !== undefined) linkedApp.adminNotes = String(adminNotes || '').trim();
    linkedApp.reviewedBy = actor;
    linkedApp.reviewedAt = nowIso;
  }

  if (documentStatus) {
    recordAuditEvent(st, {
      adminUsername: actor,
      actorRole: 'ADMIN',
      actionType: documentStatus === 'APPROVED' ? 'ADMIN_DOCUMENTS_APPROVED' : `ADMIN_DOCUMENTS_${documentStatus}`,
      targetEntity: 'stores',
      targetId: storeId,
      storeId,
      details: { documentStatus, adminNotes: String(adminNotes || '').trim() }
    });
  }
  if (retailerAuthStatus) {
    recordAuditEvent(st, {
      adminUsername: actor,
      actorRole: 'ADMIN',
      actionType: 'RETAILER_AUTHORIZATION_UPDATED',
      targetEntity: 'stores',
      targetId: storeId,
      storeId,
      details: { retailerAuthStatus, retailerNumber: store.retailerNumber, adminNotes: String(adminNotes || '').trim() }
    });
  }

  saveAdminState(st);
  await persistStoreComplianceToMySQL(store);
  if (isDbConnected && pool && linkedApp) {
    try {
      await pool.query(
        `UPDATE store_applications SET document_status = ?, retailer_auth_status = ?, status = ?, admin_notes = ?, reviewed_by = ?, reviewed_at = CURRENT_TIMESTAMP WHERE store_id = ?`,
        [linkedApp.documentStatus || store.documentStatus, linkedApp.retailerAuthStatus || store.retailerAuthStatus, linkedApp.status || 'PENDING', linkedApp.adminNotes || '', actor, storeId]
      );
    } catch (dbErr) { console.warn('MySQL verify-documents app update warning:', dbErr.message); }
  }
  res.json({ success: true, store: sanitizeStoreForAdmin(store, st), message: 'Store verification statuses updated.' });
});

// 14e-1b. Admin: Update Store Lottery Jurisdiction (Dedicated Isolated Endpoint)
// ---------------------------------------------------------------------------
// Lottery states & ticket formats (admin-managed). Each state picks how many digits a book number has
// on screen (Georgia 7, South Carolina 6) and which barcode reader the POS uses (the GA or SC parser).
// A store's lotteryState is the state code; lotteryJurisdiction stays the barcode reader (GA/SC/OH).
// ---------------------------------------------------------------------------
const DEFAULT_LOTTERY_STATES = [
  { code: 'GA', name: 'Georgia', bookDigits: 7, barcodeRule: 'GA', firstTicketNumber: DEFAULT_FIRST_TICKET_NUMBER, isActive: true },
  { code: 'SC', name: 'South Carolina', bookDigits: 6, barcodeRule: 'SC', firstTicketNumber: DEFAULT_FIRST_TICKET_NUMBER, isActive: true },
  { code: 'OH', name: 'Ohio', bookDigits: 7, barcodeRule: 'OH', firstTicketNumber: OHIO_FIRST_TICKET_NUMBER, isActive: true }
];

// Ohio stores are opened by the admin only (owner, 30 Dec 2026): never offered or accepted on the public sign-up.
const ADMIN_ONLY_LOTTERY_STATES = new Set(['OH']);
const isAdminOnlyLotteryState = (entry) => Boolean(entry) && (ADMIN_ONLY_LOTTERY_STATES.has(entry.code) || ADMIN_ONLY_LOTTERY_STATES.has(entry.barcodeRule));

function getLotteryStates(st) {
  if (!Array.isArray(st.lotteryStates)) st.lotteryStates = [];
  for (const def of DEFAULT_LOTTERY_STATES) {
    const existing = st.lotteryStates.find(s => s.code === def.code);
    if (!existing) {
      st.lotteryStates.push({ ...def });
    } else if (existing.firstTicketNumber === undefined || existing.firstTicketNumber === null) {
      existing.firstTicketNumber = def.firstTicketNumber;
    }
    // Ohio always uses the Ohio reader and Ohio's own ticket numbering, also when the entry was made by hand before
    if (def.code === 'OH' && existing) {
      Object.assign(existing, { bookDigits: def.bookDigits, barcodeRule: def.barcodeRule, firstTicketNumber: def.firstTicketNumber });
      delete existing.numberingDirection;
      delete existing.ticketsPerPack;
    }
  }
  return st.lotteryStates;
}

function upsertLotteryStateInMemory(st, entry) {
  const list = getLotteryStates(st);
  const idx = list.findIndex(s => s.code === entry.code);
  if (idx >= 0) list[idx] = { ...list[idx], ...entry };
  else list.push(entry);
}

function getStoreLotteryFormat(st, store) {
  const list = getLotteryStates(st);
  const jurRes = resolveStrictStoreJurisdiction({
    storeId: store?.storeId || store?.id || null,
    explicitJurisdiction: store?.lotteryJurisdiction,
    lotteryState: store?.lotteryState,
    storesList: st?.stores || [],
    lotteryStates: list
  });
  if (!jurRes.ok) return null;
  const rule = jurRes.jurisdiction;
  const entry = (store?.lotteryState && list.find(s => s.code === store.lotteryState))
    || list.find(s => s.code === jurRes.stateCode)
    || list.find(s => s.code === rule);
  if (!entry) return null;
  return {
    code: entry.code,
    name: entry.name,
    bookDigits: entry.bookDigits,
    barcodeRule: entry.barcodeRule,
    ...(entry.firstTicketNumber !== undefined && entry.firstTicketNumber !== null ? { firstTicketNumber: Number(entry.firstTicketNumber) } : {}),
    ...(entry.numberingDirection ? { numberingDirection: entry.numberingDirection } : {}),
    ...(Number(entry.ticketsPerPack) > 0 ? { ticketsPerPack: Number(entry.ticketsPerPack) } : {})
  };
}

// Returns { entry } or { error } for a state code coming from a request
function resolveLotteryStateInput(st, raw, { publicSignUp = false } = {}) {
  const code = String(raw || '').trim().toUpperCase();
  const entry = getLotteryStates(st).find(s => s.code === code && s.isActive !== false && !(publicSignUp && isAdminOnlyLotteryState(s)));
  return entry ? { entry } : { error: `Unknown or inactive lottery state: ${raw || '(none)'}` };
}

app.get('/api/lottery-states', (req, res) => {
  const list = getLotteryStates(getAdminState()).filter(s => s.isActive !== false && !isAdminOnlyLotteryState(s));
  res.json({
    success: true,
    states: list.map(({ code, name, bookDigits, barcodeRule, firstTicketNumber, numberingDirection, ticketsPerPack }) => ({
      code,
      name,
      bookDigits,
      barcodeRule,
      ...(firstTicketNumber !== undefined && firstTicketNumber !== null ? { firstTicketNumber: Number(firstTicketNumber) } : {}),
      ...(numberingDirection ? { numberingDirection } : {}),
      ...(Number(ticketsPerPack) > 0 ? { ticketsPerPack: Number(ticketsPerPack) } : {})
    }))
  });
});

app.get('/api/admin/lottery-states', requireAdminRole, (req, res) => {
  res.json({ success: true, states: getLotteryStates(getAdminState()) });
});

// SENIOR DEVELOPER APPROVAL REQUIRED BEFORE DEPLOY:
// Writes first_ticket_number, numbering_direction, and tickets_per_pack into MySQL lottery_states
// when those columns exist; falls back to legacy 5 columns while admin_state_snapshot keeps all fields.
async function saveLotteryStateToDatabase(db, entry) {
  if (!db || !entry || !entry.code) return { persisted: false, fallbackLegacyColumns: false };
  const baseParams = [entry.code, entry.name, entry.bookDigits, entry.barcodeRule, entry.isActive ? 1 : 0];
  try {
    await db.query(
      `INSERT INTO lottery_states (code, name, book_digits, barcode_rule, is_active, first_ticket_number, numbering_direction, tickets_per_pack)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         name = VALUES(name),
         book_digits = VALUES(book_digits),
         barcode_rule = VALUES(barcode_rule),
         is_active = VALUES(is_active),
         first_ticket_number = VALUES(first_ticket_number),
         numbering_direction = VALUES(numbering_direction),
         tickets_per_pack = VALUES(tickets_per_pack)`,
      [
        ...baseParams,
        entry.firstTicketNumber !== undefined ? Number(entry.firstTicketNumber) : null,
        entry.numberingDirection || null,
        Number(entry.ticketsPerPack) > 0 ? Number(entry.ticketsPerPack) : null
      ]
    );
    return { persisted: true, fallbackLegacyColumns: false };
  } catch (dbErr) {
    if (dbErr?.code === 'ER_BAD_FIELD_ERROR' || /Unknown column/i.test(dbErr?.message || '')) {
      try {
        await db.query(
          `INSERT INTO lottery_states (code, name, book_digits, barcode_rule, is_active)
           VALUES (?, ?, ?, ?, ?)
           ON DUPLICATE KEY UPDATE
             name = VALUES(name),
             book_digits = VALUES(book_digits),
             barcode_rule = VALUES(barcode_rule),
             is_active = VALUES(is_active)`,
          baseParams
        );
        return { persisted: true, fallbackLegacyColumns: true };
      } catch (legacyErr) {
        console.warn('MySQL lottery_states legacy fallback save warning:', legacyErr.message);
        return { persisted: false, fallbackLegacyColumns: true, error: legacyErr.message };
      }
    }
    console.warn('MySQL lottery_states save warning:', dbErr.message);
    return { persisted: false, fallbackLegacyColumns: false, error: dbErr.message };
  }
}

app.post('/api/admin/lottery-states', requireAdminRole, async (req, res) => {
  const b = req.body || {};
  const code = String(b.code || '').trim().toUpperCase();
  const name = String(b.name || '').trim();
  const bookDigits = Number(b.bookDigits);
  const barcodeRule = String(b.barcodeRule || '').trim().toUpperCase();
  const isActive = b.isActive !== false;
  if (!/^[A-Z]{2,5}$/.test(code)) return res.status(400).json({ success: false, field: 'code', message: 'State code must be 2–5 letters, e.g. FL.' });
  if (name.length < 2 || name.length > 60) return res.status(400).json({ success: false, field: 'name', message: 'Enter the state name.' });
  if (bookDigits !== 6 && bookDigits !== 7) return res.status(400).json({ success: false, field: 'bookDigits', message: 'Book number must be 6 or 7 digits.' });
  if (barcodeRule !== 'GA' && barcodeRule !== 'SC' && barcodeRule !== 'OH') return res.status(400).json({ success: false, field: 'barcodeRule', message: 'Barcode reader must be GA, SC or OH.' });

  const st = getAdminState();
  const storesUsingState = (st.stores || []).filter(s => (s.lotteryState || normalizeLotteryJurisdiction(s.lotteryJurisdiction)) === code);
  if (!isActive && storesUsingState.length > 0) {
    return res.status(400).json({ success: false, message: `Stores still use ${code}. Move them to another state first.` });
  }
  const existingState = getLotteryStates(st).find(s => s.code === code);
  if (existingState && storesUsingState.length > 0 && b.confirmFormatChange !== true &&
    (Number(existingState.bookDigits) !== bookDigits || String(existingState.barcodeRule || '').toUpperCase() !== barcodeRule)) {
    return res.status(400).json({
      success: false,
      code: 'STATE_FORMAT_IN_USE',
      message: `${storesUsingState.length} store(s) still use ${code}. Changing bookDigits or barcodeRule requires moving them first or passing confirmFormatChange: true.`
    });
  }
  const entry = {
    code,
    name,
    bookDigits,
    barcodeRule,
    isActive,
    ...(b.firstTicketNumber !== undefined && b.firstTicketNumber !== null && b.firstTicketNumber !== '' && Number.isFinite(Number(b.firstTicketNumber)) ? { firstTicketNumber: Number(b.firstTicketNumber) } : {}),
    ...(typeof b.numberingDirection === 'string' && /^(ASC|DESC)$/i.test(b.numberingDirection.trim()) ? { numberingDirection: b.numberingDirection.trim().toUpperCase() } : {}),
    ...(Number(b.ticketsPerPack) > 0 ? { ticketsPerPack: Number(b.ticketsPerPack) } : {})
  };
  upsertLotteryStateInMemory(st, entry);
  recordAuditEvent(st, {
    adminUsername: req.adminSession?.username || 'admin', actorRole: 'ADMIN', actionType: 'LOTTERY_STATE_SAVED',
    targetEntity: 'lottery_states', targetId: code, details: entry
  });
  saveAdminState(st);
  if (isDbConnected && pool) {
    await saveLotteryStateToDatabase(pool, entry);
  }
  res.json({ success: true, state: entry, states: getLotteryStates(st) });
});

app.post('/api/admin/stores/:storeId/jurisdiction', requireAdminRole, async (req, res) => {
  const { storeId } = req.params;
  const { lotteryJurisdiction } = req.body || {};

  if (lotteryJurisdiction === undefined || lotteryJurisdiction === null) {
    return res.status(400).json({ success: false, message: 'lotteryJurisdiction is required.' });
  }
  if (typeof lotteryJurisdiction !== 'string') {
    return res.status(400).json({ success: false, message: 'lotteryJurisdiction must be a string.' });
  }

  const st = getAdminState();
  // Accepts any state from the admin's list (GA, SC, or one the admin added); SCEL is an alias for SC
  const requested = lotteryJurisdiction.trim().toUpperCase() === 'SCEL' ? 'SC' : lotteryJurisdiction;
  const resolved = resolveLotteryStateInput(st, requested);
  if (resolved.error) {
    return res.status(400).json({ success: false, message: `Invalid lotteryJurisdiction: ${lotteryJurisdiction}. Supported values: ${getLotteryStates(st).filter(s => s.isActive !== false).map(s => s.code).join(', ')}` });
  }
  const stateCode = resolved.entry.code;
  const canonicalJur = resolved.entry.barcodeRule;

  const store = (st.stores || []).find(s => s.storeId === storeId);
  if (!store) {
    return res.status(404).json({ success: false, message: 'Store not found' });
  }

  const actor = req.adminSession?.username || req.body?.adminUsername || 'admin';
  const nowIso = new Date().toISOString();
  const oldJur = parseStrictJurisdictionCode(store.lotteryJurisdiction) === 'OH' ? 'OH' : (store.lotteryJurisdiction && String(store.lotteryJurisdiction).toUpperCase() === 'SC') ? 'SC' : 'GA';
  const oldState = store.lotteryState || oldJur;
  const changed = oldJur !== canonicalJur || oldState !== stateCode;

  if (isDbConnected && pool) {
    try {
      await pool.query('UPDATE stores SET lottery_jurisdiction = ?, lottery_state = ? WHERE store_id = ?', [canonicalJur, stateCode, storeId]);
    } catch (dbErr) {
      console.error('MySQL update store jurisdiction error:', dbErr.message);
      return res.status(500).json({ success: false, message: 'Database error updating store jurisdiction: ' + dbErr.message });
    }
  }

  store.lotteryJurisdiction = canonicalJur;
  store.lotteryState = stateCode;
  store.updatedAt = nowIso;
  normalizeStoreStatuses(store);

  if (changed) {
    recordAuditEvent(st, {
      adminUsername: actor,
      actorRole: 'ADMIN',
      actionType: 'LOTTERY_JURISDICTION_UPDATED',
      targetEntity: 'stores',
      targetId: storeId,
      storeId,
      details: { previousJurisdiction: oldJur, lotteryJurisdiction: canonicalJur, previousState: oldState, lotteryState: stateCode }
    });
  }

  saveAdminState(st);

  // Keep store POS state jurisdiction/state aligned safely without overwriting inventory or shifts
  let posStateSynced = false;
  let posSyncWarning = null;
  try {
    await withStoreStateLock(storeId, async () => {
      const targetFile = getPosStateFilePath(storeId);
      const existingPos = await loadExistingPosState(storeId, targetFile);
      if (existingPos && typeof existingPos === 'object') {
        existingPos.lotteryJurisdiction = canonicalJur;
        existingPos.lotteryState = stateCode;
        existingPos.storeId = storeId;
        existingPos.serverRevision = (Number(existingPos.serverRevision) || 1) + 1;
        existingPos.lastSavedAt = nowIso;
        const posJson = JSON.stringify(existingPos);
        writeJsonFileAtomic(targetFile, posJson);
        if (isDbConnected && pool) {
          await pool.query(
            `INSERT INTO store_pos_state (store_id, state_data) VALUES (?, ?)
             ON DUPLICATE KEY UPDATE state_data = VALUES(state_data), updated_at = CURRENT_TIMESTAMP`,
            [storeId, posJson]
          );
        }
        posStateSynced = true;
      }
    });
  } catch (posErr) {
    posSyncWarning = posErr.message;
    console.warn(`Warning syncing jurisdiction to POS state for ${storeId}:`, posErr.message);
  }

  res.json({
    success: true,
    lotteryJurisdiction: canonicalJur,
    lotteryState: stateCode,
    lotteryFormat: getStoreLotteryFormat(st, store),
    store: sanitizeStoreForAdmin(store, st),
    posStateSynced,
    ...(posSyncWarning ? { warning: `POS state jurisdiction sync warning: ${posSyncWarning}` } : {}),
    message: `Store state updated to ${resolved.entry.name} (${stateCode}).`
  });
});

// 14e-2. Admin: Suspend Store Immediately (Reason Required, Revokes Tokens, Preserves POS Data)
app.post('/api/admin/stores/:storeId/suspend', requireAdminRole, async (req, res) => {
  const { storeId } = req.params;
  const reason = String(req.body?.reason || '').trim();
  const documentStatus = req.body?.documentStatus || 'ACTION_REQUIRED';
  const actor = req.adminSession?.username || req.body?.adminUsername || 'admin';
  if (!reason) {
    return res.status(400).json({ success: false, message: 'A clear suspension reason is required.' });
  }

  const st = getAdminState();
  const store = (st.stores || []).find(s => s.storeId === storeId);
  if (!store) return res.status(404).json({ success: false, message: 'Store not found' });

  const nowIso = new Date().toISOString();
  store.softwareAccessStatus = 'SUSPENDED';
  store.authorizationStatus = 'SUSPENDED';
  store.operationalStatus = 'INACTIVE';
  if (['ACTION_REQUIRED', 'REJECTED', 'PENDING_REVIEW'].includes(documentStatus)) {
    store.documentStatus = documentStatus;
  }
  store.suspensionReason = reason;
  store.suspendedAt = nowIso;
  store.suspendedBy = actor;
  store.updatedAt = nowIso;
  if (!Array.isArray(store.suspensionHistory)) store.suspensionHistory = [];
  store.suspensionHistory.unshift({ reason, suspendedAt: nowIso, suspendedBy: actor });

  const linkedApp = (st.applications || []).find(a => a.storeId === storeId);
  if (linkedApp) {
    linkedApp.adminNotes = reason;
    linkedApp.documentStatus = store.documentStatus;
    linkedApp.status = 'MORE_INFO_REQUIRED';
  }

  // Revoke all active sessions & increment persisted tokenVersion across devices
  revokeStoreSessions(storeId, st);
  if (Array.isArray(st.storeUsers)) {
    st.storeUsers.forEach(u => {
      if (u.storeId === storeId) u.accountStatus = 'SUSPENDED';
    });
  }

  recordAuditEvent(st, {
    adminUsername: actor,
    actorRole: 'ADMIN',
    actionType: 'STORE_SUSPENDED',
    targetEntity: 'stores',
    targetId: storeId,
    storeId,
    details: { storeName: store.storeName, reason, suspendedAt: nowIso, tokenVersion: store.tokenVersion, dataPreserved: true }
  });

  normalizeStoreStatuses(store);
  saveAdminState(st);

  await persistStoreComplianceToMySQL(store);
  if (isDbConnected && pool) {
    try {
      await pool.query('UPDATE store_users SET account_status = ?, updated_at = CURRENT_TIMESTAMP WHERE store_id = ?', ['SUSPENDED', storeId]);
      if (linkedApp) {
        await pool.query('UPDATE store_applications SET status = ?, document_status = ?, admin_notes = ? WHERE store_id = ?', [linkedApp.status, linkedApp.documentStatus, linkedApp.adminNotes || reason, storeId]);
      }
    } catch (dbErr) {
      console.warn('MySQL suspend update error:', dbErr.message);
    }
  }

  res.json({
    success: true,
    store: sanitizeStoreForAdmin(store, st),
    message: `Store "${store.storeName}" suspended immediately and active sessions revoked.`
  });
});

// 14e-3. Admin: Reapprove Suspended Store (Requires Valid Subscription + Official Retailer Auth + Resolved Docs)
app.post('/api/admin/stores/:storeId/reapprove', requireAdminRole, async (req, res) => {
  const { storeId } = req.params;
  const { notes, markDocumentsApproved, retailerAuthStatus, adminUsername } = req.body || {};
  const actor = req.adminSession?.username || adminUsername || 'admin';
  const st = getAdminState();
  const store = (st.stores || []).find(s => s.storeId === storeId);
  if (!store) return res.status(404).json({ success: false, message: 'Store not found' });
  normalizeStoreStatuses(store);

  if (markDocumentsApproved === true) {
    store.documentStatus = 'APPROVED';
  }
  if (retailerAuthStatus === 'VALID') {
    store.retailerAuthStatus = 'VALID';
  }

  if (store.subscriptionStatus !== 'ACTIVE') {
    return res.status(400).json({
      success: false,
      code: 'SUBSCRIPTION_INVALID',
      message: `Cannot reapprove store: Subscription status is ${store.subscriptionStatus}, must be ACTIVE.`
    });
  }
  if (store.retailerAuthStatus !== 'VALID') {
    return res.status(400).json({
      success: false,
      code: 'RETAILER_AUTH_INVALID',
      message: `Cannot reapprove store: Official lottery retailer authorization is ${store.retailerAuthStatus}. Verify official retailer authorization as VALID first.`
    });
  }
  if (store.documentStatus !== 'APPROVED') {
    return res.status(400).json({
      success: false,
      code: 'DOCUMENTS_NOT_APPROVED',
      message: `Cannot reapprove store: Document status is ${store.documentStatus}. Confirm corrected documents are approved first.`
    });
  }

  const nowIso = new Date().toISOString();
  const prevReason = store.suspensionReason || '';
  store.softwareAccessStatus = 'ACTIVE';
  store.authorizationStatus = 'APPROVED';
  store.operationalStatus = 'ACTIVE';
  store.reapprovedAt = nowIso;
  store.reapprovedBy = actor;
  store.reapprovalNotes = String(notes || '').trim();
  if (prevReason) store.lastSuspensionReason = prevReason;
  store.suspensionReason = '';
  store.updatedAt = nowIso;

  if (Array.isArray(st.storeUsers)) {
    st.storeUsers.forEach(u => {
      if (u.storeId === storeId) u.accountStatus = 'APPROVED';
    });
  }

  const linkedApp = (st.applications || []).find(a => a.storeId === storeId);
  if (linkedApp) {
    linkedApp.status = 'APPROVED';
    linkedApp.documentStatus = 'APPROVED';
    linkedApp.retailerAuthStatus = store.retailerAuthStatus;
    if (notes) linkedApp.adminNotes = String(notes).trim();
    linkedApp.reviewedBy = actor;
    linkedApp.reviewedAt = nowIso;
  }

  recordAuditEvent(st, {
    adminUsername: actor,
    actorRole: 'ADMIN',
    actionType: 'STORE_REAPPROVED',
    targetEntity: 'stores',
    targetId: storeId,
    storeId,
    details: { storeName: store.storeName, previousSuspensionReason: prevReason, notes: store.reapprovalNotes, reapprovedAt: nowIso }
  });
  recordAuditEvent(st, {
    adminUsername: actor,
    actorRole: 'ADMIN',
    actionType: 'ACCESS_RESTORED',
    targetEntity: 'stores',
    targetId: storeId,
    storeId,
    details: { softwareAccessStatus: 'ACTIVE', subscriptionStatus: store.subscriptionStatus, retailerAuthStatus: store.retailerAuthStatus, restoredAt: nowIso }
  });

  normalizeStoreStatuses(store);
  saveAdminState(st);

  await persistStoreComplianceToMySQL(store);
  if (isDbConnected && pool) {
    try {
      await pool.query('UPDATE store_users SET account_status = ?, updated_at = CURRENT_TIMESTAMP WHERE store_id = ?', ['APPROVED', storeId]);
      if (linkedApp) {
        await pool.query('UPDATE store_applications SET status = ?, document_status = ?, retailer_auth_status = ?, reviewed_by = ?, reviewed_at = CURRENT_TIMESTAMP WHERE store_id = ?', ['APPROVED', 'APPROVED', store.retailerAuthStatus, actor, storeId]);
      }
    } catch (dbErr) {
      console.warn('MySQL reapprove update error:', dbErr.message);
    }
  }

  res.json({
    success: true,
    store: sanitizeStoreForAdmin(store, st),
    message: `Store "${store.storeName}" reapproved and software access restored to ACTIVE.`
  });
});

// 14e. Admin: Update Store Status (Backwards-compatible Suspend / Reactivate endpoint)
app.post('/api/admin/stores/:storeId/status', requireAdminRole, async (req, res) => {
  const { storeId } = req.params;
  const { authorizationStatus, status, operationalStatus, reason, adminUsername } = req.body || {};
  const st = getAdminState();
  const store = (st.stores || []).find(s => s.storeId === storeId);
  if (!store) return res.status(404).json({ success: false, message: 'Store not found' });
  normalizeStoreStatuses(store);

  const actor = req.adminSession?.username || adminUsername || 'admin';
  const nowIso = new Date().toISOString();
  const targetAuthStatus = authorizationStatus || status;

  if (targetAuthStatus === 'SUSPENDED') {
    store.softwareAccessStatus = 'SUSPENDED';
    store.authorizationStatus = 'SUSPENDED';
    store.operationalStatus = operationalStatus || 'INACTIVE';
    store.suspensionReason = String(reason || 'Suspended by lottery administration.').trim();
    store.suspendedAt = nowIso;
    store.suspendedBy = actor;
    if (!Array.isArray(store.suspensionHistory)) store.suspensionHistory = [];
    store.suspensionHistory.unshift({ reason: store.suspensionReason, suspendedAt: nowIso, suspendedBy: actor });

    revokeStoreSessions(storeId, st);
    if (Array.isArray(st.storeUsers)) {
      st.storeUsers.forEach(u => {
        if (u.storeId === storeId) u.accountStatus = 'SUSPENDED';
      });
    }
  } else if (targetAuthStatus === 'APPROVED') {
    if (store.subscriptionStatus !== 'ACTIVE' || store.retailerAuthStatus !== 'VALID') {
      return res.status(400).json({
        success: false,
        code: 'REAPPROVAL_PREREQUISITE_FAILED',
        message: `Cannot reactivate store unless subscription is ACTIVE (${store.subscriptionStatus}) and official retailer authorization is VALID (${store.retailerAuthStatus}).`
      });
    }
    store.softwareAccessStatus = 'ACTIVE';
    store.authorizationStatus = 'APPROVED';
    store.operationalStatus = operationalStatus || 'ACTIVE';
    store.reapprovedAt = nowIso;
    store.reapprovedBy = actor;
    if (store.suspensionReason) store.lastSuspensionReason = store.suspensionReason;
    store.suspensionReason = '';
    if (Array.isArray(st.storeUsers)) {
      st.storeUsers.forEach(u => {
        if (u.storeId === storeId) u.accountStatus = 'APPROVED';
      });
    }
  } else {
    if (targetAuthStatus) store.authorizationStatus = targetAuthStatus;
    if (operationalStatus) store.operationalStatus = operationalStatus;
  }
  store.updatedAt = nowIso;
  normalizeStoreStatuses(store);

  recordAuditEvent(st, {
    adminUsername: actor,
    actorRole: 'ADMIN',
    actionType: targetAuthStatus === 'SUSPENDED' ? 'STORE_SUSPENDED' : (targetAuthStatus === 'APPROVED' ? 'STORE_REAPPROVED' : `STORE_${store.authorizationStatus}`),
    targetEntity: 'stores',
    targetId: storeId,
    storeId,
    details: { storeName: store.storeName, reason: reason || store.lastSuspensionReason || '', authorizationStatus: store.authorizationStatus, softwareAccessStatus: store.softwareAccessStatus }
  });

  saveAdminState(st);

  await persistStoreComplianceToMySQL(store);
  if (isDbConnected && pool) {
    try {
      await pool.query(
        'UPDATE store_users SET account_status = ?, updated_at = CURRENT_TIMESTAMP WHERE store_id = ?',
        [store.authorizationStatus, storeId]
      );
    } catch (dbErr) {
      console.warn('MySQL store status update error:', dbErr.message);
    }
  }

  res.json({ success: true, store: sanitizeStoreForAdmin(store, st), message: `Store "${store.storeName}" status updated to ${store.authorizationStatus}.` });
});

// Public: Store Registration / Lottery License Application
// At most 5 applications a day from one email, and 20 an hour from one address
const applicationTimes = new Map();
function tooManyApplications(req, st, email) {
  const now = Date.now();
  const mail = String(email || '').toLowerCase();
  const sameEmail = mail ? (st.applications || []).filter(a => a && String(a.applicantEmail || '').toLowerCase() === mail && now - new Date(a.createdAt || 0).getTime() < 24 * 60 * 60_000).length : 0;
  const from = String(req.headers['x-forwarded-for'] || '').split(',').pop().trim() || req.ip || '';
  const times = (applicationTimes.get(from) || []).filter(t => now - t < 60 * 60_000);
  if (sameEmail >= 5 || times.length >= 20) return true;
  if (applicationTimes.size > 5000) applicationTimes.clear();
  applicationTimes.set(from, [...times, now]);
  return false;
}

app.post(['/api/store-applications', '/api/applications'], async (req, res) => {
  try {
    const b = req.body || {};
    const storeName = String(b.storeName || b.name || '').trim();
    const applicantName = String(b.applicantName || b.ownerName || b.applicant_name || '').trim();
    const applicantEmail = String(b.applicantEmail || b.ownerEmail || b.email || '').trim();
    const applicantPhone = String(b.applicantPhone || b.ownerPhone || b.phone || '').trim();
    const businessTaxId = String(b.businessTaxId || b.taxId || '').trim() || `TAX-${Math.floor(10000 + Math.random() * 90000)}`;
    const lotteryRetailerId = String(b.lotteryRetailerId || b.licenseNumber || b.businessNumber || b.retailerNumber || '').trim();
    const licenseExpiry = String(b.licenseExpiry || '').trim();
    const address = String(b.address || '').trim();
    const documentsUrl = String(b.documentsUrl || b.notes || '').trim();
    const applicantNotes = String(b.applicantNotes || b.notes || documentsUrl || '').trim();
    const archivePassword = String(b.archivePassword || b.encryptionPassword || '').trim();
    const requestedPassword = String(b.requestedPassword || b.password || '');
    const username = b.username;

    if (!storeName || !applicantName) {
      return res.status(400).json({ success: false, message: 'Store Name and Applicant Name are required.' });
    }
    const chosenState = resolveLotteryStateInput(getAdminState(), b.lotteryState || b.state || b.lotteryJurisdiction, { publicSignUp: true });
    if (chosenState.error) {
      return res.status(400).json({
        success: false,
        field: 'lotteryState',
        code: 'STATE_REQUIRED',
        message: 'Please choose a valid active lottery state.'
      });
    }
    const lotteryJurisdiction = chosenState.entry.barcodeRule;
    const lotteryState = chosenState.entry.code;
    if (requestedPassword && requestedPassword.length < 4) {
      return res.status(400).json({ success: false, message: 'Desired password must be at least 4 characters.' });
    }

    const st = getAdminState();
    if (!Array.isArray(st.applications)) st.applications = [];
    if (!Array.isArray(st.stores)) st.stores = [];
    if (!Array.isArray(st.storeUsers)) st.storeUsers = [];
    if (tooManyApplications(req, st, applicantEmail)) {
      return res.status(429).json({ success: false, code: 'TOO_MANY_REQUESTS', message: 'Failed to submit application.' });
    }

    const appId = Date.now();
    const baseCleanId = storeName.toLowerCase().replace(/[^a-z0-9]/g, '_').replace(/^_+|_+$/g, '').slice(0, 30) || ('store_' + appId);
    let storeId = baseCleanId.startsWith('store_') ? baseCleanId : ('store_' + baseCleanId);
    if (st.stores.some(s => s.storeId === storeId) || st.applications.some(a => a.storeId === storeId)) {
      storeId = `${storeId}_${String(appId).slice(-4)}`;
    }

    const baseUser = (username || storeName.split(/\s+/)[0] || applicantName).toLowerCase().replace(/[^a-z0-9_]/g, '_').replace(/^_+|_+$/g, '').slice(0, 24) || 'store_owner';
    let ownerUser = baseUser;
    if (st.storeUsers.some(u => (u.username || '').toLowerCase() === ownerUser) || ownerUser === 'admin') {
      ownerUser = `${baseUser}_${String(appId).slice(-4)}`;
    }

    const rawUploads = Array.isArray(b.licenseFiles) ? b.licenseFiles : [];
    const licenseFiles = saveLicenseAttachments(appId, rawUploads);
    if (rawUploads.length > 0 && licenseFiles.length === 0) {
      return res.status(400).json({
        success: false,
        message: 'Uploaded files must be PNG, JPG, WebP, PDF, TXT, ZIP/7Z/RAR, or encrypted (.enc/.gpg/.pgp/.p7m) and under 15 MB each.'
      });
    }

    const docLabels = licenseFiles.map(f => f.relativePath || f.name);
    if (documentsUrl && /^https?:\/\//i.test(documentsUrl)) {
      docLabels.push(documentsUrl);
    }

    const newApp = {
      id: appId,
      storeId,
      storeName,
      lotteryJurisdiction,
      lotteryState,
      applicantName,
      ownerUsername: ownerUser,
      applicantEmail,
      applicantPhone,
      businessTaxId,
      lotteryRetailerId,
      licenseExpiry,
      address,
      documentsUrl: /^https?:\/\//i.test(documentsUrl) ? documentsUrl : '',
      applicantNotes,
      archivePassword,
      requestedPasswordHash: requestedPassword ? hashPassword(requestedPassword) : null,
      licenseFiles,
      documents: docLabels,
      status: 'PENDING',
      adminNotes: '',
      reviewedBy: null,
      reviewedAt: null,
      reviewHistory: [],
      createdAt: new Date().toISOString()
    };

    st.applications.unshift(newApp);

    // Save to MySQL if available
    if (isDbConnected && pool) {
      try {
        await pool.query(
          `INSERT INTO store_applications 
            (store_id, store_name, applicant_name, applicant_email, applicant_phone, business_tax_id, lottery_retailer_id, address, documents, status)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [newApp.storeId, newApp.storeName, newApp.applicantName, newApp.applicantEmail, newApp.applicantPhone, newApp.businessTaxId, newApp.lotteryRetailerId, newApp.address, JSON.stringify(newApp.documents), 'PENDING']
        );
      } catch (dbErr) {
        console.warn('MySQL application insert error:', dbErr.message);
      }
    }

    saveAdminState(st);
    const { requestedPasswordHash: _hiddenHash, ...safeApp } = newApp;
    res.json({
      success: true,
      message: `License & store application for "${newApp.storeName}" submitted! Reference ID: ${newApp.id}`,
      application: safeApp
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message, error: err.message });
  }
});

// 14f. Admin: Store Applications
app.get('/api/admin/applications', requireAdminRole, (req, res) => {
  const st = getAdminState();
  const safeApps = (st.applications || []).map(a => sanitizeApplicationForAdmin(a));
  res.json({ success: true, applications: safeApps });
});

// 14f-2. Admin: Serve uploaded license file, folder item, encrypted container, or ZIP entry securely
app.get('/api/admin/applications/:id/files/:storedName', requireAdminRole, (req, res) => {
  const id = String(req.params.id || '');
  const storedName = path.basename(String(req.params.storedName || ''));
  const st = getAdminState();
  const appRec = (st.applications || []).find(a => String(a.id) === id);
  if (!appRec) return res.status(404).json({ success: false, message: 'Application not found' });

  const fileMeta = (appRec.licenseFiles || []).find(f => f.storedName === storedName);
  if (!fileMeta) return res.status(404).json({ success: false, message: 'License file not found' });

  const absPath = path.join(LICENSES_DIR, storedName);
  if (!absPath.startsWith(LICENSES_DIR) || !fs.existsSync(absPath)) {
    return res.status(404).json({ success: false, message: 'License file missing on disk' });
  }

  // ZIP inspection mode: return entry directory cleanly
  if (req.query.inspect === 'zip') {
    const buf = fs.readFileSync(absPath);
    const entries = parseZipDirectory(buf);
    if (!entries) {
      return res.json({ success: false, message: 'Could not read ZIP directory (may be corrupted or non-ZIP archive).' });
    }
    return res.json({
      success: true,
      entries: entries.map(({ name, ext, uncompressedSize, encrypted }) => ({
        name,
        ext,
        size: uncompressedSize,
        encrypted,
        mimeType: MIME_BY_EXT[ext] || 'application/octet-stream'
      }))
    });
  }

  // Extract a single entry inside a ZIP for preview/download
  const zipEntryName = req.query.entry ? String(req.query.entry) : '';
  if (zipEntryName) {
    const buf = fs.readFileSync(absPath);
    const extracted = extractZipEntry(buf, zipEntryName);
    if (extracted.error) {
      return res.status(422).json({ success: false, message: extracted.error });
    }
    const ext = extracted.entry.ext || '';
    const entryMime = MIME_BY_EXT[ext] || 'application/octet-stream';
    const isPreviewable = entryMime.startsWith('image/') || entryMime === 'application/pdf' || entryMime.startsWith('text/');
    const base = path.basename(zipEntryName).replace(/"/g, '');
    res.setHeader('Content-Type', entryMime);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', `${isPreviewable ? 'inline' : 'attachment'}; filename="${base}"`);
    return res.send(extracted.buffer);
  }

  const mime = fileMeta.mimeType || 'application/octet-stream';
  const isInlineSafe = mime.startsWith('image/') || mime === 'application/pdf' || mime.startsWith('text/');
  res.setHeader('Content-Type', mime);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Disposition', `${isInlineSafe ? 'inline' : 'attachment'}; filename="${fileMeta.name.replace(/"/g, '')}"`);
  fs.createReadStream(absPath).pipe(res);
});

// 14g. Admin: Review Store Application
app.post('/api/admin/applications/:id/review', requireAdminRole, async (req, res) => {
  const id = req.params.id;
  const { decision, notes, adminUsername } = req.body || {};
  const st = getAdminState();
  const appRec = st.applications.find(a => String(a.id) === String(id));
  if (!appRec) return res.status(404).json({ success: false, message: 'Application not found' });

  const statusMap = {
    APPROVE: 'APPROVED',
    REJECT: 'REJECTED',
    MORE_INFO: 'MORE_INFO_REQUIRED'
  };
  const reviewer = (req.adminSession && req.adminSession.username) || adminUsername || 'admin';
  const nowIso = new Date().toISOString();
  let createdStore = null;
  let existingStore = st.stores.find(s => s.storeId === appRec.storeId) || null;
  let approvedJurisdiction = null;
  let approvedStateCode = null;

  if (decision === 'APPROVE') {
    const existingJurCheck = existingStore ? resolveStrictStoreJurisdiction(existingStore) : { ok: false };
    if (existingJurCheck.ok) {
      // Preserve existing configured store state
      approvedJurisdiction = existingJurCheck.jurisdiction;
      approvedStateCode = existingStore.lotteryState || approvedJurisdiction;
    } else {
      const requestedState = req.body?.lotteryState ?? req.body?.state ?? req.body?.lotteryJurisdiction ?? appRec.lotteryState ?? appRec.lotteryJurisdiction;
      const resolvedState = resolveLotteryStateInput(st, requestedState);
      if (resolvedState.error) {
        return res.status(400).json({
          success: false,
          field: 'lotteryState',
          code: 'STATE_REQUIRED',
          message: resolvedState.error || 'Please choose a valid active lottery state before approving.'
        });
      }
      approvedJurisdiction = resolvedState.entry.barcodeRule;
      approvedStateCode = resolvedState.entry.code;
    }
  }

  appRec.status = statusMap[decision] || 'PENDING';
  appRec.adminNotes = String(notes || '').trim();
  appRec.reviewedBy = reviewer;
  appRec.reviewedAt = nowIso;
  if (!Array.isArray(appRec.reviewHistory)) appRec.reviewHistory = [];
  appRec.reviewHistory.unshift({
    decision: decision || 'PENDING',
    status: appRec.status,
    notes: appRec.adminNotes,
    reviewedBy: reviewer,
    reviewedAt: nowIso
  });

  let provisionedCredentials = null;

  const verifyRetailerValid = req.body?.retailerAuthStatus === 'VALID' || req.body?.confirmOfficialRetailerValid === true;
  if (decision === 'APPROVE') {
    const ownerUser = (appRec.ownerUsername || appRec.applicantName || 'owner').toLowerCase().replace(/[^a-z0-9_]/g, '_');
    existingStore = st.stores.find(s => s.storeId === appRec.storeId) || null;
    appRec.documentStatus = 'APPROVED';
    appRec.lotteryJurisdiction = approvedJurisdiction;
    appRec.lotteryState = approvedStateCode;
    if (verifyRetailerValid) appRec.retailerAuthStatus = 'VALID';
    if (!existingStore) {
      createdStore = {
        storeId: appRec.storeId,
        storeName: appRec.storeName,
        ownerName: appRec.applicantName || '',
        ownerUsername: ownerUser,
        ownerEmail: appRec.applicantEmail || '',
        retailerNumber: appRec.lotteryRetailerId || '',
        taxId: appRec.businessTaxId || '',
        licenseExpiry: appRec.licenseExpiry || '',
        address: appRec.address,
        phone: appRec.applicantPhone,
        totalBoxes: 65,
        subscriptionStatus: appRec.subscription?.status || 'ACTIVE',
        documentStatus: 'APPROVED',
        retailerAuthStatus: verifyRetailerValid ? 'VALID' : 'PENDING_VERIFICATION',
        softwareAccessStatus: 'ACTIVE',
        authorizationStatus: 'APPROVED',
        operationalStatus: 'ACTIVE',
        lotteryJurisdiction: approvedJurisdiction,
        lotteryState: approvedStateCode,
        subscription: appRec.subscription || null,
        tokenVersion: 1,
        createdAt: nowIso,
        updatedAt: nowIso
      };
      normalizeStoreStatuses(createdStore);
      st.stores.push(createdStore);
    } else {
      existingStore.documentStatus = 'APPROVED';
      if (!resolveStrictStoreJurisdiction(existingStore).ok) {
        existingStore.lotteryJurisdiction = approvedJurisdiction;
        existingStore.lotteryState = approvedStateCode;
      } else if (!existingStore.lotteryState) {
        existingStore.lotteryState = approvedStateCode;
      }
      if (verifyRetailerValid) existingStore.retailerAuthStatus = 'VALID';
      // Only unlock software access if already active or explicitly reapproved with valid retailer + sub
      if (existingStore.softwareAccessStatus !== 'SUSPENDED') {
        existingStore.authorizationStatus = 'APPROVED';
        existingStore.operationalStatus = 'ACTIVE';
        existingStore.softwareAccessStatus = 'ACTIVE';
      }
      if (appRec.lotteryRetailerId) existingStore.retailerNumber = appRec.lotteryRetailerId;
      existingStore.updatedAt = nowIso;
      normalizeStoreStatuses(existingStore);
    }
    await persistStoreComplianceToMySQL(createdStore || existingStore);

    // Initialize clean POS state for the new store
    const activeStoreObj = createdStore || existingStore;
    const cleanState = buildCleanStorePosState({
      storeId: appRec.storeId,
      storeName: appRec.storeName,
      address: appRec.address || '',
      retailerNumber: appRec.lotteryRetailerId || '',
      ownerName: appRec.applicantName || '',
      ownerEmail: appRec.applicantEmail || '',
      totalBoxes: Math.min(100, Math.max(1, Number(activeStoreObj?.totalBoxes) || 65)),
      lotteryJurisdiction: activeStoreObj?.lotteryJurisdiction || approvedJurisdiction,
      lotteryState: activeStoreObj?.lotteryState || approvedStateCode
    });
    ensureStorePosStateFile({
      storeId: appRec.storeId,
      storeName: appRec.storeName,
      address: appRec.address || '',
      retailerNumber: appRec.lotteryRetailerId || '',
      ownerName: appRec.applicantName || '',
      ownerEmail: appRec.applicantEmail || '',
      totalBoxes: Math.min(100, Math.max(1, Number(activeStoreObj?.totalBoxes) || 65)),
      lotteryJurisdiction: activeStoreObj?.lotteryJurisdiction || approvedJurisdiction,
      lotteryState: activeStoreObj?.lotteryState || approvedStateCode
    });

    const usedApplicantPass = Boolean(appRec.requestedPasswordHash);
    const tempPassword = usedApplicantPass ? null : 'Store1234!';
    const finalPasswordHash = appRec.requestedPasswordHash || hashPassword(tempPassword);

    // Persist to MySQL stores, store_applications, and store_pos_state tables
    if (isDbConnected && pool) {
      try {
        await pool.query(
          `INSERT INTO stores (store_id, store_name, owner_username, retailer_number, address, phone, total_boxes, authorization_status, operational_status, lottery_jurisdiction, lottery_state)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'APPROVED', 'ACTIVE', ?, ?)
           ON DUPLICATE KEY UPDATE
             authorization_status = 'APPROVED',
             operational_status = 'ACTIVE',
             lottery_jurisdiction = COALESCE(NULLIF(lottery_jurisdiction, ''), VALUES(lottery_jurisdiction)),
             lottery_state = COALESCE(lottery_state, VALUES(lottery_state))`,
          [appRec.storeId, appRec.storeName, ownerUser, appRec.lotteryRetailerId || '', appRec.address, appRec.applicantPhone, Math.min(100, Math.max(1, Number(activeStoreObj?.totalBoxes) || 65)), approvedJurisdiction, approvedStateCode]
        );
        await pool.query(
          `UPDATE store_applications SET status = 'APPROVED', reviewed_by = ?, reviewed_at = CURRENT_TIMESTAMP, admin_notes = ? WHERE store_id = ?`,
          [reviewer, notes || '', appRec.storeId]
        );
        await pool.query(
          `INSERT IGNORE INTO store_pos_state (store_id, state_data) VALUES (?, ?)`,
          [appRec.storeId, JSON.stringify(cleanState)]
        );

        const applicantEmail = appRec.applicantEmail || '';
        const normEmail = applicantEmail.toLowerCase().trim();
        await pool.query(
          `INSERT INTO store_users 
            (id, store_id, username, email, normalized_email, password_hash, full_name, role, account_status, is_active, approved_by, approved_at, tour_seen)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'STORE_USER', 'APPROVED', 1, ?, CURRENT_TIMESTAMP, ?)
           ON DUPLICATE KEY UPDATE account_status = 'APPROVED', approved_by = VALUES(approved_by), approved_at = CURRENT_TIMESTAMP`,
          [`usr_${Date.now()}`, appRec.storeId, ownerUser, applicantEmail, normEmail, finalPasswordHash, appRec.applicantName, reviewer, existingStore ? 1 : 0]
        );
      } catch (dbErr) {
        console.warn('MySQL store approve error:', dbErr.message);
      }
    }

    if (!Array.isArray(st.storeUsers)) st.storeUsers = [];
    const existingU = st.storeUsers.find(u => u.storeId === appRec.storeId);
    if (existingU) {
      existingU.accountStatus = 'APPROVED';
      existingU.isActive = true;
      existingU.approvedBy = reviewer;
      existingU.approvedAt = nowIso;
    } else {
      st.storeUsers.push({
        id: `usr_${Date.now()}`,
        storeId: appRec.storeId,
        username: ownerUser,
        email: appRec.applicantEmail || '',
        normalizedEmail: (appRec.applicantEmail || '').toLowerCase().trim(),
        passwordHash: finalPasswordHash,
        fullName: appRec.applicantName,
        role: 'STORE_USER',
        accountStatus: 'APPROVED',
        isActive: true,
        tourSeen: Boolean(existingStore),
        approvedBy: reviewer,
        approvedAt: nowIso
      });
    }

    provisionedCredentials = {
      storeId: appRec.storeId,
      username: ownerUser,
      email: appRec.applicantEmail || '',
      passwordSetByApplicant: usedApplicantPass,
      temporaryPassword: tempPassword
    };
  }

  st.auditLogs.unshift({
    id: `aud_${Date.now()}`,
    adminUsername: reviewer,
    actionType: `APPLICATION_${appRec.status}`,
    targetEntity: 'store_applications',
    targetId: String(id),
    details: { storeName: appRec.storeName, notes: appRec.adminNotes },
    createdAt: nowIso
  });

  saveAdminState(st);
  const { requestedPasswordHash: _h, ...safeApp } = appRec;
  res.json({
    success: true,
    application: safeApp,
    store: sanitizeStoreForAdmin(createdStore || existingStore, st),
    credentials: provisionedCredentials
  });
});

// 14h. Admin: Lottery Ticket Catalog
app.get('/api/admin/catalog', requireAdminRole, (req, res) => {
  const st = getAdminState();
  res.json({ success: true, catalog: st.catalog });
});

app.post('/api/admin/catalog', requireAdminRole, async (req, res) => {
  const game = req.body;
  if (!game || !game.gameId || !game.gameName) {
    return res.status(400).json({ success: false, message: 'Game ID and Name are required.' });
  }
  const st = getAdminState();
  const existingIdx = st.catalog.findIndex(g => String(g.gameId) === String(game.gameId));
  const existingGame = existingIdx >= 0 ? st.catalog[existingIdx] : {};
  const priceVal = game.price !== undefined ? parseNum(game.price, existingGame.price ?? 1) : parseNum(existingGame.price, 1);
  const packSizeVal = game.packSize !== undefined ? parseIntSafe(game.packSize, existingGame.packSize ?? 100) : parseIntSafe(existingGame.packSize, 100);
  const cleanGame = {
    ...existingGame,
    gameId: String(game.gameId),
    gameName: String(game.gameName).trim(),
    gameCode: String(game.gameCode || existingGame.gameCode || game.gameId).trim(),
    price: priceVal,
    packSize: packSizeVal,
    packValue: game.packValue !== undefined ? parseNum(game.packValue, priceVal * packSizeVal) : parseNum(existingGame.packValue, priceVal * packSizeVal),
    isActive: game.isActive !== undefined ? Boolean(game.isActive) : Boolean(existingGame.isActive ?? true)
  };

  let dbPersisted = false;
  let dbWarning = null;
  if (isDbConnected && pool) {
    try {
      await pool.query(
        `INSERT INTO lottery_ticket_catalog (game_id, game_name, game_code, price, pack_size, pack_value, is_active)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
           game_name = VALUES(game_name),
           game_code = VALUES(game_code),
           price = VALUES(price),
           pack_size = VALUES(pack_size),
           pack_value = VALUES(pack_value),
           is_active = VALUES(is_active)`,
        [cleanGame.gameId, cleanGame.gameName, cleanGame.gameCode, cleanGame.price, cleanGame.packSize, cleanGame.packValue, cleanGame.isActive ? 1 : 0]
      );
      dbPersisted = true;
    } catch (dbErr) {
      dbWarning = dbErr.message;
      if (isFatalDbConnectionError(dbErr)) markDatabaseOffline(dbErr);
      console.warn('MySQL catalog upsert warning:', dbErr.message);
    }
  }

  if (existingIdx >= 0) {
    st.catalog[existingIdx] = cleanGame;
  } else {
    st.catalog.push(cleanGame);
  }

  st.auditLogs.unshift({
    id: `aud_${Date.now()}`,
    adminUsername: req.adminSession?.username || req.body.adminUsername || 'admin',
    actionType: existingIdx >= 0 ? 'CATALOG_GAME_UPDATED' : 'CATALOG_GAME_ADDED',
    targetEntity: 'lottery_ticket_catalog',
    targetId: cleanGame.gameId,
    details: cleanGame,
    createdAt: new Date().toISOString()
  });

  saveAdminState(st);
  res.json({ success: true, game: cleanGame, persistedToDb: dbPersisted, ...(dbWarning ? { warning: dbWarning } : {}) });
});

// 14i. Admin: Store Ticket Requests
app.get('/api/admin/ticket-requests', requireAdminRole, (req, res) => {
  const st = getAdminState();
  res.json({ success: true, requests: st.ticketRequests });
});

app.post('/api/admin/ticket-requests/:id/review', requireAdminRole, async (req, res) => {
  const id = req.params.id;
  const { decision, reason, adminUsername } = req.body || {};
  const st = getAdminState();
  const reqItem = st.ticketRequests.find(r => String(r.id) === String(id));
  if (!reqItem) return res.status(404).json({ success: false, message: 'Request not found' });

  const statusMap = {
    APPROVE: 'APPROVED',
    REJECT: 'REJECTED',
    MORE_INFO: 'MORE_INFO_REQUIRED'
  };
  reqItem.status = statusMap[decision] || 'PENDING';
  reqItem.adminDecisionReason = reason || '';
  reqItem.reviewedBy = adminUsername || 'admin';
  reqItem.reviewedAt = new Date().toISOString();

  // On approval: record in store_approved_tickets (authorizes store, but does NOT create physical stock!)
  if (decision === 'APPROVE') {
    const already = st.approvedTickets.some(a => a.storeId === reqItem.storeId && a.gameId === reqItem.gameId);
    if (!already) {
      st.approvedTickets.push({
        storeId: reqItem.storeId,
        gameId: reqItem.gameId,
        approvedBy: adminUsername || 'admin',
        approvedAt: new Date().toISOString(),
        status: 'ACTIVE'
      });
    }

    if (isDbConnected && pool) {
      try {
        await pool.query(
          `INSERT INTO store_approved_tickets (store_id, game_id, approved_by, status)
           VALUES (?, ?, ?, 'ACTIVE')
           ON DUPLICATE KEY UPDATE status = 'ACTIVE'`,
          [reqItem.storeId, reqItem.gameId, adminUsername || 'admin']
        );
        await pool.query(
          `UPDATE store_ticket_requests SET status = 'APPROVED', reviewed_by = ?, reviewed_at = CURRENT_TIMESTAMP, admin_decision_reason = ? WHERE id = ?`,
          [adminUsername || 'admin', reason || '', reqItem.id]
        );
      } catch (dbErr) {
        console.warn('MySQL ticket approval warning:', dbErr.message);
      }
    }
  }

  st.auditLogs.unshift({
    id: `aud_${Date.now()}`,
    adminUsername: adminUsername || 'admin',
    actionType: `TICKET_REQUEST_${reqItem.status}`,
    targetEntity: 'store_ticket_requests',
    targetId: String(id),
    details: { storeId: reqItem.storeId, gameName: reqItem.gameName, reason },
    createdAt: new Date().toISOString()
  });

  saveAdminState(st);
  res.json({ success: true, request: reqItem });
});

// 14j. Admin: Ticket Stock Allocations
app.get('/api/admin/allocations', requireAdminRole, (req, res) => {
  const st = getAdminState();
  res.json({ success: true, allocations: st.allocations });
});

app.post('/api/admin/allocations', requireAdminRole, async (req, res) => {
  const data = req.body || {};
  const st = getAdminState();
  const cleanPack = String(data.packNumber || '').trim();

  if (!cleanPack || !data.storeId || !data.gameId) {
    return res.status(400).json({ success: false, message: 'Store, Game, and Pack Number are required.' });
  }

  // Prevent duplicate allocations of the same pack to this store
  const isDuplicate = st.allocations.some(a => a.storeId === data.storeId && String(a.packNumber).trim() === cleanPack);
  if (isDuplicate) {
    return res.status(400).json({
      success: false,
      message: `Pack #${cleanPack} is already allocated to store "${data.storeName || data.storeId}". Duplicate allocations are prevented.`
    });
  }

  const newAlloc = {
    id: Date.now(),
    allocationReference: data.allocationReference || `ALC-${Date.now().toString().slice(-6)}`,
    storeId: data.storeId,
    storeName: data.storeName || data.storeId,
    gameId: data.gameId,
    gameName: data.gameName || 'Lottery Scratch Game',
    packNumber: cleanPack,
    packSize: parseIntSafe(data.packSize, 100),
    ticketPrice: parseNum(data.ticketPrice, 1.00),
    packValue: parseNum(data.packValue, parseNum(data.ticketPrice, 1.00) * parseIntSafe(data.packSize, 100)),
    totalTickets: parseIntSafe(data.packSize, 100),
    allocatedBy: data.adminUsername || 'admin',
    allocationDate: data.allocationDate || new Date().toISOString().split('T')[0],
    status: 'ALLOCATED',
    receivedAt: null,
    createdAt: new Date().toISOString()
  };

  st.allocations.unshift(newAlloc);

  // Update target store's live inventory safely (load MySQL + disk under lock, never overwrite with empty state)
  const storeStateFile = getPosStateFilePath(data.storeId);
  let allocDbWriteOk = false;
  try {
    await withStoreStateLock(data.storeId, async () => {
      if (isDbPersistenceRequired() && (!isDbConnected || !pool)) {
        throw Object.assign(new Error('Database offline — cannot safely allocate pack without reading live store state.'), { code: 'DB_OFFLINE', statusCode: 503 });
      }
      let storeStateObj = await loadExistingPosState(data.storeId, storeStateFile);
      const hadExistingState = Boolean(storeStateObj && typeof storeStateObj === 'object');
      if (!hadExistingState) {
        const storeMeta = (st.stores || []).find(s => s.storeId === data.storeId) || {};
        storeStateObj = buildCleanStorePosState({
          storeId: data.storeId,
          storeName: newAlloc.storeName || storeMeta.storeName || data.storeId,
          ownerName: storeMeta.ownerName || '',
          ownerEmail: storeMeta.ownerEmail || '',
          totalBoxes: storeMeta.totalBoxes || 65,
          lotteryJurisdiction: storeMeta.lotteryJurisdiction || null,
          lotteryState: storeMeta.lotteryState || null
        });
      }
      if (!Array.isArray(storeStateObj.inStockInventory)) storeStateObj.inStockInventory = [];
      const alreadyInStock = storeStateObj.inStockInventory.some(p => String(p.packNumber) === cleanPack);
      if (!alreadyInStock) {
        if (hadExistingState) {
          await archivePosStateBackup(data.storeId, JSON.parse(JSON.stringify(storeStateObj)), 'pre_allocation', newAlloc.allocatedBy);
        }
        storeStateObj.inStockInventory.push({
          id: `alloc_${Date.now()}_${cleanPack}`,
          gameName: newAlloc.gameName,
          gameNumber: `Game ${newAlloc.gameId}`,
          packNumber: cleanPack,
          price: newAlloc.ticketPrice,
          packSize: `${newAlloc.packSize} tickets`,
          packSizeNum: newAlloc.packSize,
          status: 'IN_STOCK',
          statusLabel: 'In stock',
          statusBadgeClass: 'badge-in-stock',
          boxNumber: null,
          position: '000',
          receivedDate: new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
        });
        storeStateObj.serverRevision = (Number(storeStateObj.serverRevision) || 1) + 1;
        storeStateObj.lastWriterDeviceId = 'admin_allocation';
        if (isDbConnected && pool) {
          await pool.query(
            `INSERT INTO ticket_stock_allocations (
              allocation_reference, store_id, store_name, game_id, game_name, pack_number,
              pack_size, ticket_price, pack_value, total_tickets, allocated_by, allocation_date, status
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ALLOCATED')
            ON DUPLICATE KEY UPDATE status = 'ALLOCATED'`,
            [
              newAlloc.allocationReference, newAlloc.storeId, newAlloc.storeName, newAlloc.gameId,
              newAlloc.gameName, newAlloc.packNumber, newAlloc.packSize, newAlloc.ticketPrice,
              newAlloc.packValue, newAlloc.totalTickets, newAlloc.allocatedBy, newAlloc.allocationDate
            ]
          );
          await pool.query(
            `INSERT INTO store_inventory (store_id, date_received, pack_number, game_name, ticket_price, pack_size, location)
             VALUES (?, CURDATE(), ?, ?, ?, ?, 'STORAGE')
             ON DUPLICATE KEY UPDATE location = 'STORAGE'`,
            [newAlloc.storeId, newAlloc.packNumber, newAlloc.gameName, newAlloc.ticketPrice, newAlloc.packSize]
          );
          await pool.query(
            `INSERT INTO store_pos_state (store_id, state_data) VALUES (?, ?)
             ON DUPLICATE KEY UPDATE state_data = VALUES(state_data), updated_at = CURRENT_TIMESTAMP`,
            [data.storeId, JSON.stringify(storeStateObj)]
          );
          allocDbWriteOk = true;
        }
        writeJsonFileAtomic(storeStateFile, JSON.stringify(storeStateObj, null, 2));
      } else if (isDbConnected && pool) {
        allocDbWriteOk = true;
      }
    });
  } catch (allocErr) {
    if (allocErr?.code === 'CORRUPT_STATE_FILE') {
      return res.status(500).json({ success: false, code: 'CORRUPT_STATE_FILE', message: allocErr.message });
    }
    if (allocErr?.code === 'DB_OFFLINE' || allocErr?.statusCode === 503) {
      return res.status(503).json({ success: false, persistedToDb: false, code: 'DB_OFFLINE', message: allocErr.message });
    }
    console.warn('Allocation persistence warning:', allocErr.message);
    if (isDbPersistenceRequired()) {
      return res.status(500).json({ success: false, persistedToDb: false, message: 'Failed to persist allocation: ' + allocErr.message });
    }
  }

  st.auditLogs.unshift({
    id: `aud_${Date.now()}`,
    adminUsername: data.adminUsername || 'admin',
    actionType: 'STOCK_ALLOCATED',
    targetEntity: 'ticket_stock_allocations',
    targetId: cleanPack,
    details: { storeId: data.storeId, gameName: data.gameName, packNumber: cleanPack, ref: newAlloc.allocationReference },
    createdAt: new Date().toISOString()
  });

  saveAdminState(st);
  res.json({ success: true, persistedToDb: allocDbWriteOk, allocation: newAlloc });
});

// 14k. Admin: Reports Across Stores
app.get('/api/admin/reports', requireAdminRole, (req, res) => {
  const st = getAdminState();
  const storesData = [];
  const inventoryData = [];
  const shiftReportsList = [];
  const discrepanciesList = [];

  st.stores.filter(s => !isTestStoreRecord(s)).forEach(store => {
    const storeState = getPosStateFilePath(store.storeId);
    let activeBoxes = 0;
    let ticketsSold = 0;
    let sales = 0;
    let onlineSales = 0;
    let cashes = 0;
    let netBalance = 0;
    let activeCounterPacks = 0;
    let activeCounterValue = 0;
    let safePacksCount = 0;
    let safePacksValue = 0;
    let storagePacksCount = 0;
    let storagePacksValue = 0;
    const storePacks = [];

    if (fs.existsSync(storeState)) {
      try {
        const raw = JSON.parse(fs.readFileSync(storeState, 'utf8'));
        const slots = Array.isArray(raw.slots) ? raw.slots : [];
        const activeSlots = slots.filter(s => s.status === 'ACTIVE' && s.packNumber);
        activeBoxes = activeSlots.length;
        activeCounterPacks = activeBoxes;
        ticketsSold = activeSlots.reduce((acc, s) => acc + (s.ticketsSold || 0), 0);
        sales = activeSlots.reduce((acc, s) => acc + ((s.ticketsSold || 0) * (s.price || 0)), 0);
        onlineSales = Number(raw.onlineSales || 0);
        cashes = Number(raw.cashes || 0);
        netBalance = sales + onlineSales - cashes;

        activeSlots.forEach(s => {
          const val = (Number(s.price) || 1) * (Number(s.packSize) || 100);
          activeCounterValue += val;
          storePacks.push({
            packNumber: s.packNumber,
            gameName: s.gameName,
            price: s.price,
            packSize: s.packSize,
            boxNumber: s.boxNumber,
            location: 'COUNTER'
          });
        });

        // Safe Inventory
        const inStock = Array.isArray(raw.inStockInventory) ? raw.inStockInventory : [];
        safePacksCount = inStock.length;
        inStock.forEach(p => {
          const val = (Number(p.price) || 1) * (Number(p.packSize) || 100);
          safePacksValue += val;
          storePacks.push({
            packNumber: p.packNumber,
            gameName: p.gameName,
            price: p.price,
            packSize: p.packSize,
            location: 'SAFE'
          });
        });

        // Storage Inventory
        const inv = Array.isArray(raw.inventory) ? raw.inventory : [];
        storagePacksCount = inv.length;
        inv.forEach(p => {
          const val = Number(p.bookValue) || ((Number(p.price) || 1) * (Number(p.packSize) || 100));
          storagePacksValue += val;
          storePacks.push({
            packNumber: p.packNumber,
            gameName: p.gameName,
            price: p.price,
            packSize: p.packSize,
            location: 'STORAGE'
          });
        });

        // Shift History
        const shifts = Array.isArray(raw.shiftHistory) ? raw.shiftHistory : [];
        shifts.forEach(sh => {
          const resolvedSh = resolveHistoricalShiftTotals(sh);
          const shiftSold = Number(resolvedSh.tickets ?? 0);
          const shiftRev = Number(resolvedSh.sales ?? (shiftSold * 2));
          const shiftCash = Number(sh.cashes ?? 0);
          const shiftOverShort = Number(sh.drawerOverShort ?? 0);
          const shiftCounted = Number(sh.actualCashCounted ?? sh.countedCash ?? 0);

          shiftReportsList.push({
            storeId: store.storeId,
            storeName: store.storeName,
            shiftNumber: sh.shiftNumber || 1,
            date: sh.shiftDate || sh.date || 'Recent',
            cashier: sh.cashier || 'Cashier',
            ticketsSold: shiftSold,
            salesRevenue: shiftRev,
            cashes: shiftCash,
            drawerFloat: Number(sh.drawerFloat ?? 0),
            actualCashCounted: shiftCounted,
            drawerOverShort: shiftOverShort
          });

          if (shiftOverShort !== 0) {
            discrepanciesList.push({
              storeId: store.storeId,
              storeName: store.storeName,
              shiftNumber: sh.shiftNumber || 1,
              date: sh.shiftDate || sh.date || 'Recent',
              cashier: sh.cashier || 'Cashier',
              type: 'CASH_OVER_SHORT',
              varianceAmount: shiftOverShort,
              description: shiftOverShort > 0 ? `Drawer OVER by ${shiftOverShort.toFixed(2)}` : `Drawer SHORT by ${Math.abs(shiftOverShort).toFixed(2)}`,
              auditStatus: Math.abs(shiftOverShort) > 20 ? 'ATTENTION' : 'NOTED'
            });
          }
        });

        // Also check if current shift has unscanned boxes or issues
        const unscanned = activeSlots.filter(s => !s.scannedInEndShift && raw.shiftStatus === 'SCANNING_END_SHIFT');
        if (unscanned.length > 0) {
          discrepanciesList.push({
            storeId: store.storeId,
            storeName: store.storeName,
            shiftNumber: raw.shiftNumber || 1,
            date: 'Current Shift',
            cashier: raw.cashierName || 'Cashier',
            type: 'UNSCANNED_BOX',
            varianceAmount: 0,
            description: `${unscanned.length} active box(es) not yet verified in closing shift audit.`,
            auditStatus: 'PENDING_SCAN'
          });
        }
      } catch (_) { }
    }

    storesData.push({
      storeId: store.storeId,
      storeName: store.storeName,
      retailerNumber: store.retailerNumber,
      authorizationStatus: store.authorizationStatus,
      operationalStatus: store.operationalStatus || 'ACTIVE',
      activeBoxes,
      ticketsSold,
      salesRevenue: sales,
      onlineSales,
      cashes,
      netBalance
    });

    inventoryData.push({
      storeId: store.storeId,
      storeName: store.storeName,
      activeCounterPacks,
      activeCounterValue,
      safePacksCount,
      safePacksValue,
      storagePacksCount,
      storagePacksValue,
      totalPacks: activeCounterPacks + safePacksCount + storagePacksCount,
      totalInventoryValue: activeCounterValue + safePacksValue + storagePacksValue,
      packs: storePacks
    });
  });

  res.json({
    success: true,
    storesSummary: storesData,
    inventorySummary: inventoryData,
    shiftReports: shiftReportsList,
    discrepancies: discrepanciesList
  });
});

// 14l. Admin: Audit Logs
app.get('/api/admin/audit-logs', requireAdminRole, (req, res) => {
  const st = getAdminState();
  res.json({ success: true, auditLogs: st.auditLogs });
});

// ----------------------------------------------------------------------------
// 14m. STORE FEEDBACK & ISSUE REPORTING APIS
// ----------------------------------------------------------------------------

// Store user submits feedback or bug report
app.post(['/api/feedback', '/api/store/feedback'], requireStoreActive, async (req, res) => {
  try {
    const {
      storeId,
      storeName,
      userId,
      cashierName,
      category = 'OTHER',
      severity = 'MEDIUM',
      subject,
      message,
      systemContext
    } = req.body || {};

    if (!message || !message.trim()) {
      return res.status(400).json({ success: false, message: 'Feedback message description is required.' });
    }

    const effectiveStoreId = (req.storeSession && !req.adminSession)
      ? req.storeSession.storeId
      : (req.authorizedStoreId || storeId || req.headers['x-store-id'] || '');
    if (!effectiveStoreId) {
      return res.status(400).json({ success: false, code: 'STORE_REQUIRED', message: 'Store ID is required.' });
    }

    const st = getAdminState();
    if (!Array.isArray(st.feedback)) st.feedback = [];

    const store = (st.stores || []).find(s => s.storeId === effectiveStoreId);
    const effectiveStoreName = storeName || (store ? store.storeName : effectiveStoreId);

    const feedbackId = `fb_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const newFeedback = {
      id: feedbackId,
      storeId: effectiveStoreId,
      storeName: effectiveStoreName,
      userId: userId || null,
      cashierName: cashierName || 'Cashier',
      category: String(category).toUpperCase(),
      severity: String(severity).toUpperCase(),
      subject: subject ? String(subject).trim() : `${category} Issue`,
      message: String(message).trim(),
      systemContext: systemContext || null,
      status: 'PENDING',
      adminNotes: '',
      reviewedBy: null,
      reviewedAt: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };

    st.feedback.unshift(newFeedback);

    // Record in audit log
    if (Array.isArray(st.auditLogs)) {
      st.auditLogs.unshift({
        id: `aud_${Date.now()}`,
        adminUsername: cashierName || effectiveStoreId,
        actionType: 'FEEDBACK_SUBMITTED',
        targetEntity: 'store_feedback',
        targetId: feedbackId,
        details: { storeName: effectiveStoreName, category: newFeedback.category, severity: newFeedback.severity, subject: newFeedback.subject },
        createdAt: new Date().toISOString()
      });
    }

    saveAdminState(st);

    // Save to MySQL if connected
    if (isDbConnected && pool) {
      try {
        await pool.query(
          `INSERT INTO store_feedback 
           (id, store_id, store_name, user_id, cashier_name, category, severity, subject, message, system_context, status, created_at, updated_at) 
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', NOW(), NOW())`,
          [
            newFeedback.id,
            newFeedback.storeId,
            newFeedback.storeName,
            newFeedback.userId,
            newFeedback.cashierName,
            newFeedback.category,
            newFeedback.severity,
            newFeedback.subject,
            newFeedback.message,
            JSON.stringify(newFeedback.systemContext || {})
          ]
        );
      } catch (dbErr) {
        console.warn('MySQL store_feedback insert notice:', dbErr.message);
      }
    }

    res.json({
      success: true,
      feedback: newFeedback,
      message: 'Feedback submitted successfully. Platform administrators have been notified.'
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Admin: Get all feedback items with pending count
app.get('/api/admin/feedback', requireAdminRole, async (req, res) => {
  try {
    const st = getAdminState();
    if (!Array.isArray(st.feedback)) st.feedback = [];

    if (isDbConnected && pool) {
      try {
        const [rows] = await pool.query('SELECT * FROM store_feedback ORDER BY created_at DESC');
        if (rows && rows.length > 0) {
          st.feedback = rows.map(r => ({
            id: r.id,
            storeId: r.store_id,
            storeName: r.store_name,
            userId: r.user_id,
            cashierName: r.cashier_name,
            category: r.category,
            severity: r.severity,
            subject: r.subject,
            message: r.message,
            systemContext: typeof r.system_context === 'string' ? JSON.parse(r.system_context) : r.system_context,
            status: r.status,
            adminNotes: r.admin_notes || '',
            reviewedBy: r.reviewed_by,
            reviewedAt: r.reviewed_at ? new Date(r.reviewed_at).toISOString() : null,
            createdAt: new Date(r.created_at).toISOString(),
            updatedAt: r.updated_at ? new Date(r.updated_at).toISOString() : null
          }));
        }
      } catch (dbErr) {
        console.warn('MySQL feedback fetch notice:', dbErr.message);
      }
    }

    const pendingCount = st.feedback.filter(f => f.status === 'PENDING').length;
    res.json({ success: true, feedback: st.feedback, pendingCount });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Admin: Review and update feedback status
app.post('/api/admin/feedback/:id/review', requireAdminRole, async (req, res) => {
  try {
    const { id } = req.params;
    const { status, adminNotes, adminUsername } = req.body || {};
    const st = getAdminState();
    if (!Array.isArray(st.feedback)) st.feedback = [];

    const item = st.feedback.find(f => f.id === id);
    if (!item) {
      return res.status(404).json({ success: false, message: 'Feedback report not found.' });
    }

    item.status = status || item.status;
    if (adminNotes !== undefined) item.adminNotes = adminNotes;
    item.reviewedBy = adminUsername || req.adminUser?.username || 'admin';
    item.reviewedAt = new Date().toISOString();
    item.updatedAt = new Date().toISOString();

    if (Array.isArray(st.auditLogs)) {
      st.auditLogs.unshift({
        id: `aud_${Date.now()}`,
        adminUsername: item.reviewedBy,
        actionType: 'FEEDBACK_REVIEWED',
        targetEntity: 'store_feedback',
        targetId: id,
        details: { storeName: item.storeName, status: item.status, adminNotes: item.adminNotes },
        createdAt: new Date().toISOString()
      });
    }

    saveAdminState(st);

    if (isDbConnected && pool) {
      try {
        await pool.query(
          `UPDATE store_feedback 
           SET status = ?, admin_notes = ?, reviewed_by = ?, reviewed_at = NOW(), updated_at = NOW() 
           WHERE id = ?`,
          [item.status, item.adminNotes, item.reviewedBy, id]
        );
      } catch (dbErr) {
        console.warn('MySQL feedback review update notice:', dbErr.message);
      }
    }

    res.json({
      success: true,
      feedback: item,
      message: `Feedback report updated to ${item.status}.`
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ----------------------------------------------------------------------------
// 15. STORE-SIDE TICKET REQUEST & ALLOCATION APIS
// ----------------------------------------------------------------------------

// Store: Available catalog
app.get('/api/store/catalog', requireStoreActive, (req, res) => {
  const storeId = (req.storeSession && !req.adminSession)
    ? req.storeSession.storeId
    : (req.query.storeId || req.authorizedStoreId);
  if (!storeId) {
    return res.status(400).json({ success: false, code: 'STORE_REQUIRED', message: 'Store ID is required.' });
  }
  const st = getAdminState();
  const approvedIds = (st.approvedTickets || []).filter(a => a.storeId === storeId && a.status !== 'REVOKED').map(a => a.gameId);
  const requested = (st.ticketRequests || []).filter(r => r.storeId === storeId);

  const catalog = (st.catalog || []).map(g => {
    const isApproved = approvedIds.includes(g.gameId);
    const existingReq = requested.find(r => r.gameId === g.gameId);
    return {
      ...g,
      isApproved,
      requestStatus: isApproved ? 'APPROVED' : (existingReq ? existingReq.status : null),
      requestId: existingReq ? existingReq.id : null,
      adminReason: existingReq ? existingReq.adminDecisionReason : null
    };
  });

  res.json({ success: true, catalog });
});

// Store: Ticket requests
app.get('/api/store/requests', requireStoreActive, (req, res) => {
  const storeId = (req.storeSession && !req.adminSession)
    ? req.storeSession.storeId
    : (req.query.storeId || req.authorizedStoreId);
  const st = getAdminState();
  const requests = (st.ticketRequests || []).filter(r => r.storeId === storeId);
  res.json({ success: true, requests });
});

app.post('/api/store/requests', requireStoreActive, async (req, res) => {
  const storeId = (req.storeSession && !req.adminSession)
    ? req.storeSession.storeId
    : (req.body?.storeId || req.authorizedStoreId);
  const { storeName, gameId, requestedBy } = req.body || {};
  if (!storeId || !gameId) {
    return res.status(400).json({ success: false, message: 'Store ID and Game ID are required.' });
  }

  const st = getAdminState();
  const game = (st.catalog || []).find(g => g.gameId === gameId) || { gameName: 'Lottery Game', price: 1, packSize: 100 };

  // Prevent duplicate pending requests
  const pending = st.ticketRequests.find(r => r.storeId === storeId && r.gameId === gameId && r.status === 'PENDING');
  if (pending) {
    return res.status(400).json({ success: false, message: 'A request for this game is already pending administrator review.' });
  }

  const newRequest = {
    id: Date.now(),
    storeId,
    storeName: storeName || 'Store',
    gameId,
    gameName: game.gameName,
    price: game.price,
    packSize: game.packSize,
    requestedBy: requestedBy || 'owner',
    status: 'PENDING',
    adminDecisionReason: '',
    reviewedBy: null,
    reviewedAt: null,
    createdAt: new Date().toISOString()
  };

  st.ticketRequests.unshift(newRequest);

  if (isDbConnected && pool) {
    try {
      await pool.query(
        `INSERT INTO store_ticket_requests (store_id, store_name, game_id, game_name, price, requested_by, status)
         VALUES (?, ?, ?, ?, ?, ?, 'PENDING')`,
        [newRequest.storeId, newRequest.storeName, newRequest.gameId, newRequest.gameName, newRequest.price, newRequest.requestedBy]
      );
    } catch (dbErr) {
      console.warn('MySQL ticket request insert warning:', dbErr.message);
    }
  }

  saveAdminState(st);
  res.json({ success: true, request: newRequest, requestId: newRequest.id });
});

// Store: Approved ticket types
app.get('/api/store/approved-tickets', requireStoreActive, (req, res) => {
  const storeId = (req.storeSession && !req.adminSession)
    ? req.storeSession.storeId
    : (req.query.storeId || req.authorizedStoreId);
  const st = getAdminState();
  const approvedIds = (st.approvedTickets || []).filter(a => a.storeId === storeId && a.status !== 'REVOKED').map(a => a.gameId);
  const approvedGames = (st.catalog || []).filter(g => approvedIds.includes(g.gameId));
  res.json({ success: true, approved: approvedGames, approvedTickets: approvedGames });
});

// Store: Physical stock allocations
app.get('/api/store/allocations', requireStoreActive, (req, res) => {
  const storeId = (req.storeSession && !req.adminSession)
    ? req.storeSession.storeId
    : (req.query.storeId || req.authorizedStoreId);
  const st = getAdminState();
  const allocations = (st.allocations || []).filter(a => a.storeId === storeId);
  res.json({ success: true, allocations });
});

function sendInventoryRouteError(res, err, fallbackStatus = 400) {
  if (err?.code === 'DB_OFFLINE' || err?.statusCode === 503) {
    return res.status(503).json({ success: false, persistedToDb: false, code: 'DB_OFFLINE', message: err.message });
  }
  const msg = String(err?.message || 'Inventory error');
  const status = msg.includes('Access Denied') || msg.includes('Unauthorized') ? 403 : fallbackStatus;
  return res.status(status).json({ success: false, message: msg });
}

// Store: Receive allocated pack into store inventory
app.post('/api/store/receive-allocation', requireStoreActive, async (req, res) => {
  const storeId = (req.storeSession && !req.adminSession)
    ? req.storeSession.storeId
    : (req.body?.storeId || req.authorizedStoreId);
  const { allocationId, receivedBy } = req.body || {};
  const st = getAdminState();
  const alloc = st.allocations.find(a => (String(a.id) === String(allocationId) || String(a.packNumber) === String(allocationId)) && a.storeId === storeId);
  if (!alloc) {
    return res.status(404).json({ success: false, message: 'Allocation record not found for this store.' });
  }

  let inventoryWarning = null;
  let inventoryConfirmed = false;
  try {
    await inventoryService.confirmStoreReceipt({
      storeId,
      packNumber: alloc.packNumber,
      gameId: alloc.gameId,
      receivedBy: receivedBy || 'cashier'
    });
    inventoryConfirmed = true;
  } catch (invErr) {
    if (invErr?.code === 'DB_OFFLINE' || invErr?.statusCode === 503) {
      return sendInventoryRouteError(res, invErr);
    }
    inventoryWarning = invErr.message;
    console.warn('Inventory confirmation warning:', invErr.message);
  }

  alloc.status = 'RECEIVED';
  alloc.receivedAt = new Date().toISOString();
  saveAdminState(st);

  res.json({
    success: true,
    persistedToDb: isDbConnected && Boolean(pool),
    persistedToInventory: inventoryConfirmed,
    ...(inventoryWarning ? { inventoryWarning, inventoryError: inventoryWarning } : {}),
    allocation: alloc,
    message: inventoryWarning ? `Pack #${alloc.packNumber} marked received with inventory warning: ${inventoryWarning}` : `Pack #${alloc.packNumber} received.`
  });
});

// ============================================================================
// 16. ENTERPRISE LOTTERY INVENTORY APIS (Pack & Ticket Two-Level Tracking)
// Reference: LT System Software
// ============================================================================

// Central Warehouse Management
app.post('/api/warehouse/intake', requireAdminRole, async (req, res) => {
  try {
    const pack = await inventoryService.intakeWarehousePack(req.body);
    res.json({ success: true, pack, message: `Pack #${pack.pack_number} intaken to central warehouse.` });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

app.get('/api/warehouse/inventory', requireAdminRole, (req, res) => {
  const inventory = inventoryService.getWarehouseInventory(req.query);
  res.json({ success: true, inventory });
});

app.get('/api/warehouse/summary', requireAdminRole, (req, res) => {
  const summary = inventoryService.getWarehouseSummary();
  res.json({ success: true, summary });
});

app.post('/api/warehouse/allocate', requireAdminRole, async (req, res) => {
  try {
    const result = await inventoryService.allocatePacksFromWarehouse(req.body);
    res.json(result);
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

// Store Inventory Summary & Packs
app.get('/api/inventory/summary', requireStoreActive, (req, res) => {
  const storeId = (req.storeSession && !req.adminSession)
    ? req.storeSession.storeId
    : (req.query.storeId || req.authorizedStoreId);
  try {
    const summary = inventoryService.getStoreInventorySummary(storeId);
    res.json({ success: true, summary });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

app.get('/api/inventory/packs', requireStoreActive, (req, res) => {
  const storeId = (req.storeSession && !req.adminSession)
    ? req.storeSession.storeId
    : (req.query.storeId || req.authorizedStoreId);
  const packs = inventoryService.getStorePackInventory(storeId, req.query);
  res.json({ success: true, packs });
});

// Store Confirms Receipt of Allocated Pack
app.post('/api/inventory/receive', requireStoreActive, async (req, res) => {
  const { storeId, packNumber, packId, gameId, receivedBy } = req.body || {};
  const effectiveStoreId = (req.storeSession && !req.adminSession)
    ? req.storeSession.storeId
    : (storeId || req.authorizedStoreId);
  try {
    const result = await inventoryService.confirmStoreReceipt({
      storeId: effectiveStoreId,
      packNumber,
      packId,
      gameId,
      receivedBy: receivedBy || 'cashier'
    });
    res.json({ ...result, persistedToDb: isDbConnected && Boolean(pool) });
  } catch (err) {
    sendInventoryRouteError(res, err);
  }
});

// Store Activates Pack into Box
app.post('/api/inventory/activate', requireStoreActive, async (req, res) => {
  const { storeId, packNumber, packId, boxNumber, activatedBy } = req.body || {};
  const effectiveStoreId = (req.storeSession && !req.adminSession)
    ? req.storeSession.storeId
    : (storeId || req.authorizedStoreId);
  if (!effectiveStoreId) {
    return res.status(400).json({ success: false, code: 'STORE_REQUIRED', message: 'Store ID is required.' });
  }
  const authChk = await checkStoreRetailerAuthForSales(req, effectiveStoreId);
  if (!authChk.allowed) {
    return res.status(403).json({
      success: false,
      code: 'RETAILER_AUTH_REQUIRED',
      retailerAuthStatus: authChk.retailerAuthStatus,
      message: 'Access Denied: Official lottery retailer authorization must be VALID before activating lottery packs.'
    });
  }
  try {
    const result = await inventoryService.activatePack({
      storeId: effectiveStoreId,
      packNumber,
      packId,
      boxNumber,
      activatedBy: activatedBy || 'cashier'
    });
    res.json({ ...result, persistedToDb: isDbConnected && Boolean(pool) });
  } catch (err) {
    sendInventoryRouteError(res, err);
  }
});

// Atomic Ticket Sale Deduction (with Idempotency, Overselling & Official Retailer Auth Guard)
app.post('/api/inventory/sale', requireStoreActive, async (req, res) => {
  const { storeId, packNumber, packId, quantity, sourceRefId, cashier, barcode } = req.body || {};
  const resolvedSid = (req.storeSession && !req.adminSession)
    ? req.storeSession.storeId
    : (storeId || req.authorizedStoreId);
  const st = getAdminState();
  const storeRec = (st.stores || []).find(s => s.storeId === resolvedSid);
  if (storeRec) {
    normalizeStoreStatuses(storeRec);
    if (storeRec.retailerAuthStatus !== 'VALID') {
      return res.status(403).json({
        success: false,
        code: 'RETAILER_AUTH_REQUIRED',
        retailerAuthStatus: storeRec.retailerAuthStatus,
        message: 'Access Denied: Official lottery retailer authorization is not VALID for this business location. Subscription gives software access, but lottery ticket sales require verified official retailer authorization.'
      });
    }
  }
  try {
    const result = await inventoryService.recordTicketSale({
      storeId: resolvedSid,
      packNumber,
      packId,
      quantity: quantity || 1,
      sourceRefId,
      cashier: cashier || 'cashier',
      barcode
    });
    res.json({ ...result, persistedToDb: isDbConnected && Boolean(pool) });
  } catch (err) {
    sendInventoryRouteError(res, err);
  }
});

// Shift Opening/Closing Reconciliation with Idempotency Key
app.post('/api/inventory/reconcile-shift', requireStoreActive, async (req, res) => {
  const { storeId, shiftId, closingScans, closedBy, posLoggedSalesByPack } = req.body || {};
  const effectiveStoreId = (req.storeSession && !req.adminSession)
    ? req.storeSession.storeId
    : (storeId || req.authorizedStoreId);
  if (!effectiveStoreId) {
    return res.status(400).json({ success: false, code: 'STORE_REQUIRED', message: 'Store ID is required.' });
  }
  try {
    const result = await inventoryService.reconcileShift({
      storeId: effectiveStoreId,
      shiftId: shiftId || `shift_${Date.now()}`,
      closingScans: closingScans || [],
      closedBy: closedBy || 'cashier',
      posLoggedSalesByPack: posLoggedSalesByPack || {}
    });
    res.json({ ...result, persistedToDb: isDbConnected && Boolean(pool) });
  } catch (err) {
    sendInventoryRouteError(res, err);
  }
});

// Manual Inventory Adjustment (Audit Trail & Permission Required)
app.post('/api/inventory/adjust', requireAdminRole, async (req, res) => {
  if (req.body?.storeId && !checkAdminWritableStore(req, res, req.body.storeId)) return;
  try {
    const result = await inventoryService.adjustPackInventory(req.body);
    res.json({ ...result, persistedToDb: isDbConnected && Boolean(pool) });
  } catch (err) {
    sendInventoryRouteError(res, err);
  }
});

// Discontinue Pack
app.post('/api/inventory/discontinue', requireAdminRole, async (req, res) => {
  if (req.body?.storeId && !checkAdminWritableStore(req, res, req.body.storeId)) return;
  try {
    const result = await inventoryService.discontinuePack(req.body);
    res.json({ ...result, persistedToDb: isDbConnected && Boolean(pool) });
  } catch (err) {
    sendInventoryRouteError(res, err);
  }
});

// Return Pack to Warehouse
app.post('/api/inventory/return', requireStoreActive, async (req, res) => {
  try {
    const body = req.body || {};
    const effectiveStoreId = (req.storeSession && !req.adminSession)
      ? req.storeSession.storeId
      : (body.storeId || req.authorizedStoreId);
    const result = await inventoryService.returnPackToWarehouse({ ...body, storeId: effectiveStoreId });
    res.json({ ...result, persistedToDb: isDbConnected && Boolean(pool) });
  } catch (err) {
    sendInventoryRouteError(res, err);
  }
});

// Store-to-Store Transfer
app.post('/api/inventory/transfer', requireStoreActive, async (req, res) => {
  try {
    const body = req.body || {};
    const effectiveFromStoreId = (req.storeSession && !req.adminSession)
      ? req.storeSession.storeId
      : (body.fromStoreId || body.storeId || req.authorizedStoreId);
    const toStoreId = String(body.toStoreId || '').trim();
    if (toStoreId && toStoreId !== effectiveFromStoreId) {
      // A store never sends a book to another store; an admin only between two stores of the same state
      const stateOf = (id) => {
        const rec = (getAdminState().stores || []).find(s => s && s.storeId === id);
        return rec ? (rec.lotteryState || rec.lotteryJurisdiction || '') : '';
      };
      if (!req.adminSession || !stateOf(toStoreId) || stateOf(toStoreId) !== stateOf(effectiveFromStoreId)) {
        return res.status(403).json({
          success: false,
          code: 'STORE_ACCESS_DENIED',
          message: `Access Denied: Store session for "${effectiveFromStoreId}" cannot access "${toStoreId}".`
        });
      }
      if (!checkAdminWritableStore(req, res, toStoreId)) return;
    }
    const result = await inventoryService.transferPackBetweenStores({ ...body, fromStoreId: effectiveFromStoreId });
    res.json({ ...result, persistedToDb: isDbConnected && Boolean(pool) });
  } catch (err) {
    sendInventoryRouteError(res, err);
  }
});

// Reports & Audit Queries
app.get('/api/inventory/pack-history', requireStoreActive, (req, res) => {
  const { packNumber, storeId } = req.query;
  const effectiveStoreId = (req.storeSession && !req.adminSession)
    ? req.storeSession.storeId
    : (storeId || req.authorizedStoreId);
  if (!packNumber) {
    return res.status(400).json({ success: false, message: 'Pack Number is required.' });
  }
  const history = inventoryService.getPackHistory(packNumber, effectiveStoreId);
  res.json({ success: true, ...history });
});

app.get('/api/inventory/game-summary', requireStoreActive, (req, res) => {
  const effectiveStoreId = (req.storeSession && !req.adminSession)
    ? req.storeSession.storeId
    : (req.query.storeId || req.authorizedStoreId);
  const summary = inventoryService.getGameWiseInventory(effectiveStoreId);
  res.json({ success: true, games: summary });
});

app.get('/api/inventory/discrepancies', requireStoreActive, (req, res) => {
  const effectiveStoreId = (req.storeSession && !req.adminSession)
    ? req.storeSession.storeId
    : (req.query.storeId || req.authorizedStoreId);
  const discrepancies = inventoryService.getDiscrepancyReport(effectiveStoreId);
  res.json({ success: true, discrepancies });
});

app.post('/api/inventory/resolve-discrepancy', requireAdminRole, async (req, res) => {
  if (req.body?.storeId && !checkAdminWritableStore(req, res, req.body.storeId)) return;
  // The record's own store decides, not only the store named in the request
  const recordStoreId = inventoryService.getDiscrepancyReport().find(d => d.discrepancy_id === req.body?.discrepancyId)?.store_id;
  const namedStoreId = getRequestStoreIds(req)[0];
  if (recordStoreId && namedStoreId && namedStoreId !== recordStoreId) {
    return res.status(403).json({
      success: false,
      code: 'STORE_ACCESS_DENIED',
      message: `Access Denied: Store session for "${namedStoreId}" cannot access "${recordStoreId}".`
    });
  }
  if (recordStoreId && !checkAdminWritableStore(req, res, recordStoreId)) return;
  try {
    const result = await inventoryService.resolveDiscrepancy(req.body);
    res.json(result);
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

app.get('/api/inventory/ledger', requireStoreActive, (req, res) => {
  const effectiveStoreId = (req.storeSession && !req.adminSession)
    ? req.storeSession.storeId
    : (req.query.storeId || req.authorizedStoreId);
  const ledger = inventoryService.getInventoryLedger({ ...req.query, storeId: effectiveStoreId });
  res.json({ success: true, count: ledger.length, ledger });
});

// =============================================================
// AUTOMATIC TICKET DETECTION & TWO-STEP SETUP (Store POS)
// =============================================================

// 1. First Scan: Register or query pending ticket
app.post('/api/inventory/pending-ticket', requireStoreActive, async (req, res) => {
  try {
    const body = req.body || {};
    const effectiveStoreId = (req.storeSession && !req.adminSession)
      ? req.storeSession.storeId
      : (body.storeId || req.authorizedStoreId);

    // Multi-store isolation check: Cashiers cannot modify another store's inventory
    if (req.storeSession && body.storeId && body.storeId !== req.storeSession.storeId && !req.adminSession) {
      return res.status(403).json({ success: false, error: 'Access denied: cannot modify another store inventory.' });
    }

    const rawBarcode = String(body.barcode || '').trim();
    if (!rawBarcode || rawBarcode.length < 3) {
      return res.status(400).json({ success: false, error: 'Valid barcode is required.' });
    }

    const cleanPack = body.packNumber ? String(body.packNumber).trim() : null;
    const cleanGameNum = body.gameNumber ? String(body.gameNumber).trim() : null;
    const tixNum = (body.ticketNumber !== undefined && body.ticketNumber !== null && !isNaN(body.ticketNumber)) ? parseInt(body.ticketNumber, 10) : null;
    const cashier = String(body.cashier || req.user?.username || 'master').trim();
    const sessionInfo = body.sessionInfo ? String(body.sessionInfo).trim() : null;

    if (isDbPersistenceRequired() && (!isDbConnected || !pool)) {
      return res.status(503).json({
        success: false,
        persistedToDb: false,
        code: 'DB_OFFLINE',
        message: 'Database is offline — pending ticket was not persisted to MySQL.'
      });
    }

    if (isDbConnected && pool) {
      // 1. Check existing record
      const [existing] = await pool.query(
        'SELECT * FROM store_pending_tickets WHERE store_id = ? AND barcode = ?',
        [effectiveStoreId, rawBarcode]
      );

      if (existing.length > 0) {
        const row = existing[0];
        return res.json({
          success: true,
          persistedToDb: true,
          isNew: false,
          isFirstScan: false,
          isPending: row.status === 'PENDING_SETUP',
          isConfigured: row.status === 'CONFIGURED',
          ticket: row
        });
      }

      // 2. Insert new pending record atomically
      await pool.query(
        `INSERT INTO store_pending_tickets (
          store_id, barcode, pack_number, game_number, ticket_number, status, cashier, session_info, discovered_at
        ) VALUES (?, ?, ?, ?, ?, 'PENDING_SETUP', ?, ?, NOW())
        ON DUPLICATE KEY UPDATE barcode=barcode`,
        [effectiveStoreId, rawBarcode, cleanPack, cleanGameNum, tixNum, cashier, sessionInfo]
      );

      const [fresh] = await pool.query(
        'SELECT * FROM store_pending_tickets WHERE store_id = ? AND barcode = ?',
        [effectiveStoreId, rawBarcode]
      );

      return res.json({
        success: true,
        persistedToDb: true,
        isNew: true,
        isFirstScan: true,
        isPending: true,
        isConfigured: false,
        ticket: fresh[0] || {
          store_id: effectiveStoreId,
          barcode: rawBarcode,
          status: 'PENDING_SETUP',
          cashier,
          discovered_at: new Date()
        }
      });
    }

    // Only reachable when ALLOW_JSON_ONLY_STORAGE=true in dev
    return res.json({
      success: true,
      persistedToDb: false,
      isNew: true,
      isFirstScan: true,
      isPending: true,
      isConfigured: false,
      ticket: {
        store_id: effectiveStoreId,
        barcode: rawBarcode,
        pack_number: cleanPack,
        game_number: cleanGameNum,
        ticket_number: tixNum,
        status: 'PENDING_SETUP',
        cashier,
        discovered_at: new Date().toISOString()
      }
    });
  } catch (err) {
    if (isFatalDbConnectionError(err)) {
      markDatabaseOffline(err);
      return res.status(503).json({ success: false, persistedToDb: false, code: 'DB_OFFLINE', message: 'Database connection lost — pending ticket was not persisted.' });
    }
    res.status(500).json({ success: false, error: err.message });
  }
});

// 2. Query Pending Tickets for Authenticated Store
app.get('/api/inventory/pending-tickets', requireStoreActive, async (req, res) => {
  try {
    const effectiveStoreId = (req.storeSession && !req.adminSession)
      ? req.storeSession.storeId
      : (req.query.storeId || req.authorizedStoreId);
    if (isDbConnected && pool) {
      const [rows] = await pool.query(
        'SELECT * FROM store_pending_tickets WHERE store_id = ? ORDER BY discovered_at DESC',
        [effectiveStoreId]
      );
      return res.json({ success: true, pendingTickets: rows });
    }
    res.json({ success: true, pendingTickets: [] });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 3. Configure Ticket (Step 1 & Step 2 Submission)
app.post('/api/inventory/configure-ticket', requireStoreActive, async (req, res) => {
  try {
    const body = req.body || {};
    const effectiveStoreId = (req.storeSession && !req.adminSession)
      ? req.storeSession.storeId
      : (body.storeId || req.authorizedStoreId);

    // Multi-store isolation check
    if (req.storeSession && body.storeId && body.storeId !== req.storeSession.storeId && !req.adminSession) {
      return res.status(403).json({ success: false, error: 'Access denied: cannot modify another store inventory.' });
    }

    // Backend Validations (Do not trust frontend-only validation)
    const barcode = String(body.barcode || '').trim();
    if (!barcode || barcode.length < 3) {
      return res.status(400).json({ success: false, error: 'Valid barcode is required for configuration.' });
    }

    const gameName = String(body.gameName || '').trim();
    if (!gameName || gameName.length < 1) {
      return res.status(400).json({ success: false, error: 'Valid ticket/game name is required.' });
    }

    const ticketPrice = parseFloat(body.ticketPrice);
    if (isNaN(ticketPrice) || ticketPrice <= 0) {
      return res.status(400).json({ success: false, error: 'Ticket price must be a positive number.' });
    }

    const boxNumber = parseInt(body.boxNumber, 10);
    if (isNaN(boxNumber) || boxNumber < 1 || boxNumber > 100) {
      return res.status(400).json({ success: false, error: 'Box number must be between 1 and 100.' });
    }

    if (isDbPersistenceRequired() && (!isDbConnected || !pool)) {
      return res.status(503).json({
        success: false,
        persistedToDb: false,
        code: 'DB_OFFLINE',
        error: 'Database is offline — ticket configuration was not persisted to MySQL.',
        message: 'Database is offline — ticket configuration was not persisted to MySQL.'
      });
    }

    if (isDbConnected && pool) {
      // Box availability check: check if occupied and handle replaceAction
      const [occupied] = await pool.query(
        `SELECT * FROM store_pending_tickets 
         WHERE store_id = ? AND box_number = ? AND status = 'CONFIGURED' AND barcode != ?`,
        [effectiveStoreId, boxNumber, barcode]
      );
      if (occupied.length > 0) {
        if (body.replaceAction === 'empty' || body.replaceAction === 'replace') {
          await pool.query(
            "UPDATE store_pending_tickets SET status = 'COMPLETED', box_number = NULL WHERE store_id = ? AND box_number = ? AND barcode != ?",
            [effectiveStoreId, boxNumber, barcode]
          );
        } else if (body.replaceAction === 'return') {
          await pool.query(
            "UPDATE store_pending_tickets SET status = 'RETURNED', box_number = NULL WHERE store_id = ? AND box_number = ? AND barcode != ?",
            [effectiveStoreId, boxNumber, barcode]
          );
        } else {
          return res.status(400).json({
            success: false,
            error: `Box #${boxNumber} is already occupied by "${occupied[0].game_name || 'another game'}". Please select an empty box.`
          });
        }
      }

      // Check legacy active_dispensers ONLY for store_amigo (global table has no store_id)
      if (effectiveStoreId === 'store_amigo') {
        const [dispOccupied] = await pool.query(
          "SELECT * FROM active_dispensers WHERE box_number = ? AND game_name != ? AND game_name IS NOT NULL AND game_name != ''",
          [boxNumber, gameName]
        );
        if (dispOccupied.length > 0) {
          if (body.replaceAction === 'empty' || body.replaceAction === 'replace' || body.replaceAction === 'return') {
            await pool.query(
              "DELETE FROM active_dispensers WHERE box_number = ?",
              [boxNumber]
            );
          } else {
            return res.status(400).json({
              success: false,
              error: `Box #${boxNumber} is currently occupied by active dispenser pack (${dispOccupied[0].game_name}).`
            });
          }
        }
      }

      // Check if ticket exists in store_pending_tickets
      const [existing] = await pool.query(
        'SELECT * FROM store_pending_tickets WHERE store_id = ? AND barcode = ?',
        [effectiveStoreId, barcode]
      );

      if (existing.length === 0) {
        // Insert and configure in one atomic query
        await pool.query(
          `INSERT INTO store_pending_tickets (
            store_id, barcode, game_name, ticket_price, box_number, status, cashier, discovered_at, configured_at
          ) VALUES (?, ?, ?, ?, ?, 'CONFIGURED', ?, NOW(), NOW())`,
          [effectiveStoreId, barcode, gameName, ticketPrice, boxNumber, req.user?.username || 'master']
        );
      } else {
        await pool.query(
          `UPDATE store_pending_tickets 
           SET status = 'CONFIGURED', game_name = ?, ticket_price = ?, box_number = ?, configured_at = NOW()
           WHERE store_id = ? AND barcode = ?`,
          [gameName, ticketPrice, boxNumber, effectiveStoreId, barcode]
        );
      }

      const [updated] = await pool.query(
        'SELECT * FROM store_pending_tickets WHERE store_id = ? AND barcode = ?',
        [effectiveStoreId, barcode]
      );

      return res.json({
        success: true,
        persistedToDb: true,
        message: `Ticket successfully configured and assigned to Box #${boxNumber}`,
        ticket: updated[0]
      });
    }

    // Only reachable when ALLOW_JSON_ONLY_STORAGE=true in dev
    res.json({
      success: true,
      persistedToDb: false,
      message: `Ticket successfully configured and assigned to Box #${boxNumber}`,
      ticket: {
        store_id: effectiveStoreId,
        barcode,
        game_name: gameName,
        ticket_price: ticketPrice,
        box_number: boxNumber,
        status: 'CONFIGURED',
        configured_at: new Date().toISOString()
      }
    });
  } catch (err) {
    if (isFatalDbConnectionError(err)) {
      markDatabaseOffline(err);
      return res.status(503).json({ success: false, persistedToDb: false, code: 'DB_OFFLINE', error: 'Database connection lost — ticket configuration was not persisted.' });
    }
    res.status(500).json({ success: false, error: err.message });
  }
});


// Endpoint to verify cryptographic JWT validity
app.all('/api/auth/verify-token', async (req, res) => {
  const raw = req.headers['authorization'] || req.headers['x-admin-token'] || req.headers['x-store-token'] || req.query.token || req.body?.token || '';
  const token = raw.startsWith('Bearer ') ? raw.slice(7).trim() : raw.trim();
  if (!token) {
    return res.status(400).json({ valid: false, message: 'Missing token' });
  }
  const isRevoked = await isTokenRevokedAsync(token);
  if (isRevoked) {
    return res.status(401).json({ valid: false, message: 'Token has been revoked' });
  }
  const payload = verifyJWT(token);
  if (payload) {
    return res.json({ valid: true, payload });
  }
  const adminSess = await getActiveAdminSessionAsync(token);
  if (adminSess) {
    return res.json({ valid: true, payload: { ...adminSess, isAdmin: true, mode: 'ADMIN' } });
  }
  const storeSess = getActiveStoreSession(token);
  if (storeSess) {
    return res.json({ valid: true, payload: { ...storeSess, isAdmin: false, mode: 'STORE' } });
  }
  return res.status(401).json({ valid: false, message: 'Invalid or expired token' });
});

// The old static /landing/ page was retired; send old links to the site home
app.get(/^\/landing\/?$/, (req, res) => res.redirect(301, '/'));

// Serve compiled, minified production assets if dist directory exists (hides raw source files)
const distPath = path.join(__dirname, 'dist');
if (fs.existsSync(distPath)) {
  app.use(express.static(distPath, {
    dotfiles: 'ignore',
    etag: true,
    lastModified: true
  }));
}

// POS app (and its #admin views) lives under /app; the marketing site + sign in/up are the root SPA
app.get(/^\/(app|admin(?!\/signin\/?$))(\/.*)?$/, (req, res) => {
  const builtApp = path.join(distPath, 'app', 'index.html');
  res.sendFile(fs.existsSync(builtApp) ? builtApp : path.join(__dirname, 'app', 'index.html'));
});
app.get(/^\/(signin|admin\/signin|signup|reset-password)(\/.*)?$/, (req, res, next) => {
  const builtSite = path.join(distPath, 'index.html');
  if (fs.existsSync(builtSite)) return res.sendFile(builtSite);
  next();
});

// Start listening and initialize DB
const HOST = process.env.HOST || '0.0.0.0';

let server = null;
if (process.env.NO_SERVER_LISTEN !== 'true') {
  ensureAdminTestStores(getAdminState(), { persist: true });
  server = app.listen(PORT, HOST, () => {
    console.log(`🚀 LottoTrack Backend API Server running at http://${HOST}:${PORT}`);
    initDatabase().catch(err => {
      console.warn('Database initialization warning on boot:', err.message);
    }).finally(() => {
      startDbReconnectLoop();
      startEmailOutboxWorker();
      startNightlyIntegrityScheduler(() => runNightlyIntegrityCheck({
        stores: getAdminState()?.stores || [],
        loadPosStateFn: (sid) => loadExistingPosState(sid, getPosStateFilePath(sid)),
        dbPool: pool,
        isDbConnected,
        sendMailFn: sendMail,
        dataDir: DATA_DIR,
        ownerCopyEmail: process.env.OWNER_REPORT_COPY_EMAIL || ''
      }));
    });
  });
}

// Graceful shutdown handling for cloud containers (Railway SIGTERM)
process.on('SIGTERM', () => {
  console.log('SIGTERM received. Gracefully shutting down LottoTrack API server...');
  if (server) {
    server.close(async () => {
      if (pool) {
        try { await pool.end(); } catch (_) { }
      }
      process.exit(0);
    });
  } else {
    process.exit(0);
  }
});

process.on('SIGINT', () => {
  console.log('SIGINT received. Shutting down...');
  if (server) {
    server.close(async () => {
      if (pool) {
        try { await pool.end(); } catch (_) { }
      }
      process.exit(0);
    });
  } else {
    process.exit(0);
  }
});

export {
  app,
  server,
  pool,
  persistStoreComplianceToMySQL,
  getActiveAdminSession,
  getActiveAdminSessionAsync,
  isTokenRevokedAsync,
  revokeAdminTokenAsync,
  cleanExpiredRevokedTokensAsync,
  migrateCleanData,
  syncAdminStateFromDatabase,
  getAdminState,
  generateJWT,
  verifyJWT,
  revokedAdminTokens,
  activeAdminSessions,
  requireAdminRole,
  computeReportBoxSoldCount,
  buildShiftReportPersistencePayload,
  formatLocalBusinessDate,
  saveLotteryStateToDatabase,
  syncStateToNormalizedTables,
  setMockDatabaseForTest,
  isStoreEmailAutoSendEnabled,
  resolveReportRecipients,
  enqueueSavedDayReportEmail,
  enqueueSavedShiftReportEmail
};
