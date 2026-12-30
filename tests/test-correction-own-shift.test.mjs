// Real case (Anish, Dec 22-26 2026): box 2 was corrected to 0 sold on Dec 21. Every later shift with the same book in
// box 2 counted 0 again ($300 lost in three days), and box 13 counted 2 in every shift. A correction counts only in the
// shift it was made for. Runs the real app in Chrome for one Georgia and one South Carolina store.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const failed = [];
let passed = 0;
const check = (name, fn) => { try { fn(); passed++; console.log(`  ok   ${name}`); } catch (e) { failed.push(name); console.log(`  FAIL ${name}: ${String(e.message).split('\n').slice(0, 12).join(' ')}`); } };
const sleep = ms => new Promise(r => setTimeout(r, ms));

// --- The real app in Chrome ---
const chromeExe = [process.env.CHROME_PATH, 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(p => p && fs.existsSync(p));
assert.ok(chromeExe, 'Chrome or Edge is needed for this test');
const freePort = () => new Promise(res => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
const until = async (fn, ms = 40000) => { const end = Date.now() + ms; while (Date.now() < end) { try { if (await fn()) return true; } catch { } await sleep(200); } throw new Error('timed out waiting for the app'); };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lotto-corr-'));
const [api, web, cdp] = [await freePort(), await freePort(), await freePort()];
const stores = [{ id: 'store_ga_t', storeId: 'store_ga_t', name: 'GA T', totalBoxes: 20, lotteryJurisdiction: 'GA' }, { id: 'store_sc_t', storeId: 'store_sc_t', name: 'SC T', totalBoxes: 20, lotteryJurisdiction: 'SC' }];
fs.writeFileSync(path.join(tmp, 'admin_state.json'), JSON.stringify({ admins: [], stores, catalog: [] }));
const procs = [
  spawn(process.execPath, ['server.js'], { stdio: 'ignore', env: { ...process.env, DATA_DIR: tmp, PORT: String(api), NODE_ENV: 'test', ALLOW_JSON_ONLY_STORAGE: 'true', DB_HOST: '127.0.0.1', DB_PORT: '1', DB_NAME: 'x_test', BREVO_API_KEY: '', OWNER_REPORT_COPY_EMAIL: '' } }),
  spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--port', String(web), '--strictPort', '--host', '127.0.0.1'], { stdio: 'ignore', env: { ...process.env, VITE_PORT: String(web), VITE_API_TARGET: `http://127.0.0.1:${api}` } })
];
const POS = `http://127.0.0.1:${web}/app/?bypass_login=1`;
try {
  await until(async () => (await fetch(`http://127.0.0.1:${api}/api/health`)).ok);
  await until(async () => (await fetch(POS)).ok);
  procs.push(spawn(chromeExe, ['--headless=new', `--remote-debugging-port=${cdp}`, `--user-data-dir=${path.join(tmp, 'chrome')}`, '--no-first-run', '--disable-gpu', '--window-size=1366,768', POS], { stdio: 'ignore' }));
  let page;
  await until(async () => (page = (await (await fetch(`http://127.0.0.1:${cdp}/json`)).json()).find(t => t.type === 'page')));
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise(r => { ws.onopen = r; });
  let id = 1; const pend = new Map();
  ws.onmessage = e => { const m = JSON.parse(e.data); pend.get(m.id)?.(m.result); pend.delete(m.id); };
  const send = (method, params = {}) => new Promise(r => { pend.set(id, r); ws.send(JSON.stringify({ id: id++, method, params })); });
  const js = async expression => { const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || 'page error'); return r.result.value; };
  const ready = () => until(() => js(`document.readyState === 'complete' && typeof window.processScannedBarcode === 'function' && typeof window.showToast === 'function' && Boolean(window.state?.slots?.length)`));
  await send('Emulation.setDeviceMetricsOverride', { width: 1366, height: 768, deviceScaleFactor: 1, mobile: false });
  await ready();
  // Runs inside the page. Box 2 opens at 15 and closes at 18 (3 x $20). Times are minutes from now.
  const helpers = () => js(`window.__t = (jur, corr, o = {}) => {
    const at = m => new Date(Date.now() + m * 60000).toISOString(), day = d => new Date(Date.now() + d * 86400000).toLocaleDateString('en-US', { month: '2-digit', day: '2-digit', year: 'numeric' });
    const s = window.state, pack = jur === 'GA' ? '0733810' : '073381';
    const slot = s.slots.find(x => Number(x.boxNumber) === 2);
    s.slots.forEach(x => { if (x !== slot) Object.assign(x, { status: 'EMPTY', packNumber: null }); });
    Object.assign(slot, { status: 'ACTIVE', packNumber: pack, basePackNumber: pack, barcodePrefix: jur === 'GA' ? '1410' : '1714', gameName: 'Test game', price: 20, packSize: 30, jurisdiction: jur, isCountdown: false,
      startTicket: 15, currentTicket: 18, ticketsSold: 3, scannedInEndShift: true, isSoldOut: false, packCumulativeSoldBase: 15, packCumulativeSold: 18, declaredOutThere: false, endShiftResolution: null, ...(o.slot || {}) });
    s.soldOutThisShift = o.soldOut ? [{ boxNumber: 2, packNumber: pack, barcodePrefix: slot.barcodePrefix, gameName: 'Test game', price: 20, packSize: 30, jurisdiction: jur, isCountdown: false, startTicket: 26, closeTicket: 30, ticketsSold: 4, salesAmount: 80, isSoldOut: true, soldAt: '9:00 PM' }] : [];
    if (o.soldOut) Object.assign(slot, { status: 'EMPTY', packNumber: null });
    s.shiftHistory = o.history ? o.history(at, pack, slot) : [];
    s.shiftNumber = 2; s.shiftStatus = o.status || 'SHIFT_ENDED'; s.shiftStartedAt = at(-60); s.shiftEndedAt = s.shiftStatus === 'SHIFT_ENDED' ? at(-1) : null;
    const c = corr && { id: 'c1', box: 2, boxNumber: 2, packNumber: pack, origPackNumber: pack, newPackNumber: pack, price: 20, newPrice: 20, field: 'close', newOpen: 0, newClose: 0, newSold: 0, newAmount: 0, oldClose: 29, reason: 'test', correctedAt: at(corr.at), date: day(corr.day), ...(corr.more || {}) };
    s.dayReportCorrections = c ? [c] : []; s.dayReportCorrection = c || null;
    return { at, day, pack };
  };
  window.__totals = () => { const s = window.state, a = window.getShiftSalesTotals(), r = window.buildShiftReportData(s.slots, s.soldOutThisShift); return [a.totalSold, a.totalRevenue, r.totalTickets, r.totalAmount]; };
  true`);
  for (const t of [{ sid: 'store_ga_t', jur: 'GA' }, { sid: 'store_sc_t', jur: 'SC' }]) {
    await js(`(() => { localStorage.setItem('lotto_stores_list', ${JSON.stringify(JSON.stringify(stores))}); localStorage.setItem('lotto_current_store_id', '${t.sid}'); localStorage.removeItem('lotto_track_pos_data_v3_${t.sid}'); })()`);
    await send('Page.reload', { ignoreCache: true }); await sleep(800); await ready(); await sleep(800);
    await helpers();
    const N = s => `${t.jur}: ${s}`;
    const totals = (corr, o = '{}') => js(`(() => { window.__t('${t.jur}', ${JSON.stringify(corr)}, ${o}); return window.__totals(); })()`);
    let r = await totals(null);
    check(N('without a correction the shift counts 3 tickets, $60'), () => assert.deepEqual(r, [3, 60, 3, 60]));
    r = await totals({ at: -3 * 1440, day: -3 });
    check(N('a correction from an earlier day does not change this shift'), () => assert.deepEqual(r, [3, 60, 3, 60]));
    r = await totals({ at: -90, day: 0 });
    check(N('a correction from an earlier shift of the same day does not change this shift'), () => assert.deepEqual(r, [3, 60, 3, 60]));
    r = await totals({ at: -10, day: -1 });
    check(N("correcting yesterday's report now does not change this shift"), () => assert.deepEqual(r, [3, 60, 3, 60]));
    r = await totals({ at: -10, day: 0, more: { newOpen: 15, newClose: 16, newSold: 1, newAmount: 20 } });
    check(N('a correction made in this shift counts in this shift'), () => assert.deepEqual(r, [1, 20, 1, 20]));
    r = await totals({ at: 0, day: 0, more: { newOpen: 15, newClose: 16, newSold: 1, newAmount: 20 } });
    check(N('a correction made after End Shift, before Start Shift, still counts in the ended shift'), () => assert.deepEqual(r, [1, 20, 1, 20]));
    r = await totals({ at: -3 * 1440, day: -3 }, '{ soldOut: true }');
    check(N('an old correction does not change the same book when it sells out later (4 tickets, $80)'), () => assert.deepEqual(r, [4, 80, 4, 80]));

    // Close the shift for real: the saved report and the next opening
    const closed = await js(`(async () => { window.__t('${t.jur}', { at: -3 * 1440, day: -3 }); window.executeStartNewShift('Test', 0, true, true); await new Promise(r => setTimeout(r, 300)); const s = window.state, h = s.shiftHistory[s.shiftHistory.length - 1], b = s.slots.find(x => Number(x.boxNumber) === 2); return { status: s.shiftStatus, t: h?.totalTicketsSold, s: h?.totalSalesRevenue, row: h?.slotsSnapshot.find(x => Number(x.boxNumber) === 2)?.ticketsSold, open: b.startTicket, base: b.packCumulativeSoldBase }; })()`);
    check(N('the closed shift is saved with 3 tickets, $60 and the box opens at 18'), () => assert.deepEqual(closed, { status: 'IN_PROGRESS', t: 3, s: 60, row: 3, open: 18, base: 18 }));

    // Two shifts on one day. Shift 1 sold 15 -> 18. Shift 2 is open and has sold nothing yet when the cashier corrects shift 1.
    const day = await js(`(async () => {
      window.__t('${t.jur}', null, { status: 'IN_PROGRESS', slot: { startTicket: 18, currentTicket: 18, ticketsSold: 0, scannedInEndShift: false },
        history: (at, pack, slot) => [{ id: 'h1', shiftNumber: 1, cashier: 'Test', startedAt: at(-600), endedAt: at(-61), totalTicketsSold: 3, totalSalesRevenue: 60, soldOutSnapshot: [], slotsSnapshot: [{ ...slot, startTicket: 15, currentTicket: 18, ticketsSold: 3, scannedInEndShift: true }] }] });
      const s = window.state, b = s.slots.find(x => Number(x.boxNumber) === 2), m = await import('/src/dayReportData.js');
      const dayTotal = () => { const d = m.getScreenDayReportData(s, { showEmptyBoxes: false }); return [d.totalTickets, d.totalSales]; };
      const before = dayTotal();
      const res = m.applyManualReportCorrection(s, { boxNumber: 2, packNumber: b.packNumber, field: 'open', value: 16, reason: 'opened at 16' }, { username: 'c', name: 'Cashier', role: 'CASHIER' });
      const corrected = dayTotal();
      Object.assign(b, { currentTicket: 23, ticketsSold: 5, scannedInEndShift: true }); s.shiftStatus = 'SHIFT_ENDED'; s.shiftEndedAt = new Date().toISOString();
      return { ok: res.success, before, corrected, shift2: window.__totals(), after: dayTotal() }; })()`);
    check(N('correcting shift 1 leaves shift 2 alone (5 tickets, $100)'), () => assert.deepEqual([day.ok, day.shift2], [true, [5, 100, 5, 100]]));
    check(N('the day report shows the correction and also what shift 2 sold (2 + 5 tickets)'), () => assert.deepEqual([day.before, day.corrected, day.after], [[3, 60], [2, 40], [7, 140]]));

    // Tickets scanned after a correction, in the same shift, are added to the corrected number. Box 2 opens at 15, stands at 18.
    const after = (field, value, change, more = '') => js(`(async () => {
      window.__t('${t.jur}', null, { status: 'IN_PROGRESS' });
      const s = window.state, b = s.slots.find(x => Number(x.boxNumber) === 2), pack = b.packNumber, m = await import('/src/dayReportData.js');
      const res = m.applyManualReportCorrection(s, { boxNumber: 2, packNumber: pack, field: '${field}', value: ${value}, reason: 'test' }, { username: 'c', name: 'Cashier', role: 'CASHIER' });
      const first = window.__totals();
      ${change}
      const d = m.getScreenDayReportData(s, { showEmptyBoxes: false });
      const out = { ok: res.success, first, now: window.__totals(), day: [d.totalTickets, d.totalSales] };
      ${more}
      return out; })()`);
    const scanTo = (n) => `Object.assign(b, { currentTicket: ${n}, ticketsSold: ${n} - b.startTicket, scannedInEndShift: true });`;
    const sellOut = `s.soldOutThisShift = [{ boxNumber: 2, packNumber: pack, barcodePrefix: b.barcodePrefix, gameName: 'Test game', price: 20, packSize: 30, jurisdiction: '${t.jur}', isCountdown: false, startTicket: 15, closeTicket: 30, ticketsSold: 15, salesAmount: 300, isSoldOut: true, soldAt: '9:00 PM' }]; Object.assign(b, { status: 'EMPTY', packNumber: null });`;
    const T = (n) => [n, n * 20, n, n * 20], D = (n) => [n, n * 20];
    r = await after('close', 16, '');
    check(N('corrected to close at 16, nothing scanned after: 1 ticket'), () => assert.deepEqual(r, { ok: true, first: T(1), now: T(1), day: D(1) }));
    r = await after('close', 16, scanTo(20));
    check(N('corrected to close at 16, then scanned at 20: 1 + 4 tickets everywhere'), () => assert.deepEqual(r, { ok: true, first: T(1), now: T(5), day: D(5) }));
    r = await after('sold', 2, scanTo(20));
    check(N('sold corrected to 2 (box at 18), then scanned at 20: 2 + 2 tickets everywhere'), () => assert.deepEqual(r, { ok: true, first: T(2), now: T(4), day: D(4) }));
    r = await after('open', 16, scanTo(20));
    check(N('opening corrected to 16 (box at 18), then scanned at 20: 2 + 2 tickets everywhere'), () => assert.deepEqual(r, { ok: true, first: T(2), now: T(4), day: D(4) }));
    r = await after('close', 16, sellOut);
    check(N('corrected to close at 16, then sold out: 1 + 14 tickets everywhere'), () => assert.deepEqual(r, { ok: true, first: T(1), now: T(15), day: D(15) }));
    r = await after('close', 16, scanTo(15));
    check(N('corrected to close at 16, then scanned lower: the corrected number stays'), () => assert.deepEqual([r.ok, r.first, r.now], [true, T(1), T(1)]));
    r = await after('close', 16, scanTo(20), `s.shiftStatus = 'SHIFT_ENDED'; s.shiftEndedAt = new Date().toISOString(); window.executeStartNewShift('Test', 0, true, true); await new Promise(z => setTimeout(z, 300));
      const h = [...s.shiftHistory].sort((x, y) => new Date(y.endedAt) - new Date(x.endedAt))[0], old = window.buildShiftReportData(h.slotsSnapshot, h.soldOutSnapshot, { includeHistoricalSold: true, shift: h }), d2 = m.getScreenDayReportData(s, { showEmptyBoxes: false });
      out.saved = [h.totalTicketsSold, h.totalSalesRevenue, old.totalTickets, old.totalAmount]; out.next = window.__totals(); out.opens = s.slots.find(x => Number(x.boxNumber) === 2).startTicket; out.dayAfter = [d2.totalTickets, d2.totalSales];`);
    check(N('the closed shift keeps 5 tickets, the next shift opens at 20 with 0'), () => assert.deepEqual([r.saved, r.next, r.opens, r.dayAfter], [T(5), T(0), 20, D(5)]));

    // Correct on an old report opens the numbers of that day (through the real buttons)
    const oldDay = await js(`(async () => {
      window.__t('${t.jur}', null, { status: 'IN_PROGRESS', history: (at, pack, slot) => [{ id: 'old1', shiftNumber: 7, cashier: 'Test', startedAt: at(-5 * 1440), endedAt: at(-5 * 1440 + 30), totalTicketsSold: 6, totalSalesRevenue: 120, soldOutSnapshot: [], slotsSnapshot: [{ ...slot, startTicket: 3, currentTicket: 9, ticketsSold: 6, packCumulativeSoldBase: 3 }] }] });
      window.renderHistoryView?.();
      const wasUser = localStorage.getItem('lotto_session_user'); localStorage.setItem('lotto_session_user', JSON.stringify({ username: 'c', name: 'Cashier', role: 'CASHIER', storeId: window.state.storeId }));
      const b = document.createElement('button'); b.className = 'btn-daily-shift-view'; b.dataset.shiftId = 'old1'; document.getElementById('dailyShiftsTableBody').appendChild(b); b.click();
      await new Promise(z => setTimeout(z, 300));
      document.getElementById('btnModalShiftRepCorrect').click(); await new Promise(z => setTimeout(z, 300));
      const v = id => document.getElementById(id).value, seen = [v('crOpeningPosInput'), v('crClosingPosInput'), v('crSoldTicketsInput')];
      document.querySelectorAll('dialog[open]').forEach(x => x.close());
      if (wasUser === null) localStorage.removeItem('lotto_session_user'); else localStorage.setItem('lotto_session_user', wasUser);
      return seen; })()`);
    check(N('Correct on an old report shows that day (3 to 9, 6 sold), not today'), () => assert.deepEqual(oldDay, ['3', '9', '6']));

    // An old closed report keeps its own numbers, with and without a day given
    const old = await js(`(() => { const x = window.__t('${t.jur}', { at: -3 * 1440, day: -3 }, { history: (at, pack, slot) => [[-3 * 1440 - 60, -3 * 1440 + 60], [-1500, -1441]].map(([from, to], i) => ({ id: 'h' + i, shiftNumber: 1, cashier: 'Test', startedAt: at(from), endedAt: at(to), totalTicketsSold: 3, totalSalesRevenue: 60, soldOutSnapshot: [], slotsSnapshot: [{ ...slot }] })) }); const b = window.state.slots.filter(y => Number(y.boxNumber) === 2); const [h0, h] = window.state.shiftHistory; const f = o => { const r = window.buildShiftReportData(b, [], { includeHistoricalSold: true, ...o }); return [r.totalTickets, r.totalAmount]; }; return [f({ shift: h }), f({ shift: h0 })]; })()`);
    check(N('an opened old report uses only its own correction'), () => assert.deepEqual(old, [[3, 60], [0, 0]]));
  }
  ws.close();
} finally {
  procs.forEach(p => { try { p.kill('SIGKILL'); } catch { } });
}
console.log(`test-correction-own-shift: ${passed} passed, ${failed.length} failed`);
process.exit(failed.length ? 1 : 0);
