import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  calculateSlotSoldTickets,
  calculateSlotRemainingTickets,
  calculateSoldOutRecordTickets,
  computeReportBoxSoldCount,
  determinePackDirection,
  hasActiveSlotSalesProgress,
  shouldBackfillSlotStartTicket,
  loadState,
  getStoreStorageKey
} from '../src/data.js';
import { getScreenDayReportData } from '../src/dayReportData.js';

const storageMap = new Map();
if (typeof globalThis.localStorage === 'undefined') {
  globalThis.localStorage = {
    getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
    setItem: (k, v) => storageMap.set(k, String(v)),
    removeItem: (k) => storageMap.delete(k),
    clear: () => storageMap.clear()
  };
}
if (typeof globalThis.window === 'undefined') {
  globalThis.window = { localStorage: globalThis.localStorage };
}

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`  ✓ PASS: ${name}`);
}

console.log('=== CLIENT ISSUE 2: BOX 8 & BOX 38 REPLACEMENT-PACK SALES REGRESSION SUITE ===');

// ---------------------------------------------------------------------------
// 1. Offline Unit Tests
// ---------------------------------------------------------------------------
test('Unit 1: Reload preservation keeps startTicket=0 -> currentTicket=24 across ASC, DESC, carried & End Shift states', () => {
  const key = getStoreStorageKey('store_amigo');
  localStorage.setItem(key, JSON.stringify({
    storeId: 'store_amigo',
    lotteryJurisdiction: 'GA',
    shiftStatus: 'IN_PROGRESS',
    slots: [
      // Box 8: ascending $2 150-pack carried into next shift / manual sells (ticketsSold=0, activatedThisShift=false)
      { boxNumber: 8, status: 'ACTIVE', gameId: '1411', barcodePrefix: '1411', price: 2, packSize: 150, packNumber: '1834806', startTicket: 0, currentTicket: 24, ticketsSold: 0, activatedThisShift: false, isCountdown: false },
      // Box 38: countdown $10 30-pack (#029 is first ticket) sold 23 from 0 -> 6 (next=#006, 7 remaining) under Owner Decision #4
      { boxNumber: 38, status: 'ACTIVE', gameId: '1422', barcodePrefix: '1422', price: 10, packSize: 30, packNumber: '4358989', startTicket: 0, currentTicket: 6, ticketsSold: 0, activatedThisShift: false, isCountdown: true },
      // Unstarted legacy full countdown roll (0 -> 149) with no progress MUST still heal startTicket -> 149
      { boxNumber: 12, status: 'ACTIVE', gameId: '1904', barcodePrefix: '1904', price: 2, packSize: 150, packNumber: '0025565', startTicket: 0, currentTicket: 149, ticketsSold: 0, activatedThisShift: false }
    ]
  }));

  const loaded = loadState('store_amigo');
  const b8 = loaded.slots.find(s => s.boxNumber === 8);
  const b38 = loaded.slots.find(s => s.boxNumber === 38);
  const b12 = loaded.slots.find(s => s.boxNumber === 12);

  assert.strictEqual(b8.startTicket, 0, 'Box 8 opening 0 preserved on reload');
  assert.strictEqual(b8.currentTicket, 24);
  assert.strictEqual(calculateSlotSoldTickets(b8), 24);

  assert.strictEqual(b38.startTicket, 0, 'Box 38 countdown opening 0 preserved on reload');
  assert.strictEqual(b38.currentTicket, 6);
  assert.strictEqual(calculateSlotSoldTickets(b38), 23);

  assert.strictEqual(b12.startTicket, 149, 'Legacy unstarted countdown boundary 149 heals cleanly');
  assert.strictEqual(calculateSlotSoldTickets(b12), 0);

  // During SCANNING_END_SHIFT, loadState must never rewrite startTicket=0 even for untyped slot with current=24
  assert.strictEqual(
    shouldBackfillSlotStartTicket({ status: 'ACTIVE', packNumber: '1834806', price: 2, packSize: 150, startTicket: 0, currentTicket: 24, ticketsSold: 0 }, 'SCANNING_END_SHIFT'),
    false
  );
  assert.strictEqual(
    hasActiveSlotSalesProgress({ status: 'ACTIVE', isCountdown: true, startTicket: 29, currentTicket: 5, ticketsSold: 0 }),
    true
  );
});

test('Unit 2: Direction-aware sales & backend computeReportBoxSoldCount handle ASC and DESC (no close-open clamp)', () => {
  // Ascending Box 8 ($2 / 150): 0 -> 24 = 24 sold ($48)
  const b8Asc = { boxNumber: 8, price: 2, packSize: 150, startTicket: 0, currentTicket: 24, isCountdown: false };
  assert.strictEqual(calculateSlotSoldTickets(b8Asc), 24);
  assert.strictEqual(calculateSlotRemainingTickets(b8Asc), 126);
  assert.strictEqual(computeReportBoxSoldCount(b8Asc), 24);

  // Countdown Box 8 ($2 / 150): 149 -> 125 = 24 sold ($48)
  const b8Desc = { boxNumber: 8, price: 2, packSize: 150, startTicket: 149, currentTicket: 125, isCountdown: true };
  assert.strictEqual(calculateSlotSoldTickets(b8Desc), 24);
  assert.strictEqual(calculateSlotRemainingTickets(b8Desc), 126);
  assert.strictEqual(computeReportBoxSoldCount({ ...b8Desc, open: '149', close: '125' }), 24);

  // Countdown Box 38 ($10 / 30): 29 -> 5 = 24 sold ($240)
  const b38Desc = { boxNumber: 38, price: 10, packSize: 30, startTicket: 29, currentTicket: 5, isCountdown: true };
  assert.strictEqual(calculateSlotSoldTickets(b38Desc), 24);
  assert.strictEqual(calculateSlotRemainingTickets(b38Desc), 6);
  assert.strictEqual(computeReportBoxSoldCount({ box: 38, price: 10, packSize: 30, open: 29, close: 5, isCountdown: true }), 24);

  // Carry-over ascending roll 10 -> 24 is 14 sold (never assume #024 always equals 24)
  assert.strictEqual(calculateSlotSoldTickets({ startTicket: 10, currentTicket: 24, packSize: 30, isCountdown: false }), 14);
  // Fresh 30-pack countdown 29 -> 24 is 5 sold (never assume #024 means 24)
  assert.strictEqual(calculateSlotSoldTickets({ startTicket: 29, currentTicket: 24, packSize: 30, isCountdown: true }), 5);
});

test('Unit 3: Daily Mode Day Report finds earliest same-day shift for replacement pack across multi-shift carry-over', () => {
  const nowIso = new Date().toISOString();
  const state = {
    storeId: 'store_amigo',
    lotteryJurisdiction: 'GA',
    storeName: 'AMIGO FOOD MART',
    shiftStatus: 'IN_PROGRESS',
    settings: { operationMode: 'DAILY' },
    shiftHistory: [
      // Shift #1 today had Old Pack A (0011707), which sold out; Shift #1 closed with Box 8 old pack sold out
      {
        shiftNumber: 1,
        startedAt: nowIso,
        endedAt: nowIso,
        slotsSnapshot: [
          { boxNumber: 8, status: 'EMPTY', packNumber: null },
          { boxNumber: 38, status: 'SOLD_OUT', barcodePrefix: '1422', packNumber: '4358988', price: 10, packSize: 30, startTicket: 20, currentTicket: 30, isCountdown: false }
        ],
        soldOutSnapshot: [
          { boxNumber: 8, gameName: '15XTRA', barcodePrefix: '1904', price: 2, packNumber: '0011707', packSize: 150, startTicket: 120, closeTicket: 150, ticketsSold: 30, salesAmount: 60, isSoldOut: true },
          { boxNumber: 38, gameName: '50X MONEY', barcodePrefix: '1422', price: 10, packNumber: '4358988', packSize: 30, startTicket: 20, closeTicket: 30, ticketsSold: 10, salesAmount: 100, isSoldOut: true }
        ]
      },
      // Shift #2 today activated Replacement Pack B (0025565) at 000 -> closed at 010 (10 sold), and Box 38 replacement (4358989) 29 -> 19 (10 sold)
      {
        shiftNumber: 2,
        startedAt: nowIso,
        endedAt: nowIso,
        slotsSnapshot: [
          { boxNumber: 8, status: 'ACTIVE', gameName: '15XTRA', barcodePrefix: '1904', price: 2, packNumber: '0025565', packSize: 150, startTicket: 0, currentTicket: 10, ticketsSold: 10, isCountdown: false },
          { boxNumber: 38, status: 'ACTIVE', gameName: '50X MONEY', barcodePrefix: '1422', price: 10, packNumber: '4358989', packSize: 30, startTicket: 29, currentTicket: 19, ticketsSold: 10, isCountdown: true }
        ],
        soldOutSnapshot: []
      }
    ],
    // Live Shift #3 starts at 010 -> 024 (Box 8) and 19 -> 5 (Box 38), combined day sales MUST be 24 each!
    slots: [
      { boxNumber: 8, status: 'ACTIVE', gameName: '15XTRA', barcodePrefix: '1904', price: 2, packNumber: '0025565', packSize: 150, startTicket: 10, currentTicket: 24, ticketsSold: 14, isCountdown: false },
      { boxNumber: 38, status: 'ACTIVE', gameName: '50X MONEY', barcodePrefix: '1422', price: 10, packNumber: '4358989', packSize: 30, startTicket: 19, currentTicket: 5, ticketsSold: 14, isCountdown: true }
    ],
    soldOutThisShift: []
  };

  const dr = getScreenDayReportData(state, { showEmptyBoxes: false });
  const b8Old = dr.boxes.find(b => b.box === 8 && b.isSoldOut);
  const b8Rep = dr.boxes.find(b => b.box === 8 && !b.isSoldOut);
  const b38Old = dr.boxes.find(b => b.box === 38 && b.isSoldOut);
  const b38Rep = dr.boxes.find(b => b.box === 38 && !b.isSoldOut);

  assert.strictEqual(b8Old?.sold, 30);
  assert.strictEqual(b8Rep?.sold, 24, 'Box 8 replacement pack aggregates full day sales (0->24 = 24)');
  assert.strictEqual(b8Rep?.total, 48);
  assert.strictEqual(b38Old?.sold, 10);
  assert.strictEqual(b38Rep?.sold, 24, 'Box 38 countdown replacement aggregates full day sales (29->5 = 24)');
  assert.strictEqual(b38Rep?.total, 240);
});

test('Unit 4: South Carolina 6-digit store keeps replacement pack sales & check digit separate from GA', () => {
  const key = getStoreStorageKey('store_anish');
  localStorage.setItem(key, JSON.stringify({
    storeId: 'store_anish',
    lotteryJurisdiction: 'SC',
    shiftStatus: 'IN_PROGRESS',
    slots: [
      { boxNumber: 8, status: 'ACTIVE', gameId: 'sc1689', barcodePrefix: '1689', jurisdiction: 'SC', price: 10, packSize: 30, packNumber: '149583', checkDigit: '8', packCombined: '149583-8', startTicket: 0, currentTicket: 24, ticketsSold: 0, isCountdown: false }
    ],
    soldOutThisShift: [
      { boxNumber: 8, gameId: 'sc1689', barcodePrefix: '1689', jurisdiction: 'SC', price: 10, packSize: 30, packNumber: '149582', checkDigit: '6', startTicket: 0, closeTicket: 30, ticketsSold: 30, salesAmount: 300, isSoldOut: true }
    ]
  }));

  const loaded = loadState('store_anish');
  assert.strictEqual(loaded.lotteryJurisdiction, 'SC');
  const b8 = loaded.slots.find(s => s.boxNumber === 8);
  assert.strictEqual(b8.packNumber, '149583');
  assert.strictEqual(b8.checkDigit, '8');
  assert.strictEqual(b8.startTicket, 0);
  assert.strictEqual(b8.currentTicket, 24);
  assert.strictEqual(calculateSlotSoldTickets(b8), 24);
});

test('Unit 5: Unscanned declaredOutThere / CARRY_FORWARD stays 0', () => {
  assert.strictEqual(computeReportBoxSoldCount({
    boxNumber: 9, status: 'ACTIVE', packNumber: '0099881', startTicket: 0, currentTicket: 12, ticketsSold: 0,
    declaredOutThere: true, endShiftResolution: 'CARRY_FORWARD', scannedInEndShift: false
  }), 0);
});

// ---------------------------------------------------------------------------
// 2. Real-Browser E2E Tests (Chrome CDP)
// ---------------------------------------------------------------------------
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const POS_BASE_URL = process.env.POS_BASE_URL;

if (POS_BASE_URL && fs.existsSync(CHROME)) {
  console.log('\n--- Running Replacement-Pack Sales Browser E2E against', POS_BASE_URL, '---');
  const CDP_PORT = 9894;
  const profileDir = mkdtempSync(join(tmpdir(), 'chrome-issue2-sales-'));
  const chrome = spawn(CHROME, [
    `--remote-debugging-port=${CDP_PORT}`,
    `--user-data-dir=${profileDir}`,
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--window-size=1366,900',
    POS_BASE_URL
  ], { stdio: 'ignore' });

  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  let ws;
  try {
    let targets = null;
    for (let i = 0; i < 40; i++) {
      try {
        targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json`)).json();
        if (targets?.find(t => t.type === 'page')) break;
      } catch {}
      await sleep(250);
    }
    const page = targets?.find(t => t.type === 'page');
    if (!page) throw new Error('Chrome CDP target unavailable');
    ws = new WebSocket(page.webSocketDebuggerUrl);
    let msgId = 1;
    const pending = new Map();
    ws.onmessage = e => {
      const m = JSON.parse(e.data);
      if (m.id && pending.has(m.id)) {
        pending.get(m.id)(m.result);
        pending.delete(m.id);
      }
    };
    await new Promise(r => ws.onopen = r);

    async function send(method, params = {}) {
      const id = msgId++;
      return await new Promise(resolve => {
        pending.set(id, resolve);
        ws.send(JSON.stringify({ id, method, params }));
      });
    }

    async function evalJs(expression) {
      const res = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
      if (res?.exceptionDetails) {
        throw new Error(res.exceptionDetails.exception?.description || JSON.stringify(res.exceptionDetails));
      }
      return res?.result?.value;
    }

    async function waitForApp() {
      for (let i = 0; i < 60; i++) {
        try {
          if (await evalJs(`typeof window.processScannedBarcode === 'function' && Boolean(window.state)`)) return true;
        } catch {}
        await sleep(250);
      }
      return false;
    }
    assert.strictEqual(await waitForApp(), true, 'App loaded');

    // BT1: Box 8 ($2, 150-pack ASC) & Box 38 ($10, 30-pack DESC via In-Stock Assign onto SOLD_OUT box):
    // Old packs sell out -> Replacements activated -> 24 tickets sold (Box 8 Fix Position & +1; Box 38 DESC +1 x24)
    // -> Cold Page Refresh -> End Shift Closing Scan -> Get Report -> Day Report -> Start New Shift -> History
    await evalJs(`(async () => {
      localStorage.setItem('lotto_current_store_id', 'store_amigo');
      window.state.storeId = 'store_amigo';
      window.state.lotteryJurisdiction = 'GA';
      window.state.settings = { ...(window.state.settings || {}), operationMode: 'DAILY' };
      window.state.shiftStatus = 'IN_PROGRESS';
      window.state.shiftNumber = 1;
      window.state.shiftStartedAt = new Date().toISOString();
      window.state.slots.forEach(s => {
        s.status = 'EMPTY'; s.packNumber = null; s.basePackNumber = null; s.packCombined = null;
        s.checkDigit = null; s.barcodePrefix = ''; s.jurisdiction = null; s.needsActivation = false;
        s.isSoldOut = false; s.declaredOutThere = false; s.scannedInEndShift = false;
        s.scannedBarcodes = []; s.soldBarcodes = []; s.ticketsSold = 0;
        s.startTicket = 0; s.currentTicket = 0; delete s.isCountdown; delete s.endShiftResolution;
      });
      window.state.soldOutThisShift = [];
      window.state.inStockInventory = [];
      window.state.inventory = [];
      window.state.shiftHistory = [];

      // Step 1-2: Original packs on Box 8 and Box 38 sell out via real quick-sell +1 at final ticket
      window.handleSetBoxForTicket(8, '19040011707000', { id: 'g1904', name: '15XTRA', price: 2, packSize: 150, barcodePrefix: '1904' }, null, '15XTRA', 2, 150);
      const s8 = window.state.slots.find(s => s.boxNumber === 8);
      s8.currentTicket = 149;
      window.renderDispenserRack();
      document.querySelector('.box-card[data-box="8"] .quick-sell-btn')?.click();

      window.handleSetBoxForTicket(38, '14224358988020', { id: 'g115', name: '50X MONEY', price: 10, packSize: 30, barcodePrefix: '1422' }, null, '50X MONEY', 10, 30);
      const s38 = window.state.slots.find(s => s.boxNumber === 38);
      // Tag stale carry/direction metadata on Box 38 old pack to prove replacement cleanly wipes stale flags
      s38.declaredOutThere = true;
      s38.endShiftResolution = 'CARRY_FORWARD';
      s38.currentTicket = 29;
      window.renderDispenserRack();
      document.querySelector('.box-card[data-box="38"] .quick-sell-btn')?.click();

      // Step 3-5 Box 8: Replace via handleSetBoxForTicket at #000 (ASC), then sell 4 via +1 + Fix Position (#024)
      window.handleSetBoxForTicket(8, '19040025565000', { id: 'g1904', name: '15XTRA', price: 2, packSize: 150, barcodePrefix: '1904' }, null, '15XTRA', 2, 150);
      const s8New = window.state.slots.find(s => s.boxNumber === 8);
      for (let i = 0; i < 4; i++) {
        document.querySelector('.box-card[data-box="8"] .quick-sell-btn')?.click();
      }
      window.openBoxAdjustModal(s8New);
      document.getElementById('btnFixPosition')?.click();
      const fixInp = document.getElementById('inputFixTicketPosition');
      if (fixInp) fixInp.value = '24';
      document.getElementById('btnConfirmFixTicketPos')?.click();
      document.getElementById('boxAdjustModal')?.close();

      // Step 3-5 Box 38: Assign replacement COUNTDOWN pack (#029 on 30-pack) from Safe In-Stock directly onto SOLD_OUT Box 38
      const b38SafeItem = {
        id: 'stock_b38_rep',
        barcode: '1422-435898-9-029',
        standardBarcode: '1422-435898-9-029',
        barcodePrefix: '1422',
        gameId: 'g115',
        gameNumber: 'Game 1422',
        gameName: '50X MONEY',
        packNumber: '4358989',
        price: 10,
        packSizeNum: 30,
        packSize: '30 tickets',
        position: '029',
        status: 'IN_STOCK',
        jurisdiction: 'GA',
        isCountdown: true
      };
      window.state.inStockInventory.push(b38SafeItem);
      window.openInStockDetailModal(b38SafeItem);
      document.querySelector('#boxMovePickChips .chip[data-box="38"]')?.click();
      document.getElementById('btnExecuteMoveBox')?.click();

      // Step 6 Box 38: Sell 24 tickets via real clicks on card +1 button (countdown 29 -> 5 = 24 sold)
      for (let i = 0; i < 24; i++) {
        document.querySelector('.box-card[data-box="38"] .quick-sell-btn')?.click();
      }

      window.saveState(window.state, 'store_amigo');
      try {
        await fetch('/api/sync-pos-state?storeId=store_amigo', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-store-id': 'store_amigo' },
          body: JSON.stringify({ storeId: 'store_amigo', state: window.state })
        });
      } catch (_) {}
    })()`);

    // Step 7: Cold Refresh / Reload POS and verify neither opening position nor 24 sales got wiped!
    await send('Page.navigate', { url: 'about:blank' });
    await sleep(250);
    await send('Page.navigate', { url: POS_BASE_URL });
    await sleep(1000);
    assert.strictEqual(await waitForApp(), true, 'Reloaded cleanly after 24 sales');

    const afterReload = await evalJs(`(() => {
      const s8 = window.state.slots.find(s => s.boxNumber === 8);
      const s38 = window.state.slots.find(s => s.boxNumber === 38);
      const totals = window.getShiftSalesTotals();
      return {
        b8: { start: s8?.startTicket, curr: s8?.currentTicket, sold: s8?.ticketsSold, calc: window.calculateSlotSoldTickets(s8), isCountdown: s8?.isCountdown },
        b38: { start: s38?.startTicket, curr: s38?.currentTicket, sold: s38?.ticketsSold, calc: window.calculateSlotSoldTickets(s38), isSoldOut: s38?.isSoldOut, isCountdown: s38?.isCountdown, status: s38?.status, declared: s38?.declaredOutThere, res: s38?.endShiftResolution },
        soldOutCount: (window.state.soldOutThisShift || []).length,
        totals
      };
    })()`);
    assert.strictEqual(afterReload.b8.start, 0);
    assert.strictEqual(afterReload.b8.curr, 24);
    assert.strictEqual(afterReload.b8.calc, 24);
    assert.strictEqual(afterReload.b38.status, 'ACTIVE');
    assert.strictEqual(afterReload.b38.isSoldOut, false);
    assert.strictEqual(afterReload.b38.declared, false);
    assert.strictEqual(afterReload.b38.start, 29);
    assert.strictEqual(afterReload.b38.curr, 5);
    assert.strictEqual(afterReload.b38.calc, 24);
    assert.strictEqual(afterReload.soldOutCount, 2);
    passed++;
    console.log('  ✓ PASS: Browser Test 1 (Box 8 ASC + Fix Position & Box 38 DESC +1 x24 onto SOLD_OUT box survive reload)');

    // Step 8-10: End Shift closing scan -> Get Report -> Day Report -> Start New Shift -> Shift History
    await evalJs(`(() => {
      document.getElementById('mainShiftActionBtn')?.click();
      // End Shift closing scan on Box 8 (#024) & Box 38 (#005)
      window.processScannedBarcode('19040025565024');
      window.processScannedBarcode('14224358989005');
      // Open Step 1 -> Step 2 -> Generate Report
      document.getElementById('mainShiftActionBtn')?.click();
      document.getElementById('btnEndShiftStep1Next')?.click();
      document.getElementById('confConfirmBtn')?.click();
    })()`);

    let ended = false;
    for (let i = 0; i < 30; i++) {
      if (await evalJs(`window.state.shiftStatus === 'SHIFT_ENDED'`)) { ended = true; break; }
      await sleep(250);
    }
    assert.strictEqual(ended, true, 'Shift ended and generated report');

    const reports = await evalJs(`(() => {
      const shiftRows = window.buildShiftReportRows(window.state.slots, window.state.soldOutThisShift);
      const b8OldShift = shiftRows.find(r => r.boxNumber === 8 && r.isSoldOut);
      const b8NewShift = shiftRows.find(r => r.boxNumber === 8 && !r.isSoldOut);
      const b38OldShift = shiftRows.find(r => r.boxNumber === 38 && r.isSoldOut);
      const b38NewShift = shiftRows.find(r => r.boxNumber === 38 && !r.isSoldOut);

      // Day Report view
      document.getElementById('navDayReport')?.click();
      const drRows = Array.from(document.querySelectorAll('#drReportTableBody tr'));
      const drRowText = boxNum => drRows.filter(tr => tr.children[0]?.textContent?.trim() === String(boxNum)).map(tr => ({
        pack: tr.children[1]?.textContent?.trim(),
        open: tr.children[3]?.textContent?.trim(),
        close: tr.children[4]?.textContent?.trim(),
        sold: tr.children[5]?.textContent?.trim(),
        total: tr.children[7]?.textContent?.trim(),
        isSoldOutRow: tr.className.includes('sold-out')
      }));

      // Archive shift via Start New Shift and inspect Shift History
      document.getElementById('navSellCounter')?.click();
      document.getElementById('mainShiftActionBtn')?.click();
      const latestHist = window.state.shiftHistory?.[0];
      const histRows = latestHist ? window.buildShiftReportRows(latestHist.slotsSnapshot || [], latestHist.soldOutSnapshot || []) : [];

      return {
        b8OldShift, b8NewShift, b38OldShift, b38NewShift,
        dr8: drRowText(8), dr38: drRowText(38),
        histB8New: histRows.find(r => r.boxNumber === 8 && !r.isSoldOut),
        histB38New: histRows.find(r => r.boxNumber === 38 && !r.isSoldOut),
        histTotalSold: latestHist?.totalTicketsSold,
        histTotalRev: latestHist?.totalSalesRevenue
      };
    })()`);

    assert.strictEqual(reports.b8OldShift?.sold, 150);
    assert.strictEqual(reports.b8NewShift?.sold, 24);
    assert.strictEqual(reports.b8NewShift?.amount, 48);
    assert.strictEqual(reports.b38OldShift?.sold, 10);
    assert.strictEqual(reports.b38NewShift?.sold, 24);
    assert.strictEqual(reports.b38NewShift?.amount, 240);

    assert.strictEqual(reports.dr8.filter(r => !r.isSoldOutRow)[0]?.sold, '24');
    assert.strictEqual(reports.dr8.filter(r => !r.isSoldOutRow)[0]?.total, '$48.00');
    assert.strictEqual(reports.dr38.filter(r => !r.isSoldOutRow)[0]?.sold, '24');
    assert.strictEqual(reports.dr38.filter(r => !r.isSoldOutRow)[0]?.total, '$240.00');

    assert.strictEqual(reports.histB8New?.sold, 24);
    assert.strictEqual(reports.histB38New?.sold, 24);
    passed++;
    console.log('  ✓ PASS: Browser Test 2 (End Shift, Get Report, Day Report, & Shift History all show 24 sold for both Box 8 & Box 38)');

    // BT3: Safe pack autoAddInStockPackToDispenser scanned at closing #024 during SCANNING_END_SHIFT preserves opening 000 -> 24 sold
    const bt3 = await evalJs(`(() => {
      window.state.shiftStatus = 'SCANNING_END_SHIFT';
      const s8 = window.state.slots.find(s => s.boxNumber === 8);
      s8.status = 'SOLD_OUT';
      s8.isSoldOut = true;
      const safePack = {
        id: 'stock_safe_b8',
        barcode: '1904-009911-2-000',
        standardBarcode: '19040099112000',
        barcodePrefix: '1904',
        gameId: 'g1904',
        gameName: '15XTRA',
        packNumber: '0099112',
        price: 2,
        packSizeNum: 150,
        packSize: '150 tickets',
        startTicket: 0,
        position: '000',
        boxNumber: 8,
        status: 'IN_STOCK',
        jurisdiction: 'GA'
      };
      window.state.inStockInventory.push(safePack);
      window.autoAddInStockPackToDispenser(safePack, {
        isValid: true, jurisdiction: 'GA', gameNumber: '1904', packNumber: '0099112',
        ticketNumber: 24, standardBarcode: '19040099112024', displayBarcode: '1904-009911-2-024'
      }, '19040099112024');
      const slotAfter = window.state.slots.find(s => s.boxNumber === 8);
      return {
        pack: slotAfter?.packNumber,
        start: slotAfter?.startTicket,
        curr: slotAfter?.currentTicket,
        sold: window.calculateSlotSoldTickets(slotAfter),
        isSoldOut: slotAfter?.isSoldOut
      };
    })()`);
    assert.strictEqual(bt3.pack, '0099112');
    assert.strictEqual(bt3.start, 0);
    assert.strictEqual(bt3.curr, 24);
    assert.strictEqual(bt3.sold, 24);
    assert.strictEqual(bt3.isSoldOut, false);
    passed++;
    console.log('  ✓ PASS: Browser Test 3 (Safe replacement pack scanned at #024 during End Shift retains opening 000 -> 24 sold)');
  } finally {
    try { ws?.close(); } catch {}
    try { chrome.kill(); } catch {}
    try { rmSync(profileDir, { recursive: true, force: true }); } catch {}
  }
} else {
  console.log('\n[INFO] Skipping live Chrome checks (set POS_BASE_URL to run browser E2E)');
}

console.log(`\n=== PASSED: ${passed} tests ===`);
