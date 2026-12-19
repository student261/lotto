import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  formatDisplayPackNumber,
  getActiveBookDigits,
  setActiveBookDigits
} from '../src/data.js';
import { formatSouthCarolinaPackNumber, findSouthCarolinaCatalogGame } from '../src/scel.js';
import {
  formatStorePackNumber,
  isGeorgiaOnlyLegacyRecord,
  normalizeInventoryGameNumberLabel,
  resolveInventoryRecordGameNumber
} from '../src/lotteryEngine.js';
import { getInventoryScreenData } from '../src/inventoryData.js';

const storageMap = new Map();
if (typeof globalThis.localStorage === 'undefined') {
  globalThis.localStorage = {
    getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
    setItem: (k, v) => storageMap.set(k, String(v)),
    removeItem: (k) => storageMap.delete(k),
    clear: () => storageMap.clear()
  };
}

const STORES = [
  { id: 'store_amigo', name: 'AMIGO FOOD MART', totalBoxes: 65, lotteryJurisdiction: 'GA' },
  { id: 'store_anish', name: 'ANISH STORE', totalBoxes: 65, lotteryJurisdiction: 'SC' },
  { id: 'store_sc_extra', name: 'PALMETTO MART', totalBoxes: 48, lotteryJurisdiction: 'SC' }
];
globalThis.localStorage.setItem('lotto_stores_list', JSON.stringify(STORES));

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const API_PORT = 3099;
const VITE_PORT = 5199;
const CDP_PORT = 9369;
const BASE_URL = `http://127.0.0.1:${VITE_PORT}`;
const API_URL = `http://127.0.0.1:${API_PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let passed = 0;
function check(name, fn) {
  fn();
  passed++;
  console.log(`  PASS: ${name}`);
}

console.log('=== SC INVENTORY DISPLAY & PACK IDENTITY CORRECTION SUITE ===');
console.log('\n--- Part A: Unit Tests (Formatting, Classification, Game Numbers, Display Dedupe) ---');

check('1. Authoritative SC formatting renders 6 digits (leading zeros preserved) despite stale GA item metadata', () => {
  const sc1706StaleGa = {
    gameNumber: '1706',
    gameName: 'Scratch-Off Game',
    packNumber: '0157830',
    jurisdiction: 'GA'
  };
  assert.strictEqual(formatStorePackNumber(sc1706StaleGa, '---', 'GA', 'store_anish', STORES), '015783');
  assert.strictEqual(formatStorePackNumber(sc1706StaleGa, '---', 'GA', 'store_sc_extra', STORES), '015783');
  assert.strictEqual(formatStorePackNumber({ gameNumber: '1714', packNumber: '045114', jurisdiction: 'GA' }, '---', 'SC', 'store_anish', STORES), '045114');
  assert.strictEqual(formatStorePackNumber({ gameNumber: '1684', packNumber: '345553' }, '---', 'SC', 'store_anish', STORES), '345553');
  assert.strictEqual(formatStorePackNumber({ gameNumber: '1618', packNumber: '047212' }, '---', 'SC', 'store_anish', STORES), '047212');
  assert.strictEqual(formatSouthCarolinaPackNumber('0016180472120009'), '047212');
  // Original stored object fields remain untouched
  assert.strictEqual(sc1706StaleGa.packNumber, '0157830');
  assert.strictEqual(sc1706StaleGa.jurisdiction, 'GA');
});

check('2. Georgia store keeps full 7-digit pack numbers unchanged', () => {
  setActiveBookDigits(7);
  assert.strictEqual(formatStorePackNumber({ gameNumber: '1898', packNumber: '0019424', jurisdiction: 'GA' }, '---', 'GA', 'store_amigo', STORES), '0019424');
  assert.strictEqual(formatStorePackNumber({ gameNumber: '1917', packNumber: '0037510', jurisdiction: 'GA' }, '---', 'GA', 'store_amigo', STORES), '0037510');
  assert.strictEqual(formatDisplayPackNumber({ gameNumber: '1898', packNumber: '0019424', jurisdiction: 'GA' }), '0019424');
  setActiveBookDigits(6);
  assert.strictEqual(formatDisplayPackNumber({ gameNumber: '1706', packNumber: '0157830', jurisdiction: 'GA' }), '015783');
  assert.strictEqual(getActiveBookDigits(), 6);
});

check('3. GA-only legacy games (1898 Cross Word, Xtreme Bucks) are flagged without converting to SC or truncating', () => {
  const rec1898 = { gameName: 'CROSS WORD', gameNumber: '1898', packNumber: '0019424', jurisdiction: 'GA' };
  const recXtreme = { gameName: 'Xtreme Bucks', packNumber: '003856' };
  const rec1706 = { gameName: 'Scratch-Off Game', gameNumber: '1706', packNumber: '0157830', jurisdiction: 'GA' };
  const recUnknown = { gameName: 'Scratch-Off Game', packNumber: '123456' };

  assert.strictEqual(isGeorgiaOnlyLegacyRecord(rec1898, [], 'SC'), true);
  assert.strictEqual(isGeorgiaOnlyLegacyRecord(recXtreme, [], 'SC'), true);
  assert.strictEqual(isGeorgiaOnlyLegacyRecord(rec1706, [], 'SC'), false);
  assert.strictEqual(findSouthCarolinaCatalogGame('1898'), null);
  assert.strictEqual(findSouthCarolinaCatalogGame('1828'), null);

  assert.strictEqual(formatStorePackNumber(rec1898, '---', 'SC', 'store_anish', STORES), '0019424');
  assert.strictEqual(resolveInventoryRecordGameNumber(recXtreme, [], 'GA'), '1828');
  assert.strictEqual(normalizeInventoryGameNumberLabel(recXtreme, [], 'SC'), 'Game 1828');
  assert.strictEqual(normalizeInventoryGameNumberLabel({ gameNumber: 'Game 1714' }, [], 'SC'), 'Game 1714');
  assert.strictEqual(normalizeInventoryGameNumberLabel(recUnknown, [], 'SC'), 'Game —');
});

check('4. getInventoryScreenData collapses SC 1706 duplicate (stale GA 0157830 + SC 015783) cleanly without mutating state', () => {
  const rawState = {
    storeId: 'store_anish',
    lotteryJurisdiction: 'GA', // stale flag should be overridden by store_anish -> SC
    customGames: [],
    inStockInventory: [
      { id: 'cw1', gameName: 'CROSS WORD', gameNumber: '1898', packNumber: '0019424', jurisdiction: 'GA', price: 3, packSizeNum: 100, status: 'IN_STOCK' },
      { id: 's1714', gameName: '25 TIMES LUCKY', gameNumber: 'Game 1714', packNumber: '045114', jurisdiction: 'SC', checkDigit: '6', price: 2, packSizeNum: 150, status: 'IN_STOCK' },
      { id: 's1684', gameName: 'HIT $500', gameNumber: '1684', packNumber: '345553', checkDigit: '1', price: 10, packSizeNum: 30, status: 'IN_STOCK' },
      { id: 's1706_a', gameName: 'Scratch-Off Game', gameNumber: '1706', packNumber: '0157830', jurisdiction: 'GA', price: 5, packSizeNum: 60, status: 'IN_STOCK' },
      { id: 's1706_b', gameName: 'HOLIDAY SURPRISE!', gameNumber: '1706', packNumber: '015783', checkDigit: '2', packCombined: '015783-2', jurisdiction: 'SC', price: 5, packSizeNum: 60, status: 'IN_STOCK' },
      { id: 'xb', gameName: 'Xtreme Bucks', packNumber: '003856', price: 2, packSizeNum: 150, status: 'IN_STOCK' },
      { id: 's1618', gameName: 'IN THE GREEN', gameNumber: '1618', packNumber: '047212', price: 5, packSizeNum: 60, status: 'IN_STOCK' },
      // Distinct check digit pack with same 6-digit pack must NOT collapse!
      { id: 'distinct_chk', gameName: '25 TIMES LUCKY', gameNumber: '1714', packNumber: '045114', checkDigit: '9', packCombined: '045114-9', jurisdiction: 'SC', price: 2, packSizeNum: 150, status: 'IN_STOCK' }
    ],
    inventory: [
      { gameName: 'Scratch-Off Game', gameNumber: '1706', packNumber: '0157830', jurisdiction: 'GA', price: 5, packSize: 60, status: 'STORED' }
    ],
    pendingTickets: [
      { status: 'PENDING_SETUP', gameName: 'Scratch-Off Game', gameNumber: '1706', packNumber: '0157830', ticketPrice: 5, barcode: '1706-015783-2-000' }
    ],
    slots: [],
    soldOutThisShift: [],
    partialTakeOuts: []
  };
  const beforeSnapshot = JSON.stringify(rawState);
  const inv = getInventoryScreenData(rawState, 'in_stock', '');

  // Stored state arrays must not be deleted or rewritten
  assert.strictEqual(JSON.stringify(rawState), beforeSnapshot);
  assert.strictEqual(rawState.inStockInventory[3].packNumber, '0157830');
  assert.strictEqual(rawState.inStockInventory[4].packCombined, '015783-2');

  const rows1706 = inv.inStockItems.filter(it => it.resolvedGameNumber === '1706');
  assert.strictEqual(rows1706.length, 1, `1706 should collapse to 1 row (got ${rows1706.length})`);
  assert.strictEqual(rows1706[0].displayPackNumber, '015783');
  assert.strictEqual(rows1706[0].gameName, 'HOLIDAY SURPRISE!');
  assert.strictEqual(rows1706[0].checkDigit, '2');

  const rows1714 = inv.inStockItems.filter(it => it.resolvedGameNumber === '1714');
  assert.strictEqual(rows1714.length, 2, 'Distinct explicit SC checkDigits (6 vs 9) must stay separate');

  const row1898 = inv.inStockItems.find(it => it.resolvedGameNumber === '1898');
  assert.strictEqual(row1898.displayPackNumber, '0019424');
  assert.strictEqual(row1898.crossStateIncompatible, true);

  const rowXtreme = inv.inStockItems.find(it => it.gameName === 'Xtreme Bucks');
  assert.strictEqual(rowXtreme.gameNumberLabel, 'Game 1828');
  assert.strictEqual(rowXtreme.crossStateIncompatible, true);

  const row1714First = rows1714[0];
  assert.strictEqual(row1714First.gameNumberLabel, 'Game 1714');

  // Unknown game without ID or catalog match renders safe 'Game —' placeholder, never 'Game undefined'
  const unknownInv = getInventoryScreenData({
    storeId: 'store_anish',
    lotteryJurisdiction: 'SC',
    inStockInventory: [{ id: 'u1', gameName: 'Mystery Scratcher', packNumber: '555666', price: 2, packSizeNum: 150, status: 'IN_STOCK' }],
    slots: [],
    soldOutThisShift: [],
    partialTakeOuts: []
  }, 'in_stock', '');
  assert.strictEqual(unknownInv.inStockItems[0].gameNumberLabel, 'Game —');

  // Search by normalized 6-digit pack '015783' finds 1706
  const search1706 = getInventoryScreenData(rawState, 'in_stock', '015783');
  assert.strictEqual(search1706.items.length, 1);
  assert.strictEqual(search1706.items[0].displayPackNumber, '015783');
});

// -----------------------------------------------------------------------------
// Part B: Headless Chrome CDP Verification (Admin Store Switch, SC Inventory UI, Receive Book, GA Regression)
// -----------------------------------------------------------------------------
console.log('\n--- Part B: Isolated Chrome CDP End-to-End POS Verification ---');
const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lotto-sc-inv-data-'));
const chromeProfileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lotto-sc-inv-chrome-'));
let backend = null;
let vite = null;
let chrome = null;
let ws = null;

async function waitForHttp(url, timeoutMs = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await fetch(url);
      if (r.ok || r.status === 401) return true;
    } catch { }
    await sleep(200);
  }
  return false;
}

try {
  fs.writeFileSync(path.join(tempDataDir, 'admin_state.json'), JSON.stringify({
    admins: [],
    stores: STORES.map(s => ({ ...s, storeId: s.id, storeName: s.name, status: 'APPROVED' })),
    catalog: []
  }, null, 2));

  backend = spawn(process.execPath, ['server.js'], {
    env: { ...process.env, NO_SERVER_LISTEN: 'false', PORT: String(API_PORT), DATA_DIR: tempDataDir, IS_TEST_BACKEND: 'true', DB_NAME: 'jackpotlo_test', NODE_ENV: 'test' },
    stdio: 'ignore'
  });
  vite = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--port', String(VITE_PORT), '--strictPort'], {
    env: { ...process.env, VITE_PORT: String(VITE_PORT), VITE_API_TARGET: API_URL },
    stdio: 'ignore'
  });

  assert.equal(await waitForHttp(`${API_URL}/api/health`, 15000), true, 'Isolated API ready');
  assert.equal(await waitForHttp(`${BASE_URL}/app/?bypass_login=1`, 20000), true, 'Isolated Vite ready');

  chrome = spawn(CHROME, [
    `--remote-debugging-port=${CDP_PORT}`,
    `--user-data-dir=${chromeProfileDir}`,
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--window-size=1440,900',
    `${BASE_URL}/app/?bypass_login=1`
  ], { stdio: 'ignore' });

  let page = null;
  for (let i = 0; i < 40; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json`)).json();
      page = list.find(t => t.type === 'page');
      if (page) break;
    } catch { }
    await sleep(250);
  }
  assert.ok(page, 'Chrome CDP page ready');

  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise(res => ws.onopen = res);
  let seq = 1;
  const cbs = new Map();
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && cbs.has(msg.id)) {
      cbs.get(msg.id)(msg.result);
      cbs.delete(msg.id);
    }
  };
  const send = (method, params = {}) => new Promise(res => {
    const id = seq++;
    cbs.set(id, res);
    ws.send(JSON.stringify({ id, method, params }));
  });
  const evalJs = async (expression) => {
    const res = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (res?.exceptionDetails) {
      throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'CDP eval error');
    }
    return res?.result?.value;
  };
  await send('Runtime.enable');

  for (let i = 0; i < 40; i++) {
    const ready = await evalJs(`typeof window.switchStore === 'function' && typeof window.renderInventoryView === 'function'`);
    if (ready) break;
    await sleep(250);
  }

  // Seed admin session + both store_amigo (GA) and store_anish (SC with screenshot-like mixed/duplicate records)
  const scResult = await evalJs(`(() => {
    localStorage.setItem('lotto_stores_list', JSON.stringify([
      { id: 'store_amigo', name: 'AMIGO FOOD MART', totalBoxes: 65, lotteryJurisdiction: 'GA' },
      { id: 'store_anish', name: 'ANISH STORE', totalBoxes: 65, lotteryJurisdiction: 'SC' }
    ]));
    sessionStorage.setItem('lotto_session_user', JSON.stringify({ role: 'SUPER_ADMIN', isAdmin: true, signInName: 'super_admin' }));

    const amigoState = {
      storeId: 'store_amigo',
      lotteryJurisdiction: 'GA',
      shiftStatus: 'IN_PROGRESS',
      customGames: [],
      inStockInventory: [
        { id: 'ga1', gameName: 'CROSS WORD', gameNumber: '1898', packNumber: '0019424', jurisdiction: 'GA', price: 3, packSizeNum: 100, status: 'IN_STOCK' },
        { id: 'ga2', gameName: 'CASH POP', gameNumber: '1917', packNumber: '0037510', jurisdiction: 'GA', price: 5, packSizeNum: 60, status: 'IN_STOCK' }
      ],
      slots: [],
      soldOutThisShift: [],
      partialTakeOuts: []
    };
    localStorage.setItem('lotto_track_pos_data_v3_store_amigo', JSON.stringify(amigoState));

    const anishState = {
      storeId: 'store_anish',
      lotteryJurisdiction: 'GA', // stale flag to ensure switchStore overrides to SC!
      shiftStatus: 'IN_PROGRESS',
      customGames: [],
      inStockInventory: [
        { id: 'cw', gameName: 'CROSS WORD', gameNumber: '1898', packNumber: '0019424', jurisdiction: 'GA', price: 3, packSizeNum: 100, status: 'IN_STOCK' },
        { id: 'g1714', gameName: '25 TIMES LUCKY', gameNumber: 'Game 1714', packNumber: '045114', jurisdiction: 'SC', price: 2, packSizeNum: 150, status: 'IN_STOCK' },
        { id: 'g1684', gameName: 'HIT $500', gameNumber: '1684', packNumber: '345553', jurisdiction: 'SC', price: 10, packSizeNum: 30, status: 'IN_STOCK' },
        { id: 'g1706_1', gameName: 'Scratch-Off Game', gameNumber: '1706', packNumber: '0157830', jurisdiction: 'GA', price: 5, packSizeNum: 60, status: 'IN_STOCK' },
        { id: 'g1706_2', gameName: 'Scratch-Off Game', gameNumber: '1706', packNumber: '0157830', jurisdiction: 'GA', price: 5, packSizeNum: 60, status: 'IN_STOCK' },
        { id: 'xb', gameName: 'Xtreme Bucks', packNumber: '003856', price: 2, packSizeNum: 150, status: 'IN_STOCK' },
        { id: 'g1618', gameName: 'IN THE GREEN', gameNumber: '1618', packNumber: '047212', price: 5, packSizeNum: 60, status: 'IN_STOCK' }
      ],
      slots: [],
      soldOutThisShift: [],
      partialTakeOuts: []
    };
    localStorage.setItem('lotto_track_pos_data_v3_store_anish', JSON.stringify(anishState));

    // Start in GA, then switch as Admin to SC (store_anish)
    window.switchStore('store_amigo');
    const gaPacks = Array.from(document.querySelectorAll('#invTableBody .td-inv-pack')).map(e => e.textContent.trim());
    document.getElementById('navInventory')?.click();
    const gaInvPacks = Array.from(document.querySelectorAll('#invTableBody .td-inv-pack')).map(e => e.textContent.trim());

    window.switchStore('store_anish');
    document.getElementById('navInventory')?.click();
    const rows = Array.from(document.querySelectorAll('#invTableBody tr.inv-clickable-row')).map(tr => ({
      title: tr.querySelector('.game-title')?.textContent?.trim(),
      gameNum: tr.querySelector('.game-num')?.textContent?.trim(),
      pack: tr.querySelector('.td-inv-pack')?.textContent?.trim(),
      rawAttr: tr.getAttribute('data-pack-num')
    }));

    // Verify detail modal shows 6 digits for 1706
    const row1706 = Array.from(document.querySelectorAll('#invTableBody tr.inv-clickable-row')).find(tr => tr.textContent.includes('015783'));
    row1706?.click();
    const detailSub = document.getElementById('boxDetailSubtitle')?.textContent?.trim() || '';
    document.getElementById('boxAdjustModal')?.close();

    // Verify search filter #invSearchInput finds 1706 by normalized 6-digit pack '015783'
    const invSearch = document.getElementById('invSearchInput');
    invSearch.value = '015783';
    invSearch.dispatchEvent(new Event('input', { bubbles: true }));
    const searchedPacks = Array.from(document.querySelectorAll('#invTableBody .td-inv-pack')).map(e => e.textContent.trim());
    invSearch.value = '';
    invSearch.dispatchEvent(new Event('input', { bubbles: true }));

    // Verify stored array remained unmutated in storage/state
    const storedCount = (window.state.inStockInventory || []).length;
    const stored1706Raw = (window.state.inStockInventory || []).find(x => x.id === 'g1706_1')?.packNumber;

    return {
      jurAfterSwitch: window.state.lotteryJurisdiction,
      gaInvPacks,
      rows,
      detailSub,
      searchedPacks,
      storedCount,
      stored1706Raw
    };
  })()`);

  check('5. Admin GA->SC store switch updates Inventory > In Stock immediately with 6d SC packs & no duplicate 1706', () => {
    assert.deepStrictEqual(scResult.gaInvPacks, ['0019424', '0037510']);
    assert.strictEqual(scResult.jurAfterSwitch, 'SC');
    assert.strictEqual(scResult.rows.length, 6, `Expected 6 collapsed rows (got ${scResult.rows.length})`);
    const textDump = JSON.stringify(scResult.rows);
    assert.ok(!textDump.includes('Game undefined'), 'Never render Game undefined');
    assert.ok(!textDump.includes('Game Game '), 'Never double-prefix Game Game');
    const r1706 = scResult.rows.filter(r => r.gameNum === 'Game 1706');
    assert.strictEqual(r1706.length, 1);
    assert.strictEqual(r1706[0].pack, '015783');
    const rXb = scResult.rows.find(r => r.title.includes('Xtreme Bucks'));
    assert.strictEqual(rXb.gameNum, 'Game 1828');
    assert.ok(rXb.title.includes('Legacy GA'));
    const rCw = scResult.rows.find(r => r.gameNum === 'Game 1898');
    assert.strictEqual(rCw.pack, '0019424');
    assert.ok(rCw.title.includes('Legacy GA'));
    assert.ok(scResult.detailSub.includes('Pack 015783'), `Detail modal shows 6d pack (got "${scResult.detailSub}")`);
    assert.deepStrictEqual(scResult.searchedPacks, ['015783']);
    assert.strictEqual(scResult.storedCount, 7, 'Stored inStockInventory records remain preserved');
    assert.strictEqual(scResult.stored1706Raw, '0157830', 'Stored 1706 raw field untouched');
  });

  // Receive Book in SC: rejects 7-digit manual entry; accepts scanned 6-digit SC with separate checkDigit
  const rbTest = await evalJs(`(() => {
    document.getElementById('invBtnAddNewBook')?.click();
    const gid = document.getElementById('rbGidInput');
    const pack = document.getElementById('rbPackInput');
    const save = document.getElementById('rbSaveBtn');
    const err = document.getElementById('rbMsgErrText');

    gid.value = '1705';
    gid.dispatchEvent(new Event('input', { bubbles: true }));
    pack.value = '0157830';
    pack.dispatchEvent(new Event('input', { bubbles: true }));
    const blocked7 = {
      disabled: Boolean(save?.disabled),
      errText: err?.textContent?.trim() || ''
    };

    // Now scan valid 6-digit SCEL barcode 1705-002921-5-000(080)
    const code = document.getElementById('rbCodeInput');
    code.value = '1705-002921-5-000(080)';
    document.getElementById('rbReadBtn')?.click();
    const afterScan = {
      packVal: pack.value,
      disabled: Boolean(save?.disabled)
    };
    save?.click();
    const saved = (window.state.inStockInventory || []).find(p => p.packNumber === '002921');
    return {
      blocked7,
      afterScan,
      savedPack: saved?.packNumber,
      savedCheckDigit: saved?.checkDigit,
      savedCombined: saved?.packCombined
    };
  })()`);

  check('6. SC Receive Book blocks 7-digit manual pack number & saves scanned 6d pack with separate checkDigit', () => {
    assert.strictEqual(rbTest.blocked7.disabled, true);
    assert.ok(rbTest.blocked7.errText.includes('6 digits'));
    assert.strictEqual(rbTest.afterScan.packVal, '002921');
    assert.strictEqual(rbTest.afterScan.disabled, false);
    assert.strictEqual(rbTest.savedPack, '002921');
    assert.strictEqual(rbTest.savedCheckDigit, '5');
    assert.strictEqual(rbTest.savedCombined, '002921-5');
  });

  // Switch back to GA and ensure GA still renders 7 digits & accepts 7-digit Receive Book
  const gaSwitchBack = await evalJs(`(() => {
    window.switchStore('store_amigo');
    document.getElementById('navInventory')?.click();
    const packs = Array.from(document.querySelectorAll('#invTableBody .td-inv-pack')).map(e => e.textContent.trim());
    document.getElementById('invBtnAddNewBook')?.click();
    const gid = document.getElementById('rbGidInput');
    const pack = document.getElementById('rbPackInput');
    const save = document.getElementById('rbSaveBtn');
    gid.value = '1917';
    gid.dispatchEvent(new Event('input', { bubbles: true }));
    pack.value = '0037519';
    pack.dispatchEvent(new Event('input', { bubbles: true }));
    const canSave7 = !Boolean(save?.disabled);
    document.getElementById('receiveBookModernModal')?.close();
    return { jur: window.state.lotteryJurisdiction, packs, canSave7 };
  })()`);

  check('7. Admin switching SC -> GA restores 7-digit pack formatting and 7-digit Receive Book', () => {
    assert.strictEqual(gaSwitchBack.jur, 'GA');
    assert.deepStrictEqual(gaSwitchBack.packs, ['0019424', '0037510']);
    assert.strictEqual(gaSwitchBack.canSave7, true);
  });

  console.log(`\nALL SC INVENTORY DISPLAY & PACK IDENTITY TESTS PASSED (${passed} total)`);
} finally {
  if (ws) try { ws.close(); } catch { }
  if (chrome) try { chrome.kill(); } catch { }
  if (vite) try { vite.kill(); } catch { }
  if (backend) try { backend.kill(); } catch { }
  try { fs.rmSync(tempDataDir, { recursive: true, force: true }); } catch { }
  try { fs.rmSync(chromeProfileDir, { recursive: true, force: true }); } catch { }
}
