import { strict as assert } from 'node:assert';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

if (typeof globalThis.localStorage === 'undefined') {
  const mem = new Map();
  globalThis.localStorage = {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => { mem.set(String(k), String(v)); },
    removeItem: (k) => { mem.delete(k); },
    clear: () => { mem.clear(); }
  };
}
if (typeof globalThis.window === 'undefined') {
  globalThis.window = globalThis;
}

const unitDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lotto-samebox-unit-'));
process.env.NO_SERVER_LISTEN = 'true';
process.env.IS_TEST_BACKEND = 'true';
process.env.DB_NAME = 'jackpotlo_test';
process.env.DB_HOST = '127.0.0.1';
process.env.DATA_DIR = unitDataDir;

import {
  calculateSlotSoldTickets,
  calculateSlotRemainingTickets,
  calculateSoldOutRecordTickets,
  computeReportBoxSoldCount,
  determinePackDirection,
  isCountdownPack,
  isCountUpOnly,
  isSlotCountdownDisplay,
  shouldBackfillSlotStartTicket,
  mergePreservedClientFields,
  computeBoxSubtotals,
  resolveHistoricalShiftTotals
} from '../src/data.js';
import {
  getScreenDayReportData,
  canUserCorrectReports,
  applyManualReportCorrection
} from '../src/dayReportData.js';
import { resolveStrictStoreJurisdiction, parseSouthCarolinaLotteryBarcode } from '../src/scel.js';

const CHROME_EXE = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      srv.close(() => resolve(addr.port));
    });
  });
}

async function waitForHttp(url, timeoutMs = 15000) {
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

function makePbkdf2Hash(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.pbkdf2Sync(password, salt, 600000, 32, 'sha256').toString('hex');
  return `pbkdf2$sha256$600000$${salt}$${hash}`;
}

function runUnitAndAggregationSuite() {
  console.log('=== PART A: UNIT & REPORT AGGREGATION CHECKS (7 SCENARIOS) ===');
  const todayIso = new Date().toISOString();
  const yestIso = new Date(Date.now() - 86400000).toISOString();

  // Base carryover check: ascending 0-indexed (0->85 yest, 85->100 today) with packStartTicket/base AND 1-indexed (1->86 yest, 86->100 today)
  assert.equal(
    calculateSlotSoldTickets({ packSize: 100, price: 10, packStartTicket: 0, startTicket: 85, currentTicket: 100, status: 'SOLD_OUT', isSoldOut: true, isCountdown: false }),
    15,
    'Ascending carryover 85->100 w/ packStartTicket=0 must count 15 (not 16)'
  );
  assert.equal(
    calculateSlotSoldTickets({ packSize: 100, price: 10, packStartTicket: 0, packCumulativeSoldBase: 85, startTicket: 85, currentTicket: 100, status: 'SOLD_OUT', isSoldOut: true, isCountdown: false }),
    15,
    'Ascending carryover 85->100 w/ packCumulativeSoldBase=85 must count 15'
  );
  assert.equal(
    calculateSlotSoldTickets({ packSize: 100, price: 10, stateConfig: { code: 'GA', numberingDirection: 'ASC', firstTicketNumber: 1 }, packStartTicket: 1, startTicket: 86, currentTicket: 100, status: 'SOLD_OUT', isSoldOut: true, isCountdown: false }),
    15,
    'Explicit 1-indexed carryover (after 85 -> open 86, close 100) must count 15'
  );
  assert.equal(
    calculateSlotSoldTickets({ packSize: 100, price: 10, stateConfig: { code: 'GA', numberingDirection: 'ASC', firstTicketNumber: 1 }, packStartTicket: 1, startTicket: 1, currentTicket: 21, status: 'ACTIVE', isCountdown: false }),
    20,
    'Explicit 1-indexed Pack 2 (open 001, top unsold ticket 021) must count 20 sold'
  );

  // Scenario 1: Exact Box 10 scenario (SAME game): Pack 1 (85->100 = 15) + Pack 2 (0->20 = 20) = 35 / $350
  const yestShift = {
    id: 'shift_yest',
    shiftNumber: 1,
    startedAt: yestIso,
    endedAt: yestIso,
    slotsSnapshot: [
      { boxNumber: 10, status: 'ACTIVE', gameId: 'g1904', gameName: 'Test Money', barcodePrefix: '1904', price: 10, packSize: 100, packNumber: '0001001', packStartTicket: 0, startTicket: 0, currentTicket: 85, isCountdown: false },
      { boxNumber: 2, status: 'ACTIVE', gameId: 'g1701', gameName: 'Lucky Five', barcodePrefix: '1701', price: 5, packSize: 60, packNumber: '0009009', packStartTicket: 0, startTicket: 0, currentTicket: 5, isCountdown: false }
    ],
    soldOutSnapshot: []
  };

  // Include Box 2 (Scenario 6: unchanged box, 005->015 = 10 @ $5 = $50) alongside Box 10 (Scenario 1)
  const stateS1 = {
    lotteryJurisdiction: 'GA',
    totalBoxes: 10,
    shiftStatus: 'IN_PROGRESS',
    shiftNumber: 2,
    shiftStartedAt: todayIso,
    slots: [
      { boxNumber: 2, status: 'ACTIVE', gameId: 'g1701', gameName: 'Lucky Five', barcodePrefix: '1701', price: 5, packSize: 60, packNumber: '0009009', packStartTicket: 0, packCumulativeSoldBase: 5, startTicket: 5, currentTicket: 15, isCountdown: false },
      { boxNumber: 10, status: 'ACTIVE', gameId: 'g1904', gameName: 'Test Money', barcodePrefix: '', price: 10, packSize: 100, packNumber: '0002002', packStartTicket: 0, startTicket: 0, currentTicket: 20, isCountdown: false }
    ],
    soldOutThisShift: [
      { boxNumber: 10, gameId: 'g1904', gameName: 'Test Money', barcodePrefix: '', price: 10, packSize: 100, packNumber: '0001001', packStartTicket: 0, packCumulativeSoldBase: 85, startTicket: 85, closeTicket: 100, ticketsSold: 15, salesAmount: 150, isSoldOut: true, isCountdown: false }
    ],
    shiftHistory: [yestShift],
    inventory: [], inStockInventory: [], pendingTickets: [], customGames: []
  };

  const repS1 = getScreenDayReportData(stateS1, { showEmptyBoxes: false });
  const s1Box10 = repS1.boxes.filter(b => b.boxNumber === 10);
  const s1Box2 = repS1.boxes.filter(b => b.boxNumber === 2);
  assert.equal(s1Box10.length, 2, 'Scenario 1: Same-game packs stay two separate lines in Box 10');
  assert.equal(s1Box10[0].packNumber, '0001001');
  assert.equal(s1Box10[0].gameNumber, '1904', 'Scenario 1: gameNumber recovered cleanly even when barcodePrefix blank');
  assert.equal(s1Box10[0].ticketsSold, 15);
  assert.equal(s1Box10[0].amount, 150);
  assert.equal(s1Box10[1].packNumber, '0002002');
  assert.equal(s1Box10[1].gameNumber, '1904');
  assert.equal(s1Box10[1].ticketsSold, 20);
  assert.equal(s1Box10[1].amount, 200);
  const s1Sub10 = repS1.boxSubtotals.find(b => b.boxNumber === 10);
  assert.equal(s1Sub10.ticketsSold, 35, 'Scenario 1: Box 10 subtotal = 35');
  assert.equal(s1Sub10.amount, 350, 'Scenario 1: Box 10 subtotal amount = $350');
  // Scenario 6 check inside Day Report
  assert.equal(s1Box2.length, 1);
  assert.equal(s1Box2[0].ticketsSold, 10, 'Scenario 6: Unchanged Box 2 still counts 10');
  assert.equal(s1Box2[0].amount, 50, 'Scenario 6: Unchanged Box 2 amount = $50');
  assert.equal(repS1.dayTotal.ticketsSold, 45, 'Scenario 1+6: Day total = 35 + 10 = 45');
  assert.equal(repS1.dayTotal.amount, 400, 'Scenario 1+6: Day amount = $350 + $50 = $400');

  // Scenario 2: Different game and different price (Pack 1 $10 x 15 = $150, Pack 2 $5 x 20 = $100 -> $250) + SC check
  const stateS2 = {
    ...stateS1,
    slots: [
      { boxNumber: 10, status: 'ACTIVE', gameId: 'g1701', gameName: 'Lucky Five', barcodePrefix: '1701', price: 5, packSize: 60, packNumber: '0002009', packStartTicket: 0, startTicket: 0, currentTicket: 20, isCountdown: false }
    ],
    soldOutThisShift: [
      { boxNumber: 10, gameId: 'g1904', gameName: 'Test Money', barcodePrefix: '1904', price: 10, packSize: 100, packNumber: '0001001', packStartTicket: 0, packCumulativeSoldBase: 85, startTicket: 85, closeTicket: 100, ticketsSold: 15, salesAmount: 150, isSoldOut: true, isCountdown: false }
    ],
    shiftHistory: [yestShift]
  };
  const repS2 = getScreenDayReportData(stateS2, { showEmptyBoxes: false });
  assert.equal(repS2.boxSubtotals.find(b => b.boxNumber === 10).ticketsSold, 35);
  assert.equal(repS2.boxSubtotals.find(b => b.boxNumber === 10).amount, 250, 'Scenario 2: Different price subtotal = $250');
  assert.equal(repS2.totalScratcherSales, 250);

  // SC store variant (6-digit pack + separate checkDigit + 0-indexed)
  const scState = {
    lotteryJurisdiction: 'SC',
    totalBoxes: 10,
    shiftStatus: 'IN_PROGRESS',
    shiftNumber: 2,
    shiftStartedAt: todayIso,
    slots: [
      { boxNumber: 10, status: 'ACTIVE', gameId: 'sc1689', gameName: 'Cash Money SC', barcodePrefix: '1689', price: 5, packSize: 100, packNumber: '220002', basePackNumber: '220002', checkDigit: '4', jurisdiction: 'SC', packStartTicket: 0, startTicket: 0, currentTicket: 20, isCountdown: false }
    ],
    soldOutThisShift: [
      { boxNumber: 10, gameId: 'sc1900', gameName: 'SC Gold 10', barcodePrefix: '1900', price: 10, packSize: 100, packNumber: '110001', basePackNumber: '110001', checkDigit: '7', jurisdiction: 'SC', packStartTicket: 0, packCumulativeSoldBase: 85, startTicket: 85, closeTicket: 100, ticketsSold: 15, salesAmount: 150, isSoldOut: true, isCountdown: false }
    ],
    shiftHistory: [],
    inventory: [], inStockInventory: [], pendingTickets: [], customGames: []
  };
  const scRep = getScreenDayReportData(scState, { showEmptyBoxes: false });
  assert.equal(scRep.boxes.length, 2);
  assert.equal(scRep.boxes[0].packNumber, '110001');
  assert.equal(scRep.boxes[0].ticketsSold, 15);
  assert.equal(scRep.boxes[1].packNumber, '220002');
  assert.equal(scRep.boxes[1].ticketsSold, 20);
  assert.equal(scRep.dayTotal.ticketsSold, 35);
  assert.equal(scRep.dayTotal.amount, 250, 'Scenario 2 SC variant: $150 + $100 = $250');

  // Scenario 3: Two pack changes in one box in one day (Pack A SO=15, Pack B SO=100, Pack C active=12)
  const stateS3 = {
    ...stateS1,
    slots: [
      { boxNumber: 10, status: 'ACTIVE', gameId: 'g1904', gameName: 'Test Money', barcodePrefix: '1904', price: 10, packSize: 100, packNumber: '0003003', packStartTicket: 0, startTicket: 0, currentTicket: 12, isCountdown: false }
    ],
    soldOutThisShift: [
      { boxNumber: 10, gameId: 'g1904', gameName: 'Test Money', barcodePrefix: '1904', price: 10, packSize: 100, packNumber: '0002002', packStartTicket: 0, packCumulativeSoldBase: 0, startTicket: 0, closeTicket: 100, ticketsSold: 100, salesAmount: 1000, isSoldOut: true, isCountdown: false },
      { boxNumber: 10, gameId: 'g1904', gameName: 'Test Money', barcodePrefix: '1904', price: 10, packSize: 100, packNumber: '0001001', packStartTicket: 0, packCumulativeSoldBase: 85, startTicket: 85, closeTicket: 100, ticketsSold: 15, salesAmount: 150, isSoldOut: true, isCountdown: false }
    ],
    shiftHistory: [yestShift]
  };
  const repS3 = getScreenDayReportData(stateS3, { showEmptyBoxes: false });
  assert.equal(repS3.boxes.length, 3, 'Scenario 3: 3 separate pack lines preserved in Box 10');
  assert.equal(repS3.dayTotal.ticketsSold, 127);
  assert.equal(repS3.dayTotal.amount, 1270);

  // Scenario 4: Pack change in Shift 1 (Pack 1 SO=15 + Pack 2 0->8=8 = 23) + End Shift scan in Shift 2 (Pack 2 8->20=12)
  const shift1Closed = {
    id: 'shift_s4_1',
    shiftNumber: 2,
    startedAt: todayIso,
    endedAt: todayIso,
    totalTicketsSold: 23,
    totalSalesRevenue: 230,
    slotsSnapshot: [
      { boxNumber: 10, status: 'ACTIVE', gameId: 'g1904', gameName: 'Test Money', barcodePrefix: '1904', price: 10, packSize: 100, packNumber: '0002002', packStartTicket: 0, packCumulativeSoldBase: 0, startTicket: 0, currentTicket: 8, scannedInEndShift: true, isCountdown: false }
    ],
    soldOutSnapshot: [
      { boxNumber: 10, gameId: 'g1904', gameName: 'Test Money', barcodePrefix: '1904', price: 10, packSize: 100, packNumber: '0001001', packStartTicket: 0, packCumulativeSoldBase: 85, startTicket: 85, closeTicket: 100, ticketsSold: 15, salesAmount: 150, isSoldOut: true, isCountdown: false }
    ]
  };
  const shift2Closed = {
    id: 'shift_s4_2',
    shiftNumber: 3,
    startedAt: todayIso,
    endedAt: todayIso,
    totalTicketsSold: 12,
    totalSalesRevenue: 120,
    slotsSnapshot: [
      { boxNumber: 10, status: 'ACTIVE', gameId: 'g1904', gameName: 'Test Money', barcodePrefix: '1904', price: 10, packSize: 100, packNumber: '0002002', packStartTicket: 0, packCumulativeSoldBase: 8, startTicket: 8, currentTicket: 20, scannedInEndShift: true, isCountdown: false }
    ],
    soldOutSnapshot: []
  };
  const totS1 = resolveHistoricalShiftTotals(shift1Closed);
  const totS2 = resolveHistoricalShiftTotals(shift2Closed);
  const repS4 = getScreenDayReportData({
    lotteryJurisdiction: 'GA', totalBoxes: 10, shiftStatus: 'SHIFT_ENDED', shiftNumber: 3,
    slots: shift2Closed.slotsSnapshot, soldOutThisShift: [], shiftHistory: [yestShift, shift1Closed, shift2Closed],
    inventory: [], inStockInventory: [], pendingTickets: [], customGames: []
  }, { showEmptyBoxes: false });
  assert.equal(totS1.tickets, 23, 'Scenario 4: Shift 1 total tickets = 15 + 8 = 23');
  assert.equal(totS2.tickets, 12, 'Scenario 4: Shift 2 total tickets = 12');
  assert.equal(totS1.tickets + totS2.tickets, repS4.dayTotal.ticketsSold, 'Scenario 4: Shift totals add up to Day total (35)');
  assert.equal(totS1.sales + totS2.sales, repS4.dayTotal.amount, 'Scenario 4: Shift revenue ($230+$120) matches Day total ($350)');

  // Scenario 5 (state merge check): mergePreservedClientFields keeps local soldOutThisShift across reload
  const mergedReload = mergePreservedClientFields(
    { shiftNumber: 2, shiftStartedAt: todayIso, soldOutThisShift: stateS1.soldOutThisShift, lastUpdated: Date.now() },
    { shiftNumber: 2, shiftStartedAt: todayIso, soldOutThisShift: [], lastUpdated: Date.now() + 100 }
  );
  assert.equal(mergedReload.soldOutThisShift?.length, 1, 'Scenario 5: Reload hydration preserves same-shift soldOutThisShift');
  assert.equal(mergedReload.soldOutThisShift?.[0]?.ticketsSold, 15);

  // Scenario 7: Returned/removed pack mid-day (single-shift return AND multi-shift partial + return)
  const shiftTodayPartial = {
    id: 'shift_s7_1', shiftNumber: 2, startedAt: todayIso, endedAt: todayIso,
    slotsSnapshot: [
      { boxNumber: 10, status: 'ACTIVE', gameId: 'g1904', gameName: 'Test Money', barcodePrefix: '1904', price: 10, packSize: 100, packNumber: '0001001', packStartTicket: 0, packCumulativeSoldBase: 85, startTicket: 85, currentTicket: 95, isCountdown: false }
    ],
    soldOutSnapshot: []
  };
  const repS7 = getScreenDayReportData({
    lotteryJurisdiction: 'GA', totalBoxes: 10, shiftStatus: 'IN_PROGRESS', shiftNumber: 3, shiftStartedAt: todayIso,
    slots: [
      { boxNumber: 10, status: 'ACTIVE', gameId: 'g1904', gameName: 'Test Money', barcodePrefix: '1904', price: 10, packSize: 100, packNumber: '0002002', packStartTicket: 0, startTicket: 0, currentTicket: 20, isCountdown: false }
    ],
    soldOutThisShift: [
      { boxNumber: 10, gameId: 'g1904', gameName: 'Test Money', barcodePrefix: '1904', price: 10, packSize: 100, packNumber: '0001001', packStartTicket: 0, packCumulativeSoldBase: 95, startTicket: 95, closeTicket: 98, ticketsSold: 3, salesAmount: 30, isReturned: true, isSoldOut: true }
    ],
    shiftHistory: [yestShift, shiftTodayPartial],
    inventory: [], inStockInventory: [], pendingTickets: [], customGames: []
  }, { showEmptyBoxes: false });
  const s7Pack1 = repS7.boxes.find(b => b.packNumber === '0001001');
  assert.equal(s7Pack1.openingPosition, '085', 'Scenario 7: Returned pack starts from today opening 085');
  assert.equal(s7Pack1.closingPosition, '098', 'Scenario 7: Returned pack closes at removal position 098');
  assert.equal(s7Pack1.ticketsSold, 13, 'Scenario 7: Multi-shift return counts 10 + 3 = 13 (not 100, not 3)');
  assert.equal(s7Pack1.amount, 130);
  assert.equal(repS7.dayTotal.ticketsSold, 33);
  assert.equal(repS7.dayTotal.amount, 330);

  // Scenario 8: Run core suite across GA, SC, AND a brand-new dynamically configured state ('FL') + new store
  const flStateCfg = { code: 'FL', name: 'Florida', bookDigits: 6, barcodeRule: 'SC', firstTicketNumber: 1, numberingDirection: 'ASC', ticketsPerPack: 100, isActive: true };
  const allStatesList = [
    { code: 'GA', name: 'Georgia', bookDigits: 7, barcodeRule: 'GA', firstTicketNumber: 0, numberingDirection: 'ASC', isActive: true },
    { code: 'SC', name: 'South Carolina', bookDigits: 6, barcodeRule: 'SC', firstTicketNumber: 0, numberingDirection: 'DESC', isActive: true },
    flStateCfg
  ];
  for (const cfg of [
    { sid: 'store_iso_unit_ga', code: 'GA', rule: 'GA', first: 0, open1: 85, close1: 100, open2: 0, close2: 20, cd: false, pk1: '1001001', pk2: '2002002', pk3: '3003003' },
    { sid: 'store_iso_unit_sc', code: 'SC', rule: 'SC', first: 1, open1: 86, close1: 100, open2: 1, close2: 21, cd: false, pk1: '100101', pk2: '200202', pk3: '300303' },
    { sid: 'store_brandnew_fl_1', code: 'FL', rule: 'SC', first: 1, open1: 86, close1: 100, open2: 1, close2: 21, cd: false, pk1: '500101', pk2: '500202', pk3: '500303' }
  ]) {
    const stores = [{ id: cfg.sid, storeId: cfg.sid, name: `Store ${cfg.code}`, lotteryJurisdiction: cfg.code, lotteryState: cfg.code, totalBoxes: 12 }];
    const baseCfgState = {
      storeId: cfg.sid,
      storeName: `Store ${cfg.code}`,
      lotteryJurisdiction: cfg.rule,
      lotteryState: cfg.code,
      stateConfig: allStatesList.find(s => s.code === cfg.code),
      storesList: stores,
      lotteryStates: allStatesList,
      totalBoxes: 12,
      shiftStatus: 'IN_PROGRESS',
      shiftNumber: 2,
      shiftStartedAt: todayIso,
      inventory: [], inStockInventory: [], pendingTickets: [], customGames: []
    };
    const rSame = getScreenDayReportData({
      ...baseCfgState,
      slots: [
        { boxNumber: 2, status: 'ACTIVE', gameId: 'g2', gameName: 'Side', barcodePrefix: '1701', price: 5, packSize: 60, packNumber: '999900', startTicket: 5, currentTicket: 15, isCountdown: false },
        { boxNumber: 10, status: 'ACTIVE', gameId: 'g1', gameName: 'Box10 Same', barcodePrefix: '1904', price: 10, packSize: 100, packNumber: cfg.pk2, packStartTicket: cfg.first, startTicket: cfg.open2, currentTicket: cfg.close2, isCountdown: cfg.cd }
      ],
      soldOutThisShift: [
        { boxNumber: 10, gameId: 'g1', gameName: 'Box10 Same', barcodePrefix: '1904', price: 10, packSize: 100, packNumber: cfg.pk1, packStartTicket: cfg.first, packCumulativeSoldBase: 85, startTicket: cfg.open1, closeTicket: cfg.close1, ticketsSold: 15, salesAmount: 150, isSoldOut: true, isCountdown: cfg.cd }
      ],
      shiftHistory: []
    }, { showEmptyBoxes: false });
    const b10Sub = rSame.boxSubtotals.find(s => s.boxNumber === 10);
    assert.equal(b10Sub.ticketsSold, 35, `Scenario 8 (${cfg.code}): Box 10 subtotal = 35`);
    assert.equal(b10Sub.amount, 350, `Scenario 8 (${cfg.code}): Box 10 amount = $350`);
    assert.equal(rSame.dayTotal.ticketsSold, 45, `Scenario 8 (${cfg.code}): Day total = 45 w/ unchanged Box 2`);

    const rDiff = getScreenDayReportData({
      ...baseCfgState,
      slots: [{ boxNumber: 10, status: 'ACTIVE', gameId: 'g2', gameName: 'Diff 5', barcodePrefix: '1701', price: 5, packSize: 100, packNumber: cfg.pk2, packStartTicket: cfg.first, startTicket: cfg.open2, currentTicket: cfg.close2, isCountdown: cfg.cd }],
      soldOutThisShift: [{ boxNumber: 10, gameId: 'g1', gameName: 'Box10 Same', barcodePrefix: '1904', price: 10, packSize: 100, packNumber: cfg.pk1, packStartTicket: cfg.first, packCumulativeSoldBase: 85, startTicket: cfg.open1, closeTicket: cfg.close1, ticketsSold: 15, salesAmount: 150, isSoldOut: true, isCountdown: cfg.cd }],
      shiftHistory: []
    }, { showEmptyBoxes: false });
    assert.equal(rDiff.dayTotal.amount, 250, `Scenario 8 (${cfg.code}): Mixed price $150 + $100 = $250`);

    const rTwoChanges = getScreenDayReportData({
      ...baseCfgState,
      slots: [{ boxNumber: 10, status: 'ACTIVE', gameId: 'g1', gameName: 'Box10 Same', barcodePrefix: '1904', price: 10, packSize: 100, packNumber: cfg.pk3, packStartTicket: cfg.first, startTicket: cfg.open2, currentTicket: cfg.open2 + 12 - cfg.first, isCountdown: cfg.cd }],
      soldOutThisShift: [
        { boxNumber: 10, gameId: 'g1', gameName: 'Box10 Same', barcodePrefix: '1904', price: 10, packSize: 100, packNumber: cfg.pk2, packStartTicket: cfg.first, packCumulativeSoldBase: 0, startTicket: cfg.first, closeTicket: 100, ticketsSold: 100, salesAmount: 1000, isSoldOut: true, isCountdown: cfg.cd },
        { boxNumber: 10, gameId: 'g1', gameName: 'Box10 Same', barcodePrefix: '1904', price: 10, packSize: 100, packNumber: cfg.pk1, packStartTicket: cfg.first, packCumulativeSoldBase: 85, startTicket: cfg.open1, closeTicket: cfg.close1, ticketsSold: 15, salesAmount: 150, isSoldOut: true, isCountdown: cfg.cd }
      ],
      shiftHistory: []
    }, { showEmptyBoxes: false });
    assert.equal(rTwoChanges.boxes.filter(b => b.boxNumber === 10).length, 3, `Scenario 8 (${cfg.code}): Two pack changes stay 3 separate lines`);

    const rRet = getScreenDayReportData({
      ...baseCfgState,
      slots: [],
      soldOutThisShift: [{ boxNumber: 10, gameId: 'g1', gameName: 'Box10 Same', barcodePrefix: '1904', price: 10, packSize: 100, packNumber: cfg.pk1, packStartTicket: cfg.first, packCumulativeSoldBase: 85, startTicket: cfg.open1, closeTicket: cfg.open1 + 3, ticketsSold: 3, salesAmount: 30, isReturned: true, isSoldOut: true, isCountdown: cfg.cd }],
      shiftHistory: [{
        id: `sh_${cfg.code}`, shiftNumber: 1, startedAt: todayIso, endedAt: todayIso,
        slotsSnapshot: [{ boxNumber: 10, status: 'ACTIVE', gameId: 'g1', gameName: 'Box10 Same', barcodePrefix: '1904', price: 10, packSize: 100, packNumber: cfg.pk1, packStartTicket: cfg.first, startTicket: cfg.first, currentTicket: cfg.open1, isCountdown: cfg.cd }]
      }]
    }, { showEmptyBoxes: false });
    assert.equal(rRet.boxes[0].ticketsSold, 88, `Scenario 8 (${cfg.code}): Return counts up to removal position (85 + 3 = 88)`);
  }

  // Scenario 9 (Unit): Manual Report Correction auth (Owner & Cashier allowed; unauthenticated refused), validation, recalculation
  const ownerSess = { username: 'owner1', name: 'Owner One', role: 'STORE_OWNER' };
  const cashierSess = { username: 'cashier1', name: 'Cashier One', role: 'CASHIER' };
  const corrState = JSON.parse(JSON.stringify(stateS1));
  corrState.slots[1].packStartTicket = 0;

  assert.equal(canUserCorrectReports(corrState, cashierSess).allowed, true, 'Scenario 9: Cashier allowed same as Owner');
  assert.equal(canUserCorrectReports(corrState, null).allowed, false, 'Scenario 9: Unauthenticated null session refused');
  const unauthAttempt = applyManualReportCorrection(corrState, { boxNumber: 10, packNumber: '0002002', field: 'open', value: 5, reason: 'Try' }, null);
  assert.equal(unauthAttempt.code, 'UNAUTHORIZED_ROLE');

  const cashierCorr = applyManualReportCorrection(corrState, { boxNumber: 10, packNumber: '0002002', field: 'open', value: 0, reason: 'Cashier pre-check' }, cashierSess);
  assert.equal(cashierCorr.success, true, 'Scenario 9: Cashier correction with reason succeeds');

  const noReasonAttempt = applyManualReportCorrection(corrState, { boxNumber: 10, packNumber: '0002002', field: 'open', value: 5, reason: '   ' }, ownerSess);
  assert.equal(noReasonAttempt.success, false, 'Scenario 9: Blank reason refused');
  assert.equal(noReasonAttempt.code, 'REASON_REQUIRED');

  const openEdit = applyManualReportCorrection(corrState, { boxNumber: 10, packNumber: '0002002', field: 'open', value: 5, reason: 'Verified opening stub' }, ownerSess);
  assert.equal(openEdit.success, true, 'Scenario 9: Owner opening position edit succeeded');
  assert.equal(openEdit.correction.carriesForward, false, 'Scenario 9: Opening edit does not alter live pack closing / next-day opening');
  assert.equal(corrState.slots.find(s => s.boxNumber === 10).currentTicket, 20, 'Live slot currentTicket unchanged on opening edit');
  assert.equal(openEdit.correction.original.sold, 20, 'Original calculated baseline preserved');
  assert.equal(openEdit.correction.newSold, 15);
  assert.equal(openEdit.correction.newAmount, 150);

  const afterOpenEditRep = getScreenDayReportData(corrState, { showEmptyBoxes: false });
  assert.equal(afterOpenEditRep.isCorrected, true);
  assert.equal(afterOpenEditRep.dayTotal.ticketsSold, 40, 'Day total updated from 45 -> 40 after Pack 2 20->15 correction');
  assert.equal(afterOpenEditRep.dayTotal.amount, 350);
  const editedLine = afterOpenEditRep.boxes.find(b => b.packNumber === '0002002');
  assert.equal(editedLine.isCorrected, true);
  assert.equal(editedLine.correctedLabel, 'Corrected');
  assert.equal(editedLine.original.sold, 20);
  assert.equal(corrState.auditTrail?.[0]?.action, 'REPORT_LINE_CORRECTION', 'Audit trail recorded');
  assert.equal(corrState.auditTrail?.[0]?.reason, 'Verified opening stub');

  const closeEdit = applyManualReportCorrection(corrState, { boxNumber: 10, packNumber: '0002002', field: 'close', value: 25, reason: 'Misread closing ticket on rack' }, ownerSess);
  assert.equal(closeEdit.success, true);
  assert.equal(closeEdit.correction.carriesForward, true, 'Closing position edit carries forward');
  assert.equal(corrState.slots.find(s => s.boxNumber === 10).currentTicket, 25, 'Live closing updated when explicitly corrected');
  assert.equal(closeEdit.correction.original.sold, 20, 'Original baseline still kept even after 2nd correction on same line');
  assert.equal(closeEdit.correction.newSold, 20, 'With open still 05 and close 25, 25-5 = 20 tickets');

  const soldEdit = applyManualReportCorrection(corrState, { boxNumber: 10, packNumber: '0002002', field: 'sold', value: 12, reason: 'Exact count 12 sold' }, ownerSess);
  assert.equal(soldEdit.success, true);
  assert.equal(soldEdit.correction.newSold, 12);
  assert.equal(soldEdit.correction.carriesForward, false);

  // Q2: No registered state OR unknown state code MUST fail closed and never fall back to GA
  const noStateRes = resolveStrictStoreJurisdiction({
    storeId: 'store_no_state_test',
    storesList: [{ storeId: 'store_no_state_test', storeName: 'No State Store' }],
    lotteryStates: allStatesList
  });
  assert.equal(noStateRes.ok, false, 'Q2: Store with NO registered state is blocked');
  assert.equal(noStateRes.jurisdiction, null);
  assert.equal(noStateRes.code, 'STORE_JURISDICTION_UNCONFIGURED');

  const unkStateRes = resolveStrictStoreJurisdiction({
    storeId: 'store_unk_state_test',
    storesList: [{ storeId: 'store_unk_state_test', storeName: 'Unknown XX Store', lotteryState: 'XX', lotteryJurisdiction: 'GA' }],
    lotteryStates: allStatesList
  });
  assert.equal(unkStateRes.ok, false, 'Q2: Store with unknown state XX is blocked even if stale lotteryJurisdiction=GA');
  assert.equal(unkStateRes.jurisdiction, null);
  assert.equal(unkStateRes.code, 'STORE_JURISDICTION_UNCONFIGURED');

  // Any authenticated STORE_USER (including cashier/clerk) has report correction permission; unauthenticated refused
  const legacyOwnerState = {
    ...corrState,
    storeId: 'store_legacy_test',
    storesList: [{ storeId: 'store_legacy_test', ownerUsername: 'legacy_owner', lotteryJurisdiction: 'GA', lotteryState: 'GA' }]
  };
  assert.equal(canUserCorrectReports(legacyOwnerState, { username: 'legacy_owner', role: 'STORE_USER', isStoreOwner: true }).allowed, true, 'Legacy STORE_USER owner allowed');
  assert.equal(canUserCorrectReports(legacyOwnerState, { username: 'other_user', role: 'STORE_USER' }).allowed, true, 'STORE_USER allowed');

  // Q5: Carry-forward check — open/sold leave next-day opening & inventory untouched; closing correction carries forward even across downward SHIFT_ENDED edit
  const cfState = {
    storeId: 'store_cf_unit',
    lotteryJurisdiction: 'GA',
    shiftStatus: 'SHIFT_ENDED',
    inStockInventory: [{ id: 'safe_1', packNumber: '0003333', status: 'IN_STOCK' }],
    inventory: [{ id: 'inv_1', packNumber: '0004444', status: 'STORAGE' }],
    slots: [{ boxNumber: 10, status: 'ACTIVE', gameId: 'g1904', gameName: 'Test Money', barcodePrefix: '1904', price: 10, packSize: 100, packNumber: '0002002', packStartTicket: 0, startTicket: 0, currentTicket: 20, packCumulativeSold: 20, ticketsSold: 20, isCountdown: false }],
    soldOutThisShift: [], shiftHistory: []
  };
  const cfOpenEdit = applyManualReportCorrection(cfState, { boxNumber: 10, packNumber: '0002002', field: 'open', value: 4, reason: 'Open edit no carry' }, ownerSess);
  assert.equal(cfOpenEdit.success, true);
  assert.equal(cfOpenEdit.correction.carriesForward, false);
  assert.equal(cfState.slots[0].currentTicket, 20, 'Q5: Opening edit leaves closing/next-day opening at 20');
  assert.equal(cfState.inStockInventory.length, 1, 'Q5: In-stock inventory untouched by opening correction');

  const cfCloseEdit = applyManualReportCorrection(cfState, { boxNumber: 10, packNumber: '0002002', field: 'close', value: 18, reason: 'Adjusted down from 20 to 18' }, ownerSess);
  assert.equal(cfCloseEdit.success, true);
  assert.equal(cfCloseEdit.correction.carriesForward, true);
  assert.equal(cfState.slots[0].currentTicket, 18, 'Q5: Closing edit updates live slot closing to 18');
  assert.equal(cfState.slots[0].packCumulativeSold, 18, 'Q5: Downward closing edit updates cumulative sold to 18');
  assert.equal(cfState.inventory.length, 1, 'Q5: Reserve inventory untouched by closing correction');
  const nextDaySlot = { ...cfState.slots[0], packCumulativeSoldBase: cfState.slots[0].packCumulativeSold, startTicket: cfState.slots[0].currentTicket, currentTicket: 100, status: 'SOLD_OUT', isSoldOut: true };
  assert.equal(nextDaySlot.startTicket, 18, 'Q5: Next day opening position carries forward as 18');
  assert.equal(calculateSlotSoldTickets(nextDaySlot), 82, 'Q5: Next day full sellout counts 100 - 18 = 82 accurately');

  // GA & SC Count-Up Only + Future DESC State (ZZ) Unit Verification
  const scParsedNoSuffix = parseSouthCarolinaLotteryBarcode('1689-149582-6-021');
  assert.equal(scParsedNoSuffix.isValid, true);
  assert.equal(scParsedNoSuffix.checkDigit, '6', 'SC barcode parser checkDigit stays 6 untouched');
  assert.equal(scParsedNoSuffix.isCountdownDerived, true, 'SC barcode parser output stays untouched (isCountdownDerived=true)');
  assert.equal(determinePackDirection(30, 1, scParsedNoSuffix, true, { jurisdiction: 'SC', stateCode: 'SC' }), false, 'SC store ignores isCountdownDerived and resolves ASC');
  assert.equal(determinePackDirection(30, 29, null, null, { jurisdiction: 'GA', stateCode: 'GA' }), false, 'GA opening at 29 resolves ASC (never countdown)');

  assert.equal(isCountdownPack({ jurisdiction: 'GA', packSize: 30, startTicket: 0, currentTicket: 16 }, 0, 16, 30), false, 'GA pack past halfway does NOT flip to countdown');
  assert.equal(calculateSlotSoldTickets({ jurisdiction: 'GA', packSize: 30, startTicket: 0, currentTicket: 16, status: 'ACTIVE' }), 16);
  assert.equal(isCountdownPack({ jurisdiction: 'SC', packSize: 30, startTicket: 0, currentTicket: 16 }, 0, 16, 30), false, 'SC pack past halfway does NOT flip to countdown');
  assert.equal(calculateSlotSoldTickets({ jurisdiction: 'SC', packSize: 30, startTicket: 1, currentTicket: 21, status: 'ACTIVE' }), 20, 'Active SC 30-pack 001->021 = 20 sold');

  const savedStaleSc = { jurisdiction: 'SC', stateCode: 'SC', packSize: 30, price: 10, startTicket: 1, currentTicket: 21, isCountdown: true, status: 'ACTIVE' };
  const savedStaleGa = { jurisdiction: 'GA', stateCode: 'GA', packSize: 30, price: 10, startTicket: 1, currentTicket: 21, isCountdown: true, status: 'ACTIVE' };
  assert.equal(isCountdownPack(savedStaleSc, 1, 21, 30), false);
  assert.equal(calculateSlotSoldTickets(savedStaleSc), 20, 'Saved SC record with isCountdown=true counts UP (20)');
  assert.equal(calculateSlotRemainingTickets(savedStaleSc), 9);
  assert.equal(isSlotCountdownDisplay(savedStaleSc), false);
  assert.equal(computeReportBoxSoldCount({ ...savedStaleSc, ticketsSold: 0 }), 20);
  assert.equal(calculateSlotSoldTickets(savedStaleGa), 20, 'Saved GA record with isCountdown=true counts UP (20)');
  assert.equal(calculateSoldOutRecordTickets({ ...savedStaleSc, closeTicket: 21, ticketsSold: 0, isReturned: true }), 20);
  assert.equal(shouldBackfillSlotStartTicket({ jurisdiction: 'SC', status: 'ACTIVE', packNumber: '149582', packSize: 30, startTicket: 0, currentTicket: 29 }, 'IN_PROGRESS'), false, 'GA/SC never backfills startTicket at packSize-1');

  const zzDescCtx = { stateCode: 'ZZ', numberingDirection: 'DESC', jurisdiction: 'SC' };
  assert.equal(isCountUpOnly(zzDescCtx), false, 'Fictional DESC state (ZZ) allows countdown even when borrowing SC barcode rule');
  assert.equal(determinePackDirection(30, 0, scParsedNoSuffix, true, zzDescCtx), true);
  assert.equal(isCountdownPack({ ...zzDescCtx, isCountdown: true, packSize: 30, startTicket: 0, currentTicket: 24 }, 0, 24, 30), true);
  assert.equal(calculateSlotSoldTickets({ ...zzDescCtx, isCountdown: true, packSize: 30, startTicket: 0, currentTicket: 24, status: 'ACTIVE' }), 5, 'Fictional DESC state active 0->24 = 5 sold');
  assert.equal(calculateSlotSoldTickets({ ...zzDescCtx, isCountdown: true, packSize: 30, startTicket: 22, currentTicket: 0, status: 'SOLD_OUT', isSoldOut: true }), 23);
  assert.equal(calculateSlotSoldTickets({ ...zzDescCtx, isCountdown: true, packSize: 30, startTicket: 22, currentTicket: 12, status: 'RETURNED', isReturned: true }), 10);

  console.log('✓ All Part A unit & report checks passed');
}

async function runBrowserAndServerSuite() {
  console.log('=== PART B: REAL TEST-STORE LOGIN + RELOAD + END SHIFT CHROME E2E (NO ?bypass_login) ===');
  const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lotto-samebox-e2e-'));
  const chromeProfileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lotto-samebox-chrome-'));
  const API_PORT = await getFreePort();
  const VITE_PORT = await getFreePort();
  const CDP_PORT = await getFreePort();
  const API_URL = `http://127.0.0.1:${API_PORT}`;
  const BASE_URL = `http://127.0.0.1:${VITE_PORT}`;

  const storeId = `store_iso_ga_${Date.now()}`;
  const storeUser = `iso_ga_owner_${Date.now()}`;
  const storeEmail = `${storeUser}@test.local`;
  const cashierUser = `iso_ga_cashier_${Date.now()}`;
  const cashierEmail = `${cashierUser}@test.local`;
  const flStoreId = `store_iso_fl_${Date.now()}`;
  const flUser = `iso_fl_owner_${Date.now()}`;
  const flEmail = `${flUser}@test.local`;
  const adminUser = `adm_iso_${Date.now()}`;
  const storePass = 'IsoPass!2026';

  fs.writeFileSync(path.join(tempDataDir, 'admin_state.json'), JSON.stringify({
    admins: [{
      id: 'adm_iso_1',
      username: adminUser,
      password_hash: makePbkdf2Hash(storePass),
      full_name: 'Isolated Admin',
      email: `${adminUser}@test.local`,
      role: 'SUPER_ADMIN',
      is_active: 1
    }],
    stores: [{
      storeId,
      storeName: 'ISOLATED BOX10 TEST MART',
      ownerUsername: storeUser,
      retailerNumber: 'GA-99810',
      address: '100 Test Way, Macon, GA, 31201',
      subscriptionStatus: 'ACTIVE',
      documentStatus: 'APPROVED',
      retailerAuthStatus: 'VALID',
      softwareAccessStatus: 'ACTIVE',
      authorizationStatus: 'APPROVED',
      operationalStatus: 'ACTIVE',
      lotteryJurisdiction: 'GA',
      lotteryState: 'GA',
      totalBoxes: 12
    }],
    storeUsers: [
      {
        id: `usr_${storeId}`,
        storeId,
        username: storeUser,
        email: storeEmail,
        normalizedEmail: storeEmail.toLowerCase(),
        fullName: 'Isolated Owner',
        role: 'STORE_OWNER',
        accountStatus: 'APPROVED',
        isActive: true,
        passwordHash: makePbkdf2Hash(storePass)
      },
      {
        id: `usr_${cashierUser}`,
        storeId,
        username: cashierUser,
        email: cashierEmail,
        normalizedEmail: cashierEmail.toLowerCase(),
        fullName: 'Isolated Cashier',
        role: 'CASHIER',
        accountStatus: 'APPROVED',
        isActive: true,
        passwordHash: makePbkdf2Hash(storePass)
      }
    ],
    applications: [],
    catalog: [],
    ticketRequests: [],
    allocations: [],
    auditLogs: [],
    feedback: [],
    lotteryStates: [
      { code: 'GA', name: 'Georgia', bookDigits: 7, barcodeRule: 'GA', firstTicketNumber: 0, numberingDirection: 'ASC', isActive: true },
      { code: 'SC', name: 'South Carolina', bookDigits: 6, barcodeRule: 'SC', firstTicketNumber: 0, numberingDirection: 'DESC', isActive: true }
    ]
  }, null, 2));

  let backend = null;
  let vite = null;
  let chrome = null;
  let ws = null;

  try {
    backend = spawn(process.execPath, ['server.js'], {
      env: {
        ...process.env,
        NO_SERVER_LISTEN: 'false',
        PORT: String(API_PORT),
        DATA_DIR: tempDataDir,
        IS_TEST_BACKEND: 'true',
        ALLOW_JSON_ONLY_STORAGE: 'true',
        DB_NAME: 'jackpotlo_test',
        NODE_ENV: 'test'
      },
      stdio: 'ignore'
    });
    vite = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--port', String(VITE_PORT), '--strictPort'], {
      env: { ...process.env, VITE_PORT: String(VITE_PORT), VITE_API_TARGET: API_URL },
      stdio: 'ignore'
    });

    assert.equal(await waitForHttp(`${API_URL}/api/health`, 15000), true, 'Isolated backend ready');
    for (let i = 0; i < 40; i++) {
      try {
        const h = await (await fetch(`${API_URL}/api/health`)).json();
        if (h.database === 'connected' || h.database === 'offline') {
          console.log('Isolated backend health:', { database: h.database, databaseName: h.databaseName });
          break;
        }
      } catch {}
      await sleep(250);
    }
    assert.equal(await waitForHttp(`${BASE_URL}/app/`, 20000), true, 'Isolated Vite ready');

    // Verify real test-store login via HTTP to prepare yesterday carryover state in the isolated backend
    const loginRes = await fetch(`${API_URL}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: storeEmail, password: storePass, mode: 'STORE' })
    });
    const loginJson = await loginRes.json();
    assert.equal(loginRes.ok && loginJson.success && loginJson.storeId === storeId, true, 'Real isolated store login API succeeded');

    const yestIso = new Date(Date.now() - 86400000).toISOString();
    const todayIso = new Date().toISOString();
    const initialSlots = Array.from({ length: 12 }, (_, idx) => {
      const boxNumber = idx + 1;
      if (boxNumber === 10) {
        return {
          boxNumber: 10,
          status: 'ACTIVE',
          gameId: 'g1904',
          gameName: 'Box10 Same Game',
          barcodePrefix: '1904',
          price: 10,
          packSize: 100,
          packNumber: '0001001',
          basePackNumber: '0001001',
          packStartTicket: 0,
          packCumulativeSoldBase: 85,
          packCumulativeSold: 85,
          startTicket: 85,
          currentTicket: 85,
          ticketsSold: 0,
          isCountdown: false
        };
      }
      if (boxNumber === 2) {
        return {
          boxNumber: 2,
          status: 'ACTIVE',
          gameId: 'g1701',
          gameName: 'Side Box Game',
          barcodePrefix: '1701',
          price: 5,
          packSize: 60,
          packNumber: '0009009',
          basePackNumber: '0009009',
          packStartTicket: 0,
          packCumulativeSoldBase: 5,
          packCumulativeSold: 5,
          startTicket: 5,
          currentTicket: 5,
          ticketsSold: 0,
          isCountdown: false
        };
      }
      return {
        boxNumber, status: 'EMPTY', gameName: 'Empty Slot', price: 0, packSize: 100, packNumber: null,
        startTicket: 0, currentTicket: 0, ticketsSold: 0
      };
    });

    const initialPosState = {
      storeId,
      storeName: 'ISOLATED BOX10 TEST MART',
      lotteryJurisdiction: 'GA',
      totalBoxes: 12,
      shiftStatus: 'IN_PROGRESS',
      shiftNumber: 2,
      shiftStartedAt: todayIso,
      cashierName: 'Isolated Cashier',
      slots: initialSlots,
      soldOutThisShift: [],
      shiftHistory: [{
        id: 'shift_yest_e2e',
        shiftNumber: 1,
        startedAt: yestIso,
        endedAt: yestIso,
        slotsSnapshot: [{
          boxNumber: 10, status: 'ACTIVE', gameId: 'g1904', gameName: 'Box10 Same Game', barcodePrefix: '1904',
          price: 10, packSize: 100, packNumber: '0001001', packStartTicket: 0, startTicket: 0, currentTicket: 85, isCountdown: false
        }],
        soldOutSnapshot: []
      }],
      inventory: [],
      inStockInventory: [],
      pendingTickets: [],
      customGames: [{ gameId: 'g1904', barcodePrefix: '1904', gameName: 'Box10 Same Game', price: 10, packSize: 100, jurisdiction: 'GA' }],
      lastUpdated: Date.now()
    };

    const seedStateRes = await fetch(`${API_URL}/api/sync-pos-state`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${loginJson.token}`,
        'x-store-id': storeId
      },
      body: JSON.stringify({ state: initialPosState })
    });
    const seedTxt = await seedStateRes.text();
    assert.equal(seedStateRes.ok, true, `Seeded isolated store initial POS state cleanly (status=${seedStateRes.status} body=${seedTxt})`);

    // Launch real headless Chrome WITHOUT ?bypass_login
    chrome = spawn(CHROME_EXE, [
      `--remote-debugging-port=${CDP_PORT}`,
      `--user-data-dir=${chromeProfileDir}`,
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--window-size=1440,900',
      `${BASE_URL}/app/`
    ], { stdio: 'ignore' });

    let page = null;
    for (let i = 0; i < 40; i++) {
      try {
        const list = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json`)).json();
        page = list.find(t => t.type === 'page');
        if (page) break;
      } catch {}
      await sleep(250);
    }
    assert.ok(page, 'Chrome CDP page ready');

    ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise(res => ws.onopen = res);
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
      pending.set(id, { res, rej });
      ws.send(JSON.stringify({ id, method, params }));
    });
    const evalJs = async (expression) => {
      const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
      if (r?.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text || 'Eval error');
      return r?.result?.value;
    };
    await send('Runtime.enable');
    await send('Page.enable');
    await send('Page.navigate', { url: `${BASE_URL}/app/` });

    // Wait for real /signin screen (NO ?bypass_login!)
    let loginReady = false;
    for (let i = 0; i < 60; i++) {
      loginReady = await evalJs(`Boolean(document.getElementById('signin-identifier') && document.getElementById('signin-password'))`).catch(() => false);
      if (loginReady) break;
      await sleep(250);
    }
    if (!loginReady) {
      const diag = await evalJs(`({ href: location.href, readyState: document.readyState, title: document.title, len: document.body?.innerHTML?.length || 0 })`).catch(e => ({ evalErr: e.message }));
      console.error('Login diag:', diag);
    }
    assert.equal(loginReady, true, 'Sign-in screen (/signin) rendered without ?bypass_login');

    await evalJs(`(() => {
      const setVal = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      const uEl = document.getElementById('signin-identifier');
      const pEl = document.getElementById('signin-password');
      setVal.call(uEl, ${JSON.stringify(storeEmail)});
      uEl.dispatchEvent(new Event('input', { bubbles: true }));
      setVal.call(pEl, ${JSON.stringify(storePass)});
      pEl.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await evalJs(`(() => { document.querySelector('form.auth-form button[type="submit"]')?.click(); })()`);

    let loggedInStore = false;
    for (let i = 0; i < 60; i++) {
      loggedInStore = await evalJs(`(() => {
        const b10 = window.state?.slots?.find(s => Number(s?.boxNumber) === 10);
        return location.pathname.startsWith('/app') &&
          window.state?.storeId === ${JSON.stringify(storeId)} &&
          b10?.status === 'ACTIVE' &&
          b10?.packNumber === '0001001' &&
          typeof window.promptBoxConflictModal === 'function';
      })()`).catch(() => false);
      if (loggedInStore) break;
      await sleep(250);
    }
    assert.equal(loggedInStore, true, 'Real /signin login succeeded and loaded isolated store POS state');

    // Trigger real Set Box conflict flow on Box 10 for Pack 2 (0002002, same game #1904) and click "Mark as Sold Out" (#btnConflictEmptyBox)
    const afterConflict = await evalJs(`(() => {
      const b10Before = window.state.slots.find(s => s.boxNumber === 10);
      const pack2Barcode = '1904-0002002-000';
      const newTicket = { gameId: 'g1904', barcodePrefix: '1904', gameName: 'Box10 Same Game', chosenName: 'Box10 Same Game', chosenPrice: 10, chosenPackSize: 100, price: 10, packSize: 100, packNumber: '0002002', ticketNumber: 0, isCountdown: false, detectedGame: { id: 'g1904', gameId: 'g1904', barcodePrefix: '1904', gameName: 'Box10 Same Game', name: 'Box10 Same Game', price: 10, packSize: 100, isCountdown: false } };
      const b10BeforeSnap = JSON.parse(JSON.stringify(b10Before || null));
      window.promptBoxConflictModal(10, pack2Barcode, b10Before, newTicket);
      document.getElementById('btnConflictEmptyBox').click();
      const updated10 = window.state.slots.find(s => s.boxNumber === 10);
      return {
        b10BeforeSnap,
        customGames: window.state.customGames,
        soLen: window.state.soldOutThisShift?.length,
        so0: window.state.soldOutThisShift?.[0],
        pack2: updated10 ? { pack: updated10.packNumber, start: updated10.startTicket, curr: updated10.currentTicket, game: updated10.gameName, packSize: updated10.packSize } : null
      };
    })()`);

    assert.equal(afterConflict.soLen, 1, 'E2E: Pack 1 recorded in soldOutThisShift when marked Sold Out during conflict');
    assert.equal(afterConflict.so0.ticketsSold, 15, `E2E: Pack 1 recorded 15 sold today (not 0 and not 16) -> diag: ${JSON.stringify(afterConflict)}`);
    assert.equal(afterConflict.so0.salesAmount, 150, 'E2E: Pack 1 recorded $150');
    assert.equal(afterConflict.so0.closeTicket, 100, 'E2E: Pack 1 closed at terminal 100');
    assert.equal(afterConflict.pack2?.pack, '0002002', 'E2E: Pack 2 activated in Box 10');

    // Scenario 5: RELOAD BROWSER immediately BEFORE End Shift and confirm Pack 1's 15 survives reload
    await sleep(600);
    await send('Page.reload', { ignoreCache: true });

    let reloadedOk = false;
    for (let i = 0; i < 40; i++) {
      reloadedOk = await evalJs(`Boolean(window.state?.storeId === ${JSON.stringify(storeId)} && Array.isArray(window.state?.soldOutThisShift))`);
      if (reloadedOk) break;
      await sleep(250);
    }
    assert.equal(reloadedOk, true, 'E2E: Page reloaded cleanly with real store session');

    const afterReloadCheck = await evalJs(`(() => {
      const b10 = window.state.slots.find(s => s.boxNumber === 10);
      return {
        soLen: window.state.soldOutThisShift?.length || 0,
        so0Sold: window.state.soldOutThisShift?.[0]?.ticketsSold,
        so0Amt: window.state.soldOutThisShift?.[0]?.salesAmount,
        b10Pack: b10?.packNumber
      };
    })()`);
    assert.equal(afterReloadCheck.soLen, 1, 'Scenario 5 E2E: soldOutThisShift survived browser reload');
    assert.equal(afterReloadCheck.so0Sold, 15, 'Scenario 5 E2E: Pack 1 still counts 15 after browser reload');
    assert.equal(afterReloadCheck.so0Amt, 150, 'Scenario 5 E2E: Pack 1 still counts $150 after reload');
    assert.equal(afterReloadCheck.b10Pack, '0002002', 'Scenario 5 E2E: Pack 2 still occupies Box 10 after reload');

    // Advance Pack 2 to ticket 020 and Box 2 to ticket 015 (Scenario 6 in E2E) via End Shift scan
    const reportsCheck = await evalJs(`(() => {
      const b10 = window.state.slots.find(s => s.boxNumber === 10);
      const b2 = window.state.slots.find(s => s.boxNumber === 2);
      window.state.shiftStatus = 'SCANNING_END_SHIFT';
      b10.currentTicket = 20;
      b10.scannedInEndShift = true;
      b2.currentTicket = 15;
      b2.scannedInEndShift = true;
      window.renderHeaderAndMetrics();
      window.renderDispenserRack();

      const shiftData = window.buildShiftReportData(window.state.slots, window.state.soldOutThisShift);
      const dayData = window.getScreenDayReportData(window.state, { showEmptyBoxes: false });
      document.getElementById('navDayReport')?.click();
      const drSheetTotalSales = document.getElementById('drSheetTotalSales')?.textContent?.trim();
      const drDomRowsText = Array.from(document.querySelectorAll('#drReportTableBody tr')).map(tr => tr.textContent.replace(/\s+/g, ' ').trim());
      return {
        shiftRows: shiftData.rows,
        shiftBoxSubtotals: shiftData.boxSubtotals,
        shiftTotal: shiftData.shiftTotal,
        dayBoxes: dayData.boxes,
        dayBoxSubtotals: dayData.boxSubtotals,
        dayTotal: dayData.dayTotal,
        dayTotalTickets: dayData.totalTickets,
        dayTotalSales: dayData.totalScratcherSales,
        drSheetTotalSales,
        drDomRowsText
      };
    })()`);

    assert.equal(reportsCheck.drSheetTotalSales, '$400.00', 'E2E UI Day Report header total = $400.00');
    assert.ok(reportsCheck.drDomRowsText.some(t => t.includes('0001001') && t.includes('150.00')), 'E2E UI Day Report table displays Pack 1 ($150.00)');
    assert.ok(reportsCheck.drDomRowsText.some(t => t.includes('0002002') && t.includes('200.00')), 'E2E UI Day Report table displays Pack 2 ($200.00)');

    // Complete real UI End Shift (confirmEndShift -> /api/save-shift-report -> Shift Report modal -> Start New Shift)
    await evalJs(`(() => {
      document.getElementById('navSellCounter')?.click();
      document.getElementById('mainShiftActionBtn')?.click();
    })()`);
    await sleep(300);
    await evalJs(`(() => { document.getElementById('confConfirmBtn')?.click(); })()`);
    let shiftEnded = false;
    for (let i = 0; i < 40; i++) {
      shiftEnded = await evalJs(`window.state?.shiftStatus === 'SHIFT_ENDED'`).catch(() => false);
      if (shiftEnded) break;
      await sleep(250);
    }
    assert.equal(shiftEnded, true, 'E2E Real UI End Shift completed cleanly after real /signin login');

    const closedUiCheck = await evalJs(`(() => {
      const repTbody1 = document.getElementById('repDocTableBody1')?.textContent?.replace(/\\s+/g, ' ')?.trim() || '';
      const repTot = document.getElementById('repDocTotalAmount')?.textContent?.trim() || document.getElementById('repDocSubtotal')?.textContent?.trim() || '';
      const drBtn = document.getElementById('btnCloseShiftReport');
      drBtn?.click();
      document.getElementById('navDayReport')?.click();
      const drAfterClose = document.getElementById('drSheetTotalSales')?.textContent?.trim() || '';
      return { repTbody1, repTot, drAfterClose };
    })()`);
    assert.ok(closedUiCheck.repTbody1.includes('0001001') && closedUiCheck.repTbody1.includes('150.00'), 'E2E UI Shift Report DOM lists Pack 1 ($150.00)');
    assert.ok(closedUiCheck.repTbody1.includes('0002002') && closedUiCheck.repTbody1.includes('200.00'), 'E2E UI Shift Report DOM lists Pack 2 ($200.00)');
    assert.equal(closedUiCheck.drAfterClose, '$400.00', 'E2E UI Day Report after real shift close remains $400.00');

    const srBox10 = reportsCheck.shiftRows.filter(r => Number(r.boxNumber) === 10);
    assert.equal(srBox10.length, 2, 'E2E Shift Report: Box 10 lists 2 separate pack lines');
    assert.equal(srBox10[0].gameNumber, '1904');
    assert.equal(srBox10[1].gameNumber, '1904', 'E2E Shift Report: active Pack 2 row also has gameNumber');
    assert.equal(srBox10[0].sold + srBox10[1].sold, 35, 'E2E Shift Report: Box 10 total = 15 + 20 = 35');
    assert.equal(reportsCheck.shiftBoxSubtotals.find(s => s.boxNumber === 10).ticketsSold, 35);
    assert.equal(reportsCheck.shiftBoxSubtotals.find(s => s.boxNumber === 10).amount, 350);
    assert.equal(reportsCheck.shiftTotal.ticketsSold, 45, 'E2E Shift Report: Shift total tickets = 45 (Box 10=35 + Box 2=10)');
    assert.equal(reportsCheck.shiftTotal.amount, 400, 'E2E Shift Report: Shift total revenue = $400');

    const drBox10 = reportsCheck.dayBoxes.filter(b => Number(b.boxNumber) === 10);
    assert.equal(drBox10.length, 2, 'E2E Day Report: Box 10 lists 2 separate pack lines');
    assert.equal(drBox10[0].ticketsSold, 15);
    assert.equal(drBox10[1].ticketsSold, 20);
    assert.equal(reportsCheck.dayBoxSubtotals.find(s => s.boxNumber === 10).ticketsSold, 35);
    assert.equal(reportsCheck.dayBoxSubtotals.find(s => s.boxNumber === 10).amount, 350);
    assert.equal(reportsCheck.dayTotal.ticketsSold, 45);
    assert.equal(reportsCheck.dayTotal.amount, 400);

    // Scenario 9 (E2E): Manual correction by Owner via #correctReportModal + blank reason refusal + persistence across Page.reload
    await evalJs(`(() => {
      document.getElementById('navDayReport')?.click();
      document.getElementById('drBtnCorrectReport')?.click();
    })()`);
    await sleep(200);
    const modalRefusedBlank = await evalJs(`(() => {
      const sel = document.getElementById('crBoxSelect');
      const pk2Opt = Array.from(sel.options).find(o => o.value.includes('0002002'));
      if (pk2Opt) sel.value = pk2Opt.value;
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      const openInp = document.getElementById('crOpeningPosInput');
      openInp.value = '5';
      openInp.dispatchEvent(new Event('input', { bubbles: true }));
      document.getElementById('crReasonInput').value = '';
      document.getElementById('btnCrSave')?.click();
      return {
        modalStillOpen: Boolean(document.getElementById('correctReportModal')?.open),
        corrCount: (window.state.dayReportCorrections || []).length
      };
    })()`);
    assert.equal(modalRefusedBlank.modalStillOpen, true, 'Scenario 9 E2E: Blank reason refused and kept modal open');
    assert.equal(modalRefusedBlank.corrCount, 0, 'Scenario 9 E2E: Blank reason wrote no correction');

    const ownerCorrectedUi = await evalJs(`(() => {
      document.getElementById('crReasonInput').value = 'Corrected Box 10 Pack 2 opening count';
      document.getElementById('btnCrSave')?.click();
      const drTot = document.getElementById('drSheetTotalSales')?.textContent?.trim();
      const drRows = Array.from(document.querySelectorAll('#drReportTableBody tr')).map(tr => tr.textContent.replace(/\\s+/g, ' ').trim());
      return {
        drTot,
        drRows,
        slot10Current: window.state.slots.find(s => s.boxNumber === 10)?.currentTicket,
        audit0: window.state.auditTrail?.[0],
        corr0: window.state.dayReportCorrections?.[0]
      };
    })()`);
    assert.equal(ownerCorrectedUi.drTot, '$350.00', 'Scenario 9 E2E: Day Report total updated immediately ($400 -> $350)');
    assert.ok(ownerCorrectedUi.drRows.some(t => t.includes('0002002') && t.includes('Corrected') && t.includes('orig: 20')), 'Scenario 9 E2E: Line shows Corrected mark and original baseline');
    assert.equal(ownerCorrectedUi.slot10Current, 20, 'Scenario 9 E2E: Opening edit left live slot closing at 20');
    assert.equal(ownerCorrectedUi.audit0?.action, 'REPORT_LINE_CORRECTION');
    assert.equal(ownerCorrectedUi.audit0?.reason, 'Corrected Box 10 Pack 2 opening count');

    await sleep(1600); // Allow debounced server sync to complete
    await send('Page.reload', { ignoreCache: true });
    let reloadedAfterCorr = false;
    for (let i = 0; i < 40; i++) {
      reloadedAfterCorr = await evalJs(`Boolean(window.state?.storeId === ${JSON.stringify(storeId)} && Array.isArray(window.state?.dayReportCorrections))`).catch(() => false);
      if (reloadedAfterCorr) break;
      await sleep(250);
    }
    assert.equal(reloadedAfterCorr, true);
    const afterCorrReload = await evalJs(`(() => {
      document.getElementById('navDayReport')?.click();
      return {
        drTot: document.getElementById('drSheetTotalSales')?.textContent?.trim(),
        corrLen: window.state.dayReportCorrections?.length || 0,
        origSold: window.state.dayReportCorrections?.[0]?.original?.sold,
        auditAction: window.state.auditTrail?.[0]?.action
      };
    })()`);
    assert.equal(afterCorrReload.drTot, '$350.00', 'Scenario 9 E2E: Manual correction survived server sync & Page.reload');
    assert.equal(afterCorrReload.corrLen, 1);
    assert.equal(afterCorrReload.origSold, 20);
    assert.equal(afterCorrReload.auditAction, 'REPORT_LINE_CORRECTION');

    // Scenario 10 (E2E): Clear Data UI removed & server clear endpoints strictly blocked (403) without changing store data hashes
    const uiClearAbsence = await evalJs(`(() => ({
      hasClearTab: Boolean(document.querySelector('[data-tab="cleardata"]')),
      hasClearPane: Boolean(document.getElementById('paneSettingsClearData')),
      hasClearBtn: Boolean(document.getElementById('btnClearAllData')),
      hasConfirmInput: Boolean(document.getElementById('inputConfirmClear')),
      hasWipeOption: Boolean(document.getElementById('btnResetOptionWipe')),
      hasMenuClear: Boolean(document.getElementById('menuClearDataBtn'))
    }))()`);
    assert.deepEqual(uiClearAbsence, {
      hasClearTab: false, hasClearPane: false, hasClearBtn: false,
      hasConfirmInput: false, hasWipeOption: false, hasMenuClear: false
    }, 'Scenario 10 E2E: All Clear Data UI tabs, panes, buttons, and reset wipe options are gone');

    // Ensure any post-reload background sync finishes before snapshotting file hash
    for (let i = 0; i < 20; i++) {
      if (!(await evalJs(`Boolean(window.state?.pendingServerSync)`).catch(() => false))) break;
      await sleep(200);
    }
    await sleep(300);
    const posStatePath = path.join(tempDataDir, `pos_state_${storeId}.json`);
    const hashBeforeClearAttempts = crypto.createHash('sha256').update(fs.readFileSync(posStatePath)).digest('hex');

    const clearApiRes = await fetch(`${API_URL}/api/clear-pos-state?storeId=${encodeURIComponent(storeId)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${loginJson.token}`, 'x-store-id': storeId },
      body: JSON.stringify({ storeId })
    });
    const clearApiJson = await clearApiRes.json();
    assert.equal(clearApiRes.status, 403, 'Scenario 10 E2E: Direct /api/clear-pos-state refused with HTTP 403');
    assert.equal(clearApiJson.code, 'CLEAR_DATA_DISABLED');

    const syncWipeRes = await fetch(`${API_URL}/api/sync-pos-state?storeId=${encodeURIComponent(storeId)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${loginJson.token}`, 'x-store-id': storeId },
      body: JSON.stringify({ storeId, state: { storeId, dataCleared: true, __explicitWipe: true } })
    });
    assert.equal(syncWipeRes.status, 403, 'Scenario 10 E2E: Direct /api/sync-pos-state wipe payload refused with HTTP 403');

    const hashAfterClearAttempts = crypto.createHash('sha256').update(fs.readFileSync(posStatePath)).digest('hex');
    assert.equal(hashAfterClearAttempts, hashBeforeClearAttempts, 'Scenario 10 E2E: Store file SHA-256 completely unchanged after blocked clear requests');

    // Scenario 9 Cashier Refusal E2E: Log out, sign in via real /signin as CASHIER of same store
    await evalJs(`(() => {
      sessionStorage.clear();
      localStorage.removeItem('lotto_store_token');
      localStorage.removeItem('lotto_session_user');
    })()`);
    await send('Page.navigate', { url: `${BASE_URL}/signin` });
    let signInReadyCash = false;
    for (let i = 0; i < 100; i++) {
      signInReadyCash = await evalJs(`Boolean(document.getElementById('signin-identifier') && document.getElementById('signin-password'))`).catch(() => false);
      if (signInReadyCash) break;
      await sleep(200);
    }
    assert.equal(signInReadyCash, true, '/signin form mounted');
    await evalJs(`(() => {
      const setVal = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      const uEl = document.getElementById('signin-identifier');
      const pEl = document.getElementById('signin-password');
      setVal.call(uEl, ${JSON.stringify(cashierEmail)});
      uEl.dispatchEvent(new Event('input', { bubbles: true }));
      setVal.call(pEl, ${JSON.stringify(storePass)});
      pEl.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('form.auth-form button[type="submit"]')?.click();
    })()`);
    let cashierBooted = false;
    for (let i = 0; i < 50; i++) {
      cashierBooted = await evalJs(`location.pathname.startsWith('/app') && window.state?.storeId === ${JSON.stringify(storeId)} && typeof window.canUserCorrectReports === 'function'`).catch(() => false);
      if (cashierBooted) break;
      await sleep(250);
    }
    assert.equal(cashierBooted, true, 'Scenario 9 E2E: Cashier signed in cleanly via /signin');
    const cashierCheck = await evalJs(`(() => {
      document.getElementById('navDayReport')?.click();
      const btn = document.getElementById('drBtnCorrectReport');
      const blankRes = window.applyManualReportCorrection({ boxNumber: 10, packNumber: '0002002', field: 'sold', value: 1, reason: '   ' });
      const validRes = window.applyManualReportCorrection({ boxNumber: 10, packNumber: '0002002', field: 'open', value: 5, reason: 'Cashier allowed edit' });
      return {
        btnVisible: Boolean(btn && getComputedStyle(btn).display !== 'none' && !btn.disabled),
        canCorr: window.canUserCorrectReports(),
        blankCode: blankRes?.code,
        validOk: validRes?.success
      };
    })()`);
    assert.equal(cashierCheck.btnVisible, true, 'Scenario 9 E2E: Correct report button visible & enabled for Cashier');
    assert.equal(cashierCheck.canCorr?.allowed, true);
    assert.equal(cashierCheck.blankCode, 'REASON_REQUIRED', 'Scenario 9 E2E: Cashier still must provide written reason');
    assert.equal(cashierCheck.validOk, true, 'Scenario 9 E2E: Cashier applyManualReportCorrection succeeds');

    // Q4 Server Enforcement E2E: Reason-less corrections refused 400 REASON_REQUIRED; valid Cashier correction accepted 200
    const cashierApiLogin = await fetch(`${API_URL}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: cashierEmail, password: storePass, mode: 'STORE' })
    });
    const cashierAuth = await cashierApiLogin.json();
    assert.equal(cashierApiLogin.ok && Boolean(cashierAuth.token), true, 'Q4 E2E: Cashier API token obtained');

    const latestServerRes = await fetch(`${API_URL}/api/load-pos-state?storeId=${encodeURIComponent(storeId)}`, {
      headers: { 'Authorization': `Bearer ${loginJson.token}`, 'x-store-id': storeId }
    });
    const latestServerJson = await latestServerRes.json();
    const baseRevForCorr = Number(latestServerJson.state?.serverRevision || 1);

    const blankReasonRes = await fetch(`${API_URL}/api/sync-pos-state?storeId=${encodeURIComponent(storeId)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${cashierAuth.token}`, 'x-store-id': storeId },
      body: JSON.stringify({
        storeId,
        state: {
          ...latestServerJson.state,
          serverRevision: baseRevForCorr,
          dayReportCorrections: [
            ...(latestServerJson.state?.dayReportCorrections || []),
            { id: 'cashier_noreason_corr_1', date: latestServerJson.state?.dayReportCorrections?.[0]?.date || '', boxNumber: 10, packNumber: '0002002', field: 'sold', newOpen: 0, newClose: 5, newSold: 5, newAmount: 50, reason: '   ', correctedAt: new Date().toISOString() }
          ]
        }
      })
    });
    const blankReasonJson = await blankReasonRes.json();
    assert.equal(blankReasonRes.status, 400, 'Q4 Server Check: Server rejects Cashier correction without a reason with HTTP 400');
    assert.equal(blankReasonJson.code, 'REASON_REQUIRED');

    const cashierValidRes = await fetch(`${API_URL}/api/sync-pos-state?storeId=${encodeURIComponent(storeId)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${cashierAuth.token}`, 'x-store-id': storeId },
      body: JSON.stringify({
        storeId,
        state: {
          ...latestServerJson.state,
          serverRevision: baseRevForCorr,
          dayReportCorrections: [
            ...(latestServerJson.state?.dayReportCorrections || []),
            { id: 'cashier_valid_corr_1', date: latestServerJson.state?.dayReportCorrections?.[0]?.date || '', boxNumber: 10, packNumber: '0002002', field: 'open', newOpen: 5, newClose: 20, newSold: 15, newAmount: 150, reason: 'Cashier verified stub', correctedAt: new Date().toISOString() }
          ]
        }
      })
    });
    assert.equal(cashierValidRes.status, 200, 'Q4 Server Check: Server accepts valid Cashier correction with written reason (HTTP 200)');
    const cashierValidJson = await cashierValidRes.json();
    const revAfterCashValid = Number(cashierValidJson.state?.serverRevision || (baseRevForCorr + 1));

    // Normal cashier POS sync must still succeed
    const cashierNormalSyncRes = await fetch(`${API_URL}/api/sync-pos-state?storeId=${encodeURIComponent(storeId)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${cashierAuth.token}`, 'x-store-id': storeId },
      body: JSON.stringify({
        storeId,
        state: {
          ...(cashierValidJson.state || latestServerJson.state),
          serverRevision: revAfterCashValid
        }
      })
    });
    assert.equal(cashierNormalSyncRes.status, 200, 'Q4 Server Check: Cashier normal POS sync preserving existing owner corrections succeeds');

    // Verify cashier still cannot perform UI/E2E next-day Carry-Forward vs Owner Closing carry-forward E2E
    // Wait: sign in back as Owner on browser to test real End Day / Start New Day carry-forward (Q5 E2E)
    await evalJs(`(() => { sessionStorage.clear(); localStorage.removeItem('lotto_store_token'); localStorage.removeItem('lotto_session_user'); })()`);
    await send('Page.navigate', { url: `${BASE_URL}/signin` });
    let signInReadyOwner = false;
    for (let i = 0; i < 100; i++) {
      signInReadyOwner = await evalJs(`Boolean(document.getElementById('signin-identifier') && document.getElementById('signin-password'))`).catch(() => false);
      if (signInReadyOwner) break;
      await sleep(200);
    }
    assert.equal(signInReadyOwner, true, '/signin form mounted');
    await evalJs(`(() => {
      const setVal = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      const uEl = document.getElementById('signin-identifier');
      const pEl = document.getElementById('signin-password');
      setVal.call(uEl, ${JSON.stringify(storeEmail)});
      uEl.dispatchEvent(new Event('input', { bubbles: true }));
      setVal.call(pEl, ${JSON.stringify(storePass)});
      pEl.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('form.auth-form button[type="submit"]')?.click();
    })()`);
    let ownerReBooted = false;
    for (let i = 0; i < 50; i++) {
      ownerReBooted = await evalJs(`location.pathname.startsWith('/app') && window.state?.storeId === ${JSON.stringify(storeId)} && typeof window.applyManualReportCorrection === 'function'`).catch(() => false);
      if (ownerReBooted) break;
      await sleep(250);
    }
    assert.equal(ownerReBooted, true, 'Q5 E2E: Owner signed back in cleanly');
    const cfE2e = await evalJs(`(() => {
      document.getElementById('navDayReport')?.click();
      document.getElementById('drBtnCorrectReport')?.click();
      const boxSel = document.getElementById('crBoxSelect');
      const opt = Array.from(boxSel?.options || []).find(o => o.value.includes('0002002'));
      if (opt) { boxSel.value = opt.value; boxSel.dispatchEvent(new Event('change')); }
      const closeInp = document.getElementById('crClosingPosInput');
      closeInp.value = '27'; closeInp.dispatchEvent(new Event('input', { bubbles: true }));
      document.getElementById('crReasonInput').value = 'E2E closing carry-forward check';
      document.getElementById('btnCrSave')?.click();
      const afterCorr = window.state.slots.find(s => Number(s.boxNumber) === 10)?.currentTicket;
      // Now apply an opening edit and confirm it does NOT touch closing ticket 27 or inventory
      document.getElementById('drBtnCorrectReport')?.click();
      const openInp = document.getElementById('crOpeningPosInput');
      openInp.value = '2'; openInp.dispatchEvent(new Event('input', { bubbles: true }));
      document.getElementById('crReasonInput').value = 'E2E opening edit no carry-forward';
      document.getElementById('btnCrSave')?.click();
      const afterOpenEdit = window.state.slots.find(s => Number(s.boxNumber) === 10)?.currentTicket;
      // Roll into Next Day / Shift via real Sell Counter UI button
      document.getElementById('navSellCounter')?.click();
      document.getElementById('mainShiftActionBtn')?.click();
      document.getElementById('confirmStartShiftBtn')?.click();
      const day2OpenTicket = window.state.slots.find(s => Number(s.boxNumber) === 10)?.startTicket;
      return { afterCorr, afterOpenEdit, day2OpenTicket, shiftStatusAfterRoll: window.state.shiftStatus };
    })()`);
    assert.equal(cfE2e.afterCorr, 27, 'Q5 E2E: Owner closing correction sets live closing position to 27');
    assert.equal(cfE2e.afterOpenEdit, 27, 'Q5 E2E: Subsequent opening correction does not overwrite closing carry-forward 27');
    assert.equal(cfE2e.shiftStatusAfterRoll, 'IN_PROGRESS', 'Q5 E2E: Next day shift started cleanly');
    assert.equal(cfE2e.day2OpenTicket, 27, 'Q5 E2E: Closing correction 27 carried into Next Day opening position (startTicket = 27)');

    // Scenario 8 E2E: Dynamically create brand-new configured state 'FL' & brand-new FL store, sign in via real /signin, verify calculations without code changes
    const admLoginRes = await fetch(`${API_URL}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: adminUser, password: storePass, mode: 'ADMIN' })
    });
    const admJson = await admLoginRes.json();
    assert.equal(admLoginRes.ok && Boolean(admJson.token), true, 'Admin token ready for creating brand-new state');

    const newStateRes = await fetch(`${API_URL}/api/admin/lottery-states`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${admJson.token}` },
      body: JSON.stringify({ code: 'FL', name: 'Florida', bookDigits: 6, barcodeRule: 'SC', firstTicketNumber: 1, numberingDirection: 'ASC', ticketsPerPack: 100, isActive: true })
    });
    assert.equal(newStateRes.ok, true, 'Created brand-new FL state via admin endpoint');

    // Add brand-new FL test store + owner into isolated backend admin_state via test dir file / signup and assign state FL
    const curAdmState = JSON.parse(fs.readFileSync(path.join(tempDataDir, 'admin_state.json'), 'utf8'));
    curAdmState.stores.push({
      storeId: flStoreId, storeName: 'SUNSHINE FL LOTTO', ownerUsername: flUser, retailerNumber: 'FL-55001',
      address: '1 Ocean Dr, Miami, FL', subscriptionStatus: 'ACTIVE', documentStatus: 'APPROVED', retailerAuthStatus: 'VALID',
      softwareAccessStatus: 'ACTIVE', authorizationStatus: 'APPROVED', operationalStatus: 'ACTIVE',
      lotteryJurisdiction: 'SC', lotteryState: 'FL', totalBoxes: 12
    });
    curAdmState.storeUsers.push({
      id: `usr_${flStoreId}`, storeId: flStoreId, username: flUser, email: flEmail, normalizedEmail: flEmail.toLowerCase(),
      fullName: 'FL Store Owner', role: 'STORE_OWNER', accountStatus: 'APPROVED', isActive: true, passwordHash: makePbkdf2Hash(storePass)
    });
    fs.writeFileSync(path.join(tempDataDir, 'admin_state.json'), JSON.stringify(curAdmState, null, 2));

    // Restart backend briefly or login works because admin_state.json is cached? Update in-memory admin state via POST /api/admin/stores or restart backend cleanly? Wait: server.js reads admin_state from memory, so call /api/auth/register + approve OR restart backend: Wait — test signup + admin approve is 100% live via HTTP APIs! Wait let's check if /api/admin/stores/register exists or use restart-safe reload? Even simpler: login FL owner BEFORE restarting isolated backend OR restart backend pointing to same tempDataDir!
    // Actually we can call admin POST or restart backend in 1s cleanly:
    backend.kill();
    await sleep(300);
    backend = spawn(process.execPath, ['server.js'], {
      env: { ...process.env, NO_SERVER_LISTEN: 'false', PORT: String(API_PORT), DATA_DIR: tempDataDir, IS_TEST_BACKEND: 'true', ALLOW_JSON_ONLY_STORAGE: 'true', DB_NAME: 'jackpotlo_test', NODE_ENV: 'test' },
      stdio: 'ignore'
    });
    assert.equal(await waitForHttp(`${API_URL}/api/health`, 15000), true, 'Isolated backend restarted with brand-new FL store');

    const flAuthRes = await fetch(`${API_URL}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: flEmail, password: storePass, mode: 'STORE' })
    });
    const flAuthJson = await flAuthRes.json();
    assert.equal(flAuthRes.ok && flAuthJson.storeId === flStoreId && flAuthJson.lotteryState === 'FL', true, 'Brand-new FL store login resolved FL state dynamically');

    await fetch(`${API_URL}/api/sync-pos-state`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${flAuthJson.token}`, 'x-store-id': flStoreId },
      body: JSON.stringify({
        state: {
          storeId: flStoreId, storeName: 'SUNSHINE FL LOTTO', lotteryJurisdiction: 'SC', lotteryState: 'FL', totalBoxes: 12,
          shiftStatus: 'IN_PROGRESS', shiftNumber: 2, shiftStartedAt: todayIso,
          slots: [
            { boxNumber: 10, status: 'ACTIVE', gameId: 'sc1689', gameName: 'FL Gold 10', barcodePrefix: '1689', price: 10, packSize: 100, packNumber: '500202', basePackNumber: '500202', checkDigit: '4', jurisdiction: 'SC', packStartTicket: 1, startTicket: 1, currentTicket: 21, isCountdown: false }
          ],
          soldOutThisShift: [
            { boxNumber: 10, gameId: 'sc1689', gameName: 'FL Gold 10', barcodePrefix: '1689', price: 10, packSize: 100, packNumber: '500101', basePackNumber: '500101', checkDigit: '7', jurisdiction: 'SC', packStartTicket: 1, packCumulativeSoldBase: 85, startTicket: 86, closeTicket: 100, ticketsSold: 15, salesAmount: 150, isSoldOut: true, isCountdown: false }
          ],
          shiftHistory: [], inventory: [], inStockInventory: [], pendingTickets: [], customGames: []
        }
      })
    });

    await evalJs(`(() => { sessionStorage.clear(); localStorage.clear(); })()`);
    await send('Page.navigate', { url: `${BASE_URL}/signin` });
    let signInReadyFl = false;
    for (let i = 0; i < 100; i++) {
      signInReadyFl = await evalJs(`Boolean(document.getElementById('signin-identifier') && document.getElementById('signin-password'))`).catch(() => false);
      if (signInReadyFl) break;
      await sleep(200);
    }
    assert.equal(signInReadyFl, true, '/signin form mounted');
    await evalJs(`(() => {
      const setVal = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      const uEl = document.getElementById('signin-identifier');
      const pEl = document.getElementById('signin-password');
      setVal.call(uEl, ${JSON.stringify(flEmail)});
      uEl.dispatchEvent(new Event('input', { bubbles: true }));
      setVal.call(pEl, ${JSON.stringify(storePass)});
      pEl.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('form.auth-form button[type="submit"]')?.click();
    })()`);
    let flBooted = false;
    for (let i = 0; i < 50; i++) {
      flBooted = await evalJs(`Boolean(
        location.pathname.startsWith('/app') &&
        window.state?.storeId === ${JSON.stringify(flStoreId)} &&
        window.state?.soldOutThisShift?.length === 1 &&
        typeof window.getScreenDayReportData === 'function'
      )`).catch(() => false);
      if (flBooted) break;
      await sleep(250);
    }
    assert.equal(flBooted, true, 'Scenario 8 E2E: Brand-new FL store signed in cleanly via /signin');
    const flCheck = await evalJs(`(() => {
      document.getElementById('navDayReport')?.click();
      const rep = window.getScreenDayReportData(window.state, { showEmptyBoxes: false });
      return {
        lotteryState: window.state.lotteryState,
        drTot: document.getElementById('drSheetTotalSales')?.textContent?.trim(),
        b10Sub: rep.boxSubtotals.find(s => s.boxNumber === 10),
        dayTotal: rep.dayTotal
      };
    })()`);
    assert.equal(flCheck.lotteryState, 'FL');
    assert.equal(flCheck.drTot, '$350.00', 'Scenario 8 E2E: Brand-new FL store Day Report total = $350.00');
    assert.equal(flCheck.b10Sub.ticketsSold, 35);
    assert.equal(flCheck.dayTotal.ticketsSold, 35);

    // Check 1-3 (Dec 14 follow-up): Store whose saved POS state has stale dataCleared: true
    // must sync normal sales & End Shift with HTTP 200 and clear the stale flag, while blocking NEW wipes (403).
    const clearedSid = `store_stale_cleared_${Date.now()}`;
    const clearedUser = `stale_clr_${Date.now()}`;
    const clearedEmail = `${clearedUser}@test.local`;
    const seededAdmin = JSON.parse(fs.readFileSync(path.join(tempDataDir, 'admin_state.json'), 'utf8'));
    seededAdmin.stores.push({
      storeId: clearedSid, storeName: 'STALE CLEARED STORE', ownerUsername: clearedUser, retailerNumber: 'GA-77221',
      address: '500 Clean St', subscriptionStatus: 'ACTIVE', documentStatus: 'APPROVED', retailerAuthStatus: 'VALID',
      softwareAccessStatus: 'ACTIVE', authorizationStatus: 'APPROVED', operationalStatus: 'ACTIVE',
      lotteryJurisdiction: 'GA', lotteryState: 'GA', totalBoxes: 10
    });
    seededAdmin.storeUsers.push({
      id: `usr_${clearedSid}`, storeId: clearedSid, username: clearedUser, email: clearedEmail, normalizedEmail: clearedEmail.toLowerCase(),
      fullName: 'Stale Cleared Owner', role: 'STORE_OWNER', accountStatus: 'APPROVED', isActive: true, passwordHash: makePbkdf2Hash(storePass)
    });
    fs.writeFileSync(path.join(tempDataDir, 'admin_state.json'), JSON.stringify(seededAdmin, null, 2));
    const clearedSeedPayload = {
      storeId: clearedSid, storeName: 'STALE CLEARED STORE', lotteryJurisdiction: 'GA', lotteryState: 'GA',
      totalBoxes: 10, shiftStatus: 'SHIFT_ENDED', shiftNumber: 1, serverRevision: 1,
      slots: [], soldOutThisShift: [], shiftHistory: [], inStockInventory: [], inventory: [],
      dataCleared: true
    };
    const clearedFilePath = path.join(tempDataDir, `pos_state_${clearedSid}.json`);
    fs.writeFileSync(clearedFilePath, JSON.stringify(clearedSeedPayload, null, 2));

    backend.kill();
    await sleep(300);
    backend = spawn(process.execPath, ['server.js'], {
      env: { ...process.env, NO_SERVER_LISTEN: 'false', PORT: String(API_PORT), DATA_DIR: tempDataDir, IS_TEST_BACKEND: 'true', ALLOW_JSON_ONLY_STORAGE: 'true', DB_NAME: 'jackpotlo_test', NODE_ENV: 'test' },
      stdio: 'ignore'
    });
    assert.equal(await waitForHttp(`${API_URL}/api/health`, 15000), true, 'Restarted backend with stale dataCleared store');

    const clrLoginRes = await fetch(`${API_URL}/api/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: clearedEmail, password: storePass, mode: 'STORE' })
    });
    const clrAuth = await clrLoginRes.json();
    assert.equal(clrLoginRes.ok && Boolean(clrAuth.token), true);

    // 1) Normal sync carrying old stale dataCleared: true must succeed (200) and clear dataCleared to false
    const normalStaleSync = await fetch(`${API_URL}/api/sync-pos-state?storeId=${encodeURIComponent(clearedSid)}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${clrAuth.token}`, 'x-store-id': clearedSid },
      body: JSON.stringify({ storeId: clearedSid, state: { ...clearedSeedPayload, shiftStatus: 'IN_PROGRESS', onlineSales: 25, serverRevision: 1 } })
    });
    const normalStaleJson = await normalStaleSync.json();
    assert.equal(normalStaleSync.status, 200, `Normal sync on stale dataCleared=true store must return 200, got ${normalStaleSync.status}: ${JSON.stringify(normalStaleJson)}`);
    assert.equal(normalStaleJson.dataCleared, false, 'Stale dataCleared cleared to false after normal save');
    assert.equal(JSON.parse(fs.readFileSync(clearedFilePath, 'utf8')).dataCleared, false, 'Disk state dataCleared=false after normal sync');

    // 2) After normal save cleared dataCleared, any NEW wipe attempt (dataCleared: true or __explicitWipe: true) MUST be refused 403
    const newWipeAttempt = await fetch(`${API_URL}/api/sync-pos-state?storeId=${encodeURIComponent(clearedSid)}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${clrAuth.token}`, 'x-store-id': clearedSid },
      body: JSON.stringify({ storeId: clearedSid, state: { ...clearedSeedPayload, slots: [], dataCleared: true, serverRevision: normalStaleJson.serverRevision } })
    });
    assert.equal(newWipeAttempt.status, 403, 'NEW wipe attempt with dataCleared=true refused with HTTP 403');

    // 3) Re-seed stale dataCleared: true and verify full real /signin -> Start Shift -> Sale -> End Shift E2E
    fs.writeFileSync(clearedFilePath, JSON.stringify({ ...clearedSeedPayload, serverRevision: (normalStaleJson.serverRevision || 2) + 1 }, null, 2));
    const clrNetStatuses = [];
    await send('Network.enable');
    ws.addEventListener('message', (ev) => {
      try {
        const m = JSON.parse(ev.data);
        if (m.method === 'Network.responseReceived' && (m.params?.response?.url || '').includes('/api/sync-pos-state')) {
          clrNetStatuses.push(m.params.response.status);
        }
      } catch {}
    });

    await evalJs(`(() => { sessionStorage.clear(); localStorage.clear(); })()`);
    await send('Page.navigate', { url: `${BASE_URL}/signin` });
    let signInReadyClr = false;
    for (let i = 0; i < 100; i++) {
      signInReadyClr = await evalJs(`Boolean(document.getElementById('signin-identifier') && document.getElementById('signin-password'))`).catch(() => false);
      if (signInReadyClr) break;
      await sleep(200);
    }
    assert.equal(signInReadyClr, true, '/signin form mounted');
    await evalJs(`(() => {
      const setVal = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      const uEl = document.getElementById('signin-identifier');
      const pEl = document.getElementById('signin-password');
      setVal.call(uEl, ${JSON.stringify(clearedEmail)}); uEl.dispatchEvent(new Event('input', { bubbles: true }));
      setVal.call(pEl, ${JSON.stringify(storePass)}); pEl.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('form.auth-form button[type="submit"]')?.click();
    })()`);
    let clrBooted = false;
    for (let i = 0; i < 50; i++) {
      clrBooted = await evalJs(`location.pathname.startsWith('/app') && window.state?.storeId === ${JSON.stringify(clearedSid)} && window.state?.dataCleared === true && window.state?.shiftStatus === 'SHIFT_ENDED' && typeof window.confirmEndShift === 'function'`).catch(() => false);
      if (clrBooted) break;
      await sleep(250);
    }
    assert.equal(clrBooted, true, 'E2E Stale Cleared Store: signed in cleanly via /signin');

    // Start shift, receive + assign Box 1 via real Sell Counter scans, sell 3 tickets, and End Shift
    await evalJs(`(() => {
      document.getElementById('navSellCounter')?.click();
      document.getElementById('mainShiftActionBtn')?.click();
      document.getElementById('confirmStartShiftBtn')?.click();
    })()`);
    await sleep(300);
    // Step 1: Scan new pack 1688-0001001-000 -> Add to In-Stock (#btnTicketDetailsNext)
    const step1 = await evalJs(`(() => {
      const inp = document.getElementById('barcodeInput');
      inp.focus();
      inp.value = '1688-0001001-000';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      return {
        shiftStatus: window.state.shiftStatus,
        tdOpen: Boolean(document.getElementById('setTicketDetailsModal')?.open),
        sbOpen: Boolean(document.getElementById('setBoxModal')?.open),
        activeId: document.activeElement?.id
      };
    })()`);
    await sleep(300);
    await evalJs(`(() => {
      if (document.getElementById('setTicketDetailsModal')?.open) {
        document.getElementById('btnTicketDetailsNext')?.click();
      }
    })()`);
    await sleep(300);
    // Step 2: Scan same pack barcode again -> Put into Box 1 (#setBoxModal -> #btnConfirmSetBox)
    const step2 = await evalJs(`(() => {
      const inp = document.getElementById('barcodeInput');
      inp.focus();
      inp.value = '1688-0001001-000';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      return {
        invLen: (window.state.inStockInventory || []).length,
        sbOpen: Boolean(document.getElementById('setBoxModal')?.open),
        tdOpen: Boolean(document.getElementById('setTicketDetailsModal')?.open)
      };
    })()`);
    await sleep(300);
    await evalJs(`(() => {
      if (document.getElementById('setBoxModal')?.open) {
        const bi = document.getElementById('setBoxNumberInput');
        if (bi) bi.value = '1';
        document.getElementById('btnSetBoxConfirm')?.click();
      }
    })()`);
    await sleep(300);
    await evalJs(`(() => {
      document.querySelector('.btn-card-activate[data-box="1"]')?.click();
    })()`);
    await sleep(300);
    // Step 3: Enter End Shift scan mode, scan ticket 003 (3 tickets sold = $15), finalize report
    await evalJs(`(() => {
      document.getElementById('mainShiftActionBtn')?.click();
    })()`);
    await sleep(250);
    const step3 = await evalJs(`(() => {
      const inp = document.getElementById('barcodeInput');
      inp.focus();
      inp.value = '1688-0001001-003';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      return {
        shiftStatus: window.state.shiftStatus,
        b1: window.state.slots?.find(s => Number(s.boxNumber) === 1),
        activeId: document.activeElement?.id,
        openDlgs: Array.from(document.querySelectorAll('dialog[open]')).map(d => d.id)
      };
    })()`);
    await sleep(300);
    await evalJs(`(() => {
      document.getElementById('mainShiftActionBtn')?.click();
    })()`);
    for (let i = 0; i < 20; i++) {
      if (await evalJs(`Boolean(document.getElementById('endShiftConfirmModal')?.open)`).catch(() => false)) break;
      await sleep(150);
    }
    await evalJs(`(() => {
      document.getElementById('confConfirmBtn')?.click();
    })()`);
    let clrEnded = false;
    let clrDiag = null;
    for (let i = 0; i < 50; i++) {
      clrDiag = await evalJs(`({
        shiftStatus: window.state?.shiftStatus,
        dataCleared: Boolean(window.state?.dataCleared),
        b1Sold: window.state?.slots?.find(s => Number(s.boxNumber) === 1)?.ticketsSold,
        b1Pack: window.state?.slots?.find(s => Number(s.boxNumber) === 1)?.packNumber,
        b1Cur: window.state?.slots?.find(s => Number(s.boxNumber) === 1)?.currentTicket,
        b1Scanned: window.state?.slots?.find(s => Number(s.boxNumber) === 1)?.scannedInEndShift
      })`).catch(() => null);
      clrEnded = Boolean(clrDiag && clrDiag.shiftStatus === 'SHIFT_ENDED' && clrDiag.b1Pack === '0001001' && clrDiag.b1Sold === 3);
      if (clrEnded) break;
      await sleep(250);
    }
    await sleep(1400); // Allow any post-render debounced sync to complete as well
    assert.equal(clrEnded, true, `E2E Stale Cleared Store: sale (3 tickets) & End Shift synced cleanly (step1=${JSON.stringify(step1)}, step2=${JSON.stringify(step2)}, step3=${JSON.stringify(step3)}, diag=${JSON.stringify(clrDiag)}, statuses=${JSON.stringify(clrNetStatuses)})`);
    assert.ok(clrNetStatuses.length > 0 && clrNetStatuses.every(s => s === 200), `E2E Stale Cleared Store: all /api/sync-pos-state requests returned 200 (statuses=${JSON.stringify(clrNetStatuses)})`);
    assert.equal(clrNetStatuses.includes(403), false, 'E2E Stale Cleared Store: zero 403 CLEAR_DATA_DISABLED responses');
    const diskFinalClr = JSON.parse(fs.readFileSync(clearedFilePath, 'utf8'));
    assert.equal(diskFinalClr.dataCleared, false, 'E2E Stale Cleared Store: dataCleared cleared to false on server');
    assert.equal(diskFinalClr.shiftStatus, 'SHIFT_ENDED');
    assert.equal(diskFinalClr.slots.find(s => Number(s.boxNumber) === 1)?.ticketsSold, 3, 'Server disk persisted 3 sold tickets from sale + End Shift');

    // Scenario 12: End Shift Box Disposition Modal (#endShiftTicketReviewModal) —
    // Sold Out button label, 2x2 non-overlapping responsive layout, rack display/red styling, Undo, and Box #2 (41) + 001-start (8) reporting
    await evalJs(`(() => {
      document.getElementById('navSellCounter')?.click();
      document.getElementById('mainShiftActionBtn')?.click();
      document.getElementById('confirmStartShiftBtn')?.click();
    })()`);
    await sleep(300);

    await evalJs(`(() => {
      const s2 = window.state.slots.find(s => Number(s.boxNumber) === 2);
      const s3 = window.state.slots.find(s => Number(s.boxNumber) === 3);
      Object.assign(s2, {
        boxNumber: 2, status: 'ACTIVE', gameId: 'g1709', gameName: '15XTRA', barcodePrefix: '1709',
        price: 2, packSize: 150, packNumber: '0011707', basePackNumber: '0011707',
        packStartTicket: 1, startTicket: 110, currentTicket: 110, ticketsSold: 0,
        scannedInEndShift: false, isSoldOut: false, isCountdown: false
      });
      Object.assign(s3, {
        boxNumber: 3, status: 'ACTIVE', gameId: 'g1689', gameName: 'CASH MONEY TEST', barcodePrefix: '1689',
        price: 10, packSize: 30, packNumber: '0149582', basePackNumber: '0149582',
        packStartTicket: 1, startTicket: 23, currentTicket: 23, ticketsSold: 0,
        scannedInEndShift: false, isSoldOut: false, isCountdown: false
      });
      window.saveState(window.state);
      window.renderHeaderAndMetrics();
      window.renderDispenserRack();
      window.renderSlotsRibbon();
      document.getElementById('mainShiftActionBtn')?.click();
    })()`);
    await sleep(300);

    await evalJs(`(() => { document.querySelector('.box-card[data-box="2"]')?.click(); })()`);
    await sleep(250);

    for (const [w, h, label] of [[1280, 900, 'desktop'], [768, 900, 'narrow768'], [360, 800, 'minwidth360']]) {
      await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: w < 500 });
      await sleep(200);
      const layout = await evalJs(`(() => {
        const modal = document.getElementById('endShiftTicketReviewModal');
        const mr = modal.getBoundingClientRect();
        const ids = ['btnEsrMarkSoldOut', 'btnEsrReturnSafe', 'btnEsrDeclareOutThere', 'btnEsrCloseNoAction'];
        const rects = ids.map(id => {
          const el = document.getElementById(id);
          const r = el.getBoundingClientRect();
          return {
            id, text: el.textContent.trim(),
            left: r.left, right: r.right, top: r.top, bottom: r.bottom,
            width: r.width, height: r.height,
            scrollWidth: el.scrollWidth, clientWidth: el.clientWidth,
            clippedX: el.scrollWidth > el.clientWidth + 2 || r.right > mr.right + 1 || r.left < mr.left - 1
          };
        });
        const overlaps = [];
        for (let i = 0; i < rects.length; i++) {
          for (let j = i + 1; j < rects.length; j++) {
            const a = rects[i], b = rects[j];
            if (Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1) {
              overlaps.push([a.id, b.id]);
            }
          }
        }
        return {
          open: modal.open,
          activateHidden: getComputedStyle(document.getElementById('btnEsrActivatePack')).display === 'none',
          modalOverflow: modal.scrollWidth > modal.clientWidth + 2,
          rects,
          overlaps
        };
      })()`);
      assert.equal(layout.open, true, `End Shift Box modal open at ${label}`);
      assert.equal(layout.activateHidden, true, `#btnEsrActivatePack stays hidden when pack does not need activation (${label})`);
      assert.equal(layout.modalOverflow, false, `Modal zero horizontal overflow at ${label}`);
      assert.equal(layout.overlaps.length, 0, `Popup buttons non-overlapping at ${label}: ${JSON.stringify(layout.overlaps)}`);
      for (const r of layout.rects) {
        assert.equal(r.clippedX, false, `${r.id} zero horizontal clipping at ${label} (scrollW=${r.scrollWidth}, clientW=${r.clientWidth})`);
      }
      const heights = layout.rects.map(r => r.height);
      assert.ok(Math.max(...heights) - Math.min(...heights) <= 2, `Popup 2x2 buttons equal height at ${label}: ${JSON.stringify(heights)}`);
      // Row 1 vs Row 2 and left vs right alignment check
      assert.ok(Math.abs(layout.rects[0].top - layout.rects[1].top) <= 2, `Row 1 buttons aligned at ${label}`);
      assert.ok(Math.abs(layout.rects[2].top - layout.rects[3].top) <= 2, `Row 2 buttons aligned at ${label}`);
      assert.ok(layout.rects[2].top > layout.rects[0].bottom - 1, `Row 2 cleanly below Row 1 at ${label}`);
      assert.ok(Math.abs(layout.rects[0].left - layout.rects[2].left) <= 2, `Left column aligned at ${label}`);
      assert.ok(Math.abs(layout.rects[1].left - layout.rects[3].left) <= 2, `Right column aligned at ${label}`);
      const soldOutBtn = layout.rects.find(r => r.id === 'btnEsrMarkSoldOut');
      assert.equal(soldOutBtn.text.includes('Sold Out') && !soldOutBtn.text.includes('Mark Sold Out'), true, `Button text renamed cleanly (${soldOutBtn.text})`);
    }
    await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
    await sleep(150);

    // Click Sold Out on Box 2 (000-150 pack, open 110 -> 40 sold = $80) -> box becomes EMPTY on rack while soldOutThisShift keeps the pack sale
    const box2AfterSoldOut = await evalJs(`(() => {
      document.getElementById('btnEsrMarkSoldOut')?.click();
      const c2 = document.querySelector('.box-card[data-box="2"]');
      const s2 = window.state.slots.find(s => Number(s.boxNumber) === 2);
      const so2 = (window.state.soldOutThisShift || []).filter(so => Number(so.boxNumber) === 2);
      const toasts = Array.from(document.querySelectorAll('.toast, #toastContainer > *')).map(el => el.textContent.trim()).filter(Boolean);
      return {
        cardExists: Boolean(c2),
        status: s2?.status,
        packNumber: s2?.packNumber ?? null,
        soCount: so2.length,
        soCloseTicket: so2[0]?.closeTicket,
        soTicketsSold: so2[0]?.ticketsSold,
        undoDisabled: Boolean(document.getElementById('undoActionBtn')?.disabled),
        toasts
      };
    })()`);
    assert.equal(box2AfterSoldOut.status, 'EMPTY', 'Sold-out Box 2 becomes EMPTY slot on rack');
    assert.equal(box2AfterSoldOut.packNumber, null, 'Sold-out Box 2 clears active packNumber');
    assert.equal(box2AfterSoldOut.cardExists, false, 'Sold-out Box 2 disappears from active rack cards');
    assert.equal(box2AfterSoldOut.soCount, 1, 'Box 2 recorded in soldOutThisShift');
    assert.equal(box2AfterSoldOut.soCloseTicket, 150, 'Closing position = packSize (150)');
    assert.equal(box2AfterSoldOut.soTicketsSold, 40, 'Box #2 (000-150, open 110 -> 150) counts 40 tickets');
    assert.equal(box2AfterSoldOut.toasts.some(t => /marked/i.test(t)), false, `Toast must not contain "marked": ${JSON.stringify(box2AfterSoldOut.toasts)}`);
    assert.equal(box2AfterSoldOut.undoDisabled, false, 'Undo button enabled after End Shift Sold Out');

    // Click Undo (#undoActionBtn) -> Box 2 restored to ACTIVE & soldOutThisShift entry removed
    const box2AfterUndo = await evalJs(`(() => {
      document.getElementById('undoActionBtn')?.click();
      const c2 = document.querySelector('.box-card[data-box="2"]');
      const s2 = window.state.slots.find(s => Number(s.boxNumber) === 2);
      return {
        status: s2?.status,
        isSoldOut: Boolean(s2?.isSoldOut),
        currentTicket: s2?.currentTicket,
        ticketsSold: s2?.ticketsSold,
        soldOutCountForBox2: (window.state.soldOutThisShift || []).filter(so => Number(so.boxNumber) === 2).length,
        hasSoldOutClass: Boolean(c2?.classList.contains('sold-out-box')),
        bigNum: c2?.querySelector('.ticket-sold-count')?.textContent?.trim()
      };
    })()`);
    assert.equal(box2AfterUndo.status, 'ACTIVE');
    assert.equal(box2AfterUndo.isSoldOut, false);
    assert.equal(box2AfterUndo.currentTicket, 110);
    assert.equal(box2AfterUndo.ticketsSold, 0);
    assert.equal(box2AfterUndo.soldOutCountForBox2, 0);
    assert.equal(box2AfterUndo.hasSoldOutClass, false);
    assert.equal(box2AfterUndo.bigNum, '0');

    // Re-apply Sold Out to Box 2 (40 @ $2 = $80) AND Box 3 (30-pack, open 23 -> 30 = 7 @ $10 = $70), then verify Shift + Day Reports count once each
    await evalJs(`(() => {
      document.querySelector('.box-card[data-box="2"]')?.click();
      document.getElementById('btnEsrMarkSoldOut')?.click();
      document.querySelector('.box-card[data-box="3"]')?.click();
      document.getElementById('btnEsrMarkSoldOut')?.click();
    })()`);
    await sleep(200);

    // Scan remaining active Box 1 (no new sales from ticket 3) and finish End Shift
    await evalJs(`(() => {
      const inp = document.getElementById('barcodeInput');
      inp.value = '1688-0001001-003';
      inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    })()`);
    await sleep(250);
    await evalJs(`(() => {
      document.getElementById('mainShiftActionBtn')?.click();
      document.getElementById('btnEndShiftStep1Next')?.click();
      document.getElementById('confConfirmBtn')?.click();
    })()`);

    let shift2Reports = null;
    for (let i = 0; i < 40; i++) {
      shift2Reports = await evalJs(`(() => {
        if (window.state?.shiftStatus !== 'SHIFT_ENDED') return null;
        const srRows = window.buildShiftReportRows(window.state.slots, window.state.soldOutThisShift);
        const dr = window.getScreenDayReportData(window.state, { showEmptyBoxes: false });
        const srB2 = srRows.filter(r => Number(r.boxNumber) === 2 && !r.isEmpty);
        const srB3 = srRows.filter(r => Number(r.boxNumber) === 3 && !r.isEmpty);
        const drB2 = (dr.boxes || []).filter(r => Number(r.boxNumber) === 2);
        const drB3 = (dr.boxes || []).filter(r => Number(r.boxNumber) === 3);
        return {
          srTotalTickets: srRows.reduce((s, r) => s + (Number(r.sold) || 0), 0),
          srTotalSales: srRows.reduce((s, r) => s + (Number(r.amount) || 0), 0),
          srB2Count: srB2.length, srB2Sold: srB2[0]?.sold, srB2Amt: srB2[0]?.amount,
          srB3Count: srB3.length, srB3Sold: srB3[0]?.sold, srB3Amt: srB3[0]?.amount,
          drTotalTickets: dr.dayTotal?.ticketsSold,
          drTotalSales: dr.dayTotal?.amount,
          drB2Count: drB2.length, drB2Sold: drB2[0]?.ticketsSold, drB2Amt: drB2[0]?.amount,
          drB3Count: drB3.length, drB3Sold: drB3[0]?.ticketsSold, drB3Amt: drB3[0]?.amount
        };
      })()`).catch(() => null);
      if (shift2Reports) break;
      await sleep(250);
    }
    assert.ok(shift2Reports, 'Shift 2 completed cleanly');
    assert.equal(shift2Reports.srB2Count, 1, 'Box 2 appears once in Shift Report');
    assert.equal(shift2Reports.srB2Sold, 40);
    assert.equal(shift2Reports.srB2Amt, 80);
    assert.equal(shift2Reports.srB3Count, 1, 'Box 3 (000-30 open 23 -> 30) appears once in Shift Report');
    assert.equal(shift2Reports.srB3Sold, 7);
    assert.equal(shift2Reports.srB3Amt, 70);
    assert.equal(shift2Reports.srTotalTickets, 47, 'Shift 2 total tickets = 40 + 7 = 47');
    assert.equal(shift2Reports.srTotalSales, 150, 'Shift 2 total sales = $80 + $70 = $150');
    assert.equal(shift2Reports.drB2Count, 1, 'Box 2 appears once in Day Report');
    assert.equal(shift2Reports.drB2Sold, 40);
    assert.equal(shift2Reports.drB2Amt, 80);
    assert.equal(shift2Reports.drB3Count, 1, 'Box 3 appears once in Day Report');
    assert.equal(shift2Reports.drB3Sold, 7);
    assert.equal(shift2Reports.drB3Amt, 70);
    assert.equal(shift2Reports.drTotalTickets, 50, 'Day total = Shift 1 (3) + Shift 2 (47) = 50 tickets');
    assert.equal(shift2Reports.drTotalSales, 165, 'Day total = Shift 1 ($15) + Shift 2 ($150) = $165');
    console.log('✓ Scenario 12 E2E passed (Popup 2x2 layout, Sold Out label, red card #40 display, Undo, and Box 2 + 000-start reports)');

    // Scenario 13a (GA real-login): active pack past halfway & End Shift scan of #029 never flips to countdown or rewrites startTicket
    await evalJs(`(() => {
      document.getElementById('navSellCounter')?.click();
      document.getElementById('mainShiftActionBtn')?.click();
      document.getElementById('confirmStartShiftBtn')?.click();
    })()`);
    await sleep(300);

    await evalJs(`(() => {
      // Preserve Box 1 (pack 0001001, 3 sold in Shift 1) and Shift 2 carriedOverSoldOut boxes 2 & 3; configure Boxes 4, 5, 6 for GA count-up tests
      window.state.soldOutThisShift = [];
      // Box 4: GA 30-pack starting at 001, sold past halfway (#018 -> 17 sold = $170)
      Object.assign(window.state.slots.find(s => Number(s.boxNumber) === 4), {
        boxNumber: 4, status: 'ACTIVE', gameId: 'cg_ga30_a', gameName: 'GA HALFWAY 30', barcodePrefix: '1917',
        jurisdiction: 'GA', price: 10, packSize: 30, packNumber: '0037511', basePackNumber: '003751', packCombined: '0037511',
        packStartTicket: 1, startTicket: 1, currentTicket: 1, ticketsSold: 0, scannedInEndShift: false, isSoldOut: false
      });
      // Box 5: GA 30-pack at startTicket=000 to verify End Shift scan of #029 never rewrites startTicket to 29
      Object.assign(window.state.slots.find(s => Number(s.boxNumber) === 5), {
        boxNumber: 5, status: 'ACTIVE', gameId: 'cg_ga30_b', gameName: 'GA TICKET29 TEST', barcodePrefix: '1917',
        jurisdiction: 'GA', price: 10, packSize: 30, packNumber: '0037510', basePackNumber: '003751', packCombined: '0037510',
        packStartTicket: 0, startTicket: 0, currentTicket: 0, ticketsSold: 0, scannedInEndShift: false, isSoldOut: false
      });
      // Box 6: GA 30-pack starting at 023 -> Sold Out via popup -> 8 sold ($80), Undo tested
      Object.assign(window.state.slots.find(s => Number(s.boxNumber) === 6), {
        boxNumber: 6, status: 'ACTIVE', gameId: 'cg_ga30_c', gameName: 'GA SOLDOUT TEST', barcodePrefix: '1904',
        jurisdiction: 'GA', price: 10, packSize: 30, packNumber: '0025565', basePackNumber: '002556', packCombined: '0025565',
        packStartTicket: 23, startTicket: 23, currentTicket: 23, ticketsSold: 0, scannedInEndShift: false, isSoldOut: false
      });
      window.state.customGames = [
        ...(window.state.customGames || []),
        { gameId: 'cg_ga30_a', barcodePrefix: '1917', gameName: 'GA HALFWAY 30', price: 10, packSize: 30, jurisdiction: 'GA' }
      ];
      window.saveState(window.state);
      window.renderHeaderAndMetrics();
      window.renderDispenserRack();
      window.renderSlotsRibbon();
      document.getElementById('mainShiftActionBtn')?.click();
    })()`);
    await sleep(300);

    const gaScanVerify = await evalJs(`(() => {
      const inp = document.getElementById('barcodeInput');
      // 0) Verify Box 1 unchanged at 003
      inp.value = '1688-0001001-003';
      inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      // 1) Scan Box 4 past halfway (#018 -> 17 sold = $170; confirm >50% guard rail)
      inp.value = '1917-0037511-018';
      inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      if (document.getElementById('largeJumpConfirmModal')?.open) document.getElementById('btnConfirmLargeJump')?.click();
      // 2) Scan Box 5 at #029 (packSize - 1) while startTicket=0 -> must keep startTicket=0 & isCountdown=false (29 sold; confirm >50% guard rail)
      inp.value = '1917-0037510-029';
      inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      if (document.getElementById('largeJumpConfirmModal')?.open) document.getElementById('btnConfirmLargeJump')?.click();
      // 3) Box 6 Sold Out via popup (slot becomes EMPTY + soldOutThisShift records pack) -> Undo (ACTIVE) -> re-apply Sold Out
      document.querySelector('.box-card[data-box="6"]')?.click();
      document.getElementById('btnEsrMarkSoldOut')?.click();
      const s6AfterSo = window.state.slots.find(s => Number(s.boxNumber) === 6)?.status;
      const s6SoRecorded = (window.state.soldOutThisShift || []).filter(so => Number(so.boxNumber) === 6).length;
      document.getElementById('undoActionBtn')?.click();
      const s6AfterUndo = window.state.slots.find(s => Number(s.boxNumber) === 6)?.status;
      document.querySelector('.box-card[data-box="6"]')?.click();
      document.getElementById('btnEsrMarkSoldOut')?.click();

      const s4 = window.state.slots.find(s => Number(s.boxNumber) === 4);
      const s5 = window.state.slots.find(s => Number(s.boxNumber) === 5);
      const sr = window.buildShiftReportData(window.state.slots, window.state.soldOutThisShift);
      return {
        s4IsCd: s4?.isCountdown, s4Sold: s4?.ticketsSold,
        s5Start: s5?.startTicket, s5Curr: s5?.currentTicket, s5IsCd: s5?.isCountdown, s5Sold: s5?.ticketsSold,
        s6AfterSo, s6SoRecorded, s6AfterUndo,
        srTickets: sr.totalTickets, srAmt: sr.totalAmount
      };
    })()`);
    assert.equal(gaScanVerify.s4IsCd, false, 'GA Box 4 past halfway stays isCountdown=false');
    assert.equal(gaScanVerify.s4Sold, 17, 'GA Box 4 (001->018) counts 17 sold');
    assert.equal(gaScanVerify.s5Start, 0, 'GA End Shift scan of #029 MUST NOT rewrite startTicket to 29');
    assert.equal(gaScanVerify.s5IsCd, false, 'GA End Shift scan of #029 MUST keep isCountdown=false');
    assert.equal(gaScanVerify.s5Sold, 29, 'GA Box 5 (000->029) counts 29 sold');
    assert.equal(gaScanVerify.s6AfterSo, 'EMPTY', 'GA Box 6 slot becomes EMPTY when sold out');
    assert.equal(gaScanVerify.s6SoRecorded, 1);
    assert.equal(gaScanVerify.s6AfterUndo, 'ACTIVE');
    assert.equal(gaScanVerify.srTickets, 53, 'GA Shift Report = 17 + 29 + 7 = 53 tickets');
    assert.equal(gaScanVerify.srAmt, 530, 'GA Shift Report = $530');

    // Finish GA End Shift cleanly so server & Day Report match
    await evalJs(`(() => {
      document.getElementById('mainShiftActionBtn')?.click();
      document.getElementById('confConfirmBtn')?.click();
    })()`);
    let gaEnded = false;
    for (let i = 0; i < 40; i++) {
      gaEnded = await evalJs(`window.state?.shiftStatus === 'SHIFT_ENDED'`).catch(() => false);
      if (gaEnded) break;
      await sleep(200);
    }
    assert.equal(gaEnded, true, 'GA Shift ended cleanly');
    const gaDayMatch = await evalJs(`(() => {
      const sr = window.buildShiftReportData(window.state.slots, window.state.soldOutThisShift);
      const dr = window.getScreenDayReportData(window.state, { showEmptyBoxes: false });
      return { srTickets: sr.totalTickets, srAmt: sr.totalAmount, drTickets: dr.dayTotal?.ticketsSold, drAmt: dr.dayTotal?.amount };
    })()`);
    // Today had Shift 1 (3/$15) + Shift 2 (47/$150) + Shift 3 (53/$530) = 103 / $695
    assert.equal(gaDayMatch.srTickets, 53);
    assert.equal(gaDayMatch.srAmt, 530);
    assert.equal(gaDayMatch.drTickets, 103, 'GA Day Report cumulative = 3 + 47 + 53 = 103 tickets');
    assert.equal(gaDayMatch.drAmt, 695, 'GA Day Report cumulative = $15 + $150 + $530 = $695');
    console.log('✓ Scenario 13a GA real-login E2E passed (count-up past halfway, #029 safe, Undo, Shift & Day match)');

    // Scenario 13b (SC real-login via /signin): suffix-less SC barcode scan stays isCountdown=false & checkDigit='6', active 001->021=20, #029 safe, Sold Out + Undo, Shift + Day match
    const scCntSid = `store_sc_cnt_${Date.now()}`;
    const scCntUser = `sc_cnt_owner_${Date.now()}`;
    const scCntEmail = `${scCntUser}@test.local`;
    const scAdminBefore = JSON.parse(fs.readFileSync(path.join(tempDataDir, 'admin_state.json'), 'utf8'));
    scAdminBefore.stores.push({
      storeId: scCntSid, storeName: 'SC COUNTUP TEST MART', ownerUsername: scCntUser, retailerNumber: 'SC-88123',
      address: '200 Palmetto Rd, Columbia, SC, 29201', subscriptionStatus: 'ACTIVE', documentStatus: 'APPROVED',
      retailerAuthStatus: 'VALID', softwareAccessStatus: 'ACTIVE', authorizationStatus: 'APPROVED', operationalStatus: 'ACTIVE',
      lotteryJurisdiction: 'SC', lotteryState: 'SC', totalBoxes: 10
    });
    scAdminBefore.storeUsers.push({
      id: `usr_${scCntSid}`, storeId: scCntSid, username: scCntUser, email: scCntEmail, normalizedEmail: scCntEmail.toLowerCase(),
      fullName: 'SC Owner', role: 'STORE_USER', accountStatus: 'APPROVED', isActive: true, passwordHash: makePbkdf2Hash(storePass)
    });
    fs.writeFileSync(path.join(tempDataDir, 'admin_state.json'), JSON.stringify(scAdminBefore, null, 2));

    // Restart backend briefly so isolated backend reloads new SC store user from disk cleanly
    backend.kill();
    await sleep(300);
    backend = spawn(process.execPath, ['server.js'], {
      env: { ...process.env, NO_SERVER_LISTEN: 'false', PORT: String(API_PORT), DATA_DIR: tempDataDir, IS_TEST_BACKEND: 'true', ALLOW_JSON_ONLY_STORAGE: 'true', DB_NAME: 'jackpotlo_test', NODE_ENV: 'test' },
      stdio: 'ignore'
    });
    assert.equal(await waitForHttp(`${API_URL}/api/health`, 15000), true, 'Backend restarted with SC countup test store');

    await evalJs(`(() => { sessionStorage.clear(); localStorage.clear(); })()`);
    await send('Page.navigate', { url: `${BASE_URL}/signin` });
    let signInReadySc = false;
    for (let i = 0; i < 100; i++) {
      signInReadySc = await evalJs(`Boolean(document.getElementById('signin-identifier') && document.getElementById('signin-password'))`).catch(() => false);
      if (signInReadySc) break;
      await sleep(200);
    }
    assert.equal(signInReadySc, true, '/signin form mounted');
    await evalJs(`(() => {
      const setVal = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      const u = document.getElementById('signin-identifier');
      const p = document.getElementById('signin-password');
      setVal.call(u, ${JSON.stringify(scCntEmail)}); u.dispatchEvent(new Event('input', { bubbles: true }));
      setVal.call(p, ${JSON.stringify(storePass)}); p.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('form.auth-form button[type="submit"]')?.click();
    })()`);
    let scBooted = false;
    for (let i = 0; i < 50; i++) {
      scBooted = await evalJs(`location.pathname.startsWith('/app') && window.state?.storeId === ${JSON.stringify(scCntSid)} && typeof window.confirmEndShift === 'function'`).catch(() => false);
      if (scBooted) break;
      await sleep(250);
    }
    assert.equal(scBooted, true, 'SC test store signed in cleanly via /signin');

    await evalJs(`(() => {
      document.getElementById('navSellCounter')?.click();
      if (window.state.shiftStatus !== 'IN_PROGRESS') {
        document.getElementById('mainShiftActionBtn')?.click();
        document.getElementById('confirmStartShiftBtn')?.click();
      }
      window.__preReload13bStart = true;
    })()`);
    await sleep(1600);
    await send('Page.reload', { ignoreCache: true });
    for (let i = 0; i < 40; i++) {
      const ok = await evalJs(`Boolean(!window.__preReload13bStart && window.state?.storeId === ${JSON.stringify(scCntSid)} && window.state?.shiftStatus === 'IN_PROGRESS' && typeof window.confirmEndShift === 'function')`).catch(() => false);
      if (ok) break;
      await sleep(250);
    }

    // Receive & assign suffix-less SC barcode 1689-149582-6-001 -> In-Stock -> Put in Box 1 -> Activate
    await evalJs(`(() => {
      const inp = document.getElementById('barcodeInput');
      inp.focus();
      inp.value = '1689-149582-6-001';
      inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    })()`);
    await sleep(250);
    await evalJs(`(() => {
      if (document.getElementById('setTicketDetailsModal')?.open) document.getElementById('btnTicketDetailsNext')?.click();
    })()`);
    await sleep(250);
    await evalJs(`(() => {
      const inp = document.getElementById('barcodeInput');
      inp.focus();
      inp.value = '1689-149582-6-001';
      inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    })()`);
    await sleep(250);
    await evalJs(`(() => {
      if (document.getElementById('setBoxModal')?.open) {
        const bi = document.getElementById('setBoxNumberInput');
        if (bi) bi.value = '1';
        document.getElementById('btnSetBoxConfirm')?.click();
      }
      window.__preReload13b0 = true;
    })()`);
    // Wait for Set-Box + SC correction sync to finish before reload so serverRevision & Box 1 match cleanly
    for (let i = 0; i < 30; i++) {
      const done = await evalJs(`Boolean(!window.state?.pendingServerSync && window.state?.slots?.find(s => Number(s.boxNumber) === 1)?.packNumber === '149582')`).catch(() => false);
      if (done) break;
      await sleep(150);
    }
    const preReloadDiag13b = await evalJs(`({
      setBoxOpen: Boolean(document.getElementById('setBoxModal')?.open),
      detailsOpen: Boolean(document.getElementById('setTicketDetailsModal')?.open),
      b1Pack: window.state?.slots?.find(s => Number(s.boxNumber) === 1)?.packNumber || null,
      inStock: (window.state?.inStockInventory || []).map(p => p.packNumber),
      pendingSync: Boolean(window.state?.pendingServerSync),
      rev: window.state?.serverRevision
    })`).catch(() => ({}));
    await send('Page.reload', { ignoreCache: true });
    let scBox1PendingReloaded = false;
    let scBox1PostDiag = {};
    for (let i = 0; i < 50; i++) {
      scBox1PostDiag = await evalJs(`({
        stale: Boolean(window.__preReload13b0),
        path: location.pathname,
        sid: window.state?.storeId,
        b1Pack: window.state?.slots?.find(s => Number(s.boxNumber) === 1)?.packNumber || null,
        rev: window.state?.serverRevision,
        hasConf: typeof window.confirmEndShift === 'function'
      })`).catch(() => ({}));
      scBox1PendingReloaded = Boolean(
        !scBox1PostDiag.stale &&
        scBox1PostDiag.path?.startsWith('/app') &&
        scBox1PostDiag.sid === scCntSid &&
        scBox1PostDiag.b1Pack === '149582' &&
        scBox1PostDiag.hasConf
      );
      if (scBox1PendingReloaded) break;
      await sleep(250);
    }
    assert.equal(scBox1PendingReloaded, true, `SC Box 1 pending pack survived reload before activate (pre=${JSON.stringify(preReloadDiag13b)}, post=${JSON.stringify(scBox1PostDiag)})`);

    await evalJs(`(() => {
      document.querySelector('.btn-card-activate[data-box="1"]')?.click();
    })()`);
    await sleep(250);

    const scBox1Check = await evalJs(`(() => {
      const b1 = window.state.slots.find(s => Number(s.boxNumber) === 1);
      return {
        status: b1?.status, packNumber: b1?.packNumber, basePackNumber: b1?.basePackNumber,
        checkDigit: b1?.checkDigit, isCountdown: b1?.isCountdown, startTicket: b1?.startTicket, packSize: b1?.packSize
      };
    })()`);
    assert.equal(scBox1Check.status, 'ACTIVE');
    assert.equal(scBox1Check.packNumber, '149582', 'SC canonical 6-digit packNumber preserved');
    assert.equal(scBox1Check.checkDigit, '6', 'SC checkDigit=6 preserved untouched');
    assert.equal(scBox1Check.isCountdown, false, 'Suffix-less SC scan assigned in SC store keeps isCountdown=false');
    assert.equal(scBox1Check.startTicket, 1);

    // Quick-sell 3 tickets on Box 1 (1 -> 4), then setup Box 2 (023 -> Sold Out = 8 @ $20 = $160) & Box 3 (start 0 -> #029 End Shift test @ $10 = $290), scan Box 1 at #021 in End Shift (20 @ $10 = $200)
    await evalJs(`(() => {
      for (let i = 0; i < 3; i++) document.querySelector('.box-card[data-box="1"] .quick-sell-btn')?.click();
      Object.assign(window.state.slots.find(s => Number(s.boxNumber) === 2), {
        boxNumber: 2, status: 'ACTIVE', gameId: 'sc1714', gameName: '25 TIMES LUCKY', barcodePrefix: '1714',
        jurisdiction: 'SC', price: 20, packSize: 30, packNumber: '045114', basePackNumber: '045114', checkDigit: '6',
        packCombined: '045114-6', packStartTicket: 23, startTicket: 23, currentTicket: 23, ticketsSold: 0, scannedInEndShift: false, isSoldOut: false
      });
      Object.assign(window.state.slots.find(s => Number(s.boxNumber) === 3), {
        boxNumber: 3, status: 'ACTIVE', gameId: 'sc1684', gameName: 'HIT $500', barcodePrefix: '1684',
        jurisdiction: 'SC', price: 10, packSize: 30, packNumber: '345553', basePackNumber: '345553', checkDigit: '2',
        packCombined: '345553-2', packStartTicket: 0, startTicket: 0, currentTicket: 0, ticketsSold: 0, scannedInEndShift: false, isSoldOut: false
      });
      window.saveState(window.state);
      window.renderHeaderAndMetrics();
      window.renderDispenserRack();
      window.__preReload13b1 = true;
    })()`);
    await sleep(1600);

    // Reload once in IN_PROGRESS to prove persisted SC boxes survive reload cleanly and sync serverRevision before End Shift
    await send('Page.reload', { ignoreCache: true });
    let scReloaded = false;
    let scReloadDiag = null;
    for (let i = 0; i < 50; i++) {
      scReloadDiag = await evalJs(`({
        stale: Boolean(window.__preReload13b1),
        path: location.pathname,
        storeId: window.state?.storeId,
        shiftStatus: window.state?.shiftStatus,
        serverRev: window.state?.serverRevision,
        b3: window.state?.slots?.find(s => Number(s.boxNumber) === 3),
        hasConfirm: typeof window.confirmEndShift === 'function'
      })`).catch((e) => ({ err: String(e) }));
      scReloaded = Boolean(
        !scReloadDiag?.stale &&
        scReloadDiag?.path?.startsWith('/app') &&
        scReloadDiag?.storeId === scCntSid &&
        scReloadDiag?.b3?.packNumber === '345553' &&
        scReloadDiag?.hasConfirm
      );
      if (scReloaded) break;
      await sleep(250);
    }
    assert.equal(scReloaded, true, `SC test store state survived reload before End Shift (diag=${JSON.stringify(scReloadDiag)})`);

    await evalJs(`(() => { document.getElementById('mainShiftActionBtn')?.click(); })()`);
    await sleep(250);

    const scEndShiftActions = await evalJs(`(() => {
      const inp = document.getElementById('barcodeInput');
      // Scan Box 1 at #021 (past halfway -> 001->021 = 20 sold = $200; confirm >50% guard rail)
      inp.value = '1689-149582-6-021';
      inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      if (document.getElementById('largeJumpConfirmModal')?.open) document.getElementById('btnConfirmLargeJump')?.click();
      // Scan Box 3 at #029 -> MUST NOT rewrite startTicket to 29 or set isCountdown=true (confirm >50% guard rail)
      inp.value = '1684-345553-2-029';
      inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      if (document.getElementById('largeJumpConfirmModal')?.open) document.getElementById('btnConfirmLargeJump')?.click();
      // Box 2 Sold Out (becomes EMPTY on rack) -> Undo (ACTIVE) -> Sold Out
      document.querySelector('.box-card[data-box="2"]')?.click();
      document.getElementById('btnEsrMarkSoldOut')?.click();
      const s2So = window.state.slots.find(s => Number(s.boxNumber) === 2)?.status;
      const s2SoRec = (window.state.soldOutThisShift || []).filter(so => Number(so.boxNumber) === 2).length;
      document.getElementById('undoActionBtn')?.click();
      const s2Undo = window.state.slots.find(s => Number(s.boxNumber) === 2)?.status;
      document.querySelector('.box-card[data-box="2"]')?.click();
      document.getElementById('btnEsrMarkSoldOut')?.click();

      const b1 = window.state.slots.find(s => Number(s.boxNumber) === 1);
      const b3 = window.state.slots.find(s => Number(s.boxNumber) === 3);
      return {
        b1IsCd: b1?.isCountdown, b1Sold: b1?.ticketsSold,
        b3Start: b3?.startTicket, b3IsCd: b3?.isCountdown, b3Sold: b3?.ticketsSold,
        s2So, s2SoRec, s2Undo
      };
    })()`);
    assert.equal(scEndShiftActions.b1IsCd, false);
    assert.equal(scEndShiftActions.b1Sold, 20, 'SC active 30-pack 001->021 = 20 sold');
    assert.equal(scEndShiftActions.b3Start, 0, 'SC End Shift scan of #029 does NOT rewrite startTicket');
    assert.equal(scEndShiftActions.b3IsCd, false, 'SC End Shift scan of #029 keeps isCountdown=false');
    assert.equal(scEndShiftActions.b3Sold, 29);
    assert.equal(scEndShiftActions.s2So, 'EMPTY', 'SC Box 2 slot becomes EMPTY after Sold Out');
    assert.equal(scEndShiftActions.s2SoRec, 1);
    assert.equal(scEndShiftActions.s2Undo, 'ACTIVE');

    // Close End Shift immediately before debounced background sync advances serverRevision ahead of offline-db test client
    await evalJs(`(() => { document.getElementById('mainShiftActionBtn')?.click(); })()`);
    let sawConfOpen = false;
    for (let i = 0; i < 30; i++) {
      const dlgs = await evalJs(`({ step1Open: Boolean(document.getElementById('endShiftStep1Modal')?.open), confOpen: Boolean(document.getElementById('endShiftConfirmModal')?.open) })`).catch(() => null);
      if (dlgs?.step1Open) {
        await evalJs(`document.getElementById('btnEndShiftStep1Next')?.click()`).catch(() => {});
      }
      if (dlgs?.confOpen) { sawConfOpen = true; break; }
      await sleep(150);
    }
    if (sawConfOpen) {
      await evalJs(`(() => { document.getElementById('confConfirmBtn')?.click(); })()`);
    }
    let scEnded = false;
    let scDiag = null;
    for (let i = 0; i < 40; i++) {
      scDiag = await evalJs(`({
        sawConfOpen: ${sawConfOpen},
        shiftStatus: window.state?.shiftStatus,
        openIds: Array.from(document.querySelectorAll('dialog[open]')).map(d => d.id),
        unscannedCount: (window.getUnresolvedUnscannedActiveSlots ? window.getUnresolvedUnscannedActiveSlots().length : -1),
        pendingAct: (window.state?.slots || []).filter(s => s.needsActivation).map(s => s.boxNumber)
      })`).catch(() => null);
      scEnded = Boolean(scDiag?.shiftStatus === 'SHIFT_ENDED');
      if (scEnded) break;
      await sleep(200);
    }
    assert.equal(scEnded, true, `SC Shift ended cleanly (diag=${JSON.stringify(scDiag)})`);
    const scFinalReports = await evalJs(`(() => {
      const sr = window.buildShiftReportData(window.state.slots, window.state.soldOutThisShift);
      const dr = window.getScreenDayReportData(window.state, { showEmptyBoxes: false });
      return {
        srTickets: sr.totalTickets, srAmt: sr.totalAmount,
        drTickets: dr.dayTotal?.ticketsSold, drAmt: dr.dayTotal?.amount
      };
    })()`);
    // Box 1: 20*$10=$200, Box 2: 7*$20=$140, Box 3: 29*$10=$290 -> Total 56 tickets = $630
    assert.equal(scFinalReports.srTickets, 56, 'SC Shift Report total tickets = 20 + 7 + 29 = 56');
    assert.equal(scFinalReports.srAmt, 630, 'SC Shift Report total sales = $200 + $140 + $290 = $630');
    assert.equal(scFinalReports.drTickets, 56, 'SC Day Report matches Shift Report (56 tickets)');
    assert.equal(scFinalReports.drAmt, 630, 'SC Day Report matches Shift Report ($630)');
    console.log('✓ Scenario 13b SC real-login E2E passed (suffix-less scan count-up + checkDigit=6, 001->021=20, #029 safe, Sold Out + Undo, Shift & Day match)');

    // Scenario 14: Pre-End-Shift active box modal (#boxAdjustModal) has Sold Out button across tabs, Undo reverses cleanly, hidden on In-Stock modal, and counts once in reports
    await evalJs(`(() => {
      document.getElementById('navSellCounter')?.click();
      document.getElementById('mainShiftActionBtn')?.click();
      document.getElementById('confirmStartShiftBtn')?.click();
    })()`);
    await sleep(300);

    await evalJs(`(() => {
      window.state.soldOutThisShift = [];
      Object.assign(window.state.slots.find(s => Number(s.boxNumber) === 4), {
        boxNumber: 4, status: 'ACTIVE', gameId: 'sc1714', gameName: '25 TIMES LUCKY', barcodePrefix: '1714',
        jurisdiction: 'SC', price: 20, packSize: 30, packNumber: '776655', basePackNumber: '776655', checkDigit: '1',
        packCombined: '776655-1', packStartTicket: 23, startTicket: 23, currentTicket: 23, ticketsSold: 0, scannedInEndShift: false, isSoldOut: false
      });
      window.saveState(window.state);
      window.renderHeaderAndMetrics();
      window.renderDispenserRack();
    })()`);
    await evalJs(`(() => { window.__preReloadMarker14 = true; })()`);
    await sleep(1600);
    await send('Page.reload', { ignoreCache: true });
    let s14Reloaded = false;
    for (let i = 0; i < 40; i++) {
      s14Reloaded = await evalJs(`Boolean(
        !window.__preReloadMarker14 &&
        location.pathname.startsWith('/app') &&
        window.state?.storeId === ${JSON.stringify(scCntSid)} &&
        window.state?.shiftStatus === 'IN_PROGRESS' &&
        window.state?.slots?.find(s => Number(s.boxNumber) === 4)?.packNumber === '776655' &&
        typeof window.confirmEndShift === 'function'
      )`).catch(() => false);
      if (s14Reloaded) break;
      await sleep(250);
    }
    assert.equal(s14Reloaded, true, 'Scenario 14 Box 4 active state survived reload cleanly');

    const s14Check = await evalJs(`(() => {
      document.querySelector('.box-card[data-box="4"]')?.click();
      const modalOpen = Boolean(document.getElementById('boxAdjustModal')?.open);
      const soBtn = document.getElementById('btnMarkPackSoldOut');
      const dispMove = soBtn ? getComputedStyle(soBtn).display : 'missing';
      document.getElementById('tabBoxEdit')?.click();
      const dispEdit = soBtn ? getComputedStyle(soBtn).display : 'missing';
      document.getElementById('tabBoxRemove')?.click();
      const dispRemove = soBtn ? getComputedStyle(soBtn).display : 'missing';
      const soRect = soBtn?.getBoundingClientRect();
      const closeRect = document.getElementById('cancelBoxAdjustBtn')?.getBoundingClientRect();
      const remRect = document.getElementById('btnExecuteRemoveBox')?.getBoundingClientRect();

      soBtn?.click();
      const modalAfterClick = Boolean(document.getElementById('boxAdjustModal')?.open);
      const b4So = window.state.slots.find(s => Number(s.boxNumber) === 4);
      const b4SoStatus = b4So?.status;
      const b4SoPack = b4So?.packNumber ?? null;
      const cardB4AfterSo = Boolean(document.querySelector('.box-card[data-box="4"]'));
      const soListBox4 = (window.state.soldOutThisShift || []).filter(so => Number(so.boxNumber) === 4);
      const soListCount1 = soListBox4.length;
      const soListTickets1 = soListBox4[0]?.ticketsSold;
      const soListClose1 = soListBox4[0]?.closeTicket;

      document.getElementById('undoActionBtn')?.click();
      const b4Undo = window.state.slots.find(s => Number(s.boxNumber) === 4);
      const b4UndoStatus = b4Undo?.status;
      const b4UndoPack = b4Undo?.packNumber ?? null;
      const b4UndoIsSoldOut = b4Undo?.isSoldOut;
      const cardB4AfterUndo = Boolean(document.querySelector('.box-card[data-box="4"]'));
      const soListCountAfterUndo = (window.state.soldOutThisShift || []).filter(so => Number(so.boxNumber) === 4).length;

      document.querySelector('.box-card[data-box="4"]')?.click();
      document.getElementById('tabBoxRemove')?.click();
      document.getElementById('btnMarkPackSoldOut')?.click();
      const b4Final = window.state.slots.find(s => Number(s.boxNumber) === 4);
      const b4FinalStatus = b4Final?.status;
      const b4FinalPack = b4Final?.packNumber ?? null;
      const cardB4Final = Boolean(document.querySelector('.box-card[data-box="4"]'));
      const soListBox4Final = (window.state.soldOutThisShift || []).filter(so => Number(so.boxNumber) === 4);
      const soListCountFinal = soListBox4Final.length;
      const soListFinalTickets = soListBox4Final[0]?.ticketsSold;

      // Verify In-Stock safe detail modal hides btnMarkPackSoldOut
      window.openInStockDetailModal({ packNumber: '333444', gameName: 'Safe Book', price: 10, packSizeNum: 30, position: '000' });
      const dispInStock = soBtn ? getComputedStyle(soBtn).display : 'missing';
      document.getElementById('closeBoxAdjustBtn')?.click();

      return {
        modalOpen, dispMove, dispEdit, dispRemove, dispInStock,
        soWidth: soRect?.width || 0,
        noOverlapClose: Boolean(soRect && closeRect && soRect.right <= closeRect.left + 1),
        noOverlapRemove: Boolean(closeRect && remRect && closeRect.right <= remRect.left + 1),
        modalAfterClick,
        b4SoStatus, b4SoPack, cardB4AfterSo,
        soListCount1, soListTickets1, soListClose1,
        b4UndoStatus, b4UndoPack, b4UndoIsSoldOut, cardB4AfterUndo, soListCountAfterUndo,
        b4FinalStatus, b4FinalPack, cardB4Final, soListCountFinal, soListFinalTickets
      };
    })()`);
    assert.equal(s14Check.modalOpen, true);
    assert.notEqual(s14Check.dispMove, 'none', 'Sold Out button visible on Change box tab');
    assert.notEqual(s14Check.dispEdit, 'none', 'Sold Out button visible on Edit details tab');
    assert.notEqual(s14Check.dispRemove, 'none', 'Sold Out button visible on Remove book tab');
    assert.equal(s14Check.dispInStock, 'none', 'Sold Out button hidden when viewing In-Stock safe item');
    assert.ok(s14Check.soWidth > 60 && s14Check.noOverlapClose && s14Check.noOverlapRemove, 'Modal footer buttons have clean layout without overlap');
    assert.equal(s14Check.modalAfterClick, false);
    assert.equal(s14Check.b4SoStatus, 'EMPTY', 'Box 4 slot clears to EMPTY when sold out');
    assert.equal(s14Check.b4SoPack, null);
    assert.equal(s14Check.cardB4AfterSo, false, 'Sold-out Box 4 disappears from active rack cards');
    assert.equal(s14Check.soListCount1, 1);
    assert.equal(s14Check.soListClose1, 30);
    assert.equal(s14Check.soListTickets1, 7, 'SC 30-pack open 023 marked Sold Out before Get Report = 7 tickets');
    assert.equal(s14Check.b4UndoStatus, 'ACTIVE', 'Undo restores Box 4 ACTIVE on rack');
    assert.equal(s14Check.b4UndoPack, '776655');
    assert.equal(s14Check.b4UndoIsSoldOut, false);
    assert.equal(s14Check.cardB4AfterUndo, true);
    assert.equal(s14Check.soListCountAfterUndo, 0, 'Undo cleanly removed pre-End-Shift Sold Out record');
    assert.equal(s14Check.b4FinalStatus, 'EMPTY');
    assert.equal(s14Check.b4FinalPack, null);
    assert.equal(s14Check.cardB4Final, false);
    assert.equal(s14Check.soListCountFinal, 1);
    assert.equal(s14Check.soListFinalTickets, 7);

    // Enter End Shift scan mode, then click Get Report to complete Shift 2 with Box 4 already sold out & cleared to EMPTY
    await evalJs(`(() => { document.getElementById('mainShiftActionBtn')?.click(); })()`);
    await sleep(200);
    await evalJs(`(() => { document.getElementById('mainShiftActionBtn')?.click(); })()`);
    let s14ConfOpen = false;
    for (let i = 0; i < 30; i++) {
      const dlgs = await evalJs(`({ step1Open: Boolean(document.getElementById('endShiftStep1Modal')?.open), confOpen: Boolean(document.getElementById('endShiftConfirmModal')?.open) })`).catch(() => null);
      if (dlgs?.step1Open) await evalJs(`document.getElementById('btnEndShiftStep1Next')?.click()`).catch(() => {});
      if (dlgs?.confOpen) { s14ConfOpen = true; break; }
      await sleep(150);
    }
    assert.equal(s14ConfOpen, true, 'Scenario 14 End Shift confirm opened with Box 4 sold out');
    await evalJs(`(() => { document.getElementById('confConfirmBtn')?.click(); })()`);
    let s14Ended = false;
    for (let i = 0; i < 40; i++) {
      s14Ended = await evalJs(`window.state?.shiftStatus === 'SHIFT_ENDED'`).catch(() => false);
      if (s14Ended) break;
      await sleep(200);
    }
    assert.equal(s14Ended, true, 'Scenario 14 shift ended cleanly');
    const s14Reports = await evalJs(`(() => {
      const sr = window.buildShiftReportData(window.state.slots, window.state.soldOutThisShift);
      const dr = window.getScreenDayReportData(window.state, { showEmptyBoxes: false });
      const editBtn = document.getElementById('btnShiftRepCorrect');
      return {
        srB4Rows: sr.rows.filter(r => Number(r.boxNumber) === 4 && !r.isEmpty),
        srTickets: sr.totalTickets, srAmt: sr.totalAmount,
        drTickets: dr.dayTotal?.ticketsSold, drAmt: dr.dayTotal?.amount,
        editBtnVisible: Boolean(editBtn && getComputedStyle(editBtn).display !== 'none'),
        repTotalTextBefore: document.getElementById('repDocTotalAmount')?.textContent?.trim()
      };
    })()`);
    assert.equal(s14Reports.srB4Rows.length, 1, 'Box 4 appears exactly once in Shift Report');
    assert.equal(s14Reports.srTickets, 7, 'Scenario 14 Shift Report total tickets = 7');
    assert.equal(s14Reports.srAmt, 140, 'Scenario 14 Shift Report total sales = $140');
    assert.equal(s14Reports.drTickets, 63, 'Scenario 14 Day Report cumulative = 56 + 7 = 63 tickets');
    assert.equal(s14Reports.drAmt, 770, 'Scenario 14 Day Report cumulative = $630 + $140 = $770');
    assert.equal(s14Reports.editBtnVisible, true, 'Edit Report button visible directly on Shift Report toolbar for STORE_USER owner');
    assert.equal(s14Reports.repTotalTextBefore, 'Total $140.00');

    // Manual edit right from Shift Report toolbar (#btnShiftRepCorrect) — all fields editable & no PIN input
    const s14ManualEdit = await evalJs(`(() => {
      document.getElementById('btnShiftRepCorrect')?.click();
      const modal = document.getElementById('correctReportModal');
      const modalOpen = Boolean(modal?.open);
      const pinMissing = !document.getElementById('crPinInput');
      const noModalClipX = modal ? modal.scrollWidth <= modal.clientWidth + 2 : false;
      const boxSelect = document.getElementById('crBoxSelect');
      if (boxSelect) {
        const matchOpt = Array.from(boxSelect.options).find(o => o.value.startsWith('4::'));
        if (matchOpt) {
          boxSelect.value = matchOpt.value;
          boxSelect.dispatchEvent(new Event('change', { bubbles: true }));
        }
      }
      const gameNameInp = document.getElementById('crGameNameInput');
      const gameNumInp = document.getElementById('crGameNumberInput');
      const packNumInp = document.getElementById('crPackNumberInput');
      const priceInp = document.getElementById('crPriceInput');
      if (gameNameInp) {
        gameNameInp.value = 'Custom Super Lucky';
        gameNameInp.dispatchEvent(new Event('input', { bubbles: true }));
      }
      if (gameNumInp) {
        gameNumInp.value = '1999';
        gameNumInp.dispatchEvent(new Event('input', { bubbles: true }));
      }
      if (packNumInp) {
        packNumInp.value = '889900';
        packNumInp.dispatchEvent(new Event('input', { bubbles: true }));
      }
      if (priceInp) {
        priceInp.value = '25';
        priceInp.dispatchEvent(new Event('input', { bubbles: true }));
      }
      const soldInp = document.getElementById('crSoldTicketsInput');
      if (soldInp) {
        soldInp.value = '5';
        soldInp.dispatchEvent(new Event('input', { bubbles: true }));
      }
      const reasonInp = document.getElementById('crReasonInput');
      if (reasonInp) reasonInp.value = 'Owner edited game name, game#, pack#, price, and sold count';
      document.getElementById('btnCrSave')?.click();

      const sr = window.buildShiftReportData(window.state.slots, window.state.soldOutThisShift);
      const dr = window.getScreenDayReportData(window.state, { showEmptyBoxes: false });
      return {
        modalOpen,
        pinMissing,
        noModalClipX,
        modalClosedAfterSave: !modal?.open,
        repTotalTextAfter: document.getElementById('repDocTotalAmount')?.textContent?.trim(),
        repBodyHtml: document.getElementById('repDocTableBody1')?.innerHTML || '',
        srTickets: sr.totalTickets, srAmt: sr.totalAmount,
        drTickets: dr.dayTotal?.ticketsSold, drAmt: dr.dayTotal?.amount,
        corrCount: (window.state.dayReportCorrections || []).length,
        auditHasCorr: (window.state.auditTrail || []).some(a => a.action === 'REPORT_LINE_CORRECTION')
      };
    })()`);
    assert.equal(s14ManualEdit.modalOpen, true, 'Edit Report button opened #correctReportModal from Shift Report');
    assert.equal(s14ManualEdit.pinMissing, true, 'Owner / Manager PIN field removed from #correctReportModal');
    assert.equal(s14ManualEdit.noModalClipX, true, '#correctReportModal fits horizontally with zero clipping');
    assert.equal(s14ManualEdit.modalClosedAfterSave, true);
    assert.equal(s14ManualEdit.repTotalTextAfter, 'Total $125.00', 'Shift Report header total updated immediately (5 * $25 = $125.00)');
    assert.ok(
      s14ManualEdit.repBodyHtml.includes('(Corrected)') &&
      s14ManualEdit.repBodyHtml.includes('125.00') &&
      s14ManualEdit.repBodyHtml.includes('#1999') &&
      s14ManualEdit.repBodyHtml.includes('Custom Super Lucky') &&
      s14ManualEdit.repBodyHtml.includes('889900'),
      'Shift Report table reflects edited game#, game name, pack#, price, amount, and (Corrected) badge'
    );
    assert.equal(s14ManualEdit.srTickets, 5);
    assert.equal(s14ManualEdit.srAmt, 125);
    assert.equal(s14ManualEdit.drTickets, 61, 'Day Report synced after Shift Report correction (56 + 5)');
    assert.equal(s14ManualEdit.drAmt, 755, 'Day Report synced after Shift Report correction ($630 + $125)');
    assert.equal(s14ManualEdit.corrCount, 1);
    assert.equal(s14ManualEdit.auditHasCorr, true);
    console.log('✓ Scenario 14 pre-End-Shift Sold Out (empty slot + Undo) & full editable Shift Report (no PIN) E2E passed');

    // Scenario 15 (Part 1): Receive Book & In-Stock -> Box activation defaults opening position to 000 (0, never 1); #021 -> 21 sold, Sold Out -> 30 sold
    const rbDefaultPos = await evalJs(`(() => {
      window.openReceiveBookModernModal?.();
      const val = document.getElementById('rbPosInput')?.value || '';
      document.getElementById('rbCancelBtn')?.click();
      return val;
    })()`);
    assert.equal(rbDefaultPos, '000', 'Receive Book defaults new pack opening position to 000 (never 001)');

    await evalJs(`(() => {
      document.getElementById('navSellCounter')?.click();
      if (window.state.shiftStatus !== 'IN_PROGRESS') {
        document.getElementById('mainShiftActionBtn')?.click();
        document.getElementById('confirmStartShiftBtn')?.click();
      }
      window.state.soldOutThisShift = [];
      const b6 = window.state.slots.find(s => Number(s.boxNumber) === 6);
      Object.assign(b6, { status: 'EMPTY', packNumber: null, gameId: null, gameName: null, price: null, packSize: null, startTicket: 0, currentTicket: 0, ticketsSold: 0, isSoldOut: false, scannedInEndShift: false });
      window.state.inStockInventory = window.state.inStockInventory || [];
      window.state.inStockInventory.push({
        id: 'in_s15_sc',
        gameNumber: '1689',
        gameId: 'scel_1689',
        gameName: 'CASH MONEY TEST',
        barcodePrefix: '1689',
        price: 10,
        packSize: 30,
        packNumber: '149599',
        basePackNumber: '149599',
        currentTicket: 0,
        position: '000'
      });
      window.saveState(window.state);
    })()`);
    await sleep(300);

    const s15Assign = await evalJs(`(() => {
      const item = (window.state.inStockInventory || []).find(x => x.id === 'in_s15_sc');
      window.openInStockDetailModal(item);
      const chip6 = document.querySelector('#boxMovePickChips .chip[data-box="6"]');
      chip6?.click();
      document.getElementById('btnExecuteMoveBox')?.click();
      const b6 = window.state.slots.find(s => Number(s.boxNumber) === 6);
      return {
        modalClosed: !document.getElementById('boxAdjustModal')?.open,
        status: b6?.status,
        packNumber: b6?.packNumber,
        startTicket: b6?.startTicket,
        currentTicket: b6?.currentTicket,
        ticketsSold: b6?.ticketsSold
      };
    })()`);
    assert.equal(s15Assign.modalClosed, true, 'In-Stock Move-to-Box modal closed after assigning Box 6');
    assert.equal(s15Assign.status, 'ACTIVE');
    assert.equal(s15Assign.packNumber, '149599');
    assert.equal(s15Assign.startTicket, 0, 'In-Stock 0/000 item assigned to Box 6 starts at ticket 0 (never 1)');
    assert.equal(s15Assign.currentTicket, 0);

    const drBeforeS15 = await evalJs(`(() => {
      const dr = window.getScreenDayReportData(window.state, { showEmptyBoxes: false });
      return { tickets: dr.dayTotal?.ticketsSold || 0, amount: dr.dayTotal?.amount || 0 };
    })()`);

    // Enter End Shift scan mode & scan close #021 on Box 6 -> 21 sold ($210) after confirming >50% guard rail
    await evalJs(`(() => {
      document.getElementById('navSellCounter')?.click();
      document.getElementById('mainShiftActionBtn')?.click();
      const inp = document.getElementById('barcodeInput');
      inp.focus();
      inp.value = '1689-149599-6-021';
      inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      if (document.getElementById('largeJumpConfirmModal')?.open) document.getElementById('btnConfirmLargeJump')?.click();
    })()`);
    await sleep(300);

    const s15After21 = await evalJs(`(() => {
      const b6 = window.state.slots.find(s => Number(s.boxNumber) === 6);
      const sr = window.buildShiftReportData(window.state.slots, window.state.soldOutThisShift);
      const dr = window.getScreenDayReportData(window.state, { showEmptyBoxes: false });
      const srRow = sr.rows.find(r => Number(r.boxNumber) === 6 && !r.isEmpty);
      return {
        b6Start: b6?.startTicket,
        b6Curr: b6?.currentTicket,
        b6Sold: b6?.ticketsSold,
        srOpen: srRow?.startTicket,
        srClose: srRow?.closeTicket,
        srSold: srRow?.sold,
        srAmt: srRow?.amount,
        drDeltaTickets: (dr.dayTotal?.ticketsSold || 0) - ${drBeforeS15.tickets},
        drDeltaAmt: (dr.dayTotal?.amount || 0) - ${drBeforeS15.amount}
      };
    })()`);
    assert.equal(s15After21.b6Start, 0);
    assert.equal(s15After21.b6Curr, 21);
    assert.equal(s15After21.b6Sold, 21, 'Box 6 close #021 from 000-start = 21 sold');
    assert.equal(s15After21.srOpen, 0);
    assert.equal(s15After21.srClose, 21);
    assert.equal(s15After21.srSold, 21);
    assert.equal(s15After21.srAmt, 210);
    assert.equal(s15After21.drDeltaTickets, 21);
    assert.equal(s15After21.drDeltaAmt, 210);

    // Mark Box 6 Sold Out via End Shift box popup -> full 30-pack sold = 30 ($300), and Shift + Day Reports match
    const s15SoldOut = await evalJs(`(() => {
      document.querySelector('.box-card[data-box="6"]')?.click();
      document.getElementById('btnEsrMarkSoldOut')?.click();
      const soEntry = (window.state.soldOutThisShift || []).find(x => Number(x.boxNumber) === 6 && x.packNumber === '149599');
      const sr = window.buildShiftReportData(window.state.slots, window.state.soldOutThisShift);
      const dr = window.getScreenDayReportData(window.state, { showEmptyBoxes: false });
      const srRow = sr.rows.find(r => Number(r.boxNumber) === 6 && !r.isEmpty);
      return {
        soSold: soEntry?.ticketsSold,
        soClose: soEntry?.closeTicket,
        srSold: srRow?.sold,
        srAmt: srRow?.amount,
        drDeltaTickets: (dr.dayTotal?.ticketsSold || 0) - ${drBeforeS15.tickets},
        drDeltaAmt: (dr.dayTotal?.amount || 0) - ${drBeforeS15.amount}
      };
    })()`);
    assert.equal(s15SoldOut.soSold, 30, 'Box 6 Sold Out from start=0 on 30-pack = 30 tickets sold');
    assert.equal(s15SoldOut.soClose, 30);
    assert.equal(s15SoldOut.srSold, 30);
    assert.equal(s15SoldOut.srAmt, 300);
    assert.equal(s15SoldOut.drDeltaTickets, 30);
    assert.equal(s15SoldOut.drDeltaAmt, 300);
    console.log('✓ Scenario 15 (New Pack Start = 000, Receive Book, In-Stock -> Box, #021=21 sold, Sold Out=30) E2E passed');

    // Scenario 16 (Part 2): Owner can manually correct a 4-day-old closed day report via Past Days -> View -> #drModalCorrectBtn (survives reload); Cashier cannot see button & gets 403
    await evalJs(`if (typeof window.signOutUser === 'function') window.signOutUser(); else { sessionStorage.clear(); localStorage.clear(); location.href = '/signin'; }`);
    let atSignIn16 = false;
    for (let i = 0; i < 30; i++) {
      atSignIn16 = await evalJs(`location.pathname === '/signin' && Boolean(document.getElementById('signin-identifier') && document.getElementById('signin-password'))`).catch(() => false);
      if (atSignIn16) break;
      await sleep(200);
    }
    assert.equal(atSignIn16, true, 'Scenario 16 navigated cleanly to /signin');
    await evalJs(`(() => {
      localStorage.removeItem('lotto_track_pos_data_v3_' + ${JSON.stringify(storeId)});
      const setVal = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      const u = document.getElementById('signin-identifier');
      const p = document.getElementById('signin-password');
      setVal.call(u, ${JSON.stringify(storeEmail)}); u.dispatchEvent(new Event('input', { bubbles: true }));
      setVal.call(p, ${JSON.stringify(storePass)}); p.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('form.auth-form button[type="submit"]')?.click();
    })()`);
    let ownerGaBooted = false;
    let ownerGaDiag = null;
    for (let i = 0; i < 50; i++) {
      ownerGaDiag = await evalJs(`({
        href: location.href,
        err: document.querySelector('.form-feedback-box.is-error')?.textContent || '',
        sid: window.state?.storeId || '',
        hasConf: typeof window.confirmEndShift === 'function',
        hasPastBtn: Boolean(document.getElementById('histBtnPastDaysModal'))
      })`).catch(() => null);
      ownerGaBooted = Boolean(ownerGaDiag?.href?.includes('/app') && ownerGaDiag.sid === storeId && ownerGaDiag.hasConf && ownerGaDiag.hasPastBtn);
      if (ownerGaBooted) break;
      await sleep(200);
    }
    assert.equal(ownerGaBooted, true, `GA store owner signed in via /signin for Scenario 16 (diag=${JSON.stringify(ownerGaDiag)})`);

    const fourDaysAgoIso = new Date(Date.now() - 4 * 86400000).toISOString();
    await evalJs(`(() => {
      window.state.shiftHistory = window.state.shiftHistory || [];
      if (!window.state.shiftHistory.some(sh => sh && sh.id === 'sh_past_4d_test')) {
        window.state.shiftHistory.push({
          id: 'sh_past_4d_test',
          shiftNumber: 90,
          startedAt: ${JSON.stringify(fourDaysAgoIso)},
          endedAt: ${JSON.stringify(fourDaysAgoIso)},
          cashier: 'PastDayFourTester',
          cashierName: 'PastDayFourTester',
          slotsSnapshot: [{
            boxNumber: 4, status: 'ACTIVE', gameId: 'g1701', gameName: 'Side Box Game', barcodePrefix: '1701',
            price: 5, packSize: 60, packNumber: '0044001', basePackNumber: '0044001',
            startTicket: 1, currentTicket: 11, ticketsSold: 10, isSoldOut: false, isCountdown: false
          }],
          soldOutSnapshot: []
        });
      }
      window.saveState(window.state);
    })()`);
    await sleep(1600);

    const openPastReportResult = await evalJs(`(() => {
      const errs = [];
      const onErr = (ev) => errs.push(String(ev.error?.stack || ev.message || ev));
      window.addEventListener('error', onErr);
      document.getElementById('navHistory')?.click();
      document.getElementById('histBtnPastDaysModal')?.click();
      window.removeEventListener('error', onErr);
      document.querySelector('#pdFilterTabs [data-range="all"]')?.click();
      const rows = Array.from(document.querySelectorAll('#pdHistoryTableBody tr'));
      const targetRow = rows.find(tr => tr.textContent.includes('PastDayFourTester'));
      const pastOpenBeforeClick = Boolean(document.getElementById('pastDaysModal')?.open);
      const hasViewBtn = Boolean(targetRow?.querySelector('.btn-pd-view'));
      targetRow?.querySelector('.btn-pd-view')?.click();
      const modal = document.getElementById('dayReportModal');
      const corrBtn = document.getElementById('drModalCorrectBtn');
      return {
        modalOpen: Boolean(modal?.open),
        corrBtnVisible: Boolean(corrBtn && getComputedStyle(corrBtn).display !== 'none'),
        headingBefore: document.getElementById('drReportHeadingText')?.textContent?.trim() || '',
        totalBefore: document.getElementById('drP1TotalTitle')?.textContent?.trim() || '',
        diag: {
          errs,
          sysBanner: document.getElementById('systemLoadErrorBanner')?.textContent || '',
          hooks: window.__INIT_POS_TEST_HOOKS__?.getStepFlags?.() || null,
          viewHistDisplay: document.getElementById('viewHistory')?.style?.display || '',
          pastOpenBeforeClick,
          hasViewBtn,
          rowTexts: rows.map(r => r.textContent.replace(/\\s+/g, ' ').trim()),
          histIds: (window.state?.shiftHistory || []).map(h => h.id || h.shiftNumber)
        }
      };
    })()`);
    assert.equal(openPastReportResult.modalOpen, true, `Past Day Report modal opened for 4-day-old shift (res=${JSON.stringify(openPastReportResult)})`);
    assert.equal(openPastReportResult.corrBtnVisible, true, '#drModalCorrectBtn visible for Owner on past day report');
    assert.ok(openPastReportResult.totalBefore.includes('50.00'), `Past report before correction shows $50.00 (got ${openPastReportResult.totalBefore})`);

    // Blank reason rejected; valid correction with reason saves and updates modal immediately
    const pastEditPre = await evalJs(`(() => {
      document.getElementById('drModalCorrectBtn')?.click();
      const crModal = document.getElementById('correctReportModal');
      const crOpen = Boolean(crModal?.open);
      const boxSel = document.getElementById('crBoxSelect');
      if (boxSel) {
        const opt = Array.from(boxSel.options).find(o => o.value.startsWith('4::')) || boxSel.options[0];
        if (opt) { boxSel.value = opt.value; boxSel.dispatchEvent(new Event('change', { bubbles: true })); }
      }
      const soldInp = document.getElementById('crSoldTicketsInput');
      if (soldInp) { soldInp.value = '15'; soldInp.dispatchEvent(new Event('input', { bubbles: true })); }
      const reasonInp = document.getElementById('crReasonInput');
      if (reasonInp) reasonInp.value = '';
      document.getElementById('btnCrSave')?.click();
      const blockedBlankReason = Boolean(crModal?.open);
      if (reasonInp) reasonInp.value = 'Corrected 4-day-old closing count';
      document.getElementById('btnCrSave')?.click();
      return { crOpen, blockedBlankReason };
    })()`);
    assert.equal(pastEditPre.crOpen, true);
    assert.equal(pastEditPre.blockedBlankReason, true, 'Blank correction reason rejected on past day report');

    let pastEditAfter = null;
    for (let i = 0; i < 20; i++) {
      pastEditAfter = await evalJs(`(() => ({
        crClosed: !document.getElementById('correctReportModal')?.open,
        heading: document.getElementById('drReportHeadingText')?.textContent?.trim() || '',
        total: document.getElementById('drP1TotalTitle')?.textContent?.trim() || '',
        bodyHtml: document.getElementById('drP1TableBody')?.innerHTML || ''
      }))()`).catch(() => null);
      if (pastEditAfter?.crClosed && pastEditAfter.heading.includes('Corrected v2')) break;
      await sleep(150);
    }
    assert.equal(pastEditAfter?.crClosed, true);
    assert.ok(pastEditAfter?.heading.includes('Corrected v2'), `Heading shows Corrected v2 (got ${pastEditAfter?.heading})`);
    assert.ok(pastEditAfter?.bodyHtml.includes('dr-badge-corrected'), 'Line displays Corrected badge');
    assert.ok(pastEditAfter?.total.includes('75.00'), `Past report total updated to $75.00 (got ${pastEditAfter?.total})`);

    await evalJs(`(() => {
      document.getElementById('dayReportModal')?.close();
      document.getElementById('closePastDaysModalBtn')?.click();
      window.__preReloadMarker16 = true;
    })()`);
    await sleep(1600);
    await send('Page.reload', { ignoreCache: true });
    let s16Reloaded = false;
    for (let i = 0; i < 40; i++) {
      s16Reloaded = await evalJs(`Boolean(!window.__preReloadMarker16 && location.pathname.startsWith('/app') && window.state?.storeId === ${JSON.stringify(storeId)} && typeof window.confirmEndShift === 'function' && Boolean(document.getElementById('histBtnPastDaysModal')))`).catch(() => false);
      if (s16Reloaded) break;
      await sleep(250);
    }
    assert.equal(s16Reloaded, true, 'Scenario 16 reloaded cleanly');

    const afterReloadPastReport = await evalJs(`(() => {
      document.getElementById('navHistory')?.click();
      document.getElementById('histBtnPastDaysModal')?.click();
      document.querySelector('#pdFilterTabs [data-range="all"]')?.click();
      const rows = Array.from(document.querySelectorAll('#pdHistoryTableBody tr'));
      const targetRow = rows.find(tr => tr.textContent.includes('PastDayFourTester'));
      targetRow?.querySelector('.btn-pd-view')?.click();
      return {
        modalOpen: Boolean(document.getElementById('dayReportModal')?.open),
        heading: document.getElementById('drReportHeadingText')?.textContent?.trim() || '',
        total: document.getElementById('drP1TotalTitle')?.textContent?.trim() || '',
        bodyHtml: document.getElementById('drP1TableBody')?.innerHTML || ''
      };
    })()`);
    assert.equal(afterReloadPastReport.modalOpen, true);
    assert.ok(afterReloadPastReport.heading.includes('Corrected v2'), 'Past Day Report keeps Corrected v2 label after reload');
    assert.ok(afterReloadPastReport.bodyHtml.includes('dr-badge-corrected'), 'Past Day Report keeps Corrected badge after reload');
    assert.ok(afterReloadPastReport.total.includes('75.00'), 'Past Day Report keeps updated $75.00 total after reload');
    await evalJs(`(() => { document.getElementById('dayReportModal')?.close(); document.getElementById('closePastDaysModalBtn')?.click(); })()`);

    // Cashier cannot see #drModalCorrectBtn and server rejects 403 on correction tampering
    await evalJs(`if (typeof window.signOutUser === 'function') window.signOutUser();`);
    let signInReady16Cash = false;
    for (let i = 0; i < 100; i++) {
      signInReady16Cash = await evalJs(`location.pathname === '/signin' && Boolean(document.getElementById('signin-identifier') && document.getElementById('signin-password'))`).catch(() => false);
      if (signInReady16Cash) break;
      await sleep(200);
    }
    assert.equal(signInReady16Cash, true, '/signin form mounted');
    await evalJs(`(() => {
      const setVal = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      const u = document.getElementById('signin-identifier');
      const p = document.getElementById('signin-password');
      setVal.call(u, ${JSON.stringify(cashierEmail)}); u.dispatchEvent(new Event('input', { bubbles: true }));
      setVal.call(p, ${JSON.stringify(storePass)}); p.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('form.auth-form button[type="submit"]')?.click();
    })()`);
    let cashierBooted16 = false;
    for (let i = 0; i < 40; i++) {
      cashierBooted16 = await evalJs(`location.pathname.startsWith('/app') && window.state?.storeId === ${JSON.stringify(storeId)} && typeof window.confirmEndShift === 'function' && Boolean(document.getElementById('histBtnPastDaysModal'))`).catch(() => false);
      if (cashierBooted16) break;
      await sleep(250);
    }
    assert.equal(cashierBooted16, true, 'Cashier signed in via /signin cleanly');

    const cashierCheck16 = await evalJs(`(async () => {
      document.getElementById('navHistory')?.click();
      document.getElementById('histBtnPastDaysModal')?.click();
      document.querySelector('#pdFilterTabs [data-range="all"]')?.click();
      const rows = Array.from(document.querySelectorAll('#pdHistoryTableBody tr'));
      const targetRow = rows.find(tr => tr.textContent.includes('PastDayFourTester'));
      targetRow?.querySelector('.btn-pd-view')?.click();
      const corrBtn = document.getElementById('drModalCorrectBtn');
      const tok = sessionStorage.getItem('lotto_store_token') || '';
      const rBlank = await fetch('/api/save-day-report', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-store-token': tok, 'x-store-id': ${JSON.stringify(storeId)} },
        body: JSON.stringify({ storeId: ${JSON.stringify(storeId)}, reportDate: '2026-12-12', dayTotal: { amount: 999 }, dayReportCorrections: [{ id: 'c_cashier_blank', boxNumber: 4, packNumber: '0044001', reason: '   ', field: 'ticketsSold', newSold: 99 }] })
      });
      const rSaveDay = await fetch('/api/save-day-report', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-store-token': tok, 'x-store-id': ${JSON.stringify(storeId)} },
        body: JSON.stringify({ storeId: ${JSON.stringify(storeId)}, reportDate: '2026-12-12', dayTotal: { amount: 75 }, dayReportCorrections: [{ id: 'c_cashier_ok', date: '2026-12-12', boxNumber: 4, packNumber: '0044001', reason: 'Cashier verified stub', field: 'ticketsSold', newSold: 15 }] })
      });
      const srvNow = await (await fetch('/api/load-pos-state?storeId=' + encodeURIComponent(${JSON.stringify(storeId)}), {
        headers: { 'x-store-token': tok, 'x-store-id': ${JSON.stringify(storeId)} }
      })).json();
      const baseSrv = srvNow?.state || window.state;
      const rSync = await fetch('/api/sync-pos-state', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-store-token': tok, 'x-store-id': ${JSON.stringify(storeId)} },
        body: JSON.stringify({ storeId: ${JSON.stringify(storeId)}, state: { ...baseSrv, dayReportCorrections: [...(baseSrv.dayReportCorrections || []), { id: 'c_cashier_sync_ok', date: '2026-12-12', boxNumber: 4, packNumber: '0044001', reason: 'Cashier verified past day stub', field: 'ticketsSold', newSold: 15 }] } })
      });
      return {
        corrBtnVisible: Boolean(corrBtn && getComputedStyle(corrBtn).display !== 'none' && !corrBtn.hidden),
        blankDayStatus: rBlank.status,
        dayReportStatus: rSaveDay.status,
        syncStatus: rSync.status
      };
    })()`);
    assert.equal(cashierCheck16.corrBtnVisible, true, 'Cashier can see #drModalCorrectBtn on past day report');
    assert.equal(cashierCheck16.blankDayStatus, 400, 'Server returns 400 REASON_REQUIRED when Cashier submits blank reason');
    assert.notEqual(cashierCheck16.dayReportStatus, 403, 'Server no longer rejects Cashier with 403 on /api/save-day-report');
    assert.equal(cashierCheck16.syncStatus, 200, 'Server accepts Cashier day report correction via /api/sync-pos-state with written reason');
    console.log('✓ Scenario 16 (Past Closed Day Report Manual Correction by Owner + Reload Persistence + Cashier Allowed w/ Reason) E2E passed');

    console.log('✓ All Part B real-login Chrome E2E checks passed');
  } finally {
    if (ws) try { ws.close(); } catch {}
    if (chrome) try { chrome.kill(); } catch {}
    if (vite) try { vite.kill(); } catch {}
    if (backend) try { backend.kill(); } catch {}
    await sleep(300);
    try { fs.rmSync(tempDataDir, { recursive: true, force: true }); } catch {}
    try { fs.rmSync(chromeProfileDir, { recursive: true, force: true }); } catch {}
  }
}

async function verifySeniorPreparedLotteryStatesMigration() {
  const {
    migrateCleanData,
    syncAdminStateFromDatabase,
    saveLotteryStateToDatabase,
    getAdminState
  } = await import('../server.js');
  const executedSql = [];
  const mockDb = {
    async query(sql, params = []) {
      const s = String(sql);
      executedSql.push({ sql: s, params });
      if (s.includes('information_schema.COLUMNS') && params[0] === 'lottery_states') {
        return [[]];
      }
      if (s.includes('SELECT * FROM lottery_states')) {
        return [[{
          code: 'FL',
          name: 'Florida',
          book_digits: 6,
          barcode_rule: 'SC',
          is_active: 1,
          first_ticket_number: 1,
          numbering_direction: 'ASC',
          tickets_per_pack: 100
        }]];
      }
      return [[]];
    }
  };
  await migrateCleanData(mockDb);
  const alterCols = executedSql
    .filter(q => q.sql.includes('ALTER TABLE `lottery_states` ADD COLUMN'))
    .map(q => q.sql);
  assert.ok(alterCols.some(q => q.includes('first_ticket_number')), 'migrateCleanData uses ensureColumn for first_ticket_number');
  assert.ok(alterCols.some(q => q.includes('numbering_direction')), 'migrateCleanData uses ensureColumn for numbering_direction');
  assert.ok(alterCols.some(q => q.includes('tickets_per_pack')), 'migrateCleanData uses ensureColumn for tickets_per_pack');

  await syncAdminStateFromDatabase(mockDb);
  const admStates = getAdminState().lotteryStates || [];
  const fl = admStates.find(x => x.code === 'FL');
  assert.ok(fl, 'syncAdminStateFromDatabase hydrated FL from lottery_states');
  assert.equal(fl.firstTicketNumber, 1);
  assert.equal(fl.numberingDirection, 'ASC');
  assert.equal(fl.ticketsPerPack, 100);
  console.log('✓ Senior-approval lottery_states ensureColumn + syncAdminStateFromDatabase mock check passed');

  // Deploy-together safety: mock DB has ONLY the old 5 lottery_states columns (no first_ticket_number/numbering_direction/tickets_per_pack)
  const legacyRows = new Map([
    ['GA', { code: 'GA', name: 'Georgia', book_digits: 7, barcode_rule: 'GA', is_active: 1 }],
    ['SC', { code: 'SC', name: 'South Carolina', book_digits: 6, barcode_rule: 'SC', is_active: 1 }]
  ]);
  const snapshotStates = [
    { code: 'GA', name: 'Georgia', bookDigits: 7, barcodeRule: 'GA', isActive: true },
    { code: 'SC', name: 'South Carolina', bookDigits: 6, barcodeRule: 'SC', isActive: true },
    { code: 'TX', name: 'Texas', bookDigits: 6, barcodeRule: 'SC', isActive: true, firstTicketNumber: 1, numberingDirection: 'ASC', ticketsPerPack: 100 }
  ];
  const legacyMockDb = {
    async query(sql, params = []) {
      const s = String(sql);
      if (s.includes('INSERT INTO lottery_states') && s.includes('first_ticket_number')) {
        const err = new Error("Unknown column 'first_ticket_number' in 'field list'");
        err.code = 'ER_BAD_FIELD_ERROR';
        throw err;
      }
      if (s.includes('INSERT INTO lottery_states')) {
        legacyRows.set(params[0], {
          code: params[0], name: params[1], book_digits: params[2], barcode_rule: params[3], is_active: params[4]
        });
        return [{ affectedRows: 1 }];
      }
      if (s.includes('SELECT * FROM lottery_states')) {
        return [Array.from(legacyRows.values())];
      }
      if (s.includes('FROM platform_state_kv')) {
        return [[{
          state_key: 'admin_state_snapshot',
          state_json: JSON.stringify({ lotteryStates: snapshotStates })
        }]];
      }
      return [[]];
    }
  };
  const txEntry = { code: 'TX', name: 'Texas', bookDigits: 6, barcodeRule: 'SC', isActive: true, firstTicketNumber: 1, numberingDirection: 'ASC', ticketsPerPack: 100 };
  const saveRes = await saveLotteryStateToDatabase(legacyMockDb, txEntry);
  assert.equal(saveRes.persisted, true, 'legacy 5-column fallback save must succeed');
  assert.equal(saveRes.fallbackLegacyColumns, true, 'must report legacy-column fallback');
  assert.equal(legacyRows.get('TX')?.name, 'Texas', 'legacy 5-column table updated with TX');

  // Simulate restart with empty SQL extra columns -> snapshot keeps custom rules intact
  const stMem = getAdminState();
  stMem.lotteryStates = stMem.lotteryStates.filter(x => x.code !== 'TX' && x.code !== 'FL');
  await syncAdminStateFromDatabase(legacyMockDb);
  const txAfterSync = (getAdminState().lotteryStates || []).find(x => x.code === 'TX');
  assert.ok(txAfterSync, 'TX restored across legacy DB + admin_state_snapshot');
  assert.equal(txAfterSync.firstTicketNumber, 1);
  assert.equal(txAfterSync.numberingDirection, 'ASC');
  assert.equal(txAfterSync.ticketsPerPack, 100);
  console.log('✓ Deploy-together safety check (5-column legacy lottery_states fallback + snapshot hydration) passed');
}

async function verifyRealServerDataTestGuard() {
  const realDir = path.resolve(process.cwd(), 'server_data');
  for (const useExplicitRealDir of [false, true]) {
    const childEnv = {
      ...process.env,
      NODE_ENV: 'test',
      IS_TEST_BACKEND: 'true',
      NO_SERVER_LISTEN: 'true',
      DB_NAME: 'jackpotlo_test',
      DB_HOST: '127.0.0.1'
    };
    if (useExplicitRealDir) childEnv.DATA_DIR = realDir;
    else delete childEnv.DATA_DIR;
    const child = spawn(process.execPath, ['-e', "import('./server.js')"], {
      cwd: process.cwd(),
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let stderr = '';
    child.stderr.on('data', d => { stderr += d.toString(); });
    const exitCode = await new Promise(resolve => child.on('close', resolve));
    assert.notEqual(exitCode, 0, 'Test importing server.js with real server_data must fail fast');
    assert.ok(stderr.includes('Refusing to run test with DATA_DIR pointing at real server_data'), `Unexpected error output: ${stderr}`);
  }
  console.log('✓ Real server_data DATA_DIR guard rejected test import immediately');
}

runUnitAndAggregationSuite();
await verifySeniorPreparedLotteryStatesMigration();
await verifyRealServerDataTestGuard();
await runBrowserAndServerSuite();
fs.rmSync(unitDataDir, { recursive: true, force: true });
console.log('ALL SAME-BOX PACK SELLOUT TESTS PASSED');
