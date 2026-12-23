import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { MemoryRunStore, RunManager, SYSTEM_KINDS, type Host } from '../../engine';
import { ProjectKindRegistry, serializeKind } from '../kinds';

function tempProject(): { root: string; cache: string; cleanup: () => void } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wg-kinds-'));
  const cache = path.join(root, '.cache');
  return {
    root,
    cache,
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}

function writeKind(
  projectDir: string,
  dirName: string,
  files: { manifest: Record<string, unknown>; compute?: string; view?: string },
): string {
  const kindDir = path.join(projectDir, 'kinds', dirName);
  fs.mkdirSync(kindDir, { recursive: true });
  fs.writeFileSync(path.join(kindDir, 'kind.json'), JSON.stringify(files.manifest, null, 2), 'utf8');
  if (files.compute !== undefined) fs.writeFileSync(path.join(kindDir, 'compute.ts'), files.compute, 'utf8');
  if (files.view !== undefined) fs.writeFileSync(path.join(kindDir, 'view.tsx'), files.view, 'utf8');
  return kindDir;
}

test('ProjectKindRegistry loads kind packages, compiles compute in isolated worker, and records kind version on RunRecord', async () => {
  const { root, cache, cleanup } = tempProject();
  try {
    writeKind(root, 'scale-add', {
      manifest: {
        type: 'scaleAdd',
        version: 2,
        label: '缩放加',
        role: 'compute',
        inputs: [{ id: 'in', type: 'number' }],
        output: 'number',
        defaultData: { factor: 3, bias: 1 },
        ui: {
          controls: [
            { type: 'slider', field: 'factor', label: '倍率', min: 1, max: 10, step: 1 },
            { type: 'number', field: 'bias', label: '偏置' },
          ],
        },
      },
      compute: `export default function compute(data: { factor?: number; bias?: number }, inputs: number[]) {
  const x = Number(inputs[0] ?? 0);
  return x * (data.factor ?? 1) + (data.bias ?? 0);
}`,
      view: `import { useState } from 'react';
import { Handle, Position } from '@xyflow/react';
import { displayValue, type NodeContentProps } from 'work-graph/ui';
export default function View({ data, value, updateNode }: NodeContentProps) {
  const [hover, setHover] = useState(false);
  return (
    <div onMouseEnter={() => setHover(true)}>
      <button onClick={() => updateNode({ factor: 5 })}>{hover ? 'go' : 'set'}</button>
      <output>{displayValue(value)}</output>
    </div>
  );
}`,
    });

    const registry = new ProjectKindRegistry(cache);
    const reserved = new Set(SYSTEM_KINDS.map((k) => k.type));
    const snap = await registry.reload(root, reserved);
    assert.equal(snap.errors.length, 0);
    assert.equal(snap.entries.length, 1);

    const serialized = serializeKind(snap.entries[0].spec);
    assert.equal(serialized.type, 'scaleAdd');
    assert.equal(serialized.version, 2);
    assert.ok(serialized.hash && serialized.hash.length === 12);

    const view = await registry.compiledView('scaleAdd');
    assert.equal(view.hash, serialized.hash);
    assert.match(view.code, /__WG_HOST__/);
    assert.doesNotMatch(view.code, /from ["']react["']/);
    assert.doesNotMatch(view.code, /from ["']@xyflow\/react["']/);

    const host: Host = {
      get kinds() {
        return [...SYSTEM_KINDS, ...registry.specs()];
      },
      readModule: () => {
        throw new Error('unused');
      },
      readWeights: () => ({}),
    };
    const manager = new RunManager({ store: new MemoryRunStore(), host });
    const started = await manager.start('play', {
      nodes: [
        { id: 'n1', type: 'calcNumber', data: { value: 4, initial: 4 } },
        { id: 's1', type: 'scaleAdd', data: { factor: 3, bias: 2 } },
      ],
      edges: [{ id: 'e1', source: 'n1', target: 's1', targetHandle: 'in' }],
    });
    const done = await manager.wait(started.id);
    assert.ok(done);
    assert.equal(done.status, 'succeeded');
    assert.equal(done.report?.nodes.s1.value, 14);
    assert.deepEqual(done.kinds, {
      scaleAdd: { version: 2, hash: serialized.hash },
    });

    // Updating compute changes hash and runs updated code without stale cache.
    writeKind(root, 'scale-add', {
      manifest: {
        type: 'scaleAdd',
        version: 3,
        label: '缩放加',
        inputs: [{ id: 'in', type: 'number' }],
        output: 'number',
        defaultData: { factor: 10 },
      },
      compute: `export default function compute(data: { factor?: number }, inputs: number[]) {
  return Number(inputs[0] ?? 0) * (data.factor ?? 1);
}`,
    });
    const snap2 = await registry.reload(root, reserved);
    assert.notEqual(snap2.entries[0].info.hash, serialized.hash);
    const started2 = await manager.start('play', {
      nodes: [
        { id: 'n1', type: 'calcNumber', data: { value: 4, initial: 4 } },
        { id: 's1', type: 'scaleAdd', data: { factor: 10 } },
      ],
      edges: [{ id: 'e1', source: 'n1', target: 's1', targetHandle: 'in' }],
    });
    const done2 = await manager.wait(started2.id);
    assert.equal(done2?.report?.nodes.s1.value, 40);
    assert.equal(done2?.kinds?.scaleAdd?.version, 3);

    // Deleting the kind makes graphs referencing it fail with node.unknown_kind instead of crashing.
    fs.rmSync(path.join(root, 'kinds', 'scale-add'), { recursive: true, force: true });
    await registry.reload(root, reserved);
    const started3 = await manager.start('play', {
      nodes: [{ id: 's1', type: 'scaleAdd', data: {} }],
      edges: [],
    });
    const done3 = await manager.wait(started3.id);
    assert.equal(done3?.status, 'failed');
    assert.equal(done3?.report?.nodes.s1.error?.code, 'node.unknown_kind');
  } finally {
    cleanup();
  }
});

test('ProjectKindRegistry refuses system kind collisions and reports compute line errors', async () => {
  const { root, cache, cleanup } = tempProject();
  try {
    writeKind(root, 'conflict', {
      manifest: { type: 'calcNumber', label: '冲突' },
    });
    writeKind(root, 'broken', {
      manifest: { type: 'brokenNode', label: '报错节点', output: 'number' },
      compute: `export default function compute() {
  const a = 1;
  throw new Error('boom on line 3');
}`,
    });

    const registry = new ProjectKindRegistry(cache);
    const reserved = new Set(SYSTEM_KINDS.map((k) => k.type));
    const snap = await registry.reload(root, reserved);
    assert.equal(snap.errors.length, 1);
    assert.equal(snap.errors[0].code, 'kind.conflict');
    assert.equal(snap.entries.length, 1);
    assert.equal(snap.entries[0].spec.type, 'brokenNode');

    const host: Host = {
      get kinds() {
        return [...SYSTEM_KINDS, ...registry.specs()];
      },
      readModule: () => {
        throw new Error('unused');
      },
      readWeights: () => ({}),
    };
    const manager = new RunManager({ store: new MemoryRunStore(), host });
    const started = await manager.start('play', {
      nodes: [{ id: 'b1', type: 'brokenNode', data: {} }],
      edges: [],
    });
    const done = await manager.wait(started.id);
    assert.equal(done?.status, 'failed');
    assert.equal(done?.report?.nodes.b1.error?.code, 'compute.failed');
    assert.match(done?.report?.nodes.b1.error?.message ?? '', /boom on line 3/);
    assert.equal(done?.report?.nodes.b1.error?.line, 3);
  } finally {
    cleanup();
  }
});
