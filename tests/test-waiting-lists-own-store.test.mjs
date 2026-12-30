// ============================================================================
// WAITING ITEMS AND REQUESTS WITHOUT A STORE OR WITH TWO STORES (OWNER RULES 35, 36) - GA (Amigo copy) and SC (Anish copy)
// A browser that already has mixed waiting lists sends only the items of the store signed in on the tab.
// Everything else stays on the device and is written in the audit trail. The server never guesses Amigo.
// Own server on a free port, temp DATA_DIR in C:/Projects/lotto-work/tmp, no database, no real email.
// ============================================================================
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
const ROOT = process.env.WAITLIST_ROOT || path.resolve(import.meta.dirname, '..');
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
  const dir = fs.mkdtempSync(path.join(WORK, 'waitlist-data-'));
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
  const prof = fs.mkdtempSync(path.join(WORK, 'waitlist-chrome-')); const cp = await freePort();
  const ch = spawn(CHROME, [`--remote-debugging-port=${cp}`, `--user-data-dir=${prof}`, '--headless=new', '--disable-gpu', '--no-first-run', '--window-size=1366,768', 'about:blank'], { stdio: 'ignore' });
  kids.push(ch);
  for (let i = 0; i < 80; i++) { try { await (await fetch(`http://127.0.0.1:${cp}/json`)).json(); break; } catch { await sleep(150); } }
  return {
    async tab(url, { slowLoad = 0 } = {}) {
      const t = await (await fetch(`http://127.0.0.1:${cp}/json/new?about:blank`, { method: 'PUT' })).json();
      const ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise(r => { ws.onopen = r; });
      let id = 1; const wait = new Map(); const errors = []; const requests = [];
      const send = (method, params = {}) => new Promise(r => { const n = id++; wait.set(n, r); ws.send(JSON.stringify({ id: n, method, params })); });
      ws.onmessage = async e => {
        const d = JSON.parse(e.data);
        if (d.id && wait.has(d.id)) { wait.get(d.id)(d.result ?? { error: d.error }); wait.delete(d.id); }
        if (d.method === 'Runtime.exceptionThrown') errors.push(String(d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text).slice(0, 200));
        if (d.method === 'Page.javascriptDialogOpening') send('Page.handleJavaScriptDialog', { accept: true });
        if (d.method === 'Fetch.requestPaused') {
          const { requestId, responseStatusCode, request, responseHeaders } = d.params;
          if (responseStatusCode === undefined) { send('Fetch.continueRequest', { requestId }); return; }
          requests.push({ method: request.method, url: request.url, headers: request.headers, body: request.postData || '' });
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
        js, send, errors, requests, key,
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

const start = () => {
  const pos = { store_amigo: real('store_amigo'), store_anish: real('store_anish') };
  for (const p of Object.values(pos)) p.shiftStatus = 'IN_PROGRESS';
  const sc = { status: 'ACTIVE', gameId: 'sc1703', barcodePrefix: '1703', gameName: 'MAGNIFICENT JUMBO BUCKS', price: 10, packSize: 30, packNumber: '210005', basePackNumber: '210005', jurisdiction: 'SC', startTicket: 5, currentTicket: 5, ticketsSold: 0 };
  if (!pos.store_anish.slots.some((x) => x?.status === 'ACTIVE' && x.packNumber === '210005')) Object.assign(pos.store_anish.slots.find((x) => x?.status === 'EMPTY'), sc);
  return pos;
};
const STORE = { amigo_t: 'store_amigo', anish_t: 'store_anish' };
const fileOf = (srv, id) => { try { return fs.readFileSync(`${srv.dir}/pos_state_${id}.json`, 'utf8'); } catch { return ''; } };
const until = async (fn, ms = 12000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await sleep(200); } return false; };
const storage = async (t) => JSON.parse(await t.js(`JSON.stringify(Object.fromEntries(Object.keys(localStorage).filter((k) => /^lotto_(pending|failed|held)/.test(k)).map((k) => [k, localStorage.getItem(k)])))`));
const sentTags = (t) => t.requests.filter((r) => r.method === 'POST' && /log-scan|inventory\/|save-(day|shift)-report/.test(r.url)).map((r) => ({ tag: (r.body.match(/TAG-[\w-]+/) || [''])[0], store: r.headers['x-store-id'] || r.headers['X-Store-Id'] })).filter((x) => x.tag);
const goOnline = async (t) => { await t.js(`window.dispatchEvent(new Event('online'))`); await sleep(3000); };
let n = 0;
const ok = (m) => { n += 1; console.log('  ok ' + m); };

// Store routes that need a signed-in store or the admin, read from the server itself
const serverText = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
const storeRoutes = [...serverText.matchAll(/app\.(get|post)\((\[[^\]]+\]|'[^']+'),\s*requireStoreActive/g)].map((m) => [m[1].toUpperCase(), m[2].match(/'([^']+)'/)[1].replace(/:\w+/g, '1')]);
const isStoreRoute = (u) => storeRoutes.some(([, r]) => new RegExp('^' + r.replace(/\/1(?=\/|$)/g, '/[^/]+') + '$').test(u));

async function mixedLists(user) {
  const mine = STORE[user]; const otherUser = user === 'amigo_t' ? 'anish_t' : 'amigo_t'; const other = STORE[otherUser];
  const pos = start(); const srv = await boot({ pos });
  try {
    const pk = (id) => pos[id].slots.filter((s) => s?.status === 'ACTIVE' && s.packNumber);
    const others = pk(other).filter((s) => !JSON.stringify(pos[mine]).includes(`"${s.packNumber}"`));
    const [own1] = pk(mine); const [oth1] = others;
    assert.ok(own1 && oth1, 'both copies have active books');
    const scan = (tag, slot, storeId, extra = {}) => ({ kind: 'scan', storeId, queueId: 'q_' + tag, payload: { barcode: `${slot.barcodePrefix || slot.gameId}-${slot.packNumber}-001`, boxNumber: slot.boxNumber, gameName: slot.gameName, packNumber: slot.packNumber, ticketNumber: 1, price: slot.price, cashier: 'TAG-' + tag, shiftNumber: 1, storeId, sourceRefId: 'ref_' + tag, ...extra } });
    const noName = (x) => { const y = JSON.parse(JSON.stringify(x)); delete y.storeId; delete y.payload.storeId; return y; };
    const report = (tag, storeId, slot) => ({ kind: 'report', type: 'shift', storeId, queueId: 'q_' + tag, payload: { clientReportId: 'rep_' + tag, cashier: 'TAG-' + tag, shiftNumber: 1, storeId, slotsSnapshot: [{ boxNumber: 1, packNumber: slot.packNumber }] } });
    const lists = {
      lotto_pending_scans_v1: [noName(scan('v1-noname', own1)), scan('v1-own', own1, mine), scan('v1-other', oth1, other)],
      lotto_pending_reports_v1: [noName(report('v1-rep-noname', mine, own1))],
      ['lotto_pending_scans_v2_' + mine]: [scan('v2-own', own1, mine), scan('v2-other-item', oth1, other), { ...scan('v2-other-payload', oth1, other), storeId: mine }, scan('v2-other-book', oth1, mine)],
      ['lotto_pending_inventory_v2_' + mine]: [
        { ...scan('inv-own', own1, mine), kind: 'inventory', opType: 'pending_ticket' },
        { kind: 'inventory', opType: 'configure_ticket', storeId: mine, queueId: 'q_inv-other', payload: { storeId: mine, barcode: `${oth1.barcodePrefix || oth1.gameId}-${oth1.packNumber}`, gameName: oth1.gameName, ticketPrice: oth1.price, cashier: 'TAG-inv-other' } }],
      ['lotto_pending_reports_v2_' + mine]: [report('rep-own', mine, own1), report('rep-other', other, oth1), report('rep-other-books', mine, oth1)],
      ['lotto_failed_sync_items_v2_' + mine]: [
        { ...scan('fail-own', own1, mine), code: 'HTTP_422' },
        { ...scan('fail-other', oth1, mine), httpStatus: 403, code: 'STORE_ACCESS_DENIED', error: `Access Denied: Store session for "${other}" cannot access "${mine}".` }]
    };
    if (mine === 'store_amigo') { const m = noName(scan('mig-noname', own1)); lists['lotto_pending_scans_v2_' + mine].push({ ...m, storeId: mine, queueId: 'mig_1_abc' }); }
    const tags = [...new Set(JSON.stringify(lists).match(/TAG-[\w-]+/g))];
    const mineTags = ['TAG-v1-own', 'TAG-v2-own', 'TAG-inv-own', 'TAG-rep-own', 'TAG-fail-own'];
    const b = await srv.browser();
    const t0 = await b.tab(srv.base + '/signin'); assert.ok(await t0.signin(otherUser)); // the other store used this computer before
    await t0.js(`window.signOutUser()`); await sleep(1000);
    await t0.js(`(() => { const l = ${JSON.stringify(lists)}; for (const k in l) localStorage.setItem(k, JSON.stringify(l[k])); })()`);
    const otherBefore = fileOf(srv, other);
    const t = await b.tab(srv.base + '/signin'); assert.ok(await t.signin(user));
    await goOnline(t);
    await t.js('window.retryFailedSyncItems()'); await sleep(1500); await goOnline(t);
    const sent = sentTags(t);
    assert.deepEqual([...new Set(sent.map((x) => x.tag))].filter((x) => !mineTags.includes(x)), [], user + ': nothing of another store or without a store name is sent');
    assert.deepEqual(mineTags.filter((x) => !sent.some((s) => s.tag === x)), [], user + ': the store\'s own items are sent as before');
    assert.ok(sent.every((x) => x.store === mine), user + ': sent to its own store');
    const kept = JSON.stringify(await storage(t));
    assert.deepEqual(tags.filter((x) => !mineTags.includes(x) && !kept.includes(x)), [], user + ': every item that is not sent is still on the device');
    const audit = async () => JSON.parse(await t.js(`JSON.stringify((window.getState().auditTrail || []).filter((a) => a.action === 'WAITING_ITEMS_NOT_SENT'))`));
    const a1 = await audit();
    assert.ok(a1.length > 0, user + ': written in the audit trail');
    assert.deepEqual(tags.filter((x) => !mineTags.includes(x) && !JSON.stringify(a1).includes(x.slice(4))), [], user + ': every kept item is in the audit trail');
    assert.deepEqual(mineTags.filter((x) => new RegExp(x.slice(4) + '"').test(JSON.stringify(a1))), [], user + ': the store\'s own items are not in it');
    await t.js(`document.querySelectorAll('dialog[open]').forEach((d) => d.close()); document.getElementById('protoTrySaleBtn').click()`);
    assert.ok(await until(() => fileOf(srv, mine).includes('WAITING_ITEMS_NOT_SENT')), user + ': the audit trail is saved with the next normal save');
    await goOnline(t);
    assert.equal((await audit()).length, a1.length, user + ': written once, not again and again');
    assert.equal(fileOf(srv, other), otherBefore, user + ': the other store file is not changed');
    await t.send('Page.reload'); assert.ok(await t.until(`window.getState?.()?.storeId === '${mine}'`, 20000)); await sleep(1200); t.requests.length = 0;
    await goOnline(t);
    assert.deepEqual(sentTags(t).filter((x) => !mineTags.includes(x.tag)), [], user + ': after a refresh still nothing else is sent');
    const t2 = await b.tab(srv.base + '/signin'); assert.ok(await t2.signin(otherUser)); await goOnline(t2);
    assert.deepEqual([...new Set(sentTags(t2).map((x) => x.tag + '>' + x.store))], ['TAG-v1-other>' + other], otherUser + ': sends only its own old item, to its own store');
    const end = JSON.stringify(await storage(t2));
    assert.deepEqual(tags.filter((x) => !mineTags.includes(x) && x !== 'TAG-v1-other' && !end.includes(x)), [], 'nothing is lost');
    for (const x of [t, t2]) for (const r of x.requests) checkStoreId(r, user);
    assert.deepEqual([...t.errors, ...t2.errors], [], 'no page errors');
    ok(`${user}: mixed waiting lists - only own items sent, ${tags.length - mineTags.length - 1} kept on the device and in the audit trail`);
  } finally { await srv.stop(); }
}

const seen = new Set();
function checkStoreId(r, who) {
  const u = new URL(r.url);
  if (!isStoreRoute(u.pathname)) return;
  seen.add(u.pathname);
  let bodyId = ''; let j = {}; try { j = JSON.parse(r.body); bodyId = j.storeId || j.fromStoreId || ''; } catch { }
  const named = [...new Set([...u.searchParams.getAll('storeId'), r.headers['x-store-id'] || r.headers['X-Store-Id'], j.storeId, j.fromStoreId, j.state?.storeId].filter(Boolean))];
  assert.ok(named.length < 2, `${who}: ${r.method} ${u.pathname} names two stores: ${named}`);
  assert.ok(u.searchParams.get('storeId') || r.headers['x-store-id'] || r.headers['X-Store-Id'] || bodyId, `${who}: ${r.method} ${u.pathname} is sent without a store id`);
}

// The server: no store id is refused with the existing error, and is never Amigo
async function server() {
  const srv = await boot({ pos: start() });
  try {
    const login = async (u) => (await fetch(srv.base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: u, password: PW }) })).json();
    const adm = await login('admin_t'); const admin = { 'Content-Type': 'application/json', 'x-admin-token': adm.adminToken || adm.token };
    const sc = await login('anish_t'); const anish = { 'Content-Type': 'application/json', 'x-store-token': sc.storeToken || sc.token };
    const call = async (m, p, headers, body) => { const r = await fetch(srv.base + p, { method: m, headers, body: m === 'GET' ? undefined : JSON.stringify(body || {}) }); const text = await r.text(); let j = {}; try { j = JSON.parse(text); } catch { } return { status: r.status, j, text }; };
    const files = () => fs.readdirSync(srv.dir).filter((f) => /^pos_state|^store_users|^users/.test(f)).map((f) => f + fs.readFileSync(`${srv.dir}/${f}`, 'utf8')).join();
    const before = files();
    assert.ok(storeRoutes.length > 40);
    for (const [m, p] of storeRoutes) {
      const r = await call(m, p, admin);
      assert.deepEqual([r.status, r.j.code], [400, 'STORE_REQUIRED'], `${m} ${p} without a store id is refused`);
    }
    assert.equal(files(), before, 'nothing is written');
    // the store id only in the header: that store, never Amigo
    const H = { ...admin, 'x-store-id': 'store_anish' };
    const loaded = await call('GET', '/api/load-pos-state', H);
    assert.equal(loaded.j.storeId, 'store_anish', 'load-pos-state');
    assert.equal(loaded.j.state.storeId, 'store_anish');
    for (const [m, p] of [['GET', '/api/pos-backups'], ['GET', '/api/load-users'], ['GET', '/api/active-dispensers']]) {
      const r = await call(m, p, H); assert.ok(!r.text.includes('store_amigo'), p + ' never answers for Amigo'); if (r.j.storeId) assert.equal(r.j.storeId, 'store_anish', p);
    }
    // the admin on a test store, id only in the header (writes)
    const T = { ...admin, 'x-store-id': 'store_admin_test_sc' };
    const snap = await call('POST', '/api/pos-backups/snapshot', T, { reason: 'x' });
    assert.notEqual(snap.j.storeId, 'store_amigo', 'backup snapshot'); assert.ok(!snap.text.includes('store_amigo'));
    const amigoBefore = fileOf(srv, 'store_amigo');
    await call('POST', '/api/restore-pos-backup', T, { backupId: 'none' });
    assert.equal(fileOf(srv, 'store_amigo'), amigoBefore);
    // the id only in the address: that store, not Amigo
    const viaUrl = await call('GET', '/api/load-pos-state?storeId=store_anish', admin);
    assert.equal(viaUrl.j.storeId, 'store_anish');
    // a signed-in store without an id is its own store, as before
    const own = await call('GET', '/api/load-pos-state', anish);
    assert.equal(own.j.storeId, 'store_anish', 'a store session is always its own store');
    assert.equal((await call('GET', '/api/load-pos-state?storeId=store_amigo', anish)).j.code, 'STORE_ACCESS_DENIED');
    ok(`server: ${storeRoutes.length} store routes refuse a request without a store id (existing error); a store id in the header is used`);
  } finally { await srv.stop(); }
}

// OWNER RULE 36: a request that names two different stores is refused with the existing error and saves nothing
async function twoStores() {
  const srv = await boot({ pos: start() });
  try {
    const login = async (u) => (await fetch(srv.base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: u, password: PW }) })).json();
    const adm = await login('admin_t'); const admin = { 'Content-Type': 'application/json', 'x-admin-token': adm.adminToken || adm.token };
    const tokens = {}; for (const u of ['amigo_t', 'anish_t']) { const j = await login(u); tokens[STORE[u]] = { 'Content-Type': 'application/json', 'x-store-token': j.storeToken || j.token }; }
    const call = async (m, p, headers, body) => { const r = await fetch(srv.base + p, { method: m, headers, body: m === 'GET' ? undefined : JSON.stringify(body || {}) }); let j = {}; try { j = await r.json(); } catch { } return { status: r.status, j }; };
    const files = () => fs.readdirSync(srv.dir, { recursive: true }).map(String).filter((x) => /\.json$/.test(x)).sort().map((x) => x + fs.readFileSync(path.join(srv.dir, x), 'utf8')).join();
    await sleep(1500);
    const before = files(); const wrong = []; let count = 0;
    const adminRoutes = [['POST', '/api/inventory/adjust'], ['POST', '/api/inventory/discontinue'], ['POST', '/api/inventory/resolve-discrepancy'], ['POST', '/api/admin/allocations']];
    for (const real of ['store_amigo', 'store_anish']) for (const test of ['store_admin_test_ga', 'store_admin_test_sc', 'store_admin']) {
      const state = { ...start()[real], storeId: real, registerName: 'TWO-STORES', serverRevision: 9999 };
      for (const [m, p] of [...storeRoutes, ...adminRoutes]) {
        const places = m === 'GET' ? [['address', test, '?storeId=' + real], ['address', real, '?storeId=' + test], ['address twice', '', `?storeId=${test}&storeId=${real}`]] : [
          ['address', test, '?storeId=' + real, { state: { ...state, storeId: undefined } }], ['body', test, '', { storeId: real, state }], ['body, other way round', real, '', { storeId: test, state: { ...state, storeId: test } }],
          ['body from-store', test, '', { fromStoreId: real }], ['body state', test, '?storeId=' + test, { storeId: test, state }], ['address and body', '', '?storeId=' + test, { storeId: real, state }]];
        for (const [where, head, q, body] of places) {
          const r = await call(m, p + q, head ? { ...admin, 'x-store-id': head } : admin, body); count += 1;
          if (r.status !== 403 || r.j.code !== 'STORE_ACCESS_DENIED') wrong.push(`${m} ${p} (${where}, ${head || "no header"} / ${real}) -> ${r.status} ${r.j.code || "accepted"}`);
        }
      }
    }
    for (const p of ['/api/admin/stores/store_amigo/suspend', '/api/admin/stores/store_anish/jurisdiction']) { const r = await call('POST', p, { ...admin, 'x-store-id': 'store_admin_test_ga' }, { reason: 'x', lotteryJurisdiction: 'GA' }); count += 1; if (r.j.code !== 'STORE_ACCESS_DENIED') wrong.push(p + ' -> ' + r.status); }
    assert.deepEqual(wrong.slice(0, 12), [], `${wrong.length} of ${count} requests that name two stores were not refused`);
    await sleep(800);
    assert.equal(files() === before, true, 'nothing is saved in any file');
    for (const [own, other] of [['store_amigo', 'store_anish'], ['store_anish', 'store_amigo']]) {
      const st = { ...start()[own], storeId: other };
      for (const [q, body] of [['?storeId=' + other, {}], ['', { storeId: other }], ['', { storeId: own, state: st }]]) assert.equal((await call('POST', '/api/sync-pos-state' + q, { ...tokens[own], 'x-store-id': own }, body)).j.code, 'STORE_ACCESS_DENIED', own + ' never saves for ' + other);
    }
    assert.equal(files() === before, true, 'nothing is saved in any file');
    // the same store in every place is saved as before
    const good = { ...start().store_amigo, storeId: 'store_admin_test_ga', registerName: 'SAME-STORE' };
    const g = await call('POST', '/api/sync-pos-state?storeId=store_admin_test_ga', { ...admin, 'x-store-id': 'store_admin_test_ga' }, { storeId: 'store_admin_test_ga', state: good });
    assert.equal(g.status, 200); assert.ok(fileOf(srv, 'store_admin_test_ga').includes('SAME-STORE'));
    const own = await call('POST', '/api/sync-pos-state?storeId=store_anish', { ...tokens.store_anish, 'x-store-id': 'store_anish' }, { storeId: 'store_anish', state: { ...start().store_anish, registerName: 'OWN-STORE' } });
    assert.equal(own.status, 200); assert.ok(fileOf(srv, 'store_anish').includes('OWN-STORE'));
    assert.ok(!fileOf(srv, 'store_amigo').includes('STORES'), 'Amigo is not changed');
    ok(`server: ${count} admin requests that name two stores are refused (existing error), nothing saved; one store in every place is saved as before`);
  } finally { await srv.stop(); }
}

// The app always sends a store id: store, admin screens, admin test stores, view-only real store
async function appSendsStoreId() {
  const srv = await boot({ pos: start() });
  try {
    const b = await srv.browser();
    const a = await b.tab(srv.base + '/admin/signin'); await a.signin('admin_t', { expectApp: false });
    assert.ok(await a.until(`/admin/.test(location.hash) && typeof window.switchStore === 'function'`, 25000)); await sleep(1500);
    const cur = () => a.js('window.getState().storeId');
    for (const [btn, id] of [['btnChooseTestStoreGa', 'store_admin_test_ga'], ['btnChooseTestStoreSc', 'store_admin_test_sc']]) {
      await a.js(`document.getElementById('${btn}').click()`); await sleep(1800); assert.equal(await cur(), id);
      await a.js(`document.getElementById('inputNewReportEmail').value = 'w_${id}@iso.test'; document.getElementById('btnAddReportEmail').click()`);
      assert.ok(await until(() => fileOf(srv, id).includes(`w_${id}@iso.test`)), id + ' saves as before');
    }
    for (const id of ['store_amigo', 'store_anish']) {
      const f = fileOf(srv, id);
      await a.js(`window.switchStore('${id}')`); await sleep(1800); assert.equal(await cur(), id, 'admin opens ' + id);
      assert.ok(await a.until(`window.getState().slots.filter((s) => s.packNumber).length > 0`, 12000), id + ' is shown');
      assert.equal(await a.js(`window.__isAdminReadOnlyClientStore('${id}')`), true); await goOnline(a);
      assert.equal(fileOf(srv, id), f, id + ' is view only');
    }
    const t = await b.tab(srv.base + '/signin'); assert.ok(await t.signin('anish_t'));
    for (const v of await t.js(`[...document.querySelectorAll('[data-view],[data-tab],.nav-item')].map((e, i) => i).slice(0, 25)`)) { await t.js(`(() => { const e = [...document.querySelectorAll('[data-view],[data-tab],.nav-item')][${v}]; if (e && !/sign.?out|log.?out/i.test(e.textContent + e.id)) e.click(); document.querySelectorAll('dialog[open]').forEach((d) => d.close()); })()`); await sleep(120); }
    await goOnline(t);
    for (const x of [a, t]) for (const r of x.requests) checkStoreId(r, x === a ? 'admin' : 'store');
    assert.ok(seen.size >= 5, 'store requests were seen');
    ok(`app: every store request has a store id (${[...seen].join(', ')})`);
  } finally { await srv.stop(); }
}

const jobs = [() => mixedLists('amigo_t'), () => mixedLists('anish_t'), server, appSendsStoreId, twoStores];
const only = process.argv[2] ? process.argv[2].split(',').map(Number) : jobs.map((_, i) => i);
let bad = 0;
await Promise.all([0, 1].map(async (w) => { for (const i of only.filter((_, k) => k % 2 === w)) { try { await jobs[i](); } catch (e) { bad += 1; console.log(`  FAIL job ${i}: ${String(e?.message || e).slice(0, 900)}`); } } }));
if (bad) { console.log(bad + ' WAITING LIST TEST(S) FAILED'); process.exit(1); }
console.log('ALL ' + n + ' WAITING LIST AND STORE ID TESTS PASSED (GA and SC).');
process.exit(0);
