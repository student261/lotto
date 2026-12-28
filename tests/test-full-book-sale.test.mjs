import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const REAL_SERVER_DATA = path.resolve(REPO_ROOT, 'server_data');
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

async function waitForHttp(url, timeoutMs = 25000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await fetch(url);
      if (r.status < 500) return true;
    } catch {}
    await sleep(250);
  }
  return false;
}

function makePbkdf2Hash(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.pbkdf2Sync(password, salt, 600000, 32, 'sha256').toString('hex');
  return `pbkdf2$sha256$600000$${salt}$${hash}`;
}

function makeEmptySlots(count = 65) {
  return Array.from({ length: count }, (_, i) => ({
    boxNumber: i + 1,
    gameName: '',
    price: 1,
    packNumber: '',
    startTicket: 0,
    currentTicket: 0,
    ticketsSold: 0,
    status: 'EMPTY'
  }));
}

async function connectCdpPage(cdpPort) {
  let pageTarget = null;
  for (let i = 0; i < 40; i++) {
    try {
      const targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json`)).json();
      pageTarget = targets.find((t) => t.type === 'page');
      if (pageTarget) break;
    } catch {}
    await sleep(250);
  }
  assert.ok(pageTarget, 'Chrome CDP target found');

  const ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
  await new Promise((r) => { ws.onopen = r; });
  let msgId = 1;
  const pending = new Map();
  ws.onmessage = (e) => {
    const d = JSON.parse(e.data);
    if (d.id && pending.has(d.id)) {
      pending.get(d.id)(d.result);
      pending.delete(d.id);
    }
  };
  const send = (method, params = {}) => new Promise((resolve) => {
    const id = msgId++;
    pending.set(id, resolve);
    ws.send(JSON.stringify({ id, method, params }));
  });
  const evalJs = async (expression) => {
    const res = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (res?.exceptionDetails) {
      throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text);
    }
    return res?.result?.value;
  };
  await send('Runtime.enable');
  return { ws, send, evalJs };
}

async function signInStore(evalJs, username, password, expectedJur) {
  for (let i = 0; i < 30; i++) {
    const ready = await evalJs(`Boolean(document.querySelector('input[type="text"], input[name="username"], #signin-username'))`);
    if (ready) break;
    await sleep(250);
  }
  await evalJs(`(() => {
    const inputs = Array.from(document.querySelectorAll('input'));
    const u = inputs.find(i => i.type === 'text' || i.type === 'email');
    const p = inputs.find(i => i.type === 'password');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(u, ${JSON.stringify(username)});
    u.dispatchEvent(new Event('input', { bubbles: true }));
    setter.call(p, ${JSON.stringify(password)});
    p.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('button[type="submit"]').click();
  })()`);
  for (let i = 0; i < 40; i++) {
    const ready = await evalJs(`Boolean(document.getElementById('barcodeInput') && typeof window.processScannedBarcode === 'function')`);
    if (ready) break;
    await sleep(250);
  }
  const jur = await evalJs(`window.getState?.()?.lotteryJurisdiction`);
  assert.equal(jur, expectedJur, `Logged in to ${username} expecting jurisdiction=${expectedJur}, got ${jur}`);
}

let passed = 0;
const failures = [];
function check(cond, msg, detail = '') {
  if (cond) {
    console.log(`  PASS: ${msg}`);
    passed++;
  } else {
    const err = detail ? `${msg} -> ${detail}` : msg;
    console.error(`  FAIL: ${err}`);
    failures.push(err);
  }
}

async function runTests() {
  const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lotto-full-book-sale-'));
  const chromeProfileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lotto-fbs-chrome-'));
  if (path.resolve(tempDataDir).toLowerCase().startsWith(REAL_SERVER_DATA.toLowerCase())) {
    throw new Error('SAFETY ABORT: tempDataDir points into real server_data!');
  }

  const apiPort = await getFreePort();
  const vitePort = await getFreePort();
  const API_URL = `http://127.0.0.1:${apiPort}`;
  const BASE_URL = `http://127.0.0.1:${vitePort}`;

  const gaPass = 'GaFbs#123';
  const scPass = 'ScFbs#123';

  const adminState = {
    admins: [{
      id: 'adm_fbs',
      username: 'admin',
      password_hash: makePbkdf2Hash(`Adm_${crypto.randomBytes(6).toString('hex')}!9`),
      full_name: 'Platform Admin',
      email: 'admin@iso.test',
      role: 'SUPER_ADMIN',
      is_active: 1
    }],
    adminSessions: [],
    stores: [
      {
        storeId: 'store_ga_fbs',
        storeName: 'GA FULL BOOK TEST',
        ownerName: 'GA Owner',
        ownerUsername: 'ga_fbs_owner',
        ownerEmail: 'ga_fbs@example.com',
        retailerNumber: 'GA-880011',
        address: '100 Test St, Macon, GA 31201',
        phone: '(478) 555-0188',
        totalBoxes: 65,
        subscriptionStatus: 'ACTIVE',
        documentStatus: 'APPROVED',
        retailerAuthStatus: 'VALID',
        softwareAccessStatus: 'ACTIVE',
        authorizationStatus: 'APPROVED',
        operationalStatus: 'ACTIVE',
        lotteryJurisdiction: 'GA',
        lotteryState: 'GA'
      },
      {
        storeId: 'store_sc_fbs',
        storeName: 'SC FULL BOOK TEST',
        ownerName: 'SC Owner',
        ownerUsername: 'sc_fbs_owner',
        ownerEmail: 'sc_fbs@example.com',
        retailerNumber: 'SC-880022',
        address: '100 Test St, Columbia, SC 29201',
        phone: '(803) 555-0188',
        totalBoxes: 65,
        subscriptionStatus: 'ACTIVE',
        documentStatus: 'APPROVED',
        retailerAuthStatus: 'VALID',
        softwareAccessStatus: 'ACTIVE',
        authorizationStatus: 'APPROVED',
        operationalStatus: 'ACTIVE',
        lotteryJurisdiction: 'SC',
        lotteryState: 'SC'
      }
    ],
    storeUsers: [
      {
        id: 'usr_ga_fbs_owner',
        storeId: 'store_ga_fbs',
        username: 'ga_fbs_owner',
        email: 'ga_fbs@example.com',
        normalizedEmail: 'ga_fbs@example.com',
        fullName: 'GA Owner',
        role: 'Owner',
        isStoreOwner: true,
        accountStatus: 'APPROVED',
        isActive: true,
        passwordHash: makePbkdf2Hash(gaPass)
      },
      {
        id: 'usr_sc_fbs_owner',
        storeId: 'store_sc_fbs',
        username: 'sc_fbs_owner',
        email: 'sc_fbs@example.com',
        normalizedEmail: 'sc_fbs@example.com',
        fullName: 'SC Owner',
        role: 'Owner',
        isStoreOwner: true,
        accountStatus: 'APPROVED',
        isActive: true,
        passwordHash: makePbkdf2Hash(scPass)
      }
    ],
    applications: [],
    catalog: [],
    approvedTickets: [],
    ticketRequests: [],
    allocations: [],
    auditLogs: [],
    feedback: [],
    pendingSignups: [],
    paymentTransactions: [],
    lotteryStates: [
      { code: 'GA', name: 'Georgia', bookDigits: 7, barcodeRule: 'GA', firstTicketNumber: 1, numberingDirection: 'ASC', isActive: true },
      { code: 'SC', name: 'South Carolina', bookDigits: 6, barcodeRule: 'SC', firstTicketNumber: 1, numberingDirection: 'ASC', isActive: true }
    ]
  };

  const makeStorePos = (storeId, jur, name, email) => ({
    storeId,
    storeName: name,
    storeAddress: `100 Test St, ${jur}`,
    retailerNumber: jur === 'SC' ? 'SC-880022' : 'GA-880011',
    totalSlots: 65,
    lotteryJurisdiction: jur,
    lotteryState: jur,
    shiftNumber: 1,
    shiftStatus: 'IN_PROGRESS',
    shiftStartedAt: new Date().toISOString(),
    cashierName: `${jur} Owner`,
    drawerFloat: 100,
    cashes: 0,
    onlineSales: 0,
    onlineCashes: 0,
    settings: { storeName: name, cashierName: `${jur} Owner`, reportEmail: email, operationMode: 'SHIFTS' },
    slots: makeEmptySlots(65),
    inStockInventory: [],
    inventory: [],
    shiftHistory: [],
    dayReports: [],
    partialTakeOuts: [],
    soldOutThisShift: [],
    customGames: [],
    scPackCorrections: {},
    serverRevision: 1
  });

  // Seed 1 historical prior-shift sold-out book per store for Sold-Out Recovery path tests
  const gaPos = makeStorePos('store_ga_fbs', 'GA', 'GA FULL BOOK TEST', 'ga_fbs@example.com');
  gaPos.shiftHistory.push({
    shiftNumber: 0,
    cashier: 'Prev Cashier',
    startedAt: new Date(Date.now() - 86400000).toISOString(),
    endedAt: new Date(Date.now() - 82800000).toISOString(),
    totalTicketsSold: 60,
    totalSalesRevenue: 300,
    slotsSnapshot: makeEmptySlots(65),
    soldOutSnapshot: [{
      boxNumber: 12,
      gameName: 'Lucky 7s',
      gameId: 'g1899',
      barcodePrefix: '1899',
      price: 5,
      packNumber: '0998811',
      basePackNumber: '099881',
      checkDigit: '1',
      jurisdiction: 'GA',
      packSize: 60,
      startTicket: 1,
      closeTicket: 60,
      ticketsSold: 60,
      salesAmount: 300,
      isSoldOut: true
    }]
  });

  const scPos = makeStorePos('store_sc_fbs', 'SC', 'SC FULL BOOK TEST', 'sc_fbs@example.com');
  scPos.shiftHistory.push({
    shiftNumber: 0,
    cashier: 'Prev Cashier',
    startedAt: new Date(Date.now() - 86400000).toISOString(),
    endedAt: new Date(Date.now() - 82800000).toISOString(),
    totalTicketsSold: 30,
    totalSalesRevenue: 300,
    slotsSnapshot: makeEmptySlots(65),
    soldOutSnapshot: [{
      boxNumber: 9,
      gameName: '10 Times Lucky',
      gameId: 'sc1713',
      barcodePrefix: '1713',
      price: 10,
      packNumber: '299881',
      basePackNumber: '299881',
      checkDigit: '0',
      jurisdiction: 'SC',
      packSize: 30,
      startTicket: 1,
      closeTicket: 30,
      ticketsSold: 30,
      salesAmount: 300,
      isSoldOut: true
    }]
  });

  fs.writeFileSync(path.join(tempDataDir, 'admin_state.json'), JSON.stringify(adminState, null, 2));
  fs.writeFileSync(path.join(tempDataDir, 'pos_state_store_ga_fbs.json'), JSON.stringify(gaPos, null, 2));
  fs.writeFileSync(path.join(tempDataDir, 'pos_state_store_sc_fbs.json'), JSON.stringify(scPos, null, 2));

  const backend = spawn(process.execPath, ['server.js'], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      NO_SERVER_LISTEN: 'false',
      PORT: String(apiPort),
      DATA_DIR: tempDataDir,
      IS_TEST_BACKEND: 'true',
      ALLOW_JSON_ONLY_STORAGE: 'true',
      ALLOW_LOCAL_TEST_PAYMENT: 'true',
      DB_HOST: '127.0.0.1',
      DB_PORT: '59999',
      MYSQL_URL: 'mysql://nobody:nobody@127.0.0.1:59999/jackpotlo_test',
      DATABASE_URL: 'mysql://nobody:nobody@127.0.0.1:59999/jackpotlo_test',
      DB_NAME: 'jackpotlo_test',
      NODE_ENV: 'test'
    },
    stdio: 'ignore'
  });

  const vite = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--port', String(vitePort), '--strictPort'], {
    cwd: REPO_ROOT,
    env: { ...process.env, VITE_PORT: String(vitePort), VITE_API_TARGET: API_URL },
    stdio: 'ignore'
  });

  let chromeGa = null;
  let chromeSc = null;

  try {
    assert.equal(await waitForHttp(`${API_URL}/api/health`), true, 'Isolated API ready');
    assert.equal(await waitForHttp(`${BASE_URL}/signin`), true, 'Isolated Vite ready');

    // =========================================================================
    // PHASE 1: GEORGIA STORE — FULL BOOK SALE, KEEP IN STOCK, UNDO, ALL PATHS
    // =========================================================================
    console.log('\n=== PHASE 1: GA FULL BOOK SALE & KEEP IN STOCK ===');
    const cdpGaPort = await getFreePort();
    const profGa = path.join(chromeProfileDir, 'ga');
    fs.mkdirSync(profGa, { recursive: true });
    chromeGa = spawn(CHROME, [
      `--remote-debugging-port=${cdpGaPort}`,
      `--user-data-dir=${profGa}`,
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--window-size=1440,900',
      `${BASE_URL}/signin`
    ], { stdio: 'ignore' });

    const ga = await connectCdpPage(cdpGaPort);
    await signInStore(ga.evalJs, 'ga_fbs_owner', gaPass, 'GA');

    // 1A: Scan new 300-ticket $1 GA book -> Add to In-Stock -> scan again to open #setBoxModal
    await ga.evalJs(`window.processScannedBarcode('14170100011000')`);
    await sleep(250);
    await ga.evalJs(`document.getElementById('btnTicketDetailsNext')?.click()`);
    await sleep(250);
    await ga.evalJs(`window.processScannedBarcode('14170100011000')`);
    await sleep(250);

    const uiCheck = await ga.evalJs(`(() => {
      const keepRemoved = !document.getElementById('btnSetBoxNotInBox');
      const fbs = document.getElementById('btnSetBoxFullBookSale');
      const add = document.getElementById('btnSetBoxConfirm');
      const actKeypadKeep = document.getElementById('btnActKeypadNotInBox');
      const footer = document.getElementById('setBoxFooterNormal');
      const footerButtons = Array.from(footer?.querySelectorAll('button') || []).filter(b => getComputedStyle(b).display !== 'none');
      const rFbs = fbs?.getBoundingClientRect();
      const rAdd = add?.getBoundingClientRect();
      const csFbs = fbs ? getComputedStyle(fbs).backgroundColor : '';
      const csAdd = add ? getComputedStyle(add).backgroundColor : '';
      return {
        open: Boolean(document.getElementById('setBoxModal')?.open),
        keepRemoved,
        footerVisibleButtonCount: footerButtons.length,
        fbsTitle: fbs?.querySelector('.fbs-title')?.textContent?.trim(),
        fbsSub: fbs?.querySelector('.fbs-sub')?.textContent?.trim(),
        actKeypadUntouched: actKeypadKeep?.textContent?.trim(),
        distinctColors: Boolean(csFbs && csAdd && csFbs !== csAdd && csFbs !== 'rgba(0, 0, 0, 0)'),
        sameOrder: Boolean(rFbs && rAdd && rFbs.left < rAdd.left),
        noOverlap: Boolean(rFbs && rAdd && rFbs.right <= rAdd.left + 1),
        footerNoOverflow: Boolean(footer && footer.scrollWidth <= footer.clientWidth + 2),
        colors: { csFbs, csAdd }
      };
    })()`);
    check(
      uiCheck.open &&
      uiCheck.keepRemoved &&
      uiCheck.footerVisibleButtonCount === 2 &&
      uiCheck.fbsTitle === 'Not in box' &&
      uiCheck.fbsSub === '300 tickets · $300' &&
      uiCheck.actKeypadUntouched === 'Not in box' &&
      uiCheck.distinctColors &&
      uiCheck.sameOrder &&
      uiCheck.noOverlap &&
      uiCheck.footerNoOverflow,
      'GA SetBox footer UI: #btnSetBoxNotInBox removed, amber "Not in box / 300 tickets · $300" left of "+ Add to box", no overlap, #btnActKeypadNotInBox untouched',
      JSON.stringify(uiCheck)
    );

    // 1B: One tap records Full Book Sale immediately with toast "Pack sold: 300 tickets · $300 (Undo available)"
    await ga.evalJs(`(() => {
      window.__lastToast = '';
      document.getElementById('btnSetBoxFullBookSale')?.click();
    })()`);
    await sleep(200);

    const afterSingleTap = await ga.evalJs(`(() => {
      const st = window.getState?.();
      const recMatches = (st.soldOutThisShift || []).filter(s => s.isFullBookSale && s.packNumber === '0100011');
      const activeBoxHit = (st.slots || []).some(s => s.packNumber === '0100011' || s.status !== 'EMPTY');
      const inStockHit = (st.inStockInventory || []).some(p => p.packNumber === '0100011');
      const invHit = (st.inventory || []).some(p => p.packNumber === '0100011');
      const toastDom = Array.from(document.querySelectorAll('#toastContainer .toast-body')).map(el => el.textContent.trim()).pop() || '';
      return { modalOpen: Boolean(document.getElementById('setBoxModal')?.open), matchCount: recMatches.length, rec: recMatches[0] || null, activeBoxHit, inStockHit, invHit, lastToast: window.__lastToast || '', toastDom };
    })()`);
    check(
      !afterSingleTap.modalOpen &&
      afterSingleTap.matchCount === 1 &&
      afterSingleTap.rec?.ticketsSold === 300 &&
      afterSingleTap.rec?.salesAmount === 300 &&
      afterSingleTap.rec?.boxNumber === null &&
      afterSingleTap.rec?.isSoldOut === true &&
      !afterSingleTap.activeBoxHit &&
      !afterSingleTap.inStockHit &&
      !afterSingleTap.invHit &&
      afterSingleTap.lastToast === 'Pack sold: 300 tickets · $300 (Undo available)' &&
      afterSingleTap.toastDom.includes('Pack sold: 300 tickets · $300 (Undo available)'),
      'GA One tap on "Not in box" immediately records Full Book Sale once (300/$300, box=null), closes popup, and shows exact Undo toast',
      JSON.stringify(afterSingleTap)
    );

    // Undo before Get Report -> reverses Full Book Sale cleanly and restores pack to In-Stock
    await ga.evalJs(`document.getElementById('undoActionBtn')?.click()`);
    await sleep(200);
    const afterUndoFbs = await ga.evalJs(`(() => {
      const st = window.getState?.();
      return {
        soldOutLen: (st.soldOutThisShift || []).length,
        inStockHasPack: (st.inStockInventory || []).some(p => p.packNumber === '0100011'),
        invHasPack: (st.inventory || []).some(p => p.packNumber === '0100011')
      };
    })()`);
    check(
      afterUndoFbs.soldOutLen === 0 && afterUndoFbs.inStockHasPack === true && afterUndoFbs.invHasPack === true,
      'GA Undo before Get Report reverses one-tap Full Book Sale and restores In-Stock snapshot',
      JSON.stringify(afterUndoFbs)
    );

    // 1C: Fast double tap -> still counted ONCE (double-tap protection), then Undo reverses cleanly
    await sleep(1050);
    await ga.evalJs(`window.processScannedBarcode('14170100011000')`);
    await sleep(200);
    await ga.evalJs(`(() => {
      const b = document.getElementById('btnSetBoxFullBookSale');
      b?.click();
      b?.click();
      b?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    })()`);
    await sleep(25);
    await ga.evalJs(`document.getElementById('btnSetBoxFullBookSale')?.click()`);
    await sleep(200);

    const afterFastDoubleTap = await ga.evalJs(`(() => {
      const st = window.getState?.();
      const recMatches = (st.soldOutThisShift || []).filter(s => s.isFullBookSale && s.packNumber === '0100011');
      return {
        modalOpen: Boolean(document.getElementById('setBoxModal')?.open),
        matchCount: recMatches.length,
        totalSoldOut: (st.soldOutThisShift || []).length,
        ticketsSold: recMatches[0]?.ticketsSold,
        salesAmount: recMatches[0]?.salesAmount
      };
    })()`);
    check(
      !afterFastDoubleTap.modalOpen &&
      afterFastDoubleTap.matchCount === 1 &&
      afterFastDoubleTap.totalSoldOut === 1 &&
      afterFastDoubleTap.ticketsSold === 300 &&
      afterFastDoubleTap.salesAmount === 300,
      'GA Fast double tap on "Not in box" still counts pack ONCE (no duplicate sale)',
      JSON.stringify(afterFastDoubleTap)
    );

    await ga.evalJs(`document.getElementById('undoActionBtn')?.click()`);
    await sleep(200);

    // 1D: Close (x) in SetBox does not create a sale or box, while "Add to In-Stock" from #setTicketDetailsModal keeps working
    // Scan pack 14180100022000 -> Ticket Details "Add to In-Stock" -> saved to Safe without box
    await ga.evalJs(`window.processScannedBarcode('14180100022000')`);
    await sleep(200);
    await ga.evalJs(`document.getElementById('btnTicketDetailsNext')?.click()`);
    await sleep(200);
    const keepSafeAddStock = await ga.evalJs(`(() => {
      const st = window.getState?.();
      return {
        detailsOpen: Boolean(document.getElementById('setTicketDetailsModal')?.open),
        inStockHas22: (st.inStockInventory || []).some(p => p.packNumber === '0100022'),
        slotsUsed: (st.slots || []).filter(s => s.status !== 'EMPTY').length
      };
    })()`);
    check(!keepSafeAddStock.detailsOpen && keepSafeAddStock.inStockHas22 && keepSafeAddStock.slotsUsed === 0, 'GA "Add to In-Stock" on #setTicketDetailsModal still saves to Safe without assigning a box', JSON.stringify(keepSafeAddStock));

    // Confirm 0100011 one-tap "Not in box" full book sale for final report verification (box = null, 300/$300)
    await sleep(1050);
    await ga.evalJs(`window.processScannedBarcode('14170100011000')`);
    await sleep(200);
    await ga.evalJs(`document.getElementById('btnSetBoxFullBookSale')?.click()`);
    await sleep(250);

    // Path (ii): Sold-Out Recovery flow -> One-tap "Not in box" (11 tickets * $5 = $55) & verify toast + Undo reverses cleanly
    await ga.evalJs(`window.processScannedBarcode('18990998811050')`);
    await sleep(300);
    const recModalInfo = await ga.evalJs(`(() => {
      const uModal = document.getElementById('updateSoldOutTicketModal');
      const okBtn = document.getElementById('btnSoldOutYes');
      const wasOpen = Boolean(uModal?.open);
      if (wasOpen && okBtn) okBtn.click();
      return { wasOpen, clickedId: okBtn?.id || null };
    })()`);
    await sleep(250);
    await ga.evalJs(`(() => {
      const fModal = document.getElementById('fixTicketPositionModal');
      if (fModal?.open) {
        const inp = document.getElementById('inputFixTicketPosition');
        if (inp) inp.value = '50';
        document.getElementById('btnConfirmFixTicketPos')?.click();
      }
    })()`);
    await sleep(250);
    const recFullBookPreview = await ga.evalJs(`({
      setBoxOpen: Boolean(document.getElementById('setBoxModal')?.open),
      fbsTitle: document.getElementById('btnSetBoxFullBookSale')?.querySelector('.fbs-title')?.textContent?.trim() || '',
      fbsSub: document.getElementById('btnSetBoxFullBookSale')?.querySelector('.fbs-sub')?.textContent?.trim() || ''
    })`);
    check(
      recModalInfo.wasOpen &&
      recFullBookPreview.setBoxOpen &&
      recFullBookPreview.fbsTitle === 'Not in box' &&
      recFullBookPreview.fbsSub === '10 tickets · $50',
      `GA Sold-Out Recovery opens #setBoxModal with "Not in box" / "10 tickets · $50" (got ${JSON.stringify(recFullBookPreview)})`,
      JSON.stringify({ recModalInfo, recFullBookPreview })
    );

    // One-tap + fast second tap from Sold-Out Recovery -> still counted ONCE
    await ga.evalJs(`(() => {
      window.__lastToast = '';
      const b = document.getElementById('btnSetBoxFullBookSale');
      b?.click();
      b?.click();
    })()`);
    await sleep(250);
    const recOneTapRes = await ga.evalJs(`(() => {
      const st = window.getState?.();
      const matches = (st.soldOutThisShift || []).filter(s => s.isFullBookSale && s.packNumber === '0998811');
      return {
        modalOpen: Boolean(document.getElementById('setBoxModal')?.open),
        matchCount: matches.length,
        rec: matches[0] || null,
        lastToast: window.__lastToast || '',
        activeBoxHit: (st.slots || []).some(s => s.packNumber === '0998811'),
        inStockHit: (st.inStockInventory || []).some(p => p.packNumber === '0998811')
      };
    })()`);
    check(
      !recOneTapRes.modalOpen &&
      recOneTapRes.matchCount === 1 &&
      recOneTapRes.rec?.ticketsSold === 10 &&
      recOneTapRes.rec?.salesAmount === 50 &&
      recOneTapRes.rec?.boxNumber === null &&
      recOneTapRes.rec?.isSoldOut === true &&
      recOneTapRes.lastToast === 'Pack sold: 10 tickets · $50 (Undo available)' &&
      !recOneTapRes.activeBoxHit &&
      !recOneTapRes.inStockHit,
      'GA Sold-Out Recovery one-tap (even with fast second click) records 10 tickets / $50 ONCE with exact toast',
      JSON.stringify(recOneTapRes)
    );

    // Verify Undo reverses the Sold-Out Recovery one-tap sale cleanly before closing shift for 300/$300 check
    await ga.evalJs(`document.getElementById('undoActionBtn')?.click()`);
    await sleep(200);
    const afterRecUndo = await ga.evalJs(`(window.getState?.()?.soldOutThisShift || []).some(s => s.packNumber === '0998811')`);
    check(!afterRecUndo, 'GA Undo cleanly reverses Sold-Out Recovery "Not in box" sale before End Shift');

    // End Shift -> test GA End Shift one-tap "Not in box" + Undo -> Get Report -> Verify Shift Report, Historical Shift Modal, Settlement Modal, Expected Cash, and Day Report count 0100011 ONCE ($300)!
    await ga.evalJs(`(() => {
      document.getElementById('mainShiftActionBtn')?.click();
    })()`);
    await sleep(200);
    await ga.evalJs(`window.processScannedBarcode('14170100033000')`);
    await sleep(250);
    await ga.evalJs(`(() => {
      window.__lastToast = '';
      const b = document.querySelector('#endShiftNewBookPopup .es-nb-btn-full-book');
      b?.click();
      b?.click();
    })()`);
    await sleep(200);
    const gaEndShiftFbs = await ga.evalJs(`({
      matches: (window.getState?.()?.soldOutThisShift || []).filter(s => s.isFullBookSale && s.packNumber === '0100033').length,
      lastToast: window.__lastToast || ''
    })`);
    check(
      gaEndShiftFbs.matches === 1 && gaEndShiftFbs.lastToast === 'Pack sold: 300 tickets · $300 (Undo available)',
      'GA End Shift one-tap "Not in box" (with fast second tap) records 300/$300 once with exact toast',
      JSON.stringify(gaEndShiftFbs)
    );
    await ga.evalJs(`document.getElementById('undoActionBtn')?.click()`);
    await sleep(200);
    const afterGaEsUndo = await ga.evalJs(`(window.getState?.()?.soldOutThisShift || []).some(s => s.packNumber === '0100033')`);
    check(!afterGaEsUndo, 'GA End Shift Undo cleanly reverses one-tap "Not in box" sale before Get Report');

    await ga.evalJs(`document.getElementById('mainShiftActionBtn')?.click()`);
    await sleep(250);
    await ga.evalJs(`document.getElementById('confConfirmBtn')?.click()`);
    await sleep(1600);

    const gaReports = await ga.evalJs(`(async () => {
      const st = window.getState();
      const shiftRows1 = Array.from(document.querySelectorAll('#repDocTableBody1 tr')).map(tr => tr.innerText);
      const shiftRows2 = Array.from(document.querySelectorAll('#repDocTableBody2 tr')).map(tr => tr.innerText);
      const allShiftRows = [...shiftRows1, ...shiftRows2];
      const fbsRowsShift = allShiftRows.filter(t => /Full book sale/i.test(t));
      const shiftSubtotal = document.getElementById('repDocSubtotal')?.textContent?.trim() || '';

      window.openModalShiftReportViewer?.(st.shiftHistory?.[st.shiftHistory.length - 1]?.id || st.shiftHistory?.[st.shiftHistory.length - 1]?.shiftNumber || 1);
      await new Promise(r => setTimeout(r, 200));
      const soldBodyText = document.getElementById('modalRepDocSoldBody')?.innerText || '';
      document.getElementById('modalShiftReportViewer')?.close?.();

      window.openShiftReportModal?.();
      await new Promise(r => setTimeout(r, 200));
      const settleText = document.getElementById('reportBodyRows')?.innerText || '';
      const settleExpectedCash = document.getElementById('recExpectedCash')?.textContent?.trim() || '';
      const settleLottoSales = document.getElementById('recLottoSales')?.textContent?.trim() || '';
      document.getElementById('shiftReportModal')?.close();

      document.getElementById('navDayReport')?.click();
      await new Promise(r => setTimeout(r, 300));
      const drBoxes1 = Array.from(document.querySelectorAll('#drP1TableBody tr')).map(tr => tr.innerText);
      const drBoxes2 = Array.from(document.querySelectorAll('#drP2TableBody tr')).map(tr => tr.innerText);
      const fbsRowsDay = [...drBoxes1, ...drBoxes2].filter(t => /Full book sale/i.test(t));
      const drTotalSales = document.getElementById('drCardTicketSales')?.textContent?.trim() || document.getElementById('drStatSalesAmount')?.textContent?.trim() || '';
      const drTickets = document.getElementById('drStatTicketsCount')?.textContent?.trim() || '';
      const drExpectedCash = document.getElementById('drCardExpectedCash')?.textContent?.trim() || '';
      return {
        shiftStatus: st.shiftStatus,
        fbsShiftCount: fbsRowsShift.length,
        fbsShiftRow: fbsRowsShift[0] || '',
        shiftSubtotal,
        soldBodyHasFbs: /Full book sale/i.test(soldBodyText),
        soldBodyText,
        settleHasRow: /Full book sale/i.test(settleText) && /0100011/.test(settleText) && /300/.test(settleText),
        settleLottoSales,
        settleExpectedCash,
        fbsDayCount: fbsRowsDay.length,
        fbsDayRow: fbsRowsDay[0] || '',
        drTotalSales,
        drTickets,
        drExpectedCash
      };
    })()`);

    check(
      gaReports.shiftStatus === 'SHIFT_ENDED' &&
      gaReports.fbsShiftCount === 1 &&
      gaReports.fbsShiftRow.includes('—') &&
      gaReports.fbsShiftRow.includes('0100011') &&
      /5X Money/i.test(gaReports.fbsShiftRow) &&
      gaReports.fbsShiftRow.includes('300') &&
      gaReports.shiftSubtotal === '$300.00' &&
      gaReports.soldBodyHasFbs &&
      gaReports.settleHasRow &&
      gaReports.settleLottoSales === '$300.00' &&
      gaReports.settleExpectedCash === '$400.00' && // $100 float + $300 Full Book Sale
      gaReports.fbsDayCount === 1 &&
      gaReports.fbsDayRow.includes('—') &&
      gaReports.fbsDayRow.includes('0100011') &&
      /5X Money/i.test(gaReports.fbsDayRow) &&
      gaReports.drTotalSales === '$300.00' &&
      gaReports.drTickets === '300' &&
      gaReports.drExpectedCash === '$400.00',
      'GA Shift Report, Settlement Modal, Day Report, and Expected Cash ($100 float + $300 = $400) count Full Book Sale 300/$300 ONCE with Box "—"',
      JSON.stringify(gaReports)
    );

    ga.ws.close();
    chromeGa.kill();
    chromeGa = null;

    // =========================================================================
    // PHASE 2: SOUTH CAROLINA STORE — 300/$1 FULL BOOK SALE + END SHIFT + UNDO
    // =========================================================================
    console.log('\n=== PHASE 2: SC FULL BOOK SALE ===');
    const cdpScPort = await getFreePort();
    const profSc = path.join(chromeProfileDir, 'sc');
    fs.mkdirSync(profSc, { recursive: true });
    chromeSc = spawn(CHROME, [
      `--remote-debugging-port=${cdpScPort}`,
      `--user-data-dir=${profSc}`,
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--window-size=1440,900',
      `${BASE_URL}/signin`
    ], { stdio: 'ignore' });

    const sc = await connectCdpPage(cdpScPort);
    await signInStore(sc.evalJs, 'sc_fbs_owner', scPass, 'SC');

    // Scan new SC 300-ticket $1 game (#1685 Hit $50, pack 210001, ticket 000 -> In-Stock -> Set Box)
    await sc.evalJs(`window.processScannedBarcode('1685-210001-0-000')`);
    await sleep(250);
    await sc.evalJs(`document.getElementById('btnTicketDetailsNext')?.click()`);
    await sleep(250);
    await sc.evalJs(`window.processScannedBarcode('1685-210001-0-000')`);
    await sleep(250);

    const scUi = await sc.evalJs(`({
      open: Boolean(document.getElementById('setBoxModal')?.open),
      keepRemoved: !document.getElementById('btnSetBoxNotInBox'),
      fbsTitle: document.getElementById('btnSetBoxFullBookSale')?.querySelector('.fbs-title')?.textContent?.trim(),
      fbsSub: document.getElementById('btnSetBoxFullBookSale')?.querySelector('.fbs-sub')?.textContent?.trim()
    })`);
    check(scUi.open && scUi.keepRemoved && scUi.fbsTitle === 'Not in box' && scUi.fbsSub === '300 tickets · $300', 'SC SetBox removes #btnSetBoxNotInBox and displays "Not in box" / "300 tickets · $300"', JSON.stringify(scUi));

    // One-tap Full Book Sale (with rapid double-click guard check) -> verify SC undo -> then redo during End Shift!
    await sc.evalJs(`(() => {
      window.__lastToast = '';
      const b = document.getElementById('btnSetBoxFullBookSale');
      b?.click();
      b?.click();
    })()`);
    await sleep(250);
    const scOneTapCheck = await sc.evalJs(`({
      modalOpen: Boolean(document.getElementById('setBoxModal')?.open),
      matches: (window.getState?.()?.soldOutThisShift || []).filter(s => s.isFullBookSale && s.packNumber === '210001').length,
      lastToast: window.__lastToast || ''
    })`);
    check(
      !scOneTapCheck.modalOpen &&
      scOneTapCheck.matches === 1 &&
      scOneTapCheck.lastToast === 'Pack sold: 300 tickets · $300 (Undo available)',
      'SC One-tap Full Book Sale (even with rapid double-click) records 300/$300 once and shows exact Undo toast',
      JSON.stringify(scOneTapCheck)
    );
    await sc.evalJs(`document.getElementById('undoActionBtn')?.click()`);
    await sleep(200);
    const scAfterUndo = await sc.evalJs(`({
      soldLen: (window.getState?.()?.soldOutThisShift || []).length,
      inStockHasPack: (window.getState?.()?.inStockInventory || []).some(p => p.packNumber === '210001')
    })`);
    check(scAfterUndo.soldLen === 0 && scAfterUndo.inStockHasPack, 'SC Undo before Get Report reverses Full Book Sale cleanly', JSON.stringify(scAfterUndo));

    // SC Sold-Out Recovery path -> One-tap "Not in box" (6 tickets * $10 = $60) + fast double-click guard + Undo
    await sc.evalJs(`window.processScannedBarcode('1713-299881-0-025')`);
    await sleep(300);
    await sc.evalJs(`document.getElementById('btnSoldOutYes')?.click()`);
    await sleep(250);
    await sc.evalJs(`(() => {
      const fModal = document.getElementById('fixTicketPositionModal');
      if (fModal?.open) {
        const inp = document.getElementById('inputFixTicketPosition');
        if (inp) inp.value = '25';
        document.getElementById('btnConfirmFixTicketPos')?.click();
      }
    })()`);
    await sleep(250);
    await sc.evalJs(`(() => {
      window.__lastToast = '';
      const b = document.getElementById('btnSetBoxFullBookSale');
      b?.click();
      b?.click();
    })()`);
    await sleep(250);
    const scRecRes = await sc.evalJs(`(() => {
      const st = window.getState?.();
      const matches = (st.soldOutThisShift || []).filter(s => s.isFullBookSale && s.packNumber === '299881');
      return {
        modalOpen: Boolean(document.getElementById('setBoxModal')?.open),
        matchCount: matches.length,
        ticketsSold: matches[0]?.ticketsSold,
        salesAmount: matches[0]?.salesAmount,
        lastToast: window.__lastToast || ''
      };
    })()`);
    check(
      !scRecRes.modalOpen &&
      scRecRes.matchCount === 1 &&
      scRecRes.ticketsSold === 5 &&
      scRecRes.salesAmount === 50 &&
      scRecRes.lastToast === 'Pack sold: 5 tickets · $50 (Undo available)',
      'SC Sold-Out Recovery one-tap (even with fast second click) records 5 tickets / $50 ONCE with exact toast',
      JSON.stringify(scRecRes)
    );
    await sc.evalJs(`document.getElementById('undoActionBtn')?.click()`);
    await sleep(200);
    const afterScRecUndo = await sc.evalJs(`(window.getState?.()?.soldOutThisShift || []).some(s => s.packNumber === '299881')`);
    check(!afterScRecUndo, 'SC Undo cleanly reverses Sold-Out Recovery "Not in box" sale before End Shift');

    // Now test End Shift path directly -> scan SC 210001 -> One-tap Full Book Sale -> Get Report -> Day Report!
    await sc.evalJs(`document.getElementById('mainShiftActionBtn')?.click()`);
    await sleep(200);
    await sc.evalJs(`window.processScannedBarcode('1685-210001-0-000')`);
    await sleep(250);
    await sc.evalJs(`document.querySelector('#endShiftNewBookPopup .es-nb-btn-full-book')?.click()`);
    await sleep(250);
    await sc.evalJs(`document.getElementById('mainShiftActionBtn')?.click()`);
    await sleep(250);
    await sc.evalJs(`document.getElementById('confConfirmBtn')?.click()`);
    await sleep(1600);

    const scReports = await sc.evalJs(`(async () => {
      const st = window.getState();
      const allShiftRows = [
        ...Array.from(document.querySelectorAll('#repDocTableBody1 tr')).map(tr => tr.innerText),
        ...Array.from(document.querySelectorAll('#repDocTableBody2 tr')).map(tr => tr.innerText)
      ];
      const fbsRowsShift = allShiftRows.filter(t => /Full book sale/i.test(t));
      const shiftSubtotal = document.getElementById('repDocSubtotal')?.textContent?.trim() || '';
      document.getElementById('navDayReport')?.click();
      await new Promise(r => setTimeout(r, 300));
      const fbsRowsDay = [
        ...Array.from(document.querySelectorAll('#drP1TableBody tr')).map(tr => tr.innerText),
        ...Array.from(document.querySelectorAll('#drP2TableBody tr')).map(tr => tr.innerText)
      ].filter(t => /Full book sale/i.test(t));
      const drTotalSales = document.getElementById('drCardTicketSales')?.textContent?.trim() || '';
      const drTickets = document.getElementById('drStatTicketsCount')?.textContent?.trim() || '';
      const drExpectedCash = document.getElementById('drCardExpectedCash')?.textContent?.trim() || '';
      return {
        shiftStatus: st.shiftStatus,
        inStockLen: (st.inStockInventory || []).length,
        fbsShiftCount: fbsRowsShift.length,
        fbsShiftRow: fbsRowsShift[0] || '',
        shiftSubtotal,
        fbsDayCount: fbsRowsDay.length,
        fbsDayRow: fbsRowsDay[0] || '',
        drTotalSales,
        drTickets,
        drExpectedCash
      };
    })()`);

    check(
      scReports.shiftStatus === 'SHIFT_ENDED' &&
      scReports.inStockLen === 0 &&
      scReports.fbsShiftCount === 1 &&
      scReports.fbsShiftRow.includes('—') &&
      scReports.fbsShiftRow.includes('210001') &&
      scReports.fbsShiftRow.includes('300') &&
      scReports.shiftSubtotal === '$300.00' &&
      scReports.fbsDayCount === 1 &&
      scReports.fbsDayRow.includes('—') &&
      scReports.fbsDayRow.includes('210001') &&
      scReports.drTotalSales === '$300.00' &&
      scReports.drTickets === '300' &&
      scReports.drExpectedCash === '$400.00',
      'SC Full Book Sale in End Shift counts 300/$300 once in Shift + Day Report + Expected Cash with Box "—"',
      JSON.stringify(scReports)
    );

    sc.ws.close();
    chromeSc.kill();
    chromeSc = null;
    try { vite?.kill('SIGKILL'); } catch {}
    try { backend?.kill('SIGKILL'); } catch {}

    // =========================================================================
    // PHASE 3: SERVER.JS + STATEFUL MOCK MYSQL PROOF (boxNumber null & '—')
    // =========================================================================
    console.log('\n=== PHASE 3: SERVER.JS + MOCK MYSQL FULL BOOK SALE PERSISTENCE ===');
    process.env.NO_SERVER_LISTEN = 'true';
    process.env.DATA_DIR = tempDataDir;
    process.env.IS_TEST_BACKEND = 'true';
    process.env.ALLOW_JSON_ONLY_STORAGE = 'false';
    process.env.DB_HOST = '127.0.0.1';
    process.env.DB_PORT = '59999';
    process.env.DB_NAME = 'jackpotlo_test';
    process.env.MYSQL_URL = 'mysql://nobody:nobody@127.0.0.1:59999/jackpotlo_test';
    process.env.DATABASE_URL = 'mysql://nobody:nobody@127.0.0.1:59999/jackpotlo_test';
    process.env.NODE_ENV = 'test';

    const { app, migrateCleanData, setMockDatabaseForTest } = await import('../server.js');

    class StatefulMockMysqlPool {
      constructor({ legacySchema = false } = {}) {
        this.legacySchema = legacySchema;
        this.queries = [];
        this.shiftReports = [];
        this.shiftBoxSales = [];
        this.dailyReports = [];
        this.dayBoxSales = [];
        this.storePosState = new Map();
        this.nextShiftId = 1;
        this.nextDayId = 1;
        this.boxColumnsNullable = { day_box_sales: !legacySchema, shift_box_sales: !legacySchema };
        this.hasFullBookCol = { day_box_sales: !legacySchema, shift_box_sales: !legacySchema };
      }

      async getConnection() {
        const self = this;
        return {
          async beginTransaction() {},
          async commit() {},
          async rollback() {},
          release() {},
          async query(sql, params) {
            return self.query(sql, params);
          }
        };
      }

      async query(sql, params = []) {
        const norm = String(sql).replace(/\s+/g, ' ').trim();
        this.queries.push({ sql: norm, params });

        if (/SELECT COLUMN_NAME FROM information_schema\.COLUMNS/i.test(norm)) {
          const [table, col] = params;
          if (col === 'is_full_book_sale') {
            return [this.hasFullBookCol[table] ? [{ COLUMN_NAME: col }] : []];
          }
          return [[{ COLUMN_NAME: col }]];
        }
        if (/SELECT IS_NULLABLE FROM information_schema\.COLUMNS/i.test(norm)) {
          const [table] = params;
          return [[{ IS_NULLABLE: this.boxColumnsNullable[table] ? 'YES' : 'NO' }]];
        }
        if (/ALTER TABLE `?(day_box_sales|shift_box_sales)`? MODIFY COLUMN `?box_number`? INT NULL/i.test(norm)) {
          const t = norm.includes('day_box_sales') ? 'day_box_sales' : 'shift_box_sales';
          this.boxColumnsNullable[t] = true;
          return [{ affectedRows: 0 }];
        }
        if (/ALTER TABLE `?(day_box_sales|shift_box_sales)`? ADD COLUMN `?is_full_book_sale`?/i.test(norm)) {
          const t = norm.includes('day_box_sales') ? 'day_box_sales' : 'shift_box_sales';
          this.hasFullBookCol[t] = true;
          return [{ affectedRows: 0 }];
        }
        if (/INSERT INTO store_pos_state/i.test(norm)) {
          this.storePosState.set(params[0], params[1]);
          return [{ affectedRows: 1 }];
        }
        if (/INSERT INTO pos_state/i.test(norm) || /INSERT INTO pos_state_backups/i.test(norm)) {
          return [{ affectedRows: 1 }];
        }
        if (/SELECT id FROM shift_reports WHERE store_id = \?/i.test(norm)) {
          const [sid, cid] = params;
          const found = this.shiftReports.filter(r => r.store_id === sid && cid && r.client_report_id === cid);
          return [found.map(r => ({ id: r.id }))];
        }
        if (/INSERT INTO shift_reports/i.test(norm)) {
          const id = this.nextShiftId++;
          const row = {
            id,
            shift_number: params[0],
            shift_date: params[1],
            cashier: params[2],
            total_tickets_sold: params[3],
            total_sales_revenue: params[4],
            expected_cash: params[10],
            slots_snapshot: params[12],
            sold_out_snapshot: params[13],
            store_id: params[17],
            client_report_id: params[18]
          };
          this.shiftReports.push(row);
          return [{ insertId: id }];
        }
        if (/INSERT INTO shift_box_sales/i.test(norm)) {
          const wantsFullCol = /is_full_book_sale/i.test(norm);
          if (wantsFullCol && !this.hasFullBookCol.shift_box_sales) {
            const err = new Error("Unknown column 'is_full_book_sale' in 'field list'");
            err.code = 'ER_BAD_FIELD_ERROR';
            err.errno = 1054;
            throw err;
          }
          const boxVal = params[3];
          if (boxVal === null && !this.boxColumnsNullable.shift_box_sales) {
            const err = new Error("Column 'box_number' cannot be null");
            err.code = 'ER_BAD_NULL_ERROR';
            err.errno = 1048;
            throw err;
          }
          if (typeof boxVal === 'string' && !/^\d+$/.test(boxVal)) {
            const err = new Error(`Incorrect integer value: '${boxVal}' for column 'box_number'`);
            err.code = 'ER_TRUNCATED_WRONG_VALUE_FOR_FIELD';
            err.errno = 1366;
            throw err;
          }
          this.shiftBoxSales.push({
            shift_id: params[0],
            shift_number: params[1],
            date: params[2],
            box_number: boxVal,
            game_name: params[4],
            pack_number: params[6],
            tickets_sold: params[10],
            sales_amount: params[11],
            is_full_book_sale: wantsFullCol ? params[15] : 0
          });
          return [{ insertId: this.shiftBoxSales.length }];
        }
        if (/SELECT \* FROM shift_reports WHERE store_id = \?/i.test(norm)) {
          return [this.shiftReports.filter(r => r.store_id === params[0])];
        }
        if (/SELECT b\.\* FROM shift_box_sales b INNER JOIN shift_reports r/i.test(norm)) {
          const [shiftId, sid] = params;
          const parent = this.shiftReports.find(r => r.id === Number(shiftId) && r.store_id === sid);
          if (!parent) return [[]];
          return [this.shiftBoxSales.filter(b => b.shift_id === Number(shiftId))];
        }
        if (/SELECT id FROM daily_reports WHERE store_id = \? AND client_report_id = \?/i.test(norm)) {
          const [sid, cid] = params;
          const found = this.dailyReports.filter(r => r.store_id === sid && r.client_report_id === cid);
          return [found.map(r => ({ id: r.id }))];
        }
        if (/INSERT INTO daily_reports/i.test(norm)) {
          const id = this.nextDayId++;
          const row = {
            id,
            report_date: params[0],
            total_scratcher_sales: params[4],
            total_sales: params[8],
            boxes_data: params[10],
            store_id: params[11],
            client_report_id: params[13]
          };
          this.dailyReports.push(row);
          return [{ insertId: id }];
        }
        if (/INSERT INTO day_box_sales/i.test(norm)) {
          const wantsFullCol = /is_full_book_sale/i.test(norm);
          if (wantsFullCol && !this.hasFullBookCol.day_box_sales) {
            const err = new Error("Unknown column 'is_full_book_sale' in 'field list'");
            err.code = 'ER_BAD_FIELD_ERROR';
            err.errno = 1054;
            throw err;
          }
          const boxVal = params[2];
          if (boxVal === null && !this.boxColumnsNullable.day_box_sales) {
            const err = new Error("Column 'box_number' cannot be null");
            err.code = 'ER_BAD_NULL_ERROR';
            err.errno = 1048;
            throw err;
          }
          if (typeof boxVal === 'string' && !/^\d+$/.test(boxVal)) {
            const err = new Error(`Incorrect integer value: '${boxVal}' for column 'box_number'`);
            err.code = 'ER_TRUNCATED_WRONG_VALUE_FOR_FIELD';
            err.errno = 1366;
            throw err;
          }
          this.dayBoxSales.push({
            report_id: params[0],
            date: params[1],
            box_number: boxVal,
            game_name: params[3],
            pack_number: params[4],
            tickets_sold: params[8],
            sales_amount: params[9],
            is_full_book_sale: wantsFullCol ? params[10] : 0
          });
          return [{ insertId: this.dayBoxSales.length }];
        }
        if (/SELECT \* FROM daily_reports WHERE store_id = \?/i.test(norm)) {
          return [this.dailyReports.filter(r => r.store_id === params[0])];
        }
        if (/SELECT b\.\* FROM day_box_sales b INNER JOIN daily_reports r/i.test(norm)) {
          const [repId, sid] = params;
          const parent = this.dailyReports.find(r => r.id === Number(repId) && r.store_id === sid);
          if (!parent) return [[]];
          return [this.dayBoxSales.filter(b => b.report_id === Number(repId))];
        }
        return [[]];
      }
    }

    const mockPort = await getFreePort();
    const mockSrv = await new Promise((resolve) => {
      const s = app.listen(mockPort, '127.0.0.1', () => resolve(s));
    });
    const MOCK_URL = `http://127.0.0.1:${mockPort}`;

    try {
      const migratedPool = new StatefulMockMysqlPool({ legacySchema: true });
      await migrateCleanData(migratedPool);
      check(
        migratedPool.boxColumnsNullable.day_box_sales === true &&
        migratedPool.boxColumnsNullable.shift_box_sales === true &&
        migratedPool.hasFullBookCol.day_box_sales === true &&
        migratedPool.hasFullBookCol.shift_box_sales === true,
        'migrateCleanData migrates day_box_sales & shift_box_sales box_number to NULL + adds is_full_book_sale'
      );

      setMockDatabaseForTest(migratedPool, true);

      // Sign in as GA test store to get real store session token
      const loginRes = await fetch(`${MOCK_URL}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'ga_fbs_owner', password: gaPass })
      });
      const loginJson = await loginRes.json();
      assert.ok(loginRes.ok && loginJson.token, 'Mock DB server login succeeded');
      const authHeaders = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${loginJson.token}`,
        'x-store-id': 'store_ga_fbs'
      };

      // 3A-1: /api/sync-pos-state with Full Book Sale (boxNumber: null) in soldOutThisShift
      const fullBookRec = {
        id: 'fbs_mock_1',
        isFullBookSale: true,
        boxNumber: null,
        gameName: '5X MONEY',
        gameId: 'g1417',
        barcodePrefix: '1417',
        price: 1,
        packNumber: '0100011',
        basePackNumber: '010001',
        jurisdiction: 'GA',
        packSize: 300,
        startTicket: 0,
        closeTicket: 300,
        ticketsSold: 300,
        salesAmount: 300,
        isSoldOut: true
      };
      const syncRes = await fetch(`${MOCK_URL}/api/sync-pos-state`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          storeId: 'store_ga_fbs',
          deviceId: 'dev_fbs_mock',
          state: {
            ...gaPos,
            serverRevision: 100,
            slots: gaPos.slots.map(s => s.boxNumber === 1 ? {
              ...s, status: 'ACTIVE', gameName: '10X MONEY', barcodePrefix: '1418', packNumber: '0200011',
              price: 2, packSize: 150, startTicket: 1, currentTicket: 26, ticketsSold: 25, scannedInEndShift: true
            } : s),
            soldOutThisShift: [fullBookRec]
          }
        })
      });
      const syncJson = await syncRes.json();
      const storedPosJson = JSON.parse(migratedPool.storePosState.get('store_ga_fbs') || '{}');
      check(
        syncRes.ok && syncJson.persistedToDb && storedPosJson.soldOutThisShift?.length === 1 && storedPosJson.soldOutThisShift[0]?.boxNumber === null,
        'POST /api/sync-pos-state saves Full Book Sale (boxNumber: null) intact to store_pos_state'
      );

      // 3A-2: /api/save-shift-report + idempotent retry (0 duplicates)
      const shiftPayload = {
        id: 'shift_mock_fbs_1',
        clientReportId: 'shift_mock_fbs_1',
        storeId: 'store_ga_fbs',
        shiftNumber: 2,
        cashier: 'GA Owner',
        startedAt: '2026-12-16T10:00:00.000Z',
        endedAt: '2026-12-16T12:00:00.000Z',
        drawerFloat: 100,
        onlineSales: 0,
        cashes: 0,
        onlineCashes: 0,
        totalTicketsSold: 325,
        totalSalesRevenue: 350,
        slotsSnapshot: storedPosJson.slots,
        soldOutSnapshot: [fullBookRec, fullBookRec] // intentional duplicate entry tests server dedup
      };
      const shiftRes1 = await fetch(`${MOCK_URL}/api/save-shift-report`, {
        method: 'POST', headers: authHeaders, body: JSON.stringify(shiftPayload)
      });
      const shiftJson1 = await shiftRes1.json();
      const shiftRes2 = await fetch(`${MOCK_URL}/api/save-shift-report`, {
        method: 'POST', headers: authHeaders, body: JSON.stringify(shiftPayload)
      });
      const shiftJson2 = await shiftRes2.json();
      const shiftBoxesRes = await fetch(`${MOCK_URL}/api/shift-report/${shiftJson1.insertId}/boxes`, { headers: authHeaders });
      const shiftBoxesJson = await shiftBoxesRes.json();
      const fbsShiftRows = (shiftBoxesJson.boxes || []).filter(b => b.pack_number === '0100011');
      check(
        shiftRes1.ok && shiftJson1.persistedToDb && shiftJson2.duplicate === true &&
        migratedPool.shiftReports.length === 1 &&
        migratedPool.shiftReports[0].total_tickets_sold === 325 &&
        migratedPool.shiftReports[0].total_sales_revenue === 350 &&
        fbsShiftRows.length === 1 &&
        fbsShiftRows[0].box_number === null &&
        fbsShiftRows[0].is_full_book_sale === 1 &&
        fbsShiftRows[0].tickets_sold === 300 &&
        fbsShiftRows[0].sales_amount === 300 &&
        (shiftBoxesJson.boxes || []).length === 2,
        'POST /api/save-shift-report + idempotent retry saves Full Book Sale (box_number=NULL, 300/$300) + Box 1 ONCE each',
        JSON.stringify({ shiftJson1, shiftJson2, boxes: shiftBoxesJson.boxes })
      );

      // 3A-3: /api/save-day-report with box: '—' + idempotent retry
      const dayPayload = {
        clientReportId: 'day_mock_fbs_2026-12-16',
        storeId: 'store_ga_fbs',
        reportDate: '2026-12-16',
        totalScratcherSales: 350,
        totalSales: 350,
        onlineSales: 0,
        cashes: 0,
        onlineCashes: 0,
        boxes: [
          { box: 1, name: '10X MONEY', pack: '0200011', price: 2, open: '001', close: '026', sold: 25, total: 50 },
          { box: '—', name: '5X MONEY', pack: '0100011', price: 1, open: '000', close: '300', sold: 300, total: 300, isSoldOut: true, isFullBookSale: true }
        ]
      };
      const dayRes1 = await fetch(`${MOCK_URL}/api/save-day-report`, {
        method: 'POST', headers: authHeaders, body: JSON.stringify(dayPayload)
      });
      const dayJson1 = await dayRes1.json();
      const dayRes2 = await fetch(`${MOCK_URL}/api/save-day-report`, {
        method: 'POST', headers: authHeaders, body: JSON.stringify(dayPayload)
      });
      const dayJson2 = await dayRes2.json();
      const dayBoxesRes = await fetch(`${MOCK_URL}/api/day-report/${dayJson1.insertId}/boxes`, { headers: authHeaders });
      const dayBoxesJson = await dayBoxesRes.json();
      const fbsDayRows = (dayBoxesJson.boxes || []).filter(b => b.pack_number === '0100011');
      check(
        dayRes1.ok && dayJson1.persistedToDb && dayJson2.duplicate === true &&
        migratedPool.dailyReports.length === 1 &&
        fbsDayRows.length === 1 &&
        fbsDayRows[0].box_number === null &&
        fbsDayRows[0].is_full_book_sale === 1 &&
        fbsDayRows[0].tickets_sold === 300 &&
        fbsDayRows[0].sales_amount === 300 &&
        (dayBoxesJson.boxes || []).length === 2,
        'POST /api/save-day-report with box:"—" + retry saves Full Book Sale (box_number=NULL, 300/$300) + Box 1 ONCE each',
        JSON.stringify({ dayJson1, dayJson2, boxes: dayBoxesJson.boxes })
      );

      // 3B: Deploy-together fallback when legacy MySQL still has INT NOT NULL box_number & no is_full_book_sale column
      const legacyUnmigratedPool = new StatefulMockMysqlPool({ legacySchema: true });
      setMockDatabaseForTest(legacyUnmigratedPool, true);

      const legShiftRes = await fetch(`${MOCK_URL}/api/save-shift-report`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ ...shiftPayload, id: 'shift_legacy_fbs_3', clientReportId: 'shift_legacy_fbs_3', shiftNumber: 3 })
      });
      const legDayRes = await fetch(`${MOCK_URL}/api/save-day-report`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ ...dayPayload, clientReportId: 'day_legacy_fbs_2026-12-16b' })
      });
      check(
        legShiftRes.ok && legDayRes.ok &&
        legacyUnmigratedPool.shiftBoxSales.filter(b => b.pack_number === '0100011').length === 1 &&
        legacyUnmigratedPool.dayBoxSales.filter(b => b.pack_number === '0100011').length === 1 &&
        legacyUnmigratedPool.shiftBoxSales.find(b => b.pack_number === '0100011')?.box_number === 0 &&
        legacyUnmigratedPool.dayBoxSales.find(b => b.pack_number === '0100011')?.box_number === 0,
        'Deploy-together fallback: un-migrated INT NOT NULL / no is_full_book_sale MySQL saves Shift & Day Full Book Sale once with box_number=0 without rollback',
        JSON.stringify({ legShiftOk: legShiftRes.ok, legDayOk: legDayRes.ok, shiftRows: legacyUnmigratedPool.shiftBoxSales, dayRows: legacyUnmigratedPool.dayBoxSales })
      );
    } finally {
      setMockDatabaseForTest(null, false);
      await new Promise((r) => mockSrv.close(r));
    }

    console.log('\n================================================================');
    console.log(`FULL BOOK SALE SUITE: ${passed} passed, ${failures.length} failed.`);
    if (failures.length) {
      failures.forEach((f, i) => console.error(`  ${i + 1}. ${f}`));
      process.exitCode = 1;
    }
  } finally {
    try { chromeGa?.kill(); } catch {}
    try { chromeSc?.kill(); } catch {}
    try { vite?.kill(); } catch {}
    try { backend?.kill(); } catch {}
    try { fs.rmSync(tempDataDir, { recursive: true, force: true }); } catch {}
    try { fs.rmSync(chromeProfileDir, { recursive: true, force: true }); } catch {}
  }
}

runTests().catch((err) => {
  console.error('Fatal test error:', err);
  process.exit(1);
});
