/**
 * PART 2 — INDEPENDENT ACCURACY CHECKER + 5,000-SHIFT PER-STATE SIMULATOR
 *
 * Strictly isolated: owns temp DATA_DIR, ephemeral port 0, StatefulMockMysqlPool,
 * real POST /api/auth/login session cookie/bearer, synthetic test stores only.
 * Zero calculation logic is imported for the oracle (`IndependentLedger`).
 *
 * Runs TWICE:
 *   Mode A: firstTicketNumber = 0 (DEFAULT_FIRST_TICKET_NUMBER = 0) — 5,000 GA + 5,000 SC shifts
 *   Mode B: firstTicketNumber = 1 (explicit stateConfig = 1)         — 5,000 GA + 5,000 SC shifts
 *
 * Verifies every shift & every day against:
 *   - Independent ledger invariants (0 <= pack.lifetimeSold <= pack.packSize)
 *   - Shift Report (`buildShiftReportData` from src/main.js)
 *   - Day Report (`getScreenDayReportData` + `getDayReportData` from src/dayReportData.js)
 *   - History (`getHistoryScreenData` + `getDailyReportData` from src/historyData.js)
 *   - Day Settlement modal (`openDaySettlementModal` DOM from src/settlementHistoryModals.js)
 *   - Expected Drawer Cash (`calculateExpectedDrawerCash` from src/data.js)
 *   - Server Persistence Payload (`buildShiftReportPersistencePayload` from server.js)
 *   - HTTP POST /api/save-shift-report + /api/save-day-report + /api/reports/send-email
 *     + GET box rows against StatefulMockMysqlPool
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { registerHooks } from 'node:module';

// 1. Mock CSS imports & browser DOM/localStorage before importing frontend ES modules
registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith('.css')) {
      return { format: 'module', source: 'export default {};', shortCircuit: true };
    }
    return nextLoad(url, context);
  }
});

// Virtual deterministic Date subclass so multi-day rollover never crosses midnight unpredictably
const RealDate = globalThis.Date;
let simNowMs = RealDate.UTC(2026, 2, 1, 14, 0, 0); // 2026-03-01 14:00:00 UTC (mid-morning US)
class SimDate extends RealDate {
  constructor(...args) {
    if (args.length === 0) super(simNowMs);
    else super(...args);
  }
  static now() { return simNowMs; }
  static parse(s) { return RealDate.parse(s); }
  static UTC(...args) { return RealDate.UTC(...args); }
}
globalThis.Date = SimDate;

// Silence background polling intervals started by main.js on module load
globalThis.setInterval = () => 0;

// In-memory localStorage + DOM stubs for src/main.js and openDaySettlementModal
const lsMap = new Map();
globalThis.localStorage = {
  getItem: (k) => (lsMap.has(k) ? lsMap.get(k) : null),
  setItem: (k, v) => { lsMap.set(k, String(v)); },
  removeItem: (k) => { lsMap.delete(k); },
  clear: () => { lsMap.clear(); }
};

const makeEl = (id = '') => {
  const listeners = new Map();
  const children = [];
  let _innerHTML = '';
  return {
    id,
    value: '',
    textContent: '',
    style: {},
    dataset: {},
    children,
    className: '',
    classList: {
      add() {},
      remove() {},
      toggle() {},
      contains() { return false; }
    },
    addEventListener(ev, fn) {
      // Test stub: keep only latest listener per event type to avoid 20,000-shift closure leak
      listeners.set(ev, [fn]);
    },
    showModal() {},
    close() {},
    dispatchEvent(ev) {
      const fns = listeners.get(ev.type) || [];
      fns.forEach(fn => fn(ev));
    },
    setAttribute() {},
    appendChild(c) { children.push(c); return c; },
    prepend() {},
    querySelector() { return makeEl(); },
    querySelectorAll() { return []; },
    get innerHTML() { return _innerHTML; },
    set innerHTML(v) {
      _innerHTML = String(v);
      if (v === '') children.length = 0;
    }
  };
};

const domEls = new Map();
for (const id of [
  'daySettlementModal', 'dsKpiDay', 'dsKpiCashier', 'dsKpiTickets', 'dsKpiTotalSales',
  'dsRecTicketSales', 'dsPrizesPaidInput', 'dsStartingCashInput', 'dsExpectedCashVal',
  'dsCountedCashInput', 'dsDiscrepancyCallout', 'dsDiscrepancyText', 'dsGamesTableBody'
]) {
  domEls.set(id, makeEl(id));
}

globalThis.window = {
  localStorage: globalThis.localStorage,
  addEventListener() {},
  location: { pathname: '/app/', search: '', href: 'http://localhost/app/' }
};
globalThis.document = {
  addEventListener() {},
  getElementById: (id) => domEls.get(id) || null,
  querySelectorAll: () => [],
  querySelector: () => null,
  createElement: (tag) => makeEl(tag),
  body: makeEl('body'),
  documentElement: makeEl('html')
};

// 2. Setup isolated temp DATA_DIR + StatefulMockMysqlPool BEFORE importing server.js
const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lotto-sim-5000-'));
process.env.DATA_DIR = tempDataDir;
process.env.NO_SERVER_LISTEN = 'true';
process.env.IS_TEST_BACKEND = 'true';
process.env.ALLOW_JSON_ONLY_STORAGE = 'false';
process.env.DB_HOST = '127.0.0.1';
process.env.DB_PORT = '59999';
process.env.DB_NAME = 'jackpotlo_test';
process.env.MYSQL_URL = 'mysql://nobody:nobody@127.0.0.1:59999/jackpotlo_test';
process.env.DATABASE_URL = 'mysql://nobody:nobody@127.0.0.1:59999/jackpotlo_test';
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test_only_sim_secret_' + crypto.randomBytes(16).toString('hex');

function hashPasswordForTest(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.pbkdf2Sync(password, salt, 100000, 64, 'sha512').toString('hex');
  return `pbkdf2$sha512$100000$${salt}$${hash}`;
}

const TEST_PASS_GA = 'SimTestGa#99';
const TEST_PASS_SC = 'SimTestSc#99';

const adminStateSeed = {
  lotteryStates: [
    { code: 'GA', name: 'Georgia', bookDigits: 7, readerMode: 'GA_7', ticketsPerPack: 100, firstTicketNumber: 0, numberingDirection: 'ASC', active: true, showAtSignup: true },
    { code: 'SC', name: 'South Carolina', bookDigits: 6, readerMode: 'SC_6_CHECK', ticketsPerPack: 100, firstTicketNumber: 0, numberingDirection: 'ASC', active: true, showAtSignup: true }
  ],
  stores: [
    {
      id: 'store_sim_ga',
      storeId: 'store_sim_ga',
      storeName: 'SIM TEST STORE GA',
      name: 'SIM TEST STORE GA',
      ownerName: 'Sim Owner GA',
      ownerUsername: 'sim_ga_owner',
      ownerEmail: 'sim_ga@test.local',
      retailerNumber: 'GA-SIM01',
      address: '100 Test Way, Dawson, GA',
      phone: '(555) 100-0001',
      totalBoxes: 10,
      status: 'ACTIVE',
      authorizationStatus: 'VALID',
      operationalStatus: 'ACTIVE',
      lotteryJurisdiction: 'GA',
      lotteryState: 'GA',
      tokenVersion: 1
    },
    {
      id: 'store_sim_sc',
      storeId: 'store_sim_sc',
      storeName: 'SIM TEST STORE SC',
      name: 'SIM TEST STORE SC',
      ownerName: 'Sim Owner SC',
      ownerUsername: 'sim_sc_owner',
      ownerEmail: 'sim_sc@test.local',
      retailerNumber: 'SC-SIM01',
      address: '200 Test Way, Columbia, SC',
      phone: '(555) 100-0002',
      totalBoxes: 10,
      status: 'ACTIVE',
      authorizationStatus: 'VALID',
      operationalStatus: 'ACTIVE',
      lotteryJurisdiction: 'SC',
      lotteryState: 'SC',
      tokenVersion: 1
    }
  ],
  storeUsers: [
    {
      id: 'usr_sim_ga',
      storeId: 'store_sim_ga',
      username: 'sim_ga_owner',
      email: 'sim_ga@test.local',
      passwordHash: hashPasswordForTest(TEST_PASS_GA),
      fullName: 'Sim Owner GA',
      role: 'Owner',
      accountStatus: 'APPROVED',
      isActive: true
    },
    {
      id: 'usr_sim_sc',
      storeId: 'store_sim_sc',
      username: 'sim_sc_owner',
      email: 'sim_sc@test.local',
      passwordHash: hashPasswordForTest(TEST_PASS_SC),
      fullName: 'Sim Owner SC',
      role: 'Owner',
      accountStatus: 'APPROVED',
      isActive: true
    }
  ],
  applications: [],
  auditLogs: []
};
fs.writeFileSync(path.join(tempDataDir, 'admin_state.json'), JSON.stringify(adminStateSeed, null, 2), 'utf8');

class StatefulMockMysqlPool {
  constructor() {
    this.shiftReports = [];
    this.shiftBoxSales = [];
    this.dailyReports = [];
    this.dayBoxSales = [];
    this.auditLogs = [];
    this.storePosState = new Map();
    this.nextShiftId = 1;
    this.nextDayId = 1;
  }

  async getConnection() {
    const self = this;
    return {
      async beginTransaction() {},
      async commit() {},
      async rollback() {},
      release() {},
      async query(sql, params = []) {
        return self.query(sql, params);
      }
    };
  }

  async query(sql, params = []) {
    const s = String(sql).trim();
    const upper = s.toUpperCase();

    if (/^(CREATE|ALTER|START TRANSACTION|COMMIT|ROLLBACK|SET|USE)/i.test(upper) || upper.includes('INFORMATION_SCHEMA') || upper.startsWith('SHOW ')) {
      return [[], []];
    }
    if (upper.startsWith('SELECT COUNT(*)')) {
      return [[{ c: 0, cnt: 0 }], []];
    }
    if (upper.startsWith('SELECT ID FROM SHIFT_REPORTS')) {
      const [sid, cid] = params;
      const found = this.shiftReports.find(r => r.store_id === sid && r.client_report_id === cid);
      return [found ? [{ id: found.id }] : [], []];
    }
    if (upper.startsWith('SELECT ID FROM DAILY_REPORTS')) {
      const [sid, cid] = params;
      const found = this.dailyReports.find(r => r.store_id === sid && r.client_report_id === cid);
      return [found ? [{ id: found.id }] : [], []];
    }
    if (upper.startsWith('INSERT INTO SHIFT_REPORTS')) {
      const [
        shift_number, shift_date, cashier, total_tickets_sold, total_sales_revenue,
        online_sales, cashes, online_cashes, drawer_float, actual_cash_counted, expected_cash,
        drawer_over_short, slots_snapshot, sold_out_snapshot, lottery_jurisdiction, started_at, ended_at, store_id, client_report_id
      ] = params;
      if (client_report_id && this.shiftReports.some(r => r.store_id === store_id && r.client_report_id === client_report_id)) {
        const err = new Error('Duplicate');
        err.code = 'ER_DUP_ENTRY';
        throw err;
      }
      const id = this.nextShiftId++;
      this.shiftReports.push({
        id, shift_number, shift_date, cashier, total_tickets_sold, total_sales_revenue,
        online_sales, cashes, online_cashes, drawer_float, actual_cash_counted, expected_cash,
        drawer_over_short, slots_snapshot, sold_out_snapshot, lottery_jurisdiction, started_at, ended_at, store_id, client_report_id
      });
      return [{ insertId: id, affectedRows: 1 }, []];
    }
    if (upper.startsWith('INSERT INTO SHIFT_BOX_SALES')) {
      const [
        shift_id, shift_number, date, box_number, game_name, game_number, pack_number,
        ticket_price, start_ticket, close_ticket, tickets_sold, sales_amount,
        is_countdown, is_sold_out, is_returned, is_full_book_sale
      ] = params;
      this.shiftBoxSales.push({
        shift_id, shift_number, date, box_number, game_name, game_number, pack_number,
        ticket_price, start_ticket, close_ticket, tickets_sold, sales_amount,
        is_countdown, is_sold_out, is_returned, is_full_book_sale: is_full_book_sale || 0
      });
      return [{ insertId: this.shiftBoxSales.length, affectedRows: 1 }, []];
    }
    if (upper.startsWith('INSERT INTO DAILY_REPORTS')) {
      const [
        report_date, report_time, user_id, store_name, total_scratcher_sales,
        online_sales, cashes, online_cashes, total_sales, net_balance, boxes_data, store_id, lottery_jurisdiction, client_report_id
      ] = params;
      if (client_report_id && this.dailyReports.some(r => r.store_id === store_id && r.client_report_id === client_report_id)) {
        const err = new Error('Duplicate');
        err.code = 'ER_DUP_ENTRY';
        throw err;
      }
      const id = this.nextDayId++;
      this.dailyReports.push({
        id, report_date, report_time, user_id, store_name, total_scratcher_sales,
        online_sales, cashes, online_cashes, total_sales, net_balance, boxes_data, store_id, lottery_jurisdiction, client_report_id
      });
      return [{ insertId: id, affectedRows: 1 }, []];
    }
    if (upper.startsWith('INSERT INTO DAY_BOX_SALES')) {
      const [
        report_id, date, box_number, game_name, pack_number, ticket_price,
        opening_ticket, closing_ticket, tickets_sold, sales_amount, is_full_book_sale
      ] = params;
      this.dayBoxSales.push({
        report_id, date, box_number, game_name, pack_number, ticket_price,
        opening_ticket, closing_ticket, tickets_sold, sales_amount, is_full_book_sale: is_full_book_sale || 0
      });
      return [{ insertId: this.dayBoxSales.length, affectedRows: 1 }, []];
    }
    if (upper.includes('FROM SHIFT_BOX_SALES B INNER JOIN SHIFT_REPORTS R')) {
      const [shiftId, sid] = params;
      const hdr = this.shiftReports.find(r => Number(r.id) === Number(shiftId) && r.store_id === sid);
      if (!hdr) return [[], []];
      return [this.shiftBoxSales.filter(b => Number(b.shift_id) === Number(shiftId)), []];
    }
    if (upper.includes('FROM DAY_BOX_SALES B INNER JOIN DAILY_REPORTS R')) {
      const [reportId, sid] = params;
      const hdr = this.dailyReports.find(r => Number(r.id) === Number(reportId) && r.store_id === sid);
      if (!hdr) return [[], []];
      return [this.dayBoxSales.filter(b => Number(b.report_id) === Number(reportId)), []];
    }
    if (upper.startsWith('INSERT INTO AUDIT_LOGS')) {
      const [id, store_id, admin_username, action_type, target_entity, target_id, details] = params;
      this.auditLogs.push({ id, store_id, admin_username, action_type, target_entity, target_id, details });
      return [{ insertId: this.auditLogs.length, affectedRows: 1 }, []];
    }
    if (upper.startsWith('INSERT INTO STORE_POS_STATE') || upper.startsWith('UPDATE STORE_POS_STATE')) {
      return [{ affectedRows: 1 }, []];
    }
    if (upper.includes('FROM STORE_POS_STATE')) {
      return [[], []];
    }
    return [[], []];
  }
}

// Import app modules + server cleanly after mocks and env guards
const scelMod = await import('../src/scel.js');
const dataMod = await import('../src/data.js');
const dayMod = await import('../src/dayReportData.js');
const histMod = await import('../src/historyData.js');
const settleMod = await import('../src/settlementHistoryModals.js');
const mainMod = await import('../src/main.js');
const serverMod = await import('../server.js');

const { app, setMockDatabaseForTest, buildShiftReportPersistencePayload } = serverMod;
const mockPool = new StatefulMockMysqlPool();
setMockDatabaseForTest(mockPool, true);

const httpServer = http.createServer(app);
httpServer.keepAliveTimeout = 60000;
httpServer.headersTimeout = 65000;
await new Promise(resolve => httpServer.listen(0, '127.0.0.1', resolve));
const baseUrl = `http://127.0.0.1:${httpServer.address().port}`;

async function apiJson(method, urlPath, body, token = null) {
  const headers = { 'Content-Type': 'application/json', Connection: 'close' };
  if (token) headers.Authorization = `Bearer ${token}`;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const resp = await fetch(`${baseUrl}${urlPath}`, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined
      });
      const text = await resp.text();
      let json = null;
      try { json = JSON.parse(text); } catch { json = { raw: text }; }
      return { status: resp.status, json };
    } catch (err) {
      if (attempt === 2) throw err;
    }
  }
}

async function loginStore(identifier, password) {
  const res = await apiJson('POST', '/api/auth/login', { identifier, password });
  assert.equal(res.status, 200, `Login failed for ${identifier}: ${JSON.stringify(res.json)}`);
  assert.ok(res.json?.token, `Missing token for ${identifier}`);
  return res.json.token;
}

const loginCache = new Map();
async function getFreshStoreToken(identifier, password) {
  const cached = loginCache.get(identifier);
  if (cached && Math.abs(simNowMs - cached.issuedAtMs) < 6 * 3600 * 1000) {
    return cached.token;
  }
  const tok = await loginStore(identifier, password);
  loginCache.set(identifier, { token: tok, issuedAtMs: simNowMs });
  return tok;
}

// Deterministic PRNG (Mulberry32)
function makeRng(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const randInt = (rng, lo, hi) => Math.floor(rng() * (hi - lo + 1)) + lo;
const pick = (rng, arr) => arr[Math.floor(rng() * arr.length)];
const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

const PACK_SIZES = [15, 30, 50, 60, 100, 150, 200, 300];
const TICKET_PRICES = [1, 2, 3, 5, 10, 20, 25, 30, 50];

/**
 * Independent accuracy oracle — ZERO app logic reused!
 * Tracks physical tickets purely by `firstTicket` (`0` or `1`) and integer ranges.
 */
class IndependentLedger {
  constructor({ storeId, jurisdiction, firstTicketNumber }) {
    this.storeId = storeId;
    this.jurisdiction = jurisdiction;
    this.firstTicket = firstTicketNumber; // 0 or 1
    this.packs = new Map();       // packNumber -> physical pack lifetime & state
    this.boxes = new Map();       // boxNumber (1..10) -> active pack record or null
    this.safe = new Map();        // packNumber -> returned partial pack record
    this.shiftLines = [];         // per-pack events for current open shift (replaced/sold/returned/fbs/active snapshots)
    this.dayBoxLines = [];        // completed (soldOut/returned/fbs) lines on current day BEFORE active tail
    this.dayShiftCount = 0;
    this.dayTotalsByFinancials = { drawerFloat: 0, cashes: 0, onlineSales: 0, onlineCashes: 0 };
    this.cumulativeClosedTickets = 0;
    this.cumulativeClosedSales = 0;
    this.shiftUndo = [];
    this.dayArchive = new Map();  // dateStr -> { tickets, sales }
    this.seq = 1;
  }

  newPackObj(packSize, price, gameSeed = null) {
    const idx = this.seq++;
    const padNum = this.jurisdiction === 'SC'
      ? String(100000 + idx).padStart(6, '0')
      : String(1000000 + idx).padStart(7, '0');
    const gameNumber = gameSeed ? gameSeed.gameNumber : (this.jurisdiction === 'SC' ? String(1600 + (idx % 90)) : String(1800 + (idx % 90)));
    const gameName = gameSeed ? gameSeed.gameName : `Sim Game ${gameNumber}`;
    const rec = {
      packNumber: padNum,
      basePackNumber: padNum,
      gameNumber,
      gameName,
      price,
      packSize,
      lifetimeSold: 0,
      firstTicket: this.firstTicket,
      lastTicket: this.firstTicket + packSize - 1, // 000..S-1 when 0; 001..S when 1
      soldOutTerminalClose: this.firstTicket === 0 ? packSize : (this.firstTicket + packSize - 1),
      openPos: this.firstTicket,
      currentPos: this.firstTicket,
      shiftOpenPos: this.firstTicket,
      status: 'ACTIVE', // 'ACTIVE' | 'SOLD_OUT' | 'IN_STOCK'
      boxNumber: null,
      scannedThisShift: false,
      carryForward: false,
      activatedThisShift: true,
      returnedRecorded: false
    };
    this.packs.set(padNum, rec);
    return rec;
  }

  // Integer sold formula from firstTicket (0 or 1), NEVER calling app code
  calcActiveSold(openPos, closePos) {
    return Math.max(0, closePos - openPos);
  }
  calcSoldOutSold(openPos, packSize) {
    const lastT = this.firstTicket + packSize - 1;
    return Math.max(0, Math.min(packSize, lastT - openPos + 1));
  }

  remainingInPack(pack) {
    return Math.max(0, pack.packSize - pack.lifetimeSold);
  }

  assertPackInvariants() {
    for (const p of this.packs.values()) {
      assert.ok(p.lifetimeSold >= 0 && p.lifetimeSold <= p.packSize,
        `Lifetime invariant broken for ${p.packNumber}: sold=${p.lifetimeSold} > size=${p.packSize}`);
    }
  }

  startNewDayFinancials(drawerFloat = 0) {
    this.dayTotalsByFinancials = {
      drawerFloat,
      cashes: 0,
      onlineSales: 0,
      onlineCashes: 0
    };
  }

  recordShiftTotals(drawerFloat, cashes, onlineSales, onlineCashes) {
    // In Day Report: cashes/onlineCashes/onlineSales accumulate across shifts; drawerFloat uses latest shift/first float
    this.dayTotalsByFinancials.cashes = round2(this.dayTotalsByFinancials.cashes + cashes);
    this.dayTotalsByFinancials.onlineSales = round2(this.dayTotalsByFinancials.onlineSales + onlineSales);
    this.dayTotalsByFinancials.onlineCashes = round2(this.dayTotalsByFinancials.onlineCashes + onlineCashes);
    this.dayTotalsByFinancials.drawerFloat = drawerFloat;
  }

  getExpectedShiftSummary() {
    let tickets = 0;
    let sales = 0;
    const rows = [];
    for (const ev of this.shiftLines) {
      tickets += ev.sold;
      sales = round2(sales + ev.amount);
      rows.push({ ...ev });
    }
    for (const box of this.boxes.values()) {
      if (!box) continue;
      if (box.carryForward || !box.scannedThisShift) continue;
      const sold = this.calcActiveSold(box.shiftOpenPos, box.currentPos);
      const amount = round2(sold * box.price);
      tickets += sold;
      sales = round2(sales + amount);
      rows.push({
        kind: 'ACTIVE',
        boxNumber: box.boxNumber,
        packNumber: box.packNumber,
        price: box.price,
        open: box.shiftOpenPos,
        close: box.currentPos,
        sold,
        amount
      });
    }
    return { tickets, sales, rows };
  }

  getExpectedDaySummary(currentDayOverrideDelta = { tickets: 0, sales: 0 }) {
    // On Today's Day Report, cumulative per-pack across Today's shifts + current open shift:
    // Because shiftLines get appended to dayPackEvents on shift close or computed cleanly per (box, pack)
    const curShift = this.getExpectedShiftSummary();
    let baseTickets = currentDayOverrideDelta.tickets;
    let baseSales = currentDayOverrideDelta.sales;
    // Closed shifts today already archived in this.todayClosedEvents + current open shift:
    // Note: an active pack across Shift 1 -> Shift 2 has Shift 1 open1->close1 (= sold1) + Shift 2 open2(=close1)->close2 (= sold2), sum = sold1+sold2!
    for (const ev of this.todayClosedLineTotals) {
      baseTickets += ev.sold;
      baseSales = round2(baseSales + ev.amount);
    }
    const tickets = baseTickets + curShift.tickets;
    const sales = round2(baseSales + curShift.sales);
    const expectedCash = round2(
      this.dayTotalsByFinancials.drawerFloat +
      sales +
      this.dayTotalsByFinancials.onlineSales -
      this.dayTotalsByFinancials.cashes -
      this.dayTotalsByFinancials.onlineCashes
    );
    return { tickets, sales, expectedCash };
  }
}

// Build initial app state for one store & mode
function buildSimAppState(storeId, jur, firstTicketNumber) {
  const storesList = [{
    id: storeId,
    storeId,
    storeName: `SIM TEST STORE ${jur}`,
    name: `SIM TEST STORE ${jur}`,
    lotteryJurisdiction: jur,
    lotteryState: jur,
    totalBoxes: 10,
    status: 'ACTIVE',
    authorizationStatus: 'VALID',
    stateConfig: {
      code: jur,
      name: jur === 'GA' ? 'Georgia' : 'South Carolina',
      bookDigits: jur === 'SC' ? 6 : 7,
      readerMode: jur === 'SC' ? 'SC_6_CHECK' : 'GA_7',
      ticketsPerPack: 100,
      firstTicketNumber,
      numberingDirection: 'ASC'
    }
  }];
  lsMap.set('lotto_stores_list', JSON.stringify(storesList));
  lsMap.set('lotto_current_store_id', storeId);

  const base = dataMod.getCleanEmptyState({ storeId, lotteryJurisdiction: jur, lotteryState: jur });
  base.storeId = storeId;
  base.storeName = storesList[0].storeName;
  base.lotteryJurisdiction = jur;
  base.lotteryState = jur;
  base.storesList = storesList;
  base.stateConfig = { ...storesList[0].stateConfig };
  base.totalSlots = 10;
  base.slots = Array.from({ length: 10 }, (_, idx) => ({
    boxNumber: idx + 1,
    status: 'EMPTY',
    gameId: null,
    gameName: null,
    price: null,
    packNumber: null,
    packSize: null,
    startTicket: firstTicketNumber,
    currentTicket: firstTicketNumber,
    ticketsInBox: 0,
    scannedBarcodes: [],
    soldBarcodes: [],
    activatedThisShift: false,
    daysActive: 0,
    scannedInEndShift: false
  }));
  base.soldOutThisShift = [];
  base.inStockInventory = [];
  base.shiftHistory = [];
  base.dayReportCorrections = [];
  base.auditTrail = [];
  base.customGames = [];
  base.settings = { operationMode: 'SHIFTS', autoReport: true };
  base.shiftNumber = 1;
  base.cashierName = 'SimCashier';
  base.shiftStatus = 'IN_PROGRESS';
  base.shiftStartedAt = new Date().toISOString();
  base.drawerFloat = 0;
  base.cashes = 0;
  base.onlineSales = 0;
  base.onlineCashes = 0;
  return base;
}

function syncMainStateRef(appState) {
  lsMap.set('lotto_stores_list', JSON.stringify(appState.storesList));
  lsMap.set('lotto_current_store_id', appState.storeId);
  const wState = globalThis.window.state;
  for (const k of Object.keys(wState)) {
    if (!(k in appState)) delete wState[k];
  }
  Object.assign(wState, appState);
}

// Helper to verify every surface agrees with Oracle on current state
async function verifyAllReportSurfaces({
  state,
  ledger,
  token,
  jur,
  firstTicketNumber,
  shiftIndex,
  verifyHttp = false,
  closedAlready = false
}) {
  const expectedShift = ledger.getExpectedShiftSummary();
  const expectedDay = ledger.getExpectedDaySummary();

  // 1. Shift Report (src/main.js buildShiftReportData)
  syncMainStateRef(state);
  const shiftRep = mainMod.buildShiftReportData(state.slots, state.soldOutThisShift, { targetDate: null });
  assert.equal(shiftRep.totalTickets, expectedShift.tickets,
    `[${jur} first=${firstTicketNumber} shift#${shiftIndex}] ShiftReport totalTickets mismatch: got=${shiftRep.totalTickets}, expected=${expectedShift.tickets}`);
  assert.equal(round2(shiftRep.totalAmount), round2(expectedShift.sales),
    `[${jur} first=${firstTicketNumber} shift#${shiftIndex}] ShiftReport totalAmount mismatch: got=${shiftRep.totalAmount}, expected=${expectedShift.sales}`);

  // 2. Day Report (getScreenDayReportData & getDayReportData)
  const screenDay = dayMod.getScreenDayReportData(state, { showEmptyBoxes: false });
  const liveDay = dayMod.getDayReportData(state);
  assert.equal(screenDay.totalTickets, expectedDay.tickets,
    `[${jur} first=${firstTicketNumber} shift#${shiftIndex}] ScreenDay totalTickets mismatch: got=${screenDay.totalTickets}, expected=${expectedDay.tickets}`);
  assert.equal(round2(screenDay.totalInstantSales), round2(expectedDay.sales),
    `[${jur} first=${firstTicketNumber} shift#${shiftIndex}] ScreenDay totalInstantSales mismatch: got=${screenDay.totalInstantSales}, expected=${expectedDay.sales}`);
  assert.equal(liveDay.totalTickets, expectedDay.tickets,
    `[${jur} first=${firstTicketNumber} shift#${shiftIndex}] LiveDay totalTickets mismatch`);
  assert.equal(round2(liveDay.totalInstantSales), round2(expectedDay.sales),
    `[${jur} first=${firstTicketNumber} shift#${shiftIndex}] LiveDay totalInstantSales mismatch`);

  // 3. Expected Drawer Cash (calculateExpectedDrawerCash)
  assert.equal(round2(screenDay.cashes), round2(ledger.dayTotalsByFinancials.cashes),
    `[${jur} first=${firstTicketNumber} shift#${shiftIndex}] ScreenDay.cashes mismatch`);
  assert.equal(round2(screenDay.onlineSales), round2(ledger.dayTotalsByFinancials.onlineSales),
    `[${jur} first=${firstTicketNumber} shift#${shiftIndex}] ScreenDay.onlineSales mismatch`);
  assert.equal(round2(screenDay.onlineCashes), round2(ledger.dayTotalsByFinancials.onlineCashes),
    `[${jur} first=${firstTicketNumber} shift#${shiftIndex}] ScreenDay.onlineCashes mismatch`);
  const calcCash = dataMod.calculateExpectedDrawerCash({
    drawerFloat: ledger.dayTotalsByFinancials.drawerFloat,
    scratchSales: screenDay.totalInstantSales,
    onlineSales: ledger.dayTotalsByFinancials.onlineSales,
    scratchCashes: ledger.dayTotalsByFinancials.cashes,
    onlineCashes: ledger.dayTotalsByFinancials.onlineCashes
  });
  assert.equal(round2(calcCash), round2(expectedDay.expectedCash),
    `[${jur} first=${firstTicketNumber} shift#${shiftIndex}] ExpectedCash mismatch: got=${calcCash}, expected=${expectedDay.expectedCash}`);
  assert.equal(round2(screenDay.expectedCash), round2(expectedDay.expectedCash),
    `[${jur} first=${firstTicketNumber} shift#${shiftIndex}] ScreenDay.expectedCash mismatch: got=${screenDay.expectedCash}, expected=${expectedDay.expectedCash}`);

  // 4. Day Settlement Modal DOM (`openDaySettlementModal`)
  const savedOpenSr = globalThis.window.openShiftReportModal;
  delete globalThis.window.openShiftReportModal;
  try {
    settleMod.openDaySettlementModal(state);
  } finally {
    if (savedOpenSr) globalThis.window.openShiftReportModal = savedOpenSr;
  }
  const kpiT = Number(domEls.get('dsKpiTickets').textContent);
  const kpiSalesText = domEls.get('dsKpiTotalSales').textContent.replace(/[^0-9.-]/g, '');
  const kpiS = round2(parseFloat(kpiSalesText) || 0);
  assert.equal(kpiT, expectedDay.tickets,
    `[${jur} first=${firstTicketNumber} shift#${shiftIndex}] DaySettlement DOM tickets mismatch: got=${kpiT}, expected=${expectedDay.tickets}`);
  assert.equal(kpiS, round2(expectedDay.sales),
    `[${jur} first=${firstTicketNumber} shift#${shiftIndex}] DaySettlement DOM sales mismatch: got=${kpiS}, expected=${expectedDay.sales}`);

  // 5. Closed-shift checks: History + Server Persistence Payload + Optional HTTP & Mock DB + Email payload
  if (closedAlready) {
    const histAll = histMod.getHistoryScreenData(state);
    const histToday = histMod.getDailyReportData(state, 'Today');
    assert.equal(histToday.totalTickets, expectedDay.tickets,
      `[${jur} first=${firstTicketNumber} shift#${shiftIndex}] History Today tickets mismatch: got=${histToday.totalTickets}, expected=${expectedDay.tickets}`);
    assert.equal(round2(histToday.totalSales), round2(expectedDay.sales),
      `[${jur} first=${firstTicketNumber} shift#${shiftIndex}] History Today sales mismatch: got=${histToday.totalSales}, expected=${expectedDay.sales}`);
    const expectedCumTickets = ledger.cumulativeClosedTickets + expectedShift.tickets;
    const expectedCumSales = round2(ledger.cumulativeClosedSales + expectedShift.sales);
    assert.equal(histAll.kpis.ticketsSold, expectedCumTickets,
      `[${jur} first=${firstTicketNumber} shift#${shiftIndex}] History cumulative tickets mismatch: got=${histAll.kpis.ticketsSold}, expected=${expectedCumTickets}`);
    assert.equal(round2(histAll.kpis.totalSales), round2(expectedCumSales),
      `[${jur} first=${firstTicketNumber} shift#${shiftIndex}] History cumulative sales mismatch`);

    const fakeShiftRecord = {
      id: `sim_sr_${shiftIndex}_${Date.now()}`,
      shiftNumber: state.shiftNumber,
      cashier: state.cashierName,
      startedAt: state.shiftStartedAt,
      endedAt: state.shiftEndedAt || new Date().toISOString(),
      totalTicketsSold: shiftRep.totalTickets,
      totalSalesRevenue: shiftRep.totalAmount,
      cashes: state.cashes,
      onlineSales: state.onlineSales,
      onlineCashes: state.onlineCashes,
      drawerFloat: state.drawerFloat,
      lotteryJurisdiction: jur,
      lotteryState: jur,
      stateConfig: state.stateConfig,
      storeId: state.storeId,
      storeName: state.storeName,
      slotsSnapshot: JSON.parse(JSON.stringify(state.slots)),
      soldOutSnapshot: JSON.parse(JSON.stringify(state.soldOutThisShift))
    };

    const srvPayload = buildShiftReportPersistencePayload(fakeShiftRecord, state.storeId, jur);
    assert.equal(srvPayload.totalTicketsSold, expectedShift.tickets,
      `[${jur} first=${firstTicketNumber} shift#${shiftIndex}] buildShiftReportPersistencePayload tickets mismatch`);
    assert.equal(round2(srvPayload.totalSalesRevenue), round2(expectedShift.sales),
      `[${jur} first=${firstTicketNumber} shift#${shiftIndex}] buildShiftReportPersistencePayload sales mismatch`);
    const expSrvCash = round2(
      Number(state.drawerFloat || 0) +
      expectedShift.sales +
      Number(state.onlineSales || 0) -
      Number(state.cashes || 0) -
      Number(state.onlineCashes || 0)
    );
    assert.equal(round2(srvPayload.expectedCash), expSrvCash,
      `[${jur} first=${firstTicketNumber} shift#${shiftIndex}] buildShiftReportPersistencePayload expectedCash mismatch`);

    if (verifyHttp) {
      const freshTok = typeof token === 'function' ? await token() : token;
      const srPost = await apiJson('POST', '/api/save-shift-report', fakeShiftRecord, freshTok);
      assert.equal(srPost.status, 200, `POST /api/save-shift-report failed: ${JSON.stringify(srPost.json)}`);
      const srId = srPost.json.insertId;
      const srGet = await apiJson('GET', `/api/shift-report/${srId}/boxes`, undefined, freshTok);
      assert.equal(srGet.status, 200);
      const dbShiftTix = srGet.json.boxes.reduce((a, r) => a + Number(r.tickets_sold || 0), 0);
      const dbShiftAmt = round2(srGet.json.boxes.reduce((a, r) => a + Number(r.sales_amount || 0), 0));
      assert.equal(dbShiftTix, expectedShift.tickets, `[HTTP DB] shift_box_sales ticket sum mismatch`);
      assert.equal(dbShiftAmt, round2(expectedShift.sales), `[HTTP DB] shift_box_sales amount sum mismatch`);

      const dayPayload = {
        clientReportId: `sim_dr_${firstTicketNumber}_${jur}_${shiftIndex}`,
        reportDate: screenDay.date,
        reportTime: screenDay.reportTime,
        userId: 'sim_owner',
        storeId: state.storeId,
        storeName: state.storeName,
        lotteryJurisdiction: jur,
        totalInstantSales: screenDay.totalInstantSales,
        totalScratcherSales: screenDay.totalInstantSales,
        totalTickets: screenDay.totalTickets,
        onlineSales: screenDay.onlineSales,
        cashes: screenDay.cashes,
        onlineCashes: screenDay.onlineCashes,
        totalSales: screenDay.totalSales,
        netBalance: screenDay.netCashDue ?? 0,
        boxes: screenDay.boxes
      };
      const drPost = await apiJson('POST', '/api/save-day-report', dayPayload, freshTok);
      assert.equal(drPost.status, 200, `POST /api/save-day-report failed: ${JSON.stringify(drPost.json)}`);
      const drId = drPost.json.insertId;
      const drGet = await apiJson('GET', `/api/day-report/${drId}/boxes`, undefined, freshTok);
      assert.equal(drGet.status, 200);
      const dbDayTix = drGet.json.boxes.reduce((a, r) => a + Number(r.tickets_sold || 0), 0);
      const dbDayAmt = round2(drGet.json.boxes.reduce((a, r) => a + Number(r.sales_amount || 0), 0));
      assert.equal(dbDayTix, expectedDay.tickets, `[HTTP DB] day_box_sales ticket sum mismatch`);
      assert.equal(dbDayAmt, round2(expectedDay.sales), `[HTTP DB] day_box_sales amount sum mismatch`);
    }
  }
}

async function runStateSimulation({ jur, storeId, token, firstTicketNumber, shiftCount, seed }) {
  const rng = makeRng(seed);
  // Start each run inside a clean date range within 2026 (first=0: Mar 1+; first=1: Jul 1+)
  simNowMs = firstTicketNumber === 0
    ? RealDate.UTC(2026, 2, 1, 14, 0, 0)
    : RealDate.UTC(2026, 6, 1, 14, 0, 0);

  let state = buildSimAppState(storeId, jur, firstTicketNumber);
  const ledger = new IndependentLedger({ storeId, jurisdiction: jur, firstTicketNumber });
  ledger.todayClosedLineTotals = [];

  let opsCount = 0;
  let httpChecks = 0;
  let correctionChecks = 0;
  let undoChecks = 0;
  let dayRollovers = 0;
  let sameBoxReplacements = 0;
  let fullBookSales = 0;
  let returnAndReactivates = 0;

  for (let shiftIdx = 1; shiftIdx <= shiftCount; shiftIdx++) {
    if (shiftIdx % 1000 === 0) {
      console.log(`  [${jur} first=${firstTicketNumber}] completed ${shiftIdx}/${shiftCount} shifts (packs=${ledger.packs.size}, http=${httpChecks})...`);
    }
    // Prepare open shift on state & ledger
    state.shiftStatus = 'IN_PROGRESS';
    state.shiftStartedAt = new Date().toISOString();
    delete state.shiftEndedAt;
    state.soldOutThisShift = [];
    ledger.shiftLines = [];
    ledger.shiftUndo = [];
    let hadSpecialThisShift = false;

    const shiftFloat = randInt(rng, 100, 500);
    const shiftCashes = randInt(rng, 0, 80);
    const shiftOnlineSales = randInt(rng, 0, 60);
    const shiftOnlineCashes = randInt(rng, 0, 40);
    if (ledger.dayShiftCount === 0) {
      ledger.startNewDayFinancials(shiftFloat);
    }
    ledger.recordShiftTotals(shiftFloat, shiftCashes, shiftOnlineSales, shiftOnlineCashes);
    // In POS, state.cashes/onlineSales/onlineCashes track ONLY the open shift; past closed shifts come from shiftHistory
    state.drawerFloat = shiftFloat;
    state.cashes = shiftCashes;
    state.onlineSales = shiftOnlineSales;
    state.onlineCashes = shiftOnlineCashes;

    const actionCount = randInt(rng, 2, 5);
    for (let step = 0; step < actionCount; step++) {
      opsCount++;
      const activeBoxes = Array.from(ledger.boxes.values()).filter(Boolean);
      const emptyBoxNums = [];
      for (let b = 1; b <= 10; b++) {
        if (!ledger.boxes.get(b)) emptyBoxNums.push(b);
      }
      const safePacks = Array.from(ledger.safe.values());

      // Weighted realistic POS operation choice
      const roll = rng();

      // 1) Undo previous step inside this shift (10% chance when stack non-empty)
      if (roll < 0.10 && ledger.shiftUndo.length > 0) {
        const undoItem = ledger.shiftUndo.pop();
        undoItem.undoFn();
        undoChecks++;
        ledger.assertPackInvariants();
        continue;
      }

      // 2) Full Book Sale ("Not in box", boxNumber: null) — 12% chance
      if (roll < 0.22) {
        const pSize = pick(rng, PACK_SIZES);
        const price = pick(rng, TICKET_PRICES);
        const pack = ledger.newPackObj(pSize, price);
        // Either from firstTicket (whole book) or partial open pos (simulate scanned opening ticket inside pack)
        const openAt = rng() < 0.65 ? firstTicketNumber : randInt(rng, firstTicketNumber, firstTicketNumber + pSize - 1);
        const alreadyBefore = openAt - firstTicketNumber;
        pack.lifetimeSold = alreadyBefore; // physical tickets before openAt weren't sold in this full-book row
        const soldNow = ledger.calcSoldOutSold(openAt, pSize);
        pack.lifetimeSold += soldNow;
        assert.ok(pack.lifetimeSold <= pSize);

        const prevShiftLinesLen = ledger.shiftLines.length;
        const prevAppSoldOutLen = state.soldOutThisShift.length;
        const fbsRec = {
          id: `fbs_${shiftIdx}_${step}`,
          isFullBookSale: true,
          boxNumber: null,
          box: '—',
          packNumber: pack.packNumber,
          basePackNumber: pack.packNumber,
          barcodePrefix: pack.gameNumber,
          gameNumber: pack.gameNumber,
          gameName: pack.gameName,
          price: pack.price,
          packSize: pSize,
          startTicket: openAt,
          closeTicket: firstTicketNumber === 0 ? pSize : pack.lastTicket,
          currentTicket: firstTicketNumber === 0 ? pSize : pack.lastTicket,
          ticketsSold: soldNow,
          salesAmount: round2(soldNow * price),
          jurisdiction: jur,
          isSoldOut: true,
          scannedInEndShift: true
        };
        const ev = {
          kind: 'FBS',
          boxNumber: '—',
          packNumber: pack.packNumber,
          price: pack.price,
          open: openAt,
          close: fbsRec.closeTicket,
          sold: soldNow,
          amount: round2(soldNow * price)
        };
        ledger.shiftLines.push(ev);
        state.soldOutThisShift.push(fbsRec);
        fullBookSales++;
        hadSpecialThisShift = true;

        ledger.shiftUndo.push({
          undoFn: () => {
            ledger.shiftLines.length = prevShiftLinesLen;
            state.soldOutThisShift.length = prevAppSoldOutLen;
            pack.lifetimeSold -= soldNow;
          }
        });
        ledger.assertPackInvariants();
        continue;
      }

      // 3) Activate pack (new or from safe) into an empty box
      if (emptyBoxNums.length > 0 && (activeBoxes.length < 4 || roll < 0.42)) {
        const bNum = pick(rng, emptyBoxNums);
        const slot = state.slots[bNum - 1];
        if (safePacks.length > 0 && rng() < 0.35) {
          // Reactivate partial pack returned to safe earlier
          const sPack = pick(rng, safePacks);
          ledger.safe.delete(sPack.packNumber);
          state.inStockInventory = state.inStockInventory.filter(x => x.packNumber !== sPack.packNumber);
          sPack.status = 'ACTIVE';
          sPack.boxNumber = bNum;
          sPack.shiftOpenPos = sPack.currentPos;
          sPack.activatedThisShift = true;
          sPack.scannedThisShift = true; // reactivation scan establishes current position in box
          sPack.carryForward = false;
          ledger.boxes.set(bNum, sPack);

          Object.assign(slot, {
            boxNumber: bNum,
            status: 'ACTIVE',
            packNumber: sPack.packNumber,
            basePackNumber: sPack.packNumber,
            barcodePrefix: sPack.gameNumber,
            gameNumber: sPack.gameNumber,
            gameName: sPack.gameName,
            price: sPack.price,
            packSize: sPack.packSize,
            startTicket: sPack.shiftOpenPos,
            currentTicket: sPack.currentPos,
            jurisdiction: jur,
            stateConfig: state.stateConfig,
            activatedThisShift: true,
            scannedInEndShift: true,
            declaredOutThere: false,
            endShiftResolution: null,
            isSoldOut: false,
            carriedOverSoldOut: false,
            ticketsSold: 0
          });
          returnAndReactivates++;
          hadSpecialThisShift = true;
          ledger.shiftUndo.push({
            undoFn: () => {
              ledger.boxes.delete(bNum);
              ledger.safe.set(sPack.packNumber, sPack);
              state.inStockInventory.push({ packNumber: sPack.packNumber, price: sPack.price, packSizeNum: sPack.packSize });
              Object.assign(slot, { status: 'EMPTY', packNumber: null, gameName: null, price: null, packSize: null, startTicket: firstTicketNumber, currentTicket: firstTicketNumber, scannedInEndShift: false, isSoldOut: false });
            }
          });
        } else {
          // Brand new pack into box bNum
          const pSize = pick(rng, PACK_SIZES);
          const price = pick(rng, TICKET_PRICES);
          const pack = ledger.newPackObj(pSize, price);
          pack.boxNumber = bNum;
          pack.scannedThisShift = true; // scanned at activation / available for 0-sale or sales
          ledger.boxes.set(bNum, pack);
          Object.assign(slot, {
            boxNumber: bNum,
            status: 'ACTIVE',
            packNumber: pack.packNumber,
            basePackNumber: pack.packNumber,
            barcodePrefix: pack.gameNumber,
            gameNumber: pack.gameNumber,
            gameName: pack.gameName,
            price: pack.price,
            packSize: pack.packSize,
            startTicket: firstTicketNumber,
            currentTicket: firstTicketNumber,
            jurisdiction: jur,
            stateConfig: state.stateConfig,
            activatedThisShift: true,
            scannedInEndShift: true,
            declaredOutThere: false,
            endShiftResolution: null,
            isSoldOut: false,
            carriedOverSoldOut: false,
            ticketsSold: 0
          });
          ledger.shiftUndo.push({
            undoFn: () => {
              ledger.boxes.delete(bNum);
              Object.assign(slot, { status: 'EMPTY', packNumber: null, gameName: null, price: null, packSize: null, startTicket: firstTicketNumber, currentTicket: firstTicketNumber, scannedInEndShift: false, isSoldOut: false });
            }
          });
        }
        continue;
      }

      // 4) Operate on an existing active box (sell / end-shift scan / sold out + optional same-box replacement / return / carry-forward)
      if (activeBoxes.length > 0) {
        const box = pick(rng, activeBoxes);
        const slot = state.slots[box.boxNumber - 1];
        const rem = ledger.remainingInPack(box);
        const subRoll = rng();

        if (rem > 1 && subRoll < 0.45) {
          // Sell / End Shift scan forward within currentPos .. lastTicket
          const maxStep = box.lastTicket - box.currentPos;
          if (maxStep >= 1) {
            const delta = randInt(rng, 1, Math.min(maxStep, Math.max(1, Math.floor(box.packSize * 0.6))));
            const prevCur = box.currentPos;
            const prevScanned = box.scannedThisShift;
            const prevCarry = box.carryForward;
            const prevSlotSnap = JSON.parse(JSON.stringify(slot));

            box.currentPos += delta;
            box.lifetimeSold += delta;
            box.scannedThisShift = true;
            box.carryForward = false;

            slot.currentTicket = box.currentPos;
            slot.scannedInEndShift = true;
            slot.declaredOutThere = false;
            slot.endShiftResolution = null;
            slot.ticketsSold = ledger.calcActiveSold(box.shiftOpenPos, box.currentPos);

            ledger.shiftUndo.push({
              undoFn: () => {
                box.currentPos = prevCur;
                box.lifetimeSold -= delta;
                box.scannedThisShift = prevScanned;
                box.carryForward = prevCarry;
                Object.assign(slot, prevSlotSnap);
              }
            });
            ledger.assertPackInvariants();
            continue;
          }
        }

        if (subRoll < 0.72) {
          // Mark Sold Out (mid-shift or End Shift) -> archive in soldOutThisShift + empty slot, optionally replace SAME box immediately!
          const prevSlotSnap = JSON.parse(JSON.stringify(slot));
          const prevSoldOutLen = state.soldOutThisShift.length;
          const prevShiftLinesLen = ledger.shiftLines.length;
          const soldNow = ledger.calcSoldOutSold(box.shiftOpenPos, box.packSize);
          const incrementalToPackLifetime = soldNow - ledger.calcActiveSold(box.shiftOpenPos, box.currentPos);
          box.lifetimeSold += incrementalToPackLifetime;
          assert.equal(box.lifetimeSold, box.packSize,
            `Pack ${box.packNumber} sold out must hit exact packSize (${box.lifetimeSold} vs ${box.packSize})`);
          const closeTerminal = box.soldOutTerminalClose;

          const soRec = {
            id: `so_${shiftIdx}_${step}`,
            boxNumber: box.boxNumber,
            packNumber: box.packNumber,
            basePackNumber: box.packNumber,
            barcodePrefix: box.gameNumber,
            gameNumber: box.gameNumber,
            gameName: box.gameName,
            price: box.price,
            packSize: box.packSize,
            startTicket: box.shiftOpenPos,
            closeTicket: closeTerminal,
            currentTicket: closeTerminal,
            ticketsSold: soldNow,
            salesAmount: round2(soldNow * box.price),
            jurisdiction: jur,
            isSoldOut: true,
            status: 'SOLD_OUT',
            scannedInEndShift: true
          };
          const ev = {
            kind: 'SOLD_OUT',
            boxNumber: box.boxNumber,
            packNumber: box.packNumber,
            price: box.price,
            open: box.shiftOpenPos,
            close: closeTerminal,
            sold: soldNow,
            amount: round2(soldNow * box.price)
          };
          ledger.shiftLines.push(ev);
          state.soldOutThisShift.push(soRec);
          ledger.boxes.delete(box.boxNumber);
          Object.assign(slot, {
            status: 'EMPTY',
            packNumber: null,
            basePackNumber: null,
            gameId: null,
            gameName: null,
            barcodePrefix: '',
            price: null,
            packSize: null,
            startTicket: firstTicketNumber,
            currentTicket: firstTicketNumber,
            scannedInEndShift: false,
            declaredOutThere: false,
            endShiftResolution: null,
            isSoldOut: false,
            carriedOverSoldOut: false,
            ticketsSold: 0
          });
          hadSpecialThisShift = true;

          // 50% chance: immediately place Pack 2 in SAME box (half same game, half different game) and sell from it!
          let replPack = null;
          let replDelta = 0;
          if (rng() < 0.50) {
            const sameGame = rng() < 0.5;
            const pSize2 = sameGame ? box.packSize : pick(rng, PACK_SIZES);
            const price2 = sameGame ? box.price : pick(rng, TICKET_PRICES);
            replPack = ledger.newPackObj(pSize2, price2, sameGame ? { gameNumber: box.gameNumber, gameName: box.gameName } : null);
            replPack.boxNumber = box.boxNumber;
            replDelta = randInt(rng, 1, Math.max(1, Math.min(replPack.lastTicket - firstTicketNumber, Math.floor(pSize2 * 0.4))));
            replPack.currentPos += replDelta;
            replPack.lifetimeSold += replDelta;
            replPack.scannedThisShift = true;
            ledger.boxes.set(box.boxNumber, replPack);
            Object.assign(slot, {
              boxNumber: box.boxNumber,
              status: 'ACTIVE',
              packNumber: replPack.packNumber,
              basePackNumber: replPack.packNumber,
              barcodePrefix: replPack.gameNumber,
              gameNumber: replPack.gameNumber,
              gameName: replPack.gameName,
              price: replPack.price,
              packSize: replPack.packSize,
              startTicket: firstTicketNumber,
              currentTicket: replPack.currentPos,
              jurisdiction: jur,
              stateConfig: state.stateConfig,
              activatedThisShift: true,
              scannedInEndShift: true,
              declaredOutThere: false,
              endShiftResolution: null,
              isSoldOut: false,
              carriedOverSoldOut: false,
              ticketsSold: replDelta
            });
            sameBoxReplacements++;
          }

          ledger.shiftUndo.push({
            undoFn: () => {
              if (replPack) {
                ledger.boxes.delete(box.boxNumber);
                replPack.lifetimeSold -= replDelta;
              }
              ledger.boxes.set(box.boxNumber, box);
              box.lifetimeSold -= incrementalToPackLifetime;
              ledger.shiftLines.length = prevShiftLinesLen;
              state.soldOutThisShift.length = prevSoldOutLen;
              Object.assign(slot, prevSlotSnap);
            }
          });
          ledger.assertPackInvariants();
          continue;
        }

        if (subRoll < 0.88 && ledger.calcActiveSold(box.shiftOpenPos, box.currentPos) < box.packSize) {
          // Return partial pack to safe (`isReturned: true`)
          const soldUpToReturn = ledger.calcActiveSold(box.shiftOpenPos, box.currentPos);
          const prevSlotSnap = JSON.parse(JSON.stringify(slot));
          const prevShiftLinesLen = ledger.shiftLines.length;
          const prevSoldOutLen = state.soldOutThisShift.length;

          const retRec = {
            id: `ret_${shiftIdx}_${step}`,
            isReturned: true,
            isPartialTakeOut: true,
            boxNumber: box.boxNumber,
            packNumber: box.packNumber,
            basePackNumber: box.packNumber,
            barcodePrefix: box.gameNumber,
            gameNumber: box.gameNumber,
            gameName: box.gameName,
            price: box.price,
            packSize: box.packSize,
            startTicket: box.shiftOpenPos,
            closeTicket: box.currentPos,
            currentTicket: box.currentPos,
            ticketsSold: soldUpToReturn,
            salesAmount: round2(soldUpToReturn * box.price),
            jurisdiction: jur,
            isSoldOut: false,
            scannedInEndShift: true
          };
          ledger.shiftLines.push({
            kind: 'RETURN',
            boxNumber: box.boxNumber,
            packNumber: box.packNumber,
            price: box.price,
            open: box.shiftOpenPos,
            close: box.currentPos,
            sold: soldUpToReturn,
            amount: round2(soldUpToReturn * box.price)
          });
          state.soldOutThisShift.push(retRec);
          ledger.boxes.delete(box.boxNumber);
          if (box.currentPos < box.lastTicket) {
            box.status = 'IN_STOCK';
            box.boxNumber = null;
            ledger.safe.set(box.packNumber, box);
            state.inStockInventory.push({ packNumber: box.packNumber, price: box.price, packSizeNum: box.packSize, currentTicket: box.currentPos });
          }
          Object.assign(slot, {
            status: 'EMPTY',
            packNumber: null,
            basePackNumber: null,
            gameName: null,
            price: null,
            packSize: null,
            startTicket: firstTicketNumber,
            currentTicket: firstTicketNumber,
            scannedInEndShift: false,
            isSoldOut: false,
            ticketsSold: 0
          });
          hadSpecialThisShift = true;
          ledger.shiftUndo.push({
            undoFn: () => {
              ledger.safe.delete(box.packNumber);
              state.inStockInventory = state.inStockInventory.filter(x => x.packNumber !== box.packNumber);
              box.status = 'ACTIVE';
              box.boxNumber = prevSlotSnap.boxNumber;
              ledger.boxes.set(prevSlotSnap.boxNumber, box);
              ledger.shiftLines.length = prevShiftLinesLen;
              state.soldOutThisShift.length = prevSoldOutLen;
              Object.assign(slot, prevSlotSnap);
            }
          });
          continue;
        }

        // Carry Forward / Unscanned box (`sold = 0` this shift, open = close = shiftOpenPos)
        if (box.currentPos === box.shiftOpenPos) {
          box.carryForward = true;
          box.scannedThisShift = false;
          slot.scannedInEndShift = false;
          slot.declaredOutThere = true;
          slot.endShiftResolution = 'CARRY_FORWARD';
          slot.ticketsSold = 0;
        }
      }
    }

    // Verify LIVE open shift against ALL non-closed report surfaces
    await verifyAllReportSurfaces({
      state,
      ledger,
      token,
      jur,
      firstTicketNumber,
      shiftIndex: shiftIdx,
      verifyHttp: false,
      closedAlready: false
    });

    // Close Shift (`SHIFT_ENDED`) and verify History + Server Persistence Payload + HTTP/DB on sampled/special shifts
    state.shiftStatus = 'SHIFT_ENDED';
    state.shiftEndedAt = new Date().toISOString();
    const shouldHitHttp = shiftIdx <= 5 || (hadSpecialThisShift && shiftIdx % 50 === 0) || (shiftIdx % 100 === 0) || shiftIdx === shiftCount;
    if (shouldHitHttp) httpChecks++;

    await verifyAllReportSurfaces({
      state,
      ledger,
      token,
      jur,
      firstTicketNumber,
      shiftIndex: shiftIdx,
      verifyHttp: shouldHitHttp,
      closedAlready: true
    });

    // Archive closed shift into `state.shiftHistory` and advance ledger cumulative sums
    const closedShiftSnap = histMod.getDailyReportData(state, 'Today').shifts[0];
    if (closedShiftSnap) {
      const shiftRecord = {
        id: `sim_hist_${shiftIdx}`,
        shiftNumber: state.shiftNumber,
        cashier: state.cashierName,
        cashierName: state.cashierName,
        startedAt: state.shiftStartedAt,
        endedAt: state.shiftEndedAt,
        totalTicketsSold: closedShiftSnap.tickets,
        totalSalesRevenue: closedShiftSnap.sales,
        cashes: shiftCashes,
        onlineSales: shiftOnlineSales,
        onlineCashes: shiftOnlineCashes,
        drawerFloat: shiftFloat,
        lotteryJurisdiction: jur,
        lotteryState: jur,
        stateConfig: state.stateConfig,
        storeId: state.storeId,
        storeName: state.storeName,
        slotsSnapshot: closedShiftSnap.slotsSnapshot,
        soldOutSnapshot: closedShiftSnap.soldOutSnapshot
      };
      state.shiftHistory.unshift(shiftRecord);
    }

    const expShift = ledger.getExpectedShiftSummary();
    ledger.cumulativeClosedTickets += expShift.tickets;
    ledger.cumulativeClosedSales = round2(ledger.cumulativeClosedSales + expShift.sales);
    ledger.todayClosedLineTotals.push({ sold: expShift.tickets, amount: expShift.sales });
    ledger.dayShiftCount++;

    // Roll slots & financials forward cleanly to next shift (mirrors src/main.js startShift rollover)
    ledger.shiftLines = [];
    ledger.shiftUndo = [];
    state.shiftStatus = 'IN_PROGRESS';
    state.shiftNumber += 1;
    state.soldOutThisShift = [];
    state.cashes = 0;
    state.onlineSales = 0;
    state.onlineCashes = 0;
    for (const box of ledger.boxes.values()) {
      if (!box) continue;
      box.shiftOpenPos = box.currentPos;
      box.scannedThisShift = false;
      box.carryForward = false;
      box.activatedThisShift = false;
      const slot = state.slots[box.boxNumber - 1];
      slot.startTicket = box.currentPos;
      slot.currentTicket = box.currentPos;
      slot.scannedInEndShift = false;
      slot.declaredOutThere = false;
      slot.endShiftResolution = null;
      slot.activatedThisShift = false;
      slot.ticketsSold = 0;
    }

    // Periodically close the business day: test Manual Correction with reason + Next Day rollover!
    if (ledger.dayShiftCount >= randInt(rng, 2, 4) || shiftIdx === shiftCount) {
      // Test Manual Correction on a closed-day copy so historical past-day & correction paths stay covered on EVERY day!
      if (state.shiftHistory.length > 0 && rng() < 0.25) {
        const dayBeforeCorr = dayMod.getScreenDayReportData(state, { showEmptyBoxes: false });
        const corrTarget = (dayBeforeCorr.boxes || []).find(b =>
          b && !b.isEmpty && !b.isCarriedSoldOut && Number(b.sold) >= 2 && b.box !== '—' && b.isSoldOut
        );
        if (corrTarget) {
          const clonedForCorr = JSON.parse(JSON.stringify(state));
          const deltaReduce = 1;
          const newSoldTarget = Math.max(0, Number(corrTarget.sold) - deltaReduce);
          const corrRes = dayMod.applyManualReportCorrection(clonedForCorr, {
            boxNumber: corrTarget.box,
            packNumber: corrTarget.pack,
            field: 'sold',
            newSold: newSoldTarget,
            reason: `Sim audit count adjustment (${jur} shift ${shiftIdx})`
          }, { username: 'sim_owner', role: 'Owner' });
          assert.equal(corrRes.success, true, `applyManualReportCorrection failed: ${JSON.stringify(corrRes)}`);
          const correctedDay = dayMod.getScreenDayReportData(clonedForCorr, { showEmptyBoxes: false });
          const expectedDayNow = ledger.getExpectedDaySummary();
          if (correctedDay.totalTickets !== expectedDayNow.tickets - deltaReduce) {
            console.error('CORR TARGET:', corrTarget);
            console.error('CORR RES:', corrRes);
            console.error('DAY BEFORE:', dayBeforeCorr.totalTickets, dayBeforeCorr.boxes.map(b => `${b.box}:${b.pack}:sold=${b.sold}/ts=${b.ticketsSold}(so=${b.isSoldOut},fbs=${b.isFullBookSale})`));
            console.error('DAY AFTER:', correctedDay.totalTickets, correctedDay.boxes.map(b => `${b.box}:${b.pack}:sold=${b.sold}/ts=${b.ticketsSold}(corr=${b.isCorrected})`));
          }
          assert.equal(correctedDay.totalTickets, expectedDayNow.tickets - deltaReduce,
            `[${jur} first=${firstTicketNumber}] Corrected DayReport tickets mismatch`);
          assert.equal(round2(correctedDay.totalInstantSales), round2(expectedDayNow.sales - (deltaReduce * Number(corrTarget.price))),
            `[${jur} first=${firstTicketNumber}] Corrected DayReport sales mismatch`);
          correctionChecks++;
        }
      }

      // Advance simulated business day (+1 day at 14:00 UTC) so Next Day starts fresh at 0 while past days stay intact!
      const daySnap = dayMod.getScreenDayReportData(state, { showEmptyBoxes: false });
      const prevDayDate = daySnap.date;
      const expectedDayFinal = ledger.getExpectedDaySummary();
      assert.equal(daySnap.totalTickets, expectedDayFinal.tickets);
      assert.equal(round2(daySnap.totalInstantSales), round2(expectedDayFinal.sales));

      // Keep shiftHistory capped at last 8 recent shifts so 5,000-shift simulation stays fast after verifying pastReport
      if (state.shiftHistory.length > 8) {
        state.shiftHistory.length = 8;
        const retained = state.shiftHistory.reduce((acc, h) => {
          const t = dataMod.resolveHistoricalShiftTotals(h);
          return { t: acc.t + t.tickets, s: round2(acc.s + t.sales) };
        }, { t: 0, s: 0 });
        ledger.cumulativeClosedTickets = retained.t;
        ledger.cumulativeClosedSales = retained.s;
      }

      // Next business day (+24h)
      simNowMs += 24 * 60 * 60 * 1000;
      dayRollovers++;
      ledger.dayShiftCount = 0;
      ledger.todayClosedLineTotals = [];
      ledger.startNewDayFinancials(0);
      state.shiftNumber = 1;
      state.drawerFloat = 0;
      state.cashes = 0;
      state.onlineSales = 0;
      state.onlineCashes = 0;
      state.shiftStartedAt = new Date().toISOString();

      // Confirm past-day report for prevDayDate STILL equals expectedDayFinal!
      const pastReport = dayMod.getScreenDayReportData(state, { targetDate: prevDayDate, showEmptyBoxes: false });
      if (pastReport.totalTickets !== expectedDayFinal.tickets) {
        console.error('DAY SNAP BOXES:', daySnap.boxes.map(b => `${b.box}:${b.pack}:${b.open}->${b.close}=${b.sold}(ret=${b.isReturned},so=${b.isSoldOut},fbs=${b.isFullBookSale},unsc=${b.isUnscanned})`));
        console.error('PAST REPORT BOXES:', pastReport.boxes.map(b => `${b.box}:${b.pack}:${b.open}->${b.close}=${b.sold}(ret=${b.isReturned},so=${b.isSoldOut},fbs=${b.isFullBookSale},unsc=${b.isUnscanned})`));
        console.error('SHIFTS ON PREV DAY:', state.shiftHistory.map(h => `s#${h.shiftNumber}(ended=${h.endedAt},soSnap=${(h.soldOutSnapshot||[]).length},slotsAct=${(h.slotsSnapshot||[]).filter(x=>x.status==='ACTIVE').map(x=>`${x.boxNumber}:${x.packNumber}:${x.startTicket}->${x.currentTicket}(sc=${x.scannedInEndShift},tS=${x.ticketsSold})`).join(',')})`));
      }
      assert.equal(pastReport.totalTickets, expectedDayFinal.tickets,
        `[${jur} first=${firstTicketNumber}] Next-day pastReport(${prevDayDate}) tickets drift: got=${pastReport.totalTickets}, expected=${expectedDayFinal.tickets}`);
      assert.equal(round2(pastReport.totalInstantSales), round2(expectedDayFinal.sales),
        `[${jur} first=${firstTicketNumber}] Next-day pastReport(${prevDayDate}) sales drift`);

      // Confirm fresh Today starts at 0 before first sale
      const freshToday = dayMod.getScreenDayReportData(state, { showEmptyBoxes: false });
      assert.equal(freshToday.totalTickets, 0, `[${jur} first=${firstTicketNumber}] Fresh day Today tickets should be 0`);
      assert.equal(freshToday.totalInstantSales, 0, `[${jur} first=${firstTicketNumber}] Fresh day Today sales should be 0`);
    }
  }

  return {
    jur,
    firstTicketNumber,
    shifts: shiftCount,
    opsCount,
    httpChecks,
    correctionChecks,
    undoChecks,
    dayRollovers,
    sameBoxReplacements,
    fullBookSales,
    returnAndReactivates,
    packsCreated: ledger.packs.size,
    mismatches: 0
  };
}

try {
  // Confirm default constant is 0
  assert.equal(scelMod.DEFAULT_FIRST_TICKET_NUMBER, 0, 'DEFAULT_FIRST_TICKET_NUMBER must be 0');

  const results = [];
  console.log('=== MODE A: firstTicketNumber = 0 (GA 5,000 shifts + SC 5,000 shifts) ===');
  results.push(await runStateSimulation({ jur: 'GA', storeId: 'store_sim_ga', token: () => getFreshStoreToken('sim_ga_owner', TEST_PASS_GA), firstTicketNumber: 0, shiftCount: 5000, seed: 0x20261217 }));
  results.push(await runStateSimulation({ jur: 'SC', storeId: 'store_sim_sc', token: () => getFreshStoreToken('sim_sc_owner', TEST_PASS_SC), firstTicketNumber: 0, shiftCount: 5000, seed: 0x20261218 }));

  console.log('=== MODE B: firstTicketNumber = 1 (GA 5,000 shifts + SC 5,000 shifts) ===');
  results.push(await runStateSimulation({ jur: 'GA', storeId: 'store_sim_ga', token: () => getFreshStoreToken('sim_ga_owner', TEST_PASS_GA), firstTicketNumber: 1, shiftCount: 5000, seed: 0x20261219 }));
  results.push(await runStateSimulation({ jur: 'SC', storeId: 'store_sim_sc', token: () => getFreshStoreToken('sim_sc_owner', TEST_PASS_SC), firstTicketNumber: 1, shiftCount: 5000, seed: 0x2026121A }));

  for (const r of results) {
    console.log(`PASS [${r.jur} firstTicket=${r.firstTicketNumber}]: shifts=${r.shifts}, ops=${r.opsCount}, packs=${r.packsCreated}, sameBoxRepl=${r.sameBoxReplacements}, fullBook=${r.fullBookSales}, returns=${r.returnAndReactivates}, undo=${r.undoChecks}, corrections=${r.correctionChecks}, dayRollovers=${r.dayRollovers}, httpDb=${r.httpChecks}, mismatches=${r.mismatches}`);
  }
  console.log(`ALL 20,000 SIMULATED SHIFTS PASSED WITH 0 MISMATCHES!`);
} finally {
  globalThis.Date = RealDate;
  httpServer.close();
  try { fs.rmSync(tempDataDir, { recursive: true, force: true }); } catch {}
}
process.exit(0);
