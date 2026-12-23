// Real case (Anish, Dec 21): Settings list empty, but the old settings.targetEmails still held Amigo's owner address.
import fs from 'fs';
import os from 'os';
import path from 'path';
import { strict as assert } from 'assert';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'lotto-recipients-'));
process.env.NODE_ENV = 'test';
process.env.NO_SERVER_LISTEN = 'true';
delete process.env.OWNER_REPORT_COPY_EMAIL;
const { resolveReportRecipients } = await import('../server.js');

const store = { storeId: 'store_x' };
assert.deepEqual(resolveReportRecipients('store_x', { settingsReportEmails: [], settings: { targetEmails: 'other@store.com' } }, store), []);
assert.deepEqual(resolveReportRecipients('store_x', { settingsReportEmails: ['Own@Store.com'], settings: { targetEmails: 'other@store.com' } }, store), ['own@store.com']);
assert.deepEqual(resolveReportRecipients('store_x', { settings: { targetEmails: 'legacy@store.com' } }, store), ['legacy@store.com']);
console.log('report-recipients-settings-list: 3 checks passed');
process.exit(0);
