// Owner Rules Lock Suite (docs/OWNER_RULES.md).
// DO NOT edit or weaken assertions here to make a new change pass — ask the owner first.
// Own isolated server, free port, temp DATA_DIR, offline DB, mock Brevo, real /signin; never 3001/5173 or server_data.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  calculateSlotSoldTickets,
  compareShiftRecency,
  computeReportBoxSoldCount,
  findShiftIntegrityViolations,
  getStateFirstTicketNumber,
  isCountUpOnly,
  parseLotteryBarcode,
  reconcileConflictingStates
} from '../src/data.js';
import { getHistoryScreenData } from '../src/historyData.js';
import {
  DEFAULT_FIRST_TICKET_NUMBER,
  SC_PENDING_PACK_SIZES,
  computeScCheckDigit
} from '../src/scel.js';
import {
  deduplicateSoldOutRecords,
  findStoreLotteryGame,
  isSameSoldOutPackForBoxReport,
  parseStoreLotteryBarcode
} from '../src/lotteryEngine.js';
import { getScreenDayReportData } from '../src/dayReportData.js';
import {
  checkStoreIntegrity,
  runNightlyIntegrityCheck
} from '../src/server/integrityCheck.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const NOT_TICKET_MSG = 'Wrong barcode. Scan the barcode at the bottom of the ticket.';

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
async function waitFor(fn, ms = 20000, step = 150) {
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

let passed = 0;
async function test(name, fn) {
  await fn();
  passed++;
  console.log(`PASS: ${name}`);
}

// ==================== PURE RULE LOCKS (RULES 3, 6, 7, 8, 9, 10, 17, 19) ====================

await test('Rule 3 (unit): GA rejects 9007-099013-137 (162), 9007099013137162, & 4-seg 9007; cross-state GA/SC rejected', async () => {
  for (const raw of ['9007-099013-137 (162)', '9007099013137162', '9007-099013-137(162)', '9007-099013-1-137 (162)']) {
    const pEng = parseStoreLotteryBarcode(raw, [], 'GA', 'store_amigo');
    assert.equal(pEng.isValid, false, `GA engine must reject ${raw}`);
  }
  const scCheck = computeScCheckDigit('149582');
  const scInGa = parseStoreLotteryBarcode(`1689-149582-${scCheck}-023`, [], 'GA', 'store_amigo');
  assert.equal(scInGa.isValid, false);
  assert.equal(scInGa.wrongJurisdiction, true);
  const gaInSc = parseStoreLotteryBarcode('1917-0037510-023', [], 'SC', 'store_anish');
  assert.equal(gaInSc.isValid, false);
  assert.equal(gaInSc.wrongJurisdiction, true);
});

await test('Rule 6 & 7: 000 numbering & count-up-only sales math for GA and SC', async () => {
  assert.equal(DEFAULT_FIRST_TICKET_NUMBER, 0);
  assert.equal(getStateFirstTicketNumber({ jurisdiction: 'GA' }), 0);
  assert.equal(getStateFirstTicketNumber({ jurisdiction: 'SC' }), 0);
  assert.equal(isCountUpOnly({ jurisdiction: 'GA' }), true);
  assert.equal(isCountUpOnly({ jurisdiction: 'SC' }), true);

  for (const jur of ['GA', 'SC']) {
    const active = makeSlot(1, { status: 'ACTIVE', jurisdiction: jur, price: 10, packSize: 30, startTicket: 0, currentTicket: 0, isCountdown: true });
    assert.equal(calculateSlotSoldTickets(active, 21), 21, `${jur}: 000->021 must be 21 even with stale isCountdown:true`);
    const soldOut = makeSlot(2, { status: 'SOLD_OUT', isSoldOut: true, jurisdiction: jur, price: 2, packSize: 150, startTicket: 110, isCountdown: true });
    assert.equal(calculateSlotSoldTickets(soldOut, 150), 40, `${jur}: sold-out 110 on 150-pack must be 40`);
  }
});

await test('Rule 8: Same-box replacement pack math (both packs counted once)', async () => {
  const soldOutFirst = makeSlot(5, { status: 'SOLD_OUT', isSoldOut: true, jurisdiction: 'GA', price: 10, packSize: 30, startTicket: 12, currentTicket: 30 });
  const replSecond = makeSlot(5, { status: 'ACTIVE', jurisdiction: 'GA', price: 10, packSize: 30, startTicket: 0, currentTicket: 7 });
  const firstSold = calculateSlotSoldTickets(soldOutFirst, 30);
  const secondSold = calculateSlotSoldTickets(replSecond, 7);
  assert.equal(firstSold, 18);
  assert.equal(secondSold, 7);
  assert.equal((firstSold + secondSold) * 10, 250);
});

await test('Rule 9: Normal returns / restores allowed; sold-out-again never blocks Shift Integrity Check; open lower than last close still blocked', async () => {
  for (const cfg of [
    { jur: 'GA', gameId: 'g1711', prefix: '1711', pack: '0551122', base: '055112', chk: '2', packSize: 30 },
    { jur: 'SC', gameId: 'sc1703', prefix: '1703', pack: '048399', base: '048399', chk: computeScCheckDigit('048399'), packSize: 30 }
  ]) {
    const baseHist = [{
      id: 'h1', shiftId: 'sh_old', shiftNumber: 1, startedAt: '2026-12-19T14:00:00.000Z', endedAt: '2026-12-19T22:00:00.000Z',
      slotsSnapshot: [],
      soldOutSnapshot: [makeSlot(4, { status: 'SOLD_OUT', isPartialTakeOut: true, isReturned: true, reason: 'Returned', jurisdiction: cfg.jur, gameId: cfg.gameId, barcodePrefix: cfg.prefix, packNumber: cfg.pack, basePackNumber: cfg.base, checkDigit: cfg.chk, price: 10, packSize: cfg.packSize, startTicket: 0, closeTicket: 10, ticketsSold: 10 })]
    }];
    const retObj = {
      storeId: 's_ret', lotteryJurisdiction: cfg.jur, shiftId: 'sh_cur', shiftNumber: 1, shiftStartedAt: '2026-12-20T14:00:00.000Z',
      slots: makeSlots(20, { 12: { status: 'ACTIVE', jurisdiction: cfg.jur, gameId: cfg.gameId, barcodePrefix: cfg.prefix, packNumber: cfg.pack, basePackNumber: cfg.base, checkDigit: cfg.chk, price: 10, packSize: cfg.packSize, startTicket: 10, currentTicket: 13, ticketsSold: 3 } }),
      soldOutThisShift: [], partialTakeOuts: [], shiftHistory: baseHist
    };
    assert.deepEqual(findShiftIntegrityViolations(retObj), [], `${cfg.jur}: returned pack must be allowed back`);

    const soldOutReActiveObj = {
      ...retObj,
      shiftHistory: [{
        ...baseHist[0],
        soldOutSnapshot: [makeSlot(4, { status: 'SOLD_OUT', isSoldOut: true, jurisdiction: cfg.jur, gameId: cfg.gameId, barcodePrefix: cfg.prefix, packNumber: cfg.pack, basePackNumber: cfg.base, checkDigit: cfg.chk, price: 10, packSize: cfg.packSize, startTicket: 0, closeTicket: cfg.packSize, ticketsSold: cfg.packSize })]
      }]
    };
    const quietHits = [];
    const v = findShiftIntegrityViolations(soldOutReActiveObj, { onStaleSoldOutConflict: (rec, hit) => quietHits.push({ rec, hit }) });
    assert.deepEqual(v, [], `${cfg.jur}: sold-out pack active again must never block Shift Integrity Check`);
    assert.equal(quietHits.length, 1, `${cfg.jur}: sold-out pack active again should log quietly via onStaleSoldOutConflict`);

    const lowerOpenObj = {
      ...retObj,
      shiftHistory: [{
        ...baseHist[0],
        soldOutSnapshot: [],
        slotsSnapshot: [makeSlot(12, { status: 'ACTIVE', jurisdiction: cfg.jur, gameId: cfg.gameId, barcodePrefix: cfg.prefix, packNumber: cfg.pack, basePackNumber: cfg.base, checkDigit: cfg.chk, price: 10, packSize: cfg.packSize, startTicket: 5, currentTicket: 15, ticketsSold: 10 })]
      }]
    };
    const vLow = findShiftIntegrityViolations(lowerOpenObj);
    assert.equal(vLow.length, 1, `${cfg.jur}: opening lower than last close must still block`);
    assert.equal(vLow[0].type, 'OPEN_LOWER_THAN_LAST_CLOSE');
  }
});

await test('Rule 10: GA (7-digit) and SC (6-digit + check digit) separation', async () => {
  const ga = parseStoreLotteryBarcode('1917-0037510-023', [], 'GA', 'store_amigo');
  assert.equal(ga.isValid, true);
  assert.equal(ga.jurisdiction, 'GA');
  assert.equal(findStoreLotteryGame('1689', [], 'GA', 'store_amigo'), null);
  const sc = parseStoreLotteryBarcode(`1689-149582-${computeScCheckDigit('149582')}-023`, [], 'SC', 'store_anish');
  assert.equal(sc.isValid, true);
  assert.equal(sc.jurisdiction, 'SC');
  assert.equal(sc.packNumber.replace(/\D/g, '').length, 6);
});

await test('Rule 17 (unit): shift recency uses shiftId/shiftStartedAt, never shiftNumber', async () => {
  assert.equal(compareShiftRecency(
    { shiftId: 'sh_old', shiftNumber: 13, shiftStartedAt: '2026-11-01T14:00:00.000Z' },
    { shiftId: 'sh_new', shiftNumber: 1, shiftStartedAt: '2026-12-20T14:00:00.000Z' }
  ), -1);
});

await test('Rule 19 (Issue 2 CLOSED): GA & SC barcodes with 004 preserve ticket 004 unchanged and lock Rule 19 in docs/OWNER_RULES.md', async () => {
  const ownerRulesMd = fs.readFileSync(path.join(ROOT, 'docs', 'OWNER_RULES.md'), 'utf8');
  assert.match(ownerRulesMd, /Issue 2 CLOSED[\s\S]*LOCKED/, 'Rule 19 must be LOCKED in docs/OWNER_RULES.md');
  const pSc = parseStoreLotteryBarcode('1703-048373-9-004 (025)', [], 'SC', 'store_anish');
  assert.equal(pSc.isValid, true);
  assert.equal(Number(pSc.ticketNumber), 4);
  const pGa = parseStoreLotteryBarcode('1417-0123456-004', [], 'GA', 'store_amigo');
  assert.equal(pGa.isValid, true);
  assert.equal(Number(pGa.ticketNumber), 4);
});

await test('Rules 20b, 20c, 20d, 20e: #1812 spec, 21 null SC pack sizes, manual sold-out check, and SOLD OUT banner locked', async () => {
  // 20b: #1812 Festive Frenzy $30 = 10 tickets/pack
  const g1812 = findStoreLotteryGame('1812', [], 'GA', 'store_amigo');
  assert.ok(g1812, 'GA #1812 must exist');
  assert.equal(Number(g1812.price), 30);
  assert.equal(Number(g1812.packSize), 10);

  // 20c: 21 SC games in SC_PENDING_PACK_SIZES stay null (4 sizes approved by the owner on 24 Dec 2026)
  const pendingVals = Object.values(SC_PENDING_PACK_SIZES);
  assert.equal(pendingVals.length, 21);
  assert.equal(pendingVals.filter(v => v === null).length, 21);

  // 20d & 20e: unchanged behavior markers in src/main.js
  const mainSrc = fs.readFileSync(path.join(ROOT, 'src', 'main.js'), 'utf8');
  assert.ok(mainSrc.includes('IS SOLD OUT'), 'IN_PROGRESS BOX #N IS SOLD OUT banner must remain');
  assert.ok(/handleSetBoxForTicket[\s\S]*?findPackAlreadySoldOutElsewhere/.test(mainSrc), 'handleSetBoxForTicket manual sold-out check must remain');
});

// ==================== REPAIR SCRIPT TEST (DRY-RUN & --apply) ====================

await test('repair-stale-soldout.mjs: dry-run reports 13 false sold-outs untouched; --apply marks VOID_STALE with backup & auditTrail', async () => {
  const tmpRepairDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lotto-repair-'));
  try {
    const amigoBoxes = [61, 62, 16, 15, 7, 3, 36, 38, 34, 39, 40, 41, 53];
    const slots = makeSlots(65);
    const staleSo = [];
    for (const b of amigoBoxes) {
      const pk = `06275${String(b).padStart(2, '0')}`;
      slots[b - 1] = makeSlot(b, {
        status: 'ACTIVE', jurisdiction: 'GA', gameId: 'g1417', barcodePrefix: '1417',
        gameName: '5X MONEY', price: 1, packSize: 300, packNumber: pk, basePackNumber: pk,
        startTicket: 0, currentTicket: 0
      });
      staleSo.push(makeSlot(b, {
        status: 'SOLD_OUT', isSoldOut: true, jurisdiction: 'GA', gameId: 'g1417', barcodePrefix: '1417',
        gameName: '5X MONEY', price: 1, packSize: 300, packNumber: pk, basePackNumber: pk,
        startTicket: 0, closeTicket: 300, ticketsSold: 300
      }));
    }
    const targetFile = path.join(tmpRepairDir, 'pos_state_store_amigo_copy.json');
    const origContent = JSON.stringify({
      storeId: 'store_amigo_copy', lotteryJurisdiction: 'GA', slots,
      soldOutThisShift: [],
      shiftHistory: [{ id: 'sh13', shiftId: 'sh13', shiftNumber: 13, shiftDate: '2026-11-01', slotsSnapshot: [], soldOutSnapshot: staleSo }],
      auditTrail: []
    }, null, 2);
    fs.writeFileSync(targetFile, origContent, 'utf8');

    const dryOut = execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'repair-stale-soldout.mjs'), '--file', targetFile], { encoding: 'utf8' });
    assert.match(dryOut, /\[DRY-RUN\].*13 stale SOLD_OUT conflict/);
    assert.equal(fs.readFileSync(targetFile, 'utf8'), origContent, 'Dry-run must not modify file');

    const applyOut = execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'repair-stale-soldout.mjs'), '--file', targetFile, '--apply'], { encoding: 'utf8' });
    assert.match(applyOut, /\[APPLY\].*13 stale SOLD_OUT conflict/);
    const baks = fs.readdirSync(tmpRepairDir).filter(n => n.includes('.bak.'));
    assert.equal(baks.length, 1, 'Backup file must be created');
    assert.equal(fs.readFileSync(path.join(tmpRepairDir, baks[0]), 'utf8'), origContent);

    const afterObj = JSON.parse(fs.readFileSync(targetFile, 'utf8'));
    const snap = afterObj.shiftHistory[0].soldOutSnapshot;
    assert.equal(snap.length, 13, 'Nothing may be deleted');
    assert.ok(snap.every(r => r.status === 'VOID_STALE' && r.isSoldOut === false && r.voidReason));
    assert.equal((afterObj.auditTrail || []).filter(a => a.action === 'STALE_SOLDOUT_VOIDED').length, 13);

    const rerunOut = execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'repair-stale-soldout.mjs'), '--file', targetFile], { encoding: 'utf8' });
    assert.match(rerunOut, /0 stale SOLD_OUT conflict/);
  } finally {
    fs.rmSync(tmpRepairDir, { recursive: true, force: true });
  }
});

// ==================== ISOLATED SERVER + MOCK BREVO + BROWSER E2E ====================

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lotto-rules-lock-'));
const mockEmails = [];
const brevoSrv = http.createServer((req, res) => {
  let body = '';
  req.on('data', c => body += c);
  req.on('end', () => {
    try { mockEmails.push({ url: req.url, body: JSON.parse(body || '{}') }); } catch (_) {}
    res.writeHead(201, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ messageId: `<mock-${mockEmails.length}@local>` }));
  });
});

const amigo13Boxes = [61, 62, 16, 15, 7, 3, 36, 38, 34, 39, 40, 41, 53];
const nowIso = new Date().toISOString();
const gaPw = 'GaLock!2026';
const scPw = 'ScLock!2026';
const gaCashPw = 'GaCash!2026';
const adminPw = 'AdmLock!2026';

// Build 13 active GA boxes with bad Shift #13 SOLD_OUT records + 1 empty box with truly SOLD_OUT pack (0112233) + Box 31 Bulldog sold-out in history
const gaSlots = makeSlots(65);
const badShift13So = [];
const expectedAmigoClose = [];
for (const b of amigo13Boxes) {
  const pk = b === 61 ? '0627559' : `06275${String(b).padStart(2, '0')}`;
  const isBox61 = b === 61;
  const gId = isBox61 ? 'g1812' : 'g1417';
  const pref = isBox61 ? '1812' : '1417';
  const gName = isBox61 ? '$3,000 FESTIVE FRENZY' : '5X MONEY';
  const price = isBox61 ? 30 : 1;
  const packSize = isBox61 ? 10 : 300;
  const startT = isBox61 ? 5 : 10;
  const closeT = isBox61 ? 7 : 15;
  gaSlots[b - 1] = makeSlot(b, {
    status: 'ACTIVE', jurisdiction: 'GA', gameId: gId, barcodePrefix: pref, gameName: gName,
    price, packSize, packNumber: pk, basePackNumber: pk,
    startTicket: startT, currentTicket: startT, activatedAtIso: nowIso
  });
  badShift13So.push(makeSlot(b, {
    status: 'SOLD_OUT', isSoldOut: true, jurisdiction: 'GA', gameId: gId, barcodePrefix: pref, gameName: gName,
    price, packSize, packNumber: pk, basePackNumber: pk, startTicket: 0, closeTicket: packSize, ticketsSold: packSize
  }));
  expectedAmigoClose.push({ box: b, barcode: `${pref}-${pk}-${String(closeT).padStart(3, '0')}`, sold: closeT - startT, rev: (closeT - startT) * price });
}
const expectedTotalTickets = expectedAmigoClose.reduce((s, r) => s + r.sold, 0);
const expectedTotalRevenue = expectedAmigoClose.reduce((s, r) => s + r.rev, 0);

// Extra truly sold-out pack NOT active in any box (for Rule 1 recovery test)
const orphanSoldOutGa = makeSlot(8, {
  status: 'SOLD_OUT', isSoldOut: true, jurisdiction: 'GA', gameId: 'g1650', barcodePrefix: '1650',
  gameName: 'RUBY RED TREASURES', price: 10, packSize: 30, packNumber: '0112233', basePackNumber: '0112233',
  startTicket: 0, closeTicket: 30, ticketsSold: 30
});
const bulldogSoldOutGa = makeSlot(31, {
  status: 'SOLD_OUT', isSoldOut: true, jurisdiction: 'GA', gameId: 'g1688', barcodePrefix: '1688',
  gameName: 'Bulldog', price: 5, packSize: 60, packNumber: '0018902', basePackNumber: '0018902',
  startTicket: 38, closeTicket: 60, ticketsSold: 22
});

const scSoldOutPack = '048555';
const scSoldOutChk = computeScCheckDigit(scSoldOutPack);
const scSlots = makeSlots(65, {
  1: {
    status: 'ACTIVE', jurisdiction: 'SC', gameId: 'sc1703', barcodePrefix: '1703',
    gameName: 'Mighty Jumbo Bucks', price: 10, packSize: 30,
    packNumber: '048373', basePackNumber: '048373', checkDigit: computeScCheckDigit('048373'),
    startTicket: 0, currentTicket: 0, activatedAtIso: nowIso
  }
});

fs.writeFileSync(path.join(dataDir, 'admin_state.json'), JSON.stringify({
  admins: [{ id: 'a1', username: 'admin', password_hash: makeTestHash(adminPw), full_name: 'Admin', email: 'admin@example.invalid', role: 'SUPER_ADMIN', is_active: 1 }],
  stores: [
    { storeId: 'store_ga_lock', storeName: 'GA Lock Store', ownerUsername: 'gaowner', lotteryJurisdiction: 'GA', lotteryState: 'GA', totalBoxes: 65, authorizationStatus: 'APPROVED', operationalStatus: 'ACTIVE', subscriptionStatus: 'ACTIVE', documentStatus: 'APPROVED', status: 'ACTIVE', softwareAccessStatus: 'ACTIVE', retailerAuthStatus: 'VALID', ownerEmail: 'ga@example.invalid', reportEmail: 'ga@example.invalid' },
    { storeId: 'store_sc_lock', storeName: 'SC Lock Store', ownerUsername: 'scowner', lotteryJurisdiction: 'SC', lotteryState: 'SC', totalBoxes: 65, authorizationStatus: 'APPROVED', operationalStatus: 'ACTIVE', subscriptionStatus: 'ACTIVE', documentStatus: 'APPROVED', status: 'ACTIVE', softwareAccessStatus: 'ACTIVE', retailerAuthStatus: 'VALID', ownerEmail: 'sc@example.invalid', reportEmail: 'sc@example.invalid' },
    { storeId: 'store_ga_pend', storeName: 'GA Pending Store', ownerUsername: 'gapend', lotteryJurisdiction: 'GA', lotteryState: 'GA', totalBoxes: 65, authorizationStatus: 'APPROVED', operationalStatus: 'ACTIVE', subscriptionStatus: 'ACTIVE', documentStatus: 'APPROVED', status: 'ACTIVE', softwareAccessStatus: 'ACTIVE', retailerAuthStatus: 'PENDING_VERIFICATION', ownerEmail: 'gap@example.invalid', reportEmail: 'gap@example.invalid' },
    { storeId: 'store_ga_mail', storeName: 'GA Mail Store', ownerUsername: 'gamail', lotteryJurisdiction: 'GA', lotteryState: 'GA', totalBoxes: 65, authorizationStatus: 'APPROVED', operationalStatus: 'ACTIVE', subscriptionStatus: 'ACTIVE', documentStatus: 'APPROVED', status: 'ACTIVE', softwareAccessStatus: 'ACTIVE', retailerAuthStatus: 'VALID', ownerEmail: 'gam@example.invalid', reportEmail: 'gam@example.invalid' },
    { storeId: 'store_amigo_23dec', storeName: 'AMIGO FOOD MART (Copy)', ownerUsername: 'amigo23', lotteryJurisdiction: 'GA', lotteryState: 'GA', totalBoxes: 70, authorizationStatus: 'APPROVED', operationalStatus: 'ACTIVE', subscriptionStatus: 'ACTIVE', documentStatus: 'APPROVED', status: 'ACTIVE', softwareAccessStatus: 'ACTIVE', retailerAuthStatus: 'VALID', ownerEmail: 'amigo23@example.invalid', reportEmail: 'amigo23@example.invalid' },
    { storeId: 'store_anish_23dec', storeName: 'ANISH STORE (Copy)', ownerUsername: 'anish23', lotteryJurisdiction: 'SC', lotteryState: 'SC', totalBoxes: 65, authorizationStatus: 'APPROVED', operationalStatus: 'ACTIVE', subscriptionStatus: 'ACTIVE', documentStatus: 'APPROVED', status: 'ACTIVE', softwareAccessStatus: 'ACTIVE', retailerAuthStatus: 'VALID', ownerEmail: 'anish23@example.invalid', reportEmail: 'anish23@example.invalid' },
    { storeId: 'store_ga_re23', storeName: 'GA ReActive Store', ownerUsername: 'gare23', lotteryJurisdiction: 'GA', lotteryState: 'GA', totalBoxes: 65, authorizationStatus: 'APPROVED', operationalStatus: 'ACTIVE', subscriptionStatus: 'ACTIVE', documentStatus: 'APPROVED', status: 'ACTIVE', softwareAccessStatus: 'ACTIVE', retailerAuthStatus: 'VALID', ownerEmail: 'gare23@example.invalid', reportEmail: 'gare23@example.invalid' },
    { storeId: 'store_sc_re23', storeName: 'SC ReActive Store', ownerUsername: 'scre23', lotteryJurisdiction: 'SC', lotteryState: 'SC', totalBoxes: 65, authorizationStatus: 'APPROVED', operationalStatus: 'ACTIVE', subscriptionStatus: 'ACTIVE', documentStatus: 'APPROVED', status: 'ACTIVE', softwareAccessStatus: 'ACTIVE', retailerAuthStatus: 'VALID', ownerEmail: 'scre23@example.invalid', reportEmail: 'scre23@example.invalid' },
    { storeId: 'store_r29_ga', storeName: 'GA Rule29 OptionB Store', ownerUsername: 'r29ga', lotteryJurisdiction: 'GA', lotteryState: 'GA', totalBoxes: 15, authorizationStatus: 'APPROVED', operationalStatus: 'ACTIVE', subscriptionStatus: 'ACTIVE', documentStatus: 'APPROVED', status: 'ACTIVE', softwareAccessStatus: 'ACTIVE', retailerAuthStatus: 'VALID', ownerEmail: 'r29ga@example.invalid', reportEmail: 'r29ga@example.invalid' },
    { storeId: 'store_r29_sc', storeName: 'SC Rule29 OptionB Store', ownerUsername: 'r29sc', lotteryJurisdiction: 'SC', lotteryState: 'SC', totalBoxes: 15, authorizationStatus: 'APPROVED', operationalStatus: 'ACTIVE', subscriptionStatus: 'ACTIVE', documentStatus: 'APPROVED', status: 'ACTIVE', softwareAccessStatus: 'ACTIVE', retailerAuthStatus: 'VALID', ownerEmail: 'r29sc@example.invalid', reportEmail: 'r29sc@example.invalid' }
  ],
  lotteryStates: [
    { code: 'GA', name: 'Georgia', bookDigits: 7, barcodeRule: 'GA', firstTicketNumber: 0, numberingDirection: 'ASC', isActive: true },
    { code: 'SC', name: 'South Carolina', bookDigits: 6, barcodeRule: 'SC', firstTicketNumber: 0, numberingDirection: 'ASC', isActive: true }
  ],
  storeUsers: [
    { id: 'u1', storeId: 'store_ga_lock', username: 'gaowner', email: 'gaowner@example.invalid', normalizedEmail: 'gaowner@example.invalid', passwordHash: makeTestHash(gaPw), fullName: 'GA Owner', role: 'STORE_OWNER', accountStatus: 'APPROVED', isActive: true },
    { id: 'u2', storeId: 'store_ga_lock', username: 'gacash', email: 'gacash@example.invalid', normalizedEmail: 'gacash@example.invalid', passwordHash: makeTestHash(gaCashPw), fullName: 'GA Cashier', role: 'CASHIER', accountStatus: 'APPROVED', isActive: true },
    { id: 'u3', storeId: 'store_sc_lock', username: 'scowner', email: 'scowner@example.invalid', normalizedEmail: 'scowner@example.invalid', passwordHash: makeTestHash(scPw), fullName: 'SC Owner', role: 'STORE_OWNER', accountStatus: 'APPROVED', isActive: true },
    { id: 'u3c', storeId: 'store_sc_lock', username: 'sccash', email: 'sccash@example.invalid', normalizedEmail: 'sccash@example.invalid', passwordHash: makeTestHash(gaCashPw), fullName: 'SC Cashier', role: 'CASHIER', accountStatus: 'APPROVED', isActive: true },
    { id: 'u4', storeId: 'store_ga_pend', username: 'gapend', email: 'gapend@example.invalid', normalizedEmail: 'gapend@example.invalid', passwordHash: makeTestHash(gaPw), fullName: 'GA Pend', role: 'STORE_OWNER', accountStatus: 'APPROVED', isActive: true },
    { id: 'u5', storeId: 'store_ga_mail', username: 'gamail', email: 'gamail@example.invalid', normalizedEmail: 'gamail@example.invalid', passwordHash: makeTestHash(gaPw), fullName: 'GA Mail', role: 'STORE_OWNER', accountStatus: 'APPROVED', isActive: true },
    { id: 'u6', storeId: 'store_amigo_23dec', username: 'amigo23', email: 'amigo23@example.invalid', normalizedEmail: 'amigo23@example.invalid', passwordHash: makeTestHash(gaPw), fullName: 'Amigo Owner', role: 'STORE_OWNER', accountStatus: 'APPROVED', isActive: true, tourSeen: true },
    { id: 'u6s', storeId: 'store_anish_23dec', username: 'anish23', email: 'anish23@example.invalid', normalizedEmail: 'anish23@example.invalid', passwordHash: makeTestHash(scPw), fullName: 'Anish Owner', role: 'STORE_OWNER', accountStatus: 'APPROVED', isActive: true, tourSeen: true },
    { id: 'u7', storeId: 'store_ga_re23', username: 'gare23', email: 'gare23@example.invalid', normalizedEmail: 'gare23@example.invalid', passwordHash: makeTestHash(gaPw), fullName: 'GA ReActive', role: 'STORE_OWNER', accountStatus: 'APPROVED', isActive: true, tourSeen: true },
    { id: 'u8', storeId: 'store_sc_re23', username: 'scre23', email: 'scre23@example.invalid', normalizedEmail: 'scre23@example.invalid', passwordHash: makeTestHash(scPw), fullName: 'SC ReActive', role: 'STORE_OWNER', accountStatus: 'APPROVED', isActive: true, tourSeen: true },
    { id: 'u9', storeId: 'store_r29_ga', username: 'r29ga', email: 'r29ga@example.invalid', normalizedEmail: 'r29ga@example.invalid', passwordHash: makeTestHash(gaPw), fullName: 'GA R29', role: 'STORE_OWNER', accountStatus: 'APPROVED', isActive: true, tourSeen: true },
    { id: 'u10', storeId: 'store_r29_sc', username: 'r29sc', email: 'r29sc@example.invalid', normalizedEmail: 'r29sc@example.invalid', passwordHash: makeTestHash(scPw), fullName: 'SC R29', role: 'STORE_OWNER', accountStatus: 'APPROVED', isActive: true, tourSeen: true }
  ],
  storeSessions: [], catalog: [], ticketRequests: [], approvedTickets: [], allocations: [], applications: [], feedback: [], auditLogs: []
}, null, 2));

const gaInitialState = {
  storeId: 'store_ga_lock', storeName: 'GA Lock Store', lotteryJurisdiction: 'GA', lotteryState: 'GA',
  totalBoxes: 65, settingsTotalBoxes: 65, settingsReportEmails: ['ga@example.invalid'],
  shiftStatus: 'IN_PROGRESS', shiftNumber: 2, shiftId: 'sh_ga_dec22', shiftStartedAt: nowIso,
  slots: gaSlots, inStockInventory: [], soldOutThisShift: [], partialTakeOuts: [],
  shiftHistory: [{
    id: 'sh_ga_nov1', shiftId: 'sh_ga_nov1', shiftNumber: 13, shiftDate: '2026-11-01',
    startedAt: '2026-11-01T10:00:00.000Z', endedAt: '2026-11-01T20:00:00.000Z',
    slotsSnapshot: [], soldOutSnapshot: [...badShift13So, orphanSoldOutGa, bulldogSoldOutGa], jurisdiction: 'GA'
  }],
  dayReports: [], dayReportCorrections: [], customGames: [], auditTrail: [], integrityOverrides: [], serverRevision: 1, lastSavedAt: nowIso
};
fs.writeFileSync(path.join(dataDir, 'pos_state_store_ga_lock.json'), JSON.stringify(gaInitialState, null, 2));
fs.writeFileSync(path.join(dataDir, 'pos_state_store_sc_lock.json'), JSON.stringify({
  storeId: 'store_sc_lock', storeName: 'SC Lock Store', lotteryJurisdiction: 'SC', lotteryState: 'SC',
  totalBoxes: 65, settingsTotalBoxes: 65, settingsReportEmails: ['sc@example.invalid'],
  shiftStatus: 'IN_PROGRESS', shiftNumber: 2, shiftId: 'sh_sc_dec22', shiftStartedAt: nowIso,
  slots: scSlots, inStockInventory: [], soldOutThisShift: [], partialTakeOuts: [],
  shiftHistory: [{
    id: 'sh_sc_nov1', shiftId: 'sh_sc_nov1', shiftNumber: 5, shiftDate: '2026-11-01',
    startedAt: '2026-11-01T10:00:00.000Z', endedAt: '2026-11-01T20:00:00.000Z',
    slotsSnapshot: [],
    soldOutSnapshot: [makeSlot(9, {
      status: 'SOLD_OUT', isSoldOut: true, jurisdiction: 'SC', gameId: 'sc1703', barcodePrefix: '1703',
      gameName: 'Mighty Jumbo Bucks', price: 10, packSize: 30, packNumber: scSoldOutPack, basePackNumber: scSoldOutPack, checkDigit: scSoldOutChk,
      startTicket: 0, closeTicket: 30, ticketsSold: 30
    })],
    jurisdiction: 'SC'
  }],
  dayReports: [], dayReportCorrections: [], customGames: [], auditTrail: [], integrityOverrides: [], serverRevision: 1, lastSavedAt: nowIso
}, null, 2));
fs.writeFileSync(path.join(dataDir, 'pos_state_store_ga_pend.json'), JSON.stringify({
  storeId: 'store_ga_pend', storeName: 'GA Pending Store', lotteryJurisdiction: 'GA', lotteryState: 'GA',
  totalBoxes: 65, settingsTotalBoxes: 65, settingsReportEmails: ['gap@example.invalid'],
  shiftStatus: 'IN_PROGRESS', shiftNumber: 1, shiftId: 'sh_gap_1', shiftStartedAt: nowIso,
  slots: makeSlots(65), inStockInventory: [], soldOutThisShift: [], partialTakeOuts: [],
  shiftHistory: [], dayReports: [], dayReportCorrections: [], customGames: [], auditTrail: [], integrityOverrides: [], serverRevision: 1, lastSavedAt: nowIso
}, null, 2));

const anishBase = JSON.parse(fs.readFileSync(path.join(ROOT, 'server_data', 'pos_state_store_anish.json'), 'utf8'));
fs.writeFileSync(path.join(dataDir, 'pos_state_store_anish_23dec.json'), JSON.stringify({
  ...anishBase,
  storeId: 'store_anish_23dec',
  storeName: 'ANISH STORE (Copy)',
  lotteryJurisdiction: 'SC',
  lotteryState: 'SC',
  settingsReportEmails: ['anish23@example.invalid']
}, null, 2));

// Build realistic Amigo copy from read-only server_data/pos_state_store_amigo.json with 13 historical SOLD_OUT boxes (Dec 14 & Dec 20)
const amigoBase = JSON.parse(fs.readFileSync(path.join(ROOT, 'server_data', 'pos_state_store_amigo.json'), 'utf8'));
const amigo23BoxDefs = [
  { box: 7, gameId: 'g107', prefix: '1418', name: '10X MONEY', price: 2, packSize: 150, pack: '0707001', start: 2, close: 7, soldDate: '2026-12-20' },
  { box: 16, gameId: 'g109', prefix: '1898', name: 'CROSS WORD', price: 3, packSize: 100, pack: '0716002', start: 5, close: 10, soldDate: '2026-12-20' },
  { box: 3, gameId: 'g101', prefix: '1417', name: '5X MONEY', price: 1, packSize: 300, pack: '0703003', start: 10, close: 20, soldDate: '2026-12-20' },
  { box: 15, gameId: 'g103', prefix: '1322', name: 'LOTERIA', price: 2, packSize: 150, pack: '0715004', start: 4, close: 9, soldDate: '2026-12-20' },
  { box: 22, gameId: 'g104', prefix: '1891', name: 'HIT 100', price: 2, packSize: 150, pack: '0722005', start: 1, close: 6, soldDate: '2026-12-20' },
  { box: 23, gameId: 'g105', prefix: '1853', name: 'SPICY HOT CASH', price: 2, packSize: 150, pack: '0723006', start: 3, close: 8, soldDate: '2026-12-20' },
  { box: 27, gameId: 'g111', prefix: '1899', name: 'LUCKY 7S', price: 5, packSize: 60, pack: '0727007', start: 2, close: 5, soldDate: '2026-12-20' },
  { box: 34, gameId: 'g115', prefix: '1422', name: '50X MONEY', price: 10, packSize: 30, pack: '0734008', start: 1, close: 4, soldDate: '2026-12-20' },
  { box: 36, gameId: 'g1650', prefix: '1650', name: 'RUBY RED TREASURES', price: 10, packSize: 30, pack: '0736009', start: 0, close: 3, soldDate: '2026-12-20' },
  { box: 38, gameId: 'g1770', prefix: '1770', name: '500X THE MONEY', price: 50, packSize: 20, pack: '0738010', start: 1, close: 2, soldDate: '2026-12-20' },
  { box: 39, gameId: 'g1812', prefix: '1812', name: '$3,000 FESTIVE FRENZY', price: 30, packSize: 10, pack: '0739011', start: 2, close: 4, soldDate: '2026-12-20' },
  { box: 40, gameId: 'g1917', prefix: '1917', name: '50X MERRY MONEY', price: 20, packSize: 15, pack: '0740012', start: 1, close: 3, soldDate: '2026-12-20' },
  { box: 68, gameId: 'g118', prefix: '1423', name: 'Cash 500000 $', price: 20, packSize: 15, pack: '0768013', start: 1, close: 3, soldDate: '2026-12-14' }
];
const amigo23Slots = makeSlots(70);
const dec20SoldOuts = [];
const dec14SoldOuts = [];
for (const d of amigo23BoxDefs) {
  amigo23Slots[d.box - 1] = makeSlot(d.box, {
    status: 'ACTIVE', jurisdiction: 'GA', gameId: d.gameId, barcodePrefix: d.prefix,
    gameName: d.name, price: d.price, packSize: d.packSize, packNumber: d.pack, basePackNumber: d.pack,
    startTicket: d.start, currentTicket: d.start, activatedAtIso: nowIso
  });
  const soRec = makeSlot(d.box, {
    status: 'SOLD_OUT', isSoldOut: true, jurisdiction: 'GA', gameId: d.gameId, barcodePrefix: d.prefix,
    gameName: d.name, price: d.price, packSize: d.packSize, packNumber: d.pack, basePackNumber: d.pack,
    startTicket: 0, closeTicket: d.packSize, ticketsSold: d.packSize
  });
  if (d.soldDate === '2026-12-14') dec14SoldOuts.push(soRec);
  else dec20SoldOuts.push(soRec);
}
const sumSoldTotals = (rows) => rows.reduce((acc, r) => {
  const t = Number(r.ticketsSold || 0);
  acc.t += t;
  acc.r += t * Number(r.price || 0);
  return acc;
}, { t: 0, r: 0 });
const dec20Totals = sumSoldTotals(dec20SoldOuts);
const dec14Totals = sumSoldTotals(dec14SoldOuts);
const amigo23HistBase = Array.isArray(amigoBase.shiftHistory) ? JSON.parse(JSON.stringify(amigoBase.shiftHistory)) : [];
const amigo23History = [
  {
    id: 'sh_amigo_dec20', shiftId: 'sh_amigo_dec20', shiftNumber: 20, shiftDate: '2026-12-20',
    startedAt: '2026-12-20T10:00:00.000Z', endedAt: '2026-12-20T21:00:00.000Z',
    totalTicketsSold: dec20Totals.t, totalSalesRevenue: dec20Totals.r,
    slotsSnapshot: [], soldOutSnapshot: dec20SoldOuts, jurisdiction: 'GA'
  },
  {
    id: 'sh_amigo_dec14', shiftId: 'sh_amigo_dec14', shiftNumber: 14, shiftDate: '2026-12-14',
    startedAt: '2026-12-14T10:00:00.000Z', endedAt: '2026-12-14T21:00:00.000Z',
    totalTicketsSold: dec14Totals.t, totalSalesRevenue: dec14Totals.r,
    slotsSnapshot: [], soldOutSnapshot: dec14SoldOuts, jurisdiction: 'GA'
  },
  ...amigo23HistBase
];
const amigo23OriginalSoldSnapshot = JSON.stringify({ dec20SoldOuts, dec14SoldOuts, prevCount: amigo23History.length });
fs.writeFileSync(path.join(dataDir, 'pos_state_store_amigo_23dec.json'), JSON.stringify({
  ...amigoBase,
  storeId: 'store_amigo_23dec', storeName: 'AMIGO FOOD MART (Copy)',
  lotteryJurisdiction: 'GA', lotteryState: 'GA',
  totalBoxes: 70, settingsTotalBoxes: 70,
  settingsReportEmails: ['amigo23@example.invalid'],
  shiftStatus: 'IN_PROGRESS', shiftNumber: 21, shiftId: 'sh_amigo_dec23', shiftStartedAt: nowIso,
  slots: amigo23Slots, soldOutThisShift: [], partialTakeOuts: [],
  shiftHistory: amigo23History,
  auditTrail: [], integrityOverrides: [], serverRevision: 1, lastSavedAt: nowIso
}, null, 2));

fs.writeFileSync(path.join(dataDir, 'pos_state_store_ga_re23.json'), JSON.stringify({
  storeId: 'store_ga_re23', storeName: 'GA ReActive Store', lotteryJurisdiction: 'GA', lotteryState: 'GA',
  totalBoxes: 65, settingsTotalBoxes: 65, settingsReportEmails: ['gare23@example.invalid'],
  shiftStatus: 'IN_PROGRESS', shiftNumber: 1, shiftId: 'sh_ga_re23_1', shiftStartedAt: nowIso,
  slots: makeSlots(65, {
    1: { status: 'ACTIVE', jurisdiction: 'GA', gameId: 'g101', barcodePrefix: '1417', gameName: '5X MONEY', price: 1, packSize: 300, packNumber: '0811101', basePackNumber: '0811101', startTicket: 0, currentTicket: 4, ticketsSold: 4, activatedAtIso: nowIso },
    2: { status: 'ACTIVE', jurisdiction: 'GA', gameId: 'g1650', barcodePrefix: '1650', gameName: 'RUBY RED TREASURES', price: 10, packSize: 30, packNumber: '0811202', basePackNumber: '0811202', startTicket: 0, currentTicket: 0, ticketsSold: 0, activatedAtIso: nowIso }
  }),
  inStockInventory: [], soldOutThisShift: [], partialTakeOuts: [],
  shiftHistory: [], dayReports: [], dayReportCorrections: [], customGames: [], auditTrail: [], integrityOverrides: [], serverRevision: 1, lastSavedAt: nowIso
}, null, 2));

const scChk1 = computeScCheckDigit('048601');
const scChk2 = computeScCheckDigit('048602');
fs.writeFileSync(path.join(dataDir, 'pos_state_store_sc_re23.json'), JSON.stringify({
  storeId: 'store_sc_re23', storeName: 'SC ReActive Store', lotteryJurisdiction: 'SC', lotteryState: 'SC',
  totalBoxes: 65, settingsTotalBoxes: 65, settingsReportEmails: ['scre23@example.invalid'],
  shiftStatus: 'IN_PROGRESS', shiftNumber: 1, shiftId: 'sh_sc_re23_1', shiftStartedAt: nowIso,
  slots: makeSlots(65, {
    1: { status: 'ACTIVE', jurisdiction: 'SC', gameId: 'sc1703', barcodePrefix: '1703', gameName: 'Mighty Jumbo Bucks', price: 10, packSize: 30, packNumber: '048601', basePackNumber: '048601', checkDigit: scChk1, scCheckDigitVerified: true, startTicket: 0, currentTicket: 4, ticketsSold: 4, activatedAtIso: nowIso },
    2: { status: 'ACTIVE', jurisdiction: 'SC', gameId: 'sc1703', barcodePrefix: '1703', gameName: 'Mighty Jumbo Bucks', price: 10, packSize: 30, packNumber: '048602', basePackNumber: '048602', checkDigit: scChk2, scCheckDigitVerified: true, startTicket: 0, currentTicket: 0, ticketsSold: 0, activatedAtIso: nowIso }
  }),
  inStockInventory: [], soldOutThisShift: [], partialTakeOuts: [],
  shiftHistory: [], dayReports: [], dayReportCorrections: [], customGames: [], auditTrail: [], integrityOverrides: [], serverRevision: 1, lastSavedAt: nowIso
}, null, 2));

const r29GaSlots = makeSlots(15, {
  1: { status: 'ACTIVE', jurisdiction: 'GA', gameId: 'g101', barcodePrefix: '1417', gameName: '5X MONEY', price: 1, packSize: 300, packNumber: '0011011', basePackNumber: '0011011', startTicket: 0, currentTicket: 11, ticketsSold: 11, activatedAtIso: nowIso },
  2: { status: 'ACTIVE', jurisdiction: 'GA', gameId: 'g104', barcodePrefix: '1891', gameName: 'HIT 100', price: 2, packSize: 150, packNumber: '0022024', basePackNumber: '0022024', startTicket: 0, currentTicket: 5, ticketsSold: 5, activatedAtIso: nowIso },
  3: { status: 'ACTIVE', jurisdiction: 'GA', gameId: 'g109', barcodePrefix: '1898', gameName: 'CROSS WORD', price: 3, packSize: 100, packNumber: '0033037', basePackNumber: '0033037', startTicket: 0, currentTicket: 4, ticketsSold: 4, activatedAtIso: nowIso },
  4: { status: 'ACTIVE', jurisdiction: 'GA', gameId: 'g111', barcodePrefix: '1899', gameName: 'LUCKY 7S', price: 5, packSize: 60, packNumber: '0044042', basePackNumber: '0044042', startTicket: 0, currentTicket: 3, ticketsSold: 3, activatedAtIso: nowIso },
  5: { status: 'ACTIVE', jurisdiction: 'GA', gameId: 'g115', barcodePrefix: '1422', gameName: '50X MONEY', price: 10, packSize: 30, packNumber: '0055055', basePackNumber: '0055055', startTicket: 0, currentTicket: 2, ticketsSold: 2, activatedAtIso: nowIso },
  6: { status: 'ACTIVE', jurisdiction: 'GA', gameId: 'g118', barcodePrefix: '1423', gameName: '100X MONEY', price: 20, packSize: 15, packNumber: '0066068', basePackNumber: '0066068', startTicket: 0, currentTicket: 1, ticketsSold: 1, activatedAtIso: nowIso },
  7: { status: 'ACTIVE', jurisdiction: 'GA', gameId: 'g121', barcodePrefix: '1881', gameName: 'GRANT 50', price: 30, packSize: 10, packNumber: '0077071', basePackNumber: '0077071', startTicket: 0, currentTicket: 0, ticketsSold: 0, activatedAtIso: nowIso },
  8: { status: 'ACTIVE', jurisdiction: 'GA', gameId: 'g124', barcodePrefix: '1890', gameName: 'CASH 500000 $', price: 50, packSize: 18, packNumber: '0088084', basePackNumber: '0088084', startTicket: 0, currentTicket: 1, ticketsSold: 1, activatedAtIso: nowIso },
  9: { status: 'ACTIVE', jurisdiction: 'GA', gameId: 'g1908', barcodePrefix: '1908', gameName: 'BULLDOG BUCKS', price: 5, packSize: 60, packNumber: '0099097', basePackNumber: '0099097', startTicket: 0, currentTicket: 0, ticketsSold: 0, activatedAtIso: nowIso },
  10: { status: 'ACTIVE', jurisdiction: 'GA', gameId: 'g1910', barcodePrefix: '1910', gameName: 'JUMBO BREW BUCKS', price: 2, packSize: 150, packNumber: '0016625', basePackNumber: '0016625', startTicket: 0, currentTicket: 10, ticketsSold: 10, activatedAtIso: nowIso },
  11: { status: 'SOLD_OUT', isSoldOut: true, jurisdiction: 'GA', gameId: 'g1910', barcodePrefix: '1910', gameName: 'JUMBO BREW BUCKS', price: 2, packSize: 150, packNumber: '0016624', basePackNumber: '0016624', startTicket: 11, currentTicket: 150, ticketsSold: 139, activatedAtIso: nowIso }
});
fs.writeFileSync(path.join(dataDir, 'pos_state_store_r29_ga.json'), JSON.stringify({
  storeId: 'store_r29_ga', storeName: 'GA Rule29 OptionB Store', lotteryJurisdiction: 'GA', lotteryState: 'GA',
  totalBoxes: 15, settingsTotalBoxes: 15, settingsReportEmails: ['r29ga@example.invalid'],
  shiftStatus: 'IN_PROGRESS', shiftNumber: 1, shiftId: 'sh_r29_ga_1', shiftStartedAt: nowIso,
  slots: r29GaSlots,
  soldOutThisShift: [{ boxNumber: 11, gameId: 'g1910', gameName: 'JUMBO BREW BUCKS', barcodePrefix: '1910', price: 2, packSize: 150, packNumber: '0016624', basePackNumber: '0016624', jurisdiction: 'GA', startTicket: 11, closeTicket: 150, ticketsSold: 139, salesAmount: 278, isSoldOut: true, soldAt: '11:00 AM' }],
  inStockInventory: [], partialTakeOuts: [], shiftHistory: [], dayReports: [], dayReportCorrections: [], customGames: [], auditTrail: [], integrityOverrides: [], serverRevision: 1, lastSavedAt: nowIso
}, null, 2));

const makeR29ScSlot = (boxNumber, gameId, pre, nm, pr, sz, pk, cur) => {
  const chk = computeScCheckDigit(pk);
  return { status: 'ACTIVE', jurisdiction: 'SC', gameId, barcodePrefix: pre, gameName: nm, price: pr, packSize: sz, packNumber: pk, basePackNumber: pk, checkDigit: chk, packCombined: `${pk}-${chk}`, scCheckDigitVerified: true, startTicket: 0, currentTicket: cur, ticketsSold: cur, activatedAtIso: nowIso };
};
const r29ScSlots = makeSlots(15, {
  1: makeR29ScSlot(1, 'sc1646', '1646', 'Money Roll', 1, 300, '020101', 9),
  2: makeR29ScSlot(2, 'sc1665', '1665', 'Double Play', 2, 150, '020102', 6),
  3: makeR29ScSlot(3, 'sc1676', '1676', 'Crossword Cash', 3, 100, '020103', 4),
  4: makeR29ScSlot(4, 'sc1677', '1677', 'Ruby 7s', 5, 60, '020104', 3),
  5: makeR29ScSlot(5, 'sc1703', '1703', 'Mighty Jumbo Bucks', 10, 30, '020105', 2),
  6: makeR29ScSlot(6, 'sc1646', '1646', 'Money Roll', 1, 300, '020106', 0),
  7: makeR29ScSlot(7, 'sc1703', '1703', 'Mighty Jumbo Bucks', 10, 30, '048373', 4),
  8: makeR29ScSlot(8, 'sc1703', '1703', 'Mighty Jumbo Bucks', 10, 30, '020108', 1),
  9: makeR29ScSlot(9, 'sc1713', '1713', 'Carolina Riches', 20, 15, '020109', 1),
  10: makeR29ScSlot(10, 'sc1703', '1703', 'Mighty Jumbo Bucks', 10, 30, '048371', 1)
});
fs.writeFileSync(path.join(dataDir, 'pos_state_store_r29_sc.json'), JSON.stringify({
  storeId: 'store_r29_sc', storeName: 'SC Rule29 OptionB Store', lotteryJurisdiction: 'SC', lotteryState: 'SC',
  totalBoxes: 15, settingsTotalBoxes: 15, settingsReportEmails: ['r29sc@example.invalid'],
  shiftStatus: 'IN_PROGRESS', shiftNumber: 1, shiftId: 'sh_r29_sc_1', shiftStartedAt: nowIso,
  slots: r29ScSlots,
  soldOutThisShift: [], inStockInventory: [], partialTakeOuts: [], shiftHistory: [], dayReports: [], dayReportCorrections: [], customGames: [], auditTrail: [], integrityOverrides: [], serverRevision: 1, lastSavedAt: nowIso
}, null, 2));

await new Promise(res => brevoSrv.listen(0, '127.0.0.1', res));
const brevoPort = brevoSrv.address().port;
const port = await getFreePort();
const baseUrl = `http://127.0.0.1:${port}`;
const srv = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
  cwd: ROOT,
  env: {
    ...process.env,
    DATA_DIR: dataDir, PORT: String(port), HOST: '127.0.0.1',
    NODE_ENV: 'test', IS_TEST_BACKEND: 'true', ALLOW_JSON_ONLY_STORAGE: 'true',
    DB_HOST: '127.0.0.1', DB_PORT: '1', DB_NAME: 'jackpotlo_test',
    MAIL_PROVIDER: 'brevo', BREVO_API_KEY: 'mock-test-key', BREVO_API_URL: `http://127.0.0.1:${brevoPort}/v3/smtp/email`,
    MAIL_FROM_EMAIL: 'noreply@example.invalid', MAIL_FROM_NAME: 'LottoTrack Test',
    OWNER_REPORT_COPY_EMAIL: 'owner-copy@example.invalid',
    PUBLIC_SITE_URL: baseUrl
  },
  stdio: 'ignore'
});

async function apiLogin(id, pw) {
  const r = await fetch(`${baseUrl}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ identifier: id, password: pw }) });
  const d = await r.json();
  assert.equal(r.ok && Boolean(d.token), true, `login failed for ${id}`);
  return d.token;
}

async function openBrowser(url) {
  const cdpPort = await getFreePort();
  const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'lotto-lock-chr-'));
  const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${prof}`, '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--window-size=1440,900', 'about:blank'], { stdio: 'ignore' });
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
  await send('Page.navigate', { url });
  return { chrome, ws, prof, send, evalJs };
}

async function signInBrowser(cdp, user, pw, expectedStoreId) {
  assert.equal(await waitFor(() => cdp.evalJs(`Boolean(document.getElementById('signin-identifier'))`), 20000), true, '/signin form mounted');
  await cdp.evalJs(`(() => {
    const s = (id, v) => { const el = document.getElementById(id); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); };
    s('signin-identifier', ${JSON.stringify(user)});
    s('signin-password', ${JSON.stringify(pw)});
    document.getElementById('btn-signin-submit')?.click() || document.querySelector('form')?.requestSubmit();
  })()`);
  assert.equal(await waitFor(() => cdp.evalJs(`typeof window.processScannedBarcode === 'function' && window.state?.storeId === ${JSON.stringify(expectedStoreId)}`), 20000), true, `entered POS for ${expectedStoreId}`);
  await sleep(400);
}

let gaBrowser = null;
let scBrowser = null;
try {
  assert.equal(await waitFor(async () => (await fetch(`${baseUrl}/api/health`)).ok, 15000), true);
  const adminTok = await apiLogin('admin', adminPw);
  const gaTok = await apiLogin('gaowner', gaPw);
  const gaCashTok = await apiLogin('gacash', gaCashPw);
  const pendTok = await apiLogin('gapend', gaPw);
  const mailTok = await apiLogin('gamail', gaPw);

  // ==================== API RULES (12, 13, 15, 16, 17, 18) ====================

  await test('Rule 16: Admin test stores exist (isTestStore:true); real client store blocks admin writes (403 READ_ONLY_CLIENT_STORE)', async () => {
    const stRes = await (await fetch(`${baseUrl}/api/admin/stores`, { headers: { Authorization: `Bearer ${adminTok}` } })).json();
    const list = stRes.stores || stRes.data || [];
    const testGa = list.find(s => s.storeId === 'store_admin_test_ga');
    const testSc = list.find(s => s.storeId === 'store_admin_test_sc');
    assert.ok(testGa && testGa.isTestStore, 'store_admin_test_ga must exist with isTestStore:true');
    assert.ok(testSc && testSc.isTestStore, 'store_admin_test_sc must exist with isTestStore:true');

    const wRes = await fetch(`${baseUrl}/api/sync-pos-state?storeId=store_ga_lock`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminTok}`, 'x-store-id': 'store_ga_lock' },
      body: JSON.stringify({ storeId: 'store_ga_lock', deviceId: 'adm_ro', state: gaInitialState })
    });
    assert.equal(wRes.status, 403);
    assert.equal((await wRes.json()).code, 'READ_ONLY_CLIENT_STORE');
  });

  await test('Rule 18: Clear Data is disabled (403 CLEAR_DATA_DISABLED)', async () => {
    const r = await fetch(`${baseUrl}/api/clear-pos-state?storeId=store_ga_lock`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${gaTok}`, 'x-store-id': 'store_ga_lock' },
      body: JSON.stringify({ storeId: 'store_ga_lock' })
    });
    assert.equal(r.status, 403);
    assert.equal((await r.json()).code, 'CLEAR_DATA_DISABLED');
  });

  await test('Rule 12: Retailer Auth PENDING blocks new sales/activations (403 RETAILER_AUTH_REQUIRED) but allows save-shift-report', async () => {
    const blockR = await fetch(`${baseUrl}/api/sync-pos-state?storeId=store_ga_pend`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${pendTok}`, 'x-store-id': 'store_ga_pend' },
      body: JSON.stringify({
        storeId: 'store_ga_pend', deviceId: 'd_pend',
        state: {
          storeId: 'store_ga_pend', lotteryJurisdiction: 'GA', shiftStatus: 'IN_PROGRESS', shiftId: 'sh_gap_1', shiftNumber: 1, shiftStartedAt: nowIso,
          slots: makeSlots(65, { 1: { status: 'ACTIVE', gameId: 'g1417', packNumber: '0123456', price: 1, packSize: 300, startTicket: 0, currentTicket: 5, ticketsSold: 5 } }),
          inStockInventory: [], soldOutThisShift: [], partialTakeOuts: [], shiftHistory: []
        }
      })
    });
    assert.equal(blockR.status, 403);
    assert.equal((await blockR.json()).code, 'RETAILER_AUTH_REQUIRED');

    const closeR = await fetch(`${baseUrl}/api/save-shift-report`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${pendTok}`, 'x-store-id': 'store_ga_pend' },
      body: JSON.stringify({ storeId: 'store_ga_pend', shiftNumber: 1, totalTicketsSold: 0, totalSalesRevenue: 0, slots: [] })
    });
    assert.notEqual(closeR.status, 403, `save-shift-report must not be blocked with 403 when Retailer Auth is PENDING (got ${closeR.status})`);
  });

  await test('Rule 13 & 17: Cashier gets 400 on blank-reason correction, 200 on valid correction; STALE_SHIFT rejected', async () => {
    const curGaState = (await (await fetch(`${baseUrl}/api/load-pos-state?storeId=store_ga_lock`, {
      headers: { Authorization: `Bearer ${gaTok}`, 'x-store-id': 'store_ga_lock' }
    })).json()).state;
    const blankCashCorr = await fetch(`${baseUrl}/api/sync-pos-state?storeId=store_ga_lock`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${gaCashTok}`, 'x-store-id': 'store_ga_lock' },
      body: JSON.stringify({
        storeId: 'store_ga_lock', deviceId: 'd_cash',
        state: { ...curGaState, dayReportCorrections: [{ id: 'c_blank', date: '2026-12-19', boxNumber: 9, packNumber: '0999999', reason: '   ', newOpen: 0, newClose: 5, newSold: 5, newAmount: 50 }] }
      })
    });
    assert.equal(blankCashCorr.status, 400);
    assert.equal((await blankCashCorr.json()).code, 'REASON_REQUIRED');

    const corrCash = await fetch(`${baseUrl}/api/sync-pos-state?storeId=store_ga_lock`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${gaCashTok}`, 'x-store-id': 'store_ga_lock' },
      body: JSON.stringify({
        storeId: 'store_ga_lock', deviceId: 'd_cash',
        state: { ...curGaState, dayReportCorrections: [{ id: 'c1', date: '2026-12-19', boxNumber: 9, packNumber: '0999999', reason: 'cashier verified stub', newOpen: 0, newClose: 5, newSold: 5, newAmount: 50 }] }
      })
    });
    assert.equal(corrCash.status, 200, 'Cashier correction with written reason must succeed 200');

    const staleR = await fetch(`${baseUrl}/api/sync-pos-state?storeId=store_ga_lock`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${gaTok}`, 'x-store-id': 'store_ga_lock' },
      body: JSON.stringify({ storeId: 'store_ga_lock', deviceId: 'd_old', state: { ...gaInitialState, shiftId: 'sh_ga_nov1', shiftStartedAt: '2026-11-01T10:00:00.000Z', shiftNumber: 13 } })
    });
    assert.equal(staleR.status, 409);
    assert.equal((await staleR.json()).code, 'STALE_SHIFT');

    const badClose = {
      ...gaInitialState, shiftStatus: 'SHIFT_ENDED',
      slots: makeSlots(65, { 31: { status: 'ACTIVE', gameId: 'g1688', gameName: 'Bulldog', price: 5, packNumber: '0018902', packSize: 60, startTicket: 0, currentTicket: 5, ticketsSold: 5 } })
    };
    const resCashBlank = await fetch(`${baseUrl}/api/sync-pos-state?storeId=store_ga_lock`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${gaCashTok}`, 'x-store-id': 'store_ga_lock' },
      body: JSON.stringify({ storeId: 'store_ga_lock', deviceId: 'd_cash', state: { ...badClose, integrityOverrides: [{ id: 'ov_bad', type: 'OPEN_LOWER_THAN_LAST_CLOSE', boxNumber: 31, packNumber: '0018902', shiftId: 'sh_ga_dec22', reason: '   ' }] } })
    });
    assert.equal(resCashBlank.status, 400);
    assert.equal((await resCashBlank.json()).code, 'REASON_REQUIRED');
  });

  await test('Rule 15: End Shift sync queues & delivers real email via mock Brevo outbox once (deduped)', async () => {
    const mailCountForStore = () => mockEmails.filter(m => String(m?.body?.subject || '').includes('GA Mail Store')).length;
    const beforeCount = mailCountForStore();
    const mailState = {
      storeId: 'store_ga_mail', storeName: 'GA Mail Store', lotteryJurisdiction: 'GA', lotteryState: 'GA',
      shiftStatus: 'SHIFT_ENDED', shiftId: 'sh_mail_1', shiftNumber: 1, shiftStartedAt: nowIso,
      date: '2026-12-22', reportDate: '2026-12-22', totalTicketsSold: 10, totalSalesRevenue: 100,
      onlineSales: 0, cashes: 0, onlineCashes: 0, drawerFloat: 200, actualCashCounted: 300,
      settingsReportEmails: ['gam@example.invalid'],
      slots: [makeSlot(1, { status: 'ACTIVE', gameId: 'g1417', gameName: '5X Money', barcodePrefix: '1417', packNumber: '0100011', price: 10, packSize: 30, startTicket: 0, currentTicket: 10, scannedInEndShift: true, jurisdiction: 'GA' })],
      soldOutThisShift: [], inStockInventory: [], partialTakeOuts: [], shiftHistory: [], dayReportCorrections: []
    };
    const r1 = await fetch(`${baseUrl}/api/sync-pos-state?storeId=store_ga_mail`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${mailTok}`, 'x-store-id': 'store_ga_mail' },
      body: JSON.stringify({ storeId: 'store_ga_mail', deviceId: 'mail_dev_1', state: mailState })
    });
    assert.equal(r1.status, 200, `mail sync failed: ${await r1.clone().text()}`);
    assert.equal(await waitFor(async () => mailCountForStore() >= beforeCount + 2, 6000, 100), true, 'Expected recipient + owner copy mock Brevo emails');
    const afterFirst = mailCountForStore();
    await fetch(`${baseUrl}/api/sync-pos-state?storeId=store_ga_mail`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${mailTok}`, 'x-store-id': 'store_ga_mail' },
      body: JSON.stringify({ storeId: 'store_ga_mail', deviceId: 'mail_dev_1', state: { ...mailState, serverRevision: 1 } })
    });
    await sleep(500);
    assert.equal(mailCountForStore(), afterFirst, 'Duplicate shift close must not resend email');
  });

  // ==================== BROWSER E2E: GA STORE ====================

  gaBrowser = await openBrowser(`${baseUrl}/signin`);
  await signInBrowser(gaBrowser, 'gaowner', gaPw, 'store_ga_lock');

  await test('Rule 14 (GA): 1-second duplicate guard shows "Same scan, ignored"', async () => {
    await gaBrowser.evalJs(`window.processScannedBarcode('1417-0627562-010')`);
    await sleep(100);
    await gaBrowser.evalJs(`window.processScannedBarcode('1417-0627562-010')`);
    const text = await gaBrowser.evalJs(`(window.__lastToast || '') + ' ' + (document.getElementById('toastContainer')?.textContent || '')`);
    assert.match(text, /Same scan, ignored/i, `Expected duplicate guard toast, got ${JSON.stringify(text)}`);
    await sleep(1100);
  });

  await test('Rule 3 (GA browser): non-lottery 9007 shows NOT_TICKET_MSG; SC ticket shows restored WRONG STATE message', async () => {
    const scBar = `1689-149582-${computeScCheckDigit('149582')}-023`;
    const beforeCount = await gaBrowser.evalJs(`(window.state.inStockInventory?.length || 0) + (window.state.slots.filter(s => s.status === 'ACTIVE').length)`);
    for (const bad of ['9007-099013-137 (162)', '9007099013137162']) {
      await gaBrowser.evalJs(`window.processScannedBarcode(${JSON.stringify(bad)})`);
      await sleep(200);
      const st = await gaBrowser.evalJs(`({
        sbOpen: Boolean(document.getElementById('setBoxModal')?.open),
        detOpen: Boolean(document.getElementById('setTicketDetailsModal')?.open),
        title: document.getElementById('scanActionTitle')?.textContent || '',
        msg: document.getElementById('lastScanDisplay')?.textContent || '',
        toast: window.__lastToast || '',
        count: (window.state.inStockInventory?.length || 0) + (window.state.slots.filter(s => s.status === 'ACTIVE').length)
      })`);
      assert.equal(st.sbOpen, false, `GA must not open #setBoxModal for ${bad}`);
      assert.equal(st.detOpen, false, `GA must not open #setTicketDetailsModal for ${bad}`);
      assert.ok(`${st.title} ${st.msg} ${st.toast}`.includes(NOT_TICKET_MSG), `Expected NOT_TICKET_MSG for ${bad}, got ${JSON.stringify(st)}`);
      assert.equal(st.count, beforeCount, `Nothing saved for ${bad}`);
      await sleep(1100);
    }
    await gaBrowser.evalJs(`window.processScannedBarcode(${JSON.stringify(scBar)})`);
    await sleep(200);
    const ws = await gaBrowser.evalJs(`({
      sbOpen: Boolean(document.getElementById('setBoxModal')?.open),
      detOpen: Boolean(document.getElementById('setTicketDetailsModal')?.open),
      title: document.getElementById('scanActionTitle')?.textContent || '',
      msg: document.getElementById('lastScanDisplay')?.textContent || '',
      toast: window.__lastToast || '',
      count: (window.state.inStockInventory?.length || 0) + (window.state.slots.filter(s => s.status === 'ACTIVE').length)
    })`);
    assert.equal(ws.sbOpen, false);
    assert.equal(ws.detOpen, false);
    assert.ok(!`${ws.title} ${ws.msg}`.includes('Wrong barcode.'), `Wrong-state SC ticket must NOT say Wrong barcode: ${JSON.stringify(ws)}`);
    assert.match(`${ws.title} ${ws.msg} ${ws.toast}`, /South Carolina.*Georgia|Invalid Ticket/i);
    assert.equal(ws.count, beforeCount);
    await sleep(1100);
  });

  await test('Rule 1 (GA IN_PROGRESS): scanning truly sold-out pack opens #updateSoldOutTicketModal recovery flow (not dead-end)', async () => {
    await gaBrowser.evalJs(`window.processScannedBarcode('1650-0112233-005')`);
    await sleep(250);
    const info = await gaBrowser.evalJs(`({ open: Boolean(document.getElementById('updateSoldOutTicketModal')?.open), q: document.getElementById('soldOutModalQuestion')?.textContent || '' })`);
    assert.equal(info.open, true, 'Must open #updateSoldOutTicketModal');
    assert.match(info.q, /add this Ticket back into New Shift/i);
    await gaBrowser.evalJs(`document.getElementById('btnSoldOutNo')?.click()`);
    await sleep(1100);
  });

  await test('Rule 5 (GA): closing #setBoxModal (IN_PROGRESS) or #endShiftNewBookPopup (SCANNING_END_SHIFT) with X without a box saves book to In-Stock with "Saved to In-Stock" toast', async () => {
    // 1) Normal shift (IN_PROGRESS): #setBoxModal + X saves to In-Stock with "Saved to In-Stock"
    await gaBrowser.evalJs(`(() => { window.state.shiftStatus = 'IN_PROGRESS'; window.__lastToast = ''; const tc = document.getElementById('toastContainer'); if (tc) tc.innerHTML = ''; })()`);
    await gaBrowser.evalJs(`window.processScannedBarcode('14170100011000')`);
    await waitFor(() => gaBrowser.evalJs(`Boolean(document.getElementById('setTicketDetailsModal')?.open)`), 5000);
    await gaBrowser.evalJs(`document.getElementById('btnTicketDetailsNext')?.click()`);
    await sleep(1100);
    await gaBrowser.evalJs(`window.processScannedBarcode('14170100011000')`);
    const opened5 = await waitFor(() => gaBrowser.evalJs(`Boolean(document.getElementById('setBoxModal')?.open)`), 5000);
    if (!opened5) {
      const dbg = await gaBrowser.evalJs(`({ title: document.getElementById('scanActionTitle')?.textContent, msg: document.getElementById('lastScanDisplay')?.textContent, detOpen: Boolean(document.getElementById('setTicketDetailsModal')?.open) })`);
      assert.fail(`#setBoxModal did not open: ${JSON.stringify(dbg)}`);
    }
    await gaBrowser.evalJs(`(() => { window.__lastToast = ''; const tc = document.getElementById('toastContainer'); if (tc) tc.innerHTML = ''; document.getElementById('closeSetBoxModalBtn')?.click(); })()`);
    await sleep(300);
    const resNormal = await gaBrowser.evalJs(`({
      closed: !document.getElementById('setBoxModal')?.open,
      saved: (window.state.inStockInventory || []).some(p => String(p.packNumber).includes('0100011')),
      toast: (window.__lastToast || '') + ' ' + (document.getElementById('toastContainer')?.textContent || '')
    })`);
    assert.equal(resNormal.closed, true, '#setBoxModal must close on X');
    assert.equal(resNormal.saved, true, 'Book must be saved to In-Stock on X/Cancel in IN_PROGRESS');
    assert.match(resNormal.toast, /Saved to In-Stock/i);
    await sleep(1100);

    // 2) Get Report phase (SCANNING_END_SHIFT): #endShiftNewBookPopup + clear box + X saves to In-Stock with "Saved to In-Stock"
    await gaBrowser.evalJs(`(() => { window.state.shiftStatus = 'SCANNING_END_SHIFT'; window.__lastToast = ''; const tc = document.getElementById('toastContainer'); if (tc) tc.innerHTML = ''; })()`);
    await gaBrowser.evalJs(`window.processScannedBarcode('14170100015000')`);
    const openedEs = await waitFor(() => gaBrowser.evalJs(`Boolean(document.getElementById('endShiftNewBookPopup')?.open)`), 5000);
    assert.equal(openedEs, true, '#endShiftNewBookPopup must open in SCANNING_END_SHIFT');
    await gaBrowser.evalJs(`(() => {
      const boxInp = document.getElementById('esNbSingleBoxInput');
      if (boxInp) { boxInp.value = ''; boxInp.dispatchEvent(new Event('input', { bubbles: true })); }
      window.__lastToast = '';
      const tc = document.getElementById('toastContainer'); if (tc) tc.innerHTML = '';
      document.getElementById('closeEsNbPopupBtn')?.click();
    })()`);
    await sleep(300);
    const resEndShift = await gaBrowser.evalJs(`({
      closed: !document.getElementById('endShiftNewBookPopup')?.open,
      savedItem: (window.state.inStockInventory || []).find(p => String(p.packNumber).includes('0100015')) || null,
      toast: (window.__lastToast || '') + ' ' + (document.getElementById('toastContainer')?.textContent || '')
    })`);
    assert.equal(resEndShift.closed, true, '#endShiftNewBookPopup must close on X');
    assert.ok(resEndShift.savedItem && resEndShift.savedItem.boxNumber === null, 'Unboxed book must be saved to In-Stock (boxNumber null) on X in SCANNING_END_SHIFT');
    assert.match(resEndShift.toast, /Saved to In-Stock/i);
    await gaBrowser.evalJs(`(() => { window.state.shiftStatus = 'IN_PROGRESS'; })()`);
    await sleep(1100);
  });

  await test('Rule 4 (GA): "Not in box" one-tap whole-book sale (no "Keep in stock" button, counted once)', async () => {
    await gaBrowser.evalJs(`window.processScannedBarcode('14170100022000')`);
    await waitFor(() => gaBrowser.evalJs(`Boolean(document.getElementById('setTicketDetailsModal')?.open)`), 5000);
    await gaBrowser.evalJs(`document.getElementById('btnTicketDetailsNext')?.click()`);
    await sleep(1100);
    await gaBrowser.evalJs(`window.processScannedBarcode('14170100022000')`);
    assert.equal(await waitFor(() => gaBrowser.evalJs(`Boolean(document.getElementById('setBoxModal')?.open)`), 5000), true);
    const ui = await gaBrowser.evalJs(`({
      label: document.getElementById('btnSetBoxFullBookSale')?.innerText || '',
      hasKeepBtn: Boolean(document.getElementById('btnSetBoxNotInBox'))
    })`);
    assert.match(ui.label, /Sell all/i);
    assert.equal(ui.hasKeepBtn, false, 'Separate Keep in stock button must stay removed');
    await gaBrowser.evalJs(`document.getElementById('btnSetBoxFullBookSale')?.click()`);
    await sleep(350);
    const after = await gaBrowser.evalJs(`({
      toast: (window.__lastToast || '') + ' ' + (document.getElementById('toastContainer')?.textContent || ''),
      rows: (window.state.soldOutThisShift || []).filter(r => r.isFullBookSale && String(r.packNumber).includes('0100022'))
    })`);
    assert.match(after.toast, /Pack sold:/i);
    assert.equal(after.rows.length, 1);
    assert.equal(after.rows[0].boxNumber, null);
    assert.equal(after.rows[0].ticketsSold, 300);
    await sleep(1100);
  });

  await test('Rule 1 & 2 (GA Amigo 13-box End Shift): all 13 boxes scan cleanly, quiet STALE_SOLDOUT_CONFLICT logged, server syncs 200, totals exact, nightly check stays quiet; orphan sold-out still opens recovery', async () => {
    await gaBrowser.evalJs(`(() => { window.state.shiftStatus = 'SCANNING_END_SHIFT'; window.renderHeaderAndMetrics?.(); window.renderDispenserRack?.(); })()`);
    await sleep(200);
    for (const item of expectedAmigoClose) {
      await gaBrowser.evalJs(`window.processScannedBarcode(${JSON.stringify(item.barcode)})`);
      await sleep(120);
      const st = await gaBrowser.evalJs(`({
        box: ${item.box},
        slot: window.state.slots.find(s => s.boxNumber === ${item.box}),
        title: document.getElementById('scanActionTitle')?.textContent || '',
        detOpen: Boolean(document.getElementById('setTicketDetailsModal')?.open)
      })`);
      assert.equal(st.detOpen, false, `Box ${item.box} must not open details modal`);
      assert.ok(!/ALREADY SOLD OUT/i.test(st.title), `Box ${item.box} must not hit dead-end ALREADY SOLD OUT (got ${st.title})`);
      assert.equal(st.slot.scannedInEndShift, true, `Box ${item.box} must be marked scannedInEndShift=true`);
      assert.equal(st.slot.ticketsSold, item.sold, `Box ${item.box} ticketsSold must equal ${item.sold} (got ${JSON.stringify(st.slot)}, scanTitle=${JSON.stringify(st.title)})`);
    }

    // Check STALE_SOLDOUT_CONFLICT logged for all 13 boxes
    const conflicts = await gaBrowser.evalJs(`(window.state.auditTrail || []).filter(a => a.action === 'STALE_SOLDOUT_CONFLICT')`);
    assert.equal(conflicts.length, 13, `Expected 13 STALE_SOLDOUT_CONFLICT audit entries, got ${conflicts.length}`);

    // Verify sum totals (excluding the 1 full-book sale row from Rule 4 test)
    const activeSum = await gaBrowser.evalJs(`(() => {
      const boxes = ${JSON.stringify(amigo13Boxes)};
      return boxes.reduce((acc, b) => {
        const s = window.state.slots.find(x => x.boxNumber === b);
        acc.t += Number(s.ticketsSold || 0);
        acc.r += Number(s.ticketsSold || 0) * Number(s.price || 0);
        return acc;
      }, { t: 0, r: 0 });
    })()`);
    assert.equal(activeSum.t, expectedTotalTickets);
    assert.equal(activeSum.r, expectedTotalRevenue);

    // Sync SHIFT_ENDED state to server using current serverRevision — server MUST accept 200 because existingSlotsOverride holds those 13 packs ACTIVE
    const finalState = await gaBrowser.evalJs(`window.state`);
    const latestSrv = await (await fetch(`${baseUrl}/api/load-pos-state?storeId=store_ga_lock`, { headers: { Authorization: `Bearer ${gaTok}`, 'x-store-id': 'store_ga_lock' } })).json();
    const closePayload = { ...finalState, serverRevision: latestSrv.state?.serverRevision ?? finalState.serverRevision, shiftStatus: 'SHIFT_ENDED' };
    const closeRes = await fetch(`${baseUrl}/api/sync-pos-state?storeId=store_ga_lock`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${gaTok}`, 'x-store-id': 'store_ga_lock' },
      body: JSON.stringify({ storeId: 'store_ga_lock', deviceId: 'ga_e2e_dev', state: closePayload })
    });
    assert.equal(closeRes.status, 200, `End Shift sync for 13 active Amigo boxes must succeed (got ${closeRes.status}: ${await closeRes.clone().text()})`);

    // Verify nightly integrity check does NOT warn or email for STALE_SOLDOUT_CONFLICT / sold-out-again packs
    const issues = checkStoreIntegrity('store_ga_lock', 'GA Lock Store', closePayload);
    assert.equal(issues.some(i => i.issueType === 'STALE_SOLDOUT_CONFLICT' || i.issueType === 'PACK_REAPPEARED_AFTER_CLOSED'), false);
    const mailBefore = mockEmails.length;
    await runNightlyIntegrityCheck({
      stores: [{ storeId: 'store_ga_lock', storeName: 'GA Lock Store' }],
      loadPosStateFn: async () => closePayload,
      sendMailFn: async (msg) => {
        await fetch(`http://127.0.0.1:${brevoPort}/v3/smtp/email`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(msg) });
        return { ok: true, messageId: 'night_1' };
      },
      dataDir,
      ownerCopyEmail: 'owner-copy@example.invalid'
    });
    assert.equal(
      mockEmails.slice(mailBefore).some(m => /STALE_SOLDOUT_CONFLICT|PACK_REAPPEARED_AFTER_CLOSED/i.test(JSON.stringify(m.body || {}))),
      false,
      'Nightly integrity check must not email STALE_SOLDOUT_CONFLICT or PACK_REAPPEARED_AFTER_CLOSED'
    );

    // Orphan truly sold-out pack scanned during End Shift MUST open recovery modal (never dead-end!)
    await sleep(1100);
    await gaBrowser.evalJs(`window.processScannedBarcode('1650-0112233-005')`);
    await sleep(250);
    const recOpen = await gaBrowser.evalJs(`Boolean(document.getElementById('updateSoldOutTicketModal')?.open)`);
    assert.equal(recOpen, true, 'End Shift scan of truly sold-out pack must open #updateSoldOutTicketModal');
    await gaBrowser.evalJs(`document.getElementById('btnSoldOutNo')?.click()`);
    await sleep(1100);
  });

  await test('Rule 20a (GA browser, replaces old 20a): Wrong ticket on scan shows LAST SCAN + voice, NO popup; nothing saved; manual Fix Position untouched', async () => {
    await gaBrowser.evalJs(`(() => {
      window.__r20Spoken = [];
      window.speechSynthesis.speak = (u) => {
        window.__r20Spoken.push({ text: String(u?.text || ''), volume: Number(u?.volume) });
        setTimeout(() => { try { u?.onend?.({}); } catch (_) {} }, 15);
      };
      window.state.shiftStatus = 'SCANNING_END_SHIFT';
      const b61 = window.state.slots.find(s => s.boxNumber === 61);
      b61.startTicket = 5; b61.currentTicket = 5; b61.ticketsSold = 0; b61.scannedInEndShift = false;
      window.renderDispenserRack?.();
    })()`);

    // 1) End Shift BEFORE_START on Box 61 (startTicket=5 -> scan #002)
    await gaBrowser.evalJs(`window.processScannedBarcode('1812-0627559-002')`);
    await sleep(250);
    const bs = await gaBrowser.evalJs(`({
      fixOpen: Boolean(document.getElementById('fixTicketPositionModal')?.open),
      anyOpen: Boolean(document.querySelector('dialog[open]')),
      yellow: document.getElementById('lastScanReadoutContainer')?.classList.contains('alert-yellow'),
      title: document.getElementById('scanActionTitle')?.textContent || '',
      msg: document.getElementById('lastScanDisplay')?.textContent || '',
      cur: window.state.slots.find(s => s.boxNumber === 61)?.currentTicket,
      scanned: window.state.slots.find(s => s.boxNumber === 61)?.scannedInEndShift,
      spoken: window.__r20Spoken.slice()
    })`);
    assert.equal(bs.fixOpen, false, 'GA End Shift before-start must NOT open #fixTicketPositionModal');
    assert.equal(bs.anyOpen, false, 'GA wrong ticket must open NO popup');
    assert.equal(bs.yellow, true, 'Must highlight LAST SCAN card yellow');
    assert.equal(bs.title, 'Wrong ticket number');
    assert.match(bs.msg, /Box 61.*#005.*#002/i);
    assert.equal(bs.cur, 5, 'Nothing wrong saved');
    assert.equal(bs.scanned, false);
    assert.ok(bs.spoken.some(u => u.text === 'Check the ticket for box 61.' && u.volume === 1), `Expected box voice at volume=1, got ${JSON.stringify(bs.spoken)}`);
    await sleep(1100);

    // 2) IN_PROGRESS OUT_OF_RANGE on Box 61 (10-ticket pack #000-#009 -> scan #015) + MISREAD merged/bracket
    await gaBrowser.evalJs(`(() => { window.__r20Spoken = []; window.state.shiftStatus = 'IN_PROGRESS'; window.renderDispenserRack?.(); })()`);
    await gaBrowser.evalJs(`window.processScannedBarcode('1812-0627559-015')`);
    await sleep(250);
    const oor = await gaBrowser.evalJs(`({
      anyOpen: Boolean(document.querySelector('dialog[open]')),
      yellow: document.getElementById('lastScanReadoutContainer')?.classList.contains('alert-yellow'),
      title: document.getElementById('scanActionTitle')?.textContent || '',
      msg: document.getElementById('lastScanDisplay')?.textContent || '',
      cur: window.state.slots.find(s => s.boxNumber === 61)?.currentTicket,
      spoken: window.__r20Spoken.slice()
    })`);
    assert.equal(oor.anyOpen, false, 'GA IN_PROGRESS out-of-range must open NO popup');
    assert.equal(oor.yellow, true);
    assert.equal(oor.title, 'Wrong ticket number');
    assert.match(oor.msg, /#000[-–]#009.*#015/i);
    assert.equal(oor.cur, 5);
    assert.ok(oor.spoken.some(u => u.text === 'Check the ticket for box 61.' && u.volume === 1));
    await sleep(1100);

    // 3) MISREAD merged burst (length > 21) -> NO popup, yellow LAST SCAN, nothing saved
    await gaBrowser.evalJs(`window.processScannedBarcode('1812062755900818120627559008')`);
    await sleep(250);
    const mis = await gaBrowser.evalJs(`({
      anyOpen: Boolean(document.querySelector('dialog[open]')),
      yellow: document.getElementById('lastScanReadoutContainer')?.classList.contains('alert-yellow'),
      title: document.getElementById('scanActionTitle')?.textContent || '',
      cur: window.state.slots.find(s => s.boxNumber === 61)?.currentTicket
    })`);
    assert.equal(mis.anyOpen, false, 'GA misread must open NO popup');
    assert.equal(mis.yellow, true);
    assert.equal(mis.title, 'Wrong ticket number');
    assert.equal(mis.cur, 5);
    await sleep(1100);

    // Valid follow-up scan in IN_PROGRESS clears alert banner and sets lastScanData.ticketNumber = 8 (slot unchanged until End Shift)
    await gaBrowser.evalJs(`window.processScannedBarcode('1812-0627559-008')`);
    await sleep(250);
    const okFollow = await gaBrowser.evalJs(`({
      yellow: document.getElementById('lastScanReadoutContainer')?.classList.contains('alert-yellow'),
      title: document.getElementById('scanActionTitle')?.textContent || '',
      cur: window.state.slots.find(s => s.boxNumber === 61)?.currentTicket,
      lastTkt: window.state.lastScanData?.ticketNumber
    })`);
    assert.equal(okFollow.yellow, false, 'Valid scan must clear yellow LAST SCAN error');
    assert.equal(okFollow.lastTkt, 8);
    assert.equal(okFollow.cur, 5);

    // Same valid scan in End Shift saves #008 and marks Box 61 scanned
    await sleep(1100);
    await gaBrowser.evalJs(`(() => { window.state.shiftStatus = 'SCANNING_END_SHIFT'; window.renderDispenserRack?.(); })()`);
    await gaBrowser.evalJs(`window.processScannedBarcode('1812-0627559-008')`);
    await sleep(250);
    assert.equal(await gaBrowser.evalJs(`window.state.slots.find(s => s.boxNumber === 61)?.currentTicket`), 8);
    assert.equal(await gaBrowser.evalJs(`window.state.slots.find(s => s.boxNumber === 61)?.scannedInEndShift`), true);
    await gaBrowser.evalJs(`(() => { window.state.shiftStatus = 'IN_PROGRESS'; window.renderDispenserRack?.(); })()`);

    // Manual Box Details -> #btnFixPosition still opens #fixTicketPositionModal outside scanning
    await gaBrowser.evalJs(`(() => { document.querySelector('.box-card[data-box="61"]')?.click(); })()`);
    await sleep(150);
    await gaBrowser.evalJs(`document.getElementById('btnFixPosition')?.click()`);
    await sleep(150);
    assert.equal(await gaBrowser.evalJs(`Boolean(document.getElementById('fixTicketPositionModal')?.open)`), true, 'Manual #btnFixPosition must still work outside scanning');
    await gaBrowser.evalJs(`document.getElementById('btnCancelFixTicketPos')?.click(); document.getElementById('boxAdjustModal')?.close?.();`);
    await sleep(150);
  });

  // ==================== BROWSER E2E: SC STORE ====================

  scBrowser = await openBrowser(`${baseUrl}/signin`);
  await signInBrowser(scBrowser, 'scowner', scPw, 'store_sc_lock');

  await test('Rule 3 (SC browser): GA ticket shows restored WRONG STATE message; UPC shows NOT_TICKET_MSG', async () => {
    await scBrowser.evalJs(`window.processScannedBarcode('1917-0037510-023')`);
    await sleep(200);
    const st = await scBrowser.evalJs(`({
      sbOpen: Boolean(document.getElementById('setBoxModal')?.open),
      detOpen: Boolean(document.getElementById('setTicketDetailsModal')?.open),
      msg: document.getElementById('lastScanDisplay')?.textContent || '',
      title: document.getElementById('scanActionTitle')?.textContent || '',
      toast: window.__lastToast || ''
    })`);
    assert.equal(st.sbOpen, false);
    assert.equal(st.detOpen, false);
    assert.ok(!`${st.title} ${st.msg}`.includes('Wrong barcode.'), `Wrong-state GA ticket must NOT say Wrong barcode: ${JSON.stringify(st)}`);
    assert.match(`${st.title} ${st.msg} ${st.toast}`, /Georgia.*South Carolina|Invalid Ticket/i, `Expected WRONG STATE in SC, got ${JSON.stringify(st)}`);
    await sleep(1100);

    await scBrowser.evalJs(`window.processScannedBarcode('012345678905')`);
    await sleep(200);
    const upc = await scBrowser.evalJs(`({
      msg: document.getElementById('lastScanDisplay')?.textContent || '',
      title: document.getElementById('scanActionTitle')?.textContent || '',
      toast: window.__lastToast || ''
    })`);
    assert.ok(`${upc.title} ${upc.msg} ${upc.toast}`.includes(NOT_TICKET_MSG), `Expected NOT_TICKET_MSG for UPC in SC, got ${JSON.stringify(upc)}`);
    await sleep(1100);
  });

  await test('Rule 1 (SC browser): already sold-out SC pack opens #updateSoldOutTicketModal (IN_PROGRESS & End Shift)', async () => {
    const soldBar = `1703-${scSoldOutPack}-${scSoldOutChk}-010`;
    await scBrowser.evalJs(`window.processScannedBarcode(${JSON.stringify(soldBar)})`);
    await sleep(250);
    assert.equal(await scBrowser.evalJs(`Boolean(document.getElementById('updateSoldOutTicketModal')?.open)`), true);
    await scBrowser.evalJs(`document.getElementById('btnSoldOutNo')?.click()`);
    await sleep(1100);
    await scBrowser.evalJs(`(() => { window.state.shiftStatus = 'SCANNING_END_SHIFT'; })()`);
    await scBrowser.evalJs(`window.processScannedBarcode(${JSON.stringify(soldBar)})`);
    await sleep(250);
    assert.equal(await scBrowser.evalJs(`Boolean(document.getElementById('updateSoldOutTicketModal')?.open)`), true);
    await scBrowser.evalJs(`document.getElementById('btnSoldOutNo')?.click()`);
    await sleep(1100);
  });

  await test('Rule 11 (SC inline Receive Book): uncatalogued SC game fills inline inside #receiveBookModernModal without stacking #setTicketDetailsModal', async () => {
    const chk = computeScCheckDigit('012345');
    const uncatSc = `1799-012345-${chk}-004 (055)`;
    await scBrowser.evalJs(`window.openReceiveBookModernModal?.(${JSON.stringify(uncatSc)})`);
    await sleep(350);
    const st = await scBrowser.evalJs(`({
      rbOpen: Boolean(document.getElementById('receiveBookModernModal')?.open),
      detOpen: Boolean(document.getElementById('setTicketDetailsModal')?.open),
      packVal: document.getElementById('rbPackInput')?.value || '',
      gidVal: document.getElementById('rbGidInput')?.value || ''
    })`);
    assert.equal(st.rbOpen, true, 'Receive Book modal must be open');
    assert.equal(st.detOpen, false, 'Details modal must NOT stack over Receive Book modal');
    assert.equal(st.packVal, '012345', '6-digit SC pack must fill inline');
    await scBrowser.evalJs(`document.getElementById('receiveBookModernModal')?.close?.()`);
    await sleep(1100);
  });

  await test('Rule 20a (SC browser, replaces old 20a): End Shift & shift wrong-ticket scans show LAST SCAN + voice, NO popup; nothing saved', async () => {
    const chkSc = computeScCheckDigit('048373');
    await scBrowser.evalJs(`(() => {
      window.__r20ScSpoken = [];
      window.speechSynthesis.speak = (u) => {
        window.__r20ScSpoken.push({ text: String(u?.text || ''), volume: Number(u?.volume) });
        setTimeout(() => { try { u?.onend?.({}); } catch (_) {} }, 15);
      };
      window.state.shiftStatus = 'SCANNING_END_SHIFT';
      const b1 = window.state.slots.find(s => s.boxNumber === 1);
      b1.startTicket = 10; b1.currentTicket = 10; b1.ticketsSold = 0; b1.scannedInEndShift = false;
      window.renderDispenserRack?.();
    })()`);

    // 1) Before start (#005 < #010) -> NO popup, yellow LAST SCAN, voice, nothing saved
    await scBrowser.evalJs(`window.processScannedBarcode(${JSON.stringify(`1703-048373-${chkSc}-005`)})`);
    await sleep(250);
    const scBs = await scBrowser.evalJs(`({
      anyOpen: Boolean(document.querySelector('dialog[open]')),
      yellow: document.getElementById('lastScanReadoutContainer')?.classList.contains('alert-yellow'),
      title: document.getElementById('scanActionTitle')?.textContent || '',
      msg: document.getElementById('lastScanDisplay')?.textContent || '',
      cur: window.state.slots.find(s => s.boxNumber === 1)?.currentTicket,
      scanned: window.state.slots.find(s => s.boxNumber === 1)?.scannedInEndShift,
      spoken: window.__r20ScSpoken.slice()
    })`);
    assert.equal(scBs.anyOpen, false, 'SC before-start must NOT open any popup');
    assert.equal(scBs.yellow, true);
    assert.equal(scBs.title, 'Wrong ticket number');
    assert.match(scBs.msg, /Box 1.*#010.*#005/i);
    assert.equal(scBs.cur, 10);
    assert.equal(scBs.scanned, false);
    assert.ok(scBs.spoken.some(u => u.text === 'Check the ticket for box 1.' && u.volume === 1));
    await sleep(1100);

    // 2) Continuous out of range (#045 on 30-pack #000-#029) -> NO popup, yellow LAST SCAN, nothing saved
    await scBrowser.evalJs(`window.__r20ScSpoken = []`);
    await scBrowser.evalJs(`window.processScannedBarcode(${JSON.stringify(`1703048373${chkSc}045`)})`);
    await sleep(250);
    const scOor = await scBrowser.evalJs(`({
      anyOpen: Boolean(document.querySelector('dialog[open]')),
      yellow: document.getElementById('lastScanReadoutContainer')?.classList.contains('alert-yellow'),
      title: document.getElementById('scanActionTitle')?.textContent || '',
      msg: document.getElementById('lastScanDisplay')?.textContent || '',
      cur: window.state.slots.find(s => s.boxNumber === 1)?.currentTicket,
      spoken: window.__r20ScSpoken.slice()
    })`);
    assert.equal(scOor.anyOpen, false, 'SC continuous out-of-range must NOT open any popup');
    assert.equal(scOor.yellow, true);
    assert.equal(scOor.title, 'Wrong ticket number');
    assert.match(scOor.msg, /#000[-–]#029.*#045/i);
    assert.equal(scOor.cur, 10);
    assert.ok(scOor.spoken.some(u => u.text === 'Check the ticket for box 1.' && u.volume === 1));
    await sleep(1100);

    // 3) Valid follow-up scan #014 clears error and completes Box 1 End Shift scan
    await scBrowser.evalJs(`window.processScannedBarcode(${JSON.stringify(`1703-048373-${chkSc}-014`)})`);
    await sleep(250);
    assert.equal(await scBrowser.evalJs(`document.getElementById('lastScanReadoutContainer')?.classList.contains('alert-yellow')`), false);
    assert.equal(await scBrowser.evalJs(`window.state.slots.find(s => s.boxNumber === 1)?.currentTicket`), 14);
    assert.equal(await scBrowser.evalJs(`window.state.slots.find(s => s.boxNumber === 1)?.scannedInEndShift`), true);
  });

  await test('Rule 21 (GA & SC cashier browsers): cashiers run authorizeDestructiveAction without PIN/block (reason required, Undo/audit/archive kept; Clear Box PIN untouched)', async () => {
    for (const cfg of [
      { jur: 'GA', user: 'gacash', sid: 'store_ga_lock', reason: 'GA cashier shift reset', boxReason: 'GA cashier discontinued' },
      { jur: 'SC', user: 'sccash', sid: 'store_sc_lock', reason: 'SC cashier shift reset', boxReason: 'SC cashier discontinued' }
    ]) {
      const cb = await openBrowser(`${baseUrl}/signin`);
      try {
        await signInBrowser(cb, cfg.user, gaCashPw, cfg.sid);
        // Blank reason must be refused without executing
        await cb.evalJs(`(() => {
          window.state.shiftStatus = 'IN_PROGRESS';
          window.state.soldOutThisShift = [{ boxNumber: 55, packNumber: '999001', gameName: 'Test', price: 1, packSize: 10, startTicket: 0, closeTicket: 10, ticketsSold: 10, isSoldOut: true, jurisdiction: ${JSON.stringify(cfg.jur)} }];
          window.prompt = () => '   ';
          document.getElementById('btnResetOptionSales')?.click();
        })()`);
        await sleep(200);
        assert.equal(await cb.evalJs(`window.state.soldOutThisShift.length`), 1, `${cfg.jur}: blank reason must block cashier reset`);
        assert.equal(await cb.evalJs(`Boolean(document.getElementById('managerApprovalModal')?.open)`), false, `${cfg.jur}: must NOT open PIN modal`);

        // Valid reason executes with audit log & Undo; no PIN, no block
        await cb.evalJs(`(() => {
          window.prompt = () => ${JSON.stringify(cfg.reason)};
          document.getElementById('btnResetOptionSales')?.click();
        })()`);
        await sleep(250);
        const rst = await cb.evalJs(`({
          mgrOpen: Boolean(document.getElementById('managerApprovalModal')?.open),
          soldOutLen: (window.state.soldOutThisShift || []).length,
          toast: window.__lastToast || '',
          audit: (window.state.auditTrail || []).find(a => a.action === 'RESET_SHIFT_SALES' && a.reason === ${JSON.stringify(cfg.reason)})
        })`);
        assert.equal(rst.mgrOpen, false);
        assert.equal(rst.soldOutLen, 0);
        assert.ok(!rst.toast.includes('Please call the owner'), `${cfg.jur}: cashier must not be blocked`);
        assert.ok(rst.audit && rst.audit.reason === cfg.reason && rst.audit.actor, `${cfg.jur}: audit log must capture cashier actor & reason`);

        // Undo restores soldOutThisShift
        await cb.evalJs(`document.getElementById('undoActionBtn')?.click()`);
        await sleep(200);
        assert.equal(await cb.evalJs(`(window.state.soldOutThisShift || []).length`), 1, `${cfg.jur}: Undo must still restore after cashier reset`);

        // Also test #btnSetCountZero Clear Box still uses #managerApprovalModal PIN (untouched)
        if (cfg.jur === 'GA') {
          await cb.evalJs(`(() => {
            const firstBox = document.querySelector('.box-card[data-box], .dispenser-card');
            firstBox?.click();
          })()`);
          await sleep(200);
          await cb.evalJs(`document.getElementById('btnSetCountZero')?.click()`);
          await sleep(200);
          assert.equal(await cb.evalJs(`Boolean(document.getElementById('managerApprovalModal')?.open)`), true, 'Clear Box #btnSetCountZero PIN must stay untouched');
          await cb.evalJs(`document.getElementById('cancelManagerApprBtn')?.click()`);
        }
      } finally {
        try { cb.ws?.close(); } catch (_) {}
        try { cb.chrome?.kill('SIGKILL'); } catch (_) {}
        await sleep(250);
        try { fs.rmSync(cb.prof, { recursive: true, force: true }); } catch (_) {}
      }
    }
  });

  await test('Rule 22 (GA & SC + real store copies): Auto-send switch defaults ON, filters automatic Shift/Day emails, keeps OWNER_REPORT_COPY_EMAIL always & hidden', async () => {
    // Test on real read-only copies of server_data Amigo (GA) & Anish (SC) plus split ON/OFF state
    for (const sample of [
      { file: 'pos_state_store_amigo.json', storeId: 'store_amigo', fallback: 'amigo-fallback@example.invalid' },
      { file: 'pos_state_store_anish.json', storeId: 'store_anish', fallback: 'anish-fallback@example.invalid' }
    ]) {
      const srcPath = path.join(ROOT, 'server_data', sample.file);
      assert.equal(fs.existsSync(srcPath), true, `Missing real store copy ${sample.file}`);
      const copied = JSON.parse(fs.readFileSync(srcPath, 'utf8'));
      assert.equal(copied.settingsReportEmailAutoSend, undefined, `${sample.file} real copy starts with no Auto-send switch map`);
      const existingEmails = Array.isArray(copied.settingsReportEmails) && copied.settingsReportEmails.length > 0
        ? copied.settingsReportEmails
        : [copied.reportEmail || sample.fallback];
      assert.ok(existingEmails.length >= 1);

      // Copy into temp DATA_DIR and run real server resolveReportRecipients + Auto-send OFF against real Amigo & Anish state shapes
      const realTestDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lotto-r22-real-'));
      try {
        fs.writeFileSync(path.join(realTestDir, 'admin_state.json'), JSON.stringify({
          admins: [],
          stores: [
            { storeId: sample.storeId, storeName: copied.storeName || sample.storeId, reportEmail: sample.fallback, lotteryJurisdiction: sample.storeId === 'store_anish' ? 'SC' : 'GA' }
          ],
          storeUsers: [], storeSessions: []
        }));
        fs.writeFileSync(path.join(realTestDir, sample.file), JSON.stringify(copied));
        const copyOut = execFileSync(process.execPath, ['--input-type=module', '-e', `
          import assert from 'node:assert/strict';
          import fs from 'node:fs';
          import path from 'node:path';
          const s = await import('./server.js');
          const base = JSON.parse(fs.readFileSync(path.join(process.env.DATA_DIR, process.env.REAL_COPY_FILE), 'utf8'));
          const sid = process.env.REAL_COPY_SID;
          // Owner answer, 31 Dec 2026 (Rule 46): Anish's old settings.targetEmails is Amigo's email, so it must never be used
          const foreign = sid === 'store_anish' ? String(base.settings?.targetEmails || '').trim().toLowerCase() : '';
          const em = (Array.isArray(base.settingsReportEmails) && base.settingsReportEmails[0]) || base.reportEmail || (foreign ? '' : base.settings?.targetEmails) || process.env.REAL_COPY_FB;
          const allDef = s.resolveReportRecipients(sid, base);
          assert.ok(allDef.includes(String(em).trim().toLowerCase()), 'real copy defaults existing email ON');
          assert.ok(allDef.includes('owner-copy@example.invalid'), 'real copy includes owner copy');
          if (foreign) assert.equal(allDef.includes(foreign), false, 'the email of another store is never used');
          const oneOff = { ...base, settingsReportEmails: [em], settingsReportEmailAutoSend: { [String(em).trim().toLowerCase()]: false } };
          assert.deepEqual(s.resolveReportRecipients(sid, oneOff), ['owner-copy@example.invalid']);
          assert.ok(s.resolveReportRecipients(sid, oneOff, null, { includeDisabledAutoSend: true }).includes(String(em).trim().toLowerCase()));
        `], {
          cwd: ROOT,
          env: {
            ...process.env,
            NO_SERVER_LISTEN: 'true',
            DATA_DIR: realTestDir,
            REAL_COPY_FILE: sample.file,
            REAL_COPY_SID: sample.storeId,
            REAL_COPY_FB: sample.fallback,
            IS_TEST_BACKEND: 'true',
            ALLOW_JSON_ONLY_STORAGE: 'true',
            DB_HOST: '127.0.0.1',
            DB_PORT: '1',
            DB_NAME: 'jackpotlo_test',
            OWNER_REPORT_COPY_EMAIL: 'owner-copy@example.invalid'
          },
          encoding: 'utf8'
        });
        assert.ok(copyOut !== null);
      } finally {
        fs.rmSync(realTestDir, { recursive: true, force: true });
      }
    }

    // Exercise live isolated HTTP GA & SC Auto-send switch lock
    for (const cfg of [
      { storeId: 'store_ga_mail', user: 'gamail', pw: gaPw, emails: ['gam-on@example.invalid', 'gam-off@example.invalid'], shiftNo: 42 },
      { storeId: 'store_sc_lock', user: 'scowner', pw: scPw, emails: ['scm-on@example.invalid', 'scm-off@example.invalid'], shiftNo: 42 }
    ]) {
      const lRes = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: cfg.user, password: cfg.pw })
      });
      const tok = (await lRes.json()).token;
      const cur = await (await fetch(`${baseUrl}/api/load-pos-state?storeId=${cfg.storeId}`, {
        headers: { Authorization: `Bearer ${tok}`, 'x-store-id': cfg.storeId }
      })).json();
      const beforeMail = mockEmails.length;
      const syncRes = await fetch(`${baseUrl}/api/sync-pos-state?storeId=${cfg.storeId}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}`, 'x-store-id': cfg.storeId },
        body: JSON.stringify({
          storeId: cfg.storeId,
          deviceId: `rule22_${cfg.storeId}`,
          state: {
            ...cur.state,
            shiftStatus: 'SHIFT_ENDED',
            shiftNumber: cfg.shiftNo,
            shiftEndedAt: '2026-12-22T06:15:00.000Z',
            settingsReportEmails: cfg.emails,
            settingsReportEmailAutoSend: { [cfg.emails[0]]: true, [cfg.emails[1]]: false },
            slots: [makeSlot(1, { status: 'ACTIVE', gameId: 'g1417', gameName: 'Test Game', barcodePrefix: '1417', packNumber: cfg.storeId.includes('sc') ? '048373' : '0100011', price: 5, packSize: 30, startTicket: 0, currentTicket: 3, scannedInEndShift: true, jurisdiction: cfg.storeId.includes('sc') ? 'SC' : 'GA' })]
          }
        })
      });
      assert.equal(syncRes.status, 200);
      assert.equal(await waitFor(async () => mockEmails.length >= beforeMail + 2, 6000, 100), true);
      await sleep(300);
      const sent = mockEmails.slice(beforeMail).map(m => m.body?.to?.[0]?.email).sort();
      assert.deepEqual(sent, [cfg.emails[0], 'owner-copy@example.invalid'].sort(), `${cfg.storeId}: Rule 22 must email ON + owner copy only`);

      const stJson = await (await fetch(`${baseUrl}/api/reports/email-status?storeId=${cfg.storeId}`, {
        headers: { Authorization: `Bearer ${tok}`, 'x-store-id': cfg.storeId }
      })).json();
      assert.equal((stJson.latestShift?.recipients || []).some(r => r.recipient === 'owner-copy@example.invalid'), false, 'OWNER_REPORT_COPY_EMAIL hidden from store');

      // Manual send-email works for the OFF email
      const mBefore = mockEmails.length;
      const rMan = await fetch(`${baseUrl}/api/reports/send-email`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}`, 'x-store-id': cfg.storeId },
        body: JSON.stringify({ reportType: 'SHIFT', shiftNumber: cfg.shiftNo, targetEmail: cfg.emails[1] })
      });
      assert.equal(rMan.status, 200);
      assert.equal(await waitFor(async () => mockEmails.slice(mBefore).some(m => m.body?.to?.[0]?.email === cfg.emails[1]), 6000, 100), true);
    }
  });

  await test('Rule 24 (GA & SC browsers): Voice guidance, LAST SCAN card updates, error replacement, and bright non-covering modal overlay', async () => {
    const chkSc48373 = computeScCheckDigit('048373');
    const chkSc48400 = computeScCheckDigit('048400');

    for (const cfg of [
      { jur: 'GA', cdp: gaBrowser, b2Scan: '1417-0627503-016', b2Dup: '1417-0627503-013', b2Next: '1417-0627503-017', bHighScan: '1417-0627562-017', highBox: 62 },
      { jur: 'SC', cdp: scBrowser, b2Scan: `1703-048373-${chkSc48373}-016`, b2Dup: `1703-048373-${chkSc48373}-013`, b2Next: `1703-048373-${chkSc48373}-017`, bHighScan: `1703-048400-${chkSc48400}-003`, highBox: 5 }
    ]) {
      // Spy on speechSynthesis.speak + setup clean active boxes for End Shift sequence
      await cfg.cdp.evalJs(`(() => {
        const origCancel = window.speechSynthesis.cancel.bind(window.speechSynthesis);
        try { origCancel(); } catch (_) {}
        try {
          Object.defineProperty(window.speechSynthesis, 'speaking', { get: () => false, configurable: true });
        } catch (_) {}
        window.__r24Spoken = [];
        window.speechSynthesis.speak = (u) => {
          window.__r24Spoken.push(String(u?.text || ''));
          setTimeout(() => { try { u?.onend?.({}); } catch (_) {} }, 15);
        };
        window.speechSynthesis.cancel = () => { try { origCancel(); } catch (_) {} };
        window.state.shiftStatus = 'IN_PROGRESS';
        window.state.shiftId = 'sh_r24_' + ${JSON.stringify(cfg.jur)} + '_' + Date.now();
        window.state.shiftStartedAt = new Date().toISOString();
        window.state.shiftNumber = Number(window.state.shiftNumber || 2) + 1;
        window.state.lastScanData = null;
        if (${JSON.stringify(cfg.jur)} === 'SC') {
          const b1 = window.state.slots.find(s => s.boxNumber === 1);
          b1.startTicket = 10; b1.currentTicket = 15; b1.ticketsSold = 5; b1.scannedInEndShift = false;
          const b5 = window.state.slots.find(s => s.boxNumber === 5);
          b5.status = 'ACTIVE'; b5.jurisdiction = 'SC'; b5.gameId = 'sc1703'; b5.barcodePrefix = '1703';
          b5.gameName = 'Mighty Jumbo Bucks'; b5.price = 10; b5.packSize = 30;
          b5.packNumber = '048400'; b5.basePackNumber = '048400'; b5.checkDigit = ${JSON.stringify(chkSc48400)};
          b5.startTicket = 0; b5.currentTicket = 1; b5.ticketsSold = 1; b5.scannedInEndShift = false;
          b5.activatedAtIso = new Date().toISOString();
        } else {
          const b3 = window.state.slots.find(s => s.boxNumber === 3);
          if (b3) { b3.startTicket = 10; b3.currentTicket = 15; b3.ticketsSold = 5; }
          const b62 = window.state.slots.find(s => s.boxNumber === 62);
          if (b62) { b62.currentTicket = 15; }
          for (const s of window.state.slots) {
            if (s.status === 'ACTIVE') s.scannedInEndShift = false;
          }
        }
        window.saveState?.(window.state, null, { skipSync: true });
        window.renderHeaderAndMetrics?.();
        window.renderDispenserRack?.();
        window.renderSlotsRibbon?.();
      })()`);
      await sleep(1150);

      // 1) Normal shift scan stays silent and stamps LAST SCAN · <time>
      await cfg.cdp.evalJs(`(() => { window.__r24Spoken = []; })()`);
      await cfg.cdp.evalJs(`window.processScannedBarcode(${JSON.stringify(cfg.b2Scan)})`);
      await sleep(250);
      const norm = await cfg.cdp.evalJs(`({
        spoken: window.__r24Spoken.slice(),
        micro: document.querySelector('#lastScanReadoutContainer .last-scan-micro-label')?.textContent || '',
        yellow: document.getElementById('lastScanReadoutContainer')?.classList.contains('alert-yellow')
      })`);
      assert.equal(norm.spoken.length, 0, `${cfg.jur}: normal scan must be silent`);
      assert.match(norm.micro, /^LAST SCAN · \d{1,2}:\d{2}\s?(AM|PM)$/i);
      assert.equal(norm.yellow, false);

      // 2) Shift same-ticket re-scan >= 1s speaks "This ticket is already scanned." once + amber card, 0 extra sold
      await sleep(1150);
      const soldBeforeDup = await cfg.cdp.evalJs(`window.state.slots.reduce((a, s) => a + (Number(s.ticketsSold) || 0), 0)`);
      await cfg.cdp.evalJs(`(() => { window.__r24Spoken = []; })()`);
      await cfg.cdp.evalJs(`window.processScannedBarcode(${JSON.stringify(cfg.b2Dup)})`);
      await sleep(250);
      const dupSt = await cfg.cdp.evalJs(`({
        spoken: window.__r24Spoken.slice(),
        title: document.getElementById('scanActionTitle')?.textContent || '',
        sub: document.getElementById('lastScanDisplay')?.textContent || '',
        yellow: document.getElementById('lastScanReadoutContainer')?.classList.contains('alert-yellow'),
        sold: window.state.slots.reduce((a, s) => a + (Number(s.ticketsSold) || 0), 0)
      })`);
      assert.deepEqual(dupSt.spoken, ['This ticket is already scanned.'], `${cfg.jur}: shift duplicate voice`);
      assert.equal(dupSt.title, 'This ticket is already scanned');
      assert.equal(dupSt.sub, 'Nothing counted twice');
      assert.equal(dupSt.yellow, true);
      assert.equal(dupSt.sold, soldBeforeDup, `${cfg.jur}: same ticket must not count twice`);

      // 3) Bad barcode -> valid scan replaces amber card cleanly (error voice spoken once only)
      await sleep(1150);
      await cfg.cdp.evalJs(`(() => { window.__r24Spoken = []; })()`);
      await cfg.cdp.evalJs(`window.processScannedBarcode('012345678905')`);
      await sleep(250);
      assert.equal(await cfg.cdp.evalJs(`document.getElementById('lastScanReadoutContainer')?.classList.contains('alert-yellow')`), true);
      const errCountAfterBad = await cfg.cdp.evalJs(`window.__r24Spoken.length`);
      assert.ok(errCountAfterBad >= 1);
      await sleep(1150);
      await cfg.cdp.evalJs(`window.processScannedBarcode(${JSON.stringify(cfg.b2Next)})`);
      await sleep(300);
      const recovered = await cfg.cdp.evalJs(`({
        yellow: document.getElementById('lastScanReadoutContainer')?.classList.contains('alert-yellow'),
        micro: document.querySelector('#lastScanReadoutContainer .last-scan-micro-label')?.textContent || '',
        spokenLen: window.__r24Spoken.length
      })`);
      assert.equal(recovered.yellow, false, `${cfg.jur}: good scan must clear alert-yellow immediately`);
      assert.match(recovered.micro, /^LAST SCAN · /);
      assert.equal(recovered.spokenLen, errCountAfterBad, `${cfg.jur}: good scan must not replay old error voice`);

      // 4) End Shift: scan highest active box with remaining boxes unscanned -> left voice + amber card; then re-scan already-scanned box -> Next, box N.
      await sleep(1150);
      await cfg.cdp.evalJs(`(() => {
        window.__r24Spoken = [];
        window.state.shiftStatus = 'SCANNING_END_SHIFT';
        for (const s of window.state.slots) {
          if (s.status === 'ACTIVE') s.scannedInEndShift = false;
        }
        window.renderHeaderAndMetrics?.();
        window.renderDispenserRack?.();
        window.renderSlotsRibbon?.();
      })()`);
      await cfg.cdp.evalJs(`window.processScannedBarcode(${JSON.stringify(cfg.bHighScan)})`);
      await sleep(300);
      const highSt = await cfg.cdp.evalJs(`({
        spoken: window.__r24Spoken.slice(),
        title: document.getElementById('scanActionTitle')?.textContent || '',
        sub: document.getElementById('lastScanDisplay')?.textContent || '',
        yellow: document.getElementById('lastScanReadoutContainer')?.classList.contains('alert-yellow')
      })`);
      assert.equal(highSt.yellow, true, `${cfg.jur}: End Shift last box with unscanned boxes must warn amber`);
      assert.match(highSt.spoken.join(' '), /box(es)? left/i, `${cfg.jur}: End Shift last box must announce remaining boxes`);

      await sleep(1150);
      await cfg.cdp.evalJs(`(() => { window.__r24Spoken = []; })()`);
      await cfg.cdp.evalJs(`window.processScannedBarcode(${JSON.stringify(cfg.bHighScan)})`);
      await sleep(300);
      const rescanSt = await cfg.cdp.evalJs(`({
        spoken: window.__r24Spoken.slice(),
        title: document.getElementById('scanActionTitle')?.textContent || '',
        sub: document.getElementById('lastScanDisplay')?.textContent || '',
        yellow: document.getElementById('lastScanReadoutContainer')?.classList.contains('alert-yellow')
      })`);
      assert.equal(rescanSt.spoken[0], 'This box is already scanned.', `${cfg.jur}: first voice sentence must stay exact`);
      assert.match(rescanSt.spoken[1] || '', /^Next, box \d+\.$/, `${cfg.jur}: second sentence must say Next, box N.`);
      assert.equal(rescanSt.title, `Box ${cfg.highBox} is already scanned`);
      assert.match(rescanSt.sub, /^Nothing counted twice · Next: box \d+$/);
      assert.equal(rescanSt.yellow, true);

      // 5) Point C modal overlay: opening Inventory shows #lastScanModalOverlay bright without overlapping dialog
      await cfg.cdp.evalJs(`document.getElementById('tabUpdateInventory')?.click()`);
      await sleep(300);
      const modSt = await cfg.cdp.evalJs(`(() => {
        const dlg = document.getElementById('inventoryModal');
        const ov = document.getElementById('lastScanModalOverlay');
        const dr = dlg?.getBoundingClientRect();
        const or = ov?.getBoundingClientRect();
        return {
          dlgOpen: Boolean(dlg?.open),
          ovOpen: Boolean(ov?.matches(':popover-open')),
          placement: window.__lastScanModalPlacement || null,
          overlap: (dr && or && ov?.matches(':popover-open'))
            ? (dr.left < or.right && dr.right > or.left && dr.top < or.bottom && dr.bottom > or.top)
            : false
        };
      })()`);
      assert.equal(modSt.dlgOpen, true);
      assert.equal(modSt.ovOpen, true, `${cfg.jur}: #lastScanModalOverlay must be open above modal backdrop at 1440x900`);
      assert.equal(modSt.overlap, false, `${cfg.jur}: modal must not overlap #lastScanModalOverlay`);
      await cfg.cdp.evalJs(`document.getElementById('closeInventoryBtn')?.click()`);
      await sleep(200);
    }
  });

  await test('Rule 25 (unit & GA/SC browsers): every spoken utterance uses volume=1.0 and sfx sounds use safe max gain with limiter', async () => {
    const prevWin = globalThis.window;
    const prevUtt = globalThis.SpeechSynthesisUtterance;
    const spoken = [];
    const gains = [];
    const limiters = [];
    globalThis.SpeechSynthesisUtterance = class {
      constructor(t) { this.text = t; this.lang = ''; this.rate = 0; this.pitch = 0; this.volume = 0.25; this.voice = null; this.onend = null; this.onerror = null; }
    };
    class MockAudioCtx {
      constructor() { this.currentTime = 1.0; this.state = 'running'; this.destination = { id: 'dest' }; }
      createDynamicsCompressor() {
        const node = {
          threshold: { setValueAtTime: (v) => { node.t = v; } },
          knee: { setValueAtTime: (v) => { node.k = v; } },
          ratio: { setValueAtTime: (v) => { node.r = v; } },
          attack: { setValueAtTime: (v) => { node.a = v; } },
          release: { setValueAtTime: (v) => { node.rel = v; } },
          connect: (target) => { node.connectedTo = target; }
        };
        limiters.push(node);
        return node;
      }
      createOscillator() {
        return { type: 'sine', frequency: { setValueAtTime() {} }, connect() {}, start() {}, stop() {} };
      }
      createGain() {
        const g = {
          gain: {
            setValueAtTime: (v) => gains.push({ v, to: null, ref: g }),
            exponentialRampToValueAtTime() {}
          },
          connect: (target) => { g.connectedTo = target; }
        };
        return g;
      }
    }
    globalThis.window = {
      AudioContext: MockAudioCtx,
      speechSynthesis: {
        speaking: false,
        getVoices: () => [],
        cancel: () => {},
        speak: (u) => { spoken.push({ text: u.text, volume: u.volume, lang: u.lang, rate: u.rate }); }
      }
    };
    try {
      const { voice, sfx } = await import('../src/audio.js?r25=' + Date.now());
      sfx.ctx = null;
      sfx.outputNode = null;
      sfx.beep(); sfx.alert(); sfx.success(); sfx.chime(); sfx.keypad();
      assert.equal(limiters.length, 1, 'Safety peak limiter should be wired once on AudioContext');
      assert.equal(limiters[0].connectedTo, sfx.ctx.destination);
      assert.ok(gains.length >= 10);
      for (const g of gains) {
        assert.ok(g.v >= 0.65 && g.v <= 0.95, `Safe max gain must be in [0.65, 0.95], got ${g.v}`);
        assert.equal(g.ref.connectedTo, limiters[0], 'All sfx gains must route through peak limiter');
      }

      voice.speakStartScanning();
      voice.speakScanning();
      voice.speakRescan();
      voice.speakDuplicateError();
      voice.speakInventoryUpdated();
      voice.speakBoxPrompt();
      voice.speakBoxNumber(12);
      voice.speakEmptySlot();
      voice.speakReport();
      voice.speakUpdateInventory();
      voice.speakTicket();
      voice.speakEmptySlotCheck(1, 2, 3, [7, 12, 40]);
      voice.speakMissedTicketFixed();
      voice.speakReadyToSell(12);
      voice.speakBye();
      voice.speakHelp('Next, box 12.');
      assert.ok(spoken.length >= 19);
      for (const u of spoken) {
        assert.equal(u.volume, 1.0, `Expected utt.volume=1.0 for "${u.text}", got ${u.volume}`);
      }
    } finally {
      globalThis.window = prevWin;
      globalThis.SpeechSynthesisUtterance = prevUtt;
    }

    // Live GA & SC browser verification: every utterance passed to window.speechSynthesis.speak has volume === 1.0
    for (const cfg of [
      { jur: 'GA', cdp: gaBrowser, badScan: '012345678905' },
      { jur: 'SC', cdp: scBrowser, badScan: '012345678905' }
    ]) {
      await cfg.cdp.evalJs(`(() => {
        window.__r25Volumes = [];
        window.speechSynthesis.speak = (u) => {
          window.__r25Volumes.push({ text: String(u?.text || ''), volume: u?.volume });
          setTimeout(() => { try { u?.onend?.({}); } catch (_) {} }, 15);
        };
      })()`);
      await sleep(1100);
      await cfg.cdp.evalJs(`window.processScannedBarcode(${JSON.stringify(cfg.badScan)})`);
      await sleep(250);
      const vols = await cfg.cdp.evalJs(`window.__r25Volumes.slice()`);
      assert.ok(vols.length >= 1, `${cfg.jur}: expected live error voice`);
      for (const v of vols) {
        assert.equal(v.volume, 1, `${cfg.jur}: live utterance "${v.text}" must use volume=1.0 (got ${v.volume})`);
      }
    }
  });

  await test('Rule 17 Parity (GA & SC browsers + nightly email): Cashier and Owner see identical Shift Integrity Check; empty reason blocked; Cashier reason closes shift & emails owner copy', async () => {
    const inspectModal = `(() => {
      const dlg = document.getElementById('largeJumpConfirmModal');
      const wrap = document.getElementById('largeJumpReasonWrap');
      const confirmBtn = document.getElementById('btnConfirmLargeJump');
      const cancelBtn = document.getElementById('btnCancelLargeJump');
      return {
        open: Boolean(dlg?.open),
        msg: document.getElementById('largeJumpConfirmMsg')?.textContent?.trim() || '',
        reasonLabel: wrap?.querySelector('label')?.textContent?.trim() || '',
        reasonVisible: Boolean(wrap && getComputedStyle(wrap).display !== 'none'),
        confirmVisible: Boolean(confirmBtn && getComputedStyle(confirmBtn).display !== 'none'),
        confirmText: confirmBtn?.textContent?.trim() || '',
        cancelVisible: Boolean(cancelBtn && getComputedStyle(cancelBtn).display !== 'none')
      };
    })()`;

    // Seed a real closed shift on server for GA (Box 61 closeTicket=8) and SC (Box 1 closeTicket=12) AFTER earlier test shifts & BEFORE current shift
    const scTok = await apiLogin('scowner', scPw);
    const seedStartIso = new Date(Date.now() - 20000).toISOString();
    const seedEndIso = new Date(Date.now() - 10000).toISOString();
    const parityCurStartIso = new Date(Date.now() + 1000).toISOString();
    for (const seed of [
      {
        sid: 'store_ga_lock', tok: gaTok, histId: 'sh_r17_prev_ga',
        snap: { boxNumber: 10, status: 'ACTIVE', jurisdiction: 'GA', gameId: 'g1812', gameName: '$3,000 FESTIVE FRENZY', barcodePrefix: '1812', price: 30, packSize: 10, packNumber: '0627999', basePackNumber: '0627999', startTicket: 0, currentTicket: 8, closeTicket: 8, ticketsSold: 8, scannedInEndShift: true }
      },
      {
        sid: 'store_sc_lock', tok: scTok, histId: 'sh_r17_prev_sc',
        snap: { boxNumber: 10, status: 'ACTIVE', jurisdiction: 'SC', gameId: 'sc1703', gameName: 'Mighty Jumbo Bucks', barcodePrefix: '1703', price: 10, packSize: 30, packNumber: '048999', basePackNumber: '048999', checkDigit: computeScCheckDigit('048999'), startTicket: 0, currentTicket: 12, closeTicket: 12, ticketsSold: 12, scannedInEndShift: true }
      }
    ]) {
      const curS = await (await fetch(`${baseUrl}/api/load-pos-state?storeId=${seed.sid}`, { headers: { Authorization: `Bearer ${seed.tok}`, 'x-store-id': seed.sid } })).json();
      const baseHist = Array.isArray(curS.state?.shiftHistory) ? curS.state.shiftHistory : [];
      const resSeed = await fetch(`${baseUrl}/api/sync-pos-state?storeId=${seed.sid}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${seed.tok}`, 'x-store-id': seed.sid },
        body: JSON.stringify({
          storeId: seed.sid,
          deviceId: `seed_${seed.sid}`,
          state: {
            ...curS.state,
            shiftStartedAt: parityCurStartIso,
            serverRevision: curS.state?.serverRevision,
            shiftHistory: [...baseHist, {
              id: seed.histId, shiftId: seed.histId, shiftNumber: 99,
              startedAt: seedStartIso, endedAt: seedEndIso,
              slotsSnapshot: [seed.snap], soldOutSnapshot: []
            }]
          }
        })
      });
      assert.equal(resSeed.status, 200, `Seed history failed for ${seed.sid}`);
    }

    const gaOwnerSnapSetup = `(() => {
      document.querySelectorAll('dialog[open]').forEach(d => { try { d.close(); } catch (_) {} });
      window.state.shiftStatus = 'SCANNING_END_SHIFT';
      window.state.shiftStartedAt = ${JSON.stringify(parityCurStartIso)};
      window.state.integrityOverrides = [];
      window.state.soldOutThisShift = [];
      const hist = Array.isArray(window.state.shiftHistory) ? window.state.shiftHistory : [];
      if (!hist.some(h => h.shiftId === 'sh_r17_prev_ga')) {
        hist.push({
          id: 'sh_r17_prev_ga', shiftId: 'sh_r17_prev_ga', shiftNumber: 99,
          startedAt: ${JSON.stringify(seedStartIso)}, endedAt: ${JSON.stringify(seedEndIso)},
          slotsSnapshot: [{
            boxNumber: 10, status: 'ACTIVE', jurisdiction: 'GA', gameId: 'g1812', gameName: '$3,000 FESTIVE FRENZY', barcodePrefix: '1812',
            price: 30, packSize: 10, packNumber: '0627999', basePackNumber: '0627999',
            startTicket: 0, currentTicket: 8, closeTicket: 8, ticketsSold: 8, scannedInEndShift: true
          }],
          soldOutSnapshot: []
        });
        window.state.shiftHistory = hist;
      }
      for (const s of window.state.slots) {
        if (s.boxNumber === 10) {
          Object.assign(s, {
            status: 'ACTIVE', jurisdiction: 'GA', gameId: 'g1812', gameName: '$3,000 FESTIVE FRENZY', barcodePrefix: '1812',
            price: 30, packSize: 10, packNumber: '0627999', basePackNumber: '0627999',
            startTicket: 2, currentTicket: 5, ticketsSold: 3, scannedInEndShift: true, needsActivation: false, isSoldOut: false, isReturned: false
          });
        } else if (s.status === 'ACTIVE' || s.status === 'SOLD_OUT' || s.needsActivation) {
          Object.assign(s, {
            status: 'EMPTY', gameId: null, gameName: null, barcodePrefix: null, price: 0, packSize: 0,
            packNumber: null, basePackNumber: null, startTicket: 0, currentTicket: 0, ticketsSold: 0,
            scannedInEndShift: false, needsActivation: false, isSoldOut: false, isReturned: false
          });
        }
      }
      window.renderHeaderAndMetrics?.();
      window.renderDispenserRack?.();
    })()`;

    const scSetup = `(() => {
      document.querySelectorAll('dialog[open]').forEach(d => { try { d.close(); } catch (_) {} });
      window.state.shiftStatus = 'SCANNING_END_SHIFT';
      window.state.shiftStartedAt = ${JSON.stringify(parityCurStartIso)};
      window.state.integrityOverrides = [];
      window.state.soldOutThisShift = [];
      const hist = Array.isArray(window.state.shiftHistory) ? window.state.shiftHistory : [];
      if (!hist.some(h => h.shiftId === 'sh_r17_prev_sc')) {
        hist.push({
          id: 'sh_r17_prev_sc', shiftId: 'sh_r17_prev_sc', shiftNumber: 99,
          startedAt: ${JSON.stringify(seedStartIso)}, endedAt: ${JSON.stringify(seedEndIso)},
          slotsSnapshot: [{
            boxNumber: 10, status: 'ACTIVE', jurisdiction: 'SC', gameId: 'sc1703', gameName: 'Mighty Jumbo Bucks', barcodePrefix: '1703',
            price: 10, packSize: 30, packNumber: '048999', basePackNumber: '048999', checkDigit: ${JSON.stringify(computeScCheckDigit('048999'))},
            startTicket: 0, currentTicket: 12, closeTicket: 12, ticketsSold: 12, scannedInEndShift: true
          }],
          soldOutSnapshot: []
        });
        window.state.shiftHistory = hist;
      }
      for (const s of window.state.slots) {
        if (s.boxNumber === 10) {
          Object.assign(s, {
            status: 'ACTIVE', jurisdiction: 'SC', gameId: 'sc1703', gameName: 'Mighty Jumbo Bucks', barcodePrefix: '1703',
            price: 10, packSize: 30, packNumber: '048999', basePackNumber: '048999',
            checkDigit: ${JSON.stringify(computeScCheckDigit('048999'))},
            startTicket: 1, currentTicket: 4, ticketsSold: 3, scannedInEndShift: true, needsActivation: false, isSoldOut: false, isReturned: false
          });
        } else if (s.status === 'ACTIVE' || s.status === 'SOLD_OUT' || s.needsActivation) {
          Object.assign(s, {
            status: 'EMPTY', gameId: null, gameName: null, barcodePrefix: null, price: 0, packSize: 0,
            packNumber: null, basePackNumber: null, checkDigit: null, startTicket: 0, currentTicket: 0, ticketsSold: 0,
            scannedInEndShift: false, needsActivation: false, isSoldOut: false, isReturned: false
          });
        }
      }
      window.renderHeaderAndMetrics?.();
      window.renderDispenserRack?.();
    })()`;

    // Compare GA Owner vs GA Cashier UI identically, then verify Cashier empty reason blocked -> valid reason closes shift -> nightly email
    await gaBrowser.evalJs(gaOwnerSnapSetup);
    await gaBrowser.evalJs(`document.getElementById('mainShiftActionBtn')?.click()`);
    await sleep(300);
    const gaOwnerUi = await gaBrowser.evalJs(inspectModal);
    if (!gaOwnerUi.open) {
      const dbg = await gaBrowser.evalJs(`({ openIds: Array.from(document.querySelectorAll('dialog[open]')).map(d => d.id), shiftStatus: window.state.shiftStatus, btnText: document.getElementById('mainShiftBtnLabel')?.textContent, disabled: document.getElementById('mainShiftActionBtn')?.disabled })`);
      assert.fail(`GA Owner Shift Integrity Check must open: ${JSON.stringify(dbg)}`);
    }
    await gaBrowser.evalJs(`document.getElementById('btnCancelLargeJump')?.click()`);

    for (const cfg of [
      { jur: 'GA', user: 'gacash', sid: 'store_ga_lock', setup: gaOwnerSnapSetup, ownerUi: gaOwnerUi, box: 10, pack: '0627999', reason: 'GA cashier verified reopened pack after check' },
      { jur: 'SC', user: 'sccash', sid: 'store_sc_lock', setup: scSetup, ownerUi: null, box: 10, pack: '048999', reason: 'SC cashier verified pack re-opened cleanly' }
    ]) {
      let ownerUi = cfg.ownerUi;
      if (!ownerUi && cfg.jur === 'SC') {
        await scBrowser.evalJs(cfg.setup);
        await scBrowser.evalJs(`document.getElementById('mainShiftActionBtn')?.click()`);
        await sleep(300);
        ownerUi = await scBrowser.evalJs(inspectModal);
        assert.equal(ownerUi.open, true, 'SC Owner Shift Integrity Check must open');
        await scBrowser.evalJs(`document.getElementById('btnCancelLargeJump')?.click()`);
      }

      const cb = await openBrowser(`${baseUrl}/signin`);
      try {
        await signInBrowser(cb, cfg.user, gaCashPw, cfg.sid);
        await cb.evalJs(cfg.setup);
        await cb.evalJs(`document.getElementById('mainShiftActionBtn')?.click()`);
        await sleep(300);
        const cashUi = await cb.evalJs(inspectModal);
        assert.equal(cashUi.open, true, `${cfg.jur}: Shift Integrity Check must open for cashier`);
        assert.equal(cashUi.reasonLabel, 'Reason (required)');
        assert.equal(cashUi.reasonVisible, true);
        assert.equal(cashUi.confirmVisible, true);
        assert.equal(cashUi.confirmText, 'Override & Continue');
        assert.ok(!cashUi.msg.includes('Please call the owner'), `${cfg.jur}: must NOT tell cashier to call owner`);
        assert.deepEqual(cashUi, ownerUi, `${cfg.jur}: Cashier and Owner Shift Integrity Check UI must be identical`);

        // Blank reason stays blocked on UI
        await cb.evalJs(`(() => {
          const r = document.getElementById('largeJumpReasonInput');
          if (r) r.value = '   ';
          document.getElementById('btnConfirmLargeJump')?.click();
        })()`);
        await sleep(200);
        assert.equal(await cb.evalJs(`Boolean(document.getElementById('largeJumpConfirmModal')?.open)`), true, `${cfg.jur}: blank reason must keep modal open`);

        // Valid reason closes modal & records override with actor + role + timestamp + reason
        await cb.evalJs(`(() => {
          const r = document.getElementById('largeJumpReasonInput');
          if (r) r.value = ${JSON.stringify(cfg.reason)};
          document.getElementById('btnConfirmLargeJump')?.click();
        })()`);
        await sleep(300);
        assert.equal(await cb.evalJs(`Boolean(document.getElementById('largeJumpConfirmModal')?.open)`), false, `${cfg.jur}: written reason must proceed`);
        const ovRes = await cb.evalJs(`({
          endConfirmOpen: Boolean(document.getElementById('endShiftConfirmModal')?.open),
          ov: (window.state.integrityOverrides || []).find(o => Number(o.boxNumber) === ${cfg.box} && o.reason === ${JSON.stringify(cfg.reason)}),
          audit: (window.state.auditTrail || []).find(a => a.action === 'INTEGRITY_OVERRIDE' && Number(a.boxNumber) === ${cfg.box})
        })`);
        assert.equal(ovRes.endConfirmOpen, true, `${cfg.jur}: must advance to End Shift confirm after reason`);
        assert.ok(ovRes.ov && ovRes.ov.actor === cfg.user && String(ovRes.ov.role).toUpperCase() === 'CASHIER' && ovRes.ov.timestamp, `${cfg.jur}: override must log cashier actor, role & timestamp`);
        assert.ok(ovRes.audit && ovRes.audit.actor === cfg.user && String(ovRes.audit.role).toUpperCase() === 'CASHIER', `${cfg.jur}: auditTrail must record INTEGRITY_OVERRIDE`);
        await cb.evalJs(`document.getElementById('confCancelBtn')?.click()`);

        // Server /api/sync-pos-state accepts the Cashier's written override with 200 OK
        const cashStateSnap = await cb.evalJs(`window.state`);
        const cashTok = await apiLogin(cfg.user, gaCashPw);
        const srvCur = await (await fetch(`${baseUrl}/api/load-pos-state?storeId=${cfg.sid}`, { headers: { Authorization: `Bearer ${cashTok}`, 'x-store-id': cfg.sid } })).json();
        const ovSyncRes = await fetch(`${baseUrl}/api/sync-pos-state?storeId=${cfg.sid}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cashTok}`, 'x-store-id': cfg.sid },
          body: JSON.stringify({
            storeId: cfg.sid,
            deviceId: `cash_ov_${cfg.jur}`,
            state: {
              ...cashStateSnap,
              serverRevision: srvCur.state?.serverRevision ?? cashStateSnap.serverRevision,
              shiftStatus: 'SHIFT_ENDED'
            }
          })
        });
        assert.equal(ovSyncRes.status, 200, `${cfg.jur}: Cashier override sync must succeed 200 (got ${ovSyncRes.status}: ${await ovSyncRes.clone().text()})`);

        // Nightly integrity check detects INTEGRITY_OVERRIDE & emails owner copy with actor + reason + box/pack
        const ovIssues = checkStoreIntegrity(cfg.sid, `${cfg.jur} Lock Store`, cashStateSnap);
        assert.ok(ovIssues.some(i => i.issueType === 'INTEGRITY_OVERRIDE' && String(i.boxNumber) === String(cfg.box) && String(i.message || '').includes(cfg.reason)), `${cfg.jur}: checkStoreIntegrity must surface INTEGRITY_OVERRIDE`);

        const mBefore = mockEmails.length;
        const nRes = await runNightlyIntegrityCheck({
          stores: [{ storeId: cfg.sid, storeName: `${cfg.jur} Lock Store` }],
          loadPosStateFn: async () => cashStateSnap,
          sendMailFn: async (msg) => {
            await fetch(`http://127.0.0.1:${brevoPort}/v3/smtp/email`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(msg) });
            return { ok: true, messageId: `night_ov_${cfg.jur}` };
          },
          dataDir,
          ownerCopyEmail: 'owner-copy@example.invalid'
        });
        assert.equal(nRes.emailSent, true);
        const sentBody = JSON.stringify(mockEmails.slice(mBefore));
        assert.ok(sentBody.includes('INTEGRITY_OVERRIDE') && sentBody.includes(cfg.user) && sentBody.includes(cfg.reason), `${cfg.jur}: nightly email must include cashier actor & override reason`);
      } finally {
        try { cb.ws?.close(); } catch (_) {}
        try { cb.chrome?.kill('SIGKILL'); } catch (_) {}
        await sleep(250);
        try { fs.rmSync(cb.prof, { recursive: true, force: true }); } catch (_) {}
      }
    }
  });

  await test('Owner answer (23 Dec 2026) docs lock: Rule 2 & Rule 9 updated in OWNER_RULES.md; PACK_REAPPEARED_AFTER_CLOSED removed from runtime & nightly check', async () => {
    const rulesMd = fs.readFileSync(path.join(ROOT, 'docs', 'OWNER_RULES.md'), 'utf8');
    assert.ok(rulesMd.includes('Owner answer, 23 Dec 2026'), 'OWNER_RULES.md must record Owner answer, 23 Dec 2026');
    assert.ok(rulesMd.includes('`PACK_REAPPEARED_AFTER_CLOSED` removed everywhere') && rulesMd.includes('**LOCKED**'));
    const icSrc = fs.readFileSync(path.join(ROOT, 'src', 'server', 'integrityCheck.js'), 'utf8');
    assert.equal(icSrc.includes('PACK_REAPPEARED_AFTER_CLOSED'), false, 'integrityCheck.js must not emit PACK_REAPPEARED_AFTER_CLOSED');
  });

  await test('Amigo 13-box copy (Dec 14 & Dec 20 historical SOLD_OUT): End Shift -> Get Report -> Next Shift -> Get Report all succeed with NO popup, exact totals, 0 nightly alerts, history untouched', async () => {
    const saveShot = async (cdp, name) => {
      if (!process.env.SCREENSHOTS_DIR) return;
      fs.mkdirSync(process.env.SCREENSHOTS_DIR, { recursive: true });
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(process.env.SCREENSHOTS_DIR, name), Buffer.from(shot.data, 'base64'));
    };
    const br = await openBrowser(`${baseUrl}/signin`);
    try {
      await signInBrowser(br, 'amigo23', gaPw, 'store_amigo_23dec');
      // Shift 21: enter End Shift, scan all 13 active boxes, click Get Report -> confirm
      await br.evalJs(`document.getElementById('mainShiftActionBtn')?.click()`);
      await waitFor(() => br.evalJs(`window.state?.shiftStatus === 'SCANNING_END_SHIFT'`), 5000);
      for (const d of amigo23BoxDefs) {
        const bc = `${d.prefix}-${d.pack}-${String(d.close).padStart(3, '0')}`;
        await br.evalJs(`window.processScannedBarcode(${JSON.stringify(bc)})`);
        await sleep(80);
      }
      await sleep(1100);
      await br.evalJs(`document.getElementById('mainShiftActionBtn')?.click()`);
      await sleep(250);
      const preClose = await br.evalJs(`({
        jumpOpen: Boolean(document.getElementById('largeJumpConfirmModal')?.open),
        confOpen: Boolean(document.getElementById('endShiftConfirmModal')?.open)
      })`);
      assert.equal(preClose.jumpOpen, false, 'Amigo 13-box Get Report must NOT open Shift Integrity Check popup');
      assert.equal(preClose.confOpen, true, 'End Shift confirmation modal must open cleanly');
      await br.evalJs(`document.getElementById('confConfirmBtn')?.click()`);
      assert.equal(await waitFor(() => br.evalJs(`window.state?.shiftStatus === 'SHIFT_ENDED' && document.getElementById('shiftClosedReportSection')?.style.display !== 'none'`), 15000), true, 'Amigo Shift #21 report must finish without popup');

      const expShift1T = amigo23BoxDefs.reduce((s, d) => s + (d.close - d.start), 0);
      const expShift1Rev = amigo23BoxDefs.reduce((s, d) => s + (d.close - d.start) * d.price, 0);
      const rep1 = await br.evalJs(`({
        jumpOpen: Boolean(document.getElementById('largeJumpConfirmModal')?.open),
        totals: window.getShiftSalesTotals?.(),
        subTxt: document.getElementById('repDocSubtotal')?.textContent || '',
        conflicts: (window.state.auditTrail || []).filter(a => a.action === 'STALE_SOLDOUT_CONFLICT').length
      })`);
      assert.equal(rep1.jumpOpen, false);
      assert.equal(rep1.totals?.totalSold, expShift1T, `Shift 21 tickets must equal ${expShift1T}`);
      assert.equal(rep1.totals?.totalRevenue, expShift1Rev, `Shift 21 revenue must equal ${expShift1Rev}`);
      assert.ok(rep1.conflicts >= 13, `Expected >=13 quiet STALE_SOLDOUT_CONFLICT audit entries, got ${rep1.conflicts}`);
      await saveShot(br, '01-amigo-13box-shift-report-after.png');

      // Nightly check on saved server state must stay completely quiet for these 13 boxes
      const amTok = await apiLogin('amigo23', gaPw);
      const srv1 = await (await fetch(`${baseUrl}/api/load-pos-state?storeId=store_amigo_23dec`, { headers: { Authorization: `Bearer ${amTok}`, 'x-store-id': 'store_amigo_23dec' } })).json();
      assert.equal(checkStoreIntegrity('store_amigo_23dec', 'AMIGO FOOD MART (Copy)', srv1.state).some(i => i.issueType === 'PACK_REAPPEARED_AFTER_CLOSED' || i.issueType === 'STALE_SOLDOUT_CONFLICT'), false);

      // Start Next Shift (#22), scan 1 more ticket per box -> End Shift -> Get Report
      await br.evalJs(`document.getElementById('mainShiftActionBtn')?.click()`);
      assert.equal(await waitFor(() => br.evalJs(`window.state?.shiftStatus === 'IN_PROGRESS'`), 8000), true, 'Next Shift #22 must start cleanly');
      await br.evalJs(`document.getElementById('mainShiftActionBtn')?.click()`);
      await waitFor(() => br.evalJs(`window.state?.shiftStatus === 'SCANNING_END_SHIFT'`), 5000);
      const nextStepDefs = amigo23BoxDefs.map(d => ({ ...d, nextClose: d.close + 1 }));
      for (const d of nextStepDefs) {
        await br.evalJs(`window.processScannedBarcode(${JSON.stringify(`${d.prefix}-${d.pack}-${String(d.nextClose).padStart(3, '0')}`)})`);
        await sleep(80);
      }
      await sleep(1100);
      await br.evalJs(`document.getElementById('mainShiftActionBtn')?.click()`);
      await sleep(250);
      assert.equal(await br.evalJs(`Boolean(document.getElementById('largeJumpConfirmModal')?.open)`), false, 'Next shift must NOT open Shift Integrity Check popup');
      assert.equal(await br.evalJs(`Boolean(document.getElementById('endShiftConfirmModal')?.open)`), true);
      await br.evalJs(`document.getElementById('confConfirmBtn')?.click()`);
      assert.equal(await waitFor(() => br.evalJs(`window.state?.shiftStatus === 'SHIFT_ENDED' && document.getElementById('shiftClosedReportSection')?.style.display !== 'none'`), 15000), true, 'Next Shift #22 report must succeed');
      const expShift2Rev = nextStepDefs.reduce((s, d) => s + d.price, 0);
      const rep2 = await br.evalJs(`window.getShiftSalesTotals?.()`);
      assert.equal(rep2.totalSold, 13);
      assert.equal(rep2.totalRevenue, expShift2Rev);

      // Click Start Shift to archive Shift #22 cleanly to server & wait until synced to disk before verifying history
      await br.evalJs(`document.getElementById('mainShiftActionBtn')?.click()`);
      assert.equal(await waitFor(() => br.evalJs(`window.state?.shiftStatus === 'IN_PROGRESS' && (window.state.shiftHistory || []).length === ${JSON.parse(amigo23OriginalSoldSnapshot).prevCount + 2}`), 8000), true);
      await waitFor(async () => {
        const s = await (await fetch(`${baseUrl}/api/load-pos-state?storeId=store_amigo_23dec`, { headers: { Authorization: `Bearer ${amTok}`, 'x-store-id': 'store_amigo_23dec' } })).json();
        return (s?.state?.shiftHistory || []).length === JSON.parse(amigo23OriginalSoldSnapshot).prevCount + 2;
      }, 10000);

      // Verify old Dec 14 & Dec 20 SOLD_OUT history records on disk were NOT deleted, voided, or modified
      const diskAfter = JSON.parse(fs.readFileSync(path.join(dataDir, 'pos_state_store_amigo_23dec.json'), 'utf8'));
      const shDec20 = diskAfter.shiftHistory.find(h => h.shiftId === 'sh_amigo_dec20');
      const shDec14 = diskAfter.shiftHistory.find(h => h.shiftId === 'sh_amigo_dec14');
      assert.deepEqual(shDec20?.soldOutSnapshot, dec20SoldOuts, 'Dec 20 SOLD_OUT history records must stay untouched');
      assert.deepEqual(shDec14?.soldOutSnapshot, dec14SoldOuts, 'Dec 14 SOLD_OUT history records must stay untouched');
      assert.equal(diskAfter.shiftHistory.length, JSON.parse(amigo23OriginalSoldSnapshot).prevCount + 2, '2 new shifts appended cleanly with zero historical removals');
    } finally {
      try { br.ws?.close(); } catch (_) {}
      try { br.chrome?.kill('SIGKILL'); } catch (_) {}
      await sleep(200);
      try { fs.rmSync(br.prof, { recursive: true, force: true }); } catch (_) {}
    }
  });

  await test('GA & SC: Sold-Out -> Rule 1 still asks recovery -> Active Again (Same Shift & Next Shift) -> Counted accurately with NO popup; Open < Last Close STILL blocked', async () => {
    const saveShot = async (cdp, name) => {
      if (!process.env.SCREENSHOTS_DIR) return;
      fs.mkdirSync(process.env.SCREENSHOTS_DIR, { recursive: true });
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(process.env.SCREENSHOTS_DIR, name), Buffer.from(shot.data, 'base64'));
    };
    const cases = [
      {
        jur: 'GA', user: 'gare23', pw: gaPw, sid: 'store_ga_re23',
        b1: { pack: '0811101', prefix: '1417', price: 1, packSize: 300, makeBar: (t) => `1417-0811101-${String(t).padStart(3, '0')}` },
        b2: { pack: '0811202', prefix: '1650', price: 10, packSize: 30, makeBar: (t) => `1650-0811202-${String(t).padStart(3, '0')}` }
      },
      {
        jur: 'SC', user: 'scre23', pw: scPw, sid: 'store_sc_re23',
        b1: { pack: '048601', prefix: '1703', price: 10, packSize: 30, makeBar: (t) => `1703-048601-${scChk1}-${String(t).padStart(3, '0')}` },
        b2: { pack: '048602', prefix: '1703', price: 10, packSize: 30, makeBar: (t) => `1703-048602-${scChk2}-${String(t).padStart(3, '0')}` }
      }
    ];

    for (const c of cases) {
      const cb = await openBrowser(`${baseUrl}/signin`);
      try {
        await signInBrowser(cb, c.user, c.pw, c.sid);

        // 1) SAME SHIFT: Box 1 sells out, then Rule 1 recovery puts it back active at 004, closes Shift 1 at 010 -> NO popup, 10 tickets counted for Box 1 (+ Box 2 untouched 0)
        await cb.evalJs(`document.querySelector('.box-card[data-box="1"]')?.click()`);
        await waitFor(() => cb.evalJs(`Boolean(document.getElementById('boxAdjustModal')?.open)`), 5000);
        await cb.evalJs(`document.getElementById('btnMarkPackSoldOut')?.click()`);
        await sleep(250);
        assert.equal(await cb.evalJs(`window.state.slots.find(s => s.boxNumber === 1)?.status`), 'EMPTY', `${c.jur}: Box 1 emptied after Sold Out`);

        // Mark Box 2 Sold Out too in Shift 1 (000 -> packSize) so it sits in Shift 1 soldOutSnapshot for Next Shift test!
        await cb.evalJs(`document.querySelector('.box-card[data-box="2"]')?.click()`);
        await waitFor(() => cb.evalJs(`Boolean(document.getElementById('boxAdjustModal')?.open)`), 5000);
        await cb.evalJs(`document.getElementById('btnMarkPackSoldOut')?.click()`);
        await sleep(250);

        // Scan Box 1 pack again in SAME shift -> Rule 1 MUST open #updateSoldOutTicketModal -> confirm -> set position 004 -> assign Box 1
        await sleep(1100);
        await cb.evalJs(`window.processScannedBarcode(${JSON.stringify(c.b1.makeBar(4))})`);
        await sleep(250);
        assert.equal(await cb.evalJs(`Boolean(document.getElementById('updateSoldOutTicketModal')?.open)`), true, `${c.jur} Rule 1: scanning sold-out pack must open #updateSoldOutTicketModal`);
        await cb.evalJs(`document.getElementById('btnSoldOutYes')?.click()`);
        await sleep(200);
        await cb.evalJs(`(() => {
          document.getElementById('inputFixTicketPosition').value = '4';
          document.getElementById('btnConfirmFixTicketPos')?.click();
        })()`);
        await sleep(200);
        await cb.evalJs(`(() => {
          const bInp = document.getElementById('setBoxNumberInput');
          bInp.value = '1';
          bInp.dispatchEvent(new Event('input', { bubbles: true }));
          document.getElementById('btnSetBoxConfirm')?.click();
        })()`);
        await sleep(250);
        await cb.evalJs(`document.getElementById('btnSetBoxSuccessDone')?.click()`);
        await sleep(200);
        assert.equal(await cb.evalJs(`window.state.slots.find(s => s.boxNumber === 1)?.status`), 'ACTIVE', `${c.jur}: Box 1 must be ACTIVE after same-shift Rule 1 recovery`);

        // Close Shift 1: Box 1 opened at 000 and closes at 010 (10 sold, also the 4 before the put-back); Box 2 was Sold Out (0 -> packSize = 30 sold)
        await cb.evalJs(`document.getElementById('mainShiftActionBtn')?.click()`);
        await waitFor(() => cb.evalJs(`window.state?.shiftStatus === 'SCANNING_END_SHIFT'`), 5000);
        await sleep(1100);
        await cb.evalJs(`window.processScannedBarcode(${JSON.stringify(c.b1.makeBar(10))})`);
        await sleep(200);
        await cb.evalJs(`document.getElementById('mainShiftActionBtn')?.click()`);
        await sleep(250);
        assert.equal(await cb.evalJs(`Boolean(document.getElementById('largeJumpConfirmModal')?.open)`), false, `${c.jur} same-shift active-again must show NO Shift Integrity Check popup`);
        assert.equal(await cb.evalJs(`Boolean(document.getElementById('endShiftConfirmModal')?.open)`), true);
        await cb.evalJs(`document.getElementById('confConfirmBtn')?.click()`);
        assert.equal(await waitFor(() => cb.evalJs(`window.state?.shiftStatus === 'SHIFT_ENDED' && document.getElementById('shiftClosedReportSection')?.style.display !== 'none'`), 15000), true);
        const s1Tot = await cb.evalJs(`window.getShiftSalesTotals?.()`);
        const expS1T = 10 + c.b2.packSize;
        const expS1Rev = (10 * c.b1.price) + (c.b2.packSize * c.b2.price);
        assert.equal(s1Tot.totalSold, expS1T, `${c.jur} Shift 1 total tickets`);
        assert.equal(s1Tot.totalRevenue, expS1Rev, `${c.jur} Shift 1 total revenue`);
        if (c.jur === 'GA') await saveShot(cb, '02-ga-soldout-active-again-after.png');

        // 2) NEXT SHIFT: Start Shift 2, scan Box 2 pack (which is SOLD_OUT in Shift 1 history!), Rule 1 opens recovery, restore to Box 2 at 005, close at 015 -> NO popup, 10 tickets counted!
        await cb.evalJs(`document.getElementById('mainShiftActionBtn')?.click()`);
        assert.equal(await waitFor(() => cb.evalJs(`window.state?.shiftStatus === 'IN_PROGRESS' && window.state?.shiftNumber === 2`), 8000), true);

        await sleep(1100);
        await cb.evalJs(`window.processScannedBarcode(${JSON.stringify(c.b2.makeBar(5))})`);
        await sleep(250);
        assert.equal(await cb.evalJs(`Boolean(document.getElementById('updateSoldOutTicketModal')?.open)`), true, `${c.jur} Shift 2 Rule 1: scanning prior-shift sold-out pack must open #updateSoldOutTicketModal`);
        await cb.evalJs(`document.getElementById('btnSoldOutYes')?.click()`);
        await sleep(200);
        await cb.evalJs(`(() => {
          document.getElementById('inputFixTicketPosition').value = '5';
          document.getElementById('btnConfirmFixTicketPos')?.click();
        })()`);
        await sleep(200);
        await cb.evalJs(`(() => {
          const bInp = document.getElementById('setBoxNumberInput');
          bInp.value = '2';
          bInp.dispatchEvent(new Event('input', { bubbles: true }));
          document.getElementById('btnSetBoxConfirm')?.click();
        })()`);
        await sleep(250);
        await cb.evalJs(`document.getElementById('btnSetBoxSuccessDone')?.click()`);
        await sleep(200);
        assert.equal(await cb.evalJs(`window.state.slots.find(s => s.boxNumber === 2)?.status`), 'ACTIVE', `${c.jur}: Box 2 must be ACTIVE after Shift 2 Rule 1 recovery`);

        // Close Shift 2: Box 1 stays at 010 (0 sold), Box 2 moves 005 -> 015 (10 sold = 10 * price)
        await cb.evalJs(`document.getElementById('mainShiftActionBtn')?.click()`);
        await waitFor(() => cb.evalJs(`window.state?.shiftStatus === 'SCANNING_END_SHIFT'`), 5000);
        await sleep(1100);
        await cb.evalJs(`window.processScannedBarcode(${JSON.stringify(c.b1.makeBar(10))})`);
        await sleep(150);
        await cb.evalJs(`window.processScannedBarcode(${JSON.stringify(c.b2.makeBar(15))})`);
        await sleep(200);
        await cb.evalJs(`document.getElementById('mainShiftActionBtn')?.click()`);
        await sleep(250);
        assert.equal(await cb.evalJs(`Boolean(document.getElementById('largeJumpConfirmModal')?.open)`), false, `${c.jur} Shift 2 next-shift active-again must show NO popup`);
        await cb.evalJs(`document.getElementById('confConfirmBtn')?.click()`);
        assert.equal(await waitFor(() => cb.evalJs(`window.state?.shiftStatus === 'SHIFT_ENDED' && document.getElementById('shiftClosedReportSection')?.style.display !== 'none'`), 15000), true);
        const s2Tot = await cb.evalJs(`window.getShiftSalesTotals?.()`);
        assert.equal(s2Tot.totalSold, 10, `${c.jur} Shift 2 next-shift recovered pack must count 10 sold`);
        assert.equal(s2Tot.totalRevenue, 10 * c.b2.price);

        // Shift 3: Sell out Box 2 completely (015 -> 030 = 15 tickets) and close Box 1 unchanged -> NO popup, 15 sold counted, nightly clean, Shift 1 old SOLD_OUT record untouched
        await cb.evalJs(`document.getElementById('mainShiftActionBtn')?.click()`);
        assert.equal(await waitFor(() => cb.evalJs(`window.state?.shiftStatus === 'IN_PROGRESS' && window.state?.shiftNumber === 3`), 8000), true);

        await cb.evalJs(`document.querySelector('.box-card[data-box="2"]')?.click()`);
        await waitFor(() => cb.evalJs(`Boolean(document.getElementById('boxAdjustModal')?.open)`), 5000);
        await cb.evalJs(`document.getElementById('btnMarkPackSoldOut')?.click()`);
        await sleep(250);

        await cb.evalJs(`document.getElementById('mainShiftActionBtn')?.click()`);
        await waitFor(() => cb.evalJs(`window.state?.shiftStatus === 'SCANNING_END_SHIFT'`), 5000);
        await sleep(1100);
        await cb.evalJs(`window.processScannedBarcode(${JSON.stringify(c.b1.makeBar(10))})`);
        await sleep(200);
        await cb.evalJs(`document.getElementById('mainShiftActionBtn')?.click()`);
        await sleep(250);
        assert.equal(await cb.evalJs(`Boolean(document.getElementById('largeJumpConfirmModal')?.open)`), false, `${c.jur} Shift 3 sellout after recovery must show NO popup`);
        await cb.evalJs(`document.getElementById('confConfirmBtn')?.click()`);
        assert.equal(await waitFor(() => cb.evalJs(`window.state?.shiftStatus === 'SHIFT_ENDED' && document.getElementById('shiftClosedReportSection')?.style.display !== 'none'`), 15000), true);
        const s3Tot = await cb.evalJs(`window.getShiftSalesTotals?.()`);
        assert.equal(s3Tot.totalSold, 15);
        assert.equal(s3Tot.totalRevenue, 15 * c.b2.price);

        // Start Shift 4 so Shift 3 also archives cleanly into server history before verifying history + nightly check
        await cb.evalJs(`document.getElementById('mainShiftActionBtn')?.click()`);
        assert.equal(await waitFor(() => cb.evalJs(`window.state?.shiftStatus === 'IN_PROGRESS' && window.state?.shiftNumber === 4`), 8000), true);

        const tok = await apiLogin(c.user, c.pw);
        await waitFor(async () => {
          const s = await (await fetch(`${baseUrl}/api/load-pos-state?storeId=${c.sid}`, { headers: { Authorization: `Bearer ${tok}`, 'x-store-id': c.sid } })).json();
          return Number(s?.state?.shiftNumber) === 4 && (s?.state?.shiftHistory || []).length >= 3;
        }, 10000);
        const srvAfter = await (await fetch(`${baseUrl}/api/load-pos-state?storeId=${c.sid}`, { headers: { Authorization: `Bearer ${tok}`, 'x-store-id': c.sid } })).json();
        const oldS1 = (srvAfter.state.shiftHistory || []).find(h => Number(h.shiftNumber) === 1);
        assert.ok(oldS1 && oldS1.soldOutSnapshot.some(so => so.packNumber === c.b2.pack && so.isSoldOut === true), `${c.jur}: Shift 1 SOLD_OUT record must stay untouched in history`);
        const cleanIssues = checkStoreIntegrity(c.sid, c.jur, srvAfter.state);
        assert.deepEqual(cleanIssues, [], `${c.jur}: nightly integrity check must report 0 issues after sold-out->active-again->sold-out flow (got ${JSON.stringify(cleanIssues)})`);
        const nClean = await runNightlyIntegrityCheck({
          stores: [{ storeId: c.sid, storeName: `${c.jur} ReActive Store` }],
          loadPosStateFn: async () => srvAfter.state,
          sendMailFn: async () => ({ ok: true, messageId: 'unexpected' }),
          dataDir,
          ownerCopyEmail: 'owner-copy@example.invalid'
        });
        assert.equal(nClean.emailSent, false, `${c.jur}: nightly integrity email must stay quiet`);

        // 3) OPEN LOWER THAN LAST CLOSE MUST STILL BLOCK (popup + 409 on /api/sync-pos-state + 409 on /api/save-shift-report + nightly issue)
        await cb.evalJs(`(() => {
          const b1 = window.state.slots.find(s => s.boxNumber === 1);
          b1.startTicket = 2; // closed at 010 in Shift 3 -> lower open!
          b1.currentTicket = 12;
          b1.ticketsSold = 10;
          b1.scannedInEndShift = true;
          window.state.shiftStatus = 'SCANNING_END_SHIFT';
          window.renderHeaderAndMetrics?.();
          window.renderDispenserRack?.();
        })()`);
        await cb.evalJs(`document.getElementById('mainShiftActionBtn')?.click()`);
        await sleep(250);
        const lowPop = await cb.evalJs(`({
          open: Boolean(document.getElementById('largeJumpConfirmModal')?.open),
          hdr: document.querySelector('#largeJumpConfirmModal div > span')?.textContent || '',
          msg: document.getElementById('largeJumpConfirmMsg')?.textContent || ''
        })`);
        assert.equal(lowPop.open, true, `${c.jur}: Open lower than last close MUST still open Shift Integrity Check popup`);
        assert.match(lowPop.hdr, /Shift Integrity Check/i);
        assert.match(lowPop.msg, /opens at 002, last closed at 010/i);
        if (c.jur === 'GA') await saveShot(cb, '03-open-lower-still-blocked-after.png');

        const badSnap = await cb.evalJs(`window.state`);
        const curSrv = await (await fetch(`${baseUrl}/api/load-pos-state?storeId=${c.sid}`, { headers: { Authorization: `Bearer ${tok}`, 'x-store-id': c.sid } })).json();
        const r409Sync = await fetch(`${baseUrl}/api/sync-pos-state?storeId=${c.sid}`, {
          method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}`, 'x-store-id': c.sid },
          body: JSON.stringify({ storeId: c.sid, deviceId: 'test_low', state: { ...badSnap, serverRevision: curSrv.state.serverRevision, shiftStatus: 'SHIFT_ENDED' } })
        });
        assert.equal(r409Sync.status, 409, `${c.jur}: /api/sync-pos-state must still return 409 for open lower than last close`);
        const r409Save = await fetch(`${baseUrl}/api/save-shift-report?storeId=${c.sid}`, {
          method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}`, 'x-store-id': c.sid },
          body: JSON.stringify({ storeId: c.sid, shiftId: badSnap.shiftId, shiftNumber: 4, startedAt: badSnap.shiftStartedAt, endedAt: new Date().toISOString(), lotteryJurisdiction: c.jur, slotsSnapshot: badSnap.slots, soldOutSnapshot: [] })
        });
        assert.equal(r409Save.status, 409, `${c.jur}: /api/save-shift-report must still return 409 for open lower than last close`);
        assert.ok(checkStoreIntegrity(c.sid, c.jur, badSnap).some(i => i.issueType === 'OPEN_LOWER_THAN_PREV_CLOSE'));
      } finally {
        try { cb.ws?.close(); } catch (_) {}
        try { cb.chrome?.kill('SIGKILL'); } catch (_) {}
        await sleep(200);
        try { fs.rmSync(cb.prof, { recursive: true, force: true }); } catch (_) {}
      }
    }
  });

  await test('Rule 13 Parity (GA & SC cashier browsers): Cashier has Owner report correction, email status & retry parity (sidebar role, tour & Clear Box PIN untouched)', async () => {
    const chkSc = computeScCheckDigit('012345');
    for (const cfg of [
      { jur: 'GA', user: 'gacash', sid: 'store_ga_lock', rbSample: '1417-0123456-004' },
      { jur: 'SC', user: 'sccash', sid: 'store_sc_lock', rbSample: `1703-012345-${chkSc}-004 (025)` }
    ]) {
      const cb = await openBrowser(`${baseUrl}/signin`);
      try {
        await signInBrowser(cb, cfg.user, gaCashPw, cfg.sid);

        // Rule 19 Receive Book start ticket preserved as 004 for both GA & SC
        await cb.evalJs(`window.openReceiveBookModernModal?.(${JSON.stringify(cfg.rbSample)})`);
        await sleep(250);
        assert.equal(await cb.evalJs(`document.getElementById('rbPosInput')?.value || ''`), '004', `${cfg.jur}: Issue 2 closed — Receive Book start ticket stays 004`);
        await cb.evalJs(`document.getElementById('receiveBookModernModal')?.close?.()`);
        await sleep(150);

        // Keep unchanged: new-owner-only tour eligibility (eligible:false for cashier), admin separation (403), sidebar role badge present
        const tok = await cb.evalJs(`sessionStorage.getItem('lotto_store_token') || ''`);
        const tourElig = await (await fetch(`${baseUrl}/api/auth/tour-status`, {
          headers: { Authorization: `Bearer ${tok}`, 'x-store-id': cfg.sid }
        })).json();
        assert.equal(Boolean(tourElig.eligible), false, `${cfg.jur}: one-time tour must remain false for cashier`);
        assert.equal(tourElig.reason, 'non_owner_role', `${cfg.jur}: tour must stay restricted to owners only`);

        const admTry = await fetch(`${baseUrl}/api/admin/stores`, {
          headers: { Authorization: `Bearer ${tok}` }
        });
        assert.equal(admTry.status, 403, `${cfg.jur}: admin endpoint must still reject cashier 403`);

        const sidebarRole = await cb.evalJs(`document.getElementById('sidebarUserRole')?.textContent?.trim() || ''`);
        assert.ok(sidebarRole.length > 0, `${cfg.jur}: sidebar role label remains present`);

        // Server email-status + send-email parity for Cashier
        const stRes = await fetch(`${baseUrl}/api/reports/email-status?storeId=${cfg.sid}`, {
          headers: { Authorization: `Bearer ${tok}`, 'x-store-id': cfg.sid }
        });
        assert.equal(stRes.status, 200);
        const stJson = await stRes.json();
        assert.equal(stJson.isPrivileged, true, `${cfg.jur}: Cashier email-status isPrivileged must be true`);

        const sendRes = await fetch(`${baseUrl}/api/reports/send-email`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}`, 'x-store-id': cfg.sid },
          body: JSON.stringify({ storeId: cfg.sid, reportType: 'SHIFT', shiftNumber: 2, targetEmail: cfg.jur === 'GA' ? 'ga@example.invalid' : 'sc@example.invalid' })
        });
        assert.equal(sendRes.status, 200, `${cfg.jur}: Cashier POST /api/reports/send-email must return 200`);

        // Close a shift or use shiftHistory, verify Cashier sees Correct buttons in Day Report, Past Days modal, and Historical Shift modal
        const pastCheck = await cb.evalJs(`(() => {
          if (!Array.isArray(window.state.shiftHistory) || window.state.shiftHistory.length === 0) {
            window.state.shiftHistory = [{
              id: 'sh_cash_past_' + ${JSON.stringify(cfg.jur)},
              shiftNumber: 1,
              date: '12/18/2026',
              startedAt: '2026-12-18T08:00:00.000Z',
              endedAt: '2026-12-18T18:00:00.000Z',
              cashier: 'Cashier Test',
              totalTicketsSold: 5,
              totalSalesRevenue: 25,
              slotsSnapshot: [{ boxNumber: 1, status: 'ACTIVE', jurisdiction: ${JSON.stringify(cfg.jur)}, gameName: 'Test', price: 5, packSize: 60, packNumber: ${JSON.stringify(cfg.jur === 'SC' ? '048373' : '0627503')}, startTicket: 0, currentTicket: 5, ticketsSold: 5 }]
            }];
          }
          document.getElementById('navDayReport')?.click();
          const dayPageCorrVisible = getComputedStyle(document.getElementById('drBtnCorrectReport')).display !== 'none';
          document.getElementById('navHistory')?.click();
          document.getElementById('histBtnPastDaysModal')?.click();
          document.querySelector('#pdFilterTabs [data-range="all"]')?.click();
          document.querySelector('#pdHistoryTableBody .btn-pd-view')?.click();
          const pastModalCorrVisible = getComputedStyle(document.getElementById('drModalCorrectBtn')).display !== 'none';
          document.getElementById('dayReportModal')?.close();
          document.getElementById('pastDaysModal')?.close();
          document.querySelector('#histTableBody .btn-rpt-view')?.click();
          const shiftModalCorrVisible = getComputedStyle(document.getElementById('btnModalShiftRepCorrect')).display !== 'none';
          document.getElementById('modalShiftReportViewer')?.close();
          document.getElementById('navSellCounter')?.click();
          return { dayPageCorrVisible, pastModalCorrVisible, shiftModalCorrVisible, canCorr: window.canUserCorrectReports?.() };
        })()`);
        assert.equal(pastCheck.canCorr?.allowed, true, `${cfg.jur}: Cashier canUserCorrectReports must be true`);
        assert.equal(pastCheck.dayPageCorrVisible, true, `${cfg.jur}: Cashier must see #drBtnCorrectReport`);
        assert.equal(pastCheck.pastModalCorrVisible, true, `${cfg.jur}: Cashier must see #drModalCorrectBtn on past days`);
        assert.equal(pastCheck.shiftModalCorrVisible, true, `${cfg.jur}: Cashier must see #btnModalShiftRepCorrect`);
      } finally {
        try { cb.ws?.close(); } catch (_) {}
        try { cb.chrome?.kill('SIGKILL'); } catch (_) {}
        await sleep(250);
        try { fs.rmSync(cb.prof, { recursive: true, force: true }); } catch (_) {}
      }
    }
  });

  await test('Rule 26 (GA & SC browsers): NEEDS ACTIVATION card has zero button/number overlap; #lastScanModalOverlay & slide-left strictly Dashboard-only', async () => {
    for (const cfg of [
      { jur: 'GA', cdp: gaBrowser },
      { jur: 'SC', cdp: scBrowser }
    ]) {
      // Check NEEDS ACTIVATION spacing in both IN_PROGRESS and SCANNING_END_SHIFT
      for (const shStatus of ['IN_PROGRESS', 'SCANNING_END_SHIFT']) {
        const geom = await cfg.cdp.evalJs(`(() => {
          window.showSellCounterView?.();
          window.state.shiftStatus = ${JSON.stringify(shStatus)};
          const slot = window.state.slots.find(s => s.status === 'ACTIVE');
          slot.needsActivation = true;
          window.renderHeaderAndMetrics?.();
          window.renderDispenserRack?.();
          const card = document.querySelector('.box-card[data-box="' + slot.boxNumber + '"]');
          const num = card?.querySelector('.box-main-number')?.getBoundingClientRect();
          const dash = card?.querySelector('.card-dashed-line')?.getBoundingClientRect();
          const btn = card?.querySelector('.btn-card-activate')?.getBoundingClientRect();
          const overlap = Boolean(num && btn && btn.left < num.right && btn.right > num.left && btn.top < num.bottom && btn.bottom > num.top);
          slot.needsActivation = false;
          return { boxNumber: slot.boxNumber, overlap, numBottom: Math.round(num?.bottom || 0), dashBottom: Math.round(dash?.bottom || 0), btnTop: Math.round(btn?.top || 0) };
        })()`);
        assert.equal(geom.overlap, false, `${cfg.jur} (${shStatus}) box ${geom.boxNumber}: Activate button must not overlap box number (${JSON.stringify(geom)})`);
        assert.ok(geom.btnTop >= geom.numBottom && geom.btnTop >= geom.dashBottom, `${cfg.jur} (${shStatus}): Activate button must sit cleanly below dashed line & box number (${JSON.stringify(geom)})`);
      }

      // Restore IN_PROGRESS and verify #lastScanModalOverlay is Dashboard-only
      await cfg.cdp.evalJs(`(() => { window.state.shiftStatus = 'IN_PROGRESS'; window.renderHeaderAndMetrics?.(); window.renderDispenserRack?.(); })()`);
      await sleep(150);

      // Settlement off
      await cfg.cdp.evalJs(`document.getElementById('tabSettlement')?.click()`);
      await sleep(220);
      assert.equal(await cfg.cdp.evalJs(`Boolean(document.getElementById('lastScanModalOverlay')?.matches(':popover-open'))`), false, `${cfg.jur}: Settlement must hide overlay`);
      await cfg.cdp.evalJs(`document.getElementById('closeSettlementModalBtn')?.click()`);

      // Reports off + no slide-left
      await cfg.cdp.evalJs(`(() => { document.getElementById('navHistory')?.click(); document.getElementById('modalShiftReportViewer')?.showModal(); })()`);
      await sleep(220);
      assert.equal(await cfg.cdp.evalJs(`Boolean(document.getElementById('lastScanModalOverlay')?.matches(':popover-open'))`), false, `${cfg.jur}: Reports must hide overlay`);
      assert.equal(await cfg.cdp.evalJs(`Boolean(document.getElementById('modalShiftReportViewer')?.dataset?.ltSlidDialog)`), false, `${cfg.jur}: Reports dialog must never slide left`);
      await cfg.cdp.evalJs(`document.getElementById('modalShiftReportViewer')?.close()`);

      // Inventory page off
      await cfg.cdp.evalJs(`(() => { document.getElementById('navInventory')?.click(); document.getElementById('invFixCountModal')?.showModal(); })()`);
      await sleep(220);
      assert.equal(await cfg.cdp.evalJs(`Boolean(document.getElementById('lastScanModalOverlay')?.matches(':popover-open'))`), false, `${cfg.jur}: Inventory page must hide overlay`);
      await cfg.cdp.evalJs(`document.getElementById('invFixCountModal')?.close()`);

      // Settings page off
      await cfg.cdp.evalJs(`(() => { document.getElementById('navSettings')?.click(); document.getElementById('settingsAddPersonModal')?.showModal(); })()`);
      await sleep(220);
      assert.equal(await cfg.cdp.evalJs(`Boolean(document.getElementById('lastScanModalOverlay')?.matches(':popover-open'))`), false, `${cfg.jur}: Settings page must hide overlay`);
      await cfg.cdp.evalJs(`document.getElementById('settingsAddPersonModal')?.close()`);

      // Back to Dashboard -> overlay works
      await cfg.cdp.evalJs(`(() => { document.getElementById('navSellCounter')?.click(); document.querySelector('[title="Load a new pack"]')?.click(); })()`);
      await sleep(250);
      assert.equal(await cfg.cdp.evalJs(`Boolean(document.getElementById('lastScanModalOverlay')?.matches(':popover-open'))`), true, `${cfg.jur}: Dashboard #viewSellCounter must still show #lastScanModalOverlay`);
      await cfg.cdp.evalJs(`document.getElementById('closeActivationBtn')?.click()`);
    }
  });

  await test('Rule 27 + Check 1 (GA & SC browsers across 1440x900, 1366x768, 1280x800, 1024x768): full wrap without ellipsis, persistent message until replaced, and uniform 180px box cards', async () => {
    const ownerRulesMd = fs.readFileSync(path.join(ROOT, 'docs', 'OWNER_RULES.md'), 'utf8');
    assert.match(ownerRulesMd, /Dashboard message box full wrap & persistent display[\s\S]*LOCKED/, 'Rule 27 must be LOCKED in docs/OWNER_RULES.md');

    const longMsgs = [
      {
        msg: 'Please confirm the tickets per pack (Yes / Use saved / Change) first.',
        detail: 'Tickets per pack is required. Check the ticket count on the back of the pack.'
      },
      {
        msg: 'Software active — Retailer Authorization is PENDING (ticket selling unlocks after verification).',
        detail: 'Wrong barcode. Scan the barcode at the bottom of the ticket.'
      }
    ];

    for (const cfg of [
      { jur: 'GA', cdp: gaBrowser, makeScan: (slot, t) => `${slot.barcodePrefix || '1417'}-${slot.packNumber || '0123456'}-${String(t).padStart(3, '0')}` },
      { jur: 'SC', cdp: scBrowser, makeScan: (slot, t) => `${slot.barcodePrefix || '1703'}-${slot.basePackNumber || slot.packNumber || '048373'}-${computeScCheckDigit(slot.basePackNumber || slot.packNumber || '048373')}-${String(t).padStart(3, '0')}` }
    ]) {
      for (const [w, h] of [[1440, 900], [1366, 768], [1280, 800], [1024, 768]]) {
        await cfg.cdp.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
        for (const lm of longMsgs) {
          const check = await cfg.cdp.evalJs(`(() => {
            window.showSellCounterView?.();
            window.state.shiftStatus = 'SCANNING_END_SHIFT';
            const slots = (window.state.slots || []).filter(s => s.status === 'ACTIVE');
            if (slots[0]) slots[0].needsActivation = true;
            window.renderHeaderAndMetrics?.();
            window.renderDispenserRack?.();
            window.showGetReportPanelMessage?.(${JSON.stringify(lm.msg)}, 'warning', ${JSON.stringify(lm.detail)});
            const card = document.getElementById('lastScanReadoutContainer');
            const titleEl = document.getElementById('scanActionTitle');
            const detailEl = document.getElementById('lastScanDisplay');
            const tCs = titleEl ? getComputedStyle(titleEl) : null;
            const dCs = detailEl ? getComputedStyle(detailEl) : null;
            const cardRect = card?.getBoundingClientRect();
            const boxes = Array.from(document.querySelectorAll('.box-card[data-box]')).slice(0, 3).map(el => {
              const r = el.getBoundingClientRect();
              const btn = el.querySelector('.btn-card-activate')?.getBoundingClientRect();
              const badge = el.querySelector('.card-scan-badge')?.getBoundingClientRect();
              const cnt = el.querySelector('.ticket-sold-count')?.getBoundingClientRect();
              return {
                box: el.getAttribute('data-box'),
                h: el.offsetHeight,
                hasActivate: Boolean(btn),
                btnInside: btn ? (btn.left >= r.left && btn.right <= r.right + 1 && btn.bottom <= r.bottom + 1) : true,
                cntInside: cnt ? (cnt.right <= r.right + 1) : true,
                badgeInside: badge ? (badge.right <= r.right + 1) : true
              };
            });
            if (slots[0]) slots[0].needsActivation = false;
            return {
              w: Math.round(cardRect?.width || 0),
              titleClamp: tCs?.webkitLineClamp,
              detailClamp: dCs?.webkitLineClamp,
              titleOverflowH: (titleEl?.scrollHeight || 0) - (titleEl?.clientHeight || 0),
              detailOverflowH: (detailEl?.scrollHeight || 0) - (detailEl?.clientHeight || 0),
              titleOverflowW: (titleEl?.scrollWidth || 0) - (titleEl?.clientWidth || 0),
              detailOverflowW: (detailEl?.scrollWidth || 0) - (detailEl?.clientWidth || 0),
              titleText: titleEl?.textContent || '',
              detailText: detailEl?.textContent || '',
              boxes
            };
          })()`);
          assert.equal(check.titleText, lm.msg, `${cfg.jur} ${w}x${h}: full title text present`);
          assert.equal(check.detailText, lm.detail, `${cfg.jur} ${w}x${h}: full detail text present`);
          assert.notEqual(check.titleClamp, '2', `${cfg.jur} ${w}x${h}: title must not clamp to 2 lines`);
          assert.notEqual(check.detailClamp, '2', `${cfg.jur} ${w}x${h}: detail must not clamp to 2 lines`);
          assert.ok(check.titleOverflowH <= 1 && check.titleOverflowW <= 1, `${cfg.jur} ${w}x${h}: title must not clip (${JSON.stringify(check)})`);
          assert.ok(check.detailOverflowH <= 1 && check.detailOverflowW <= 1, `${cfg.jur} ${w}x${h}: detail must not clip (${JSON.stringify(check)})`);
          assert.equal(check.w, w <= 1200 ? 250 : 320, `${cfg.jur} ${w}x${h}: card keeps exact fixed width`);
          for (const bx of check.boxes) {
            assert.equal(bx.h, 180, `${cfg.jur} ${w}x${h} box ${bx.box}: uniform 180px card height`);
            assert.equal(bx.btnInside && bx.cntInside && bx.badgeInside, true, `${cfg.jur} ${w}x${h} box ${bx.box}: Activate/badge fit cleanly inside card`);
          }
        }
      }

      // Persistence > 6.2s (no auto-hide timer), replaced immediately by next scan
      await cfg.cdp.send('Emulation.setDeviceMetricsOverride', { width: 1366, height: 768, deviceScaleFactor: 1, mobile: false });
      await cfg.cdp.evalJs(`(async () => {
        window.state.shiftStatus = 'IN_PROGRESS';
        window.saveState?.(window.state);
        await window.syncPOSStateToDB?.(window.state, true);
        window.renderHeaderAndMetrics?.();
        window.displayUpperRightMessage?.('Software active — Retailer Authorization is PENDING (ticket selling unlocks after verification).', 'warning');
      })()`);
      await sleep(6200);
      const stillVisible = await cfg.cdp.evalJs(`({
        isAlert: document.getElementById('lastScanReadoutContainer')?.classList.contains('alert-yellow') || false,
        title: document.getElementById('scanActionTitle')?.textContent || ''
      })`);
      assert.equal(stillVisible.isAlert, true, `${cfg.jur}: message must stay visible past 6s without auto-hide timer`);
      assert.match(stillVisible.title, /Retailer Authorization is PENDING/, `${cfg.jur}: message text persists unchanged`);

      await sleep(1100);
      const actSlot = await cfg.cdp.evalJs(`(() => {
        const s = (window.state.slots || []).find(x => x.status === 'ACTIVE');
        return s ? { barcodePrefix: s.barcodePrefix, packNumber: s.packNumber, basePackNumber: s.basePackNumber, checkDigit: s.checkDigit, packSize: s.packSize, currentTicket: s.currentTicket } : null;
      })()`);
      assert.ok(actSlot, `${cfg.jur}: expected an active slot`);
      const nextT = Math.min((actSlot.packSize || 30) - 1, Math.max(0, Number(actSlot.currentTicket ?? 0)) + 1);
      const nextBc = cfg.makeScan(actSlot, nextT);
      await cfg.cdp.evalJs(`window.processScannedBarcode(${JSON.stringify(nextBc)})`);
      await sleep(250);
      const afterNext = await cfg.cdp.evalJs(`({
        isAlert: document.getElementById('lastScanReadoutContainer')?.classList.contains('alert-yellow') || false,
        title: document.getElementById('scanActionTitle')?.textContent || ''
      })`);
      assert.equal(afterNext.isAlert, false, `${cfg.jur}: next scan immediately replaces prior message (got title=${JSON.stringify(afterNext.title)})`);
      assert.equal(/Retailer Authorization is PENDING/.test(afterNext.title), false, `${cfg.jur}: prior pending message must be replaced`);
      await cfg.cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    }
  });

  await test('Fix A (Real Amigo GA & Anish SC store copies + mock Brevo email): 12x 0038562 counts once in SC & GA; book sold out again after put-back counts once', async () => {
    // 1. Baseline real Amigo GA & Anish SC report totals remain intact
    const amigoDay = getScreenDayReportData({ ...amigoBase, storeId: 'store_amigo_23dec', lotteryJurisdiction: 'GA' });
    const anishDay = getScreenDayReportData({ ...anishBase, storeId: 'store_anish_23dec', lotteryJurisdiction: 'SC' });
    assert.equal(Number.isFinite(amigoDay.totalInstantSales), true);
    assert.equal(Number.isFinite(anishDay.totalInstantSales), true);

    // 2. Anish SC copy with 12 duplicate GA 0038562 copies pushed at 12 DIFFERENT timestamps (>1s / minutes / hours apart) -> 1 row ($300.00 / 150 tickets) in Day Report + Shift Save + Email
    const twelveCopies = Array.from({ length: 12 }, (_, idx) => ({
      boxNumber: 12,
      gameName: 'XTREME BUCKS',
      barcodePrefix: '1828',
      price: 2,
      packSize: 150,
      packNumber: '0038562',
      basePackNumber: '0038562',
      jurisdiction: idx % 3 === 0 ? 'SC' : 'GA',
      startTicket: 0,
      closeTicket: 150,
      ticketsSold: 150,
      salesAmount: 300,
      isSoldOut: true,
      soldAt: `10:${String(10 + idx * 4).padStart(2, '0')} AM`,
      closedAt: new Date(Date.UTC(2026, 11, 23, 10, idx * 4, 15)).toISOString(),
      timestamp: new Date(Date.UTC(2026, 11, 23, 10, idx * 4, 45)).toISOString(),
      soldOutAtIso: new Date(Date.UTC(2026, 11, 23, 10, idx * 5, 0)).toISOString(),
      activatedAtIso: new Date(Date.UTC(2026, 11, 23, 9, idx * 2, 0)).toISOString()
    }));
    const anishWith12 = {
      ...anishBase,
      storeId: 'store_anish_23dec',
      storeName: 'ANISH STORE (Copy)',
      lotteryJurisdiction: 'SC',
      lotteryState: 'SC',
      shiftStatus: 'SHIFT_ENDED',
      shiftNumber: 77,
      shiftId: 'sh_anish_fix_a_12x',
      shiftStartedAt: new Date(Date.now() - 3600000).toISOString(),
      shiftEndedAt: new Date().toISOString(),
      slots: makeSlots(65),
      soldOutThisShift: twelveCopies,
      shiftHistory: [],
      settingsReportEmails: ['anish-fixa@example.invalid']
    };
    const day12 = getScreenDayReportData(anishWith12);
    const box12Entry = day12.boxes.find(r => Number(r.box) === 12);
    assert.ok(box12Entry && !box12Entry.isMultiPack, 'Day Report must count 12 copies of 0038562 (different timestamps) as 1 single row');
    assert.equal(day12.soldOutCount, 1);
    assert.equal(day12.totalInstantSales, 300);
    assert.equal(day12.totalTickets, 150);

    const anishTok = await apiLogin('anish23', scPw);
    const mailBefore12 = mockEmails.length;
    const sync12 = await fetch(`${baseUrl}/api/sync-pos-state?storeId=store_anish_23dec`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${anishTok}`, 'x-store-id': 'store_anish_23dec' },
      body: JSON.stringify({ storeId: 'store_anish_23dec', state: anishWith12 })
    });
    assert.equal(sync12.status, 200);
    assert.equal(await waitFor(async () => mockEmails.slice(mailBefore12).some(m => String(m?.body?.subject || '').includes('ANISH STORE (Copy)')), 8000, 100), true, 'Expected SC Fix A email in mock Brevo');
    const fixAMail = mockEmails.slice(mailBefore12).find(m => String(m?.body?.subject || '').includes('ANISH STORE (Copy)'));
    const html12 = String(fixAMail?.body?.htmlContent || '');
    assert.equal((html12.match(/XTREME BUCKS/g) || []).length, 1, 'Email row for 0038562 must appear exactly once');
    assert.match(html12, /\$300\.00/, 'Email total must be $300.00 (counted once)');
    const storedAfter12 = await (await fetch(`${baseUrl}/api/load-pos-state?storeId=store_anish_23dec`, { headers: { Authorization: `Bearer ${anishTok}`, 'x-store-id': 'store_anish_23dec' } })).json();
    assert.equal(storedAfter12.state.soldOutThisShift.length, 12, 'Stored data must remain untouched (12 records preserved on disk)');

    // 3. Same book sold out again after it was put back (different startTicket) counts ONCE in Day Report & Email: never more than the book holds (owner decision, 23 Dec 2026) (GA & SC)
    const amigoTok = await apiLogin('amigo23', gaPw);
    for (const scCfg of [
      { sid: 'store_amigo_23dec', tok: amigoTok, name: 'AMIGO FOOD MART (Copy)', jur: 'GA', pack: '0997711', pref: '1828', email: 'amigo-re2@example.invalid' },
      { sid: 'store_anish_23dec', tok: anishTok, name: 'ANISH STORE (Copy)', jur: 'SC', pack: '048373', pref: '1703', email: 'anish-re2@example.invalid' }
    ]) {
      const curSrv = await (await fetch(`${baseUrl}/api/load-pos-state?storeId=${scCfg.sid}`, { headers: { Authorization: `Bearer ${scCfg.tok}`, 'x-store-id': scCfg.sid } })).json();
      const prevRev = Number(curSrv?.state?.serverRevision || 1);
      const nextShiftNo = Math.max(88, Number(curSrv?.state?.shiftNumber || 1) + 1);
      const prevStartMs = Math.max(Date.now(), curSrv?.state?.shiftStartedAt ? new Date(curSrv.state.shiftStartedAt).getTime() + 1000 : Date.now());
      const twoReal = [
        { boxNumber: 14, gameName: 'DOUBLE SALE BOOK', barcodePrefix: scCfg.pref, price: 10, packSize: 30, packNumber: scCfg.pack, jurisdiction: scCfg.jur, startTicket: 0, closeTicket: 30, ticketsSold: 30, salesAmount: 300, isSoldOut: true, soldOutAtIso: new Date(prevStartMs + 1000).toISOString() },
        { boxNumber: 14, gameName: 'DOUBLE SALE BOOK', barcodePrefix: scCfg.pref, price: 10, packSize: 30, packNumber: scCfg.pack, jurisdiction: scCfg.jur, startTicket: 5, closeTicket: 30, ticketsSold: 25, salesAmount: 250, isSoldOut: true, soldOutAtIso: new Date(prevStartMs + 4000).toISOString() }
      ];
      const dayTwo = getScreenDayReportData({ storeId: scCfg.sid, lotteryJurisdiction: scCfg.jur, totalBoxes: 65, slots: [], soldOutThisShift: twoReal, shiftHistory: [], shiftStatus: 'SHIFT_ENDED' });
      const b14Rows = dayTwo.boxes.filter(r => Number(r.box) === 14);
      assert.equal(b14Rows.length, 1, `${scCfg.jur}: book sold out again shows 1 row in Day Report`);
      assert.equal(dayTwo.soldOutCount, 1, `${scCfg.jur}: soldOutCount === 1`);
      assert.equal(dayTwo.totalInstantSales, 300, `${scCfg.jur}: book sold out again counts $300 once`);

      const mb = mockEmails.length;
      const sync2 = await fetch(`${baseUrl}/api/sync-pos-state?storeId=${scCfg.sid}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${scCfg.tok}`, 'x-store-id': scCfg.sid },
        body: JSON.stringify({
          storeId: scCfg.sid,
          expectedRevision: prevRev,
          state: {
            storeId: scCfg.sid, storeName: scCfg.name, lotteryJurisdiction: scCfg.jur, lotteryState: scCfg.jur,
            shiftStatus: 'SHIFT_ENDED', shiftNumber: nextShiftNo, shiftId: `sh_2real_${scCfg.jur}_${Date.now()}`,
            shiftStartedAt: new Date(prevStartMs).toISOString(), shiftEndedAt: new Date(prevStartMs + 5000).toISOString(),
            serverRevision: prevRev,
            slots: makeSlots(65), soldOutThisShift: twoReal,
            shiftHistory: Array.isArray(curSrv?.state?.shiftHistory) ? curSrv.state.shiftHistory : [],
            settingsReportEmails: [scCfg.email]
          }
        })
      });
      assert.equal(sync2.status, 200, `${scCfg.sid} sync2 failed: ${sync2.status}`);
      assert.equal(await waitFor(async () => mockEmails.slice(mb).some(m => String(m?.body?.subject || '').includes(scCfg.name) && String(m?.body?.htmlContent || '').includes('DOUBLE SALE BOOK')), 8000, 100), true, `${scCfg.jur}: expected 2x email`);
      const m2 = mockEmails.slice(mb).find(m => String(m?.body?.subject || '').includes(scCfg.name) && String(m?.body?.htmlContent || '').includes('DOUBLE SALE BOOK'));
      assert.equal((String(m2.body.htmlContent).match(/DOUBLE SALE BOOK/g) || []).length, 1, `${scCfg.jur}: email shows the book once`);
      assert.match(String(m2.body.htmlContent), /\$300\.00/, `${scCfg.jur}: email totals $300.00 once`);
    }
  });

  await test('Fix C (GA & SC browsers): state.lastScannedBarcode stores real barcodes only (no banner prose)', async () => {
    for (const cfg of [
      { jur: 'GA', cdp: gaBrowser, makeScan: (s, t) => `${s.barcodePrefix || '1417'}-${s.packNumber || '0123456'}-${String(t).padStart(3, '0')}` },
      { jur: 'SC', cdp: scBrowser, makeScan: (s, t) => `${s.barcodePrefix || '1703'}-${s.basePackNumber || s.packNumber || '048373'}-${computeScCheckDigit(s.basePackNumber || s.packNumber || '048373')}-${String(t).padStart(3, '0')}` }
    ]) {
      const checkClean = (val, label) => {
        const s = String(val || '');
        assert.ok(s.length >= 6, `${cfg.jur} ${label}: expected real barcode in lastScannedBarcode (got ${JSON.stringify(s)})`);
        assert.equal(/Activated:|Verified:|Full Book Sale|Loaded:|The shift is still active|^\[.*\] Box #/.test(s), false, `${cfg.jur} ${label}: lastScannedBarcode must not hold banner text (got ${JSON.stringify(s)})`);
      };
      await cfg.cdp.evalJs(`(() => { window.state.shiftStatus = 'IN_PROGRESS'; window.renderHeaderAndMetrics?.(); })()`);
      const sInfo = await cfg.cdp.evalJs(`(() => {
        const s = (window.state.slots || []).find(x => x.status === 'ACTIVE');
        return s ? { barcodePrefix: s.barcodePrefix, packNumber: s.packNumber, basePackNumber: s.basePackNumber, checkDigit: s.checkDigit, packSize: s.packSize, currentTicket: s.currentTicket } : null;
      })()`);
      assert.ok(sInfo, `${cfg.jur}: active slot required for Fix C`);
      const t1 = Math.min((sInfo.packSize || 30) - 2, Math.max(0, Number(sInfo.currentTicket ?? 0)) + 1);
      const t2 = Math.min((sInfo.packSize || 30) - 1, t1 + 1);
      await sleep(1100);
      await cfg.cdp.evalJs(`window.processScannedBarcode(${JSON.stringify(cfg.makeScan(sInfo, t1))})`);
      await sleep(200);
      checkClean(await cfg.cdp.evalJs(`window.state.lastScannedBarcode`), 'active scan');

      await cfg.cdp.evalJs(`(() => { window.state.shiftStatus = 'SCANNING_END_SHIFT'; window.renderHeaderAndMetrics?.(); })()`);
      await sleep(1100);
      await cfg.cdp.evalJs(`window.processScannedBarcode(${JSON.stringify(cfg.makeScan(sInfo, t2))})`);
      await sleep(200);
      checkClean(await cfg.cdp.evalJs(`window.state.lastScannedBarcode`), 'end shift verify');

      await cfg.cdp.evalJs(`(() => { window.state.shiftStatus = 'IN_PROGRESS'; window.renderHeaderAndMetrics?.(); })()`);
    }
  });

  await test('Check 2 & Check 5: Admin read-only protection on real Amigo/Anish report corrections (403 -> 200 after typed unlock) + Admin store switch isolation', async () => {
    for (const st of [
      { sid: 'store_amigo_23dec', name: 'AMIGO FOOD MART (Copy)', jur: 'GA', pack: '0038562' },
      { sid: 'store_anish_23dec', name: 'ANISH STORE (Copy)', jur: 'SC', pack: '048373' }
    ]) {
      const beforeRes = await (await fetch(`${baseUrl}/api/load-pos-state?storeId=${st.sid}`, { headers: { Authorization: `Bearer ${adminTok}`, 'x-store-id': st.sid } })).json();
      const baseCorrs = Array.isArray(beforeRes?.state?.dayReportCorrections) ? beforeRes.state.dayReportCorrections : [];
      const newCorr = { id: `chk2_${st.sid}_${Date.now()}`, boxNumber: 2, packNumber: st.pack, field: 'close', newOpen: 0, newClose: 5, newSold: 5, reason: 'Check 2 locked test', correctedAt: new Date().toISOString() };

      const blockedSync = await fetch(`${baseUrl}/api/sync-pos-state?storeId=${st.sid}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminTok}`, 'x-store-id': st.sid },
        body: JSON.stringify({ storeId: st.sid, state: { ...beforeRes.state, dayReportCorrections: [...baseCorrs, newCorr] } })
      });
      assert.equal(blockedSync.status, 403, `${st.sid}: Admin correction must be blocked 403 without typed unlock`);
      assert.equal((await blockedSync.json()).code, 'READ_ONLY_CLIENT_STORE');

      const blockedDay = await fetch(`${baseUrl}/api/save-day-report?storeId=${st.sid}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminTok}`, 'x-store-id': st.sid },
        body: JSON.stringify({ storeId: st.sid, dayReportCorrections: [...baseCorrs, newCorr], totalScratcherSales: 100, boxes: [] })
      });
      assert.equal(blockedDay.status, 403, `${st.sid}: Admin /api/save-day-report must be blocked 403 without typed unlock`);

      const afterBlocked = await (await fetch(`${baseUrl}/api/load-pos-state?storeId=${st.sid}`, { headers: { Authorization: `Bearer ${adminTok}`, 'x-store-id': st.sid } })).json();
      assert.equal((afterBlocked?.state?.dayReportCorrections || []).length, baseCorrs.length, `${st.sid}: Blocked admin write left stored corrections unchanged`);

      const unlockRes = await fetch(`${baseUrl}/api/admin/stores/${st.sid}/unlock-edit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminTok}` },
        body: JSON.stringify({ confirmStoreName: st.name })
      });
      assert.equal(unlockRes.status, 200, `${st.sid}: Typed store-name unlock must succeed`);

      const allowedSync = await fetch(`${baseUrl}/api/sync-pos-state?storeId=${st.sid}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminTok}`, 'x-store-id': st.sid },
        body: JSON.stringify({ storeId: st.sid, state: { ...afterBlocked.state, dayReportCorrections: [...baseCorrs, newCorr] } })
      });
      assert.equal(allowedSync.status, 200, `${st.sid}: Admin write succeeds only after typed unlock`);

      await fetch(`${baseUrl}/api/admin/stores/${st.sid}/lock-edit`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminTok}` }
      });
    }

    // Check 5: Admin switching GA -> SC -> GA in POS keeps each store's own jurisdiction, storeName & packs strictly isolated
    const admBrowser = await openBrowser(`${baseUrl}/admin/signin`);
    try {
      await waitFor(() => admBrowser.evalJs(`Boolean(document.getElementById('signin-identifier'))`), 20000);
      await admBrowser.evalJs(`(() => {
        const s = (id, v) => { const el = document.getElementById(id); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); };
        s('signin-identifier', 'admin');
        s('signin-password', ${JSON.stringify(adminPw)});
        document.getElementById('btn-signin-submit')?.click() || document.querySelector('form')?.requestSubmit();
      })()`);
      assert.equal(await waitFor(() => admBrowser.evalJs(`typeof window.switchStore === 'function'`), 20000), true, 'Admin signed in');

      await admBrowser.evalJs(`window.switchStore('store_amigo_23dec')`);
      await waitFor(() => admBrowser.evalJs(`window.state?.storeId === 'store_amigo_23dec' && Boolean(window.state?.lotteryJurisdiction)`), 8000);
      const gaView = await admBrowser.evalJs(`({ sid: window.state?.storeId, jur: window.state?.lotteryJurisdiction, packs: (window.state?.slots || []).filter(s => s.packNumber).map(s => ({ b: s.boxNumber, p: s.packNumber, j: s.jurisdiction })) })`);
      assert.equal(gaView.sid, 'store_amigo_23dec');
      assert.equal(gaView.jur, 'GA');

      await admBrowser.evalJs(`window.switchStore('store_anish_23dec')`);
      await waitFor(() => admBrowser.evalJs(`window.state?.storeId === 'store_anish_23dec' && Boolean(window.state?.lotteryJurisdiction)`), 8000);
      await sleep(250);
      const scView = await admBrowser.evalJs(`({ sid: window.state?.storeId, jur: window.state?.lotteryJurisdiction, sidebar: document.getElementById('sidebarStoreName')?.textContent || '', packs: (window.state?.slots || []).filter(s => s.packNumber).map(s => ({ b: s.boxNumber, p: s.packNumber, j: s.jurisdiction })) })`);
      assert.equal(scView.sid, 'store_anish_23dec');
      assert.equal(scView.jur, 'SC');
      assert.equal(/AMIGO/i.test(scView.sidebar), false, `Switching GA -> SC must never show Amigo in sidebar (got ${JSON.stringify(scView.sidebar)})`);
      assert.equal(scView.packs.some(x => String(x.p).length === 7), false, 'Switching GA -> SC must never leak 7-digit GA slot packs into SC');

      await admBrowser.evalJs(`window.switchStore('store_amigo_23dec')`);
      await waitFor(() => admBrowser.evalJs(`window.state?.storeId === 'store_amigo_23dec' && Boolean(window.state?.lotteryJurisdiction)`), 8000);
      const gaAgain = await admBrowser.evalJs(`({ sid: window.state?.storeId, jur: window.state?.lotteryJurisdiction, scLeak: (window.state?.slots || []).some(s => s.jurisdiction === 'SC') })`);
      assert.equal(gaAgain.sid, 'store_amigo_23dec');
      assert.equal(gaAgain.jur, 'GA');
      assert.equal(gaAgain.scLeak, false, 'Switching SC -> GA must never leak SC packs into GA');
    } finally {
      try { admBrowser.ws?.close(); } catch {}
      try { admBrowser.chrome?.kill('SIGKILL'); } catch {}
      try { fs.rmSync(admBrowser.prof, { recursive: true, force: true }); } catch {}
    }
  });

  await test('Rule 28 (GA & SC browsers): GA pack always shows 7 digits while SC 6-digit display stays unchanged', async () => {
    const ownerRulesMd = fs.readFileSync(path.join(ROOT, 'docs', 'OWNER_RULES.md'), 'utf8');
    assert.match(ownerRulesMd, /GA pack always shows 7 digits[\s\S]*LOCKED/, 'Rule 28 must be locked in docs/OWNER_RULES.md');

    // GA New Ticket window (dashed & continuous 14-digit) + Choose Box window
    await gaBrowser.evalJs(`(() => { document.querySelectorAll('dialog[open]').forEach(d => d.close()); window.state.shiftStatus = 'IN_PROGRESS'; window.renderHeaderAndMetrics?.(); })()`);
    await sleep(1100);
    await gaBrowser.evalJs(`window.processScannedBarcode('1910-0016625-007(142)')`);
    await sleep(250);
    const gaDash = await gaBrowser.evalJs(`({
      open: Boolean(document.getElementById('setTicketDetailsModal')?.open),
      packMeta: document.getElementById('setTicketMetaPackNum')?.textContent?.trim(),
      barcodeDisp: document.getElementById('setTicketBarcodeDisplay')?.textContent?.trim()
    })`);
    assert.equal(gaDash.open, true, 'GA Rule 28: New Ticket modal opens');
    assert.equal(gaDash.packMeta, '0016625', 'GA #setTicketMetaPackNum shows all 7 digits');
    assert.equal(gaDash.barcodeDisp, '1910-0016625-007 (142)', 'GA #setTicketBarcodeDisplay shows 7-digit pack without dash split');
    await gaBrowser.evalJs(`document.getElementById('btnTicketDetailsNext')?.click()`);
    await sleep(250);

    // Rescan in-stock pack -> Choose Box window (#setBoxModal)
    await sleep(1100);
    await gaBrowser.evalJs(`window.processScannedBarcode('19100016625007')`);
    await sleep(250);
    const gaBox = await gaBrowser.evalJs(`({
      open: Boolean(document.getElementById('setBoxModal')?.open),
      packDisp: document.getElementById('step2PackDisplay')?.textContent?.trim(),
      barcodeDisp: document.getElementById('step2BarcodeDisplay')?.textContent?.trim(),
      savedPack: window.state.inStockInventory?.find(p => String(p.packNumber || '').endsWith('16625'))?.packNumber
    })`);
    assert.equal(gaBox.open, true, 'GA Rule 28: Choose Box modal opens');
    assert.equal(gaBox.packDisp, 'Game 1910 · Pack 0016625', 'GA #step2PackDisplay shows all 7 digits');
    assert.match(gaBox.barcodeDisp, /^Barcode #1910-0016625-007 /, 'GA #step2BarcodeDisplay shows 7-digit pack without dash split');
    assert.equal(gaBox.savedPack, '0016625', 'GA saved packNumber remains 7 digits');
    await gaBrowser.evalJs(`document.querySelectorAll('dialog[open]').forEach(d => d.close())`);

    // SC New Ticket window + Choose Box window remain 6-digit + separate check digit
    const scChk = computeScCheckDigit('048379');
    await scBrowser.evalJs(`(() => { document.querySelectorAll('dialog[open]').forEach(d => d.close()); window.state.shiftStatus = 'IN_PROGRESS'; window.renderHeaderAndMetrics?.(); })()`);
    await sleep(1100);
    await scBrowser.evalJs(`window.processScannedBarcode(${JSON.stringify(`1703-048379-${scChk}-007 (022)`)})`);
    await sleep(250);
    const scDetails = await scBrowser.evalJs(`({
      open: Boolean(document.getElementById('setTicketDetailsModal')?.open),
      packMeta: document.getElementById('setTicketMetaPackNum')?.textContent?.trim(),
      barcodeDisp: document.getElementById('setTicketBarcodeDisplay')?.textContent?.trim()
    })`);
    assert.equal(scDetails.open, true, 'SC Rule 28: New Ticket modal opens');
    assert.equal(scDetails.packMeta, `048379 (Check: ${scChk})`, 'SC #setTicketMetaPackNum keeps 6 digits + Check');
    assert.equal(scDetails.barcodeDisp, `1703-048379-${scChk}-007 (022)`, 'SC #setTicketBarcodeDisplay unchanged');
    await scBrowser.evalJs(`document.getElementById('btnTicketDetailsNext')?.click()`);
    await sleep(250);

    await sleep(1100);
    await scBrowser.evalJs(`window.processScannedBarcode(${JSON.stringify(`1703-048379-${scChk}-007 (022)`)})`);
    await sleep(250);
    const scBox = await scBrowser.evalJs(`({
      open: Boolean(document.getElementById('setBoxModal')?.open),
      packDisp: document.getElementById('step2PackDisplay')?.textContent?.trim(),
      barcodeDisp: document.getElementById('step2BarcodeDisplay')?.textContent?.trim()
    })`);
    assert.equal(scBox.open, true, 'SC Rule 28: Choose Box modal opens');
    assert.equal(scBox.packDisp, 'Game 1703 · Pack 048379', 'SC #step2PackDisplay keeps 6 digits');
    assert.equal(scBox.barcodeDisp, `Barcode #1703-048379-${scChk}-007 (022)`, 'SC #step2BarcodeDisplay unchanged');
    await scBrowser.evalJs(`document.querySelectorAll('dialog[open]').forEach(d => d.close())`);
  });

  await test('Rule 29 & 30 (unit): docs locked, unscanned End Shift boxes count 0 everywhere & reconcileConflictingStates never invents ticketsSold', async () => {
    const ownerRulesMd = fs.readFileSync(path.join(ROOT, 'docs', 'OWNER_RULES.md'), 'utf8');
    assert.match(ownerRulesMd, /R1 — Only real sales count[\s\S]*LOCKED/, 'Rule 29 (R1) must be locked in docs/OWNER_RULES.md');
    assert.match(ownerRulesMd, /R2 — A box not scanned at End Shift counts 0[\s\S]*LOCKED/, 'Rule 30 (R2) must be locked in docs/OWNER_RULES.md');

    for (const jur of ['GA', 'SC']) {
      const unscannedActive = makeSlot(1, { status: 'ACTIVE', jurisdiction: jur, price: 2, packSize: 150, packNumber: jur === 'GA' ? '0011011' : '020101', startTicket: 0, currentTicket: 12, ticketsSold: 12, scannedInEndShift: false });
      const scannedActive = makeSlot(10, { status: 'ACTIVE', jurisdiction: jur, price: 2, packSize: 150, packNumber: jur === 'GA' ? '0016625' : '048371', startTicket: 0, currentTicket: 47, ticketsSold: 47, scannedInEndShift: true });
      const soldOutHist = makeSlot(11, { status: 'SOLD_OUT', isSoldOut: true, jurisdiction: jur, price: 2, packSize: 150, packNumber: jur === 'GA' ? '0016624' : '048372', startTicket: 11, closeTicket: 150, ticketsSold: 139, scannedInEndShift: false });

      assert.equal(computeReportBoxSoldCount(unscannedActive, { jurisdiction: jur }), 0, `${jur}: unscanned active must return 0 even when stale ticketsSold=12`);
      assert.equal(computeReportBoxSoldCount(scannedActive, { jurisdiction: jur }), 47, `${jur}: scanned active counts 47`);
      assert.equal(computeReportBoxSoldCount(soldOutHist, { jurisdiction: jur }), 139, `${jur}: sold-out record with scannedInEndShift=false keeps 139`);

      const closedState = {
        storeId: `s_r29_${jur}`, lotteryJurisdiction: jur, totalBoxes: 15, shiftStatus: 'SHIFT_ENDED', shiftNumber: 1,
        shiftId: `sh_r29_${jur}`, shiftStartedAt: nowIso, shiftEndedAt: nowIso,
        slots: makeSlots(15, { 1: unscannedActive, 10: scannedActive, 11: soldOutHist }),
        soldOutThisShift: [soldOutHist], shiftHistory: [], dayReportCorrections: []
      };
      const histRes = getHistoryScreenData(closedState);
      const histRec = histRes.shifts[0];
      assert.equal(histRec.tickets, 186, `${jur}: closed shift record tickets = 47 + 139`);
      assert.equal(histRec.sales, 372, `${jur}: closed shift record sales = $94 + $278`);
      const dr = getScreenDayReportData(closedState, { showEmptyBoxes: false });
      assert.equal(dr.totalTickets, 186, `${jur}: day report tickets = 186`);
      assert.equal(dr.totalSales, 372, `${jur}: day report sales = 372`);

      const locInProg = {
        storeId: `s_r29_${jur}`, lotteryJurisdiction: jur, shiftStatus: 'IN_PROGRESS', shiftNumber: 1, shiftId: `sh_r29_${jur}`, shiftStartedAt: nowIso,
        slots: makeSlots(15, { 1: { ...unscannedActive, ticketsSold: 12 }, 10: { ...scannedActive, currentTicket: 10, ticketsSold: 10, scannedInEndShift: false } })
      };
      const srvClosed = {
        storeId: `s_r29_${jur}`, lotteryJurisdiction: jur, shiftStatus: 'SHIFT_ENDED', shiftNumber: 1, shiftId: `sh_r29_${jur}`, shiftStartedAt: nowIso,
        slots: makeSlots(15, { 1: { ...unscannedActive, ticketsSold: 0, scannedInEndShift: false }, 10: scannedActive })
      };
      const reconciled = reconcileConflictingStates(srvClosed, locInProg);
      const rBox1 = reconciled.slots.find(s => Number(s.boxNumber) === 1);
      assert.equal(rBox1.ticketsSold, 0, `${jur}: reconcileConflictingStates must keep unscanned box ticketsSold=0 across End Shift / closed`);
    }
  });

  await test('Rule 29 & 30 (GA & SC E2E): proofs a-e (unscanned 0 across all views & conflict, Out There, unscanned Sold Out, correction, next-shift cumulative)', async () => {
    for (const cfg of [
      {
        jur: 'GA', sid: 'store_r29_ga', user: 'r29ga', pw: gaPw,
        midScanB2: '1417-0011011-012', endScanB1: '1910-0016625-047', nextShiftScanBox1: '1417-0011011-015',
        expectedShift1Tickets: 186, expectedShift1Sales: 372, expectedShift1Str: '$372.00',
        outThereBox: 9, unscannedSoldOutBox: 7, unscannedSoldOutPrice: 30, unscannedSoldOutSize: 10
      },
      {
        jur: 'SC', sid: 'store_r29_sc', user: 'r29sc', pw: scPw,
        midScanB2: `1646-020101-${computeScCheckDigit('020101')}-010`, endScanB1: `1703-048371-${computeScCheckDigit('048371')}-005`, nextShiftScanBox1: `1646-020101-${computeScCheckDigit('020101')}-015`,
        expectedShift1Tickets: 5, expectedShift1Sales: 50, expectedShift1Str: '$50.00',
        outThereBox: 9, unscannedSoldOutBox: 6, unscannedSoldOutPrice: 1, unscannedSoldOutSize: 300
      }
    ]) {
      const b1 = await openBrowser(`${baseUrl}/signin`);
      const b2 = await openBrowser(`${baseUrl}/signin`);
      try {
        await signInBrowser(b1, cfg.user, cfg.pw, cfg.sid);
        await signInBrowser(b2, cfg.user, cfg.pw, cfg.sid);

        // Enter End Shift on Device 1 & scan only Box 10
        await b1.evalJs(`document.getElementById('mainShiftActionBtn')?.click()`);
        await sleep(250);
        await b1.evalJs(`window.processScannedBarcode(${JSON.stringify(cfg.endScanB1)})`);
        await sleep(350);

        // Mark Box 9 "Out There" via real UI box card click -> #btnEsrDeclareOutThere (Proof c: stays 0, stays open)
        await b1.evalJs(`(() => {
          const numEl = Array.from(document.querySelectorAll('.box-main-number')).find(el => el.textContent.trim() === String(${cfg.outThereBox}));
          numEl?.click();
        })()`);
        assert.equal(await waitFor(() => b1.evalJs(`Boolean(document.getElementById('endShiftTicketReviewModal')?.open)`), 5000), true, `${cfg.jur} Proof c: Out There modal opens`);
        await b1.evalJs(`document.getElementById('btnEsrDeclareOutThere')?.click()`);
        await sleep(250);
        const box9OutThere = await b1.evalJs(`(() => { const s = window.state.slots.find(x => Number(x.boxNumber) === ${cfg.outThereBox}); return { declared: Boolean(s?.declaredOutThere), ticketsSold: s?.ticketsSold, status: s?.status }; })()`);
        assert.equal(box9OutThere.declared, true, `${cfg.jur} Proof c: Box 9 marked Out There`);
        assert.equal(box9OutThere.status, 'ACTIVE', `${cfg.jur} Proof c: Box 9 stays ACTIVE`);

        // Close Shift #1
        await b1.evalJs(`document.getElementById('mainShiftActionBtn')?.click()`);
        assert.equal(await waitFor(() => b1.evalJs(`Boolean(document.getElementById('endShiftConfirmModal')?.open)`), 8000), true, `${cfg.jur} Proof a: End Shift confirm modal opens`);
        await b1.evalJs(`document.getElementById('confConfirmBtn')?.click()`);
        assert.equal(await waitFor(() => b1.evalJs(`window.state?.shiftStatus === 'SHIFT_ENDED'`), 10000), true);
        await sleep(1600);

        // Trigger stale IN_PROGRESS Device 2 scan & conflict resolution AFTER Shift #1 closed
        await b2.evalJs(`window.processScannedBarcode(${JSON.stringify(cfg.midScanB2)})`);
        await sleep(2600);

        // Reload Device 1 & check ALL screens match exact expectedShift1Sales
        await b1.send('Page.reload', { ignoreCache: true });
        assert.equal(await waitFor(() => b1.evalJs(`window.state?.storeId === ${JSON.stringify(cfg.sid)} && typeof window.getScreenDayReportData === 'function'`), 20000), true);
        await sleep(500);

        const checks = await b1.evalJs(`(() => {
          const grHeader = document.getElementById('repDocTotalAmount')?.textContent?.trim();
          const grSub = document.getElementById('repDocSubtotal')?.textContent?.trim();
          const grGrand = document.getElementById('repDocGrandSales')?.textContent?.trim();
          const grDrop = document.getElementById('repDocTotalDrop')?.textContent?.trim();
          document.getElementById('navHistory')?.click();
          const histSales = document.querySelector('#histTableBody tr .rpt-td-sales')?.textContent?.trim();
          const histTickets = document.querySelector('#histTableBody tr .rpt-td-tickets')?.textContent?.trim();
          document.querySelector('#histTableBody tr .btn-rpt-view')?.click();
          const mvHeader = document.getElementById('modalRepDocTotalAmount')?.textContent?.trim();
          const mvSub = document.getElementById('modalRepDocSubtotal')?.textContent?.trim();
          document.getElementById('modalShiftReportViewer')?.close?.();
          const dr = window.getScreenDayReportData(window.state, { showEmptyBoxes: false });
          document.getElementById('tabSettlement')?.click();
          const stTickets = document.getElementById('stTicketsSold')?.textContent?.trim();
          const stSales = document.getElementById('stTicketSales')?.textContent?.trim();
          document.getElementById('closeSettlementModalBtn')?.click();
          return { grHeader, grSub, grGrand, grDrop, histSales, histTickets, mvHeader, mvSub, drTickets: dr.totalTickets, drSales: dr.totalSales, stTickets, stSales };
        })()`);
        assert.equal(checks.grHeader, `Total ${cfg.expectedShift1Str}`, `${cfg.jur} Proof a: Get Report header`);
        assert.equal(checks.grSub, cfg.expectedShift1Str, `${cfg.jur} Proof a: Get Report subtotal`);
        assert.equal(checks.grGrand, cfg.expectedShift1Str, `${cfg.jur} Proof a: Get Report grandSales`);
        assert.equal(checks.grDrop, cfg.expectedShift1Str, `${cfg.jur} Proof a: Get Report totalDrop`);
        assert.equal(checks.histSales, cfg.expectedShift1Str, `${cfg.jur} Proof a: Reports row`);
        assert.equal(checks.histTickets, String(cfg.expectedShift1Tickets), `${cfg.jur} Proof a: Reports row tickets`);
        assert.equal(checks.mvHeader, `Total ${cfg.expectedShift1Str}`, `${cfg.jur} Proof a: Reports > View header`);
        assert.equal(checks.mvSub, cfg.expectedShift1Str, `${cfg.jur} Proof a: Reports > View summary`);
        assert.equal(checks.drSales, cfg.expectedShift1Sales, `${cfg.jur} Proof a: Day Report sales`);
        assert.equal(checks.stSales, cfg.expectedShift1Str, `${cfg.jur} Proof a: Settlement sales`);

        // Proof e: Manual correction on closed Shift #1 changes report total
        const curState = await b1.evalJs(`window.state`);
        const corrState = JSON.parse(JSON.stringify(curState));
        const b1Slot = corrState.slots.find(s => Number(s.boxNumber) === 1);
        b1Slot.scannedInEndShift = true;
        corrState.dayReportCorrections = [{
          id: `corr_r29_${cfg.jur}`,
          targetDate: new Date().toLocaleDateString('en-CA'),
          shiftNumber: 1,
          boxNumber: 1,
          packNumber: b1Slot.packNumber,
          origOpen: 0,
          origClose: b1Slot.currentTicket,
          origSold: 0,
          origAmount: 0,
          newOpen: 0,
          newClose: 5,
          newSold: 5,
          newAmount: 5 * b1Slot.price,
          reason: 'Owner manual correction test'
        }];
        const drAfterCorr = getScreenDayReportData(corrState, { showEmptyBoxes: false });
        assert.equal(drAfterCorr.totalSales, cfg.expectedShift1Sales + 5, `${cfg.jur} Proof e: manual correction works (+5)`);

        // Proof b & d: Start Shift #2 -> Box 1 stays at opening 000; scan Box 1 at 015 -> counts all 15 tickets once; mark unscannedSoldOutBox Sold Out in End Shift modal
        await b1.evalJs(`document.getElementById('navSellCounter')?.click()`);
        await sleep(200);
        await b1.evalJs(`document.getElementById('mainShiftActionBtn')?.click()`);
        await sleep(300);
        await b1.evalJs(`document.getElementById('mainShiftActionBtn')?.click()`);
        await sleep(250);
        await b1.evalJs(`window.processScannedBarcode(${JSON.stringify(cfg.nextShiftScanBox1)})`);
        await sleep(300);
        const box1InShift2 = await b1.evalJs(`(() => { const s = window.state.slots.find(x => Number(x.boxNumber) === 1); return { start: s.startTicket, cur: s.currentTicket, scanned: s.scannedInEndShift }; })()`);
        assert.equal(box1InShift2.start, 0, `${cfg.jur} Proof b: Box 1 opening stays 000 in Shift #2`);
        assert.equal(box1InShift2.cur, 15, `${cfg.jur} Proof b: Box 1 closes at 015 in Shift #2`);
        await b1.evalJs(`document.getElementById('mainShiftActionBtn')?.click()`);
        assert.equal(await waitFor(() => b1.evalJs(`Boolean(document.getElementById('endShiftConfirmModal')?.open)`), 8000), true, `${cfg.jur} Proof b/d: End Shift confirm modal opens`);
        // Proof d: select unscannedSoldOutBox in End Shift modal's unscanned panel before Confirm
        await b1.evalJs(`(() => {
          const cb = document.querySelector('#unscannedConfirmList .unscanned-select-cb[data-box="${cfg.unscannedSoldOutBox}"]');
          if (cb) { cb.checked = true; cb.dispatchEvent(new Event('change', { bubbles: true })); }
        })()`);
        await sleep(150);
        await b1.evalJs(`document.getElementById('confConfirmBtn')?.click()`);
        assert.equal(await waitFor(() => b1.evalJs(`window.state?.shiftStatus === 'SHIFT_ENDED' && window.state?.shiftNumber === 2`), 10000), true);
        await sleep(300);
        const shift2Checks = await b1.evalJs(`(() => {
          const s1 = window.state.slots.find(x => Number(x.boxNumber) === 1);
          const soTarget = (window.state.soldOutThisShift || []).find(x => Number(x.boxNumber) === ${cfg.unscannedSoldOutBox});
          return {
            box1Sold: s1 ? s1.ticketsSold : -1,
            unscannedSoldOutCount: soTarget ? soTarget.ticketsSold : -1,
            unscannedSoldOutAmt: soTarget ? soTarget.salesAmount : -1
          };
        })()`);
        assert.equal(shift2Checks.box1Sold, 15, `${cfg.jur} Proof b: Shift #2 counts exact 15 tickets (000->015) once, never lost`);
        assert.equal(shift2Checks.unscannedSoldOutCount, cfg.unscannedSoldOutSize, `${cfg.jur} Proof d: unscanned Sold Out box counted remaining ${cfg.unscannedSoldOutSize} tickets`);
        assert.equal(shift2Checks.unscannedSoldOutAmt, cfg.unscannedSoldOutSize * cfg.unscannedSoldOutPrice, `${cfg.jur} Proof d: unscanned Sold Out amount matches`);
      } finally {
        for (const br of [b1, b2]) {
          try { br.ws?.close(); } catch {}
          try { br.chrome?.kill('SIGKILL'); } catch {}
          try { fs.rmSync(br.prof, { recursive: true, force: true }); } catch {}
        }
      }
    }
  });

  await test('Rule 31 (docs + GA & SC browsers): Get Report new-book activation popup only in SCANNING_END_SHIFT', async () => {
    const ownerRulesMd = fs.readFileSync(path.join(ROOT, 'docs', 'OWNER_RULES.md'), 'utf8');
    assert.match(ownerRulesMd, /Get Report New-Book Activation Popup[\s\S]*LOCKED/, 'Rule 31 must be locked in docs/OWNER_RULES.md');

    const gaChkPack = (b, t) => `14170${b}${String(t).padStart(3, '0')}`;
    for (const cfg of [
      {
        jur: 'GA', cdp: gaBrowser,
        b1: gaChkPack('550001', 12),
        b2: `14180550002010`,
        dupB1: gaChkPack('550001', 12),
        expectedPack1: '0550001',
        expectedSold1: 12
      },
      {
        jur: 'SC', cdp: scBrowser,
        b1: `1703-550001-${computeScCheckDigit('550001')}-006`,
        b2: `1685-550002-${computeScCheckDigit('550002')}-010`,
        dupB1: `1703-550001-${computeScCheckDigit('550001')}-006`,
        expectedPack1: '550001',
        expectedSold1: 6
      }
    ]) {
      await cfg.cdp.evalJs(`(() => {
        document.querySelectorAll('dialog[open]').forEach(d => d.close());
        window.state.shiftStatus = 'IN_PROGRESS';
        window.state.inStockInventory = window.state.inStockInventory || [];
        window.state.slots.forEach(s => { if (Number(s.boxNumber) >= 50) { s.status = 'EMPTY'; s.packNumber = null; s.needsActivation = false; } });
        window.renderHeaderAndMetrics?.();
        window.renderDispenserRack?.();
      })()`);
      await sleep(1100);
      // Normal shift must NOT open #endShiftNewBookPopup
      await cfg.cdp.evalJs(`window.processScannedBarcode(${JSON.stringify(cfg.b1)})`);
      await sleep(250);
      const normalOpen = await cfg.cdp.evalJs(`({
        esPopup: Boolean(document.getElementById('endShiftNewBookPopup')?.open),
        boxOrDetails: Boolean(document.getElementById('setBoxModal')?.open || document.getElementById('setTicketDetailsModal')?.open)
      })`);
      assert.equal(normalOpen.esPopup, false, `${cfg.jur}: IN_PROGRESS must never open endShiftNewBookPopup`);
      assert.equal(normalOpen.boxOrDetails, true, `${cfg.jur}: IN_PROGRESS keeps existing dialog`);
      await cfg.cdp.evalJs(`document.querySelectorAll('dialog[open]').forEach(d => d.close())`);

      // Switch to SCANNING_END_SHIFT, put book 1 in Safe at 000 so Start=000
      await cfg.cdp.evalJs(`(() => {
        window.state.shiftStatus = 'SCANNING_END_SHIFT';
        const ex = (window.state.inStockInventory || []).find(p => String(p.packNumber || '').includes(${JSON.stringify(cfg.expectedPack1)}));
        if (ex) { ex.boxNumber = null; ex.startTicket = 0; ex.position = '000'; }
        else {
          window.state.inStockInventory.unshift({
            id: 'r31_' + Date.now(), barcodePrefix: ${cfg.jur === 'SC' ? "'1703'" : "'1417'"},
            gameName: ${cfg.jur === 'SC' ? "'Mighty Jumbo Bucks'" : "'5X Money'"}, price: ${cfg.jur === 'SC' ? 10 : 1},
            packSizeNum: ${cfg.jur === 'SC' ? 30 : 300}, packNumber: ${JSON.stringify(cfg.expectedPack1)},
            jurisdiction: ${JSON.stringify(cfg.jur)}, status: 'IN_STOCK', boxNumber: null, startTicket: 0, position: '000'
          });
        }
        window.renderHeaderAndMetrics?.();
      })()`);
      await sleep(1100);
      await cfg.cdp.evalJs(`window.processScannedBarcode(${JSON.stringify(cfg.b1)})`);
      await sleep(250);
      const step1 = await cfg.cdp.evalJs(`({
        open: Boolean(document.getElementById('endShiftNewBookPopup')?.open),
        title: document.getElementById('esNbPopupTitle')?.textContent?.trim(),
        soldLine: document.getElementById('esNbSingleSoldLine')?.textContent?.trim(),
        startVal: document.getElementById('esNbSingleStartInput')?.value
      })`);
      assert.equal(step1.open, true, `${cfg.jur}: SCANNING_END_SHIFT opens endShiftNewBookPopup`);
      assert.equal(step1.title, 'New book scanned: activate it');
      assert.equal(step1.startVal, '0');
      assert.ok(step1.soldLine?.includes(`${cfg.expectedSold1} tickets`), `${cfg.jur}: expected ${cfg.expectedSold1} tickets in '${step1.soldLine}'`);

      // Duplicate scan speaks/shows already scanned without adding row
      await sleep(1100);
      await cfg.cdp.evalJs(`window.processScannedBarcode(${JSON.stringify(cfg.dupB1)})`);
      await sleep(250);
      const afterDup = await cfg.cdp.evalJs(`({
        title: document.getElementById('esNbPopupTitle')?.textContent?.trim(),
        cardTitle: document.getElementById('scanActionTitle')?.textContent?.trim()
      })`);
      assert.equal(afterDup.title, 'New book scanned: activate it', `${cfg.jur}: duplicate scan must not add 2nd row`);
      assert.equal(afterDup.cardTitle, 'This ticket is already scanned');

      // Second new book appends row -> Activate all 2
      await sleep(1100);
      await cfg.cdp.evalJs(`window.processScannedBarcode(${JSON.stringify(cfg.b2)})`);
      await sleep(250);
      const multi = await cfg.cdp.evalJs(`({
        title: document.getElementById('esNbPopupTitle')?.textContent?.trim(),
        rows: document.querySelectorAll('.es-nb-multi-row').length,
        btn: document.getElementById('btnEsNbActivate')?.textContent?.trim()
      })`);
      assert.equal(multi.title, '2 new books to activate');
      assert.equal(multi.rows, 2);
      assert.equal(multi.btn, 'Activate all 2');

      // Choose empty boxes 50 & 51 -> Activate all 2
      await cfg.cdp.evalJs(`(() => {
        const inputs = Array.from(document.querySelectorAll('.es-nb-row-box-input'));
        if (inputs[0]) { inputs[0].value = '50'; inputs[0].dispatchEvent(new Event('input', { bubbles: true })); }
        if (inputs[1]) { inputs[1].value = '51'; inputs[1].dispatchEvent(new Event('input', { bubbles: true })); }
        document.getElementById('btnEsNbActivate')?.click();
      })()`);
      await sleep(300);
      const done = await cfg.cdp.evalJs(`(() => {
        const s50 = window.state.slots.find(s => Number(s.boxNumber) === 50);
        const s51 = window.state.slots.find(s => Number(s.boxNumber) === 51);
        return {
          closed: !document.getElementById('endShiftNewBookPopup')?.open,
          s50Ok: Boolean(s50 && s50.status === 'ACTIVE' && !s50.needsActivation && s50.scannedInEndShift && s50.ticketsSold === ${cfg.expectedSold1}),
          s51Ok: Boolean(s51 && s51.status === 'ACTIVE' && !s51.needsActivation && s51.scannedInEndShift)
        };
      })()`);
      assert.equal(done.closed, true);
      assert.equal(done.s50Ok, true, `${cfg.jur}: Box 50 activated with exact sold count`);
      assert.equal(done.s51Ok, true, `${cfg.jur}: Box 51 activated via Activate all 2`);

      await cfg.cdp.evalJs(`(() => { window.state.shiftStatus = 'IN_PROGRESS'; window.renderHeaderAndMetrics?.(); })()`);
    }
  });

  await test('Rule 32 (docs + GA & SC browsers): Settings "-" removes empty & earlier-day SOLD_OUT boxes, blocks today SOLD_OUT/ACTIVE/PENDING with sfx.alert toast', async () => {
    const ownerRulesMd = fs.readFileSync(path.join(ROOT, 'docs', 'OWNER_RULES.md'), 'utf8');
    assert.match(ownerRulesMd, /Settings `"-"` removes empty or earlier-day `SOLD_OUT` boxes[\s\S]*LOCKED/, 'Rule 32 must be locked in docs/OWNER_RULES.md');

    for (const cfg of [
      { jur: 'GA', cdp: gaBrowser },
      { jur: 'SC', cdp: scBrowser }
    ]) {
      const res = await cfg.cdp.evalJs(`(() => {
        const errors = [];
        const onErr = (e) => errors.push(String(e.message || e.error || e));
        window.addEventListener('error', onErr);
        try {
          const origSlots = JSON.parse(JSON.stringify(window.state.slots || []));
          const origTotal = window.state.totalSlots;
          const origHistory = JSON.parse(JSON.stringify(window.state.shiftHistory || []));
          const origSoldOut = JSON.parse(JSON.stringify(window.state.soldOutThisShift || []));
          const origStatus = window.state.shiftStatus;

          try {
            window.state.shiftStatus = 'IN_PROGRESS';
            window.state.soldOutThisShift = [];
            const yesterdayIso = new Date(Date.now() - 86400000).toISOString();
            const todayIso = new Date().toISOString();
            const makeEmpty = (b) => ({ boxNumber: b, status: 'EMPTY', gameId: null, gameName: null, price: null, packNumber: null, packSize: null, startTicket: 0, currentTicket: 0, ticketsSold: 0, scannedBarcodes: [], soldBarcodes: [] });
            const slots = Array.from({ length: 6 }, (_, i) => makeEmpty(i + 1));
            // Box 1: ACTIVE
            slots[0] = { ...makeEmpty(1), status: 'ACTIVE', gameId: ${cfg.jur === 'SC' ? "'sc1703'" : "'g1417'"}, gameName: 'Test Active', price: 5, packSize: 60, packNumber: ${cfg.jur === 'SC' ? "'111111'" : "'0111111'"}, jurisdiction: ${JSON.stringify(cfg.jur)}, startTicket: 0, currentTicket: 2 };
            // Box 4: earlier-day carried-over SOLD_OUT -> removable
            slots[3] = { ...makeEmpty(4), status: 'SOLD_OUT', isSoldOut: true, carriedOverSoldOut: true, gameId: ${cfg.jur === 'SC' ? "'sc1703'" : "'g1417'"}, gameName: 'Old Sold Out', price: 5, packSize: 60, packNumber: ${cfg.jur === 'SC' ? "'222222'" : "'0222222'"}, jurisdiction: ${JSON.stringify(cfg.jur)}, startTicket: 0, currentTicket: 60 };
            // Box 6: carried-over SOLD_OUT from today's closed shift -> MUST block "-"
            slots[5] = { ...makeEmpty(6), status: 'SOLD_OUT', isSoldOut: true, carriedOverSoldOut: true, gameId: ${cfg.jur === 'SC' ? "'sc1703'" : "'g1417'"}, gameName: 'Today Sold Out', price: 5, packSize: 60, packNumber: ${cfg.jur === 'SC' ? "'333333'" : "'0333333'"}, jurisdiction: ${JSON.stringify(cfg.jur)}, startTicket: 0, currentTicket: 60 };
            window.state.slots = slots;
            window.state.totalSlots = 6;
            window.state.shiftHistory = [
              { id: 'r32_yest', shiftNumber: 1, startedAt: yesterdayIso, endedAt: yesterdayIso, slotsSnapshot: [{ boxNumber: 4, status: 'SOLD_OUT', isSoldOut: true, carriedOverSoldOut: false, packNumber: slots[3].packNumber, jurisdiction: ${JSON.stringify(cfg.jur)} }], soldOutSnapshot: [{ boxNumber: 4, packNumber: slots[3].packNumber, isSoldOut: true, jurisdiction: ${JSON.stringify(cfg.jur)} }] },
              { id: 'r32_today', shiftNumber: 1, startedAt: todayIso, endedAt: todayIso, slotsSnapshot: [{ boxNumber: 6, status: 'SOLD_OUT', isSoldOut: true, carriedOverSoldOut: false, packNumber: slots[5].packNumber, jurisdiction: ${JSON.stringify(cfg.jur)} }], soldOutSnapshot: [{ boxNumber: 6, packNumber: slots[5].packNumber, isSoldOut: true, jurisdiction: ${JSON.stringify(cfg.jur)} }] }
            ];

            document.getElementById('navSettings')?.click();
            document.querySelector('.btn-settings-top-tab[data-tab="boxes"]')?.click();
            const capToday = document.getElementById('settingsBoxesCaptionNote')?.textContent?.trim();
            const tc = document.getElementById('toastContainer');
            if (tc) tc.innerHTML = '';
            document.getElementById('btnSettingsBoxesMinus')?.click();
            const afterTodayBlocked = window.state.totalSlots;
            const toastTodayBlocked = tc?.textContent?.trim() || '';

            // Now remove box 6 -> box 5 is empty, box 4 is earlier-day SOLD_OUT -> "-" removes down to box 1!
            window.state.slots.pop();
            window.state.totalSlots = 5;
            document.querySelector('.btn-settings-top-tab[data-tab="boxes"]')?.click();
            const capEarlier = document.getElementById('settingsBoxesCaptionNote')?.textContent?.trim();
            for (let i = 0; i < 4; i++) document.getElementById('btnSettingsBoxesMinus')?.click();
            const afterEarlierRemoved = window.state.totalSlots;

            // Now box 3 PENDING_ACTIVATION blocks "-" at 3
            window.state.slots.push(makeEmpty(2));
            window.state.slots.push({ ...makeEmpty(3), status: 'PENDING_ACTIVATION', needsActivation: true, packNumber: ${cfg.jur === 'SC' ? "'444444'" : "'0444444'"}, jurisdiction: ${JSON.stringify(cfg.jur)} });
            window.state.totalSlots = 3;
            document.querySelector('.btn-settings-top-tab[data-tab="boxes"]')?.click();
            if (tc) tc.innerHTML = '';
            document.getElementById('btnSettingsBoxesMinus')?.click();
            const afterPendingBlocked = window.state.totalSlots;
            const toastPendingBlocked = tc?.textContent?.trim() || '';

            return { errors, capToday, afterTodayBlocked, toastTodayBlocked, capEarlier, afterEarlierRemoved, afterPendingBlocked, toastPendingBlocked };
          } finally {
            window.state.slots = origSlots;
            window.state.totalSlots = origTotal;
            window.state.shiftHistory = origHistory;
            window.state.soldOutThisShift = origSoldOut;
            window.state.shiftStatus = origStatus;
            document.getElementById('navDashboard')?.click();
            window.renderHeaderAndMetrics?.();
            window.renderDispenserRack?.();
            window.renderSlotsRibbon?.();
          }
        } finally {
          window.removeEventListener('error', onErr);
        }
      })()`);
      assert.deepEqual(res.errors, [], `${cfg.jur}: zero JS errors during Settings "-" checks`);
      assert.ok(res.capToday?.includes('(highest occupied: 6)'), `${cfg.jur}: today SOLD_OUT box 6 shows highest occupied 6`);
      assert.equal(res.afterTodayBlocked, 6, `${cfg.jur}: today SOLD_OUT box 6 blocks "-"`);
      assert.ok(res.toastTodayBlocked.includes('(highest occupied: 6)'), `${cfg.jur}: blocked toast shown via sfx.alert()`);
      assert.ok(res.capEarlier?.includes('(highest occupied: 1)'), `${cfg.jur}: earlier-day SOLD_OUT box 4 ignored by caption floor`);
      assert.equal(res.afterEarlierRemoved, 1, `${cfg.jur}: "-" removes empty box 5 & earlier-day SOLD_OUT box 4 down to active box 1`);
      assert.equal(res.afterPendingBlocked, 3, `${cfg.jur}: NEEDS ACTIVATION box 3 blocks "-"`);
      assert.ok(res.toastPendingBlocked.includes('(highest occupied: 3)'), `${cfg.jur}: NEEDS ACTIVATION toast shown`);
    }
  });

  await test('Rule 33 (docs + GA & SC browsers): Manual money amounts accept cents (2 decimals), keyboard and on-screen keypad', async () => {
    const ownerRulesMd = fs.readFileSync(path.join(ROOT, 'docs', 'OWNER_RULES.md'), 'utf8');
    assert.match(ownerRulesMd, /Manual money amounts accept cents \(2 decimals\)\.[\s\S]*LOCKED/, 'Rule 33 must be locked in docs/OWNER_RULES.md');

    for (const cfg of [
      { jur: 'GA', cdp: gaBrowser },
      { jur: 'SC', cdp: scBrowser }
    ]) {
      const res = JSON.parse(await cfg.cdp.evalJs(`(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const out = { keys: {}, pad: {} };
        document.querySelectorAll('dialog[open]').forEach((d) => d.close());
        const modal = document.getElementById('endShiftConfirmModal');
        modal.showModal();
        for (const id of ['inputManualOnlineSales', 'confTerminalOnlineCashes', 'confTerminalCashes']) {
          const el = document.getElementById(id);
          const orig = el.value;
          out.keys[id] = [];
          for (const text of ['12.50', '12.505', '12']) {
            el.value = '';
            el.focus();
            for (const key of text) {
              window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
              await wait(215);
            }
            await wait(300);
            out.keys[id].push(el.value);
          }
          el.value = orig;
        }
        modal.close();
        const pad = document.getElementById('terminalReconcileModal');
        pad.showModal();
        for (const id of ['inputTermOnlineSale', 'inputTermOnlineCashOut', 'inputTermScratchOffCash']) {
          const el = document.getElementById(id);
          const orig = el.value;
          out.pad[id] = [];
          for (const text of ['0.75', '100.055', '12']) {
            el.focus();
            el.dispatchEvent(new Event('focus'));
            document.getElementById('keyTermClear').click();
            for (const key of text) pad.querySelector('.key-num-term[data-val="' + key + '"]').click();
            out.pad[id].push(el.value);
          }
          el.value = orig;
        }
        pad.close();
        return JSON.stringify(out);
      })()`));
      for (const [id, got] of Object.entries(res.keys)) assert.deepEqual(got, ['12.50', '12.50', '12'], `${cfg.jur}: typed amounts keep cents in #${id}`);
      for (const [id, got] of Object.entries(res.pad)) assert.deepEqual(got, ['0.75', '100.05', '12'], `${cfg.jur}: keypad amounts keep cents in #${id}`);
    }
  });

  await test('Rule 34 (docs + GA & SC browsers): Each tab uses its own signed-in store; a store never borrows another store\'s state or data', async () => {
    const ownerRulesMd = fs.readFileSync(path.join(ROOT, 'docs', 'OWNER_RULES.md'), 'utf8');
    assert.match(ownerRulesMd, /Each tab uses its own signed-in store; a store never borrows another store's state or data\.[\s\S]*LOCKED/, 'Rule 34 must be locked in docs/OWNER_RULES.md');

    for (const cfg of [
      { jur: 'GA', cdp: gaBrowser, own: 'store_amigo', other: 'store_anish' },
      { jur: 'SC', cdp: scBrowser, own: 'store_anish', other: 'store_amigo' }
    ]) {
      const res = JSON.parse(await cfg.cdp.evalJs(`(() => {
        const keys = ['lotto_session_user', 'lotto_current_store_id'];
        const saved = [sessionStorage, localStorage].map((s) => keys.map((k) => s.getItem(k)));
        const put = (s, k, v) => (v === null ? s.removeItem(k) : s.setItem(k, v));
        const out = {};
        try {
          const session = (o) => put(sessionStorage, 'lotto_session_user', o && JSON.stringify(o));
          put(sessionStorage, 'lotto_current_store_id', null);
          session({ storeId: '${cfg.own}', isAdmin: false });
          for (const v of ['${cfg.other}', 'store_admin', null]) { put(localStorage, 'lotto_current_store_id', v); (out.store = out.store || []).push(window.getCurrentStoreId()); }
          session({ storeId: 'store_admin', isAdmin: true });
          put(localStorage, 'lotto_current_store_id', '${cfg.own}');
          out.admin = [window.getCurrentStoreId()];
          put(sessionStorage, 'lotto_current_store_id', '${cfg.other}');
          out.admin.push(window.getCurrentStoreId());
          session(null);
          put(sessionStorage, 'lotto_current_store_id', null);
          put(localStorage, 'lotto_current_store_id', null);
          out.unknown = window.getCurrentStoreId();
        } finally {
          [sessionStorage, localStorage].forEach((s, i) => keys.forEach((k, j) => put(s, k, saved[i][j])));
        }
        return JSON.stringify(out);
      })()`));
      assert.deepEqual(res.store, [cfg.own, cfg.own, cfg.own], `${cfg.jur}: another tab never changes this tab's store`);
      assert.deepEqual(res.admin, ['store_admin', cfg.other], `${cfg.jur}: an admin tab follows only its own store choice`);
      assert.equal(res.unknown, '', `${cfg.jur}: an unknown store is never another store`);
    }
  });

  await test('Rule 35 (docs + server + GA & SC waiting lists): Waiting items and requests go only to their own store', async () => {
    const ownerRulesMd = fs.readFileSync(path.join(ROOT, 'docs', 'OWNER_RULES.md'), 'utf8');
    assert.match(ownerRulesMd, /Waiting items and requests go only to their own store\.[\s\S]*LOCKED/, 'Rule 35 must be locked in docs/OWNER_RULES.md');

    const serverSrc = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8').replace(/\r\n/g, '\n');
    const guard = serverSrc.slice(serverSrc.indexOf('async function requireStoreActive('), serverSrc.indexOf("app.post('/api/auth/login'"));
    assert.equal((guard.match(/code: 'STORE_REQUIRED'/g) || []).length >= 2, true, 'A store request without a store id is refused');
    const routes = serverSrc.split(/\n(?=app\.(?:get|post|put|patch|delete)\()/).filter((r) => /^app\.[^\n]*requireStoreActive/.test(r)).map((r) => r.slice(0, r.indexOf('\n});') + 1));
    assert.ok(routes.length > 40, 'Store routes found');
    assert.deepEqual(routes.filter((r) => /\|\| 'store_amigo'/.test(r)).map((r) => r.split('\n')[0]), [], 'No store route falls back to Amigo');

    const { flushPendingOfflineQueues, retryFailedSyncItems } = await import('../src/dbSync.js');
    const names = ['localStorage', 'sessionStorage', 'window', 'fetch'];
    const before = names.map((k) => Object.getOwnPropertyDescriptor(globalThis, k));
    try {
      for (const [own, other, ownBook, otherBook] of [['store_amigo', 'store_anish', '0035940', '210005'], ['store_anish', 'store_amigo', '210005', '0035940']]) {
        const mem = new Map();
        const store = { get length() { return mem.size; }, key: (i) => [...mem.keys()][i] ?? null, getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => { mem.set(k, String(v)); }, removeItem: (k) => { mem.delete(k); } };
        const sent = [];
        const put = (k, value) => Object.defineProperty(globalThis, k, { value, configurable: true, writable: true });
        put('localStorage', store); put('sessionStorage', store);
        put('window', { getCurrentStoreId: () => own });
        put('fetch', async (url, o) => { sent.push([JSON.parse(o.body).cashier, o.headers['x-store-id']]); return new Response('{"success":true,"persistedToDb":true}', { status: 200 }); });
        const scan = (cashier, storeId, packNumber, extra = {}) => ({ kind: 'scan', storeId, queueId: 'q_' + cashier, payload: { barcode: '1700-' + packNumber, packNumber, cashier, storeId }, ...extra });
        const noName = scan('noname', undefined, ownBook);
        store.setItem('lotto_track_pos_data_v3_' + other, JSON.stringify({ slots: [{ packNumber: otherBook }] }));
        store.setItem('lotto_pending_scans_v1', JSON.stringify([noName, scan('v1own', own, ownBook), scan('v1other', other, otherBook)]));
        store.setItem('lotto_pending_scans_v2_' + own, JSON.stringify([scan('own', own, ownBook), scan('other', other, otherBook), scan('otherbook', own, otherBook)]));
        store.setItem('lotto_failed_sync_items_v2_' + own, JSON.stringify([scan('failown', own, ownBook, { code: 'HTTP_422' }), scan('refused', own, otherBook, { code: 'STORE_ACCESS_DENIED' })]));
        const st = { storeId: own, slots: [{ packNumber: ownBook }], auditTrail: [] };
        await flushPendingOfflineQueues(st);
        await retryFailedSyncItems(own, st);
        await flushPendingOfflineQueues(st);
        assert.deepEqual(sent.sort(), [['failown', own], ['own', own], ['v1own', own]], own + ': only its own waiting items are sent');
        const kept = [...mem.values()].join();
        const audit = JSON.stringify(st.auditTrail.filter((a) => a.action === 'WAITING_ITEMS_NOT_SENT'));
        for (const c of ['v1own', 'own', 'failown']) assert.ok(!audit.includes(`"cashier":"${c}"`), `${own}: ${c} was sent, so it is not in the audit trail`);
        for (const c of ['noname', 'v1other', 'other', 'otherbook', 'refused']) {
          assert.ok(kept.includes(`"cashier":"${c}"`), `${own}: ${c} is kept on the device`);
          assert.ok(audit.includes(`"cashier":"${c}"`), `${own}: ${c} is in the audit trail`);
        }
      }
    } finally {
      names.forEach((k, i) => { if (before[i]) Object.defineProperty(globalThis, k, before[i]); else delete globalThis[k]; });
    }
  });

  await test('Rule 36 (docs + server, GA & SC): A request that names two different stores is refused', async () => {
    const ownerRulesMd = fs.readFileSync(path.join(ROOT, 'docs', 'OWNER_RULES.md'), 'utf8');
    assert.match(ownerRulesMd, /A request that names two different stores is refused\.[\s\S]*LOCKED/, 'Rule 36 must be locked in docs/OWNER_RULES.md');

    const serverSrc = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8').replace(/\r\n/g, '\n');
    const part = (from, to) => serverSrc.slice(serverSrc.indexOf(from), serverSrc.indexOf(to, serverSrc.indexOf(from)));
    const refuseTwoStores = new Function(part('function getRequestStoreIds(', 'async function requireAdminRole(') + '\nreturn refuseTwoStores;')();
    const ask = (header, query, body, params) => {
      const out = {};
      const refused = refuseTwoStores({ headers: header ? { 'x-store-id': header } : {}, query: query || {}, body: body || {}, params: params || {} }, { status(c) { out.status = c; return this; }, json(j) { out.code = j.code; } });
      return refused ? `${out.status} ${out.code}` : 'ok';
    };
    for (const [real, test] of [['store_amigo', 'store_admin_test_ga'], ['store_anish', 'store_admin_test_sc']]) {
      for (const r of [
        ask(test, { storeId: real }), ask(test, null, { storeId: real }), ask(test, null, { fromStoreId: real }), ask(test, null, { state: { storeId: real } }),
        ask(real, { storeId: test }), ask('', { storeId: test }, { storeId: real }), ask('', { storeId: [test, real] }), ask(test, null, null, { storeId: real })
      ]) assert.equal(r, '403 STORE_ACCESS_DENIED', real + ' + ' + test);
      assert.equal(ask(real, { storeId: real }, { storeId: real, state: { storeId: real } }), 'ok', 'one store in every place works as before');
      assert.equal(ask('', null, { storeId: real }), 'ok');
      assert.equal(ask(real, null, { fromStoreId: real, toStoreId: test }), 'ok', 'a transfer names its target store as before');
    }
    const adminGuard = part('async function requireAdminRole(', 'async function requireStoreActive(');
    assert.equal(adminGuard.split('if (refuseTwoStores(req, res)) return;').length - 1, 2, 'Admin routes refuse two stores');
    const storeGuard = part('async function requireStoreActive(', "app.post('/api/auth/login'");
    assert.ok(storeGuard.indexOf('if (refuseTwoStores(req, res)) return;') > 0 && storeGuard.indexOf('if (refuseTwoStores(req, res)) return;') < storeGuard.indexOf('checkAdminWritableStore('), 'Refused before the view-only check');
    assert.match(storeGuard, /getRequestStoreIds\(req\)\.find\(id => session\.storeId && id !== session\.storeId\)/, 'A signed-in store never reaches another store');
  });

  await test('Rule 37 (docs + engine, OH): Ohio barcodes have one exact form and states are never mixed', async () => {
    const ownerRulesMd = fs.readFileSync(path.join(ROOT, 'docs', 'OWNER_RULES.md'), 'utf8');
    assert.match(ownerRulesMd, /Ohio barcodes: exact form only, states never mixed\.[^\n]*LOCKED/, 'Rule 37 must be locked in docs/OWNER_RULES.md');
    const { parseStoreLotteryBarcode } = await import('../src/lotteryEngine.js');
    const read = (code, jur) => parseStoreLotteryBarcode(code, [], jur);
    for (const [code, want] of [['1108-0157745-029-0', '1108 0157745 029'], ['110801577450303', '1108 0157745 030'], ['1072-0118392-049-6', '1072 0118392 049'], ['1141-0017274-021-4', '1141 0017274 021']]) {
      const r = read(code, 'OH');
      assert.equal(r.isValid && [r.gameNumber, r.packNumber, r.ticketString].join(' '), want);
      for (const jur of ['GA', 'SC']) assert.match(read(code, jur).error, new RegExp('^Invalid Ticket: Ohio game #' + r.gameNumber + ' is not valid for a (Georgia|South Carolina) store\\.$'));
    }
    for (const code of ['670656011080', '11080157745029', '1108-157745-029-0']) assert.equal(read(code, 'OH').error, 'Wrong barcode. Scan the barcode at the bottom of the ticket.');
    assert.equal(read('18831234567010', 'OH').error, 'Invalid Ticket: Georgia game #1883 is not valid for an Ohio store.');
    assert.equal(read('1647-123456-9-010', 'OH').error, 'Invalid Ticket: South Carolina game #1647 is not valid for an Ohio store.');
  });

  await test('Rule 38 (docs + counting, OH): Ohio books sell forward or backward; GA & SC books are always forward', async () => {
    const ownerRulesMd = fs.readFileSync(path.join(ROOT, 'docs', 'OWNER_RULES.md'), 'utf8');
    assert.match(ownerRulesMd, /Ohio books sell forward or backward\.[^\n]*LOCKED/, 'Rule 38 must be locked in docs/OWNER_RULES.md');
    const { calculateSlotSoldTickets } = await import('../src/data.js');
    const { OHIO_FIRST_TICKET_NUMBER, resolveOhioDirection, isOhioBackward } = await import('../src/ohio.js');
    assert.equal(OHIO_FIRST_TICKET_NUMBER, 0);
    assert.deepEqual([resolveOhioDirection(50, 49), resolveOhioDirection(50, 0), resolveOhioDirection(50, 49, false)], [true, false, false]);
    const sold = (x) => calculateSlotSoldTickets({ jurisdiction: 'OH', packSize: 50, isCountdown: true, ...x });
    assert.equal(sold({ startTicket: 49, currentTicket: 40 }), 9);
    assert.equal(sold({ startTicket: 49, currentTicket: 0, isSoldOut: true }), 50);
    assert.equal(sold({ startTicket: 40, currentTicket: 45 }), 0);
    assert.equal(sold({ startTicket: 0, currentTicket: 9, isCountdown: false }), 9);
    for (const jurisdiction of ['GA', 'SC']) assert.equal(isOhioBackward({ jurisdiction, isCountdown: true }, { lotteryJurisdiction: jurisdiction }), false);
  });

  await test('Rule 39 (docs + server, GA, SC & OH): No default state; Ohio is opened by the admin only', async () => {
    const ownerRulesMd = fs.readFileSync(path.join(ROOT, 'docs', 'OWNER_RULES.md'), 'utf8');
    assert.match(ownerRulesMd, /Every store has its own state, and Ohio is opened by the admin only\.[^\n]*LOCKED/, 'Rule 39 must be locked in docs/OWNER_RULES.md');
    const { resolveStoreLotteryEngine } = await import('../src/lotteryEngine.js');
    for (const jurisdiction of [null, '', 'TX']) assert.equal(resolveStoreLotteryEngine({ storeId: 'store_x', jurisdiction }).ok, false, 'An unknown state is never Georgia');
    const serverSrc = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
    assert.match(serverSrc, /ADMIN_ONLY_LOTTERY_STATES = new Set\(\['OH'\]\)/);
    assert.equal(serverSrc.split('{ publicSignUp: true }').length - 1, 3, 'All 3 public sign-up routes refuse Ohio');
    assert.match(serverSrc, /storeId: 'store_admin_test_oh'/);
  });

  await test('Rules 40 to 46 (docs + own tests, GA, SC & OH): corrections, put-back books and report emails', async () => {
    const ownerRulesMd = fs.readFileSync(path.join(ROOT, 'docs', 'OWNER_RULES.md'), 'utf8');
    for (const [n, title] of [
      [40, 'A report correction belongs to its own shift only.'], [41, "Correcting an old report never moves today's box."],
      [42, 'Day totals and Reports totals show the REAL tickets when a book marked Sold Out by mistake is put back.'],
      [43, "The Day Report email has the whole day, on the store's clock."], [44, "An email about an old report has that report's own numbers."],
      [45, 'A book marked Sold Out and put back in the same shift is emailed as on the screen.'], [46, 'Who gets report emails, and when.']
    ]) assert.ok(ownerRulesMd.split('\n').some(l => l.startsWith(`| ${n} | **${title}`) && l.includes('**LOCKED**')), `Rule ${n} must be locked in docs/OWNER_RULES.md`);
    for (const [file, line] of [['test-batch-a-reports.test.mjs', 'BATCH A REPORT TESTS: 28 passed'], ['test-batch-a-emails.test.mjs', 'BATCH A EMAIL TESTS: 32 passed, 0 failed']]) {
      const out = execFileSync(process.execPath, [path.join(ROOT, 'tests', file)], { cwd: ROOT, encoding: 'utf8', timeout: 120000 });
      assert.ok(out.includes(line), `${file} must pass completely`);
    }
  });

  await test('Rule 47 (docs + code, GA, SC & OH): The tour never saves or counts demo content', async () => {
    const ownerRulesMd = fs.readFileSync(path.join(ROOT, 'docs', 'OWNER_RULES.md'), 'utf8');
    assert.match(ownerRulesMd, /\| 47 \| \*\*The tour never saves or counts demo content\.\*\*[^\n]*LOCKED/, 'Rule 47 must be locked in docs/OWNER_RULES.md');
    const tourSrc = fs.readFileSync(path.join(ROOT, 'src', 'tour.js'), 'utf8');
    assert.doesNotMatch(tourSrc, /setItem|removeItem|saveState|syncPOSStateToDB|sendBeacon|indexedDB|XMLHttpRequest/, 'The tour has no way to save');
    assert.doesNotMatch(tourSrc, /window\.state(\?)?\.[\w.]+\s*=[^=]/, 'The tour never changes the store data');
    assert.deepEqual([...tourSrc.matchAll(/fetch\(\s*['"`]([^'"`?]+)/g)].map(m => m[1]), ['/api/auth/tour-seen', '/api/auth/tour-status'], 'The only requests are the one-time tour flag');
    assert.match(tourSrc, /setAttribute\('sandbox', 'allow-same-origin'\)/, 'The demo screen cannot run scripts');
    assert.match(tourSrc, /if \(markSeen && !st\?\.fromButton\)/, 'A tour started with the Tour button saves nothing');
  });

  await test('Rule 48 (docs + code, GA, SC & OH): No confirmation when a scan sells more than half a pack', async () => {
    const ownerRulesMd = fs.readFileSync(path.join(ROOT, 'docs', 'OWNER_RULES.md'), 'utf8');
    assert.match(ownerRulesMd, /\| 48 \| \*\*No confirmation when a scan sells more than half a pack\.\*\*[^\n]*LOCKED/, 'Rule 48 must be locked in docs/OWNER_RULES.md');
    const mainSrc = fs.readFileSync(path.join(ROOT, 'src', 'main.js'), 'utf8');
    assert.doesNotMatch(mainSrc, /fromLargeJumpConfirm|more than half of this|Confirm this count/, 'The half-pack confirmation is gone');
    assert.equal(mainSrc.split('openLargeJumpConfirmModal({').length - 1, 2, 'The window is only used by the Shift Integrity Check');
    for (const kind of ['OUT_OF_RANGE', 'BEFORE_START', 'EXCEEDS_REMAINING']) assert.ok(mainSrc.includes(`kind: '${kind}'`), `${kind} is still refused`);
  });

  await test('Rule 49 (docs + order, GA, SC & OH): Lists of saved reports show the newest report on top', async () => {
    const ownerRulesMd = fs.readFileSync(path.join(ROOT, 'docs', 'OWNER_RULES.md'), 'utf8');
    assert.match(ownerRulesMd, /\| 49 \| \*\*Lists of saved reports show the newest report on top\.\*\*[^\n]*LOCKED/, 'Rule 49 must be locked in docs/OWNER_RULES.md');
    const { sortReportsNewestFirst, getHistoryScreenData } = await import('../src/historyData.js');
    const h = (shiftNumber, startedAt, endedAt) => ({ id: endedAt, shiftNumber, startedAt, endedAt, totalTicketsSold: shiftNumber, totalSalesRevenue: shiftNumber });
    const shiftHistory = [h(11, '2026-12-27T08:00:00Z', '2026-12-27T20:00:00Z'), h(12, '2026-12-28T08:00:00Z', '2026-12-28T14:00:00Z'), h(1, '2026-12-28T14:00:00Z', '2026-12-28T22:00:00Z'), h(2, '2026-12-29T08:00:00Z', '2026-12-29T20:00:00Z')];
    const { shifts } = getHistoryScreenData({ storeId: 'store_x', lotteryJurisdiction: 'GA', shiftStatus: 'IN_PROGRESS', slots: [], shiftHistory });
    const saved = JSON.stringify(shifts);
    assert.deepEqual(sortReportsNewestFirst(shifts).map(s => s.shiftNumber), [2, 1, 12, 11], 'By date and time, not by shift number');
    assert.equal(JSON.stringify(shifts), saved, 'The saved list itself is not changed');
    const mainSrc = fs.readFileSync(path.join(ROOT, 'src', 'main.js'), 'utf8');
    assert.equal(mainSrc.split('sortReportsNewestFirst(').length - 1, 3, 'Reports page, Daily Report days and Daily Report shifts');
    assert.ok(fs.readFileSync(path.join(ROOT, 'src', 'settlementHistoryModals.js'), 'utf8').includes('sortReportsNewestFirst(pastDaysData)'), 'Past Days');
  });

  console.log(`\nALL ${passed} OWNER RULES LOCK TESTS PASSED.`);
} finally {
  for (const b of [gaBrowser, scBrowser]) {
    if (!b) continue;
    try { b.ws?.close(); } catch (_) {}
    try { b.chrome?.kill('SIGKILL'); } catch (_) {}
    try { fs.rmSync(b.prof, { recursive: true, force: true }); } catch (_) {}
  }
  try { srv?.kill('SIGTERM'); } catch (_) {}
  try { brevoSrv?.close(); } catch (_) {}
  await sleep(300);
  try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch (_) {}
}
