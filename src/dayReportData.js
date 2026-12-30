// Official Georgia Lottery Retailer Day Report Data Model
// Exact Match to LT System Software Georgia Lottery Specification
import {
  calculateSlotSoldTickets,
  calculateSoldOutRecordTickets,
  calculateSoldOutRecordSalesAmount,
  calculateReportSlotSoldTickets,
  isStaleCountdownTerminalSoldOutRecord,
  resolveHistoricalShiftTotals,
  calculateSlotRemainingTickets,
  resolvePackSizeForRecord,
  calculateScratchProfit,
  calculateExpectedDrawerCash,
  isBoxActive,
  isBoxSoldOut,
  getConfiguredTotalBoxes,
  isPackNumberMatch,
  isStrictPackCollision,
  getStandardPackDetails,
  computeBoxSubtotals,
  getStoresList,
  getStateFirstTicketNumber,
  isCountUpOnly,
  isSlotCountdownDisplay,
  getShiftRemovedCount
} from './data.js';
import {
  resolveStoreLotteryEngine,
  matchStoreLotteryPack,
  deduplicateSoldOutRecords,
  isTrueSoldOutRecord,
  isSameSoldOutPackForBoxReport,
  resolveInventoryRecordGameNumber,
  resolveStrictStoreJurisdiction
} from './lotteryEngine.js';
import { isOhioRecord } from './ohio.js';

export const AMIGO_DAY_REPORT_REFERENCE = {
  isLive: false,
  storeName: 'AMIGO FOOD MART',
  storeAddress: '2300 MOODY RD WARNER ROBINS, GA, 31088',
  userId: 'master',
  reportDate: '08/04/2026',
  reportTime: '10:10 AM',
  totalScratcherSales: 1078.00,
  cashes: 316.00,
  onlineSales: 167.00,
  onlineCashes: 330.00,
  totalSales: 1245.00,
  totalCashes: 646.00,
  inventoryStats: {
    openingCount: 66,
    endingCount: 63,
    activations: 1,
    sold: 3,
    discontinued: 0,
    removed: '-',
    backInventory: 89,
    totalInventory: 152,
    activeValue: 12898.00
  },
  activations: [
    { box: 6, time: '11:27 PM', packNumber: '1322-0796097', price: 2, name: 'LOTERIA.......' }
  ],
  soldOut: [
    { box: 6, packNumber: '1322-0795142', price: 2, name: 'LOTERIA.......' },
    { box: 38, packNumber: '1422-4358988', price: 10, name: '50X MONEY.....' },
    { box: 43, packNumber: '1893-0059721', price: 10, name: 'HIT 500.......' }
  ],
  // 70 Boxes total matching the official Day Report PDF
  boxes: [
    { box: 1, pack: '1417-0618145', name: '5X MONEY......', open: 215, close: 219, price: 1, total: 4 },
    { box: 2, pack: '1410-0759558', name: 'JR JUMBO......', open: 141, close: 145, price: 1, total: 4 },
    { box: 3, pack: '1891-0009799', name: 'HIT 100.......', open: 127, close: 137, price: 2, total: 20 },
    { box: 4, pack: '1853-0016571', name: 'SPICY HOT CASH', open: 52, close: 52, price: 2, total: 0 },
    { box: 5, pack: '1883-0015129', name: 'JACKPOTS......', open: 73, close: 73, price: 2, total: 0 },
    // Box 6: Has 2 packs (Pack A activated + Pack B sold out)
    {
      box: 6,
      isMultiPack: true,
      subRows: [
        { pack: '1322-0796097', name: 'LOTERIA.......', open: 0, close: 30, price: 2, total: 60, highlight: 'green' },
        { pack: '1322-0795142', name: 'LOTERIA.......', open: 135, close: 150, price: 2, total: 30, highlight: 'red' }
      ]
    },
    { box: 7, pack: '1418-0996564', name: '10X MONEY.....', open: 11, close: 17, price: 2, total: 12 },
    { box: 8, pack: '1411-1834806', name: 'JUMBO BUCKS...', open: 63, close: 76, price: 2, total: 26 },
    { box: 9, pack: '1877-0011999', name: 'LUCKY LOVE....', open: 112, close: 114, price: 2, total: 4 },
    { box: 10, pack: '1902-0011837', name: 'KICKN CASH....', open: 123, close: 127, price: 2, total: 8 },
    { box: 11, pack: '1856-0024330', name: 'JUMBO BOO BUCK', open: 61, close: 66, price: 2, total: 10 },
    { box: 12, pack: '1828-0038562', name: 'XTREME BUCKS..', open: 82, close: 83, price: 2, total: 2 },
    { box: 13, pack: '1904-0011707', name: '15 X TRA....', open: 45, close: 45, price: 2, total: 0 },
    { box: 14, pack: '1857-0024257', name: '10X BONUS.....', open: 107, close: 107, price: 2, total: 0 },
    { box: 15, pack: '1904-0025565', name: '15 X TRA....', open: 7, close: 8, price: 2, total: 2 },
    { box: 16, pack: '1898-0004627', name: 'CROSS WORD....', open: 60, close: 60, price: 3, total: 0 },
    { box: 17, pack: '1898-0019425', name: 'CROSS WORD....', open: 45, close: 46, price: 3, total: 3 },
    { box: 18, isEmpty: true },
    { box: 19, pack: '1874-0015175', name: '2026 HAPPY NEW', open: 49, close: 50, price: 3, total: 3 },
    { box: 20, isEmpty: true },
    { box: 21, isEmpty: true },
    { box: 22, pack: '1899-0023797', name: 'LUCKY 7S......', open: 38, close: 40, price: 5, total: 10 },
    { box: 23, pack: '1905-0021962', name: '25X TRA.......', open: 12, close: 19, price: 5, total: 35 },
    { box: 24, pack: '1892-0033027', name: 'HIT 250.......', open: 15, close: 16, price: 5, total: 5 },
    { box: 25, pack: '1870-0033700', name: 'GOLD $500000..', open: 40, close: 44, price: 5, total: 20 },
    { box: 26, pack: '1899-0041770', name: 'LUCKY 7S......', open: 25, close: 26, price: 5, total: 5 },
    { box: 27, pack: '1905-0039276', name: '25X TRA.......', open: 12, close: 12, price: 5, total: 0 },
    { box: 28, isEmpty: true },
    { box: 29, pack: '1848-0016857', name: 'JUCKY 7 DOUBLE', open: 20, close: 22, price: 5, total: 10 },
    { box: 30, pack: '1833-0037659', name: 'FROGGER.......', open: 0, close: 0, price: 5, total: 0 },
    { box: 31, isEmpty: true },
    { box: 32, pack: '1833-0018784', name: 'FROGGER.......', open: 36, close: 37, price: 5, total: 5 },
    { box: 33, pack: '1841-0032676', name: 'LUCKY ROLL....', open: 48, close: 49, price: 5, total: 5 },
    { box: 34, pack: '1421-1992159', name: '20X MONEY.....', open: 33, close: 40, price: 5, total: 35 },
    { box: 35, pack: '1826-0147929', name: 'VIP PLATINUM..', open: 17, close: 17, price: 10, total: 0 },
    { box: 36, pack: '1876-0058427', name: '1500000 MAX...', open: 10, close: 10, price: 10, total: 0 },
    { box: 37, pack: '1799-0462392', name: '$50 OR $100...', open: 2, close: 3, price: 10, total: 10 },
    { box: 38, pack: '1422-4358988', name: '50X MONEY.....', open: 28, close: 30, price: 10, total: 20 },
    { box: 39, pack: '1759-0552440', name: 'JUMBO JU BUCKS', open: 19, close: 21, price: 10, total: 20 },
    { box: 40, pack: '1855-0140860', name: 'TRIPLE MATCH..', open: 22, close: 22, price: 10, total: 0 },
    { box: 41, pack: '1897-0027822', name: 'BONUS STAR MIL', open: 28, close: 28, price: 10, total: 0 },
    { box: 42, pack: '1906-0055484', name: '50 X TRA......', open: 9, close: 9, price: 10, total: 0 },
    { box: 43, pack: '1893-0059721', name: 'HIT 500.......', open: 28, close: 30, price: 10, total: 20 },
    { box: 44, pack: '1900-0052268', name: 'MYSTERY BOX GI', open: 13, close: 13, price: 10, total: 0 },
    { box: 45, pack: '1871-0155971', name: 'PLATINUM......', open: 17, close: 23, price: 10, total: 60 },
    { box: 46, pack: '1906-0032389', name: '50 X TRA......', open: 2, close: 2, price: 10, total: 0 },
    { box: 47, pack: '1886-0035940', name: 'JACJPOTS $10..', open: 26, close: 26, price: 10, total: 0 },
    { box: 48, pack: '1876-0058428', name: '1500000 MAX...', open: 15, close: 15, price: 10, total: 0 },
    { box: 49, pack: '1838-0138571', name: '$2000 OVERLOAD', open: 25, close: 25, price: 10, total: 0 },
    { box: 50, pack: '1423-4203608', name: '100X MONEY....', open: 8, close: 9, price: 20, total: 20 },
    { box: 51, pack: '1894-0053773', name: 'HIT 1000......', open: 8, close: 9, price: 20, total: 20 },
    { box: 52, pack: '1839-0041121', name: '$3000 OVERLOAD', open: 4, close: 4, price: 20, total: 0 },
    { box: 53, pack: '1888-0181660', name: 'MILLIONAIRE JU', open: 11, close: 11, price: 20, total: 0 },
    // Page 2 Boxes
    { box: 54, pack: '1850-0040596', name: 'LUCKY 7 TRIPLE', open: 3, close: 4, price: 20, total: 20 },
    { box: 55, pack: '1715-0047272', name: '$2MILLION DOLL', open: 12, close: 12, price: 20, total: 0 },
    { box: 56, pack: '1831-0265711', name: 'XTREAM MONER 2', open: 12, close: 12, price: 20, total: 0 },
    { box: 57, pack: '1822-0045389', name: 'CASH $100$200.', open: 8, close: 8, price: 20, total: 0 },
    { box: 58, pack: '1901-0053391', name: 'DOUBLE LUCK...', open: 4, close: 5, price: 20, total: 20 },
    { box: 59, pack: '1907-0045935', name: '100 X TRA.....', open: 5, close: 5, price: 20, total: 0 },
    { box: 60, pack: '1780-0237355', name: '2000 CASH CRAZ', open: 4, close: 4, price: 20, total: 0 },
    { box: 61, pack: '1860-0361352', name: '200X MONEY....', open: 1, close: 1, price: 25, total: 0 },
    { box: 62, pack: '1881-0161461', name: 'GRANT 50......', open: 4, close: 4, price: 30, total: 0 },
    { box: 63, pack: '1843-0510699', name: 'MILLIONAIRE MA', open: 2, close: 2, price: 30, total: 0 },
    { box: 64, pack: '1890-0169038', name: 'CASH 500000 $.', open: 2, close: 2, price: 50, total: 0 },
    { box: 65, pack: '1890-0169040', name: 'CASH 500000 $.', open: 1, close: 10, price: 50, total: 450 },
    { box: 66, pack: '1812-0547856', name: '$3000 FESTIVE.', open: 9, close: 9, price: 30, total: 0 },
    { box: 67, pack: '1770-1056896', name: '500X THE MONEY', open: 2, close: 3, price: 50, total: 50 },
    { box: 68, pack: '1770-1056897', name: '500X THE MONEY', open: 1, close: 1, price: 50, total: 0 },
    { box: 69, pack: '1835-0464079', name: 'JUMBO BUCK EXT', open: 3, close: 4, price: 50, total: 50 },
    { box: 70, pack: '1835-0464078', name: 'JUMBO BUCK EXT', open: 2, close: 2, price: 50, total: 0 }
  ]
};

/**
 * Format game name with dots padding up to 14 chars, matching the Georgia Lottery layout
 */
export function formatReportGameName(name) {
  if (!name) return 'SCRATCH.......';
  let s = String(name).trim();
  // Strip any leading dollar price or duplicate dollar signs (e.g. "$1 $1 5X MONEY" -> "5X MONEY")
  s = s.replace(/^(\$\s*\d*\s*)+/i, '').trim();
  s = s.replace(/^\$+/i, '').trim();
  const raw = s.toUpperCase();
  if (raw.length >= 14) return raw.substring(0, 14);
  return raw.padEnd(14, '.');
}

function compareShiftsChronologically(a, b) {
  const startDiff = new Date(a?.startedAt || a?.endedAt || 0) - new Date(b?.startedAt || b?.endedAt || 0);
  if (startDiff !== 0) return startDiff;
  const endDiff = new Date(a?.endedAt || a?.startedAt || 0) - new Date(b?.endedAt || b?.startedAt || 0);
  if (endDiff !== 0) return endDiff;
  return (Number(a?.shiftNumber) || 0) - (Number(b?.shiftNumber) || 0);
}

/**
 * Parses flexible date inputs (e.g. 'Oct 17', 'Sat, Oct 17', '10/17/2026', '2026-10-17', 'Today')
 */
export function parseFlexibleDate(val, refYear = new Date().getFullYear()) {
  if (!val) return null;
  if (typeof val === 'string' && val.toLowerCase() === 'today') return new Date();
  const s = String(val).trim();
  const cleaned = s.replace(/^[A-Za-z]+,\s*/, '').trim();
  const parts = cleaned.split(/[\s,]+/);
  const months = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
  if (parts.length >= 2) {
    const mStr = parts[0].toLowerCase().slice(0, 3);
    if (mStr in months) {
      const day = parseInt(parts[1], 10);
      const year = parts[2] ? parseInt(parts[2], 10) : refYear;
      if (!isNaN(day)) return new Date(year, months[mStr], day);
    }
  }
  const d = new Date(val);
  return isNaN(d.getTime()) ? null : d;
}

/**
 * Checks whether two date representations match the same calendar business day.
 */
export function isSameBusinessDay(valA, valB) {
  if (!valA || !valB) return false;
  const dA = parseFlexibleDate(valA);
  const refYear = dA ? dA.getFullYear() : new Date().getFullYear();
  const dB = parseFlexibleDate(valB, refYear);
  if (!dA || !dB) {
    return String(valA).toLowerCase().includes(String(valB).toLowerCase()) || String(valB).toLowerCase().includes(String(valA).toLowerCase());
  }
  return dA.getFullYear() === dB.getFullYear() &&
    dA.getMonth() === dB.getMonth() &&
    dA.getDate() === dB.getDate();
}

/**
 * Generates a 100% dynamic, mathematically reconciled Georgia Lottery Day Report
 * directly from the POS store state or historical shift history.
 */
export function generateLiveDayReport(state, options = {}) {
  const targetDate = options.targetDate || options.date || null;
  return getScreenDayReportData(state, { ...options, targetDate });
}

/**
 * Returns dynamic live store Georgia Lottery Day Report.
 * @param {Object} state Live application state
 */
export function getDayReportData(state) {
  return generateLiveDayReport(state);
}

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

/**
 * Reference Day Report specification directly matching the UI Screenshot
 * Store: AMIGO FOOD MART · Total Sales: $1,237.00 · Tickets: 248
 */
export const AMIGO_SCREENSHOT_DAY_REPORT = {
  isLive: false,
  reportTitle: 'Day Report',
  storeName: 'AMIGO FOOD MART',
  storeAddress: '2300 Moody Rd, Warner Robins, GA 31088',
  subtitle: 'Thursday, Oct 8, 2026 · Closed 9:41 PM by master',
  date: '10/08/2026',
  openedTime: '7:02 AM',
  closedTime: '9:41 PM',
  userId: 'master',
  totalInstantSales: 1237.00,
  totalTickets: 248,
  soldOutCount: 1,
  soldOutBox: 'Box 16',
  returnedCount: 0,
  shifts: [
    { id: 1, name: 'Shift #1 · Priya', cashier: 'Priya', time: '7:02 AM – 3:30 PM', total: 731.00 },
    { id: 2, name: 'Shift #2 · Carlos', cashier: 'Carlos', time: '3:30 PM – 9:41 PM', total: 506.00 }
  ],
  priceBreakdown: [
    { price: 1, count: 22, total: 22.00 },
    { price: 2, count: 53, total: 106.00 },
    { price: 3, count: 108, total: 324.00 },
    { price: 5, count: 35, total: 175.00 },
    { price: 10, count: 14, total: 140.00 },
    { price: 20, count: 11, total: 220.00 },
    { price: 50, count: 5, total: 250.00 }
  ],
  boxes: [
    { box: 1, pack: '128842', game: '5X Money', open: '000', close: '013', sold: 13, price: 1, total: 13.00 },
    { box: 2, pack: '745508', game: 'Jr Jumbo', open: '000', close: '009', sold: 9, price: 1, total: 9.00 },
    { box: 3, pack: '933093', game: 'Loteria', open: '000', close: '003', sold: 3, price: 2, total: 6.00 },
    { box: 4, pack: '558845', game: 'Hit 100', open: '000', close: '011', sold: 11, price: 2, total: 22.00 },
    { box: 6, pack: '935561', game: 'Cross Word', open: '000', close: '004', sold: 4, price: 3, total: 12.00 },
    { box: 7, pack: '558848', game: '2026 Happy New', open: '000', close: '004', sold: 4, price: 3, total: 12.00 },
    { box: 14, pack: '493848', game: '50X Money', open: '000', close: '011', sold: 11, price: 10, total: 110.00 },
    { box: 16, pack: '130508', game: 'Treasure Hunt', open: '000', close: '100', sold: 100, price: 3, total: 300.00, isSoldOut: true },
    { box: 17, pack: '176917', game: 'Gold $500,000', open: '000', close: '012', sold: 12, price: 5, total: 60.00 },
    { box: 18, pack: '196515', game: '25X Tra', open: '000', close: '008', sold: 8, price: 5, total: 40.00 },
    { box: 21, pack: '903287', game: 'Lucky 7s', open: '000', close: '007', sold: 7, price: 5, total: 35.00 },
    { box: 22, pack: '500022', game: 'Epic Riches', open: '000', close: '003', sold: 3, price: 10, total: 30.00 },
    { box: 25, pack: '593958', game: 'Jumbo Bucks Ext', open: '000', close: '001', sold: 1, price: 50, total: 50.00 },
    { box: 27, pack: '277184', game: 'Cash 500,000', open: '000', close: '004', sold: 4, price: 50, total: 200.00 },
    { box: 56, pack: '568218', game: 'Hit 1000', open: '000', close: '011', sold: 11, price: 20, total: 220.00 },
    { box: 57, pack: '572198', game: 'Frogger', open: '000', close: '008', sold: 8, price: 5, total: 40.00 },
    { box: 60, pack: '600871', game: 'Jumbo Bucks', open: '000', close: '008', sold: 8, price: 2, total: 16.00 },
    { box: 61, pack: '610455', game: '10X Money', open: '000', close: '010', sold: 10, price: 2, total: 20.00 },
    { box: 62, pack: '620913', game: 'Spicy Hot Cash', open: '000', close: '009', sold: 9, price: 2, total: 18.00 },
    { box: 63, pack: '631482', game: 'Jackpots', open: '040', close: '052', sold: 12, price: 2, total: 24.00 }
  ]
};

function resolveStateEngineCtx(state) {
  return resolveStoreLotteryEngine({
    storeId: state?.storeId,
    explicitJurisdiction: state?.lotteryJurisdiction,
    lotteryState: state?.lotteryState,
    storesList: state?.storesList || [],
    lotteryStates: state?.lotteryStates || null
  });
}

function getActiveSessionUser(explicitUser = null) {
  if (explicitUser && typeof explicitUser === 'object') return explicitUser;
  try {
    const raw = (typeof sessionStorage !== 'undefined' && sessionStorage.getItem('lotto_session_user'))
      || (typeof localStorage !== 'undefined' && localStorage.getItem('lotto_session_user'));
    return raw ? JSON.parse(raw) : null;
  } catch (_) {
    return null;
  }
}

const AUTHORIZED_CORRECTION_ROLES = new Set([
  'STORE_OWNER', 'OWNER', 'MANAGER', 'STORE_MANAGER', 'OWNER / ADMIN', 'SUPER_ADMIN', 'ADMIN'
]);
const CASHIER_CORRECTION_ROLES = new Set([
  'CASHIER', 'CLERK', 'SALESPERSON', 'EMPLOYEE'
]);

/** Verify whether the current signed-in store user can correct report lines (Owner, Manager, or Cashier). */
export function canUserCorrectReports(state = null, sessionUser = null, pinEntered = '') {
  const user = getActiveSessionUser(sessionUser);
  const rawRole = String(
    user?.role ||
    state?.activeOperatorRole ||
    state?.currentUserRole ||
    ''
  ).trim().toUpperCase();
  const isAdmFlag = Boolean(user?.isAdmin);
  const stores = (Array.isArray(state?.storesList) && state.storesList.length > 0)
    ? state.storesList
    : getStoresList();
  const storeRec = stores.find(s => s && (s.storeId === state?.storeId || s.id === state?.storeId)) || null;
  const userIds = [user?.username, user?.signInName, user?.email]
    .map(v => String(v || '').trim().toLowerCase())
    .filter(Boolean);
  const storeOwner = String(storeRec?.ownerUsername || '').trim().toLowerCase();
  const storeEmail = String(storeRec?.reportEmail || storeRec?.email || '').trim().toLowerCase();
  const isLegacyOwnerMatch = Boolean(
    user?.isStoreOwner ||
    (rawRole === 'STORE_USER' && userIds.some(id => (storeOwner && id === storeOwner) || (storeEmail && id === storeEmail)))
  );

  if (
    isAdmFlag ||
    isLegacyOwnerMatch ||
    AUTHORIZED_CORRECTION_ROLES.has(rawRole) ||
    CASHIER_CORRECTION_ROLES.has(rawRole) ||
    rawRole === 'STORE_USER' ||
    Boolean(user && (user.username || user.id || user.userId || user.email || user.storeId))
  ) {
    return { allowed: true, role: isLegacyOwnerMatch ? 'OWNER' : (rawRole || 'CASHIER'), user };
  }

  return {
    allowed: false,
    code: 'UNAUTHORIZED_ROLE',
    message: 'Access denied: please sign in to correct report lines.'
  };
}

/** Collect all corrections applicable to a specific business date (or today if unspecified). */
export function getCorrectionsForDate(state = null, targetDate = null) {
  const list = [];
  if (Array.isArray(state?.dayReportCorrections)) {
    for (const c of state.dayReportCorrections) {
      if (c && typeof c === 'object') list.push(c);
    }
  }
  if (state?.dayReportCorrection && typeof state.dayReportCorrection === 'object') {
    const legacy = state.dayReportCorrection;
    const dup = list.some(c =>
      Number(c.boxNumber ?? c.box) === Number(legacy.boxNumber ?? legacy.box) &&
      String(c.packNumber || '') === String(legacy.packNumber || '') &&
      String(c.correctedAt || '') === String(legacy.correctedAt || '')
    );
    if (!dup) list.push(legacy);
  }
  if (!targetDate) return list;
  return list.filter(c => !c.date || isSameBusinessDay(c.date, targetDate));
}

// Which shift a correction belongs to: the last shift with that book on the corrected report that had started
// when the correction was made. Earlier shifts, later shifts and other days keep their own real numbers.
const timeMs = (v) => (v ? (new Date(v).getTime() || 0) : 0);
const correctedBookRows = (h, c) => {
  const packs = [c.origPackNumber, c.packNumber, c.newPackNumber].filter(Boolean);
  const isFullBook = Boolean(c.isFullBookSale || String(c.boxNumber ?? c.box ?? '').trim() === '—');
  return [...(h?.soldOutSnapshot || []), ...(h?.slotsSnapshot || [])].filter(r =>
    r && r.packNumber && r.packNumber !== '---' && !r.carriedOverSoldOut && Boolean(r.isFullBookSale) === isFullBook &&
    (isFullBook || Number(r.boxNumber) === Number(c.boxNumber ?? c.box)) &&
    (packs.length === 0 || packs.some(p => isPackNumberMatch(r.packNumber, p)))
  );
};
const shiftHasCorrectedBook = (h, c) => correctedBookRows(h, c).length > 0;
const startOf = (h) => timeMs(h?.startedAt || h?.endedAt);
export function isCorrectionForShift(state, shift, c) {
  if (c.ownerShiftStart) return startOf(shift) === timeMs(c.ownerShiftStart);
  if (startOf(shift) > (timeMs(c.correctedAt) || Infinity)) return false;
  const owner = findCorrectionOwner(state, c);
  return Boolean(owner) && startOf(owner) === startOf(shift);
}
function findCorrectionOwner(state, c, skipLive = false) {
  const madeAt = timeMs(c.correctedAt) || Infinity;
  const live = { startedAt: state?.shiftStartedAt, endedAt: state?.shiftStatus === 'SHIFT_ENDED' ? state.shiftEndedAt : null, slotsSnapshot: state?.slots, soldOutSnapshot: state?.soldOutThisShift };
  const past = (Array.isArray(state?.shiftHistory) ? state.shiftHistory : []).filter(h => h && startOf(h) !== startOf(live)).sort(compareShiftsChronologically);
  const started = (skipLive ? past : [...past, live]).filter(h => startOf(h) <= madeAt);
  const madeOnItsOwnDay = !c.date || isSameBusinessDay(c.date, c.correctedAt);
  return started.filter((h, i) =>
    !c.date || isSameBusinessDay(c.date, h.endedAt || (h === live ? new Date() : h.startedAt)) || (madeOnItsOwnDay && i === started.length - 1)
  ).findLast(h => shiftHasCorrectedBook(h, c));
}
// Tickets of the corrected book scanned after the correction, in the shift that was running when it was made.
// Returns null when the box did not move since.
function soldSinceCorrection(state, c) {
  const from = c?.countFrom;
  if (!from) return null;
  const shift = timeMs(state?.shiftStartedAt) === timeMs(from.shiftStart)
    ? { slotsSnapshot: state.slots, soldOutSnapshot: state.soldOutThisShift }
    : (Array.isArray(state?.shiftHistory) ? state.shiftHistory : []).find(h => h && startOf(h) === timeMs(from.shiftStart));
  let most = null;
  for (const r of correctedBookRows(shift, c)) {
    const isSoldOut = !r.isReturned && Boolean(r.isSoldOut || r.status === 'SOLD_OUT');
    const close = Number((isSoldOut || r.isReturned ? r.closeTicket : null) ?? r.currentTicket ?? r.closeTicket);
    if (!Number.isFinite(close) || (!isSoldOut && (from.isCountdown ? close >= from.ticket : close <= from.ticket))) continue;
    const sold = calculateSlotSoldTickets({
      packSize: r.packSize, jurisdiction: from.jurisdiction, isCountdown: from.isCountdown, startTicket: from.ticket, currentTicket: close,
      status: isSoldOut ? 'SOLD_OUT' : 'ACTIVE', isSoldOut, isReturned: Boolean(r.isReturned)
    }, null, null, { jurisdiction: from.jurisdiction });
    if (sold > (most?.sold || 0)) most = { sold, close };
  }
  return most;
}
// A corrected day line can hold more than one shift. The corrected shift gets only its own part of that number:
// the day number less what the earlier shifts of that day already sold, plus what was scanned after the correction.
export function getShiftPartOfCorrection(state, corr) {
  const since = soldSinceCorrection(state, corr);
  const c = since ? {
    ...corr, newClose: since.close, newSold: Number(corr.newSold || 0) + since.sold,
    newAmount: Number((Number(corr.newAmount || 0) + since.sold * Number(corr.newPrice ?? corr.price ?? 0)).toFixed(2))
  } : corr;
  if (!c || !(Number(c.earlierSold) > 0)) return c;
  const newSold = Math.max(0, Number(c.newSold || 0) - Number(c.earlierSold));
  const orig = c.original || {};
  const origSold = Math.max(0, Number(orig.sold || 0) - Number(c.earlierSold));
  return {
    ...c, newSold, newOpen: Number(c.ownerShiftOpen), newAmount: Number((newSold * Number(c.newPrice ?? c.price ?? 0)).toFixed(2)),
    original: { ...orig, open: String(c.ownerShiftOpen).padStart(3, '0'), sold: origSold, amount: Number((origSold * Number(orig.price ?? c.price ?? 0)).toFixed(2)) }
  };
}
// Which shift the correction is for, when earlier shifts of the same day sold tickets of the same book too
function ownerShiftFields(state, entry, targetDate) {
  const soldOn = (st) => {
    const line = matchReportLineForCorrection(computeScreenDayReportData(st, { showEmptyBoxes: false, targetDate })?.boxes || [], { ...entry, newPackNumber: entry.origPackNumber, packNumber: entry.origPackNumber });
    return line && !line.isCarriedSoldOut ? { sold: Number(line.sold || 0), close: parseInt(line.close, 10) || 0 } : null;
  };
  // The same report as it was when the shift before the owner was closed
  const before = (owner) => {
    const past = (state.shiftHistory || []).filter(h => h && startOf(h) < startOf(owner)).sort(compareShiftsChronologically);
    const last = past.pop();
    if (!last || !isSameBusinessDay(last.endedAt || last.startedAt, targetDate || new Date())) return null;
    const isOtherDay = targetDate && !isSameBusinessDay(targetDate, new Date());
    return soldOn({
      ...state, shiftHistory: isOtherDay ? [...past, last] : past, slots: last.slotsSnapshot || [], soldOutThisShift: last.soldOutSnapshot || [],
      shiftNumber: last.shiftNumber, shiftStatus: 'SHIFT_ENDED', shiftStartedAt: last.startedAt, shiftEndedAt: last.endedAt
    });
  };
  let owner = findCorrectionOwner(state, entry);
  const lastClosed = findCorrectionOwner(state, entry, true);
  if (!owner || !lastClosed) return {};
  const closedPart = before(startOf(owner) === startOf(lastClosed) ? { startedAt: new Date(startOf(owner) + 1).toISOString() } : owner);
  // A running shift that did not sell this book yet: the correction is for the last closed shift
  if (startOf(owner) !== startOf(lastClosed) && (soldOn(state)?.sold || 0) <= (closedPart?.sold || 0)) owner = lastClosed;
  const ownerShiftStart = owner.startedAt || owner.endedAt;
  const earlier = before(owner);
  if (!(earlier?.sold > 0)) return owner === lastClosed && startOf(lastClosed) !== startOf(findCorrectionOwner(state, entry)) ? { ownerShiftStart } : {};
  return { ownerShiftStart, earlierSold: earlier.sold, ownerShiftOpen: earlier.close };
}
// True when the corrected shift was closed after the correction: its saved line already has the corrected number
function isCorrectionInSavedShift(state, c) {
  const madeAt = timeMs(c.correctedAt);
  if (!madeAt || timeMs(state?.shiftStartedAt) <= madeAt) return false;
  const last = (Array.isArray(state?.shiftHistory) ? state.shiftHistory : []).filter(h => h && timeMs(h.startedAt) > 0 && timeMs(h.startedAt) <= madeAt).sort(compareShiftsChronologically).pop();
  return Boolean(last) && isCorrectionForShift(state, last, c);
}
export function getCorrectionsForShift(state = null, shift = null) {
  return getCorrectionsForDate(state).filter(c => isCorrectionForShift(state, shift, c)).map(c => getShiftPartOfCorrection(state, c));
}

function matchReportLineForCorrection(boxes = [], corr = {}) {
  const isCorrFullBook = Boolean(corr.isFullBookSale || String(corr.boxNumber ?? corr.box ?? '').trim() === '—');
  const boxNum = isCorrFullBook ? null : Number(corr.boxNumber ?? corr.box ?? 0);
  const matches = (boxes || []).filter(b => {
    if (!b || b.isEmpty) return false;
    if (isCorrFullBook || b.isFullBookSale) return isCorrFullBook && Boolean(b.isFullBookSale);
    return Number(b.boxNumber ?? b.box) === boxNum;
  });
  if (matches.length === 0) return null;
  const candPacks = [corr.origPackNumber, corr.original?.packNumber, corr.packNumber, corr.newPackNumber]
    .map(v => String(v || '').trim())
    .filter(Boolean);
  for (const cp of candPacks) {
    const pkHit = matches.find(b => isPackNumberMatch(b.packNumber ?? b.pack, cp));
    if (pkHit) return pkHit;
  }
  return matches.find(b => !b.isSoldOut && !b.isReturned) || matches[0];
}

/**
 * Authorize, validate, and apply a manual report line correction (opening, closing, or sold tickets),
 * keeping the original calculated baseline, updating totals, and appending to state.auditTrail.
 */
export function applyManualReportCorrection(state, input = {}, sessionUser = null) {
  if (!state || typeof state !== 'object') {
    return { success: false, code: 'INVALID_STATE', message: 'Missing POS store state.' };
  }
  const auth = canUserCorrectReports(state, sessionUser, input.managerPin ?? input.pin ?? '');
  if (!auth.allowed) {
    return { success: false, code: auth.code, message: auth.message };
  }
  const reason = String(input.reason || '').trim();
  if (!reason) {
    return { success: false, code: 'REASON_REQUIRED', message: 'A reason is required for every report correction.' };
  }

  const targetDate = input.date || input.targetDate || null;
  const baseReport = getScreenDayReportData(state, { showEmptyBoxes: false, targetDate });
  const targetLine = matchReportLineForCorrection(baseReport?.boxes || [], {
    boxNumber: input.boxNumber ?? input.box,
    packNumber: input.packNumber ?? input.pack ?? ''
  });
  if (!targetLine) {
    return { success: false, code: 'LINE_NOT_FOUND', message: 'Selected pack line was not found in this report.' };
  }

  const field = ['open', 'close', 'sold'].includes(String(input.field || '').toLowerCase())
    ? String(input.field).toLowerCase()
    : 'close';
  const hasMultiTickets = input.newOpen !== undefined || input.newClose !== undefined || input.newSold !== undefined;
  const fieldRawVal = input.value !== undefined && input.value !== null && input.value !== ''
    ? input.value
    : (field === 'sold' ? input.newSold : (field === 'open' ? input.newOpen : input.newClose));
  const rawVal = (fieldRawVal !== undefined && fieldRawVal !== null && fieldRawVal !== '') ? Number(fieldRawVal) : NaN;
  if (!hasMultiTickets && (!Number.isFinite(rawVal) || rawVal < 0)) {
    return { success: false, code: 'INVALID_VALUE', message: 'Enter a valid non-negative ticket number or count.' };
  }

  const packSize = Number(targetLine.packSize || 100);
  const curPrice = Number(targetLine.price || 1);
  const corrEng = resolveStateEngineCtx(state);
  const corrCtx = {
    jurisdiction: corrEng?.jurisdiction || state?.lotteryJurisdiction,
    ...(corrEng?.stateCode ? { stateCode: corrEng.stateCode } : {}),
    ...(corrEng?.numberingDirection ? { numberingDirection: corrEng.numberingDirection } : {}),
    ...(corrEng?.stateConfig ? { stateConfig: corrEng.stateConfig } : {})
  };
  const isCd = isSlotCountdownDisplay(targetLine, corrCtx);
  const curOpen = parseInt(targetLine.open, 10) || 0;
  const curClose = parseInt(targetLine.close, 10) || 0;
  const curSold = Number(targetLine.sold || 0);
  const curAmt = Number(targetLine.total || (curSold * curPrice));
  const curPack = String(targetLine.packNumber ?? targetLine.pack ?? '');
  const curGameNumber = String(targetLine.gameNumber || '');
  const curGameName = String(targetLine.gameName ?? targetLine.game ?? '');

  let newOpen = curOpen;
  let newClose = curClose;
  let newSold = curSold;

  const stateFirst = getStateFirstTicketNumber(targetLine, corrCtx);
  const lastTicket = stateFirst + packSize - 1;
  const maxAllowedSold = isCd ? (curOpen + 1) : Math.max(0, lastTicket - curOpen + 1);
  if (hasMultiTickets && (input.newOpen !== undefined || input.newClose !== undefined)) {
    const parsedOpen = input.newOpen !== undefined && input.newOpen !== null && input.newOpen !== '' ? Number(input.newOpen) : curOpen;
    const parsedClose = input.newClose !== undefined && input.newClose !== null && input.newClose !== '' ? Number(input.newClose) : curClose;
    if (!Number.isFinite(parsedOpen) || parsedOpen < 0 || parsedOpen > packSize) {
      return { success: false, code: 'INVALID_VALUE', message: `Opening position must be between 0 and ${packSize}.` };
    }
    if (!Number.isFinite(parsedClose) || parsedClose < 0 || parsedClose > packSize) {
      return { success: false, code: 'INVALID_VALUE', message: `Closing position must be between 0 and ${packSize}.` };
    }
    newOpen = Math.round(parsedOpen);
    if (field === 'sold' && input.newSold !== undefined && input.newSold !== null && input.newSold !== '') {
      const parsedSold = Number(input.newSold);
      const maxFromOpen = isCd ? (newOpen + 1) : Math.max(0, lastTicket - newOpen + 1);
      if (!Number.isFinite(parsedSold) || parsedSold < 0 || parsedSold > packSize) {
        return { success: false, code: 'INVALID_VALUE', message: `Tickets sold must be between 0 and ${packSize}.` };
      }
      if (parsedSold > maxFromOpen) {
        return { success: false, code: 'EXCEEDS_REMAINING', message: `Only ${maxFromOpen} tickets were left in this pack from #${String(newOpen).padStart(3, '0')}.` };
      }
      newSold = Math.round(parsedSold);
      newClose = isCd ? Math.max(0, newOpen - newSold) : Math.min(packSize, newOpen + newSold);
    } else {
      newClose = Math.round(parsedClose);
      newSold = calculateSlotSoldTickets({
        packSize,
        price: curPrice,
        startTicket: newOpen,
        currentTicket: newClose,
        isCountdown: isCd,
        status: targetLine.isSoldOut ? 'SOLD_OUT' : 'ACTIVE',
        isSoldOut: Boolean(targetLine.isSoldOut),
        isReturned: Boolean(targetLine.isReturned)
      }, null, null, corrCtx);
    }
  } else if (field === 'open') {
    if (!Number.isFinite(rawVal) || rawVal < 0 || rawVal > packSize) {
      return { success: false, code: 'INVALID_VALUE', message: `Opening position must be between 0 and ${packSize}.` };
    }
    newOpen = Math.round(rawVal);
    newSold = calculateSlotSoldTickets({
      packSize,
      price: curPrice,
      startTicket: newOpen,
      currentTicket: curClose,
      isCountdown: isCd,
      status: targetLine.isSoldOut ? 'SOLD_OUT' : 'ACTIVE',
      isSoldOut: Boolean(targetLine.isSoldOut),
      isReturned: Boolean(targetLine.isReturned)
    }, null, null, corrCtx);
  } else if (field === 'sold') {
    if (!Number.isFinite(rawVal) || rawVal < 0 || rawVal > packSize) {
      return { success: false, code: 'INVALID_VALUE', message: `Tickets sold must be between 0 and ${packSize}.` };
    }
    if (rawVal > maxAllowedSold) {
      return { success: false, code: 'EXCEEDS_REMAINING', message: `Only ${maxAllowedSold} tickets were left in this pack from #${String(curOpen).padStart(3, '0')}.` };
    }
    newSold = Math.round(rawVal);
    newClose = isCd ? Math.max(0, curOpen - newSold) : Math.min(packSize, curOpen + newSold);
  } else {
    if (!Number.isFinite(rawVal) || rawVal < 0 || rawVal > packSize) {
      return { success: false, code: 'INVALID_VALUE', message: `Closing position must be between 0 and ${packSize}.` };
    }
    newClose = Math.round(rawVal);
    newSold = calculateSlotSoldTickets({
      packSize,
      price: curPrice,
      startTicket: curOpen,
      currentTicket: newClose,
      isCountdown: isCd,
      status: targetLine.isSoldOut ? 'SOLD_OUT' : 'ACTIVE',
      isSoldOut: Boolean(targetLine.isSoldOut),
      isReturned: Boolean(targetLine.isReturned)
    }, null, null, corrCtx);
  }

  const rawPriceInput = input.newPrice !== undefined ? input.newPrice : input.price;
  const parsedPrice = (rawPriceInput !== undefined && rawPriceInput !== null && String(rawPriceInput).trim() !== '')
    ? Number(rawPriceInput)
    : curPrice;
  if (!Number.isFinite(parsedPrice) || parsedPrice < 0) {
    return { success: false, code: 'INVALID_VALUE', message: 'Ticket price must be 0 or higher.' };
  }
  const price = Number(parsedPrice);
  const rawNewPack = input.newPackNumber ?? input.newPack;
  const newPackNumber = (rawNewPack !== undefined && rawNewPack !== null && String(rawNewPack).trim())
    ? String(rawNewPack).trim()
    : curPack;
  const rawNewGameNum = input.newGameNumber ?? input.gameNumber;
  const newGameNumber = (rawNewGameNum !== undefined && rawNewGameNum !== null)
    ? String(rawNewGameNum).trim()
    : curGameNumber;
  const rawNewGameName = input.newGameName ?? input.gameName ?? input.game;
  const newGameName = (rawNewGameName !== undefined && rawNewGameName !== null && String(rawNewGameName).trim())
    ? String(rawNewGameName).trim()
    : curGameName;

  const newAmount = Number((newSold * price).toFixed(2));

  if (!Array.isArray(state.dayReportCorrections)) state.dayReportCorrections = [];
  const reportDateStr = baseReport?.date || new Date().toLocaleDateString('en-US', { month: '2-digit', day: '2-digit', year: 'numeric' });
  const boxNum = targetLine.isFullBookSale ? '—' : Number(targetLine.boxNumber ?? targetLine.box);
  const packNum = curPack;
  const existingIdx = state.dayReportCorrections.findIndex(c =>
    c &&
    (targetLine.isFullBookSale ? Boolean(c.isFullBookSale) : Number(c.boxNumber ?? c.box) === boxNum) &&
    (
      String(c.origPackNumber || c.packNumber || '') === packNum ||
      isPackNumberMatch(packNum, c.origPackNumber || c.packNumber) ||
      isPackNumberMatch(packNum, c.newPackNumber || c.packNumber)
    ) &&
    (!c.date || isSameBusinessDay(c.date, reportDateStr))
  );
  const prevCorr = existingIdx >= 0 ? state.dayReportCorrections[existingIdx] : null;
  const origPackNumber = String(prevCorr?.origPackNumber || prevCorr?.original?.packNumber || curPack);
  const originalSnapshot = prevCorr?.original || {
    packNumber: origPackNumber,
    gameNumber: curGameNumber,
    gameName: curGameName,
    price: curPrice,
    open: String(curOpen).padStart(3, '0'),
    close: String(curClose).padStart(3, '0'),
    sold: curSold,
    amount: curAmt
  };

  // Explicit closing correction on the active live box pack carries forward to next day's opening; metadata/opening/sold corrections never alter inventory.
  let carriesForward = false;
  if (field === 'close' && newClose !== curClose && !targetLine.isSoldOut && !targetLine.isReturned && Array.isArray(state.slots)) {
    const liveSlot = state.slots.find(s =>
      s && Number(s.boxNumber) === boxNum &&
      (!origPackNumber || !s.packNumber || isPackNumberMatch(s.packNumber, origPackNumber))
    );
    // An old report moves the box only when the box still stands where that report closed it (nothing sold since)
    const boxStillAtThatClose = isSameBusinessDay(reportDateStr, new Date()) ||
      [curClose, prevCorr?.original?.close].some(v => v !== undefined && v !== null && Number(v) === Number(liveSlot?.currentTicket));
    if (liveSlot && !liveSlot.isSoldOut && boxStillAtThatClose) {
      liveSlot.currentTicket = newClose;
      const recomputedSlotSold = calculateSlotSoldTickets(liveSlot, null, null, corrCtx);
      if (liveSlot.packCumulativeSold !== undefined && liveSlot.packCumulativeSold !== null) {
        liveSlot.packCumulativeSold = (Number(liveSlot.packCumulativeSoldBase) || 0) + recomputedSlotSold;
      }
      if (state.shiftStatus === 'SHIFT_ENDED' || liveSlot.ticketsSold > 0) {
        liveSlot.ticketsSold = recomputedSlotSold;
      }
      carriesForward = true;
    }
  }

  const actorUser = auth.user;
  const correctedBy = String(actorUser?.name || actorUser?.fullName || actorUser?.username || state.cashierName || 'Owner');
  const correctedByRole = String(actorUser?.role || auth.role || 'STORE_OWNER');
  const nowIso = new Date().toISOString();
  const pad3 = (n) => String(n).padStart(3, '0');
  const oldFieldVal = field === 'open' ? curOpen : (field === 'sold' ? curSold : curClose);
  const newFieldVal = field === 'open' ? newOpen : (field === 'sold' ? newSold : newClose);

  const entry = {
    id: prevCorr?.id || `corr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    date: reportDateStr,
    shift: String(input.shift || ''),
    box: boxNum,
    boxNumber: boxNum,
    ...(targetLine.isFullBookSale ? { isFullBookSale: true } : {}),
    origPackNumber,
    packNumber: newPackNumber,
    newPackNumber,
    gameNumber: newGameNumber,
    newGameNumber,
    gameName: newGameName,
    newGameName,
    price,
    newPrice: price,
    field,
    original: originalSnapshot,
    oldValue: { packNumber: curPack, gameNumber: curGameNumber, gameName: curGameName, price: curPrice, open: pad3(curOpen), close: pad3(curClose), sold: curSold, amount: curAmt },
    newValue: { packNumber: newPackNumber, gameNumber: newGameNumber, gameName: newGameName, price, open: pad3(newOpen), close: pad3(newClose), sold: newSold, amount: newAmount },
    oldFieldVal,
    newFieldVal,
    oldClose: curClose,
    newOpen,
    newClose,
    newSold,
    newAmount,
    carriesForward,
    reason,
    correctedBy,
    correctedByRole,
    correctedAt: nowIso
  };

  Object.assign(entry, ownerShiftFields(state, entry, targetDate));
  // Where the box stands now: tickets scanned later in this running shift are added to the corrected number
  const openBox = targetLine.isFullBookSale ? null : correctedBookRows({ slotsSnapshot: state.slots }, entry).find(isBoxActive);
  if (openBox && state.shiftStartedAt && isCorrectionForShift(state, { startedAt: state.shiftStartedAt }, entry)) {
    const isDown = isSlotCountdownDisplay(openBox, corrCtx);
    const tickets = [newOpen, newClose, Number(openBox.currentTicket ?? newClose)];
    entry.countFrom = { shiftStart: state.shiftStartedAt, ticket: isDown ? Math.min(...tickets) : Math.max(...tickets), isCountdown: isDown, jurisdiction: corrCtx.jurisdiction || null };
  }

  if (existingIdx >= 0) {
    state.dayReportCorrections[existingIdx] = entry;
  } else {
    state.dayReportCorrections.push(entry);
  }
  state.dayReportCorrection = entry;

  if (!Array.isArray(state.auditTrail)) state.auditTrail = [];
  state.auditTrail.unshift({
    id: `aud_corr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    action: 'REPORT_LINE_CORRECTION',
    timestamp: nowIso,
    user: correctedBy,
    role: correctedByRole,
    date: reportDateStr,
    box: boxNum,
    packNumber: packNum,
    gameNumber: entry.gameNumber,
    field,
    oldValue: oldFieldVal,
    newValue: newFieldVal,
    original: originalSnapshot,
    reason,
    carriesForward
  });

  return { success: true, correction: entry };
}

// A book marked Sold Out in a closed shift by mistake and seen again in a later shift was not sold out: its real
// tickets are the ones up to the ticket where it was put back. Returns Map(saved record -> record with the real numbers).
// The saved shifts themselves are never changed.
export function getPutBackSoldOuts(state = null) {
  const out = new Map();
  const past = (Array.isArray(state?.shiftHistory) ? state.shiftHistory : []).filter(Boolean).sort(compareShiftsChronologically);
  if (!past.some(h => (h.soldOutSnapshot || []).length > 0)) return out;
  const eng = resolveStateEngineCtx(state);
  const jur = eng.ok ? eng.jurisdiction : (state?.lotteryJurisdiction || null);
  const samePack = (a, b) => (eng.ok
    ? matchStoreLotteryPack(a, b, state?.customGames, jur, state?.storeId)
    : isStrictPackCollision(a, b, state?.customGames, null));
  const keyOf = (r) => String(r.packNumber).replace(/\D/g, '').slice(0, 5);
  const liveIsArchived = past.some(h => h.startedAt && h.startedAt === state?.shiftStartedAt);
  const all = liveIsArchived ? past : [...past, { slotsSnapshot: state?.slots, soldOutSnapshot: state?.soldOutThisShift }];
  const seen = new Map();
  all.forEach((h, idx) => {
    const books = [...(h.slotsSnapshot || []).filter(s => s && isBoxActive(s)), ...(h.soldOutSnapshot || [])];
    for (const r of books) {
      if (!r?.packNumber || r.isFullBookSale || r.startTicket === undefined || r.startTicket === null) continue;
      const k = keyOf(r);
      if (!seen.has(k)) seen.set(k, []);
      seen.get(k).push({ idx, r });
    }
  });
  past.forEach((h, idx) => {
    for (const so of (h.soldOutSnapshot || [])) {
      if (!isTrueSoldOutRecord(so) || so.isFullBookSale || !so.packNumber) continue;
      const sameBook = (seen.get(keyOf(so)) || []).filter(x => x.idx >= idx && x.r !== so && samePack(x.r, so));
      const again = sameBook.find(x => x.idx > idx);
      if (!again || sameBook.some(x => x.idx === idx)) continue;
      if (getCorrectionsForShift(state, h).some(c => shiftHasCorrectedBook({ soldOutSnapshot: [so] }, c))) continue;
      const wasSold = calculateSoldOutRecordTickets(so, eng);
      const sold = Math.min(wasSold, Math.max(0, calculateSlotSoldTickets({
        ...so, currentTicket: again.r.startTicket, closeTicket: again.r.startTicket, status: 'ACTIVE', isSoldOut: false, packCumulativeSoldBase: 0
      }, null, null, eng)));
      const salesAmount = Number((sold * (Number(so.price) || 0)).toFixed(2));
      out.set(so, {
        ...so, closeTicket: again.r.startTicket, currentTicket: again.r.startTicket, ticketsSold: sold, salesAmount, isSoldOut: false, putBackLater: true,
        overTickets: wasSold - sold, overSales: calculateSoldOutRecordSalesAmount(so, eng) - salesAmount
      });
    }
  });
  return out;
}
/** Tickets and dollars that closed shifts counted too much for books that were put back later. */
export function getPutBackOvercount(shifts = [], putBacks = new Map()) {
  const total = { tickets: 0, sales: 0 };
  if (putBacks.size === 0) return total;
  for (const h of (shifts || [])) for (const so of (h?.soldOutSnapshot || [])) {
    const real = putBacks.get(so);
    if (real) { total.tickets += real.overTickets; total.sales += real.overSales; }
  }
  return total;
}
// Records of one day: put-back books with their real numbers. A book that was really sold out later that day in the same box is one full book.
const withRealPutBacks = (records, putBacks) => (putBacks.size === 0 ? records : records.map(so => (
  putBacks.has(so) && !records.some(x => x !== so && !putBacks.has(x) && isTrueSoldOutRecord(x) && Number(x.boxNumber) === Number(so.boxNumber) && isPackNumberMatch(x.packNumber, so.packNumber))
    ? putBacks.get(so) : so
)));
// A put-back book is one normal line: its tickets before the mistake and after it are added together.
function joinPutBackRows(boxes) {
  for (let i = boxes.length - 1; i >= 0; i--) {
    const cur = boxes[i];
    if (!cur.putBackPart) continue;
    const next = boxes[i + 1];
    delete cur.putBackPart; delete cur.soldLabel; delete cur.isReturned;
    Object.assign(cur, { highlight: '', isSoldOut: false });
    if (!next || next.isUnscanned || Number(next.box) !== Number(cur.box) || !isPackNumberMatch(next.pack, cur.pack)) continue;
    if (cur.sold > 0) next.open = cur.open;
    next.sold += cur.sold;
    next.total += cur.total;
    boxes.splice(i, 1);
  }
}

/** Apply matching dayReportCorrections to shift report rows identically to day reports. */
export function applyCorrectionsToShiftRows(rows = [], state = null, targetDate = null, shift = null) {
  const corrs = shift ? getCorrectionsForShift(state, shift) : getCorrectionsForDate(state, targetDate);
  if (!Array.isArray(rows) || corrs.length === 0) return rows;
  return rows.map(row => {
    const corr = corrs.find(c => {
      const isCorrFullBook = Boolean(c.isFullBookSale || String(c.boxNumber ?? c.box ?? '').trim() === '—');
      if (isCorrFullBook || row.isFullBookSale || String(row.boxNumber ?? row.box ?? '').trim() === '—') {
        if (!isCorrFullBook || (!row.isFullBookSale && String(row.boxNumber ?? row.box ?? '').trim() !== '—')) return false;
      } else if (Number(c.boxNumber ?? c.box) !== Number(row.boxNumber ?? row.box)) {
        return false;
      }
      return (
        (!c.origPackNumber && !c.packNumber) ||
        !row.packNumber ||
        isPackNumberMatch(row.packNumber, c.origPackNumber || c.packNumber) ||
        isPackNumberMatch(row.packNumber, c.newPackNumber || c.packNumber)
      );
    });
    if (!corr) return row;
    const origSnap = corr.original || { open: row.startTicket, close: row.closeTicket, sold: row.sold, amount: row.amount };
    const nextPack = corr.newPackNumber ?? corr.packNumber ?? row.packNumber;
    const nextGameNum = corr.newGameNumber !== undefined ? corr.newGameNumber : (corr.gameNumber ?? row.gameNumber);
    const nextGameName = corr.newGameName || corr.gameName || row.gameName;
    const nextPrice = corr.newPrice !== undefined ? Number(corr.newPrice) : (corr.price !== undefined ? Number(corr.price) : row.price);
    return {
      ...row,
      packNumber: nextPack,
      gameNumber: nextGameNum,
      gameName: nextGameName,
      price: nextPrice,
      startTicket: corr.newOpen,
      openingPosition: corr.newOpen,
      closeTicket: corr.newClose,
      closingPosition: corr.newClose,
      sold: corr.newSold,
      ticketsSold: corr.newSold,
      amount: corr.newAmount,
      isCorrected: true,
      correctedLabel: 'Corrected',
      original: origSnap,
      correction: corr,
      carriesForward: Boolean(corr.carriesForward)
    };
  });
}

// A book that was sold out and put back later the same day: its new row starts after the sold-out row,
// so no ticket is counted twice. Other Georgia and South Carolina books get the list back unchanged.
function shiftsSinceSoldOut(shifts, slot, jur, isSamePack, putBacks) {
  const isOhio = isOhioRecord(slot, { jurisdiction: jur });
  if (!isOhio && putBacks.size === 0) return shifts;
  const i = shifts.findLastIndex(h => (h?.soldOutSnapshot || []).some(so => isSamePack(so) && (isOhio || putBacks.has(so))));
  if (i < 0) return shifts;
  const stillInBox = (shifts[i].slotsSnapshot || []).some(s => s && isSamePack(s) && isBoxActive(s));
  return shifts.slice(stillInBox ? i : i + 1);
}

function findLastVerifiedCloseTicket(shiftsList, boxNum, refSlot, state, reportEng, reportJur) {
  if (!Array.isArray(shiftsList) || !shiftsList.length || !refSlot?.packNumber) return null;
  for (let i = shiftsList.length - 1; i >= 0; i--) {
    const h = shiftsList[i];
    if (!Array.isArray(h?.slotsSnapshot)) continue;
    const match = h.slotsSnapshot.find(s =>
      s && Number(s.boxNumber) === Number(boxNum) && s.packNumber && (
        reportEng.ok
          ? matchStoreLotteryPack(s, refSlot, state?.customGames, reportJur, state?.storeId)
          : isStrictPackCollision(s, refSlot, state?.customGames, null)
      )
    );
    if (
      match &&
      !match.declaredOutThere &&
      match.endShiftResolution !== 'CARRY_FORWARD' &&
      (match.scannedInEndShift || (match.scannedInEndShift !== false && Number(match.ticketsSold) > 0)) &&
      typeof match.currentTicket === 'number'
    ) {
      return match.currentTicket;
    }
  }
  return null;
}

function buildReportFinancialSummary({
  totalInstantSales = 0,
  soldOutCount = 0,
  returnedCount = 0,
  genuineSoldOuts = [],
  state = null,
  activeSlots = [],
  pastShifts = [],
  isDailyMode = true,
  liveOnly = false,
  jurisdiction = null
}) {
  const aggregateDay = !liveOnly || isDailyMode;
  const pastSum = (field) => (pastShifts || []).reduce((acc, h) => acc + Number(h?.[field] || 0), 0);
  const cashes = (aggregateDay ? pastSum('cashes') : 0) + (liveOnly ? Number(state?.cashes || 0) : 0);
  const onlineSales = (aggregateDay ? pastSum('onlineSales') : 0) + (liveOnly ? Number(state?.onlineSales || 0) : 0);
  const onlineCashes = (aggregateDay ? pastSum('onlineCashes') : 0) + (liveOnly ? Number(state?.onlineCashes || 0) : 0);
  const earliestShift = Array.isArray(pastShifts) && pastShifts.length > 0 ? pastShifts[0] : null;
  const latestShift = Array.isArray(pastShifts) && pastShifts.length > 0 ? pastShifts[pastShifts.length - 1] : null;
  const drawerFloat = liveOnly
    ? Number(state?.drawerFloat ?? earliestShift?.drawerFloat ?? 0)
    : Number(earliestShift?.drawerFloat ?? 0);
  const totalSales = Number(totalInstantSales || 0) + onlineSales;
  const totalCashes = cashes + onlineCashes;
  const totalDrop = totalSales - totalCashes;
  const expectedCash = calculateExpectedDrawerCash({
    drawerFloat,
    scratchSales: totalInstantSales,
    onlineSales,
    scratchCashes: cashes,
    onlineCashes
  });
  const effEng = resolveStateEngineCtx(state);
  const effJur = jurisdiction || (effEng.ok ? effEng.jurisdiction : null);
  const scratchProfit = calculateScratchProfit(totalInstantSales, effJur);

  const activeValue = (activeSlots || []).reduce((acc, s) => {
    const rem = calculateSlotRemainingTickets(s, null, effEng);
    return acc + (rem * (Number(s?.price) || 0));
  }, 0);
  const endingCount = (activeSlots || []).length;

  // Aggregate activations across all closed shifts of the business day plus active/sold-out slots
  const activationsList = [];
  const actSeen = new Set();
  const pushActivation = (s) => {
    if (!s || !s.activatedThisShift || !s.packNumber) return;
    const key = `${s.boxNumber || 0}::${s.packNumber}`;
    if (actSeen.has(key)) return;
    actSeen.add(key);
    activationsList.push({
      box: s.boxNumber,
      time: s.activatedAt || '',
      packNumber: s.packNumber || '',
      barcodePrefix: s.barcodePrefix || '',
      price: s.price || 0,
      name: s.gameName || '',
      jurisdiction: s.jurisdiction || effJur || null
    });
  };
  if (aggregateDay) {
    (pastShifts || []).forEach(h => {
      (h?.slotsSnapshot || []).forEach(pushActivation);
      (h?.soldOutSnapshot || []).forEach(pushActivation);
    });
  }
  if (liveOnly) {
    (activeSlots || []).forEach(pushActivation);
    (state?.soldOutThisShift || []).forEach(pushActivation);
  }

  const safeArr = Array.isArray(state?.inStockInventory)
    ? state.inStockInventory
    : (Array.isArray(state?.inStockPacks) ? state.inStockPacks : []);
  const backInv = liveOnly
    ? safeArr.length
    : Number(latestShift?.inStockSafeCount ?? safeArr.length ?? 0);

  const countOpeningFromShift = (h) => {
    if (!h) return endingCount;
    if (typeof h.openingActiveCount === 'number') return h.openingActiveCount;
    const snap = Array.isArray(h.slotsSnapshot) ? h.slotsSnapshot : [];
    return snap.filter(s => s && (isBoxActive(s) || (isBoxSoldOut(s) && !s.carriedOverSoldOut)) && !s.activatedThisShift).length;
  };
  const openingCount = (!liveOnly && earliestShift)
    ? countOpeningFromShift(earliestShift)
    : ((aggregateDay && earliestShift)
      ? countOpeningFromShift(earliestShift)
      : ((state?.shiftOpeningActiveCount !== undefined && state?.shiftOpeningActiveCount !== null)
        ? Number(state.shiftOpeningActiveCount)
        : endingCount));

  const soldOutItems = (genuineSoldOuts || []).map(so => ({
    box: so.boxNumber || '—',
    packNumber: so.packNumber || '',
    barcodePrefix: so.barcodePrefix || '',
    price: so.price || 0,
    name: so.isFullBookSale ? `${so.gameName || 'Scratch-off'} (Full book sale)` : (so.gameName || 'Scratch-off'),
    jurisdiction: so.jurisdiction || effJur || null
  }));

  return {
    totalScratcherSales: totalInstantSales,
    cashes,
    onlineSales,
    onlineCashes,
    drawerFloat,
    totalSales,
    totalCashes,
    totalDrop,
    expectedCash,
    scratchProfit,
    inventoryStats: {
      openingCount,
      endingCount,
      activations: activationsList.length,
      sold: soldOutCount,
      discontinued: returnedCount,
      removed: liveOnly
        ? getShiftRemovedCount(state)
        : Number(latestShift?.removedCount ?? 0),
      backInventory: backInv,
      totalInventory: endingCount + backInv,
      activeValue
    },
    activations: activationsList,
    soldOut: soldOutItems
  };
}

/**
 * Reconciles and returns Day Report Screen data.
 * If live sales exist in state, calculates dynamic sales; otherwise renders the reference dataset.
 * Supports toggling empty boxes visibility.
 */
function computeSameDaySoldOutLifecycle(record, shiftsList, boxNum, state, engine, jur) {
  const samePackPred = (s) => Number(s?.boxNumber) === boxNum && s.packNumber && (
    engine.ok
      ? matchStoreLotteryPack(s, record, state?.customGames, jur, state?.storeId)
      : isStrictPackCollision(s, record, state?.customGames, null)
  );
  const firstShiftWithPack = (shiftsList || []).find(h => (h.slotsSnapshot || []).some(samePackPred));
  const firstSlot = firstShiftWithPack ? (firstShiftWithPack.slotsSnapshot || []).find(samePackPred) : null;
  const lifeCtx = {
    jurisdiction: jur || engine?.jurisdiction || state?.lotteryJurisdiction,
    ...(engine?.stateCode ? { stateCode: engine.stateCode } : {}),
    ...(engine?.numberingDirection ? { numberingDirection: engine.numberingDirection } : {}),
    ...(engine?.stateConfig || state?.stateConfig ? { stateConfig: engine?.stateConfig || state?.stateConfig } : {})
  };
  const resolvedCountdown = isCountUpOnly(record, lifeCtx)
    ? false
    : (typeof record.isCountdown === 'boolean'
      ? record.isCountdown
      : (firstSlot && typeof firstSlot.isCountdown === 'boolean'
        ? firstSlot.isCountdown
        : (firstSlot && typeof firstSlot.startTicket === 'number' && typeof record.startTicket === 'number' && firstSlot.startTicket !== record.startTicket
          ? firstSlot.startTicket > record.startTicket
          : false)));
  const packSize = Number(resolvePackSizeForRecord(record, state?.customGames, jur) || 100);
  const shiftsArr = Array.isArray(shiftsList) ? shiftsList : [];
  const recStart = Number(record.startTicket ?? 0);
  // Find earliest active segment belonging to this continuous sellout/return run (never crossing an earlier return/sellout boundary)
  let recordShiftIdx = shiftsArr.findIndex(h =>
    (h?.soldOutSnapshot || []).some(so =>
      samePackPred(so) &&
      Number(so.startTicket ?? 0) === recStart &&
      Boolean(so.isReturned) === Boolean(record.isReturned)
    )
  );
  if (recordShiftIdx < 0) recordShiftIdx = shiftsArr.length;
  let priorSoldSamePack = 0;
  let earliestRunSlot = firstSlot;
  for (let i = recordShiftIdx - 1; i >= 0; i--) {
    const h = shiftsArr[i];
    if ((h?.soldOutSnapshot || []).some(samePackPred)) break;
    const prevActive = (h?.slotsSnapshot || []).find(s => samePackPred(s) && isBoxActive(s));
    if (!prevActive) continue;
    const prevStart = Number(prevActive.startTicket ?? 0);
    const progressed = resolvedCountdown ? (prevStart > recStart) : (prevStart < recStart);
    if (progressed) {
      const pSold = calculateReportSlotSoldTickets(prevActive, lifeCtx);
      if (pSold > 0) priorSoldSamePack += pSold;
      earliestRunSlot = prevActive;
    }
  }
  const baseSoldRaw = (record.ticketsSold !== undefined && record.ticketsSold !== null && !isStaleCountdownTerminalSoldOutRecord(record, lifeCtx))
    ? Number(record.ticketsSold)
    : calculateSoldOutRecordTickets({ ...record, isCountdown: resolvedCountdown }, lifeCtx);
  const totalPackSold = record.isReturned
    ? baseSoldRaw + priorSoldSamePack
    : Math.min(packSize, baseSoldRaw + priorSoldSamePack);
  const price = Number(record.price) || 1;
  const sTotal = totalPackSold * price;
  const openPos = (priorSoldSamePack > 0 && earliestRunSlot && typeof earliestRunSlot.startTicket === 'number')
    ? earliestRunSlot.startTicket
    : (record.startTicket !== undefined ? record.startTicket : getStateFirstTicketNumber(record, lifeCtx));
  const closePos = (record.closeTicket !== undefined && record.closeTicket !== null)
    ? record.closeTicket
    : (record.currentTicket !== undefined && record.currentTicket !== null
      ? record.currentTicket
      : (resolvedCountdown ? 0 : ((record.startTicket || 0) + baseSoldRaw)));
  return { sold: totalPackSold, total: sTotal, price, openPos, closePos, packSize, isCountdown: resolvedCountdown };
}

function appendDayReportFullBookSales(dedupedList, boxes, priceMap, state, eng, jur) {
  let addedTickets = 0;
  let addedSales = 0;
  const fbsList = (dedupedList || []).filter(so => so && so.isFullBookSale);
  for (const sp of fbsList) {
    const packSize = Number(resolvePackSizeForRecord(sp, state?.customGames, jur) || 100);
    const openPos = sp.startTicket ?? 0;
    const closePos = sp.closeTicket ?? packSize;
    const countUpCtx = {
      jurisdiction: jur || eng?.jurisdiction || state?.lotteryJurisdiction,
      ...(eng?.stateCode ? { stateCode: eng.stateCode } : {}),
      ...(eng?.numberingDirection ? { numberingDirection: eng.numberingDirection } : {}),
      ...(eng?.stateConfig || state?.stateConfig ? { stateConfig: eng?.stateConfig || state?.stateConfig } : {})
    };
    const isCd = isCountUpOnly(sp, countUpCtx) ? false : sp.isCountdown;
    const sold = calculateSoldOutRecordTickets({ ...sp, ...(typeof isCd === 'boolean' ? { isCountdown: isCd } : {}) }, state);
    const price = Number(sp.price) || 1;
    const total = Number(calculateSoldOutRecordSalesAmount(sp) || (sold * price));
    addedTickets += sold;
    addedSales += total;

    const pEntry = priceMap.get(price) || { count: 0, total: 0 };
    pEntry.count += sold;
    pEntry.total += total;
    priceMap.set(price, pEntry);

    const gTitle = sp.gameName || 'Scratch-off';
    boxes.push({
      box: '—',
      pack: sp.packNumber,
      gameNumber: sp.barcodePrefix || '',
      game: gTitle,
      name: gTitle,
      open: String(openPos).padStart(3, '0'),
      close: String(closePos).padStart(3, '0'),
      sold,
      soldLabel: `Full book sale · ${sold} ${sold === 1 ? 'ticket' : 'tickets'}`,
      highlight: 'red',
      price,
      total,
      packSize,
      ...(isCountUpOnly(sp, countUpCtx) ? { isCountdown: false } : (typeof sp.isCountdown === 'boolean' ? { isCountdown: sp.isCountdown } : {})),
      isSoldOut: true,
      isFullBookSale: true,
      isReturned: false
    });
  }
  return { addedTickets, addedSales };
}

// Tickets of the corrected book sold in shifts that started after the correction was made (the correction could not know them)
function salesAfterCorrection(state, options, rows, targetRow, corr) {
  const madeAt = timeMs(corr.ownerShiftStart || corr.correctedAt);
  const isAfter = (v) => madeAt > 0 && timeMs(v) > madeAt;
  const samePack = (b) => b && !b.isEmpty && Number(b.boxNumber ?? b.box) === Number(targetRow.boxNumber ?? targetRow.box) && isPackNumberMatch(b.packNumber ?? b.pack, targetRow.pack);
  if (targetRow.isFullBookSale || rows.filter(samePack).length !== 1) return null;
  const date = options.targetDate || options.date || null;
  const isToday = !date || isSameBusinessDay(date, new Date());
  const shiftHistory = (Array.isArray(state?.shiftHistory) ? state.shiftHistory : []).filter(h => h && isAfter(h.startedAt));
  if (isToday ? !isAfter(state?.shiftStartedAt) : !shiftHistory.some(h => isSameBusinessDay(h.endedAt || h.startedAt, date))) return null;
  const row = computeScreenDayReportData({ ...state, shiftHistory }, options).boxes.find(samePack);
  return row ? { sold: Number(row.sold) || 0, total: Number(row.total) || 0 } : null;
}

export function getScreenDayReportData(state, options = {}) {
  const report = computeScreenDayReportData(state, options);
  if (!report || !Array.isArray(report.boxes)) return report;
  const engCtx = resolveStateEngineCtx(state);
  const jur = report.lotteryJurisdiction || (engCtx.ok ? engCtx.jurisdiction : state?.lotteryJurisdiction) || null;
  const customGames = Array.isArray(state?.customGames) ? state.customGames : [];
  const allSources = [
    ...(Array.isArray(state?.slots) ? state.slots : []),
    ...(Array.isArray(state?.soldOutThisShift) ? state.soldOutThisShift : []),
    ...(Array.isArray(state?.inventory) ? state.inventory : []),
    ...(Array.isArray(state?.inStockInventory) ? state.inStockInventory : []),
    ...(Array.isArray(state?.shiftHistory) ? state.shiftHistory.flatMap(h => [...(h?.slotsSnapshot || []), ...(h?.soldOutSnapshot || [])]) : [])
  ];
  const enrichedBoxes = report.boxes.map(row => {
    if (!row || row.isEmptySlot || row.isEmpty || String(row.game || row.gameName || '').toUpperCase() === 'EMPTY') {
      return row ? {
        ...row,
        boxNumber: row.boxNumber ?? row.box,
        packNumber: row.packNumber ?? row.pack ?? '',
        gameNumber: row.gameNumber ?? '',
        gameName: row.gameName ?? row.game ?? 'EMPTY',
        openingPosition: row.openingPosition ?? row.open ?? '',
        closingPosition: row.closingPosition ?? row.close ?? '',
        ticketsSold: row.ticketsSold ?? row.sold ?? 0,
        amount: row.amount ?? row.total ?? 0,
        isCorrected: Boolean(row.isCorrected),
        correctedLabel: row.isCorrected ? (row.correctedLabel || 'Corrected') : null
      } : row;
    }
    let gameNum = String(row.gameNumber || '').trim();
    if (!gameNum && jur) {
      gameNum = resolveInventoryRecordGameNumber(
        { ...row, gameName: row.gameName || row.game || row.name },
        customGames,
        jur
      );
    }
    if (!gameNum && jur) {
      const pkClean = String(row.pack || row.packNumber || '').replace(/\D/g, '');
      const src = allSources.find(s =>
        s && ((pkClean && String(s.basePackNumber || s.packNumber || '').replace(/\D/g, '') === pkClean) ||
              (row.game && s.gameName && String(s.gameName).trim() === String(row.game).trim()))
      );
      if (src) gameNum = resolveInventoryRecordGameNumber(src, customGames, jur);
    }
    return {
      ...row,
      boxNumber: row.boxNumber ?? row.box,
      packNumber: row.packNumber ?? row.pack ?? '',
      gameNumber: gameNum,
      gameName: row.gameName ?? row.game ?? row.name ?? '',
      openingPosition: row.openingPosition ?? row.open ?? '',
      closingPosition: row.closingPosition ?? row.close ?? '',
      ticketsSold: Number(row.ticketsSold ?? row.sold ?? 0),
      amount: Number(row.amount ?? row.total ?? 0),
      isCorrected: Boolean(row.isCorrected),
      correctedLabel: row.isCorrected ? (row.correctedLabel || 'Corrected') : null
    };
  });

  // Apply authorized manual line corrections consistently while preserving original calculated baseline
  const corrs = getCorrectionsForDate(state, options.targetDate || options.date || report.date);
  const appliedCorrections = [];
  if (corrs.length > 0 && !options.forceSample) {
    for (const corr of corrs) {
      const targetRow = matchReportLineForCorrection(enrichedBoxes, corr);
      if (!targetRow) continue;
      const origSnap = corr.original || {
        open: targetRow.open,
        close: targetRow.close,
        sold: Number(targetRow.ticketsSold ?? targetRow.sold ?? 0),
        amount: Number(targetRow.amount ?? targetRow.total ?? 0)
      };
      const preSold = Number(targetRow.ticketsSold ?? targetRow.sold ?? 0);
      const preAmt = Number(targetRow.amount ?? targetRow.total ?? 0);
      const curRowClose = Number(targetRow.closingPosition ?? targetRow.close ?? 0);
      const curRowOpen = Number(targetRow.openingPosition ?? targetRow.open ?? 0);
      const hasSubsequentProgressAfterCarry = Boolean(
        corr.carriesForward &&
        corr.field === 'close' &&
        !targetRow.isSoldOut &&
        !targetRow.isReturned &&
        Number.isFinite(curRowClose) &&
        curRowClose !== Number(corr.newClose) &&
        curRowClose !== Number(corr.oldClose) &&
        (!isSlotCountdownDisplay(targetRow, engCtx) ? curRowClose > Number(corr.newClose) : curRowClose < Number(corr.newClose))
      );
      const effOpenNum = corr.newOpen !== undefined && corr.newOpen !== null
        ? Number(corr.newOpen)
        : (corr.newValue?.open !== undefined ? Number(corr.newValue.open) : curRowOpen);
      const newOpenStr = String(effOpenNum).padStart(3, '0');
      const effCloseNum = hasSubsequentProgressAfterCarry
        ? curRowClose
        : Number(corr.newClose ?? corr.newValue?.close ?? curRowClose);
      const later = hasSubsequentProgressAfterCarry ? null : salesAfterCorrection(state, options, enrichedBoxes, targetRow, corr);
      const since = hasSubsequentProgressAfterCarry ? null : soldSinceCorrection(state, corr);
      const addedSold = (later?.sold || 0) + (since?.sold || 0);
      const newCloseStr = String(later || since ? curRowClose : effCloseNum).padStart(3, '0');
      const newSold = hasSubsequentProgressAfterCarry
        ? calculateSlotSoldTickets({
          packSize: Number(targetRow.packSize || 100),
          price: Number(targetRow.price || 1),
          startTicket: effOpenNum,
          currentTicket: curRowClose,
          isCountdown: Boolean(targetRow.isCountdown)
        }, null, null, engCtx)
        : Number(corr.newSold ?? corr.newValue?.sold ?? preSold) + addedSold;
      const nextPrice = corr.newPrice !== undefined ? Number(corr.newPrice) : (corr.price !== undefined ? Number(corr.price) : (Number(targetRow.price) || 1));
      const newAmt = hasSubsequentProgressAfterCarry
        ? Number((newSold * nextPrice).toFixed(2))
        : Number(corr.newAmount ?? corr.newValue?.amount ?? ((newSold - addedSold) * nextPrice)) + (later?.total || 0) + Number(((since?.sold || 0) * nextPrice).toFixed(2));
      const nextPack = String(corr.newPackNumber || corr.packNumber || targetRow.packNumber || targetRow.pack || '').trim();
      const nextGameNum = corr.newGameNumber !== undefined ? String(corr.newGameNumber) : (corr.gameNumber !== undefined ? String(corr.gameNumber) : targetRow.gameNumber);
      const nextGameName = String(corr.newGameName || corr.gameName || targetRow.gameName || targetRow.game || '').trim();

      targetRow.original = origSnap;
      if (nextPack) {
        targetRow.pack = nextPack;
        targetRow.packNumber = nextPack;
      }
      targetRow.gameNumber = nextGameNum;
      if (nextGameName) {
        targetRow.game = nextGameName;
        targetRow.name = nextGameName;
        targetRow.gameName = nextGameName;
      }
      targetRow.price = nextPrice;
      targetRow.open = newOpenStr;
      targetRow.openingPosition = newOpenStr;
      targetRow.close = newCloseStr;
      targetRow.closingPosition = newCloseStr;
      targetRow.sold = newSold;
      targetRow.ticketsSold = newSold;
      targetRow.total = newAmt;
      targetRow.amount = newAmt;
      targetRow.isCorrected = true;
      targetRow.correctedLabel = 'Corrected';
      targetRow.carriesForward = Boolean(corr.carriesForward);
      targetRow.correction = corr;
      appliedCorrections.push(corr);

      const shiftIdx = (Number(corr.shift) || 0) - 1;
      if (Array.isArray(report.shifts) && report.shifts.length > 0 && !isCorrectionInSavedShift(state, corr)) {
        const sTarget = (shiftIdx >= 0 && report.shifts[shiftIdx]) ? report.shifts[shiftIdx] : report.shifts[report.shifts.length - 1];
        if (sTarget) {
          sTarget.total = Math.max(0, Number(sTarget.total || 0) + (newAmt - preAmt));
          sTarget.tickets = Math.max(0, Number(sTarget.tickets || 0) + (newSold - preSold));
        }
      }
    }
  }

  const sub = computeBoxSubtotals(enrichedBoxes);
  const priceMap = new Map();
  for (const r of enrichedBoxes) {
    if (!r || r.isEmpty || r.isEmptySlot || String(r.game || r.gameName || '').toUpperCase() === 'EMPTY') continue;
    const pr = Number(r.price || 0);
    if (!pr) continue;
    const pEnt = priceMap.get(pr) || { count: 0, total: 0 };
    pEnt.count += Number(r.ticketsSold || 0);
    pEnt.total = Number((pEnt.total + Number(r.amount || 0)).toFixed(2));
    priceMap.set(pr, pEnt);
  }
  const recalculatedBreakdown = Array.from(priceMap.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([price, info]) => ({ price, count: info.count, total: info.total }));
  const finalInstantSales = appliedCorrections.length > 0 ? sub.totalAmount : Number(report.totalInstantSales ?? report.totalScratcherSales ?? sub.totalAmount);
  const finalTotalTickets = appliedCorrections.length > 0 ? sub.totalTickets : Number(report.totalTickets ?? sub.totalTickets);
  const reportDay = options.targetDate || options.date || null;
  if (appliedCorrections.some(c => isCorrectionInSavedShift(state, c)) && report.shifts?.length > 0 && (!reportDay || isSameBusinessDay(reportDay, new Date()))) {
    // Today's running shift gets what is left after the closed shifts' own saved lines
    const running = report.shifts[report.shifts.length - 1];
    const closed = report.shifts.slice(0, -1);
    const over = getPutBackOvercount((state.shiftHistory || []).filter(h => h && isSameBusinessDay(h.endedAt || h.startedAt, new Date())), getPutBackSoldOuts(state));
    running.total = Math.max(0, finalInstantSales + over.sales - closed.reduce((a, s) => a + Number(s.total || 0), 0));
    running.tickets = Math.max(0, finalTotalTickets + over.tickets - closed.reduce((a, s) => a + Number(s.tickets || 0), 0));
  }
  const cashes = Number(report.cashes || 0);
  const onlineSales = Number(report.onlineSales || 0);
  const onlineCashes = Number(report.onlineCashes || 0);
  const drawerFloat = Number(report.drawerFloat || 0);
  const finalTotalSales = finalInstantSales + onlineSales;
  const finalTotalDrop = finalTotalSales - (cashes + onlineCashes);
  const finalExpectedCash = calculateExpectedDrawerCash({
    drawerFloat,
    scratchSales: finalInstantSales,
    onlineSales,
    scratchCashes: cashes,
    onlineCashes
  });
  const finalScratchProfit = calculateScratchProfit(finalInstantSales, jur);

  return {
    ...report,
    ...(appliedCorrections.length > 0 ? {
      version: 'v2',
      versionLabel: ' · Corrected v2',
      isCorrected: true,
      hasCarryForwardCorrection: appliedCorrections.some(c => Boolean(c.carriesForward)),
      correctionsApplied: appliedCorrections,
      totalTickets: finalTotalTickets,
      totalInstantSales: finalInstantSales,
      totalScratcherSales: finalInstantSales,
      totalSales: finalTotalSales,
      totalDrop: finalTotalDrop,
      expectedCash: finalExpectedCash,
      scratchProfit: finalScratchProfit,
      priceBreakdown: recalculatedBreakdown
    } : {
      isCorrected: false,
      hasCarryForwardCorrection: false,
      correctionsApplied: []
    }),
    boxes: enrichedBoxes,
    boxSubtotals: sub.boxSubtotals,
    dayTotal: sub.dayTotal
  };
}

function computeScreenDayReportData(state, options = {}) {
  const { showEmptyBoxes = true, forceSample = false } = options;
  const targetDate = options.date || options.targetDate || null;

  if (forceSample) {
    // Only return sample reference dataset when explicitly requested
    const ref = JSON.parse(JSON.stringify(AMIGO_SCREENSHOT_DAY_REPORT));
    if (state?.storeName) ref.storeName = state.storeName;
    if (state?.storeAddress) ref.storeAddress = state.storeAddress;
    if (state?.cashierName) ref.userId = state.cashierName;

    if (showEmptyBoxes) {
      const existingBoxNums = new Set(ref.boxes.map(b => b.box));
      const maxBox = 65;
      const allRows = [...ref.boxes];
      for (let i = 1; i <= maxBox; i++) {
        if (!existingBoxNums.has(i)) {
          allRows.push({
            box: i,
            pack: '---',
            game: 'EMPTY',
            name: 'EMPTY',
            open: '-',
            close: '-',
            sold: '-',
            price: '-',
            total: 0,
            isEmpty: true
          });
        }
      }
      allRows.sort((a, b) => a.box - b.box);
      ref.boxes = allRows;
    }

    return ref;
  }

  if (!state) {
    const emptyBoxes = [];
    if (showEmptyBoxes) {
      const defaultTotal = getConfiguredTotalBoxes(null);
      for (let i = 1; i <= defaultTotal; i++) {
        emptyBoxes.push({
          box: i,
          pack: '---',
          game: 'EMPTY',
          name: 'EMPTY',
          open: '-',
          close: '-',
          sold: '-',
          price: '-',
          total: 0,
          isEmpty: true
        });
      }
    }
    return {
      isLive: true,
      isDailyMode: true,
      reportHeading: 'Day Report',
      reportTitle: 'Day Report',
      storeName: '',
      storeAddress: '',
      subtitle: 'No shift data',
      date: '',
      reportDate: '',
      reportTime: '',
      dateRange: '',
      generatedTime: '',
      openedTime: '-',
      closedTime: '-',
      userId: '',
      shifts: [],
      shiftsCount: '0 shifts',
      shiftsSummary: 'No shifts recorded',
      totalInstantSales: 0,
      totalScratcherSales: 0,
      totalTickets: 0,
      soldOutCount: 0,
      soldOutBox: '-',
      returnedCount: 0,
      cashes: 0,
      onlineSales: 0,
      onlineCashes: 0,
      totalSales: 0,
      totalCashes: 0,
      totalDrop: 0,
      expectedCash: 0,
      scratchProfit: null,
      activations: [],
      soldOut: [],
      inventoryStats: { openingCount: 0, endingCount: 0, activations: 0, sold: 0, discontinued: 0, removed: 0, backInventory: 0, totalInventory: 0, activeValue: 0 },
      priceBreakdown: [],
      boxes: emptyBoxes
    };
  }

  // Calculate live report data from state
  const now = new Date();
  const isTargetToday = !targetDate || isSameBusinessDay(targetDate, now);

  // =========================================================================
  // 1. HISTORICAL DATE CALCULATION (when targetDate is not today)
  // =========================================================================
  if (!isTargetToday) {
    const shiftsOnDate = (Array.isArray(state?.shiftHistory) ? state.shiftHistory : [])
      .filter(h => isSameBusinessDay(h.endedAt || h.startedAt || h.date, targetDate))
      .sort(compareShiftsChronologically);

    if (shiftsOnDate.length > 0) {
      const earliestShift = shiftsOnDate[0];
      const latestShift = shiftsOnDate[shiftsOnDate.length - 1];

      const dObj = parseFlexibleDate(targetDate) || new Date(earliestShift.endedAt || earliestShift.startedAt || Date.now());
      const dateStr = dObj.toLocaleDateString('en-US', { month: '2-digit', day: '2-digit', year: 'numeric' });
      const dayName = dObj.toLocaleDateString('en-US', { weekday: 'long' });
      const monthName = dObj.toLocaleDateString('en-US', { month: 'short' });
      const dayNum = dObj.getDate();
      const yearNum = dObj.getFullYear();

      const openTime = earliestShift.startedAt
        ? new Date(earliestShift.startedAt).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true })
        : (earliestShift.openedTime || '—');
      const closeTime = latestShift.endedAt
        ? new Date(latestShift.endedAt).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true })
        : (latestShift.closedTime || '—');

      const user = latestShift.cashier || latestShift.cashierName || earliestShift.cashier || '—';

      let totalTickets = 0;
      let totalInstantSales = 0;
      const priceMap = new Map();
      const boxes = [];

      const histEng = resolveStateEngineCtx(state);
      const histJur = histEng.ok ? histEng.jurisdiction : (state?.lotteryJurisdiction || null);

      // Collect and deduplicate sold-out / returned packs across all shifts on this historical date
      const allSoldOutOnDate = [];
      shiftsOnDate.forEach(h => {
        (h.soldOutSnapshot || []).forEach(so => allSoldOutOnDate.push(so));
      });
      const putBacks = getPutBackSoldOuts(state);

      const dedupedOnDate = deduplicateSoldOutRecords(withRealPutBacks(allSoldOutOnDate, putBacks), {
        includeReturns: true,
        customGames: state?.customGames,
        jurisdiction: histJur,
        storeId: state?.storeId,
        storesList: state?.storesList || []
      });
      const genuineSoldOuts = dedupedOnDate.filter(isTrueSoldOutRecord);
      const returnedRecords = dedupedOnDate.filter(sp => sp && sp.isReturned);
      let soldOutCount = genuineSoldOuts.length;
      let soldOutBox = genuineSoldOuts.length > 0 ? (genuineSoldOuts[0].boxNumber ? `Box ${genuineSoldOuts[0].boxNumber}` : 'Full book sale') : '-';
      const returnedCount = returnedRecords.length;

      // Calculate max box from store config + any snapshot/sold-out box
      let maxBox = getConfiguredTotalBoxes(state);
      shiftsOnDate.forEach(h => {
        (h.slotsSnapshot || []).forEach(s => {
          if (s.boxNumber > maxBox) maxBox = s.boxNumber;
        });
      });
      dedupedOnDate.forEach(s => {
        if (s.boxNumber > maxBox) maxBox = s.boxNumber;
      });

      for (let b = 1; b <= maxBox; b++) {
        const soldPacks = dedupedOnDate.filter(so => !so.isFullBookSale && Number(so.boxNumber) === b);
        let boxHasRows = false;

        // 1. Sold-out / returned packs in this box on this date (include prior same-day shift active sales before sellout)
        soldPacks.forEach(sp => {
          const life = computeSameDaySoldOutLifecycle(sp, shiftsOnDate, b, state, histEng, histJur);
          totalTickets += life.sold;
          totalInstantSales += life.total;

          const pEntry = priceMap.get(life.price) || { count: 0, total: 0 };
          pEntry.count += life.sold;
          pEntry.total += life.total;
          priceMap.set(life.price, pEntry);

          const gTitle = sp.gameName || 'Scratch-off';
          boxes.push({
            box: b,
            pack: sp.packNumber,
            gameNumber: sp.barcodePrefix || '',
            game: gTitle,
            name: gTitle,
            open: String(life.openPos).padStart(3, '0'),
            close: String(life.closePos).padStart(3, '0'),
            sold: life.sold,
            soldLabel: sp.isReturned ? 'RETURNED' : (life.sold === 0 ? 'Sold Out (0 sold)' : 'SOLD OUT'),
            highlight: sp.isReturned ? 'purple' : 'red',
            price: life.price,
            total: life.total,
            packSize: life.packSize,
            ...(isCountUpOnly(sp, { jurisdiction: histJur, ...(histEng?.stateCode ? { stateCode: histEng.stateCode } : {}) })
              ? { isCountdown: false }
              : (typeof sp.isCountdown === 'boolean' ? { isCountdown: sp.isCountdown } : { isCountdown: life.isCountdown })),
            isSoldOut: !sp.isReturned,
            isReturned: Boolean(sp.isReturned),
            ...(sp.putBackLater ? { putBackPart: true } : {})
          });
          boxHasRows = true;
        });

        // 2. Unreplaced current-day SOLD_OUT slot at end of day (not already in soldPacks)
        const latestSlotForBox = (latestShift.slotsSnapshot || []).find(s => Number(s?.boxNumber) === b);
        if (
          isBoxSoldOut(latestSlotForBox) &&
          !latestSlotForBox.carriedOverSoldOut &&
          !soldPacks.some(sp => isSameSoldOutPackForBoxReport(sp, latestSlotForBox, {
            customGames: state?.customGames,
            jurisdiction: histJur,
            storeId: state?.storeId,
            storesList: state?.storesList || []
          }))
        ) {
          const life = computeSameDaySoldOutLifecycle(latestSlotForBox, shiftsOnDate, b, state, histEng, histJur);
          totalTickets += life.sold;
          totalInstantSales += life.total;
          const pEntry = priceMap.get(life.price) || { count: 0, total: 0 };
          pEntry.count += life.sold;
          pEntry.total += life.total;
          priceMap.set(life.price, pEntry);
          soldOutCount++;
          if (soldOutBox === '-') soldOutBox = `Box ${b}`;
          const gTitle = latestSlotForBox.gameName || 'Scratch-off';
          boxes.push({
            box: b,
            pack: latestSlotForBox.packNumber,
            gameNumber: latestSlotForBox.barcodePrefix || '',
            game: gTitle,
            name: gTitle,
            open: String(life.openPos).padStart(3, '0'),
            close: String(life.closePos).padStart(3, '0'),
            sold: life.sold,
            soldLabel: life.sold === 0 ? 'Sold Out (0 sold)' : 'SOLD OUT',
            highlight: 'red',
            price: life.price,
            total: life.total,
            packSize: life.packSize,
            isSoldOut: true
          });
          boxHasRows = true;
        }

        // 3. Active pack in this box at the end of the day
        const lastSlot = (latestShift.slotsSnapshot || []).find(s => Number(s?.boxNumber) === b && isBoxActive(s));
        if (lastSlot) {
          // Find opening ticket from earliest shift that had this same pack (strict state-aware pack comparison)
          const samePack = (s) => Number(s.boxNumber) === b && s.packNumber && (
            histEng.ok
              ? matchStoreLotteryPack(s, lastSlot, state?.customGames, histJur, state?.storeId)
              : isStrictPackCollision(s, lastSlot, state?.customGames, null)
          );
          const packShifts = shiftsSinceSoldOut(shiftsOnDate, lastSlot, histJur, samePack, putBacks);
          const firstShiftWithPack = packShifts.find(h => (h.slotsSnapshot || []).some(samePack));
          const firstSlot = firstShiftWithPack ? (firstShiftWithPack.slotsSnapshot || []).find(samePack) : null;
          const openTix = (firstSlot && typeof firstSlot.startTicket === 'number')
            ? firstSlot.startTicket
            : (typeof lastSlot.packStartTicket === 'number' ? lastSlot.packStartTicket : (typeof lastSlot.startTicket === 'number' ? lastSlot.startTicket : 0));
          const isUnscannedCarryForward = Boolean(lastSlot.declaredOutThere || lastSlot.endShiftResolution === 'CARRY_FORWARD' || lastSlot.scannedInEndShift === false);
          let closeTix = typeof lastSlot.currentTicket === 'number' ? lastSlot.currentTicket : openTix;
          let forceZero = false;
          if (isUnscannedCarryForward) {
            const verifiedPrevClose = findLastVerifiedCloseTicket(packShifts.slice(0, -1), b, lastSlot, state, histEng, histJur);
            if (verifiedPrevClose !== null) {
              closeTix = verifiedPrevClose;
            } else {
              forceZero = true;
            }
          }
          const sold = forceZero ? 0 : calculateSlotSoldTickets({
            ...lastSlot,
            startTicket: openTix,
            currentTicket: closeTix,
            packSize: resolvePackSizeForRecord({ ...lastSlot, packSize: lastSlot.packSize || firstSlot?.packSize }, state?.customGames, histJur)
          }, null, null, histEng);
          const price = Number(lastSlot.price) || 1;
          const rowTotal = sold * price;

          totalTickets += sold;
          totalInstantSales += rowTotal;

          const pEntry = priceMap.get(price) || { count: 0, total: 0 };
          pEntry.count += sold;
          pEntry.total += rowTotal;
          priceMap.set(price, pEntry);

          const gTitle = lastSlot.gameName || 'Scratch-off';
          const isDeclaredOutHist = Boolean(lastSlot.declaredOutThere || lastSlot.endShiftResolution === 'CARRY_FORWARD');
          const unscannedLabelHist = forceZero
            ? (isDeclaredOutHist ? 'MANUALLY DECLARED OUT THERE — NOT SCANNED' : 'EXCLUDED — NOT SCANNED')
            : '';
          boxes.push({
            box: b,
            pack: lastSlot.packNumber,
            gameNumber: lastSlot.barcodePrefix || '',
            game: gTitle,
            name: gTitle,
            open: String(openTix).padStart(3, '0'),
            close: String(closeTix).padStart(3, '0'),
            sold,
            ...(forceZero ? {
              isUnscanned: true,
              isDeclaredOutThere: isDeclaredOutHist,
              soldLabel: unscannedLabelHist,
              highlight: isDeclaredOutHist ? 'amber' : 'muted'
            } : {
              highlight: ''
            }),
            price,
            total: rowTotal,
            packSize: resolvePackSizeForRecord(lastSlot, state?.customGames, histJur),
            ...(isCountUpOnly(lastSlot, { jurisdiction: histJur, ...(histEng?.stateCode ? { stateCode: histEng.stateCode } : {}) })
              ? { isCountdown: false }
              : (typeof lastSlot.isCountdown === 'boolean' ? { isCountdown: lastSlot.isCountdown } : {})),
            isSoldOut: false
          });
          boxHasRows = true;
        } else if (!boxHasRows && isBoxSoldOut(latestSlotForBox) && latestSlotForBox.carriedOverSoldOut) {
          const gTitle = latestSlotForBox.gameName || 'Scratch-off';
          boxes.push({
            box: b,
            pack: latestSlotForBox.packNumber,
            gameNumber: latestSlotForBox.barcodePrefix || '',
            game: gTitle,
            name: gTitle,
            open: String(latestSlotForBox.startTicket || 0).padStart(3, '0'),
            close: String(latestSlotForBox.currentTicket ?? latestSlotForBox.packSize ?? 0).padStart(3, '0'),
            sold: 0,
            soldLabel: 'SOLD OUT (Prior Shift)',
            highlight: 'rose',
            price: Number(latestSlotForBox.price) || 1,
            total: 0,
            isSoldOut: false,
            isCarriedSoldOut: true
          });
          boxHasRows = true;
        } else if (!boxHasRows && showEmptyBoxes) {
          boxes.push({
            box: b,
            pack: '---',
            game: 'EMPTY',
            name: 'EMPTY',
            open: '-',
            close: '-',
            sold: '-',
            price: '-',
            total: 0,
            isEmpty: true
          });
        }
      }

      joinPutBackRows(boxes);

      const fbsHistTotals = appendDayReportFullBookSales(dedupedOnDate, boxes, priceMap, state, histEng, histJur);
      totalTickets += fbsHistTotals.addedTickets;
      totalInstantSales += fbsHistTotals.addedSales;

      const priceBreakdown = Array.from(priceMap.entries())
        .map(([price, data]) => ({ price, count: data.count, total: data.total }))
        .sort((a, b) => a.price - b.price);

      const shifts = shiftsOnDate.map((h, idx) => {
        const sNum = h.shiftNumber || (idx + 1);
        const cName = h.cashier || h.cashierName || state?.cashierName || '—';
        const sStart = h.startedAt ? new Date(h.startedAt).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true }) : '—';
        const sEnd = h.endedAt ? new Date(h.endedAt).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true }) : '—';
        const totals = resolveHistoricalShiftTotals(h);
        return {
          id: sNum,
          name: `Shift #${sNum} · ${cName}`,
          cashier: cName,
          time: `${sStart} – ${sEnd}`,
          total: totals.sales,
          tickets: totals.tickets,
          isOpen: false
        };
      });

      const shiftsSummary = shifts.map(s => `${s.name.replace('Shift #', '#')} (${s.time})`).join(' · ');
      const shiftsCount = `${shifts.length} shift${shifts.length === 1 ? '' : 's'}`;
      const subtitle = `${dayName}, ${monthName} ${dayNum}, ${yearNum} · ${shiftsCount} · Closed ${closeTime} by ${user}`;
      const histFin = buildReportFinancialSummary({
        totalInstantSales,
        soldOutCount,
        returnedCount,
        genuineSoldOuts,
        state,
        activeSlots: (latestShift.slotsSnapshot || []).filter(isBoxActive),
        pastShifts: shiftsOnDate,
        isDailyMode: true,
        liveOnly: false,
        jurisdiction: histJur
      });

      return {
        isLive: true,
        isDailyMode: true,
        reportHeading: 'Day Report',
        reportTitle: 'Day Report',
        storeName: state?.storeName || earliestShift.storeName || '',
        storeAddress: state?.storeAddress || earliestShift.storeAddress || '',
        storeId: state?.storeId || earliestShift.storeId || null,
        lotteryJurisdiction: histJur,
        subtitle,
        date: dateStr,
        reportDate: dateStr,
        reportTime: closeTime,
        dateRange: dateStr,
        generatedTime: `${monthName} ${dayNum}, ${closeTime}`,
        openedTime: openTime,
        closedTime: closeTime,
        userId: user,
        shifts,
        shiftsCount,
        shiftsSummary,
        totalInstantSales,
        totalTickets,
        soldOutCount,
        soldOutBox,
        returnedCount,
        ...histFin,
        priceBreakdown,
        boxes
      };
    }

    // No shifts on this date (zero mock reference shifts: all reports are real)
    const dObj = parseFlexibleDate(targetDate) || new Date();
    const dateStr = dObj.toLocaleDateString('en-US', { month: '2-digit', day: '2-digit', year: 'numeric' });
    return {
      isLive: true,
      isDailyMode: true,
      reportHeading: 'Day Report',
      reportTitle: 'Day Report',
      storeName: state?.storeName || '',
      storeAddress: state?.storeAddress || '',
      storeId: state?.storeId || null,
      lotteryJurisdiction: resolveStateEngineCtx(state).jurisdiction || null,
      subtitle: `${dateStr} · 0 shifts`,
      date: dateStr,
      reportDate: dateStr,
      reportTime: '',
      dateRange: dateStr,
      generatedTime: dateStr,
      openedTime: '-',
      closedTime: '-',
      userId: state?.cashierName || '—',
      shifts: [],
      shiftsCount: '0 shifts',
      shiftsSummary: 'No shifts recorded',
      totalInstantSales: 0,
      totalScratcherSales: 0,
      totalTickets: 0,
      soldOutCount: 0,
      soldOutBox: '-',
      returnedCount: 0,
      cashes: 0,
      onlineSales: 0,
      onlineCashes: 0,
      totalSales: 0,
      totalCashes: 0,
      totalDrop: 0,
      expectedCash: Number(state?.drawerFloat || 0),
      scratchProfit: calculateScratchProfit(0, resolveStateEngineCtx(state).jurisdiction || null),
      activations: [],
      soldOut: [],
      inventoryStats: { openingCount: 0, endingCount: 0, activations: 0, sold: 0, discontinued: 0, removed: 0, backInventory: 0, totalInventory: 0, activeValue: 0 },
      priceBreakdown: [],
      boxes: showEmptyBoxes ? Array.from({ length: getConfiguredTotalBoxes(state) }, (_, i) => ({
        box: i + 1,
        pack: '---',
        game: 'EMPTY',
        name: 'EMPTY',
        open: '-',
        close: '-',
        sold: '-',
        price: '-',
        total: 0,
        isEmpty: true
      })) : []
    };
  }

  // =========================================================================
  // 2. LIVE TODAY CALCULATION (current business day: closed shifts + live shift)
  // =========================================================================
  const dateStr = now.toLocaleDateString('en-US', { month: '2-digit', day: '2-digit', year: 'numeric' });
  const timeStr = now.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
  const dayName = now.toLocaleDateString('en-US', { weekday: 'long' });
  const monthName = now.toLocaleDateString('en-US', { month: 'short' });
  const dayNum = now.getDate();
  const yearNum = now.getFullYear();

  const openTime = state?.shiftStartedAt
    ? new Date(state.shiftStartedAt).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true })
    : '-';

  const user = state?.cashierName || '—';
  const isDailyMode = state?.settings?.operationMode !== 'SHIFTS';
  const aggregateDay = true; // Day Report always shows complete calendar day across all closed shifts + current shift

  let totalTickets = 0;
  let totalInstantSales = 0;
  const priceMap = new Map();
  const boxes = [];

  const isToday = (dStr) => {
    if (!dStr) return false;
    const d = new Date(dStr);
    return d.getFullYear() === now.getFullYear() &&
      d.getMonth() === now.getMonth() &&
      d.getDate() === now.getDate();
  };

  // Find all past shifts that completed today
  const todayPastShifts = (state?.shiftHistory || [])
    .filter(h => isToday(h.endedAt || h.startedAt))
    .sort(compareShiftsChronologically);

  const reportEng = resolveStateEngineCtx(state);
  const reportJur = reportEng.ok ? reportEng.jurisdiction : null;

  // Day Report finds the day's true opening ticket across ALL shifts today for this exact physical pack
  const putBacks = getPutBackSoldOuts(state);
  const pastShiftsOfPack = (slot) => shiftsSinceSoldOut(todayPastShifts, slot, reportJur, s =>
    s && Number(s.boxNumber) === Number(slot.boxNumber) && s.packNumber && matchStoreLotteryPack(s, slot, state?.customGames, reportJur, state?.storeId), putBacks
  );
  const getDayOpenTicket = (slot) => {
    if (aggregateDay && slot?.boxNumber && slot?.packNumber && todayPastShifts.length > 0) {
      for (const h of pastShiftsOfPack(slot)) {
        if (!Array.isArray(h.slotsSnapshot)) continue;
        const pastSlot = h.slotsSnapshot.find(s =>
          s && Number(s.boxNumber) === Number(slot.boxNumber) && s.packNumber && (
            reportEng.ok
              ? matchStoreLotteryPack(s, slot, state?.customGames, reportJur, state?.storeId)
              : isStrictPackCollision(s, slot, state?.customGames, null)
          )
        );
        if (pastSlot && typeof pastSlot.startTicket === 'number') {
          return pastSlot.startTicket;
        }
      }
    }
    return (slot && typeof slot.startTicket === 'number') ? slot.startTicket : 0;
  };

  // Aggregate sold out packs belonging to today (both past shifts and current shift) & deduplicate
  const allSoldOutToday = [];
  if (aggregateDay) {
    todayPastShifts.forEach(h => {
      (h.soldOutSnapshot || []).forEach(so => allSoldOutToday.push(so));
    });
  }
  (state?.soldOutThisShift || []).forEach(so => allSoldOutToday.push(so));

  const dedupedToday = deduplicateSoldOutRecords(withRealPutBacks(allSoldOutToday, putBacks), {
    includeReturns: true,
    customGames: state?.customGames,
    jurisdiction: reportJur,
    storeId: state?.storeId,
    storesList: state?.storesList || []
  });
  const genuineSoldOuts = dedupedToday.filter(isTrueSoldOutRecord);
  const returnedRecords = dedupedToday.filter(sp => sp && sp.isReturned);
  let soldOutCount = genuineSoldOuts.length;
  let soldOutBox = genuineSoldOuts.length > 0 ? (genuineSoldOuts[0].boxNumber ? `Box ${genuineSoldOuts[0].boxNumber}` : 'Full book sale') : '-';
  const returnedCount = returnedRecords.length;

  const maxBox = Math.max(getConfiguredTotalBoxes(state), ...(state.slots || []).map(s => s.boxNumber || 0));

  for (let b = 1; b <= maxBox; b++) {
    const slot = (state.slots || []).find(s => Number(s.boxNumber) === b);
    const soldPacks = dedupedToday.filter(so => !so.isFullBookSale && Number(so.boxNumber) === b);
    let boxHasRows = false;

    // 1. Include any packs that sold out or were returned in this box today (include prior same-day shift active sales before sellout)
    if (soldPacks.length > 0) {
      soldPacks.forEach(sp => {
        const life = computeSameDaySoldOutLifecycle(sp, aggregateDay ? todayPastShifts : [], b, state, reportEng, reportJur);
        totalTickets += life.sold;
        totalInstantSales += life.total;

        const pEntry = priceMap.get(life.price) || { count: 0, total: 0 };
        pEntry.count += life.sold;
        pEntry.total += life.total;
        priceMap.set(life.price, pEntry);

        const gTitle = sp.gameName || 'Scratch-off';
        boxes.push({
          box: b,
          pack: sp.packNumber,
          gameNumber: sp.barcodePrefix || '',
          game: gTitle,
          name: gTitle,
          open: String(life.openPos).padStart(3, '0'),
          close: String(life.closePos).padStart(3, '0'),
          sold: life.sold,
          soldLabel: sp.isReturned ? 'RETURNED' : (life.sold === 0 ? 'Sold Out (0 sold)' : 'SOLD OUT'),
          highlight: sp.isReturned ? 'purple' : 'red',
          price: life.price,
          total: life.total,
          packSize: life.packSize,
          ...(isCountUpOnly(sp, { jurisdiction: reportJur, ...(reportEng?.stateCode ? { stateCode: reportEng.stateCode } : {}) })
            ? { isCountdown: false }
            : (typeof sp.isCountdown === 'boolean' ? { isCountdown: sp.isCountdown } : { isCountdown: life.isCountdown })),
          isSoldOut: !sp.isReturned,
          isReturned: Boolean(sp.isReturned),
          ...(sp.putBackLater ? { putBackPart: true } : {})
        });
        boxHasRows = true;
      });
    }

    // 2. Include slot itself if explicitly SOLD_OUT this shift (not carriedOverSoldOut) and not already in soldPacks
    const alreadyInSoldPacks = slot ? soldPacks.some(sp => isSameSoldOutPackForBoxReport(sp, slot, {
      customGames: state?.customGames,
      jurisdiction: reportJur,
      storeId: state?.storeId,
      storesList: state?.storesList || []
    })) : false;
    if (isBoxSoldOut(slot) && !slot.carriedOverSoldOut && !alreadyInSoldPacks) {
      const life = computeSameDaySoldOutLifecycle(slot, aggregateDay ? todayPastShifts : [], b, state, reportEng, reportJur);
      totalTickets += life.sold;
      totalInstantSales += life.total;
      const pEntry = priceMap.get(life.price) || { count: 0, total: 0 };
      pEntry.count += life.sold;
      pEntry.total += life.total;
      priceMap.set(life.price, pEntry);
      soldOutCount++;
      if (soldOutBox === '-') soldOutBox = `Box ${b}`;
      const gTitle = slot.gameName || 'Scratch-off';
      boxes.push({
        box: b,
        pack: slot.packNumber,
        gameNumber: slot.barcodePrefix || '',
        game: gTitle,
        name: gTitle,
        open: String(life.openPos).padStart(3, '0'),
        close: String(life.closePos).padStart(3, '0'),
        sold: life.sold,
        soldLabel: life.sold === 0 ? 'Sold Out (0 sold)' : 'SOLD OUT',
        highlight: 'red',
        price: life.price,
        total: life.total,
        packSize: life.packSize,
        isSoldOut: true
      });
      boxHasRows = true;
    }

    // 3. Include the currently active pack in this box (if any)
    if (isBoxActive(slot)) {
      const stateFirstTicket = getStateFirstTicketNumber(slot, { ...reportEng, stateConfig: state?.stateConfig });
      const openTix = aggregateDay
        ? getDayOpenTicket(slot)
        : (typeof slot.startTicket === 'number' ? slot.startTicket : stateFirstTicket);
      let closeTix = typeof slot.currentTicket === 'number' ? slot.currentTicket : openTix;
      const isClosedUnverified = Boolean(
        (state?.shiftStatus === 'SHIFT_ENDED' || state?.shiftStatus === 'SCANNING_END_SHIFT') &&
        !slot.scannedInEndShift &&
        (slot.declaredOutThere || slot.endShiftResolution === 'CARRY_FORWARD' || slot.scannedInEndShift === false || !(slot.ticketsSold > 0))
      );
      let forceZero = false;
      if (isClosedUnverified) {
        const verifiedPrevClose = aggregateDay
          ? findLastVerifiedCloseTicket(pastShiftsOfPack(slot), b, slot, state, reportEng, reportJur)
          : null;
        if (verifiedPrevClose !== null) {
          closeTix = verifiedPrevClose;
        } else {
          forceZero = true;
        }
      }
      const effDir = slot.numberingDirection || reportEng?.numberingDirection || state?.stateConfig?.numberingDirection;
      const sold = forceZero ? 0 : calculateSlotSoldTickets({
        ...slot,
        ...(effDir ? { numberingDirection: effDir } : {}),
        startTicket: openTix,
        currentTicket: closeTix,
        ...(aggregateDay && openTix !== slot.startTicket ? { packCumulativeSoldBase: 0 } : {}),
        packSize: resolvePackSizeForRecord({ ...slot, stateConfig: slot.stateConfig || reportEng?.stateConfig || state?.stateConfig }, state?.customGames, reportJur)
      }, null, null, reportEng);
      const price = Number(slot.price) || 1;
      const rowTotal = sold * price;

      totalTickets += sold;
      totalInstantSales += rowTotal;

      const pEntry = priceMap.get(price) || { count: 0, total: 0 };
      pEntry.count += sold;
      pEntry.total += rowTotal;
      priceMap.set(price, pEntry);

      const gTitle = slot.gameName || 'Scratch-off';
      const isDeclaredOutLive = Boolean(slot.declaredOutThere || slot.endShiftResolution === 'CARRY_FORWARD');
      const unscannedLabelLive = forceZero
        ? (isDeclaredOutLive ? 'MANUALLY DECLARED OUT THERE — NOT SCANNED' : 'EXCLUDED — NOT SCANNED')
        : '';
      boxes.push({
        box: b,
        pack: slot.packNumber,
        gameNumber: slot.barcodePrefix || '',
        game: gTitle,
        name: gTitle,
        open: String(openTix).padStart(3, '0'),
        close: String(closeTix).padStart(3, '0'),
        sold,
        ...(forceZero ? {
          isUnscanned: true,
          isDeclaredOutThere: isDeclaredOutLive,
          soldLabel: unscannedLabelLive,
          highlight: isDeclaredOutLive ? 'amber' : 'muted'
        } : {
          highlight: ''
        }),
        price,
        total: rowTotal,
        packSize: resolvePackSizeForRecord(slot, state?.customGames, reportJur),
        ...(isCountUpOnly(slot, { jurisdiction: reportJur, ...(reportEng?.stateCode ? { stateCode: reportEng.stateCode } : {}) })
          ? { isCountdown: false }
          : (typeof slot.isCountdown === 'boolean' ? { isCountdown: slot.isCountdown } : {})),
        isSoldOut: false
      });
      boxHasRows = true;
    } else if (!boxHasRows && isBoxSoldOut(slot) && slot.carriedOverSoldOut) {
      const gTitle = slot.gameName || 'Scratch-off';
      boxes.push({
        box: b,
        pack: slot.packNumber,
        gameNumber: slot.barcodePrefix || '',
        game: gTitle,
        name: gTitle,
        open: String(slot.startTicket || 0).padStart(3, '0'),
        close: String(slot.currentTicket ?? slot.packSize ?? 0).padStart(3, '0'),
        sold: 0,
        soldLabel: 'SOLD OUT (Prior Shift)',
        highlight: 'rose',
        price: Number(slot.price) || 1,
        total: 0,
        isSoldOut: false,
        isCarriedSoldOut: true
      });
      boxHasRows = true;
    } else if (!boxHasRows && showEmptyBoxes) {
      boxes.push({
        box: b,
        pack: '---',
        game: 'EMPTY',
        name: 'EMPTY',
        open: '-',
        close: '-',
        sold: '-',
        price: '-',
        total: 0,
        isEmpty: true
      });
    }
  }

  joinPutBackRows(boxes);

  const fbsLiveTotals = appendDayReportFullBookSales(dedupedToday, boxes, priceMap, state, reportEng, reportJur);
  totalTickets += fbsLiveTotals.addedTickets;
  totalInstantSales += fbsLiveTotals.addedSales;

  // Price breakdown sorted by price ascending
  const priceBreakdown = Array.from(priceMap.entries())
    .map(([price, data]) => ({ price, count: data.count, total: data.total }))
    .sort((a, b) => a.price - b.price);

  // Shift breakdown
  const shifts = [];

  if (Array.isArray(state?.shiftHistory)) {
    state.shiftHistory.filter(h => isToday(h.endedAt || h.startedAt)).forEach((h, idx) => {
      const sNum = h.shiftNumber || (idx + 1);
      const cName = h.cashierName || h.cashier || 'Cashier';
      const sStart = h.startedAt ? new Date(h.startedAt).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true }) : '—';
      const sEnd = h.endedAt ? new Date(h.endedAt).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true }) : '—';
      const totals = resolveHistoricalShiftTotals(h);
      shifts.push({
        id: sNum,
        name: `Shift #${sNum} · ${cName}`,
        cashier: cName,
        time: `${sStart} – ${sEnd}`,
        total: totals.sales,
        tickets: totals.tickets,
        isOpen: false
      });
    });
  }

  // Current open/closed shift
  const currentShiftNum = state?.shiftNumber || (shifts.length + 1);
  const currentShiftName = isDailyMode
    ? `Day · ${user}`
    : `Shift #${currentShiftNum} · ${user}`;
  const isCurrentEnded = state?.shiftStatus === 'SHIFT_ENDED';
  const currentCloseTime = (isCurrentEnded && state?.shiftEndedAt)
    ? new Date(state.shiftEndedAt).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true })
    : (isCurrentEnded ? timeStr : 'Present');
  const currentShiftTime = `${openTime} – ${currentCloseTime}`;
  const putBackOver = getPutBackOvercount(todayPastShifts, putBacks);
  const pastShiftsSales = shifts.reduce((acc, s) => acc + (s.total || 0), 0) - putBackOver.sales;
  const pastShiftsTickets = shifts.reduce((acc, s) => acc + (s.tickets || 0), 0) - putBackOver.tickets;
  const isShiftActive = state?.shiftStatus === 'IN_PROGRESS' || isCurrentEnded || Boolean(state?.shiftStartedAt) || (totalInstantSales > 0 || totalTickets > 0);
  if (isShiftActive) {
    shifts.push({
      id: currentShiftNum,
      name: currentShiftName,
      cashier: user,
      time: currentShiftTime,
      total: Math.max(0, totalInstantSales - pastShiftsSales),
      tickets: Math.max(0, totalTickets - pastShiftsTickets),
      isOpen: !isCurrentEnded
    });
  }

  const shiftsSummary = shifts.length > 0
    ? shifts.map(s => `${s.name.replace('Shift #', '#')} (${s.time})`).join(' · ')
    : 'No shifts recorded';
  const shiftsCount = shifts.length === 0
    ? '0 shifts'
    : (isDailyMode ? '1 day' : `${shifts.length} shift${shifts.length === 1 ? '' : 's'}`);
  const reportHeading = 'Day Report';
  const reportTitle = 'Day Report';
  const subtitle = shifts.length > 0
    ? `${dayName}, ${monthName} ${dayNum}, ${yearNum} · ${shiftsCount} · open since ${openTime} by ${user}`
    : `${dayName}, ${monthName} ${dayNum}, ${yearNum} · 0 shifts`;

  const liveFin = buildReportFinancialSummary({
    totalInstantSales,
    soldOutCount,
    returnedCount,
    genuineSoldOuts,
    state,
    activeSlots: (state?.slots || []).filter(isBoxActive),
    pastShifts: todayPastShifts,
    isDailyMode: aggregateDay,
    liveOnly: true,
    jurisdiction: reportJur
  });

  return {
    isLive: true,
    isDailyMode,
    reportHeading,
    reportTitle,
    storeName: state?.storeName || '',
    storeAddress: state?.storeAddress || '',
    storeId: state?.storeId || null,
    lotteryJurisdiction: reportJur,
    subtitle,
    date: dateStr,
    reportDate: dateStr,
    reportTime: timeStr,
    dateRange: dateStr,
    generatedTime: `${monthName} ${dayNum}, ${timeStr}`,
    openedTime: openTime,
    closedTime: timeStr,
    userId: user,
    shifts,
    shiftsCount,
    shiftsSummary,
    totalInstantSales,
    totalTickets,
    soldOutCount,
    soldOutBox,
    returnedCount,
    ...liveFin,
    priceBreakdown,
    boxes
  };
}

/**
 * Computes a side-by-side comparison between Today's complete daily report and
 * Yesterday's complete daily report using the exact same calculation rules and
 * accounting fields.
 */
export function getTodayVsYesterdayComparison(state) {
  const now = new Date();
  const isToday = (dStr) => {
    if (!dStr) return false;
    const d = new Date(dStr);
    return d.getFullYear() === now.getFullYear() &&
      d.getMonth() === now.getMonth() &&
      d.getDate() === now.getDate();
  };
  const isYesterday = (dStr) => {
    if (!dStr) return false;
    const d = new Date(dStr);
    const y = new Date(now);
    y.setDate(now.getDate() - 1);
    return d.getFullYear() === y.getFullYear() &&
      d.getMonth() === y.getMonth() &&
      d.getDate() === y.getDate();
  };

  const todayDateStr = now.toLocaleDateString('en-US', { month: '2-digit', day: '2-digit', year: 'numeric' });
  const yDate = new Date(now);
  yDate.setDate(now.getDate() - 1);
  const yesterdayDateStr = yDate.toLocaleDateString('en-US', { month: '2-digit', day: '2-digit', year: 'numeric' });

  const cmpEng = resolveStateEngineCtx(state);
  const cmpJur = cmpEng.ok ? cmpEng.jurisdiction : (state?.lotteryJurisdiction || null);
  const dedupOpts = {
    includeReturns: true,
    customGames: state?.customGames,
    jurisdiction: cmpJur,
    storeId: state?.storeId,
    storesList: state?.storesList || []
  };

  // 1. TODAY'S TOTALS (past closed shifts of today + current shift)
  const todayPastShifts = (state?.shiftHistory || []).filter(h => isToday(h.endedAt || h.startedAt));
  const cmpPutBacks = getPutBackSoldOuts(state);
  const todayOver = getPutBackOvercount(todayPastShifts, cmpPutBacks);
  const todayPastTickets = todayPastShifts.reduce((acc, h) => acc + resolveHistoricalShiftTotals(h).tickets, 0) - todayOver.tickets;
  const todayPastRevenue = todayPastShifts.reduce((acc, h) => acc + resolveHistoricalShiftTotals(h).sales, 0) - todayOver.sales;
  const todayPastCashes = todayPastShifts.reduce((acc, h) => acc + Number(h.cashes || 0), 0);
  const todayPastOnline = todayPastShifts.reduce((acc, h) => acc + Number(h.onlineSales || 0), 0);
  const todayPastOnlineCashes = todayPastShifts.reduce((acc, h) => acc + Number(h.onlineCashes || 0), 0);
  const todayPastActivations = todayPastShifts.reduce((acc, h) => acc + Number(h.activationsCount || 0), 0);
  const todayPastSoldOuts = todayPastShifts.reduce(
    (acc, h) => acc + deduplicateSoldOutRecords(Array.isArray(h.soldOutSnapshot) ? h.soldOutSnapshot : [], { ...dedupOpts, includeReturns: false }).length,
    0
  );

  // Current shift sales (unscanned/declared-out-there slots must never invent sales on closed/closing shifts)
  let currentShiftTickets = 0;
  let currentShiftRevenue = 0;
  const isClosedOrClosingCmp = (state?.shiftStatus === 'SHIFT_ENDED' || state?.shiftStatus === 'SCANNING_END_SHIFT');
  (state?.slots || []).forEach(s => {
    if (isBoxActive(s)) {
      const isUnverifiedCmp = Boolean(
        s.declaredOutThere ||
        s.endShiftResolution === 'CARRY_FORWARD' ||
        (isClosedOrClosingCmp && !s.scannedInEndShift && (s.scannedInEndShift === false || !(Number(s.ticketsSold) > 0)))
      );
      const sSold = isUnverifiedCmp ? 0 : calculateSlotSoldTickets(s);
      currentShiftTickets += sSold;
      currentShiftRevenue += sSold * (s.price || 0);
    }
  });
  const dedupedCurrentSoldOut = deduplicateSoldOutRecords(state?.soldOutThisShift || [], dedupOpts);
  dedupedCurrentSoldOut.forEach(so => {
    const sSold = calculateSoldOutRecordTickets(so);
    currentShiftTickets += sSold;
    currentShiftRevenue += calculateSoldOutRecordSalesAmount(so);
  });

  const currentCashes = Number(state?.cashes || 0);
  const currentOnline = Number(state?.onlineSales || 0);
  const currentOnlineCashes = Number(state?.onlineCashes || 0);
  const currentActivations = (state?.slots || []).filter(s => isBoxActive(s) && s.activatedThisShift).length;
  const currentSoldOuts = dedupedCurrentSoldOut.filter(isTrueSoldOutRecord).length;

  const todayTotalTickets = todayPastTickets + currentShiftTickets;
  const todayTotalSales = todayPastRevenue + currentShiftRevenue;
  const todayTotalCashes = todayPastCashes + currentCashes;
  const todayTotalOnline = todayPastOnline + currentOnline;
  const todayTotalOnlineCashes = todayPastOnlineCashes + currentOnlineCashes;
  const todayNetSettlement = (todayTotalSales + todayTotalOnline) - (todayTotalCashes + todayTotalOnlineCashes);
  const todayActivations = todayPastActivations + currentActivations;
  const todaySoldOuts = todayPastSoldOuts + currentSoldOuts;

  const todayReport = {
    date: todayDateStr,
    totalTickets: todayTotalTickets,
    totalSales: todayTotalSales,
    cashCollected: todayTotalCashes,
    onlineSales: todayTotalOnline,
    onlineCashes: todayTotalOnlineCashes,
    netSettlement: todayNetSettlement,
    packsActivated: todayActivations,
    packsSoldOut: todaySoldOuts,
    shiftsCount: todayPastShifts.length + ((state?.shiftStatus === 'IN_PROGRESS' || state?.shiftStatus === 'SCANNING_END_SHIFT') ? 1 : 0),
    discrepancies: state?.dayReportAdjustments || null
  };

  // 2. YESTERDAY'S TOTALS (from actual recorded shift history of yesterday)
  const yesterdayShifts = (state?.shiftHistory || []).filter(h => isYesterday(h.endedAt || h.startedAt));
  const yesterdayOver = getPutBackOvercount(yesterdayShifts, cmpPutBacks);
  const yesterdayTickets = yesterdayShifts.reduce((acc, h) => acc + resolveHistoricalShiftTotals(h).tickets, 0) - yesterdayOver.tickets;
  const yesterdayRevenue = yesterdayShifts.reduce((acc, h) => acc + resolveHistoricalShiftTotals(h).sales, 0) - yesterdayOver.sales;
  const yesterdayCashes = yesterdayShifts.reduce((acc, h) => acc + Number(h.cashes || 0), 0);
  const yesterdayOnline = yesterdayShifts.reduce((acc, h) => acc + Number(h.onlineSales || 0), 0);
  const yesterdayOnlineCashes = yesterdayShifts.reduce((acc, h) => acc + Number(h.onlineCashes || 0), 0);
  const yesterdayNetSettlement = (yesterdayRevenue + yesterdayOnline) - (yesterdayCashes + yesterdayOnlineCashes);
  const yesterdayActivations = yesterdayShifts.reduce((acc, h) => acc + Number(h.activationsCount || 0), 0);
  const yesterdaySoldOuts = yesterdayShifts.reduce((acc, h) => acc + (Array.isArray(h.soldOutSnapshot) ? h.soldOutSnapshot.length : 0), 0);

  const yesterdayReport = {
    date: yesterdayDateStr,
    totalTickets: yesterdayTickets,
    totalSales: yesterdayRevenue,
    cashCollected: yesterdayCashes,
    onlineSales: yesterdayOnline,
    onlineCashes: yesterdayOnlineCashes,
    netSettlement: yesterdayNetSettlement,
    packsActivated: yesterdayActivations,
    packsSoldOut: yesterdaySoldOuts,
    shiftsCount: yesterdayShifts.length,
    discrepancies: null
  };

  return {
    today: todayReport,
    yesterday: yesterdayReport,
    differences: {
      ticketsDelta: todayTotalTickets - yesterdayTickets,
      salesDelta: todayTotalSales - yesterdayRevenue,
      cashDelta: todayTotalCashes - yesterdayCashes,
      netSettlementDelta: todayNetSettlement - yesterdayNetSettlement
    }
  };
}

if (typeof window !== 'undefined') {
  window.getTodayVsYesterdayComparison = getTodayVsYesterdayComparison;
}
