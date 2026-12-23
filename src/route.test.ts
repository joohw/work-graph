import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatRoute, parseRoute, sameRoute } from './route';

test('parseRoute resolves home, example routes, and project query routes', () => {
  assert.deepEqual(parseRoute('/', ''), { kind: 'home' });
  assert.deepEqual(parseRoute('/unknown/path', ''), { kind: 'home' });
  assert.deepEqual(parseRoute('/examples/cellular-automaton-art', ''), {
    kind: 'example',
    name: 'cellular-automaton-art',
  });
  assert.deepEqual(parseRoute('/examples/mnist/', ''), {
    kind: 'example',
    name: 'mnist',
  });
  assert.deepEqual(parseRoute('/', '?project=D%3A%5Cwork-graph%5Cexamples%5Cmnist'), {
    kind: 'project',
    path: 'D:\\work-graph\\examples\\mnist',
  });
});

test('formatRoute and sameRoute round-trip routes', () => {
  const routes = [
    { kind: 'home' } as const,
    { kind: 'example', name: 'cellular-automaton-art' } as const,
    { kind: 'project', path: 'D:\\my-proj' } as const,
  ];
  for (const r of routes) {
    const formatted = formatRoute(r);
    const url = new URL(formatted, 'http://127.0.0.1');
    assert.ok(sameRoute(parseRoute(url.pathname, url.search), r));
  }
});
