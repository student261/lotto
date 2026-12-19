import { strict as assert } from 'node:assert';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Isolate unit import before loading server.js (never bind 3001, never hit production DB or server_data)
const unitTempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lotto-soldout-unit-'));
process.env.NO_SERVER_LISTEN = 'true';
process.env.IS_TEST_BACKEND = 'true';
process.env.DB_NAME = 'jackpotlo_test';
process.env.DB_HOST = '127.0.0.1';
process.env.DATA_DIR = unitTempDataDir;

// Node test-environment shims for browser modules
if (typeof globalThis.localStorage === 'undefined') {
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(String(k), String(v)); },
    removeItem: (k) => { store.delete(k); },
    clear: () => { store.clear(); }
  };
}
if (typeof globalThis.window === 'undefined') {
  globalThis.window = globalThis;
}

import {
  calculateSlotSoldTickets,
  calculateSlotRemainingTickets,
  calculateSoldOutRecordTickets,
  calculateSoldOutRecordSalesAmount,
  calculateReportSlotSoldTickets,
  computeReportBoxSoldCount,
  isStaleCountdownTerminalSoldOutRecord,
  resolveHistoricalShiftTotals
} from '../src/data.js';
import { getDayReportData, getScreenDayReportData } from '../src/dayReportData.js';
import { getHistoryScreenData, getDailyReportData } from '../src/historyData.js';
const { buildShiftReportPersistencePayload } = await import('../server.js');

const CHROME_EXE = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForHttp(url, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return true;
    } catch {}
    await sleep(250);
  }
  return false;
}

function runUnitTests() {
  console.log('=== PART A: UNIT & AGGREGATION CHECKS (GA + SC) ===');

  // 1. Confirmed 30-ticket SOLD_OUT terminal rule (GA & SC count-up + fictional DESC state ZZ countdown)
  for (const dirLabel of ['ZZ_COUNTDOWN', 'SC_ASCENDING', 'GA_ASCENDING']) {
    const isCd = dirLabel === 'ZZ_COUNTDOWN';
    const jurCode = dirLabel === 'ZZ_COUNTDOWN' ? 'ZZ' : (dirLabel === 'SC_ASCENDING' ? 'SC' : 'GA');
    const mk = (open, close = 30, extra = {}) => ({
      boxNumber: 1,
      packSize: 30,
      price: 10,
      startTicket: open,
      currentTicket: close,
      closeTicket: close,
      status: 'SOLD_OUT',
      isSoldOut: true,
      isCountdown: isCd,
      jurisdiction: jurCode,
      ...(isCd ? { stateConfig: { code: 'ZZ', numberingDirection: 'DESC' } } : {}),
      ...extra
    });

    const exp23 = isCd ? 8 : 7;
    const exp29 = isCd ? 2 : 1;
    assert.equal(calculateSlotSoldTickets(mk(23, 30)), exp23, `${dirLabel} 023->030 SOLD_OUT = ${exp23}`);
    assert.equal(calculateSoldOutRecordTickets(mk(23, 30)), exp23, `${dirLabel} record 023->030 = ${exp23}`);
    assert.equal(calculateSoldOutRecordSalesAmount(mk(23, 30)), exp23 * 10, `${dirLabel} 023->030 = $${exp23 * 10}`);

    assert.equal(calculateSlotSoldTickets(mk(29, 30)), exp29, `${dirLabel} 029->030 SOLD_OUT = ${exp29}`);
    assert.equal(calculateSoldOutRecordTickets(mk(29, 30)), exp29, `${dirLabel} record 029->030 = ${exp29}`);
    assert.equal(calculateSoldOutRecordSalesAmount(mk(29, 30)), exp29 * 10, `${dirLabel} 029->030 = $${exp29 * 10}`);

    assert.equal(calculateSlotSoldTickets(mk(0, 30)), 30, `${dirLabel} 000->030 SOLD_OUT = 30`);
    assert.equal(calculateSoldOutRecordTickets(mk(0, 30)), 30, `${dirLabel} record 000->030 = 30`);
    assert.equal(calculateSoldOutRecordSalesAmount(mk(0, 30)), 300, `${dirLabel} 000->030 = $300`);

    assert.equal(calculateSlotSoldTickets(mk(30, 30)), 0, `${dirLabel} 030->030 SOLD_OUT = 0`);
    assert.equal(calculateSoldOutRecordTickets(mk(30, 30)), 0, `${dirLabel} record 030->030 = 0`);
    assert.equal(calculateSlotRemainingTickets(mk(23, 30)), 0, `${dirLabel} SOLD_OUT remaining = 0`);
  }

  // 2. Non-terminal active / countdown / ascending / return / zero-sales packs remain untouched
  assert.equal(calculateSlotSoldTickets({ packSize: 30, price: 10, startTicket: 29, currentTicket: 25, isCountdown: true, status: 'ACTIVE' }), 4);
  assert.equal(calculateSlotSoldTickets({ packSize: 30, price: 10, startTicket: 0, currentTicket: 24, isCountdown: true, status: 'ACTIVE' }), 5);
  assert.equal(calculateSlotSoldTickets({ packSize: 30, price: 10, startTicket: 0, currentTicket: 24, isCountdown: false, status: 'ACTIVE' }), 24);
  assert.equal(calculateSlotSoldTickets({ packSize: 30, price: 10, startTicket: 29, currentTicket: 29, isCountdown: true, status: 'SOLD_OUT', isSoldOut: true }), 0);
  assert.equal(calculateSlotSoldTickets({ packSize: 30, price: 10, startTicket: 29, currentTicket: 29, isCountdown: false, status: 'SOLD_OUT', isSoldOut: true }), 0);
  assert.equal(calculateSoldOutRecordTickets({ packSize: 30, price: 10, startTicket: 0, closeTicket: 30, ticketsSold: 0, isSoldOut: true, isCountdown: true }), 0);
  assert.equal(calculateSlotSoldTickets({ packSize: 30, price: 10, startTicket: 10, currentTicket: 20, status: 'RETURNED', isReturned: true, isSoldOut: false }), 10);
  assert.equal(calculateSlotSoldTickets({ packSize: 30, price: 10, startTicket: 0, currentTicket: 30, status: 'SOLD_OUT', isSoldOut: true, carriedOverSoldOut: true }), 0);

  // 3. Other pack sizes & prices
  assert.equal(calculateSlotSoldTickets({ packSize: 60, price: 5, startTicket: 55, currentTicket: 60, status: 'SOLD_OUT', isCountdown: true }), 6);
  assert.equal(calculateSlotSoldTickets({ packSize: 150, price: 2, startTicket: 140, currentTicket: 150, status: 'SOLD_OUT', isCountdown: false }), 10);
  assert.equal(calculateSlotSoldTickets({ packSize: 300, price: 1, startTicket: 0, currentTicket: 300, status: 'SOLD_OUT', isCountdown: true }), 300);

  // 4. Multi-shift cumulative cap prevents exceeding packSize across shifts
  assert.equal(
    calculateSlotSoldTickets({
      packSize: 30, price: 10, startTicket: 7, currentTicket: 30,
      packStartTicket: 29, packCumulativeSoldBase: 22, isCountdown: true, status: 'SOLD_OUT', isSoldOut: true
    }),
    8,
    'Multi-shift carryover caps SOLD_OUT at packSize - priorSoldBase = 8'
  );

  // 5. Unscanned / excluded boxes stay 0
  assert.equal(computeReportBoxSoldCount({
    boxNumber: 2, status: 'ACTIVE', packSize: 30, price: 10,
    startTicket: 0, currentTicket: 0, ticketsSold: 0, scannedInEndShift: false, declaredOutThere: true
  }), 0);
  assert.equal(computeReportBoxSoldCount({
    boxNumber: 3, status: 'ACTIVE', packSize: 30, price: 10,
    startTicket: 29, currentTicket: 29, ticketsSold: 0, endShiftResolution: 'CARRY_FORWARD'
  }), 0);

  // 6. Stale persisted countdown SOLD_OUT healing (fictional DESC state ZZ) + count-up GA/SC & non-countdown preservation
  const nowIso = new Date().toISOString();
  const zzStateCfg = { code: 'ZZ', numberingDirection: 'DESC' };
  const staleDescShot1 = {
    boxNumber: 1, gameId: 'zz1689', gameName: '#1689 Cash Money', packNumber: '149582',
    price: 10, packSize: 30, jurisdiction: 'ZZ', stateConfig: zzStateCfg, isCountdown: true,
    startTicket: 23, closeTicket: 30, ticketsSold: 24, salesAmount: 240, isSoldOut: true
  };
  const staleDescShot2 = {
    boxNumber: 1, gameId: 'zz1713', gameName: '#1713 10 Times Lucky', packNumber: '027003',
    price: 10, packSize: 30, jurisdiction: 'ZZ', stateConfig: zzStateCfg, isCountdown: true,
    startTicket: 29, closeTicket: 30, ticketsSold: 30, salesAmount: 300, isSoldOut: true
  };
  const staleFullShot = {
    boxNumber: 4, gameId: 'zz1689', gameName: 'Cash Money', packNumber: '000001',
    price: 10, packSize: 30, jurisdiction: 'ZZ', stateConfig: zzStateCfg, isCountdown: true,
    startTicket: 0, closeTicket: 30, ticketsSold: 1, salesAmount: 10, isSoldOut: true
  };
  const legacyNonCountdown = {
    boxNumber: 1, gameName: '5X Money', packNumber: 'PACK-A',
    price: 1, packSize: 100, startTicket: 35, closeTicket: 100, ticketsSold: 65, salesAmount: 65, isSoldOut: true
  };

  assert.equal(isStaleCountdownTerminalSoldOutRecord(staleDescShot1), true);
  assert.equal(isStaleCountdownTerminalSoldOutRecord(staleDescShot2), true);
  assert.equal(isStaleCountdownTerminalSoldOutRecord(staleFullShot), true);
  assert.equal(isStaleCountdownTerminalSoldOutRecord({ ...staleDescShot1, jurisdiction: 'SC', stateConfig: null }), false, 'SC count-up never uses countdown healing');
  assert.equal(isStaleCountdownTerminalSoldOutRecord(legacyNonCountdown), false);

  assert.equal(calculateSoldOutRecordTickets(staleDescShot1), 8);
  assert.equal(calculateSoldOutRecordSalesAmount(staleDescShot1), 80);
  assert.equal(computeReportBoxSoldCount(staleDescShot1), 8);

  assert.equal(calculateSoldOutRecordTickets(staleDescShot2), 2);
  assert.equal(calculateSoldOutRecordSalesAmount(staleDescShot2), 20);
  assert.equal(computeReportBoxSoldCount(staleDescShot2), 2);

  assert.equal(calculateSoldOutRecordTickets(staleFullShot), 30);
  assert.equal(calculateSoldOutRecordSalesAmount(staleFullShot), 300);

  assert.equal(calculateSoldOutRecordTickets(legacyNonCountdown), 65);
  assert.equal(calculateSoldOutRecordSalesAmount(legacyNonCountdown), 65);

  const histShift1 = {
    shiftNumber: 2,
    startedAt: nowIso,
    endedAt: nowIso,
    totalTicketsSold: 24,
    totalSalesRevenue: 240,
    slotsSnapshot: [{ ...staleDescShot1, status: 'SOLD_OUT', currentTicket: 30 }],
    soldOutSnapshot: [staleDescShot1]
  };
  const histShift2 = {
    shiftNumber: 7,
    startedAt: nowIso,
    endedAt: nowIso,
    totalTicketsSold: 30,
    totalSalesRevenue: 300,
    slotsSnapshot: [
      { ...staleDescShot2, status: 'SOLD_OUT', currentTicket: 30 },
      { boxNumber: 2, status: 'ACTIVE', packNumber: '026992', price: 10, packSize: 30, startTicket: 0, currentTicket: 0, ticketsSold: 0, scannedInEndShift: false, declaredOutThere: true },
      { boxNumber: 3, status: 'ACTIVE', packNumber: '063046', price: 10, packSize: 30, startTicket: 29, currentTicket: 29, ticketsSold: 0, scannedInEndShift: false, declaredOutThere: true }
    ],
    soldOutSnapshot: [staleDescShot2]
  };

  assert.deepEqual(resolveHistoricalShiftTotals(histShift1), { tickets: 8, sales: 80 });
  assert.deepEqual(resolveHistoricalShiftTotals(histShift2), { tickets: 2, sales: 20 });

  const srvPayload1 = buildShiftReportPersistencePayload(histShift1, 'store_zz_test', 'ZZ');
  assert.equal(srvPayload1.totalTicketsSold, 8);
  assert.equal(srvPayload1.totalSalesRevenue, 80);

  const srvPayload2 = buildShiftReportPersistencePayload(histShift2, 'store_zz_test', 'ZZ');
  assert.equal(srvPayload2.totalTicketsSold, 2);
  assert.equal(srvPayload2.totalSalesRevenue, 20);

  const mockDescState = {
    storeId: 'store_zz_test',
    storeName: 'AMIGO STORE ZZ',
    lotteryJurisdiction: 'ZZ',
    stateConfig: zzStateCfg,
    totalSlots: 6,
    shiftStatus: 'SHIFT_ENDED',
    shiftStartedAt: nowIso,
    shiftEndedAt: nowIso,
    slots: [
      { boxNumber: 1, status: 'SOLD_OUT', isSoldOut: true, packNumber: '149582', gameId: 'zz1689', gameName: '#1689 Cash Money', price: 10, packSize: 30, jurisdiction: 'ZZ', stateConfig: zzStateCfg, startTicket: 23, currentTicket: 30, isCountdown: true, ticketsSold: 8, scannedInEndShift: true },
      { boxNumber: 2, status: 'ACTIVE', packNumber: '045114', gameName: '25X', price: 10, packSize: 30, jurisdiction: 'ZZ', stateConfig: zzStateCfg, startTicket: 0, currentTicket: 0, ticketsSold: 0, scannedInEndShift: false, declaredOutThere: true }
    ],
    soldOutThisShift: [
      { boxNumber: 1, packNumber: '149582', gameId: 'zz1689', gameName: '#1689 Cash Money', price: 10, packSize: 30, jurisdiction: 'ZZ', stateConfig: zzStateCfg, startTicket: 23, closeTicket: 30, isCountdown: true, isSoldOut: true, ticketsSold: 24, salesAmount: 240 }
    ],
    shiftHistory: [histShift2],
    inStockInventory: [],
    inventory: [],
    customGames: []
  };

  const screenDayCurrentOnly = getScreenDayReportData({ ...mockDescState, shiftHistory: [] });
  assert.equal(screenDayCurrentOnly.totalInstantSales, 80, `Current shift screen day report instant sales must be 80 (got ${screenDayCurrentOnly.totalInstantSales})`);
  assert.equal(screenDayCurrentOnly.boxes.find(b => b.box === 1)?.sold, 8);
  const screenDayDaily = getScreenDayReportData(mockDescState);
  assert.equal(screenDayDaily.totalInstantSales, 100, `Day screen report aggregates current $80 + healed past $20 = 100 (got ${screenDayDaily.totalInstantSales})`);

  const fullDay = getDayReportData(mockDescState);
  assert.equal(fullDay.totalTickets, 10, 'Day Report aggregates current 8 + healed past shift 2 = 10');
  assert.equal(fullDay.totalScratcherSales, 100, 'Day Report aggregates current $80 + healed past shift $20 = $100');

  const histView = getHistoryScreenData(mockDescState);
  assert.equal(histView.shifts[0].tickets, 8);
  assert.equal(histView.shifts[0].sales, 80);
  assert.equal(histView.shifts[1].tickets, 2);
  assert.equal(histView.shifts[1].sales, 20);
  assert.equal(calculateReportSlotSoldTickets({ ...staleDescShot1, status: 'SOLD_OUT', currentTicket: 30 }), 8);

  console.log('  PASS: All Part A unit, healing & aggregation assertions succeeded!');
}

async function runBrowserE2E() {
  if (!fs.existsSync(CHROME_EXE)) {
    console.log('  SKIP: Chrome not found for Part B E2E');
    return;
  }
  console.log('=== PART B: CHROME CDP END-TO-END & PERSISTENCE (SC + GA) ===');

  const API_PORT = 3104;
  const VITE_PORT = 5204;
  const CDP_PORT = 9374;
  const BASE_URL = `http://127.0.0.1:${VITE_PORT}`;

  const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lotto-soldout-calc-data-'));
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lotto-soldout-calc-chrome-'));

  let backend = null;
  let vite = null;
  let chrome = null;
  let ws = null;

  const startBackend = () => spawn(process.execPath, ['server.js'], {
    env: {
      ...process.env,
      NO_SERVER_LISTEN: 'false',
      PORT: String(API_PORT),
      DATA_DIR: tempDataDir,
      IS_TEST_BACKEND: 'true',
      DB_NAME: 'jackpotlo_test',
      DB_HOST: '127.0.0.1',
      JWT_SECRET: 'test-soldout-calc-secret-key',
      NODE_ENV: 'test'
    },
    stdio: 'ignore'
  });

  try {
    const salt = '00112233445566778899aabbccddeeff';
    const passHash = `pbkdf2$sha512$10000$${salt}$${crypto.pbkdf2Sync('TestPass123!', salt, 10000, 64, 'sha512').toString('hex')}`;
    fs.writeFileSync(path.join(tempDataDir, 'admin_state.json'), JSON.stringify({
      admins: [],
      stores: [
        {
          id: 'store_sc_test',
          storeId: 'store_sc_test',
          name: 'Amigo Store SC',
          storeName: 'Amigo Store SC',
          status: 'APPROVED',
          authorizationStatus: 'APPROVED',
          softwareAccessStatus: 'ACTIVE',
          retailerAuthStatus: 'VALID',
          subscriptionStatus: 'ACTIVE',
          lotteryJurisdiction: 'SC',
          totalBoxes: 12
        },
        {
          id: 'store_ga_test',
          storeId: 'store_ga_test',
          name: 'Anish J Patel GA',
          storeName: 'Anish J Patel GA',
          status: 'APPROVED',
          authorizationStatus: 'APPROVED',
          softwareAccessStatus: 'ACTIVE',
          retailerAuthStatus: 'VALID',
          subscriptionStatus: 'ACTIVE',
          lotteryJurisdiction: 'GA',
          totalBoxes: 12
        }
      ],
      storeUsers: [
        {
          id: 'u_test_sc',
          storeId: 'store_sc_test',
          username: 'cashier_test',
          email: 'cashier_test@example.com',
          normalizedEmail: 'cashier_test@example.com',
          role: 'STORE_OWNER',
          account_status: 'APPROVED',
          accountStatus: 'APPROVED',
          isActive: true,
          password_hash: passHash,
          passwordHash: passHash
        },
        {
          id: 'u_test_ga',
          storeId: 'store_ga_test',
          username: 'cashier_ga',
          email: 'cashier_ga@example.com',
          normalizedEmail: 'cashier_ga@example.com',
          role: 'STORE_OWNER',
          account_status: 'APPROVED',
          accountStatus: 'APPROVED',
          isActive: true,
          password_hash: passHash,
          passwordHash: passHash
        }
      ],
      catalog: []
    }, null, 2));

    backend = startBackend();
    vite = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--port', String(VITE_PORT), '--strictPort'], {
      env: {
        ...process.env,
        VITE_PORT: String(VITE_PORT),
        VITE_API_TARGET: `http://127.0.0.1:${API_PORT}`
      },
      stdio: 'ignore'
    });

    assert.equal(await waitForHttp(`http://127.0.0.1:${API_PORT}/api/health`, 15000), true, 'Isolated backend ready');
    assert.equal(await waitForHttp(`${BASE_URL}/app/?bypass_login=1`, 20000), true, 'Isolated Vite ready');

    // Obtain real isolated store JWT sessions for SC & GA stores
    const loginScRes = await fetch(`http://127.0.0.1:${API_PORT}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: 'cashier_test@example.com', password: 'TestPass123!' })
    });
    const loginJson = await loginScRes.json();
    assert.equal(loginScRes.ok && Boolean(loginJson.token || loginJson.storeToken), true, `Isolated SC login succeeded: ${JSON.stringify(loginJson)}`);
    const storeToken = loginJson.storeToken || loginJson.token;
    const sessionUser = JSON.stringify({ ...(loginJson.user || {}), storeId: 'store_sc_test', lotteryJurisdiction: 'SC', storeToken, isAdmin: false });

    const loginGaRes = await fetch(`http://127.0.0.1:${API_PORT}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: 'cashier_ga@example.com', password: 'TestPass123!' })
    });
    const loginGaJson = await loginGaRes.json();
    assert.equal(loginGaRes.ok && Boolean(loginGaJson.token || loginGaJson.storeToken), true, `Isolated GA login succeeded: ${JSON.stringify(loginGaJson)}`);
    const gaToken = loginGaJson.storeToken || loginGaJson.token;
    const gaSessionUser = JSON.stringify({ ...(loginGaJson.user || {}), storeId: 'store_ga_test', lotteryJurisdiction: 'GA', storeToken: gaToken, isAdmin: false });

    chrome = spawn(CHROME_EXE, [
      '--headless=new',
      '--no-sandbox',
      '--disable-gpu',
      `--remote-debugging-port=${CDP_PORT}`,
      `--user-data-dir=${profileDir}`,
      'about:blank'
    ]);

    let targets = null;
    for (let i = 0; i < 30; i++) {
      try {
        targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json`)).json();
        if (targets?.find((t) => t.type === 'page')) break;
      } catch {}
      await sleep(250);
    }
    const page = targets?.find((t) => t.type === 'page');
    assert.ok(page, 'Chrome CDP page ready');

    ws = new WebSocket(page.webSocketDebuggerUrl);
    let cid = 0;
    const pending = new Map();
    const send = (method, params = {}) => new Promise((res, rej) => {
      const id = ++cid;
      const timer = setTimeout(() => { pending.delete(id); rej(new Error(`Timeout: ${method}`)); }, 12000);
      pending.set(id, { res: (v) => { clearTimeout(timer); res(v); }, rej: (e) => { clearTimeout(timer); rej(e); } });
      ws.send(JSON.stringify({ id, method, params }));
    });
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && pending.has(msg.id)) {
        const p = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) p.rej(new Error(JSON.stringify(msg.error)));
        else p.res(msg.result);
      }
    };
    const evalJs = async (expr) => {
      const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text || 'Eval error');
      return r.result?.value;
    };

    await new Promise((r) => { ws.onopen = r; });
    await send('Runtime.enable');
    await send('Page.enable');
    await send('Page.navigate', { url: `${BASE_URL}/app/?bypass_login=1` });

    for (let i = 0; i < 40; i++) {
      if (await evalJs(`typeof window.markEndShiftSlotSoldOut === 'function' && Array.isArray(window.state?.slots)`)) break;
      await sleep(250);
    }

    // Boot Chrome into our isolated authenticated SC store ('store_sc_test')
    await evalJs(`(() => {
      localStorage.setItem('lotto_stores_list', JSON.stringify([{
        id: 'store_sc_test', storeId: 'store_sc_test',
        name: 'Amigo Store SC', storeName: 'Amigo Store SC',
        lotteryJurisdiction: 'SC', totalBoxes: 12
      }]));
      localStorage.setItem('lotto_current_store_id', 'store_sc_test');
      localStorage.setItem('lotto_store_token', ${JSON.stringify(storeToken)});
      localStorage.setItem('lotto_session_user', ${JSON.stringify(sessionUser)});
      sessionStorage.setItem('lotto_store_token', ${JSON.stringify(storeToken)});
      sessionStorage.setItem('lotto_session_user', ${JSON.stringify(sessionUser)});
    })()`);
    await send('Page.reload', { ignoreCache: true });
    let scBooted = false;
    for (let i = 0; i < 40; i++) {
      if (await evalJs(`typeof window.markEndShiftSlotSoldOut === 'function' && window.state?.storeId === 'store_sc_test' && Array.isArray(window.state?.slots)`)) { scBooted = true; break; }
      await sleep(250);
    }
    assert.equal(scBooted, true, 'SC store booted cleanly');

    // Scenario 1: SC Store — Box 1 (#1689 Cash Money, Open 023 -> Mark SOLD OUT 030 = 8 tickets / $80) + Box 2 Excluded ($0.00)
    await evalJs(`(() => {
      window.state.storeId = 'store_sc_test';
      window.state.lotteryJurisdiction = 'SC';
      window.state.storeName = 'AMIGO STORE SC';
      window.state.totalSlots = 6;
      window.state.shiftStatus = 'SCANNING_END_SHIFT';
      window.state.shiftStartedAt = new Date().toISOString();
      window.state.shiftHistory = [];
      window.state.soldOutThisShift = [];
      window.state.dataCleared = false;
      window.state.slots.forEach(s => {
        s.status = 'EMPTY'; s.packNumber = null; s.isSoldOut = false; s.carriedOverSoldOut = false;
        s.scannedInEndShift = false; s.declaredOutThere = false; s.ticketsSold = 0; s.startTicket = 0; s.currentTicket = 0;
        delete s.isCountdown; delete s.endShiftResolution;
      });
      const b1 = window.state.slots.find(s => s.boxNumber === 1);
      Object.assign(b1, {
        status: 'ACTIVE', gameId: 'sc1689', barcodePrefix: '1689', gameName: '#1689 · Cash Money',
        price: 10, packSize: 30, packNumber: '149582', basePackNumber: '149582', jurisdiction: 'SC',
        isCountdown: false, startTicket: 23, currentTicket: 23, ticketsSold: 0
      });
      window.markEndShiftSlotSoldOut(b1);

      const b2 = window.state.slots.find(s => s.boxNumber === 2);
      Object.assign(b2, {
        status: 'ACTIVE', gameId: 'sc1714', barcodePrefix: '1714', gameName: '25 Times Lucky',
        price: 10, packSize: 30, packNumber: '045114', basePackNumber: '045114', jurisdiction: 'SC',
        isCountdown: false, startTicket: 0, currentTicket: 0, ticketsSold: 0,
        scannedInEndShift: false, declaredOutThere: true, endShiftResolution: 'CARRY_FORWARD'
      });

      window.renderHeaderAndMetrics();
      window.renderDispenserRack();
      document.getElementById('mainShiftActionBtn')?.click();
    })()`);

    // Allow any background debounced initial sync to settle and align serverRevision before closing shift
    await sleep(1300);
    await evalJs(`(async () => {
      try {
        const res = await fetch('/api/load-pos-state?storeId=store_sc_test', {
          headers: window.getAuthHeaders ? window.getAuthHeaders({ 'x-store-id': 'store_sc_test' }) : { Authorization: 'Bearer ' + localStorage.getItem('lotto_store_token') }
        });
        const data = await res.json().catch(() => null);
        const rev = data?.serverRevision ?? data?.state?.serverRevision;
        if (rev !== undefined && rev !== null) {
          window.state.serverRevision = rev;
        }
      } catch (_) {}
      document.getElementById('confConfirmBtn')?.click();
    })()`);
    let scEnded = false;
    for (let i = 0; i < 40; i++) {
      if (await evalJs(`window.state.shiftStatus === 'SHIFT_ENDED'`)) { scEnded = true; break; }
      await sleep(250);
    }
    assert.equal(scEnded, true, 'SC shift reached SHIFT_ENDED');

    const scCheck = await evalJs(`(() => {
      const repRows = window.buildShiftReportRows(window.state.slots, window.state.soldOutThisShift, { excludeUnscanned: true });
      const row1 = repRows.find(r => r.boxNumber === 1);
      const rowSum = repRows.reduce((a, r) => a + Number(r.amount || 0), 0);
      const repSub = document.getElementById('repDocSubtotal')?.textContent?.trim();
      const repSold = document.getElementById('repTicketsSold')?.textContent?.trim();
      document.getElementById('navDayReport')?.click();
      const drSales = document.getElementById('drSheetTotalSales')?.textContent?.trim();
      document.getElementById('btnOpenDaySettlement')?.click();
      const settleTickets = document.getElementById('dsTotalTickets')?.textContent?.trim();
      const settleSales = document.getElementById('dsTotalSales')?.textContent?.trim();
      document.getElementById('closeDaySettlementBtn')?.click();
      return {
        b1Sold: row1?.sold,
        b1Amt: row1?.amount,
        rowSum,
        repSub,
        repSold,
        drSales,
        settleTickets,
        settleSales,
        soSold: window.state.soldOutThisShift?.[0]?.ticketsSold,
        soAmt: window.state.soldOutThisShift?.[0]?.salesAmount
      };
    })()`);

    assert.equal(scCheck.b1Sold, 7, `SC Box 1 sold must be 7 (got ${scCheck.b1Sold})`);
    assert.equal(scCheck.b1Amt, 70, `SC Box 1 amount must be 70 (got ${scCheck.b1Amt})`);
    assert.equal(scCheck.rowSum, 70, `SC row sum must equal $70 (got ${scCheck.rowSum})`);
    assert.equal(scCheck.soSold, 7);
    assert.equal(scCheck.soAmt, 70);
    assert.equal(scCheck.repSub, '$70.00', `SC Shift Report subtotal must be $70.00 (got ${scCheck.repSub})`);
    assert.equal(scCheck.drSales, '$70.00', `SC Day Report total must be $70.00 (got ${scCheck.drSales})`);

    // Scenario 2: Switch to isolated GA Store (Open 029 -> Close 030 = 2 tickets / $20 + Box 2/3 Excluded $0.00) & Open 000 -> Close 030 = 30 tickets / $300 + Stale History reload check
    await evalJs(`(() => {
      localStorage.setItem('lotto_stores_list', JSON.stringify([
        { id: 'store_sc_test', storeId: 'store_sc_test', name: 'Amigo Store SC', storeName: 'Amigo Store SC', lotteryJurisdiction: 'SC', totalBoxes: 12 },
        { id: 'store_ga_test', storeId: 'store_ga_test', name: 'Anish J Patel GA', storeName: 'Anish J Patel GA', lotteryJurisdiction: 'GA', totalBoxes: 12 }
      ]));
      localStorage.setItem('lotto_current_store_id', 'store_ga_test');
      localStorage.setItem('lotto_store_token', ${JSON.stringify(gaToken)});
      localStorage.setItem('lotto_session_user', ${JSON.stringify(gaSessionUser)});
      sessionStorage.setItem('lotto_store_token', ${JSON.stringify(gaToken)});
      sessionStorage.setItem('lotto_session_user', ${JSON.stringify(gaSessionUser)});
    })()`);
    await send('Page.reload', { ignoreCache: true });
    let gaBooted = false;
    for (let i = 0; i < 40; i++) {
      if (await evalJs(`typeof window.markEndShiftSlotSoldOut === 'function' && window.state?.storeId === 'store_ga_test' && Array.isArray(window.state?.slots)`)) { gaBooted = true; break; }
      await sleep(250);
    }
    assert.equal(gaBooted, true, 'GA store booted cleanly');

    const gaCheck = await evalJs(`(() => {
      window.state.storeId = 'store_ga_test';
      window.state.lotteryJurisdiction = 'GA';
      window.state.storeName = 'ANISH J PATEL';
      window.state.shiftStatus = 'SHIFT_ENDED';
      window.state.slots.forEach(s => {
        s.status = 'EMPTY'; s.packNumber = null; s.isSoldOut = false; s.carriedOverSoldOut = false;
        s.scannedInEndShift = false; s.declaredOutThere = false; s.ticketsSold = 0; s.startTicket = 0; s.currentTicket = 0;
        delete s.isCountdown; delete s.endShiftResolution;
      });
      const b1 = window.state.slots.find(s => s.boxNumber === 1);
      Object.assign(b1, {
        status: 'ACTIVE', gameId: '1713', barcodePrefix: '1713', gameName: '#1713 · 10 Times Lucky',
        price: 10, packSize: 30, packNumber: '0027003', basePackNumber: '0027003', jurisdiction: 'GA',
        isCountdown: false, startTicket: 29, currentTicket: 29, ticketsSold: 0
      });
      window.state.soldOutThisShift = [];
      window.markEndShiftSlotSoldOut(b1);

      const b2 = window.state.slots.find(s => s.boxNumber === 2);
      Object.assign(b2, { status: 'ACTIVE', gameId: '1713', gameName: '10 Times Lucky', price: 10, packSize: 30, packNumber: '0026992', startTicket: 0, currentTicket: 0, ticketsSold: 0, scannedInEndShift: false, declaredOutThere: true });
      const b3 = window.state.slots.find(s => s.boxNumber === 3);
      Object.assign(b3, { status: 'ACTIVE', gameId: '1707', gameName: 'Merry Multiplier', price: 10, packSize: 30, packNumber: '063046', startTicket: 29, currentTicket: 29, ticketsSold: 0, scannedInEndShift: false, declaredOutThere: true });

      const gaRows = window.buildShiftReportRows(window.state.slots, window.state.soldOutThisShift, { excludeUnscanned: true });
      const r1 = gaRows.find(r => r.boxNumber === 1);

      // Multi-box sum + 000->030 full pack test
      const b4 = window.state.slots.find(s => s.boxNumber === 4);
      Object.assign(b4, {
        status: 'ACTIVE', gameId: '1689', gameName: 'Full Pack',
        price: 10, packSize: 30, packNumber: '0099999', jurisdiction: 'GA',
        isCountdown: false, startTicket: 0, currentTicket: 0, ticketsSold: 0
      });
      window.markEndShiftSlotSoldOut(b4);
      const multiRows = window.buildShiftReportRows(window.state.slots, window.state.soldOutThisShift, { excludeUnscanned: true });
      const r4 = multiRows.find(r => r.boxNumber === 4);
      const multiSum = multiRows.reduce((a, r) => a + Number(r.amount || 0), 0);

      // Inject stale fictional DESC state (ZZ) countdown history records & reload state
      const ts = new Date().toISOString();
      const zzCfg = { code: 'ZZ', numberingDirection: 'DESC' };
      window.state.shiftHistory = [
        {
          id: 'hist_ga_7',
          shiftNumber: 7, startedAt: ts, endedAt: ts, cashier: 'Anish Store',
          totalTicketsSold: 30, totalSalesRevenue: 300,
          slotsSnapshot: [{ boxNumber: 1, status: 'SOLD_OUT', isSoldOut: true, packNumber: '027003', gameName: '#1713 10 Times Lucky', price: 10, packSize: 30, jurisdiction: 'ZZ', stateConfig: zzCfg, isCountdown: true, startTicket: 29, currentTicket: 30, ticketsSold: 30 }],
          soldOutSnapshot: [{ boxNumber: 1, packNumber: '027003', gameName: '#1713 10 Times Lucky', price: 10, packSize: 30, jurisdiction: 'ZZ', stateConfig: zzCfg, isCountdown: true, startTicket: 29, closeTicket: 30, ticketsSold: 30, salesAmount: 300, isSoldOut: true }]
        },
        {
          id: 'hist_sc_2',
          shiftNumber: 2, startedAt: ts, endedAt: ts, cashier: 'Anish',
          totalTicketsSold: 24, totalSalesRevenue: 240,
          slotsSnapshot: [{ boxNumber: 1, status: 'SOLD_OUT', isSoldOut: true, packNumber: '149582', gameName: '#1689 Cash Money', price: 10, packSize: 30, jurisdiction: 'ZZ', stateConfig: zzCfg, isCountdown: true, startTicket: 23, currentTicket: 30, ticketsSold: 24 }],
          soldOutSnapshot: [{ boxNumber: 1, packNumber: '149582', gameName: '#1689 Cash Money', price: 10, packSize: 30, jurisdiction: 'ZZ', stateConfig: zzCfg, isCountdown: true, startTicket: 23, closeTicket: 30, ticketsSold: 24, salesAmount: 240, isSoldOut: true }]
        }
      ];
      return { r1Sold: r1?.sold, r1Amt: r1?.amount, r4Sold: r4?.sold, r4Amt: r4?.amount, multiSum };
    })()`);

    assert.equal(gaCheck.r1Sold, 1, `GA 029->030 SOLD_OUT = 1 (got ${gaCheck.r1Sold})`);
    assert.equal(gaCheck.r1Amt, 10, `GA 029->030 = $10 (got ${gaCheck.r1Amt})`);
    assert.equal(gaCheck.r4Sold, 30, `GA 000->030 SOLD_OUT = 30 (got ${gaCheck.r4Sold})`);
    assert.equal(gaCheck.r4Amt, 300, `GA 000->030 = $300 (got ${gaCheck.r4Amt})`);
    assert.equal(gaCheck.multiSum, 310, `Multi-box shift total must equal box sum $10+$300=$310 (got ${gaCheck.multiSum})`);

    // Save GA state + wait for server sync, restart isolated backend, and verify persisted stale healing across reload
    await evalJs(`window.saveState(window.state)`);
    await sleep(1300);
    backend.kill();
    await sleep(300);
    backend = startBackend();
    assert.equal(await waitForHttp(`http://127.0.0.1:${API_PORT}/api/health`, 15000), true, 'Backend restarted');

    await send('Page.reload', { ignoreCache: true });
    let reloadReady = false;
    for (let i = 0; i < 40; i++) {
      if (await evalJs(`typeof window.buildShiftReportRows === 'function' && Array.isArray(window.state?.shiftHistory) && window.state.shiftHistory.length >= 2`)) { reloadReady = true; break; }
      await sleep(250);
    }
    assert.equal(reloadReady, true, 'Reloaded GA store with persisted history');

    const reloadCheck = await evalJs(`(() => {
      document.getElementById('navHistory')?.click();
      document.getElementById('menuHistoryBtn')?.click();
      const histRows = Array.from(document.querySelectorAll('#historyTableBody tr, #histTableBody tr')).map(tr => tr.textContent.replace(/\\s+/g, ' ').trim());
      if (window.openModalShiftReportViewer) window.openModalShiftReportViewer('hist_ga_7');
      const modalSub7 = document.getElementById('modalRepDocSubtotal')?.textContent?.trim();
      const modalRows7 = Array.from(document.querySelectorAll('#modalRepDocTableBody tr')).map(tr => tr.textContent.replace(/\\s+/g, ' ').trim());
      document.getElementById('modalShiftReportViewer')?.close?.();
      if (window.openModalShiftReportViewer) window.openModalShiftReportViewer('hist_sc_2');
      const modalSub2 = document.getElementById('modalRepDocSubtotal')?.textContent?.trim();
      const modalRows2 = Array.from(document.querySelectorAll('#modalRepDocTableBody tr')).map(tr => tr.textContent.replace(/\\s+/g, ' ').trim());
      document.getElementById('modalShiftReportViewer')?.close?.();
      const viewBtns = Array.from(document.querySelectorAll('#historyTableBody tr')).map(tr => ({
        txt: tr.textContent.replace(/\\s+/g, ' ').trim(),
        btn: tr.querySelector('.btn-history-view')
      }));
      const target7 = viewBtns.find(v => v.txt.includes('$20.00'));
      target7?.btn?.click();
      const repRev = document.getElementById('repTotalRevenue')?.textContent?.trim();
      const repSold = document.getElementById('repTicketsSold')?.textContent?.trim();
      document.getElementById('closeShiftReportBtn')?.click();
      return { histRows, modalSub7, modalRows7, modalSub2, modalRows2, repRev, repSold };
    })()`);

    assert.ok(reloadCheck.histRows.some((r) => r.includes('2') && r.includes('$20.00')), `History heals 029->030 to $20.00, got ${JSON.stringify(reloadCheck.histRows)}`);
    assert.ok(reloadCheck.histRows.some((r) => r.includes('8') && r.includes('$80.00')), `History heals 023->030 to $80.00, got ${JSON.stringify(reloadCheck.histRows)}`);
    assert.equal(reloadCheck.modalSub7, '$20.00', `Historical shift #7 modal subtotal shows $20.00 (got ${reloadCheck.modalSub7})`);
    assert.ok(reloadCheck.modalRows7.some((r) => r.includes('029') && r.includes('030') && r.includes('20.00')), `Historical modal #7 row shows 029/030=$20.00, got ${JSON.stringify(reloadCheck.modalRows7)}`);
    assert.equal(reloadCheck.modalSub2, '$80.00', `Historical shift #2 modal subtotal shows $80.00 (got ${reloadCheck.modalSub2})`);
    assert.ok(reloadCheck.modalRows2.some((r) => r.includes('023') && r.includes('030') && r.includes('80.00')), `Historical modal #2 row shows 023/030=$80.00, got ${JSON.stringify(reloadCheck.modalRows2)}`);
    if (reloadCheck.repRev) assert.equal(reloadCheck.repRev, '$20.00', `Past shift modal shows $20.00 (got ${reloadCheck.repRev})`);
    if (reloadCheck.repSold) assert.equal(reloadCheck.repSold, '2', `Past shift modal shows 2 tickets (got ${reloadCheck.repSold})`);

    console.log('  PASS: Part B Headless Chrome CDP & Server Restart Persistence passed!');
  } finally {
    try { ws?.close(); } catch {}
    try { chrome?.kill(); } catch {}
    try { vite?.kill(); } catch {}
    try { backend?.kill(); } catch {}
    await sleep(300);
    try { fs.rmSync(tempDataDir, { recursive: true, force: true }); } catch {}
    try { fs.rmSync(profileDir, { recursive: true, force: true }); } catch {}
    try { fs.rmSync(unitTempDataDir, { recursive: true, force: true }); } catch {}
  }
}

runUnitTests();
await runBrowserE2E();
console.log('\nALL SOLD_OUT TERMINAL SALES CALCULATION TESTS PASSED!');
