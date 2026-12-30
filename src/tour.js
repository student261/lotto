// Self-contained, one-time guided tour for brand-new store owners (7 chapters).
// Wrapped in try/catch so any unexpected error shuts down cleanly without affecting POS operation.
import './tour.css';

export const TOUR_SKIPPED_PLANNED_STEPS = [];

export const TOUR_STEPS = [
  // Chapter 1: Welcome (1/1)
  {
    id: 'ch1-welcome',
    plannedStep: 1,
    chapter: 1,
    totalChapters: 7,
    stepInChapter: 1,
    stepsInChapter: 1,
    view: 'dashboard',
    selector: '.dashboard-header-strip',
    title: 'Welcome to LottoTrack Pro',
    message: 'LottoTrack tracks your lottery books, dispenser boxes, daily sales, and shift reports. This quick tour has 7 short chapters and takes about 3 minutes.'
  },
  // Chapter 2: Your screen (1..4 / 4)
  {
    id: 'ch2-scan-bar',
    plannedStep: 2,
    chapter: 2,
    totalChapters: 7,
    stepInChapter: 1,
    stepsInChapter: 4,
    view: 'dashboard',
    selector: '.dashboard-scanner-input-wrap',
    title: 'Scan bar',
    message: 'Scan any ticket barcode here (or type it and press Enter). You can scan a ticket anytime without clicking the box first.'
  },
  {
    id: 'ch2-boxes',
    plannedStep: 3,
    chapter: 2,
    totalChapters: 7,
    stepInChapter: 2,
    stepsInChapter: 4,
    view: 'dashboard',
    selector: '#dispenserRackContainer',
    compactSelector: '.rack-empty-guide, .box-card',
    title: 'Dispenser boxes',
    message: 'Your active boxes show up here. Once you load a book, each card shows the big box number in the middle and tickets sold this shift at the bottom.'
  },
  {
    id: 'ch2-strip-colors',
    plannedStep: 4,
    chapter: 2,
    totalChapters: 7,
    stepInChapter: 3,
    stepsInChapter: 4,
    view: 'dashboard',
    selector: '#cardAllBoxesMap',
    compactSelector: '.all-boxes-map-header',
    title: 'Box strip colors',
    message: 'Every dispenser box appears in this strip. Green shows an active book, amber marks books open 7+ days, red means sold out, and gray boxes are empty.'
  },
  {
    id: 'ch2-status-card',
    plannedStep: 5,
    chapter: 2,
    totalChapters: 7,
    stepInChapter: 4,
    stepsInChapter: 4,
    view: 'dashboard',
    selector: '#lastScanReadoutContainer',
    title: 'Last scan status card',
    message: 'Shows the last ticket you scanned. If a scan has a warning or wrong barcode, this card turns yellow with an alert voice message.'
  },
  // Chapter 3: Getting books ready (1..3 / 3)
  {
    id: 'ch3-update-inventory',
    plannedStep: 6,
    chapter: 3,
    totalChapters: 7,
    stepInChapter: 1,
    stepsInChapter: 3,
    view: 'inventory',
    selector: '#invBtnToggleUpdateInventory',
    fallbackSelector: '.inv-header-actions',
    title: 'Update Inventory',
    message: 'Tap Update Inventory (or + Add New Book) when new ticket packs arrive. Scanning puts new books safely into In-Stock inventory before loading a box.'
  },
  {
    id: 'ch3-put-book-in-box',
    plannedStep: 7,
    chapter: 3,
    totalChapters: 7,
    stepInChapter: 2,
    stepsInChapter: 3,
    view: 'dashboard',
    selector: '#dispenserRackContainer',
    compactSelector: '.rack-empty-guide, .box-card',
    title: 'Put a book in a box',
    message: 'To put a book on the counter, scan its ticket or tap + Receive & Activate Pack (or an empty box below) and enter the box number. Every new book starts at ticket 000.'
  },
  {
    id: 'ch3-inventory-tabs',
    plannedStep: 8,
    chapter: 3,
    totalChapters: 7,
    stepInChapter: 3,
    stepsInChapter: 3,
    view: 'inventory',
    selector: '#invSegmentedTabs',
    title: 'Inventory tabs',
    message: 'Use In stock to view books in the safe, Active for boxes on the counter, Completed for sold-out books, Removed for take-outs, and Archived for removed history.'
  },
  // Chapter 4: During the shift (1..5 / 5)
  {
    id: 'ch4-selling',
    plannedStep: 9,
    chapter: 4,
    totalChapters: 7,
    stepInChapter: 1,
    stepsInChapter: 5,
    view: 'dashboard',
    selector: '.dashboard-scanner-input-wrap',
    title: 'Selling tickets',
    message: 'During an open shift, sell tickets at the register as normal — there is nothing extra to click or scan for individual sales.'
  },
  {
    id: 'ch4-sold-out',
    plannedStep: 10,
    chapter: 4,
    totalChapters: 7,
    stepInChapter: 2,
    stepsInChapter: 5,
    view: 'dashboard',
    selector: null,
    centerModal: true,
    title: 'When a book sells out',
    message: 'When a book sells out: tap the box, choose Sold Out, then put the next book in the same box. Both books are counted.'
  },
  {
    id: 'ch4-not-in-box',
    plannedStep: 11,
    chapter: 4,
    totalChapters: 7,
    stepInChapter: 3,
    stepsInChapter: 5,
    view: 'dashboard',
    selector: null,
    centerModal: true,
    title: 'Selling a whole book',
    message: 'Customer buys a whole book? Scan it and tap Not in box. The full book is counted as sold.'
  },
  {
    id: 'ch4-return-safe',
    plannedStep: 12,
    chapter: 4,
    totalChapters: 7,
    stepInChapter: 4,
    stepsInChapter: 5,
    view: 'dashboard',
    selector: null,
    centerModal: true,
    title: 'Returning a book',
    message: 'Book going back to In stock? Tap the box, open Remove book, pick Returned, and tap Return book to inventory. Only sold tickets are counted, and it can go back in a box later.'
  },
  {
    id: 'ch4-undo',
    plannedStep: 13,
    chapter: 4,
    totalChapters: 7,
    stepInChapter: 5,
    stepsInChapter: 5,
    view: 'dashboard',
    selector: '#undoActionBtn',
    title: 'Undo',
    message: 'Made a mistake? Tap Undo here to reverse your last action.'
  },
  // Chapter 5: End of shift (1..3 / 3)
  {
    id: 'ch5-end-shift',
    plannedStep: 14,
    chapter: 5,
    totalChapters: 7,
    stepInChapter: 1,
    stepsInChapter: 3,
    view: 'dashboard',
    selector: '#mainShiftActionBtn',
    title: 'Start & End Shift',
    message: 'Tap here to start your shift. At closing, this same button becomes End Shift — tap it, scan the top ticket in each box, and tap Get Report.'
  },
  {
    id: 'ch5-scan-boxes',
    plannedStep: 15,
    chapter: 5,
    totalChapters: 7,
    stepInChapter: 2,
    stepsInChapter: 3,
    view: 'dashboard',
    selector: null,
    centerModal: true,
    title: 'Scanning boxes at End Shift',
    message: 'After tapping End Shift, scan the top ticket in each box. Boxes turn green when done. If a ticket number is wrong, the message box tells you which box to check. Scan it again.'
  },
  {
    id: 'ch5-get-report',
    plannedStep: 16,
    chapter: 5,
    totalChapters: 7,
    stepInChapter: 3,
    stepsInChapter: 3,
    view: 'dashboard',
    selector: null,
    centerModal: true,
    title: 'Get Report & cash check',
    message: 'When all boxes are scanned, tap Get Report, enter terminal totals if used, and tap Confirm & Generate Report to see tickets sold, total sales, and the cash check.'
  },
  // Chapter 6: Reports (1..4 / 4)
  {
    id: 'ch6-shift-report',
    plannedStep: 17,
    chapter: 6,
    totalChapters: 7,
    stepInChapter: 1,
    stepsInChapter: 4,
    view: 'reports-shifts',
    selector: '#subviewShiftReports .rpt-table-card',
    title: 'Shift reports',
    message: 'Every closed shift report appears here. Open any shift report to see per-box counts, totals, cashes, online sales, and Balanced, Over, or Short results.'
  },
  {
    id: 'ch6-email-status',
    plannedStep: 18,
    chapter: 6,
    totalChapters: 7,
    stepInChapter: 2,
    stepsInChapter: 4,
    view: 'reports-shifts',
    selector: '#subviewShiftReports .rpt-table-clean thead th:nth-child(8)',
    fallbackSelector: '#subviewShiftReports .rpt-table-card',
    title: 'Email & status',
    message: 'This column shows the real email delivery status for each shift report (Emailed, Email queued, Email failed, or Retry).'
  },
  {
    id: 'ch6-day-past-settlement',
    plannedStep: 19,
    chapter: 6,
    totalChapters: 7,
    stepInChapter: 3,
    stepsInChapter: 4,
    view: 'reports-shifts',
    selector: '#reportsViewSwitcher',
    title: 'Daily report, Past days & Settlement',
    message: 'Switch between Shift reports, Daily report, and Past days here. Shift Settlement is also on the blue bar on the Dashboard.'
  },
  {
    id: 'ch6-correct-report',
    plannedStep: 20,
    chapter: 6,
    totalChapters: 7,
    stepInChapter: 4,
    stepsInChapter: 4,
    view: 'reports-daily',
    selector: '#btnDailyRepViewFull',
    title: 'Correct a report',
    message: 'Owners and managers can fix a mistake using View / Correct report (a reason is required). Both the original and corrected reports stay saved.'
  },
  // Chapter 7: Settings (1..4 / 4)
  {
    id: 'ch7-store-email',
    plannedStep: 21,
    chapter: 7,
    totalChapters: 7,
    stepInChapter: 1,
    stepsInChapter: 4,
    view: 'settings-store',
    selector: '#paneSettingsStoreEmail .settings-right-column .settings-white-card',
    compactSelector: '#settingsEmailRecipientsList',
    title: 'Store & email (Auto-send switches)',
    message: 'Add report email addresses here and use each email\'s Auto-send switch to choose who receives shift and day reports automatically.'
  },
  {
    id: 'ch7-boxes',
    plannedStep: 22,
    chapter: 7,
    totalChapters: 7,
    stepInChapter: 2,
    stepsInChapter: 4,
    view: 'settings-boxes',
    selector: '#paneSettingsBoxes .settings-white-card',
    compactSelector: '#paneSettingsBoxes .settings-dispenser-section',
    title: 'Boxes',
    message: 'Set how many dispenser boxes your counter uses (up to 100) and check which boxes are active or empty.'
  },
  {
    id: 'ch7-people',
    plannedStep: 23,
    chapter: 7,
    totalChapters: 7,
    stepInChapter: 3,
    stepsInChapter: 4,
    view: 'settings-people',
    selector: '#paneSettingsPeople .settings-white-card',
    compactSelector: '#paneSettingsPeople .settings-card-header-flex',
    title: 'People (cashier logins)',
    message: 'Add cashiers and managers here, manage who is active, and set or reset their login passwords and PINs.'
  },
  {
    id: 'ch7-done',
    plannedStep: 24,
    chapter: 7,
    totalChapters: 7,
    stepInChapter: 4,
    stepsInChapter: 4,
    view: 'dashboard',
    selector: '#navInventory',
    fallbackSelector: '#btnUpdateInventoryCard',
    title: 'Done',
    message: "You're ready. Start by adding your books in Inventory."
  }
];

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

function switchToView(viewKey) {
  try {
    const v = String(viewKey || 'dashboard');
    if (v === 'dashboard') {
      const sell = document.getElementById('viewSellCounter');
      const isAlreadySell = sell && !sell.classList.contains('hidden-view') && getComputedStyle(sell).display !== 'none';
      if (!isAlreadySell) {
        document.getElementById('navSellCounter')?.click();
      }
      return;
    }
    if (v === 'inventory') {
      document.getElementById('navInventory')?.click();
      return;
    }
    if (v === 'reports-shifts') {
      document.getElementById('navHistory')?.click();
      document.getElementById('btnSwitchShiftReports')?.click();
      return;
    }
    if (v === 'reports-daily') {
      document.getElementById('navHistory')?.click();
      document.getElementById('btnSwitchDailyReport')?.click();
      return;
    }
    if (v === 'settings-store') {
      document.getElementById('navSettings')?.click();
      document.querySelector('.btn-settings-top-tab[data-tab="store_email"]')?.click();
      return;
    }
    if (v === 'settings-boxes') {
      document.getElementById('navSettings')?.click();
      document.querySelector('.btn-settings-top-tab[data-tab="boxes"]')?.click();
      return;
    }
    if (v === 'settings-people') {
      document.getElementById('navSettings')?.click();
      document.querySelector('.btn-settings-top-tab[data-tab="people"]')?.click();
    }
  } catch (_) { }
}

function isElementVisible(el) {
  if (!el) return false;
  const r = el.getBoundingClientRect();
  return r.width > 1 && r.height > 1 && r.right > 0 && getComputedStyle(el).visibility !== 'hidden' && getComputedStyle(el).display !== 'none';
}

function resolveStepElement(step) {
  const candidates = [step.selector, step.fallbackSelector].filter(Boolean);
  for (const sel of candidates) {
    const el = document.querySelector(sel);
    if (isElementVisible(el)) {
      const r = el.getBoundingClientRect();
      if (step.compactSelector && r.height > window.innerHeight * 0.52) {
        const comp = document.querySelector(step.compactSelector);
        if (isElementVisible(comp)) return comp;
      }
      return el;
    }
  }
  return null;
}

function overlapArea(a, b) {
  const x = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
  const y = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
  return x * y;
}

function positionOverlay(step) {
  if (!activeState) return;
  const { root, panes, spotlight, card } = activeState;
  const el = step.centerModal ? null : resolveStepElement(step);
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const pad = 6;
  const gap = 14;

  if (el) {
    try { el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' }); } catch (_) {
      try { el.scrollIntoView(); } catch (_) { }
    }
  }

  let rect = el && isElementVisible(el)
    ? el.getBoundingClientRect()
    : { left: vw / 2 - 20, top: vh / 2 - 20, right: vw / 2 + 20, bottom: vh / 2 + 20, width: 40, height: 40 };

  const hi = {
    left: Math.max(0, Math.round(rect.left - pad)),
    top: Math.max(0, Math.round(rect.top - pad)),
    right: Math.min(vw, Math.round(rect.right + pad)),
    bottom: Math.min(vh, Math.round(rect.bottom + pad))
  };
  hi.width = Math.max(0, hi.right - hi.left);
  hi.height = Math.max(0, hi.bottom - hi.top);

  if (step.centerModal || !el || !isElementVisible(el)) {
    panes.top.style.cssText = `top:0;left:0;width:${vw}px;height:${vh}px;`;
    panes.bottom.style.cssText = 'top:0;left:0;width:0;height:0;';
    panes.left.style.cssText = 'top:0;left:0;width:0;height:0;';
    panes.right.style.cssText = 'top:0;left:0;width:0;height:0;';
    spotlight.style.display = 'none';
  } else {
    spotlight.style.display = 'block';
    spotlight.style.left = `${hi.left}px`;
    spotlight.style.top = `${hi.top}px`;
    spotlight.style.width = `${hi.width}px`;
    spotlight.style.height = `${hi.height}px`;

    panes.top.style.cssText = `top:0;left:0;width:${vw}px;height:${hi.top}px;`;
    panes.bottom.style.cssText = `top:${hi.bottom}px;left:0;width:${vw}px;height:${Math.max(0, vh - hi.bottom)}px;`;
    panes.left.style.cssText = `top:${hi.top}px;left:0;width:${hi.left}px;height:${hi.height}px;`;
    panes.right.style.cssText = `top:${hi.top}px;left:${hi.right}px;width:${Math.max(0, vw - hi.right)}px;height:${hi.height}px;`;
  }

  // Measure card AFTER rendering text
  card.style.visibility = 'hidden';
  card.style.left = '12px';
  card.style.top = '12px';
  const cRect = card.getBoundingClientRect();
  const cw = Math.min(cRect.width || 360, vw - 24);
  const ch = cRect.height || 180;
  const clampX = (x) => Math.max(12, Math.min(vw - cw - 12, Math.round(x)));
  const clampY = (y) => Math.max(12, Math.min(vh - ch - 12, Math.round(y)));

  const centerX = hi.left + (hi.width - cw) / 2;
  const centerY = hi.top + (hi.height - ch) / 2;

  const candidates = [
    // Below
    { left: clampX(centerX), top: hi.bottom + gap },
    // Above
    { left: clampX(centerX), top: hi.top - ch - gap },
    // Right
    { left: hi.right + gap, top: clampY(centerY) },
    // Left
    { left: hi.left - cw - gap, top: clampY(centerY) },
    // Top-right / bottom-right corners away from target
    { left: clampX(vw - cw - 14), top: 14 },
    { left: clampX(vw - cw - 14), top: vh - ch - 14 },
    { left: 14, top: vh - ch - 14 },
    { left: 14, top: 14 }
  ];

  let chosen = null;
  if (step.centerModal) {
    chosen = { left: clampX((vw - cw) / 2), top: clampY((vh - ch) / 2) };
  } else {
    let bestScore = Infinity;
    for (const cand of candidates) {
      const box = { left: cand.left, top: cand.top, right: cand.left + cw, bottom: cand.top + ch };
      if (box.left < 8 || box.top < 8 || box.right > vw - 8 || box.bottom > vh - 8) continue;
      const ov = el && isElementVisible(el) ? overlapArea(box, hi) : 0;
      if (ov === 0) {
        chosen = box;
        break;
      }
      if (ov < bestScore) {
        bestScore = ov;
        chosen = box;
      }
    }
    if (!chosen) {
      chosen = { left: clampX(centerX), top: hi.top > vh / 2 ? 12 : clampY(vh - ch - 12) };
    }
  }

  card.style.left = `${chosen.left}px`;
  card.style.top = `${chosen.top}px`;
  card.style.visibility = 'visible';
  root.dataset.stepId = step.id;
}

export function destroyTourSafely({ returnToDashboard = true, markSeen = true } = {}) {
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
    if (markSeen) void markTourSeenOnServer(true);
    if (returnToDashboard) switchToView('dashboard');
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
      destroyTourSafely({ returnToDashboard: true, markSeen: true });
      return;
    }
    switchToView(step.view);

    activeState.suppressObserver = true;
    const kicker = activeState.card.querySelector('.lt-tour-kicker');
    const titleEl = activeState.card.querySelector('.lt-tour-title');
    const bodyEl = activeState.card.querySelector('.lt-tour-body');
    const backBtn = activeState.card.querySelector('.lt-tour-btn-back');
    const nextBtn = activeState.card.querySelector('.lt-tour-btn-next');

    kicker.textContent = `Chapter ${step.chapter} of ${step.totalChapters}, step ${step.stepInChapter} of ${step.stepsInChapter}`;
    titleEl.textContent = step.title;
    bodyEl.textContent = step.message;
    backBtn.disabled = activeState.index === 0;
    nextBtn.textContent = activeState.index >= TOUR_STEPS.length - 1 ? 'Done' : 'Next';

    requestAnimationFrame(() => {
      try {
        positionOverlay(step);
        setTimeout(() => {
          if (activeState) activeState.suppressObserver = false;
        }, 60);
      } catch (_) {
        destroyTourSafely({ returnToDashboard: true, markSeen: false });
      }
    });
  } catch (_) {
    destroyTourSafely({ returnToDashboard: true, markSeen: false });
  }
}

export function startGuidedTour() {
  try {
    if (activeState) return false;
    if (document.querySelector('dialog[open]')) return false;

    const root = document.createElement('div');
    root.className = 'lt-tour-root';
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-label', 'Guided tour');

    const makePane = (cls) => {
      const d = document.createElement('div');
      d.className = `lt-tour-pane ${cls}`;
      root.appendChild(d);
      return d;
    };
    const panes = {
      top: makePane('lt-tour-pane-top'),
      bottom: makePane('lt-tour-pane-bottom'),
      left: makePane('lt-tour-pane-left'),
      right: makePane('lt-tour-pane-right')
    };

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

    const onClose = () => destroyTourSafely({ returnToDashboard: true, markSeen: true });
    const onBack = () => {
      if (!activeState || activeState.index <= 0) return;
      activeState.index -= 1;
      renderCurrentStep();
    };
    const onNext = () => {
      if (!activeState) return;
      if (activeState.index >= TOUR_STEPS.length - 1) {
        destroyTourSafely({ returnToDashboard: true, markSeen: true });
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
      if (step) positionOverlay(step);
    };

    // Never block or modify scan events; only close the tour silently so fast-scan completes normally
    const onKeyDownCapture = (e) => {
      try {
        if (!activeState) return;
        const k = typeof e.key === 'string' ? e.key : '';
        if (k === 'Escape') {
          destroyTourSafely({ returnToDashboard: true, markSeen: true });
          return;
        }
        const activeEl = document.activeElement;
        const inScanInput = activeEl && activeEl.id === 'barcodeInput';
        if (k === 'Enter' && inScanInput && String(activeEl.value || '').trim().length >= 4) {
          destroyTourSafely({ returnToDashboard: false, markSeen: true });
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
            destroyTourSafely({ returnToDashboard: false, markSeen: true });
          }
        }
      } catch (_) {
        destroyTourSafely({ returnToDashboard: false, markSeen: false });
      }
    };

    const onEnterBtnClick = () => {
      try {
        const inp = document.getElementById('barcodeInput');
        if (inp && String(inp.value || '').trim().length >= 4) {
          destroyTourSafely({ returnToDashboard: false, markSeen: true });
        }
      } catch (_) { }
    };

    const observer = new MutationObserver(() => {
      try {
        if (!activeState || activeState.suppressObserver) return;
        if (document.querySelector('dialog[open]')) {
          destroyTourSafely({ returnToDashboard: false, markSeen: true });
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
          destroyTourSafely({ returnToDashboard: false, markSeen: true });
        } catch (_) { }
        return origProcessScannedBarcode.apply(this, args);
      };
    }

    activeState = {
      index: 0,
      root,
      panes,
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

    window.__ltTourActive = () => Boolean(activeState);
    window.__ltTourSteps = TOUR_STEPS;
    window.__ltTourSkipped = TOUR_SKIPPED_PLANNED_STEPS;

    renderCurrentStep();
    return true;
  } catch (_) {
    destroyTourSafely({ returnToDashboard: false, markSeen: false });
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
    destroyTourSafely({ returnToDashboard: false, markSeen: false });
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

try {
  window.__ltTourApi = {
    TOUR_STEPS,
    TOUR_SKIPPED_PLANNED_STEPS,
    destroyTourSafely,
    startGuidedTour
  };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', scheduleTourBootCheck, { once: true });
  } else {
    scheduleTourBootCheck();
  }
} catch (_) { }
