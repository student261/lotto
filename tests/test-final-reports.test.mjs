// ============================================================================
// FINAL LIST (31 Dec 2026), reports and numbers: day corrections with two shifts, "Not in box" lines,
// empty box count, game names that start with a "$" prize (GA, SC and OH).
// ============================================================================
import assert from 'node:assert/strict';
import { applyCorrectionsToShiftRows, applyManualReportCorrection, getCorrectionsForShift, getScreenDayReportData } from '../src/dayReportData.js';
import { getHistoryScreenData } from '../src/historyData.js';
import { cleanGameTitle, gameNameKey, reconcileConflictingStates, SAMPLE_GAMES } from '../src/data.js';
import { SCEL_GAMES } from '../src/scel.js';
import { buildSyncBase } from '../src/syncBase.js';

let passed = 0;
let failed = 0;
const test = (name, fn) => { try { fn(); passed++; console.log(`  PASS: ${name}`); } catch (e) { failed++; console.log(`  FAIL: ${name}\n        ${String(e.message).slice(0, 500)}`); } };
const OWNER = { role: 'STORE_OWNER', username: 'owner', name: 'Owner' };
const day = (back, h, m = 0) => { const d = new Date(); d.setDate(d.getDate() - back); d.setHours(h, m, 0, 0); return d.toISOString(); };
const us = (back) => new Date(day(back, 12)).toLocaleDateString('en-US', { month: '2-digit', day: '2-digit', year: 'numeric' });
const RealDate = Date;
const at = (iso, fn) => {
  const t = new RealDate(iso).getTime();
  globalThis.Date = class extends RealDate { constructor(...a) { if (a.length) super(...a); else super(t); } static now() { return t; } };
  try { return fn(); } finally { globalThis.Date = RealDate; }
};
const BOOKS = {
  GA: { jurisdiction: 'GA', packNumber: '0038562', barcodePrefix: '1828', gameName: 'Xtreme Bucks', price: 2, packSize: 50 },
  SC: { jurisdiction: 'SC', packNumber: '210005', barcodePrefix: '1703', gameName: 'MAGNIFICENT JUMBO BUCKS', price: 10, packSize: 30 },
  OH: { jurisdiction: 'OH', packNumber: '0157745', barcodePrefix: '1108', gameName: 'Holiday Lucky Times 10', price: 10, packSize: 50, isCountdown: false }
};
const slotOf = (st, open, close, extra = {}) => ({ boxNumber: 2, status: 'ACTIVE', ...BOOKS[st], startTicket: open, currentTicket: close, ticketsSold: Math.max(0, close - open), scannedInEndShift: true, ...extra });
const shiftOf = (st, n, from, to, open, close, extra = {}) => ({
  shiftNumber: n, cashier: 'c', startedAt: from, endedAt: to, totalTicketsSold: close - open, totalSalesRevenue: (close - open) * BOOKS[st].price,
  slotsSnapshot: [slotOf(st, open, close)], soldOutSnapshot: [], lotteryJurisdiction: st, ...extra
});
const stateOf = (st, o) => ({
  storeId: `store_${st.toLowerCase()}`, storesList: [{ id: `store_${st.toLowerCase()}`, storeId: `store_${st.toLowerCase()}`, jurisdiction: st }],
  lotteryJurisdiction: st, totalSlots: 3, settings: { operationMode: 'SHIFTS' }, cashierName: 'c', slots: [], soldOutThisShift: [], shiftHistory: [], inStockInventory: [],
  shiftNumber: 9, shiftStatus: 'IN_PROGRESS', ...o
});
const report = (state, date = null) => getScreenDayReportData(state, { showEmptyBoxes: false, targetDate: date });
const row = (state, date = null) => report(state, date).boxes.find(b => Number(b.box) === 2);
const correct = (state, field, value, date = null, line = { box: 2 }) => {
  const r = applyManualReportCorrection(state, { ...line, packNumber: line.packNumber || BOOKS[state.lotteryJurisdiction].packNumber, field, value, reason: 'count mistake', targetDate: date }, OWNER);
  assert.equal(r.success, true, JSON.stringify(r)); return r.correction;
};
const live = (state) => ({ startedAt: state.shiftStartedAt, endedAt: state.shiftEndedAt });
const reportsTotal = (s) => getHistoryScreenData(s).shifts.reduce((a, x) => a + x.tickets, 0);

for (const st of ['GA', 'SC', 'OH']) {
  const p = BOOKS[st].price;
  test(`${st} day correction with two shifts (second closed): the second shift gets only its own part`, () => at(day(0, 23), () => {
    const s = stateOf(st, { shiftHistory: [shiftOf(st, 1, day(0, 8), day(0, 12), 5, 15)], slots: [slotOf(st, 15, 20)], shiftNumber: 2, shiftStatus: 'SHIFT_ENDED', shiftStartedAt: day(0, 13), shiftEndedAt: day(0, 20) });
    assert.equal(row(s).sold, 15);
    at(day(0, 21), () => correct(s, 'sold', 16));
    assert.deepEqual([row(s).sold, row(s).total], [16, 16 * p], 'Day Report');
    assert.equal(getHistoryScreenData(s).shifts[0].tickets, 6, 'second shift');
    assert.equal(reportsTotal(s), 16, 'Reports total = Day Report');
    const [c] = getCorrectionsForShift(s, live(s));
    assert.deepEqual([c.newSold, c.newAmount, c.newOpen, c.original.sold], [6, 6 * p, 15, 5]);
    // The next shift starts: the saved line of shift 2 has its own part
    const saved = shiftOf(st, 2, day(0, 13), day(0, 20), 15, 20, { totalTicketsSold: 6, totalSalesRevenue: 6 * p });
    Object.assign(s, { shiftHistory: [...s.shiftHistory, saved], slots: [slotOf(st, 20, 22)], shiftNumber: 3, shiftStatus: 'SHIFT_ENDED', shiftStartedAt: day(0, 21, 30), shiftEndedAt: day(0, 22) });
    assert.deepEqual([row(s).sold, reportsTotal(s)], [18, 18], 'with shift 3');
  }));
  test(`${st} day correction while the second shift is running and sold nothing yet: it belongs to the closed shift`, () => at(day(0, 23), () => {
    const s = stateOf(st, { shiftHistory: [shiftOf(st, 1, day(0, 8), day(0, 12), 5, 15)], slots: [slotOf(st, 15, 15, { scannedInEndShift: false })], shiftNumber: 2, shiftStartedAt: day(0, 13) });
    at(day(0, 14), () => correct(s, 'sold', 11));
    assert.equal(row(s).sold, 11);
    assert.equal(getCorrectionsForShift(s, live(s)).length, 0, 'not for the running shift');
    Object.assign(s, { slots: [slotOf(st, 15, 19)], shiftStatus: 'SHIFT_ENDED', shiftEndedAt: day(0, 20) });
    assert.equal(getHistoryScreenData(s).shifts[0].tickets, 4, 'the running shift keeps its real number');
    assert.equal(row(s).sold, 15, 'Day Report = corrected number + later sales');
  }));
  test(`${st} old saved corrections and one-shift days stay as they were`, () => at(day(0, 23), () => {
    const s = stateOf(st, { slots: [slotOf(st, 5, 8)], shiftNumber: 1, shiftStatus: 'SHIFT_ENDED', shiftStartedAt: day(0, 8), shiftEndedAt: day(0, 12) });
    const c = at(day(0, 12, 30), () => correct(s, 'sold', 6));
    assert.deepEqual(['ownerShiftStart', 'earlierSold', 'ownerShiftOpen', 'isFullBookSale'].filter(k => k in c), []);
    assert.equal(getCorrectionsForShift(s, live(s))[0], s.dayReportCorrections[0]);
  }));
  test(`${st} a shift of an earlier day is never part of today's correction`, () => at(day(0, 23), () => {
    const s = stateOf(st, { shiftHistory: [shiftOf(st, 1, day(1, 8), day(1, 12), 5, 15)], slots: [slotOf(st, 15, 20)], shiftNumber: 2, shiftStatus: 'SHIFT_ENDED', shiftStartedAt: day(0, 13), shiftEndedAt: day(0, 20) });
    const c = at(day(0, 21), () => correct(s, 'sold', 7));
    assert.equal('earlierSold' in c, false);
    assert.deepEqual([row(s).sold, getHistoryScreenData(s).shifts[0].tickets], [7, 7]);
  }));
  test(`${st} past day with two shifts: only the last shift is corrected, by its own part`, () => at(day(0, 23), () => {
    const h = [shiftOf(st, 1, day(1, 8), day(1, 12), 5, 15), shiftOf(st, 2, day(1, 13), day(1, 20), 15, 20)];
    const s = stateOf(st, { shiftHistory: h, slots: [slotOf(st, 20, 20, { scannedInEndShift: false })], shiftNumber: 3, shiftStartedAt: day(0, 8) });
    at(day(0, 9), () => correct(s, 'sold', 16, us(1)));
    assert.equal(row(s, us(1)).sold, 16);
    assert.deepEqual([getCorrectionsForShift(s, h[0]).length, getCorrectionsForShift(s, h[1])[0].newSold, getCorrectionsForShift(s, live(s)).length], [0, 6, 0]);
  }));
  test(`${st} a "Not in box" line can be corrected (today, past day, and in Reports > View)`, () => at(day(0, 23), () => {
    const size = BOOKS[st].packSize;
    const first = st === 'OH' ? 0 : 1;
    const pack = `${BOOKS[st].packNumber.slice(0, -1)}9`;
    const fbs = { ...BOOKS[st], id: 'fbs1', packNumber: pack, boxNumber: null, isFullBookSale: true, isSoldOut: true, status: 'SOLD_OUT', startTicket: first, closeTicket: size, currentTicket: size, ticketsSold: size, salesAmount: size * p };
    for (const back of [0, 1]) {
      const h = shiftOf(st, 1, day(back, 8), day(back, 12), 5, 8, { soldOutSnapshot: [fbs], totalTicketsSold: 3 + size, totalSalesRevenue: (3 + size) * p });
      const s = back ? stateOf(st, { shiftHistory: [h], slots: [slotOf(st, 8, 8, { scannedInEndShift: false })], shiftStartedAt: day(0, 8) })
        : stateOf(st, { slots: h.slotsSnapshot, soldOutThisShift: [fbs], shiftStatus: 'SHIFT_ENDED', shiftStartedAt: day(0, 8), shiftEndedAt: day(0, 12) });
      const date = back ? us(1) : null;
      const line = () => report(s, date).boxes.find(b => b.isFullBookSale);
      assert.equal(line().sold, size);
      at(day(0, 13), () => correct(s, 'sold', size - 10, date, { box: '—', packNumber: pack }));
      assert.deepEqual([line().sold, line().total, line().isCorrected], [size - 10, (size - 10) * p, true]);
      assert.equal(row(s, date).sold, 3, 'the box line is not touched');
      const saved = JSON.parse(JSON.stringify(s));
      assert.equal(report(saved, date).boxes.find(b => b.isFullBookSale).sold, size - 10, 'after a reload');
      const shift = back ? h : live(s);
      assert.equal(applyCorrectionsToShiftRows([{ boxNumber: '—', isFullBookSale: true, packNumber: pack, sold: size, amount: size * p }], s, null, shift)[0].sold, size - 10, 'View');
      at(day(0, 13, 5), () => correct(s, 'sold', size - 5, date, { box: '—', packNumber: pack }));
      assert.deepEqual([s.dayReportCorrections.length, line().sold], [1, size - 5]);
    }
  }));
}

test('a "$" prize stays in the game name, a ticket price in front is taken away', () => {
  for (const n of ['$200 LOADED', '$1,000,000 TRIPLE MATCH', '$500 JINGLE JUMBO BUCKS', '$100 $200 OR $300', '$3,000 FESTIVE FRENZY']) assert.equal(cleanGameTitle(n), n);
  for (const [n, want] of [['$1 $1 5X MONEY......', '5X MONEY'], ['$5 JACKPOTS GALORE', 'JACKPOTS GALORE'], ['$$ 10X CASH', '10X CASH'], ['$', ''], ['CASH $500,000', 'CASH $500,000']]) assert.equal(cleanGameTitle(n), want);
  for (const g of [...SAMPLE_GAMES, ...SCEL_GAMES]) {
    const cut = g.name.replace(/\.+$/, '').replace(/^\$\d+ /, (m) => (Number(m.slice(1)) === Number(g.price) ? '' : m));
    assert.equal(cleanGameTitle(g.name), cut.trim(), g.name);
  }
  assert.equal(gameNameKey('LOADED'), gameNameKey('$200 LOADED'), 'a book saved before with the cut name is still the same game');
});

for (const st of ['GA', 'SC', 'OH']) {
  // Both devices agreed on 70 boxes, then one device pressed "-" five times
  const boxes = (n, extra = {}) => Array.from({ length: n }, (_, i) => (extra[i + 1] ? { boxNumber: i + 1, ...extra[i + 1] } : { boxNumber: i + 1, status: 'EMPTY', packNumber: null }));
  const store = (n, rev, extra = {}, o = {}) => ({ ...stateOf(st, { shiftNumber: 4, shiftStartedAt: day(0, 1), shiftId: 'sh4' }), totalSlots: n, serverRevision: rev, slots: boxes(n, { 2: slotOf(st, 5, 8), ...extra }), ...o });
  const merge = (mine, theirs) => reconcileConflictingStates({ ...mine, __syncBase: buildSyncBase(store(70, 1)), pendingServerSync: true }, theirs);
  const size = (m) => [m.totalSlots, m.slots.length];
  test(`${st} boxes removed with "-" do not come back from another device`, () => {
    assert.deepEqual(size(merge(store(70, 1, {}, { onlineSales: 9 }), store(65, 2))), [65, 65], 'old device saves later');
    assert.deepEqual(size(merge(store(65, 1), store(70, 2, {}, { onlineSales: 9 }))), [65, 65], 'removed here, other device saved something');
    assert.deepEqual(size(merge(store(75, 1), store(70, 2))), [75, 75], 'boxes added with "+" stay');
    assert.deepEqual(size(merge(store(70, 1, {}, { shiftNumber: 5, shiftId: 'sh5', shiftStartedAt: day(0, 2), shiftHistory: [{ shiftId: 'sh4', shiftNumber: 4, startedAt: day(0, 1), endedAt: day(0, 2) }] }), store(65, 2))), [65, 65], 'a new shift started on the old device');
  });
  test(`${st} a removed box that got a book on the other device stays with its book`, () => {
    const m = merge(store(70, 1, { 68: { ...slotOf(st, 0, 0), boxNumber: 68, packNumber: '0999991' } }), store(65, 2));
    assert.deepEqual([m.totalSlots, m.slots.find(s => s.boxNumber === 68)?.packNumber], [68, '0999991']);
    const old = reconcileConflictingStates({ ...store(70, 1), __syncBase: undefined }, store(65, 2));
    assert.equal(old.totalSlots, 70, 'without an agreed copy nothing changes');
  });
}

console.log(`\nFINAL REPORT TESTS: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
