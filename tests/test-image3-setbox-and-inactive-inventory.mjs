import assert from 'node:assert/strict';
import { spawn } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import net from 'net';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const REAL_SERVER_DATA = path.resolve(REPO_ROOT, 'server_data');
const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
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
      const res = await fetch(url);
      if (res.status < 500) return true;
    } catch { }
    await sleep(250);
  }
  return false;
}

function makePbkdf2Hash(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.pbkdf2Sync(password, salt, 600000, 32, 'sha256').toString('hex');
  return `pbkdf2$sha256$600000$${salt}$${hash}`;
}

async function run() {
  console.log('================================================================');
  console.log('   IMAGE 3 KEYPAD, NOT IN BOX (FULL BOOK) & INACTIVE INV TEST   ');
  console.log('================================================================\n');

  let passed = 0;
  let failed = 0;

  function check(condition, message) {
    if (condition) {
      console.log(`  ✓ PASS: ${message}`);
      passed++;
    } else {
      console.error(`  ✗ FAIL: ${message}`);
      failed++;
    }
  }

  const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lotto-img3-data-'));
  const tmpProfile = fs.mkdtempSync(path.join(os.tmpdir(), 'chrome-img3-test-'));
  if (path.resolve(tempDataDir).toLowerCase().startsWith(REAL_SERVER_DATA.toLowerCase())) {
    throw new Error('SAFETY ABORT: tempDataDir points into real server_data!');
  }

  const apiPort = await getFreePort();
  const vitePort = await getFreePort();
  const cdpPort = await getFreePort();
  const API_URL = `http://127.0.0.1:${apiPort}`;
  const BASE_URL = `http://127.0.0.1:${vitePort}`;
  const testPass = `Img3Pass_${crypto.randomBytes(4).toString('hex')}!`;

  const adminState = {
    admins: [{
      id: 'adm_img3',
      username: 'admin',
      password_hash: makePbkdf2Hash(`Adm_${crypto.randomBytes(6).toString('hex')}!9`),
      full_name: 'Platform Admin',
      email: 'admin@iso.test',
      role: 'SUPER_ADMIN',
      is_active: 1
    }],
    adminSessions: [],
    stores: [{
      storeId: 'store_img3_test',
      storeName: 'IMAGE 3 TEST STORE',
      ownerName: 'Img3 Owner',
      ownerUsername: 'img3_owner',
      ownerEmail: 'img3@example.com',
      retailerNumber: 'GA-770011',
      address: '100 Test Way, Macon, GA 31201',
      phone: '(478) 555-0144',
      totalBoxes: 65,
      subscriptionStatus: 'ACTIVE',
      documentStatus: 'APPROVED',
      retailerAuthStatus: 'VALID',
      softwareAccessStatus: 'ACTIVE',
      authorizationStatus: 'APPROVED',
      operationalStatus: 'ACTIVE',
      lotteryJurisdiction: 'GA',
      lotteryState: 'GA'
    }],
    storeUsers: [{
      id: 'usr_img3_owner',
      storeId: 'store_img3_test',
      username: 'img3_owner',
      email: 'img3@example.com',
      normalizedEmail: 'img3@example.com',
      fullName: 'Img3 Owner',
      role: 'Owner',
      isStoreOwner: true,
      accountStatus: 'APPROVED',
      isActive: true,
      passwordHash: makePbkdf2Hash(testPass)
    }],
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

  const posState = {
    storeId: 'store_img3_test',
    storeName: 'IMAGE 3 TEST STORE',
    storeAddress: '100 Test Way, GA',
    retailerNumber: 'GA-770011',
    totalSlots: 65,
    lotteryJurisdiction: 'GA',
    lotteryState: 'GA',
    shiftNumber: 1,
    shiftStatus: 'IN_PROGRESS',
    shiftStartedAt: new Date().toISOString(),
    cashierName: 'Img3 Owner',
    drawerFloat: 100,
    cashes: 0,
    onlineSales: 0,
    onlineCashes: 0,
    settings: { storeName: 'IMAGE 3 TEST STORE', cashierName: 'Img3 Owner', reportEmail: 'img3@example.com', operationMode: 'SHIFTS' },
    slots: Array.from({ length: 65 }, (_, i) => ({
      boxNumber: i + 1, gameName: '', price: 1, packNumber: '', startTicket: 0, currentTicket: 0, ticketsSold: 0, status: 'EMPTY'
    })),
    inStockInventory: [],
    inventory: [],
    shiftHistory: [],
    dayReports: [],
    partialTakeOuts: [],
    soldOutThisShift: [],
    customGames: [],
    serverRevision: 1
  };

  fs.writeFileSync(path.join(tempDataDir, 'admin_state.json'), JSON.stringify(adminState, null, 2));
  fs.writeFileSync(path.join(tempDataDir, 'pos_state_store_img3_test.json'), JSON.stringify(posState, null, 2));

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

  let chrome = null;
  let ws = null;

  try {
    assert.equal(await waitForHttp(`${API_URL}/api/health`), true, 'Isolated API ready');
    assert.equal(await waitForHttp(`${BASE_URL}/signin`), true, 'Isolated Vite /signin ready');

    chrome = spawn(CHROME, [
      `--remote-debugging-port=${cdpPort}`,
      `--user-data-dir=${tmpProfile}`,
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--window-size=1280,800',
      `${BASE_URL}/signin`
    ], { stdio: 'ignore' });

    let targets = null;
    for (let i = 0; i < 40; i++) {
      try {
        const res = await fetch(`http://127.0.0.1:${cdpPort}/json`);
        targets = await res.json();
        if (targets.some(t => t.type === 'page')) break;
      } catch { }
      await sleep(250);
    }

    const page = targets.find(t => t.type === 'page');
    assert.ok(page, 'Chrome CDP page found');
    ws = new WebSocket(page.webSocketDebuggerUrl);

    let msgId = 1;
    const pending = new Map();
    ws.onmessage = e => {
      const data = JSON.parse(e.data);
      if (data.id && pending.has(data.id)) {
        pending.get(data.id)(data.result);
        pending.delete(data.id);
      }
    };
    await new Promise(r => { ws.onopen = r; });

    async function send(method, params = {}) {
      const id = msgId++;
      return new Promise(resolve => {
        pending.set(id, resolve);
        ws.send(JSON.stringify({ id, method, params }));
      });
    }

    async function evalCode(expression) {
      const res = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
      if (res?.exceptionDetails) {
        console.error('EVAL ERROR:', res.exceptionDetails.exception?.description || res.exceptionDetails);
      }
      return res?.result?.value;
    }

    // Real /signin login (no ?bypass_login=1)
    for (let i = 0; i < 30; i++) {
      const ready = await evalCode(`Boolean(document.querySelector('input[type="text"], input[name="username"], #signin-username'))`);
      if (ready) break;
      await sleep(250);
    }
    await evalCode(`(() => {
      const inputs = Array.from(document.querySelectorAll('input'));
      const u = inputs.find(i => i.type === 'text' || i.type === 'email');
      const p = inputs.find(i => i.type === 'password');
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(u, 'img3_owner');
      u.dispatchEvent(new Event('input', { bubbles: true }));
      setter.call(p, ${JSON.stringify(testPass)});
      p.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('button[type="submit"]').click();
    })()`);

    for (let i = 0; i < 40; i++) {
      const ready = await evalCode(`Boolean(document.getElementById('barcodeInput') && typeof window.processScannedBarcode === 'function')`);
      if (ready) break;
      await sleep(250);
    }

    console.log('--- Test 1: Inactive Metrics and List Quick View ---');
    const inactiveCheck = await evalCode(`
      (() => {
        window.state.inStockInventory = [
          { gameId: '1465', gameName: 'Cash Vault', packNumber: '0778899', basePackNumber: '077889', price: 20, currentTicket: 0, boxNumber: null, jurisdiction: 'GA' }
        ];
        if (typeof window.renderHeaderAndMetrics === 'function') {
          window.renderHeaderAndMetrics();
        }
        const metricInactive = document.getElementById('metricInactive')?.textContent;

        document.getElementById('tabInactive')?.click();
        const modal = document.getElementById('listQuickViewModal');
        const isOpen = modal && modal.open;
        const count = document.getElementById('plCountBadge')?.textContent;
        const rows = Array.from(document.querySelectorAll('#plTableBody tr')).map(r => r.innerText);
        modal?.close();
        return { metricInactive, isOpen, count, rowCount: rows.length };
      })()
    `);

    check(Number(inactiveCheck?.metricInactive) > 0, `Inactive metric is > 0 (found ${inactiveCheck?.metricInactive})`);
    check(inactiveCheck?.isOpen, 'Inactive books modal opened successfully');
    check(Number(inactiveCheck?.count) > 0, `Inactive badge count is > 0 (found ${inactiveCheck?.count})`);
    check(inactiveCheck?.rowCount > 0, `Inactive list rendered ${inactiveCheck?.rowCount} rows`);

    console.log('\n--- Test 2: Image 3 Put Ticket into Box Keypad & Steppers ---');
    const keypadCheck = await evalCode(`
      (() => {
        const setBoxModal = document.getElementById('setBoxModal');
        const boxInput = document.getElementById('setBoxNumberInput');
        const keepInStockRemoved = !document.getElementById('btnSetBoxNotInBox');
        const notInBoxBtn = document.getElementById('btnSetBoxFullBookSale');
        const addBtn = document.getElementById('btnSetBoxConfirm');
        const keypad = document.querySelector('.setbox-modern-keypad');

        if (!setBoxModal || !boxInput || !notInBoxBtn || !addBtn || !keypad) {
          return { error: 'DOM elements missing' };
        }

        setBoxModal.showModal();
        boxInput.value = '1';
        boxInput.dataset.fresh = 'true';

        const k2 = keypad.querySelector('.setbox-kp-btn[data-key="2"]');
        k2?.click();
        const v1 = boxInput.value;

        const k5 = keypad.querySelector('.setbox-kp-btn[data-key="5"]');
        k5?.click();
        const v2 = boxInput.value;

        const bk = keypad.querySelector('.setbox-kp-btn[data-key="backspace"]');
        bk?.click();
        const v3 = boxInput.value;

        const stepUp = document.getElementById('setBoxStepUp');
        stepUp?.click();
        const v4 = boxInput.value;

        const clr = keypad.querySelector('.setbox-kp-btn[data-key="clear"]');
        clr?.click();
        const v5 = boxInput.value;

        const k1 = keypad.querySelector('.setbox-kp-btn[data-key="1"]');
        k1?.click();
        k2?.click();
        const v6 = boxInput.value;

        setBoxModal.close();
        return { keepInStockRemoved, v1, v2, v3, v4, v5, v6 };
      })()
    `);

    check(keypadCheck.keepInStockRemoved === true, 'Separate #btnSetBoxNotInBox ("Keep in stock") button removed from #setBoxModal footer');
    check(keypadCheck.v1 === '2', `Keypad '2' replaced fresh input with '2' (got '${keypadCheck.v1}')`);
    check(keypadCheck.v2 === '25', `Keypad '5' appended to make '25' (got '${keypadCheck.v2}')`);
    check(keypadCheck.v3 === '2', `Backspace reduced '25' to '2' (got '${keypadCheck.v3}')`);
    check(keypadCheck.v4 === '3', `Stepper up incremented '2' to '3' (got '${keypadCheck.v4}')`);
    check(keypadCheck.v5 === '', `Clear cleared input (got '${keypadCheck.v5}')`);
    check(keypadCheck.v6 === '12', `Typing 1 then 2 produced '12' (got '${keypadCheck.v6}')`);

    console.log('\n--- Test 3: "Not in box" Button Action (One-Tap Full Book Sale + Double-Tap Guard) ---');
    // Scan a real GA 300/$1 pack (14170100055000) into #setBoxModal cleanly
    await evalCode(`window.processScannedBarcode('14170100055000')`);
    await sleep(200);
    await evalCode(`document.getElementById('btnTicketDetailsNext')?.click()`);
    await sleep(200);
    await evalCode(`window.processScannedBarcode('14170100055000')`);
    await sleep(200);

    const notInBoxInspect = await evalCode(`(() => {
      window.__lastToast = '';
      const btn = document.getElementById('btnSetBoxFullBookSale');
      const title = btn?.querySelector('.fbs-title')?.textContent?.trim() || '';
      const sub = btn?.querySelector('.fbs-sub')?.textContent?.trim() || '';
      const bg = btn ? getComputedStyle(btn).backgroundColor : '';
      const addBg = document.getElementById('btnSetBoxConfirm') ? getComputedStyle(document.getElementById('btnSetBoxConfirm')).backgroundColor : '';
      // Rapid double click: must sell ONCE immediately on first tap and ignore second click
      btn?.click();
      btn?.click();
      const matches = (window.state.soldOutThisShift || []).filter(s => s.isFullBookSale && s.packNumber === '0100055');
      return {
        openBeforeClick: Boolean(title && sub),
        title,
        sub,
        distinctAmber: Boolean(bg && addBg && bg !== addBg),
        modalOpenAfterClick: Boolean(document.getElementById('setBoxModal')?.open),
        matchCount: matches.length,
        rec: matches[0] || null,
        lastToast: window.__lastToast || '',
        stillInStock: (window.state.inStockInventory || []).some(p => p.packNumber === '0100055'),
        inBox: (window.state.slots || []).some(s => s.packNumber === '0100055')
      };
    })()`);

    check(notInBoxInspect.openBeforeClick && notInBoxInspect.title === 'Not in box' && notInBoxInspect.sub === '300 tickets · $300', `Single footer button reads "Not in box" / "300 tickets · $300" (got "${notInBoxInspect.title}" / "${notInBoxInspect.sub}")`);
    check(notInBoxInspect.distinctAmber, 'Button color differs cleanly from "+ Add to box"');
    check(
      !notInBoxInspect.modalOpenAfterClick &&
      notInBoxInspect.matchCount === 1 &&
      notInBoxInspect.rec?.ticketsSold === 300 &&
      notInBoxInspect.rec?.salesAmount === 300 &&
      notInBoxInspect.rec?.boxNumber === null &&
      notInBoxInspect.lastToast === 'Pack sold: 300 tickets · $300 (Undo available)' &&
      !notInBoxInspect.stillInStock &&
      !notInBoxInspect.inBox,
      'One-tap "Not in box" (with fast double-tap guard) sells pack ONCE (300/$300, box=null), closes modal, shows toast, leaves no box or In-Stock leftover'
    );

    ws.close();
  } finally {
    try { ws?.close(); } catch { }
    try { chrome?.kill('SIGKILL'); } catch { }
    try { vite?.kill('SIGKILL'); } catch { }
    try { backend?.kill('SIGKILL'); } catch { }
    try { fs.rmSync(tmpProfile, { recursive: true, force: true }); } catch { }
    try { fs.rmSync(tempDataDir, { recursive: true, force: true }); } catch { }
  }

  console.log('\n================================================================');
  console.log(`RESULTS: ${passed} PASSED, ${failed} FAILED`);
  console.log('================================================================');

  if (failed > 0) process.exit(1);
}

run().catch(err => {
  console.error(err);
  process.exit(1);
});
