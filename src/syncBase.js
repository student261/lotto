// What this device and the server last agreed on (kept small, saved with the local copy only, never sent).
// When two copies meet it tells which side really changed something: old data never wins over newer data,
// a deleted book stays deleted, and a count lowered by hand stays lowered.

export const SHIFT_MONEY_FIELDS = ['onlineSales', 'onlineCashes', 'cashes', 'drawerFloat', 'manualOnlineSales', 'manualScratchOffSales', 'shiftOpeningActiveCount'];

// Joined by their own rules in data.js, or only about this screen
const NOT_COMPARED = new Set(['slots', 'inStockInventory', 'inventory', 'partialTakeOuts', 'soldOutThisShift', 'pendingTickets', 'shiftHistory', 'removedShiftEnds',
  'auditTrail', 'inventoryMutations', 'integrityOverrides', 'dayReportCorrection', 'dayReportCorrections', 'customGames', 'scPackCorrections', 'quarantinedSlots',
  'serverRevision', 'lastWriterDeviceId', 'lastSavedAt', 'pendingServerSync', 'persistedToDb', 'dataCleared', '__syncBase', '_staleLocalArchived', '__viewingShiftReport',
  'storeId', 'shiftId', 'shiftNumber', 'shiftStartedAt', 'shiftEndedAt', 'shiftStatus', 'totalSlots', 'lotteryJurisdiction', 'lotteryState', 'stateConfig',
  'lastScanData', 'lastScannedSlot', 'lastScannedBarcode', 'visibleBoxNumbers', 'isUpdatingInventory']);

const hash = (value) => {
  const text = JSON.stringify(value) ?? '';
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h * 33) ^ text.charCodeAt(i)) >>> 0;
  return `${text.length.toString(36)}.${h.toString(36)}`;
};
const bookKey = (r) => `${r.barcodePrefix || r.gameNumber || ''}|${r.packNumber}`;
const isLoaded = (s) => Boolean(s && s.packNumber && s.packNumber !== '---' && s.status !== 'EMPTY');
const slotSig = (s) => (isLoaded(s)
  ? [bookKey(s), s.status || '', Number(s.currentTicket) || 0, Number(s.startTicket) || 0, s.scannedInEndShift ? 1 : 0, s.price ?? '', s.gameName || ''].join('|')
  : '');
// Same book at the same place, whatever its opening number (Start Shift moves the opening to the last count)
const placeSig = (sig) => String(sig || '').split('|').slice(0, 4).join('|');
const LISTS = {
  inStockInventory: (r) => bookKey(r),
  inventory: (r) => bookKey(r),
  partialTakeOuts: (r) => `${bookKey(r)}|${r.takenOutAt || r.removedAt || ''}`,
  soldOutThisShift: (r) => `${bookKey(r)}|${r.isReturned ? 1 : 0}|${r.startTicket ?? ''}`,
  pendingTickets: (r) => String(r.barcode || '')
};

export function buildSyncBase(state) {
  if (!state || !Array.isArray(state.slots)) return null;
  const lastClose = (Array.isArray(state.shiftHistory) ? state.shiftHistory : []).reduce((max, h) => Math.max(max, Date.parse(h?.endedAt || h?.startedAt || '') || 0), 0);
  const base = { lastClose, shiftId: state.shiftId || null, status: state.shiftStatus || null, endedAt: state.shiftEndedAt || null, totalSlots: Number(state.totalSlots) || 0, slots: {}, lists: {}, fields: {} };
  for (const s of state.slots) if (isLoaded(s)) base.slots[s.boxNumber] = slotSig(s);
  for (const [name, keyOf] of Object.entries(LISTS)) {
    base.lists[name] = {};
    for (const r of (Array.isArray(state[name]) ? state[name] : [])) if (r) base.lists[name][keyOf(r)] = hash(r);
  }
  for (const k of Object.keys(state)) if (!NOT_COMPARED.has(k)) base.fields[k] = hash(state[k]);
  return base;
}

/** True when the last agreed copy had this book in a box or in stock. */
export function baseKnowsBook(base, rec) {
  const key = bookKey(rec);
  return Object.values(base?.slots || {}).some(sig => sig.startsWith(`${key}|`)) || key in (base?.lists?.inStockInventory || {});
}

/** The count this book had in the last agreed copy, or null. */
export function baseCountOf(base, rec) {
  const sig = Object.values(base?.slots || {}).find(x => x.startsWith(`${bookKey(rec)}|`));
  return sig ? Number(sig.split('|')[3]) : null;
}

/**
 * Both copies with every one-sided change already applied, so only real two-sided conflicts are left to the joining rules.
 * placeOnly: the two copies are in different shifts, so a box counts as changed only when its book or its count moved.
 */
export function applySyncBase(localState, serverState, { slots = true, placeOnly = false } = {}) {
  const base = localState?.__syncBase;
  if (!base?.slots || !base.lists || !Array.isArray(serverState?.slots)) return { local: localState, server: serverState, base: null };
  const local = { ...localState };
  const server = { ...serverState };
  delete local.__syncBase;

  for (const [name, keyOf] of Object.entries(LISTS)) {
    const old = base.lists[name] || {};
    const mine = Array.isArray(localState[name]) ? localState[name].filter(Boolean) : [];
    const theirs = Array.isArray(serverState[name]) ? serverState[name].filter(Boolean) : [];
    const myKeys = new Map(mine.map(r => [keyOf(r), r]));
    const theirKeys = new Map(theirs.map(r => [keyOf(r), r]));
    const pick = (list, other) => list
      .filter(r => !(keyOf(r) in old) || other.has(keyOf(r)))
      .map(r => (keyOf(r) in old && hash(r) === old[keyOf(r)] ? other.get(keyOf(r)) : r));
    if (Array.isArray(localState[name])) local[name] = pick(mine, theirKeys);
    if (Array.isArray(serverState[name])) server[name] = pick(theirs, myKeys);
  }

  if (slots) {
    const myBoxes = new Map((localState.slots || []).filter(Boolean).map(s => [Number(s.boxNumber), s]));
    const theirBoxes = new Map(serverState.slots.filter(Boolean).map(s => [Number(s.boxNumber), s]));
    const same = (s, sig) => (placeOnly
      ? placeSig(slotSig(s)) === placeSig(sig)
      : slotSig(s) === (sig || ''));
    const nextMine = [];
    const nextTheirs = [];
    for (const box of new Set([...theirBoxes.keys(), ...myBoxes.keys()])) {
      const empty = { boxNumber: box, status: 'EMPTY', packNumber: null };
      const my = myBoxes.get(box) || empty;
      const their = theirBoxes.get(box) || empty;
      const mySame = same(my, base.slots[box]);
      nextMine.push(mySame ? { ...their } : my);
      nextTheirs.push(!mySame && same(their, base.slots[box]) ? { ...my } : their);
    }
    local.slots = nextMine;
    server.slots = nextTheirs;
  }
  return { local, server, base };
}

/** Typed values and settings changed only on this device since the last agreed copy (money typed here is always kept). */
export function pickLocalFieldChanges(base, localState, serverState) {
  const out = {};
  if (!base?.fields) return out;
  for (const k of Object.keys(localState)) {
    if (NOT_COMPARED.has(k) || hash(localState[k]) === base.fields[k]) continue;
    if (SHIFT_MONEY_FIELDS.includes(k) || hash(serverState[k]) === base.fields[k] || serverState[k] === undefined) out[k] = localState[k];
  }
  return out;
}
