// ============================================================================
// A CLIENT STORE KEEPS ITS OWN NAME - GA (Amigo copy) and SC (Anish copy)
// The admin opens a client's store and reloads the page: the store must not become "ADMIN STORE".
// A store already saved with that name gets its own name and address back, on the screen, on reports and on the server.
// Own server on a free port, temp DATA_DIR, no database, no real email. Needs a build (dist).
// ============================================================================
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
const ROOT = process.env.MULTITAB_ROOT || path.resolve(import.meta.dirname, '..');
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
  const dir = fs.mkdtempSync(path.join(WORK, 'storename-data-'));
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
  const prof = fs.mkdtempSync(path.join(WORK, 'storename-chrome-')); const cp = await freePort();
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


let n = 0;
const ok = (m) => { n += 1; console.log('  ok ' + m); };
const SHOTS = process.env.SHOTS_DIR || '';
const ADDR = 'Platform Head Office, Warner Robins, GA, 31088';
const OWN = { store_amigo: ['AMIGO FOOD MART', '2300 MOODY RD WARNER ROBINS, GA, 31088'], store_anish: ['ANISH J PATEL', 'Warner Robins, GA'] };
const day = (h) => new Date(Date.now() - h * 3600e3).toISOString();

async function check(sid, user) {
  const [name, addr] = OWN[sid];
  const base = real(sid);
  const shift = (endedAt, storeName, storeAddress) => ({ id: `shift_${sid}_1_${endedAt}`, shiftNumber: 1, cashier: 'T', startedAt: new Date(new Date(endedAt) - 8 * 3600e3).toISOString(), endedAt, storeName, storeAddress, slotsSnapshot: [], soldOutSnapshot: [], totalTicketsSold: 0, totalSalesRevenue: 0 });
  const history = [shift(day(200), name, addr), shift(day(30), 'ADMIN STORE', ADDR)];

  // 1. Right name saved: the admin opens the store and reloads
  let srv = await boot({ pos: { store_amigo: real('store_amigo'), store_anish: real('store_anish'), [sid]: { ...base, storeId: sid, storeName: name, storeAddress: addr, dataCleared: false, shiftStatus: 'IN_PROGRESS', shiftStartedAt: day(5), shiftHistory: [history[0]] } } });
  let b = await srv.browser();
  let t = await b.tab(srv.base + '/admin/signin');
  await t.signin('admin_t', { expectApp: false });
  assert.ok(await t.until(`sessionStorage.getItem('lotto_session_user')||localStorage.getItem('lotto_session_user')`), 'admin signed in');
  await sleep(1500);
  await t.js(`(() => { const s = JSON.parse(sessionStorage.getItem('lotto_session_user') || localStorage.getItem('lotto_session_user')); s.posStoreId = '${sid}'; s.activeView = 'pos'; const v = JSON.stringify(s); sessionStorage.setItem('lotto_session_user', v); localStorage.setItem('lotto_session_user', v); location.href = '/app/'; })()`);
  assert.ok(await t.until(`location.pathname.startsWith('/app') && window.getState?.()?.slots?.length && document.getElementById('barcodeInput')`, 25000), 'store opened by the admin');
  await sleep(2500);
  assert.deepEqual(await t.js(`[getState().storeId, getState().storeName, getState().storeAddress]`), [sid, name, addr]);
  ok(sid + ': opened by the admin and reloaded, it keeps its own name');
  await srv.stop();

  // 2. Wrong name already saved: it gets its own back
  srv = await boot({ pos: { [sid]: { ...base, storeId: sid, storeName: 'ADMIN STORE', storeAddress: ADDR, retailerNumber: 'GA-ADM01', dataCleared: false, shiftStatus: 'IN_PROGRESS', shiftStartedAt: day(5), shiftHistory: history } } });
  b = await srv.browser();
  t = await b.tab(srv.base + '/signin');
  assert.ok(await t.signin(user), 'signed in');
  assert.deepEqual(await t.js(`[getState().storeName, getState().storeAddress]`), [name, addr]);
  ok(sid + ': own name and address are back');
  await t.js(`location.hash = 'history'`);
  assert.ok(await t.until(`document.querySelectorAll('#histTableBody .btn-rpt-view').length === 2`));
  await t.js(`document.querySelector('#histTableBody .btn-rpt-view[data-shift-id=${JSON.stringify(history[1].id)}]').click()`); await sleep(900);
  const sheet = await t.js(`[...document.querySelectorAll('#modalShiftReportViewer .rep-doc-store-name, #modalShiftReportViewer .rep-doc-store-addr')].map(e => e.textContent)`);
  assert.deepEqual([...new Set(sheet)], [name.toUpperCase(), addr.toUpperCase()]);
  ok(sid + ': the shift report shows the own name');
  if (SHOTS) await t.shot(`${SHOTS}/storename-${sid}.png`);
  // A device that still has the wrong name saves: the server keeps the right one
  const token = (await (await fetch(srv.base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ identifier: user, password: PW, mode: 'STORE' }) })).json()).token;
  const state = { ...(await t.js('JSON.parse(JSON.stringify(getState()))')), storeName: 'ADMIN STORE', storeAddress: ADDR };
  const r = (await fetch(srv.base + '/api/sync-pos-state?storeId=' + sid, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-store-id': sid, Authorization: 'Bearer ' + token }, body: JSON.stringify({ storeId: sid, deviceId: 'old', state }) })).status;
  assert.equal(r, 200);
  assert.deepEqual([srv.disk(sid).storeName ?? srv.disk(sid).stateData?.storeName, srv.disk(sid).storeAddress ?? srv.disk(sid).stateData?.storeAddress], [name, addr]);
  ok(sid + ': the server saves the own name, also from a device that still has the wrong one');
  assert.deepEqual(t.errors, [], 'no page errors');
  await srv.stop();
}
await Promise.all([check('store_amigo', 'amigo_t'), check('store_anish', 'anish_t')]);
console.log(`test-store-name: ${n} passed, 0 failed`);
process.exit(0);
