import assert from 'node:assert/strict';
import { test } from 'node:test';
import { UndoStack } from './history';

// Lets the event loop finish the current turn, as the gap between two user events does.
const nextTurn = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

test('undo returns the document from before the edit, and redo returns it again', async () => {
  const s = new UndoStack<string>();
  s.record('a');
  assert.equal(s.undo('b'), 'a');
  assert.equal(s.redo('a'), 'b');
  assert.equal(s.canRedo, false);
});

test('a new edit after an undo clears the redo', async () => {
  const s = new UndoStack<string>();
  s.record('a');
  s.undo('b');
  await nextTurn();
  s.record('c');
  assert.equal(s.canRedo, false);
});

test('edits made in one turn of the event loop are one step', async () => {
  const s = new UndoStack<string>();
  s.record('a');
  s.record('b');
  assert.equal(s.undo('c'), 'a');
  assert.equal(s.canUndo, false);
});

test('a run of edits under one key is one step, while the key keeps coming within a second', async () => {
  const s = new UndoStack<string>();
  s.record('a', 'data:x', 0);
  await nextTurn();
  s.record('b', 'data:x', 400);
  await nextTurn();
  s.record('c', 'data:x', 1300);
  assert.equal(s.undo('d'), 'a');
  assert.equal(s.canUndo, false);
});

test('a different key, or a pause of more than a second, starts a new step', async () => {
  const s = new UndoStack<string>();
  s.record('a', 'data:x', 0);
  await nextTurn();
  s.record('b', 'data:y', 100);
  await nextTurn();
  s.record('c', 'data:y', 3000);
  assert.equal(s.undo('d'), 'c');
  assert.equal(s.undo('c'), 'b');
  assert.equal(s.undo('b'), 'a');
  assert.equal(s.canUndo, false);
});

test('an undo ends the run it belongs to, so the next edit under that key is a new step', async () => {
  const s = new UndoStack<string>();
  s.record('a', 'data:x', 0);
  await nextTurn();
  assert.equal(s.undo('b'), 'a');
  await nextTurn();
  s.record('c', 'data:x', 10);
  assert.equal(s.canUndo, true);
  assert.equal(s.undo('d'), 'c');
});

test('the history keeps at most 100 steps', async () => {
  const s = new UndoStack<number>();
  for (let i = 0; i < 105; i++) {
    s.record(i);
    await nextTurn();
  }
  let steps = 0;
  while (s.undo(-1) !== undefined) steps++;
  assert.equal(steps, 100);
});

test('reset forgets both directions', async () => {
  const s = new UndoStack<string>();
  s.record('a');
  s.undo('b');
  s.reset();
  assert.equal(s.canUndo, false);
  assert.equal(s.canRedo, false);
});
