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
  const API_PORT = 3089;
  const VITE_PORT = 5189;
  const CDP_PORT = 9359;
  const BASE_URL = process.env.POS_BASE_URL || `http://127.0.0.1:${VITE_PORT}`;
  const useExternal = Boolean(process.env.POS_BASE_URL);

  const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lotto-bug-e-data-'));
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lotto-bug-e-chrome-'));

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
      await sleep(200);
    };
    const scanViaInput = async (barcode) => {
      await evalJs(`(() => {
        const inp = document.getElementById('barcodeInput');
        inp.focus();
        inp.value = ${JSON.stringify(barcode)};
        inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      })()`);
      await sleep(250);
    };
    const closeShiftClean = async () => {
      await evalJs(`(() => {
        document.getElementById('mainShiftActionBtn')?.click();
        if (document.getElementById('endShiftUnscannedConfirmModal')?.open) {
          document.getElementById('btnUnscannedConfirmSoldOut')?.click();
        }
        document.getElementById('btnEndShiftStep1Next')?.click();
        document.getElementById('confConfirmBtn')?.click();
      })()`);
      for (let i = 0; i < 35; i++) {
        if (await evalJs(`window.state?.shiftStatus === 'SHIFT_ENDED'`)) return;
        await sleep(250);
      }
      throw new Error('Shift did not reach SHIFT_ENDED');
    };
    const resetCleanEndShift = async (customGames = []) => {
      await evalJs(`(() => {
        window.state.lotteryJurisdiction = 'GA';
        window.state.shiftStatus = 'SCANNING_END_SHIFT';
        window.state.shiftNumber = 1;
        window.state.shiftStartedAt = new Date().toISOString();
        window.state.dataCleared = false;
        window.state.soldOutThisShift = [];
        window.state.inStockInventory = [];
        window.state.shiftHistory = [];
        window.state.customGames = ${JSON.stringify(customGames)};
        window.state.slots.forEach(s => {
          s.status = 'EMPTY'; s.packNumber = null; s.basePackNumber = null; s.packCombined = null;
          s.needsActivation = false; s.isSoldOut = false; s.carriedOverSoldOut = false;
          s.scannedInEndShift = false; s.declaredOutThere = false; s.ticketsSold = 0;
          s.startTicket = 0; s.currentTicket = 0; delete s.endShiftResolution; delete s.isCountdown;
        });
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

    // 1. COUNT-UP OPTION 1 + OPTION 3 CUSTOM + NO BLANK-0 GUESSING + NO TEXT DISAGREEMENT
    await resetCleanEndShift();
    await scanViaInput('14180996564082'); // 10X MONEY, $2, 150 tix, scanned #082
    const initModal = await evalJs(`(() => ({
      setBoxOpen: Boolean(document.getElementById('setBoxModal')?.open),
      openInputVal: document.getElementById('setBoxOpenTicketInput')?.value,
      choiceVisible: getComputedStyle(document.getElementById('setBoxOpeningChoicePanel')).display !== 'none',
      safeVisible: getComputedStyle(document.getElementById('setBoxSafeOpenBanner')).display !== 'none',
      opt1Preview: document.getElementById('openChoiceFirstPreview')?.textContent?.trim(),
      opt2Preview: document.getElementById('openChoiceScannedPreview')?.textContent?.trim(),
      countDisplay: document.getElementById('step2TicketsCountDisplay')?.textContent?.trim(),
      previewText: document.getElementById('setBoxOpenPreviewBox')?.textContent?.trim()
    }))()`);
    assert.equal(initModal.setBoxOpen, true);
    assert.equal(initModal.openInputVal, '', 'Never pre-fills Open # with 0 for unknown non-Safe mid-pack');
    assert.equal(initModal.choiceVisible, true);
    assert.equal(initModal.safeVisible, false);
    assert.equal(initModal.opt1Preview, '82 tickets sold = $164.00');
    assert.equal(initModal.opt2Preview, '0 tickets sold');
    assert.equal(initModal.countDisplay.includes('starts at ticket 082'), false, 'Never claims starts at ticket 082 while Open # is blank');

    // Choosing Option 3 ("Another opening number") + using popup keypad "2", "5" updates Open # & live preview cleanly
    await realClick('#btnOpenChoiceCustom');
    await realClick('.setbox-kp-btn[data-key="2"]');
    await realClick('.setbox-kp-btn[data-key="5"]');
    const opt3Check = await evalJs(`(() => ({
      openVal: document.getElementById('setBoxOpenTicketInput')?.value,
      countDisplay: document.getElementById('step2TicketsCountDisplay')?.textContent?.trim(),
      previewText: document.getElementById('setBoxOpenPreviewBox')?.textContent?.trim()
    }))()`);
    assert.equal(opt3Check.openVal, '25');
    assert.ok(opt3Check.previewText?.includes('57 tickets sold = $114.00'));
    assert.ok(opt3Check.countDisplay?.includes('Opening #025') && !opt3Check.countDisplay?.includes('starts at ticket 082'));

    // Switching to Option 1 ("This book was already in the box this shift") -> 0 -> 82 sold = $164.00
    await realClick('#btnOpenChoiceFirstTicket');
    const opt1Check = await evalJs(`(() => ({
      openVal: document.getElementById('setBoxOpenTicketInput')?.value,
      countDisplay: document.getElementById('step2TicketsCountDisplay')?.textContent?.trim(),
      previewText: document.getElementById('setBoxOpenPreviewBox')?.textContent?.trim()
    }))()`);
    assert.equal(opt1Check.openVal, '0');
    assert.ok(opt1Check.previewText?.includes('82 tickets sold = $164.00'));
    assert.ok(opt1Check.countDisplay?.includes('Opening #000') && !opt1Check.countDisplay?.includes('starts at ticket 082'));

    await realClick('#btnSetBoxConfirm');
    await realClick('.box-card[data-box="1"] .btn-card-activate');
    await realClick('#btnTicketDetailsNext');
    await sleep(200);
    const cuOpt1Slot = await evalJs(`(() => {
      const s = window.state.slots.find(x => x.boxNumber === 1);
      return { start: s.startTicket, curr: s.currentTicket, sold: s.ticketsSold, status: s.status };
    })()`);
    assert.deepEqual(cuOpt1Slot, { start: 0, curr: 82, sold: 82, status: 'ACTIVE' });
    console.log('  PASS: 1. Count-up Option 1 & Option 3 previews work and never disagree with "starts at ticket N"');

    // 2. FRESH ACTIVATION (scan 082, Option 2 = 0 sold -> close/Start New Shift -> End Shift scan 090 = 8 sold) + Report consistency
    await resetCleanEndShift();
    await scanViaInput('14180996564082');
    await realClick('#btnOpenChoiceScannedTicket');
    const opt2Check = await evalJs(`(() => ({
      openVal: document.getElementById('setBoxOpenTicketInput')?.value,
      countDisplay: document.getElementById('step2TicketsCountDisplay')?.textContent?.trim(),
      previewText: document.getElementById('setBoxOpenPreviewBox')?.textContent?.trim()
    }))()`);
    assert.equal(opt2Check.openVal, '82');
    assert.ok(opt2Check.previewText?.includes('0 tickets sold'));
    assert.equal(opt2Check.countDisplay, '150 tickets · starts at ticket 082');

    await realClick('#btnSetBoxConfirm');
    await realClick('.box-card[data-box="1"] .btn-card-activate');
    await realClick('#btnTicketDetailsNext');
    await sleep(200);
    await closeShiftClean();

    const shift1Reports = await evalJs(`(() => {
      const r1 = document.getElementById('repDocTableBody1')?.textContent?.replace(/\\s+/g, ' ').trim();
      const repSub = document.getElementById('repDocSubtotal')?.textContent?.trim();
      document.getElementById('navDayReport')?.click();
      const drRow = document.querySelector('#drReportTableBody tr:not(.dr-row-empty)')?.textContent?.replace(/\\s+/g, ' ').trim();
      document.getElementById('navHistory')?.click();
      const histRow = document.querySelector('#histTableBody tr[data-shift-id]')?.textContent?.replace(/\\s+/g, ' ').trim();
      document.getElementById('navSellCounter')?.click();
      document.getElementById('mainShiftActionBtn')?.click(); // Start New Shift
      return { r1, repSub, drRow, histRow };
    })()`);
    assert.ok(shift1Reports.repSub === '$0.00');
    assert.ok(/10x money/i.test(shift1Reports.r1) && shift1Reports.r1.includes('082'), `Got Get Report row: ${shift1Reports.r1}`);
    assert.ok(shift1Reports.drRow?.includes('082') && shift1Reports.drRow?.includes('$0.00'));
    assert.ok(shift1Reports.histRow?.includes('$0.00'));

    // Now enter End Shift in Shift 2 and scan #090 -> must calculate 90 - 82 = 8 sold ($16.00)
    await evalJs(`document.getElementById('mainShiftActionBtn')?.click();`);
    await scanViaInput('14180996564090');
    const shift2Scan = await evalJs(`(() => {
      const s1 = window.state.slots.find(x => x.boxNumber === 1);
      return { start: s1.startTicket, curr: s1.currentTicket, sold: s1.ticketsSold, isCd: s1.isCountdown };
    })()`);
    assert.deepEqual(shift2Scan, { start: 82, curr: 90, sold: 8, isCd: false });
    await closeShiftClean();

    const shift2Reports = await evalJs(`(() => {
      const repSub = document.getElementById('repDocSubtotal')?.textContent?.trim();
      const repRow = Array.from(document.querySelectorAll('#repDocTableBody1 tr')).find(tr => /10x money/i.test(tr.textContent))?.textContent?.replace(/\\s+/g, ' ').trim();
      document.getElementById('navDayReport')?.click();
      const drTotal = document.getElementById('drSheetTotalSales')?.textContent?.trim();
      const drRow = Array.from(document.querySelectorAll('#drReportTableBody tr')).find(tr => /10x money/i.test(tr.textContent))?.textContent?.replace(/\\s+/g, ' ').trim();
      document.getElementById('navHistory')?.click();
      const histRow = document.querySelector('#histTableBody tr[data-shift-id]')?.textContent?.replace(/\\s+/g, ' ').trim();
      return { repSub, repRow, drTotal, drRow, histRow };
    })()`);
    assert.equal(shift2Reports.repSub, '$16.00');
    assert.ok(shift2Reports.repRow?.includes('082') && shift2Reports.repRow?.includes('090') && shift2Reports.repRow?.includes('16.00'));
    assert.equal(shift2Reports.drTotal, '$16.00');
    assert.ok(shift2Reports.drRow?.includes('082') && shift2Reports.drRow?.includes('090') && shift2Reports.drRow?.includes('$16.00'));
    assert.ok(shift2Reports.histRow?.includes('$16.00') && shift2Reports.histRow?.includes('8'));
    console.log('  PASS: 2. Fresh activation (scan 082, Option 2 -> 0 sold; End Shift scan 090 -> 8 sold / $16.00) matches everywhere');

    // 3. COUNTDOWN PACK OPTION 1 (known countdown game -> first ticket 59 -> scan 035 = 24 sold / $120) & OPTION 2 (35 -> 0 sold -> End Shift scan 020 = 15 sold / $75)
    await resetCleanEndShift([
      { id: 'cd1888', name: 'COUNTDOWN 60', price: 5, packSize: 60, barcodePrefix: '1888', jurisdiction: 'GA', isCountdown: true },
      { id: 'cd1889', name: 'AUTO CD GAME', price: 5, packSize: 60, barcodePrefix: '1889', jurisdiction: 'GA' }
    ]);
    await scanViaInput('18880055551035');
    const cdOpt1Preview = await evalJs(`(() => ({
      opt1Preview: document.getElementById('openChoiceFirstPreview')?.textContent?.trim(),
      opt2Preview: document.getElementById('openChoiceScannedPreview')?.textContent?.trim()
    }))()`);
    assert.equal(cdOpt1Preview.opt1Preview, '24 tickets sold = $120.00');
    assert.equal(cdOpt1Preview.opt2Preview, '0 tickets sold');
    await realClick('#btnOpenChoiceFirstTicket');
    const cdOpt1Chosen = await evalJs(`document.getElementById('setBoxOpenTicketInput')?.value`);
    assert.equal(cdOpt1Chosen, '59', 'Countdown book first ticket is packSize - 1 (59)');
    await realClick('#btnSetBoxConfirm');
    await realClick('.box-card[data-box="1"] .btn-card-activate');
    await realClick('#btnTicketDetailsNext');
    await sleep(200);
    const cdBox1 = await evalJs(`window.state.slots.find(x => x.boxNumber === 1)`);
    assert.equal(cdBox1.startTicket, 59);
    assert.equal(cdBox1.currentTicket, 35);
    assert.equal(cdBox1.ticketsSold, 24);
    assert.equal(cdBox1.isCountdown, true);

    // Countdown Option 2 on second box (fresh activation at #035 -> 0 sold -> Next shift scan #020 -> 15 sold)
    await scanViaInput('18890066662035');
    await realClick('#btnOpenChoiceScannedTicket');
    await evalJs(`(() => { document.getElementById('setBoxNumberInput').value = '2'; document.getElementById('setBoxNumberInput').dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await realClick('#btnSetBoxConfirm');
    await realClick('.box-card[data-box="2"] .btn-card-activate');
    await realClick('#btnTicketDetailsNext');
    await sleep(200);
    const cdBox2Before = await evalJs(`window.state.slots.find(x => x.boxNumber === 2)`);
    assert.equal(cdBox2Before.startTicket, 35);
    assert.equal(cdBox2Before.currentTicket, 35);
    assert.equal(cdBox2Before.ticketsSold, 0);

    await closeShiftClean();
    await evalJs(`(() => {
      document.getElementById('navSellCounter')?.click();
      document.getElementById('mainShiftActionBtn')?.click(); // Start New Shift
      document.getElementById('mainShiftActionBtn')?.click(); // Enter End Shift
    })()`);
    await scanViaInput('18890066662020');
    const cdBox2After = await evalJs(`window.state.slots.find(x => x.boxNumber === 2)`);
    assert.equal(cdBox2After.startTicket, 35);
    assert.equal(cdBox2After.currentTicket, 20);
    assert.equal(cdBox2After.ticketsSold, 15, 'Countdown pack started via Option 2 at #035 accurately calculates 35 -> 20 = 15 sold');
    console.log('  PASS: 3. Countdown Option 1 (59 -> 35 = 24 sold / $120) and Option 2 (35 -> 0 sold, next scan 20 -> 15 sold) pass');

    // 4. BOX 8/38 SAFE CASE (Safe opening 0, scan #024 -> shows Safe notice without asking, 24 sold = $240 everywhere)
    await resetCleanEndShift();
    await evalJs(`(() => {
      window.state.inStockInventory.push({
        id: 'safe_box8', barcode: '1917-0037511-000', standardBarcode: '19170037511000',
        barcodePrefix: '1917', gameId: 'g1917', gameName: '50X MERRY MONEY', price: 10, packSizeNum: 30,
        packNumber: '0037511', status: 'IN_STOCK', boxNumber: null, startTicket: 0, position: '000'
      });
    })()`);
    await scanViaInput('19170037511024');
    const safeModal = await evalJs(`(() => ({
      safeBannerVisible: getComputedStyle(document.getElementById('setBoxSafeOpenBanner')).display !== 'none',
      safeBannerText: document.getElementById('setBoxSafeOpenBanner')?.textContent?.trim(),
      choiceVisible: getComputedStyle(document.getElementById('setBoxOpeningChoicePanel')).display !== 'none',
      openVal: document.getElementById('setBoxOpenTicketInput')?.value,
      countDisplay: document.getElementById('step2TicketsCountDisplay')?.textContent?.trim(),
      previewText: document.getElementById('setBoxOpenPreviewBox')?.textContent?.trim()
    }))()`);
    assert.equal(safeModal.safeBannerVisible, true, 'Safe pack shows clear Safe notice instead of 3-way chooser');
    assert.equal(safeModal.choiceVisible, false, 'Safe pack with known opening does NOT ask 3-way question');
    assert.ok(safeModal.safeBannerText?.includes('#000') && safeModal.safeBannerText?.includes('24 tickets sold = $240.00'));
    assert.equal(safeModal.openVal, '0');
    assert.ok(safeModal.countDisplay?.includes('Scanned #024') && safeModal.countDisplay?.includes('Opening #000') && !safeModal.countDisplay?.includes('starts at ticket 024'));
    assert.ok(safeModal.previewText?.includes('24 tickets sold = $240.00'));

    await evalJs(`(() => { document.getElementById('setBoxNumberInput').value = '8'; document.getElementById('setBoxNumberInput').dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await realClick('#btnSetBoxConfirm');
    await realClick('.box-card[data-box="8"] .btn-card-activate');
    await realClick('#btnTicketDetailsNext');
    await sleep(200);
    await closeShiftClean();

    const safeReports = await evalJs(`(() => {
      const repSub = document.getElementById('repDocSubtotal')?.textContent?.trim();
      const repRow = Array.from(document.querySelectorAll('#repDocTableBody1 tr')).find(tr => /50x merry money/i.test(tr.textContent))?.textContent?.replace(/\\s+/g, ' ').trim();
      document.getElementById('navDayReport')?.click();
      const drTotal = document.getElementById('drSheetTotalSales')?.textContent?.trim();
      const drRow = Array.from(document.querySelectorAll('#drReportTableBody tr')).find(tr => /50x merry money/i.test(tr.textContent))?.textContent?.replace(/\\s+/g, ' ').trim();
      document.getElementById('navHistory')?.click();
      const histRow = document.querySelector('#histTableBody tr[data-shift-id]')?.textContent?.replace(/\\s+/g, ' ').trim();
      return { repSub, repRow, drTotal, drRow, histRow };
    })()`);
    assert.equal(safeReports.repSub, '$240.00');
    assert.ok(safeReports.repRow?.includes('000') && safeReports.repRow?.includes('024') && safeReports.repRow?.includes('240.00'));
    assert.equal(safeReports.drTotal, '$240.00');
    assert.ok(safeReports.drRow?.includes('000') && safeReports.drRow?.includes('024') && safeReports.drRow?.includes('$240.00'));
    assert.ok(safeReports.histRow?.includes('$240.00') && safeReports.histRow?.includes('24'));
    console.log('  PASS: 4. Box 8 Safe pack (opening 0, scan 024 = 24 sold / $240.00) shows Safe banner & matches across Get Report, Day Report, Reports');

    console.log('\nALL BUG E TESTS PASSED (4 / 4)');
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
