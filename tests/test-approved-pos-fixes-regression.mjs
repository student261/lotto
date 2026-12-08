import assert from 'node:assert/strict';
import {
  getZeroPaddedFullPackNumber,
  recoverSevenDigitPackFromSlot,
  extractAuthoritativePackNumber,
  isStrictPackCollision,
  isPackNumberMatch,
  formatDisplayPackNumber,
  determinePackDirection,
  calculateSlotSoldTickets,
  calculateSlotRemainingTickets,
  loadState,
  getStoreStorageKey
} from '../src/data.js';
import { getInventoryScreenData } from '../src/inventoryData.js';
import { getScreenDayReportData } from '../src/dayReportData.js';

const storageMap = new Map();
globalThis.localStorage = {
  getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
  setItem: (k, v) => storageMap.set(k, String(v)),
  removeItem: (k) => storageMap.delete(k),
  clear: () => storageMap.clear()
};
globalThis.window = { localStorage: globalThis.localStorage };

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`  ✓ PASS: ${name}`);
}

console.log('=== APPROVED POS FIXES REGRESSION (BATCHES A-D) ===');

// Batch A: 7-digit pack identity & strict conflict / legacy handling
test('A1: Preserves complete zero-padded 7-digit GA pack numbers and separates display format', () => {
  assert.strictEqual(getZeroPaddedFullPackNumber('1917-0037510-023'), '0037510');
  assert.strictEqual(getZeroPaddedFullPackNumber('1917-0037511-017'), '0037511');
  assert.strictEqual(getZeroPaddedFullPackNumber('1910-0016624-013'), '0016624');
  assert.strictEqual(getZeroPaddedFullPackNumber('1910-0016625-047'), '0016625');
  assert.strictEqual(formatDisplayPackNumber('0016624'), '001662');
  assert.strictEqual(isPackNumberMatch('0037510', '0037511'), false);
  assert.strictEqual(isPackNumberMatch('0016624', '0016625'), false);
  assert.strictEqual(isStrictPackCollision({ packNumber: '0037510' }, '0037511'), false);
  assert.strictEqual(isStrictPackCollision({ packNumber: '0016624' }, '0016625'), false);
});

test('A2: Incomplete legacy 6-digit record does not block distinct 7-digit pack; SC 6-digit still catches exact duplicate', () => {
  assert.strictEqual(isStrictPackCollision({ packNumber: '001662' }, '0016625'), false);
  assert.strictEqual(isStrictPackCollision({ packNumber: '003751' }, '0037511'), false);
  assert.strictEqual(recoverSevenDigitPackFromSlot({
    packNumber: '001662',
    scannedBarcodes: ['1910-0016624-013']
  }), '0016624');
  assert.strictEqual(isStrictPackCollision({ packNumber: '047212' }, '047212', [], 'SC'), true);
  assert.strictEqual(isStrictPackCollision({ packNumber: '047212' }, '047213', [], 'SC'), false);
  assert.strictEqual(extractAuthoritativePackNumber(null, '1910-0016624-013', ''), '0016624');
});

// Batch B: Single authoritative inventory record & staged visibility
test('B1: Staged IN_STOCK pack (boxNumber set) is hidden from unassigned Safe count without duplicate record', () => {
  const stagedState = {
    storeId: 'store_test',
    inStockInventory: [
      { id: 's1', packNumber: '0016624', gameName: 'Test 1910', price: 10, packSizeNum: 30, status: 'IN_STOCK', boxNumber: 8 },
      { id: 's2', packNumber: '0016625', gameName: 'Test 1910', price: 10, packSizeNum: 30, status: 'IN_STOCK', boxNumber: null }
    ],
    inventory: [
      { packNumber: '0016624', gameName: 'Test 1910', price: 10, packSize: 30, status: 'STORED' }
    ],
    slots: [
      { boxNumber: 8, status: 'ACTIVE', needsActivation: true, packNumber: '0016624', gameName: 'Test 1910', price: 10, packSize: 30, startTicket: 0, currentTicket: 0 }
    ],
    soldOutThisShift: []
  };
  const inv = getInventoryScreenData(stagedState);
  assert.strictEqual(inv.inStockItems.length, 1);
  assert.strictEqual(inv.inStockItems[0].packNumber, '0016625');
  assert.strictEqual(inv.kpis.safePacksCount, 1);
  assert.strictEqual(inv.activeItems.length, 1);
  assert.strictEqual(inv.activeItems[0].status, 'PENDING_ACTIVATION');
});

// Batch C: Verified ASC/DESC math & reload persistence
test('C1: Explicit ASC and DESC ticket calculations match exact lottery rules', () => {
  // ASC 0->24 and 0->29 on packSize 30
  assert.strictEqual(determinePackDirection(30, 0), false);
  assert.strictEqual(calculateSlotSoldTickets({ startTicket: 0, currentTicket: 24, packSize: 30, isCountdown: false }), 24);
  assert.strictEqual(calculateSlotRemainingTickets({ startTicket: 0, currentTicket: 24, packSize: 30, isCountdown: false }), 6);
  assert.strictEqual(calculateSlotSoldTickets({ startTicket: 0, currentTicket: 29, packSize: 30, isCountdown: false }), 29);
  assert.strictEqual(calculateSlotRemainingTickets({ startTicket: 0, currentTicket: 29, packSize: 30, isCountdown: false }), 1);

  // DESC 59->35 and 24->60 SOLD_OUT on packSize 60
  assert.strictEqual(determinePackDirection(60, 59), true);
  assert.strictEqual(calculateSlotSoldTickets({ startTicket: 59, currentTicket: 35, packSize: 60, isCountdown: true }), 24);
  assert.strictEqual(calculateSlotRemainingTickets({ startTicket: 59, currentTicket: 35, packSize: 60, isCountdown: true }), 36);
  assert.strictEqual(calculateSlotSoldTickets({ startTicket: 24, currentTicket: 60, packSize: 60, status: 'SOLD_OUT', isCountdown: true }), 37);
  assert.strictEqual(calculateSlotRemainingTickets({ startTicket: 24, currentTicket: 60, packSize: 60, status: 'SOLD_OUT', isCountdown: true }), 0);
});

test('C2: loadState preserves startTicket=0 and currentTicket=24 sales progress on reload', () => {
  const key = getStoreStorageKey('store_test_reload');
  localStorage.setItem(key, JSON.stringify({
    storeId: 'store_test_reload',
    shiftStatus: 'IN_PROGRESS',
    slots: [
      { boxNumber: 8, status: 'ACTIVE', packNumber: '0037510', price: 10, packSize: 30, startTicket: 0, currentTicket: 24, ticketsSold: 24, isCountdown: false }
    ]
  }));
  const loaded = loadState('store_test_reload');
  const b8 = loaded.slots.find(s => s.boxNumber === 8);
  assert.strictEqual(b8.startTicket, 0);
  assert.strictEqual(b8.currentTicket, 24);
  assert.strictEqual(b8.ticketsSold, 24);
});

// Batch D: Zero-sales SOLD_OUT, unscanned alignment, zero sample fallback
test('D1: Explicit zero-sales SOLD_OUT records preserved with Sold Out (0 sold) label and zero Amigo fallback', () => {
  const emptyRep = getScreenDayReportData(null);
  assert.strictEqual(emptyRep.totalInstantSales, 0);
  assert.strictEqual(emptyRep.storeName, '');

  const rep = getScreenDayReportData({
    storeName: 'My Store',
    cashierName: 'Clerk',
    shiftStatus: 'SHIFT_ENDED',
    slots: [
      { boxNumber: 4, status: 'ACTIVE', packNumber: '0016624', gameName: 'Game 1910', price: 10, packSize: 30, startTicket: 0, currentTicket: 12, ticketsSold: 0, declaredOutThere: true, endShiftResolution: 'CARRY_FORWARD', scannedInEndShift: false }
    ],
    soldOutThisShift: [
      { boxNumber: 10, packNumber: '0037510', gameName: 'Zero Sold Pack', price: 10, packSize: 30, startTicket: 0, closeTicket: 0, ticketsSold: 0, salesAmount: 0, isSoldOut: true }
    ],
    shiftHistory: []
  });
  assert.strictEqual(rep.soldOutCount, 1);
  const soRow = rep.boxes.find(b => b.box === 10 && b.isSoldOut);
  assert.ok(soRow, 'Zero-sales SOLD_OUT row must be present');
  assert.strictEqual(soRow.sold, 0);
  assert.strictEqual(soRow.soldLabel, 'Sold Out (0 sold)');
  const b4Row = rep.boxes.find(b => b.box === 4);
  assert.strictEqual(b4Row.sold, 0);
});

console.log(`\nPASSED: ${passed} / ${passed} tests`);
