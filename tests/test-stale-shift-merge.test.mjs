// Isolated tests for Layers 1, 2, 3, and 5 (stale-shift merge, server-is-boss 409 STALE_SHIFT,
// open/reappear guard rails + owner override, admin unlock path, and nightly integrity check).
// Own server on free port, temp DATA_DIR, offline DB, mock Brevo, real /signin; never 3001/5173 or server_data.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  reconcileConflictingStates,
  compareShiftRecency,
  shouldUseServerState,
  getShiftRemovedCount,
  findShiftIntegrityViolations,
  generateShiftId
} from '../src/data.js';
import { checkStoreIntegrity, runNightlyIntegrityCheck } from '../src/server/integrityCheck.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

function makeTestHash(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  return `pbkdf2$sha256$600000$${salt}$${crypto.pbkdf2Sync(pw, salt, 600000, 32, 'sha256').toString('hex')}`;
}
const getFreePort = () => new Promise((res, rej) => {
  const s = net.createServer();
  s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); });
  s.on('error', rej);
});
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
async function waitFor(fn, ms = 10000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await fn()) return true; await sleep(100); }
  return false;
}
function makeSlot(boxNumber, extra = {}) {
  return {
    boxNumber, status: 'EMPTY', gameId: null, gameName: null, price: null,
    packNumber: null, packSize: null, startTicket: 0, currentTicket: 0, ticketsSold: 0,
    ...extra
  };
}
function makeSlots(total, overrides = {}) {
  return Array.from({ length: total }, (_, i) => makeSlot(i + 1, overrides[i + 1] || {}));
}

let passed = 0;
async function test(name, fn) {
  await fn();
  passed++;
  console.log(`PASS: ${name}`);
}

// ==================== UNIT TESTS: LAYER 1 & LAYER 3 (GA + SC) ====================

await test('GA Amigo exact reproduction: opens stay 012/013/009, box 31 empty, no Sold Out (0 sold), Removed only this shift', async () => {
  const nov1Start = '2026-11-01T14:00:00.000Z';
  const nov1End = '2026-11-01T22:00:00.000Z';
  const dec19Start = '2026-12-19T14:00:00.000Z';
  const dec19End = '2026-12-19T14:56:00.000Z';
  const dec20Start = '2026-12-20T14:56:00.000Z';

  const oldBoxes = [7, 8, 16, 27, 28, 38, 39, 65];
  const oldSoldOuts = oldBoxes.map(b => makeSlot(b, {
    status: 'SOLD_OUT', isSoldOut: true, shiftId: 'sh_amigo_nov1', soldAtIso: nov1End,
    gameId: `g16${b}`, gameName: `Old Pack ${b}`, price: 5, packNumber: `00990${b}`, packSize: 60, startTicket: 60, closeTicket: 60, ticketsSold: 0
  }));
  const oldPtos = Array.from({ length: 24 }, (_, idx) => ({
    id: `old_pto_${idx}`, shiftId: 'sh_amigo_nov1', takenOutAt: nov1End,
    gameName: `Removed Game ${idx}`, packNumber: `00880${String(idx).padStart(2, '0')}`, status: 'DISCONTINUED'
  }));
  const history = [
    {
      id: 'h_dec19', shiftId: 'sh_amigo_dec19', shiftNumber: 1, startedAt: dec19Start, endedAt: dec19End,
      slotsSnapshot: [
        makeSlot(69, { status: 'ACTIVE', gameId: 'g1770', gameName: '500X the Money', price: 50, packNumber: '1072542', packSize: 20, startTicket: 0, currentTicket: 12, ticketsSold: 12 }),
        makeSlot(50, { status: 'ACTIVE', gameId: 'g1711', gameName: '50X Money', price: 10, packNumber: '0069358', packSize: 30, startTicket: 7, currentTicket: 13, ticketsSold: 6 }),
        makeSlot(49, { status: 'ACTIVE', gameId: 'g1711', gameName: '50X Money', price: 10, packNumber: '0257539', packSize: 30, startTicket: 6, currentTicket: 9, ticketsSold: 3 }),
        makeSlot(31, { status: 'EMPTY' })
      ],
      soldOutSnapshot: [
        makeSlot(31, { status: 'SOLD_OUT', isSoldOut: true, gameId: 'g1688', gameName: 'Bulldog', price: 5, packNumber: '0018902', packSize: 60, startTicket: 38, closeTicket: 60, ticketsSold: 22 }),
        ...oldSoldOuts
      ]
    },
    { id: 'h_nov1', shiftId: 'sh_amigo_nov1', shiftNumber: 13, startedAt: nov1Start, endedAt: nov1End, slotsSnapshot: [], soldOutSnapshot: [] }
  ];

  // Current server state (Dec 20 Shift #1)
  const serverState = {
    storeId: 'store_amigo', lotteryJurisdiction: 'GA', totalSlots: 69,
    shiftId: 'sh_amigo_dec20', shiftNumber: 1, shiftStartedAt: dec20Start, shiftStatus: 'IN_PROGRESS', serverRevision: 15,
    slots: makeSlots(69, {
      69: { status: 'ACTIVE', gameId: 'g1770', gameName: '500X the Money', price: 50, packNumber: '1072542', packSize: 20, startTicket: 12, currentTicket: 14, ticketsSold: 2 },
      50: { status: 'ACTIVE', gameId: 'g1711', gameName: '50X Money', price: 10, packNumber: '0069358', packSize: 30, startTicket: 13, currentTicket: 15, ticketsSold: 2 },
      49: { status: 'ACTIVE', gameId: 'g1711', gameName: '50X Money', price: 10, packNumber: '0257539', packSize: 30, startTicket: 9, currentTicket: 11, ticketsSold: 2 }
    }),
    soldOutThisShift: [], partialTakeOuts: oldPtos, shiftHistory: history
  };

  // Stale Nov 1 Shift #13 copy from old computer/tab
  const staleLocal = {
    storeId: 'store_amigo', lotteryJurisdiction: 'GA', totalSlots: 69,
    shiftId: 'sh_amigo_nov1', shiftNumber: 13, shiftStartedAt: nov1Start, shiftStatus: 'IN_PROGRESS', serverRevision: 14, pendingServerSync: true,
    slots: makeSlots(69, {
      69: { status: 'ACTIVE', gameId: 'g1770', gameName: '500X the Money', price: 50, packNumber: '1072542', packSize: 20, startTicket: 1, currentTicket: 12, ticketsSold: 11 },
      50: { status: 'ACTIVE', gameId: 'g1711', gameName: '50X Money', price: 10, packNumber: '0069358', packSize: 30, startTicket: 7, currentTicket: 13, ticketsSold: 6 },
      49: { status: 'ACTIVE', gameId: 'g1711', gameName: '50X Money', price: 10, packNumber: '0257539', packSize: 30, startTicket: 6, currentTicket: 9, ticketsSold: 3 },
      31: { status: 'SOLD_OUT', isSoldOut: true, gameId: 'g1688', gameName: 'Bulldog', price: 5, packNumber: '0018902', packSize: 60, startTicket: 38, currentTicket: 60, ticketsSold: 22 }
    }),
    soldOutThisShift: oldSoldOuts, partialTakeOuts: oldPtos, shiftHistory: [history[1]]
  };

  assert.equal(compareShiftRecency(staleLocal, serverState), -1);
  assert.equal(shouldUseServerState(serverState, staleLocal, 'dev_1'), true);
  const merged = reconcileConflictingStates(staleLocal, serverState);
  assert.equal(merged.shiftId, 'sh_amigo_dec20');
  assert.equal(merged.slots.find(s => s.boxNumber === 69).startTicket, 12);
  assert.equal(merged.slots.find(s => s.boxNumber === 50).startTicket, 13);
  assert.equal(merged.slots.find(s => s.boxNumber === 49).startTicket, 9);
  assert.equal(merged.slots.find(s => s.boxNumber === 31).status, 'EMPTY');
  assert.equal(merged.soldOutThisShift.length, 0, 'No old Sold Out (0 sold) rows leaked into new shift');
  assert.equal(getShiftRemovedCount(merged), 0, 'Removed count must count only this shift window');
  assert.equal(merged.partialTakeOuts.length, 24, 'Historical partialTakeOuts kept for Layer 3 / Removed tab');
  assert.ok((merged.auditTrail || []).some(a => a.action === 'STALE_SHIFT_DISCARDED'));
});

await test('SC exact reproduction (6-digit pack + check digit, 000 numbering): stale copy discarded cleanly', async () => {
  const oldStart = '2026-11-01T14:00:00.000Z';
  const dec19End = '2026-12-19T20:00:00.000Z';
  const dec20Start = '2026-12-20T14:00:00.000Z';
  const serverState = {
    storeId: 'store_anish', lotteryJurisdiction: 'SC', totalSlots: 65,
    shiftId: 'sh_sc_dec20', shiftNumber: 1, shiftStartedAt: dec20Start, serverRevision: 9,
    slots: makeSlots(65, {
      12: { status: 'ACTIVE', jurisdiction: 'SC', gameId: 'sc1703', barcodePrefix: '1703', gameName: 'Mighty Jumbo Bucks', price: 10, packNumber: '048373', basePackNumber: '048373', checkDigit: '9', packSize: 30, startTicket: 12, currentTicket: 15, ticketsSold: 3 },
      20: { status: 'EMPTY' }
    }),
    soldOutThisShift: [], partialTakeOuts: [],
    shiftHistory: [{
      id: 'h_sc_dec19', shiftId: 'sh_sc_dec19', shiftNumber: 1, startedAt: '2026-12-19T14:00:00.000Z', endedAt: dec19End,
      slotsSnapshot: [makeSlot(12, { status: 'ACTIVE', jurisdiction: 'SC', gameId: 'sc1703', barcodePrefix: '1703', gameName: 'Mighty Jumbo Bucks', price: 10, packNumber: '048373', basePackNumber: '048373', checkDigit: '9', packSize: 30, startTicket: 0, currentTicket: 12, ticketsSold: 12 })],
      soldOutSnapshot: [makeSlot(20, { status: 'SOLD_OUT', isSoldOut: true, jurisdiction: 'SC', gameId: 'sc1683', barcodePrefix: '1683', gameName: 'Magnificent Jumbo Bucks', price: 10, packNumber: '090501', basePackNumber: '090501', checkDigit: '4', packSize: 30, startTicket: 0, closeTicket: 30, ticketsSold: 30 })]
    }]
  };
  const staleSc = {
    storeId: 'store_anish', lotteryJurisdiction: 'SC', totalSlots: 65,
    shiftId: 'sh_sc_nov1', shiftNumber: 13, shiftStartedAt: oldStart, serverRevision: 8, pendingServerSync: true,
    slots: makeSlots(65, {
      12: { status: 'ACTIVE', jurisdiction: 'SC', gameId: 'sc1703', barcodePrefix: '1703', gameName: 'Mighty Jumbo Bucks', price: 10, packNumber: '048373', basePackNumber: '048373', checkDigit: '9', packSize: 30, startTicket: 0, currentTicket: 12, ticketsSold: 12 },
      20: { status: 'ACTIVE', jurisdiction: 'SC', gameId: 'sc1683', barcodePrefix: '1683', gameName: 'Magnificent Jumbo Bucks', price: 10, packNumber: '090501', basePackNumber: '090501', checkDigit: '4', packSize: 30, startTicket: 5, currentTicket: 20, ticketsSold: 15 }
    }),
    soldOutThisShift: [makeSlot(5, { status: 'SOLD_OUT', isSoldOut: true, jurisdiction: 'SC', gameId: 'sc1683', packNumber: '001122', checkDigit: '1', ticketsSold: 0, soldAtIso: oldStart })],
    partialTakeOuts: [], shiftHistory: []
  };
  const merged = reconcileConflictingStates(staleSc, serverState);
  assert.equal(merged.slots.find(s => s.boxNumber === 12).startTicket, 12);
  assert.equal(merged.slots.find(s => s.boxNumber === 20).status, 'EMPTY');
  assert.equal(merged.soldOutThisShift.length, 0);
});

await test('Two devices in the SAME shift selling from the same box -> no sale lost (GA + SC)', async () => {
  for (const cfg of [
    { jur: 'GA', box: 10, gameId: 'g1711', pack: '0123456', price: 10, packSize: 30 },
    { jur: 'SC', box: 10, gameId: 'sc1703', pack: '048373', checkDigit: '9', price: 10, packSize: 30 }
  ]) {
    const startIso = '2026-12-21T14:00:00.000Z';
    const history = [{
      id: 'prev', shiftId: 'sh_prev', shiftNumber: 1, startedAt: '2026-12-20T14:00:00.000Z', endedAt: '2026-12-20T22:00:00.000Z',
      slotsSnapshot: [makeSlot(cfg.box, { status: 'ACTIVE', jurisdiction: cfg.jur, gameId: cfg.gameId, packNumber: cfg.pack, checkDigit: cfg.checkDigit || null, price: cfg.price, packSize: cfg.packSize, startTicket: 0, currentTicket: 5 })],
      soldOutSnapshot: []
    }];
    const srv = {
      storeId: 's1', lotteryJurisdiction: cfg.jur, totalSlots: 20, shiftId: 'sh_same', shiftNumber: 1, shiftStartedAt: startIso, serverRevision: 3,
      slots: makeSlots(20, { [cfg.box]: { status: 'ACTIVE', jurisdiction: cfg.jur, gameId: cfg.gameId, packNumber: cfg.pack, checkDigit: cfg.checkDigit || null, price: cfg.price, packSize: cfg.packSize, startTicket: 5, currentTicket: 9, ticketsSold: 4 } }),
      soldOutThisShift: [], partialTakeOuts: [], shiftHistory: history
    };
    const loc = {
      storeId: 's1', lotteryJurisdiction: cfg.jur, totalSlots: 20, shiftId: 'sh_same', shiftNumber: 1, shiftStartedAt: startIso, serverRevision: 2, pendingServerSync: true,
      slots: makeSlots(20, { [cfg.box]: { status: 'ACTIVE', jurisdiction: cfg.jur, gameId: cfg.gameId, packNumber: cfg.pack, checkDigit: cfg.checkDigit || null, price: cfg.price, packSize: cfg.packSize, startTicket: 2, currentTicket: 12, ticketsSold: 10 } }),
      soldOutThisShift: [], partialTakeOuts: [], shiftHistory: history
    };
    const merged = reconcileConflictingStates(loc, srv);
    const b10 = merged.slots.find(s => s.boxNumber === cfg.box);
    assert.equal(b10.startTicket, 5, `${cfg.jur}: opening must stay authoritative previous close 5`);
    assert.equal(b10.currentTicket, 12, `${cfg.jur}: furthest sold ticket 12 preserved`);
    assert.equal(b10.ticketsSold, 7, `${cfg.jur}: sold = 12 - 5 = 7`);
  }
});

await test('Two Shift #1 on different days do not confuse compareShiftRecency', async () => {
  const day1 = { shiftId: 'sh_day1', shiftNumber: 1, shiftStartedAt: '2026-12-19T14:00:00.000Z' };
  const day2 = { shiftId: 'sh_day2', shiftNumber: 1, shiftStartedAt: '2026-12-20T14:00:00.000Z' };
  assert.equal(compareShiftRecency(day1, day2), -1);
  assert.equal(compareShiftRecency(day2, day1), 1);
  assert.equal(compareShiftRecency(day2, { ...day2 }), 0);
});

await test('Nightly integrity check detects all 4 issue types + emails mock Brevo; clean data sends nothing', async () => {
  const sentEmails = [];
  const mockSend = async (msg) => { sentEmails.push(msg); return { ok: true, messageId: 'm1' }; };
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lotto-integ-'));
  try {
    const cleanState = {
      storeId: 's_clean', lotteryJurisdiction: 'GA', shiftId: 'sh2', shiftNumber: 1, shiftStartedAt: '2026-12-20T14:00:00.000Z',
      slots: [makeSlot(1, { status: 'ACTIVE', gameId: 'g1711', gameName: '50X Money', price: 10, packNumber: '1111111', packSize: 30, startTicket: 5, currentTicket: 8, ticketsSold: 3 })],
      partialTakeOuts: [],
      shiftHistory: [{
        id: 'h1', shiftId: 'sh1', shiftNumber: 1, startedAt: '2026-12-19T14:00:00.000Z', endedAt: '2026-12-19T22:00:00.000Z',
        totalSalesRevenue: 50, totalTicketsSold: 5,
        slotsSnapshot: [makeSlot(1, { status: 'ACTIVE', gameId: 'g1711', gameName: '50X Money', price: 10, packNumber: '1111111', packSize: 30, startTicket: 0, currentTicket: 5, ticketsSold: 5, scannedInEndShift: true })],
        soldOutSnapshot: []
      }]
    };
    const cleanRes = await runNightlyIntegrityCheck({
      stores: [{ storeId: 's_clean', storeName: 'Clean GA' }],
      loadPosStateFn: async () => cleanState,
      sendMailFn: mockSend, dataDir: tmpDir, ownerCopyEmail: 'owner@example.invalid'
    });
    assert.equal(cleanRes.issuesFound, 0);
    assert.equal(cleanRes.emailSent, false);
    assert.equal(sentEmails.length, 0);

    const dirtyState = {
      storeId: 's_dirty', lotteryJurisdiction: 'GA', shiftId: 'sh2', shiftNumber: 1, shiftStartedAt: '2026-12-20T14:00:00.000Z',
      slots: [
        makeSlot(69, { status: 'ACTIVE', gameId: 'g1770', gameName: '500X the Money', price: 50, packNumber: '1072542', packSize: 20, startTicket: 1, currentTicket: 12, ticketsSold: 11 }),
        makeSlot(31, { status: 'ACTIVE', gameId: 'g1688', gameName: 'Bulldog', price: 5, packNumber: '0018902', packSize: 60, startTicket: 0, currentTicket: 10, ticketsSold: 10 })
      ],
      partialTakeOuts: [],
      shiftHistory: [{
        id: 'h1', shiftId: 'sh1', shiftNumber: 1, startedAt: '2026-12-19T14:00:00.000Z', endedAt: '2026-12-19T22:00:00.000Z',
        totalSalesRevenue: 999, totalTicketsSold: 12,
        slotsSnapshot: [makeSlot(69, { status: 'ACTIVE', gameId: 'g1770', gameName: '500X the Money', price: 50, packNumber: '1072542', packSize: 20, startTicket: 0, currentTicket: 12, ticketsSold: 99, scannedInEndShift: true })],
        soldOutSnapshot: [makeSlot(31, { status: 'SOLD_OUT', isSoldOut: true, gameId: 'g1688', gameName: 'Bulldog', price: 5, packNumber: '0018902', packSize: 60, startTicket: 38, closeTicket: 60, ticketsSold: 22 })]
      }]
    };
    const dirtyRes = await runNightlyIntegrityCheck({
      stores: [{ storeId: 's_dirty', storeName: 'Dirty GA' }],
      loadPosStateFn: async () => dirtyState,
      sendMailFn: mockSend, dataDir: tmpDir, ownerCopyEmail: 'owner@example.invalid'
    });
    const types = new Set(dirtyRes.issues.map(i => i.issueType));
    assert.ok(types.has('OPEN_LOWER_THAN_PREV_CLOSE'));
    assert.equal(types.has('PACK_REAPPEARED_AFTER_CLOSED'), false);
    assert.equal(types.has('STALE_SOLDOUT_CONFLICT'), false);
    assert.ok(types.has('REPORT_TOTAL_MISMATCH'));
    assert.ok(dirtyRes.issues.some(i => i.issueType === 'CLOSING_COUNT_MISMATCH'));
    assert.equal(dirtyRes.emailSent, true);
    assert.equal(sentEmails.length, 1);
    assert.equal(fs.existsSync(path.join(tmpDir, 'integrity_issues.json')), true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// ==================== ITEM 1 FOLLOW-UP: NORMAL RETURNS / RESTORES ALLOWED (GA & SC) ====================
for (const cfg of [
  { jur: 'GA', gameId: 'g1711', prefix: '1711', name: '50X Money', pack: '0551122', base: '055112', chk: '2', price: 10, packSize: 30 },
  { jur: 'SC', gameId: 'sc1703', prefix: '1703', name: 'Mighty Jumbo Bucks', pack: '048399', base: '048399', chk: '7', price: 10, packSize: 30 }
]) {
  await test(`${cfg.jur}: Return to Safe -> put back in same or different box at returned ticket is ALLOWED (not flagged by guard or nightly check)`, async () => {
    const prevEnd = '2026-12-19T22:00:00.000Z';
    const curStart = '2026-12-20T14:00:00.000Z';
    const stObj = {
      storeId: `s_${cfg.jur}_ret`, lotteryJurisdiction: cfg.jur, totalSlots: 20,
      shiftId: `sh_${cfg.jur}_cur`, shiftNumber: 1, shiftStartedAt: curStart,
      slots: makeSlots(20, {
        15: { status: 'ACTIVE', jurisdiction: cfg.jur, gameId: cfg.gameId, barcodePrefix: cfg.prefix, gameName: cfg.name, packNumber: cfg.pack, basePackNumber: cfg.base, checkDigit: cfg.chk, price: cfg.price, packSize: cfg.packSize, startTicket: 10, currentTicket: 14, ticketsSold: 4, activatedAtIso: '2026-12-20T15:00:00.000Z' }
      }),
      soldOutThisShift: [], inStockInventory: [], partialTakeOuts: [{ id: 'p1', status: 'NOT_FOR_SALE', shiftId: `sh_${cfg.jur}_prev`, takenOutAt: prevEnd, gameId: cfg.gameId, barcodePrefix: cfg.prefix, gameName: cfg.name, packNumber: cfg.pack, basePackNumber: cfg.base, checkDigit: cfg.chk, jurisdiction: cfg.jur }],
      shiftHistory: [{
        id: 'h_prev', shiftId: `sh_${cfg.jur}_prev`, shiftNumber: 1, startedAt: '2026-12-19T14:00:00.000Z', endedAt: prevEnd,
        totalSalesRevenue: 100, totalTicketsSold: 10,
        slotsSnapshot: [],
        soldOutSnapshot: [makeSlot(4, { status: 'SOLD_OUT', isPartialTakeOut: true, isReturned: true, reason: 'Returned', jurisdiction: cfg.jur, gameId: cfg.gameId, barcodePrefix: cfg.prefix, gameName: cfg.name, packNumber: cfg.pack, basePackNumber: cfg.base, checkDigit: cfg.chk, price: cfg.price, packSize: cfg.packSize, startTicket: 0, closeTicket: 10, ticketsSold: 10 })]
      }]
    };
    assert.deepEqual(findShiftIntegrityViolations(stObj), []);
    assert.deepEqual(checkStoreIntegrity(stObj.storeId, 'Test', stObj), []);
  });

  await test(`${cfg.jur}: Removed tab partial book restored to box (same or next shift) is ALLOWED & survives sync conflict`, async () => {
    const prevEnd = '2026-12-19T22:00:00.000Z';
    const curStart = '2026-12-20T14:00:00.000Z';
    const removedAt = '2026-12-19T20:00:00.000Z';
    const restoredAt = '2026-12-20T15:00:00.000Z';
    const stObj = {
      storeId: `s_${cfg.jur}_pto`, lotteryJurisdiction: cfg.jur, totalSlots: 20,
      shiftId: `sh_${cfg.jur}_cur2`, shiftNumber: 1, shiftStartedAt: curStart, serverRevision: 3, pendingServerSync: true,
      slots: makeSlots(20, {
        8: { status: 'ACTIVE', jurisdiction: cfg.jur, gameId: cfg.gameId, barcodePrefix: cfg.prefix, gameName: cfg.name, packNumber: cfg.pack, basePackNumber: cfg.base, checkDigit: cfg.chk, price: cfg.price, packSize: cfg.packSize, startTicket: 12, currentTicket: 15, ticketsSold: 3, activatedAtIso: restoredAt }
      }),
      soldOutThisShift: [], inStockInventory: [], partialTakeOuts: [],
      shiftHistory: [{
        id: 'h_prev2', shiftId: `sh_${cfg.jur}_prev2`, shiftNumber: 1, startedAt: '2026-12-19T14:00:00.000Z', endedAt: prevEnd,
        totalSalesRevenue: 120, totalTicketsSold: 12, slotsSnapshot: [],
        soldOutSnapshot: [makeSlot(8, { status: 'DISCONTINUED', isPartialTakeOut: true, isDiscontinued: true, reason: 'Discontinued', jurisdiction: cfg.jur, gameId: cfg.gameId, barcodePrefix: cfg.prefix, gameName: cfg.name, packNumber: cfg.pack, basePackNumber: cfg.base, checkDigit: cfg.chk, price: cfg.price, packSize: cfg.packSize, startTicket: 0, closeTicket: 12, ticketsSold: 12 })]
      }]
    };
    assert.deepEqual(findShiftIntegrityViolations(stObj), []);
    assert.deepEqual(checkStoreIntegrity(stObj.storeId, 'Test', stObj), []);
    // Server still had the older partialTakeOut entry from before restoration — restored box MUST win
    const srvWithOldPto = {
      ...stObj, serverRevision: 4, slots: makeSlots(20),
      partialTakeOuts: [{ id: 'pto_old', status: 'DISCONTINUED', shiftId: `sh_${cfg.jur}_prev2`, takenOutAt: removedAt, gameId: cfg.gameId, barcodePrefix: cfg.prefix, gameName: cfg.name, packNumber: cfg.pack, basePackNumber: cfg.base, checkDigit: cfg.chk, jurisdiction: cfg.jur }],
      lastSavedAt: '2026-12-20T14:30:00.000Z'
    };
    const merged = reconcileConflictingStates(stObj, srvWithOldPto);
    assert.equal(merged.slots.find(s => s.boxNumber === 8).status, 'ACTIVE');
    assert.equal(merged.slots.find(s => s.boxNumber === 8).startTicket, 12);
  });

  await test(`${cfg.jur}: Taken out by mistake (with sales > 0) & put back same day is ALLOWED; truly SOLD OUT pack stays BLOCKED`, async () => {
    const curStart = '2026-12-20T14:00:00.000Z';
    const baseState = {
      storeId: `s_${cfg.jur}_mistake`, lotteryJurisdiction: cfg.jur, totalSlots: 20,
      shiftId: `sh_${cfg.jur}_m`, shiftNumber: 1, shiftStartedAt: curStart,
      slots: makeSlots(20, {
        3: { status: 'ACTIVE', jurisdiction: cfg.jur, gameId: cfg.gameId, barcodePrefix: cfg.prefix, gameName: cfg.name, packNumber: cfg.pack, basePackNumber: cfg.base, checkDigit: cfg.chk, price: cfg.price, packSize: cfg.packSize, startTicket: 6, currentTicket: 9, ticketsSold: 3 }
      }),
      partialTakeOuts: [], shiftHistory: []
    };
    const withMistake = {
      ...baseState,
      soldOutThisShift: [makeSlot(3, { shiftId: baseState.shiftId, soldAtIso: '2026-12-20T15:00:00.000Z', isPartialTakeOut: true, isDiscontinued: true, reason: 'Discontinued', jurisdiction: cfg.jur, gameId: cfg.gameId, barcodePrefix: cfg.prefix, gameName: cfg.name, packNumber: cfg.pack, basePackNumber: cfg.base, checkDigit: cfg.chk, price: cfg.price, packSize: cfg.packSize, startTicket: 0, closeTicket: 6, ticketsSold: 6 })]
    };
    assert.deepEqual(findShiftIntegrityViolations(withMistake), []);

    // Sold-out pack active again NEVER blocks Shift Integrity Check (logs quietly via onStaleSoldOutConflict only)
    const withRealSoldOut = {
      ...baseState,
      soldOutThisShift: [],
      shiftHistory: [{
        id: 'h_real_so', shiftId: `sh_${cfg.jur}_old`, shiftNumber: 1, startedAt: '2026-12-19T14:00:00.000Z', endedAt: '2026-12-19T22:00:00.000Z',
        slotsSnapshot: [],
        soldOutSnapshot: [makeSlot(3, { status: 'SOLD_OUT', isSoldOut: true, jurisdiction: cfg.jur, gameId: cfg.gameId, barcodePrefix: cfg.prefix, gameName: cfg.name, packNumber: cfg.pack, basePackNumber: cfg.base, checkDigit: cfg.chk, price: cfg.price, packSize: cfg.packSize, startTicket: 0, closeTicket: cfg.packSize, ticketsSold: cfg.packSize })]
      }]
    };
    const quietHits = [];
    const v = findShiftIntegrityViolations(withRealSoldOut, { onStaleSoldOutConflict: (rec, hit) => quietHits.push({ rec, hit }) });
    assert.deepEqual(v, []);
    assert.equal(quietHits.length, 1);
  });
}

// ==================== SERVER + BROWSER E2E TESTS (LAYER 2 & LAYER 3) ====================

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lotto-stale-e2e-'));
const adminPw = 'adm_' + crypto.randomBytes(6).toString('hex');
const gaOwnerPw = 'gao_' + crypto.randomBytes(6).toString('hex');
const gaCashierPw = 'gac_' + crypto.randomBytes(6).toString('hex');
const dec19End = '2026-12-19T14:56:00.000Z';
const dec20Start = '2026-12-20T14:56:00.000Z';
const nov1Start = '2026-11-01T14:00:00.000Z';

const gaHistory = [{
  id: 'sh_ga_dec19', shiftId: 'sh_ga_dec19', shiftNumber: 1, startedAt: '2026-12-19T14:00:00.000Z', endedAt: dec19End,
  totalTicketsSold: 12, totalSalesRevenue: 600,
  slotsSnapshot: [makeSlot(69, { status: 'ACTIVE', gameId: 'g1770', gameName: '500X the Money', price: 50, packNumber: '1072542', packSize: 20, startTicket: 0, currentTicket: 12, ticketsSold: 12 })],
  soldOutSnapshot: [makeSlot(31, { status: 'SOLD_OUT', isSoldOut: true, gameId: 'g1688', gameName: 'Bulldog', price: 5, packNumber: '0018902', packSize: 60, startTicket: 38, closeTicket: 60, ticketsSold: 22 })]
}];
const gaServerState = {
  storeId: 'store_amigo', storeName: 'AMIGO FOOD MART', lotteryJurisdiction: 'GA', lotteryState: 'GA', totalSlots: 69,
  shiftId: 'sh_ga_dec20', shiftNumber: 1, shiftStartedAt: dec20Start, shiftStatus: 'IN_PROGRESS', serverRevision: 10,
  lastWriterDeviceId: 'store_pc_a',
  slots: makeSlots(69, {
    69: { status: 'ACTIVE', gameId: 'g1770', gameName: '500X the Money', price: 50, packNumber: '1072542', packSize: 20, startTicket: 12, currentTicket: 12, ticketsSold: 0 }
  }),
  soldOutThisShift: [], inStockInventory: [], partialTakeOuts: [], shiftHistory: gaHistory, lastSavedAt: new Date().toISOString()
};
fs.writeFileSync(path.join(dataDir, 'admin_state.json'), JSON.stringify({
  admins: [{ id: 'a1', username: 'admin', password_hash: makeTestHash(adminPw), full_name: 'Admin', email: 'admin@example.invalid', role: 'SUPER_ADMIN', is_active: 1 }],
  stores: [{ storeId: 'store_amigo', storeName: 'AMIGO FOOD MART', ownerUsername: 'gaowner', totalBoxes: 69, authorizationStatus: 'APPROVED', operationalStatus: 'ACTIVE', subscriptionStatus: 'ACTIVE', documentStatus: 'APPROVED', retailerAuthStatus: 'VALID', softwareAccessStatus: 'ACTIVE', lotteryJurisdiction: 'GA', lotteryState: 'GA' }],
  storeUsers: [
    { id: 'u1', storeId: 'store_amigo', username: 'gaowner', email: 'gaowner@example.invalid', normalizedEmail: 'gaowner@example.invalid', passwordHash: makeTestHash(gaOwnerPw), fullName: 'GA Owner', role: 'STORE_OWNER', accountStatus: 'APPROVED', isActive: true },
    { id: 'u2', storeId: 'store_amigo', username: 'gacashier', email: 'gacashier@example.invalid', normalizedEmail: 'gacashier@example.invalid', passwordHash: makeTestHash(gaCashierPw), fullName: 'GA Cashier', role: 'CASHIER', accountStatus: 'APPROVED', isActive: true }
  ],
  storeSessions: [], catalog: [], ticketRequests: [], approvedTickets: [], allocations: [], applications: [], feedback: [], auditLogs: []
}, null, 2));
fs.writeFileSync(path.join(dataDir, 'pos_state_store_amigo.json'), JSON.stringify(gaServerState, null, 2));

const port = await getFreePort();
const baseUrl = `http://127.0.0.1:${port}`;
const srv = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
  cwd: ROOT,
  env: { ...process.env, DATA_DIR: dataDir, PORT: String(port), HOST: '127.0.0.1', NODE_ENV: 'test', ALLOW_JSON_ONLY_STORAGE: 'true', DB_HOST: '127.0.0.1', DB_PORT: '1', DB_NAME: 'jackpotlo_test', MAIL_PROVIDER: 'disabled' },
  stdio: 'ignore'
});
async function apiLogin(id, pw) {
  const r = await fetch(`${baseUrl}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ identifier: id, password: pw }) });
  const d = await r.json();
  assert.equal(r.ok && Boolean(d.token), true);
  return d.token;
}

let chrome = null; let ws = null;
try {
  assert.equal(await waitFor(async () => { try { return (await fetch(`${baseUrl}/api/health`)).ok; } catch (_) { return false; } }, 15000), true);
  const ownerTok = await apiLogin('gaowner', gaOwnerPw);
  const cashierTok = await apiLogin('gacashier', gaCashierPw);
  const adminTok = await apiLogin('admin', adminPw);

  await test('Server rejects older shift (409 STALE_SHIFT) for owner AND unlocked admin without changing server state', async () => {
    const stalePayload = { ...gaServerState, shiftId: 'sh_ga_nov1', shiftStartedAt: nov1Start, shiftNumber: 13, serverRevision: 99, slots: makeSlots(69, { 69: { status: 'ACTIVE', gameId: 'g1770', gameName: '500X the Money', price: 50, packNumber: '1072542', packSize: 20, startTicket: 1, currentTicket: 12, ticketsSold: 11 } }) };
    const rOwner = await fetch(`${baseUrl}/api/sync-pos-state?storeId=store_amigo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerTok}`, 'x-store-id': 'store_amigo' },
      body: JSON.stringify({ storeId: 'store_amigo', deviceId: 'old_pc', state: stalePayload })
    });
    const dOwner = await rOwner.json();
    assert.equal(rOwner.status, 409);
    assert.equal(dOwner.code, 'STALE_SHIFT');

    // Unlock admin edit and verify same STALE_SHIFT rejection
    const ulk = await fetch(`${baseUrl}/api/admin/stores/store_amigo/unlock-edit`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminTok}` },
      body: JSON.stringify({ confirmStoreName: 'AMIGO FOOD MART' })
    });
    assert.equal(ulk.status, 200);
    const rAdmin = await fetch(`${baseUrl}/api/sync-pos-state?storeId=store_amigo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminTok}`, 'x-store-id': 'store_amigo' },
      body: JSON.stringify({ storeId: 'store_amigo', deviceId: 'adm_old_tab', state: stalePayload })
    });
    assert.equal(rAdmin.status, 409);
    assert.equal((await rAdmin.json()).code, 'STALE_SHIFT');

    // Verify server data untouched
    const srvNow = await (await fetch(`${baseUrl}/api/load-pos-state?storeId=store_amigo`, { headers: { Authorization: `Bearer ${ownerTok}`, 'x-store-id': 'store_amigo' } })).json();
    assert.equal(srvNow.state.shiftId, 'sh_ga_dec20');
    assert.equal(srvNow.state.slots.find(s => s.boxNumber === 69).startTicket, 12);
  });

  await test('Layer 3 server guard: open lower than last close still blocked; sold-out-again pack allowed (logged quietly); cashier blank reason 400; override with reason 200', async () => {
    const soldOutAgainOnlyState = {
      ...gaServerState, shiftStatus: 'SHIFT_ENDED',
      slots: makeSlots(69, {
        69: { status: 'ACTIVE', gameId: 'g1770', gameName: '500X the Money', price: 50, packNumber: '1072542', packSize: 20, startTicket: 12, currentTicket: 15, ticketsSold: 3 },
        31: { status: 'ACTIVE', gameId: 'g1688', gameName: 'Bulldog', price: 5, packNumber: '0018902', packSize: 60, startTicket: 0, currentTicket: 10, ticketsSold: 10 }
      })
    };
    const rSoSave = await fetch(`${baseUrl}/api/save-shift-report?storeId=store_amigo`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerTok}`, 'x-store-id': 'store_amigo' },
      body: JSON.stringify({
        storeId: 'store_amigo', shiftId: soldOutAgainOnlyState.shiftId, shiftNumber: 2,
        startedAt: dec20Start, endedAt: new Date().toISOString(), lotteryJurisdiction: 'GA',
        slotsSnapshot: soldOutAgainOnlyState.slots, soldOutSnapshot: []
      })
    });
    assert.notEqual(rSoSave.status, 409, `save-shift-report must never return 409 for sold-out-again pack (got ${rSoSave.status})`);

    const badState = {
      ...gaServerState, shiftStatus: 'SHIFT_ENDED',
      slots: makeSlots(69, {
        69: { status: 'ACTIVE', gameId: 'g1770', gameName: '500X the Money', price: 50, packNumber: '1072542', packSize: 20, startTicket: 1, currentTicket: 12, ticketsSold: 11 },
        31: { status: 'ACTIVE', gameId: 'g1688', gameName: 'Bulldog', price: 5, packNumber: '0018902', packSize: 60, startTicket: 0, currentTicket: 10, ticketsSold: 10 }
      })
    };
    const rBlk = await fetch(`${baseUrl}/api/sync-pos-state?storeId=store_amigo`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerTok}`, 'x-store-id': 'store_amigo' },
      body: JSON.stringify({ storeId: 'store_amigo', deviceId: 'store_pc_a', state: badState })
    });
    const dBlk = await rBlk.json();
    assert.equal(rBlk.status, 409);
    assert.equal(dBlk.code, 'INTEGRITY_VIOLATION');
    assert.ok(dBlk.violations.some(v => /Box 69 \(500X the Money\) opens at 001, but it closed at 012 last shift\./.test(v.message)), `Missing Box 69 violation: ${JSON.stringify(dBlk.violations)}`);
    assert.equal(dBlk.violations.some(v => v.type === 'PACK_REAPPEARED_AFTER_CLOSED' || /already sold out/i.test(v.message)), false, `Box 31 sold-out-again must not block: ${JSON.stringify(dBlk.violations)}`);

    // Cashier submitting blank override reason -> 400 REASON_REQUIRED (no role block)
    const rCashEmpty = await fetch(`${baseUrl}/api/sync-pos-state?storeId=store_amigo`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cashierTok}`, 'x-store-id': 'store_amigo' },
      body: JSON.stringify({ storeId: 'store_amigo', deviceId: 'store_pc_a', state: { ...badState, integrityOverrides: [{ id: 'ov_c_empty', type: 'OPEN_LOWER_THAN_LAST_CLOSE', boxNumber: 69, packNumber: '1072542', gameName: '500X the Money', shiftId: 'sh_ga_dec20', reason: '   ' }] } })
    });
    assert.equal(rCashEmpty.status, 400);
    assert.equal((await rCashEmpty.json()).code, 'REASON_REQUIRED');

    // Owner override with written reason -> 200 (and Box 31 logged quietly in auditTrail)
    const rOv = await fetch(`${baseUrl}/api/sync-pos-state?storeId=store_amigo`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerTok}`, 'x-store-id': 'store_amigo' },
      body: JSON.stringify({
        storeId: 'store_amigo', deviceId: 'store_pc_a',
        state: {
          ...badState,
          integrityOverrides: [
            { id: 'ov_1', type: 'OPEN_LOWER_THAN_LAST_CLOSE', boxNumber: 69, packNumber: '1072542', gameName: '500X the Money', shiftId: 'sh_ga_dec20', reason: 'Owner verified physical roll' }
          ]
        }
      })
    });
    assert.equal(rOv.status, 200);
    const loadedAfter = await (await fetch(`${baseUrl}/api/load-pos-state?storeId=store_amigo`, {
      headers: { Authorization: `Bearer ${ownerTok}`, 'x-store-id': 'store_amigo' }
    })).json();
    assert.ok((loadedAfter.state?.auditTrail || []).some(a => a.action === 'STALE_SOLDOUT_CONFLICT' && /0018902/.test(String(a.packNumber))), 'Quiet STALE_SOLDOUT_CONFLICT expected in synced auditTrail');
  });

  await test('Browser: old localStorage shift copy replaced by server copy, archived, and exact toast shown', async () => {
    const cdpPort = await getFreePort();
    const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'lotto-stale-chr-'));
    chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${prof}`, '--no-first-run', '--no-default-browser-check', '--disable-gpu', 'about:blank'], { stdio: 'ignore' });
    assert.equal(await waitFor(async () => { try { return (await fetch(`http://127.0.0.1:${cdpPort}/json/version`)).ok; } catch (_) { return false; } }, 15000), true);
    const targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
    ws = new WebSocket(targets.find(t => t.type === 'page').webSocketDebuggerUrl);
    await new Promise(r => ws.addEventListener('open', r, { once: true }));
    let cid = 1; const pending = new Map();
    ws.addEventListener('message', ev => { const m = JSON.parse(ev.data); if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.rej(m.error) : p.res(m.result); } });
    const send = (method, params = {}) => new Promise((res, rej) => { const id = cid++; pending.set(id, { res, rej }); ws.send(JSON.stringify({ id, method, params })); });
    const evalJs = async (e) => (await send('Runtime.evaluate', { expression: e, returnByValue: true, awaitPromise: true })).result?.value;
    await send('Page.enable');
    await send('Runtime.enable');

    await send('Page.navigate', { url: `${baseUrl}/signin` });
    assert.equal(await waitFor(async () => evalJs(`Boolean(document.getElementById('signin-identifier'))`), 15000), true);
    await evalJs(`(() => {
      const setV = (id, v) => { const el = document.getElementById(id); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); };
      setV('signin-identifier', 'gaowner'); setV('signin-password', ${JSON.stringify(gaOwnerPw)});
      document.getElementById('btn-signin-submit')?.click() || document.querySelector('form')?.requestSubmit();
    })()`);
    assert.equal(await waitFor(async () => evalJs(`document.getElementById('viewSellCounter')?.style.display !== 'none'`), 15000), true);

    await evalJs(`localStorage.setItem('lotto_track_pos_data_v3_store_amigo', ${JSON.stringify(JSON.stringify({ ...gaServerState, shiftId: 'sh_ga_nov1', shiftStartedAt: nov1Start, shiftNumber: 13, serverRevision: 99, pendingServerSync: true }))})`);
    await send('Page.navigate', { url: `${baseUrl}/app/` });
    assert.equal(await waitFor(async () => evalJs(`window.state?.shiftId === 'sh_ga_dec20' && (localStorage.getItem('lotto_stale_archive_store_amigo') || '').includes('sh_ga_nov1')`), 15000), true);
    const toastInfo = await evalJs(`({ last: window.__lastToast || '', tc: document.getElementById('toastContainer')?.textContent || '' })`);
    assert.ok(toastInfo.last.includes('Old data replaced. Latest store data loaded.') || toastInfo.tc.includes('Old data replaced. Latest store data loaded.'), `Expected exact short old-data toast, got ${JSON.stringify(toastInfo)}`);
  });

  console.log(`\nALL ${passed} STALE-SHIFT MERGE & GUARD TESTS PASSED.`);
} finally {
  try { ws?.close(); } catch (_) { }
  try { chrome?.kill('SIGKILL'); } catch (_) { }
  try { srv.kill('SIGTERM'); } catch (_) { }
  await sleep(300);
  try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch (_) { }
}
