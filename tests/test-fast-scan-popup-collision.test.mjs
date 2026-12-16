// ============================================================================
// FAST CONTINUOUS BARCODE SCANNING WHILE POPUPS ARE OPEN — STEP 3 VERIFICATION
// Tests realistic USB/HID scanner bursts (12–20 ms/char + Enter via Chrome CDP)
// against an isolated server + Vite + real /signin POS session (temp DATA_DIR,
// free ports only, never 3001/5173, never server_data, no ?bypass_login=1).
//
// Run modes:
//   node tests/test-fast-scan-popup-collision.test.mjs --repro   (logs failures without failing exit)
//   node tests/test-fast-scan-popup-collision.test.mjs           (strict verification; exits 1 on any failure)
// ============================================================================

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const REAL_SERVER_DATA = path.resolve(REPO_ROOT, 'server_data');
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const REPRO_MODE = process.argv.includes('--repro');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lotto-fast-scan-data-'));
const chromeProfileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lotto-fast-scan-chrome-'));
if (path.resolve(tempDataDir).toLowerCase().startsWith(REAL_SERVER_DATA.toLowerCase())) {
  throw new Error('SAFETY ABORT: DATA_DIR points into real server_data!');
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

async function waitForHttp(url, timeoutMs = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok || res.status < 500) return true;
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

  async function dispatchKey(ch) {
    const code = ch.charCodeAt(0);
    const vk = code >= 97 && code <= 122 ? code - 32 : (ch === '-' ? 189 : (ch === ' ' ? 32 : code));
    const keyCodeName = (ch >= '0' && ch <= '9')
      ? `Digit${ch}`
      : ((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z')
        ? `Key${ch.toUpperCase()}`
        : (ch === '-' ? 'Minus' : (ch === ' ' ? 'Space' : undefined)));
    await send('Input.dispatchKeyEvent', {
      type: 'keyDown',
      key: ch,
      code: keyCodeName,
      text: ch,
      unmodifiedText: ch,
      windowsVirtualKeyCode: vk
    });
    await send('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: ch,
      code: keyCodeName,
      windowsVirtualKeyCode: vk
    });
  }

  async function dispatchEnter() {
    await send('Input.dispatchKeyEvent', {
      type: 'keyDown',
      key: 'Enter',
      code: 'Enter',
      text: '\r',
      unmodifiedText: '\r',
      windowsVirtualKeyCode: 13
    });
    await send('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: 'Enter',
      code: 'Enter',
      windowsVirtualKeyCode: 13
    });
  }

  async function scanBurst(barcode, { charDelayMs = 14, sendEnter = true } = {}) {
    for (const ch of barcode) {
      await dispatchKey(ch);
      if (charDelayMs > 0) await sleep(charDelayMs);
    }
    if (sendEnter) {
      await dispatchEnter();
    }
  }

  async function manualType(text, { charDelayMs = 95, sendEnter = false } = {}) {
    for (const ch of text) {
      await dispatchKey(ch);
      await sleep(charDelayMs);
    }
    if (sendEnter) await dispatchEnter();
  }

  return { ws, send, evalJs, scanBurst, manualType, dispatchEnter };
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

const GA_BARCODES_12 = [
  '14170100011000', // 1: #1417 5X MONEY $1/300 -> pack 0100011
  '14100100022000', // 2: #1410 JR JUMBO $1/300 -> pack 0100022
  '13220100033000', // 3: #1322 LOTERIA $2/150 -> pack 0100033
  '18910100044000', // 4: #1891 HIT 100 $2/150 -> pack 0100044
  '18530100055000', // 5: #1853 SPICY HOT CASH $2/150 -> pack 0100055
  '18830100066000', // 6: #1883 JACKPOTS $2/150 -> pack 0100066
  '14180100077000', // 7: #1418 10X MONEY $2/150 -> pack 0100077
  '14110100088000', // 8: #1411 JUMBO BUCKS $2/150 -> pack 0100088
  '18980100099000', // 9: #1898 CROSS WORD $3/100 -> pack 0100099
  '18740100101000', // 10: #1874 2026 HAPPY NEW $3/100 -> pack 0100101
  '18990100112000', // 11: #1899 LUCKY 7S $5/60 -> pack 0100112
  '19050100123000'  // 12: #1905 25X TRA $5/60 -> pack 0100123
];

const SC_BARCODES_12 = [
  '1705-210001-3-001',                      // 1: dashed #1705
  '16842100020259',                         // 2: continuous #1684 (#025)
  '1714-210003-2-002',                      // 3: dashed #1714
  '16892100040281',                         // 4: continuous #1689 (#028)
  '1688-210005-0-003',                      // 5: dashed #1688
  '16762100060450',                         // 6: continuous #1676 (#045)
  '1677-210007-4-004',                      // 7: dashed #1677
  '17022100080555',                         // 8: continuous #1702 (#055)
  '1646-210009-2-005',                      // 9: dashed #1646
  '16702100101200',                         // 10: continuous #1670 (#120)
  '1705 - 210012 - 7 - 045 (105) --- 0001', // 11: >36-char formatted SC
  '17082100130555'                          // 12: continuous #1708 (#055)
];

const findings = [];
let totalChecks = 0;
function recordCheck(cond, label, actualInfo = '') {
  totalChecks++;
  if (cond) {
    console.log(`  PASS: ${label}`);
  } else {
    const detail = actualInfo ? `${label} -> ${actualInfo}` : label;
    findings.push(detail);
    console.error(`  FAIL: ${detail}`);
  }
}

async function installToastObserver(evalJs) {
  await evalJs(`(() => {
    window.__scanObs = { toasts: [] };
    const obs = new MutationObserver((muts) => {
      for (const m of muts) {
        for (const n of m.addedNodes) {
          if (n.nodeType === 1 && ((n.className && String(n.className).includes('toast')) || n.getAttribute?.('role') === 'alert')) {
            window.__scanObs.toasts.push({ t: Date.now(), msg: n.textContent?.trim() || '' });
          }
        }
      }
    });
    obs.observe(document.body, { childList: true, subtree: true });
  })()`);
}

async function runSuite() {
  const apiPort = await getFreePort();
  const vitePort = await getFreePort();
  const API_URL = `http://127.0.0.1:${apiPort}`;
  const BASE_URL = `http://127.0.0.1:${vitePort}`;

  const gaPass = 'GaFastScan#123';
  const scPass = 'ScFastScan#123';

  const adminState = {
    admins: [{
      id: 'adm_fast_scan',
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
        storeId: 'store_ga_fast_scan',
        storeName: 'GA FAST SCAN TEST',
        ownerName: 'GA Owner',
        ownerUsername: 'ga_fast_owner',
        ownerEmail: 'ga_fast@example.com',
        retailerNumber: 'GA-770011',
        address: '100 Test Rd, Atlanta, GA 30301',
        phone: '(404) 555-0199',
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
        storeId: 'store_sc_fast_scan',
        storeName: 'SC FAST SCAN TEST',
        ownerName: 'SC Owner',
        ownerUsername: 'sc_fast_owner',
        ownerEmail: 'sc_fast@example.com',
        retailerNumber: 'SC-770022',
        address: '100 Test Rd, Columbia, SC 29201',
        phone: '(803) 555-0199',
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
        id: 'usr_ga_fast_owner',
        storeId: 'store_ga_fast_scan',
        username: 'ga_fast_owner',
        email: 'ga_fast@example.com',
        normalizedEmail: 'ga_fast@example.com',
        fullName: 'GA Owner',
        role: 'Owner',
        isStoreOwner: true,
        accountStatus: 'APPROVED',
        isActive: true,
        passwordHash: makePbkdf2Hash(gaPass)
      },
      {
        id: 'usr_sc_fast_owner',
        storeId: 'store_sc_fast_scan',
        username: 'sc_fast_owner',
        email: 'sc_fast@example.com',
        normalizedEmail: 'sc_fast@example.com',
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
    storeAddress: `100 Test Rd, ${jur}`,
    retailerNumber: jur === 'SC' ? 'SC-770022' : 'GA-770011',
    totalSlots: 65,
    lotteryJurisdiction: jur,
    lotteryState: jur,
    shiftNumber: 1,
    shiftStatus: 'IN_PROGRESS',
    shiftStartedAt: new Date().toISOString(),
    cashierName: `${jur} Owner`,
    settings: { storeName: name, cashierName: `${jur} Owner`, reportEmail: email },
    slots: makeEmptySlots(65),
    inStockInventory: [],
    shiftHistory: [],
    dayReports: [],
    partialTakeOuts: [],
    soldOutThisShift: [],
    customGames: [],
    scPackCorrections: {},
    serverRevision: 1
  });

  fs.writeFileSync(path.join(tempDataDir, 'admin_state.json'), JSON.stringify(adminState, null, 2));
  fs.writeFileSync(path.join(tempDataDir, 'pos_state_store_ga_fast_scan.json'), JSON.stringify(makeStorePos('store_ga_fast_scan', 'GA', 'GA FAST SCAN TEST', 'ga_fast@example.com'), null, 2));
  fs.writeFileSync(path.join(tempDataDir, 'pos_state_store_sc_fast_scan.json'), JSON.stringify(makeStorePos('store_sc_fast_scan', 'SC', 'SC FAST SCAN TEST', 'sc_fast@example.com'), null, 2));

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
    // PHASE 1: GA STORE FAST SCANNING & POPUP COLLISION PROTECTION
    // =========================================================================
    console.log('\n=== PHASE 1: GA STORE FAST SCANNING ===');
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
    await signInStore(ga.evalJs, 'ga_fast_owner', gaPass, 'GA');
    await installToastObserver(ga.evalJs);

    // 1A: 12 back-to-back GA scans (14ms/char + Enter, 100ms gap)
    await ga.evalJs(`document.getElementById('barcodeInput')?.focus()`);
    for (const bc of GA_BARCODES_12) {
      await ga.scanBurst(bc, { charDelayMs: 14, sendEnter: true });
      await sleep(100);
    }
    await sleep(300);

    const ga12Res = await ga.evalJs(`(() => {
      const stock = window.getState?.()?.inStockInventory || [];
      return {
        stockCount: stock.length,
        stockPacksNewestFirst: stock.map(p => p.packNumber),
        tixOpen: Boolean(document.getElementById('setTicketDetailsModal')?.open),
        modalPackNum: document.getElementById('setTicketMetaPackNum')?.textContent?.trim(),
        nameVal: document.getElementById('setBoxGameNameInput')?.value || '',
        barcodeInputVal: document.getElementById('barcodeInput')?.value || ''
      };
    })()`);
    const expectedFirst11Ga = ['0100112', '0100101', '0100099', '0100088', '0100077', '0100066', '0100055', '0100044', '0100033', '0100022', '0100011'];
    recordCheck(
      ga12Res.stockCount === 11 &&
      ga12Res.tixOpen === true &&
      ga12Res.modalPackNum.startsWith('010012') &&
      JSON.stringify(ga12Res.stockPacksNewestFirst) === JSON.stringify(expectedFirst11Ga),
      `GA 12-scan burst saves first 11 packs in exact scan order with 12th (0100123) open`,
      JSON.stringify(ga12Res)
    );
    recordCheck(!/\d{4,}/.test(ga12Res.nameVal), `GA 12-scan: No scanner digits in #setBoxGameNameInput`, ga12Res.nameVal);

    // 1B: Rule 1 — Cashier edits Review modal -> becomes Decision! Next scan held, then replays after Confirm, + Undo check
    await ga.evalJs(`document.getElementById('setBoxGameNameInput')?.focus()`);
    await ga.manualType(' Custom', { charDelayMs: 90, sendEnter: false });
    await sleep(120);
    await ga.scanBurst('14170200011000', { charDelayMs: 14, sendEnter: true }); // new scan arrives AFTER cashier edited name!
    await sleep(250);
    const dirtyRes = await ga.evalJs(`({
      tixOpen: Boolean(document.getElementById('setTicketDetailsModal')?.open),
      modalPack: document.getElementById('setTicketMetaPackNum')?.textContent?.trim(),
      nameVal: document.getElementById('setBoxGameNameInput')?.value || '',
      waiting: document.getElementById('heldScanWaitingBanner')?.textContent || '',
      stockHas12: (window.getState?.()?.inStockInventory || []).some(p => p.packNumber === '0100123')
    })`);
    recordCheck(
      dirtyRes.tixOpen && dirtyRes.modalPack.startsWith('010012') && dirtyRes.nameVal.includes('Custom') && !dirtyRes.stockHas12 && /1 scan waiting/i.test(dirtyRes.waiting),
      `GA Rule 1: Modified Review becomes Decision (never auto-confirms edit, holds next scan "1 scan waiting")`,
      JSON.stringify(dirtyRes)
    );

    // Confirm edited #12 -> saves with 'Custom', then held '14170200011000' opens automatically!
    await ga.evalJs(`document.getElementById('btnTicketDetailsNext')?.click()`);
    await sleep(300);
    const afterDirtyConfirm = await ga.evalJs(`({
      pack12Item: (window.getState?.()?.inStockInventory || []).find(p => p.packNumber === '0100123'),
      replayedOpen: Boolean(document.getElementById('setTicketDetailsModal')?.open),
      replayedPack: document.getElementById('setTicketMetaPackNum')?.textContent?.trim(),
      waitingLeft: document.getElementById('heldScanWaitingBanner')?.textContent || ''
    })`);
    recordCheck(
      Boolean(afterDirtyConfirm.pack12Item?.gameName?.includes('Custom')) &&
      afterDirtyConfirm.replayedOpen &&
      afterDirtyConfirm.replayedPack.startsWith('020001') &&
      !afterDirtyConfirm.waitingLeft,
      `GA Rule 1 replay: Edited pack 0100123 saved with custom name & held scan 0200011 replayed cleanly`,
      JSON.stringify(afterDirtyConfirm)
    );

    // Confirm 0200011 into In-Stock, verify Undo reverses an In-Stock scan cleanly, then scan 0200011 again to open #setBoxModal
    await ga.evalJs(`document.getElementById('btnTicketDetailsNext')?.click()`);
    await sleep(250);
    await ga.evalJs(`document.getElementById('undoActionBtn')?.click()`); // undo adding 0200011
    await sleep(150);
    const afterUndoInStock = await ga.evalJs(`({
      has0200011: (window.getState?.()?.inStockInventory || []).some(p => p.packNumber === '0200011')
    })`);
    recordCheck(afterUndoInStock.has0200011 === false, `GA Undo reverses fast Add to In-Stock scan cleanly`, JSON.stringify(afterUndoInStock));

    // Re-add 0200011 cleanly, wait > 1s, rescan 0200011 to open Decision #setBoxModal
    await sleep(1050);
    await ga.scanBurst('14170200011000', { charDelayMs: 14, sendEnter: true });
    await sleep(200);
    await ga.evalJs(`document.getElementById('btnTicketDetailsNext')?.click()`);
    await sleep(1050);
    await ga.scanBurst('14170200011000', { charDelayMs: 14, sendEnter: true }); // opens #setBoxModal!
    await sleep(220); // let 100ms auto-focus hit #setBoxNumberInput

    // Attach input spy on #setBoxNumberInput, then blast TWO fast ticket scans (14ms/char + Enter) while #setBoxModal is open!
    await ga.evalJs(`(() => {
      window.__boxInputEvents = [];
      const el = document.getElementById('setBoxNumberInput');
      el?.addEventListener('input', () => window.__boxInputEvents.push(el.value));
    })()`);
    await ga.scanBurst('14100200022000', { charDelayMs: 14, sendEnter: true });
    await sleep(90);
    await ga.scanBurst('13220200033000', { charDelayMs: 14, sendEnter: true });
    await sleep(250);

    const duringSetBoxHeld = await ga.evalJs(`({
      setBoxOpen: Boolean(document.getElementById('setBoxModal')?.open),
      setBoxHeaderPack: document.getElementById('step2PackDisplay')?.textContent?.trim(),
      boxInputVal: document.getElementById('setBoxNumberInput')?.value,
      boxInputHistory: window.__boxInputEvents,
      slotsUsed: (window.getState?.()?.slots || []).filter(s => s.status !== 'EMPTY').length,
      waitingText: document.getElementById('heldScanWaitingBanner')?.textContent || ''
    })`);
    recordCheck(
      duringSetBoxHeld.setBoxOpen &&
      (duringSetBoxHeld.setBoxHeaderPack || '').includes('020001') &&
      duringSetBoxHeld.slotsUsed === 0 &&
      duringSetBoxHeld.boxInputHistory.length === 0 &&
      !String(duringSetBoxHeld.boxInputVal).includes('141') &&
      /2 scans waiting/i.test(duringSetBoxHeld.waitingText),
      `GA #setBoxModal Decision: ZERO digits leaked, Enter did NOT submit, "2 scans waiting" queued in order`,
      JSON.stringify(duringSetBoxHeld)
    );

    // Test manual typing + keypad in #setBoxModal: use keypad Clear + '7' + Enter -> puts 0200011 in Box 7 AND auto-drains FIFO!
    await ga.evalJs(`(() => {
      document.querySelector('#setBoxModal .setbox-kp-btn[data-key="clear"]')?.click();
      document.querySelector('#setBoxModal .setbox-kp-btn[data-key="7"]')?.click();
      document.getElementById('btnSetBoxKpEnter')?.click();
    })()`);
    await sleep(400);

    const afterSetBoxConfirm = await ga.evalJs(`({
      box7Pack: (window.getState?.()?.slots || []).find(s => s.boxNumber === 7)?.packNumber,
      has0200022: (window.getState?.()?.inStockInventory || []).some(p => p.packNumber === '0200022'),
      tixOpen: Boolean(document.getElementById('setTicketDetailsModal')?.open),
      modalPackNum: document.getElementById('setTicketMetaPackNum')?.textContent?.trim(),
      waitingText: document.getElementById('heldScanWaitingBanner')?.textContent || ''
    })`);
    recordCheck(
      afterSetBoxConfirm.box7Pack === '0200011' &&
      afterSetBoxConfirm.has0200022 === true &&
      afterSetBoxConfirm.tixOpen === true &&
      afterSetBoxConfirm.modalPackNum.startsWith('020003') &&
      !afterSetBoxConfirm.waitingText,
      `GA Keypad & FIFO replay: 0200011 put in Box 7, held Scan 1 (0200022) saved, held Scan 2 (0200033) opened`,
      JSON.stringify(afterSetBoxConfirm)
    );

    // 1C: Mid-burst focus jump across #setBoxModal's 100ms focus timer!
    await ga.evalJs(`document.getElementById('btnTicketDetailsNext')?.click()`); // confirm 0200033
    await sleep(1050);
    await ga.evalJs(`window.__boxInputEvents = []; document.getElementById('barcodeInput')?.focus();`);
    await ga.scanBurst('13220200033000', { charDelayMs: 12, sendEnter: true }); // opens #setBoxModal -> 100ms timer starts
    await sleep(55);
    await ga.scanBurst('18980200044000', { charDelayMs: 14, sendEnter: true }); // crosses 100ms focus jump mid-burst!
    await sleep(250);
    const midBurstRes = await ga.evalJs(`({
      setBoxOpen: Boolean(document.getElementById('setBoxModal')?.open),
      boxInputVal: document.getElementById('setBoxNumberInput')?.value,
      boxInputHistory: window.__boxInputEvents,
      waitingText: document.getElementById('heldScanWaitingBanner')?.textContent || ''
    })`);
    recordCheck(
      midBurstRes.setBoxOpen && midBurstRes.boxInputHistory.length === 0 && /1 scan waiting/i.test(midBurstRes.waitingText),
      `GA Mid-burst focus jump kept 18980200044000 intact and held without leaking into #setBoxNumberInput`,
      JSON.stringify(midBurstRes)
    );

    // Test BOX LABEL SCAN inside #setBoxModal ('BOX-08' + Enter) -> puts 0200033 in Box 8 & replays 0200044!
    await sleep(150);
    await ga.scanBurst('BOX-08', { charDelayMs: 14, sendEnter: true });
    await sleep(300);
    const boxLabelSetRes = await ga.evalJs(`({
      box8Pack: (window.getState?.()?.slots || []).find(s => s.boxNumber === 8)?.packNumber,
      tixOpen: Boolean(document.getElementById('setTicketDetailsModal')?.open),
      modalPack: document.getElementById('setTicketMetaPackNum')?.textContent?.trim()
    })`);
    recordCheck(
      boxLabelSetRes.box8Pack === '0200033' && boxLabelSetRes.tixOpen && boxLabelSetRes.modalPack.startsWith('020004'),
      `GA Box Label scan ("BOX-08") in #setBoxModal assigns Box 8 & drains held 0200044`,
      JSON.stringify(boxLabelSetRes)
    );
    await ga.evalJs(`document.getElementById('btnTicketDetailsNext')?.click()`);
    await sleep(200);

    // 1D: Slow manual typing ('1','5') into #setBoxNumberInput + user Enter works cleanly
    await ga.evalJs(`window.processScannedBarcode('18980200044000')`);
    await sleep(220);
    await ga.manualType('15', { charDelayMs: 95, sendEnter: true });
    await sleep(250);
    const manualBox15 = await ga.evalJs(`(window.getState?.()?.slots || []).find(s => s.boxNumber === 15)?.packNumber`);
    recordCheck(manualBox15 === '0200044', `GA Manual typing ("15" + real Enter) in #setBoxNumberInput assigns Box 15`, manualBox15);

    // 1E: Rule 2 — #ticketNotInInventoryModal holds scans until user clicks OK
    await ga.evalJs(`document.getElementById('ticketNotInInventoryModal')?.showModal()`);
    await sleep(120);
    await ga.scanBurst('14170200055000', { charDelayMs: 14, sendEnter: true });
    await sleep(200);
    const notInInvHeld = await ga.evalJs(`({
      open: Boolean(document.getElementById('ticketNotInInventoryModal')?.open),
      waiting: document.getElementById('heldScanWaitingBanner')?.textContent || ''
    })`);
    recordCheck(notInInvHeld.open && /1 scan waiting/i.test(notInInvHeld.waiting), `GA Rule 2: #ticketNotInInventoryModal stays open and holds scan`, JSON.stringify(notInInvHeld));
    await ga.evalJs(`document.getElementById('btnConfirmNotInInvOk')?.click()`);
    await sleep(250);
    const afterNotInInvOk = await ga.evalJs(`({
      tixOpen: Boolean(document.getElementById('setTicketDetailsModal')?.open),
      pack: document.getElementById('setTicketMetaPackNum')?.textContent?.trim()
    })`);
    recordCheck(afterNotInInvOk.tixOpen && afterNotInInvOk.pack.startsWith('020005'), `GA Rule 2 replay: closing #ticketNotInInventoryModal replays 0200055`, JSON.stringify(afterNotInInvOk));
    await ga.evalJs(`document.getElementById('btnCancelTicketDetails')?.click()`);
    await sleep(150);

    // 1F: #activationModal Scenario 2 ticket scan fill + no field/Enter leak + BOX-60 box label scan
    await ga.evalJs(`document.getElementById('cardLoadNewPack')?.click()`);
    await sleep(200);
    await ga.evalJs(`document.getElementById('keypadBoxInput')?.focus()`);
    await ga.scanBurst('14100200066000', { charDelayMs: 14, sendEnter: true }); // ticket scan while #keypadBoxInput focused
    await sleep(250);
    const actScanFill = await ga.evalJs(`({
      open: Boolean(document.getElementById('activationModal')?.open),
      keypadVal: document.getElementById('keypadBoxInput')?.value,
      presetPack: document.getElementById('presetPackNumberInput')?.value || '',
      presetStart: document.getElementById('presetStartTicketInput')?.value || '',
      waiting: document.getElementById('heldScanWaitingBanner')?.textContent || '',
      box60Pack: (window.getState?.()?.slots || []).find(s => s.boxNumber === 60)?.packNumber
    })`);
    recordCheck(
      actScanFill.open && /^\d+$/.test(String(actScanFill.keypadVal || '')) &&
      actScanFill.presetPack === '0200066' && actScanFill.presetStart === '0' &&
      !actScanFill.waiting && !actScanFill.box60Pack,
      `GA #activationModal: ticket scan fills #presetPackNumberInput/#presetStartTicketInput cleanly without polluting #keypadBoxInput or submitting on Enter`,
      JSON.stringify(actScanFill)
    );
    await ga.scanBurst('BOX-60', { charDelayMs: 14, sendEnter: true });
    await sleep(250);
    const actAfterBox = await ga.evalJs(`({
      actOpen: Boolean(document.getElementById('activationModal')?.open),
      box60Pack: (window.getState?.()?.slots || []).find(s => s.boxNumber === 60)?.packNumber || ''
    })`);
    recordCheck(
      !actAfterBox.actOpen && actAfterBox.box60Pack === '0200066',
      `GA #activationModal BOX-60 finishes activation into Box 60 with scanned pack 0200066`,
      JSON.stringify(actAfterBox)
    );

    // 1G: Rule 3 — End Shift "Confirm activation" (#setTicketDetailsModal): auto-confirms when box & opening set, holds when missing box/open
    await ga.evalJs(`document.getElementById('mainShiftActionBtn')?.click()`); // enter SCANNING_END_SHIFT
    await sleep(1050);
    await ga.scanBurst('14100200022000', { charDelayMs: 14, sendEnter: true }); // stage 0200022 from In-Stock into Box 20 during End Shift
    await sleep(220);
    await ga.scanBurst('BOX-20', { charDelayMs: 14, sendEnter: true });
    await sleep(250);
    await ga.evalJs(`(() => {
      document.getElementById('btnSetBoxSuccessDone')?.click();
      document.querySelector('.btn-card-activate[data-box="20"]')?.click();
    })()`);
    await sleep(200);
    const esActShown = await ga.evalJs(`({
      open: Boolean(document.getElementById('setTicketDetailsModal')?.open),
      btnText: document.getElementById('btnTicketDetailsNext')?.textContent?.trim(),
      boxText: document.getElementById('setTicketActivationBoxDisplay')?.textContent?.trim(),
      openText: document.getElementById('setTicketActivationOpenDisplay')?.textContent?.trim()
    })`);
    await ga.scanBurst('14170200011012', { charDelayMs: 14, sendEnter: true }); // safe auto-confirm -> activates Box 20 & verifies Box 7 #012
    await sleep(250);
    const afterEsAuto = await ga.evalJs(`({
      box20NeedsAct: (window.getState?.()?.slots || []).find(s => s.boxNumber === 20)?.needsActivation,
      box20Verified: (window.getState?.()?.slots || []).find(s => s.boxNumber === 20)?.scannedInEndShift,
      box7Curr: (window.getState?.()?.slots || []).find(s => s.boxNumber === 7)?.currentTicket,
      box7Verified: (window.getState?.()?.slots || []).find(s => s.boxNumber === 7)?.scannedInEndShift
    })`);
    recordCheck(
      esActShown.open && /Confirm activation/i.test(esActShown.btnText || '') && /#20/.test(esActShown.boxText || '') && /#\d{3}/.test(esActShown.openText || '') &&
      afterEsAuto.box20NeedsAct === false && afterEsAuto.box20Verified === true && afterEsAuto.box7Curr === 12 && afterEsAuto.box7Verified === true,
      `GA Rule 3: End Shift "Confirm activation" with set Box #20 & opening #000 shown auto-confirms on next scan & verifies Box 7 (#012)`,
      JSON.stringify({ esActShown, afterEsAuto })
    );

    ga.ws.close();
    chromeGa.kill();
    chromeGa = null;

    // =========================================================================
    // PHASE 2: SC STORE FAST SCANNING (Dashed, Continuous, >36c, Choice, Unknown, Dup 1s, Incomplete)
    // =========================================================================
    console.log('\n=== PHASE 2: SC STORE FAST SCANNING ===');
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
    await signInStore(sc.evalJs, 'sc_fast_owner', scPass, 'SC');
    await installToastObserver(sc.evalJs);

    // 2A: 12 back-to-back SC scans (dashed + continuous + >36 chars formatted)
    await sc.evalJs(`document.getElementById('barcodeInput')?.focus()`);
    for (const bc of SC_BARCODES_12) {
      await sc.scanBurst(bc, { charDelayMs: 14, sendEnter: true });
      await sleep(100);
    }
    await sleep(300);

    const sc12Res = await sc.evalJs(`(() => {
      const stock = window.getState?.()?.inStockInventory || [];
      return {
        stockCount: stock.length,
        stockPacksNewestFirst: stock.map(p => p.packNumber),
        tixOpen: Boolean(document.getElementById('setTicketDetailsModal')?.open),
        modalPack: document.getElementById('setTicketMetaPackNum')?.textContent?.trim() || '',
        nameVal: document.getElementById('setBoxGameNameInput')?.value || ''
      };
    })()`);
    const expectedFirst11Sc = ['210012', '210010', '210009', '210008', '210007', '210006', '210005', '210004', '210003', '210002', '210001'];
    recordCheck(
      sc12Res.stockCount === 11 &&
      sc12Res.tixOpen &&
      sc12Res.modalPack.startsWith('210013') &&
      JSON.stringify(sc12Res.stockPacksNewestFirst) === JSON.stringify(expectedFirst11Sc),
      `SC 12-scan burst (dashed + continuous + >36-char formatted) saves first 11 6-digit SC packs in order & leaves 12th open`,
      JSON.stringify(sc12Res)
    );
    recordCheck(!/\d{4,}/.test(sc12Res.nameVal), `SC 12-scan: No scanner digits in #setBoxGameNameInput`, sc12Res.nameVal);
    await sc.evalJs(`document.getElementById('btnCancelTicketDetails')?.click()`);
    await sleep(150);

    // 2B: Unknown SC Game Decision popup -> fast scan does NOT leak digits into #setBoxGameNameInput, holds scan, replays after manual fill
    await sc.evalJs(`window.__scanObs.toasts = []`);
    await sc.scanBurst('1799-210099-0-000', { charDelayMs: 14, sendEnter: true });
    await sleep(220); // lets 100ms focus hit #setBoxGameNameInput!
    await sc.scanBurst('17052100110450', { charDelayMs: 14, sendEnter: true });
    await sleep(250);
    const scUnknownAfterScan = await sc.evalJs(`({
      tixOpen: Boolean(document.getElementById('setTicketDetailsModal')?.open),
      gameNum: document.getElementById('setTicketMetaGameNum')?.textContent?.trim(),
      nameVal: document.getElementById('setBoxGameNameInput')?.value || '',
      waiting: document.getElementById('heldScanWaitingBanner')?.textContent || ''
    })`);
    recordCheck(
      scUnknownAfterScan.tixOpen &&
      scUnknownAfterScan.gameNum === '1799' &&
      scUnknownAfterScan.nameVal === '' &&
      /1 scan waiting/i.test(scUnknownAfterScan.waiting),
      `SC Unknown Game Decision: ZERO digits typed into #setBoxGameNameInput, popup stays on 1799, "1 scan waiting" shown`,
      JSON.stringify(scUnknownAfterScan)
    );

    // Cashier types game name manually, picks $5, enters 60 tickets, clicks Add to In-Stock -> held 210011 replays!
    await sc.evalJs(`document.getElementById('setBoxGameNameInput')?.focus()`);
    await sc.manualType('Palmetto Fast', { charDelayMs: 85, sendEnter: false });
    await sc.evalJs(`(() => {
      document.querySelector('.set-box-price-pill[data-price="5"]')?.click();
      const tix = document.getElementById('setBoxPackTicketsInput');
      if (tix) { tix.value = '60'; tix.dispatchEvent(new Event('input', { bubbles: true })); }
      document.getElementById('btnTicketDetailsNext')?.click();
    })()`);
    await sleep(300);
    const scUnknownResolved = await sc.evalJs(`({
      custom1799: (window.getState?.()?.customGames || []).find(g => g.barcodePrefix === '1799'),
      tixOpen: Boolean(document.getElementById('setTicketDetailsModal')?.open),
      replayedPack: document.getElementById('setTicketMetaPackNum')?.textContent?.trim() || ''
    })`);
    recordCheck(
      scUnknownResolved.custom1799?.name === 'Palmetto Fast' &&
      scUnknownResolved.tixOpen &&
      scUnknownResolved.replayedPack.startsWith('210011'),
      `SC Unknown Game manual save persists custom game & automatically replays held 210011`,
      JSON.stringify(scUnknownResolved)
    );
    await sc.evalJs(`document.getElementById('btnCancelTicketDetails')?.click()`);
    await sleep(150);

    // 2C: SC Ambiguity Choice Modal Decision -> holds next scan until user clicks candidate ticket button
    await sc.scanBurst('17050029211015', { charDelayMs: 14, sendEnter: true }); // ambiguous #015 / #101
    await sleep(200);
    await sc.scanBurst('16892100770281', { charDelayMs: 14, sendEnter: true });
    await sleep(200);
    const scChoiceHeld = await sc.evalJs(`({
      choiceOpen: Boolean(document.getElementById('scTicketChoiceModal')?.open),
      waiting: document.getElementById('heldScanWaitingBanner')?.textContent || ''
    })`);
    recordCheck(
      scChoiceHeld.choiceOpen && /1 scan waiting/i.test(scChoiceHeld.waiting),
      `SC Ambiguity Decision (#scTicketChoiceModal) holds next scan with "1 scan waiting"`,
      JSON.stringify(scChoiceHeld)
    );
    await sc.evalJs(`document.querySelector('#scTicketChoiceButtons button[data-sc-ticket-choice="015"]')?.click()`);
    await sleep(300);
    const scChoiceReplayed = await sc.evalJs(`({
      stockHas002921: (window.getState?.()?.inStockInventory || []).some(p => p.packNumber === '002921'),
      tixOpen: Boolean(document.getElementById('setTicketDetailsModal')?.open),
      modalPack: document.getElementById('setTicketMetaPackNum')?.textContent?.trim() || ''
    })`);
    recordCheck(
      scChoiceReplayed.stockHas002921 && scChoiceReplayed.tixOpen && scChoiceReplayed.modalPack.startsWith('210077'),
      `SC Ambiguity choice replays queued 210077 cleanly after saving 002921`,
      JSON.stringify(scChoiceReplayed)
    );
    await sc.evalJs(`document.getElementById('btnCancelTicketDetails')?.click()`);
    await sleep(200);

    // 2D: Incomplete half-barcode (without Enter AND with Enter) -> "Scan again", nothing saved
    await sc.evalJs(`window.__scanObs.toasts = []; window.__scStockLenBefore = (window.getState?.()?.inStockInventory || []).length;`);
    await sc.scanBurst('1705210', { charDelayMs: 14, sendEnter: false });
    await sleep(620);
    const halfIdleRes = await sc.evalJs(`({
      tixOpen: Boolean(document.getElementById('setTicketDetailsModal')?.open),
      stockLenAfter: (window.getState?.()?.inStockInventory || []).length,
      stockLenBefore: window.__scStockLenBefore,
      barcodeInputVal: document.getElementById('barcodeInput')?.value || '',
      toasts: window.__scanObs.toasts.map(t => t.msg)
    })`);
    recordCheck(
      !halfIdleRes.tixOpen &&
      halfIdleRes.stockLenAfter === halfIdleRes.stockLenBefore &&
      halfIdleRes.barcodeInputVal === '' &&
      halfIdleRes.toasts.some(m => /scan again/i.test(m)),
      `Incomplete terminator-less half barcode shows "Scan again", clears buffer, and stores nothing`,
      JSON.stringify(halfIdleRes)
    );

    // 2E: Global 1-second duplicate suppression (Review popup + Active dispenser sale!)
    await sc.evalJs(`window.__scanObs.toasts = []`);
    await sleep(1100);
    await sc.scanBurst('17052100880450', { charDelayMs: 14, sendEnter: true });
    await sleep(300); // < 1 second
    await sc.scanBurst('17052100880450', { charDelayMs: 14, sendEnter: true });
    await sleep(250);
    const dupReviewRes = await sc.evalJs(`({
      tixOpen: Boolean(document.getElementById('setTicketDetailsModal')?.open),
      modalPack: document.getElementById('setTicketMetaPackNum')?.textContent?.trim() || '',
      stockHas88: (window.getState?.()?.inStockInventory || []).some(p => p.packNumber === '210088'),
      alreadyOpenToasts: window.__scanObs.toasts.filter(t => /already open/i.test(t.msg)).length
    })`);
    recordCheck(
      dupReviewRes.tixOpen && dupReviewRes.modalPack.startsWith('210088') && !dupReviewRes.stockHas88 && dupReviewRes.alreadyOpenToasts === 0,
      `SC Global 1s duplicate guard ignores bounce repeat on open Review popup`,
      JSON.stringify(dupReviewRes)
    );

    // Put 210088 into Box 3, activate it, enter End Shift, then scan ticket #010 TWICE within 250ms -> counts only once (curr=10), and Undo reverses it!
    await sc.evalJs(`document.getElementById('btnTicketDetailsNext')?.click()`);
    await sleep(1050);
    await sc.scanBurst('1705-210088-4-000', { charDelayMs: 14, sendEnter: true }); // puts into Box #3 via Set Box
    await sleep(220);
    await sc.scanBurst('BOX-03', { charDelayMs: 14, sendEnter: true });
    await sleep(250);
    await sc.evalJs(`(() => {
      document.getElementById('btnSetBoxSuccessDone')?.click();
      document.querySelector('.btn-card-activate[data-box="3"]')?.click();
      document.getElementById('mainShiftActionBtn')?.click();
      window.__scanObs.toasts = [];
    })()`);
    await sleep(250);
    await sc.scanBurst('1705-210088-4-010', { charDelayMs: 14, sendEnter: true });
    await sleep(220);
    await sc.scanBurst('1705-210088-4-010', { charDelayMs: 14, sendEnter: true }); // < 1s duplicate
    await sleep(250);
    const activeSaleAfterDup = await sc.evalJs(`(() => {
      const s3 = (window.getState?.()?.slots || []).find(s => s.boxNumber === 3);
      return {
        pack: s3?.packNumber,
        curr: s3?.currentTicket,
        sold: s3?.ticketsSold,
        verified: s3?.scannedInEndShift,
        lastAction: window.getState?.()?.lastScanData?.action || '',
        alreadyVerifiedMsgs: window.__scanObs.toasts.filter(t => /already verified/i.test(t.msg)).length
      };
    })()`);
    recordCheck(
      activeSaleAfterDup.pack === '210088' &&
      activeSaleAfterDup.curr === 10 &&
      activeSaleAfterDup.verified === true &&
      activeSaleAfterDup.lastAction === 'VERIFIED' &&
      activeSaleAfterDup.alreadyVerifiedMsgs === 0,
      `SC Box #3 scan: same barcode twice within 1s counts once and suppresses bounce repeat (curr=10, verified=true)`,
      JSON.stringify(activeSaleAfterDup)
    );
    await sc.evalJs(`document.getElementById('undoActionBtn')?.click()`);
    await sleep(150);
    const afterUndoSale = await sc.evalJs(`(window.getState?.()?.slots || []).find(s => s.boxNumber === 3)?.currentTicket`);
    recordCheck(afterUndoSale === 0, `SC Undo reverses ticket #010 scan cleanly (curr=${afterUndoSale})`);

    // Cancel any leftover modal, close
    sc.ws.close();
    chromeSc.kill();
    chromeSc = null;

    console.log('\n================================================================');
    console.log(`SUMMARY: ${totalChecks - findings.length}/${totalChecks} passed, ${findings.length} failed.`);
    if (findings.length) {
      findings.forEach((f, i) => console.error(`  ${i + 1}. ${f}`));
      if (!REPRO_MODE) process.exitCode = 1;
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

runSuite().catch((err) => {
  console.error('Fatal test error:', err);
  process.exit(1);
});
