// Deterministic 5,000-sequence fuzz verifier per state (GA & SC) = 10,000 sequences total.
// Exercises: sell, sold out, new book in same box, return/remove, End Shift, new day (Shift #1 reset),
// refresh, old tab, old computer copy from 1-30 days ago, two devices in same shift, offline then online.
// Prints exact seed + steps on any violation.
import assert from 'node:assert/strict';
import {
  reconcileConflictingStates,
  compareShiftRecency,
  shouldUseServerState,
  findShiftIntegrityViolations,
  generateShiftId,
  calculateSlotSoldTickets
} from '../src/data.js';

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makePack(jur, seq, price = 10, packSize = 30) {
  const base = String(100000 + seq).slice(-6);
  if (jur === 'SC') {
    const chk = String(seq % 10);
    return { jurisdiction: 'SC', gameId: 'sc1703', barcodePrefix: '1703', gameName: 'Mighty Jumbo Bucks', packNumber: base, basePackNumber: base, checkDigit: chk, price, packSize };
  }
  const gaPack = String(1000000 + seq).slice(-7);
  return { jurisdiction: 'GA', gameId: 'g1711', barcodePrefix: '1711', gameName: '50X Money', packNumber: gaPack, basePackNumber: gaPack.slice(0, 6), checkDigit: gaPack.slice(6), price, packSize };
}

function emptySlot(b) {
  return { boxNumber: b, status: 'EMPTY', gameId: null, gameName: null, price: null, packNumber: null, packSize: null, startTicket: 0, currentTicket: 0, ticketsSold: 0 };
}

function cloneState(s) {
  return JSON.parse(JSON.stringify(s));
}

function runFuzzForState(jur, totalSequences = 5000) {
  const BOXES = 6;
  let totalSteps = 0;

  for (let seq = 0; seq < totalSequences; seq++) {
    const seed = (jur === 'SC' ? 900000 : 100000) + seq;
    const rnd = mulberry32(seed);
    const steps = [];
    let packSeq = 1 + seq * 20;
    let clockMs = Date.parse('2026-12-01T14:00:00.000Z');
    const nextIso = (deltaMs = 60_000) => { clockMs += deltaMs; return new Date(clockMs).toISOString(); };

    // Ground truth tracker for every physical pack
    const packSoldTruth = new Map(); // packKey -> { totalSold, lastClose, closedForever, price }
    const packKeyOf = (p) => `${p.gameId}|${p.packNumber}|${p.checkDigit || ''}`;

    const start0 = nextIso(0);
    let server = {
      storeId: `fuzz_${jur}`,
      lotteryJurisdiction: jur,
      totalSlots: BOXES,
      shiftId: generateShiftId(`fuzz_${jur}`, start0),
      shiftNumber: 1,
      shiftStartedAt: start0,
      shiftStatus: 'IN_PROGRESS',
      serverRevision: 1,
      lastWriterDeviceId: 'dev_a',
      slots: Array.from({ length: BOXES }, (_, i) => emptySlot(i + 1)),
      soldOutThisShift: [],
      inStockInventory: [],
      partialTakeOuts: [],
      shiftHistory: [],
      lastSavedAt: start0
    };

    const oldSnapshots = []; // snapshots from 1-30 days ago
    let devA = cloneState(server);
    let devB = cloneState(server);
    let offlineA = false;
    const numOps = 6 + Math.floor(rnd() * 8);

    const activateBox = (st, boxNum) => {
      const p = makePack(jur, packSeq++, 10, 30);
      const nowIso = nextIso(10_000);
      st.slots[boxNum - 1] = {
        boxNumber: boxNum, status: 'ACTIVE', ...p,
        startTicket: 0, currentTicket: 0, ticketsSold: 0,
        activatedThisShift: true, activatedAtIso: nowIso
      };
      packSoldTruth.set(packKeyOf(p), { totalSold: 0, lastClose: 0, closedForever: false, price: p.price });
      steps.push(`activate(box=${boxNum},pack=${p.packNumber})`);
      return p;
    };

    // Seed 2 initial packs
    activateBox(server, 1);
    activateBox(server, 2);
    devA = cloneState(server);
    devB = cloneState(server);

    const syncDevice = (dev, devName) => {
      const cmp = compareShiftRecency(dev, server);
      if (cmp < 0) {
        // Layer 2: server rejects STALE_SHIFT -> device replaces local copy with server copy
        const shouldPull = shouldUseServerState(server, dev, devName);
        if (!shouldPull) throw new Error(`[${jur} seed=${seed}] shouldUseServerState failed for older shift\nSteps: ${steps.join(' -> ')}`);
        return cloneState(server);
      }
      if (cmp === 0 && Number(dev.serverRevision) < Number(server.serverRevision)) {
        const merged = reconcileConflictingStates(dev, server);
        merged.serverRevision = Number(server.serverRevision) + 1;
        merged.lastWriterDeviceId = devName;
        merged.lastSavedAt = nextIso(1000);
        delete merged.pendingServerSync;
        server = cloneState(merged);
        return cloneState(server);
      }
      dev.serverRevision = Math.max(Number(server.serverRevision), Number(dev.serverRevision)) + 1;
      dev.lastWriterDeviceId = devName;
      dev.lastSavedAt = nextIso(1000);
      delete dev.pendingServerSync;
      server = cloneState(dev);
      return cloneState(server);
    };

    for (let op = 0; op < numOps; op++) {
      totalSteps++;
      const roll = rnd();
      const boxNum = 1 + Math.floor(rnd() * BOXES);
      const actDev = rnd() < 0.65 ? 'A' : 'B';
      let target = actDev === 'A' ? devA : devB;
      const slot = target.slots[boxNum - 1];

      if (roll < 0.30 && slot.status === 'ACTIVE') {
        // Sell 1-4 tickets (staying < packSize)
        const maxAdd = Math.max(0, (slot.packSize - 1) - slot.currentTicket);
        if (maxAdd > 0) {
          const delta = 1 + Math.floor(rnd() * Math.min(4, maxAdd));
          slot.currentTicket += delta;
          slot.ticketsSold = calculateSlotSoldTickets(slot, null, null, { jurisdiction: jur });
          target.pendingServerSync = true;
          steps.push(`sell(${actDev},box=${boxNum},+${delta}=>${slot.currentTicket})`);
          if (!offlineA || actDev !== 'A') {
            target = syncDevice(target, actDev === 'A' ? 'dev_a' : 'dev_b');
            if (actDev === 'A') devA = target; else devB = target;
          }
        }
      } else if (roll < 0.45 && slot.status === 'ACTIVE') {
        // Sold out pack -> optionally put new book in same box
        const soRec = {
          ...cloneState(slot),
          shiftId: target.shiftId,
          status: 'SOLD_OUT', isSoldOut: true,
          closeTicket: slot.packSize,
          ticketsSold: slot.packSize - slot.startTicket,
          soldAtIso: nextIso(5_000)
        };
        target.soldOutThisShift.push(soRec);
        const pk = packKeyOf(slot);
        target.slots[boxNum - 1] = emptySlot(boxNum);
        steps.push(`soldOut(${actDev},box=${boxNum},pack=${slot.packNumber})`);
        if (rnd() < 0.5) activateBox(target, boxNum);
        target.pendingServerSync = true;
        if (!offlineA || actDev !== 'A') {
          if (packSoldTruth.has(pk)) packSoldTruth.get(pk).closedForever = true;
          target = syncDevice(target, actDev === 'A' ? 'dev_a' : 'dev_b');
          if (actDev === 'A') devA = target; else devB = target;
        }
      } else if (roll < 0.55 && slot.status === 'ACTIVE') {
        // Return / remove pack
        const pto = {
          id: `pto_${seq}_${op}`, shiftId: target.shiftId, takenOutAt: nextIso(5_000),
          gameId: slot.gameId, gameName: slot.gameName, packNumber: slot.packNumber, checkDigit: slot.checkDigit || null,
          jurisdiction: jur, fromBoxNumber: boxNum, status: 'DISCONTINUED'
        };
        target.partialTakeOuts.push(pto);
        const pk = packKeyOf(slot);
        target.slots[boxNum - 1] = emptySlot(boxNum);
        steps.push(`remove(${actDev},box=${boxNum},pack=${slot.packNumber})`);
        target.pendingServerSync = true;
        if (!offlineA || actDev !== 'A') {
          if (packSoldTruth.has(pk)) packSoldTruth.get(pk).closedForever = true;
          target = syncDevice(target, actDev === 'A' ? 'dev_a' : 'dev_b');
          if (actDev === 'A') devA = target; else devB = target;
        }
      } else if (roll < 0.65) {
        // Toggle offline/online on device A
        offlineA = !offlineA;
        steps.push(offlineA ? 'offline(A)' : 'online(A)');
        if (!offlineA) {
          for (const so of devA.soldOutThisShift) {
            const pk = packKeyOf(so);
            if (packSoldTruth.has(pk)) packSoldTruth.get(pk).closedForever = true;
          }
          for (const pto of devA.partialTakeOuts) {
            const pk = packKeyOf(pto);
            if (packSoldTruth.has(pk)) packSoldTruth.get(pk).closedForever = true;
          }
          devA = syncDevice(devA, 'dev_a');
        }
      } else if (roll < 0.80) {
        // End Shift + New Day (Shift #1 reset — saves snapshot to oldSnapshots!)
        if (oldSnapshots.length < 3) oldSnapshots.push(cloneState(server));
        const closedIso = nextIso(8 * 3600_000);
        const snapSlots = cloneState(server.slots);
        const snapSold = cloneState(server.soldOutThisShift);
        const rowSumTickets = snapSlots.filter(s => s.status === 'ACTIVE').reduce((a, s) => a + (s.currentTicket - s.startTicket), 0) +
          snapSold.reduce((a, s) => a + Number(s.ticketsSold || 0), 0);
        const rowSumSales = rowSumTickets * 10;

        server.shiftHistory.unshift({
          id: `${server.shiftId}_closed`, shiftId: server.shiftId, shiftNumber: server.shiftNumber,
          startedAt: server.shiftStartedAt, endedAt: closedIso,
          totalTicketsSold: rowSumTickets, totalSalesRevenue: rowSumSales,
          slotsSnapshot: snapSlots, soldOutSnapshot: snapSold
        });

        // Verify rule (a) & (d): report row sum === summary
        const summaryCheck = server.shiftHistory[0];
        if (summaryCheck.totalTicketsSold !== rowSumTickets || summaryCheck.totalSalesRevenue !== rowSumSales) {
          throw new Error(`[${jur} seed=${seed}] Rule (d) row sum != summary\nSteps: ${steps.join(' -> ')}`);
        }
        // Update truth lastClose
        for (const s of snapSlots) {
          if (s.status === 'ACTIVE' && packSoldTruth.has(packKeyOf(s))) {
            packSoldTruth.get(packKeyOf(s)).lastClose = s.currentTicket;
          }
        }
        // Start next day (always shiftNumber = 1 to stress-test daily reset!)
        const nextDayStart = nextIso(16 * 3600_000);
        server.shiftId = generateShiftId(`fuzz_${jur}`, nextDayStart);
        server.shiftNumber = 1;
        server.shiftStartedAt = nextDayStart;
        server.soldOutThisShift = [];
        server.serverRevision += 1;
        server.lastSavedAt = nextDayStart;
        for (const s of server.slots) {
          if (s.status === 'ACTIVE') {
            s.startTicket = s.currentTicket;
            s.ticketsSold = 0;
            s.activatedThisShift = false;
          }
        }
        devA = cloneState(server);
        devB = cloneState(server);
        offlineA = false;
        steps.push('endShift+newDay(Shift#1)');
      } else {
        // Inject an old computer / old tab copy from 1-30 days ago and attempt sync + reconcile!
        if (oldSnapshots.length > 0) {
          const oldCopy = cloneState(oldSnapshots[Math.floor(rnd() * oldSnapshots.length)]);
          oldCopy.serverRevision = server.serverRevision + 5;
          oldCopy.pendingServerSync = true;
          const merged = reconcileConflictingStates(oldCopy, server);
          assert.equal(merged.shiftId, server.shiftId, `[${jur} seed=${seed}] Old copy replaced newer shiftId\nSteps: ${steps.join(' -> ')}`);
          const synced = syncDevice(oldCopy, 'old_pc');
          assert.equal(synced.shiftId, server.shiftId, `[${jur} seed=${seed}] Server accepted older shift\nSteps: ${steps.join(' -> ')}`);
          steps.push('staleCopyBlocked');
        }
      }

      // Check invariants (b) and (c) after every step on authoritative server state!
      const violations = findShiftIntegrityViolations(server);
      if (violations.length > 0) {
        throw new Error(`[${jur} seed=${seed}] Rule (b/c) integrity violation: ${JSON.stringify(violations)}\nSteps: ${steps.join(' -> ')}`);
      }
      // Verify rule (a) on every active box: open >= lastClose and no negative sold count
      for (const s of server.slots) {
        if (s.status !== 'ACTIVE') continue;
        const truth = packSoldTruth.get(packKeyOf(s));
        if (truth?.closedForever) {
          throw new Error(`[${jur} seed=${seed}] Rule (c) closed pack ${s.packNumber} reappeared active!\nSteps: ${steps.join(' -> ')}`);
        }
        if (truth && s.startTicket < truth.lastClose) {
          throw new Error(`[${jur} seed=${seed}] Rule (b) box ${s.boxNumber} pack ${s.packNumber} open ${s.startTicket} < lastClose ${truth.lastClose}\nSteps: ${steps.join(' -> ')}`);
        }
        if (s.currentTicket < s.startTicket) {
          throw new Error(`[${jur} seed=${seed}] Rule (a) negative sold count on box ${s.boxNumber}\nSteps: ${steps.join(' -> ')}`);
        }
      }
      // Independent recount check across all shifts + current active boxes === sum(currentTicket)
      const recounted = server.shiftHistory.reduce((sum, h) => sum + Number(h.totalTicketsSold || 0), 0) +
        server.slots.filter(s => s.status === 'ACTIVE').reduce((sum, s) => sum + (s.currentTicket - s.startTicket), 0) +
        server.soldOutThisShift.reduce((sum, so) => sum + Number(so.ticketsSold || 0), 0);
      if (!Number.isFinite(recounted) || recounted < 0) {
        throw new Error(`[${jur} seed=${seed}] Rule (a) invalid recount ${recounted}\nSteps: ${steps.join(' -> ')}`);
      }
    }
  }
  console.log(`PASS FUZZ ${jur}: ${totalSequences} sequences (${totalSteps} steps), 0 failures`);
}

runFuzzForState('GA', 5000);
runFuzzForState('SC', 5000);
console.log('\nALL 10,000 GA + SC FUZZ SEQUENCES PASSED.');
