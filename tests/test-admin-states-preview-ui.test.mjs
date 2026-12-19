import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const API_PORT = 3102;
const VITE_PORT = 5202;
const CDP_PORT = 9372;
const API_URL = `http://127.0.0.1:${API_PORT}`;
const BASE_URL = `http://127.0.0.1:${VITE_PORT}`;
const ARTIFACT_DIR = 'C:\\Users\\Admin\\.gemini\\antigravity\\brain\\e5d66af5-2b32-406b-b7b2-c5318eae9544';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lotto-admin-states-data-'));
const chromeProfileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lotto-admin-states-chrome-'));

let backend = null;
let vite = null;
let chrome = null;
let ws = null;
let passed = 0;

function pass(name) {
  passed++;
  console.log(`  PASS: ${name}`);
}

async function waitForHttp(url, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await fetch(url);
      if (r.ok) return true;
    } catch { }
    await sleep(200);
  }
  return false;
}

function makePbkdf2Hash(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.pbkdf2Sync(password, salt, 600000, 32, 'sha256').toString('hex');
  return `pbkdf2$sha256$600000$${salt}$${hash}`;
}

try {
  const adminPassword = 'AdminTestPass!23';
  const isolatedStores = [
    {
      storeId: 'store_admin',
      storeName: 'ADMIN STORE',
      ownerUsername: 'admin',
      retailerNumber: 'GA-ADM01',
      address: 'Head Office, GA',
      subscriptionStatus: 'ACTIVE',
      documentStatus: 'APPROVED',
      retailerAuthStatus: 'VALID',
      softwareAccessStatus: 'ACTIVE',
      authorizationStatus: 'APPROVED',
      lotteryJurisdiction: 'GA',
      lotteryState: 'GA',
      totalBoxes: 65
    },
    {
      storeId: 'store_ga_iso',
      storeName: 'PEACH TEST MART',
      ownerUsername: 'peach_owner',
      retailerNumber: 'GA-77001',
      address: '100 Peachtree St, Atlanta, GA',
      subscriptionStatus: 'ACTIVE',
      documentStatus: 'APPROVED',
      retailerAuthStatus: 'VALID',
      softwareAccessStatus: 'ACTIVE',
      authorizationStatus: 'APPROVED',
      lotteryJurisdiction: 'GA',
      lotteryState: 'GA',
      totalBoxes: 65
    },
    {
      storeId: 'store_sc_iso',
      storeName: 'PALMETTO TEST MART',
      ownerUsername: 'palmetto_owner',
      retailerNumber: 'SC-66002',
      address: '200 Main St, Columbia, SC',
      subscriptionStatus: 'ACTIVE',
      documentStatus: 'APPROVED',
      retailerAuthStatus: 'VALID',
      softwareAccessStatus: 'ACTIVE',
      authorizationStatus: 'APPROVED',
      lotteryJurisdiction: 'SC',
      lotteryState: 'SC',
      totalBoxes: 65
    }
  ];

  fs.writeFileSync(path.join(tempDataDir, 'admin_state.json'), JSON.stringify({
    admins: [{
      id: 'adm_test_1',
      username: 'admin',
      password_hash: makePbkdf2Hash(adminPassword),
      full_name: 'Test Admin',
      email: 'admin@test.local',
      role: 'SUPER_ADMIN',
      is_active: 1
    }],
    stores: isolatedStores,
    applications: [],
    catalog: [],
    ticketRequests: [],
    allocations: [],
    auditLogs: [],
    feedback: [],
    lotteryStates: [
      { code: 'GA', name: 'Georgia', bookDigits: 7, barcodeRule: 'GA', isActive: true },
      { code: 'SC', name: 'South Carolina', bookDigits: 6, barcodeRule: 'SC', isActive: true }
    ]
  }, null, 2));

  backend = spawn(process.execPath, ['server.js'], {
    env: {
      ...process.env,
      NO_SERVER_LISTEN: 'false',
      PORT: String(API_PORT),
      DATA_DIR: tempDataDir,
      IS_TEST_BACKEND: 'true',
      DB_NAME: 'jackpotlo_test',
      NODE_ENV: 'test'
    },
    stdio: 'ignore'
  });
  vite = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--port', String(VITE_PORT), '--strictPort'], {
    env: { ...process.env, VITE_PORT: String(VITE_PORT), VITE_API_TARGET: API_URL },
    stdio: 'ignore'
  });

  assert.equal(await waitForHttp(`${API_URL}/api/health`, 15000), true, 'Isolated API ready');
  assert.equal(await waitForHttp(`${BASE_URL}/app/?bypass_login=1`, 20000), true, 'Isolated Vite ready');

  const loginResp = await fetch(`${API_URL}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'admin', password: adminPassword })
  });
  const loginJson = await loginResp.json();
  assert.equal(loginResp.ok && loginJson.success && Boolean(loginJson.token), true, 'Isolated admin login succeeded');

  chrome = spawn(CHROME, [
    `--remote-debugging-port=${CDP_PORT}`,
    `--user-data-dir=${chromeProfileDir}`,
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--window-size=1440,900',
    `${BASE_URL}/app/?bypass_login=1`
  ], { stdio: 'ignore' });

  let page = null;
  for (let i = 0; i < 40; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json`)).json();
      page = list.find(t => t.type === 'page');
      if (page) break;
    } catch { }
    await sleep(250);
  }
  assert.ok(page, 'Chrome CDP page ready');

  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise(res => ws.onopen = res);
  let seq = 1;
  const cbs = new Map();
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && cbs.has(msg.id)) {
      cbs.get(msg.id)(msg.result);
      cbs.delete(msg.id);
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

  for (let i = 0; i < 40; i++) {
    const ready = await evalJs(`typeof window.showAdminDashboardView === 'function' && typeof window.switchStore === 'function'`);
    if (ready) break;
    await sleep(250);
  }

  // Authenticate as isolated SUPER_ADMIN and open #admin/states
  await evalJs(`(() => {
    const tok = ${JSON.stringify(loginJson.token)};
    const sessUser = {
      id: 'adm_test_1',
      username: 'admin',
      name: 'Platform Administrator',
      email: 'admin@test.local',
      role: 'SUPER_ADMIN',
      isAdmin: true,
      storeId: 'store_admin',
      posStoreId: 'store_admin',
      activeView: 'admin'
    };
    localStorage.setItem('lotto_admin_token', tok);
    sessionStorage.setItem('lotto_admin_token', tok);
    localStorage.setItem('lotto_session_user', JSON.stringify(sessUser));
    sessionStorage.setItem('lotto_session_user', JSON.stringify(sessUser));
    window.showAdminDashboardView();
  })()`);
  await sleep(600);

  await evalJs(`document.querySelector('#adminDashboardSubnav [data-admin-tab="states"]')?.click()`);
  for (let i = 0; i < 30; i++) {
    const ready = await evalJs(`Boolean(document.querySelector('#adminLotteryStatesList .admin-states-table tbody tr')) && Boolean(document.querySelector('#adminStatePreviewOutput [data-preview-pack]'))`);
    if (ready) break;
    await sleep(200);
  }

  console.log('\n=== ADMIN DASHBOARD STATE TESTING + UI ALIGNMENT SUITE ===\n');

  // 1. Verify GA Preview + Desktop Table & Form Alignment
  const gaCheck = await evalJs(`(() => {
    const sel = document.getElementById('adminPreviewStateSelect');
    sel.value = 'GA';
    sel.dispatchEvent(new Event('change', { bubbles: true }));

    const ths = Array.from(document.querySelectorAll('#adminLotteryStatesList .admin-states-table thead th'));
    const headers = ths.map(e => e.textContent.trim());
    const rows = Array.from(document.querySelectorAll('#adminLotteryStatesList .admin-states-table tbody tr'));
    const gaRowTds = Array.from(rows[0].querySelectorAll('td'));
    const colAlignDiffs = ths.slice(0, 5).map((th, idx) => Math.abs(th.getBoundingClientRect().left - gaRowTds[idx].getBoundingClientRect().left));
    const editThRect = ths[5].getBoundingClientRect();
    const editBtnRect = gaRowTds[5].querySelector('button').getBoundingClientRect();
    const editAligned = editBtnRect.right <= editThRect.right + 2 && editBtnRect.left >= editThRect.left - 2;

    const formEls = [
      document.getElementById('adminStateCodeInput'),
      document.getElementById('adminStateNameInput'),
      document.getElementById('adminStateDigitsSelect'),
      document.getElementById('adminStateRuleSelect'),
      document.querySelector('.admin-state-checkbox-label'),
      document.querySelector('.admin-state-submit-btn')
    ].map(el => el.getBoundingClientRect());
    let formOverlap = false;
    for (let i = 0; i < formEls.length; i++) {
      for (let j = i + 1; j < formEls.length; j++) {
        const a = formEls[i], b = formEls[j];
        if (a.left < b.right - 1 && a.right > b.left + 1 && a.top < b.bottom - 1 && a.bottom > b.top + 1) {
          formOverlap = true;
        }
      }
    }

    const out = document.getElementById('adminStatePreviewOutput');
    return {
      headers,
      rowCount: rows.length,
      maxColLeftDiff: Math.max(...colAlignDiffs),
      editAligned,
      formOverlap,
      noDocOverflow: document.documentElement.scrollWidth <= document.documentElement.clientWidth,
      configValid: out.querySelector('[data-preview-config-valid]')?.getAttribute('data-preview-config-valid'),
      previewText: out.textContent,
      packDisplay: out.querySelector('[data-preview-pack]')?.getAttribute('data-preview-pack'),
      checkDisplay: out.querySelector('[data-preview-check]')?.getAttribute('data-preview-check'),
      sampleVal: document.getElementById('adminPreviewBarcodeInput')?.value
    };
  })()`);

  assert.deepStrictEqual(gaCheck.headers, ['Code', 'State', 'Book number', 'Barcode reader', 'Sign-up', 'Edit']);
  assert.ok(gaCheck.rowCount >= 2, 'At least GA and SC rows rendered');
  assert.ok(gaCheck.maxColLeftDiff <= 2, `Table headers aligned with cells (max diff ${gaCheck.maxColLeftDiff}px)`);
  assert.strictEqual(gaCheck.editAligned, true, 'Edit buttons aligned under Edit column');
  assert.strictEqual(gaCheck.formOverlap, false, 'Add/Edit State form controls do not overlap');
  assert.strictEqual(gaCheck.noDocOverflow, true, 'Desktop layout has zero horizontal page overflow');
  assert.strictEqual(gaCheck.configValid, 'true', 'GA configuration reported valid');
  assert.strictEqual(gaCheck.packDisplay, '0183788', 'GA preview renders complete 7-digit pack identity');
  assert.ok(gaCheck.previewText.includes('Georgia (GA)') && gaCheck.previewText.includes('7 digits'), 'GA preview shows state metadata & requirement');
  pass('1. Desktop Lottery States table/form alignment + Read-only GA (7-digit) preview verified');

  // Capture Desktop screenshot with SC preview selected (or capture both)
  const scCheck = await evalJs(`(() => {
    const sel = document.getElementById('adminPreviewStateSelect');
    sel.value = 'SC';
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    const out = document.getElementById('adminStatePreviewOutput');
    const scRes = {
      configValid: out.querySelector('[data-preview-config-valid]')?.getAttribute('data-preview-config-valid'),
      previewText: out.textContent,
      packDisplay: out.querySelector('[data-preview-pack]')?.getAttribute('data-preview-pack'),
      checkDisplay: out.querySelector('[data-preview-check]')?.getAttribute('data-preview-check'),
      sampleVal: document.getElementById('adminPreviewBarcodeInput')?.value
    };

    // Test wrong-state GA sample inside SC preview -> must reject strictly
    const inp = document.getElementById('adminPreviewBarcodeInput');
    inp.value = '18980019424052';
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    const rejectedError = out.querySelector('[data-preview-error]')?.textContent?.trim() || '';

    // Restore valid SC sample for clean screenshot
    document.getElementById('btnAdminPreviewSampleReset')?.click();
    return { ...scRes, rejectedError };
  })()`);

  assert.strictEqual(scCheck.configValid, 'true', 'SC configuration reported valid');
  assert.strictEqual(scCheck.packDisplay, '002921', 'SC preview displays 6-digit pack preserving leading zeros');
  assert.strictEqual(scCheck.checkDisplay, '5', 'SC preview shows separate check digit 5');
  assert.ok(scCheck.previewText.includes('South Carolina (SC)') && scCheck.previewText.includes('6 digits'), 'SC preview shows metadata');
  assert.ok(scCheck.rejectedError.length > 0, 'SC preview rejects wrong-state GA sample clearly');
  pass('2. Read-only SC preview shows 6-digit pack + separate check digit & rejects wrong-state GA sample');

  // Ensure paneAdminStates scrolls into full view cleanly for desktop capture
  await evalJs(`document.getElementById('paneAdminStates')?.scrollIntoView({ block: 'start' })`);
  await sleep(150);
  const deskShot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
  fs.writeFileSync(path.join(ARTIFACT_DIR, 'admin_states_desktop.png'), Buffer.from(deskShot.data, 'base64'));

  // 2. Verify Tablet & Mobile Responsiveness
  for (const vp of [
    { name: 'Tablet', w: 768, h: 1024, file: 'admin_states_tablet.png' },
    { name: 'Mobile', w: 390, h: 844, file: 'admin_states_mobile.png' }
  ]) {
    await send('Emulation.setDeviceMetricsOverride', { width: vp.w, height: vp.h, deviceScaleFactor: 1, mobile: vp.w < 600 });
    await sleep(250);
    const respMetrics = await evalJs(`(() => {
      const formRects = [
        document.getElementById('adminStateCodeInput'),
        document.getElementById('adminStateNameInput'),
        document.getElementById('adminStateDigitsSelect'),
        document.getElementById('adminStateRuleSelect'),
        document.querySelector('.admin-state-checkbox-label'),
        document.querySelector('.admin-state-submit-btn')
      ].map(el => el.getBoundingClientRect());
      let overlap = false;
      for (let i = 0; i < formRects.length; i++) {
        for (let j = i + 1; j < formRects.length; j++) {
          const a = formRects[i], b = formRects[j];
          if (a.left < b.right - 1 && a.right > b.left + 1 && a.top < b.bottom - 1 && a.bottom > b.top + 1) overlap = true;
        }
      }
      const cardRect = document.querySelector('#paneAdminStates .admin-card-surface').getBoundingClientRect();
      const clipped = formRects.some(r => r.right > cardRect.right + 2 || r.left < cardRect.left - 2);
      return {
        scrollW: document.documentElement.scrollWidth,
        clientW: document.documentElement.clientWidth,
        overlap,
        clipped
      };
    })()`);
    assert.ok(respMetrics.scrollW <= respMetrics.clientW + 1, `${vp.name} (${vp.w}px): zero horizontal page overflow (${respMetrics.scrollW} <= ${respMetrics.clientW})`);
    assert.strictEqual(respMetrics.overlap, false, `${vp.name}: form controls do not overlap`);
    assert.strictEqual(respMetrics.clipped, false, `${vp.name}: form controls fit cleanly inside card bounds`);
    const vpShot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
    fs.writeFileSync(path.join(ARTIFACT_DIR, vp.file), Buffer.from(vpShot.data, 'base64'));
    pass(`3.${vp.name}: layout aligned with zero clipping/overflow at ${vp.w}x${vp.h}`);
  }

  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await sleep(200);

  // 3. Verify Preview did NOT alter real store jurisdictions on server or browser
  const apiStoresRes = await fetch(`${API_URL}/api/admin/stores`, {
    headers: { 'Authorization': `Bearer ${loginJson.token}`, 'x-admin-token': loginJson.token }
  });
  const apiStoresJson = await apiStoresRes.json();
  const srvGa = apiStoresJson.stores.find(s => s.storeId === 'store_ga_iso');
  const srvSc = apiStoresJson.stores.find(s => s.storeId === 'store_sc_iso');
  assert.strictEqual(srvGa?.lotteryJurisdiction, 'GA', 'Isolated GA store jurisdiction unchanged on server after SC preview');
  assert.strictEqual(srvSc?.lotteryJurisdiction, 'SC', 'Isolated SC store jurisdiction unchanged on server after GA preview');
  pass('4. State Preview remained strictly read-only (server store records unchanged)');

  // 4. Open Stores Management view, inspect GA/SC columns, and test Switch to POS for both GA and SC
  await evalJs(`document.querySelector('#adminDashboardSubnav [data-admin-tab="stores"]')?.click()`);
  for (let i = 0; i < 30; i++) {
    const ready = await evalJs(`document.querySelectorAll('#adminStoresTableBody .btn-switch-store-pos').length >= 3`);
    if (ready) break;
    await sleep(200);
  }

  const storesTableState = await evalJs(`(() => {
    const wrapperRect = document.querySelector('#paneAdminStores .admin-table-wrapper').getBoundingClientRect();
    const actionBtns = Array.from(document.querySelectorAll('#adminStoresTableBody .admin-store-actions-cell button'));
    const allActionsVisibleInWrapper = actionBtns.every(b => {
      const r = b.getBoundingClientRect();
      return r.right <= wrapperRect.right + 2 && r.left >= wrapperRect.left - 2;
    });
    const rows = Array.from(document.querySelectorAll('#adminStoresTableBody tr')).map(tr => tr.textContent.replace(/\\s+/g, ' ').trim());
    return {
      headers: Array.from(document.querySelectorAll('#paneAdminStores thead th')).map(th => th.textContent.trim()),
      rows,
      allActionsVisibleInWrapper,
      noOverflow: document.documentElement.scrollWidth <= document.documentElement.clientWidth
    };
  })()`);
  assert.ok(storesTableState.headers.includes('State / Jurisdiction'), 'Stores table includes State / Jurisdiction column');
  assert.ok(storesTableState.rows.some(r => r.includes('PEACH TEST MART') && r.includes('GA') && r.includes('Georgia') && r.includes('Switch to POS')));
  assert.ok(storesTableState.rows.some(r => r.includes('PALMETTO TEST MART') && r.includes('SC') && r.includes('South Carolina') && r.includes('Switch to POS')));
  assert.strictEqual(storesTableState.allActionsVisibleInWrapper, true, 'All store action buttons fit inside table width without horizontal clipping');
  assert.strictEqual(storesTableState.noOverflow, true, 'Stores table has zero horizontal overflow on desktop');
  const storesShot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
  fs.writeFileSync(path.join(ARTIFACT_DIR, 'admin_stores_desktop.png'), Buffer.from(storesShot.data, 'base64'));
  pass('5. Stores Management clearly displays GA/SC state & unclipped Switch to POS action per store');

  // Switch into isolated SC store via Stores Management button and verify SC 6-digit Receive Book parsing
  const scSwitchRes = await evalJs(`(() => {
    document.querySelector('#adminStoresTableBody .btn-switch-store-pos[data-store-id="store_sc_iso"]')?.click();
    document.getElementById('navInventory')?.click();
    document.getElementById('invBtnAddNewBook')?.click();
    const code = document.getElementById('rbCodeInput');
    code.value = '1705-002921-5-000(080)';
    document.getElementById('rbReadBtn')?.click();
    const gidVal = document.getElementById('rbGidInput')?.value;
    const packVal = document.getElementById('rbPackInput')?.value;
    const canSave = !Boolean(document.getElementById('rbSaveBtn')?.disabled);
    document.getElementById('receiveBookModernModal')?.close();
    return {
      sid: window.getCurrentStoreId(),
      jur: window.state?.lotteryJurisdiction,
      adminHidden: document.getElementById('viewAdminDashboard')?.style.display === 'none',
      gidVal,
      packVal,
      canSave
    };
  })()`);
  assert.strictEqual(scSwitchRes.sid, 'store_sc_iso');
  assert.strictEqual(scSwitchRes.jur, 'SC');
  assert.strictEqual(scSwitchRes.adminHidden, true);
  assert.strictEqual(scSwitchRes.gidVal, '1705');
  assert.strictEqual(scSwitchRes.packVal, '002921', 'SC Receive Book reads 6-digit pack without appending check digit');
  assert.strictEqual(scSwitchRes.canSave, true);
  pass('6. Switching into isolated SC store from Stores Management loads real 6-digit SC engine & Receive Book format');

  // Return to Admin Stores and switch into isolated GA store, verifying GA 7-digit Receive Book parsing
  await evalJs(`(() => {
    window.showAdminDashboardView();
    document.querySelector('#adminDashboardSubnav [data-admin-tab="stores"]')?.click();
  })()`);
  await sleep(400);
  const gaSwitchRes = await evalJs(`(() => {
    document.querySelector('#adminStoresTableBody .btn-switch-store-pos[data-store-id="store_ga_iso"]')?.click();
    document.getElementById('navInventory')?.click();
    document.getElementById('invBtnAddNewBook')?.click();
    const code = document.getElementById('rbCodeInput');
    code.value = '16480183788000';
    document.getElementById('rbReadBtn')?.click();
    const gidVal = document.getElementById('rbGidInput')?.value;
    const packVal = document.getElementById('rbPackInput')?.value;
    const canSave = !Boolean(document.getElementById('rbSaveBtn')?.disabled);
    document.getElementById('receiveBookModernModal')?.close();
    return {
      sid: window.getCurrentStoreId(),
      jur: window.state?.lotteryJurisdiction,
      gidVal,
      packVal,
      canSave
    };
  })()`);
  assert.strictEqual(gaSwitchRes.sid, 'store_ga_iso');
  assert.strictEqual(gaSwitchRes.jur, 'GA');
  assert.strictEqual(gaSwitchRes.gidVal, '1648');
  assert.strictEqual(gaSwitchRes.packVal, '0183788', 'GA Receive Book keeps full 7-digit book number');
  assert.strictEqual(gaSwitchRes.canSave, true);
  pass('7. Switching into isolated GA store from Stores Management loads real 7-digit GA engine & Receive Book format');

  console.log(`\nALL ADMIN STATE TESTING & UI ALIGNMENT TESTS PASSED (${passed} checks)\n`);
} finally {
  if (ws) try { ws.close(); } catch { }
  if (chrome) try { chrome.kill(); } catch { }
  if (vite) try { vite.kill(); } catch { }
  if (backend) try { backend.kill(); } catch { }
  try { fs.rmSync(tempDataDir, { recursive: true, force: true }); } catch { }
  try { fs.rmSync(chromeProfileDir, { recursive: true, force: true }); } catch { }
}
