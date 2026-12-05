import { strict as assert } from 'assert';
import {
  getSavedPackJurisdiction,
  parseLotteryBarcode,
  recoverSevenDigitPackFromSlot
} from '../src/data.js';

const mockStorage = new Map();
globalThis.localStorage = {
  getItem: (k) => (mockStorage.has(k) ? mockStorage.get(k) : null),
  setItem: (k, v) => mockStorage.set(k, String(v)),
  removeItem: (k) => mockStorage.delete(k)
};
globalThis.window = { state: null };

// 1. Live store_admin pattern: legacy 6-digit packNumber, null jurisdiction, 14-digit continuous scannedBarcodes.
// Previously caused mutual infinite recursion:
// parseLotteryBarcode -> resolveBarcodeJurisdiction -> getSavedPackJurisdiction -> recoverSevenDigitPackFromSlot -> parseLotteryBarcode.
{
  const legacySlots = [
    { boxNumber: 1, status: 'ACTIVE', gameId: '1417', barcodePrefix: '1417', packNumber: '067017', jurisdiction: null, scannedBarcodes: ['14170670170058'] },
    { boxNumber: 2, status: 'ACTIVE', gameId: '1904', barcodePrefix: '1904', packNumber: '001170', jurisdiction: null, scannedBarcodes: ['19040011707100'] },
    { boxNumber: 3, status: 'ACTIVE', gameId: '1904', barcodePrefix: '1904', packNumber: '002556', jurisdiction: null, scannedBarcodes: ['19040025565026'] },
    { boxNumber: 4, status: 'ACTIVE', gameId: '1898', barcodePrefix: '1898', packNumber: '001942', jurisdiction: null, scannedBarcodes: ['18980019424052'] }
  ];
  globalThis.window.state = { slots: legacySlots, inStockInventory: [], inventory: [] };

  const t0 = Date.now();
  for (const slot of legacySlots) {
    const recovered = recoverSevenDigitPackFromSlot(slot, [], 'GA');
    assert.equal(typeof recovered, 'string');
    const jur = getSavedPackJurisdiction(slot.packNumber, slot.barcodePrefix);
    assert.equal(jur, null);
    const parsed = parseLotteryBarcode(slot.scannedBarcodes[0], [], 'GA');
    assert.equal(typeof parsed?.isValid, 'boolean');
  }
  const elapsed = Date.now() - t0;
  assert.ok(elapsed < 500, `Expected fast completion without recursion lag, took ${elapsed}ms`);
  console.log(`  PASS: 1. Legacy 6-digit null-jurisdiction slots do not recurse (${elapsed}ms)`);
}

// 2. Explicit jurisdiction GA across 250 slots with 6-digit packNumbers + 14-digit scannedBarcodes.
// Exercises mutual call path + re-entrancy guard + earlier un-jurisdictioned slot not shadowing later match.
{
  const bigSlots = [
    { boxNumber: 1, status: 'ACTIVE', barcodePrefix: '1904', packNumber: '001170', jurisdiction: null, scannedBarcodes: ['19040011707100'] },
    ...Array.from({ length: 248 }, (_, i) => ({
      boxNumber: i + 2,
      status: 'ACTIVE',
      barcodePrefix: '1898',
      packNumber: String(100000 + i),
      jurisdiction: 'GA',
      scannedBarcodes: []
    })),
    { boxNumber: 250, status: 'ACTIVE', barcodePrefix: '1904', packNumber: '001170', jurisdiction: 'GA', scannedBarcodes: ['19040011707100'] }
  ];
  globalThis.window.state = { slots: bigSlots, inStockInventory: [], inventory: [] };

  const t0 = Date.now();
  const jur1 = getSavedPackJurisdiction('001170', '1904');
  const jur2 = getSavedPackJurisdiction('0011707', '1904');
  const rec = recoverSevenDigitPackFromSlot(bigSlots[249], [], 'GA');
  const elapsed = Date.now() - t0;

  assert.equal(jur1, 'GA');
  assert.equal(jur2, 'GA');
  assert.equal(rec, '0011707');
  assert.ok(elapsed < 500, `Expected 250-slot lookup < 500ms, took ${elapsed}ms`);
  console.log(`  PASS: 2. 250-slot GA lookup & re-entrancy guard complete cleanly (${elapsed}ms)`);
}

// 3. Re-entrancy guard does not suppress SC jurisdiction lookups after GA calls.
{
  globalThis.window.state = {
    slots: [{ boxNumber: 1, status: 'ACTIVE', barcodePrefix: '1691', packNumber: '012345', jurisdiction: 'SC' }],
    inStockInventory: [],
    inventory: []
  };
  assert.equal(getSavedPackJurisdiction('012345', '1691'), 'SC');
  console.log('  PASS: 3. SC saved pack jurisdiction preserved');
}

console.log('\nAll 3 recursion/store-switch regression tests passed.');
