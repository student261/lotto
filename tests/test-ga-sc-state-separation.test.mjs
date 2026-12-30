import assert from 'node:assert/strict';

const storageMap = new Map();
globalThis.localStorage = {
  getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
  setItem: (k, v) => storageMap.set(k, String(v)),
  removeItem: (k) => storageMap.delete(k),
  clear: () => storageMap.clear()
};
globalThis.window = { localStorage: globalThis.localStorage };

import {
  SAMPLE_GAMES,
  DEFAULT_STORES,
  isStrictPackCollision,
  loadState,
  getCleanEmptyState,
  getStoreStorageKey
} from '../src/data.js';
import { SCEL_GAMES } from '../src/scel.js';
import {
  GEORGIA_LOTTERY_ENGINE,
  SOUTH_CAROLINA_LOTTERY_ENGINE,
  getLotteryEngine,
  resolveStoreLotteryEngine,
  requireLotteryEngine,
  parseStoreLotteryBarcode,
  findStoreLotteryGame,
  matchStoreLotteryPack,
  formatStorePackNumber,
  extractStorePackNumber,
  isCustomGameAllowedForEngine
} from '../src/lotteryEngine.js';
import { getSettingsGamesList } from '../src/gamesData.js';
import { getInventoryScreenData } from '../src/inventoryData.js';
import { getScreenDayReportData } from '../src/dayReportData.js';

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  PASS: ${name}`);
  } catch (err) {
    failed++;
    console.error(`  FAIL: ${name}\n    ${err.stack || err.message}`);
  }
}

console.log('\n=== GROUP 1: AUTHORITATIVE STORE MAPPING & UNCONFIGURED REJECTION ===');

test('1.1: store_anish strictly resolves SC engine and store_amigo strictly resolves GA engine even against stale explicit flags', () => {
  const anishRes = resolveStoreLotteryEngine({ storeId: 'store_anish', explicitJurisdiction: 'GA' });
  assert.strictEqual(anishRes.ok, true);
  assert.strictEqual(anishRes.jurisdiction, 'SC');
  assert.strictEqual(anishRes.bookDigits, 6);
  assert.strictEqual(anishRes.engine, SOUTH_CAROLINA_LOTTERY_ENGINE);

  const amigoRes = resolveStoreLotteryEngine({ storeId: 'store_amigo', explicitJurisdiction: 'SC' });
  assert.strictEqual(amigoRes.ok, true);
  assert.strictEqual(amigoRes.jurisdiction, 'GA');
  assert.strictEqual(amigoRes.bookDigits, 7);
  assert.strictEqual(amigoRes.engine, GEORGIA_LOTTERY_ENGINE);
});

test('1.2: DEFAULT_STORES maps store_anish to SC and store_amigo to GA', () => {
  const anish = DEFAULT_STORES.find(s => s.id === 'store_anish');
  const amigo = DEFAULT_STORES.find(s => s.id === 'store_amigo');
  assert.strictEqual(anish?.lotteryJurisdiction, 'SC');
  assert.strictEqual(amigo?.lotteryJurisdiction, 'GA');
});

test('1.3: Missing or invalid jurisdiction NEVER silently defaults to GA', () => {
  assert.strictEqual(getLotteryEngine(null), null);
  assert.strictEqual(getLotteryEngine(undefined), null);
  assert.strictEqual(getLotteryEngine(''), null);
  assert.strictEqual(getLotteryEngine('FL'), null);

  const unknownStore = resolveStoreLotteryEngine({ storeId: 'store_new_unconfigured', storesList: [] });
  assert.strictEqual(unknownStore.ok, false);
  assert.strictEqual(unknownStore.jurisdiction, null);
  assert.strictEqual(unknownStore.engine, null);
  assert.strictEqual(unknownStore.code, 'STORE_JURISDICTION_UNCONFIGURED');

  assert.throws(
    () => requireLotteryEngine({ storeId: 'store_new_unconfigured', storesList: [] }),
    (err) => err && err.code === 'STORE_JURISDICTION_UNCONFIGURED'
  );
});

console.log('\n=== GROUP 2: GEORGIA ENGINE ISOLATION (AMIGO) ===');

test('2.1: Georgia engine parses GA formats with 7-digit zero-padded book identity', () => {
  const ga1917 = parseStoreLotteryBarcode('1917-0037510-023', [], 'GA', 'store_amigo');
  assert.strictEqual(ga1917.isValid, true);
  assert.strictEqual(ga1917.jurisdiction, 'GA');
  assert.strictEqual(ga1917.gameNumber, '1917');
  assert.strictEqual(ga1917.packNumber, '0037510');
  assert.strictEqual(ga1917.ticketNumber, 23);

  const ga1910 = parseStoreLotteryBarcode('19100016624001', [], 'GA', 'store_amigo');
  assert.strictEqual(ga1910.isValid, true);
  assert.strictEqual(ga1910.jurisdiction, 'GA');
  assert.strictEqual(ga1910.packNumber, '0016624');

  const gaUpc = parseStoreLotteryBarcode('738562019081', [], 'GA', 'store_amigo');
  assert.strictEqual(gaUpc.isValid, true);
  assert.strictEqual(gaUpc.isLotteryUPC, true);
  assert.strictEqual(gaUpc.jurisdiction, 'GA');
});

test('2.2: Georgia engine strictly rejects SC-only tickets & SC UPC without silent cross-state fallback', () => {
  const scInputs = [
    '1705-002921-5-069 (080)',
    '1714-045114-6-002 (027)',
    '1684-345553-4-004 (025)',
    '1670-019869-3-000(149)',
    '17140451146002',
    '17050029215069080',
    '833283017051'
  ];
  for (const code of scInputs) {
    const res = parseStoreLotteryBarcode(code, [], 'GA', 'store_amigo');
    assert.strictEqual(res.isValid, false, `Expected GA engine to reject SC barcode ${code}`);
    assert.strictEqual(res.wrongJurisdiction, true, `Expected wrongJurisdiction flag for ${code}`);
    assert.strictEqual(res.expectedJurisdiction, 'GA');
    assert.strictEqual(res.detectedJurisdiction, 'SC');
  }
});

test('2.3: Georgia engine resolves overlapping game #1691 cleanly to GA catalog without ambiguity', () => {
  const g = findStoreLotteryGame('1691', [], 'GA', 'store_amigo');
  assert.ok(g, '1691 must resolve in GA catalog');
  const parsed = parseStoreLotteryBarcode('1691-0041234-005', [], 'GA', 'store_amigo');
  assert.strictEqual(parsed.isValid, true);
  assert.strictEqual(parsed.jurisdiction, 'GA');
  assert.strictEqual(parsed.isCollision, false);
  assert.strictEqual(parsed.packNumber, '0041234');
});

test('2.4: Georgia behavior on all 18 SC CSV-added numbers (7 shared SAMPLE_GAMES + 11 others + GA customGames) is unchanged', () => {
  const shared7 = [
    ['1648', 'EPIC RICHES', 10, 30],
    ['1658', 'PLAYERS CLUB', 10, 30],
    ['1660', '$100 $200 OR $300', 10, 30],
    ['1669', 'WINNING SPREE', 10, 30],
    ['1672', 'TREASURE HUNT', 3, 100],
    ['1680', 'TENFOLD LUCKY', 10, 30],
    ['1692', 'ULTIMATE MILLIONS', 20, 30]
  ];
  const scAdded11 = ['1578', '1613', '1626', '1666', '1667', '1668', '1681', '1694', '1700', '1716', '1722'];

  for (const [num, gaName, gaPrice, gaPackSize] of shared7) {
    const gFound = findStoreLotteryGame(num, [], 'GA', 'store_amigo');
    assert.strictEqual(gFound?.name, gaName, `GA catalog ${num} must stay ${gaName}`);
    assert.strictEqual(gFound?.price, gaPrice);
    assert.strictEqual(gFound?.packSize, gaPackSize);
    const parsedDash = parseStoreLotteryBarcode(`${num}-0012345-005`, [], 'GA', 'store_amigo');
    assert.strictEqual(parsedDash.isValid, true);
    assert.strictEqual(parsedDash.jurisdiction, 'GA');
    assert.strictEqual(parsedDash.isCollision, false);
    assert.strictEqual(parsedDash.gameName, gaName);
    assert.strictEqual(parsedDash.price, gaPrice);
    assert.strictEqual(parsedDash.packSize, gaPackSize);
    assert.strictEqual(parsedDash.packNumber, '0012345');

    const gaCustom = [{ id: `cg_${num}`, gameNumber: num, barcodePrefix: num, name: `CUSTOM GA ${num}`, price: 5, packSize: 60, jurisdiction: 'GA' }];
    const parsedCustom = parseStoreLotteryBarcode(`${num}-0012345-005`, gaCustom, 'GA', 'store_amigo');
    assert.strictEqual(parsedCustom.isValid, true);
    assert.strictEqual(parsedCustom.jurisdiction, 'GA');
    assert.strictEqual(parsedCustom.gameName, `CUSTOM GA ${num}`);
    assert.strictEqual(parsedCustom.price, 5);
    assert.strictEqual(parsedCustom.packSize, 60);
  }

  for (const num of scAdded11) {
    assert.strictEqual(findStoreLotteryGame(num, [], 'GA', 'store_amigo'), null, `SC-added ${num} must NOT pollute GA catalog`);
    const parsedCont = parseStoreLotteryBarcode(`${num}0012345005`, [], 'GA', 'store_amigo');
    assert.strictEqual(parsedCont.isValid, true);
    assert.strictEqual(parsedCont.jurisdiction, 'GA');
    assert.strictEqual(parsedCont.isCollision, false);
    assert.strictEqual(parsedCont.game, null);
    assert.strictEqual(parsedCont.packNumber, '0012345');

    const gaCustom = [{ id: `cg_${num}`, gameNumber: num, barcodePrefix: num, name: `CUSTOM GA ${num}`, price: 7, packSize: 50, jurisdiction: 'GA' }];
    const parsedCustom = parseStoreLotteryBarcode(`${num}-0012345-005`, gaCustom, 'GA', 'store_amigo');
    assert.strictEqual(parsedCustom.isValid, true);
    assert.strictEqual(parsedCustom.jurisdiction, 'GA');
    assert.strictEqual(parsedCustom.gameName, `CUSTOM GA ${num}`);
    assert.strictEqual(parsedCustom.price, 7);
    assert.strictEqual(parsedCustom.packSize, 50);
  }
});

console.log('\n=== GROUP 3: SOUTH CAROLINA ENGINE ISOLATION (ANISH) ===');

test('3.1: South Carolina engine parses SCEL printed tickets with 6-digit book + check digit', () => {
  const sc1705 = parseStoreLotteryBarcode('1705-002921-5-069 (080)', [], 'SC', 'store_anish');
  assert.strictEqual(sc1705.isValid, true);
  assert.strictEqual(sc1705.jurisdiction, 'SC');
  assert.strictEqual(sc1705.gameNumber, '1705');
  assert.strictEqual(sc1705.packNumber, '002921');
  assert.strictEqual(sc1705.checkCode, '5');
  assert.strictEqual(sc1705.ticketNumber, 69);
  assert.strictEqual(sc1705.rawSuffix, '(080)');

  const sc1684 = parseStoreLotteryBarcode('1684-345553-4-004 (025)', [], 'SC', 'store_anish');
  assert.strictEqual(sc1684.isValid, true);
  assert.strictEqual(sc1684.packNumber, '345553');
  assert.strictEqual(sc1684.packSize, 30);
});

test('3.2: South Carolina engine strictly rejects GA-only games, GA 7-digit tickets, and GA UPC', () => {
  const gaInputs = [
    '1917-0037510-023',
    '1910-0016624-001',
    '19100016624001',
    '738562019081'
  ];
  for (const code of gaInputs) {
    const res = parseStoreLotteryBarcode(code, [], 'SC', 'store_anish');
    assert.strictEqual(res.isValid, false, `Expected SC engine to reject GA barcode ${code}`);
  }
  assert.strictEqual(findStoreLotteryGame('1917', [], 'SC', 'store_anish'), null);
  assert.strictEqual(findStoreLotteryGame('1910', [], 'SC', 'store_anish'), null);
  assert.strictEqual(findStoreLotteryGame('1705', [], 'SC', 'store_anish')?.gameNumber, '1705');
});

test('3.4: Ohio is a separate state: Ohio, Georgia and South Carolina tickets are never read in another state', () => {
  const T = { GA: '1883-1234567-010', SC: '1647-123456-9-010', OH: '1108-0157745-029-0' };
  const N = { GA: 'Georgia', SC: 'South Carolina', OH: 'Ohio' };
  for (const store of ['GA', 'SC', 'OH']) for (const from of ['GA', 'SC', 'OH']) {
    const r = parseStoreLotteryBarcode(T[from], [], store);
    assert.strictEqual(r.isValid, store === from, `${from} ticket in ${store} store`);
    if (store !== from && (store === 'OH' || from === 'OH')) {
      assert.strictEqual(r.error, `Invalid Ticket: ${N[from]} game #${T[from].slice(0, 4)} is not valid for ${store === 'OH' ? 'an' : 'a'} ${N[store]} store.`);
    }
  }
  assert.strictEqual(resolveStoreLotteryEngine({ storeId: 'store_ohio_one', explicitJurisdiction: 'OH' }).bookDigits, 7);
});

test('3.3: Unconfigured store blocks all barcode scanning cleanly', () => {
  const rGa = parseStoreLotteryBarcode('1917-0037510-023', [], null, 'store_unknown');
  const rSc = parseStoreLotteryBarcode('1705-002921-5-069 (080)', [], null, 'store_unknown');
  assert.strictEqual(rGa.isValid, false);
  assert.strictEqual(rGa.isConfigurationError, true);
  assert.strictEqual(rGa.code, 'STORE_JURISDICTION_UNCONFIGURED');
  assert.strictEqual(rSc.isValid, false);
  assert.strictEqual(rSc.isConfigurationError, true);
});

console.log('\n=== GROUP 4: PACK FORMATTING, MATCHING, CUSTOM GAMES & STATE LIFECYCLE ===');

test('4.1: State formatting & matching isolate GA 7-digit and SC 6-digit books', () => {
  assert.strictEqual(formatStorePackNumber('0016624', '', 'GA', 'store_amigo'), '0016624');
  assert.strictEqual(formatStorePackNumber('002921', '', 'SC', 'store_anish'), '002921');
  assert.strictEqual(formatStorePackNumber({ packNumber: '002921', jurisdiction: 'SC' }, '', 'SC', 'store_anish'), '002921');

  assert.strictEqual(matchStoreLotteryPack('0016624', '0016625', [], 'GA', 'store_amigo'), false);
  assert.strictEqual(matchStoreLotteryPack('0016624', '0016624', [], 'GA', 'store_amigo'), true);
  assert.strictEqual(matchStoreLotteryPack('002921', '002921', [], 'SC', 'store_anish'), true);
  assert.strictEqual(
    isStrictPackCollision({ packNumber: '002921', jurisdiction: 'SC' }, { packNumber: '002921', jurisdiction: 'GA' }, [], null),
    false
  );
  assert.strictEqual(extractStorePackNumber({ jurisdiction: 'SC', basePackNumber: '002921', packNumber: '002921' }, '', '', 'SC', 'store_anish'), '002921');
  assert.strictEqual(extractStorePackNumber({ jurisdiction: 'GA', basePackNumber: '001662', checkCode: '4', packNumber: '0016624' }, '', '', 'GA', 'store_amigo'), '0016624');
});

test('4.2: Custom games and Settings catalog stay isolated per state', () => {
  const scCustom = { id: 'sc9001', name: 'Palmetto Cash', barcodePrefix: '9001', jurisdiction: 'SC', price: 5, packSize: 60 };
  const gaCustom = { id: 'g9002', name: 'Peach Cash', barcodePrefix: '9002', jurisdiction: 'GA', price: 5, packSize: 60 };
  assert.strictEqual(isCustomGameAllowedForEngine(scCustom, 'SC'), true);
  assert.strictEqual(isCustomGameAllowedForEngine(scCustom, 'GA'), false);
  assert.strictEqual(isCustomGameAllowedForEngine(gaCustom, 'GA'), true);
  assert.strictEqual(isCustomGameAllowedForEngine(gaCustom, 'SC'), false);

  assert.strictEqual(findStoreLotteryGame('9001', [scCustom, gaCustom], 'GA', 'store_amigo'), null);
  assert.strictEqual(findStoreLotteryGame('9002', [scCustom, gaCustom], 'SC', 'store_anish'), null);

  const scSettings = getSettingsGamesList({ lotteryJurisdiction: 'SC', customGames: [scCustom, gaCustom] });
  assert.ok(scSettings.some(g => g.gameNumber === '1705'), 'SC settings should show SCEL game 1705');
  assert.ok(!scSettings.some(g => g.gameNumber === '1770'), 'SC settings must not show GA game 1770');
  assert.ok(scSettings.some(g => g.gameNumber === '9001'));
  assert.ok(!scSettings.some(g => g.gameNumber === '9002'));

  const gaSettings = getSettingsGamesList({ lotteryJurisdiction: 'GA', customGames: [scCustom, gaCustom] });
  assert.ok(!gaSettings.some(g => g.gameNumber === '1705'), 'GA settings must not show SC-only 1705');
  assert.ok(gaSettings.some(g => g.gameNumber === '9002'));
  assert.ok(!gaSettings.some(g => g.gameNumber === '9001'));
});

test('4.3: loadState heals stale GA flag on store_anish to SC and keeps unmapped store unconfigured', () => {
  const anishKey = getStoreStorageKey('store_anish');
  localStorage.setItem(anishKey, JSON.stringify({
    storeId: 'store_anish',
    storeName: 'ANISH STORE',
    lotteryJurisdiction: 'GA',
    slots: []
  }));
  const loadedAnish = loadState('store_anish');
  assert.strictEqual(loadedAnish.lotteryJurisdiction, 'SC');

  const unmappedClean = getCleanEmptyState({ storeId: 'store_custom_unmapped' });
  assert.strictEqual(unmappedClean.lotteryJurisdiction, null);
  assert.strictEqual(SCEL_GAMES.length > 0 && SAMPLE_GAMES.length >= 27, true);
});

test('4.4: Inventory and Day Report respect per-state pack calculations cleanly', () => {
  const scState = {
    storeId: 'store_anish',
    lotteryJurisdiction: 'SC',
    storeName: 'ANISH STORE',
    storeAddress: 'South Carolina, USA',
    cashierName: 'Anish',
    inStockInventory: [{ id: 's1', packNumber: '002921', gameName: 'LIGHT UP THE SEASON', price: 2, packSizeNum: 150, status: 'IN_STOCK', jurisdiction: 'SC', boxNumber: 4 }],
    inventory: [{ packNumber: '002921', status: 'STORED', jurisdiction: 'SC' }],
    slots: [{ boxNumber: 4, status: 'ACTIVE', gameName: 'LIGHT UP THE SEASON', gameId: 'sc1705', barcodePrefix: '1705', packNumber: '002921', jurisdiction: 'SC', price: 2, packSize: 150, startTicket: 69, currentTicket: 74, isCountdown: false }],
    soldOutThisShift: [],
    shiftHistory: []
  };
  const inv = getInventoryScreenData(scState);
  assert.strictEqual(inv.inStockItems.length, 0);
  const rpt = getScreenDayReportData(scState);
  assert.strictEqual(rpt.lotteryJurisdiction, 'SC');
  assert.strictEqual(rpt.totalTickets, 5);
  assert.strictEqual(rpt.totalInstantSales, 10);
});

console.log(`\nGA / SC SEPARATION SUITE: Passed: ${passed}, Failed: ${failed}`);
if (failed > 0) process.exit(1);
