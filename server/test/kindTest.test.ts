import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { SYSTEM_KINDS } from '../../engine';
import { ProjectKindRegistry } from '../kinds';

test('testKind validates view compilation and runs compute unit cases including expectError', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wg-kind-test-'));
  const cache = path.join(root, '.cache');
  const kindDir = path.join(root, 'kinds', 'draw-board');
  fs.mkdirSync(kindDir, { recursive: true });

  try {
    fs.writeFileSync(
      path.join(kindDir, 'kind.json'),
      JSON.stringify({
        type: 'drawBoard',
        version: 1,
        label: '画板',
        role: 'compute',
        inputs: [],
        output: 'matrix',
        defaultData: { size: 3, pixels: [0, 0, 0, 0, 0, 0, 0, 0, 0] },
      }),
      'utf8',
    );
    fs.writeFileSync(
      path.join(kindDir, 'compute.ts'),
      `export default function compute(data: { size?: number; pixels?: number[] }) {
  const size = Number(data.size ?? 3);
  const pixels = Array.isArray(data.pixels) ? data.pixels : [];
  if (pixels.length !== size * size) throw new Error('pixels length mismatch');
  const matrix: number[][] = [];
  for (let r = 0; r < size; r++) {
    matrix.push(pixels.slice(r * size, (r + 1) * size).map((v) => (v ? 1 : 0)));
  }
  return matrix;
}`,
      'utf8',
    );
    fs.writeFileSync(
      path.join(kindDir, 'view.tsx'),
      `import type { NodeContentProps } from 'work-graph/ui';
export default function View({ data, updateNode }: NodeContentProps) {
  return <button onClick={() => updateNode({ pixels: [1, 0, 0, 0, 0, 0, 0, 0, 0] })}>{String(data.size ?? 3)}</button>;
}`,
      'utf8',
    );
    fs.writeFileSync(
      path.join(kindDir, 'tests.json'),
      JSON.stringify([
        {
          name: '全 0 像素输出全 0 矩阵',
          data: { size: 2, pixels: [0, 0, 0, 0] },
          expected: [
            [0, 0],
            [0, 0],
          ],
        },
        {
          name: '单个像素置 1 映射正确位置',
          data: { size: 2, pixels: [0, 1, 0, 0] },
          expected: [
            [0, 1],
            [0, 0],
          ],
        },
        {
          name: '像素长度不匹配时报错',
          data: { size: 3, pixels: [0, 1] },
          expectError: { code: 'compute.failed', messageContains: 'pixels length mismatch' },
        },
      ]),
      'utf8',
    );

    const registry = new ProjectKindRegistry(cache);
    await registry.reload(root, new Set(SYSTEM_KINDS.map((k) => k.type)));
    const report = await registry.testKind('drawBoard');
    assert.equal(report.ok, true);
    assert.equal(report.view.checked, true);
    assert.equal(report.view.ok, true);
    assert.equal(report.total, 3);
    assert.equal(report.passed, 3);
    assert.equal(report.failed, 0);

    // Override cases with a failing assertion reports actual vs expected cleanly.
    const failReport = await registry.testKind('drawBoard', [
      { name: 'wrong expected', data: { size: 2, pixels: [1, 0, 0, 0] }, expected: [[0, 0], [0, 0]] },
    ]);
    assert.equal(failReport.ok, false);
    assert.equal(failReport.failed, 1);
    assert.equal(failReport.cases[0].error?.code, 'test.assertion_failed');
    assert.deepEqual(failReport.cases[0].actual, [[1, 0], [0, 0]]);

    // Broken view.tsx fails the view check with a compile error and line number.
    fs.writeFileSync(path.join(kindDir, 'view.tsx'), 'export default function View( { return <div/>; }', 'utf8');
    await registry.reload(root, new Set(SYSTEM_KINDS.map((k) => k.type)));
    const brokenViewReport = await registry.testKind('drawBoard');
    assert.equal(brokenViewReport.ok, false);
    assert.equal(brokenViewReport.view.ok, false);
    assert.equal(brokenViewReport.view.error?.code, 'kind.compile_error');
    assert.equal(typeof brokenViewReport.view.error?.line, 'number');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
