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
const ARTIFACT_DIR = "C:\\Users\\Admin\\.gemini\\antigravity\\brain\\e5d66af5-2b32-406b-b7b2-c5318eae9544";

function delay(ms) {
  return new Promise(res => setTimeout(res, ms));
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
    } catch {}
    await delay(250);
  }
  return false;
}

function makePbkdf2Hash(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.pbkdf2Sync(password, salt, 600000, 32, 'sha256').toString('hex');
  return `pbkdf2$sha256$600000$${salt}$${hash}`;
}

class CDPClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.id = 1;
    this.callbacks = new Map();
  }

  async connect() {
    return new Promise((resolve, reject) => {
      const WebSocket = globalThis.WebSocket;
      this.ws = new WebSocket(this.wsUrl);
      this.ws.onopen = () => resolve();
      this.ws.onerror = (e) => reject(e);
      this.ws.onmessage = (msg) => {
        const data = JSON.parse(msg.data);
        if (data.id && this.callbacks.has(data.id)) {
          const { res, rej } = this.callbacks.get(data.id);
          this.callbacks.delete(data.id);
          if (data.error) rej(data.error);
          else res(data.result);
        }
      };
    });
  }

  send(method, params = {}) {
    return new Promise((res, rej) => {
      const id = this.id++;
      this.callbacks.set(id, { res, rej });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval(expr) {
    const r = await this.send('Runtime.evaluate', {
      expression: expr,
      returnByValue: true,
      awaitPromise: true
    });
    if (r.exceptionDetails) {
      throw new Error('Eval exception: ' + JSON.stringify(r.exceptionDetails));
    }
    return r.result?.value;
  }

  async captureScreenshot(filename) {
    const res = await this.send('Page.captureScreenshot', { format: 'png' });
    const buf = Buffer.from(res.data, 'base64');
    fs.writeFileSync(path.join(ARTIFACT_DIR, filename), buf);
    console.log(`  📸 Screenshot saved: ${filename}`);
  }
}

async function main() {
  console.log('================================================================');
  console.log(' TWO-SCAN INVENTORY SETUP & CONFLICT MODAL UI REAL-BROWSER TEST ');
  console.log('================================================================\n');

  const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lotto-twoscan-data-'));
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chrome-test-twoscan-'));
  if (path.resolve(tempDataDir).toLowerCase().startsWith(REAL_SERVER_DATA.toLowerCase())) {
    throw new Error('SAFETY ABORT: tempDataDir points into real server_data!');
  }

  const apiPort = await getFreePort();
  const vitePort = await getFreePort();
  const cdpPort = await getFreePort();
  const API_URL = `http://127.0.0.1:${apiPort}`;
  const BASE_URL = `http://127.0.0.1:${vitePort}`;
  const testPass = `TwoScan_${crypto.randomBytes(4).toString('hex')}!`;

  const adminState = {
    admins: [{
      id: 'adm_twoscan',
      username: 'admin',
      password_hash: makePbkdf2Hash(`Adm_${crypto.randomBytes(6).toString('hex')}!9`),
      full_name: 'Platform Admin',
      email: 'admin@iso.test',
      role: 'SUPER_ADMIN',
      is_active: 1
    }],
    adminSessions: [],
    stores: [{
      storeId: 'store_twoscan_test',
      storeName: 'TWOSCAN TEST STORE',
      ownerName: 'TwoScan Owner',
      ownerUsername: 'twoscan_owner',
      ownerEmail: 'twoscan@example.com',
      retailerNumber: 'GA-770022',
      address: '200 Test Way, Warner Robins, GA 31088',
      phone: '(478) 555-0199',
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
      id: 'usr_twoscan_owner',
      storeId: 'store_twoscan_test',
      username: 'twoscan_owner',
      email: 'twoscan@example.com',
      normalizedEmail: 'twoscan@example.com',
      fullName: 'TwoScan Owner',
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
    storeId: 'store_twoscan_test',
    storeName: 'TWOSCAN TEST STORE',
    storeAddress: '200 Test Way, GA',
    retailerNumber: 'GA-770022',
    totalSlots: 65,
    lotteryJurisdiction: 'GA',
    lotteryState: 'GA',
    shiftNumber: 1,
    shiftStatus: 'IN_PROGRESS',
    shiftStartedAt: new Date().toISOString(),
    cashierName: 'TwoScan Owner',
    drawerFloat: 100,
    cashes: 0,
    onlineSales: 0,
    onlineCashes: 0,
    settings: { storeName: 'TWOSCAN TEST STORE', cashierName: 'TwoScan Owner', reportEmail: 'twoscan@example.com', operationMode: 'SHIFTS' },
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
  fs.writeFileSync(path.join(tempDataDir, 'pos_state_store_twoscan_test.json'), JSON.stringify(posState, null, 2));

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

  let chromeProc = null;
  let client = null;

  try {
    assert.equal(await waitForHttp(`${API_URL}/api/health`), true, 'Isolated API ready');
    assert.equal(await waitForHttp(`${BASE_URL}/signin`), true, 'Isolated Vite /signin ready');

    chromeProc = spawn(CHROME, [
      `--remote-debugging-port=${cdpPort}`,
      `--user-data-dir=${userDataDir}`,
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--window-size=1280,900',
      `${BASE_URL}/signin`
    ], { stdio: 'ignore' });

    let wsUrl = null;
    for (let i = 0; i < 40; i++) {
      await delay(250);
      try {
        const res = await fetch(`http://127.0.0.1:${cdpPort}/json`);
        const list = await res.json();
        const page = list.find(x => x.type === 'page');
        if (page && page.webSocketDebuggerUrl) {
          wsUrl = page.webSocketDebuggerUrl;
          break;
        }
      } catch (_) {}
    }

    if (!wsUrl) throw new Error('Could not connect to Chrome CDP');

    client = new CDPClient(wsUrl);
    await client.connect();
    await client.send('Page.enable');

    console.log('--- Step 1: Log into Isolated GA Store POS via real /signin ---');
    for (let i = 0; i < 30; i++) {
      const ready = await client.eval(`Boolean(document.querySelector('input[type="text"], input[name="username"], #signin-username'))`);
      if (ready) break;
      await delay(250);
    }

    await client.eval(`(() => {
      const inputs = Array.from(document.querySelectorAll('input'));
      const u = inputs.find(i => i.type === 'text' || i.type === 'email');
      const p = inputs.find(i => i.type === 'password');
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(u, 'twoscan_owner');
      u.dispatchEvent(new Event('input', { bubbles: true }));
      setter.call(p, ${JSON.stringify(testPass)});
      p.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('button[type="submit"]').click();
    })()`);

    for (let i = 0; i < 40; i++) {
      const ready = await client.eval(`Boolean(document.getElementById('barcodeInput') && typeof window.processScannedBarcode === 'function')`);
      if (ready) break;
      await delay(250);
    }

    const postLoginStatus = await client.eval(`
      ({ href: location.href, hasBarcodeInput: Boolean(document.getElementById('barcodeInput')), jur: window.state?.lotteryJurisdiction })
    `);
    console.log('Page status after login:', postLoginStatus);
    assert.equal(postLoginStatus.jur, 'GA', 'Signed in to isolated GA store');

    const randPack = Math.floor(100000 + Math.random() * 900000);
    const uniqueBarcode = `9988-${randPack}-0-019 (000)`;
    console.log(`Generated test barcode: ${uniqueBarcode}`);

    console.log('\n--- Step 2: First Scan (Must open Ticket Details modal to set name & price, single step, NOT box) ---');
    const scan1Result = await client.eval(`
      (function() {
        const inp = document.getElementById('barcodeInput');
        const btn = document.getElementById('barcodeEnterBtn');
        inp.value = "${uniqueBarcode}";
        btn.click();

        const detailsModalOpen = Boolean(document.getElementById('setTicketDetailsModal')?.open);
        const setBoxModalOpen = Boolean(document.getElementById('setBoxModal')?.open);
        const btnText = document.getElementById('btnTicketDetailsNext')?.textContent || '';
        return { detailsModalOpen, setBoxModalOpen, btnText };
      })()
    `);

    console.log('Scan 1 result:', scan1Result);
    if (!scan1Result.detailsModalOpen) {
      throw new Error('FAIL: Ticket Details modal did not open on first scan of new ticket!');
    }
    if (scan1Result.setBoxModalOpen) {
      throw new Error('FAIL: Set Box modal opened on first scan! Expected single-step to only ask for name/price.');
    }
    console.log('  ✔ PASS: First scan opened single-step Ticket Details modal without asking for box.');

    await delay(300);
    await client.captureScreenshot('screenshot-scan1-opened-details-modal.png');

    console.log('\n--- Step 2b: Fill Name & Price, Click "Add to In-Stock" ---');
    const addStockResult = await client.eval(`
      (function() {
        const nameInput = document.getElementById('setBoxGameNameInput');
        if (nameInput) {
          nameInput.value = 'Diamond Cash 500';
          nameInput.dispatchEvent(new Event('input', { bubbles: true }));
        }
        const pill5 = document.querySelector('.set-box-price-pill[data-price="5"]');
        if (pill5) pill5.click();

        const nextBtn = document.getElementById('btnTicketDetailsNext');
        nextBtn?.click();

        const detailsOpenAfter = Boolean(document.getElementById('setTicketDetailsModal')?.open);
        const setBoxOpenAfter = Boolean(document.getElementById('setBoxModal')?.open);
        const inStockMatch = (window.state?.inStockInventory || []).find(p => p.gameName?.includes('Diamond Cash 500') || p.barcode === "${uniqueBarcode}");
        return {
          detailsOpenAfter,
          setBoxOpenAfter,
          hasInStock: Boolean(inStockMatch),
          stockGame: inStockMatch?.gameName,
          stockPrice: inStockMatch?.price,
          stockStatus: inStockMatch?.status
        };
      })()
    `);

    console.log('Add to In-Stock result:', addStockResult);
    if (addStockResult.detailsOpenAfter) {
      throw new Error('FAIL: Details modal did not close after clicking Add to In-Stock!');
    }
    if (addStockResult.setBoxOpenAfter) {
      throw new Error('FAIL: Set Box modal opened after clicking Add to In-Stock! Should have remained closed until scan 2.');
    }
    if (!addStockResult.hasInStock) {
      throw new Error('FAIL: Ticket was not found in state.inStockInventory after Add to In-Stock!');
    }
    console.log('  ✔ PASS: Ticket successfully added to In-Stock inventory without asking for box.');

    await delay(400);
    await client.captureScreenshot('screenshot-ticket-saved-in-stock.png');

    console.log('\n--- Step 3: Second Scan (Must open Set in Box screen) ---');
    const scan2Result = await client.eval(`
      (function() {
        const inp = document.getElementById('barcodeInput');
        const btn = document.getElementById('barcodeEnterBtn');
        inp.value = "${uniqueBarcode}";
        btn.click();

        const detailsOpen = Boolean(document.getElementById('setTicketDetailsModal')?.open);
        const setBoxOpen = Boolean(document.getElementById('setBoxModal')?.open);
        const nameDisplay = document.getElementById('step2GameNameDisplay')?.textContent || '';
        const priceDisplay = document.getElementById('step2PriceBadge')?.textContent || '';
        return { detailsOpen, setBoxOpen, nameDisplay, priceDisplay };
      })()
    `);

    console.log('Scan 2 result:', scan2Result);
    if (!scan2Result.setBoxOpen) {
      throw new Error('FAIL: Set Box modal did NOT open on second scan!');
    }
    if (scan2Result.detailsOpen) {
      throw new Error('FAIL: Ticket details modal opened instead of Set Box modal on second scan!');
    }
    console.log('  ✔ PASS: Second scan directly opened Set in Box screen for the in-stock ticket.');

    await delay(400);
    await client.captureScreenshot('screenshot-scan2-opened-setbox-modal.png');

    console.log('\n--- Step 4: Pick Box #1 (Occupied) on Open Modal -> Trigger Inline Conflict Card ---');
    await client.eval(`
      (function() {
        if (window.state && window.state.slots && window.state.slots[0]) {
          window.state.slots[0].status = 'ACTIVE';
          window.state.slots[0].gameName = '5X Money';
          window.state.slots[0].packNumber = '0670170';
          window.state.slots[0].barcodePrefix = '1417';
          window.state.slots[0].jurisdiction = 'GA';
          window.state.slots[0].currentTicket = 58;
          window.state.slots[0].price = 1;
        }
        const boxInput = document.getElementById('setBoxNumberInput');
        if (boxInput) {
          boxInput.value = '1';
          boxInput.dispatchEvent(new Event('input', { bubbles: true }));
        }
        document.getElementById('btnSetBoxConfirm')?.click();
      })()
    `);
    await delay(300);

    const conflictCardState = await client.eval(`(() => {
      const card = document.getElementById('setBoxConflictCard');
      const legacyDlg = document.getElementById('boxOccupiedConflictModal');
      return {
        setBoxOpen: Boolean(document.getElementById('setBoxModal')?.open),
        inlineCardVisible: Boolean(card && getComputedStyle(card).display !== 'none'),
        legacyModalClosed: !legacyDlg?.open
      };
    })()`);
    if (!conflictCardState.setBoxOpen || !conflictCardState.inlineCardVisible || !conflictCardState.legacyModalClosed) {
      throw new Error('FAIL: Inline conflict card did not open inside Set Box modal for occupied Box #1: ' + JSON.stringify(conflictCardState));
    }
    console.log('  ✔ PASS: Box #1 conflict detected, inline conflict card rendered inside #setBoxModal (legacy dialog stayed closed).');

    const cardGeom = await client.eval(`
      (function() {
        const btnSold = document.getElementById('optConflictSoldOut');
        const btnReturn = document.getElementById('optConflictReturned');
        const btnChange = document.getElementById('optConflictChangeBox');
        const soldRect = btnSold.getBoundingClientRect();
        const returnRect = btnReturn.getBoundingClientRect();
        const changeRect = btnChange.getBoundingClientRect();
        const soldStyles = window.getComputedStyle(btnSold);
        return {
          soldWidth: soldRect.width,
          soldHeight: soldRect.height,
          soldWhiteSpace: soldStyles.whiteSpace,
          returnWidth: returnRect.width,
          returnHeight: returnRect.height,
          changeWidth: changeRect.width,
          changeHeight: changeRect.height
        };
      })()
    `);

    console.log('Conflict option card geometry & styles:', cardGeom);
    if (cardGeom.soldWhiteSpace === 'nowrap') {
      throw new Error('FAIL: Option card still has white-space: nowrap! Text will be truncated.');
    }
    if (cardGeom.soldHeight <= 0 || cardGeom.returnHeight <= 0 || cardGeom.changeHeight <= 0) {
      throw new Error('FAIL: One or more conflict option cards failed geometry check.');
    }
    console.log('  ✔ PASS: Choice cards have white-space: normal, full layout, and proper card height.');

    await client.captureScreenshot('screenshot-box-conflict-ui-fixed.png');

    console.log('\n--- Step 5: Pick Another Empty Box ("#optConflictChangeBox") & Verify Both Boxes Active ---');
    const moveResult = await client.eval(`
      (async function() {
        document.getElementById('optConflictChangeBox')?.click();
        await new Promise(r => setTimeout(r, 150));
        const pill = document.querySelector('#setBoxEmptyBoxesPills .empty-box-pill');
        const pickedBox = Number(pill?.dataset?.box || 2);
        pill?.click();
        await new Promise(r => setTimeout(r, 150));
        document.getElementById('btnSetBoxConfirm')?.click();
        await new Promise(r => setTimeout(r, 250));
        document.getElementById('btnSetBoxSuccessDone')?.click();
        await new Promise(r => setTimeout(r, 150));

        const slot1After = (window.state?.slots || []).find(s => Number(s.boxNumber) === 1);
        const newSlot = (window.state?.slots || []).find(s => Number(s.boxNumber) === pickedBox);
        const inStockRemaining = (window.state?.inStockInventory || []).filter(p => p.gameName?.includes('Diamond Cash 500'));

        return {
          pickedBox,
          box1Game: slot1After?.gameName,
          box1Pack: slot1After?.packNumber,
          box1Status: slot1After?.status,
          newBoxGame: newSlot?.gameName,
          newBoxStatus: newSlot?.status,
          inStockCount: inStockRemaining.length
        };
      })()
    `);

    console.log('Empty-box selection result:', moveResult);
    if (!moveResult.newBoxGame?.includes('Diamond Cash 500') || moveResult.newBoxStatus !== 'ACTIVE') {
      throw new Error('FAIL: Selected empty box was not activated with Diamond Cash 500! Found: ' + JSON.stringify(moveResult));
    }
    if (moveResult.box1Status !== 'ACTIVE' || !moveResult.box1Game?.includes('5X Money')) {
      throw new Error('FAIL: Original Box #1 book (5X Money) did not remain ACTIVE! Found: ' + JSON.stringify(moveResult));
    }
    if (moveResult.inStockCount !== 0) {
      throw new Error('FAIL: New ticket was not removed from inStockInventory after activation into box!');
    }
    console.log(`  ✔ PASS: Box #1 (5X Money) kept ACTIVE and Diamond Cash 500 activated in Box #${moveResult.pickedBox}!`);

    await delay(300);
    await client.captureScreenshot('screenshot-box-moved-and-activated.png');

    console.log('\n--- Step 6: Test "Mark as Sold Out" Option ("#optConflictSoldOut") on Conflicting Box #1 ---');
    const randPack3 = Math.floor(100000 + Math.random() * 900000);
    const thirdBarcode = `9977-${randPack3}-0-019 (000)`;
    const soldOutTest = await client.eval(`
      (async function() {
        const inp = document.getElementById('barcodeInput');
        const btn = document.getElementById('barcodeEnterBtn');
        inp.value = "${thirdBarcode}";
        btn.click();
        await new Promise(r => setTimeout(r, 200));
        const dOpen1 = Boolean(document.getElementById('setTicketDetailsModal')?.open);

        const nameInput = document.getElementById('setBoxGameNameInput');
        if (nameInput) {
          nameInput.value = 'Lotto Super 7';
          nameInput.dispatchEvent(new Event('input', { bubbles: true }));
        }
        const pill5 = document.querySelector('.set-box-price-pill[data-price="5"]');
        if (pill5) pill5.click();
        document.getElementById('btnTicketDetailsNext')?.click();
        await new Promise(r => setTimeout(r, 250));
        const dOpenAfterNext = Boolean(document.getElementById('setTicketDetailsModal')?.open);

        inp.value = "${thirdBarcode}";
        btn.click();
        await new Promise(r => setTimeout(r, 250));
        const setBoxOpen2 = Boolean(document.getElementById('setBoxModal')?.open);

        const boxInput = document.getElementById('setBoxNumberInput');
        if (boxInput) {
          boxInput.value = '1';
          boxInput.dispatchEvent(new Event('input', { bubbles: true }));
        }
        await new Promise(r => setTimeout(r, 200));

        const conflictDisp = document.getElementById('setBoxConflictCard')?.style.display || '';
        document.getElementById('optConflictSoldOut')?.click();
        await new Promise(r => setTimeout(r, 200));
        const btnTextBeforeConfirm = document.getElementById('btnSetBoxConfirm')?.textContent?.trim() || '';
        document.getElementById('btnSetBoxConfirm')?.click();
        await new Promise(r => setTimeout(r, 250));
        document.getElementById('btnSetBoxSuccessDone')?.click();
        await new Promise(r => setTimeout(r, 150));

        const slot1Final = (window.state?.slots || []).find(s => Number(s.boxNumber) === 1);
        const soldOutRecords = (window.state?.soldOutThisShift || []).filter(so => so.gameName?.includes('5X Money') && String(so.boxNumber) === '1');

        return {
          diag: { dOpen1, dOpenAfterNext, setBoxOpen2, conflictDisp, btnTextBeforeConfirm, toast: document.querySelector('#toastContainer')?.innerText || '' },
          box1FinalGame: slot1Final?.gameName,
          box1FinalStatus: slot1Final?.status,
          hasSoldOutRecord: soldOutRecords.length > 0,
          soldOutRecord: soldOutRecords[0]
        };
      })()
    `);

    console.log('Mark as Sold Out test result:', soldOutTest);
    if (!soldOutTest.box1FinalGame?.includes('Lotto Super 7')) {
      throw new Error('FAIL: Box #1 was not activated with Lotto Super 7! Found: ' + soldOutTest.box1FinalGame);
    }
    if (!soldOutTest.hasSoldOutRecord) {
      throw new Error('FAIL: 5X Money was not recorded in state.soldOutThisShift after choosing Sold Out!');
    }
    console.log('  ✔ PASS: Previous Box #1 book (5X Money) marked Sold Out cleanly, and Box #1 activated with Lotto Super 7!');

    await delay(400);
    await client.captureScreenshot('screenshot-box-soldout-and-activated.png');

    console.log('\n================================================================');
    console.log(' ALL TESTS PASSED SUCCESSFULLY! (6/6 ASSERTIONS VERIFIED)');
    console.log('================================================================\n');

  } finally {
    try { client?.ws?.close(); } catch (_) {}
    try { chromeProc?.kill('SIGKILL'); } catch (_) {}
    try { vite?.kill('SIGKILL'); } catch (_) {}
    try { backend?.kill('SIGKILL'); } catch (_) {}
    try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch (_) {}
    try { fs.rmSync(tempDataDir, { recursive: true, force: true }); } catch (_) {}
  }
}

main().catch(err => {
  console.error('\n❌ TEST RUN FAILED:', err);
  process.exit(1);
});
