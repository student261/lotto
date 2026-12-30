// Authoritative Per-State Lottery Engine Dispatcher (Georgia vs South Carolina)
import {
  SOUTH_CAROLINA_LOTTERY_ENGINE,
  SCEL_GAMES,
  AUTHORITATIVE_STORE_JURISDICTIONS,
  parseStrictJurisdictionCode,
  resolveStrictStoreJurisdiction,
  parseSouthCarolinaLotteryBarcode,
  findSouthCarolinaCatalogGame,
  formatSouthCarolinaPackNumber,
  extractSouthCarolinaPackNumber,
  extractSouthCarolinaCanonicalPackIdentity,
  matchSouthCarolinaPack,
  computeScCheckDigit
} from './scel.js';
import {
  OHIO_LOTTERY_ENGINE,
  getOhioCatalogTicket,
  matchOhioForm,
  unpadOtherStateScan
} from './ohio.js';
import {
  GEORGIA_LOTTERY_ENGINE,
  parseGeorgiaLotteryBarcode,
  findGeorgiaCatalogGameStrict,
  findGeorgiaCatalogGameByName,
  formatGeorgiaPackNumber,
  extractGeorgiaPackNumber,
  extractGeorgiaCanonicalPackIdentity,
  extractRecordGameNumber,
  matchGeorgiaPack,
  isStrictPackCollision
} from './data.js';

export {
  GEORGIA_LOTTERY_ENGINE,
  SOUTH_CAROLINA_LOTTERY_ENGINE,
  OHIO_LOTTERY_ENGINE,
  AUTHORITATIVE_STORE_JURISDICTIONS,
  parseStrictJurisdictionCode,
  resolveStrictStoreJurisdiction,
  parseGeorgiaLotteryBarcode,
  parseSouthCarolinaLotteryBarcode,
  findGeorgiaCatalogGameStrict,
  findSouthCarolinaCatalogGame,
  formatGeorgiaPackNumber,
  formatSouthCarolinaPackNumber,
  extractGeorgiaPackNumber,
  extractSouthCarolinaPackNumber,
  extractGeorgiaCanonicalPackIdentity,
  extractSouthCarolinaCanonicalPackIdentity,
  matchGeorgiaPack,
  matchSouthCarolinaPack
};

export { OHIO_FIRST_TICKET_NUMBER, isOhioGameName, isOhioRecord, isOhioBackward, matchOhioForm, findOhioCatalogGame, formatOhioPackNumber } from './ohio.js';

export const LOTTERY_ENGINES = Object.freeze({
  GA: GEORGIA_LOTTERY_ENGINE,
  SC: SOUTH_CAROLINA_LOTTERY_ENGINE,
  OH: OHIO_LOTTERY_ENGINE
});

/**
 * Returns the strict state lottery engine for 'GA' or 'SC', or null if unconfigured.
 * Never defaults silently to GA.
 */
export function getLotteryEngine(jurisdiction) {
  const jur = parseStrictJurisdictionCode(jurisdiction);
  return jur ? LOTTERY_ENGINES[jur] : null;
}

/**
 * Resolves the authoritative engine from storeId + configured jurisdiction.
 * Known stores (store_amigo -> GA, store_anish -> SC) always win over stale metadata.
 */
export function resolveStoreLotteryEngine({
  storeId = null,
  jurisdiction = null,
  explicitJurisdiction = null,
  lotteryState = null,
  storesList = [],
  lotteryStates = null
} = {}) {
  const direct = parseStrictJurisdictionCode(jurisdiction ?? explicitJurisdiction);
  if (storeId) {
    const res = resolveStrictStoreJurisdiction({
      storeId,
      explicitJurisdiction: direct,
      lotteryState,
      storesList,
      lotteryStates
    });
    if (!res.ok) {
      return { ok: false, engine: null, ...res };
    }
    return {
      ok: true,
      engine: LOTTERY_ENGINES[res.jurisdiction],
      ...res
    };
  }
  const exRes = (explicitJurisdiction || lotteryState)
    ? resolveStrictStoreJurisdiction({ storeId: null, explicitJurisdiction, lotteryState, lotteryStates })
    : null;
  if (exRes && exRes.ok) {
    return {
      ok: true,
      engine: LOTTERY_ENGINES[exRes.jurisdiction],
      ...exRes
    };
  }
  if (!direct) {
    return {
      ok: false,
      engine: null,
      storeId: null,
      jurisdiction: null,
      stateCode: null,
      bookDigits: null,
      barcodeRule: null,
      code: 'STORE_JURISDICTION_UNCONFIGURED',
      error: 'Store lottery jurisdiction is not configured (GA or SC). Contact an administrator before scanning or selling tickets.'
    };
  }
  return {
    ok: true,
    engine: LOTTERY_ENGINES[direct],
    storeId: null,
    jurisdiction: direct,
    stateCode: direct,
    bookDigits: direct === 'SC' ? 6 : 7,
    barcodeRule: direct,
    source: 'EXPLICIT_JURISDICTION'
  };
}

export function requireLotteryEngine(opts = {}) {
  const res = resolveStoreLotteryEngine(opts);
  if (!res.ok || !res.engine) {
    const err = new Error(res.error || 'Store lottery jurisdiction is not configured.');
    err.code = res.code || 'STORE_JURISDICTION_UNCONFIGURED';
    throw err;
  }
  return res.engine;
}

const STATE_NAMES = Object.freeze({ GA: 'Georgia', SC: 'South Carolina', OH: 'Ohio' });

// Same message as the Georgia / South Carolina wrong-state scans, for the pairs with Ohio in them.
function buildOhioWrongStateReject(raw, storeJur, ticketJur, gameNumber) {
  return {
    isValid: false,
    isNonLotteryBarcode: true,
    isRetailProduct: false,
    wrongJurisdiction: true,
    expectedJurisdiction: storeJur,
    detectedJurisdiction: ticketJur,
    gameNumber,
    error: `Invalid Ticket: ${STATE_NAMES[ticketJur]} game #${gameNumber} is not valid for ${storeJur === 'OH' ? 'an' : 'a'} ${STATE_NAMES[storeJur]} store.`,
    raw,
    engine: storeJur
  };
}

// Which known Georgia or South Carolina game is this barcode? null = none (used by Ohio stores only).
function findOtherStateGame(raw) {
  const code = unpadOtherStateScan(raw);
  if (!code) return null;
  const sc = parseSouthCarolinaLotteryBarcode(code, []);
  const ga = parseGeorgiaLotteryBarcode(code, []);
  const gaGame = ga?.isValid && findGeorgiaCatalogGameStrict(ga.gameNumber) ? ga.gameNumber : null;
  const scGame = sc?.isValid && findSouthCarolinaCatalogGame(sc.gameNumber) ? sc.gameNumber : null;
  // A game number both states use: the South Carolina check digit tells them apart
  if (scGame && (!gaGame || String(sc.checkDigit) === computeScCheckDigit(sc.packNumber))) return { jurisdiction: 'SC', gameNumber: scGame };
  return gaGame ? { jurisdiction: 'GA', gameNumber: gaGame } : null;
}

export function parseStoreLotteryBarcode(raw, customGames = [], jurisdiction = null, storeId = null, storesList = []) {
  const res = resolveStoreLotteryEngine({ storeId, jurisdiction, storesList });
  if (!res.ok || !res.engine) {
    return {
      isValid: false,
      isConfigurationError: true,
      isNonLotteryBarcode: true,
      isRetailProduct: false,
      code: res.code || 'STORE_JURISDICTION_UNCONFIGURED',
      error: res.error || 'Store lottery jurisdiction is not configured.',
      raw
    };
  }
  const parsed = res.engine.parseBarcode(raw, customGames);
  if (res.jurisdiction === 'OH') {
    if (parsed.isValid) return parsed;
    const other = findOtherStateGame(raw);
    return other ? buildOhioWrongStateReject(raw, 'OH', other.jurisdiction, other.gameNumber) : parsed;
  }
  // An Ohio ticket (exact Ohio form and a game of the Ohio list) in a Georgia or South Carolina store
  const ohioTicket = getOhioCatalogTicket(raw);
  if (ohioTicket && !(parsed?.isValid && parsed.game)) return buildOhioWrongStateReject(raw, res.jurisdiction, 'OH', ohioTicket.gameNumber);
  // Cross-state guard: an SC store must reject GA-catalog games with a clear Invalid Ticket error.
  if (
    res.jurisdiction === 'SC' &&
    parsed && !parsed.isValid && !parsed.wrongJurisdiction &&
    parsed.gameNumber &&
    (parsed.isUnknownGame || parsed.isUncatalogued) &&
    findGeorgiaCatalogGameStrict(parsed.gameNumber, customGames)
  ) {
    return {
      ...parsed,
      wrongJurisdiction: true,
      expectedJurisdiction: 'SC',
      detectedJurisdiction: 'GA',
      error: `Invalid Ticket: Georgia game #${parsed.gameNumber} is not valid for a South Carolina store.`
    };
  }
  return parsed;
}

export function findStoreLotteryGame(gameNumber, customGames = [], jurisdiction = null, storeId = null, storesList = []) {
  const res = resolveStoreLotteryEngine({ storeId, jurisdiction, storesList });
  if (!res.ok || !res.engine) return null;
  return res.engine.findGame(gameNumber, customGames);
}

export function matchStoreLotteryPack(packA, packB, customGames = [], jurisdiction = null, storeId = null, storesList = []) {
  const res = resolveStoreLotteryEngine({ storeId, jurisdiction, storesList });
  if (!res.ok || !res.engine) return false;
  return res.engine.matchPack(packA, packB, customGames);
}

export function resolveInventoryRecordGameNumber(record, customGames = [], jurisdiction = null) {
  if (!record) return '';
  if (typeof record === 'string') return extractRecordGameNumber(record, customGames, jurisdiction);
  if (typeof record !== 'object') return '';
  const direct = extractRecordGameNumber(record, customGames, jurisdiction);
  if (/^\d{3,5}$/.test(direct)) return direct;
  if (parseStrictJurisdictionCode(record.jurisdiction || jurisdiction) === 'OH') return '';
  if (record.gameName) {
    const cleanName = String(record.gameName).replace(/^\$\d+(?:\.\d+)?\s*/, '').replace(/\.\.+$/, '').trim().toLowerCase();
    if (cleanName) {
      const scCustom = (Array.isArray(customGames) ? customGames : []).filter(g => g && parseStrictJurisdictionCode(g.jurisdiction) === 'SC');
      const scMatch = [...scCustom, ...SCEL_GAMES].find(g => g && g.name && String(g.name).trim().toLowerCase() === cleanName && (g.barcodePrefix || g.gameNumber));
      if (scMatch) return String(scMatch.barcodePrefix || scMatch.gameNumber);
      const gaMatch = findGeorgiaCatalogGameByName(record.gameName, customGames);
      if (gaMatch && gaMatch.barcodePrefix) return String(gaMatch.barcodePrefix);
    }
  }
  return '';
}

export function isGeorgiaOnlyLegacyRecord(record, customGames = [], storeJurisdiction = null) {
  if (!record || typeof record !== 'object') return false;
  if (parseStrictJurisdictionCode(storeJurisdiction) !== 'SC') return false;
  const gNum = resolveInventoryRecordGameNumber(record, customGames, null);
  if (!gNum) return false;
  const scMatch = findSouthCarolinaCatalogGame(gNum, customGames);
  const gaMatch = findGeorgiaCatalogGameStrict(gNum, customGames);
  if (gaMatch && !scMatch) return true;
  if (gaMatch && scMatch && parseStrictJurisdictionCode(record.jurisdiction) === 'GA' && record.gameName) {
    const norm = (s) => String(s || '').replace(/^\$\d+(?:\.\d+)?\s*/, '').trim().toLowerCase();
    const recName = norm(record.gameName);
    if (recName && recName === norm(gaMatch.name) && recName !== norm(scMatch.name)) return true;
  }
  return false;
}

export function normalizeInventoryGameNumberLabel(record, customGames = [], jurisdiction = null) {
  const gNum = resolveInventoryRecordGameNumber(record, customGames, jurisdiction);
  return gNum ? `Game ${gNum}` : 'Game —';
}

export function formatStorePackNumber(packOrItem, fallback = '', jurisdiction = null, storeId = null, storesList = [], customGames = []) {
  if (!packOrItem) return fallback;
  const itemJur = typeof packOrItem === 'object' ? parseStrictJurisdictionCode(packOrItem.jurisdiction) : null;
  const storeRes = (storeId || jurisdiction) ? resolveStoreLotteryEngine({ storeId, jurisdiction, storesList }) : { ok: false };
  if (storeRes.ok && storeRes.jurisdiction === 'SC') {
    if (typeof packOrItem === 'object' && isGeorgiaOnlyLegacyRecord(packOrItem, customGames, 'SC')) {
      return GEORGIA_LOTTERY_ENGINE.formatPackNumber(packOrItem, fallback);
    }
    return SOUTH_CAROLINA_LOTTERY_ENGINE.formatPackNumber(packOrItem, fallback);
  }
  if (storeRes.ok && storeRes.jurisdiction === 'OH') return OHIO_LOTTERY_ENGINE.formatPackNumber(packOrItem, fallback);
  if (storeRes.ok && storeRes.jurisdiction === 'GA') {
    if (itemJur === 'SC') return SOUTH_CAROLINA_LOTTERY_ENGINE.formatPackNumber(packOrItem, fallback);
    return GEORGIA_LOTTERY_ENGINE.formatPackNumber(packOrItem, fallback);
  }
  if (itemJur && LOTTERY_ENGINES[itemJur]) {
    return LOTTERY_ENGINES[itemJur].formatPackNumber(packOrItem, fallback);
  }
  return typeof packOrItem === 'object'
    ? String(packOrItem.packNumber || packOrItem.pack || fallback || '')
    : String(packOrItem || fallback || '');
}

export function extractStorePackNumber(parsed, rawBarcode = '', fallbackPack = '', jurisdiction = null, storeId = null, storesList = []) {
  const parsedJur = parsed && parseStrictJurisdictionCode(parsed.jurisdiction);
  const res = resolveStoreLotteryEngine({ storeId, jurisdiction: parsedJur || jurisdiction, storesList });
  if (res.ok && res.engine) {
    return res.engine.extractPackNumber(parsed, rawBarcode, fallbackPack);
  }
  return String(fallbackPack || '').trim();
}

export function isCustomGameAllowedForEngine(game, jurisdiction) {
  const engineJur = parseStrictJurisdictionCode(jurisdiction);
  if (!engineJur || !game) return false;
  const gameJur = parseStrictJurisdictionCode(game.jurisdiction);
  if (engineJur === 'SC') return gameJur === 'SC';
  if (engineJur === 'OH') return gameJur === 'OH';
  return gameJur !== 'SC';
}

/**
 * Generates one authoritative state-aware canonical physical pack identity using the store's lottery engine.
 */
export function getCanonicalPackIdentity(packOrRecord, { customGames = [], jurisdiction = null, storeId = null, storesList = [] } = {}) {
  const itemJur = typeof packOrRecord === 'object' ? parseStrictJurisdictionCode(packOrRecord?.jurisdiction) : null;
  const res = resolveStoreLotteryEngine({ storeId, jurisdiction: jurisdiction || itemJur, storesList });
  if (!res.ok || !res.engine) {
    return {
      ok: false,
      jurisdiction: null,
      bookDigits: null,
      gameNumber: '',
      gameId: '',
      canonicalPack: '',
      checkDigit: '',
      isComplete: false,
      isLegacyIncomplete: false,
      legacySixDigit: '',
      identityKey: ''
    };
  }
  const id = res.engine.getCanonicalIdentity
    ? res.engine.getCanonicalIdentity(packOrRecord, customGames)
    : null;
  if (!id) {
    return {
      ok: false,
      jurisdiction: res.jurisdiction,
      bookDigits: res.bookDigits,
      gameNumber: '',
      gameId: '',
      canonicalPack: '',
      checkDigit: '',
      isComplete: false,
      isLegacyIncomplete: false,
      legacySixDigit: '',
      identityKey: ''
    };
  }
  const keySuffix = id.jurisdiction === 'SC' && id.checkDigit ? `:${id.checkDigit}` : '';
  return {
    ok: true,
    ...id,
    bookDigits: res.bookDigits,
    identityKey: id.canonicalPack ? `${id.jurisdiction}:${id.gameNumber || '*'}:${id.canonicalPack}${keySuffix}` : ''
  };
}

/**
 * Detects whether an incomplete 6-digit GA legacy record shares its first 6 digits with a distinct complete 7-digit pack
 * without ever matching or blocking the complete pack.
 */
export function isLegacySixDigitWarningCandidate(legacyRecord, completeTarget, { customGames = [], jurisdiction = null, storeId = null, storesList = [] } = {}) {
  const res = resolveStoreLotteryEngine({ storeId, jurisdiction, storesList });
  if (!res.ok || res.jurisdiction !== 'GA') return false;
  const legacyId = extractGeorgiaCanonicalPackIdentity(legacyRecord, customGames);
  const targetId = extractGeorgiaCanonicalPackIdentity(completeTarget, customGames);
  if (!legacyId.isLegacyIncomplete || legacyId.isComplete || !targetId.isComplete) return false;
  if (legacyId.gameNumber && targetId.gameNumber && legacyId.gameNumber !== targetId.gameNumber) return false;
  return legacyId.legacySixDigit === targetId.canonicalPack.slice(0, 6);
}

/**
 * Returns true for genuine pack sell-out records (including explicit 0-sales SOLD_OUT),
 * excluding returns and partial removals (damaged/discontinued).
 */
export function isTrueSoldOutRecord(so) {
  if (!so || so.isReturned || so.isPartialTakeOut || so.isDiscontinued || so.isDamaged || so.putBackLater) return false;
  if (so.isSoldOut) return true;
  const sold = Number(so.ticketsSold);
  if (!isNaN(sold) && sold > 0) return true;
  return Boolean(so.closeTicket !== undefined && so.packSize && Number(so.closeTicket) >= Number(so.packSize));
}

/**
 * Report-only matching helper for sold-out/return records in the SAME box:
 * collapses duplicate rows when a legacy 6-digit snapshot and a slot with recovered
 * 7-digit barcode history refer to the same physical pack, without weakening scan-time
 * pack collision checks.
 */
export function isSameSoldOutPackForBoxReport(
  recA,
  recB,
  { customGames = [], jurisdiction = null, storeId = null, storesList = [] } = {}
) {
  if (!recA || !recB) return false;
  if (Boolean(recA.isFullBookSale) !== Boolean(recB.isFullBookSale)) return false;
  if (Number(recA.boxNumber) !== Number(recB.boxNumber)) return false;

  const recJur = parseStrictJurisdictionCode(recA.jurisdiction);
  const tgtJur = parseStrictJurisdictionCode(recB.jurisdiction);
  const rawA = String(recA.packNumber || '').trim();
  const rawB = String(recB.packNumber || '').trim();
  const sameRawPackDigits = Boolean(rawA && rawB && rawA.replace(/\D/g, '') === rawB.replace(/\D/g, ''));
  if (recJur && tgtJur && recJur !== tgtJur && !sameRawPackDigits) return false;

  const explicitJur = parseStrictJurisdictionCode(jurisdiction);
  const recordJur = (recJur && tgtJur && recJur === tgtJur) ? recJur : (recJur || tgtJur || null);
  const res = resolveStoreLotteryEngine({
    storeId,
    explicitJurisdiction: explicitJur || recordJur,
    storesList
  });
  const effJur = res.ok ? res.jurisdiction : (explicitJur || recordJur);

  // If the book's own jurisdiction differs from the store's jurisdiction (e.g. a GA book
  // saved inside an SC store), check the record's own engine first so duplicates still match.
  const enginesToTry = [];
  if (recordJur) enginesToTry.push(recordJur);
  if (effJur && !enginesToTry.includes(effJur)) enginesToTry.push(effJur);
  for (const jCode of enginesToTry) {
    const eng = getLotteryEngine(jCode);
    if (eng && eng.matchPack(recA, recB, customGames)) {
      return true;
    }
  }
  if (enginesToTry.length === 0 && isStrictPackCollision(recA, recB, customGames, null)) {
    return true;
  }

  if (!rawA || !rawB) return false;
  if (sameRawPackDigits) {
    const gA = resolveInventoryRecordGameNumber(recA, customGames, recJur || effJur);
    const gB = resolveInventoryRecordGameNumber(recB, customGames, tgtJur || effJur);
    if (!gA || !gB || gA === gB) return true;
  }
  const canonJur = recordJur || effJur;
  if (canonJur === 'OH') return false;

  if (canonJur === 'SC') {
    const idA = extractSouthCarolinaCanonicalPackIdentity(recA, customGames);
    const idB = extractSouthCarolinaCanonicalPackIdentity(recB, customGames);
    if (!idA.canonicalPack || !idB.canonicalPack) return false;
    if (idA.gameNumber && idB.gameNumber && idA.gameNumber !== idB.gameNumber) return false;
    if (idA.canonicalPack !== idB.canonicalPack) return false;
    if (idA.checkDigit && idB.checkDigit && idA.checkDigit !== idB.checkDigit) return false;
    return (!idA.isComplete || !idB.isComplete) && rawA === rawB;
  }

  const idA = extractGeorgiaCanonicalPackIdentity(recA, customGames);
  const idB = extractGeorgiaCanonicalPackIdentity(recB, customGames);
  if (!idA.basePack || !idB.basePack) return false;
  if (idA.gameNumber && idB.gameNumber && idA.gameNumber !== idB.gameNumber) return false;
  if (idA.isComplete && idB.isComplete) return sameRawPackDigits;
  if (idA.basePack !== idB.basePack) return false;
  const startA = Number(recA.startTicket ?? 0);
  const startB = Number(recB.startTicket ?? 0);
  return rawA === rawB || rawA === idB.basePack || rawB === idA.basePack || startA === startB;
}

/**
 * Deduplicates sold-out/return snapshot entries across multiple shift snapshots so a pack
 * is never double-counted while preserving genuine multi-pack replacements in the same box.
 */
export function deduplicateSoldOutRecords(
  records = [],
  { customGames = [], jurisdiction = null, storeId = null, storesList = [], includeReturns = true } = {}
) {
  const res = resolveStoreLotteryEngine({ storeId, explicitJurisdiction: jurisdiction, storesList });
  const effJur = res.ok ? res.jurisdiction : parseStrictJurisdictionCode(jurisdiction);
  const out = [];

  for (const raw of (records || [])) {
    if (!raw || typeof raw !== 'object') continue;
    if (!includeReturns && (raw.isReturned || raw.isPartialTakeOut || raw.isDiscontinued || raw.isDamaged)) continue;

    const matchIdx = out.findIndex(existing => {
      if (Boolean(existing.isFullBookSale) !== Boolean(raw.isFullBookSale)) return false;
      if (Number(existing.boxNumber) !== Number(raw.boxNumber)) return false;
      const sameReturnKind =
        Boolean(existing.isReturned) === Boolean(raw.isReturned) &&
        Boolean(existing.isPartialTakeOut) === Boolean(raw.isPartialTakeOut);
      if (!sameReturnKind) return false;

      const samePack = (existing.packNumber && raw.packNumber)
        ? isSameSoldOutPackForBoxReport(existing, raw, { customGames, jurisdiction: effJur, storeId, storesList })
        : (String(existing.gameName || '') === String(raw.gameName || ''));
      if (!samePack) return false;

      const sA = Number(existing.startTicket ?? 0);
      const cA = Number(existing.closeTicket ?? existing.currentTicket ?? 0);
      const sB = Number(raw.startTicket ?? 0);
      const cB = Number(raw.closeTicket ?? raw.currentTicket ?? 0);
      if (sA === sB && cA === cB) return true;
      // Sold out, put back, sold out again: one book, counted once
      return isTrueSoldOutRecord(existing) && isTrueSoldOutRecord(raw) && cA === cB;
    });

    if (matchIdx === -1) {
      out.push(raw);
    } else {
      const prev = out[matchIdx];
      const prevSold = Number(prev.ticketsSold ?? 0);
      const curSold = Number(raw.ticketsSold ?? 0);
      const prevLen = String(prev.packNumber || '').replace(/\D/g, '').length;
      const curLen = String(raw.packNumber || '').replace(/\D/g, '').length;
      if (curSold > prevSold || (Boolean(raw.isSoldOut) && !Boolean(prev.isSoldOut)) || (curSold === prevSold && curLen > prevLen)) {
        out[matchIdx] = { ...prev, ...raw };
      } else {
        out[matchIdx] = { ...raw, ...prev };
      }
    }
  }
  return out;
}
