// ============================================================================
// TWO DEVICES AT END SHIFT - GA, SC and OH (counting up and down)
// 1. A scan the other device saved before this one closed the shift counts in the closing shift, not in the next one.
//    A shift that is already closed keeps its numbers.
// 2. A book marked with another state (Anish box 24, Dec 29 2026: a Georgia mark in a South Carolina store) is the same
//    book on both devices: joining them never puts it into stock while it is in its box.
// ============================================================================
import assert from 'node:assert/strict';
const noStore = { getItem: () => null, setItem() {}, removeItem() {}, length: 0, key: () => null };
globalThis.localStorage = noStore; globalThis.sessionStorage = noStore;
const { reconcileConflictingStates } = await import('../src/data.js');
const { buildSyncBase } = await import('../src/syncBase.js');

let n = 0, failed = 0;
const check = (name, fn) => { try { fn(); n += 1; console.log('  ok ' + name); } catch (e) { failed += 1; console.log('  FAIL ' + name + ': ' + String(e.message).replace(/\s+/g, ' ').slice(0, 260)); } };
const copy = (x) => JSON.parse(JSON.stringify(x));

for (const t of [
  { jur: 'GA', prefix: '1650', packs: ['0733810', '0733811', '0733812', '0733813'], dir: 1 },
  { jur: 'SC', prefix: '1703', packs: ['073381', '073382', '073383', '073384'], dir: 1 },
  { jur: 'OH', prefix: '415', packs: ['0157745', '0157746', '0157747', '0157748'], dir: 1 },
  { jur: 'OH', prefix: '415', packs: ['0157745', '0157746', '0157747', '0157748'], dir: -1 }
]) {
  const N = (s) => `${t.jur}${t.dir < 0 ? ' counting down' : ''}: ${s}`;
  const at = (sold) => 20 + t.dir * sold; // every box opens at 20
  const slot = (i, extra = {}) => ({ boxNumber: i + 1, status: 'ACTIVE', packNumber: t.packs[i], barcodePrefix: t.prefix, gameName: 'Test game', price: 5, packSize: 60, jurisdiction: t.jur, isCountdown: t.dir < 0, startTicket: 20, currentTicket: 20, ticketsSold: 0, scannedInEndShift: false, packCumulativeSoldBase: 10, packCumulativeSold: 10, activatedAtIso: '2026-12-01T15:00:00.000Z', ...extra });
  const agreed = { storeId: 'store_t', lotteryJurisdiction: t.jur, shiftId: 'sh_1', shiftNumber: 1, shiftStartedAt: '2026-12-29T14:00:00.000Z', shiftEndedAt: null, shiftStatus: 'SCANNING_END_SHIFT', serverRevision: 5, totalSlots: 4, slots: [0, 1, 2, 3].map(i => slot(i)), inStockInventory: [], soldOutThisShift: [], partialTakeOuts: [], shiftHistory: [], customGames: [] };
  const scan = (st, box, sold) => Object.assign(st.slots[box - 1], { currentTicket: at(sold), ticketsSold: sold, scannedInEndShift: true });
  // What confirmEndShift saves on the closing device
  const close = (st) => { st.shiftStatus = 'SHIFT_ENDED'; st.shiftEndedAt = '2026-12-30T02:00:00.000Z'; for (const s of st.slots) { if (!s.scannedInEndShift) s.ticketsSold = 0; s.previousShiftSold = s.ticketsSold; s.packCumulativeSold = s.packCumulativeSoldBase + s.ticketsSold; } return st; };
  const join = ({ before = () => {}, mine = () => {}, theirs = () => {}, closes = 'mine' }) => {
    const start = copy(agreed); before(start);
    const local = { ...copy(start), __syncBase: buildSyncBase(start) }; mine(local); if (closes === 'mine') close(local);
    const server = { ...copy(start), serverRevision: 6 }; theirs(server); if (closes === 'theirs') close(server);
    const j = reconcileConflictingStates(local, server);
    return { status: j.shiftStatus, sold: j.slots.map(s => s.ticketsSold), at: j.slots.map(s => s.currentTicket), pack: j.slots.map(s => s.packCumulativeSold), prev: j.slots.map(s => s.previousShiftSold), stock: j.inStockInventory.length, soldOut: j.soldOutThisShift.length };
  };

  let r = join({ mine: s => scan(s, 1, 3), theirs: s => scan(s, 2, 4) });
  check(N('the other device scanned box 2 before the close: its 4 tickets are in the closing shift'), () => assert.deepEqual(r, { status: 'SHIFT_ENDED', sold: [3, 4, 0, 0], at: [at(3), at(4), 20, 20], pack: [13, 14, 10, 10], prev: [3, 4, 0, 0], stock: 0, soldOut: 0 }));
  r = join({ mine: s => scan(s, 1, 3), theirs: s => scan(s, 1, 5) });
  check(N('both scanned box 1, the other one further: 5 tickets'), () => assert.deepEqual([r.status, r.sold, r.at[0], r.pack[0]], ['SHIFT_ENDED', [5, 0, 0, 0], at(5), 15]));
  r = join({ mine: s => scan(s, 1, 5), theirs: s => scan(s, 1, 3) });
  check(N('both scanned box 1, the closing device further: 5 tickets'), () => assert.deepEqual([r.sold, r.at[0]], [[5, 0, 0, 0], at(5)]));
  r = join({ before: s => scan(s, 1, 5), mine: s => scan(s, 1, 2), theirs: s => scan(s, 2, 1) });
  check(N('a count lowered by hand on the closing device stays lowered'), () => assert.deepEqual([r.sold, r.at[0]], [[2, 1, 0, 0], at(2)]));
  r = join({ before: s => scan(s, 1, 5), theirs: s => scan(s, 1, 2) });
  check(N('a count lowered by hand on the other device before the close stays lowered'), () => assert.deepEqual([r.sold, r.at[0]], [[2, 0, 0, 0], at(2)]));
  r = join({ mine: s => scan(s, 1, 3) });
  check(N('boxes nobody scanned stay at 0'), () => assert.deepEqual([r.status, r.sold, r.at], ['SHIFT_ENDED', [3, 0, 0, 0], [at(3), 20, 20, 20]]));
  r = join({ mine: s => scan(s, 2, 4), theirs: s => scan(s, 1, 3), closes: 'theirs' });
  check(N('a shift the other device already closed keeps its numbers'), () => assert.deepEqual([r.status, r.sold, r.at], ['SHIFT_ENDED', [3, 0, 0, 0], [at(3), 20, 20, 20]]));

  // The book in box 4 has the mark of another state on both devices
  const wrong = t.jur === 'SC' ? { jurisdiction: 'GA', packNumber: '0208940', basePackNumber: '020894' } : { jurisdiction: 'SC', packNumber: '073384', basePackNumber: '073384' };
  const mark = (s) => Object.assign(s.slots[3], wrong);
  for (const [name, args] of [
    ['this device closes', { mine: s => scan(s, 1, 3), theirs: s => scan(s, 2, 4) }],
    ['the other device closes', { mine: s => scan(s, 2, 4), theirs: s => scan(s, 1, 3), closes: 'theirs' }],
    ['in the middle of a shift', { mine: s => scan(s, 1, 3), theirs: s => scan(s, 2, 4), closes: 'nobody' }],
    ['both changed that box', { mine: s => scan(s, 4, 1), theirs: s => scan(s, 4, 2), closes: 'nobody' }]
  ]) {
    r = join({ ...args, before: mark });
    check(N(`a book with another state's mark stays only in its box (${name})`), () => assert.deepEqual([r.stock, r.soldOut], [0, 0]));
  }
}
console.log(`test-two-device-end-shift: ${n} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
