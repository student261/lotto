// Isolated test suite for SC client issues 1, 3, and 4 (GA + SC), plus regression check confirming Issue 2 (start ticket 004) was NOT changed.
// Spawns its own server on a free port with a temp DATA_DIR; real /signin; no ?bypass_login=1; never 3001/5173 or real server_data.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { SC_PENDING_PACK_SIZES, SCEL_GAMES, applyScPackCorrectionToParsedBarcode, computeScCheckDigit, parseSouthCarolinaLotteryBarcode, upsertScPackCorrection } from '../src/scel.js';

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

function makeEmptySlots(count = 65) {
  return Array.from({ length: count }, (_, i) => ({
    boxNumber: i + 1, status: 'EMPTY', gameId: null, gameName: null, price: null,
    packNumber: null, packSize: null, startTicket: 0, currentTicket: 0, ticketsSold: 0, scannedBarcodes: []
  }));
}

let passed = 0;
async function test(name, fn) {
  await fn();
  passed++;
  console.log(`PASS: ${name}`);
}

// --- Static / unit checks ---
await test('Fix D: SC_PENDING_PACK_SIZES lists all 21 null SC games and keeps them null (none invented)', async () => {
  const nullGames = SCEL_GAMES.filter(g => g.packSize === null).map(g => g.gameNumber).sort();
  const pendingKeys = Object.keys(SC_PENDING_PACK_SIZES).sort();
  assert.deepEqual(pendingKeys, nullGames);
  assert.equal(pendingKeys.length, 21);
  for (const k of pendingKeys) assert.equal(SC_PENDING_PACK_SIZES[k], null, `SC game ${k} must remain null until owner confirms`);
});

await test('Fix D: scPackCorrections applies packSize on suffix-less 1683 scan', async () => {
  const parsed = parseSouthCarolinaLotteryBarcode('1683-090501-5-029');
  assert.equal(parsed.packSize, null);
  const fakeState = { storeId: 'store_anish', scPackCorrections: {} };
  const up = upsertScPackCorrection(fakeState, {
    storeId: 'store_anish',
    jurisdiction: 'SC',
    originalIdentity: { gameNumber: '1683', packNumber: '090501', checkDigit: '5', jurisdiction: 'SC' },
    originalBarcode: '1683-090501-5-029',
    correctedDetails: { gameNumber: '1683', packNumber: '090501', checkDigit: '5', gameName: 'Magnificent Jumbo Bucks', price: 20, packSize: 30, jurisdiction: 'SC' }
  });
  assert.equal(up.saved, true);
  const patched = applyScPackCorrectionToParsedBarcode(parsed, fakeState, {
    storeId: 'store_anish', jurisdiction: 'SC', rawBarcode: '1683-090501-5-029'
  });
  assert.equal(patched.packSize, 30);
});

await test('Fix C: audio.js VoiceGuide sets lang=en-US, rate=0.95, protects error speech, clean grammar, no #/$', async () => {
  const prevWin = globalThis.window;
  const prevUtt = globalThis.SpeechSynthesisUtterance;
  const calls = [];
  let speaking = false;
  let lastUtt = null;
  globalThis.SpeechSynthesisUtterance = class {
    constructor(text) { this.text = text; this.lang = ''; this.rate = 1; this.pitch = 1; this.volume = 0.5; this.voice = null; this.onend = null; this.onerror = null; }
  };
  globalThis.window = {
    speechSynthesis: {
      get speaking() { return speaking; },
      getVoices: () => [],
      cancel: () => { calls.push({ op: 'cancel' }); speaking = false; },
      speak: (u) => { calls.push({ op: 'speak', text: u.text, lang: u.lang, rate: u.rate, volume: u.volume }); speaking = true; lastUtt = u; }
    }
  };
  try {
    const { voice } = await import('../src/audio.js?t=' + Date.now());
    // Clear voice methods check
    voice.speakEmptySlot();
    let spoken = calls.filter(c => c.op === 'speak');
    assert.equal(spoken[0].text, 'Some boxes are empty. Please check them.');
    assert.equal(spoken[0].lang, 'en-US');
    assert.equal(spoken[0].rate, 0.95);
    assert.equal(spoken[0].volume, 1.0);

    calls.length = 0;
    voice.speakEmptySlotCheck(2, 3, 1);
    spoken = calls.filter(c => c.op === 'speak');
    assert.deepEqual(spoken.map(s => s.text), [
      'You have 2 new books,',
      '3 empty boxes,',
      'and 1 box not scanned.'
    ]);
    assert.ok(spoken.every(s => s.lang === 'en-US' && s.rate === 0.95 && s.volume === 1.0));

    // Normal message must NOT cancel active error speech
    calls.length = 0;
    voice.speakError('Wrong book for this box.');
    assert.equal(speaking, true);
    const cancelsAfterErr = calls.filter(c => c.op === 'cancel').length;
    voice.speak('Inventory updated');
    assert.equal(calls.filter(c => c.op === 'cancel').length, cancelsAfterErr, 'Normal message must not cancel active error speech');
    assert.equal(calls.filter(c => c.op === 'speak').length, 1, 'Normal message must be suppressed while error speech plays');

    // Error speech CAN cancel active error speech
    voice.speakError('This book is already sold out.');
    assert.equal(calls.filter(c => c.op === 'cancel').length, cancelsAfterErr + 1, 'New error speech should interrupt previous error speech');
    lastUtt?.onend?.();
    assert.equal(voice.isSpeakingError, false);

    // Strip # and $ if accidentally passed
    calls.length = 0;
    voice.speak('Check box #33 for $10');
    assert.equal(calls.filter(c => c.op === 'speak')[0].text, 'Check box 33 for 10');
  } finally {
    globalThis.window = prevWin;
    globalThis.SpeechSynthesisUtterance = prevUtt;
  }
});

// --- Live isolated Chrome CDP E2E (SC + GA) ---
assert.ok(fs.existsSync(CHROME), 'Chrome executable required for E2E checks');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lotto-sc-issues-'));
const scProf = fs.mkdtempSync(path.join(os.tmpdir(), 'lotto-sc-iss-sc-'));
const gaProf = fs.mkdtempSync(path.join(os.tmpdir(), 'lotto-sc-iss-ga-'));
const admPw = 'adm_' + crypto.randomBytes(6).toString('hex');
const scPw = 'sc_' + crypto.randomBytes(6).toString('hex');
const gaPw = 'ga_' + crypto.randomBytes(6).toString('hex');

fs.writeFileSync(path.join(dataDir, 'admin_state.json'), JSON.stringify({
  admins: [{ id: 'a1', username: 'admin', password_hash: makeTestHash(admPw), full_name: 'Admin', email: 'a@t.invalid', role: 'SUPER_ADMIN', is_active: 1 }],
  stores: [
    { storeId: 'store_anish', storeName: 'SC ISSUE TEST', ownerUsername: 'anish', totalBoxes: 65, authorizationStatus: 'APPROVED', operationalStatus: 'ACTIVE', subscriptionStatus: 'ACTIVE', documentStatus: 'APPROVED', retailerAuthStatus: 'VALID', softwareAccessStatus: 'ACTIVE', lotteryJurisdiction: 'SC', lotteryState: 'SC' },
    { storeId: 'store_amigo', storeName: 'GA ISSUE TEST', ownerUsername: 'amigo', totalBoxes: 65, authorizationStatus: 'APPROVED', operationalStatus: 'ACTIVE', subscriptionStatus: 'ACTIVE', documentStatus: 'APPROVED', retailerAuthStatus: 'VALID', softwareAccessStatus: 'ACTIVE', lotteryJurisdiction: 'GA', lotteryState: 'GA' }
  ],
  storeUsers: [
    { id: 'u1', storeId: 'store_anish', username: 'anish', email: 'sc@t.invalid', normalizedEmail: 'sc@t.invalid', passwordHash: makeTestHash(scPw), fullName: 'SC Owner', role: 'STORE_OWNER', accountStatus: 'APPROVED', isActive: true },
    { id: 'u2', storeId: 'store_amigo', username: 'amigo', email: 'ga@t.invalid', normalizedEmail: 'ga@t.invalid', passwordHash: makeTestHash(gaPw), fullName: 'GA Owner', role: 'STORE_OWNER', accountStatus: 'APPROVED', isActive: true }
  ],
  storeSessions: [], catalog: [], ticketRequests: [], approvedTickets: [], allocations: [], applications: [], feedback: [], auditLogs: []
}, null, 2));

const port = await getFreePort();
const baseUrl = `http://127.0.0.1:${port}`;
const srv = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
  cwd: ROOT,
  env: { ...process.env, DATA_DIR: dataDir, PORT: String(port), HOST: '127.0.0.1', NODE_ENV: 'test', ALLOW_JSON_ONLY_STORAGE: 'true', DB_HOST: '127.0.0.1', DB_PORT: '1', DB_NAME: 'jackpotlo_test' },
  stdio: ['ignore', 'pipe', 'pipe']
});

async function openSignedInPage(prof, email, pw, expectedStore) {
  const cdp = await getFreePort();
  const chr = spawn(CHROME, [`--remote-debugging-port=${cdp}`, `--user-data-dir=${prof}`, '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--window-size=1440,900', `${baseUrl}/signin`], { stdio: 'ignore' });
  let target = null;
  for (let i = 0; i < 40; i++) {
    try { const l = await (await fetch(`http://127.0.0.1:${cdp}/json`)).json(); target = l.find(t => t.type === 'page'); if (target) break; } catch {}
    await sleep(200);
  }
  assert.ok(target, `CDP attached for ${expectedStore}`);
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise(r => { ws.onopen = r; });
  let mid = 1; const pending = new Map();
  ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m.result); pending.delete(m.id); } };
  const send = (method, params = {}) => new Promise(res => { const id = mid++; pending.set(id, res); ws.send(JSON.stringify({ id, method, params })); });
  const evalJs = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r?.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r?.result?.value;
  };
  await send('Runtime.enable');
  let signInReady = false;
  for (let i = 0; i < 100; i++) {
    signInReady = await evalJs(`Boolean(document.getElementById('signin-identifier'))`).catch(() => false);
    if (signInReady) break;
    await sleep(200);
  }
  assert.equal(signInReady, true, '/signin form mounted');
  await evalJs(`(() => {
    const sv = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    const u = document.getElementById('signin-identifier'), p = document.getElementById('signin-password');
    sv.call(u, ${JSON.stringify(email)}); u.dispatchEvent(new Event('input', { bubbles: true }));
    sv.call(p, ${JSON.stringify(pw)}); p.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('form.auth-form button[type="submit"]')?.click();
  })()`);
  let ready = false;
  for (let i = 0; i < 60; i++) {
    if (await evalJs(`Boolean(window.state && window.state.storeId === ${JSON.stringify(expectedStore)} && typeof window.processScannedBarcode === 'function')`).catch(() => false)) { ready = true; break; }
    await sleep(250);
  }
  assert.ok(ready, `Signed in to ${expectedStore}`);
  await evalJs(`(() => {
    window.__speechLog = [];
    window.__toastLog = [];
    const origSpeak = window.speechSynthesis?.speak?.bind(window.speechSynthesis);
    if (window.speechSynthesis) {
      window.speechSynthesis.cancel = () => { window.__speechLog.push({ op: 'cancel' }); };
      window.speechSynthesis.speak = (u) => {
        window.__speechLog.push({ op: 'speak', text: u.text, lang: u.lang, rate: u.rate });
        setTimeout(() => u.onend?.(), 10);
      };
    }
    const obs = new MutationObserver(() => {
      document.querySelectorAll('#toastContainer .toast, .toast-message, .toast').forEach(el => {
        const t = el.innerText?.replace(/\\s+/g, ' ').trim();
        if (t && !window.__toastLog.includes(t)) window.__toastLog.push(t);
      });
    });
    obs.observe(document.body, { childList: true, subtree: true });
  })()`);
  return { chr, ws, evalJs };
}

let sc, ga;
try {
  for (let i = 0; i < 60; i++) { try { if ((await fetch(`${baseUrl}/api/health`)).ok) break; } catch {} await sleep(150); }

  // ==================== SC STORE E2E ====================
  sc = await openSignedInPage(scProf, 'sc@t.invalid', scPw, 'store_anish');

  await test('SC Issue 2 unchanged: Receive Book scanning 004 still saves position 004', async () => {
    const res = await sc.evalJs(`(() => {
      document.getElementById('navInventoryBtn')?.click();
      document.getElementById('invBtnReceiveBook')?.click();
      const inp = document.getElementById('rbCodeInput');
      inp.value = '1703-048373-9-004 (025)';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      document.getElementById('rbReadBtn')?.click();
      const pos = document.getElementById('rbPosInput')?.value;
      document.getElementById('rbSaveBtn')?.click();
      const item = window.state.inStockInventory.find(p => String(p.packNumber) === '048373');
      return { pos, savedPos: item?.position, barcodePrefix: item?.barcodePrefix };
    })()`);
    assert.equal(res.pos, '004');
    assert.equal(res.savedPos, '004');
  });

  await test('SC Fix B: stocked pack with blank barcodePrefix and gameId=sc1703 is found and opens #setBoxModal', async () => {
    await sc.evalJs(`(() => {
      document.getElementById('viewInventory').style.display = 'none';
      document.getElementById('viewSellCounter').style.display = '';
      window.state.shiftStatus = 'IN_PROGRESS';
      window.state.inventory = [];
      const it = window.state.inStockInventory.find(p => String(p.packNumber) === '048373');
      it.barcodePrefix = '';
      it.gameId = 'sc1703';
      window.__toastLog = [];
    })()`);
    await sc.evalJs(`window.processScannedBarcode('1703-048373-9-004 (025)')`);
    await sleep(200);
    const out = await sc.evalJs(`({
      found: Boolean(window.findInStockPack({ isValid: true, jurisdiction: 'SC', gameNumber: '1703', packNumber: '048373', basePackNumber: '048373', checkDigit: '9' }, '1703-048373-9-004 (025)')),
      setBoxOpen: Boolean(document.getElementById('setBoxModal')?.open),
      setTicketOpen: Boolean(document.getElementById('setTicketDetailsModal')?.open)
    })`);
    assert.equal(out.found, true);
    assert.equal(out.setBoxOpen, true);
    assert.equal(out.setTicketOpen, false);
  });

  await test('SC Fix B: duplicate scan within 1s shows toast "Same scan, ignored"', async () => {
    await sc.evalJs(`(() => {
      if (document.getElementById('setBoxModal')?.open) document.getElementById('closeSetBoxModalBtn')?.click();
      window.__toastLog = [];
    })()`);
    await sleep(1100);
    await sc.evalJs(`(() => {
      window.processScannedBarcode('1703-048373-9-004 (025)');
      window.processScannedBarcode('1703-048373-9-004 (025)');
    })()`);
    await sleep(150);
    const toasts = await sc.evalJs(`window.__toastLog`);
    assert.ok(toasts.some(t => t.includes('Same scan, ignored')), `Expected "Same scan, ignored" toast, got ${JSON.stringify(toasts)}`);
  });

  await test('SC Fix D + B: 1683 suffix-less at End Shift shows exact title/hint, held-scan banner names Magnificent Jumbo Bucks popup, entering 30 saves for next 1683 pack', async () => {
    await sc.evalJs(`(() => {
      if (document.getElementById('setBoxModal')?.open) document.getElementById('closeSetBoxModalBtn')?.click();
      window.state.shiftStatus = 'SCANNING_END_SHIFT';
      window.state.customGames = [];
      window.__toastLog = [];
      window.__speechLog = [];
    })()`);
    await sleep(1100);
    await sc.evalJs(`window.processScannedBarcode('1683-090501-5-029')`);
    await sleep(200);
    const modal = await sc.evalJs(`({
      open: Boolean(document.getElementById('setTicketDetailsModal')?.open),
      eyebrow: document.getElementById('setTicketStepEyebrow')?.textContent?.trim(),
      hint: document.getElementById('setTicketPackHint')?.textContent?.trim(),
      tix: document.getElementById('setBoxPackTicketsInput')?.value,
      val: document.getElementById('setBoxPackValueInput')?.value
    })`);
    assert.equal(modal.open, true);
    assert.equal(modal.eyebrow, 'END SHIFT · ENTER PACK SIZE');
    assert.equal(modal.hint, 'Check the number of tickets on the back of the book');
    assert.equal(modal.tix, '');
    assert.equal(modal.val, '');

    // Queue 2 scans while #1683 popup is open -> banner names popup
    await sc.evalJs(`window.processScannedBarcode('1703-048373-9-004 (025)')`);
    await sleep(50);
    await sc.evalJs(`window.processScannedBarcode('1685-210001-0-000')`);
    await sleep(150);
    const banner = await sc.evalJs(`document.getElementById('heldScanWaitingBanner')?.textContent?.trim()`);
    assert.equal(banner, '⏳ 2 scans waiting: finish the Magnificent Jumbo Bucks popup first');

    // Enter pack size 30 and save -> next suffix-less 1683 pack fills 30 automatically!
    await sc.evalJs(`(() => {
      const tix = document.getElementById('setBoxPackTicketsInput');
      tix.value = '30';
      tix.dispatchEvent(new Event('input', { bubbles: true }));
      document.getElementById('btnTicketDetailsNext')?.click();
    })()`);
    await sleep(300);
    const savedCg = await sc.evalJs(`window.state.customGames.find(g => g.gameNumber === '1683' && g.jurisdiction === 'SC')`);
    assert.equal(savedCg?.packSize, 30);

    // Drain the 2 previously held scans (048373 and 1685) cleanly, then scan a BRAND-NEW suffix-less 1683 pack
    for (let i = 0; i < 6; i++) {
      const hasOpen = await sc.evalJs(`(() => {
        const open = Array.from(document.querySelectorAll('dialog[open]'));
        open.forEach(d => d.close());
        return open.length > 0 || Boolean(document.getElementById('heldScanWaitingBanner'));
      })()`);
      if (!hasOpen) break;
      await sleep(150);
    }
    await sleep(1100);
    await sc.evalJs(`window.processScannedBarcode('1683-090509-1-000')`);
    await sleep(200);
    const nextRes = await sc.evalJs(`({
      setBoxOpen: Boolean(document.getElementById('setBoxModal')?.open),
      setTicketOpen: Boolean(document.getElementById('setTicketDetailsModal')?.open),
      packSizeMeta: document.getElementById('btnSetBoxFullBookMeta')?.textContent || '',
      datasetPack: document.getElementById('setBoxModal')?.dataset?.packSize || ''
    })`);
    assert.equal(nextRes.setTicketOpen, false, 'Second suffix-less 1683 pack must NOT re-prompt for pack size');
    assert.equal(nextRes.setBoxOpen, true, 'Second suffix-less 1683 pack must go straight to #setBoxModal with saved packSize 30');
    assert.ok(nextRes.packSizeMeta.includes('30 tickets') && nextRes.packSizeMeta.includes('$600'), `Expected 30 tickets · $600 in #setBoxModal, got ${nextRes.packSizeMeta} (dataset=${nextRes.datasetPack})`);
  });

  await test('SC Fix B: non-decision dialog does not block held scans from draining & End Shift needsActivation warning visible', async () => {
    await sc.evalJs(`(() => {
      document.querySelectorAll('dialog[open]').forEach(d => d.close());
      // Stage pack 048373 into Box 33 during End Shift -> needsActivation badge + Get Report blocked with warning
      const s33 = window.state.slots.find(s => s.boxNumber === 33);
      Object.assign(s33, { status: 'ACTIVE', packNumber: '048373', basePackNumber: '048373', barcodePrefix: '1703', gameName: 'Mighty Jumbo Bucks', price: 10, packSize: 30, startTicket: 4, currentTicket: 4, needsActivation: true, scannedInEndShift: false, jurisdiction: 'SC' });
      window.renderDispenserRack?.();
      window.__speechLog = []; window.__toastLog = [];
    })()`);
    const badgeTxt = await sc.evalJs(`document.querySelector('.box-card[data-box="33"]')?.innerText || ''`);
    assert.ok(badgeTxt.includes('NEEDS ACTIVATION'), `Expected NEEDS ACTIVATION badge on Box 33, got ${badgeTxt}`);
    await sc.evalJs(`document.getElementById('mainShiftActionBtn')?.click()`);
    await sleep(150);
    const blocked = await sc.evalJs(`({
      shiftStatus: window.state.shiftStatus,
      btnDisabled: Boolean(document.getElementById('mainShiftActionBtn')?.disabled),
      lastToast: window.__lastToast || '',
      toasts: window.__toastLog,
      domToasts: Array.from(document.querySelectorAll('.toast')).map(e => e.textContent),
      panelText: document.getElementById('lastScanDisplay')?.textContent || '',
      speech: window.__speechLog.filter(s => s.op === 'speak').map(s => s.text)
    })`);
    assert.ok(/needs activation/i.test(blocked.lastToast), `Expected activation block toast in window.__lastToast (End Shift routes showToast to Get Report panel), got ${JSON.stringify(blocked)}`);
    assert.ok(blocked.speech.includes('Some boxes need activation before closing the shift.'));

    // Non-decision dialog (mysqlStatusModal) must NOT block held scans from draining
    await sc.evalJs(`(() => {
      const s33 = window.state.slots.find(s => s.boxNumber === 33);
      s33.needsActivation = false; s33.scannedInEndShift = false;
      const b10 = window.state.slots.find(s => s.boxNumber === 10);
      Object.assign(b10, { status: 'ACTIVE', gameId: 'sc1705', gameName: 'Light Up the Season', barcodePrefix: '1705', price: 2, packSize: 150, packNumber: '002921', basePackNumber: '002921', checkDigit: '5', packCombined: '002921-5', scCheckDigitVerified: true, startTicket: 0, currentTicket: 0, scannedInEndShift: false, needsActivation: false, jurisdiction: 'SC', scannedBarcodes: [] });
      document.getElementById('setBoxModal')?.showModal();
      window.processScannedBarcode('1705-002921-5-010');
    })()`);
    await sleep(100);
    await sc.evalJs(`(() => {
      document.getElementById('setBoxModal')?.close();
      document.getElementById('mysqlStatusModal')?.showModal();
    })()`);
    await sleep(250);
    const drained = await sc.evalJs(`({
      box10Scanned: window.state.slots.find(s => s.boxNumber === 10)?.scannedInEndShift,
      bannerGone: !document.getElementById('heldScanWaitingBanner')
    })`);
    assert.equal(drained.box10Scanned, true, 'Held scan must drain even while non-decision mysqlStatusModal is open');
    assert.equal(drained.bannerGone, true);
    await sc.evalJs(`document.getElementById('mysqlStatusModal')?.close()`);
  });

  await test('SC Fix C: End Shift second scan, sold-out, wrong book, and unmatched ticket speak exact clear sentences without #/$/barcodes', async () => {
    const chk149582 = computeScCheckDigit('149582');
    const chk002999 = computeScCheckDigit('002999');
    const allSpoken = [];

    // 1. Second scan of Box 10 (already scanned at #010)
    await sc.evalJs(`(() => { window.__speechLog = []; window.__toastLog = []; })()`);
    await sleep(1100);
    await sc.evalJs(`window.processScannedBarcode('1705-002921-5-010')`);
    await sleep(150);
    let sp = await sc.evalJs(`window.__speechLog.filter(s => s.op === 'speak')`);
    assert.equal(sp[0]?.text, 'This box is already scanned.');
    assert.equal(sp[0]?.lang, 'en-US');
    assert.ok(Math.abs(sp[0]?.rate - 0.95) < 1e-6, `Expected rate ~0.95 (float32), got ${sp[0]?.rate}`);
    allSpoken.push(...sp.map(s => s.text));

    // 2. Sold-out pack scanned during End Shift
    await sc.evalJs(`(() => {
      window.state.soldOutThisShift = [{ boxNumber: 7, packNumber: '149582', basePackNumber: '149582', checkDigit: ${JSON.stringify(chk149582)}, barcodePrefix: '1689', gameName: 'Cash Money', price: 10, packSize: 30, startTicket: 0, closeTicket: 30, ticketsSold: 30, isSoldOut: true, jurisdiction: 'SC' }];
      window.__speechLog = [];
    })()`);
    await sleep(1100);
    await sc.evalJs(`window.processScannedBarcode(${JSON.stringify(`1689-149582-${chk149582}-005`)})`);
    await sleep(150);
    sp = await sc.evalJs(`window.__speechLog.filter(s => s.op === 'speak')`);
    assert.equal(sp[0]?.text, 'This book is already sold out.');
    assert.equal(sp[0]?.lang, 'en-US');
    allSpoken.push(...sp.map(s => s.text));
    // Owner Rule 1 (2026-12-22): sold-out scan now opens #updateSoldOutTicketModal recovery popup; dismiss it before next scan.
    await sc.evalJs(`(() => { document.getElementById('updateSoldOutTicketModal')?.close?.(); })()`);

    // 3. Wrong book for Box 10 (barcode recorded on Box 10 belongs to a different pack)
    const wrongBarcode = `1705-002999-${chk002999}-010`;
    await sc.evalJs(`(() => {
      window.state.slots.find(s => s.boxNumber === 10).scannedBarcodes = [{ barcode: ${JSON.stringify(wrongBarcode)} }];
      window.__speechLog = [];
    })()`);
    await sleep(1100);
    await sc.evalJs(`window.processScannedBarcode(${JSON.stringify(wrongBarcode)})`);
    await sleep(150);
    sp = await sc.evalJs(`window.__speechLog.filter(s => s.op === 'speak')`);
    assert.equal(sp[0]?.text, 'Wrong book for this box.');
    assert.equal(sp[0]?.lang, 'en-US');
    allSpoken.push(...sp.map(s => s.text));

    // 4. Non-ticket 12-digit retail barcode at End Shift (Owner Rule 3, 2026-12-22)
    await sc.evalJs(`(() => { window.__speechLog = []; })()`);
    await sleep(1100);
    await sc.evalJs(`window.processScannedBarcode('012345678905')`);
    await sleep(150);
    sp = await sc.evalJs(`window.__speechLog.filter(s => s.op === 'speak')`);
    assert.equal(sp[0]?.text, 'This is not the ticket barcode. Scan the barcode at the bottom of the ticket.');
    assert.equal(sp[0]?.lang, 'en-US');
    allSpoken.push(...sp.map(s => s.text));

    // Verify no # or $ or barcode strings in any spoken sentence
    for (const txt of allSpoken) {
      assert.equal(/[#\$]|\d{4}-\d{6}|\d{10,}/.test(txt), false, `Spoken text must not contain #, $, or barcodes: ${txt}`);
    }
  });

  await test('SC Receive Book inline: receive 3 books incl. new uncatalogued game #1799 with no stacked popup, all 3 saved and #1799 remembered', async () => {
    const books = [
      { code: '1799-001111-0-000 (059)', pack: '001111', isNew: true, name: 'SC Inline Test $5', price: '5' },
      { code: '1685-002222-0-000 (299)', pack: '002222', isNew: false },
      { code: '1712-003333-0-000 (059)', pack: '003333', isNew: false }
    ];
    for (const bk of books) {
      await sc.evalJs(`window.openReceiveBookModernModal(${JSON.stringify(bk.code)})`);
      await sleep(150);
      const mid = await sc.evalJs(`({
        rbOpen: Boolean(document.getElementById('receiveBookModernModal')?.open),
        stdOpen: Boolean(document.getElementById('setTicketDetailsModal')?.open),
        gid: document.getElementById('rbGidInput')?.value || '',
        pack: document.getElementById('rbPackInput')?.value || '',
        infoVis: getComputedStyle(document.getElementById('rbMsgInfo') || document.body).display
      })`);
      assert.equal(mid.rbOpen, true, `Receive Book modal must stay open for ${bk.code}`);
      assert.equal(mid.stdOpen, false, `Must NOT stack #setTicketDetailsModal over Receive Book for ${bk.code}`);
      assert.equal(mid.pack, bk.pack, `6-digit pack must fill inline for ${bk.code}`);
      if (bk.isNew) {
        assert.notEqual(mid.infoVis, 'none', 'Inline new-game prompt must be shown inside Receive Book');
        await sc.evalJs(`(() => {
          const n = document.getElementById('rbNameInput');
          n.value = ${JSON.stringify(bk.name)};
          n.dispatchEvent(new Event('input', { bubbles: true }));
          document.querySelector('#rbPricesGroup button[data-price="${bk.price}"]')?.click();
        })()`);
        await sleep(100);
      }
      const btnDisabled = await sc.evalJs(`Boolean(document.getElementById('rbSaveBtn')?.disabled)`);
      assert.equal(btnDisabled, false, `Save button must be enabled for ${bk.code}`);
      await sc.evalJs(`document.getElementById('rbSaveBtn')?.click()`);
      await sleep(150);
    }
    const saved = await sc.evalJs(`({
      hasAll3: ['001111', '002222', '003333'].every(pk => (window.state.inStockInventory || []).some(p => String(p.packNumber) === pk)),
      cg1799: (window.state.customGames || []).find(g => g && g.gameNumber === '1799' && g.jurisdiction === 'SC') || null
    })`);
    assert.equal(saved.hasAll3, true, `All 3 SC books must be saved in inStockInventory: ${JSON.stringify(saved)}`);
    assert.ok(saved.cg1799 && saved.cg1799.price === 5, `Uncatalogued SC game #1799 must be saved to customGames for next scan: ${JSON.stringify(saved.cg1799)}`);
  });

  // ==================== GA STORE E2E ====================
  ga = await openSignedInPage(gaProf, 'ga@t.invalid', gaPw, 'store_amigo');

  await test('GA Issue 2 unchanged: Receive Book scanning 004 still saves position 004', async () => {
    const res = await ga.evalJs(`(() => {
      document.getElementById('navInventoryBtn')?.click();
      document.getElementById('invBtnReceiveBook')?.click();
      const inp = document.getElementById('rbCodeInput');
      inp.value = '14170100011004';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      document.getElementById('rbReadBtn')?.click();
      const pos = document.getElementById('rbPosInput')?.value;
      document.getElementById('rbSaveBtn')?.click();
      const item = window.state.inStockInventory.find(p => String(p.packNumber) === '0100011');
      return { pos, savedPos: item?.position };
    })()`);
    assert.equal(res.pos, '004');
    assert.equal(res.savedPos, '004');
  });

  await test('GA Fix B: stocked pack with blank barcodePrefix and gameId=g1417 is found and opens #setBoxModal', async () => {
    await ga.evalJs(`(() => {
      document.getElementById('viewInventory').style.display = 'none';
      document.getElementById('viewSellCounter').style.display = '';
      window.state.shiftStatus = 'IN_PROGRESS';
      window.state.inventory = [];
      const it = window.state.inStockInventory.find(p => String(p.packNumber) === '0100011');
      it.barcodePrefix = '';
      it.gameId = 'g1417';
      window.__toastLog = [];
    })()`);
    await ga.evalJs(`window.processScannedBarcode('14170100011004')`);
    await sleep(200);
    const out = await ga.evalJs(`({
      found: Boolean(window.findInStockPack({ isValid: true, jurisdiction: 'GA', gameNumber: '1417', packNumber: '0100011' }, '14170100011004')),
      setBoxOpen: Boolean(document.getElementById('setBoxModal')?.open),
      setTicketOpen: Boolean(document.getElementById('setTicketDetailsModal')?.open)
    })`);
    assert.equal(out.found, true);
    assert.equal(out.setBoxOpen, true);
    assert.equal(out.setTicketOpen, false);
  });

  await test('GA Fix C: second scan of already-scanned box at End Shift speaks "This box is already scanned." and 1s dup shows toast', async () => {
    await ga.evalJs(`(() => {
      if (document.getElementById('setBoxModal')?.open) document.getElementById('closeSetBoxModalBtn')?.click();
      window.state.shiftStatus = 'SCANNING_END_SHIFT';
      const b1 = window.state.slots.find(s => s.boxNumber === 1);
      Object.assign(b1, { status: 'ACTIVE', gameId: 'g1417', gameName: '5X Money', barcodePrefix: '1417', price: 1, packSize: 300, packNumber: '0200011', basePackNumber: '0200011', startTicket: 0, currentTicket: 0, scannedInEndShift: false, needsActivation: false, jurisdiction: 'GA', scannedBarcodes: [] });
      window.__speechLog = []; window.__toastLog = [];
    })()`);
    await sleep(1100);
    await ga.evalJs(`window.processScannedBarcode('14170200011010')`);
    await sleep(150);
    // Immediate dup within 1s (End Shift routes showToast to Get Report panel + window.__lastToast)
    await ga.evalJs(`window.__lastToast = ''; window.processScannedBarcode('14170200011010')`);
    await sleep(100);
    const dupToast = await ga.evalJs(`({ lastToast: window.__lastToast || '', domToasts: window.__toastLog })`);
    assert.ok(dupToast.lastToast.includes('Same scan, ignored') || dupToast.domToasts.some(t => t.includes('Same scan, ignored')), `Expected "Same scan, ignored", got ${JSON.stringify(dupToast)}`);

    // Second scan after 1s -> voice "This box is already scanned."
    await ga.evalJs(`window.__speechLog = [];`);
    await sleep(1100);
    await ga.evalJs(`window.processScannedBarcode('14170200011010')`);
    await sleep(150);
    const sp = await ga.evalJs(`window.__speechLog.filter(s => s.op === 'speak')`);
    assert.equal(sp[0]?.text, 'This box is already scanned.');
    assert.equal(sp[0]?.lang, 'en-US');
    assert.ok(Math.abs(sp[0]?.rate - 0.95) < 1e-6, `Expected rate ~0.95 (float32), got ${sp[0]?.rate}`);
    assert.equal(/[#\$]|\d{10}/.test(sp[0]?.text || ''), false);
  });

  console.log(`\nALL ${passed} SC/GA CLIENT ISSUES TESTS PASSED.`);
} finally {
  try { sc?.ws?.close(); } catch {}
  try { sc?.chr?.kill(); } catch {}
  try { ga?.ws?.close(); } catch {}
  try { ga?.chr?.kill(); } catch {}
  try { srv.kill('SIGTERM'); } catch {}
  await sleep(500);
  for (const d of [dataDir, scProf, gaProf]) { try { fs.rmSync(d, { recursive: true, force: true }); } catch {} }
}
