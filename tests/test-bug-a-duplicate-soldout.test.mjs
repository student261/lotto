import { strict as assert } from 'node:assert';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { isSameSoldOutPackForBoxReport, deduplicateSoldOutRecords } from '../src/lotteryEngine.js';
import { getScreenDayReportData } from '../src/dayReportData.js';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1'), '..');
const CHROME_EXE = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const getFreePort = () => new Promise((res, rej) => {
  const s = net.createServer();
  s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); });
  s.on('error', rej);
});
function makeTestHash(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  return `pbkdf2$sha256$600000$${salt}$${crypto.pbkdf2Sync(pw, salt, 600000, 32, 'sha256').toString('hex')}`;
}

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

// 1. Offline Unit Verification for Bug A
{
  const legacySoldRec = {
    boxNumber: 2,
    gameName: '15xtra',
    barcodePrefix: '1904',
    price: 2,
    packNumber: '001170',
    basePackNumber: '001170',
    checkDigit: null,
    jurisdiction: 'GA',
    startTicket: 100,
    closeTicket: 150,
    ticketsSold: 101,
    salesAmount: 202,
    isSoldOut: true,
    soldAt: '04:53 PM'
  };
  const slotWithHistory = {
    boxNumber: 2,
    status: 'SOLD_OUT',
    isSoldOut: true,
    carriedOverSoldOut: false,
    gameName: '15xtra',
    barcodePrefix: '1904',
    price: 2,
    packNumber: '001170',
    scannedBarcodes: [{ barcode: '19040011707100', ticketNumber: 100 }],
    startTicket: 100,
    currentTicket: 150,
    ticketsSold: 101
  };
  assert.equal(
    isSameSoldOutPackForBoxReport(legacySoldRec, slotWithHistory, { jurisdiction: 'GA', storeId: 'store_amigo' }),
    true,
    'Same box legacy 6-digit soldOutThisShift record matches slot with recovered 7-digit scanned barcode'
  );
  assert.equal(
    isSameSoldOutPackForBoxReport(
      { boxNumber: 4, packNumber: '0016624', barcodePrefix: '1910', jurisdiction: 'GA' },
      { boxNumber: 4, packNumber: '0016625', barcodePrefix: '1910', jurisdiction: 'GA' },
      { jurisdiction: 'GA', storeId: 'store_amigo' }
    ),
    false,
    'Distinct consecutive 7-digit packs in same box never collapse'
  );
  const deduped = deduplicateSoldOutRecords([
    legacySoldRec,
    { ...legacySoldRec, soldAt: '04:56 PM' },
    { ...slotWithHistory, closeTicket: 150 }
  ], { includeReturns: true, jurisdiction: 'GA', storeId: 'store_amigo' });
  assert.equal(deduped.length, 1, 'Repeated snapshots & legacy-vs-barcode records collapse to 1 unique row');

  // Fix A (1b): 12 copies of GA pack 0038562 pushed at 12 DIFFERENT timestamps (>1s / minutes / hours apart) inside an SC store collapse to 1 row & count once
  const twelveCopies = Array.from({ length: 12 }, (_, idx) => ({
    boxNumber: 12,
    gameName: 'XTREME BUCKS',
    barcodePrefix: '1828',
    price: 2,
    packSize: 150,
    packNumber: '0038562',
    basePackNumber: '0038562',
    jurisdiction: idx % 2 === 0 ? 'GA' : null,
    startTicket: 0,
    closeTicket: 150,
    ticketsSold: 150,
    salesAmount: 300,
    isSoldOut: true,
    soldAt: `10:${String(10 + idx * 3).padStart(2, '0')} AM`,
    closedAt: new Date(Date.UTC(2026, 11, 23, 10, idx * 4, 15)).toISOString(),
    timestamp: new Date(Date.UTC(2026, 11, 23, 10, idx * 4, 45)).toISOString(),
    soldOutAtIso: new Date(Date.UTC(2026, 11, 23, 10, idx * 5, 0)).toISOString()
  }));
  const scDedup12 = deduplicateSoldOutRecords(twelveCopies, { includeReturns: true, jurisdiction: 'SC', storeId: 'store_anish' });
  assert.equal(scDedup12.length, 1, '12 duplicate copies of 0038562 with different timestamps inside SC store must collapse to 1 row');
  const dayData12 = getScreenDayReportData({
    storeId: 'store_anish',
    lotteryJurisdiction: 'SC',
    totalBoxes: 65,
    slots: [],
    soldOutThisShift: twelveCopies,
    shiftHistory: [],
    shiftStatus: 'SHIFT_ENDED'
  });
  const b12 = dayData12.boxes.find(r => Number(r.box) === 12);
  assert.ok(b12 && !b12.isMultiPack, 'Day report shows 1 row for 12x 0038562');
  assert.equal(dayData12.soldOutCount, 1, 'Day report soldOutCount is 1 for 12x 0038562');
  assert.equal(dayData12.totalInstantSales, 300, 'Day report counts $300 once for 12x 0038562');
  assert.equal(dayData12.totalTickets, 150, 'Day report counts 150 tickets once for 12x 0038562');

  // Fix A (1c): same book sold out again after it was put back (different startTicket) counts ONCE: a book never sells more than it holds (owner decision, 23 Dec 2026) (GA & SC)
  for (const jur of ['GA', 'SC']) {
    const packNum = jur === 'GA' ? '0038562' : '048373';
    const prefix = jur === 'GA' ? '1828' : '1703';
    const diffStart = deduplicateSoldOutRecords([
      { boxNumber: 12, gameName: 'Test Book', barcodePrefix: prefix, price: 2, packSize: 150, packNumber: packNum, jurisdiction: jur, startTicket: 0, closeTicket: 150, ticketsSold: 150, salesAmount: 300, isSoldOut: true, soldOutAtIso: '2026-12-23T11:00:00.000Z' },
      { boxNumber: 12, gameName: 'Test Book', barcodePrefix: prefix, price: 2, packSize: 150, packNumber: packNum, jurisdiction: jur, startTicket: 5, closeTicket: 150, ticketsSold: 145, salesAmount: 290, isSoldOut: true, soldOutAtIso: '2026-12-23T14:00:00.000Z' }
    ], { includeReturns: true, jurisdiction: jur });
    assert.deepEqual(diffStart.map(o => [o.startTicket, o.ticketsSold, o.salesAmount]), [[0, 150, 300]], `${jur}: book sold out again after put-back counts once`);
  }
  console.log('  PASS: 1. Unit checks collapse 12x 0038562 across different timestamps & count a book sold out again once (GA & SC)');
}

// 2. Chrome Browser E2E Verification across Step 1 Popup, Get Report Preview, Day Report, Reports & View Modal (own server, free port, temp DATA_DIR, real /signin)
async function runBrowserTest() {
  const API_PORT = await getFreePort();
  const CDP_PORT = await getFreePort();
  const BASE_URL = process.env.POS_BASE_URL || `http://127.0.0.1:${API_PORT}`;
  const useExternal = Boolean(process.env.POS_BASE_URL);
  const pw = 'BugATest!2026';

  const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lotto-bug-a-data-'));
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lotto-bug-a-chrome-'));

  let backend = null;
  let chrome = null;
  let ws = null;

  try {
    if (!useExternal) {
      fs.writeFileSync(path.join(tempDataDir, 'admin_state.json'), JSON.stringify({
        admins: [],
        stores: [{
          storeId: 'store_amigo',
          storeName: 'Amigo Food Mart',
          ownerUsername: 'bugaowner',
          authorizationStatus: 'APPROVED',
          operationalStatus: 'ACTIVE',
          subscriptionStatus: 'ACTIVE',
          documentStatus: 'APPROVED',
          status: 'APPROVED',
          retailerAuthStatus: 'VALID',
          softwareAccessStatus: 'ACTIVE',
          lotteryJurisdiction: 'GA',
          lotteryState: 'GA',
          totalBoxes: 65
        }],
        lotteryStates: [
          { code: 'GA', name: 'Georgia', bookDigits: 7, barcodeRule: 'GA', firstTicketNumber: 0, numberingDirection: 'ASC', isActive: true },
          { code: 'SC', name: 'South Carolina', bookDigits: 6, barcodeRule: 'SC', firstTicketNumber: 0, numberingDirection: 'ASC', isActive: true }
        ],
        storeUsers: [{
          id: 'u_buga', storeId: 'store_amigo', username: 'bugaowner', email: 'buga@example.invalid',
          normalizedEmail: 'buga@example.invalid', passwordHash: makeTestHash(pw), role: 'STORE_OWNER',
          fullName: 'Bug A Owner', accountStatus: 'APPROVED', isActive: true, tour_seen: 1
        }],
        catalog: []
      }, null, 2));

      backend = spawn(process.execPath, ['server.js'], {
        cwd: ROOT,
        env: {
          ...process.env,
          PORT: String(API_PORT),
          DATA_DIR: tempDataDir,
          IS_TEST_BACKEND: 'true',
          ALLOW_JSON_ONLY_STORAGE: 'true',
          DB_HOST: '127.0.0.1',
          DB_PORT: '1',
          DB_NAME: 'jackpotlo_test',
          TOUR_ENABLED: 'false',
          NODE_ENV: 'test'
        },
        stdio: 'ignore'
      });

      assert.equal(await waitForHttp(`${BASE_URL}/api/health`, 15000), true, 'Isolated API ready');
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
    await send('Page.navigate', { url: `${BASE_URL}/signin` });

    for (let i = 0; i < 80; i++) {
      if (await evalJs(`Boolean(document.getElementById('signin-identifier'))`)) break;
      await sleep(200);
    }
    assert.equal(await evalJs(`Boolean(document.getElementById('signin-identifier'))`), true, '/signin form mounted');
    await evalJs(`(() => {
      const set = (id, v) => { const el = document.getElementById(id); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); };
      set('signin-identifier', 'bugaowner');
      set('signin-password', ${JSON.stringify(pw)});
      document.getElementById('btn-signin-submit')?.click() || document.querySelector('form')?.requestSubmit();
    })()`);

    for (let i = 0; i < 80; i++) {
      if (await evalJs(`typeof window.confirmEndShift === 'function' && Array.isArray(window.state?.slots) && window.state.slots.length >= 65`)) break;
      await sleep(250);
    }

    await evalJs(`(() => {
      window.state.lotteryJurisdiction = 'GA';
      window.state.shiftStatus = 'SCANNING_END_SHIFT';
      window.state.shiftStartedAt = new Date().toISOString();
      window.state.dataCleared = false;
      window.state.shiftHistory = [];
      window.state.slots.forEach(s => {
        s.status = 'EMPTY'; s.packNumber = null; s.basePackNumber = null; s.packCombined = null;
        s.needsActivation = false; s.isSoldOut = false; s.carriedOverSoldOut = false;
        s.scannedInEndShift = false; s.declaredOutThere = false; s.ticketsSold = 0;
        s.startTicket = 0; s.currentTicket = 0; s.scannedBarcodes = [];
        delete s.endShiftResolution; delete s.isCountdown;
      });
      const setSlot = (b, p) => Object.assign(window.state.slots.find(s => s.boxNumber === b), p);
      // 3 sold-out boxes with legacy 6-digit packNumber in soldOutThisShift + recovered 7-digit scannedBarcodes on slots, plus a duplicate snapshot for Box 1
      setSlot(1, {
        status: 'SOLD_OUT', isSoldOut: true, carriedOverSoldOut: false,
        gameId: '1417', barcodePrefix: '1417', gameName: '5X Money', price: 1, packSize: 300,
        packNumber: '067017', scannedBarcodes: [{ barcode: '14170670170058', ticketNumber: 58 }],
        startTicket: 58, currentTicket: 300, ticketsSold: 242, isCountdown: false
      });
      setSlot(2, {
        status: 'SOLD_OUT', isSoldOut: true, carriedOverSoldOut: false,
        gameId: '1904', barcodePrefix: '1904', gameName: '15xtra', price: 2, packSize: 150,
        packNumber: '001170', scannedBarcodes: [{ barcode: '19040011707100', ticketNumber: 100 }],
        startTicket: 100, currentTicket: 150, ticketsSold: 101, isCountdown: false
      });
      setSlot(3, {
        status: 'ACTIVE', gameId: '1904', barcodePrefix: '1904', gameName: '15xtra', price: 2, packSize: 150,
        packNumber: '0025565', startTicket: 26, currentTicket: 29, ticketsSold: 3, scannedInEndShift: true, isCountdown: false
      });
      setSlot(4, {
        status: 'SOLD_OUT', isSoldOut: true, carriedOverSoldOut: false,
        gameId: '1898', barcodePrefix: '1898', gameName: 'Cross Word', price: 3, packSize: 100,
        packNumber: '001942', scannedBarcodes: [{ barcode: '18980019424052', ticketNumber: 52 }],
        startTicket: 52, currentTicket: 100, ticketsSold: 53, isCountdown: false
      });

      window.state.soldOutThisShift = [
        { boxNumber: 1, gameName: '5X Money', barcodePrefix: '1417', price: 1, packNumber: '067017', basePackNumber: '067017', checkDigit: null, jurisdiction: 'GA', packSize: 300, startTicket: 58, closeTicket: 300, ticketsSold: 242, salesAmount: 242, isSoldOut: true, soldAt: '04:53 PM' },
        { boxNumber: 2, gameName: '15xtra', barcodePrefix: '1904', price: 2, packNumber: '001170', basePackNumber: '001170', checkDigit: null, jurisdiction: 'GA', packSize: 150, startTicket: 100, closeTicket: 150, ticketsSold: 101, salesAmount: 202, isSoldOut: true, soldAt: '04:53 PM' },
        { boxNumber: 4, gameName: 'Cross Word', barcodePrefix: '1898', price: 3, packNumber: '001942', basePackNumber: '001942', checkDigit: null, jurisdiction: 'GA', packSize: 100, startTicket: 52, closeTicket: 100, ticketsSold: 53, salesAmount: 159, isSoldOut: true, soldAt: '04:53 PM' },
        { boxNumber: 1, gameName: '5X Money', barcodePrefix: '1417', price: 1, packNumber: '067017', basePackNumber: '067017', checkDigit: null, jurisdiction: 'GA', packSize: 300, startTicket: 58, closeTicket: 300, ticketsSold: 242, salesAmount: 242, isSoldOut: true, soldAt: '04:56 PM' }
      ];

      window.renderHeaderAndMetrics();
      window.renderDispenserRack();
      document.getElementById('mainShiftActionBtn')?.click();
    })()`);

    const step1 = await evalJs(`(() => {
      const items = Array.from(document.querySelectorAll('#soldOutListContainer > div')).map(el => el.textContent.replace(/\\s+/g, ' ').trim());
      return {
        open: Boolean(document.getElementById('endShiftConfirmModal')?.open),
        countText: document.getElementById('confSoldOutCount')?.textContent?.trim(),
        items
      };
    })()`);
    assert.equal(step1.open, true);
    assert.equal(step1.countText, '3', `Step 1 count must be 3 unique rows, got ${step1.countText}`);
    assert.equal(step1.items.length, 3, `Expected 3 unique sold-out rows in Step 1, got ${JSON.stringify(step1.items)}`);
    assert.ok(step1.items[0].includes('Box #1') && step1.items[0].includes('242 sold'));
    assert.ok(step1.items[1].includes('Box #2') && step1.items[1].includes('101 sold'));
    assert.ok(step1.items[2].includes('Box #4') && step1.items[2].includes('53 sold'));
    console.log('  PASS: 2. Step 1 End Shift popup lists 3 unique sold-out rows (no duplicates)');

    // Finish closing shift -> check Get Report preview, Day Report, and Reports (History + View Report)
    await evalJs(`(() => {
      document.getElementById('confConfirmBtn')?.click();
    })()`);
    for (let i = 0; i < 30; i++) {
      if (await evalJs(`window.state.shiftStatus === 'SHIFT_ENDED'`)) break;
      await sleep(250);
    }

    const reportsCheck = await evalJs(`(() => {
      const rep1Rows = Array.from(document.querySelectorAll('#repDocTableBody1 tr')).map(tr => tr.textContent.replace(/\\s+/g, ' ').trim());
      const repSubtotal = document.getElementById('repDocSubtotal')?.textContent?.trim();

      document.getElementById('navDayReport')?.click();
      const drRows = Array.from(document.querySelectorAll('#drReportTableBody tr.dr-row-sold-out')).map(tr => tr.textContent.replace(/\\s+/g, ' ').trim());
      const drSoldOutCount = document.getElementById('drStatSoldOutCount')?.textContent?.trim();
      const drSubtotal = document.getElementById('drSheetTotalSales')?.textContent?.trim();

      document.getElementById('navHistory')?.click();
      const viewBtn = document.querySelector('#histTableBody tr[data-shift-id] .btn-rpt-view, #histTableBody tr[data-shift-id] .rpt-btn-open-shift, #histTableBody tr[data-shift-id] .btn-hist-view-row');
      if (viewBtn) viewBtn.click();
      const modalSoldRows = Array.from(document.querySelectorAll('#modalRepDocTableBody tr')).filter(tr => tr.textContent.includes('SOLD OUT')).map(tr => tr.textContent.replace(/\\s+/g, ' ').trim());
      const modalSoldSummaryRows = Array.from(document.querySelectorAll('#modalRepDocSoldBody tr')).map(tr => tr.textContent.replace(/\\s+/g, ' ').trim());
      const modalSubtotal = document.getElementById('modalRepDocSubtotal')?.textContent?.trim();

      return { rep1Rows, repSubtotal, drRows, drSoldOutCount, drSubtotal, modalSoldRows, modalSoldSummaryRows, modalSubtotal };
    })()`);

    const repSoldRows = reportsCheck.rep1Rows.filter(r => r.includes('SOLD OUT'));
    assert.equal(repSoldRows.length, 3, `Get Report must list 3 SOLD OUT rows, got ${JSON.stringify(repSoldRows)}`);
    assert.equal(reportsCheck.repSubtotal, '$609.00');

    assert.equal(reportsCheck.drRows.length, 3, `Day Report must list 3 sold-out rows, got ${JSON.stringify(reportsCheck.drRows)}`);
    assert.equal(reportsCheck.drSoldOutCount, '3');
    assert.equal(reportsCheck.drSubtotal, '$609.00');

    assert.equal(reportsCheck.modalSoldRows.length, 3, `Reports View modal must list 3 SOLD OUT rows, got ${JSON.stringify(reportsCheck.modalSoldRows)}`);
    assert.equal(reportsCheck.modalSoldSummaryRows.length, 3);
    assert.equal(reportsCheck.modalSubtotal, '$609.00');
    console.log('  PASS: 3. Get Report preview, Day Report, and Reports View modal show 3 unique sold-out rows ($609.00)');
    console.log('\nALL BUG A TESTS PASSED (3 / 3)');
  } finally {
    try { ws?.close(); } catch {}
    try { chrome?.kill(); } catch {}
    try { backend?.kill(); } catch {}
    await sleep(300);
    try { fs.rmSync(tempDataDir, { recursive: true, force: true }); } catch {}
    try { fs.rmSync(profileDir, { recursive: true, force: true }); } catch {}
  }
}

runBrowserTest().catch(err => {
  console.error(err);
  process.exit(1);
});
