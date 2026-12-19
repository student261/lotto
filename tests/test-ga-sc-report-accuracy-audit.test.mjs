import { strict as assert } from 'node:assert';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Minimal DOM & localStorage mock for pure JS module imports
const storeMap = new Map();
if (typeof globalThis.localStorage === 'undefined') {
  globalThis.localStorage = {
    getItem: (k) => (storeMap.has(k) ? storeMap.get(k) : null),
    setItem: (k, v) => storeMap.set(k, String(v)),
    removeItem: (k) => storeMap.delete(k),
    clear: () => storeMap.clear()
  };
}
if (typeof globalThis.window === 'undefined') {
  globalThis.window = { localStorage: globalThis.localStorage };
}

import {
  calculateSlotSoldTickets,
  calculateSlotRemainingTickets,
  calculateSoldOutRecordTickets,
  calculateScratchProfit,
  formatScratchProfitDisplay,
  calculateExpectedDrawerCash,
  computeReportBoxSoldCount,
  loadState,
  getStoreStorageKey
} from '../src/data.js';
import { getDayReportData, getScreenDayReportData } from '../src/dayReportData.js';
import { getHistoryScreenData, getDailyReportData } from '../src/historyData.js';

const earlyTempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lotto-rep-audit-import-'));
process.on('exit', () => { try { fs.rmSync(earlyTempDataDir, { recursive: true, force: true }); } catch {} });
process.env.DATA_DIR = earlyTempDataDir;
process.env.IS_TEST_BACKEND = 'true';
process.env.ALLOW_JSON_ONLY_STORAGE = 'true';
process.env.NO_SERVER_LISTEN = 'true';
process.env.DB_HOST = '127.0.0.1';
process.env.DB_PORT = '59999';
process.env.DB_NAME = 'jackpotlo_test';
process.env.MYSQL_URL = 'mysql://nobody:nobody@127.0.0.1:59999/jackpotlo_test';
process.env.DATABASE_URL = 'mysql://nobody:nobody@127.0.0.1:59999/jackpotlo_test';
const {
  buildShiftReportPersistencePayload,
  formatLocalBusinessDate,
  computeReportBoxSoldCount: serverComputeSold
} = await import('../server.js');

const CHROME_EXE = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const sleep = ms => new Promise(r => setTimeout(r, ms));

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

function test(name, fn) {
  try {
    fn();
    console.log(`  PASS: ${name}`);
  } catch (err) {
    console.error(`  FAIL: ${name}\n   -> ${err.message}`);
    throw err;
  }
}

console.log('=== GA & SC REPORT ACCURACY AUDIT TEST SUITE ===');

console.log('\n[Phase 1] Unit Math, Jurisdiction Separation & Server Persistence Payloads');

test('1.1 Fictional DESC State (ZZ) Countdown rules across active, sold-out, replacement & backend + GA/SC always count up', () => {
  const zzCfg = { stateCode: 'ZZ', numberingDirection: 'DESC', jurisdiction: 'ZZ' };
  // New 30-ticket countdown pack in fictional DESC state ZZ, first closing scan #024 -> 5 sold, 25 remaining
  const new30At24 = { packSize: 30, price: 10, startTicket: 0, currentTicket: 24, isCountdown: true, numberingDirection: 'DESC', stateCode: 'ZZ', status: 'ACTIVE' };
  assert.strictEqual(calculateSlotSoldTickets(new30At24, null, null, zzCfg), 5);
  assert.strictEqual(calculateSlotRemainingTickets(new30At24, null, zzCfg), 25);
  assert.strictEqual(computeReportBoxSoldCount(new30At24, zzCfg), 5);
  assert.strictEqual(serverComputeSold(new30At24, zzCfg), 5);

  // Opening at #022 and marking sold out: close=030 terminal marker -> 30-22+1=9; close=000 physical bottom scan -> 23 sold
  const part30SoldOut = { packSize: 30, price: 10, startTicket: 22, currentTicket: 30, isCountdown: true, numberingDirection: 'DESC', stateCode: 'ZZ', status: 'SOLD_OUT', isSoldOut: true };
  assert.strictEqual(calculateSlotSoldTickets(part30SoldOut, null, null, zzCfg), 9);
  assert.strictEqual(calculateSlotRemainingTickets(part30SoldOut, null, zzCfg), 0);
  assert.strictEqual(calculateSoldOutRecordTickets({ ...part30SoldOut, closeTicket: 0 }, zzCfg), 23);
  assert.strictEqual(serverComputeSold({ ...part30SoldOut, closeTicket: 0 }, zzCfg), 23);

  // Opening at #000 and marking sold out: close=030 terminal marker -> 30 sold; close=000 physical bottom -> 1 sold
  const last1SoldOut = { packSize: 30, price: 10, startTicket: 0, currentTicket: 30, isCountdown: true, numberingDirection: 'DESC', stateCode: 'ZZ', status: 'SOLD_OUT', isSoldOut: true };
  assert.strictEqual(calculateSlotSoldTickets(last1SoldOut, null, null, zzCfg), 30);
  assert.strictEqual(calculateSoldOutRecordTickets({ startTicket: 0, closeTicket: 0, packSize: 30, isCountdown: true, numberingDirection: 'DESC', stateCode: 'ZZ', isSoldOut: true }, zzCfg), 1);
  assert.strictEqual(serverComputeSold({ startTicket: 0, closeTicket: 0, packSize: 30, isCountdown: true, numberingDirection: 'DESC', stateCode: 'ZZ', isSoldOut: true }, zzCfg), 1);

  // Explicit zero-sales SOLD_OUT stays 0
  assert.strictEqual(calculateSoldOutRecordTickets({ startTicket: 0, closeTicket: 0, packSize: 30, ticketsSold: 0, isCountdown: true, numberingDirection: 'DESC', stateCode: 'ZZ', isSoldOut: true }, zzCfg), 0);

  // GA & SC saved records with stale isCountdown:true ALWAYS count up
  assert.strictEqual(calculateSlotSoldTickets({ packSize: 30, price: 10, startTicket: 1, currentTicket: 21, isCountdown: true, jurisdiction: 'SC', status: 'ACTIVE' }), 20);
  assert.strictEqual(calculateSlotSoldTickets({ packSize: 30, price: 10, startTicket: 0, currentTicket: 24, isCountdown: true, jurisdiction: 'GA', status: 'ACTIVE' }), 24);

  // Count-up rules remain unchanged ($2 150-pack: 0->24=24 sold, 126 remaining)
  const ascPack = { packSize: 150, price: 2, startTicket: 0, currentTicket: 24, isCountdown: false, status: 'ACTIVE' };
  assert.strictEqual(calculateSlotSoldTickets(ascPack), 24);
  assert.strictEqual(calculateSlotRemainingTickets(ascPack), 126);
  assert.strictEqual(computeReportBoxSoldCount(ascPack), 24);
});

test('1.2 Owner Decision #1 & #2: GA vs SC vs Unknown profit & informational SC packCost', () => {
  assert.strictEqual(calculateScratchProfit(400, 'GA'), 22.7);
  assert.strictEqual(formatScratchProfitDisplay(22.7), '$22.70');
  assert.strictEqual(calculateScratchProfit(400, 'SC'), null);
  assert.strictEqual(formatScratchProfitDisplay(null), 'N/A');
  assert.strictEqual(calculateScratchProfit(400, null), null);
  assert.strictEqual(calculateScratchProfit(400, 'UNKNOWN'), null);

  // SC packCost metadata ($300) must NOT override ticket sales ($100)
  const scState = {
    storeId: 'store_anish',
    storeName: 'ANISH STORE',
    lotteryJurisdiction: 'SC',
    cashierName: 'Anish',
    slots: [
      {
        boxNumber: 1,
        status: 'ACTIVE',
        gameId: 'scel_1714',
        barcodePrefix: '1714',
        gameName: '$1,000,000 Extravaganza',
        packNumber: '0543217',
        basePackNumber: '054321',
        checkDigit: '7',
        jurisdiction: 'SC',
        price: 20,
        packSize: 30,
        packCost: 300,
        isCountdown: false,
        startTicket: 1,
        currentTicket: 6
      }
    ],
    soldOutThisShift: [],
    shiftHistory: [],
    inStockInventory: []
  };
  const scLive = getDayReportData(scState);
  const scScreen = getScreenDayReportData(scState);
  assert.strictEqual(scLive.totalInstantSales, 100, 'SC sales = 5 * $20 = $100 (count-up 1->6, ignores packCost=300)');
  assert.strictEqual(scScreen.totalInstantSales, 100);
  assert.strictEqual(scLive.scratchProfit, null, 'SC scratchProfit must be null (N/A)');
  assert.strictEqual(scScreen.scratchProfit, null);

  // Unknown jurisdiction store does NOT default to GA on loadState or reports
  const unkKey = getStoreStorageKey('store_unknown_xyz');
  localStorage.setItem(unkKey, JSON.stringify({ storeId: 'store_unknown_xyz', storeName: 'Unknown Store', slots: [] }));
  const loadedUnk = loadState('store_unknown_xyz');
  assert.strictEqual(loadedUnk.lotteryJurisdiction, null, 'Unknown store must stay null, never forced to GA');
  const unkRep = getDayReportData({ storeId: 'store_unknown_xyz', totalInstantSales: 0, slots: [], shiftHistory: [], soldOutThisShift: [] });
  assert.strictEqual(unkRep.lotteryJurisdiction, null);
  assert.strictEqual(unkRep.scratchProfit, null);
});

test('1.3 Owner Decision #5 & Backend Persistence: Expected Drawer Cash & Local Business Date', () => {
  const expected = calculateExpectedDrawerCash({
    drawerFloat: 150,
    scratchSales: 420,
    onlineSales: 200,
    scratchCashes: 85,
    onlineCashes: 40
  });
  assert.strictEqual(expected, 645);

  const payload = buildShiftReportPersistencePayload({
    shiftNumber: 2,
    cashier: 'Anish',
    totalTicketsSold: 35,
    totalSalesRevenue: 420,
    onlineSales: 200,
    cashes: 85,
    onlineCashes: 40,
    drawerFloat: 150,
    actualCashCounted: 650,
    startedAt: '2026-10-08T18:00:00.000Z',
    endedAt: '2026-10-08T22:15:00.000Z',
    lotteryJurisdiction: 'SC',
    slots: [],
    soldOutThisShift: []
  }, 'store_anish', 'SC');

  assert.strictEqual(payload.expectedCash, 645);
  assert.strictEqual(payload.drawerOverShort, 5);
  assert.strictEqual(payload.onlineSales, 200);
  assert.strictEqual(payload.onlineCashes, 40);
  assert.strictEqual(payload.lotteryJurisdiction, 'SC');
  assert.strictEqual(payload.shiftDate, formatLocalBusinessDate('2026-10-08T22:15:00.000Z'));

  // Late-night local timestamp (23:30 local time) must keep local calendar date regardless of UTC offset
  const lateLocal = new Date(2026, 9, 8, 23, 30, 0);
  assert.strictEqual(formatLocalBusinessDate(lateLocal.toISOString()), '2026-10-08');

  // Unknown fallback jurisdiction stays null on server payload (not forced to GA)
  const unkPayload = buildShiftReportPersistencePayload({ shiftNumber: 1 }, 'store_custom', null);
  assert.strictEqual(unkPayload.lotteryJurisdiction, null);
});

console.log('\n[Phase 2] Real Headless Chrome E2E: GA (DAILY mode) & SC (SHIFTS mode)');

async function runBrowserAudit() {
  const API_PORT = 3092;
  const VITE_PORT = 5192;
  const CDP_PORT = 9362;
  const BASE_URL = `http://127.0.0.1:${VITE_PORT}`;

  const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lotto-audit-data-'));
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lotto-audit-chrome-'));

  let backend = null;
  let vite = null;
  let chrome = null;
  let ws = null;

  try {
    fs.writeFileSync(path.join(tempDataDir, 'admin_state.json'), JSON.stringify({
      admins: [],
      stores: [
        {
          id: 'store_amigo',
          storeId: 'store_amigo',
          name: 'AMIGO FOOD MART',
          storeName: 'AMIGO FOOD MART',
          address: '2300 MOODY RD, WARNER ROBINS, GA 31088',
          status: 'APPROVED',
          lotteryJurisdiction: 'GA',
          totalBoxes: 65
        },
        {
          id: 'store_anish',
          storeId: 'store_anish',
          name: 'ANISH STORE',
          storeName: 'ANISH STORE',
          address: '100 MAIN ST, COLUMBIA, SC 29201',
          status: 'APPROVED',
          lotteryJurisdiction: 'SC',
          totalBoxes: 65
        }
      ],
      catalog: []
    }, null, 2));

    backend = spawn(process.execPath, ['server.js'], {
      env: {
        ...process.env,
        NO_SERVER_LISTEN: 'false',
        PORT: String(API_PORT),
        DATA_DIR: tempDataDir,
        IS_TEST_BACKEND: 'true',
        DB_NAME: 'jackpotlo_test',
        NODE_ENV: 'test'
      },
      stdio: 'ignore'
    });
    vite = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--port', String(VITE_PORT), '--strictPort'], {
      env: {
        ...process.env,
        VITE_PORT: String(VITE_PORT),
        VITE_API_TARGET: `http://127.0.0.1:${API_PORT}`
      },
      stdio: 'ignore'
    });

    assert.equal(await waitForHttp(`http://127.0.0.1:${API_PORT}/api/health`, 15000), true, 'Isolated API ready');
    assert.equal(await waitForHttp(`${BASE_URL}/app/?bypass_login=1`, 20000), true, 'Isolated Vite ready');

    chrome = spawn(CHROME_EXE, [
      '--headless=new',
      '--no-sandbox',
      '--disable-gpu',
      '--window-size=1440,900',
      `--remote-debugging-port=${CDP_PORT}`,
      `--user-data-dir=${profileDir}`,
      'about:blank'
    ]);

    let targets = null;
    for (let i = 0; i < 30; i++) {
      try { targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json`)).json(); break; } catch { await sleep(250); }
    }
    const page = targets?.find(t => t.type === 'page');
    assert.ok(page, 'Chrome CDP target found');

    ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.onopen = resolve;
      ws.onerror = reject;
    });

    let cid = 0;
    const pending = new Map();
    const send = (method, params = {}) => new Promise((res, rej) => {
      const id = ++cid;
      const timer = setTimeout(() => { pending.delete(id); rej(new Error(`Timeout: ${method}`)); }, 15000);
      pending.set(id, { res: v => { clearTimeout(timer); res(v); }, rej: e => { clearTimeout(timer); rej(e); } });
      ws.send(JSON.stringify({ id, method, params }));
    });
    ws.onmessage = ev => {
      const msg = JSON.parse(ev.data);
      if (msg.id && pending.has(msg.id)) {
        const p = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) p.rej(new Error(JSON.stringify(msg.error)));
        else p.res(msg.result);
      }
    };
    const evalJs = async expr => {
      const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text || 'Eval error');
      return r.result?.value;
    };

    await send('Page.enable');
    await send('Runtime.enable');
    await send('Page.navigate', { url: `${BASE_URL}/app/?bypass_login=1` });
    await sleep(1800);

    // Clear test interference flags before running real store flows
    await evalJs(`localStorage.setItem('lotto_audit_mode', '1')`);

    // -------------------------------------------------------------
    // GA STORE TEST FLOW (AMIGO FOOD MART, DAILY mode, 2 shifts, count-up only)
    // Shift 1: Box 1 GA #1411 sold out (10->150 = 140*$2 = $280) + replacement (0->5 = 5*$2 = $10);
    //          Box 2 GA #1422 30-pack count-up (0->5 = 5*$10 = $50).
    //          Shift 1 Scratch = $340.00 (150 tix), GA Profit = $19.10, Online=$100, Cashes=$40, OnlineCashes=$15, Float=$100
    // Shift 2: Box 2 continues 5->7 (2*$10 = $20), Box 3 GA #1410 (0->6 = 6*$5 = $30).
    //          Shift 2 Scratch = $50.00 (8 tix), GA Profit = $1.70, Online=$50, Cashes=$20, OnlineCashes=$5, Float=$100
    // Day Cumulative: Scratch=$390.00 (158 tix), Profit=$22.10, Online=$150, Cashes=$60, OnlineCashes=$20, Float=$100
    //                 Expected Cash = 100 + 390 + 150 - 60 - 20 = $560.00
    // -------------------------------------------------------------
    const gaResults = await evalJs(`(() => {
      const s = window.state;
      const now = new Date();
      const s1Start = new Date(now.getTime() - 4 * 3600000).toISOString();
      const s1End = new Date(now.getTime() - 2 * 3600000).toISOString();
      const s2Start = new Date(now.getTime() - 90 * 60000).toISOString();

      s.storeId = 'store_amigo';
      s.storeName = 'AMIGO FOOD MART';
      s.storeAddress = '2300 MOODY RD, WARNER ROBINS, GA 31088';
      s.lotteryJurisdiction = 'GA';
      s.dataCleared = false;
      s.settings = { ...(s.settings || {}), operationMode: 'DAILY', targetEmails: 'amigo@example.com' };
      s.totalSlots = 65;
      s.slots = Array.from({ length: 65 }, (_, i) => ({
        boxNumber: i + 1, status: 'EMPTY', packNumber: null, gameName: 'Empty Slot', startTicket: 0, currentTicket: 0, ticketsSold: 0
      }));

      // Shift 1 snapshot & history
      const s1Box1SoldOut = {
        boxNumber: 1, gameName: 'GA $2 Classic', gameId: '1411', barcodePrefix: '1411', jurisdiction: 'GA',
        price: 2, packSize: 150, isCountdown: false, packNumber: '1111110', startTicket: 10, closeTicket: 150,
        ticketsSold: 140, salesAmount: 280, isSoldOut: true, activatedThisShift: false
      };
      const s1Slot1 = {
        boxNumber: 1, status: 'ACTIVE', gameName: 'GA $2 Classic', gameId: '1411', barcodePrefix: '1411', jurisdiction: 'GA',
        price: 2, packSize: 150, isCountdown: false, packNumber: '1111121', startTicket: 0, currentTicket: 5,
        ticketsSold: 5, scannedInEndShift: true, activatedThisShift: true, activatedAt: '09:15 AM'
      };
      const s1Slot2 = {
        boxNumber: 2, status: 'ACTIVE', gameName: 'GA $10 CountUp', gameId: '1422', barcodePrefix: '1422', jurisdiction: 'GA',
        price: 10, packSize: 30, isCountdown: false, packNumber: '2222223', startTicket: 0, currentTicket: 5,
        ticketsSold: 5, scannedInEndShift: true, activatedThisShift: false
      };
      const shift1Record = {
        id: 'shift_ga_1',
        shiftNumber: 1,
        cashier: 'Alice',
        startedAt: s1Start,
        endedAt: s1End,
        totalTicketsSold: 150,
        totalSalesRevenue: 340,
        cashes: 40,
        onlineSales: 100,
        onlineCashes: 15,
        drawerFloat: 100,
        activationsCount: 1,
        openingActiveCount: 2,
        inStockSafeCount: 4,
        removedCount: 0,
        storeId: 'store_amigo',
        storeName: 'AMIGO FOOD MART',
        storeAddress: '2300 MOODY RD, WARNER ROBINS, GA 31088',
        lotteryJurisdiction: 'GA',
        reportEmail: 'amigo@example.com',
        slotsSnapshot: [s1Slot1, s1Slot2],
        soldOutSnapshot: [s1Box1SoldOut]
      };
      s.shiftHistory = [shift1Record];

      // Current Shift 2 state
      s.shiftNumber = 2;
      s.cashierName = 'Bob';
      s.shiftStartedAt = s2Start;
      s.shiftStatus = 'SCANNING_END_SHIFT';
      s.drawerFloat = 100;
      s.onlineSales = 50;
      s.cashes = 20;
      s.onlineCashes = 5;
      s.manualScratchOffSales = null;
      s.manualOnlineSales = null;
      s.manualActivations = null;
      s.manualEmptySlots = null;
      s.dayReportAdjustments = null;
      s.soldOutThisShift = [];
      s.shiftOpeningActiveCount = 2;
      s.slots[0] = { ...s1Slot1, startTicket: 5, currentTicket: 5, ticketsSold: 0, scannedInEndShift: true, activatedThisShift: false };
      s.slots[1] = { ...s1Slot2, startTicket: 5, currentTicket: 7, ticketsSold: 2, scannedInEndShift: true, activatedThisShift: false };
      s.slots[2] = {
        boxNumber: 3, status: 'ACTIVE', gameName: 'GA $5 Quick', gameId: '1410', barcodePrefix: '1410', jurisdiction: 'GA',
        price: 5, packSize: 60, isCountdown: false, packNumber: '3333335', startTicket: 0, currentTicket: 6,
        ticketsSold: 6, scannedInEndShift: true, activatedThisShift: true, activatedAt: '02:05 PM'
      };
      window.saveState(s);

      // 1) Render Get Report (must show Shift 2 ONLY = $50.00, GA Profit = $1.70, NOT Shift 1!)
      window.renderShiftClosedReportPreview();
      const getRepHeaderTotal = document.getElementById('repDocTotalAmount')?.textContent?.trim();
      const getRepSubtotal = document.getElementById('repDocSubtotal')?.textContent?.trim();
      const getRepProfit = document.getElementById('repDocScratchProfit')?.textContent?.trim();
      const getRepNetDrop = document.getElementById('repDocTotalDrop')?.textContent?.trim();
      const getRepSoldRowsText = Array.from(document.querySelectorAll('#repDocTableBody1 tr.row-sold, #repDocSoldBody tr')).map(tr => tr.textContent.trim());

      // 2) Open View Historical Shift #1 Modal
      window.openModalShiftReportViewer('shift_ga_1');
      const histModalStore = document.querySelector('#modalShiftReportViewer .rep-doc-store-name')?.textContent?.trim();
      const histModalTotal = document.getElementById('modalRepDocTotalAmount')?.textContent?.trim();
      const histModalSub = document.getElementById('modalRepDocSubtotal')?.textContent?.trim();
      const histModalProfit = document.getElementById('modalRepDocScratchProfit')?.textContent?.trim();
      document.getElementById('modalShiftReportViewer')?.close?.();

      // 3) Render Day Report (must show complete day cumulative = $390.00 / 158 tix / $22.10 profit / $560.00 expected cash)
      document.getElementById('navDayReport')?.click();
      const drSheetSales = document.getElementById('drSheetTotalSales')?.textContent?.trim();
      const drSheetTickets = document.getElementById('drSheetTickets')?.textContent?.trim();
      const drCardExpected = document.getElementById('drCardExpectedCash')?.textContent?.trim();
      const drSheetExpected = document.getElementById('drSheetReconExpected')?.textContent?.trim();
      const drFinProfit = document.getElementById('drFinScratchProfit')?.textContent?.trim();
      const drFinScratch = document.getElementById('drFinTotal')?.textContent?.trim();
      const drFinTotal = document.getElementById('drFinTotalSales')?.textContent?.trim();
      const drFinDrop = document.getElementById('drFinTotalDrop')?.textContent?.trim();

      // 4) Check Daily Report Tab KPI
      document.getElementById('navHistory')?.click();
      document.getElementById('btnSwitchDailyReport')?.click();
      const dailyTabSales = document.getElementById('kpiDailySalesVal')?.textContent?.trim();
      const dailyTabTickets = document.getElementById('kpiDailyTicketsVal')?.textContent?.trim();

      // 5) Open Settlement & inspect 80mm receipt brand + Expected Cash
      window.openShiftReportModal?.();
      const settleBrand = (document.getElementById('prStoreName') || document.querySelector('#printReceiptSection .receipt-brand'))?.textContent?.trim();
      const settleExpected = document.getElementById('recExpectedCash')?.textContent?.trim();
      document.getElementById('shiftReportModal')?.close?.();

      return {
        getRepHeaderTotal, getRepSubtotal, getRepProfit, getRepNetDrop, getRepSoldRowsText,
        histModalStore, histModalTotal, histModalSub, histModalProfit,
        drSheetSales, drSheetTickets, drCardExpected, drSheetExpected, drFinProfit, drFinScratch, drFinTotal, drFinDrop,
        dailyTabSales, dailyTabTickets,
        settleBrand, settleExpected
      };
    })()`);

    assert.equal(gaResults.getRepHeaderTotal, 'Total $50.00', 'GA Get Report header must show Shift 2 only ($50.00)');
    assert.equal(gaResults.getRepSubtotal, '$50.00', 'GA Get Report subtotal must match Shift 2 ($50.00)');
    assert.equal(gaResults.getRepProfit, '$1.70', 'GA Get Report Scratch Profit (50*0.06 - 1.30)');
    assert.equal(gaResults.getRepNetDrop, '$75.00', 'GA Get Report Net Drop ((50+50) - (20+5))');
    assert.equal(gaResults.getRepSoldRowsText.some(t => t.includes('GA $2 Classic') && t.includes('SOLD OUT')), false, 'Shift 2 Get Report must NOT include Shift 1 sold-out pack');

    assert.equal(gaResults.histModalStore, 'AMIGO FOOD MART');
    assert.equal(gaResults.histModalTotal, 'Total $340.00', 'Historical Shift #1 header must show $340.00');
    assert.equal(gaResults.histModalSub, '$340.00', 'Historical Shift #1 subtotal must show $340.00');
    assert.equal(gaResults.histModalProfit, '$19.10', 'Historical Shift #1 GA profit ($19.10)');

    assert.equal(gaResults.drSheetSales, '$390.00', 'GA Day Report cumulative sales = $390.00');
    assert.equal(gaResults.drSheetTickets, '158', 'GA Day Report cumulative tickets = 158');
    assert.equal(gaResults.drCardExpected, '$560.00', 'GA Day Report Expected Cash = 100 + 390 + 150 - 60 - 20 = $560.00');
    assert.equal(gaResults.drSheetExpected, '$560.00');
    assert.equal(gaResults.drFinProfit, '$22.10', 'GA Day Report Print Sheet Scratch Profit = 390*0.06 - 1.30 = $22.10');
    assert.equal(gaResults.drFinScratch, '$390.00', 'GA Day Report Print Sheet Scratcher Sales = $390.00');
    assert.equal(gaResults.drFinTotal, '$540.00', 'GA Day Report Print Sheet Total Sales = 390 + 150 = $540.00');
    assert.equal(gaResults.drFinDrop, '$460.00', 'GA Day Report Print Sheet Total Drop = 540 - 80 = $460.00');
    assert.equal(gaResults.dailyTabSales, '$340.00', 'GA Closed-Shifts Daily Report Tab shows Shift 1 ($340.00) or cumulative saved history');
    assert.equal(gaResults.dailyTabTickets, '150');

    assert.equal(gaResults.settleBrand, 'AMIGO FOOD MART', 'Thermal receipt header must match active GA store');
    console.log('  PASS: GA Browser E2E (Get Report Shift-Only in DAILY Mode, Historical Shift #1, Day Report Cumulative, Cash Recon, Receipt)');

    // -------------------------------------------------------------
    // SC STORE TEST FLOW (ANISH STORE, SC, SHIFTS mode, count-up + N/A profit + packCost ignored)
    // Shift 1 (closed): Box 1 SC #1714 ($20 / 30 count-up, packCost=300, 1->6 = 5 sold = $100),
    //                   Box 2 SC #1684 ($10 / 30 count-up, 1->8 = 7 sold = $70).
    //                   Shift 1 Scratch = $170.00 (12 tix), Online=$50, Cashes=$30, OnlineCashes=$10, Float=$200
    // Shift 2 (current): Box 2 SC #1684 marked SOLD OUT from 8 -> 030 = 23 sold = $230.00!
    //                   Shift 2 Scratch = $230.00 (23 tix), Online=$25, Cashes=$20, OnlineCashes=$15, Float=$200
    // Day Total: 35 tickets, Scratch=$400.00, Scratch Profit=N/A, Expected Cash = 200 + 400 + 75 - 50 - 25 = $600.00
    // -------------------------------------------------------------
    const scResults = await evalJs(`(() => {
      const s = window.state;
      const now = new Date();
      const s1Start = new Date(now.getTime() - 5 * 3600000).toISOString();
      const s1End = new Date(now.getTime() - 2 * 3600000).toISOString();
      const s2Start = new Date(now.getTime() - 60 * 60000).toISOString();

      localStorage.setItem('lotto_current_store_id', 'store_anish');
      s.storeId = 'store_anish';
      s.storeName = 'ANISH STORE';
      s.storeAddress = '100 MAIN ST, COLUMBIA, SC 29201';
      s.lotteryJurisdiction = 'SC';
      s.dataCleared = false;
      s.settings = { ...(s.settings || {}), operationMode: 'SHIFTS', targetEmails: 'anish@example.com' };
      s.totalSlots = 65;
      s.slots = Array.from({ length: 65 }, (_, i) => ({
        boxNumber: i + 1, status: 'EMPTY', packNumber: null, gameName: 'Empty Slot', startTicket: 0, currentTicket: 0, ticketsSold: 0
      }));

      const sc1 = {
        boxNumber: 1, status: 'ACTIVE', gameName: '$1,000,000 Extravaganza', gameId: 'scel_1714', barcodePrefix: '1714',
        jurisdiction: 'SC', price: 20, packSize: 30, packCost: 300, isCountdown: false,
        packNumber: '0543217', basePackNumber: '054321', checkDigit: '7',
        startTicket: 1, currentTicket: 6, ticketsSold: 5, scannedInEndShift: true, activatedThisShift: false
      };
      const sc2 = {
        boxNumber: 2, status: 'ACTIVE', gameName: 'Palmetto Riches', gameId: 'scel_1684', barcodePrefix: '1684',
        jurisdiction: 'SC', price: 10, packSize: 30, packCost: 150, isCountdown: false,
        packNumber: '0987654', basePackNumber: '098765', checkDigit: '4',
        startTicket: 1, currentTicket: 8, ticketsSold: 7, scannedInEndShift: true, activatedThisShift: false
      };
      s.shiftHistory = [{
        id: 'shift_sc_1',
        shiftNumber: 1,
        cashier: 'Anish',
        startedAt: s1Start,
        endedAt: s1End,
        totalTicketsSold: 12,
        totalSalesRevenue: 170,
        cashes: 30,
        onlineSales: 50,
        onlineCashes: 10,
        drawerFloat: 200,
        activationsCount: 0,
        openingActiveCount: 2,
        inStockSafeCount: 2,
        removedCount: 0,
        storeId: 'store_anish',
        storeName: 'ANISH STORE',
        storeAddress: '100 MAIN ST, COLUMBIA, SC 29201',
        lotteryJurisdiction: 'SC',
        reportEmail: 'anish@example.com',
        slotsSnapshot: [sc1, sc2],
        soldOutSnapshot: []
      }];

      // Shift 2: Box 2 marked SOLD_OUT from opening #008 through #030 -> 23 sold ($230)
      s.shiftNumber = 2;
      s.cashierName = 'Anish';
      s.shiftStartedAt = s2Start;
      s.shiftStatus = 'SCANNING_END_SHIFT';
      s.drawerFloat = 200;
      s.onlineSales = 25;
      s.cashes = 20;
      s.onlineCashes = 15;
      s.manualScratchOffSales = null;
      s.manualOnlineSales = null;
      s.dayReportAdjustments = null;
      s.slots[0] = { ...sc1, startTicket: 6, currentTicket: 6, ticketsSold: 0, scannedInEndShift: true };
      s.slots[1] = {
        ...sc2, status: 'SOLD_OUT', isSoldOut: true, startTicket: 8, currentTicket: 30, ticketsSold: 23, scannedInEndShift: false
      };
      s.soldOutThisShift = [{
        boxNumber: 2, gameName: 'Palmetto Riches', gameId: 'scel_1684', barcodePrefix: '1684',
        jurisdiction: 'SC', price: 10, packSize: 30, packCost: 150, isCountdown: false,
        packNumber: '0987654', basePackNumber: '098765', checkDigit: '4',
        startTicket: 8, closeTicket: 30, ticketsSold: 23, salesAmount: 230, isSoldOut: true
      }];
      window.saveState(s);

      window.renderShiftClosedReportPreview();
      const getRepHeaderTotal = document.getElementById('repDocTotalAmount')?.textContent?.trim();
      const getRepProfit = document.getElementById('repDocScratchProfit')?.textContent?.trim();
      const getRepBox1PackCell = document.querySelector('#repDocTableBody1 tr:first-child td:nth-child(2)')?.textContent?.trim();

      window.openModalShiftReportViewer('shift_sc_1');
      const histModalProfit = document.getElementById('modalRepDocScratchProfit')?.textContent?.trim();
      const histModalStore = document.querySelector('#modalShiftReportViewer .rep-doc-store-name')?.textContent?.trim();
      document.getElementById('modalShiftReportViewer')?.close?.();

      document.getElementById('navDayReport')?.click();
      const drSheetSales = document.getElementById('drSheetTotalSales')?.textContent?.trim();
      const drSheetTickets = document.getElementById('drSheetTickets')?.textContent?.trim();
      const drCardExpected = document.getElementById('drCardExpectedCash')?.textContent?.trim();
      const drFinProfit = document.getElementById('drFinScratchProfit')?.textContent?.trim();

      window.openShiftReportModal?.();
      const settleBrand = (document.getElementById('prStoreName') || document.querySelector('#printReceiptSection .receipt-brand'))?.textContent?.trim();
      const settleExpected = document.getElementById('recExpectedCash')?.textContent?.trim();
      const settleTotalRev = document.getElementById('repTotalRevenue')?.textContent?.trim();
      document.getElementById('shiftReportModal')?.close?.();

      return {
        getRepHeaderTotal, getRepProfit, getRepBox1PackCell,
        histModalProfit, histModalStore,
        drSheetSales, drSheetTickets, drCardExpected, drFinProfit,
        settleBrand, settleExpected, settleTotalRev
      };
    })()`);

    assert.equal(scResults.getRepHeaderTotal, 'Total $230.00', 'SC Get Report Shift 2 (#008->SOLD_OUT = 23 * $10)');
    assert.equal(scResults.getRepProfit, 'N/A', 'SC Get Report Scratch Profit must be N/A');
    assert.equal(scResults.getRepBox1PackCell, '054321', `Expected zero-preserved 6-digit SC pack format 054321, got ${scResults.getRepBox1PackCell}`);
    assert.equal(scResults.histModalStore, 'ANISH STORE');
    assert.equal(scResults.histModalProfit, 'N/A', 'SC Historical Shift Viewer Scratch Profit must be N/A');
    assert.equal(scResults.drSheetSales, '$400.00', 'SC Day Report cumulative = $100 + $70 + $230 = $400.00 (ignores packCost)');
    assert.equal(scResults.drSheetTickets, '35', 'SC Day Report cumulative tickets = 5 + 7 + 23 = 35');
    assert.equal(scResults.drCardExpected, '$600.00', 'SC Day Report Expected Cash = 200 + 400 + 75 - 50 - 25 = $600.00');
    assert.equal(scResults.drFinProfit, 'N/A', 'SC Day Report Print Sheet Scratch Profit must be N/A');
    assert.equal(scResults.settleBrand, 'ANISH STORE', 'Thermal receipt header must dynamically display ANISH STORE');
    assert.equal(scResults.settleTotalRev, '$230.00', 'SC Settlement SHIFTS mode revenue = $230.00');
    assert.equal(scResults.settleExpected, '$420.00', 'SC Shift 2 Settlement Expected Cash = 200 + 230 + 25 - 20 - 15 = $420.00');
    console.log('  PASS: SC Browser E2E (Count-Up 1->6=5 & 8->SOLD_OUT=23, SC Pack Format, N/A Profit, Ignored packCost, $600 Expected Cash, Receipt)');

    // Fictional DESC State (ZZ) Browser E2E: countdown math stays covered for future DESC states
    const zzResults = await evalJs(`(() => {
      const s = window.state;
      s.storeId = 'store_zz_desc';
      s.storeName = 'ZZ DESC TEST';
      s.lotteryJurisdiction = 'ZZ';
      s.lotteryState = 'ZZ';
      s.stateConfig = { stateCode: 'ZZ', numberingDirection: 'DESC', jurisdiction: 'ZZ' };
      s.shiftStatus = 'SCANNING_END_SHIFT';
      s.shiftHistory = [];
      s.slots = Array.from({ length: 65 }, (_, i) => ({
        boxNumber: i + 1, status: 'EMPTY', packNumber: null, gameName: 'Empty Slot', startTicket: 0, currentTicket: 0, ticketsSold: 0
      }));
      s.slots[0] = {
        boxNumber: 1, status: 'ACTIVE', gameName: 'ZZ Countdown', barcodePrefix: '9911',
        jurisdiction: 'ZZ', stateCode: 'ZZ', numberingDirection: 'DESC', price: 10, packSize: 30, isCountdown: true,
        packNumber: '0123456', startTicket: 0, currentTicket: 24, ticketsSold: 5, scannedInEndShift: true
      };
      s.soldOutThisShift = [{
        boxNumber: 2, gameName: 'ZZ Sold Out', barcodePrefix: '9912',
        jurisdiction: 'ZZ', stateCode: 'ZZ', numberingDirection: 'DESC', price: 10, packSize: 30, isCountdown: true,
        packNumber: '0654321', startTicket: 22, closeTicket: 0, ticketsSold: 23, salesAmount: 230, isSoldOut: true
      }];
      window.saveState(s);
      window.renderShiftClosedReportPreview();
      return { repTotal: document.getElementById('repDocTotalAmount')?.textContent?.trim() };
    })()`);
    assert.equal(zzResults.repTotal, 'Total $280.00', 'Fictional DESC State (ZZ) 0->24=5 ($50) + 22->000 SOLD_OUT=23 ($230) = $280');
    console.log('  PASS: Fictional DESC State (ZZ) Browser E2E (Countdown 0->24=5 & 22->000 SOLD_OUT=23)');
  } finally {
    try { ws?.close(); } catch {}
    chrome?.kill('SIGKILL');
    vite?.kill('SIGKILL');
    backend?.kill('SIGKILL');
    await sleep(400);
    try { fs.rmSync(profileDir, { recursive: true, force: true }); } catch {}
    try { fs.rmSync(tempDataDir, { recursive: true, force: true }); } catch {}
  }
}

runBrowserAudit()
  .then(() => {
    console.log('\nALL GA & SC REPORT ACCURACY AUDIT TESTS PASSED');
    process.exit(0);
  })
  .catch((err) => {
    console.error('\nAudit suite failed:', err);
    process.exit(1);
  });
