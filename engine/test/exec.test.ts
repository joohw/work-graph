import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Fault, runExec } from '../index';

function codeOf(err: unknown, code: string): boolean {
  return err instanceof Fault && err.code === code;
}

test('exec returns a number', async () => {
  assert.equal(await runExec('return inputs[0] + inputs[1];', [2, 3], 5000), 5);
});

test('exec returns a matrix', async () => {
  assert.deepEqual(await runExec('return [[1, 2], [3, 4]];', [], 5000), [
    [1, 2],
    [3, 4],
  ]);
});

test('output the user code prints does not reach the result', async () => {
  assert.equal(await runExec('console.log("noise"); return 1;', [], 5000), 1);
});

test('exec without a return fails', async () => {
  await assert.rejects(runExec('const x = 1;', [], 5000), (err) => codeOf(err, 'exec.no_return'));
});

test('exec returning an unsupported value fails', async () => {
  await assert.rejects(runExec('return { a: 1 };', [], 5000), (err) => codeOf(err, 'exec.bad_value'));
});

test('exec error reports the line in the user code', async () => {
  await assert.rejects(
    runExec('const x = 1;\nthrow new Error("boom");', [], 5000),
    (err) => codeOf(err, 'exec.error') && (err as Fault).line === 2,
  );
});

test('exec that never ends is stopped at its timeout', async () => {
  await assert.rejects(runExec('while (true) {}', [], 300), (err) => codeOf(err, 'exec.timeout'));
});
