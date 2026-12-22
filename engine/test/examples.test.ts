import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Fault, contextFor, readGraph, runGraph, type Host } from '../index';

const DIR = fileURLToPath(new URL('../../examples/benchmark-workflow/', import.meta.url));

const host: Host = {
  readModule: (file) => {
    const raw = JSON.parse(fs.readFileSync(path.join(DIR, file), 'utf8')) as unknown;
    const graph = readGraph(raw);
    if (graph instanceof Fault) throw graph;
    return graph;
  },
  readWeights: (file) => {
    throw new Error(`no weights ${file}`);
  },
};

test('the benchmark workflow example runs offline and produces a score', async () => {
  const raw = JSON.parse(fs.readFileSync(path.join(DIR, 'main.wg.json'), 'utf8')) as unknown;
  const graph = readGraph(raw);
  assert.ok(!(graph instanceof Fault), 'main graph should be valid');

  const report = await runGraph(graph, contextFor(host), { mode: 'play' });
  assert.equal(Object.values(report.nodes).filter((r) => r.state === 'failed').length, 0);
  assert.equal(report.nodes.outReport?.state, 'done');
  assert.match(String(report.nodes.outReport?.value), /^\d+\.\d{2}$/);
  assert.equal(report.nodes.bestIndex?.state, 'done');
  assert.equal(report.nodes.bestIndex?.value, 4);
  assert.equal(report.nodes.latencyScore?.value, 88.89);
  assert.equal(report.nodes['scoreCluster/s-calc']?.state, 'done');
  assert.equal(report.nodes['scoreCluster/s-calc']?.value, Number(report.nodes.outReport?.value));

  const moduleRaw = JSON.parse(fs.readFileSync(path.join(DIR, 'matrix-benchmark.wg.json'), 'utf8')) as unknown;
  assert.ok(!(readGraph(moduleRaw) instanceof Fault), 'matrix module should be valid');
});

test('the benchmark workflow layouts name the example nodes', () => {
  const main = JSON.parse(fs.readFileSync(path.join(DIR, 'main.layout.json'), 'utf8')) as {
    format: string;
    version: number;
    positions: Record<string, { x: number; y: number }>;
  };
  assert.equal(main.format, 'work-graph-layout');
  assert.equal(main.version, 1);
  for (const id of ['iterations', 'computeBench', 'matrixBench', 'scoreCluster', 'outReport', 's-calc', 's-out']) {
    assert.ok(main.positions[id], `main layout should position ${id}`);
    assert.ok(Number.isFinite(main.positions[id].x));
    assert.ok(Number.isFinite(main.positions[id].y));
  }

  const moduleLayout = JSON.parse(fs.readFileSync(path.join(DIR, 'matrix-benchmark.layout.json'), 'utf8')) as {
    format: string;
    version: number;
    positions: Record<string, { x: number; y: number }>;
  };
  assert.equal(moduleLayout.format, 'work-graph-layout');
  assert.equal(moduleLayout.version, 1);
  for (const id of ['x', 'w', 'b', 'mm', 'add', 'act', 't', 'out']) {
    assert.ok(moduleLayout.positions[id], `module layout should position ${id}`);
  }
});
