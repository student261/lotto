import { strict as assert } from 'node:assert';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getDispenserBoxCounts } from '../src/data.js';
import { getHistoryScreenData } from '../src/historyData.js';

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
  const API_PORT = 3092;
  const VITE_PORT = 5192;
  const CDP_PORT = 9362;
  const BASE_URL = process.env.POS_BASE_URL || `http://127.0.0.1:${VITE_PORT}`;
  const useExternal = Boolean(process.env.POS_BASE_URL);

  const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lotto-bug-c-data-'));
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lotto-bug-c-chrome-'));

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
      const timer = setTimeout(() => { pending.delete(id); rej(new Error(`Timeout: ${method}`)); }, 12000);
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

    await new Promise(r => ws.onopen = r);
    await send('Runtime.enable');
    await send('Page.enable');
    await send('Page.navigate', { url: `${BASE_URL}/app/?bypass_login=1` });

    for (let i = 0; i < 40; i++) {
      if (await evalJs(`typeof window.confirmEndShift === 'function' && Array.isArray(window.state?.slots) && window.state.slots.length >= 65`)) break;
      await sleep(250);
    }

    // Seed Bug C scenario with stale manualEmptySlots: 60 persisted from a prior shift
    await evalJs(`(() => {
      window.state.lotteryJurisdiction = 'GA';
      window.state.totalSlots = 65;
      window.state.shiftStatus = 'SCANNING_END_SHIFT';
      window.state.shiftStartedAt = new Date().toISOString();
      window.state.dataCleared = false;
      window.state.soldOutThisShift = [];
      window.state.shiftHistory = [];
      window.state.manualEmptySlots = 60;
      window.state.manualActivations = 0;
      window.state.slots.forEach(s => {
        s.status = 'EMPTY'; s.packNumber = null; s.basePackNumber = null; s.packCombined = null;
        s.needsActivation = false; s.isSoldOut = false; s.carriedOverSoldOut = false;
        s.scannedInEndShift = false; s.declaredOutThere = false; s.ticketsSold = 0;
        s.startTicket = 0; s.currentTicket = 0; delete s.endShiftResolution; delete s.isCountdown;
      });
      const setSlot = (b, p) => Object.assign(window.state.slots.find(s => s.boxNumber === b), p);
      // Unscanned Box 1 ($1, 242 sold = $242), Box 2 ($2, 101 sold = $202), Box 4 ($3, 53 sold = $159) -> $603
      setSlot(1, { status: 'ACTIVE', gameId: '1417', barcodePrefix: '1417', gameName: '5X Money', price: 1, packSize: 300, packNumber: '0670170', startTicket: 58, currentTicket: 58, scannedInEndShift: false, isCountdown: false });
      setSlot(2, { status: 'ACTIVE', gameId: '1904', barcodePrefix: '1904', gameName: '15xtra', price: 2, packSize: 150, packNumber: '0011707', startTicket: 49, currentTicket: 49, scannedInEndShift: false, isCountdown: false });
      setSlot(3, { status: 'ACTIVE', gameId: '1904', barcodePrefix: '1904', gameName: '15xtra', price: 2, packSize: 150, packNumber: '0025565', startTicket: 26, currentTicket: 29, ticketsSold: 3, scannedInEndShift: true, isCountdown: false });
      setSlot(4, { status: 'ACTIVE', gameId: '1898', barcodePrefix: '1898', gameName: 'Cross Word', price: 3, packSize: 100, packNumber: '0019424', startTicket: 47, currentTicket: 47, scannedInEndShift: false, isCountdown: false });
      window.renderHeaderAndMetrics();
      window.renderDispenserRack();
    })()`);

    // Verify formula: totalBoxes - active - soldOut - pendingActivation = 61 before opening modal
    const formulaCounts = await evalJs(`(() => {
      const s = window.state;
      return {
        totalBoxes: s.totalSlots,
        active: s.slots.filter(x => x.status === 'ACTIVE' && x.packNumber && !x.needsActivation && !x.isSoldOut).length,
        soldOut: s.slots.filter(x => x.packNumber && !x.needsActivation && (x.status === 'SOLD_OUT' || x.isSoldOut)).length,
        pending: s.slots.filter(x => x.packNumber && (x.needsActivation || x.status === 'PENDING_ACTIVATION')).length
      };
    })()`);
    assert.equal(formulaCounts.totalBoxes - formulaCounts.active - formulaCounts.soldOut - formulaCounts.pending, 61);
    assert.equal(
      getDispenserBoxCounts({ totalSlots: 65, slots: [
        { boxNumber: 1, status: 'SOLD_OUT', isSoldOut: true, packNumber: '0670170' },
        { boxNumber: 2, status: 'SOLD_OUT', isSoldOut: true, packNumber: '0011707' },
        { boxNumber: 3, status: 'ACTIVE', packNumber: '0025565' },
        { boxNumber: 4, status: 'SOLD_OUT', isSoldOut: true, packNumber: '0019424' }
      ] }).empty,
      61,
      '65 total - 1 active - 3 sold out - 0 pending = 61'
    );

    // 1. Open Get Report -> Unscanned popup lists $242 + $202 + $159 = $603
    const unscannedAmounts = await evalJs(`(() => {
      document.getElementById('mainShiftActionBtn')?.click();
      return Array.from(document.querySelectorAll('#unscannedConfirmList .unscanned-confirm-row')).map(r => r.textContent.trim());
    })()`);
    assert.equal(unscannedAmounts.length, 3);
    assert.ok(unscannedAmounts[0].includes('242 tickets ($242.00)'));
    assert.ok(unscannedAmounts[1].includes('101 tickets ($202.00)'));
    assert.ok(unscannedAmounts[2].includes('53 tickets ($159.00)'));
    console.log('  PASS: 1. Unscanned confirm popup sums $242 + $202 + $159 = $603.00');

    // 2. Confirm unscanned popup -> Step 1 clears stale manualEmptySlots (shows 61, NOT 60!), count 3, Step 2 shows $609.00 ($603 sold-out + $6 scanned)
    const modalsCheck = await evalJs(`(() => {
      document.querySelectorAll('#unscannedConfirmList .unscanned-select-cb').forEach(cb => { cb.checked = true; cb.dispatchEvent(new Event('change', { bubbles: true })); });
      document.getElementById('btnUnscannedConfirmSoldOut')?.click();
      const emptyInputVal = document.getElementById('inputManualEmptySlots')?.value;
      const emptyLabel = document.getElementById('confEmptySlotsCount')?.textContent?.trim();
      const totalLabel = document.getElementById('confTotalSlots')?.textContent?.trim();
      const soldCountHeader = document.getElementById('confSoldOutCount')?.textContent?.trim();
      document.getElementById('btnEndShiftStep1Next')?.click();
      const scratchStep2 = document.getElementById('inputManualScratchSales')?.value;
      document.getElementById('btnEndShiftStep2Back')?.click();
      document.getElementById('btnEndShiftStep1Next')?.click();
      document.getElementById('confConfirmBtn')?.click();
      return { emptyInputVal, emptyLabel, totalLabel, soldCountHeader, scratchStep2 };
    })()`);
    assert.equal(modalsCheck.emptyInputVal, '61', `Expected Empty slots 61 (stale 60 cleared), got ${modalsCheck.emptyInputVal}`);
    assert.equal(modalsCheck.emptyLabel, '61');
    assert.equal(modalsCheck.totalLabel, '65');
    assert.equal(modalsCheck.soldCountHeader, '3');
    assert.equal(modalsCheck.scratchStep2, '609.00', 'Step 2 shows $603 sold-out + $6 active scanned = 609.00');
    console.log('  PASS: 2. Step 1 shows Empty slots 61 (not 60) & count 3; Step 2 shows $609.00');

    let ended = false;
    for (let i = 0; i < 30; i++) {
      if (await evalJs(`window.state.shiftStatus === 'SHIFT_ENDED'`)) { ended = true; break; }
      await sleep(250);
    }
    assert.equal(ended, true, 'Shift closed cleanly');

    // 3. Verify ALL closed report surfaces match: sold-out total = $603, active = $6, shift total = $609 ($399 tickets), empty slots = 61, NO doubling
    const allReports = await evalJs(`(() => {
      const parseAmt = txt => parseFloat(String(txt || '').replace(/[^0-9.-]/g, '')) || 0;
      const getRepSoldOutRows = Array.from(document.querySelectorAll('#repDocTableBody1 tr'))
        .filter(tr => tr.textContent.includes('SOLD OUT'))
        .map(tr => ({
          text: tr.textContent.replace(/\\s+/g, ' ').trim(),
          amt: parseAmt(tr.querySelector('td:last-child')?.textContent)
        }));
      const getRepSubtotal = document.getElementById('repDocSubtotal')?.textContent?.trim();
      const getRepGrandSales = document.getElementById('repDocGrandSales')?.textContent?.trim();
      const getRepTotalAmount = document.getElementById('repDocTotalAmount')?.textContent?.trim();
      const activeSoldAmt = parseAmt(Array.from(document.querySelectorAll('#repDocTableBody1 tr'))
        .find(tr => !tr.textContent.includes('SOLD OUT') && tr.textContent.includes('15xtra'))?.querySelector('td:last-child')?.textContent);

      document.getElementById('navDayReport')?.click();
      const drSoldRows = Array.from(document.querySelectorAll('#drReportTableBody tr.dr-row-sold-out')).map(tr => ({
        text: tr.textContent.replace(/\\s+/g, ' ').trim(),
        amt: parseAmt(tr.querySelector('.col-total')?.textContent),
        sold: Number(tr.querySelector('.col-sold')?.textContent || 0)
      }));
      const drSoldOutCount = document.getElementById('drStatSoldOutCount')?.textContent?.trim();
      const drTotalSales = document.getElementById('drSheetTotalSales')?.textContent?.trim();
      const drTickets = document.getElementById('drSheetTickets')?.textContent?.trim();

      document.getElementById('navHistory')?.click();
      const histKpiSales = document.getElementById('histKpiTotalSales')?.textContent?.trim();
      const histKpiTickets = document.getElementById('histKpiTicketsSold')?.textContent?.trim();
      const histShiftRowText = document.querySelector('#histTableBody tr[data-shift-id]')?.textContent?.replace(/\\s+/g, ' ').trim();
      const viewBtn = document.querySelector('#histTableBody tr[data-shift-id] .btn-rpt-view, #histTableBody tr[data-shift-id] .rpt-btn-open-shift, #histTableBody tr[data-shift-id] .btn-hist-view-row');
      viewBtn?.click();
      const modalSoldRows = Array.from(document.querySelectorAll('#modalRepDocTableBody tr')).filter(tr => tr.textContent.includes('SOLD OUT')).map(tr => ({
        amt: parseAmt(tr.querySelector('td:last-child')?.textContent)
      }));
      const modalSubtotal = document.getElementById('modalRepDocSubtotal')?.textContent?.trim();
      const modalSoldTickets = document.getElementById('modalRepStatSold')?.textContent?.trim();
      const snapshotState = JSON.parse(JSON.stringify(window.state));

      document.getElementById('btnModalShiftRepClose')?.click();
      document.getElementById('navSellCounter')?.click();
      document.getElementById('mainShiftActionBtn')?.click();
      const archivedShift = window.state.shiftHistory[0] || null;

      return {
        getRepSoldOutRows, getRepSubtotal, getRepGrandSales, getRepTotalAmount, activeSoldAmt,
        drSoldRows, drSoldOutCount, drTotalSales, drTickets,
        histKpiSales, histKpiTickets, histShiftRowText,
        snapshotState,
        archivedEmptySlots: archivedShift?.emptySlotsCount,
        archivedRevenue: archivedShift?.totalSalesRevenue,
        modalSoldRows, modalSubtotal, modalSoldTickets
      };
    })()`);
    allReports.histEmptySlots = getHistoryScreenData(allReports.snapshotState).shifts[0]?.emptySlotsCount;

    const sumGetRepSoldOut = allReports.getRepSoldOutRows.reduce((a, r) => a + r.amt, 0);
    const sumDrSoldOutAmt = allReports.drSoldRows.reduce((a, r) => a + r.amt, 0);
    const sumDrSoldOutTix = allReports.drSoldRows.reduce((a, r) => a + r.sold, 0);
    const sumModalSoldOut = allReports.modalSoldRows.reduce((a, r) => a + r.amt, 0);

    assert.equal(allReports.getRepSoldOutRows.length, 3);
    assert.equal(sumGetRepSoldOut, 603, `Get Report sold-out sum must be 603, got ${sumGetRepSoldOut}`);
    assert.equal(allReports.activeSoldAmt, 6, 'Box 3 active scanned = $6');
    assert.equal(allReports.getRepSubtotal, '$609.00');
    assert.equal(allReports.getRepGrandSales, '$609.00');
    assert.equal(allReports.getRepTotalAmount, 'Total $609.00');
    assert.equal(getDispenserBoxCounts(allReports.snapshotState).empty, 61, 'Closed rack: 65 - 1 active - 3 sold out - 0 pending = 61');

    assert.equal(allReports.drSoldRows.length, 3);
    assert.equal(sumDrSoldOutAmt, 603, `Day Report sold-out sum must be 603, got ${sumDrSoldOutAmt}`);
    assert.equal(sumDrSoldOutTix, 396);
    assert.equal(allReports.drSoldOutCount, '3');
    assert.equal(allReports.drTotalSales, '$609.00');
    assert.equal(allReports.drTickets, '399');

    assert.equal(allReports.histKpiSales, '$609.00');
    assert.equal(allReports.histKpiTickets, '399');
    assert.ok(allReports.histShiftRowText?.includes('$609.00') && allReports.histShiftRowText?.includes('399'));
    assert.equal(allReports.histEmptySlots, 61);
    assert.equal(allReports.archivedEmptySlots, 61);
    assert.equal(allReports.archivedRevenue, 609);
    assert.equal(allReports.modalSoldRows.length, 3);
    assert.equal(sumModalSoldOut, 603, `History View modal sold-out sum must be 603, got ${sumModalSoldOut}`);
    assert.equal(allReports.modalSubtotal, '$609.00');
    assert.equal(allReports.modalSoldTickets, '399');

    console.log('  PASS: 3. Popup, Get Report, Day Report & History/Reports all agree: $603 sold-out, $609 total (399 tix), 61 empty');
    console.log('\nALL BUG C TESTS PASSED (3 / 3)');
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
