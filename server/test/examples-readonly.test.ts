import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { examplePath } from '../examples';
import { closeProject, deleteGraph, projectState, saveGraph } from '../project';

const EMPTY_DOC = { format: 'work-graph', version: 1, nodes: [], edges: [] };

test('built-in examples are read-only and refuse graph writes', () => {
  const dir = examplePath('llm-benchmark');
  const main = path.join(dir, 'main.wg.json');
  const before = fs.readFileSync(main, 'utf8');
  const state = projectState(dir);
  try {
    assert.equal(state.readOnly, true);
    assert.equal(state.path, path.resolve(dir));
    assert.throws(() => saveGraph('main.wg.json', EMPTY_DOC, undefined, dir), /只读/);
    assert.throws(() => saveGraph('created-in-test.wg.json', EMPTY_DOC, undefined, dir), /只读/);
    assert.throws(() => deleteGraph('main.wg.json', dir), /只读/);
    assert.equal(fs.readFileSync(main, 'utf8'), before);
    assert.equal(fs.existsSync(path.join(dir, 'created-in-test.wg.json')), false);
  } finally {
    closeProject(dir);
  }
});

test('a regular project is writable and reports readOnly false', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wg-writable-'));
  try {
    fs.writeFileSync(path.join(dir, 'main.wg.json'), `${JSON.stringify(EMPTY_DOC, null, 2)}\n`);
    assert.equal(projectState(dir).readOnly, false);
    saveGraph('main.wg.json', { ...EMPTY_DOC, nodes: [{ id: 'n', type: 'calcNumber', data: {} }] }, undefined, dir);
    assert.deepEqual((JSON.parse(fs.readFileSync(path.join(dir, 'main.wg.json'), 'utf8')) as { nodes: unknown[] }).nodes, [
      { id: 'n', type: 'calcNumber', data: {} },
    ]);
  } finally {
    closeProject(dir);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
