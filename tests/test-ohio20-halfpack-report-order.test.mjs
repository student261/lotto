// ============================================================================
// OHIO 20-DIGIT BARCODE (RULE 37), NO HALF-PACK CONFIRMATION (RULE 48), NEWEST REPORT ON TOP (RULE 49)
// Real browser, codes typed like a fast scanner. GA (Amigo copy), SC (Anish copy) and an Ohio store.
// Own server on a free port, temp DATA_DIR in C:/Projects/lotto-work/tmp, no database, no real email.
// ============================================================================
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { computeScCheckDigit } from '../src/scel.js';
const ROOT = path.resolve(import.meta.dirname, '..');
const DATA = path.join(ROOT, 'server_data');
const WORK = 'C:/Projects/lotto-work/tmp';
fs.mkdirSync(WORK, { recursive: true });
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const freePort = () => new Promise(r => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => r(port)); }); });
const hash = pw => { const salt = crypto.randomBytes(16).toString('hex'); return `pbkdf2$sha256$600000$${salt}$${crypto.pbkdf2Sync(pw, salt, 600000, 32, 'sha256').toString('hex')}`; };
const kids=[]; process.on('exit',()=>{for(const k of kids){try{k.kill()}catch{}}}); process.on('unhandledRejection',e=>{console.log('ERR',String(e?.stack||e).slice(0,500));process.exit(1)});
const PW = crypto.randomBytes(9).toString('hex') + 'Aa1!';
const real = id => { const p = JSON.parse(fs.readFileSync(`${DATA}/pos_state_${id}.json`, 'utf8')); return p.stateData || p; };
function storeRec(id, name, owner, retailer, jur, st) {
  return { storeId: id, storeName: name, ownerName: name, ownerUsername: owner, ownerEmail: owner + '@iso.test', retailerNumber: retailer, totalBoxes: 65, subscriptionStatus: 'ACTIVE', documentStatus: 'APPROVED', retailerAuthStatus: 'VALID', softwareAccessStatus: 'ACTIVE', authorizationStatus: 'APPROVED', operationalStatus: 'ACTIVE', lotteryJurisdiction: jur, lotteryState: st };
}
// pos: {storeId: state}; stores: list of storeRec
async function boot({ stores, pos, patch } = {}) {
  const dir = fs.mkdtempSync(path.join(WORK, 'o20-data-'));
  stores ||= [storeRec('store_amigo', 'AMIGO FOOD MART', 'amigo_t', 'GA-89412', 'GA', 'GA'), storeRec('store_anish', 'ANISH STORE', 'anish_t', 'GA-88510', 'SC', 'SC')];
  pos ||= { store_amigo: real('store_amigo'), store_anish: real('store_anish') };
  const h = hash(PW);
  const adm = {
    admins: [{ id: 'adm_t', username: 'admin_t', password_hash: h, role: 'SUPER_ADMIN', is_active: 1 }], adminSessions: [], stores,
    storeUsers: stores.map((s, i) => ({ id: 'u' + i, storeId: s.storeId, username: s.ownerUsername, email: s.ownerEmail, normalizedEmail: s.ownerEmail, fullName: s.storeName, role: 'Owner', isStoreOwner: true, accountStatus: 'APPROVED', isActive: true, passwordHash: h })),
    applications: [], catalog: [], approvedTickets: [], ticketRequests: [], allocations: [], auditLogs: [], feedback: [], pendingSignups: [], paymentTransactions: [],
    lotteryStates: [{ code: 'GA', name: 'Georgia', bookDigits: 7, barcodeRule: 'GA', isActive: true }, { code: 'SC', name: 'South Carolina', bookDigits: 6, barcodeRule: 'SC', isActive: true }]
  };
  if (patch) patch(adm, pos);
  fs.writeFileSync(`${dir}/admin_state.json`, JSON.stringify(adm));
  for (const [k, v] of Object.entries(pos)) fs.writeFileSync(`${dir}/pos_state_${k}.json`, JSON.stringify(v));
  const mails = [];
  const mp = await freePort();
  const mail = http.createServer((q, r) => { let b = ''; q.on('data', c => b += c); q.on('end', () => { try { mails.push(JSON.parse(b)); } catch {} r.writeHead(201, { 'Content-Type': 'application/json' }); r.end('{"messageId":"<m@mock>"}'); }); });
  await new Promise(r => mail.listen(mp, '127.0.0.1', r));
  const port = await freePort(); const base = `http://127.0.0.1:${port}`;
  const srv = spawn(process.execPath, ['server.js'], { cwd: ROOT, stdio: ['ignore', fs.openSync(`${dir}/server.log`, 'w'), fs.openSync(`${dir}/server.err`, 'w')], env: { ...process.env, NO_SERVER_LISTEN: 'false', PORT: String(port), DATA_DIR: dir, IS_TEST_BACKEND: 'true', ALLOW_JSON_ONLY_STORAGE: 'true', DB_HOST: '127.0.0.1', DB_PORT: '59999', MYSQL_URL: 'mysql://nobody:nobody@127.0.0.1:59999/jackpotlo_test', DATABASE_URL: 'mysql://nobody:nobody@127.0.0.1:59999/jackpotlo_test', DB_NAME: 'jackpotlo_test', TOUR_ENABLED: 'false', BREVO_API_URL: `http://127.0.0.1:${mp}/v3/smtp/email`, BREVO_API_KEY: 'mock-key', MAIL_FROM_EMAIL: 'shop@iso.test', OWNER_REPORT_COPY_EMAIL: '', NODE_ENV: 'test' } });
  kids.push(srv);
  for (let i = 0; i < 150; i++) { try { if ((await fetch(base + '/api/health')).status < 500) break; } catch {} await sleep(150); }
  const browsers = [];
  return {
    dir, base, mails, disk: id => JSON.parse(fs.readFileSync(`${dir}/pos_state_${id}.json`, 'utf8')),
    async browser() { const b = await browser(); browsers.push(b); return b; },
    async stop() { for (const b of browsers) b.stop(); srv.kill(); mail.close(); await sleep(300); for (let i = 0; i < 4; i++) { try { fs.rmSync(dir, { recursive: true, force: true }); break; } catch { await sleep(300); } } }
  };
}
async function browser() {
  const prof = fs.mkdtempSync(path.join(WORK, 'o20-chrome-')); const cp = await freePort();
  const ch = spawn(CHROME, [`--remote-debugging-port=${cp}`, `--user-data-dir=${prof}`, '--headless=new', '--disable-gpu', '--no-first-run', '--window-size=1366,768', 'about:blank'], { stdio: 'ignore' });
  kids.push(ch);
  for (let i = 0; i < 80; i++) { try { await (await fetch(`http://127.0.0.1:${cp}/json`)).json(); break; } catch { await sleep(150); } }
  return {
    async tab(url, { slowLoad = 0 } = {}) {
      const t = await (await fetch(`http://127.0.0.1:${cp}/json/new?about:blank`, { method: 'PUT' })).json();
      const ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise(r => { ws.onopen = r; });
      let id = 1; const wait = new Map(); const errors = [];
      const send = (method, params = {}) => new Promise(r => { const n = id++; wait.set(n, r); ws.send(JSON.stringify({ id: n, method, params })); });
      ws.onmessage = async e => {
        const d = JSON.parse(e.data);
        if (d.id && wait.has(d.id)) { wait.get(d.id)(d.result ?? { error: d.error }); wait.delete(d.id); }
        if (d.method === 'Runtime.exceptionThrown') errors.push(String(d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text).slice(0, 200));
        if (d.method === 'Page.javascriptDialogOpening') send('Page.handleJavaScriptDialog', { accept: true });
        if (d.method === 'Fetch.requestPaused') {
          const { requestId, responseStatusCode, request, responseHeaders } = d.params;
          if (responseStatusCode === undefined) { send('Fetch.continueRequest', { requestId }); return; }
          const bd = await send('Fetch.getResponseBody', { requestId });
          if (/load-pos-state/.test(request.url)) { if (slowLoad) await sleep(slowLoad); }
          let text = Buffer.from(bd.body || '', bd.base64Encoded ? 'base64' : 'utf8');
          const s = text.toString('utf8'); if (/"persistedToDb":\s*false/.test(s)) text = Buffer.from(s.replace(/"persistedToDb":\s*false/g, '"persistedToDb":true'));
          send('Fetch.fulfillRequest', { requestId, responseCode: responseStatusCode, responseHeaders: (responseHeaders || []).filter(h => !/content-length|content-encoding/i.test(h.name)), body: text.toString('base64') });
        }
      };
      const js = async x => { const r = await send('Runtime.evaluate', { expression: x, returnByValue: true, awaitPromise: true }); if (r?.exceptionDetails) throw new Error(String(r.exceptionDetails.exception?.description || r.exceptionDetails.text).slice(0, 400)); return r?.result?.value; };
      await send('Runtime.enable'); await send('Page.enable');
      await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/*', requestStage: 'Response' }] });
      await send('Emulation.setDeviceMetricsOverride', { width: 1366, height: 768, deviceScaleFactor: 1, mobile: false });
      await send('Page.navigate', { url });
      const key = async (k, extra = {}) => { await send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, ...extra }); await send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, ...extra }); };
      const T = {
        js, send, errors, key,
        async until(x, ms = 15000) { const end = Date.now() + ms; while (Date.now() < end) { try { if (await js(`Boolean(${x})`)) return true; } catch {} await sleep(120); } return false; },
        async type(text) { for (const c of String(text)) { const dot = c === '.'; await send('Input.dispatchKeyEvent', { type: 'keyDown', key: c, text: c, unmodifiedText: c, code: dot ? 'Period' : 'Digit' + c, windowsVirtualKeyCode: dot ? 190 : c.charCodeAt(0) }); await send('Input.dispatchKeyEvent', { type: 'keyUp', key: c, code: dot ? 'Period' : 'Digit' + c, windowsVirtualKeyCode: dot ? 190 : c.charCodeAt(0) }); await sleep(25); } },
        async click(sel) { const p = await js(`(() => { const e=document.querySelector(${JSON.stringify(sel)}); if(!e) return null; e.scrollIntoView({block:'center'}); const r=e.getBoundingClientRect(); return r.width?[r.left+r.width/2,r.top+r.height/2]:null })()`); if (!p) return false; for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x: p[0], y: p[1], button: 'left', clickCount: 1 }); await sleep(120); return true; },
        async shot(f) { const { data } = await send('Page.captureScreenshot', { format: 'png' }); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, Buffer.from(data, 'base64')); },
        async signin(user, { expectApp = true } = {}) {
          await T.until(`document.getElementById('signin-identifier')&&document.querySelector('input[type=password]')`);
          await js(`(() => { const i=[...document.querySelectorAll('input')]; const u=document.getElementById('signin-identifier'), p=i.find(x=>x.type==='password'); const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set; set.call(u,${JSON.stringify(user)});u.dispatchEvent(new Event('input',{bubbles:true}));set.call(p,${JSON.stringify(PW)});p.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('button[type=submit]').click(); })()`);
          if (expectApp) { const ok = await T.until(`document.getElementById('barcodeInput') && typeof window.processScannedBarcode==='function' && window.getState?.()?.storeId`, 25000); await sleep(1200); return ok; }
        },
        close() { ws.close(); }
      };
      return T;
    },
    stop() { ch.kill(); setTimeout(() => { try { fs.rmSync(prof, { recursive: true, force: true }); } catch {} }, 800); }
  };
}

const pos = { store_amigo: real('store_amigo'), store_anish: real('store_anish') };
const empty = (n) => ({ boxNumber: n, slotNumber: n, status: 'EMPTY' });
pos.store_ohio_one = { ...JSON.parse(JSON.stringify(pos.store_amigo)), storeId: 'store_ohio_one', storeName: 'OHIO ONE', lotteryJurisdiction: 'OH', inStockInventory: [], shiftHistory: [], soldOutThisShift: [], recentScans: [], shiftStatus: 'IN_PROGRESS', slots: pos.store_amigo.slots.map(s => empty(s.boxNumber)) };
// A day with shift #12 and then #1 again, saved in a mixed order
const old = (n, day, from, to) => ({ id: `old_${n}_${day}`, shiftNumber: n, cashier: 'Tester', startedAt: `2026-12-${day}T${from}:00:00.000Z`, endedAt: `2026-12-${day}T${to}:00:00.000Z`, totalTicketsSold: n, totalSalesRevenue: n * 10, slotsSnapshot: [], soldOutSnapshot: [] });
const BIG = {
  GA: { user: 'amigo_t', id: 'store_amigo', size: 150, book: { gameId: 'g106', barcodePrefix: '1883', gameName: 'JACKPOTS', price: 2, packNumber: '0200022', basePackNumber: '0200022' }, code: (t) => `1883-0200022-${t}` },
  SC: { user: 'anish_t', id: 'store_anish', size: 30, book: { gameId: 'sc1703', barcodePrefix: '1703', gameName: 'MIGHTY JUMBO BUCKS', price: 10, packNumber: '210005', basePackNumber: '210005' }, code: (t) => `1703-210005-${computeScCheckDigit('210005')}-${t}` }
};
for (const [jurisdiction, { id, size, book }] of Object.entries(BIG)) {
  const p = pos[id];
  p.shiftStatus = 'IN_PROGRESS'; p.shiftEndedAt = null;
  // Only box 9 is open, so the shift closes with one scan
  p.slots = p.slots.map(s => (Number(s.boxNumber) === 9 ? { ...empty(9), status: 'ACTIVE', startTicket: 5, currentTicket: 5, ticketsSold: 0, scannedInEndShift: false, jurisdiction, packSize: size, ...book } : empty(s.boxNumber)));
  p.soldOutThisShift = [];
  p.shiftHistory = [old(1, 21, 15, 23), ...p.shiftHistory, old(12, 21, '09', 15), old(11, 20, '09', 22)];
}
const srv = await boot({ stores: [storeRec('store_amigo', 'AMIGO FOOD MART', 'amigo_t', 'GA-89412', 'GA', 'GA'), storeRec('store_anish', 'ANISH STORE', 'anish_t', 'GA-88510', 'SC', 'SC'), storeRec('store_ohio_one', 'OHIO ONE', 'ohio_t', 'OH-1', 'OH', 'OH')], pos });

let passed = 0;
const ok = (m) => { passed += 1; console.log('PASS: ' + m); };
const closeAll = (t) => t.js(`document.querySelectorAll('dialog[open]').forEach((d) => d.close()); 0`);
const click = async (t, id, ms = 500) => { const r = await t.js(`(() => { const e = document.getElementById('${id}'); if (!e || e.offsetParent === null) return 'hidden'; if (e.disabled) return 'disabled'; e.click(); return 'ok'; })()`); await sleep(ms); return r; };
const set = (t, id, v) => t.js(`(() => { const e = document.getElementById('${id}'); e.value = '${v}'; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); return 0; })()`);
const text = (t, sel) => t.js(`(document.querySelector('${sel}')?.innerText || '').replace(/\\s+/g, ' ')`);
const card = (t) => text(t, '#lastScanReadoutContainer');
const open = (t) => t.js(`[...document.querySelectorAll('dialog[open]')].map((d) => d.id).join()`);
const box = async (t, n) => JSON.parse(await t.js(`JSON.stringify((({ status, packNumber, startTicket, currentTicket, ticketsSold }) => [status, packNumber, startTicket, currentTicket, ticketsSold])(window.getState().slots.find((s) => s.boxNumber === ${n})))`));
// The keys of a fast scanner, with Enter
const scan = async (t, code, ms = 1100) => {
  for (const c of code) { const k = c === '-' ? { code: 'Minus', windowsVirtualKeyCode: 189 } : { code: 'Digit' + c, windowsVirtualKeyCode: c.charCodeAt(0) }; await t.key(c, { text: c, unmodifiedText: c, ...k }); }
  await t.key('Enter', { code: 'Enter', text: '\r', windowsVirtualKeyCode: 13 }); await sleep(ms);
};
const shift = async (t, want) => { await closeAll(t); await t.js(`document.getElementById('navSellCounter').click(); 0`); await sleep(300); await click(t, 'mainShiftActionBtn', 300); assert.ok(await t.until(`window.getState().shiftStatus === '${want}'`, 8000), 'Shift is ' + want); await sleep(1200); await closeAll(t); };
const getReport = async (t) => {
  await closeAll(t); await click(t, 'mainShiftActionBtn', 1000); await click(t, 'confConfirmBtn', 200);
  assert.ok(await t.until(`window.getState().shiftStatus === 'SHIFT_ENDED'`, 12000), 'The shift closes'); await sleep(1500);
  return text(t, '#shiftClosedReportSection');
};
const has = (report, parts, note) => { for (const p of parts) assert.ok(report.includes(p), `${note}: "${p}" is missing in: ${report.slice(0, 700)}`); };

// PART 1: a full Ohio day with the 20 digits of the real barcodes
async function ohio(t) {
  const receive = async (code, size, n) => {
    await scan(t, code);
    assert.equal(await open(t), 'setTicketDetailsModal', code + ': the tickets in the pack are asked the first time');
    await set(t, 'setBoxPackTicketsInput', size); await click(t, 'btnTicketDetailsNext', 900);
    if (!(await open(t)).includes('setBoxModal')) await scan(t, code);
    assert.equal(await open(t), 'setBoxModal');
    await set(t, 'setBoxNumberInput', n); await click(t, 'btnSetBoxConfirm', 1000); await closeAll(t);
  };
  await receive('11080157745000011111', 50, 1); // forward, opens at 000
  await receive('10720118392049636471', 50, 2); // real ticket: backward, opens at its last ticket
  await receive('11410017274021406832', 30, 3); // real ticket: opens at 021
  assert.deepEqual([await box(t, 1), await box(t, 2), await box(t, 3)], [['ACTIVE', '0157745', 0, 0, 0], ['ACTIVE', '0118392', 49, 49, 0], ['ACTIVE', '0017274', 21, 21, 0]]);
  for (const c of ['0670656011080', '670656011080', '1108015774502907196', '110801577450290719601']) { await scan(t, c); assert.match(await card(t), /NOT A TICKET BARCODE.*Wrong barcode\. Scan the barcode at the bottom of the ticket\./i, c + ' is refused'); }
  await shift(t, 'SCANNING_END_SHIFT');
  await scan(t, '11080157745029071960'); // real ticket 029: 29 of 50, more than half, no confirmation
  assert.equal(await open(t), '', 'No confirmation');
  assert.deepEqual(await box(t, 1), ['ACTIVE', '0157745', 0, 29, 29]);
  await sleep(1200); await scan(t, '1108-0157745-029-0'); // the same ticket typed as printed
  assert.deepEqual(await box(t, 1), ['ACTIVE', '0157745', 0, 29, 29], 'The printed code and the scanned code are the same ticket');
  await scan(t, '10720118392010622222'); await scan(t, '11410017274021406832');
  assert.deepEqual([(await box(t, 2))[4], (await box(t, 3))[4]], [39, 0]);
  has(await getReport(t), ['000 029 5 145.00', '049 010 10 390.00', 'Total $535.00'], 'Ohio Get Report');
  await shift(t, 'IN_PROGRESS'); await shift(t, 'SCANNING_END_SHIFT');
  await scan(t, '11080157745030324556'); // real ticket 030: 1 more
  await scan(t, '10720118392045633333'); // backward book: a higher ticket saves nothing
  assert.deepEqual([await box(t, 1), await box(t, 2)], [['ACTIVE', '0157745', 29, 30, 1], ['ACTIVE', '0118392', 10, 10, 0]]);
  ok('OH: the 4 real 20-digit barcodes work in a full shift, forward and backward, with Get Report');
}

async function part2and3(t, jur) {
  const { size, code, book, id } = BIG[jur];
  // A real Ohio ticket in this store
  await scan(t, '11080157745029071960');
  has(await card(t), [`Invalid Ticket: Ohio game #1108 is not valid for a ${jur === 'GA' ? 'Georgia' : 'South Carolina'} store.`], jur + ' wrong state');
  await closeAll(t);
  // PART 2: more than half a pack is counted directly, once
  await shift(t, 'SCANNING_END_SHIFT');
  const close = size - 4, sold = close - 5, tkt = String(close).padStart(3, '0');
  await scan(t, code(String(size).padStart(3, '0')));
  assert.deepEqual((await box(t, 9)).slice(2), [5, 5, 0], jur + ': more than the pack size is still refused');
  await scan(t, code('003'));
  assert.deepEqual((await box(t, 9)).slice(2), [5, 5, 0], jur + ': a ticket below the opening is still refused');
  await closeAll(t); await sleep(1100);
  await scan(t, code(tkt));
  assert.equal(await open(t), '', jur + ': no confirmation');
  assert.deepEqual((await box(t, 9)).slice(2), [5, close, sold], jur + ': counted once');
  await sleep(1200); await scan(t, code(tkt));
  assert.deepEqual((await box(t, 9)).slice(2), [5, close, sold], jur + ': the same ticket again adds nothing');
  has(await getReport(t), [`005 ${tkt} ${book.price} ${(sold * book.price).toFixed(2)}`, `Total $${(sold * book.price).toFixed(2)}`], jur + ' Get Report');
  await shift(t, 'IN_PROGRESS');
  ok(`${jur}: ${sold} of ${size} tickets in one scan: no confirmation, counted once; more than the pack and below the opening are refused`);

  // PART 3: newest report on top
  await t.js(`document.getElementById('navHistory').click(); 0`); await sleep(900);
  const want = JSON.parse(await t.js(`JSON.stringify(window.getState().shiftHistory.map((h) => [h.endedAt, '#' + h.shiftNumber]).sort((a, b) => (a[0] < b[0] ? 1 : -1)).map((x) => x[1]))`));
  const rows = JSON.parse(await t.js(`JSON.stringify([...document.querySelectorAll('#histTableBody tr')].map((r) => r.cells[0].innerText.trim()))`));
  assert.deepEqual(rows, want, jur + ': Reports page, newest first');
  assert.ok(rows.join().includes('#1,#12,#11'), jur + ': shift #1 that came after #12 is above it');
  // Every View button opens the report of its own row
  const line = await t.js(`(() => { const r = [...document.querySelectorAll('#histTableBody tr')].find((x) => x.dataset.shiftId === 'old_12_21'); r.querySelector('button.rpt-btn-open-shift').click(); return r.cells[0].innerText.trim(); })()`); await sleep(600);
  has(await text(t, '#modalRepDocMetaLine'), ['Shift ' + line], jur + ' View'); await closeAll(t);
  await click(t, 'btnSwitchDailyReport', 700);
  const pills = JSON.parse(await t.js(`JSON.stringify([...document.querySelectorAll('#dailyDatePillsRow .btn-daily-pill')].map((p) => p.textContent))`));
  const days = [...new Set(JSON.parse(await t.js(`JSON.stringify(window.getState().shiftHistory.map((h) => h.endedAt).sort().reverse().map((d) => new Date(d).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })))`)))];
  assert.deepEqual(pills, ['Today', ...days].slice(0, 8), jur + ': Daily Report days, newest first');
  const day = new Date('2026-12-21T15:00:00.000Z').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
  await t.js(`[...document.querySelectorAll('#dailyDatePillsRow .btn-daily-pill')].find((p) => p.textContent === '${day}').click(); 0`); await sleep(500);
  assert.match(await text(t, '#dailyShiftsTableBody'), /#12/);
  await click(t, 'btnSwitchShiftReports', 400);
  await click(t, 'histBtnPastDaysModal', 700);
  const past = JSON.parse(await t.js(`JSON.stringify([...document.querySelectorAll('#pdHistoryTableBody tr')].map((r) => Number(r.cells[3].innerText)))`));
  assert.equal(past.length, want.length); assert.deepEqual(past.filter((n) => [1, 12, 11].includes(n)).slice(-3), [1, 12, 11], jur + ': Past Days, newest first');
  await closeAll(t);
  assert.ok(srv.disk(id).shiftHistory.length >= 3);
  ok(`${jur}: Reports page, Daily Report and Past Days show the newest report on top, View opens its own row`);
}

const tabs = {};
await Promise.all([['GA', 'amigo_t'], ['SC', 'anish_t'], ['OH', 'ohio_t']].map(async ([j, u]) => { const t = await (await srv.browser()).tab(srv.base + '/signin'); assert.ok(await t.signin(u), u + ' signs in'); tabs[j] = t; }));
let bad = 0;
await Promise.all(Object.entries(tabs).map(async ([j, t]) => { try { await (j === 'OH' ? ohio(t) : part2and3(t, j)); assert.deepEqual(t.errors, [], j + ': no page errors'); } catch (e) { bad += 1; console.log(`FAIL ${j}: ${String(e?.message || e).slice(0, 1200)}`); } }));
await srv.stop();
if (bad) { console.log(bad + ' FAILED'); process.exit(1); }
console.log(`ALL ${passed} OHIO 20-DIGIT / HALF-PACK / REPORT ORDER TESTS PASSED (GA, SC and OH).`);
process.exit(0);
