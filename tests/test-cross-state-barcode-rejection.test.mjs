// Cross-state barcode rejection regression tests (screenshot issue: SC ticket 1689-149582-023 (006) accepted in GA store).
// Test A: GA store rejects the SC ticket, even with a poisoned jurisdiction-less customGames entry.
// Test B: SC store rejects a GA barcode with Invalid Ticket.
// Test C: GA store still accepts a valid GA ticket.
// Test D: SC store still accepts a valid SCEL ticket.
// Test E: store switching resolves the correct engine each time.
import assert from 'node:assert';
import {
  parseStoreLotteryBarcode,
  findStoreLotteryGame,
  resolveStoreLotteryEngine,
  isCustomGameAllowedForEngine
} from '../src/lotteryEngine.js';
import { isScelGameNumber, computeScCheckDigit } from '../src/scel.js';

const SC_TICKET = '1689-149582-023 (006)';        // Screenshot barcode (South Carolina game 1689, Cash Money)
const GA_TICKET = '1917-0037510-023';              // Valid GA ticket (7-digit book)
const SC_VALID = '1705-002921-5-069';              // Verified SCEL ticket fixture

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log(`  PASS: ${name}`); }
  catch (err) { failed++; console.error(`  FAIL: ${name}\n    ${err.stack || err.message}`); }
}

console.log('\n=== TEST A: Georgia store rejects the South Carolina ticket from the screenshot ===');
test('A1: store_amigo (GA) rejects 1689-149582-023 (006) with wrongJurisdiction and Invalid Ticket error', () => {
  const parsed = parseStoreLotteryBarcode(SC_TICKET, [], 'GA', 'store_amigo');
  assert.strictEqual(parsed.isValid, false);
  assert.strictEqual(parsed.wrongJurisdiction, true);
  assert.match(parsed.error, /Invalid Ticket/);
  assert.match(parsed.error, /Georgia store/);
});
test('A2: rejection happens even with a poisoned jurisdiction-less customGames entry for game 1689', () => {
  const poisoned = [{ id: 'cg_1', name: 'Cash Money', price: 10, packSize: 30, barcodePrefix: '1689' }];
  const parsed = parseStoreLotteryBarcode(SC_TICKET, poisoned, 'GA', 'store_amigo');
  assert.strictEqual(parsed.isValid, false);
  assert.strictEqual(parsed.wrongJurisdiction, true);
});
test('A3: GA store also rejects the 4-segment SC printed format of the same ticket', () => {
  const check = computeScCheckDigit('149582');
  const parsed = parseStoreLotteryBarcode(`1689-149582-${check}-023`, [], 'GA', 'store_amigo');
  assert.strictEqual(parsed.isValid, false);
  assert.strictEqual(parsed.wrongJurisdiction, true);
});
test('A4: game 1689 is not resolvable as a Georgia catalog game', () => {
  assert.strictEqual(findStoreLotteryGame('1689', [], 'GA', 'store_amigo'), null);
  assert.strictEqual(isScelGameNumber('1689'), true);
});

console.log('\n=== TEST B: South Carolina store rejects a Georgia-only barcode ===');
test('B1: store_anish (SC) rejects the GA ticket 1917-0037510-023 with wrongJurisdiction and Invalid Ticket error', () => {
  const parsed = parseStoreLotteryBarcode(GA_TICKET, [], 'SC', 'store_anish');
  assert.strictEqual(parsed.isValid, false);
  assert.strictEqual(parsed.wrongJurisdiction, true);
  assert.match(parsed.error, /Invalid Ticket/);
  assert.match(parsed.error, /South Carolina store/);
});
test('B2: store_anish (SC) rejects a 3-segment GA-format barcode of a GA sample game', () => {
  const parsed = parseStoreLotteryBarcode('1417-0670170-009 (290)', [], 'SC', 'store_anish');
  assert.strictEqual(parsed.isValid, false);
  assert.strictEqual(parsed.wrongJurisdiction, true);
});

console.log('\n=== TEST C: Valid Georgia ticket still processes normally in the GA store ===');
test('C1: store_amigo accepts 1917-0037510-023 as valid GA with 7-digit book', () => {
  const parsed = parseStoreLotteryBarcode(GA_TICKET, [], 'GA', 'store_amigo');
  assert.strictEqual(parsed.isValid, true);
  assert.strictEqual(parsed.jurisdiction, 'GA');
  assert.strictEqual(parsed.gameNumber, '1917');
  assert.ok(!parsed.wrongJurisdiction);
});
test('C2: GA game resolution still works for a genuine GA sample game', () => {
  const g = findStoreLotteryGame('1417', [], 'GA', 'store_amigo');
  assert.ok(g, 'game 1417 (5X MONEY) should resolve in the GA engine');
});

console.log('\n=== TEST D: Valid South Carolina ticket still processes normally in the SC store ===');
test('D1: store_anish accepts the verified SCEL ticket 1705-002921-5-069', () => {
  const parsed = parseStoreLotteryBarcode(SC_VALID, [], 'SC', 'store_anish');
  assert.strictEqual(parsed.isValid, true);
  assert.strictEqual(parsed.jurisdiction, 'SC');
  assert.ok(!parsed.wrongJurisdiction);
});
test('D2: store_anish accepts the SCEL 1689 ticket in its proper 4-segment SC format', () => {
  const check = computeScCheckDigit('149582');
  const parsed = parseStoreLotteryBarcode(`1689-149582-${check}-023`, [], 'SC', 'store_anish');
  assert.strictEqual(parsed.isValid, true);
  assert.strictEqual(parsed.gameNumber, '1689');
  assert.ok(!parsed.wrongJurisdiction);
});

console.log('\n=== TEST E: Store switching — the correct engine loads every time ===');
test('E1: store_anish always resolves SC and store_amigo always resolves GA, even against stale explicit flags', () => {
  const anish = resolveStoreLotteryEngine({ storeId: 'store_anish', explicitJurisdiction: 'GA' });
  assert.strictEqual(anish.jurisdiction, 'SC');
  const amigo = resolveStoreLotteryEngine({ storeId: 'store_amigo', explicitJurisdiction: 'SC' });
  assert.strictEqual(amigo.jurisdiction, 'GA');
});
test('E2: the same SC ticket is rejected under the GA engine and accepted under the SC engine', () => {
  const inGa = parseStoreLotteryBarcode(SC_TICKET, [], 'GA', 'store_amigo');
  const inSc = parseStoreLotteryBarcode(`1689-149582-${computeScCheckDigit('149582')}-023`, [], 'SC', 'store_anish');
  assert.strictEqual(inGa.wrongJurisdiction, true);
  assert.strictEqual(inSc.isValid, true);
});
test('E3: custom games are jurisdiction-fenced (GA custom game is not allowed for the SC engine)', () => {
  const gaCustom = { id: 'cg_x', name: 'GA Only', price: 2, packSize: 150, barcodePrefix: '1999', jurisdiction: 'GA' };
  const scCustom = { id: 'sc_x', name: 'SC Only', price: 5, packSize: 60, barcodePrefix: '1705', jurisdiction: 'SC' };
  assert.strictEqual(isCustomGameAllowedForEngine(gaCustom, 'SC'), false);
  assert.strictEqual(isCustomGameAllowedForEngine(scCustom, 'GA'), false);
  assert.strictEqual(isCustomGameAllowedForEngine(gaCustom, 'GA'), true);
  assert.strictEqual(isCustomGameAllowedForEngine(scCustom, 'SC'), true);
});
test('E4: a jurisdiction-less custom game is never allowed for the SC engine (no silent GA default)', () => {
  const noJur = { id: 'cg_n', name: 'No Jur', price: 2, packSize: 150, barcodePrefix: '1999' };
  assert.strictEqual(isCustomGameAllowedForEngine(noJur, 'SC'), false);
});

console.log(`\nRESULT: ${passed} passed, ${failed} failed`);

console.log('\n=== TEST A (continued): strongest poison — explicit GA-tagged custom game on SCEL number 1689 ===');
test('A5: even a custom game explicitly tagged jurisdiction GA cannot claim SCEL game 1689 in the Georgia engine', () => {
  const poisonGa = [{ id: 'cg_2', name: 'Cash Money', price: 10, packSize: 30, barcodePrefix: '1689', jurisdiction: 'GA' }];
  const parsed = parseStoreLotteryBarcode(SC_TICKET, poisonGa, 'GA', 'store_amigo');
  assert.strictEqual(parsed.isValid, false);
  assert.strictEqual(parsed.wrongJurisdiction, true);
  assert.strictEqual(findStoreLotteryGame('1689', poisonGa, 'GA', 'store_amigo'), null);
});

console.log(`\nFINAL RESULT: ${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
