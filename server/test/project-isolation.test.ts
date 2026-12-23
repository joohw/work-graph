import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { clearProjectKinds, hostFor, projectKindsFor, reloadProjectKinds } from '../host';
import { closeProject, onProjectChange, openProject, projectState, readGraph, saveGraph } from '../project';

test('multiple opened projects stay isolated across sessions, kinds, reads, writes, and events', async () => {
  const rootA = fs.mkdtempSync(path.join(os.tmpdir(), 'wg-proj-a-'));
  const rootB = fs.mkdtempSync(path.join(os.tmpdir(), 'wg-proj-b-'));
  try {
    fs.writeFileSync(
      path.join(rootA, 'main.wg.json'),
      JSON.stringify({ format: 'work-graph', version: 1, nodes: [{ id: 'a1', type: 'kindA', data: {} }], edges: [] }),
    );
    fs.mkdirSync(path.join(rootA, 'kinds', 'kind-a'), { recursive: true });
    fs.writeFileSync(
      path.join(rootA, 'kinds', 'kind-a', 'kind.json'),
      JSON.stringify({ type: 'kindA', label: 'A', role: 'compute', inputs: [], output: 'number', defaultData: {} }),
    );
    fs.writeFileSync(path.join(rootA, 'kinds', 'kind-a', 'compute.ts'), 'export default () => 11;');

    fs.writeFileSync(
      path.join(rootB, 'main.wg.json'),
      JSON.stringify({ format: 'work-graph', version: 1, nodes: [{ id: 'b1', type: 'kindB', data: {} }], edges: [] }),
    );
    fs.mkdirSync(path.join(rootB, 'kinds', 'kind-b'), { recursive: true });
    fs.writeFileSync(
      path.join(rootB, 'kinds', 'kind-b', 'kind.json'),
      JSON.stringify({ type: 'kindB', label: 'B', role: 'compute', inputs: [], output: 'number', defaultData: {} }),
    );
    fs.writeFileSync(path.join(rootB, 'kinds', 'kind-b', 'compute.ts'), 'export default () => 22;');

    openProject(rootA);
    await reloadProjectKinds(rootA);
    // Opening project B must not close or overwrite project A's session or kinds.
    openProject(rootB);
    await reloadProjectKinds(rootB);

    assert.equal(projectState(rootA).path, path.resolve(rootA));
    assert.equal(projectState(rootB).path, path.resolve(rootB));
    assert.ok(projectKindsFor(rootA).find('kindA'));
    assert.equal(projectKindsFor(rootA).find('kindB'), undefined);
    assert.ok(projectKindsFor(rootB).find('kindB'));
    assert.equal(projectKindsFor(rootB).find('kindA'), undefined);

    assert.ok(hostFor(rootA).kinds.some((k) => k.type === 'kindA'));
    assert.ok(!hostFor(rootA).kinds.some((k) => k.type === 'kindB'));
    assert.ok(hostFor(rootB).kinds.some((k) => k.type === 'kindB'));
    assert.ok(!hostFor(rootB).kinds.some((k) => k.type === 'kindA'));

    const docA = readGraph('main.wg.json', rootA) as { nodes: Array<{ id: string }> };
    const docB = readGraph('main.wg.json', rootB) as { nodes: Array<{ id: string }> };
    assert.equal(docA.nodes[0]?.id, 'a1');
    assert.equal(docB.nodes[0]?.id, 'b1');

    const eventsA: string[] = [];
    const eventsB: string[] = [];
    const offA = onProjectChange((c) => eventsA.push(c), rootA);
    const offB = onProjectChange((c) => eventsB.push(c), rootB);
    try {
      saveGraph('extra.wg.json', { format: 'work-graph', version: 1, nodes: [], edges: [] }, undefined, rootA);
      assert.ok(fs.existsSync(path.join(rootA, 'extra.wg.json')));
      assert.ok(!fs.existsSync(path.join(rootB, 'extra.wg.json')));
    } finally {
      offA();
      offB();
    }
    assert.deepEqual(eventsB, []);
  } finally {
    closeProject(rootA);
    closeProject(rootB);
    clearProjectKinds(rootA);
    clearProjectKinds(rootB);
    fs.rmSync(rootA, { recursive: true, force: true });
    fs.rmSync(rootB, { recursive: true, force: true });
  }
});
