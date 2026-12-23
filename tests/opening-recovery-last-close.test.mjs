// Opening a store must not add false sales:
//  - the sold-out recovery compares the open shift with the NEWEST close, whatever order the history is in
//  - books it added by mistake are dropped, a real replaced book is still recovered once
//  - closed shifts are never changed
//  - a close removed on the server does not come back from a device
// Runs the real start-up function out of src/main.js. No server, no network, no store data.
import assert from 'node:assert/strict';
import fs from 'node:fs';

const mem = new Map();
globalThis.sessionStorage ??= { getItem: k => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => { mem.set(k, String(v)); }, removeItem: k => { mem.delete(k); } };
globalThis.window ??= globalThis;
const data = await import('../src/data.js');
const engine = await import('../src/lotteryEngine.js');

const src = fs.readFileSync(new URL('../src/main.js', import.meta.url), 'utf8').split('\r').join('');
const body = src.slice(src.indexOf('function resolveExplicitPackSizeForState('), src.indexOf('\nsanitizeStatePacks(state);'));
const names = [...new Set([...Object.keys(data), ...Object.keys(engine)])].filter(n => n !== 'saveState');
const open = new Function(...names, 'saveState', 'isSamePhysicalPackInStore', `${body}\nreturn sanitizeStatePacks;`)(
  ...names.map(n => data[n] ?? engine[n]), () => { },
  // Same rule the app uses; a legacy number it cannot match is reported as "not the same book"
  (a, b) => Boolean(a && b && a.packNumber === b.packNumber && !a.legacy && !b.legacy)
);

const slot = (boxNumber, packNumber, currentTicket, extra = {}) => ({ boxNumber, packNumber, gameName: 'G', price: 5, packSize: 60, startTicket: currentTicket, currentTicket, status: 'ACTIVE', isCountdown: false, jurisdiction: 'GA', ...extra });
const close = (endedAt, slotsSnapshot, total = 100) => ({ shiftNumber: 1, startedAt: endedAt, endedAt, slotsSnapshot, soldOutSnapshot: [], totalTicketsSold: 20, totalSalesRevenue: total });
const store = (over = {}) => ({
  storeId: 'store_x', lotteryJurisdiction: 'GA', shiftStatus: 'IN_PROGRESS', shiftStartedAt: '2026-12-21T03:00:10.000Z', customGames: [],
  slots: [slot(1, '0000222', 10)], soldOutThisShift: [], inStockInventory: [], partialTakeOuts: [],
  shiftHistory: [close('2026-10-31T23:00:00.000Z', [slot(1, '0000111', 3)]), close('2026-12-21T03:00:00.000Z', [slot(1, '0000222', 10)])],
  ...over
});
const totals = s => s.shiftHistory.map(h => [h.endedAt, h.totalSalesRevenue, h.totalTicketsSold, h.soldOutSnapshot.length]);

for (const order of ['oldest first', 'newest first']) {
  const s = store();
  if (order === 'newest first') s.shiftHistory.reverse();
  const before = totals(s);
  open(s); open(s); open(s);
  assert.equal(s.soldOutThisShift.length, 0, `${order}: a book from an old close must not become a new sale`);
  assert.deepEqual(totals(s), before, `${order}: closed shifts must stay as saved`);
}

// A book that was open at the last close and got replaced is still recovered, once
{
  const s = store({ slots: [slot(1, '0000333', 0)] });
  open(s); open(s);
  assert.deepEqual(s.soldOutThisShift.map(o => [o.packNumber, o.startTicket, o.soldAt]), [['0000222', 10, 'Opening']]);
}

// Same with a legacy number the matcher does not recognise: never repeated, and never "replaced by itself"
{
  const old = slot(1, '0038562', 10, { legacy: true });
  const replaced = store({ slots: [slot(1, '0000333', 0)], shiftHistory: [close('2026-12-21T03:00:00.000Z', [old])] });
  open(replaced); open(replaced); open(replaced);
  assert.equal(replaced.soldOutThisShift.length, 1);
  const still = store({ slots: [{ ...old }], shiftHistory: [close('2026-12-21T03:00:00.000Z', [old])] });
  open(still);
  assert.equal(still.soldOutThisShift.length, 0);
}

// False books already in the open shift are dropped; real sold-out books stay
{
  const real = { boxNumber: 1, packNumber: '0000444', price: 5, packSize: 60, startTicket: 50, closeTicket: 60, ticketsSold: 10, salesAmount: 50, isSoldOut: true, soldAt: '09:20 PM', jurisdiction: 'GA' };
  const falseBook = { ...real, packNumber: '0000111', startTicket: 3, ticketsSold: 57, salesAmount: 285, soldAt: 'Opening' };
  const s = store({ soldOutThisShift: [falseBook, real] });
  open(s);
  assert.deepEqual(s.soldOutThisShift.map(o => o.packNumber), ['0000444']);
  // A finished shift keeps its list: its own close is already the newest one
  const ended = store({ shiftStatus: 'SHIFT_ENDED', soldOutThisShift: [{ ...falseBook }] });
  open(ended);
  assert.equal(ended.soldOutThisShift.length, 1);
}

// A close removed on the server stays removed on a device that still has it
{
  const server = { ...store(), serverRevision: 9, removedShiftEnds: ['2026-10-31T23:00:00.000Z'] };
  server.shiftHistory = [server.shiftHistory[1]];
  const device = { ...store(), serverRevision: 5 };
  assert.deepEqual(data.mergePreservedClientFields(device, server).shiftHistory.map(h => h.endedAt), ['2026-12-21T03:00:00.000Z']);
  assert.deepEqual(data.mergePreservedClientFields(server, device).shiftHistory.map(h => h.endedAt), ['2026-12-21T03:00:00.000Z']);
  assert.equal(data.mergePreservedClientFields(device, { ...server, removedShiftEnds: undefined }).shiftHistory.length, 2, 'nothing else may be dropped');
}

console.log('PASS opening a store adds no false sales and keeps closed shifts');
