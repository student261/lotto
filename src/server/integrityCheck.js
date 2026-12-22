// Nightly read-only store report integrity checker (GA & SC).
// Never mutates store states or reports. Persists findings to integrity_issues (with JSON fallback)
// and emails a short summary to OWNER_REPORT_COPY_EMAIL when any issue is found.
import fs from 'node:fs';
import path from 'node:path';
import {
  isStrictPackCollision,
  computeReportBoxSoldCount,
  calculateSlotSoldTickets,
  calculateSoldOutRecordSalesAmount,
  resolveHistoricalShiftTotals,
  isCountUpOnly,
  isBoxActive,
  isBoxSoldOut,
  isTrulySoldOutRecord
} from '../data.js';
import { deduplicateSoldOutRecords } from '../lotteryEngine.js';

function pad3(n) {
  return String(Math.max(0, Number(n) || 0)).padStart(3, '0');
}

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function readJsonIssues(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch (_) {
    return [];
  }
}

function writeJsonIssuesAtomic(filePath, rows) {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(rows, null, 2), 'utf8');
  fs.renameSync(tmp, filePath);
}

export function checkStoreIntegrity(storeId, storeName, posState) {
  const issues = [];
  if (!posState || typeof posState !== 'object') return issues;

  const jur = posState.lotteryJurisdiction || null;
  const customGames = Array.isArray(posState.customGames) ? posState.customGames : [];
  const ctx = { jurisdiction: jur, customGames };
  const sName = String(storeName || posState.storeName || storeId || 'Store');
  const histRaw = Array.isArray(posState.shiftHistory) ? posState.shiftHistory : [];
  // Sort chronologically (oldest -> newest) using startedAt/endedAt, never shiftNumber
  const chronological = [...histRaw].filter(Boolean).sort((a, b) => {
    const ta = Date.parse(a.endedAt || a.startedAt || 0) || 0;
    const tb = Date.parse(b.endedAt || b.startedAt || 0) || 0;
    return ta - tb;
  });

  const seenPackLast = [];
  const closedForever = [];
  const matchEntry = (list, rec) => list.find(x => isStrictPackCollision(x.ref, rec, customGames, rec.jurisdiction || x.ref.jurisdiction || jur));
  const pushIssue = (iss) => {
    const issueKey = [
      storeId,
      iss.issueType,
      iss.shiftId || iss.shiftNumber || 'live',
      iss.boxNumber ?? 'nobox',
      String(iss.packNumber || '').replace(/\D/g, ''),
      iss.expectedValue ?? '',
      iss.actualValue ?? ''
    ].join('|').slice(0, 190);
    if (!issues.some(x => x.issueKey === issueKey)) {
      issues.push({
        issueKey,
        storeId,
        storeName: sName,
        ...iss,
        detectedAt: new Date().toISOString()
      });
    }
  };

  // Only genuinely sold-out books (all tickets sold) are tracked as closedForever;
  // books returned to the safe or restored from Removed may legally return to a box.

  for (const sh of chronological) {
    const shId = sh.shiftId || sh.id || `shift_${sh.shiftNumber}_${sh.endedAt || sh.startedAt || ''}`;
    const shDate = String(sh.endedAt || sh.startedAt || '').slice(0, 10);
    const snapSlots = Array.isArray(sh.slotsSnapshot) ? sh.slotsSnapshot : [];
    const snapSoldOut = deduplicateSoldOutRecords(Array.isArray(sh.soldOutSnapshot) ? sh.soldOutSnapshot : [], { includeReturns: true, customGames, jurisdiction: jur });

    let computedRowTickets = 0;
    let computedRowSales = 0;
    const processedSo = [];

    for (const so of snapSoldOut) {
      if (!so || !so.packNumber || so.packNumber === '---' || so.carriedOverSoldOut) continue;
      const soCtx = { ...ctx, jurisdiction: so.jurisdiction || jur };
      const sold = computeReportBoxSoldCount(so, soCtx);
      const amt = calculateSoldOutRecordSalesAmount(so, soCtx);
      computedRowTickets += sold;
      computedRowSales += amt;
      processedSo.push(so);

      // Check closing count mismatch on sold-out row if ticketsSold was stored explicitly vs open/close math
      const expectedSoSold = (so.closeTicket !== undefined && so.closeTicket !== null && (isCountUpOnly(so, soCtx) || !so.isCountdown))
        ? Math.max(0, Number(so.closeTicket) - Number(so.startTicket ?? 0))
        : sold;
      if (so.ticketsSold !== undefined && so.ticketsSold !== null && Math.abs(Number(so.ticketsSold) - expectedSoSold) > 0) {
        pushIssue({
          issueType: 'CLOSING_COUNT_MISMATCH',
          shiftId: shId,
          shiftNumber: Number(sh.shiftNumber) || null,
          shiftDate: shDate,
          boxNumber: so.boxNumber ?? null,
          packNumber: so.packNumber,
          gameName: so.gameName || '',
          expectedValue: String(expectedSoSold),
          actualValue: String(so.ticketsSold),
          estimatedDiffDollars: Number(((Number(so.ticketsSold) - expectedSoSold) * (Number(so.price) || 0)).toFixed(2)),
          message: `Box ${so.boxNumber ?? '—'} (${so.gameName || ''} #${so.packNumber}): stored sold count ${so.ticketsSold} != computed ${expectedSoSold}.`
        });
      }

      const prevClosed = matchEntry(closedForever, so);
      if (prevClosed && prevClosed.shiftId !== shId && isTrulySoldOutRecord(so)) {
        pushIssue({
          issueType: 'PACK_REAPPEARED_AFTER_CLOSED',
          shiftId: shId,
          shiftNumber: Number(sh.shiftNumber) || null,
          shiftDate: shDate,
          boxNumber: so.boxNumber ?? null,
          packNumber: so.packNumber,
          gameName: so.gameName || '',
          expectedValue: `closed:${prevClosed.kind}`,
          actualValue: `sold:${sold}`,
          estimatedDiffDollars: Number(amt.toFixed(2)),
          message: `Box ${so.boxNumber ?? '—'} (${so.gameName || ''} #${so.packNumber}) reappeared after being ${prevClosed.kind} earlier.`
        });
      }
      if (!prevClosed && isTrulySoldOutRecord(so)) {
        closedForever.push({ ref: so, kind: 'sold out', shiftId: shId, shiftNumber: Number(sh.shiftNumber) || null, shiftDate: shDate });
      }
    }

    for (const sl of snapSlots) {
      if (!sl || !sl.packNumber || sl.packNumber === '---' || sl.carriedOverSoldOut || sl.status === 'EMPTY' || sl.status === 'PENDING_ACTIVATION') continue;
      if (processedSo.some(so => !so.isFullBookSale && Number(so.boxNumber) === Number(sl.boxNumber) && isStrictPackCollision(so, sl, customGames, sl.jurisdiction || jur))) continue;
      const slCtx = { ...ctx, jurisdiction: sl.jurisdiction || jur };
      const countUp = isCountUpOnly(sl, slCtx) || !sl.isCountdown;
      const openVal = Number(sl.startTicket ?? 0);
      const closeVal = Number(sl.currentTicket ?? openVal);
      const sold = computeReportBoxSoldCount(sl, slCtx);
      const price = Number(sl.price) || 0;
      if (sl.scannedInEndShift || isBoxSoldOut(sl) || Number(sl.ticketsSold) > 0) {
        computedRowTickets += sold;
        computedRowSales += sold * price;
      }

      const expectedBoxSold = calculateSlotSoldTickets(sl, null, null, slCtx);
      if (sl.scannedInEndShift && sl.ticketsSold !== undefined && sl.ticketsSold !== null && Math.abs(Number(sl.ticketsSold) - expectedBoxSold) > 0) {
        pushIssue({
          issueType: 'CLOSING_COUNT_MISMATCH',
          shiftId: shId,
          shiftNumber: Number(sh.shiftNumber) || null,
          shiftDate: shDate,
          boxNumber: sl.boxNumber ?? null,
          packNumber: sl.packNumber,
          gameName: sl.gameName || '',
          expectedValue: String(expectedBoxSold),
          actualValue: String(sl.ticketsSold),
          estimatedDiffDollars: Number(((Number(sl.ticketsSold) - expectedBoxSold) * price).toFixed(2)),
          message: `Box ${sl.boxNumber} (${sl.gameName || ''} #${sl.packNumber}): stored sold count ${sl.ticketsSold} != computed ${expectedBoxSold}.`
        });
      }

      const prevClosed = matchEntry(closedForever, sl);
      if (prevClosed && prevClosed.shiftId !== shId) {
        pushIssue({
          issueType: 'PACK_REAPPEARED_AFTER_CLOSED',
          shiftId: shId,
          shiftNumber: Number(sh.shiftNumber) || null,
          shiftDate: shDate,
          boxNumber: sl.boxNumber ?? null,
          packNumber: sl.packNumber,
          gameName: sl.gameName || '',
          expectedValue: `closed:${prevClosed.kind}`,
          actualValue: `open:${pad3(openVal)}`,
          estimatedDiffDollars: Number((sold * price).toFixed(2)),
          message: `Box ${sl.boxNumber} (${sl.gameName || ''} #${sl.packNumber}) reappeared after being ${prevClosed.kind} earlier.`
        });
      } else if (countUp) {
        const prev = matchEntry(seenPackLast, sl);
        if (prev && openVal < prev.closeTicket) {
          pushIssue({
            issueType: 'OPEN_LOWER_THAN_PREV_CLOSE',
            shiftId: shId,
            shiftNumber: Number(sh.shiftNumber) || null,
            shiftDate: shDate,
            boxNumber: sl.boxNumber ?? null,
            packNumber: sl.packNumber,
            gameName: sl.gameName || '',
            expectedValue: pad3(prev.closeTicket),
            actualValue: pad3(openVal),
            estimatedDiffDollars: Number(((prev.closeTicket - openVal) * price).toFixed(2)),
            message: `Box ${sl.boxNumber} (${sl.gameName || ''} #${sl.packNumber}) opens at ${pad3(openVal)}, lower than previous close ${pad3(prev.closeTicket)}.`
          });
        }
      }

      if (isBoxSoldOut(sl) && isTrulySoldOutRecord(sl)) {
        if (!prevClosed) {
          closedForever.push({ ref: sl, kind: 'sold out', shiftId: shId, shiftNumber: Number(sh.shiftNumber) || null, shiftDate: shDate });
        }
      } else if (isBoxActive(sl)) {
        const existingIdx = seenPackLast.findIndex(x => isStrictPackCollision(x.ref, sl, customGames, sl.jurisdiction || jur));
        const entry = { ref: sl, closeTicket: closeVal };
        if (existingIdx >= 0) seenPackLast[existingIdx] = entry;
        else seenPackLast.push(entry);
      }
    }

    // Check report total mismatch (row sum vs summary)
    const summarySales = Number(sh.totalSalesRevenue ?? 0);
    if (Math.abs(summarySales - computedRowSales) > 0.01 && (snapSlots.length > 0 || snapSoldOut.length > 0)) {
      const resolved = resolveHistoricalShiftTotals(sh);
      const effectiveSummary = sh.totalSalesRevenue !== undefined ? summarySales : Number(resolved.sales || 0);
      if (Math.abs(effectiveSummary - computedRowSales) > 0.01) {
        pushIssue({
          issueType: 'REPORT_TOTAL_MISMATCH',
          shiftId: shId,
          shiftNumber: Number(sh.shiftNumber) || null,
          shiftDate: shDate,
          boxNumber: null,
          packNumber: null,
          gameName: 'Shift summary',
          expectedValue: computedRowSales.toFixed(2),
          actualValue: effectiveSummary.toFixed(2),
          estimatedDiffDollars: Number((effectiveSummary - computedRowSales).toFixed(2)),
          message: `Shift #${sh.shiftNumber || '?'} (${shDate}): summary $${effectiveSummary.toFixed(2)} != row sum $${computedRowSales.toFixed(2)}.`
        });
      }
    }
  }

  // Also check current live slots against closed history (read-only warning)
  const curSlots = Array.isArray(posState.slots) ? posState.slots : [];
  for (const sl of curSlots) {
    if (!sl || !sl.packNumber || sl.packNumber === '---' || sl.carriedOverSoldOut || sl.status === 'EMPTY' || sl.status === 'PENDING_ACTIVATION') continue;
    const prevClosed = matchEntry(closedForever, sl);
    if (prevClosed && prevClosed.shiftId !== posState.shiftId) {
      const slCtx = { ...ctx, jurisdiction: sl.jurisdiction || jur };
      const sold = computeReportBoxSoldCount(sl, slCtx);
      pushIssue({
        issueType: 'PACK_REAPPEARED_AFTER_CLOSED',
        shiftId: posState.shiftId || null,
        shiftNumber: Number(posState.shiftNumber) || null,
        shiftDate: String(posState.shiftStartedAt || '').slice(0, 10),
        boxNumber: sl.boxNumber ?? null,
        packNumber: sl.packNumber,
        gameName: sl.gameName || '',
        expectedValue: `closed:${prevClosed.kind}`,
        actualValue: `open:${pad3(sl.startTicket ?? 0)}`,
        estimatedDiffDollars: Number((sold * (Number(sl.price) || 0)).toFixed(2)),
        message: `Live Box ${sl.boxNumber} (${sl.gameName || ''} #${sl.packNumber}) reappeared after being ${prevClosed.kind} earlier.`
      });
    } else if (isCountUpOnly(sl, ctx) || !sl.isCountdown) {
      const prev = matchEntry(seenPackLast, sl);
      const openVal = Number(sl.startTicket ?? 0);
      if (prev && openVal < prev.closeTicket) {
        pushIssue({
          issueType: 'OPEN_LOWER_THAN_PREV_CLOSE',
          shiftId: posState.shiftId || null,
          shiftNumber: Number(posState.shiftNumber) || null,
          shiftDate: String(posState.shiftStartedAt || '').slice(0, 10),
          boxNumber: sl.boxNumber ?? null,
          packNumber: sl.packNumber,
          gameName: sl.gameName || '',
          expectedValue: pad3(prev.closeTicket),
          actualValue: pad3(openVal),
          estimatedDiffDollars: Number(((prev.closeTicket - openVal) * (Number(sl.price) || 0)).toFixed(2)),
          message: `Live Box ${sl.boxNumber} (${sl.gameName || ''} #${sl.packNumber}) opens at ${pad3(openVal)}, lower than previous close ${pad3(prev.closeTicket)}.`
        });
      }
    }
  }

  // Include every Shift Integrity Check continue-with-reason override in the nightly integrity email
  const seenOvKeys = new Set();
  const pushIntegrityOverrideIssue = (ov) => {
    if (!ov || !String(ov.reason || '').trim()) return;
    const actor = String(ov.actor || 'user').trim();
    const role = String(ov.role || 'STORE').trim();
    const ts = String(ov.timestamp || posState.shiftStartedAt || '').trim();
    const dedupeKey = ov.id || `${ov.shiftId || ''}|${ov.boxNumber ?? ''}|${ov.packNumber || ''}|${actor}|${ts}|${ov.reason}`;
    if (seenOvKeys.has(dedupeKey)) return;
    seenOvKeys.add(dedupeKey);
    const boxLbl = ov.boxNumber ? `Box ${ov.boxNumber}` : 'Unboxed';
    const gameLbl = ov.gameName ? `${ov.gameName} ` : '';
    const packLbl = ov.packNumber ? `#${ov.packNumber}` : '';
    const whenLbl = ts || 'unknown time';
    pushIssue({
      issueType: 'INTEGRITY_OVERRIDE',
      shiftId: ov.shiftId || posState.shiftId || null,
      shiftNumber: Number(ov.shiftNumber ?? posState.shiftNumber) || null,
      shiftDate: ts.slice(0, 10) || String(posState.shiftStartedAt || '').slice(0, 10),
      boxNumber: ov.boxNumber ?? null,
      packNumber: ov.packNumber || '',
      gameName: ov.gameName || '',
      expectedValue: `${actor} (${role})`,
      actualValue: String(ov.reason).trim().slice(0, 120),
      estimatedDiffDollars: 0,
      message: `Override by ${actor} (${role}) at ${whenLbl}: ${boxLbl} (${gameLbl}${packLbl}) — Reason: "${String(ov.reason).trim()}"`
    });
  };
  for (const ov of (Array.isArray(posState.integrityOverrides) ? posState.integrityOverrides : [])) {
    pushIntegrityOverrideIssue(ov);
  }

  // Also surface STALE_SOLDOUT_CONFLICT & INTEGRITY_OVERRIDE audit entries logged in auditTrail
  for (const ev of (Array.isArray(posState.auditTrail) ? posState.auditTrail : [])) {
    if (!ev) continue;
    if (ev.action === 'INTEGRITY_OVERRIDE') {
      pushIntegrityOverrideIssue(ev);
      continue;
    }
    if (ev.action !== 'STALE_SOLDOUT_CONFLICT') continue;
    pushIssue({
      issueType: 'STALE_SOLDOUT_CONFLICT',
      shiftId: ev.shiftId || posState.shiftId || null,
      shiftNumber: Number(ev.shiftNumber ?? posState.shiftNumber) || null,
      shiftDate: String(ev.timestamp || posState.shiftStartedAt || '').slice(0, 10),
      boxNumber: ev.boxNumber ?? null,
      packNumber: ev.packNumber || '',
      gameName: ev.gameName || '',
      expectedValue: 'active_box',
      actualValue: `stale_sold_out:${ev.source || 'history'}`,
      estimatedDiffDollars: 0,
      message: ev.reason || `Active Box ${ev.boxNumber} pack #${ev.packNumber} conflicted with older SOLD_OUT record.`
    });
  }

  return issues;
}

export async function runNightlyIntegrityCheck({
  stores = [],
  loadPosStateFn,
  dbPool = null,
  isDbConnected = false,
  sendMailFn = null,
  dataDir = '',
  ownerCopyEmail = ''
}) {
  const allIssues = [];
  for (const s of (Array.isArray(stores) ? stores : [])) {
    if (!s || !s.storeId || s.isTestStore || s.storeId === 'store_admin_test_ga' || s.storeId === 'store_admin_test_sc') continue;
    const posState = await loadPosStateFn(s.storeId);
    if (!posState) continue;
    const storeIssues = checkStoreIntegrity(s.storeId, s.storeName, posState);
    allIssues.push(...storeIssues);
  }

  let persistedToDb = false;
  if (allIssues.length > 0 && isDbConnected && dbPool) {
    try {
      for (const iss of allIssues) {
        await dbPool.query(
          `INSERT IGNORE INTO integrity_issues
            (issue_key, store_id, store_name, issue_type, shift_id, shift_number, shift_date, box_number, pack_number, game_name, expected_value, actual_value, estimated_diff_dollars, message)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            iss.issueKey, iss.storeId, iss.storeName, iss.issueType,
            iss.shiftId || null, iss.shiftNumber || null, iss.shiftDate || null,
            iss.boxNumber ?? null, iss.packNumber || null, iss.gameName || null,
            iss.expectedValue ?? null, iss.actualValue ?? null,
            Number(iss.estimatedDiffDollars || 0), String(iss.message || '').slice(0, 500)
          ]
        );
      }
      persistedToDb = true;
    } catch (err) {
      if (err?.code !== 'ER_NO_SUCH_TABLE') {
        console.warn('[IntegrityCheck] MySQL insert warning (using JSON fallback):', err.message);
      }
    }
  }

  if (allIssues.length > 0 && !persistedToDb && dataDir) {
    const filePath = path.join(dataDir, 'integrity_issues.json');
    const existing = readJsonIssues(filePath);
    const seen = new Set(existing.map(x => x?.issueKey).filter(Boolean));
    let changed = false;
    for (const iss of allIssues) {
      if (!seen.has(iss.issueKey)) {
        existing.unshift(iss);
        seen.add(iss.issueKey);
        changed = true;
      }
    }
    if (changed) writeJsonIssuesAtomic(filePath, existing.slice(0, 2000));
  }

  let emailSent = false;
  const copyAddr = String(ownerCopyEmail || '').trim();
  if (allIssues.length > 0 && copyAddr && typeof sendMailFn === 'function') {
    const lines = allIssues.slice(0, 30).map(i =>
      `<li><strong>${escapeHtml(i.storeName || i.storeId)}</strong> — ${escapeHtml(i.issueType)}: ${escapeHtml(i.message)}</li>`
    ).join('');
    const res = await sendMailFn({
      to: copyAddr,
      subject: `LottoTrack Pro Integrity Alert: ${allIssues.length} issue${allIssues.length === 1 ? '' : 's'} found`,
      html: `<p>The nightly read-only integrity check found <strong>${allIssues.length}</strong> issue(s). No reports were modified automatically.</p><ul>${lines}</ul>`
    });
    emailSent = Boolean(res?.ok);
  }

  return {
    checkedStores: (Array.isArray(stores) ? stores : []).filter(s => s && !s.isTestStore && s.storeId !== 'store_admin_test_ga' && s.storeId !== 'store_admin_test_sc').length,
    issuesFound: allIssues.length,
    issues: allIssues,
    persistedToDb,
    emailSent
  };
}

let _nightlyTimer = null;
let _nightlyInterval = null;
export function startNightlyIntegrityScheduler(runFn, { hourLocal = 2 } = {}) {
  if (_nightlyTimer || _nightlyInterval) return;
  const now = new Date();
  const next = new Date(now);
  next.setHours(hourLocal, 0, 0, 0);
  if (next.getTime() <= now.getTime()) next.setDate(next.getDate() + 1);
  const delayMs = Math.max(60_000, next.getTime() - now.getTime());
  _nightlyTimer = setTimeout(() => {
    _nightlyTimer = null;
    Promise.resolve(runFn()).catch(err => console.warn('[IntegrityCheck] Nightly run failed:', err.message));
    _nightlyInterval = setInterval(() => {
      Promise.resolve(runFn()).catch(err => console.warn('[IntegrityCheck] Nightly run failed:', err.message));
    }, 24 * 60 * 60 * 1000);
    if (typeof _nightlyInterval.unref === 'function') _nightlyInterval.unref();
  }, delayMs);
  if (typeof _nightlyTimer.unref === 'function') _nightlyTimer.unref();
}
