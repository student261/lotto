// ============================================================================
// SOUTH CAROLINA LOTTERY BARCODE STRESS MATRIX + TDD REGRESSION & E2E SUITE
// Covers:
//   - TDD 1: Continuous Layout A->B never flips #015 -> #101 or guesses #029/#297
//   - TDD 2: Real #1713 non-matching check digit accepted globally; check digit
//            never decides Layout A vs B alone
//   - TDD 3: Missing official SC games #1708 ($5/100) & #1712 ($5/60); #1714 kept $20/30
//   - TDD 4: persistStoreComplianceToMySQL fails closed (STATE_REQUIRED) instead of GA default
//   - TDD 5: POS UI (real /signin SC test store):
//       * Unknown SC game opens #setTicketDetailsModal with required Tickets/Pack + note
//         "Check the ticket count on the back of the pack" (never blocked; saves SC customGame)
//       * $5 pill in SC does NOT overwrite with GA's 60
//       * Unknown game rescan works -> Activate -> Sell -> Sold Out -> End Shift -> Reports
//       * Ambiguous continuous barcode (17050029211015 & 16760000000297) opens popup
//         "Which ticket number is on the ticket? #015 / #101" and uses chosen answer
//       * Update Inventory (addScannedTicketToInventory) applies scPackCorrections
//       * >36-char SC scanner input (<=30 digits) accepted; 13/15/16/40-digit junk rejected
//   - Full SC stress matrix (dashes, spaces, AIM, leading zeros, pack sizes 30..300,
//     wrong check digits tolerated, GA/SC cross-state isolation)
// Real server_data is NEVER touched; no ?bypass_login=1.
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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lotto-sc-fixes-data-'));
const chromeProfileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lotto-sc-fixes-chrome-'));
if (path.resolve(tempDataDir).toLowerCase().startsWith(REAL_SERVER_DATA.toLowerCase())) {
  throw new Error('SAFETY ABORT: DATA_DIR points into real server_data!');
}

process.env.DATA_DIR = tempDataDir;
process.env.NO_SERVER_LISTEN = 'true';
process.env.IS_TEST_BACKEND = 'true';
process.env.ALLOW_JSON_ONLY_STORAGE = 'true';
process.env.DB_PORT = '59999';
process.env.DB_NAME = 'jackpotlo_test';

const {
  parseLotteryBarcode,
  calculateSlotSoldTickets
} = await import('../src/data.js');
const {
  SCEL_GAMES,
  computeScCheckDigit,
  adaptScelToLotteryBarcode,
  upsertScPackCorrection
} = await import('../src/scel.js');
const {
  parseStoreLotteryBarcode,
  findStoreLotteryGame
} = await import('../src/lotteryEngine.js');
const { persistStoreComplianceToMySQL } = await import('../server.js');

let passed = 0;
const failures = [];

function check(cond, msg) {
  if (cond) {
    passed++;
    console.log(`  PASS: ${msg}`);
  } else {
    failures.push(msg);
    console.error(`  FAIL: ${msg}`);
  }
}

async function checkAsync(fn, msg) {
  try {
    await fn();
    passed++;
    console.log(`  PASS: ${msg}`);
  } catch (err) {
    failures.push(`${msg}: ${err.message}`);
    console.error(`  FAIL: ${msg}: ${err.message}`);
  }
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
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try {
      const r = await fetch(url);
      if (r.ok) return true;
    } catch {}
    await sleep(200);
  }
  return false;
}

function makePbkdf2Hash(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.pbkdf2Sync(password, salt, 600000, 32, 'sha256').toString('hex');
  return `pbkdf2$sha256$600000$${salt}$${hash}`;
}

console.log('\n================================================================');
console.log('  SC BARCODE STRESS MATRIX + BUG FIX VERIFICATION (ISOLATED)');
console.log('================================================================\n');

// ----------------------------------------------------------------------------
// PART 1: MISSING SC GAMES & OFFICIAL #1714 CHECK
// ----------------------------------------------------------------------------
console.log('--- PART 1: SC Catalog Additions (#1708, #1712) & #1714 Preservation ---');

const r1708 = parseLotteryBarcode('1708-002921-5-000(099)', [], 'SC');
check(
  r1708?.isValid === true &&
  r1708.gameNumber === '1708' &&
  /SUPER LOTERIA/i.test(r1708.gameName || '') &&
  r1708.price === 5 &&
  r1708.packSize === 100,
  `#1708 SUPER LOTERIA scans as $5 / 100-pack (got valid=${r1708?.isValid}, name=${r1708?.gameName}, price=${r1708?.price}, size=${r1708?.packSize})`
);

const r1712 = parseLotteryBarcode('1712-002921-5-000(059)', [], 'SC');
check(
  r1712?.isValid === true &&
  r1712.gameNumber === '1712' &&
  /5 TIMES LUCKY/i.test(r1712.gameName || '') &&
  r1712.price === 5 &&
  r1712.packSize === 60,
  `#1712 5 Times Lucky scans as $5 / 60-pack (got valid=${r1712?.isValid}, name=${r1712?.gameName}, price=${r1712?.price}, size=${r1712?.packSize})`
);

const g1714 = SCEL_GAMES.find(g => g.gameNumber === '1714');
check(
  g1714 && g1714.price === 20 && g1714.packSize === 30 && g1714.bookValue === 600,
  `#1714 25 Times Lucky unchanged at official $20 / 30-pack / $600 (got price=${g1714?.price}, packSize=${g1714?.packSize})`
);

// Check GA store engine strictly rejects SC-only #1708 and #1712
const gaRejects1708 = parseStoreLotteryBarcode('1708-002921-5-000(099)', [], 'GA');
const gaRejects1712 = parseStoreLotteryBarcode('1712-002921-5-000(059)', [], 'GA');
check(gaRejects1708?.isValid === false && gaRejects1708?.wrongJurisdiction === true && gaRejects1712?.isValid === false && gaRejects1712?.wrongJurisdiction === true, 'GA store rejects SC #1708 & #1712');

// ----------------------------------------------------------------------------
// PART 2: LAYOUT DISAMBIGUATION & CHECK-DIGIT NON-REJECTION (SC ONLY)
// ----------------------------------------------------------------------------
console.log('\n--- PART 2: SC Continuous Layout A/B Ambiguity & Check-Digit Rules ---');

// Bug: 17050029211015 has tixA=015 (<150) AND tixB=101 (<150), expectedCheck=5 != '1'.
// Must NEVER silently flip to #101; must surface both candidates (#015 vs #101).
const amb1705 = adaptScelToLotteryBarcode('17050029211015');
check(
  amb1705 &&
  amb1705.isValid === false &&
  amb1705.isLayoutAmbiguous === true &&
  Array.isArray(amb1705.ticketCandidates) &&
  amb1705.ticketCandidates.some(c => c.ticketNumber === 15 && c.ticketString === '015') &&
  amb1705.ticketCandidates.some(c => c.ticketNumber === 101 && c.ticketString === '101'),
  `17050029211015 flags ambiguous #015 vs #101 instead of flipping to #101 (got valid=${amb1705?.isValid}, tix=${amb1705?.ticketNumber}, ambig=${amb1705?.isLayoutAmbiguous})`
);

// Bug: 16760000000297 has packSize=300: tixA=297 (<300) AND tixB=029 (<300). Must ask #029 / #297.
const amb1676 = adaptScelToLotteryBarcode('16760000000297');
check(
  amb1676 &&
  amb1676.isValid === false &&
  amb1676.isLayoutAmbiguous === true &&
  Array.isArray(amb1676.ticketCandidates) &&
  amb1676.ticketCandidates.some(c => c.ticketNumber === 29 && c.ticketString === '029') &&
  amb1676.ticketCandidates.some(c => c.ticketNumber === 297 && c.ticketString === '297'),
  `16760000000297 flags ambiguous #029 vs #297 instead of guessing (got valid=${amb1676?.isValid}, tix=${amb1676?.ticketNumber}, ambig=${amb1676?.isLayoutAmbiguous})`
);

// Obvious single valid layout WITHOUT check digit matching formula MUST parse automatically:
// 17130270021005 -> packSize 30: tixA=005 (<30 valid), tixB=100 (>=30 invalid); check '1' != formula('9')
const ob1713A = adaptScelToLotteryBarcode('17130270021005');
check(
  ob1713A?.isValid === true && ob1713A.ticketNumber === 5 && ob1713A.checkDigit === '1' && !ob1713A.isLayoutAmbiguous,
  `17130270021005 resolves automatically to Layout A #005 with checkDigit='1' (got tix=${ob1713A?.ticketNumber}, chk=${ob1713A?.checkDigit})`
);

// 1713-027002-5-000 real printed barcode (formula=9, printed=5) still accepted
const printed1713 = adaptScelToLotteryBarcode('1713-027002-5-000');
check(
  printed1713?.isValid === true && printed1713.ticketNumber === 0 && printed1713.checkDigit === '5',
  '1713-027002-5-000 (non-formula check digit 5) still accepted'
);

// Explicit suffix resolves 17050029211015048 -> 101 + 48 + 1 = 150 (only B matches PIN!)
const resolvedByPin = adaptScelToLotteryBarcode('17050029211015048');
check(
  resolvedByPin?.isValid === true && resolvedByPin.ticketNumber === 101 && !resolvedByPin.isLayoutAmbiguous,
  `17050029211015048 resolves via PIN 048 to #101 (got tix=${resolvedByPin?.ticketNumber})`
);

// 17130270020297 (packSize 30: tixB=029 <30 valid, tixA=297 >=30 invalid) resolves unambiguously to #029
const ob1713B = adaptScelToLotteryBarcode('17130270020297');
check(
  ob1713B?.isValid === true && ob1713B.ticketNumber === 29 && !ob1713B.isLayoutAmbiguous,
  `17130270020297 resolves unambiguously to #029 (got tix=${ob1713B?.ticketNumber})`
);

// Uncatalogued SC metadata extracted without crashing or inventing price/packSize
const uncatMeta = adaptScelToLotteryBarcode('1700-047212-9-000');
check(
  uncatMeta?.isValid === false &&
  uncatMeta.isUncatalogued === true &&
  uncatMeta.gameNumber === '1700' &&
  uncatMeta.basePackNumber === '047212' &&
  uncatMeta.packNumber === '047212' &&
  uncatMeta.ticketNumber === 0 &&
  uncatMeta.price === null &&
  uncatMeta.packSize === null,
  `Uncatalogued SC 1700-047212-9-000 keeps parser contract (isValid=false, isUncatalogued=true) while exposing pack/ticket metadata`
);

// ----------------------------------------------------------------------------
// PART 3: SC USB/BLUETOOTH SCANNER STRESS MATRIX
// ----------------------------------------------------------------------------
console.log('\n--- PART 3: SC Scanner Stress Matrix ---');

const customPacksAllSizes = [
  { gameNumber: '8830', barcodePrefix: '8830', name: 'SC SIZE 30', price: 10, packSize: 30, jurisdiction: 'SC' },
  { gameNumber: '8850', barcodePrefix: '8850', name: 'SC SIZE 50', price: 10, packSize: 50, jurisdiction: 'SC' },
  { gameNumber: '8860', barcodePrefix: '8860', name: 'SC SIZE 60', price: 5, packSize: 60, jurisdiction: 'SC' },
  { gameNumber: '8875', barcodePrefix: '8875', name: 'SC SIZE 75', price: 20, packSize: 75, jurisdiction: 'SC' },
  { gameNumber: '8810', barcodePrefix: '8810', name: 'SC SIZE 100', price: 3, packSize: 100, jurisdiction: 'SC' },
  { gameNumber: '8815', barcodePrefix: '8815', name: 'SC SIZE 150', price: 2, packSize: 150, jurisdiction: 'SC' },
  { gameNumber: '8820', barcodePrefix: '8820', name: 'SC SIZE 200', price: 1, packSize: 200, jurisdiction: 'SC' },
  { gameNumber: '8803', barcodePrefix: '8803', name: 'SC SIZE 300', price: 1, packSize: 300, jurisdiction: 'SC' }
];

// Same physical packs across separators, scanner frames, leading zero packs, first/mid/last tickets
const stressCases = [
  ['1713-000123-3-001', '1713', '000123', 1, '3'],
  ['1713 000123 3 009', '1713', '000123', 9, '3'],
  ['  \t1713-000123-3-010 (019)\r\n', '1713', '000123', 10, '3'],
  [']C11713-000123-3-029(000)', '1713', '000123', 29, '3'],
  ['*1713-149582-6-029*', '1713', '149582', 29, '6'],
  ['17131495829029000', '1713', '149582', 29, '9'], // wrong formula check '9' tolerated!
  ['0017131495826001', '1713', '149582', 1, '6'],
  ['1705149582600112345678901234', '1705', '149582', 1, '6'] // 28 digits continuous
];
for (const [raw, g, p, t, chk] of stressCases) {
  const res = parseLotteryBarcode(raw, [], 'SC');
  check(
    res?.isValid === true && res.jurisdiction === 'SC' && res.gameNumber === g && res.packNumber === p && res.ticketNumber === t && res.checkDigit === chk,
    `Stress parse "${JSON.stringify(raw)}" -> g=${res?.gameNumber} p=${res?.packNumber} chk=${res?.checkDigit} t=${res?.ticketNumber}`
  );
}

// Verify all pack sizes 30..300 count UP 001 -> packSize (no countdown!)
for (const cg of customPacksAllSizes) {
  const resFirst = parseLotteryBarcode(`${cg.gameNumber}-000123-5-001`, customPacksAllSizes, 'SC');
  const resLast = parseLotteryBarcode(`${cg.gameNumber}-000123-5-${String(cg.packSize - 1).padStart(3, '0')}`, customPacksAllSizes, 'SC');
  const soldTest = calculateSlotSoldTickets(
    { startTicket: 1, currentTicket: cg.packSize - 1, packSize: cg.packSize, isCountdown: true, jurisdiction: 'SC' },
    null,
    null,
    { jurisdiction: 'SC' }
  );
  check(
    resFirst?.isValid && resFirst.packSize === cg.packSize && resLast?.isValid && soldTest === cg.packSize - 2,
    `SC packSize ${cg.packSize} (${cg.gameNumber}) parses 001..${cg.packSize - 1} and counts UP (sold=${soldTest})`
  );
}

// 13/15/16-digit & GA-in-SC rejections
for (const badLen of ['1705002921506', '170500292150690', '1705002921506908']) {
  const r = parseLotteryBarcode(badLen, [], 'SC');
  check(r?.isValid === false, `SC rejects ${badLen.length}-digit input "${badLen}"`);
}
const gaInSc = parseStoreLotteryBarcode('19170037510001', [], 'SC');
const ga3InSc = parseStoreLotteryBarcode('1917-0037510-023', [], 'SC');
check(gaInSc?.isValid === false && gaInSc?.wrongJurisdiction === true && ga3InSc?.isValid === false && ga3InSc?.wrongJurisdiction === true, 'SC store strictly rejects GA-only ticket 1917');
// Double-check GA custom game does not leak to SC and SC custom game does not leak to GA
const scCustomOnly = [{ id: 'cg_sc_x', gameNumber: '1700', barcodePrefix: '1700', name: 'SC TEST 1700', price: 5, packSize: 100, jurisdiction: 'SC' }];
const gaParseWithScCustom = parseStoreLotteryBarcode('1700-047212-9-000', scCustomOnly, 'GA');
check(
  findStoreLotteryGame('1700', scCustomOnly, 'GA') === null &&
  gaParseWithScCustom?.isValid === false &&
  gaParseWithScCustom?.wrongJurisdiction === true &&
  gaParseWithScCustom?.gameName !== 'SC TEST 1700',
  'GA store rejects & ignores SC custom game 1700'
);

// ----------------------------------------------------------------------------
// PART 4: SERVER persistStoreComplianceToMySQL FAIL-CLOSED CHECK
// ----------------------------------------------------------------------------
console.log('\n--- PART 4: Server persistStoreComplianceToMySQL No GA Default ---');

const mockDb = {
  calls: [],
  async query(sql, params) {
    this.calls.push({ sql, params });
    return [{ affectedRows: 1 }];
  }
};

await checkAsync(async () => {
  mockDb.calls = [];
  let threw = null;
  try {
    await persistStoreComplianceToMySQL({ storeId: 'store_no_state', storeName: 'No State Store' }, mockDb);
  } catch (err) {
    threw = err;
  }
  assert.ok(threw, 'Expected error when state/jurisdiction missing');
  assert.equal(mockDb.calls.length, 0, 'Must NOT execute INSERT with GA default when state is missing');
}, 'persistStoreComplianceToMySQL rejects omitted state without defaulting to GA');

await checkAsync(async () => {
  mockDb.calls = [];
  let threw = null;
  try {
    await persistStoreComplianceToMySQL({ storeId: 'store_bad_state', storeName: 'Bad State Store', lotteryJurisdiction: 'TX' }, mockDb);
  } catch (err) {
    threw = err;
  }
  assert.ok(threw, 'Expected error on unsupported state TX');
  assert.equal(mockDb.calls.length, 0, 'Must NOT execute SQL when state is invalid');
}, 'persistStoreComplianceToMySQL rejects unsupported state TX without defaulting to GA');

await checkAsync(async () => {
  mockDb.calls = [];
  await persistStoreComplianceToMySQL({ storeId: 'store_sc_valid', storeName: 'SC Valid Store', lotteryJurisdiction: 'SC' }, mockDb);
  assert.equal(mockDb.calls.length, 1);
  assert.equal(mockDb.calls[0].params[32], 'SC');
}, 'persistStoreComplianceToMySQL still persists valid SC store cleanly');

// ----------------------------------------------------------------------------
// PART 5: REAL-LOGIN CHROME CDP E2E (SC STORE VIA /signin)
// ----------------------------------------------------------------------------
console.log('\n--- PART 5: Real /signin Browser E2E (Isolated SC Test Store) ---');

let backend = null;
let vite = null;
let chrome = null;
let ws = null;

try {
  const apiPort = await getFreePort();
  const vitePort = await getFreePort();
  const cdpPort = await getFreePort();
  const API_URL = `http://127.0.0.1:${apiPort}`;
  const BASE_URL = `http://127.0.0.1:${vitePort}`;
  const scPass = `ScT_${crypto.randomBytes(6).toString('hex')}!9`;

  const adminState = {
    admins: [{
      id: 'adm_sc_e2e',
      username: 'admin',
      password_hash: makePbkdf2Hash(`Adm_${crypto.randomBytes(6).toString('hex')}!9`),
      full_name: 'Platform Admin',
      email: 'admin@iso.test',
      role: 'SUPER_ADMIN',
      is_active: 1
    }],
    stores: [{
      storeId: 'store_sc_e2e_test',
      storeName: 'CAROLINA TEST MART',
      ownerUsername: 'sc_e2e_owner',
      ownerEmail: 'sc_e2e@example.com',
      retailerNumber: 'SC-881122',
      address: '100 Main St, Columbia, SC 29201',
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
    }],
    storeUsers: [{
      id: 'usr_sc_e2e_owner',
      storeId: 'store_sc_e2e_test',
      username: 'sc_e2e_owner',
      email: 'sc_e2e@example.com',
      normalizedEmail: 'sc_e2e@example.com',
      fullName: 'SC Test Owner',
      role: 'Owner',
      accountStatus: 'APPROVED',
      isActive: true,
      passwordHash: makePbkdf2Hash(scPass)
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
      { code: 'GA', name: 'Georgia', bookDigits: 7, barcodeRule: 'GA', isActive: true },
      { code: 'SC', name: 'South Carolina', bookDigits: 6, barcodeRule: 'SC', isActive: true }
    ]
  };
  const initialScPosState = {
    storeId: 'store_sc_e2e_test',
    storeName: 'CAROLINA TEST MART',
    storeAddress: '100 Main St, Columbia, SC 29201',
    retailerNumber: 'SC-881122',
    totalSlots: 65,
    lotteryJurisdiction: 'SC',
    lotteryState: 'SC',
    shiftNumber: 1,
    shiftStatus: 'IN_PROGRESS',
    shiftStartedAt: new Date().toISOString(),
    cashierName: 'SC Test Owner',
    settings: { storeName: 'CAROLINA TEST MART', storeAddress: '100 Main St, Columbia, SC 29201', cashierName: 'SC Test Owner', reportEmail: 'sc_e2e@example.com' },
    slots: Array.from({ length: 65 }, (_, i) => ({
      boxNumber: i + 1, gameName: '', price: 1, packNumber: '', startTicket: 0, currentTicket: 0, ticketsSold: 0, status: 'EMPTY'
    })),
    inStockInventory: [],
    shiftHistory: [],
    dayReports: [],
    partialTakeOuts: [],
    soldOutThisShift: [],
    customGames: [],
    scPackCorrections: {},
    serverRevision: 1
  };
  const upsRes = upsertScPackCorrection(initialScPosState, {
    storeId: 'store_sc_e2e_test',
    jurisdiction: 'SC',
    storesList: adminState.stores,
    originalIdentity: { gameNumber: '1714', packNumber: '045114', checkDigit: '6' },
    originalBarcode: '1714-045114-6-000',
    correctedDetails: {
      gameNumber: '1714',
      packNumber: '045114',
      checkDigit: '6',
      gameName: 'CORRECTED 25 TIMES',
      price: 10,
      packSize: 30
    }
  });
  assert.equal(upsRes.saved, true, 'Seeded scPackCorrection must save');
  fs.writeFileSync(path.join(tempDataDir, 'admin_state.json'), JSON.stringify(adminState, null, 2));
  fs.writeFileSync(path.join(tempDataDir, 'pos_state_store_sc_e2e_test.json'), JSON.stringify(initialScPosState, null, 2));

  backend = spawn(process.execPath, ['server.js'], {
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

  vite = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--port', String(vitePort), '--strictPort'], {
    cwd: REPO_ROOT,
    env: { ...process.env, VITE_PORT: String(vitePort), VITE_API_TARGET: API_URL },
    stdio: 'ignore'
  });

  assert.equal(await waitForHttp(`${API_URL}/api/health`), true, 'Isolated API ready');
  assert.equal(await waitForHttp(`${BASE_URL}/signin`), true, 'Vite ready');

  chrome = spawn(CHROME, [
    `--remote-debugging-port=${cdpPort}`,
    `--user-data-dir=${chromeProfileDir}`,
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--window-size=1440,900',
    `${BASE_URL}/signin`
  ], { stdio: 'ignore' });

  let pageTarget = null;
  for (let i = 0; i < 40; i++) {
    try {
      const targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json`)).json();
      pageTarget = targets.find(t => t.type === 'page');
      if (pageTarget) break;
    } catch {}
    await sleep(250);
  }
  assert.ok(pageTarget, 'Chrome CDP target found');

  ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
  await new Promise(r => { ws.onopen = r; });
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

  // Sign in via real /signin form (no ?bypass_login=1)
  for (let i = 0; i < 20; i++) {
    const ready = await evalJs(`Boolean(document.querySelector('input[type="text"], input[name="username"], #signin-username'))`);
    if (ready) break;
    await sleep(250);
  }
  await evalJs(`(() => {
    const inputs = Array.from(document.querySelectorAll('input'));
    const u = inputs.find(i => i.type === 'text' || i.type === 'email');
    const p = inputs.find(i => i.type === 'password');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(u, 'sc_e2e_owner');
    u.dispatchEvent(new Event('input', { bubbles: true }));
    setter.call(p, ${JSON.stringify(scPass)});
    p.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('button[type="submit"]').click();
  })()`);

  for (let i = 0; i < 40; i++) {
    const inPos = await evalJs(`Boolean(document.getElementById('barcodeInput') && typeof window.processScannedBarcode === 'function')`);
    if (inPos) break;
    await sleep(300);
  }
  const posJur = await evalJs(`window.getState?.()?.lotteryJurisdiction`);
  check(posJur === 'SC', `Logged into POS via /signin with jurisdiction=SC (got ${posJur})`);

  // E2E Bug 1: Unknown SC game 1700-047212-9-000 opens New Ticket modal (not blocked!)
  await evalJs(`window.processScannedBarcode('1700-047212-9-000')`);
  await sleep(350);
  const modalAfterUnknown = await evalJs(`(() => {
    const dlg = document.getElementById('setTicketDetailsModal');
    const pills = Array.from(document.querySelectorAll('.set-box-price-pill'));
    const p5 = pills.find(p => p.getAttribute('data-price') === '5');
    if (p5 && dlg?.open) p5.click();
    return {
      open: Boolean(dlg?.open),
      gameNum: document.getElementById('setTicketMetaGameNum')?.textContent?.trim(),
      packNum: document.getElementById('setTicketMetaPackNum')?.textContent?.trim(),
      tixValAfter5: document.getElementById('setBoxPackTicketsInput')?.value ?? null,
      tixReq: Boolean(document.getElementById('setBoxPackTicketsInput')?.required),
      hintText: document.getElementById('setTicketPackHint')?.textContent?.trim() || ''
    };
  })()`);
  check(modalAfterUnknown?.open === true, `Unknown SC game 1700-047212-9-000 opens New Ticket popup (open=${modalAfterUnknown?.open})`);
  check(
    modalAfterUnknown?.gameNum === '1700' && modalAfterUnknown?.packNum?.includes('047212'),
    `New Ticket popup shows read-only Game 1700 & Pack 047212 (${JSON.stringify(modalAfterUnknown)})`
  );
  check(
    modalAfterUnknown?.tixValAfter5 === '' && modalAfterUnknown?.tixReq === true,
    `$5 pill in SC does NOT auto-fill GA packSize=60; keeps tickets/pack empty & required (got "${modalAfterUnknown?.tixValAfter5}", req=${modalAfterUnknown?.tixReq})`
  );
  check(
    modalAfterUnknown?.hintText?.includes('Check the ticket count on the back of the pack'),
    `New Ticket hint tells user to check back of pack (got "${modalAfterUnknown?.hintText}")`
  );

  // Try clicking Add to In-Stock with missing tickets per pack -> must stay open (refused)
  const blockedWithoutTix = await evalJs(`(() => {
    document.getElementById('setBoxGameNameInput').value = 'CAROLINA MYSTERY 1700';
    document.getElementById('btnTicketDetailsNext')?.click();
    return { open: Boolean(document.getElementById('setTicketDetailsModal')?.open) };
  })()`);
  check(blockedWithoutTix?.open === true, 'Saving unknown SC game without Tickets/Pack is refused (modal remains open)');

  // Now enter 100 tickets per pack & save -> closes modal, saves SC custom game, rescan works!
  const afterSaveCustom = await evalJs(`(() => {
    const tixEl = document.getElementById('setBoxPackTicketsInput');
    tixEl.value = '100';
    tixEl.dispatchEvent(new Event('input', { bubbles: true }));
    document.getElementById('btnTicketDetailsNext')?.click();
    const st = window.getState();
    return {
      open: Boolean(document.getElementById('setTicketDetailsModal')?.open),
      customSc: (st.customGames || []).find(g => g.barcodePrefix === '1700' || g.gameNumber === '1700') || null,
      inStockCount: (st.inStockInventory || []).length
    };
  })()`);
  await sleep(300);
  check(
    afterSaveCustom?.open === false &&
    afterSaveCustom?.customSc?.jurisdiction === 'SC' &&
    afterSaveCustom?.customSc?.packSize === 100 &&
    afterSaveCustom?.customSc?.price === 5 &&
    afterSaveCustom?.inStockCount >= 1,
    `Custom SC game 1700 saved with jurisdiction=SC, price=5, packSize=100 (${JSON.stringify(afterSaveCustom?.customSc)})`
  );

  // Rescan 1700-047212-9-000 -> puts In-Stock pack into Box #1!
  await evalJs(`window.processScannedBarcode('1700-047212-9-000')`);
  await sleep(300);
  const boxAssigned = await evalJs(`(() => {
    const boxDlg = document.getElementById('setBoxModal');
    const inp = document.getElementById('setBoxNumberInput');
    if (boxDlg?.open && inp) {
      inp.value = '1';
      document.getElementById('btnSetBoxConfirm')?.click();
    }
    const slot1 = (window.getState().slots || []).find(s => Number(s.boxNumber) === 1);
    return { status: slot1?.status, gameNumber: slot1?.barcodePrefix, packNumber: slot1?.packNumber, price: slot1?.price, packSize: slot1?.packSize };
  })()`);
  await sleep(300);
  check(
    boxAssigned?.status === 'ACTIVE' && boxAssigned?.packNumber === '047212' && boxAssigned?.packSize === 100 && boxAssigned?.price === 5,
    `Rescanring 1700-047212-9-000 assigns Pack 047212 into Box #1 (${JSON.stringify(boxAssigned)})`
  );

  // E2E Bug 2: Ambiguous barcode popup "Which ticket number is on the ticket? #015 / #101"
  await evalJs(`window.processScannedBarcode('17050029211015')`);
  await sleep(300);
  const choice1705 = await evalJs(`(() => {
    const bodyText = document.body.innerText || '';
    const btns = Array.from(document.querySelectorAll('#scTicketChoiceButtons button, [data-sc-ticket-choice]'));
    const labels = btns.map(b => b.textContent.trim());
    const btn015 = btns.find(b => b.textContent.includes('015'));
    if (btn015) btn015.click();
    return { hasPrompt: bodyText.includes('Which ticket number is on the ticket'), labels, picked: Boolean(btn015) };
  })()`);
  await sleep(300);
  const afterPick015 = await evalJs(`(() => {
    const dlg = document.getElementById('setTicketDetailsModal');
    const wasOpen = Boolean(dlg?.open);
    const firstTix = document.getElementById('setTicketMetaFirstTicket')?.textContent?.trim() || '';
    if (dlg?.open) document.getElementById('btnCancelTicketDetails')?.click();
    return { open: wasOpen, firstTix };
  })()`);
  check(
    choice1705?.hasPrompt && choice1705?.picked && afterPick015?.open && afterPick015?.firstTix?.startsWith('015'),
    `Ambiguous 17050029211015 opens #015/#101 popup and uses chosen #015 (${JSON.stringify({ choice1705, afterPick015 })})`
  );

  // Also verify 16760000000297 (#029 / #297) popup
  await evalJs(`window.processScannedBarcode('16760000000297')`);
  await sleep(300);
  const choice1676 = await evalJs(`(() => {
    const btns = Array.from(document.querySelectorAll('#scTicketChoiceButtons button, [data-sc-ticket-choice]'));
    const labels = btns.map(b => b.textContent.trim());
    const btn297 = btns.find(b => b.textContent.includes('297'));
    if (btn297) btn297.click();
    return { labels, picked: Boolean(btn297) };
  })()`);
  await sleep(250);
  const afterPick297 = await evalJs(`(() => {
    const dlg = document.getElementById('setTicketDetailsModal');
    const wasOpen = Boolean(dlg?.open);
    const firstTix = document.getElementById('setTicketMetaFirstTicket')?.textContent?.trim() || '';
    if (dlg?.open) document.getElementById('btnCancelTicketDetails')?.click();
    return { open: wasOpen, firstTix };
  })()`);
  check(
    choice1676?.picked && choice1676.labels.includes('#029') && choice1676.labels.includes('#297') && afterPick297?.open && afterPick297?.firstTix?.startsWith('297'),
    `Ambiguous 16760000000297 opens #029/#297 popup and uses chosen #297 (${JSON.stringify({ choice1676, afterPick297 })})`
  );

  // E2E Bug 3: Update Inventory honors scPackCorrections on addScannedTicketToInventory
  await evalJs(`(() => {
    if (document.getElementById('setTicketDetailsModal')?.open) document.getElementById('btnCancelTicketDetails')?.click();
    document.getElementById('navInventory')?.click();
  })()`);
  await sleep(250);
  const invScanRes = await evalJs(`(() => {
    document.getElementById('invBtnToggleUpdateInventory')?.click();
    const inp = document.getElementById('invScanBarcodeInput');
    if (inp) {
      inp.value = '1714-045114-6-000';
      inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    }
    const items = window.getState().inStockInventory || [];
    return items.find(i => String(i.packNumber || '').includes('045114')) || null;
  })()`);
  await sleep(250);
  check(
    invScanRes && invScanRes.price === 10 && /CORRECTED 25 TIMES/i.test(invScanRes.gameName || ''),
    `Update Inventory applies saved scPackCorrections ($10 CORRECTED 25 TIMES, got price=${invScanRes?.price}, name=${invScanRes?.gameName})`
  );

  // E2E Bug 4: >36-char SC scanner input (<=30 digits) accepted cleanly on counter scan
  await evalJs(`(() => {
    document.getElementById('invBtnToggleUpdateInventory')?.click();
    document.getElementById('navSellCounter')?.click();
  })()`);
  await sleep(250);
  const longScanRes = await evalJs(`(() => {
    if (document.getElementById('setTicketDetailsModal')?.open) document.getElementById('btnCancelTicketDetails')?.click();
    window.processScannedBarcode(']C1     1705-002921-5-069     (080)   '); // >36 chars, 17 digits
    return {
      title: document.getElementById('scanActionTitle')?.textContent?.trim() || '',
      modalOpen: Boolean(document.getElementById('setTicketDetailsModal')?.open),
      metaPack: document.getElementById('setTicketMetaPackNum')?.textContent?.trim() || ''
    };
  })()`);
  check(
    !longScanRes?.title?.includes('BARCODE EXCEEDS LIMIT') && longScanRes?.modalOpen === true,
    `SC store accepts >36-char framed scanner input (${JSON.stringify(longScanRes)})`
  );
  await evalJs(`if (document.getElementById('setTicketDetailsModal')?.open) document.getElementById('btnCancelTicketDetails')?.click();`);

  // E2E SC Ambiguity Context Auto-Resolution + Percentage Reduction Measurement
  const scAmbigMetrics = await evalJs(`(() => {
    const games = ${JSON.stringify(SCEL_GAMES.map(g => ({ gameNumber: g.gameNumber, packSize: g.packSize, name: g.name, price: g.price })))};
    const computeChk = (p6) => {
      const digits = String(p6).padStart(6, '0');
      let sum = 0;
      for (let i = 0; i < 6; i++) sum += parseInt(digits[i], 10) * (i % 2 === 0 ? 3 : 1);
      return String((10 - (sum % 10)) % 10);
    };
    // 10 realistic 6-digit SC pack numbers spanning every possible check digit 0..9
    const samplePacks = ['000000', '000009', '000008', '000007', '000006', '000005', '000004', '000003', '000002', '000001'];
    let totalBarcodes = 0;
    let ambigBefore = 0;
    let weightSum = 0;
    let weightPopupAfterRule1 = 0;
    let weightPopupAfterRule1And2 = 0;
    let wrongAutoRes = 0;

    for (const pack of samplePacks) {
      const trueChk = computeChk(pack);
      for (const g of games) {
        const P = g.packSize;
        for (let t = 0; t < P; t++) {
          const openStart = t === 0 ? 0 : 1;
          // 1) True Layout A barcode: [4G][6P][trueChk][3T]
          totalBarcodes++;
          const dA = g.gameNumber + pack + trueChk + String(t).padStart(3, '0');
          const tAA = parseInt(dA.slice(11, 14), 10);
          const tAB = parseInt(dA.slice(10, 13), 10);
          if (tAA >= 0 && tAA < P && tAB >= 0 && tAB < P && tAA !== tAB) {
            ambigBefore++;
            const floors = [openStart, Math.max(openStart, Math.floor(t / 2)), t];
            for (const floor of floors) {
              weightSum++;
              const parsedObj = {
                isLayoutAmbiguous: true,
                gameNumber: g.gameNumber,
                basePackNumber: pack,
                packNumber: pack,
                packSize: P,
                rawSuffix: null,
                ticketCandidates: [
                  { layout: 'A', ticketNumber: tAA, ticketString: dA.slice(11, 14), checkDigit: trueChk },
                  { layout: 'B', ticketNumber: tAB, ticketString: dA.slice(10, 13), checkDigit: trueChk }
                ]
              };
              const res1 = window.resolveScAmbiguousScanWithBoxContext(parsedObj, {
                customGames: [], inStockInventory: [],
                slots: [{ boxNumber: 10, status: 'ACTIVE', jurisdiction: 'SC', barcodePrefix: g.gameNumber, packNumber: pack, basePackNumber: pack, packSize: P, startTicket: openStart, currentTicket: floor }]
              }, dA);
              if (!res1.resolved) weightPopupAfterRule1++;
              else if (Number(res1.chosen.ticketNumber) !== t) wrongAutoRes++;

              const res2 = window.resolveScAmbiguousScanWithBoxContext(parsedObj, {
                customGames: [], inStockInventory: [],
                slots: [{ boxNumber: 10, status: 'ACTIVE', jurisdiction: 'SC', barcodePrefix: g.gameNumber, packNumber: pack, basePackNumber: pack, packSize: P, startTicket: openStart, currentTicket: floor, checkDigit: trueChk, scCheckDigitVerified: true }]
              }, dA);
              if (!res2.resolved) weightPopupAfterRule1And2++;
              else if (Number(res2.chosen.ticketNumber) !== t) wrongAutoRes++;
            }
          }

          // 2) True Layout B barcodes: [4G][6P][3T][trailer 0..9]
          for (let tr = 0; tr <= 9; tr++) {
            totalBarcodes++;
            const dB = g.gameNumber + pack + String(t).padStart(3, '0') + String(tr);
            const tBA = parseInt(dB.slice(11, 14), 10);
            const tBB = parseInt(dB.slice(10, 13), 10);
            const chkBA = dB.slice(10, 11);
            if (tBA >= 0 && tBA < P && tBB >= 0 && tBB < P && tBA !== tBB) {
              ambigBefore++;
              const floors = [openStart, Math.max(openStart, Math.floor(t / 2)), t];
              for (const floor of floors) {
                weightSum++;
                const parsedObj = {
                  isLayoutAmbiguous: true,
                  gameNumber: g.gameNumber,
                  basePackNumber: pack,
                  packNumber: pack,
                  packSize: P,
                  rawSuffix: null,
                  ticketCandidates: [
                    { layout: 'A', ticketNumber: tBA, ticketString: dB.slice(11, 14), checkDigit: chkBA },
                    { layout: 'B', ticketNumber: tBB, ticketString: dB.slice(10, 13), checkDigit: trueChk }
                  ]
                };
                const res1 = window.resolveScAmbiguousScanWithBoxContext(parsedObj, {
                  customGames: [], inStockInventory: [],
                  slots: [{ boxNumber: 10, status: 'ACTIVE', jurisdiction: 'SC', barcodePrefix: g.gameNumber, packNumber: pack, basePackNumber: pack, packSize: P, startTicket: openStart, currentTicket: floor }]
                }, dB);
                if (!res1.resolved) weightPopupAfterRule1++;
                else if (Number(res1.chosen.ticketNumber) !== t) wrongAutoRes++;

                const res2 = window.resolveScAmbiguousScanWithBoxContext(parsedObj, {
                  customGames: [], inStockInventory: [],
                  slots: [{ boxNumber: 10, status: 'ACTIVE', jurisdiction: 'SC', barcodePrefix: g.gameNumber, packNumber: pack, basePackNumber: pack, packSize: P, startTicket: openStart, currentTicket: floor, checkDigit: trueChk, scCheckDigitVerified: true }]
                }, dB);
                if (!res2.resolved) weightPopupAfterRule1And2++;
                else if (Number(res2.chosen.ticketNumber) !== t) wrongAutoRes++;
              }
            }
          }
        }
      }
    }
    const beforePct = Number(((ambigBefore / totalBarcodes) * 100).toFixed(2));
    const afterRule1Pct = Number(((weightPopupAfterRule1 / (weightSum || 1)) * beforePct).toFixed(2));
    const afterRule1And2Pct = Number(((weightPopupAfterRule1And2 / (weightSum || 1)) * beforePct).toFixed(2));
    return {
      totalBarcodes,
      ambigBefore,
      beforePct,
      afterRule1ConditionalPopupPct: Number(((weightPopupAfterRule1 / (weightSum || 1)) * 100).toFixed(2)),
      afterRule1OverallPct: afterRule1Pct,
      afterRule1And2ConditionalPopupPct: Number(((weightPopupAfterRule1And2 / (weightSum || 1)) * 100).toFixed(2)),
      afterRule1And2OverallPct: afterRule1And2Pct,
      wrongAutoRes
    };
  })()`);
  console.log('  SC Ambiguity Reduction Metric (49 games x 10 packs chk 0..9, Layout A+B):', JSON.stringify(scAmbigMetrics));
  check(
    scAmbigMetrics.wrongAutoRes === 0 &&
    scAmbigMetrics.afterRule1OverallPct < scAmbigMetrics.beforePct &&
    scAmbigMetrics.afterRule1And2OverallPct < scAmbigMetrics.afterRule1OverallPct,
    `SC Ambiguity measurement: before=${scAmbigMetrics.beforePct}%, Rule1=${scAmbigMetrics.afterRule1OverallPct}% (${scAmbigMetrics.afterRule1ConditionalPopupPct}% of ambig), Rule1+2=${scAmbigMetrics.afterRule1And2OverallPct}% (${scAmbigMetrics.afterRule1And2ConditionalPopupPct}% of ambig), wrongAutoRes=${scAmbigMetrics.wrongAutoRes}`
  );

  // E2E Test A: Rule 1 resolves ambiguous continuous SC scan (ticket >= curr && < packSize) -> NO popup
  await evalJs(`(() => {
    const st = window.getState();
    const s2 = st.slots.find(s => Number(s.boxNumber) === 2);
    Object.assign(s2, {
      status: 'ACTIVE', jurisdiction: 'SC', barcodePrefix: '1705', gameId: 'sc1705', gameName: 'LIGHT UP THE SEASON',
      price: 2, packSize: 150, packNumber: '002921', basePackNumber: '002921', checkDigit: '5', packCombined: '002921-5',
      scCheckDigitVerified: true, startTicket: 1, currentTicket: 50, ticketsSold: 0, scannedInEndShift: false
    });
    st.shiftStatus = 'SCANNING_END_SHIFT';
    window.processScannedBarcode('17050029210065'); // A=065 (>=50), B=006 (<50) -> Rule 1 resolves #065
  })()`);
  await sleep(250);
  const ctxRule1Res = await evalJs(`(() => ({
    choiceOpen: Boolean(document.getElementById('scTicketChoiceModal')?.open),
    curr: (window.getState().slots || []).find(s => Number(s.boxNumber) === 2)?.currentTicket,
    checkDigit: (window.getState().slots || []).find(s => Number(s.boxNumber) === 2)?.checkDigit
  }))()`);
  check(!ctxRule1Res.choiceOpen && ctxRule1Res.curr === 65 && ctxRule1Res.checkDigit === '5', `Rule 1 resolves 17050029210065 in Box #2 (curr=50) without popup -> #065, preserves checkDigit='5' (got ${JSON.stringify(ctxRule1Res)})`);

  // E2E Test B: Rule 2 resolves via dashed-verified check digit -> NO popup
  await evalJs(`(() => {
    const st = window.getState();
    const s2 = st.slots.find(s => Number(s.boxNumber) === 2);
    s2.currentTicket = 10;
    s2.scannedInEndShift = false;
    window.processScannedBarcode('17050029211015'); // A=015(chk1) & B=101(chk5), both >=10 & <150; verifiedCheck='5' -> Rule 2 picks #101!
  })()`);
  await sleep(250);
  const ctxRule2Res = await evalJs(`(() => ({
    choiceOpen: Boolean(document.getElementById('scTicketChoiceModal')?.open),
    curr: (window.getState().slots || []).find(s => Number(s.boxNumber) === 2)?.currentTicket
  }))()`);
  check(!ctxRule2Res.choiceOpen && ctxRule2Res.curr === 101, `Rule 2 resolves 17050029211015 in Box #2 (curr=10, dashed check='5') without popup -> #101 (got ${JSON.stringify(ctxRule2Res)})`);

  // E2E Test C: Continuous (unverified check digit) pack where both fit -> MUST show #scTicketChoiceModal
  await sleep(1100);
  await evalJs(`(() => {
    const st = window.getState();
    const s2 = st.slots.find(s => Number(s.boxNumber) === 2);
    s2.status = 'EMPTY'; s2.packNumber = ''; s2.packSize = 0; delete s2.scCheckDigitVerified;
    const s3 = st.slots.find(s => Number(s.boxNumber) === 3);
    Object.assign(s3, {
      status: 'ACTIVE', jurisdiction: 'SC', barcodePrefix: '1705', gameId: 'sc1705', gameName: 'LIGHT UP THE SEASON',
      price: 2, packSize: 150, packNumber: '002921', basePackNumber: '002921', checkDigit: '5', packCombined: '002921-5',
      startTicket: 1, currentTicket: 1, ticketsSold: 0, scannedInEndShift: false
    });
    delete s3.scCheckDigitVerified;
    window.processScannedBarcode('17050029211015');
  })()`);
  await sleep(250);
  const stillAmbigPopup = await evalJs(`(() => {
    const dlg = document.getElementById('scTicketChoiceModal');
    const wasOpen = Boolean(dlg?.open);
    const btn015 = dlg?.querySelector('[data-sc-ticket-choice="015"]');
    if (btn015) btn015.click();
    return { wasOpen, had015: Boolean(btn015) };
  })()`);
  await sleep(200);
  const afterStillAmbigCurr = await evalJs(`(window.getState().slots || []).find(s => Number(s.boxNumber) === 3)?.currentTicket`);
  check(stillAmbigPopup.wasOpen && stillAmbigPopup.had015 && afterStillAmbigCurr === 15, `Unverified continuous pack 17050029211015 (curr=1) still opens #scTicketChoiceModal and resolves chosen #015 (${JSON.stringify({ stillAmbigPopup, afterStillAmbigCurr })})`);

  // E2E Test D: Real #1713 (non-formula check digit '5') accepted in box & resolved cleanly
  await evalJs(`(() => {
    const st = window.getState();
    const s3 = st.slots.find(s => Number(s.boxNumber) === 3);
    s3.status = 'EMPTY'; s3.packNumber = ''; delete s3.scCheckDigitVerified;
    const s4 = st.slots.find(s => Number(s.boxNumber) === 4);
    Object.assign(s4, {
      status: 'ACTIVE', jurisdiction: 'SC', barcodePrefix: '1713', gameId: 'sc1713', gameName: '10 Times Lucky',
      price: 10, packSize: 30, packNumber: '027002', basePackNumber: '027002', checkDigit: '5', packCombined: '027002-5',
      scCheckDigitVerified: true, startTicket: 0, currentTicket: 10, ticketsSold: 0, scannedInEndShift: false
    });
    // Scan Layout B continuous #002 (wait: 025 >= 10 while 002 < 10 -> Rule 1 resolves Layout B / A; use dashed non-formula '5' -> #020 AND Layout B ambiguous at curr=0 -> Layout B preserves checkDigit '5'!)
    window.processScannedBarcode('1713-027002-5-020');
  })()`);
  await sleep(200);
  const res1713Dash = await evalJs(`(() => {
    const s4 = (window.getState().slots || []).find(s => Number(s.boxNumber) === 4);
    return { choiceOpen: Boolean(document.getElementById('scTicketChoiceModal')?.open), curr: s4?.currentTicket, checkDigit: s4?.checkDigit };
  })()`);
  await evalJs(`(() => {
    const s4 = (window.getState().slots || []).find(s => Number(s.boxNumber) === 4);
    s4.currentTicket = 22;
    s4.scannedInEndShift = false;
    // Continuous 17130270020259: A=259 (>=30), B=025 (<30) OR 17130270020025: A=025 (>=22), B=002 (<22)
    // With Layout B unresolved continuous where Layout B is resolved to #025 on an unverified pack, test Rule 1 on #1713:
    s4.checkDigit = '0'; s4.scCheckDigitVerified = false;
    window.processScannedBarcode('17130270020025'); // A=025 (>=22) vs B=002 (<22)
  })()`);
  await sleep(200);
  const res1713 = await evalJs(`(() => {
    const s4 = (window.getState().slots || []).find(s => Number(s.boxNumber) === 4);
    return {
      choiceOpen: Boolean(document.getElementById('scTicketChoiceModal')?.open),
      curr: s4?.currentTicket
    };
  })()`);
  check(
    !res1713Dash.choiceOpen && res1713Dash.curr === 20 && res1713Dash.checkDigit === '5' &&
    !res1713.choiceOpen && res1713.curr === 25,
    `#1713 non-formula check digit '5' dashed scan accepted (#020) and continuous 17130270020025 Rule-1 resolved (#025) cleanly (${JSON.stringify({ res1713Dash, res1713 })})`
  );

  // Reset test Boxes #2-#4 & shiftStatus before Box #1 full report E2E below
  await evalJs(`(() => {
    const st = window.getState();
    st.shiftStatus = 'IN_PROGRESS';
    for (const b of [2, 3, 4]) {
      const s = st.slots.find(x => Number(x.boxNumber) === b);
      if (s) Object.assign(s, { status: 'EMPTY', packNumber: '', basePackNumber: '', gameName: '', gameId: null, barcodePrefix: '', checkDigit: null, scCheckDigitVerified: false, startTicket: 0, currentTicket: 0, ticketsSold: 0, scannedInEndShift: false });
    }
  })()`);

  // E2E Flow: Sell / Sold Out / End Shift / Get Report / Day Report on Box #1 (custom game 1700, 100/pack, $5)
  const reportTotals = await evalJs(`(async () => {
    // 1. Sell 1 ticket via quick-sell button on Box #1 (#000 -> #001)
    document.querySelector('.box-card[data-box="1"]')?.click();
    await new Promise(r => setTimeout(r, 200));
    document.getElementById('btnQuickSellTicket')?.click();
    await new Promise(r => setTimeout(r, 200));
    if (document.getElementById('boxAdjustModal')?.open) {
      document.getElementById('closeBoxAdjustBtn')?.click();
      await new Promise(r => setTimeout(r, 150));
    }
    // 2. End Shift mode -> scan ticket #010 (10 sold = $50), then mark Box #1 Sold Out from End Shift Review modal (100 sold = $500) -> Get Report -> Day Report
    document.getElementById('mainShiftActionBtn')?.click();
    await new Promise(r => setTimeout(r, 200));
    window.processScannedBarcode('1700-047212-9-010');
    await new Promise(r => setTimeout(r, 200));
    const scanned10Sold = (window.getState().slots || []).find(s => Number(s.boxNumber) === 1)?.ticketsSold ?? null;
    // Open Box #1 in End Shift review modal and click Sold Out (#btnEsrMarkSoldOut) or Adjust (#btnMarkPackSoldOut)
    document.querySelector('.box-card[data-box="1"]')?.click();
    await new Promise(r => setTimeout(r, 200));
    if (document.getElementById('endShiftTicketReviewModal')?.open) {
      document.getElementById('btnEsrMarkSoldOut')?.click();
    } else if (document.getElementById('boxAdjustModal')?.open) {
      document.getElementById('btnMarkPackSoldOut')?.click();
    }
    await new Promise(r => setTimeout(r, 200));
    document.getElementById('mainShiftActionBtn')?.click();
    await new Promise(r => setTimeout(r, 250));
    document.getElementById('confConfirmBtn')?.click();
    await new Promise(r => setTimeout(r, 1700));
    const stAfter = window.getState();
    const shiftReportText = document.getElementById('shiftClosedReportSection')?.innerText || '';
    document.getElementById('navDayReport')?.click();
    await new Promise(r => setTimeout(r, 350));
    const dayText = document.getElementById('viewDayReport')?.innerText || '';
    return {
      shiftStatus: stAfter.shiftStatus,
      scanned10Sold,
      shiftHas500: shiftReportText.includes('500.00') || shiftReportText.includes('$500'),
      dayHasPack: dayText.includes('047212'),
      dayHas500: dayText.includes('500.00') || dayText.includes('$500')
    };
  })()`);
  check(
    reportTotals?.shiftStatus === 'SHIFT_ENDED' && reportTotals?.scanned10Sold === 10 && reportTotals?.shiftHas500 && reportTotals?.dayHasPack && reportTotals?.dayHas500,
    `Full SC E2E Sell -> End Shift Scan (10 sold) -> Sold Out ($500.00) -> Shift & Day Reports match (${JSON.stringify(reportTotals)})`
  );
} finally {
  try { ws?.close(); } catch {}
  try { chrome?.kill('SIGKILL'); } catch {}
  try { vite?.kill('SIGKILL'); } catch {}
  try { backend?.kill('SIGKILL'); } catch {}
  try { fs.rmSync(tempDataDir, { recursive: true, force: true }); } catch {}
  try { fs.rmSync(chromeProfileDir, { recursive: true, force: true }); } catch {}
}

console.log('\n================================================================');
console.log(`   SC STRESS & FIXES SUMMARY: Passed: ${passed}, Failed: ${failures.length}`);
console.log('================================================================\n');

if (failures.length > 0) {
  process.exit(1);
}
