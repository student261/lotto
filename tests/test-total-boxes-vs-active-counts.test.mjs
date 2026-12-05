import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  getConfiguredTotalBoxes,
  getDispenserBoxCounts,
  getCleanEmptyState,
  loadState,
  saveState,
  saveStoresList,
  getStoreStorageKey
} from '../src/data.js';
import { getInventoryScreenData } from '../src/inventoryData.js';
import { getScreenDayReportData } from '../src/dayReportData.js';

const storageMap = new Map();
if (typeof globalThis.localStorage === 'undefined') {
  globalThis.localStorage = {
    getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
    setItem: (k, v) => storageMap.set(k, String(v)),
    removeItem: (k) => storageMap.delete(k),
    clear: () => storageMap.clear()
  };
}
if (typeof globalThis.window === 'undefined') {
  globalThis.window = { localStorage: globalThis.localStorage };
}

let passed = 0;
function test(name, fn) {
  storageMap.clear();
  fn();
  passed++;
  console.log(`  ✓ PASS: ${name}`);
}

console.log('=== FINAL POS COUNT FIX: TOTAL BOXES VS ACTIVE BOXES REGRESSION SUITE ===');

test('1. Fresh stores respect configured totalBoxes (<65, 65, >65) without clamping or using active count', () => {
  saveStoresList([
    { id: 'store_custom_36', name: 'Small Store', totalBoxes: 36, lotteryJurisdiction: 'GA' },
    { id: 'store_downtown', name: 'DOWNTOWN QUICK MART', totalBoxes: 60, lotteryJurisdiction: 'GA' },
    { id: 'store_large_84', name: 'Large Store', totalBoxes: 84, lotteryJurisdiction: 'SC' }
  ]);

  const smallState = getCleanEmptyState({ storeId: 'store_custom_36' });
  assert.strictEqual(smallState.totalSlots, 36);
  assert.strictEqual(smallState.slots.length, 36);
  const cSmall = getDispenserBoxCounts(smallState);
  assert.deepStrictEqual(
    { totalBoxes: cSmall.totalBoxes, active: cSmall.active, empty: cSmall.empty, soldOut: cSmall.soldOut, pendingActivation: cSmall.pendingActivation },
    { totalBoxes: 36, active: 0, empty: 36, soldOut: 0, pendingActivation: 0 }
  );

  const downtownState = getCleanEmptyState({ storeId: 'store_downtown' });
  assert.strictEqual(downtownState.totalSlots, 60);
  assert.strictEqual(getDispenserBoxCounts(downtownState).empty, 60);

  const largeState = getCleanEmptyState({ storeId: 'store_large_84' });
  assert.strictEqual(largeState.totalSlots, 84);
  assert.strictEqual(getDispenserBoxCounts(largeState).empty, 84);

  // Inventory & Day Report reflect custom total boxes accurately (no hardcoded 65)
  assert.strictEqual(getInventoryScreenData(smallState).kpis.emptyBoxesCount, 36);
  assert.strictEqual(getInventoryScreenData(smallState).counts.totalBoxes, 36);
  assert.strictEqual(getScreenDayReportData(smallState, { showEmptyBoxes: true }).boxes.length, 36);
});

test('2. Store with some active, sold-out, pending-activation, and empty boxes keeps all 5 counts distinct and total constant', () => {
  saveStoresList([{ id: 'store_mix_48', name: 'Mix 48', totalBoxes: 48, lotteryJurisdiction: 'GA' }]);
  const mixState = getCleanEmptyState({ storeId: 'store_mix_48' });

  // Activate 2 boxes, mark 2 sold out (one 0-sold), mark 2 pending activation
  mixState.slots[0] = { ...mixState.slots[0], status: 'ACTIVE', packNumber: '0016624', gameName: 'G1', price: 10, packSize: 30 };
  mixState.slots[1] = { ...mixState.slots[1], status: 'ACTIVE', packNumber: '0016625', gameName: 'G1', price: 10, packSize: 30 };
  mixState.slots[4] = { ...mixState.slots[4], status: 'SOLD_OUT', isSoldOut: true, packNumber: '0037510', gameName: 'G2', price: 5, packSize: 60 };
  mixState.slots[5] = { ...mixState.slots[5], status: 'ACTIVE', isSoldOut: true, packNumber: '0037511', gameName: 'G2', price: 5, packSize: 60 };
  mixState.slots[9] = { ...mixState.slots[9], status: 'PENDING_ACTIVATION', needsActivation: true, packNumber: '0011707', gameName: 'G3', price: 2, packSize: 150 };
  mixState.slots[11] = { ...mixState.slots[11], status: 'ACTIVE', needsActivation: true, packNumber: '0025565', gameName: 'G3', price: 2, packSize: 150 };

  const counts = getDispenserBoxCounts(mixState);
  assert.strictEqual(counts.totalBoxes, 48);
  assert.strictEqual(counts.active, 2);
  assert.strictEqual(counts.soldOut, 2);
  assert.strictEqual(counts.pendingActivation, 2);
  assert.strictEqual(counts.empty, 42);
  assert.strictEqual(counts.highestOccupiedBox, 12);
  assert.strictEqual(counts.active + counts.soldOut + counts.pendingActivation + counts.empty, counts.totalBoxes);

  // Changing boxes between empty/active/sold-out/pending keeps totalBoxes constant
  mixState.slots[0].status = 'EMPTY';
  mixState.slots[0].packNumber = null;
  const afterClear = getDispenserBoxCounts(mixState);
  assert.strictEqual(afterClear.totalBoxes, 48);
  assert.strictEqual(afterClear.active, 1);
  assert.strictEqual(afterClear.empty, 43);

  const inv = getInventoryScreenData(mixState);
  assert.strictEqual(inv.kpis.totalBoxesCount, 48);
  assert.strictEqual(inv.kpis.packsOnRackCount, 1);
  assert.strictEqual(inv.kpis.soldOutBoxesCount, 2);
  assert.strictEqual(inv.kpis.pendingActivationBoxesCount, 2);
  assert.strictEqual(inv.kpis.emptyBoxesCount, 43);
});

test('3. Custom box counts & visibleBoxNumbers persist across loadState reload without snapping back to 65', () => {
  saveStoresList([{ id: 'store_custom_50', name: 'Custom 50', totalBoxes: 50, lotteryJurisdiction: 'SC' }]);
  const custom = getCleanEmptyState({ storeId: 'store_custom_50' });
  custom.slots[2] = { ...custom.slots[2], status: 'ACTIVE', packNumber: '047212', gameName: 'SC 1', price: 5, packSize: 60 };
  custom.slots[18] = { ...custom.slots[18], status: 'SOLD_OUT', isSoldOut: true, packNumber: '047213', gameName: 'SC 2', price: 5, packSize: 60 };
  custom.visibleBoxNumbers = [19, 3];
  localStorage.setItem(getStoreStorageKey('store_custom_50'), JSON.stringify(custom));

  const reloaded = loadState('store_custom_50');
  assert.strictEqual(reloaded.totalSlots, 50);
  assert.strictEqual(reloaded.slots.length, 50);
  assert.deepStrictEqual(reloaded.visibleBoxNumbers, [19, 3]);
  const rCounts = getDispenserBoxCounts(reloaded);
  assert.strictEqual(rCounts.totalBoxes, 50);
  assert.strictEqual(rCounts.active, 1);
  assert.strictEqual(rCounts.soldOut, 1);
  assert.strictEqual(rCounts.empty, 48);
});

console.log(`Offline Unit Tests Passed: ${passed}`);

// ---------------------------------------------------------------------------
// 2. Real-Browser E2E Tests (Chrome CDP)
// ---------------------------------------------------------------------------
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const POS_BASE_URL = process.env.POS_BASE_URL;

if (POS_BASE_URL && fs.existsSync(CHROME)) {
  console.log('\n--- Running Total-Boxes vs Active-Boxes Browser E2E against', POS_BASE_URL, '---');
  const CDP_PORT = 9897;
  const profileDir = mkdtempSync(join(tmpdir(), 'chrome-total-boxes-'));
  const chrome = spawn(CHROME, [
    `--remote-debugging-port=${CDP_PORT}`,
    `--user-data-dir=${profileDir}`,
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--window-size=1366,900',
    POS_BASE_URL
  ], { stdio: 'ignore' });

  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  let ws;
  try {
    let targets = null;
    for (let i = 0; i < 40; i++) {
      try {
        targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json`)).json();
        if (targets?.find(t => t.type === 'page')) break;
      } catch {}
      await sleep(250);
    }
    const page = targets?.find(t => t.type === 'page');
    if (!page) throw new Error('Chrome CDP target unavailable');
    ws = new WebSocket(page.webSocketDebuggerUrl);
    let msgId = 1;
    const pending = new Map();
    ws.onmessage = e => {
      const m = JSON.parse(e.data);
      if (m.id && pending.has(m.id)) {
        pending.get(m.id)(m.result);
        pending.delete(m.id);
      }
    };
    await new Promise(r => ws.onopen = r);

    async function send(method, params = {}) {
      const id = msgId++;
      return await new Promise(resolve => {
        pending.set(id, resolve);
        ws.send(JSON.stringify({ id, method, params }));
      });
    }

    async function evalJs(expression) {
      const res = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
      if (res?.exceptionDetails) {
        throw new Error(res.exceptionDetails.exception?.description || JSON.stringify(res.exceptionDetails));
      }
      return res?.result?.value;
    }

    async function waitForApp() {
      for (let i = 0; i < 60; i++) {
        try {
          if (await evalJs(`typeof window.processScannedBarcode === 'function' && Boolean(window.state)`)) return true;
        } catch (err) {
          if (i === 59) console.error('waitForApp last eval error:', err?.message || err);
        }
        await sleep(250);
      }
      try {
        console.error('waitForApp timed out state:', await evalJs(`({ href: location.href, readyState: document.readyState, hasProc: typeof window.processScannedBarcode, hasState: Boolean(window.state), errText: document.body?.innerText?.slice(0, 200) })`));
      } catch {}
      return false;
    }
    assert.strictEqual(await waitForApp(), true, 'App loaded');

    // BT1: Store with all boxes empty + custom configured total (52 boxes) renders 52 total & 0 active after clean boot (NO 19-box fallback!)
    await evalJs(`(() => {
      const customStores = [
        { id: 'store_amigo', name: 'AMIGO FOOD MART', totalBoxes: 65, lotteryJurisdiction: 'GA' },
        { id: 'store_custom_52', name: 'CUSTOM 52 MART', totalBoxes: 52, lotteryJurisdiction: 'GA' }
      ];
      localStorage.setItem('lotto_stores_list', JSON.stringify(customStores));
      localStorage.setItem('lotto_current_store_id', 'store_custom_52');
      localStorage.removeItem('lotto_track_pos_data_v3_store_custom_52');
    })()`);
    await send('Page.reload', { ignoreCache: true });
    assert.strictEqual(await waitForApp(), true, 'Custom 52-box store booted');

    const bt1 = await evalJs(`(() => {
      document.getElementById('navSettings')?.click();
      document.querySelector('.btn-settings-top-tab[data-tab="boxes"]')?.click();
      return {
        sid: localStorage.getItem('lotto_current_store_id'),
        totalText: document.getElementById('settingsTotalBoxesDisplay')?.textContent?.trim(),
        subText: document.getElementById('settingsBoxesCountSub')?.textContent?.trim(),
        captionText: document.getElementById('settingsBoxesCaptionNote')?.textContent?.trim(),
        matrixPills: document.querySelectorAll('#settingsBoxesMatrix .settings-box-pill').length,
        activePills: document.querySelectorAll('#settingsBoxesMatrix .box-pill-active').length,
        ribbonCells: document.querySelectorAll('#slotsRibbon .ribbon-cell').length
      };
    })()`);

    assert.strictEqual(bt1.totalText, '52', 'Fresh custom store shows configured 52 total boxes');
    assert.strictEqual(bt1.subText, '0 active · 52 empty', 'All-empty store shows 0 active, never fake 19');
    assert.ok(bt1.captionText.includes('highest occupied: 0'), 'Caption shows highest occupied 0, never fake 63');
    assert.strictEqual(bt1.matrixPills, 52);
    assert.strictEqual(bt1.activePills, 0);
    passed++;
    console.log('  ✓ PASS: Browser Test 1 (Fresh all-empty custom 52-box store shows 52 total / 0 active without fake 19 or 65 fallback)');

    // BT2: Stepper +/- customizes box count on empty rack (52 -> 50 -> 51), occupies active/sold-out/pending, guards highest occupied, survives Reload + New Shift
    await evalJs(`(() => {
      document.getElementById('btnSettingsBoxesMinus')?.click();
      document.getElementById('btnSettingsBoxesMinus')?.click();
      document.getElementById('btnSettingsBoxesPlus')?.click();
    })()`);

    const bt2BeforeOccupied = await evalJs(`({
      totalText: document.getElementById('settingsTotalBoxesDisplay')?.textContent?.trim(),
      slotsLen: window.state.slots.length,
      subText: document.getElementById('settingsBoxesCountSub')?.textContent?.trim()
    })`);
    assert.strictEqual(bt2BeforeOccupied.totalText, '51', 'Empty rack shrinks & grows cleanly (52 -> 50 -> 51)');
    assert.strictEqual(bt2BeforeOccupied.slotsLen, 51);
    assert.strictEqual(bt2BeforeOccupied.subText, '0 active · 51 empty');

    const bt2Mixed = await evalJs(`(() => {
      document.getElementById('navSellCounter')?.click();
      // Box 4 ACTIVE, Box 10 SOLD_OUT (0 sold), Box 15 PENDING_ACTIVATION
      window.handleSetBoxForTicket(4, '19100016624000', { id: 'g1910', name: 'CA$H 25', price: 10, packSize: 30, barcodePrefix: '1910' }, null, 'CA$H 25', 10, 30);
      const s10 = window.state.slots.find(s => s.boxNumber === 10);
      Object.assign(s10, { status: 'SOLD_OUT', isSoldOut: true, packNumber: '0016625', gameName: 'CA$H 25', price: 10, packSize: 30, startTicket: 0, currentTicket: 0 });
      const s15 = window.state.slots.find(s => s.boxNumber === 15);
      Object.assign(s15, { status: 'PENDING_ACTIVATION', needsActivation: true, packNumber: '0037510', gameName: 'MILLION', price: 5, packSize: 60, startTicket: 0, currentTicket: 0 });
      window.renderHeaderAndMetrics();
      window.renderDispenserRack();
      window.renderSlotsRibbon();
      window.saveState(window.state, 'store_custom_52');
      document.getElementById('navSettings')?.click();
      document.querySelector('.btn-settings-top-tab[data-tab="boxes"]')?.click();
      return {
        totalText: document.getElementById('settingsTotalBoxesDisplay')?.textContent?.trim(),
        subText: document.getElementById('settingsBoxesCountSub')?.textContent?.trim(),
        headerUse: document.getElementById('metricBoxesInUse')?.textContent?.trim(),
        headerEmpty: document.getElementById('metricBoxesEmpty')?.textContent?.trim(),
        ribbonEmpty: document.getElementById('ribbonEmptyCount')?.textContent?.trim()
      };
    })()`);

    assert.strictEqual(bt2Mixed.totalText, '51');
    assert.strictEqual(bt2Mixed.subText, '1 active · 1 sold out · 1 pending · 48 empty');
    assert.strictEqual(bt2Mixed.headerUse, '1 of 51');
    assert.strictEqual(bt2Mixed.headerEmpty, '48 empty');
    assert.strictEqual(bt2Mixed.ribbonEmpty, '48');

    // Cold reload -> verify custom 51 total & separated counts & visibleBoxNumbers persist
    await send('Page.navigate', { url: POS_BASE_URL });
    await sleep(300);
    assert.strictEqual(await waitForApp(), true, 'App reloaded');
    const afterReload = await evalJs(`(() => {
      document.getElementById('navSettings')?.click();
      document.querySelector('.btn-settings-top-tab[data-tab="boxes"]')?.click();
      return {
        sid: localStorage.getItem('lotto_current_store_id'),
        totalSlots: window.state.totalSlots,
        totalText: document.getElementById('settingsTotalBoxesDisplay')?.textContent?.trim(),
        subText: document.getElementById('settingsBoxesCountSub')?.textContent?.trim(),
        visibleBoxes: [...(window.state.visibleBoxNumbers || [])]
      };
    })()`);
    assert.strictEqual(afterReload.sid, 'store_custom_52');
    assert.strictEqual(afterReload.totalSlots, 51);
    assert.strictEqual(afterReload.totalText, '51');
    assert.strictEqual(afterReload.subText, '1 active · 1 sold out · 1 pending · 48 empty');
    assert.ok(afterReload.visibleBoxes.includes(4) && afterReload.visibleBoxes.includes(10), 'Visible rack boxes preserved after reload');

    // Start New Shift -> verify total configured 51 preserved and counts update accurately (pending returned to Safe -> 49 empty, Box 10 stays carried sold-out, Box 4 active)
    const afterShift = await evalJs(`(() => {
      document.getElementById('navSellCounter')?.click();
      document.getElementById('mainShiftActionBtn')?.click();
      document.getElementById('navSettings')?.click();
      document.querySelector('.btn-settings-top-tab[data-tab="boxes"]')?.click();
      return {
        totalText: document.getElementById('settingsTotalBoxesDisplay')?.textContent?.trim(),
        subText: document.getElementById('settingsBoxesCountSub')?.textContent?.trim(),
        visibleBoxes: [...(window.state.visibleBoxNumbers || [])]
      };
    })()`);
    assert.strictEqual(afterShift.totalText, '51', 'Total configured box count stays 51 across New Shift');
    assert.strictEqual(afterShift.subText, '1 active · 1 sold out · 49 empty');
    assert.ok(afterShift.visibleBoxes.includes(4) && afterShift.visibleBoxes.includes(10));
    passed++;
    console.log('  ✓ PASS: Browser Test 2 (Custom counts, Active/SoldOut/Pending/Empty separation, Reload & Start New Shift)');
  } finally {
    try { ws?.close(); } catch {}
    try { chrome?.kill(); } catch {}
    try { rmSync(profileDir, { recursive: true, force: true }); } catch {}
  }
}

console.log(`\nALL TOTAL-BOXES VS ACTIVE-BOXES CHECKS PASSED (${passed} total)`);
