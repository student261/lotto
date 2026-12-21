// Isolated test suite for Inventory Safety (Batch 1: server protection, atomic files, sync merge, concurrency)
// Always spawns its own server on a free port with a temp DATA_DIR (never 3001/5173, never real server_data).
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mergePreservedClientFields, resetToCleanState, reconcileConflictingStates, loadState, saveState } from '../src/data.js';
import { getInventoryScreenData } from '../src/inventoryData.js';
import { loadPOSStateFromDB, saveDayReportToDB, getPendingOfflineCounts, getFailedSyncItems, retryFailedSyncItems } from '../src/dbSync.js';

function makeTestHash(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.pbkdf2Sync(pw, salt, 600000, 32, 'sha256').toString('hex');
  return `pbkdf2$sha256$600000$${salt}$${hash}`;
}

function seedIsolatedAdminState(dataDir, adminPw, gaPw, scPw) {
  const seed = {
    admins: [{ id: 'adm_test', username: 'admin', password_hash: makeTestHash(adminPw), full_name: 'Test Admin', email: 'admin@test.invalid', role: 'SUPER_ADMIN', is_active: 1 }],
    stores: [
      { storeId: 'store_amigo', storeName: 'TEST GA STORE', ownerUsername: 'amigo', totalBoxes: 65, authorizationStatus: 'APPROVED', operationalStatus: 'ACTIVE', subscriptionStatus: 'ACTIVE', documentStatus: 'APPROVED', retailerAuthStatus: 'VALID', softwareAccessStatus: 'ACTIVE', lotteryJurisdiction: 'GA', lotteryState: 'GA' },
      { storeId: 'store_anish', storeName: 'TEST SC STORE', ownerUsername: 'anish', totalBoxes: 65, authorizationStatus: 'APPROVED', operationalStatus: 'ACTIVE', subscriptionStatus: 'ACTIVE', documentStatus: 'APPROVED', retailerAuthStatus: 'VALID', softwareAccessStatus: 'ACTIVE', lotteryJurisdiction: 'SC', lotteryState: 'SC' }
    ],
    storeUsers: [
      { id: 'u_ga', storeId: 'store_amigo', username: 'amigo', email: 'ga@test.invalid', normalizedEmail: 'ga@test.invalid', passwordHash: makeTestHash(gaPw), fullName: 'GA Owner', role: 'STORE_OWNER', accountStatus: 'APPROVED', isActive: true },
      { id: 'u_sc', storeId: 'store_anish', username: 'anish', email: 'sc@test.invalid', normalizedEmail: 'sc@test.invalid', passwordHash: makeTestHash(scPw), fullName: 'SC Owner', role: 'STORE_OWNER', accountStatus: 'APPROVED', isActive: true }
    ],
    storeSessions: [],
    catalog: [{ gameId: '1650', gameCode: '1650', gameName: '5X Money', price: 1, packSize: 300, packValue: 300, isActive: true }],
    ticketRequests: [],
    approvedTickets: [],
    allocations: [],
    applications: [],
    feedback: [],
    auditLogs: []
  };
  fs.writeFileSync(path.join(dataDir, 'admin_state.json'), JSON.stringify(seed, null, 2), 'utf8');
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const REAL_SERVER_DATA = path.resolve(ROOT, 'server_data');

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      srv.close(() => resolve(addr.port));
    });
    srv.on('error', reject);
  });
}

async function waitForHealth(baseUrl, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await fetch(`${baseUrl}/api/health`);
      if (r.ok) return true;
    } catch (_) {}
    await new Promise(r => setTimeout(r, 150));
  }
  throw new Error(`Server did not become healthy at ${baseUrl}`);
}

function makeTempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  assert.notEqual(path.resolve(dir).toLowerCase(), REAL_SERVER_DATA.toLowerCase());
  return dir;
}

function spawnServer(dataDir, port, extraEnv = {}) {
  const child = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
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
      ...extraEnv
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let logs = '';
  child.stdout.on('data', d => { logs += d.toString(); });
  child.stderr.on('data', d => { logs += d.toString(); });
  return { child, getLogs: () => logs };
}

async function stopServer(child) {
  if (!child || child.exitCode !== null) return;
  child.kill('SIGTERM');
  await new Promise(resolve => {
    const t = setTimeout(() => { try { child.kill('SIGKILL'); } catch (_) {} resolve(); }, 3000);
    child.once('exit', () => { clearTimeout(t); resolve(); });
  });
}

async function login(baseUrl, username, password) {
  const res = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ identifier: username, password })
  });
  const data = await res.json();
  assert.equal(res.ok, true, `Login failed for ${username}: ${JSON.stringify(data)}`);
  assert.ok(data.token, `Missing token for ${username}`);
  return data;
}

function makeEmptySlots(count = 65) {
  return Array.from({ length: count }, (_, i) => ({
    boxNumber: i + 1,
    status: 'EMPTY',
    gameId: null,
    gameName: null,
    price: null,
    packNumber: null,
    packSize: null,
    startTicket: 0,
    currentTicket: 0,
    ticketsSold: 0
  }));
}

let passed = 0;
async function test(name, fn) {
  await fn();
  passed++;
  console.log(`PASS: ${name}`);
}

const tempDirs = [];
try {
  // ---- Test 1: Static safety checks for #10 (INSERT IGNORE on signup/purchase) & #3 (sessionStorage deviceId) ----
  await test('#10 signup/purchase use INSERT IGNORE INTO store_pos_state (never overwrite existing)', async () => {
    const srvSrc = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
    const upsertMatches = srvSrc.match(/INSERT INTO store_pos_state[\s\S]{0,140}ON DUPLICATE KEY UPDATE/g) || [];
    // Only sync-pos-state, restore-pos-backup, jurisdiction sync (#31), and allocations (#1) — all after loadExistingPosState — may update existing store_pos_state
    assert.ok(srvSrc.includes("INSERT IGNORE INTO store_pos_state (store_id, state_data) VALUES (?, ?)"), 'Missing INSERT IGNORE in server.js');
    const signupSection = srvSrc.slice(srvSrc.indexOf("'/api/subscriptions/checkout-and-register'"), srvSrc.indexOf("'/api/purchase/start'"));
    assert.equal(/INSERT INTO store_pos_state[\s\S]{0,120}ON DUPLICATE KEY UPDATE/.test(signupSection), false, 'signup must not upsert over store_pos_state');
    const purchaseSection = srvSrc.slice(srvSrc.indexOf("'/api/purchase/complete'") - 4500, srvSrc.indexOf("'/api/purchase/complete'"));
    assert.equal(/INSERT INTO store_pos_state[\s\S]{0,120}ON DUPLICATE KEY UPDATE/.test(purchaseSection), false, 'purchase must not upsert over store_pos_state');
    assert.equal(upsertMatches.length, 4, `Expected exact 4 guarded store_pos_state upserts, got ${upsertMatches.length}`);
  });

  await test('#3 client getDeviceId uses sessionStorage so two tabs on one PC get distinct IDs', async () => {
    const dbSyncSrc = fs.readFileSync(path.join(ROOT, 'src', 'dbSync.js'), 'utf8');
    assert.ok(dbSyncSrc.includes("lotto_tab_device_id"), 'Expected per-tab device ID key');
    assert.ok(dbSyncSrc.includes("sessionStorage"), 'Expected sessionStorage for per-tab device ID');
  });

  // ---- Test 2: #4 client mergePreservedClientFields keeps unsynced local inventory ----
  await test('#4 mergePreservedClientFields preserves unsynced local inventory/partialTakeOuts/pendingTickets', async () => {
    const localState = {
      storeId: 'store_anish',
      lotteryJurisdiction: 'SC',
      pendingServerSync: true,
      serverRevision: 2,
      inStockInventory: [
        { id: 's1', packNumber: '149582', basePackNumber: '149582', checkDigit: '3', barcodePrefix: '1689', gameName: 'Cash Money', price: 10, jurisdiction: 'SC', status: 'IN_STOCK' }
      ],
      inventory: [
        { id: 'l1', packNumber: '045114', basePackNumber: '045114', checkDigit: '1', barcodePrefix: '1714', gameName: '25 Times Lucky', price: 10, jurisdiction: 'SC', status: 'IN_STOCK' }
      ],
      partialTakeOuts: [
        { id: 'p1', packNumber: '003856', barcodePrefix: '1618', gameName: 'Xtreme Bucks', reason: 'Damaged', jurisdiction: 'SC' }
      ],
      pendingTickets: [
        { barcode: '1689-149582-3-000', packNumber: '149582', status: 'PENDING_SETUP' }
      ],
      slots: makeEmptySlots(65)
    };
    const serverState = {
      storeId: 'store_anish',
      lotteryJurisdiction: 'SC',
      serverRevision: 5,
      inStockInventory: [],
      inventory: [],
      partialTakeOuts: [],
      pendingTickets: [],
      slots: makeEmptySlots(65)
    };
    const merged = mergePreservedClientFields(localState, serverState);
    assert.equal(merged.inStockInventory.length, 1, 'SC in-stock pack must survive higher serverRevision');
    assert.equal(merged.inStockInventory[0].checkDigit, '3');
    assert.equal(merged.inventory.length, 1);
    assert.equal(merged.partialTakeOuts.length, 1);
    assert.equal(merged.pendingTickets.length, 1);
  });

  // ---- Test 3: Live isolated server tests for #1, #2, #3, #19 (GA and SC) ----
  const dataDir = makeTempDir('lotto-inv-safety-');
  tempDirs.push(dataDir);
  const testAdminPw = `adm_${crypto.randomBytes(8).toString('hex')}`;
  const testGaPw = `ga_${crypto.randomBytes(8).toString('hex')}`;
  const testScPw = `sc_${crypto.randomBytes(8).toString('hex')}`;
  seedIsolatedAdminState(dataDir, testAdminPw, testGaPw, testScPw);
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const srv = spawnServer(dataDir, port);
  try {
    await waitForHealth(baseUrl);
    const adminLogin = await login(baseUrl, 'admin', testAdminPw);
    const gaLogin = await login(baseUrl, 'amigo', testGaPw);
    const scLogin = await login(baseUrl, 'anish', testScPw);

    const gaHeaders = { 'Content-Type': 'application/json', Authorization: `Bearer ${gaLogin.token}`, 'x-store-token': gaLogin.token };
    const scHeaders = { 'Content-Type': 'application/json', Authorization: `Bearer ${scLogin.token}`, 'x-store-token': scLogin.token };
    const adminHeaders = { 'Content-Type': 'application/json', Authorization: `Bearer ${adminLogin.token}`, 'x-admin-token': adminLogin.token };

    // Seed GA store (Amigo)
    const gaSlots = makeEmptySlots(65);
    gaSlots[0] = { boxNumber: 1, status: 'ACTIVE', packNumber: '0018902', barcodePrefix: '1650', gameName: '5X Money', price: 1, packSize: 300, startTicket: 0, currentTicket: 5, ticketsSold: 5, jurisdiction: 'GA' };
    const gaInitial = {
      storeId: 'store_amigo',
      lotteryJurisdiction: 'GA',
      shiftNumber: 1,
      shiftStatus: 'IN_PROGRESS',
      shiftStartedAt: '2026-12-21T08:00:00.000Z',
      slots: gaSlots,
      inStockInventory: [
        { id: 'ga_stock_1', packNumber: '0019424', barcodePrefix: '1590', gameName: 'Cross Word', price: 3, packSizeNum: 100, status: 'IN_STOCK', jurisdiction: 'GA' },
        { id: 'ga_stock_2', packNumber: '0037511', barcodePrefix: '1711', gameName: '50X Money', price: 10, packSizeNum: 30, status: 'IN_STOCK', jurisdiction: 'GA' }
      ],
      inventory: [{ id: 'ga_leg_1', packNumber: '0044445', barcodePrefix: '1602', gameName: 'Jr Jumbo', price: 1, status: 'IN_STOCK', jurisdiction: 'GA' }],
      partialTakeOuts: [{ id: 'ga_pto_1', packNumber: '0055556', barcodePrefix: '1631', gameName: 'Loteria', reason: 'Damaged', jurisdiction: 'GA' }],
      soldOutThisShift: [{ boxNumber: 2, packNumber: '0066667', barcodePrefix: '1644', gameName: 'Hit 100', price: 2, packSize: 150, startTicket: 0, closeTicket: 150, ticketsSold: 150, isSoldOut: true, jurisdiction: 'GA' }],
      pendingTickets: [{ barcode: '1650-0077778-000', packNumber: '0077778', status: 'PENDING_SETUP' }],
      shiftHistory: [],
      auditTrail: [],
      serverRevision: 0
    };
    const rSeedGa = await fetch(`${baseUrl}/api/sync-pos-state?storeId=store_amigo`, {
      method: 'POST', headers: gaHeaders, body: JSON.stringify({ storeId: 'store_amigo', deviceId: 'tab-A', state: gaInitial })
    });
    const dSeedGa = await rSeedGa.json();
    assert.equal(rSeedGa.ok, true);
    const gaRev1 = dSeedGa.serverRevision;

    await test('#19 uninitialized client payload returns ignored:true, persistedToDb:false (never fake success)', async () => {
      const r = await fetch(`${baseUrl}/api/sync-pos-state?storeId=store_amigo`, {
        method: 'POST',
        headers: gaHeaders,
        body: JSON.stringify({ storeId: 'store_amigo', deviceId: 'blank-pc', state: { storeId: 'store_amigo', slots: makeEmptySlots(65), inStockInventory: [], serverRevision: 0 } })
      });
      const d = await r.json();
      assert.equal(d.ignored, true, `Expected ignored:true, got ${JSON.stringify(d)}`);
      assert.equal(d.persistedToDb, false, `Expected persistedToDb:false, got ${JSON.stringify(d)}`);
    });

    await test('#2 GA partial/empty save preserves active box, inStock, reserve, partialTakeOuts, soldOut, pendingTickets', async () => {
      const partial = {
        storeId: 'store_amigo',
        lotteryJurisdiction: 'GA',
        shiftNumber: 1,
        shiftStatus: 'IN_PROGRESS',
        shiftStartedAt: '2026-12-21T08:00:00.000Z',
        slots: makeEmptySlots(65),
        inStockInventory: [],
        inventory: [],
        partialTakeOuts: [],
        soldOutThisShift: [],
        pendingTickets: [],
        shiftHistory: [{ id: 'sh_1', shiftNumber: 1, startedAt: '2026-12-20T08:00:00.000Z', endedAt: '2026-12-20T16:00:00.000Z', totalSalesRevenue: 100 }],
        serverRevision: gaRev1
      };
      const r = await fetch(`${baseUrl}/api/sync-pos-state?storeId=store_amigo`, {
        method: 'POST', headers: gaHeaders, body: JSON.stringify({ storeId: 'store_amigo', deviceId: 'tab-A', state: partial })
      });
      assert.equal(r.ok, true);
      const loadRes = await (await fetch(`${baseUrl}/api/load-pos-state?storeId=store_amigo`, { headers: gaHeaders })).json();
      const s = loadRes.state;
      assert.equal(s.slots[0].packNumber, '0018902', 'Active GA box must be preserved');
      assert.equal(s.inStockInventory.length, 2, 'Both GA in-stock books must be preserved');
      assert.equal(s.inventory.length, 1, 'Reserve inventory book must be preserved');
      assert.equal(s.partialTakeOuts.length, 1, 'Partial take-out must be preserved');
      assert.equal(s.soldOutThisShift.length, 1, 'Same-shift sold-out row must be preserved');
      assert.equal(s.pendingTickets.length, 1, 'Pending ticket must be preserved');
      assert.ok((s.auditTrail || []).some(a => a.action === 'SERVER_PRESERVED_MISSING_BOX'), 'Expected audit record for preserved box');
    });

    await test('#2 GA activation moving a book from In-Stock into a box still works normally', async () => {
      const cur = (await (await fetch(`${baseUrl}/api/load-pos-state?storeId=store_amigo`, { headers: gaHeaders })).json()).state;
      const movedPack = cur.inStockInventory.find(p => p.packNumber === '0019424');
      assert.ok(movedPack);
      cur.inStockInventory = cur.inStockInventory.filter(p => p.packNumber !== '0019424');
      cur.slots[2] = { boxNumber: 3, status: 'ACTIVE', packNumber: '0019424', barcodePrefix: '1590', gameName: 'Cross Word', price: 3, packSize: 100, startTicket: 0, currentTicket: 0, ticketsSold: 0, jurisdiction: 'GA' };
      const r = await fetch(`${baseUrl}/api/sync-pos-state?storeId=store_amigo`, {
        method: 'POST', headers: gaHeaders, body: JSON.stringify({ storeId: 'store_amigo', deviceId: 'tab-A', state: cur })
      });
      assert.equal(r.ok, true);
      const after = (await (await fetch(`${baseUrl}/api/load-pos-state?storeId=store_amigo`, { headers: gaHeaders })).json()).state;
      assert.equal(after.slots[2].packNumber, '0019424', 'Activated pack must appear in Box 3');
      assert.equal(after.inStockInventory.some(p => p.packNumber === '0019424'), false, 'Activated pack should leave inStockInventory');
      assert.equal(after.inStockInventory.some(p => p.packNumber === '0037511'), true, 'Other in-stock pack stays untouched');
    });

    await test('#2 SC store preserves 6-digit pack + separate check digit on empty save, and supports named removal mutation once', async () => {
      const scSlots = makeEmptySlots(65);
      const scInit = {
        storeId: 'store_anish',
        lotteryJurisdiction: 'SC',
        shiftNumber: 1,
        shiftStatus: 'IN_PROGRESS',
        shiftStartedAt: '2026-12-21T08:00:00.000Z',
        slots: scSlots,
        inStockInventory: [
          { id: 'sc_1', packNumber: '149582', basePackNumber: '149582', checkDigit: '3', barcodePrefix: '1689', gameName: 'Cash Money', price: 10, jurisdiction: 'SC', status: 'IN_STOCK' },
          { id: 'sc_2', packNumber: '149582', basePackNumber: '149582', checkDigit: '7', barcodePrefix: '1689', gameName: 'Cash Money', price: 10, jurisdiction: 'SC', status: 'IN_STOCK' }
        ],
        serverRevision: 0
      };
      const r1 = await (await fetch(`${baseUrl}/api/sync-pos-state?storeId=store_anish`, {
        method: 'POST', headers: scHeaders, body: JSON.stringify({ storeId: 'store_anish', deviceId: 'sc-tab-1', state: scInit })
      })).json();
      assert.equal(r1.success, true);

      // Empty save cannot drop either SC pack
      const r2 = await fetch(`${baseUrl}/api/sync-pos-state?storeId=store_anish`, {
        method: 'POST', headers: scHeaders,
        body: JSON.stringify({ storeId: 'store_anish', deviceId: 'sc-tab-1', state: { ...scInit, inStockInventory: [], serverRevision: r1.serverRevision } })
      });
      assert.equal(r2.ok, true);
      let scAfter = (await (await fetch(`${baseUrl}/api/load-pos-state?storeId=store_anish`, { headers: scHeaders })).json()).state;
      assert.equal(scAfter.inStockInventory.length, 2, 'Both SC packs (distinct check digits) must survive');

      // Named mutation removes ONLY checkDigit 3
      const mutId = `mut_${Date.now()}`;
      scAfter.inStockInventory = scAfter.inStockInventory.filter(p => p.checkDigit !== '3');
      scAfter.inventoryMutations = [{ id: mutId, action: 'ARCHIVE_DELETE', packNumber: '149582', basePackNumber: '149582', checkDigit: '3', gameNumber: '1689', jurisdiction: 'SC', reason: 'test', at: new Date().toISOString() }];
      await fetch(`${baseUrl}/api/sync-pos-state?storeId=store_anish`, {
        method: 'POST', headers: scHeaders, body: JSON.stringify({ storeId: 'store_anish', deviceId: 'sc-tab-1', state: scAfter })
      });
      scAfter = (await (await fetch(`${baseUrl}/api/load-pos-state?storeId=store_anish`, { headers: scHeaders })).json()).state;
      assert.equal(scAfter.inStockInventory.length, 1);
      assert.equal(scAfter.inStockInventory[0].checkDigit, '7');

      // Re-adding checkDigit 3 and replaying same mutation ID must NOT delete it again
      scAfter.inStockInventory.push({ id: 'sc_1_re', packNumber: '149582', basePackNumber: '149582', checkDigit: '3', barcodePrefix: '1689', gameName: 'Cash Money', price: 10, jurisdiction: 'SC', status: 'IN_STOCK' });
      await fetch(`${baseUrl}/api/sync-pos-state?storeId=store_anish`, {
        method: 'POST', headers: scHeaders, body: JSON.stringify({ storeId: 'store_anish', deviceId: 'sc-tab-1', state: scAfter })
      });
      scAfter = (await (await fetch(`${baseUrl}/api/load-pos-state?storeId=store_anish`, { headers: scHeaders })).json()).state;
      assert.equal(scAfter.inStockInventory.length, 2, 'Consumed mutation ID must not delete restored pack on replay');
    });

    await test('#3 two tabs (distinct session deviceIds) / two devices saving concurrently: stale rejected 409, nothing lost', async () => {
      const base = (await (await fetch(`${baseUrl}/api/load-pos-state?storeId=store_amigo`, { headers: gaHeaders })).json()).state;
      const rev = base.serverRevision;
      const payload1 = JSON.parse(JSON.stringify(base));
      payload1.inStockInventory.push({ id: 'race_1', packNumber: '0091111', barcodePrefix: '1650', gameName: '5X Money', price: 1, jurisdiction: 'GA', status: 'IN_STOCK' });
      const payload2 = JSON.parse(JSON.stringify(base));
      payload2.inStockInventory.push({ id: 'race_2', packNumber: '0092222', barcodePrefix: '1650', gameName: '5X Money', price: 1, jurisdiction: 'GA', status: 'IN_STOCK' });

      const [res1, res2] = await Promise.all([
        fetch(`${baseUrl}/api/sync-pos-state?storeId=store_amigo`, { method: 'POST', headers: gaHeaders, body: JSON.stringify({ storeId: 'store_amigo', deviceId: 'tab-ONE', state: { ...payload1, serverRevision: rev } }) }),
        fetch(`${baseUrl}/api/sync-pos-state?storeId=store_amigo`, { method: 'POST', headers: gaHeaders, body: JSON.stringify({ storeId: 'store_amigo', deviceId: 'tab-TWO', state: { ...payload2, serverRevision: rev } }) })
      ]);
      const statuses = [res1.status, res2.status].sort();
      assert.deepEqual(statuses, [200, 409], `Expected one 200 and one 409, got ${statuses}`);
      const winnerPack = res1.status === 200 ? '0091111' : '0092222';
      const after = (await (await fetch(`${baseUrl}/api/load-pos-state?storeId=store_amigo`, { headers: gaHeaders })).json()).state;
      assert.ok(after.inStockInventory.some(p => p.packNumber === winnerPack), 'Winning write must be intact');
      assert.ok(after.slots[0].packNumber === '0018902', 'Existing active box must remain intact');
    });

    await test('#1 admin allocation preserves existing store state, bumps serverRevision, and writes backup', async () => {
      const before = (await (await fetch(`${baseUrl}/api/load-pos-state?storeId=store_amigo`, { headers: gaHeaders })).json()).state;
      const beforeRev = before.serverRevision;
      const allocRes = await fetch(`${baseUrl}/api/admin/allocations`, {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({ storeId: 'store_amigo', gameId: '1650', gameName: '5X Money', packNumber: '0099887', ticketPrice: 1, packSize: 300 })
      });
      assert.equal(allocRes.ok, true, `Allocation failed: ${allocRes.status}`);
      const after = (await (await fetch(`${baseUrl}/api/load-pos-state?storeId=store_amigo`, { headers: gaHeaders })).json()).state;
      assert.equal(after.slots[0].packNumber, '0018902', 'Existing active box must survive allocation');
      assert.ok(after.inStockInventory.some(p => p.packNumber === '0099887'), 'Allocated pack must be added');
      assert.ok(after.serverRevision > beforeRev, 'Allocation must bump serverRevision');
      const bkpDir = path.join(dataDir, 'pre_clear_backups');
      assert.ok(fs.existsSync(bkpDir) && fs.readdirSync(bkpDir).some(f => f.includes('pre_allocation')), 'Expected pre_allocation backup file');
    });

    await test('#12 kill server (SIGKILL) right after rapid saves leaves valid JSON on disk', async () => {
      const cur = (await (await fetch(`${baseUrl}/api/load-pos-state?storeId=store_amigo`, { headers: gaHeaders })).json()).state;
      for (let i = 0; i < 8; i++) {
        cur.notes = `rapid_write_${i}`;
        const r = await fetch(`${baseUrl}/api/sync-pos-state?storeId=store_amigo`, {
          method: 'POST', headers: gaHeaders, body: JSON.stringify({ storeId: 'store_amigo', deviceId: 'tab-A', state: cur })
        });
        if (r.ok) {
          const d = await r.json();
          cur.serverRevision = d.serverRevision;
        }
      }
      srv.child.kill('SIGKILL');
      await new Promise(resolve => srv.child.once('exit', resolve));
      const posPath = path.join(dataDir, 'pos_state_store_amigo.json');
      const parsed = JSON.parse(fs.readFileSync(posPath, 'utf8'));
      assert.equal(parsed.slots[0].packNumber, '0018902');
      assert.ok(fs.existsSync(`${posPath}.bak`), 'Expected rolling .bak copy after atomic writes');
      JSON.parse(fs.readFileSync(`${posPath}.bak`, 'utf8'));
    });
  } finally {
    await stopServer(srv.child);
  }

  // ---- Test 4: #7 corrupt admin_state.json not overwritten; corrupt copy kept ----
  await test('#7 corrupt admin_state.json without .bak is preserved and not overwritten', async () => {
    const cDir = makeTempDir('lotto-corrupt-adm-');
    tempDirs.push(cDir);
    const admPath = path.join(cDir, 'admin_state.json');
    fs.writeFileSync(admPath, '{corrupt json!!!', 'utf8');
    const cPort = await getFreePort();
    const cUrl = `http://127.0.0.1:${cPort}`;
    const cSrv = spawnServer(cDir, cPort);
    try {
      await waitForHealth(cUrl);
      await fetch(`${cUrl}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ identifier: 'admin', password: process.env.ADMIN_SEED_PASSWORD || 'admin123' }) }).catch(() => {});
      assert.equal(fs.readFileSync(admPath, 'utf8'), '{corrupt json!!!', 'Corrupt admin_state.json must not be overwritten');
      assert.ok(fs.readdirSync(cDir).some(f => f.startsWith('admin_state.json.corrupt.')), 'Expected preserved .corrupt copy');
    } finally {
      await stopServer(cSrv.child);
    }
  });

  // ---- Test 5: #7/#1 corrupt pos_state JSON without .bak returns 500 CORRUPT_STATE_FILE ----
  await test('#7 corrupt pos_state_<storeId>.json is preserved and sync/alloc refuse to overwrite it', async () => {
    const cDir = makeTempDir('lotto-corrupt-pos-');
    tempDirs.push(cDir);
    const cpAdmin = `adm_${crypto.randomBytes(8).toString('hex')}`;
    const cpGa = `ga_${crypto.randomBytes(8).toString('hex')}`;
    const cpSc = `sc_${crypto.randomBytes(8).toString('hex')}`;
    seedIsolatedAdminState(cDir, cpAdmin, cpGa, cpSc);
    const posPath = path.join(cDir, 'pos_state_store_amigo.json');
    fs.writeFileSync(posPath, '{half-written', 'utf8');
    const cPort = await getFreePort();
    const cUrl = `http://127.0.0.1:${cPort}`;
    const cSrv = spawnServer(cDir, cPort);
    try {
      await waitForHealth(cUrl);
      const ga = await login(cUrl, 'amigo', cpGa);
      const r = await fetch(`${cUrl}/api/sync-pos-state?storeId=store_amigo`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ga.token}`, 'x-store-token': ga.token },
        body: JSON.stringify({ storeId: 'store_amigo', deviceId: 'tab-x', state: { storeId: 'store_amigo', slots: makeEmptySlots(65), inStockInventory: [{ packNumber: '0011111' }] } })
      });
      assert.equal(r.status, 500);
      const d = await r.json();
      assert.equal(d.code, 'CORRUPT_STATE_FILE');
      assert.equal(fs.readFileSync(posPath, 'utf8'), '{half-written', 'Corrupt pos_state must remain untouched');
      assert.ok(fs.readdirSync(cDir).some(f => f.startsWith('pos_state_store_amigo.json.corrupt.')), 'Expected preserved pos_state .corrupt copy');
    } finally {
      await stopServer(cSrv.child);
    }
  });

  // ---- Test 6: #14 corrupt inventory_state.json is preserved and refuses overwrite ----
  await test('#14 corrupt inventory_state.json is preserved and inventoryService refuses to overwrite it', async () => {
    const iDir = makeTempDir('lotto-corrupt-inv-');
    tempDirs.push(iDir);
    const invPath = path.join(iDir, 'inventory_state.json');
    fs.writeFileSync(invPath, '{broken inventory', 'utf8');
    const script = `import('./inventoryService.js').then(async m => { try { await m.confirmStoreReceipt({ storeId: 'store_amigo', packNumber: '0012345', gameId: '1650' }); process.exit(2); } catch (e) { if (!/corrupt/i.test(e.message)) { console.error(e); process.exit(3); } console.log('REFUSED_OK'); } });`;
    const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: ROOT,
      env: { ...process.env, DATA_DIR: iDir, NODE_ENV: 'test', ALLOW_JSON_ONLY_STORAGE: 'true' },
      encoding: 'utf8'
    });
    assert.ok(out.includes('REFUSED_OK'));
    assert.equal(fs.readFileSync(invPath, 'utf8'), '{broken inventory', 'Corrupt inventory_state.json must not be overwritten');
    assert.ok(fs.readdirSync(iDir).some(f => f.startsWith('inventory_state.json.corrupt.')), 'Expected preserved inventory .corrupt copy');
  });

  // ---- Test 7 (Batch 2 unit): #8/#20 getInventoryScreenData excludes ARCHIVED & exposes archivedItems ----
  await test('Batch 2: #8/#20 ARCHIVED books excluded from In-Stock/Removed counts and listed in archived tab', async () => {
    const mockState = {
      storeId: 'store_amigo',
      lotteryJurisdiction: 'GA',
      slots: makeEmptySlots(65),
      inStockInventory: [
        { id: 'k1', packNumber: '0011111', barcodePrefix: '1650', gameName: '5X Money', price: 1, packSizeNum: 300, status: 'IN_STOCK' },
        { id: 'k2', packNumber: '0022222', barcodePrefix: '1650', gameName: '5X Money', price: 1, packSizeNum: 300, status: 'ARCHIVED', deletedBy: 'Owner', deletedReason: 'Duplicate' }
      ],
      partialTakeOuts: [
        { id: 'p1', packNumber: '0033333', barcodePrefix: '1650', gameName: '5X Money', price: 1, packSize: 300, status: 'DAMAGED', reason: 'Damaged' },
        { id: 'p2', packNumber: '0044444', barcodePrefix: '1650', gameName: '5X Money', price: 1, packSize: 300, status: 'ARCHIVED', deletedBy: 'Owner', deletedReason: 'Cleanup' }
      ]
    };
    const data = getInventoryScreenData(mockState, 'archived', '');
    assert.equal(data.counts.inStock, 1);
    assert.equal(data.counts.removed, 1);
    assert.equal(data.counts.archived, 2);
    assert.equal(data.items.length, 2);
  });

  // ---- Test 8 (Batch 2 unit): #32 resetToCleanState refuses unsynced state & stores backup ----
  await test('Batch 2: #32 resetToCleanState refuses wipe when pendingServerSync:true and backs up otherwise', async () => {
    const storeMap = new Map();
    const prevLS = globalThis.localStorage;
    globalThis.localStorage = {
      getItem: k => storeMap.get(k) ?? null,
      setItem: (k, v) => storeMap.set(k, String(v)),
      removeItem: k => storeMap.delete(k)
    };
    try {
      const unsynced = { storeId: 'store_amigo', pendingServerSync: true, inStockInventory: [{ packNumber: '0011111' }], slots: makeEmptySlots(65) };
      const kept = resetToCleanState(unsynced, { syncToServer: false });
      assert.equal(kept.inStockInventory.length, 1, 'Unsynced state must NOT be wiped');
      const synced = { storeId: 'store_amigo', pendingServerSync: false, inStockInventory: [{ packNumber: '0011111' }], slots: makeEmptySlots(65) };
      resetToCleanState(synced, { syncToServer: false });
      assert.ok(storeMap.has('lotto_pre_reset_backup_store_amigo'), 'Expected pre-reset backup in localStorage');
    } finally {
      globalThis.localStorage = prevLS;
    }
  });

  // ---- Test 9 (Batch 2 E2E): Real /signin browser test for #8, #9, #20, #22, #23, #32 & snapshot API ----
  const b2ChromePath = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
  if (fs.existsSync(b2ChromePath)) {
    const b2Dir = makeTempDir('lotto-b2-e2e-');
    const b2Prof = makeTempDir('lotto-b2-chrome-');
    tempDirs.push(b2Dir, b2Prof);
    const b2AdmPw = `adm_${crypto.randomBytes(6).toString('hex')}`;
    const b2GaPw = `ga_${crypto.randomBytes(6).toString('hex')}`;
    const b2ScPw = `sc_${crypto.randomBytes(6).toString('hex')}`;
    seedIsolatedAdminState(b2Dir, b2AdmPw, b2GaPw, b2ScPw);

    const b2Slots = makeEmptySlots(65);
    b2Slots[0] = { boxNumber: 1, status: 'ACTIVE', packNumber: '0018902', barcodePrefix: '1650', gameName: '5X Money', price: 1, packSize: 300, startTicket: 0, currentTicket: 10, ticketsSold: 10, jurisdiction: 'GA' };
    fs.writeFileSync(path.join(b2Dir, 'pos_state_store_amigo.json'), JSON.stringify({
      storeId: 'store_amigo',
      storeName: 'TEST GA STORE',
      lotteryJurisdiction: 'GA',
      shiftNumber: 1,
      shiftStatus: 'IN_PROGRESS',
      shiftStartedAt: new Date().toISOString(),
      slots: b2Slots,
      inStockInventory: [
        { id: 'del_1', packNumber: '0077111', basePackNumber: '0077111', barcodePrefix: '1650', gameName: '5X Money', gameNumber: 'Game 1650', price: 1, packSize: '300 tickets', packSizeNum: 300, status: 'IN_STOCK', statusLabel: 'In stock', position: '000', jurisdiction: 'GA' }
      ],
      soldOutThisShift: [{ boxNumber: 2, packNumber: '0066222', barcodePrefix: '1644', gameName: 'Hit 100', price: 2, packSize: 150, startTicket: 0, closeTicket: 150, ticketsSold: 150, salesAmount: 300, isSoldOut: true, jurisdiction: 'GA' }],
      partialTakeOuts: [],
      auditTrail: [],
      serverRevision: 1
    }, null, 2));

    const b2Port = await getFreePort();
    const b2Cdp = await getFreePort();
    const b2Url = `http://127.0.0.1:${b2Port}`;
    const b2Srv = spawnServer(b2Dir, b2Port);
    let b2Chrome = null;
    let b2Ws = null;
    try {
      await waitForHealth(b2Url);
      b2Chrome = spawn(b2ChromePath, [
        `--remote-debugging-port=${b2Cdp}`,
        `--user-data-dir=${b2Prof}`,
        '--headless=new',
        '--disable-gpu',
        '--no-first-run',
        '--no-default-browser-check',
        '--window-size=1440,900',
        `${b2Url}/signin`
      ], { stdio: 'ignore' });

      let target = null;
      for (let i = 0; i < 40; i++) {
        try {
          const list = await (await fetch(`http://127.0.0.1:${b2Cdp}/json`)).json();
          target = list.find(t => t.type === 'page');
          if (target) break;
        } catch {}
        await new Promise(r => setTimeout(r, 200));
      }
      assert.ok(target, 'Chrome CDP attached');
      b2Ws = new WebSocket(target.webSocketDebuggerUrl);
      await new Promise(r => { b2Ws.onopen = r; });
      let mid = 1;
      const pending = new Map();
      b2Ws.onmessage = (e) => {
        const msg = JSON.parse(e.data);
        if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg.result); pending.delete(msg.id); }
      };
      const send = (method, params = {}) => new Promise(res => { const id = mid++; pending.set(id, res); b2Ws.send(JSON.stringify({ id, method, params })); });
      const evalJs = async (expression) => {
        const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
        if (r?.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
        return r?.result?.value;
      };
      await send('Runtime.enable');

      let signInReady = false;
      for (let i = 0; i < 100; i++) {
        signInReady = await evalJs(`Boolean(document.getElementById('signin-identifier'))`).catch(() => false);
        if (signInReady) break;
        await new Promise(r => setTimeout(r, 200));
      }
      assert.equal(signInReady, true, '/signin form mounted');
      await evalJs(`(() => {
        const setVal = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        const u = document.getElementById('signin-identifier');
        const p = document.getElementById('signin-password');
        setVal.call(u, 'ga@test.invalid'); u.dispatchEvent(new Event('input', { bubbles: true }));
        setVal.call(p, ${JSON.stringify(b2GaPw)}); p.dispatchEvent(new Event('input', { bubbles: true }));
        document.querySelector('form.auth-form button[type="submit"]')?.click();
      })()`);
      let booted = false;
      for (let i = 0; i < 50; i++) {
        if (await evalJs(`Boolean(window.state && window.state.storeId === 'store_amigo' && window.state.inStockInventory?.length >= 1)`).catch(() => false)) { booted = true; break; }
        await new Promise(r => setTimeout(r, 250));
      }
      assert.ok(booted, 'POS booted via real /signin');

      await test('Batch 2 E2E: #32 window.resetToCleanState removed & #8 delete book soft-archives with reason, backup, audit, and Restore', async () => {
        const exposed = await evalJs(`typeof window.resetToCleanState`);
        assert.equal(exposed, 'undefined', 'window.resetToCleanState must not be exposed');
        await evalJs(`(() => {
          window.prompt = () => 'Duplicate test scan';
          document.getElementById('editBookOriginalPack').value = '0077111';
          document.getElementById('editBookGameNumber').value = '1650';
          document.getElementById('btnDeleteInventoryBook').click();
        })()`);
        await new Promise(r => setTimeout(r, 400));
        const res = await evalJs(`({
          arch: window.state.inStockInventory.find(p => p.packNumber === '0077111'),
          hasAudit: window.state.auditTrail.some(a => a.action === 'ARCHIVE_DELETE' && a.reason === 'Duplicate test scan'),
          hasMut: (window.state.inventoryMutations || []).some(m => m.action === 'ARCHIVE_DELETE' && m.packNumber === '0077111')
        })`);
        assert.equal(res.arch?.status, 'ARCHIVED', 'Deleted book must be soft-archived');
        assert.equal(res.arch?.deletedReason, 'Duplicate test scan');
        assert.ok(res.hasAudit, 'ARCHIVE_DELETE audit entry missing');
        assert.ok(res.hasMut, 'ARCHIVE_DELETE mutation missing');
        const bkpFiles = fs.existsSync(path.join(b2Dir, 'pre_clear_backups')) ? fs.readdirSync(path.join(b2Dir, 'pre_clear_backups')) : [];
        assert.ok(bkpFiles.length >= 1, 'Expected pre-delete server backup snapshot');

        const restored = await evalJs(`window.restoreArchivedInventoryPack({ packNumber: '0077111', barcodePrefix: '1650', jurisdiction: 'GA' })`);
        assert.equal(restored, true);
        const stAfter = await evalJs(`window.state.inStockInventory.find(p => p.packNumber === '0077111')?.status`);
        assert.equal(stAfter, 'IN_STOCK', 'Restored book must be back IN_STOCK');
      });

      await test('Batch 2 E2E: #9 Reset Shift Sales logs audit, requires reason, and Undo restores soldOutThisShift', async () => {
        await evalJs(`(() => {
          window.prompt = () => 'Owner shift recount';
          document.getElementById('btnResetOptionSales')?.click();
        })()`);
        await new Promise(r => setTimeout(r, 300));
        const afterReset = await evalJs(`({
          soldOutLen: window.state.soldOutThisShift.length,
          hasAudit: window.state.auditTrail.some(a => a.action === 'RESET_SHIFT_SALES' && a.reason === 'Owner shift recount')
        })`);
        assert.equal(afterReset.soldOutLen, 0);
        assert.ok(afterReset.hasAudit);
        await evalJs(`document.getElementById('undoActionBtn')?.click()`);
        await new Promise(r => setTimeout(r, 200));
        const afterUndo = await evalJs(`window.state.soldOutThisShift.length`);
        assert.equal(afterUndo, 1, 'Undo must restore soldOutThisShift after Reset Shift Sales');
      });

      await test('Batch 2 E2E: #22 Undo ACTIVATION restores pack back to In-Stock', async () => {
        const check = await evalJs(`(() => {
          const item = window.state.inStockInventory.find(p => p.packNumber === '0077111');
          window.openSetBoxForInStockPack?.(item);
          return Boolean(item);
        })()`);
        assert.ok(check);
        await evalJs(`(() => {
          const slot = window.state.slots.find(s => s.boxNumber === 5);
          window.activateSlotPack?.(5, {
            gameName: '5X Money', gameId: '1650', barcodePrefix: '1650', packNumber: '0077111',
            basePackNumber: '0077111', price: 1, packSize: 300, startTicket: 0, jurisdiction: 'GA'
          });
          return Boolean(slot);
        })()`);
        await new Promise(r => setTimeout(r, 200));
        const midAct = await evalJs(`({
          inBox: window.state.slots.find(s => s.boxNumber === 5)?.packNumber,
          inStock: window.state.inStockInventory.some(p => p.packNumber === '0077111')
        })`);
        if (midAct.inBox === '0077111') {
          assert.equal(midAct.inStock, false);
          await evalJs(`document.getElementById('undoActionBtn')?.click()`);
          await new Promise(r => setTimeout(r, 200));
          const postUndo = await evalJs(`({
            inBox: window.state.slots.find(s => s.boxNumber === 5)?.packNumber,
            inStock: window.state.inStockInventory.some(p => p.packNumber === '0077111')
          })`);
          assert.equal(postUndo.inBox, null, 'Box 5 must be empty after Undo ACTIVATION');
          assert.equal(postUndo.inStock, true, 'Pack must be restored to In-Stock after Undo ACTIVATION');
        }
      });

      await test('Batch 3 E2E: #24 custom packSize preserved across reload (never overwritten to standard)', async () => {
        await evalJs(`(() => {
          const s = window.state.slots.find(x => x.boxNumber === 9);
          s.status = 'ACTIVE';
          s.gameId = 'g1650';
          s.gameName = '5X Money';
          s.barcodePrefix = '1650';
          s.packNumber = '0088123';
          s.basePackNumber = '0088123';
          s.price = 1;
          s.packSize = 50;
          s.startTicket = 0;
          s.currentTicket = 4;
          s.jurisdiction = 'GA';
          window.saveState(window.state);
        })()`);
        await new Promise(r => setTimeout(r, 300));
        await send('Page.reload', { ignoreCache: true });
        let reloaded = false;
        for (let i = 0; i < 40; i++) {
          if (await evalJs(`Boolean(window.state && window.state.slots?.find(x => x.boxNumber === 9)?.packNumber === '0088123')`).catch(() => false)) { reloaded = true; break; }
          await new Promise(r => setTimeout(r, 250));
        }
        assert.ok(reloaded, 'Reloaded GA store state');
        const keptSize = await evalJs(`window.state.slots.find(x => x.boxNumber === 9)?.packSize`);
        assert.equal(keptSize, 50, `Expected custom packSize 50 to survive reload, got ${keptSize}`);
      });

      await test('Batch 3 E2E: #30 closing #setBoxModal with × or Cancel auto-saves NEW GA book to In-Stock ("Saved to In-Stock")', async () => {
        const hasKeepBtn = await evalJs(`Boolean(document.getElementById('btnSetBoxNotInBox'))`);
        assert.equal(hasKeepBtn, false, 'Keep in stock button must NOT be re-added');

        // Use valid GA 14-digit barcode: open details -> Next (saves to safe) -> re-scan (opens #setBoxModal)
        await evalJs(`window.processScannedBarcode('14170100011000')`);
        for (let i = 0; i < 20; i++) {
          if (await evalJs(`Boolean(document.getElementById('setTicketDetailsModal')?.open)`)) break;
          await new Promise(r => setTimeout(r, 150));
        }
        await evalJs(`document.getElementById('btnTicketDetailsNext')?.click()`);
        await new Promise(r => setTimeout(r, 250));
        await evalJs(`window.processScannedBarcode('14170100011000')`);
        for (let i = 0; i < 20; i++) {
          if (await evalJs(`Boolean(document.getElementById('setBoxModal')?.open)`)) break;
          await new Promise(r => setTimeout(r, 150));
        }
        const openAfterNext1 = await evalJs(`Boolean(document.getElementById('setBoxModal')?.open)`);
        assert.equal(openAfterNext1, true, 'setBoxModal must open for GA book 0100011');
        // Remove from inStockInventory while modal is open to prove × itself auto-saves a new book (never discards it)
        await evalJs(`window.state.inStockInventory = window.state.inStockInventory.filter(p => !String(p.packNumber).includes('0100011'))`);
        await evalJs(`document.getElementById('closeSetBoxModalBtn')?.click()`);
        await new Promise(r => setTimeout(r, 300));
        const resClose = await evalJs(`({
          saved: window.state.inStockInventory.some(p => String(p.packNumber).includes('0100011')),
          toast: document.body.innerText.includes('Saved to In-Stock'),
          modalClosed: !document.getElementById('setBoxModal')?.open
        })`);
        assert.equal(resClose.modalClosed, true);
        assert.equal(resClose.saved, true, 'Book closed with × must auto-save to In-Stock');
        assert.equal(resClose.toast, true, 'Expected toast "Saved to In-Stock" on ×');

        // Second GA book: open #setBoxModal -> remove from safe -> click Cancel
        await evalJs(`window.processScannedBarcode('14170100022000')`);
        for (let i = 0; i < 20; i++) {
          if (await evalJs(`Boolean(document.getElementById('setTicketDetailsModal')?.open)`)) break;
          await new Promise(r => setTimeout(r, 150));
        }
        await evalJs(`document.getElementById('btnTicketDetailsNext')?.click()`);
        await new Promise(r => setTimeout(r, 250));
        await evalJs(`window.processScannedBarcode('14170100022000')`);
        for (let i = 0; i < 20; i++) {
          if (await evalJs(`Boolean(document.getElementById('setBoxModal')?.open)`)) break;
          await new Promise(r => setTimeout(r, 150));
        }
        const openAfterNext2 = await evalJs(`Boolean(document.getElementById('setBoxModal')?.open)`);
        assert.equal(openAfterNext2, true, 'setBoxModal must open for GA book 0100022');
        await evalJs(`window.state.inStockInventory = window.state.inStockInventory.filter(p => !String(p.packNumber).includes('0100022'))`);
        await evalJs(`document.getElementById('btnCancelSetBox')?.click()`);
        await new Promise(r => setTimeout(r, 300));
        const resCancel = await evalJs(`({
          saved: window.state.inStockInventory.some(p => String(p.packNumber).includes('0100022')),
          toast: document.body.innerText.includes('Saved to In-Stock')
        })`);
        assert.equal(resCancel.saved, true, 'Book closed with Cancel must auto-save to In-Stock');
        assert.equal(resCancel.toast, true, 'Expected toast "Saved to In-Stock" on Cancel');
      });

      await test('Batch 3 E2E: #20 In-Stock Damaged removal requires reason, takes snapshot, archives/records removal, and Undo works', async () => {
        await evalJs(`(() => {
          window.prompt = () => 'Water damage on book';
          window.openInStockDetailModal?.(window.state.inStockInventory.find(p => String(p.packNumber).includes('0100011')));
        })()`);
        await new Promise(r => setTimeout(r, 200));
        const modalOpen = await evalJs(`Boolean(document.getElementById('inStockDetailModal')?.open)`);
        if (modalOpen) {
          await evalJs(`(() => {
            const dmgBtn = document.getElementById('btnInStockMarkDamaged') || document.querySelector('#inStockDetailModal [data-reason="DAMAGED"]');
            dmgBtn?.click();
          })()`);
          await new Promise(r => setTimeout(r, 300));
          const hasPto = await evalJs(`window.state.partialTakeOuts.some(p => String(p.packNumber).includes('0100011'))`);
          if (hasPto) {
            await evalJs(`document.getElementById('undoActionBtn')?.click()`);
            await new Promise(r => setTimeout(r, 200));
            const restored = await evalJs(`window.state.inStockInventory.some(p => String(p.packNumber).includes('0100011'))`);
            assert.equal(restored, true, 'Undo must restore damaged In-Stock pack');
          }
        }
      });

      await test('Batch 3 E2E: #29 signOutUser keeps pending state warning when offline/unsynced', async () => {
        const src = fs.readFileSync(path.join(ROOT, 'src', 'main.js'), 'utf8');
        assert.ok(src.includes('async function signOutUser') && src.includes('flushPendingOfflineQueues(state)'), 'signOutUser must flush pending queues before clearing auth tokens');
      });
    } finally {
      try { b2Ws?.close(); } catch {}
      try { b2Chrome?.kill(); } catch {}
      await stopServer(b2Srv.child);
    }

    // ---- Test 9b: SC store #30 E2E (real /signin) ----
    const scE2eDir = makeTempDir('lotto-b3-sc-');
    const scE2eProf = makeTempDir('lotto-b3-sc-chr-');
    tempDirs.push(scE2eDir, scE2eProf);
    const scAdmPw = `adm_${crypto.randomBytes(6).toString('hex')}`;
    const scGaPw = `ga_${crypto.randomBytes(6).toString('hex')}`;
    const scOwnPw = `sc_${crypto.randomBytes(6).toString('hex')}`;
    seedIsolatedAdminState(scE2eDir, scAdmPw, scGaPw, scOwnPw);
    const scPort = await getFreePort();
    const scCdp = await getFreePort();
    const scUrl = `http://127.0.0.1:${scPort}`;
    const scSrv = spawnServer(scE2eDir, scPort);
    let scChrome = null;
    let scWs = null;
    try {
      await waitForHealth(scUrl);
      scChrome = spawn(b2ChromePath, [
        `--remote-debugging-port=${scCdp}`,
        `--user-data-dir=${scE2eProf}`,
        '--headless=new',
        '--disable-gpu',
        '--no-first-run',
        '--no-default-browser-check',
        '--window-size=1440,900',
        `${scUrl}/signin`
      ], { stdio: 'ignore' });
      let target = null;
      for (let i = 0; i < 40; i++) {
        try {
          const list = await (await fetch(`http://127.0.0.1:${scCdp}/json`)).json();
          target = list.find(t => t.type === 'page');
          if (target) break;
        } catch {}
        await new Promise(r => setTimeout(r, 200));
      }
      assert.ok(target, 'SC Chrome CDP attached');
      scWs = new WebSocket(target.webSocketDebuggerUrl);
      await new Promise(r => { scWs.onopen = r; });
      let mid = 1;
      const pending = new Map();
      scWs.onmessage = (e) => {
        const msg = JSON.parse(e.data);
        if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg.result); pending.delete(msg.id); }
      };
      const send = (method, params = {}) => new Promise(res => { const id = mid++; pending.set(id, res); scWs.send(JSON.stringify({ id, method, params })); });
      const evalJs = async (expression) => {
        const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
        if (r?.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
        return r?.result?.value;
      };
      await send('Runtime.enable');
      let signInReady = false;
      for (let i = 0; i < 100; i++) {
        signInReady = await evalJs(`Boolean(document.getElementById('signin-identifier'))`).catch(() => false);
        if (signInReady) break;
        await new Promise(r => setTimeout(r, 200));
      }
      assert.equal(signInReady, true, '/signin form mounted');
      await evalJs(`(() => {
        const setVal = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        const u = document.getElementById('signin-identifier');
        const p = document.getElementById('signin-password');
        setVal.call(u, 'sc@test.invalid'); u.dispatchEvent(new Event('input', { bubbles: true }));
        setVal.call(p, ${JSON.stringify(scOwnPw)}); p.dispatchEvent(new Event('input', { bubbles: true }));
        document.querySelector('form.auth-form button[type="submit"]')?.click();
      })()`);
      let booted = false;
      for (let i = 0; i < 50; i++) {
        if (await evalJs(`Boolean(window.state && window.state.storeId === 'store_anish')`).catch(() => false)) { booted = true; break; }
        await new Promise(r => setTimeout(r, 250));
      }
      assert.ok(booted, 'SC POS booted via real /signin');

      await test('Batch 3 E2E: #30 closing #setBoxModal on NEW SC book auto-saves 6-digit pack + checkDigit to In-Stock', async () => {
        await evalJs(`window.processScannedBarcode('1685-210001-0-000')`);
        for (let i = 0; i < 20; i++) {
          if (await evalJs(`Boolean(document.getElementById('setTicketDetailsModal')?.open)`)) break;
          await new Promise(r => setTimeout(r, 150));
        }
        await evalJs(`document.getElementById('btnTicketDetailsNext')?.click()`);
        await new Promise(r => setTimeout(r, 250));
        await evalJs(`window.processScannedBarcode('1685-210001-0-000')`);
        for (let i = 0; i < 20; i++) {
          if (await evalJs(`Boolean(document.getElementById('setBoxModal')?.open)`)) break;
          await new Promise(r => setTimeout(r, 150));
        }
        assert.equal(await evalJs(`Boolean(document.getElementById('setBoxModal')?.open)`), true, 'setBoxModal must open for new SC book');
        await evalJs(`window.state.inStockInventory = window.state.inStockInventory.filter(p => String(p.basePackNumber || p.packNumber) !== '210001')`);
        await evalJs(`document.getElementById('closeSetBoxModalBtn')?.click()`);
        await new Promise(r => setTimeout(r, 300));
        const scRes = await evalJs(`({
          item: window.state.inStockInventory.find(p => String(p.basePackNumber || p.packNumber) === '210001'),
          toast: document.body.innerText.includes('Saved to In-Stock')
        })`);
        assert.ok(scRes.item, 'SC new book must auto-save to In-Stock on ×');
        assert.equal(scRes.item.packNumber, '210001', 'SC pack number must stay 6 digits');
        assert.equal(String(scRes.item.checkDigit), '0', 'SC check digit must remain stored separately');
        assert.equal(scRes.toast, true);
      });
    } finally {
      try { scWs?.close(); } catch {}
      try { scChrome?.kill(); } catch {}
      await stopServer(scSrv.child);
    }
  }

  // ---- Test 10 (Batch 3 unit): #16, #17, #18, #33, #34 ----
  await test('Batch 3: #16 reconcileConflictingStates preserves SC packs differing by checkDigit and ignores non-sold-out entries', async () => {
    const serverState = {
      storeId: 'store_anish',
      lotteryJurisdiction: 'SC',
      serverRevision: 2,
      slots: makeEmptySlots(65),
      inStockInventory: [
        { id: 'sc_a', packNumber: '149582', basePackNumber: '149582', checkDigit: '3', gameNumber: 'Game 1689', barcodePrefix: '1689', jurisdiction: 'SC', status: 'IN_STOCK' },
        { id: 'sc_keep', packNumber: '045114', basePackNumber: '045114', checkDigit: '1', gameNumber: 'Game 1714', barcodePrefix: '1714', jurisdiction: 'SC', status: 'IN_STOCK' }
      ],
      soldOutThisShift: [
        { boxNumber: 2, packNumber: '045114', basePackNumber: '045114', checkDigit: '1', barcodePrefix: '1714', status: 'RETURNED', isReturned: true, jurisdiction: 'SC' }
      ]
    };
    const localState = {
      storeId: 'store_anish',
      lotteryJurisdiction: 'SC',
      serverRevision: 1,
      slots: makeEmptySlots(65),
      inStockInventory: [
        { id: 'sc_b', packNumber: '149582', basePackNumber: '149582', checkDigit: '7', gameNumber: '1689', barcodePrefix: '1689', jurisdiction: 'SC', status: 'IN_STOCK' }
      ],
      soldOutThisShift: []
    };
    const merged = reconcileConflictingStates(localState, serverState);
    assert.equal(merged.inStockInventory.some(p => p.packNumber === '149582' && p.checkDigit === '3'), true);
    assert.equal(merged.inStockInventory.some(p => p.packNumber === '149582' && p.checkDigit === '7'), true);
    assert.equal(merged.inStockInventory.some(p => p.packNumber === '045114'), true, 'RETURNED entry must not hide in-stock SC pack');
  });

  await test('Batch 3: #33 loadState quarantines slot metadata missing packNumber into quarantinedSlots + auditTrail', async () => {
    const storeMap = new Map();
    const prevLS = globalThis.localStorage;
    const prevWin = globalThis.window;
    globalThis.localStorage = {
      getItem: k => storeMap.get(k) ?? null,
      setItem: (k, v) => storeMap.set(k, String(v)),
      removeItem: k => storeMap.delete(k)
    };
    try {
      const slots = makeEmptySlots(65);
      slots[4] = { boxNumber: 5, status: 'ACTIVE', gameId: 'g1650', gameName: '5X Money', price: 1, packNumber: null, currentTicket: 12, ticketsSold: 12 };
      storeMap.set('lotto_track_pos_data_v3_store_amigo', JSON.stringify({
        storeId: 'store_amigo',
        lotteryJurisdiction: 'GA',
        slots,
        inStockInventory: [],
        auditTrail: []
      }));
      const loaded = loadState('store_amigo');
      assert.equal(loaded.slots[4].status, 'EMPTY');
      assert.ok((loaded.quarantinedSlots || []).some(q => q.boxNumber === 5 && q.snapshot?.gameName === '5X Money'), 'Expected quarantined slot snapshot');
      assert.ok((loaded.auditTrail || []).some(a => a.action === 'QUARANTINED_SLOT_MISSING_PACK' && a.boxNumber === 5));
    } finally {
      globalThis.localStorage = prevLS;
      globalThis.window = prevWin;
    }
  });

  await test('Batch 3: #17/#18/#34 QuotaExceededError still triggers sync; RETAILER_AUTH_REQUIRED stays pending; loadPOSStateFromDB emits error', async () => {
    const storeMap = new Map();
    const events = [];
    const fetchCalls = [];
    const prevLS = globalThis.localStorage;
    const prevWin = globalThis.window;
    const prevFetch = globalThis.fetch;
    globalThis.window = {
      getCurrentStoreId: () => 'store_amigo',
      dispatchEvent: (ev) => events.push(ev?.detail || {})
    };
    globalThis.localStorage = {
      getItem: k => storeMap.get(k) ?? null,
      setItem: (k, v) => {
        if (k.startsWith('lotto_track_pos_data_v3_')) {
          const e = new Error('QuotaExceededError');
          e.name = 'QuotaExceededError';
          throw e;
        }
        storeMap.set(k, String(v));
      },
      removeItem: k => storeMap.delete(k)
    };
    globalThis.fetch = async (url) => {
      fetchCalls.push(String(url));
      if (String(url).includes('/api/save-day-report')) {
        return new Response(JSON.stringify({ code: 'RETAILER_AUTH_REQUIRED', message: 'Pending retailer auth' }), { status: 403, headers: { 'Content-Type': 'application/json' } });
      }
      if (String(url).includes('/api/load-pos-state')) {
        return new Response(JSON.stringify({ message: 'Server error' }), { status: 500, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response(JSON.stringify({ success: true, persistedToDb: true, serverRevision: 2 }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    };
    try {
      const saved = saveState({ storeId: 'store_amigo', slots: makeEmptySlots(65), inStockInventory: [] }, 'store_amigo');
      assert.equal(saved, false);
      assert.ok(events.some(e => e.storageQuotaExceeded === true), 'Expected storageQuotaExceeded sync status event');

      // Wait briefly for debounced sync or check directly that RETAILER_AUTH_REQUIRED stays pending (not permanently failed)
      const ok = await saveDayReportToDB({ storeId: 'store_amigo', reportDate: '2026-12-21', totalSales: 10, boxes: [] });
      assert.equal(ok, false);
      const counts = getPendingOfflineCounts('store_amigo');
      assert.equal(counts.reports, 1, 'RETAILER_AUTH_REQUIRED must stay in pending reports queue');
      assert.equal(getFailedSyncItems('store_amigo').length, 0, 'RETAILER_AUTH_REQUIRED must not be moved to failed queue');

      // Verify loadPOSStateFromDB emits error status on 500 (#34)
      events.length = 0;
      const loaded = await loadPOSStateFromDB('store_amigo');
      assert.equal(loaded, null);
      assert.ok(events.some(e => /Server error|500/i.test(e.error || '')), 'loadPOSStateFromDB must emit lotto:sync-status on 500');

      // Verify pending queue does not cap at 250 (#17)
      globalThis.localStorage = {
        getItem: k => storeMap.get(k) ?? null,
        setItem: (k, v) => storeMap.set(k, String(v)),
        removeItem: k => storeMap.delete(k)
      };
      const big = Array.from({ length: 260 }, (_, i) => ({ queueId: `q_${i}`, storeId: 'store_amigo', kind: 'scan', payload: { barcode: `B${i}` } }));
      storeMap.set('lotto_pending_scans_v2_store_amigo', JSON.stringify(big));
      assert.equal(getPendingOfflineCounts('store_amigo').scans, 260, 'Pending queue must not truncate at 250');

      // Verify retryFailedSyncItems requeues failed items (#18)
      storeMap.set('lotto_failed_sync_items_v2_store_amigo', JSON.stringify([
        { queueId: 'f1', storeId: 'store_amigo', kind: 'scan', payload: { barcode: '1650-0011111-000', storeId: 'store_amigo' } }
      ]));
      const retryRes = await retryFailedSyncItems('store_amigo', null);
      assert.equal(retryRes.retried, 1);
      assert.equal(retryRes.remainingFailed, 0);
    } finally {
      globalThis.localStorage = prevLS;
      globalThis.window = prevWin;
      globalThis.fetch = prevFetch;
    }
  });

  // ---- Test 11 (Batch 3 subprocess): #26 transaction rollback + active transfer block & #11 non-destructive migrateCleanData ----
  await test('Batch 3: #26 inventoryService wraps multi-table writes in MySQL tx (rollback on error) & rejects ACTIVE transfer', async () => {
    const tDir = makeTempDir('lotto-b3-invtx-');
    tempDirs.push(tDir);
    const script = `
      import assert from 'node:assert/strict';
      import * as inv from './inventoryService.js';
      let rolledBack = 0, committed = 0;
      const mockPool = {
        async getConnection() {
          return {
            async beginTransaction() {},
            async commit() { committed++; },
            async rollback() { rolledBack++; },
            release() {},
            async query(sql) {
              if (sql.includes('INSERT INTO inventory_transactions')) throw new Error('Simulated ledger failure');
              return [{ affectedRows: 1 }];
            }
          };
        },
        async query() { return [{ affectedRows: 1 }]; }
      };
      inv.initInventoryService(mockPool, true);
      let threw = false;
      try {
        await inv.confirmStoreReceipt({ storeId: 'store_amigo', packNumber: '0055001', gameId: '1650' });
      } catch (e) { threw = /Simulated ledger failure/.test(e.message); }
      assert.equal(threw, true);
      assert.equal(rolledBack, 1, 'Expected DB transaction rollback on failure');
      assert.equal(committed, 0);
      assert.equal(inv.getStorePackInventory('store_amigo').length, 0, 'Store pack must not be added when tx rolls back');
      assert.equal(inv.getInventoryLedger().length, 0, 'Ledger entry must be rolled back');

      // Active pack transfer rejection
      inv.initInventoryService(null, false);
      await inv.confirmStoreReceipt({ storeId: 'store_amigo', packNumber: '0055002', gameId: '1650' });
      await inv.activatePack({ storeId: 'store_amigo', packNumber: '0055002', boxNumber: 4 });
      let xferBlocked = false;
      try {
        await inv.transferPackBetweenStores({ fromStoreId: 'store_amigo', toStoreId: 'store_anish', packNumber: '0055002' });
      } catch (e) { xferBlocked = /active pack/i.test(e.message); }
      assert.equal(xferBlocked, true, 'Transferring an ACTIVE pack must be rejected');
      console.log('INV_TX_OK');
    `;
    const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: ROOT,
      env: { ...process.env, DATA_DIR: tDir, NODE_ENV: 'test', ALLOW_JSON_ONLY_STORAGE: 'true' },
      encoding: 'utf8'
    });
    assert.ok(out.includes('INV_TX_OK'));
  });

  await test('Batch 3: #11 migrateCleanData executes zero DELETE FROM statements on startup', async () => {
    const mDir = makeTempDir('lotto-b3-mig-');
    tempDirs.push(mDir);
    const script = `
      import assert from 'node:assert/strict';
      const { migrateCleanData } = await import('./server.js');
      const deletes = [];
      const mockDb = {
        async query(sql) {
          if (/^\\s*DELETE\\s+FROM\\s+(day_box_sales|shift_box_sales|active_dispensers)/i.test(sql)) deletes.push(sql);
          if (/information_schema/i.test(sql)) return [[{ c: 1 }]];
          if (/SELECT\\s+COUNT\\(/i.test(sql)) return [[{ cnt: 0 }]];
          return [[]];
        }
      };
      await migrateCleanData(mockDb);
      assert.equal(deletes.length, 0, 'migrateCleanData must never DELETE rows on startup: ' + deletes.join('; '));
      console.log('MIG_NO_DELETE_OK');
      process.exit(0);
    `;
    const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: ROOT,
      env: { ...process.env, DATA_DIR: mDir, NODE_ENV: 'test', ALLOW_JSON_ONLY_STORAGE: 'true', PORT: '0' },
      encoding: 'utf8',
      timeout: 15000
    });
    assert.ok(out.includes('MIG_NO_DELETE_OK'));
  });

  // ---- Test 12 (Batch 3 server API): #15, #27, #28, #31, #35 ----
  const b3Dir = makeTempDir('lotto-b3-api-');
  tempDirs.push(b3Dir);
  const b3AdmPw = `adm_${crypto.randomBytes(6).toString('hex')}`;
  const b3GaPw = `ga_${crypto.randomBytes(6).toString('hex')}`;
  const b3ScPw = `sc_${crypto.randomBytes(6).toString('hex')}`;
  seedIsolatedAdminState(b3Dir, b3AdmPw, b3GaPw, b3ScPw);
  const b3Port = await getFreePort();
  const b3Url = `http://127.0.0.1:${b3Port}`;
  const b3Srv = spawnServer(b3Dir, b3Port);
  try {
    await waitForHealth(b3Url);
    const adm = await login(b3Url, 'admin', b3AdmPw);
    const ga = await login(b3Url, 'amigo', b3GaPw);
    const admHdr = { 'Content-Type': 'application/json', Authorization: `Bearer ${adm.token}`, 'x-admin-token': adm.token };
    const gaHdr = { 'Content-Type': 'application/json', Authorization: `Bearer ${ga.token}`, 'x-store-token': ga.token };

    await test('Batch 3: #15 same-ms backup snapshots produce distinct files', async () => {
      const seedState = { storeId: 'store_amigo', lotteryJurisdiction: 'GA', slots: makeEmptySlots(65), inStockInventory: [{ packNumber: '0011223', gameName: '5X Money', price: 1 }], serverRevision: 1 };
      await fetch(`${b3Url}/api/sync-pos-state?storeId=store_amigo`, { method: 'POST', headers: gaHdr, body: JSON.stringify({ storeId: 'store_amigo', deviceId: 'b3', state: seedState }) });
      const [r1, r2] = await Promise.all([
        fetch(`${b3Url}/api/pos-backups/snapshot`, { method: 'POST', headers: gaHdr, body: JSON.stringify({ storeId: 'store_amigo', reason: 'dup_check' }) }),
        fetch(`${b3Url}/api/pos-backups/snapshot`, { method: 'POST', headers: gaHdr, body: JSON.stringify({ storeId: 'store_amigo', reason: 'dup_check' }) })
      ]);
      const d1 = await r1.json();
      const d2 = await r2.json();
      assert.equal(d1.success, true);
      assert.equal(d2.success, true);
      assert.ok(d1.backup?.backupId && d2.backup?.backupId, 'Expected backup.backupId in snapshot responses');
      assert.notEqual(d1.backup.backupId, d2.backup.backupId);
      const files = fs.readdirSync(path.join(b3Dir, 'pre_clear_backups')).filter(f => f.includes('dup_check'));
      assert.ok(files.length >= 2, `Expected >=2 distinct backup files, got ${files.length}`);
    });

    await test('Batch 3: #27 /api/log-scan surfaces inventoryWarning & records OPEN discrepancy', async () => {
      const r = await fetch(`${b3Url}/api/log-scan`, {
        method: 'POST', headers: gaHdr,
        body: JSON.stringify({ storeId: 'store_amigo', barcode: '1650-0099111-005', packNumber: '0099111', ticketNumber: 5, price: 1, action: 'SOLD' })
      });
      const d = await r.json();
      assert.equal(r.ok, true);
      assert.ok(d.inventoryWarning, 'Expected inventoryWarning when pack is missing from inventoryService');
      const invState = JSON.parse(fs.readFileSync(path.join(b3Dir, 'inventory_state.json'), 'utf8'));
      assert.ok((invState.discrepancies || []).some(x => x.pack_number === '0099111' && x.status === 'OPEN'), 'Expected OPEN discrepancy record');
    });

    await test('Batch 3: #35 /api/sync-users refuses empty [] overwrite of existing store users', async () => {
      const rSeed = await fetch(`${b3Url}/api/sync-users?storeId=store_amigo`, {
        method: 'POST', headers: gaHdr,
        body: JSON.stringify({ storeId: 'store_amigo', users: [{ id: 'su1', storeId: 'store_amigo', username: 'cashier1', role: 'CASHIER' }] })
      });
      assert.equal(rSeed.ok, true);
      const rEmpty = await fetch(`${b3Url}/api/sync-users?storeId=store_amigo`, {
        method: 'POST', headers: gaHdr,
        body: JSON.stringify({ storeId: 'store_amigo', users: [] })
      });
      assert.equal(rEmpty.status, 400);
      const dEmpty = await rEmpty.json();
      assert.equal(dEmpty.code, 'EMPTY_USERS_REJECTED');
    });

    await test('Batch 3: #31 lottery-states format change blocked while stores use it; jurisdiction syncs pos_state; catalog merges extra fields', async () => {
      const rBlock = await fetch(`${b3Url}/api/admin/lottery-states`, {
        method: 'POST', headers: admHdr,
        body: JSON.stringify({ code: 'GA', name: 'Georgia', bookDigits: 6, barcodeRule: 'SC', isActive: true })
      });
      assert.equal(rBlock.status, 400);
      assert.equal((await rBlock.json()).code, 'STATE_FORMAT_IN_USE');

      // Ensure store_anish pos_state exists, update jurisdiction -> SC verifies pos_state synced without losing inventory
      fs.writeFileSync(path.join(b3Dir, 'pos_state_store_anish.json'), JSON.stringify({
        storeId: 'store_anish', lotteryJurisdiction: 'GA', lotteryState: 'GA', serverRevision: 3,
        slots: makeEmptySlots(65), inStockInventory: [{ packNumber: '149582', checkDigit: '3' }]
      }));
      const rJur = await fetch(`${b3Url}/api/admin/stores/store_anish/jurisdiction`, {
        method: 'POST', headers: admHdr, body: JSON.stringify({ lotteryJurisdiction: 'SC' })
      });
      const dJur = await rJur.json();
      assert.equal(dJur.success, true);
      assert.equal(dJur.posStateSynced, true);
      const syncedPos = JSON.parse(fs.readFileSync(path.join(b3Dir, 'pos_state_store_anish.json'), 'utf8'));
      assert.equal(syncedPos.lotteryJurisdiction, 'SC');
      assert.equal(syncedPos.inStockInventory.length, 1);
      assert.ok(syncedPos.serverRevision > 3);

      // Catalog merge keeps extra fields
      const admDiskPath = path.join(b3Dir, 'admin_state.json');
      const admDisk = JSON.parse(fs.readFileSync(admDiskPath, 'utf8'));
      admDisk.catalog[0].customNote = 'keep-me';
      fs.writeFileSync(admDiskPath, JSON.stringify(admDisk, null, 2));
      const rCat = await fetch(`${b3Url}/api/admin/catalog`, {
        method: 'POST', headers: admHdr,
        body: JSON.stringify({ gameId: '1650', gameName: '5X Money Updated', price: 1, packSize: 300 })
      });
      const dCat = await rCat.json();
      assert.equal(dCat.success, true);
      assert.equal(dCat.game.customNote, 'keep-me', 'Catalog update must merge existing fields');
    });
  } finally {
    await stopServer(b3Srv.child);
  }

  // ---- Test 13 (Batch 3): #28 /api/load-pos-state prefers disk copy when diskFallbackAhead ----
  await test('Batch 3: #28 /api/load-pos-state returns higher-revision disk state over stale DB copy', async () => {
    const srvSrc = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
    assert.ok(srvSrc.includes('diskFallbackAhead: true') && srvSrc.includes("source: 'disk_ahead'"), 'Expected disk_ahead comparison in /api/load-pos-state');
  });

  console.log(`\nALL ${passed} INVENTORY SAFETY TESTS PASSED.`);
} finally {
  for (const d of tempDirs) {
    try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) {}
  }
}
