// ============================================================================
// MANUAL MONEY AMOUNTS ACCEPT CENTS (OWNER RULE 33) - GA (Amigo copy) and SC (Anish copy)
// Real key presses in every amount field, the on-screen keypad, then a full Get Report:
// saved data, Get Report, Reports, Reports > View, Day Report, Settlement and email (mock only).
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
  const dir = fs.mkdtempSync(path.join(WORK, 'decimal-data-'));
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
  const prof = fs.mkdtempSync(path.join(WORK, 'decimal-chrome-')); const cp = await freePort();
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

const FIELDS = {
  endShiftConfirmModal: ['inputManualOnlineSales', 'confTerminalOnlineCashes', 'confTerminalCashes'],
  terminalReconcileModal: ['inputTermOnlineSale', 'inputTermOnlineCashOut', 'inputTermScratchOffCash'],
  shiftReportModal: ['inputShiftPayouts', 'inputDrawerFloat', 'inputActualCashCounted'],
  daySettlementModal: ['dsPrizesPaidInput', 'dsStartingCashInput', 'dsCountedCashInput'],
  startShiftConfirmModal: ['inputNewShiftDrawerFloat'],
  closeShiftCheckModal: ['terminalInputOnline', 'terminalInputOc', 'terminalInputCashes'],
  '': ['drInputOnlineSales', 'drInputPrizesPaid', 'drInputOnlineCashes', 'drInputStartingCash', 'drInputCashCounted', 'sshStartingCashInput']
};
const cents = (n) => Math.round(Number(n) * 100);

async function pressKeys(t, text, gap) {
  for (const c of text) {
    if (c === '<') await t.key('Backspace', { code: 'Backspace', windowsVirtualKeyCode: 8 });
    else {
      const base = { key: c, code: c === '.' ? 'Period' : 'Digit' + c, windowsVirtualKeyCode: c === '.' ? 190 : c.charCodeAt(0) };
      await t.send('Input.dispatchKeyEvent', { type: 'keyDown', text: c, unmodifiedText: c, ...base });
      await t.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
    }
    await sleep(gap);
  }
  await sleep(gap > 180 ? 40 : 260);
}

async function testFields(srv, user, label) {
  const b = await srv.browser();
  const t = await b.tab(srv.base + '/signin');
  await t.signin(user);
  const show = async (dlg) => t.js(`(() => { document.querySelectorAll('dialog[open]').forEach((d) => d.close()); ${dlg ? `document.getElementById('${dlg}').showModal();` : ''} })()`);
  const val = (id) => t.js(`document.getElementById('${id}').value`);
  // every parent is shown so a field on another screen can be focused
  const start = async (id, value = '', selectAll = true) => {
    await t.js(`(() => { const e = document.getElementById('${id}'); for (let p = e; p && p !== document.body; p = p.parentElement) if (getComputedStyle(p).display === 'none') p.style.setProperty('display', 'block', 'important'); e.blur(); e.value = '${value}'; e.focus(); ${selectAll ? 'e.select();' : ''} })()`);
    assert.equal(await t.js('document.activeElement.id'), id, `${label}: ${id} focused`);
    if (!selectAll) await t.key('End', { code: 'End', windowsVirtualKeyCode: 35 });
  };
  let n = 0;
  for (const [dlg, ids] of Object.entries(FIELDS)) {
    await show(dlg);
    for (const id of ids) {
      const cases = id === 'inputManualOnlineSales'
        ? [['12.50', '12.50', 230], ['0.75', '0.75', 230], ['100.05', '100.05', 230], ['12', '12', 230], ['12.505', '12.50', 230], ['12.50', '12.50', 110]]
        : [['12.50', '12.50', 200], ['12', '12', 110], ['0.755', '0.75', 110]];
      for (const [typed, want, gap] of cases) {
        await start(id);
        await pressKeys(t, typed, gap);
        assert.equal(await val(id), want, `${label}: #${id} typed ${typed} at ${gap} ms per key`);
        n++;
      }
    }
  }
  await show('endShiftConfirmModal');
  const one = async (from, sel, typed, want, why) => {
    await start('inputManualOnlineSales', from, sel);
    await pressKeys(t, typed, 215);
    assert.equal(await val('inputManualOnlineSales'), want, `${label}: ${why}`);
    n++;
  };
  await one('12.5', false, '<7', '12.7', 'backspace over cents, then a digit, keeps the dot');
  await one('0.00', true, '25', '25', 'a selected 0.00 is replaced');
  await one('50', false, '7', '507', 'whole number: digit added at the end, as before');
  await show('terminalReconcileModal');
  for (const id of FIELDS.terminalReconcileModal) {
    for (const [typed, want] of [['12.50', '12.50'], ['0.75', '0.75'], ['100.05', '100.05'], ['12', '12'], ['12.505', '12.50']]) {
      await t.js(`document.getElementById('${id}').focus()`);
      await t.click('#keyTermClear');
      for (const c of typed) assert.ok(await t.js(`(() => { const k = document.querySelector('#terminalReconcileModal .key-num-term[data-val="${c}"]'); k.click(); return true; })()`));
      assert.equal(await val(id), want, `${label}: keypad ${typed} in #${id}`);
      n++;
    }
  }
  assert.deepEqual(t.errors, [], `${label}: no page errors`);
  console.log(`ok ${label}: ${n} typed amounts correct in ${Object.values(FIELDS).flat().length} fields and the keypad`);
}

async function testReport(srv, store, user, label, values) {
  const b = await srv.browser();
  const t = await b.tab(srv.base + '/signin');
  await t.signin(user);
  const text = (sel) => t.js(`(() => { const e = document.querySelector('${sel}'); return e ? e.innerText + ' ' + [...e.querySelectorAll('input')].map((i) => i.value).join(' ') : ''; })()`);
  const act = async (js, ms = 900) => { await t.js(js); await sleep(ms); };
  const closeAll = `document.querySelectorAll('dialog[open]').forEach((d) => d.close());`;
  await act(`document.getElementById('mainShiftActionBtn').click()`, 1100);
  await act(closeAll + `document.getElementById('mainShiftActionBtn').click()`, 1100);
  assert.equal(await t.js(`document.getElementById('endShiftConfirmModal').open`), true, `${label}: Get Report popup open`);
  await act(`document.querySelector('#unscannedConfirmList input[type=checkbox]').click()`, 300);
  for (let i = 0; i < 3; i++) { await t.click('#' + FIELDS.endShiftConfirmModal[i]); await pressKeys(t, values[i], 210); }
  await t.js(`document.getElementById('confConfirmBtn').click()`);
  assert.equal(await t.until(`window.getState().shiftStatus === 'SHIFT_ENDED'`, 15000), true, `${label}: report made`);
  await sleep(1500);
  const [on, oc, sc] = values.map(Number);
  const disk = srv.disk(store);
  assert.deepEqual([disk.onlineSales, disk.onlineCashes, disk.cashes], [on, oc, sc], `${label}: saved amounts exact`);
  const shown = values.map((v) => Number(v).toFixed(2));
  const has = (where, body, list) => list.forEach((v) => assert.ok(body.includes(v), `${label}: ${where} shows ${v}`));
  has('Get Report', await text('#shiftClosedReportSection'), shown);
  await act(`document.getElementById('navHistory').click()`);
  const list = await text('#viewHistory');
  await act(`[...document.querySelectorAll('#viewHistory tbody tr button')].find((z) => /View/i.test(z.innerText)).click()`);
  const view = await text('dialog[open]');
  has('Reports > View', view, shown);
  const ticketSales = Number((view.match(/Total \$([\d,]+\.\d{2})/) || [])[1]?.replace(/,/g, ''));
  assert.ok(ticketSales > 0, `${label}: report has ticket sales`);
  has('Reports list', list, [ticketSales.toFixed(2)]);
  const net = (cents(ticketSales) + cents(on) - cents(oc) - cents(sc)) / 100;
  await act(closeAll + `document.getElementById('navDayReport').click()`);
  const money = (n) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  has('Day Report', await text('#viewDayReport'), shown);
  assert.equal((await t.js(`document.getElementById('drCardExpectedCash').textContent`)).replace(/[$,]/g, ''), money(net).replace(/,/g, ''), `${label}: Day Report expected cash to the cent`);
  await act(`document.getElementById('drBtnEmailManager').click()`);
  await act(closeAll + `document.getElementById('reportEmailBtn').click()`, 2200);
  assert.ok(srv.mails.length > 0, `${label}: mock email made`);
  const mail = String(srv.mails.at(-1).htmlContent).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  has('email', mail, [`Total Lottery Sales: $${ticketSales.toFixed(2)}`, `Cash Expected: $${net.toFixed(2)}`]);
  // Settlement last: its fields save into the shift
  await act(closeAll + 'window.openShiftReportModal()', 900);
  assert.equal(await t.js(`document.getElementById('inputShiftPayouts').value`), shown[2], `${label}: Settlement prizes paid`);
  const before = cents((await t.js(`document.getElementById('recExpectedCash').textContent`)).replace(/[$,]/g, ''));
  await t.js(`(() => { const e = document.getElementById('inputDrawerFloat'); e.focus(); e.select(); })()`);
  await pressKeys(t, '200.25', 210);
  const after = cents((await t.js(`document.getElementById('recExpectedCash').textContent`)).replace(/[$,]/g, ''));
  assert.equal(after - before, 20025, `${label}: Settlement starting cash 200.25 adds exactly 200.25`);
  await t.js(`(() => { const e = document.getElementById('inputActualCashCounted'); e.focus(); e.select(); })()`);
  await pressKeys(t, ((after + 50) / 100).toFixed(2), 210);
  assert.match(await t.js(`document.getElementById('repDrawerBalance').textContent`), /\+\$0\.50 OVER/, `${label}: Settlement difference to the cent`);
  assert.deepEqual(t.errors, [], `${label}: no page errors`);
  console.log(`ok ${label}: ${values.join(' / ')} saved; tickets $${ticketSales.toFixed(2)}, expected cash $${net.toFixed(2)} on Day Report and email`);
}

const cfgs = [
  { jur: 'GA', store: 'store_amigo', user: 'amigo_t' },
  { jur: 'SC', store: 'store_anish', user: 'anish_t' }
];
await Promise.all(cfgs.map(async (c) => {
  const pos = { store_amigo: real('store_amigo'), store_anish: real('store_anish') };
  const p = pos[c.store];
  Object.assign(p, { shiftStatus: 'IN_PROGRESS', settingsReportEmails: ['owner@iso.test'], onlineSales: 0, onlineCashes: 0, cashes: 0, drawerFloat: 0 });
  delete p.manualOnlineSales; delete p.dayReportAdjustments;
  if (!p.slots.some((x) => x?.status === 'ACTIVE' && x.packNumber)) {
    Object.assign(p.slots.find((x) => x?.status === 'EMPTY'), { status: 'ACTIVE', gameId: 'sc1703', barcodePrefix: '1703', gameName: 'MAGNIFICENT JUMBO BUCKS', price: 10, packSize: 30, packNumber: '210005', basePackNumber: '210005', jurisdiction: 'SC', startTicket: 5, currentTicket: 5, ticketsSold: 0, scannedInEndShift: false });
  }
  const srv = await boot({ pos });
  try {
    if (!process.argv.includes('--report-only')) await testFields(srv, c.user, c.jur);
    await testReport(srv, c.store, c.user, c.jur, ['12.50', '0.75', '100.05']);
  } finally { await srv.stop(); }
}));
console.log('ALL DECIMAL AMOUNT TESTS PASSED (GA and SC).');
process.exit(0);
