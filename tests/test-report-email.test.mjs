// Isolated test suite for automatic shift/day report emails via src/server/mailer.js (mock Brevo only).
// Uses own server on a free port, temp DATA_DIR, real login tokens, and a local HTTP mock Brevo server.
// NEVER sends a real email, NEVER uses a real BREVO_API_KEY, NEVER touches real server_data or ports 3001/5173.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { normalizeRecipients, sendMail } from '../src/server/mailer.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

function makeTestHash(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.pbkdf2Sync(pw, salt, 600000, 32, 'sha256').toString('hex');
  return `pbkdf2$sha256$600000$${salt}$${hash}`;
}

function getFreePort() {
  return new Promise((res, rej) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); });
    s.on('error', rej);
  });
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

let passed = 0;
async function test(name, fn) {
  await fn();
  passed++;
  console.log(`PASS: ${name}`);
}

// 1. Unit tests on src/server/mailer.js
await test('mailer: normalizeRecipients validates, lowercases, deduplicates, caps at 10', async () => {
  const raw = [
    'Owner@Example.com', 'owner@example.com', 'not-an-email', 'bad@',
    'a1@ex.com', 'a2@ex.com', 'a3@ex.com', 'a4@ex.com', 'a5@ex.com',
    'a6@ex.com', 'a7@ex.com', 'a8@ex.com', 'a9@ex.com', 'a10@ex.com', 'a11@ex.com'
  ];
  const r = normalizeRecipients(raw);
  assert.equal(r.valid.length, 10);
  assert.equal(r.valid[0], 'owner@example.com');
  assert.deepEqual(r.invalid, ['not-an-email', 'bad@']);
});

await test('mailer: missing BREVO_API_KEY returns notConfigured without throwing', async () => {
  const prevKey = process.env.BREVO_API_KEY;
  const prevFrom = process.env.MAIL_FROM_EMAIL;
  delete process.env.BREVO_API_KEY;
  delete process.env.MAIL_FROM_EMAIL;
  try {
    const res = await sendMail({ to: 'test@example.invalid', subject: 'hi', html: '<p>hi</p>' });
    assert.equal(res.ok, false);
    assert.equal(res.notConfigured, true);
  } finally {
    if (prevKey !== undefined) process.env.BREVO_API_KEY = prevKey;
    if (prevFrom !== undefined) process.env.MAIL_FROM_EMAIL = prevFrom;
  }
});

// 2. Static check: zero fake 'Sent' left in UI + Settings caption updated
await test('UI static check: no fake Sent badges/toasts and Settings caption has no PDF', async () => {
  const files = ['src/main.js', 'src/historyData.js', 'src/dayReportData.js', 'app/index.html'];
  for (const rel of files) {
    const txt = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.equal(/emailStatus:\s*'sent'/.test(txt), false, `Found default emailStatus: 'sent' in ${rel}`);
    assert.equal(/email:\s*'Sent'/.test(txt), false, `Found hardcoded email: 'Sent' in ${rel}`);
    assert.equal(/successfully delivered/i.test(txt), false, `Found fake delivered toast in ${rel}`);
    assert.equal(/successfully sent to/i.test(txt), false, `Found fake sent toast in ${rel}`);
    assert.equal(/<span class="tag tag-money">Sent<\/span>/.test(txt), false, `Found hardcoded Sent tag in ${rel}`);
    assert.equal(/<span class="badge-status-sent">Sent<\/span>/.test(txt), false, `Found hardcoded Sent badge in ${rel}`);
    assert.equal(/<span class="sc-badge-sent">Sent<\/span>/.test(txt), false, `Found hardcoded sc Sent badge in ${rel}`);
  }
  const html = fs.readFileSync(path.join(ROOT, 'app/index.html'), 'utf8');
  assert.ok(html.includes('Every closed shift report is emailed here.'));
  assert.equal(html.includes('Every closed shift report is emailed here as a PDF.'), false);
});

// 3. Start local mock Brevo HTTP server
const mockRequests = [];
let mockStatus = 201;
let mockErrorBody = null;
let mockMsgCounter = 1;
const mockBrevo = http.createServer((req, res) => {
  let body = '';
  req.on('data', c => { body += c; });
  req.on('end', () => {
    let json = null;
    try { json = JSON.parse(body); } catch (_) { }
    mockRequests.push({ method: req.method, url: req.url, apiKey: req.headers['api-key'], body: json });
    if (mockStatus >= 400) {
      res.writeHead(mockStatus, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(mockErrorBody || { message: `Mock failure ${mockStatus}` }));
      return;
    }
    res.writeHead(mockStatus, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ messageId: `<mock-msg-${mockMsgCounter++}@local.test>` }));
  });
});
await new Promise(r => mockBrevo.listen(0, '127.0.0.1', r));
const mockBrevoPort = mockBrevo.address().port;
const mockBrevoUrl = `http://127.0.0.1:${mockBrevoPort}/v3/smtp/email`;

// 4. Prepare isolated temp DATA_DIR with GA + SC stores (owner + cashier)
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lotto-email-test-'));
const outboxFile = path.join(dataDir, 'report_email_outbox.json');
const gaOwnerPw = 'gao_' + crypto.randomBytes(6).toString('hex');
const gaCashierPw = 'gac_' + crypto.randomBytes(6).toString('hex');
const scOwnerPw = 'sco_' + crypto.randomBytes(6).toString('hex');
const adminPw = 'adm_' + crypto.randomBytes(6).toString('hex');

fs.writeFileSync(path.join(dataDir, 'admin_state.json'), JSON.stringify({
  admins: [
    { id: 'adm_test_1', username: 'admin', password_hash: makeTestHash(adminPw), full_name: 'Test Admin', email: 'admin-test@example.invalid', role: 'SUPER_ADMIN', is_active: 1, created_at: new Date().toISOString() }
  ],
  stores: [
    { storeId: 'store_amigo', storeName: 'AMIGO TEST GA', ownerUsername: 'gaowner', reportEmail: 'fallback-ga@example.invalid', totalBoxes: 65, authorizationStatus: 'APPROVED', operationalStatus: 'ACTIVE', subscriptionStatus: 'ACTIVE', documentStatus: 'APPROVED', retailerAuthStatus: 'VALID', softwareAccessStatus: 'ACTIVE', lotteryJurisdiction: 'GA', lotteryState: 'GA' },
    { storeId: 'store_anish', storeName: 'ANISH TEST SC', ownerUsername: 'scowner', reportEmail: 'sc-store@example.invalid', totalBoxes: 65, authorizationStatus: 'APPROVED', operationalStatus: 'ACTIVE', subscriptionStatus: 'ACTIVE', documentStatus: 'APPROVED', retailerAuthStatus: 'VALID', softwareAccessStatus: 'ACTIVE', lotteryJurisdiction: 'SC', lotteryState: 'SC' }
  ],
  storeUsers: [
    { id: 'u_gao', storeId: 'store_amigo', username: 'gaowner', email: 'gaowner@example.invalid', normalizedEmail: 'gaowner@example.invalid', passwordHash: makeTestHash(gaOwnerPw), fullName: 'GA Owner', role: 'STORE_OWNER', accountStatus: 'APPROVED', isActive: true },
    { id: 'u_gac', storeId: 'store_amigo', username: 'gacashier', email: 'gacashier@example.invalid', normalizedEmail: 'gacashier@example.invalid', passwordHash: makeTestHash(gaCashierPw), fullName: 'GA Cashier', role: 'CASHIER', accountStatus: 'APPROVED', isActive: true },
    { id: 'u_sco', storeId: 'store_anish', username: 'scowner', email: 'scowner@example.invalid', normalizedEmail: 'scowner@example.invalid', passwordHash: makeTestHash(scOwnerPw), fullName: 'SC Owner', role: 'STORE_OWNER', accountStatus: 'APPROVED', isActive: true }
  ],
  storeSessions: [], catalog: [], ticketRequests: [], approvedTickets: [], allocations: [], applications: [], feedback: [], auditLogs: []
}, null, 2));

async function startTestServer(extraEnv = {}) {
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const proc = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    cwd: ROOT,
    env: {
      ...process.env,
      DATA_DIR: dataDir,
      PORT: String(port),
      HOST: '127.0.0.1',
      NODE_ENV: 'test',
      ALLOW_JSON_ONLY_STORAGE: 'true',
      DB_HOST: '127.0.0.1',
      DB_PORT: '1',
      DB_NAME: 'jackpotlo_test',
      MAIL_PROVIDER: 'brevo',
      BREVO_API_URL: mockBrevoUrl,
      BREVO_API_KEY: 'mock-test-key-never-real',
      MAIL_FROM_EMAIL: 'reports@example.invalid',
      MAIL_FROM_NAME: 'LottoTrack Test',
      OWNER_REPORT_COPY_EMAIL: 'owner-copy@example.invalid',
      ...extraEnv
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let logs = '';
  proc.stdout.on('data', d => { logs += d; });
  proc.stderr.on('data', d => { logs += d; });
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(`${baseUrl}/api/health`)).ok) break; } catch (_) { }
    await sleep(150);
  }
  return { proc, baseUrl, getLogs: () => logs };
}

async function stopServer(srv) {
  if (!srv?.proc) return;
  try { srv.proc.kill('SIGTERM'); } catch (_) { }
  await sleep(400);
}

async function login(baseUrl, identifier, password) {
  const r = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ identifier, password })
  });
  const d = await r.json();
  assert.equal(r.ok && Boolean(d.token), true, `Login failed for ${identifier}: ${JSON.stringify(d)}`);
  return d.token;
}

function readOutbox() {
  if (!fs.existsSync(outboxFile)) return [];
  return JSON.parse(fs.readFileSync(outboxFile, 'utf8'));
}

async function waitFor(fn, timeoutMs = 5000, intervalMs = 100) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (await fn()) return true;
    await sleep(intervalMs);
  }
  return false;
}

let srv = null;
try {
  // ==================== PHASE A: Mock Brevo Configured ====================
  srv = await startTestServer();
  const gaOwnerTok = await login(srv.baseUrl, 'gaowner@example.invalid', gaOwnerPw);
  const gaCashierTok = await login(srv.baseUrl, 'gacashier@example.invalid', gaCashierPw);
  const scOwnerTok = await login(srv.baseUrl, 'scowner@example.invalid', scOwnerPw);

  const gaEndedAt = '2026-12-21T15:00:00.000Z';
  const gaState = {
    storeId: 'store_amigo',
    storeName: 'AMIGO TEST GA',
    lotteryJurisdiction: 'GA',
    shiftStatus: 'SHIFT_ENDED',
    shiftNumber: 4,
    cashierName: 'GA Owner',
    shiftStartedAt: '2026-12-21T08:00:00.000Z',
    shiftEndedAt: gaEndedAt,
    drawerFloat: 200,
    onlineSales: 50,
    cashes: 40,
    onlineCashes: 10,
    actualCashCounted: 300, // expected = 200 + 100 + 50 - 40 - 10 = 300 => Balanced
    settingsReportEmails: ['ga-mgr1@example.invalid', 'ga-mgr2@example.invalid'],
    slots: [
      { boxNumber: 1, status: 'ACTIVE', gameName: '5X Money', barcodePrefix: '1417', packNumber: '0100011', price: 10, packSize: 30, startTicket: 0, currentTicket: 10, scannedInEndShift: true, jurisdiction: 'GA' }
    ],
    soldOutThisShift: [],
    dayReportCorrections: []
  };

  await test('GA End Shift -> mock Brevo receives 1 email per recipient + owner copy, exact report numbers & subject', async () => {
    mockRequests.length = 0;
    const r = await fetch(`${srv.baseUrl}/api/sync-pos-state?storeId=store_amigo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${gaOwnerTok}`, 'x-store-id': 'store_amigo' },
      body: JSON.stringify({ storeId: 'store_amigo', deviceId: 'dev_ga_1', state: gaState })
    });
    const d = await r.json();
    assert.equal(r.status, 200, JSON.stringify(d));
    assert.equal(d.success, true);

    const ok = await waitFor(() => mockRequests.length >= 3);
    assert.ok(ok, `Expected 3 mock Brevo calls, got ${mockRequests.length}`);
    const sentTo = mockRequests.map(q => q.body?.to?.[0]?.email).sort();
    assert.deepEqual(sentTo, ['ga-mgr1@example.invalid', 'ga-mgr2@example.invalid', 'owner-copy@example.invalid']);
    const sample = mockRequests[0].body;
    assert.match(sample.subject, /^Shift Report - AMIGO TEST GA - 2026-12-21 - Shift #4 - Balanced$/);
    assert.ok(sample.htmlContent.includes('5X Money'));
    assert.ok(sample.htmlContent.includes('$100.00'));
    assert.ok(sample.htmlContent.includes('$300.00'));
    assert.ok(sample.htmlContent.includes('Balanced'));
    assert.equal(sample.htmlContent.includes('>10<'), true, 'Expected 10 tickets sold in table');

    const statusRes = await fetch(`${srv.baseUrl}/api/reports/email-status?storeId=store_amigo`, {
      headers: { Authorization: `Bearer ${gaOwnerTok}`, 'x-store-id': 'store_amigo' }
    });
    const statusJson = await statusRes.json();
    assert.equal(statusJson.latestShift?.status, 'SENT');
    assert.equal(statusJson.latestShift?.label, 'Emailed');
  });

  await test('Duplicate save / retry of same GA shift is emailed only once', async () => {
    const before = mockRequests.length;
    const r = await fetch(`${srv.baseUrl}/api/sync-pos-state?storeId=store_amigo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${gaOwnerTok}`, 'x-store-id': 'store_amigo' },
      body: JSON.stringify({ storeId: 'store_amigo', deviceId: 'dev_ga_1', state: { ...gaState, serverRevision: 1 } })
    });
    assert.equal(r.status, 200);
    await sleep(400);
    assert.equal(mockRequests.length, before, 'Duplicate shift close must NOT send extra emails');
  });

  await test('SC End Shift with Over drawer balance -> uses admin_state reportEmail fallback + owner copy', async () => {
    mockRequests.length = 0;
    const scState = {
      storeId: 'store_anish',
      storeName: 'ANISH TEST SC',
      lotteryJurisdiction: 'SC',
      shiftStatus: 'SHIFT_ENDED',
      shiftNumber: 2,
      cashierName: 'SC Owner',
      shiftStartedAt: '2026-12-21T09:00:00.000Z',
      shiftEndedAt: '2026-12-21T16:00:00.000Z',
      drawerFloat: 100,
      onlineSales: 0,
      cashes: 0,
      onlineCashes: 0,
      actualCashCounted: 265, // expected = 100 + 160 = 260 => Over $5.00
      slots: [
        { boxNumber: 3, status: 'ACTIVE', gameName: 'Mighty Jumbo Bucks', barcodePrefix: '1703', packNumber: '048373', basePackNumber: '048373', checkDigit: '9', price: 10, packSize: 30, startTicket: 4, currentTicket: 20, scannedInEndShift: true, jurisdiction: 'SC' }
      ],
      soldOutThisShift: [],
      dayReportCorrections: []
    };
    const r = await fetch(`${srv.baseUrl}/api/sync-pos-state?storeId=store_anish`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${scOwnerTok}`, 'x-store-id': 'store_anish' },
      body: JSON.stringify({ storeId: 'store_anish', deviceId: 'dev_sc_1', state: scState })
    });
    assert.equal(r.status, 200);
    const ok = await waitFor(() => mockRequests.length >= 2);
    assert.ok(ok, `Expected 2 SC mock Brevo emails, got ${mockRequests.length}`);
    assert.deepEqual(mockRequests.map(q => q.body?.to?.[0]?.email).sort(), ['owner-copy@example.invalid', 'sc-store@example.invalid']);
    assert.match(mockRequests[0].body.subject, /^Shift Report - ANISH TEST SC - 2026-12-21 - Shift #2 - Over \$5\.00$/);
    assert.ok(mockRequests[0].body.htmlContent.includes('Mighty Jumbo Bucks'));
    assert.ok(mockRequests[0].body.htmlContent.includes('$160.00'));
    assert.ok(mockRequests[0].body.htmlContent.includes('$260.00'));
  });

  await test('Correction queues and sends CORRECTED: email with reason', async () => {
    mockRequests.length = 0;
    const latestGa = await (await fetch(`${srv.baseUrl}/api/load-pos-state?storeId=store_amigo`, {
      headers: { Authorization: `Bearer ${gaOwnerTok}`, 'x-store-id': 'store_amigo' }
    })).json();
    const nextState = {
      ...latestGa.state,
      dayReportCorrections: [{
        id: 'corr_test_1',
        boxNumber: 1,
        packNumber: '0100011',
        targetDate: '2026-12-21',
        shiftNumber: 4,
        newOpen: 0,
        newClose: 12,
        newSold: 12,
        newPrice: 10,
        newAmount: 120,
        newGameName: '5X Money',
        reason: 'Top ticket misread at close',
        correctedBy: 'GA Owner',
        correctedAt: new Date().toISOString()
      }]
    };
    const r = await fetch(`${srv.baseUrl}/api/sync-pos-state?storeId=store_amigo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${gaOwnerTok}`, 'x-store-id': 'store_amigo' },
      body: JSON.stringify({ storeId: 'store_amigo', deviceId: 'dev_ga_1', state: nextState })
    });
    assert.equal(r.status, 200);
    const ok = await waitFor(() => mockRequests.length >= 3);
    assert.ok(ok, `Expected 3 correction emails, got ${mockRequests.length}`);
    assert.ok(mockRequests[0].body.subject.startsWith('CORRECTED: Shift Report - AMIGO TEST GA'));
    assert.ok(mockRequests[0].body.htmlContent.includes('Top ticket misread at close'));
    assert.ok(mockRequests[0].body.htmlContent.includes('$120.00'));
  });

  await test('Auth & validation: cashier 403, other store 403, invalid email 400, owner resend 200', async () => {
    const rCashier = await fetch(`${srv.baseUrl}/api/reports/send-email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${gaCashierTok}`, 'x-store-id': 'store_amigo' },
      body: JSON.stringify({ reportType: 'SHIFT', shiftNumber: 4 })
    });
    assert.equal(rCashier.status, 403);

    const rCross = await fetch(`${srv.baseUrl}/api/reports/send-email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${gaOwnerTok}`, 'x-store-id': 'store_amigo' },
      body: JSON.stringify({ storeId: 'store_anish', reportType: 'SHIFT', shiftNumber: 2 })
    });
    assert.equal(rCross.status, 403);

    const rBad = await fetch(`${srv.baseUrl}/api/reports/send-email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${gaOwnerTok}`, 'x-store-id': 'store_amigo' },
      body: JSON.stringify({ reportType: 'SHIFT', shiftNumber: 4, targetEmail: 'not-valid' })
    });
    assert.equal(rBad.status, 400);

    mockRequests.length = 0;
    const rOk = await fetch(`${srv.baseUrl}/api/reports/send-email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${gaOwnerTok}`, 'x-store-id': 'store_amigo' },
      body: JSON.stringify({ reportType: 'SHIFT', shiftNumber: 4, targetEmail: 'resend@example.invalid' })
    });
    const dOk = await rOk.json();
    assert.equal(rOk.status, 200);
    assert.equal(dOk.status, 'QUEUED');
    assert.ok(await waitFor(() => mockRequests.some(q => q.body?.to?.[0]?.email === 'resend@example.invalid')));
  });

  await test('Brevo 500 -> FAILED (retried after delay) then SENT after restart without blocking save', async () => {
    mockStatus = 500;
    mockRequests.length = 0;
    const latestGa = await (await fetch(`${srv.baseUrl}/api/load-pos-state?storeId=store_amigo`, {
      headers: { Authorization: `Bearer ${gaOwnerTok}`, 'x-store-id': 'store_amigo' }
    })).json();
    const failRes = await fetch(`${srv.baseUrl}/api/sync-pos-state?storeId=store_amigo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${gaOwnerTok}`, 'x-store-id': 'store_amigo' },
      body: JSON.stringify({
        storeId: 'store_amigo',
        deviceId: 'dev_ga_1',
        state: { ...latestGa.state, shiftStatus: 'SHIFT_ENDED', shiftNumber: 5, shiftEndedAt: '2026-12-21T17:00:00.000Z' }
      })
    });
    assert.equal(failRes.status, 200, 'Brevo 500 must NEVER fail report/state save');
    await waitFor(() => readOutbox().some(r => r.report_id.includes('_5_') && r.status === 'FAILED'));
    const failedRows = readOutbox().filter(r => r.report_id.includes('_5_'));
    assert.ok(failedRows.length > 0 && failedRows.every(r => r.status === 'FAILED' && r.attempts === 1));
    const retryWaitMs = new Date(failedRows[0].next_attempt_at).getTime() - Date.now();
    assert.ok(retryWaitMs > 30_000 && retryWaitMs <= 70_000, `Expected ~1 min backoff, got ${retryWaitMs}ms`);

    // Restart server with Brevo back to 201 and advance next_attempt_at to simulate 1 minute passing
    await stopServer(srv);
    const updatedOutbox = readOutbox().map(r => r.report_id.includes('_5_') ? { ...r, next_attempt_at: new Date(Date.now() - 5000).toISOString() } : r);
    fs.writeFileSync(outboxFile, JSON.stringify(updatedOutbox, null, 2));
    mockStatus = 201;
    mockRequests.length = 0;
    srv = await startTestServer();
    const retriedOk = await waitFor(() => {
      const rows = readOutbox().filter(r => r.report_id.includes('_5_'));
      return rows.length > 0 && rows.every(r => r.status === 'SENT' && r.attempts === 2 && Boolean(r.brevo_message_id));
    });
    assert.ok(retriedOk, `Expected FAILED rows to retry on restart and become SENT: ${JSON.stringify(readOutbox().filter(r => r.report_id.includes('_5_')))}`);
  });

  await test('Restart with QUEUED rows sends them automatically after boot', async () => {
    await stopServer(srv);
    const queued = readOutbox();
    queued.push({
      id: 'out_restart_queued_1',
      store_id: 'store_amigo',
      report_type: 'DAY',
      report_id: 'day_restart_test_1',
      version: 1,
      recipient: 'restart-test@example.invalid',
      subject: 'Day Report - AMIGO TEST GA - 2026-12-21',
      html_body: '<p>Queued before restart</p>',
      status: 'QUEUED',
      attempts: 0,
      next_attempt_at: new Date(Date.now() - 1000).toISOString(),
      last_error: null,
      brevo_message_id: null,
      created_at: new Date().toISOString(),
      sent_at: null,
      updated_at: new Date().toISOString()
    });
    fs.writeFileSync(outboxFile, JSON.stringify(queued, null, 2));
    mockRequests.length = 0;
    srv = await startTestServer();
    const sent = await waitFor(() => readOutbox().find(r => r.id === 'out_restart_queued_1')?.status === 'SENT');
    assert.ok(sent, 'QUEUED row from before restart must be sent on boot');
    assert.ok(mockRequests.some(q => q.body?.to?.[0]?.email === 'restart-test@example.invalid'));
  });

  // ==================== PHASE B: Missing BREVO_API_KEY ====================
  await test('No BREVO_API_KEY -> report saves, rows stay QUEUED, owner sees "Email not set up", no crash', async () => {
    await stopServer(srv);
    mockRequests.length = 0;
    srv = await startTestServer({ BREVO_API_KEY: '', MAIL_FROM_EMAIL: '' });
    const latestSc = await (await fetch(`${srv.baseUrl}/api/load-pos-state?storeId=store_anish`, {
      headers: { Authorization: `Bearer ${scOwnerTok}`, 'x-store-id': 'store_anish' }
    })).json();
    const gaTok2 = await login(srv.baseUrl, 'gaowner@example.invalid', gaOwnerPw);
    const cashTok2 = await login(srv.baseUrl, 'gacashier@example.invalid', gaCashierPw);
    const saveRes = await fetch(`${srv.baseUrl}/api/sync-pos-state?storeId=store_anish`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${scOwnerTok}`, 'x-store-id': 'store_anish' },
      body: JSON.stringify({
        storeId: 'store_anish',
        deviceId: 'dev_sc_2',
        state: { ...latestSc.state, shiftStatus: 'SHIFT_ENDED', shiftNumber: 3, shiftEndedAt: '2026-12-21T18:00:00.000Z' }
      })
    });
    assert.equal(saveRes.status, 200);
    await waitFor(() => readOutbox().some(r => r.report_id.includes('_3_') && r.store_id === 'store_anish'));
    const unconfiguredRows = readOutbox().filter(r => r.store_id === 'store_anish' && r.report_id.includes('_3_'));
    assert.ok(unconfiguredRows.length > 0 && unconfiguredRows.every(r => r.status === 'QUEUED' && r.attempts === 0));
    assert.equal(mockRequests.length, 0);

    const ownerSt = await (await fetch(`${srv.baseUrl}/api/reports/email-status?storeId=store_anish`, {
      headers: { Authorization: `Bearer ${scOwnerTok}`, 'x-store-id': 'store_anish' }
    })).json();
    assert.equal(ownerSt.emailConfigured, false);
    assert.equal(ownerSt.latestShift?.label, 'Email not set up');

    const cashSt = await (await fetch(`${srv.baseUrl}/api/reports/email-status?storeId=store_amigo`, {
      headers: { Authorization: `Bearer ${cashTok2}`, 'x-store-id': 'store_amigo' }
    })).json();
    assert.equal(cashSt.emailConfigured, false);
    assert.equal(cashSt.isPrivileged, false);
    assert.notEqual(cashSt.latestShift?.label, 'Email not set up');

    const warnCount = (srv.getLogs().match(/Email not configured/g) || []).length;
    assert.equal(warnCount, 1, `Expected exactly one missing-config warning, got ${warnCount}`);
    assert.ok(gaTok2);

    const adminTokUnconf = await login(srv.baseUrl, 'admin', adminPw);
    const admStUnconf = await (await fetch(`${srv.baseUrl}/api/admin/email-status`, {
      headers: { Authorization: `Bearer ${adminTokUnconf}` }
    })).json();
    assert.equal(admStUnconf.configured, false);
    assert.equal(admStUnconf.reason, 'Missing BREVO_API_KEY and MAIL_FROM_EMAIL');
    const sendTestUnconf = await fetch(`${srv.baseUrl}/api/admin/email-status/send-test`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminTokUnconf}` }
    });
    const sendTestUnconfBody = await sendTestUnconf.json();
    assert.equal(sendTestUnconf.status, 503);
    assert.equal(sendTestUnconfBody.notConfigured, true);
  });

  // ==================== PHASE C: Brevo 400 short reason + Admin Email Status + Send test email ====================
  await test('Brevo 400 shows "Email failed: <short reason>" and admin email-status/send-test returns real result', async () => {
    await stopServer(srv);
    mockStatus = 400;
    mockErrorBody = { message: 'Sender not verified in Brevo' };
    mockRequests.length = 0;
    srv = await startTestServer();
    const adminTok = await login(srv.baseUrl, 'admin', adminPw);
    const gaTok3 = await login(srv.baseUrl, 'gaowner@example.invalid', gaOwnerPw);

    const sendFailRes = await fetch(`${srv.baseUrl}/api/admin/email-status/send-test`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminTok}` }
    });
    const sendFailBody = await sendFailRes.json();
    assert.equal(sendFailRes.status, 502);
    assert.equal(sendFailBody.ok, false);
    assert.match(String(sendFailBody.error || ''), /Sender not verified/i);

    const latestGa = await (await fetch(`${srv.baseUrl}/api/load-pos-state?storeId=store_amigo`, {
      headers: { Authorization: `Bearer ${gaTok3}`, 'x-store-id': 'store_amigo' }
    })).json();
    await fetch(`${srv.baseUrl}/api/sync-pos-state?storeId=store_amigo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${gaTok3}`, 'x-store-id': 'store_amigo' },
      body: JSON.stringify({
        storeId: 'store_amigo',
        deviceId: 'dev_ga_fail400',
        state: { ...latestGa.state, shiftStatus: 'SHIFT_ENDED', shiftNumber: 6, shiftEndedAt: '2026-12-21T19:00:00.000Z' }
      })
    });
    assert.ok(await waitFor(() => readOutbox().some(r => r.report_id.includes('_6_') && r.status === 'FAILED')));
    const statusJson = await (await fetch(`${srv.baseUrl}/api/reports/email-status?storeId=store_amigo`, {
      headers: { Authorization: `Bearer ${gaTok3}`, 'x-store-id': 'store_amigo' }
    })).json();
    assert.equal(statusJson.latestShift?.status, 'FAILED');
    assert.match(String(statusJson.latestShift?.label || ''), /^Email failed: Brevo error \(400\): Sender not verified/);

    const admStatus = await (await fetch(`${srv.baseUrl}/api/admin/email-status`, {
      headers: { Authorization: `Bearer ${adminTok}` }
    })).json();
    assert.equal(admStatus.success, true);
    assert.equal(admStatus.configured, true);
    assert.ok(Array.isArray(admStatus.rows) && admStatus.rows.length > 0 && admStatus.rows.length <= 50);

    mockStatus = 201;
    mockErrorBody = null;
    mockRequests.length = 0;
    const sendOkRes = await fetch(`${srv.baseUrl}/api/admin/email-status/send-test`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminTok}` }
    });
    const sendOkBody = await sendOkRes.json();
    assert.equal(sendOkRes.status, 200);
    assert.equal(sendOkBody.ok, true);
    assert.equal(sendOkBody.recipient, 'admin-test@example.invalid');
    assert.ok(sendOkBody.messageId);
    assert.equal(mockRequests.length, 1);
    assert.equal(mockRequests[0].body?.to?.[0]?.email, 'admin-test@example.invalid');
  });

  await test('UI email label code paths: Checking email..., Email not set up, Email failed: <short reason>, Emailed', async () => {
    const mainSrc = fs.readFileSync(path.join(ROOT, 'src/main.js'), 'utf8');
    assert.ok(mainSrc.includes("return 'Checking email...';"), 'Missing Checking email... loading state');
    assert.ok(mainSrc.includes('Email failed: ${shortErr}'), 'Missing Email failed: <short reason> label');
    assert.equal(mainSrc.includes('cache ? Boolean(cache.emailConfigured) : true'), false, 'Default configured = true must be removed');
    assert.equal(mainSrc.includes('_reportEmailStatusCache ? Boolean(_reportEmailStatusCache.emailConfigured) : true'), false, 'All configured = true fallbacks must be removed');
  });

  console.log(`\nALL ${passed} REPORT EMAIL TESTS PASSED.`);
} finally {
  await stopServer(srv);
  try { mockBrevo.close(); } catch (_) { }
  await sleep(300);
  try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch (_) { }
}
