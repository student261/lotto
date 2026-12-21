// ============================================================================
// Comprehensive E2E Test: Immediate Subscription Activation, POS Preservation,
// 4-Status Separation, Official Retailer Auth Safeguard, Suspension, Resubmission & Reapproval
// (Fully Isolated: Free Ports + Temp DATA_DIR + Disposable Test Payments Only)
// ============================================================================

import assert from 'assert';
import crypto from 'crypto';
import http from 'http';
import net from 'net';
import { spawn } from 'child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { extname, join, resolve } from 'path';

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const REAL_SERVER_DATA = resolve(process.cwd(), 'server_data');
const WEBHOOK_SECRET = 'whsec_e2e_test_secret_987';
const ADMIN_PASS = 'SubE2eAdmin123!';

const MIME_MAP = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml'
};

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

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

function makeHash(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.pbkdf2Sync(pw, salt, 600000, 32, 'sha256').toString('hex');
  return `pbkdf2$sha256$600000$${salt}$${hash}`;
}

async function api(base, path, options = {}) {
  const res = await fetch(`${base}${path}`, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) }
  });
  const data = await res.json().catch(() => null);
  return { status: res.status, data };
}

function signStripeWebhook(payloadStr, secret) {
  const ts = Math.floor(Date.now() / 1000);
  const sig = crypto.createHmac('sha256', secret).update(`${ts}.${payloadStr}`).digest('hex');
  return `t=${ts},v1=${sig}`;
}

function startStaticAndApiProxyServer(e2ePort, frontPort) {
  const distDir = join(process.cwd(), 'dist');
  const srv = http.createServer((req, res) => {
    if (req.url.startsWith('/api/')) {
      const pReq = http.request({
        hostname: '127.0.0.1',
        port: e2ePort,
        path: req.url,
        method: req.method,
        headers: req.headers
      }, (pRes) => {
        res.writeHead(pRes.statusCode || 500, pRes.headers);
        pRes.pipe(res);
      });
      pReq.on('error', (err) => {
        res.writeHead(502);
        res.end(err.message);
      });
      req.pipe(pReq);
      return;
    }
    const cleanUrl = (req.url || '/').split('?')[0];
    let filePath = join(distDir, cleanUrl === '/' ? 'index.html' : cleanUrl);
    if (cleanUrl === '/app' || cleanUrl === '/app/') {
      filePath = join(distDir, 'app', 'index.html');
    } else if (existsSync(filePath) && statSync(filePath).isDirectory()) {
      const nestedIndex = join(filePath, 'index.html');
      filePath = existsSync(nestedIndex) ? nestedIndex : join(distDir, 'index.html');
    } else if (!existsSync(filePath) || cleanUrl === '/admin') {
      filePath = join(distDir, 'index.html');
    }
    const ext = extname(filePath);
    res.writeHead(200, { 'Content-Type': MIME_MAP[ext] || 'application/octet-stream' });
    res.end(readFileSync(filePath));
  });
  return new Promise((resolveSrv) => srv.listen(frontPort, '127.0.0.1', () => resolveSrv(srv)));
}

async function run() {
  console.log('\n====================================================================');
  console.log('   JACKPOTLO SUBSCRIPTION & SUSPENSION BROWSER E2E (POST-AUDIT)     ');
  console.log('====================================================================\n');

  let passed = 0;
  let failed = 0;
  function check(cond, msg) {
    if (cond) {
      console.log(`  PASS: ${msg}`);
      passed++;
    } else {
      console.error(`  FAIL: ${msg}`);
      failed++;
    }
  }

  // 0. Check isolated unconfigured server (free port, temp DATA_DIR, no Stripe keys) fails closed
  const noStripeDataDir = mkdtempSync(join(tmpdir(), 'lotto-sub-nostripe-'));
  const noStripePort = await getFreePort();
  const noStripeProc = spawn('node', ['server.js'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: String(noStripePort),
      NO_SERVER_LISTEN: 'false',
      DATA_DIR: noStripeDataDir,
      IS_TEST_BACKEND: 'true',
      ALLOW_JSON_ONLY_STORAGE: 'true',
      DB_HOST: '127.0.0.1',
      DB_PORT: '59999',
      MYSQL_URL: 'mysql://nobody:nobody@127.0.0.1:59999/jackpotlo_test',
      DATABASE_URL: 'mysql://nobody:nobody@127.0.0.1:59999/jackpotlo_test',
      DB_NAME: 'jackpotlo_test',
      STRIPE_SECRET_KEY: '',
      STRIPE_WEBHOOK_SECRET: '',
      ALLOW_LOCAL_TEST_PAYMENT: 'false'
    },
    stdio: 'ignore'
  });
  try {
    let noStripeUp = false;
    for (let i = 0; i < 40; i++) {
      try {
        const r = await fetch(`http://127.0.0.1:${noStripePort}/api/subscription/plans`);
        if (r.ok) { noStripeUp = true; break; }
      } catch (_) { }
      await sleep(200);
    }
    assert(noStripeUp, 'Isolated no-Stripe check server booted');
    const liveCfg = await api(`http://127.0.0.1:${noStripePort}`, '/api/payments/create-checkout-session', {
      method: 'POST',
      body: JSON.stringify({ planId: 'pro', billingCycle: 'monthly' })
    }).catch(() => ({ status: 0, data: null }));
    check(
      liveCfg.status === 503 && liveCfg.data?.code === 'PAYMENT_GATEWAY_NOT_CONFIGURED',
      'Isolated server fails closed with 503 PAYMENT_GATEWAY_NOT_CONFIGURED when Stripe keys are absent'
    );
  } finally {
    try { noStripeProc.kill(); } catch (_) { }
    try { rmSync(noStripeDataDir, { recursive: true, force: true }); } catch (_) { }
  }

  const tmpDataDir = mkdtempSync(join(tmpdir(), 'lotto-sub-e2e-data-'));
  const tmpProfile = mkdtempSync(join(tmpdir(), 'chrome-sub-e2e-'));
  if (resolve(tmpDataDir).toLowerCase().startsWith(REAL_SERVER_DATA.toLowerCase())) {
    throw new Error('SAFETY ABORT: tmpDataDir points into real server_data!');
  }

  writeFileSync(join(tmpDataDir, 'admin_state.json'), JSON.stringify({
    admins: [{ id: 'adm1', username: 'admin', password_hash: makeHash(ADMIN_PASS), role: 'SUPER_ADMIN', is_active: 1 }],
    adminSessions: [],
    lotteryStates: [
      { code: 'GA', name: 'Georgia', bookDigits: 7, barcodeRule: 'GA', firstTicketNumber: 1, numberingDirection: 'ASC', isActive: true },
      { code: 'SC', name: 'South Carolina', bookDigits: 6, barcodeRule: 'SC', firstTicketNumber: 1, numberingDirection: 'ASC', isActive: true }
    ],
    stores: [],
    storeUsers: [],
    applications: [],
    catalog: [],
    ticketRequests: [],
    approvedTickets: [],
    allocations: [],
    auditLogs: []
  }, null, 2));

  const E2E_PORT = await getFreePort();
  const FRONT_PORT = await getFreePort();
  const CDP_PORT = await getFreePort();
  const BASE_URL = `http://127.0.0.1:${FRONT_PORT}/`;
  const API_URL = `http://127.0.0.1:${E2E_PORT}`;

  const testServer = spawn('node', ['server.js'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: String(E2E_PORT),
      NO_SERVER_LISTEN: 'false',
      DATA_DIR: tmpDataDir,
      IS_TEST_BACKEND: 'true',
      ALLOW_JSON_ONLY_STORAGE: 'true',
      DB_HOST: '127.0.0.1',
      DB_PORT: '59999',
      MYSQL_URL: 'mysql://nobody:nobody@127.0.0.1:59999/jackpotlo_test',
      DATABASE_URL: 'mysql://nobody:nobody@127.0.0.1:59999/jackpotlo_test',
      DB_NAME: 'jackpotlo_test',
      ALLOW_LOCAL_TEST_PAYMENT: 'true',
      TEST_PAYMENT_WEBHOOK_SECRET: WEBHOOK_SECRET
    },
    stdio: 'ignore'
  });

  let up = false;
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(`${API_URL}/api/subscription/plans`);
      if (r.ok) { up = true; break; }
    } catch (_) { }
    await sleep(250);
  }
  assert(up, 'Isolated E2E server booted');
  const proxySrv = await startStaticAndApiProxyServer(E2E_PORT, FRONT_PORT);

  const chrome = spawn(CHROME, [
    `--remote-debugging-port=${CDP_PORT}`,
    `--user-data-dir=${tmpProfile}`,
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--window-size=1440,920',
    `${BASE_URL}signup`
  ]);

  let ws;
  try {
    let targets = null;
    for (let i = 0; i < 30; i++) {
      try {
        const res = await fetch(`http://127.0.0.1:${CDP_PORT}/json`);
        targets = await res.json();
        if (targets?.some(t => t.type === 'page')) break;
      } catch (_) { }
      await sleep(250);
    }
    const page = targets?.find(t => t.type === 'page');
    assert(page, 'Chrome CDP target found');
    ws = new WebSocket(page.webSocketDebuggerUrl);

    let msgId = 1;
    const pending = new Map();
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && pending.has(msg.id)) {
        pending.get(msg.id)(msg);
        pending.delete(msg.id);
      }
    };
    const send = (method, params = {}) => new Promise((resolveMsg) => {
      const id = msgId++;
      pending.set(id, resolveMsg);
      ws.send(JSON.stringify({ id, method, params }));
    });
    await new Promise(r => (ws.onopen = r));
    await send('Runtime.enable');
    await send('Page.enable');

    const evalCode = async (expression) => {
      const res = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
      if (res.result?.exceptionDetails) {
        throw new Error(res.result.exceptionDetails.exception?.description || 'Eval error');
      }
      return res.result?.result?.value;
    };

    for (let i = 0; i < 30; i++) {
      const signupReady = await evalCode(`document.querySelectorAll('#su-state option[value="GA"], #su-state option[value="SC"]').length >= 2`).catch(() => false);
      if (signupReady) break;
      await sleep(250);
    }
    const signupStateOpts = await evalCode(`Array.from(document.querySelectorAll('#su-state option')).map(o => o.value)`);
    check(signupStateOpts.includes('GA') && signupStateOpts.includes('SC'), '/signup page renders required active State selector (GA, SC)');

    // 1. Server-Verified Payment, Immediate Subscription Activation (/landing/) & Unmodified POS Layout
    console.log('--- Step 1: Server-Verified Checkout, Landing Registration & Unmodified POS Layout ---');
    const plansRes = await api(API_URL, '/api/subscription/plans');
    check(plansRes.status === 200 && Array.isArray(plansRes.data?.plans) && plansRes.data.plans.length === 3, 'Subscription plans endpoint lists 3 plans');

    const csRes = await api(API_URL, '/api/payments/create-checkout-session', {
      method: 'POST',
      body: JSON.stringify({ planId: 'pro', billingCycle: 'monthly' })
    });
    assert(csRes.status === 200 && csRes.data?.sessionId, 'Checkout session created');
    const paidPayload = JSON.stringify({
      id: `evt_e2e_${Date.now()}`,
      type: 'checkout.session.completed',
      data: {
        object: {
          id: csRes.data.sessionId,
          amount_total: 9900,
          currency: 'usd',
          payment_status: 'paid',
          metadata: { planId: 'pro', billingCycle: 'monthly' }
        }
      }
    });
    const whRes = await fetch(`${API_URL}/api/payments/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'stripe-signature': signStripeWebhook(paidPayload, WEBHOOK_SECRET) },
      body: paidPayload
    });
    check(whRes.status === 200, 'Signed payment webhook confirmed payment server-side');

    const ts = Date.now();
    const storeName = `Peachtree Lotto #${ts}`;
    const ownerUsername = `peachtree_${ts}`;
    const ownerEmail = `owner.${ts}@peachtree.example`;
    const ownerPass = 'Peachtree2026!';
    const retailerId = `GA-PT-${String(ts).slice(-5)}`;

    await send('Page.navigate', { url: `${BASE_URL}landing/?checkout_session_id=${encodeURIComponent(csRes.data.sessionId)}` });
    for (let i = 0; i < 30; i++) {
      const hasGaOpt = await evalCode(`Boolean(document.querySelector('#sub-lottery-state option[value="GA"]') && document.getElementById('subscribe-account-form'))`).catch(() => false);
      if (hasGaOpt) break;
      await sleep(200);
    }

    await evalCode(`(async () => {
      document.getElementById('sub-plan').value = 'pro';
      document.getElementById('sub-billing-cycle').value = 'monthly';
      document.getElementById('sub-store-name').value = ${JSON.stringify(storeName)};
      document.getElementById('sub-owner-name').value = 'Maya Lin';
      document.getElementById('sub-email').value = ${JSON.stringify(ownerEmail)};
      document.getElementById('sub-phone').value = '(404) 555-0148';
      document.getElementById('sub-address').value = '120 Peachtree St, Atlanta, GA 30303';
      const stSel = document.getElementById('sub-lottery-state');
      stSel.value = 'GA';
      stSel.dispatchEvent(new Event('change', { bubbles: true }));
      document.getElementById('sub-username').value = ${JSON.stringify(ownerUsername)};
      document.getElementById('sub-password').value = ${JSON.stringify(ownerPass)};
      document.getElementById('sub-retailer-id').value = ${JSON.stringify(retailerId)};
      document.getElementById('sub-tax-id').value = 'FEIN-84-992104';
      document.getElementById('sub-license-expiry').value = '2028-06-30';

      const licFile = new File(['Georgia State Lottery Retailer Certificate - Pending Review'], 'ga_retailer_cert.txt', { type: 'text/plain' });
      const dt = new DataTransfer();
      dt.items.add(licFile);
      const fileInp = document.getElementById('sub-license-files');
      fileInp.files = dt.files;
      fileInp.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise(r => setTimeout(r, 250));

      document.getElementById('subscribe-account-form').dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
    })()`);

    for (let i = 0; i < 30; i++) {
      const done = await evalCode(`Boolean(document.getElementById('sub-success-panel') && !document.getElementById('sub-success-panel').hidden)`).catch(() => false);
      if (done) break;
      await sleep(200);
    }

    const landingResult = await evalCode(`(() => ({
      panelVisible: Boolean(document.getElementById('sub-success-panel') && !document.getElementById('sub-success-panel').hidden),
      sub: document.getElementById('sub-status-sub')?.textContent || '',
      access: document.getElementById('sub-status-access')?.textContent || '',
      docs: document.getElementById('sub-status-docs')?.textContent || '',
      retailer: document.getElementById('sub-status-retailer')?.textContent || '',
      launchHref: document.getElementById('sub-launch-pos-btn')?.getAttribute('href') || '',
      errText: document.getElementById('sub-form-feedback')?.textContent || ''
    }))()`);
    check(landingResult.panelVisible, `Landing checkout modal activated subscription cleanly (${landingResult.errText || 'ok'})`);
    check(landingResult.launchHref === '/app/', `Landing Launch POS link points to /app/ (got ${landingResult.launchHref})`);

    await evalCode(`document.getElementById('sub-launch-pos-btn')?.click()`);
    for (let i = 0; i < 30; i++) {
      const posUp = await evalCode(`Boolean(location.pathname.startsWith('/app') && document.querySelector('.pos-app-layout')?.style.display === 'flex')`).catch(() => false);
      if (posUp) break;
      await sleep(200);
    }
    await sleep(600);

    const immediateSession = await evalCode(`(() => {
      const s = JSON.parse(sessionStorage.getItem('lotto_session_user') || '{}');
      const token = sessionStorage.getItem('lotto_store_token') || '';
      return {
        tokenPresent: token.split('.').length === 3,
        token,
        storeId: s.storeId,
        isAdmin: s.isAdmin,
        lotteryJurisdiction: s.lotteryJurisdiction,
        subscriptionStatus: s.subscriptionStatus,
        documentStatus: s.documentStatus,
        retailerAuthStatus: s.retailerAuthStatus,
        softwareAccessStatus: s.softwareAccessStatus,
        posVisible: document.querySelector('.pos-app-layout')?.style.display === 'flex',
        complianceBarElement: document.getElementById('storeComplianceNoticeBar')
      };
    })()`);

    check(immediateSession.tokenPresent && immediateSession.isAdmin === false && Boolean(immediateSession.storeId), 'Customer received immediate Store JWT session');
    check(immediateSession.lotteryJurisdiction === 'GA', `Registered store state saved as GA (got ${immediateSession.lotteryJurisdiction})`);
    check(immediateSession.posVisible, 'Customer entered isolated Store POS software immediately after checkout');
    check(immediateSession.complianceBarElement === null, 'POS layout preserved: #storeComplianceNoticeBar is completely removed from POS DOM');
    check(
      immediateSession.subscriptionStatus === 'ACTIVE' &&
      immediateSession.documentStatus === 'PENDING_REVIEW' &&
      immediateSession.retailerAuthStatus === 'PENDING_VERIFICATION' &&
      immediateSession.softwareAccessStatus === 'ACTIVE',
      '4 separated account statuses preserved accurately'
    );

    const storeId = immediateSession.storeId;
    const storeToken1 = immediateSession.token;

    // 2. Official Lottery Retailer Authorization Safeguard (Direct + Offline Sync)
    console.log('\n--- Step 2: Enforce Official Retailer Auth on Selling & Offline Sync Routes ---');
    const blockedSaleServer = await api(API_URL, '/api/inventory/sale', {
      method: 'POST',
      headers: { 'x-store-token': storeToken1, 'x-store-id': storeId },
      body: JSON.stringify({ storeId, packNumber: '999001', quantity: 1 })
    });
    check(blockedSaleServer.status === 403 && blockedSaleServer.data?.code === 'RETAILER_AUTH_REQUIRED', 'Server blocks /api/inventory/sale while retailerAuthStatus=PENDING_VERIFICATION');

    const blockedOfflineSalesSync = await api(API_URL, '/api/sync-pos-state', {
      method: 'POST',
      headers: { 'x-store-token': storeToken1, 'x-store-id': storeId },
      body: JSON.stringify({
        storeId,
        state: {
          storeId,
          soldBarcodes: ['1650554433001'],
          slots: [{ boxNumber: 1, gameName: '5X Money', price: 1, packNumber: '554433', packSize: 300, startTicket: 1, currentTicket: 3, ticketsSold: 2, status: 'ACTIVE' }]
        }
      })
    });
    check(blockedOfflineSalesSync.status === 403 && blockedOfflineSalesSync.data?.code === 'RETAILER_AUTH_REQUIRED', 'Server blocks offline /api/sync-pos-state with ticket sales until retailerAuthStatus=VALID');

    const preSyncGet = await api(API_URL, `/api/pos-state?storeId=${encodeURIComponent(storeId)}`, {
      headers: { 'x-store-token': storeToken1, 'x-store-id': storeId }
    });
    const baseRev = Number(preSyncGet.data?.state?.serverRevision ?? preSyncGet.data?.serverRevision ?? 1) || 1;
    const syncSave = await api(API_URL, '/api/sync-pos-state', {
      method: 'POST',
      headers: { 'x-store-token': storeToken1, 'x-store-id': storeId },
      body: JSON.stringify({
        storeId,
        state: {
          storeId,
          storeName,
          lotteryJurisdiction: 'GA',
          serverRevision: baseRev,
          lastUpdated: Date.now() + 5000,
          shiftNumber: 4,
          shiftStatus: 'SHIFT_IN_PROGRESS',
          slots: [{ boxNumber: 1, gameName: '5X Money', price: 1, packNumber: '554433', packSize: 300, startTicket: 1, currentTicket: 1, ticketsSold: 0, status: 'ACTIVE' }],
          inStockInventory: [{ packNumber: '887766', gameName: 'Hit 100', price: 2 }]
        }
      })
    });
    check(syncSave.status === 200 && syncSave.data?.success, 'Non-selling POS configuration sync succeeds while softwareAccessStatus=ACTIVE');

    const adminLogin = await api(API_URL, '/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username: 'admin', password: ADMIN_PASS, mode: 'ADMIN' })
    });
    assert(adminLogin.status === 200 && adminLogin.data?.token, 'Admin login succeeded');
    const adminToken = adminLogin.data.token;

    const verifyRetailerRes = await api(API_URL, `/api/admin/stores/${encodeURIComponent(storeId)}/verify-documents`, {
      method: 'POST',
      headers: { 'x-admin-token': adminToken },
      body: JSON.stringify({ documentStatus: 'APPROVED', retailerAuthStatus: 'VALID', adminNotes: 'Verified' })
    });
    check(verifyRetailerRes.status === 200 && verifyRetailerRes.data?.store?.canSellLottery === true, 'Admin confirming official retailerAuthStatus=VALID unlocks sales');

    // 3. Admin Suspension, Immediate Revocation & Sign-In Flow Resubmission
    console.log('\n--- Step 3: Suspension, Browser Sign-Out & Sign-In Resubmission Flow ---');
    const suspReason = 'Incomplete state lottery retailer certificate — missing official seal.';
    const suspendRes = await api(API_URL, `/api/admin/stores/${encodeURIComponent(storeId)}/suspend`, {
      method: 'POST',
      headers: { 'x-admin-token': adminToken },
      body: JSON.stringify({ reason: suspReason, documentStatus: 'ACTION_REQUIRED' })
    });
    check(suspendRes.status === 200 && suspendRes.data?.store?.softwareAccessStatus === 'SUSPENDED', 'Admin suspension sets softwareAccessStatus=SUSPENDED');

    await evalCode(`(async () => { if (typeof window.refreshStoreComplianceStatus === 'function') await window.refreshStoreComplianceStatus(); })()`);
    for (let i = 0; i < 30; i++) {
      const onSignIn = await evalCode(`location.pathname === '/signin' && Boolean(document.getElementById('signin-suspended-box'))`).catch(() => false);
      if (onSignIn) break;
      await sleep(200);
    }

    const uiSuspendedState = await evalCode(`(() => ({
      signInPath: location.pathname,
      tokenGone: !sessionStorage.getItem('lotto_store_token'),
      suspDetailText: document.getElementById('signin-suspended-reason')?.textContent || '',
      resubBtnVisible: Boolean(document.getElementById('signin-open-resubmit-btn')?.offsetWidth > 0)
    }))()`);
    check(
      uiSuspendedState.signInPath === '/signin' && uiSuspendedState.tokenGone && uiSuspendedState.suspDetailText.includes('missing official seal') && uiSuspendedState.resubBtnVisible,
      'Suspended store signed out to /signin with suspension reason & corrected-doc submission accessible'
    );

    const storePosFile = join(tmpDataDir, `pos_state_${storeId}.json`);
    const preservedPos = JSON.parse(readFileSync(storePosFile, 'utf8'));
    check(preservedPos.shiftNumber === 4 && preservedPos.slots?.[0]?.packNumber === '554433', 'Existing inventory and shift state preserved intact on disk');

    await evalCode(`(() => {
      const setVal = (el, val) => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        setter.call(el, val);
        el.dispatchEvent(new Event('input', { bubbles: true }));
      };
      setVal(document.getElementById('signin-identifier'), ${JSON.stringify(ownerEmail)});
      setVal(document.getElementById('signin-password'), ${JSON.stringify(ownerPass)});
      document.getElementById('signin-open-resubmit-btn')?.click();
    })()`);
    await sleep(250);
    await evalCode(`(() => {
      const setVal = (el, val) => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        setter.call(el, val);
        el.dispatchEvent(new Event('input', { bubbles: true }));
      };
      setVal(document.getElementById('resub-retailer-id'), ${JSON.stringify(retailerId)});
      setVal(document.getElementById('resub-notes'), 'Uploaded official stamped certificate PDF.');
      const fixedFile = new File(['Official Sealed Georgia Lottery Retailer Permit'], 'official_stamped_permit.txt', { type: 'text/plain' });
      const dt = new DataTransfer();
      dt.items.add(fixedFile);
      const inp = document.getElementById('resub-files');
      inp.files = dt.files;
      inp.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await sleep(250);
    await evalCode(`document.getElementById('signin-resubmit-form')?.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }))`);
    for (let i = 0; i < 25; i++) {
      const resubDone = await evalCode(`Boolean(document.getElementById('resub-feedback-success'))`).catch(() => false);
      if (resubDone) break;
      await sleep(200);
    }

    const afterResubDetails = await api(API_URL, `/api/admin/stores/${encodeURIComponent(storeId)}/details`, {
      headers: { 'x-admin-token': adminToken }
    });
    check(
      afterResubDetails.data?.store?.documentStatus === 'PENDING_REVIEW' && afterResubDetails.data?.store?.softwareAccessStatus === 'SUSPENDED',
      'Corrected documents queued without self-reactivating POS access'
    );

    // 4. Admin UI Reapproval & Restored POS Login (real /signin, zero ?bypass_login)
    await evalCode(`(() => {
      const setVal = (el, val) => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        setter.call(el, val);
        el.dispatchEvent(new Event('input', { bubbles: true }));
      };
      setVal(document.getElementById('signin-identifier'), 'admin');
      setVal(document.getElementById('signin-password'), ${JSON.stringify(ADMIN_PASS)});
      document.getElementById('signin-identifier')?.closest('form')?.querySelector('button[type="submit"]')?.click();
    })()`);
    let adminUp = false;
    for (let i = 0; i < 40; i++) {
      adminUp = await evalCode(`location.pathname.startsWith('/app') && Boolean(document.querySelector('#adminDashboardSubnav [data-admin-tab="stores"]'))`).catch(() => false);
      if (adminUp) break;
      await sleep(200);
    }
    assert(adminUp, 'Admin signed in via /signin and opened #admin stores nav');
    await evalCode(`document.querySelector('#adminDashboardSubnav [data-admin-tab="stores"]')?.click();`);
    let inspectBtnReady = false;
    for (let i = 0; i < 30; i++) {
      inspectBtnReady = await evalCode(`Boolean(document.querySelector('.btn-inspect-store[data-store-id="' + ${JSON.stringify(storeId)} + '"]'))`).catch(() => false);
      if (inspectBtnReady) break;
      await sleep(200);
    }
    assert(inspectBtnReady, 'Admin Stores table rendered inspect button for suspended store');
    await evalCode(`document.querySelector('.btn-inspect-store[data-store-id="' + ${JSON.stringify(storeId)} + '"]')?.click();`);
    let readyReapprove = false;
    for (let i = 0; i < 30; i++) {
      readyReapprove = await evalCode(`Boolean(document.getElementById('adminStoreControlModal')?.open && document.getElementById('adminReapproveNotesInput') && document.getElementById('btnAdminConfirmReapprove'))`).catch(() => false);
      if (readyReapprove) break;
      await sleep(200);
    }
    assert(readyReapprove, 'Admin store control modal opened with #adminReapproveNotesInput');
    await evalCode(`
      document.getElementById('adminReapproveNotesInput').value = 'Verified stamped retailer certificate.';
      document.getElementById('adminReapproveConfirmDocs').checked = true;
      document.getElementById('btnAdminConfirmReapprove').click();
    `);
    for (let i = 0; i < 30; i++) {
      const reapproved = await api(API_URL, `/api/admin/stores/${encodeURIComponent(storeId)}/details`, {
        headers: { 'x-admin-token': adminToken }
      }).catch(() => null);
      if (reapproved?.data?.store?.softwareAccessStatus === 'ACTIVE') break;
      await sleep(200);
    }
    await evalCode(`document.getElementById('closeAdminStoreCtrlModalBtn')?.click();`);

    await evalCode(`if (typeof signOutUser === 'function') signOutUser();`);
    let signInReady = false;
    for (let i = 0; i < 100; i++) {
      signInReady = await evalCode(`location.pathname === '/signin' && Boolean(document.getElementById('signin-identifier'))`).catch(() => false);
      if (signInReady) break;
      await sleep(200);
    }
    assert.equal(signInReady, true, '/signin form mounted');
    await evalCode(`(() => {
      try { localStorage.removeItem('lotto_track_pos_data_v3_' + ${JSON.stringify(storeId)}); } catch (_) {}
      const setVal = (el, val) => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        setter.call(el, val);
        el.dispatchEvent(new Event('input', { bubbles: true }));
      };
      setVal(document.getElementById('signin-identifier'), ${JSON.stringify(ownerEmail)});
      setVal(document.getElementById('signin-password'), ${JSON.stringify(ownerPass)});
      document.getElementById('signin-identifier')?.closest('form')?.querySelector('button[type="submit"]')?.click();
    })()`);
    for (let i = 0; i < 40; i++) {
      const posBack = await evalCode(`Boolean(location.pathname.startsWith('/app') && document.querySelector('.pos-app-layout')?.style.display === 'flex' && (window.state?.slots?.[0]?.packNumber === '554433'))`).catch(() => false);
      if (posBack) break;
      await sleep(200);
    }

    const restoredSession = await evalCode(`(() => ({
      posVisible: document.querySelector('.pos-app-layout')?.style.display === 'flex',
      shiftNumber: window.state?.shiftNumber,
      packInBox1: window.state?.slots?.[0]?.packNumber,
      inStockCount: window.state?.inStockInventory?.length || 0,
      noComplianceBar: document.getElementById('storeComplianceNoticeBar') === null
    }))()`);
    check(
      restoredSession.posVisible && restoredSession.shiftNumber === 4 && restoredSession.packInBox1 === '554433' && restoredSession.inStockCount === 1 && restoredSession.noComplianceBar,
      'Reapproved customer signs back in with preserved inventory and unmodified POS layout'
    );

    console.log('\n====================================================================');
    console.log(`   SUBSCRIPTION & SUSPENSION E2E RESULTS: Passed: ${passed}, Failed: ${failed}`);
    console.log('====================================================================\n');
  } finally {
    try { ws?.close(); } catch (_) { }
    try { chrome.kill(); } catch (_) { }
    try { proxySrv.close(); } catch (_) { }
    try { testServer.kill(); } catch (_) { }
    try { rmSync(tmpProfile, { recursive: true, force: true }); } catch (_) { }
    try { rmSync(tmpDataDir, { recursive: true, force: true }); } catch (_) { }
  }

  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error('Subscription & Suspension E2E fatal error:', err);
  process.exit(1);
});
