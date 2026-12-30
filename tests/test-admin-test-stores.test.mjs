// Isolated E2E test: Admin test stores (GA/SC), real client store read-only guard,
// 30-minute typed-name unlock + auto-expiry + audit logs, owner/cashier unaffected,
// test-store report emails restricted to OWNER_REPORT_COPY_EMAIL, and Admin Email status UI.
// Own server on free port, temp DATA_DIR, offline DB, mock Brevo, real /signin; never 3001/5173 or server_data.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

function makeTestHash(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.pbkdf2Sync(pw, salt, 600000, 32, 'sha256').toString('hex');
  return `pbkdf2$sha256$600000$${salt}$${hash}`;
}

function getFreePort() {
  return new Promise((res, rej) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); });
    s.on('error', rej);
  });
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

async function waitFor(fn, timeoutMs = 6000, intervalMs = 100) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (await fn()) return true;
    await sleep(intervalMs);
  }
  return false;
}

// Mock Brevo HTTP server
let mockBrevoStatus = 201;
let mockBrevoMsgId = 1;
const mockBrevoReqs = [];
const mockBrevo = http.createServer((req, res) => {
  let body = '';
  req.on('data', c => { body += c; });
  req.on('end', () => {
    let parsed = null;
    try { parsed = JSON.parse(body); } catch (_) { }
    mockBrevoReqs.push({ method: req.method, url: req.url, body: parsed });
    res.writeHead(mockBrevoStatus, { 'Content-Type': 'application/json' });
    if (mockBrevoStatus >= 400) {
      res.end(JSON.stringify({ message: 'Sender not verified' }));
    } else {
      res.end(JSON.stringify({ messageId: `<adm-test-msg-${mockBrevoMsgId++}@local.test>` }));
    }
  });
});
await new Promise(r => mockBrevo.listen(0, '127.0.0.1', r));
const mockBrevoUrl = `http://127.0.0.1:${mockBrevo.address().port}/v3/smtp/email`;

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lotto-admin-test-stores-'));
const clockLoaderPath = path.join(dataDir, 'clock-offset-loader.mjs');
fs.writeFileSync(clockLoaderPath, `
let offsetMs = 0;
const realNow = Date.now.bind(Date);
Date.now = () => realNow() + offsetMs;
process.on('message', (msg) => {
  if (msg && msg.type === 'ADVANCE_MS') offsetMs += Number(msg.ms) || 0;
});
`);

const adminPw = 'adm_' + crypto.randomBytes(6).toString('hex');
const scOwnerPw = 'sco_' + crypto.randomBytes(6).toString('hex');
const scCashierPw = 'scc_' + crypto.randomBytes(6).toString('hex');

fs.writeFileSync(path.join(dataDir, 'admin_state.json'), JSON.stringify({
  admins: [
    { id: 'adm_1', username: 'admin', password_hash: makeTestHash(adminPw), full_name: 'Platform Admin', email: 'admin-owner@example.invalid', role: 'SUPER_ADMIN', is_active: 1, created_at: new Date().toISOString() }
  ],
  stores: [
    { storeId: 'store_amigo', storeName: 'AMIGO FOOD MART', ownerUsername: 'amigo', reportEmail: 'amigo-client@example.invalid', totalBoxes: 65, authorizationStatus: 'APPROVED', operationalStatus: 'ACTIVE', subscriptionStatus: 'ACTIVE', documentStatus: 'APPROVED', retailerAuthStatus: 'VALID', softwareAccessStatus: 'ACTIVE', lotteryJurisdiction: 'GA', lotteryState: 'GA' },
    { storeId: 'store_anish', storeName: 'ANISH STORE', ownerUsername: 'scowner', reportEmail: 'anish-client@example.invalid', totalBoxes: 65, authorizationStatus: 'APPROVED', operationalStatus: 'ACTIVE', subscriptionStatus: 'ACTIVE', documentStatus: 'APPROVED', retailerAuthStatus: 'VALID', softwareAccessStatus: 'ACTIVE', lotteryJurisdiction: 'SC', lotteryState: 'SC' }
  ],
  storeUsers: [
    { id: 'u_sco', storeId: 'store_anish', username: 'scowner', email: 'scowner@example.invalid', normalizedEmail: 'scowner@example.invalid', passwordHash: makeTestHash(scOwnerPw), fullName: 'SC Owner', role: 'STORE_OWNER', accountStatus: 'APPROVED', isActive: true },
    { id: 'u_scc', storeId: 'store_anish', username: 'sccashier', email: 'sccashier@example.invalid', normalizedEmail: 'sccashier@example.invalid', passwordHash: makeTestHash(scCashierPw), fullName: 'SC Cashier', role: 'CASHIER', accountStatus: 'APPROVED', isActive: true }
  ],
  storeSessions: [], catalog: [], ticketRequests: [], approvedTickets: [], allocations: [], applications: [], feedback: [], auditLogs: []
}, null, 2));

const anishInitialState = {
  storeId: 'store_anish',
  storeName: 'ANISH STORE',
  lotteryJurisdiction: 'SC',
  lotteryState: 'SC',
  totalSlots: 65,
  shiftNumber: 1,
  shiftStatus: 'IN_PROGRESS',
  serverRevision: 1,
  settingsReportEmails: ['anish-client@example.invalid'],
  slots: Array.from({ length: 65 }, (_, i) => ({
    boxNumber: i + 1,
    status: i === 0 ? 'ACTIVE' : 'EMPTY',
    gameId: i === 0 ? 'sc1703' : null,
    gameName: i === 0 ? 'Mighty Jumbo Bucks' : null,
    packNumber: i === 0 ? '048373' : null,
    packSize: i === 0 ? 30 : null,
    price: i === 0 ? 10 : null,
    startTicket: 0,
    currentTicket: i === 0 ? 2 : 0,
    ticketsSold: 0
  })),
  inStockInventory: [],
  soldOutThisShift: [],
  shiftHistory: [],
  dayReports: [],
  partialTakeOuts: [],
  lastSavedAt: new Date().toISOString()
};
fs.writeFileSync(path.join(dataDir, 'pos_state_store_anish.json'), JSON.stringify(anishInitialState, null, 2));

const port = await getFreePort();
const baseUrl = `http://127.0.0.1:${port}`;
const serverProc = spawn(process.execPath, ['--import', pathToFileURL(clockLoaderPath).href, path.join(ROOT, 'server.js')], {
  cwd: ROOT,
  env: {
    ...process.env,
    DATA_DIR: dataDir,
    PORT: String(port),
    HOST: '127.0.0.1',
    NODE_ENV: 'test',
    ALLOW_JSON_ONLY_STORAGE: 'true',
    DB_HOST: '127.0.0.1',
    DB_PORT: '1',
    DB_NAME: 'jackpotlo_test',
    MAIL_PROVIDER: 'brevo',
    BREVO_API_URL: mockBrevoUrl,
    BREVO_API_KEY: 'mock-key-never-real',
    MAIL_FROM_EMAIL: 'reports@example.invalid',
    MAIL_FROM_NAME: 'LottoTrack Test',
    OWNER_REPORT_COPY_EMAIL: 'owner-copy@example.invalid'
  },
  stdio: ['ignore', 'pipe', 'pipe', 'ipc']
});

async function apiLogin(identifier, password) {
  const r = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ identifier, password })
  });
  const d = await r.json();
  assert.equal(r.ok && Boolean(d.token), true, `Login failed for ${identifier}: ${JSON.stringify(d)}`);
  return d.token;
}

let chromeProc = null;
let chromeWs = null;
let cdpId = 1;
const cdpPending = new Map();
async function cdpSend(method, params = {}) {
  const id = cdpId++;
  return new Promise((resolve, reject) => {
    cdpPending.set(id, { resolve, reject });
    chromeWs.send(JSON.stringify({ id, method, params }));
  });
}
async function evalJs(expression) {
  const res = await cdpSend('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (res.exceptionDetails) {
    throw new Error(`Browser JS error: ${res.exceptionDetails.text} ${res.exceptionDetails.exception?.description || ''}`);
  }
  return res.result?.value;
}
async function browserSignIn(identifier, password) {
  await cdpSend('Page.navigate', { url: `${baseUrl}${identifier === 'admin' ? '/admin' : ''}/signin` });
  let signInReady = false;
  for (let i = 0; i < 100; i++) {
    if (await evalJs(`Boolean(document.getElementById('signin-identifier'))`)) {
      signInReady = true;
      break;
    }
    await sleep(200);
  }
  assert.equal(signInReady, true, '/signin form mounted');
  await evalJs(`
    (() => {
      const setVal = (id, v) => {
        const el = document.getElementById(id);
        const s = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        s.call(el, v);
        el.dispatchEvent(new Event('input', { bubbles: true }));
      };
      setVal('signin-identifier', ${JSON.stringify(identifier)});
      setVal('signin-password', ${JSON.stringify(password)});
      document.getElementById('btn-signin-submit')?.click() || document.querySelector('form')?.requestSubmit();
    })()
  `);
}

let passed = 0;
async function test(name, fn) {
  await fn();
  passed++;
  console.log(`PASS: ${name}`);
}

try {
  const ready = await waitFor(async () => {
    try { return (await fetch(`${baseUrl}/api/health`)).ok; } catch (_) { return false; }
  }, 15000, 150);
  assert.equal(ready, true, 'Isolated server started');

  const adminTok = await apiLogin('admin', adminPw);
  const scOwnerTok = await apiLogin('scowner@example.invalid', scOwnerPw);
  const scCashierTok = await apiLogin('sccashier@example.invalid', scCashierPw);

  await test('Test stores auto-created (GA + SC), sorted first, excluded from client totals, hidden from client sessions', async () => {
    const ov = await (await fetch(`${baseUrl}/api/admin/overview`, { headers: { Authorization: `Bearer ${adminTok}` } })).json();
    assert.equal(ov.stats.totalStores, 2, `Expected 2 real client stores in overview, got ${ov.stats.totalStores}`);
    assert.equal(ov.stats.testStoresCount, 3);

    const storesRes = await (await fetch(`${baseUrl}/api/admin/stores`, { headers: { Authorization: `Bearer ${adminTok}` } })).json();
    assert.equal(storesRes.stores[0].isTestStore, true);
    assert.equal(storesRes.stores[1].isTestStore, true);
    const ids = storesRes.stores.map(s => s.storeId);
    assert.ok(ids.includes('store_admin_test_ga') && ids.includes('store_admin_test_sc'));
    const gaT = storesRes.stores.find(s => s.storeId === 'store_admin_test_ga');
    const scT = storesRes.stores.find(s => s.storeId === 'store_admin_test_sc');
    assert.equal(gaT.lotteryJurisdiction, 'GA');
    assert.equal(gaT.retailerAuthStatus, 'VALID');
    assert.equal(scT.lotteryJurisdiction, 'SC');
    assert.equal(scT.retailerAuthStatus, 'VALID');
    const ohT = storesRes.stores.find(s => s.storeId === 'store_admin_test_oh');
    assert.deepEqual([ohT.lotteryJurisdiction, ohT.lotteryState, ohT.retailerAuthStatus, ohT.isTestStore], ['OH', 'OH', 'VALID', true]);

    // Client session cannot read test store state
    const crossRead = await fetch(`${baseUrl}/api/load-pos-state?storeId=store_admin_test_sc`, {
      headers: { Authorization: `Bearer ${scOwnerTok}`, 'x-store-id': 'store_admin_test_sc' }
    });
    assert.equal(crossRead.status, 403);
  });

  await test('Test SC store writes work; real SC store unchanged; test report email goes ONLY to OWNER_REPORT_COPY_EMAIL', async () => {
    const anishBefore = fs.readFileSync(path.join(dataDir, 'pos_state_store_anish.json'), 'utf8');
    mockBrevoReqs.length = 0;

    const testScLoad = await (await fetch(`${baseUrl}/api/load-pos-state?storeId=store_admin_test_sc`, {
      headers: { Authorization: `Bearer ${adminTok}`, 'x-store-id': 'store_admin_test_sc' }
    })).json();
    assert.equal(testScLoad.success, true);

    const testScState = {
      ...testScLoad.state,
      shiftStatus: 'SHIFT_ENDED',
      shiftNumber: 1,
      shiftStartedAt: '2026-12-21T14:00:00.000Z',
      shiftEndedAt: '2026-12-21T16:00:00.000Z',
      settingsReportEmails: ['client-should-never-get@example.invalid'],
      slots: testScLoad.state.slots.map((s, i) => i === 0 ? {
        ...s, status: 'ACTIVE', gameId: 'sc1703', gameName: 'Mighty Jumbo Bucks', packNumber: '099999', price: 10, packSize: 30, startTicket: 0, currentTicket: 5, ticketsSold: 5
      } : s)
    };
    const saveRes = await fetch(`${baseUrl}/api/sync-pos-state?storeId=store_admin_test_sc`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminTok}`, 'x-store-id': 'store_admin_test_sc' },
      body: JSON.stringify({ storeId: 'store_admin_test_sc', deviceId: 'dev_adm_test_sc', state: testScState })
    });
    assert.equal(saveRes.status, 200);

    const manualSend = await fetch(`${baseUrl}/api/reports/send-email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminTok}`, 'x-store-id': 'store_admin_test_sc' },
      body: JSON.stringify({ storeId: 'store_admin_test_sc', reportType: 'SHIFT', shiftNumber: 1, targetEmail: 'client-should-never-get@example.invalid' })
    });
    assert.equal(manualSend.status, 200);

    assert.ok(await waitFor(() => mockBrevoReqs.length >= 1), 'Expected test store email to owner copy');
    const recipients = mockBrevoReqs.map(r => r.body?.to?.[0]?.email);
    assert.ok(recipients.every(e => e === 'owner-copy@example.invalid'), `Test store leaked email recipients: ${JSON.stringify(recipients)}`);

    const anishAfter = fs.readFileSync(path.join(dataDir, 'pos_state_store_anish.json'), 'utf8');
    assert.equal(anishAfter, anishBefore, 'Real SC store data must be byte-for-byte unchanged');
  });

  await test('Admin write to real client store returns 403 READ_ONLY_CLIENT_STORE across all write endpoints', async () => {
    const blockedCalls = [
      ['/api/sync-pos-state?storeId=store_anish', { storeId: 'store_anish', state: anishInitialState }],
      ['/api/save-shift-report', { storeId: 'store_anish', shiftNumber: 1, totalLotterySales: 0 }],
      ['/api/save-day-report', { storeId: 'store_anish', date: '2026-12-21', totalLotterySales: 0 }],
      ['/api/log-scan', { storeId: 'store_anish', barcode: '1703-048373-9-002' }],
      ['/api/reports/send-email', { storeId: 'store_anish', reportType: 'SHIFT', shiftNumber: 1 }],
      ['/api/inventory/pending-ticket', { storeId: 'store_anish', gameNumber: '1703', gameName: 'Test' }],
      ['/api/inventory/adjust', { storeId: 'store_anish', packNumber: '048373', reason: 'test' }]
    ];
    for (const [urlPath, payload] of blockedCalls) {
      const r = await fetch(`${baseUrl}${urlPath}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminTok}`, 'x-store-id': 'store_anish' },
        body: JSON.stringify(payload)
      });
      const d = await r.json();
      assert.equal(r.status, 403, `Expected 403 on ${urlPath}, got ${r.status}`);
      assert.equal(d.code, 'READ_ONLY_CLIENT_STORE', `Expected READ_ONLY_CLIENT_STORE on ${urlPath}, got ${JSON.stringify(d)}`);
    }
  });

  await test('Unlock requires exact store name, logs audit trail, allows writes, then auto-locks after 30 minutes', async () => {
    const bad = await fetch(`${baseUrl}/api/admin/stores/store_anish/unlock-edit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminTok}` },
      body: JSON.stringify({ confirmStoreName: 'WRONG NAME' })
    });
    assert.equal(bad.status, 400);

    const okRes = await fetch(`${baseUrl}/api/admin/stores/store_anish/unlock-edit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminTok}` },
      body: JSON.stringify({ confirmStoreName: 'ANISH STORE' })
    });
    const okData = await okRes.json();
    assert.equal(okRes.status, 200);
    assert.equal(okData.unlocked, true);
    assert.ok(okData.remainingMs > 29 * 60 * 1000 && okData.remainingMs <= 30 * 60 * 1000);

    const writeRes = await fetch(`${baseUrl}/api/log-scan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminTok}`, 'x-store-id': 'store_anish' },
      body: JSON.stringify({ storeId: 'store_anish', barcode: '1703-048373-9-002' })
    });
    assert.notEqual(writeRes.status, 403, 'Unlocked admin write must not hit READ_ONLY_CLIENT_STORE');

    const logs = await (await fetch(`${baseUrl}/api/admin/audit-logs`, { headers: { Authorization: `Bearer ${adminTok}` } })).json();
    assert.ok(logs.auditLogs.some(l => l.actionType === 'ADMIN_STORE_EDIT_UNLOCK' && l.storeId === 'store_anish'));
    assert.ok(logs.auditLogs.some(l => l.actionType === 'ADMIN_REAL_STORE_WRITE' && l.storeId === 'store_anish'));

    // Advance server clock by 30 minutes + 2 seconds to verify real server-side auto-expiry
    serverProc.send({ type: 'ADVANCE_MS', ms: 30 * 60 * 1000 + 2000 });
    await sleep(150);

    const expiredWrite = await fetch(`${baseUrl}/api/sync-pos-state?storeId=store_anish`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminTok}`, 'x-store-id': 'store_anish' },
      body: JSON.stringify({ storeId: 'store_anish', state: anishInitialState })
    });
    const expiredBody = await expiredWrite.json();
    assert.equal(expiredWrite.status, 403);
    assert.equal(expiredBody.code, 'READ_ONLY_CLIENT_STORE');
  });

  await test('Store owner and cashier of real store are unaffected (200 writes)', async () => {
    const ownerRes = await fetch(`${baseUrl}/api/sync-pos-state?storeId=store_anish`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${scOwnerTok}`, 'x-store-id': 'store_anish' },
      body: JSON.stringify({ storeId: 'store_anish', deviceId: 'dev_owner', state: { ...anishInitialState, lastSavedAt: new Date().toISOString() } })
    });
    assert.equal(ownerRes.status, 200);

    const cashierRes = await fetch(`${baseUrl}/api/log-scan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${scCashierTok}`, 'x-store-id': 'store_anish' },
      body: JSON.stringify({ storeId: 'store_anish', barcode: '1703-048373-9-002' })
    });
    assert.notEqual(cashierRes.status, 403);
  });

  // Real browser checks via CDP
  const cdpPort = await getFreePort();
  const chromeProfile = fs.mkdtempSync(path.join(os.tmpdir(), 'lotto-admin-chrome-'));
  chromeProc = spawn(CHROME, [
    '--headless=new',
    `--remote-debugging-port=${cdpPort}`,
    `--user-data-dir=${chromeProfile}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-gpu',
    'about:blank'
  ], { stdio: 'ignore' });
  const cdpReady = await waitFor(async () => {
    try { return (await fetch(`http://127.0.0.1:${cdpPort}/json/version`)).ok; } catch (_) { return false; }
  }, 15000, 150);
  assert.equal(cdpReady, true, 'Headless Chrome started');
  const targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
  const wsUrl = targets.find(t => t.type === 'page')?.webSocketDebuggerUrl;
  chromeWs = new WebSocket(wsUrl);
  await new Promise(r => chromeWs.addEventListener('open', r, { once: true }));
  chromeWs.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && cdpPending.has(msg.id)) {
      const { resolve, reject } = cdpPending.get(msg.id);
      cdpPending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message));
      else resolve(msg.result);
    }
  });
  await cdpSend('Page.enable');
  await cdpSend('Runtime.enable');
  const consoleErrors = [];
  chromeWs.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.method === 'Runtime.exceptionThrown') consoleErrors.push(msg.params?.exceptionDetails?.exception?.description || msg.params?.exceptionDetails?.text);
    if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') consoleErrors.push((msg.params.args || []).map(a => a.value ?? a.description).join(' '));
  });

  await test('Browser: admin sees TEST badges at top, chooser modal, Email status tab, red banner on real store, no banner for owner', async () => {
    await browserSignIn('admin', adminPw);
    const adminReady = await waitFor(async () => await evalJs(`document.getElementById('viewAdminDashboard')?.style.display !== 'none'`), 15000, 200);
    assert.equal(adminReady, true, 'Admin dashboard opened');

    // Wait briefly for initial dashboard hydration, then click Store Management tab
    await sleep(600);
    await evalJs(`document.querySelector('[data-admin-tab="stores"]')?.click()`);
    const rowsOk = await waitFor(async () => await evalJs(`document.querySelectorAll('#adminStoresTableBody tr').length >= 4`), 8000, 150);
    if (!rowsOk) {
      const diag = await evalJs(`({ url: location.href, hash: location.hash, rowCount: document.querySelectorAll('#adminStoresTableBody tr').length, bodyHtml: (document.getElementById('adminStoresTableBody')?.innerHTML || '').slice(0, 300), paneDisp: document.getElementById('paneAdminStores')?.style.display })`);
      throw new Error(`Stores table did not render >=4 rows: ${JSON.stringify(diag)} consoleErrors=${JSON.stringify(consoleErrors)}`);
    }
    assert.equal(rowsOk, true, 'Stores table rendered');
    const firstTwo = await evalJs(`Array.from(document.querySelectorAll('#adminStoresTableBody tr')).slice(0, 2).map(tr => tr.textContent)`);
    assert.ok(firstTwo.every(t => t.includes('TEST')), `First two rows should have TEST badge: ${JSON.stringify(firstTwo)}`);

    // Top Switch to Store POS opens chooser with Test GA / Test SC
    await evalJs(`document.getElementById('btnAdminTopSwitchPos')?.click()`);
    const chooserOpen = await evalJs(`Boolean(document.getElementById('adminSwitchPosChooserModal')?.open)`);
    assert.equal(chooserOpen, true, 'Top Switch to Store POS opens chooser modal');
    const chooserText = await evalJs(`document.getElementById('adminSwitchPosChooserModal')?.textContent || ''`);
    assert.ok(chooserText.includes('Test GA store') && chooserText.includes('Test SC store') && chooserText.includes('Test OH store'));
    await evalJs(`document.getElementById('btnCloseAdminPosChooser')?.click()`);

    // Email status tab loads outbox & sends real test email
    mockBrevoReqs.length = 0;
    await evalJs(`document.querySelector('[data-admin-tab="emailStatus"]')?.click()`);
    const emailRowsOk = await waitFor(async () => await evalJs(`document.querySelectorAll('#adminEmailOutboxTableBody tr').length >= 1`), 8000, 150);
    assert.equal(emailRowsOk, true, 'Admin Email status table loaded');
    await evalJs(`document.getElementById('btnAdminSendTestEmail')?.click()`);
    const sentMsgOk = await waitFor(async () => await evalJs(`(document.getElementById('adminSendTestEmailResult')?.textContent || '').includes('Test email sent')`), 8000, 150);
    assert.equal(sentMsgOk, true, 'Send test email displayed real Brevo success');

    // Switch into real client store -> red banner visible
    await evalJs(`document.querySelector('[data-admin-tab="stores"]')?.click()`);
    await waitFor(async () => await evalJs(`Boolean(document.querySelector('.btn-switch-store-pos[data-store-id="store_anish"]'))`), 5000, 100);
    await evalJs(`document.querySelector('.btn-switch-store-pos[data-store-id="store_anish"]')?.click()`);
    const bannerShown = await waitFor(async () => await evalJs(`document.getElementById('adminReadOnlyBanner')?.style.display === 'flex'`), 8000, 150);
    assert.equal(bannerShown, true, 'Red read-only banner shown when admin opens real client store');
    const bannerText = await evalJs(`document.getElementById('adminReadOnlyBannerText')?.textContent || ''`);
    assert.ok(bannerText.includes('REAL CLIENT STORE: view only'), `Unexpected banner text: ${bannerText}`);

    // Log out and sign in as SC owner -> NO red banner
    await evalJs(`localStorage.clear(); sessionStorage.clear();`);
    await browserSignIn('scowner@example.invalid', scOwnerPw);
    const ownerReady = await waitFor(async () => await evalJs(`document.getElementById('viewSellCounter')?.style.display !== 'none'`), 15000, 200);
    assert.equal(ownerReady, true, 'SC owner POS opened');
    const ownerBannerDisplay = await evalJs(`document.getElementById('adminReadOnlyBanner')?.style.display || 'none'`);
    assert.equal(ownerBannerDisplay, 'none', 'Store owner must never see admin read-only banner');
  });

  console.log(`\nALL ${passed} ADMIN TEST STORES & READ-ONLY TESTS PASSED.`);
} finally {
  try { chromeWs?.close(); } catch (_) { }
  try { chromeProc?.kill('SIGKILL'); } catch (_) { }
  try { serverProc.kill('SIGTERM'); } catch (_) { }
  try { mockBrevo.close(); } catch (_) { }
  await sleep(300);
  try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch (_) { }
}
