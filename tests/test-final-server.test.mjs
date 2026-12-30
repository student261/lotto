// ============================================================================
// FINAL LIST, SERVER SIDE: emails, logins, purchase, transfers, applications (GA, SC and OH).
// Own servers on free ports, temp DATA_DIR, local mock mail server, no real database, no real e-mail.
// ============================================================================
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = process.env.FINAL_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
let passed = 0, failed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`  PASS: ${name}`); } catch (e) { failed++; console.log(`  FAIL: ${name}\n        ${String(e.message).split('\n').slice(0, 10).join('\n        ')}`); }
};
const until = async (fn, ms = 6000) => { for (let t = 0; t < ms; t += 50) { if (await fn()) return true; await sleep(50); } return false; };
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'lotto-final-server-'));
const mails = [];
const brevo = http.createServer((req, res) => { let b = ''; req.on('data', c => { b += c; }); req.on('end', () => { mails.push(JSON.parse(b)); res.writeHead(201, { 'Content-Type': 'application/json' }); res.end('{"messageId":"<m@local.test>"}'); }); });
await new Promise(r => brevo.listen(0, '127.0.0.1', r));
const mailsTo = (to) => mails.filter(m => m.to?.[0]?.email === to);

// A pretend database with an email outbox, kept in a file so a restarted server finds it again
fs.writeFileSync(path.join(temp, 'db.mjs'), `import fs from 'node:fs';
const F=process.env.FAKE_DB_FILE,load=()=>{try{return JSON.parse(fs.readFileSync(F,'utf8'))}catch{return {rows:[],ops:[],shifts:{}}}},save=d=>fs.writeFileSync(F,JSON.stringify(d));let id=100;
const q=async(sql,p=[])=>{const s=String(sql).replace(/\\s+/g,' ').trim();const d=load();
if(/^INSERT IGNORE INTO report_email_outbox/i.test(s)){const cols=s.match(/\\(([^)]*)\\)/)[1].split(',').map(x=>x.trim());const vals=s.match(/VALUES \\((.*)\\)/i)[1].split(',').map(x=>x.trim());let i=0;const r={id:++id+d.rows.length,attempts:0,status:'QUEUED'};cols.forEach((c,n)=>{r[c]=vals[n]==='?'?p[i++]:vals[n].replace(/'/g,'')});r.attempts=Number(r.attempts)||0;
 if(d.rows.some(x=>x.report_id===r.report_id&&x.recipient===r.recipient&&x.version===r.version))return [{affectedRows:0}];d.rows.push(r);d.ops.push('email');save(d);return [{affectedRows:1,insertId:r.id}]}
if(/^SELECT id, recipient/i.test(s)){return [d.rows.filter(r=>r.status!=='SENT'&&r.next_attempt_at<=p[1])]}
if(/^SELECT id, store_id, report_type/i.test(s))return [d.rows.filter(r=>r.store_id===p[0])];
if(/^UPDATE report_email_outbox SET next_attempt_at = \\? WHERE id = \\? AND/i.test(s)){const r=d.rows.find(x=>x.id===p[1]);if(process.env.OTHER_SERVER_TOOK_IT||!r)return [{affectedRows:0}];r.next_attempt_at=p[0];save(d);return [{affectedRows:1}]}
if(/^UPDATE report_email_outbox/i.test(s)){if(/'SENT'/.test(s)&&process.env.SENT_NOT_SAVED){const e=new Error('save failed');e.code='ER_LOCK_WAIT_TIMEOUT';throw e}const r=d.rows.find(x=>x.id===p[p.length-1]);if(r&&/'SENT'/.test(s))r.status='SENT';save(d);return [{affectedRows:1}]}
if(/^INSERT INTO shift_reports/i.test(s)){d.ops.push('report');save(d);return [{insertId:++id,affectedRows:1}]}
if(/^\\s*(SELECT|SHOW)/i.test(s))return [[]];return [{insertId:++id,affectedRows:1}]};
const c={query:q,execute:q,beginTransaction:async()=>{},commit:async()=>{const d=load();if(d.ops.length&&d.ops[d.ops.length-1]!=='commit'){d.ops.push('commit');save(d)}},rollback:async()=>{},release(){},end:async()=>{},on(){}};
export const createPool=()=>({...c,getConnection:async()=>c}),createConnection=async()=>c;export default {createPool,createConnection};`);
fs.writeFileSync(path.join(temp, 'use-db.mjs'), `import { register } from 'node:module';\nregister('data:text/javascript,'+encodeURIComponent(\`export async function resolve(s,c,n){return s==='mysql2/promise'?{url:${JSON.stringify(pathToFileURL(path.join(temp, 'db.mjs')).href)},shortCircuit:true}:n(s,c)}\`));`);

const hash = (pw) => { const salt = crypto.randomBytes(16).toString('hex'); return `pbkdf2$sha256$600000$${salt}$${crypto.pbkdf2Sync(pw, salt, 600000, 32, 'sha256').toString('hex')}`; };
const PW = 'pw_' + crypto.randomBytes(6).toString('hex'), PW_HASH = hash(PW);
const STORES = [['store_f_ga', 'GA'], ['store_f_ga2', 'GA'], ['store_f_sc', 'SC'], ['store_f_oh', 'OH']];
const BOOK = { GA: ['1828', '0038562', 2, 50], SC: ['1703', '210005', 10, 30], OH: ['1108', '0157745', 10, 50] };
const slotOf = (st) => ({ id: 'slot_2', boxNumber: 2, status: 'ACTIVE', jurisdiction: st, barcodePrefix: BOOK[st][0], packNumber: BOOK[st][1], gameName: 'Game', price: BOOK[st][2], packSize: BOOK[st][3], startTicket: 2, currentTicket: 6, ticketsSold: 4, scannedInEndShift: true, isCountdown: false });
const END = new Date(Date.now() - 60_000).toISOString(), BEGIN = new Date(Date.now() - 3_600_000).toISOString();
const posOf = (sid, st) => ({
  storeId: sid, storeName: sid, lotteryJurisdiction: st, totalSlots: 3, settings: { operationMode: 'SHIFTS' }, cashierName: 'c', inStockInventory: [], soldOutThisShift: [], settingsReportEmails: [`own@${sid}.test`, `off@${sid}.test`],
  emailAutoSend: {}, slots: [slotOf(st)], shiftHistory: [], shiftNumber: 2, shiftStatus: 'SHIFT_ENDED', shiftId: `sid_${sid}`, shiftStartedAt: BEGIN, shiftEndedAt: END, serverRevision: 1
});
function seed(name, extra = {}) {
  const dir = path.join(temp, name); fs.mkdirSync(dir);
  const at = new Date().toISOString();
  fs.writeFileSync(path.join(dir, 'admin_state.json'), JSON.stringify({
    admins: [['boss', 1], ['gone', 0], ['spacey', 1]].map(([u, on]) => ({ id: `adm_${u}`, username: u, email: `${u}@adm.test`, full_name: u, role: 'SUPER_ADMIN', is_active: on, password_hash: u === 'spacey' ? hash(` ${PW} `) : PW_HASH })),
    stores: STORES.map(([sid, st]) => ({ storeId: sid, storeName: sid, ownerUsername: `u_${sid}`, totalBoxes: 65, authorizationStatus: 'APPROVED', operationalStatus: 'ACTIVE', subscriptionStatus: 'ACTIVE', documentStatus: 'APPROVED', retailerAuthStatus: 'VALID', softwareAccessStatus: 'ACTIVE', lotteryJurisdiction: st, lotteryState: st })),
    storeUsers: STORES.map(([sid]) => ({ id: `id_${sid}`, storeId: sid, username: `u_${sid}`, email: `${sid}@login.test`, normalizedEmail: `${sid}@login.test`, passwordHash: PW_HASH, fullName: 'Owner', role: 'STORE_OWNER', accountStatus: 'APPROVED', isActive: true, createdAt: at })),
    storeSessions: [], catalog: [], ticketRequests: [], approvedTickets: [], allocations: [], applications: [], feedback: [], auditLogs: []
  }));
  for (const [sid, st] of STORES) fs.writeFileSync(path.join(dir, `pos_state_${sid}.json`), JSON.stringify(posOf(sid, st)));
  for (const [f, v] of Object.entries(extra)) fs.writeFileSync(path.join(dir, f), JSON.stringify(v));
  return dir;
}
const running = new Set();
async function start(dir, { db = false, env: more = {} } = {}) {
  const port = await new Promise((ok) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => ok(p)); }); });
  const base = `http://127.0.0.1:${port}`;
  const env = { ...process.env, DATA_DIR: dir, PORT: String(port), HOST: '127.0.0.1', NODE_ENV: 'test', ALLOW_JSON_ONLY_STORAGE: 'true', ALLOW_LOCAL_TEST_PAYMENT: 'true', DB_HOST: '127.0.0.1', DB_PORT: '1', DB_NAME: 'jackpotlo_test', FAKE_DB_FILE: path.join(dir, 'fake-db.json'), MAIL_PROVIDER: 'brevo', BREVO_API_URL: `http://127.0.0.1:${brevo.address().port}/v3/smtp/email`, BREVO_API_KEY: 'mock-test-key-never-real', MAIL_FROM_EMAIL: 'reports@example.invalid', MAIL_FROM_NAME: 'Test', OWNER_REPORT_COPY_EMAIL: '', POLAR_ACCESS_TOKEN: '', POLAR_PRODUCT_ID: '', STRIPE_SECRET_KEY: '', ...more };
  const proc = spawn(process.execPath, [...(db ? ['--import', pathToFileURL(path.join(temp, 'use-db.mjs')).href] : []), path.join(ROOT, 'server.js')], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  running.add(proc);
  let log = ''; proc.stdout.on('data', d => { log += d; }); proc.stderr.on('data', d => { log += d; });
  await until(async () => { try { return (await fetch(`${base}/api/health`)).ok; } catch { return false; } }, 20000);
  const call = async (url, body, token = '', headers = {}) => { const r = await fetch(base + url, { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined }); let j = {}; try { j = await r.json(); } catch { } return { status: r.status, j }; };
  const login = async (id, password = PW) => { const r = await call('/api/auth/login', { identifier: id, password }); return { status: r.status, token: r.j.adminToken || r.j.storeToken || r.j.token || '', j: r.j }; };
  const stop = async () => { running.delete(proc); const done = new Promise(r => proc.once('exit', r)); proc.kill(); await done; };
  return { base, call, login, stop, log: () => log };
}
const adminState = (dir) => JSON.parse(fs.readFileSync(path.join(dir, 'admin_state.json'), 'utf8'));

const inv = {
  'inventory_state.json': {
    packs: STORES.map(([sid, st]) => ({ pack_id: `pack_${sid}`, store_id: sid, game_id: BOOK[st][0], pack_number: BOOK[st][1], lifecycle_status: 'RECEIVED', physical_location: 'STORE', pack_size: BOOK[st][3], remaining_tickets: BOOK[st][3], tickets_sold: 0, next_ticket_to_sell: 0 })),
    discrepancies: STORES.map(([sid]) => ({ discrepancy_id: `disc_${sid}`, store_id: sid, status: 'OPEN' }))
  }
};
try {
  const dir = seed('a', inv);
  let A = await start(dir);
  const tok = {}; for (const [sid] of STORES) tok[sid] = (await A.login(`${sid}@login.test`)).token;
  let boss = (await A.login('boss')).token;
  assert.ok(boss && tok.store_f_ga && tok.store_f_oh, 'logins work');

  await test('#36 nightly check: a bad store file does not stop the others, and new problems come first', async () => {
    const { runNightlyIntegrityCheck } = await import(pathToFileURL(path.join(ROOT, 'src/server/integrityCheck.js')).href);
    const shift = (n, day) => ({ id: `s${n}`, shiftNumber: n, startedAt: `${day}T08:00:00.000Z`, endedAt: `${day}T18:00:00.000Z`, totalTicketsSold: 999, totalSalesRevenue: 9999, slotsSnapshot: [slotOf('GA')], soldOutSnapshot: [] });
    const shiftHistory = [...Array.from({ length: 40 }, (_, i) => shift(i + 1, `2026-10-${String((i % 28) + 1).padStart(2, '0')}`)), shift(777, '2026-12-29')];
    let html = '';
    const r = await runNightlyIntegrityCheck({ stores: [{ storeId: 'store_bad', storeName: 'Bad' }, { storeId: 'store_ok', storeName: 'Ok' }], loadPosStateFn: async (sid) => { if (sid === 'store_bad') throw new Error('bad file'); return { ...posOf('store_ok', 'GA'), shiftHistory }; }, sendMailFn: async (m) => { html = m.html; return { ok: true }; }, ownerCopyEmail: 'owner@x.test' });
    assert.ok(r, 'finished'); assert.ok(html.includes('777'), 'the newest problem is in the email');
    assert.ok(html.split('</li>').findIndex(li => li.includes('777')) < 3, 'and it is at the top');
  });

  for (const [sid, st] of STORES.filter(s => s[0] !== 'store_f_ga2')) {
    await test(`${st} #42: a store cannot send a book to another store or state`, async () => {
      for (const [other] of STORES.filter(s => s[0] !== sid)) {
        const r = await A.call('/api/inventory/transfer', { storeId: sid, toStoreId: other, packNumber: BOOK[st][1] }, tok[sid], { 'x-store-id': sid });
        assert.deepEqual([r.status, r.j.code], [403, 'STORE_ACCESS_DENIED'], `${sid} -> ${other}`);
      }
    });
    await test(`${st} #52: a report goes only to the store's own recipients`, async () => {
      const send = (targetEmail) => A.call('/api/reports/send-email', { storeId: sid, reportType: 'SHIFT', shiftNumber: 2, targetEmail }, tok[sid], { 'x-store-id': sid });
      assert.equal((await send(`stranger@${st}.test`)).status, 200);
      assert.ok(await until(() => mailsTo(`own@${sid}.test`).length > 0), 'the store gets it');
      assert.equal(mailsTo(`stranger@${st}.test`).length, 0, 'a stranger does not');
      const n = mailsTo(`own@${sid}.test`).length, off = mailsTo(`off@${sid}.test`).length;
      assert.equal((await send(`off@${sid}.test`)).status, 200);
      assert.ok(await until(() => mailsTo(`off@${sid}.test`).length > off), 'one chosen own address works');
      assert.equal(mailsTo(`own@${sid}.test`).length, n, 'and only that one');
    });
  }
  await test('#42: an admin cannot send a book to another state', async () => {
    for (const [from, to] of [['store_admin_test_ga', 'store_admin_test_sc'], ['store_admin_test_sc', 'store_admin_test_oh'], ['store_admin_test_ga', 'store_nowhere']]) {
      const r = await A.call('/api/inventory/transfer', { fromStoreId: from, toStoreId: to, packNumber: '1234567' }, boss, { 'x-store-id': from });
      assert.deepEqual([r.status, r.j.code], [403, 'STORE_ACCESS_DENIED'], `${from} -> ${to}`);
    }
  });
  await test('#21: an admin resolves a discrepancy only in its own, unlocked store', async () => {
    const go = (body, h = {}) => A.call('/api/inventory/resolve-discrepancy', body, boss, h);
    let r = await go({ discrepancyId: 'disc_store_f_ga', storeId: 'store_admin_test_ga' });
    assert.deepEqual([r.status, r.j.code], [403, 'STORE_ACCESS_DENIED']);
    for (const [sid] of STORES) { r = await go({ discrepancyId: `disc_${sid}` }); assert.deepEqual([r.status, r.j.code], [403, 'READ_ONLY_CLIENT_STORE'], sid); }
    const saved = JSON.parse(fs.readFileSync(path.join(dir, 'inventory_state.json'), 'utf8'));
    assert.ok(saved.discrepancies.every(d => d.status === 'OPEN'));
  });
  await test('#26: two checkouts with one email: the one that is paid gets the account', async () => {
    for (const [i, st] of ['GA', 'SC'].entries()) {
      const body = { storeName: `Buyer ${st}`, email: `buyer${i}@x.test`, password: PW, lotteryState: st };
      const one = (await A.call('/api/purchase/start', body)).j.paymentRef, two = (await A.call('/api/purchase/start', body)).j.paymentRef;
      assert.ok(one && two && one !== two);
      await A.call('/api/purchase/test-confirm', { paymentRef: one });
      const r = await A.call('/api/purchase/complete', { paymentRef: one });
      assert.deepEqual([r.status, Boolean(r.j.alreadyActivated)], [201, false]);
      assert.equal((await A.login(`buyer${i}@x.test`)).status, 200);
      await A.call('/api/purchase/test-confirm', { paymentRef: two });
      assert.equal((await A.call('/api/purchase/complete', { paymentRef: two })).status, 409, 'no second store for one email');
    }
  });
  await test('#43: a password with spaces works, and the password without them still works', async () => {
    assert.equal((await A.login('spacey', ` ${PW} `)).status, 200, 'saved with spaces');
    assert.equal((await A.login('spacey', PW)).status, 401);
    assert.equal((await A.login('store_f_ga@login.test', ` ${PW} `)).status, 200, 'typed with spaces, saved without: as before');
  });
  await test('#52: a turned-off admin cannot log in', async () => { assert.equal((await A.login('gone')).status, 401); });
  await test('#28: a short delay after repeated wrong passwords, never a lock-out', async () => {
    const timed = async (id, pw) => { const t = Date.now(); const r = await A.login(id, pw); return [r.status, Date.now() - t]; };
    const plain = (await timed('store_f_oh@login.test', PW))[1];
    for (let i = 0; i < 8; i++) assert.equal((await timed('store_f_sc@login.test', 'wrong'))[0], 401);
    const [status, ms] = await timed('store_f_sc@login.test', PW);
    assert.equal(status, 200, 'the right password works'); assert.ok(ms >= 1900 && ms < 9000, `waited ${ms} ms`);
    assert.ok((await timed('store_f_oh@login.test', PW))[1] < plain + 1500, 'another login does not wait');
    assert.ok((await timed('store_f_sc@login.test', PW))[1] < plain + 1500, 'no wait after a good login');
  });
  await test('#43 + #52: a new admin password ends the old logins, a logout is remembered after a restart', async () => {
    const other = (await A.login('boss')).token, out = (await A.login('spacey', ` ${PW} `)).token;
    const works = async (t) => (await A.call('/api/admin/stores', null, t)).status === 200;
    const storeWorks = async (sid, t) => (await A.call(`/api/load-pos-state?storeId=${sid}`, null, t, { 'x-store-id': sid })).status === 200;
    assert.deepEqual([await works(other), await works(out), await storeWorks('store_f_sc', tok.store_f_sc)], [true, true, true]);
    assert.equal((await A.call('/api/admin/change-password', { currentPassword: PW, newPassword: `${PW}_new` }, boss)).status, 200);
    assert.deepEqual([await works(other), await works(boss), await works(out)], [false, true, true], 'only the old logins of this admin end');
    await A.call('/api/auth/logout', {}, out, { 'x-admin-token': out });
    await A.call('/api/auth/logout', {}, '', { 'x-store-token': tok.store_f_sc });
    await A.stop(); A = await start(dir);
    assert.deepEqual([await works(other), await works(out), await works(boss)], [false, false, true]);
    assert.deepEqual([await storeWorks('store_f_sc', tok.store_f_sc), await storeWorks('store_f_ga', tok.store_f_ga)], [false, true]);
    assert.ok((adminState(dir).revokedTokens || []).every(r => r.jti && !r.token), 'only ids are kept, no login is written down');
  });
  await test('#52: applications have a limit', async () => {
    const apply = (email) => A.call('/api/store-applications', { storeName: 'New Shop', ownerName: 'N', ownerEmail: email, lotteryState: 'GA' });
    const got = []; for (let i = 0; i < 6; i++) got.push((await apply('same@x.test')).status);
    assert.equal(got[0] < 300, true, `first ${got[0]}`); assert.deepEqual([got[4] < 300, got[5]], [true, 429]);
    let last = 0; for (let i = 0; i < 16; i++) last = (await apply(`p${i}@x.test`)).status;
    assert.equal(last, 429); assert.ok(adminState(dir).applications.length <= 20);
  });
  await A.stop();

  // ---- emails with a database
  const shiftBody = (sid, st) => ({ storeId: sid, storeName: sid, clientReportId: `shift_${sid}_2_${END}`, shiftNumber: 2, cashier: 'c', startedAt: BEGIN, endedAt: END, totalTicketsSold: 4, totalSalesRevenue: 4 * BOOK[st][2], lotteryJurisdiction: st, slotsSnapshot: [slotOf(st)], soldOutSnapshot: [] });
  const dbOf = (d) => JSON.parse(fs.readFileSync(path.join(d, 'fake-db.json'), 'utf8'));
  const saveShift = async (srv, sid, st) => { const t = (await srv.login(`${sid}@login.test`)).token; assert.ok(await until(() => /MySQL|Database/i.test(srv.log()))); return srv.call('/api/save-shift-report', shiftBody(sid, st), t, { 'x-store-id': sid }); };
  await test('#35: the email is queued together with the report (GA, SC, OH), and sent once', async () => {
    const d = seed('b'), B = await start(d, { db: true });
    for (const [sid, st] of STORES.filter(s => s[0] !== 'store_f_ga2')) {
      const n = mailsTo(`own@${sid}.test`).length, r = await saveShift(B, sid, st);
      assert.equal(r.status, 200, JSON.stringify(r.j)); assert.equal(r.j.persistedToDb, true);
      assert.ok(await until(() => mailsTo(`own@${sid}.test`).length > n)); await sleep(300);
      assert.equal(mailsTo(`own@${sid}.test`).length, n + 1);
    }
    const ops = dbOf(d).ops; let mark = 0;
    for (const [i, op] of ops.entries()) if (op === 'report') { assert.equal(ops[i + 1], 'email', ops.join()); assert.ok(ops.indexOf('commit', i) > ops.indexOf('email', i)); mark++; }
    assert.equal(mark, 3); assert.ok(dbOf(d).rows.every(r => r.status === 'SENT'));
    await B.stop();
  });
  await test('#34: sent once when "sent" cannot be saved', async () => {
    const d = seed('c'), C = await start(d, { db: true, env: { SENT_NOT_SAVED: '1' } });
    const n = mailsTo('own@store_f_ga.test').length;
    assert.equal((await saveShift(C, 'store_f_ga', 'GA')).status, 200);
    assert.ok(await until(() => mailsTo('own@store_f_ga.test').length > n)); await sleep(16500);
    assert.equal(mailsTo('own@store_f_ga.test').length, n + 1); await C.stop();
  });
  await test('#34: not sent when another server took it', async () => {
    const d = seed('d'), D = await start(d, { db: true, env: { OTHER_SERVER_TOOK_IT: '1' } });
    const n = mailsTo('own@store_f_sc.test').length;
    assert.equal((await saveShift(D, 'store_f_sc', 'SC')).status, 200); await sleep(1500);
    assert.equal(mailsTo('own@store_f_sc.test').length, n); await D.stop();
  });
  await test('#34: an email kept in the file is sent when the database is back, an old one is not', async () => {
    const row = (to, age) => ({ id: `f_${to}`, store_id: 'store_f_oh', report_type: 'SHIFT', report_id: `r_${to}`, version: 1, recipient: to, subject: 's', html_body: 'h', status: 'QUEUED', attempts: 0, next_attempt_at: new Date(0).toISOString(), created_at: new Date(Date.now() - age).toISOString() });
    const E = await start(seed('e', { 'report_email_outbox.json': [row('fresh@x.test', 60_000), row('old@x.test', 5 * 86_400_000)] }), { db: true });
    const ok = await until(() => mailsTo('fresh@x.test').length === 1, 18000);
    await E.stop(); assert.ok(ok); assert.equal(mailsTo('old@x.test').length, 0);
  });
} catch (e) { failed++; console.log('  FAIL: stopped early:', e.message); } finally { for (const p of running) p.kill(); brevo.close(); }
console.log(`\nFinal server list: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
