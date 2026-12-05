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
  const API_PORT = 3098;
  const VITE_PORT = 5198;
  const CDP_PORT = 9360;
  const BASE_URL = process.env.POS_BASE_URL || `http://127.0.0.1:${VITE_PORT}`;
  const useExternal = Boolean(process.env.POS_BASE_URL);

  const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lotto-issue6-data-'));
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lotto-issue6-chrome-'));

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
      try {
        targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json`)).json();
        break;
      } catch {
        await sleep(250);
      }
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
      if (r.exceptionDetails) {
        throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text || 'Eval error');
      }
      return r.result?.value;
    };

    await new Promise(r => ws.onopen = r);
    await send('Runtime.enable');
    await send('Page.enable');
    await send('Page.navigate', { url: `${BASE_URL}/app/?bypass_login=1` });
    await sleep(1200);

    for (let i = 0; i < 40; i++) {
      const ready = await evalJs(`typeof window.executeGetReportWithLoading === 'function' && Array.isArray(window.state?.slots) && window.state.slots.length >= 65`);
      if (ready) break;
      await sleep(250);
    }

    // 1. Setup: Box 1 scanned, Box 2 declared Carry Forward, Box 3 already Mark Sold Out,
    // Box 4 unscanned & unresolved (50 tickets remaining -> 50 sold), Box 11 unscanned & unresolved (0 remaining -> 0 sold)
    await evalJs(`(() => {
      window.state.lotteryJurisdiction = 'GA';
      window.state.shiftStatus = 'SCANNING_END_SHIFT';
      window.state.shiftStartedAt = new Date().toISOString();
      window.state.dataCleared = false;
      window.state.soldOutThisShift = [];
      window.state.shiftHistory = [];
      window.state.slots.forEach(s => {
        s.status = 'EMPTY'; s.packNumber = null; s.basePackNumber = null; s.packCombined = null;
        s.needsActivation = false; s.isSoldOut = false; s.carriedOverSoldOut = false;
        s.scannedInEndShift = false; s.declaredOutThere = false; s.ticketsSold = 0;
        s.startTicket = 0; s.currentTicket = 0; delete s.endShiftResolution; delete s.isCountdown;
      });
      const setSlot = (box, patch) => Object.assign(window.state.slots.find(s => s.boxNumber === box), patch);
      setSlot(1, { status: 'ACTIVE', gameId: '1417', barcodePrefix: '1417', gameName: 'SCANNED GAME', price: 2, packSize: 150, packNumber: '0011001', startTicket: 10, currentTicket: 15, ticketsSold: 5, scannedInEndShift: true, isCountdown: false });
      setSlot(2, { status: 'ACTIVE', gameId: '1417', barcodePrefix: '1417', gameName: 'CARRIED GAME', price: 2, packSize: 150, packNumber: '0011002', startTicket: 20, currentTicket: 20, scannedInEndShift: false, declaredOutThere: true, endShiftResolution: 'CARRY_FORWARD', isCountdown: false });
      setSlot(3, { status: 'ACTIVE', gameId: '1904', barcodePrefix: '1904', gameName: 'MANUAL SOLD GAME', price: 2, packSize: 150, packNumber: '0011003', startTicket: 140, currentTicket: 140, isCountdown: false });
      window.markEndShiftSlotSoldOut(window.state.slots.find(s => s.boxNumber === 3));
      setSlot(4, { status: 'ACTIVE', gameId: '1898', barcodePrefix: '1898', gameName: 'UNSCANNED BOX 4', price: 5, packSize: 60, packNumber: '0044001', startTicket: 10, currentTicket: 10, scannedInEndShift: false, isCountdown: false });
      setSlot(11, { status: 'ACTIVE', gameId: '1910', barcodePrefix: '1910', gameName: 'UNSCANNED ZERO', price: 10, packSize: 30, packNumber: '0011004', startTicket: 30, currentTicket: 30, scannedInEndShift: false, isCountdown: false });
      window.renderHeaderAndMetrics();
      window.renderDispenserRack();
    })()`);

    // Trigger Get Report -> expect unscanned confirmation listing ONLY Boxes 4 & 11
    const confirmModal = await evalJs(`(() => {
      document.getElementById('mainShiftActionBtn')?.click();
      return {
        open: Boolean(document.getElementById('endShiftUnscannedConfirmModal')?.open),
        subtitle: document.getElementById('unscannedConfirmSubtitle')?.textContent?.trim(),
        count: document.getElementById('unscannedBoxesCount')?.textContent?.trim(),
        rows: Array.from(document.querySelectorAll('#unscannedConfirmList .unscanned-confirm-row')).map(el => el.textContent.trim()),
        step1Open: Boolean(document.getElementById('endShiftConfirmModal')?.open)
      };
    })()`);
    assert.equal(confirmModal.open, true);
    assert.equal(confirmModal.subtitle, 'Select only boxes that are SOLD OUT. Unchecked boxes stay active and unchanged.');
    assert.equal(confirmModal.count, '2');
    assert.equal(confirmModal.rows.length, 2);
    assert.ok(confirmModal.rows[0].includes('Box #4') && confirmModal.rows[0].includes('UNSCANNED BOX 4') && confirmModal.rows[0].includes('50 tickets'));
    assert.ok(confirmModal.rows[1].includes('Box #11') && confirmModal.rows[1].includes('UNSCANNED ZERO') && confirmModal.rows[1].includes('0 tickets'));
    assert.equal(confirmModal.step1Open, false);
    console.log('  PASS: 1. Get Report lists unresolved unscanned Boxes 4 & 11 with ticket counts and exact selective prompt');

    // Cancel keeps Boxes 4 & 11 ACTIVE
    const afterCancel = await evalJs(`(() => {
      document.getElementById('btnUnscannedCancel')?.click();
      const s4 = window.state.slots.find(s => s.boxNumber === 4);
      const s11 = window.state.slots.find(s => s.boxNumber === 11);
      return { open: Boolean(document.getElementById('endShiftUnscannedConfirmModal')?.open), b4: s4.status, b11: s11.status };
    })()`);
    assert.equal(afterCancel.open, false);
    assert.equal(afterCancel.b4, 'ACTIVE');
    assert.equal(afterCancel.b11, 'ACTIVE');
    console.log('  PASS: 2. Cancel preserves ACTIVE state');

    // Re-trigger Get Report, select Boxes 4 & 11 checkboxes explicitly, & confirm -> Step 1 shows preview "will be sold out" WITHOUT mutating boxes yet -> final confirm completes report -> stays SOLD_OUT into new shift
    await evalJs(`(() => {
      document.getElementById('mainShiftActionBtn')?.click();
      document.querySelectorAll('#unscannedConfirmList .unscanned-select-cb').forEach(cb => { cb.checked = true; cb.dispatchEvent(new Event('change', { bubbles: true })); });
      document.getElementById('btnUnscannedConfirmSoldOut')?.click();
    })()`);

    const step1AndReport = await evalJs(`(() => {
      const s4 = window.state.slots.find(s => s.boxNumber === 4);
      const s11 = window.state.slots.find(s => s.boxNumber === 11);
      const soldListText = document.getElementById('soldOutListContainer')?.textContent || '';
      const beforeFinal = {
        b4Status: s4.status,
        b11Status: s11.status,
        soldListText
      };
      document.getElementById('btnEndShiftStep1Next')?.click();
      document.getElementById('confConfirmBtn')?.click();
      return beforeFinal;
    })()`);
    assert.equal(step1AndReport.b4Status, 'ACTIVE', 'Box 4 stays ACTIVE until final confirm');
    assert.equal(step1AndReport.b11Status, 'ACTIVE', 'Box 11 stays ACTIVE until final confirm');
    assert.ok(step1AndReport.soldListText.includes('Box #4') && step1AndReport.soldListText.includes('will be sold out (50 sold)'));
    assert.ok(step1AndReport.soldListText.includes('Box #11') && step1AndReport.soldListText.includes('will be sold out (0 sold)'));

    let ended = false;
    for (let i = 0; i < 30; i++) {
      if (await evalJs(`window.state.shiftStatus === 'SHIFT_ENDED'`)) { ended = true; break; }
      await sleep(250);
    }
    assert.equal(ended, true, 'Reached SHIFT_ENDED after calculating animation');

    const reportAndNextShift = await evalJs(`(() => {
      const rows = window.buildShiftReportRows(window.state.slots, window.state.soldOutThisShift);
      const r4 = rows.find(r => r.boxNumber === 4);
      const r11 = rows.find(r => r.boxNumber === 11);
      const repHtml = document.getElementById('repDocTableBody1')?.innerHTML || '';
      document.getElementById('mainShiftActionBtn')?.click();
      const s4After = window.state.slots.find(s => s.boxNumber === 4);
      const s11After = window.state.slots.find(s => s.boxNumber === 11);
      return {
        r4Sold: r4?.sold, r4IsSoldOut: r4?.isSoldOut, r4Amt: r4?.amount,
        r11Sold: r11?.sold, r11IsSoldOut: r11?.isSoldOut, r11Tag: r11?.statusTag,
        repHasBox4: repHtml.includes('UNSCANNED BOX 4') && repHtml.includes('250.00'),
        repHasZero: repHtml.includes('Sold Out (0 sold)'),
        s4AfterStatus: s4After?.status, s4AfterCarried: s4After?.carriedOverSoldOut,
        s11AfterStatus: s11After?.status, s11AfterCarried: s11After?.carriedOverSoldOut,
        newShiftStatus: window.state.shiftStatus
      };
    })()`);
    assert.equal(reportAndNextShift.r4Sold, 50);
    assert.equal(reportAndNextShift.r4IsSoldOut, true);
    assert.equal(reportAndNextShift.r4Amt, 250);
    assert.equal(reportAndNextShift.r11Sold, 0);
    assert.equal(reportAndNextShift.r11IsSoldOut, true);
    assert.equal(reportAndNextShift.r11Tag, 'Sold Out (0 sold)');
    assert.equal(reportAndNextShift.repHasBox4, true);
    assert.equal(reportAndNextShift.repHasZero, true);
    assert.equal(reportAndNextShift.s4AfterStatus, 'SOLD_OUT');
    assert.equal(reportAndNextShift.s4AfterCarried, true);
    assert.equal(reportAndNextShift.s11AfterStatus, 'SOLD_OUT');
    assert.equal(reportAndNextShift.s11AfterCarried, true);
    assert.equal(reportAndNextShift.newShiftStatus, 'IN_PROGRESS');
    console.log('  PASS: 3. Confirm marks sold out consistently and boxes stay SOLD_OUT into New Shift');

    // 4. Verify Step 1 never shows "Every active box was scanned" when an active box was skipped (Carry Forward) & nothing sold out
    const skippedEmptyMsg = await evalJs(`(() => {
      window.state.shiftStatus = 'SCANNING_END_SHIFT';
      window.state.soldOutThisShift = [];
      window.state.shiftHistory = [];
      window.state.slots.forEach(s => {
        s.status = 'EMPTY'; s.packNumber = null; s.basePackNumber = null; s.packCombined = null;
        s.needsActivation = false; s.isSoldOut = false; s.carriedOverSoldOut = false;
        s.scannedInEndShift = false; s.declaredOutThere = false; s.ticketsSold = 0;
        s.startTicket = 0; s.currentTicket = 0; delete s.endShiftResolution;
      });
      Object.assign(window.state.slots.find(s => s.boxNumber === 5), {
        status: 'ACTIVE', gameId: '1417', barcodePrefix: '1417', gameName: 'SKIPPED BOX',
        price: 2, packSize: 150, packNumber: '0055001', startTicket: 5, currentTicket: 5,
        scannedInEndShift: false, declaredOutThere: true, endShiftResolution: 'CARRY_FORWARD'
      });
      document.getElementById('mainShiftActionBtn')?.click();
      const txt = document.getElementById('soldOutListContainer')?.textContent || '';
      document.getElementById('confCancelBtn')?.click();
      return txt;
    })()`);
    assert.equal(skippedEmptyMsg.includes('Every active box was scanned'), false, `Wrong copy removed when boxes skipped (got "${skippedEmptyMsg}")`);
    assert.ok(skippedEmptyMsg.includes('carried forward'), `Expected carried forward copy, got "${skippedEmptyMsg}"`);
    console.log(`  PASS: 4. Skipped boxes remove misleading "Every active box was scanned" text ("${skippedEmptyMsg.trim()}")`);

    console.log('\nALL ISSUE 6 TESTS PASSED (4 / 4)');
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
