// ============================================================================
// SHIFT REPORT BY SCAN DATE, AND SEPARATE ADMIN SIGN-IN - GA (Amigo copy) and SC (Anish copy)
// 1. A shift that runs over several dates shows the tickets and sales of each date (US Eastern) on Get Report, on the
//    saved report and in the email. The dates always add up to the shift total. Unknown dates are never guessed.
// 2. /signin is for stores only, /admin/signin for the admin only.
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
  const dir = fs.mkdtempSync(path.join(WORK, 'shiftdates-data-'));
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
  const prof = fs.mkdtempSync(path.join(WORK, 'shiftdates-chrome-')); const cp = await freePort();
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
const { noteScanDays, getSalesByScanDay, getShiftPeriodText } = await import('../src/data.js');

// ---- The split itself, for every state and direction ----
{
  const D = (d, h = 17) => new Date(`2026-12-${String(d).padStart(2, '0')}T${h}:00:00Z`); // 17:00Z = noon in the stores
  const start = '2026-12-19T02:58:00.000Z'; // Dec 18, 9:58 PM in the stores, already Dec 19 in UTC
  const end = '2026-12-22T02:47:00.000Z'; // Dec 21, 9:47 PM
  for (const t of [
    { jur: 'GA', pack: '0733810', down: false, at: [10, 14, 20] }, { jur: 'SC', pack: '073381', down: false, at: [10, 14, 20] },
    { jur: 'OH', pack: '0157745', down: false, at: [10, 14, 20] }, { jur: 'OH', pack: '0157745', down: true, at: [30, 26, 20] }
  ]) {
    const box = { boxNumber: 2, status: 'ACTIVE', packNumber: t.pack, price: 5, packSize: 40, jurisdiction: t.jur, isCountdown: t.down, startTicket: t.at[0], currentTicket: t.at[0] };
    const s = { shiftStartedAt: start, lotteryJurisdiction: t.jur, slots: [box], soldOutThisShift: [] };
    const line = (sold) => [{ boxNumber: 2, packNumber: t.pack, sold, amount: sold * 5 }];
    const split = (sold) => getSalesByScanDay(line(sold), start, end, s.scanDays).map(d => [d.label, d.tickets, d.amount]);
    noteScanDays(s, new Date(start));
    box.currentTicket = t.at[1]; noteScanDays(s, D(19));
    box.currentTicket = t.at[2]; noteScanDays(s, new Date('2026-12-22T02:40:00Z')); // 9:40 PM on Dec 21 in the stores
    const name = `${t.jur}${t.down ? ' backward' : ''}`;
    assert.deepEqual(split(10), [['Fri, Dec 18', 0, 0], ['Sat, Dec 19', 4, 20], ['Sun, Dec 20', 0, 0], ['Mon, Dec 21', 6, 30]], name);
    assert.deepEqual(split(3).map(d => d[1]), [0, 3, 0, 0], name + ': corrected down');
    assert.deepEqual(split(12).map(d => d[1]), [0, 4, 0, 8], name + ': corrected up');
    box.currentTicket = t.down ? 18 : 22; noteScanDays(s, D(24)); // counted only after the shift was closed
    assert.deepEqual(split(12).map(d => d[1]), [0, 4, 0, 8], name + ': always adds up to the report line');
    assert.equal(getSalesByScanDay(line(10), start, '2026-12-19T04:30:00.000Z', s.scanDays), null, name + ': one date (11:30 PM) has no list');
  }
  const sold = { shiftStartedAt: start, lotteryJurisdiction: 'SC', soldOutThisShift: [], slots: [{ boxNumber: 2, status: 'ACTIVE', packNumber: '073381', price: 5, packSize: 40, jurisdiction: 'SC', startTicket: 10, currentTicket: 14 }] };
  noteScanDays(sold, D(19));
  assert.equal(sold.scanDays.books, null, 'a shift with tickets already counted stays unknown');
  assert.equal(getSalesByScanDay([{ boxNumber: 2, packNumber: '073381', sold: 4, amount: 20 }], start, end, sold.scanDays), null);
  assert.deepEqual(getShiftPeriodText(start, end), ['Dec 18, 9:58 PM', 'Dec 21, 9:47 PM']);
  assert.deepEqual(getShiftPeriodText('2026-12-21T15:00:00Z', end), ['10:00 AM', '9:47 PM'], 'same date: times only, as before');
  ok('split by date: GA, SC, OH forward and backward, corrections, unknown dates, store time');
}

// The copies' own last shift is moved to 20 days ago: the server rightly refuses a shift older than the one it has
const ago = (days) => new Date(Date.now() - days * 864e5).toISOString();
const srv = await boot({ patch: (adm, pos) => { for (const p of Object.values(pos)) Object.assign(p, { shiftHistory: [], shiftReports: [], dayReportCorrections: [], dayReportCorrection: null, soldOutThisShift: [], shiftId: null, shiftStatus: 'SHIFT_ENDED', shiftStartedAt: ago(20.5), shiftEndedAt: ago(20), settingsReportEmails: [], settingsReportEmailAutoSend: {} }); } });
try {
  const b = await srv.browser();
  const login = async (identifier, mode) => { const r = await fetch(srv.base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ identifier, password: PW, ...(mode ? { mode } : {}) }) }); return { status: r.status, ...(await r.json()) }; };

  // ---- Sign-in ----
  for (const [who, mode, status] of [['admin_t', 'STORE', 401], ['admin_t', 'ADMIN', 200], ['anish_t', 'ADMIN', 401], ['anish_t', 'STORE', 200], ['amigo_t', 'STORE', 200]]) {
    const r = await login(who, mode);
    assert.equal(r.status, status, `${who} on the ${mode} page`);
    if (status === 401) assert.deepEqual([r.message, r.token], ['Invalid email or password.', undefined], 'no hint and no session');
    else assert.equal(Boolean(r.isAdmin), who === 'admin_t');
  }
  ok('server: the admin only on the admin page, stores only on the store page, no hint');

  const page = async (path) => { const t = await b.tab(srv.base + path); assert.ok(await t.until(`document.getElementById('signin-identifier')`), path); return t; };
  const text = (t) => t.js('document.body.innerText');
  const store = await page('/signin');
  assert.match(await text(store), /Get a license/); assert.match(await text(store), /Forgot password/); assert.doesNotMatch(await text(store), /admin/i);
  if (SHOTS) await store.shot(SHOTS + '/signin-store.png');
  await store.signin('admin_t', { expectApp: false });
  assert.ok(await store.until(`document.body.innerText.includes('Invalid email or password.')`), 'admin refused on /signin');
  assert.equal(await store.js('location.pathname'), '/signin');
  const adm = await page('/admin/signin');
  assert.match(await text(adm), /Admin sign in/); assert.doesNotMatch(await text(adm), /Get a license|Forgot password/);
  if (SHOTS) await adm.shot(SHOTS + '/signin-admin.png');
  await adm.signin('anish_t', { expectApp: false });
  assert.ok(await adm.until(`document.body.innerText.includes('Invalid email or password.')`), 'store refused on /admin/signin');
  await adm.signin('admin_t', { expectApp: false });
  assert.ok(await adm.until(`/admin/.test(location.hash) && typeof window.switchStore === 'function'`, 25000), 'admin signed in');
  await sleep(1500);
  await adm.js(`document.getElementById('btnAdminLogout').click()`);
  assert.ok(await adm.until(`location.pathname === '/admin/signin' && document.getElementById('signin-identifier')`), 'admin signs out to /admin/signin');
  for (const [from, to] of [['/admin', '/admin/signin'], ['/app/#admin', '/admin/signin'], ['/app/', '/signin'], ['/admin/signin/', '/admin/signin/']]) {
    const t = await page(from); assert.equal(await t.js('location.pathname'), to, from + ' without a sign-in'); t.close();
  }
  store.close(); adm.close();
  ok('pages: each page signs in only its own people; sign-out and expired sign-ins go to the right page');

  // ---- A four-day shift in the real app, on copies of both stores ----
  for (const [user, sid] of [['anish_t', 'store_anish'], ['amigo_t', 'store_amigo']]) {
    const t = await b.tab('about:blank');
    // The page's clock: localStorage.__days moves it back
    await t.send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => { const R = Date, off = () => { try { return Number(localStorage.getItem('__days') || 0) * 864e5; } catch { return 0; } };
      window.Date = class extends R { constructor(...a) { if (a.length) super(...a); else super(R.now() - off()); } static now() { return R.now() - off(); } }; })()` });
    await t.send('Emulation.setTimezoneOverride', { timezoneId: 'America/New_York' });
    await t.send('Page.navigate', { url: srv.base + '/signin' });
    assert.ok(await t.signin(user), user + ' signed in');
    const save = () => t.js(`(() => { document.getElementById('inputNewReportEmail').value = 'd' + Math.random().toString(36).slice(2, 8) + '@iso.test'; document.getElementById('btnAddReportEmail').click(); })()`);
    const boxes = await t.js(`(() => { const s = window.getState(); s.shiftHistory = []; s.dayReportCorrections = []; s.dayReportCorrection = null; s.soldOutThisShift = [];
      s.shiftStatus = 'SHIFT_ENDED'; localStorage.setItem('__days', '3'); s.shiftStartedAt = new Date(Date.now() - 36e5).toISOString(); s.shiftEndedAt = new Date().toISOString(); s.scanDays = null;
      // Two known books in boxes 1 and 2, so the check does not depend on what the store copy holds
      s.slots.slice(0, 2).forEach((x, i) => Object.assign(x, { status: 'ACTIVE', isEmpty: false, isSoldOut: false, carriedOverSoldOut: false, needsActivation: false, packNumber: ['21000' + (i + 5) + '${user === 'anish_t' ? '' : '0'}'][0], gameName: 'Test game', barcodePrefix: '${user === 'anish_t' ? '1703' : '1410'}', price: [5, 10][i], packSize: 60, jurisdiction: s.lotteryJurisdiction, isCountdown: false, startTicket: 5, currentTicket: 5, ticketsSold: 0, scannedInEndShift: false, packCumulativeSold: 5, packCumulativeSoldBase: 5 }));
      window.executeStartNewShift('Test', 0, true, true);
      return s.slots.filter(x => x.status === 'ACTIVE' && x.packNumber && !x.isCountdown && Number(x.currentTicket) + 12 < Number(x.packSize)).slice(0, 2).map(x => x.boxNumber); })()`);
    assert.equal(boxes.length, 2, sid + ': two boxes with tickets left');
    const sell = (box, more) => t.js(`(() => { const x = window.getState().slots.find(y => y.boxNumber === ${box}); x.currentTicket = Number(x.currentTicket) + ${more}; x.ticketsSold = (x.ticketsSold || 0) + ${more}; x.scannedInEndShift = true; })()`);
    await t.js(`localStorage.setItem('__days', '2')`); await sell(boxes[0], 3); await save(); await sleep(400);
    await t.js(`localStorage.setItem('__days', '0')`); await sell(boxes[0], 2); await sell(boxes[1], 4); await save(); await sleep(400);
    srv.mails.length = 0; // the server makes the shift email when End Shift reaches it
    const got = await t.js(`(async () => { const s = window.getState(); s.shiftStatus = 'SHIFT_ENDED'; s.shiftEndedAt = new Date().toISOString(); window.renderShiftClosedReportPreview();
      document.getElementById('inputNewReportEmail').value = 'end@iso.test'; document.getElementById('btnAddReportEmail').click(); // saves the closed shift to the server
      const sum = window.getShiftSalesTotals(), price = s.slots.filter(x => ${JSON.stringify(boxes)}.includes(x.boxNumber)).map(x => Number(x.price));
      const read = (id) => [...document.querySelectorAll('#' + id + ' .rep-totals-line')].map(l => l.querySelector('.rep-totals-val').textContent.replace(/\\s+/g, ' ').trim());
      return { total: [sum.totalSold, sum.totalRevenue], price, lines: read('repDocByDay'), labels: [...document.querySelectorAll('#repDocByDay .rep-totals-lbl')].map(l => l.textContent), times: document.getElementById('repDocShiftTimes').textContent, hidden: document.getElementById('repDocByDay').hidden }; })()`);
    const [p1, p2] = got.price, money = (v) => '$' + v.toLocaleString('en-US', { minimumFractionDigits: 2 });
    const want = ['0 tickets · $0.00', `3 tickets · ${money(3 * p1)}`, '0 tickets · $0.00', `6 tickets · ${money(2 * p1 + 4 * p2)}`];
    assert.deepEqual(got.lines, want, sid + ' Get Report');
    assert.deepEqual(got.total, [9, 5 * p1 + 4 * p2], sid + ' dates add up to the total');
    assert.match(got.times, /^Opened: \w{3} \d+, .* · Closed: \w{3} \d+, /);
    if (SHOTS) { await t.js(`document.getElementById('shiftClosedReportSection').style.display = 'block'; document.getElementById('repDocByDay').scrollIntoView({ block: 'center' })`); await sleep(400); await t.shot(`${SHOTS}/dates-${sid}.png`); }
    for (let i = 0; i < 60 && !srv.mails.some(m => /^Shift Report/.test(m.subject)); i++) await sleep(250);
    const mail = srv.mails.find(m => /^Shift Report/.test(m.subject));
    assert.ok(mail, sid + ': shift email');
    const html = mail.htmlContent.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ');
    assert.match(html, /Sales by scan date/);
    got.labels.forEach((l, i) => { const [tix, amt] = want[i].split(' · '); assert.ok(html.includes(`${l} ${tix} ${amt.replace(/,/g, '')}`), `${sid} email line ${l}`); });
    if (SHOTS) fs.writeFileSync(`${SHOTS}/mail-${sid}.html`, mail.htmlContent);
    // The saved report after the next shift starts
    const saved = await t.js(`(async () => { window.executeStartNewShift('Test', 0, true, true); await new Promise(r => setTimeout(r, 500)); const s = window.getState(), h = s.shiftHistory[0], x = document.createElement('button');
      x.className = 'btn-daily-shift-view'; x.dataset.shiftId = h.id; document.getElementById('dailyShiftsTableBody').appendChild(x); x.click(); await new Promise(r => setTimeout(r, 400));
      const lines = [...document.querySelectorAll('#modalRepDocByDay .rep-totals-val')].map(l => l.textContent.replace(/\\s+/g, ' ').trim());
      document.querySelectorAll('dialog[open]').forEach(d => d.close());
      return { lines, next: Object.keys(s.scanDays.books).length, start: s.scanDays.shiftStart === s.shiftStartedAt }; })()`);
    assert.deepEqual(saved, { lines: want, next: 0, start: true }, sid + ' saved report');
    assert.deepEqual(t.errors, [], sid + ': no page errors');
    t.close();
    ok(`${sid}: a shift over 4 dates shows each date on Get Report, in the email and on the saved report`);
  }
} finally { await srv.stop(); }
console.log(`ALL ${n} SHIFT DATE AND ADMIN SIGN-IN TESTS PASSED (GA and SC).`);
process.exit(0);
