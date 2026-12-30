// ============================================================================
// LOTTO TRACK PRO — SOUTH CAROLINA EDUCATION LOTTERY (SCEL) MODULE
// Phase 1 Foundation: Isolated Game Catalog & Printed Pack-Ticket Number Parser
// ============================================================================

import { OHIO_FIRST_TICKET_NUMBER } from './ohio.js';

// One per-state default first ticket number for GA and SC (0 = 000..packSize-1; 1 = 001..packSize).
export const DEFAULT_FIRST_TICKET_NUMBER = 0;

/**
 * Isolated South Carolina Education Lottery (SCEL) Game Catalog.
 * Contains only verified SCEL games — completely isolated from Georgia's SAMPLE_GAMES.
 */
// SC-only additions from SC_Games_with_Prices.csv (never exposed to Georgia / legacy non-SC lookups)
export const SC_CSV_ADDED_NUMBERS = new Set([
  '1578', '1613', '1626', '1648', '1658', '1660', '1666', '1667', '1668',
  '1669', '1672', '1680', '1681', '1692', '1694', '1700', '1716', '1722'
]);

// Single place to add confirmed pack sizes for the 21 null-packSize SC games once verified
// from physical ticket (RRR) brackets. Keep null until owner confirms each real pack size.
export const SC_PENDING_PACK_SIZES = Object.freeze({
  '1578': null, // Giant Jumbo Bucks ($5)
  '1613': null, // Hit $100 ($2)
  '1626': null, // Jumbo Bucks ($2)
  '1646': null, // Match 2 Win ($1)
  '1648': null, // Epic Riches ($10)
  '1658': null, // Mighty Jumbo Bucks ($10)
  '1660': null, // $100, $200 or $300! ($10)
  '1665': null, // 200X ($20)
  '1666': null, // Junior Jumbo Bucks ($1)
  '1668': null, // Star Power ($5)
  '1669': null, // Winning Spree ($10)
  '1676': null, // Cash Lines ($3)
  '1677': null, // Aces High ($1)
  '1680': null, // Tenfold Lucky ($10)
  '1681': null, // Lady Jumbo Bucks Crossword ($3)
  '1683': null, // Magnificent Jumbo Bucks ($20)
  '1688': null, // THE PRICE IS RIGHT™ ($5)
  '1691': null, // Big Match Bonus ($10)
  '1692': null, // Ultimate Millions ($20)
  '1694': null, // High Voltage ($5)
  '1700': null, // Hit $500 ($10)
});

export const SCEL_GAMES = [
  // Updated from data/SC_Games_with_Prices.csv (56 games: 39 Official SCEL, 17 scratchsmarter.com)
  // Plus 11 older SCEL games kept for existing packs. Note: 14 newly added CSV games and 7 repriced
  // games (1646, 1665, 1676, 1677, 1683, 1688, 1691) have packSize: null until confirmed by store/bracket.
  { id: 'sc1578', gameNumber: '1578', barcodePrefix: '1578', name: 'Giant Jumbo Bucks', price: 5, packSize: null, bookValue: null, jurisdiction: 'SCEL' }, // PriceSource: scratchsmarter.com (not official, confirm)
  { id: 'sc1613', gameNumber: '1613', barcodePrefix: '1613', name: 'Hit $100', price: 2, packSize: null, bookValue: null, jurisdiction: 'SCEL' }, // PriceSource: scratchsmarter.com (not official, confirm)
  { id: 'sc1618', gameNumber: '1618', barcodePrefix: '1618', name: 'In the Green', price: 5, packSize: 60, bookValue: 300, jurisdiction: 'SCEL' },
  { id: 'sc1626', gameNumber: '1626', barcodePrefix: '1626', name: 'Jumbo Bucks', price: 2, packSize: null, bookValue: null, jurisdiction: 'SCEL' }, // PriceSource: scratchsmarter.com (not official, confirm)
  { id: 'sc1646', gameNumber: '1646', barcodePrefix: '1646', name: 'Match 2 Win', price: 1, packSize: null, bookValue: null, jurisdiction: 'SCEL' },
  { id: 'sc1647', gameNumber: '1647', barcodePrefix: '1647', name: 'Quick Cash', price: 2, packSize: 150, bookValue: 300, jurisdiction: 'SCEL' }, // PriceSource: scratchsmarter.com (not official, confirm)
  { id: 'sc1648', gameNumber: '1648', barcodePrefix: '1648', name: 'Epic Riches', price: 10, packSize: null, bookValue: null, jurisdiction: 'SCEL' },
  { id: 'sc1649', gameNumber: '1649', barcodePrefix: '1649', name: 'Sapphire Surprise', price: 5, packSize: 60, bookValue: 300, jurisdiction: 'SCEL' }, // PriceSource: scratchsmarter.com (not official, confirm)
  { id: 'sc1651', gameNumber: '1651', barcodePrefix: '1651', name: 'LADY JUMBO BUCKS CROSSWORD', price: 3, packSize: 100, bookValue: 300, jurisdiction: 'SCEL' },
  { id: 'sc1652', gameNumber: '1652', barcodePrefix: '1652', name: 'BINGO', price: 5, packSize: 60, bookValue: 300, jurisdiction: 'SCEL' },
  { id: 'sc1653', gameNumber: '1653', barcodePrefix: '1653', name: 'MILLIONAIRE BONUS', price: 10, packSize: 30, bookValue: 300, jurisdiction: 'SCEL' },
  { id: 'sc1654', gameNumber: '1654', barcodePrefix: '1654', name: 'LOOSE CHANGE MULTIPLIER', price: 1, packSize: 300, bookValue: 300, jurisdiction: 'SCEL' },
  { id: 'sc1655', gameNumber: '1655', barcodePrefix: '1655', name: 'TRIPLE 333', price: 2, packSize: 150, bookValue: 300, jurisdiction: 'SCEL' },
  { id: 'sc1656', gameNumber: '1656', barcodePrefix: '1656', name: 'LUCKY MATCH DOUBLER', price: 2, packSize: 150, bookValue: 300, jurisdiction: 'SCEL' },
  { id: 'sc1657', gameNumber: '1657', barcodePrefix: '1657', name: 'LOTERIA', price: 5, packSize: 60, bookValue: 300, jurisdiction: 'SCEL' },
  { id: 'sc1658', gameNumber: '1658', barcodePrefix: '1658', name: 'Mighty Jumbo Bucks', price: 10, packSize: null, bookValue: null, jurisdiction: 'SCEL' }, // PriceSource: scratchsmarter.com (not official, confirm)
  { id: 'sc1660', gameNumber: '1660', barcodePrefix: '1660', name: '$100, $200 or $300!', price: 10, packSize: null, bookValue: null, jurisdiction: 'SCEL' }, // PriceSource: scratchsmarter.com (not official, confirm)
  { id: 'sc1661', gameNumber: '1661', barcodePrefix: '1661', name: '10X', price: 1, packSize: 300, bookValue: 300, jurisdiction: 'SCEL' },
  { id: 'sc1662', gameNumber: '1662', barcodePrefix: '1662', name: '20X', price: 2, packSize: 150, bookValue: 300, jurisdiction: 'SCEL' },
  { id: 'sc1663', gameNumber: '1663', barcodePrefix: '1663', name: '50X', price: 5, packSize: 60, bookValue: 300, jurisdiction: 'SCEL' },
  { id: 'sc1664', gameNumber: '1664', barcodePrefix: '1664', name: '100X', price: 10, packSize: 30, bookValue: 300, jurisdiction: 'SCEL' },
  { id: 'sc1665', gameNumber: '1665', barcodePrefix: '1665', name: '200X', price: 20, packSize: null, bookValue: null, jurisdiction: 'SCEL' }, // PriceSource: scratchsmarter.com (not official, confirm)
  { id: 'sc1666', gameNumber: '1666', barcodePrefix: '1666', name: 'Junior Jumbo Bucks', price: 1, packSize: null, bookValue: null, jurisdiction: 'SCEL' }, // PriceSource: scratchsmarter.com (not official, confirm)
  { id: 'sc1667', gameNumber: '1667', barcodePrefix: '1667', name: '3 Times Lucky', price: 1, packSize: 150, bookValue: 150, jurisdiction: 'SCEL' },
  { id: 'sc1668', gameNumber: '1668', barcodePrefix: '1668', name: 'Star Power', price: 5, packSize: null, bookValue: null, jurisdiction: 'SCEL' }, // PriceSource: scratchsmarter.com (not official, confirm)
  { id: 'sc1669', gameNumber: '1669', barcodePrefix: '1669', name: 'Winning Spree', price: 10, packSize: null, bookValue: null, jurisdiction: 'SCEL' },
  { id: 'sc1670', gameNumber: '1670', barcodePrefix: '1670', name: 'Hit $100', price: 2, packSize: 150, bookValue: 300, jurisdiction: 'SCEL' },
  { id: 'sc1671', gameNumber: '1671', barcodePrefix: '1671', name: 'Hit $250', price: 5, packSize: 60, bookValue: 300, jurisdiction: 'SCEL' },
  { id: 'sc1672', gameNumber: '1672', barcodePrefix: '1672', name: 'Treasure Hunt', price: 3, packSize: 100, bookValue: 300, jurisdiction: 'SCEL' }, // PriceSource: scratchsmarter.com (not official, confirm)
  { id: 'sc1673', gameNumber: '1673', barcodePrefix: '1673', name: 'SUPER LOTERIA™', price: 5, packSize: 60, bookValue: 300, jurisdiction: 'SCEL' },
  { id: 'sc1674', gameNumber: '1674', barcodePrefix: '1674', name: 'Gold Vault Extra Play', price: 10, packSize: 30, bookValue: 300, jurisdiction: 'SCEL' }, // PriceSource: scratchsmarter.com (not official, confirm)
  { id: 'sc1675', gameNumber: '1675', barcodePrefix: '1675', name: 'Tic Tac Doubler', price: 2, packSize: 150, bookValue: 300, jurisdiction: 'SCEL' },
  { id: 'sc1676', gameNumber: '1676', barcodePrefix: '1676', name: 'Cash Lines', price: 3, packSize: null, bookValue: null, jurisdiction: 'SCEL' }, // PriceSource: scratchsmarter.com (not official, confirm)
  { id: 'sc1677', gameNumber: '1677', barcodePrefix: '1677', name: 'Aces High', price: 1, packSize: null, bookValue: null, jurisdiction: 'SCEL' }, // PriceSource: scratchsmarter.com (not official, confirm)
  { id: 'sc1678', gameNumber: '1678', barcodePrefix: '1678', name: '7-11-21 Tripler', price: 2, packSize: 150, bookValue: 300, jurisdiction: 'SCEL' },
  { id: 'sc1679', gameNumber: '1679', barcodePrefix: '1679', name: 'Fivefold Lucky', price: 5, packSize: 60, bookValue: 300, jurisdiction: 'SCEL' },
  { id: 'sc1680', gameNumber: '1680', barcodePrefix: '1680', name: 'Tenfold Lucky', price: 10, packSize: null, bookValue: null, jurisdiction: 'SCEL' }, // PriceSource: scratchsmarter.com (not official, confirm)
  { id: 'sc1681', gameNumber: '1681', barcodePrefix: '1681', name: 'Lady Jumbo Bucks Crossword', price: 3, packSize: null, bookValue: null, jurisdiction: 'SCEL' }, // PriceSource: scratchsmarter.com (not official, confirm)
  { id: 'sc1682', gameNumber: '1682', barcodePrefix: '1682', name: 'Jumbo Bucks', price: 2, packSize: 150, bookValue: 300, jurisdiction: 'SCEL' },
  { id: 'sc1683', gameNumber: '1683', barcodePrefix: '1683', name: 'Magnificent Jumbo Bucks', price: 20, packSize: null, bookValue: null, jurisdiction: 'SCEL' },
  { id: 'sc1684', gameNumber: '1684', barcodePrefix: '1684', name: 'Hit $500', price: 10, packSize: 30, bookValue: 300, jurisdiction: 'SCEL' },
  { id: 'sc1685', gameNumber: '1685', barcodePrefix: '1685', name: 'Hit $50', price: 1, packSize: 300, bookValue: 300, jurisdiction: 'SCEL' },
  { id: 'sc1687', gameNumber: '1687', barcodePrefix: '1687', name: 'Junior Jumbo Bucks', price: 1, packSize: 300, bookValue: 300, jurisdiction: 'SCEL' },
  { id: 'sc1688', gameNumber: '1688', barcodePrefix: '1688', name: 'THE PRICE IS RIGHT™', price: 5, packSize: null, bookValue: null, jurisdiction: 'SCEL' },
  { id: 'sc1689', gameNumber: '1689', barcodePrefix: '1689', name: 'Cash Money', price: 10, packSize: 30, bookValue: 300, jurisdiction: 'SCEL' },
  { id: 'sc1690', gameNumber: '1690', barcodePrefix: '1690', name: '$200,000 Payday', price: 5, packSize: 60, bookValue: 300, jurisdiction: 'SCEL' },
  { id: 'sc1691', gameNumber: '1691', barcodePrefix: '1691', name: 'Big Match Bonus', price: 10, packSize: null, bookValue: null, jurisdiction: 'SCEL' },
  { id: 'sc1692', gameNumber: '1692', barcodePrefix: '1692', name: 'Ultimate Millions', price: 20, packSize: null, bookValue: null, jurisdiction: 'SCEL' },
  { id: 'sc1694', gameNumber: '1694', barcodePrefix: '1694', name: 'High Voltage', price: 5, packSize: null, bookValue: null, jurisdiction: 'SCEL' },
  { id: 'sc1695', gameNumber: '1695', barcodePrefix: '1695', name: 'Triple Red 777 ($1)', price: 1, packSize: 300, bookValue: 300, jurisdiction: 'SCEL' }, // PriceSource: scratchsmarter.com (not official, confirm)
  { id: 'sc1696', gameNumber: '1696', barcodePrefix: '1696', name: 'Triple Red 777 ($2)', price: 2, packSize: 150, bookValue: 300, jurisdiction: 'SCEL' },
  { id: 'sc1697', gameNumber: '1697', barcodePrefix: '1697', name: 'Triple Red 777 ($5)', price: 5, packSize: 60, bookValue: 300, jurisdiction: 'SCEL' },
  { id: 'sc1698', gameNumber: '1698', barcodePrefix: '1698', name: 'Triple Red 777 ($10)', price: 10, packSize: 30, bookValue: 300, jurisdiction: 'SCEL' },
  { id: 'sc1699', gameNumber: '1699', barcodePrefix: '1699', name: 'Giant Jumbo Bucks', price: 5, packSize: 60, bookValue: 300, jurisdiction: 'SCEL' },
  { id: 'sc1700', gameNumber: '1700', barcodePrefix: '1700', name: 'Hit $500', price: 10, packSize: null, bookValue: null, jurisdiction: 'SCEL' },
  { id: 'sc1702', gameNumber: '1702', barcodePrefix: '1702', name: 'Hit $250', price: 5, packSize: 60, bookValue: 300, jurisdiction: 'SCEL' },
  { id: 'sc1703', gameNumber: '1703', barcodePrefix: '1703', name: 'Mighty Jumbo Bucks', price: 10, packSize: 30, bookValue: 300, jurisdiction: 'SCEL' },
  { id: 'sc1704', gameNumber: '1704', barcodePrefix: '1704', name: 'Cookie Dough', price: 1, packSize: 300, bookValue: 300, jurisdiction: 'SCEL' },
  { id: 'sc1705', gameNumber: '1705', barcodePrefix: '1705', name: 'Light Up the Season', price: 2, packSize: 150, bookValue: 300, jurisdiction: 'SCEL' },
  { id: 'sc1706', gameNumber: '1706', barcodePrefix: '1706', name: 'Holiday Surprise!', price: 5, packSize: 60, bookValue: 300, jurisdiction: 'SCEL' },
  { id: 'sc1707', gameNumber: '1707', barcodePrefix: '1707', name: 'Merry Multiplier', price: 10, packSize: 30, bookValue: 300, jurisdiction: 'SCEL' },
  { id: 'sc1708', gameNumber: '1708', barcodePrefix: '1708', name: 'SUPER LOTERIA™', price: 5, packSize: 100, bookValue: 500, jurisdiction: 'SCEL' },
  { id: 'sc1712', gameNumber: '1712', barcodePrefix: '1712', name: '5 Times Lucky', price: 5, packSize: 60, bookValue: 300, jurisdiction: 'SCEL' },
  { id: 'sc1713', gameNumber: '1713', barcodePrefix: '1713', name: '10 Times Lucky', price: 10, packSize: 30, bookValue: 300, jurisdiction: 'SCEL' },
  { id: 'sc1714', gameNumber: '1714', barcodePrefix: '1714', name: '25 Times Lucky', price: 20, packSize: 30, bookValue: 600, jurisdiction: 'SCEL' },
  { id: 'sc1716', gameNumber: '1716', barcodePrefix: '1716', name: 'Power Spot Bingo', price: 3, packSize: 100, bookValue: 300, jurisdiction: 'SCEL' },
  { id: 'sc1722', gameNumber: '1722', barcodePrefix: '1722', name: 'Lady Jumbo Bucks Crossword', price: 3, packSize: 100, bookValue: 300, jurisdiction: 'SCEL' }
];

/**
 * Computes the official SCEL pack check digit from 6-digit pack number.
 * Verified across all SCEL games (1714, 1705, 1684, 1689).
 *
 * @param {string|number} packNumber
 * @returns {string} 1-digit check code
 */
export function computeScCheckDigit(packNumber) {
  if (!packNumber) return null;
  const p = String(packNumber).padStart(6, '0').slice(-6);
  const w = [0, 2, 3, 1, 4, 2];
  let sum = 0;
  for (let i = 0; i < 6; i++) {
    sum += parseInt(p[i], 10) * w[i];
  }
  return String(sum % 10);
}

/**
 * Look up a game in the isolated SCEL catalog by game number or prefix.
 *
 * @param {string|number} gameNumber - 4-digit SCEL game number
 * @returns {object|null} SCEL game object or null if not found
 */
export function findScelGame(gameNumber, { includeCsvAdded = true } = {}) {
  if (!gameNumber) return null;
  const str = String(gameNumber).trim();
  const cleanNum = str.replace(/^scel_|^sc_?/, '');
  const found = SCEL_GAMES.find(g => g.gameNumber === str || g.barcodePrefix === str || g.id === str || g.gameNumber === cleanNum || g.barcodePrefix === cleanNum) || null;
  if (found && !includeCsvAdded && SC_CSV_ADDED_NUMBERS.has(found.gameNumber)) return null;
  if (found && found.packSize == null && Number(SC_PENDING_PACK_SIZES[found.gameNumber]) > 0) {
    const confirmedSize = Number(SC_PENDING_PACK_SIZES[found.gameNumber]);
    return { ...found, packSize: confirmedSize, bookValue: found.price * confirmedSize };
  }
  return found;
}

/**
 * Check if a game number or barcode prefix belongs to the isolated SCEL catalogue.
 *
 * @param {string|number} gameNumber
 * @returns {boolean}
 */
export function isScelGameNumber(gameNumber) {
  if (!gameNumber) return false;
  const str = String(gameNumber).trim();
  return SCEL_GAMES.some(g => g.gameNumber === str || g.barcodePrefix === str);
}

/**
 * Pre-CSV SCEL membership check used by Georgia paths so SC-CSV additions never alter GA behavior.
 */
export function isLegacyScelGameNumber(gameNumber) {
  if (!gameNumber) return false;
  const str = String(gameNumber).trim();
  if (SC_CSV_ADDED_NUMBERS.has(str)) return false;
  return SCEL_GAMES.some(g => g.gameNumber === str || g.barcodePrefix === str);
}

function resolveScGameWithCustom(gameNumber, customGames = []) {
  const catalogGame = findScelGame(gameNumber);
  const custom = (customGames || []).find(g => {
    if (!g) return false;
    const jur = parseStrictJurisdictionCode(g.jurisdiction);
    const matchPrefix = g.barcodePrefix === gameNumber || g.gameNumber === gameNumber;
    return matchPrefix && jur === 'SC';
  }) || null;
  if (catalogGame && custom) {
    const effSize = Number(custom.packSize) > 0 ? Number(custom.packSize) : catalogGame.packSize;
    const effPrice = catalogGame.price ?? Number(custom.price) ?? null;
    return {
      ...catalogGame,
      packSize: effSize ?? null,
      bookValue: (effSize && effPrice) ? effSize * effPrice : catalogGame.bookValue
    };
  }
  return catalogGame || custom || null;
}

function computeExplicitBracketPackSize(ticketNum, rawSuffix) {
  if (!rawSuffix || typeof ticketNum !== 'number' || Number.isNaN(ticketNum) || ticketNum < 0) return null;
  const m = String(rawSuffix).trim().match(/^[([{]?(\d{3})[)\]}]?$/);
  if (!m) return null;
  const rrr = parseInt(m[1], 10);
  const total = ticketNum + rrr + 1;
  return (!Number.isNaN(rrr) && rrr >= 0 && total >= 2) ? total : null;
}

/**
 * Dedicated SCEL Printed Pack-Ticket Number Parser.
 *
 * Format: GGGG-PPPPPP-C-TTT (with optional printed raw suffix, e.g. "(080)")
 * - Game number: 4 digits (e.g. "1705")
 * - Pack number: Exactly 6 digits, strictly preserving leading zeros (e.g. "002921")
 * - Check digit: 1 digit (e.g. "5")
 * - Ticket number: 3 digits (e.g. "069")
 * - Optional raw suffix: e.g. "(080)" preserved as raw text without interpretation
 *
 * NOTE: Per Phase 1 specifications, unverified scanner barcode formats
 * (such as continuous digits "17050029215069" or 17-digit strings) are NOT
 * guessed or accepted by this parser.
 *
 * @param {string} input - Raw printed pack-ticket text
 * @returns {object} Parsed SCEL result object
 */
export function parseScelPrintedTicketNumber(input) {
  if (!input || typeof input !== 'string') {
    return {
      isValid: false,
      jurisdiction: 'SCEL',
      error: 'Input must be a non-empty string',
      raw: input
    };
  }

  const trimmed = input.trim();

  // 1. Match for 4-segment delimited printed number:
  // GGGG (4 digits) - PPPPPP (6 digits) - C (1 digit) - TTT (3 digits)
  // Followed by optional raw suffix in parentheses/brackets, e.g. "(080)"
  const match4 = trimmed.match(/^(\d{4})[-_\s]+(\d{6})[-_\s]+(\d{1})[-_\s]+(\d{3})(?:\s*([([{]\d+[)\]}]))?$/);

  if (!match4) {
    return {
      isValid: false,
      jurisdiction: 'SCEL',
      error: 'Invalid SCEL printed ticket format (expected GGGG-PPPPPP-C-TTT)',
      raw: input
    };
  }

  const gameNumber = match4[1];
  const packNumber = match4[2]; // Preserves leading zeros exactly as 6 characters
  const checkDigit = match4[3];
  const ticketNumber = match4[4];
  const rawSuffix = match4[5] || null;

  const matchedGame = findScelGame(gameNumber);

  const baseCanonical = `${gameNumber}-${packNumber}-${checkDigit}-${ticketNumber}`;

  return {
    isValid: true,
    jurisdiction: 'SCEL',
    isCatalogued: Boolean(matchedGame),
    gameNumber,
    packNumber,
    checkDigit,
    ticketNumber,
    rawSuffix,
    packId: `SC-${gameNumber}-${packNumber}`,
    ticketId: `SC-${gameNumber}-${packNumber}-${ticketNumber}`,
    displayString: rawSuffix
      ? `${baseCanonical} ${rawSuffix}`
      : baseCanonical,
    game: matchedGame || null,
    raw: input
  };
}

/**
 * Strips scanner symbology framing (AIM prefixes like ]I0/]C1/]C01, Code 39 asterisks, URL QR wrappers).
 * Shared by both SC and GA parsers so continuous barcodes aren't shifted by 1 digit.
 */
export function stripScannerPrefix(raw) {
  let s = String(raw ?? '').replace(/[\x00-\x1F\x7F]/g, '').trim();
  if (!s) return '';
  s = s.replace(/[;,.]+$/, '').trim();
  if (!s) return '';

  if (s.startsWith(']')) {
    // Only strip 4 chars for explicit "]C01"-style Code128 prefixes before 11 or 14 digits, never eating "1" after "]I0"/"]E0"
    if (/^\][cC]0[1-9](?=\d{11,14}$)/.test(s) && (s.length === 15 || s.length === 18)) {
      s = s.slice(4).trim();
    } else if (/^\][a-zA-Z][0-9]/.test(s)) {
      s = s.slice(3).trim();
    } else {
      s = s.replace(/^\][a-zA-Z0-9]{1,3}/, '').trim();
    }
  }

  s = s.replace(/^\*+|\*+$/g, '').trim();

  if (s.includes('http://') || s.includes('https://') || s.includes('www.') || s.includes('scel.net') || s.includes('sceducationlottery.com') || s.includes('galottery.com')) {
    const urlDigitsMatch = s.match(/(?:code|ticket|barcode|entry|t|b)=?(\d{10,30})/i) || s.match(/(\d{11,30})/);
    if (urlDigitsMatch) {
      s = urlDigitsMatch[1];
    }
  }

  return s;
}

/**
 * Strips scanner leading zero padding (1-4 zeroes) when followed by a valid continuous 14 or 17-30 digit barcode.
 */
export function stripLeadingZeroPadding(digits) {
  const d = String(digits || '');
  const m = d.match(/^0{1,4}([1-9]\d{13,29})$/);
  if (!m) return d;
  const trimmed = m[1];
  return (trimmed.length === 14 || (trimmed.length >= 17 && trimmed.length <= 30)) ? trimmed : d;
}

/**
 * Resolves Layout A ([4G][6P][1C][3T]) vs Layout B ([4G][6P][3T][1X]) for continuous lottery barcodes.
 */
export function disambiguateContinuousLayout({ digits, knownPackSize = null, expectedCheck = null, secInt = NaN, preferLeadingZeroB = false }) {
  const tixA = parseInt(digits.slice(11, 14), 10);
  const tixB = parseInt(digits.slice(10, 13), 10);
  const digit10 = digits.slice(10, 11);
  const digit13 = digits.slice(13, 14);

  if (knownPackSize != null && !isNaN(secInt)) {
    const matchA = (tixA + secInt + 1 === knownPackSize);
    const matchB = (tixB + secInt + 1 === knownPackSize);
    if (matchB && !matchA) return true;
    if (matchA && !matchB) return false;
  }

  if (tixB > 299 && tixA <= 299) return false;
  if (tixA > 299 && tixB <= 299) return true;

  // Enforce physical roll-size invariants before heuristic check-digit mismatch
  if (knownPackSize != null && tixA >= knownPackSize && tixB < knownPackSize) return true;
  if (knownPackSize != null && tixB >= knownPackSize && tixA < knownPackSize) return false;
  if (expectedCheck != null && digit10 !== expectedCheck && tixB <= 299) return true;

  if (expectedCheck != null) {
    // Only treat digit10==='0' as Layout B when check doesn't equal '0' OR trailer matches expectedCheck
    return digit10 === '0' && tixB < 150 && tixA >= 100 && (digit10 !== expectedCheck || digit13 === expectedCheck);
  }

  if (preferLeadingZeroB && digit10 === '0' && tixB >= 0 && tixB <= 299) return true;
  return !knownPackSize && tixA >= 150 && tixB <= 30;
}

/**
 * SC-only continuous layout analyzer ([4G][6P][1C][3T] vs [4G][6P][3T][1Trailer]).
 * Never flips Layout A -> Layout B solely from formula check-digit mismatch, and flags
 * ambiguous cases where both layouts fall within the roll bounds with different tickets.
 */
export function analyzeScContinuousLayout({ digits, knownPackSize = null, expectedCheck = null, secInt = NaN }) {
  const tixStrA = digits.slice(11, 14);
  const tixStrB = digits.slice(10, 13);
  const tixA = parseInt(tixStrA, 10);
  const tixB = parseInt(tixStrB, 10);
  const checkA = digits.slice(10, 11);
  const upper = (knownPackSize != null && Number(knownPackSize) > 0) ? Number(knownPackSize) : 300;
  const validA = !isNaN(tixA) && tixA >= 0 && tixA < upper;
  const validB = !isNaN(tixB) && tixB >= 0 && tixB < upper;

  if (knownPackSize != null && !isNaN(secInt)) {
    const matchA = validA && (tixA + secInt + 1 === knownPackSize);
    const matchB = validB && (tixB + secInt + 1 === knownPackSize);
    if (matchB && !matchA) return { isLayoutB: true, isAmbiguous: false, tixA, tixB };
    if (matchA && !matchB) return { isLayoutB: false, isAmbiguous: false, tixA, tixB };
  }

  if (validA && !validB) return { isLayoutB: false, isAmbiguous: false, tixA, tixB };
  if (validB && !validA) return { isLayoutB: true, isAmbiguous: false, tixA, tixB };

  if (validA && validB && tixA !== tixB) {
    return {
      isLayoutB: false,
      isAmbiguous: true,
      tixA,
      tixB,
      ticketCandidates: [
        {
          layout: 'A',
          ticketNumber: tixA,
          ticketString: tixStrA,
          checkDigit: checkA
        },
        {
          layout: 'B',
          ticketNumber: tixB,
          ticketString: tixStrB,
          checkDigit: expectedCheck || checkA
        }
      ]
    };
  }

  return { isLayoutB: false, isAmbiguous: false, tixA, tixB };
}

function isValidGs1RetailDigits(digits) {
  const s = String(digits || '').replace(/\D/g, '');
  if (![8, 12, 13].includes(s.length)) return false;
  let sum = 0;
  for (let i = s.length - 2, pos = 0; i >= 0; i--, pos++) {
    const n = parseInt(s[i], 10);
    sum += (pos % 2 === 0) ? n * 3 : n;
  }
  return ((10 - (sum % 10)) % 10) === parseInt(s[s.length - 1], 10);
}

/**
 * Dedicated SCEL POS Barcode Parser Adapter.
 * Adapts SCEL ticket parsing to match the standard POS parser contract.
 *
 * For Phase 5.1, supports only the known printed ticket number format:
 * GGGG-PPPPPP-C-TTT (e.g. "1705-002921-5-069") with optional raw suffix (e.g. "(080)")
 *
 * Requirements:
 * - Preserves leading zeros in pack number: "002921"
 * - Numeric ticketNumber: 69, ticketString: "069"
 * - Preserves optional raw suffix without assuming it is a security code
 * - Rejects unknown SCEL games and malformed/unsupported formats safely
 * - Never falls back to Georgia parsing
 *
 * @param {string} raw - Raw scanned or entered barcode string
 * @param {Array} customGames - Optional custom games catalog
 * @returns {object|null} Standard POS-compliant parsed object or error object
 */
export function adaptScelToLotteryBarcode(raw, customGames = []) {
  if (!raw) return null;
  if (typeof raw !== 'string') {
    return {
      isValid: false,
      jurisdiction: 'SC',
      isNonLotteryBarcode: true,
      isRetailProduct: false,
      error: 'Barcode must be a string',
      raw
    };
  }

  let s = stripScannerPrefix(raw);
  if (!s) return null;

  // Real scratch-off lottery ticket barcodes are numeric/delimited (reject letters)
  if (/[a-zA-Z]/.test(s)) {
    return {
      isValid: false,
      jurisdiction: 'SC',
      isNonLotteryBarcode: true,
      isRetailProduct: false,
      error: 'Non-lottery barcode contains letters',
      raw
    };
  }

  let gameNumber, packNumber, checkDigit, ticketString, rawSuffix;
  let scContinuousAmbiguity = null;

  const parsed = parseScelPrintedTicketNumber(s);
  const delimitedSc = (!parsed || !parsed.isValid)
    ? s.match(/^(\d{4})[-_/\s.:]+(\d{6})[-_/\s.:]+(\d{1})[-_/\s.:]+(\d{3})(?:[-_/\s.:]*([([{]?\d{3,4}[)\]}]?))?$/)
    : null;
  if (parsed && parsed.isValid) {
    gameNumber = parsed.gameNumber;
    packNumber = parsed.packNumber;
    checkDigit = parsed.checkDigit;
    ticketString = parsed.ticketNumber;
    rawSuffix = parsed.rawSuffix;
  } else if (delimitedSc) {
    gameNumber = delimitedSc[1];
    packNumber = delimitedSc[2];
    checkDigit = delimitedSc[3];
    ticketString = delimitedSc[4];
    rawSuffix = delimitedSc[5] ? (delimitedSc[5].match(/^[([{]/) ? delimitedSc[5] : `(${delimitedSc[5]})`) : null;
  } else {
    // 14, 17, or 18-30 digit continuous barcode (Layout A [4G][6P][1C][3T] vs Layout B [4G][6P][3T][1Trailer])
    const digitsOnly = stripLeadingZeroPadding(s.replace(/[^0-9]/g, ''));
    const parenSuffix = s.match(/[([{](\d{1,4})[)\]}]/)?.[1] || null;
    if (digitsOnly.length === 14 || digitsOnly.length === 17 || (digitsOnly.length >= 18 && digitsOnly.length <= 30)) {
      gameNumber = digitsOnly.slice(0, 4);
      packNumber = digitsOnly.slice(4, 10);
      const tempGame = resolveScGameWithCustom(gameNumber, customGames);
      const knownPackSize = tempGame?.packSize ?? null;
      const expectedCheck = computeScCheckDigit(packNumber);
      const explicitSuffix = parenSuffix || (digitsOnly.length === 17 ? digitsOnly.slice(14, 17) : null);
      const secInt = explicitSuffix ? parseInt(explicitSuffix, 10) : NaN;

      const layoutMeta = analyzeScContinuousLayout({ digits: digitsOnly, knownPackSize, expectedCheck, secInt });
      scContinuousAmbiguity = layoutMeta.isAmbiguous ? layoutMeta : null;
      const isLayoutB = layoutMeta.isLayoutB;

      if (isLayoutB) {
        ticketString = digitsOnly.slice(10, 13);
        checkDigit = expectedCheck;
      } else {
        checkDigit = digitsOnly.slice(10, 11);
        ticketString = digitsOnly.slice(11, 14);
      }

      if (digitsOnly.length === 17 && knownPackSize != null && !isNaN(secInt) && secInt >= knownPackSize) {
        return {
          isValid: false,
          jurisdiction: 'SC',
          isNonLotteryBarcode: true,
          isRetailProduct: false,
          error: `Security PIN #${secInt} out of roll range (0 to ${knownPackSize - 1})`,
          raw
        };
      }

      if (parenSuffix) {
        rawSuffix = `(${parenSuffix})`;
      } else if (digitsOnly.length === 17) {
        rawSuffix = `(${digitsOnly.slice(14, 17)})`;
      }
    } else if (digitsOnly.length === 12 && digitsOnly.startsWith('833283')) {
      const upcGame = digitsOnly.slice(7, 11);
      return {
        isValid: false,
        jurisdiction: 'SC',
        isNonLotteryBarcode: true,
        isRetailProduct: true,
        isGameProductUpc: true,
        isPackBarcode: false,
        gameNumber: /^\d{4}$/.test(upcGame) ? upcGame : null,
        packNumber: null,
        basePackNumber: null,
        ticketNumber: null,
        error: `SCEL game/product UPC (${digitsOnly}) does not identify a physical pack or ticket.`,
        raw
      };
    } else if (isValidGs1RetailDigits(digitsOnly)) {
      return {
        isValid: false,
        jurisdiction: 'SC',
        isNonLotteryBarcode: true,
        isRetailProduct: true,
        isPackBarcode: false,
        gameNumber: null,
        packNumber: null,
        basePackNumber: null,
        ticketNumber: null,
        error: `Retail UPC/EAN barcode (${digitsOnly}) is not a South Carolina lottery ticket.`,
        raw
      };
    } else {
      return {
        isValid: false,
        jurisdiction: 'SC',
        isNonLotteryBarcode: true,
        isRetailProduct: false,
        error: parsed?.error || 'Invalid or unsupported SCEL format',
        raw
      };
    }
  }

  // Verify game existence against SCEL catalog or confirmed SC custom games (never invent price/packSize)
  const matchedGame = resolveScGameWithCustom(gameNumber, customGames);

  if (!matchedGame) {
    const parsedPack = packNumber || parsed?.packNumber || null;
    const parsedChk = checkDigit || parsed?.checkDigit || null;
    const parsedTixStr = ticketString || null;
    const parsedTixNum = parsedTixStr && !isNaN(parseInt(parsedTixStr, 10)) ? parseInt(parsedTixStr, 10) : null;
    const parsedPin = rawSuffix ? rawSuffix.replace(/[^0-9]/g, '') : null;
    const canonicalUnknown = (gameNumber && parsedPack && parsedChk && parsedTixStr)
      ? `${gameNumber}-${parsedPack}-${parsedChk}-${parsedTixStr}`
      : null;
    return {
      isValid: false,
      jurisdiction: 'SC',
      isUncatalogued: true,
      isUnknownGame: true,
      isNonLotteryBarcode: true,
      isRetailProduct: false,
      error: `Unknown SCEL game: ${gameNumber}`,
      gameNumber,
      packNumber: parsedPack,
      basePackNumber: parsedPack,
      packClean: parsedPack,
      checkDigit: parsedChk,
      checkCode: parsedChk,
      packCombined: (parsedPack && parsedChk) ? `${parsedPack}-${parsedChk}` : parsedPack,
      ticketNumber: parsedTixNum,
      ticketString: parsedTixStr,
      rawSuffix: rawSuffix || null,
      securityCode: parsedPin || null,
      hasExplicitSecurityCode: Boolean(rawSuffix),
      bracketPackSize: computeExplicitBracketPackSize(parsedTixNum, rawSuffix),
      canonicalId: canonicalUnknown,
      standardBarcode: canonicalUnknown,
      displayBarcode: (canonicalUnknown && rawSuffix) ? `${canonicalUnknown} ${rawSuffix}` : canonicalUnknown,
      isLayoutAmbiguous: Boolean(scContinuousAmbiguity?.isAmbiguous),
      needsTicketChoice: Boolean(scContinuousAmbiguity?.isAmbiguous),
      ticketCandidates: scContinuousAmbiguity?.ticketCandidates || null,
      price: null,
      packSize: null,
      bookValue: null,
      raw
    };
  }

  if (scContinuousAmbiguity?.isAmbiguous && Array.isArray(scContinuousAmbiguity.ticketCandidates)) {
    const cands = scContinuousAmbiguity.ticketCandidates;
    const candLabels = cands.map(c => `#${c.ticketString}`).join(' / ');
    return {
      isValid: false,
      jurisdiction: 'SC',
      isLayoutAmbiguous: true,
      needsTicketChoice: true,
      isNonLotteryBarcode: false,
      isRetailProduct: false,
      gameNumber,
      packNumber,
      basePackNumber: packNumber,
      packClean: packNumber,
      checkDigit: checkDigit || cands[0]?.checkDigit || null,
      checkCode: checkDigit || cands[0]?.checkDigit || null,
      packCombined: (packNumber && (checkDigit || cands[0]?.checkDigit)) ? `${packNumber}-${checkDigit || cands[0]?.checkDigit}` : packNumber,
      rawSuffix: rawSuffix || null,
      securityCode: rawSuffix ? rawSuffix.replace(/[^0-9]/g, '') : null,
      hasExplicitSecurityCode: Boolean(rawSuffix),
      ticketCandidates: cands,
      game: matchedGame,
      price: matchedGame.price,
      packSize: matchedGame.packSize,
      gameName: matchedGame.name,
      error: `Which ticket number is on the ticket? ${candLabels}`,
      raw
    };
  }

  const ticketNum = parseInt(ticketString, 10);
  const packSize = matchedGame.packSize;
  if (isNaN(ticketNum) || ticketNum < 0) {
    return {
      isValid: false,
      jurisdiction: 'SC',
      isNonLotteryBarcode: true,
      isRetailProduct: false,
      error: `Invalid ticket number #${ticketString}`,
      raw
    };
  }
  const bracketPackSize = computeExplicitBracketPackSize(ticketNum, rawSuffix);
  if (packSize != null && ticketNum >= packSize && !(bracketPackSize && ticketNum < bracketPackSize)) {
    if (findScelGame(gameNumber) || (customGames || []).some(g => (g.barcodePrefix === gameNumber || g.gameNumber === gameNumber) && g.packSize)) {
      return {
        isValid: false,
        jurisdiction: 'SC',
        isNonLotteryBarcode: true,
        isRetailProduct: false,
        error: `Ticket number #${ticketNum} out of roll range (0 to ${packSize - 1})`,
        raw
      };
    }
  }
  if (packSize == null && ticketNum > 999) {
    return {
      isValid: false,
      jurisdiction: 'SC',
      isNonLotteryBarcode: true,
      isRetailProduct: false,
      error: `Ticket number #${ticketNum} out of roll range (0 to 999)`,
      raw
    };
  }

  // Determine suffix/countdown separately from explicit security PIN
  const countdown = packSize != null ? (packSize - 1) - ticketNum : null;
  const countdownCode = countdown !== null && countdown >= 0 ? String(countdown).padStart(3, '0') : null;
  let finalSuffix = rawSuffix;
  if (!finalSuffix && countdownCode) {
    finalSuffix = `(${countdownCode})`;
  }

  const explicitPin = rawSuffix ? rawSuffix.replace(/[^0-9]/g, '') : null;
  const sec = explicitPin || countdownCode || null;
  const canonicalId = checkDigit ? `${gameNumber}-${packNumber}-${checkDigit}-${ticketString}` : `${gameNumber}-${packNumber}-${ticketString}`;
  const standardBarcode = canonicalId;
  const fullId = finalSuffix ? `${canonicalId}${finalSuffix.replace(/\s+/g, '')}` : canonicalId;
  const displayBarcode = finalSuffix ? `${canonicalId} ${finalSuffix}` : canonicalId;

  return {
    isValid: true,
    jurisdiction: 'SC',
    isPackBarcode: false,
    gameNumber,
    basePackNumber: packNumber,
    packNumber,
    packClean: packNumber,
    packCombined: checkDigit ? `${packNumber}-${checkDigit}` : packNumber,
    ticketNumber: ticketNum,
    ticketString,
    checkCode: checkDigit,
    checkDigit: checkDigit,
    countdownCode,
    securityCode: sec,
    hasExplicitSecurityCode: Boolean(rawSuffix),
    isCountdownDerived: Boolean(!rawSuffix && countdownCode),
    bracketPackSize,
    rawSuffix: finalSuffix,
    standardBarcode,
    canonicalId,
    fullId,
    displayBarcode,
    raw,
    game: matchedGame,
    price: matchedGame.price,
    packSize: matchedGame.packSize,
    gameName: matchedGame.name
  };
}

/**
 * Normalizes lottery jurisdiction codes.
 * - 'SC' or 'SCEL' -> 'SC'
 * - 'GA' -> 'GA'
 * - Missing, null, undefined, empty, or unsupported -> 'GA'
 *
 * @param {*} val
 * @returns {'GA' | 'SC'}
 */
export function normalizeLotteryJurisdiction(val) {
  if (typeof val !== 'string') return 'GA';
  const clean = val.trim().toUpperCase();
  if (clean === 'SC' || clean === 'SCEL') return 'SC';
  if (clean === 'GA') return 'GA';
  if (clean === 'OH') return 'OH';
  return 'GA';
}

/**
 * Resolves store lottery jurisdiction during store creation and updates.
 * Distinguishes between:
 * 1. Omitted / missing property (undefined)
 * 2. Explicit valid 'SC' (or 'SCEL')
 * 3. Explicit valid 'GA'
 * 4. Empty / null / invalid unsupported values
 *
 * Rules:
 * - Brand new store + omitted / invalid -> 'GA'
 * - Brand new store + explicit 'SC' -> 'SC'
 * - Existing store + omitted / null / empty / invalid -> keeps existingJurisdiction (e.g. 'SC' stays 'SC')
 * - Existing store + explicit 'SC' -> 'SC'
 * - Existing store + explicit 'GA' -> 'GA'
 *
 * @param {string|null|undefined} existingJurisdiction - Current jurisdiction in DB / store record ('GA' | 'SC' | null)
 * @param {*} incomingJurisdiction - Value supplied in update/create payload
 * @param {boolean} isNewStore - Whether this is an initial creation (true) or an update (false)
 * @returns {'GA' | 'SC'}
 */
export function resolveJurisdictionUpdate(existingJurisdiction, incomingJurisdiction, isNewStore = false) {
  let explicit = null;
  if (typeof incomingJurisdiction === 'string') {
    const clean = incomingJurisdiction.trim().toUpperCase();
    if (clean === 'SC' || clean === 'SCEL') explicit = 'SC';
    else if (clean === 'GA') explicit = 'GA';
    else if (clean === 'OH') explicit = 'OH';
  }

  if (isNewStore) {
    return explicit || 'GA';
  }

  // Updating existing store:
  // If explicitly supplied with a valid jurisdiction ('SC' or 'GA'), update to it
  if (explicit) return explicit;

  // Otherwise (omitted, null, empty, or unsupported invalid string), PRESERVE existing jurisdiction
  if (parseStrictJurisdictionCode(existingJurisdiction) === 'OH') return 'OH';
  return (existingJurisdiction && String(existingJurisdiction).toUpperCase() === 'SC') ? 'SC' : 'GA';
}

// ============================================================================
// STRICT STORE JURISDICTION RESOLUTION & SOUTH CAROLINA LOTTERY ENGINE
// ============================================================================

export const AUTHORITATIVE_STORE_JURISDICTIONS = Object.freeze({
  store_amigo: 'GA',
  store_anish: 'SC',
  store_admin: 'GA'
});

/**
 * Strictly validates a jurisdiction value without silently falling back to GA.
 * Returns 'GA', 'SC', 'OH', or null.
 */
export function parseStrictJurisdictionCode(val) {
  if (typeof val !== 'string') return null;
  const clean = val.trim().toUpperCase();
  if (clean === 'SC' || clean === 'SCEL') return 'SC';
  if (clean === 'GA') return 'GA';
  if (clean === 'OH') return 'OH';
  return null;
}

/**
 * Authoritatively resolves an authenticated store's lottery jurisdiction and format.
 * Known stores (store_amigo -> GA, store_anish -> SC) always win over stale client/DB flags.
 * Unknown or unmapped stores return { ok: false, code: 'STORE_JURISDICTION_UNCONFIGURED' }
 * rather than guessing from retailer numbers, addresses, GPS, or defaulting to GA.
 */
function readCachedLotteryStates() {
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem('lotto_lottery_states');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return parsed;
      }
    }
  } catch (_) { }
  return [];
}

export function resolveStrictStoreJurisdiction({
  storeId = null,
  explicitJurisdiction = null,
  lotteryState = null,
  storesList = [],
  lotteryStates = null
} = {}) {
  const cleanSid = typeof storeId === 'string' ? storeId.trim() : '';
  const statesArr = Array.isArray(lotteryStates) && lotteryStates.length > 0
    ? lotteryStates
    : readCachedLotteryStates();
  const findStateEntry = (codeRaw) => {
    if (!codeRaw || typeof codeRaw !== 'string') return null;
    const c = codeRaw.trim().toUpperCase();
    return statesArr.find(s => s && String(s.code || '').trim().toUpperCase() === c) || null;
  };
  const buildStateMeta = (entry, fallbackJur, fallbackCode = null) => {
    const dir = (entry && typeof entry.numberingDirection === 'string' && entry.numberingDirection.trim())
      ? entry.numberingDirection.trim().toUpperCase()
      : null;
    const firstTkt = fallbackJur === 'OH' ? OHIO_FIRST_TICKET_NUMBER : (entry && entry.firstTicketNumber !== undefined && entry.firstTicketNumber !== null && Number.isFinite(Number(entry.firstTicketNumber)))
      ? Number(entry.firstTicketNumber)
      : (dir === 'DESC' ? 0 : DEFAULT_FIRST_TICKET_NUMBER);
    const tixPerPack = (entry && Number(entry.ticketsPerPack || entry.packSize) > 0)
      ? Number(entry.ticketsPerPack || entry.packSize)
      : null;
    return {
      stateCode: entry?.code ? String(entry.code).trim().toUpperCase() : (fallbackCode || fallbackJur),
      stateName: entry?.name || null,
      bookDigits: Number(entry?.bookDigits) || (fallbackJur === 'SC' ? 6 : 7),
      barcodeRule: parseStrictJurisdictionCode(entry?.barcodeRule) || fallbackJur,
      firstTicketNumber: firstTkt,
      numberingDirection: dir,
      ticketsPerPack: tixPerPack,
      stateConfig: entry || null
    };
  };

  if (cleanSid && Object.prototype.hasOwnProperty.call(AUTHORITATIVE_STORE_JURISDICTIONS, cleanSid)) {
    const jur = AUTHORITATIVE_STORE_JURISDICTIONS[cleanSid];
    const foundKnown = Array.isArray(storesList) ? storesList.find(s => s && (s.storeId === cleanSid || s.id === cleanSid)) : null;
    const stateEntry = findStateEntry(foundKnown?.lotteryState || jur);
    const meta = buildStateMeta(stateEntry, jur, jur);
    return {
      ok: true,
      storeId: cleanSid,
      jurisdiction: jur,
      ...meta,
      source: 'AUTHORITATIVE_STORE_ID'
    };
  }

  let resolvedJur = null;
  let stateCode = null;
  let matchedStateEntry = null;
  const found = (cleanSid && Array.isArray(storesList))
    ? storesList.find(s => s && (s.storeId === cleanSid || s.id === cleanSid))
    : null;
  if (found) {
    if (typeof found.lotteryState === 'string' && found.lotteryState.trim()) {
      stateCode = found.lotteryState.trim().toUpperCase();
    }
    matchedStateEntry = findStateEntry(stateCode || found.lotteryJurisdiction);
    if (stateCode && !matchedStateEntry && (statesArr.length > 0 || !parseStrictJurisdictionCode(stateCode))) {
      return {
        ok: false,
        storeId: cleanSid || null,
        jurisdiction: null,
        stateCode: null,
        bookDigits: null,
        barcodeRule: null,
        code: 'STORE_JURISDICTION_UNCONFIGURED',
        error: `Store "${cleanSid || 'unknown'}" has unknown lottery state "${stateCode}".`
      };
    }
    resolvedJur = parseStrictJurisdictionCode(found.barcodeRule)
      || parseStrictJurisdictionCode(matchedStateEntry?.barcodeRule)
      || parseStrictJurisdictionCode(found.lotteryJurisdiction);
    if (!stateCode && typeof found.lotteryJurisdiction === 'string' && found.lotteryJurisdiction.trim()) {
      const rawJ = found.lotteryJurisdiction.trim().toUpperCase();
      if (findStateEntry(rawJ)) {
        stateCode = rawJ;
        matchedStateEntry = findStateEntry(rawJ);
        if (!resolvedJur) resolvedJur = parseStrictJurisdictionCode(matchedStateEntry?.barcodeRule);
      }
    }
  }
  if (!resolvedJur && explicitJurisdiction) {
    const explicitEntry = findStateEntry(explicitJurisdiction);
    if (explicitEntry) {
      matchedStateEntry = matchedStateEntry || explicitEntry;
      stateCode = stateCode || explicitEntry.code;
      resolvedJur = parseStrictJurisdictionCode(explicitEntry.barcodeRule);
    } else {
      resolvedJur = parseStrictJurisdictionCode(explicitJurisdiction);
    }
  }
  if (!resolvedJur && lotteryState) {
    const lsEntry = findStateEntry(lotteryState);
    if (lsEntry) {
      matchedStateEntry = matchedStateEntry || lsEntry;
      stateCode = stateCode || lsEntry.code;
      resolvedJur = parseStrictJurisdictionCode(lsEntry.barcodeRule);
    }
  }

  if (resolvedJur) {
    const meta = buildStateMeta(matchedStateEntry || findStateEntry(stateCode || resolvedJur), resolvedJur, stateCode || resolvedJur);
    return {
      ok: true,
      storeId: cleanSid || null,
      jurisdiction: resolvedJur,
      ...meta,
      source: 'STORE_RECORD'
    };
  }

  return {
    ok: false,
    storeId: cleanSid || null,
    jurisdiction: null,
    stateCode: null,
    bookDigits: null,
    barcodeRule: null,
    code: 'STORE_JURISDICTION_UNCONFIGURED',
    error: `Store "${cleanSid || 'unknown'}" has no configured lottery jurisdiction. Contact an administrator before scanning or selling tickets.`
  };
}

export function findSouthCarolinaCatalogGame(gameNumber, customGames = []) {
  if (!gameNumber) return null;
  const gStr = String(gameNumber).trim();
  const custom = (customGames || []).find(g => {
    if (!g || parseStrictJurisdictionCode(g.jurisdiction) !== 'SC') return false;
    return g.barcodePrefix === gStr || g.gameNumber === gStr || String(g.id || '').replace(/[^0-9]/g, '') === gStr;
  });
  return custom || findScelGame(gStr) || null;
}

export function parseSouthCarolinaLotteryBarcode(raw, customGames = []) {
  const scCustom = Array.isArray(customGames)
    ? customGames.filter(g => g && parseStrictJurisdictionCode(g.jurisdiction) === 'SC')
    : [];
  const res = adaptScelToLotteryBarcode(raw, scCustom);
  if (!res) {
    return {
      isValid: false,
      jurisdiction: 'SC',
      engine: 'SC',
      isNonLotteryBarcode: true,
      isRetailProduct: false,
      error: 'Invalid or empty South Carolina lottery barcode',
      raw
    };
  }
  return { ...res, engine: 'SC', jurisdiction: 'SC' };
}

export function formatSouthCarolinaPackNumber(packOrItem, fallback = '') {
  if (!packOrItem) return fallback;
  const raw = (typeof packOrItem === 'object')
    ? (packOrItem.basePackNumber || packOrItem.packNumber || packOrItem.pack || packOrItem.canonicalPack || '')
    : packOrItem;
  const rawStr = String(raw || '').trim();
  const s = (stripScannerPrefix(rawStr) || rawStr).trim();
  if (!s || s === '---' || s === '—') return s || fallback;
  const four = s.match(/^\d{3,5}[-_/\s.:]+(\d{6})[-_/\s.:]+\d/);
  if (four) return four[1];
  const packCheck = s.match(/^#?(\d{6})[-_/\s.:]+\d{1,2}$/);
  if (packCheck) return packCheck[1];
  const digits = s.replace(/[^0-9]/g, '');
  if (digits.length === 6) return digits;
  if (digits.length >= 14) {
    const cleanDigits = (digits.length >= 16 && digits.startsWith('00')) ? stripLeadingZeroPadding(digits) : digits;
    if (cleanDigits.length >= 14) return cleanDigits.slice(4, 10);
  }
  if (/^\d{7}$/.test(digits)) return digits.slice(0, 6);
  return s;
}

function extractScGameNumberFromStr(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  const delim = s.match(/^[^0-9]*(\d{4})[-_/\s.:]+\d{6}(?:[-_/\s.:]|$)/);
  if (delim) return delim[1];
  const digits = s.replace(/[^0-9]/g, '');
  if (digits.length >= 14) {
    const clean = (digits.length >= 16 && digits.startsWith('00')) ? digits.slice(2) : digits;
    return clean.slice(0, 4);
  }
  return '';
}

function extractScGameNumber(packOrItem, customGames = []) {
  if (!packOrItem) return '';
  if (typeof packOrItem === 'string') return extractScGameNumberFromStr(packOrItem);
  if (typeof packOrItem !== 'object') return '';
  const directPrefix = String(packOrItem.barcodePrefix || packOrItem.gameCode || '').replace(/\D/g, '');
  if (/^\d{4}$/.test(directPrefix)) return directPrefix;
  const gNum = String(packOrItem.gameNumber || '').replace(/\D/g, '');
  if (/^\d{4}$/.test(gNum)) return gNum;
  const gid = String(packOrItem.gameId || '').trim();
  const gidMatch = gid.match(/^(?:scel_|sc_?|g)?(\d{4})$/i);
  if (gidMatch) return gidMatch[1];
  if (gid) {
    const allCatalog = [
      ...(Array.isArray(customGames) ? customGames.filter(g => g && parseStrictJurisdictionCode(g.jurisdiction) === 'SC') : []),
      ...SCEL_GAMES
    ];
    const found = allCatalog.find(g => g && String(g.id) === gid);
    if (found && /^\d{4}$/.test(String(found.barcodePrefix || found.gameNumber || ''))) {
      return String(found.barcodePrefix || found.gameNumber);
    }
  }
  const bcList = [
    packOrItem.standardBarcode,
    packOrItem.originalBarcode,
    packOrItem.displayBarcode,
    packOrItem.barcode,
    packOrItem.pendingEndShiftParsed?.gameNumber ? `${packOrItem.pendingEndShiftParsed.gameNumber}-${packOrItem.pendingEndShiftParsed.basePackNumber || packOrItem.pendingEndShiftParsed.packNumber || ''}` : null,
    Array.isArray(packOrItem.scannedBarcodes) && packOrItem.scannedBarcodes[0]
      ? (typeof packOrItem.scannedBarcodes[0] === 'string' ? packOrItem.scannedBarcodes[0] : (packOrItem.scannedBarcodes[0].standardBarcode || packOrItem.scannedBarcodes[0].barcode))
      : null
  ];
  for (const bc of bcList) {
    const g = extractScGameNumberFromStr(bc);
    if (g) return g;
  }
  return '';
}

function extractScCheckDigit(packOrItem, customGames = []) {
  if (!packOrItem) return '';
  if (typeof packOrItem === 'string') {
    const s = packOrItem.trim();
    const four = s.match(/^[^0-9]*\d{4}[-_/\s.:]+\d{6}[-_/\s.:]+(\d)(?:[-_/\s.:]|$)/);
    if (four) return four[1];
    const packCheck = s.match(/^#?\d{6}[-_/\s.:]+(\d)\s*$/);
    if (packCheck) return packCheck[1];
    const digits = s.replace(/[^0-9]/g, '');
    if (digits.length >= 14) {
      const parsed = parseSouthCarolinaLotteryBarcode(s, customGames);
      if (parsed && parsed.checkDigit !== undefined && parsed.checkDigit !== null && /^\d$/.test(String(parsed.checkDigit).trim())) {
        return String(parsed.checkDigit).trim();
      }
    }
    return '';
  }
  if (typeof packOrItem !== 'object') return '';
  const direct = packOrItem.checkDigit ?? packOrItem.checkCode ?? packOrItem.pendingEndShiftParsed?.checkDigit;
  if (direct !== undefined && direct !== null && /^\d$/.test(String(direct).trim())) {
    return String(direct).trim();
  }
  const combinedMatch = String(packOrItem.packCombined || '').trim().match(/^#?\d{6}[-_/\s.:]+(\d)/);
  if (combinedMatch) return combinedMatch[1];
  for (const bc of [packOrItem.displayBarcode, packOrItem.standardBarcode, packOrItem.originalBarcode, packOrItem.barcode]) {
    const m = String(bc || '').trim().match(/^[^0-9]*\d{4}[-_/\s.:]+\d{6}[-_/\s.:]+(\d)(?:[-_/\s.:]|$)/);
    if (m) return m[1];
  }
  return '';
}

/**
 * Generates the canonical South Carolina physical pack identity without stripping leading zeros
 * and without including ticket position digits.
 */
export function extractSouthCarolinaCanonicalPackIdentity(packOrItem, customGames = []) {
  const empty = {
    jurisdiction: 'SC',
    gameNumber: '',
    gameId: '',
    canonicalPack: '',
    checkDigit: '',
    packCombined: '',
    displayPack: '',
    isComplete: false
  };
  if (!packOrItem) return empty;
  if (typeof packOrItem === 'object' && parseStrictJurisdictionCode(packOrItem.jurisdiction) === 'GA') {
    return { ...empty, jurisdiction: 'GA' };
  }
  const gameNumber = extractScGameNumber(packOrItem, customGames);
  const gameId = (typeof packOrItem === 'object' && packOrItem.gameId) ? String(packOrItem.gameId).trim() : '';
  const checkDigit = extractScCheckDigit(packOrItem, customGames);
  const pack6 = formatSouthCarolinaPackNumber(packOrItem, '');
  const rawPackStr = typeof packOrItem === 'string'
    ? packOrItem.trim()
    : String(packOrItem.basePackNumber || packOrItem.packNumber || packOrItem.pack || packOrItem.canonicalPack || '').trim();
  const cleanDigits = /^\d{6}$/.test(pack6) ? pack6 : String(pack6 || '').replace(/[^0-9]/g, '');
  const isComplete = /^\d{6}$/.test(cleanDigits);
  const canonicalPack = isComplete ? cleanDigits : (cleanDigits || (pack6 && pack6 !== '---' ? pack6 : rawPackStr));
  return {
    jurisdiction: 'SC',
    gameNumber,
    gameId,
    canonicalPack,
    checkDigit,
    packCombined: isComplete && checkDigit ? `${canonicalPack}-${checkDigit}` : canonicalPack,
    displayPack: canonicalPack,
    isComplete
  };
}

export function extractSouthCarolinaPackNumber(parsed, rawBarcode = '', fallbackPack = '') {
  if (parsed && parsed.jurisdiction === 'SC') {
    const p = parsed.basePackNumber || parsed.packNumber;
    if (p && /^\d{6}$/.test(String(p).trim())) return String(p).trim();
  }
  const s = String(rawBarcode || '').trim();
  const four = s.match(/^\d{4}[-_/\s.:]+(\d{6})[-_/\s.:]+\d[-_/\s.:]+\d{3}/);
  if (four) return four[1];
  const digits = s.replace(/[^0-9]/g, '');
  if (digits.length >= 14) return digits.slice(4, 10);
  return formatSouthCarolinaPackNumber(fallbackPack, String(fallbackPack || '').trim());
}

export function matchSouthCarolinaPack(packA, packB, customGames = []) {
  if (!packA || !packB) return false;
  if (typeof packA === 'object' && parseStrictJurisdictionCode(packA.jurisdiction) === 'GA') return false;
  if (typeof packB === 'object' && parseStrictJurisdictionCode(packB.jurisdiction) === 'GA') return false;
  const idA = extractSouthCarolinaCanonicalPackIdentity(packA, customGames);
  const idB = extractSouthCarolinaCanonicalPackIdentity(packB, customGames);
  if (!idA.canonicalPack || !idB.canonicalPack) return false;
  // Rule C: Different games with matching pack numbers never conflict
  if (idA.gameNumber && idB.gameNumber && idA.gameNumber !== idB.gameNumber) return false;
  if (idA.isComplete && idB.isComplete) {
    if (idA.canonicalPack !== idB.canonicalPack) return false;
    if (idA.checkDigit && idB.checkDigit && idA.checkDigit !== idB.checkDigit) return false;
    return true;
  }
  if (idA.isComplete !== idB.isComplete) return false;
  // Zero-preserving exact fallback only when neither carries full 6 digits
  return idA.canonicalPack === idB.canonicalPack;
}

export const SOUTH_CAROLINA_LOTTERY_ENGINE = Object.freeze({
  jurisdiction: 'SC',
  name: 'South Carolina Education Lottery',
  bookDigits: 6,
  catalog: SCEL_GAMES,
  parseBarcode: parseSouthCarolinaLotteryBarcode,
  findGame: findSouthCarolinaCatalogGame,
  formatPackNumber: formatSouthCarolinaPackNumber,
  extractPackNumber: extractSouthCarolinaPackNumber,
  getCanonicalIdentity: extractSouthCarolinaCanonicalPackIdentity,
  matchPack: matchSouthCarolinaPack,
  computeCheckDigit: computeScCheckDigit
});

// ============================================================================
// SOUTH CAROLINA PHYSICAL-PACK CORRECTION PERSISTENCE & LOOKUP (SC-ONLY)
// ============================================================================

function resolveScCorrectionStoreContext({ storeId = null, jurisdiction = null, storesList = [] } = {}) {
  const cleanSid = typeof storeId === 'string' ? storeId.trim() : '';
  const res = resolveStrictStoreJurisdiction({
    storeId: cleanSid || null,
    explicitJurisdiction: jurisdiction,
    storesList
  });
  if (!res.ok || res.jurisdiction !== 'SC' || !res.storeId) {
    return { ok: false, storeId: res.storeId || null, jurisdiction: res.jurisdiction || null };
  }
  return { ok: true, storeId: res.storeId, jurisdiction: 'SC' };
}

export function extractScPackIdentityParts(input, customGames = []) {
  if (!input) return { gameNumber: '', packNumber: '', checkDigit: '', isComplete: false };
  if (typeof input === 'object' && parseStrictJurisdictionCode(input.jurisdiction) === 'GA') {
    return { gameNumber: '', packNumber: '', checkDigit: '', isComplete: false };
  }
  const canonical = extractSouthCarolinaCanonicalPackIdentity(input, customGames);
  const explicitGame = (typeof input === 'object' && (input.gameNumber || input.barcodePrefix))
    ? String(input.gameNumber || input.barcodePrefix).replace(/\D/g, '')
    : '';
  const gameNumber = /^\d{4}$/.test(explicitGame) ? explicitGame : (canonical.gameNumber || '');
  const rawExplicitPack = (typeof input === 'object')
    ? formatSouthCarolinaPackNumber(input.basePackNumber || input.packNumber || input.pack || '', '')
    : '';
  const packNumber = /^\d{6}$/.test(rawExplicitPack) ? rawExplicitPack : (canonical.canonicalPack || '');
  const explicitCheck = (typeof input === 'object' && (input.checkDigit ?? input.checkCode) !== undefined && (input.checkDigit ?? input.checkCode) !== null)
    ? String(input.checkDigit ?? input.checkCode).trim()
    : '';
  const checkDigit = /^\d$/.test(explicitCheck) ? explicitCheck : (canonical.checkDigit || '');
  return {
    gameNumber,
    packNumber,
    checkDigit,
    isComplete: /^\d{4}$/.test(gameNumber) && /^\d{6}$/.test(packNumber)
  };
}

export function buildScPackIdentityKey(parts, storeId = '') {
  const sid = String(storeId || '').trim();
  const g = String(parts?.gameNumber || '').trim();
  const p = String(parts?.packNumber || '').trim();
  const c = String(parts?.checkDigit || '').trim();
  if (!sid || !/^\d{4}$/.test(g) || !/^\d{6}$/.test(p)) return '';
  return c ? `SC:${sid}:${g}:${p}:${c}` : `SC:${sid}:${g}:${p}`;
}

function scPackIdentityMatches(a, b) {
  if (!a || !b) return false;
  if (!/^\d{4}$/.test(String(a.gameNumber || '')) || !/^\d{4}$/.test(String(b.gameNumber || ''))) return false;
  if (!/^\d{6}$/.test(String(a.packNumber || '')) || !/^\d{6}$/.test(String(b.packNumber || ''))) return false;
  if (a.gameNumber !== b.gameNumber) return false;
  if (a.packNumber !== b.packNumber) return false;
  if (a.checkDigit && b.checkDigit && a.checkDigit !== b.checkDigit) return false;
  return true;
}

function extractScRawTicketPositionParts(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const s = stripScannerPrefix(raw);
  if (!s || /[a-zA-Z]/.test(s)) return null;
  const printed = parseScelPrintedTicketNumber(s);
  if (printed && printed.isValid) {
    return {
      gameNumber: printed.gameNumber,
      packNumber: printed.packNumber,
      checkDigit: printed.checkDigit,
      ticketString: printed.ticketNumber,
      ticketNumber: parseInt(printed.ticketNumber, 10),
      rawSuffix: printed.rawSuffix || null
    };
  }
  const delimSc = s.match(/^(\d{4})[-_/\s.:]+(\d{6})[-_/\s.:]+(\d{1})[-_/\s.:]+(\d{3})(?:[-_/\s.:]*([([{]?\d{3,4}[)\]}]?))?$/);
  if (delimSc) {
    return {
      gameNumber: delimSc[1],
      packNumber: delimSc[2],
      checkDigit: delimSc[3],
      ticketString: delimSc[4],
      ticketNumber: parseInt(delimSc[4], 10),
      rawSuffix: delimSc[5] ? (delimSc[5].match(/^[([{]/) ? delimSc[5] : `(${delimSc[5]})`) : null
    };
  }
  const digitsOnly = stripLeadingZeroPadding(s.replace(/[^0-9]/g, ''));
  const parenSuffix = s.match(/[([{](\d{1,4})[)\]}]/)?.[1] || null;
  if (digitsOnly.length === 14 || digitsOnly.length === 17 || (digitsOnly.length >= 18 && digitsOnly.length <= 30)) {
    const gameNumber = digitsOnly.slice(0, 4);
    const packNumber = digitsOnly.slice(4, 10);
    const expectedCheck = computeScCheckDigit(packNumber);
    const explicitSuffix = parenSuffix || (digitsOnly.length === 17 ? digitsOnly.slice(14, 17) : null);
    const secInt = explicitSuffix ? parseInt(explicitSuffix, 10) : NaN;
    const layoutMeta = analyzeScContinuousLayout({ digits: digitsOnly, knownPackSize: null, expectedCheck, secInt });
    const isLayoutB = layoutMeta.isLayoutB;
    const ticketString = isLayoutB ? digitsOnly.slice(10, 13) : digitsOnly.slice(11, 14);
    const checkDigit = isLayoutB ? expectedCheck : digitsOnly.slice(10, 11);
    const rawSuffix = parenSuffix ? `(${parenSuffix})` : (digitsOnly.length === 17 ? `(${digitsOnly.slice(14, 17)})` : null);
    return {
      gameNumber,
      packNumber,
      checkDigit,
      ticketString,
      ticketNumber: parseInt(ticketString, 10),
      rawSuffix
    };
  }
  return null;
}

export function hasScPackDetailsChanged(baseline, current) {
  if (!baseline || !current) return false;
  if (baseline.gameNumber !== undefined && current.gameNumber !== undefined) {
    const bGame = String(baseline.gameNumber || '').replace(/\D/g, '');
    const cGame = String(current.gameNumber || '').replace(/\D/g, '');
    if (bGame && cGame && bGame !== cGame) return true;
  }
  if (baseline.packNumber !== undefined && current.packNumber !== undefined) {
    const bPack = formatSouthCarolinaPackNumber(baseline.packNumber, '');
    const cPack = formatSouthCarolinaPackNumber(current.packNumber, '');
    if (bPack && cPack && bPack !== cPack) return true;
  }
  const bName = String(baseline.gameName || '').trim();
  const cName = String(current.gameName || '').trim();
  if (bName !== cName) return true;
  const bPrice = Number(baseline.price);
  const cPrice = Number(current.price);
  if (!Number.isNaN(cPrice) && cPrice > 0 && Math.abs((Number.isNaN(bPrice) ? 0 : bPrice) - cPrice) > 0.001) return true;
  const bSize = baseline.packSize != null && baseline.packSize !== '' ? Number(baseline.packSize) : null;
  const cSize = current.packSize != null && current.packSize !== '' ? Number(current.packSize) : null;
  if (cSize !== null && !Number.isNaN(cSize) && cSize > 0 && bSize !== cSize) return true;
  return false;
}

function getScPackCorrectionRecords(stateOrCorrections, storeId) {
  const mapObj = (stateOrCorrections && typeof stateOrCorrections === 'object' && 'scPackCorrections' in stateOrCorrections)
    ? stateOrCorrections.scPackCorrections
    : stateOrCorrections;
  if (!mapObj || typeof mapObj !== 'object') return [];
  const rawList = Array.isArray(mapObj) ? mapObj : Object.values(mapObj);
  return rawList.filter(rec =>
    rec &&
    typeof rec === 'object' &&
    parseStrictJurisdictionCode(rec.jurisdiction) === 'SC' &&
    String(rec.storeId || '').trim() === storeId
  );
}

export const SC_PACK_REFERENCES = Object.freeze([
  Object.freeze({
    gameNumber: '1684',
    packNumber: '370909',
    gameName: 'HIT $500',
    packSize: 30,
    packCost: 300,
    source: 'VERIFIED_REPORT'
  }),
  Object.freeze({
    gameNumber: '1713',
    packNumber: '027002',
    checkDigit: '5',
    gameName: '10 TIMES LUCKY',
    packSize: 30,
    packCost: null,
    source: 'VERIFIED_TICKET_SAMPLE'
  })
]);

function resolveScLookupTarget({ parsed = null, barcode = null, gameNumber = null, packNumber = null, checkDigit = null, customGames = [] } = {}) {
  const targetObj = {};
  if (parsed && typeof parsed === 'object') {
    if (parseStrictJurisdictionCode(parsed.jurisdiction) === 'GA') return null;
    Object.assign(targetObj, parsed);
  }
  if (gameNumber) targetObj.gameNumber = gameNumber;
  if (packNumber) targetObj.packNumber = packNumber;
  if (checkDigit !== null && checkDigit !== undefined && String(checkDigit) !== '') {
    targetObj.checkDigit = String(checkDigit);
  }
  if (barcode && typeof barcode === 'string') {
    if (!targetObj.barcode) targetObj.barcode = barcode;
    const rawParts = extractScPackIdentityParts(barcode, customGames);
    if (!targetObj.gameNumber && rawParts.gameNumber) targetObj.gameNumber = rawParts.gameNumber;
    if (!targetObj.packNumber && rawParts.packNumber) targetObj.packNumber = rawParts.packNumber;
    if (!targetObj.checkDigit && rawParts.checkDigit) targetObj.checkDigit = rawParts.checkDigit;
  }
  const target = extractScPackIdentityParts(targetObj, customGames);
  return target.isComplete ? target : null;
}

/**
 * Looks up a verified SC physical-pack reference record by exact (gameNumber + packNumber).
 * Strictly limited to configured South Carolina stores.
 */
export function lookupScPackReference({
  storeId = null,
  jurisdiction = null,
  storesList = [],
  parsed = null,
  barcode = null,
  gameNumber = null,
  packNumber = null,
  customGames = []
} = {}) {
  const ctx = resolveScCorrectionStoreContext({ storeId, jurisdiction, storesList });
  if (!ctx.ok) return null;
  const target = resolveScLookupTarget({ parsed, barcode, gameNumber, packNumber, customGames });
  if (!target) return null;
  return SC_PACK_REFERENCES.find(rec => rec.gameNumber === target.gameNumber && rec.packNumber === target.packNumber) || null;
}

/**
 * Looks up saved pack-level manual corrections strictly for an SC store and physical pack.
 * Matches original scanned physical identity first, then a single unambiguous corrected-identity alias.
 */
export function lookupScPackCorrection(stateOrCorrections, {
  storeId = null,
  jurisdiction = null,
  storesList = [],
  parsed = null,
  barcode = null,
  gameNumber = null,
  packNumber = null,
  checkDigit = null,
  customGames = []
} = {}) {
  const ctx = resolveScCorrectionStoreContext({
    storeId: storeId || stateOrCorrections?.storeId,
    jurisdiction,
    storesList
  });
  if (!ctx.ok) return null;

  const target = resolveScLookupTarget({ parsed, barcode, gameNumber, packNumber, checkDigit, customGames });
  if (!target) return null;

  const records = getScPackCorrectionRecords(stateOrCorrections, ctx.storeId);
  if (records.length === 0) return null;

  const sortNewest = (a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''));

  const exactOrig = records
    .filter(rec => scPackIdentityMatches(rec.originalIdentity, target))
    .sort(sortNewest);
  if (exactOrig.length > 0) return exactOrig[0];

  const aliasMatches = records
    .filter(rec => scPackIdentityMatches(rec.correctedIdentity, target))
    .sort(sortNewest);
  if (aliasMatches.length === 1) return aliasMatches[0];
  return null;
}

/**
 * Persists a physical-pack-scoped manual correction strictly for an SC store.
 * Preserves the original scanned barcode and physical-pack identity alongside any corrected identity alias.
 */
export function upsertScPackCorrection(stateObj, {
  storeId = null,
  jurisdiction = null,
  storesList = [],
  originalIdentity = null,
  originalBarcode = '',
  correctedDetails = null,
  customGames = []
} = {}) {
  if (!stateObj || typeof stateObj !== 'object' || !correctedDetails) {
    return { saved: false, reason: 'INVALID_ARGS', record: null };
  }
  const ctx = resolveScCorrectionStoreContext({
    storeId: storeId || stateObj.storeId,
    jurisdiction,
    storesList
  });
  if (!ctx.ok) {
    return { saved: false, reason: 'NOT_SOUTH_CAROLINA_STORE', record: null };
  }

  const corrParts = extractScPackIdentityParts(correctedDetails, customGames);
  const origSource = originalIdentity || originalBarcode || correctedDetails;
  let origParts = extractScPackIdentityParts(origSource, customGames);
  if (!origParts.isComplete && corrParts.isComplete) {
    origParts = { ...corrParts };
  }
  const finalGame = corrParts.gameNumber || origParts.gameNumber;
  const finalPack = corrParts.packNumber || origParts.packNumber;
  if (!/^\d{4}$/.test(finalGame) || !/^\d{6}$/.test(finalPack) || !origParts.isComplete) {
    return { saved: false, reason: 'INCOMPLETE_PACK_IDENTITY', record: null };
  }

  const packChanged = finalPack !== origParts.packNumber;
  const finalCheck = packChanged
    ? (corrParts.checkDigit || '')
    : (corrParts.checkDigit || origParts.checkDigit || '');

  const correctedIdentity = {
    gameNumber: finalGame,
    packNumber: finalPack,
    checkDigit: finalCheck
  };

  if (!stateObj.scPackCorrections || typeof stateObj.scPackCorrections !== 'object' || Array.isArray(stateObj.scPackCorrections)) {
    stateObj.scPackCorrections = {};
  }

  const records = getScPackCorrectionRecords(stateObj, ctx.storeId);
  let existing = records.find(rec => scPackIdentityMatches(rec.originalIdentity, origParts)) || null;
  if (!existing) {
    const aliasOwners = records.filter(rec => scPackIdentityMatches(rec.correctedIdentity, origParts));
    if (aliasOwners.length === 1) {
      existing = aliasOwners[0];
    }
  }

  const preservedOrig = existing?.originalIdentity?.packNumber
    ? { ...existing.originalIdentity }
    : { gameNumber: origParts.gameNumber, packNumber: origParts.packNumber, checkDigit: origParts.checkDigit || '' };
  const primaryId = existing?.id || buildScPackIdentityKey(preservedOrig, ctx.storeId);
  if (!primaryId) {
    return { saved: false, reason: 'INVALID_KEY', record: null };
  }

  const rawName = String(correctedDetails.gameName || existing?.gameName || '').trim();
  const price = Math.max(0.01, Number(correctedDetails.price ?? existing?.price ?? 1) || 1);
  const packSize = Math.max(1, parseInt(correctedDetails.packSize ?? existing?.packSize ?? 100, 10) || 100);
  const bookValue = Number((price * packSize).toFixed(2));
  const preservedOrigBarcode = existing?.originalBarcode || String(originalBarcode || '').trim();

  const record = {
    id: primaryId,
    storeId: ctx.storeId,
    jurisdiction: 'SC',
    originalBarcode: preservedOrigBarcode,
    originalIdentity: preservedOrig,
    correctedIdentity,
    gameNumber: finalGame,
    barcodePrefix: finalGame,
    gameId: `sc${finalGame}`,
    gameName: rawName || 'Scratch-Off Game',
    packNumber: finalPack,
    basePackNumber: finalPack,
    checkDigit: finalCheck,
    packCombined: finalCheck ? `${finalPack}-${finalCheck}` : finalPack,
    price,
    packSize,
    bookValue,
    updatedAt: new Date().toISOString()
  };

  stateObj.scPackCorrections[primaryId] = record;
  return { saved: true, record };
}

/**
 * Applies a saved SC pack correction onto a parsed barcode result while keeping
 * ticket number and ticket-specific fields strictly from the newly scanned barcode.
 */
export function applyScPackCorrectionToParsedBarcode(parsed, stateOrCorrections, {
  storeId = null,
  jurisdiction = null,
  storesList = [],
  rawBarcode = '',
  customGames = []
} = {}) {
  const ctx = resolveScCorrectionStoreContext({
    storeId: storeId || stateOrCorrections?.storeId,
    jurisdiction,
    storesList
  });
  if (!ctx.ok) return parsed;
  if (parsed?.wrongJurisdiction || parsed?.isRetailProduct) return parsed;

  const barcodeStr = String(rawBarcode || parsed?.raw || parsed?.standardBarcode || '').trim();
  const corr = lookupScPackCorrection(stateOrCorrections, {
    storeId: ctx.storeId,
    jurisdiction: 'SC',
    storesList,
    parsed,
    barcode: barcodeStr,
    customGames
  });
  if (!corr) {
    const ref = lookupScPackReference({
      storeId: ctx.storeId,
      jurisdiction: 'SC',
      storesList,
      parsed,
      barcode: barcodeStr,
      customGames
    });
    if (!ref || !parsed || !parsed.isValid || parsed.isPackBarcode) return parsed;
    const refPackSize = Number(ref.packSize) || parsed.packSize || null;
    const refTixNum = parsed.ticketNumber;
    if (refPackSize != null && refTixNum !== null && refTixNum >= refPackSize) {
      return {
        isValid: false,
        jurisdiction: 'SC',
        isNonLotteryBarcode: true,
        isRetailProduct: false,
        error: `Ticket number #${refTixNum} out of roll range (0 to ${refPackSize - 1})`,
        raw: barcodeStr
      };
    }
    const refName = ref.gameName || parsed.gameName;
    const refCd = (refPackSize != null && refTixNum !== null && refTixNum >= 0) ? (refPackSize - 1) - refTixNum : null;
    const refCdStr = refCd !== null && refCd >= 0 ? String(refCd).padStart(3, '0') : parsed.countdownCode;
    const useExplicit = Boolean(parsed.hasExplicitSecurityCode && parsed.rawSuffix);
    const refSuffix = useExplicit ? parsed.rawSuffix : (refCdStr ? `(${refCdStr})` : parsed.rawSuffix);
    const refSec = useExplicit ? (parsed.securityCode || parsed.rawSuffix.replace(/[^0-9]/g, '')) : (refCdStr || parsed.securityCode || null);
    const refCanonical = parsed.canonicalId || parsed.standardBarcode;
    return {
      ...parsed,
      gameName: refName,
      packSize: refPackSize,
      countdownCode: refCdStr,
      securityCode: refSec,
      rawSuffix: refSuffix,
      fullId: refSuffix && refCanonical ? `${refCanonical}${refSuffix.replace(/\s+/g, '')}` : parsed.fullId,
      displayBarcode: refSuffix && refCanonical ? `${refCanonical} ${refSuffix}` : parsed.displayBarcode,
      hasVerifiedScPackReference: true,
      scPackReference: ref,
      ...(ref.packCost != null ? { packCost: ref.packCost } : {}),
      game: parsed.game
        ? {
          ...parsed.game,
          name: refName,
          packSize: refPackSize,
          ...(ref.packCost != null ? { packCost: ref.packCost } : {})
        }
        : parsed.game
    };
  }

  // Recover ticket position from newly scanned barcode even if the printed game # was uncatalogued before correction
  let baseParsed = parsed;
  if (!baseParsed || !baseParsed.isValid) {
    if (!baseParsed?.isUncatalogued) return parsed;
    const rawParts = extractScRawTicketPositionParts(barcodeStr);
    if (!rawParts || isNaN(rawParts.ticketNumber)) return parsed;
    baseParsed = {
      ...baseParsed,
      isValid: true,
      isUncatalogued: false,
      isUnknownGame: false,
      isNonLotteryBarcode: false,
      error: undefined,
      jurisdiction: 'SC',
      isPackBarcode: false,
      gameNumber: rawParts.gameNumber,
      basePackNumber: rawParts.packNumber,
      packNumber: rawParts.packNumber,
      packClean: rawParts.packNumber,
      checkDigit: rawParts.checkDigit,
      checkCode: rawParts.checkDigit,
      packCombined: rawParts.checkDigit ? `${rawParts.packNumber}-${rawParts.checkDigit}` : rawParts.packNumber,
      ticketNumber: rawParts.ticketNumber,
      ticketString: rawParts.ticketString,
      rawSuffix: rawParts.rawSuffix,
      hasExplicitSecurityCode: Boolean(rawParts.rawSuffix),
      securityCode: rawParts.rawSuffix ? rawParts.rawSuffix.replace(/[^0-9]/g, '') : null,
      raw: barcodeStr
    };
  }

  const effGame = corr.gameNumber || baseParsed.gameNumber;
  const effPack = corr.packNumber || baseParsed.basePackNumber || baseParsed.packNumber;
  const packSize = Number(corr.packSize) || baseParsed.packSize || null;
  const ticketNum = baseParsed.ticketNumber;
  const ticketStr = baseParsed.ticketString || (ticketNum !== null && ticketNum !== undefined ? String(ticketNum).padStart(3, '0') : '000');

  if (packSize != null && ticketNum !== null && ticketNum >= packSize) {
    return {
      isValid: false,
      jurisdiction: 'SC',
      isNonLotteryBarcode: true,
      isRetailProduct: false,
      error: `Ticket number #${ticketNum} out of roll range (0 to ${packSize - 1})`,
      raw: barcodeStr
    };
  }

  const effCheck = (effPack === (baseParsed.basePackNumber || baseParsed.packNumber))
    ? (corr.checkDigit || baseParsed.checkDigit || baseParsed.checkCode || '')
    : (corr.checkDigit || '');
  const countdown = (packSize != null && ticketNum !== null && ticketNum >= 0) ? (packSize - 1) - ticketNum : null;
  const countdownCode = countdown !== null && countdown >= 0 ? String(countdown).padStart(3, '0') : baseParsed.countdownCode;
  const finalSuffix = baseParsed.hasExplicitSecurityCode && baseParsed.rawSuffix
    ? baseParsed.rawSuffix
    : (countdownCode ? `(${countdownCode})` : baseParsed.rawSuffix);
  const explicitPin = (baseParsed.hasExplicitSecurityCode && baseParsed.rawSuffix)
    ? baseParsed.rawSuffix.replace(/[^0-9]/g, '')
    : null;
  const sec = explicitPin || countdownCode || baseParsed.securityCode || null;
  const canonicalId = effCheck ? `${effGame}-${effPack}-${effCheck}-${ticketStr}` : `${effGame}-${effPack}-${ticketStr}`;
  const fullId = finalSuffix ? `${canonicalId}${finalSuffix.replace(/\s+/g, '')}` : canonicalId;
  const displayBarcode = finalSuffix ? `${canonicalId} ${finalSuffix}` : canonicalId;

  return {
    ...baseParsed,
    isValid: true,
    jurisdiction: 'SC',
    engine: 'SC',
    gameNumber: effGame,
    basePackNumber: effPack,
    packNumber: effPack,
    packClean: effPack,
    checkDigit: effCheck || null,
    checkCode: effCheck || null,
    packCombined: effCheck ? `${effPack}-${effCheck}` : effPack,
    ticketNumber: ticketNum,
    ticketString: ticketStr,
    countdownCode,
    securityCode: sec,
    rawSuffix: finalSuffix,
    standardBarcode: canonicalId,
    canonicalId,
    fullId,
    displayBarcode,
    scannedRawBarcode: barcodeStr || baseParsed.raw,
    originalScannedGameNumber: baseParsed.gameNumber,
    originalScannedPackNumber: baseParsed.basePackNumber || baseParsed.packNumber,
    originalScannedCheckDigit: baseParsed.checkDigit || baseParsed.checkCode || '',
    hasSavedScPackCorrection: true,
    scPackCorrection: corr,
    gameName: corr.gameName,
    price: Number(corr.price),
    packSize,
    bookValue: Number(corr.bookValue) || ((Number(corr.price) || 1) * (packSize || 100)),
    game: {
      id: corr.gameId || `sc${effGame}`,
      gameNumber: effGame,
      barcodePrefix: effGame,
      name: corr.gameName,
      price: Number(corr.price),
      packSize,
      bookValue: Number(corr.bookValue) || ((Number(corr.price) || 1) * (packSize || 100)),
      jurisdiction: 'SC'
    }
  };
}


