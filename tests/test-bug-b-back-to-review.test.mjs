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
  const API_PORT = 3093;
  const VITE_PORT = 5193;
  const CDP_PORT = 9363;
  const BASE_URL = process.env.POS_BASE_URL || `http://127.0.0.1:${VITE_PORT}`;
  const useExternal = Boolean(process.env.POS_BASE_URL);

  const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lotto-bug-b-data-'));
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lotto-bug-b-chrome-'));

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

    // 4 active boxes total: Box 3 scanned (1 of 4 scanned), Boxes 1, 2, 4 unscanned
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
      const setSlot = (b, p) => Object.assign(window.state.slots.find(s => s.boxNumber === b), p);
      setSlot(1, { status: 'ACTIVE', gameId: '1417', barcodePrefix: '1417', gameName: '5X Money', price: 1, packSize: 300, packNumber: '0670170', startTicket: 58, currentTicket: 58, scannedInEndShift: false, isCountdown: false });
      setSlot(2, { status: 'ACTIVE', gameId: '1904', barcodePrefix: '1904', gameName: '15xtra', price: 2, packSize: 150, packNumber: '0011707', startTicket: 49, currentTicket: 49, scannedInEndShift: false, isCountdown: false });
      setSlot(3, { status: 'ACTIVE', gameId: '1904', barcodePrefix: '1904', gameName: '15xtra', price: 2, packSize: 150, packNumber: '0025565', startTicket: 26, currentTicket: 29, ticketsSold: 3, scannedInEndShift: true, isCountdown: false });
      setSlot(4, { status: 'ACTIVE', gameId: '1898', barcodePrefix: '1898', gameName: 'Cross Word', price: 3, packSize: 100, packNumber: '0019424', startTicket: 47, currentTicket: 47, scannedInEndShift: false, isCountdown: false });
      window.renderHeaderAndMetrics();
      window.renderDispenserRack();
    })()`);

    // 1. Confirm unscanned modal -> MUST NOT mutate boxes yet; must preview "will be sold out" and leave dashboard at 1 of 4 scanned
    const afterUnscannedConfirm = await evalJs(`(() => {
      const initialBtnText = document.getElementById('mainShiftActionBtn')?.textContent?.replace(/\\s+/g, ' ').trim();
      document.getElementById('mainShiftActionBtn')?.click();
      document.querySelectorAll('#unscannedConfirmList .unscanned-select-cb').forEach(cb => { cb.checked = true; cb.dispatchEvent(new Event('change', { bubbles: true })); });
      document.getElementById('btnUnscannedConfirmSoldOut')?.click();
      const s1 = window.state.slots.find(s => s.boxNumber === 1);
      const s2 = window.state.slots.find(s => s.boxNumber === 2);
      const s4 = window.state.slots.find(s => s.boxNumber === 4);
      const btnTextAfter = document.getElementById('mainShiftActionBtn')?.textContent?.replace(/\\s+/g, ' ').trim();
      const soldItems = Array.from(document.querySelectorAll('#soldOutListContainer .sold-out-item')).map(el => el.textContent.replace(/\\s+/g, ' ').trim());
      return {
        initialBtnText,
        btnTextAfter,
        step1Open: Boolean(document.getElementById('endShiftConfirmModal')?.open),
        soldCountHeader: document.getElementById('confSoldOutCount')?.textContent?.trim(),
        soldItems,
        soldOutLen: window.state.soldOutThisShift.length,
        statuses: [s1.status, s2.status, s4.status],
        scannedFlags: [s1.scannedInEndShift, s2.scannedInEndShift, s4.scannedInEndShift]
      };
    })()`);

    assert.equal(afterUnscannedConfirm.initialBtnText, 'Get Report 1 of 4 scanned');
    assert.equal(afterUnscannedConfirm.btnTextAfter, 'Get Report 1 of 4 scanned', 'Dashboard scanned count stays 1 of 4 scanned');
    assert.equal(afterUnscannedConfirm.step1Open, true);
    assert.deepEqual(afterUnscannedConfirm.statuses, ['ACTIVE', 'ACTIVE', 'ACTIVE'], 'No slot becomes SOLD_OUT before final close');
    assert.deepEqual(afterUnscannedConfirm.scannedFlags, [false, false, false]);
    assert.equal(afterUnscannedConfirm.soldOutLen, 0, 'soldOutThisShift stays empty before final close');
    assert.equal(afterUnscannedConfirm.soldCountHeader, '3');
    assert.equal(afterUnscannedConfirm.soldItems.length, 3);
    assert.ok(afterUnscannedConfirm.soldItems[0].includes('Box #1') && afterUnscannedConfirm.soldItems[0].includes('will be sold out (242 sold)'));
    assert.ok(afterUnscannedConfirm.soldItems[1].includes('Box #2') && afterUnscannedConfirm.soldItems[1].includes('will be sold out (101 sold)'));
    assert.ok(afterUnscannedConfirm.soldItems[2].includes('Box #4') && afterUnscannedConfirm.soldItems[2].includes('will be sold out (53 sold)'));
    console.log('  PASS: 1. Unscanned confirm previews "will be sold out" without changing slots or dashboard count');

    // 2. Click "Back to Review" -> leaves boxes ACTIVE, unscanned, and dashboard at 1 of 4 scanned
    const afterBackToReview = await evalJs(`(() => {
      document.getElementById('confCancelBtn')?.click();
      const s1 = window.state.slots.find(s => s.boxNumber === 1);
      const s2 = window.state.slots.find(s => s.boxNumber === 2);
      const s4 = window.state.slots.find(s => s.boxNumber === 4);
      const btnText = document.getElementById('mainShiftActionBtn')?.textContent?.replace(/\\s+/g, ' ').trim();
      const rackSoldCards = document.querySelectorAll('.box-card.sold-out-box').length;
      return {
        modalOpen: Boolean(document.getElementById('endShiftConfirmModal')?.open),
        btnText,
        rackSoldCards,
        soldOutLen: window.state.soldOutThisShift.length,
        statuses: [s1.status, s2.status, s4.status],
        scannedFlags: [s1.scannedInEndShift, s2.scannedInEndShift, s4.scannedInEndShift]
      };
    })()`);
    assert.equal(afterBackToReview.modalOpen, false);
    assert.equal(afterBackToReview.btnText, 'Get Report 1 of 4 scanned');
    assert.equal(afterBackToReview.rackSoldCards, 0);
    assert.equal(afterBackToReview.soldOutLen, 0);
    assert.deepEqual(afterBackToReview.statuses, ['ACTIVE', 'ACTIVE', 'ACTIVE']);
    assert.deepEqual(afterBackToReview.scannedFlags, [false, false, false]);
    console.log('  PASS: 2. "Back to Review" leaves all boxes active, unscanned, and dashboard "1 of 4 scanned"');

    // 3. Re-open, go to Step 2, close with X button -> still leaves everything ACTIVE and unscanned
    const afterCloseX = await evalJs(`(() => {
      document.getElementById('mainShiftActionBtn')?.click();
      document.querySelectorAll('#unscannedConfirmList .unscanned-select-cb').forEach(cb => { cb.checked = true; cb.dispatchEvent(new Event('change', { bubbles: true })); });
      document.getElementById('btnUnscannedConfirmSoldOut')?.click();
      document.getElementById('btnEndShiftStep1Next')?.click();
      document.getElementById('closeEndShiftConfirmBtn')?.click();
      const s1 = window.state.slots.find(s => s.boxNumber === 1);
      const s2 = window.state.slots.find(s => s.boxNumber === 2);
      const s4 = window.state.slots.find(s => s.boxNumber === 4);
      return {
        modalOpen: Boolean(document.getElementById('endShiftConfirmModal')?.open),
        btnText: document.getElementById('mainShiftActionBtn')?.textContent?.replace(/\\s+/g, ' ').trim(),
        soldOutLen: window.state.soldOutThisShift.length,
        statuses: [s1.status, s2.status, s4.status]
      };
    })()`);
    assert.equal(afterCloseX.modalOpen, false);
    assert.equal(afterCloseX.btnText, 'Get Report 1 of 4 scanned');
    assert.equal(afterCloseX.soldOutLen, 0);
    assert.deepEqual(afterCloseX.statuses, ['ACTIVE', 'ACTIVE', 'ACTIVE']);
    console.log('  PASS: 3. Closing popup with X after Step 1 Next still leaves boxes ACTIVE and unscanned');

    // 4. Final Confirm -> NOW marks Boxes 1, 2, 4 as SOLD_OUT cleanly and persists across New Shift
    await evalJs(`(() => {
      document.getElementById('mainShiftActionBtn')?.click();
      document.querySelectorAll('#unscannedConfirmList .unscanned-select-cb').forEach(cb => { cb.checked = true; cb.dispatchEvent(new Event('change', { bubbles: true })); });
      document.getElementById('btnUnscannedConfirmSoldOut')?.click();
      document.getElementById('btnEndShiftStep1Next')?.click();
      document.getElementById('confConfirmBtn')?.click();
    })()`);
    let ended = false;
    for (let i = 0; i < 30; i++) {
      if (await evalJs(`window.state.shiftStatus === 'SHIFT_ENDED'`)) { ended = true; break; }
      await sleep(250);
    }
    assert.equal(ended, true, 'Reached SHIFT_ENDED');

    const finalState = await evalJs(`(() => {
      const s1 = window.state.slots.find(s => s.boxNumber === 1);
      const s2 = window.state.slots.find(s => s.boxNumber === 2);
      const s3 = window.state.slots.find(s => s.boxNumber === 3);
      const s4 = window.state.slots.find(s => s.boxNumber === 4);
      const repSub = document.getElementById('repDocSubtotal')?.textContent?.trim();
      return {
        statuses: [s1.status, s2.status, s3.status, s4.status],
        soldCounts: [s1.ticketsSold, s2.ticketsSold, s3.ticketsSold, s4.ticketsSold],
        soldOutThisShiftCount: window.state.soldOutThisShift.length,
        repSub
      };
    })()`);
    assert.deepEqual(finalState.statuses, ['SOLD_OUT', 'SOLD_OUT', 'ACTIVE', 'SOLD_OUT']);
    assert.deepEqual(finalState.soldCounts, [242, 101, 3, 53]);
    assert.equal(finalState.soldOutThisShiftCount, 3);
    assert.equal(finalState.repSub, '$609.00');
    console.log('  PASS: 4. Final confirm marks Boxes 1, 2, 4 SOLD_OUT (242, 101, 53) and computes $609.00');
    console.log('\nALL BUG B TESTS PASSED (4 / 4)');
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
