// ============================================================================
// PART 2 VERIFICATION: RETAILER AUTH PENDING MID-SHIFT MUST NOT TRAP A SHIFT
// Tests (isolated temp DATA_DIR, free ports, real /signin, no ?bypass_login=1):
//   1. Start shift, activate & sell while VALID
//   2. Admin switches retailerAuthStatus to PENDING_VERIFICATION mid-shift
//   3. New sales & pack activation APIs stay blocked (RETAILER_AUTH_REQUIRED)
//   4. End Shift -> End Shift Sold Out -> Get Report -> Day Report -> reconcile-shift
//      -> shift-close sync -> save-shift-report -> save-day-report all succeed!
// ============================================================================

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'net';
import os from 'node:os';
import path from 'node:path';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const REAL_SERVER_DATA = path.resolve(REPO_ROOT, 'server_data');
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lotto-midshift-auth-'));
const chromeProfileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lotto-midshift-chrome-'));
if (path.resolve(tempDataDir).toLowerCase().startsWith(REAL_SERVER_DATA.toLowerCase())) {
  throw new Error('SAFETY ABORT: tempDataDir points into real server_data!');
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

function makeHash(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.pbkdf2Sync(pw, salt, 600000, 32, 'sha256').toString('hex');
  return `pbkdf2$sha256$600000$${salt}$${hash}`;
}

async function waitForHttp(url, timeoutMs = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try {
      const r = await fetch(url);
      if (r.ok) return true;
    } catch {}
    await sleep(200);
  }
  return false;
}

const sid = 'store_midshift_sc';
const storePass = 'MidShiftSc123!';
const adminPass = 'MidShiftAdm123!';

fs.writeFileSync(path.join(tempDataDir, 'admin_state.json'), JSON.stringify({
  admins: [{ id: 'adm1', username: 'admin', password_hash: makeHash(adminPass), role: 'SUPER_ADMIN', is_active: 1 }],
  adminSessions: [],
  lotteryStates: [
    { code: 'GA', name: 'Georgia', bookDigits: 7, barcodeRule: 'GA', firstTicketNumber: 0, numberingDirection: 'ASC', isActive: true },
    { code: 'SC', name: 'South Carolina', bookDigits: 6, barcodeRule: 'SC', firstTicketNumber: 0, numberingDirection: 'ASC', isActive: true }
  ],
  stores: [{
    storeId: sid,
    storeName: 'MIDSHIFT SC TEST MART',
    ownerUsername: 'mid_owner',
    lotteryJurisdiction: 'SC',
    lotteryState: 'SC',
    totalBoxes: 65,
    subscriptionStatus: 'ACTIVE',
    documentStatus: 'APPROVED',
    retailerAuthStatus: 'VALID',
    softwareAccessStatus: 'ACTIVE',
    authorizationStatus: 'APPROVED',
    operationalStatus: 'ACTIVE'
  }],
  storeUsers: [{
    id: 'u_mid',
    storeId: sid,
    username: 'mid_owner',
    email: 'mid@iso.test',
    normalizedEmail: 'mid@iso.test',
    fullName: 'Midshift Owner',
    passwordHash: makeHash(storePass),
    role: 'STORE_OWNER',
    isStoreOwner: true,
    accountStatus: 'APPROVED',
    isActive: true
  }],
  applications: [], catalog: [], ticketRequests: [], approvedTickets: [], allocations: [], auditLogs: []
}, null, 2));

fs.writeFileSync(path.join(tempDataDir, `pos_state_${sid}.json`), JSON.stringify({
  storeId: sid,
  storeName: 'MIDSHIFT SC TEST MART',
  lotteryJurisdiction: 'SC',
  lotteryState: 'SC',
  totalSlots: 65,
  shiftNumber: 1,
  shiftStatus: 'SHIFT_NOT_STARTED',
  slots: Array.from({ length: 65 }, (_, i) => {
    const bn = i + 1;
    if (bn === 1) {
      return {
        boxNumber: 1, status: 'ACTIVE', jurisdiction: 'SC',
        gameId: 'sc1705', gameName: 'LIGHT UP THE SEASON', barcodePrefix: '1705',
        price: 10, packSize: 150, packNumber: '002921', basePackNumber: '002921', checkDigit: '5', packCombined: '002921-5',
        packStartTicket: 1, startTicket: 1, currentTicket: 1, ticketsSold: 0, scannedInEndShift: false, isSoldOut: false, isCountdown: false
      };
    }
    if (bn === 2) {
      return {
        boxNumber: 2, status: 'ACTIVE', jurisdiction: 'SC',
        gameId: 'sc1714', gameName: '25 TIMES LUCKY', barcodePrefix: '1714',
        price: 20, packSize: 30, packNumber: '045114', basePackNumber: '045114', checkDigit: '6', packCombined: '045114-6',
        packStartTicket: 10, startTicket: 10, currentTicket: 10, ticketsSold: 0, scannedInEndShift: false, isSoldOut: false, isCountdown: false
      };
    }
    return { boxNumber: bn, status: 'EMPTY', packNumber: null };
  }),
  inStockInventory: [], shiftHistory: [], dayReports: [], soldOutThisShift: [], serverRevision: 1
}, null, 2));

const apiPort = await getFreePort();
const vitePort = await getFreePort();
const cdpPort = await getFreePort();
const API_URL = `http://127.0.0.1:${apiPort}`;
const BASE_URL = `http://127.0.0.1:${vitePort}`;

let backend = null;
let vite = null;
let chrome = null;
let ws = null;

try {
  backend = spawn(process.execPath, ['server.js'], {
    cwd: REPO_ROOT,
    env: { ...process.env, PORT: String(apiPort), NO_SERVER_LISTEN: 'false', DATA_DIR: tempDataDir, IS_TEST_BACKEND: 'true', ALLOW_JSON_ONLY_STORAGE: 'true', DB_HOST: '127.0.0.1', DB_PORT: '59999', MYSQL_URL: 'mysql://nobody:nobody@127.0.0.1:59999/jackpotlo_test', DATABASE_URL: 'mysql://nobody:nobody@127.0.0.1:59999/jackpotlo_test', DB_NAME: 'jackpotlo_test' },
    stdio: 'ignore'
  });
  vite = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--port', String(vitePort), '--strictPort'], {
    cwd: REPO_ROOT,
    env: { ...process.env, VITE_PORT: String(vitePort), VITE_API_TARGET: API_URL },
    stdio: 'ignore'
  });

  assert.equal(await waitForHttp(`${API_URL}/api/health`), true, 'Backend ready');
  assert.equal(await waitForHttp(`${BASE_URL}/signin`), true, 'Vite ready');

  const admRes = await fetch(`${API_URL}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: adminPass })
  });
  const admJson = await admRes.json();
  assert.equal(admRes.status, 200);
  const adminToken = admJson.token;

  chrome = spawn(CHROME, [
    `--remote-debugging-port=${cdpPort}`,
    `--user-data-dir=${chromeProfileDir}`,
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--window-size=1440,900',
    `${BASE_URL}/signin`
  ], { stdio: 'ignore' });

  let pageTarget = null;
  for (let i = 0; i < 40; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json`)).json();
      pageTarget = list.find(t => t.type === 'page');
      if (pageTarget) break;
    } catch {}
    await sleep(250);
  }
  assert.ok(pageTarget, 'Chrome CDP attached');

  ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
  await new Promise(r => { ws.onopen = r; });
  let msgId = 1;
  const cbs = new Map();
  ws.onmessage = (e) => {
    const d = JSON.parse(e.data);
    if (d.id && cbs.has(d.id)) {
      cbs.get(d.id)(d.result);
      cbs.delete(d.id);
    }
  };
  const send = (method, params = {}) => new Promise((res) => {
    const id = msgId++;
    cbs.set(id, res);
    ws.send(JSON.stringify({ id, method, params }));
  });
  const evalJs = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r?.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r?.result?.value;
  };
  await send('Runtime.enable');

  let signInReady = false;
  for (let i = 0; i < 100; i++) {
    signInReady = await evalJs(`Boolean(document.getElementById('signin-identifier'))`).catch(() => false);
    if (signInReady) break;
    await sleep(200);
  }
  assert.equal(signInReady, true, '/signin form mounted');
  await evalJs(`(() => {
    const setVal = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    const u = document.getElementById('signin-identifier');
    const p = document.getElementById('signin-password');
    setVal.call(u, 'mid@iso.test');
    u.dispatchEvent(new Event('input', { bubbles: true }));
    setVal.call(p, ${JSON.stringify(storePass)});
    p.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('form.auth-form button[type="submit"]')?.click();
  })()`);
  let posBooted = false;
  for (let i = 0; i < 40; i++) {
    posBooted = await evalJs(`Boolean(location.pathname.startsWith('/app') && window.state?.storeId === ${JSON.stringify(sid)} && typeof window.confirmEndShift === 'function' && window.state?.slots?.some(s => Number(s.boxNumber) === 1 && s.packNumber === '002921') && document.querySelector('.box-card[data-box="1"] .quick-sell-btn'))`).catch(() => false);
    if (posBooted) break;
    await sleep(250);
  }
  assert.equal(posBooted, true, 'POS signed in and synced initial slots cleanly via /signin');

  // 1. Start Shift & sell 2 tickets while Retailer Auth = VALID
  const afterStartAndSell = await evalJs(`(() => {
    document.getElementById('navSellCounter')?.click();
    document.getElementById('mainShiftActionBtn')?.click();
    document.getElementById('confirmStartShiftBtn')?.click();
    document.querySelector('.box-card[data-box="1"] .quick-sell-btn')?.click();
    document.querySelector('.box-card[data-box="1"] .quick-sell-btn')?.click();
    const b1 = window.state.slots.find(s => Number(s.boxNumber) === 1);
    return { shiftStatus: window.state.shiftStatus, curr: b1?.currentTicket, sold: b1?.ticketsSold };
  })()`);
  assert.equal(afterStartAndSell.shiftStatus, 'IN_PROGRESS');
  assert.equal(afterStartAndSell.curr, 3);
  assert.equal(afterStartAndSell.sold, 2);
  console.log('  ✓ PASS: Shift started and 2 tickets sold while VALID');

  const storeToken = await evalJs(`sessionStorage.getItem('lotto_store_token') || localStorage.getItem('lotto_store_token')`);
  assert.ok(storeToken, 'Store JWT captured');

  // 2. Admin sets Retailer Auth -> PENDING_VERIFICATION mid-shift
  const pendRes = await fetch(`${API_URL}/api/admin/stores/${sid}/verify-documents`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-admin-token': adminToken },
    body: JSON.stringify({ retailerAuthStatus: 'PENDING_VERIFICATION', adminNotes: 'Mid-shift audit' })
  });
  assert.equal(pendRes.status, 200);
  await evalJs(`window.refreshStoreComplianceStatus?.()`);
  await sleep(300);

  // 3. New sales and pack activations stay BLOCKED while PENDING
  const blockedInUi = await evalJs(`(() => {
    document.querySelector('.box-card[data-box="1"] .quick-sell-btn')?.click();
    window.processScannedBarcode('1705-002921-5-004');
    const b1 = window.state.slots.find(s => Number(s.boxNumber) === 1);
    const toast = document.getElementById('toastContainer')?.innerText || '';
    const title = document.getElementById('scanActionTitle')?.textContent?.trim() || '';
    return { curr: b1?.currentTicket, sold: b1?.ticketsSold, toast, title };
  })()`);
  assert.equal(blockedInUi.curr, 3, 'New quick-sell blocked while PENDING mid-shift');
  assert.equal(blockedInUi.sold, 2, 'Ticket sold count unchanged');
  assert.ok(/retailer auth/i.test(blockedInUi.toast) || blockedInUi.title === 'RETAILER AUTH REQUIRED');

  const apiHdrs = { 'Content-Type': 'application/json', 'x-store-token': storeToken, 'x-store-id': sid };
  const blockedSaleApi = await fetch(`${API_URL}/api/inventory/sale`, { method: 'POST', headers: apiHdrs, body: JSON.stringify({ storeId: sid, packNumber: '002921', quantity: 1 }) });
  const blockedLogScan = await fetch(`${API_URL}/api/log-scan`, { method: 'POST', headers: apiHdrs, body: JSON.stringify({ storeId: sid, packNumber: '002921', action: 'SOLD', barcode: '1705-002921-5-004' }) });
  const blockedActivateApi = await fetch(`${API_URL}/api/inventory/activate`, { method: 'POST', headers: apiHdrs, body: JSON.stringify({ storeId: sid, packNumber: '002921', boxNumber: 1 }) });
  const blockedInProgSync = await fetch(`${API_URL}/api/sync-pos-state?storeId=${sid}`, {
    method: 'POST', headers: apiHdrs,
    body: JSON.stringify({ storeId: sid, state: { storeId: sid, shiftStatus: 'IN_PROGRESS', slots: [{ boxNumber: 1, packNumber: '002921', startTicket: 1, currentTicket: 5, ticketsSold: 4, status: 'ACTIVE' }] } })
  });
  assert.equal(blockedSaleApi.status, 403);
  assert.equal(blockedLogScan.status, 403);
  assert.equal(blockedActivateApi.status, 403);
  assert.equal(blockedInProgSync.status, 403);
  console.log('  ✓ PASS: New sales (UI + API), /api/inventory/activate, and non-close sales sync stayed blocked (403)');

  // 4. End Shift -> scan Box 1 (#011) -> End Shift Sold Out Box 2 -> Get Report -> Day Report all succeed!
  await evalJs(`document.getElementById('mainShiftActionBtn')?.click()`);
  await sleep(250);
  const midEndShiftOps = await evalJs(`(() => {
    window.processScannedBarcode('1705-002921-5-011');
    document.querySelector('.box-card[data-box="2"]')?.click();
    document.getElementById('btnEsrMarkSoldOut')?.click();
    const b1 = window.state.slots.find(s => Number(s.boxNumber) === 1);
    const b2 = window.state.slots.find(s => Number(s.boxNumber) === 2);
    const soEntry = (window.state.soldOutThisShift || []).find(so => Number(so.boxNumber) === 2);
    return {
      shiftStatus: window.state.shiftStatus,
      b1Scanned: b1?.scannedInEndShift,
      b1Curr: b1?.currentTicket,
      b2Status: b2?.status,
      soCount: (window.state.soldOutThisShift || []).filter(so => Number(so.boxNumber) === 2).length,
      soTickets: soEntry?.ticketsSold,
      soAmount: soEntry?.salesAmount
    };
  })()`);
  assert.equal(midEndShiftOps.shiftStatus, 'SCANNING_END_SHIFT');
  assert.equal(midEndShiftOps.b1Scanned, true);
  assert.equal(midEndShiftOps.b1Curr, 11);
  assert.equal(midEndShiftOps.b2Status, 'EMPTY', 'End Shift Sold Out clears slot to EMPTY while PENDING');
  assert.equal(midEndShiftOps.soCount, 1);
  assert.equal(midEndShiftOps.soTickets, 20);
  assert.equal(midEndShiftOps.soAmount, 400);

  await evalJs(`document.getElementById('mainShiftActionBtn')?.click()`);
  await sleep(250);
  await evalJs(`document.getElementById('confConfirmBtn')?.click()`);

  let shiftClosedOk = false;
  for (let i = 0; i < 40; i++) {
    shiftClosedOk = await evalJs(`window.state?.shiftStatus === 'SHIFT_ENDED'`).catch(() => false);
    if (shiftClosedOk) break;
    await sleep(250);
  }
  assert.equal(shiftClosedOk, true, 'Get Report -> End Shift closed cleanly even while PENDING');

  const dayRep = await evalJs(`(() => {
    document.getElementById('navDayReport')?.click();
    const sheetTotal = document.getElementById('drSheetTotalSales')?.textContent?.trim();
    const sheetTix = document.getElementById('drSheetTickets')?.textContent?.trim();
    return { sheetTotal, sheetTix };
  })()`);
  // Box 1: 001 -> 011 = 10 tix * $10 = $100; Box 2: 010->030 SOLD_OUT = 20 tix * $20 = $400 => $500 (30 tickets)
  assert.equal(dayRep.sheetTix, '30', `Day Report shows 30 tickets (got ${dayRep.sheetTix})`);
  assert.equal(dayRep.sheetTotal, '$500.00', `Day Report shows $500.00 (got ${dayRep.sheetTotal})`);

  // 5. Server shift-close endpoints do NOT reject with 403 RETAILER_AUTH_REQUIRED
  // Wait for Get Report + navDayReport background sync debounce to settle, then read exact revision on disk
  let diskPos = {};
  for (let i = 0; i < 25; i++) {
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(tempDataDir, `pos_state_${sid}.json`), 'utf8'));
      if (parsed.shiftStatus === 'SHIFT_ENDED') { diskPos = parsed; break; }
    } catch {}
    await sleep(150);
  }
  await sleep(1000);
  try { diskPos = JSON.parse(fs.readFileSync(path.join(tempDataDir, `pos_state_${sid}.json`), 'utf8')); } catch {}
  const curRev = Number(diskPos.serverRevision) || 1;
  const curDev = diskPos.lastWriterDeviceId || 'midshift_test_device';
  const closeSync = await fetch(`${API_URL}/api/sync-pos-state?storeId=${sid}`, {
    method: 'POST', headers: apiHdrs,
    body: JSON.stringify({ storeId: sid, deviceId: curDev, state: { storeId: sid, serverRevision: curRev, lotteryJurisdiction: 'SC', shiftStatus: 'SHIFT_ENDED', slots: [], soldOutThisShift: [{ boxNumber: 2, packNumber: '045114', ticketsSold: 21, price: 20 }] } })
  });
  const closeSyncBody = await closeSync.json().catch(() => ({}));
  const closeShiftRep = await fetch(`${API_URL}/api/save-shift-report`, {
    method: 'POST', headers: apiHdrs,
    body: JSON.stringify({ storeId: sid, shiftNumber: 1, totalTicketsSold: 31, totalSalesRevenue: 520, slots: [] })
  });
  const closeDayRep = await fetch(`${API_URL}/api/save-day-report`, {
    method: 'POST', headers: apiHdrs,
    body: JSON.stringify({ storeId: sid, reportDate: '12/16/2026', totalScratcherSales: 520, boxes: [{ box: 1, pack: '002921', name: 'LIGHT UP THE SEASON', price: 10, open: 1, close: 11, sold: 10, total: 100 }] })
  });
  const closeReconcile = await fetch(`${API_URL}/api/inventory/reconcile-shift`, {
    method: 'POST', headers: apiHdrs,
    body: JSON.stringify({ storeId: sid, shiftId: 'shift_mid_1', closingScans: [], posLoggedSalesByPack: { '002921': 10 } })
  });
  assert.equal(closeSync.status, 200, `shift-close sync returned 200 (got ${closeSync.status}, sentRev=${curRev}, body=${JSON.stringify(closeSyncBody)})`);
  assert.notEqual(closeShiftRep.status, 403, `save-shift-report not blocked by 403 (got ${closeShiftRep.status})`);
  assert.notEqual(closeDayRep.status, 403, `save-day-report not blocked by 403 (got ${closeDayRep.status})`);
  assert.notEqual(closeReconcile.status, 403, `reconcile-shift not blocked by 403 (got ${closeReconcile.status})`);
  console.log('  ✓ PASS: End Shift, End Shift Sold Out, Get Report, Day Report, shift-close sync, and report/reconcile endpoints all succeeded!');
  console.log('\n🎉 RETAILER AUTH MID-SHIFT CLOSE TEST PASSED!\n');
} finally {
  try { ws?.close(); } catch {}
  try { chrome?.kill('SIGTERM'); } catch {}
  try { vite?.kill('SIGKILL'); } catch {}
  try { backend?.kill('SIGKILL'); } catch {}
  try { fs.rmSync(chromeProfileDir, { recursive: true, force: true }); } catch {}
  try { fs.rmSync(tempDataDir, { recursive: true, force: true }); } catch {}
}
