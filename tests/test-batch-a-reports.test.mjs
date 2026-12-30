// ============================================================================
// BATCH A (OWNER RULES 40-42): report corrections stay with their own shift, an old closing number never
// moves today's box, and a book put back after a mistaken sold-out is counted once (GA, SC and OH).
// ============================================================================
import assert from 'node:assert/strict';
import { applyCorrectionsToShiftRows, applyManualReportCorrection, getCorrectionsForShift, getScreenDayReportData } from '../src/dayReportData.js';
import { getDailyReportData, getHistoryScreenData } from '../src/historyData.js';

let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log(`  PASS: ${name}`); };
const OWNER = { role: 'STORE_OWNER', username: 'owner', name: 'Owner' };
const day = (back, h, m = 0) => { const d = new Date(); d.setDate(d.getDate() - back); d.setHours(h, m, 0, 0); return d.toISOString(); };
const us = (back) => new Date(day(back, 12)).toLocaleDateString('en-US', { month: '2-digit', day: '2-digit', year: 'numeric' });
// "now" is fixed at 11 pm today, so the shifts below are always in the past
const RealDate = Date;
const at = (iso, fn) => {
  const t = new RealDate(iso).getTime();
  globalThis.Date = class extends RealDate { constructor(...a) { if (a.length) super(...a); else super(t); } static now() { return t; } };
  try { return fn(); } finally { globalThis.Date = RealDate; }
};

const BOOKS = {
  GA: { jurisdiction: 'GA', packNumber: '0038562', barcodePrefix: '1828', gameName: '$2 Xtreme Bucks', price: 2, packSize: 50 },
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
const row = (state, date = null) => getScreenDayReportData(state, { showEmptyBoxes: false, targetDate: date }).boxes.find(b => Number(b.box) === 2);
const correct = (state, field, val, date = null) => {
  const r = applyManualReportCorrection(state, { box: 2, packNumber: state.slots[0]?.packNumber || BOOKS[state.lotteryJurisdiction].packNumber, field, value: val, reason: 'count mistake', targetDate: date }, OWNER);
  assert.equal(r.success, true, JSON.stringify(r)); return r.correction;
};
const viewRow = (state, h) => applyCorrectionsToShiftRows([{ boxNumber: 2, packNumber: h.slotsSnapshot[0].packNumber, startTicket: h.slotsSnapshot[0].startTicket, closeTicket: h.slotsSnapshot[0].currentTicket, sold: h.slotsSnapshot[0].ticketsSold, amount: h.totalSalesRevenue }], state, null, h)[0].sold;
const live = (state) => ({ startedAt: state.shiftStartedAt, endedAt: state.shiftEndedAt });

for (const st of ['GA', 'SC', 'OH']) {
  const price = BOOKS[st].price;

  test(`${st} item 1: a corrected "Sold" stays with its own shift, the next shift keeps its own number`, () => at(day(0, 23), () => {
    // Shift A really sold 3 and is corrected to 6 after closing
    const s = stateOf(st, { slots: [slotOf(st, 5, 8)], shiftNumber: 1, shiftStatus: 'SHIFT_ENDED', shiftStartedAt: day(0, 8), shiftEndedAt: day(0, 12) });
    const c = at(day(0, 12, 30), () => correct(s, 'sold', 6));
    assert.equal(getCorrectionsForShift(s, live(s)).length, 1, 'Shift A shows its correction');
    assert.equal(row(s).sold, 6);
    // Shift B really sells 1
    const a = shiftOf(st, 1, day(0, 8), day(0, 12), 5, 8, { totalTicketsSold: 6, totalSalesRevenue: 6 * price });
    Object.assign(s, { shiftHistory: [a], slots: [slotOf(st, 8, 9)], shiftNumber: 2, shiftStatus: 'SHIFT_ENDED', shiftStartedAt: day(0, 13), shiftEndedAt: day(0, 20) });
    assert.equal(getCorrectionsForShift(s, live(s)).length, 0, 'Shift B must not use the correction of shift A');
    assert.equal(getHistoryScreenData(s).shifts[0].tickets, 1, 'Shift B is saved with its own number');
    assert.deepEqual([viewRow(s, a), c.newSold], [6, 6], 'Shift A keeps the corrected number');
    const r = row(s);
    assert.deepEqual([r.sold, r.total, r.close], [7, 7 * price, '009'], 'Day Report = corrected number + later shifts');
    assert.deepEqual(getScreenDayReportData(s).shifts.map(x => [x.id, x.tickets, x.total]), [[1, 6, 6 * price], [2, 1, price]], 'Every shift line has its own number');
  }));

  test(`${st} item 2: yesterday's correction is never used in today's shifts`, () => at(day(0, 23), () => {
    const y = shiftOf(st, 1, day(1, 8), day(1, 20), 5, 8);
    const s = stateOf(st, { shiftHistory: [y], slots: [slotOf(st, 8, 12)], shiftNumber: 2, shiftStatus: 'IN_PROGRESS', shiftStartedAt: day(0, 8) });
    at(day(0, 9), () => correct(s, 'sold', 5, us(1)));
    assert.equal(getCorrectionsForShift(s, live(s)).length, 0);
    assert.equal(viewRow(s, y), 5, 'Yesterday keeps the corrected number');
    s.shiftStatus = 'SHIFT_ENDED'; s.shiftEndedAt = day(0, 20);
    assert.equal(getHistoryScreenData(s).shifts[0].tickets, 4);
    assert.deepEqual([row(s).sold, row(s, us(1)).sold], [4, 5]);
  }));

  test(`${st} item 2: on an old day with several shifts the correction shows only on the last shift that had the book`, () => at(day(0, 23), () => {
    const h = [shiftOf(st, 7, day(3, 8), day(3, 9), 5, 5), shiftOf(st, 8, day(3, 10), day(3, 11), 5, 5), shiftOf(st, 9, day(3, 12), day(3, 13), 5, 8)];
    const s = stateOf(st, { shiftHistory: [...h].reverse(), slots: [slotOf(st, 8, 8)], shiftStartedAt: day(0, 8) });
    correct(s, 'sold', 6, us(3));
    assert.deepEqual(h.map(x => viewRow(s, x)), [0, 0, 6]);
  }));

  test(`${st} item 3: correcting an old closing number never moves today's box`, () => at(day(0, 23), () => {
    const old = shiftOf(st, 1, day(2, 8), day(2, 20), 5, 11);
    const s = stateOf(st, { shiftHistory: [old], slots: [slotOf(st, 11, 20)], shiftNumber: 2, shiftStatus: 'SHIFT_ENDED', shiftStartedAt: day(0, 8), shiftEndedAt: day(0, 20) });
    const c = correct(s, 'close', 10, us(2));
    assert.deepEqual([s.slots[0].currentTicket, s.slots[0].ticketsSold, c.carriesForward], [20, 9, false]);
    assert.deepEqual([row(s).sold, row(s, us(2)).sold], [9, 5]);
  }));

  test(`${st} item 3: correcting the newest closing number still carries to the box, as before`, () => at(day(0, 23), () => {
    const s = stateOf(st, { slots: [slotOf(st, 5, 11)], shiftStatus: 'SHIFT_ENDED', shiftStartedAt: day(0, 8), shiftEndedAt: day(0, 20) });
    assert.deepEqual([correct(s, 'close', 10).carriesForward, s.slots[0].currentTicket, s.slots[0].ticketsSold], [true, 10, 5]);
    // The last shift closed yesterday and nothing was sold since: the box follows the corrected close
    const y = stateOf(st, { shiftHistory: [shiftOf(st, 1, day(1, 8), day(1, 20), 5, 11)], slots: [slotOf(st, 11, 11, { scannedInEndShift: false })], shiftNumber: 2, shiftStartedAt: day(0, 8) });
    assert.deepEqual([correct(y, 'close', 10, us(1)).carriesForward, y.slots[0].currentTicket], [true, 10]);
  }));
}

// Items 4 and 5. Shift 1 sells 3 (5 -> 8). In shift 2 one more is sold and the book is marked Sold Out by mistake.
// It is put back at ticket 9 and 2 more are sold (9 -> 11). Real tickets: 6.
const soRec = (st, open, extra = {}) => { const end = BOOKS[st].packSize; return { ...BOOKS[st], boxNumber: 2, startTicket: open, closeTicket: end, ticketsSold: end - open, salesAmount: (end - open) * BOOKS[st].price, isSoldOut: true, soldOutAtIso: day(0, 12), ...extra }; };
const soldOutShift = (st, n, from, to, open, extra) => { const r = soRec(st, open, extra); return { ...shiftOf(st, n, from, to, open, open), totalTicketsSold: r.ticketsSold, totalSalesRevenue: r.salesAmount, slotsSnapshot: [{ boxNumber: 2, status: 'EMPTY' }], soldOutSnapshot: [r] }; };
for (const st of ['GA', 'SC', 'OH']) {
  const price = BOOKS[st].price;
  const rows = (s, date = null) => getScreenDayReportData(s, { showEmptyBoxes: false, targetDate: date }).boxes.map(b => [b.box, b.open, b.close, b.sold, b.total, b.isSoldOut]);

  test(`${st} item 4: a book sold out by mistake and put back in a later shift that day shows its real tickets`, () => at(day(0, 23), () => {
    const h = [shiftOf(st, 1, day(0, 8), day(0, 10), 5, 8), soldOutShift(st, 2, day(0, 11), day(0, 12), 8)];
    const saved = JSON.stringify(h);
    const s = stateOf(st, { shiftHistory: [...h].reverse(), slots: [slotOf(st, 9, 11)], shiftNumber: 3, shiftStatus: 'SHIFT_ENDED', shiftStartedAt: day(0, 13), shiftEndedAt: day(0, 15) });
    const one = [[2, '005', '011', 6, 6 * price, false]];
    assert.deepEqual(rows(s), one, 'today, one line for the book');
    const d = getScreenDayReportData(s);
    assert.deepEqual([d.totalTickets, d.totalInstantSales, d.soldOut.length, d.inventoryStats.sold], [6, 6 * price, 0, 0]);
    assert.deepEqual(d.shifts.map(x => x.tickets), [BOOKS[st].packSize - 8, 3, 2], 'closed shifts keep their saved line');
    assert.equal(JSON.stringify(h), saved, 'nothing saved is changed');
    // The same day seen the next day
    const y = JSON.parse(JSON.stringify(s)); y.shiftHistory.unshift({ ...shiftOf(st, 3, day(0, 13), day(0, 15), 9, 11) }); Object.assign(y, { shiftNumber: 4, shiftStatus: 'IN_PROGRESS', shiftStartedAt: day(-1, 8), slots: [slotOf(st, 11, 11)] });
    at(day(-1, 9), () => assert.deepEqual(rows(y, us(1)), one, 'the same day seen tomorrow'));
  }));

  test(`${st} item 5: Reports totals count a put-back book once, each closed shift line stays as saved`, () => at(day(0, 23), () => {
    const h = [shiftOf(st, 1, day(1, 8), day(1, 10), 5, 8), soldOutShift(st, 2, day(1, 11), day(1, 12), 8), shiftOf(st, 3, day(0, 13), day(0, 15), 9, 11)];
    const s = stateOf(st, { shiftHistory: [...h].reverse(), slots: [slotOf(st, 11, 11, { scannedInEndShift: false })], shiftNumber: 4, shiftStartedAt: day(0, 16) });
    const r = getHistoryScreenData(s);
    assert.deepEqual([r.kpis.ticketsSold, r.kpis.totalSales, r.kpis.bestDayAmount], [6, 6 * price, 4 * price]);
    assert.deepEqual(r.days.map(d => [d.tickets, d.sales, d.soldOutCount]), [[2, 2 * price, 0], [4, 4 * price, 0]]);
    assert.deepEqual(r.shifts.map(x => x.tickets), [2, BOOKS[st].packSize - 8, 3], 'closed shift lines stay as saved');
    const daily = getDailyReportData(s, r.days[1].date);
    assert.deepEqual([daily.totalTickets, daily.totalSales], [4, 4 * price]);
    assert.deepEqual(rows(s, us(1)), [[2, '005', '009', 4, 4 * price, false]], 'the first day, book put back a day later');
  }));

  test(`${st} items 4 and 5: put back and really sold out later counts one full book`, () => at(day(0, 23), () => {
    const h = [soldOutShift(st, 1, day(0, 8), day(0, 10), 0), soldOutShift(st, 2, day(0, 11), day(0, 12), 4)];
    const s = stateOf(st, { shiftHistory: [...h].reverse(), slots: [], shiftNumber: 3, shiftStartedAt: day(0, 13) });
    const n = BOOKS[st].packSize;
    assert.deepEqual([getScreenDayReportData(s).totalTickets, getHistoryScreenData(s).kpis.ticketsSold], [n, n]);
  }));

  test(`${st} items 4 and 5: a real sold-out book with a new book in the box is unchanged`, () => at(day(0, 23), () => {
    const s = stateOf(st, { shiftHistory: [soldOutShift(st, 1, day(0, 8), day(0, 10), 4)], slots: [slotOf(st, 0, 3, { packNumber: st === 'SC' ? '310006' : '0999999' })], shiftNumber: 2, shiftStatus: 'SHIFT_ENDED', shiftStartedAt: day(0, 13), shiftEndedAt: day(0, 15) });
    const n = BOOKS[st].packSize;
    assert.deepEqual(rows(s).map(x => [x[3], x[5]]), [[n - 4, true], [3, false]]);
    assert.equal(getHistoryScreenData(s).kpis.ticketsSold, n - 1);
  }));
}
test('OH items 4 and 5: a backward book put back later counts its real tickets', () => at(day(0, 23), () => {
  const rec = soRec('OH', 40, { isCountdown: true, closeTicket: 0, ticketsSold: 41, salesAmount: 410 });
  const h = [{ ...soldOutShift('OH', 1, day(0, 8), day(0, 10), 0), totalTicketsSold: 41, totalSalesRevenue: 410, soldOutSnapshot: [rec] }];
  const s = stateOf('OH', { shiftHistory: h, slots: [slotOf('OH', 38, 35, { isCountdown: true, ticketsSold: 3 })], shiftNumber: 2, shiftStatus: 'SHIFT_ENDED', shiftStartedAt: day(0, 13), shiftEndedAt: day(0, 15) });
  assert.deepEqual([getScreenDayReportData(s).totalTickets, getHistoryScreenData(s).kpis.ticketsSold], [5, 5]);
}));

console.log(`\nBATCH A REPORT TESTS: ${passed} passed`);
