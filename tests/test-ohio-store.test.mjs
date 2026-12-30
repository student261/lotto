// ============================================================================
// OHIO STORE IN THE REAL APP (OWNER RULES 37-39)
// Forward and backward books: receive with the pack-size question, activate, End Shift, sold out, put-back, reports, email.
// A wrong (higher) ticket saves nothing. Wrong-state scans in GA (Amigo copy), SC (Anish copy) and a store with no state.
// Own server on a free port, temp DATA_DIR in C:/Projects/lotto-work/tmp, no database, no real email.
// ============================================================================
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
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
  const dir = fs.mkdtempSync(path.join(WORK, 'ohio-data-'));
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
  const prof = fs.mkdtempSync(path.join(WORK, 'ohio-chrome-')); const cp = await freePort();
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

const nostate = storeRec('store_no_state', 'NO STATE STORE', 'nostate_t', 'XX-1', null, null);
const ohio = storeRec('store_ohio_one', 'OHIO ONE', 'ohio_t', 'OH-1', 'OH', 'OH');
const srv = await boot({
  stores: [storeRec('store_amigo', 'AMIGO FOOD MART', 'amigo_t', 'GA-89412', 'GA', 'GA'), storeRec('store_anish', 'ANISH STORE', 'anish_t', 'GA-88510', 'SC', 'SC'), ohio, nostate]
});
const open = async (user) => { const t = await (await srv.browser()).tab(srv.base + '/signin'); assert.ok(await t.signin(user), user + ' signs in'); return t; };
const closeAll = (t) => t.js(`document.querySelectorAll('dialog[open]').forEach((d) => d.close()); 0`);
const click = async (t, id, ms = 500) => { const r = await t.js(`(() => { const e = document.getElementById('${id}'); if (!e || e.offsetParent === null) return 'hidden'; if (e.disabled) return 'disabled'; e.click(); return 'ok'; })()`); await sleep(ms); return r; };
const set = (t, id, v) => t.js(`(() => { const e = document.getElementById('${id}'); e.value = '${v}'; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); return 0; })()`);
const scan = async (t, code, ms = 800) => { await t.js(`window.processScannedBarcode('${code}'); 0`); await sleep(ms); };
const text = (t, sel) => t.js(`(document.querySelector('${sel}')?.innerText || '').replace(/\\s+/g, ' ')`);
const box = async (t, n) => JSON.parse(await t.js(`JSON.stringify((({ status, packNumber, startTicket, currentTicket, ticketsSold, packSize, isCountdown }) => ({ status, packNumber, startTicket, currentTicket, ticketsSold, packSize, isCountdown }))(window.getState().slots.find((s) => s.boxNumber === ${n})))`));
const reversed = (t) => t.js(`document.querySelector('#setBoxBookReversed input')?.checked`);
const shift = async (t) => { await closeAll(t); await t.js(`document.getElementById('navSellCounter').click(); 0`); await sleep(300); await click(t, 'mainShiftActionBtn', 1300); await closeAll(t); return t.js(`window.getState().shiftStatus`); };
// Get Report: every box not scanned is marked sold out when soldOut is true
const getReport = async (t, soldOut) => {
  await closeAll(t); await click(t, 'mainShiftActionBtn', 1200);
  await t.js(`document.querySelectorAll('#unscannedConfirmList input[type=checkbox]').forEach((c) => { if (c.checked !== ${Boolean(soldOut)}) c.click(); }); 0`);
  await sleep(300); await click(t, 'confConfirmBtn', 200);
  assert.ok(await t.until(`window.getState().shiftStatus === 'SHIFT_ENDED'`, 12000), 'The shift closes');
  await sleep(1500);
  return text(t, '#shiftClosedReportSection');
};
const dayReport = async (t) => { await closeAll(t); await t.js(`document.getElementById('navDayReport').click(); 0`); await sleep(1200); const r = await text(t, '#viewDayReport'); await t.js(`document.getElementById('navSellCounter').click(); 0`); await sleep(300); return r; };
const has = (report, parts, note) => { for (const p of parts) assert.ok(report.includes(p), `${note}: "${p}" is missing in: ${report.slice(0, 900)}`); };

async function sellOhio() {
  const t = await open('ohio_t');
  await t.js(`window.getState().settingsReportEmails = ['owner@iso.test']; 0`);
  assert.equal(await shift(t), 'IN_PROGRESS');
  // Receive and activate: forward from 000, backward from the last ticket
  for (const [code, size, back, n] of [['1108-0157745-000-0', 50, false, 1], ['1072-0118392-049-6', 50, true, 2]]) {
    await scan(t, code);
    assert.equal(await t.js(`document.getElementById('setTicketDetailsModal').open`), true, 'The tickets in the pack are asked the first time');
    assert.equal(await t.js(`document.getElementById('setBoxPackTicketsInput').value`), '', 'The pack size is never guessed');
    await set(t, 'setBoxPackTicketsInput', size); await click(t, 'btnTicketDetailsNext', 900);
    if (!(await t.js(`document.getElementById('setBoxModal').open`))) await scan(t, code);
    assert.equal(await reversed(t), back, code + ': Book Reversed');
    await set(t, 'setBoxNumberInput', n); await click(t, 'btnSetBoxConfirm', 900); await closeAll(t);
  }
  assert.deepEqual(await box(t, 1), { status: 'ACTIVE', packNumber: '0157745', startTicket: 0, currentTicket: 0, ticketsSold: 0, packSize: 50, isCountdown: false });
  assert.deepEqual(await box(t, 2), { status: 'ACTIVE', packNumber: '0118392', startTicket: 49, currentTicket: 49, ticketsSold: 0, packSize: 50, isCountdown: true });
  assert.equal(await shift(t), 'SCANNING_END_SHIFT');
  await scan(t, '1108-0157745-010-0'); await closeAll(t); await scan(t, '1072-0118392-040-6'); await closeAll(t);
  assert.deepEqual([(await box(t, 1)).ticketsSold, (await box(t, 2)).ticketsSold], [10, 9]);
  // The direction is locked once a sale of the book is counted in this shift
  await t.js(`window.openBoxAdjustModal(window.getState().slots.find((s) => s.boxNumber === 2)); 0`); await sleep(400);
  assert.deepEqual(JSON.parse(await t.js(`JSON.stringify((({ checked, disabled }) => [checked, disabled])(document.querySelector('#boxDetailBookReversed input')))`)), [true, true]);
  has(await getReport(t, false), ['Total $140.00', '000 010 5 50.00', '049 040 10 90.00'], 'Get Report 1');
  has(await dayReport(t), ['000 010 10 $5 $50.00', '049 040 9 $10 $90.00', 'Total 19 $140.00'], 'Day Report 1');
  assert.ok(await (async () => { for (let i = 0; i < 40; i++) { if (srv.mails.length) return true; await sleep(250); } return false; })(), 'The report email is sent');
  const mail = String(srv.mails[0].htmlContent).replace(/<style[\s\S]*?<\/style>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  has(mail, ['OHIO ONE', '49 40 9 $90.00', 'Total Lottery Sales: $140.00'], 'Email');
  console.log('  PASS: Ohio forward 000 to 010 = 10, backward 049 to 040 = 9: Get Report, Day Report and email agree');

  // Shift 2: a higher ticket on a backward book saves nothing, then both books are sold out
  assert.equal(await shift(t), 'IN_PROGRESS'); assert.equal(await shift(t), 'SCANNING_END_SHIFT');
  const before = JSON.stringify(await box(t, 2));
  await scan(t, '1072-0118392-045-6');
  has(await text(t, '#lastScanReadoutContainer'), ['starts at #040', 'Scanned #045'], 'Wrong ticket');
  assert.equal(JSON.stringify(await box(t, 2)), before, 'A higher ticket saves nothing');
  has(await getReport(t, true), ['010 050 5 200.00', '040 000 10 410.00', 'Total $610.00'], 'Get Report 2');
  has(await dayReport(t), ['SOLD OUT 000 050 50 $5 $250.00', 'SOLD OUT 049 000 50 $10 $500.00', 'Total 100 $750.00'], 'Day Report 2');
  console.log('  PASS: A higher ticket saves nothing; sold out shows 049 to 000 = 50 tickets');

  // Shift 3: both books are put back; tickets counted before are never counted twice
  assert.equal(await shift(t), 'IN_PROGRESS'); assert.equal(await shift(t), 'SCANNING_END_SHIFT');
  for (const [code, n] of [['1072-0118392-005-6', 2], ['1108-0157745-045-0', 1]]) {
    await scan(t, code); assert.equal(await click(t, 'btnSoldOutYes', 800), 'ok'); assert.equal(await click(t, 'btnConfirmFixTicketPos', 1000), 'ok');
    assert.equal(await reversed(t), n === 2, 'The book keeps its direction');
    await set(t, 'setBoxNumberInput', n); await click(t, 'btnSetBoxConfirm', 1000); await closeAll(t);
  }
  await scan(t, '1072-0118392-003-6'); await closeAll(t); await scan(t, '1108-0157745-048-0'); await closeAll(t);
  assert.deepEqual([(await box(t, 2)).ticketsSold, (await box(t, 1)).ticketsSold], [2, 3]);
  has(await getReport(t, false), ['005 003 10 20.00', '045 048 5 15.00', 'Total $35.00'], 'Get Report 3');
  // Owner answer 31 Dec 2026 (Rule 42): the mistaken Sold Out counts only up to the put-back ticket, so 049 to 003 = 46 and 000 to 048 = 48
  has(await dayReport(t), ['049 003 46 $10 $460.00', '000 048 48 $5 $240.00', 'Total 94 $700.00'], 'Day Report 3');
  const disk = srv.disk('store_ohio_one'), saved = (disk.stateData || disk).slots.find((s) => s.boxNumber === 2);
  assert.deepEqual([saved.packNumber, saved.currentTicket, saved.isCountdown], ['0118392', 3, true], 'The direction is saved');
  assert.deepEqual(t.errors, []);
  console.log('  PASS: Put-back in both directions: only the new sales are counted');
}

const lastScan = async (t, code) => { await closeAll(t); await scan(t, code, 600); return text(t, '#lastScanReadoutContainer'); };
async function wrongState(user, store, checks) {
  const t = await open(user);
  const snap = () => t.js(`JSON.stringify([window.getState().slots, window.getState().inStockInventory])`), before = await snap();
  for (const [code, want] of checks) has(await lastScan(t, code), [want], `${code} in ${store}`);
  assert.equal(await snap(), before, store + ': a refused scan saves nothing');
  if (store !== 'store_ohio_one') assert.equal(await t.js(`document.querySelectorAll('.book-reversed-row').length`), 0, store + ': no Book Reversed');
  assert.deepEqual(t.errors, []);
  console.log(`  PASS: Wrong scans are refused in ${store}`);
}
const OH1 = '1108-0157745-029-0', OH2 = '110801577450290', NONE = 'STORE JURISDICTION UNCONFIGURED';
try {
  await Promise.all([
    sellOhio(),
    (async () => {
      await wrongState('amigo_t', 'store_amigo', [[OH1, 'Invalid Ticket: Ohio game #1108 is not valid for a Georgia store.'], [OH2, 'Invalid Ticket: Ohio game #1108 is not valid for a Georgia store.']]);
      await wrongState('nostate_t', 'store_no_state', [[OH1, NONE], ['18831234567010', NONE], ['1647-123456-9-010', NONE]]);
    })(),
    wrongState('anish_t', 'store_anish', [[OH1, 'Invalid Ticket: Ohio game #1108 is not valid for a South Carolina store.'], [OH2, 'Invalid Ticket: Ohio game #1108 is not valid for a South Carolina store.']])
  ]);
  await wrongState('ohio_t', 'store_ohio_one', [
    ['1883-1234567-010', 'Invalid Ticket: Georgia game #1883 is not valid for an Ohio store.'], ['18831234567010', 'Invalid Ticket: Georgia game #1883 is not valid for an Ohio store.'],
    ['1647-123456-9-010', 'Invalid Ticket: South Carolina game #1647 is not valid for an Ohio store.'], ['670656011080', 'Wrong barcode. Scan the barcode at the bottom of the ticket.'], ['1108-0157745', 'Wrong barcode. Scan the barcode at the bottom of the ticket.']
  ]);
} finally { await srv.stop(); }
console.log('ALL OHIO STORE TESTS PASSED.');
process.exit(0);
