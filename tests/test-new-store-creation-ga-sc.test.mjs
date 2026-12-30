// ============================================================================
// NEW STORE CREATION (GA + SC) — COMPREHENSIVE ISOLATED API & BROWSER E2E TEST
// Covers:
//   - State required everywhere (landing, in-app modal, admin approve, /signup, APIs)
//   - No hardcoded 'GA' fallback; no Amigo/other-store data leaks on new stores
//   - Owner permission (isStoreOwner + lotto_stores_list) on fresh browser /signin + offline
//   - Box count unified: default 65, max 100 everywhere (signup, approval, session, configure-ticket, barcode, UI)
//   - configureTicketOnDB sends gameName (no 400 error)
//   - Retailer Auth PENDING_VERIFICATION note in Admin & clear POS notice/block instead of silent 0
//   - Both /signup & Application+Approval for GA and SC stores, cross-state rejection, sell/Sold Out/End Shift/Reports/Manual Edit
//   - Existing store_amigo & store_anish records untouched
// Zero ?bypass_login=1, throwaway passwords only, real server_data untouched.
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

function assertSafeTempDataDir(dirPath) {
  const resolved = path.resolve(dirPath);
  assert.notEqual(
    resolved.toLowerCase(),
    REAL_SERVER_DATA.toLowerCase(),
    'SAFETY GUARD: Test DATA_DIR must NEVER point at real server_data!'
  );
  assert.ok(!resolved.toLowerCase().startsWith(REAL_SERVER_DATA.toLowerCase()), 'Test DATA_DIR must stay outside server_data');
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

const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lotto-newstore-ga-sc-data-'));
const chromeProfileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lotto-newstore-ga-sc-chrome-'));
assertSafeTempDataDir(tempDataDir);

if (process.env.DATA_DIR && path.resolve(process.env.DATA_DIR).toLowerCase() === REAL_SERVER_DATA.toLowerCase()) {
  throw new Error('SAFETY ABORT: process.env.DATA_DIR points at real server_data!');
}

let backend = null;
let vite = null;
let chrome = null;
let ws = null;
let passed = 0;

function pass(msg) {
  passed++;
  console.log(`  PASS: ${msg}`);
}

try {
  const apiPort = await getFreePort();
  const vitePort = await getFreePort();
  const cdpPort = await getFreePort();
  const API_URL = `http://127.0.0.1:${apiPort}`;
  const BASE_URL = `http://127.0.0.1:${vitePort}`;

  const adminPass = `Adm_${crypto.randomBytes(6).toString('hex')}!9`;
  const amigoPass = `Amg_${crypto.randomBytes(6).toString('hex')}!9`;
  const anishPass = `Ans_${crypto.randomBytes(6).toString('hex')}!9`;
  const pwSignupGa = `Sga_${crypto.randomBytes(6).toString('hex')}!9`;
  const pwSignupSc = `Ssc_${crypto.randomBytes(6).toString('hex')}!9`;
  const pwAppGa = `Aga_${crypto.randomBytes(6).toString('hex')}!9`;
  const pwAppSc = `Asc_${crypto.randomBytes(6).toString('hex')}!9`;

  const seededAdminState = {
    admins: [{
      id: 'adm_iso_1',
      username: 'admin',
      password_hash: makePbkdf2Hash(adminPass),
      full_name: 'Platform Administrator',
      email: 'admin@iso.test',
      role: 'SUPER_ADMIN',
      is_active: 1
    }],
    stores: [
      {
        storeId: 'store_amigo',
        storeName: 'AMIGO FOOD MART',
        ownerUsername: 'amigo',
        ownerEmail: 'amigo.iso@example.com',
        retailerNumber: 'GA-89412',
        address: '2300 MOODY RD WARNER ROBINS, GA, 31088',
        phone: '(478) 923-4567',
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
        storeId: 'store_anish',
        storeName: 'ANISH STORE',
        ownerUsername: 'anish',
        ownerEmail: 'anish.iso@example.com',
        retailerNumber: 'SC-ANISH01',
        address: 'South Carolina, USA',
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
        id: 'usr_amigo_iso',
        storeId: 'store_amigo',
        username: 'amigo',
        email: 'amigo.iso@example.com',
        normalizedEmail: 'amigo.iso@example.com',
        fullName: 'Amigo Owner',
        role: 'Owner',
        accountStatus: 'APPROVED',
        isActive: true,
        passwordHash: makePbkdf2Hash(amigoPass)
      },
      {
        id: 'usr_anish_iso',
        storeId: 'store_anish',
        username: 'anish',
        email: 'anish.iso@example.com',
        normalizedEmail: 'anish.iso@example.com',
        fullName: 'Anish Owner',
        role: 'Owner',
        accountStatus: 'APPROVED',
        isActive: true,
        passwordHash: makePbkdf2Hash(anishPass)
      }
    ],
    applications: [],
    catalog: [
      { gameId: '1650', gameName: '5X Money', gameCode: '1650', price: 1, packSize: 300, packValue: 300, isActive: true },
      { gameId: '1688', gameName: 'Lucky 7s', gameCode: '1688', price: 5, packSize: 60, packValue: 300, isActive: true },
      { gameId: '1422', gameName: 'Max A Million', gameCode: '1422', price: 10, packSize: 30, packValue: 300, isActive: true }
    ],
    approvedTickets: [],
    ticketRequests: [],
    allocations: [],
    auditLogs: [],
    feedback: [],
    pendingSignups: [],
    paymentTransactions: [
      {
        paymentRef: 'pay_test_no_state_1',
        provider: 'stripe_test_harness',
        planId: 'starter',
        billingCycle: 'monthly',
        amountCents: 4900,
        currency: 'usd',
        paymentStatus: 'PAID',
        consumed: false
      }
    ],
    lotteryStates: [
      { code: 'GA', name: 'Georgia', bookDigits: 7, barcodeRule: 'GA', isActive: true },
      { code: 'SC', name: 'South Carolina', bookDigits: 6, barcodeRule: 'SC', isActive: true }
    ]
  };

  fs.writeFileSync(path.join(tempDataDir, 'admin_state.json'), JSON.stringify(seededAdminState, null, 2));
  for (const s of seededAdminState.stores) {
    fs.writeFileSync(path.join(tempDataDir, `pos_state_${s.storeId}.json`), JSON.stringify({
      storeId: s.storeId,
      storeName: s.storeName,
      storeAddress: s.address,
      retailerNumber: s.retailerNumber,
      totalSlots: 65,
      lotteryJurisdiction: s.lotteryJurisdiction,
      lotteryState: s.lotteryState,
      shiftNumber: 1,
      shiftStatus: 'SHIFT_NOT_STARTED',
      settings: { storeName: s.storeName, storeAddress: s.address, cashierName: s.ownerUsername, reportEmail: s.ownerEmail },
      slots: Array.from({ length: 65 }, (_, i) => ({
        boxNumber: i + 1, gameName: '', price: 1, packNumber: '', startTicket: 0, currentTicket: 0, ticketsSold: 0, status: 'EMPTY'
      })),
      inStockInventory: [],
      shiftHistory: [],
      dayReports: [],
      partialTakeOuts: [],
      soldOutThisShift: [],
      serverRevision: 1
    }, null, 2));
  }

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
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let backendLogs = '';
  backend.stdout.on('data', d => { backendLogs += d.toString(); });
  backend.stderr.on('data', d => { backendLogs += d.toString(); });

  vite = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--port', String(vitePort), '--strictPort'], {
    cwd: REPO_ROOT,
    env: { ...process.env, VITE_PORT: String(vitePort), VITE_API_TARGET: API_URL },
    stdio: 'ignore'
  });

  assert.equal(await waitForHttp(`${API_URL}/api/health`), true, `API ready: ${backendLogs.slice(0, 400)}`);
  assert.equal(await waitForHttp(`${BASE_URL}/signin`), true, 'Vite dev server ready');

  // ------------------------------------------------------------------
  // 1. API-level Negative State-Required Checks
  // ------------------------------------------------------------------
  console.log('\n[1] API negative checks: missing/invalid state rejected without GA fallback...');
  const appNoStateRes = await fetch(`${API_URL}/api/store-applications`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      storeName: 'Missing State Store',
      applicantName: 'Owner',
      applicantEmail: 'missing@iso.test',
      applicantPhone: '478-555-0100',
      address: '100 Main St'
    })
  });
  assert.equal(appNoStateRes.status, 400, '/api/store-applications without state must return 400');

  const appBadStateRes = await fetch(`${API_URL}/api/store-applications`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      storeName: 'Bad State Store',
      applicantName: 'Owner',
      lotteryState: 'XX'
    })
  });
  assert.equal(appBadStateRes.status, 400, '/api/store-applications with invalid state must return 400');

  const checkoutNoStateRes = await fetch(`${API_URL}/api/subscriptions/checkout-and-register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      planId: 'starter',
      billingCycle: 'monthly',
      paymentRef: 'pay_test_no_state_1',
      storeName: 'NoState Checkout',
      applicantName: 'Owner',
      applicantEmail: 'nocheckout@iso.test',
      applicantPhone: '478-555-0111',
      address: '123 Test St',
      password: pwSignupGa
    })
  });
  assert.equal(checkoutNoStateRes.status, 400, '/api/subscriptions/checkout-and-register without state must return 400');

  // Verify admin approval rejects missing state on legacy app without state
  const stWithNoStateApp = JSON.parse(fs.readFileSync(path.join(tempDataDir, 'admin_state.json'), 'utf8'));
  stWithNoStateApp.applications.push({
    id: 999001,
    storeId: 'store_no_state_app_999',
    storeName: 'No State Pending App',
    applicantName: 'Legacy Owner',
    ownerUsername: 'legacy_owner_ns',
    applicantEmail: 'legacyns@iso.test',
    status: 'PENDING'
  });
  fs.writeFileSync(path.join(tempDataDir, 'admin_state.json'), JSON.stringify(stWithNoStateApp, null, 2));

  const adminLoginRes = await fetch(`${API_URL}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ identifier: 'admin', password: adminPass })
  });
  const adminLoginJson = await adminLoginRes.json();
  assert.equal(adminLoginJson.success, true);
  const adminToken = adminLoginJson.token;

  const approveNoStateRes = await fetch(`${API_URL}/api/admin/applications/999001/review`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-admin-token': adminToken },
    body: JSON.stringify({ decision: 'APPROVE', notes: 'Try without state' })
  });
  assert.equal(approveNoStateRes.status, 400, 'Approval without state must be rejected with 400');

  // Ohio: the public sign-up never offers or accepts it, the admin can open the store
  const publicStates = (await (await fetch(`${API_URL}/api/lottery-states`)).json()).states.map(s => s.code);
  assert.deepEqual(publicStates, ['GA', 'SC'], 'The public list has no Ohio');
  for (const route of ['/api/store-applications', '/api/subscriptions/checkout-and-register']) {
    const ohPublic = await fetch(`${API_URL}${route}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ planId: 'starter', billingCycle: 'monthly', paymentRef: 'pay_test_oh', storeName: 'Public Ohio', applicantName: 'Owner', applicantEmail: 'publicoh@iso.test', applicantPhone: '614-555-0111', address: '1 High St', password: pwSignupGa, lotteryState: 'OH' })
    });
    assert.equal(ohPublic.status, 400, `${route} refuses Ohio`);
  }
  const approveOhRes = await fetch(`${API_URL}/api/admin/applications/999001/review`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-admin-token': adminToken },
    body: JSON.stringify({ decision: 'APPROVE', notes: 'Ohio store', lotteryState: 'OH' })
  });
  assert.equal(approveOhRes.status, 200, 'The admin can open an Ohio store');
  const ohStore = JSON.parse(fs.readFileSync(path.join(tempDataDir, 'admin_state.json'), 'utf8')).stores.find(s => s.storeId === 'store_no_state_app_999');
  assert.deepEqual([ohStore?.lotteryJurisdiction, ohStore?.lotteryState], ['OH', 'OH']);
  pass('Ohio is refused on the public sign-up and opened by the admin only');
  pass('API rejects missing/invalid state across store-applications, checkout-and-register, and admin approve');

  // Launch Chrome CDP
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

  let page = null;
  for (let i = 0; i < 40; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json`)).json();
      page = list.find(t => t.type === 'page');
      if (page) break;
    } catch {}
    await sleep(250);
  }
  assert.ok(page, 'Chrome CDP attached');

  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise(res => { ws.onopen = res; });
  let seq = 1;
  const cbs = new Map();
  const netEvents = [];
  const consoleErrors = [];
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && cbs.has(msg.id)) {
      cbs.get(msg.id)(msg.result);
      cbs.delete(msg.id);
    } else if (msg.method === 'Network.responseReceived') {
      const r = msg.params?.response;
      if (r?.url?.includes('/api/') && r.status >= 400) {
        netEvents.push({ url: r.url, status: r.status });
      }
    } else if (msg.method === 'Runtime.exceptionThrown') {
      consoleErrors.push(msg.params?.exceptionDetails?.text || 'exception');
    }
  };
  const send = (method, params = {}) => new Promise(res => {
    const id = seq++;
    cbs.set(id, res);
    ws.send(JSON.stringify({ id, method, params }));
  });
  const evalJs = async (expression) => {
    const res = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (res?.exceptionDetails) {
      throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'CDP eval error');
    }
    return res?.result?.value;
  };
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Network.enable');

  async function waitForCond(expr, timeoutMs = 15000) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeoutMs) {
      const ok = await evalJs(expr).catch(() => false);
      if (ok) return true;
      await sleep(200);
    }
    return false;
  }

  async function signInViaPage(identifier, password) {
    await evalJs(`(() => { localStorage.clear(); sessionStorage.clear(); })()`);
    await send('Page.navigate', { url: `${BASE_URL}${identifier === 'admin' ? '/admin' : ''}/signin` });
    assert.equal(
      await waitForCond(`Boolean(document.getElementById('signin-identifier') && document.getElementById('signin-password'))`),
      true,
      '/signin form mounted'
    );
    await evalJs(`(() => {
      const setVal = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      const u = document.getElementById('signin-identifier');
      const p = document.getElementById('signin-password');
      setVal.call(u, ${JSON.stringify(identifier)});
      u.dispatchEvent(new Event('input', { bubbles: true }));
      setVal.call(p, ${JSON.stringify(password)});
      p.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('form.auth-form button[type="submit"]')?.click();
    })()`);
  }

  // ------------------------------------------------------------------
  // 2. Landing & /signup State Selector + Box 100 Cap + Create GA & SC stores via /signup
  // ------------------------------------------------------------------
  console.log('\n[2] Checking /signup UI and creating GA & SC stores via /signup...');
  await send('Page.navigate', { url: `${BASE_URL}/` });
  assert.equal(await waitForCond(`Boolean(document.body && document.body.innerText.includes('$699'))`), true, 'Current landing page at / renders $699 offer');
  const landingText = await evalJs(`document.body.innerText`);
  assert.ok(landingText.includes('Georgia') && landingText.includes('South Carolina'), 'Current landing page at / lists Georgia and South Carolina');
  await send('Page.navigate', { url: `${BASE_URL}/signup` });
  await waitForCond(`document.querySelectorAll('#su-state option').length > 1`);
  const landingStateSelect = await evalJs(`(() => {
    const sel = document.getElementById('su-state');
    return sel ? Array.from(sel.options).map(o => o.value).filter(Boolean) : [];
  })()`);
  assert.ok(landingStateSelect.includes('GA') && landingStateSelect.includes('SC'), '/signup #su-state lists active GA & SC');
  pass('Current landing page / (Georgia, South Carolina, $699) and /signup #su-state include active GA & SC');

  async function signUpLifetimeStore(storeName, stateCode, email, password) {
    await evalJs(`(() => { localStorage.clear(); sessionStorage.clear(); })()`);
    await send('Page.navigate', { url: `${BASE_URL}/signup` });
    assert.equal(
      await waitForCond(`Boolean(document.getElementById('su-store') && document.querySelector('#su-state option[value="${stateCode}"]'))`),
      true,
      `/signup ready for ${stateCode}`
    );
    const bodyText = await evalJs(`document.body.innerText`);
    assert.ok(!bodyText.includes('250 dispenser boxes'), '/signup must NOT promise 250 dispenser boxes');
    assert.ok(bodyText.includes('Up to 100 dispenser boxes'), '/signup advertises 100 max dispenser boxes');

    await evalJs(`(() => {
      const setVal = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      const setSel = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
      const sName = document.getElementById('su-store');
      const sState = document.getElementById('su-state');
      const sEmail = document.getElementById('su-email');
      const sPass = document.getElementById('su-password');
      setVal.call(sName, ${JSON.stringify(storeName)}); sName.dispatchEvent(new Event('input', { bubbles: true }));
      setSel.call(sState, ${JSON.stringify(stateCode)}); sState.dispatchEvent(new Event('change', { bubbles: true }));
      setVal.call(sEmail, ${JSON.stringify(email)}); sEmail.dispatchEvent(new Event('input', { bubbles: true }));
      setVal.call(sPass, ${JSON.stringify(password)}); sPass.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('form.auth-form button[type="submit"]')?.click();
    })()`);
    assert.equal(await waitForCond(`Boolean(document.querySelector('form.auth-form button[type="submit"]')?.textContent?.includes('Pay'))`), true, 'Step 2 Pay button shown');
    await evalJs(`document.querySelector('form.auth-form button[type="submit"]')?.click()`);
    assert.equal(await waitForCond(`Boolean(document.querySelector('.signup-done .license-key'))`), true, 'Step 3 license issued');
  }

  await signUpLifetimeStore('Test Dawson Signup GA', 'GA', 'signup.ga@iso.test', pwSignupGa);
  await signUpLifetimeStore('Test Charleston Signup SC', 'SC', 'signup.sc@iso.test', pwSignupSc);

  const stAfterSignup = JSON.parse(fs.readFileSync(path.join(tempDataDir, 'admin_state.json'), 'utf8'));
  const signupGaStore = stAfterSignup.stores.find(s => s.storeName === 'Test Dawson Signup GA');
  const signupScStore = stAfterSignup.stores.find(s => s.storeName === 'Test Charleston Signup SC');
  assert.ok(signupGaStore && signupScStore, 'Both /signup stores exist in admin_state');
  assert.equal(signupGaStore.lotteryJurisdiction, 'GA');
  assert.equal(signupGaStore.lotteryState, 'GA');
  assert.equal(signupGaStore.totalBoxes, 65, '/signup GA store defaults to 65 boxes');
  assert.equal(signupScStore.lotteryJurisdiction, 'SC');
  assert.equal(signupScStore.lotteryState, 'SC');
  assert.equal(signupScStore.totalBoxes, 65, '/signup SC store defaults to 65 boxes');

  const signupGaPos = JSON.parse(fs.readFileSync(path.join(tempDataDir, `pos_state_${signupGaStore.storeId}.json`), 'utf8'));
  const signupScPos = JSON.parse(fs.readFileSync(path.join(tempDataDir, `pos_state_${signupScStore.storeId}.json`), 'utf8'));
  assert.equal(signupGaPos.totalSlots, 65);
  assert.equal(signupScPos.totalSlots, 65);
  assert.equal(signupGaPos.reportEmail, 'signup.ga@iso.test');
  assert.equal(signupScPos.reportEmail, 'signup.sc@iso.test');
  assert.deepEqual(signupGaPos.settingsReportEmails, ['signup.ga@iso.test']);
  assert.deepEqual(signupScPos.settingsReportEmails, ['signup.sc@iso.test']);
  pass('/signup creates GA & SC stores with 65 boxes, exact state, and top-level/settings emails');

  // ------------------------------------------------------------------
  // 3. Create GA & SC Stores via Application + Admin Approval UI
  // ------------------------------------------------------------------
  console.log('\n[3] Creating GA & SC stores via Application + Admin Approval UI...');
  const gaAppSubRes = await fetch(`${API_URL}/api/store-applications`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      storeName: 'Test Dawson App GA',
      applicantName: 'App Owner GA',
      applicantEmail: 'app.ga@iso.test',
      applicantPhone: '478-555-0201',
      address: '101 Dawson Hwy, Dawson, GA',
      lotteryState: 'GA',
      requestedPassword: pwAppGa
    })
  });
  const gaAppSubJson = await gaAppSubRes.json();
  assert.equal(gaAppSubRes.ok, true);
  assert.equal(gaAppSubJson.success, true);
  assert.equal(gaAppSubJson.application?.lotteryJurisdiction, 'GA');
  assert.equal(gaAppSubJson.application?.lotteryRetailerId || '', '', 'Blank retailerId must NOT invent GA- prefix');

  const scAppSubRes = await fetch(`${API_URL}/api/store-applications`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      storeName: 'Test Charleston App SC',
      applicantName: 'App Owner SC',
      applicantEmail: 'app.sc@iso.test',
      applicantPhone: '803-555-0202',
      address: '202 Charleston Way, SC',
      lotteryState: 'SC',
      requestedPassword: pwAppSc
    })
  });
  const scAppSubJson = await scAppSubRes.json();
  assert.equal(scAppSubRes.ok, true);
  assert.equal(scAppSubJson.application?.lotteryJurisdiction, 'SC');

  // Test in-app #formSubmitStoreApp UI modal state dropdown & required validation!
  await signInViaPage('admin', adminPass);
  assert.equal(await waitForCond(`location.pathname.startsWith('/app') && document.getElementById('viewAdminDashboard')?.style.display !== 'none' && typeof window.renderActiveAdminPane === 'function'`), true, 'Admin Dashboard loaded');
  await sleep(400);

  await evalJs(`document.getElementById('btnOpenStoreAppModal')?.click()`);
  await waitForCond(`document.querySelectorAll('#appInputLotteryState option').length > 1`, 5000);
  const appModalCheck = await evalJs(`(() => {
    const sel = document.getElementById('appInputLotteryState');
    const opts = sel ? Array.from(sel.options).map(o => o.value).filter(Boolean) : [];
    document.getElementById('appInputStoreName').value = 'UI Modal Check SC';
    document.getElementById('appInputOwnerName').value = 'UI Modal Owner';
    document.getElementById('appInputRetailerId').value = 'SC-UI-1';
    document.getElementById('appInputEmail').value = 'uimodal.sc@iso.test';
    document.getElementById('appInputPhone').value = '803-555-0209';
    document.getElementById('appInputAddress').value = '303 State St, SC';
    if (document.getElementById('appInputPassword')) document.getElementById('appInputPassword').value = '';
    sel.value = '';
    document.getElementById('formSubmitStoreApp')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    return {
      opts,
      modalOpen: Boolean(document.getElementById('modalStoreApplication')?.open),
      stillOpenWhenBlank: Boolean(document.getElementById('modalStoreApplication')?.open),
      consoleErrorsCount: 0
    };
  })()`);
  assert.ok(appModalCheck.opts.includes('GA') && appModalCheck.opts.includes('SC'), `Expected GA+SC in opts, got: ${JSON.stringify(appModalCheck)} console=${JSON.stringify(consoleErrors)}`);
  assert.equal(appModalCheck.stillOpenWhenBlank, true, '#formSubmitStoreApp blocks submit when State is empty');

  await evalJs(`(() => {
    document.getElementById('appInputLotteryState').value = 'SC';
    document.getElementById('formSubmitStoreApp')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  })()`);
  await sleep(500);
  const stAfterUiModal = JSON.parse(fs.readFileSync(path.join(tempDataDir, 'admin_state.json'), 'utf8'));
  const uiModalApp = stAfterUiModal.applications.find(a => a.storeName === 'UI Modal Check SC');
  assert.ok(uiModalApp, 'UI #formSubmitStoreApp submitted application to backend');
  assert.equal(uiModalApp.lotteryState, 'SC', 'UI #formSubmitStoreApp saved selected SC state');

  // Open Admin -> Applications tab -> approve both new stores
  await evalJs(`document.querySelector('#adminDashboardSubnav [data-admin-tab="applications"]')?.click()`);
  await sleep(500);

  // Verify Approve rejects empty #adminAppStateSelect, shows note, and keeps retailerAuth=PENDING_VERIFICATION
  const gaAppId = gaAppSubJson.application.id;
  await evalJs(`document.querySelector('#adminApplicationsTableBody button[data-app-id="${gaAppId}"]')?.click()`);
  await sleep(300);
  const modalMeta = await evalJs(`(() => {
    const note = document.getElementById('adminAppRetailerAuthNote')?.textContent?.trim() || '';
    const sel = document.getElementById('adminAppStateSelect');
    const selVal = sel?.value || '';
    const revBtn = document.getElementById('btnAdminAppApprove');
    return { open: Boolean(document.getElementById('adminReviewAppModal')?.open), note, selVal, hasApproveBtn: Boolean(revBtn) };
  })()`);
  assert.equal(modalMeta.open, true);
  assert.equal(modalMeta.selVal, 'GA');
  assert.ok(modalMeta.note.includes('Store cannot sell lottery until Retailer Auth is VALID'), `Expected note, got: ${modalMeta.note}`);

  // Clear state in UI and verify Approve stays blocked
  await evalJs(`(() => {
    document.getElementById('adminAppStateSelect').value = '';
    document.getElementById('btnAdminAppApprove')?.click();
  })()`);
  await sleep(250);
  const stillOpenWhenBlank = await evalJs(`Boolean(document.getElementById('adminReviewAppModal')?.open)`);
  assert.equal(stillOpenWhenBlank, true, 'Approval modal stays open & rejects blank State selection');

  // Set GA and approve
  await evalJs(`(() => {
    document.getElementById('adminAppStateSelect').value = 'GA';
    document.getElementById('btnAdminAppApprove')?.click();
  })()`);
  await sleep(600);

  // Now approve Charleston App SC
  const scAppIdNum = scAppSubJson.application.id;
  await evalJs(`document.querySelector('#adminApplicationsTableBody button[data-app-id="${scAppIdNum}"]')?.click()`);
  await sleep(300);
  const scSelVal = await evalJs(`document.getElementById('adminAppStateSelect')?.value`);
  assert.equal(scSelVal, 'SC', 'Admin Review modal pre-fills SC requested state');
  await evalJs(`document.getElementById('btnAdminAppApprove')?.click()`);
  await sleep(600);

  const stAfterApp = JSON.parse(fs.readFileSync(path.join(tempDataDir, 'admin_state.json'), 'utf8'));
  const appGaStore = stAfterApp.stores.find(s => s.storeName === 'Test Dawson App GA');
  const appScStore = stAfterApp.stores.find(s => s.storeName === 'Test Charleston App SC');
  assert.ok(appGaStore && appScStore, 'Both Admin-approved stores created');
  assert.equal(appGaStore.lotteryJurisdiction, 'GA');
  assert.equal(appGaStore.lotteryState, 'GA');
  assert.equal(appGaStore.totalBoxes, 65);
  assert.equal(appGaStore.retailerAuthStatus, 'PENDING_VERIFICATION', 'Retailer Auth stays PENDING_VERIFICATION after default approval');
  assert.equal(appScStore.lotteryJurisdiction, 'SC');
  assert.equal(appScStore.lotteryState, 'SC');
  assert.equal(appScStore.totalBoxes, 65);
  assert.equal(appScStore.retailerAuthStatus, 'PENDING_VERIFICATION');
  pass('Application + Admin Approval enforces State selection, shows Retailer Auth note, sets 65 boxes & PENDING_VERIFICATION');

  // ------------------------------------------------------------------
  // 4. Verify Retailer Auth PENDING_VERIFICATION Banner + Clear POS Block + Box >100 Caps
  // ------------------------------------------------------------------
  console.log('\n[4] Verifying POS Retailer Auth banner, blocked sale notice & Box 100 max cap...');
  await signInViaPage('app.ga@iso.test', pwAppGa);
  assert.equal(await waitForCond(`location.pathname.startsWith('/app') && window.state?.storeId === ${JSON.stringify(appGaStore.storeId)} && typeof window.processScannedBarcode === 'function'`), true);
  await sleep(450);

  const pendingUiCheck = await evalJs(`(() => {
    const banner = document.getElementById('posRetailerAuthBanner');
    const visible = Boolean(banner && getComputedStyle(banner).display !== 'none');
    const text = banner?.innerText?.trim() || '';
    return { visible, text };
  })()`);
  assert.equal(pendingUiCheck.visible, true, '#posRetailerAuthBanner must be visible when PENDING_VERIFICATION');
  assert.ok(pendingUiCheck.text.includes('VALID'), 'Banner mentions VALID requirement');

  // Try activating a pack & attempting a sale -> must block with error toast & keep 0 sold
  await evalJs(`(() => {
    document.getElementById('mainShiftActionBtn')?.click();
    document.getElementById('confirmStartShiftBtn')?.click();
    window.processScannedBarcode('1688-0091111-000');
  })()`);
  await sleep(250);
  await evalJs(`(() => {
    document.getElementById('btnTicketDetailsNext')?.click();
    window.processScannedBarcode('1688-0091111-000');
  })()`);
  await sleep(250);
  await evalJs(`(() => {
    document.getElementById('setBoxNumberInput').value = '1';
    document.getElementById('btnSetBoxConfirm')?.click();
    if (document.getElementById('btnSetBoxSuccessDone')) document.getElementById('btnSetBoxSuccessDone').click();
    if (document.getElementById('setBoxModal')?.open) document.getElementById('setBoxModal').close();
    document.querySelector('.btn-card-activate[data-box="1"]')?.click();
  })()`);
  await sleep(500);

  const blockedSellAttempt = await evalJs(`(() => {
    window.processScannedBarcode('1688-0091111-001');
    const b1 = window.state.slots.find(s => Number(s.boxNumber) === 1);
    const toast = document.getElementById('toastContainer')?.innerText || '';
    const scanTitle = document.getElementById('scanActionTitle')?.textContent?.trim() || '';
    const scanDisp = document.getElementById('lastScanDisplay')?.textContent?.trim() || '';
    return { b1Status: b1?.status, b1Sold: b1?.ticketsSold, b1Curr: b1?.currentTicket, toast, scanTitle, scanDisp };
  })()`);
  assert.equal(blockedSellAttempt.b1Status, 'EMPTY', 'Box 1 activation blocked while Retailer Auth is PENDING_VERIFICATION');
  assert.equal(blockedSellAttempt.b1Sold || 0, 0, 'Locked store must not increment sales');
  assert.ok(
    /retailer auth/i.test(blockedSellAttempt.toast) || blockedSellAttempt.scanTitle === 'RETAILER AUTH REQUIRED',
    `Clear Retailer Auth block message displayed instead of silent 0 (got: ${JSON.stringify(blockedSellAttempt)})`
  );

  // Verify Box >100 cap on configure-ticket API, handleSetBoxForTicket, and barcode
  const storeTok = await evalJs(`sessionStorage.getItem('lotto_store_token') || localStorage.getItem('lotto_store_token')`);
  const over100ApiRes = await fetch(`${API_URL}/api/inventory/configure-ticket`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-store-token': storeTok },
    body: JSON.stringify({ storeId: appGaStore.storeId, barcode: '1688-0091112-000', gameName: 'Lucky 7s', ticketPrice: 5, boxNumber: 105 })
  });
  assert.equal(over100ApiRes.status, 400, '/api/inventory/configure-ticket rejects boxNumber 105');

  const box105UiRejected = await evalJs(`(() => {
    const res = window.handleSetBoxForTicket(105, '1688-0091112-000', null, null, 'Lucky 7s', 5, 60);
    return { res, totalSlots: window.state?.totalSlots };
  })()`);
  assert.equal(box105UiRejected.res, false, 'Frontend handleSetBoxForTicket rejects box 105');
  assert.equal(box105UiRejected.totalSlots, 65, 'totalSlots unchanged at 65');
  pass('PENDING_VERIFICATION banner + explicit RETAILER_AUTH_REQUIRED block + Box >100 cap verified');

  // Set Retailer Auth = VALID for both Admin-approved stores via Admin API
  for (const s of [appGaStore, appScStore]) {
    const updRes = await fetch(`${API_URL}/api/admin/stores/${s.storeId}/verify-documents`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-admin-token': adminToken },
      body: JSON.stringify({ retailerAuthStatus: 'VALID' })
    });
    assert.equal(updRes.status, 200);
  }
  // Reset clean POS state on Dawson App GA after our blocked test box-1 setup
  fs.writeFileSync(path.join(tempDataDir, `pos_state_${appGaStore.storeId}.json`), JSON.stringify({
    storeId: appGaStore.storeId,
    storeName: appGaStore.storeName,
    storeAddress: appGaStore.address,
    retailerNumber: '',
    totalSlots: 65,
    lotteryJurisdiction: 'GA',
    lotteryState: 'GA',
    reportEmail: 'app.ga@iso.test',
    settingsReportEmails: ['app.ga@iso.test'],
    settings: { storeName: appGaStore.storeName, storeAddress: appGaStore.address, cashierName: 'App Owner GA', reportEmail: 'app.ga@iso.test' },
    shiftNumber: 1,
    shiftStatus: 'SHIFT_NOT_STARTED',
    slots: Array.from({ length: 65 }, (_, i) => ({
      boxNumber: i + 1, gameName: '', price: 1, packNumber: '', startTicket: 0, currentTicket: 0, ticketsSold: 0, status: 'EMPTY'
    })),
    inStockInventory: [],
    shiftHistory: [],
    dayReports: [],
    partialTakeOuts: [],
    soldOutThisShift: [],
    serverRevision: 1
  }, null, 2));

  // ------------------------------------------------------------------
  // 5. Full E2E POS Verification via Real /signin on ALL 4 New Stores (GA & SC, /signup & App+Approve)
  // ------------------------------------------------------------------
  async function verifyFullStoreWorkflow({ label, email, password, store, expectedJur, validPack1, validPack2, crossStateBarcode, expectedBeforeEditAmt }) {
    console.log(`\n[5] Full fresh-browser POS E2E on ${label} (${expectedJur})...`);
    netEvents.length = 0;
    consoleErrors.length = 0;
    await signInViaPage(email, password);
    assert.equal(
      await waitForCond(`location.pathname.startsWith('/app') && window.state?.storeId === ${JSON.stringify(store.storeId)} && typeof window.processScannedBarcode === 'function'`),
      true,
      `${label}: logged in via /signin`
    );
    await sleep(600);

    // A) Owner permission, stores list, Settings email & NO Amigo leakage
    const bootCheck = await evalJs(`(() => {
      const sess = JSON.parse(sessionStorage.getItem('lotto_session_user') || '{}');
      const storesList = JSON.parse(localStorage.getItem('lotto_stores_list') || '[]');
      const me = storesList.find(s => s.id === window.state?.storeId);
      const bannerVisible = getComputedStyle(document.getElementById('posRetailerAuthBanner')).display !== 'none';
      document.getElementById('navSettings')?.click();
      const setName = document.getElementById('setStoreName')?.value || '';
      const setAddr = document.getElementById('setStoreAddress')?.value || '';
      const setId = document.getElementById('setStoreID')?.value || '';
      const setRet = document.getElementById('setRetailerNumber')?.value || '';
      const setEmail = document.getElementById('setReportEmail')?.value || '';
      const boxDisp = document.getElementById('settingsTotalBoxesDisplay')?.textContent?.trim() || '';
      const emailListText = document.getElementById('settingsEmailRecipientsList')?.innerText || '';
      document.getElementById('navSellCounter')?.click();
      return {
        isStoreOwner: sess.isStoreOwner,
        jur: window.state?.lotteryJurisdiction,
        totalSlots: window.state?.totalSlots,
        meInList: Boolean(me),
        meJur: me?.lotteryJurisdiction,
        bannerVisible,
        setName, setAddr, setId, setRet, setEmail, boxDisp, emailListText
      };
    })()`);
    assert.equal(bootCheck.isStoreOwner, true, `${label}: Owner session keeps isStoreOwner immediately after /signin`);
    assert.equal(bootCheck.jur, expectedJur, `${label}: jurisdiction is ${expectedJur}`);
    assert.equal(bootCheck.totalSlots, 65, `${label}: default totalSlots === 65`);
    assert.equal(bootCheck.meInList, true, `${label}: lotto_stores_list populated on fresh browser`);
    assert.equal(bootCheck.meJur, expectedJur);
    assert.equal(bootCheck.bannerVisible, false, `${label}: Retailer Auth banner hidden once VALID`);
    assert.equal(bootCheck.setEmail, email, `${label}: Settings shows store own email`);
    assert.ok(bootCheck.emailListText.includes(email), `${label}: Email recipients includes store own email`);
    assert.ok(!/AMIGO|MOODY RD|AFM-0412|YOUR RETAILER #|amigofoodmart2300/i.test(JSON.stringify(bootCheck)), `${label}: ZERO Amigo leakage in Settings/meta`);

    // B) Start Shift & test Cross-State Rejection
    await evalJs(`(() => {
      document.getElementById('mainShiftActionBtn')?.click();
      document.getElementById('confirmStartShiftBtn')?.click();
    })()`);
    await sleep(250);
    const crossRej = await evalJs(`(() => {
      window.processScannedBarcode(${JSON.stringify(crossStateBarcode)});
      return {
        tdOpen: Boolean(document.getElementById('setTicketDetailsModal')?.open),
        title: document.getElementById('scanActionTitle')?.textContent?.trim() || '',
        disp: document.getElementById('lastScanDisplay')?.textContent?.trim() || ''
      };
    })()`);
    assert.equal(crossRej.tdOpen, false, `${label}: Cross-state barcode must NEVER open Add Ticket modal (got ${JSON.stringify(crossRej)})`);
    assert.ok(/WRONG STATE|Georgia|South Carolina/i.test(crossRej.title + ' ' + crossRej.disp), `${label}: Cross-state error message displayed (got ${JSON.stringify(crossRej)})`);
    await sleep(200);

    // C) Valid state barcode Box 1 + Box 2 -> Activate -> Sell -> Box 2 Sold Out -> End Shift -> Report -> Manual Edit
    await evalJs(`(() => {
      const inp = document.getElementById('barcodeInput');
      inp.focus(); inp.value = ${JSON.stringify(validPack1.scanOpen)};
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    })()`);
    await sleep(250);
    await evalJs(`document.getElementById('btnTicketDetailsNext')?.click()`);
    await sleep(250);
    await evalJs(`(() => {
      const inp = document.getElementById('barcodeInput');
      inp.focus(); inp.value = ${JSON.stringify(validPack1.scanOpen)};
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    })()`);
    await sleep(250);
    await evalJs(`(() => {
      document.getElementById('setBoxNumberInput').value = '1';
      document.getElementById('btnSetBoxConfirm')?.click();
    })()`);
    await sleep(300);
    await evalJs(`(() => {
      if (document.getElementById('btnSetBoxSuccessDone')) document.getElementById('btnSetBoxSuccessDone').click();
      if (document.getElementById('setBoxModal')?.open) document.getElementById('setBoxModal').close();
      document.querySelector('.btn-card-activate[data-box="1"]')?.click();
    })()`);
    await sleep(300);

    // Box 2 -> Sold Out test
    await evalJs(`(() => {
      const inp = document.getElementById('barcodeInput');
      inp.focus(); inp.value = ${JSON.stringify(validPack2.scanOpen)};
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    })()`);
    await sleep(250);
    await evalJs(`document.getElementById('btnTicketDetailsNext')?.click()`);
    await sleep(250);
    await evalJs(`(() => {
      const inp = document.getElementById('barcodeInput');
      inp.focus(); inp.value = ${JSON.stringify(validPack2.scanOpen)};
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    })()`);
    await sleep(250);
    await evalJs(`(() => {
      document.getElementById('setBoxNumberInput').value = '2';
      document.getElementById('btnSetBoxConfirm')?.click();
    })()`);
    await sleep(300);
    await evalJs(`(() => {
      if (document.getElementById('btnSetBoxSuccessDone')) document.getElementById('btnSetBoxSuccessDone').click();
      if (document.getElementById('setBoxModal')?.open) document.getElementById('setBoxModal').close();
      document.querySelector('.btn-card-activate[data-box="2"]')?.click();
    })()`);
    await sleep(250);

    // Mark Box 2 Sold Out (Box 1 closing scan at End Shift records 3 tickets sold)
    await evalJs(`document.querySelector('.box-card[data-box="2"]')?.click()`);
    await sleep(200);
    await evalJs(`document.getElementById('btnMarkPackSoldOut')?.click()`);
    await sleep(200);

    // End Shift -> scan closing ticket for Box 1 -> Get Report
    await evalJs(`document.getElementById('mainShiftActionBtn')?.click()`);
    await sleep(250);
    await evalJs(`(() => {
      const inp = document.getElementById('barcodeInput');
      inp.focus(); inp.value = ${JSON.stringify(validPack1.scanClose)};
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    })()`);
    await sleep(250);
    await evalJs(`document.getElementById('mainShiftActionBtn')?.click()`);
    await sleep(250);
    await evalJs(`(() => {
      if (document.getElementById('btnEndShiftStep1Next') && document.getElementById('endShiftStep1Modal')?.open) {
        document.getElementById('btnEndShiftStep1Next').click();
      }
    })()`);
    await sleep(200);
    await evalJs(`document.getElementById('confConfirmBtn')?.click()`);
    assert.equal(await waitForCond(`window.state?.shiftStatus === 'SHIFT_ENDED'`), true, `${label}: shift closed cleanly`);
    await sleep(300);

    // Check Shift Report & Day Report agree
    const reportTotals = await evalJs(`(() => {
      const srRows = window.buildShiftReportRows(window.state.slots, window.state.soldOutThisShift).filter(r => !r.isEmpty);
      const srAmt = srRows.reduce((s, r) => s + (Number(r.amount) || 0), 0);
      const srBtnVisible = getComputedStyle(document.getElementById('btnShiftRepCorrect')).display !== 'none';
      document.getElementById('navDayReport')?.click();
      const dr = window.getScreenDayReportData(window.state, { showEmptyBoxes: false });
      const drBtnVisible = getComputedStyle(document.getElementById('drBtnCorrectReport')).display !== 'none';
      return { srAmt, drAmt: dr.dayTotal?.amount, srBtnVisible, drBtnVisible };
    })()`);
    assert.equal(reportTotals.srAmt, expectedBeforeEditAmt, `${label}: Shift Report amount = $${expectedBeforeEditAmt}`);
    assert.equal(reportTotals.drAmt, expectedBeforeEditAmt, `${label}: Day Report amount = $${expectedBeforeEditAmt}`);
    assert.equal(reportTotals.srBtnVisible, true, `${label}: Shift Correct button visible for Owner immediately after /signin`);
    assert.equal(reportTotals.drBtnVisible, true, `${label}: Day Report Correct button visible for Owner immediately after /signin`);

    // Check Manual Edit works INCLUDING offline (intercept fetch -> simulate offline error)
    const offlineEditRes = await evalJs(`(() => {
      const origFetch = window.fetch;
      window.fetch = async (url, ...rest) => {
        if (String(url).includes('/api/')) throw new Error('Simulated offline');
        return origFetch(url, ...rest);
      };
      try {
        document.getElementById('drBtnCorrectReport')?.click();
        const open = Boolean(document.getElementById('correctReportModal')?.open);
        if (!open) return { open: false };
        const soldInp = document.getElementById('crSoldTicketsInput');
        if (soldInp) {
          soldInp.value = String((Number(soldInp.value) || 0) + 1);
          soldInp.dispatchEvent(new Event('input', { bubbles: true }));
        }
        document.getElementById('crReasonInput').value = 'E2E offline owner edit check';
        document.getElementById('btnCrSave')?.click();
        return {
          open: true,
          stillOpen: Boolean(document.getElementById('correctReportModal')?.open),
          corrCount: (window.state?.dayReportCorrections || []).length
        };
      } finally {
        window.fetch = origFetch;
      }
    })()`);
    assert.equal(offlineEditRes.open, true, `${label}: Manual Edit modal opened offline`);
    assert.equal(offlineEditRes.stillOpen, false, `${label}: Manual Edit saved locally offline without 403/block`);
    assert.ok(offlineEditRes.corrCount >= 1, `${label}: Correction recorded in dayReportCorrections`);

    // Ensure no 400 configure-ticket errors (note we ignore intentional offline mock above, none occurred on network)
    const cfg400s = netEvents.filter(e => e.url.includes('configure-ticket') && e.status === 400);
    assert.equal(cfg400s.length, 0, `${label}: configureTicketOnDB must NEVER return 400 (got ${JSON.stringify(cfg400s)})`);

    // Force immediate saveSync and reload to verify persistence
    await evalJs(`window.saveState?.(window.state)`);
    await sleep(1600);
    await send('Page.reload', { ignoreCache: true });
    assert.equal(await waitForCond(`window.state?.storeId === ${JSON.stringify(store.storeId)} && Array.isArray(window.state?.dayReports)`), true);
    const corrAfterReload = await evalJs(`(window.state?.dayReportCorrections || []).length`);
    assert.ok(corrAfterReload >= 1, `${label}: correction persisted across page reload`);
    pass(`${label} (${expectedJur}): /signin -> cross-state block -> scan/sell/Sold Out -> End Shift -> Reports -> Offline Owner Edit -> Reload all passed`);
  }

  const GA_PACK_1 = { scanOpen: '1688-0033333-000', scanClose: '1688-0033333-003' }; // 3 * $5 = $15
  const GA_PACK_2 = { scanOpen: '1422-0044444-025' }; // 30-pack @ $10 opened at 025 -> Sold Out 030 = 5 * $10 = $50 => Total $65
  const SC_PACK_1 = { scanOpen: '1705-002921-5-000', scanClose: '1705-002921-5-003' }; // 3 * $2 = $6
  const SC_PACK_2 = { scanOpen: '1689-149582-6-023' }; // 30-pack @ $10 opened at 023 -> Sold Out 030 = 7 * $10 = $70 => Total $76

  await verifyFullStoreWorkflow({
    label: 'Dawson Signup GA',
    email: 'signup.ga@iso.test',
    password: pwSignupGa,
    store: signupGaStore,
    expectedJur: 'GA',
    validPack1: GA_PACK_1,
    validPack2: GA_PACK_2,
    crossStateBarcode: '1705-002921-5-000',
    expectedBeforeEditAmt: 65
  });

  await verifyFullStoreWorkflow({
    label: 'Charleston Signup SC',
    email: 'signup.sc@iso.test',
    password: pwSignupSc,
    store: signupScStore,
    expectedJur: 'SC',
    validPack1: SC_PACK_1,
    validPack2: SC_PACK_2,
    crossStateBarcode: '1917-0037510-023',
    expectedBeforeEditAmt: 76
  });

  await verifyFullStoreWorkflow({
    label: 'Dawson App+Approve GA',
    email: 'app.ga@iso.test',
    password: pwAppGa,
    store: appGaStore,
    expectedJur: 'GA',
    validPack1: { scanOpen: '1688-0055555-000', scanClose: '1688-0055555-003' },
    validPack2: { scanOpen: '1422-0066666-025' },
    crossStateBarcode: '1705-002921-5-000',
    expectedBeforeEditAmt: 65
  });

  await verifyFullStoreWorkflow({
    label: 'Charleston App+Approve SC',
    email: 'app.sc@iso.test',
    password: pwAppSc,
    store: appScStore,
    expectedJur: 'SC',
    validPack1: { scanOpen: '1705-007777-5-000', scanClose: '1705-007777-5-003' },
    validPack2: { scanOpen: '1689-149583-6-023' },
    crossStateBarcode: '1917-0037510-023',
    expectedBeforeEditAmt: 76
  });

  // ------------------------------------------------------------------
  // 6. Verify existing stores (store_amigo, store_anish) remained completely unchanged
  // ------------------------------------------------------------------
  console.log('\n[6] Verifying existing store_amigo & store_anish test copies remained unchanged...');
  const finalAdmin = JSON.parse(fs.readFileSync(path.join(tempDataDir, 'admin_state.json'), 'utf8'));
  const finalAmigo = finalAdmin.stores.find(s => s.storeId === 'store_amigo');
  const finalAnish = finalAdmin.stores.find(s => s.storeId === 'store_anish');
  assert.equal(finalAmigo.lotteryJurisdiction, 'GA');
  assert.equal(finalAmigo.lotteryState, 'GA');
  assert.equal(finalAmigo.totalBoxes, 65);
  assert.equal(finalAnish.lotteryJurisdiction, 'SC');
  assert.equal(finalAnish.lotteryState, 'SC');
  assert.equal(finalAnish.totalBoxes, 65);
  pass('Existing store_amigo (GA) and store_anish (SC) records unchanged');

  console.log(`\nALL ${passed} NEW-STORE GA/SC CHECKS PASSED!`);
} finally {
  if (ws) try { ws.close(); } catch {}
  if (chrome) try { chrome.kill('SIGKILL'); } catch {}
  if (vite) try { vite.kill('SIGKILL'); } catch {}
  if (backend) try { backend.kill('SIGKILL'); } catch {}
  try { fs.rmSync(tempDataDir, { recursive: true, force: true }); } catch {}
  try { fs.rmSync(chromeProfileDir, { recursive: true, force: true }); } catch {}
}
