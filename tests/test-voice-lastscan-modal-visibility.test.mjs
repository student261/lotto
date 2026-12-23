// End-to-End Verification Suite: Voice Guidance (A.1-A.7), LAST SCAN Card (B), & Modal Visibility Overlay (C)
// Tests GA, SC, and isolated copies of real GA (Amigo) & SC (Anish) store data.
// Own isolated server, free port, temp DATA_DIR, offline dummy DB, mock Brevo, real /signin; never 3001/5173 or server_data.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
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
const getFreePort = () => new Promise((res, rej) => {
  const s = net.createServer();
  s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); });
  s.on('error', rej);
});
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
async function waitFor(fn, ms = 20000, step = 120) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try { if (await fn()) return true; } catch (_) {}
    await sleep(step);
  }
  return false;
}

function makeSlot(boxNumber, extra = {}) {
  return {
    boxNumber, status: 'EMPTY', gameId: null, gameName: null, barcodePrefix: null,
    price: 0, packSize: 0, packNumber: null, basePackNumber: null, checkDigit: null,
    startTicket: 0, currentTicket: 0, ticketsSold: 0,
    scannedInEndShift: false, isSoldOut: false, isReturned: false,
    ...extra
  };
}
function makeSlots(total, overrides = {}) {
  return Array.from({ length: total }, (_, i) => makeSlot(i + 1, overrides[i + 1] || {}));
}

async function openBrowser(url, width = 1440, height = 900) {
  const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'lotto-vml-prof-'));
  const cdpPort = await getFreePort();
  const chrome = spawn(CHROME, [
    '--headless=new',
    `--remote-debugging-port=${cdpPort}`,
    `--user-data-dir=${prof}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-gpu',
    `--window-size=${width},${height}`,
    'about:blank'
  ], { stdio: 'ignore' });

  let targets = [];
  assert.equal(await waitFor(async () => {
    targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
    return Array.isArray(targets) && targets.some(t => t.type === 'page' && t.webSocketDebuggerUrl);
  }, 15000, 150), true, 'Chrome CDP did not start');

  const pageTarget = targets.find(t => t.type === 'page');
  const ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let msgId = 0;
  const pending = new Map();
  ws.onmessage = (ev) => {
    const d = JSON.parse(ev.data);
    if (d.id && pending.has(d.id)) {
      const p = pending.get(d.id);
      pending.delete(d.id);
      d.error ? p.rej(new Error(d.error.message)) : p.res(d.result);
    }
  };
  const send = (method, params = {}) => new Promise((res, rej) => {
    const id = ++msgId;
    pending.set(id, { res, rej });
    ws.send(JSON.stringify({ id, method, params }));
  });
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url });
  const evalJs = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r?.exceptionDetails) {
      throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text || 'JS error');
    }
    return r?.result?.value;
  };
  const setViewport = async (w, h) => {
    await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
    await sleep(220);
  };
  const clickDomBtn = async (selector) => {
    const box = await evalJs(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return { found: false };
      const r = el.getBoundingClientRect();
      return { found: true, w: r.width, h: r.height, x: r.left + r.width / 2, y: r.top + r.height / 2, disabled: Boolean(el.disabled) };
    })()`);
    if (!box.found || box.w <= 0 || box.h <= 0) return { clicked: false, reason: 'not_visible', box };
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: box.x, y: box.y, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: box.x, y: box.y, button: 'left', clickCount: 1 });
    await sleep(160);
    return { clicked: true, box };
  };
  return { chrome, ws, prof, send, evalJs, setViewport, clickDomBtn };
}

async function signInBrowser(cdp, user, pw, expectedStoreId) {
  let signInReady = false;
  for (let i = 0; i < 100; i++) {
    try {
      signInReady = await cdp.evalJs(`Boolean(document.getElementById('signin-identifier'))`);
      if (signInReady) break;
    } catch (_) {}
    await sleep(200);
  }
  assert.equal(signInReady, true, '/signin form mounted');
  await cdp.evalJs(`(() => {
    const set = (id, v) => {
      const el = document.getElementById(id);
      if (!el) return;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    };
    set('signin-identifier', ${JSON.stringify(user)});
    set('signin-password', ${JSON.stringify(pw)});
    document.getElementById('btn-signin-submit')?.click() || document.querySelector('form')?.requestSubmit();
  })()`);
  assert.equal(await waitFor(() => cdp.evalJs(`Boolean(window.state && window.state.storeId === ${JSON.stringify(expectedStoreId)} && document.getElementById('lastScanReadoutContainer'))`), 20000, 150), true, `Failed sign in as ${expectedStoreId}`);
  await sleep(300);
}

async function installSpeechSpy(cdp) {
  await cdp.evalJs(`(() => {
    window.__vmlSpoken = [];
    window.__vmlVolumes = [];
    window.__vmlCancelCount = 0;
    window.speechSynthesis.speak = (u) => {
      window.__vmlSpoken.push(String(u?.text || ''));
      window.__vmlVolumes.push(u?.volume);
      setTimeout(() => { try { u?.onend?.({}); } catch (_) {} }, 15);
    };
    window.speechSynthesis.cancel = () => { window.__vmlCancelCount++; };
  })()`);
}

let passed = 0;
async function test(name, fn) {
  await fn();
  passed++;
  console.log(`PASS: ${name}`);
}

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lotto-vml-data-'));
const mockEmails = [];
const brevoSrv = http.createServer((req, res) => {
  let body = '';
  req.on('data', c => body += c);
  req.on('end', () => {
    try { mockEmails.push({ url: req.url, body: JSON.parse(body || '{}') }); } catch (_) {}
    res.writeHead(201, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ messageId: `<vml-${mockEmails.length}@local>` }));
  });
});

const nowIso = new Date().toISOString();
const gaPw = 'GaVml!2026';
const scPw = 'ScVml!2026';
const realPw = 'RealVml!2026';

// 6 GA boxes: 3, 7, 12, 40, 51, 60 (1417 = $1 300-pack except box 60 = 1812 $30 10-pack)
const gaBoxes = [3, 7, 12, 40, 51, 60];
const gaSlots = makeSlots(65);
for (const b of gaBoxes) {
  const is60 = b === 60;
  const pref = is60 ? '1812' : '1417';
  const pk = `06880${String(b).padStart(2, '0')}`;
  gaSlots[b - 1] = makeSlot(b, {
    status: 'ACTIVE', jurisdiction: 'GA',
    gameId: is60 ? 'g1812' : 'g1417',
    barcodePrefix: pref,
    gameName: is60 ? '$3,000 FESTIVE FRENZY' : '5X MONEY',
    price: is60 ? 30 : 1,
    packSize: is60 ? 10 : 300,
    packNumber: pk, basePackNumber: pk,
    startTicket: 0, currentTicket: is60 ? 1 : 5, ticketsSold: is60 ? 1 : 5,
    activatedAtIso: nowIso
  });
}

// 6 SC boxes: 3, 7, 12, 40, 51, 60 (#1703 / #1689 / #1705)
const scSlots = makeSlots(65);
const scBoxMeta = {};
for (const b of gaBoxes) {
  const pref = b === 60 ? '1689' : '1703';
  const pk = `0491${String(b).padStart(2, '0')}`;
  const chk = computeScCheckDigit(pk);
  scBoxMeta[b] = { pref, pk, chk, packSize: 30, price: 10, gameName: b === 60 ? 'Quick $500' : 'Mighty Jumbo Bucks' };
  scSlots[b - 1] = makeSlot(b, {
    status: 'ACTIVE', jurisdiction: 'SC',
    gameId: `sc${pref}`, barcodePrefix: pref,
    gameName: scBoxMeta[b].gameName,
    price: 10, packSize: 30,
    packNumber: pk, basePackNumber: pk, checkDigit: chk,
    startTicket: 0, currentTicket: b === 60 ? 1 : 5, ticketsSold: b === 60 ? 1 : 5,
    activatedAtIso: nowIso
  });
}

// Copy real Amigo (GA) & Anish (SC) store files from server_data/ (read-only) into isolated temp DATA_DIR
const amigoReal = JSON.parse(fs.readFileSync(path.join(ROOT, 'server_data', 'pos_state_store_amigo.json'), 'utf8'));
const anishReal = JSON.parse(fs.readFileSync(path.join(ROOT, 'server_data', 'pos_state_store_anish.json'), 'utf8'));
amigoReal.storeId = 'store_amigo_copy';
anishReal.storeId = 'store_anish_copy';

fs.writeFileSync(path.join(dataDir, 'admin_state.json'), JSON.stringify({
  admins: [],
  stores: [
    { storeId: 'store_ga_voice', storeName: 'GA Voice Test Store', ownerUsername: 'gavml', lotteryJurisdiction: 'GA', lotteryState: 'GA', totalBoxes: 65, authorizationStatus: 'APPROVED', operationalStatus: 'ACTIVE', subscriptionStatus: 'ACTIVE', documentStatus: 'APPROVED', status: 'ACTIVE', softwareAccessStatus: 'ACTIVE', retailerAuthStatus: 'VALID', ownerEmail: 'gavml@example.invalid', reportEmail: 'gavml@example.invalid' },
    { storeId: 'store_sc_voice', storeName: 'SC Voice Test Store', ownerUsername: 'scvml', lotteryJurisdiction: 'SC', lotteryState: 'SC', totalBoxes: 65, authorizationStatus: 'APPROVED', operationalStatus: 'ACTIVE', subscriptionStatus: 'ACTIVE', documentStatus: 'APPROVED', status: 'ACTIVE', softwareAccessStatus: 'ACTIVE', retailerAuthStatus: 'VALID', ownerEmail: 'scvml@example.invalid', reportEmail: 'scvml@example.invalid' },
    { storeId: 'store_amigo_copy', storeName: amigoReal.storeName || 'AMIGO FOOD MART', ownerUsername: 'amigocopy', lotteryJurisdiction: 'GA', lotteryState: 'GA', totalBoxes: amigoReal.totalBoxes || 65, authorizationStatus: 'APPROVED', operationalStatus: 'ACTIVE', subscriptionStatus: 'ACTIVE', documentStatus: 'APPROVED', status: 'ACTIVE', softwareAccessStatus: 'ACTIVE', retailerAuthStatus: 'VALID', ownerEmail: 'amigocopy@example.invalid', reportEmail: 'amigocopy@example.invalid' },
    { storeId: 'store_anish_copy', storeName: anishReal.storeName || 'Anish Store', ownerUsername: 'anishcopy', lotteryJurisdiction: 'SC', lotteryState: 'SC', totalBoxes: anishReal.totalBoxes || 65, authorizationStatus: 'APPROVED', operationalStatus: 'ACTIVE', subscriptionStatus: 'ACTIVE', documentStatus: 'APPROVED', status: 'ACTIVE', softwareAccessStatus: 'ACTIVE', retailerAuthStatus: 'VALID', ownerEmail: 'anishcopy@example.invalid', reportEmail: 'anishcopy@example.invalid' }
  ],
  lotteryStates: [
    { code: 'GA', name: 'Georgia', bookDigits: 7, barcodeRule: 'GA', firstTicketNumber: 0, numberingDirection: 'ASC', isActive: true },
    { code: 'SC', name: 'South Carolina', bookDigits: 6, barcodeRule: 'SC', firstTicketNumber: 0, numberingDirection: 'ASC', isActive: true }
  ],
  storeUsers: [
    { id: 'u_gavml', storeId: 'store_ga_voice', username: 'gavml', email: 'gavml@example.invalid', normalizedEmail: 'gavml@example.invalid', passwordHash: makeTestHash(gaPw), role: 'STORE_OWNER', fullName: 'GA Voice Owner', accountStatus: 'APPROVED', isActive: true, tour_seen: 1 },
    { id: 'u_scvml', storeId: 'store_sc_voice', username: 'scvml', email: 'scvml@example.invalid', normalizedEmail: 'scvml@example.invalid', passwordHash: makeTestHash(scPw), role: 'STORE_OWNER', fullName: 'SC Voice Owner', accountStatus: 'APPROVED', isActive: true, tour_seen: 1 },
    { id: 'u_amigo', storeId: 'store_amigo_copy', username: 'amigocopy', email: 'amigocopy@example.invalid', normalizedEmail: 'amigocopy@example.invalid', passwordHash: makeTestHash(realPw), role: 'STORE_OWNER', fullName: 'Amigo Copy Owner', accountStatus: 'APPROVED', isActive: true, tour_seen: 1 },
    { id: 'u_anish', storeId: 'store_anish_copy', username: 'anishcopy', email: 'anishcopy@example.invalid', normalizedEmail: 'anishcopy@example.invalid', passwordHash: makeTestHash(realPw), role: 'STORE_OWNER', fullName: 'Anish Copy Owner', accountStatus: 'APPROVED', isActive: true, tour_seen: 1 }
  ],
  storeSessions: [], catalog: [], ticketRequests: [], approvedTickets: [], allocations: [], applications: [], feedback: [], auditLogs: []
}, null, 2));

fs.writeFileSync(path.join(dataDir, 'pos_state_store_ga_voice.json'), JSON.stringify({
  storeId: 'store_ga_voice', storeName: 'GA Voice Test Store', lotteryJurisdiction: 'GA', lotteryState: 'GA',
  totalBoxes: 65, shiftStatus: 'IN_PROGRESS', shiftId: 'sh_ga_vml_1', shiftNumber: 1, shiftStartedAt: nowIso,
  slots: gaSlots, inStockInventory: [], soldOutThisShift: [], partialTakeOuts: [], shiftHistory: [], dayReportCorrections: []
}));
fs.writeFileSync(path.join(dataDir, 'pos_state_store_sc_voice.json'), JSON.stringify({
  storeId: 'store_sc_voice', storeName: 'SC Voice Test Store', lotteryJurisdiction: 'SC', lotteryState: 'SC',
  totalBoxes: 65, shiftStatus: 'IN_PROGRESS', shiftId: 'sh_sc_vml_1', shiftNumber: 1, shiftStartedAt: nowIso,
  slots: scSlots, inStockInventory: [], soldOutThisShift: [], partialTakeOuts: [], shiftHistory: [], dayReportCorrections: []
}));
fs.writeFileSync(path.join(dataDir, 'pos_state_store_amigo_copy.json'), JSON.stringify(amigoReal));
fs.writeFileSync(path.join(dataDir, 'pos_state_store_anish_copy.json'), JSON.stringify(anishReal));

let srv;
const browsers = [];
try {
  await new Promise(res => brevoSrv.listen(0, '127.0.0.1', res));
  const brevoPort = brevoSrv.address().port;
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  srv = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      DATA_DIR: dataDir,
      IS_TEST_BACKEND: 'true',
      ALLOW_JSON_ONLY_STORAGE: 'true',
      DB_HOST: '127.0.0.1',
      DB_PORT: '1',
      DB_NAME: 'jackpotlo_test',
      OWNER_REPORT_COPY_EMAIL: 'owner-copy@example.invalid',
      BREVO_API_URL: `http://127.0.0.1:${brevoPort}/v3/smtp/email`,
      MAIL_PROVIDER: 'brevo',
      BREVO_API_KEY: 'mock-key',
      MAIL_FROM_EMAIL: 'noreply@example.invalid'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let srvErr = '';
  srv.stderr.on('data', d => srvErr += d.toString());
  assert.equal(await waitFor(async () => (await fetch(`${baseUrl}/api/health`)).ok, 15000, 150), true, `Server failed to start: ${srvErr}`);

  // ==================== PART 1 & 2: VOICE + LAST SCAN CARD + MODAL VISIBILITY (GA & SC) ====================
  for (const cfg of [
    {
      jur: 'GA',
      user: 'gavml',
      pw: gaPw,
      storeId: 'store_ga_voice',
      scanBox: (b, tkt) => b === 60 ? `1812-0688060-${String(tkt).padStart(3, '0')}` : `1417-06880${String(b).padStart(2, '0')}-${String(tkt).padStart(3, '0')}`,
      badScan: '012345678905',
      outOfRangeScan: '1812-0688060-025'
    },
    {
      jur: 'SC',
      user: 'scvml',
      pw: scPw,
      storeId: 'store_sc_voice',
      scanBox: (b, tkt, continuous = false) => {
        const m = scBoxMeta[b];
        const t = String(tkt).padStart(3, '0');
        return continuous ? `${m.pref}${m.pk}${m.chk}${t}` : `${m.pref}-${m.pk}-${m.chk}-${t}`;
      },
      badScan: '012345678905',
      outOfRangeScan: `1703-${scBoxMeta[3].pk}-${scBoxMeta[3].chk}-055`
    }
  ]) {
    const browser = await openBrowser(`${baseUrl}/signin`, 1440, 900);
    browsers.push(browser);
    await signInBrowser(browser, cfg.user, cfg.pw, cfg.storeId);
    await installSpeechSpy(browser);

    await test(`[${cfg.jur}] Idle card preserves LAST SCAN, badge –, height 130px, no time`, async () => {
      const idle = await browser.evalJs(`(() => {
        const card = document.getElementById('lastScanReadoutContainer');
        const cs = card.getBoundingClientRect();
        return {
          micro: card.querySelector('.last-scan-micro-label')?.textContent || '',
          title: document.getElementById('scanActionTitle')?.textContent || '',
          badge: document.getElementById('largeStatReadout')?.textContent || '',
          h: Math.round(cs.height),
          yellow: card.classList.contains('alert-yellow'),
          ovDisplayClosed: (() => {
            const ov = document.getElementById('lastScanModalOverlay');
            return ov ? getComputedStyle(ov).display : 'none';
          })()
        };
      })()`);
      assert.equal(idle.micro, 'LAST SCAN');
      assert.equal(idle.yellow, false);
      assert.equal(idle.h, 130, `LAST SCAN card height must stay 130px (got ${idle.h})`);
      assert.equal(idle.ovDisplayClosed, 'none', 'Closed #lastScanModalOverlay must never render on normal dashboard');
    });

    await test(`[${cfg.jur}] A.1–A.7 & B: Shift normal silent, shift duplicate, error replacement & burst recovery, End Shift sequence`, async () => {
      // Shift IN_PROGRESS: Normal advancing scan -> 0 spoken, LAST SCAN · <time>, height 130px
      await browser.evalJs(`window.__vmlSpoken = []`);
      await browser.evalJs(`window.processScannedBarcode(${JSON.stringify(cfg.scanBox(3, 8))})`);
      await sleep(250);
      const sNorm = await browser.evalJs(`(() => {
        const card = document.getElementById('lastScanReadoutContainer');
        return {
          spoken: window.__vmlSpoken.slice(),
          micro: card.querySelector('.last-scan-micro-label')?.textContent || '',
          sub: document.getElementById('lastScanDisplay')?.textContent || '',
          badge: document.getElementById('largeStatReadout')?.textContent || '',
          h: Math.round(card.getBoundingClientRect().height),
          yellow: card.classList.contains('alert-yellow')
        };
      })()`);
      assert.equal(sNorm.spoken.length, 0);
      assert.match(sNorm.micro, /^LAST SCAN · \d{1,2}:\d{2}\s?(AM|PM)$/i);
      assert.match(sNorm.sub, /Box #?3/i);
      assert.equal(sNorm.badge, '3');
      assert.equal(sNorm.yellow, false);
      assert.equal(sNorm.h, 130);

      // 1-second duplicate guard within 1000ms
      await browser.evalJs(`window.processScannedBarcode(${JSON.stringify(cfg.scanBox(3, 8))})`);
      await sleep(120);
      assert.match(await browser.evalJs(`window.__lastToast || document.getElementById('toastContainer')?.textContent || ''`), /Same scan, ignored/i);

      // Same ticket re-scanned >= 1100ms later -> speaks "This ticket is already scanned." once + amber card, 0 extra sold
      await sleep(1100);
      const soldBefore = await browser.evalJs(`window.state.slots.find(s => s.boxNumber === 3).ticketsSold`);
      await browser.evalJs(`window.__vmlSpoken = []`);
      await browser.evalJs(`window.processScannedBarcode(${JSON.stringify(cfg.scanBox(3, 8))})`);
      await sleep(250);
      const sDup = await browser.evalJs(`({
        spoken: window.__vmlSpoken.slice(),
        title: document.getElementById('scanActionTitle')?.textContent || '',
        sub: document.getElementById('lastScanDisplay')?.textContent || '',
        micro: document.querySelector('#lastScanReadoutContainer .last-scan-micro-label')?.textContent || '',
        badge: document.getElementById('largeStatReadout')?.textContent || '',
        yellow: document.getElementById('lastScanReadoutContainer')?.classList.contains('alert-yellow'),
        sold: window.state.slots.find(s => s.boxNumber === 3).ticketsSold
      })`);
      assert.deepEqual(sDup.spoken, ['This ticket is already scanned.']);
      assert.equal(sDup.title, 'This ticket is already scanned');
      assert.equal(sDup.sub, 'Nothing counted twice');
      assert.match(sDup.micro, /^LAST SCAN · /);
      assert.equal(sDup.badge, '!');
      assert.equal(sDup.yellow, true);
      assert.equal(sDup.sold, soldBefore);

      // A.6: Bad scan -> 3 good scans in a row -> replaces amber card immediately, error never repeats, timer never resurrects error
      await sleep(1100);
      await browser.evalJs(`window.__vmlSpoken = []`);
      await browser.evalJs(`window.processScannedBarcode(${JSON.stringify(cfg.badScan)})`);
      await sleep(220);
      assert.equal(await browser.evalJs(`document.getElementById('lastScanReadoutContainer')?.classList.contains('alert-yellow')`), true);
      const errCount = await browser.evalJs(`window.__vmlSpoken.length`);
      assert.ok(errCount >= 1);
      for (const tkt of [9, 10, 11]) {
        await sleep(1100);
        await browser.evalJs(`window.processScannedBarcode(${JSON.stringify(cfg.scanBox(3, tkt))})`);
        await sleep(200);
        assert.equal(await browser.evalJs(`document.getElementById('lastScanReadoutContainer')?.classList.contains('alert-yellow')`), false);
      }
      await sleep(200);
      assert.equal(await browser.evalJs(`window.__vmlSpoken.length`), errCount, '3 good scans after error must stay silent and never replay error');

      // A.6 fast burst: good -> bad -> good back-to-back (different barcodes separated cleanly by >= 1s or burst dispatch)
      await sleep(1100);
      await browser.evalJs(`window.__vmlSpoken = []`);
      await browser.evalJs(`window.processScannedBarcode(${JSON.stringify(cfg.scanBox(3, 12))})`);
      await sleep(40);
      await browser.evalJs(`window.processScannedBarcode(${JSON.stringify(cfg.badScan)})`);
      await sleep(40);
      await browser.evalJs(`window.processScannedBarcode(${JSON.stringify(cfg.scanBox(3, 13))})`);
      await sleep(300);
      const burstRes = await browser.evalJs(`({
        yellow: document.getElementById('lastScanReadoutContainer')?.classList.contains('alert-yellow'),
        display: document.getElementById('lastScanDisplay')?.textContent || '',
        tkt: window.state.lastScanData?.ticketNumber ?? null,
        spoken: window.__vmlSpoken.slice()
      })`);
      assert.equal(burstRes.yellow, false, 'Last good scan in fast burst must own the card');
      assert.equal(burstRes.tkt, 13);
      assert.match(burstRes.display, /Box #3/i);
      // Wait 5.5s (past legacy 4.5s/5s timers) to confirm nothing wipes/restores old error state
      await sleep(5500);
      assert.equal(await browser.evalJs(`document.getElementById('lastScanReadoutContainer')?.classList.contains('alert-yellow')`), false);
      assert.equal(await browser.evalJs(`window.state.lastScanData?.ticketNumber ?? null`), 13);

      // End Shift scenarios: 6 active boxes = [3, 7, 12, 40, 51, 60]
      await browser.evalJs(`(() => {
        window.__vmlSpoken = [];
        window.state.shiftStatus = 'SCANNING_END_SHIFT';
        for (const s of window.state.slots) {
          if (s.status === 'ACTIVE') s.scannedInEndShift = false;
        }
        window.renderAll?.();
      })()`);

      // Scan box 3 (normal) -> silent, "Box 3 done", "5 left · Next: box 7", badge "3"
      await sleep(1100);
      await browser.evalJs(`window.__vmlSpoken = []`);
      await browser.evalJs(`window.processScannedBarcode(${JSON.stringify(cfg.scanBox(3, 14))})`);
      await sleep(220);
      const es1 = await browser.evalJs(`({
        spoken: window.__vmlSpoken.slice(),
        micro: document.querySelector('#lastScanReadoutContainer .last-scan-micro-label')?.textContent || '',
        title: document.getElementById('scanActionTitle')?.textContent || '',
        sub: document.getElementById('lastScanDisplay')?.textContent || '',
        badge: document.getElementById('largeStatReadout')?.textContent || '',
        yellow: document.getElementById('lastScanReadoutContainer')?.classList.contains('alert-yellow')
      })`);
      assert.equal(es1.spoken.length, 0);
      assert.match(es1.micro, /^LAST SCAN · /);
      assert.equal(es1.title, 'Box 3 done');
      assert.equal(es1.sub, '5 left · Next: box 7');
      assert.equal(es1.badge, '1/6');
      assert.equal(es1.yellow, false);

      // A.2 (>3 left) & A.4 (>3 left on Get Report): scan highest box 60 with 4 boxes [7, 12, 40, 51] left!
      await sleep(1100);
      await browser.evalJs(`window.__vmlSpoken = []`);
      await browser.evalJs(`window.processScannedBarcode(${JSON.stringify(cfg.scanBox(60, 2))})`);
      await sleep(250);
      const esHigh4 = await browser.evalJs(`({
        spoken: window.__vmlSpoken.slice(),
        title: document.getElementById('scanActionTitle')?.textContent || '',
        sub: document.getElementById('lastScanDisplay')?.textContent || '',
        yellow: document.getElementById('lastScanReadoutContainer')?.classList.contains('alert-yellow')
      })`);
      assert.deepEqual(esHigh4.spoken, ['4 boxes left. First, box 7.']);
      assert.equal(esHigh4.title, '4 boxes left. First, box 7');
      assert.equal(esHigh4.sub, 'Box 60 done · Scan box 7 before the report');
      assert.equal(esHigh4.yellow, true);

      // A.1: Re-scan already-scanned box 60 (wraps around back to box 7!)
      await sleep(1100);
      await browser.evalJs(`window.__vmlSpoken = []`);
      await browser.evalJs(`window.processScannedBarcode(${JSON.stringify(cfg.scanBox(60, 2))})`);
      await sleep(250);
      const esWrap = await browser.evalJs(`({
        spoken: window.__vmlSpoken.slice(),
        title: document.getElementById('scanActionTitle')?.textContent || '',
        sub: document.getElementById('lastScanDisplay')?.textContent || '',
        yellow: document.getElementById('lastScanReadoutContainer')?.classList.contains('alert-yellow')
      })`);
      assert.deepEqual(esWrap.spoken, ['This box is already scanned.', 'Next, box 7.']);
      assert.equal(esWrap.title, 'Box 60 is already scanned');
      assert.equal(esWrap.sub, 'Nothing counted twice · Next: box 7');
      assert.equal(esWrap.yellow, true);

      // A.4 Get Report with >3 unscanned [7, 12, 40, 51] -> keeps 3 original phrases + 4th sentence
      await browser.evalJs(`window.__vmlSpoken = []`);
      await browser.clickDomBtn('#mainShiftActionBtn');
      await sleep(300);
      const gr4 = await browser.evalJs(`window.__vmlSpoken.slice()`);
      assert.equal(gr4.length, 4);
      assert.equal(gr4[3], '4 boxes left. First, box 7.');
      const closeGr4 = await browser.clickDomBtn('#confCancelBtn');
      assert.equal(closeGr4.clicked, true, `confCancelBtn click failed: ${JSON.stringify(closeGr4)}`);
      assert.equal(await waitFor(() => browser.evalJs(`!document.getElementById('endShiftConfirmModal')?.open`), 3000, 80), true, 'endShiftConfirmModal stayed open after close click');

      // Mark box 7 scanned -> [12, 40, 51] = 3 left -> A.2 ("3 boxes left: box 12, box 40, box 51.") + A.4
      await sleep(1100);
      await browser.evalJs(`window.__vmlSpoken = []`);
      await browser.evalJs(`window.processScannedBarcode(${JSON.stringify(cfg.scanBox(7, 6))})`);
      await sleep(250);
      const afterB7 = await browser.evalJs(`({
        sub: document.getElementById('lastScanDisplay')?.textContent || '',
        title: document.getElementById('scanActionTitle')?.textContent || '',
        openDlgs: Array.from(document.querySelectorAll('dialog[open]')).map(d => d.id),
        b7: window.state.slots.find(s => s.boxNumber === 7),
        spoken: window.__vmlSpoken.slice()
      })`);
      assert.equal(afterB7.sub, '3 left · Next: box 12', `afterB7 debug: ${JSON.stringify(afterB7)}`);

      // Re-scan already-scanned box 60 while 3 left -> Next, box 12
      await sleep(1100);
      await browser.evalJs(`window.__vmlSpoken = []`);
      await browser.evalJs(`window.processScannedBarcode(${JSON.stringify(cfg.scanBox(60, 2))})`);
      await sleep(220);
      assert.deepEqual(await browser.evalJs(`window.__vmlSpoken.slice()`), ['This box is already scanned.', 'Next, box 12.']);

      // Highest box 60 completed while [12, 40, 51] = 3 left -> exact A.2 "3 boxes left: box 12, box 40, box 51." + A.4 Get Report
      await browser.evalJs(`(() => {
        window.__vmlSpoken = [];
        window.state.slots.find(s => s.boxNumber === 60).scannedInEndShift = false;
      })()`);
      await sleep(1100);
      await browser.evalJs(`window.processScannedBarcode(${JSON.stringify(cfg.scanBox(60, 3))})`);
      await sleep(250);
      assert.deepEqual(await browser.evalJs(`window.__vmlSpoken.slice()`), ['3 boxes left: box 12, box 40, box 51.']);
      assert.equal(await browser.evalJs(`document.getElementById('scanActionTitle')?.textContent || ''`), '3 boxes left: box 12, box 40, box 51');

      await browser.evalJs(`window.__vmlSpoken = []`);
      await browser.clickDomBtn('#mainShiftActionBtn');
      await sleep(300);
      assert.equal(await browser.evalJs(`window.__vmlSpoken.slice()[3] || ''`), '3 boxes left: box 12, box 40, box 51.');
      await browser.clickDomBtn('#confCancelBtn');

      // Mark box 12 & 51 scanned -> [40] = 1 left -> A.4 (1 left) & A.2 (1 left)
      await sleep(1100);
      await browser.evalJs(`window.processScannedBarcode(${JSON.stringify(cfg.scanBox(12, 6))})`);
      await sleep(1100);
      await browser.evalJs(`window.processScannedBarcode(${JSON.stringify(cfg.scanBox(51, 6))})`);
      await sleep(220);
      assert.equal(await browser.evalJs(`document.getElementById('lastScanDisplay')?.textContent || ''`), '1 left · Next: box 40');
      await browser.evalJs(`window.__vmlSpoken = []`);
      await browser.clickDomBtn('#mainShiftActionBtn');
      await sleep(300);
      assert.equal(await browser.evalJs(`window.__vmlSpoken.slice()[3] || ''`), 'Box 40 is not scanned yet.');
      await browser.clickDomBtn('#confCancelBtn');

      // A.2 exact 1-box-left trigger when highest box (60) finishes
      await browser.evalJs(`(() => {
        window.__vmlSpoken = [];
        window.state.slots.find(s => s.boxNumber === 60).scannedInEndShift = false;
      })()`);
      await sleep(1100);
      await browser.evalJs(`window.processScannedBarcode(${JSON.stringify(cfg.scanBox(60, 4))})`);
      await sleep(250);
      assert.deepEqual(await browser.evalJs(`window.__vmlSpoken.slice()`), ['1 box left: box 40.']);
      assert.equal(await browser.evalJs(`document.getElementById('scanActionTitle')?.textContent || ''`), '1 box left: box 40');
      assert.equal(await browser.evalJs(`document.getElementById('lastScanDisplay')?.textContent || ''`), 'Box 60 done · Scan box 40 before the report');

      // Also test SC continuous scan advances cleanly on box 40 (last box! -> "All boxes scanned.")
      await sleep(1100);
      await browser.evalJs(`window.__vmlSpoken = []`);
      await browser.evalJs(`window.processScannedBarcode(${JSON.stringify(cfg.jur === 'SC' ? cfg.scanBox(40, 6, true) : cfg.scanBox(40, 6))})`);
      await sleep(250);
      const esAll = await browser.evalJs(`({
        spoken: window.__vmlSpoken.slice(),
        title: document.getElementById('scanActionTitle')?.textContent || '',
        sub: document.getElementById('lastScanDisplay')?.textContent || '',
        yellow: document.getElementById('lastScanReadoutContainer')?.classList.contains('alert-yellow')
      })`);
      assert.deepEqual(esAll.spoken, ['All boxes scanned.']);
      assert.equal(esAll.title, 'Box 40 done');
      assert.equal(esAll.sub, 'All boxes scanned');
      assert.equal(esAll.yellow, false);

      // Re-scanning box 40 again after all boxes scanned must NOT repeat "All boxes scanned."
      await sleep(1100);
      await browser.evalJs(`window.__vmlSpoken = []`);
      await browser.evalJs(`window.processScannedBarcode(${JSON.stringify(cfg.scanBox(40, 6))})`);
      await sleep(250);
      assert.deepEqual(await browser.evalJs(`window.__vmlSpoken.slice()`), ['This box is already scanned.']);
      assert.equal(await browser.evalJs(`document.getElementById('lastScanDisplay')?.textContent || ''`), 'Nothing counted twice · All boxes scanned');
      const allVols = await browser.evalJs(`window.__vmlVolumes.slice()`);
      assert.ok(allVols.length >= 1 && allVols.every(v => v === 1), `${cfg.jur}: every spoken utterance must have volume=1.0`);
    });

    await test(`[${cfg.jur}] C: Modal visibility & layout across 5 viewports x 6 windows + clickable buttons`, async () => {
      await browser.evalJs(`(async () => {
        if (window.state.shiftStatus === 'SCANNING_END_SHIFT') {
          document.getElementById('btnHeaderCancel')?.click();
        }
        window.state.shiftStatus = 'IN_PROGRESS';
        window.saveState?.(window.state);
        await window.syncPOSStateToDB?.(window.state, true);
        window.renderHeaderAndMetrics?.();
        window.renderDispenserRack?.();
        window.renderSlotsRibbon?.();
      })()`);
      const viewports = [
        [1920, 1080],
        [1440, 900],
        [1366, 768],
        [1280, 720],
        [1024, 768]
      ];
      const windows = [
        {
          id: 'activationModal',
          openFn: `document.querySelector('[title="Load a new pack"]')?.click()`,
          actionBtn: '#closeActivationBtn',
          verifyClose: true
        },
        {
          id: 'inventoryModal',
          openFn: `document.getElementById('tabUpdateInventory')?.click()`,
          actionBtn: '#closeInventoryBtn',
          verifyClose: true
        },
        {
          id: 'receiveBookModernModal',
          openFn: `window.openReceiveBookModernModal?.()`,
          actionBtn: '#rbCancelBtn',
          verifyClose: true
        },
        {
          id: 'boxAdjustModal',
          openFn: `document.querySelector('.box-card[data-box], .dispenser-card')?.click()`,
          actionBtn: '#cancelBoxAdjustBtn',
          verifyClose: true
        },
        {
          id: 'endShiftConfirmModal',
          openFn: `(() => { window.state.shiftStatus = 'SCANNING_END_SHIFT'; window.renderHeaderAndMetrics?.(); document.getElementById('mainShiftActionBtn')?.click(); })()`,
          actionBtn: '#confCancelBtn',
          afterCloseFn: `(async () => { document.getElementById('btnHeaderCancel')?.click(); window.state.shiftStatus = 'IN_PROGRESS'; window.saveState?.(window.state); await window.syncPOSStateToDB?.(window.state, true); window.renderHeaderAndMetrics?.(); window.renderDispenserRack?.(); window.renderSlotsRibbon?.(); })()`,
          verifyClose: true
        },
        {
          id: 'fixTicketPositionModal',
          openFn: `window.openFixTicketPositionModal?.(window.state.slots.find(s => s.status === 'ACTIVE'), false, { errorTitle: 'Fix Ticket Position', errorText: 'Manual position edit check' })`,
          actionBtn: '#btnCancelFixTicketPos',
          verifyClose: true
        }
      ];

      const sizesByWindow = {};
      for (const [w, h] of viewports) {
        await browser.setViewport(w, h);
        for (const win of windows) {
          await sleep(win.id === 'fixTicketPositionModal' ? 1100 : 180);
          await browser.evalJs(win.openFn);
          const didOpen = await waitFor(() => browser.evalJs(`Boolean(document.getElementById(${JSON.stringify(win.id)})?.open)`), 5000, 100);
          if (!didOpen) {
            const dbg = await browser.evalJs(`({
              openDialogs: Array.from(document.querySelectorAll('dialog[open]')).map(d => d.id),
              cardsCount: document.querySelectorAll('#dispensersGrid .box-card[data-box]').length,
              anyCardsCount: document.querySelectorAll('.box-card[data-box], .dispenser-card').length,
              shiftStatus: window.state?.shiftStatus,
              toast: window.__lastToast || '',
              activeEl: document.activeElement?.id || ''
            })`);
            assert.fail(`${cfg.jur} ${w}x${h} failed to open ${win.id}: ${JSON.stringify(dbg)}`);
          }
          await sleep(360);

          const m = await browser.evalJs(`(() => {
            const dlg = document.getElementById(${JSON.stringify(win.id)});
            const panel = (winId => {
              const d = document.getElementById(winId);
              return (d?.classList.contains('lt-modal-dialog') ? d.querySelector('.modal') : null) || d;
            })(${JSON.stringify(win.id)});
            const pr = panel.getBoundingClientRect();
            const ov = document.getElementById('lastScanModalOverlay');
            const ovOpen = Boolean(ov && ov.matches(':popover-open'));
            const or = ovOpen ? ov.getBoundingClientRect() : null;
            const overlap = Boolean(or && pr.left < or.right && pr.right > or.left && pr.top < or.bottom && pr.bottom > or.top);
            return {
              w: panel.offsetWidth || Math.round(pr.width),
              h: panel.offsetHeight || Math.round(pr.height),
              rectW: Math.round(pr.width),
              top: Math.round(pr.top),
              left: Math.round(pr.left),
              ovOpen,
              overlap,
              placement: window.__lastScanModalPlacement || null
            };
          })()`);

          if (!sizesByWindow[win.id]) sizesByWindow[win.id] = { w: m.w, h: m.h, top: m.top };
          // Same window width stays constant across desktop viewports unless constrained naturally by viewport width at 1280/1024
          if (m.w <= (w * 0.92) && sizesByWindow[win.id].w <= (w * 0.92)) {
            assert.ok(Math.abs(m.w - sizesByWindow[win.id].w) <= 6, `${cfg.jur} ${w}x${h} ${win.id} unexpected width change: ${m.w} vs ${sizesByWindow[win.id].w}`);
          }
          assert.ok(['unchanged', 'slid left', 'no room, unchanged'].includes(m.placement?.mode), `${cfg.jur} ${w}x${h} ${win.id} missing placement mode: ${JSON.stringify(m.placement)}`);
          if (m.placement.mode === 'no room, unchanged') {
            assert.equal(m.ovOpen, false, `${cfg.jur} ${w}x${h} ${win.id}: no room must hide overlay so zero buttons are covered`);
          } else {
            assert.equal(m.ovOpen, true, `${cfg.jur} ${w}x${h} ${win.id}: overlay must be open and bright`);
            assert.equal(m.overlap, false, `${cfg.jur} ${w}x${h} ${win.id}: window must not overlap #lastScanModalOverlay`);
          }

          // Live scan update while Inventory is open updates #lastScanModalOverlay without closing modal
          if (win.id === 'inventoryModal' && w === 1440 && m.ovOpen) {
            await sleep(1100);
            await browser.evalJs(`window.processScannedBarcode(${JSON.stringify(cfg.scanBox(7, 8))})`);
            await sleep(250);
            const liveOv = await browser.evalJs(`({
              dlgOpen: Boolean(document.getElementById('inventoryModal')?.open),
              title: document.getElementById('lastScanOverlayTitle')?.textContent || '',
              sub: document.getElementById('lastScanOverlayDisplay')?.textContent || '',
              micro: document.getElementById('lastScanOverlayMicro')?.textContent || '',
              tkt: window.state.lastScanData?.ticketNumber ?? null
            })`);
            assert.equal(liveOv.dlgOpen, true);
            assert.match(liveOv.micro, /^LAST SCAN · /);
            assert.match(liveOv.sub, /Box #7/i);
            assert.equal(liveOv.tkt, 8);
          }

          // Prove button inside open window is truly clickable
          const clk = await browser.clickDomBtn(win.actionBtn);
          assert.equal(clk.clicked, true, `${cfg.jur} ${w}x${h} ${win.id} button ${win.actionBtn} not clickable: ${JSON.stringify(clk)}`);
          assert.equal(await waitFor(() => browser.evalJs(`!document.getElementById(${JSON.stringify(win.id)})?.open`), 3000, 80), true, `${cfg.jur} ${w}x${h} ${win.id} button click failed to close modal`);
          if (win.afterCloseFn) await browser.evalJs(win.afterCloseFn);
        }
      }
      // Switch away to Reports / Inventory page / Settings / Settlement: #lastScanModalOverlay & slide-left must NEVER appear there
      await browser.evalJs(`document.getElementById('tabSettlement')?.click()`);
      await sleep(220);
      assert.equal(await browser.evalJs(`Boolean(document.getElementById('lastScanModalOverlay')?.matches(':popover-open'))`), false, `${cfg.jur}: Settlement must never show #lastScanModalOverlay`);
      assert.equal(await browser.evalJs(`Boolean(document.getElementById('settlementModernModal')?.dataset?.ltSlidDialog)`), false, `${cfg.jur}: Settlement must never slide left`);
      await browser.clickDomBtn('#closeSettlementModalBtn');

      await browser.evalJs(`(() => { document.getElementById('navInventory')?.click(); setTimeout(() => document.getElementById('invFixCountModal')?.showModal(), 40); })()`);
      await sleep(220);
      assert.equal(await browser.evalJs(`Boolean(document.getElementById('lastScanModalOverlay')?.matches(':popover-open'))`), false, `${cfg.jur}: Inventory page must never show #lastScanModalOverlay`);
      await browser.evalJs(`(() => { document.getElementById('invFixCountModal')?.close(); document.getElementById('navSettings')?.click(); setTimeout(() => document.getElementById('settingsAddPersonModal')?.showModal(), 40); })()`);
      await sleep(220);
      assert.equal(await browser.evalJs(`Boolean(document.getElementById('lastScanModalOverlay')?.matches(':popover-open'))`), false, `${cfg.jur}: Settings page must never show #lastScanModalOverlay`);
      await browser.evalJs(`(() => { document.getElementById('settingsAddPersonModal')?.close(); document.getElementById('navHistory')?.click(); setTimeout(() => document.getElementById('pastDaysModal')?.showModal(), 40); })()`);
      await sleep(220);
      assert.equal(await browser.evalJs(`Boolean(document.getElementById('lastScanModalOverlay')?.matches(':popover-open'))`), false, `${cfg.jur}: Reports page must never show #lastScanModalOverlay`);
      assert.equal(await browser.evalJs(`Boolean(document.getElementById('pastDaysModal')?.dataset?.ltSlidDialog)`), false, `${cfg.jur}: Reports dialogs must never slide left`);
      await browser.evalJs(`(() => { document.getElementById('pastDaysModal')?.close(); document.getElementById('navSellCounter')?.click(); })()`);
      await sleep(220);

      await browser.setViewport(1440, 900);
      await browser.evalJs(`(() => { window.state.shiftStatus = 'IN_PROGRESS'; window.renderHeaderAndMetrics?.(); window.renderDispenserRack?.(); window.renderSlotsRibbon?.(); })()`);
    });
  }

  // ==================== PART 3: REAL STORE DATA COPIES (AMIGO GA & ANISH SC) ====================
  await test('[Real Store Copies] Isolated Amigo (GA) & Anish (SC) real data copies work with voice, card & overlay', async () => {
    const amigoB = await openBrowser(`${baseUrl}/signin`, 1440, 900);
    browsers.push(amigoB);
    await signInBrowser(amigoB, 'amigocopy', realPw, 'store_amigo_copy');
    await installSpeechSpy(amigoB);

    // Amigo Box 2 = 1828-0038562 at cur=100 (150 pack). Scan 101 silently, then re-scan 101 >= 1s for duplicate check
    await amigoB.evalJs(`window.__vmlSpoken = []`);
    await amigoB.evalJs(`window.processScannedBarcode('1828-0038562-101')`);
    await sleep(250);
    assert.equal(await amigoB.evalJs(`window.__vmlSpoken.length`), 0);
    assert.match(await amigoB.evalJs(`document.querySelector('#lastScanReadoutContainer .last-scan-micro-label')?.textContent || ''`), /^LAST SCAN · /);
    assert.equal(await amigoB.evalJs(`window.state.lastScanData?.ticketNumber`), 101);

    await sleep(1100);
    await amigoB.evalJs(`window.__vmlVolumes = []`);
    await amigoB.evalJs(`window.processScannedBarcode('1828-0038562-101')`);
    await sleep(250);
    assert.deepEqual(await amigoB.evalJs(`window.__vmlSpoken.slice()`), ['This ticket is already scanned.']);
    assert.deepEqual(await amigoB.evalJs(`window.__vmlVolumes.slice()`), [1]);
    assert.equal(await amigoB.evalJs(`window.state.slots.find(s => s.boxNumber === 2).currentTicket`), 100);
    assert.equal(await amigoB.evalJs(`document.getElementById('scanActionTitle')?.textContent || ''`), 'This ticket is already scanned');
    assert.equal(await amigoB.evalJs(`document.getElementById('lastScanDisplay')?.textContent || ''`), 'Nothing counted twice');

    // Amigo End Shift on real active Box 1 & Box 2 -> scan Box 1 silently -> "Box 1 done" / "1 left · Next: box 2", then re-scan Box 1 -> "Next, box 2."
    await amigoB.clickDomBtn('#mainShiftActionBtn');
    await sleep(250);
    await amigoB.evalJs(`window.__vmlSpoken = []`);
    await amigoB.evalJs(`window.processScannedBarcode('1886-0035940-029')`);
    await sleep(250);
    assert.equal(await amigoB.evalJs(`window.__vmlSpoken.length`), 0);
    assert.equal(await amigoB.evalJs(`document.getElementById('scanActionTitle')?.textContent || ''`), 'Box 1 done');
    assert.equal(await amigoB.evalJs(`document.getElementById('lastScanDisplay')?.textContent || ''`), '1 left · Next: box 2');
    await sleep(1100);
    await amigoB.evalJs(`window.__vmlSpoken = []`);
    await amigoB.evalJs(`window.processScannedBarcode('1886-0035940-029')`);
    await sleep(250);
    assert.deepEqual(await amigoB.evalJs(`window.__vmlSpoken.slice()`), ['This box is already scanned.', 'Next, box 2.']);
    await amigoB.clickDomBtn('#btnHeaderCancel');
    await sleep(200);

    await amigoB.evalJs(`document.getElementById('tabUpdateInventory')?.click()`);
    await sleep(250);
    assert.equal(await amigoB.evalJs(`Boolean(document.getElementById('lastScanModalOverlay')?.matches(':popover-open'))`), true);
    await amigoB.clickDomBtn('#closeInventoryBtn');

    // Anish SC real copy loads cleanly, opens modal overlay cleanly, and stays SC-isolated
    const anishB = await openBrowser(`${baseUrl}/signin`, 1440, 900);
    browsers.push(anishB);
    await signInBrowser(anishB, 'anishcopy', realPw, 'store_anish_copy');
    await installSpeechSpy(anishB);
    assert.equal(await anishB.evalJs(`window.state.lotteryJurisdiction`), 'SC');
    await anishB.evalJs(`document.getElementById('tabUpdateInventory')?.click()`);
    await sleep(250);
    assert.equal(await anishB.evalJs(`Boolean(document.getElementById('lastScanModalOverlay')?.matches(':popover-open'))`), true);
    await anishB.clickDomBtn('#closeInventoryBtn');
  });

  console.log(`\nALL ${passed} VOICE / LAST SCAN / MODAL VISIBILITY TESTS PASSED.`);
} finally {
  for (const b of browsers) {
    try { b.ws?.close(); } catch (_) {}
    try { b.chrome?.kill('SIGKILL'); } catch (_) {}
    await sleep(150);
    try { fs.rmSync(b.prof, { recursive: true, force: true }); } catch (_) {}
  }
  try { srv?.kill('SIGTERM'); } catch (_) {}
  try { brevoSrv?.close(); } catch (_) {}
  await sleep(300);
  try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch (_) {}
}
