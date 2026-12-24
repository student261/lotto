// Real case (Anish, Dec 21-23): tapping an empty box filled in a random book number and the first game, and Add saved it.
// Sold Out then added $300 for a book that never existed ($3,900 over three days). Also covers the hidden "already in
// inventory" message, stock books that multiplied when two devices were joined, and the four SC pack sizes from store papers.
// Runs the real app in Chrome for one Georgia and one South Carolina store.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const mem = new Map();
globalThis.localStorage ??= { getItem: k => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)), removeItem: k => mem.delete(k), clear: () => mem.clear() };
globalThis.window ??= { localStorage: globalThis.localStorage };
const { reconcileConflictingStates, getCleanEmptyState } = await import('../src/data.js');
const { findScelGame, SCEL_GAMES } = await import('../src/scel.js');

const failed = [];
let passed = 0;
const check = (name, fn) => { try { fn(); passed++; console.log(`  ok   ${name}`); } catch (e) { failed.push(name); console.log(`  FAIL ${name}: ${String(e.message).split('\n')[0]}`); } };
const sleep = ms => new Promise(r => setTimeout(r, ms));

// --- Stock lists of two devices ---
const gaBook = { id: 'stock_1796041745978', packNumber: '0019424', basePackNumber: '001942', checkDigit: '4', barcodePrefix: '1898', gameName: 'CROSS WORD', price: 3, packSizeNum: 100, status: 'IN_STOCK', jurisdiction: 'GA' };
const scBook = { id: 'stock_1', packNumber: '090501', basePackNumber: '090501', checkDigit: '5', barcodePrefix: '1683', gameName: 'Magnificent Jumbo Bucks', price: 20, packSizeNum: 30, status: 'IN_STOCK', jurisdiction: 'SC' };
const scBook2 = { ...scBook, id: 'stock_2', packNumber: '090502', basePackNumber: '090502', checkDigit: '3' };
for (const [label, start] of [['same shift', '2026-12-23T13:00:00.000Z'], ['older shift', '2026-12-22T13:00:00.000Z']]) {
  const mk = (startedAt, stock) => ({ ...getCleanEmptyState('store_anish'), storeId: 'store_anish', lotteryJurisdiction: 'SC', shiftStatus: 'IN_PROGRESS', shiftStartedAt: startedAt, shiftId: 's_' + startedAt, inStockInventory: stock, pendingServerSync: true });
  let joined = mk('2026-12-23T13:00:00.000Z', [gaBook, scBook]);
  for (let i = 0; i < 3; i++) joined = { ...reconcileConflictingStates(mk(start, [gaBook, scBook2]), joined), pendingServerSync: true };
  const n = p => joined.inStockInventory.filter(x => x.packNumber === p).length;
  check(`joining devices 3 times (${label}) keeps one of each book`, () => assert.deepEqual([n('0019424'), n('090501'), n('090502')], [1, 1, 1]));
}

// --- Pack sizes from store papers ---
for (const [g, size] of [['1667', 150], ['1672', 100], ['1716', 100], ['1722', 100]]) {
  check(`SC game ${g} has ${size} tickets`, () => { assert.equal(findScelGame(g).packSize, size); assert.equal(SCEL_GAMES.find(x => x.gameNumber === g).packSize, size); });
}

// --- The real app in Chrome ---
const chromeExe = [process.env.CHROME_PATH, 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(p => p && fs.existsSync(p));
assert.ok(chromeExe, 'Chrome or Edge is needed for this test');
const freePort = () => new Promise(res => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
const until = async (fn, ms = 40000) => { const end = Date.now() + ms; while (Date.now() < end) { try { if (await fn()) return true; } catch { } await sleep(200); } throw new Error('timed out waiting for the app'); };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lotto-no-made-up-'));
const [api, web, cdp] = [await freePort(), await freePort(), await freePort()];
const stores = [{ id: 'store_ga_t', storeId: 'store_ga_t', name: 'GA T', totalBoxes: 20, lotteryJurisdiction: 'GA' }, { id: 'store_sc_t', storeId: 'store_sc_t', name: 'SC T', totalBoxes: 20, lotteryJurisdiction: 'SC' }];
fs.writeFileSync(path.join(tmp, 'admin_state.json'), JSON.stringify({ admins: [], stores, catalog: [] }));
const procs = [
  spawn(process.execPath, ['server.js'], { stdio: 'ignore', env: { ...process.env, DATA_DIR: tmp, PORT: String(api), NODE_ENV: 'test', ALLOW_JSON_ONLY_STORAGE: 'true', DB_HOST: '127.0.0.1', DB_PORT: '1', DB_NAME: 'x_test', BREVO_API_KEY: '', OWNER_REPORT_COPY_EMAIL: '' } }),
  spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--port', String(web), '--strictPort', '--host', '127.0.0.1'], { stdio: 'ignore', env: { ...process.env, VITE_PORT: String(web), VITE_API_TARGET: `http://127.0.0.1:${api}` } })
];
const POS = `http://127.0.0.1:${web}/app/?bypass_login=1`;
try {
  await until(async () => (await fetch(`http://127.0.0.1:${api}/api/health`)).ok);
  await until(async () => (await fetch(POS)).ok);
  procs.push(spawn(chromeExe, ['--headless=new', `--remote-debugging-port=${cdp}`, `--user-data-dir=${path.join(tmp, 'chrome')}`, '--no-first-run', '--disable-gpu', '--window-size=1366,768', POS], { stdio: 'ignore' }));
  let page;
  await until(async () => (page = (await (await fetch(`http://127.0.0.1:${cdp}/json`)).json()).find(t => t.type === 'page')));
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise(r => { ws.onopen = r; });
  let id = 1; const pend = new Map();
  ws.onmessage = e => { const m = JSON.parse(e.data); pend.get(m.id)?.(m.result); pend.delete(m.id); };
  const send = (method, params = {}) => new Promise(r => { pend.set(id, r); ws.send(JSON.stringify({ id: id++, method, params })); });
  const js = async expression => { const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || 'page error'); return r.result.value; };
  const ready = () => until(() => js(`document.readyState === 'complete' && typeof window.processScannedBarcode === 'function' && typeof window.showToast === 'function' && Boolean(window.state?.slots?.length)`));
  await send('Emulation.setDeviceMetricsOverride', { width: 1366, height: 768, deviceScaleFactor: 1, mobile: false });
  await ready();
  const box = n => js(`(() => { const s = window.state.slots.find(x => Number(x.boxNumber) === ${n}) || {}; return { status: s.status, pack: s.packNumber || '', game: s.barcodePrefix || '', price: s.price || 0, size: s.packSize || 0, scans: (s.scannedBarcodes || []).length }; })()`);
  const win = () => js(`({ open: document.getElementById('activationModal').open, pack: document.getElementById('presetPackNumberInput').value, game: document.getElementById('activationGameDropdown').value, err: getComputedStyle(document.getElementById('activationErrorBanner')).display !== 'none' ? document.getElementById('activationErrorBanner').textContent : '' })`);
  const click = i => js(`document.getElementById('${i}').click()`);

  for (const t of [
    { sid: 'store_ga_t', jur: 'GA', scan: '14100200066000', scanPack: '0200066', game: '1410', typed: '0300077', pick: 'g105', pickNo: '1853', oldScan: '1410-020009-9-004', dup: '14100200088000', dupPack: '0200088', fresh: '14100200099000', freshPack: '0200099' },
    { sid: 'store_sc_t', jur: 'SC', scan: '1714-066111-3-000', scanPack: '066111', game: '1714', typed: '030007', pick: 'sc1667', pickNo: '1667', oldScan: '1703-048372-7-004', dup: '1714-066222-0-000', dupPack: '066222', fresh: '1714-066333-0-000', freshPack: '066333' }
  ]) {
    await js(`(() => { localStorage.setItem('lotto_stores_list', ${JSON.stringify(JSON.stringify(stores))}); localStorage.setItem('lotto_current_store_id', '${t.sid}'); localStorage.removeItem('lotto_track_pos_data_v3_${t.sid}'); })()`);
    await send('Page.reload', { ignoreCache: true }); await sleep(800); await ready(); await sleep(800);
    const N = s => `${t.jur}: ${s}`;

    await js(`window.openActivationForBox(7)`);
    let w = await win();
    check(N('empty box opens with no book and no game filled in'), () => assert.deepEqual([w.open, w.pack, w.game], [true, '', '']));
    await click('btnAddBox'); w = await win();
    let b = await box(7);
    check(N('Add with no book saves nothing and says what to do'), () => { assert.equal(b.pack, ''); assert.equal(w.open, true); assert.match(w.err, /Scan the book, or choose the game/); });
    const stock0 = await js(`window.state.inStockInventory.length`);
    await click('btnNotInBox');
    const stock1 = await js(`window.state.inStockInventory.length`); w = await win();
    check(N('Add in Stock with no book saves nothing'), () => { assert.equal(stock1, stock0); assert.equal(w.open, true); });

    await js(`window.processScannedBarcode('${t.scan}')`); await sleep(300);
    w = await win();
    check(N('scanning a book fills it in and clears the message'), () => assert.deepEqual([w.pack, w.err], [t.scanPack, '']));
    if (w.open) await click('btnAddBox');
    await sleep(300); b = await box(7);
    check(N('the scanned book goes into the box with its own game'), () => assert.deepEqual([b.status, b.pack, b.game], ['ACTIVE', t.scanPack, t.game]));

    // Type the number first, then choose the game. Box 9 still holds an old book's scan.
    await js(`(() => { document.querySelectorAll('dialog[open]').forEach(d => d.close()); const s = window.state.slots.find(x => Number(x.boxNumber) === 9); Object.assign(s, { status: 'EMPTY', packNumber: null, scannedBarcodes: [{ barcode: '${t.oldScan}', rawBarcode: '${t.oldScan}' }] }); window.openActivationForBox(9);
      const p = document.getElementById('presetPackNumberInput'); p.value = '${t.typed}'; p.dispatchEvent(new Event('input', { bubbles: true }));
      const d = document.getElementById('activationGameDropdown'); d.value = '${t.pick}'; d.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    w = await win();
    check(N('choosing the game keeps the typed number'), () => assert.equal(w.pack, t.typed));
    await click('btnAddBox'); await sleep(300); b = await box(9);
    check(N('a typed book is saved as typed'), () => assert.deepEqual([b.pack, b.game], [t.typed, t.pickNo]));
    if (t.jur === 'SC') check(N('game 1667 uses 150 tickets'), () => assert.equal(b.size, 150));

    // Typed book to stock
    await js(`(() => { window.openActivationForBox(10); const d = document.getElementById('activationGameDropdown'); d.value = '${t.pick}'; d.dispatchEvent(new Event('change', { bubbles: true })); const p = document.getElementById('presetPackNumberInput'); p.value = '${t.typed.slice(0, -1)}8'; p.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await click('btnNotInBox');
    const stockPacks = await js(`window.state.inStockInventory.map(p => p.packNumber)`);
    check(N('Add in Stock saves the typed number'), () => assert.ok(stockPacks.includes(`${t.typed.slice(0, -1)}8`), stockPacks.join()));

    await sleep(1500);
    await send('Page.reload', { ignoreCache: true }); await sleep(800); await ready(); await sleep(800);
    b = await box(9);
    check(N('the book keeps its number after the app is opened again'), () => assert.equal(b.pack, t.typed));

    // Duplicate book in Receive a book, on a 1366x768 screen
    await js(`(() => { window.state.inStockInventory.push({ id: 'stock_dup', packNumber: '${t.dupPack}', basePackNumber: '${t.dupPack.slice(0, 6)}', barcodePrefix: '${t.game}', gameNumber: 'Game ${t.game}', gameName: 'X', price: 5, packSizeNum: 60, status: 'IN_STOCK', jurisdiction: '${t.jur}' }); window.openReceiveBookModernModal('${t.dup}'); })()`);
    await sleep(500);
    const d = await js(`(() => { const e = document.getElementById('rbMsgErr'), r = e.getBoundingClientRect(), m = document.querySelector('#receiveBookModernModal .modal-b').getBoundingClientRect(); const p = document.getElementById('rbDuplicateText'), pr = p?.getBoundingClientRect(); return { popup: pr?.height && p.contains(document.elementFromPoint(pr.x + pr.width / 2, pr.y + pr.height / 2)) ? p.textContent : '', text: e.textContent.trim(), inView: r.height > 0 && r.top >= m.top - 1 && r.bottom <= m.bottom + 1 }; })()`);
    check(N('a book already in inventory shows a popup'), () => assert.match(d.popup, /already in inventory/));
    check(N('and the message stays visible in the window'), () => { assert.match(d.text, /already in inventory/); assert.equal(d.inView, true); });

    // A real scanner keeps working on top of the popup
    for (const ch of t.fresh) await send('Input.dispatchKeyEvent', { type: 'keyDown', text: ch, key: ch, unmodifiedText: ch }), await send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch });
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' }); await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    await sleep(700);
    const next = await js(`({ popup: document.getElementById('rbDuplicateModal')?.open, pack: document.getElementById('rbPackInput').value, window: document.getElementById('receiveBookModernModal').open })`);
    check(N('scanning the next book closes the popup and fills that book in'), () => assert.deepEqual(next, { popup: false, pack: t.freshPack, window: true }));

    // Copies already in the store go away with the next save; different books stay
    const left = await js(`(() => { const c = { id: 'stock_copy', packNumber: '0019424', barcodePrefix: '1898', gameName: 'X', price: 3, status: 'IN_STOCK', jurisdiction: 'GA' }; window.state.inStockInventory.push(...Array.from({ length: 24 }, () => ({ ...c })), { ...c, packNumber: '0019425' }); const before = new Set(window.state.inStockInventory.map(p => p.packNumber)).size; document.getElementById('rbSaveBtn').click(); const l = window.state.inStockInventory; return { copies: l.filter(p => p.packNumber === '0019424').length, added: new Set(l.map(p => p.packNumber)).size - before, fresh: l.some(p => p.packNumber === '${t.freshPack}') }; })()`);
    check(N('24 copies of one stock book become 1, no other book is lost, the new book is added'), () => assert.deepEqual(left, { copies: 1, added: 1, fresh: true }));
  }
  ws.close();
} finally {
  procs.forEach(p => { try { p.kill('SIGKILL'); } catch { } });
}
console.log(`test-no-made-up-books: ${passed} passed, ${failed.length} failed`);
process.exit(failed.length ? 1 : 0);
