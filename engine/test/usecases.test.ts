import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { isUsecase, kindsOf } from '../../examples/kinds';
import { ProjectKindRegistry } from '../../server/kinds';

const EXAMPLES = fileURLToPath(new URL('../../examples', import.meta.url));

// Every node type in a graph, including the nodes inside its clusters.
function typesIn(graph: { nodes?: { type?: string; data?: { graph?: unknown } }[] }): string[] {
  return (graph.nodes ?? []).flatMap((node) => [
    node.type ?? '',
    ...(node.data?.graph ? typesIn(node.data.graph as typeof graph) : []),
  ]);
}

test('every example folder is a use case', () => {
  for (const entry of fs.readdirSync(EXAMPLES, { withFileTypes: true })) {
    if (entry.isDirectory()) assert.ok(isUsecase(entry.name), `${entry.name} is not a use case`);
  }
});

test('each example uses only the kinds of its own use case or its project kinds/', async () => {
  const cache = fs.mkdtempSync(path.join(os.tmpdir(), 'wg-usecase-kinds-'));
  const registry = new ProjectKindRegistry(cache);
  try {
    for (const name of fs.readdirSync(EXAMPLES)) {
      if (!isUsecase(name)) continue;
      const baseKinds = kindsOf(name);
      const snap = await registry.reload(path.join(EXAMPLES, name), new Set(baseKinds.map((k) => k.type)));
      assert.deepEqual(snap.errors, []);
      const kinds = [...baseKinds, ...registry.specs()].map((k) => k.type);
      for (const file of fs.readdirSync(path.join(EXAMPLES, name))) {
        if (!file.endsWith('.wg.json')) continue;
        const graph = JSON.parse(fs.readFileSync(path.join(EXAMPLES, name, file), 'utf8'));
        for (const type of typesIn(graph)) {
          assert.ok(kinds.includes(type), `${name}/${file} uses ${type}, which ${name} does not have`);
        }
      }
    }
  } finally {
    fs.rmSync(cache, { recursive: true, force: true });
  }
});

test('a folder that is not a use case has only the system kinds', () => {
  const types = kindsOf(null).map((k) => k.type);
  assert.ok(types.includes('calcNumber'));
  assert.ok(types.includes('calcText'));
  assert.ok(types.includes('calcExec'));
  assert.ok(types.includes('cluster'));
  assert.ok(!types.includes('calcMatMul'));
});
