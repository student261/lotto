// ============================================================================
// EACH TAB USES ITS OWN SIGNED-IN STORE (OWNER RULE 34) - GA (Amigo copy) and SC (Anish copy)
// Real sign-in in several tabs of the SAME browser: another store, the admin or a sign-out in a
// second tab never changes the first tab, and every save goes only to that tab's own store file.
// Own server on a free port, temp DATA_DIR in C:/Projects/lotto-work/tmp, no database, no real email.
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
  const dir = fs.mkdtempSync(path.join(WORK, 'multitab-data-'));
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
  const prof = fs.mkdtempSync(path.join(WORK, 'multitab-chrome-')); const cp = await freePort();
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


const SCAN = '1689-163486-0-000 (029)';
const scPack = { status: 'ACTIVE', gameId: 'sc1703', barcodePrefix: '1703', gameName: 'MAGNIFICENT JUMBO BUCKS', price: 10, packSize: 30, packNumber: '210005', basePackNumber: '210005', jurisdiction: 'SC', startTicket: 5, currentTicket: 5, ticketsSold: 0, scannedInEndShift: false };
const start = () => {
  const pos = { store_amigo: real('store_amigo'), store_anish: real('store_anish') };
  for (const p of Object.values(pos)) p.shiftStatus = 'IN_PROGRESS';
  if (!pos.store_anish.slots.some((x) => x?.status === 'ACTIVE' && x.packNumber === '210005')) Object.assign(pos.store_anish.slots.find((x) => x?.status === 'EMPTY'), scPack);
  return pos;
};
const stores = () => [
  storeRec('store_amigo', 'AMIGO FOOD MART', 'amigo_t', 'GA-89412', 'GA', 'GA'),
  storeRec('store_anish', 'ANISH STORE', 'anish_t', 'GA-88510', 'SC', 'SC'),
  storeRec('store_new_sc_1', 'NEW SC STORE', 'newsc_t', 'SC-90001', 'SC', 'SC')
];
const STORE = { anish_t: ['store_anish', 'SC'], amigo_t: ['store_amigo', 'GA'], newsc_t: ['store_new_sc_1', 'SC'] };
const fileOf = (srv, id) => { try { return fs.readFileSync(`${srv.dir}/pos_state_${id}.json`, 'utf8'); } catch { return ''; } };

const saved = async (srv, id, text) => { for (let i = 0; i < 60; i++) { if (fileOf(srv, id).includes(text)) return true; await sleep(200); } return false; };
const info = async (t) => JSON.parse(await t.js(`(() => { const s = window.getState(); return JSON.stringify({ state: s.storeId, tab: window.getCurrentStoreId(), jur: s.lotteryJurisdiction }); })()`));
const own = (user) => ({ state: STORE[user][0], tab: STORE[user][0], jur: STORE[user][1] });
const focus = async (t) => { await t.js(`window.dispatchEvent(new Event('focus'))`); await sleep(1800); };
const scan = async (t, code) => { await t.js(`document.querySelectorAll('dialog[open]').forEach((d) => d.close()); window.processScannedBarcode(${JSON.stringify(code)})`); await sleep(700); return t.js(`[...document.querySelectorAll('dialog[open]')].map((d) => d.id).join() + ' | ' + document.body.innerText.includes('STORE JURISDICTION UNCONFIGURED')`); };
const addEmail = (t, mail) => t.js(`document.getElementById('inputNewReportEmail').value = '${mail}'; document.getElementById('btnAddReportEmail').click()`);
const sell = (t) => t.js(`document.querySelectorAll('dialog[open]').forEach((d) => d.close()); document.getElementById('protoTrySaleBtn').click()`);
const queues = async (t) => JSON.parse(await t.js(`JSON.stringify(Object.keys(localStorage).filter((k) => /^lotto_(pending|failed)/.test(k) && localStorage.getItem(k) !== '[]'))`));
const offline = async (t, on) => { await t.send('Network.enable'); await t.send('Network.emulateNetworkConditions', { offline: on, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }); };

// 'fresh': the tab where the user signed in. 'reopened': the app opened again in a new tab (it only has the shared sign-in).
async function openTab(srv, b, user, kind) {
  const t = await b.tab(srv.base + '/signin');
  if (!(await t.signin(user))) throw new Error(user + ' could not sign in');
  if (kind === 'fresh') return t;
  const r = await b.tab(srv.base + '/app/');
  assert.ok(await r.until(`typeof window.processScannedBarcode === 'function' && window.getState?.()?.storeId`, 25000), user + ' reopened');
  await sleep(1200);
  await t.send('Page.navigate', { url: 'about:blank' });
  return r;
}
async function second(srv, b, user) {
  const t = await b.tab(srv.base + (user === 'admin_t' ? '/admin/signin' : '/signin'));
  await t.signin(user, { expectApp: user !== 'admin_t' });
  if (user === 'admin_t') { assert.ok(await t.until(`/admin/.test(location.hash) && typeof window.switchStore === 'function'`, 25000), 'admin signed in'); await sleep(1500); }
  return t;
}

let n = 0;
const ok = (m) => { n += 1; console.log('  ok ' + m); };

// a, b: a store tab stays its own store while another store or the admin signs in in a second tab
async function staysOwn(user, kind, other) {
  const srv = await boot({ stores: stores(), pos: start() });
  try {
    const b = await srv.browser();
    const t = await openTab(srv, b, user, kind);
    const label = `${user} (${kind}) + ${other} in a 2nd tab`;
    assert.deepEqual(await info(t), own(user), label + ': before');
    const t2 = await second(srv, b, other);
    await focus(t);
    assert.deepEqual(await info(t), own(user), label + ': the tab keeps its own store and state');
    const [mine] = STORE[user];
    const otherId = user === 'anish_t' ? 'store_amigo' : 'store_anish';
    const otherBefore = fileOf(srv, otherId);
    if (user === 'anish_t') assert.match(await scan(t, SCAN), /^\S*(setTicketDetails|setBox)\S* \| false$/i, label + ': the SC book is read as SC');
    const mail = `tab_${user}@iso.test`;
    await addEmail(t, mail); await sell(t); await sleep(2600);
    assert.ok(await saved(srv, mine, mail), label + ': the email is saved in its own store');
    assert.ok((srv.disk(mine).recentScans || []).length > 0, label + ': the sale is saved in its own store');
    assert.equal(fileOf(srv, otherId), otherBefore, label + ': the other store file is not changed');
    assert.ok(!fileOf(srv, 'store_admin').includes(mail), label + ': nothing in the admin store');
    await offline(t, true); await sell(t); await sleep(900);
    const q = await queues(t);
    assert.ok(q.length > 0 && q.every((k) => k.endsWith('_' + mine)), `${label}: an offline sale waits only in its own store list (${q})`);
    await offline(t, false);
    if (other !== 'admin_t') assert.deepEqual(await info(t2), own(other), label + ': the second tab is its own store too');
    assert.deepEqual(t.errors, [], label + ': no page errors');
    ok(label);
  } finally { await srv.stop(); }
}

// c: sign out in a second tab
async function signOut(kind) {
  const srv = await boot({ stores: stores(), pos: start() });
  try {
    const b = await srv.browser();
    const t = await openTab(srv, b, 'anish_t', kind);
    const t2 = await second(srv, b, 'amigo_t');
    const before = fileOf(srv, 'store_amigo');
    await t2.js('window.signOutUser()');
    await sleep(1500); await focus(t);
    assert.deepEqual(await info(t), own('anish_t'), kind + ': after a sign-out in a 2nd tab the Anish tab is still Anish and SC');
    await scan(t, SCAN);
    assert.deepEqual(await info(t), own('anish_t'));
    await t.send('Page.reload');
    assert.ok(await t.until(`location.pathname.startsWith('/signin') || window.getState?.()?.storeId === 'store_anish'`, 15000), kind + ': after a refresh: sign-in page or Anish, never Amigo');
    assert.equal(fileOf(srv, 'store_amigo'), before, 'Amigo file not changed');
    ok(`anish_t (${kind}) + sign-out in a 2nd tab: ${await t.js('location.pathname')} after a refresh`);
  } finally { await srv.stop(); }
}

// d, f: the admin's own switching, the test stores, and a read-only real store
async function admin() {
  const srv = await boot({ stores: stores(), pos: start() });
  try {
    const b = await srv.browser();
    const a = await second(srv, b, 'admin_t');
    const cur = () => a.js('window.getCurrentStoreId()');
    assert.equal(await cur(), 'store_admin');
    for (const [btn, id, jur] of [['btnChooseTestStoreGa', 'store_admin_test_ga', 'GA'], ['btnChooseTestStoreSc', 'store_admin_test_sc', 'SC']]) {
      await a.js(`document.getElementById('${btn}').click()`); await sleep(1800);
      assert.deepEqual(await info(a), { state: id, tab: id, jur }, 'admin on ' + id);
    }
    const t = await second(srv, b, 'anish_t');
    await focus(a);
    assert.equal(await cur(), 'store_admin_test_sc', 'admin stays on the test store when Anish signs in in another tab');
    const anish = fileOf(srv, 'store_anish');
    await addEmail(a, 'admin_test@iso.test'); await sleep(2500);
    assert.ok(await saved(srv, 'store_admin_test_sc', 'admin_test@iso.test'), 'the admin saves in the test store');
    assert.equal(fileOf(srv, 'store_anish'), anish, 'Anish file not changed');
    await a.js(`window.switchStore('store_amigo')`); await sleep(1800);
    assert.equal(await cur(), 'store_amigo', 'admin opens a real store');
    assert.equal(await a.js(`window.__isAdminReadOnlyClientStore('store_amigo')`), true, 'a real store is view only');
    const amigo = fileOf(srv, 'store_amigo');
    await scan(a, SCAN); await sell(a); await sleep(1800);
    assert.equal(fileOf(srv, 'store_amigo'), amigo, 'view only: nothing saved in Amigo');
    await a.js(`document.getElementById('btnChooseTestStoreGa').click()`); await sleep(1500);
    await a.send('Page.reload');
    assert.ok(await a.until(`window.getCurrentStoreId?.() === 'store_admin_test_ga' && window.getState?.()?.storeId === 'store_admin_test_ga'`, 20000), 'after a refresh the admin is on the chosen store');
    assert.deepEqual(await info(t), own('anish_t'), 'the Anish tab is still Anish');
    ok('admin: test GA, test SC, view-only real store, refresh; never follows another tab');
  } finally { await srv.stop(); }
}

// e, f: one tab, a brand-new store, and an unknown store
async function oneTab() {
  const srv = await boot({ stores: stores(), pos: start() });
  try {
    for (const user of ['amigo_t', 'anish_t', 'newsc_t']) {
      const b = await srv.browser();
      const t = await openTab(srv, b, user, 'fresh');
      assert.deepEqual(await info(t), own(user), user + ' one tab');
      if (user !== 'amigo_t') assert.match(await scan(t, SCAN), /^\S*(setTicketDetails|setBox)\S* \| false$/i, user + ': SC book read as SC');
      await addEmail(t, 'one_' + user + '@iso.test'); await sleep(2300);
      assert.ok(await saved(srv, STORE[user][0], 'one_' + user + '@iso.test'), user + ' saves in its own store');
      await t.send('Page.reload'); assert.ok(await t.until(`window.getState?.()?.storeId === '${STORE[user][0]}'`, 20000), user + ' after a refresh');
      await sleep(1000);
      assert.deepEqual(await info(t), own(user), user + ' after a refresh');
      b.stop();
      ok(user + ' alone: own store, own state, saved, refreshed');
    }
    const b = await srv.browser();
    const t = await openTab(srv, b, 'anish_t', 'fresh');
    const files = () => fs.readdirSync(srv.dir).filter((f) => /^pos_state/.test(f)).map((f) => f + fs.readFileSync(`${srv.dir}/${f}`, 'utf8')).join();
    await t.js(`(() => { const s = JSON.parse(sessionStorage.getItem('lotto_session_user')); delete s.storeId; s.signInName = ''; s.lotteryJurisdiction = null; s.lotteryFormat = null; s.lotteryState = null; s.storeToken = ''; for (const st of [sessionStorage, localStorage]) { st.setItem('lotto_session_user', JSON.stringify(s)); st.removeItem('lotto_current_store_id'); st.removeItem('lotto_store_token'); } })()`);
    await sleep(1500);
    const before = files();
    await t.send('Page.reload');
    assert.ok(await t.until(`typeof window.processScannedBarcode === 'function'`, 20000));
    await sleep(1500);
    assert.equal(await t.js('window.getCurrentStoreId()'), '', 'store unknown: no store is guessed');
    assert.match(await scan(t, SCAN), / \| true$/, 'store unknown: the existing STORE JURISDICTION UNCONFIGURED message');
    await addEmail(t, 'unknown@iso.test'); await sleep(2300);
    assert.equal(files(), before, 'store unknown: no store file is changed');
    ok('store unknown: existing unconfigured message, nothing saved into any store');
  } finally { await srv.stop(); }
}

const jobs = [
  () => staysOwn('anish_t', 'fresh', 'amigo_t'), () => staysOwn('anish_t', 'reopened', 'amigo_t'),
  () => staysOwn('anish_t', 'fresh', 'admin_t'), () => staysOwn('anish_t', 'reopened', 'admin_t'),
  () => staysOwn('amigo_t', 'fresh', 'anish_t'), () => staysOwn('amigo_t', 'reopened', 'anish_t'),
  () => signOut('fresh'), () => signOut('reopened'), admin, oneTab
];
const only = process.argv[2] ? process.argv[2].split(',').map(Number) : jobs.map((_, i) => i);
let bad = 0;
await Promise.all([0, 1].map(async (w) => { for (const i of only.filter((_, k) => k % 2 === w)) { try { await jobs[i](); } catch (e) { bad += 1; console.log(`  FAIL job ${i}: ${String(e?.message || e).slice(0, 600)}`); } } }));
if (bad) { console.log(bad + ' MULTI-TAB STORE TEST(S) FAILED'); process.exit(1); }
console.log('ALL ' + n + ' MULTI-TAB STORE TESTS PASSED (GA and SC).');
process.exit(0);
