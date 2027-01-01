// History & Past Days Screen Data Model & Reconciler
// Matches LottoTrack Reference UI Specification

import { isSameBusinessDay, getCorrectionsForShift, getPutBackSoldOuts, getPutBackOvercount } from './dayReportData.js';
import {
  calculateSlotSoldTickets,
  calculateSoldOutRecordTickets,
  calculateSoldOutRecordSalesAmount,
  calculateReportSlotSoldTickets,
  resolveHistoricalShiftTotals,
  isBoxActive,
  isBoxSoldOut,
  isBoxEmpty,
  getDispenserBoxCounts,
  isPackNumberMatch,
  isStrictPackCollision,
  getShiftRemovedCount
} from './data.js';
import { resolveStoreLotteryEngine, matchStoreLotteryPack, deduplicateSoldOutRecords, isTrueSoldOutRecord, isSameSoldOutPackForBoxReport } from './lotteryEngine.js';

export const REFERENCE_HISTORY_DAYS = [
  {
    id: 'day_14',
    date: 'Thu, Oct 8',
    dateShort: 'Today',
    openClose: '7:02 AM — 9:41 PM',
    closedBy: 'master',
    tickets: 248,
    sales: 1237.00,
    isToday: true,
    soldOutCount: 1,
    newPacksCount: 0
  },
  {
    id: 'day_13',
    date: 'Wed, Oct 7',
    dateShort: 'Oct 7',
    openClose: '7:01 AM — 9:31 PM',
    closedBy: 'Priya',
    tickets: 324,
    sales: 1450.00,
    isToday: false,
    soldOutCount: 0,
    newPacksCount: 2
  },
  {
    id: 'day_12',
    date: 'Tue, Oct 6',
    dateShort: 'Oct 6',
    openClose: '7:02 AM — 9:32 PM',
    closedBy: 'Carlos',
    tickets: 276,
    sales: 1180.00,
    isToday: false,
    soldOutCount: 0,
    newPacksCount: 2
  },
  {
    id: 'day_11',
    date: 'Mon, Oct 5',
    dateShort: 'Oct 5',
    openClose: '7:00 AM — 9:33 PM',
    closedBy: 'master',
    tickets: 384,
    sales: 1658.00,
    isToday: false,
    soldOutCount: 2,
    newPacksCount: 0
  },
  {
    id: 'day_10',
    date: 'Sun, Oct 4',
    dateShort: 'Oct 4',
    openClose: '7:01 AM — 9:34 PM',
    closedBy: 'Priya',
    tickets: 443,
    sales: 1904.00,
    isToday: false,
    soldOutCount: 0,
    newPacksCount: 0
  },
  {
    id: 'day_9',
    date: 'Sat, Oct 3',
    dateShort: 'Oct 3',
    openClose: '7:00 AM — 9:35 PM',
    closedBy: 'Carlos',
    tickets: 287,
    sales: 1282.00,
    isToday: false,
    soldOutCount: 0,
    newPacksCount: 3
  },
  {
    id: 'day_8',
    date: 'Fri, Oct 2',
    dateShort: 'Oct 2',
    openClose: '7:00 AM — 9:36 PM',
    closedBy: 'master',
    tickets: 233,
    sales: 1096.00,
    isToday: false,
    soldOutCount: 1,
    newPacksCount: 0
  },
  {
    id: 'day_7',
    date: 'Thu, Oct 1',
    dateShort: 'Oct 1',
    openClose: '7:01 AM — 9:37 PM',
    closedBy: 'Priya',
    tickets: 297,
    sales: 1270.00,
    isToday: false,
    soldOutCount: 0,
    newPacksCount: 4
  },
  {
    id: 'day_6',
    date: 'Wed, Sep 30',
    dateShort: 'Sep 30',
    openClose: '7:02 AM — 9:38 PM',
    closedBy: 'Carlos',
    tickets: 323,
    sales: 1388.00,
    isToday: false,
    soldOutCount: 0,
    newPacksCount: 0
  },
  {
    id: 'day_5',
    date: 'Tue, Sep 29',
    dateShort: 'Sep 29',
    openClose: '7:00 AM — 9:39 PM',
    closedBy: 'master',
    tickets: 349,
    sales: 1502.00,
    isToday: false,
    soldOutCount: 2,
    newPacksCount: 3
  },
  {
    id: 'day_4',
    date: 'Mon, Sep 28',
    dateShort: 'Sep 28',
    openClose: '7:01 AM — 9:40 PM',
    closedBy: 'Priya',
    tickets: 412,
    sales: 1744.00,
    isToday: false,
    soldOutCount: 0,
    newPacksCount: 0
  },
  {
    id: 'day_3',
    date: 'Sun, Sep 27',
    dateShort: 'Sep 27',
    openClose: '7:01 AM — 9:41 PM',
    closedBy: 'Carlos',
    tickets: 468,
    sales: 2011.00,
    isToday: false,
    soldOutCount: 0,
    newPacksCount: 0
  },
  {
    id: 'day_2',
    date: 'Sat, Sep 26',
    dateShort: 'Sep 26',
    openClose: '7:00 AM — 9:42 PM',
    closedBy: 'master',
    tickets: 350,
    sales: 1290.00,
    isToday: false,
    soldOutCount: 1,
    newPacksCount: 2
  },
  {
    id: 'day_1',
    date: 'Fri, Sep 25',
    dateShort: 'Sep 25',
    openClose: '7:01 AM — 9:43 PM',
    closedBy: 'Priya',
    tickets: 297,
    sales: 1154.00,
    isToday: false,
    soldOutCount: 0,
    newPacksCount: 1
  }
];

export const REFERENCE_CLOSED_SHIFTS = [
  {
    id: 'shift_13',
    shift: '#13',
    shiftNumber: 13,
    date: 'Sat, Oct 18',
    day: 'Sat, Oct 18',
    salesperson: 'Rosa',
    employee: 'Rosa',
    started: '7:02 AM',
    closed: '3:00 PM',
    openClose: '7:02 AM — 3:00 PM',
    tickets: 214,
    sales: 1284.00,
    email: '—',
    emailStatus: 'none',
    version: 'Final v1',
    versionBadge: 'final'
  },
  {
    id: 'shift_12',
    shift: '#12',
    shiftNumber: 12,
    date: 'Fri, Oct 17',
    day: 'Fri, Oct 17',
    salesperson: 'Daniel',
    employee: 'Daniel',
    started: '3:04 PM',
    closed: '10:05 PM',
    openClose: '3:04 PM — 10:05 PM',
    tickets: 251,
    sales: 1512.00,
    email: '—',
    emailStatus: 'none',
    version: 'Final v1',
    versionBadge: 'final'
  },
  {
    id: 'shift_11',
    shift: '#11',
    shiftNumber: 11,
    date: 'Fri, Oct 17',
    day: 'Fri, Oct 17',
    salesperson: 'Rosa',
    employee: 'Rosa',
    started: '7:00 AM',
    closed: '3:01 PM',
    openClose: '7:00 AM — 3:01 PM',
    tickets: 198,
    sales: 1173.00,
    email: '—',
    emailStatus: 'none',
    version: 'Final v1',
    versionBadge: 'final'
  },
  {
    id: 'shift_10',
    shift: '#10',
    shiftNumber: 10,
    date: 'Thu, Oct 16',
    day: 'Thu, Oct 16',
    salesperson: 'Daniel',
    employee: 'Daniel',
    started: '3:02 PM',
    closed: '10:02 PM',
    openClose: '3:02 PM — 10:02 PM',
    tickets: 233,
    sales: 1396.00,
    email: '—',
    emailStatus: 'none',
    version: 'Final v1',
    versionBadge: 'final'
  },
  {
    id: 'shift_9',
    shift: '#9',
    shiftNumber: 9,
    date: 'Thu, Oct 16',
    day: 'Thu, Oct 16',
    salesperson: 'Rosa',
    employee: 'Rosa',
    started: '7:05 AM',
    closed: '3:00 PM',
    openClose: '7:05 AM — 3:00 PM',
    tickets: 176,
    sales: 1045.00,
    email: '—',
    emailStatus: 'none',
    version: 'Final v1',
    versionBadge: 'final'
  },
  {
    id: 'shift_8',
    shift: '#8',
    shiftNumber: 8,
    date: 'Wed, Oct 15',
    day: 'Wed, Oct 15',
    salesperson: 'Daniel',
    employee: 'Daniel',
    started: '3:00 PM',
    closed: '10:04 PM',
    openClose: '3:00 PM — 10:04 PM',
    tickets: 240,
    sales: 1420.00,
    email: '—',
    emailStatus: 'none',
    version: 'Final v1',
    versionBadge: 'final'
  },
  {
    id: 'shift_7',
    shift: '#7',
    shiftNumber: 7,
    date: 'Wed, Oct 15',
    day: 'Wed, Oct 15',
    salesperson: 'Rosa',
    employee: 'Rosa',
    started: '7:01 AM',
    closed: '3:02 PM',
    openClose: '7:01 AM — 3:02 PM',
    tickets: 187,
    sales: 1098.00,
    email: '—',
    emailStatus: 'none',
    version: 'Final v1',
    versionBadge: 'final'
  },
  {
    id: 'shift_6',
    shift: '#6',
    shiftNumber: 6,
    date: 'Tue, Oct 14',
    day: 'Tue, Oct 14',
    salesperson: 'Daniel',
    employee: 'Daniel',
    started: '3:03 PM',
    closed: '10:00 PM',
    openClose: '3:03 PM — 10:00 PM',
    tickets: 228,
    sales: 1331.00,
    email: '—',
    emailStatus: 'none',
    version: 'Final v1',
    versionBadge: 'final'
  },
  {
    id: 'shift_5',
    shift: '#5',
    shiftNumber: 5,
    date: 'Tue, Oct 14',
    day: 'Tue, Oct 14',
    salesperson: 'Rosa',
    employee: 'Rosa',
    started: '7:00 AM',
    closed: '3:01 PM',
    openClose: '7:00 AM — 3:01 PM',
    tickets: 185,
    sales: 1105.00,
    email: '—',
    emailStatus: 'none',
    version: 'Final v1',
    versionBadge: 'final'
  }
];

function buildCurrentClosedShiftRecord(state) {
  if (!state || state.shiftStatus !== 'SHIFT_ENDED' || state.dataCleared) return null;
  const slots = Array.isArray(state.slots) ? state.slots : [];
  const eng = resolveStoreLotteryEngine({
    customGames: state.customGames,
    jurisdiction: state.lotteryJurisdiction,
    storeId: state.storeId,
    storesList: state.storesList || []
  });
  const jur = eng.ok ? eng.jurisdiction : (state.lotteryJurisdiction || null);

  let totalSold = 0;
  let totalRevenue = 0;
  const corrsToday = getCorrectionsForShift(state, { startedAt: state.shiftStartedAt, endedAt: state.shiftEndedAt });
  const findShiftCorr = (boxNum, packNum, isFbs = false) => corrsToday.find(c => {
    const cFbs = Boolean(c.isFullBookSale || String(c.boxNumber ?? c.box ?? '').trim() === '—');
    if (isFbs || cFbs) return isFbs && cFbs && (!packNum || !c.packNumber || isPackNumberMatch(packNum, c.origPackNumber || c.packNumber));
    if (Number(c.boxNumber ?? c.box) !== Number(boxNum)) return false;
    return (!c.origPackNumber && !c.packNumber) || !packNum || isPackNumberMatch(packNum, c.origPackNumber || c.packNumber) || isPackNumberMatch(packNum, c.newPackNumber || c.packNumber);
  }) || null;

  slots.forEach(s => {
    if (isBoxActive(s)) {
      if (s.declaredOutThere || s.endShiftResolution === 'CARRY_FORWARD') return;
      const corr = findShiftCorr(s.boxNumber, s.packNumber, false);
      if (corr) {
        const cSold = Number(corr.newSold ?? 0);
        const cAmt = Number(corr.newAmount ?? (cSold * (Number(corr.newPrice ?? s.price) || 0)));
        totalSold += cSold;
        totalRevenue += cAmt;
      } else {
        const isCountable = Boolean(s.scannedInEndShift) || (s.scannedInEndShift !== false && s.ticketsSold !== undefined && s.ticketsSold > 0);
        const sold = isCountable ? calculateSlotSoldTickets(s, null, null, { ...eng, jurisdiction: jur, storeId: state.storeId }) : 0;
        totalSold += sold;
        totalRevenue += sold * (Number(s.price) || 0);
      }
    }
  });

  const dedupedSoldOut = deduplicateSoldOutRecords(state.soldOutThisShift || [], {
    includeReturns: true,
    customGames: state.customGames,
    jurisdiction: jur,
    storeId: state.storeId,
    storesList: state.storesList || []
  });
  dedupedSoldOut.forEach(so => {
    const corr = findShiftCorr(so.isFullBookSale ? '—' : so.boxNumber, so.packNumber, Boolean(so.isFullBookSale));
    if (corr) {
      totalSold += Number(corr.newSold ?? 0);
      totalRevenue += Number(corr.newAmount ?? 0);
    } else {
      const sold = calculateSoldOutRecordTickets(so, { ...eng, jurisdiction: jur, storeId: state.storeId });
      const amt = calculateSoldOutRecordSalesAmount(so, { ...eng, jurisdiction: jur, storeId: state.storeId });
      totalSold += sold;
      totalRevenue += amt;
    }
  });

  slots.forEach(s => {
    if (!isBoxSoldOut(s) || s.carriedOverSoldOut) return;
    const alreadyListed = dedupedSoldOut.some(so =>
      isSameSoldOutPackForBoxReport(so, s, {
        customGames: state.customGames,
        jurisdiction: jur,
        storeId: state.storeId,
        storesList: state.storesList || []
      })
    );
    if (!alreadyListed) {
      const corr = findShiftCorr(s.boxNumber, s.packNumber, false);
      if (corr) {
        totalSold += Number(corr.newSold ?? 0);
        totalRevenue += Number(corr.newAmount ?? 0);
      } else {
        const sold = calculateReportSlotSoldTickets(s, { ...eng, jurisdiction: jur, storeId: state.storeId });
        totalSold += sold;
        totalRevenue += sold * (Number(s.price) || 0);
      }
    }
  });

  const hasActivity = (
    totalSold > 0 ||
    totalRevenue > 0 ||
    dedupedSoldOut.length > 0 ||
    slots.some(s => isBoxActive(s) || (isBoxSoldOut(s) && !s.carriedOverSoldOut)) ||
    Number(state.onlineSales || 0) > 0 ||
    Number(state.cashes || 0) > 0
  );
  if (!hasActivity) return null;

  const shiftNum = state.shiftNumber || 1;
  return {
    id: `live_closed_shift_${shiftNum}`,
    shiftNumber: shiftNum,
    cashier: state.cashierName,
    startedAt: state.shiftStartedAt || state.shiftEndedAt || new Date().toISOString(),
    endedAt: state.shiftEndedAt || new Date().toISOString(),
    totalTicketsSold: totalSold,
    totalSalesRevenue: totalRevenue,
    cashes: Number(state.cashes || 0),
    onlineSales: Number(state.onlineSales || 0),
    onlineCashes: Number(state.onlineCashes || 0),
    drawerFloat: Number(state.drawerFloat || 0),
    activationsCount: slots.filter(s => isBoxActive(s) && s.activatedThisShift).length,
    openingActiveCount: typeof state.shiftOpeningActiveCount === 'number'
      ? Number(state.shiftOpeningActiveCount)
      : slots.filter(s => (isBoxActive(s) || (isBoxSoldOut(s) && !s.carriedOverSoldOut)) && !s.activatedThisShift).length,
    inStockSafeCount: Array.isArray(state.inStockInventory) ? state.inStockInventory.length : 0,
    removedCount: getShiftRemovedCount(state),
    emptySlotsCount: getDispenserBoxCounts(state, state.storeId, state.storesList || []).empty,
    slotsSnapshot: JSON.parse(JSON.stringify(slots.map(s => (isBoxSoldOut(s) && !s.carriedOverSoldOut) ? { ...s, ticketsSold: calculateReportSlotSoldTickets(s, { ...eng, jurisdiction: jur, storeId: state.storeId }) } : s))),
    soldOutSnapshot: JSON.parse(JSON.stringify(dedupedSoldOut.map(so => ({ ...so, ticketsSold: calculateSoldOutRecordTickets(so, { ...eng, jurisdiction: jur, storeId: state.storeId }), salesAmount: calculateSoldOutRecordSalesAmount(so, { ...eng, jurisdiction: jur, storeId: state.storeId }) })))),
    storeName: state.storeName || '',
    storeAddress: state.storeAddress || '',
    storeId: state.storeId || null,
    reportEmail: Array.isArray(state.settingsReportEmails) ? (state.settingsReportEmails[0] || '') : (state.reportEmail || state.settings?.targetEmails || ''),
    lotteryJurisdiction: state.lotteryJurisdiction || null,
    isDayClose: state.settings?.operationMode !== 'SHIFTS',
    scanDays: state.scanDays || null,
    isCurrentClosedShift: true
  };
}

/** Saved-report lists show the newest report on top: by date and time, never by shift number. Display order only, the given list is not changed. */
export function sortReportsNewestFirst(reports) {
  const ms = (v) => new Date(v || 0).getTime() || 0;
  const closed = (r) => ms(r?.shiftTimes?.endedAt || r?.endedAt || r?.shiftTimes?.startedAt || r?.startedAt || r?.dateKey);
  const opened = (r) => ms(r?.shiftTimes?.startedAt || r?.startedAt);
  return [...(reports || [])].sort((a, b) => closed(b) - closed(a) || opened(b) - opened(a));
}

export function getHistoryScreenData(state) {
  const rawHistory = Array.isArray(state?.shiftHistory) ? [...state.shiftHistory] : [];
  const currentClosed = buildCurrentClosedShiftRecord(state);
  if (currentClosed) {
    const alreadyArchived = rawHistory.some(h =>
      h && Number(h.shiftNumber) === Number(currentClosed.shiftNumber) &&
      (!state.shiftStartedAt || h.startedAt === state.shiftStartedAt)
    );
    if (!alreadyArchived) {
      rawHistory.unshift(currentClosed);
    }
  }

  if (rawHistory.length === 0) {
    return {
      kpis: {
        totalSales: 0,
        daysCount: 0,
        ticketsSold: 0,
        dailyAverage: 0,
        bestDayAmount: 0,
        bestDayDate: '—',
        closedShiftsCount: 0,
        closedShiftsDays: '0 days',
        correctedReportsCount: 0,
        correctedReportsSub: 'none'
      },
      chart: {
        days: [],
        maxSales: 0
      },
      days: [],
      shifts: []
    };
  }

  // Map real shift history records (preserving snapshots and financial metadata for modal/day drilldown)
  const shifts = rawHistory.map((h, i) => {
    const shiftNum = h.shiftNumber !== undefined ? h.shiftNumber : (rawHistory.length - i);
    const d = new Date(h.endedAt || h.startedAt || Date.now());
    const dateStr = h.date || d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
    const startStr = h.startedAt ? new Date(h.startedAt).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) : (h.started || '—');
    const closeStr = h.endedAt ? new Date(h.endedAt).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) : (h.closed || '—');
    const person = h.cashier || h.cashierName || h.employee || state?.cashierName || 'Clerk';
    const { tickets, sales } = resolveHistoricalShiftTotals(h);

    return {
      id: h.id || `live_shift_${shiftNum}_${h.endedAt || h.startedAt || i}`,
      shift: `#${shiftNum}`,
      shiftNumber: shiftNum,
      date: dateStr,
      day: dateStr,
      salesperson: person,
      employee: person,
      started: startStr,
      closed: closeStr,
      openClose: h.openClose || `${startStr} — ${closeStr}`,
      tickets,
      sales,
      email: h.emailStatus === 'sent'
        ? 'Emailed'
        : (h.emailStatus === 'failed'
          ? 'Email failed - Retry'
          : (h.emailStatus === 'not_configured' ? 'Email not set up' : (h.emailStatus === 'queued' ? 'Email queued' : '—'))),
      emailStatus: h.emailStatus || 'none',
      version: h.version || 'Final v1',
      versionBadge: h.versionBadge || 'final',
      slotsSnapshot: Array.isArray(h.slotsSnapshot) ? h.slotsSnapshot : null,
      soldOutSnapshot: Array.isArray(h.soldOutSnapshot) ? h.soldOutSnapshot : null,
      cashes: h.cashes,
      onlineSales: h.onlineSales,
      onlineCashes: h.onlineCashes,
      drawerFloat: h.drawerFloat,
      activationsCount: h.activationsCount,
      openingActiveCount: h.openingActiveCount,
      inStockSafeCount: h.inStockSafeCount,
      removedCount: h.removedCount,
      emptySlotsCount: h.emptySlotsCount,
      storeName: (h.storeName !== 'ADMIN STORE' && h.storeName) || state?.storeName || '',
      storeAddress: (h.storeName !== 'ADMIN STORE' && h.storeAddress) || state?.storeAddress || '',
      storeId: h.storeId || state?.storeId || null,
      reportEmail: h.reportEmail || state?.settingsReportEmails?.[0] || state?.reportEmail || '',
      lotteryJurisdiction: h.lotteryJurisdiction || state?.lotteryJurisdiction || null,
      isDayClose: Boolean(h.isDayClose),
      scanDays: h.scanDays || null,
      shiftTimes: { startedAt: h.startedAt, endedAt: h.endedAt }
    };
  });

  // Totals count a book that was put back after a mistaken Sold Out once; each closed shift's own line stays as saved
  const putBacks = getPutBackSoldOuts(state);
  const over = getPutBackOvercount(shifts, putBacks);
  const totalSales = shifts.reduce((acc, s) => acc + (Number(s.sales) || 0), 0) - over.sales;
  const ticketsSold = shifts.reduce((acc, s) => acc + (Number(s.tickets) || 0), 0) - over.tickets;
  const closedShiftsCount = shifts.length;

  // Group by day for charts and day metrics
  const dayMap = new Map();
  shifts.forEach(s => {
    const dKey = s.date || s.day;
    if (!dayMap.has(dKey)) {
      dayMap.set(dKey, {
        id: `day_${dKey}`,
        date: dKey,
        dateShort: dKey,
        openClose: s.openClose || `${s.started} — ${s.closed}`,
        closedBy: s.salesperson,
        tickets: 0,
        sales: 0,
        isToday: isSameBusinessDay(dKey, new Date()),
        soldOutCount: 0,
        newPacksCount: 0
      });
    }
    const dayObj = dayMap.get(dKey);
    const shiftOver = getPutBackOvercount([s], putBacks);
    dayObj.tickets += s.tickets - shiftOver.tickets;
    dayObj.sales += s.sales - shiftOver.sales;
    dayObj.newPacksCount += Number(s.activationsCount || 0);
    if (Array.isArray(s.soldOutSnapshot)) {
      const uniqueSnapSoldOut = deduplicateSoldOutRecords(s.soldOutSnapshot, {
        includeReturns: false,
        customGames: state?.customGames,
        jurisdiction: s.lotteryJurisdiction || state?.lotteryJurisdiction || null,
        storeId: s.storeId || state?.storeId || null,
        storesList: state?.storesList || []
      });
      dayObj.soldOutCount += uniqueSnapSoldOut.filter(so => isTrueSoldOutRecord(so) && !putBacks.has(so)).length;
    }
  });

  const days = Array.from(dayMap.values());
  const daysCount = days.length;
  const dailyAverage = daysCount > 0 ? (totalSales / daysCount) : 0;

  let bestDayAmount = 0;
  let bestDayDate = '—';
  days.forEach(d => {
    if (d.sales > bestDayAmount) {
      bestDayAmount = d.sales;
      bestDayDate = d.date;
    }
  });

  const chartDays = [...days].reverse();
  const maxSales = Math.max(1, ...chartDays.map(d => d.sales || 0));

  const corrCount = Array.isArray(state?.dayReportCorrections) && state.dayReportCorrections.length > 0
    ? state.dayReportCorrections.length
    : (state?.dayReportCorrection ? 1 : 0);

  return {
    kpis: {
      totalSales,
      daysCount,
      ticketsSold,
      dailyAverage: Math.round(dailyAverage),
      bestDayAmount,
      bestDayDate,
      closedShiftsCount,
      closedShiftsDays: `${daysCount} day${daysCount === 1 ? '' : 's'}`,
      correctedReportsCount: corrCount,
      correctedReportsSub: corrCount > 0 ? 'original kept' : 'none'
    },
    chart: {
      days: chartDays,
      maxSales
    },
    days,
    shifts
  };
}

export function getDailyReportData(state, selectedDate = 'Today') {
  const { shifts } = getHistoryScreenData(state);
  const normDate = (selectedDate || 'Today').trim();

  const isMatching = (s) => {
    const sDate = s.date || s.day || '';
    if (normDate.toLowerCase() === 'today') {
      return isSameBusinessDay(sDate, new Date()) || sDate.toLowerCase().includes('today') || (s.id && String(s.id).startsWith('live_'));
    }
    return isSameBusinessDay(sDate, normDate);
  };

  const filtered = shifts.filter(isMatching);

  const over = getPutBackOvercount(filtered, getPutBackSoldOuts(state));
  const totalTickets = filtered.reduce((acc, s) => acc + (Number(s.tickets) || 0), 0) - over.tickets;
  const totalSales = filtered.reduce((acc, s) => acc + (Number(s.sales) || 0), 0) - over.sales;
  const closedCount = filtered.length;

  return {
    date: selectedDate,
    dateLabel: selectedDate,
    totalSales,
    totalTickets,
    closedCount,
    shifts: filtered
  };
}

