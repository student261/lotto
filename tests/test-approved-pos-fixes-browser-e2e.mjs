import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 9898;
const POS_BASE_URL = process.env.POS_BASE_URL || 'http://127.0.0.1:5173/app/?bypass_login=1';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function run() {
  let passed = 0;
  let failed = 0;
  function assert(cond, msg) {
    if (cond) {
      passed++;
      console.log(`  ✓ PASS: ${msg}`);
    } else {
      failed++;
      console.error(`  ✗ FAIL: ${msg}`);
    }
  }

  const profileDir = mkdtempSync(join(tmpdir(), 'chrome-approved-pos-e2e-'));
  const chrome = spawn(CHROME, [
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${profileDir}`,
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--window-size=1366,900',
    POS_BASE_URL
  ], { stdio: 'ignore' });

  let ws;
  try {
    let targets = null;
    for (let i = 0; i < 30; i++) {
      try {
        const res = await fetch(`http://127.0.0.1:${PORT}/json`);
        targets = await res.json();
        if (targets?.find((t) => t.type === 'page')) break;
      } catch { }
      await sleep(250);
    }
    const page = targets?.find((t) => t.type === 'page');
    if (!page) throw new Error('Chrome CDP page target not available');

    ws = new WebSocket(page.webSocketDebuggerUrl);
    let msgId = 1;
    const pending = new Map();
    ws.onmessage = (e) => {
      const msg = JSON.parse(e.data);
      if (msg.id && pending.has(msg.id)) {
        pending.get(msg.id)(msg.result);
        pending.delete(msg.id);
      }
    };
    await new Promise((r) => (ws.onopen = r));

    async function evalJs(expression) {
      const id = msgId++;
      const res = await new Promise((resolve) => {
        pending.set(id, resolve);
        ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, returnByValue: true, awaitPromise: true } }));
      });
      if (res?.exceptionDetails) {
        throw new Error(res.exceptionDetails.exception?.description || JSON.stringify(res.exceptionDetails));
      }
      return res?.result?.value;
    }

    async function send(method, params = {}) {
      const id = msgId++;
      const res = await new Promise((resolve) => {
        pending.set(id, resolve);
        ws.send(JSON.stringify({ id, method, params }));
      });
      if (res?.exceptionDetails) {
        throw new Error(res.exceptionDetails.exception?.description || JSON.stringify(res.exceptionDetails));
      }
      return res;
    }

    async function realClick(selector) {
      const info = await evalJs(`(() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        if (!el) return { found: false };
        el.scrollIntoView({ block: 'center', inline: 'center' });
        const r = el.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) return { found: false, hidden: true };
        return { found: true, cx: r.left + r.width / 2, cy: r.top + r.height / 2 };
      })()`);
      if (!info?.found) return false;
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: info.cx, y: info.cy });
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: info.cx, y: info.cy, button: 'left', clickCount: 1 });
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: info.cx, y: info.cy, button: 'left', clickCount: 1 });
      await sleep(250);
      return true;
    }

    async function scanBarcodeViaKeyboard(code) {
      await evalJs(`(() => {
        const inp = document.getElementById('barcodeInput');
        if (inp) { inp.value = ''; inp.focus(); }
      })()`);
      for (const ch of code) {
        await send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch });
        await send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch });
        await sleep(8);
      }
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
      await sleep(300);
    }

    for (let i = 0; i < 40; i++) {
      const ready = await evalJs(`typeof window.processScannedBarcode === 'function' && Array.isArray(window.state?.slots) && window.state.slots.length >= 65`);
      if (ready) break;
      await sleep(250);
    }

    // Batch A: Boxes 42/44 and 4/11 distinct 7-digit packs & legacy 6-digit non-blocking
    const batchARes = await evalJs(`(() => {
      window.state.slots.forEach(s => { s.status = 'EMPTY'; s.packNumber = null; s.needsActivation = false; s.declaredOutThere = false; });
      window.state.inStockInventory = [];
      window.state.soldOutThisShift = [];
      window.state.shiftStatus = 'IN_PROGRESS';
      window.state.lotteryJurisdiction = 'GA';
      window.state.totalSlots = 65;

      // Setup Box 42 (1917-0037510) active & Box 4 (1910 legacy 001662) active
      const s42 = window.state.slots.find(s => s.boxNumber === 42);
      Object.assign(s42, { status: 'ACTIVE', gameId: 'g1917', barcodePrefix: '1917', gameName: 'Test 1917', price: 10, packSize: 30, packNumber: '0037510', startTicket: 0, currentTicket: 23, isCountdown: false });
      const s4 = window.state.slots.find(s => s.boxNumber === 4);
      Object.assign(s4, { status: 'ACTIVE', gameId: 'g1910', barcodePrefix: '1910', gameName: 'Test 1910', price: 10, packSize: 30, packNumber: '001662', startTicket: 0, currentTicket: 13, isCountdown: false });

      // Add Box 44 pack (0037511) & Box 11 pack (0016625) to Safe and assign them
      window.handleSetBoxForTicket(44, '1917-0037511-017', { id: 'g1917', name: 'Test 1917', price: 10, packSize: 30, barcodePrefix: '1917' }, null, 'Test 1917', 10, 30);
      const s44 = window.state.slots.find(s => s.boxNumber === 44);

      window.handleSetBoxForTicket(11, '1910-0016625-047', { id: 'g1910', name: 'Test 1910', price: 10, packSize: 30, barcodePrefix: '1910' }, null, 'Test 1910', 10, 30);
      const s11 = window.state.slots.find(s => s.boxNumber === 11);

      return {
        b42Pack: s42.packNumber,
        b44Status: s44.status,
        b44Pack: s44.packNumber,
        b4Pack: s4.packNumber,
        b11Status: s11.status,
        b11Pack: s11.packNumber
      };
    })()`);
    assert(batchARes.b44Status === 'ACTIVE' && batchARes.b44Pack === '0037511', `Box 44 active with distinct 0037511 alongside Box 42 0037510 (got ${JSON.stringify(batchARes)})`);
    assert(batchARes.b11Status === 'ACTIVE' && batchARes.b11Pack === '0016625', `Legacy 6-digit Box 4 (001662) does NOT block 7-digit Box 11 (0016625) (got ${JSON.stringify(batchARes)})`);

    // Batch B: Real browser End Shift -> scan pack -> real mouse clicks on Activate -> Cancel -> Re-open & Edit -> Box Assign -> New Shift return
    await evalJs(`(() => {
      window.state.slots.forEach(s => { s.status = 'EMPTY'; s.packNumber = null; s.needsActivation = false; s.declaredOutThere = false; });
      window.state.inStockInventory = [];
      window.state.inventory = [];
      window.state.soldOutThisShift = [];
      window.state.lotteryJurisdiction = 'GA';
      window.state.shiftStatus = 'IN_PROGRESS';
      const s1 = window.state.slots.find(s => s.boxNumber === 1);
      Object.assign(s1, { status: 'ACTIVE', gameId: 'g1417', barcodePrefix: '1417', gameName: '5X MONEY', price: 1, packSize: 300, packNumber: '0010010', startTicket: 0, currentTicket: 5 });
      window.renderHeaderAndMetrics();
      window.renderDispenserRack();
      window.renderSlotsRibbon();
    })()`);

    await realClick('#mainShiftActionBtn');
    const shiftStatusAfterClick = await evalJs(`window.state.shiftStatus`);
    assert(shiftStatusAfterClick === 'SCANNING_END_SHIFT', 'Clicking End Shift enters SCANNING_END_SHIFT mode');

    // Unknown uncatalogued valid GA ticket scanned during End Shift opens details modal without auto-activating
    await scanBarcodeViaKeyboard('19500055443000123456');
    const unknownRes = await evalJs(`({
      detailsOpenUnknown: Boolean(document.getElementById('setTicketDetailsModal')?.open),
      activeCountAfterUnknown: window.state.slots.filter(s => s.status === 'ACTIVE').length
    })`);
    await realClick('#btnCancelTicketDetails');
    assert(unknownRes.detailsOpenUnknown && unknownRes.activeCountAfterUnknown === 1, 'Unknown ticket during End Shift opens details modal without auto-activating');

    // Real scan of new pack 1904-0025565-026 during End Shift -> opens Set Box modal -> require Opening # before staging Box 12
    await scanBarcodeViaKeyboard('1904-0025565-026');
    const setBoxOpenedOnScan = await evalJs(`Boolean(document.getElementById('setBoxModal')?.open)`);
    await evalJs(`(() => { const bi = document.getElementById('setBoxNumberInput'); if (bi) bi.value = '12'; const oi = document.getElementById('setBoxOpenTicketInput'); if (oi) { oi.value = ''; oi.dispatchEvent(new Event('input', { bubbles: true })); } })()`);
    await realClick('#btnSetBoxConfirm');
    const blockedBlankOpen = await evalJs(`Boolean(document.getElementById('setBoxModal')?.open)`);
    assert(blockedBlankOpen, 'Blank Opening Ticket # blocks End Shift staging for pack not in Safe');
    await evalJs(`(() => { const oi = document.getElementById('setBoxOpenTicketInput'); if (oi) oi.value = '0'; })()`);
    await realClick('#btnSetBoxConfirm');
    const stagedB = await evalJs(`(() => {
      const s12 = window.state.slots.find(s => s.boxNumber === 12);
      const stock = window.state.inStockInventory.filter(p => p.packNumber === '0025565');
      return {
        setBoxClosed: !document.getElementById('setBoxModal')?.open,
        s12NeedsAct: Boolean(s12?.needsActivation),
        s12Scanned: Boolean(s12?.scannedInEndShift),
        btnPresent: Boolean(document.querySelector('.box-card[data-box="12"] .btn-card-activate')),
        stagedStockCount: stock.length,
        stagedStockBox: stock[0]?.boxNumber
      };
    })()`);
    assert(setBoxOpenedOnScan && stagedB.setBoxClosed && stagedB.s12NeedsAct && !stagedB.s12Scanned && stagedB.btnPresent,
      'Scanning new pack during End Shift stages Box 12 with Activate button without auto-activating');
    assert(stagedB.stagedStockCount === 1 && stagedB.stagedStockBox === 12,
      'Staging keeps one authoritative IN_STOCK record with boxNumber=12');

    // Real mouse click on Activate -> must open Ticket Details confirmation popup (no second Box prompt!)
    const clickedAct = await realClick('.box-card[data-box="12"] .btn-card-activate');
    const actPopupState = await evalJs(`({
      detailsOpen: Boolean(document.getElementById('setTicketDetailsModal')?.open),
      reviewOpen: Boolean(document.getElementById('endShiftTicketReviewModal')?.open),
      nextText: document.getElementById('btnTicketDetailsNext')?.textContent?.trim(),
      boxText: document.getElementById('setTicketActivationBoxDisplay')?.textContent?.trim(),
      openText: document.getElementById('setTicketActivationOpenDisplay')?.textContent?.trim()
    })`);
    assert(clickedAct && actPopupState.detailsOpen && !actPopupState.reviewOpen && actPopupState.nextText === 'Confirm activation' && actPopupState.boxText === '#12' && actPopupState.openText === '#000',
      'Real click on Activate opens direct Confirm activation popup showing Box #12 and Opening #000');

    // Click Cancel -> must close popup without activating pack or damaging staged inventory record
    await realClick('#btnCancelTicketDetails');
    const afterStep1Cancel = await evalJs(`(() => {
      const s12 = window.state.slots.find(s => s.boxNumber === 12);
      const stock = window.state.inStockInventory.filter(p => p.packNumber === '0025565');
      return {
        detailsClosed: !document.getElementById('setTicketDetailsModal')?.open,
        staleCleared: window.__activatingEndShiftSlot === null || window.__activatingEndShiftSlot === undefined,
        stillStaged: Boolean(s12?.needsActivation),
        notScannedYet: !s12?.scannedInEndShift,
        stockIntact: stock.length === 1 && stock[0].status === 'IN_STOCK' && stock[0].boxNumber === 12
      };
    })()`);
    assert(afterStep1Cancel.detailsClosed && afterStep1Cancel.staleCleared && afterStep1Cancel.stillStaged && afterStep1Cancel.notScannedYet && afterStep1Cancel.stockIntact,
      'Cancel closes Activate popup without activating Box 12 or damaging its staged inventory record');

    // Tapping staged card body opens review modal which also exposes Activate Pack -> opens activation popup
    await realClick('.box-card[data-box="12"] .box-main-number');
    const reviewHasActivate = await evalJs(`Boolean(document.getElementById('endShiftTicketReviewModal')?.open && document.getElementById('btnEsrActivatePack') && getComputedStyle(document.getElementById('btnEsrActivatePack')).display !== 'none')`);
    await realClick('#btnEsrActivatePack');
    const detailsFromReview = await evalJs(`Boolean(document.getElementById('setTicketDetailsModal')?.open && !document.getElementById('endShiftTicketReviewModal')?.open)`);
    assert(reviewHasActivate && detailsFromReview, 'Pending-activation review modal exposes Activate Pack button and opens Ticket Details popup');

    // Edit ticket details -> Cancel keeps staged Box 12 intact without reopening Box number popup
    await evalJs(`(() => {
      const nm = document.getElementById('setBoxGameNameInput');
      if (nm) nm.value = 'Edited 15XTRA';
    })()`);
    await realClick('#btnCancelTicketDetails');
    const afterStep2Cancel = await evalJs(`(() => {
      const s12 = window.state.slots.find(s => s.boxNumber === 12);
      const stock = window.state.inStockInventory.filter(p => p.packNumber === '0025565');
      return {
        detailsClosed: !document.getElementById('setTicketDetailsModal')?.open,
        setBoxClosed: !document.getElementById('setBoxModal')?.open,
        staleCleared: window.__activatingEndShiftSlot === null || window.__activatingEndShiftSlot === undefined,
        stillStaged: Boolean(s12?.needsActivation),
        stockIntact: stock.length === 1 && stock[0].boxNumber === 12
      };
    })()`);
    assert(afterStep2Cancel.detailsClosed && afterStep2Cancel.setBoxClosed && afterStep2Cancel.staleCleared && afterStep2Cancel.stillStaged && afterStep2Cancel.stockIntact,
      'Cancel on Confirm activation preserves staged Box 12 and IN_STOCK record');

    // Complete activation via real clicks: Activate -> edit name -> Confirm activation (Box #12 activates directly)
    await realClick('.box-card[data-box="12"] .btn-card-activate');
    await evalJs(`(() => {
      const nm = document.getElementById('setBoxGameNameInput');
      if (nm) nm.value = 'Edited 15XTRA';
    })()`);
    await realClick('#btnTicketDetailsNext');
    const completedActivation = await evalJs(`(() => {
      const s12 = window.state.slots.find(s => s.boxNumber === 12);
      const stock = window.state.inStockInventory.filter(p => p.packNumber === '0025565');
      const card12 = document.querySelector('.box-card[data-box="12"]');
      return {
        detailsClosed: !document.getElementById('setTicketDetailsModal')?.open,
        setBoxClosed: !document.getElementById('setBoxModal')?.open,
        status: s12?.status,
        needsAct: Boolean(s12?.needsActivation),
        scanned: Boolean(s12?.scannedInEndShift),
        gameName: s12?.gameName,
        stockRemoved: stock.length === 0,
        badge: card12?.querySelector('.card-scan-badge')?.textContent?.trim()
      };
    })()`);
    assert(completedActivation.detailsClosed && completedActivation.setBoxClosed && completedActivation.status === 'ACTIVE' && !completedActivation.needsAct && completedActivation.scanned && completedActivation.gameName === 'Edited 15XTRA' && completedActivation.stockRemoved && completedActivation.badge === '✓ SCANNED',
      `Completing activation activates Box 12, preserves edited details, removes IN_STOCK, and marks ✓ SCANNED (got ${JSON.stringify(completedActivation)})`);

    // Stage Box 13 & verify Start New Shift returns unactivated staged pack back to unassigned Safe IN_STOCK
    await scanBarcodeViaKeyboard('1417-7654321-000');
    await evalJs(`(() => { const bi = document.getElementById('setBoxNumberInput'); if (bi) bi.value = '13'; })()`);
    await realClick('#btnSetBoxConfirm');
    const newShiftReturnRes = await evalJs(`(() => {
      const s13 = window.state.slots.find(s => s.boxNumber === 13);
      window.executeStartNewShift('Tester', 100);
      const returnedSafePack = window.state.inStockInventory.find(p => p.packNumber === '7654321');
      return {
        afterNewShiftSlotEmpty: s13.status === 'EMPTY' && !s13.packNumber,
        returnedSafePackOk: Boolean(returnedSafePack && returnedSafePack.status === 'IN_STOCK' && returnedSafePack.boxNumber === null)
      };
    })()`);
    assert(newShiftReturnRes.afterNewShiftSlotEmpty && newShiftReturnRes.returnedSafePackOk,
      'Start New Shift returns unactivated staged pack back to unassigned Safe IN_STOCK with 7-digit ID');

    // Batch C & D: Box 8 replacement pack (0 -> 24 = 24), SOLD_OUT (0 sold), Get Report WITHOUT unrequested 4-choice unscanned section
    const setupCD = await evalJs(`(() => {
      window.state.slots.forEach(s => { s.status = 'EMPTY'; s.packNumber = null; s.needsActivation = false; s.declaredOutThere = false; delete s.endShiftResolution; });
      window.state.inStockInventory = [];
      window.state.soldOutThisShift = [];
      window.state.shiftStatus = 'SCANNING_END_SHIFT';
      window.state.shiftNumber = 5;

      // Old pack on Box 8 sold out earlier in this shift
      window.state.soldOutThisShift.push({
        boxNumber: 8, gameName: 'Test 1917', barcodePrefix: '1917', price: 10,
        packNumber: '0037510', packSize: 30, startTicket: 0, closeTicket: 30,
        ticketsSold: 30, salesAmount: 300, isSoldOut: true
      });
      // Safe replacement pack 0037511 with opening position 000, scanned at ticket 024 during End Shift
      window.state.inStockInventory.push({
        id: 'rep8', barcode: '1917-0037511-000', barcodePrefix: '1917',
        gameId: 'g1917', gameName: 'Test 1917', price: 10, packSizeNum: 30,
        packNumber: '0037511', status: 'IN_STOCK', boxNumber: null, position: '000', startTicket: 0
      });
      window.handleSetBoxForTicket(8, '1917-0037511-024', { id: 'g1917', name: 'Test 1917', price: 10, packSize: 30, barcodePrefix: '1917' }, null, 'Test 1917', 10, 30);
      window.renderDispenserRack();
      document.querySelector('.box-card[data-box="8"] .btn-card-activate')?.click();
      document.getElementById('btnTicketDetailsNext')?.click();

      // Explicit zero-sales SOLD_OUT on Box 10
      const s10 = window.state.slots.find(s => s.boxNumber === 10);
      Object.assign(s10, { status: 'ACTIVE', gameId: 'g1417', barcodePrefix: '1417', gameName: 'Zero Sold Pack', price: 10, packSize: 30, packNumber: '0011223', startTicket: 30, currentTicket: 30, isCountdown: false });
      window.openEndShiftBoxReviewModal(s10);
      document.getElementById('btnEsrMarkSoldOut')?.click();
      window.renderDispenserRack();

      // Untouched unscanned active Box 9 -> must NOT block Get Report or show removed 4-choice section
      const s9 = window.state.slots.find(s => s.boxNumber === 9);
      Object.assign(s9, { status: 'ACTIVE', gameId: 'g1417', barcodePrefix: '1417', gameName: 'Untouched Pack', price: 10, packSize: 30, packNumber: '0099881', startTicket: 5, currentTicket: 5, isCountdown: false, scannedInEndShift: false });
      window.renderHeaderAndMetrics();
      return {
        hasUnscannedSectionInDom: Boolean(document.getElementById('endShiftUnscannedSection')),
        card10Badge: document.querySelector('.box-card[data-box="10"] .card-scan-badge')?.textContent?.trim()
      };
    })()`);

    // Click Get Report button directly in browser -> consolidated modal opens with Box 9 unscanned, read-only counts, & Today's Sales Entry -> check Box 9 -> Confirm (with calculating spinner -> Shift Ended report)
    await realClick('#mainShiftActionBtn');
    const unscannedConfirmRes = await evalJs(`({
      modalOpen: Boolean(document.getElementById('endShiftConfirmModal')?.open),
      subtitle: document.getElementById('unscannedConfirmSubtitle')?.textContent?.trim(),
      listText: document.getElementById('unscannedConfirmList')?.textContent || ''
    })`);
    await evalJs(`(() => {
      document.querySelectorAll('#unscannedConfirmList .unscanned-select-cb').forEach(cb => { cb.checked = true; cb.dispatchEvent(new Event('change', { bubbles: true })); });
    })()`);
    const step1Opened = await evalJs(`({
      modalOpen: Boolean(document.getElementById('endShiftConfirmModal')?.open),
      step1Visible: !document.getElementById('endShiftStep1View') && !document.getElementById('endShiftStep2View'),
      hasCarryAllBtn: Boolean(document.getElementById('btnEsStep1CarryForwardAll'))
    })`);
    const step2Visible = await evalJs(`Boolean(document.getElementById('inputManualOnlineSales') && document.getElementById('confTerminalOnlineCashes') && document.getElementById('confTerminalCashes'))`);
    await realClick('#confConfirmBtn');
    // Wait for calculating spinner workflow to finish transitioning shift to SHIFT_ENDED
    let reportEnded = false;
    for (let i = 0; i < 30; i++) {
      reportEnded = await evalJs(`window.state.shiftStatus === 'SHIFT_ENDED'`);
      if (reportEnded) break;
      await sleep(250);
    }

    const batchCDRes = await evalJs(`(() => {
      const s8 = window.state.slots.find(s => s.boxNumber === 8);
      const rows = window.buildShiftReportRows(window.state.slots, window.state.soldOutThisShift);
      const row8Old = rows.find(r => r.boxNumber === 8 && r.isSoldOut);
      const row8New = rows.find(r => r.boxNumber === 8 && !r.isSoldOut);
      const row9 = rows.find(r => r.boxNumber === 9);
      const row10 = rows.find(r => r.boxNumber === 10);
      const reportHtml = document.getElementById('repDocTableBody1')?.innerHTML || '';
      return {
        s8Start: s8.startTicket,
        s8Curr: s8.currentTicket,
        s8Sold: s8.ticketsSold,
        hasOldAndNew8: Boolean(row8Old && row8New && row8New.sold === 24),
        row9SoldOut: Boolean(row9 && row9.isSoldOut && row9.sold === 26),
        row10Tag: row10?.statusTag,
        reportHasZeroLabel: reportHtml.includes('Sold Out (0 sold)')
      };
    })()`);
    assert(batchCDRes.s8Start === 0 && batchCDRes.s8Curr === 24 && batchCDRes.s8Sold === 24, `Box 8 replacement pack preserves opening 0 -> closing 24 = 24 sold (got start=${batchCDRes.s8Start}, curr=${batchCDRes.s8Curr}, sold=${batchCDRes.s8Sold})`);
    assert(setupCD.card10Badge === 'SOLD OUT (0 sold)', `Box 10 SOLD_OUT displays on rack as SOLD OUT (0 sold) (got "${setupCD.card10Badge}")`);
    assert(unscannedConfirmRes.modalOpen && unscannedConfirmRes.subtitle.includes('Select only boxes that are SOLD OUT') && unscannedConfirmRes.listText.includes('Box #9') && !step1Opened.hasCarryAllBtn && step1Opened.modalOpen && step1Opened.step1Visible && step2Visible && reportEnded,
      'Get Report prompts confirmation for unscanned Box 9, then completes Step 1 -> Step 2 -> Report');
    assert(batchCDRes.hasOldAndNew8, 'Shift report renders BOTH Box 8 old sold-out pack AND replacement pack (24 sold)');
    assert(batchCDRes.row9SoldOut, 'Confirmed unscanned Box 9 marked SOLD_OUT with 26 sold in Shift Report');
    assert(batchCDRes.row10Tag === 'Sold Out (0 sold)' && batchCDRes.reportHasZeroLabel, 'Report renders explicit zero-sales Sold Out (0 sold)');

    ws.close();
  } finally {
    try { ws?.close(); } catch { }
    chrome.kill();
    try { rmSync(profileDir, { recursive: true, force: true }); } catch { }
  }

  console.log(`\nE2E SUMMARY: ${passed} PASS, ${failed} FAIL`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
