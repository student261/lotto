import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { computeScCheckDigit } from '../src/scel.js';

const ROOT = process.cwd();
const REAL_SERVER_DATA = path.resolve(ROOT, 'server_data');
const WORK_TMP = 'C:\\Projects\\lotto-work\\tmp';
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

fs.mkdirSync(WORK_TMP, { recursive: true });
const tempDataDir = fs.mkdtempSync(path.join(WORK_TMP, 'minus-test-data-'));
const chromeProfBase = fs.mkdtempSync(path.join(WORK_TMP, 'minus-test-chr-'));
if (path.resolve(tempDataDir).toLowerCase().startsWith(REAL_SERVER_DATA.toLowerCase())) {
  throw new Error('SAFETY ABORT: tempDataDir cannot point into real server_data');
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
    await sleep(150);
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
  const srv = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      res.writeHead(201, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ messageId: `<minus-test-${Date.now()}@mock>` }));
    });
  });
  await new Promise((r) => srv.listen(port, '127.0.0.1', r));
  return { srv, url: `http://127.0.0.1:${port}/v3/smtp/email` };
}

async function connectCdp(cdpPort) {
  let target = null;
  for (let i = 0; i < 40; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json`)).json();
      target = list.find((t) => t.type === 'page');
      if (target) break;
    } catch {}
    await sleep(150);
  }
  assert.ok(target, 'Chrome CDP target found');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => { ws.onopen = r; });
  let msgId = 1;
  const pending = new Map();
  const pageErrors = [];
  const consoleErrors = [];
  ws.onmessage = (e) => {
    const d = JSON.parse(e.data);
    if (d.id && pending.has(d.id)) {
      pending.get(d.id)(d.result);
      pending.delete(d.id);
    } else if (d.method === 'Runtime.exceptionThrown') {
      pageErrors.push(d.params?.exceptionDetails?.exception?.description || d.params?.exceptionDetails?.text || 'exceptionThrown');
    } else if (d.method === 'Runtime.consoleAPICalled' && d.params?.type === 'error') {
      const txt = (d.params.args || []).map((a) => a.value || a.description || '').join(' ');
      if (!txt.includes('favicon')) consoleErrors.push(txt);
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
  return { ws, send, evalJs, pageErrors, consoleErrors };
}

async function signInStore(evalJs, username, password, expectedJur) {
  let signInReady = false;
  for (let i = 0; i < 100; i++) {
    signInReady = await evalJs(`Boolean(document.querySelector('#signin-identifier, #signin-username, input[type="text"]'))`).catch(() => false);
    if (signInReady) break;
    await sleep(200);
  }
  assert.equal(signInReady, true, '/signin form mounted');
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
    const ok = await evalJs(`Boolean(document.getElementById('barcodeInput') && typeof window.processScannedBarcode === 'function' && window.getState?.()?.lotteryJurisdiction)`).catch(() => false);
    if (ok) break;
    await sleep(250);
  }
  assert.equal(await evalJs(`window.getState?.()?.lotteryJurisdiction`), expectedJur);
}

function buildSlotsWithActiveRange(jur, activeCount, total = 65) {
  const slots = [];
  for (let b = 1; b <= total; b++) {
    if (b <= activeCount) {
      if (jur === 'GA') {
        const packNum = `040${String(b).padStart(4, '0')}`;
        slots.push({
          boxNumber: b, status: 'ACTIVE', needsActivation: false,
          gameId: 'g101', barcodePrefix: '1417', gameName: '5X MONEY',
          price: 1, packSize: 300, packNumber: packNum, basePackNumber: packNum,
          packCombined: packNum, checkDigit: packNum.slice(6), jurisdiction: 'GA',
          startTicket: 0, currentTicket: 0, ticketsSold: 0, isCountdown: false,
          scannedInEndShift: false, scannedBarcodes: []
        });
      } else {
        const packBase = `41${String(b).padStart(4, '0')}`;
        const chk = computeScCheckDigit(packBase);
        slots.push({
          boxNumber: b, status: 'ACTIVE', needsActivation: false,
          gameId: 'sc1703', barcodePrefix: '1703', gameName: 'Mighty Jumbo Bucks',
          price: 10, packSize: 30, packNumber: packBase, basePackNumber: packBase,
          checkDigit: chk, packCombined: `${packBase}-${chk}`, scCheckDigitVerified: true,
          jurisdiction: 'SC', startTicket: 0, currentTicket: 0, ticketsSold: 0,
          isCountdown: false, scannedInEndShift: false, scannedBarcodes: []
        });
      }
    } else {
      slots.push({
        boxNumber: b, status: 'EMPTY', gameId: null, gameName: null, price: null,
        packNumber: null, packSize: null, startTicket: 0, currentTicket: 0,
        ticketsSold: 0, scannedInEndShift: false, scannedBarcodes: []
      });
    }
  }
  return slots;
}

async function runTestsForState(cdp, jur) {
  const { evalJs, send, pageErrors, consoleErrors } = cdp;
  pageErrors.length = 0;
  consoleErrors.length = 0;

  const openBoxesTab = () => evalJs(`(() => {
    document.getElementById('navSettings')?.click();
    document.querySelector('.btn-settings-top-tab[data-tab="boxes"]')?.click();
    return {
      total: Number(document.getElementById('settingsTotalBoxesDisplay')?.textContent?.trim()),
      caption: document.getElementById('settingsBoxesCaptionNote')?.textContent?.trim()
    };
  })()`);

  const clickMinusAndRead = () => evalJs(`(() => {
    const tc = document.getElementById('toastContainer');
    if (tc) tc.innerHTML = '';
    const before = Number(document.getElementById('settingsTotalBoxesDisplay')?.textContent?.trim());
    document.getElementById('btnSettingsBoxesMinus')?.click();
    const after = Number(document.getElementById('settingsTotalBoxesDisplay')?.textContent?.trim());
    return {
      before, after, removed: after < before,
      caption: document.getElementById('settingsBoxesCaptionNote')?.textContent?.trim(),
      toast: tc?.textContent?.trim() || ''
    };
  })()`);

  const clickPlusAndRead = () => evalJs(`(() => {
    const tc = document.getElementById('toastContainer');
    if (tc) tc.innerHTML = '';
    const before = Number(document.getElementById('settingsTotalBoxesDisplay')?.textContent?.trim());
    document.getElementById('btnSettingsBoxesPlus')?.click();
    const after = Number(document.getElementById('settingsTotalBoxesDisplay')?.textContent?.trim());
    return {
      before, after, added: after > before,
      caption: document.getElementById('settingsBoxesCaptionNote')?.textContent?.trim(),
      toast: tc?.textContent?.trim() || ''
    };
  })()`);

  // ---- PROOF A: Real copy (Amigo GA / Anish SC) as loaded ----
  console.log(`\n[${jur}] Proof A: Real store copy Settings "-" & reload persistence`);
  const realInit = await openBoxesTab();
  assert.equal(realInit.total, 65, `${jur}: real copy starts at 65`);
  const expectedFloorAfterReal = jur === 'GA' ? 2 : 0; // Amigo: 1-2 active, 3/4/5/8 carried SOLD_OUT; Anish: 1 carried SOLD_OUT
  const expectedMinStop = Math.max(1, expectedFloorAfterReal);
  assert.ok(realInit.caption?.includes(`(highest occupied: ${expectedFloorAfterReal})`), `${jur}: caption shows highest occupied ${expectedFloorAfterReal}, got ${realInit.caption}`);

  for (let i = 0; i < 65 - expectedMinStop; i++) {
    const step = await clickMinusAndRead();
    assert.equal(step.removed, true, `${jur}: step ${i + 1} removes a box (${step.before} -> ${step.after})`);
  }
  const atFloor = await clickMinusAndRead();
  assert.equal(atFloor.after, expectedMinStop, `${jur}: stopped at ${expectedMinStop}`);
  assert.equal(atFloor.removed, false, `${jur}: floor blocks further "-"`);
  if (jur === 'GA') {
    assert.ok(atFloor.toast.includes('A box with a pack cannot be removed (highest occupied: 2).'), `GA expected warning toast, got '${atFloor.toast}'`);
  } else {
    assert.ok(atFloor.toast.includes('Dispenser must keep at least 1 box.'), `SC expected min-1 toast, got '${atFloor.toast}'`);
  }

  // Reload persistence check
  await sleep(1200);
  await send('Page.reload');
  for (let i = 0; i < 60; i++) {
    const ok = await evalJs(`Boolean(document.getElementById('barcodeInput') && window.state?.slots)`).catch(() => false);
    if (ok) break;
    await sleep(200);
  }
  const afterReload = await openBoxesTab();
  assert.equal(afterReload.total, expectedMinStop, `${jur}: total ${expectedMinStop} persists after reload`);

  // Email validation alert check (FIX 2 L30357)
  const emailAlert = await evalJs(`(() => {
    document.querySelector('.btn-settings-top-tab[data-tab="store_email"]')?.click();
    const inp = document.getElementById('inputNewReportEmail');
    if (inp) inp.value = 'invalid-email';
    const tc = document.getElementById('toastContainer');
    if (tc) tc.innerHTML = '';
    document.getElementById('btnAddReportEmail')?.click();
    return tc?.textContent?.trim() || '';
  })()`);
  assert.ok(emailAlert.includes('Please enter a valid email address.'), `${jur}: email alert toast via sfx.alert(), got '${emailAlert}'`);

  // ---- PROOF B: Box 65 SOLD_OUT TODAY (current shift AND same-day New Shift) blocks "-" and keeps all reports byte-identical ----
  console.log(`[${jur}] Proof B: Box 65 SOLD_OUT today (current shift & same-day new shift) blocks "-" + byte-identical reports`);
  const base65 = buildSlotsWithActiveRange(jur, 40, 65);
  await evalJs(`(() => {
    document.querySelectorAll('dialog[open]').forEach(d => d.close());
    window.state.slots = ${JSON.stringify(base65)};
    window.state.totalSlots = 65;
    window.state.shiftStatus = 'IN_PROGRESS';
    window.state.shiftStartedAt = new Date().toISOString();
    window.state.soldOutThisShift = [];
    window.state.shiftHistory = [];
    window.state.shiftReportCorrections = [];
    window.state.partialTakeOuts = [];
    // Active pack in box 65, sell it up to last ticket -> manual sell-out marks slot SOLD_OUT
    window.state.slots[64] = {
      boxNumber: 65, status: 'ACTIVE', needsActivation: false,
      gameId: ${jur === 'SC' ? "'sc1703'" : "'g101'"}, barcodePrefix: ${jur === 'SC' ? "'1703'" : "'1417'"},
      gameName: ${jur === 'SC' ? "'Mighty Jumbo Bucks'" : "'5X MONEY'"},
      price: ${jur === 'SC' ? 10 : 1}, packSize: ${jur === 'SC' ? 30 : 300},
      packNumber: ${jur === 'SC' ? "'650065'" : "'0650065'"}, jurisdiction: ${JSON.stringify(jur)},
      startTicket: 0, currentTicket: ${jur === 'SC' ? 29 : 299}, ticketsSold: ${jur === 'SC' ? 29 : 299},
      isCountdown: false, scannedInEndShift: false, scannedBarcodes: []
    };
    window.state.slots[0].currentTicket = 5;
    window.state.slots[0].ticketsSold = 5;
    // Sell last ticket on box 65 so status === 'SOLD_OUT' (visible SOLD_OUT slot) & sync metrics
    window.state.slots[64].currentTicket = ${jur === 'SC' ? 30 : 300};
    window.state.slots[64].ticketsSold = ${jur === 'SC' ? 30 : 300};
    window.state.slots[64].status = 'SOLD_OUT';
    window.state.slots[64].isSoldOut = true;
    window.state.soldOutThisShift.push({
      boxNumber: 65, gameName: window.state.slots[64].gameName, gameId: window.state.slots[64].gameId,
      price: window.state.slots[64].price, packNumber: window.state.slots[64].packNumber,
      jurisdiction: ${JSON.stringify(jur)}, packSize: window.state.slots[64].packSize,
      startTicket: 0, closeTicket: ${jur === 'SC' ? 30 : 300},
      ticketsSold: ${jur === 'SC' ? 30 : 300}, salesAmount: ${jur === 'SC' ? 300 : 300},
      isSoldOut: true, soldOutAtIso: new Date().toISOString()
    });
    window.renderHeaderAndMetrics?.();
  })()`);

  // Snapshot reports before trying "-" in current shift today
  const reportBeforeB1 = await evalJs(`(() => {
    window.state.slots.filter(s => s.status === 'ACTIVE').forEach(s => { s.scannedInEndShift = true; });
    return {
      totals: window.getShiftSalesTotals?.(),
      shiftRpt: JSON.stringify(window.buildShiftReportData?.(window.state.slots, window.state.soldOutThisShift) || null),
      day: JSON.stringify(window.getScreenDayReportData?.(window.state) || null)
    };
  })()`);
  await openBoxesTab();
  const b1 = await clickMinusAndRead();
  assert.equal(b1.removed, false, `${jur}: today SOLD_OUT in current shift blocks "-" at 65`);
  assert.ok(b1.toast.includes('(highest occupied: 65)'), `${jur}: toast shows highest occupied 65, got '${b1.toast}'`);
  const reportAfterB1 = await evalJs(`(() => ({
    totals: window.getShiftSalesTotals?.(),
    shiftRpt: JSON.stringify(window.buildShiftReportData?.(window.state.slots, window.state.soldOutThisShift) || null),
    day: JSON.stringify(window.getScreenDayReportData?.(window.state) || null)
  }))()`);
  assert.deepEqual(reportAfterB1.totals, reportBeforeB1.totals);
  assert.equal(reportAfterB1.shiftRpt, reportBeforeB1.shiftRpt, `${jur}: Get Report / shift report byte-identical`);
  assert.equal(reportAfterB1.day, reportBeforeB1.day, `${jur}: Day Report byte-identical`);

  // End Shift -> Get Report preview snapshot -> Start New Shift ON TODAY -> verify Box 65 carriedOverSoldOut from TODAY STILL blocks "-"!
  await evalJs(`(() => {
    window.state.shiftStatus = 'SHIFT_ENDED';
    window.state.shiftEndedAt = new Date().toISOString();
    window.executeStartNewShift?.(null, 0, true, true);
  })()`);
  await sleep(300);
  const s65SameDay = await evalJs(`(() => {
    const s65 = window.state.slots.find(s => Number(s.boxNumber) === 65);
    return {
      status: s65?.status, carried: s65?.carriedOverSoldOut,
      histLen: (window.state.shiftHistory || []).length,
      histEndedAt: window.state.shiftHistory?.[window.state.shiftHistory.length - 1]?.endedAt || null
    };
  })()`);
  assert.equal(s65SameDay.status, 'SOLD_OUT');
  assert.equal(s65SameDay.carried, true, `${jur}: Box 65 carried over after Start New Shift`);
  assert.equal(s65SameDay.histLen >= 1, true, `${jur}: shiftHistory has closed shift from today`);

  const tabSameDay = await openBoxesTab();
  assert.ok(tabSameDay.caption?.includes('(highest occupied: 65)'), `${jur}: same-day carried SOLD_OUT box 65 caption stays 65`);
  const afterSameDayReports = await evalJs(`(() => ({
    histLast: JSON.stringify(window.state.shiftHistory[window.state.shiftHistory.length - 1]),
    shiftRpt: JSON.stringify(window.buildShiftReportData?.(window.state.slots, window.state.soldOutThisShift) || null),
    day: JSON.stringify(window.getScreenDayReportData?.(window.state) || null)
  }))()`);
  const b2 = await clickMinusAndRead();
  assert.equal(b2.removed, false, `${jur}: same-day carried SOLD_OUT box 65 still blocks "-"`);
  assert.ok(b2.toast.includes('(highest occupied: 65)'), `${jur}: toast shows 65`);
  const afterSameDayReports2 = await evalJs(`(() => ({
    histLast: JSON.stringify(window.state.shiftHistory[window.state.shiftHistory.length - 1]),
    shiftRpt: JSON.stringify(window.buildShiftReportData?.(window.state.slots, window.state.soldOutThisShift) || null),
    day: JSON.stringify(window.getScreenDayReportData?.(window.state) || null)
  }))()`);
  assert.equal(afterSameDayReports2.histLast, afterSameDayReports.histLast, `${jur}: Reports shiftHistory byte-identical`);
  assert.equal(afterSameDayReports2.shiftRpt, afterSameDayReports.shiftRpt, `${jur}: New shift report byte-identical`);
  assert.equal(afterSameDayReports2.day, afterSameDayReports.day, `${jur}: Day Report byte-identical`);

  // ---- PROOF C: Carried-over SOLD_OUT from an EARLIER DAY CAN be removed cleanly (Reports & Day Report byte-identical) ----
  console.log(`[${jur}] Proof C: Carried-over earlier-day SOLD_OUT box 65 & 55 CAN be removed by "-" + byte-identical history/day reports`);
  const baseWithEarlierSo = buildSlotsWithActiveRange(jur, 40, 65);
  const yestDate = new Date(Date.now() - 86400000);
  const yestIso = yestDate.toISOString();
  const yestSlotsSnap = JSON.parse(JSON.stringify(baseWithEarlierSo));
  for (const b of [45, 55, 65]) {
    const pk = jur === 'SC' ? `9${b}001` : `09${b}0001`;
    const slotObj = {
      boxNumber: b, status: 'SOLD_OUT', isSoldOut: true, carriedOverSoldOut: true,
      gameId: jur === 'SC' ? 'sc1703' : 'g101', gameName: 'Yesterday Game', price: 10, packSize: 30,
      packNumber: pk, jurisdiction: jur, startTicket: 0, currentTicket: 30, ticketsSold: 0, soldOutAtIso: yestIso
    };
    baseWithEarlierSo[b - 1] = slotObj;
    yestSlotsSnap[b - 1] = { ...slotObj, carriedOverSoldOut: false, ticketsSold: 30 };
  }
  await evalJs(`(() => {
    window.state.slots = ${JSON.stringify(baseWithEarlierSo)};
    window.state.totalSlots = 65;
    window.state.shiftStatus = 'IN_PROGRESS';
    window.state.shiftStartedAt = new Date().toISOString();
    window.state.soldOutThisShift = [];
    window.state.shiftHistory = [{
      id: 'shift_yest_1', shiftId: 'shift_yest_1', shiftNumber: 1,
      startedAt: ${JSON.stringify(yestIso)}, endedAt: ${JSON.stringify(yestIso)},
      totalTicketsSold: 90, totalSalesRevenue: 900,
      slotsSnapshot: ${JSON.stringify(yestSlotsSnap)},
      soldOutSnapshot: [45, 55, 65].map(b => ({
        boxNumber: b, gameName: 'Yesterday Game', price: 10, packSize: 30,
        packNumber: ${JSON.stringify(jur)} === 'SC' ? ('9' + b + '001') : ('09' + b + '0001'),
        jurisdiction: ${JSON.stringify(jur)}, startTicket: 0, closeTicket: 30,
        ticketsSold: 30, salesAmount: 300, isSoldOut: true, soldOutAtIso: ${JSON.stringify(yestIso)}
      }))
    }];
    window.renderHeaderAndMetrics?.();
  })()`);

  const yestSnapBefore = await evalJs(`(() => {
    const dayY = window.getScreenDayReportData?.(window.state, { targetDate: ${JSON.stringify(yestIso)} });
    const dayT = window.getScreenDayReportData?.(window.state);
    const shT = window.buildShiftReportData?.(window.state.slots, window.state.soldOutThisShift);
    return {
      histJson: JSON.stringify(window.state.shiftHistory),
      dayYest: JSON.stringify(dayY),
      todayActiveAndTotals: JSON.stringify({
        totalTickets: dayT?.totalTickets, totalSales: dayT?.totalSales, totalRevenue: dayT?.totalRevenue,
        boxes1To40: (dayT?.boxes || []).filter(b => b && Number(b.boxNumber || b.box) <= 40)
      }),
      shiftActiveAndTotals: JSON.stringify({
        totalSold: shT?.totalSold, totalRevenue: shT?.totalRevenue,
        rows1To40: (shT?.rows || []).filter(r => Number(r.boxNumber || r.box) <= 40)
      })
    };
  })()`);

  const tabEarlier = await openBoxesTab();
  assert.ok(tabEarlier.caption?.includes('(highest occupied: 40)'), `${jur}: caption shows highest occupied 40 (ignoring earlier-day SOLD_OUT 45/55/65), got '${tabEarlier.caption}'`);
  // Click "-" 25 times -> removes 65, 64..55, ..45.. down to 40
  for (let i = 0; i < 25; i++) {
    const step = await clickMinusAndRead();
    assert.equal(step.removed, true, `${jur}: Proof C step ${i + 1} (${step.before} -> ${step.after}) removes box`);
  }
  const cStop = await clickMinusAndRead();
  assert.equal(cStop.after, 40, `${jur}: Proof C stops at active box 40`);
  assert.equal(cStop.removed, false);
  assert.ok(cStop.toast.includes('(highest occupied: 40)'), `${jur}: active box 40 blocks "-" with toast`);

  const yestSnapAfter = await evalJs(`(() => {
    const dayY = window.getScreenDayReportData?.(window.state, { targetDate: ${JSON.stringify(yestIso)} });
    const dayT = window.getScreenDayReportData?.(window.state);
    const shT = window.buildShiftReportData?.(window.state.slots, window.state.soldOutThisShift);
    return {
      histJson: JSON.stringify(window.state.shiftHistory),
      dayYest: JSON.stringify(dayY),
      todayActiveAndTotals: JSON.stringify({
        totalTickets: dayT?.totalTickets, totalSales: dayT?.totalSales, totalRevenue: dayT?.totalRevenue,
        boxes1To40: (dayT?.boxes || []).filter(b => b && Number(b.boxNumber || b.box) <= 40)
      }),
      shiftActiveAndTotals: JSON.stringify({
        totalSold: shT?.totalSold, totalRevenue: shT?.totalRevenue,
        rows1To40: (shT?.rows || []).filter(r => Number(r.boxNumber || r.box) <= 40)
      })
    };
  })()`);
  assert.equal(yestSnapAfter.histJson, yestSnapBefore.histJson, `${jur}: earlier shiftHistory 100% unchanged`);
  assert.equal(yestSnapAfter.dayYest, yestSnapBefore.dayYest, `${jur}: earlier Day Report byte-identical`);
  assert.equal(yestSnapAfter.todayActiveAndTotals, yestSnapBefore.todayActiveAndTotals, `${jur}: live today Day Report active boxes 1-40 & totals byte-identical`);
  assert.equal(yestSnapAfter.shiftActiveAndTotals, yestSnapBefore.shiftActiveAndTotals, `${jur}: live shift report rows 1-40 & totals byte-identical`);

  // Also close a shift today when box 45 is STILL an earlier-day carriedOverSoldOut slot, start Shift 2 today -> box 45 STILL removable!
  await evalJs(`(() => {
    const s45 = {
      boxNumber: 45, status: 'SOLD_OUT', isSoldOut: true, carriedOverSoldOut: true,
      gameId: ${jur === 'SC' ? "'sc1703'" : "'g101'"}, gameName: 'Yesterday Game', price: 10, packSize: 30,
      packNumber: ${jur === 'SC' ? "'945001'" : "'09450001'"}, jurisdiction: ${JSON.stringify(jur)},
      startTicket: 0, currentTicket: 30, ticketsSold: 0, soldOutAtIso: ${JSON.stringify(yestIso)}
    };
    while (window.state.slots.length < 45) {
      const n = window.state.slots.length + 1;
      window.state.slots.push(n === 45 ? s45 : { boxNumber: n, status: 'EMPTY', packNumber: null, ticketsSold: 0, scannedBarcodes: [] });
    }
    window.state.totalSlots = 45;
    window.state.shiftHistory.push({
      id: 'shift_today_between', shiftId: 'shift_today_between', shiftNumber: 1,
      startedAt: new Date().toISOString(), endedAt: new Date().toISOString(),
      totalTicketsSold: 0, totalSalesRevenue: 0,
      slotsSnapshot: JSON.parse(JSON.stringify(window.state.slots)),
      soldOutSnapshot: []
    });
  })()`);
  const afterTodayBetween = await openBoxesTab();
  assert.ok(afterTodayBetween.caption?.includes('(highest occupied: 40)'), `${jur}: yesterday SOLD_OUT box 45 carried across a today shift still allows "-", caption='${afterTodayBetween.caption}'`);
  const step45 = await clickMinusAndRead();
  assert.equal(step45.after, 44, `${jur}: removed yesterday SOLD_OUT box 45 after today shift closure`);

  // ---- PROOF D: ACTIVE & NEEDS ACTIVATION block "-" cleanly ----
  console.log(`[${jur}] Proof D: ACTIVE (box 40) & NEEDS ACTIVATION (box 42) block "-"`);
  await evalJs(`(() => {
    window.state.slots = window.state.slots.slice(0, 42);
    window.state.slots[40] = { boxNumber: 41, status: 'EMPTY', packNumber: null, ticketsSold: 0, scannedBarcodes: [] };
    window.state.slots[41] = {
      boxNumber: 42, status: 'PENDING_ACTIVATION', needsActivation: true,
      gameId: ${jur === 'SC' ? "'sc1703'" : "'g101'"}, gameName: 'Pending Game', price: 10, packSize: 30,
      packNumber: ${jur === 'SC' ? "'880042'" : "'0880042'"}, jurisdiction: ${JSON.stringify(jur)},
      startTicket: 0, currentTicket: 0, ticketsSold: 0
    };
    window.state.totalSlots = 42;
  })()`);
  const tabPending = await openBoxesTab();
  assert.ok(tabPending.caption?.includes('(highest occupied: 42)'), `${jur}: NEEDS ACTIVATION caption 42`);
  const dPend = await clickMinusAndRead();
  assert.equal(dPend.removed, false, `${jur}: NEEDS ACTIVATION box 42 blocks "-"`);
  assert.ok(dPend.toast.includes('A box with a pack cannot be removed (highest occupied: 42).'));

  // ---- PROOF E: "+" button increases boxes identically & warns cleanly at 100 ----
  console.log(`[${jur}] Proof E: "+" button works normally & warns cleanly at 100`);
  const pPlus = await clickPlusAndRead();
  assert.equal(pPlus.added, true, `${jur}: "+" adds box (42 -> 43)`);
  assert.equal(pPlus.after, 43);
  assert.ok(pPlus.toast.includes('Dispenser slots increased to 43'));

  await evalJs(`(() => {
    while (window.state.slots.length < 100) {
      window.state.slots.push({ boxNumber: window.state.slots.length + 1, status: 'EMPTY', packNumber: null, ticketsSold: 0, scannedBarcodes: [] });
    }
    window.state.totalSlots = 100;
    window.renderSettingsBoxes?.();
  })()`);
  const pMax = await clickPlusAndRead();
  assert.equal(pMax.added, false, `${jur}: "+" stops at 100`);
  assert.ok(pMax.toast.includes('Maximum 100 dispenser boxes supported.'), `${jur}: max 100 toast shown via sfx.alert()`);

  assert.deepEqual(pageErrors, [], `${jur}: zero uncaught page errors (${pageErrors.join('; ')})`);
  assert.deepEqual(consoleErrors, [], `${jur}: zero console errors (${consoleErrors.join('; ')})`);
}

async function main() {
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const brevo = await startMockBrevo();

  const amigoRaw = JSON.parse(fs.readFileSync(path.join(ROOT, 'server_data', 'pos_state_store_amigo.json'), 'utf8'));
  const anishRaw = JSON.parse(fs.readFileSync(path.join(ROOT, 'server_data', 'pos_state_store_anish.json'), 'utf8'));
  const gaPass = 'MinusGa#2026!';
  const scPass = 'MinusSc#2026!';
  const adminState = {
    admins: [], adminSessions: [],
    stores: [
      { storeId: 'store_amigo', storeName: 'AMIGO FOOD MART', ownerName: 'Amigo Owner', ownerUsername: 'amigo_minus', ownerEmail: 'amigo_minus@iso.test', retailerNumber: 'GA-1001', totalBoxes: amigoRaw.totalSlots || 65, subscriptionStatus: 'ACTIVE', documentStatus: 'APPROVED', retailerAuthStatus: 'VALID', softwareAccessStatus: 'ACTIVE', authorizationStatus: 'APPROVED', operationalStatus: 'ACTIVE', lotteryJurisdiction: 'GA', lotteryState: 'GA' },
      { storeId: 'store_anish', storeName: 'ANISH STORE', ownerName: 'Anish Owner', ownerUsername: 'anish_minus', ownerEmail: 'anish_minus@iso.test', retailerNumber: 'SC-2001', totalBoxes: anishRaw.totalSlots || 65, subscriptionStatus: 'ACTIVE', documentStatus: 'APPROVED', retailerAuthStatus: 'VALID', softwareAccessStatus: 'ACTIVE', authorizationStatus: 'APPROVED', operationalStatus: 'ACTIVE', lotteryJurisdiction: 'SC', lotteryState: 'SC' }
    ],
    storeUsers: [
      { id: 'u_ga_m', storeId: 'store_amigo', username: 'amigo_minus', email: 'amigo_minus@iso.test', normalizedEmail: 'amigo_minus@iso.test', fullName: 'Amigo Owner', role: 'Owner', isStoreOwner: true, accountStatus: 'APPROVED', isActive: true, tourSeen: true, passwordHash: makeHash(gaPass) },
      { id: 'u_sc_m', storeId: 'store_anish', username: 'anish_minus', email: 'anish_minus@iso.test', normalizedEmail: 'anish_minus@iso.test', fullName: 'Anish Owner', role: 'Owner', isStoreOwner: true, accountStatus: 'APPROVED', isActive: true, tourSeen: true, passwordHash: makeHash(scPass) }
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
    cwd: ROOT,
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

  let chromeGa, chromeSc;
  try {
    assert.equal(await waitForHttp(`${baseUrl}/api/health`), true, 'Server ready');

    const pGa = await getFreePort();
    chromeGa = spawn(CHROME, [`--remote-debugging-port=${pGa}`, `--user-data-dir=${chromeProfBase}-ga`, '--headless=new', '--no-sandbox', '--disable-gpu', '--window-size=1366,768', `${baseUrl}/signin`], { stdio: 'ignore' });
    const cdpGa = await connectCdp(pGa);
    await signInStore(cdpGa.evalJs, 'amigo_minus', gaPass, 'GA');
    await runTestsForState(cdpGa, 'GA');
    try { cdpGa.ws.close(); } catch {}

    const pSc = await getFreePort();
    chromeSc = spawn(CHROME, [`--remote-debugging-port=${pSc}`, `--user-data-dir=${chromeProfBase}-sc`, '--headless=new', '--no-sandbox', '--disable-gpu', '--window-size=1366,768', `${baseUrl}/signin`], { stdio: 'ignore' });
    const cdpSc = await connectCdp(pSc);
    await signInStore(cdpSc.evalJs, 'anish_minus', scPass, 'SC');
    await runTestsForState(cdpSc, 'SC');
    try { cdpSc.ws.close(); } catch {}

    console.log('\nPASS: All Settings "-" box tests (GA & SC, Proofs A-E) passed with 0 errors!');
  } finally {
    try { chromeGa?.kill('SIGKILL'); } catch {}
    try { chromeSc?.kill('SIGKILL'); } catch {}
    try { backend.kill('SIGKILL'); } catch {}
    try { brevo.srv.close(); } catch {}
    await sleep(300);
    try { fs.rmSync(tempDataDir, { recursive: true, force: true }); } catch {}
    try { fs.rmSync(chromeProfBase, { recursive: true, force: true }); } catch {}
    try { fs.rmSync(chromeProfBase + '-ga', { recursive: true, force: true }); } catch {}
    try { fs.rmSync(chromeProfBase + '-sc', { recursive: true, force: true }); } catch {}
  }
}

await main();
