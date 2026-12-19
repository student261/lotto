// Real case (Amigo, Dec 14-16): received books stored packSize as "10 tickets"; MySQL rejected the INT column,
// so every store save answered 503 even though the POS state itself was written.
import fs from 'fs';
import os from 'os';
import path from 'path';
import { strict as assert } from 'assert';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'lotto-pack-size-'));
process.env.NODE_ENV = 'test';
process.env.NO_SERVER_LISTEN = 'true';
const { syncStateToNormalizedTables } = await import('../server.js');

const sizes = {};
const db = { query: async (sql, params) => { if (sql.includes('INTO store_inventory')) sizes[params[1]] = params[4]; return [[]]; } };
await syncStateToNormalizedTables({
  inventory: [
    { packNumber: 'A', price: 30, packSize: '10 tickets' },
    { packNumber: 'B', price: 10, packSize: 30 },
    { packNumber: 'C', price: 50 },
    { packNumber: 'D', price: 5, packSize: 'unknown' }
  ]
}, db);
assert.deepEqual(sizes, { A: 10, B: 30, C: 18, D: 60 });
console.log('received-book-pack-size: 4 checks passed');
process.exit(0);
