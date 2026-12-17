import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs, { mkdtempSync, rmSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  SCEL_GAMES,
  SC_PACK_REFERENCES,
  applyScPackCorrectionToParsedBarcode,
  computeScCheckDigit,
  extractScPackIdentityParts,
  findScelGame,
  lookupScPackReference,
  matchSouthCarolinaPack,
  parseSouthCarolinaLotteryBarcode,
  upsertScPackCorrection
} from '../src/scel.js';
import {
  matchStoreLotteryPack,
  parseStoreLotteryBarcode,
  resolveStoreLotteryEngine
} from '../src/lotteryEngine.js';
import { calculateSlotSoldTickets, getCleanEmptyState, saveStoresList } from '../src/data.js';

const storageMap = new Map();
if (typeof globalThis.localStorage === 'undefined') {
  globalThis.localStorage = {
    getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
    setItem: (k, v) => storageMap.set(k, String(v)),
    removeItem: (k) => storageMap.delete(k),
    clear: () => storageMap.clear()
  };
}
if (typeof globalThis.window === 'undefined') {
  globalThis.window = { localStorage: globalThis.localStorage };
}

const ANISH_STORE = { id: 'store_anish', name: 'ANISH STORE', totalBoxes: 65, lotteryJurisdiction: 'SC' };
const AMIGO_STORE = { id: 'store_amigo', name: 'AMIGO FOOD MART', totalBoxes: 65, lotteryJurisdiction: 'GA' };
const UNKNOWN_STORE = { id: 'store_unknown', name: 'UNCONFIGURED MART', totalBoxes: 40 };
const STORES = [ANISH_STORE, AMIGO_STORE, UNKNOWN_STORE];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let passed = 0;

function test(name, fn) {
  storageMap.clear();
  saveStoresList(STORES);
  fn();
  passed++;
  console.log(`  ✓ PASS: ${name}`);
}

function scanInStore(rawBarcode, stateObj, storeId = 'store_anish') {
  const stores = STORES;
  const eng = resolveStoreLotteryEngine({ storeId, storesList: stores });
  const parsed = parseStoreLotteryBarcode(rawBarcode, stateObj?.customGames || [], eng.jurisdiction, storeId, stores);
  if (!eng.ok || eng.jurisdiction !== 'SC') return parsed;
  return applyScPackCorrectionToParsedBarcode(parsed, stateObj, {
    storeId,
    jurisdiction: 'SC',
    storesList: stores,
    rawBarcode,
    customGames: stateObj?.customGames || []
  });
}

console.log('=== SC RECOGNITION & VERIFIED REFERENCE REGRESSION SUITE ===');
console.log('--- Part A: Reference Dataset, Sample Tickets, Precedence & Format Verification ---');

test('1. Friend report reference (1684 / 370909) stores only the 5 agreed fields and keeps packCost separate from price', () => {
  const ref = SC_PACK_REFERENCES.find(r => r.gameNumber === '1684' && r.packNumber === '370909');
  assert.ok(ref, '1684-370909 reference record must exist');
  assert.deepStrictEqual(
    {
      gameNumber: ref.gameNumber,
      packNumber: ref.packNumber,
      gameName: ref.gameName,
      packSize: ref.packSize,
      packCost: ref.packCost
    },
    {
      gameNumber: '1684',
      packNumber: '370909',
      gameName: 'HIT $500',
      packSize: 30,
      packCost: 300
    }
  );
  // Ensure forbidden financial fields (commission, netAmount) are never stored
  const keys = Object.keys(ref).map(k => k.toLowerCase());
  assert.ok(!keys.some(k => k.includes('commission') || k.includes('net')), 'No commission or net amount fields permitted');

  const st = getCleanEmptyState({ storeId: 'store_anish', lotteryJurisdiction: 'SC' });
  const res = scanInStore('1684-370909-1-000(029)', st, 'store_anish');
  assert.strictEqual(res.isValid, true);
  assert.strictEqual(res.gameNumber, '1684');
  assert.strictEqual(res.packNumber, '370909');
  assert.strictEqual(res.gameName, 'HIT $500');
  assert.strictEqual(res.packSize, 30);
  assert.strictEqual(res.price, 10, 'Individual selling price must remain $10, never pack cost $300');
  assert.strictEqual(res.packCost, 300, 'Verified report packCost preserved separately');
  assert.strictEqual(res.hasVerifiedScPackReference, true);

  // Sales calculation check: packCost must never enter calculateSlotSoldTickets or sales amount
  const slot = {
    boxNumber: 3,
    status: 'ACTIVE',
    jurisdiction: 'SC',
    gameNumber: '1684',
    packNumber: '370909',
    price: res.price,
    packSize: res.packSize,
    packCost: res.packCost,
    startTicket: 0,
    currentTicket: 2
  };
  const sold = calculateSlotSoldTickets(slot);
  assert.strictEqual(sold, 2);
  assert.strictEqual(sold * slot.price, 20);
});

test('2. Different pack with same game number (1684) cannot accidentally receive 1684-370909 reference', () => {
  const st = getCleanEmptyState({ storeId: 'store_anish', lotteryJurisdiction: 'SC' });
  const otherRef = lookupScPackReference({
    storeId: 'store_anish',
    jurisdiction: 'SC',
    storesList: STORES,
    gameNumber: '1684',
    packNumber: '345553'
  });
  assert.strictEqual(otherRef, null);
  const resOther = scanInStore('1684-345553-4-004(025)', st, 'store_anish');
  assert.strictEqual(resOther.isValid, true);
  assert.strictEqual(resOther.hasVerifiedScPackReference, undefined);
  assert.strictEqual(resOther.packCost, undefined);
});

test('3. PDF sample tickets 1713-027002-5-000(029) and 001(028) share physical pack identity, keep distinct positions & leading zeros, and do not invent cost', () => {
  assert.ok(findScelGame('1713'), 'Game 1713 must be cataloged in SCEL_GAMES');
  const st = getCleanEmptyState({ storeId: 'store_anish', lotteryJurisdiction: 'SC' });
  const t0 = scanInStore('1713-027002-5-000(029)', st, 'store_anish');
  const t1 = scanInStore('1713-027002-5-001(028)', st, 'store_anish');

  assert.strictEqual(t0.isValid, true);
  assert.strictEqual(t0.gameNumber, '1713');
  assert.strictEqual(t0.packNumber, '027002');
  assert.strictEqual(t0.basePackNumber, '027002');
  assert.strictEqual(t0.checkDigit, '5');
  assert.strictEqual(t0.ticketNumber, 0);
  assert.strictEqual(t0.ticketString, '000');
  assert.strictEqual(t0.securityCode, '029');
  assert.strictEqual(t0.gameName, '10 TIMES LUCKY');
  assert.strictEqual(t0.price, 10);
  assert.strictEqual(t0.packSize, 30);
  assert.strictEqual(t0.packCost, undefined, 'Must not invent missing cost for PDF ticket sample');

  assert.strictEqual(t1.isValid, true);
  assert.strictEqual(t1.gameNumber, '1713');
  assert.strictEqual(t1.packNumber, '027002');
  assert.strictEqual(t1.checkDigit, '5');
  assert.strictEqual(t1.ticketNumber, 1);
  assert.strictEqual(t1.ticketString, '001');
  assert.strictEqual(t1.securityCode, '028');
  assert.strictEqual(t1.gameName, '10 TIMES LUCKY');

  // Must resolve to the exact same physical pack
  assert.strictEqual(matchSouthCarolinaPack(t0, t1), true);
  assert.strictEqual(matchStoreLotteryPack(t0, t1, [], 'SC', 'store_anish', STORES), true);
});

test('4. Shared game/product UPC 833283017133 (and 833283017051) is rejected as product UPC and never treated as a physical pack', () => {
  const st = getCleanEmptyState({ storeId: 'store_anish', lotteryJurisdiction: 'SC' });
  for (const upc of ['833283017133', '8 33283 01713 3', '833283017051']) {
    const res = scanInStore(upc, st, 'store_anish');
    assert.strictEqual(res.isValid, false);
    assert.strictEqual(res.jurisdiction, 'SC');
    assert.strictEqual(res.isRetailProduct, true);
    assert.strictEqual(res.isGameProductUpc, true);
    assert.strictEqual(res.packNumber, null);
    assert.strictEqual(res.ticketNumber, null);
  }
});

test('5. Precedence order: Manual Correction > Verified Reference > Catalog; ticket number always stays from new scan', () => {
  const st = getCleanEmptyState({ storeId: 'store_anish', lotteryJurisdiction: 'SC' });

  // Priority 2 (before manual correction): verified reference applies
  const beforeManual = scanInStore('1684-370909-1-000(029)', st, 'store_anish');
  assert.strictEqual(beforeManual.hasVerifiedScPackReference, true);
  assert.strictEqual(beforeManual.gameName, 'HIT $500');
  assert.strictEqual(beforeManual.packCost, 300);

  // User saves manual correction for exact pack 1684-370909
  const up = upsertScPackCorrection(st, {
    storeId: 'store_anish',
    jurisdiction: 'SC',
    storesList: STORES,
    originalIdentity: extractScPackIdentityParts('1684-370909-1-000'),
    originalBarcode: '1684-370909-1-000',
    correctedDetails: {
      gameNumber: '1684',
      packNumber: '370909',
      checkDigit: '1',
      gameName: 'Store Custom Hit $500',
      price: 10,
      packSize: 25
    }
  });
  assert.strictEqual(up.saved, true);

  // Priority 1 wins and uses ticket #007 from new scan, not #000
  const afterManual = scanInStore('1684-370909-1-007', st, 'store_anish');
  assert.strictEqual(afterManual.hasSavedScPackCorrection, true);
  assert.strictEqual(afterManual.gameName, 'Store Custom Hit $500');
  assert.strictEqual(afterManual.packSize, 25);
  assert.strictEqual(afterManual.ticketNumber, 7);
  assert.strictEqual(afterManual.ticketString, '007');
  assert.strictEqual(afterManual.securityCode, '017');

  // Out-of-range under corrected packSize=25 rejected safely
  const badRange = scanInStore('1684-370909-1-027', st, 'store_anish');
  assert.strictEqual(badRange.isValid, false);

  // Sibling pack 1684-370910 stays strictly unaffected by manual edit or report reference
  const sibling = scanInStore(`1684-370910-${computeScCheckDigit('370910')}-002`, st, 'store_anish');
  assert.strictEqual(sibling.isValid, true);
  assert.strictEqual(sibling.gameName, 'Hit $500');
  assert.strictEqual(sibling.packSize, 30);
  assert.strictEqual(sibling.hasSavedScPackCorrection, undefined);
  assert.strictEqual(sibling.hasVerifiedScPackReference, undefined);
});

test('6. Preserved global SC check-digit formula + continuous layout roll-bound ordering & malformed rejection', () => {
  assert.strictEqual(computeScCheckDigit('002921'), '5');
  assert.strictEqual(computeScCheckDigit('045114'), '6');
  assert.strictEqual(computeScCheckDigit('345553'), '4');
  assert.strictEqual(computeScCheckDigit('149582'), '6');
  assert.strictEqual(computeScCheckDigit('027002'), '9'); // global formula untouched

  const st = getCleanEmptyState({ storeId: 'store_anish', lotteryJurisdiction: 'SC' });

  // Continuous formats for game 1713
  const cont17 = scanInStore('17130270025000029', st, 'store_anish');
  assert.strictEqual(cont17.isValid, true);
  assert.strictEqual(cont17.gameNumber, '1713');
  assert.strictEqual(cont17.packNumber, '027002');
  assert.strictEqual(cont17.checkDigit, '5');
  assert.strictEqual(cont17.ticketNumber, 0);
  assert.strictEqual(cont17.securityCode, '029');

  // Roll-bound ordering guard: digit10='1' != expectedCheck('9'), tixA=005 (<30 valid) vs tixB=100 (>=30 impossible)
  const layoutABound = scanInStore('17130270021005', st, 'store_anish');
  assert.strictEqual(layoutABound.isValid, true);
  assert.strictEqual(layoutABound.ticketNumber, 5);
  assert.strictEqual(layoutABound.ticketString, '005');

  // Malformed / invalid inputs safely rejected
  for (const bad of ['1713-027002-000(029)', '1713-027002-5-030', '1713-27002-5-000', '9999-027002-5-000', 'ABC-123']) {
    const r = scanInStore(bad, st, 'store_anish');
    assert.strictEqual(r.isValid, false, `Must reject invalid/unsupported "${bad}"`);
  }
});

test('7. SC-only isolation: GA (Amigo) & unconfigured stores never receive SC reference records or parse SC 1713 as GA', () => {
  assert.strictEqual(
    lookupScPackReference({ storeId: 'store_amigo', jurisdiction: 'GA', storesList: STORES, gameNumber: '1684', packNumber: '370909' }),
    null
  );
  assert.strictEqual(
    lookupScPackReference({ storeId: 'store_unknown', storesList: STORES, gameNumber: '1684', packNumber: '370909' }),
    null
  );

  // Strict GA engine rejects SC tickets & SC UPCs cleanly without falling back or mutating GA 7-digit logic
  const gaState = getCleanEmptyState({ storeId: 'store_amigo', lotteryJurisdiction: 'GA' });
  const gaRejectSc = scanInStore('1713-027002-5-000(029)', gaState, 'store_amigo');
  assert.strictEqual(gaRejectSc.isValid, false);
  assert.strictEqual(gaRejectSc.wrongJurisdiction, true);

  const gaRejectUpc = scanInStore('833283017133', gaState, 'store_amigo');
  assert.strictEqual(gaRejectUpc.isValid, false);
  assert.strictEqual(gaRejectUpc.wrongJurisdiction, true);

  const gaValid = scanInStore('19100016624005', gaState, 'store_amigo');
  assert.strictEqual(gaValid.isValid, true);
  assert.strictEqual(gaValid.jurisdiction, 'GA');
  assert.strictEqual(gaValid.packNumber, '0016624');
});

// --- Part B: Real-Browser POS UI E2E Verification (Isolated Test Server & Vite) ---
async function findBrowserExe() {
  return [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'
  ].find((p) => fs.existsSync(p));
}

async function waitForHttp(url, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await fetch(url);
      if (r.ok) return true;
    } catch {}
    await sleep(250);
  }
  return false;
}

const REPO_ROOT = resolve(import.meta.dirname, '..');
const REAL_SERVER_DATA = resolve(REPO_ROOT, 'server_data');

function getFreePort() {
  return new Promise((resolvePort, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolvePort(port));
    });
  });
}

function makePbkdf2Hash(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.pbkdf2Sync(String(password), salt, 600000, 32, 'sha256').toString('hex');
  return `pbkdf2$sha256$600000$${salt}$${hash}`;
}

async function runBrowserE2E() {
  console.log('--- Part B: Isolated Chrome CDP End-to-End POS Verification (Real /signin) ---');
  const browserExe = await findBrowserExe();
  if (!browserExe) throw new Error('Chrome/Edge executable not found');

  const API_PORT = await getFreePort();
  const VITE_PORT = await getFreePort();
  const CDP_PORT = await getFreePort();
  const API_URL = `http://127.0.0.1:${API_PORT}`;
  const BASE_URL = `http://127.0.0.1:${VITE_PORT}`;
  const SIGNIN_URL = `${BASE_URL}/signin`;

  const tempDataDir = mkdtempSync(join(tmpdir(), 'lotto-sc-ref-data-'));
  const chromeProfileDir = mkdtempSync(join(tmpdir(), 'lotto-sc-ref-chrome-'));
  if (resolve(tempDataDir).toLowerCase().startsWith(REAL_SERVER_DATA.toLowerCase())) {
    throw new Error('SAFETY ABORT: tempDataDir points into real server_data!');
  }

  const scPass = `ScRef_${crypto.randomBytes(6).toString('hex')}!9`;
  fs.writeFileSync(join(tempDataDir, 'admin_state.json'), JSON.stringify({
    admins: [],
    stores: [
      {
        storeId: 'store_anish',
        storeName: 'ANISH STORE',
        ownerUsername: 'anish_ref_owner',
        ownerEmail: 'anish_ref@example.com',
        retailerNumber: 'SC-REF-001',
        address: '100 Main St, Columbia, SC 29201',
        phone: '(803) 555-0101',
        totalBoxes: 65,
        subscriptionStatus: 'ACTIVE',
        documentStatus: 'APPROVED',
        retailerAuthStatus: 'VALID',
        softwareAccessStatus: 'ACTIVE',
        authorizationStatus: 'APPROVED',
        operationalStatus: 'ACTIVE',
        lotteryJurisdiction: 'SC',
        lotteryState: 'SC'
      },
      {
        storeId: 'store_amigo',
        storeName: 'AMIGO FOOD MART',
        ownerUsername: 'amigo_ref_owner',
        ownerEmail: 'amigo_ref@example.com',
        totalBoxes: 65,
        subscriptionStatus: 'ACTIVE',
        retailerAuthStatus: 'VALID',
        softwareAccessStatus: 'ACTIVE',
        lotteryJurisdiction: 'GA',
        lotteryState: 'GA'
      }
    ],
    storeUsers: [{
      id: 'usr_anish_ref_owner',
      storeId: 'store_anish',
      username: 'anish_ref_owner',
      email: 'anish_ref@example.com',
      normalizedEmail: 'anish_ref@example.com',
      fullName: 'SC Ref Owner',
      role: 'Owner',
      accountStatus: 'APPROVED',
      isActive: true,
      passwordHash: makePbkdf2Hash(scPass)
    }],
    catalog: [],
    approvedTickets: [],
    ticketRequests: [],
    allocations: [],
    auditLogs: [],
    feedback: [],
    pendingSignups: [],
    paymentTransactions: [],
    lotteryStates: [
      { code: 'GA', name: 'Georgia', bookDigits: 7, barcodeRule: 'GA', isActive: true },
      { code: 'SC', name: 'South Carolina', bookDigits: 6, barcodeRule: 'SC', isActive: true }
    ]
  }, null, 2));

  fs.writeFileSync(join(tempDataDir, 'pos_state_store_anish.json'), JSON.stringify({
    storeId: 'store_anish',
    storeName: 'ANISH STORE',
    storeAddress: '100 Main St, Columbia, SC 29201',
    retailerNumber: 'SC-REF-001',
    totalSlots: 65,
    lotteryJurisdiction: 'SC',
    lotteryState: 'SC',
    shiftNumber: 1,
    shiftStatus: 'IN_PROGRESS',
    shiftStartedAt: new Date().toISOString(),
    cashierName: 'SC Ref Owner',
    settings: { storeName: 'ANISH STORE', storeAddress: '100 Main St, Columbia, SC 29201', cashierName: 'SC Ref Owner', reportEmail: 'anish_ref@example.com' },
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
    scPackCorrections: {},
    serverRevision: 1
  }, null, 2));

  const backend = spawn(process.execPath, ['server.js'], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      NO_SERVER_LISTEN: 'false',
      PORT: String(API_PORT),
      DATA_DIR: tempDataDir,
      IS_TEST_BACKEND: 'true',
      ALLOW_JSON_ONLY_STORAGE: 'true',
      DB_HOST: '127.0.0.1',
      DB_PORT: '59999',
      MYSQL_URL: 'mysql://nobody:nobody@127.0.0.1:59999/jackpotlo_test',
      DATABASE_URL: 'mysql://nobody:nobody@127.0.0.1:59999/jackpotlo_test',
      DB_NAME: 'jackpotlo_test',
      NODE_ENV: 'test'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  const vite = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--port', String(VITE_PORT), '--strictPort'], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      VITE_PORT: String(VITE_PORT),
      VITE_API_TARGET: API_URL
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });

  let chrome = null;
  let ws = null;
  try {
    assert.strictEqual(await waitForHttp(`${API_URL}/api/health`), true, 'Isolated API server started');
    assert.strictEqual(await waitForHttp(SIGNIN_URL, 20000), true, 'Isolated Vite /signin server started');

    chrome = spawn(browserExe, [
      `--remote-debugging-port=${CDP_PORT}`,
      `--user-data-dir=${chromeProfileDir}`,
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--window-size=1366,900',
      SIGNIN_URL
    ], { stdio: 'ignore' });

    let pageTarget = null;
    for (let i = 0; i < 40; i++) {
      try {
        const res = await fetch(`http://127.0.0.1:${CDP_PORT}/json`);
        pageTarget = (await res.json())?.find((t) => t.type === 'page');
        if (pageTarget) break;
      } catch {}
      await sleep(250);
    }
    if (!pageTarget) throw new Error('Chrome CDP page target unavailable');

    ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
    let msgId = 1;
    const pending = new Map();
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.id && pending.has(m.id)) {
        pending.get(m.id)(m.result);
        pending.delete(m.id);
      }
    };
    await new Promise((r) => (ws.onopen = r));

    const send = (method, params = {}) => new Promise((resolve) => {
      const id = msgId++;
      pending.set(id, resolve);
      ws.send(JSON.stringify({ id, method, params }));
    });
    const evalJs = async (expression) => {
      const res = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
      if (res?.exceptionDetails) {
        throw new Error(res.exceptionDetails.exception?.description || JSON.stringify(res.exceptionDetails));
      }
      return res?.result?.value;
    };
    const waitForSignin = async () => {
      for (let i = 0; i < 60; i++) {
        try {
          if (await evalJs(`Boolean(document.querySelector('#signin-identifier, #signin-username, input[name="identifier"], input[type="email"], input[type="text"]'))`)) return true;
        } catch {}
        await sleep(250);
      }
      return false;
    };
    const waitForApp = async () => {
      for (let i = 0; i < 60; i++) {
        try {
          if (await evalJs(`typeof window.processScannedBarcode === 'function' && Boolean(window.state) && window.state.storeId === 'store_anish'`)) return true;
        } catch {}
        await sleep(250);
      }
      return false;
    };
    assert.strictEqual(await waitForSignin(), true, 'Real /signin form rendered');
    await evalJs(`(() => {
      const u = document.querySelector('#signin-identifier, #signin-username, input[name="identifier"], input[type="email"], input[type="text"]');
      const p = document.querySelector('#signin-password, input[type="password"]');
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(u, 'anish_ref_owner');
      u.dispatchEvent(new Event('input', { bubbles: true }));
      setter.call(p, ${JSON.stringify(scPass)});
      p.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('button[type="submit"]').click();
    })()`);
    assert.strictEqual(await waitForApp(), true, 'Logged into SC POS via real /signin');

    // Browser Test 1: Scan report pack 1684-370909-1-000 -> auto-populates HIT $500, $10 price, 30 tix, preserves packCost=300 separately, writes NO manual correction
    const bt1 = await evalJs(`(() => {
      window.processScannedBarcode('1684-370909-1-000');
      const modalOpen = Boolean(document.getElementById('setTicketDetailsModal')?.open);
      const name = document.getElementById('setBoxGameNameInput')?.value || '';
      const tix = document.getElementById('setBoxPackTicketsInput')?.value || '';
      const val = document.getElementById('setBoxPackValueInput')?.value || '';
      document.getElementById('btnTicketDetailsNext')?.click();
      const stock = (window.state.inStockInventory || []).find(p => String(p.packNumber) === '370909');
      return {
        modalOpen,
        name,
        tix,
        val,
        stock,
        corrCount: Object.keys(window.state.scPackCorrections || {}).length
      };
    })()`);
    assert.strictEqual(bt1.modalOpen, true);
    assert.strictEqual(bt1.name.toUpperCase(), 'HIT $500');
    assert.strictEqual(bt1.tix, '30');
    assert.strictEqual(bt1.val, '$300.00');
    assert.strictEqual(bt1.stock?.price, 10);
    assert.strictEqual(bt1.stock?.packCost, 300);
    assert.strictEqual(bt1.corrCount, 0, 'Verified report reference save must not trigger manual correction entry');
    passed++;
    console.log('  ✓ PASS: Browser Test 1 (1684-370909 SC workflow preserves $10 selling price & $300 packCost separately with 0 spurious manual overrides)');

    // Browser Test 2: Scan ticket 000 then ticket 001 from PDF sample 1713-027002-5 -> single Safe pack + UPC 833283017133 rejected
    const bt2 = await evalJs(`(() => {
      const beforeInvLen = (window.state.inStockInventory || []).length;
      window.processScannedBarcode('1713-027002-5-000(029)');
      const m1Open = Boolean(document.getElementById('setTicketDetailsModal')?.open);
      const m1Name = document.getElementById('setBoxGameNameInput')?.value || '';
      const m1Tix = document.getElementById('setBoxPackTicketsInput')?.value || '';
      document.getElementById('btnTicketDetailsNext')?.click();
      const after1713Scan1 = (window.state.inStockInventory || []).filter(p => String(p.packNumber) === '027002').length;

      // Now scan consecutive ticket 001 from same pack -> opens Set Box Modal (matching same Safe pack, NOT creating duplicate pack)
      window.processScannedBarcode('1713-027002-5-001(028)');
      const setBoxOpen = Boolean(document.getElementById('setBoxModal')?.open);
      document.getElementById('setBoxNumberInput').value = '7';
      document.getElementById('btnSetBoxConfirm')?.click();
      const box7 = (window.state.slots || []).find(s => Number(s.boxNumber) === 7);
      const afterAssignCount = (window.state.inStockInventory || []).filter(p => String(p.packNumber) === '027002').length;

      // Scan UPC 833283017133 -> must NOT open ticket/box modals or alter slots/inventory
      const slotsBeforeUpc = (window.state.slots || []).filter(s => s.status === 'ACTIVE').length;
      window.processScannedBarcode('833283017133');
      const anyModalAfterUpc = Boolean(document.getElementById('setTicketDetailsModal')?.open || document.getElementById('setBoxModal')?.open);
      const actionTitle = document.getElementById('scanActionTitle')?.textContent || '';
      const slotsAfterUpc = (window.state.slots || []).filter(s => s.status === 'ACTIVE').length;

      return {
        beforeInvLen,
        m1Open,
        m1Name,
        m1Tix,
        after1713Scan1,
        setBoxOpen,
        box7Pack: box7?.packNumber,
        box7Chk: box7?.checkDigit,
        box7Name: box7?.gameName,
        box7Price: box7?.price,
        box7Size: box7?.packSize,
        box7PackCost: box7?.packCost,
        afterAssignCount,
        anyModalAfterUpc,
        actionTitle,
        slotsBeforeUpc,
        slotsAfterUpc
      };
    })()`);
    assert.strictEqual(bt2.m1Open, true);
    assert.strictEqual(bt2.m1Name.toUpperCase(), '10 TIMES LUCKY');
    assert.strictEqual(bt2.m1Tix, '30');
    assert.strictEqual(bt2.after1713Scan1, 1);
    assert.strictEqual(bt2.setBoxOpen, true, 'Ticket 001 matches existing Safe pack 027002');
    assert.strictEqual(bt2.box7Pack, '027002');
    assert.strictEqual(bt2.box7Chk, '5');
    assert.strictEqual(bt2.box7Price, 10);
    assert.strictEqual(bt2.box7Size, 30);
    assert.strictEqual(bt2.box7PackCost, undefined);
    assert.strictEqual(bt2.afterAssignCount, 0, 'Safe pack cleanly moved to Box 7 without duplicates');
    assert.strictEqual(bt2.anyModalAfterUpc, false, 'UPC 833283017133 must be rejected without opening assignment modal');
    assert.strictEqual(bt2.slotsAfterUpc, bt2.slotsBeforeUpc);
    passed++;
    console.log('  ✓ PASS: Browser Test 2 (1713-027002 tickets 000 & 001 resolve single physical pack in POS UI; UPC 833283017133 safely rejected)');
  } finally {
    try { ws?.close(); } catch {}
    for (const proc of [chrome, vite, backend]) {
      if (!proc || !proc.pid) continue;
      if (process.platform === 'win32') {
        try { execFileSync('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {}
      } else {
        try { proc.kill('SIGKILL'); } catch {}
      }
    }
    await sleep(300);
    try { rmSync(chromeProfileDir, { recursive: true, force: true }); } catch {}
    try { rmSync(tempDataDir, { recursive: true, force: true }); } catch {}
  }
}

await runBrowserE2E();
console.log(`\nALL SC RECOGNITION & VERIFIED REFERENCE TESTS PASSED (${passed} total)`);
process.exit(0);
