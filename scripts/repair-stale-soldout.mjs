#!/usr/bin/env node
// Repair script for stale SOLD_OUT records contradicted by an ACTIVE pack in the same store state.
// DRY-RUN by default. Pass --apply to write changes (creates .bak.<timestamp> first; NEVER deletes records).
// Usage:
//   node scripts/repair-stale-soldout.mjs --file <path/to/pos_state_store_xxx.json> [--apply]
//   node scripts/repair-stale-soldout.mjs --data-dir <path/to/data_dir> [--apply]
import fs from 'node:fs';
import path from 'node:path';
import { isTrulySoldOutRecord, isStrictPackCollision } from '../src/data.js';

const args = process.argv.slice(2);
const apply = args.includes('--apply');
const fileIdx = args.indexOf('--file');
const dirIdx = args.indexOf('--data-dir');

const targetFiles = [];
if (fileIdx >= 0 && args[fileIdx + 1]) {
  targetFiles.push(path.resolve(args[fileIdx + 1]));
} else if (dirIdx >= 0 && args[dirIdx + 1]) {
  const dir = path.resolve(args[dirIdx + 1]);
  for (const name of fs.readdirSync(dir)) {
    if (/^pos_state_.*\.json$/i.test(name)) targetFiles.push(path.join(dir, name));
  }
} else {
  console.error('Usage: node scripts/repair-stale-soldout.mjs (--file <pos_state.json> | --data-dir <dir>) [--apply]');
  process.exit(1);
}

function repairPosState(stateObj) {
  const jur = stateObj.lotteryJurisdiction || stateObj.lotteryState || 'GA';
  const customGames = Array.isArray(stateObj.customGames) ? stateObj.customGames : [];
  const activeSlots = (Array.isArray(stateObj.slots) ? stateObj.slots : []).filter(
    s => s && s.status === 'ACTIVE' && !s.isSoldOut && s.packNumber && s.packNumber !== '---'
  );
  const findings = [];
  const nowIso = new Date().toISOString();

  const checkRecord = (rec, location) => {
    if (!rec || !rec.packNumber || !isTrulySoldOutRecord(rec)) return;
    if (!(rec.status === 'SOLD_OUT' || rec.isSoldOut === true)) return;
    const activeMatch = activeSlots.find(s => isStrictPackCollision(s, rec, customGames, s.jurisdiction || jur));
    if (!activeMatch) return;

    findings.push({
      location,
      activeBox: activeMatch.boxNumber,
      activePack: activeMatch.packNumber,
      activeGame: activeMatch.gameName || '',
      staleBox: rec.boxNumber ?? null,
      stalePack: rec.packNumber,
      staleStatus: rec.status || 'SOLD_OUT'
    });

    if (apply) {
      rec.priorStatusBeforeVoid = rec.status || 'SOLD_OUT';
      rec.status = 'VOID_STALE';
      rec.isSoldOut = false;
      rec.voidedAt = nowIso;
      rec.voidReason = `Contradicted by ACTIVE pack #${activeMatch.packNumber} in Box #${activeMatch.boxNumber}`;
      if (!Array.isArray(stateObj.auditTrail)) stateObj.auditTrail = [];
      stateObj.auditTrail.unshift({
        id: `void_stale_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        action: 'STALE_SOLDOUT_VOIDED',
        location,
        boxNumber: activeMatch.boxNumber,
        staleBoxNumber: rec.boxNumber ?? null,
        packNumber: activeMatch.packNumber,
        gameName: activeMatch.gameName || rec.gameName || '',
        reason: rec.voidReason,
        timestamp: nowIso
      });
    }
  };

  (Array.isArray(stateObj.soldOutThisShift) ? stateObj.soldOutThisShift : []).forEach((so, i) => {
    checkRecord(so, `soldOutThisShift[${i}]`);
  });
  (Array.isArray(stateObj.shiftHistory) ? stateObj.shiftHistory : []).forEach((h, hi) => {
    const label = `shiftHistory[${hi}](shift#${h?.shiftNumber ?? '?'})`;
    (Array.isArray(h?.soldOutSnapshot) ? h.soldOutSnapshot : []).forEach((so, si) => {
      checkRecord(so, `${label}.soldOutSnapshot[${si}]`);
    });
    (Array.isArray(h?.slotsSnapshot) ? h.slotsSnapshot : []).forEach((sl, si) => {
      if (sl && (sl.status === 'SOLD_OUT' || sl.isSoldOut)) {
        checkRecord(sl, `${label}.slotsSnapshot[${si}]`);
      }
    });
  });

  return findings;
}

let totalFindings = 0;
for (const filePath of targetFiles) {
  const raw = fs.readFileSync(filePath, 'utf8');
  const obj = JSON.parse(raw);
  const findings = repairPosState(obj);
  totalFindings += findings.length;
  console.log(`\n[${apply ? 'APPLY' : 'DRY-RUN'}] ${filePath}: ${findings.length} stale SOLD_OUT conflict(s)`);
  for (const f of findings) {
    console.log(`  - ${f.location}: stale box=${f.staleBox} pack=${f.stalePack} contradicted by ACTIVE Box #${f.activeBox} (${f.activeGame} #${f.activePack})`);
  }
  if (apply && findings.length > 0) {
    const ts = new Date().toISOString().replace(/[:.]/g, '-');
    const bakPath = `${filePath}.bak.${ts}`;
    fs.writeFileSync(bakPath, raw, 'utf8');
    const tmpPath = `${filePath}.tmp.${process.pid}`;
    fs.writeFileSync(tmpPath, JSON.stringify(obj, null, 2), 'utf8');
    fs.renameSync(tmpPath, filePath);
    console.log(`  -> Backup saved: ${bakPath}`);
    console.log(`  -> Marked ${findings.length} record(s) VOID_STALE with auditTrail entries (nothing deleted).`);
  }
}

console.log(`\nTotal stale SOLD_OUT conflicts ${apply ? 'voided' : 'found'}: ${totalFindings}`);
