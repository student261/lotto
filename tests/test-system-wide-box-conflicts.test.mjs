import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  isStrictPackCollision,
  extractGeorgiaCanonicalPackIdentity,
  extractSouthCarolinaCanonicalPackIdentity,
  setActiveBookDigits
} from '../src/data.js';
import {
  getCanonicalPackIdentity,
  matchStoreLotteryPack,
  isLegacySixDigitWarningCandidate
} from '../src/lotteryEngine.js';
import { cleanPackNum } from '../inventoryService.js';

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`  ✓ PASS: ${name}`);
}

console.log('=== SYSTEM-WIDE PACK IDENTITY & BOX CONFLICT REGRESSION SUITE ===');

// ---------------------------------------------------------------------------
// 1. Canonical Pack Identity & Permanent Rules A-E (Engine Unit Checks)
// ---------------------------------------------------------------------------
test('Engine 1: GA canonical identity preserves 7-digit zero-padding & excludes ticket numbers', () => {
  setActiveBookDigits(7);
  const idA = getCanonicalPackIdentity('19100016624013', { jurisdiction: 'GA' });
  const idB = getCanonicalPackIdentity('1910-0016624-099', { jurisdiction: 'GA' });
  const idSibling = getCanonicalPackIdentity('19100016625047', { jurisdiction: 'GA' });
  const idLowZero = getCanonicalPackIdentity('1401-0000123-005', { jurisdiction: 'GA' });

  assert.strictEqual(idA.ok, true);
  assert.strictEqual(idA.jurisdiction, 'GA');
  assert.strictEqual(idA.gameNumber, '1910');
  assert.strictEqual(idA.canonicalPack, '0016624');
  assert.strictEqual(idA.canonicalPack, idB.canonicalPack, 'Ticket numbers must not alter pack identity');
  assert.strictEqual(idSibling.canonicalPack, '0016625');
  assert.notStrictEqual(idA.identityKey, idSibling.identityKey);
  assert.strictEqual(idLowZero.canonicalPack, '0000123', 'Leading zeros preserved');
});

test('Engine 2: Rule A-D — Same game diff pack & consecutive packs separate; diff game same pack allowed; same pack blocked', () => {
  const g1910p24 = { gameNumber: '1910', barcodePrefix: '1910', packNumber: '0016624', jurisdiction: 'GA' };
  const g1910p25 = { gameNumber: '1910', barcodePrefix: '1910', packNumber: '0016625', jurisdiction: 'GA' };
  const g1917p24 = { gameNumber: '1917', barcodePrefix: '1917', packNumber: '0016624', jurisdiction: 'GA' };
  const g1917p10 = { gameNumber: '1917', barcodePrefix: '1917', packNumber: '0037510', jurisdiction: 'GA' };
  const g1917p11 = { gameNumber: '1917', barcodePrefix: '1917', packNumber: '0037511', jurisdiction: 'GA' };

  assert.strictEqual(matchStoreLotteryPack(g1910p24, g1910p25, [], 'GA', 'store_amigo'), false, 'Consecutive packs must not conflict');
  assert.strictEqual(matchStoreLotteryPack(g1917p10, g1917p11, [], 'GA', 'store_amigo'), false, 'Consecutive 1917 packs must not conflict');
  assert.strictEqual(matchStoreLotteryPack(g1910p24, g1917p24, [], 'GA', 'store_amigo'), false, 'Rule C: Different games with identical pack numbers must not conflict');
  assert.strictEqual(matchStoreLotteryPack(g1910p24, '1910-0016624-099', [], 'GA', 'store_amigo'), true, 'Rule B: Exact same game+pack matches regardless of ticket #');
});

test('Engine 3: Rule E — Unrecoverable 6-digit legacy warns cleanly & never blocks 7-digit packs; recoverable recovers', () => {
  const unrecoverableLegacy = { boxNumber: 20, barcodePrefix: '1910', packNumber: '001662', jurisdiction: 'GA', scannedBarcodes: [] };
  const completeTarget = { gameNumber: '1910', barcodePrefix: '1910', packNumber: '0016625', jurisdiction: 'GA' };
  const recoverableLegacy = { boxNumber: 21, barcodePrefix: '1910', packNumber: '001662', scannedBarcodes: ['1910-0016624-013'], jurisdiction: 'GA' };

  assert.strictEqual(isStrictPackCollision(unrecoverableLegacy, completeTarget, [], 'GA'), false);
  assert.strictEqual(isLegacySixDigitWarningCandidate(unrecoverableLegacy, completeTarget, { jurisdiction: 'GA', storeId: 'store_amigo' }), true);
  assert.strictEqual(isStrictPackCollision(recoverableLegacy, '19100016624020', [], 'GA'), true);
  assert.strictEqual(isStrictPackCollision(recoverableLegacy, completeTarget, [], 'GA'), false);
});

test('Engine 4: SC 6-digit engine preserves leading zeros, game identity & checkDigit; GA/SC stay isolated', () => {
  const sc1 = extractSouthCarolinaCanonicalPackIdentity('1689-149582-6-023');
  const sc2 = extractSouthCarolinaCanonicalPackIdentity('1714-045114-6-002');
  const scDiffGameSamePack = { gameNumber: '1714', barcodePrefix: '1714', packNumber: '149582', checkDigit: '6', jurisdiction: 'SC' };
  const scDiffCheckDigit = { gameNumber: '1689', barcodePrefix: '1689', packNumber: '149582', checkDigit: '7', jurisdiction: 'SC' };
  const scLeadZeroTruncated = '14958';

  assert.strictEqual(sc1.canonicalPack, '149582');
  assert.strictEqual(sc1.gameNumber, '1689');
  assert.strictEqual(sc1.checkDigit, '6');
  assert.strictEqual(sc2.canonicalPack, '045114');
  assert.strictEqual(matchStoreLotteryPack(sc1, '1689-149582-6-016', [], 'SC', 'store_anish'), true);
  assert.strictEqual(matchStoreLotteryPack(sc1, '16891495820231', [], 'SC', 'store_anish'), true);
  assert.strictEqual(matchStoreLotteryPack(sc1, scDiffGameSamePack, [], 'SC', 'store_anish'), false, 'Rule C in SC');
  assert.strictEqual(matchStoreLotteryPack(sc1, scDiffCheckDigit, [], 'SC', 'store_anish'), false, 'Check digit mismatch in SC');
  assert.strictEqual(matchStoreLotteryPack(sc2, scLeadZeroTruncated, [], 'SC', 'store_anish'), false, 'Never strip leading zeros');
  assert.strictEqual(isStrictPackCollision({ packNumber: '0016624', jurisdiction: 'GA' }, sc1, [], 'GA'), false, 'No GA/SC cross-state collision');
});

test('Engine 5: Backend inventoryService.cleanPackNum preserves leading zeros', () => {
  assert.strictEqual(cleanPackNum('0016624'), '0016624');
  assert.strictEqual(cleanPackNum('001662-4'), '0016624');
  assert.strictEqual(cleanPackNum('045114'), '045114');
  assert.notStrictEqual(cleanPackNum('0000123'), cleanPackNum('00123'));
});

// ---------------------------------------------------------------------------
// 2. Full End-to-End Real Browser Suite (All 15 Workflows + GA/SC Isolation)
// ---------------------------------------------------------------------------
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const POS_BASE_URL = process.env.POS_BASE_URL;

if (POS_BASE_URL && fs.existsSync(CHROME)) {
  console.log('\n--- Running System-Wide Conflict Browser E2E against', POS_BASE_URL, '---');
  const CDP_PORT = 9896;
  const profileDir = mkdtempSync(join(tmpdir(), 'chrome-syswide-conflicts-'));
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

    async function send(method, params = {}) {
      const id = msgId++;
      return await new Promise(resolve => {
        pending.set(id, resolve);
        ws.send(JSON.stringify({ id, method, params }));
      });
    }

    async function evalJs(expression) {
      const res = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
      if (res?.exceptionDetails) {
        throw new Error(res.exceptionDetails.exception?.description || JSON.stringify(res.exceptionDetails));
      }
      return res?.result?.value;
    }

    async function waitForApp() {
      for (let i = 0; i < 60; i++) {
        try {
          if (await evalJs(`typeof window.processScannedBarcode === 'function' && Boolean(window.state)`)) return true;
        } catch (_) {}
        await sleep(250);
      }
      const diag = await evalJs(`({ href: location.href, readyState: document.readyState, hasProcess: typeof window.processScannedBarcode, hasState: Boolean(window.state) })`).catch(e => ({ err: e.message }));
      console.error('waitForApp timeout diag:', JSON.stringify(diag));
      return false;
    }
    assert.strictEqual(await waitForApp(), true, 'App loaded');

    // Browser Test 1: Set Box & Box Assignment across Boxes 4, 11, 42, 44, 13, 15, 28, 31 + Different-Game Same-Pack (Box 33) + Exact Duplicate Block (Box 5)
    const bt1 = await evalJs(`(() => {
      window.state.slots.forEach(s => { s.status = 'EMPTY'; s.packNumber = null; s.needsActivation = false; s.scannedBarcodes = []; s.barcodePrefix = ''; });
      window.state.inStockInventory = [];
      window.state.inventory = [];
      window.state.partialTakeOuts = [];
      window.state.soldOutThisShift = [];
      window.state.shiftStatus = 'IN_PROGRESS';
      window.state.lotteryJurisdiction = 'GA';
      window.state.storeId = 'store_amigo';

      const assign = (box, bc, game, price, size) =>
        window.handleSetBoxForTicket(box, bc, { id: 'g' + game, name: 'Game ' + game, price, packSize: size, barcodePrefix: game }, null, 'Game ' + game, price, size);

      const ok4 = assign(4, '19100016624013', '1910', 2, 150);
      const ok11 = assign(11, '19100016625047', '1910', 2, 150);
      const ok42 = assign(42, '19170037510023', '1917', 10, 30);
      const ok44 = assign(44, '19170037511017', '1917', 10, 30);
      const ok13 = assign(13, '19040011707000', '1904', 2, 150);
      const ok15 = assign(15, '19040025565026', '1904', 2, 150);
      const ok28 = assign(28, '14170670170005', '1417', 10, 30);
      const ok31 = assign(31, '14170670171009', '1417', 10, 30);
      // Different game (1917) with identical pack number (0016624) as Box 4 -> MUST SUCCEED
      const ok33DiffGameSamePack = assign(33, '19170016624001', '1917', 10, 30);
      // Exact duplicate of Box 4 -> MUST FAIL
      const dupBox5 = assign(5, '1910-0016624-099', '1910', 2, 150);

      window.saveState(window.state);
      const gp = b => window.state.slots.find(s => s.boxNumber === b)?.packNumber || null;
      return {
        ok4, ok11, ok42, ok44, ok13, ok15, ok28, ok31, ok33DiffGameSamePack, dupBox5,
        packs: { b4: gp(4), b11: gp(11), b42: gp(42), b44: gp(44), b13: gp(13), b15: gp(15), b28: gp(28), b31: gp(31), b33: gp(33), b5: gp(5) }
      };
    })()`);
    assert.strictEqual(bt1.ok4 && bt1.ok11 && bt1.ok42 && bt1.ok44 && bt1.ok13 && bt1.ok15 && bt1.ok28 && bt1.ok31 && bt1.ok33DiffGameSamePack, true, 'All distinct packs incl. diff-game same-pack succeed');
    assert.strictEqual(bt1.dupBox5, false, 'Exact same pack in Box 5 rejected');
    assert.strictEqual(bt1.packs.b5, null);
    assert.strictEqual(bt1.packs.b33, '0016624');
    passed++;
    console.log('  ✓ PASS: Browser Test 1 (All 6 client boxes + Boxes 28/31 + diff-game same-pack + duplicate rejection)');

    // Browser Test 2: Receive Packs, Receive Book, Updating Inventory & Add-to-In-Stock respect (jurisdiction, game, pack)
    const bt2 = await evalJs(`(() => {
      window.state.inStockInventory = [];
      window.state.inventory = [];
      window.showReceivePacksView();
      for (const bc of ['18350477937000', '18350477938000', '18880477937000']) {
        window.handleReceivePackBarcode(bc);
        document.getElementById('rpAddToDeliveryBtn')?.click();
      }
      // Duplicate of first batch pack -> blocked
      window.handleReceivePackBarcode('18350477937025');
      document.getElementById('rpAddToDeliveryBtn')?.click();
      const rpCount = document.querySelectorAll('#rpDeliveryTableBody tr').length;
      document.getElementById('rpConfirmDeliveryBtn')?.click();
      const afterRpStock = (window.state.inStockInventory || []).map(x => x.barcodePrefix + '/' + x.packNumber);
      window.showSellCounterView();

      // Receive Book with active Box 4 pack (1910 / 0016624) must reject active duplicate, allow 1908 / 0016624
      document.getElementById('navInventory')?.click();
      document.getElementById('invBtnAddNewBook')?.click();
      const clickKey = k => document.querySelector(\`#rbKeypadGrid .kk[data-key="\${k}"]\`)?.click();
      for (const k of ['1','9','1','0','0','0','1','6','6','2','4']) clickKey(k);
      const rbActiveErr = document.getElementById('rbMsgErrText')?.textContent?.trim() || '';
      document.getElementById('rbSaveBtn')?.click();
      const countAfterActiveDup = window.state.inStockInventory.length;

      document.getElementById('invBtnAddNewBook')?.click();
      for (const k of ['1','9','0','8','0','0','1','6','6','2','4']) clickKey(k);
      document.getElementById('rbSaveBtn')?.click();
      const saved1908 = window.state.inStockInventory.some(p => p.barcodePrefix === '1908' && p.packNumber === '0016624');
      document.getElementById('navSellCounter')?.click();

      // Updating Inventory + Add to In-Stock respect (jurisdiction, game, pack)
      window.state.inStockInventory = window.state.inStockInventory.filter(p => p.barcodePrefix === '1908');
      window.state.scannedInventoryPacks = [];
      window.setUpdatingInventoryMode(true);
      for (const bc of ['18350477939001', '18350477940001', '18880477939001', '18350477939015']) {
        window.handleUpdatingInventoryScan(bc);
      }
      const uiCount = window.state.scannedInventoryPacks.length;
      window.setUpdatingInventoryMode(false);
      window.addScannedTicketToInventory('19080037519005');
      const addToInvSaved = window.state.inStockInventory.some(p => p.barcodePrefix === '1908' && p.packNumber === '0037519');

      return { rpCount, afterRpStock, rbActiveErr, countAfterActiveDup, saved1908, uiCount, addToInvSaved };
    })()`);
    assert.strictEqual(bt2.rpCount, 3, 'Receive Packs allows consecutive & diff-game same-pack, blocks exact duplicate');
    assert.ok(bt2.rbActiveErr.includes('Box #4'), 'Receive Book detects active pack in Box #4');
    assert.strictEqual(bt2.saved1908, true, 'Receive Book allows same pack # on different game 1908');
    assert.strictEqual(bt2.uiCount, 3, 'Updating Inventory keeps 3 distinct packs and deduplicates repeat scan');
    assert.strictEqual(bt2.addToInvSaved, true, 'Add to In-Stock preserves complete 7-digit pack');
    passed++;
    console.log('  ✓ PASS: Browser Test 2 (Receive Packs, Receive Book, Updating Inventory & Add-to-In-Stock)');

    // Browser Test 3: Move Box, Swap Box, Return to Safe, Remove Box (excluding self & preserving canonical metadata)
    const bt3 = await evalJs(`(() => {
      // Open Box 28 (1417 / 0670170) adjust modal -> Move to empty Box 30
      window.openBoxAdjustModal(window.state.slots.find(s => s.boxNumber === 28));
      document.querySelector('#boxMovePickChips .chip[data-box="30"]')?.click();
      document.getElementById('btnExecuteMoveBox')?.click();
      const b28AfterMove = window.state.slots.find(s => s.boxNumber === 28);
      const b30AfterMove = window.state.slots.find(s => s.boxNumber === 30);
      const b28Empty = Boolean(b28AfterMove?.status === 'EMPTY' && !b28AfterMove?.packNumber);
      const b30MovedPack = b30AfterMove?.packNumber || null;
      const b30MovedJur = b30AfterMove?.jurisdiction || null;
      const b30MovedPrefix = b30AfterMove?.barcodePrefix || null;

      // Swap Box 30 (0670170) <-> Box 31 (0670171) via UI modal
      window.openBoxAdjustModal(b30AfterMove);
      document.getElementById('btnBoxSwitch')?.click();
      const swInp = document.getElementById('inputSwitchTargetBox');
      if (swInp) swInp.value = '31';
      document.getElementById('btnConfirmSwitchBox')?.click();
      const b30AfterSwap = window.state.slots.find(s => s.boxNumber === 30)?.packNumber;
      const b31AfterSwap = window.state.slots.find(s => s.boxNumber === 31)?.packNumber;

      // Return Box 31 (0670170) to In-Stock via Remove/Return tab
      const s31 = window.state.slots.find(s => s.boxNumber === 31);
      window.openBoxAdjustModal(s31);
      document.getElementById('tabBoxRemove')?.click();
      document.querySelector('#boxRemoveReasonChips .chip[data-reason="Returned"]')?.click();
      document.getElementById('btnExecuteRemoveBox')?.click();
      const b31AfterReturn = window.state.slots.find(s => s.boxNumber === 31);
      const b31Cleared = Boolean(b31AfterReturn?.status === 'EMPTY' && !b31AfterReturn?.jurisdiction && !b31AfterReturn?.packNumber);
      const returnedInStock = window.state.inStockInventory.find(p => p.packNumber === '0670170' && p.barcodePrefix === '1417');

      // Remove Box 30 (0670171) as Damaged
      const s30 = window.state.slots.find(s => s.boxNumber === 30);
      window.openBoxAdjustModal(s30);
      document.getElementById('tabBoxRemove')?.click();
      document.querySelector('#boxRemoveReasonChips .chip[data-reason="Damaged"]')?.click();
      document.getElementById('btnExecuteRemoveBox')?.click();
      const b30AfterDamaged = window.state.slots.find(s => s.boxNumber === 30);
      const b30Cleared = Boolean(b30AfterDamaged?.status === 'EMPTY' && !b30AfterDamaged?.packNumber);
      const ptoDamaged = (window.state.partialTakeOuts || []).find(p => p.packNumber === '0670171' && p.barcodePrefix === '1417');

      return {
        b28Empty,
        b30MovedPack,
        b30MovedJur,
        b30MovedPrefix,
        b30AfterSwap,
        b31AfterSwap,
        b31Cleared,
        returnedInStockOk: Boolean(returnedInStock && returnedInStock.jurisdiction === 'GA'),
        b30Cleared,
        ptoOk: Boolean(ptoDamaged && ptoDamaged.jurisdiction === 'GA')
      };
    })()`);
    assert.strictEqual(bt3.b28Empty, true);
    assert.strictEqual(bt3.b30MovedPack, '0670170');
    assert.strictEqual(bt3.b30MovedJur, 'GA');
    assert.strictEqual(bt3.b30MovedPrefix, '1417');
    assert.strictEqual(bt3.b30AfterSwap, '0670171');
    assert.strictEqual(bt3.b31AfterSwap, '0670170');
    assert.strictEqual(bt3.b31Cleared, true);
    assert.strictEqual(bt3.returnedInStockOk, true);
    assert.strictEqual(bt3.b30Cleared, true);
    assert.strictEqual(bt3.ptoOk, true);
    passed++;
    console.log('  ✓ PASS: Browser Test 3 (Move, Swap, Return to Safe, Remove preserve metadata & never self-conflict)');

    // Browser Test 4: Reload/Refresh + Start New Shift + Legacy 6-digit Non-Blocking Warning (Rule E) + SC Store Isolation
    await evalJs(`(async () => {
      // Seed unrecoverable 6-digit Box 20 before reload
      const s20 = window.state.slots.find(s => s.boxNumber === 20);
      Object.assign(s20, { status: 'ACTIVE', gameId: '1910', barcodePrefix: '1910', gameName: 'Legacy 1910', price: 2, packSize: 150, packNumber: '001662', startTicket: 0, currentTicket: 0, scannedBarcodes: [], jurisdiction: 'GA' });
      const sid = 'store_amigo';
      localStorage.setItem('lotto_current_store_id', sid);
      window.state.storeId = sid;
      window.state.lotteryJurisdiction = 'GA';
      window.saveState(window.state, sid);
      try {
        await fetch('/api/sync-pos-state?storeId=' + encodeURIComponent(sid), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-store-id': sid },
          body: JSON.stringify({ storeId: sid, state: window.state })
        });
      } catch (_) {}
    })()`);
    await send('Page.navigate', { url: 'about:blank' });
    await sleep(250);
    await send('Page.navigate', { url: POS_BASE_URL });
    await sleep(1000);
    assert.strictEqual(await waitForApp(), true, 'Reloaded cleanly');

    const bt4 = await evalJs(`(() => {
      const gp = b => window.state.slots.find(s => s.boxNumber === b)?.packNumber || null;
      const beforeNewShift = { b4: gp(4), b11: gp(11), b42: gp(42), b44: gp(44), b13: gp(13), b15: gp(15), b33: gp(33), b20: gp(20) };

      // Execute New Shift and verify all canonical identities remain intact
      window.executeStartNewShift('TestCashier', 100);
      const afterNewShift = { b4: gp(4), b11: gp(11), b42: gp(42), b44: gp(44), b13: gp(13), b15: gp(15), b33: gp(33), b20: gp(20) };

      // Scan 1910-0016629-055 (unassigned pack sharing 6 digits with Box 20 legacy '001662')
      window.__lastLegacyPackWarning = '';
      window.state.lastScannedSlot = null;
      window.processScannedBarcode('19100016629055');
      const detailsOpened = Boolean(document.getElementById('setTicketDetailsModal')?.open);
      document.getElementById('setTicketDetailsModal')?.close();
      const legacyWarn = window.__lastLegacyPackWarning || '';
      const s20Hijacked = window.state.lastScannedSlot === 20;

      // Switch to SC (Anish) and confirm SC 6-digit behavior + diff game same pack + duplicate reject
      localStorage.setItem('lotto_current_store_id', 'store_anish');
      window.state.storeId = 'store_anish';
      window.state.lotteryJurisdiction = 'SC';
      window.state.slots.forEach(s => { s.status = 'EMPTY'; s.packNumber = null; s.basePackNumber = null; s.packCombined = null; s.checkDigit = null; s.barcodePrefix = ''; s.jurisdiction = null; s.needsActivation = false; s.scannedBarcodes = []; });
      const sc1 = window.handleSetBoxForTicket(1, '1689-149582-6-023', { id: 'sc1689', name: 'Cash Money', price: 10, packSize: 30, barcodePrefix: '1689' }, null, 'Cash Money', 10, 30);
      const sc2 = window.handleSetBoxForTicket(2, '1714-045114-6-002', { id: 'sc1714', name: '25 Times Lucky', price: 20, packSize: 30, barcodePrefix: '1714' }, null, '25 Times Lucky', 20, 30);
      const sc3DiffGame = window.handleSetBoxForTicket(3, '1714-149582-6-001', { id: 'sc1714', name: '25 Times Lucky', price: 20, packSize: 30, barcodePrefix: '1714' }, null, '25 Times Lucky', 20, 30);
      const sc5Dup = window.handleSetBoxForTicket(5, '1689-149582-6-029', { id: 'sc1689', name: 'Cash Money', price: 10, packSize: 30, barcodePrefix: '1689' }, null, 'Cash Money', 10, 30);

      return {
        beforeNewShift,
        afterNewShift,
        detailsOpened,
        legacyWarn,
        s20Hijacked,
        sc1, sc2, sc3DiffGame, sc5Dup,
        scB1Pack: gp(1),
        scB2Pack: gp(2),
        scB3Pack: gp(3)
      };
    })()`);
    assert.strictEqual(bt4.beforeNewShift.b4, '0016624');
    assert.strictEqual(bt4.afterNewShift.b4, '0016624');
    assert.strictEqual(bt4.afterNewShift.b11, '0016625');
    assert.strictEqual(bt4.afterNewShift.b42, '0037510');
    assert.strictEqual(bt4.afterNewShift.b44, '0037511');
    assert.strictEqual(bt4.afterNewShift.b13, '0011707');
    assert.strictEqual(bt4.afterNewShift.b15, '0025565');
    assert.strictEqual(bt4.afterNewShift.b33, '0016624');
    assert.strictEqual(bt4.detailsOpened, true, 'Unrecognized complete 7-digit pack opens new details instead of legacy hijack');
    assert.strictEqual(bt4.s20Hijacked, false);
    assert.ok(bt4.legacyWarn.includes('Box #20') && bt4.legacyWarn.includes('001662'), 'Rule E warning emitted cleanly');
    assert.strictEqual(bt4.sc1 && bt4.sc2 && bt4.sc3DiffGame, true, 'SC 6-digit distinct boxes & diff-game same-pack allowed');
    assert.strictEqual(bt4.sc5Dup, false, 'SC exact duplicate rejected');
    assert.strictEqual(bt4.scB1Pack, '149582');
    assert.strictEqual(bt4.scB2Pack, '045114');
    assert.strictEqual(bt4.scB3Pack, '149582');
    passed++;
    console.log('  ✓ PASS: Browser Test 4 (Refresh + New Shift + Rule E legacy warning + SC 6-digit engine)');
  } finally {
    try { ws?.close(); } catch {}
    try { chrome.kill(); } catch {}
    try { rmSync(profileDir, { recursive: true, force: true }); } catch {}
  }
} else {
  console.log('\n[INFO] Skipping live Chrome checks (set POS_BASE_URL to run browser E2E)');
}

console.log(`\n=== PASSED: ${passed} tests ===`);
