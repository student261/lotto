import { strict as assert } from 'node:assert';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const CHROME_EXE = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function waitForHttp(url, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return true;
    } catch {}
    await sleep(250);
  }
  return false;
}

async function run() {
  const API_PORT = 3090;
  const VITE_PORT = 5190;
  const CDP_PORT = 9360;
  const BASE_URL = process.env.POS_BASE_URL || `http://127.0.0.1:${VITE_PORT}`;
  const useExternal = Boolean(process.env.POS_BASE_URL);

  const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lotto-selective-data-'));
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lotto-selective-chrome-'));

  let backend = null;
  let vite = null;
  let chrome = null;
  let ws = null;

  try {
    if (!useExternal) {
      fs.writeFileSync(path.join(tempDataDir, 'admin_state.json'), JSON.stringify({
        admins: [],
        stores: [{
          id: 'store_amigo',
          name: 'Amigo Food Mart',
          status: 'APPROVED',
          lotteryJurisdiction: 'GA',
          totalBoxes: 65
        }],
        catalog: []
      }, null, 2));

      backend = spawn(process.execPath, ['server.js'], {
        env: {
          ...process.env,
          PORT: String(API_PORT),
          DATA_DIR: tempDataDir,
          IS_TEST_BACKEND: 'true',
          DB_NAME: 'jackpotlo_test',
          NODE_ENV: 'test'
        },
        stdio: 'ignore'
      });
      vite = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--port', String(VITE_PORT), '--strictPort'], {
        env: {
          ...process.env,
          VITE_PORT: String(VITE_PORT),
          VITE_API_TARGET: `http://127.0.0.1:${API_PORT}`
        },
        stdio: 'ignore'
      });

      assert.equal(await waitForHttp(`http://127.0.0.1:${API_PORT}/api/health`, 15000), true, 'Isolated API ready');
      assert.equal(await waitForHttp(`http://127.0.0.1:${VITE_PORT}/app/?bypass_login=1`, 20000), true, 'Isolated Vite ready');
    }

    chrome = spawn(CHROME_EXE, [
      '--headless=new',
      '--no-sandbox',
      '--disable-gpu',
      '--window-size=1366,900',
      `--remote-debugging-port=${CDP_PORT}`,
      `--user-data-dir=${profileDir}`,
      'about:blank'
    ]);

    let targets = null;
    for (let i = 0; i < 30; i++) {
      try { targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json`)).json(); break; } catch { await sleep(250); }
    }
    const page = targets?.find(t => t.type === 'page');
    assert.ok(page, 'Chrome CDP target found');

    ws = new WebSocket(page.webSocketDebuggerUrl);
    let cid = 0;
    const pending = new Map();
    const send = (method, params = {}) => new Promise((res, rej) => {
      const id = ++cid;
      const timer = setTimeout(() => { pending.delete(id); rej(new Error(`Timeout: ${method}`)); }, 15000);
      pending.set(id, { res: v => { clearTimeout(timer); res(v); }, rej: e => { clearTimeout(timer); rej(e); } });
      ws.send(JSON.stringify({ id, method, params }));
    });
    ws.onmessage = ev => {
      const msg = JSON.parse(ev.data);
      if (msg.id && pending.has(msg.id)) {
        const p = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) p.rej(new Error(JSON.stringify(msg.error)));
        else p.res(msg.result);
      }
    };
    const evalJs = async expr => {
      const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text || 'Eval error');
      return r.result?.value;
    };
    const realClick = async (selector) => {
      const info = await evalJs(`(() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        if (!el) return { found: false };
        el.scrollIntoView({ block: 'center', inline: 'center' });
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0 ? { found: true, cx: r.left + r.width / 2, cy: r.top + r.height / 2 } : { found: false };
      })()`);
      assert.equal(info?.found, true, `Element clickable: ${selector}`);
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: info.cx, y: info.cy });
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: info.cx, y: info.cy, button: 'left', clickCount: 1 });
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: info.cx, y: info.cy, button: 'left', clickCount: 1 });
      await sleep(160);
    };

    const seed10Plus1State = async () => {
      await evalJs(`(() => {
        window.state.storeId = 'store_amigo';
        window.state.storeName = 'Amigo Food Mart';
        window.state.lotteryJurisdiction = 'GA';
        window.state.shiftStatus = 'SCANNING_END_SHIFT';
        window.state.shiftNumber = 1;
        window.state.shiftStartedAt = new Date().toISOString();
        window.state.dataCleared = false;
        window.state.soldOutThisShift = [];
        window.state.shiftHistory = [];
        window.state.onlineSales = 0;
        window.state.cashes = 0;
        window.state.onlineCashes = 0;
        delete window.state.pendingServerSync;
        window.state.inStockInventory = [{
          id: 'safe_untouched', barcode: '1917-9999991-000', barcodePrefix: '1917',
          gameName: 'SAFE PACK UNTOUCHED', price: 10, packSizeNum: 30, packNumber: '9999991',
          boxNumber: null, status: 'IN_STOCK', position: '000'
        }];
        window.state.slots.forEach(s => {
          s.status = 'EMPTY'; s.packNumber = null; s.basePackNumber = null; s.packCombined = null;
          s.needsActivation = false; s.isSoldOut = false; s.carriedOverSoldOut = false;
          s.scannedInEndShift = false; s.declaredOutThere = false; s.ticketsSold = 0;
          s.startTicket = 0; s.currentTicket = 0; delete s.endShiftResolution; delete s.isCountdown;
        });
        const setSlot = (b, props) => Object.assign(window.state.slots.find(s => s.boxNumber === b), {
          status: 'ACTIVE', scannedInEndShift: false, isCountdown: false, ...props
        });
        // Boxes 1..10 unscanned active ($25+$20+$40+$15+$30+$10+$12+$50+$18+$20 across selected/unselected)
        setSlot(1, { barcodePrefix: '1417', gameName: 'FIVE X', price: 1, packSize: 100, packNumber: '0001001', startTicket: 75, currentTicket: 75 }); // if sold out: 25 sold = $25
        setSlot(2, { barcodePrefix: '1904', gameName: 'KEEP TWO', price: 2, packSize: 150, packNumber: '0002002', startTicket: 10, currentTicket: 15 }); // keep active (prev pos 15)
        setSlot(3, { barcodePrefix: '1910', gameName: 'THREE GOLD', price: 2, packSize: 100, packNumber: '0003003', startTicket: 80, currentTicket: 80 }); // if sold out: 20 sold = $40
        setSlot(4, { barcodePrefix: '1898', gameName: 'KEEP FOUR', price: 3, packSize: 100, packNumber: '0004004', startTicket: 12, currentTicket: 12 });
        setSlot(5, { barcodePrefix: '1917', gameName: 'FIVE FIFTY', price: 5, packSize: 60, packNumber: '0005005', startTicket: 54, currentTicket: 54 }); // if sold out: 6 sold = $30
        setSlot(6, { barcodePrefix: '1418', gameName: 'KEEP SIX', price: 2, packSize: 150, packNumber: '0006006', startTicket: 22, currentTicket: 22 });
        setSlot(7, { barcodePrefix: '1904', gameName: 'KEEP SEVEN', price: 5, packSize: 60, packNumber: '0007007', startTicket: 18, currentTicket: 18 });
        setSlot(8, { barcodePrefix: '1917', gameName: 'EIGHT MAX', price: 10, packSize: 30, packNumber: '0008008', startTicket: 25, currentTicket: 25 }); // if sold out: 5 sold = $50
        setSlot(9, { barcodePrefix: '1417', gameName: 'KEEP NINE', price: 1, packSize: 300, packNumber: '0009009', startTicket: 33, currentTicket: 33 });
        setSlot(10, { barcodePrefix: '1910', gameName: 'KEEP TEN', price: 3, packSize: 100, packNumber: '0010010', startTicket: 44, currentTicket: 44 });
        // Box 11 scanned active -> 3 sold * $2 = $6.00
        setSlot(11, { barcodePrefix: '1904', gameName: 'SCANNED ELEVEN', price: 2, packSize: 150, packNumber: '0011011', startTicket: 0, currentTicket: 3, ticketsSold: 3, scannedInEndShift: true });
        window.renderHeaderAndMetrics();
        window.renderDispenserRack();
        document.getElementById('navSellCounter')?.click();
      })()`);
    };

    await new Promise(r => ws.onopen = r);
    await send('Runtime.enable');
    await send('Page.enable');
    await send('Page.navigate', { url: `${BASE_URL}/app/?bypass_login=1` });

    for (let i = 0; i < 40; i++) {
      if (await evalJs(`typeof window.confirmEndShift === 'function' && Array.isArray(window.state?.slots) && window.state.slots.length >= 65`)) break;
      await sleep(250);
    }

    // Capture speechSynthesis utterances to verify voice guidance announces activations, empty slots & total unscanned tickets
    await evalJs(`(() => {
      window.__spokenTexts = [];
      if (window.speechSynthesis) {
        const origSpeak = window.speechSynthesis.speak.bind(window.speechSynthesis);
        window.speechSynthesis.speak = (utterance) => {
          window.__spokenTexts.push(utterance?.text || String(utterance || ''));
          try { origSpeak(utterance); } catch {}
        };
      }
    })()`);

    // 1. CONSOLIDATED SCREEN OPENS DIRECTLY WITH READ-ONLY COUNTS, TODAY'S SALES ENTRY, VOICE TICKETS & 10 UNCHECKED BOXES; BACK TO SCAN LEAVES ALL 10 ACTIVE
    await seed10Plus1State();
    await evalJs(`window.__spokenTexts = [];`);
    await realClick('#mainShiftActionBtn');
    const modalInit = await evalJs(`(() => {
      const cbs = Array.from(document.querySelectorAll('#unscannedConfirmList .unscanned-select-cb'));
      const rows = Array.from(document.querySelectorAll('#unscannedConfirmList .unscanned-confirm-row')).map(el => el.textContent.replace(/\\s+/g, ' ').trim());
      const spokenUtterances = window.__spokenTexts.slice();
      return {
        open: Boolean(document.getElementById('endShiftConfirmModal')?.open),
        hasSeparateUnscannedModal: Boolean(document.getElementById('endShiftUnscannedConfirmModal')),
        hasStep1Or2: Boolean(document.getElementById('endShiftStep1View') || document.getElementById('endShiftStep2View') || document.getElementById('btnEndShiftStep1Next') || document.getElementById('btnEndShiftStep2Back')),
        readOnlyStatInputs: document.querySelectorAll('.es-stats-row input').length,
        activationsText: document.getElementById('confActivationCount')?.textContent?.trim(),
        emptyText: document.getElementById('confEmptySlotsCount')?.textContent?.trim(),
        totalText: document.getElementById('confTotalSlots')?.textContent?.trim(),
        salesHeading: document.getElementById('esSalesEntryHeading')?.textContent?.trim(),
        hasKeypadOrSummary: Boolean(document.getElementById('terminalStep2Keypad') || document.querySelector('.es-totals-panel') || document.querySelector('.es-sales-bottom-row')),
        hasOnlineInputs: Boolean(document.getElementById('inputManualOnlineSales') && document.getElementById('confTerminalOnlineCashes') && document.getElementById('confTerminalCashes')),
        spokenUtterances,
        countEl: document.getElementById('unscannedBoxesCount')?.textContent?.trim(),
        summary: document.getElementById('unscannedSelectedSummary')?.textContent?.trim(),
        confirmBtnText: document.getElementById('confConfirmBtn')?.textContent?.replace(/\\s+/g, ' ').trim(),
        totalCheckboxes: cbs.length,
        checkedCount: cbs.filter(cb => cb.checked).length,
        rows
      };
    })()`);
    assert.equal(modalInit.open, true);
    assert.equal(modalInit.hasSeparateUnscannedModal, false, 'Must use ONE combined modal, no separate unscanned popup');
    assert.equal(modalInit.hasStep1Or2, false, 'Must have NO Step 1 / Step 2 navigation');
    assert.equal(modalInit.readOnlyStatInputs, 0, 'Activations, Empty Slots & Total Slots must be READ ONLY (no <input>)');
    assert.equal(modalInit.activationsText, '0');
    assert.equal(modalInit.emptyText, '54', '65 total - 11 active = 54 empty');
    assert.equal(modalInit.totalText, '65');
    assert.equal(modalInit.salesHeading, "Today's Sales Entry");
    assert.equal(modalInit.hasKeypadOrSummary, false, 'Sales summary & numeric keypad removed per layout correction');
    assert.equal(modalInit.hasOnlineInputs, true);
    assert.deepEqual(
      modalInit.spokenUtterances,
      ['There are zero activations.', 'There are 54 empty rack boxes.', 'There are 10 unscanned boxes.'],
      `Voice must speak 3 separated sentences with explicit "zero" when activations=0, got: ${JSON.stringify(modalInit.spokenUtterances)}`
    );
    assert.equal(modalInit.countEl, '10');
    assert.equal(modalInit.totalCheckboxes, 10);
    assert.equal(modalInit.checkedCount, 0, 'Checkboxes MUST default to UNCHECKED');
    assert.ok(modalInit.summary?.includes('0 of 10 selected ($0.00)') && modalInit.summary?.includes('10 kept ACTIVE'));
    assert.equal(modalInit.confirmBtnText, 'Confirm & Generate Report');
    assert.ok(modalInit.rows[0].includes('Box #1') && modalInit.rows[0].includes('Game 1417') && modalInit.rows[0].includes('0001001'));

    await realClick('#confCancelBtn'); // Back to Scan
    const afterBackToScan = await evalJs(`(() => ({
      modalOpen: Boolean(document.getElementById('endShiftConfirmModal')?.open),
      activeCount: window.state.slots.filter(s => s.status === 'ACTIVE').length,
      soldOutLen: window.state.soldOutThisShift.length
    }))()`);
    assert.equal(afterBackToScan.modalOpen, false);
    assert.equal(afterBackToScan.activeCount, 11);
    assert.equal(afterBackToScan.soldOutLen, 0);
    console.log('  PASS: 1. Single consolidated screen opens with read-only metrics, Today\'s Sales Entry, voice unscanned tickets, & 10 UNCHECKED boxes; Back to Scan leaves all 10 ACTIVE');

    // 2. SELECT ONLY 4 OF 10 BOXES (Boxes 1, 3, 5, 8 = $25+$40+$30+$50 = $145) + ENTER TERMINAL SALES DIRECTLY -> LIVE UPDATES -> REMAINING 6 STAY ACTIVE & EXCLUDED
    await realClick('#mainShiftActionBtn');
    for (const b of [1, 3, 5, 8]) {
      await realClick(`#unscannedConfirmList .unscanned-select-cb[data-box="${b}"]`);
    }
    // Enter Online Sale ($50), Online Cash Out ($10), Scratch Off Cash ($20) directly in the 3 horizontal fields
    await evalJs(`(() => {
      document.getElementById('inputManualOnlineSales').value = '50.00';
      document.getElementById('confTerminalOnlineCashes').value = '10.00';
      document.getElementById('confTerminalCashes').value = '20.00';
      document.getElementById('inputManualOnlineSales').dispatchEvent(new Event('input', { bubbles: true }));
    })()`);

    const selState = await evalJs(`(() => {
      const items = Array.from(document.querySelectorAll('#soldOutListContainer .sold-out-item')).map(el => el.textContent.replace(/\\s+/g, ' ').trim());
      return {
        summary: document.getElementById('unscannedSelectedSummary')?.textContent?.trim(),
        checkedBoxes: Array.from(document.querySelectorAll('#unscannedConfirmList .unscanned-select-cb:checked')).map(c => Number(c.getAttribute('data-box'))),
        soldOutCountBadge: document.getElementById('confSoldOutCount')?.textContent?.trim(),
        items,
        scratchHidden: document.getElementById('inputManualScratchSales')?.value,
        confOnlineMirror: document.getElementById('confTerminalOnline')?.value
      };
    })()`);
    assert.deepEqual(selState.checkedBoxes, [1, 3, 5, 8]);
    assert.ok(selState.summary?.includes('4 of 10 selected ($145.00)') && selState.summary?.includes('6 kept ACTIVE'));
    assert.equal(selState.soldOutCountBadge, '4');
    assert.equal(selState.items.length, 4, 'Left sold-out preview shows ONLY the 4 checked boxes live');
    assert.equal(selState.scratchHidden, '151.00', 'Live scratch total = $6 scanned Box 11 + $145 selected 4 = $151.00');
    assert.equal(selState.confOnlineMirror, '50.00');

    // Clear terminal entries back to 0 so downstream report checks stay identical ($151.00 net scratch revenue, $0 online/cashes)
    await evalJs(`(() => {
      ['inputManualOnlineSales', 'confTerminalOnlineCashes', 'confTerminalCashes'].forEach(id => {
        const el = document.getElementById(id);
        if (el) { el.value = ''; el.dispatchEvent(new Event('input', { bubbles: true })); }
      });
    })()`);

    await realClick('#confConfirmBtn');
    let ended = false;
    for (let i = 0; i < 40; i++) {
      if (await evalJs(`window.state.shiftStatus === 'SHIFT_ENDED'`)) { ended = true; break; }
      await sleep(250);
    }
    assert.equal(ended, true, 'Shift closed cleanly');

    // Double-confirm guard check: invoking confirmEndShift again must produce 0 duplicate SOLD_OUT rows
    const stateCheck = await evalJs(`(() => {
      window.confirmEndShift();
      const getSlot = b => window.state.slots.find(s => s.boxNumber === b);
      const selected = [1, 3, 5, 8].map(b => ({ b, status: getSlot(b).status, sold: getSlot(b).ticketsSold }));
      const unselected = [2, 4, 6, 7, 9, 10].map(b => ({
        b,
        status: getSlot(b).status,
        isSoldOut: Boolean(getSlot(b).isSoldOut),
        pack: getSlot(b).packNumber,
        start: getSlot(b).startTicket,
        curr: getSlot(b).currentTicket,
        sold: getSlot(b).ticketsSold
      }));
      return {
        selected,
        unselected,
        soldOutThisShiftLen: window.state.soldOutThisShift.length,
        soldOutBoxes: window.state.soldOutThisShift.map(so => Number(so.boxNumber)).sort((a, b) => a - b),
        safeInvLen: window.state.inStockInventory.length
      };
    })()`);
    assert.equal(stateCheck.soldOutThisShiftLen, 4, 'Exactly 4 SOLD_OUT records (no duplicates on re-confirm)');
    assert.deepEqual(stateCheck.soldOutBoxes, [1, 3, 5, 8]);
    stateCheck.selected.forEach(s => assert.equal(s.status, 'SOLD_OUT'));
    assert.deepEqual(stateCheck.unselected.map(u => ({ b: u.b, status: u.status, isSoldOut: u.isSoldOut, sold: u.sold })), [
      { b: 2, status: 'ACTIVE', isSoldOut: false, sold: 0 },
      { b: 4, status: 'ACTIVE', isSoldOut: false, sold: 0 },
      { b: 6, status: 'ACTIVE', isSoldOut: false, sold: 0 },
      { b: 7, status: 'ACTIVE', isSoldOut: false, sold: 0 },
      { b: 9, status: 'ACTIVE', isSoldOut: false, sold: 0 },
      { b: 10, status: 'ACTIVE', isSoldOut: false, sold: 0 }
    ], 'Unselected 6 boxes remain ACTIVE with 0 sold and untouched inventory');
    assert.equal(stateCheck.unselected[0].start, 10);
    assert.equal(stateCheck.unselected[0].curr, 15, 'Box 2 preserved existing positions untouched');
    assert.equal(stateCheck.unselected[1].pack, '0004004');
    assert.equal(stateCheck.safeInvLen, 1, 'Safe inventory untouched');

    // Verify ALL report surfaces show selected 4 as SOLD OUT (with game #) & unselected 6 as EXCLUDED — NOT SCANNED ($0.00)
    const reportsAudit = await evalJs(`(() => {
      const repSub = document.getElementById('repDocSubtotal')?.textContent?.trim();
      const rep1Rows = Array.from(document.querySelectorAll('#repDocTableBody1 tr')).map(tr => tr.textContent.replace(/\\s+/g, ' ').trim());
      const box2RepRow = rep1Rows.find(t => t.startsWith('2 '));
      const box1RepRow = rep1Rows.find(t => t.startsWith('1 '));

      document.getElementById('navDayReport')?.click();
      const drTotal = document.getElementById('drSheetTotalSales')?.textContent?.trim();
      const drTickets = document.getElementById('drSheetTickets')?.textContent?.trim();
      const drRows = Array.from(document.querySelectorAll('#drReportTableBody tr')).map(tr => tr.textContent.replace(/\\s+/g, ' ').trim());
      const drBox2 = drRows.find(t => t.startsWith('2 '));
      const drBox1 = drRows.find(t => t.startsWith('1 '));

      document.getElementById('navHistory')?.click();
      const histRow = document.querySelector('#histTableBody tr[data-shift-id]')?.textContent?.replace(/\\s+/g, ' ').trim();
      document.querySelector('#histTableBody tr[data-shift-id] .rpt-btn-open-shift')?.click();
      const modalTitle = document.getElementById('modalRepTitle')?.textContent?.trim();
      const modalSub = document.getElementById('modalRepDocSubtotal')?.textContent?.trim();
      const modalRows = Array.from(document.querySelectorAll('#modalRepDocTableBody tr')).map(tr => tr.textContent.replace(/\\s+/g, ' ').trim());
      const modalBox2 = modalRows.find(t => t.startsWith('2 '));
      const modalBox1 = modalRows.find(t => t.startsWith('1 '));
      document.getElementById('modalShiftReportViewer')?.close?.();

      document.getElementById('btnSwitchDailyReport')?.click();
      const dailySales = document.getElementById('kpiDailySalesVal')?.textContent?.trim();
      document.getElementById('btnSwitchShiftReports')?.click();

      return { repSub, box1RepRow, box2RepRow, drTotal, drTickets, drBox1, drBox2, histRow, modalSub, modalBox1, modalBox2, dailySales };
    })()`);

    assert.equal(reportsAudit.repSub, '$151.00');
    assert.ok(reportsAudit.box1RepRow?.includes('SOLD OUT') && reportsAudit.box1RepRow?.includes('#1417') && reportsAudit.box1RepRow?.includes('0001001') && reportsAudit.box1RepRow?.includes('25.00'));
    assert.ok(reportsAudit.box2RepRow?.includes('EXCLUDED — NOT SCANNED') && reportsAudit.box2RepRow?.includes('0002002') && reportsAudit.box2RepRow?.includes('#1904') && reportsAudit.box2RepRow?.includes('0.00'));
    assert.equal(reportsAudit.drTotal, '$151.00');
    assert.equal(reportsAudit.drTickets, '59', 'Tickets = 25+20+6+5+3 = 59');
    assert.ok(reportsAudit.drBox1?.includes('SOLD OUT') && reportsAudit.drBox1?.includes('#1417'));
    assert.ok(reportsAudit.drBox2?.includes('EXCLUDED — NOT SCANNED') && reportsAudit.drBox2?.includes('0002002') && reportsAudit.drBox2?.includes('$0.00'));
    assert.ok(reportsAudit.histRow?.includes('$151.00') && reportsAudit.histRow?.includes('59'));
    assert.equal(reportsAudit.modalSub, '$151.00');
    assert.ok(reportsAudit.modalBox1?.includes('SOLD OUT') && reportsAudit.modalBox1?.includes('#1417'));
    assert.ok(reportsAudit.modalBox2?.includes('EXCLUDED — NOT SCANNED') && reportsAudit.modalBox2?.includes('0002002') && reportsAudit.modalBox2?.includes('$0.00'));
    assert.equal(reportsAudit.dailySales, '$151.00');

    // Start New Shift: 4 stay SOLD_OUT (carriedOverSoldOut), 6 unselected stay ACTIVE with original positions
    const newShiftCheck = await evalJs(`(() => {
      document.getElementById('navSellCounter')?.click();
      document.getElementById('mainShiftActionBtn')?.click();
      const s1 = window.state.slots.find(s => s.boxNumber === 1);
      const s2 = window.state.slots.find(s => s.boxNumber === 2);
      return {
        shiftStatus: window.state.shiftStatus,
        s1Status: s1.status, s1Carried: Boolean(s1.carriedOverSoldOut),
        s2Status: s2.status, s2Start: s2.startTicket, s2Curr: s2.currentTicket, s2Sold: s2.ticketsSold,
        rackSoldOutCards: document.querySelectorAll('#dispensersGrid .box-card.sold-out-box').length,
        box1CardVisible: Boolean(document.querySelector('#dispensersGrid .box-card[data-box="1"]')),
        box2CardVisible: Boolean(document.querySelector('#dispensersGrid .box-card[data-box="2"]'))
      };
    })()`);
    assert.equal(newShiftCheck.shiftStatus, 'IN_PROGRESS');
    assert.equal(newShiftCheck.s1Status, 'SOLD_OUT');
    assert.equal(newShiftCheck.s1Carried, true);
    assert.equal(newShiftCheck.s2Status, 'ACTIVE');
    assert.equal(newShiftCheck.s2Start, 15, 'Unselected Box 2 carried its untouched close 15 into Shift 2');
    assert.equal(newShiftCheck.rackSoldOutCards, 0, 'Carried-over sold-out boxes must NOT render in Dispenser Boxes once new shift is active');
    assert.equal(newShiftCheck.box1CardVisible, false, 'Box 1 carried-over SOLD_OUT card hidden from Dispenser Boxes');
    assert.equal(newShiftCheck.box2CardVisible, true, 'Active Box 2 remains visible in Dispenser Boxes');
    console.log('  PASS: 2. 4 of 10 selected -> accurate SOLD OUT vs EXCLUDED — NOT SCANNED across all reports & New Shift');

    // 3. SELECT 0 BOXES ALLOWED + ALL ACTIVE SOLD OUT PERSISTS TO SERVER (/api/sync-pos-state guard)
    await evalJs(`(() => {
      window.state.shiftStatus = 'SCANNING_END_SHIFT';
      window.state.shiftStartedAt = new Date().toISOString();
      window.state.soldOutThisShift = [];
      window.state.shiftHistory = [];
      window.state.slots.forEach(s => {
        s.status = 'EMPTY'; s.packNumber = null; s.isSoldOut = false; s.carriedOverSoldOut = false;
        s.scannedInEndShift = false; s.declaredOutThere = false; s.ticketsSold = 0; delete s.endShiftResolution;
      });
      const setSlot = (b, props) => Object.assign(window.state.slots.find(s => s.boxNumber === b), {
        status: 'ACTIVE', scannedInEndShift: false, isCountdown: false, ...props
      });
      setSlot(1, { barcodePrefix: '1417', gameName: 'ALPHA', price: 1, packSize: 100, packNumber: '0010001', startTicket: 90, currentTicket: 90 });
      setSlot(2, { barcodePrefix: '1904', gameName: 'BETA', price: 2, packSize: 150, packNumber: '0020002', startTicket: 140, currentTicket: 140 });
      window.renderHeaderAndMetrics();
      window.renderDispenserRack();
    })()`);
    await realClick('#mainShiftActionBtn');
    await realClick('#confConfirmBtn'); // 0 checked!
    for (let i = 0; i < 40; i++) {
      if (await evalJs(`window.state.shiftStatus === 'SHIFT_ENDED'`)) break;
      await sleep(250);
    }
    const zeroSelRes = await evalJs(`(() => ({
      b1Status: window.state.slots.find(s => s.boxNumber === 1).status,
      b2Status: window.state.slots.find(s => s.boxNumber === 2).status,
      soldOutLen: window.state.soldOutThisShift.length,
      repSub: document.getElementById('repDocSubtotal')?.textContent?.trim()
    }))()`);
    assert.equal(zeroSelRes.b1Status, 'ACTIVE');
    assert.equal(zeroSelRes.b2Status, 'ACTIVE');
    assert.equal(zeroSelRes.soldOutLen, 0);
    assert.equal(zeroSelRes.repSub, '$0.00');

    // Now test ALL active boxes selected SOLD OUT -> server /api/load-pos-state must persist SHIFT_ENDED (not drop because incomingActive === 0!)
    await evalJs(`(() => {
      document.getElementById('mainShiftActionBtn')?.click(); // New shift
      document.getElementById('mainShiftActionBtn')?.click(); // Enter End Shift
    })()`);
    await realClick('#mainShiftActionBtn'); // Get Report
    await realClick('#btnUnscannedToggleAll'); // Select all 2
    await realClick('#confConfirmBtn');
    for (let i = 0; i < 40; i++) {
      if (await evalJs(`window.state.shiftStatus === 'SHIFT_ENDED'`)) break;
      await sleep(250);
    }
    await sleep(300);
    const serverLoaded = await evalJs(`(async () => {
      const res = await fetch('/api/load-pos-state?storeId=store_amigo');
      const data = await res.json();
      return {
        shiftStatus: data.state?.shiftStatus,
        soldOutLen: (data.state?.soldOutThisShift || []).length,
        b1Status: (data.state?.slots || []).find(s => s.boxNumber === 1)?.status,
        b2Status: (data.state?.slots || []).find(s => s.boxNumber === 2)?.status
      };
    })()`);
    assert.equal(serverLoaded.shiftStatus, 'SHIFT_ENDED', 'Server saved SHIFT_ENDED even when all active boxes became SOLD_OUT');
    assert.equal(serverLoaded.soldOutLen, 2);
    assert.equal(serverLoaded.b1Status, 'SOLD_OUT');
    assert.equal(serverLoaded.b2Status, 'SOLD_OUT');
    console.log('  PASS: 3. Selecting 0 boxes allowed and all-active-sold-out SHIFT_ENDED persists cleanly to server');

    // 4. ONLINE BACKEND HTTP 500 ROLLS BACK SHIFT CLOSE; OFFLINE REGISTER ALLOWS LOCAL CLOSE + PENDING WARNING
    await seed10Plus1State();
    await evalJs(`(() => {
      window.__origFetchForTest = window.fetch.bind(window);
      window.fetch = async (url, opts) => {
        if (String(url).includes('/api/sync-pos-state')) {
          return new Response(JSON.stringify({ success: false, message: 'Simulated MySQL write failure' }), { status: 500, headers: { 'Content-Type': 'application/json' } });
        }
        return window.__origFetchForTest(url, opts);
      };
    })()`);
    await realClick('#mainShiftActionBtn');
    await realClick('#unscannedConfirmList .unscanned-select-cb[data-box="1"]');
    await realClick('#confConfirmBtn');
    await sleep(1700);
    const afterOnlineFail = await evalJs(`(() => ({
      shiftStatus: window.state.shiftStatus,
      b1Status: window.state.slots.find(s => s.boxNumber === 1).status,
      soldOutLen: window.state.soldOutThisShift.length,
      reportVisible: document.getElementById('shiftClosedReportSection')?.style?.display === 'block',
      toastText: document.body.textContent.includes('Simulated MySQL write failure') || document.body.textContent.includes('Shift close not saved')
    }))()`);
    assert.equal(afterOnlineFail.shiftStatus, 'SCANNING_END_SHIFT', 'Online backend 500 rolled back shiftStatus');
    assert.equal(afterOnlineFail.b1Status, 'ACTIVE', 'Online backend 500 rolled back Box 1 SOLD_OUT');
    assert.equal(afterOnlineFail.soldOutLen, 0, 'Online backend 500 rolled back soldOutThisShift');
    assert.equal(afterOnlineFail.reportVisible, false, 'Failed save must NOT show closed report');
    assert.equal(afterOnlineFail.toastText, true, 'Shows clear rollback error toast on HTTP 500');

    // Now test completely offline register (network throws TypeError) -> closes locally with pendingServerSync warning
    await evalJs(`(() => {
      window.fetch = async (url, opts) => {
        if (String(url).includes('/api/sync-pos-state')) {
          throw new TypeError('Failed to fetch');
        }
        return window.__origFetchForTest(url, opts);
      };
    })()`);
    await realClick('#mainShiftActionBtn');
    await realClick('#unscannedConfirmList .unscanned-select-cb[data-box="1"]');
    await realClick('#confConfirmBtn');
    for (let i = 0; i < 40; i++) {
      if (await evalJs(`window.state.shiftStatus === 'SHIFT_ENDED'`)) break;
      await sleep(250);
    }
    const afterOfflineClose = await evalJs(`(() => ({
      shiftStatus: window.state.shiftStatus,
      b1Status: window.state.slots.find(s => s.boxNumber === 1).status,
      pendingSync: Boolean(window.state.pendingServerSync),
      localSavedStatus: JSON.parse(localStorage.getItem('lotto_track_pos_data_v3_store_amigo') || '{}').shiftStatus,
      pendingWarningToast: document.body.textContent.includes('synchronization is pending')
    }))()`);
    assert.equal(afterOfflineClose.shiftStatus, 'SHIFT_ENDED');
    assert.equal(afterOfflineClose.b1Status, 'SOLD_OUT');
    assert.equal(afterOfflineClose.pendingSync, true);
    assert.equal(afterOfflineClose.localSavedStatus, 'SHIFT_ENDED');
    assert.equal(afterOfflineClose.pendingWarningToast, true, 'Shows pending server sync warning when offline');
    console.log('  PASS: 4. Online persistence error rolls back completely; offline register saves locally with pendingServerSync flag');

    // 5. HORIZONTAL SALES ENTRY ROW (NO SUMMARY / KEYPAD), DYNAMIC RACK COUNTS (65 -> 75), EXACT VOICE EXAMPLE (5/60/3), MOBILE STACK & SCREENSHOT
    await seed10Plus1State();
    const checkViewportBounds = async (vw, vh) => {
      await send('Emulation.setDeviceMetricsOverride', { width: vw, height: vh, deviceScaleFactor: 1, mobile: vw < 700 });
      await sleep(140);
      return await evalJs(`(() => {
        const dlg = document.getElementById('endShiftConfirmModal');
        const body = dlg.querySelector('.es-consolidated-body');
        const list = document.getElementById('unscannedConfirmList');
        const confirmBtn = document.getElementById('confConfirmBtn');
        const cancelBtn = document.getElementById('confCancelBtn');
        const cards = Array.from(dlg.querySelectorAll('.es-sales-boxes-row .terminal-input-card')).map(c => c.getBoundingClientRect());
        const dr = dlg.getBoundingClientRect();
        const cr = confirmBtn.getBoundingClientRect();
        const xr = cancelBtn.getBoundingClientRect();
        const sameHorizRow = cards.length === 3 && Math.abs(cards[0].top - cards[1].top) <= 3 && Math.abs(cards[1].top - cards[2].top) <= 3 && cards[0].left < cards[1].left && cards[1].left < cards[2].left;
        return {
          vw: window.innerWidth,
          vh: window.innerHeight,
          dlgW: dr.width,
          dlgH: dr.height,
          dlgFitsH: dr.left >= -2 && dr.right <= window.innerWidth + 2,
          dlgFitsV: dr.top >= -2 && dr.bottom <= window.innerHeight + 2,
          bodyNoHOverflow: body.scrollWidth <= body.clientWidth + 2,
          bodyNoVScroll: body.scrollHeight <= body.clientHeight + 2,
          listNoHOverflow: list.scrollWidth <= list.clientWidth + 2,
          confirmVisible: cr.width > 0 && cr.height > 0 && cr.bottom <= window.innerHeight + 2 && cr.right <= window.innerWidth + 2,
          cancelVisible: xr.width > 0 && xr.height > 0 && xr.bottom <= window.innerHeight + 2 && xr.left >= -2,
          sameHorizRow,
          hasRemovedBottomRow: Boolean(dlg.querySelector('.es-sales-bottom-row') || dlg.querySelector('#terminalStep2Keypad') || dlg.querySelector('.es-totals-panel')),
          cardMinWidth: Math.min(...cards.map(c => c.width)),
          cardMinHeight: Math.min(...cards.map(c => c.height)),
          rowCount: list.querySelectorAll('.unscanned-confirm-row').length
        };
      })()`);
    };

    await realClick('#mainShiftActionBtn');
    const desktopLayout = await checkViewportBounds(1366, 768);
    assert.equal(desktopLayout.dlgFitsH, true, 'Desktop modal fits horizontally');
    assert.equal(desktopLayout.dlgFitsV, true, 'Desktop modal fits vertically');
    assert.ok(desktopLayout.dlgW >= 1000, `Expected wide consolidated modal on 1366px desktop, got ${desktopLayout.dlgW}`);
    assert.equal(desktopLayout.sameHorizRow, true, 'Online Sale, Online Cash Out, Scratch Off Cash must sit in ONE horizontal row on desktop');
    assert.equal(desktopLayout.hasRemovedBottomRow, false, 'Sales Summary & Keypad must NOT be rendered');
    assert.equal(desktopLayout.bodyNoVScroll, true, 'Entire modal content fits cleanly inside 1366x768 without vertical body scroll');
    assert.ok(desktopLayout.cardMinWidth >= 165 && desktopLayout.cardMinHeight >= 72, `Sales boxes must have roomy width/height, got min ${desktopLayout.cardMinWidth}x${desktopLayout.cardMinHeight}`);
    assert.equal(desktopLayout.bodyNoHOverflow, true, 'No horizontal overflow on desktop body');
    assert.equal(desktopLayout.listNoHOverflow, true, 'No horizontal overflow in desktop unscanned list');
    assert.equal(desktopLayout.confirmVisible, true, 'Confirm button visible on desktop');
    assert.equal(desktopLayout.cancelVisible, true, 'Back to Scan button visible on desktop');

    const mobileLayout = await checkViewportBounds(480, 850);
    assert.equal(mobileLayout.dlgFitsH, true, 'Mobile 480px modal fits horizontally');
    assert.equal(mobileLayout.dlgFitsV, true, 'Mobile 480px modal fits vertically');
    assert.equal(mobileLayout.bodyNoHOverflow, true, 'No horizontal overflow at 480px width');
    assert.equal(mobileLayout.listNoHOverflow, true, 'No horizontal overflow in 480px unscanned list');
    assert.equal(mobileLayout.confirmVisible, true, 'Confirm button visible at 480px');
    assert.equal(mobileLayout.cancelVisible, true, 'Back button visible at 480px');
    await send('Emulation.clearDeviceMetricsOverride');
    await realClick('#confCancelBtn');

    // Exact User Example (5 activations, 60 empty slots, 65 total, 3 unscanned boxes [111+103+24=238 tickets -> must announce 3 boxes, NOT 238!])
    await evalJs(`(() => {
      window.state.totalSlots = 65;
      window.state.slots.forEach(s => {
        s.status = 'EMPTY'; s.packNumber = null; s.isSoldOut = false; s.carriedOverSoldOut = false;
        s.scannedInEndShift = false; s.activatedThisShift = false; s.declaredOutThere = false;
        s.ticketsSold = 0; s.startTicket = 0; s.currentTicket = 0; delete s.endShiftResolution;
      });
      const setSlot = (b, p) => Object.assign(window.state.slots.find(s => s.boxNumber === b), {
        status: 'ACTIVE', activatedThisShift: true, isCountdown: false, ...p
      });
      // 2 scanned activated boxes + 3 unscanned activated boxes = 5 activations, 60 empty slots, 3 unscanned boxes
      setSlot(1, { barcodePrefix: '1417', gameName: 'FIVE X', price: 2, packSize: 150, packNumber: '0011001', startTicket: 0, currentTicket: 15, ticketsSold: 15, scannedInEndShift: true });
      setSlot(4, { barcodePrefix: '1910', gameName: 'MILLION', price: 5, packSize: 60, packNumber: '0044001', startTicket: 0, currentTicket: 8, ticketsSold: 8, scannedInEndShift: true });
      setSlot(2, { barcodePrefix: '1904', gameName: 'BOX TWO GOLD', price: 2, packSize: 150, packNumber: '0022001', startTicket: 39, currentTicket: 39, scannedInEndShift: false }); // 111 tickets if sold out
      setSlot(3, { barcodePrefix: '1898', gameName: 'BOX THREE CASH', price: 3, packSize: 150, packNumber: '0033001', startTicket: 47, currentTicket: 47, scannedInEndShift: false }); // 103 tickets
      setSlot(5, { barcodePrefix: '1917', gameName: 'BOX FIVE MAX', price: 10, packSize: 30, packNumber: '0055001', startTicket: 6, currentTicket: 6, scannedInEndShift: false }); // 24 tickets
      window.renderHeaderAndMetrics();
      window.renderDispenserRack();
    })()`);
    await send('Emulation.setDeviceMetricsOverride', { width: 1366, height: 768, deviceScaleFactor: 1, mobile: false });
    await evalJs(`window.__spokenTexts = [];`);
    await realClick('#mainShiftActionBtn');
    await evalJs(`(() => {
      document.getElementById('inputManualOnlineSales').value = '150.00';
      document.getElementById('confTerminalOnlineCashes').value = '25.00';
      document.getElementById('confTerminalCashes').value = '40.00';
      document.getElementById('inputManualOnlineSales').dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    const exampleCounts = await evalJs(`(() => ({
      act: document.getElementById('confActivationCount')?.textContent?.trim(),
      empty: document.getElementById('confEmptySlotsCount')?.textContent?.trim(),
      total: document.getElementById('confTotalSlots')?.textContent?.trim(),
      unscannedCount: document.getElementById('unscannedBoxesCount')?.textContent?.trim(),
      spokenUtterances: window.__spokenTexts.slice(),
      onlineMirror: document.getElementById('confTerminalOnline')?.value
    }))()`);
    assert.equal(exampleCounts.act, '5');
    assert.equal(exampleCounts.empty, '60');
    assert.equal(exampleCounts.total, '65');
    assert.equal(exampleCounts.unscannedCount, '3');
    assert.deepEqual(exampleCounts.spokenUtterances, [
      'There are 5 activations.',
      'There are 60 empty rack boxes.',
      'There are 3 unscanned boxes.'
    ]);
    assert.equal(exampleCounts.onlineMirror, '150.00');

    // Capture finished screenshot of the corrected layout for review
    await sleep(150);
    const shot = await send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(
      path.join('C:\\Users\\Admin\\.gemini\\antigravity\\brain\\e5d66af5-2b32-406b-b7b2-c5318eae9544', 'get-report-consolidated-preview.png'),
      Buffer.from(shot.data, 'base64')
    );
    await realClick('#confCancelBtn');

    // Verify dynamic rack expansion (65 -> 75 boxes updates Total Slots=75, Empty=70 & voice automatically)
    await evalJs(`(() => {
      window.state.totalSlots = 75;
      window.renderHeaderAndMetrics();
      window.renderDispenserRack();
      window.__spokenTexts = [];
    })()`);
    await realClick('#mainShiftActionBtn');
    const expandedCounts = await evalJs(`(() => ({
      act: document.getElementById('confActivationCount')?.textContent?.trim(),
      empty: document.getElementById('confEmptySlotsCount')?.textContent?.trim(),
      total: document.getElementById('confTotalSlots')?.textContent?.trim(),
      unscannedCount: document.getElementById('unscannedBoxesCount')?.textContent?.trim(),
      spokenUtterances: window.__spokenTexts.slice()
    }))()`);
    assert.equal(expandedCounts.act, '5');
    assert.equal(expandedCounts.empty, '70', 'Adding 10 boxes dynamically updates Empty Slots from 60 to 70');
    assert.equal(expandedCounts.total, '75', 'Total Slots updates dynamically to 75');
    assert.equal(expandedCounts.unscannedCount, '3');
    assert.deepEqual(expandedCounts.spokenUtterances, [
      'There are 5 activations.',
      'There are 70 empty rack boxes.',
      'There are 3 unscanned boxes.'
    ]);
    await realClick('#confCancelBtn');
    await send('Emulation.clearDeviceMetricsOverride');

    // Verify 0-unscanned-boxes consolidated modal state & singular/zero phrasing
    await evalJs(`(() => {
      window.state.totalSlots = 65;
      window.state.slots.forEach(s => { if (s.status === 'ACTIVE') s.scannedInEndShift = true; });
      window.renderHeaderAndMetrics();
      window.__spokenTexts = [];
    })()`);
    await realClick('#mainShiftActionBtn');
    const zeroUnscannedModal = await evalJs(`(() => ({
      open: Boolean(document.getElementById('endShiftConfirmModal')?.open),
      countBadge: document.getElementById('unscannedBoxesCount')?.textContent?.trim(),
      toggleDisabled: Boolean(document.getElementById('btnUnscannedToggleAll')?.disabled),
      emptyMsg: document.getElementById('unscannedConfirmList')?.textContent?.trim(),
      spokenUtterances: window.__spokenTexts.slice()
    }))()`);
    assert.equal(zeroUnscannedModal.open, true);
    assert.equal(zeroUnscannedModal.countBadge, '0');
    assert.equal(zeroUnscannedModal.toggleDisabled, true);
    assert.ok(zeroUnscannedModal.emptyMsg.includes('No unscanned active boxes remain'));
    assert.deepEqual(zeroUnscannedModal.spokenUtterances, [
      'There are 5 activations.',
      'There are 60 empty rack boxes.',
      'There are zero unscanned boxes.'
    ]);
    await realClick('#confCancelBtn');

    // Verify singular phrasing (1 activation, 1 empty rack box, 1 unscanned box) when clicked via Get Report
    await evalJs(`(() => {
      window.state.totalSlots = 2;
      window.state.slots.forEach(s => {
        s.status = 'EMPTY'; s.packNumber = null; s.isSoldOut = false; s.carriedOverSoldOut = false;
        s.scannedInEndShift = false; s.activatedThisShift = false; s.declaredOutThere = false;
        s.ticketsSold = 0; s.startTicket = 0; s.currentTicket = 0; delete s.endShiftResolution;
      });
      Object.assign(window.state.slots.find(s => s.boxNumber === 1), {
        status: 'ACTIVE', activatedThisShift: true, isCountdown: false,
        barcodePrefix: '1417', gameName: 'SINGULAR BOX', price: 2, packSize: 150, packNumber: '0011099',
        startTicket: 0, currentTicket: 0, scannedInEndShift: false
      });
      window.renderHeaderAndMetrics();
      window.__spokenTexts = [];
    })()`);
    await realClick('#mainShiftActionBtn');
    const singularUtterances = await evalJs(`window.__spokenTexts.slice()`);
    assert.deepEqual(singularUtterances, [
      'There is 1 activation.',
      'There is 1 empty rack box.',
      'There is 1 unscanned box.'
    ]);
    await realClick('#confCancelBtn');
    console.log('  PASS: 5. Horizontal 3-box sales row, unclipped summary, dynamic rack counts (65->75), exact voice box count & desktop/mobile responsiveness verified');

    console.log('\nALL SELECTIVE UNSCANNED SOLD-OUT & CONSOLIDATION TESTS PASSED (5 / 5)');
  } finally {
    try { ws?.close(); } catch {}
    chrome?.kill('SIGKILL');
    vite?.kill('SIGKILL');
    backend?.kill('SIGKILL');
    await sleep(400);
    try { fs.rmSync(profileDir, { recursive: true, force: true }); } catch {}
    try { fs.rmSync(tempDataDir, { recursive: true, force: true }); } catch {}
  }
}

run().catch(err => {
  console.error(err);
  process.exit(1);
});
