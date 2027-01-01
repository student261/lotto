// ============================================================================
// OHIO ENGINE (OWNER RULES 37-39): barcode reader, state separation, forward / backward counting.
// The 4 real Ohio tickets, refusals, all 6 wrong-state pairs, and Georgia / South Carolina unchanged.
// ============================================================================
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import * as D from '../src/data.js';
import { parseStoreLotteryBarcode, resolveStoreLotteryEngine } from '../src/lotteryEngine.js';
import { OHIO_FIRST_TICKET_NUMBER, OHIO_GAMES, isOhioBackward, resolveOhioDirection } from '../src/ohio.js';
import { SCEL_GAMES } from '../src/scel.js';

let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log(`  PASS: ${name}`); };
const read = (code, jur, custom = []) => parseStoreLotteryBarcode(code, custom, jur);
const WRONG = 'Wrong barcode. Scan the barcode at the bottom of the ticket.';

test('The 4 real Ohio tickets are read as game / book / ticket, dashed and as 15 digits', () => {
  for (const [code, game, book, ticket, name] of [
    ['1108-0157745-029-0', '1108', '0157745', '029', 'Holiday Lucky Times 10'],
    ['1108-0157745-030-3', '1108', '0157745', '030', 'Holiday Lucky Times 10'],
    ['1072-0118392-049-6', '1072', '0118392', '049', 'Set For Life'],
    ['1141-0017274-021-4', '1141', '0017274', '021', '$2,000,000 Cashword']
  ]) {
    for (const c of [code, code.replace(/-/g, '')]) {
      const r = read(c, 'OH');
      assert.deepEqual([r.isValid, r.jurisdiction, r.gameNumber, r.packNumber, r.ticketString, r.gameName], [true, 'OH', game, book, ticket, name], c);
      assert.equal(r.packSize, null, 'The pack size is unknown until the store gives it');
    }
  }
  assert.equal(read('0696-0157745-029-1', 'OH').gameNumber, '0696', 'Old 3-digit games are padded to 4 digits');
  assert.equal(read('1108-0157745-029-9', 'OH').isValid, true, 'The check digit is not validated');
});

test('The 20 digits of the real scanned barcodes: the first 15 are the ticket, the last 5 are ignored', () => {
  for (const [scan, printed] of [['11080157745029071960', '1108-0157745-029-0'], ['11080157745030324556', '1108-0157745-030-3'], ['10720118392049636471', '1072-0118392-049-6'], ['11410017274021406832', '1141-0017274-021-4']]) {
    const same = ({ raw, ...x }) => x;
    for (const c of [scan, ']I0' + scan, scan.slice(0, 15) + '99999', scan + '\n']) assert.deepEqual(same(read(c, 'OH')), same(read(printed, 'OH')), c);
    for (const [jur, name] of [['GA', 'Georgia'], ['SC', 'South Carolina']]) assert.equal(read(scan, jur).error, `Invalid Ticket: Ohio game #${printed.slice(0, 4)} is not valid for a ${name} store.`);
    for (const c of [scan.slice(0, 19), scan + '1', scan.slice(0, 16), scan.slice(0, 14) + '-' + scan.slice(14)]) assert.equal(read(c, 'OH').error, WRONG, c);
  }
});

test('Anything that is not an exact Ohio ticket is refused with the existing message, never guessed', () => {
  for (const c of ['6 70656 01108 0', '670656011080', '0670656011080', '11080157745029', '1108015774502900', '1108-0157745-029', '1108-157745-029-0', '1108-0157745-29-0', '1108-0157745-029-0-1', '696-0157745-029-0', 'ABCD', '', null]) {
    const r = read(c, 'OH');
    assert.equal(r.isValid, false, String(c));
    assert.equal(r.error, WRONG, String(c));
  }
  const unknown = read('1234-0000001-000-5', 'OH');
  assert.deepEqual([unknown.isValid, unknown.isUnknownGame, unknown.gameNumber, unknown.packNumber], [false, true, '1234', '0000001'], 'An unknown Ohio game uses the unknown-game flow');
  assert.equal(read('1234-0000001-000-5', 'OH', [{ barcodePrefix: '1234', name: 'Added', price: 5, packSize: 60, jurisdiction: 'OH' }]).packSize, 60);
});

test('The Ohio list has 88 games and no game number of Georgia or South Carolina', () => {
  assert.equal(OHIO_GAMES.length, 88);
  assert.equal(new Set(OHIO_GAMES.map((g) => g.gameNumber)).size, 88);
  const others = new Set([...D.SAMPLE_GAMES, ...SCEL_GAMES].map((g) => String(g.barcodePrefix || g.gameNumber || '').padStart(4, '0')));
  assert.deepEqual(OHIO_GAMES.filter((g) => others.has(g.gameNumber)).map((g) => g.gameNumber), []);
});

test('All 6 wrong-state pairs show the wrong-state message with the state name', () => {
  const T = { GA: ['1883-1234567-010', '18831234567010'], SC: ['1647-123456-9-010'], OH: ['1108-0157745-029-0', '110801577450290'] };
  const N = { GA: 'Georgia', SC: 'South Carolina', OH: 'Ohio' }, num = { GA: '1883', SC: '1647', OH: '1108' };
  for (const store of ['GA', 'SC', 'OH']) for (const from of ['GA', 'SC', 'OH']) for (const c of T[from]) {
    const r = read(c, store);
    if (store === from) { assert.equal(r.isValid, true, `${c} in its own state`); continue; }
    assert.equal(r.isValid, false, `${c} in ${store}`);
    if (store === 'OH' || from === 'OH') assert.equal(r.error, `Invalid Ticket: ${N[from]} game #${num[from]} is not valid for ${store === 'OH' ? 'an' : 'a'} ${N[store]} store.`);
    else assert.match(r.error, new RegExp(`(${N[from]}|${num[from]}|not valid|Invalid)`), `${from} in ${store}`);
  }
  for (const g of OHIO_GAMES) for (const store of ['GA', 'SC']) assert.equal(read(`${g.gameNumber}-0157745-029-0`, store).isValid, false, `Ohio ${g.gameNumber} is never a ${store} ticket`);
});

test('A store with no state, or an unknown one, is never read as Georgia', () => {
  for (const j of [null, undefined, '', 'TX']) assert.equal(resolveStoreLotteryEngine({ storeId: 'store_x', explicitJurisdiction: j }).ok, false, String(j));
  assert.equal(resolveStoreLotteryEngine({ storeId: 'store_x', explicitJurisdiction: 'OH' }).jurisdiction, 'OH');
  for (const c of ['18831234567010', '1647-123456-9-010', '1108-0157745-029-0']) {
    const r = parseStoreLotteryBarcode(c, [], null, 'store_y');
    assert.deepEqual([r.isValid, r.isConfigurationError], [false, true], c);
  }
});

test('Direction: a book that starts at its last ticket is backward, else forward, unless chosen', () => {
  assert.equal(OHIO_FIRST_TICKET_NUMBER, 0, 'The first ticket is 000 (one place: src/ohio.js)');
  assert.deepEqual([resolveOhioDirection(50, 49), resolveOhioDirection(50, 0), resolveOhioDirection(50, 24), resolveOhioDirection(null, 49)], [true, false, false, false]);
  assert.deepEqual([resolveOhioDirection(50, 24, true), resolveOhioDirection(50, 49, false)], [true, false]);
  assert.equal(isOhioBackward({ jurisdiction: 'OH', isCountdown: true }), true);
  for (const jurisdiction of ['GA', 'SC', undefined]) assert.equal(isOhioBackward({ jurisdiction, isCountdown: true }), false, 'Only an Ohio book can be backward');
});

const sold = (rec) => D.calculateSlotSoldTickets({ packSize: 50, ...rec });
test('Backward counting: 049 to 040 is 9, sold out from 049 is 50, never more than the book', () => {
  const b = { jurisdiction: 'OH', isCountdown: true };
  assert.equal(sold({ ...b, startTicket: 49, currentTicket: 40 }), 9);
  assert.equal(sold({ ...b, startTicket: 49, currentTicket: 0 }), 49, '000 on top is still one ticket left');
  for (const [start, n] of [[49, 50], [30, 31], [0, 1]]) assert.equal(sold({ ...b, startTicket: start, currentTicket: 0, isSoldOut: true, status: 'SOLD_OUT' }), n);
  assert.equal(sold({ ...b, startTicket: 40, currentTicket: 45 }), 0, 'A higher ticket never counts a sale');
  assert.equal(D.calculateSlotRemainingTickets({ ...b, packSize: 50, startTicket: 49, currentTicket: 0 }), 1);
});

test('Forward counting for Ohio is the Georgia / South Carolina counting', () => {
  for (const x of [{ startTicket: 0, currentTicket: 9 }, { startTicket: 0, currentTicket: 50, isSoldOut: true }, { startTicket: 30, currentTicket: 50, isSoldOut: true }, { startTicket: 12, currentTicket: 12 }]) {
    const [oh, ga, sc] = ['OH', 'GA', 'SC'].map((jurisdiction) => sold({ ...x, jurisdiction, isCountdown: false }));
    assert.deepEqual([oh, sc], [ga, ga]);
  }
});

test('The game list equals the owner file when it is on this computer', () => {
  let csv; try { csv = readFileSync(path.join('C:/Projects/lotto-work', 'OH_ScratchOff_Games.csv'), 'utf8'); } catch { return; }
  for (const g of OHIO_GAMES) assert.ok(csv.includes(String(Number(g.gameNumber))), g.gameNumber);
});

console.log(`\nALL ${passed} OHIO ENGINE TESTS PASSED.`);
