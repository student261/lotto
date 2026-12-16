import { strict as assert } from 'node:assert';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

if (typeof globalThis.localStorage === 'undefined') {
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(String(k), String(v)); },
    removeItem: (k) => { store.delete(k); },
    clear: () => { store.clear(); }
  };
}
if (typeof globalThis.window === 'undefined') {
  globalThis.window = globalThis;
}

const unitTempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lotto-repl-unit-'));
process.env.NO_SERVER_LISTEN = 'true';
process.env.IS_TEST_BACKEND = 'true';
process.env.DB_NAME = 'jackpotlo_test';
process.env.DB_HOST = '127.0.0.1';
process.env.DATA_DIR = unitTempDir;

import {
  calculateSlotSoldTickets,
  calculateSlotRemainingTickets,
  calculateSoldOutRecordTickets,
  calculateSoldOutRecordSalesAmount
} from '../src/data.js';
import { getDayReportData, getScreenDayReportData } from '../src/dayReportData.js';
import { getHistoryScreenData, getDailyReportData } from '../src/historyData.js';
const { buildShiftReportPersistencePayload } = await import('../server.js');

const CHROME_EXE = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForHttp(url, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return true;
    } catch {}
    await sleep(250);
  }
  return false;
}

function runUnitScenarioChecks() {
  console.log('=== PART A: GA & SC SAME-BOX REPLACEMENT UNIT + REPORT AGGREGATION ===');
  const nowIso = new Date().toISOString();

  for (const cfg of [
    { jur: 'GA', gameId: '1917', prefix: '1917', name: 'Test 1917 GA', packA: '0037510', packB: '0037511', chkA: '0', chkB: '1', isCd: false, closeB: 2, expRemB: 28 },
    { jur: 'SC', gameId: 'sc1689', prefix: '1689', name: 'Cash Money SC', packA: '149582', packB: '149583', chkA: '4', chkB: '6', isCd: false, closeB: 2, expRemB: 28 },
    { jur: 'ZZ', gameId: 'zz1689', prefix: '1689', name: 'Desc Pack ZZ', packA: '149582', packB: '149583', chkA: '4', chkB: '6', isCd: true, stateConfig: { code: 'ZZ', numberingDirection: 'DESC' }, closeB: 27, expRemB: 28 }
  ]) {
    // 1. Fictional DESC state (ZZ) 29th countdown ticket reached #000 counts 29 sold
    if (cfg.isCd) {
      const midCountdown29 = {
        boxNumber: 1, jurisdiction: cfg.jur, stateConfig: cfg.stateConfig, packSize: 30, price: 10, startTicket: 0, currentTicket: 0,
        isCountdown: true, countdownSteppedDown: true, status: 'ACTIVE'
      };
      assert.equal(calculateSlotSoldTickets(midCountdown29), 29, `${cfg.jur} 29th countdown ticket reached #000 counts 29 sold`);
      assert.equal(calculateSlotRemainingTickets(midCountdown29), 1);
    }

    const packARec = {
      boxNumber: 1,
      gameId: cfg.gameId,
      barcodePrefix: cfg.prefix,
      gameName: cfg.name,
      packNumber: cfg.packA,
      basePackNumber: cfg.packA.slice(0, 6),
      checkDigit: cfg.chkA,
      packCombined: cfg.jur === 'SC' ? `${cfg.packA}-${cfg.chkA}` : cfg.packA,
      jurisdiction: cfg.jur,
      ...(cfg.stateConfig ? { stateConfig: cfg.stateConfig } : {}),
      price: 10,
      packSize: 30,
      isCountdown: cfg.isCd,
      startTicket: 0,
      closeTicket: 30,
      currentTicket: 30,
      ticketsSold: 30,
      salesAmount: 300,
      isSoldOut: true
    };
    const packBSlot = {
      boxNumber: 1,
      status: 'ACTIVE',
      gameId: cfg.gameId,
      barcodePrefix: cfg.prefix,
      gameName: cfg.name,
      packNumber: cfg.packB,
      basePackNumber: cfg.packB.slice(0, 6),
      checkDigit: cfg.chkB,
      packCombined: cfg.jur === 'SC' ? `${cfg.packB}-${cfg.chkB}` : cfg.packB,
      jurisdiction: cfg.jur,
      ...(cfg.stateConfig ? { stateConfig: cfg.stateConfig } : {}),
      price: 10,
      packSize: 30,
      isCountdown: cfg.isCd,
      ...(cfg.isCd ? { countdownSteppedDown: true } : {}),
      startTicket: 0,
      currentTicket: cfg.closeB,
      scannedInEndShift: true
    };

    assert.equal(calculateSoldOutRecordTickets(packARec), 30, `${cfg.jur} Pack A sold = 30`);
    assert.equal(calculateSoldOutRecordSalesAmount(packARec), 300, `${cfg.jur} Pack A amount = $300`);
    assert.equal(calculateSlotSoldTickets(packBSlot), 2, `${cfg.jur} Pack B sold = 2`);
    assert.equal(calculateSlotRemainingTickets(packBSlot), cfg.expRemB, `${cfg.jur} Pack B remaining = ${cfg.expRemB}`);
    packBSlot.ticketsSold = 2;

    const mockState = {
      storeId: `store_${cfg.jur.toLowerCase()}_repl`,
      storeName: `Test ${cfg.jur} Store`,
      lotteryJurisdiction: cfg.jur,
      totalSlots: 6,
      shiftStatus: 'SHIFT_ENDED',
      shiftNumber: 1,
      shiftStartedAt: nowIso,
      shiftEndedAt: nowIso,
      slots: [packBSlot],
      soldOutThisShift: [packARec],
      shiftHistory: [],
      inStockInventory: [],
      inventory: [],
      customGames: []
    };

    const screenDay = getScreenDayReportData(mockState);
    assert.equal(screenDay.totalTickets, 32, `${cfg.jur} Screen Day Report total tickets = 32`);
    assert.equal(screenDay.totalInstantSales, 320, `${cfg.jur} Screen Day Report sales = $320`);
    const box1Rows = screenDay.boxes.filter((b) => b.box === 1);
    assert.equal(box1Rows.length, 2, `${cfg.jur} Box 1 has 2 distinct rows (Pack A SOLD_OUT + Pack B ACTIVE)`);
    assert.equal(box1Rows.find((r) => r.isSoldOut)?.total, 300);
    assert.equal(box1Rows.find((r) => !r.isSoldOut)?.total, 20);

    const hist = getHistoryScreenData(mockState);
    assert.equal(hist.shifts[0].tickets, 32, `${cfg.jur} Shift History shift #1 tickets = 32`);
    assert.equal(hist.shifts[0].sales, 320, `${cfg.jur} Shift History shift #1 sales = $320`);

    const daily = getDailyReportData(mockState);
    assert.equal(daily.totalTickets, 32, `${cfg.jur} Daily summary tickets = 32`);
    assert.equal(daily.totalSales, 320, `${cfg.jur} Daily summary sales = $320`);

    const archivedState = {
      ...mockState,
      shiftStatus: 'IN_PROGRESS',
      shiftNumber: 2,
      slots: [{
        ...packBSlot,
        startTicket: cfg.closeB,
        currentTicket: cfg.closeB,
        ticketsSold: 0,
        previousShiftSold: 2,
        packCumulativeSoldBase: 2,
        packCumulativeSold: 2,
        scannedInEndShift: false,
        countdownSteppedDown: undefined
      }],
      soldOutThisShift: [],
      shiftHistory: [{
        shiftNumber: 1,
        startedAt: nowIso,
        endedAt: nowIso,
        totalTicketsSold: 32,
        totalSalesRevenue: 320,
        slotsSnapshot: [packBSlot],
        soldOutSnapshot: [packARec]
      }]
    };
    const fullDay = getDayReportData(archivedState);
    assert.equal(fullDay.totalTickets, 32, `${cfg.jur} Full Day Report after Shift #2 open stays 32 (no double count)`);
    assert.equal(fullDay.totalScratcherSales, 320, `${cfg.jur} Full Day Report sales stays $320`);

    const serverPayload = buildShiftReportPersistencePayload(archivedState.shiftHistory[0], mockState.storeId, cfg.jur);
    assert.equal(serverPayload.totalTicketsSold, 32);
    assert.equal(serverPayload.totalSalesRevenue, 320);
  }

  console.log('  PASS: Part A GA + SC unit, multi-pack Box 1, Day Report & Shift payload assertions succeeded!');
}

async function runChromeE2E() {
  if (!fs.existsSync(CHROME_EXE)) {
    console.log('  SKIP: Chrome executable not found for Part B E2E');
    return;
  }
  console.log('=== PART B: CHROME CDP END-TO-END UI SCENARIO (GA + SC) ===');

  const API_PORT = 3106;
  const VITE_PORT = 5206;
  const CDP_PORT = 9376;
  const BASE_URL = `http://127.0.0.1:${VITE_PORT}`;

  const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lotto-repl-data-'));
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lotto-repl-chrome-'));

  let backend = null;
  let vite = null;
  let chrome = null;
  let ws = null;

  const startBackend = () => spawn(process.execPath, ['server.js'], {
    env: {
      ...process.env,
      NO_SERVER_LISTEN: 'false',
      PORT: String(API_PORT),
      DATA_DIR: tempDataDir,
      IS_TEST_BACKEND: 'true',
      DB_NAME: 'jackpotlo_test',
      DB_HOST: '127.0.0.1',
      JWT_SECRET: 'test-repl-secret-key',
      NODE_ENV: 'test'
    },
    stdio: 'ignore'
  });

  try {
    const salt = '00112233445566778899aabbccddeeff';
    const passHash = `pbkdf2$sha512$10000$${salt}$${crypto.pbkdf2Sync('TestPass123!', salt, 10000, 64, 'sha512').toString('hex')}`;
    const storesCfg = [
      {
        id: 'store_ga_repl', storeId: 'store_ga_repl', name: 'GA Repl Test Store', storeName: 'GA Repl Test Store',
        status: 'APPROVED', authorizationStatus: 'APPROVED', softwareAccessStatus: 'ACTIVE', retailerAuthStatus: 'VALID', subscriptionStatus: 'ACTIVE',
        lotteryJurisdiction: 'GA', totalBoxes: 12
      },
      {
        id: 'store_sc_repl', storeId: 'store_sc_repl', name: 'SC Repl Test Store', storeName: 'SC Repl Test Store',
        status: 'APPROVED', authorizationStatus: 'APPROVED', softwareAccessStatus: 'ACTIVE', retailerAuthStatus: 'VALID', subscriptionStatus: 'ACTIVE',
        lotteryJurisdiction: 'SC', totalBoxes: 12
      }
    ];
    fs.writeFileSync(path.join(tempDataDir, 'admin_state.json'), JSON.stringify({
      admins: [],
      stores: storesCfg,
      storeUsers: [
        {
          id: 'u_ga_repl', storeId: 'store_ga_repl', username: 'ga_repl', email: 'ga_repl@example.com', normalizedEmail: 'ga_repl@example.com',
          role: 'STORE_OWNER', account_status: 'APPROVED', accountStatus: 'APPROVED', isActive: true, password_hash: passHash, passwordHash: passHash
        },
        {
          id: 'u_sc_repl', storeId: 'store_sc_repl', username: 'sc_repl', email: 'sc_repl@example.com', normalizedEmail: 'sc_repl@example.com',
          role: 'STORE_OWNER', account_status: 'APPROVED', accountStatus: 'APPROVED', isActive: true, password_hash: passHash, passwordHash: passHash
        }
      ],
      catalog: []
    }, null, 2));

    backend = startBackend();
    vite = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--port', String(VITE_PORT), '--strictPort'], {
      env: { ...process.env, VITE_PORT: String(VITE_PORT), VITE_API_TARGET: `http://127.0.0.1:${API_PORT}` },
      stdio: 'ignore'
    });

    assert.equal(await waitForHttp(`http://127.0.0.1:${API_PORT}/api/health`, 15000), true, 'Isolated backend ready');
    assert.equal(await waitForHttp(`${BASE_URL}/app/?bypass_login=1`, 20000), true, 'Isolated Vite ready');

    const loginStore = async (email, storeId, jur) => {
      const r = await fetch(`http://127.0.0.1:${API_PORT}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: email, password: 'TestPass123!' })
      });
      const j = await r.json();
      assert.equal(r.ok && Boolean(j.token || j.storeToken), true, `Login ${jur} succeeded: ${JSON.stringify(j)}`);
      const token = j.storeToken || j.token;
      const sess = JSON.stringify({ ...(j.user || {}), storeId, lotteryJurisdiction: jur, storeToken: token, isAdmin: false });
      return { token, sess };
    };

    const gaAuth = await loginStore('ga_repl@example.com', 'store_ga_repl', 'GA');
    const scAuth = await loginStore('sc_repl@example.com', 'store_sc_repl', 'SC');

    chrome = spawn(CHROME_EXE, [
      '--headless=new',
      '--no-sandbox',
      '--disable-gpu',
      `--remote-debugging-port=${CDP_PORT}`,
      `--user-data-dir=${profileDir}`,
      'about:blank'
    ]);

    let targets = null;
    for (let i = 0; i < 30; i++) {
      try {
        targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json`)).json();
        if (targets?.find((t) => t.type === 'page')) break;
      } catch {}
      await sleep(250);
    }
    const page = targets?.find((t) => t.type === 'page');
    assert.ok(page, 'Chrome CDP target found');

    ws = new WebSocket(page.webSocketDebuggerUrl);
    let cid = 0;
    const pending = new Map();
    const send = (method, params = {}) => new Promise((res, rej) => {
      const id = ++cid;
      const timer = setTimeout(() => { pending.delete(id); rej(new Error(`Timeout: ${method}`)); }, 15000);
      pending.set(id, { res: (v) => { clearTimeout(timer); res(v); }, rej: (e) => { clearTimeout(timer); rej(e); } });
      ws.send(JSON.stringify({ id, method, params }));
    });
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && pending.has(msg.id)) {
        const p = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) p.rej(new Error(JSON.stringify(msg.error)));
        else p.res(msg.result);
      }
    };
    const evalJs = async (expr) => {
      const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text || 'Eval error');
      return r.result?.value;
    };

    await new Promise((r) => { ws.onopen = r; });
    await send('Runtime.enable');
    await send('Page.enable');
    await send('Page.navigate', { url: `${BASE_URL}/app/?bypass_login=1` });

    for (let i = 0; i < 40; i++) {
      if (await evalJs(`typeof window.openBoxAdjustModal === 'function' && Array.isArray(window.state?.slots)`)) break;
      await sleep(250);
    }

    const storesListJson = JSON.stringify(storesCfg.map(s => ({ id: s.id, storeId: s.id, name: s.name, storeName: s.name, lotteryJurisdiction: s.lotteryJurisdiction, totalBoxes: 12 })));

    async function runJurisdictionFlow(spec) {
      const { jur, storeId, auth, gameId, prefix, gameName, packA, chkA, packB, chkB, barcodeBReceive, barcodeBEndShift, isCd } = spec;
      console.log(`  Running real UI E2E flow for ${jur}...`);

      await evalJs(`(() => {
        localStorage.setItem('lotto_stores_list', ${JSON.stringify(storesListJson)});
        localStorage.setItem('lotto_current_store_id', ${JSON.stringify(storeId)});
        localStorage.setItem('lotto_store_token', ${JSON.stringify(auth.token)});
        localStorage.setItem('lotto_session_user', ${JSON.stringify(auth.sess)});
        sessionStorage.setItem('lotto_store_token', ${JSON.stringify(auth.token)});
        sessionStorage.setItem('lotto_session_user', ${JSON.stringify(auth.sess)});
      })()`);
      await send('Page.reload', { ignoreCache: true });

      let booted = false;
      for (let i = 0; i < 40; i++) {
        if (await evalJs(`typeof window.openBoxAdjustModal === 'function' && window.state?.storeId === ${JSON.stringify(storeId)} && Array.isArray(window.state?.slots)`)) {
          booted = true;
          break;
        }
        await sleep(250);
      }
      assert.equal(booted, true, `${jur} store booted cleanly`);

      // Step 1: Set Box 1 to physical Pack A (size 30, price $10) in active shift
      await evalJs(`(() => {
        window.state.storeId = ${JSON.stringify(storeId)};
        window.state.lotteryJurisdiction = ${JSON.stringify(jur)};
        window.state.totalSlots = 6;
        window.state.shiftStatus = 'IN_PROGRESS';
        window.state.shiftNumber = 1;
        window.state.shiftStartedAt = new Date().toISOString();
        window.state.shiftHistory = [];
        window.state.soldOutThisShift = [];
        window.state.inStockInventory = [];
        window.state.dataCleared = false;
        window.state.slots.forEach(s => {
          s.status = 'EMPTY'; s.packNumber = null; s.isSoldOut = false; s.carriedOverSoldOut = false;
          s.scannedInEndShift = false; s.declaredOutThere = false; s.ticketsSold = 0; s.startTicket = 0; s.currentTicket = 0;
          delete s.isCountdown; delete s.countdownSteppedDown; delete s.endShiftResolution;
        });
        const b1 = window.state.slots.find(s => s.boxNumber === 1);
        Object.assign(b1, {
          status: 'ACTIVE', gameId: ${JSON.stringify(gameId)}, barcodePrefix: ${JSON.stringify(prefix)}, gameName: ${JSON.stringify(gameName)},
          price: 10, packSize: 30, packNumber: ${JSON.stringify(packA)},
          basePackNumber: ${JSON.stringify(packA.slice(0, 6))},
          checkDigit: ${JSON.stringify(chkA)},
          packCombined: ${JSON.stringify(jur === 'SC' ? `${packA}-${chkA}` : packA)},
          jurisdiction: ${JSON.stringify(jur)},
          isCountdown: ${JSON.stringify(isCd)},
          startTicket: 0, currentTicket: 0, ticketsSold: 0, packCumulativeSold: 0, packCumulativeSoldBase: 0
        });
        window.renderHeaderAndMetrics();
        window.renderDispenserRack();
      })()`);

      // Steps 2 & 3: Sell all 30 tickets from Pack A via real UI Quick Sell button, verify 29 -> 30 SOLD_OUT, then Mark SOLD_OUT idempotently
      const sellARes = await evalJs(`(() => {
        const b1 = window.state.slots.find(s => s.boxNumber === 1);
        for (let t = 1; t <= 29; t++) {
          document.querySelector('.box-card[data-box="1"] .quick-sell-btn').click();
        }
        const at29 = { sold: b1.ticketsSold, status: b1.status, start: b1.startTicket, curr: b1.currentTicket };
        document.querySelector('.box-card[data-box="1"] .quick-sell-btn').click(); // 30th ticket -> auto SOLD_OUT
        // Explicit Mark Pack Sold Out check (Step 3) must remain idempotent with 30 sold / $300
        window.openBoxAdjustModal(b1);
        document.getElementById('btnMarkPackSoldOut')?.click();
        return {
          at29,
          after30: { sold: b1.ticketsSold, status: b1.status, isSoldOut: b1.isSoldOut, start: b1.startTicket, curr: b1.currentTicket },
          soLen: window.state.soldOutThisShift.length,
          so0: window.state.soldOutThisShift[0]
        };
      })()`);

      assert.equal(sellARes.at29.sold, 29, `${jur} Pack A at 29th sale counts 29 sold (got ${sellARes.at29.sold})`);
      assert.equal(sellARes.after30.status, 'EMPTY', `${jur} Box 1 rack slot cleared to EMPTY after Pack A SOLD_OUT`);
      assert.equal(sellARes.soLen, 1, `${jur} soldOutThisShift has exactly 1 record (no duplicate)`);
      assert.equal(sellARes.so0.ticketsSold, 30, `${jur} Pack A recorded 30 tickets in soldOutThisShift`);
      assert.equal(sellARes.so0.salesAmount, 300, `${jur} Pack A recorded $300 in soldOutThisShift`);
      assert.equal(sellARes.so0.isSoldOut, true, `${jur} Pack A marked SOLD_OUT inside soldOutThisShift`);

      // Step 4: Receive physical Pack B into Safe via Receive Packs view & Assign Pack B to Box 1 via Inventory detail modal
      const assignBRes = await evalJs(`(() => {
        document.getElementById('navReceivePacks')?.click();
        const rpInp = document.getElementById('rpPackBarcodeInput');
        rpInp.value = ${JSON.stringify(barcodeBReceive)};
        rpInp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        if (document.getElementById('rpTicketNameInput')) {
          document.getElementById('rpTicketNameInput').value = ${JSON.stringify(gameName)};
        }
        if (document.getElementById('rpGameNumberInput')) {
          document.getElementById('rpGameNumberInput').value = ${JSON.stringify(prefix)};
        }
        if (document.getElementById('rpPackNumberInput') && !document.getElementById('rpPackNumberInput').value) {
          document.getElementById('rpPackNumberInput').value = ${JSON.stringify(packB)};
        }
        if (document.getElementById('rpTicketsInPackInput')) {
          document.getElementById('rpTicketsInPackInput').value = '30';
        }
        document.getElementById('rpAddToDeliveryBtn')?.click();
        document.getElementById('rpConfirmDeliveryBtn')?.click();

        const safeItem = (window.state.inStockInventory || []).find(p => String(p.packNumber).includes(${JSON.stringify(packB)}) || String(p.basePackNumber || '') === ${JSON.stringify(packB)});
        if (safeItem && ${JSON.stringify(isCd)}) {
          safeItem.isCountdown = true;
        }
        window.openInStockDetailModal(safeItem);
        const box1Chip = document.querySelector('#boxMovePickChips .chip[data-box="1"]');
        const hasBox1Chip = Boolean(box1Chip);
        box1Chip?.click();
        document.getElementById('btnExecuteMoveBox')?.click();

        const b1After = window.state.slots.find(s => s.boxNumber === 1);
        return {
          safeCountAfterAssign: (window.state.inStockInventory || []).length,
          hasBox1Chip,
          b1Pack: b1After?.packNumber,
          b1Chk: b1After?.checkDigit,
          b1Status: b1After?.status,
          b1Sold: b1After?.ticketsSold,
          soLen: window.state.soldOutThisShift.length,
          so0Sold: window.state.soldOutThisShift[0]?.ticketsSold,
          so0Amt: window.state.soldOutThisShift[0]?.salesAmount
        };
      })()`);

      assert.equal(assignBRes.hasBox1Chip, true, `${jur} Box 1 (SOLD_OUT) is selectable for Pack B assignment`);
      assert.equal(assignBRes.b1Pack, packB, `${jur} Box 1 now holds Pack B (${packB})`);
      assert.equal(assignBRes.b1Status, 'ACTIVE', `${jur} Box 1 Pack B is ACTIVE`);
      assert.equal(assignBRes.b1Sold, 0, `${jur} Pack B starts at 0 sold`);
      assert.equal(assignBRes.soLen, 1, `${jur} Pack A remains preserved cleanly in soldOutThisShift`);
      assert.equal(assignBRes.so0Sold, 30);
      assert.equal(assignBRes.so0Amt, 300);

      // Step 5: Sell 2 tickets from Pack B via real UI Quick Sell button
      const sellBRes = await evalJs(`(() => {
        document.getElementById('navSellCounter')?.click();
        document.querySelector('.box-card[data-box="1"] .quick-sell-btn').click();
        document.querySelector('.box-card[data-box="1"] .quick-sell-btn').click();
        const b1 = window.state.slots.find(s => s.boxNumber === 1);
        return {
          b1Sold: b1.ticketsSold,
          b1Start: b1.startTicket,
          b1Curr: b1.currentTicket,
          soLen: window.state.soldOutThisShift.length,
          so0Amt: window.state.soldOutThisShift[0]?.salesAmount
        };
      })()`);

      assert.equal(sellBRes.b1Sold, 2, `${jur} Pack B counts 2 tickets sold (got ${sellBRes.b1Sold})`);
      // Under owner count-up rule (GA/SC packs open at 001 unless explicit SCANNED_000), In-Stock assignment opens at ticket 1
      assert.equal(sellBRes.b1Start, 1, `${jur} Pack B opens at 001 (1)`);
      assert.equal(sellBRes.soLen, 1);
      assert.equal(sellBRes.so0Amt, 300);

      // Step 6: Enter End Shift, verify Box 1 Pack B closing scan barcode, confirm close shift
      await evalJs(`(() => {
        window.state.shiftStatus = 'SCANNING_END_SHIFT';
        const b1 = window.state.slots.find(s => s.boxNumber === 1);
        // Simulate scanning Pack B closing ticket in End Shift
        window.processScannedBarcode(${JSON.stringify(barcodeBEndShift)});
        window.renderHeaderAndMetrics();
        window.renderDispenserRack();
        document.getElementById('mainShiftActionBtn')?.click();
      })()`);

      await sleep(1300);
      await evalJs(`(async () => {
        try {
          const res = await fetch('/api/load-pos-state?storeId=' + encodeURIComponent(${JSON.stringify(storeId)}), {
            headers: window.getAuthHeaders ? window.getAuthHeaders({ 'x-store-id': ${JSON.stringify(storeId)} }) : { Authorization: 'Bearer ' + localStorage.getItem('lotto_store_token') }
          });
          const data = await res.json().catch(() => null);
          const rev = data?.serverRevision ?? data?.state?.serverRevision;
          if (rev !== undefined && rev !== null) window.state.serverRevision = rev;
        } catch (_) {}
        document.getElementById('confConfirmBtn')?.click();
      })()`);

      let closed = false;
      for (let i = 0; i < 40; i++) {
        if (await evalJs(`window.state?.shiftStatus === 'SHIFT_ENDED'`)) { closed = true; break; }
        await sleep(250);
      }
      assert.equal(closed, true, `${jur} shift closed cleanly into SHIFT_ENDED`);

      const reportCheck = await evalJs(`(() => {
        const repRows = window.buildShiftReportRows(window.state.slots, window.state.soldOutThisShift, { excludeUnscanned: true });
        const box1Rows = repRows.filter(r => r.boxNumber === 1);
        const repSub = document.getElementById('repDocSubtotal')?.textContent?.trim();
        const repHeaderTot = document.getElementById('repDocTotalAmount')?.textContent?.trim();
        const repTbody1Text = document.getElementById('repDocTableBody1')?.textContent?.replace(/\\s+/g, ' ').trim() || '';
        if (window.openModalShiftReportViewer) window.openModalShiftReportViewer();
        const repSoldBodyText = document.getElementById('modalRepDocSoldBody')?.textContent?.replace(/\\s+/g, ' ').trim() || repTbody1Text;
        document.getElementById('modalShiftReportViewer')?.close?.();

        document.getElementById('navDayReport')?.click();
        const drTotalSales = document.getElementById('drSheetTotalSales')?.textContent?.trim();
        const drTotalTickets = document.getElementById('drStatTotalTickets')?.textContent?.trim();
        const drRowsText = Array.from(document.querySelectorAll('#drReportTableBody tr')).map(tr => tr.textContent.replace(/\\s+/g, ' ').trim());

        document.getElementById('tabSettlement')?.click();
        const dsTickets = document.getElementById('stTicketsSold')?.textContent?.trim();
        const dsSales = document.getElementById('stTicketSales')?.textContent?.trim();
        document.getElementById('closeSettlementModalBtn')?.click();

        const liveSlot1 = window.state.slots.find(s => s.boxNumber === 1);
        return {
          box1Rows,
          box1SumTickets: box1Rows.reduce((a, r) => a + Number(r.sold || 0), 0),
          box1SumAmount: box1Rows.reduce((a, r) => a + Number(r.amount || 0), 0),
          repSub,
          repHeaderTot,
          repSoldBodyText,
          repTbody1Text,
          drTotalSales,
          drTotalTickets,
          drRowsText,
          dsTickets,
          dsSales,
          liveSlot1Pack: liveSlot1?.packNumber,
          liveSlot1Chk: liveSlot1?.checkDigit,
          liveSlot1Sold: liveSlot1?.ticketsSold,
          liveSlot1IsSoldOut: liveSlot1?.isSoldOut
        };
      })()`);

      assert.equal(reportCheck.box1Rows.length, 2, `${jur} Shift Report Box 1 has 2 rows (Pack A + Pack B), got ${JSON.stringify(reportCheck.box1Rows)}`);
      assert.equal(reportCheck.box1SumTickets, 32, `${jur} Box 1 total tickets = 32 (got ${reportCheck.box1SumTickets})`);
      assert.equal(reportCheck.box1SumAmount, 320, `${jur} Box 1 total amount = $320 (got ${reportCheck.box1SumAmount})`);
      assert.equal(reportCheck.box1Rows.find((r) => r.isSoldOut)?.sold, 30, `${jur} Pack A row shows 30 sold`);
      assert.equal(reportCheck.box1Rows.find((r) => r.isSoldOut)?.amount, 300, `${jur} Pack A row shows $300`);
      assert.equal(reportCheck.box1Rows.find((r) => !r.isSoldOut)?.sold, 2, `${jur} Pack B row shows 2 sold`);
      assert.equal(reportCheck.box1Rows.find((r) => !r.isSoldOut)?.amount, 20, `${jur} Pack B row shows $20`);
      assert.equal(reportCheck.repSub, '$320.00', `${jur} Shift Report subtotal = $320.00 (got ${reportCheck.repSub})`);
      assert.equal(reportCheck.repHeaderTot, 'Total $320.00', `${jur} Shift Report header = Total $320.00 (got ${reportCheck.repHeaderTot})`);
      assert.ok(reportCheck.repSoldBodyText.includes(packA), `${jur} Shift Report Sold-Out table retains Pack A ${packA} (got: ${reportCheck.repSoldBodyText})`);
      assert.ok(reportCheck.repTbody1Text.includes('300.00') && reportCheck.repTbody1Text.includes('20.00'), `${jur} Shift Report body shows both 300.00 and 20.00 (got: ${reportCheck.repTbody1Text})`);
      assert.equal(reportCheck.drTotalSales, '$320.00', `${jur} Daily Report total = $320.00 (got ${reportCheck.drTotalSales})`);
      assert.ok(reportCheck.drRowsText.some((t) => t.includes(packA) && t.includes('300.00')), `${jur} Daily Report Box 1 includes Pack A ($300.00) (rows: ${JSON.stringify(reportCheck.drRowsText.slice(0, 4))})`);
      assert.ok(reportCheck.drRowsText.some((t) => t.includes(packB) && t.includes('20.00')), `${jur} Daily Report Box 1 includes Pack B ($20.00)`);
      assert.equal(reportCheck.dsTickets, '32', `${jur} Day Settlement KPI tickets = 32 (got ${reportCheck.dsTickets})`);
      assert.equal(reportCheck.dsSales, '$320.00', `${jur} Day Settlement KPI sales = $320.00 (got ${reportCheck.dsSales})`);
      assert.equal(reportCheck.liveSlot1Pack, packB);
      assert.equal(reportCheck.liveSlot1Sold, 2);
      assert.equal(reportCheck.liveSlot1IsSoldOut, false);
      if (jur === 'SC') {
        assert.equal(reportCheck.liveSlot1Chk, chkB, 'SC Pack B preserves checkDigit separately');
      }

      // Start Shift #2 and confirm Pack A is archived in Shift #1 (not double-counted) and Daily Report remains $320.00
      const shift2Check = await evalJs(`(() => {
        document.getElementById('mainShiftActionBtn')?.click();
        const modal = document.getElementById('startShiftConfirmModal');
        if (modal?.open) {
          document.getElementById('confirmStartShiftBtn')?.click();
        } else if (window.state.shiftStatus === 'SHIFT_ENDED' && typeof window.executeStartNewShift === 'function') {
          window.executeStartNewShift();
        }
        const hist0 = window.state.shiftHistory?.[0];
        document.getElementById('navDayReport')?.click();
        const drAfterShift2 = document.getElementById('drSheetTotalSales')?.textContent?.trim();
        const b1Shift2 = window.state.slots.find(s => s.boxNumber === 1);
        return {
          shiftStatus: window.state.shiftStatus,
          hist0Tickets: hist0?.totalTicketsSold,
          hist0Sales: hist0?.totalSalesRevenue,
          soldOutNowLen: (window.state.soldOutThisShift || []).length,
          b1Shift2TicketsSold: b1Shift2?.ticketsSold,
          b1Shift2CumBase: b1Shift2?.packCumulativeSoldBase,
          drAfterShift2
        };
      })()`);

      assert.equal(shift2Check.shiftStatus, 'IN_PROGRESS');
      assert.equal(shift2Check.hist0Tickets, 32, `${jur} archived Shift #1 tickets = 32 (got ${shift2Check.hist0Tickets})`);
      assert.equal(shift2Check.hist0Sales, 320, `${jur} archived Shift #1 sales = $320 (got ${shift2Check.hist0Sales})`);
      assert.equal(shift2Check.soldOutNowLen, 0, `${jur} new Shift #2 cleared Shift #1 soldOutThisShift (zero double count)`);
      assert.equal(shift2Check.b1Shift2TicketsSold, 0, `${jur} Pack B starts Shift #2 with 0 new shift sales`);
      assert.equal(shift2Check.b1Shift2CumBase, 2, `${jur} Pack B preserves packCumulativeSoldBase = 2`);
      assert.equal(shift2Check.drAfterShift2, '$320.00', `${jur} Daily Report after starting Shift #2 remains $320.00`);
      console.log(`  PASS: ${jur} E2E replacement-pack flow passed ($300 + $20 = $320)!`);
    }

    await runJurisdictionFlow({
      jur: 'GA',
      storeId: 'store_ga_repl',
      auth: gaAuth,
      gameId: '1917',
      prefix: '1917',
      gameName: 'Test 1917 GA',
      packA: '0037510',
      chkA: '0',
      packB: '0037511',
      chkB: '1',
      barcodeBReceive: '1917-0037511-001',
      barcodeBEndShift: '1917-0037511-003',
      isCd: false
    });

    await runJurisdictionFlow({
      jur: 'SC',
      storeId: 'store_sc_repl',
      auth: scAuth,
      gameId: 'sc1689',
      prefix: '1689',
      gameName: 'Cash Money',
      packA: '149582',
      chkA: '4',
      packB: '149583',
      chkB: '6',
      barcodeBReceive: '1689-149583-6-001',
      barcodeBEndShift: '1689-149583-6-003',
      isCd: false
    });
  } finally {
    try { ws?.close(); } catch {}
    try { chrome?.kill(); } catch {}
    try { vite?.kill(); } catch {}
    try { backend?.kill(); } catch {}
    await sleep(300);
    try { fs.rmSync(tempDataDir, { recursive: true, force: true }); } catch {}
    try { fs.rmSync(profileDir, { recursive: true, force: true }); } catch {}
    try { fs.rmSync(unitTempDir, { recursive: true, force: true }); } catch {}
  }
}

runUnitScenarioChecks();
await runChromeE2E();
console.log('\nALL MULTIPLE REPLACEMENT PACK SAME-BOX SAME-SHIFT TESTS PASSED!');
