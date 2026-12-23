import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  clampNodeHeight,
  DEFAULT_PROJECT_KIND_HEIGHT,
  MAX_NODE_HEIGHT,
  minHeightForPorts,
  PORT_HANDLE_PITCH,
  resolveNodeMinHeight,
} from './nodeHeight';

test('node height grows with the number of ports so handles keep a minimum gap', () => {
  assert.equal(minHeightForPorts(0), 0);
  assert.equal(minHeightForPorts(-2), 0);
  assert.equal(minHeightForPorts(1), 2 * PORT_HANDLE_PITCH);
  assert.equal(minHeightForPorts(3), 4 * PORT_HANDLE_PITCH);
  assert.equal(minHeightForPorts(5), 6 * PORT_HANDLE_PITCH);
  assert.equal(minHeightForPorts(9), 10 * PORT_HANDLE_PITCH);
  // Five ports need 108px, nine need 180px.
  assert.equal(minHeightForPorts(5), 108);
  assert.equal(minHeightForPorts(9), 180);
});

test('node height helper ignores non-finite values and floors fractional counts', () => {
  assert.equal(minHeightForPorts(Number.NaN), 0);
  assert.equal(minHeightForPorts(Number.POSITIVE_INFINITY), 0);
  assert.equal(minHeightForPorts(3.9), minHeightForPorts(3));
});

test('node min height resolves explicit pixels, auto port spacing, and the 180px project default', () => {
  assert.equal(DEFAULT_PROJECT_KIND_HEIGHT, 180);
  assert.equal(resolveNodeMinHeight('auto', 9), 180);
  assert.equal(resolveNodeMinHeight('auto', 5), 108);
  assert.equal(resolveNodeMinHeight('auto', 0), 0);
  assert.equal(resolveNodeMinHeight(240, 9), 240);
  assert.equal(resolveNodeMinHeight(undefined, 9, DEFAULT_PROJECT_KIND_HEIGHT), 180);
  assert.equal(resolveNodeMinHeight(undefined, 9), 0);
});

test('dragged node heights are clamped to the built-in 960px maximum', () => {
  assert.equal(MAX_NODE_HEIGHT, 960);
  assert.equal(clampNodeHeight(123.4), 123);
  assert.equal(clampNodeHeight(960), 960);
  assert.equal(clampNodeHeight(1200), 960);
  assert.equal(clampNodeHeight(-5), 1);
  assert.equal(clampNodeHeight(Number.NaN), 960);
});
