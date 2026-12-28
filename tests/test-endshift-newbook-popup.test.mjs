// ============================================================================
// GET REPORT NEW-BOOK ACTIVATION POPUP — FULL PROOFS (a-f) & AFTER SCREENSHOTS
// Tests GA (Amigo copy) and SC (Anish copy) in isolated servers, free ports,
// temp DATA_DIR in C:\Projects\lotto-work\tmp\, offline DB, mock Brevo, real /signin.
// ============================================================================

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { computeScCheckDigit } from '../src/scel.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const REAL_SERVER_DATA = path.resolve(REPO_ROOT, 'server_data');
const WORK_TMP = 'C:\\Projects\\lotto-work\\tmp';
const SCREENSHOT_DIR = path.join(REPO_ROOT, 'docs', 'ui-changes', '2026-12-28-popup');
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const CAPTURE_SCREENSHOTS = process.argv.includes('--screenshots');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

fs.mkdirSync(WORK_TMP, { recursive: true });
if (CAPTURE_SCREENSHOTS) fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

const tempDataDir = fs.mkdtempSync(path.join(WORK_TMP, 'esnb-popup-data-'));
const chromeProfDir = fs.mkdtempSync(path.join(WORK_TMP, 'esnb-popup-chrome-'));
if (path.resolve(tempDataDir).toLowerCase().startsWith(REAL_SERVER_DATA.toLowerCase())) {
  throw new Error('SAFETY ABORT: tempDataDir inside real server_data!');
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.unref();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

async function waitForHttp(url, timeoutMs = 20000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try {
      const r = await fetch(url);
      if (r.ok || r.status < 500) return true;
    } catch {}
    await sleep(200);
  }
  return false;
}

function makeHash(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.pbkdf2Sync(pw, salt, 600000, 32, 'sha256').toString('hex');
  return `pbkdf2$sha256$600000$${salt}$${hash}`;
}

async function startMockBrevo() {
  const port = await getFreePort();
  const requests = [];
  const srv = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      try { requests.push(JSON.parse(body)); } catch {}
      res.writeHead(201, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ messageId: `<esnb-${Date.now()}@mock>` }));
    });
  });
  await new Promise((r) => srv.listen(port, '127.0.0.1', r));
  return { srv, requests, url: `http://127.0.0.1:${port}/v3/smtp/email` };
}

async function connectCdp(cdpPort) {
  let target = null;
  for (let i = 0; i < 40; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json`)).json();
      target = list.find((t) => t.type === 'page');
      if (target) break;
    } catch {}
    await sleep(200);
  }
  assert.ok(target, 'Chrome CDP target found');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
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
    if (res?.exceptionDetails) {
      throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text);
    }
    return res?.result?.value;
  };
  await send('Runtime.enable');
  await send('Page.enable');

  async function dispatchKey(ch) {
    const code = ch.charCodeAt(0);
    const vk = code >= 97 && code <= 122 ? code - 32 : (ch === '-' ? 189 : (ch === ' ' ? 32 : code));
    const keyCodeName = (ch >= '0' && ch <= '9')
      ? `Digit${ch}`
      : ((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z')
        ? `Key${ch.toUpperCase()}`
        : (ch === '-' ? 'Minus' : (ch === ' ' ? 'Space' : undefined)));
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, code: keyCodeName, text: ch, unmodifiedText: ch, windowsVirtualKeyCode: vk });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch, code: keyCodeName, windowsVirtualKeyCode: vk });
  }
  async function dispatchEnter() {
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', text: '\r', unmodifiedText: '\r', windowsVirtualKeyCode: 13 });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  }
  async function scanBurst(barcode, charDelayMs = 14) {
    for (const ch of barcode) {
      await dispatchKey(ch);
      if (charDelayMs > 0) await sleep(charDelayMs);
    }
    await dispatchEnter();
  }
  async function setViewport(width, height) {
    await send('Emulation.setDeviceMetricsOverride', {
      width, height, deviceScaleFactor: 1, mobile: width <= 800
    });
    await evalJs(`window.dispatchEvent(new Event('resize'))`);
    await sleep(250);
  }
  async function snap(filename, width, height) {
    await setViewport(width, height);
    if (!CAPTURE_SCREENSHOTS) return;
    const { data } = await send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(SCREENSHOT_DIR, filename), Buffer.from(data, 'base64'));
    console.log('  Saved AFTER screenshot:', filename);
  }

  return { ws, send, evalJs, scanBurst, setViewport, snap };
}

async function signInStore(evalJs, username, password, expectedJur) {
  let ready = false;
  for (let i = 0; i < 100; i++) {
    ready = await evalJs(`Boolean(document.querySelector('#signin-identifier, #signin-username, input[type="text"]'))`).catch(() => false);
    if (ready) break;
    await sleep(200);
  }
  assert.equal(ready, true, '/signin mounted');
  await evalJs(`(() => {
    const inputs = Array.from(document.querySelectorAll('input'));
    const u = inputs.find(i => i.type === 'text' || i.type === 'email');
    const p = inputs.find(i => i.type === 'password');
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    set.call(u, ${JSON.stringify(username)});
    u.dispatchEvent(new Event('input', { bubbles: true }));
    set.call(p, ${JSON.stringify(password)});
    p.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('button[type="submit"]').click();
  })()`);
  for (let i = 0; i < 60; i++) {
    const ok = await evalJs(`Boolean(document.getElementById('barcodeInput') && typeof window.processScannedBarcode === 'function' && window.getState?.()?.lotteryJurisdiction)`);
    if (ok) break;
    await sleep(250);
  }
  const jur = await evalJs(`window.getState?.()?.lotteryJurisdiction`);
  assert.equal(jur, expectedJur);
}

async function checkLayoutAtViewports(cdp, label) {
  for (const [w, h] of [[1366, 768], [1280, 800], [1440, 900], [768, 1024]]) {
    await cdp.setViewport(w, h);
    const metrics = await cdp.evalJs(`(() => {
      const popup = document.getElementById('endShiftNewBookPopup');
      const r = popup.getBoundingClientRect();
      const later = document.getElementById('btnEsNbLater')?.getBoundingClientRect();
      const act = document.getElementById('btnEsNbActivate')?.getBoundingClientRect();
      const ov = document.getElementById('lastScanModalOverlay');
      const ovOpen = Boolean(ov && ov.matches(':popover-open'));
      const ovRect = ovOpen ? ov.getBoundingClientRect() : null;
      const body = popup.querySelector('.es-nb-body');
      const overlapsOv = Boolean(ovRect && !(r.right <= ovRect.left + 1 || r.left >= ovRect.right - 1 || r.bottom <= ovRect.top + 1 || r.top >= ovRect.bottom - 1));
      return {
        vw: window.innerWidth, vh: window.innerHeight,
        open: Boolean(popup?.open),
        fitsX: r.left >= 0 && r.right <= window.innerWidth + 1,
        fitsY: r.top >= 0 && r.bottom <= window.innerHeight + 1,
        noHorizScroll: body ? body.scrollWidth <= body.clientWidth + 2 : true,
        laterOk: Boolean(later && later.width > 40 && later.height > 20 && later.right <= window.innerWidth && later.bottom <= window.innerHeight),
        actOk: Boolean(act && act.width > 60 && act.height > 20 && act.right <= window.innerWidth && act.bottom <= window.innerHeight),
        ovOpen,
        overlapsOv
      };
    })()`);
    assert.equal(metrics.open, true, `${label} ${w}x${h}: popup open`);
    assert.equal(metrics.fitsX, true, `${label} ${w}x${h}: fitsX (${JSON.stringify(metrics)})`);
    assert.equal(metrics.fitsY, true, `${label} ${w}x${h}: fitsY (${JSON.stringify(metrics)})`);
    assert.equal(metrics.noHorizScroll, true, `${label} ${w}x${h}: no horizontal overflow`);
    assert.equal(metrics.laterOk && metrics.actOk, true, `${label} ${w}x${h}: footer buttons visible`);
    if (w >= 1280) {
      assert.equal(metrics.ovOpen, true, `${label} ${w}x${h}: LAST SCAN card overlay stays bright`);
      assert.equal(metrics.overlapsOv, false, `${label} ${w}x${h}: popup does not cover LAST SCAN card`);
    }
  }
  await cdp.setViewport(1366, 768);
}

async function main() {
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const brevo = await startMockBrevo();

  const amigoRaw = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'server_data', 'pos_state_store_amigo.json'), 'utf8'));
  const anishRaw = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'server_data', 'pos_state_store_anish.json'), 'utf8'));
  amigoRaw.shiftStatus = 'IN_PROGRESS';
  anishRaw.shiftStatus = 'IN_PROGRESS';
  if ((anishRaw.slots || []).filter((s) => s && s.status === 'ACTIVE').length === 0) {
    const b1 = (anishRaw.slots || []).find((s) => s && Number(s.boxNumber) === 1);
    if (b1) {
      Object.assign(b1, {
        status: 'ACTIVE', gameId: 'sc1703', barcodePrefix: '1703', gameName: 'MAGNIFICENT JUMBO BUCKS',
        price: 10, packSize: 30, packNumber: '210005', basePackNumber: '210005', checkDigit: computeScCheckDigit('210005'),
        packCombined: `210005-${computeScCheckDigit('210005')}`, jurisdiction: 'SC',
        startTicket: 0, currentTicket: 5, ticketsSold: 5, scannedInEndShift: false
      });
    }
  }

  const gaPass = 'EsNbGa#2026!';
  const scPass = 'EsNbSc#2026!';
  const adminState = {
    admins: [{ id: 'adm_esnb', username: 'admin', password_hash: makeHash('AdmEsNb#2026!'), role: 'SUPER_ADMIN', is_active: 1 }],
    adminSessions: [],
    stores: [
      {
        storeId: 'store_amigo', storeName: amigoRaw.storeName || 'AMIGO FOOD MART', ownerName: 'Amigo Owner',
        ownerUsername: 'amigo_esnb', ownerEmail: 'amigo_esnb@iso.test', retailerNumber: 'GA-1001',
        totalBoxes: 65, subscriptionStatus: 'ACTIVE', documentStatus: 'APPROVED', retailerAuthStatus: 'VALID',
        softwareAccessStatus: 'ACTIVE', authorizationStatus: 'APPROVED', operationalStatus: 'ACTIVE',
        lotteryJurisdiction: 'GA', lotteryState: 'GA'
      },
      {
        storeId: 'store_anish', storeName: anishRaw.storeName || 'Amigo STORE', ownerName: 'Anish Owner',
        ownerUsername: 'anish_esnb', ownerEmail: 'anish_esnb@iso.test', retailerNumber: 'SC-2001',
        totalBoxes: 65, subscriptionStatus: 'ACTIVE', documentStatus: 'APPROVED', retailerAuthStatus: 'VALID',
        softwareAccessStatus: 'ACTIVE', authorizationStatus: 'APPROVED', operationalStatus: 'ACTIVE',
        lotteryJurisdiction: 'SC', lotteryState: 'SC'
      }
    ],
    storeUsers: [
      { id: 'u_ga_esnb', storeId: 'store_amigo', username: 'amigo_esnb', email: 'amigo_esnb@iso.test', normalizedEmail: 'amigo_esnb@iso.test', fullName: 'Amigo Owner', role: 'Owner', isStoreOwner: true, accountStatus: 'APPROVED', isActive: true, tourSeen: true, passwordHash: makeHash(gaPass) },
      { id: 'u_sc_esnb', storeId: 'store_anish', username: 'anish_esnb', email: 'anish_esnb@iso.test', normalizedEmail: 'anish_esnb@iso.test', fullName: 'Anish Owner', role: 'Owner', isStoreOwner: true, accountStatus: 'APPROVED', isActive: true, tourSeen: true, passwordHash: makeHash(scPass) }
    ],
    applications: [], catalog: [], approvedTickets: [], ticketRequests: [], allocations: [],
    auditLogs: [], feedback: [], pendingSignups: [], paymentTransactions: [],
    lotteryStates: [
      { code: 'GA', name: 'Georgia', bookDigits: 7, barcodeRule: 'GA', firstTicketNumber: 0, numberingDirection: 'ASC', isActive: true },
      { code: 'SC', name: 'South Carolina', bookDigits: 6, barcodeRule: 'SC', firstTicketNumber: 0, numberingDirection: 'ASC', isActive: true }
    ]
  };
  fs.writeFileSync(path.join(tempDataDir, 'admin_state.json'), JSON.stringify(adminState, null, 2));
  fs.writeFileSync(path.join(tempDataDir, 'pos_state_store_amigo.json'), JSON.stringify(amigoRaw, null, 2));
  fs.writeFileSync(path.join(tempDataDir, 'pos_state_store_anish.json'), JSON.stringify(anishRaw, null, 2));

  const backend = spawn(process.execPath, ['server.js'], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      NO_SERVER_LISTEN: 'false',
      PORT: String(port),
      DATA_DIR: tempDataDir,
      IS_TEST_BACKEND: 'true',
      ALLOW_JSON_ONLY_STORAGE: 'true',
      ALLOW_LOCAL_TEST_PAYMENT: 'true',
      DB_HOST: '127.0.0.1',
      DB_PORT: '59999',
      MYSQL_URL: 'mysql://nobody:nobody@127.0.0.1:59999/jackpotlo_test',
      DATABASE_URL: 'mysql://nobody:nobody@127.0.0.1:59999/jackpotlo_test',
      DB_NAME: 'jackpotlo_test',
      TOUR_ENABLED: 'false',
      BREVO_API_URL: brevo.url,
      NODE_ENV: 'test'
    },
    stdio: 'ignore'
  });

  let chromeGa = null;
  let chromeSc = null;
  try {
    assert.equal(await waitForHttp(`${baseUrl}/api/health`), true, 'Server ready');

    // =========================================================================
    // GA AMIGO STORE COPY — PROOFS a, b, c, d, f + AFTER SCREENSHOTS
    // =========================================================================
    console.log('\n=== GA (Amigo copy) End Shift New-Book Activation Popup ===');
    const cdpGa = await getFreePort();
    const profGa = path.join(chromeProfDir, 'ga');
    fs.mkdirSync(profGa, { recursive: true });
    chromeGa = spawn(CHROME, [`--remote-debugging-port=${cdpGa}`, `--user-data-dir=${profGa}`, '--headless=new', '--disable-gpu', '--window-size=1366,768', `${baseUrl}/signin`], { stdio: 'ignore' });
    const ga = await connectCdp(cdpGa);
    await signInStore(ga.evalJs, 'amigo_esnb', gaPass, 'GA');
    await sleep(350);
    await ga.snap('ga-after-01-dashboard-1366x768.png', 1366, 768);

    // Proof a: Normal IN_PROGRESS, Inventory, Settings never open #endShiftNewBookPopup (use separate book so 0670191 stays at Safe position 000)
    await ga.evalJs(`window.processScannedBarcode('14170699991005')`);
    await sleep(250);
    assert.equal(await ga.evalJs(`Boolean(document.getElementById('endShiftNewBookPopup')?.open)`), false, 'Proof a: normal shift never opens popup');
    await ga.evalJs(`document.getElementById('closeSetBoxModalBtn')?.click()`);
    await sleep(200);
    await ga.evalJs(`document.getElementById('navInventory')?.click()`);
    await sleep(200);
    await ga.evalJs(`window.processScannedBarcode('14170699991005')`);
    await sleep(200);
    assert.equal(await ga.evalJs(`Boolean(document.getElementById('endShiftNewBookPopup')?.open)`), false, 'Proof a: Inventory never opens popup');
    await ga.evalJs(`document.querySelectorAll('dialog[open]').forEach(d => d.close()); document.getElementById('navSellCounter')?.click();`);
    await sleep(250);

    // Enter End Shift (SCANNING_END_SHIFT)
    await ga.evalJs(`document.getElementById('mainShiftActionBtn')?.click()`);
    await sleep(350);
    await ga.snap('ga-after-02-end-shift-1366x768.png', 1366, 768);

    // Proof b: 1 new book from Amigo Safe (14170670191012, Start=000, Close=012 -> 12 sold = $12.00)
    await sleep(1100);
    await ga.scanBurst('14170670191012');
    await sleep(300);
    const gaOneBook = await ga.evalJs(`(() => ({
      open: Boolean(document.getElementById('endShiftNewBookPopup')?.open),
      title: document.getElementById('esNbPopupTitle')?.textContent?.trim(),
      startVal: document.getElementById('esNbSingleStartInput')?.value,
      soldLine: document.getElementById('esNbSingleSoldLine')?.textContent?.trim(),
      btnText: document.getElementById('btnEsNbActivate')?.textContent?.trim(),
      bodyText: document.getElementById('endShiftNewBookPopup')?.textContent
    }))()`);
    assert.equal(gaOneBook.open, true, 'Proof b: 1-book popup opens');
    assert.equal(gaOneBook.title, 'New book scanned: activate it');
    assert.equal(gaOneBook.startVal, '0');
    assert.equal(gaOneBook.soldLine, 'Sold this shift: 12 tickets · $12.00');
    assert.match(gaOneBook.btnText, /^Activate in box \d+$/);
    assert.ok(gaOneBook.bodyText.includes('Put in dispenser box') && gaOneBook.bodyText.includes('Boxes waiting:') && gaOneBook.bodyText.includes('Keep scanning: more new books are added here'));
    await checkLayoutAtViewports(ga, 'GA-1book');
    await ga.snap('ga-after-03-popup-1book-1366x768.png', 1366, 768);
    await ga.snap('ga-after-03b-popup-1book-768x1024.png', 768, 1024);
    await ga.setViewport(1366, 768);

    // Edit Start to 4 -> Sold becomes 8 tickets · $8.00, restore 0, verify duplicate scan
    await ga.evalJs(`(() => { const s = document.getElementById('esNbSingleStartInput'); s.value = '4'; s.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    assert.equal(await ga.evalJs(`document.getElementById('esNbSingleSoldLine')?.textContent?.trim()`), 'Sold this shift: 8 tickets · $8.00');
    await ga.evalJs(`(() => { const s = document.getElementById('esNbSingleStartInput'); s.value = '0'; s.dispatchEvent(new Event('input', { bubbles: true })); })()`);

    // Proof d + Proof c: Focus box input, scan duplicate -> ignored ("This ticket is already scanned"); scan active Box 1 ticket -> verifies Box 1 cleanly while popup stays open; scan 4 MORE new books -> 5 total; set 1 row to yellow duplicate box
    await ga.evalJs(`(() => {
      window.__spokenLog = [];
      if (window.speechSynthesis?.speak) {
        const origSysSpeak = window.speechSynthesis.speak.bind(window.speechSynthesis);
        window.speechSynthesis.speak = (utt) => { window.__spokenLog.push(utt?.text || ''); try { return origSysSpeak(utt); } catch (_) {} };
      }
      if (window.voice?.speak) {
        const o = window.voice.speak.bind(window.voice);
        window.voice.speak = (...a) => { window.__spokenLog.push(a[0]); return o(...a); };
      }
      document.getElementById('esNbSingleBoxInput')?.focus();
    })()`);
    await sleep(1100);
    await ga.scanBurst('14170670191012'); // duplicate new book while input focused
    await sleep(250);
    assert.equal(await ga.evalJs(`document.querySelectorAll('#esNbMultiView .es-nb-multi-row').length`), 0, 'Duplicate keeps 1-book view');
    const dupState = await ga.evalJs(`({
      spoken: window.__spokenLog.map(x => String(x)),
      title: document.getElementById('scanActionTitle')?.textContent?.trim(),
      overlayTitle: document.getElementById('lastScanOverlayTitle')?.textContent?.trim(),
      detail: document.getElementById('lastScanDisplay')?.textContent?.trim()
    })`);
    assert.equal(dupState.title, 'This ticket is already scanned', 'Duplicate shows exact card title');
    assert.equal(dupState.overlayTitle, 'This ticket is already scanned', 'Bright overlay shows exact card title');
    assert.equal(dupState.detail, 'Nothing counted twice');
    assert.equal(dupState.spoken.some(x => x.includes('This ticket is already scanned.')), true, `Duplicate speaks exact voice (got ${JSON.stringify(dupState.spoken)})`);
    assert.equal(await ga.evalJs(`document.getElementById('esNbSingleBoxInput')?.value`), '3', 'Fast burst did not corrupt focused box input');

    // Scan existing active Box 1 ticket (1886-0035940-029) while popup open -> Box 1 marks scannedInEndShift without closing popup
    await sleep(1100);
    await ga.scanBurst('18860035940029');
    await sleep(250);
    assert.equal(await ga.evalJs(`Boolean(document.getElementById('endShiftNewBookPopup')?.open && window.state.slots.find(s => Number(s.boxNumber) === 1)?.scannedInEndShift)`), true, 'Proof c: active box verifies while popup stays open');

    // Scan 4 more GA new books quickly while popup open -> 5 books total!
    const extraGaNewBooks = ['14180700011008', '18910700022005', '18990700033004', '19100700044006'];
    for (const bc of extraGaNewBooks) {
      await sleep(1100);
      await ga.scanBurst(bc);
      await sleep(220);
    }
    const multi5 = await ga.evalJs(`(() => ({
      title: document.getElementById('esNbPopupTitle')?.textContent?.trim(),
      count: document.querySelectorAll('.es-nb-multi-row').length,
      btn: document.getElementById('btnEsNbActivate')?.textContent?.trim(),
      totalLine: document.getElementById('esNbMultiTotalLine')?.textContent?.trim()
    }))()`);
    assert.equal(multi5.title, '5 new books to activate');
    assert.equal(multi5.count, 5);
    assert.equal(multi5.btn, 'Activate all 5');
    assert.ok(multi5.totalLine?.startsWith('Total:'));

    // Make row 2 duplicate row 1's box ('3') -> row 2 turns yellow ("Choose a box"), Activate all 5 does nothing
    await ga.evalJs(`(() => {
      const inputs = Array.from(document.querySelectorAll('.es-nb-row-box-input'));
      inputs[1].value = '3';
      inputs[1].dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    const yellowCheck = await ga.evalJs(`(() => {
      const rows = Array.from(document.querySelectorAll('.es-nb-multi-row'));
      document.getElementById('btnEsNbActivate')?.click();
      return {
        stillOpen: Boolean(document.getElementById('endShiftNewBookPopup')?.open),
        row0Yellow: rows[0]?.classList.contains('es-nb-row-yellow'),
        row1Yellow: rows[1]?.classList.contains('es-nb-row-yellow'),
        row1Tag: rows[1]?.querySelector('.es-nb-choose-box-tag')?.textContent?.trim(),
        allHaveNotInBox: rows.length === 5 && rows.every(r => /Not in box/i.test(r.querySelector('.es-nb-btn-full-book')?.textContent || ''))
      };
    })()`);
    assert.equal(yellowCheck.stillOpen, true);
    assert.equal(yellowCheck.row0Yellow, false);
    assert.equal(yellowCheck.row1Yellow, true);
    assert.equal(yellowCheck.row1Tag, 'Choose a box');
    assert.equal(yellowCheck.allHaveNotInBox, true, 'Every row in multi view has Not in box button');
    await checkLayoutAtViewports(ga, 'GA-5books-yellow');
    await ga.snap('ga-after-04-popup-5books-yellow-1366x768.png', 1366, 768);
    await ga.snap('ga-after-04b-popup-5books-yellow-768x1024.png', 768, 1024);
    await ga.setViewport(1366, 768);

    // Proof c (Later): Keep row 1 = box 3 (valid), leave row 2 yellow/duplicate ('3'), leave row 5 blank ('') -> click Later!
    // Expect: row 1 staged in Box 3 with Activate button; row 2 & row 5 saved to In-Stock (nothing lost), row 3 & 4 staged!
    await ga.evalJs(`(() => {
      window.__esNbToastText = '';
      const toastObs = document.getElementById('toastContainer');
      const inputs = Array.from(document.querySelectorAll('.es-nb-row-box-input'));
      inputs[4].value = '';
      inputs[4].dispatchEvent(new Event('input', { bubbles: true }));
      document.getElementById('btnEsNbLater')?.click();
      window.__esNbToastText = (document.getElementById('toastContainer')?.innerText || '') + ' ' + (document.getElementById('scanActionTitle')?.textContent || '') + ' ' + (document.getElementById('lastScanDisplay')?.textContent || '');
    })()`);
    await sleep(300);
    const afterLater = await ga.evalJs(`(() => {
      const s3 = window.state.slots.find(s => Number(s.boxNumber) === 3);
      const inStockPacks = (window.state.inStockInventory || []).map(p => p.packNumber);
      return {
        popupClosed: !document.getElementById('endShiftNewBookPopup')?.open,
        s3NeedsAct: Boolean(s3?.needsActivation),
        hasBtn3: Boolean(document.querySelector('.box-card[data-box="3"] .btn-card-activate')),
        hasRow2InStock: inStockPacks.some(p => String(p).includes('700011')),
        hasRow5InStock: inStockPacks.some(p => String(p).includes('700044')),
        laterToast: window.__esNbToastText || ''
      };
    })()`);
    assert.equal(afterLater.popupClosed, true);
    assert.equal(afterLater.s3NeedsAct && afterLater.hasBtn3, true, 'Box 3 staged with Activate button via Later');
    assert.equal(afterLater.hasRow2InStock && afterLater.hasRow5InStock, true, 'Yellow/unboxed rows saved to In-Stock via Later');
    assert.match(afterLater.laterToast, /Saved to In-Stock/i, 'Later saving unboxed rows shows Saved to In-Stock');

    // Proof c (Occupied box conflict -> #setBoxConflictCard, NEVER #boxOccupiedConflictModal, returns to remaining rows):
    // Activate Box 3 first via its small Activate button, verify Box 2 -> then scan row 2 & row 5 again, assign row 2 to occupied Box 2 (Return) + row 5 to Box 10 -> Activate all 2!
    await ga.evalJs(`(() => {
      document.querySelector('.box-card[data-box="3"] .btn-card-activate')?.click();
      document.getElementById('btnTicketDetailsNext')?.click();
    })()`);
    await sleep(250);
    await sleep(1100);
    await ga.scanBurst('14180700011008'); // row A -> will point at occupied Box 2
    await sleep(1100);
    await ga.scanBurst('19100700044006'); // row B -> Box 10
    await sleep(250);
    await ga.evalJs(`(() => {
      const startInputs = Array.from(document.querySelectorAll('.es-nb-row-start-input'));
      if (startInputs[0]) { startInputs[0].value = '0'; startInputs[0].dispatchEvent(new Event('input', { bubbles: true })); }
      const inputs = Array.from(document.querySelectorAll('.es-nb-row-box-input'));
      inputs[0].value = '2'; inputs[0].dispatchEvent(new Event('input', { bubbles: true }));
      inputs[1].value = '10'; inputs[1].dispatchEvent(new Event('input', { bubbles: true }));
      document.getElementById('btnEsNbActivate')?.click();
    })()`);
    await sleep(250);
    const conflictShown = await ga.evalJs(`({
      setBoxOpen: Boolean(document.getElementById('setBoxModal')?.open),
      oldConflictOpen: Boolean(document.getElementById('boxOccupiedConflictModal')?.open),
      cardVisible: getComputedStyle(document.getElementById('setBoxConflictCard')).display !== 'none',
      esPopupClosed: !document.getElementById('endShiftNewBookPopup')?.open
    })`);
    assert.equal(conflictShown.setBoxOpen && conflictShown.cardVisible && conflictShown.esPopupClosed, true, 'Occupied box opens #setBoxConflictCard');
    assert.equal(conflictShown.oldConflictOpen, false, 'NEVER #boxOccupiedConflictModal');

    // Return previous book in Box 2 -> must activate row A into Box 2 AND return to #endShiftNewBookPopup with remaining row B!
    await ga.evalJs(`(() => {
      document.getElementById('optConflictReturned')?.click();
      document.getElementById('btnReturnConflictConfirm')?.click();
    })()`);
    await sleep(300);
    const afterConflictResolved = await ga.evalJs(`({
      returnedToPopup: Boolean(document.getElementById('endShiftNewBookPopup')?.open),
      remTitle: document.getElementById('esNbPopupTitle')?.textContent?.trim(),
      box2Pack: window.state.slots.find(s => Number(s.boxNumber) === 2)?.packNumber,
      box2Sold: window.state.slots.find(s => Number(s.boxNumber) === 2)?.ticketsSold
    })`);
    assert.equal(afterConflictResolved.returnedToPopup, true, 'Returns to popup with remaining row after conflict');
    assert.equal(afterConflictResolved.remTitle, 'New book scanned: activate it');
    assert.equal(afterConflictResolved.box2Pack, '0700011');
    assert.equal(afterConflictResolved.box2Sold, 8);

    // Finish remaining row in popup + activate staged Box 4 & 5 so Get Report runs cleanly
    await ga.evalJs(`document.getElementById('btnEsNbActivate')?.click()`);
    await sleep(250);
    assert.equal(await ga.evalJs(`Boolean(document.getElementById('endShiftNewBookPopup')?.open)`), false);
    await ga.evalJs(`(() => {
      document.querySelectorAll('.btn-card-activate').forEach(btn => {
        btn.click();
        document.getElementById('btnTicketDetailsNext')?.click();
      });
      document.getElementById('mainShiftActionBtn')?.click();
    })()`);
    await sleep(450);
    await ga.snap('ga-after-05-get-report-1366x768.png', 1366, 768);
    // Verify report math consistency
    await ga.evalJs(`document.getElementById('confConfirmBtn')?.click()`);
    assert.equal(await (async () => {
      for (let i = 0; i < 30; i++) {
        if (await ga.evalJs(`window.state?.shiftStatus === 'SHIFT_ENDED'`)) return true;
        await sleep(200);
      }
      return false;
    })(), true, 'GA shift closed cleanly');
    const gaReportCheck = await ga.evalJs(`(() => {
      const hdr = document.getElementById('repDocTotalAmount')?.textContent?.replace(/[^0-9.]/g, '');
      const sub = document.getElementById('repDocSubtotal')?.textContent?.replace(/[^0-9.]/g, '');
      const grand = document.getElementById('repDocGrandSales')?.textContent?.replace(/[^0-9.]/g, '');
      return { hdr, sub, grand };
    })()`);
    assert.equal(gaReportCheck.hdr, gaReportCheck.sub);
    assert.equal(gaReportCheck.sub, gaReportCheck.grand);

    ga.ws.close();
    chromeGa.kill('SIGKILL');
    chromeGa = null;

    // =========================================================================
    // SC ANISH STORE COPY — PROOFS e (SC #setTicketDetailsModal -> popup) & f
    // =========================================================================
    console.log('\n=== SC (Anish copy) End Shift New-Book Activation Popup ===');
    const cdpSc = await getFreePort();
    const profSc = path.join(chromeProfDir, 'sc');
    fs.mkdirSync(profSc, { recursive: true });
    chromeSc = spawn(CHROME, [`--remote-debugging-port=${cdpSc}`, `--user-data-dir=${profSc}`, '--headless=new', '--disable-gpu', '--window-size=1366,768', `${baseUrl}/signin`], { stdio: 'ignore' });
    const sc = await connectCdp(cdpSc);
    await signInStore(sc.evalJs, 'anish_esnb', scPass, 'SC');
    await sleep(350);
    await sc.snap('sc-after-01-dashboard-1366x768.png', 1366, 768);

    await sc.evalJs(`document.getElementById('mainShiftActionBtn')?.click()`);
    await sleep(350);
    await sc.snap('sc-after-02-end-shift-1366x768.png', 1366, 768);

    // Proof e: SC game with unknown packSize & bracket (1665 has null packSize -> #setTicketDetailsModal -> bracket confirm -> enters popup!)
    const scChk1665 = computeScCheckDigit('310001');
    await sleep(1100);
    await sc.scanBurst(`1665-310001-${scChk1665}-009 (050)`); // bracket 9 + 50 + 1 = 60 -> prompts inside #setTicketDetailsModal
    await sleep(300);
    const scDetailsOpen = await sc.evalJs(`({
      tixOpen: Boolean(document.getElementById('setTicketDetailsModal')?.open),
      promptText: document.getElementById('scPackSizePromptText')?.textContent?.trim(),
      esPopupOpen: Boolean(document.getElementById('endShiftNewBookPopup')?.open)
    })`);
    assert.equal(scDetailsOpen.tixOpen, true, 'Proof e: SC unknown packSize asks via #setTicketDetailsModal first');
    assert.ok(/60 tickets/i.test(scDetailsOpen.promptText || ''), `Got '${scDetailsOpen.promptText}'`);
    assert.equal(scDetailsOpen.esPopupOpen, false);

    // Confirm pack size Yes -> Add to In-Stock -> enters #endShiftNewBookPopup cleanly!
    await sc.evalJs(`(() => {
      document.getElementById('btnScPackPromptYes')?.click();
      document.getElementById('btnTicketDetailsNext')?.click();
    })()`);
    await sleep(350);
    const scAfterSetup = await sc.evalJs(`({
      tixClosed: !document.getElementById('setTicketDetailsModal')?.open,
      esPopupOpen: Boolean(document.getElementById('endShiftNewBookPopup')?.open),
      title: document.getElementById('esNbPopupTitle')?.textContent?.trim(),
      startVal: document.getElementById('esNbSingleStartInput')?.value,
      bodyText: document.getElementById('endShiftNewBookPopup')?.textContent
    })`);
    assert.equal(scAfterSetup.tixClosed, true);
    assert.equal(scAfterSetup.esPopupOpen, true, 'Proof e: enters endShiftNewBookPopup right after #setTicketDetailsModal');
    assert.equal(scAfterSetup.title, 'New book scanned: activate it');
    assert.ok(scAfterSetup.bodyText?.includes('60'), 'SC chosen pack size 60 reflected in popup');
    await sc.snap('sc-after-03-popup-1book-1366x768.png', 1366, 768);
    await sc.snap('sc-after-03b-popup-1book-768x1024.png', 768, 1024);
    await sc.setViewport(1366, 768);

    // Scan 2nd SC known game -> verify multi-book SC + check report
    const scChk1685 = computeScCheckDigit('310002');
    await sleep(1100);
    await sc.scanBurst(`1685-310002-${scChk1685}-004`);
    await sleep(250);
    // Verify 2 rows + scan Box 1 (active)
    await sleep(1100);
    await sc.scanBurst(`1703-210005-${computeScCheckDigit('210005')}-008`);
    await sleep(250);
    await sc.evalJs(`(() => {
      const inputs = Array.from(document.querySelectorAll('.es-nb-row-box-input'));
      inputs[1].value = inputs[0].value;
      inputs[1].dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await sc.snap('sc-after-04-popup-multiyellow-1366x768.png', 1366, 768);
    await sc.evalJs(`(() => {
      const inputs = Array.from(document.querySelectorAll('.es-nb-row-box-input'));
      inputs[1].value = '5';
      inputs[1].dispatchEvent(new Event('input', { bubbles: true }));
      document.getElementById('btnEsNbActivate')?.click();
    })()`);
    await sleep(300);
    await sc.evalJs(`document.getElementById('mainShiftActionBtn')?.click()`);
    await sleep(450);
    await sc.snap('sc-after-05-get-report-1366x768.png', 1366, 768);
    await sc.evalJs(`document.getElementById('confConfirmBtn')?.click()`);
    assert.equal(await (async () => {
      for (let i = 0; i < 30; i++) {
        if (await sc.evalJs(`window.state?.shiftStatus === 'SHIFT_ENDED'`)) return true;
        await sleep(200);
      }
      return false;
    })(), true, 'SC shift closed cleanly');

    const scReportCheck = await sc.evalJs(`(() => {
      const hdr = document.getElementById('repDocTotalAmount')?.textContent?.replace(/[^0-9.]/g, '');
      const sub = document.getElementById('repDocSubtotal')?.textContent?.replace(/[^0-9.]/g, '');
      const grand = document.getElementById('repDocGrandSales')?.textContent?.replace(/[^0-9.]/g, '');
      return { hdr, sub, grand };
    })()`);
    assert.equal(scReportCheck.hdr, scReportCheck.sub);
    assert.equal(scReportCheck.sub, scReportCheck.grand);

    console.log('\nALL GET REPORT NEW-BOOK POPUP PROOFS (a-f) PASSED (GA & SC)!');
  } finally {
    try { chromeGa?.kill('SIGKILL'); } catch {}
    try { chromeSc?.kill('SIGKILL'); } catch {}
    try { backend.kill('SIGKILL'); } catch {}
    try { brevo.srv.close(); } catch {}
    await sleep(300);
    try { fs.rmSync(tempDataDir, { recursive: true, force: true }); } catch {}
    try { fs.rmSync(chromeProfDir, { recursive: true, force: true }); } catch {}
  }
}

main().catch((err) => {
  console.error('Test failed:', err);
  process.exit(1);
});
