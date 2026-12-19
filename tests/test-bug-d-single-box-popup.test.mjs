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
  const API_PORT = 3091;
  const VITE_PORT = 5191;
  const CDP_PORT = 9361;
  const BASE_URL = process.env.POS_BASE_URL || `http://127.0.0.1:${VITE_PORT}`;
  const useExternal = Boolean(process.env.POS_BASE_URL);

  const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lotto-bug-d-data-'));
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lotto-bug-d-chrome-'));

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
      } else if (msg.method === 'Runtime.exceptionThrown') {
        console.error('PAGE_EXC:', msg.params.exceptionDetails?.exception?.description || msg.params.exceptionDetails?.text);
      } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
        console.error('CONSOLE_ERR:', msg.params.args?.map(a => a.value ?? a.description).join(' '));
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
        const cx = r.left + r.width / 2;
        const cy = r.top + r.height / 2;
        const topEl = document.elementFromPoint(cx, cy);
        return r.width > 0 && r.height > 0 ? { found: true, cx, cy, vw: window.innerWidth, vh: window.innerHeight, hitTag: topEl?.tagName || null, hitClass: topEl?.className || null } : { found: false };
      })()`);
      assert.equal(info?.found, true, `Element clickable: ${selector}`);
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: info.cx, y: info.cy });
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: info.cx, y: info.cy, button: 'left', clickCount: 1 });
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: info.cx, y: info.cy, button: 'left', clickCount: 1 });
      await sleep(220);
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

    await new Promise(r => ws.onopen = r);
    await send('Runtime.enable');
    await send('Page.enable');
    await send('Page.navigate', { url: `${BASE_URL}/app/?bypass_login=1` });

    for (let i = 0; i < 40; i++) {
      if (await evalJs(`typeof window.confirmEndShift === 'function' && Array.isArray(window.state?.slots) && window.state.slots.length >= 65`)) break;
      await sleep(250);
    }

    // Track every open transition of #setBoxModal ("Box number" popup)
    await evalJs(`(() => {
      window.state.lotteryJurisdiction = 'GA';
      window.state.shiftStatus = 'SCANNING_END_SHIFT';
      window.state.shiftStartedAt = new Date().toISOString();
      window.state.dataCleared = false;
      window.state.soldOutThisShift = [];
      window.state.inStockInventory = [];
      window.state.slots.forEach(s => {
        s.status = 'EMPTY'; s.packNumber = null; s.basePackNumber = null; s.packCombined = null;
        s.needsActivation = false; s.isSoldOut = false; s.carriedOverSoldOut = false;
        s.scannedInEndShift = false; s.declaredOutThere = false; s.ticketsSold = 0;
        s.startTicket = 0; s.currentTicket = 0; delete s.endShiftResolution; delete s.isCountdown;
      });
      // Pre-occupy Box 8 for Test 3 (replacement pack flow)
      Object.assign(window.state.slots.find(s => s.boxNumber === 8), {
        status: 'ACTIVE', gameId: 'g1917', barcodePrefix: '1917',
        gameName: 'OLD BOX 8 PACK', price: 10, packSize: 30,
        packNumber: '0010010', startTicket: 0, currentTicket: 0,
        scannedInEndShift: false, isCountdown: false
      });
      window.renderHeaderAndMetrics();
      window.renderDispenserRack();

      window.__setBoxModalOpenCount = 0;
      const sb = document.getElementById('setBoxModal');
      let wasOpen = Boolean(sb?.open);
      new MutationObserver(() => {
        const nowOpen = Boolean(sb?.open);
        if (nowOpen && !wasOpen) window.__setBoxModalOpenCount++;
        wasOpen = nowOpen;
      }).observe(sb, { attributes: true, attributeFilter: ['open'] });
    })()`);

    // TEST 1: Empty box flow -> scan -> Box number opens ONCE -> pick Box 9 + Open # 0 -> Add -> Cancel Activate preserves staged -> Activate -> Confirm activation (no second Box number popup!)
    await scanViaInput('14170670170017'); // 5X Money ($1, 300 tix, pos 017)
    const afterFirstScan = await evalJs(`(() => ({
      setBoxOpen: Boolean(document.getElementById('setBoxModal')?.open),
      openCount: window.__setBoxModalOpenCount
    }))()`);
    assert.equal(afterFirstScan.setBoxOpen, true, 'Scan opens Box number popup');
    assert.equal(afterFirstScan.openCount, 1);

    await evalJs(`(() => {
      const bi = document.getElementById('setBoxNumberInput');
      bi.value = '9';
      bi.dispatchEvent(new Event('input', { bubbles: true }));
      const oi = document.getElementById('setBoxOpenTicketInput');
      oi.value = '0';
      oi.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    const confirmLabel = await evalJs(`document.getElementById('btnSetBoxConfirm')?.textContent?.trim()`);
    assert.equal(confirmLabel, '+ Add to box 9');
    await realClick('#btnSetBoxConfirm');

    const afterStageBox9 = await evalJs(`(() => {
      const s9 = window.state.slots.find(s => s.boxNumber === 9);
      return {
        setBoxOpen: Boolean(document.getElementById('setBoxModal')?.open),
        needsAct: Boolean(s9?.needsActivation),
        startTicket: s9?.startTicket,
        currentTicket: s9?.currentTicket,
        hasActBtn: Boolean(document.querySelector('.box-card[data-box="9"] .btn-card-activate'))
      };
    })()`);
    assert.equal(afterStageBox9.setBoxOpen, false);
    assert.equal(afterStageBox9.needsAct, true);
    assert.equal(afterStageBox9.startTicket, 0);
    assert.equal(afterStageBox9.currentTicket, 17);
    assert.equal(afterStageBox9.hasActBtn, true);

    // Click Activate -> opens Confirm activation popup ONLY (no Add in Stock button, no Box number popup!)
    await realClick('.box-card[data-box="9"] .btn-card-activate');
    const actPopup = await evalJs(`(() => {
      const nextBtn = document.getElementById('btnTicketDetailsNext');
      const addStockBtn = document.getElementById('btnTicketDetailsAddStock');
      const summaryEl = document.getElementById('setTicketActivationSummary');
      return {
        detailsOpen: Boolean(document.getElementById('setTicketDetailsModal')?.open),
        setBoxOpen: Boolean(document.getElementById('setBoxModal')?.open),
        reviewOpen: Boolean(document.getElementById('endShiftTicketReviewModal')?.open),
        activatingSlotBox: window.__activatingEndShiftSlot?.boxNumber || null,
        openCount: window.__setBoxModalOpenCount,
        summaryVisible: summaryEl ? getComputedStyle(summaryEl).display !== 'none' : false,
        gameTitle: document.getElementById('setTicketHeaderGameTitle')?.textContent?.trim(),
        packMeta: document.getElementById('setTicketMetaPackNum')?.textContent?.trim(),
        boxDisplay: document.getElementById('setTicketActivationBoxDisplay')?.textContent?.trim(),
        openDisplay: document.getElementById('setTicketActivationOpenDisplay')?.textContent?.trim(),
        nextBtnText: nextBtn?.textContent?.trim(),
        addStockHidden: addStockBtn ? getComputedStyle(addStockBtn).display === 'none' : true,
        cancelText: document.getElementById('btnCancelTicketDetails')?.textContent?.trim()
      };
    })()`);
    assert.equal(actPopup.detailsOpen, true, `Expected details modal open, got ${JSON.stringify(actPopup)}`);
    assert.equal(actPopup.setBoxOpen, false, 'Pressing Activate must NOT open Box number popup');
    assert.equal(actPopup.openCount, 1, 'Box number popup open count remains 1');
    assert.equal(actPopup.summaryVisible, true);
    assert.ok(actPopup.gameTitle?.toLowerCase().includes('5x money'));
    assert.equal(actPopup.packMeta, '067017');
    assert.equal(actPopup.boxDisplay, '#9');
    assert.equal(actPopup.openDisplay, '#000');
    assert.equal(actPopup.nextBtnText, 'Confirm activation');
    assert.equal(actPopup.addStockHidden, true, 'Only Confirm activation and Cancel actions shown');
    assert.equal(actPopup.cancelText, 'Cancel');

    // TEST 2: Cancel on activation popup keeps pack staged on Box 9 without opening Box number again
    await realClick('#btnCancelTicketDetails');
    const afterCancelAct = await evalJs(`(() => {
      const s9 = window.state.slots.find(s => s.boxNumber === 9);
      return {
        detailsOpen: Boolean(document.getElementById('setTicketDetailsModal')?.open),
        setBoxOpen: Boolean(document.getElementById('setBoxModal')?.open),
        reviewOpen: Boolean(document.getElementById('endShiftTicketReviewModal')?.open),
        activatingSlotBox: window.__activatingEndShiftSlot?.boxNumber || null,
        openCount: window.__setBoxModalOpenCount,
        status: s9?.status,
        needsAct: Boolean(s9?.needsActivation),
        startTicket: s9?.startTicket,
        hasActBtn: Boolean(document.querySelector('.box-card[data-box="9"] .btn-card-activate')),
        stagedInStock: (window.state.inStockInventory || []).some(p => p.packNumber === '0670170' && p.boxNumber === 9)
      };
    })()`);
    assert.equal(afterCancelAct.detailsOpen, false);
    assert.equal(afterCancelAct.setBoxOpen, false);
    assert.equal(afterCancelAct.openCount, 1);
    assert.equal(afterCancelAct.needsAct, true, 'Cancel preserves staged activation state');
    assert.equal(afterCancelAct.startTicket, 0);
    assert.equal(afterCancelAct.hasActBtn, true);
    assert.equal(afterCancelAct.stagedInStock, true);
    console.log('  PASS: 1. Cancel on activation popup leaves pack staged on Box 9 cleanly');

    // Click Activate -> Confirm activation -> activates cleanly, Box number open count STILL 1!
    await realClick('.box-card[data-box="9"] .btn-card-activate');
    await realClick('#btnTicketDetailsNext');
    await sleep(250);
    const afterConfirmBox9 = await evalJs(`(() => {
      const s9 = window.state.slots.find(s => s.boxNumber === 9);
      return {
        detailsOpen: Boolean(document.getElementById('setTicketDetailsModal')?.open),
        setBoxOpen: Boolean(document.getElementById('setBoxModal')?.open),
        reviewOpen: Boolean(document.getElementById('endShiftTicketReviewModal')?.open),
        activatingSlotBox: window.__activatingEndShiftSlot?.boxNumber || null,
        openCount: window.__setBoxModalOpenCount,
        status: s9?.status,
        needsAct: Boolean(s9?.needsActivation),
        scanned: Boolean(s9?.scannedInEndShift),
        startTicket: s9?.startTicket,
        currentTicket: s9?.currentTicket,
        sold: s9?.ticketsSold,
        stockRemaining: (window.state.inStockInventory || []).filter(p => p.packNumber === '0670170').length
      };
    })()`);
    assert.equal(afterConfirmBox9.detailsOpen, false);
    assert.equal(afterConfirmBox9.setBoxOpen, false);
    assert.equal(afterConfirmBox9.openCount, 1, 'Box number popup opened strictly ONCE across full Box 9 flow');
    assert.equal(afterConfirmBox9.status, 'ACTIVE');
    assert.equal(afterConfirmBox9.needsAct, false);
    assert.equal(afterConfirmBox9.scanned, true);
    assert.equal(afterConfirmBox9.startTicket, 0);
    assert.equal(afterConfirmBox9.currentTicket, 17);
    assert.equal(afterConfirmBox9.sold, 17);
    assert.equal(afterConfirmBox9.stockRemaining, 0);
    console.log('  PASS: 2. Empty box scan -> choose once -> Add -> Activate -> Confirm opened Box number popup exactly 1 time');

    // TEST 3: Replacement pack in occupied Box 8 -> Box number opens ONCE -> Sold out old pack + Open #0 -> Add -> Activate -> Confirm activation (total opens for this pack = 1)
    await evalJs(`(() => { window.__setBoxModalOpenCount = 0; })()`);
    await scanViaInput('19170037519024'); // CA$H 25 ($10, 30 tix, pos 024)
    await evalJs(`(() => {
      const bi = document.getElementById('setBoxNumberInput');
      bi.value = '8';
      bi.dispatchEvent(new Event('input', { bubbles: true }));
      const oi = document.getElementById('setBoxOpenTicketInput');
      oi.value = '0';
      oi.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await realClick('#optConflictSoldOut');
    await realClick('#btnSetBoxConfirm');

    await realClick('.box-card[data-box="8"] .btn-card-activate');
    const repPopup = await evalJs(`(() => ({
      detailsOpen: Boolean(document.getElementById('setTicketDetailsModal')?.open),
      setBoxOpen: Boolean(document.getElementById('setBoxModal')?.open),
      openCount: window.__setBoxModalOpenCount,
      boxDisplay: document.getElementById('setTicketActivationBoxDisplay')?.textContent?.trim(),
      openDisplay: document.getElementById('setTicketActivationOpenDisplay')?.textContent?.trim(),
      nextBtnText: document.getElementById('btnTicketDetailsNext')?.textContent?.trim()
    }))()`);
    assert.equal(repPopup.detailsOpen, true);
    assert.equal(repPopup.setBoxOpen, false);
    assert.equal(repPopup.openCount, 1);
    assert.equal(repPopup.boxDisplay, '#8');
    assert.equal(repPopup.openDisplay, '#000');
    assert.equal(repPopup.nextBtnText, 'Confirm activation');

    await realClick('#btnTicketDetailsNext');
    await sleep(250);
    const afterRepConfirm = await evalJs(`(() => {
      const s8 = window.state.slots.find(s => s.boxNumber === 8);
      return {
        detailsOpen: Boolean(document.getElementById('setTicketDetailsModal')?.open),
        setBoxOpen: Boolean(document.getElementById('setBoxModal')?.open),
        reviewOpen: Boolean(document.getElementById('endShiftTicketReviewModal')?.open),
        activatingSlotBox: window.__activatingEndShiftSlot?.boxNumber || null,
        openCount: window.__setBoxModalOpenCount,
        status: s8?.status,
        needsAct: Boolean(s8?.needsActivation),
        scanned: Boolean(s8?.scannedInEndShift),
        startTicket: s8?.startTicket,
        currentTicket: s8?.currentTicket,
        sold: s8?.ticketsSold,
        oldPackSo: (window.state.soldOutThisShift || []).find(so => so.packNumber === '0010010')
      };
    })()`);
    assert.equal(afterRepConfirm.detailsOpen, false);
    assert.equal(afterRepConfirm.setBoxOpen, false);
    assert.equal(afterRepConfirm.openCount, 1, 'Box number popup opened strictly ONCE for occupied-box replacement pack');
    assert.equal(afterRepConfirm.status, 'ACTIVE');
    assert.equal(afterRepConfirm.needsAct, false);
    assert.equal(afterRepConfirm.scanned, true);
    assert.equal(afterRepConfirm.startTicket, 0);
    assert.equal(afterRepConfirm.currentTicket, 24);
    assert.equal(afterRepConfirm.sold, 24);
    assert.ok(afterRepConfirm.oldPackSo && afterRepConfirm.oldPackSo.isSoldOut && afterRepConfirm.oldPackSo.ticketsSold === 30);
    console.log('  PASS: 3. Occupied Box 8 replacement pack -> choose once -> Activate -> Confirm opened Box number 1 time & sold counts (30 / 24) preserved');

    // TEST 4: Pack in Safe (scanned without a box chosen yet) -> asks for Box ONCE -> keypad entry sets Box 10 -> Add -> Activate -> Confirm (no second Box popup!)
    await evalJs(`(() => {
      window.__setBoxModalOpenCount = 0;
      window.state.inStockInventory.push({
        id: 'safe_boxless_10',
        barcode: '1904-0025565-000',
        originalBarcode: '1904-0025565-000',
        standardBarcode: '19040025565000',
        barcodePrefix: '1904',
        gameId: 'g1904',
        gameName: '15XTRA',
        price: 2,
        packSizeNum: 150,
        packNumber: '0025565',
        status: 'IN_STOCK',
        boxNumber: null,
        startTicket: 0,
        currentTicket: 0,
        position: '000'
      });
    })()`);
    await scanViaInput('19040025565012');
    const safeScanModal = await evalJs(`(() => {
      const clearKey = document.querySelector('#setBoxModal .setbox-kp-btn[data-key="clear"]');
      const k1 = document.querySelector('#setBoxModal .setbox-kp-btn[data-key="1"]');
      const k0 = document.querySelector('#setBoxModal .setbox-kp-btn[data-key="0"]');
      clearKey?.click();
      k1?.click();
      k0?.click();
      return {
        open: Boolean(document.getElementById('setBoxModal')?.open),
        openCount: window.__setBoxModalOpenCount,
        boxInputVal: document.getElementById('setBoxNumberInput')?.value,
        openTicketVal: document.getElementById('setBoxOpenTicketInput')?.value,
        confirmText: document.getElementById('btnSetBoxConfirm')?.textContent?.trim()
      };
    })()`);
    assert.equal(safeScanModal.open, true);
    assert.equal(safeScanModal.openCount, 1);
    assert.equal(safeScanModal.boxInputVal, '10');
    assert.equal(safeScanModal.openTicketVal, '0', 'Safe pack Opening # preserved');
    assert.equal(safeScanModal.confirmText, '+ Add to box 10');

    await realClick('#btnSetBoxConfirm');
    await realClick('.box-card[data-box="10"] .btn-card-activate');
    await realClick('#btnTicketDetailsNext');
    await sleep(250);
    const afterSafeBox10 = await evalJs(`(() => {
      const s10 = window.state.slots.find(s => s.boxNumber === 10);
      return {
        openCount: window.__setBoxModalOpenCount,
        setBoxOpen: Boolean(document.getElementById('setBoxModal')?.open),
        detailsOpen: Boolean(document.getElementById('setTicketDetailsModal')?.open),
        status: s10?.status,
        needsAct: Boolean(s10?.needsActivation),
        startTicket: s10?.startTicket,
        currentTicket: s10?.currentTicket,
        sold: s10?.ticketsSold
      };
    })()`);
    assert.equal(afterSafeBox10.openCount, 1, 'Boxless Safe pack also asks for Box number strictly ONCE');
    assert.equal(afterSafeBox10.setBoxOpen, false);
    assert.equal(afterSafeBox10.detailsOpen, false);
    assert.equal(afterSafeBox10.status, 'ACTIVE');
    assert.equal(afterSafeBox10.needsAct, false);
    assert.equal(afterSafeBox10.startTicket, 0);
    assert.equal(afterSafeBox10.currentTicket, 12);
    assert.equal(afterSafeBox10.sold, 12);
    console.log('  PASS: 4. Pack scanned without a box asks once at scan/Box # time only & preserves Safe opening #');

    console.log('\nALL BUG D TESTS PASSED (4 / 4)');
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
