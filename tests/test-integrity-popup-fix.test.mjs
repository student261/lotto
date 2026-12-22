// Tests for the Shift Integrity Check popup fix (2026-12-22) and #fixPosErrorBanner single icon.
// Own isolated server, free port, temp DATA_DIR, offline DB, real /signin; never 3001/5173 or server_data.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { computeScCheckDigit } from '../src/scel.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

function makeTestHash(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  return `pbkdf2$sha256$600000$${salt}$${crypto.pbkdf2Sync(pw, salt, 600000, 32, 'sha256').toString('hex')}`;
}
const getFreePort = () => new Promise((res, rej) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); s.on('error', rej); });
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function waitFor(fn, ms = 20000, step = 150) { const end = Date.now() + ms; while (Date.now() < end) { try { if (await fn()) return true; } catch (_) {} await sleep(step); } return false; }

function makeHist(isSc) {
  const defs = [
    { num: 13, date: '2026-10-31', boxes: [61, 62, 16, 15, 7, 3] },
    { num: 3, date: '2026-12-10', boxes: [36, 38, 34] },
    { num: 4, date: '2026-12-11', boxes: [39, 40, 41] },
    { num: 8, date: '2026-12-14', boxes: [53] },
    { num: 1, date: '2026-12-20', boxes: [22, 23] }
  ];
  const makeRec = (b) => {
    const is61 = b === 61;
    const base6 = is61 ? '062755' : `0627${String(b).padStart(2, '0')}`;
    const pk = isSc ? base6 : (is61 ? '0627559' : `06275${String(b).padStart(2, '0')}`);
    const chk = isSc ? computeScCheckDigit(base6) : null;
    const gId = isSc ? 'sc1703' : (is61 ? 'g1812' : 'g1417');
    const pref = isSc ? '1703' : (is61 ? '1812' : '1417');
    const gName = isSc ? 'Mighty Jumbo Bucks' : (is61 ? '$3,000 FESTIVE FRENZY' : '5X MONEY');
    const price = isSc ? 10 : (is61 ? 30 : 1);
    const packSize = isSc ? 30 : (is61 ? 10 : 300);
    return {
      boxNumber: b, status: 'SOLD_OUT', isSoldOut: true, jurisdiction: isSc ? 'SC' : 'GA',
      gameId: gId, barcodePrefix: pref, gameName: gName, price, packSize,
      packNumber: pk, basePackNumber: base6, checkDigit: chk,
      startTicket: 0, closeTicket: packSize, ticketsSold: packSize
    };
  };
  return {
    boxes: defs.flatMap(d => d.boxes),
    shiftHistory: defs.map(d => ({
      id: `sh_${d.num}_${d.date}`, shiftId: `sh_${d.num}_${d.date}`, shiftNumber: d.num, shiftDate: d.date,
      startedAt: `${d.date}T10:00:00.000Z`, endedAt: `${d.date}T20:00:00.000Z`,
      slotsSnapshot: [], soldOutSnapshot: d.boxes.map(makeRec), jurisdiction: isSc ? 'SC' : 'GA'
    })),
    makeActiveSlot: (b, nowIso) => {
      const r = makeRec(b);
      return {
        ...r, status: 'ACTIVE', isSoldOut: false, isReturned: false,
        startTicket: 1, currentTicket: 3, ticketsSold: 2, scannedInEndShift: true, activatedAtIso: nowIso
      };
    }
  };
}

const pw = 'IntFix!2026';
const nowIso = new Date().toISOString();
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lotto-intfix-'));
const gaH = makeHist(false);
const scH = makeHist(true);

const makeSlots = (h) => Array.from({ length: 65 }, (_, i) => {
  const b = i + 1;
  return h.boxes.includes(b) ? h.makeActiveSlot(b, nowIso) : {
    boxNumber: b, status: 'EMPTY', gameId: null, gameName: null, price: 0, packSize: 0,
    packNumber: null, startTicket: 0, currentTicket: 0, ticketsSold: 0, scannedInEndShift: false, isSoldOut: false, isReturned: false
  };
});

fs.writeFileSync(path.join(tmpDir, 'admin_state.json'), JSON.stringify({
  admins: [{ id: 'a1', username: 'admin', password_hash: makeTestHash(pw), full_name: 'Admin', email: 'admin@example.invalid', role: 'SUPER_ADMIN', is_active: 1 }],
  stores: [
    { storeId: 'store_ga_ifx', storeName: 'Amigo Copy (GA)', ownerUsername: 'gaowner', lotteryJurisdiction: 'GA', lotteryState: 'GA', totalBoxes: 65, authorizationStatus: 'APPROVED', operationalStatus: 'ACTIVE', subscriptionStatus: 'ACTIVE', documentStatus: 'APPROVED', status: 'ACTIVE', softwareAccessStatus: 'ACTIVE', retailerAuthStatus: 'VALID', ownerEmail: 'ga@example.invalid', reportEmail: 'ga@example.invalid' },
    { storeId: 'store_sc_ifx', storeName: 'Anish Copy (SC)', ownerUsername: 'scowner', lotteryJurisdiction: 'SC', lotteryState: 'SC', totalBoxes: 65, authorizationStatus: 'APPROVED', operationalStatus: 'ACTIVE', subscriptionStatus: 'ACTIVE', documentStatus: 'APPROVED', status: 'ACTIVE', softwareAccessStatus: 'ACTIVE', retailerAuthStatus: 'VALID', ownerEmail: 'sc@example.invalid', reportEmail: 'sc@example.invalid' }
  ],
  lotteryStates: [
    { code: 'GA', name: 'Georgia', bookDigits: 7, barcodeRule: 'GA', firstTicketNumber: 0, numberingDirection: 'ASC', isActive: true },
    { code: 'SC', name: 'South Carolina', bookDigits: 6, barcodeRule: 'SC', firstTicketNumber: 0, numberingDirection: 'ASC', isActive: true }
  ],
  storeUsers: [
    { id: 'u1', storeId: 'store_ga_ifx', username: 'gaowner', email: 'gaowner@example.invalid', normalizedEmail: 'gaowner@example.invalid', passwordHash: makeTestHash(pw), fullName: 'GA Owner', role: 'STORE_OWNER', accountStatus: 'APPROVED', isActive: true },
    { id: 'u2', storeId: 'store_sc_ifx', username: 'scowner', email: 'scowner@example.invalid', normalizedEmail: 'scowner@example.invalid', passwordHash: makeTestHash(pw), fullName: 'SC Owner', role: 'STORE_OWNER', accountStatus: 'APPROVED', isActive: true }
  ],
  storeSessions: [], catalog: [], ticketRequests: [], approvedTickets: [], allocations: [], applications: [], feedback: [], auditLogs: []
}, null, 2));

for (const [sid, sname, jur, h] of [['store_ga_ifx', 'Amigo Copy (GA)', 'GA', gaH], ['store_sc_ifx', 'Anish Copy (SC)', 'SC', scH]]) {
  fs.writeFileSync(path.join(tmpDir, `pos_state_${sid}.json`), JSON.stringify({
    storeId: sid, storeName: sname, lotteryJurisdiction: jur, lotteryState: jur,
    totalBoxes: 65, settingsTotalBoxes: 65, settingsReportEmails: ['t@example.invalid'],
    shiftStatus: 'SCANNING_END_SHIFT', shiftNumber: 2, shiftId: `sh_${jur}_ifx`, shiftStartedAt: nowIso,
    slots: makeSlots(h), inStockInventory: [], soldOutThisShift: [], partialTakeOuts: [],
    shiftHistory: h.shiftHistory, dayReports: [], dayReportCorrections: [], customGames: [], auditTrail: [], integrityOverrides: [], serverRevision: 1, lastSavedAt: nowIso
  }, null, 2));
}

const port = await getFreePort();
const baseUrl = `http://127.0.0.1:${port}`;
const srv = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
  cwd: ROOT,
  env: { ...process.env, DATA_DIR: tmpDir, PORT: String(port), HOST: '127.0.0.1', NODE_ENV: 'test', IS_TEST_BACKEND: 'true', ALLOW_JSON_ONLY_STORAGE: 'true', DB_HOST: '127.0.0.1', DB_PORT: '1', DB_NAME: 'jackpotlo_test', MAIL_PROVIDER: 'disabled', PUBLIC_SITE_URL: baseUrl },
  stdio: 'ignore'
});

async function openBrowser() {
  const cdpPort = await getFreePort();
  const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'lotto-ifx-chr-'));
  const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${prof}`, '--no-first-run', '--disable-gpu', '--window-size=1440,900', 'about:blank'], { stdio: 'ignore' });
  assert.equal(await waitFor(async () => (await fetch(`http://127.0.0.1:${cdpPort}/json/version`)).ok, 15000), true);
  const t = await (await fetch(`http://127.0.0.1:${cdpPort}/json/new?about:blank`, { method: 'PUT' })).json();
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej); });
  let seq = 0; const pending = new Map();
  ws.addEventListener('message', ev => { const m = JSON.parse(String(ev.data)); if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.rej(m.error) : p.res(m.result); } });
  const send = (method, params = {}) => new Promise((res, rej) => { const id = ++seq; pending.set(id, { res, rej }); ws.send(JSON.stringify({ id, method, params })); });
  const evalJs = async e => (await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true })).result?.value;
  await send('Page.enable');
  await send('Runtime.enable');
  return { chrome, ws, prof, send, evalJs };
}

async function signIn(b, user, sid) {
  await b.send('Page.navigate', { url: `${baseUrl}/signin` });
  assert.equal(await waitFor(() => b.evalJs(`Boolean(document.getElementById('signin-identifier'))`), 20000), true, '/signin form mounted');
  await b.evalJs(`(() => { const s = (el, v) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); }; s(document.getElementById('signin-identifier'), ${JSON.stringify(user)}); s(document.getElementById('signin-password'), ${JSON.stringify(pw)}); document.getElementById('btn-signin-submit')?.click() || document.querySelector('form')?.requestSubmit(); })()`);
  assert.equal(await waitFor(() => b.evalJs(`typeof window.processScannedBarcode === 'function' && window.state?.storeId === ${JSON.stringify(sid)}`), 20000), true);
  await sleep(400);
}

let passed = 0;
let browser = null;
try {
  assert.equal(await waitFor(async () => (await fetch(`${baseUrl}/api/health`)).ok, 15000), true);

  for (const [label, user, sid, expectedRev] of [
    ['GA', 'gaowner', 'store_ga_ifx', 88],   // 14*$2 + 1*$60 = 88
    ['SC', 'scowner', 'store_sc_ifx', 300]   // 15*$20 = 300
  ]) {
    browser = await openBrowser();
    await signIn(browser, user, sid);

    // 1. Active books with ALL 5 historical SOLD_OUT shifts must NOT trigger Shift Integrity Check on Get Report
    await browser.evalJs(`document.getElementById('mainShiftActionBtn')?.click()`);
    await sleep(350);
    const check = await browser.evalJs(`({
      ljOpen: Boolean(document.getElementById('largeJumpConfirmModal')?.open),
      ljHdr: document.querySelector('#largeJumpConfirmModal div > span')?.textContent || '',
      conflicts: (window.state.auditTrail || []).filter(a => a.action === 'STALE_SOLDOUT_CONFLICT').length,
      rev: window.state.slots.filter(s => s.status === 'ACTIVE').reduce((sum, s) => sum + Number(s.ticketsSold || 0) * Number(s.price || 0), 0)
    })`);
    assert.equal(check.ljOpen && /Shift Integrity Check/i.test(check.ljHdr), false, `${label}: Get Report must NOT open Shift Integrity Check for active books`);
    assert.equal(check.conflicts, 15, `${label}: all 15 active-vs-stale conflicts must log STALE_SOLDOUT_CONFLICT`);
    assert.equal(check.rev, expectedRev, `${label}: totals must stay exact ($${expectedRev})`);
    passed++;
    console.log(`PASS: ${label} Get Report bypasses Shift Integrity Check for all 15 active books across 5 historical shifts, logs STALE_SOLDOUT_CONFLICT x15, rev=$${expectedRev}`);

    if (label === 'GA') {
      // 2a. Scanning before-start ticket shows LAST SCAN 'Wrong ticket number' with NO popup (replaces 20a)
      await browser.evalJs(`(() => {
        document.querySelectorAll('dialog[open]').forEach(d => d.close());
        const b61 = window.state.slots.find(s => s.boxNumber === 61);
        b61.startTicket = 5; b61.currentTicket = 5; b61.scannedInEndShift = false;
        window.renderDispenserRack?.();
      })()`);
      await browser.evalJs(`window.processScannedBarcode('1812-0627559-002')`);
      await sleep(250);
      const scanErr = await browser.evalJs(`({
        fixOpen: Boolean(document.getElementById('fixTicketPositionModal')?.open),
        title: document.getElementById('scanActionTitle')?.textContent || '',
        msg: document.getElementById('lastScanDisplay')?.textContent || ''
      })`);
      assert.equal(scanErr.fixOpen, false, 'Scanning before-start must NOT open #fixTicketPositionModal');
      assert.equal(scanErr.title, 'Wrong ticket number');
      assert.match(scanErr.msg, /#005.*#002|Wrong ticket/i);

      // 2b. Manual Box Details -> #btnFixPosition opens #fixTicketPositionModal & renders single warning icon in #fixPosErrorBanner
      await browser.evalJs(`(() => {
        window.state.shiftStatus = 'IN_PROGRESS';
        window.renderDispenserRack?.();
        document.querySelector('.box-card[data-box="61"]')?.click();
      })()`);
      await sleep(150);
      await browser.evalJs(`document.getElementById('btnFixPosition')?.click()`);
      await sleep(150);
      await browser.evalJs(`(() => {
        const inp = document.getElementById('inputFixTicketPosition');
        if (inp) { inp.value = '99'; inp.dispatchEvent(new Event('input', { bubbles: true })); }
        document.getElementById('btnConfirmFixTicketPos')?.click();
      })()`);
      await sleep(200);
      const bannerTxt = await browser.evalJs(`document.getElementById('fixPosErrorBanner')?.textContent || ''`);
      const iconCount = (bannerTxt.match(/⚠️/g) || []).length;
      assert.equal(iconCount, 1, `Expected single warning icon in #fixPosErrorBanner, got ${iconCount}: ${JSON.stringify(bannerTxt)}`);
      await browser.evalJs(`document.getElementById('btnCancelFixTicketPos')?.click()`);
      await sleep(120);
      await browser.evalJs(`document.getElementById('boxAdjustModal')?.close?.(); window.state.shiftStatus = 'SCANNING_END_SHIFT'; window.renderDispenserRack?.();`);
      passed++;
      console.log('PASS: Wrong ticket shows LAST SCAN (no popup) & manual #fixPosErrorBanner renders single warning icon');

      // 3. Real problems (12 OPEN_LOWER_THAN_LAST_CLOSE + duplicates) show concise deduped max-10-line list + "and 2 more"
      await browser.evalJs(`(() => {
        document.querySelectorAll('dialog[open]').forEach(d => d.close());
        const target = window.state.slots.filter(s => s.status === 'ACTIVE').slice(0, 12);
        const nums = new Set(target.map(s => s.boxNumber));
        window.state.shiftHistory.forEach(sh => { sh.soldOutSnapshot = (sh.soldOutSnapshot || []).filter(r => !nums.has(r.boxNumber)); });
        window.state.shiftHistory[0].slotsSnapshot = target.map(s => ({ ...s, startTicket: 0, currentTicket: 5, ticketsSold: 5, scannedInEndShift: true }));
        target.forEach(s => { s.startTicket = 1; s.currentTicket = 6; s.scannedInEndShift = true; });
        document.getElementById('mainShiftActionBtn')?.click();
      })()`);
      await sleep(300);
      const pop = await browser.evalJs(`({
        open: Boolean(document.getElementById('largeJumpConfirmModal')?.open),
        title: document.getElementById('largeJumpConfirmTitle')?.textContent || '',
        msg: document.getElementById('largeJumpConfirmMsg')?.textContent || '',
        ws: getComputedStyle(document.getElementById('largeJumpConfirmMsg')).whiteSpace
      })`);
      assert.equal(pop.open, true);
      assert.equal(pop.ws, 'pre-line');
      assert.match(pop.title, /\(12 issues\)/);
      const lines = pop.msg.split('\n').filter(Boolean);
      assert.match(lines[0], /Check these boxes and fix them/i);
      assert.equal(lines[lines.length - 1], 'and 2 more');
      assert.equal(lines.length, 12, `Expected 1 top line + 10 box lines + "and 2 more" = 12 lines, got ${lines.length}: ${JSON.stringify(lines)}`);
      passed++;
      console.log('PASS: Real integrity issues render 1 top line + 10 unique box lines + "and 2 more" with pre-line wrapping');
    }

    try { browser.ws?.close(); } catch (_) {}
    try { browser.chrome?.kill('SIGKILL'); } catch (_) {}
    await sleep(250);
    try { fs.rmSync(browser.prof, { recursive: true, force: true }); } catch (_) {}
    browser = null;
  }

  console.log(`\nALL ${passed} INTEGRITY POPUP FIX TESTS PASSED.`);
} finally {
  if (browser) { try { browser.ws?.close(); } catch (_) {} try { browser.chrome?.kill('SIGKILL'); } catch (_) {} try { fs.rmSync(browser.prof, { recursive: true, force: true }); } catch (_) {} }
  try { srv?.kill('SIGTERM'); } catch (_) {}
  await sleep(300);
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
}
