import { spawn } from 'child_process';
import crypto from 'crypto';
import net from 'net';
import os from 'os';
import path from 'path';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'fs';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const REAL_SERVER_DATA = path.resolve(REPO_ROOT, 'server_data');
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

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

function makeHash(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  const h = crypto.pbkdf2Sync(pw, salt, 600000, 32, 'sha256').toString('hex');
  return `pbkdf2$sha256$600000$${salt}$${h}`;
}

async function waitForHttp(url, timeoutMs = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try {
      const r = await fetch(url);
      if (r.ok) return true;
    } catch { }
    await sleep(200);
  }
  return false;
}

console.log('================================================================');
console.log(' TEST: BARCODE INPUT RANGE LIMIT & SANITIZATION (GA + SC)       ');
console.log('================================================================\n');

// 1. Static HTML Audit on app/index.html
console.log('--- Test 1: Verify maxlength & inputmode attributes on #barcodeInput in app/index.html ---');
const html = readFileSync(path.join(REPO_ROOT, 'app/index.html'), 'utf8');
if (!html.includes('id="barcodeInput"')) throw new Error('barcodeInput missing from app/index.html');
if (!html.includes('maxlength="36"')) throw new Error('barcodeInput missing default maxlength="36" in app/index.html');
console.log('  ✓ PASS: app/index.html defines default maxlength="36" on #barcodeInput');

let passed = 0;
let total = 0;
function assert(condition, message) {
  total++;
  if (condition) {
    passed++;
    console.log(`  ✓ PASS: ${message}`);
  } else {
    console.error(`  ✗ FAIL: ${message}`);
    throw new Error(`Assertion failed: ${message}`);
  }
}

async function runBrowserTests() {
  console.log('\n--- Test 2: Isolated Browser CDP Input Sanitization & Range Validation (GA 36 / SC 80) ---');
  const tempDataDir = mkdtempSync(path.join(os.tmpdir(), 'lotto-barcode-limit-data-'));
  const tmpProfile = mkdtempSync(path.join(os.tmpdir(), 'chrome-barcode-limit-'));
  if (path.resolve(tempDataDir).toLowerCase().startsWith(REAL_SERVER_DATA.toLowerCase())) {
    throw new Error('SAFETY ABORT: tempDataDir points into real server_data!');
  }

  const gaPass = 'GaLimitPass123!';
  const scPass = 'ScLimitPass123!';
  const gaSid = 'store_ga_limit_iso';
  const scSid = 'store_sc_limit_iso';

  writeFileSync(path.join(tempDataDir, 'admin_state.json'), JSON.stringify({
    admins: [{ id: 'adm1', username: 'admin', password_hash: makeHash('AdmLimit123!'), role: 'SUPER_ADMIN', is_active: 1 }],
    adminSessions: [],
    lotteryStates: [
      { code: 'GA', name: 'Georgia', bookDigits: 7, barcodeRule: 'GA', firstTicketNumber: 1, numberingDirection: 'ASC', isActive: true },
      { code: 'SC', name: 'South Carolina', bookDigits: 6, barcodeRule: 'SC', firstTicketNumber: 1, numberingDirection: 'ASC', isActive: true }
    ],
    stores: [
      { storeId: gaSid, storeName: 'GA LIMIT TEST MART', ownerUsername: 'ga_limit', lotteryJurisdiction: 'GA', lotteryState: 'GA', totalBoxes: 65, subscriptionStatus: 'ACTIVE', documentStatus: 'APPROVED', retailerAuthStatus: 'VALID', softwareAccessStatus: 'ACTIVE', authorizationStatus: 'APPROVED', operationalStatus: 'ACTIVE' },
      { storeId: scSid, storeName: 'SC LIMIT TEST MART', ownerUsername: 'sc_limit', lotteryJurisdiction: 'SC', lotteryState: 'SC', totalBoxes: 65, subscriptionStatus: 'ACTIVE', documentStatus: 'APPROVED', retailerAuthStatus: 'VALID', softwareAccessStatus: 'ACTIVE', authorizationStatus: 'APPROVED', operationalStatus: 'ACTIVE' }
    ],
    storeUsers: [
      { id: 'u_ga', storeId: gaSid, username: 'ga_limit', email: 'ga.limit@iso.test', normalizedEmail: 'ga.limit@iso.test', fullName: 'GA Limit', passwordHash: makeHash(gaPass), role: 'STORE_OWNER', isStoreOwner: true, accountStatus: 'APPROVED', isActive: true },
      { id: 'u_sc', storeId: scSid, username: 'sc_limit', email: 'sc.limit@iso.test', normalizedEmail: 'sc.limit@iso.test', fullName: 'SC Limit', passwordHash: makeHash(scPass), role: 'STORE_OWNER', isStoreOwner: true, accountStatus: 'APPROVED', isActive: true }
    ],
    applications: [], catalog: [], ticketRequests: [], approvedTickets: [], allocations: [], auditLogs: []
  }, null, 2));

  for (const [sid, jur, name] of [[gaSid, 'GA', 'GA LIMIT TEST MART'], [scSid, 'SC', 'SC LIMIT TEST MART']]) {
    writeFileSync(path.join(tempDataDir, `pos_state_${sid}.json`), JSON.stringify({
      storeId: sid, storeName: name, lotteryJurisdiction: jur, lotteryState: jur, totalSlots: 65,
      shiftNumber: 1, shiftStatus: 'IN_PROGRESS',
      slots: Array.from({ length: 65 }, (_, i) => ({ boxNumber: i + 1, status: 'EMPTY', packNumber: null })),
      inStockInventory: [], shiftHistory: [], dayReports: [], soldOutThisShift: [], serverRevision: 1
    }, null, 2));
  }

  const apiPort = await getFreePort();
  const vitePort = await getFreePort();
  const cdpPort = await getFreePort();
  const API_URL = `http://127.0.0.1:${apiPort}`;
  const BASE_URL = `http://127.0.0.1:${vitePort}`;

  let backend = null;
  let vite = null;
  let chromeProcess = null;
  let ws = null;

  try {
    backend = spawn(process.execPath, ['server.js'], {
      cwd: REPO_ROOT,
      env: { ...process.env, PORT: String(apiPort), NO_SERVER_LISTEN: 'false', DATA_DIR: tempDataDir, IS_TEST_BACKEND: 'true', ALLOW_JSON_ONLY_STORAGE: 'true', DB_HOST: '127.0.0.1', DB_PORT: '59999', MYSQL_URL: 'mysql://nobody:nobody@127.0.0.1:59999/jackpotlo_test', DATABASE_URL: 'mysql://nobody:nobody@127.0.0.1:59999/jackpotlo_test', DB_NAME: 'jackpotlo_test' },
      stdio: 'ignore'
    });
    vite = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--port', String(vitePort), '--strictPort'], {
      cwd: REPO_ROOT,
      env: { ...process.env, VITE_PORT: String(vitePort), VITE_API_TARGET: API_URL },
      stdio: 'ignore'
    });
    assert(await waitForHttp(`${API_URL}/api/health`), 'Isolated backend ready');
    assert(await waitForHttp(`${BASE_URL}/signin`), 'Isolated Vite dev server ready');

    chromeProcess = spawn(CHROME, [
      `--remote-debugging-port=${cdpPort}`,
      `--user-data-dir=${tmpProfile}`,
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--window-size=1440,900',
      `${BASE_URL}/signin`
    ], { stdio: 'ignore' });

    let targets = null;
    for (let i = 0; i < 40; i++) {
      try {
        const res = await fetch(`http://127.0.0.1:${cdpPort}/json`);
        targets = await res.json();
        if (targets.some(t => t.type === 'page')) break;
      } catch { }
      await sleep(200);
    }

    const page = targets.find(t => t.type === 'page');
    assert(Boolean(page), 'Chrome CDP page target found');
    ws = new WebSocket(page.webSocketDebuggerUrl);

    let msgId = 1;
    const callbacks = new Map();
    ws.onmessage = (event) => {
      const data = JSON.parse(event.data);
      if (data.id && callbacks.has(data.id)) {
        callbacks.get(data.id)(data.result);
        callbacks.delete(data.id);
      }
    };
    const send = (method, params = {}) => new Promise((resolve) => {
      const id = msgId++;
      callbacks.set(id, resolve);
      ws.send(JSON.stringify({ id, method, params }));
    });
    await new Promise(r => ws.onopen = r);
    await send('Runtime.enable');
    await send('Page.enable');

    async function evaluate(expression) {
      const res = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
      if (res.exceptionDetails) {
        throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text);
      }
      return res.result?.value;
    }

    async function signInStore(identifier, password, expectedStoreId) {
      await send('Page.navigate', { url: `${BASE_URL}/signin` });
      let signInReady = false;
      for (let i = 0; i < 100; i++) {
        signInReady = await evaluate(`Boolean(document.getElementById('signin-identifier'))`).catch(() => false);
        if (signInReady) break;
        await sleep(200);
      }
      assert(signInReady === true, '/signin form mounted');
      await evaluate(`localStorage.clear(); sessionStorage.clear();`);
      await sleep(100);
      await evaluate(`(() => {
        const setVal = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        const u = document.getElementById('signin-identifier');
        const p = document.getElementById('signin-password');
        setVal.call(u, ${JSON.stringify(identifier)});
        u.dispatchEvent(new Event('input', { bubbles: true }));
        setVal.call(p, ${JSON.stringify(password)});
        p.dispatchEvent(new Event('input', { bubbles: true }));
        document.querySelector('form.auth-form button[type="submit"]')?.click();
      })()`);
      let ok = false;
      for (let i = 0; i < 40; i++) {
        ok = await evaluate(`Boolean(location.pathname.startsWith('/app') && window.state?.storeId === ${JSON.stringify(expectedStoreId)} && typeof window.processScannedBarcode === 'function')`).catch(() => false);
        if (ok) break;
        await sleep(250);
      }
      assert(ok, `Signed into POS for ${expectedStoreId}`);
      await sleep(300);
    }

    // --- GA Store Verification (maxlength="36") ---
    await signInStore('ga.limit@iso.test', gaPass, gaSid);
    const gaMaxlength = await evaluate(`document.getElementById('barcodeInput')?.getAttribute('maxlength')`);
    assert(gaMaxlength === '36', `GA store retains maxlength="36" (got ${gaMaxlength})`);

    const twentyFourDigitsTest = await evaluate(`(() => {
      const input = document.getElementById('barcodeInput');
      input.value = '168877700100108494869032';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return { val: input.value, len: input.value.length };
    })()`);
    assert(twentyFourDigitsTest.len === 24 && twentyFourDigitsTest.val === '168877700100108494869032', '24-digit barcode preserved completely');

    const pureDigitsTest = await evaluate(`(() => {
      const input = document.getElementById('barcodeInput');
      input.value = '123456789012345678901234567890999999999';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return { val: input.value, len: input.value.length };
    })()`);
    assert(pureDigitsTest.len === 30, 'Pure numbers strictly capped at 30 digits');

    const sanitizeTest = await evaluate(`(() => {
      const input = document.getElementById('barcodeInput');
      input.value = 'Hello@#$%^1910-0016624-007(142)';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return input.value;
    })()`);
    assert(sanitizeTest === '1910-0016624-007(142)', 'Invalid characters stripped cleanly');

    const gaTruncateTest = await evaluate(`(() => {
      const input = document.getElementById('barcodeInput');
      input.value = '1910-0016624-007 (142) EXTRA CHARACTERS 999999999';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return { val: input.value, len: input.value.length };
    })()`);
    assert(gaTruncateTest.len <= 36, `GA formatted input capped at 36 (got len=${gaTruncateTest.len})`);

    const boxTest = await evaluate(`(() => {
      const input = document.getElementById('barcodeInput');
      input.value = 'BOX-05-EXTRA';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return { val: input.value, len: input.value.length };
    })()`);
    assert(boxTest.len <= 10, 'Box format input length capped at 10');

    const fiveDigitsResult = await evaluate(`(() => {
      window.processScannedBarcode('12345');
      return {
        title: document.getElementById('scanActionTitle')?.textContent || '',
        stat: document.getElementById('largeStatReadout')?.textContent || ''
      };
    })()`);
    assert(fiveDigitsResult.title.includes('Incomplete barcode') && fiveDigitsResult.stat === '!', `Short 5-digit input rejected on alert banner (got ${JSON.stringify(fiveDigitsResult)})`);

    const thirtyTwoDigitsResult = await evaluate(`(() => {
      window.processScannedBarcode('12345678901234567890123456789012');
      return document.getElementById('scanActionTitle')?.textContent || '';
    })()`);
    assert(thirtyTwoDigitsResult.includes('INVALID BARCODE RANGE'), `32-digit input shows INVALID BARCODE RANGE (got ${thirtyTwoDigitsResult})`);

    const outOfRollResult = await evaluate(`(() => {
      window.processScannedBarcode('1910-0016624-450 (142)');
      return document.getElementById('scanActionTitle')?.textContent || '';
    })()`);
    assert(outOfRollResult.includes('TICKET OUT OF RANGE'), 'Alert banner shows TICKET OUT OF RANGE');

    const gaExceedsResult = await evaluate(`(() => {
      window.processScannedBarcode('1234567890123456789012345678901234567890');
      return {
        title: document.getElementById('scanActionTitle')?.textContent || '',
        stat: document.getElementById('largeStatReadout')?.textContent || ''
      };
    })()`);
    assert(gaExceedsResult.title.includes('Incomplete barcode') && gaExceedsResult.stat === '!', `GA >36-char string rejected cleanly on alert banner (got ${JSON.stringify(gaExceedsResult)})`);

    // --- SC Store Verification (maxlength="80") ---
    await signInStore('sc.limit@iso.test', scPass, scSid);
    const scMaxlength = await evaluate(`document.getElementById('barcodeInput')?.getAttribute('maxlength')`);
    assert(scMaxlength === '80', `SC store uses maxlength="80" (got ${scMaxlength})`);

    const scLongFramed = '1705 - 002921 - 5 - 069 (080) --- 0001234';
    const scInputLong = await evaluate(`(() => {
      const input = document.getElementById('barcodeInput');
      input.value = ${JSON.stringify(scLongFramed)};
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return { val: input.value, len: input.value.length };
    })()`);
    assert(scInputLong.len > 36 && scInputLong.val === scLongFramed, `SC allows >36-char formatted scanner input up to 80 chars (len=${scInputLong.len})`);

    const scPure30 = await evaluate(`(() => {
      const input = document.getElementById('barcodeInput');
      input.value = '12345678901234567890123456789099999';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return input.value.length;
    })()`);
    assert(scPure30 === 30, 'SC pure digits still capped at 30');

    const scExceeds80 = await evaluate(`(() => {
      window.processScannedBarcode('1'.repeat(85));
      return {
        title: document.getElementById('scanActionTitle')?.textContent || '',
        stat: document.getElementById('largeStatReadout')?.textContent || ''
      };
    })()`);
    assert(scExceeds80.title.includes('Incomplete barcode') && scExceeds80.stat === '!', `SC >80-char string rejected cleanly on alert banner (got ${JSON.stringify(scExceeds80)})`);

    console.log('\n================================================================');
    console.log(` ALL BARCODE INPUT RANGE LIMIT TESTS PASSED (${passed}/${total})!`);
    console.log('================================================================\n');
  } finally {
    try { ws?.close(); } catch { }
    try { chromeProcess?.kill('SIGKILL'); } catch { }
    try { vite?.kill('SIGKILL'); } catch { }
    try { backend?.kill('SIGKILL'); } catch { }
    try { rmSync(tmpProfile, { recursive: true, force: true }); } catch { }
    try { rmSync(tempDataDir, { recursive: true, force: true }); } catch { }
  }
}

runBrowserTests().catch(err => {
  console.error('Test execution failed:', err);
  process.exit(1);
});
