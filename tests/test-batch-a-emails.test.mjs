// ============================================================================
// BATCH A (OWNER RULES 43-46): report emails say what the screen says (GA, SC and OH).
// Own servers on free ports, temp DATA_DIR, local mock mail server, no real database, no real e-mail.
// The server clock is UTC and stands at 8:30 pm store time (Dec 29), which is already Dec 30 in UTC.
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

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NOW = '2026-12-30T01:30:00.000Z';
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
let passed = 0, failed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`  PASS: ${name}`); } catch (e) { failed++; console.log(`  FAIL: ${name}\n        ${String(e.message).split('\n').slice(0, 12).join('\n        ')}`); }
};

const BOOKS = {
  GA: { jurisdiction: 'GA', packNumber: '0038562', barcodePrefix: '1828', gameName: '$2 Xtreme Bucks', price: 2, packSize: 50 },
  SC: { jurisdiction: 'SC', packNumber: '210005', barcodePrefix: '1703', gameName: 'MAGNIFICENT JUMBO BUCKS', price: 10, packSize: 30 },
  OH: { jurisdiction: 'OH', packNumber: '0157745', barcodePrefix: '1108', gameName: 'Holiday Lucky Times 10', price: 10, packSize: 50, isCountdown: false }
};
const STATES = Object.keys(BOOKS);
const slotOf = (st, open, close, extra = {}) => ({ id: 'slot_2', boxNumber: 2, status: 'ACTIVE', ...BOOKS[st], startTicket: open, currentTicket: close, ticketsSold: close - open, scannedInEndShift: true, ...extra });
const shiftOf = (st, sid, n, from, to, open, close) => ({
  id: `shift_${sid}_${n}_${to}`, shiftId: `sid_${sid}_${from}`, shiftNumber: n, cashier: `cashier ${n}`, startedAt: from, endedAt: to, totalTicketsSold: close - open, totalSalesRevenue: (close - open) * BOOKS[st].price,
  slotsSnapshot: [slotOf(st, open, close)], soldOutSnapshot: [], lotteryJurisdiction: st
});
const Y = ['2026-12-28T20:00:00.000Z', '2026-12-29T02:00:00.000Z']; // Dec 28, 3 pm to 9 pm store time
const T1 = ['2026-12-29T13:00:00.000Z', '2026-12-29T17:00:00.000Z'];
const T2 = ['2026-12-29T17:30:00.000Z', '2026-12-30T01:00:00.000Z']; // Dec 29, 12:30 pm to 8 pm store time
const posOf = (st, sid, extra = {}) => ({
  storeId: sid, storeName: sid, lotteryJurisdiction: st, totalSlots: 3, settings: { operationMode: 'SHIFTS' }, cashierName: 'cashier 2', inStockInventory: [], soldOutThisShift: [],
  settingsReportEmails: ['owner@iso.test'], slots: [slotOf(st, 8, 12)], shiftHistory: [], shiftNumber: 2, shiftStatus: 'SHIFT_ENDED', shiftId: `sid_${sid}_${T2[0]}`, shiftStartedAt: T2[0], shiftEndedAt: T2[1], serverRevision: 1, ...extra
});
const withHistory = (st, sid) => ({ shiftHistory: [shiftOf(st, sid, 1, ...T1, 5, 8), shiftOf(st, sid, 1, ...Y, 2, 5)] });

const mails = [];
const brevo = http.createServer((req, res) => { let b = ''; req.on('data', c => { b += c; }); req.on('end', () => { mails.push(JSON.parse(b)); res.writeHead(201, { 'Content-Type': 'application/json' }); res.end('{"messageId":"<m@local.test>"}'); }); });
await new Promise(r => brevo.listen(0, '127.0.0.1', r));

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'lotto-batch-a-mail-'));
const CLOCK = `const D=Date,off=D.parse('${NOW}')-D.now();globalThis.Date=class extends D{constructor(...a){if(a.length)super(...a);else super(D.now()+off)}static now(){return D.now()+off}};`;
fs.writeFileSync(path.join(temp, 'clock.mjs'), CLOCK);
// A pretend database: it only remembers which day reports were saved
const SQL = `let id=1;const seen=new Map();const q=async(sql,p=[])=>{const s=String(sql);if(/report_email_outbox/.test(s)&&!/CREATE TABLE|ALTER|SHOW|information_schema/i.test(s)){const e=new Error('no table');e.code='ER_NO_SUCH_TABLE';throw e}
if(/^\\s*SELECT id FROM daily_reports/i.test(s)){const k=p.join('|');return [seen.has(k)?[{id:seen.get(k)}]:[]]}
if(/^\\s*INSERT INTO daily_reports/i.test(s)){id++;seen.set(p[11]+'|'+p[13],id);return [{insertId:id,affectedRows:1}]}
if(/^\\s*(SELECT|SHOW)/i.test(s))return [[]];return [{insertId:++id,affectedRows:1}]};
const c={query:q,execute:q,beginTransaction:async()=>{},commit:async()=>{},rollback:async()=>{},release(){},end:async()=>{},on(){}};
export const createPool=()=>({...c,getConnection:async()=>c}),createConnection=async()=>c;export default {createPool,createConnection};`;
fs.writeFileSync(path.join(temp, 'db.mjs'), SQL);
fs.writeFileSync(path.join(temp, 'clock-db.mjs'), `${CLOCK}\nimport { register } from 'node:module';\nregister('data:text/javascript,'+encodeURIComponent(\`export async function resolve(s,c,n){return s==='mysql2/promise'?{url:${JSON.stringify(pathToFileURL(path.join(temp, 'db.mjs')).href)},shortCircuit:true}:n(s,c)}\`));`);

const hash = (pw) => { const salt = crypto.randomBytes(16).toString('hex'); return `pbkdf2$sha256$600000$${salt}$${crypto.pbkdf2Sync(pw, salt, 600000, 32, 'sha256').toString('hex')}`; };
const PW = 'pw_' + crypto.randomBytes(6).toString('hex'), PW_HASH = hash(PW);
async function start(name, preload, stores) {
  const dir = path.join(temp, name); fs.mkdirSync(dir);
  const at = new Date(Date.parse(NOW)).toISOString();
  fs.writeFileSync(path.join(dir, 'admin_state.json'), JSON.stringify({
    admins: [], stores: stores.map(s => ({ storeId: s.sid, storeName: s.sid, ownerUsername: `u_${s.sid}`, totalBoxes: 65, authorizationStatus: 'APPROVED', operationalStatus: 'ACTIVE', subscriptionStatus: 'ACTIVE', documentStatus: 'APPROVED', retailerAuthStatus: 'VALID', softwareAccessStatus: 'ACTIVE', lotteryJurisdiction: s.st, lotteryState: s.st })),
    storeUsers: stores.map(s => ({ id: `id_${s.sid}`, storeId: s.sid, username: `u_${s.sid}`, email: `${s.sid}@login.test`, normalizedEmail: `${s.sid}@login.test`, passwordHash: PW_HASH, fullName: 'Owner', role: 'STORE_OWNER', accountStatus: 'APPROVED', isActive: true, createdAt: at })),
    storeSessions: [], catalog: [], ticketRequests: [], approvedTickets: [], allocations: [], applications: [], feedback: [], auditLogs: []
  }));
  for (const s of stores) fs.writeFileSync(path.join(dir, `pos_state_${s.sid}.json`), JSON.stringify(s.pos));
  const port = await new Promise((ok) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => ok(p)); }); });
  const base = `http://127.0.0.1:${port}`;
  const env = { ...process.env, TZ: 'UTC', DATA_DIR: dir, PORT: String(port), HOST: '127.0.0.1', NODE_ENV: 'test', ALLOW_JSON_ONLY_STORAGE: 'true', DB_HOST: '127.0.0.1', DB_PORT: '1', DB_NAME: 'jackpotlo_test', MAIL_PROVIDER: 'brevo', BREVO_API_URL: `http://127.0.0.1:${brevo.address().port}/v3/smtp/email`, BREVO_API_KEY: 'mock-test-key-never-real', MAIL_FROM_EMAIL: 'reports@example.invalid', MAIL_FROM_NAME: 'Test', OWNER_REPORT_COPY_EMAIL: '' };
  const proc = spawn(process.execPath, ['--import', pathToFileURL(path.join(temp, preload)).href, path.join(ROOT, 'server.js')], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; proc.stdout.on('data', d => { log += d; }); proc.stderr.on('data', d => { log += d; });
  for (let i = 0; i < 100; i++) { try { if ((await fetch(`${base}/api/health`)).ok) break; } catch (_) { } await sleep(150); }
  const tokens = {};
  const call = async (sid, url, body) => {
    if (!tokens[sid]) {
      const r = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ identifier: `${sid}@login.test`, password: PW }) });
      const j = await r.json(); tokens[sid] = j.token; assert.ok(j.token, `login ${sid}: ${JSON.stringify(j)}`);
    }
    const r = await fetch(base + url, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokens[sid]}`, 'x-store-id': sid }, body: JSON.stringify(body) });
    const j = await r.json(); assert.equal(r.status, 200, `${url} ${r.status} ${JSON.stringify(j).slice(0, 300)}`); return j;
  };
  const disk = (sid) => { const p = JSON.parse(fs.readFileSync(path.join(dir, `pos_state_${sid}.json`), 'utf8')); return p.stateData || p; };
  return { call, disk, sync: (sid, state) => call(sid, `/api/sync-pos-state?storeId=${sid}`, { storeId: sid, deviceId: 'dev', state }), send: (sid, body) => call(sid, '/api/reports/send-email', { storeId: sid, ...body }), stop: () => proc.kill(), log: () => log };
}
// Reads one e-mail back as the owner sees it
const read = (m) => {
  const h = String(m.htmlContent);
  return { subject: m.subject, date: h.match(/Date:<\/strong> ([^<]+)/)?.[1], total: Number(h.match(/Total Lottery Sales:<\/strong> \$([\d.]+)/)?.[1]), rows: [...h.matchAll(/<tr>\s*((?:<td[^>]*>[^<]*<\/td>\s*){7})<\/tr>/g)].map(r => [...r[1].matchAll(/>([^<]*)<\/td>/g)].map(c => c[1])).map(c => `${c[0]} ${c[3]}-${c[4]} ${c[5]}${/SOLD OUT/.test(c[1]) ? ' SO' : ''}`) };
};
const mailsOf = (sid) => mails.filter(m => String(m.subject).includes(` ${sid} `)).map(read);
const next = async (sid, fn, wait = 5000) => { const n = mailsOf(sid).length; await fn(); for (let t = 0; t < wait && mailsOf(sid).length === n; t += 50) await sleep(50); await sleep(150); return mailsOf(sid).slice(n); };

const S = STATES.map(st => ({ st, p: BOOKS[st].price, day: `store_day_${st.toLowerCase()}`, one: `store_one_${st.toLowerCase()}`, put: `store_put_${st.toLowerCase()}`, mor: `store_mor_${st.toLowerCase()}`, rem: `store_rem_${st.toLowerCase()}`, sav: `store_sav_${st.toLowerCase()}` }));
const soRec = (st) => ({ id: 'slot_2', ...BOOKS[st], boxNumber: 2, isSoldOut: true, status: 'SOLD_OUT', startTicket: 0, closeTicket: BOOKS[st].packSize, currentTicket: BOOKS[st].packSize, ticketsSold: BOOKS[st].packSize, salesAmount: BOOKS[st].packSize * BOOKS[st].price, soldOutAtIso: '2026-12-29T18:00:00.000Z', shiftId: `sid_store_put_${st.toLowerCase()}_${T2[0]}` });
const openPut = (st, sid) => posOf(st, sid, { shiftStatus: 'IN_PROGRESS', shiftEndedAt: null, slots: [{ ...slotOf(st, 0, 0), status: 'SOLD_OUT', isSoldOut: true, currentTicket: BOOKS[st].packSize }], soldOutThisShift: [soRec(st)] });
const A = await start('a', 'clock.mjs', S.flatMap(({ st, day, one, put, rem, mor }) => [
  // Box 3 was sold out on an earlier day: it stays on the box, but it is not a line of today's email
  { st, sid: day, pos: posOf(st, day, { ...withHistory(st, day), slots: [slotOf(st, 8, 12), { ...slotOf(st, 7, 7), id: 'slot_3', boxNumber: 3, packNumber: `${BOOKS[st].packNumber.slice(0, -1)}9`, status: 'SOLD_OUT', isSoldOut: true, carriedOverSoldOut: true }] }) }, { st, sid: one, pos: posOf(st, one) }, { st, sid: put, pos: openPut(st, put) }, { st, sid: rem, pos: posOf(st, rem) },
  { st, sid: mor, pos: posOf(st, mor, { shiftId: `sid_${mor}_${Y[0]}`, shiftStartedAt: Y[0], shiftEndedAt: Y[1], shiftHistory: [shiftOf(st, mor, 1, '2026-12-28T13:00:00.000Z', '2026-12-28T19:00:00.000Z', 5, 8)] }) }
]));
const B = await start('b', 'clock-db.mjs', S.map(({ st, sav }) => ({ st, sid: sav, pos: posOf(st, sav) })));

try {
  await Promise.all(S.map(async ({ st, p, day, one, put, rem, sav, mor }) => {
    await test(`${st} Rule 43: the Day Report email has every shift of the store's day (server clock in UTC)`, async () => {
      const [m] = await next(day, () => A.send(day, { reportType: 'DAY', reportDate: NOW }));
      assert.deepEqual([m.subject, m.date, m.rows, m.total], [`Day Report - ${day} - 2026-12-29`, '2026-12-29', ['2 5-12 7'], 7 * p]);
    });
    await test(`${st} Rule 43: "Email daily report" for a past day sends that day`, async () => {
      const [m] = await next(day, () => A.send(day, { reportType: 'DAY', reportDate: 'Mon, Dec 28' }));
      assert.deepEqual([m.date, m.rows, m.total], ['2026-12-28', ['2 2-5 3'], 3 * p]);
    });
    await test(`${st} Rule 43: yesterday's email also has the last shift when no new shift was started yet`, async () => {
      const [m] = await next(mor, () => A.send(mor, { reportType: 'DAY', reportDate: 'Mon, Dec 28' }));
      assert.deepEqual([m.date, m.rows, m.total], ['2026-12-28', ['2 5-12 7'], 7 * p]);
    });
    await test(`${st} Rule 43: a day with one shift is emailed as before`, async () => {
      const [m] = await next(one, () => A.send(one, { reportType: 'DAY', reportDate: NOW }));
      assert.deepEqual([m.date, m.rows, m.total], ['2026-12-29', ['2 8-12 4'], 4 * p]);
    });
    await test(`${st} Rule 44: "send again" for an old shift sends that shift`, async () => {
      const [m] = await next(day, () => A.send(day, { reportType: 'SHIFT', reportId: `shift_${day}_1_${Y[1]}`, shiftNumber: 1, reportDate: NOW }));
      assert.deepEqual([m.subject, m.date, m.rows, m.total], [`Shift Report - ${day} - 2026-12-28 - Shift #1 - Balanced`, '2026-12-28', ['2 2-5 3'], 3 * p]);
      const [cur] = await next(day, () => A.send(day, { reportType: 'SHIFT', shiftNumber: 2, reportDate: NOW }));
      assert.deepEqual([cur.date, cur.rows, cur.total], ['2026-12-29', ['2 8-12 4'], 4 * p], 'The shift on screen is sent as before');
    });
    await test(`${st} Rule 44: a correction email has the corrected day and its total`, async () => {
      const corr = { id: `corr_${st}`, date: '12/28/2026', targetDate: undefined, box: 2, boxNumber: 2, packNumber: BOOKS[st].packNumber, origPackNumber: BOOKS[st].packNumber, field: 'sold', newOpen: 2, newClose: 5, newSold: 2, newAmount: 2 * p, reason: 'count mistake', correctedBy: 'Owner', correctedAt: '2026-12-30T01:20:00.000Z' };
      const cur = A.disk(day);
      const got = await next(day, () => A.sync(day, { ...cur, dayReportCorrections: [corr], dayReportCorrection: corr }));
      assert.deepEqual(got.map(m => [m.subject, m.date, m.rows, m.total]), [[`CORRECTED: Day Report - ${day} - 2026-12-28`, '2026-12-28', ['2 2-5 2'], 2 * p]]);
    });
    await test(`${st} Rule 45: a book put back in the same shift is emailed as on the screen`, async () => {
      const back = slotOf(st, 0, 5, { recoveredFromSoldOut: true, activatedAtIso: '2026-12-29T18:05:00.000Z' });
      const got = await next(put, () => A.sync(put, { ...A.disk(put), slots: [back], soldOutThisShift: [], shiftStatus: 'SHIFT_ENDED', shiftEndedAt: T2[1] }));
      assert.deepEqual(got.map(m => [m.rows, m.total]), [[['2 0-5 5'], 5 * p]]);
      assert.equal((A.disk(put).soldOutThisShift || []).length, 0);
    });
    await test(`${st} Rule 45: a sold-out book that was not put back is still protected`, async () => {
      const sid = rem, cur = A.disk(sid), so = { ...soRec(st), shiftId: cur.shiftId };
      await A.sync(sid, { ...cur, shiftStatus: 'IN_PROGRESS', shiftEndedAt: null, slots: [], soldOutThisShift: [so] });
      await A.sync(sid, { ...A.disk(sid), slots: [], soldOutThisShift: [] });
      assert.equal(A.disk(sid).soldOutThisShift.length, 1);
    });
    await test(`${st} Rule 46: the last report email can be removed and does not come back`, async () => {
      const cur = A.disk(rem);
      await A.sync(rem, { ...cur, settingsReportEmails: [] });
      assert.deepEqual(A.disk(rem).settingsReportEmails, ['owner@iso.test'], 'A save that only lost the list is still repaired');
      await A.sync(rem, { ...A.disk(rem), settingsReportEmails: [], settingsReportEmailsCleared: true, reportEmail: '' });
      assert.deepEqual(A.disk(rem).settingsReportEmails, []);
      const { settingsReportEmailsCleared, ...older } = A.disk(rem);
      await A.sync(rem, older);
      assert.deepEqual([A.disk(rem).settingsReportEmails, A.disk(rem).settingsReportEmailsCleared], [[], true]);
      await A.sync(rem, { ...A.disk(rem), settingsReportEmails: ['new@iso.test'], settingsReportEmailsCleared: false });
      assert.deepEqual(A.disk(rem).settingsReportEmails, ['new@iso.test'], 'A new email can be added again');
    });
    await test(`${st} Rule 46: opening the Day Report again sends an email only when the numbers changed`, async () => {
      let rev = 0;
      const save = (sold) => next(sav, () => B.call(sav, '/api/save-day-report', { storeId: sav, storeName: sav, reportDate: '12/29/2026', clientReportId: `day_${sav}_12/29/2026_r${++rev}_${sold}`, totalScratcherSales: sold * p, totalSales: sold * p, boxes: [{ box: 2, name: BOOKS[st].gameName, pack: BOOKS[st].packNumber, open: '008', close: String(8 + sold).padStart(3, '0'), sold, price: p, amount: sold * p }] }), 1200);
      const counts = []; for (const n of [4, 4, 4, 6, 6, 4]) counts.push((await save(n)).map(m => m.total / p));
      assert.deepEqual(counts, [[4], [], [], [6], [], [4]]);
    });
  }));
} finally { A.stop(); B.stop(); brevo.close(); }

// Recipients (same code in every state)
process.env.DATA_DIR = path.join(temp, 'unit'); fs.mkdirSync(process.env.DATA_DIR);
fs.writeFileSync(path.join(process.env.DATA_DIR, 'admin_state.json'), JSON.stringify({ admins: [], stores: [{ storeId: 'store_a', storeName: 'A', ownerEmail: 'a-owner@x.test' }, { storeId: 'store_b', storeName: 'B', reportEmail: 'b@x.test' }], storeUsers: [], storeSessions: [] }));
Object.assign(process.env, { NODE_ENV: 'test', NO_SERVER_LISTEN: 'true', ALLOW_JSON_ONLY_STORAGE: 'true', DB_HOST: '127.0.0.1', DB_PORT: '1' }); delete process.env.OWNER_REPORT_COPY_EMAIL;
const { resolveReportRecipients } = await import('../server.js');
const { mergePreservedClientFields } = await import('../src/data.js');
await test('Rule 46: an empty list uses the old saved email of that store only', () => {
  const to = (sid, pos) => resolveReportRecipients(sid, { settingsReportEmails: [], ...pos });
  assert.deepEqual(to('store_a', { reportEmail: 'a@x.test', settings: { targetEmails: 'a@x.test' } }), ['a@x.test'], 'Its own old email is used');
  assert.deepEqual(to('store_b', {}), ['b@x.test'], 'The email on the store record is used');
  assert.deepEqual(to('store_a', { reportEmail: '', settings: { targetEmails: 'b@x.test' } }), [], 'Never the email of another store');
  assert.deepEqual(to('store_a', { reportEmail: 'b@x.test' }), [], 'Never the email of another store');
  assert.deepEqual(to('store_a', { reportEmail: 'amigofoodmart2300@gmail.com' }), [], 'Never the email of Amigo');
  assert.deepEqual(to('store_amigo', { reportEmail: 'amigofoodmart2300@gmail.com' }), ['amigofoodmart2300@gmail.com'], 'Amigo uses its own old email');
  assert.deepEqual(to('store_b', { settingsReportEmailsCleared: true, reportEmail: 'b@x.test' }), [], 'The owner removed it');
  assert.deepEqual(to('store_a', { settingsReportEmails: ['new@x.test'], reportEmail: 'a@x.test' }), ['new@x.test'], 'A list with an email is used as it is');
});
await test('Rule 46: the browser does not bring back a removed last email', () => {
  const local = { storeId: 'store_a', slots: [], settingsReportEmails: ['a@x.test'] };
  assert.deepEqual(mergePreservedClientFields(local, { storeId: 'store_a', slots: [], settingsReportEmails: [], settingsReportEmailsCleared: true }).settingsReportEmails, []);
  assert.deepEqual(mergePreservedClientFields(local, { storeId: 'store_a', slots: [], settingsReportEmails: [] }).settingsReportEmails, ['a@x.test']);
});
fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5 });
console.log(`\nBATCH A EMAIL TESTS: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
