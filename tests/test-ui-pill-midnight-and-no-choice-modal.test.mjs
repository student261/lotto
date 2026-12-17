import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { getLocalBusinessDateKey, resolveNextShiftNumber } from '../src/data.js';
import { getHistoryScreenData } from '../src/historyData.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const REAL_SERVER_DATA = path.resolve(REPO_ROOT, 'server_data');
const CHROME_EXE = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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
    } catch {}
    await sleep(200);
  }
  return false;
}

// 1. Unit checks for 12:00 AM daily shift number reset
{
  const dec16Night = new Date(2026, 11, 16, 22, 28, 0);
  const dec17Midnight = new Date(2026, 11, 17, 0, 1, 0);
  const dec17Noon = new Date(2026, 11, 17, 12, 0, 0);

  assert.equal(getLocalBusinessDateKey(dec16Night), '2026-12-16');
  assert.equal(getLocalBusinessDateKey(dec17Midnight), '2026-12-17');

  // Prior day closed shift #12 -> after 12:00 AM next shift resets to #1
  assert.equal(resolveNextShiftNumber({
    shiftNumber: 12,
    shiftStartedAt: dec16Night.toISOString(),
    shiftEndedAt: new Date(2026, 11, 16, 23, 50, 0).toISOString(),
    shiftHistory: [{ shiftNumber: 12, startedAt: dec16Night.toISOString(), endedAt: new Date(2026, 11, 16, 23, 50, 0).toISOString() }]
  }, dec17Midnight), 1, 'Closed Shift #12 from Dec 16 resets to #1 at 12:01 AM Dec 17');

  // Overnight shift #12 started Dec 16 10:28 PM, closed Dec 17 12:05 AM -> next shift Dec 17 starts at #1
  assert.equal(resolveNextShiftNumber({
    shiftNumber: 12,
    shiftStartedAt: dec16Night.toISOString(),
    shiftEndedAt: new Date(2026, 11, 17, 0, 5, 0).toISOString(),
    shiftHistory: [{ shiftNumber: 12, startedAt: dec16Night.toISOString(), endedAt: new Date(2026, 11, 17, 0, 5, 0).toISOString() }]
  }, dec17Noon), 1, 'Overnight Dec 16 shift archived after midnight resets Dec 17 first shift to #1');

  // Legacy state with lastSavedAt yesterday and missing shiftStartedAt/shiftEndedAt resets to #1
  assert.equal(resolveNextShiftNumber({
    shiftNumber: 12,
    lastSavedAt: dec16Night.toISOString(),
    shiftHistory: []
  }, dec17Midnight), 1, 'Legacy Shift #12 without shiftStartedAt resets to #1 using lastSavedAt');

  // Same-day shifts increment 1 -> 2 -> 3
  assert.equal(resolveNextShiftNumber({
    shiftNumber: 1,
    shiftStartedAt: dec17Midnight.toISOString(),
    shiftHistory: [{ shiftNumber: 1, startedAt: dec17Midnight.toISOString(), endedAt: dec17Noon.toISOString() }]
  }, new Date(2026, 11, 17, 14, 0, 0)), 2, 'Same-day Shift #1 -> Shift #2 increments');

  // History entries with duplicate shiftNumber=1 from different days get distinct IDs
  const histTwoDays = getHistoryScreenData({
    storeId: 's_test',
    slots: [],
    shiftHistory: [
      { shiftNumber: 1, startedAt: dec17Midnight.toISOString(), endedAt: dec17Noon.toISOString(), totalTicketsSold: 5, totalSalesRevenue: 25 },
      { shiftNumber: 1, startedAt: dec16Night.toISOString(), endedAt: new Date(2026, 11, 16, 23, 50, 0).toISOString(), totalTicketsSold: 3, totalSalesRevenue: 15 }
    ]
  });
  assert.equal(histTwoDays.shifts.length, 2);
  assert.notEqual(histTwoDays.shifts[0].id, histTwoDays.shifts[1].id, 'Two Shift #1 reports across different days keep unique IDs');

  console.log('✓ PASS: Unit checks for 12:00 AM daily shift reset passed');
}

// 2. Real-browser Chrome CDP verification (/signin, temp DATA_DIR, free ports)
const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lotto-pill-midnight-data-'));
const chromeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lotto-pill-midnight-chr-'));
if (path.resolve(tempDataDir).toLowerCase().startsWith(REAL_SERVER_DATA.toLowerCase())) {
  throw new Error('SAFETY ABORT: tempDataDir points into real server_data!');
}

const sid = 'store_sc_ui_check';
const pass = 'UiCheck123!';
const yesterday = new Date();
yesterday.setDate(yesterday.getDate() - 1);
yesterday.setHours(22, 28, 0, 0);
const yesterdayIso = yesterday.toISOString();

fs.writeFileSync(path.join(tempDataDir, 'admin_state.json'), JSON.stringify({
  admins: [{ id: 'adm1', username: 'admin', password_hash: makeHash('AdmUiCheck123!'), role: 'SUPER_ADMIN', is_active: 1 }],
  adminSessions: [],
  lotteryStates: [
    { code: 'GA', name: 'Georgia', bookDigits: 7, barcodeRule: 'GA', firstTicketNumber: 1, numberingDirection: 'ASC', isActive: true },
    { code: 'SC', name: 'South Carolina', bookDigits: 6, barcodeRule: 'SC', firstTicketNumber: 1, numberingDirection: 'ASC', isActive: true }
  ],
  stores: [
    { storeId: sid, storeName: 'ANISH TEST MART', ownerUsername: 'sc_ui_owner', lotteryJurisdiction: 'SC', lotteryState: 'SC', totalBoxes: 65, subscriptionStatus: 'ACTIVE', documentStatus: 'APPROVED', retailerAuthStatus: 'VALID', softwareAccessStatus: 'ACTIVE', authorizationStatus: 'APPROVED', operationalStatus: 'ACTIVE' }
  ],
  storeUsers: [
    { id: 'u_sc_ui', storeId: sid, username: 'sc_ui_owner', email: 'sc.ui@iso.test', normalizedEmail: 'sc.ui@iso.test', fullName: 'SC UI Owner', passwordHash: makeHash(pass), role: 'STORE_OWNER', isStoreOwner: true, accountStatus: 'APPROVED', isActive: true }
  ],
  applications: [], catalog: [], ticketRequests: [], approvedTickets: [], allocations: [], auditLogs: []
}, null, 2));

fs.writeFileSync(path.join(tempDataDir, `pos_state_${sid}.json`), JSON.stringify({
  storeId: sid, storeName: 'ANISH TEST MART', lotteryJurisdiction: 'SC', lotteryState: 'SC',
  totalSlots: 65, shiftNumber: 12, shiftStatus: 'SHIFT_ENDED',
  shiftStartedAt: yesterdayIso, shiftEndedAt: yesterdayIso,
  settings: { operationMode: 'SHIFTS' },
  slots: Array.from({ length: 65 }, (_, i) => ({ boxNumber: i + 1, status: 'EMPTY', packNumber: null })),
  inStockInventory: [], shiftHistory: [{ shiftNumber: 12, startedAt: yesterdayIso, endedAt: yesterdayIso, totalTicketsSold: 0, totalSalesRevenue: 0 }],
  dayReports: [], soldOutThisShift: [], serverRevision: 1
}, null, 2));

const apiPort = await getFreePort();
const vitePort = await getFreePort();
const cdpPort = await getFreePort();
const API_URL = `http://127.0.0.1:${apiPort}`;
const BASE_URL = `http://127.0.0.1:${vitePort}`;

let backend, vite, chrome, ws;
try {
  backend = spawn(process.execPath, ['server.js'], {
    cwd: REPO_ROOT,
    env: { ...process.env, PORT: String(apiPort), NO_SERVER_LISTEN: 'false', DATA_DIR: tempDataDir, IS_TEST_BACKEND: 'true', ALLOW_JSON_ONLY_STORAGE: 'true', DB_HOST: '127.0.0.1', DB_PORT: '59999', DB_NAME: 'jackpotlo_test', MYSQL_URL: 'mysql://nobody:nobody@127.0.0.1:59999/jackpotlo_test', DATABASE_URL: 'mysql://nobody:nobody@127.0.0.1:59999/jackpotlo_test' },
    stdio: 'ignore'
  });
  vite = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--port', String(vitePort), '--strictPort'], {
    cwd: REPO_ROOT,
    env: { ...process.env, VITE_PORT: String(vitePort), VITE_API_TARGET: API_URL },
    stdio: 'ignore'
  });
  assert.equal(await waitForHttp(`${API_URL}/api/health`), true, 'Isolated backend ready');
  assert.equal(await waitForHttp(`${BASE_URL}/signin`), true, 'Isolated Vite /signin ready');

  chrome = spawn(CHROME_EXE, [
    `--remote-debugging-port=${cdpPort}`,
    `--user-data-dir=${chromeDir}`,
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--window-size=1440,900',
    `${BASE_URL}/signin`
  ], { stdio: 'ignore' });

  let targets = null;
  for (let i = 0; i < 40; i++) {
    try {
      targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json`)).json();
      if (targets.some((t) => t.type === 'page')) break;
    } catch {}
    await sleep(200);
  }
  const page = targets?.find((t) => t.type === 'page');
  assert.ok(page, 'Connected to Chrome CDP page');

  ws = new WebSocket(page.webSocketDebuggerUrl);
  let seq = 1;
  const pending = new Map();
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) {
      const p = pending.get(m.id);
      pending.delete(m.id);
      if (m.error) p.rej(new Error(JSON.stringify(m.error)));
      else p.res(m.result);
    }
  };
  const send = (method, params = {}) => new Promise((res, rej) => {
    const id = ++seq;
    const t = setTimeout(() => { pending.delete(id); rej(new Error(`Timeout ${method}`)); }, 15000);
    pending.set(id, { res: (v) => { clearTimeout(t); res(v); }, rej: (e) => { clearTimeout(t); rej(e); } });
    ws.send(JSON.stringify({ id, method, params }));
  });
  const evalJs = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result?.value;
  };
  await new Promise((r) => { ws.onopen = r; });
  await send('Runtime.enable');
  await send('Page.enable');

  // Sign in via real /signin screen
  for (let i = 0; i < 30; i++) {
    if (await evalJs(`Boolean(document.querySelector('form button[type="submit"]'))`)) break;
    await sleep(200);
  }
  await evalJs(`(() => {
    const setReactVal = (el, val) => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(el, val);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    };
    const u = document.querySelector('#signin-identifier, input[type="email"], input[name="identifier"], input[type="text"]');
    const p = document.querySelector('#signin-password, input[type="password"]');
    setReactVal(u, 'sc.ui@iso.test');
    setReactVal(p, '${pass}');
    document.querySelector('form button[type="submit"]').click();
  })()`);

  let booted = false;
  for (let i = 0; i < 50; i++) {
    if (await evalJs(`location.pathname.startsWith('/app') && typeof window.processScannedBarcode === 'function' && window.state?.storeId === '${sid}'`)) {
      booted = true; break;
    }
    await sleep(250);
  }
  assert.equal(booted, true, 'POS booted after real /signin');
  await sleep(400);

  // Check closed screen Start Shift button resets Shift #12 (from yesterday) -> Start Shift #1
  const closedResetUi = await evalJs(`(() => {
    window.showShiftClosedView?.();
    const btnNext = document.getElementById('scBtnStartNextLabel')?.textContent?.trim() || '';
    document.getElementById('btnStartNewShift')?.click();
    const sshTitle = document.getElementById('sshHeaderTitle')?.textContent?.trim() || '';
    document.getElementById('btnConfirmStartShiftHandover')?.click();
    return {
      btnNext,
      sshTitle,
      afterShiftNum: window.state?.shiftNumber,
      pillTitle: document.getElementById('shiftPillTitle')?.textContent?.trim() || ''
    };
  })()`);
  assert.equal(closedResetUi.btnNext, 'Start Shift #1', `Yesterday closed Shift #12 must offer Start Shift #1 today (got ${closedResetUi.btnNext})`);
  assert.equal(closedResetUi.sshTitle, 'Start Shift #1', `Handover header must say Start Shift #1 (got ${closedResetUi.sshTitle})`);
  assert.equal(closedResetUi.afterShiftNum, 1, 'Starting new day shift resets shiftNumber to 1');
  assert.equal(closedResetUi.pillTitle, 'Shift #1 in progress', `Top-right pill shows Shift #1 in progress (got ${closedResetUi.pillTitle})`);

  // Verify same-day second shift increments cleanly 1 -> 2
  const sameDayNext = await evalJs(`(() => {
    window.state.slots[0] = { ...window.state.slots[0], status: 'ACTIVE', packNumber: '149582', gameName: 'Test', price: 10, packSize: 30, startTicket: 1, currentTicket: 2, ticketsSold: 1 };
    window.state.shiftStatus = 'SHIFT_ENDED';
    window.state.shiftEndedAt = new Date().toISOString();
    window.showShiftClosedView?.();
    return document.getElementById('scBtnStartNextLabel')?.textContent?.trim() || '';
  })()`);
  assert.equal(sameDayNext, 'Start Shift #2', `Same-day closed Shift #1 must advance to Start Shift #2 (got ${sameDayNext})`);
  // Also verify full DAILY mode EOD close of yesterday's open Shift #16 -> Start Shift resets to Shift #1, then same-day Start Shift -> Shift #2
  await evalJs(`(() => {
    window.state.settings = { ...(window.state.settings || {}), operationMode: 'DAILY' };
    window.state.shiftNumber = 16;
    window.state.shiftStatus = 'IN_PROGRESS';
    window.state.shiftStartedAt = ${JSON.stringify(yesterdayIso)};
    window.state.shiftEndedAt = null;
    window.state.slots[0] = { ...window.state.slots[0], status: 'ACTIVE', packNumber: '149582', gameName: 'Test', price: 10, packSize: 30, startTicket: 1, currentTicket: 3, ticketsSold: 2 };
    window.renderHeaderAndMetrics?.();
  })()`);
  await evalJs(`document.getElementById('mainShiftActionBtn')?.click()`); // End Shift
  await sleep(100);
  await evalJs(`document.getElementById('mainShiftActionBtn')?.click()`); // Get Report
  await sleep(150);
  await evalJs(`document.getElementById('confConfirmBtn')?.click()`); // Confirm close Shift #16
  for (let i = 0; i < 30; i++) {
    if (await evalJs(`window.state?.shiftStatus === 'SHIFT_ENDED'`)) break;
    await sleep(150);
  }
  const afterDailyCloseReset = await evalJs(`(() => {
    document.getElementById('mainShiftActionBtn')?.click(); // Start Shift / New Day after yesterday's #16
    return {
      shiftNumber: window.state?.shiftNumber,
      pillTitle: document.getElementById('shiftPillTitle')?.textContent?.trim() || ''
    };
  })()`);
  assert.equal(afterDailyCloseReset.shiftNumber, 1, `DAILY mode yesterday Shift #16 EOD close -> Start Shift must reset to #1 (got ${afterDailyCloseReset.shiftNumber})`);
  assert.equal(afterDailyCloseReset.pillTitle, 'Shift #1 in progress');

  await evalJs(`(() => {
    window.state.shiftStatus = 'IN_PROGRESS';
    window.showSellCounterView?.();
    window.renderHeaderAndMetrics?.();
  })()`);
  await sleep(200);

  // Verify high-contrast dark obsidian + emerald-bordered pill styling on #shiftStatusPill
  const pillStyle = await evalJs(`(() => {
    const pill = document.getElementById('shiftStatusPill');
    const title = document.getElementById('shiftPillTitle');
    const sub = document.getElementById('shiftPillMeta');
    const csPill = getComputedStyle(pill);
    const csTitle = getComputedStyle(title);
    const csSub = getComputedStyle(sub);
    return {
      bgColor: csPill.backgroundColor,
      borderColor: csPill.borderTopColor,
      titleColor: csTitle.color,
      titleSize: csTitle.fontSize,
      subColor: csSub.color,
      subSize: csSub.fontSize
    };
  })()`);
  assert.equal(pillStyle.bgColor, 'rgb(15, 23, 42)', `Active pill must use #0f172a high-contrast obsidian background (got ${pillStyle.bgColor})`);
  assert.equal(pillStyle.titleColor, 'rgb(255, 255, 255)', `Active pill title must be pure white (got ${JSON.stringify(pillStyle)})`);
  assert.equal(pillStyle.subColor, 'rgb(248, 250, 252)', `Active pill subtitle must be crisp #f8fafc white (got ${JSON.stringify(pillStyle)})`);
  assert.equal(pillStyle.titleSize, '16px', `Active pill title font-size must be 16px (got ${pillStyle.titleSize})`);
  assert.equal(pillStyle.subSize, '13.5px', `Active pill subtitle font-size must be 13.5px (got ${pillStyle.subSize})`);

  if (process.env.TEST_SCREENSHOT_DIR) {
    fs.mkdirSync(process.env.TEST_SCREENSHOT_DIR, { recursive: true });
    const shot = await send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(process.env.TEST_SCREENSHOT_DIR, 'shift_pill_updated.png'), Buffer.from(shot.data, 'base64'));
  }

  // Verify #scTicketChoiceModal is completely removed & scanning 17220025040002 (Image 2) goes straight to #setTicketDetailsModal
  await evalJs(`window.processScannedBarcode('17220025040002')`);
  await sleep(250);
  const scan1722 = await evalJs(`(() => ({
    hasChoiceModalInDom: Boolean(document.getElementById('scTicketChoiceModal')),
    hasPromptText: (document.body.innerText || '').includes('Which ticket number is on the ticket'),
    detailsOpen: Boolean(document.getElementById('setTicketDetailsModal')?.open),
    metaPack: document.getElementById('setTicketMetaPackNum')?.textContent?.trim() || '',
    metaFirst: document.getElementById('setTicketMetaFirstTicket')?.textContent?.trim() || ''
  }))()`);
  assert.equal(scan1722.hasChoiceModalInDom, false, '#scTicketChoiceModal must be removed from DOM');
  assert.equal(scan1722.hasPromptText, false, '"Which ticket number is on the ticket" screen must never appear');
  assert.equal(scan1722.detailsOpen, true, `Unknown SC Game 1722 / Pack 002504 opens New Ticket Details directly (got ${JSON.stringify(scan1722)})`);
  assert.equal(scan1722.metaPack, '002504 (Check: 9)', `SC Pack meta displays 6-digit 002504 with separate Check: 9 (got ${scan1722.metaPack})`);
  assert.ok(scan1722.metaFirst.startsWith('000'), `First ticket disambiguates directly to #000 (got ${scan1722.metaFirst})`);

  console.log('✓ PASS: Browser UI checks for darker green pill, 12AM shift reset (#12 -> #1), and removal of SC choice modal passed!');
} finally {
  try { ws?.close(); } catch {}
  try { chrome?.kill('SIGKILL'); } catch {}
  try { vite?.kill('SIGKILL'); } catch {}
  try { backend?.kill('SIGKILL'); } catch {}
  try { fs.rmSync(chromeDir, { recursive: true, force: true }); } catch {}
  try { fs.rmSync(tempDataDir, { recursive: true, force: true }); } catch {}
}
