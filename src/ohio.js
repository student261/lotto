// ============================================================================
// LOTTO TRACK PRO — OHIO LOTTERY MODULE
// Everything that is special for Ohio lives here: barcode reader, game list, book identity, backward counting.
// Printed ticket: GGGG-BBBBBBB-TTT-C (4-digit game, 7-digit book, 3-digit ticket, 1 check digit). Example 1108-0157745-029-0.
// Scanned barcode (ITF): the same 15 digits + 5 hidden digits that are not printed. Example 11080157745029071960.
// ============================================================================
import { parseStrictJurisdictionCode, stripScannerPrefix, stripLeadingZeroPadding } from './scel.js';

// The ONE place for Ohio's first ticket number (0 = 000..size-1, 1 = 001..size). Owner confirms it with a real new book.
export const OHIO_FIRST_TICKET_NUMBER = 0;

export const OHIO_WRONG_BARCODE_MESSAGE = 'Wrong barcode. Scan the barcode at the bottom of the ticket.';

// From OH_ScratchOff_Games.csv: [game number, name, price]. Tickets per book are unknown: the cashier is asked the first time.
const OHIO_GAME_LIST = [
  ["0696", "Monopoly 200X", 30],
  ["0762", "Billion", 50],
  ["0827", "50th Anniversary", 50],
  ["0847", "Bingo 50X", 10],
  ["0891", "Cash Explosion 25X", 5],
  ["1007", "Cash Plus", 10],
  ["1008", "VIP Millions", 50],
  ["1012", "Monopoly Bonus Spectacular 50X", 10],
  ["1017", "Feeling Lucky", 10],
  ["1020", "Hot 7s", 1],
  ["1021", "Win It All", 2],
  ["1023", "Casino Nights", 10],
  ["1024", "Royal Riches", 30],
  ["1028", "$300 Million Diamond Dazzler", 20],
  ["1029", "Lucky Gems Multiplier", 2],
  ["1030", "Joker's Wild", 5],
  ["1031", "$500,000 Bankroll", 10],
  ["1032", "$1,000,000 Cash Payout", 20],
  ["1033", "Winner Winner Chicken Dinner", 1],
  ["1034", "Pink Diamond", 2],
  ["1036", "White Diamonds", 10],
  ["1038", "Bingo Times 25", 5],
  ["1040", "$5, $20 or $100", 2],
  ["1042", "Mystery Multiplier", 10],
  ["1043", "Ohio Millionaire's Club", 20],
  ["1050", "$25, $50 or $250", 5],
  ["1051", "$2,000,000 Cashword", 30],
  ["1052", "Triple Tripler", 1],
  ["1053", "$500,000 Cashword", 10],
  ["1054", "Cash Explosion Cashword", 2],
  ["1055", "$50, $100 or $500", 10],
  ["1056", "$1,000,000 Cashword", 20],
  ["1063", "Luck of the Irish Tripler", 1],
  ["1064", "Gnomebody is Luckier", 2],
  ["1065", "Jackpot Party", 5],
  ["1066", "Lucky No. 7", 10],
  ["1067", "Ultimate $5,000,000", 50],
  ["1068", "Cash Explosion 10X", 2],
  ["1069", "Set For Life", 1],
  ["1070", "Set For Life", 2],
  ["1072", "Set For Life", 10],
  ["1073", "Set For Life", 20],
  ["1076", "Electric 8s", 1],
  ["1077", "Aces And 8s", 5],
  ["1078", "Cross Match Bingo", 10],
  ["1079", "Wild Cash Tripler", 30],
  ["1080", "Bingo Multiplier", 2],
  ["1081", "Triple 7s", 2],
  ["1082", "Fun 5s", 5],
  ["1083", "Money, Money, Money", 10],
  ["1084", "$1,000,000 Stacked", 20],
  ["1086", "Special Edition Cashword", 5],
  ["1087", "$25, $50 or $250", 5],
  ["1088", "Sapphire Blue 7", 1],
  ["1089", "Bonus Cash Wheel", 5],
  ["1090", "Instant Jackpot", 10],
  ["1091", "Millionaire Blowout", 50],
  ["1092", "Bingo X50", 10],
  ["1093", "Cash Explosion 25X", 5],
  ["1094", "Crazy Cash", 1],
  ["1095", "Magic 8 Ball", 2],
  ["1096", "5 Times Lucky", 5],
  ["1097", "Gold Rush", 10],
  ["1099", "Lucky Streak", 5],
  ["1100", "$100 In A Flash", 2],
  ["1101", "Casino Cash", 10],
  ["1102", "Ultimate Triple 777", 20],
  ["1103", "$5, $20 or $100", 2],
  ["1106", "Holiday Cash", 1],
  ["1107", "Sweet Riches", 2],
  ["1108", "Holiday Lucky Times 10", 5],
  ["1109", "Holiday 50X the Money", 10],
  ["1110", "$1,000,000 Merry Multiplier", 20],
  ["1111", "Merry Money Match", 30],
  ["1112", "Winter $50s", 1],
  ["1113", "2027 Multiplier", 2],
  ["1114", "The Wizard of Oz", 5],
  ["1115", "$500,000 Winter Jackpot (Gigantix)", 10],
  ["1116", "100X The Win", 20],
  ["1118", "$500,000 Cashword", 10],
  ["1124", "Spectacular Riches", 20],
  ["1125", "$1,000,000 Black Titanium", 10],
  ["1127", "Triple Tripler", 1],
  ["1134", "Crazy Cash", 1],
  ["1140", "$25, $50 or $250", 5],
  ["1141", "$2,000,000 Cashword", 30],
  ["1142", "Bingo Multiplier", 2],
  ["1143", "$1,000,000 Cashword", 20]
];

export const OHIO_GAMES = OHIO_GAME_LIST.map(([gameNumber, name, price]) => ({
  id: `oh${gameNumber}`, gameNumber, barcodePrefix: gameNumber, name, price, packSize: null, bookValue: null, jurisdiction: 'OH'
}));

/** Many Ohio games start with a prize ("$2,000,000 Cashword"). True only for an exact name of the Ohio list. */
export function isOhioGameName(name) {
  return OHIO_GAMES.some(g => g.name === name);
}

const OHIO_GAME_BY_NUMBER = new Map(OHIO_GAMES.map(g => [g.gameNumber, g]));

const isOhio = (val) => parseStrictJurisdictionCode(val) === 'OH';
const jurisdictionOf = (rec) => {
  if (typeof rec === 'string') return parseStrictJurisdictionCode(rec);
  if (!rec || typeof rec !== 'object') return null;
  return parseStrictJurisdictionCode(rec.jurisdiction) || parseStrictJurisdictionCode(rec.lotteryJurisdiction)
    || parseStrictJurisdictionCode(rec.stateCode) || parseStrictJurisdictionCode(rec.lotteryState);
};

/** True only for an Ohio book, or a record of an Ohio store. The record's own state wins over the store's. */
export function isOhioRecord(record = null, stateOrCtx = null) {
  return (jurisdictionOf(record) || jurisdictionOf(stateOrCtx)) === 'OH';
}

/** True only for an Ohio book that is sold backward (from its last ticket down to the first). */
export function isOhioBackward(record = null, stateOrCtx = null) {
  return Boolean(record && typeof record === 'object' && record.isCountdown === true && isOhioRecord(record, stateOrCtx));
}

export function getOhioLastTicketNumber(packSize) {
  return OHIO_FIRST_TICKET_NUMBER + Number(packSize) - 1;
}

/** An Ohio book is backward when it starts at its last ticket, else forward, unless the store chose the direction. */
export function resolveOhioDirection(packSize, startTicket, chosen = null) {
  if (typeof chosen === 'boolean') return chosen;
  const size = Number(packSize) || 0;
  return size >= 2 && startTicket !== null && startTicket !== undefined && Number(startTicket) >= getOhioLastTicketNumber(size);
}

/** Exact Ohio form only: 1108-0157745-029-0, 110801577450290, or the scanned 20 digits (the last 5 are ignored). Anything else is null (never guessed). */
export function matchOhioForm(raw) {
  // Some scanners put a ]C0 style mark in front or stars around the code
  const s = String(raw ?? '').replace(/[\x00-\x1F\x7F]/g, '').trim().replace(/^\][a-zA-Z]\d(?=\d{4}-|\d{15}$|\d{20}$)/, '').replace(/^\*|\*$/g, '').trim();
  const m = s.match(/^(\d{4})-(\d{7})-(\d{3})-(\d)$/) || s.match(/^(\d{4})(\d{7})(\d{3})(\d)(?:\d{5})?$/);
  if (!m || m[1] === '0000') return null;
  const isScanned20 = /^\d{20}$/.test(s);
  return { gameNumber: m[1], book: m[2], ticket: m[3], checkDigit: m[4], isDashed: s.includes('-'), isScanned20, text: isScanned20 ? s.slice(0, 15) : s };
}

/** A barcode in the exact Ohio form whose game number is in the Ohio list, else null. */
export function getOhioCatalogTicket(raw) {
  const m = matchOhioForm(stripScannerPrefix(raw));
  return m && OHIO_GAME_BY_NUMBER.has(m.gameNumber) ? m : null;
}

export function findOhioCatalogGame(gameNumber, customGames = []) {
  if (!gameNumber) return null;
  const digits = String(gameNumber).trim().replace(/^(?:oh|g)_?/i, '');
  if (!/^\d{3,4}$/.test(digits)) return null;
  const num = digits.padStart(4, '0');
  const listed = OHIO_GAME_BY_NUMBER.get(num) || null;
  const custom = (Array.isArray(customGames) ? customGames : []).find(g => g && isOhio(g.jurisdiction) &&
    String(g.barcodePrefix || g.gameNumber || '').replace(/\D/g, '').padStart(4, '0') === num) || null;
  if (listed && custom) {
    const packSize = Number(custom.packSize) > 0 ? Number(custom.packSize) : null;
    return { ...listed, packSize, bookValue: packSize ? packSize * listed.price : null };
  }
  return listed || custom;
}

export function parseOhioLotteryBarcode(raw, customGames = []) {
  const m = matchOhioForm(raw);
  if (!m) {
    return {
      isValid: false, jurisdiction: 'OH', engine: 'OH', isNonLotteryBarcode: true, isRetailProduct: false,
      error: OHIO_WRONG_BARCODE_MESSAGE, raw
    };
  }
  const text = `${m.gameNumber}-${m.book}-${m.ticket}-${m.checkDigit}`;
  const game = findOhioCatalogGame(m.gameNumber, customGames);
  const packSize = Number(game?.packSize) > 0 ? Number(game.packSize) : null;
  // The check digit belongs to the ticket, not to the book: it is read, never checked and never part of the book number.
  const ticket = {
    jurisdiction: 'OH',
    engine: 'OH',
    isPackBarcode: false,
    gameNumber: m.gameNumber,
    basePackNumber: m.book,
    packNumber: m.book,
    rawPackNumber: m.book,
    packClean: m.book,
    packCombined: m.book,
    ticketNumber: Number(m.ticket),
    ticketString: m.ticket,
    ticketCheckDigit: m.checkDigit,
    checkDigit: null,
    checkCode: null,
    securityCode: null,
    hasExplicitSecurityCode: false,
    bracketPackSize: null,
    standardBarcode: text,
    canonicalId: text,
    fullId: text,
    displayBarcode: text,
    raw
  };
  if (!game) {
    return {
      ...ticket, isValid: false, isUncatalogued: true, isUnknownGame: true, isNonLotteryBarcode: true, isRetailProduct: false,
      error: OHIO_WRONG_BARCODE_MESSAGE, game: null, price: null, packSize: null, bookValue: null
    };
  }
  return { ...ticket, isValid: true, game: { ...game, packSize }, price: game.price ?? null, packSize, gameName: game.name };
}

export function formatOhioPackNumber(packOrItem, fallback = '') {
  if (!packOrItem) return fallback;
  const raw = typeof packOrItem === 'object'
    ? (packOrItem.packNumber || packOrItem.basePackNumber || packOrItem.pack || packOrItem.canonicalPack || '')
    : packOrItem;
  const s = String(raw || '').trim();
  if (!s || s === '---' || s === '—') return s || fallback;
  const m = matchOhioForm(s);
  if (m) return m.book;
  const digits = s.replace(/^#/, '');
  return /^\d{1,7}$/.test(digits) ? digits.padStart(7, '0') : s;
}

export function extractOhioPackNumber(parsed, rawBarcode = '', fallbackPack = '') {
  const own = parsed && isOhio(parsed.jurisdiction) ? String(parsed.packNumber || '').trim() : '';
  if (/^\d{7}$/.test(own)) return own;
  return matchOhioForm(rawBarcode)?.book || formatOhioPackNumber(fallbackPack, String(fallbackPack || '').trim());
}

export function extractOhioGameNumber(rec, customGames = []) {
  if (!rec) return '';
  if (typeof rec === 'string') return matchOhioForm(rec)?.gameNumber || '';
  for (const v of [rec.barcodePrefix, rec.gameCode, rec.gameNumber]) {
    const d = String(v || '').replace(/\D/g, '');
    if (/^\d{3,4}$/.test(d)) return d.padStart(4, '0');
  }
  const byId = String(rec.gameId || '').trim().match(/^(?:oh|g)_?(\d{3,4})$/i);
  if (byId) return byId[1].padStart(4, '0');
  const scans = Array.isArray(rec.scannedBarcodes) ? rec.scannedBarcodes.slice(0, 1).map(b => (typeof b === 'string' ? b : (b?.standardBarcode || b?.barcode))) : [];
  for (const bc of [rec.pendingEndShiftBarcode, rec.standardBarcode, rec.originalBarcode, rec.displayBarcode, rec.barcode, ...scans]) {
    const m = bc && matchOhioForm(bc);
    if (m) return m.gameNumber;
  }
  const name = String(rec.gameName || '').replace(/^\$\d+(?:\.\d+)?\s*/, '').trim().toLowerCase();
  if (!name) return '';
  const own = (Array.isArray(customGames) ? customGames : []).filter(g => g && isOhio(g.jurisdiction));
  const hits = new Set([...OHIO_GAMES, ...own].filter(g => String(g.name || '').trim().toLowerCase() === name).map(g => String(g.barcodePrefix || g.gameNumber || '')));
  return hits.size === 1 ? [...hits][0] : '';
}

export function extractOhioCanonicalPackIdentity(input, customGames = []) {
  const other = typeof input === 'object' ? parseStrictJurisdictionCode(input?.jurisdiction) : null;
  const usable = Boolean(input) && (!other || other === 'OH');
  const book = usable ? formatOhioPackNumber(input, '') : '';
  const isComplete = /^\d{7}$/.test(book);
  return {
    jurisdiction: other || 'OH',
    gameNumber: usable ? extractOhioGameNumber(input, customGames) : '',
    gameId: usable && input.gameId ? String(input.gameId).trim() : '',
    canonicalPack: book === '---' || book === '—' ? '' : book,
    basePack: isComplete ? book : '',
    checkDigit: '',
    displayPack: book,
    isComplete,
    isLegacyIncomplete: false,
    legacySixDigit: ''
  };
}

export function matchOhioPack(packA, packB, customGames = []) {
  if (!packA || !packB) return false;
  const a = extractOhioCanonicalPackIdentity(packA, customGames);
  const b = extractOhioCanonicalPackIdentity(packB, customGames);
  if (a.jurisdiction !== 'OH' || b.jurisdiction !== 'OH' || !a.canonicalPack || a.canonicalPack !== b.canonicalPack) return false;
  return !(a.gameNumber && b.gameNumber && a.gameNumber !== b.gameNumber);
}

/**
 * Tickets sold from an Ohio backward book in this shift. The scanned ticket is the NEXT one to sell:
 * open 049, close 040 = 9 sold. Sold out counts the first ticket too: open 049 = 50 sold.
 */
export function calculateOhioBackwardSold(slot, closingTicket, packSize) {
  const first = OHIO_FIRST_TICKET_NUMBER;
  const size = Number(packSize) || 0;
  const startRaw = slot.startTicket ?? slot.openTicket ?? (size > 0 ? getOhioLastTicketNumber(size) : first);
  const start = Number(startRaw);
  const closeRaw = closingTicket ?? slot.currentTicket ?? slot.closeTicket;
  const close = closeRaw === null || closeRaw === undefined || closeRaw === '' ? start : Number(closeRaw);
  if (!Number.isFinite(start) || !Number.isFinite(close)) return 0;
  const isPartial = Boolean(slot.isReturned || slot.isPartialTakeOut || slot.isDiscontinued || slot.isDamaged);
  const isSoldOut = !isPartial && Boolean(slot.status === 'SOLD_OUT' || slot.isSoldOut);
  // A sold-out book is saved with the first ticket as its close; a close past the book means the same.
  const isEnd = isSoldOut && (close <= first || (size > 0 && close > getOhioLastTicketNumber(size)));
  const sold = Math.max(0, isEnd ? start - first + 1 : start - close);
  return size > 0 ? Math.min(sold, size) : sold;
}

/** Tickets still in an Ohio backward book when `current` is the next ticket to sell. */
export function calculateOhioBackwardRemaining(current, packSize) {
  const left = Number(current) - OHIO_FIRST_TICKET_NUMBER + 1;
  return Math.max(0, Math.min(Number(packSize) || left, left));
}

/** A continuous 15-digit code can also be a Georgia or South Carolina scan with a zero in front. */
export function unpadOtherStateScan(raw) {
  const m = matchOhioForm(raw);
  if (!m || m.isScanned20) return raw;
  return m.isDashed ? null : (m.text.startsWith('0') ? stripLeadingZeroPadding(m.text) : null);
}

export const OHIO_LOTTERY_ENGINE = Object.freeze({
  jurisdiction: 'OH',
  name: 'Ohio Lottery',
  bookDigits: 7,
  catalog: OHIO_GAMES,
  parseBarcode: parseOhioLotteryBarcode,
  findGame: findOhioCatalogGame,
  formatPackNumber: formatOhioPackNumber,
  extractPackNumber: extractOhioPackNumber,
  getCanonicalIdentity: extractOhioCanonicalPackIdentity,
  matchPack: matchOhioPack
});
