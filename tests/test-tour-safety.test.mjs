// ============================================================================
// THE TOUR NEVER SAVES OR COUNTS DEMO CONTENT (OWNER RULE 47), GA (Amigo copy), SC (Anish copy) and OH
// The 8 steps, the Tour button, saved data byte-identical (full, skipped, refreshed), a real scan in the middle, End Shift.
// Own server on a free port, temp DATA_DIR in C:/Projects/lotto-work/tmp, no database, no real email.
// ============================================================================
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { SAMPLE_GAMES } from '../src/data.js';
import { OHIO_GAMES } from '../src/ohio.js';
import { SCEL_GAMES, computeScCheckDigit } from '../src/scel.js';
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
  const dir = fs.mkdtempSync(path.join(WORK, 'toursafe-data-'));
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
  const srv = spawn(process.execPath, ['server.js'], { cwd: ROOT, stdio: ['ignore', fs.openSync(`${dir}/server.log`, 'w'), fs.openSync(`${dir}/server.err`, 'w')], env: { ...process.env, NO_SERVER_LISTEN: 'false', PORT: String(port), DATA_DIR: dir, IS_TEST_BACKEND: 'true', ALLOW_JSON_ONLY_STORAGE: 'true', DB_HOST: '127.0.0.1', DB_PORT: '59999', MYSQL_URL: 'mysql://nobody:nobody@127.0.0.1:59999/jackpotlo_test', DATABASE_URL: 'mysql://nobody:nobody@127.0.0.1:59999/jackpotlo_test', DB_NAME: 'jackpotlo_test', TOUR_ENABLED: 'true', BREVO_API_URL: `http://127.0.0.1:${mp}/v3/smtp/email`, BREVO_API_KEY: 'mock-key', MAIL_FROM_EMAIL: 'shop@iso.test', OWNER_REPORT_COPY_EMAIL: '', NODE_ENV: 'test' } });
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
  const prof = fs.mkdtempSync(path.join(WORK, 'toursafe-chrome-')); const cp = await freePort();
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

const STEPS = [
  ['Dispenser boxes', 'Each box here is one slot in your ticket dispenser. The big number is the box number. The blue number shows the tickets sold this shift.', ['#dispenserRackContainer']],
  ['Update Inventory', 'Scan a new book here when it arrives at the store. It stays in your inventory until you put it in a box.', ['#btnUpdateInventoryCard']],
  ['Load a new pack', 'To start selling a book, scan any ticket from it or tap here, then choose its box.', ['#cardLoadNewPack']],
  ['Message box', 'Every scan shows its result here. If something is wrong, read this message. It stays until the next scan.', ['#lastScanReadoutContainer']],
  ['End Shift', 'At the end of the shift, press End Shift. Then scan the top ticket of every box.', ['#mainShiftActionBtn']],
  ['Box list', 'Green boxes are scanned. Orange boxes are still left. The app also tells you the next box to scan.', ['#cardAllBoxesMap']],
  ['Get Report', 'When every box is scanned, press Get Report. You see the sales, cashes and drop for the shift.', ['#mainShiftActionBtn', '.lt-tour-report']],
  ['Reports', 'All your past shift and day reports are here. They are also sent to your email.', ['#navHistory']]
];
const DEMO = {
  GA: { game: 'CROSS WORD', prices: ['$1', '$2', '$3', '$5', '$10', '$20'] },
  SC: { game: 'Treasure Hunt', prices: ['$1', '$2', '$3', '$5', '$10', '$20'] },
  OH: { game: 'Pink Diamond', prices: ['$1', '$2', '$2', '$5', '$10', '$20'] }
};
const GAMES = {
  GA: SAMPLE_GAMES.map(g => [g.name, g.price]), SC: SCEL_GAMES.map(g => [g.name, g.price]), OH: OHIO_GAMES.map(g => [g.name, g.price])
};
// Box 9 holds a real book that starts the shift at ticket 5; the real scan in the middle of the tour is ticket 10
const book = (jurisdiction, x) => ({ status: 'ACTIVE', startTicket: 5, currentTicket: 5, ticketsSold: 0, scannedInEndShift: false, jurisdiction, ...x });
const STORE = {
  GA: { user: 'amigo_t', id: 'store_amigo', book: book('GA', { gameId: 'g106', barcodePrefix: '1883', gameName: 'JACKPOTS', price: 2, packSize: 150, packNumber: '0200022', basePackNumber: '0200022' }), code: '1883-0200022-010' },
  SC: { user: 'anish_t', id: 'store_anish', book: book('SC', { gameId: 'sc1703', barcodePrefix: '1703', gameName: 'MIGHTY JUMBO BUCKS', price: 10, packSize: 30, packNumber: '210005', basePackNumber: '210005' }), code: `1703-210005-${computeScCheckDigit('210005')}-010` },
  OH: { user: 'ohio_t', id: 'store_ohio_one', book: book('OH', { gameId: 'oh1072', barcodePrefix: '1072', gameName: 'Set For Life', price: 10, packSize: 50, packNumber: '0118392', basePackNumber: '0118392', isCountdown: false }), code: '1072-0118392-010-6' }
};
const pos = { store_amigo: real('store_amigo'), store_anish: real('store_anish') };
const empty = (n) => ({ boxNumber: n, slotNumber: n, status: 'EMPTY' });
pos.store_ohio_one = { ...JSON.parse(JSON.stringify(pos.store_amigo)), storeId: 'store_ohio_one', storeName: 'OHIO ONE', lotteryJurisdiction: 'OH', inStockInventory: [], shiftHistory: [], soldOutThisShift: [], recentScans: [], slots: pos.store_amigo.slots.map(s => empty(s.boxNumber)) };
for (const s of Object.values(STORE)) {
  const p = pos[s.id];
  p.shiftStatus = 'IN_PROGRESS';
  const at = p.slots.findIndex(x => Number(x?.boxNumber) === 9);
  p.slots[at] = { ...empty(9), ...s.book };
}
const srv = await boot({
  stores: [
    storeRec('store_amigo', 'AMIGO FOOD MART', 'amigo_t', 'GA-89412', 'GA', 'GA'), storeRec('store_anish', 'ANISH STORE', 'anish_t', 'GA-88510', 'SC', 'SC'),
    storeRec('store_ohio_one', 'OHIO ONE', 'ohio_t', 'OH-1', 'OH', 'OH'), storeRec('store_ohio_new', 'OHIO NEW', 'ohionew_t', 'OH-2', 'OH', 'OH')
  ],
  pos,
  patch: (adm) => {
    // The Tour button is for everyone: the SC tour is done by a cashier
    Object.assign(adm.storeUsers.find(u => u.username === 'anish_t'), { role: 'CASHIER', isStoreOwner: false });
    adm.storeUsers.find(u => u.username === 'ohionew_t').tourSeen = false;
  }
});

let passed = 0;
const ok = (m) => { passed += 1; console.log('PASS: ' + m); };
const isOpen = (t) => t.js(`Boolean(document.querySelector('.lt-tour-root'))`);
const button = (t) => t.js(`document.getElementById('tourStartBtn').click(); 0`);
const next = (t) => t.js(`document.querySelector('.lt-tour-btn-next').click(); 0`);
const storage = (t) => t.js(`JSON.stringify([Object.entries(localStorage).sort(), Object.entries(sessionStorage).sort(), document.cookie])`);
const files = () => Object.fromEntries(fs.readdirSync(srv.dir).filter(f => f.endsWith('.json')).sort().map(f => [f, fs.readFileSync(path.join(srv.dir, f), 'utf8')]));
const mine = (all, id) => Object.fromEntries(Object.entries(all).filter(([f]) => !f.startsWith('pos_state_') || f.includes(id)));
// The whole real page except the tour's own layer
const screen = (t) => t.js(`(() => { const c = document.querySelector('.pos-app-layout').cloneNode(true); return c.outerHTML; })()`);
const quiet = async (t, id) => { let a = ''; for (let i = 0; i < 40; i++) { const b = (await storage(t)) + JSON.stringify(mine(files(), id)); if (b === a) return; a = b; await sleep(700); } };
const shot = async (t, id) => ({ storage: await storage(t), files: mine(files(), id), screen: await screen(t), mails: srv.mails.length });
const same = (a, b, note) => {
  assert.equal(b.storage, a.storage, note + ': browser storage is byte-identical');
  for (const f of new Set([...Object.keys(a.files), ...Object.keys(b.files)])) assert.equal(b.files[f], a.files[f], `${note}: server file ${f} is byte-identical`);
  assert.equal(b.mails, a.mails, note + ': no email');
  assert.equal(b.screen, a.screen, note + ': the real screen is exactly as before');
};
const startTour = async (t, note) => { await button(t); assert.ok(await t.until(`document.querySelector('.lt-tour-root:not(.is-loading)')`, 6000), note + ': the Tour button starts the tour'); await sleep(250); };

async function checkSteps(t, jur) {
  for (const [i, [title, body, selectors]] of STEPS.entries()) {
    await sleep(320);
    const s = JSON.parse(await t.js(`(() => {
      const q = (x) => document.querySelector(x); const doc = q('.lt-tour-demo-frame').contentDocument;
      const box = (r) => ({ l: r.left, t: r.top, r: r.right, b: r.bottom });
      const els = ${JSON.stringify(selectors)}.map((x) => box(doc.querySelector(x).getBoundingClientRect()));
      return JSON.stringify({ k: q('.lt-tour-kicker').textContent, title: q('.lt-tour-title').textContent, body: q('.lt-tour-body').textContent,
        next: q('.lt-tour-btn-next').textContent, back: q('.lt-tour-btn-back').disabled, skip: q('.lt-tour-btn-skip').textContent,
        el: { l: Math.min(...els.map((e) => e.l)), t: Math.min(...els.map((e) => e.t)), r: Math.max(...els.map((e) => e.r)), b: Math.max(...els.map((e) => e.b)) },
        spot: box(q('.lt-tour-spotlight').getBoundingClientRect()), card: box(q('.lt-tour-card').getBoundingClientRect()), w: innerWidth, h: innerHeight,
        name: doc.querySelector(${JSON.stringify(selectors[0])}).innerText.replace(/\\s+/g, ' ').trim(), tags: doc.querySelectorAll('.lt-tour-demo-tag').length,
        prices: [...doc.querySelectorAll('.box-card .price-tag')].map((e) => e.textContent), game: doc.querySelector('#scanActionTitle').textContent,
        green: doc.querySelectorAll('.scanned-slot').length, orange: doc.querySelectorAll('.pending-scan-slot').length,
        report: doc.querySelector('.lt-tour-report')?.innerText.replace(/\\s+/g, ' ') || '', scripts: doc.querySelectorAll('script').length }); })()`));
    const n = `${jur} step ${i + 1}`;
    assert.deepEqual([s.k, s.title, s.body, s.skip], [`Step ${i + 1} of 8`, title, body, 'Skip tour'], n);
    assert.deepEqual([s.next, s.back], [i === 7 ? 'Done' : 'Next', i === 0], n + ': buttons');
    for (const k of ['l', 't', 'r', 'b']) assert.ok(Math.abs(s.spot[k] - s.el[k]) <= 10, `${n}: the highlight is on its element (${JSON.stringify([s.spot, s.el])})`);
    assert.ok(s.card.l >= 0 && s.card.t >= 0 && s.card.r <= s.w && s.card.b <= s.h, n + ': the card is on the screen');
    assert.ok(s.card.r <= s.el.l || s.card.l >= s.el.r || s.card.b <= s.el.t || s.card.t >= s.el.b, n + ': the card does not cover the highlight');
    if ([1, 2, 4, 6, 7].includes(i)) assert.ok(s.name.includes(title), `${n}: the title is the name of the highlighted thing (${s.name})`);
    assert.ok(s.tags >= 4 && s.scripts === 0, n + ': demo content has the Demo label and no scripts');
    assert.deepEqual(s.prices, DEMO[jur].prices, n + ': demo prices of its own state');
    if (i < 5) assert.equal(s.game, DEMO[jur].game, n + ': demo game of its own state');
    if (i === 5) assert.deepEqual([s.green, s.orange], [4, 2], n + ': some boxes green, some orange');
    if (i === 6) assert.match(s.report, /Shift Report.*Demo.*Cashes \$60\.00.*Total Sales \$\d+\.00.*Total Cashes \$95\.00.*Total Drop \$\d+\.00/, n + ': demo report with sales, cashes and drop');
    if (i === 1) { await t.js(`document.querySelector('.lt-tour-btn-back').click(); 0`); await sleep(150); assert.equal(await t.js(`document.querySelector('.lt-tour-kicker').textContent`), 'Step 1 of 8', n + ': Back'); await next(t); await sleep(150); }
    await next(t);
  }
  await sleep(200);
  assert.equal(await isOpen(t), false, jur + ': Done closes the tour');
}

async function store(jur) {
  const { id, code } = STORE[jur];
  const t = tabs[jur];
  assert.equal(await isOpen(t), false, jur + ': no automatic tour for an existing store');
  await t.js(`document.getElementById('sidebarCollapseBtn').click(); 0`); // the menu closes itself after a while: closed from the start
  await sleep(300);
  if (!(await t.js(`document.querySelector('.pos-sidebar').classList.contains('collapsed')`))) await t.js(`document.getElementById('sidebarCollapseBtn').click(); 0`);
  await quiet(t, id);

  // a + b: full tour
  let before = await shot(t, id);
  await startTour(t, jur);
  await checkSteps(t, jur);
  same(before, await shot(t, id), jur + ' full tour');
  ok(`${jur}: 8 steps (title, text, highlight, card, Back/Next/Done), demo of its own state, nothing saved, screen as before`);

  // b: Skip, x and Esc in the middle, also from the Reports screen
  await t.js(`document.getElementById('navHistory').click(); 0`); await sleep(900); await quiet(t, id);
  for (const [how, act] of [['Skip tour', () => t.js(`document.querySelector('.lt-tour-btn-skip').click(); 0`)], ['x', () => t.js(`document.querySelector('.lt-tour-close').click(); 0`)], ['Esc', () => t.key('Escape')]]) {
    before = await shot(t, id);
    await startTour(t, jur); await next(t); await sleep(120); await next(t); await sleep(120);
    await act(); await sleep(300);
    assert.equal(await isOpen(t), false, `${jur}: ${how} closes the tour`);
    same(before, await shot(t, id), `${jur} tour closed with ${how}`);
  }
  assert.ok(await t.js(`document.getElementById('viewSellCounter').classList.contains('hidden-view')`), jur + ': still on the Reports screen');
  await t.js(`document.getElementById('navSellCounter').click(); 0`); await sleep(500);
  ok(`${jur}: Skip tour, x and Esc close the tour, nothing saved, still on the same screen`);

  // b: refresh in the middle, compared with a normal refresh without a tour
  const reload = async () => { await t.send('Page.reload'); await sleep(600); assert.ok(await t.until(`typeof window.processScannedBarcode === 'function' && window.getState?.()?.storeId`, 20000)); await sleep(1500); await quiet(t, id); };
  await reload(); before = await shot(t, id);
  await startTour(t, jur); await next(t); await sleep(150);
  await reload();
  assert.equal(await isOpen(t), false, jur + ': no tour after a refresh');
  const after = await shot(t, id);
  // Times that every refresh writes, with or without a tour
  const flat = (x) => x.replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, 'T').replace(/\b1[789]\d{11}\b/g, 'T').replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, 'ID');
  assert.equal(flat(after.storage), flat(before.storage), jur + ' refresh: browser storage as after a normal refresh');
  for (const f of Object.keys(before.files)) assert.equal(flat(after.files[f] || ''), flat(before.files[f]), `${jur} refresh: server file ${f}`);
  ok(`${jur}: a refresh in the middle closes the tour and saves nothing`);

  // c: a real scan (scanner keys) in the middle of the tour gives exactly the same as the same scan without a tour.
  // In an open shift the app answers "Shift is still active"; the ticket is counted at End Shift.
  // Every processed scan writes its result into lastScanData: count those writes
  const count = () => t.js(`(() => { const s = window.getState(); let v = s.lastScanData; window.__scans = 0; Object.defineProperty(s, 'lastScanData', { configurable: true, enumerable: true, get: () => v, set: (x) => { v = x; window.__scans += 1; } }); return 0; })()`);
  const type = async (ticket) => {
    for (const c of ticket) { const k = c === '-' ? { code: 'Minus', windowsVirtualKeyCode: 189 } : { code: 'Digit' + c, windowsVirtualKeyCode: c.charCodeAt(0) }; await t.key(c, { text: c, unmodifiedText: c, ...k }); await sleep(12); }
    await t.key('Enter', { code: 'Enter', text: '\r', windowsVirtualKeyCode: 13 });
    await t.until('window.__scans > 0', 10000); await sleep(1500); // a busy computer answers later; then time to see a second count
  };
  const result = async () => JSON.parse(await t.js(`(() => { const s = window.getState(); const b = s.slots.find((x) => x.boxNumber === 9); return JSON.stringify({ box: [b.currentTicket, b.ticketsSold], scans: window.__scans, sales: (s.recentScans || []).length, action: s.lastScanData?.action,
    message: document.getElementById('lastScanReadoutContainer').innerText.replace(/\\s+/g, ' ').replace(/\\d+:\\d+ [AP]M/, 'TIME'), windows: [...document.querySelectorAll('dialog[open]')].map((d) => d.id), field: document.getElementById('barcodeInput').value }); })()`));
  await count(); await type(code.replace(/-010(?=-|$)/, '-008'));
  const without = await result();
  assert.equal(without.scans, 1, jur + ': the scan without a tour is processed once');
  await sleep(1500);
  await startTour(t, jur); await next(t); await sleep(200);
  await t.js(`document.querySelector('.lt-tour-btn-next').focus(); 0`);
  await count(); await type(code);
  assert.equal(await isOpen(t), false, jur + ': a real scan closes the tour');
  assert.deepEqual(await result(), without, jur + ': the scan in the tour gives the same result, once');
  assert.match(without.message, /Box #9/, jur + ': the message box shows the real scan');
  ok(`${jur}: a real scan in the middle closes the tour and is processed once, same as without a tour`);

  // e: End Shift in progress
  await t.js(`document.getElementById('mainShiftActionBtn').click(); 0`);
  assert.ok(await t.until(`window.getState().shiftStatus === 'SCANNING_END_SHIFT'`, 6000), jur + ': End Shift starts');
  await sleep(1200); await quiet(t, id);
  before = await shot(t, id);
  await button(t); await sleep(300);
  assert.equal(await isOpen(t), false, jur + ': no tour while an End Shift is in progress');
  assert.equal(await t.js(`document.querySelector('.lt-tour-note')?.textContent`), 'The tour is available when no End Shift is in progress.');
  same(before, await shot(t, id), jur + ' button during End Shift');
  ok(`${jur}: during an End Shift the button only shows the message`);

  // The same ticket at End Shift is counted once
  await t.js(`window.processScannedBarcode('${code}'); 0`); await sleep(1500); await quiet(t, id);
  assert.deepEqual((await result()).box, [10, 5], jur + ': 5 tickets sold');
  const disk = srv.disk(id).slots.find(x => x.boxNumber === 9);
  assert.deepEqual([disk.currentTicket, disk.ticketsSold], [10, 5], jur + ': saved once');
  assert.equal(await t.js(`window.getShiftSalesTotals().totalSold`), 5, jur + ': only the real tickets are in the shift total');
  ok(`${jur}: the real ticket is counted once at End Shift, nothing of the demo is counted`);
  assert.deepEqual(t.errors, [], jur + ': no page errors');
}

// d: a new owner (Ohio; GA and SC are in test-guided-tour) gets the tour once by itself
async function newOwner() {
  const t = await (await srv.browser()).tab(srv.base + '/signin');
  assert.ok(await t.signin('ohionew_t'));
  assert.ok(await t.until(`document.querySelector('.lt-tour-root:not(.is-loading)')`, 9000), 'The new owner sees the tour by itself');
  await checkSteps(t, 'OH');
  await sleep(800);
  assert.equal(JSON.parse(files()['admin_state.json']).storeUsers.find(u => u.username === 'ohionew_t').tourSeen, true);
  await t.send('Page.reload'); await sleep(600);
  assert.ok(await t.until(`typeof window.processScannedBarcode === 'function' && window.getState?.()?.storeId`, 20000)); await sleep(2500);
  assert.equal(await isOpen(t), false, 'Never again by itself');
  await startTour(t, 'OH new owner'); await t.key('Escape'); await sleep(200);
  assert.equal(await isOpen(t), false);
  assert.deepEqual(t.errors, [], 'new owner: no page errors');
  ok('OH: a new owner gets the tour once by itself, then only with the Tour button');
}

let bad = 0;
const run = async (name, fn) => { try { await fn(); } catch (e) { bad += 1; console.log(`FAIL ${name}: ${String(e?.message || e).slice(0, 900)}`); } };
for (const [jur, d] of Object.entries(DEMO)) assert.ok(GAMES[jur].some(([name]) => name === d.game), `${d.game} is a real ${jur} game`);
// Every sign-in is finished before the server files are compared
await run('new owner', newOwner);
const tabs = {};
await Promise.all(Object.entries(STORE).map(async ([jur, { user }]) => { const t = await (await srv.browser()).tab(srv.base + '/signin'); assert.ok(await t.signin(user), user + ' signs in'); tabs[jur] = t; }));
await sleep(1500);
await Promise.all(['GA', 'SC', 'OH'].map(jur => run(jur, () => store(jur))));
await srv.stop();
if (bad) { console.log(bad + ' TOUR SAFETY TEST(S) FAILED'); process.exit(1); }
console.log(`ALL ${passed} TOUR SAFETY TESTS PASSED (GA, SC and OH).`);
process.exit(0);
