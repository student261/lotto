// Restore must follow the server's save counter, not device clocks. Real case (Amigo, Dec 7): the owner's
// PC re-stamped its old 6-book copy during boot, judged it "newer" than the store's 61-book rack, and pushed it over.
import { strict as assert } from 'assert';
import { shouldUseServerState } from '../src/data.js';

const slots = [{ boxNumber: 1, status: 'ACTIVE', packNumber: '0018902' }];
const store = { slots, serverRevision: 7, lastWriterDeviceId: 'store-pc', lastSavedAt: '2026-12-07T02:17:32.845Z' };
const stalePc = { slots, serverRevision: 3, lastSavedAt: '2026-12-07T06:23:05.000Z' }; // later clock, older data

assert.equal(shouldUseServerState(store, stalePc, 'owner-pc'), true, 'stale PC takes the store copy even though its clock says newer');
assert.equal(shouldUseServerState(store, { slots, serverRevision: 7 }, 'owner-pc'), false, 'same revision: local may hold unsent edits, keep it');
assert.equal(shouldUseServerState(store, { slots, serverRevision: 6 }, 'store-pc'), false, 'own last save whose new revision was not stored yet: keep local');
assert.equal(shouldUseServerState(store, { slots }, 'store-pc'), true, 'own device but blank local copy: take server');
assert.equal(shouldUseServerState({ slots }, { slots, lastSavedAt: '2030-01-01T00:00:00Z' }, 'x'), true, 'server copy from before revisions beats a local copy without one');
assert.equal(shouldUseServerState(store, null, 'x'), true, 'new device takes the server copy');
assert.equal(shouldUseServerState(null, stalePc, 'x'), false, 'no server copy: keep local');
assert.equal(shouldUseServerState({ serverRevision: 9 }, stalePc, 'x'), false, 'server copy without slots is ignored');

console.log('restore-newest-state: 8 checks passed');
