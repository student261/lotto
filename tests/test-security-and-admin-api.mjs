// ============================================================================
// Comprehensive Security & Admin API Verification Test Suite (Isolated Temp DATA_DIR)
// ============================================================================

import assert from 'assert';
import http from 'http';
import net from 'net';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'fs';
import { spawn, execSync } from 'child_process';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const REAL_SERVER_DATA = path.resolve(REPO_ROOT, 'server_data');
const tempDataDir = mkdtempSync(path.join(os.tmpdir(), 'lotto-sec-api-'));
if (path.resolve(tempDataDir).toLowerCase().startsWith(REAL_SERVER_DATA.toLowerCase())) {
  throw new Error('SAFETY ABORT: tempDataDir points into real server_data!');
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

function hashTestPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.pbkdf2Sync(pw, salt, 600000, 32, 'sha256').toString('hex');
  return `pbkdf2$sha256$600000$${salt}$${hash}`;
}

const PORT = await getFreePort();
const BASE_URL = `http://127.0.0.1:${PORT}`;
const ADMIN_STATE_FILE = path.join(tempDataDir, 'admin_state.json');

// Seed completely isolated admin_state, store_amigo, store_beta, and store users
const seedAdminState = {
  admins: [
    {
      id: 'adm_test_1',
      username: 'admin',
      password_hash: hashTestPassword('InitialBoot123!'),
      full_name: 'Platform Administrator',
      email: 'admin@iso.test',
      role: 'SUPER_ADMIN',
      is_active: 1
    }
  ],
  adminSessions: [],
  lotteryStates: [
    { code: 'GA', name: 'Georgia', bookDigits: 7, barcodeRule: 'GA', isActive: true },
    { code: 'SC', name: 'South Carolina', bookDigits: 6, barcodeRule: 'SC', isActive: true }
  ],
  stores: [
    {
      storeId: 'store_amigo',
      storeName: 'AMIGO FOOD MART',
      ownerUsername: 'amigo',
      lotteryJurisdiction: 'GA',
      lotteryState: 'GA',
      totalBoxes: 65,
      subscriptionStatus: 'ACTIVE',
      documentStatus: 'APPROVED',
      retailerAuthStatus: 'VALID',
      softwareAccessStatus: 'ACTIVE',
      authorizationStatus: 'APPROVED',
      operationalStatus: 'ACTIVE'
    },
    {
      storeId: 'store_beta',
      storeName: 'BETA SC MART',
      ownerUsername: 'beta_owner',
      lotteryJurisdiction: 'SC',
      lotteryState: 'SC',
      totalBoxes: 65,
      subscriptionStatus: 'ACTIVE',
      documentStatus: 'APPROVED',
      retailerAuthStatus: 'VALID',
      softwareAccessStatus: 'ACTIVE',
      authorizationStatus: 'APPROVED',
      operationalStatus: 'ACTIVE'
    }
  ],
  applications: [],
  storeUsers: [
    {
      id: 'usr_amigo_owner',
      storeId: 'store_amigo',
      username: 'amigo',
      email: 'amigo@iso.test',
      normalizedEmail: 'amigo@iso.test',
      fullName: 'Amigo Owner',
      role: 'STORE_OWNER',
      isStoreOwner: true,
      accountStatus: 'APPROVED',
      isActive: true,
      passwordHash: hashTestPassword('StoreOwner123!')
    },
    {
      id: 'usr_amigo_cashier',
      storeId: 'store_amigo',
      username: 'amigo_cashier',
      email: 'cashier@iso.test',
      normalizedEmail: 'cashier@iso.test',
      fullName: 'Amigo Cashier',
      role: 'CASHIER',
      isStoreOwner: false,
      accountStatus: 'APPROVED',
      isActive: true,
      passwordHash: hashTestPassword('CashierPass123!')
    },
    {
      id: 'usr_beta_owner',
      storeId: 'store_beta',
      username: 'beta_owner',
      email: 'beta@iso.test',
      normalizedEmail: 'beta@iso.test',
      fullName: 'Beta Owner',
      role: 'STORE_OWNER',
      isStoreOwner: true,
      accountStatus: 'APPROVED',
      isActive: true,
      passwordHash: hashTestPassword('BetaPass123!')
    }
  ],
  catalog: [
    { gameId: '1720', gameName: 'Hit 1000', gameCode: '1720', price: 20, packSize: 30, packValue: 600, isActive: true }
  ],
  ticketRequests: [],
  approvedTickets: [],
  allocations: [],
  auditLogs: [],
  feedback: []
};
writeFileSync(ADMIN_STATE_FILE, JSON.stringify(seedAdminState, null, 2), 'utf8');

for (const [sid, jur] of [['store_amigo', 'GA'], ['store_beta', 'SC']]) {
  writeFileSync(
    path.join(tempDataDir, `pos_state_${sid}.json`),
    JSON.stringify({
      storeId: sid,
      lotteryJurisdiction: jur,
      lotteryState: jur,
      totalSlots: 65,
      shiftNumber: 1,
      shiftStatus: 'SHIFT_NOT_STARTED',
      slots: [],
      inStockInventory: [],
      shiftHistory: [],
      dayReports: [],
      soldOutThisShift: [],
      serverRevision: 1
    }, null, 2),
    'utf8'
  );
}

let serverProcess = null;

function cleanup() {
  if (serverProcess) {
    try { serverProcess.kill('SIGTERM'); } catch (_) { }
    serverProcess = null;
  }
  try { rmSync(tempDataDir, { recursive: true, force: true }); } catch (_) { }
}
process.on('exit', cleanup);
process.on('SIGINT', () => { cleanup(); process.exit(1); });
process.on('SIGTERM', () => { cleanup(); process.exit(1); });

let passed = 0;
let failed = 0;

async function request(method, reqPath, body = null, headers = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(reqPath, BASE_URL);
    const reqHeaders = { 'Content-Type': 'application/json', ...headers };
    const payload = body ? JSON.stringify(body) : null;
    if (payload) reqHeaders['Content-Length'] = Buffer.byteLength(payload);

    const req = http.request(url, { method, headers: reqHeaders }, (res) => {
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(data); } catch (_) { }
        resolve({ status: res.statusCode, headers: res.headers, body: json || data });
      });
    });

    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function it(desc, fn) {
  try {
    await fn();
    console.log(`  ✓ PASS: ${desc}`);
    passed++;
  } catch (err) {
    console.error(`  ✗ FAIL: ${desc}`);
    console.error(`    ${err.message}`);
    failed++;
  }
}

console.log('\n====================================================');
console.log('   JACKPOTLO SECURITY & ADMIN API VERIFICATION      ');
console.log('====================================================\n');

const serverEnv = {
  ...process.env,
  DATA_DIR: tempDataDir,
  PORT: String(PORT),
  NO_SERVER_LISTEN: 'false',
  IS_TEST_BACKEND: 'true',
  ALLOW_JSON_ONLY_STORAGE: 'true',
  DB_HOST: '127.0.0.1',
  DB_PORT: '59999',
  MYSQL_URL: 'mysql://nobody:nobody@127.0.0.1:59999/jackpotlo_test',
  DATABASE_URL: 'mysql://nobody:nobody@127.0.0.1:59999/jackpotlo_test',
  DB_NAME: 'jackpotlo_test'
};

serverProcess = spawn(process.execPath, ['server.js'], {
  cwd: REPO_ROOT,
  env: serverEnv,
  stdio: 'ignore'
});

let serverReady = false;
for (let i = 0; i < 40; i++) {
  await new Promise(r => setTimeout(r, 200));
  try {
    const ping = await request('GET', '/api/health');
    if (ping.status) { serverReady = true; break; }
  } catch (_) {}
}
assert.ok(serverReady, 'Isolated security test server started on free port');

// Reset admin password to known secure test password using CLI script in isolated DATA_DIR
execSync('node scripts/manage-admin.cjs reset admin TestAdminPass123!', {
  cwd: REPO_ROOT,
  env: serverEnv
});

let validAdminToken = null;

// ----------------------------------------------------------------------------
// Test Group 1: Admin Authentication & Credential Security
// ----------------------------------------------------------------------------
console.log('--- Test Group 1: Admin Authentication & Credential Security ---');

await it('Rejects old/default "1234" password after reset', async () => {
  const res = await request('POST', '/api/auth/login', { username: 'admin', password: '1234' });
  assert.strictEqual(res.status, 401);
  assert.strictEqual(res.body.success, false);
});

await it('Logs in successfully with valid new password and returns cryptographically secure token', async () => {
  const res = await request('POST', '/api/auth/login', { username: 'admin', password: 'TestAdminPass123!' });
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.body.success, true);
  assert.strictEqual(res.body.isAdmin, true);
  assert.ok(res.body.token, 'Response must include token');

  const tokenParts = res.body.token.split('.');
  assert.strictEqual(tokenParts.length, 3, 'Token must have 3 dot-separated JWT segments (header.payload.signature)');
  assert.ok(res.body.token.length >= 64, 'Token must be cryptographically long (>= 64 chars)');

  const header = JSON.parse(Buffer.from(tokenParts[0], 'base64url').toString('utf8'));
  assert.strictEqual(header.alg, 'HS256', 'JWT algorithm must be HS256');
  assert.strictEqual(header.typ, 'JWT', 'JWT type must be JWT');

  const payload = JSON.parse(Buffer.from(tokenParts[1], 'base64url').toString('utf8'));
  assert.strictEqual(payload.sub, 'admin', 'JWT subject must match admin username');
  assert.strictEqual(payload.isAdmin, true, 'JWT payload must mark isAdmin true');

  validAdminToken = res.body.token;
});

// ----------------------------------------------------------------------------
// Test Group 2: requireAdminRole Cryptographic Verification
// ----------------------------------------------------------------------------
console.log('\n--- Test Group 2: requireAdminRole Cryptographic Verification ---');

await it('Rejects forged token with "adm_token_" prefix (returns 403 Forbidden)', async () => {
  const forgedTokens = [
    'adm_token_fake_12345',
    'adm_token_SUPER_ADMIN',
    'adm_token_1234',
    'adm_00000000000000000000000000000000',
    'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJmYWtlX2FkbWluIn0.invalidsignature'
  ];
  for (const fake of forgedTokens) {
    const res = await request('GET', '/api/admin/overview', null, { 'x-admin-token': fake });
    assert.strictEqual(res.status, 403, `Fake token "${fake}" must be rejected with 403`);
    assert.strictEqual(res.body.success, false);
  }
});

await it('Rejects request with empty or missing token (returns 403 Forbidden)', async () => {
  const res = await request('GET', '/api/admin/overview');
  assert.strictEqual(res.status, 403);
  assert.strictEqual(res.body.success, false);
});

await it('Accepts legitimately issued server-side session token (returns 200 OK)', async () => {
  const res = await request('GET', '/api/admin/overview', null, { 'x-admin-token': validAdminToken });
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.body.success, true);
  assert.ok('stats' in res.body);
  assert.ok(typeof res.body.stats.totalStores === 'number');
});

// ----------------------------------------------------------------------------
// Test Group 3: Ordinary Store User Receives 403 on ALL Admin Endpoints
// ----------------------------------------------------------------------------
console.log('\n--- Test Group 3: Ordinary Store User / Unauthorized 403 Forbidden on ALL Admin APIs ---');

const ordinaryUserHeaders = {
  'x-store-id': 'store_amigo',
  'x-user-role': 'CASHIER'
};

const adminEndpoints = [
  { method: 'GET', path: '/api/admin/overview' },
  { method: 'GET', path: '/api/admin/stores' },
  { method: 'POST', path: '/api/admin/stores/store_amigo/status', body: { authorizationStatus: 'SUSPENDED' } },
  { method: 'GET', path: '/api/admin/applications' },
  { method: 'POST', path: '/api/admin/applications/1/review', body: { decision: 'APPROVE' } },
  { method: 'GET', path: '/api/admin/catalog' },
  { method: 'POST', path: '/api/admin/catalog', body: { gameId: '9999', gameName: 'Hack' } },
  { method: 'GET', path: '/api/admin/ticket-requests' },
  { method: 'POST', path: '/api/admin/ticket-requests/1/review', body: { decision: 'APPROVE' } },
  { method: 'GET', path: '/api/admin/allocations' },
  { method: 'POST', path: '/api/admin/allocations', body: { storeId: 'store_amigo', gameId: '1650', packNumber: '111' } },
  { method: 'GET', path: '/api/admin/reports' },
  { method: 'GET', path: '/api/admin/audit-logs' },
  { method: 'POST', path: '/api/admin/change-password', body: { currentPassword: 'x', newPassword: 'y' } }
];

for (const ep of adminEndpoints) {
  await it(`Ordinary user receives 403 on ${ep.method} ${ep.path}`, async () => {
    const res = await request(ep.method, ep.path, ep.body || null, ordinaryUserHeaders);
    assert.strictEqual(res.status, 403, `Endpoint ${ep.path} must return 403`);
    assert.strictEqual(res.body.success, false);
  });
}

// ----------------------------------------------------------------------------
// Test Group 4: Session Lifecycle (Logout & Token Revocation)
// ----------------------------------------------------------------------------
console.log('\n--- Test Group 4: Session Lifecycle, Logout & Token Revocation ---');

await it('Admin can successfully log out and revoke server session token', async () => {
  let check = await request('GET', '/api/admin/overview', null, { 'x-admin-token': validAdminToken });
  assert.strictEqual(check.status, 200);

  const logoutRes = await request('POST', '/api/admin/logout', null, { 'x-admin-token': validAdminToken });
  assert.strictEqual(logoutRes.status, 200);
  assert.strictEqual(logoutRes.body.success, true);

  check = await request('GET', '/api/admin/overview', null, { 'x-admin-token': validAdminToken });
  assert.strictEqual(check.status, 403, 'Revoked token must return 403 Forbidden');
});

const reLoginRes = await request('POST', '/api/auth/login', { username: 'admin', password: 'TestAdminPass123!' });
assert.strictEqual(reLoginRes.status, 200);
validAdminToken = reLoginRes.body.token;

// ----------------------------------------------------------------------------
// Test Group 5: Store Auth, Feedback Route Hardening & Negative Isolation Checks
// ----------------------------------------------------------------------------
console.log('\n--- Test Group 5: Store Auth, Feedback Security & Ticket Allocation Separation ---');

const amigoOwnerLogin = await request('POST', '/api/auth/login', { identifier: 'amigo@iso.test', password: 'StoreOwner123!' });
assert.strictEqual(amigoOwnerLogin.status, 200, 'Amigo store owner logs in cleanly');
const amigoOwnerToken = amigoOwnerLogin.body.token;
const amigoAuthHeaders = { 'x-store-token': amigoOwnerToken, 'x-store-id': 'store_amigo' };

const amigoCashierLogin = await request('POST', '/api/auth/login', { identifier: 'cashier@iso.test', password: 'CashierPass123!' });
assert.strictEqual(amigoCashierLogin.status, 200, 'Amigo cashier logs in cleanly');
const amigoCashierToken = amigoCashierLogin.body.token;
const amigoCashierHeaders = { 'x-store-token': amigoCashierToken, 'x-store-id': 'store_amigo' };

const betaOwnerLogin = await request('POST', '/api/auth/login', { identifier: 'beta@iso.test', password: 'BetaPass123!' });
assert.strictEqual(betaOwnerLogin.status, 200, 'Beta store owner logs in cleanly');
const betaOwnerToken = betaOwnerLogin.body.token;

const testGameId = '1720';
const testPackNum = `9988${Math.floor(100 + Math.random() * 900)}`;

await it('Rejects unauthenticated requests (no token) with 401 AUTH_REQUIRED', async () => {
  const noTokEndpoints = [
    ['POST', '/api/feedback', { message: 'Unauth feedback attempt' }],
    ['POST', '/api/store/feedback', { message: 'Unauth feedback attempt' }],
    ['GET', '/api/store/requests?storeId=store_amigo', null],
    ['POST', '/api/store/requests', { storeId: 'store_amigo', gameId: testGameId }],
    ['GET', '/api/store/approved-tickets?storeId=store_amigo', null],
    ['GET', '/api/store/allocations?storeId=store_amigo', null],
    ['POST', '/api/store/receive-allocation', { allocationId: 1, storeId: 'store_amigo' }]
  ];
  for (const [m, p, b] of noTokEndpoints) {
    const r = await request(m, p, b);
    assert.strictEqual(r.status, 401, `${m} ${p} without token must return 401 (got ${r.status})`);
  }
});

await it('Rejects cross-store access (beta token targeting store_amigo) with 403 STORE_ACCESS_DENIED', async () => {
  const betaForAmigo = { 'x-store-token': betaOwnerToken, 'x-store-id': 'store_amigo' };
  const betaHeaders = { 'x-store-token': betaOwnerToken };
  const crossChecks = [
    ['POST', '/api/feedback', { storeId: 'store_amigo', message: 'Cross-store feedback' }, betaHeaders],
    ['POST', '/api/store/feedback', { storeId: 'store_amigo', message: 'Cross-store feedback' }, betaForAmigo],
    ['POST', '/api/store/requests', { storeId: 'store_amigo', gameId: testGameId }, betaForAmigo],
    ['GET', '/api/store/approved-tickets?storeId=store_amigo', null, betaHeaders],
    ['GET', '/api/store/allocations?storeId=store_amigo', null, betaHeaders],
    ['POST', '/api/store/receive-allocation', { allocationId: 1, storeId: 'store_amigo' }, betaHeaders],
    ['POST', '/api/sync-pos-state?storeId=store_amigo', { storeId: 'store_amigo', state: { storeId: 'store_amigo' } }, betaForAmigo]
  ];
  for (const [m, p, b, h] of crossChecks) {
    const r = await request(m, p, b, h);
    assert.strictEqual(r.status, 403, `Cross-store ${m} ${p} must return 403 (got ${r.status})`);
    assert.strictEqual(r.body.code, 'STORE_ACCESS_DENIED');
  }
});

await it('Rejects Admin session without storeId on store routes with 400 STORE_REQUIRED (no store_amigo fallback)', async () => {
  const adminNoStore = [
    ['POST', '/api/feedback', { message: 'Missing store' }],
    ['POST', '/api/store/feedback', { message: 'Missing store' }],
    ['GET', '/api/store/requests', null],
    ['POST', '/api/sync-pos-state', { state: { shiftStatus: 'SHIFT_NOT_STARTED' } }]
  ];
  for (const [m, p, b] of adminNoStore) {
    const r = await request(m, p, b, { 'x-admin-token': validAdminToken });
    assert.strictEqual(r.status, 400, `Admin without storeId on ${m} ${p} must return 400 (got ${r.status})`);
    assert.strictEqual(r.body.code, 'STORE_REQUIRED');
  }
});

await it('Authenticated feedback routes bind to store session without ever defaulting to store_amigo', async () => {
  const fbRes = await request('POST', '/api/feedback', {
    category: 'SCANNER',
    severity: 'LOW',
    message: 'Beta store scanner check without storeId field'
  }, { 'x-store-token': betaOwnerToken });
  assert.strictEqual(fbRes.status, 200);
  assert.strictEqual(fbRes.body.feedback?.storeId, 'store_beta');
});

await it('Rejects cashier from admin endpoints (403) while allowing cashier report correction with reason (200) and refusing blank reason (400)', async () => {
  const cashierAdminTry = await request('GET', '/api/admin/stores', null, amigoCashierHeaders);
  assert.strictEqual(cashierAdminTry.status, 403, 'Cashier token calling admin endpoint must return 403');

  const curRes = await request('GET', '/api/load-pos-state?storeId=store_amigo', null, amigoCashierHeaders);
  assert.strictEqual(curRes.status, 200);
  const baseState = curRes.body?.state || { storeId: 'store_amigo', lotteryJurisdiction: 'GA', slots: [], serverRevision: 1 };

  const cashierBlankTry = await request('POST', '/api/sync-pos-state?storeId=store_amigo', {
    storeId: 'store_amigo',
    state: {
      ...baseState,
      dayReportCorrections: [
        ...(baseState.dayReportCorrections || []),
        {
          id: 'cashier_blank_1',
          boxNumber: 9,
          packNumber: '0999999',
          field: 'sold',
          newOpen: 0,
          newClose: 10,
          newSold: 10,
          reason: '   ',
          correctedAt: new Date().toISOString()
        }
      ]
    }
  }, amigoCashierHeaders);
  assert.strictEqual(cashierBlankTry.status, 400, 'Cashier submitting blank-reason correction must return 400');
  assert.strictEqual(cashierBlankTry.body.code, 'REASON_REQUIRED');

  const cashierCorrTry = await request('POST', '/api/sync-pos-state?storeId=store_amigo', {
    storeId: 'store_amigo',
    state: {
      ...baseState,
      dayReportCorrections: [
        ...(baseState.dayReportCorrections || []),
        {
          id: 'cashier_valid_1',
          boxNumber: 9,
          packNumber: '0999999',
          field: 'sold',
          newOpen: 0,
          newClose: 10,
          newSold: 10,
          reason: 'Verified opening stub by cashier',
          correctedAt: new Date().toISOString()
        }
      ]
    }
  }, amigoCashierHeaders);
  assert.strictEqual(cashierCorrTry.status, 200, `Cashier submitting report correction with reason must return 200 (got ${cashierCorrTry.status}: ${JSON.stringify(cashierCorrTry.body)})`);
});

await it('Store requests ticket type (authenticated store token)', async () => {
  const reqRes = await request('POST', '/api/store/requests', {
    storeId: 'store_amigo',
    storeName: 'AMIGO FOOD MART',
    gameId: testGameId,
    requestedBy: 'amigo'
  }, amigoAuthHeaders);
  assert.ok(reqRes.status === 200 || reqRes.status === 400);
});

await it('Admin reviews and approves ticket request with decision reason', async () => {
  const listRes = await request('GET', '/api/admin/ticket-requests', null, { 'x-admin-token': validAdminToken });
  assert.strictEqual(listRes.status, 200);
  const pendingReq = (listRes.body.requests || []).find(r => r.storeId === 'store_amigo' && r.gameId === testGameId);
  assert.ok(pendingReq, 'Ticket request must exist in ticket requests list');

  const reviewRes = await request('POST', `/api/admin/ticket-requests/${pendingReq.id}/review`, {
    decision: 'APPROVE',
    adminUsername: 'admin',
    reason: 'Approved for premium counter sales'
  }, { 'x-admin-token': validAdminToken });

  assert.strictEqual(reviewRes.status, 200);
  assert.strictEqual(reviewRes.body.request.status, 'APPROVED');
  assert.strictEqual(reviewRes.body.request.adminDecisionReason, 'Approved for premium counter sales');
});

await it('Approving ticket does NOT add physical stock to store inventory', async () => {
  const approvedRes = await request('GET', '/api/store/approved-tickets?storeId=store_amigo', null, amigoAuthHeaders);
  assert.strictEqual(approvedRes.status, 200);
  const isApproved = (approvedRes.body.approved || []).some(g => String(g.gameId) === testGameId);
  assert.ok(isApproved, 'Game must be in approved tickets list');

  const allocsRes = await request('GET', '/api/store/allocations?storeId=store_amigo', null, amigoAuthHeaders);
  assert.strictEqual(allocsRes.status, 200);
  const hasPhysicalPack = (allocsRes.body.allocations || []).some(a => a.packNumber === testPackNum);
  assert.strictEqual(hasPhysicalPack, false, 'No physical pack must exist before stock allocation');
});

await it('GET /api/store/catalog requires auth (401), isolates stores (403), and allows admin with storeId', async () => {
  const unauthRes = await request('GET', '/api/store/catalog?storeId=store_amigo');
  assert.strictEqual(unauthRes.status, 401, `Logged-out catalog request must return 401 (got ${unauthRes.status})`);

  const crossRes = await request('GET', '/api/store/catalog?storeId=store_amigo', null, { 'x-store-token': betaOwnerToken });
  assert.strictEqual(crossRes.status, 403, `Store B asking for Store A catalog must return 403 (got ${crossRes.status})`);
  assert.strictEqual(crossRes.body.code, 'STORE_ACCESS_DENIED');

  const ownRes = await request('GET', '/api/store/catalog', null, { 'x-store-token': betaOwnerToken });
  assert.strictEqual(ownRes.status, 200, `Store B own catalog must succeed (got ${ownRes.status})`);
  const betaApproved = (ownRes.body.catalog || []).find(g => String(g.gameId) === testGameId);
  assert.strictEqual(Boolean(betaApproved?.isApproved), false, 'Store B catalog must NOT show Store A approvals');

  const ownAmigo = await request('GET', '/api/store/catalog', null, amigoAuthHeaders);
  assert.strictEqual(ownAmigo.status, 200);
  assert.strictEqual(Boolean((ownAmigo.body.catalog || []).find(g => String(g.gameId) === testGameId)?.isApproved), true, 'Store A sees its own approved status');

  const admNoStore = await request('GET', '/api/store/catalog', null, { 'x-admin-token': validAdminToken });
  assert.strictEqual(admNoStore.status, 400);
  assert.strictEqual(admNoStore.body.code, 'STORE_REQUIRED');

  const admWithStore = await request('GET', '/api/store/catalog?storeId=store_amigo', null, { 'x-admin-token': validAdminToken });
  assert.strictEqual(admWithStore.status, 200);
  assert.strictEqual(Boolean((admWithStore.body.catalog || []).find(g => String(g.gameId) === testGameId)?.isApproved), true);
});

await it('GET /api/views/:viewName is admin-only (401 logged-out, 403 store user, 400 invalid/SQLi name)', async () => {
  const unauthView = await request('GET', '/api/views/v_current_dispenser_rack');
  assert.strictEqual(unauthView.status, 401, `Logged-out /api/views must return 401 (got ${unauthView.status})`);

  const storeView = await request('GET', '/api/views/v_current_dispenser_rack', null, amigoAuthHeaders);
  assert.strictEqual(storeView.status, 403, `Store token on /api/views must return 403 (got ${storeView.status})`);

  const betaView = await request('GET', '/api/views/v_daily_sales_overview', null, { 'x-store-token': betaOwnerToken });
  assert.strictEqual(betaView.status, 403, `Other store token on /api/views must return 403 (got ${betaView.status})`);

  const sqliView = await request('GET', '/api/views/' + encodeURIComponent('v_current_dispenser_rack; DROP TABLE stores'), null, { 'x-admin-token': validAdminToken });
  assert.strictEqual(sqliView.status, 400, `SQLi/unlisted viewName must return 400 (got ${sqliView.status})`);

  const allowedOfflineView = await request('GET', '/api/views/v_current_dispenser_rack', null, { 'x-admin-token': validAdminToken });
  assert.strictEqual(allowedOfflineView.status, 503, `Allow-listed admin view passes auth/validation and fails closed when DB offline (got ${allowedOfflineView.status})`);
});

await it('server.js refuses direct spawn with test-like settings when DATA_DIR is omitted', async () => {
  const probePort = await getFreePort();
  const spawnChecks = [
    { label: 'dev loopback non-3001 port', extraEnv: { NODE_ENV: 'development', HOST: '127.0.0.1', PORT: String(probePort) } },
    { label: 'jackpotlo_test DB_NAME', extraEnv: { NODE_ENV: 'development', DB_NAME: 'jackpotlo_test', DB_HOST: '127.0.0.1' } }
  ];
  for (const sc of spawnChecks) {
    const res = await new Promise((resolve) => {
      const childEnv = { ...process.env, ...sc.extraEnv };
      delete childEnv.DATA_DIR;
      delete childEnv.IS_TEST_BACKEND;
      delete childEnv.NO_SERVER_LISTEN;
      delete childEnv.npm_lifecycle_event;
      const p = spawn(process.execPath, ['server.js'], { cwd: REPO_ROOT, env: childEnv, stdio: ['ignore', 'pipe', 'pipe'] });
      let errOut = '';
      p.stderr.on('data', d => { errOut += d.toString(); });
      p.on('exit', code => resolve({ code, errOut }));
      setTimeout(() => { try { p.kill('SIGKILL'); } catch {} }, 4000);
    });
    assert.notStrictEqual(res.code, 0, `${sc.label} without DATA_DIR must refuse to start`);
    assert.ok(res.errOut.includes('Refusing to run test with DATA_DIR'), `Expected DATA_DIR guard error for ${sc.label}: ${res.errOut}`);
  }
});

await it('Admin creates physical stock allocation in a separate step', async () => {
  const allocRes = await request('POST', '/api/admin/allocations', {
    allocationReference: `ALC-SEP-${Date.now().toString().slice(-4)}`,
    storeId: 'store_amigo',
    storeName: 'AMIGO FOOD MART',
    gameId: testGameId,
    gameName: 'Hit 1000',
    packNumber: testPackNum,
    packSize: 30,
    ticketPrice: 20,
    adminUsername: 'admin'
  }, { 'x-admin-token': validAdminToken });

  assert.strictEqual(allocRes.status, 200);
  assert.strictEqual(allocRes.body.success, true);
  assert.strictEqual(allocRes.body.allocation.packNumber, testPackNum);
  assert.strictEqual(allocRes.body.allocation.status, 'ALLOCATED');
});

await it('Store can now receive the allocated pack into inventory (authenticated store token)', async () => {
  const storeAllocs = await request('GET', '/api/store/allocations?storeId=store_amigo', null, amigoAuthHeaders);
  assert.strictEqual(storeAllocs.status, 200);
  const alloc = (storeAllocs.body.allocations || []).find(a => a.packNumber === testPackNum);
  assert.ok(alloc);

  const receiveRes = await request('POST', '/api/store/receive-allocation', {
    allocationId: alloc.id,
    storeId: 'store_amigo',
    receivedBy: 'amigo'
  }, amigoAuthHeaders);
  assert.strictEqual(receiveRes.status, 200);
  assert.strictEqual(receiveRes.body.success, true);
  assert.strictEqual(receiveRes.body.allocation.status, 'RECEIVED');
});

// ----------------------------------------------------------------------------
// Test Group 6: Password Change & Insecure Password Rejection
// ----------------------------------------------------------------------------
console.log('\n--- Test Group 6: Password Change & Insecure Password Rejection ---');

await it('Rejects short or insecure new passwords (min 8 characters, no "1234")', async () => {
  const res1 = await request('POST', '/api/admin/change-password', {
    currentPassword: 'TestAdminPass123!',
    newPassword: 'short'
  }, { 'x-admin-token': validAdminToken });
  assert.strictEqual(res1.status, 400);

  const res2 = await request('POST', '/api/admin/change-password', {
    currentPassword: 'TestAdminPass123!',
    newPassword: '1234'
  }, { 'x-admin-token': validAdminToken });
  assert.strictEqual(res2.status, 400);
});

await it('Admin can securely change password with PBKDF2-HMAC-SHA256 (600,000 iterations)', async () => {
  const res = await request('POST', '/api/admin/change-password', {
    currentPassword: 'TestAdminPass123!',
    newPassword: 'FinalSecurePass@2027!'
  }, { 'x-admin-token': validAdminToken });
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.body.success, true);

  const stData = JSON.parse(readFileSync(ADMIN_STATE_FILE, 'utf8'));
  const adminRec = stData.admins.find(a => a.username === 'admin');
  assert.ok(adminRec.password_hash.startsWith('pbkdf2$sha256$600000$'), 'Password hash must use PBKDF2-HMAC-SHA256 with 600,000 rounds');

  const newLogin = await request('POST', '/api/auth/login', { username: 'admin', password: 'FinalSecurePass@2027!' });
  assert.strictEqual(newLogin.status, 200);
  assert.strictEqual(newLogin.body.isAdmin, true);
});

// ----------------------------------------------------------------------------
// Test Group 7: Hash Backward Compatibility & Auto-Upgrade
// ----------------------------------------------------------------------------
console.log('\n--- Test Group 7: Hash Backward Compatibility & Auto-Upgrade ---');

await it('Supports legacy 10,000-round sha512 hash and auto-upgrades to 600,000-round sha256 on login', async () => {
  const legacySalt = 'abcdef1234567890abcdef1234567890';
  const legacyHex = crypto.pbkdf2Sync('LegacyPassword123!', legacySalt, 10000, 64, 'sha512').toString('hex');
  const legacyHash = `pbkdf2$10000$${legacySalt}$${legacyHex}`;

  const st = JSON.parse(readFileSync(ADMIN_STATE_FILE, 'utf8'));
  st.admins = st.admins.filter(a => a.username !== 'legacy_adm');
  st.admins.push({
    id: 'adm_legacy_test',
    username: 'legacy_adm',
    password_hash: legacyHash,
    full_name: 'Legacy Admin Test',
    email: 'legacy@jackpotlo.com',
    role: 'SUPER_ADMIN',
    is_active: 1
  });
  writeFileSync(ADMIN_STATE_FILE, JSON.stringify(st, null, 2), 'utf8');

  const legLogin = await request('POST', '/api/auth/login', { username: 'legacy_adm', password: 'LegacyPassword123!' });
  assert.strictEqual(legLogin.status, 200, 'Legacy credentials must be accepted');
  assert.strictEqual(legLogin.body.isAdmin, true);

  const updatedSt = JSON.parse(readFileSync(ADMIN_STATE_FILE, 'utf8'));
  const updatedAdmin = updatedSt.admins.find(a => a.username === 'legacy_adm');
  assert.ok(updatedAdmin, 'Legacy admin record must exist');
  assert.ok(updatedAdmin.password_hash.startsWith('pbkdf2$sha256$600000$'), 'Legacy hash must be automatically upgraded to 600,000 rounds sha256');

  const upgradedLogin = await request('POST', '/api/auth/login', { username: 'legacy_adm', password: 'LegacyPassword123!' });
  assert.strictEqual(upgradedLogin.status, 200, 'Login with upgraded hash must succeed');

  updatedSt.admins = updatedSt.admins.filter(a => a.username !== 'legacy_adm');
  writeFileSync(ADMIN_STATE_FILE, JSON.stringify(updatedSt, null, 2), 'utf8');
});

await it('CLI management tool creates admin with 600,000-round hash and resets securely', async () => {
  execSync('node scripts/manage-admin.cjs create clitest SecCliPass889! "CLI Officer" "cliofficer@jackpotlo.com"', {
    cwd: REPO_ROOT,
    env: serverEnv
  });
  let st = JSON.parse(readFileSync(ADMIN_STATE_FILE, 'utf8'));
  let cliAdm = st.admins.find(a => a.username === 'clitest');
  assert.ok(cliAdm, 'Created admin must exist');
  assert.ok(cliAdm.password_hash.startsWith('pbkdf2$sha256$600000$'), 'Created admin hash must be 600,000-round sha256');

  const res1 = await request('POST', '/api/auth/login', { username: 'clitest', password: 'SecCliPass889!' });
  assert.strictEqual(res1.status, 200);

  execSync('node scripts/manage-admin.cjs reset clitest NewCliPass999!', {
    cwd: REPO_ROOT,
    env: serverEnv
  });
  st = JSON.parse(readFileSync(ADMIN_STATE_FILE, 'utf8'));
  cliAdm = st.admins.find(a => a.username === 'clitest');
  assert.ok(cliAdm.password_hash.startsWith('pbkdf2$sha256$600000$'), 'Reset hash must be 600,000-round sha256');

  const oldRes = await request('POST', '/api/auth/login', { username: 'clitest', password: 'SecCliPass889!' });
  assert.strictEqual(oldRes.status, 401);

  const newRes = await request('POST', '/api/auth/login', { username: 'clitest', password: 'NewCliPass999!' });
  assert.strictEqual(newRes.status, 200);

  st.admins = st.admins.filter(a => a.username !== 'clitest');
  writeFileSync(ADMIN_STATE_FILE, JSON.stringify(st, null, 2), 'utf8');
});

console.log('\n====================================================');
console.log(`   TEST RESULTS: Passed: ${passed}, Failed: ${failed}`);
console.log('====================================================\n');

if (failed > 0) {
  cleanup();
  process.exit(1);
} else {
  console.log('🎉 ALL SECURITY & ADMIN API TESTS PASSED PERFECTLY!\n');
  cleanup();
  process.exit(0);
}
