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
  const CDP_PORT = 9362;
  const BASE_URL = process.env.POS_BASE_URL || `http://127.0.0.1:${VITE_PORT}`;
  const useExternal = Boolean(process.env.POS_BASE_URL);

  const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lotto-issue4-data-'));
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lotto-issue4-chrome-'));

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
      } else if (msg.method === 'Runtime.exceptionThrown') {
        console.error('PAGE_EXC:', msg.params.exceptionDetails?.exception?.description || msg.params.exceptionDetails?.text);
      } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
        console.error('CONSOLE_ERR:', msg.params.args?.map(a => a.value ?? a.description).join(' '));
      }
    };
    const evalJs = async expr => {
      const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
      if (r.exceptionDetails) {
        throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text || 'Eval error');
      }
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
      await sleep(220);
    };

    await new Promise(r => ws.onopen = r);
    await send('Runtime.enable');
    await send('Page.enable');
    await send('Page.navigate', { url: `${BASE_URL}/app/?bypass_login=1` });
    await sleep(1200);

    for (let i = 0; i < 40; i++) {
      const ready = await evalJs(`typeof window.handleSetBoxForTicket === 'function' && Array.isArray(window.state?.slots) && window.state.slots.length >= 65`);
      if (ready) break;
      await sleep(250);
    }

    // Setup: GA store in SCANNING_END_SHIFT; Box 8 active with Old Pack 0010010 (30 pack, opened 0)
    await evalJs(`(() => {
      window.state.lotteryJurisdiction = 'GA';
      window.state.shiftStatus = 'SCANNING_END_SHIFT';
      window.state.shiftStartedAt = new Date().toISOString();
      window.state.dataCleared = false;
      window.state.inStockInventory = [];
      window.state.inventory = [];
      window.state.soldOutThisShift = [];
      window.state.shiftHistory = [];
      window.state.slots.forEach(s => {
        s.status = 'EMPTY'; s.packNumber = null; s.basePackNumber = null; s.packCombined = null;
        s.needsActivation = false; s.isSoldOut = false; s.carriedOverSoldOut = false;
        s.scannedInEndShift = false; s.declaredOutThere = false; s.ticketsSold = 0;
        s.startTicket = 0; s.currentTicket = 0; delete s.endShiftResolution; delete s.isCountdown;
      });
      Object.assign(window.state.slots.find(s => s.boxNumber === 8), {
        status: 'ACTIVE', gameId: 'g1417', barcodePrefix: '1417', gameName: 'OLD BOX 8 PACK',
        price: 10, packSize: 30, packNumber: '0010010', startTicket: 0, currentTicket: 0,
        scannedInEndShift: false, isCountdown: false
      });
      window.renderHeaderAndMetrics();
      window.renderDispenserRack();
    })()`);

    // 1. Scan new pack 1917-0037511-024 (NOT in Safe) during End Shift -> auto-fills scanned #24 (editable); clearing it still blocks!
    await evalJs(`window.processScannedBarcode('19170037511024');`);
    await sleep(200);
    const modalInit = await evalJs(`(() => ({
      open: Boolean(document.getElementById('setBoxModal')?.open),
      openInputVal: document.getElementById('setBoxOpenTicketInput')?.value,
      boxInputVal: document.getElementById('setBoxNumberInput')?.value
    }))()`);
    assert.equal(modalInit.open, true);
    assert.equal(modalInit.openInputVal, '24', 'Opening Ticket # auto-fills with scanned ticket 24');

    // Choose Box 8 (occupied by Old Pack) + Sold out option, clear Opening Ticket # to BLANK -> must block!
    await evalJs(`(() => {
      const bi = document.getElementById('setBoxNumberInput');
      bi.value = '8';
      bi.dispatchEvent(new Event('input', { bubbles: true }));
      const oi = document.getElementById('setBoxOpenTicketInput');
      oi.value = '';
      oi.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await sleep(150);
    await realClick('#optConflictSoldOut');
    await realClick('#btnSetBoxConfirm');

    const afterBlankAttempt = await evalJs(`(() => {
      const s8 = window.state.slots.find(s => s.boxNumber === 8);
      const directRet = window.handleSetBoxForTicket(9, '19170037519024', { id: 'g1917', name: 'CA$H 25', price: 10, packSize: 30, barcodePrefix: '1917' }, null, 'CA$H 25', 10, 30);
      const s9 = window.state.slots.find(s => s.boxNumber === 9);
      return {
        modalStillOpen: Boolean(document.getElementById('setBoxModal')?.open),
        s8Pack: s8?.packNumber,
        s8Status: s8?.status,
        soldOutCount: (window.state.soldOutThisShift || []).length,
        directFallbackBlocked: directRet,
        s9Status: s9?.status
      };
    })()`);
    assert.equal(afterBlankAttempt.modalStillOpen, true, 'Modal stays open when Opening Ticket # is blank');
    assert.equal(afterBlankAttempt.s8Pack, '0010010', 'Old pack in Box 8 not overwritten on blank Opening #');
    assert.equal(afterBlankAttempt.s8Status, 'ACTIVE');
    assert.equal(afterBlankAttempt.soldOutCount, 0, 'Old pack not prematurely modified when Opening # missing');
    assert.equal(afterBlankAttempt.directFallbackBlocked, false, 'Direct call with blank Opening # refuses to default opening to 24');
    assert.equal(afterBlankAttempt.s9Status, 'EMPTY', 'Rejected direct assignment leaves Box 9 EMPTY');
    console.log('  PASS: 1. Non-Safe pack with blank Opening Ticket # blocks before continuing and never defaults to closing #24');

    // 2. Enter Opening Ticket # = 0 and Confirm -> marks Old Pack SOLD OUT (30 sold), stages New Pack (0 -> 24)
    await evalJs(`(() => {
      const oi = document.getElementById('setBoxOpenTicketInput');
      oi.value = '0';
      oi.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await realClick('#btnSetBoxConfirm');
    await sleep(250);

    const afterStage = await evalJs(`(() => {
      const s8 = window.state.slots.find(s => s.boxNumber === 8);
      return {
        modalClosed: !document.getElementById('setBoxModal')?.open,
        s8Pack: s8?.packNumber,
        s8NeedsAct: Boolean(s8?.needsActivation),
        s8Start: s8?.startTicket,
        s8Curr: s8?.currentTicket,
        oldPackSo: (window.state.soldOutThisShift || []).find(so => so.packNumber === '0010010')
      };
    })()`);
    assert.equal(afterStage.modalClosed, true);
    assert.equal(afterStage.s8Pack, '0037511');
    assert.equal(afterStage.s8NeedsAct, true);
    assert.equal(afterStage.s8Start, 0);
    assert.equal(afterStage.s8Curr, 24);
    assert.ok(afterStage.oldPackSo && afterStage.oldPackSo.isSoldOut && afterStage.oldPackSo.ticketsSold === 30,
      `Old pack preserved as SOLD OUT with 30 sold (got ${JSON.stringify(afterStage.oldPackSo)})`);

    // 3. Complete Activate directly -> Confirm activation (NO second Box number popup!) -> New pack shows 24 sold, Old pack stays SOLD OUT
    await realClick('.box-card[data-box="8"] .btn-card-activate');
    const actModalCheck = await evalJs(`(() => ({
      detailsOpen: Boolean(document.getElementById('setTicketDetailsModal')?.open),
      setBoxOpen: Boolean(document.getElementById('setBoxModal')?.open),
      boxText: document.getElementById('setTicketActivationBoxDisplay')?.textContent?.trim(),
      openText: document.getElementById('setTicketActivationOpenDisplay')?.textContent?.trim(),
      btnText: document.getElementById('btnTicketDetailsNext')?.textContent?.trim()
    }))()`);
    assert.equal(actModalCheck.detailsOpen, true);
    assert.equal(actModalCheck.setBoxOpen, false, 'Activate does NOT reopen Box number popup');
    assert.equal(actModalCheck.boxText, '#8');
    assert.equal(actModalCheck.openText, '#000');
    assert.equal(actModalCheck.btnText, 'Confirm activation');
    await realClick('#btnTicketDetailsNext');
    await sleep(300);
    assert.equal(await evalJs(`Boolean(document.getElementById('setBoxModal')?.open)`), false, 'Confirm activation finishes without Box number popup');

    // Run Get Report -> Step 1 -> Step 2 -> Finish & Generate Report
    await realClick('#mainShiftActionBtn');
    const step1SoldOutText = await evalJs(`document.getElementById('soldOutListContainer')?.textContent || ''`);
    await realClick('#btnEndShiftStep1Next');
    await realClick('#confConfirmBtn');

    let ended = false;
    for (let i = 0; i < 30; i++) {
      if (await evalJs(`window.state.shiftStatus === 'SHIFT_ENDED'`)) { ended = true; break; }
      await sleep(250);
    }
    assert.equal(ended, true, 'Shift closed after End Shift activation');

    const finalReport = await evalJs(`(() => {
      const s8 = window.state.slots.find(s => s.boxNumber === 8);
      const rows = window.buildShiftReportRows(window.state.slots, window.state.soldOutThisShift);
      const oldRow = rows.find(r => r.boxNumber === 8 && r.isSoldOut);
      const newRow = rows.find(r => r.boxNumber === 8 && !r.isSoldOut);
      return {
        s8Start: s8.startTicket, s8Curr: s8.currentTicket, s8Sold: s8.ticketsSold, s8Scanned: s8.scannedInEndShift,
        oldRowSold: oldRow?.sold, oldRowTag: oldRow?.statusTag,
        newRowOpen: newRow?.startTicket, newRowClose: newRow?.closeTicket, newRowSold: newRow?.sold
      };
    })()`);
    assert.equal(finalReport.s8Start, 0);
    assert.equal(finalReport.s8Curr, 24);
    assert.equal(finalReport.s8Sold, 24);
    assert.equal(finalReport.s8Scanned, true);
    assert.equal(finalReport.oldRowSold, 30);
    assert.equal(finalReport.oldRowTag, 'SOLD OUT');
    assert.equal(finalReport.newRowOpen, 0);
    assert.equal(finalReport.newRowClose, 24);
    assert.equal(finalReport.newRowSold, 24);
    assert.ok(step1SoldOutText.includes('Box #8') && step1SoldOutText.includes('30 sold'));
    console.log('  PASS: 2. Old pack stays SOLD OUT (30 sold) and new pack reports 24 sold (0 -> 24)');

    // 4. Countdown pack NOT in Safe (#005 scanned, Opening # = 29 entered) -> 29 - 5 = 24 sold
    await evalJs(`(() => {
      window.state.shiftStatus = 'SCANNING_END_SHIFT';
      window.state.inStockInventory = [];
      window.state.slots.forEach(s => { s.status = 'EMPTY'; s.packNumber = null; s.needsActivation = false; });
      window.processScannedBarcode('19170037522005');
    })()`);
    await sleep(200);
    await evalJs(`(() => {
      document.getElementById('setBoxNumberInput').value = '14';
      document.getElementById('setBoxOpenTicketInput').value = '29';
    })()`);
    await realClick('#btnSetBoxConfirm');
    await realClick('.box-card[data-box="14"] .btn-card-activate');
    await realClick('#btnTicketDetailsNext');
    await sleep(300);

    const descRes = await evalJs(`(() => {
      const s14 = window.state.slots.find(s => s.boxNumber === 14);
      return { start: s14.startTicket, curr: s14.currentTicket, sold: s14.ticketsSold, isCountdown: s14.isCountdown };
    })()`);
    assert.equal(descRes.isCountdown, true);
    assert.equal(descRes.start, 29);
    assert.equal(descRes.curr, 5);
    assert.equal(descRes.sold, 24);
    console.log('  PASS: 3. Countdown non-Safe new pack with Opening #29 and Closing #5 reports 24 sold');

    console.log('\nALL ISSUE 4 TESTS PASSED (3 / 3)');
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
