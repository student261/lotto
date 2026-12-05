import { strict as assert } from 'node:assert';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getHistoryScreenData, getDailyReportData } from '../src/historyData.js';
import { getScreenDayReportData, getTodayVsYesterdayComparison } from '../src/dayReportData.js';

const mockStorage = new Map();
globalThis.localStorage = {
  getItem: (k) => (mockStorage.has(k) ? mockStorage.get(k) : null),
  setItem: (k, v) => mockStorage.set(k, String(v)),
  removeItem: (k) => mockStorage.delete(k)
};
if (!globalThis.window) globalThis.window = { state: null };

// --- Part A: Unit checks for immediate closed-shift inclusion & matching labels ---
{
  const nowIso = new Date().toISOString();
  const closedState = {
    storeId: 'store_amigo',
    storeName: 'Amigo Food Mart',
    lotteryJurisdiction: 'GA',
    cashierName: 'Alice',
    shiftNumber: 2,
    shiftStatus: 'SHIFT_ENDED',
    shiftStartedAt: nowIso,
    shiftEndedAt: nowIso,
    cashes: 100,
    onlineSales: 50,
    onlineCashes: 10,
    dataCleared: false,
    shiftHistory: [],
    slots: [
      { boxNumber: 1, status: 'ACTIVE', gameId: '1417', barcodePrefix: '1417', gameName: 'SCANNED 1', price: 2, packSize: 150, packNumber: '0011001', startTicket: 0, currentTicket: 10, ticketsSold: 10, scannedInEndShift: true, isCountdown: false },
      { boxNumber: 2, status: 'SOLD_OUT', isSoldOut: true, carriedOverSoldOut: false, gameId: '1917', barcodePrefix: '1917', gameName: 'SOLDOUT PACK', price: 10, packSize: 30, packNumber: '0022001', startTicket: 0, currentTicket: 30, ticketsSold: 30, isCountdown: false },
      { boxNumber: 3, status: 'SOLD_OUT', isSoldOut: true, carriedOverSoldOut: false, gameId: '1910', barcodePrefix: '1910', gameName: 'ZERO SOLDOUT', price: 10, packSize: 30, packNumber: '0033001', startTicket: 30, currentTicket: 30, ticketsSold: 0, isCountdown: false },
      { boxNumber: 4, status: 'ACTIVE', gameId: '1898', barcodePrefix: '1898', gameName: 'CARRY BOX 4', price: 5, packSize: 60, packNumber: '0044001', startTicket: 5, currentTicket: 5, ticketsSold: 0, declaredOutThere: true, endShiftResolution: 'CARRY_FORWARD', scannedInEndShift: false, isCountdown: false },
      { boxNumber: 5, status: 'ACTIVE', gameId: '1417', barcodePrefix: '1417', gameName: 'UNTOUCHED BOX 5', price: 2, packSize: 150, packNumber: '0055001', startTicket: 0, currentTicket: 15, ticketsSold: 0, scannedInEndShift: false, isCountdown: false },
      { boxNumber: 6, status: 'SOLD_OUT', isSoldOut: true, carriedOverSoldOut: true, gameId: '1417', barcodePrefix: '1417', gameName: 'PRIOR SHIFT SO', price: 2, packSize: 150, packNumber: '0066001', startTicket: 0, currentTicket: 150, ticketsSold: 0, isCountdown: false }
    ],
    soldOutThisShift: [
      { boxNumber: 2, gameName: 'SOLDOUT PACK', price: 10, packSize: 30, packNumber: '0022001', startTicket: 0, closeTicket: 30, ticketsSold: 30, salesAmount: 300, isSoldOut: true, isCountdown: false },
      { boxNumber: 3, gameName: 'ZERO SOLDOUT', price: 10, packSize: 30, packNumber: '0033001', startTicket: 30, closeTicket: 30, ticketsSold: 0, salesAmount: 0, isSoldOut: true, isCountdown: false }
    ]
  };

  const hist = getHistoryScreenData(closedState);
  assert.equal(hist.shifts.length, 1, 'Closed shift appears immediately in Shift Reports before Start New Shift');
  assert.equal(hist.shifts[0].shift, '#2');
  assert.equal(hist.shifts[0].tickets, 40);
  assert.equal(hist.shifts[0].sales, 320);

  const daily = getDailyReportData(closedState, 'Today');
  assert.equal(daily.closedCount, 1, 'Closed shift appears immediately in Daily Report Today before Start New Shift');
  assert.equal(daily.totalTickets, 40);
  assert.equal(daily.totalSales, 320);

  const dayRep = getScreenDayReportData(closedState, { showEmptyBoxes: false });
  assert.equal(dayRep.totalTickets, 40);
  assert.equal(dayRep.totalInstantSales, 320);
  assert.equal(dayRep.soldOutCount, 2);

  const r2 = dayRep.boxes.find(b => b.box === 2);
  const r3 = dayRep.boxes.find(b => b.box === 3);
  const r4 = dayRep.boxes.find(b => b.box === 4);
  const r5 = dayRep.boxes.find(b => b.box === 5);
  const r6 = dayRep.boxes.find(b => b.box === 6);
  assert.equal(r2?.soldLabel, 'SOLD OUT');
  assert.equal(r3?.soldLabel, 'Sold Out (0 sold)');
  assert.equal(r4?.soldLabel, 'MANUALLY DECLARED OUT THERE — NOT SCANNED');
  assert.equal(r4?.sold, 0);
  assert.equal(r5?.soldLabel, 'EXCLUDED — NOT SCANNED');
  assert.equal(r5?.sold, 0);
  assert.equal(r6?.soldLabel, 'SOLD OUT (Prior Shift)');
  assert.equal(r6?.sold, 0);

  const cmp = getTodayVsYesterdayComparison(closedState);
  assert.equal(cmp.today.totalTickets, 40);
  assert.equal(cmp.today.totalSales, 320);
  console.log('  PASS: A1. Closed shift visible immediately in Reports & Day Report with matching totals and labels');

  // If Start New Shift archives the exact shift into shiftHistory and resets current shift, no duplicate row appears
  const afterNewShift = {
    ...closedState,
    shiftStatus: 'IN_PROGRESS',
    shiftNumber: 3,
    soldOutThisShift: [],
    shiftHistory: [hist.shifts[0]],
    slots: [{ boxNumber: 1, status: 'ACTIVE', packNumber: '0011001', price: 2, packSize: 150, startTicket: 10, currentTicket: 10, ticketsSold: 0 }]
  };
  const histAfter = getHistoryScreenData(afterNewShift);
  assert.equal(histAfter.shifts.length, 1, 'Archived shift appears exactly once after Start New Shift');
  assert.equal(histAfter.shifts[0].sales, 320);
  console.log('  PASS: A2. Archived shift not duplicated after Start New Shift');
}

// --- Part B: Isolated Chrome CDP End-to-End Verification ---
const CHROME_EXE = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function waitForHttp(url, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try { if ((await fetch(url)).ok) return true; } catch {}
    await sleep(250);
  }
  return false;
}

async function runBrowserE2E() {
  const API_PORT = 3093;
  const VITE_PORT = 5193;
  const CDP_PORT = 9364;
  const BASE_URL = `http://127.0.0.1:${VITE_PORT}`;

  const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lotto-issue5-data-'));
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lotto-issue5-chrome-'));
  let backend = null, vite = null, chrome = null, ws = null;

  try {
    fs.writeFileSync(path.join(tempDataDir, 'admin_state.json'), JSON.stringify({
      admins: [],
      stores: [{ id: 'store_amigo', name: 'Amigo Food Mart', status: 'APPROVED', lotteryJurisdiction: 'GA', totalBoxes: 65 }],
      catalog: []
    }, null, 2));
    backend = spawn(process.execPath, ['server.js'], {
      env: { ...process.env, PORT: String(API_PORT), DATA_DIR: tempDataDir, IS_TEST_BACKEND: 'true', DB_NAME: 'jackpotlo_test', NODE_ENV: 'test' },
      stdio: 'ignore'
    });
    vite = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--port', String(VITE_PORT), '--strictPort'], {
      env: { ...process.env, VITE_PORT: String(VITE_PORT), VITE_API_TARGET: `http://127.0.0.1:${API_PORT}` },
      stdio: 'ignore'
    });
    assert.equal(await waitForHttp(`http://127.0.0.1:${API_PORT}/api/health`, 15000), true);
    assert.equal(await waitForHttp(`${BASE_URL}/app/?bypass_login=1`, 20000), true);

    chrome = spawn(CHROME_EXE, [
      '--headless=new', '--no-sandbox', '--disable-gpu', '--window-size=1366,900',
      `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${profileDir}`, 'about:blank'
    ]);
    let targets = null;
    for (let i = 0; i < 30; i++) {
      try { targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json`)).json(); break; } catch { await sleep(250); }
    }
    const page = targets?.find(t => t.type === 'page');
    assert.ok(page, 'Chrome CDP target found');

    ws = new WebSocket(page.webSocketDebuggerUrl);
    let cid = 0;
    const pending = new Map();
    const send = (method, params = {}) => new Promise((res, rej) => {
      const id = ++cid;
      const timer = setTimeout(() => { pending.delete(id); rej(new Error(`Timeout: ${method}`)); }, 12000);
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

    await new Promise(r => ws.onopen = r);
    await send('Runtime.enable');
    await send('Page.enable');
    await send('Page.navigate', { url: `${BASE_URL}/app/?bypass_login=1` });
    for (let i = 0; i < 40; i++) {
      if (await evalJs(`typeof window.confirmEndShift === 'function' && Array.isArray(window.state?.slots) && window.state.slots.length >= 65`)) break;
      await sleep(250);
    }

    await evalJs(`(() => {
      window.state.lotteryJurisdiction = 'GA';
      window.state.shiftStatus = 'SCANNING_END_SHIFT';
      window.state.shiftNumber = 1;
      window.state.cashierName = 'Clerk1';
      window.state.shiftStartedAt = new Date().toISOString();
      window.state.dataCleared = false;
      window.state.soldOutThisShift = [];
      window.state.shiftHistory = [];
      window.state.onlineSales = 50;
      window.state.cashes = 100;
      window.state.onlineCashes = 10;
      window.state.slots.forEach(s => {
        s.status = 'EMPTY'; s.packNumber = null; s.needsActivation = false; s.isSoldOut = false;
        s.carriedOverSoldOut = false; s.scannedInEndShift = false; s.declaredOutThere = false;
        s.ticketsSold = 0; s.startTicket = 0; s.currentTicket = 0; delete s.endShiftResolution; delete s.isCountdown;
      });
      const setSlot = (b, p) => Object.assign(window.state.slots.find(s => s.boxNumber === b), p);
      setSlot(1, { status: 'ACTIVE', gameId: '1417', barcodePrefix: '1417', gameName: 'SCANNED 1', price: 2, packSize: 150, packNumber: '0011001', startTicket: 0, currentTicket: 10, ticketsSold: 10, scannedInEndShift: true, isCountdown: false });
      setSlot(2, { status: 'ACTIVE', gameId: '1917', barcodePrefix: '1917', gameName: 'UNSCANNED MARKED SO', price: 10, packSize: 30, packNumber: '0022001', startTicket: 0, currentTicket: 0, scannedInEndShift: false, isCountdown: false });
      setSlot(3, { status: 'ACTIVE', gameId: '1910', barcodePrefix: '1910', gameName: 'ZERO SO', price: 10, packSize: 30, packNumber: '0033001', startTicket: 30, currentTicket: 30, scannedInEndShift: false, isCountdown: false });
      window.markEndShiftSlotSoldOut(window.state.slots.find(s => s.boxNumber === 3));
      setSlot(4, { status: 'ACTIVE', gameId: '1898', barcodePrefix: '1898', gameName: 'CARRY BOX 4', price: 5, packSize: 60, packNumber: '0044001', startTicket: 5, currentTicket: 5, scannedInEndShift: false, declaredOutThere: true, endShiftResolution: 'CARRY_FORWARD', isCountdown: false });
      setSlot(5, { status: 'SOLD_OUT', isSoldOut: true, carriedOverSoldOut: true, gameId: '1417', barcodePrefix: '1417', gameName: 'PRIOR SO', price: 2, packSize: 150, packNumber: '0055001', startTicket: 0, currentTicket: 150, ticketsSold: 0, isCountdown: false });

      // Select Box 2 unscanned checkbox explicitly -> Sold Out -> close shift
      document.getElementById('mainShiftActionBtn')?.click();
      document.querySelectorAll('#unscannedConfirmList .unscanned-select-cb').forEach(cb => { cb.checked = true; cb.dispatchEvent(new Event('change', { bubbles: true })); });
      document.getElementById('btnUnscannedConfirmSoldOut')?.click();
      document.getElementById('btnEndShiftStep1Next')?.click();
      document.getElementById('confConfirmBtn')?.click();
    })()`);

    let ended = false;
    for (let i = 0; i < 30; i++) {
      if (await evalJs(`window.state.shiftStatus === 'SHIFT_ENDED'`)) { ended = true; break; }
      await sleep(250);
    }
    assert.equal(ended, true, 'Shift closed');

    // BEFORE Start New Shift: verify Get Report, Day Report, Reports -> Shift Reports & Daily Report match identically
    const beforeNewShift = await evalJs(`(() => {
      const getRepTotal = document.getElementById('repDocTotalAmount')?.textContent?.trim();
      const getRepTable1 = document.getElementById('repDocTableBody1')?.textContent || '';

      document.getElementById('navDayReport')?.click();
      const drTotal = document.getElementById('drSheetTotalSales')?.textContent?.trim();
      const drTickets = document.getElementById('drSheetTickets')?.textContent?.trim();
      const drBody = document.getElementById('drReportTableBody')?.textContent || '';

      // Reports -> Shift Reports (BEFORE Start New Shift!)
      document.getElementById('navHistory')?.click();
      const histKpiSales = document.getElementById('histKpiTotalSales')?.textContent?.trim();
      const histKpiTickets = document.getElementById('histKpiTicketsSold')?.textContent?.trim();
      const histRowsCount = document.querySelectorAll('#histTableBody tr[data-shift-id]').length;
      const histTableText = document.getElementById('histTableBody')?.textContent || '';

      // Open Shift Report View modal for the closed shift
      document.querySelector('#histTableBody .btn-rpt-view')?.click();
      const modalOpen = Boolean(document.getElementById('modalShiftReportViewer')?.open);
      const modalTotal = document.getElementById('modalRepDocTotalAmount')?.textContent?.trim();
      const modalBodyText = document.getElementById('modalRepDocTableBody')?.textContent || '';
      document.getElementById('modalShiftReportViewer')?.close?.();

      // Reports -> Daily Report tab (BEFORE Start New Shift!)
      document.getElementById('btnSwitchDailyReport')?.click();
      const dailySales = document.getElementById('kpiDailySalesVal')?.textContent?.trim();
      const dailyTickets = document.getElementById('kpiDailyTicketsVal')?.textContent?.trim();
      const dailyShiftsCount = document.getElementById('kpiDailyShiftsVal')?.textContent?.trim();
      const dailyTableRowsCount = document.querySelectorAll('#dailyShiftsTableBody tr[data-shift-id]').length;

      return {
        getRepTotal, getRepTable1,
        drTotal, drTickets, drBody,
        histKpiSales, histKpiTickets, histRowsCount, histTableText,
        modalOpen, modalTotal, modalBodyText,
        dailySales, dailyTickets, dailyShiftsCount, dailyTableRowsCount
      };
    })()`);

    assert.equal(beforeNewShift.getRepTotal, 'Total $320.00');
    assert.equal(beforeNewShift.drTotal, '$320.00');
    assert.equal(beforeNewShift.drTickets, '40');
    assert.equal(beforeNewShift.histRowsCount, 1, 'Shift Reports already lists closed shift BEFORE Start New Shift');
    assert.equal(beforeNewShift.histKpiSales, '$320.00');
    assert.equal(beforeNewShift.histKpiTickets, '40');
    assert.equal(beforeNewShift.modalOpen, true);
    assert.equal(beforeNewShift.modalTotal, 'Total $320.00');
    assert.equal(beforeNewShift.dailyShiftsCount, '1', 'Daily Report already shows 1 closed shift BEFORE Start New Shift');
    assert.equal(beforeNewShift.dailyTableRowsCount, 1);
    assert.equal(beforeNewShift.dailySales, '$320.00');
    assert.equal(beforeNewShift.dailyTickets, '40');

    for (const label of ['SOLD OUT', 'Sold Out (0 sold)', 'MANUALLY DECLARED OUT THERE — NOT SCANNED', 'SOLD OUT (Prior Shift)']) {
      assert.ok(beforeNewShift.getRepTable1.includes(label), `Get Report includes "${label}"`);
      assert.ok(beforeNewShift.drBody.includes(label), `Day Report includes "${label}"`);
      assert.ok(beforeNewShift.modalBodyText.includes(label), `Reports modal includes "${label}"`);
    }
    console.log('  PASS: B1. Before Start New Shift: Get Report, Day Report, Shift Reports, and Daily Report match ($320.00 / 40 tickets / identical labels)');

    // Now click Start New Shift and confirm Shift #1 is NOT duplicated in Shift Reports or Daily Report
    const afterStartShift = await evalJs(`(() => {
      document.getElementById('navSellCounter')?.click();
      document.getElementById('mainShiftActionBtn')?.click();
      document.getElementById('navHistory')?.click();
      const histRows = document.querySelectorAll('#histTableBody tr[data-shift-id]').length;
      const histSales = document.getElementById('histKpiTotalSales')?.textContent?.trim();
      document.getElementById('btnSwitchDailyReport')?.click();
      const dailyRows = document.querySelectorAll('#dailyShiftsTableBody tr[data-shift-id]').length;
      const dailySales = document.getElementById('kpiDailySalesVal')?.textContent?.trim();
      return { histRows, histSales, dailyRows, dailySales, shiftNum: window.state.shiftNumber };
    })()`);
    assert.equal(afterStartShift.shiftNum, 2);
    assert.equal(afterStartShift.histRows, 1);
    assert.equal(afterStartShift.histSales, '$320.00');
    assert.equal(afterStartShift.dailyRows, 1);
    assert.equal(afterStartShift.dailySales, '$320.00');
    console.log('  PASS: B2. After Start New Shift: no duplicate rows and totals remain $320.00');

    console.log('\nALL ISSUE 5 TESTS PASSED (4 / 4)');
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

await runBrowserE2E();
