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
const NOT_TICKET_MSG = 'This is not the ticket barcode. Scan the barcode at the bottom of the ticket.';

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

  await test('Rule 13 & 17: Cashier gets 403 on report correction & integrity override (with owner/manager message); STALE_SHIFT rejected', async () => {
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
    const resCashOv = await fetch(`${baseUrl}/api/sync-pos-state?storeId=store_ga_lock`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${gaCashTok}`, 'x-store-id': 'store_ga_lock' },
      body: JSON.stringify({ storeId: 'store_ga_lock', deviceId: 'd_cash', state: { ...badClose, integrityOverrides: [{ id: 'ov_bad', type: 'PACK_REAPPEARED_AFTER_CLOSED', boxNumber: 31, packNumber: '0018902', shiftId: 'sh_ga_dec22', reason: 'fake' }] } })
    });
    assert.equal(resCashOv.status, 403);
    assert.match((await resCashOv.json()).message || '', /Please call the owner or manager to approve\./);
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

  await test('Rule 3 (GA browser): 9007-099013-137 (162), 9007099013137162, and SC barcode show NOT_TICKET_MSG, no New Ticket modal, nothing saved', async () => {
    const scBar = `1689-149582-${computeScCheckDigit('149582')}-023`;
    const beforeCount = await gaBrowser.evalJs(`(window.state.inStockInventory?.length || 0) + (window.state.slots.filter(s => s.status === 'ACTIVE').length)`);
    for (const bad of ['9007-099013-137 (162)', '9007099013137162', scBar]) {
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
      assert.ok(`${st.msg} ${st.toast}`.includes(NOT_TICKET_MSG), `Expected NOT_TICKET_MSG for ${bad}, got ${JSON.stringify(st)}`);
      assert.equal(st.count, beforeCount, `Nothing saved for ${bad}`);
      await sleep(1100);
    }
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
  });

  // ==================== BROWSER E2E: SC STORE ====================

  scBrowser = await openBrowser(`${baseUrl}/signin`);
  await signInBrowser(scBrowser, 'scowner', scPw, 'store_sc_lock');

  await test('Rule 3 (SC browser): GA barcode in SC store shows NOT_TICKET_MSG, no New Ticket modal, nothing saved', async () => {
    await scBrowser.evalJs(`window.processScannedBarcode('1917-0037510-023')`);
    await sleep(200);
    const st = await scBrowser.evalJs(`({
      sbOpen: Boolean(document.getElementById('setBoxModal')?.open),
      detOpen: Boolean(document.getElementById('setTicketDetailsModal')?.open),
      msg: document.getElementById('lastScanDisplay')?.textContent || '',
      toast: window.__lastToast || ''
    })`);
    assert.equal(st.sbOpen, false);
    assert.equal(st.detOpen, false);
    assert.ok(`${st.msg} ${st.toast}`.includes(NOT_TICKET_MSG), `Expected NOT_TICKET_MSG in SC, got ${JSON.stringify(st)}`);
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
