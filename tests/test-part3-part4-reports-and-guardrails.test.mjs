/**
 * PART 3 & PART 4 — REAL CHROME E2E: REPORT RECONCILIATION, MULTI-DEVICE SYNC,
 * & COUNTER GUARD-RAIL SCREENSHOTS (GA + SC)
 *
 * Strictly isolated:
 *   - Own temp DATA_DIR (never server_data/)
 *   - In-process Express server on ephemeral port 0 + StatefulMockMysqlPool
 *   - Isolated Vite dev server on free port with VITE_API_TARGET -> ephemeral API port
 *   - Real /signin login (zero ?bypass_login=1)
 *   - Throws & captures 1 PNG screenshot per guard-rail message into artifacts dir
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';

const ARTIFACT_DIR = 'C:/Users/Admin/.gemini/antigravity/brain/e5d66af5-2b32-406b-b7b2-c5318eae9544';
const CHROME_EXE = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

async function findFreePort() {
  return await new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const p = srv.address().port;
      srv.close(() => resolve(p));
    });
  });
}

async function waitForHttp(url, timeoutMs = 25000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await fetch(url);
      if (r.ok || r.status === 304) return true;
    } catch {}
    await sleep(200);
  }
  return false;
}

function hashPasswordForTest(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.pbkdf2Sync(password, salt, 100000, 64, 'sha512').toString('hex');
  return `pbkdf2$sha512$100000$${salt}$${hash}`;
}

// 1. Configure temp DATA_DIR & StatefulMockMysqlPool BEFORE importing server.js
const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lotto-p34-e2e-'));
process.env.DATA_DIR = tempDataDir;
process.env.NO_SERVER_LISTEN = 'true';
process.env.IS_TEST_BACKEND = 'true';
process.env.ALLOW_JSON_ONLY_STORAGE = 'false';
process.env.DB_HOST = '127.0.0.1';
process.env.DB_PORT = '59999';
process.env.DB_NAME = 'jackpotlo_test';
process.env.MYSQL_URL = 'mysql://nobody:nobody@127.0.0.1:59999/jackpotlo_test';
process.env.DATABASE_URL = 'mysql://nobody:nobody@127.0.0.1:59999/jackpotlo_test';
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test_only_p34_secret_' + crypto.randomBytes(16).toString('hex');

const PASS_GA = 'P34TestGa#2026';
const PASS_SC = 'P34TestSc#2026';

const adminSeed = {
  lotteryStates: [
    { code: 'GA', name: 'Georgia', bookDigits: 7, readerMode: 'GA_7', ticketsPerPack: 100, firstTicketNumber: 0, numberingDirection: 'ASC', active: true, showAtSignup: true },
    { code: 'SC', name: 'South Carolina', bookDigits: 6, readerMode: 'SC_6_CHECK', ticketsPerPack: 100, firstTicketNumber: 0, numberingDirection: 'ASC', active: true, showAtSignup: true }
  ],
  stores: [
    {
      id: 'store_p34_ga',
      storeId: 'store_p34_ga',
      storeName: 'P34 TEST STORE GA',
      name: 'P34 TEST STORE GA',
      ownerName: 'P34 Owner GA',
      ownerUsername: 'p34_ga_owner',
      ownerEmail: 'p34_ga@test.local',
      reportEmail: 'owner_ga@test.local',
      retailerNumber: 'GA-P3401',
      address: '100 Test Ln, Dawson, GA',
      phone: '(555) 340-0001',
      totalBoxes: 65,
      status: 'ACTIVE',
      authorizationStatus: 'VALID',
      operationalStatus: 'ACTIVE',
      lotteryJurisdiction: 'GA',
      lotteryState: 'GA',
      tokenVersion: 1
    },
    {
      id: 'store_p34_sc',
      storeId: 'store_p34_sc',
      storeName: 'P34 TEST STORE SC',
      name: 'P34 TEST STORE SC',
      ownerName: 'P34 Owner SC',
      ownerUsername: 'p34_sc_owner',
      ownerEmail: 'p34_sc@test.local',
      reportEmail: 'owner_sc@test.local',
      retailerNumber: 'SC-P3401',
      address: '200 Test Ln, Columbia, SC',
      phone: '(555) 340-0002',
      totalBoxes: 65,
      status: 'ACTIVE',
      authorizationStatus: 'VALID',
      operationalStatus: 'ACTIVE',
      lotteryJurisdiction: 'SC',
      lotteryState: 'SC',
      tokenVersion: 1
    }
  ],
  storeUsers: [
    {
      id: 'usr_p34_ga',
      storeId: 'store_p34_ga',
      username: 'p34_ga_owner',
      email: 'p34_ga@test.local',
      passwordHash: hashPasswordForTest(PASS_GA),
      fullName: 'P34 Owner GA',
      role: 'Owner',
      accountStatus: 'APPROVED',
      isActive: true
    },
    {
      id: 'usr_p34_sc',
      storeId: 'store_p34_sc',
      username: 'p34_sc_owner',
      email: 'p34_sc@test.local',
      passwordHash: hashPasswordForTest(PASS_SC),
      fullName: 'P34 Owner SC',
      role: 'Owner',
      accountStatus: 'APPROVED',
      isActive: true
    }
  ],
  applications: [],
  auditLogs: []
};
fs.writeFileSync(path.join(tempDataDir, 'admin_state.json'), JSON.stringify(adminSeed, null, 2), 'utf8');

class E2EMockMysqlPool {
  constructor() {
    this.shiftReports = [];
    this.shiftBoxSales = [];
    this.dailyReports = [];
    this.dayBoxSales = [];
    this.auditLogs = [];
    this.storePosState = new Map();
    this.nextShiftId = 1;
    this.nextDayId = 1;
  }

  async getConnection() {
    const self = this;
    return {
      async beginTransaction() {},
      async commit() {},
      async rollback() {},
      release() {},
      async query(sql, params = []) {
        return self.query(sql, params);
      }
    };
  }

  async query(sql, params = []) {
    const upper = String(sql).trim().toUpperCase();
    if (/^(CREATE|ALTER|START TRANSACTION|COMMIT|ROLLBACK|SET|USE)/i.test(upper) || upper.includes('INFORMATION_SCHEMA') || upper.startsWith('SHOW ')) {
      return [[], []];
    }
    if (upper.startsWith('SELECT COUNT(*)')) return [[{ c: 0, cnt: 0 }], []];
    if (upper.startsWith('SELECT STATE_DATA, UPDATED_AT FROM STORE_POS_STATE')) {
      const rec = this.storePosState.get(params[0]);
      return [rec ? [{ state_data: rec.state_data, updated_at: rec.updated_at }] : [], []];
    }
    if (upper.startsWith('SELECT STATE_DATA FROM STORE_POS_STATE')) {
      const rec = this.storePosState.get(params[0]);
      return [rec ? [{ state_data: rec.state_data }] : [], []];
    }
    if (upper.startsWith('INSERT INTO STORE_POS_STATE') || upper.startsWith('INSERT IGNORE INTO STORE_POS_STATE')) {
      const [sid, data] = params;
      this.storePosState.set(sid, { state_data: data, updated_at: new Date().toISOString() });
      return [{ affectedRows: 1 }, []];
    }
    if (upper.startsWith('SELECT ID FROM SHIFT_REPORTS')) {
      const [sid, cid] = params;
      const found = this.shiftReports.find(r => r.store_id === sid && r.client_report_id === cid);
      return [found ? [{ id: found.id }] : [], []];
    }
    if (upper.startsWith('SELECT ID FROM DAILY_REPORTS')) {
      const [sid, cid] = params;
      const found = this.dailyReports.find(r => r.store_id === sid && r.client_report_id === cid);
      return [found ? [{ id: found.id }] : [], []];
    }
    if (upper.startsWith('INSERT INTO SHIFT_REPORTS')) {
      const [
        shift_number, shift_date, cashier, total_tickets_sold, total_sales_revenue,
        online_sales, cashes, online_cashes, drawer_float, actual_cash_counted, expected_cash,
        drawer_over_short, slots_snapshot, sold_out_snapshot, lottery_jurisdiction, started_at, ended_at, store_id, client_report_id
      ] = params;
      if (client_report_id && this.shiftReports.some(r => r.store_id === store_id && r.client_report_id === client_report_id)) {
        const err = new Error('Duplicate');
        err.code = 'ER_DUP_ENTRY';
        throw err;
      }
      const id = this.nextShiftId++;
      this.shiftReports.push({
        id, shift_number, shift_date, cashier, total_tickets_sold, total_sales_revenue,
        online_sales, cashes, online_cashes, drawer_float, actual_cash_counted, expected_cash,
        drawer_over_short, slots_snapshot, sold_out_snapshot, lottery_jurisdiction, started_at, ended_at, store_id, client_report_id
      });
      return [{ insertId: id, affectedRows: 1 }, []];
    }
    if (upper.startsWith('INSERT INTO SHIFT_BOX_SALES')) {
      const [
        shift_id, shift_number, date, box_number, game_name, game_number, pack_number,
        ticket_price, start_ticket, close_ticket, tickets_sold, sales_amount,
        is_countdown, is_sold_out, is_returned, is_full_book_sale
      ] = params;
      this.shiftBoxSales.push({
        shift_id, shift_number, date, box_number, game_name, game_number, pack_number,
        ticket_price, start_ticket, close_ticket, tickets_sold, sales_amount,
        is_countdown, is_sold_out, is_returned, is_full_book_sale: is_full_book_sale || 0
      });
      return [{ insertId: this.shiftBoxSales.length, affectedRows: 1 }, []];
    }
    if (upper.startsWith('INSERT INTO DAILY_REPORTS')) {
      const [
        report_date, report_time, user_id, store_name, total_scratcher_sales,
        online_sales, cashes, online_cashes, total_sales, net_balance, boxes_data, store_id, lottery_jurisdiction, client_report_id
      ] = params;
      if (client_report_id && this.dailyReports.some(r => r.store_id === store_id && r.client_report_id === client_report_id)) {
        const err = new Error('Duplicate');
        err.code = 'ER_DUP_ENTRY';
        throw err;
      }
      const id = this.nextDayId++;
      this.dailyReports.push({
        id, report_date, report_time, user_id, store_name, total_scratcher_sales,
        online_sales, cashes, online_cashes, total_sales, net_balance, boxes_data, store_id, lottery_jurisdiction, client_report_id
      });
      return [{ insertId: id, affectedRows: 1 }, []];
    }
    if (upper.startsWith('INSERT INTO DAY_BOX_SALES')) {
      const [
        report_id, date, box_number, game_name, pack_number, ticket_price,
        opening_ticket, closing_ticket, tickets_sold, sales_amount, is_full_book_sale
      ] = params;
      this.dayBoxSales.push({
        report_id, date, box_number, game_name, pack_number, ticket_price,
        opening_ticket, closing_ticket, tickets_sold, sales_amount, is_full_book_sale: is_full_book_sale || 0
      });
      return [{ insertId: this.dayBoxSales.length, affectedRows: 1 }, []];
    }
    if (upper.startsWith('INSERT INTO AUDIT_LOGS')) {
      const [id, store_id, admin_username, action_type, target_entity, target_id, details] = params;
      let parsed = null;
      try { parsed = JSON.parse(details); } catch {}
      this.auditLogs.push({ id, store_id, admin_username, action_type, target_entity, target_id, details, parsed });
      return [{ insertId: this.auditLogs.length, affectedRows: 1 }, []];
    }
    return [[], []];
  }
}

const serverMod = await import('../server.js');
const { app, setMockDatabaseForTest } = serverMod;
const mockPool = new E2EMockMysqlPool();
setMockDatabaseForTest(mockPool, true);

const apiServer = http.createServer(app);
await new Promise(resolve => apiServer.listen(0, '127.0.0.1', resolve));
const API_PORT = apiServer.address().port;
const VITE_PORT = await findFreePort();
const BASE_URL = `http://127.0.0.1:${VITE_PORT}`;

const npxCmd = process.platform === 'win32' ? 'npx.cmd' : 'npx';
const viteProc = spawn(npxCmd, ['vite', '--port', String(VITE_PORT), '--strictPort'], {
  cwd: path.resolve('.'),
  env: { ...process.env, VITE_API_TARGET: `http://127.0.0.1:${API_PORT}`, VITE_PORT: String(VITE_PORT) },
  stdio: ['ignore', 'pipe', 'pipe'],
  shell: process.platform === 'win32'
});

const chromeProcs = [];
const chromeDirs = [];

async function launchChromeSession(url) {
  const cPort = await findFreePort();
  const cDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lotto-p34-chrome-'));
  chromeDirs.push(cDir);
  const proc = spawn(CHROME_EXE, [
    `--remote-debugging-port=${cPort}`,
    `--user-data-dir=${cDir}`,
    '--headless=new',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-gpu',
    '--window-size=1440,920',
    url
  ], { stdio: 'ignore' });
  chromeProcs.push(proc);

  let targetWs = null;
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${cPort}/json`);
      const list = await r.json();
      const page = list.find(t => t.type === 'page' && t.webSocketDebuggerUrl);
      if (page) { targetWs = page.webSocketDebuggerUrl; break; }
    } catch {}
    await sleep(200);
  }
  assert.ok(targetWs, 'Chrome CDP websocket became ready');

  const ws = new WebSocket(targetWs);
  await new Promise(res => { ws.onopen = res; });
  let seq = 1;
  const pending = new Map();
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const p = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) p.rej(new Error(JSON.stringify(msg.error)));
      else p.res(msg.result);
    }
  };
  const send = (method, params = {}) => new Promise((res, rej) => {
    const id = seq++;
    const timer = setTimeout(() => {
      if (pending.has(id)) {
        pending.delete(id);
        rej(new Error(`CDP timeout on ${method}`));
      }
    }, 15000);
    pending.set(id, {
      res: (v) => { clearTimeout(timer); res(v); },
      rej: (e) => { clearTimeout(timer); rej(e); }
    });
    ws.send(JSON.stringify({ id, method, params }));
  });
  const evalJs = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r?.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text || 'Eval error');
    return r?.result?.value;
  };
  await send('Runtime.enable');
  await send('Page.enable');

  return {
    ws,
    send,
    evalJs,
    close: async () => {
      try { ws.close(); } catch {}
      try { proc.kill('SIGKILL'); } catch {}
    },
    screenshot: async (filename) => {
      await sleep(200);
      await send('Page.bringToFront').catch(() => {});
      const cap = await send('Page.captureScreenshot', { format: 'png', fromSurface: true });
      const outPath = path.join(ARTIFACT_DIR, filename);
      fs.writeFileSync(outPath, Buffer.from(cap.data, 'base64'));
      console.log(`  📸 Saved ${filename} (${Buffer.from(cap.data, 'base64').length} bytes)`);
      return outPath;
    }
  };
}

async function signInRealChrome(cdp, usernameOrEmail, password, expectedStoreId) {
  await cdp.send('Page.navigate', { url: `${BASE_URL}/app/` });
  let formReady = false;
  for (let i = 0; i < 60; i++) {
    formReady = await cdp.evalJs(`Boolean(document.getElementById('signin-identifier') && document.getElementById('signin-password'))`).catch(() => false);
    if (formReady) break;
    await sleep(200);
  }
  assert.equal(formReady, true, 'Real /signin form rendered');

  await cdp.evalJs(`(() => {
    const setVal = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    const u = document.getElementById('signin-identifier');
    const p = document.getElementById('signin-password');
    setVal.call(u, ${JSON.stringify(usernameOrEmail)});
    u.dispatchEvent(new Event('input', { bubbles: true }));
    setVal.call(p, ${JSON.stringify(password)});
    p.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('form.auth-form button[type="submit"]')?.click();
  })()`);

  let posReady = false;
  for (let i = 0; i < 60; i++) {
    posReady = await cdp.evalJs(`(() => location.pathname.startsWith('/app') && window.state?.storeId === ${JSON.stringify(expectedStoreId)} && typeof window.processScannedBarcode === 'function')()`).catch(() => false);
    if (posReady) break;
    await sleep(200);
  }
  if (!posReady) {
    const diag = await cdp.evalJs(`({ href: location.href, sid: window.state?.storeId, hasProcess: typeof window.processScannedBarcode, authErr: document.querySelector('.auth-error,.error-banner')?.textContent || null })`).catch(e => ({ err: e.message }));
    console.error('POS login diag:', diag);
  }
  assert.equal(posReady, true, `Signed in cleanly into ${expectedStoreId}`);
}

async function scanBarcodeDom(cdp, code) {
  let hasInp = false;
  for (let i = 0; i < 20; i++) {
    hasInp = await cdp.evalJs(`Boolean(document.getElementById('barcodeInput'))`).catch(() => false);
    if (hasInp) break;
    await sleep(150);
  }
  if (!hasInp) {
    const d = await cdp.evalJs(`({ href: location.href, title: document.title, len: document.body?.innerHTML?.length })`).catch(e => ({ e: e.message }));
    throw new Error(`barcodeInput missing on ${d.href} (${JSON.stringify(d)})`);
  }
  await cdp.evalJs(`(() => {
    const inp = document.getElementById('barcodeInput');
    inp.focus();
    inp.value = ${JSON.stringify(code)};
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }));
  })()`);
  await sleep(220);
}

try {
  assert.equal(await waitForHttp(`${BASE_URL}/app/`, 25000), true, 'Vite ready');
  console.log(`Isolated E2E ready: API=127.0.0.1:${API_PORT}, VITE=${BASE_URL}`);

  // =========================================================================
  // PART 3A: GEORGIA REAL CHROME E2E — MULTI-SHIFT, SOLD OUT, SAME-BOX
  // REPLACEMENT, NOT-IN-BOX FULL BOOK SALE, UNDO, MANUAL CORRECTION, RELOAD,
  // SECOND DEVICE RESTORE, & EMAIL + DB CONSISTENCY
  // =========================================================================
  console.log('\n=== PART 3A: GA FULL MULTI-SHIFT RECONCILIATION & SECOND-DEVICE SYNC ===');
  const gaCdp = await launchChromeSession(`${BASE_URL}/app/`);
  await signInRealChrome(gaCdp, 'p34_ga_owner', PASS_GA, 'store_p34_ga');

  // Ensure Shift #1 open cleanly
  await gaCdp.evalJs(`(() => {
    if (window.state.shiftStatus !== 'IN_PROGRESS') {
      document.getElementById('mainShiftActionBtn')?.click();
    }
  })()`);
  await sleep(250);
  await gaCdp.evalJs(`(() => {
    if (document.getElementById('startShiftHandoverView')?.style.display !== 'none') {
      document.getElementById('btnConfirmStartShiftHandover')?.click();
    } else if (document.getElementById('confirmStartShiftBtn')) {
      const m = document.getElementById('startShiftModal');
      if (m && m.open) document.getElementById('confirmStartShiftBtn').click();
    }
  })()`);
  await sleep(250);

async function scanAndEnsureSetBox(cdp, code) {
  await scanBarcodeDom(cdp, code);
  const detailsOpen = await cdp.evalJs(`Boolean(document.getElementById('setTicketDetailsModal')?.open)`);
  if (detailsOpen) {
    await cdp.evalJs(`document.getElementById('btnTicketDetailsNext')?.click()`);
    // Wait past the 1-second duplicate-scan guard before scanning the same book again for Set Box
    await sleep(1100);
    await scanBarcodeDom(cdp, code);
  }
  const sbOpen = await cdp.evalJs(`Boolean(document.getElementById('setBoxModal')?.open)`);
  if (!sbOpen) {
    const scanDiag = await cdp.evalJs(`({
      shiftStatus: window.state?.shiftStatus,
      openDialogs: Array.from(document.querySelectorAll('dialog[open]')).map(d => d.id),
      title: document.getElementById('scanActionTitle')?.textContent,
      disp: document.getElementById('lastScanDisplay')?.textContent
    })`);
    console.error('scanAndEnsureSetBox diag:', scanDiag);
  }
  assert.equal(sbOpen, true, `Set Box modal opened for ${code}`);
}

  // 1) Scan GA Pack A (#1422 50X MONEY $10, 30-pack, pack 0123456, tkt 000) -> Box 1
  await scanAndEnsureSetBox(gaCdp, '14220123456000029');
  await gaCdp.evalJs(`(() => {
    const bInp = document.getElementById('setBoxNumberInput');
    bInp.value = '1';
    bInp.dispatchEvent(new Event('input', { bubbles: true }));
    document.getElementById('btnSetBoxConfirm')?.click();
  })()`);
  await sleep(250);

  // Mark Box 1 Pack A as Sold Out pre-EndShift (via slot detail modal -> #btnEsrMarkSoldOut or #btnMarkPackSoldOut)
  // Trigger Sold Out on Box 1 directly through the Box popup (#btnEsrMarkSoldOut / End Shift path or box card):
  // Let's open Box 1 info modal by scanning in End Shift OR clicking box 1 slot card!
  await gaCdp.evalJs(`(() => {
    const card = document.querySelector('[data-box="1"], .box-card[data-box-number="1"]');
    card?.click();
  })()`);
  await sleep(200);
  const packAMarked = await gaCdp.evalJs(`(() => {
    const btnSo = document.getElementById('btnMarkPackSoldOut');
    if (btnSo && btnSo.offsetParent !== null) { btnSo.click(); return 'btnMarkPackSoldOut'; }
    return null;
  })()`);
  assert.equal(packAMarked, 'btnMarkPackSoldOut', 'Pack A marked Sold Out cleanly via Box popup');
  await sleep(250);

  // 2) Same-box replacement in Box 1 with SAME game (#1422 50X MONEY, pack 0223456, tkt 000)
  await scanAndEnsureSetBox(gaCdp, '14220223456000029');
  await gaCdp.evalJs(`(() => {
    const bInp = document.getElementById('setBoxNumberInput');
    bInp.value = '1';
    bInp.dispatchEvent(new Event('input', { bubbles: true }));
    document.getElementById('btnSetBoxConfirm')?.click();
  })()`);
  await sleep(250);

  // 3) Add Pack C (#1898 CROSS WORD $3, 100-pack, pack 0345678, tkt 000) -> Box 2 (unscanned carry-forward = 0)
  await scanAndEnsureSetBox(gaCdp, '18980345678000099');
  await gaCdp.evalJs(`(() => {
    const bInp = document.getElementById('setBoxNumberInput');
    bInp.value = '2';
    bInp.dispatchEvent(new Event('input', { bubbles: true }));
    document.getElementById('btnSetBoxConfirm')?.click();
  })()`);
  await sleep(250);

  // 4) Not in box (Full Book Sale) on Pack D (#1322 LOTERIA $2, 150-pack, pack 0456789, tkt 000) = 150 tix / $300
  await scanAndEnsureSetBox(gaCdp, '13220456789000149');
  await gaCdp.evalJs(`document.getElementById('btnSetBoxFullBookSale')?.click()`);
  await sleep(250);

  // 5) Test UNDO on a second Full Book Sale Pack E (#1898 CROSS WORD $3, 100-pack, pack 0555555, tkt 000)
  await scanAndEnsureSetBox(gaCdp, '18980555555000099');
  await gaCdp.evalJs(`document.getElementById('btnSetBoxFullBookSale')?.click()`);
  await sleep(200);
  let fbsCount = await gaCdp.evalJs(`(window.state.soldOutThisShift || []).filter(x => x.isFullBookSale).length`);
  assert.equal(fbsCount, 2, 'Two full book sales recorded before Undo');
  await gaCdp.evalJs(`document.getElementById('undoActionBtn')?.click()`);
  await sleep(200);
  fbsCount = await gaCdp.evalJs(`(window.state.soldOutThisShift || []).filter(x => x.isFullBookSale).length`);
  assert.equal(fbsCount, 1, 'Undo reversed Pack E Full Book Sale');

  // 6) Enter End Shift, scan Box 1 Pack B at #005 (5 tickets = $50), leave Box 2 unscanned carry-forward, Get Report!
  await gaCdp.evalJs(`document.getElementById('mainShiftActionBtn')?.click()`);
  await sleep(250);
  await scanBarcodeDom(gaCdp, '14220223456005024');
  await sleep(250);

  // Enter Get Report modal (`mainShiftActionBtn` now says "Get Report"), confirm without checking Box 2
  await gaCdp.evalJs(`document.getElementById('mainShiftActionBtn')?.click()`);
  await sleep(300);
  await gaCdp.evalJs(`(() => {
    const setVal = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    const onl = document.getElementById('inputManualOnlineSales');
    const csh = document.getElementById('confTerminalCashes');
    const ocsh = document.getElementById('confTerminalOnlineCashes');
    if (onl) { setVal.call(onl, '60'); onl.dispatchEvent(new Event('input', { bubbles: true })); }
    if (csh) { setVal.call(csh, '40'); csh.dispatchEvent(new Event('input', { bubbles: true })); }
    if (ocsh) { setVal.call(ocsh, '10'); ocsh.dispatchEvent(new Event('input', { bubbles: true })); }
    document.getElementById('confConfirmBtn')?.click();
  })()`);

  // Wait for calculating animation / Shift Report section + server sync
  let shift1Ready = false;
  for (let i = 0; i < 60; i++) {
    shift1Ready = await gaCdp.evalJs(`window.state?.shiftStatus === 'SHIFT_ENDED' && document.getElementById('shiftClosedReportSection')?.style.display !== 'none'`).catch(() => false);
    if (shift1Ready) break;
    await sleep(250);
  }
  assert.equal(shift1Ready, true, 'Shift #1 report closed and displayed');
  await sleep(400); // allow saveShiftReportToDB + sync to settle

  const sr1 = await gaCdp.evalJs(`window.buildShiftReportData(window.state.slots, window.state.soldOutThisShift, { targetDate: null })`);
  assert.equal(sr1.totalTickets, 185, 'Shift 1 total tickets = 30 (Pack A) + 5 (Pack B) + 150 (Pack D FBS)');
  assert.equal(round2(sr1.totalAmount), 650, 'Shift 1 total amount = $300 + $50 + $300 = $650');

  // 7) Start Shift 2 (archives Shift #1 and invokes saveShiftReportToDB -> Mock MySQL shift_reports + shift_box_sales),
  //    then scan Box 1 Pack B closing at #008 (+3 tickets = $30), Get Report!
  await gaCdp.evalJs(`document.getElementById('btnStartNewShift')?.click()`);
  await sleep(250);
  await gaCdp.evalJs(`document.getElementById('btnConfirmStartShiftHandover')?.click()`);
  for (let i = 0; i < 30; i++) {
    if (mockPool.shiftReports.some(r => r.store_id === 'store_p34_ga' && Number(r.total_tickets_sold) === 185 && round2(r.total_sales_revenue) === 650)) break;
    await sleep(150);
  }
  assert.ok(mockPool.shiftReports.some(r => r.store_id === 'store_p34_ga' && Number(r.total_tickets_sold) === 185 && round2(r.total_sales_revenue) === 650),
    'Mock MySQL shift_reports recorded 185 tickets / $650');
  const lastShiftRow = mockPool.shiftReports.filter(r => r.store_id === 'store_p34_ga').slice(-1)[0];
  const dbShift1Boxes = mockPool.shiftBoxSales.filter(b => b.shift_id === lastShiftRow.id);
  const dbShift1SumTix = dbShift1Boxes.reduce((a, b) => a + Number(b.tickets_sold || 0), 0);
  const dbShift1SumAmt = round2(dbShift1Boxes.reduce((a, b) => a + Number(b.sales_amount || 0), 0));
  assert.equal(dbShift1SumTix, 185, 'DB shift_box_sales ticket sum = 185');
  assert.equal(dbShift1SumAmt, 650, 'DB shift_box_sales amount sum = $650');
  await sleep(200);
  await gaCdp.evalJs(`document.getElementById('mainShiftActionBtn')?.click()`);
  await sleep(250);
  await scanBarcodeDom(gaCdp, '14220223456008021');
  await sleep(200);
  await gaCdp.evalJs(`document.getElementById('mainShiftActionBtn')?.click()`);
  await sleep(250);
  await gaCdp.evalJs(`document.getElementById('confConfirmBtn')?.click()`);

  let shift2Ready = false;
  for (let i = 0; i < 60; i++) {
    shift2Ready = await gaCdp.evalJs(`window.state?.shiftStatus === 'SHIFT_ENDED' && window.state?.shiftNumber === 2`).catch(() => false);
    if (shift2Ready) break;
    await sleep(250);
  }
  assert.equal(shift2Ready, true, 'Shift #2 closed cleanly');
  await sleep(400);

  // 8) Navigate to Day Report, verify 188 / $680, apply Manual Correction (Box 1 Pack B close 008 -> 007 with reason),
  // email manager, verify DB/Screen/Day Settlement/Email all match 187 / $670!
  await gaCdp.evalJs(`document.getElementById('navDayReport')?.click()`);
  await sleep(300);

  const dayBeforeText = await gaCdp.evalJs(`document.getElementById('drInstantSalesVal')?.textContent || document.body.innerText`);
  assert.ok(dayBeforeText.includes('680') || dayBeforeText.includes('$680.00'), 'Day Report shows $680.00 before manual correction');

  await gaCdp.evalJs(`document.getElementById('drBtnCorrectReport')?.click()`);
  await sleep(250);
  await gaCdp.evalJs(`(() => {
    const sel = document.getElementById('crBoxSelect');
    const opt = Array.from(sel.options).find(o => o.textContent.includes('0223456'));
    if (!opt) throw new Error('Pack 0223456 option not found in crBoxSelect');
    sel.value = opt.value;
    sel.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await sleep(150);
  await gaCdp.evalJs(`(() => {
    const setVal = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    const cInp = document.getElementById('crClosingPosInput');
    const rInp = document.getElementById('crReasonInput');
    setVal.call(cInp, '7');
    cInp.dispatchEvent(new Event('input', { bubbles: true }));
    setVal.call(rInp, 'Customer verified ticket 007 on top');
    rInp.dispatchEvent(new Event('input', { bubbles: true }));
    document.getElementById('btnCrSave')?.click();
  })()`);
  await sleep(400);

  // Trigger Email Day Report -> /api/reports/send-email -> audit_logs
  await gaCdp.evalJs(`document.getElementById('drBtnEmailManager')?.click()`);
  await sleep(200);
  await gaCdp.evalJs(`(() => {
    const to = document.getElementById('drEmailRecipientInput');
    if (to && !to.value) to.value = 'owner_ga@test.local';
    document.getElementById('btnSendDayReportEmail')?.click();
  })()`);
  await sleep(500);

  const emailLog = mockPool.auditLogs.filter(l => l.store_id === 'store_p34_ga' && l.action_type === 'REPORT_EMAIL_SENT').slice(-1)[0];
  assert.ok(emailLog && emailLog.parsed?.reportSummary, 'Email reportSummary captured in server audit_logs');
  assert.equal(emailLog.parsed.reportSummary.totalTicketsSold, 187, 'Email reportSummary tickets = 187');
  assert.equal(round2(emailLog.parsed.reportSummary.totalSalesRevenue), 670, 'Email reportSummary instant sales = $670');

  // Open Reports -> Daily Report -> Full Day Report Modal to trigger saveDayReportToDB -> Mock MySQL daily_reports + day_box_sales
  await gaCdp.evalJs(`document.getElementById('navHistory')?.click()`);
  await sleep(250);
  await gaCdp.evalJs(`document.getElementById('btnSwitchDailyReport')?.click()`);
  await sleep(250);
  await gaCdp.evalJs(`document.getElementById('btnDailyRepViewFull')?.click()`);
  for (let i = 0; i < 30; i++) {
    if (mockPool.dailyReports.some(r => r.store_id === 'store_p34_ga' && round2(r.total_scratcher_sales) === 670)) break;
    await sleep(150);
  }
  assert.ok(mockPool.dailyReports.some(r => r.store_id === 'store_p34_ga' && round2(r.total_scratcher_sales) === 670),
    'Mock DB daily_reports persisted $670.00 after manual correction');
  const lastDayRow = mockPool.dailyReports.filter(r => r.store_id === 'store_p34_ga' && round2(r.total_scratcher_sales) === 670).slice(-1)[0];
  const dbDayBoxes = mockPool.dayBoxSales.filter(b => b.report_id === lastDayRow.id);
  const dbDayTix = dbDayBoxes.reduce((a, b) => a + Number(b.tickets_sold || 0), 0);
  const dbDayAmt = round2(dbDayBoxes.reduce((a, b) => a + Number(b.sales_amount || 0), 0));
  assert.equal(dbDayTix, 187, 'DB day_box_sales ticket sum = 187');
  assert.equal(dbDayAmt, 670, 'DB day_box_sales amount sum = $670');
  await gaCdp.evalJs(`document.getElementById('dayReportModal')?.close?.()`);
  await sleep(150);

  // Check Day Settlement modal DOM matches 187 / $670
  const settleCheck = await gaCdp.evalJs(`(() => {
    const saved = window.openShiftReportModal;
    delete window.openShiftReportModal;
    let out = null;
    try {
      const m = document.getElementById('daySettlementModal');
      if (window.openDaySettlementModal) {
        window.openDaySettlementModal();
        out = {
          tickets: document.getElementById('dsKpiTickets')?.textContent,
          sales: document.getElementById('dsKpiTotalSales')?.textContent,
          expected: document.getElementById('dsExpectedCashVal')?.textContent
        };
        if (m && m.close) m.close();
      }
    } finally {
      if (saved) window.openShiftReportModal = saved;
    }
    return out;
  })()`);
  if (settleCheck) {
    assert.equal(Number(settleCheck.tickets), 187, 'Day Settlement KPI tickets = 187');
    assert.ok(String(settleCheck.sales).includes('670.00'), 'Day Settlement KPI sales = $670.00');
  }

  // Wait for debounced POS state sync to persist manual correction to server before reload + second device check
  for (let i = 0; i < 40; i++) {
    const rec = mockPool.storePosState.get('store_p34_ga');
    const jsonFile = path.join(tempDataDir, 'pos_state_store_p34_ga.json');
    const hasFileCorr = fs.existsSync(jsonFile) && fs.readFileSync(jsonFile, 'utf8').includes('Customer verified ticket 007');
    const hasDbCorr = rec && String(rec.state_data || '').includes('Customer verified ticket 007');
    if (hasFileCorr || hasDbCorr) break;
    await sleep(150);
  }

  // Reload Device 1 -> confirm 187 / $670 preserved
  await gaCdp.send('Page.reload', { ignoreCache: false });
  await sleep(800);
  const afterReload = await gaCdp.evalJs(`window.getScreenDayReportData ? window.getScreenDayReportData(window.state, { showEmptyBoxes: false }) : null`);
  assert.equal(afterReload?.totalTickets, 187, 'Device 1 after reload tickets = 187');
  assert.equal(round2(afterReload?.totalInstantSales), 670, 'Device 1 after reload sales = $670');

  // Second Device (brand new Chrome profile / zero localStorage!) -> real /signin -> restores 187 / $670
  const gaDevice2 = await launchChromeSession(`${BASE_URL}/app/`);
  await signInRealChrome(gaDevice2, 'p34_ga_owner', PASS_GA, 'store_p34_ga');
  await sleep(600);
  const dev2Day = await gaDevice2.evalJs(`window.getScreenDayReportData ? window.getScreenDayReportData(window.state, { showEmptyBoxes: false }) : null`);
  assert.equal(dev2Day?.totalTickets, 187, 'Second Device restored tickets = 187 from server');
  assert.equal(round2(dev2Day?.totalInstantSales), 670, 'Second Device restored sales = $670 from server');
  await gaDevice2.close();
  console.log('✓ Part 3A GA Multi-Shift + Same-Box Replacement + FBS + Undo + Manual Correction + Reload + Second Device + DB/Email verified!');

  // =========================================================================
  // PART 4: TRIGGER EVERY COUNTER GUARD RAIL & CAPTURE PNG SCREENSHOTS
  // =========================================================================
  console.log('\n=== PART 4: COUNTER GUARD RAILS + SCREENSHOTS ===');
  await gaCdp.evalJs(`(() => {
    // Navigate back to Sell Counter & start a clean active shift on Box 1 (#1422 30-pack) & Box 3
    document.getElementById('navSellCounter')?.click();
  })()`);
  await sleep(250);
  await gaCdp.evalJs(`(() => {
    if (window.state.shiftStatus !== 'IN_PROGRESS') {
      document.getElementById('btnStartNewShift')?.click();
    }
  })()`);
  await sleep(200);
  await gaCdp.evalJs(`document.getElementById('btnConfirmStartShiftHandover')?.click()`);
  await sleep(250);

  // Setup Box 1 with fresh pack 0666666 opened at #015 (startTicket = 15, currentTicket = 15, packCumulativeSoldBase = 0)
  // Using UI + realistic state setup cleanly so guard rails test exact UI handlers:
  await gaCdp.evalJs(`(() => {
    const b1 = window.state.slots.find(s => s.boxNumber === 1);
    Object.assign(b1, {
      status: 'ACTIVE', packNumber: '0666666', basePackNumber: '0666666',
      barcodePrefix: '1422', gameId: 'g_1422', gameName: '50X MONEY', price: 10, packSize: 30,
      startTicket: 15, currentTicket: 15, packCumulativeSoldBase: 0,
      scannedInEndShift: false, isSoldOut: false, carriedOverSoldOut: false,
      jurisdiction: 'GA', isCountdown: false
    });
    if (window.saveState) window.saveState(window.state);
    if (window.renderDispenserRack) window.renderDispenserRack();
  })()`);
  await sleep(200);

  // Enter End Shift scanning mode
  await gaCdp.evalJs(`document.getElementById('mainShiftActionBtn')?.click()`);
  await sleep(250);

  // Guard Rail 1: End Shift scan lower than start (#012 on start #015)
  await scanBarcodeDom(gaCdp, '14220666666012017');
  const g1Card = await gaCdp.evalJs(`document.getElementById('lastScanReadoutContainer')?.innerText || ''`);
  const g1Pos = await gaCdp.evalJs(`window.state.slots.find(s => s.boxNumber === 1)?.currentTicket`);
  assert.ok(g1Card.includes("Ticket #012 is before this box's start #015") && g1Card.includes('Scan the top ticket again'),
    `Ticket before start card must show full message (got ${JSON.stringify(g1Card)})`);
  assert.equal(g1Pos, 15, 'Ticket before start did not modify box position');
  await gaCdp.screenshot('guardrail-1-ticket-before-start.png');

  // Guard Rail 2: Out-of-range ticket (>= packSize, #031 on 30-pack)
  await scanBarcodeDom(gaCdp, '14220666666031000');
  const g2Card = await gaCdp.evalJs(`document.getElementById('lastScanReadoutContainer')?.innerText || ''`);
  const g2Pos = await gaCdp.evalJs(`window.state.slots.find(s => s.boxNumber === 1)?.currentTicket`);
  assert.ok(g2Card.includes('031') && (g2Card.includes('outside') || g2Card.includes('029') || g2Card.includes('RANGE')),
    `Out-of-range scan blocked cleanly (got ${JSON.stringify(g2Card)})`);
  assert.equal(g2Pos, 15, 'Out-of-range scan did not modify box position');
  await gaCdp.screenshot('guardrail-2-ticket-out-of-range.png');

  // Guard Rail 3: Projected sold > remaining left in pack (Box 2 with packCumulativeSoldBase=22, start=0, packSize=30 -> only 8 remaining, scan #015 = 15 projected > 8 left)
  await gaCdp.evalJs(`(() => {
    const b2 = window.state.slots.find(s => s.boxNumber === 2);
    Object.assign(b2, {
      status: 'ACTIVE', packNumber: '0888888', basePackNumber: '0888888',
      barcodePrefix: '1422', gameId: 'g_1422', gameName: '50X MONEY', price: 10, packSize: 30,
      startTicket: 0, currentTicket: 0, packCumulativeSoldBase: 22,
      scannedInEndShift: false, isSoldOut: false, carriedOverSoldOut: false,
      jurisdiction: 'GA', isCountdown: false
    });
    if (window.saveState) window.saveState(window.state);
    if (window.renderDispenserRack) window.renderDispenserRack();
  })()`);
  await scanBarcodeDom(gaCdp, '14220888888015014');
  const g3Card = await gaCdp.evalJs(`document.getElementById('lastScanReadoutContainer')?.innerText || ''`);
  const g3Pos = await gaCdp.evalJs(`window.state.slots.find(s => s.boxNumber === 2)?.currentTicket`);
  assert.ok(g3Card.includes('8') && g3Card.toLowerCase().includes('left'),
    `Exceeds-remaining blocked cleanly (got ${JSON.stringify(g3Card)})`);
  assert.equal(g3Pos, 0, 'Exceeds-remaining scan did not save');
  await gaCdp.screenshot('guardrail-3-exceeds-remaining.png');

  // Guard Rail 4a: Same pack in two boxes -> attempting to assign Box 1's active pack (0666666) to Box 3 -> blocked
  const g4aRet = await gaCdp.evalJs(`(() => {
    const ok = window.handleSetBoxForTicket(
      3,
      '14220666666015014',
      { id: 'g_1422', barcodePrefix: '1422', name: '50X MONEY', price: 10, packSize: 30 },
      15,
      '50X MONEY',
      10,
      30
    );
    const b3 = window.state.slots.find(s => s.boxNumber === 3);
    const cardText = document.getElementById('lastScanReadoutContainer')?.innerText || '';
    const toastText = document.querySelector('#toastContainer, .toast-container, .toast-message')?.innerText || '';
    return { ok, b3Status: b3?.status, cardText, toastText };
  })()`);
  await sleep(200);
  const g4aCombined = `${g4aRet.cardText} ${g4aRet.toastText}`;
  assert.equal(g4aRet.ok, false, 'handleSetBoxForTicket returned false for duplicate pack in two boxes');
  assert.equal(g4aRet.b3Status, 'EMPTY', 'Box 3 remained EMPTY when duplicate pack blocked');
  assert.ok(g4aCombined.includes('Box #1') && g4aCombined.toLowerCase().includes('already active'),
    `Duplicate pack across two boxes message shown (got ${JSON.stringify(g4aCombined)})`);
  await gaCdp.screenshot('guardrail-4a-same-pack-two-boxes.png');

  // Guard Rail 4b: Same pack sold out twice -> scan already sold-out pack '0999999'
  await gaCdp.evalJs(`(() => {
    window.state.soldOutThisShift = window.state.soldOutThisShift || [];
    window.state.soldOutThisShift.push({
      id: 'so_guard_dup', boxNumber: 4, packNumber: '0999999', basePackNumber: '0999999',
      barcodePrefix: '1422', gameName: '50X MONEY', price: 10, packSize: 30,
      startTicket: 0, closeTicket: 30, ticketsSold: 30, salesAmount: 300, isSoldOut: true
    });
    if (window.saveState) window.saveState(window.state);
  })()`);
  await scanBarcodeDom(gaCdp, '14220999999005024');
  const g4bCard = await gaCdp.evalJs(`document.getElementById('lastScanReadoutContainer')?.innerText || ''`);
  assert.ok(g4bCard.toLowerCase().includes('already sold out'), `Sold-out twice blocked (got ${JSON.stringify(g4bCard)})`);
  await gaCdp.screenshot('guardrail-4b-sold-out-twice.png');

  // Guard Rail 5: Jump > half the pack -> #largeJumpConfirmModal -> Cancel (not saved), screenshot, Confirm (saved)
  await gaCdp.evalJs(`(() => {
    const b5 = window.state.slots.find(s => s.boxNumber === 5);
    Object.assign(b5, {
      status: 'ACTIVE', packNumber: '0777777', basePackNumber: '0777777',
      barcodePrefix: '1422', gameId: 'g_1422', gameName: '50X MONEY', price: 10, packSize: 30,
      startTicket: 0, currentTicket: 0, packCumulativeSoldBase: 0,
      scannedInEndShift: false, isSoldOut: false, carriedOverSoldOut: false,
      jurisdiction: 'GA', isCountdown: false
    });
    if (window.saveState) window.saveState(window.state);
    if (window.renderDispenserRack) window.renderDispenserRack();
  })()`);
  await scanBarcodeDom(gaCdp, '14220777777020009'); // 20 > 15 (half of 30)
  assert.equal(await gaCdp.evalJs(`Boolean(document.getElementById('largeJumpConfirmModal')?.open)`), true, 'Large jump modal opened');
  await gaCdp.screenshot('guardrail-5-large-jump-modal.png');
  await gaCdp.evalJs(`document.getElementById('btnCancelLargeJump')?.click()`);
  await sleep(1100);
  assert.equal(await gaCdp.evalJs(`window.state.slots.find(s => s.boxNumber === 5)?.currentTicket`), 0, 'Large jump Cancel left box at 0');
  await scanBarcodeDom(gaCdp, '14220777777020009');
  assert.equal(await gaCdp.evalJs(`Boolean(document.getElementById('largeJumpConfirmModal')?.open)`), true, 'Large jump modal reopened');
  await gaCdp.evalJs(`document.getElementById('btnConfirmLargeJump')?.click()`);
  await sleep(250);
  assert.equal(await gaCdp.evalJs(`window.state.slots.find(s => s.boxNumber === 5)?.currentTicket`), 20, 'Large jump Confirm updated box to 20');

  // Guard Rail 6: Incomplete / unclear scan -> blocked, no sale saved
  await scanBarcodeDom(gaCdp, '142207777');
  const g6Card = await gaCdp.evalJs(`document.getElementById('lastScanReadoutContainer')?.innerText || ''`);
  assert.ok(g6Card.toLowerCase().includes('incomplete') || g6Card.toLowerCase().includes('scan again'),
    `Incomplete scan blocked cleanly (got ${JSON.stringify(g6Card)})`);
  await gaCdp.screenshot('guardrail-6-incomplete-scan.png');

  await gaCdp.close();

  // =========================================================================
  // PART 3B: SOUTH CAROLINA REAL CHROME E2E (000-BASED)
  // =========================================================================
  console.log('\n=== PART 3B: SC REAL-LOGIN 000-BASED E2E ===');
  const scCdp = await launchChromeSession(`${BASE_URL}/app/`);
  await signInRealChrome(scCdp, 'p34_sc_owner', PASS_SC, 'store_p34_sc');
  await scCdp.evalJs(`(() => {
    if (window.state.shiftStatus !== 'IN_PROGRESS') document.getElementById('mainShiftActionBtn')?.click();
  })()`);
  await sleep(200);
  await scCdp.evalJs(`document.getElementById('btnConfirmStartShiftHandover')?.click()`);
  await sleep(200);

  // Assign SC Pack #1653-149582-6-000 ($10, 30/pack) to Box 1, End Shift scan 1653-149582-6-015 -> 15 sold = $150
  // Also Full Book Sale SC #1651-025004-3-000 ($3, 100/pack) -> 100 sold = $300 -> Total 115 tix / $450
  await scanAndEnsureSetBox(scCdp, '1653-149582-6-000');
  await gaCdpSafeSetBox(scCdp, '1', false);
  await scanAndEnsureSetBox(scCdp, '1651-025004-3-000');
  await gaCdpSafeSetBox(scCdp, null, true);

  await scCdp.evalJs(`document.getElementById('mainShiftActionBtn')?.click()`);
  await sleep(200);
  await scanBarcodeDom(scCdp, '1653-149582-6-015');
  await sleep(200);
  await scCdp.evalJs(`document.getElementById('mainShiftActionBtn')?.click()`);
  await sleep(200);
  await scCdp.evalJs(`document.getElementById('confConfirmBtn')?.click()`);

  let scClosed = false;
  for (let i = 0; i < 60; i++) {
    scClosed = await scCdp.evalJs(`window.state?.shiftStatus === 'SHIFT_ENDED'`).catch(() => false);
    if (scClosed) break;
    await sleep(250);
  }
  assert.equal(scClosed, true, 'SC shift closed');
  await sleep(300);

  const scShiftRep = await scCdp.evalJs(`window.buildShiftReportData(window.state.slots, window.state.soldOutThisShift, { targetDate: null })`);
  const scDayRep = await scCdp.evalJs(`window.getScreenDayReportData(window.state, { showEmptyBoxes: false })`);
  assert.equal(scShiftRep.totalTickets, 115, 'SC Shift Report tickets = 15 + 100 = 115');
  assert.equal(round2(scShiftRep.totalAmount), 450, 'SC Shift Report amount = $150 + $300 = $450');
  assert.equal(scDayRep.totalTickets, 115, 'SC Day Report tickets = 115');
  assert.equal(round2(scDayRep.totalInstantSales), 450, 'SC Day Report instant sales = $450');
  await scCdp.close();

  console.log('\nALL PART 3 & PART 4 BROWSER E2E & GUARD-RAIL SCREENSHOTS PASSED!');
} finally {
  for (const p of chromeProcs) { try { p.kill('SIGKILL'); } catch {} }
  try { viteProc.kill('SIGKILL'); } catch {}
  try { apiServer.close(); } catch {}
  for (const d of chromeDirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch {} }
  try { fs.rmSync(tempDataDir, { recursive: true, force: true }); } catch {}
}

async function gaCdpSafeSetBox(cdp, boxNum, isFullBook) {
  for (let i = 0; i < 20; i++) {
    const open = await cdp.evalJs(`Boolean(document.getElementById('setBoxModal')?.open)`).catch(() => false);
    if (open) break;
    await sleep(100);
  }
  if (isFullBook) {
    await cdp.evalJs(`document.getElementById('btnSetBoxFullBookSale')?.click()`);
  } else {
    await cdp.evalJs(`(() => {
      const bInp = document.getElementById('setBoxNumberInput');
      bInp.value = ${JSON.stringify(String(boxNum))};
      bInp.dispatchEvent(new Event('input', { bubbles: true }));
      document.getElementById('btnSetBoxConfirm')?.click();
    })()`);
  }
  await sleep(250);
}
process.exit(0);
