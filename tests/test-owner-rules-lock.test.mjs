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
  findShiftIntegrityViolations,
  getStateFirstTicketNumber,
  isCountUpOnly,
  parseLotteryBarcode
} from '../src/data.js';
import {
  DEFAULT_FIRST_TICKET_NUMBER,
  SC_PENDING_PACK_SIZES,
  computeScCheckDigit
} from '../src/scel.js';
import {
  findStoreLotteryGame,
  parseStoreLotteryBarcode
} from '../src/lotteryEngine.js';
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

await test('Rule 9: Normal returns / partial restores allowed; truly sold-out pack into empty box still blocked', async () => {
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

    const blockedObj = {
      ...retObj,
      shiftHistory: [{
        ...baseHist[0],
        soldOutSnapshot: [makeSlot(4, { status: 'SOLD_OUT', isSoldOut: true, jurisdiction: cfg.jur, gameId: cfg.gameId, barcodePrefix: cfg.prefix, packNumber: cfg.pack, basePackNumber: cfg.base, checkDigit: cfg.chk, price: 10, packSize: cfg.packSize, startTicket: 0, closeTicket: cfg.packSize, ticketsSold: cfg.packSize })]
      }]
    };
    const v = findShiftIntegrityViolations(blockedObj);
    assert.equal(v.length, 1, `${cfg.jur}: truly SOLD_OUT pack in empty box must stay blocked`);
    assert.equal(v[0].type, 'PACK_REAPPEARED_AFTER_CLOSED');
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

await test('Rule 19 (Issue 2): SC barcode 1703-048373-9-004 (025) preserves ticket 004 unchanged', async () => {
  const p = parseStoreLotteryBarcode('1703-048373-9-004 (025)', [], 'SC', 'store_anish');
  assert.equal(p.isValid, true);
  assert.equal(Number(p.ticketNumber), 4);
});

await test('Rules 20b, 20c, 20d, 20e: #1812 spec, 25 null SC pack sizes, manual sold-out check, and SOLD OUT banner locked', async () => {
  // 20b: #1812 Festive Frenzy $30 = 10 tickets/pack
  const g1812 = findStoreLotteryGame('1812', [], 'GA', 'store_amigo');
  assert.ok(g1812, 'GA #1812 must exist');
  assert.equal(Number(g1812.price), 30);
  assert.equal(Number(g1812.packSize), 10);

  // 20c: 25 SC games in SC_PENDING_PACK_SIZES stay null
  const pendingVals = Object.values(SC_PENDING_PACK_SIZES);
  assert.equal(pendingVals.length, 25);
  assert.equal(pendingVals.filter(v => v === null).length, 25);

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
    { storeId: 'store_ga_mail', storeName: 'GA Mail Store', ownerUsername: 'gamail', lotteryJurisdiction: 'GA', lotteryState: 'GA', totalBoxes: 65, authorizationStatus: 'APPROVED', operationalStatus: 'ACTIVE', subscriptionStatus: 'ACTIVE', documentStatus: 'APPROVED', status: 'ACTIVE', softwareAccessStatus: 'ACTIVE', retailerAuthStatus: 'VALID', ownerEmail: 'gam@example.invalid', reportEmail: 'gam@example.invalid' }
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
    { id: 'u5', storeId: 'store_ga_mail', username: 'gamail', email: 'gamail@example.invalid', normalizedEmail: 'gamail@example.invalid', passwordHash: makeTestHash(gaPw), fullName: 'GA Mail', role: 'STORE_OWNER', accountStatus: 'APPROVED', isActive: true }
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

  await test('Rule 13 & 17: Cashier gets 403 on report correction; blank integrity override reason gets 400 REASON_REQUIRED; STALE_SHIFT rejected', async () => {
    const corrCash = await fetch(`${baseUrl}/api/sync-pos-state?storeId=store_ga_lock`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${gaCashTok}`, 'x-store-id': 'store_ga_lock' },
      body: JSON.stringify({
        storeId: 'store_ga_lock', deviceId: 'd_cash',
        state: { ...gaInitialState, dayReportCorrections: [{ id: 'c1', date: '2026-12-19', reason: 'cashier try', deltaSales: 10 }] }
      })
    });
    assert.equal(corrCash.status, 403);
    assert.equal((await corrCash.json()).code, 'UNAUTHORIZED_ROLE');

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
      body: JSON.stringify({ storeId: 'store_ga_lock', deviceId: 'd_cash', state: { ...badClose, integrityOverrides: [{ id: 'ov_bad', type: 'PACK_REAPPEARED_AFTER_CLOSED', boxNumber: 31, packNumber: '0018902', shiftId: 'sh_ga_dec22', reason: '   ' }] } })
    });
    assert.equal(resCashBlank.status, 400);
    assert.equal((await resCashBlank.json()).code, 'REASON_REQUIRED');
  });

  await test('Rule 15: End Shift sync queues & delivers real email via mock Brevo outbox once (deduped)', async () => {
    const beforeCount = mockEmails.length;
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
    assert.equal(await waitFor(async () => mockEmails.length >= beforeCount + 2, 6000, 100), true, 'Expected recipient + owner copy mock Brevo emails');
    const afterFirst = mockEmails.length;
    await fetch(`${baseUrl}/api/sync-pos-state?storeId=store_ga_mail`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${mailTok}`, 'x-store-id': 'store_ga_mail' },
      body: JSON.stringify({ storeId: 'store_ga_mail', deviceId: 'mail_dev_1', state: { ...mailState, serverRevision: 1 } })
    });
    await sleep(500);
    assert.equal(mockEmails.length, afterFirst, 'Duplicate shift close must not resend email');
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

  await test('Rule 5 (GA): closing #setBoxModal with X saves new book to In-Stock with "Saved to In-Stock" toast', async () => {
    await gaBrowser.evalJs(`(() => { window.state.shiftStatus = 'SCANNING_END_SHIFT'; })()`);
    await gaBrowser.evalJs(`window.processScannedBarcode('14170100011000')`);
    const opened5 = await waitFor(() => gaBrowser.evalJs(`Boolean(document.getElementById('setBoxModal')?.open)`), 5000);
    if (!opened5) {
      const dbg = await gaBrowser.evalJs(`({ title: document.getElementById('scanActionTitle')?.textContent, msg: document.getElementById('lastScanDisplay')?.textContent, detOpen: Boolean(document.getElementById('setTicketDetailsModal')?.open) })`);
      assert.fail(`#setBoxModal did not open: ${JSON.stringify(dbg)}`);
    }
    await gaBrowser.evalJs(`document.getElementById('btnCancelSetBox')?.click()`);
    await sleep(300);
    const res = await gaBrowser.evalJs(`({
      saved: (window.state.inStockInventory || []).some(p => String(p.packNumber).includes('0100011')),
      toast: (window.__lastToast || '') + ' ' + (document.getElementById('toastContainer')?.textContent || '')
    })`);
    assert.equal(res.saved, true, 'Book must be saved to In-Stock on X/Cancel');
    assert.match(res.toast, /Saved to In-Stock/i);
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
    assert.match(ui.label, /Not in box/i);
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

  await test('Rule 1 & 2 (GA Amigo 13-box End Shift): all 13 boxes scan cleanly, STALE_SOLDOUT_CONFLICT logged, server syncs 200, totals exact, nightly check emails it; orphan sold-out still opens recovery', async () => {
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
      assert.equal(st.slot.ticketsSold, item.sold, `Box ${item.box} ticketsSold must equal ${item.sold}`);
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

    // Verify nightly integrity check surfaces STALE_SOLDOUT_CONFLICT & sends email to mock Brevo
    const issues = checkStoreIntegrity('store_ga_lock', 'GA Lock Store', closePayload);
    assert.equal(issues.filter(i => i.issueType === 'STALE_SOLDOUT_CONFLICT').length, 13);
    const mailBefore = mockEmails.length;
    const nightRes = await runNightlyIntegrityCheck({
      stores: [{ storeId: 'store_ga_lock', storeName: 'GA Lock Store' }],
      loadPosStateFn: async () => closePayload,
      sendMailFn: async (msg) => {
        await fetch(`http://127.0.0.1:${brevoPort}/v3/smtp/email`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(msg) });
        return { ok: true, messageId: 'night_1' };
      },
      dataDir,
      ownerCopyEmail: 'owner-copy@example.invalid'
    });
    assert.equal(nightRes.emailSent, true);
    assert.ok(mockEmails.slice(mailBefore).some(m => /STALE_SOLDOUT_CONFLICT|Integrity/i.test(JSON.stringify(m.body || {}))), 'Expected nightly integrity check email in mock Brevo');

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
          const em = (Array.isArray(base.settingsReportEmails) && base.settingsReportEmails[0]) || base.reportEmail || base.settings?.targetEmails || process.env.REAL_COPY_FB;
          const allDef = s.resolveReportRecipients(sid, base);
          assert.ok(allDef.includes(String(em).trim().toLowerCase()), 'real copy defaults existing email ON');
          assert.ok(allDef.includes('owner-copy@example.invalid'), 'real copy includes owner copy');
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
