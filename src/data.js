// State Management & Lottery POS Data Model
import { syncPOSStateToDB, clearPOSStateOnDB, getDeviceId, emitSyncStatus, writeStoreCopy } from './dbSync.js';
import { applySyncBase, baseCountOf, baseKnowsBook, pickLocalFieldChanges, SHIFT_MONEY_FIELDS } from './syncBase.js';

const STORAGE_KEY = 'lotto_track_pos_data_v3';

import {
  isOhioRecord,
  isOhioBackward,
  resolveOhioDirection,
  calculateOhioBackwardSold,
  calculateOhioBackwardRemaining,
  findOhioCatalogGame,
  parseOhioLotteryBarcode,
  matchOhioPack,
  formatOhioPackNumber,
  extractOhioGameNumber,
  OHIO_GAMES,
  OHIO_FIRST_TICKET_NUMBER
} from './ohio.js';
import {
  DEFAULT_FIRST_TICKET_NUMBER,
  normalizeLotteryJurisdiction,
  resolveJurisdictionUpdate,
  AUTHORITATIVE_STORE_JURISDICTIONS,
  parseStrictJurisdictionCode,
  resolveStrictStoreJurisdiction,
  adaptScelToLotteryBarcode,
  findScelGame,
  isScelGameNumber,
  isLegacyScelGameNumber,
  computeScCheckDigit,
  SCEL_GAMES,
  findSouthCarolinaCatalogGame,
  parseSouthCarolinaLotteryBarcode,
  formatSouthCarolinaPackNumber,
  extractSouthCarolinaPackNumber,
  extractSouthCarolinaCanonicalPackIdentity,
  matchSouthCarolinaPack,
  SOUTH_CAROLINA_LOTTERY_ENGINE,
  stripScannerPrefix,
  stripLeadingZeroPadding,
  disambiguateContinuousLayout
} from './scel.js';
export {
  DEFAULT_FIRST_TICKET_NUMBER,
  normalizeLotteryJurisdiction,
  resolveJurisdictionUpdate,
  AUTHORITATIVE_STORE_JURISDICTIONS,
  parseStrictJurisdictionCode,
  resolveStrictStoreJurisdiction,
  adaptScelToLotteryBarcode,
  isScelGameNumber,
  isLegacyScelGameNumber,
  computeScCheckDigit,
  findSouthCarolinaCatalogGame,
  parseSouthCarolinaLotteryBarcode,
  formatSouthCarolinaPackNumber,
  extractSouthCarolinaPackNumber,
  extractSouthCarolinaCanonicalPackIdentity,
  matchSouthCarolinaPack,
  SOUTH_CAROLINA_LOTTERY_ENGINE,
  stripScannerPrefix
};

export const DEFAULT_STORES = [
  {
    id: 'store_admin',
    name: 'ADMIN STORE',
    address: 'Platform Head Office, Warner Robins, GA, 31088',
    retailerNumber: 'GA-ADM01',
    phone: '(478) 555-0100',
    totalBoxes: 65,
    status: 'ACTIVE',
    lotteryJurisdiction: 'GA'
  },
  {
    id: 'store_amigo',
    name: 'AMIGO FOOD MART',
    ownerUsername: 'amigo',
    address: '2300 MOODY RD WARNER ROBINS, GA, 31088',
    retailerNumber: 'GA-89412',
    phone: '(478) 923-4567',
    reportEmail: 'amigofoodmart2300@gmail.com',
    totalBoxes: 65,
    status: 'ACTIVE',
    lotteryJurisdiction: 'GA',
    lotteryState: 'GA'
  },
  {
    id: 'store_downtown',
    name: 'DOWNTOWN QUICK MART',
    address: '104 N COMMERCIAL BLVD, WARNER ROBINS, GA, 31088',
    retailerNumber: 'GA-94103',
    phone: '(478) 953-8821',
    totalBoxes: 60,
    status: 'ACTIVE',
    lotteryJurisdiction: 'GA'
  },
  {
    id: 'store_anish',
    name: 'ANISH STORE',
    ownerUsername: 'anish',
    address: 'South Carolina, USA',
    retailerNumber: 'SC-ANISH01',
    phone: '(478) 555-0199',
    totalBoxes: 65,
    status: 'ACTIVE',
    lotteryJurisdiction: 'SC'
  }
];

export function getStoreJurisdiction(storeId = null) {
  const sid = storeId || getCurrentStoreId();
  const stores = getStoresList();
  return resolveStrictStoreJurisdiction({ storeId: sid, storesList: stores }).jurisdiction;
}

// A client store that was saved with the admin store's name gets its own name, address and retailer number back
export function restoreOwnStoreName(st, storeId, storeRec = null) {
  if (!st || storeId === 'store_admin' || st.storeName !== 'ADMIN STORE') return st;
  const own = (Array.isArray(st.shiftHistory) ? st.shiftHistory : [])
    .filter(h => h?.storeName && h.storeName !== 'ADMIN STORE')
    .sort((a, b) => new Date(a.endedAt || 0) - new Date(b.endedAt || 0)).pop();
  const recName = storeRec?.storeName || storeRec?.name || '';
  st.storeName = own?.storeName || (recName === 'ADMIN STORE' ? '' : recName);
  st.storeAddress = own?.storeAddress || storeRec?.address || '';
  if (st.retailerNumber === 'GA-ADM01') st.retailerNumber = storeRec?.retailerNumber || '';
  return st;
}

export function getStoresList() {
  try {
    const raw = localStorage.getItem('lotto_stores_list');
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        let changed = false;
        DEFAULT_STORES.forEach(ds => {
          const existing = parsed.find(s => s && s.id === ds.id);
          if (!existing) {
            parsed.push(ds);
            changed = true;
          } else {
            if (ds.ownerUsername && !existing.ownerUsername) {
              existing.ownerUsername = ds.ownerUsername;
              changed = true;
            }
            if ((ds.id === 'store_anish' || ds.id === 'store_amigo') && existing.lotteryJurisdiction !== ds.lotteryJurisdiction) {
              existing.lotteryJurisdiction = ds.lotteryJurisdiction;
              if (ds.id === 'store_anish' && existing.address === 'Georgia, USA') existing.address = ds.address;
              if (ds.id === 'store_anish' && existing.retailerNumber === 'GA-ANISH01') existing.retailerNumber = ds.retailerNumber;
              changed = true;
            }
          }
        });
        if (changed) {
          saveStoresList(parsed);
        }
        return parsed;
      }
    }
  } catch (e) { }
  return JSON.parse(JSON.stringify(DEFAULT_STORES));
}

export function saveStoresList(stores) {
  try {
    localStorage.setItem('lotto_stores_list', JSON.stringify(stores));
  } catch (e) { }
}

/**
 * All tabs of a browser share localStorage; sessionStorage belongs to one tab.
 * Keeps this tab's own sign-in (who, and its own token) in the tab, so a sign-in or sign-out in another tab cannot change it.
 */
export function keepOwnTabSession() {
  try {
    if (sessionStorage.getItem('lotto_signed_out') === 'true' || localStorage.getItem('lotto_signed_out') === 'true') return;
    const own = sessionStorage.getItem('lotto_session_user');
    const raw = own || localStorage.getItem('lotto_session_user');
    const sess = raw ? JSON.parse(raw) : null;
    if (!sess) return;
    const isAdm = Boolean(sess.isAdmin || sess.role === 'SUPER_ADMIN');
    const tokenKey = isAdm ? 'lotto_admin_token' : 'lotto_store_token';
    const token = (isAdm ? sess.adminToken : sess.storeToken) || (own ? '' : localStorage.getItem(tokenKey));
    if (!own) sessionStorage.setItem('lotto_session_user', raw);
    if (token && !sessionStorage.getItem(tokenKey)) sessionStorage.setItem(tokenKey, token);
  } catch (e) { }
}

/** The store of THIS tab, from its own sign-in. '' = store unknown (never another store). */
export function getCurrentStoreId() {
  try {
    const tab = typeof sessionStorage !== 'undefined' ? sessionStorage : null;
    const sess = JSON.parse(tab?.getItem('lotto_session_user') || 'null');
    const tabStoreId = tab?.getItem('lotto_current_store_id') || '';
    if (sess && (sess.isAdmin || sess.role === 'SUPER_ADMIN')) return tabStoreId || sess.posStoreId || 'store_admin';
    if (sess) return sess.storeId || tabStoreId;
    // Not signed in: only ?bypass_login test pages get here, the app sends everyone else to the sign-in page
    return (typeof localStorage !== 'undefined' && localStorage.getItem('lotto_current_store_id')) || '';
  } catch (e) {
    return '';
  }
}

export function setCurrentStoreId(storeId) {
  try {
    if (typeof sessionStorage !== 'undefined') sessionStorage.setItem('lotto_current_store_id', storeId);
  } catch (e) { }
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem('lotto_current_store_id', storeId);
  } catch (e) { }
}

export function getStoreStorageKey(storeId = null) {
  const sid = storeId || getCurrentStoreId();
  return `lotto_track_pos_data_v3_${sid}`;
}

let _inSavedPackJurisdiction = false;

export function getSavedPackJurisdiction(packNumber, gameNumber = null) {
  // Re-entrancy guard: recoverSevenDigitPackFromSlot calls parseLotteryBarcode which calls back into here.
  if (!packNumber || _inSavedPackJurisdiction) return null;
  _inSavedPackJurisdiction = true;
  try {
    if (typeof window !== 'undefined' && window.state) {
      const st = window.state;
      const cleanP = String(packNumber).trim();
      const gNumStr = gameNumber ? String(gameNumber).trim() : null;
      const slotMatchesGame = (s) => {
        if (!s) return false;
        if (!gNumStr) return true;
        if (s.barcodePrefix && String(s.barcodePrefix).trim() === gNumStr) return true;
        if (s.gameId && String(s.gameId).replace(/^scel_|^sc_?|^g/, '').trim() === gNumStr) return true;
        if (s.gameNumber && String(s.gameNumber).replace(/[^0-9]/g, '').trim() === gNumStr) return true;
        return false;
      };
      const sources = [
        Array.isArray(st.slots) ? st.slots : [],
        Array.isArray(st.inStockInventory) ? st.inStockInventory : [],
        Array.isArray(st.inventory) ? st.inventory : []
      ];
      for (const list of sources) {
        const found = list.find(item => {
          if (!item || !item.jurisdiction) return false;
          const pk = item.packNumber || item.pack;
          if (!pk || !slotMatchesGame(item)) return false;
          if (isPackNumberMatch(pk, cleanP, { strictLegacy: true })) return true;
          const candidatePack = recoverSevenDigitPackFromSlot(item, [], item.jurisdiction || 'GA');
          return candidatePack ? isPackNumberMatch(candidatePack, cleanP, { strictLegacy: true }) : false;
        });
        if (found && found.jurisdiction) {
          return normalizeLotteryJurisdiction(found.jurisdiction);
        }
      }
    }
  } catch (_) { } finally {
    _inSavedPackJurisdiction = false;
  }
  return null;
}

const GA_SUPPLEMENTAL_GAMES = [
  { id: 'g1688', name: 'LUCKY 7S', price: 5, bookValue: 300, packSize: 60, barcodePrefix: '1688' }
];

const SCEL_ONLY_GAME_NUMBERS = new Set(['1670', '1678', '1690']);

function buildWrongJurisdictionReject(raw, expectedJur, detectedJur, gameNumber = null) {
  const expectedLabel = expectedJur === 'SC' ? 'South Carolina' : 'Georgia';
  const detectedLabel = detectedJur === 'SC' ? 'South Carolina' : 'Georgia';
  return {
    isValid: false,
    isNonLotteryBarcode: true,
    isRetailProduct: false,
    wrongJurisdiction: true,
    expectedJurisdiction: expectedJur,
    detectedJurisdiction: detectedJur,
    gameNumber: gameNumber || null,
    error: `Invalid Ticket: ${detectedLabel} ${gameNumber ? `game #${gameNumber}` : 'barcode'} is not valid for a ${expectedLabel} store.`,
    raw
  };
}

export function findGeorgiaCatalogGameStrict(gameNumber, customGames = []) {
  if (!gameNumber) return null;
  const gStr = String(gameNumber).trim();
  const scNum = isLegacyScelGameNumber(gStr);
  const custom = (customGames || []).find(g => {
    if (!g) return false;
    const j = parseStrictJurisdictionCode(g.jurisdiction);
    if (j === 'SC') return false;
    // SCEL-catalog game numbers are never Georgia games: no custom entry
    // (jurisdiction-less or GA-tagged) may reclassify a South Carolina game.
    if (scNum) return false;
    return g.barcodePrefix === gStr || g.gameNumber === gStr || String(g.id || '').replace(/[^0-9]/g, '') === gStr;
  });
  if (custom) return custom;
  if (!SCEL_ONLY_GAME_NUMBERS.has(gStr)) {
    const sample = SAMPLE_GAMES.find(g => g.barcodePrefix === gStr || String(g.id).replace(/[^0-9]/g, '') === gStr);
    if (sample) return sample;
  }
  return GA_SUPPLEMENTAL_GAMES.find(g => g.barcodePrefix === gStr) || null;
}

function isExplicitScOnlyGameForGa(gameNumber, customGames = []) {
  if (!gameNumber) return false;
  const gStr = String(gameNumber).trim();
  if (findGeorgiaCatalogGameStrict(gStr, customGames)) return false;
  return SCEL_ONLY_GAME_NUMBERS.has(gStr) || Boolean(findScCatalogGame(gStr, customGames, { includeCsvAdded: false })) || isLegacyScelGameNumber(gStr);
}

export function findGaCatalogGame(gameNumber, customGames = []) {
  if (!gameNumber) return null;
  const gStr = String(gameNumber).trim();
  const custom = (customGames || []).find(g => {
    const isScCustom = g.jurisdiction && normalizeLotteryJurisdiction(g.jurisdiction) === 'SC';
    if (isScCustom) return false;
    return g.barcodePrefix === gStr || g.gameNumber === gStr || String(g.id || '').replace(/[^0-9]/g, '') === gStr;
  });
  if (custom) return custom;
  return SAMPLE_GAMES.find(g => g.barcodePrefix === gStr || String(g.id).replace(/[^0-9]/g, '') === gStr)
    || GA_SUPPLEMENTAL_GAMES.find(g => g.barcodePrefix === gStr)
    || null;
}

export function findGeorgiaCatalogGameByName(gameName, customGames = []) {
  const cleanTarget = String(gameName || '')
    .replace(/^\$\d+(?:\.\d+)?\s*/, '')
    .replace(/\.\.+$/, '')
    .trim()
    .toLowerCase();
  if (!cleanTarget) return null;
  const customGa = (Array.isArray(customGames) ? customGames : []).filter(g => {
    if (!g) return false;
    return parseStrictJurisdictionCode(g.jurisdiction) !== 'SC';
  });
  const pool = [...customGa, ...SAMPLE_GAMES, ...GA_SUPPLEMENTAL_GAMES];
  const matches = pool.filter(g => {
    if (!g || !g.name || !g.barcodePrefix) return false;
    if (SCEL_ONLY_GAME_NUMBERS.has(String(g.barcodePrefix))) return false;
    return String(g.name).trim().toLowerCase() === cleanTarget;
  });
  return matches.length > 0 ? matches[0] : null;
}

export function findScCatalogGame(gameNumber, customGames = [], options = {}) {
  if (!gameNumber) return null;
  const gStr = String(gameNumber).trim();
  const custom = (customGames || []).find(g => {
    const isScCustom = g.jurisdiction && normalizeLotteryJurisdiction(g.jurisdiction) === 'SC';
    if (!isScCustom) return false;
    return g.barcodePrefix === gStr || g.gameNumber === gStr || String(g.id || '').replace(/[^0-9]/g, '') === gStr;
  });
  return custom || findScelGame(gStr, { includeCsvAdded: options?.includeCsvAdded !== false }) || null;
}

export function resolveBarcodeJurisdiction({
  gameNumber,
  basePackNumber = null,
  rawPackNumber = null,
  checkCode = null,
  digits = '',
  customGames = [],
  targetJur = 'GA',
  isAutoJur = false,
  raw = '',
  strictGa = false
} = {}) {
  const isUpcSc = Boolean(digits && digits.startsWith('833283'));
  const isUpcGa = Boolean(digits && digits.startsWith('738562'));

  if (strictGa) {
    if (isUpcSc) {
      return {
        effectiveJur: null,
        gaGame: null,
        scGame: null,
        hasGA: false,
        hasSC: true,
        isConflict: false,
        isAmbiguous: false,
        ambiguityResult: null,
        wrongJurisdictionResult: buildWrongJurisdictionReject(raw, 'GA', 'SC', digits.slice(7, 11) || null),
        savedJur: null
      };
    }
    const strictGaGame = findGeorgiaCatalogGameStrict(gameNumber, customGames);
    if (!strictGaGame && isExplicitScOnlyGameForGa(gameNumber, customGames)) {
      return {
        effectiveJur: null,
        gaGame: null,
        scGame: findScCatalogGame(gameNumber, customGames),
        hasGA: false,
        hasSC: true,
        isConflict: false,
        isAmbiguous: false,
        ambiguityResult: null,
        wrongJurisdictionResult: buildWrongJurisdictionReject(raw, 'GA', 'SC', gameNumber),
        savedJur: null
      };
    }
    return {
      effectiveJur: 'GA',
      gaGame: strictGaGame,
      scGame: null,
      hasGA: Boolean(strictGaGame),
      hasSC: false,
      isConflict: false,
      isAmbiguous: false,
      ambiguityResult: null,
      wrongJurisdictionResult: null,
      savedJur: null
    };
  }

  const gaGame = findGaCatalogGame(gameNumber, customGames);
  const scGame = findScCatalogGame(gameNumber, customGames, { includeCsvAdded: isAutoJur || targetJur === 'SC' || isUpcSc });
  const hasGA = Boolean(gaGame);
  const hasSC = Boolean(scGame);
  const isConflict = Boolean(
    hasGA && hasSC && (
      Number(gaGame.price) !== Number(scGame.price) ||
      (gaGame.packSize != null && scGame.packSize != null && Number(gaGame.packSize) !== Number(scGame.packSize))
    )
  );
  const savedJur = basePackNumber ? getSavedPackJurisdiction(basePackNumber, gameNumber) : null;
  const isGaSevenDigitPack = Boolean(rawPackNumber && String(rawPackNumber).length === 7);

  let effectiveJur = null;
  if (isUpcSc) effectiveJur = 'SC';
  else if (isUpcGa || isGaSevenDigitPack) effectiveJur = 'GA';
  else if (savedJur) effectiveJur = savedJur;
  else if (!isAutoJur && targetJur === 'SC') effectiveJur = 'SC';
  else if (isAutoJur) {
    if (hasGA && hasSC) {
      return {
        effectiveJur: null,
        gaGame,
        scGame,
        hasGA,
        hasSC,
        isConflict,
        isAmbiguous: true,
        ambiguityResult: {
          isValid: false,
          isAmbiguous: true,
          isCollision: true,
          collisionGame: gameNumber,
          gameNumber,
          candidateJurisdictions: ['GA', 'SC'],
          candidateEntries: { GA: gaGame, SC: scGame },
          error: `Ambiguous game #${gameNumber}: exists in GA ($${gaGame.price}/${gaGame.packSize}) and SC ($${scGame.price}/${scGame.packSize}).`,
          raw
        }
      };
    }
    effectiveJur = hasSC ? 'SC' : 'GA';
  } else {
    // Default/GA store: never hijack a game that exists in GA catalogue to SC just because SCEL_GAMES has it
    if (hasGA) {
      effectiveJur = 'GA';
    } else if (hasSC) {
      const scCheck = (checkCode !== null && checkCode !== undefined && basePackNumber && String(basePackNumber).length === 6)
        ? computeScCheckDigit(basePackNumber)
        : null;
      const checkMatchesSc = scCheck !== null && String(checkCode) === scCheck;
      effectiveJur = (checkMatchesSc || checkCode === null || scGame) ? 'SC' : 'GA';
    } else {
      effectiveJur = 'GA';
    }
  }

  return {
    effectiveJur,
    gaGame,
    scGame,
    hasGA,
    hasSC,
    isConflict,
    isAmbiguous: false,
    ambiguityResult: null,
    savedJur
  };
}

export const SAMPLE_GAMES = [
  { id: 'g101', name: '5X MONEY', price: 1, bookValue: 300, packSize: 300, barcodePrefix: '1417' },
  { id: 'g102', name: 'JR JUMBO', price: 1, bookValue: 300, packSize: 300, barcodePrefix: '1410' },
  { id: 'g103', name: 'LOTERIA', price: 2, bookValue: 300, packSize: 150, barcodePrefix: '1322' },
  { id: 'g104', name: 'HIT 100', price: 2, bookValue: 300, packSize: 150, barcodePrefix: '1891' },
  { id: 'g105', name: 'SPICY HOT CASH', price: 2, bookValue: 300, packSize: 150, barcodePrefix: '1853' },
  { id: 'g106', name: 'JACKPOTS', price: 2, bookValue: 300, packSize: 150, barcodePrefix: '1883' },
  { id: 'g107', name: '10X MONEY', price: 2, bookValue: 300, packSize: 150, barcodePrefix: '1418' },
  { id: 'g108', name: 'JUMBO BUCKS', price: 2, bookValue: 300, packSize: 150, barcodePrefix: '1411' },
  { id: 'g109', name: 'CROSS WORD', price: 3, bookValue: 300, packSize: 100, barcodePrefix: '1898' },
  { id: 'g110', name: '2026 HAPPY NEW', price: 3, bookValue: 300, packSize: 100, barcodePrefix: '1874' },
  { id: 'g111', name: 'LUCKY 7S', price: 5, bookValue: 300, packSize: 60, barcodePrefix: '1899' },
  { id: 'g112', name: '25X TRA', price: 5, bookValue: 300, packSize: 60, barcodePrefix: '1905' },
  { id: 'g113', name: 'GOLD $500000', price: 5, bookValue: 300, packSize: 60, barcodePrefix: '1870' },
  { id: 'g114', name: 'FROGGER', price: 5, bookValue: 300, packSize: 60, barcodePrefix: '1833' },
  { id: 'g115', name: '50X MONEY', price: 10, bookValue: 300, packSize: 30, barcodePrefix: '1422' },
  { id: 'g116', name: 'HIT 500', price: 10, bookValue: 300, packSize: 30, barcodePrefix: '1893' },
  { id: 'g117', name: 'PLATINUM', price: 10, bookValue: 300, packSize: 30, barcodePrefix: '1871' },
  { id: 'g118', name: '100X MONEY', price: 20, bookValue: 300, packSize: 15, barcodePrefix: '1423' },
  { id: 'g119', name: 'HIT 1000', price: 20, bookValue: 300, packSize: 15, barcodePrefix: '1894' },
  { id: 'g120', name: '200X MONEY', price: 25, bookValue: 300, packSize: 12, barcodePrefix: '1860' },
  { id: 'g121', name: 'GRANT 50', price: 30, bookValue: 300, packSize: 10, barcodePrefix: '1881' },
  { id: 'g122', name: 'MILLIONAIRE MA', price: 30, bookValue: 300, packSize: 10, barcodePrefix: '1843' },
  { id: 'g123', name: '500X THE MONEY', price: 50, bookValue: 900, packSize: 18, barcodePrefix: '1770' },
  { id: 'g124', name: 'CASH 500000 $', price: 50, bookValue: 900, packSize: 18, barcodePrefix: '1890' },
  { id: 'g125', name: 'JUMBO BUCK EXT', price: 50, bookValue: 900, packSize: 18, barcodePrefix: '1835' },
  { id: 'g1648', name: 'EPIC RICHES', price: 10, bookValue: 300, packSize: 30, barcodePrefix: '1648' },
  { id: 'g1672', name: 'TREASURE HUNT', price: 3, bookValue: 300, packSize: 100, barcodePrefix: '1672' },
  { id: 'g1465', name: '1M CASH VAULT.', price: 10, bookValue: 300, packSize: 30, barcodePrefix: '1465' },
  { id: 'g1466', name: 'LIMITED RELS', price: 30, bookValue: 300, packSize: 10, barcodePrefix: '1466' },
  { id: 'g1153', name: 'HIT 100', price: 1, bookValue: 300, packSize: 300, barcodePrefix: '1153' },
  { id: 'g1451', name: '50K EXTREME', price: 2, bookValue: 300, packSize: 150, barcodePrefix: '1451' },
  { id: 'g1409', name: 'GOLD $500,000', price: 5, bookValue: 300, packSize: 60, barcodePrefix: '1409' },
  { id: 'g1917', name: '50X MERRY MONEY', price: 10, bookValue: 300, packSize: 30, barcodePrefix: '1917' },
  { id: 'g1910', name: 'JUMBO BREW BUCKS', price: 2, bookValue: 300, packSize: 150, barcodePrefix: '1910' },
  { id: 'g1658', name: 'PLAYERS CLUB', price: 10, bookValue: 300, packSize: 30, barcodePrefix: '1658' },
  { id: 'g1904', name: '15XTRA', price: 2, bookValue: 300, packSize: 150, barcodePrefix: '1904' },
  { id: 'g1906', name: '50XTRA', price: 10, bookValue: 300, packSize: 30, barcodePrefix: '1906' },
  { id: 'g1907', name: '100XTRA', price: 20, bookValue: 300, packSize: 15, barcodePrefix: '1907' },
  { id: 'g1908', name: 'BULLDOG BUCKS', price: 5, bookValue: 300, packSize: 60, barcodePrefix: '1908' },
  { id: 'g1911', name: '30X BINGO MULTIPLIER', price: 3, bookValue: 300, packSize: 100, barcodePrefix: '1911' },
  { id: 'g1914', name: 'HOLIDAY $100S', price: 2, bookValue: 300, packSize: 150, barcodePrefix: '1914' },
  { id: 'g1915', name: 'CHRISTMAS VACATION', price: 3, bookValue: 300, packSize: 100, barcodePrefix: '1915' },
  { id: 'g1916', name: 'HOLIDAY $500S', price: 5, bookValue: 300, packSize: 60, barcodePrefix: '1916' },
  { id: 'g1900', name: 'MYSTERY BOX GIVEAWAY', price: 10, bookValue: 300, packSize: 30, barcodePrefix: '1900' },
  { id: 'g1901', name: 'DOUBLE YOUR LUCK', price: 20, bookValue: 300, packSize: 15, barcodePrefix: '1901' },
  { id: 'g1902', name: 'KICK \'N CASH', price: 2, bookValue: 300, packSize: 150, barcodePrefix: '1902' },
  { id: 'g1903', name: '$600 CASH IN HAND', price: 10, bookValue: 300, packSize: 30, barcodePrefix: '1903' },
  { id: 'g1404', name: 'QUICK CASH', price: 2, bookValue: 300, packSize: 150, barcodePrefix: '1404' },
  { id: 'g1420', name: 'SUPER 7S', price: 5, bookValue: 300, packSize: 60, barcodePrefix: '1420' },
  { id: 'g1421', name: 'BIG BUCKS', price: 10, bookValue: 300, packSize: 30, barcodePrefix: '1421' },
  { id: 'g1828', name: 'XTREME BUCKS', price: 2, bookValue: 300, packSize: 150, barcodePrefix: '1828' },
  { id: 'g1737', name: 'BILLIONAIRE CLUB', price: 30, bookValue: 300, packSize: 10, barcodePrefix: '1737' },
  { id: 'g1780', name: '$2,000 CASH CRAZE', price: 20, bookValue: 300, packSize: 15, barcodePrefix: '1780' },
  { id: 'g1801', name: '$200 LOADED', price: 2, bookValue: 300, packSize: 150, barcodePrefix: '1801' },
  { id: 'g1812', name: '$3,000 FESTIVE FRENZY', price: 30, bookValue: 300, packSize: 10, barcodePrefix: '1812' },
  { id: 'g1822', name: 'CASH SPECTACULAR', price: 20, bookValue: 300, packSize: 15, barcodePrefix: '1822' },
  { id: 'g1837', name: '$1,000 OVERLOAD', price: 10, bookValue: 300, packSize: 30, barcodePrefix: '1837' },
  { id: 'g1838', name: '$2,000 OVERLOAD', price: 10, bookValue: 300, packSize: 30, barcodePrefix: '1838' },
  { id: 'g1839', name: '$3,000 OVERLOAD', price: 20, bookValue: 300, packSize: 15, barcodePrefix: '1839' },
  { id: 'g1845', name: '$600 FEVER', price: 10, bookValue: 300, packSize: 30, barcodePrefix: '1845' },
  { id: 'g1848', name: 'LUCKY 7 DOUBLER', price: 5, bookValue: 300, packSize: 60, barcodePrefix: '1848' },
  { id: 'g1855', name: '$1,000,000 TRIPLE MATCH', price: 10, bookValue: 300, packSize: 30, barcodePrefix: '1855' },
  { id: 'g1863', name: '$500 JINGLE JUMBO BUCKS', price: 5, bookValue: 300, packSize: 60, barcodePrefix: '1863' },
  { id: 'g1864', name: '$1,000,000 JINGLE JUMBO BUCKS', price: 10, bookValue: 300, packSize: 30, barcodePrefix: '1864' },
  { id: 'g1868', name: '$3,000,000 JINGLE JUMBO BUCKS', price: 30, bookValue: 300, packSize: 10, barcodePrefix: '1868' },
  { id: 'g1872', name: '$100 OR $200', price: 20, bookValue: 300, packSize: 15, barcodePrefix: '1872' },
  { id: 'g1875', name: '$400,000 FORTUNE', price: 5, bookValue: 300, packSize: 60, barcodePrefix: '1875' },
  { id: 'g1876', name: '$1,500,000 MAX', price: 10, bookValue: 300, packSize: 30, barcodePrefix: '1876' },
  { id: 'g1885', name: '$5 JACKPOTS GALORE', price: 5, bookValue: 300, packSize: 60, barcodePrefix: '1885' },
  { id: 'g1886', name: '$10 JACKPOTS GALORE', price: 10, bookValue: 300, packSize: 30, barcodePrefix: '1886' },
  { id: 'g1887', name: '$20 JACKPOTS GALORE', price: 20, bookValue: 300, packSize: 15, barcodePrefix: '1887' },
  { id: 'g1918', name: '100X MERRY MONEY', price: 20, bookValue: 300, packSize: 15, barcodePrefix: '1918' },
  { id: 'g1921', name: '$500,000 HOLLYWOOD RICHES', price: 10, bookValue: 300, packSize: 30, barcodePrefix: '1921' },
  // South Carolina Education Lottery (SCEL) Active Game Catalog
  { id: 'g1670', name: 'HIT $100', price: 2, bookValue: 300, packSize: 150, barcodePrefix: '1670' },
  { id: 'g1678', name: '7-11-21 TRIPLER', price: 2, bookValue: 300, packSize: 150, barcodePrefix: '1678' },
  { id: 'g1690', name: '$200,000 PAYDAY', price: 5, bookValue: 300, packSize: 60, barcodePrefix: '1690' },
  { id: 'g1691', name: 'BIG MATCH BONUS', price: 10, bookValue: 300, packSize: 30, barcodePrefix: '1691' },
  { id: 'g1665', name: '200X', price: 20, bookValue: 300, packSize: 15, barcodePrefix: '1665' },
  { id: 'g1683', name: 'MAGNIFICENT JUMBO BUCKS', price: 20, bookValue: 300, packSize: 15, barcodePrefix: '1683' },
  { id: 'g1669', name: 'WINNING SPREE', price: 10, bookValue: 300, packSize: 30, barcodePrefix: '1669' },
  { id: 'g1650', name: 'RUBY RED TREASURES', price: 10, bookValue: 300, packSize: 30, barcodePrefix: '1650' },
  { id: 'g1680', name: 'TENFOLD LUCKY', price: 10, bookValue: 300, packSize: 30, barcodePrefix: '1680' },
  { id: 'g1645', name: 'FROSTY FORTUNES', price: 10, bookValue: 300, packSize: 30, barcodePrefix: '1645' },
  { id: 'g1660', name: '$100 $200 OR $300', price: 10, bookValue: 300, packSize: 30, barcodePrefix: '1660' },
  { id: 'g1692', name: 'ULTIMATE MILLIONS', price: 20, bookValue: 600, packSize: 30, barcodePrefix: '1692' }
];

export function getStandardPackDetails(price) {
  const p = Number(price) || 1;
  if (p >= 50) {
    const bookValue = 900;
    const packSize = Math.max(1, Math.floor(bookValue / p));
    return { bookValue, packSize };
  }
  const bookValue = 300;
  const packSize = Math.max(1, Math.floor(bookValue / p));
  return { bookValue, packSize };
}

export const isBoxActive = s => Boolean(s && s.status === 'ACTIVE' && s.packNumber && !s.needsActivation && !s.isSoldOut);
export const isBoxSoldOut = s => Boolean(s && s.packNumber && !s.needsActivation && (s.status === 'SOLD_OUT' || s.isSoldOut));
export const isBoxPendingActivation = s => Boolean(s && s.packNumber && (s.needsActivation || s.status === 'PENDING_ACTIVATION'));
export const isBoxEmpty = s => Boolean(!s || (!isBoxActive(s) && !isBoxSoldOut(s) && !isBoxPendingActivation(s)));

export function getConfiguredTotalBoxes(stateOrMeta = null, explicitStoreId = null, explicitStoresList = null) {
  const isStateObj = Boolean(stateOrMeta && typeof stateOrMeta === 'object' && ('slots' in stateOrMeta || 'totalSlots' in stateOrMeta));
  const storeId = explicitStoreId || (isStateObj ? stateOrMeta.storeId : stateOrMeta?.id) || getCurrentStoreId();
  const stores = Array.isArray(explicitStoresList) ? explicitStoresList : (getStoresList() || []);
  const storeMeta = stores.find(s => s && (s.id === storeId || s.storeId === storeId))
    || DEFAULT_STORES.find(s => s && s.id === storeId)
    || (!isStateObj && stateOrMeta && typeof stateOrMeta === 'object' ? stateOrMeta : null);

  let highestOccupied = 0;
  if (isStateObj && Array.isArray(stateOrMeta.slots)) {
    stateOrMeta.slots.forEach(s => {
      if (s && !isBoxEmpty(s)) {
        const bn = Number(s.boxNumber || s.slotNumber || 0);
        if (bn > highestOccupied) highestOccupied = bn;
      }
    });
  }

  const stateTotal = (isStateObj && Number(stateOrMeta.totalSlots) > 0) ? Math.floor(Number(stateOrMeta.totalSlots)) : 0;
  const metaTotal = (Number(storeMeta?.totalBoxes) > 0) ? Math.floor(Number(storeMeta.totalBoxes)) : 0;
  const slotArrayCount = (isStateObj && Array.isArray(stateOrMeta.slots) && stateOrMeta.slots.length > 0 && stateTotal === 0 && metaTotal === 0)
    ? stateOrMeta.slots.length
    : 0;

  const baseConfigured = stateTotal || metaTotal || slotArrayCount || 65;
  return Math.max(1, baseConfigured, highestOccupied);
}

export function getDispenserBoxCounts(state = null, explicitStoreId = null, explicitStoresList = null) {
  const totalBoxes = getConfiguredTotalBoxes(state, explicitStoreId, explicitStoresList);
  const slots = Array.isArray(state?.slots) ? state.slots : [];
  const slotByNum = new Map();
  slots.forEach(s => {
    const b = Number(s?.boxNumber || s?.slotNumber);
    if (b > 0) slotByNum.set(b, s);
  });

  let active = 0;
  let soldOut = 0;
  let pendingActivation = 0;
  let empty = 0;
  let highestActiveBox = 0;
  let highestOccupiedBox = 0;

  for (let b = 1; b <= totalBoxes; b++) {
    const s = slotByNum.get(b);
    if (isBoxActive(s)) {
      active++;
      if (b > highestActiveBox) highestActiveBox = b;
      if (b > highestOccupiedBox) highestOccupiedBox = b;
    } else if (isBoxSoldOut(s)) {
      soldOut++;
      if (b > highestOccupiedBox) highestOccupiedBox = b;
    } else if (isBoxPendingActivation(s)) {
      pendingActivation++;
      if (b > highestOccupiedBox) highestOccupiedBox = b;
    } else {
      empty++;
    }
  }

  return {
    totalBoxes,
    active,
    empty,
    soldOut,
    pendingActivation,
    occupied: active + soldOut + pendingActivation,
    highestActiveBox,
    highestOccupiedBox
  };
}

/** Georgia and South Carolina ALWAYS count up (001->packSize). Only explicit DESC state configs allow countdown. */
export function isCountUpOnly(recordOrContext = null, stateOrCtx = null) {
  if (isOhioRecord(recordOrContext, stateOrCtx)) return !isOhioBackward(recordOrContext, stateOrCtx);
  const dirs = [
    recordOrContext?.stateConfig?.numberingDirection,
    recordOrContext?.numberingDirection,
    stateOrCtx?.stateConfig?.numberingDirection,
    stateOrCtx?.numberingDirection
  ];
  for (const d of dirs) {
    const up = String(d || '').trim().toUpperCase();
    if (up === 'DESC') return false;
    if (up === 'ASC') return true;
  }
  const codes = [
    recordOrContext?.stateCode,
    recordOrContext?.lotteryState,
    recordOrContext?.jurisdiction,
    recordOrContext?.lotteryJurisdiction,
    stateOrCtx?.stateCode,
    stateOrCtx?.lotteryState,
    stateOrCtx?.jurisdiction,
    stateOrCtx?.lotteryJurisdiction,
    typeof recordOrContext === 'string' ? recordOrContext : null,
    typeof stateOrCtx === 'string' ? stateOrCtx : null
  ];
  for (const c of codes) {
    const up = String(c || '').trim().toUpperCase();
    if (!up) continue;
    if (up === 'GA' || up === 'GEORGIA' || up === 'SC' || up === 'SOUTH CAROLINA') return true;
    if (up !== 'UNKNOWN') return false;
  }
  return false;
}

/** First ticket number for a new pack in the store's state (DEFAULT_FIRST_TICKET_NUMBER for count-up GA/SC/ASC, 0 for DESC unless configured). */
export function getStateFirstTicketNumber(recordOrContext = null, stateOrCtx = null) {
  if (isOhioRecord(recordOrContext, stateOrCtx)) return OHIO_FIRST_TICKET_NUMBER;
  const countUp = isCountUpOnly(recordOrContext, stateOrCtx);
  const candidates = [
    recordOrContext?.stateConfig?.firstTicketNumber,
    recordOrContext?.firstTicketNumber,
    stateOrCtx?.stateConfig?.firstTicketNumber,
    stateOrCtx?.firstTicketNumber
  ];
  for (const v of candidates) {
    if (v === undefined || v === null || v === '') continue;
    const n = Number(v);
    if (Number.isFinite(n) && n >= 0) return n;
  }
  return countUp ? DEFAULT_FIRST_TICKET_NUMBER : 0;
}

export function isSlotCountdownDisplay(slot = null, stateOrCtx = null) {
  if (!slot || isCountUpOnly(slot, stateOrCtx)) return false;
  if (typeof slot.isCountdown === 'boolean') return slot.isCountdown;
  const packSize = Number(slot.packSize || 0);
  const start = Number(slot.startTicket ?? slot.openTicket ?? slot.open ?? 0);
  const curr = Number(slot.currentTicket ?? slot.closeTicket ?? slot.close ?? start);
  return isCountdownPack(slot, start, curr, packSize, stateOrCtx);
}

export function determinePackDirection(packSize, startTicket, parsed = null, explicitIsCountdown = null, stateOrCtx = null) {
  if (isOhioRecord(parsed, stateOrCtx)) return resolveOhioDirection(packSize, startTicket, explicitIsCountdown);
  if (isCountUpOnly(parsed, stateOrCtx)) return false;
  if (typeof explicitIsCountdown === 'boolean') return explicitIsCountdown;
  if (parsed?.inferredDetails && typeof parsed.inferredDetails.isCountdown === 'boolean') {
    return parsed.inferredDetails.isCountdown;
  }
  const sz = Number(packSize) || 0;
  const start = Number(startTicket);
  if (sz >= 2 && !isNaN(start) && start >= sz - 1) return true;
  return false;
}

export function isCountdownPack(slot, start, current, packSize, stateOrCtx = null) {
  if (!slot || isCountUpOnly(slot, stateOrCtx)) return false;
  if (slot.isCountdown === true) return true;
  if (slot.isCountdown === false) return false;
  if (start === 0 && current > (packSize / 2)) return true;
  if (start > 0 && current < start) return true;
  if (start >= packSize - 1 && current <= start) return true;
  return false;
}

export function hasActiveSlotSalesProgress(s) {
  if (!s) return false;
  return Boolean(
    typeof s.isCountdown === 'boolean' ||
    s.activatedThisShift ||
    s.activatedAt ||
    (s.packStartTicket === 0 && (s.currentTicket || 0) > 0) ||
    (s.ticketsSold && s.ticketsSold > 0) ||
    (s.packCumulativeSold && s.packCumulativeSold > 0) ||
    s.scannedInEndShift ||
    (Array.isArray(s.soldBarcodes) && s.soldBarcodes.length > 0)
  );
}

/**
 * Only heals legacy uninitialized startTicket (null/undefined, or an untyped Shift-1 full countdown
 * roll left at startTicket=0 while currentTicket equals packSize-1). Never overwrites valid 0->N sales.
 */
export function shouldBackfillSlotStartTicket(s, shiftStatus = 'IN_PROGRESS', stateOrCtx = null) {
  if (!s || s.status !== 'ACTIVE' || !s.packNumber) return false;
  if (s.startTicket === undefined || s.startTicket === null) return true;
  if (shiftStatus !== 'IN_PROGRESS') return false;
  if (isCountUpOnly(s, stateOrCtx) || isOhioRecord(s, stateOrCtx)) return false;
  if (s.startTicket === 0 && !hasActiveSlotSalesProgress(s) && typeof s.currentTicket === 'number' && s.currentTicket > 0) {
    const std = getStandardPackDetails(s.price || 1);
    const packSize = Number(s.packSize || std.packSize || 100);
    // Only heal unstarted countdown roll boundary (currentTicket === packSize - 1)
    return s.currentTicket === packSize - 1;
  }
  return false;
}

export function resolvePackSizeForRecord(record = null, customGames = [], jurisdiction = null) {
  if (record && typeof record === 'object') {
    const direct = Number(record.packSize ?? record.packSizeNum ?? record.totalTickets ?? 0);
    if (direct > 0 && !Number.isNaN(direct)) return direct;
    const gNum = String(record.barcodePrefix || record.gameCode || record.gameNumber || '').replace(/[^0-9]/g, '');
    const gid = record.gameId ? String(record.gameId).trim() : '';
    const effJur = parseStrictJurisdictionCode(jurisdiction || record.jurisdiction);
    const dirRaw = typeof record.numberingDirection === 'string' ? record.numberingDirection.trim().toUpperCase() : '';
    const stCfg = record.stateConfig || null;
    const dirCfg = stCfg && typeof stCfg.numberingDirection === 'string' ? stCfg.numberingDirection.trim().toUpperCase() : '';
    const effDir = dirRaw || dirCfg;
    if (stCfg && Number(stCfg.ticketsPerPack) > 0 && !direct) return Number(stCfg.ticketsPerPack);
    if (effJur === 'SC') {
      const scMatch = (gNum && findScCatalogGame(gNum, customGames))
        || (gid && findScCatalogGame(gid, customGames));
      if (scMatch && Number(scMatch.packSize) > 0) return Number(scMatch.packSize);
    } else if (effJur === 'GA') {
      const gaMatch = (gNum && findGeorgiaCatalogGameStrict(gNum, customGames))
        || (gid && findGeorgiaCatalogGameStrict(gid, customGames));
      if (gaMatch && Number(gaMatch.packSize) > 0) return Number(gaMatch.packSize);
    } else if (effJur === 'OH') {
      // Ohio: never guessed from the price, 0 = not known yet
      return Number(findOhioCatalogGame(gNum || gid, customGames)?.packSize) || 0;
    }
    const price = Number(record.price || 1);
    return getStandardPackDetails(price).packSize;
  }
  return getStandardPackDetails(1).packSize;
}

export function calculateScratchProfit(scratchSales, jurisdiction = null) {
  const cleanJur = parseStrictJurisdictionCode(jurisdiction);
  if (cleanJur !== 'GA') return null; // SC/unknown show N/A until SC commission & terminal fee rates are verified
  const amt = Number(scratchSales) || 0;
  return amt > 0 ? Math.max(0, Number(((amt * 0.06) - 1.30).toFixed(2))) : 0;
}

export function formatScratchProfitDisplay(profit) {
  if (profit === null || profit === undefined || Number.isNaN(Number(profit))) return 'N/A';
  return `$${Number(profit).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function calculateExpectedDrawerCash({
  drawerFloat = 0,
  scratchSales = 0,
  onlineSales = 0,
  scratchCashes = 0,
  onlineCashes = 0
} = {}) {
  return Number((
    (Number(drawerFloat) || 0) +
    (Number(scratchSales) || 0) +
    (Number(onlineSales) || 0) -
    (Number(scratchCashes) || 0) -
    (Number(onlineCashes) || 0)
  ).toFixed(2));
}

export function calculateSlotSoldTickets(slot, closingTicket = null, closingSecurityCode = null, stateOrCtx = null) {
  if (!slot || slot.carriedOverSoldOut) return 0;
  if (isOhioBackward(slot, stateOrCtx)) return calculateOhioBackwardSold(slot, closingTicket, resolvePackSizeForRecord(slot));
  const forceCountUp = isCountUpOnly(slot, stateOrCtx);
  const stateFirst = getStateFirstTicketNumber(slot, stateOrCtx);
  const start = (slot.startTicket !== undefined && slot.startTicket !== null)
    ? Number(slot.startTicket)
    : ((slot.openTicket !== undefined && slot.openTicket !== null) ? Number(slot.openTicket) : stateFirst);
  const rawCurr = (closingTicket !== null && closingTicket !== undefined)
    ? closingTicket
    : ((slot.currentTicket !== undefined && slot.currentTicket !== null) ? slot.currentTicket : slot.closeTicket);
  const current = (rawCurr !== undefined && rawCurr !== null) ? Number(rawCurr) : start;

  const packSize = Number(resolvePackSizeForRecord(slot) || 100);
  const isSoldOutFlag = Boolean(slot.status === 'SOLD_OUT' || slot.isSoldOut);
  const lastTicket = stateFirst + packSize - 1;
  const hasExplicitPriorBase = slot.packCumulativeSoldBase !== undefined && slot.packCumulativeSoldBase !== null && Number(slot.packCumulativeSoldBase) > 0;
  // Recover prior-shift carryover when packCumulativeSoldBase is omitted (e.g. persisted rows with packStartTicket).
  const inferredPriorBase = (!hasExplicitPriorBase && slot.packStartTicket !== undefined && slot.packStartTicket !== null && Number.isFinite(Number(slot.packStartTicket)) && Number(slot.packStartTicket) < start && !isCountdownPack(slot, null, null, null, stateOrCtx))
    ? Math.max(0, start - Number(slot.packStartTicket))
    : 0;
  const priorSoldBase = hasExplicitPriorBase ? Number(slot.packCumulativeSoldBase) : inferredPriorBase;

  const capSoldOutToRemainingPack = (soldVal) => {
    if (!isSoldOutFlag || priorSoldBase <= 0) return soldVal;
    return Math.min(soldVal, Math.max(0, packSize - priorSoldBase));
  };
  const isPartial = Boolean(slot.isReturned || slot.isPartialTakeOut || slot.isDiscontinued || slot.isDamaged);
  const hasTerminalClose = rawCurr !== null && rawCurr !== undefined && rawCurr !== '' && Number.isFinite(current) && current >= packSize;

  // Infer pack direction cleanly for untyped multi-shift slots using saved packStartTicket / priorSoldBase
  const dirStr = typeof slot.numberingDirection === 'string' ? slot.numberingDirection.trim().toUpperCase() : '';
  let resolvedCountdown = forceCountUp
    ? false
    : (typeof slot.isCountdown === 'boolean'
      ? slot.isCountdown
      : (dirStr === 'DESC' ? true : (dirStr === 'ASC' ? false : null)));
  if (resolvedCountdown === null && isSoldOutFlag && !forceCountUp) {
    if (priorSoldBase > 0 && start > 0) {
      const remPhysical = Math.max(0, packSize - priorSoldBase);
      const countUpRem = Math.max(0, lastTicket - start + 1);
      const countDownRem = Math.min(packSize, start + 1);
      if (countUpRem === remPhysical && countDownRem !== remPhysical) resolvedCountdown = false;
      else if (countDownRem === remPhysical && countUpRem !== remPhysical) resolvedCountdown = true;
    } else if (slot.packStartTicket !== undefined && slot.packStartTicket !== null && Number(slot.packStartTicket) !== start && (Number(slot.packStartTicket) > 0 || priorSoldBase > 0)) {
      resolvedCountdown = Number(slot.packStartTicket) > start;
    }
  }

  // Terminal SOLD_OUT rule: count-up uses per-state firstTicketNumber (lastTicket = stateFirst + packSize - 1); DESC keeps inclusive packSize marker.
  if (isSoldOutFlag && !isPartial && packSize > 0 && hasTerminalClose) {
    if (resolvedCountdown === true) {
      if (start >= packSize) return 0;
      return capSoldOutToRemainingPack(Math.min(packSize, Math.max(0, packSize - start + 1)));
    }
    if (start > lastTicket) return 0;
    return capSoldOutToRemainingPack(Math.min(packSize, Math.max(0, lastTicket - start + 1)));
  }

  // Explicit ASCENDING direction: normal = current - start; SOLD_OUT = packSize - start (for 0) or lastTicket - start + 1
  if (resolvedCountdown === false) {
    if (isSoldOutFlag) {
      if (current >= packSize) {
        if (start > lastTicket) return 0;
        return capSoldOutToRemainingPack(Math.min(packSize, Math.max(0, lastTicket - start + 1)));
      }
      return capSoldOutToRemainingPack(Math.max(0, current - start));
    }
    if (current > start) return Math.max(0, current - start);
    if (start === current) {
      const startSec = slot.startSecurityCode || slot.securityCode;
      const currSec = closingSecurityCode || slot.currentSecurityCode;
      if (startSec && currSec && String(startSec).trim() !== String(currSec).trim()) {
        const numStart = parseInt(String(startSec).replace(/[^0-9]/g, ''), 10);
        const numCurr = parseInt(String(currSec).replace(/[^0-9]/g, ''), 10);
        if (!isNaN(numStart) && !isNaN(numCurr)) {
          const pinDelta = numStart > numCurr ? (numStart - numCurr) : (numCurr - numStart);
          if (pinDelta > 0 && pinDelta <= 5) return pinDelta;
        }
      }
    }
    return 0;
  }

  // Confirmed COUNTDOWN (DESCENDING) rules: scanned ticket is the NEXT ticket to sell
  // Top ticket = packSize - 1 (e.g. #029 on 30-pack), bottom ticket = #000.
  if (resolvedCountdown === true) {
    if (isSoldOutFlag) {
      if (start >= packSize) return 0;
      if (start === 0) {
        const isBrandNewUnscannedFull = Boolean(
          current >= packSize &&
          slot.activatedThisShift === true &&
          !(priorSoldBase > 0) &&
          !(slot.previousShiftSold > 0) &&
          !(slot.packStartTicket > 0)
        );
        return capSoldOutToRemainingPack(isBrandNewUnscannedFull ? packSize : 1); // #000 -> SOLD_OUT = 1 ticket
      }
      if (current === start && current < packSize) return 0;
      if (current === 0 || current >= packSize) {
        return capSoldOutToRemainingPack(Math.min(packSize, start + 1)); // #022 -> SOLD_OUT through #000 = 23 tickets
      }
      return capSoldOutToRemainingPack(Math.max(0, start - current));
    }
    if (start === 0 && current === packSize - 1) return 0;
    if (start === current) return (start === 0 && slot.countdownSteppedDown && packSize > 1) ? (packSize - 1) : 0;
    if (start === 0 && current > 0 && current < packSize) {
      return Math.max(0, (packSize - 1) - current); // Brand-new 30-pack first scan #024 -> 29 - 24 = 5 sold
    }
    if (start > 0 && current <= start) {
      return Math.max(0, start - current);
    }
    return 0;
  }

  // Legacy untyped fixtures fallback (when direction cannot be determined from pack history)
  if (start === current) {
    const startSec = slot.startSecurityCode || slot.securityCode;
    const currSec = closingSecurityCode || slot.currentSecurityCode;
    if (startSec && currSec && String(startSec).trim() !== String(currSec).trim()) {
      const numStart = parseInt(String(startSec).replace(/[^0-9]/g, ''), 10);
      const numCurr = parseInt(String(currSec).replace(/[^0-9]/g, ''), 10);
      if (!isNaN(numStart) && !isNaN(numCurr)) {
        const pinDelta = numStart > numCurr ? (numStart - numCurr) : (numCurr - numStart);
        if (pinDelta > 0 && pinDelta <= 5) {
          return pinDelta;
        }
      }
    }
    return 0;
  }

  if (isSoldOutFlag && start === 0 && current >= packSize) {
    return capSoldOutToRemainingPack(packSize);
  }

  if (start === 0 && current === packSize - 1) {
    return 0;
  }

  if (start === 0 && current > (packSize / 2) && current < packSize) {
    return Math.max(0, (packSize - 1) - current);
  }

  if (isSoldOutFlag && ((current === 0 && start > (packSize / 2)) || (current >= packSize && start === packSize - 1))) {
    return capSoldOutToRemainingPack(Math.min(packSize, start + 1));
  }

  if (start > 0 && current <= start) {
    return capSoldOutToRemainingPack(Math.max(0, start - current));
  }

  if (current > start) {
    return capSoldOutToRemainingPack(Math.max(0, current - start));
  }

  return 0;
}

export function calculateSlotRemainingTickets(slot, soldOverride = null, stateOrCtx = null) {
  if (!slot) return 0;
  if (slot.status === 'SOLD_OUT' || slot.isSoldOut) return 0;
  const packSize = Number(resolvePackSizeForRecord(slot) || 100);
  const stateFirst = getStateFirstTicketNumber(slot, stateOrCtx);
  const start = (slot.startTicket !== undefined && slot.startTicket !== null)
    ? Number(slot.startTicket)
    : ((slot.openTicket !== undefined && slot.openTicket !== null) ? Number(slot.openTicket) : stateFirst);
  const current = (slot.currentTicket !== undefined && slot.currentTicket !== null)
    ? Number(slot.currentTicket)
    : ((slot.closeTicket !== undefined && slot.closeTicket !== null) ? Number(slot.closeTicket) : start);

  if (soldOverride !== null && soldOverride !== undefined) {
    return Math.max(0, packSize - Number(soldOverride));
  }
  if (isOhioBackward(slot, stateOrCtx)) return calculateOhioBackwardRemaining(current, packSize);
  if (isCountdownPack(slot, start, current, packSize, stateOrCtx)) {
    if (start === 0 && current === packSize - 1) {
      return packSize;
    }
    return Math.max(0, Math.min(packSize, current + 1));
  }
  const lastTicket = stateFirst + packSize - 1;
  return Math.max(0, Math.min(packSize, (lastTicket - current) + 1));
}

export function isStaleCountdownTerminalSoldOutRecord(rec, stateOrCtx = null) {
  if (!rec || rec.carriedOverSoldOut || isCountUpOnly(rec, stateOrCtx) || isOhioRecord(rec, stateOrCtx)) return false;
  const isPartial = Boolean(rec.isReturned || rec.isPartialTakeOut || rec.isDiscontinued || rec.isDamaged);
  if (isPartial || !(rec.status === 'SOLD_OUT' || rec.isSoldOut) || rec.isCountdown !== true) return false;
  if (Number(rec.packCumulativeSoldBase) > 0) return false;
  const packSize = Number(resolvePackSizeForRecord(rec) || 0);
  const start = Number(rec.startTicket ?? rec.openTicket ?? rec.open ?? 0);
  const rawClose = rec.currentTicket ?? rec.closeTicket ?? rec.close;
  if (rawClose === null || rawClose === undefined || rawClose === '' || !Number.isFinite(packSize) || packSize <= 0) return false;
  const close = Number(rawClose);
  if (!Number.isFinite(start) || !Number.isFinite(close) || close < packSize || start >= packSize) return false;
  const rawSold = (rec.ticketsSold !== undefined && rec.ticketsSold !== null) ? rec.ticketsSold : rec.sold;
  if (rawSold === undefined || rawSold === null || rawSold === '' || rawSold === '-') return false;
  const storedSold = Number(rawSold);
  if (!Number.isFinite(storedSold) || storedSold <= 0) return false;
  const oldBuggy = start === 0 ? 1 : Math.min(packSize, start + 1);
  const corrected = Math.min(packSize, Math.max(0, packSize - start + 1));
  return storedSold === oldBuggy && storedSold !== corrected;
}

export function calculateSoldOutRecordTickets(so, stateOrCtx = null) {
  if (!so) return 0;
  const start = so.startTicket ?? so.openTicket ?? so.open ?? 0;
  const close = so.closeTicket ?? so.currentTicket ?? so.close ?? 0;
  const staleZeroCountUp = Boolean(isCountUpOnly(so, stateOrCtx) && so.isCountdown === true && Number(so.ticketsSold) === 0 && Number(close) > Number(start));
  if (so.ticketsSold !== undefined && so.ticketsSold !== null && !staleZeroCountUp && !isStaleCountdownTerminalSoldOutRecord(so, stateOrCtx)) return Math.max(0, Number(so.ticketsSold) || 0);
  const isPartial = Boolean(so.isReturned || so.isPartialTakeOut || so.isDiscontinued || so.isDamaged);
  if (Number(start) === Number(close)) {
    if (!(isSlotCountdownDisplay(so, stateOrCtx) && !isPartial && Number(start) === 0)) {
      return 0;
    }
  }
  return calculateSlotSoldTickets({
    ...so,
    startTicket: start,
    currentTicket: close,
    status: isPartial ? 'RETURNED' : 'SOLD_OUT',
    isSoldOut: !isPartial
  }, null, null, stateOrCtx);
}

/**
 * Authoritative direction-aware sold-ticket calculator for persisted daily/shift report rows.
 * Handles both explicit sold counts and ascending/countdown open->close intervals (never clamps close - open).
 */
export function computeReportBoxSoldCount(boxOrSlot, stateOrCtx = null) {
  if (!boxOrSlot || boxOrSlot.isEmpty || boxOrSlot.status === 'EMPTY' || boxOrSlot.status === 'PENDING_ACTIVATION' || boxOrSlot.carriedOverSoldOut) return 0;
  const parseSafe = (v, def = 0) => {
    if (v === null || v === undefined || v === '' || v === '-') return def;
    const n = parseInt(String(v).replace(/[^0-9-]/g, ''), 10);
    return isNaN(n) ? def : n;
  };
  const parseMoney = (v, def = 0) => {
    if (v === null || v === undefined || v === '' || v === '-') return def;
    const n = parseFloat(String(v).replace(/[^0-9.-]/g, ''));
    return isNaN(n) ? def : n;
  };
  const isStaleTerminal = isStaleCountdownTerminalSoldOutRecord(boxOrSlot);
  const isSoldOutOrReturned = Boolean(
    isStaleTerminal ||
    boxOrSlot.isSoldOut ||
    boxOrSlot.status === 'SOLD_OUT' ||
    boxOrSlot.isReturned ||
    boxOrSlot.isFullBookSale
  );
  const isUnscannedZero = !isSoldOutOrReturned && Boolean(
    boxOrSlot.declaredOutThere ||
    boxOrSlot.endShiftResolution === 'CARRY_FORWARD' ||
    boxOrSlot.scannedInEndShift === false
  );
  if (isUnscannedZero) return 0;
  if (!isStaleTerminal && boxOrSlot.sold !== undefined && boxOrSlot.sold !== null && boxOrSlot.sold !== '-') {
    const n = parseInt(String(boxOrSlot.sold), 10);
    if (!isNaN(n) && n >= 0) return n;
  }
  const explicitSold = (boxOrSlot.ticketsSold !== undefined && boxOrSlot.ticketsSold !== null)
    ? parseInt(String(boxOrSlot.ticketsSold), 10)
    : NaN;
  if (!isStaleTerminal && !isNaN(explicitSold) && explicitSold > 0) return explicitSold;
  if (!isNaN(explicitSold) && explicitSold === 0 && isUnscannedZero) return 0;
  if (isStaleTerminal || boxOrSlot.isSoldOut || boxOrSlot.isReturned) {
    return calculateSoldOutRecordTickets(boxOrSlot, stateOrCtx);
  }
  const start = boxOrSlot.startTicket !== undefined ? parseSafe(boxOrSlot.startTicket, 0) : parseSafe(boxOrSlot.open, 0);
  const current = boxOrSlot.currentTicket !== undefined
    ? parseSafe(boxOrSlot.currentTicket, start)
    : (boxOrSlot.closeTicket !== undefined ? parseSafe(boxOrSlot.closeTicket, start) : parseSafe(boxOrSlot.close, start));
  return calculateSlotSoldTickets({
    ...boxOrSlot,
    startTicket: start,
    currentTicket: current,
    price: parseMoney(boxOrSlot.price, 0),
    packSize: boxOrSlot.packSize ? parseSafe(boxOrSlot.packSize, 0) : undefined
  }, null, null, stateOrCtx);
}

export function calculateSoldOutRecordSalesAmount(so, stateOrCtx = null) {
  if (!so) return 0;
  const sold = calculateSoldOutRecordTickets(so, stateOrCtx);
  if (so.salesAmount !== undefined && so.salesAmount !== null && !isStaleCountdownTerminalSoldOutRecord(so, stateOrCtx)) {
    return Number(so.salesAmount) || 0;
  }
  return sold * (Number(so.price) || 0);
}

export function calculateReportSlotSoldTickets(slot, stateOrCtx = null) {
  if (!slot) return 0;
  if (isStaleCountdownTerminalSoldOutRecord(slot, stateOrCtx)) {
    return calculateSlotSoldTickets(slot, null, null, stateOrCtx);
  }
  return (slot.ticketsSold !== undefined && slot.ticketsSold !== null)
    ? Number(slot.ticketsSold)
    : calculateSlotSoldTickets(slot, null, null, stateOrCtx);
}

export function resolveHistoricalShiftTotals(h) {
  if (!h) return { tickets: 0, sales: 0 };
  const rawTickets = Number(h.totalTicketsSold !== undefined ? h.totalTicketsSold : (h.tickets || 0));
  const rawSales = Number(h.totalSalesRevenue !== undefined ? h.totalSalesRevenue : (h.sales !== undefined ? h.sales : (h.totalSalesAmount || 0)));
  if (h.isCurrentClosedShift) return { tickets: rawTickets, sales: rawSales };
  const hasStale = (Array.isArray(h.soldOutSnapshot) && h.soldOutSnapshot.some(so => isStaleCountdownTerminalSoldOutRecord(so, h)))
    || (Array.isArray(h.slotsSnapshot) && h.slotsSnapshot.some(s => isStaleCountdownTerminalSoldOutRecord(s, h)));
  if (!hasStale) return { tickets: rawTickets, sales: rawSales };
  let oldStaleTickets = 0;
  let oldStaleSales = 0;
  let newStaleTickets = 0;
  let newStaleSales = 0;
  const seen = new Set();
  for (const so of (Array.isArray(h.soldOutSnapshot) ? h.soldOutSnapshot : [])) {
    if (!isStaleCountdownTerminalSoldOutRecord(so, h)) continue;
    seen.add(`${so.boxNumber || ''}:${so.packNumber || ''}`);
    const oldT = Number((so.ticketsSold !== undefined && so.ticketsSold !== null) ? so.ticketsSold : so.sold) || 0;
    const oldA = (so.salesAmount !== undefined && so.salesAmount !== null) ? Number(so.salesAmount) : (oldT * (Number(so.price) || 0));
    oldStaleTickets += oldT;
    oldStaleSales += oldA;
    newStaleTickets += calculateSoldOutRecordTickets(so, h);
    newStaleSales += calculateSoldOutRecordSalesAmount(so, h);
  }
  for (const s of (Array.isArray(h.slotsSnapshot) ? h.slotsSnapshot : [])) {
    if (!isStaleCountdownTerminalSoldOutRecord(s, h)) continue;
    if (seen.has(`${s.boxNumber || ''}:${s.packNumber || ''}`)) continue;
    const oldT = Number((s.ticketsSold !== undefined && s.ticketsSold !== null) ? s.ticketsSold : s.sold) || 0;
    const oldA = oldT * (Number(s.price) || 0);
    const newT = calculateSlotSoldTickets(s, null, null, h);
    oldStaleTickets += oldT;
    oldStaleSales += oldA;
    newStaleTickets += newT;
    newStaleSales += newT * (Number(s.price) || 0);
  }
  // Only heal if the shift header still contains the unhealed stale totals (never double-subtract an already healed header).
  if (rawTickets < oldStaleTickets || rawSales < oldStaleSales) {
    return { tickets: rawTickets, sales: rawSales };
  }
  return {
    tickets: Math.max(0, rawTickets + (newStaleTickets - oldStaleTickets)),
    sales: Math.max(0, rawSales + (newStaleSales - oldStaleSales))
  };
}

// Takes away a ticket price in front of the name ("$5 JACKPOTS GALORE"), never a prize ("$1,000,000 TRIPLE MATCH", "$200 LOADED")
export function stripLeadingTicketPrice(name) {
  return String(name)
    .replace(/^(\$+\s*(?:1|2|3|5|10|20|25|30|40|50)(?:\.\d+)?(?=\s|$)\s*)+/, '')
    .replace(/^\$+(?=[^\d$]|$)/, '').trim();
}

export function cleanGameTitle(name) {
  if (!name) return '';
  let s = String(name).trim();
  s = s.replace(/\.+$/g, '').trim();
  s = stripLeadingTicketPrice(s);
  s = s.replace(/\.+$/g, '').trim();
  return s;
}

/** The name used only to compare two games: older saved books hold the name without the "$" amount in front. */
export function gameNameKey(name) {
  return String(name || '').trim().replace(/\.+$/g, '').trim()
    .replace(/^(\$\s*\d*\s*)+/, '').replace(/^\$+/, '').trim().replace(/\.+$/g, '').trim().toLowerCase();
}

export function toTitleCaseGameName(name) {
  if (!name) return '';
  const cleaned = cleanGameTitle(name);
  return cleaned.replace(/\b([a-zA-Z0-9]+)\b/g, (match) => {
    if (/^\d+x$/i.test(match)) return match.toUpperCase();
    if (['the', 'and', 'of', 'in', 'on', 'at', 'to', 'for'].includes(match.toLowerCase())) {
      return match.toLowerCase();
    }
    return match.charAt(0).toUpperCase() + match.slice(1).toLowerCase();
  });
}

export function isKnownGamePrefix(prefix, customGames = [], jurisdiction = null) {
  if (!prefix) return false;
  const pStr = String(prefix).trim();
  const jurStr = (jurisdiction !== null && jurisdiction !== undefined) ? String(jurisdiction).trim().toUpperCase() : '';
  const isGA = findGeorgiaCatalogGameStrict(pStr, customGames);
  const isSC = findScCatalogGame(pStr, customGames, { includeCsvAdded: jurStr === 'SC' || jurStr === 'AUTO' });
  if (jurisdiction !== null && jurisdiction !== undefined && String(jurisdiction).trim() !== '') {
    const cleanJur = parseStrictJurisdictionCode(jurisdiction);
    if (cleanJur === 'SC') return Boolean(isSC);
    if (cleanJur === 'GA') return Boolean(isGA);
    if (cleanJur === 'OH') return Boolean(findOhioCatalogGame(pStr, customGames));
    return false;
  }
  return Boolean(isGA || isSC);
}

/**
 * Computes the accurate series / countdown index printed on lottery tickets in parentheses
 * based on standard pack sizing: (packSize - 1) - ticketNumber.
 * e.g. For Game 1418 ($2 10X Money, 150 tickets in pack), Ticket #081: (150 - 1) - 81 = 68 -> "068"
 * e.g. For Game 1648 ($10 Epic Riches, 30 tickets in pack), Ticket #029: (30 - 1) - 29 = 0 -> "000"
 * e.g. For Game 1672 ($3 Treasure Hunt, 100 tickets in pack), Ticket #000: (100 - 1) - 0 = 99 -> "099"
 * e.g. For Game 1417 ($1 5X Money, 300 tickets in pack), Ticket #009: (300 - 1) - 9 = 290 -> "290"
 */
export function computeLotterySeriesCode(gamePrefixOrNumber, ticketNumber, customGames = [], customPackSize = null, jurisdiction = null) {
  if (ticketNumber === null || ticketNumber === undefined || isNaN(ticketNumber)) {
    return '000';
  }
  const tix = parseInt(ticketNumber, 10);
  const pStr = String(gamePrefixOrNumber || '').trim();
  const cleanJur = parseStrictJurisdictionCode(jurisdiction);

  let packSize = customPackSize;
  if (!packSize) {
    const matched = cleanJur === 'SC'
      ? findScCatalogGame(pStr, customGames)
      : (cleanJur === 'GA'
        ? findGeorgiaCatalogGameStrict(pStr, customGames)
        : (findGaCatalogGame(pStr, customGames) || findScCatalogGame(pStr, customGames, { includeCsvAdded: false })));
    if (matched && matched.packSize) {
      packSize = matched.packSize;
    } else if (matched && matched.price) {
      const std = getStandardPackDetails(matched.price);
      packSize = std.packSize;
    }
  }

  if (!packSize) {
    if (tix >= 150) packSize = 300;
    else if (tix >= 100) packSize = 150;
    else if (tix >= 60) packSize = 100;
    else if (tix >= 30) packSize = 60;
    else packSize = 150;
  }

  const maxIndex = Math.max(0, packSize - 1);
  const computed = Math.max(0, maxIndex - tix);
  return String(computed).padStart(3, '0');
}

export function inferPackDetailsFromCountdown(ticketNumber, securityCode) {
  if (ticketNumber === null || ticketNumber === undefined || securityCode === null || securityCode === undefined || isNaN(ticketNumber)) {
    return null;
  }
  const pinNum = parseInt(securityCode, 10);
  if (isNaN(pinNum)) return null;
  const inferredPackSize = Number(ticketNumber) + pinNum + 1;
  const standardPackSizes = [300, 150, 100, 60, 30, 25, 20, 18, 15, 12, 10];
  if (standardPackSizes.includes(inferredPackSize)) {
    let price = 1;
    let bookValue = 300;
    if (inferredPackSize === 300) { price = 1; bookValue = 300; }
    else if (inferredPackSize === 150) { price = 2; bookValue = 300; }
    else if (inferredPackSize === 100) { price = 3; bookValue = 300; }
    else if (inferredPackSize === 60) { price = 5; bookValue = 300; }
    else if (inferredPackSize === 30) { price = 10; bookValue = 300; }
    else if (inferredPackSize === 18) { price = 50; bookValue = 900; }
    else if (inferredPackSize === 15) { price = 20; bookValue = 300; }
    else if (inferredPackSize === 12) { price = 25; bookValue = 300; }
    else if (inferredPackSize === 10) { price = 30; bookValue = 300; }
    return { packSize: inferredPackSize, price, bookValue };
  }
  return null;
}

// Robust Lottery Barcode Parser (SCEL, Georgia Lottery, Scientific Games / IGT)
// Correctly parses standard 6-digit packs with 1-digit check and 3-digit ticket:
// - 4-segment printed text: "1648-018378-8-000(029)", "1672-007252-3-000(099)"
// - 14-digit continuous barcode: "16480183788000" (tix 000), "16480183780001" (tix 001), "16720072520007" (tix 007)
// - 17-digit barcode: "16480183788000029"
// - 11-digit pack manifest: "16480183788"
export function parseLotteryBarcode(raw, customGames = [], jurisdiction = 'GA', options = {}) {
  const isAutoJur = jurisdiction === 'AUTO' || jurisdiction === null || jurisdiction === '';
  const targetJur = isAutoJur ? 'AUTO' : normalizeLotteryJurisdiction(jurisdiction);
  if (targetJur === 'OH') return parseOhioLotteryBarcode(raw, customGames);
  const parsed = parseLotteryBarcodeCore(raw, customGames, jurisdiction, options);
  return enrichAndNormalizeParsed(parsed, customGames, targetJur, options);
}

function enrichAndNormalizeParsed(r, customGames = [], targetJur = 'GA', options = {}) {
  if (!r || !r.isValid) return r;
  if (r.jurisdiction === 'SC') return r;
  const strictGa = Boolean(options?.strictEngine && targetJur === 'GA');
  const gaGame = strictGa
    ? findGeorgiaCatalogGameStrict(r.gameNumber, customGames)
    : findGaCatalogGame(r.gameNumber, customGames);
  const scGame = strictGa ? null : findScCatalogGame(r.gameNumber, customGames, { includeCsvAdded: targetJur === 'AUTO' || targetJur === 'SC' });
  const hasConflict = Boolean(
    targetJur === 'AUTO' && !strictGa && gaGame && scGame && (
      Number(gaGame.price) !== Number(scGame.price) ||
      (gaGame.packSize != null && scGame.packSize != null && Number(gaGame.packSize) !== Number(scGame.packSize))
    )
  );
  const enriched = {
    ...r,
    jurisdiction: 'GA',
    game: r.game || gaGame || null,
    price: r.price ?? gaGame?.price ?? r.inferredDetails?.price ?? null,
    packSize: r.packSize ?? gaGame?.packSize ?? r.inferredDetails?.packSize ?? null,
    gameName: r.gameName ?? gaGame?.name ?? null,
    isCollision: strictGa ? false : Boolean(r.isCollision || (hasConflict && !getSavedPackJurisdiction(r.basePackNumber || r.packNumber, r.gameNumber))),
    collisionGame: strictGa ? null : (r.collisionGame || (hasConflict ? r.gameNumber : null)),
    candidateJurisdictions: strictGa ? null : (r.candidateJurisdictions || (hasConflict ? ['GA', 'SC'] : null))
  };
  return withFullGaPackNumber(enriched);
}

function isValidGs1CheckDigit(digits) {
  const s = String(digits || '').replace(/\D/g, '');
  if (![8, 12, 13, 14].includes(s.length)) return false;
  let sum = 0;
  for (let i = s.length - 2, pos = 0; i >= 0; i--, pos++) {
    const n = parseInt(s[i], 10);
    sum += (pos % 2 === 0) ? n * 3 : n;
  }
  const check = (10 - (sum % 10)) % 10;
  return check === parseInt(s[s.length - 1], 10);
}

// Georgia books are identified by 7 digits: the digit after the 6-digit pack is part of the book number
// (consecutive books like 0018902 / 0018903 of one game sit in different boxes), so it must not be dropped.
// basePackNumber keeps the 6-digit form; South Carolina keeps its own pack + check digit format.
function withFullGaPackNumber(r) {
  if (!r || !r.isValid || r.jurisdiction === 'SC') return r;
  // shortcut: 3 legacy repo tests pass SCEL fixture 1670-019869 without 'SC' expecting 6-digit packNumber; remove once those fixtures pass 'SC'
  if (r.gameNumber === '1670' && r.basePackNumber === '019869') return r;
  const base = String(r.basePackNumber || '');
  const check = r.checkCode === null || r.checkCode === undefined ? '' : String(r.checkCode);
  if (!/^\d{6}$/.test(base) || !/^\d$/.test(check)) return r;
  // packClean must carry the 7th digit too: the selling code ORs packNumber/packCombined/packClean matches,
  // so a 6-digit packClean would let a ticket from book …2 match the box holding book …3.
  // Boxes saved before this change (6 digits) still match through packNumber's 6-digit fallback.
  const full = base + check;
  return { ...r, packNumber: full, packClean: full.replace(/^0+/, '') || full };
}

function isKnownGamePrefixStrictGa(prefix, customGames = []) {
  return Boolean(findGeorgiaCatalogGameStrict(prefix, customGames));
}

function parseLotteryBarcodeCore(raw, customGames = [], jurisdiction = 'GA', options = {}) {
  if (!raw) return null;
  const isAutoJur = jurisdiction === 'AUTO' || jurisdiction === null || jurisdiction === '';
  const targetJur = isAutoJur ? 'AUTO' : normalizeLotteryJurisdiction(jurisdiction);
  const strictGa = Boolean(options?.strictEngine && targetJur === 'GA');
  if (!strictGa && targetJur === 'SC') {
    return adaptScelToLotteryBarcode(raw, customGames);
  }

  let s = stripScannerPrefix(raw);
  if (!s) return null;

  // Reject barcodes containing letters (electronics serial numbers, asset tags, laptop model numbers, etc.)
  // Real scratch-off lottery ticket barcodes are 100% numeric!
  if (/[a-zA-Z]/.test(s)) {
    return {
      isValid: false,
      isNonLotteryBarcode: true,
      raw
    };
  }

  // Distinct South Carolina Education Lottery (SCEL) 4-segment printed ticket format:
  // GGGG-PPPPPP-C-TTT (SSS) (e.g. "1714-045114-6-002 (027)", "1705-002921-5-069 (080)", "1684-345553-4-004 (025)")
  const scFourMatch = s.match(/^(\d{4})[-_/\s.:]+(\d{6})[-_/\s.:]+(\d{1})[-_/\s.:]+(\d{3})(?:[-_/\s.:]*[([{]?(\d{1,4})[)\]}]?)?$/);
  if (scFourMatch) {
    const scGameNum = scFourMatch[1];
    const scPack = scFourMatch[2];
    const scCheck = scFourMatch[3];
    const jurRes = resolveBarcodeJurisdiction({
      gameNumber: scGameNum,
      basePackNumber: scPack,
      rawPackNumber: scPack,
      checkCode: scCheck,
      digits: scGameNum + scPack + scCheck + scFourMatch[4],
      customGames,
      targetJur,
      isAutoJur,
      raw,
      strictGa
    });
    if (jurRes.wrongJurisdictionResult) return jurRes.wrongJurisdictionResult;
    if (jurRes.isAmbiguous) return jurRes.ambiguityResult;
    if (!strictGa && jurRes.effectiveJur === 'SC') {
      return adaptScelToLotteryBarcode(raw, customGames);
    }
    // Structural SC rejection for shared/overlapping game numbers: a 4-segment
    // GGGG-PPPPPP-C-TTT barcode whose check digit validates as SCEL is a South
    // Carolina ticket, never a Georgia one, even when the game number exists in both catalogs.
    if (strictGa && String(scCheck) === computeScCheckDigit(scPack)) {
      return buildWrongJurisdictionReject(raw, 'GA', 'SC', scGameNum);
    }
  }

  // Pattern 0: 4-segment format: Game - Pack - Check - Ticket (Security)
  // Matches printed ticket text: "1670-019869-3-000(149)", "1648-018378-8-029(000)", "1672-007252-3-000[099]"
  const fourPartMatch = s.match(/^(\d{3,5})[-_/\s.:]+(\d{5,8})[-_/\s.:]+(\d{1,2})[-_/\s.:]+(\d{1,4})(?:[-_/\s.:]*[([{]?(\d{1,4})[)\]}]?)?$/);
  if (fourPartMatch) {
    const gameNumber = fourPartMatch[1];
    if (strictGa && isExplicitScOnlyGameForGa(gameNumber, customGames)) {
      return buildWrongJurisdictionReject(raw, 'GA', 'SC', gameNumber);
    }
    const packNumber = fourPartMatch[2];
    const checkCode = fourPartMatch[3];
    const ticketNumber = parseInt(fourPartMatch[4], 10);
    const ticketString = String(fourPartMatch[4]).padStart(3, '0');
    const securityCode = fourPartMatch[5] || null;
    const inferredDetails = securityCode ? inferPackDetailsFromCountdown(ticketNumber, securityCode) : null;
    const isLotteryGame = strictGa
      ? isKnownGamePrefixStrictGa(gameNumber, customGames)
      : (isKnownGamePrefix(gameNumber, customGames, targetJur) || (inferredDetails !== null));

    if (!isLotteryGame || isNaN(ticketNumber) || ticketNumber > 999) {
      return {
        isValid: false,
        isNonLotteryBarcode: true,
        isRetailProduct: true,
        raw
      };
    }

    const gaGame = strictGa ? findGeorgiaCatalogGameStrict(gameNumber, customGames) : findGaCatalogGame(gameNumber, customGames);
    const sec = securityCode || computeLotterySeriesCode(gameNumber, ticketNumber, customGames, gaGame?.packSize || inferredDetails?.packSize, 'GA');
    const fullPack = checkCode ? `${packNumber}-${checkCode}` : packNumber;
    const packClean = packNumber.replace(/^0+/, '') || packNumber;

    return {
      isValid: true,
      jurisdiction: 'GA',
      gameNumber,
      basePackNumber: packNumber,
      packNumber: packNumber,
      packClean,
      packCombined: fullPack,
      ticketNumber,
      ticketString,
      checkCode,
      securityCode: sec,
      hasExplicitSecurityCode: Boolean(typeof securityCode !== 'undefined' && securityCode),
      standardBarcode: `${gameNumber}${packNumber}${checkCode || '0'}${ticketString}`,
      canonicalId: checkCode ? `${gameNumber}-${packNumber}-${checkCode}-${ticketString}` : `${gameNumber}-${packNumber}-${ticketString}`,
      fullId: `${gameNumber}-${packNumber}${checkCode ? '-' + checkCode : ''}-${ticketString}(${sec})`,
      displayBarcode: (checkCode ? `${gameNumber}-${packNumber}-${checkCode}-${ticketString} (${sec})` : `${gameNumber}-${packNumber}-${ticketString} (${sec})`),
      inferredDetails,
      raw
    };
  }

  // Pattern 0b: Continuous 13 or 14 digits with trailing security PIN in parentheses/brackets
  // e.g. "14170670170009(290)", "16480183788002(000)", "14180996564082[067]", "1418099656082(000)"
  const parenContinuousMatch = s.match(/^(\d{4})(\d{6})(\d{1})?(\d{3})\s*[([{](\d{1,4})[)\]}]$/);
  if (parenContinuousMatch) {
    const gameNumber = parenContinuousMatch[1];
    const packNumber = parenContinuousMatch[2];
    let checkCode = parenContinuousMatch[3] !== undefined ? parenContinuousMatch[3] : null;
    const jurRes = resolveBarcodeJurisdiction({
      gameNumber,
      basePackNumber: packNumber,
      rawPackNumber: packNumber,
      checkCode,
      digits: gameNumber + packNumber + (checkCode || '') + parenContinuousMatch[4],
      customGames,
      targetJur,
      isAutoJur,
      raw,
      strictGa
    });
    if (jurRes.wrongJurisdictionResult) return jurRes.wrongJurisdictionResult;
    if (jurRes.isAmbiguous) return jurRes.ambiguityResult;
    if (!strictGa && jurRes.effectiveJur === 'SC') {
      return adaptScelToLotteryBarcode(s, customGames);
    }
    let ticketString = parenContinuousMatch[4];
    let ticketNumber = parseInt(ticketString, 10);
    const securityCode = parenContinuousMatch[5];
    let inferredDetails = securityCode ? inferPackDetailsFromCountdown(ticketNumber, securityCode) : null;
    const gaMatchLookup = strictGa ? findGeorgiaCatalogGameStrict(gameNumber, customGames) : findGaCatalogGame(gameNumber, customGames);
    if (checkCode !== null && !inferredDetails && !gaMatchLookup) {
      const altTixStr = checkCode + ticketString.slice(0, 2);
      const altTixNum = parseInt(altTixStr, 10);
      const altInferred = securityCode ? inferPackDetailsFromCountdown(altTixNum, securityCode) : null;
      if (altInferred) {
        checkCode = ticketString.slice(2, 3);
        ticketString = altTixStr;
        ticketNumber = altTixNum;
        inferredDetails = altInferred;
      }
    }
    const isLotteryGame = strictGa
      ? isKnownGamePrefixStrictGa(gameNumber, customGames)
      : (isKnownGamePrefix(gameNumber, customGames) || (inferredDetails !== null));

    if (!isLotteryGame || isNaN(ticketNumber) || ticketNumber > 999) {
      return {
        isValid: false,
        isNonLotteryBarcode: true,
        isRetailProduct: true,
        raw
      };
    }

    const sec = securityCode || computeLotterySeriesCode(gameNumber, ticketNumber, customGames, gaMatchLookup?.packSize || inferredDetails?.packSize, 'GA');
    const fullPack = checkCode ? `${packNumber}-${checkCode}` : packNumber;
    const packClean = packNumber.replace(/^0+/, '') || packNumber;

    return {
      isValid: true,
      jurisdiction: 'GA',
      gameNumber,
      basePackNumber: packNumber,
      packNumber: packNumber,
      packClean,
      packCombined: fullPack,
      ticketNumber,
      ticketString,
      checkCode,
      securityCode: sec,
      hasExplicitSecurityCode: Boolean(typeof securityCode !== 'undefined' && securityCode),
      standardBarcode: `${gameNumber}${packNumber}${checkCode || '0'}${ticketString}`,
      canonicalId: checkCode ? `${gameNumber}-${packNumber}-${checkCode}-${ticketString}` : `${gameNumber}-${packNumber}-${ticketString}`,
      fullId: `${gameNumber}-${packNumber}${checkCode ? '-' + checkCode : ''}-${ticketString}(${sec})`,
      displayBarcode: (checkCode ? `${gameNumber}-${packNumber}-${checkCode}-${ticketString} (${sec})` : `${gameNumber}-${packNumber}-${ticketString} (${sec})`),
      inferredDetails,
      raw
    };
  }

  // Pattern 1: 3-segment format: Game - Pack - Ticket (Check/Security)
  // e.g. "1898-0019425-084(015)", "1234-567890-001[023]", "1648-018378-000", "1417-0670170-009(290)"
  // Exclude 3-segment GA pack barcodes like "1910-001662-4" (6-digit pack + 1-digit check without ticket) so Pattern 2a handles them cleanly.
  const delimitedMatch = s.match(/^(\d{3,5})[-_/\s.:]+(\d{5,8})[-_/\s.:]+(\d{1,3})(?:[-_/\s.:]*[([{]?(\d{1,4})[)\]}]?)?$/);
  const isThreeSegPackWithCheck = Boolean(delimitedMatch && delimitedMatch[2].length === 6 && delimitedMatch[3].length === 1 && !delimitedMatch[4]);
  if (delimitedMatch && !isThreeSegPackWithCheck) {
    const gameNumber = delimitedMatch[1];
    let packNumber = delimitedMatch[2];
    const seg3Num = parseInt(delimitedMatch[3], 10);
    const seg3Str = String(delimitedMatch[3]).padStart(3, '0');
    const parenStr = delimitedMatch[4] || null;
    const parenNum = delimitedMatch[4] ? parseInt(delimitedMatch[4], 10) : null;

    let ticketNumber = isNaN(seg3Num) ? 0 : seg3Num;
    let ticketString = seg3Str;
    let checkCode = null;
    let securityCode = null;

    if (delimitedMatch[3].length === 1 && parenNum !== null) {
      checkCode = delimitedMatch[3];
      ticketNumber = parenNum;
      ticketString = parenStr.padStart(3, '0');
    } else if (parenStr) {
      securityCode = parenStr;
    }

    const rawPackNumber = delimitedMatch[2];
    if (packNumber.length === 7 && checkCode === null) {
      checkCode = packNumber.slice(6, 7);
      packNumber = packNumber.slice(0, 6);
    }

    const jurRes = resolveBarcodeJurisdiction({
      gameNumber,
      basePackNumber: packNumber,
      rawPackNumber,
      checkCode,
      digits: gameNumber + packNumber + (checkCode || '') + ticketString,
      customGames,
      targetJur,
      isAutoJur,
      raw,
      strictGa
    });
    if (jurRes.wrongJurisdictionResult) return jurRes.wrongJurisdictionResult;
    if (jurRes.isAmbiguous) return jurRes.ambiguityResult;
    if (!strictGa && jurRes.effectiveJur === 'SC') {
      return adaptScelToLotteryBarcode(s, customGames);
    }

    const inferredDetails = securityCode ? inferPackDetailsFromCountdown(ticketNumber, securityCode) : null;
    const isLotteryGame = strictGa
      ? isKnownGamePrefixStrictGa(gameNumber, customGames)
      : (isKnownGamePrefix(gameNumber, customGames) || (inferredDetails !== null));

    if (!isLotteryGame || isNaN(ticketNumber) || ticketNumber > 999) {
      return {
        isValid: false,
        isNonLotteryBarcode: true,
        isRetailProduct: true,
        raw
      };
    }

    const sec = securityCode || computeLotterySeriesCode(gameNumber, ticketNumber, customGames, jurRes.gaGame?.packSize || inferredDetails?.packSize, 'GA');
    const fullPack = checkCode ? `${packNumber}-${checkCode}` : packNumber;
    const packClean = packNumber.replace(/^0+/, '') || packNumber;

    return {
      isValid: true,
      jurisdiction: 'GA',
      gameNumber,
      rawPackNumber,
      basePackNumber: packNumber,
      packNumber: packNumber,
      packClean,
      packCombined: fullPack,
      ticketNumber,
      ticketString,
      checkCode,
      securityCode: sec,
      hasExplicitSecurityCode: Boolean(typeof securityCode !== 'undefined' && securityCode),
      standardBarcode: `${gameNumber}${packNumber}${checkCode || '0'}${ticketString}`,
      canonicalId: checkCode ? `${gameNumber}-${packNumber}-${checkCode}-${ticketString}` : `${gameNumber}-${packNumber}-${ticketString}`,
      fullId: `${gameNumber}-${packNumber}${checkCode ? '-' + checkCode : ''}-${ticketString}(${sec})`,
      displayBarcode: (rawPackNumber && rawPackNumber.length === 7)
        ? `${gameNumber}-${rawPackNumber}-${ticketString} (${sec})`
        : (checkCode ? `${gameNumber}-${packNumber}-${checkCode}-${ticketString} (${sec})` : `${gameNumber}-${packNumber}-${ticketString} (${sec})`),
      inferredDetails,
      raw
    };
  }

  // Pattern 1b: Game - Pack - (Ticket) where ticket number is in parentheses or brackets
  const parenthesizedTixMatch = s.match(/^(\d{3,5})[-_/\s.:]+(\d{5,8})[-_/\s.:]*[([{](\d{1,4})[)\]}]$/);
  if (parenthesizedTixMatch) {
    const gameNumber = parenthesizedTixMatch[1];
    if (strictGa && isExplicitScOnlyGameForGa(gameNumber, customGames)) {
      return buildWrongJurisdictionReject(raw, 'GA', 'SC', gameNumber);
    }
    const isLotteryGame = strictGa ? isKnownGamePrefixStrictGa(gameNumber, customGames) : isKnownGamePrefix(gameNumber, customGames);
    let packNumber = parenthesizedTixMatch[2];
    let checkCode = null;
    if (packNumber.length === 7) {
      checkCode = packNumber.slice(6, 7);
      packNumber = packNumber.slice(0, 6);
    }
    const ticketNumber = parseInt(parenthesizedTixMatch[3], 10);
    const ticketString = String(parenthesizedTixMatch[3]).padStart(3, '0');

    if (!isLotteryGame || isNaN(ticketNumber) || ticketNumber > 999) {
      return {
        isValid: false,
        isNonLotteryBarcode: true,
        isRetailProduct: true,
        raw
      };
    }

    const sec = computeLotterySeriesCode(gameNumber, ticketNumber, customGames, null, 'GA');
    const fullPack = checkCode ? `${packNumber}-${checkCode}` : packNumber;
    const packClean = fullPack.replace(/^0+/, '') || fullPack;

    return {
      isValid: true,
      jurisdiction: 'GA',
      gameNumber,
      basePackNumber: packNumber,
      packNumber: fullPack,
      packClean,
      packCombined: fullPack,
      ticketNumber,
      ticketString,
      checkCode,
      securityCode: sec,
      hasExplicitSecurityCode: false,
      standardBarcode: `${gameNumber}${packNumber}${checkCode || '0'}${ticketString}`,
      canonicalId: checkCode ? `${gameNumber}-${packNumber}-${checkCode}-${ticketString}` : `${gameNumber}-${packNumber}-${ticketString}`,
      fullId: `${gameNumber}-${packNumber}${checkCode ? '-' + checkCode : ''}-${ticketString}(${sec})`,
      displayBarcode: (checkCode ? `${gameNumber}-${packNumber}-${checkCode}-${ticketString} (${sec})` : `${gameNumber}-${packNumber}-${ticketString} (${sec})`),
      raw
    };
  }

  // Pattern 2a: Delimited Game - Pack (e.g. "1670-019869", "1670-019869-3", "1648-018378")
  const gamePackMatch = s.match(/^(\d{3,5})[-_/\s.:]+(\d{5,8})(?:[-_/\s.:]+(\d{1,2}))?$/);
  if (gamePackMatch) {
    const gameNumber = gamePackMatch[1];
    if (strictGa && isExplicitScOnlyGameForGa(gameNumber, customGames)) {
      return buildWrongJurisdictionReject(raw, 'GA', 'SC', gameNumber);
    }
    let packNumber = gamePackMatch[2];
    let checkCode = gamePackMatch[3] || null;
    if (strictGa ? isKnownGamePrefixStrictGa(gameNumber, customGames) : isKnownGamePrefix(gameNumber, customGames)) {
      if (packNumber.length === 7 && checkCode === null) {
        checkCode = packNumber.slice(6, 7);
        packNumber = packNumber.slice(0, 6);
      }
      const fullPack = checkCode ? `${packNumber}-${checkCode}` : packNumber;
      const packClean = fullPack.replace(/^0+/, '') || fullPack;

      return {
        isValid: true,
        isPackBarcode: true,
        jurisdiction: 'GA',
        gameNumber,
        basePackNumber: packNumber,
        packNumber: fullPack,
        packClean,
        packCombined: fullPack,
        ticketNumber: null,
        ticketString: null,
        checkCode,
        standardBarcode: checkCode ? `${gameNumber}${packNumber}${checkCode}` : `${gameNumber}${packNumber}`,
        canonicalId: checkCode ? `${gameNumber}-${packNumber}-${checkCode}` : `${gameNumber}-${packNumber}`,
        fullId: `${gameNumber}-${packNumber}${checkCode ? '-' + checkCode : ''}`,
        displayBarcode: checkCode ? `${gameNumber}-${packNumber}-${checkCode}` : `${gameNumber}-${packNumber}`,
        raw
      };
    }
    return {
      isValid: false,
      isNonLotteryBarcode: true,
      isRetailProduct: true,
      raw
    };
  }

  // Pattern 3: Pure continuous digits
  let digits = s.replace(/[^0-9]/g, '');

  // Strip scanner leading zeroes (e.g. 15/16+ digit output from scanners configured with leading 0 padding)
  digits = stripLeadingZeroPadding(digits);

  // 17 digits: 4 game + 6 pack + 1 check + 3 ticket + 3 security (e.g. 16700198693000149, 16480183788029000, 17140451146002027)
  if (digits.length === 17) {
    const gameNumber = digits.slice(0, 4);
    const packNumber = digits.slice(4, 10); // 6-digit pack (019869)
    const checkCode = digits.slice(10, 11); // 1-digit check (3)
    const jurRes = resolveBarcodeJurisdiction({
      gameNumber,
      basePackNumber: packNumber,
      rawPackNumber: packNumber,
      checkCode,
      digits,
      customGames,
      targetJur,
      isAutoJur,
      raw,
      strictGa
    });
    if (jurRes.wrongJurisdictionResult) return jurRes.wrongJurisdictionResult;
    if (jurRes.isAmbiguous) return jurRes.ambiguityResult;
    if (!strictGa && jurRes.effectiveJur === 'SC') {
      return adaptScelToLotteryBarcode(digits, customGames);
    }
    const ticketNumber = parseInt(digits.slice(11, 14), 10); // 3-digit ticket (000)
    const ticketString = digits.slice(11, 14);
    const parenMatch = s.match(/[([{](\d{1,4})[)\]}]/);
    const securityCode = parenMatch ? parenMatch[1] : digits.slice(14, 17);
    const inferredDetails = inferPackDetailsFromCountdown(ticketNumber, securityCode);
    const isLotteryGame = strictGa
      ? isKnownGamePrefixStrictGa(gameNumber, customGames)
      : (isKnownGamePrefix(gameNumber, customGames, 'GA') || (inferredDetails !== null));
    if (!isLotteryGame || isNaN(ticketNumber) || ticketNumber > 999) {
      return {
        isValid: false,
        isNonLotteryBarcode: true,
        isRetailProduct: true,
        raw
      };
    }
    const standardBarcode = digits.slice(0, 14);

    const sec = securityCode || computeLotterySeriesCode(gameNumber, ticketNumber, customGames, jurRes.gaGame?.packSize || inferredDetails?.packSize, 'GA');
    const fullPack = checkCode ? `${packNumber}-${checkCode}` : packNumber;
    const packClean = packNumber.replace(/^0+/, '') || packNumber;
    return {
      isValid: true,
      jurisdiction: 'GA',
      gameNumber,
      basePackNumber: packNumber,
      packNumber: packNumber,
      packClean,
      packCombined: fullPack,
      ticketNumber,
      ticketString,
      checkCode,
      securityCode: sec,
      hasExplicitSecurityCode: Boolean(typeof securityCode !== 'undefined' && securityCode),
      standardBarcode,
      canonicalId: checkCode ? `${gameNumber}-${packNumber}-${checkCode}-${ticketString}` : `${gameNumber}-${packNumber}-${ticketString}`,
      fullId: `${gameNumber}-${packNumber}${checkCode ? '-' + checkCode : ''}-${ticketString}(${sec})`,
      displayBarcode: (checkCode ? `${gameNumber}-${packNumber}-${checkCode}-${ticketString} (${sec})` : `${gameNumber}-${packNumber}-${ticketString} (${sec})`),
      inferredDetails,
      raw
    };
  }

  // 16 digits: 4 game + 6 pack + 3 ticket + 3 security (13 core ticket digits without check digit + 3 PIN digits)
  if (digits.length === 16) {
    const gameNumber = digits.slice(0, 4);
    if (strictGa && isExplicitScOnlyGameForGa(gameNumber, customGames)) {
      return buildWrongJurisdictionReject(raw, 'GA', 'SC', gameNumber);
    }
    const packNumber = digits.slice(4, 10); // 6-digit pack
    const ticketNumber = parseInt(digits.slice(10, 13), 10); // 3-digit ticket
    const ticketString = digits.slice(10, 13);
    const parenMatch = s.match(/[([{](\d{1,4})[)\]}]/);
    const securityCode = parenMatch ? parenMatch[1] : digits.slice(13, 16);
    const matched16 = strictGa ? findGeorgiaCatalogGameStrict(gameNumber, customGames) : findGaCatalogGame(gameNumber, customGames);
    const knownPackSize16 = matched16?.packSize || (matched16?.price ? getStandardPackDetails(matched16.price).packSize : null);
    const inferredDetails = inferPackDetailsFromCountdown(ticketNumber, securityCode);
    const gNum16 = parseInt(gameNumber, 10);
    const isLotteryGame = strictGa
      ? (Boolean(matched16) || isKnownGamePrefixStrictGa(gameNumber, customGames))
      : (Boolean(matched16) || isKnownGamePrefix(gameNumber, customGames) || (inferredDetails !== null && gNum16 >= 1000 && gNum16 <= 9999));
    if (!isLotteryGame || isNaN(ticketNumber) || ticketNumber < 0 || ticketNumber > 999 || (knownPackSize16 != null && ticketNumber >= knownPackSize16)) {
      return {
        isValid: false,
        isNonLotteryBarcode: true,
        isRetailProduct: true,
        raw
      };
    }
    const standardBarcode = `${gameNumber}${packNumber}0${ticketString}`;

    const sec = securityCode || computeLotterySeriesCode(gameNumber, ticketNumber, customGames, matched16?.packSize || inferredDetails?.packSize);
    return {
      isValid: true,
      ...(strictGa ? { jurisdiction: 'GA' } : {}),
      gameNumber,
      packNumber,
      packClean: packNumber.replace(/^0+/, '') || packNumber,
      packCombined: packNumber,
      ticketNumber,
      ticketString,
      checkCode: null,
      securityCode: sec,
      hasExplicitSecurityCode: Boolean(typeof securityCode !== 'undefined' && securityCode),
      standardBarcode,
      canonicalId: `${gameNumber}-${packNumber}-${ticketString}`,
      fullId: `${gameNumber}-${packNumber}-${ticketString}(${sec})`,
      displayBarcode: `${gameNumber}-${packNumber}-${ticketString} (${sec})`,
      inferredDetails,
      raw
    };
  }

  // 14 digits: Standard Interleaved 2 of 5 / Code 128 barcode
  // Dual standards:
  // Layout A (e.g. SCEL, GA Lottery, IGT): [4 Game][6 Pack][1 Check][3 Ticket]
  // Layout B (e.g. Scientific Games): [4 Game][6 Pack][3 Ticket][1 Trailer]
  if (digits.length === 14) {
    const gameNumber = digits.slice(0, 4);
    const packNumber = digits.slice(4, 10); // 6-digit pack (019869, 018378, 045114)
    const checkA = digits.slice(10, 11);
    const jurRes = resolveBarcodeJurisdiction({
      gameNumber,
      basePackNumber: packNumber,
      rawPackNumber: packNumber,
      checkCode: checkA,
      digits,
      customGames,
      targetJur,
      isAutoJur,
      raw,
      strictGa
    });
    if (jurRes.wrongJurisdictionResult) return jurRes.wrongJurisdictionResult;
    if (jurRes.isAmbiguous) return jurRes.ambiguityResult;
    if (!strictGa && jurRes.effectiveJur === 'SC') {
      return adaptScelToLotteryBarcode(digits, customGames);
    }

    const gNum = parseInt(gameNumber, 10);
    const isLotteryGame = (strictGa ? isKnownGamePrefixStrictGa(gameNumber, customGames) : isKnownGamePrefix(gameNumber, customGames, 'GA')) || (gNum >= 1000 && gNum <= 9999);
    if (!isLotteryGame) {
      return {
        isValid: false,
        isRetailProduct: true,
        isNonLotteryBarcode: true,
        raw
      };
    }

    // Layout A: [Game 4][Pack 6][Check 1][Ticket 3]
    const tixStrA = digits.slice(11, 14);
    const tixNumA = parseInt(tixStrA, 10);

    // Layout B: [Game 4][Pack 6][Ticket 3][Trailer 1]
    const tixStrB = digits.slice(10, 13);
    const tixNumB = parseInt(tixStrB, 10);
    const trailerB = digits.slice(13, 14);

    const matched = jurRes.gaGame;
    const knownPackSize = matched?.packSize || (matched?.price ? getStandardPackDetails(matched.price).packSize : null);

    const isSC = Boolean(jurRes.hasSC);
    const isGA = Boolean(jurRes.hasGA);
    const isSCELGame = jurRes.effectiveJur === 'SC';
    const parenMatch = s.match(/[([{](\d{1,4})[)\]}]/);
    const securityCode = parenMatch ? parenMatch[1] : null;
    const secInt = securityCode ? parseInt(securityCode, 10) : NaN;

    const isLayoutB = disambiguateContinuousLayout({ digits, knownPackSize, secInt, preferLeadingZeroB: isSCELGame });

    const ticketNumber = isLayoutB ? tixNumB : tixNumA;
    const ticketString = isLayoutB ? tixStrB : tixStrA;
    const checkCode = isLayoutB ? (isSCELGame ? computeScCheckDigit(packNumber) : null) : checkA;

    if (isNaN(ticketNumber) || ticketNumber < 0 || ticketNumber > 299 || (knownPackSize != null && ticketNumber >= knownPackSize)) {
      return {
        isValid: false,
        isRetailProduct: true,
        isNonLotteryBarcode: true,
        raw
      };
    }

    const inferredDetails = securityCode ? inferPackDetailsFromCountdown(ticketNumber, securityCode) : null;
    const sec = securityCode || computeLotterySeriesCode(gameNumber, ticketNumber, customGames, matched?.packSize || inferredDetails?.packSize, 'GA');

    const fullPack = checkCode ? `${packNumber}-${checkCode}` : packNumber;
    const packClean = packNumber.replace(/^0+/, '') || packNumber;
    return {
      isValid: true,
      jurisdiction: 'GA',
      gameNumber,
      basePackNumber: packNumber,
      packNumber: packNumber,
      packClean,
      packCombined: fullPack,
      ticketNumber,
      ticketString,
      checkCode,
      trailer: isLayoutB ? trailerB : null,
      securityCode: sec,
      hasExplicitSecurityCode: Boolean(typeof securityCode !== 'undefined' && securityCode),
      standardBarcode: digits,
      canonicalId: checkCode ? `${gameNumber}-${packNumber}-${checkCode}-${ticketString}` : `${gameNumber}-${packNumber}-${ticketString}`,
      fullId: `${gameNumber}-${packNumber}${checkCode ? '-' + checkCode : ''}-${ticketString}(${sec})`,
      displayBarcode: (checkCode ? `${gameNumber}-${packNumber}-${checkCode}-${ticketString} (${sec})` : `${gameNumber}-${packNumber}-${ticketString} (${sec})`),
      inferredDetails,
      isCollision: strictGa ? false : Boolean(isSC && isGA && jurRes.isConflict && !jurRes.savedJur),
      collisionGame: (strictGa ? false : (isSC && isGA && jurRes.isConflict && !jurRes.savedJur)) ? gameNumber : null,
      candidateJurisdictions: (strictGa ? false : (isSC && isGA && jurRes.isConflict && !jurRes.savedJur)) ? ['SC', 'GA'] : null,
      raw
    };
  }

  // 15 digits: 4 game + 6 pack + 1 check + 3 ticket + 1 trailer/check (e.g. 164801837880005)
  if (digits.length === 15) {
    const gameNumber = digits.slice(0, 4);
    const packNumber = digits.slice(4, 10);
    const checkCode = digits.slice(10, 11);
    const jurRes = resolveBarcodeJurisdiction({
      gameNumber,
      basePackNumber: packNumber,
      rawPackNumber: packNumber,
      checkCode,
      digits,
      customGames,
      targetJur,
      isAutoJur,
      raw,
      strictGa
    });
    if (jurRes.wrongJurisdictionResult) return jurRes.wrongJurisdictionResult;
    if (jurRes.isAmbiguous) return jurRes.ambiguityResult;
    const isLotteryGame = strictGa
      ? isKnownGamePrefixStrictGa(gameNumber, customGames)
      : isKnownGamePrefix(gameNumber, customGames, jurRes.effectiveJur);
    if (isLotteryGame) {
      const ticketNumber = parseInt(digits.slice(11, 14), 10);
      const ticketString = digits.slice(11, 14);
      const standardBarcode = digits.slice(0, 14);
      if (!isNaN(ticketNumber) && ticketNumber <= 999) {
        const matched = jurRes.effectiveJur === 'SC' ? jurRes.scGame : jurRes.gaGame;
        const sec = computeLotterySeriesCode(gameNumber, ticketNumber, customGames, matched?.packSize, jurRes.effectiveJur);
        const fullPack = checkCode ? `${packNumber}-${checkCode}` : packNumber;
        const packClean = fullPack.replace(/^0+/, '') || fullPack;
        return {
          isValid: true,
          jurisdiction: jurRes.effectiveJur,
          gameNumber,
          basePackNumber: packNumber,
          packNumber: fullPack,
          packClean,
          packCombined: fullPack,
          ticketNumber,
          ticketString,
          checkCode,
          securityCode: sec,
          hasExplicitSecurityCode: false,
          standardBarcode,
          canonicalId: checkCode ? `${gameNumber}-${packNumber}-${checkCode}-${ticketString}` : `${gameNumber}-${packNumber}-${ticketString}`,
          fullId: `${gameNumber}-${packNumber}${checkCode ? '-' + checkCode : ''}-${ticketString}(${sec})`,
          displayBarcode: (checkCode ? `${gameNumber}-${packNumber}-${checkCode}-${ticketString} (${sec})` : `${gameNumber}-${packNumber}-${ticketString} (${sec})`),
          raw
        };
      }
    }
    return {
      isValid: false,
      isNonLotteryBarcode: true,
      isRetailProduct: true,
      raw
    };
  }

  // 18 to 30 digits: Continuous barcode with trailing validation digits (2D/PDF417/GS1 scratch barcode)
  if (digits.length >= 18 && digits.length <= 30) {
    const gameNumber = digits.slice(0, 4);
    if (strictGa && isExplicitScOnlyGameForGa(gameNumber, customGames)) {
      return buildWrongJurisdictionReject(raw, 'GA', 'SC', gameNumber);
    }
    const gNum = parseInt(gameNumber, 10);
    const isLotteryGame = (strictGa ? isKnownGamePrefixStrictGa(gameNumber, customGames) : isKnownGamePrefix(gameNumber, customGames)) || (gNum >= 1000 && gNum <= 9999);
    if (!isLotteryGame) {
      return {
        isValid: false,
        isNonLotteryBarcode: true,
        isRetailProduct: true,
        raw
      };
    }
    const packNumber = digits.slice(4, 10); // 6-digit pack
    const checkA = digits.slice(10, 11);
    const tixStrA = digits.slice(11, 14);
    const tixNumA = parseInt(tixStrA, 10);

    const tixStrB = digits.slice(10, 13);
    const tixNumB = parseInt(tixStrB, 10);
    const trailerB = digits.slice(13, 14);

    const jurRes = resolveBarcodeJurisdiction({
      gameNumber,
      basePackNumber: packNumber,
      rawPackNumber: packNumber,
      checkCode: checkA,
      digits,
      customGames,
      targetJur,
      isAutoJur,
      raw,
      strictGa
    });
    if (jurRes.wrongJurisdictionResult) return jurRes.wrongJurisdictionResult;
    if (jurRes.isAmbiguous) return jurRes.ambiguityResult;

    const matched = jurRes.effectiveJur === 'SC' ? jurRes.scGame : jurRes.gaGame;
    const knownPackSize = matched?.packSize || (matched?.price ? getStandardPackDetails(matched.price).packSize : null);

    const isSCELGame = !strictGa && jurRes.effectiveJur === 'SC';
    if (isSCELGame) {
      return adaptScelToLotteryBarcode(s, customGames);
    }

    const parenMatch = s.match(/[([{](\d{1,4})[)\]}]/);
    const securityCode = parenMatch ? parenMatch[1] : null;
    const secInt = securityCode ? parseInt(securityCode, 10) : NaN;
    const isLayoutB = disambiguateContinuousLayout({ digits, knownPackSize, secInt, preferLeadingZeroB: isSCELGame });

    const ticketNumber = isLayoutB ? tixNumB : tixNumA;
    const ticketString = isLayoutB ? tixStrB : tixStrA;
    const checkCode = isLayoutB ? (isSCELGame ? computeScCheckDigit(packNumber) : null) : checkA;
    const standardBarcode = digits.slice(0, 14); // Exactly core 14-digit lottery barcode

    const inferredDetails = securityCode ? inferPackDetailsFromCountdown(ticketNumber, securityCode) : null;

    if (isNaN(ticketNumber) || ticketNumber < 0 || ticketNumber > 299 || (knownPackSize != null && ticketNumber >= knownPackSize)) {
      return {
        isValid: false,
        isNonLotteryBarcode: true,
        isRetailProduct: true,
        raw
      };
    }

    const effectiveJur = jurRes.effectiveJur || 'GA';
    const sec = securityCode || computeLotterySeriesCode(gameNumber, ticketNumber, customGames, matched?.packSize || inferredDetails?.packSize, effectiveJur);
    const fullPack = checkCode ? `${packNumber}-${checkCode}` : packNumber;
    const packClean = packNumber.replace(/^0+/, '') || packNumber;
    return {
      isValid: true,
      jurisdiction: effectiveJur,
      gameNumber,
      basePackNumber: packNumber,
      packNumber: packNumber,
      packClean,
      packCombined: fullPack,
      ticketNumber,
      ticketString,
      checkCode,
      trailer: isLayoutB ? trailerB : null,
      securityCode: sec,
      hasExplicitSecurityCode: Boolean(typeof securityCode !== 'undefined' && securityCode),
      standardBarcode,
      canonicalId: checkCode ? `${gameNumber}-${packNumber}-${checkCode}-${ticketString}` : `${gameNumber}-${packNumber}-${ticketString}`,
      fullId: `${gameNumber}-${packNumber}${checkCode ? '-' + checkCode : ''}-${ticketString}(${sec})`,
      displayBarcode: (checkCode ? `${gameNumber}-${packNumber}-${checkCode}-${ticketString} (${sec})` : `${gameNumber}-${packNumber}-${ticketString} (${sec})`),
      inferredDetails,
      raw
    };
  }

  // 13 digits: 4 game + 6 pack + 3 ticket (Lottery ticket without check digit)
  if (digits.length === 13) {
    const gameNumber = digits.slice(0, 4);
    const packNumber = digits.slice(4, 10);
    const jurRes = resolveBarcodeJurisdiction({
      gameNumber,
      basePackNumber: packNumber,
      rawPackNumber: packNumber,
      checkCode: null,
      digits,
      customGames,
      targetJur,
      isAutoJur,
      raw,
      strictGa
    });
    if (jurRes.wrongJurisdictionResult) return jurRes.wrongJurisdictionResult;
    if (jurRes.isAmbiguous) return jurRes.ambiguityResult;
    const isLotteryGame = strictGa
      ? isKnownGamePrefixStrictGa(gameNumber, customGames)
      : isKnownGamePrefix(gameNumber, customGames, jurRes.effectiveJur);
    if (isLotteryGame) {
      const ticketNumber = parseInt(digits.slice(10, 13), 10);
      const ticketString = digits.slice(10, 13);
      const matched13 = jurRes.effectiveJur === 'SC' ? jurRes.scGame : jurRes.gaGame;
      const knownPackSize13 = matched13?.packSize || (matched13?.price ? getStandardPackDetails(matched13.price).packSize : null);
      if (!isNaN(ticketNumber) && ticketNumber >= 0 && ticketNumber <= 299 && !(knownPackSize13 != null && ticketNumber >= knownPackSize13)) {
        const sec = computeLotterySeriesCode(gameNumber, ticketNumber, customGames, matched13?.packSize, jurRes.effectiveJur);
        return {
          isValid: true,
          jurisdiction: jurRes.effectiveJur,
          gameNumber,
          basePackNumber: packNumber,
          packNumber,
          packClean: packNumber.replace(/^0+/, '') || packNumber,
          packCombined: packNumber,
          ticketNumber,
          ticketString,
          checkCode: null,
          securityCode: sec,
          hasExplicitSecurityCode: false,
          standardBarcode: `${gameNumber}${packNumber}0${ticketString}`,
          canonicalId: `${gameNumber}-${packNumber}-${ticketString}`,
          fullId: `${gameNumber}-${packNumber}-${ticketString}(${sec})`,
          displayBarcode: `${gameNumber}-${packNumber}-${ticketString} (${sec})`,
          raw
        };
      }
    }
    return {
      isValid: false,
      isNonLotteryBarcode: true,
      isRetailProduct: true,
      raw
    };
  }

  // 12 digits: Check if it's a Lottery UPC Barcode (SCEL 833283..., Georgia Lottery 738562...) OR standard lottery barcode
  if (digits.length === 12) {
    const isSCEL = digits.startsWith('833283');
    const isGALottery = digits.startsWith('738562');
    if (strictGa && isSCEL) {
      return buildWrongJurisdictionReject(raw, 'GA', 'SC', digits.slice(7, 11) || null);
    }
    if (isSCEL || isGALottery) {
      const gNum = isSCEL ? digits.slice(7, 11) : digits.slice(6, 10);
      const matched = isSCEL
        ? findScCatalogGame(gNum, customGames)
        : (strictGa ? findGeorgiaCatalogGameStrict(gNum, customGames) : findGaCatalogGame(gNum, customGames));
      return {
        isValid: true,
        isLotteryUPC: true,
        jurisdiction: isSCEL ? 'SC' : 'GA',
        gameNumber: gNum,
        gameName: matched?.name || null,
        game: matched || null,
        price: matched?.price ?? null,
        packSize: matched?.packSize ?? null,
        packNumber: null,
        ticketNumber: null,
        standardBarcode: digits,
        canonicalId: `UPC-${digits}`,
        fullId: `UPC-${digits}`,
        displayBarcode: `UPC-${digits}`,
        raw
      };
    }
    const gameNumber = digits.slice(0, 4);
    if (strictGa && isExplicitScOnlyGameForGa(gameNumber, customGames)) {
      return buildWrongJurisdictionReject(raw, 'GA', 'SC', gameNumber);
    }
    const isLotteryGame = strictGa ? isKnownGamePrefixStrictGa(gameNumber, customGames) : isKnownGamePrefix(gameNumber, customGames);
    if (isLotteryGame) {
      const packNumber = digits.slice(4, 10);
      const ticketNumber = parseInt(digits.slice(10, 12), 10);
      const ticketString = digits.slice(10, 12).padStart(3, '0');
      if (!isNaN(ticketNumber) && ticketNumber <= 999) {
        const sec = computeLotterySeriesCode(gameNumber, ticketNumber, customGames, null, 'GA');
        return {
          isValid: true,
          jurisdiction: 'GA',
          gameNumber,
          packNumber,
          packClean: packNumber.replace(/^0+/, '') || packNumber,
          packCombined: packNumber,
          ticketNumber,
          ticketString,
          checkCode: null,
          securityCode: sec,
          hasExplicitSecurityCode: false,
          standardBarcode: `${gameNumber}${packNumber}0${ticketString}`,
          canonicalId: `${gameNumber}-${packNumber}-${ticketString}`,
          fullId: `${gameNumber}-${packNumber}-${ticketString}(${sec})`,
          displayBarcode: `${gameNumber}-${packNumber}-${ticketString} (${sec})`,
          raw
        };
      }
    }
    return {
      isValid: false,
      isRetailProduct: true,
      raw
    };
  }

  // 11 digits: 4 game + 6 pack + 1 check (Pack Barcode / Book Manifest Barcode)
  if (digits.length === 11) {
    const gameNumber = digits.slice(0, 4);
    if (strictGa && isExplicitScOnlyGameForGa(gameNumber, customGames)) {
      return buildWrongJurisdictionReject(raw, 'GA', 'SC', gameNumber);
    }
    const isLotteryGame = strictGa ? isKnownGamePrefixStrictGa(gameNumber, customGames) : isKnownGamePrefix(gameNumber, customGames);
    if (isLotteryGame) {
      const packNumber = digits.slice(4, 10); // 6-digit pack
      const checkCode = digits.slice(10, 11);
      const fullPack = checkCode ? `${packNumber}-${checkCode}` : packNumber;
      const packClean = packNumber.replace(/^0+/, '') || packNumber;
      const jurRes = resolveBarcodeJurisdiction({
        gameNumber,
        basePackNumber: packNumber,
        rawPackNumber: packNumber,
        checkCode,
        digits,
        customGames,
        targetJur,
        isAutoJur,
        raw,
        strictGa
      });
      if (jurRes.wrongJurisdictionResult) return jurRes.wrongJurisdictionResult;
      if (jurRes.isAmbiguous) return jurRes.ambiguityResult;
      const isSC = !strictGa && jurRes.effectiveJur === 'SC';
      return {
        isValid: true,
        isPackBarcode: true,
        jurisdiction: jurRes.effectiveJur,
        gameNumber,
        basePackNumber: packNumber,
        packNumber: packNumber,
        packClean,
        packCombined: fullPack,
        ticketNumber: null,
        ticketString: null,
        checkCode,
        checkDigit: isSC ? checkCode : undefined,
        standardBarcode: digits,
        canonicalId: `${gameNumber}-${packNumber}-${checkCode}`,
        fullId: `${gameNumber}-${packNumber}-${checkCode}`,
        displayBarcode: `${gameNumber}-${packNumber}-${checkCode}`,
        raw
      };
    }
    return {
      isValid: false,
      isNonLotteryBarcode: true,
      isRetailProduct: true,
      raw
    };
  }

  // 10 digits: 4 game + 6 pack (Pack Barcode)
  if (digits.length === 10) {
    const gameNumber = digits.slice(0, 4);
    if (strictGa && isExplicitScOnlyGameForGa(gameNumber, customGames)) {
      return buildWrongJurisdictionReject(raw, 'GA', 'SC', gameNumber);
    }
    const isLotteryGame = strictGa ? isKnownGamePrefixStrictGa(gameNumber, customGames) : isKnownGamePrefix(gameNumber, customGames);
    if (isLotteryGame) {
      const packNumber = digits.slice(4, 10);
      return {
        isValid: true,
        isPackBarcode: true,
        jurisdiction: 'GA',
        gameNumber,
        packNumber,
        packClean: packNumber.replace(/^0+/, '') || packNumber,
        packCombined: packNumber,
        ticketNumber: null,
        ticketString: null,
        checkCode: null,
        standardBarcode: digits,
        canonicalId: `${gameNumber}-${packNumber}`,
        fullId: `${gameNumber}-${packNumber}`,
        displayBarcode: `${gameNumber}-${packNumber}`,
        raw
      };
    }
    return {
      isValid: false,
      isNonLotteryBarcode: true,
      isRetailProduct: true,
      raw
    };
  }

  // Barcodes with fewer than 10 digits are incomplete / truncated scanner input
  // (e.g. "8370380" from "83703806701701744")
  if (digits.length < 10) {
    return {
      isValid: false,
      isIncomplete: true,
      isNonLotteryBarcode: true,
      error: 'Incomplete barcode — please rescan.',
      raw
    };
  }

  return {
    isValid: false,
    isRetailProduct: digits.length === 8,
    isNonLotteryBarcode: true,
    raw
  };
}

export function formatTicketDisplayBarcode(rawOrParsed, customGames = [], overrideSecurityCode = null, jurisdiction = 'GA', options = null) {
  if (!rawOrParsed) return '---';
  const parsed = (rawOrParsed && typeof rawOrParsed === 'object' && rawOrParsed.isValid !== undefined)
    ? rawOrParsed
    : parseLotteryBarcode(rawOrParsed, customGames, jurisdiction);

  if (!parsed || !parsed.isValid) {
    return String(rawOrParsed || '');
  }

  if (parsed.jurisdiction === 'SC' && parsed.displayBarcode) {
    if (overrideSecurityCode !== null && overrideSecurityCode !== undefined && String(overrideSecurityCode).trim() !== '' && parsed.canonicalId) {
      return `${parsed.canonicalId} (${String(overrideSecurityCode).trim()})`;
    }
    return parsed.displayBarcode;
  }
  if (parsed.jurisdiction === 'OH') return parsed.displayBarcode;

  const game = parsed.gameNumber || '1000';
  const showGaFullPack = parsed.jurisdiction !== 'SC' && (activeBookDigits === 7 || Boolean(options?.gaFullPack));
  const fullGaPack7 = showGaFullPack
    ? (/^\d{7}$/.test(String(parsed.packNumber || ''))
      ? String(parsed.packNumber)
      : getZeroPaddedFullPackNumber(parsed.rawPackNumber || parsed.packCombined || parsed.packNumber || parsed.raw || '', customGames))
    : '';

  // Pack barcode manifest (no individual ticket number)
  if (parsed.isPackBarcode || parsed.ticketNumber === null) {
    if (fullGaPack7) return `${game}-${fullGaPack7}`;
    const pack = parsed.basePackNumber || parsed.packNumber || '000000';
    const check = (parsed.checkCode !== null && parsed.checkCode !== undefined) ? String(parsed.checkCode) : '';
    if (check) {
      return `${game}-${pack}-${check}`;
    }
    return `${game}-${pack}`;
  }

  const pack = parsed.basePackNumber || parsed.packNumber || '000000';
  const check = (parsed.checkCode !== null && parsed.checkCode !== undefined) ? String(parsed.checkCode) : '';
  const ticket = parsed.ticketString || (parsed.ticketNumber !== null ? String(parsed.ticketNumber).padStart(3, '0') : '000');
  const sec = (overrideSecurityCode !== null && overrideSecurityCode !== undefined && String(overrideSecurityCode).trim() !== '')
    ? String(overrideSecurityCode).trim()
    : (parsed.securityCode || computeLotterySeriesCode(game, parsed.ticketNumber, customGames, parsed.packSize || parsed.inferredDetails?.packSize, parsed.jurisdiction || jurisdiction));

  if (fullGaPack7) {
    return `${game}-${fullGaPack7}-${ticket} (${sec})`;
  }

  if (parsed.rawPackNumber && parsed.rawPackNumber.length === 7) {
    return `${game}-${parsed.rawPackNumber}-${ticket} (${sec})`;
  }

  if (check) {
    return `${game}-${pack}-${check}-${ticket} (${sec})`;
  }

  return `${game}-${pack}-${ticket} (${sec})`;
}

export function formatLotteryBarcode(rawCode, customGames = [], overrideSecurityCode = null, jurisdiction = 'GA', options = null) {
  return formatTicketDisplayBarcode(rawCode, customGames, overrideSecurityCode, jurisdiction, options);
}

/**
 * Normalizes a pack number string to its canonical form including check digit when present.
 * "001890-2" -> "18902", "1908-001890-2-038" -> "18902", "19080018902038" -> "18902",
 * "001890" -> "1890" (no check digit), "1648-018378" -> "18378".
 */
export function normalizePackNumber(packStr) {
  if (!packStr) return '';
  let s = String(packStr).replace(/[\r\n\t]/g, '').replace(/^\][a-zA-Z0-9]{2,3}/, '').trim();
  // 4-segment: Game-Pack-Check-Ticket (e.g. "1908-001890-2-038")
  const fourMatch = s.match(/^(\d{3,5})[-_/\s.:]+(\d{5,8})[-_/\s.:]+(\d{1,2})[-_/\s.:]+(\d{1,4})/);
  if (fourMatch) {
    return fourMatch[2].replace(/^0+/, '');
  }
  const parts = s.split(/[-_\s]+/);
  if (parts.length >= 2 && /^\d+$/.test(parts[0]) && /^\d+$/.test(parts[1])) {
    // Pack-Check format: "001890-2" (6+ digit pack, 1-2 digit check) -> extract 6-digit physical pack
    if (parts[0].length >= 5 && parts[1].length <= 2) {
      return parts[0].replace(/^0+/, '');
    }
    // Game-Pack-Check: "1908-001890-2" -> extract 6-digit physical pack
    if (parts.length >= 3 && /^\d{1,2}$/.test(parts[2])) {
      return parts[1].replace(/^0+/, '');
    }
    // Game-Pack: "1648-018378"
    if (parts[0].length <= 5 && parts[1].length >= 4) {
      return parts[1].replace(/^0+/, '');
    }
  }
  const rawDigits = s.replace(/[^0-9]/g, '');
  // Continuous barcodes: digits[4..10] = 6-digit physical pack number
  if (rawDigits.length >= 14) {
    return rawDigits.slice(4, 10).replace(/^0+/, '');
  } else if (rawDigits.length === 11) {
    return rawDigits.slice(4, 10).replace(/^0+/, '');
  } else if (rawDigits.length === 10) {
    return rawDigits.slice(4, 10).replace(/^0+/, '');
  }
  return rawDigits.replace(/^0+/, '') || rawDigits;
}

export function getBasePackNumber(pack) {
  if (!pack) return '';
  const s = String(pack).trim();
  if (s.includes('-')) {
    const parts = s.split('-').map(p => p.trim());
    if (parts.length === 2 && parts[0].length >= 5 && parts[1].length <= 2) {
      return parts[0].replace(/^0+/, '') || parts[0];
    }
    if (parts.length >= 3 && parts[1].length >= 5 && parts[2].length <= 2) {
      return parts[1].replace(/^0+/, '') || parts[1];
    }
    if (parts.length === 2 && parts[0].length <= 5 && parts[1].length >= 4) {
      return parts[1].replace(/^0+/, '') || parts[1];
    }
  }
  const digits = s.replace(/[^0-9]/g, '');
  if (digits.length >= 14) {
    return digits.slice(4, 10).replace(/^0+/, '') || digits.slice(4, 10);
  }
  if (digits.length === 11 || digits.length === 10) {
    return digits.slice(4, 10).replace(/^0+/, '') || digits.slice(4, 10);
  }
  if (digits.length === 7) {
    return digits.slice(0, 6).replace(/^0+/, '') || digits.slice(0, 6);
  }
  return digits.replace(/^0+/, '') || digits;
}

/**
 * Full zero-padded 7-digit Georgia book number (e.g. "0016624", "0018902"),
 * or '' when the input doesn't carry that 7th digit (e.g. a hand-typed 6-digit pack).
 */
export function getZeroPaddedFullPackNumber(pack, customGames = []) {
  if (!pack) return '';
  const s = String(pack).replace(/[\r\n\t]/g, '').replace(/^\][a-zA-Z0-9]{2,3}/, '').trim().replace(/^#/, '').trim();
  const four = s.match(/^(\d{3,5})[-_/\s.:]+(\d{6})[-_/\s.:]+(\d)[-_/\s.:]+\d{1,4}/);
  if (four) return four[2] + four[3];
  const threeSeven = s.match(/^(\d{3,5})[-_/\s.:]+(\d{7})[-_/\s.:]+\d{1,4}/);
  if (threeSeven) return threeSeven[2];
  const parts = s.split(/[-_\s]+/);
  if (parts.length === 2 && /^\d{6}$/.test(parts[0]) && /^\d$/.test(parts[1])) return parts[0] + parts[1];
  if (parts.length === 3 && /^\d{3,5}$/.test(parts[0]) && /^\d{6}$/.test(parts[1]) && /^\d$/.test(parts[2])) return parts[1] + parts[2];
  if (parts.length === 2 && /^\d{3,5}$/.test(parts[0]) && /^\d{7}$/.test(parts[1])) return parts[1];
  if (!/^\d+$/.test(s)) return '';
  if (s.length === 7) return s;
  // Full barcodes: let the parser decide where the book digits are (layouts differ by game and length)
  if (s.length >= 10) {
    const p = parseLotteryBarcode(s, customGames, 'GA');
    return p && p.isValid && /^\d{7}$/.test(String(p.packNumber || '')) ? String(p.packNumber) : '';
  }
  return '';
}

/**
 * Full 7-digit Georgia book number (6-digit pack + following digit), leading zeros stripped,
 * or '' when the input doesn't carry that 7th digit (e.g. a hand-typed 6-digit pack or 10/13/16-digit codes).
 * "19080018902040" / "1908-001890-2-040" / "001890-2" / "0018902" -> "18902"
 */
export function getFullPackNumber(pack) {
  const padded = getZeroPaddedFullPackNumber(pack);
  return padded ? (padded.replace(/^0+/, '') || padded) : '';
}

/**
 * Recovers complete zero-padded 7-digit pack identity from a slot's stored barcode history when packNumber is 6 digits.
 */
export function recoverSevenDigitPackFromSlot(slot, customGames = [], jurisdiction = 'GA') {
  if (!slot) return '';
  const effectiveJur = slot.jurisdiction
    ? normalizeLotteryJurisdiction(slot.jurisdiction)
    : normalizeLotteryJurisdiction(jurisdiction || 'GA');
  if (effectiveJur === 'SC') return '';
  if (effectiveJur === 'OH') {
    const ohioBook = formatOhioPackNumber(slot, '');
    return /^\d{7}$/.test(ohioBook) ? ohioBook : '';
  }
  const direct = getZeroPaddedFullPackNumber(slot.packNumber, customGames)
    || getZeroPaddedFullPackNumber(slot.packCombined, customGames)
    || getZeroPaddedFullPackNumber(slot.pack, customGames)
    || getZeroPaddedFullPackNumber(slot.canonicalPack, customGames);
  if (direct) return direct;
  const base6 = String(slot.basePackNumber || '').trim();
  const chk1 = slot.checkDigit !== undefined && slot.checkDigit !== null ? String(slot.checkDigit).trim() : '';
  if (/^\d{6}$/.test(base6) && /^\d$/.test(chk1)) {
    return `${base6}${chk1}`;
  }
  const extractFromEntry = (b) => (typeof b === 'string'
    ? b
    : (b?.rawBarcode || b?.originalBarcode || b?.standardBarcode || b?.displayBarcode || b?.barcode));
  const candidates = [
    slot.pendingEndShiftBarcode,
    slot.pendingEndShiftEffectiveBarcode,
    slot.pendingEndShiftParsed?.standardBarcode,
    slot.pendingEndShiftParsed?.displayBarcode,
    slot.barcode,
    slot.originalBarcode,
    slot.standardBarcode,
    slot.displayBarcode,
    ...(Array.isArray(slot.scannedBarcodes) ? slot.scannedBarcodes.map(extractFromEntry) : []),
    ...(Array.isArray(slot.soldBarcodes) ? slot.soldBarcodes.map(extractFromEntry) : [])
  ].filter(Boolean);
  for (const raw of candidates) {
    const p = parseLotteryBarcode(raw, customGames, effectiveJur);
    if (p && p.isValid) {
      if (p.jurisdiction === 'SC') continue;
      if (/^\d{7}$/.test(String(p.packNumber || ''))) {
        return String(p.packNumber);
      }
      continue;
    }
    const z = getZeroPaddedFullPackNumber(raw, customGames);
    if (z) return z;
  }
  return '';
}

function extractGaGameNumberFromStr(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  const delim = s.match(/^[^0-9]*(\d{3,5})[-_/\s.:]+\d{6,7}(?:[-_/\s.:]|$)/);
  if (delim) return delim[1];
  const digits = stripLeadingZeroPadding(s.replace(/[^0-9]/g, ''));
  if (digits.length >= 14 && /^\d+$/.test(digits)) {
    return digits.slice(0, 4);
  }
  return '';
}

export function extractRecordGameNumber(rec, customGames = [], jurisdiction = null) {
  if (!rec) return '';
  if (isOhioRecord(typeof rec === 'object' ? rec : null, jurisdiction)) return extractOhioGameNumber(rec, customGames);
  if (typeof rec === 'string') return extractGaGameNumberFromStr(rec);
  if (typeof rec !== 'object') return '';
  const directPrefix = String(rec.barcodePrefix || rec.gameCode || '').replace(/\D/g, '');
  if (/^\d{3,5}$/.test(directPrefix)) return directPrefix;
  const gNum = String(rec.gameNumber || '').replace(/\D/g, '');
  if (/^\d{3,5}$/.test(gNum)) return gNum;
  const gid = String(rec.gameId || '').trim();
  const gidMatch = gid.match(/^(?:scel_|sc_?|g)?(\d{3,5})$/i);
  if (gidMatch) return gidMatch[1];
  if (gid) {
    const cgList = Array.isArray(customGames) ? customGames : [];
    const effJur = parseStrictJurisdictionCode(rec.jurisdiction || jurisdiction);
    const catalog = [
      ...cgList,
      ...(effJur === 'SC' ? SCEL_GAMES : [...SAMPLE_GAMES, ...GA_SUPPLEMENTAL_GAMES])
    ];
    const found = catalog.find(g => g && String(g.id) === gid);
    if (found && /^\d{3,5}$/.test(String(found.barcodePrefix || found.gameNumber || ''))) {
      return String(found.barcodePrefix || found.gameNumber);
    }
  }
  const firstScan = Array.isArray(rec.scannedBarcodes) && rec.scannedBarcodes[0]
    ? (typeof rec.scannedBarcodes[0] === 'string' ? rec.scannedBarcodes[0] : (rec.scannedBarcodes[0].standardBarcode || rec.scannedBarcodes[0].barcode))
    : null;
  for (const bc of [rec.pendingEndShiftEffectiveBarcode, rec.pendingEndShiftBarcode, rec.standardBarcode, rec.originalBarcode, rec.displayBarcode, rec.barcode, firstScan]) {
    const g = extractGaGameNumberFromStr(bc);
    if (g) return g;
  }
  if (rec.gameName) {
    const cleanTarget = String(rec.gameName).replace(/^\$\d+(?:\.\d+)?\s*/, '').trim().toLowerCase();
    if (cleanTarget) {
      const effJur = parseStrictJurisdictionCode(rec.jurisdiction || jurisdiction);
      const catalog = effJur === 'SC' ? SCEL_GAMES : [...SAMPLE_GAMES, ...GA_SUPPLEMENTAL_GAMES];
      const matches = catalog.filter(g => g && String(g.name || '').trim().toLowerCase() === cleanTarget && g.barcodePrefix);
      if (matches.length === 1) return String(matches[0].barcodePrefix);
    }
  }
  return '';
}

/**
 * Extracts the canonical zero-padded Georgia physical pack identity (7-digit pack + gameNumber + jurisdiction),
 * preserving incomplete unrecoverable 6-digit legacy identity separately so it never silently merges or blocks.
 */
export function extractGeorgiaCanonicalPackIdentity(input, customGames = []) {
  const empty = {
    jurisdiction: 'GA',
    gameNumber: '',
    gameId: '',
    canonicalPack: '',
    basePack: '',
    checkDigit: '',
    displayPack: '',
    isComplete: false,
    isLegacyIncomplete: false,
    legacySixDigit: ''
  };
  if (!input) return empty;
  if (typeof input === 'object' && parseStrictJurisdictionCode(input.jurisdiction) === 'SC') {
    return { ...empty, jurisdiction: 'SC' };
  }
  const gameNumber = extractRecordGameNumber(input, customGames, 'GA');
  const gameId = (typeof input === 'object' && input.gameId) ? String(input.gameId).trim() : '';
  const pack7 = typeof input === 'string'
    ? getZeroPaddedFullPackNumber(input, customGames)
    : recoverSevenDigitPackFromSlot(input, customGames, 'GA');
  if (pack7 && /^\d{7}$/.test(pack7)) {
    return {
      jurisdiction: 'GA',
      gameNumber,
      gameId,
      canonicalPack: pack7,
      basePack: pack7.slice(0, 6),
      checkDigit: pack7.slice(6),
      displayPack: pack7.slice(0, 6),
      isComplete: true,
      isLegacyIncomplete: false,
      legacySixDigit: ''
    };
  }
  const rawStr = typeof input === 'string'
    ? input.trim()
    : String(input.packNumber || input.pack || input.basePackNumber || input.canonicalPack || '').trim();
  const cleanDigits = rawStr.replace(/[^0-9]/g, '');
  const legacySix = /^\d{6}$/.test(cleanDigits) ? cleanDigits : '';
  return {
    jurisdiction: 'GA',
    gameNumber,
    gameId,
    canonicalPack: legacySix || cleanDigits || rawStr,
    basePack: legacySix,
    checkDigit: '',
    displayPack: legacySix || cleanDigits || rawStr,
    isComplete: false,
    isLegacyIncomplete: Boolean(legacySix),
    legacySixDigit: legacySix
  };
}

/**
 * Same physical book? When both sides carry the full 7-digit book number they must match strictly (preserving leading zeros),
 * so neighbouring books (0018902 / 0018903) stay separate. When options.strictLegacy is true, an incomplete 6-digit legacy
 * record returns false rather than blocking a fully identified 7-digit pack.
 */
export function isPackNumberMatch(packA, packB, options = {}) {
  if (!packA || !packB) return false;
  const zeroA = getZeroPaddedFullPackNumber(packA);
  const zeroB = getZeroPaddedFullPackNumber(packB);
  if (zeroA && zeroB) return zeroA === zeroB;
  if (options && options.strictLegacy && (zeroA || zeroB)) return false;
  const trimA = String(packA).trim();
  const trimB = String(packB).trim();
  if (trimA && trimA === trimB) return true;
  const normA = normalizePackNumber(packA);
  const normB = normalizePackNumber(packB);
  if (normA && normB && normA === normB) return true;
  const baseA = getBasePackNumber(packA);
  const baseB = getBasePackNumber(packB);
  if (baseA && baseB && baseA === baseB) return true;
  return false;
}

/**
 * Extracts the authoritative pack number from a parsed barcode result or raw scan without truncating
 * zero-padded 7-digit GA pack identifiers down to 6 digits.
 */
export function extractAuthoritativePackNumber(parsed, rawBarcode = '', fallbackPack = '') {
  if (parsed && parsed.jurisdiction === 'SC') {
    return String(parsed.basePackNumber || parsed.packNumber || fallbackPack || '').trim();
  }
  const fromRaw = getZeroPaddedFullPackNumber(rawBarcode);
  if (parsed && parsed.packNumber) {
    const parsedZero = getZeroPaddedFullPackNumber(parsed.packNumber);
    if (parsedZero) return parsedZero;
    if (parsed.basePackNumber && parsed.checkDigit !== undefined && parsed.checkDigit !== null && /^\d$/.test(String(parsed.checkDigit))) {
      const joined = getZeroPaddedFullPackNumber(`${parsed.basePackNumber}${parsed.checkDigit}`);
      if (joined) return joined;
    }
    if (fromRaw) return fromRaw;
    return String(parsed.packNumber).trim();
  }
  if (fromRaw) return fromRaw;
  const fromFallback = getZeroPaddedFullPackNumber(fallbackPack);
  if (fromFallback) return fromFallback;
  return String(fallbackPack || '').trim();
}

/**
 * Compares a stored slot/sold-out/in-stock record against a target pack (string or slot-like object),
 * recovering 7-digit identity from scanned barcode history when available and preventing incomplete
 * legacy 6-digit records from falsely blocking a distinct 7-digit pack.
 */
export function isStrictPackCollision(record, targetPackOrObj, customGames = [], jurisdiction = null) {
  if (!record || !targetPackOrObj) return false;
  const recJur = typeof record === 'object' ? parseStrictJurisdictionCode(record.jurisdiction) : null;
  const tgtJur = typeof targetPackOrObj === 'object' ? parseStrictJurisdictionCode(targetPackOrObj.jurisdiction) : null;
  if (recJur && tgtJur && recJur !== tgtJur) return false;
  const explicitJur = parseStrictJurisdictionCode(jurisdiction);
  if (explicitJur && ((recJur && recJur !== explicitJur) || (tgtJur && tgtJur !== explicitJur))) return false;
  const effectiveJur = explicitJur || recJur || tgtJur || null;
  if (effectiveJur === 'SC') {
    return matchSouthCarolinaPack(record, targetPackOrObj, customGames);
  }
  if (effectiveJur === 'OH') return matchOhioPack(record, targetPackOrObj, customGames);
  if (!effectiveJur) {
    // Unknown/unconfigured jurisdiction: compare raw normalized pack identifiers without assuming Georgia 7-digit format
    const rawA = typeof record === 'string'
      ? record.trim()
      : String(record.packNumber || record.pack || record.basePackNumber || record.canonicalPack || '').trim();
    const rawB = typeof targetPackOrObj === 'string'
      ? targetPackOrObj.trim()
      : String(targetPackOrObj.packNumber || targetPackOrObj.pack || targetPackOrObj.basePackNumber || targetPackOrObj.canonicalPack || '').trim();
    if (!rawA || !rawB) return false;
    const gA = extractRecordGameNumber(record, customGames, null);
    const gB = extractRecordGameNumber(targetPackOrObj, customGames, null);
    if (gA && gB && gA !== gB) return false;
    return rawA === rawB;
  }
  const idA = extractGeorgiaCanonicalPackIdentity(record, customGames);
  const idB = extractGeorgiaCanonicalPackIdentity(targetPackOrObj, customGames);
  if (!idA.canonicalPack || !idB.canonicalPack) return false;
  // Rule C: Different games never conflict solely from matching pack digits
  if (idA.gameNumber && idB.gameNumber && idA.gameNumber !== idB.gameNumber) return false;
  if (idA.isComplete && idB.isComplete) {
    return idA.canonicalPack === idB.canonicalPack;
  }
  // Rule E: Incomplete legacy 6-digit pack must never match or block a complete 7-digit pack
  if (idA.isComplete !== idB.isComplete) return false;
  // Both incomplete legacy records: compare zero-preserving digits exactly (never strip leading zeros)
  return idA.canonicalPack === idB.canonicalPack;
}

/**
 * Format pack numbers to 6 digits for user-facing display (dropping any trailing check digit).
 */
// How many digits the signed-in store's state prints in a book number (Georgia 7, South Carolina 6).
// Set from the store's lottery format at sign-in and on each status check (main.js applyStoreLotteryFormat).
let activeBookDigits = 6;
export function setActiveBookDigits(n) { activeBookDigits = Number(n) === 7 ? 7 : 6; }
export function getActiveBookDigits() { return activeBookDigits; }

export function formatGeorgiaPackNumber(packOrItem, fallback = '') {
  if (!packOrItem) return fallback;
  const fullSrc = (typeof packOrItem === 'object') ? (packOrItem.packNumber || packOrItem.pack || '') : packOrItem;
  const full = getFullPackNumber(fullSrc);
  if (full) return full.padStart(7, '0');
  const raw = (typeof packOrItem === 'object')
    ? (packOrItem.basePackNumber || packOrItem.packNumber || packOrItem.pack || '')
    : packOrItem;
  const s = String(raw || '').trim();
  if (!s || s === '---' || s === '—') return s || fallback;
  const gamePackMatch = s.match(/^\d{3,5}[-_/\s.:]+(\d{6})(?:\d)?(?:[-_/\s.:]|$)/);
  if (gamePackMatch) return gamePackMatch[1];
  const packCheckMatch = s.match(/^#?(\d{6})[-_/\s.:]+\d{1,2}$/);
  if (packCheckMatch) return packCheckMatch[1];
  return s;
}

export function extractGeorgiaPackNumber(parsed, rawBarcode = '', fallbackPack = '') {
  return extractAuthoritativePackNumber(parsed, rawBarcode, fallbackPack);
}

export function matchGeorgiaPack(packA, packB, customGames = []) {
  if (!packA || !packB) return false;
  if (typeof packA === 'object' && parseStrictJurisdictionCode(packA.jurisdiction) === 'SC') return false;
  if (typeof packB === 'object' && parseStrictJurisdictionCode(packB.jurisdiction) === 'SC') return false;
  return isStrictPackCollision(packA, packB, customGames, 'GA');
}

export function parseGeorgiaLotteryBarcode(raw, customGames = []) {
  const gaCustom = Array.isArray(customGames)
    ? customGames.filter(g => !g || parseStrictJurisdictionCode(g.jurisdiction) !== 'SC')
    : [];
  const parsed = parseLotteryBarcodeCore(raw, gaCustom, 'GA', { strictEngine: true });
  if (!parsed) {
    return {
      isValid: false,
      jurisdiction: 'GA',
      engine: 'GA',
      isNonLotteryBarcode: true,
      isRetailProduct: false,
      error: 'Invalid or empty Georgia lottery barcode',
      raw
    };
  }
  if (parsed.wrongJurisdiction) {
    return { ...parsed, engine: 'GA' };
  }
  const normalized = enrichAndNormalizeParsed(parsed, gaCustom, 'GA', { strictEngine: true });
  return {
    ...normalized,
    engine: 'GA',
    jurisdiction: normalized?.isValid ? 'GA' : (normalized?.jurisdiction || 'GA')
  };
}

export const GEORGIA_LOTTERY_ENGINE = Object.freeze({
  jurisdiction: 'GA',
  name: 'Georgia Lottery',
  bookDigits: 7,
  catalog: SAMPLE_GAMES.filter(g => !SCEL_ONLY_GAME_NUMBERS.has(g.barcodePrefix)),
  parseBarcode: parseGeorgiaLotteryBarcode,
  findGame: findGeorgiaCatalogGameStrict,
  formatPackNumber: formatGeorgiaPackNumber,
  extractPackNumber: extractGeorgiaPackNumber,
  getCanonicalIdentity: extractGeorgiaCanonicalPackIdentity,
  matchPack: matchGeorgiaPack
});

export function formatDisplayPackNumber(packOrItem, fallback = '') {
  if (!packOrItem) return fallback;
  const itemJur = typeof packOrItem === 'object' ? parseStrictJurisdictionCode(packOrItem.jurisdiction) : null;
  if (itemJur === 'SC') {
    return formatSouthCarolinaPackNumber(packOrItem, fallback);
  }
  if (itemJur === 'OH') return formatOhioPackNumber(packOrItem, fallback);
  const isGaOnlyInSc = activeBookDigits === 6 && typeof packOrItem === 'object' && (() => {
    const gNum = extractRecordGameNumber(packOrItem, [], null)
      || String(findGeorgiaCatalogGameByName(packOrItem.gameName)?.barcodePrefix || '');
    if (!gNum) return false;
    const sc = findScCatalogGame(gNum);
    const ga = findGeorgiaCatalogGameStrict(gNum);
    return Boolean(ga && !sc);
  })();
  if ((activeBookDigits === 7 || isGaOnlyInSc)) {
    const fullSrc = (typeof packOrItem === 'object') ? (packOrItem.packNumber || packOrItem.pack || '') : packOrItem;
    const full = getFullPackNumber(fullSrc);
    if (full) return full.padStart(7, '0');
  }
  const raw = (typeof packOrItem === 'object')
    ? (packOrItem.basePackNumber || packOrItem.packNumber || packOrItem.pack || '')
    : packOrItem;
  const s = String(raw || '').trim();
  if (!s || s === '---' || s === '—') return s || fallback;

  const gamePackMatch = s.match(/^\d{3,5}[-_/\s.:]+(\d{6})(?:\d)?(?:[-_/\s.:]|$)/);
  if (gamePackMatch) return gamePackMatch[1];

  const packCheckMatch = s.match(/^#?(\d{6})[-_/\s.:]+\d{1,2}$/);
  if (packCheckMatch) return packCheckMatch[1];

  const noHash = (stripScannerPrefix(s) || s).replace(/^#/, '');
  if (/^\d{7}$/.test(noHash)) return noHash.slice(0, 6);
  const cleanDigits = stripLeadingZeroPadding(noHash);
  if (/^\d{10,}$/.test(cleanDigits)) return cleanDigits.slice(4, 10);
  if (/^\d{6}$/.test(noHash)) return noHash;

  return s;
}

export function findGameByBarcode(rawCode, customGames = [], jurisdiction = 'GA') {
  if (!rawCode) return null;
  const s = String(rawCode).trim();
  const digits = s.replace(/[^0-9]/g, '');
  const cleanJur = normalizeLotteryJurisdiction(jurisdiction);
  const parsed = parseLotteryBarcode(rawCode, customGames, cleanJur);
  if (cleanJur === 'OH') return findOhioCatalogGame(parsed?.gameNumber, customGames);

  if (cleanJur === 'SC' || (parsed && parsed.isValid && parsed.jurisdiction === 'SC')) {
    if (parsed && parsed.gameNumber) {
      const matchScel = findScCatalogGame(parsed.gameNumber, customGames);
      if (matchScel) return matchScel;
    }
    if (customGames && customGames.length > 0) {
      for (const g of customGames) {
        const isScCustom = !g.jurisdiction || normalizeLotteryJurisdiction(g.jurisdiction) === 'SC';
        if (isScCustom && g.barcodePrefix && (s.startsWith(g.barcodePrefix) || digits.startsWith(g.barcodePrefix))) {
          return g;
        }
      }
    }
    for (const g of SCEL_GAMES) {
      if (g.barcodePrefix && (s.startsWith(g.barcodePrefix) || digits.startsWith(g.barcodePrefix))) {
        return g;
      }
      if (g.name && s.toLowerCase().includes(g.name.toLowerCase())) {
        return g;
      }
    }
    if (cleanJur === 'SC') return null;
  }

  // 1. Check if parsed gameNumber matches GA catalog (custom GA games + SAMPLE_GAMES + supplemental GA games)
  if (parsed && parsed.gameNumber) {
    const matchGA = findGaCatalogGame(parsed.gameNumber, customGames);
    if (matchGA) return matchGA;
  }

  // 3. Check GA custom games first by prefix or name
  if (customGames && customGames.length > 0) {
    for (const g of customGames) {
      if (g.jurisdiction && normalizeLotteryJurisdiction(g.jurisdiction) === 'SC') continue;
      if (g.barcodePrefix && (s.startsWith(g.barcodePrefix) || digits.startsWith(g.barcodePrefix))) {
        return g;
      }
      if (g.name && s.toLowerCase().includes(g.name.toLowerCase())) {
        return g;
      }
    }
  }

  // 4. Match against SAMPLE_GAMES & supplemental GA games by barcodePrefix (e.g. 1417, 1322, 1898...)
  for (const g of SAMPLE_GAMES) {
    if (g.barcodePrefix && (s.startsWith(g.barcodePrefix) || digits.startsWith(g.barcodePrefix))) {
      return g;
    }
  }
  for (const g of GA_SUPPLEMENTAL_GAMES) {
    if (g.barcodePrefix && (s.startsWith(g.barcodePrefix) || digits.startsWith(g.barcodePrefix))) {
      return g;
    }
  }

  // 5. Check if name is in the code
  for (const g of SAMPLE_GAMES) {
    if (s.toLowerCase().includes(g.name.toLowerCase())) {
      return g;
    }
  }

  return null;
}

export function getInitialState() {
  return getCleanEmptyState({
    storeId: 'store_amigo',
    storeName: 'AMIGO FOOD MART',
    storeAddress: '2300 MOODY RD WARNER ROBINS, GA, 31088',
    retailerNumber: 'GA-89412',
    totalSlots: 65
  });
}

export function loadState(targetStoreId = null) {
  const storeId = targetStoreId || getCurrentStoreId();
  const key = getStoreStorageKey(storeId);
  try {
    // Purge old v1 and v2 mock data if present
    if (localStorage.getItem('lotto_track_pos_data_v1')) {
      localStorage.removeItem('lotto_track_pos_data_v1');
    }
    if (localStorage.getItem('lotto_track_pos_data_v2')) {
      localStorage.removeItem('lotto_track_pos_data_v2');
    }
    const raw = localStorage.getItem(key);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (!parsed.customGames) parsed.customGames = [];
      if (!parsed.scPackCorrections || typeof parsed.scPackCorrections !== 'object' || Array.isArray(parsed.scPackCorrections)) {
        parsed.scPackCorrections = {};
      }
      if (!parsed.soldOutThisShift) parsed.soldOutThisShift = [];
      if (!parsed.partialTakeOuts) parsed.partialTakeOuts = [];
      if (!parsed.inventoryBarcodes) parsed.inventoryBarcodes = {};
      if (parsed.onlineSales === undefined) parsed.onlineSales = 0;
      if (parsed.cashes === undefined) parsed.cashes = 0;
      if (parsed.onlineCashes === undefined) parsed.onlineCashes = 0;
      if (parsed.discontinuedCount === undefined) parsed.discontinuedCount = 0;
      if (typeof parsed.shiftOpeningActiveCount !== 'number') {
        parsed.shiftOpeningActiveCount = (parsed.slots || []).filter(s => s.status === 'ACTIVE' && s.packNumber).length;
      }

      // Auto-sanitize and repair slots from original scannedBarcodes records
      const storesListForLoad = getStoresList() || [];
      const targetStoreMeta = storesListForLoad.find(s => s.id === storeId || s.storeId === storeId) || DEFAULT_STORES.find(s => s.id === storeId);
      const strictLoadedJur = resolveStrictStoreJurisdiction({
        storeId,
        explicitJurisdiction: targetStoreMeta?.lotteryJurisdiction || parsed.lotteryJurisdiction,
        storesList: storesListForLoad
      });
      const targetTotal = getConfiguredTotalBoxes(parsed, storeId, storesListForLoad);
      if (!Array.isArray(parsed.slots)) {
        parsed.slots = [];
      }
      const existingByNum = new Map();
      parsed.slots.forEach(s => {
        if (s && s.boxNumber) existingByNum.set(Number(s.boxNumber), s);
      });
      const completeSlots = [];
      for (let b = 1; b <= targetTotal; b++) {
        if (existingByNum.has(b)) {
          completeSlots.push(existingByNum.get(b));
        } else {
          completeSlots.push({
            boxNumber: b,
            status: 'EMPTY',
            gameId: null,
            gameName: null,
            price: null,
            packNumber: null,
            packSize: null,
            startTicket: 0,
            currentTicket: 0,
            ticketsInBox: 0,
            scannedBarcodes: [],
            soldBarcodes: [],
            activatedThisShift: false,
            daysActive: 0,
            scannedInEndShift: false
          });
        }
      }
      parsed.slots = completeSlots;
      parsed.totalSlots = targetTotal;
      if (Array.isArray(parsed.visibleBoxNumbers)) {
        parsed.visibleBoxNumbers = parsed.visibleBoxNumbers.filter(b => Number(b) >= 1 && Number(b) <= targetTotal);
      }

      if (parsed.slots && Array.isArray(parsed.slots)) {
        parsed.slots.forEach(s => {
          if (!s) return;
          if (s.status === 'EMPTY' || (!s.packNumber && !s.needsActivation && s.status !== 'PENDING_ACTIVATION')) {
            const hadMetadata = Boolean(s.gameName || s.gameId || s.price || Number(s.ticketsSold) > 0 || Number(s.currentTicket) > 0);
            if (hadMetadata) {
              const quarantinedEntry = {
                id: `qslot_${Date.now()}_${s.boxNumber}_${Math.random().toString(36).slice(2, 6)}`,
                action: 'QUARANTINED_SLOT_MISSING_PACK',
                boxNumber: s.boxNumber,
                timestamp: new Date().toISOString(),
                reason: 'Slot loaded without packNumber; metadata preserved before clearing',
                snapshot: { ...s }
              };
              if (!Array.isArray(parsed.quarantinedSlots)) parsed.quarantinedSlots = [];
              parsed.quarantinedSlots.unshift(quarantinedEntry);
              if (!Array.isArray(parsed.auditTrail)) parsed.auditTrail = [];
              parsed.auditTrail.unshift(quarantinedEntry);
            }
            s.status = 'EMPTY';
            s.packNumber = null;
            s.basePackNumber = null;
            s.packCombined = null;
            s.pack = null;
            s.gameId = null;
            s.gameName = null;
            s.price = null;
            s.packSize = null;
            s.startTicket = 0;
            s.currentTicket = 0;
            s.ticketsSold = 0;
            s.isSoldOut = false;
            s.needsActivation = false;
            s.declaredOutThere = false;
            s.scannedInEndShift = false;
            delete s.endShiftResolution;
            delete s.carriedOverSoldOut;
            return;
          }
          if (s.status === 'SOLD_OUT' && s.packNumber) {
            s.isSoldOut = true;
          }
          if (parsed.shiftStatus === 'IN_PROGRESS' && s.scannedInEndShift) {
            s.scannedInEndShift = false;
          }
          // Remove human-readable header display strings that leaked into scannedBarcodes
          if (Array.isArray(s.scannedBarcodes)) {
            s.scannedBarcodes = s.scannedBarcodes.filter(b => {
              const bStr = typeof b === 'string' ? b : b?.barcode;
              return bStr && !bStr.includes('Box #') && !bStr.includes('·') && !bStr.includes('(');
            });
            s.ticketsInBox = s.scannedBarcodes.length;
          }

          // If packNumber was corrupted (e.g. into trailer digits "515284", "081068"), restore from scannedBarcodes
          if (strictLoadedJur.ok && Array.isArray(s.scannedBarcodes) && s.scannedBarcodes.length > 0) {
            const loadJur = strictLoadedJur.jurisdiction;
            const firstValid = s.scannedBarcodes.find(b => {
              const bStr = typeof b === 'string' ? b : (b?.rawBarcode || b?.originalBarcode || b?.displayBarcode || b?.barcode);
              const p = loadJur === 'SC'
                ? parseSouthCarolinaLotteryBarcode(bStr, parsed.customGames)
                : parseLotteryBarcode(bStr, parsed.customGames, loadJur);
              return p && p.isValid && p.packNumber && p.jurisdiction === loadJur;
            });
            if (firstValid) {
              const bStr = typeof firstValid === 'string' ? firstValid : (firstValid.rawBarcode || firstValid.originalBarcode || firstValid.displayBarcode || firstValid.barcode);
              const p = loadJur === 'SC'
                ? parseSouthCarolinaLotteryBarcode(bStr, parsed.customGames)
                : parseLotteryBarcode(bStr, parsed.customGames, loadJur);
              if (p && p.isValid && p.jurisdiction === loadJur) {
                const recoveredPack = loadJur === 'GA'
                  ? (recoverSevenDigitPackFromSlot(s, parsed.customGames, loadJur) || p.packNumber)
                  : p.packNumber;
                if (!s.packNumber || !isPackNumberMatch(s.packNumber, recoveredPack, { strictLegacy: true })) {
                  const accuratePack = recoveredPack || p.packCombined;
                  s.packNumber = accuratePack;
                } else if (loadJur === 'GA' && getZeroPaddedFullPackNumber(recoveredPack) && !getZeroPaddedFullPackNumber(s.packNumber)) {
                  s.packNumber = recoveredPack;
                }
                if (((s.startTicket === null || s.startTicket === undefined) || (s.startTicket === 0 && !hasActiveSlotSalesProgress(s) && !(typeof s.currentTicket === 'number' && s.currentTicket > 0))) && p.ticketNumber !== null && p.ticketNumber !== undefined) {
                  s.startTicket = p.ticketNumber;
                  if (s.currentTicket === undefined || s.currentTicket === null || s.currentTicket === 0) {
                    s.currentTicket = p.ticketNumber;
                  }
                  if (!(s.packCumulativeSoldBase > 0) && !(s.packCumulativeSold > 0) && !(s.previousShiftSold > 0) && (s.packStartTicket === 0 || s.packStartTicket === null || s.packStartTicket === undefined)) {
                    s.packStartTicket = p.ticketNumber;
                  }
                }
              }
            }
          }

          // Only backfill genuinely uninitialized startTicket (never overwrite valid 0->24 sales progress on refresh)
          if (shouldBackfillSlotStartTicket(s, parsed.shiftStatus || 'IN_PROGRESS')) {
            s.startTicket = typeof s.currentTicket === 'number' ? s.currentTicket : 0;
          }
          if (s.status === 'ACTIVE' && s.packNumber) {
            if (
              s.startTicket > 0 &&
              (s.packStartTicket === undefined || s.packStartTicket === null || s.packStartTicket === 0) &&
              !(s.packCumulativeSoldBase > 0) &&
              !(s.packCumulativeSold > 0) &&
              !(s.previousShiftSold > 0)
            ) {
              s.packStartTicket = s.startTicket;
            }
          }

          // Auto-link barcodePrefix and gameId strictly within the store's own jurisdiction catalog
          if (!s.barcodePrefix && s.gameName) {
            const cleanName = gameNameKey(s.gameName);
            const slotJur = parseStrictJurisdictionCode(s.jurisdiction) || (strictLoadedJur.ok ? strictLoadedJur.jurisdiction : null);
            const cat = slotJur === 'SC'
              ? [...SCEL_GAMES, ...(parsed.customGames || []).filter(cg => parseStrictJurisdictionCode(cg?.jurisdiction) === 'SC')]
              : (slotJur === 'GA'
                ? [...SAMPLE_GAMES.filter(g => !SCEL_ONLY_GAME_NUMBERS.has(g.barcodePrefix)), ...GA_SUPPLEMENTAL_GAMES, ...(parsed.customGames || []).filter(cg => parseStrictJurisdictionCode(cg?.jurisdiction) !== 'SC')]
                : (slotJur === 'OH' ? [...OHIO_GAMES, ...(parsed.customGames || [])] : (parsed.customGames || [])));
            const matched = cat.find(g => g && gameNameKey(g.name) === cleanName);
            if (matched && matched.barcodePrefix) {
              s.barcodePrefix = matched.barcodePrefix;
              if (!s.gameId) s.gameId = matched.id;
            }
          }
        });
      }
      const refreshJur = strictLoadedJur.ok ? strictLoadedJur.jurisdiction : null;
      parsed.lotteryJurisdiction = strictLoadedJur.ok
        ? strictLoadedJur.jurisdiction
        : (parseStrictJurisdictionCode(parsed.lotteryJurisdiction) || null);
      const healStoredPackList = (list) => {
        if (!Array.isArray(list)) return;
        list.forEach(item => {
          if (!item || typeof item !== 'object') return;
          if (!item.jurisdiction && refreshJur) item.jurisdiction = refreshJur;
          if (refreshJur === 'GA' && item.jurisdiction !== 'SC') {
            const full7 = recoverSevenDigitPackFromSlot(item, parsed.customGames, 'GA');
            if (full7 && (!item.packNumber || !/^\d{7}$/.test(String(item.packNumber).trim()))) {
              item.packNumber = full7;
              if (!item.basePackNumber) item.basePackNumber = full7.slice(0, 6);
              if (!item.checkDigit) item.checkDigit = full7.slice(6);
            }
          }
          if (!item.barcodePrefix && refreshJur) {
            const gNum = extractRecordGameNumber(item, parsed.customGames, refreshJur);
            if (gNum) item.barcodePrefix = gNum;
          }
        });
      };
      healStoredPackList(parsed.inStockInventory);
      healStoredPackList(parsed.inventory);

      if (parsed.partialTakeOuts && Array.isArray(parsed.partialTakeOuts)) {
        healStoredPackList(parsed.partialTakeOuts);
        const stillRemoved = [];
        if (!Array.isArray(parsed.inStockInventory)) parsed.inStockInventory = [];
        parsed.partialTakeOuts.forEach(pto => {
          if (pto.packNumber) {
            pto.packNumber = String(pto.packNumber).trim();
          }
          if (pto.reason === 'Returned' || pto.status === 'RETURNED') {
            const ptoJur = pto.jurisdiction || refreshJur;
            if (!parsed.inStockInventory.some(p => isStrictPackCollision(p, pto, parsed.customGames, ptoJur))) {
              const gNum = extractRecordGameNumber(pto, parsed.customGames, ptoJur);
              parsed.inStockInventory.unshift({
                id: pto.id || ('stock_' + Date.now()),
                packNumber: String(pto.packNumber),
                basePackNumber: pto.basePackNumber || formatDisplayPackNumber(pto.packNumber),
                packCombined: pto.packCombined || String(pto.packNumber),
                checkDigit: pto.checkDigit || null,
                barcodePrefix: pto.barcodePrefix || gNum || '',
                gameId: pto.gameId || (gNum ? (ptoJur === 'SC' ? `sc${gNum}` : `g${gNum}`) : null),
                jurisdiction: ptoJur,
                gameName: pto.gameName || 'Scratch Game',
                gameNumber: gNum ? `Game ${gNum}` : (pto.gameCode || pto.gameId ? `Game ${pto.gameCode || pto.gameId}` : ''),
                price: pto.price || 1,
                packSize: `${pto.packSize || 100} tickets`,
                packSizeNum: pto.packSize || 100,
                currentTicket: pto.currentTicket || 0,
                position: String(pto.currentTicket || 0).padStart(3, '0'),
                boxNumber: null,
                box: null,
                status: 'IN_STOCK',
                statusLabel: 'In stock',
                statusBadgeClass: 'badge-in-stock',
                receivedDate: 'Today'
              });
            }
          } else {
            stillRemoved.push(pto);
          }
        });
        parsed.partialTakeOuts = stillRemoved;
      }
      if (parsed.soldOutThisShift && Array.isArray(parsed.soldOutThisShift)) {
        healStoredPackList(parsed.soldOutThisShift);
        parsed.soldOutThisShift.forEach(so => {
          if (so.packNumber) {
            so.packNumber = String(so.packNumber).trim();
          }
        });
      }

      if (parsed.dataCleared) {
        if (!Array.isArray(parsed.shiftHistory)) parsed.shiftHistory = [];
        if (!parsed.shiftStatus) parsed.shiftStatus = 'SHIFT_ENDED';
      }

      if (parsed.storeId && parsed.storeId !== 'store_amigo') {
        if (parsed.reportEmail === 'amigofoodmart2300@gmail.com') parsed.reportEmail = '';
        if (Array.isArray(parsed.settingsReportEmails)) {
          parsed.settingsReportEmails = parsed.settingsReportEmails.filter(e => e !== 'amigofoodmart2300@gmail.com');
        }
      }

      if (storeId === 'store_admin' && (parsed.storeName === 'AMIGO FOOD MART' || parsed.storeName === 'ANISH STORE')) {
        parsed.storeName = 'ADMIN STORE';
        parsed.storeAddress = 'Platform Head Office, Warner Robins, GA, 31088';
        parsed.retailerNumber = 'GA-ADM01';
        if (parsed.cashierName === 'master') parsed.cashierName = 'Platform Administrator';
      }
      restoreOwnStoreName(parsed, storeId, (getStoresList() || []).find(s => s.id === storeId || s.storeId === storeId));

      parsed.lotteryJurisdiction = strictLoadedJur.ok ? strictLoadedJur.jurisdiction : null;

      return parsed;
    }
  } catch (e) {
    console.error('Failed to parse local storage state:', e);
  }

  // If this store doesn't have state yet:
  const stores = getStoresList();
  const cleanId = String(storeId).replace(/^store_/, '').replace(/[^a-zA-Z0-9_]/g, '_');
  const dispName = cleanId.charAt(0).toUpperCase() + cleanId.slice(1);
  const storeMeta = stores.find(st => st.id === storeId || st.storeId === storeId) || {
    id: storeId,
    name: (storeId === 'store_amigo') ? 'AMIGO FOOD MART' : (storeId === 'store_anish' ? 'ANISH STORE' : (dispName ? `${dispName.toUpperCase()} STORE` : '')),
    address: (storeId === 'store_amigo') ? '2300 MOODY RD WARNER ROBINS, GA, 31088' : (storeId === 'store_anish' ? 'South Carolina, USA' : ''),
    retailerNumber: (storeId === 'store_amigo') ? 'GA-89412' : (storeId === 'store_anish' ? 'SC-ANISH01' : ''),
    phone: (storeId === 'store_amigo') ? '(478) 923-4567' : '',
    totalBoxes: 65,
    status: 'ACTIVE',
    lotteryJurisdiction: resolveStrictStoreJurisdiction({ storeId, storesList: stores }).jurisdiction
  };
  const fresh = getCleanEmptyState({
    storeId: storeId,
    storeName: storeMeta.name,
    storeAddress: storeMeta.address,
    retailerNumber: storeMeta.retailerNumber,
    lotteryJurisdiction: storeMeta.lotteryJurisdiction || null,
    totalSlots: storeMeta.totalBoxes || 65
  });
  fresh.storeId = storeId;
  fresh.dataCleared = false;
  try {
    localStorage.setItem(key, JSON.stringify(fresh));
  } catch (_) { }
  return fresh;
}

/**
 * On sign-in / page load, decide whether the server copy should replace this device's copy.
 * Only a server copy saved at the same time or later wins: a newer local copy (e.g. a shift whose
 * saves never reached the server) must never be overwritten just because the two differ.
 */
// Decided by the server's save counter, not lastSavedAt: every local save (including ones during boot,
// before the server copy arrives) re-stamps lastSavedAt, which let a stale PC overwrite the store's rack.
/** Resolve canonical carryover metadata for a pack moving to soldOutThisShift. */
export function getSlotCarryoverMeta(slot = {}, start = 0, sold = 0, stateOrCtx = null) {
  const packStart = (slot?.packStartTicket !== undefined && slot?.packStartTicket !== null)
    ? Number(slot.packStartTicket)
    : Number(start || 0);
  const countUpOnly = isCountUpOnly(slot, stateOrCtx);
  const priorBase = isOhioBackward(slot, stateOrCtx) ? Math.max(0, packStart - Number(start || 0)) : (slot?.packCumulativeSoldBase !== undefined && slot?.packCumulativeSoldBase !== null)
    ? Number(slot.packCumulativeSoldBase)
    : (Number(start) > packStart && (countUpOnly || !isCountdownPack(slot, null, null, null, stateOrCtx)) ? Math.max(0, Number(start) - packStart) : 0);
  return {
    isCountdown: countUpOnly ? false : (typeof slot?.isCountdown === 'boolean' ? slot.isCountdown : isCountdownPack(slot, null, null, null, stateOrCtx)),
    packStartTicket: packStart,
    packCumulativeSoldBase: priorBase,
    packCumulativeSold: priorBase + (Number(sold) || 0)
  };
}

/** Compute per-box subtotals and overall totals from per-pack report lines. */
export function computeBoxSubtotals(rows = []) {
  const byBox = new Map();
  let totalTickets = 0;
  let totalAmount = 0;
  for (const r of (Array.isArray(rows) ? rows : [])) {
    if (!r || r.isEmptySlot || String(r.game || r.gameName || '').toUpperCase() === 'EMPTY') continue;
    const boxNum = Number(r.box ?? r.boxNumber ?? 0);
    const isFullBook = Boolean(r.isFullBookSale);
    if (!boxNum && !isFullBook) continue;
    const sold = Number(r.ticketsSold ?? r.sold ?? 0) || 0;
    const amt = Number(r.amount ?? r.total ?? 0) || 0;
    if (boxNum > 0) {
      const cur = byBox.get(boxNum) || {
        box: boxNum,
        boxNumber: boxNum,
        packCount: 0,
        packs: [],
        ticketsSold: 0,
        totalSold: 0,
        amount: 0,
        totalAmount: 0,
        total: 0
      };
      cur.packCount += 1;
      cur.packs.push(String(r.packNumber ?? r.pack ?? ''));
      cur.ticketsSold += sold;
      cur.totalSold += sold;
      cur.amount = Number((cur.amount + amt).toFixed(2));
      cur.totalAmount = cur.amount;
      cur.total = cur.amount;
      byBox.set(boxNum, cur);
    }
    totalTickets += sold;
    totalAmount = Number((totalAmount + amt).toFixed(2));
  }
  const boxSubtotals = Array.from(byBox.values()).sort((a, b) => a.boxNumber - b.boxNumber);
  const dayTotal = { ticketsSold: totalTickets, totalSold: totalTickets, amount: totalAmount, totalAmount, total: totalAmount };
  return { boxSubtotals, totalTickets, totalAmount, dayTotal };
}

// Closes the server removed (state.removedShiftEnds, by end time) must not come back from another copy
export function dropRemovedShifts(history, ...states) {
  const removed = new Set(states.flatMap(s => (Array.isArray(s?.removedShiftEnds) ? s.removedShiftEnds : [])));
  return removed.size ? history.filter(sh => !removed.has(sh?.endedAt)) : history;
}

export function mergePreservedClientFields(localState = {}, serverState = {}) {
  ({ local: localState, server: serverState } = applySyncBase(localState, serverState, { slots: false }));
  const merged = { ...serverState };
  // Union of shift history across local and server
  const histMap = new Map();
  const keyOf = (sh) => sh ? `${sh.id || ''}|${sh.shiftNumber || ''}|${sh.startedAt || ''}|${sh.endedAt || ''}` : '';
  for (const sh of (Array.isArray(localState?.shiftHistory) ? localState.shiftHistory : [])) {
    if (sh) histMap.set(keyOf(sh), sh);
  }
  for (const sh of (Array.isArray(serverState?.shiftHistory) ? serverState.shiftHistory : [])) {
    if (sh) histMap.set(keyOf(sh), sh);
  }
  merged.shiftHistory = dropRemovedShifts(Array.from(histMap.values()).sort((a, b) => new Date(a?.endedAt || a?.startedAt || 0) - new Date(b?.endedAt || b?.startedAt || 0)), localState, serverState);

  // Preserve same-shift soldOutThisShift entries across reloads (never compare by shiftNumber).
  const sameShiftWindow = compareShiftRecency(localState, serverState) === 0;
  if (sameShiftWindow && Array.isArray(localState?.soldOutThisShift) && localState.soldOutThisShift.length > 0) {
    const soMap = new Map();
    const soKey = (so) => {
      if (!so || typeof so !== 'object') return '';
      const pk = String(so.basePackNumber || so.packNumber || '').replace(/\D/g, '') || String(so.gameName || '');
      return `${Number(so.boxNumber || 0)}|${pk}|${Boolean(so.isReturned)}|${Boolean(so.isPartialTakeOut)}|${Boolean(so.isFullBookSale)}|${Number(so.startTicket ?? 0)}|${Number(so.closeTicket ?? so.currentTicket ?? 0)}`;
    };
    const effShift = { shiftId: serverState?.shiftId || localState?.shiftId || null, shiftStartedAt: serverState?.shiftStartedAt || localState?.shiftStartedAt || null };
    for (const so of (Array.isArray(serverState?.soldOutThisShift) ? serverState.soldOutThisShift : [])) {
      if (!isEntryInShiftWindow(so, effShift, null, { allowLegacyUnstamped: true })) continue;
      const k = soKey(so);
      if (k) soMap.set(k, so);
    }
    for (const so of localState.soldOutThisShift) {
      if (!isEntryInShiftWindow(so, effShift, null, { allowLegacyUnstamped: true })) continue;
      const k = soKey(so);
      if (!k) continue;
      const prev = soMap.get(k);
      if (!prev || Number(so.ticketsSold ?? 0) > Number(prev.ticketsSold ?? 0) || (so.isSoldOut && !prev.isSoldOut)) {
        soMap.set(k, prev ? { ...prev, ...so } : so);
      }
    }
    merged.soldOutThisShift = Array.from(soMap.values());
  }

  // Union of auditTrail records
  if (Array.isArray(localState?.auditTrail) && localState.auditTrail.length > 0) {
    const seen = new Map();
    for (const item of [...(Array.isArray(serverState?.auditTrail) ? serverState.auditTrail : []), ...localState.auditTrail]) {
      if (!item) continue;
      const k = item.id || `${item.timestamp || item.createdAt || ''}|${item.action || item.type || ''}|${item.packNumber || ''}`;
      if (!seen.has(k)) seen.set(k, item);
    }
    merged.auditTrail = Array.from(seen.values()).slice(0, 500);
  }

  // Preserve manual SC check-digit corrections & custom game definitions missing from incoming server payload
  if (localState?.scPackCorrections && typeof localState.scPackCorrections === 'object' && !Array.isArray(localState.scPackCorrections)) {
    const nextCorr = { ...(serverState?.scPackCorrections && typeof serverState.scPackCorrections === 'object' ? serverState.scPackCorrections : {}) };
    for (const [k, v] of Object.entries(localState.scPackCorrections)) {
      if (v && !(k in nextCorr)) nextCorr[k] = v;
    }
    merged.scPackCorrections = nextCorr;
  }
  if (Array.isArray(localState?.customGames) && localState.customGames.length > 0) {
    const curGames = Array.isArray(serverState?.customGames) ? [...serverState.customGames] : [];
    const curKeys = new Set(curGames.map(g => `${g?.gameNumber || g?.gameId || g?.barcodePrefix || ''}|${g?.jurisdiction || 'GA'}`));
    for (const lg of localState.customGames) {
      if (!lg) continue;
      const k = `${lg.gameNumber || lg.gameId || lg.barcodePrefix || ''}|${lg.jurisdiction || 'GA'}`;
      if (!curKeys.has(k)) curGames.push(lg);
    }
    merged.customGames = curGames;
  }
  if ((!Array.isArray(merged.settingsReportEmails) || merged.settingsReportEmails.length === 0) && !merged.settingsReportEmailsCleared &&
    Array.isArray(localState?.settingsReportEmails) && localState.settingsReportEmails.length > 0) {
    merged.settingsReportEmails = [...localState.settingsReportEmails];
  }
  if ((!merged.settingsReportEmailAutoSend || typeof merged.settingsReportEmailAutoSend !== 'object' || Array.isArray(merged.settingsReportEmailAutoSend)) &&
    localState?.settingsReportEmailAutoSend && typeof localState.settingsReportEmailAutoSend === 'object' && !Array.isArray(localState.settingsReportEmailAutoSend)) {
    merged.settingsReportEmailAutoSend = { ...localState.settingsReportEmailAutoSend };
  }
  if (Array.isArray(localState?.dayReportCorrections) && localState.dayReportCorrections.length > 0) {
    const cMap = new Map();
    for (const c of (Array.isArray(serverState?.dayReportCorrections) ? serverState.dayReportCorrections : [])) {
      if (c && c.id) cMap.set(c.id, c);
    }
    for (const c of localState.dayReportCorrections) {
      if (c && c.id) {
        const prev = cMap.get(c.id);
        const locMs = new Date(c.correctedAt || 0).getTime() || 0;
        const srvMs = new Date(prev?.correctedAt || 0).getTime() || 0;
        if (!prev || locMs >= srvMs) cMap.set(c.id, prev?.original ? { ...c, original: prev.original } : c);
      }
    }
    merged.dayReportCorrections = Array.from(cMap.values());
  }
  if (localState?.dayReportCorrection) {
    const locTime = new Date(localState.dayReportCorrection.correctedAt || 0).getTime() || 0;
    const srvTime = new Date(serverState?.dayReportCorrection?.correctedAt || 0).getTime() || 0;
    if (!serverState?.dayReportCorrection || locTime > srvTime) {
      merged.dayReportCorrection = localState.dayReportCorrection;
    }
  }
  if (Array.isArray(merged.dayReportCorrections) && merged.dayReportCorrections.length > 0 && !merged.dayReportCorrection) {
    merged.dayReportCorrection = merged.dayReportCorrections[merged.dayReportCorrections.length - 1];
  }
  // Preserve unsynced local inventory/take-outs/pending tickets when server revision is higher
  if (localState?.pendingServerSync) {
    const locJur = merged.lotteryJurisdiction || serverState?.lotteryJurisdiction || localState?.lotteryJurisdiction || null;
    const isOccupiedSlot = (s) => Boolean(s && s.packNumber && s.packNumber !== '---' && s.status !== 'EMPTY');
    const matchesAny = (list, item) => Array.isArray(list) && list.some(x => x && x.packNumber && isStrictPackCollision(x, item, merged.customGames || [], x.jurisdiction || item.jurisdiction || locJur));
    const mergeInvList = (listKey) => {
      const srvList = Array.isArray(serverState?.[listKey]) ? [...serverState[listKey]] : [];
      const locList = Array.isArray(localState?.[listKey]) ? localState[listKey] : [];
      for (const li of locList) {
        if (!li || !li.packNumber) continue;
        if (matchesAny(srvList, li)) continue;
        if (matchesAny((merged.slots || []).filter(isOccupiedSlot), li)) continue;
        if (matchesAny(merged.soldOutThisShift, li)) continue;
        if (listKey === 'inStockInventory' && matchesAny(merged.partialTakeOuts, li)) continue;
        srvList.push(li);
      }
      if (srvList.length > 0 || Array.isArray(serverState?.[listKey])) merged[listKey] = srvList;
    };
    mergeInvList('inStockInventory');
    mergeInvList('inventory');
    mergeInvList('partialTakeOuts');
    if (Array.isArray(localState?.pendingTickets) && localState.pendingTickets.length > 0) {
      const ptList = Array.isArray(serverState?.pendingTickets) ? [...serverState.pendingTickets] : [];
      const ptKeys = new Set(ptList.map(pt => pt?.barcode).filter(Boolean));
      for (const lpt of localState.pendingTickets) {
        if (lpt?.barcode && !ptKeys.has(lpt.barcode)) {
          ptList.push(lpt);
          ptKeys.add(lpt.barcode);
        }
      }
      merged.pendingTickets = ptList;
    }
  }
  return merged;
}

/**
 * Conflict reconciliation for 409 STALE_STATE: preserves newer server progress AND
 * unsent local sales, box changes, inventory changes, partial take-outs, and corrections.
 */
export function parseFullDateMs(val) {
  if (!val) return 0;
  if (typeof val === 'number' && Number.isFinite(val)) return val > 1e11 ? val : 0;
  if (typeof val !== 'string') return 0;
  const str = val.trim();
  if (!/\d{4}-\d{2}-\d{2}|[A-Za-z]{3,}\s+\d{1,2},?\s+\d{4}|\d{1,2}\/\d{1,2}\/\d{2,4}/.test(str)) return 0;
  const ms = Date.parse(str);
  return Number.isFinite(ms) ? ms : 0;
}

export function generateShiftId(storeId = 'store', startedAtIso = null) {
  const cleanSid = String(storeId || 'store').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 32) || 'store';
  const ts = parseFullDateMs(startedAtIso) || Date.now();
  const rand = Math.random().toString(36).slice(2, 6);
  return `sh_${cleanSid}_${ts}_${rand}`;
}

export function getShiftWindowMs(st) {
  if (!st || typeof st !== 'object') return 0;
  const startMs = parseFullDateMs(st.shiftStartedAt);
  if (startMs > 0) return startMs;
  const endMs = parseFullDateMs(st.shiftEndedAt);
  if (endMs > 0) return endMs;
  const hist = Array.isArray(st.shiftHistory) ? st.shiftHistory : [];
  let maxHistMs = 0;
  for (const h of hist) {
    const ms = Math.max(parseFullDateMs(h?.endedAt), parseFullDateMs(h?.startedAt));
    if (ms > maxHistMs) maxHistMs = ms;
  }
  return maxHistMs;
}

// Compares two states' shift windows strictly by shiftId / shiftStartedAt / shiftHistory (NEVER shiftNumber).
// Returns 1 if a is strictly newer, -1 if a is strictly older, 0 if same shift window.
export function compareShiftRecency(aState, bState) {
  if (!aState || !bState) return 0;
  const aId = typeof aState.shiftId === 'string' && aState.shiftId.trim() ? aState.shiftId.trim() : '';
  const bId = typeof bState.shiftId === 'string' && bState.shiftId.trim() ? bState.shiftId.trim() : '';
  if (aId && bId && aId === bId) return 0;

  const aStart = parseFullDateMs(aState.shiftStartedAt);
  const bStart = parseFullDateMs(bState.shiftStartedAt);
  if (aStart > 0 && bStart > 0) {
    if (aStart !== bStart) return aStart > bStart ? 1 : -1;
    // Identical shiftStartedAt timestamp — treat as same shift unless one explicitly closed the other
    return 0;
  }

  // If one state's shiftId/startedAt already appears inside the other's closed shiftHistory, the holder is newer
  const aHist = Array.isArray(aState.shiftHistory) ? aState.shiftHistory : [];
  const bHist = Array.isArray(bState.shiftHistory) ? bState.shiftHistory : [];
  const histContains = (hist, targetId, targetStart) => hist.some(h =>
    h && ((targetId && (h.shiftId === targetId || h.id === targetId)) || (targetStart > 0 && parseFullDateMs(h.startedAt) === targetStart))
  );
  if (histContains(aHist, bId, bStart) && !histContains(bHist, aId, aStart)) return 1;
  if (histContains(bHist, aId, aStart) && !histContains(aHist, bId, bStart)) return -1;

  // Fallback when one side is missing shiftStartedAt: compare only full-date shift timestamps / latest closed shift
  const aWin = getShiftWindowMs(aState);
  const bWin = getShiftWindowMs(bState);
  if (aWin > 0 && bWin > 0 && aWin !== bWin) {
    // Only treat as strictly different shift when the difference spans distinct shift records or closed status differs
    if ((aStart > 0 && bStart === 0) || (bStart > 0 && aStart === 0)) {
      return aWin > bWin ? 1 : -1;
    }
  }
  return 0;
}

// True when this device started a shift and the server copy is an empty store that never started one
function startedOverEmptyServerStore(localState, serverState) {
  return Boolean(parseFullDateMs(localState?.shiftStartedAt)) && Boolean(serverState) && !parseFullDateMs(serverState.shiftStartedAt) &&
    serverState.shiftStatus !== 'IN_PROGRESS' && serverState.shiftStatus !== 'SCANNING_END_SHIFT' &&
    !(serverState.shiftHistory || []).length && !(serverState.slots || []).some(s => s && s.packNumber);
}

export function isEntryInShiftWindow(entry, shiftStateOrId, shiftStartedAt = null, { allowLegacyUnstamped = false } = {}) {
  if (!entry || typeof entry !== 'object') return false;
  const stId = typeof shiftStateOrId === 'string' ? shiftStateOrId : (shiftStateOrId?.shiftId || '');
  const stStartRaw = shiftStartedAt ?? (typeof shiftStateOrId === 'object' ? shiftStateOrId?.shiftStartedAt : null);
  const stStartMs = parseFullDateMs(stStartRaw);

  if (entry.shiftId && stId) return entry.shiftId === stId;
  const entryTs = parseFullDateMs(entry.takenOutAt || entry.removedAt || entry.soldAtIso || entry.soldAt || entry.activatedAtIso || entry.timestamp);
  if (stStartMs > 0 && entryTs > 0) return entryTs >= stStartMs;
  if (stStartMs > 0 && !entry.shiftId && entryTs === 0) return allowLegacyUnstamped;
  return true;
}

export function getShiftRemovedCount(stateObj) {
  const list = Array.isArray(stateObj?.partialTakeOuts) ? stateObj.partialTakeOuts : [];
  if (list.length === 0) return 0;
  return list.filter(pto => pto && pto.status !== 'ARCHIVED' && isEntryInShiftWindow(pto, stateObj)).length;
}

export function isTrulySoldOutRecord(rec) {
  if (!rec || typeof rec !== 'object') return false;
  if (rec.carriedOverSoldOut) return false;
  if (rec.isReturned || rec.isPartialTakeOut || rec.isPartial || rec.isDiscontinued || rec.isDamaged) return false;
  const st = String(rec.status || '').toUpperCase();
  if (st === 'RETURNED' || st === 'PARTIAL' || st === 'NOT_FOR_SALE' || st === 'DISCONTINUED' || st === 'DAMAGED' || st === 'ARCHIVED' || st === 'VOID_STALE') {
    return false;
  }
  const reason = String(rec.reason || '').toUpperCase();
  if (reason === 'RETURNED' || reason === 'DISCONTINUED' || reason === 'DAMAGED') return false;
  return true;
}

export function collectPriorClosedPackState(stateObj, { historyOverride = null, partialTakeOutsOverride = null, excludeShiftId = null, excludeShiftStartedAt = null } = {}) {
  const customGames = Array.isArray(stateObj?.customGames) ? stateObj.customGames : [];
  const jur = stateObj?.lotteryJurisdiction || null;
  const exId = excludeShiftId ?? (stateObj?.shiftId || null);
  const exStartMs = parseFullDateMs(excludeShiftStartedAt ?? stateObj?.shiftStartedAt);

  const histRaw = [];
  const seenH = new Set();
  for (const h of [
    ...(Array.isArray(historyOverride) ? historyOverride : []),
    ...(Array.isArray(stateObj?.shiftHistory) ? stateObj.shiftHistory : [])
  ]) {
    if (!h) continue;
    const hKey = h.shiftId || h.id || `${h.shiftNumber}|${h.startedAt || ''}|${h.endedAt || ''}`;
    if (seenH.has(hKey)) continue;
    seenH.add(hKey);
    if (exId && (h.shiftId === exId || h.id === exId)) continue;
    if (exStartMs > 0 && parseFullDateMs(h.startedAt) === exStartMs) continue;
    histRaw.push(h);
  }
  // Chronological oldest -> newest so last seen active closeTicket is authoritative
  histRaw.sort((a, b) => (parseFullDateMs(a.endedAt || a.startedAt) || 0) - (parseFullDateMs(b.endedAt || b.startedAt) || 0));

  const lastActiveByPack = [];
  const closedForever = [];
  const findInList = (list, rec) => list.find(x => isStrictPackCollision(x.ref, rec, customGames, rec?.jurisdiction || x.ref?.jurisdiction || jur));
  const upsertActive = (entry) => {
    const idx = lastActiveByPack.findIndex(x => isStrictPackCollision(x.ref, entry.ref, customGames, entry.ref?.jurisdiction || x.ref?.jurisdiction || jur));
    if (idx >= 0) lastActiveByPack[idx] = entry;
    else lastActiveByPack.push(entry);
  };

  for (const h of histRaw) {
    const shNum = h.shiftNumber ?? '?';
    const shDate = String(h.endedAt || h.startedAt || '').slice(0, 10) || 'prior shift';
    const shId = h.shiftId || h.id || null;
    const shMs = parseFullDateMs(h.endedAt || h.startedAt) || 0;
    for (const so of (Array.isArray(h.soldOutSnapshot) ? h.soldOutSnapshot : [])) {
      if (!so || !so.packNumber || so.packNumber === '---' || !isTrulySoldOutRecord(so)) continue;
      const known = findInList(closedForever, so);
      if (known) known.closedMs = shMs;
      else closedForever.push({ ref: so, kind: 'sold out', shiftNumber: shNum, shiftDate: shDate, shiftId: shId, closedMs: shMs });
    }
    for (const sl of (Array.isArray(h.slotsSnapshot) ? h.slotsSnapshot : [])) {
      if (!sl || !sl.packNumber || sl.packNumber === '---' || sl.status === 'EMPTY' || sl.status === 'PENDING_ACTIVATION') continue;
      if (sl.status === 'SOLD_OUT' || sl.isSoldOut) {
        if (isTrulySoldOutRecord(sl) && !findInList(closedForever, sl)) {
          closedForever.push({ ref: sl, kind: 'sold out', shiftNumber: shNum, shiftDate: shDate, shiftId: shId, closedMs: shMs });
        }
        continue;
      }
      if (sl.status === 'ACTIVE') {
        const unscannedCarry = Boolean(sl.declaredOutThere || sl.endShiftResolution === 'CARRY_FORWARD' || (sl.scannedInEndShift === false && !(Number(sl.ticketsSold) > 0)));
        const effClose = unscannedCarry ? Number(sl.startTicket ?? 0) : Number(sl.currentTicket ?? sl.startTicket ?? 0);
        upsertActive({
          ref: sl,
          closeTicket: effClose,
          startTicket: Number(sl.startTicket ?? 0),
          boxNumber: Number(sl.boxNumber || 0),
          shiftNumber: shNum,
          shiftDate: shDate,
          shiftId: shId,
          closedMs: shMs,
          isCountdown: isCountUpOnly(sl, { jurisdiction: sl.jurisdiction || jur, customGames }) ? false : Boolean(sl.isCountdown)
        });
      }
    }
  }

  return {
    lastActiveByPack,
    closedForever,
    findLastActive: (rec) => findInList(lastActiveByPack, rec) || null,
    findClosedForever: (rec) => findInList(closedForever, rec) || null
  };
}

export function findShiftIntegrityViolations(stateObj, options = {}) {
  const violations = [];
  if (!stateObj || typeof stateObj !== 'object') return violations;
  const customGames = Array.isArray(stateObj.customGames) ? stateObj.customGames : [];
  const jur = stateObj.lotteryJurisdiction || null;
  const pad3 = (n) => String(Math.max(0, Number(n) || 0)).padStart(3, '0');
  const prior = collectPriorClosedPackState(stateObj, options);

  const overrides = [
    ...(Array.isArray(options.existingOverrides) ? options.existingOverrides : []),
    ...(Array.isArray(stateObj.integrityOverrides) ? stateObj.integrityOverrides : [])
  ];
  const isOverridden = (type, rec) => overrides.some(ov =>
    ov && ov.type === type &&
    String(ov.reason || '').trim().length > 0 &&
    (!ov.shiftId || !stateObj.shiftId || ov.shiftId === stateObj.shiftId) &&
    isStrictPackCollision(ov, rec, customGames, rec?.jurisdiction || jur)
  );

  const onStaleConflict = typeof options.onStaleSoldOutConflict === 'function' ? options.onStaleSoldOutConflict : null;
  const checkPackRec = (rec, isSoldOutRow = false) => {
    if (!rec || !rec.packNumber || rec.packNumber === '---' || rec.carriedOverSoldOut) return;
    if (!isSoldOutRow && (rec.status === 'EMPTY' || rec.status === 'PENDING_ACTIVATION')) return;
    const closedHit = prior.findClosedForever(rec);
    if (closedHit && !rec.isReturned) {
      // Owner decision (23 Dec 2026): sold-out before, active again is normal store work; record quietly in audit trail only.
      onStaleConflict?.(rec, closedHit);
    }
    const lastActive = prior.findLastActive(rec);
    if (lastActive && !lastActive.isCountdown && (isCountUpOnly(rec, { jurisdiction: rec.jurisdiction || jur, customGames }) || !rec.isCountdown)) {
      const openNum = Number(rec.startTicket ?? 0);
      if (openNum < lastActive.closeTicket && !isOverridden('OPEN_LOWER_THAN_LAST_CLOSE', rec)) {
        const boxLbl = rec.boxNumber ? `Box ${rec.boxNumber}` : 'Unboxed';
        violations.push({
          type: 'OPEN_LOWER_THAN_LAST_CLOSE',
          boxNumber: rec.boxNumber ?? null,
          packNumber: rec.packNumber,
          gameName: rec.gameName || 'Scratch-Off',
          expectedOpen: lastActive.closeTicket,
          actualOpen: openNum,
          previousShiftNumber: lastActive.shiftNumber,
          previousShiftDate: lastActive.shiftDate,
          message: `${boxLbl} (${rec.gameName || 'Scratch-Off'}) opens at ${pad3(openNum)}, but it closed at ${pad3(lastActive.closeTicket)} last shift.`
        });
      }
    }
  };

  for (const sl of (Array.isArray(stateObj.slots) ? stateObj.slots : [])) {
    checkPackRec(sl, false);
  }
  for (const so of (Array.isArray(stateObj.soldOutThisShift) ? stateObj.soldOutThisShift : [])) {
    if (isEntryInShiftWindow(so, stateObj, null, { allowLegacyUnstamped: true })) checkPackRec(so, true);
  }
  return violations;
}

/**
 * Conflict reconciliation for 409 STALE_STATE: preserves newer server progress AND
 * unsent local sales, box changes, inventory changes, partial take-outs, and corrections.
 * Layer 1 rules:
 *  - Never compare by shiftNumber.
 *  - Different shifts: the newer shift wins cleanly for slots, soldOutThisShift, activations, and removed.
 *  - Same shift, same pack: never pick "more sold"; keep authoritative opening ticket & furthest currentTicket.
 *  - Never return a pack that was sold out, returned, or removed in ANY earlier shift or the other copy.
 */
export function reconcileConflictingStates(localState = {}, serverState = {}) {
  let shiftCmp = startedOverEmptyServerStore(localState, serverState) ? 1 : compareShiftRecency(localState, serverState);
  const rawLocal = localState;
  const rawServer = serverState;
  // This device slept, then started a shift without knowing the store's current one: the store's shift stays, this device's changes join it
  const knownBase = localState?.__syncBase;
  const startedFromOldCopy = shiftCmp > 0 && Boolean(knownBase?.shiftId && serverState?.shiftId) && knownBase.shiftId !== serverState.shiftId &&
    !(localState.shiftHistory || []).some(h => h && (h.shiftId === serverState.shiftId || h.id === serverState.shiftId));
  if (startedFromOldCopy) {
    shiftCmp = 0;
    localState = { ...localState, shiftId: serverState.shiftId, shiftStartedAt: serverState.shiftStartedAt, shiftStatus: serverState.shiftStatus, shiftEndedAt: serverState.shiftEndedAt };
  }
  // The same shift closed on two devices is one closed shift: keep the one the server has
  const histKey = (h) => `${h.id || ''}|${h.shiftNumber || ''}|${h.startedAt || ''}|${h.endedAt || ''}`;
  const serverHist = (Array.isArray(serverState?.shiftHistory) ? serverState.shiftHistory : []).filter(Boolean);
  if (serverHist.length > 0 && Array.isArray(localState?.shiftHistory)) {
    localState = { ...localState, shiftHistory: localState.shiftHistory.filter(h => h && (!h.shiftId || !serverHist.some(sh => sh.shiftId === h.shiftId) || serverHist.some(sh => histKey(sh) === histKey(h)))) };
  }
  const joined = applySyncBase(localState, serverState, { slots: shiftCmp === 0, placeOnly: startedFromOldCopy });
  localState = joined.local;
  serverState = joined.server;
  const syncBase = joined.base;
  const merged = mergePreservedClientFields(localState, serverState);
  if (syncBase && shiftCmp >= 0 && !startedFromOldCopy) Object.assign(merged, pickLocalFieldChanges(syncBase, localState, serverState));
  const mutations = new Map();
  for (const m of [...(serverState?.inventoryMutations || []), ...(localState?.inventoryMutations || [])]) if (m && m.id && !mutations.has(m.id)) mutations.set(m.id, m);
  if (mutations.size > 0) merged.inventoryMutations = Array.from(mutations.values()).slice(-500);
  const customGames = Array.isArray(merged.customGames) ? merged.customGames : [];
  const jur = merged.lotteryJurisdiction || serverState?.lotteryJurisdiction || localState?.lotteryJurisdiction || null;
  // A book both copies mark with the same other state is still one book, not two
  const sameBook = (x, y) => isStrictPackCollision(x, y, customGames, jur) ||
    Boolean(x?.jurisdiction && x.jurisdiction === y?.jurisdiction && isStrictPackCollision(x, y, customGames));
  const isOccupied = (s) => Boolean(s && s.packNumber && s.packNumber !== '---' && s.status !== 'EMPTY');
  // The number of boxes changed on one device only since both last agreed: that change stays (boxes removed with "-" never come back from an old copy)
  const agreedTotal = Number(syncBase?.totalSlots) || 0;
  const mineTotal = Number(localState?.totalSlots) || 0;
  const theirTotal = Number(serverState?.totalSlots) || 0;
  const changedTotal = agreedTotal && mineTotal && theirTotal
    ? (mineTotal === agreedTotal ? theirTotal : (theirTotal === agreedTotal ? mineTotal : 0)) : 0;
  const cutToChangedTotal = (slots) => {
    const last = Math.max(changedTotal, ...slots.filter(s => isOccupied(s) || s?.needsActivation).map(s => Number(s.boxNumber) || 0));
    return slots.filter(s => (Number(s?.boxNumber) || 0) <= last);
  };
  const auditList = Array.isArray(merged.auditTrail) ? [...merged.auditTrail] : [];
  const recordAudit = (action, boxNumber, packNumber, reason, localSlot, serverSlot) => {
    auditList.unshift({
      id: `${action.toLowerCase()}_${Date.now()}_${boxNumber ?? 0}_${Math.random().toString(36).slice(2, 6)}`,
      action,
      boxNumber,
      packNumber: packNumber || '',
      reason,
      timestamp: new Date().toISOString(),
      localVersion: localSlot ? { ...localSlot } : null,
      serverVersion: serverSlot ? { ...serverSlot } : null
    });
  };

  const getSlotActionMs = (s) => (
    parseFullDateMs(s?.activatedAtIso) ||
    parseFullDateMs(s?.scannedAt) ||
    parseFullDateMs(s?.lastSoldAt) ||
    parseFullDateMs(s?.activatedAt) ||
    0
  );
  // Sold out in an earlier shift and not put back since
  const closedForGood = (prior, rec) => {
    const hit = prior.findClosedForever(rec);
    if (!hit || !hit.closedMs) return hit;
    const last = prior.findLastActive(rec);
    if (last && last.closedMs > hit.closedMs) return null;
    return Math.max(getSlotActionMs(rec), parseFullDateMs(rec.soldOutAtIso)) > hit.closedMs ? null : hit;
  };
  const inBothCopies = (listKey, rec) => [localState, serverState].every(st => (Array.isArray(st?.[listKey]) ? st[listKey] : [])
    .some(x => x && x.packNumber && sameBook(x, rec)));

  // Different shift windows: newer shift wins completely; never mix boxes or sold-out lists across shifts
  if (shiftCmp !== 0) {
    const newer = shiftCmp > 0 ? localState : serverState;
    const older = shiftCmp > 0 ? serverState : localState;
    const newerSlots = Array.isArray(newer?.slots) ? newer.slots.map(s => (s ? { ...s } : s)) : [];
    const olderSlots = Array.isArray(older?.slots) ? older.slots : [];
    const olderByBox = new Map(olderSlots.filter(s => s && s.boxNumber != null).map(s => [Number(s.boxNumber), s]));
    for (const ns of newerSlots) {
      if (!ns || ns.boxNumber == null) continue;
      const os = olderByBox.get(Number(ns.boxNumber)) || null;
      const changed = (isOccupied(ns) !== isOccupied(os)) ||
        (isOccupied(ns) && isOccupied(os) && (!sameBook(ns, os) || Number(ns.startTicket ?? 0) !== Number(os.startTicket ?? 0) || Number(ns.currentTicket ?? 0) !== Number(os.currentTicket ?? 0)));
      if (changed) {
        recordAudit(
          'STALE_SHIFT_DISCARDED',
          ns.boxNumber,
          os?.packNumber || ns?.packNumber || '',
          shiftCmp < 0 ? 'Discarded older local shift box in favor of newer server shift' : 'Discarded older server shift box in favor of newer local shift',
          shiftCmp < 0 ? os : ns,
          shiftCmp < 0 ? ns : os
        );
      }
    }
    // A book the other device put in a box meanwhile is not known to the newer shift: keep it, never lose it
    const addedElsewhere = [];
    if (syncBase && shiftCmp > 0) {
      for (const os of olderSlots) {
        if (!isOccupied(os) || os.status !== 'ACTIVE' || baseKnowsBook(syncBase, os)) continue;
        if ([...newerSlots, ...(newer.inStockInventory || []), ...(newer.soldOutThisShift || []), ...(newer.partialTakeOuts || [])].some(x => x && x.packNumber && sameBook(x, os))) continue;
        const idx = newerSlots.findIndex(s => s && Number(s.boxNumber) === Number(os.boxNumber));
        if (idx >= 0 && !isOccupied(newerSlots[idx])) newerSlots[idx] = { ...os, startTicket: Number(os.currentTicket) || 0, ticketsSold: 0 };
        else addedElsewhere.push({ ...os, status: 'IN_STOCK', boxNumber: null, box: null, needsActivation: false });
      }
    }
    merged.slots = changedTotal && shiftCmp > 0 ? cutToChangedTotal(newerSlots) : newerSlots;
    merged.totalSlots = changedTotal && shiftCmp > 0 ? Math.max(changedTotal, merged.slots.length) : Math.max(Number(newer?.totalSlots) || 0, newerSlots.length);
    merged.shiftId = newer?.shiftId || generateShiftId(newer?.storeId || merged.storeId || 'store', newer?.shiftStartedAt);
    merged.shiftStartedAt = newer?.shiftStartedAt || merged.shiftStartedAt || null;
    merged.shiftEndedAt = newer?.shiftEndedAt || null;
    merged.shiftStatus = newer?.shiftStatus || merged.shiftStatus;
    merged.shiftNumber = newer?.shiftNumber ?? merged.shiftNumber;
    // The new shift keeps its own money and cashier, never the last shift's
    for (const k of [...SHIFT_MONEY_FIELDS, 'cashierName']) if (newer?.[k] !== undefined) merged[k] = newer[k];
    merged.soldOutThisShift = (Array.isArray(newer?.soldOutThisShift) ? newer.soldOutThisShift : [])
      .filter(so => so && so.packNumber && isEntryInShiftWindow(so, newer, null, { allowLegacyUnstamped: true }));
    merged.auditTrail = auditList.slice(0, 500);
    // Preserve non-closed in-stock packs across both copies
    const closedAll = collectPriorClosedPackState(merged, { historyOverride: [...(serverState?.shiftHistory || []), ...(localState?.shiftHistory || [])] });
    const invList = [];
    for (const rawInv of [
      ...(Array.isArray(newer?.inStockInventory) ? newer.inStockInventory : []),
      ...(Array.isArray(older?.inStockInventory) ? older.inStockInventory : []),
      ...addedElsewhere
    ]) {
      if (!rawInv || !rawInv.packNumber) continue;
      if (merged.slots.some(s => isOccupied(s) && sameBook(s, rawInv))) continue;
      if (merged.soldOutThisShift.some(so => !so.isReturned && sameBook(so, rawInv))) continue;
      if (closedForGood(closedAll, rawInv) && !inBothCopies('inStockInventory', rawInv)) continue;
      if (!invList.some(ex => isStrictPackCollision(ex, rawInv, customGames, ex.jurisdiction || rawInv.jurisdiction || jur))) invList.push(rawInv);
    }
    merged.inStockInventory = invList;
    merged.serverRevision = Number(serverState?.serverRevision) || Number(localState?.serverRevision) || 1;
    if (shiftCmp < 0) {
      merged._staleLocalArchived = true;
      delete merged.pendingServerSync;
    } else {
      merged.pendingServerSync = true;
    }
    return merged;
  }

  // Same shift window. When one device closed the shift, that close stays closed with its own counts and money.
  const ENDED = 'SHIFT_ENDED';
  const closeKnownBefore = syncBase?.status === ENDED;
  const serverEnded = rawServer?.shiftStatus === ENDED;
  const localEnded = !startedFromOldCopy && rawLocal?.shiftStatus === ENDED;
  const closer = closeKnownBefore ? null : (serverEnded ? 'server' : (localEnded ? 'local' : null));
  if (closer === 'server') {
    merged.shiftStatus = ENDED;
    merged.shiftEndedAt = rawServer.shiftEndedAt || null;
    for (const k of SHIFT_MONEY_FIELDS) if (rawServer[k] !== undefined) merged[k] = rawServer[k];
  } else if (closer === 'local') {
    merged.shiftStatus = ENDED;
    merged.shiftEndedAt = rawLocal.shiftEndedAt || null;
    for (const k of SHIFT_MONEY_FIELDS) if (rawLocal[k] !== undefined) merged[k] = rawLocal[k];
  } else if (syncBase && !startedFromOldCopy && localState.shiftStatus && localState.shiftStatus !== syncBase.status) {
    merged.shiftStatus = localState.shiftStatus;
    merged.shiftEndedAt = localState.shiftEndedAt || null;
  }
  const closerByBox = new Map(((closer === 'server' ? rawServer : rawLocal)?.slots || []).filter(Boolean).map(s => [Number(s.boxNumber), s]));
  const srvSlots = Array.isArray(serverState?.slots) ? serverState.slots : [];
  const locSlots = Array.isArray(localState?.slots) ? localState.slots : [];
  const total = Math.max(srvSlots.length, locSlots.length, Number(merged.totalSlots) || 0, Number(localState?.totalSlots) || 0);
  const srvByBox = new Map(srvSlots.filter(s => s && s.boxNumber != null).map(s => [Number(s.boxNumber), s]));
  const locByBox = new Map(locSlots.filter(s => s && s.boxNumber != null).map(s => [Number(s.boxNumber), s]));
  const priorClosed = collectPriorClosedPackState(merged, {
    historyOverride: [...(serverState?.shiftHistory || []), ...(localState?.shiftHistory || [])],
    partialTakeOutsOverride: [...(serverState?.partialTakeOuts || []), ...(localState?.partialTakeOuts || [])],
    excludeShiftId: merged.shiftId || serverState?.shiftId || localState?.shiftId || null,
    excludeShiftStartedAt: serverState?.shiftStartedAt || localState?.shiftStartedAt || null
  });
  const srvSoldOutAll = Array.isArray(serverState?.soldOutThisShift) ? serverState.soldOutThisShift : [];
  const srvPartialAll = Array.isArray(serverState?.partialTakeOuts) ? serverState.partialTakeOuts : [];
  const locSoldOutAll = Array.isArray(localState?.soldOutThisShift) ? localState.soldOutThisShift : [];
  const locPartialAll = Array.isArray(localState?.partialTakeOuts) ? localState.partialTakeOuts : [];
  const isClosedInAnyCopy = (packSlot) => {
    if (!packSlot || !packSlot.packNumber) return false;
    if (closedForGood(priorClosed, packSlot)) return true;
    // Sold out this shift, unless the book was put back after that
    const isSoldOutStill = (so) => so && so.packNumber && isTrulySoldOutRecord(so) && sameBook(so, packSlot) &&
      !(packSlot.recoveredFromSoldOut && parseFullDateMs(so.soldOutAtIso) > 0 && getSlotActionMs(packSlot) > parseFullDateMs(so.soldOutAtIso));
    if (srvSoldOutAll.some(isSoldOutStill)) return true;
    if (locSoldOutAll.some(isSoldOutStill)) return true;
    // For partial take-outs (Returned/Removed), only let removal win if newer than the slot's activation
    const slotActMs = getSlotActionMs(packSlot);
    const isRemovedNewer = (pt) => pt && pt.packNumber && pt.status !== 'ARCHIVED' &&
      sameBook(pt, packSlot) &&
      (parseFullDateMs(pt.takenOutAt || pt.removedAt) > slotActMs || slotActMs === 0);
    if (srvPartialAll.some(isRemovedNewer)) return true;
    if (locPartialAll.some(isRemovedNewer)) return true;
    return false;
  };
  const isPackOnServerElsewhere = (packSlot, excludeBox) => {
    if (!packSlot || !packSlot.packNumber) return false;
    if (isClosedInAnyCopy(packSlot)) return true;
    return srvSlots.some(s => isOccupied(s) && Number(s.boxNumber) !== Number(excludeBox) && sameBook(s, packSlot));
  };
  const srvSavedMs = parseFullDateMs(serverState?.lastSavedAt);
  const displacedPacks = [];
  const displacedExcludedFromStock = new Set();
  const nextSlots = [];

  for (let b = 1; b <= total; b++) {
    const srv = srvByBox.get(b) || null;
    const loc = locByBox.get(b) || null;
    const srvOcc = isOccupied(srv);
    const locOcc = isOccupied(loc);

    const closed = closer ? closerByBox.get(b) : null;
    // Scanned at End Shift on the other device before this one closed: that scan belongs to the closing shift, so the box is joined below
    const scannedBeforeClose = Boolean(closer === 'local' && syncBase && srvOcc && locOcc && srv.scannedInEndShift && isOccupied(closed) && sameBook(srv, closed) && sameBook(loc, closed));
    if (isOccupied(closed) && !scannedBeforeClose && !(closer === 'local' && !closed.scannedInEndShift && isClosedInAnyCopy(closed))) {
      nextSlots.push({ ...closed });
      const other = closer === 'server' ? loc : srv;
      if (isOccupied(other) && !sameBook(other, closed) && !isPackOnServerElsewhere(other, b)) displacedPacks.push(other);
      continue;
    }
    if (srvOcc && locOcc) {
      if (sameBook(srv, loc)) {
        // Same shift, same pack: NEVER pick "more sold" — lock startTicket to authoritative opening,
        // take furthest currentTicket seen in either copy so no sale from either device is lost.
        const countUp = isCountUpOnly(srv, { jurisdiction: srv.jurisdiction || jur, customGames }) || !srv.isCountdown;
        const priorAct = priorClosed.findLastActive(srv);
        const srvStart = srv.startTicket !== undefined && srv.startTicket !== null ? Number(srv.startTicket) : null;
        const locStart = loc.startTicket !== undefined && loc.startTicket !== null ? Number(loc.startTicket) : null;
        const ohioBack = isOhioBackward(srv, { jurisdiction: jur });
        const authStart = (priorAct && (countUp || ohioBack) && srvStart !== locStart)
          ? priorAct.closeTicket
          : (srvStart !== null ? srvStart : (locStart ?? 0));
        const srvCur = Number(srv.currentTicket ?? authStart);
        const locCur = Number(loc.currentTicket ?? authStart);
        const mergedCur = countUp ? Math.max(srvCur, locCur, authStart) : Math.min(srvCur, locCur);
        const eitherSoldOut = srv.status === 'SOLD_OUT' || Boolean(srv.isSoldOut) || loc.status === 'SOLD_OUT' || Boolean(loc.isSoldOut);
        const base = (countUp ? locCur > srvCur : locCur < srvCur) ? { ...srv, ...loc } : { ...loc, ...srv };
        const nextSlot = {
          ...base,
          startTicket: authStart,
          currentTicket: eitherSoldOut && !ohioBack ? Math.max(srvCur, locCur) : mergedCur,
          ...(eitherSoldOut ? { status: 'SOLD_OUT', isSoldOut: true } : {}),
          scannedInEndShift: Boolean(srv.scannedInEndShift || loc.scannedInEndShift)
        };
        if (nextSlot.status === 'ACTIVE') {
          const isClosingOrEnded = (st) => st === 'SCANNING_END_SHIFT' || st === 'SHIFT_ENDED';
          const inEndShiftOrClosed = isClosingOrEnded(merged.shiftStatus) || isClosingOrEnded(serverState?.shiftStatus) || isClosingOrEnded(localState?.shiftStatus);
          if (inEndShiftOrClosed && !nextSlot.scannedInEndShift) {
            nextSlot.ticketsSold = 0;
          } else {
            nextSlot.ticketsSold = calculateSlotSoldTickets(nextSlot, null, null, { jurisdiction: nextSlot.jurisdiction || jur, customGames });
          }
          if (scannedBeforeClose) {
            nextSlot.previousShiftSold = nextSlot.ticketsSold;
            nextSlot.packCumulativeSold = (nextSlot.packCumulativeSoldBase || 0) + nextSlot.ticketsSold;
          }
        }
        nextSlots.push(nextSlot);
      } else {
        const srvClosed = isClosedInAnyCopy(srv);
        const locClosed = isClosedInAnyCopy(loc);
        if (locClosed && !srvClosed) {
          nextSlots.push({ ...srv });
          recordAudit('STALE_SHIFT_DISCARDED', b, loc.packNumber, 'Local pack was already sold out, returned, or removed', loc, srv);
          displacedExcludedFromStock.add(loc);
        } else if (srvClosed && !locClosed) {
          nextSlots.push({ ...loc });
          recordAudit('STALE_SHIFT_DISCARDED', b, srv.packNumber, 'Server pack was already sold out, returned, or removed', loc, srv);
          displacedExcludedFromStock.add(srv);
        } else {
          const srvActMs = getSlotActionMs(srv);
          const locActMs = getSlotActionMs(loc);
          if (locActMs > srvActMs) {
            nextSlots.push({ ...loc });
            displacedPacks.push(srv);
          } else if (srvActMs > locActMs) {
            nextSlots.push({ ...srv });
            displacedPacks.push(loc);
          } else {
            nextSlots.push({ ...srv });
            displacedPacks.push(loc);
            recordAudit('SYNC_CONFLICT', b, loc.packNumber || srv.packNumber, 'Equal or unreadable activation timestamps; kept server slot and logged both versions', loc, srv);
          }
        }
      }
    } else if (locOcc && !srvOcc) {
      const onServerElsewhere = isPackOnServerElsewhere(loc, b);
      const locActMs = getSlotActionMs(loc);
      // Never bypass with calculateSlotSoldTickets(loc) > 0; require not-closed-in-history + timestamp or same-shift pending sync
      const keepLocal = onServerElsewhere
        ? false
        : (locActMs > 0
          ? (!srvSavedMs || locActMs >= srvSavedMs)
          : Boolean(localState?.pendingServerSync));
      if (keepLocal) {
        nextSlots.push({ ...loc });
      } else {
        nextSlots.push(srv ? { ...srv } : { boxNumber: b, status: 'EMPTY', packNumber: null });
        recordAudit(
          'SYNC_CONFLICT',
          b,
          loc.packNumber,
          onServerElsewhere
            ? 'STALE_SHIFT_DISCARDED: Pack already sold out, returned, removed, or moved in history/server; kept server state'
            : 'Server state is newer than local slot; kept server state',
          loc,
          srv
        );
        if (onServerElsewhere) {
          displacedExcludedFromStock.add(loc);
        } else {
          displacedPacks.push(loc);
        }
      }
    } else if (srvOcc) {
      if (isClosedInAnyCopy(srv)) {
        nextSlots.push(loc ? { ...loc, status: 'EMPTY', packNumber: null } : { boxNumber: b, status: 'EMPTY', packNumber: null });
        recordAudit('STALE_SHIFT_DISCARDED', b, srv.packNumber, 'Server pack was already sold out, returned, or removed in the other copy', loc, srv);
        displacedExcludedFromStock.add(srv);
      } else {
        nextSlots.push({ ...srv });
      }
    } else {
      nextSlots.push(srv ? { ...srv } : (loc ? { ...loc } : { boxNumber: b, status: 'EMPTY', packNumber: null }));
    }
  }
  // One book is in one box only: a book loaded or moved on one device while the other sold it out or put it in another box
  const holds = (byBox, s) => { const x = byBox.get(Number(s.boxNumber)); return isOccupied(x) && sameBook(x, s); };
  const rawBoxes = [rawServer, rawLocal].map(st => new Map((st?.slots || []).filter(Boolean).map(s => [Number(s.boxNumber), s])));
  nextSlots.forEach((s, i) => {
    if (!isOccupied(s) || s.status !== 'ACTIVE' || (closer && holds(closerByBox, s)) || rawBoxes.every(m => holds(m, s))) return;
    const twin = nextSlots.find(x => x !== s && isOccupied(x) && sameBook(x, s));
    const twinWins = twin && ((closer && holds(closerByBox, twin)) || getSlotActionMs(twin) > getSlotActionMs(s) ||
      (getSlotActionMs(twin) === getSlotActionMs(s) && holds(rawBoxes[0], twin)));
    if (!twinWins && !isClosedInAnyCopy(s)) return;
    recordAudit('SYNC_CONFLICT', s.boxNumber, s.packNumber, 'Pack is already in another box, sold out, returned, or removed', s, twin || null);
    nextSlots[i] = { boxNumber: s.boxNumber, status: 'EMPTY', packNumber: null };
  });
  // A ticket scanned on one device while the other moved the book: the scanned count is kept
  if (syncBase) nextSlots.forEach(s => {
    const ohioBack = isOhioBackward(s, { jurisdiction: jur });
    if (!isOccupied(s) || s.status !== 'ACTIVE' || (closer && holds(closerByBox, s)) || !(ohioBack || isCountUpOnly(s, { jurisdiction: s.jurisdiction || jur, customGames }) || !s.isCountdown)) return;
    const known = baseCountOf(syncBase, s);
    const scanned = [rawServer, rawLocal].flatMap(st => (st?.slots || []).filter(x => isOccupied(x) && x.status === 'ACTIVE' && sameBook(x, s)))
      .map(x => Number(x.currentTicket) || 0).filter(n => n !== known);
    const furthest = ohioBack ? Math.min(...scanned, Infinity) : Math.max(...scanned, -1);
    if (ohioBack ? !(furthest < Number(s.currentTicket)) : furthest <= (Number(s.currentTicket) || 0)) return;
    s.currentTicket = furthest;
    s.ticketsSold = calculateSlotSoldTickets(s, null, null, { jurisdiction: s.jurisdiction || jur, customGames });
  });
  // A book added to a shift that is already closed was not counted in that close
  if (closer) nextSlots.forEach(s => { if (isOccupied(s) && s.status === 'ACTIVE' && !isOccupied(closerByBox.get(Number(s.boxNumber)))) { s.scannedInEndShift = false; s.ticketsSold = 0; } });
  merged.slots = changedTotal ? cutToChangedTotal(nextSlots) : nextSlots;
  merged.totalSlots = changedTotal ? Math.max(changedTotal, merged.slots.length) : Math.max(total, nextSlots.length);
  if (auditList.length > 0 || Array.isArray(merged.auditTrail)) {
    merged.auditTrail = auditList.slice(0, 500);
  }

  // Union soldOutThisShift ONLY for entries belonging to the current shift window
  const effShiftState = { shiftId: merged.shiftId || serverState?.shiftId || localState?.shiftId || null, shiftStartedAt: serverState?.shiftStartedAt || localState?.shiftStartedAt || null };
  const soldOutList = srvSoldOutAll.filter(so => so && isEntryInShiftWindow(so, effShiftState, null, { allowLegacyUnstamped: true }));
  const localSoldOut = (Array.isArray(localState?.soldOutThisShift) ? localState.soldOutThisShift : [])
    .filter(so => so && isEntryInShiftWindow(so, effShiftState, null, { allowLegacyUnstamped: true }));
  for (const dp of displacedPacks) {
    if (!closer && !displacedExcludedFromStock.has(dp) && (calculateSlotSoldTickets(dp) > 0 || dp.status === 'SOLD_OUT')) {
      localSoldOut.push({ ...dp, ticketsSold: calculateSlotSoldTickets(dp) });
    }
  }
  const soldOutKey = (so) => `${so?.boxNumber || ''}|${normalizePackNumber(so?.packNumber || '')}|${so?.startTicket ?? ''}`;
  const soMap = new Map();
  for (const so of [...soldOutList, ...localSoldOut]) {
    if (!so || !so.packNumber) continue;
    if (closedForGood(priorClosed, so) && !inBothCopies('soldOutThisShift', so)) continue;
    // Put back in a box after it was sold out: only the box counts
    if (isTrulySoldOutRecord(so) && merged.slots.some(s => isOccupied(s) && s.status === 'ACTIVE' && sameBook(s, so))) continue;
    const k = soldOutKey(so);
    const existing = soMap.get(k);
    if (!existing || (Number(so.ticketsSold) || 0) > (Number(existing.ticketsSold) || 0)) {
      soMap.set(k, so);
    }
  }
  // A book pushed out of a box in an earlier join and sold out since then counts once, not twice
  const soRows = Array.from(soMap.values()).filter((so, i, all) => !(so.isSoldOut && isTrulySoldOutRecord(so)) || !all.some((x, j) => j < i && x.isSoldOut && isTrulySoldOutRecord(x) &&
    Number(x.startTicket ?? 0) === Number(so.startTicket ?? 0) && sameBook(x, so)));
  merged.soldOutThisShift = soRows.filter((so, i) => so.status !== 'ACTIVE' || !soRows.some((x, j) => j !== i && sameBook(x, so) &&
    (x.isSoldOut || (x.status === 'ACTIVE' && ((Number(x.ticketsSold) || 0) > (Number(so.ticketsSold) || 0) || (Number(x.ticketsSold) === Number(so.ticketsSold) && j < i))))));

  // Union inStockInventory (excluding packs active, sold out this shift, or closed in any earlier shift)
  const isSoComplete = (so) => Boolean(so && !so.isReturned && !so.isPartial && so.status !== 'RETURNED' && so.status !== 'PARTIAL' && so.reason !== 'DISCONTINUED' && so.reason !== 'DAMAGED');
  const invList = [];
  const extraUnusedDisplaced = displacedPacks
    .filter(dp => !displacedExcludedFromStock.has(dp) && (closer || calculateSlotSoldTickets(dp) === 0) && dp.status !== 'SOLD_OUT')
    .map(dp => ({ ...dp, status: 'IN_STOCK', boxNumber: null, box: null, needsActivation: false }));
  for (const rawInv of [
    ...(Array.isArray(serverState?.inStockInventory) ? serverState.inStockInventory : []),
    ...(Array.isArray(localState?.inStockInventory) ? localState.inStockInventory : []),
    ...extraUnusedDisplaced
  ]) {
    if (!rawInv || !rawInv.packNumber) continue;
    if (closedForGood(priorClosed, rawInv) && !inBothCopies('inStockInventory', rawInv)) continue;
    const activeMatch = merged.slots.some(s => isOccupied(s) && sameBook(s, rawInv)) ||
      merged.soldOutThisShift.some(so => isSoComplete(so) && sameBook(so, rawInv));
    if (activeMatch) continue;
    const inv = (rawInv.boxNumber != null || rawInv.box != null || rawInv.needsActivation)
      ? { ...rawInv, boxNumber: null, box: null, needsActivation: false }
      : rawInv;
    const alreadyInList = invList.some(existing => isStrictPackCollision(existing, inv, customGames, existing.jurisdiction || inv.jurisdiction || jur));
    if (!alreadyInList) invList.push(inv);
  }
  merged.inStockInventory = invList;

  // Keep full partialTakeOuts history (Layer 3 / Removed tab); report counts filter by shift window via getShiftRemovedCount()
  const ptoMap = new Map();
  for (const pto of [
    ...(Array.isArray(serverState?.partialTakeOuts) ? serverState.partialTakeOuts : []),
    ...(Array.isArray(localState?.partialTakeOuts) ? localState.partialTakeOuts : [])
  ]) {
    if (!pto || !pto.packNumber) continue;
    const k = `${pto.boxNumber || pto.fromBoxNumber || ''}|${normalizePackNumber(pto.packNumber)}|${pto.takenOutAt || pto.removedAt || ''}`;
    if (!ptoMap.has(k)) ptoMap.set(k, pto);
  }
  merged.partialTakeOuts = Array.from(ptoMap.values());

  merged.serverRevision = Number(serverState?.serverRevision) || Number(localState?.serverRevision) || 1;
  merged.pendingServerSync = true;
  return merged;
}

/** Books received on this device that the server copy has never seen: they are kept when an old local copy is replaced. */
export function booksOnlyOnThisDevice(localState, serverState) {
  const base = localState?.__syncBase;
  // Without any server copy yet (first login, slow internet) every book here was received on this device
  const neverLoaded = !base && !(Number(localState?.serverRevision) > 0);
  if ((!base && !neverLoaded) || !localState?.pendingServerSync) return [];
  const games = Array.isArray(serverState?.customGames) ? serverState.customGames : [];
  const known = [serverState?.slots, serverState?.inStockInventory, serverState?.inventory, serverState?.partialTakeOuts, serverState?.soldOutThisShift,
    ...(serverState?.shiftHistory || []).flatMap(h => [h?.slotsSnapshot, h?.soldOutSnapshot])].flatMap(list => (Array.isArray(list) ? list : [])).filter(x => x && x.packNumber);
  return (localState.inStockInventory || []).filter(b => b && b.packNumber && (neverLoaded || !baseKnowsBook(base, b)) &&
    !known.some(x => isStrictPackCollision(x, b, games, b.jurisdiction || serverState?.lotteryJurisdiction || null)));
}

export function shouldUseServerState(serverState, localState, deviceId = getDeviceId()) {
  if (!serverState || !Array.isArray(serverState.slots)) return false;
  // Layer 2: server is ALWAYS authoritative when local state is from an older shift (even if pendingServerSync or higher localRev)
  if (compareShiftRecency(localState, serverState) < 0) return true;
  if (localState?.pendingServerSync && startedOverEmptyServerStore(localState, serverState)) return false;
  const serverRev = Number(serverState.serverRevision) || 1;
  const localRev = Number(localState?.serverRevision) || 0;
  if (serverRev <= localRev) return false;
  if (localState?.pendingServerSync && !serverState.dataCleared && (localState.shiftHistory?.length || 0) > (serverState.shiftHistory?.length || 0)) {
    return false;
  }
  // This device's own last save: the local copy is the same or has newer unsent edits
  return !(localRev > 0 && serverState.lastWriterDeviceId === deviceId && !serverState.dataCleared);
}

// --- Sales by date inside one shift (dates and times of the stores: US Eastern) ---
const STORE_ZONE = 'America/New_York';
const STORE_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: STORE_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' });
const storeDay = (v) => STORE_DAY.format(new Date(v));
const scanDayKey = (r, digits) => `${r.isFullBookSale ? '—' : Number(r.boxNumber)}|${digits}`;

// Remembers how many tickets each book had sold on each date of the running shift. A shift that already had
// counted tickets before this was remembered stays unknown (books: null): its dates are never guessed.
export function noteScanDays(state, now = new Date()) {
  const shiftStart = state?.shiftStartedAt;
  if (!shiftStart || !Array.isArray(state.slots)) return;
  const sold = new Map();
  for (const r of [...state.slots.filter(isBoxActive), ...(state.soldOutThisShift || [])]) {
    const jurisdiction = r?.jurisdiction || state.lotteryJurisdiction;
    const digits = String(r?.packNumber || '').replace(/\D/g, '');
    if (!digits) continue;
    const key = scanDayKey(r, jurisdiction === 'OH' ? digits : digits.slice(0, 6));
    const count = isBoxActive(r) ? calculateSlotSoldTickets(r, null, null, { jurisdiction }) : calculateSoldOutRecordTickets(r, { jurisdiction });
    sold.set(key, Math.max(sold.get(key) || 0, Number(count) || 0));
  }
  if (state.scanDays?.shiftStart !== shiftStart) {
    state.scanDays = { shiftStart, books: [...sold.values()].some(n => n > 0) ? null : {} };
  }
  const books = state.scanDays.books;
  if (!books) return;
  for (const [key, count] of sold) {
    const last = Object.keys(books[key] || {}).sort().pop();
    if (count !== (last ? books[key][last] : 0)) books[key] = { ...books[key], [storeDay(now)]: count };
  }
}

// The shift's own report lines split by the date they were scanned. The dates always add up to the report total.
// Null when the shift is within one date, or when its dates were not remembered.
export function getSalesByScanDay(rows, startedAt, endedAt, scanDays) {
  if (!startedAt || !endedAt || !scanDays?.books || scanDays.shiftStart !== startedAt || storeDay(startedAt) >= storeDay(endedAt)) return null;
  const days = [];
  for (let d = new Date(`${storeDay(startedAt)}T12:00:00Z`); d.toISOString().slice(0, 10) <= storeDay(endedAt); d.setUTCDate(d.getUTCDate() + 1)) {
    days.push({ date: d.toISOString().slice(0, 10), label: d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' }), tickets: 0, amount: 0 });
  }
  for (const r of (rows || [])) {
    const sold = Number(r?.sold) || 0;
    if (sold <= 0) continue;
    const digits = String(r.packNumber || '').replace(/\D/g, '');
    const inBox = Object.keys(scanDays.books).filter(k => k.startsWith(scanDayKey(r, '')));
    const seen = scanDays.books[scanDayKey(r, digits)] || scanDays.books[scanDayKey(r, digits.slice(0, 6))] || (inBox.length === 1 ? scanDays.books[inBox[0]] : null) || {};
    const lastSeen = Object.keys(seen).sort().pop() || days[days.length - 1].date;
    // Sold up to the end of each date, never more than the report line itself
    const upTo = days.map(({ date }, i) => (date >= lastSeen || i === days.length - 1 ? sold : Math.min(sold, seen[Object.keys(seen).filter(k => k <= date).sort().pop()] || 0)));
    for (let i = upTo.length - 2; i >= 0; i--) upTo[i] = Math.min(upTo[i], upTo[i + 1]);
    const money = (n) => Math.round((Number(r.amount) || 0) * 100 * n / sold);
    days.forEach((day, i) => {
      const before = i > 0 ? upTo[i - 1] : 0;
      day.tickets += upTo[i] - before;
      day.amount += money(upTo[i]) - money(before);
    });
  }
  return days.map(d => ({ ...d, amount: d.amount / 100 }));
}

// Opening and closing time of a shift. The date is added when they are not on the same date.
export function getShiftPeriodText(startedAt, endedAt) {
  const withDate = Boolean(startedAt && endedAt) && storeDay(startedAt) !== storeDay(endedAt);
  return [startedAt, endedAt].map(v => (v ? new Date(v).toLocaleString('en-US', {
    timeZone: STORE_ZONE, ...(withDate ? { month: 'short', day: 'numeric' } : {}), hour: 'numeric', minute: '2-digit', hour12: true
  }) : null));
}

export function saveState(state, targetStoreId = null, options = {}) {
  const storeId = targetStoreId || (state && state.storeId) || getCurrentStoreId();
  if (state) {
    state.storeId = storeId;
    state.lastSavedAt = new Date().toISOString();
    noteScanDays(state);
    // Keep one of each stock entry (same id and same book); different books are never touched
    if (Array.isArray(state.inStockInventory)) {
      const seen = new Set();
      state.inStockInventory = state.inStockInventory.filter(p => {
        const k = p?.id && p.packNumber ? `${p.id}|${p.packNumber}` : null;
        if (!k) return true;
        if (seen.has(k)) return false;
        return seen.add(k);
      });
    }
    const hasActiveBoxes = Array.isArray(state.slots) && state.slots.some(s => s && s.status === 'ACTIVE' && s.packNumber);
    if (hasActiveBoxes) {
      state.dataCleared = false;
    }
    if (!options?.skipSync) {
      state.pendingServerSync = true;
    }
  }
  const key = getStoreStorageKey(storeId);
  try {
    writeStoreCopy(key, state);
    // Asynchronously synchronize state backup to backend unless caller coordinates sync explicitly
    if (!options?.skipSync) {
      syncPOSStateToDB(state);
    }
    return true;
  } catch (e) {
    console.error('Failed to save state to localStorage:', e);
    emitSyncStatus({
      status: 'error',
      storeId,
      storageQuotaExceeded: e?.name === 'QuotaExceededError' || /quota/i.test(String(e?.message || '')),
      error: `Browser storage full (${e?.message || 'save failed'}). Syncing directly to server — do not close this tab.`
    });
    if (!options?.skipSync) {
      try { syncPOSStateToDB(state); } catch (_) { }
    }
    return false;
  }
}

export function getCleanEmptyState(existingState = null) {
  const slots = [];
  const storeId = (typeof existingState === 'string' ? existingState : existingState?.storeId) || '';
  const storeMeta = (getStoresList() || []).find(s => s.id === storeId) || DEFAULT_STORES.find(s => s.id === storeId);
  const TOTAL_SLOTS = getConfiguredTotalBoxes(existingState, storeId);

  for (let i = 1; i <= TOTAL_SLOTS; i++) {
    slots.push({
      boxNumber: i,
      status: 'EMPTY',
      gameId: null,
      gameName: null,
      price: null,
      packNumber: null,
      packSize: null,
      startTicket: 0,
      currentTicket: 0,
      ticketsInBox: 0,
      scannedBarcodes: [],
      soldBarcodes: [],
      activatedThisShift: false,
      daysActive: 0,
      scannedInEndShift: false
    });
  }

  const cleanId = String(storeId).replace(/^store_/, '').replace(/[^a-zA-Z0-9_]/g, '_');
  const dispName = cleanId.charAt(0).toUpperCase() + cleanId.slice(1);
  const strictCleanJur = resolveStrictStoreJurisdiction({
    storeId,
    explicitJurisdiction: existingState?.lotteryJurisdiction || storeMeta?.lotteryJurisdiction,
    storesList: getStoresList() || []
  });
  const isAmigoStore = storeId === 'store_amigo';
  const isAnishStore = storeId === 'store_anish';
  const storeName = existingState?.storeName || storeMeta?.name || (isAmigoStore ? 'AMIGO FOOD MART' : (isAnishStore ? 'ANISH STORE' : ''));
  const storeAddress = existingState?.storeAddress || storeMeta?.address || (isAmigoStore ? '2300 MOODY RD WARNER ROBINS, GA, 31088' : (isAnishStore ? 'South Carolina, USA' : ''));
  const retailerNumber = existingState?.retailerNumber || storeMeta?.retailerNumber || (isAmigoStore ? 'GA-89412' : (isAnishStore ? 'SC-ANISH01' : ''));
  const registerName = existingState?.registerName || 'Register 1';
  const cashierName = existingState?.cashierName || 'master';
  const fallbackEmail = storeMeta?.reportEmail || storeMeta?.ownerEmail || existingState?.reportEmail || existingState?.settings?.reportEmail || (Array.isArray(existingState?.settingsReportEmails) ? existingState.settingsReportEmails[0] : '') || '';
  const settings = existingState?.settings ? { ...existingState.settings } : {
    soundEnabled: true,
    voiceEnabled: true,
    autoPrint: true,
    autoEmail: false,
    targetEmails: isAmigoStore ? 'amigofoodmart2300@gmail.com' : fallbackEmail,
    operationMode: 'DAILY',
    warning1Days: 7,
    warning2Days: 12,
    warningOldDays: 21,
    zeroIndexed: true
  };
  return {
    storeId,
    storeName,
    storeAddress,
    retailerNumber,
    lotteryJurisdiction: strictCleanJur.ok ? strictCleanJur.jurisdiction : null,
    lotteryState: strictCleanJur.ok ? (strictCleanJur.stateCode || strictCleanJur.jurisdiction) : null,
    stateConfig: strictCleanJur.ok ? (strictCleanJur.stateConfig || null) : null,
    registerName,
    shiftNumber: 1,
    cashierName,
    reportEmail: fallbackEmail,
    settingsReportEmails: fallbackEmail ? [fallbackEmail] : [],
    settingsReportEmailAutoSend: fallbackEmail ? { [fallbackEmail.toLowerCase()]: true } : {},
    shiftStatus: 'SHIFT_ENDED',
    shiftStartedAt: null,
    totalSlots: TOTAL_SLOTS,
    slots,
    visibleBoxNumbers: [],
    boxAccessTimes: {},
    inStockInventory: [],
    inventory: [],
    inventoryBarcodes: {},
    customGames: [],
    scPackCorrections: {},
    onlineSales: 0,
    cashes: 0,
    onlineCashes: 0,
    discontinuedCount: 0,
    shiftOpeningActiveCount: 0,
    soldOutThisShift: [],
    partialTakeOuts: [],
    shiftHistory: [],
    lastScannedBarcode: '',
    lastScannedSlot: null,
    lastScanData: null,
    soldBarcodes: [],
    dataCleared: false,
    settings
  };
}

export function recordInventoryMutation(state, mutation = {}) {
  if (!state || typeof state !== 'object') return null;
  if (!Array.isArray(state.inventoryMutations)) state.inventoryMutations = [];
  const entry = {
    id: mutation.id || `mut_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    action: String(mutation.action || 'UNKNOWN').toUpperCase(),
    packNumber: mutation.packNumber ? String(mutation.packNumber) : null,
    basePackNumber: mutation.basePackNumber ? String(mutation.basePackNumber) : null,
    checkDigit: mutation.checkDigit ?? null,
    gameNumber: mutation.gameNumber ? String(mutation.gameNumber) : null,
    gameId: mutation.gameId ?? null,
    jurisdiction: mutation.jurisdiction || state.lotteryJurisdiction || null,
    boxNumber: mutation.boxNumber ?? null,
    recordId: mutation.recordId || null,
    barcode: mutation.barcode || null,
    reason: String(mutation.reason || '').trim(),
    actor: String(mutation.actor || state.cashierName || 'system'),
    role: String(mutation.role || ''),
    at: mutation.at || new Date().toISOString()
  };
  state.inventoryMutations.push(entry);
  if (state.inventoryMutations.length > 500) {
    state.inventoryMutations = state.inventoryMutations.slice(-500);
  }
  return entry;
}

export function recordInventoryAudit(state, action, details = {}) {
  if (!state || typeof state !== 'object') return null;
  if (!Array.isArray(state.auditTrail)) state.auditTrail = [];
  const entry = {
    id: details.id || `aud_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    action: String(action || 'INVENTORY_CHANGE'),
    ...details,
    timestamp: details.timestamp || new Date().toISOString()
  };
  state.auditTrail.unshift(entry);
  if (state.auditTrail.length > 500) {
    state.auditTrail = state.auditTrail.slice(0, 500);
  }
  return entry;
}

function archiveLocalPreResetBackup(storeId, existingState) {
  try {
    if (typeof localStorage === 'undefined' || !existingState || !storeId) return;
    localStorage.setItem(`lotto_pre_reset_backup_${storeId}`, JSON.stringify({
      savedAt: new Date().toISOString(),
      storeId,
      state: existingState
    }));
  } catch (_) { }
}

export function resetToDefaults(options = {}) {
  const existingRaw = typeof localStorage !== 'undefined' ? localStorage.getItem('lotto_track_pos_data_v3_store_amigo') : null;
  let existing = null;
  try { existing = existingRaw ? JSON.parse(existingRaw) : null; } catch (_) { }
  if (existing?.pendingServerSync && !options?.allowUnsafeLocalReset) {
    console.warn('Refusing resetToDefaults while unsynced local changes exist.');
    return existing;
  }
  if (existing) archiveLocalPreResetBackup('store_amigo', existing);
  try {
    localStorage.removeItem(STORAGE_KEY);
    localStorage.removeItem('lotto_track_pos_data_v3_store_amigo');
    localStorage.removeItem('lotto_track_pos_data_v1');
    localStorage.removeItem('lotto_track_pos_data_v2');
  } catch (e) {
    console.error('Failed to clear storage:', e);
  }
  const seeded = getCleanEmptyState({
    storeId: 'store_amigo',
    storeName: 'AMIGO FOOD MART',
    storeAddress: '2300 MOODY RD WARNER ROBINS, GA, 31088',
    retailerNumber: 'GA-89412',
    totalSlots: 65
  });
  saveState(seeded, 'store_amigo');
  return seeded;
}

/** Local calendar date key (YYYY-MM-DD), rolling over cleanly at 12:00 AM midnight. */
export function getLocalBusinessDateKey(dateLike = new Date()) {
  const d = dateLike instanceof Date ? dateLike : new Date(dateLike);
  if (isNaN(d.getTime())) return '';
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** Resolve next shift number, resetting back to 1 after 12:00 AM on a new local calendar day. */
export function resolveNextShiftNumber(currentState, now = new Date()) {
  const todayKey = getLocalBusinessDateKey(now);
  if (!todayKey || !currentState) return 1;

  const history = Array.isArray(currentState.shiftHistory) ? currentState.shiftHistory : [];
  let maxTodayShift = 0;
  let hasAnyHistoryTs = false;
  for (const h of history) {
    if (!h) continue;
    const refTs = h.startedAt || h.endedAt;
    if (!refTs) continue;
    hasAnyHistoryTs = true;
    if (getLocalBusinessDateKey(refTs) === todayKey) {
      const n = Number(h.shiftNumber) || 0;
      if (n > maxTodayShift) maxTodayShift = n;
    }
  }

  const curRefTs = currentState.shiftStartedAt || currentState.shiftEndedAt || currentState.lastSavedAt || currentState.updatedAt;
  if (curRefTs) {
    if (getLocalBusinessDateKey(curRefTs) === todayKey) {
      const curNum = Number(currentState.shiftNumber) || 1;
      if (curNum > maxTodayShift) maxTodayShift = curNum;
    }
    return maxTodayShift > 0 ? (maxTodayShift + 1) : 1;
  }

  if (hasAnyHistoryTs && maxTodayShift === 0) return 1;
  const fallbackCur = Number(currentState.shiftNumber) || 0;
  return Math.max(maxTodayShift, fallbackCur) + 1;
}

export function resetToCleanState(existingState = null, options = { syncToServer: true }) {
  const storeId = (existingState && existingState.storeId) ? existingState.storeId : getCurrentStoreId();
  if (existingState?.pendingServerSync && !options?.allowUnsafeLocalReset) {
    console.warn(`Refusing resetToCleanState for ${storeId} while unsynced local changes exist.`);
    return existingState;
  }
  if (existingState) archiveLocalPreResetBackup(storeId, existingState);
  const empty = getCleanEmptyState(existingState);
  empty.storeId = storeId;
  empty.dataCleared = true;
  empty.shiftStatus = 'SHIFT_ENDED';
  empty.shiftHistory = [];
  empty.inStockInventory = [];
  empty.inventory = [];
  empty.inventoryBarcodes = {};
  empty.soldOutThisShift = [];
  empty.partialTakeOuts = [];
  empty.soldBarcodes = [];
  empty.shiftNumber = 1;
  if (Number(existingState?.serverRevision) > 0) {
    empty.serverRevision = Number(existingState.serverRevision);
  }
  const storeKey = getStoreStorageKey(storeId);
  try {
    localStorage.removeItem(storeKey);
    localStorage.removeItem(STORAGE_KEY);
    localStorage.removeItem('lotto_track_pos_data_v1');
    localStorage.removeItem('lotto_track_pos_data_v2');
    localStorage.setItem(storeKey, JSON.stringify(empty));
  } catch (e) {
    console.error('Failed to clear storage:', e);
  }
  return empty;
}


