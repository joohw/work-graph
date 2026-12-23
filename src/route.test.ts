import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatRoute, parseRoute, projectRouteKey, sameRoute, withoutRunRoute, withRunRoute } from './route';

test('parseRoute resolves home, managed project, example, run history, and legacy project query routes', () => {
  assert.deepEqual(parseRoute('/', ''), { kind: 'home' });
  assert.deepEqual(parseRoute('/unknown/path', ''), { kind: 'home' });
  assert.deepEqual(parseRoute('/projects/geo-audit', ''), {
    kind: 'managed',
    id: 'geo-audit',
  });
  assert.deepEqual(parseRoute('/projects/geo-audit/runs/run-2b81311e', ''), {
    kind: 'managed',
    id: 'geo-audit',
    runId: 'run-2b81311e',
  });
  assert.deepEqual(parseRoute('/examples/cellular-automaton-art', ''), {
    kind: 'example',
    name: 'cellular-automaton-art',
  });
  assert.deepEqual(parseRoute('/examples/mnist/runs/run-abc', ''), {
    kind: 'example',
    name: 'mnist',
    runId: 'run-abc',
  });
  assert.deepEqual(parseRoute('/', '?project=D%3A%5Cwork-graph%5Cexamples%5Cmnist&run=run-xyz'), {
    kind: 'project',
    path: 'D:\\work-graph\\examples\\mnist',
    runId: 'run-xyz',
  });
});

test('formatRoute, sameRoute, and run route helpers round-trip routes', () => {
  const routes = [
    { kind: 'home' } as const,
    { kind: 'managed', id: 'my-proj' } as const,
    { kind: 'managed', id: 'my-proj', runId: 'run-1' } as const,
    { kind: 'example', name: 'cellular-automaton-art' } as const,
    { kind: 'example', name: 'cellular-automaton-art', runId: 'run-2' } as const,
    { kind: 'project', path: 'D:\\my-proj' } as const,
    { kind: 'project', path: 'D:\\my-proj', runId: 'run-3' } as const,
  ];
  for (const r of routes) {
    const formatted = formatRoute(r);
    const url = new URL(formatted, 'http://127.0.0.1');
    assert.ok(sameRoute(parseRoute(url.pathname, url.search), r));
  }

  assert.equal(projectRouteKey({ kind: 'managed', id: 'p1', runId: 'r1' }), 'managed:p1');
  assert.deepEqual(withRunRoute({ kind: 'managed', id: 'p1' }, 'r1'), { kind: 'managed', id: 'p1', runId: 'r1' });
  assert.deepEqual(withoutRunRoute({ kind: 'managed', id: 'p1', runId: 'r1' }), { kind: 'managed', id: 'p1' });
});
