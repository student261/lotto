import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  parseLotteryBarcode,
  extractAuthoritativePackNumber,
  getZeroPaddedFullPackNumber,
  recoverSevenDigitPackFromSlot,
  isPackNumberMatch,
  isStrictPackCollision,
  getSavedPackJurisdiction,
  setActiveBookDigits
} from '../src/data.js';
import {
  parseStoreLotteryBarcode,
  extractStorePackNumber,
  matchStoreLotteryPack
} from '../src/lotteryEngine.js';

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`  ✓ PASS: ${name}`);
}

console.log('=== CLIENT ISSUE 1: FALSE PACK CONFLICTS ACCEPTANCE SUITE ===');

// ---------------------------------------------------------------------------
// 1. Unit / Parser / Helper Tests
// ---------------------------------------------------------------------------
test('Unit 1: All 6 client packs preserve full 7-digit GA identity across continuous & delimited formats', () => {
  const cases = [
    ['19100016624013', '1910', '0016624', 13],
    ['1910-0016624-013', '1910', '0016624', 13],
    ['1910-001662-4-013', '1910', '0016624', 13],
    ['191000166240135420963119', '1910', '0016624', 13],
    ['19100016625047', '1910', '0016625', 47],
    ['1910-0016625-047', '1910', '0016625', 47],
    ['19170037510023', '1917', '0037510', 23],
    ['1917-0037510-023', '1917', '0037510', 23],
    ['1917-003751-0-023', '1917', '0037510', 23],
    ['19170037511017', '1917', '0037511', 17],
    ['1917-0037511-017', '1917', '0037511', 17],
    ['19040011707000', '1904', '0011707', 0],
    ['1904-0011707-000', '1904', '0011707', 0],
    ['19040025565026', '1904', '0025565', 26],
    ['1904-0025565-026', '1904', '0025565', 26]
  ];
  for (const [bc, game, pack, tix] of cases) {
    const p = parseStoreLotteryBarcode(bc, [], 'GA', 'store_amigo');
    assert.strictEqual(p.isValid, true, `${bc} valid`);
    assert.strictEqual(p.jurisdiction, 'GA', `${bc} jur`);
    assert.strictEqual(p.gameNumber, game, `${bc} game`);
    assert.strictEqual(p.packNumber, pack, `${bc} pack`);
    assert.strictEqual(p.ticketNumber, tix, `${bc} tix`);
    assert.strictEqual(extractStorePackNumber(p, bc, '', 'GA', 'store_amigo'), pack, `${bc} extractStorePackNumber`);
  }
});

test('Unit 2: Three-segment pack-only barcodes (GGGG-PPPPPP-C) parse as 7-digit pack manifests, not tickets', () => {
  const manifestCases = [
    ['1910-001662-4', '1910', '0016624', '001662', '4'],
    ['1910-001662-5', '1910', '0016625', '001662', '5'],
    ['1917-003751-0', '1917', '0037510', '003751', '0'],
    ['1917-003751-1', '1917', '0037511', '003751', '1'],
    ['1904-001170-7', '1904', '0011707', '001170', '7'],
    ['1904-002556-5', '1904', '0025565', '002556', '5']
  ];
  for (const [bc, game, pack7, base6, chk] of manifestCases) {
    const p = parseStoreLotteryBarcode(bc, [], 'GA', 'store_amigo');
    assert.strictEqual(p.isValid, true, `${bc} valid`);
    assert.strictEqual(p.isPackBarcode, true, `${bc} isPackBarcode`);
    assert.strictEqual(p.gameNumber, game, `${bc} game`);
    assert.strictEqual(p.basePackNumber, base6, `${bc} base6`);
    assert.strictEqual(p.checkCode, chk, `${bc} checkCode`);
    assert.strictEqual(p.packNumber, pack7, `${bc} packNumber`);
    assert.strictEqual(p.ticketNumber, null, `${bc} ticketNumber is null`);
  }
  // 1670-019869-3 compatibility preserved
  const compat = parseLotteryBarcode('1670-019869-3');
  assert.strictEqual(compat.isValid, true);
  assert.strictEqual(compat.isPackBarcode, true);
  assert.strictEqual(compat.basePackNumber, '019869');
  assert.strictEqual(compat.packNumber, '019869-3');
  assert.strictEqual(compat.checkCode, '3');
  assert.strictEqual(compat.displayBarcode, '1670-019869-3');
});

test('Unit 3: Sibling 7-digit packs stay distinct while exact same pack matches strictly; SC 6-digit stays 6 digits', () => {
  assert.strictEqual(matchStoreLotteryPack('0016624', '0016625', [], 'GA', 'store_amigo'), false);
  assert.strictEqual(matchStoreLotteryPack('0037510', '0037511', [], 'GA', 'store_amigo'), false);
  assert.strictEqual(matchStoreLotteryPack('0011707', '0025565', [], 'GA', 'store_amigo'), false);
  assert.strictEqual(matchStoreLotteryPack('0016624', '1910-0016624-013', [], 'GA', 'store_amigo'), true);
  assert.strictEqual(matchStoreLotteryPack('0037510', '1917-0037510-023', [], 'GA', 'store_amigo'), true);

  // Incomplete 6-digit legacy never blocks distinct 7-digit pack
  assert.strictEqual(isStrictPackCollision({ packNumber: '001662' }, '0016624'), false);
  assert.strictEqual(isStrictPackCollision({ packNumber: '001662' }, '0016625'), false);
  assert.strictEqual(isStrictPackCollision({ packNumber: '003751' }, '0037510'), false);
  assert.strictEqual(isStrictPackCollision({ packNumber: '003751' }, '0037511'), false);

  // Hash prefix and SC preserved
  assert.strictEqual(getZeroPaddedFullPackNumber('#001662-4'), '0016624');
  const sc = parseStoreLotteryBarcode('1705-002921-5-069 (080)', [], 'SC', 'store_anish');
  assert.strictEqual(sc.jurisdiction, 'SC');
  assert.strictEqual(sc.packNumber, '002921');
  assert.strictEqual(matchStoreLotteryPack('002921', '002921', [], 'SC', 'store_anish'), true);
});

test('Unit 4: Reliable 7-digit legacy recovery from metadata & barcode history before treating as incomplete', () => {
  assert.strictEqual(recoverSevenDigitPackFromSlot({ packNumber: '001662', basePackNumber: '001662', checkDigit: '4' }), '0016624');
  assert.strictEqual(recoverSevenDigitPackFromSlot({ packNumber: '001662', standardBarcode: '19100016624013' }), '0016624');
  assert.strictEqual(recoverSevenDigitPackFromSlot({ packNumber: '003751', displayBarcode: '1917-003751-0-023 (006)' }), '0037510');
  assert.strictEqual(recoverSevenDigitPackFromSlot({ packNumber: '003751', soldBarcodes: ['19170037511017'] }), '0037511');
  assert.strictEqual(recoverSevenDigitPackFromSlot({ packNumber: '001662' }), '');
  // getSavedPackJurisdiction respects strict legacy isolation
  globalThis.window = globalThis.window || {};
  globalThis.window.state = {
    slots: [{ boxNumber: 4, gameNumber: 'Game 1910', barcodePrefix: '1910', packNumber: '001662', jurisdiction: 'SC' }],
    inStockInventory: [],
    inventory: []
  };
  assert.strictEqual(getSavedPackJurisdiction('0016625', '1910'), null);
});

// ---------------------------------------------------------------------------
// 2. Real-Browser E2E Tests (Run if Chrome + POS_BASE_URL available)
// ---------------------------------------------------------------------------
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const POS_BASE_URL = process.env.POS_BASE_URL;

if (POS_BASE_URL && fs.existsSync(CHROME)) {
  console.log('\n--- Running Browser Acceptance Checks against', POS_BASE_URL, '---');
  const CDP_PORT = 9897;
  const profileDir = mkdtempSync(join(tmpdir(), 'chrome-issue1-e2e-'));
  const chrome = spawn(CHROME, [
    `--remote-debugging-port=${CDP_PORT}`,
    `--user-data-dir=${profileDir}`,
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--window-size=1366,900',
    POS_BASE_URL
  ], { stdio: 'ignore' });

  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  let ws;
  try {
    let targets = null;
    for (let i = 0; i < 40; i++) {
      try {
        targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json`)).json();
        if (targets?.find(t => t.type === 'page')) break;
      } catch {}
      await sleep(250);
    }
    const page = targets?.find(t => t.type === 'page');
    if (!page) throw new Error('Chrome CDP target unavailable');
    ws = new WebSocket(page.webSocketDebuggerUrl);
    let msgId = 1;
    const pending = new Map();
    ws.onmessage = e => {
      const m = JSON.parse(e.data);
      if (m.id && pending.has(m.id)) {
        pending.get(m.id)(m.result);
        pending.delete(m.id);
      }
    };
    await new Promise(r => ws.onopen = r);

    async function evalJs(expression) {
      const id = msgId++;
      const res = await new Promise(resolve => {
        pending.set(id, resolve);
        ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, returnByValue: true, awaitPromise: true } }));
      });
      if (res?.exceptionDetails) {
        throw new Error(res.exceptionDetails.exception?.description || JSON.stringify(res.exceptionDetails));
      }
      return res?.result?.value;
    }

    for (let i = 0; i < 40; i++) {
      if (await evalJs(`typeof window.processScannedBarcode === 'function' && Boolean(window.state)`)) break;
      await sleep(250);
    }

    // Browser Test 1: Receive Packs preserves full 7-digit packs for all 6 packs & detects true duplicates
    const rpRes = await evalJs(`(() => {
      window.state.slots.forEach(s => { s.status = 'EMPTY'; s.packNumber = null; s.needsActivation = false; });
      window.state.inStockInventory = [];
      window.state.lotteryJurisdiction = 'GA';
      window.state.storeId = 'store_amigo';
      window.showReceivePacksView();
      const addedPacks = [];
      for (const bc of [
        '19100016624013',
        '19100016625047',
        '19170037510023',
        '19170037511017',
        '19040011707000',
        '19040025565026'
      ]) {
        window.handleReceivePackBarcode(bc);
        const inpVal = document.getElementById('rpPackNumberInput')?.value;
        document.getElementById('rpAddToDeliveryBtn')?.click();
        addedPacks.push({ bc, inpVal });
      }
      const rows = Array.from(document.querySelectorAll('#rpDeliveryTableBody tr')).map(tr => tr.textContent.trim());
      // Try exact duplicate of Box 4 pack (19100016624014) -> must NOT increase row count
      window.handleReceivePackBarcode('19100016624014');
      document.getElementById('rpAddToDeliveryBtn')?.click();
      const rowsAfterDup = document.querySelectorAll('#rpDeliveryTableBody tr').length;
      document.getElementById('rpConfirmDeliveryBtn')?.click();
      const savedPacks = (window.state.inStockInventory || []).map(p => ({ game: p.barcodePrefix, pack: p.packNumber }));
      window.showSellCounterView();
      return { addedPacks, rowCount: rows.length, rowsAfterDup, savedPacks };
    })()`);
    console.log('  Browser Test 1 (Receive Packs):', JSON.stringify(rpRes));
    assert.strictEqual(rpRes.addedPacks.length, 6);
    assert.strictEqual(rpRes.addedPacks[0].inpVal, '0016624');
    assert.strictEqual(rpRes.addedPacks[1].inpVal, '0016625');
    assert.strictEqual(rpRes.addedPacks[2].inpVal, '0037510');
    assert.strictEqual(rpRes.addedPacks[3].inpVal, '0037511');
    assert.strictEqual(rpRes.rowCount, 6);
    assert.strictEqual(rpRes.rowsAfterDup, 6, 'Exact duplicate pack must be rejected from batch');
    for (const p of ['0016624', '0016625', '0037510', '0037511', '0011707', '0025565']) {
      assert.ok(rpRes.savedPacks.some(x => x.pack === p), `Saved pack ${p} present in inStockInventory`);
    }
    passed++;
    console.log('  ✓ PASS: Browser Test 1 (Receive Packs preserves all 6 distinct 7-digit packs & blocks duplicate)');

    // Browser Test 2: Receive Book keypad accepts 7 digits for GA and handles 3-segment 1910-001662-4
    const rbRes = await evalJs(`(() => {
      window.state.inStockInventory = [];
      document.getElementById('navInventory')?.click();
      document.getElementById('invBtnAddNewBook')?.click();
      const clickKey = k => document.querySelector(\`#rbKeypadGrid .kk[data-key="\${k}"]\`)?.click();
      for (const k of ['1', '9', '1', '0']) clickKey(k);
      for (const k of ['0', '0', '1', '6', '6', '2']) clickKey(k);
      const focusAfter6 = document.getElementById('rbTargetLabel')?.textContent?.trim();
      clickKey('4');
      const packAfter7 = document.getElementById('rbPackInput')?.value;
      const focusAfter7 = document.getElementById('rbTargetLabel')?.textContent?.trim();
      const errMsg6 = document.getElementById('rbMsgErrText')?.textContent?.trim();
      document.getElementById('rbSaveBtn')?.click();
      // Now test 3-segment pack-only barcode 1910-001662-5
      document.getElementById('invBtnAddNewBook')?.click();
      window.processScannedBarcode('1910-001662-5');
      const packAfter3Seg = document.getElementById('rbPackInput')?.value;
      const errAfter3Seg = document.getElementById('rbMsgErr')?.style.display;
      document.getElementById('rbSaveBtn')?.click();
      const saved = window.state.inStockInventory.map(p => p.packNumber);
      document.getElementById('navSellCounter')?.click();
      return { focusAfter6, packAfter7, focusAfter7, errMsg6, packAfter3Seg, errAfter3Seg, saved };
    })()`);
    console.log('  Browser Test 2 (Receive Book keypad & 3-segment):', JSON.stringify(rbRes));
    assert.strictEqual(rbRes.focusAfter6, 'Pack #', 'Keypad must stay on Pack # after 6th digit for Georgia');
    assert.strictEqual(rbRes.packAfter7, '0016624', 'Keypad accepts 7th digit');
    assert.strictEqual(rbRes.focusAfter7, 'Start ticket', 'Keypad advances to Start ticket after 7th digit');
    assert.strictEqual(rbRes.packAfter3Seg, '0016625');
    assert.ok(rbRes.saved.includes('0016624') && rbRes.saved.includes('0016625'), 'Both 0016624 and 0016625 saved');
    passed++;
    console.log('  ✓ PASS: Browser Test 2 (Receive Book 7-digit keypad + 3-segment pack barcode)');

    // Browser Test 3: All 6 boxes active simultaneously, same pack rejected in another box, legacy 6d End/Normal Shift safe
    const boxRes = await evalJs(`(() => {
      window.state.slots.forEach(s => { s.status = 'EMPTY'; s.packNumber = null; s.needsActivation = false; s.scannedBarcodes = []; });
      window.state.inStockInventory = [];
      window.state.soldOutThisShift = [];
      window.state.shiftStatus = 'IN_PROGRESS';

      const assign = (box, bc, game, price, size) =>
        window.handleSetBoxForTicket(box, bc, { id: 'g' + game, name: 'Game ' + game, price, packSize: size, barcodePrefix: game }, null, 'Game ' + game, price, size);

      const ok4 = assign(4, '19100016624013', '1910', 2, 150);
      const ok11 = assign(11, '19100016625047', '1910', 2, 150);
      const ok42 = assign(42, '19170037510023', '1917', 10, 30);
      const ok44 = assign(44, '19170037511017', '1917', 10, 30);
      const ok13 = assign(13, '19040011707000', '1904', 2, 150);
      const ok15 = assign(15, '19040025565026', '1904', 2, 150);
      const dupBox5 = assign(5, '1910-0016624-014', '1910', 2, 150);

      const getPack = b => window.state.slots.find(s => s.boxNumber === b)?.packNumber;
      const packs = { b4: getPack(4), b11: getPack(11), b42: getPack(42), b44: getPack(44), b13: getPack(13), b15: getPack(15) };

      // Test incomplete legacy 6-digit Box 20 (001662) in Normal & End Shift against distinct 1910-0016625-047 (when Box 11 removed)
      const s11 = window.state.slots.find(s => s.boxNumber === 11);
      s11.status = 'EMPTY'; s11.packNumber = null; s11.scannedBarcodes = [];
      const s20 = window.state.slots.find(s => s.boxNumber === 20);
      Object.assign(s20, { status: 'ACTIVE', gameId: '1910', barcodePrefix: '1910', gameName: 'Game 1910', price: 2, packSize: 150, packNumber: '001662', startTicket: 0, currentTicket: 0, scannedBarcodes: [], scannedInEndShift: false });

      window.state.lastScannedSlot = null;
      window.processScannedBarcode('19100016625047');
      const detailsOpenNormal = Boolean(document.getElementById('setTicketDetailsModal')?.open);
      document.getElementById('setTicketDetailsModal')?.close();
      const s20HijackedNormal = window.state.lastScannedSlot === 20;

      // End shift with recoverable Box 21 (packNumber: '001662', scannedBarcodes: ['1910-0016624-013']) vs unrecoverable Box 20 ('001662')
      const s4 = window.state.slots.find(s => s.boxNumber === 4);
      s4.status = 'EMPTY'; s4.packNumber = null; s4.scannedBarcodes = [];
      const s21 = window.state.slots.find(s => s.boxNumber === 21);
      Object.assign(s21, { status: 'ACTIVE', gameId: '1910', barcodePrefix: '1910', gameName: 'Game 1910', price: 2, packSize: 150, packNumber: '001662', startTicket: 13, currentTicket: 13, scannedBarcodes: ['1910-0016624-013'], scannedInEndShift: false });
      window.state.shiftStatus = 'SCANNING_END_SHIFT';
      window.processScannedBarcode('19100016624020');
      const s21Verified = s21.scannedInEndShift === true && s21.currentTicket === 20;

      window.processScannedBarcode('19100016625047');
      const esSetBoxOpenForNew = Boolean(document.getElementById('endShiftNewBookPopup')?.open);
      document.getElementById('btnEsNbLater')?.click();
      const s20HijackedEndShift = s20.scannedInEndShift === true;

      return {
        ok4, ok11, ok42, ok44, ok13, ok15, dupBox5,
        packs,
        detailsOpenNormal, s20HijackedNormal, s21Verified, esSetBoxOpenForNew, s20HijackedEndShift
      };
    })()`);
    console.log('  Browser Test 3 (Boxes, Duplicate Block & Legacy Shifts):', JSON.stringify(boxRes));
    assert.strictEqual(boxRes.ok4 && boxRes.ok11 && boxRes.ok42 && boxRes.ok44 && boxRes.ok13 && boxRes.ok15, true, 'All 6 distinct packs assigned without conflict');
    assert.deepStrictEqual(boxRes.packs, { b4: '0016624', b11: '0016625', b42: '0037510', b44: '0037511', b13: '0011707', b15: '0025565' }, 'All 6 boxes hold exact full 7-digit pack numbers');
    assert.strictEqual(boxRes.dupBox5, false, 'Exact same pack (0016624) must be rejected when assigning to another box');
    assert.strictEqual(boxRes.detailsOpenNormal, true, 'Normal Shift opens new ticket flow instead of hijacking legacy Box 20');
    assert.strictEqual(boxRes.s20HijackedNormal, false);
    assert.strictEqual(boxRes.s21Verified, true, 'Recoverable 6d+history Box 21 verifies 0016624 in End Shift');
    assert.strictEqual(boxRes.esSetBoxOpenForNew, true, 'End Shift treats 0016625 as a new replacement book rather than hijacking unrecoverable 001662 Box 20');
    assert.strictEqual(boxRes.s20HijackedEndShift, false);
    passed++;
    console.log('  ✓ PASS: Browser Test 3 (Boxes 4/11/42/44/13/15 + Duplicate Guard + Shift Safeguards)');

    // Browser Test 4: Move / Return / In-Stock Assign preserve sibling 7-digit pack while managing legacy 6-digit item cleanly
    const cleanupRes = await evalJs(`(() => {
      window.state.shiftStatus = 'IN_PROGRESS';
      window.state.slots.forEach(s => { s.status = 'EMPTY'; s.packNumber = null; s.needsActivation = false; s.scannedBarcodes = []; });
      window.state.inStockInventory = [
        { id: 'stk_4', gameName: 'Game 1910', gameNumber: 'Game 1910', barcodePrefix: '1910', packNumber: '0016624', price: 2, packSize: '150 tickets', packSizeNum: 150, status: 'IN_STOCK', boxNumber: null, position: '000', jurisdiction: 'GA' },
        { id: 'stk_11', gameName: 'Game 1910', gameNumber: 'Game 1910', barcodePrefix: '1910', packNumber: '0016625', price: 2, packSize: '150 tickets', packSizeNum: 150, status: 'IN_STOCK', boxNumber: null, position: '000', jurisdiction: 'GA' },
        { id: 'stk_leg', gameName: 'Game 1910', gameNumber: 'Game 1910', barcodePrefix: '1910', packNumber: '001662', price: 2, packSize: '150 tickets', packSizeNum: 150, status: 'IN_STOCK', boxNumber: null, position: '000', jurisdiction: 'GA' }
      ];
      // Assign stk_leg into Box 7 via openInStockDetailModal
      window.openInStockDetailModal(window.state.inStockInventory[2]);
      document.querySelector('#boxMovePickChips .chip[data-box="7"]')?.click();
      document.getElementById('btnExecuteMoveBox')?.click();
      const remainingAfterLegAssign = window.state.inStockInventory.map(p => p.packNumber);

      // Assign stk_4 (0016624) into Box 4 via openInStockDetailModal
      const item4 = window.state.inStockInventory.find(p => p.packNumber === '0016624');
      window.openInStockDetailModal(item4);
      document.querySelector('#boxMovePickChips .chip[data-box="4"]')?.click();
      document.getElementById('btnExecuteMoveBox')?.click();
      const remainingAfter4Assign = window.state.inStockInventory.map(p => p.packNumber);

      return { remainingAfterLegAssign, remainingAfter4Assign };
    })()`);
    console.log('  Browser Test 4 (In-Stock Assign Cleanup):', JSON.stringify(cleanupRes));
    assert.ok(cleanupRes.remainingAfterLegAssign.includes('0016624') && cleanupRes.remainingAfterLegAssign.includes('0016625') && !cleanupRes.remainingAfterLegAssign.includes('001662'),
      'Assigning legacy 6d item cleans only legacy item without deleting 0016624 or 0016625');
    assert.ok(cleanupRes.remainingAfter4Assign.includes('0016625') && !cleanupRes.remainingAfter4Assign.includes('0016624'),
      'Assigning 0016624 removes only 0016624 and keeps sibling 0016625');
    passed++;
    console.log('  ✓ PASS: Browser Test 4 (Move/Assign inventory cleanup preserves distinct 7-digit sibling)');
  } finally {
    try { ws?.close(); } catch {}
    try { chrome.kill(); } catch {}
    try { rmSync(profileDir, { recursive: true, force: true }); } catch {}
  }
}

setActiveBookDigits(6);
console.log(`\n=== PASSED: ${passed} / ${passed} tests ===`);
