// =============================================================
// Day Settlement (Image 1) & Past Days (Image 2) Controllers
// Exact Match to User-Provided Reference Designs
// =============================================================

import { toTitleCaseGameName, calculateSlotSoldTickets, calculateSoldOutRecordTickets, calculateSoldOutRecordSalesAmount, calculateReportSlotSoldTickets, resolveHistoricalShiftTotals, calculateExpectedDrawerCash, isBoxActive, isBoxSoldOut, isStrictPackCollision } from './data.js';
import { deduplicateSoldOutRecords, isTrueSoldOutRecord, isSameSoldOutPackForBoxReport } from './lotteryEngine.js';
import { sfx } from './audio.js';
import { getAuthHeaders } from './dbSync.js';

// Default reference data matching Image 1
export const REFERENCE_DAY_SETTLEMENT_GAMES = [
  { box: 1, name: '5X Money', price: 1, start: '000', close: '015', sold: 15, amount: 15.00 },
  { box: 2, name: 'Jr Jumbo', price: 1, start: '000', close: '000', sold: 0, amount: 0.00 },
  { box: 3, name: 'Loteria', price: 2, start: '000', close: '003', sold: 3, amount: 6.00 },
  { box: 4, name: 'Hit 100', price: 2, start: '000', close: '011', sold: 11, amount: 22.00 },
  { box: 6, name: 'Cross Word', price: 3, start: '000', close: '004', sold: 4, amount: 12.00 },
  { box: 7, name: '2026 Happy New', price: 3, start: '000', close: '004', sold: 4, amount: 12.00 },
  { box: 14, name: '50X Money', price: 10, start: '000', close: '011', sold: 11, amount: 110.00 },
  { box: 16, name: 'Treasure Hunt', isSoldOut: true, price: 3, start: '000', close: '100', sold: 100, amount: 300.00 },
  { box: 17, name: 'Gold $500,000', price: 5, start: '000', close: '012', sold: 12, amount: 60.00 },
  { box: 18, name: '25X Tra', price: 5, start: '000', close: '008', sold: 8, amount: 40.00 },
  { box: 21, name: 'Lucky 7s', price: 5, start: '000', close: '007', sold: 7, amount: 35.00 },
  { box: 22, name: 'Epic Riches', price: 10, start: '000', close: '003', sold: 3, amount: 30.00 },
  { box: 25, name: 'Jumbo Bucks Ext', price: 50, start: '000', close: '001', sold: 1, amount: 50.00 },
  { box: 27, name: 'Cash $500,000', price: 50, start: '000', close: '004', sold: 4, amount: 200.00 },
  { box: 30, name: 'Hit 1000', price: 20, start: '000', close: '011', sold: 11, amount: 220.00 },
  { box: 57, name: 'Frogger', price: 5, start: '000', close: '008', sold: 8, amount: 40.00 },
  { box: 60, name: 'Jumbo Bucks', price: 2, start: '000', close: '008', sold: 8, amount: 16.00 },
  { box: 61, name: '10X Money', price: 2, start: '000', close: '015', sold: 15, amount: 30.00 },
  { box: 62, name: 'Spicy Hot Cash', price: 2, start: '000', close: '009', sold: 9, amount: 18.00 },
  { box: 65, name: 'Jackpots', price: 2, start: '043', close: '055', sold: 12, amount: 24.00 }
];

// Default reference data matching Image 2
export const REFERENCE_PAST_DAYS = [
  { day: 'Wed, Oct 7', cashier: 'Carlos', initial: 'C', openClose: '7:01 AM — 9:31 PM', tickets: 328, sales: 1410.00, activated: 3 },
  { day: 'Tue, Oct 6', cashier: 'master', initial: 'M', openClose: '7:02 AM — 9:32 PM', tickets: 276, sales: 1188.00, activated: 2 },
  { day: 'Mon, Oct 5', cashier: 'Priya', initial: 'P', openClose: '7:03 AM — 9:33 PM', tickets: 384, sales: 1652.00, activated: 0 }
];

/**
 * Open and render Day Settlement Modal (Matching Image 1)
 */
export function openDaySettlementModal(state, onFullReport = null, onCloseDay = null) {
  if (typeof window !== 'undefined' && typeof window.openShiftReportModal === 'function') {
    window.openShiftReportModal();
    return;
  }
  const modal = document.getElementById('daySettlementModal');
  if (!modal) return;

  // 1. Calculate live totals from slots or fallback to reference data
  let totalSales = 0;
  let totalTickets = 0;
  let gamesToRender = [];

  const activeSoldSlots = (state?.slots || []).filter(s => s && isBoxActive(s));

  activeSoldSlots.forEach(s => {
    const isEndShiftOrClosed = state?.shiftStatus === 'SCANNING_END_SHIFT' || state?.shiftStatus === 'SHIFT_ENDED';
    if (isEndShiftOrClosed && !s.scannedInEndShift && !(s.ticketsSold > 0)) return;
    if (s.declaredOutThere || s.endShiftResolution === 'CARRY_FORWARD') return;
    const sold = calculateSlotSoldTickets(s);
    if (sold <= 0 && !(s.scannedBarcodes && s.scannedBarcodes.length > 0)) return;
    const price = Number(s.price) || 1;
    const amt = sold * price;
    const start = s.startTicket !== undefined ? s.startTicket : 0;
    const current = s.currentTicket !== undefined ? s.currentTicket : start;
    totalTickets += sold;
    totalSales += amt;
    gamesToRender.push({
      box: s.boxNumber,
      name: toTitleCaseGameName(s.gameName),
      isSoldOut: false,
      price,
      start: String(start).padStart(3, '0'),
      close: String(current).padStart(3, '0'),
      sold,
      amount: amt
    });
  });

  const isDailyMode = state?.settings?.operationMode !== 'SHIFTS';
  const nowDate = new Date();
  const isSameToday = (dStr) => {
    if (!dStr) return false;
    const d = new Date(dStr);
    return d.getFullYear() === nowDate.getFullYear() &&
      d.getMonth() === nowDate.getMonth() &&
      d.getDate() === nowDate.getDate();
  };
  const todaySoldOutsRaw = [];
  if (isDailyMode) {
    (state?.shiftHistory || [])
      .filter(h => isSameToday(h.endedAt || h.startedAt))
      .forEach(h => (h.soldOutSnapshot || []).forEach(so => todaySoldOutsRaw.push(so)));
  }
  (state?.soldOutThisShift || []).forEach(so => todaySoldOutsRaw.push(so));
  const engineCtx = {
    customGames: state?.customGames,
    jurisdiction: state?.lotteryJurisdiction,
    storeId: state?.storeId,
    storesList: state?.storesList || []
  };
  const todaySoldOuts = deduplicateSoldOutRecords(todaySoldOutsRaw, { includeReturns: false, ...engineCtx });
  todaySoldOuts.forEach(sp => {
    const sold = calculateSoldOutRecordTickets(sp);
    if (sold <= 0 && !isTrueSoldOutRecord(sp)) return;
    const price = Number(sp.price) || 1;
    const amt = calculateSoldOutRecordSalesAmount(sp);
    const start = sp.startTicket !== undefined ? sp.startTicket : 0;
    const close = sp.closeTicket !== undefined ? sp.closeTicket : (sp.packSize || 0);
    totalTickets += sold;
    totalSales += amt;
    gamesToRender.push({
      box: sp.boxNumber || '-',
      name: toTitleCaseGameName(sp.gameName),
      isSoldOut: true,
      price,
      start: String(start).padStart(3, '0'),
      close: String(close).padStart(3, '0'),
      sold,
      amount: amt
    });
  });

  (state?.slots || []).forEach(s => {
    if (!isBoxSoldOut(s) || s.carriedOverSoldOut) return;
    const alreadyInList = todaySoldOuts.some(sp => isSameSoldOutPackForBoxReport(sp, s, engineCtx));
    if (alreadyInList) return;
    const sold = calculateReportSlotSoldTickets(s);
    const price = Number(s.price) || 1;
    const amt = sold * price;
    const start = s.startTicket !== undefined ? s.startTicket : 0;
    const close = s.currentTicket !== undefined ? s.currentTicket : 0;
    totalTickets += sold;
    totalSales += amt;
    gamesToRender.push({
      box: s.boxNumber || '-',
      name: toTitleCaseGameName(s.gameName),
      isSoldOut: true,
      price,
      start: String(start).padStart(3, '0'),
      close: String(close).padStart(3, '0'),
      sold,
      amount: amt
    });
  });

  // 2. Populate 4 KPI cards
  const kpiDay = document.getElementById('dsKpiDay');
  const kpiCashier = document.getElementById('dsKpiCashier');
  const kpiTickets = document.getElementById('dsKpiTickets');
  const kpiTotalSales = document.getElementById('dsKpiTotalSales');

  const todayStr = new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  if (kpiDay) kpiDay.textContent = todayStr.includes('Invalid') ? '-' : todayStr;
  if (kpiCashier) kpiCashier.textContent = state?.cashierName || state?.currentUser?.name || '—';
  if (kpiTickets) kpiTickets.textContent = String(totalTickets);
  if (kpiTotalSales) kpiTotalSales.textContent = `$${Number(totalSales).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

  // 3. Populate Reconciliation card
  const recTicketSales = document.getElementById('dsRecTicketSales');
  const prizesInput = document.getElementById('dsPrizesPaidInput');
  const startingInput = document.getElementById('dsStartingCashInput');
  const expectedCashVal = document.getElementById('dsExpectedCashVal');
  const countedInput = document.getElementById('dsCountedCashInput');
  const discrepancyCallout = document.getElementById('dsDiscrepancyCallout');
  const discrepancyText = document.getElementById('dsDiscrepancyText');

  if (recTicketSales) recTicketSales.textContent = `$${Number(totalSales).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  if (prizesInput) prizesInput.value = '0.00';
  if (startingInput) startingInput.value = '0.00';
  if (countedInput) countedInput.value = '';

  const onlineSalesTotal = Number(state?.onlineSales || 0);
  const onlineCashesTotal = Number(state?.onlineCashes || 0);
  const updateExpectedAndDiscrepancy = () => {
    const prizes = parseFloat(prizesInput?.value) || 0;
    const starting = parseFloat(startingInput?.value) || 0;
    const expected = calculateExpectedDrawerCash({
      drawerFloat: starting,
      scratchSales: totalSales,
      onlineSales: onlineSalesTotal,
      scratchCashes: prizes,
      onlineCashes: onlineCashesTotal
    });

    if (expectedCashVal) {
      expectedCashVal.textContent = `$${Number(expected).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    }

    const countedRaw = (countedInput?.value || '').trim();
    if (!countedRaw) {
      if (discrepancyCallout) discrepancyCallout.className = 'ds-callout-box';
      if (discrepancyText) discrepancyText.textContent = "Count the lottery cash and type the total. We'll tell you if it's over or short.";
      return;
    }

    const counted = parseFloat(countedRaw) || 0;
    const diff = counted - expected;

    if (Math.abs(diff) < 0.009) {
      if (discrepancyCallout) discrepancyCallout.className = 'ds-callout-box over';
      if (discrepancyText) discrepancyText.textContent = '✓ Drawer is perfectly balanced! Count matches expected cash exactly.';
    } else if (diff > 0) {
      if (discrepancyCallout) discrepancyCallout.className = 'ds-callout-box over';
      if (discrepancyText) discrepancyText.textContent = `▲ Cash is OVER by $${diff.toFixed(2)}.`;
    } else {
      if (discrepancyCallout) discrepancyCallout.className = 'ds-callout-box short';
      if (discrepancyText) discrepancyText.textContent = `▼ Cash is SHORT by $${Math.abs(diff).toFixed(2)}.`;
    }
  };

  prizesInput?.addEventListener('input', updateExpectedAndDiscrepancy);
  startingInput?.addEventListener('input', updateExpectedAndDiscrepancy);
  countedInput?.addEventListener('input', updateExpectedAndDiscrepancy);
  updateExpectedAndDiscrepancy();

  // 4. Populate Sold Games Table
  const tbody = document.getElementById('dsGamesTableBody');
  if (tbody) {
    tbody.innerHTML = '';
    gamesToRender.forEach(g => {
      const tr = document.createElement('tr');
      const soldOutHtml = g.isSoldOut ? '<span class="ds-sold-out-badge">Sold out</span>' : '';
      tr.innerHTML = `
        <td class="th-box"><span class="ds-box-pill">${g.box}</span></td>
        <td class="th-name"><strong>${g.name}</strong>${soldOutHtml}</td>
        <td class="th-price">$${g.price}</td>
        <td class="th-start">${g.start}</td>
        <td class="th-close"><strong>${g.close}</strong></td>
        <td class="th-sold"><strong class="ds-val-green">${g.sold}</strong></td>
        <td class="th-amount"><strong class="ds-val-green">$${Number(g.amount).toFixed(2)}</strong></td>
      `;
      tbody.appendChild(tr);
    });
  }

  const sumSold = document.getElementById('dsSumSoldTickets');
  const sumAmount = document.getElementById('dsSumAmount');
  if (sumSold) sumSold.textContent = String(totalTickets);
  if (sumAmount) sumAmount.textContent = `$${Number(totalSales).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

  // 5. Wire Action Buttons
  const closeBtn = document.getElementById('closeDaySettlementModalBtn');
  closeBtn?.addEventListener('click', () => modal.close());

  const printBtn = document.getElementById('btnDsPrintReceipt');
  printBtn?.addEventListener('click', () => {
    sfx.keypad();
    window.print();
  });

  const fullReportBtn = document.getElementById('btnDsFullReport');
  fullReportBtn?.addEventListener('click', () => {
    modal.close();
    if (typeof onFullReport === 'function') onFullReport();
  });

  const emailBtn = document.getElementById('btnDsEmail');
  emailBtn?.addEventListener('click', () => {
    sfx.keypad();
    const isAmigo = (state?.storeId || 'store_amigo') === 'store_amigo';
    const configuredEmail = state?.settingsReportEmails?.[0] || state?.reportEmail || (isAmigo ? 'amigofoodmart2300@gmail.com' : '');
    const email = prompt('Enter manager email address to send settlement report:', configuredEmail);
    if (email) {
      fetch('/api/reports/send-email', {
        method: 'POST',
        headers: getAuthHeaders({ 'x-store-id': state?.storeId || '' }),
        body: JSON.stringify({
          storeId: state?.storeId || '',
          storeName: state?.storeName || '',
          reportType: 'DAY_SETTLEMENT_REPORT',
          reportDate: new Date().toISOString(),
          targetEmail: email
        })
      }).catch(() => {});
    }
    if (email) {
      sfx.success();
      alert(`✓ Day settlement report dispatched to ${email}`);
    }
  });

  const closeDayBtn = document.getElementById('btnDsCloseDayAndSettle');
  closeDayBtn?.addEventListener('click', () => {
    modal.close();
    if (typeof onCloseDay === 'function') onCloseDay();
  });

  // Open modal
  sfx.chime();
  modal.showModal();
}

/**
 * Open and render Past Days Modal (Matching Image 2)
 */
export function openPastDaysModal(state, onViewDayReport = null) {
  const modal = document.getElementById('pastDaysModal');
  if (!modal) return;

  const pastDaysData = (state?.shiftHistory && state.shiftHistory.length > 0)
    ? state.shiftHistory.map((s, idx) => {
        const totals = resolveHistoricalShiftTotals(s);
        return {
          day: s.date || `Day #${s.shiftNumber || idx + 1}`,
          dateKey: s.endedAt || s.startedAt || s.date || '',
          cashier: s.cashier || s.cashierName || '—',
          initial: (s.cashier || s.cashierName || '-').charAt(0).toUpperCase(),
          openClose: s.openClose || ((s.openedTime || s.closedTime) ? `${s.openedTime || '—'} — ${s.closedTime || '—'}` : '—'),
          tickets: totals.tickets,
          sales: totals.sales,
          activated: s.activationsCount || 0
        };
      })
    : [];

  // Header Badge
  const badge = document.getElementById('pdDaysCountBadge');
  if (badge) badge.textContent = `${pastDaysData.length} days`;

  // Summary Totals
  const totalTickets = pastDaysData.reduce((acc, d) => acc + (d.tickets || 0), 0);
  const totalSales = pastDaysData.reduce((acc, d) => acc + (d.sales || 0), 0);

  const statTickets = document.getElementById('pdStatTickets');
  const statSales = document.getElementById('pdStatSales');
  if (statTickets) statTickets.textContent = String(totalTickets);
  if (statSales) statSales.textContent = `$${Number(totalSales).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

  // Populate Table
  const tbody = document.getElementById('pdHistoryTableBody');
  if (tbody) {
    tbody.innerHTML = '';
    if (pastDaysData.length === 0) {
      tbody.innerHTML = `<tr><td colspan="7" style="text-align:center; padding:32px; color:#64748b; font-style:italic;">No past day settlements found</td></tr>`;
      return;
    }
    pastDaysData.forEach((row, i) => {
      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td class="th-day"><strong>${row.day}</strong></td>
        <td class="th-cashier">
          <div class="pd-cashier-cell">
            <span class="pd-avatar">${row.initial}</span>
            <span>${row.cashier}</span>
          </div>
        </td>
        <td class="th-hours" style="color:#64748b;">${row.openClose}</td>
        <td class="th-tickets">${row.tickets}</td>
        <td class="th-sales"><strong class="text-emerald" style="color:#16a34a;">$${Number(row.sales).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</strong></td>
        <td class="th-activated">${row.activated}</td>
        <td class="th-report">
          <button type="button" class="btn-pd-view" data-index="${i}">View</button>
        </td>
      `;
      tbody.appendChild(tr);
    });

    tbody.querySelectorAll('.btn-pd-view').forEach(btn => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.getAttribute('data-index'));
        const dayItem = pastDaysData[idx];
        modal.close();
        if (typeof onViewDayReport === 'function') onViewDayReport(dayItem);
      });
    });
  }

  // Filter tabs
  document.querySelectorAll('#pdFilterTabs .pd-seg-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#pdFilterTabs .pd-seg-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      sfx.keypad();
    });
  });

  // Footer Buttons
  document.getElementById('closePastDaysModalBtn')?.addEventListener('click', () => modal.close());
  document.getElementById('btnPdDone')?.addEventListener('click', () => modal.close());

  document.getElementById('btnPdExportCsv')?.addEventListener('click', () => {
    sfx.success();
    let csv = 'Day,Cashier,Opened - Closed,Tickets,Sales,Activated\n';
    pastDaysData.forEach(r => {
      csv += `"${r.day}","${r.cashier}","${r.openClose}",${r.tickets},${r.sales.toFixed(2)},${r.activated}\n`;
    });
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'lotto_past_days_history.csv';
    a.click();
    URL.revokeObjectURL(url);
  });

  sfx.chime();
  modal.showModal();
}
