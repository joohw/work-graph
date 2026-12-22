import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatElapsed } from './calc';

test('formatElapsed picks a unit for the duration and never rounds a real computation down to zero', () => {
  assert.equal(formatElapsed(0), '<1ms');
  assert.equal(formatElapsed(0.4), '<1ms');
  assert.equal(formatElapsed(1), '1ms');
  assert.equal(formatElapsed(12.4), '12ms');
  assert.equal(formatElapsed(999.4), '999ms');
  assert.equal(formatElapsed(999.5), '1.0s');
  assert.equal(formatElapsed(1000), '1.0s');
  assert.equal(formatElapsed(1420), '1.4s');
  assert.equal(formatElapsed(59949), '59.9s');
  assert.equal(formatElapsed(59960), '1m 0s');
  assert.equal(formatElapsed(60000), '1m 0s');
  assert.equal(formatElapsed(112000), '1m 52s');
  assert.equal(formatElapsed(3599999), '59m 59s');
  assert.equal(formatElapsed(3600000), '1h 0m');
  assert.equal(formatElapsed(3930000), '1h 5m');
});
