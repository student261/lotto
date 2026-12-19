import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  isBoxActive,
  isBoxSoldOut,
  isBoxPendingActivation,
  isBoxEmpty,
  calculateSlotSoldTickets,
  calculateSlotRemainingTickets,
  calculateSoldOutRecordTickets,
  computeReportBoxSoldCount,
  loadState,
  getStoreStorageKey
} from '../src/data.js';
import {
  deduplicateSoldOutRecords,
  isTrueSoldOutRecord,
  formatStorePackNumber
} from '../src/lotteryEngine.js';
import { getInventoryScreenData } from '../src/inventoryData.js';
import { getScreenDayReportData } from '../src/dayReportData.js';
import { getHistoryScreenData, getDailyReportData } from '../src/historyData.js';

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

console.log('=== CLIENT ISSUE 3: SOLD-OUT, BOX IDENTIFICATION & REPORTING REGRESSION SUITE ===');

// ---------------------------------------------------------------------------
// 1. Offline Unit Tests
// ---------------------------------------------------------------------------
test('Unit 1: Box state classification helpers & loadState corrupt empty cleanup', () => {
  const activeSlot = { boxNumber: 1, status: 'ACTIVE', packNumber: '0016624', isSoldOut: false, needsActivation: false };
  const soldOutSlot = { boxNumber: 10, status: 'SOLD_OUT', packNumber: '0016625', isSoldOut: true };
  const legacySoldOutFlaggedActive = { boxNumber: 12, status: 'ACTIVE', packNumber: '0037510', isSoldOut: true };
  const pendingSlot = { boxNumber: 18, status: 'PENDING_ACTIVATION', packNumber: '0037511', needsActivation: true };
  const emptySlot = { boxNumber: 11, status: 'EMPTY', packNumber: null, isSoldOut: false };

  assert.strictEqual(isBoxActive(activeSlot), true);
  assert.strictEqual(isBoxSoldOut(activeSlot), false);
  assert.strictEqual(isBoxEmpty(activeSlot), false);

  assert.strictEqual(isBoxActive(soldOutSlot), false);
  assert.strictEqual(isBoxSoldOut(soldOutSlot), true);
  assert.strictEqual(isBoxEmpty(soldOutSlot), false);

  assert.strictEqual(isBoxActive(legacySoldOutFlaggedActive), false);
  assert.strictEqual(isBoxSoldOut(legacySoldOutFlaggedActive), true);
  assert.strictEqual(isBoxEmpty(legacySoldOutFlaggedActive), false);

  assert.strictEqual(isBoxActive(pendingSlot), false);
  assert.strictEqual(isBoxPendingActivation(pendingSlot), true);
  assert.strictEqual(isBoxEmpty(pendingSlot), false);

  assert.strictEqual(isBoxEmpty(emptySlot), true);
  assert.strictEqual(isBoxSoldOut(emptySlot), false);

  // loadState wipes stale pack/isSoldOut fields accidentally left on an EMPTY slot,
  // while normalizing SOLD_OUT slots with packNumber -> isSoldOut: true
  const key = getStoreStorageKey('store_issue3_cleanup');
  localStorage.setItem(key, JSON.stringify({
    storeId: 'store_issue3_cleanup',
    lotteryJurisdiction: 'GA',
    slots: [
      { boxNumber: 2, status: 'EMPTY', packNumber: null, isSoldOut: true, carriedOverSoldOut: true },
      { boxNumber: 3, status: 'EMPTY', packNumber: '1495826', gameName: 'Cash Money', startTicket: 23, currentTicket: 23 },
      { boxNumber: 10, status: 'SOLD_OUT', packNumber: '0016625', gameName: 'Test 1910', price: 10, packSize: 30, startTicket: 0, currentTicket: 0 }
    ]
  }));

  const loaded = loadState('store_issue3_cleanup');
  const b2 = loaded.slots.find(s => s.boxNumber === 2);
  const b3 = loaded.slots.find(s => s.boxNumber === 3);
  const b10 = loaded.slots.find(s => s.boxNumber === 10);

  assert.strictEqual(isBoxEmpty(b2), true);
  assert.strictEqual(b2.isSoldOut, false);
  assert.strictEqual(isBoxEmpty(b3), true);
  assert.strictEqual(b3.packNumber, null);
  assert.strictEqual(b3.gameName, null);
  assert.strictEqual(isBoxSoldOut(b10), true);
  assert.strictEqual(b10.isSoldOut, true);
});

test('Unit 2: Zero-sales SOLD_OUT & carriedOverSoldOut never inflate ASC/DESC ticket counts', () => {
  // ASC 0 -> 0 SOLD_OUT
  const ascZero = { boxNumber: 10, status: 'SOLD_OUT', isSoldOut: true, price: 5, packSize: 60, startTicket: 0, currentTicket: 0, isCountdown: false };
  assert.strictEqual(calculateSlotSoldTickets(ascZero), 0);
  assert.strictEqual(computeReportBoxSoldCount(ascZero), 0);

  // DESC 030 -> 030 / 029 -> 029 SOLD_OUT (must return 0, never 30 or 60)
  const descZero30 = { boxNumber: 26, status: 'SOLD_OUT', isSoldOut: true, price: 10, packSize: 30, startTicket: 30, currentTicket: 30, isCountdown: true };
  assert.strictEqual(calculateSlotSoldTickets(descZero30), 0);
  assert.strictEqual(computeReportBoxSoldCount(descZero30), 0);

  const descZero29 = { boxNumber: 28, status: 'SOLD_OUT', isSoldOut: true, price: 10, packSize: 30, startTicket: 29, currentTicket: 29, isCountdown: true };
  assert.strictEqual(calculateSlotSoldTickets(descZero29), 0);

  // Explicit 0-sales soldOut record
  assert.strictEqual(calculateSoldOutRecordTickets({
    boxNumber: 10, startTicket: 24, closeTicket: 24, packSize: 30, isCountdown: true, isSoldOut: true, ticketsSold: 0
  }), 0);

  // Partial DESC terminal SOLD_OUT (start 24 through close=30 terminal marker = 30 - 24 + 1 = 7 tickets sold)
  assert.strictEqual(calculateSoldOutRecordTickets({
    boxNumber: 18, startTicket: 24, closeTicket: 30, packSize: 30, isCountdown: true, isSoldOut: true
  }), 7);

  // Carried-over unreplaced prior-shift SOLD_OUT must return 0 in current shift/day math
  const carried = { boxNumber: 12, status: 'SOLD_OUT', isSoldOut: true, carriedOverSoldOut: true, packNumber: '0011707', price: 2, packSize: 150, startTicket: 0, currentTicket: 150, isCountdown: false };
  assert.strictEqual(calculateSlotSoldTickets(carried), 0);
  assert.strictEqual(computeReportBoxSoldCount(carried), 0);
});

test('Unit 3: deduplicateSoldOutRecords separates returns/safe takeouts & collapses duplicate snapshots without merging distinct packs', () => {
  const records = [
    // Duplicate snapshot of Box 4 pack 0016624
    { boxNumber: 4, packNumber: '0016624', gameId: '1910', barcodePrefix: '1910', startTicket: 0, closeTicket: 30, price: 10, packSize: 30, isSoldOut: true, jurisdiction: 'GA' },
    { boxNumber: 4, packNumber: '0016624', gameId: '1910', barcodePrefix: '1910', startTicket: 0, closeTicket: 30, price: 10, packSize: 30, isSoldOut: true, jurisdiction: 'GA' },
    // Different pack 0016625 in Box 4 (must NOT collapse into 0016624!)
    { boxNumber: 4, packNumber: '0016625', gameId: '1910', barcodePrefix: '1910', startTicket: 0, closeTicket: 30, price: 10, packSize: 30, isSoldOut: true, jurisdiction: 'GA' },
    // Genuine zero-sales SOLD_OUT in Box 10
    { boxNumber: 10, packNumber: '0037510', gameId: '1917', barcodePrefix: '1917', startTicket: 0, closeTicket: 0, price: 5, packSize: 60, isSoldOut: true, ticketsSold: 0, jurisdiction: 'GA' },
    // Returned pack & partial Safe take-out (NOT true sell-outs)
    { boxNumber: 18, packNumber: '0037511', gameId: '1917', barcodePrefix: '1917', startTicket: 0, closeTicket: 10, price: 5, packSize: 60, isReturned: true, jurisdiction: 'GA' },
    { boxNumber: 26, packNumber: '0025565', gameId: '1904', barcodePrefix: '1904', startTicket: 0, closeTicket: 12, price: 2, packSize: 150, isPartialTakeOut: true, jurisdiction: 'GA' }
  ];

  const onlySold = deduplicateSoldOutRecords(records, { includeReturns: false, jurisdiction: 'GA', storeId: 'store_amigo' });
  assert.strictEqual(onlySold.length, 3, 'Should keep 0016624, 0016625, and 0-sales 0037510 while excluding duplicate/return/partial');
  assert.strictEqual(isTrueSoldOutRecord(records[3]), true);
  assert.strictEqual(isTrueSoldOutRecord(records[4]), false);
  assert.strictEqual(isTrueSoldOutRecord(records[5]), false);

  const withReturns = deduplicateSoldOutRecords(records, { includeReturns: true, jurisdiction: 'GA', storeId: 'store_amigo' });
  assert.strictEqual(withReturns.length, 5);
});

test('Unit 4: Inventory reconciliation separates Empty, Pending, Active, and Sold-Out (including carried & 0-sold)', () => {
  const inv = getInventoryScreenData({
    storeId: 'store_amigo',
    lotteryJurisdiction: 'GA',
    totalSlots: 65,
    slots: [
      { boxNumber: 1, status: 'ACTIVE', packNumber: '0016624', gameName: 'G1', price: 5, packSize: 60, startTicket: 0, currentTicket: 10 },
      { boxNumber: 2, status: 'SOLD_OUT', isSoldOut: true, carriedOverSoldOut: true, packNumber: '0016625', gameName: 'G1', price: 5, packSize: 60, startTicket: 0, currentTicket: 60 },
      { boxNumber: 3, status: 'PENDING_ACTIVATION', needsActivation: true, packNumber: '0037510', gameName: 'G2', price: 10, packSize: 30, startTicket: 0, currentTicket: 0 },
      { boxNumber: 4, status: 'EMPTY', packNumber: null }
    ],
    soldOutThisShift: [
      { boxNumber: 5, packNumber: '0037511', gameName: 'G2', price: 10, packSize: 30, startTicket: 0, closeTicket: 0, isSoldOut: true, ticketsSold: 0 },
      { boxNumber: 5, packNumber: '0037511', gameName: 'G2', price: 10, packSize: 30, startTicket: 0, closeTicket: 0, isSoldOut: true, ticketsSold: 0 }
    ],
    partialTakeOuts: [],
    inStockInventory: [],
    inventory: []
  });

  // Boxes 1..65: Box 1 active, Box 2 SOLD_OUT, Box 3 pending -> only Boxes 4..65 (62 boxes) are empty!
  assert.strictEqual(inv.kpis.emptyBoxesCount, 62, `Expected 62 empty boxes, got ${inv.kpis.emptyBoxesCount}`);
  assert.strictEqual(inv.completedItems.length, 2, 'Deduplicated Box 5 (0-sold) + carried Box 2 SOLD_OUT');
  assert.strictEqual(inv.activeItems.length, 2, 'Box 1 Active + Box 3 Pending');
});

test('Unit 5: getScreenDayReportData + getHistoryScreenData multi-shift Daily aggregation, zero-sales SOLD_OUT, SC isolation & full DOM fields', () => {
  const todayIso1 = new Date();
  todayIso1.setHours(8, 0, 0, 0);
  const todayIso2 = new Date();
  todayIso2.setHours(13, 0, 0, 0);

  const histState = {
    storeId: 'store_anish',
    storeName: 'ANISH STOP N SHOP',
    storeAddress: '100 MAIN ST SC',
    lotteryJurisdiction: 'SC',
    cashierName: 'Anish',
    settings: { operationMode: 'DAILY' },
    shiftStatus: 'IN_PROGRESS',
    shiftNumber: 2,
    shiftStartedAt: todayIso2.toISOString(),
    cashes: 15,
    onlineSales: 20,
    onlineCashes: 5,
    slots: [
      // Box 10: explicit 0-sales SOLD_OUT carried over into Shift 2 (recorded in Shift 1 soldOutSnapshot with 0 sold)
      { boxNumber: 10, status: 'SOLD_OUT', isSoldOut: true, carriedOverSoldOut: true, packNumber: '047212', gameName: 'SC GAME 10', price: 2, packSize: 150, startTicket: 0, currentTicket: 0, ticketsSold: 0, jurisdiction: 'SC' },
      // Box 12: Shift 1 verified 000 -> 015 ($30); Shift 2 carried forward untouched
      { boxNumber: 12, status: 'ACTIVE', packNumber: '047213', gameName: 'SC GAME 12', price: 2, packSize: 150, startTicket: 15, currentTicket: 15, ticketsSold: 0, scannedInEndShift: false, declaredOutThere: true, endShiftResolution: 'CARRY_FORWARD', jurisdiction: 'SC' },
      // Box 28: old pack sold out in Shift 1 (047214, 10 sold), replacement pack sold 5 in Shift 2
      { boxNumber: 28, status: 'ACTIVE', packNumber: '047215', gameName: 'SC GAME 28', price: 5, packSize: 60, startTicket: 0, currentTicket: 5, ticketsSold: 5, scannedInEndShift: true, activatedThisShift: true, activatedAt: '1:10 PM', jurisdiction: 'SC' },
      // Box 31: single-shift untouched carry-forward -> must report 0 sold
      { boxNumber: 31, status: 'ACTIVE', packNumber: '047216', gameName: 'SC GAME 31', price: 10, packSize: 30, startTicket: 0, currentTicket: 12, ticketsSold: 0, scannedInEndShift: false, declaredOutThere: true, endShiftResolution: 'CARRY_FORWARD', jurisdiction: 'SC' }
    ],
    soldOutThisShift: [],
    shiftHistory: [
      {
        id: 'sh_1',
        shiftNumber: 1,
        cashier: 'Anish',
        startedAt: todayIso1.toISOString(),
        endedAt: todayIso2.toISOString(),
        cashes: 10,
        onlineSales: 10,
        onlineCashes: 0,
        totalTicketsSold: 25,
        totalSalesRevenue: 80,
        slotsSnapshot: [
          { boxNumber: 12, status: 'ACTIVE', packNumber: '047213', gameName: 'SC GAME 12', price: 2, packSize: 150, startTicket: 0, currentTicket: 15, ticketsSold: 15, scannedInEndShift: true, jurisdiction: 'SC' },
          { boxNumber: 31, status: 'ACTIVE', packNumber: '047216', gameName: 'SC GAME 31', price: 10, packSize: 30, startTicket: 0, currentTicket: 12, ticketsSold: 0, scannedInEndShift: false, declaredOutThere: true, endShiftResolution: 'CARRY_FORWARD', jurisdiction: 'SC' }
        ],
        soldOutSnapshot: [
          { boxNumber: 10, packNumber: '047212', gameName: 'SC GAME 10', price: 2, packSize: 150, startTicket: 0, closeTicket: 0, isSoldOut: true, ticketsSold: 0, jurisdiction: 'SC' },
          { boxNumber: 28, packNumber: '047214', gameName: 'SC GAME 28', price: 5, packSize: 60, startTicket: 0, closeTicket: 10, isSoldOut: true, ticketsSold: 10, jurisdiction: 'SC' },
          // Returned pack should increment returnedCount, NOT soldOutCount!
          { boxNumber: 44, packNumber: '047219', gameName: 'SC RETURN', price: 5, packSize: 60, startTicket: 0, closeTicket: 0, isReturned: true, jurisdiction: 'SC' }
        ]
      }
    ]
  };

  // Shift History preserves snapshots and never invents fake 7:00 AM / 3:00 PM times
  const hist = getHistoryScreenData(histState);
  assert.strictEqual(hist.shifts.length, 1);
  assert.ok(Array.isArray(hist.shifts[0].slotsSnapshot), 'History item preserves slotsSnapshot');
  assert.ok(Array.isArray(hist.shifts[0].soldOutSnapshot), 'History item preserves soldOutSnapshot');
  assert.strictEqual(hist.shifts[0].lotteryJurisdiction, 'SC');

  // Empty history state has zero fake times or rows
  const emptyHist = getHistoryScreenData({ shiftHistory: [] });
  assert.strictEqual(emptyHist.shifts.length, 0);
  const emptyTodayDaily = getDailyReportData({ shiftHistory: [] }, 'Today');
  assert.strictEqual(emptyTodayDaily.totalTickets, 0);
  assert.strictEqual(emptyTodayDaily.totalSales, 0);

  const rep = getScreenDayReportData({ ...histState, shiftStatus: 'SHIFT_ENDED' }, { showEmptyBoxes: false });
  // Box 10: 0 sold ($0), Box 12: 15 verified from Shift 1 ($30), Box 28 old: 10 ($50) + new: 5 ($25), Box 31: 0 (never verified), Box 44 returned: 0
  // Total tickets = 0 + 15 + 10 + 5 = 30; Total instant sales = $0 + $30 + $50 + $25 = $105
  assert.strictEqual(rep.totalTickets, 30, `Expected 30 tickets across today's shifts, got ${rep.totalTickets}`);
  assert.strictEqual(rep.totalInstantSales, 105, `Expected $105 sales, got ${rep.totalInstantSales}`);
  assert.strictEqual(rep.totalScratcherSales, 105, 'DOM renderer field totalScratcherSales populated');
  assert.strictEqual(rep.soldOutCount, 2, 'Only genuine sold-outs (Box 10 & Box 28 old), excluding returned Box 44');
  assert.strictEqual(rep.returnedCount, 1, 'Returned pack counted separately');
  assert.strictEqual(rep.cashes, 25);
  assert.strictEqual(rep.onlineSales, 30);
  assert.strictEqual(rep.onlineCashes, 5);
  assert.strictEqual(rep.lotteryJurisdiction, 'SC');

  const b10Row = rep.boxes.find(b => b.box === 10);
  assert.strictEqual(b10Row?.sold, 0);
  assert.strictEqual(b10Row?.soldLabel, 'Sold Out (0 sold)');
  assert.strictEqual(b10Row?.name, 'SC GAME 10');

  const b12Row = rep.boxes.find(b => b.box === 12);
  assert.strictEqual(b12Row?.sold, 15, 'Shift 1 verified progress preserved despite Shift 2 unverified carry-forward');
  assert.strictEqual(formatStorePackNumber(b12Row.pack, '', rep.lotteryJurisdiction, rep.storeId), '047213');
});

console.log(`Offline Unit Tests Passed: ${passed}`);

// ---------------------------------------------------------------------------
// 2. Real-Browser E2E Tests (Chrome CDP)
// ---------------------------------------------------------------------------
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const POS_BASE_URL = process.env.POS_BASE_URL;

if (POS_BASE_URL && fs.existsSync(CHROME)) {
  console.log('\n--- Running Client Issue 3 Browser E2E against', POS_BASE_URL, '---');
  const CDP_PORT = 9896;
  const profileDir = mkdtempSync(join(tmpdir(), 'chrome-issue3-soldout-'));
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

    // BT1: Amigo (GA) - Zero-sales SOLD_OUT persistence across refresh & New Shift,
    // Set Count Zero -> Empty (NOT SOLD_OUT), replacement pack separation, Reports -> Daily pills, Get Report consistency
    await evalJs(`(() => {
      localStorage.setItem('lotto_current_store_id', 'store_amigo');
      window.state.storeId = 'store_amigo';
      window.state.lotteryJurisdiction = 'GA';
      window.state.settings = { ...(window.state.settings || {}), operationMode: 'DAILY' };
      window.state.shiftStatus = 'IN_PROGRESS';
      window.state.shiftNumber = 1;
      window.state.shiftStartedAt = new Date().toISOString();
      window.state.totalSlots = 65;
      window.state.slots.forEach(s => {
        s.status = 'EMPTY'; s.packNumber = null; s.basePackNumber = null; s.packCombined = null;
        s.checkDigit = null; s.barcodePrefix = ''; s.jurisdiction = null; s.needsActivation = false;
        s.isSoldOut = false; s.carriedOverSoldOut = false; s.declaredOutThere = false; s.scannedInEndShift = false;
        s.scannedBarcodes = []; s.soldBarcodes = []; s.ticketsSold = 0;
        s.startTicket = 0; s.currentTicket = 0; delete s.isCountdown; delete s.endShiftResolution;
      });
      window.state.soldOutThisShift = [];
      window.state.inStockInventory = [];
      window.state.inventory = [];
      window.state.shiftHistory = [];

      // Box 10: 0-sales explicit SOLD_OUT via End Shift box disposition modal (#btnEsrMarkSoldOut)
      window.handleSetBoxForTicket(10, '19100016624000', { id: 'g1910', name: 'CA$H 25', price: 10, packSize: 30, barcodePrefix: '1910' }, null, 'CA$H 25', 10, 30);
      const s10 = window.state.slots.find(s => s.boxNumber === 10);
      s10.startTicket = 30;
      s10.currentTicket = 30;
      window.openEndShiftBoxReviewModal(s10);
      document.getElementById('btnEsrMarkSoldOut')?.click();

      // Box 11: Loaded then cleared via real Set Count Zero (#btnSetCountZero -> Manager PIN 1234) -> clean EMPTY
      window.handleSetBoxForTicket(11, '19100016625000', { id: 'g1910', name: 'CA$H 25', price: 10, packSize: 30, barcodePrefix: '1910' }, null, 'CA$H 25', 10, 30);
      const s11 = window.state.slots.find(s => s.boxNumber === 11);
      window.openBoxAdjustModal(s11);
      document.getElementById('btnSetCountZero')?.click();
      ['1', '2', '3', '4'].forEach(k => document.querySelector('#mgrApprKeypad .mgr-key-btn[data-key="' + k + '"]')?.click());
      document.getElementById('confirmManagerApprBtn')?.click();

      // Box 28: Old pack sold out (4 sold) then replaced with 0037511 (6 sold)
      window.handleSetBoxForTicket(28, '19170037510000', { id: 'g1917', name: 'MILLION', price: 5, packSize: 60, barcodePrefix: '1917' }, null, 'MILLION', 5, 60);
      const s28 = window.state.slots.find(s => s.boxNumber === 28);
      s28.startTicket = 56;
      s28.currentTicket = 59;
      window.renderDispenserRack();
      document.querySelector('.box-card[data-box="28"] .quick-sell-btn')?.click();
      window.handleSetBoxForTicket(28, '19170037511000', { id: 'g1917', name: 'MILLION', price: 5, packSize: 60, barcodePrefix: '1917' }, null, 'MILLION', 5, 60);
      for (let i = 0; i < 6; i++) {
        document.querySelector('.box-card[data-box="28"] .quick-sell-btn')?.click();
      }
      window.saveState(window.state);
    })()`);

    // Cold reload to verify persistence before ending shift
    await send('Page.reload', { ignoreCache: true });
    assert.strictEqual(await waitForApp(), true, 'App reloaded');

    const afterReload = await evalJs(`(() => {
      const s10 = window.state.slots.find(s => s.boxNumber === 10);
      const s11 = window.state.slots.find(s => s.boxNumber === 11);
      const s28 = window.state.slots.find(s => s.boxNumber === 28);
      const c10 = document.querySelector('.box-card[data-box="10"]');
      const r10 = document.querySelector('.ribbon-cell[data-box="10"]');
      const emptyMetric = document.getElementById('ribbonEmptyCount')?.textContent?.trim();
      return {
        b10Status: s10?.status,
        b10Sold: s10?.ticketsSold,
        b10CardText: c10?.textContent || '',
        b10RibbonStatus: r10?.getAttribute('data-status'),
        b11Status: s11?.status,
        b11Pack: s11?.packNumber,
        b11InSoldOut: (window.state.soldOutThisShift || []).some(so => so.boxNumber === 11),
        b28Status: s28?.status,
        b28Pack: s28?.packNumber,
        b28IsSoldOutFlag: s28?.isSoldOut,
        emptyMetric
      };
    })()`);

    assert.strictEqual(afterReload.b10Status, 'SOLD_OUT');
    assert.strictEqual(afterReload.b10Sold, 0);
    assert.ok(afterReload.b10CardText.includes('SOLD OUT (0 sold)'), 'Box 10 badge displays SOLD OUT (0 sold)');
    assert.strictEqual(afterReload.b10RibbonStatus, 'SOLD_OUT');
    assert.strictEqual(afterReload.b11Status, 'EMPTY', 'Set Count Zero on Box 11 yields EMPTY');
    assert.strictEqual(afterReload.b11Pack, null);
    assert.strictEqual(afterReload.b11InSoldOut, false, 'Set Count Zero must not create soldOutThisShift entry');
    assert.strictEqual(afterReload.b28Status, 'ACTIVE', 'Replacement pack on Box 28 stays ACTIVE');
    assert.strictEqual(afterReload.b28Pack, '0037511');
    assert.strictEqual(afterReload.b28IsSoldOutFlag, false, 'isSoldOut never leaks onto replacement pack');
    assert.strictEqual(afterReload.emptyMetric, '63', '65 total - Box 28 active - Box 10 SOLD_OUT = 63 empty');
    passed++;
    console.log('  ✓ PASS: Browser Test 1 (Zero-sales SOLD_OUT persists across reload; Set Count Zero -> Empty; replacement clean)');

    // BT2: End Shift scan Box 28 -> Get Report -> Day Report -> Start New Shift -> Box 10 persists across New Shift -> Reports/Daily pills
    await evalJs(`(() => {
      document.getElementById('mainShiftActionBtn')?.click();
      window.processScannedBarcode('19170037511006');
      document.getElementById('mainShiftActionBtn')?.click();
      document.getElementById('btnEndShiftStep1Next')?.click();
      document.getElementById('confConfirmBtn')?.click();
    })()`);

    let shiftEndedNow = false;
    for (let i = 0; i < 30; i++) {
      shiftEndedNow = await evalJs(`window.state.shiftStatus === 'SHIFT_ENDED'`);
      if (shiftEndedNow) break;
      await sleep(250);
    }
    assert.strictEqual(shiftEndedNow, true, 'End Shift two-step workflow reached SHIFT_ENDED');

    const shiftFlow = await evalJs(`(() => {
      const shiftRows = window.buildShiftReportRows(window.state.slots, window.state.soldOutThisShift);
      document.getElementById('navDayReport')?.click();
      const drB10 = Array.from(document.querySelectorAll('#drReportTableBody tr')).find(tr => tr.children[0]?.textContent?.trim() === '10');
      const drSoldOutCount = document.getElementById('drStatSoldOutCount')?.textContent?.trim();
      const drTotalSales = document.getElementById('drSheetTotalSales')?.textContent?.trim();

      // Start New Shift (Box 10 must remain visibly SOLD_OUT across shift transition without charging Shift 2)
      document.getElementById('navSellCounter')?.click();
      document.getElementById('mainShiftActionBtn')?.click();
      const s10Next = window.state.slots.find(s => s.boxNumber === 10);
      const r10Next = document.querySelector('.ribbon-cell[data-box="10"]');

      // Switch to Reports -> Daily tab and inspect pills & values + Inventory status counts + Shift 1 snapshot modal
      document.getElementById('navHistory')?.click();
      document.querySelector('#histTableBody .btn-hist-view-row, #histTableBody .btn-rpt-view')?.click();
      const modalShiftBodyText = document.getElementById('modalRepDocTableBody')?.textContent || '';
      document.getElementById('modalShiftReportViewer')?.close?.();
      document.getElementById('btnSwitchDailyReport')?.click();
      const pills = Array.from(document.querySelectorAll('#dailyDatePillsRow .btn-daily-pill')).map(el => el.getAttribute('data-date'));
      const dailySales = document.getElementById('kpiDailySalesVal')?.textContent?.trim();

      document.getElementById('tabInventoryStatus')?.click();
      document.getElementById('invStatusFilterAll')?.click();
      const invStatusSoldOutCount = document.getElementById('invStatusCountSoldOut')?.textContent?.trim();
      const invStatusAllText = document.getElementById('invStatusTableBody')?.textContent || '';
      document.getElementById('closeInvStatusBtn')?.click();

      return {
        shiftRows,
        drB10Text: drB10?.textContent || '',
        drSoldOutCount,
        drTotalSales,
        b10NextStatus: s10Next?.status,
        b10NextCarried: s10Next?.carriedOverSoldOut,
        r10NextStatus: r10Next?.getAttribute('data-status'),
        modalShiftBodyText,
        invStatusSoldOutCount,
        invStatusAllText,
        pills,
        dailySales
      };
    })()`);

    const s10Rep = shiftFlow.shiftRows.find(r => r.boxNumber === 10);
    assert.strictEqual(s10Rep?.sold, 0);
    assert.strictEqual(s10Rep?.amount, 0);
    assert.strictEqual(s10Rep?.statusTag, 'Sold Out (0 sold)');
    assert.ok(shiftFlow.drB10Text.includes('Sold Out (0 sold)'), 'Day Report displays Sold Out (0 sold) on Box 10');
    assert.strictEqual(shiftFlow.drSoldOutCount, '2');
    assert.strictEqual(shiftFlow.drTotalSales, '$50.00', 'Box 28 old 4*$5 ($20) + replacement 6*$5 ($30) + Box 10 ($0) = $50.00');
    assert.strictEqual(shiftFlow.b10NextStatus, 'SOLD_OUT', 'Box 10 stays SOLD_OUT across New Shift');
    assert.strictEqual(shiftFlow.b10NextCarried, true);
    assert.strictEqual(shiftFlow.r10NextStatus, 'SOLD_OUT');
    assert.ok(shiftFlow.modalShiftBodyText.includes('Sold Out (0 sold)'), 'Archived Shift modal shows Box 10 snapshot with Sold Out (0 sold)');
    assert.strictEqual(shiftFlow.invStatusSoldOutCount, '2', 'Inventory Status counts both genuine sold-out packs without duplicating');
    assert.ok(shiftFlow.invStatusAllText.includes('Sold Out'), 'Inventory Status shows Box 10 as Sold Out, not Empty Slot');
    assert.ok(!shiftFlow.pills.includes('Oct 17'), 'Dummy Oct 17 pill must never appear');
    assert.ok(shiftFlow.pills.includes('Today'), 'Dynamic Today pill is present');
    assert.strictEqual(shiftFlow.dailySales, '$50.00', 'Daily Report tab matches closed shift sales ($50.00)');
    passed++;
    console.log('  ✓ PASS: Browser Test 2 (End Shift, Get Report, Day Report, New Shift persistence & Reports/Daily tab consistent)');

    // BT3: Non-Amigo SC store email & jurisdiction isolation
    const anishIsolation = await evalJs(`(() => {
      localStorage.setItem('lotto_current_store_id', 'store_anish');
      window.state = window.loadState('store_anish');
      window.state.storeId = 'store_anish';
      window.state.storeName = 'ANISH STORE';
      window.state.lotteryJurisdiction = 'SC';
      window.state.reportEmail = '';
      window.state.settingsReportEmails = [];
      window.renderDispenserRack();
      window.showShiftClosedView?.();
      const scEmailLbl = document.getElementById('scCardEmailLabel')?.textContent || '';
      const drEmailInput = document.getElementById('drEmailRecipientInput')?.value || '';
      return { scEmailLbl, drEmailInput };
    })()`);

    assert.ok(!anishIsolation.scEmailLbl.includes('amigofoodmart2300'), 'SC store closed-shift view never shows Amigo email');
    assert.ok(!anishIsolation.drEmailInput.includes('amigofoodmart2300'), 'SC store email input never defaults to Amigo email');
    passed++;
    console.log('  ✓ PASS: Browser Test 3 (Anish SC store isolated from Amigo email defaults)');
  } finally {
    try { ws?.close(); } catch {}
    try { chrome?.kill(); } catch {}
    try { rmSync(profileDir, { recursive: true, force: true }); } catch {}
  }
}

console.log(`\nALL CLIENT ISSUE 3 CHECKS PASSED (${passed} total)`);
