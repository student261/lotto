// Isolated tests for sync-conflict activation bug & re-scan after box emptied (GA + SC).
// Own server on free port, temp DATA_DIR, real /signin; never 3001/5173 or real server_data.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { reconcileConflictingStates } from '../src/data.js';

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

function makeSlots(count = 65) {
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

// ==================== UNIT TESTS (GA + SC) ====================
for (const cfg of [
  { label: 'GA', jur: 'GA', box: 33, gameId: 'g1417', prefix: '1417', name: '5X Money', pack: '0100011', base: '010001', chk: '1', price: 1, packSize: 300 },
  { label: 'SC', jur: 'SC', box: 33, gameId: 'sc1703', prefix: '1703', name: 'Mighty Jumbo Bucks', pack: '048373', base: '048373', chk: '9', price: 10, packSize: 30 }
]) {
  await test(`${cfg.label}: newly activated book (0 sold) with activatedAtIso stays ACTIVE when server box is EMPTY`, async () => {
    const srvSlots = makeSlots();
    const locSlots = makeSlots();
    const nowIso = new Date().toISOString();
    locSlots[cfg.box - 1] = {
      boxNumber: cfg.box, status: 'ACTIVE', jurisdiction: cfg.jur,
      gameId: cfg.gameId, barcodePrefix: cfg.prefix, gameName: cfg.name,
      packNumber: cfg.pack, basePackNumber: cfg.base, checkDigit: cfg.chk,
      price: cfg.price, packSize: cfg.packSize,
      startTicket: 0, currentTicket: 0, ticketsSold: 0,
      activatedAt: '02:31 PM', activatedAtIso: nowIso
    };
    const merged = reconcileConflictingStates(
      { storeId: `s_${cfg.label}`, lotteryJurisdiction: cfg.jur, serverRevision: 1, pendingServerSync: true, slots: locSlots, inStockInventory: [], soldOutThisShift: [], partialTakeOuts: [] },
      { storeId: `s_${cfg.label}`, lotteryJurisdiction: cfg.jur, serverRevision: 4, lastSavedAt: new Date(Date.now() - 5000).toISOString(), slots: srvSlots, inStockInventory: [], soldOutThisShift: [], partialTakeOuts: [] }
    );
    const b33 = merged.slots.find(s => s.boxNumber === cfg.box);
    assert.equal(b33?.status, 'ACTIVE');
    assert.equal(b33?.packNumber, cfg.pack);
    assert.equal(merged.inStockInventory.some(p => p.packNumber === cfg.pack), false, 'Pack must NOT move back to In-Stock');
  });

  await test(`${cfg.label}: server Sold Out wins over local ACTIVE box without duplicate or returning to In-Stock`, async () => {
    const srvSlots = makeSlots();
    const locSlots = makeSlots();
    locSlots[cfg.box - 1] = {
      boxNumber: cfg.box, status: 'ACTIVE', jurisdiction: cfg.jur,
      gameId: cfg.gameId, barcodePrefix: cfg.prefix, gameName: cfg.name,
      packNumber: cfg.pack, basePackNumber: cfg.base, checkDigit: cfg.chk,
      price: cfg.price, packSize: cfg.packSize,
      startTicket: 0, currentTicket: 0, ticketsSold: 0,
      activatedAt: '02:31 PM', activatedAtIso: new Date().toISOString()
    };
    const soldOutRec = {
      boxNumber: cfg.box, status: 'SOLD_OUT', isSoldOut: true, jurisdiction: cfg.jur,
      gameId: cfg.gameId, barcodePrefix: cfg.prefix, gameName: cfg.name,
      packNumber: cfg.pack, basePackNumber: cfg.base, checkDigit: cfg.chk,
      price: cfg.price, packSize: cfg.packSize, startTicket: 0, closeTicket: cfg.packSize, ticketsSold: cfg.packSize
    };
    const merged = reconcileConflictingStates(
      { storeId: `s_${cfg.label}`, lotteryJurisdiction: cfg.jur, serverRevision: 1, pendingServerSync: true, slots: locSlots, inStockInventory: [], soldOutThisShift: [], partialTakeOuts: [] },
      { storeId: `s_${cfg.label}`, lotteryJurisdiction: cfg.jur, serverRevision: 5, lastSavedAt: new Date().toISOString(), slots: srvSlots, inStockInventory: [], soldOutThisShift: [soldOutRec], partialTakeOuts: [] }
    );
    const b33 = merged.slots.find(s => s.boxNumber === cfg.box);
    assert.equal(b33?.status, 'EMPTY');
    assert.equal(merged.soldOutThisShift.filter(so => so.packNumber === cfg.pack).length, 1);
    assert.equal(merged.inStockInventory.some(p => p.packNumber === cfg.pack), false);
    assert.ok((merged.auditTrail || []).some(a => a.action === 'SYNC_CONFLICT' && a.packNumber === cfg.pack && a.localVersion));
  });

  await test(`${cfg.label}: old time-only activatedAt respects Rule 3 (kept iff pendingServerSync + server empty + not elsewhere; otherwise SYNC_CONFLICT logged & leftover links cleaned)`, async () => {
    const srvSlots = makeSlots();
    const locSlots = makeSlots();
    locSlots[cfg.box - 1] = {
      boxNumber: cfg.box, status: 'ACTIVE', jurisdiction: cfg.jur,
      gameId: cfg.gameId, barcodePrefix: cfg.prefix, gameName: cfg.name,
      packNumber: cfg.pack, basePackNumber: cfg.base, checkDigit: cfg.chk,
      price: cfg.price, packSize: cfg.packSize,
      startTicket: 0, currentTicket: 0, ticketsSold: 0,
      needsActivation: true,
      activatedAt: '02:31 PM' // time-only, no activatedAtIso!
    };

    // Case A: pendingServerSync = true & server box EMPTY & pack not elsewhere -> KEEP local box
    const kept = reconcileConflictingStates(
      { storeId: `s_${cfg.label}`, lotteryJurisdiction: cfg.jur, serverRevision: 1, pendingServerSync: true, slots: locSlots, inStockInventory: [], soldOutThisShift: [], partialTakeOuts: [] },
      { storeId: `s_${cfg.label}`, lotteryJurisdiction: cfg.jur, serverRevision: 3, lastSavedAt: new Date().toISOString(), slots: srvSlots, inStockInventory: [], soldOutThisShift: [], partialTakeOuts: [] }
    );
    assert.equal(kept.slots.find(s => s.boxNumber === cfg.box)?.packNumber, cfg.pack);

    // Case B: pendingServerSync = false -> keep server EMPTY, log SYNC_CONFLICT with both versions, clean leftover boxNumber/needsActivation on moved pack
    const dropped = reconcileConflictingStates(
      { storeId: `s_${cfg.label}`, lotteryJurisdiction: cfg.jur, serverRevision: 1, pendingServerSync: false, slots: locSlots, inStockInventory: [], soldOutThisShift: [], partialTakeOuts: [] },
      { storeId: `s_${cfg.label}`, lotteryJurisdiction: cfg.jur, serverRevision: 3, lastSavedAt: new Date().toISOString(), slots: srvSlots, inStockInventory: [], soldOutThisShift: [], partialTakeOuts: [] }
    );
    assert.equal(dropped.slots.find(s => s.boxNumber === cfg.box)?.status, 'EMPTY');
    const conflictLog = (dropped.auditTrail || []).find(a => a.action === 'SYNC_CONFLICT' && a.boxNumber === cfg.box);
    assert.ok(conflictLog && conflictLog.localVersion && 'serverVersion' in conflictLog, 'SYNC_CONFLICT must preserve both versions');
    const backInStock = dropped.inStockInventory.find(p => p.packNumber === cfg.pack);
    assert.ok(backInStock, 'Unused displaced pack must be preserved in inStockInventory');
    assert.equal(backInStock.boxNumber, null, 'Leftover boxNumber must be cleared');
    assert.equal(backInStock.needsActivation, false, 'Leftover needsActivation must be cleared');

    // Case C: server has same pack in partialTakeOuts -> server wins + SYNC_CONFLICT logged + NOT resurrected
    const srvPartial = reconcileConflictingStates(
      { storeId: `s_${cfg.label}`, lotteryJurisdiction: cfg.jur, serverRevision: 1, pendingServerSync: true, slots: locSlots, inStockInventory: [], soldOutThisShift: [], partialTakeOuts: [] },
      { storeId: `s_${cfg.label}`, lotteryJurisdiction: cfg.jur, serverRevision: 4, lastSavedAt: new Date().toISOString(), slots: srvSlots, inStockInventory: [], soldOutThisShift: [], partialTakeOuts: [{ boxNumber: cfg.box, packNumber: cfg.pack, barcodePrefix: cfg.prefix, jurisdiction: cfg.jur, removedAt: new Date().toISOString() }] }
    );
    assert.equal(srvPartial.slots.find(s => s.boxNumber === cfg.box)?.status, 'EMPTY');
    assert.ok((srvPartial.auditTrail || []).some(a => a.action === 'SYNC_CONFLICT' && a.packNumber === cfg.pack));

    // Case D: server has same pack in ANOTHER box (#12) -> server wins + SYNC_CONFLICT logged
    const srvMoved = makeSlots();
    srvMoved[11] = { ...locSlots[cfg.box - 1], boxNumber: 12, needsActivation: false, activatedAtIso: new Date().toISOString() };
    const moved = reconcileConflictingStates(
      { storeId: `s_${cfg.label}`, lotteryJurisdiction: cfg.jur, serverRevision: 1, pendingServerSync: true, slots: locSlots, inStockInventory: [], soldOutThisShift: [], partialTakeOuts: [] },
      { storeId: `s_${cfg.label}`, lotteryJurisdiction: cfg.jur, serverRevision: 4, lastSavedAt: new Date().toISOString(), slots: srvMoved, inStockInventory: [], soldOutThisShift: [], partialTakeOuts: [] }
    );
    assert.equal(moved.slots.find(s => s.boxNumber === cfg.box)?.status, 'EMPTY');
    assert.equal(moved.slots.find(s => s.boxNumber === 12)?.packNumber, cfg.pack);
    assert.ok((moved.auditTrail || []).some(a => a.action === 'SYNC_CONFLICT' && a.boxNumber === cfg.box));
  });
}

// ==================== CHROME CDP E2E (GA + SC RE-SCAN AFTER EMPTIED BOX) ====================
assert.ok(fs.existsSync(CHROME), 'Chrome executable required');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lotto-sync-act-'));
const gaProf = fs.mkdtempSync(path.join(os.tmpdir(), 'lotto-sync-act-ga-'));
const scProf = fs.mkdtempSync(path.join(os.tmpdir(), 'lotto-sync-act-sc-'));
const gaPw = 'ga_' + crypto.randomBytes(6).toString('hex');
const scPw = 'sc_' + crypto.randomBytes(6).toString('hex');

fs.writeFileSync(path.join(dataDir, 'admin_state.json'), JSON.stringify({
  admins: [],
  stores: [
    { storeId: 'store_amigo', storeName: 'GA SYNC TEST', ownerUsername: 'gaown', totalBoxes: 65, authorizationStatus: 'APPROVED', operationalStatus: 'ACTIVE', subscriptionStatus: 'ACTIVE', documentStatus: 'APPROVED', retailerAuthStatus: 'VALID', softwareAccessStatus: 'ACTIVE', lotteryJurisdiction: 'GA', lotteryState: 'GA' },
    { storeId: 'store_anish', storeName: 'SC SYNC TEST', ownerUsername: 'scown', totalBoxes: 65, authorizationStatus: 'APPROVED', operationalStatus: 'ACTIVE', subscriptionStatus: 'ACTIVE', documentStatus: 'APPROVED', retailerAuthStatus: 'VALID', softwareAccessStatus: 'ACTIVE', lotteryJurisdiction: 'SC', lotteryState: 'SC' }
  ],
  storeUsers: [
    { id: 'u1', storeId: 'store_amigo', username: 'gaown', email: 'ga@t.invalid', normalizedEmail: 'ga@t.invalid', passwordHash: makeTestHash(gaPw), fullName: 'GA Owner', role: 'STORE_OWNER', accountStatus: 'APPROVED', isActive: true },
    { id: 'u2', storeId: 'store_anish', username: 'scown', email: 'sc@t.invalid', normalizedEmail: 'sc@t.invalid', passwordHash: makeTestHash(scPw), fullName: 'SC Owner', role: 'STORE_OWNER', accountStatus: 'APPROVED', isActive: true }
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

async function openSignedIn(prof, email, pw, storeId) {
  const cdp = await getFreePort();
  const chr = spawn(CHROME, [`--remote-debugging-port=${cdp}`, `--user-data-dir=${prof}`, '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--window-size=1440,900', `${baseUrl}/signin`], { stdio: 'ignore' });
  let target = null;
  for (let i = 0; i < 40; i++) {
    try { const l = await (await fetch(`http://127.0.0.1:${cdp}/json`)).json(); target = l.find(t => t.type === 'page'); if (target) break; } catch {}
    await sleep(200);
  }
  assert.ok(target, `CDP attached for ${storeId}`);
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
  let booted = false;
  for (let i = 0; i < 60; i++) {
    if (await evalJs(`Boolean(window.state && window.state.storeId === ${JSON.stringify(storeId)} && typeof window.processScannedBarcode === 'function')`).catch(() => false)) { booted = true; break; }
    await sleep(250);
  }
  assert.ok(booted, `Signed into ${storeId}`);
  await evalJs(`(() => {
    window.__speechLog = [];
    if (window.speechSynthesis) {
      window.speechSynthesis.cancel = () => {};
      window.speechSynthesis.speak = (u) => { window.__speechLog.push(u.text); setTimeout(() => u.onend?.(), 10); };
    }
  })()`);
  return { chr, ws, evalJs };
}

let ga, sc;
try {
  for (let i = 0; i < 60; i++) { try { if ((await fetch(`${baseUrl}/api/health`)).ok) break; } catch {} await sleep(150); }

  ga = await openSignedIn(gaProf, 'ga@t.invalid', gaPw, 'store_amigo');
  sc = await openSignedIn(scProf, 'sc@t.invalid', scPw, 'store_anish');

  for (const c of [
    { page: ga, label: 'GA', jur: 'GA', gameId: 'g1417', prefix: '1417', name: '5X Money', pack: '0100011', base: '010001', chk: '1', price: 1, packSize: 300, barcode: '14170100011000' },
    { page: sc, label: 'SC', jur: 'SC', gameId: 'sc1703', prefix: '1703', name: 'Mighty Jumbo Bucks', pack: '048373', base: '048373', chk: '9', price: 10, packSize: 30, barcode: '1703-048373-9-000 (029)' }
  ]) {
    await test(`${c.label} E2E: Box 33 emptied after conflict -> re-scan opens Box # popup -> type 33 -> active in Box 33 & counted`, async () => {
      await c.page.evalJs(`(() => {
        window.state.shiftStatus = 'IN_PROGRESS';
        window.state.inStockInventory = [{
          id: 'stock_r_${c.label}', gameId: ${JSON.stringify(c.gameId)}, barcodePrefix: ${JSON.stringify(c.prefix)},
          gameName: ${JSON.stringify(c.name)}, packNumber: ${JSON.stringify(c.pack)}, basePackNumber: ${JSON.stringify(c.base)},
          checkDigit: ${JSON.stringify(c.chk)}, jurisdiction: ${JSON.stringify(c.jur)},
          price: ${c.price}, packSize: '${c.packSize} tickets', packSizeNum: ${c.packSize},
          status: 'IN_STOCK', position: '000', boxNumber: null, needsActivation: false
        }];
        const b33 = window.state.slots.find(s => s.boxNumber === 33);
        Object.assign(b33, { status: 'EMPTY', packNumber: null, needsActivation: false });
        window.__lastToast = ''; window.__speechLog = [];
      })()`);
      await sleep(1100);
      await c.page.evalJs(`window.processScannedBarcode(${JSON.stringify(c.barcode)})`);
      await sleep(200);
      const open1 = await c.page.evalJs(`Boolean(document.getElementById('setBoxModal')?.open)`);
      assert.equal(open1, true, `${c.label}: Box # popup must open on re-scan`);
      await c.page.evalJs(`(() => {
        const inp = document.getElementById('setBoxNumberInput');
        inp.value = '33';
        inp.dispatchEvent(new Event('input', { bubbles: true }));
        document.getElementById('btnSetBoxConfirm')?.click();
        document.getElementById('btnSetBoxSuccessDone')?.click();
      })()`);
      await sleep(200);
      const activeAfter = await c.page.evalJs(`(() => {
        const s = window.state.slots.find(x => x.boxNumber === 33);
        return { status: s?.status, pack: s?.packNumber, hasIso: Boolean(s?.activatedAtIso), inStock: window.state.inStockInventory.some(p => p.packNumber === ${JSON.stringify(c.pack)}) };
      })()`);
      assert.equal(activeAfter.status, 'ACTIVE');
      assert.equal(activeAfter.pack, c.pack);
      assert.equal(activeAfter.hasIso, true, `${c.label}: activatedAtIso must be recorded on box activation`);
      assert.equal(activeAfter.inStock, false);

      // Immediate 1-second duplicate shows "Same scan, ignored" (never silent)
      await c.page.evalJs(`window.__lastToast = ''; window.processScannedBarcode(${JSON.stringify(c.barcode)}); window.processScannedBarcode(${JSON.stringify(c.barcode)});`);
      await sleep(120);
      assert.ok((await c.page.evalJs(`window.__lastToast`)).includes('Same scan, ignored'));
    });

    await test(`${c.label} E2E: leftover boxNumber=33 + needsActivation=true on in-stock pack -> popup still opens & link cleaned`, async () => {
      await c.page.evalJs(`(() => {
        document.querySelectorAll('dialog[open]').forEach(d => d.close());
        // Put pack in In-Stock with stale boxNumber=33 and needsActivation=true while Box 33 is EMPTY
        const b33 = window.state.slots.find(s => s.boxNumber === 33);
        Object.assign(b33, { status: 'EMPTY', packNumber: null, needsActivation: false });
        window.state.inStockInventory = [{
          id: 'stock_stale_${c.label}', gameId: ${JSON.stringify(c.gameId)}, barcodePrefix: ${JSON.stringify(c.prefix)},
          gameName: ${JSON.stringify(c.name)}, packNumber: ${JSON.stringify(c.pack)}, basePackNumber: ${JSON.stringify(c.base)},
          checkDigit: ${JSON.stringify(c.chk)}, jurisdiction: ${JSON.stringify(c.jur)},
          price: ${c.price}, packSize: '${c.packSize} tickets', packSizeNum: ${c.packSize},
          status: 'IN_STOCK', position: '000', boxNumber: 33, needsActivation: true
        }];
      })()`);
      await sleep(1100);
      await c.page.evalJs(`window.processScannedBarcode(${JSON.stringify(c.barcode)})`);
      await sleep(200);
      const res = await c.page.evalJs(`({
        open: Boolean(document.getElementById('setBoxModal')?.open),
        item: window.state.inStockInventory.find(p => p.packNumber === ${JSON.stringify(c.pack)})
      })`);
      assert.equal(res.open, true, `${c.label}: Box # popup must open despite stale boxNumber/needsActivation`);
      assert.equal(res.item?.boxNumber, null);
      assert.equal(res.item?.needsActivation, false);

      // Even if Box 33 holds a DIFFERENT active book, re-scanning the in-stock pack still opens Box # popup
      await c.page.evalJs(`(() => {
        document.getElementById('setBoxModal')?.close();
        const b33 = window.state.slots.find(s => s.boxNumber === 33);
        Object.assign(b33, { status: 'ACTIVE', packNumber: ${JSON.stringify(c.jur === 'GA' ? '0999991' : '999991')}, barcodePrefix: '1685', gameName: 'Other Game', needsActivation: false });
        window.state.inStockInventory[0].boxNumber = 33;
        window.state.inStockInventory[0].needsActivation = true;
      })()`);
      await sleep(1100);
      await c.page.evalJs(`window.processScannedBarcode(${JSON.stringify(c.barcode)})`);
      await sleep(200);
      assert.equal(await c.page.evalJs(`Boolean(document.getElementById('setBoxModal')?.open)`), true, `${c.label}: different active pack in Box 33 must not block re-scanning this in-stock pack`);

      // When pack IS truly active in Box 7 -> clear message + voice "This book is already in box 7."
      await c.page.evalJs(`(() => {
        document.getElementById('setBoxModal')?.close();
        const b33 = window.state.slots.find(s => s.boxNumber === 33);
        Object.assign(b33, { status: 'EMPTY', packNumber: null, needsActivation: false });
        const b7 = window.state.slots.find(s => s.boxNumber === 7);
        Object.assign(b7, { status: 'ACTIVE', gameId: ${JSON.stringify(c.gameId)}, barcodePrefix: ${JSON.stringify(c.prefix)}, gameName: ${JSON.stringify(c.name)}, packNumber: ${JSON.stringify(c.pack)}, basePackNumber: ${JSON.stringify(c.base)}, checkDigit: ${JSON.stringify(c.chk)}, jurisdiction: ${JSON.stringify(c.jur)}, price: ${c.price}, packSize: ${c.packSize}, startTicket: 0, currentTicket: 0, needsActivation: false });
        window.__lastToast = ''; window.__speechLog = [];
        window.openSetBoxForInStockPack(window.state.inStockInventory[0], null, ${JSON.stringify(c.barcode)});
      })()`);
      await sleep(150);
      const already = await c.page.evalJs(`({ toast: window.__lastToast, speech: window.__speechLog })`);
      assert.ok(already.toast.includes('This book is already in box 7.'), `${c.label}: expected clear toast, got ${JSON.stringify(already)}`);
      assert.ok(already.speech.includes('This book is already in box 7.'), `${c.label}: expected clear voice, got ${JSON.stringify(already)}`);
    });
  }

  console.log(`\nALL ${passed} SYNC-CONFLICT ACTIVATION & RE-SCAN TESTS PASSED.`);
} finally {
  try { ga?.ws?.close(); } catch {}
  try { ga?.chr?.kill(); } catch {}
  try { sc?.ws?.close(); } catch {}
  try { sc?.chr?.kill(); } catch {}
  try { srv.kill('SIGTERM'); } catch {}
  await sleep(500);
  for (const d of [dataDir, gaProf, scProf]) { try { fs.rmSync(d, { recursive: true, force: true }); } catch {} }
}
