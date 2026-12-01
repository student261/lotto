// Book numbers show the digits of the store's lottery state: Georgia 7, South Carolina 6.
import { strict as assert } from 'assert';
import { formatDisplayPackNumber, setActiveBookDigits, parseLotteryBarcode } from '../src/data.js';

let passed = 0;
const check = (name, fn) => { fn(); passed++; console.log('  ok -', name); };

check('Georgia store (7 digits): Bulldog books show their full book number', () => {
  setActiveBookDigits(7);
  assert.equal(formatDisplayPackNumber('0018902'), '0018902');
  assert.equal(formatDisplayPackNumber('19080018903048'), '0018903');
  assert.equal(formatDisplayPackNumber('1908-001890-2-040'), '0018902');
  assert.equal(formatDisplayPackNumber(parseLotteryBarcode('19080018902040')), '0018902');
});

check('Georgia store: a South Carolina 6-digit pack still shows 6 digits', () => {
  setActiveBookDigits(7);
  assert.equal(formatDisplayPackNumber('045114'), '045114');
  assert.equal(formatDisplayPackNumber({ basePackNumber: '045114', packNumber: '045114' }), '045114');
});

check('South Carolina store (6 digits): book numbers show 6 digits', () => {
  setActiveBookDigits(6);
  assert.equal(formatDisplayPackNumber('0018902'), '001890');
  assert.equal(formatDisplayPackNumber('1714-045114-6-002'), '045114');
});

check('unknown values are left alone', () => {
  setActiveBookDigits(7);
  assert.equal(formatDisplayPackNumber('PACK-A'), 'PACK-A');
  assert.equal(formatDisplayPackNumber('', '—'), '—');
});

setActiveBookDigits(6);
console.log(`\nstate book digits: ${passed} checks passed`);
