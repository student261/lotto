// Self-contained guided tour (8 steps). New store owners see it once by itself; the Tour button in the side menu starts it any time.
// The demo is drawn in its own script-free frame on top of the screen: it never reads into, writes to or saves the store's data.
// Wrapped in try/catch so any unexpected error shuts down cleanly without affecting POS operation.
import './tour.css';
import { getStoreJurisdiction } from './data.js';

export const TOUR_SKIPPED_PLANNED_STEPS = [];

export const TOUR_STEPS = [
  {
    id: 'step1-dispenser-boxes',
    plannedStep: 1,
    demo: 'shift',
    selectors: ['#dispenserRackContainer'],
    compactSelector: '.box-card',
    title: 'Dispenser boxes',
    message: 'Each box here is one slot in your ticket dispenser. The big number is the box number. The blue number shows the tickets sold this shift.'
  },
  {
    id: 'step2-update-inventory',
    plannedStep: 2,
    demo: 'shift',
    selectors: ['#btnUpdateInventoryCard'],
    title: 'Update Inventory',
    message: 'Scan a new book here when it arrives at the store. It stays in your inventory until you put it in a box.'
  },
  {
    id: 'step3-load-a-new-pack',
    plannedStep: 3,
    demo: 'shift',
    selectors: ['#cardLoadNewPack'],
    title: 'Load a new pack',
    message: 'To start selling a book, scan any ticket from it or tap here, then choose its box.'
  },
  {
    id: 'step4-message-box',
    plannedStep: 4,
    demo: 'shift',
    selectors: ['#lastScanReadoutContainer'],
    title: 'Message box',
    message: 'Every scan shows its result here. If something is wrong, read this message. It stays until the next scan.'
  },
  {
    id: 'step5-end-shift',
    plannedStep: 5,
    demo: 'shift',
    selectors: ['#mainShiftActionBtn'],
    title: 'End Shift',
    message: 'At the end of the shift, press End Shift. Then scan the top ticket of every box.'
  },
  {
    id: 'step6-box-list',
    plannedStep: 6,
    demo: 'endshift',
    selectors: ['#cardAllBoxesMap'],
    title: 'Box list',
    message: 'Green boxes are scanned. Orange boxes are still left. The app also tells you the next box to scan.'
  },
  {
    id: 'step7-get-report',
    plannedStep: 7,
    demo: 'report',
    selectors: ['#mainShiftActionBtn', '.lt-tour-report'],
    title: 'Get Report',
    message: 'When every box is scanned, press Get Report. You see the sales, cashes and drop for the shift.'
  },
  {
    id: 'step8-reports',
    plannedStep: 8,
    demo: 'report',
    menu: true,
    selectors: ['#navHistory'],
    title: 'Reports',
    message: 'All your past shift and day reports are here. They are also sent to your email.'
  }
];

// Demo content only: shown inside the tour's own frame, never saved, sent or counted.
const DEMO_BOX_TOTAL = 30;
const DEMO_SOLD = [12, 8, 15, 6, 4, 2];
const DEMO_GAMES = {
  GA: [['5X MONEY', 1], ['HIT 100', 2], ['CROSS WORD', 3], ['LUCKY 7S', 5], ['50X MONEY', 10], ['100X MONEY', 20]],
  SC: [['Hit $50', 1], ['Tic Tac Doubler', 2], ['Treasure Hunt', 3], ['Hit $250', 5], ['Cash Money', 10], ['Magnificent Jumbo Bucks', 20]],
  OH: [['Hot 7s', 1], ['Win It All', 2], ['Pink Diamond', 2], ['Fun 5s', 5], ['Lucky No. 7', 10], ["Ohio Millionaire's Club", 20]]
};
const DEMO_MONEY = { online: 120, onlineCashes: 35, cashes: 60 };

let activeState = null;

function readSessionSafe() {
  try {
    const raw = (typeof sessionStorage !== 'undefined' && sessionStorage.getItem('lotto_session_user'))
      || (typeof localStorage !== 'undefined' && localStorage.getItem('lotto_session_user'));
    return raw ? JSON.parse(raw) : null;
  } catch (_) {
    return null;
  }
}

function readStoreTokenSafe() {
  try {
    const sess = readSessionSafe();
    if (sess && (sess.isAdmin || String(sess.role || '').toUpperCase() === 'SUPER_ADMIN')) return '';
    const t = (typeof sessionStorage !== 'undefined' && sessionStorage.getItem('lotto_store_token'))
      || (typeof localStorage !== 'undefined' && localStorage.getItem('lotto_store_token'))
      || sess?.storeToken
      || '';
    return String(t || '').trim();
  } catch (_) {
    return '';
  }
}

function isClientCandidateForTour(sess) {
  try {
    if (!sess) return false;
    if (sess.isAdmin) return false;
    const role = String(sess.role || '').trim().toUpperCase();
    if (role === 'SUPER_ADMIN' || role === 'ADMIN') return false;
    if (['CASHIER', 'MANAGER', 'SHIFT_MANAGER', 'AUDITOR', 'CLERK', 'STAFF'].includes(role)) return false;
    const sid = String(sess.storeId || window.state?.storeId || '').trim();
    if (!sid || sid === 'store_admin' || sid === 'store_admin_test_ga' || sid === 'store_admin_test_sc' || sid === 'store_admin_test_oh') return false;
    const isOwner = Boolean(sess.isStoreOwner) || role === 'OWNER' || role === 'STORE_OWNER';
    return isOwner;
  } catch (_) {
    return false;
  }
}

function isPosShellVisibleNow() {
  try {
    const sell = document.getElementById('viewSellCounter');
    const sign = document.getElementById('viewSignIn');
    const adm = document.getElementById('viewAdminDashboard');
    if (sign && getComputedStyle(sign).display !== 'none') return false;
    if (adm && getComputedStyle(adm).display !== 'none') return false;
    if (!sell) return false;
    return Boolean(window.state?.storeId);
  } catch (_) {
    return false;
  }
}

function markTourSeenOnServer(keepalive = true) {
  try {
    if (typeof window !== 'undefined') window.__ltTourSeenSubmitted = true;
    const token = readStoreTokenSafe();
    const sess = readSessionSafe();
    const sid = String(window.state?.storeId || sess?.storeId || '').trim();
    if (!token || !sid) return Promise.resolve(false);
    return fetch('/api/auth/tour-seen', {
      method: 'POST',
      keepalive: Boolean(keepalive),
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        'x-store-id': sid
      },
      body: JSON.stringify({ storeId: sid })
    }).then(() => true).catch(() => false);
  } catch (_) {
    return Promise.resolve(false);
  }
}

function getDemoBoxes() {
  let jur = '';
  try { jur = String(getStoreJurisdiction(window.state?.storeId || readSessionSafe()?.storeId || null) || ''); } catch (_) { }
  // Unknown state: prices only, no game names (never another state's games)
  const games = DEMO_GAMES[jur] || [1, 2, 3, 5, 10, 20].map(price => ['', price]);
  return games.map(([name, price], i) => ({ box: i + 1, name, price, sold: DEMO_SOLD[i] }));
}

const BTN_FLAG_ICON = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"></path><line x1="4" y1="22" x2="4" y2="15"></line></svg>';
const BTN_REPORT_ICON = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline><line x1="16" y1="13" x2="8" y2="13"></line><line x1="16" y1="17" x2="8" y2="17"></line></svg>';
const DEMO_TAG = '<span class="lt-tour-demo-tag">Demo</span>';

// Fills the copied Dashboard inside the tour's frame with demo content for 'shift', 'endshift' or 'report'
function applyDemo(step) {
  const doc = activeState?.demoDoc;
  const view = doc?.getElementById('viewSellCounter');
  if (!view) return;
  const q = (sel) => view.querySelector(sel);
  const set = (sel, html) => { const el = q(sel); if (el) el.innerHTML = html; };
  const show = (sel, on, display = '') => { const el = q(sel); if (el) el.style.display = on ? display : 'none'; };
  const sidebar = doc.querySelector('.pos-sidebar');
  sidebar?.classList.toggle('mobile-open', Boolean(step.menu) && window.innerWidth <= 768);
  sidebar?.classList.toggle('collapsed', activeState.menuCollapsed && !step.menu);

  if (activeState.demoPhase === step.demo) return;
  activeState.demoPhase = step.demo;

  const boxes = getDemoBoxes();
  const n = boxes.length;
  const scanning = step.demo !== 'shift';
  const done = step.demo === 'report' ? n : (step.demo === 'endshift' ? n - 2 : 0);
  const left = n - done;

  // Dashboard parts as they look in a normal shift
  view.className = 'sell-counter-view';
  view.style.cssText = 'position:relative;';
  ['#posRetailerAuthBanner', '#adminReadOnlyBanner', '#inventoryUpdatingBanner', '#inventoryScanWorkspace', '#shiftClosedReportSection', '#endShiftScanningToast']
    .forEach(sel => show(sel, false));
  show('.dashboard-kpi-bar', true);
  show('#dispenserRackContainer', true, 'block');
  show('#cardAllBoxesMap', true, 'block');
  show('.dashboard-scanner-input-wrap', true);
  show('#undoActionBtn', true);
  set('.dashboard-heading', `Dashboard ${DEMO_TAG}`);
  q('#shiftStatusPill')?.classList.remove('shift-closed');
  set('#shiftPillTitle', 'Shift #1 in progress');
  set('#shiftPillTime', 'started 7:00 AM');
  ['#metricThisMonth', '#metricThisWeek', '#metricToday'].forEach(sel => set(sel, String(n)));
  set('#metricInactive', '0');
  const input = q('#barcodeInput');
  if (input) {
    input.removeAttribute('value');
    input.placeholder = scanning ? 'Scan the top ticket in each box...' : 'Scan a ticket';
  }

  const btn = q('#mainShiftActionBtn');
  if (btn) {
    btn.className = scanning ? 'btn-ctrl-end-shift btn-ctrl-get-report' : 'btn-ctrl-end-shift';
    btn.innerHTML = scanning
      ? `${BTN_REPORT_ICON}<span id="mainShiftBtnLabel">Get Report &nbsp; ${done} of ${n} scanned</span>`
      : `${BTN_FLAG_ICON}<span id="mainShiftBtnLabel">End Shift</span>`;
  }
  const cancel = q('#btnHeaderCancel');
  if (cancel) {
    cancel.className = scanning ? 'btn-ctrl-cancel cancel-red' : 'btn-ctrl-cancel';
    cancel.disabled = false;
  }

  // Message box with a demo scan result
  const msg = q('#lastScanReadoutContainer');
  if (msg) {
    msg.className = 'dashboard-last-scan-card';
    msg.removeAttribute('style');
  }
  const sample = boxes[2];
  const big = q('#largeStatReadout');
  if (big) big.removeAttribute('style');
  set('.last-scan-micro-label', `LAST SCAN &middot; ${scanning ? '3:00 PM' : '9:15 AM'} ${DEMO_TAG}`);
  set('#scanActionTitle', scanning ? `Box ${done} done` : (sample.name || `$${sample.price}`));
  set('#lastScanDisplay', !scanning
    ? `Box ${sample.box} &middot; ticket ${String(sample.sold).padStart(3, '0')}`
    : (left ? `${left} left &middot; Next: box ${done + 1}` : 'All boxes scanned'));
  set('#largeStatReadout', scanning ? `${done}/${n}` : String(sample.box));

  // Boxes
  const cards = boxes.map(b => {
    const isDone = b.box <= done;
    return `<div class="box-card active ${scanning ? (isDone ? 'scanned-done' : 'scanning-target') : ''}" data-box="${b.box}">
      <div class="card-header-row"><span class="price-tag">$${b.price}</span></div>
      <div class="card-center-body"><div class="box-main-number">${b.box}</div></div>
      <div class="card-dashed-line"></div>
      <div class="card-footer-cluster ${scanning ? 'is-scanning' : ''}">
        <span class="ticket-number-display ticket-sold-count ${scanning ? 'scanning-num' : ''}">${scanning && !isDone ? 0 : b.sold}</span>
        ${scanning ? (isDone ? '<span class="card-scan-badge done" style="margin-top:4px;">✓ SCANNED</span>' : '<span class="card-scan-badge pending" style="margin-top:4px;">SCAN</span>') : ''}
      </div>
    </div>`;
  });
  if (!scanning) {
    cards.push('<div class="box-card-add-pack" id="cardLoadNewPack"><div class="add-pack-plus">+</div><div class="add-pack-title">Load a new pack</div><div class="add-pack-sub">or just scan it</div></div>');
  }
  set('#dispensersGrid', cards.join(''));
  view.querySelectorAll('#dispenserRackContainer > .lt-tour-demo-tag').forEach(el => el.remove());
  const rack = q('#dispenserRackContainer');
  if (rack) {
    rack.style.position = 'relative';
    rack.insertAdjacentHTML('beforeend', DEMO_TAG);
  }

  // Box list
  set('.all-boxes-map-title', `All ${DEMO_BOX_TOTAL} boxes ${DEMO_TAG}`);
  const legend = (cls, text) => `<div class="map-legend-item"><span class="legend-swatch ${cls}"></span><span class="legend-label-text">${text}</span></div>`;
  set('.all-boxes-map-legend', scanning
    ? legend('scanned', `<strong>${done}</strong> Scanned`) + legend('pending-scan', `<strong>${left}</strong> Left to scan`) + legend('empty', 'Empty')
    : legend('selling', 'Active book') + legend('empty', 'Empty'));
  set('#slotsRibbon', Array.from({ length: DEMO_BOX_TOTAL }, (_, i) => {
    const box = i + 1;
    const cls = box > n ? 'empty-slot' : (!scanning ? 'active-slot' : (box <= done ? 'scanned-slot' : 'pending-scan-slot'));
    return `<div class="ribbon-cell ${cls}">${box}</div>`;
  }).join(''));

  // Demo report under the Get Report button
  view.querySelector('.lt-tour-report')?.remove();
  if (step.demo === 'report') {
    const money = (v) => `$${v.toFixed(2)}`;
    const scratch = boxes.reduce((sum, b) => sum + b.sold * b.price, 0);
    const sales = scratch + DEMO_MONEY.online;
    const cashes = DEMO_MONEY.cashes + DEMO_MONEY.onlineCashes;
    const line = (label, value, cls = '') => `<div class="lt-tour-report-line ${cls}"><span>${label}</span><span>${money(value)}</span></div>`;
    view.insertAdjacentHTML('beforeend', `<div class="lt-tour-report">
      <div class="lt-tour-report-head"><strong>Shift Report</strong>${DEMO_TAG}</div>
      ${line('Total', scratch, 'is-strong')}
      ${line('Cashes', DEMO_MONEY.cashes, 'is-red')}
      ${line('Online', DEMO_MONEY.online)}
      ${line('Online Cashes', DEMO_MONEY.onlineCashes, 'is-red')}
      ${line('Total Sales', sales, 'is-strong is-ruled')}
      ${line('Total Cashes', cashes, 'is-strong is-red')}
      ${line('Total Drop', sales - cashes, 'is-strong is-ruled')}
    </div>`);
  }
}

// Copies the Dashboard (menu + sell screen, no other screen) into a frame that cannot run scripts.
function buildDemoFrame(root, onReady) {
  const layout = document.querySelector('.pos-app-layout');
  const main = layout.querySelector('.pos-main-container');
  const frame = document.createElement('iframe');
  frame.className = 'lt-tour-demo-frame';
  frame.setAttribute('sandbox', 'allow-same-origin');
  frame.setAttribute('aria-hidden', 'true');
  frame.setAttribute('tabindex', '-1');
  root.prepend(frame);

  const doc = frame.contentDocument;
  doc.open();
  doc.write('<!doctype html><html><head></head><body></body></html>');
  doc.close();
  for (const a of document.documentElement.attributes) doc.documentElement.setAttribute(a.name, a.value);
  doc.documentElement.classList.add('lt-tour-demo-doc');
  doc.body.className = document.body.className;
  doc.body.setAttribute('inert', '');

  const waits = [];
  document.querySelectorAll('link[rel="stylesheet"], style').forEach(src => {
    const el = doc.importNode(src, true);
    if (el.tagName === 'LINK' && new URL(src.href, location.href).origin === location.origin) {
      waits.push(new Promise(res => { el.onload = res; el.onerror = res; }));
    }
    doc.head.appendChild(el);
  });

  const shell = doc.importNode(layout, false);
  const mainCopy = doc.importNode(main, false);
  mainCopy.appendChild(doc.importNode(document.getElementById('viewSellCounter'), true));
  for (const child of layout.children) {
    if (child === main) shell.appendChild(mainCopy);
    else if (!child.matches('dialog, .sidebar-mobile-overlay')) shell.appendChild(doc.importNode(child, true));
  }
  shell.querySelectorAll('script').forEach(el => el.remove());
  shell.querySelectorAll('*').forEach(el => {
    for (const a of [...el.attributes]) if (/^on/i.test(a.name) || a.name === 'autofocus') el.removeAttribute(a.name);
  });
  shell.querySelectorAll('.sidebar-nav-item').forEach(el => el.classList.toggle('active', el.id === 'navSellCounter'));
  shell.querySelector('.pos-sidebar')?.classList.remove('mobile-open');
  doc.body.appendChild(shell);

  Promise.race([Promise.all(waits), new Promise(res => setTimeout(res, 1500))]).then(onReady);
  return doc;
}

function isElementVisible(el) {
  if (!el) return false;
  const r = el.getBoundingClientRect();
  const cs = el.ownerDocument.defaultView.getComputedStyle(el);
  return r.width > 1 && r.height > 1 && r.right > 0 && cs.visibility !== 'hidden' && cs.display !== 'none';
}

function resolveStepElements(step) {
  const doc = activeState?.demoDoc;
  const els = step.selectors.map(sel => doc?.querySelector(sel)).filter(isElementVisible);
  if (step.compactSelector && els[0] && els[0].getBoundingClientRect().height > window.innerHeight * 0.52) {
    const comp = doc.querySelector(step.compactSelector);
    if (isElementVisible(comp)) return [comp];
  }
  return els;
}

function unionRect(els) {
  const rs = els.map(el => el.getBoundingClientRect());
  return {
    left: Math.min(...rs.map(r => r.left)),
    top: Math.min(...rs.map(r => r.top)),
    right: Math.max(...rs.map(r => r.right)),
    bottom: Math.max(...rs.map(r => r.bottom))
  };
}

function findDemoScroller(el) {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const oy = p.ownerDocument.defaultView.getComputedStyle(p).overflowY;
    if ((oy === 'auto' || oy === 'scroll') && p.scrollHeight > p.clientHeight + 1) return p;
  }
  return el.ownerDocument.scrollingElement;
}

function overlapArea(a, b) {
  const x = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
  const y = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
  return x * y;
}

// The demo report sits right under the demo Get Report button
function placeDemoReport() {
  const doc = activeState?.demoDoc;
  const rep = doc?.querySelector('.lt-tour-report');
  const btn = doc?.getElementById('mainShiftActionBtn');
  const view = doc?.getElementById('viewSellCounter');
  if (!rep || !btn || !view) return;
  const b = btn.getBoundingClientRect();
  const v = view.getBoundingClientRect();
  rep.style.left = `${b.left - v.left}px`;
  rep.style.top = `${b.bottom - v.top + 10}px`;
  rep.style.width = `${b.width}px`;
}

function positionOverlay(step) {
  if (!activeState || !activeState.ready) return;
  const { root, dim, spotlight, card } = activeState;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const pad = 6;
  const gap = 14;

  placeDemoReport();
  const els = resolveStepElements(step);

  card.style.left = '12px';
  card.style.top = '12px';
  const cRect = card.getBoundingClientRect();
  const cw = Math.min(cRect.width || 360, vw - 24);
  const ch = cRect.height || 180;
  const clampX = (x) => Math.max(12, Math.min(vw - cw - 12, Math.round(x)));
  const clampY = (y) => Math.max(12, Math.min(vh - ch - 12, Math.round(y)));

  if (!els.length) {
    // Nothing to highlight on this screen size: dim everything and keep the card in the middle
    dim.style.display = 'block';
    spotlight.style.display = 'none';
    card.style.left = `${clampX((vw - cw) / 2)}px`;
    card.style.top = `${clampY((vh - ch) / 2)}px`;
    root.dataset.stepId = step.id;
    return;
  }

  const measure = () => {
    const r = unionRect(els);
    const hi = {
      left: Math.max(0, Math.round(r.left - pad)),
      top: Math.max(0, Math.round(r.top - pad)),
      right: Math.min(vw, Math.round(r.right + pad)),
      bottom: Math.min(vh, Math.round(r.bottom + pad))
    };
    hi.width = Math.max(0, hi.right - hi.left);
    hi.height = Math.max(0, hi.bottom - hi.top);
    const cx = clampX(hi.left + (hi.width - cw) / 2);
    const cy = clampY(hi.top + (hi.height - ch) / 2);
    let best = null;
    for (const c of [
      { left: cx, top: hi.bottom + gap },
      { left: cx, top: hi.top - ch - gap },
      { left: hi.right + gap, top: cy },
      { left: hi.left - cw - gap, top: cy },
      { left: clampX(vw - cw - 14), top: clampY(vh - ch - 14) },
      { left: clampX(vw - cw - 14), top: 14 },
      { left: 14, top: clampY(vh - ch - 14) },
      { left: 14, top: 14 }
    ]) {
      const box = { left: c.left, top: c.top, right: c.left + cw, bottom: c.top + ch };
      if (box.left < 8 || box.top < 8 || box.right > vw - 8 || box.bottom > vh - 8) continue;
      const ov = overlapArea(box, hi);
      if (!best || ov < best.ov) best = { box, ov };
      if (ov === 0) break;
    }
    return { hi, box: best?.box || { left: cx, top: hi.top > vh / 2 ? 12 : clampY(vh) }, ov: best ? best.ov : Infinity };
  };

  // Scroll only inside the demo frame: middle first, then top or bottom if the card would cover the highlight
  const scroller = findDemoScroller(els[0]);
  let spot = null;
  for (const place of [
    (r) => r.top - (vh - (r.bottom - r.top)) / 2,
    (r) => r.top - 14,
    (r) => r.bottom - vh + 14
  ]) {
    scroller.scrollTop += place(unionRect(els));
    const m = measure();
    if (!spot || m.ov < spot.ov) spot = { ...m, scrollTop: scroller.scrollTop };
    if (m.ov === 0) break;
  }
  scroller.scrollTop = spot.scrollTop;

  const { hi, box } = spot;
  dim.style.display = 'none';
  spotlight.style.display = 'block';
  spotlight.style.left = `${hi.left}px`;
  spotlight.style.top = `${hi.top}px`;
  spotlight.style.width = `${hi.width}px`;
  spotlight.style.height = `${hi.height}px`;
  card.style.left = `${box.left}px`;
  card.style.top = `${box.top}px`;
  root.dataset.stepId = step.id;
}

export function destroyTourSafely({ markSeen = true } = {}) {
  try {
    const st = activeState;
    activeState = null;
    if (st) {
      try { st.cleanupListeners?.(); } catch (_) { }
      try { st.observer?.disconnect(); } catch (_) { }
      try { st.root?.remove(); } catch (_) { }
      if (st.origProcessScannedBarcode && typeof window !== 'undefined' && window.processScannedBarcode !== st.origProcessScannedBarcode) {
        try { window.processScannedBarcode = st.origProcessScannedBarcode; } catch (_) { }
      }
    } else {
      try { document.querySelectorAll('.lt-tour-root').forEach(el => el.remove()); } catch (_) { }
    }
    // A tour started with the Tour button saves nothing at all; only the one-time automatic tour is marked as seen
    if (markSeen && !st?.fromButton) void markTourSeenOnServer(true);
  } catch (_) {
    try { document.querySelectorAll('.lt-tour-root').forEach(el => el.remove()); } catch (_) { }
    activeState = null;
  }
}

function renderCurrentStep() {
  try {
    if (!activeState) return;
    const step = TOUR_STEPS[activeState.index];
    if (!step) {
      destroyTourSafely({ markSeen: true });
      return;
    }

    activeState.suppressObserver = true;
    const { card } = activeState;
    card.querySelector('.lt-tour-kicker').textContent = `Step ${activeState.index + 1} of ${TOUR_STEPS.length}`;
    card.querySelector('.lt-tour-title').textContent = step.title;
    card.querySelector('.lt-tour-body').textContent = step.message;
    card.querySelector('.lt-tour-btn-back').disabled = activeState.index === 0;
    card.querySelector('.lt-tour-btn-next').textContent = activeState.index >= TOUR_STEPS.length - 1 ? 'Done' : 'Next';
    applyDemo(step);

    requestAnimationFrame(() => {
      try {
        positionOverlay(step);
        setTimeout(() => {
          if (activeState) activeState.suppressObserver = false;
        }, 60);
      } catch (_) {
        destroyTourSafely({ markSeen: false });
      }
    });
  } catch (_) {
    destroyTourSafely({ markSeen: false });
  }
}

export function startGuidedTour({ fromButton = false } = {}) {
  try {
    if (activeState) return false;
    if (document.querySelector('dialog[open]')) return false;

    const root = document.createElement('div');
    root.className = 'lt-tour-root is-loading';
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-label', 'Guided tour');

    // Keeps clicks and scrolling away from the real screen; the keyboard and the scanner are never touched
    const shield = document.createElement('div');
    shield.className = 'lt-tour-shield';
    root.appendChild(shield);
    root.addEventListener('mousedown', (e) => { if (!e.target.closest?.('.lt-tour-card')) e.preventDefault(); });
    root.addEventListener('wheel', (e) => e.preventDefault(), { passive: false });
    root.addEventListener('touchmove', (e) => e.preventDefault(), { passive: false });

    const dim = document.createElement('div');
    dim.className = 'lt-tour-pane';
    root.appendChild(dim);

    const spotlight = document.createElement('div');
    spotlight.className = 'lt-tour-spotlight';
    root.appendChild(spotlight);

    const card = document.createElement('div');
    card.className = 'lt-tour-card';
    card.innerHTML = `
      <div class="lt-tour-head">
        <span class="lt-tour-kicker"></span>
        <button type="button" class="lt-tour-close" aria-label="Close tour">&times;</button>
      </div>
      <h3 class="lt-tour-title"></h3>
      <p class="lt-tour-body"></p>
      <div class="lt-tour-footer">
        <button type="button" class="lt-tour-btn lt-tour-btn-skip">Skip tour</button>
        <div class="lt-tour-nav">
          <button type="button" class="lt-tour-btn lt-tour-btn-back">Back</button>
          <button type="button" class="lt-tour-btn lt-tour-btn-next">Next</button>
        </div>
      </div>
    `;
    root.appendChild(card);
    document.body.appendChild(root);

    let lastBurstKeyTs = 0;
    let burstCount = 0;

    const onClose = () => destroyTourSafely({ markSeen: true });
    const onBack = () => {
      if (!activeState || activeState.index <= 0) return;
      activeState.index -= 1;
      renderCurrentStep();
    };
    const onNext = () => {
      if (!activeState) return;
      if (activeState.index >= TOUR_STEPS.length - 1) {
        destroyTourSafely({ markSeen: true });
        return;
      }
      activeState.index += 1;
      renderCurrentStep();
    };

    card.querySelector('.lt-tour-close').addEventListener('click', onClose);
    card.querySelector('.lt-tour-btn-skip').addEventListener('click', onClose);
    card.querySelector('.lt-tour-btn-back').addEventListener('click', onBack);
    card.querySelector('.lt-tour-btn-next').addEventListener('click', onNext);

    const onResize = () => {
      if (!activeState) return;
      const step = TOUR_STEPS[activeState.index];
      if (step) {
        applyDemo(step);
        positionOverlay(step);
      }
    };

    // Never block or modify scan events; only close the tour silently so fast-scan completes normally
    const onKeyDownCapture = (e) => {
      try {
        if (!activeState) return;
        const k = typeof e.key === 'string' ? e.key : '';
        if (k === 'Escape') {
          destroyTourSafely({ markSeen: true });
          return;
        }
        const activeEl = document.activeElement;
        const inScanInput = activeEl && activeEl.id === 'barcodeInput';
        if (k === 'Enter' && inScanInput && String(activeEl.value || '').trim().length >= 4) {
          destroyTourSafely({ markSeen: true });
          return;
        }
        if (k.length === 1) {
          const now = Date.now();
          if (lastBurstKeyTs && (now - lastBurstKeyTs) < 120) {
            burstCount += 1;
          } else {
            burstCount = 1;
          }
          lastBurstKeyTs = now;
          if (burstCount >= 3 || (inScanInput && burstCount >= 2)) {
            destroyTourSafely({ markSeen: true });
          }
        }
      } catch (_) {
        destroyTourSafely({ markSeen: false });
      }
    };

    const onEnterBtnClick = () => {
      try {
        const inp = document.getElementById('barcodeInput');
        if (inp && String(inp.value || '').trim().length >= 4) {
          destroyTourSafely({ markSeen: true });
        }
      } catch (_) { }
    };

    const observer = new MutationObserver(() => {
      try {
        if (!activeState || activeState.suppressObserver) return;
        if (document.querySelector('dialog[open]')) {
          destroyTourSafely({ markSeen: true });
        }
      } catch (_) { }
    });
    observer.observe(document.body, { attributes: true, subtree: true, attributeFilter: ['open'] });

    window.addEventListener('resize', onResize);
    window.addEventListener('keydown', onKeyDownCapture, { capture: true });
    document.getElementById('barcodeEnterBtn')?.addEventListener('click', onEnterBtnClick, { capture: true });

    let origProcessScannedBarcode = null;
    if (typeof window.processScannedBarcode === 'function') {
      origProcessScannedBarcode = window.processScannedBarcode;
      window.processScannedBarcode = function (...args) {
        try {
          destroyTourSafely({ markSeen: true });
        } catch (_) { }
        return origProcessScannedBarcode.apply(this, args);
      };
    }

    activeState = {
      index: 0,
      fromButton,
      ready: false,
      demoDoc: null,
      demoPhase: '',
      menuCollapsed: Boolean(document.querySelector('.pos-sidebar')?.classList.contains('collapsed')),
      root,
      dim,
      spotlight,
      card,
      observer,
      suppressObserver: false,
      origProcessScannedBarcode,
      cleanupListeners: () => {
        window.removeEventListener('resize', onResize);
        window.removeEventListener('keydown', onKeyDownCapture, { capture: true });
        document.getElementById('barcodeEnterBtn')?.removeEventListener('click', onEnterBtnClick, { capture: true });
      }
    };
    const thisTour = activeState;
    activeState.demoDoc = buildDemoFrame(root, () => {
      if (activeState !== thisTour) return;
      thisTour.ready = true;
      renderCurrentStep();
      root.classList.remove('is-loading');
    });

    window.__ltTourActive = () => Boolean(activeState);
    window.__ltTourSteps = TOUR_STEPS;
    window.__ltTourSkipped = TOUR_SKIPPED_PLANNED_STEPS;

    renderCurrentStep();
    return true;
  } catch (_) {
    destroyTourSafely({ markSeen: false });
    return false;
  }
}

async function checkAndLaunchTourIfEligible() {
  try {
    if (activeState || window.__ltTourBootChecked || window.__ltTourSeenSubmitted) return;
    if (!isPosShellVisibleNow()) return;
    const sess = readSessionSafe();
    const token = readStoreTokenSafe();
    if (!token || !isClientCandidateForTour(sess)) return;
    const sid = String(window.state?.storeId || sess?.storeId || '').trim();
    if (!sid) return;

    window.__ltTourBootChecked = true;
    const res = await fetch(`/api/auth/tour-status?storeId=${encodeURIComponent(sid)}`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        'x-store-id': sid
      },
      signal: AbortSignal.timeout ? AbortSignal.timeout(4000) : undefined
    });
    if (!res.ok) return;
    const data = await res.json().catch(() => null);
    if (!data || !data.tourEnabled || !data.eligible) return;

    // Brief yield so initial DOM renders finish before spotlight measures bounding rects
    await new Promise(r => setTimeout(r, 250));
    if (!isPosShellVisibleNow() || window.__ltTourSeenSubmitted) return;
    if (document.querySelector('dialog[open]')) return;
    startGuidedTour();
  } catch (_) {
    destroyTourSafely({ markSeen: false });
  }
}

function scheduleTourBootCheck() {
  try {
    let tries = 0;
    const timer = setInterval(() => {
      try {
        tries += 1;
        if (window.__ltTourBootChecked || window.__ltTourSeenSubmitted || tries > 30) {
          clearInterval(timer);
          return;
        }
        if (isPosShellVisibleNow() && readStoreTokenSafe()) {
          clearInterval(timer);
          void checkAndLaunchTourIfEligible();
        }
      } catch (_) {
        clearInterval(timer);
      }
    }, 250);
  } catch (_) { }
}

// "Tour" button next to the dark mode button: anyone, any time, except while an End Shift is in progress
function showTourNote(btn, text) {
  document.querySelectorAll('.lt-tour-note').forEach(el => el.remove());
  const note = document.createElement('div');
  note.className = 'lt-tour-note';
  note.setAttribute('role', 'status');
  note.textContent = text;
  document.body.appendChild(note);
  const r = btn.getBoundingClientRect();
  note.style.left = `${Math.max(12, Math.min(window.innerWidth - note.offsetWidth - 12, r.left))}px`;
  note.style.top = `${Math.max(12, r.top - note.offsetHeight - 10)}px`;
  setTimeout(() => note.remove(), 5000);
}

function initTourButton() {
  try {
    const btn = document.getElementById('tourStartBtn');
    if (!btn) return;
    btn.addEventListener('click', () => {
      try {
        btn.blur();
        if (window.state?.shiftStatus === 'SCANNING_END_SHIFT') {
          showTourNote(btn, 'The tour is available when no End Shift is in progress.');
          return;
        }
        startGuidedTour({ fromButton: true });
      } catch (_) { }
    });
  } catch (_) { }
}

try {
  window.__ltTourApi = {
    TOUR_STEPS,
    TOUR_SKIPPED_PLANNED_STEPS,
    destroyTourSafely,
    startGuidedTour
  };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => { initTourButton(); scheduleTourBootCheck(); }, { once: true });
  } else {
    initTourButton();
    scheduleTourBootCheck();
  }
} catch (_) { }
