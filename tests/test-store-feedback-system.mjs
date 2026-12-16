// Automated Verification Suite for Store Feedback & Issue Reporting System (Isolated Server + Authenticated Store Session)
import assert from 'assert';
import crypto from 'crypto';
import fs from 'fs';
import net from 'net';
import os from 'os';
import path from 'path';
import { spawn } from 'child_process';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const REAL_SERVER_DATA = path.resolve(REPO_ROOT, 'server_data');
const sleep = ms => new Promise(r => setTimeout(r, ms));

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

function makeHash(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.pbkdf2Sync(pw, salt, 600000, 32, 'sha256').toString('hex');
  return `pbkdf2$sha256$600000$${salt}$${hash}`;
}

async function runTests() {
  console.log('=== STORE FEEDBACK & ISSUE REPORTING VERIFICATION (ISOLATED) ===\n');

  const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lotto-feedback-iso-'));
  if (path.resolve(tempDataDir).toLowerCase().startsWith(REAL_SERVER_DATA.toLowerCase())) {
    throw new Error('SAFETY ABORT: tempDataDir points into real server_data!');
  }

  const admPass = 'AdmFeedbackTest123!';
  const storePass = 'StoreFeedbackTest123!';
  const sid = 'store_feedback_iso';
  fs.writeFileSync(path.join(tempDataDir, 'admin_state.json'), JSON.stringify({
    admins: [{ id: 'adm1', username: 'admin', password_hash: makeHash(admPass), role: 'SUPER_ADMIN', is_active: 1 }],
    adminSessions: [],
    lotteryStates: [
      { code: 'GA', name: 'Georgia', bookDigits: 7, barcodeRule: 'GA', firstTicketNumber: 1, numberingDirection: 'ASC', isActive: true }
    ],
    stores: [
      {
        storeId: sid, storeName: 'FEEDBACK TEST MART', ownerUsername: 'fb_owner',
        lotteryJurisdiction: 'GA', lotteryState: 'GA', totalBoxes: 65,
        subscriptionStatus: 'ACTIVE', documentStatus: 'APPROVED', retailerAuthStatus: 'VALID',
        softwareAccessStatus: 'ACTIVE', authorizationStatus: 'APPROVED', operationalStatus: 'ACTIVE'
      }
    ],
    storeUsers: [
      {
        id: 'u_fb_owner', storeId: sid, username: 'fb_owner', email: 'fb.owner@iso.test',
        normalizedEmail: 'fb.owner@iso.test', fullName: 'Maulik Feedback',
        passwordHash: makeHash(storePass), role: 'STORE_OWNER', isStoreOwner: true,
        accountStatus: 'APPROVED', isActive: true
      }
    ],
    applications: [], catalog: [], ticketRequests: [], approvedTickets: [], allocations: [], auditLogs: [], feedback: []
  }, null, 2));

  fs.writeFileSync(path.join(tempDataDir, `pos_state_${sid}.json`), JSON.stringify({
    storeId: sid, storeName: 'FEEDBACK TEST MART', lotteryJurisdiction: 'GA', lotteryState: 'GA',
    totalSlots: 65, shiftNumber: 1, shiftStatus: 'IN_PROGRESS',
    slots: Array.from({ length: 65 }, (_, i) => ({ boxNumber: i + 1, status: 'EMPTY', packNumber: null })),
    inStockInventory: [], shiftHistory: [], dayReports: [], soldOutThisShift: [], serverRevision: 1
  }, null, 2));

  const apiPort = await getFreePort();
  const BASE_URL = `http://127.0.0.1:${apiPort}`;
  const serverProc = spawn(process.execPath, ['server.js'], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      PORT: String(apiPort),
      NO_SERVER_LISTEN: 'false',
      DATA_DIR: tempDataDir,
      IS_TEST_BACKEND: 'true',
      ALLOW_JSON_ONLY_STORAGE: 'true',
      DB_HOST: '127.0.0.1',
      DB_PORT: '59999',
      MYSQL_URL: 'mysql://nobody:nobody@127.0.0.1:59999/jackpotlo_test',
      DATABASE_URL: 'mysql://nobody:nobody@127.0.0.1:59999/jackpotlo_test',
      DB_NAME: 'jackpotlo_test'
    },
    stdio: 'ignore'
  });

  try {
    let up = false;
    for (let i = 0; i < 40; i++) {
      try {
        const r = await fetch(`${BASE_URL}/api/subscription/plans`);
        if (r.ok) { up = true; break; }
      } catch {}
      await sleep(200);
    }
    assert.strictEqual(up, true, 'Isolated feedback test server must start');

    // Step 1: Admin Login & Store Login to get tokens
    console.log('[1] Logging in as Platform Administrator & Store Owner...');
    const loginRes = await fetch(`${BASE_URL}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: admPass, mode: 'ADMIN' })
    });
    const loginData = await loginRes.json();
    assert.strictEqual(loginData.success, true, 'Admin login must succeed');
    const adminToken = loginData.token;

    const storeLoginRes = await fetch(`${BASE_URL}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: 'fb.owner@iso.test', password: storePass })
    });
    const storeLoginData = await storeLoginRes.json();
    assert.strictEqual(storeLoginData.success, true, 'Store login must succeed');
    const storeToken = storeLoginData.token;
    console.log('✓ Admin & Store Owner authenticated with secure tokens.');

    // Step 1b: Unauthenticated feedback rejected with 401
    const unauthFbRes = await fetch(`${BASE_URL}/api/feedback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'Should fail without auth' })
    });
    assert.strictEqual(unauthFbRes.status, 401, 'Unauthenticated feedback must return 401 AUTH_REQUIRED');
    console.log('✓ Unauthenticated feedback securely rejected with 401.');

    // Step 2: Store submits feedback (e.g. scanner issue on game #1658)
    console.log('\n[2] Authenticated store user submits feedback / bug report...');
    const storeHeaders = {
      'Content-Type': 'application/json',
      'x-store-token': storeToken,
      'x-store-id': sid
    };
    const submitRes = await fetch(`${BASE_URL}/api/feedback`, {
      method: 'POST',
      headers: storeHeaders,
      body: JSON.stringify({
        storeId: sid,
        storeName: 'FEEDBACK TEST MART',
        userId: 'u_fb_owner',
        cashierName: 'Maulik',
        category: 'SCANNER',
        severity: 'HIGH',
        subject: 'Barcode scanner intermittent delay on ticket #1658',
        message: 'When scanning Game #1658 14-digit barcode ending in 0290, scanner beeps but dispenser box takes 2 seconds to register.',
        systemContext: {
          registerName: 'Register 1',
          shiftNumber: 13,
          shiftStatus: 'IN_PROGRESS'
        }
      })
    });

    const submitData = await submitRes.json();
    assert.strictEqual(submitRes.status, 200, 'Authenticated feedback submission must return 200');
    assert.strictEqual(submitData.success, true, 'Feedback submission must succeed');
    assert.ok(submitData.feedback?.id, 'Feedback item must receive a unique ID');
    assert.strictEqual(submitData.feedback.storeId, sid, 'Feedback must bind to authenticated storeId');
    assert.strictEqual(submitData.feedback.status, 'PENDING', 'New feedback must start in PENDING status');
    assert.strictEqual(submitData.feedback.category, 'SCANNER');
    assert.strictEqual(submitData.feedback.severity, 'HIGH');
    const feedbackId = submitData.feedback.id;
    console.log(`✓ Feedback submitted successfully with ID: ${feedbackId}`);

    // Step 3: Rejection on missing message (with auth)
    console.log('\n[3] Testing validation: rejection on empty message...');
    const emptyRes = await fetch(`${BASE_URL}/api/feedback`, {
      method: 'POST',
      headers: storeHeaders,
      body: JSON.stringify({ storeId: sid, message: '' })
    });
    assert.strictEqual(emptyRes.status, 400, 'Empty message must return 400 Bad Request');
    console.log('✓ Empty feedback properly rejected with 400 Bad Request.');

    // Step 4: Unauthorized access to admin feedback endpoint rejected with 403
    console.log('\n[4] Testing authorization: non-admin access to admin feedback...');
    const unauthRes = await fetch(`${BASE_URL}/api/admin/feedback`);
    assert.strictEqual(unauthRes.status, 403, 'Unauthorized access without token must return 403');
    console.log('✓ Non-admin access securely blocked with 403 Forbidden.');

    // Step 5: Admin retrieves feedback list
    console.log('\n[5] Platform Administrator retrieves feedback list...');
    const listRes = await fetch(`${BASE_URL}/api/admin/feedback`, {
      headers: { 'x-admin-token': adminToken }
    });
    assert.strictEqual(listRes.status, 200, 'Admin request must return 200 OK');
    const listData = await listRes.json();
    assert.strictEqual(listData.success, true);
    assert.ok(Array.isArray(listData.feedback), 'Feedback must be returned as an array');
    const createdItem = listData.feedback.find(f => f.id === feedbackId);
    assert.ok(createdItem, 'Submitted feedback must appear in admin list');
    assert.strictEqual(createdItem.storeName, 'FEEDBACK TEST MART');
    console.log(`✓ Feedback found in admin list. Total items: ${listData.feedback.length}, Pending: ${listData.pendingCount}`);

    // Step 6: Admin reviews and updates feedback status
    console.log('\n[6] Administrator reviews feedback and marks as IN_PROGRESS...');
    const reviewRes1 = await fetch(`${BASE_URL}/api/admin/feedback/${feedbackId}/review`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-admin-token': adminToken
      },
      body: JSON.stringify({
        status: 'IN_PROGRESS',
        adminNotes: 'Investigating barcode parser timing on 14-digit layout B.'
      })
    });
    const reviewData1 = await reviewRes1.json();
    assert.strictEqual(reviewData1.success, true);
    assert.strictEqual(reviewData1.feedback.status, 'IN_PROGRESS');
    assert.strictEqual(reviewData1.feedback.adminNotes, 'Investigating barcode parser timing on 14-digit layout B.');
    console.log('✓ Feedback status successfully updated to IN_PROGRESS.');

    // Step 7: Admin resolves feedback
    console.log('\n[7] Administrator marks feedback as RESOLVED with resolution notes...');
    const reviewRes2 = await fetch(`${BASE_URL}/api/admin/feedback/${feedbackId}/review`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-admin-token': adminToken
      },
      body: JSON.stringify({
        status: 'RESOLVED',
        adminNotes: 'Resolved: Barcode parser optimized with 0-delay instant pattern matcher.'
      })
    });
    const reviewData2 = await reviewRes2.json();
    assert.strictEqual(reviewData2.success, true);
    assert.strictEqual(reviewData2.feedback.status, 'RESOLVED');
    console.log('✓ Feedback status successfully updated to RESOLVED.');

    // Step 8: Verify Admin Overview includes feedback stats
    console.log('\n[8] Checking Admin Overview metrics...');
    const overviewRes = await fetch(`${BASE_URL}/api/admin/overview`, {
      headers: { 'x-admin-token': adminToken }
    });
    const overviewData = await overviewRes.json();
    assert.strictEqual(overviewData.success, true);
    assert.ok(overviewData.stats.pendingFeedback !== undefined, 'Overview stats must include pendingFeedback');
    assert.ok(Array.isArray(overviewData.recentFeedback), 'Overview must include recentFeedback list');
    console.log(`✓ Overview stats verified: pendingFeedback=${overviewData.stats.pendingFeedback}, recentFeedbackCount=${overviewData.recentFeedback.length}`);

    console.log('\n====================================================');
    console.log('ALL STORE FEEDBACK SYSTEM TESTS PASSED SUCCESSFULLY!');
    console.log('====================================================');
  } finally {
    try { serverProc.kill(); } catch {}
    try { fs.rmSync(tempDataDir, { recursive: true, force: true }); } catch {}
  }
}

runTests().catch(err => {
  console.error('FEEDBACK TEST SUITE FAILED:', err);
  process.exit(1);
});
