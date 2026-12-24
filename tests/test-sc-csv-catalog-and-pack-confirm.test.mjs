// ============================================================================
// SOUTH CAROLINA CSV CATALOG UPDATE + OPTION B PACK SIZE CONFIRMATION SUITE
// Verifies:
//   1. All 56 SC_Games_with_Prices.csv rows parse in SC (exact name, price, dashed & 14d).
//   2. 17 scratchsmarter.com non-official rows are marked with comments in src/scel.js.
//   3. 18 CSV-added + 7 repriced SC games have default packSize: null (old sizes ignored).
//   4. Georgia byte-for-byte preservation on all 25 CSV-affected numbers + GA customGames.
//   5. CSV sold math across updated SC prices (001->021 = 20 sold; 029->SOLD OUT 030 = 2).
//   6. Real /signin Chrome CDP SC E2E (isolated temp DATA_DIR, free ports, no ?bypass_login=1):
//      - First bracket scan on unknown-packSize CSV game prompts "This pack has N tickets. Correct?" (Yes/Change)
//      - Next scan + reload reuses saved SC packSize without re-prompting & computes Day Report totals
//      - 7 repriced games ignore old packSize; Change -> custom size saved by saveTicketDetailsToInStock
//        & End Shift confirmEndShiftActivation; next scan uses it
//      - Bracket vs saved mismatch prompts cleanly without silent choice (#setTicketDetailsModal & #scPackSizeConflictModal)
// ============================================================================

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const REAL_SERVER_DATA = path.resolve(REPO_ROOT, 'server_data');
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lotto-sc-csv-data-'));
const chromeProfileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lotto-sc-csv-chrome-'));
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
  findGeorgiaCatalogGameStrict,
  calculateSlotSoldTickets
} = await import('../src/data.js');
const {
  SCEL_GAMES,
  SC_CSV_ADDED_NUMBERS,
  computeScCheckDigit,
  findScelGame
} = await import('../src/scel.js');
const {
  parseStoreLotteryBarcode,
  findStoreLotteryGame
} = await import('../src/lotteryEngine.js');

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
  const hash = crypto.pbkdf2Sync(String(password), salt, 600000, 32, 'sha256').toString('hex');
  return `pbkdf2$sha256$600000$${salt}$${hash}`;
}

// Authoritative 56-game CSV dataset: [gameNumber, name, price, expectNullPackSize, priceSourceIsUnofficial]
const CSV_56_GAMES = [
  ['1578', 'Giant Jumbo Bucks', 5, true, true],
  ['1613', 'Hit $100', 2, true, true],
  ['1618', 'In the Green', 5, false, false],
  ['1626', 'Jumbo Bucks', 2, true, true],
  ['1646', 'Match 2 Win', 1, true, false],
  ['1647', 'Quick Cash', 2, false, true],
  ['1648', 'Epic Riches', 10, true, false],
  ['1649', 'Sapphire Surprise', 5, false, true],
  ['1658', 'Mighty Jumbo Bucks', 10, true, true],
  ['1660', '$100, $200 or $300!', 10, true, true],
  ['1665', '200X', 20, true, true],
  ['1666', 'Junior Jumbo Bucks', 1, true, true],
  ['1667', '3 Times Lucky', 1, false, false],
  ['1668', 'Star Power', 5, true, true],
  ['1669', 'Winning Spree', 10, true, false],
  ['1670', 'Hit $100', 2, false, false],
  ['1671', 'Hit $250', 5, false, false],
  ['1672', 'Treasure Hunt', 3, false, true],
  ['1673', 'SUPER LOTERIA™', 5, false, false],
  ['1674', 'Gold Vault Extra Play', 10, false, true],
  ['1675', 'Tic Tac Doubler', 2, false, false],
  ['1676', 'Cash Lines', 3, true, true],
  ['1677', 'Aces High', 1, true, true],
  ['1678', '7-11-21 Tripler', 2, false, false],
  ['1679', 'Fivefold Lucky', 5, false, false],
  ['1680', 'Tenfold Lucky', 10, true, true],
  ['1681', 'Lady Jumbo Bucks Crossword', 3, true, true],
  ['1682', 'Jumbo Bucks', 2, false, false],
  ['1683', 'Magnificent Jumbo Bucks', 20, true, false],
  ['1684', 'Hit $500', 10, false, false],
  ['1685', 'Hit $50', 1, false, false],
  ['1687', 'Junior Jumbo Bucks', 1, false, false],
  ['1688', 'THE PRICE IS RIGHT™', 5, true, false],
  ['1689', 'Cash Money', 10, false, false],
  ['1690', '$200,000 Payday', 5, false, false],
  ['1691', 'Big Match Bonus', 10, true, false],
  ['1692', 'Ultimate Millions', 20, true, false],
  ['1694', 'High Voltage', 5, true, false],
  ['1695', 'Triple Red 777 ($1)', 1, false, true],
  ['1696', 'Triple Red 777 ($2)', 2, false, false],
  ['1697', 'Triple Red 777 ($5)', 5, false, false],
  ['1698', 'Triple Red 777 ($10)', 10, false, false],
  ['1699', 'Giant Jumbo Bucks', 5, false, false],
  ['1700', 'Hit $500', 10, true, false],
  ['1702', 'Hit $250', 5, false, false],
  ['1703', 'Mighty Jumbo Bucks', 10, false, false],
  ['1704', 'Cookie Dough', 1, false, false],
  ['1705', 'Light Up the Season', 2, false, false],
  ['1706', 'Holiday Surprise!', 5, false, false],
  ['1707', 'Merry Multiplier', 10, false, false],
  ['1708', 'SUPER LOTERIA™', 5, false, false],
  ['1712', '5 Times Lucky', 5, false, false],
  ['1713', '10 Times Lucky', 10, false, false],
  ['1714', '25 Times Lucky', 20, false, false],
  ['1716', 'Power Spot Bingo', 3, false, false],
  ['1722', 'Lady Jumbo Bucks Crossword', 3, false, false]
];

const REPRICED_7 = new Set(['1646', '1665', '1676', '1677', '1683', '1688', '1691']);

try {
  console.log('\n================================================================');
  console.log('  SC CSV CATALOG + OPTION B PACK CONFIRMATION + GA SAFETY SUITE');
  console.log('================================================================');

  console.log('\n--- PART 1: All 56 SC CSV Games, Null PackSize Rules, & Code Comments ---');
  const pack = '012345';
  const chk = computeScCheckDigit(pack);
  const scelSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'scel.js'), 'utf8');

  let csvOk = 0;
  let unofficialCommentOk = 0;
  for (const [num, name, price, expectNullPs, isUnofficial] of CSV_56_GAMES) {
    const entry = findScelGame(num);
    const dash = parseStoreLotteryBarcode(`${num}-${pack}-${chk}-000 (059)`, [], 'SC', 'store_anish');
    const cont = parseStoreLotteryBarcode(`${num}${pack}${chk}005`, [], 'SC', 'store_anish');
    const ok = Boolean(
      entry &&
      entry.name === name &&
      entry.price === price &&
      (expectNullPs ? entry.packSize === null : Number(entry.packSize) > 0) &&
      dash?.isValid === true &&
      dash?.gameNumber === num &&
      dash?.gameName === name &&
      dash?.price === price &&
      dash?.bracketPackSize === 60 &&
      cont?.isValid === true &&
      cont?.gameNumber === num &&
      cont?.gameName === name &&
      cont?.price === price
    );
    if (ok) csvOk++;
    else check(false, `CSV game ${num} (${name} $${price}) mismatch`);

    if (isUnofficial) {
      const re = new RegExp(`gameNumber:\\s*'${num}'[^\\n]*scratchsmarter\\.com`, 'i');
      if (re.test(scelSrc)) unofficialCommentOk++;
      else check(false, `Missing scratchsmarter.com comment on SC game ${num}`);
    }
  }
  check(csvOk === 56, `All 56 CSV SC games parse accurately (dashed, continuous, bracketPackSize=60) (${csvOk}/56)`);
  check(unofficialCommentOk === 17, `All 17 scratchsmarter.com rows have non-official source comment in src/scel.js (${unofficialCommentOk}/17)`);
  check(SC_CSV_ADDED_NUMBERS.size === 18, `SC_CSV_ADDED_NUMBERS tracks all 18 added SC games (${SC_CSV_ADDED_NUMBERS.size})`);

  // Verify SC customGames overrides packSize: null cleanly
  for (const num of REPRICED_7) {
    const baseEntry = findScelGame(num);
    const resolvedWithCustom = findStoreLotteryGame(num, [{ gameNumber: num, name: baseEntry.name, price: baseEntry.price, packSize: 100, jurisdiction: 'SC' }], 'SC', 'store_anish');
    check(
      baseEntry.packSize === null && resolvedWithCustom?.packSize === 100,
      `Repriced SC #${num} defaults packSize=null and accepts SC customGames override=100`
    );
  }

  console.log('\n--- PART 2: Georgia Preservation Across All 25 Affected Game Numbers ---');
  const GA_SHARED_BASELINE = new Map([
    ['1648', ['EPIC RICHES', 10, 30]],
    ['1658', ['PLAYERS CLUB', 10, 30]],
    ['1660', ['$100 $200 OR $300', 10, 30]],
    ['1665', ['200X', 20, 15]],
    ['1669', ['WINNING SPREE', 10, 30]],
    ['1672', ['TREASURE HUNT', 3, 100]],
    ['1680', ['TENFOLD LUCKY', 10, 30]],
    ['1683', ['MAGNIFICENT JUMBO BUCKS', 20, 15]],
    ['1688', ['LUCKY 7S', 5, 60]],
    ['1691', ['BIG MATCH BONUS', 10, 30]],
    ['1692', ['ULTIMATE MILLIONS', 20, 30]]
  ]);
  const SC_LEGACY_REPRICED_SC_ONLY = new Set(['1646', '1676', '1677']);
  const gaNumbersChecked = Array.from(new Set([...SC_CSV_ADDED_NUMBERS, ...REPRICED_7]));
  let gaVerified = 0;
  for (const gNum of gaNumbersChecked) {
    const expectedShared = GA_SHARED_BASELINE.get(gNum);
    const isLegacyScOnly = SC_LEGACY_REPRICED_SC_ONLY.has(gNum);
    const gaStrict = findGeorgiaCatalogGameStrict(gNum, []);
    const gaStoreGame = findStoreLotteryGame(gNum, [], 'GA', 'store_amigo');
    const gaCont = parseStoreLotteryBarcode(`${gNum}0012345005`, [], 'GA', 'store_amigo');
    const gaRejectSc = parseStoreLotteryBarcode(`${gNum}-012345-${chk}-005`, [], 'GA', 'store_amigo');
    const gaCustom = [{ id: `ga_${gNum}`, gameNumber: gNum, barcodePrefix: gNum, name: `GA CUSTOM ${gNum}`, price: 5, packSize: 60, jurisdiction: 'GA' }];
    const gaWithCustom = parseStoreLotteryBarcode(`${gNum}-0012345-005`, gaCustom, 'GA', 'store_amigo');

    const matchesEmpty = expectedShared
      ? (gaStrict?.name === expectedShared[0] && gaStrict?.price === expectedShared[1] && gaStrict?.packSize === expectedShared[2] &&
         gaStoreGame?.name === expectedShared[0] && gaCont?.gameName === expectedShared[0] && gaCont?.price === expectedShared[1] &&
         gaCont?.isValid === true && gaCont?.packNumber === '0012345')
      : (isLegacyScOnly
          ? (gaStrict === null && gaStoreGame === null && gaCont?.isValid === false && gaCont?.wrongJurisdiction === true)
          : (gaStrict === null && gaStoreGame === null && gaCont?.game === null && gaCont?.isValid === true && gaCont?.packNumber === '0012345'));

    const expectedCustomName = SC_CSV_ADDED_NUMBERS.has(gNum)
      ? `GA CUSTOM ${gNum}`
      : (expectedShared ? expectedShared[0] : `GA CUSTOM ${gNum}`);
    const expectedCustomPrice = SC_CSV_ADDED_NUMBERS.has(gNum)
      ? 5
      : (expectedShared ? expectedShared[1] : 5);
    const expectedCustomPack = SC_CSV_ADDED_NUMBERS.has(gNum)
      ? 60
      : (expectedShared ? expectedShared[2] : 60);
    const matchesCustom = isLegacyScOnly
      ? (gaWithCustom?.isValid === false && gaWithCustom?.wrongJurisdiction === true)
      : (gaWithCustom?.isValid === true && gaWithCustom?.gameName === expectedCustomName && gaWithCustom?.price === expectedCustomPrice && gaWithCustom?.packSize === expectedCustomPack);

    const ok = Boolean(
      matchesEmpty &&
      matchesCustom &&
      (gaCont?.jurisdiction || gaCont?.expectedJurisdiction) === 'GA' &&
      (gaCont?.isCollision === false || gaCont?.isCollision === undefined) &&
      gaRejectSc?.isValid === false &&
      gaRejectSc?.wrongJurisdiction === true
    );
    if (ok) gaVerified++;
    else check(false, `Georgia preservation failed on #${gNum}`);
  }
  check(gaVerified === 25, `All 25 CSV-affected numbers preserve exact GA catalog, customGames, 7-digit packs, and SC rejection (${gaVerified}/25)`);

  console.log('\n--- PART 3: Sold Math Verification on Repriced / Updated SC Games ---');
  for (const [price, packSize, open, close, soldOut, expSold] of [
    [1, 300, 1, 21, false, 20],
    [3, 100, 1, 21, false, 20],
    [5, 60, 1, 21, false, 20],
    [10, 30, 1, 21, false, 20],
    [20, 30, 1, 21, false, 20],
    [10, 30, 29, 30, true, 1]
  ]) {
    const qty = calculateSlotSoldTickets({ jurisdiction: 'SC', packSize, price, startTicket: open, currentTicket: close, isSoldOut: soldOut, status: soldOut ? 'SOLD_OUT' : 'ACTIVE' });
    check(qty === expSold && qty * price === expSold * price, `SC $${price} (${packSize}-pack) ${open}->${close}${soldOut ? ' SOLD_OUT' : ''} = ${qty} tix ($${qty * price})`);
  }

  console.log('\n--- PART 4: Real /signin Chrome CDP SC E2E (Option B + Mismatch + Persist) ---');
  const apiPort = await getFreePort();
  const vitePort = await getFreePort();
  const cdpPort = await getFreePort();
  const API_URL = `http://127.0.0.1:${apiPort}`;
  const BASE_URL = `http://127.0.0.1:${vitePort}`;
  const scPass = `ScCsv_${crypto.randomBytes(6).toString('hex')}!9`;

  const adminState = {
    admins: [{
      id: 'adm_sc_csv',
      username: 'admin',
      password_hash: makePbkdf2Hash(`Adm_${crypto.randomBytes(6).toString('hex')}!9`),
      full_name: 'Platform Admin',
      email: 'admin@iso.test',
      role: 'SUPER_ADMIN',
      is_active: 1
    }],
    stores: [{
      storeId: 'store_sc_csv_test',
      storeName: 'SC CSV CONFIRM TEST MART',
      ownerUsername: 'sc_csv_owner',
      ownerEmail: 'sc_csv@example.com',
      retailerNumber: 'SC-771199',
      address: '200 Gervais St, Columbia, SC 29201',
      phone: '(803) 555-0144',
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
      id: 'usr_sc_csv_owner',
      storeId: 'store_sc_csv_test',
      username: 'sc_csv_owner',
      email: 'sc_csv@example.com',
      normalizedEmail: 'sc_csv@example.com',
      fullName: 'SC CSV Owner',
      role: 'Owner',
      accountStatus: 'APPROVED',
      isActive: true,
      passwordHash: makePbkdf2Hash(scPass)
    }],
    applications: [], catalog: [], approvedTickets: [], ticketRequests: [],
    allocations: [], auditLogs: [], feedback: [], pendingSignups: [], paymentTransactions: [],
    lotteryStates: [
      { code: 'GA', name: 'Georgia', bookDigits: 7, barcodeRule: 'GA', isActive: true },
      { code: 'SC', name: 'South Carolina', bookDigits: 6, barcodeRule: 'SC', isActive: true }
    ]
  };
  const initialPos = {
    storeId: 'store_sc_csv_test',
    storeName: 'SC CSV CONFIRM TEST MART',
    storeAddress: '200 Gervais St, Columbia, SC 29201',
    retailerNumber: 'SC-771199',
    totalSlots: 65,
    lotteryJurisdiction: 'SC',
    lotteryState: 'SC',
    shiftNumber: 1,
    shiftStatus: 'IN_PROGRESS',
    shiftStartedAt: new Date().toISOString(),
    cashierName: 'SC CSV Owner',
    settings: { storeName: 'SC CSV CONFIRM TEST MART', storeAddress: '200 Gervais St, Columbia, SC 29201', cashierName: 'SC CSV Owner', reportEmail: 'sc_csv@example.com', openingFloat: 100 },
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
  };
  fs.writeFileSync(path.join(tempDataDir, 'admin_state.json'), JSON.stringify(adminState, null, 2));
  fs.writeFileSync(path.join(tempDataDir, 'pos_state_store_sc_csv_test.json'), JSON.stringify(initialPos, null, 2));

  let backend = null;
  let vite = null;
  let chrome = null;
  let ws = null;

  try {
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
    assert.equal(await waitForHttp(`${API_URL}/api/health`), true, 'API healthy');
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
        pageTarget = targets.find((t) => t.type === 'page');
        if (pageTarget) break;
      } catch {}
      await sleep(250);
    }
    assert.ok(pageTarget, 'CDP target connected');

    ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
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
      if (res?.exceptionDetails) throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text);
      return res?.result?.value;
    };
    const waitForCond = async (jsExpr, timeoutMs = 20000) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const val = await evalJs(jsExpr);
        if (val) return val;
        await sleep(150);
      }
      return false;
    };
    await send('Runtime.enable');

    // Sign in via real /signin
    await waitForCond(`Boolean(document.querySelector('#signin-identifier, #signin-username, input[type="email"], input[type="text"]'))`);
    await evalJs(`(() => {
      const u = document.querySelector('#signin-identifier, #signin-username, input[type="email"], input[type="text"]');
      const p = document.querySelector('#signin-password, input[type="password"]');
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(u, 'sc_csv_owner');
      u.dispatchEvent(new Event('input', { bubbles: true }));
      setter.call(p, ${JSON.stringify(scPass)});
      p.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('button[type="submit"]').click();
    })()`);
    await waitForCond(`Boolean(document.getElementById('barcodeInput') && typeof window.processScannedBarcode === 'function')`);
    const jur = await evalJs(`window.getState?.()?.lotteryJurisdiction`);
    check(jur === 'SC', `Logged into real /signin SC store cleanly (jur=${jur})`);

    // Scenario A1: Scan CSV-added #1578 with bracket (059) -> Option B "This pack has 60 tickets. Correct?" Yes/Change
    const chk1578_1 = computeScCheckDigit('000001');
    await evalJs(`window.processScannedBarcode('1578-000001-${chk1578_1}-000 (059)')`);
    await sleep(250);
    const promptState = await evalJs(`(() => {
      const dlg = document.getElementById('setTicketDetailsModal');
      const box = document.getElementById('scPackSizePromptBox');
      return {
        open: Boolean(dlg?.open),
        pending: dlg?.dataset?.scPackPromptPending || '',
        promptVisible: Boolean(box && box.style.display !== 'none'),
        promptText: document.getElementById('scPackSizePromptText')?.textContent?.trim() || '',
        yesText: document.getElementById('btnScPackPromptYes')?.textContent?.trim() || '',
        changeText: document.getElementById('btnScPackPromptChange')?.textContent?.trim() || '',
        savedHidden: document.getElementById('btnScPackPromptSaved')?.style?.display === 'none',
        tixVal: document.getElementById('setBoxPackTicketsInput')?.value || '',
        nameVal: document.getElementById('setBoxGameNameInput')?.value || ''
      };
    })()`);
    check(
      promptState.open && promptState.pending === 'confirm' && promptState.promptVisible &&
      promptState.promptText === 'This pack has 60 tickets. Correct?' &&
      promptState.yesText === 'Yes' && promptState.changeText === 'Change' &&
      promptState.savedHidden && promptState.tixVal === '60' && promptState.nameVal === 'Giant Jumbo Bucks',
      `SC CSV #1578 bracket (059) prompts "This pack has 60 tickets. Correct?" with Yes/Change (${JSON.stringify(promptState)})`
    );

    // Clicking Next before confirming Yes/Change stays blocked cleanly
    await evalJs(`document.getElementById('btnTicketDetailsNext')?.click()`);
    await sleep(150);
    const blockedBeforeYes = await evalJs(`Boolean(document.getElementById('setTicketDetailsModal')?.open)`);
    check(blockedBeforeYes, 'Cannot save #setTicketDetailsModal before answering pack-size confirmation');

    // Click Yes -> clears pending, saves 60 to customGames, then Add to In-Stock
    await evalJs(`document.getElementById('btnScPackPromptYes')?.click()`);
    await sleep(150);
    const afterYesPrompt = await evalJs(`(() => {
      const dlg = document.getElementById('setTicketDetailsModal');
      const res = {
        pendingAfterYes: dlg?.dataset?.scPackPromptPending || '',
        custom1578: (window.getState?.()?.customGames || []).find(g => g.barcodePrefix === '1578' || g.gameNumber === '1578') || null
      };
      document.getElementById('btnTicketDetailsNext')?.click();
      return res;
    })()`);
    await sleep(250);
    check(
      afterYesPrompt.pendingAfterYes === '' && Number(afterYesPrompt.custom1578?.packSize) === 60 && afterYesPrompt.custom1578?.jurisdiction === 'SC',
      `Clicking Yes saves packSize=60 to SC customGames (${JSON.stringify(afterYesPrompt)})`
    );

    // Scan #1 of pack 000002 (continuous NO bracket) -> pre-fills saved packSize=60 without prompt; Add to In-Stock; Scan #2 -> #setBoxModal -> Box 1!
    const chk1578_2 = computeScCheckDigit('000002');
    await evalJs(`window.processScannedBarcode('1578000002${chk1578_2}001')`);
    await sleep(200);
    const second1578Details = await evalJs(`(() => ({
      detailsOpen: Boolean(document.getElementById('setTicketDetailsModal')?.open),
      promptHidden: document.getElementById('scPackSizePromptBox')?.style?.display === 'none',
      tixVal: document.getElementById('setBoxPackTicketsInput')?.value || ''
    }))()`);
    check(
      second1578Details.detailsOpen && second1578Details.promptHidden && second1578Details.tixVal === '60',
      `Second #1578 scan without bracket pre-fills saved 60 tickets and skips prompt (${JSON.stringify(second1578Details)})`
    );
    await evalJs(`document.getElementById('btnTicketDetailsNext')?.click()`);
    await sleep(200);
    await evalJs(`window.processScannedBarcode('1578000002${chk1578_2}001')`);
    await sleep(200);
    const second1578SetBox = await evalJs(`(() => ({
      setBoxOpen: Boolean(document.getElementById('setBoxModal')?.open),
      step2Cnt: document.getElementById('step2TicketsCountDisplay')?.textContent?.trim() || ''
    }))()`);
    check(
      second1578SetBox.setBoxOpen && second1578SetBox.step2Cnt.startsWith('60 tickets'),
      `Scan #2 of #1578 opens #setBoxModal with 60 tickets (${JSON.stringify(second1578SetBox)})`
    );
    await evalJs(`(() => {
      const inp = document.getElementById('setBoxNumberInput');
      if (inp) {
        inp.value = '1';
        inp.dispatchEvent(new Event('input', { bubbles: true }));
      }
      document.getElementById('btnSetBoxConfirm')?.click();
    })()`);
    await sleep(250);
    await evalJs(`document.getElementById('btnSetBoxSuccessDone')?.click()`);
    await sleep(250);

    // Reload browser (flush + verify customGames & Box 1 packSize=60 persist across server round-trip)
    await send('Page.reload', { ignoreCache: false });
    await waitForCond(`Boolean(document.getElementById('barcodeInput') && typeof window.processScannedBarcode === 'function')`);
    const postReload = await evalJs(`(() => {
      const st = window.getState();
      const s1 = (st.slots || []).find(s => Number(s.boxNumber) === 1);
      const cg = (st.customGames || []).find(g => g.barcodePrefix === '1578' || g.gameNumber === '1578');
      return { packSizeSlot: s1?.packSize, startTix: s1?.startTicket, customPackSize: cg?.packSize };
    })()`);
    check(
      Number(postReload.packSizeSlot) === 60 && Number(postReload.customPackSize) === 60 && Number(postReload.startTix) === 1,
      `SC customGames & Box 1 packSize=60 survive browser reload (${JSON.stringify(postReload)})`
    );

    // End Shift -> scan ticket #021 on Box 1 -> 20 tickets * $5 = $100 -> Get Report -> Day Report
    await evalJs(`document.getElementById('mainShiftActionBtn')?.click()`);
    await sleep(200);
    await evalJs(`window.processScannedBarcode('1578000002${chk1578_2}021')`);
    await sleep(200);
    await evalJs(`document.getElementById('mainShiftActionBtn')?.click()`);
    await sleep(200);
    await evalJs(`document.getElementById('confConfirmBtn')?.click()`);
    await waitForCond(`window.getState?.()?.shiftStatus === 'SHIFT_ENDED'`, 12000);
    await sleep(300);
    const report1578 = await evalJs(`(() => {
      const h = window.getState().shiftHistory?.slice(-1)[0] || {};
      const shiftSubtotal = document.getElementById('repDocSubtotal')?.textContent?.trim() || '';
      const shiftTableText = (document.getElementById('repDocTableBody1')?.innerText || '') + ' ' + (document.getElementById('repDocTableBody2')?.innerText || '');
      document.getElementById('navDayReport')?.click();
      return {
        shiftSold: h.totalSold ?? h.totalTickets ?? h.ticketsSold ?? h.totalTicketsSold ?? null,
        shiftRev: h.totalSales ?? h.totalSalesRevenue ?? h.revenue ?? null,
        shiftKeys: Object.keys(h),
        shiftSubtotal,
        shiftHasPack: shiftTableText.includes('000002') && shiftTableText.includes('100.00'),
        dayText: document.getElementById('viewDayReport')?.innerText || ''
      };
    })()`);
    check(
      report1578.shiftSubtotal === '$100.00' && report1578.shiftHasPack &&
      report1578.dayText.includes('000002') && report1578.dayText.includes('100.00'),
      `#1578 Shift & Day Report match 20 tix * $5 = $100 (${JSON.stringify({ sold: report1578.shiftSold, rev: report1578.shiftRev, sub: report1578.shiftSubtotal })})`
    );

    // Scenario B: Start new shift; Repriced #1646 ($1 Match 2 Win) ignores old 60, lets user Change -> 150 via saveTicketDetailsToInStock;
    // Also Repriced #1688 ($5 THE PRICE IS RIGHT™) staged in Box 2 during End Shift saves packSize via confirmEndShiftActivation!
    await evalJs(`(() => {
      document.getElementById('navSellCounter')?.click();
      document.getElementById('mainShiftActionBtn')?.click();
    })()`);
    await sleep(250);
    const chk1646_1 = computeScCheckDigit('000001');
    await evalJs(`window.processScannedBarcode('1646-000001-${chk1646_1}-000 (099)')`);
    await sleep(200);
    const repriced1646Prompt = await evalJs(`(() => {
      const box = document.getElementById('scPackSizePromptBox');
      const activePill = document.querySelector('.set-box-price-pill.active')?.getAttribute('data-price') || '';
      const customInp = document.getElementById('setBoxPriceInput')?.value || '';
      return {
        open: Boolean(document.getElementById('setTicketDetailsModal')?.open),
        text: document.getElementById('scPackSizePromptText')?.textContent?.trim() || '',
        promptVisible: Boolean(box && box.style.display !== 'none'),
        tixValBefore: document.getElementById('setBoxPackTicketsInput')?.value || '',
        priceVal: activePill || customInp
      };
    })()`);
    check(
      repriced1646Prompt.open && repriced1646Prompt.promptVisible &&
      repriced1646Prompt.text === 'This pack has 100 tickets. Correct?' &&
      repriced1646Prompt.tixValBefore === '100' && repriced1646Prompt.priceVal === '1',
      `Repriced #1646 ignores old packSize=60 and asks bracket 100 tickets at $1 (${JSON.stringify(repriced1646Prompt)})`
    );

    // Click Change -> enter 150 -> click Add to In-Stock (saveTicketDetailsToInStock)
    await evalJs(`(() => {
      document.getElementById('btnScPackPromptChange')?.click();
      const inp = document.getElementById('setBoxPackTicketsInput');
      if (inp) {
        inp.value = '150';
        inp.dispatchEvent(new Event('input', { bubbles: true }));
      }
      document.getElementById('btnTicketDetailsNext')?.click();
    })()`);
    await sleep(250);
    const chk1646_2 = computeScCheckDigit('000002');
    await evalJs(`window.processScannedBarcode('1646-000002-${chk1646_2}-001')`);
    await sleep(200);
    const afterChange1646 = await evalJs(`(() => {
      const res = {
        customPs: (window.getState()?.customGames || []).find(g => g.barcodePrefix === '1646' || g.gameNumber === '1646')?.packSize || null,
        detailsOpen: Boolean(document.getElementById('setTicketDetailsModal')?.open),
        promptHidden: document.getElementById('scPackSizePromptBox')?.style?.display === 'none',
        tixVal: document.getElementById('setBoxPackTicketsInput')?.value || ''
      };
      document.getElementById('btnCancelTicketDetails')?.click();
      return res;
    })()`);
    check(
      Number(afterChange1646.customPs) === 150 && afterChange1646.detailsOpen && afterChange1646.promptHidden && afterChange1646.tixVal === '150',
      `Change -> 150 saved by saveTicketDetailsToInStock; next #1646 scan skips prompt & pre-fills 150 tix (${JSON.stringify(afterChange1646)})`
    );
    await sleep(150);

    // Repriced #1688 staged in End Shift Box 2 -> confirmEndShiftActivation saves customGames packSize=30
    const chk1688_1 = computeScCheckDigit('000003');
    await evalJs(`(() => {
      document.getElementById('mainShiftActionBtn')?.click();
    })()`);
    await sleep(200);
    await evalJs(`(() => {
      const st = window.getState();
      const s2 = st.slots.find(s => Number(s.boxNumber) === 2);
      Object.assign(s2, {
        status: 'ACTIVE', needsActivation: true, jurisdiction: 'SC',
        barcodePrefix: '1688', gameId: 'sc1688', gameName: 'THE PRICE IS RIGHT™',
        price: 5, packNumber: '000003', basePackNumber: '000003', checkDigit: '${chk1688_1}',
        packCombined: '000003-${chk1688_1}', packSize: null, startTicket: 0, currentTicket: 0,
        pendingEndShiftBarcode: '1688-000003-${chk1688_1}-000 (029)'
      });
      window.__activatingEndShiftSlot = s2;
      window.openSetTicketDetailsModal('1688-000003-${chk1688_1}-000 (029)');
    })()`);
    await sleep(200);
    const endShiftPrompt1688 = await evalJs(`(() => {
      const box = document.getElementById('scPackSizePromptBox');
      return {
        open: Boolean(document.getElementById('setTicketDetailsModal')?.open),
        promptVisible: Boolean(box && box.style.display !== 'none'),
        text: document.getElementById('scPackSizePromptText')?.textContent?.trim() || ''
      };
    })()`);
    check(
      endShiftPrompt1688.open && endShiftPrompt1688.promptVisible && endShiftPrompt1688.text === 'This pack has 30 tickets. Correct?',
      `End Shift staged activation on repriced #1688 prompts bracket 30 tickets (${JSON.stringify(endShiftPrompt1688)})`
    );
    await evalJs(`(() => {
      document.getElementById('btnScPackPromptYes')?.click();
      document.getElementById('btnTicketDetailsNext')?.click();
    })()`);
    await sleep(250);
    const afterEs1688 = await evalJs(`(() => {
      const st = window.getState();
      const s2 = st.slots.find(s => Number(s.boxNumber) === 2);
      const cg = (st.customGames || []).find(g => g.barcodePrefix === '1688' || g.gameNumber === '1688');
      return { s2PackSize: s2?.packSize, cgPackSize: cg?.packSize, s2Active: s2?.status === 'ACTIVE' && !s2?.needsActivation };
    })()`);
    check(
      Number(afterEs1688.s2PackSize) === 30 && Number(afterEs1688.cgPackSize) === 30 && afterEs1688.s2Active,
      `confirmEndShiftActivation saved repriced #1688 packSize=30 into Box 2 & SC customGames (${JSON.stringify(afterEs1688)})`
    );

    // Scenario C: Bracket vs Saved mismatch NEVER silently picks:
    // C1) In #setTicketDetailsModal (End Shift new scan of #1705 saved=150 with bracket 059=60)
    await evalJs(`window.processScannedBarcode('1705-002921-5-000 (059)')`);
    await sleep(250);
    const mismatchDetails = await evalJs(`(() => {
      const dlg = document.getElementById('setTicketDetailsModal');
      return {
        open: Boolean(dlg?.open),
        pending: dlg?.dataset?.scPackPromptPending || '',
        msg: document.getElementById('scPackSizePromptText')?.textContent?.trim() || '',
        savedBtn: document.getElementById('btnScPackPromptSaved')?.textContent?.trim() || '',
        bracketBtn: document.getElementById('btnScPackPromptYes')?.textContent?.trim() || '',
        changeBtn: document.getElementById('btnScPackPromptChange')?.textContent?.trim() || ''
      };
    })()`);
    check(
      mismatchDetails.open && mismatchDetails.pending === 'conflict' &&
      mismatchDetails.msg.includes('150') && mismatchDetails.msg.includes('60') &&
      mismatchDetails.savedBtn === 'Use saved (150)' && mismatchDetails.bracketBtn === 'Use barcode (60)' && mismatchDetails.changeBtn === 'Change',
      `Bracket vs saved mismatch inside #setTicketDetailsModal shows both options (${JSON.stringify(mismatchDetails)})`
    );
    await evalJs(`document.getElementById('btnCancelTicketDetails')?.click()`);
    await sleep(150);

    // C2) On existing Box #3 pack (#1705, saved=150) scanned with bracket (049) on #010 -> bracketPackSize = 10+49+1 = 60 -> #scPackSizeConflictModal opens without auto-picking
    await evalJs(`(() => {
      const st = window.getState();
      const s3 = st.slots.find(s => Number(s.boxNumber) === 3);
      Object.assign(s3, {
        status: 'ACTIVE', needsActivation: false, jurisdiction: 'SC',
        barcodePrefix: '1705', gameId: 'sc1705', gameName: 'Light Up the Season',
        price: 2, packSize: 150, packNumber: '002921', basePackNumber: '002921',
        checkDigit: '5', packCombined: '002921-5', scCheckDigitVerified: true,
        startTicket: 1, currentTicket: 1, ticketsSold: 0, scannedInEndShift: false
      });
      window.processScannedBarcode('1705-002921-5-010 (049)');
    })()`);
    await sleep(250);
    const conflictModal = await evalJs(`(() => {
      const m = document.getElementById('scPackSizeConflictModal');
      return {
        open: Boolean(m?.open),
        msg: document.getElementById('scPackSizeConflictMsg')?.textContent?.trim() || '',
        savedBtn: document.getElementById('btnScConflictKeepSaved')?.textContent?.trim() || '',
        bracketBtn: document.getElementById('btnScConflictUseBracket')?.textContent?.trim() || '',
        s3TicketStill: window.getState().slots.find(s => Number(s.boxNumber) === 3)?.currentTicket
      };
    })()`);
    check(
      conflictModal.open && conflictModal.msg.includes('150') && conflictModal.msg.includes('60') &&
      conflictModal.savedBtn === 'Use saved (150)' && conflictModal.bracketBtn === 'Use barcode (60)' &&
      conflictModal.s3TicketStill === 1,
      `Active-box bracket mismatch opens #scPackSizeConflictModal without auto-picking (${JSON.stringify(conflictModal)})`
    );

    // Choose barcode (60) -> applies scan #010 and updates slot/customGames to 60
    await evalJs(`document.getElementById('btnScConflictUseBracket')?.click()`);
    await sleep(250);
    const afterConflictChoice = await evalJs(`(() => {
      const st = window.getState();
      const s3 = st.slots.find(s => Number(s.boxNumber) === 3);
      return {
        modalClosed: !document.getElementById('scPackSizeConflictModal')?.open,
        s3PackSize: s3?.packSize,
        s3Ticket: s3?.currentTicket,
        cgPackSize: (st.customGames || []).find(g => g.barcodePrefix === '1705' || g.gameNumber === '1705')?.packSize || null
      };
    })()`);
    check(
      afterConflictChoice.modalClosed && Number(afterConflictChoice.s3PackSize) === 60 &&
      afterConflictChoice.s3Ticket === 10 && Number(afterConflictChoice.cgPackSize) === 60,
      `Choosing "Use barcode (60)" updates slot + SC customGames to 60 and completes scan #010 (${JSON.stringify(afterConflictChoice)})`
    );
  } finally {
    try { ws?.close(); } catch {}
    try { chrome?.kill('SIGKILL'); } catch {}
    try { vite?.kill('SIGKILL'); } catch {}
    try { backend?.kill('SIGKILL'); } catch {}
  }
} finally {
  try { fs.rmSync(tempDataDir, { recursive: true, force: true }); } catch {}
  try { fs.rmSync(chromeProfileDir, { recursive: true, force: true }); } catch {}
}

console.log(`\nSC CSV + PACK CONFIRM SUMMARY: ${passed} passed, ${failures.length} failed.`);
if (failures.length > 0) process.exit(1);
