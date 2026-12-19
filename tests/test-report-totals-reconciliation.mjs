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
  const API_PORT = 3095;
  const VITE_PORT = 5195;
  const CDP_PORT = 9365;
  const BASE_URL = process.env.POS_BASE_URL || `http://127.0.0.1:${VITE_PORT}`;
  const useExternal = Boolean(process.env.POS_BASE_URL);

  const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lotto-reconcile-data-'));
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lotto-reconcile-chrome-'));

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
          totalBoxes: 60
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
      '--window-size=1366,768',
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
    const evalCode = async expr => {
      const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text || 'Eval error');
      return r.result?.value;
    };

    await new Promise(r => ws.onopen = r);
    await send('Runtime.enable');
    await send('Page.enable');
    await send('Page.navigate', { url: `${BASE_URL}/app/?bypass_login=1` });

    for (let i = 0; i < 40; i++) {
      if (await evalCode(`typeof window.confirmEndShift === 'function' && Array.isArray(window.state?.slots) && window.state.slots.length >= 60`)) break;
      await sleep(250);
    }

    // 1. Seed $242.00 scanned scratch sales + 1 unselected unscanned active box (must stay EXCLUDED - $0.00)
    await evalCode(`(() => {
      window.state.storeId = 'store_amigo';
      window.state.storeName = 'Amigo Food Mart';
      window.state.lotteryJurisdiction = 'GA';
      window.state.totalSlots = 60;
      window.state.shiftStatus = 'SCANNING_END_SHIFT';
      window.state.shiftNumber = 14;
      window.state.shiftStartedAt = new Date().toISOString();
      window.state.dataCleared = false;
      window.state.soldOutThisShift = [];
      window.state.shiftHistory = [];
      window.state.cashes = 0;
      window.state.onlineSales = 0;
      window.state.onlineCashes = 0;
      window.state.slots.forEach(s => {
        s.status = 'EMPTY'; s.packNumber = null; s.needsActivation = false; s.isSoldOut = false;
        s.carriedOverSoldOut = false; s.scannedInEndShift = false; s.declaredOutThere = false;
        s.ticketsSold = 0; s.startTicket = 0; s.currentTicket = 0; delete s.endShiftResolution; delete s.isCountdown;
      });
      const setSlot = (b, props) => Object.assign(window.state.slots.find(s => s.boxNumber === b), props);
      setSlot(1, { status: 'ACTIVE', gameId: '1917', barcodePrefix: '1917', gameName: 'Cash Blast', price: 10, packSize: 30, packNumber: '0670170', startTicket: 0, currentTicket: 24, ticketsSold: 24, scannedInEndShift: true, isCountdown: false });
      setSlot(2, { status: 'ACTIVE', gameId: '1417', barcodePrefix: '1417', gameName: 'Double Match', price: 2, packSize: 150, packNumber: '0996564', startTicket: 0, currentTicket: 1, ticketsSold: 1, scannedInEndShift: true, isCountdown: false });
      setSlot(3, { status: 'ACTIVE', gameId: '1904', barcodePrefix: '1904', gameName: 'Unscanned Excluded', price: 5, packSize: 60, packNumber: '0033001', startTicket: 10, currentTicket: 10, ticketsSold: 0, scannedInEndShift: false, isCountdown: false });
      setSlot(4, { status: 'ACTIVE', gameId: '1898', barcodePrefix: '1898', gameName: 'Selective Sold Out', price: 3, packSize: 100, packNumber: '0044001', startTicket: 95, currentTicket: 95, ticketsSold: 0, scannedInEndShift: false, isCountdown: false });
      window.renderHeaderAndMetrics();
      window.renderDispenserRack();
      document.getElementById('navSellCounter')?.click();
    })()`);

    // 2. Open consolidated modal, leave Box 3 & Box 4 UNCHECKED first to test exact $242.00 + terminal inputs
    await evalCode(`(() => {
      document.getElementById('mainShiftActionBtn')?.click();
      const onlineInput = document.getElementById('inputManualOnlineSales');
      const onlineCashesInput = document.getElementById('confTerminalOnlineCashes');
      const cashesInput = document.getElementById('confTerminalCashes');
      onlineInput.value = '60';
      onlineCashesInput.value = '100';
      cashesInput.value = '40';
      onlineInput.dispatchEvent(new Event('input', { bubbles: true }));
      document.getElementById('confConfirmBtn')?.click();
    })()`);

    let ended = false;
    for (let i = 0; i < 40; i++) {
      if (await evalCode(`window.state.shiftStatus === 'SHIFT_ENDED'`)) { ended = true; break; }
      await sleep(250);
    }
    assert.equal(ended, true, 'Shift transitioned to SHIFT_ENDED cleanly');

    const verification = await evalCode(`(() => {
      const withInputs = {
        totalVal: document.getElementById('repDocSubtotal')?.textContent.trim(),
        cashesVal: document.getElementById('repDocCashes')?.textContent.trim(),
        cashesIsRed: document.getElementById('repDocCashes')?.classList.contains('rep-confirm-red'),
        onlineVal: document.getElementById('repDocOnline')?.textContent.trim(),
        onlineCashesVal: document.getElementById('repDocOnlineCashes')?.textContent.trim(),
        onlineCashesIsRed: document.getElementById('repDocOnlineCashes')?.classList.contains('rep-confirm-red'),
        totalSalesVal: document.getElementById('repDocGrandSales')?.textContent.trim(),
        totalCashesVal: document.getElementById('repDocTotalCashes')?.textContent.trim(),
        totalCashesIsRed: document.getElementById('repDocTotalCashes')?.classList.contains('rep-confirm-red'),
        totalDropVal: document.getElementById('repDocTotalDrop')?.textContent.trim(),
        scratchProfitVal: document.getElementById('repDocScratchProfit')?.textContent.trim(),
        box3Status: window.state.slots.find(s => s.boxNumber === 3)?.status,
        box3Sold: window.state.slots.find(s => s.boxNumber === 3)?.ticketsSold,
        box3Row: Array.from(document.querySelectorAll('#repDocTableBody1 tr')).map(tr => tr.textContent.replace(/\\s+/g, ' ').trim()).find(t => t.startsWith('3 '))
      };

      window.populateShiftReportBreakdown('', 242, 25, { cashes: 0, onlineSales: 0, onlineCashes: 0 });
      const matchingZeroes = {
        zTotal: document.getElementById('repDocSubtotal')?.textContent.trim(),
        zCashes: document.getElementById('repDocCashes')?.textContent.trim(),
        zOnline: document.getElementById('repDocOnline')?.textContent.trim(),
        zOnlineCashes: document.getElementById('repDocOnlineCashes')?.textContent.trim(),
        zTotalSales: document.getElementById('repDocGrandSales')?.textContent.trim(),
        zTotalCashes: document.getElementById('repDocTotalCashes')?.textContent.trim(),
        zTotalDrop: document.getElementById('repDocTotalDrop')?.textContent.trim(),
        zScratchProfit: document.getElementById('repDocScratchProfit')?.textContent.trim()
      };
      return { withInputs, matchingZeroes };
    })()`);

    assert.equal(verification.withInputs.totalVal, '$242.00');
    assert.equal(verification.withInputs.cashesVal, '$40.00');
    assert.equal(verification.withInputs.cashesIsRed, true);
    assert.equal(verification.withInputs.onlineVal, '$60.00');
    assert.equal(verification.withInputs.onlineCashesVal, '$100.00');
    assert.equal(verification.withInputs.onlineCashesIsRed, true);
    assert.equal(verification.withInputs.totalSalesVal, '$302.00');
    assert.equal(verification.withInputs.totalCashesVal, '$140.00');
    assert.equal(verification.withInputs.totalCashesIsRed, true);
    assert.equal(verification.withInputs.totalDropVal, '$162.00');
    assert.equal(verification.withInputs.scratchProfitVal, '$13.22');
    assert.equal(verification.withInputs.box3Status, 'ACTIVE', 'Unchecked unscanned Box 3 stays ACTIVE');
    assert.equal(verification.withInputs.box3Sold, 0);
    assert.ok(verification.withInputs.box3Row?.includes('EXCLUDED — NOT SCANNED') && verification.withInputs.box3Row?.includes('0.00'));

    assert.equal(verification.matchingZeroes.zTotal, '$242.00');
    assert.equal(verification.matchingZeroes.zCashes, '$0.00');
    assert.equal(verification.matchingZeroes.zOnline, '$0.00');
    assert.equal(verification.matchingZeroes.zOnlineCashes, '$0.00');
    assert.equal(verification.matchingZeroes.zTotalSales, '$242.00');
    assert.equal(verification.matchingZeroes.zTotalCashes, '$0.00');
    assert.equal(verification.matchingZeroes.zTotalDrop, '$242.00');
    assert.equal(verification.matchingZeroes.zScratchProfit, '$13.22');

    // 3. Selective SOLD OUT reconciliation check: enter End Shift, select ONLY Box 4 ($15) while leaving Box 3 UNCHECKED
    await evalCode(`(() => {
      document.getElementById('navSellCounter')?.click();
      window.state.shiftStatus = 'SCANNING_END_SHIFT';
      window.state.shiftStartedAt = new Date().toISOString();
      window.state.soldOutThisShift = [];
      window.state.shiftHistory = [];
      window.state.cashes = 0;
      window.state.onlineSales = 0;
      window.state.onlineCashes = 0;
      const b1 = window.state.slots.find(s => s.boxNumber === 1);
      const b2 = window.state.slots.find(s => s.boxNumber === 2);
      b1.scannedInEndShift = true; b1.ticketsSold = 24;
      b2.scannedInEndShift = true; b2.ticketsSold = 1;
      window.renderHeaderAndMetrics();
      document.getElementById('mainShiftActionBtn')?.click();
      const cb4 = document.querySelector('#unscannedConfirmList .unscanned-select-cb[data-box="4"]');
      cb4.checked = true;
      cb4.dispatchEvent(new Event('change', { bubbles: true }));
      document.getElementById('inputManualOnlineSales').value = '43';
      document.getElementById('confTerminalOnlineCashes').value = '10';
      document.getElementById('confTerminalCashes').value = '20';
      document.getElementById('confConfirmBtn')?.click();
    })()`);

    ended = false;
    for (let i = 0; i < 40; i++) {
      if (await evalCode(`window.state.shiftStatus === 'SHIFT_ENDED'`)) { ended = true; break; }
      await sleep(250);
    }
    assert.equal(ended, true, 'Selective SOLD OUT shift closed cleanly');

    const selectiveRes = await evalCode(`(() => {
      const b3 = window.state.slots.find(s => s.boxNumber === 3);
      const b4 = window.state.slots.find(s => s.boxNumber === 4);
      const rows = Array.from(document.querySelectorAll('#repDocTableBody1 tr')).map(tr => tr.textContent.replace(/\\s+/g, ' ').trim());
      return {
        subtotal: document.getElementById('repDocSubtotal')?.textContent.trim(),
        grandSales: document.getElementById('repDocGrandSales')?.textContent.trim(),
        totalCashes: document.getElementById('repDocTotalCashes')?.textContent.trim(),
        netDrop: document.getElementById('repDocTotalDrop')?.textContent.trim(),
        b3Status: b3?.status, b3Sold: b3?.ticketsSold,
        b4Status: b4?.status, b4Sold: b4?.ticketsSold,
        b3Row: rows.find(t => t.startsWith('3 ')),
        b4Row: rows.find(t => t.startsWith('4 '))
      };
    })()`);
    assert.equal(selectiveRes.subtotal, '$257.00', '$242 scanned + $15 selective Box 4 SOLD OUT = $257.00');
    assert.equal(selectiveRes.grandSales, '$300.00', '$257 scratch + $43 online = $300.00');
    assert.equal(selectiveRes.totalCashes, '$30.00');
    assert.equal(selectiveRes.netDrop, '$270.00');
    assert.equal(selectiveRes.b3Status, 'ACTIVE');
    assert.equal(selectiveRes.b3Sold, 0);
    assert.equal(selectiveRes.b4Status, 'SOLD_OUT');
    assert.equal(selectiveRes.b4Sold, 5);
    assert.ok(selectiveRes.b3Row?.includes('EXCLUDED — NOT SCANNED') && selectiveRes.b3Row?.includes('0.00'));
    assert.ok(selectiveRes.b4Row?.includes('SOLD OUT') && selectiveRes.b4Row?.includes('15.00'));

    console.log('TEST RESULT:', JSON.stringify({ ...verification, selectiveRes }, null, 2));
    console.log('\nREPORT TOTALS & SELECTIVE SOLD OUT RECONCILIATION PASSED (100%)');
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
  console.error('Test error:', err);
  process.exit(1);
});
