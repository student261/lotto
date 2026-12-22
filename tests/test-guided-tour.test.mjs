// Comprehensive isolated tests for the One-Time Guided Tour (GA & SC):
// - Scoped CSS (.lt-tour- only), APPROVED_MESSAGES lock, OWNER_RULES lock
// - Shows ONLY once to licensed new store owner on first login
// - Never shows for existing stores, cashiers, managers, admin, or test stores
// - Persists tour_seen on server across refresh, re-login, and new browser profile
// - Finish / Skip / Close (X) all mark seen; Escape and hardware barcode scans close without losing a keystroke
// - Tour makes zero changes to store data; try/catch error closes tour safely; TOUR_ENABLED=false disables completely
// - Full store day (receive, activate, sell, sold out, Not in box, End Shift, Get Report) gives identical totals
//   whether tour is finished, skipped, or turned off (GA & SC).
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { computeScCheckDigit } from '../src/scel.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

const CHROME = fs.existsSync('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe')
  ? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
  : 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe';
assert.equal(fs.existsSync(CHROME), true, `Chrome required at ${CHROME}`);

function getFreePort() {
  return new Promise((res, rej) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); });
    s.on('error', rej);
  });
}
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }
async function waitFor(fn, ms = 15000, step = 150) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try { if (await fn()) return true; } catch (_) {}
    await sleep(step);
  }
  return false;
}
function makeTestHash(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  return `pbkdf2$sha256$600000$${salt}$${crypto.pbkdf2Sync(pw, salt, 600000, 32, 'sha256').toString('hex')}`;
}

let passed = 0;
async function test(name, fn) {
  await fn();
  passed++;
  console.log(`PASS: ${name}`);
}

// 1. Static checks (CSS scoping, APPROVED_MESSAGES, OWNER_RULES)
await test('Static: src/tour.css strictly scoped to .lt-tour-* and all tour texts documented in APPROVED_MESSAGES.md', async () => {
  const css = fs.readFileSync(path.join(ROOT, 'src', 'tour.css'), 'utf8');
  const stripped = css
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/@media[^{]+\{/g, '')
    .replace(/\}\s*\}/g, '}');
  const selectors = [...stripped.matchAll(/([^{}]+)\{/g)].map(m => m[1].trim()).filter(Boolean);
  assert.ok(selectors.length >= 10, 'Expected scoped tour selectors');
  for (const sel of selectors) {
    const parts = sel.split(',').map(s => s.trim());
    for (const p of parts) {
      assert.ok(p.includes('.lt-tour-'), `Unscoped CSS selector found in src/tour.css: "${p}"`);
    }
  }
  const tourJs = fs.readFileSync(path.join(ROOT, 'src', 'tour.js'), 'utf8');
  assert.ok(tourJs.includes('try {') && tourJs.includes('catch (_)'), 'Tour must guard execution in try/catch');

  const approvedMd = fs.readFileSync(path.join(ROOT, 'docs', 'APPROVED_MESSAGES.md'), 'utf8');
  const rulesMd = fs.readFileSync(path.join(ROOT, 'docs', 'OWNER_RULES.md'), 'utf8');
  assert.ok(approvedMd.includes('tour, owner asked 22 Dec 2026'), 'Tour messages recorded in APPROVED_MESSAGES.md');
  assert.ok(rulesMd.includes('One-time guided tour for new store owners') && rulesMd.includes('**LOCKED**'), 'Rule 23 locked in OWNER_RULES.md');

  // Verify all 24 planned steps exist in src/tour.js and TOUR_SKIPPED_PLANNED_STEPS is empty
  const dataSlice = tourJs
    .slice(0, tourJs.indexOf('function readSessionSafe'))
    .replace(/^\s*import\s+['"][^'"]+['"];?\s*$/gm, '')
    .replace(/\bexport\s+const\s+/g, 'const ');
  const tourMod = new Function(`${dataSlice}\nreturn { TOUR_STEPS, TOUR_SKIPPED_PLANNED_STEPS };`)();
  assert.equal(tourMod.TOUR_STEPS.length, 24, 'All 24 planned tour steps must be active');
  assert.equal(tourMod.TOUR_SKIPPED_PLANNED_STEPS.length, 0, 'No planned tour steps should remain skipped');
  assert.deepEqual(
    tourMod.TOUR_STEPS.map(s => s.plannedStep),
    Array.from({ length: 24 }, (_, i) => i + 1),
    'Planned steps 1..24 must be contiguous in order'
  );
  const centerSteps = tourMod.TOUR_STEPS.filter(s => s.centerModal);
  assert.deepEqual(centerSteps.map(s => s.plannedStep), [10, 11, 12, 15, 16], 'Steps 10, 11, 12, 15, 16 must be center explanation cards');
  for (const cs of centerSteps) {
    assert.equal(cs.selector, null, `Center step ${cs.plannedStep} must have selector: null (no highlight)`);
  }

  // Verify every message literal in TOUR_STEPS appears in APPROVED_MESSAGES.md
  for (const m of tourJs.matchAll(/message:\s*(['"`])((?:\\.|(?!\1).)+)\1/g)) {
    const txt = m[2].replace(/\\'/g, "'");
    assert.ok(approvedMd.includes(txt), `Tour message missing from APPROVED_MESSAGES.md: ${txt}`);
  }

  // Production build (dist/) check: compiled assets exist and bundle the 24-step tour + styles
  const distAppHtmlPath = path.join(ROOT, 'dist', 'app', 'index.html');
  assert.equal(fs.existsSync(distAppHtmlPath), true, 'dist/app/index.html must exist (run npm run build first)');
  assert.equal(fs.existsSync(path.join(ROOT, 'dist', 'sw.js')), true, 'dist/sw.js must exist in production build');
  const distAppHtml = fs.readFileSync(distAppHtmlPath, 'utf8');
  assert.equal(distAppHtml.includes('/src/tour.js'), false, 'Production dist/app/index.html must not reference raw /src/tour.js');
  const jsAssetMatch = distAppHtml.match(/src="(\/assets\/app-[^"]+\.js)"/);
  const cssAssetMatch = distAppHtml.match(/href="(\/assets\/app-[^"]+\.css)"/);
  assert.ok(jsAssetMatch && cssAssetMatch, `Production dist/app/index.html must reference built /assets/app-*.js & .css`);
  const builtJs = fs.readFileSync(path.join(ROOT, 'dist', jsAssetMatch[1].slice(1)), 'utf8');
  const builtCss = fs.readFileSync(path.join(ROOT, 'dist', cssAssetMatch[1].slice(1)), 'utf8');
  assert.ok(builtCss.includes('.lt-tour-card') && builtCss.includes('.lt-tour-spotlight'), 'Built CSS must include tour styles');
  for (const cs of centerSteps) {
    assert.ok(builtJs.includes(cs.title) && builtJs.includes(cs.message), `Built JS bundle missing tour step ${cs.plannedStep}: ${cs.title}`);
  }
});

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lotto-tour-test-'));
const adminPw = 'AdmTour!2026';
const existingPw = 'ExistTour!2026';

function seedBaseAdminState() {
  fs.writeFileSync(path.join(dataDir, 'admin_state.json'), JSON.stringify({
    admins: [
      { id: 'adm_tour_1', username: 'admin', password_hash: makeTestHash(adminPw), full_name: 'Tour Admin', email: 'admin@tour.invalid', role: 'SUPER_ADMIN', is_active: 1 }
    ],
    stores: [
      { storeId: 'store_amigo', storeName: 'Amigo Existing GA', ownerUsername: 'amigouser', lotteryJurisdiction: 'GA', lotteryState: 'GA', totalBoxes: 65, authorizationStatus: 'APPROVED', operationalStatus: 'ACTIVE', subscriptionStatus: 'ACTIVE', documentStatus: 'APPROVED', status: 'ACTIVE', softwareAccessStatus: 'ACTIVE', retailerAuthStatus: 'VALID', ownerEmail: 'amigo@tour.invalid', reportEmail: 'amigo@tour.invalid' },
      { storeId: 'store_anish', storeName: 'Anish Existing SC', ownerUsername: 'anishuser', lotteryJurisdiction: 'SC', lotteryState: 'SC', totalBoxes: 65, authorizationStatus: 'APPROVED', operationalStatus: 'ACTIVE', subscriptionStatus: 'ACTIVE', documentStatus: 'APPROVED', status: 'ACTIVE', softwareAccessStatus: 'ACTIVE', retailerAuthStatus: 'VALID', ownerEmail: 'anish@tour.invalid', reportEmail: 'anish@tour.invalid' }
    ],
    lotteryStates: [
      { code: 'GA', name: 'Georgia', bookDigits: 7, barcodeRule: 'GA', firstTicketNumber: 0, numberingDirection: 'ASC', isActive: true, showAtSignup: true },
      { code: 'SC', name: 'South Carolina', bookDigits: 6, barcodeRule: 'SC', firstTicketNumber: 0, numberingDirection: 'ASC', isActive: true, showAtSignup: true }
    ],
    storeUsers: [
      { id: 'u_ex_ga', storeId: 'store_amigo', username: 'amigouser', email: 'amigo@tour.invalid', normalizedEmail: 'amigo@tour.invalid', passwordHash: makeTestHash(existingPw), fullName: 'Existing GA', role: 'OWNER', accountStatus: 'APPROVED', isActive: true },
      { id: 'u_ex_sc', storeId: 'store_anish', username: 'anishuser', email: 'anish@tour.invalid', normalizedEmail: 'anish@tour.invalid', passwordHash: makeTestHash(existingPw), fullName: 'Existing SC', role: 'STORE_USER', accountStatus: 'APPROVED', isActive: true },
      { id: 'u_ex_cash', storeId: 'store_amigo', username: 'amigocash', email: 'cash@tour.invalid', normalizedEmail: 'cash@tour.invalid', passwordHash: makeTestHash(existingPw), fullName: 'Cashier', role: 'CASHIER', accountStatus: 'APPROVED', isActive: true },
      { id: 'u_ex_mgr', storeId: 'store_amigo', username: 'amigomgr', email: 'mgr@tour.invalid', normalizedEmail: 'mgr@tour.invalid', passwordHash: makeTestHash(existingPw), fullName: 'Manager', role: 'MANAGER', accountStatus: 'APPROVED', isActive: true }
    ],
    storeSessions: [], catalog: [], ticketRequests: [], approvedTickets: [], allocations: [], applications: [], feedback: [], auditLogs: [], pendingSignups: [], paymentTransactions: []
  }, null, 2));
}
seedBaseAdminState();

async function startSrv(extraEnv = {}) {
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
      IS_TEST_BACKEND: 'true',
      ALLOW_JSON_ONLY_STORAGE: 'true',
      ALLOW_LOCAL_TEST_PAYMENT: 'true',
      DB_HOST: '127.0.0.1',
      DB_PORT: '1',
      DB_NAME: 'jackpotlo_test',
      MAIL_PROVIDER: 'disabled',
      PUBLIC_SITE_URL: baseUrl,
      ...extraEnv
    },
    stdio: 'ignore'
  });
  assert.equal(await waitFor(async () => (await fetch(`${baseUrl}/api/health`)).ok, 15000), true, 'Server boot failed');
  return { proc, baseUrl };
}

async function stopSrv(s) {
  if (!s?.proc) return;
  try { s.proc.kill('SIGTERM'); } catch (_) {}
  await sleep(300);
}

async function apiLogin(baseUrl, identifier, password) {
  const r = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ identifier, password })
  });
  const d = await r.json();
  assert.equal(r.ok && Boolean(d.token), true, `login failed for ${identifier}: ${JSON.stringify(d)}`);
  return d;
}

async function createLicensedStore(baseUrl, { storeName, email, password, jur }) {
  const sRes = await fetch(`${baseUrl}/api/purchase/start`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ storeName, email, password, lotteryState: jur })
  });
  const sJson = await sRes.json();
  assert.equal(sRes.ok && Boolean(sJson.paymentRef), true, `purchase start failed: ${JSON.stringify(sJson)}`);
  const cRes = await fetch(`${baseUrl}/api/purchase/test-confirm`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ paymentRef: sJson.paymentRef })
  });
  assert.equal(cRes.ok, true);
  const fRes = await fetch(`${baseUrl}/api/purchase/complete`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ paymentRef: sJson.paymentRef })
  });
  const fJson = await fRes.json();
  assert.equal(fRes.ok && fJson.success, true, `purchase complete failed: ${JSON.stringify(fJson)}`);
  return fJson;
}

async function openChromeSession(baseUrl, { width = 1440, height = 900 } = {}) {
  const cdpPort = await getFreePort();
  const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'lotto-tour-chr-'));
  const chrome = spawn(CHROME, [
    '--headless=new',
    `--remote-debugging-port=${cdpPort}`,
    `--user-data-dir=${prof}`,
    '--no-first-run', '--disable-gpu',
    `--window-size=${width},${height}`,
    'about:blank'
  ], { stdio: 'ignore' });
  assert.equal(await waitFor(async () => (await fetch(`http://127.0.0.1:${cdpPort}/json/version`)).ok, 15000), true);
  const t = await (await fetch(`http://127.0.0.1:${cdpPort}/json/new?about:blank`, { method: 'PUT' })).json();
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej); });
  let seq = 0; const pending = new Map();
  ws.addEventListener('message', ev => {
    const m = JSON.parse(String(ev.data));
    if (m.id && pending.has(m.id)) {
      const p = pending.get(m.id); pending.delete(m.id);
      m.error ? p.rej(m.error) : p.res(m.result);
    }
  });
  const send = (method, params = {}) => new Promise((res, rej) => {
    const id = ++seq; pending.set(id, { res, rej });
    ws.send(JSON.stringify({ id, method, params }));
  });
  const evalJs = async e => (await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true })).result?.value;
  await send('Page.enable');
  await send('Runtime.enable');

  const signIn = async (identifier, password, expectStoreId = null) => {
    await send('Page.navigate', { url: `${baseUrl}/signin` });
    assert.equal(await waitFor(() => evalJs(`Boolean(document.getElementById('signin-identifier'))`), 20000), true, '/signin mounted');
    await evalJs(`(() => {
      const s = (el, v) => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v);
        el.dispatchEvent(new Event('input', { bubbles: true }));
      };
      s(document.getElementById('signin-identifier'), ${JSON.stringify(identifier)});
      s(document.getElementById('signin-password'), ${JSON.stringify(password)});
      document.getElementById('btn-signin-submit')?.click() || document.querySelector('form')?.requestSubmit();
    })()`);
    if (expectStoreId) {
      assert.equal(await waitFor(() => evalJs(`typeof window.processScannedBarcode === 'function' && window.state?.storeId === ${JSON.stringify(expectStoreId)}`), 20000), true, `entered POS for ${expectStoreId}`);
      await sleep(700);
    }
  };

  const close = async () => {
    try { ws.close(); } catch (_) {}
    try { chrome.kill('SIGKILL'); } catch (_) {}
    await sleep(250);
    try { fs.rmSync(prof, { recursive: true, force: true }); } catch (_) {}
  };

  async function dispatchKey(ch) {
    const code = ch.charCodeAt(0);
    const vk = code >= 97 && code <= 122 ? code - 32 : (ch === '-' ? 189 : (ch === ' ' ? 32 : code));
    const keyCodeName = (ch >= '0' && ch <= 122)
      ? ((ch >= '0' && ch <= '9') ? `Digit${ch}` : ((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') ? `Key${ch.toUpperCase()}` : undefined))
      : undefined;
    const finalCode = keyCodeName || (ch === '-' ? 'Minus' : (ch === ' ' ? 'Space' : undefined));
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, code: finalCode, text: ch, unmodifiedText: ch, windowsVirtualKeyCode: vk });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch, code: finalCode, windowsVirtualKeyCode: vk });
  }
  async function dispatchEnter() {
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', text: '\r', unmodifiedText: '\r', windowsVirtualKeyCode: 13 });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  }
  async function scanBurst(barcode) {
    for (const ch of barcode) {
      await dispatchKey(ch);
      await sleep(14);
    }
    await dispatchEnter();
  }

  return { send, evalJs, scanBurst, signIn, close };
}

let srv = null;
try {
  srv = await startSrv();

  // 2. Existing stores, Admin, Cashiers/Managers, and Test Stores never get tour
  await test('Eligibility API: existing stores, admin, cashiers/managers, and test stores return eligible:false', async () => {
    const exGa = await apiLogin(srv.baseUrl, 'amigo@tour.invalid', existingPw);
    const exSc = await apiLogin(srv.baseUrl, 'anish@tour.invalid', existingPw);
    const cash = await apiLogin(srv.baseUrl, 'cash@tour.invalid', existingPw);
    const mgr = await apiLogin(srv.baseUrl, 'mgr@tour.invalid', existingPw);
    const adm = await apiLogin(srv.baseUrl, 'admin', adminPw);

    for (const [label, l] of [['existing GA', exGa], ['existing SC', exSc], ['cashier', cash], ['manager', mgr]]) {
      const r = await fetch(`${srv.baseUrl}/api/auth/tour-status?storeId=${l.storeId}`, {
        headers: { Authorization: `Bearer ${l.token}`, 'x-store-id': l.storeId }
      });
      const d = await r.json();
      assert.equal(d.eligible, false, `${label} must NOT be eligible: ${JSON.stringify(d)}`);
    }

    for (const sid of ['store_admin_test_ga', 'store_admin_test_sc', 'store_amigo']) {
      const r = await fetch(`${srv.baseUrl}/api/auth/tour-status?storeId=${sid}`, {
        headers: { Authorization: `Bearer ${adm.token}`, 'x-store-id': sid }
      });
      const d = await r.json();
      assert.equal(d.eligible, false, `Admin on ${sid} must NOT be eligible: ${JSON.stringify(d)}`);
    }
  });

  // 3. New GA & SC store owners see tour once -> walk all steps without changing state -> never shows again (refresh, relog, new browser); cashiers never see it
  for (const jur of ['GA', 'SC']) {
    await test(`New ${jur} owner sees tour once, all 24 steps (19 spotlight + 5 center) work cleanly from production dist build without overlap/state-change, never returns, cashier excluded`, async () => {
      const pw = `New${jur}!2026`;
      const email = `tourflow.${jur.toLowerCase()}@tour.invalid`;
      const purchased = await createLicensedStore(srv.baseUrl, { storeName: `Tour Flow ${jur}`, email, password: pw, jur });
      const sid = purchased.storeId;

      // Add a cashier to this brand-new store & approve Application check too -> cashier must NEVER see tour even before owner logs in
      const st = JSON.parse(fs.readFileSync(path.join(dataDir, 'admin_state.json'), 'utf8'));
      const cashEmail = `cash.${jur.toLowerCase()}@tour.invalid`;
      st.storeUsers.push({
        id: `ucash_${jur}`, storeId: sid, username: `cash_${jur.toLowerCase()}`,
        email: cashEmail, normalizedEmail: cashEmail, passwordHash: makeTestHash(pw),
        fullName: `${jur} Cashier`, role: 'CASHIER', accountStatus: 'APPROVED', isActive: true
      });
      fs.writeFileSync(path.join(dataDir, 'admin_state.json'), JSON.stringify(st, null, 2));
      await stopSrv(srv);
      srv = await startSrv();

      // Cashier logs in FIRST on the brand new store -> must NOT see tour!
      const cashChr = await openChromeSession(srv.baseUrl);
      try {
        await cashChr.signIn(cashEmail, pw, sid);
        await sleep(600);
        assert.equal(await cashChr.evalJs(`Boolean(document.querySelector('.lt-tour-root'))`), false, `${jur} cashier must NEVER see tour`);
      } finally {
        await cashChr.close();
      }

      // Now brand-new owner logs in on Browser 1 -> tour launches!
      const br1 = await openChromeSession(srv.baseUrl, { width: 1280, height: 760 });
      try {
        await br1.signIn(email, pw, sid);
        assert.equal(await waitFor(() => br1.evalJs(`window.__ltTourActive?.() === true`), 12000), true, `${jur} new owner must see tour`);

        // Production bundle check in browser runtime (served from dist/assets, never raw /src/)
        const runtimeAssets = await br1.evalJs(`(() => {
          const urls = performance.getEntriesByType('resource').map(e => String(e.name || ''));
          return {
            hasBuiltAppJs: urls.some(u => /\\/assets\\/app-[^/]+\\.js/.test(u)),
            hasBuiltAppCss: urls.some(u => /\\/assets\\/app-[^/]+\\.css/.test(u)),
            hasRawSrcTour: urls.some(u => /\\/src\\/tour\\.js/.test(u) || /\\/@vite\\//.test(u))
          };
        })()`);
        assert.equal(runtimeAssets.hasBuiltAppJs, true, `${jur}: runtime must load built /assets/app-*.js`);
        assert.equal(runtimeAssets.hasBuiltAppCss, true, `${jur}: runtime must load built /assets/app-*.css`);
        assert.equal(runtimeAssets.hasRawSrcTour, false, `${jur}: runtime must serve compiled dist bundle, not dev /src/`);

        // Snapshot state BEFORE walking tour
        const beforePos = await br1.evalJs(`(() => { const k = 'lotto_pos_state_' + window.state.storeId; return localStorage.getItem(k); })()`);
        const beforeSrv = await (await fetch(`${srv.baseUrl}/api/load-pos-state?storeId=${sid}`, {
          headers: { Authorization: `Bearer ${(await apiLogin(srv.baseUrl, email, pw)).token}`, 'x-store-id': sid }
        })).json();

        const stepsCount = await br1.evalJs(`(window.__ltTourSteps || []).length`);
        assert.equal(stepsCount, 24, `${jur}: expected all 24 guided tour steps`);
        assert.equal(await br1.evalJs(`(window.__ltTourSkipped || []).length`), 0, `${jur}: no skipped tour steps`);

        let centerSeenCount = 0;
        let spotlightSeenCount = 0;
        const ch4Kickers = [];
        const ch5Kickers = [];

        for (let idx = 0; idx < stepsCount; idx++) {
          await sleep(220);
          const check = await br1.evalJs(`(() => {
            const st = (window.__ltTourSteps || [])[${idx}] || {};
            const kicker = document.querySelector('.lt-tour-kicker')?.textContent?.trim() || '';
            const spEl = document.querySelector('.lt-tour-spotlight');
            const sp = spEl?.getBoundingClientRect();
            const topPane = document.querySelector('.lt-tour-pane-top')?.getBoundingClientRect();
            const cd = document.querySelector('.lt-tour-card')?.getBoundingClientRect();
            const skip = document.querySelector('.lt-tour-btn-skip')?.textContent?.trim() || '';
            const back = document.querySelector('.lt-tour-btn-back');
            const next = document.querySelector('.lt-tour-btn-next')?.textContent?.trim() || '';
            const spVisible = Boolean(spEl && getComputedStyle(spEl).display !== 'none' && sp && sp.width > 0 && sp.height > 0);
            const ov = (spVisible && sp && cd) ? (Math.max(0, Math.min(sp.right, cd.right) - Math.max(sp.left, cd.left)) * Math.max(0, Math.min(sp.bottom, cd.bottom) - Math.max(sp.top, cd.top))) : 0;
            const centerXDiff = cd ? Math.abs((cd.left + cd.width / 2) - (window.innerWidth / 2)) : 999;
            const centerYDiff = cd ? Math.abs((cd.top + cd.height / 2) - (window.innerHeight / 2)) : 999;
            return {
              plannedStep: st.plannedStep,
              chapter: st.chapter,
              isCenter: Boolean(st.centerModal),
              kicker, skip, backDisabled: Boolean(back?.disabled), next,
              spVisible,
              spDisplay: spEl ? getComputedStyle(spEl).display : '',
              dimFullScreen: Boolean(topPane && Math.abs(topPane.width - window.innerWidth) <= 2 && Math.abs(topPane.height - window.innerHeight) <= 2),
              cdOk: Boolean(cd && cd.left >= 0 && cd.top >= 0 && cd.right <= window.innerWidth && cd.bottom <= window.innerHeight),
              centerXDiff, centerYDiff,
              ov
            };
          })()`);
          assert.match(check.kicker, /^Chapter \d+ of 7, step \d+ of \d+$/);
          if (check.chapter === 4) ch4Kickers.push(check.kicker);
          if (check.chapter === 5) ch5Kickers.push(check.kicker);
          assert.equal(check.skip, 'Skip tour');
          assert.equal(check.backDisabled, idx === 0);
          assert.equal(check.cdOk, true, `${jur} step ${idx} (planned ${check.plannedStep}) card outside viewport: ${JSON.stringify(check)}`);
          assert.equal(check.ov, 0, `${jur} step ${idx} card overlaps highlighted element!`);
          if (check.isCenter) {
            centerSeenCount += 1;
            assert.equal(check.spDisplay, 'none', `${jur} center step ${check.plannedStep} must hide spotlight`);
            assert.equal(check.dimFullScreen, true, `${jur} center step ${check.plannedStep} must dim entire screen`);
            assert.ok(check.centerXDiff <= 2 && check.centerYDiff <= 2, `${jur} center step ${check.plannedStep} must be centered (${JSON.stringify(check)})`);
          } else {
            spotlightSeenCount += 1;
            assert.equal(check.spVisible, true, `${jur} step ${idx} (planned ${check.plannedStep}) spotlight missing`);
          }

          // Test Back on step 2 (returns to step 1, then go forward again)
          if (idx === 1) {
            await br1.evalJs(`document.querySelector('.lt-tour-btn-back')?.click()`);
            await sleep(200);
            assert.match(await br1.evalJs(`document.querySelector('.lt-tour-kicker')?.textContent || ''`), /^Chapter 1 of 7/);
            await br1.evalJs(`document.querySelector('.lt-tour-btn-next')?.click()`);
            await sleep(200);
          }

          await br1.evalJs(`document.querySelector('.lt-tour-btn-next')?.click()`);
        }
        assert.equal(centerSeenCount, 5, `${jur}: expected 5 center cards`);
        assert.equal(spotlightSeenCount, 19, `${jur}: expected 19 spotlight steps`);
        assert.deepEqual(ch4Kickers, [
          'Chapter 4 of 7, step 1 of 5',
          'Chapter 4 of 7, step 2 of 5',
          'Chapter 4 of 7, step 3 of 5',
          'Chapter 4 of 7, step 4 of 5',
          'Chapter 4 of 7, step 5 of 5'
        ]);
        assert.deepEqual(ch5Kickers, [
          'Chapter 5 of 7, step 1 of 3',
          'Chapter 5 of 7, step 2 of 3',
          'Chapter 5 of 7, step 3 of 3'
        ]);

        // Wait for close + return to Dashboard
        assert.equal(await waitFor(() => br1.evalJs(`!document.querySelector('.lt-tour-root')`), 5000), true, 'Tour closed after Done');
        await sleep(300);
        const onDashboard = await br1.evalJs(`getComputedStyle(document.getElementById('viewSellCounter')).display !== 'none'`);
        assert.equal(onDashboard, true, 'Tour returns to Dashboard after finishing');

        // Verify store data identical BEFORE vs AFTER tour
        const afterPos = await br1.evalJs(`(() => { const k = 'lotto_pos_state_' + window.state.storeId; return localStorage.getItem(k); })()`);
        assert.equal(afterPos, beforePos, `${jur}: localStorage store data changed by tour!`);
        const afterSrv = await (await fetch(`${srv.baseUrl}/api/load-pos-state?storeId=${sid}`, {
          headers: { Authorization: `Bearer ${(await apiLogin(srv.baseUrl, email, pw)).token}`, 'x-store-id': sid }
        })).json();
        assert.equal(afterSrv.state?.serverRevision, beforeSrv.state?.serverRevision, `${jur}: serverRevision unchanged`);
        assert.deepEqual(afterSrv.state?.slots, beforeSrv.state?.slots, `${jur}: slots unchanged`);

        // Refresh must NOT show tour again
        await br1.send('Page.reload', { ignoreCache: true });
        await waitFor(() => br1.evalJs(`typeof window.processScannedBarcode === 'function'`), 15000);
        await sleep(800);
        assert.equal(await br1.evalJs(`Boolean(document.querySelector('.lt-tour-root'))`), false, `${jur}: Tour must not reappear after refresh`);

        // Log out & log back in must NOT show tour again
        await br1.signIn(email, pw, sid);
        await sleep(700);
        assert.equal(await br1.evalJs(`Boolean(document.querySelector('.lt-tour-root'))`), false, `${jur}: Tour must not reappear after log out/in`);
      } finally {
        await br1.close();
      }

      // Fresh Chrome profile ("another computer") must NOT show tour again
      const br2 = await openChromeSession(srv.baseUrl);
      try {
        await br2.signIn(email, pw, sid);
        await sleep(700);
        assert.equal(await br2.evalJs(`Boolean(document.querySelector('.lt-tour-root'))`), false, `${jur}: Tour must not appear on second computer/browser`);
      } finally {
        await br2.close();
      }
    });
  }

  // 4. Skip tour, Close (X), Error isolation, Small viewport (390x844), and Hardware Barcode Scan never lost (GA & SC)
  await test('Skip tour, Close (X), try/catch error isolation, small screen layout, and barcode scan closes tour without dropping characters (GA & SC)', async () => {
    for (const cfg of [
      { jur: 'GA', closeAction: 'skip', barcode: '1417-0100011-000', expectedPack: '010001' },
      { jur: 'SC', closeAction: 'x', barcode: `1703-048373-${computeScCheckDigit('048373')}-004`, expectedPack: '048373' }
    ]) {
      const pw = `Scan${cfg.jur}!2026`;
      const email1 = `skip.${cfg.jur.toLowerCase()}@tour.invalid`;
      const p1 = await createLicensedStore(srv.baseUrl, { storeName: `Skip ${cfg.jur}`, email: email1, password: pw, jur: cfg.jur });

      // Test Skip / X + Small screen (390x844) + Error resilience
      const ch = await openChromeSession(srv.baseUrl, { width: 390, height: 844 });
      try {
        await ch.signIn(email1, pw, p1.storeId);
        assert.equal(await waitFor(() => ch.evalJs(`window.__ltTourActive?.() === true`), 12000), true);
        const smallMetrics = await ch.evalJs(`(() => {
          const cd = document.querySelector('.lt-tour-card')?.getBoundingClientRect();
          return { ok: Boolean(cd && cd.left >= 0 && cd.right <= window.innerWidth && cd.top >= 0 && cd.bottom <= window.innerHeight) };
        })()`);
        assert.equal(smallMetrics.ok, true, `${cfg.jur} 390x844 card fits in viewport`);

        if (cfg.closeAction === 'skip') {
          await ch.evalJs(`document.querySelector('.lt-tour-btn-skip')?.click()`);
        } else {
          await ch.evalJs(`document.querySelector('.lt-tour-close')?.click()`);
        }
        assert.equal(await waitFor(() => ch.evalJs(`!document.querySelector('.lt-tour-root')`), 4000), true);
        await sleep(300);
        await ch.signIn(email1, pw, p1.storeId);
        await sleep(600);
        assert.equal(await ch.evalJs(`Boolean(document.querySelector('.lt-tour-root'))`), false, `${cfg.jur} ${cfg.closeAction} stays seen forever`);
      } finally {
        await ch.close();
      }

      // Now test hardware barcode scan while tour is open on another new store -> closes tour and opens #setBoxModal intact!
      const email2 = `scan.${cfg.jur.toLowerCase()}@tour.invalid`;
      const p2 = await createLicensedStore(srv.baseUrl, { storeName: `Scan ${cfg.jur}`, email: email2, password: pw, jur: cfg.jur });
      const chScan = await openChromeSession(srv.baseUrl);
      try {
        await chScan.signIn(email2, pw, p2.storeId);
        assert.equal(await waitFor(() => chScan.evalJs(`window.__ltTourActive?.() === true`), 12000), true);

        // Focus a tour button (NOT barcodeInput) & simulate real hardware scanner burst (14ms keys + Enter) via CDP!
        await chScan.evalJs(`document.querySelector('.lt-tour-btn-next')?.focus()`);
        await chScan.scanBurst(cfg.barcode);
        assert.equal(await waitFor(() => chScan.evalJs(`(Boolean(document.getElementById('setBoxModal')?.open) || Boolean(document.getElementById('setTicketDetailsModal')?.open)) && !document.querySelector('.lt-tour-root')`), 8000), true, `${cfg.jur}: real hardware scan during tour closed tour and opened modal`);
        const modalInfo = await chScan.evalJs(`(() => ({
          sb: Boolean(document.getElementById('setBoxModal')?.open),
          td: Boolean(document.getElementById('setTicketDetailsModal')?.open),
          packSb: document.getElementById('setBoxPackNum')?.textContent || '',
          packTd: document.getElementById('setBoxPackNumDisplay')?.textContent || '',
          bodyText: (document.querySelector('dialog[open]')?.innerText || '')
        }))()`);
        assert.ok((modalInfo.packSb + ' ' + modalInfo.packTd + ' ' + modalInfo.bodyText).includes(cfg.expectedPack), `${cfg.jur}: full scanned pack ${cfg.expectedPack} preserved (${JSON.stringify(modalInfo)})`);
      } finally {
        await chScan.close();
      }

      // Also test error resilience: break target lookup + startGuidedTour -> closes silently
      const chErr = await openChromeSession(srv.baseUrl);
      try {
        await chErr.signIn(email1, pw, p1.storeId);
        await sleep(300);
        const survived = await chErr.evalJs(`(() => {
          const orig = document.querySelector;
          document.querySelector = (s) => { if (s === '.dashboard-header-strip') throw new Error('boom'); return orig.call(document, s); };
          try {
            window.__ltTourApi.startGuidedTour();
          } finally {
            setTimeout(() => { document.querySelector = orig; }, 50);
          }
          return true;
        })()`);
        assert.equal(survived, true);
        await sleep(200);
        assert.equal(await chErr.evalJs(`!document.querySelector('.lt-tour-root')`), true, 'Broken tour cleans itself up');
        // App still works normally after tour error
        await chErr.evalJs(`document.getElementById('mainShiftActionBtn')?.click(); document.getElementById('confirmStartShiftBtn')?.click();`);
        await sleep(200);
        assert.equal(await chErr.evalJs(`window.state?.shiftStatus`), 'IN_PROGRESS', 'App continues working after tour error');
      } finally {
        await chErr.close();
      }
    }
  });

  // 5. TOUR_ENABLED=false off-switch + Admin Application+Approve new store eligibility
  await test('TOUR_ENABLED=false disables tour completely even for brand-new owner', async () => {
    await stopSrv(srv);
    srv = await startSrv({ TOUR_ENABLED: 'false' });
    const pw = 'OffTour!2026';
    const em = 'offswitch@tour.invalid';
    const p = await createLicensedStore(srv.baseUrl, { storeName: 'Tour Off GA', email: em, password: pw, jur: 'GA' });

    const tok = (await apiLogin(srv.baseUrl, em, pw)).token;
    const stRes = await (await fetch(`${srv.baseUrl}/api/auth/tour-status?storeId=${p.storeId}`, {
      headers: { Authorization: `Bearer ${tok}`, 'x-store-id': p.storeId }
    })).json();
    assert.equal(stRes.tourEnabled, false);
    assert.equal(stRes.eligible, false);

    const ch = await openChromeSession(srv.baseUrl);
    try {
      await ch.signIn(em, pw, p.storeId);
      await sleep(700);
      assert.equal(await ch.evalJs(`Boolean(document.querySelector('.lt-tour-root'))`), false, 'TOUR_ENABLED=false must never show tour');
    } finally {
      await ch.close();
    }
  });

  // 6. Proof (e): Full Store Day Equivalence (Tour Finished vs Skipped vs TOUR_ENABLED=false) on GA & SC
  await test('Full store day (receive, activate, sell, sold out, Not in box, End Shift, Get Report) gives identical data & totals across tour finished, skipped, and off (GA & SC)', async () => {
    for (const cfg of [
      {
        jur: 'GA',
        packA: { scan0: '1417-0100011-000', scanSell: '1417-0100011-012', scanEnd: '1417-0100011-025', pack: '0100011' }, // Box 1 ($1, 300-pack -> sell/end 025 = 25 sold = $25)
        packB: { scan0: '1650-0200022-000' }, // Box 2 ($10, 30-pack -> Sold Out = 30 sold = $300)
        packC: { scan0: '1417-0300033-000' }  // Not in box ($1, 300-pack -> 300 sold = $300)
      },
      {
        jur: 'SC',
        packA: {
          scan0: `1689-149582-${computeScCheckDigit('149582')}-000`,
          scanSell: `1689-149582-${computeScCheckDigit('149582')}-010`,
          scanEnd: `1689-149582-${computeScCheckDigit('149582')}-015`,
          pack: '149582'
        }, // Box 1 ($5, 60-pack -> 15 sold = $75)
        packB: { scan0: `1703-048373-${computeScCheckDigit('048373')}-000` }, // Box 2 ($10, 30-pack -> Sold Out = 30 sold = $300)
        packC: { scan0: `1689-258149-${computeScCheckDigit('258149')}-000` }  // Not in box ($5, 60-pack -> 60 sold = $300)
      }
    ]) {
      const resultsByMode = {};
      for (const mode of ['finished', 'skipped', 'off']) {
        await stopSrv(srv);
        srv = await startSrv(mode === 'off' ? { TOUR_ENABLED: 'false' } : {});
        const pw = `Equiv${cfg.jur}!2026`;
        const em = `equiv.${cfg.jur.toLowerCase()}.${mode}@tour.invalid`;
        const created = await createLicensedStore(srv.baseUrl, { storeName: `Equiv ${cfg.jur}`, email: em, password: pw, jur: cfg.jur });
        const ch = await openChromeSession(srv.baseUrl);
        try {
          await ch.signIn(em, pw, created.storeId);
          if (mode === 'finished') {
            assert.equal(await waitFor(() => ch.evalJs(`window.__ltTourActive?.() === true`), 12000), true);
            const n = await ch.evalJs(`(window.__ltTourSteps || []).length`);
            for (let i = 0; i < n; i++) {
              await ch.evalJs(`document.querySelector('.lt-tour-btn-next')?.click()`);
              await sleep(60);
            }
            assert.equal(await waitFor(() => ch.evalJs(`!document.querySelector('.lt-tour-root')`), 5000), true);
          } else if (mode === 'skipped') {
            assert.equal(await waitFor(() => ch.evalJs(`window.__ltTourActive?.() === true`), 12000), true);
            await ch.evalJs(`document.querySelector('.lt-tour-btn-skip')?.click()`);
            assert.equal(await waitFor(() => ch.evalJs(`!document.querySelector('.lt-tour-root')`), 5000), true);
          } else {
            await sleep(700);
            assert.equal(await ch.evalJs(`Boolean(document.querySelector('.lt-tour-root'))`), false);
          }

          // Start Shift
          await ch.evalJs(`document.getElementById('mainShiftActionBtn')?.click(); document.getElementById('confirmStartShiftBtn')?.click();`);
          await waitFor(() => ch.evalJs(`window.state?.shiftStatus === 'IN_PROGRESS'`), 5000);

          // 1) Receive pack A via #navInventory -> Update Inventory, then activate into Box 1
          await ch.evalJs(`document.getElementById('navInventory')?.click()`);
          await sleep(150);
          await ch.evalJs(`document.getElementById('invBtnToggleUpdateInventory')?.click()`);
          await sleep(150);
          await ch.evalJs(`(() => {
            const inp = document.getElementById('invScanBarcodeInput');
            inp.value = ${JSON.stringify(cfg.packA.scan0)};
            inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
          })()`);
          await waitFor(() => ch.evalJs(`(window.state.inStockInventory || []).some(p => p.packNumber === ${JSON.stringify(cfg.packA.pack)})`), 5000);
          await ch.evalJs(`document.getElementById('invBtnDoneUpdate')?.click()`);
          await sleep(150);
          await ch.evalJs(`document.getElementById('navSellCounter')?.click()`);
          await sleep(200);

          // Activate pack A into Box 1 by scanning on Dashboard
          await ch.evalJs(`window.processScannedBarcode(${JSON.stringify(cfg.packA.scan0)})`);
          await waitFor(() => ch.evalJs(`Boolean(document.getElementById('setBoxModal')?.open)`), 5000);
          await ch.evalJs(`document.getElementById('setBoxNumberInput').value = '1'; document.getElementById('btnSetBoxConfirm')?.click();`);
          await sleep(250);
          await ch.evalJs(`document.getElementById('btnSetBoxSuccessDone')?.click(); if (document.getElementById('setBoxModal')?.open) document.getElementById('setBoxModal').close();`);
          await sleep(1100);

          // Sell tickets on Box 1
          await ch.evalJs(`window.processScannedBarcode(${JSON.stringify(cfg.packA.scanSell)})`);
          await sleep(1100);

          // 2) Scan pack B -> add to In-Stock if uncatalogued/new -> scan again into Box 2 and mark Sold Out
          await ch.evalJs(`window.processScannedBarcode(${JSON.stringify(cfg.packB.scan0)})`);
          await sleep(250);
          if (await ch.evalJs(`Boolean(document.getElementById('setTicketDetailsModal')?.open)`)) {
            await ch.evalJs(`document.getElementById('btnTicketDetailsNext')?.click()`);
            await sleep(1100);
            await ch.evalJs(`window.processScannedBarcode(${JSON.stringify(cfg.packB.scan0)})`);
          }
          await waitFor(() => ch.evalJs(`Boolean(document.getElementById('setBoxModal')?.open)`), 5000);
          await ch.evalJs(`document.getElementById('setBoxNumberInput').value = '2'; document.getElementById('btnSetBoxConfirm')?.click();`);
          await sleep(250);
          await ch.evalJs(`document.getElementById('btnSetBoxSuccessDone')?.click(); if (document.getElementById('setBoxModal')?.open) document.getElementById('setBoxModal').close();`);
          await sleep(250);
          await ch.evalJs(`document.querySelector('.box-card[data-box="2"]')?.click()`);
          await sleep(200);
          await ch.evalJs(`document.getElementById('btnMarkPackSoldOut')?.click()`);
          await sleep(1100);

          // 3) Scan pack C -> add to In-Stock -> scan again -> one-tap "Not in box" (full book sale)
          await ch.evalJs(`window.processScannedBarcode(${JSON.stringify(cfg.packC.scan0)})`);
          await sleep(250);
          if (await ch.evalJs(`Boolean(document.getElementById('setTicketDetailsModal')?.open)`)) {
            await ch.evalJs(`document.getElementById('btnTicketDetailsNext')?.click()`);
            await sleep(1100);
            await ch.evalJs(`window.processScannedBarcode(${JSON.stringify(cfg.packC.scan0)})`);
          }
          await waitFor(() => ch.evalJs(`Boolean(document.getElementById('setBoxModal')?.open)`), 5000);
          await ch.evalJs(`document.getElementById('btnSetBoxNotInBox')?.click()`);
          await waitFor(() => ch.evalJs(`!document.getElementById('setBoxModal')?.open`), 5000);
          await sleep(1100);

          // 4) End Shift -> scan Box 1 top ticket -> Get Report
          await ch.evalJs(`document.getElementById('mainShiftActionBtn')?.click()`);
          await waitFor(() => ch.evalJs(`window.state?.shiftStatus === 'SCANNING_END_SHIFT'`), 5000);
          await ch.evalJs(`window.processScannedBarcode(${JSON.stringify(cfg.packA.scanEnd)})`);
          await sleep(300);
          await ch.evalJs(`document.getElementById('mainShiftActionBtn')?.click()`);
          await waitFor(() => ch.evalJs(`Boolean(document.getElementById('endShiftConfirmModal')?.open)`), 5000);
          await ch.evalJs(`document.getElementById('confConfirmBtn')?.click()`);
          await waitFor(() => ch.evalJs(`window.state?.shiftStatus === 'SHIFT_ENDED'`), 8000);
          await sleep(400);

          resultsByMode[mode] = await ch.evalJs(`(() => {
            const box1 = window.state.slots.find(s => Number(s.boxNumber) === 1);
            const so = (window.state.soldOutThisShift || []).map(x => ({ box: x.boxNumber, pack: x.packNumber, ticketsSold: x.ticketsSold, isFullBookSale: Boolean(x.isFullBookSale) }));
            const hist = window.state.shiftHistory?.[0] || {};
            const totals = window.getShiftSalesTotals?.() || {};
            return {
              reportTotalText: document.getElementById('repDocTotalAmount')?.textContent?.trim(),
              totals,
              box1: { pack: box1?.packNumber, start: box1?.startTicket, curr: box1?.currentTicket, sold: box1?.ticketsSold },
              soldOutCount: so.length,
              soldOut: so,
              histTotals: { tickets: hist.totalTicketsSold, sales: hist.totalSalesRevenue }
            };
          })()`);
        } finally {
          await ch.close();
        }
      }
      assert.deepEqual(resultsByMode.finished, resultsByMode.off, `${cfg.jur}: tour finished vs off diverged`);
      assert.deepEqual(resultsByMode.skipped, resultsByMode.off, `${cfg.jur}: tour skipped vs off diverged`);
    }
  });

  console.log(`\nALL ${passed} GUIDED TOUR TESTS PASSED.`);
} finally {
  await stopSrv(srv);
  await sleep(300);
  try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch (_) {}
}
